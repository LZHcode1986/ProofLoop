/**
 * @proofloop/runtime — MES operational transaction layer (S06-R-A-T01).
 *
 * The Runtime-internal durable fact-delta engine (.agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary /
 * .agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary / acceptance
 * E2E-25 / STATIC-32). It is NOT the Brain-facing seam: Brain/Host submit a
 * high-level semantic event to the materializer (`mes/materialize.ts`), which
 * derives the delta from current durable state. The engine receives a BOUNDED
 * already-materialized fact delta (facts + current binding), never a full
 * snapshot / retention list / caller-assembled `submitted ∪ retained` state;
 * the layer:
 *
 *   1. validates the event shape and binding (NORMAL mode only) — unknown
 *      keys, non-NORMAL execution modes and malformed authority refs fail
 *      closed (the caller can never act as a raw full-snapshot writer);
 *   2. validates every submitted fact envelope (schema fail-closed);
 *   3. reads the current root-bound snapshot through the internal
 *      MesSnapshotStore (an unreadable / corrupt snapshot is never treated
 *      as an empty store — PO-S05-B-04 no-write);
 *   4. materializes the event into the resulting fact set, PRESERVING every
 *      unrelated durable fact ID by default (a partial submission can never
 *      delete durable facts — the Sep-10/12 partial-replace incidents);
 *      a byte-identical replay collapses idempotently, a changed payload
 *      under an immutable durable fact_id (planning / terminal / recovery)
 *      fails closed as a conflict, and a changed payload under a mutable
 *      durable fact_id is a legal in-place update; the same durable fact_id
 *      may never change its fact_kind / git_subkind (semantic identity);
 *   5. resolves binding-critical identity from the current durable relation
 *      (plan_acceptance → durable PLAN_READY PVR by EXACT result_ref,
 *      finding_disposition → unique durable finding, project_ready planned-
 *      set closure + terminal succession) via `resolveTransactionBindingError`
 *      — the call point S06-R-B-T01 deepens in binding.ts; typo / stale /
 *      missing / ambiguous refs are atomic no-write; every SUBMITTED fact
 *      carrying an accepted plan_binding must additionally exact-resolve to
 *      ONE matching durable plan_acceptance relation via
 *      `exactMatchBindingCriticalIdentityError` (.agents/contracts/brain/automation/runtime.md#/entities/mes-binding-critical-identity — caller
 *      never copies/assembles canonical identity: missing PA / wrong/old
 *      accepted Plan / missing support / ambiguous relation / typo / old ref /
 *      approximate ref / cross-cycle are all atomic fail-closed no-write);
 *   6. validates the COMPLETE resulting fact set (schema, relation closure,
 *      idempotency, conflict) and persists it ONCE atomically through the
 *      internal MesSnapshotStore (temp + fsync + atomic rename).
 *
 * Any validation / binding / relation / permission / conflict / persistence
 * failure is no-write with the last valid snapshot byte-stable, and there is
 * NEVER an automatic retry (.agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary). The result reports only
 * materialized fact/relation refs and Git/basis facts — no next action, no
 * route, no dispatch, no reasoning. MES_MAINTENANCE
 * never writes MES and is rejected at the event boundary.
 */
import { createHash } from 'node:crypto';
import * as os from 'node:os';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  MesSnapshotStore,
  MesSnapshotStoreError,
} from './store';
import { SchemaValidationError, validateMesFactEnvelope } from './validate';
import { isCanonicalAuthorityRef, exactMatchBindingCriticalIdentityError } from './binding';
import {
  resolveTransactionBindingError,
  unambiguousStageSupportCohortsError,
} from './relation-validation';
export { resolveTransactionBindingError } from './relation-validation';
import { resolveHumanRequiredConditions } from './human-required-oracle';
import {
  IntegrationStateError,
  validateCandidateFact,
  validateCleanupFact,
  validateIntegrationFact,
} from '../execute/integration-state';
import { canonicalStringify } from '../canonical';
import { createSupportClosureScope } from './cycle';
import type { MesSupportClosureScope } from './cycle';
import { MES_SCHEMA_VERSION } from './types';
import type { MesFactEnvelope, MesFactKind, MesGitBasis } from './types';

/** Closed transaction failure codes (fail closed, never partial). */
export type MesTransactionErrorCode =
  | 'invalid-event' // event/binding shape invalid (unknown keys, non-NORMAL mode, bad refs)
  | 'invalid-fact' // a submitted fact fails envelope validation
  | 'conflict' // same fact_id, different payload (within event or vs immutable durable fact)
  | 'binding-mismatch' // binding-critical identity resolution failed (typo/stale/missing/ambiguous)
  | 'unreadable' // current snapshot unreadable / corrupt → no-write
  | 'persist-failed' // atomic persist failed
  | 'escape'; // root escapes the trust boundary

/** Bounded transaction error raised on any fail-closed condition. */
export class MesTransactionError extends Error {
  public readonly code: MesTransactionErrorCode;

  constructor(code: MesTransactionErrorCode, message: string) {
    super(message);
    this.name = 'MesTransactionError';
    this.code = code;
  }
}

function txFail(code: MesTransactionErrorCode, message: string): never {
  throw new MesTransactionError(code, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Closed git-basis shape check (head / branch / worktree non-empty). */
function gitBasisShapeError(basis: unknown): string | undefined {
  if (!isRecord(basis)) return 'git_basis must be an object';
  for (const key of ['head', 'branch', 'worktree'] as const) {
    if (typeof basis[key] !== 'string' || (basis[key] as string).length === 0) {
      return `git_basis.${key} must be a non-empty string`;
    }
  }
  return undefined;
}

/**
 * Immutable-durable fact kinds: a changed payload under one of these fact_ids
 * across submissions is a cross-write conflict (mirror of the store's
 * immutable-durable rule: planning / terminal / recovery facts).
 */
function isImmutableDurableKind(kind: MesFactKind): boolean {
  return (
    kind === 'planning_verification_result' ||
    kind === 'plan_acceptance' ||
    kind === 'project_ready' ||
    kind === 'recovery_baseline' ||
    // (A4) A HUMAN_REQUIRED condition closure is a durable Brain arbitration
    // decision: once materialized it never changes; byte-identical replay is
    // the only legal re-submission (conflict resolution fails closed).
    kind === 'human_required_resolution' ||
    // (S33-B-T01 / PO-S33-B-03) A durable `finding` is an immutable verifier
    // result carrier: the mechanical event catalog already declares it
    // immutable (`durable_outputs[].mutability`), and its operational payload
    // (`verifier_verdict` / `claimed_route_code` / `work_id` / ordered
    // `finding_evidence_refs`) is evidence, never editable. A changed payload
    // under the SAME fact_id is therefore a typed conflict, never an in-place
    // overwrite of the old Finding. This deliberately does NOT freeze the
    // mutable Work / Task updates.
    kind === 'finding' ||
    // (S86 bounded repair / SR-S86-01 FINDING 1, contracts §2.6 / §2.6 例外二)
    // The `cycle_anchor` is the durable carrier of a delivery cycle's identity
    // (one deterministic fact_id per cycle, no scope, no plan_binding). Its
    // BYTES are the invariant the consumers rely on ("换代前后锚字节不变" /
    // "restart 重建同一身份"), so a changed payload under the SAME identity is a
    // typed conflict exactly like the other append-only accounting anchors
    // (`recovery_baseline`) — never an in-place rewrite. A byte-identical replay
    // stays the only legal re-submission (the controlled publish path observes
    // an already-present anchor instead of re-writing it).
    kind === 'cycle_anchor'
  );
}

function sha256Utf8(content: string): string {
  return createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex');
}

// ============================================================
// (CONCURRENCY-001) Per-root cross-process transaction lock.
//
// The read→materialize→full-validate→atomic-persist critical section is
// serialized per canonical root so concurrent semantic events' distinct
// deltas are BOTH preserved: the store retention merge only re-adds
// retained-kind facts, so a persist computed from a stale base read would
// silently drop the other writer's work/result/project delta (lost-update).
// The lock is a tmpdir O_EXCL lock file keyed by the canonical root digest
// (NEVER inside .proofloop/mes — the frozen snapshot / quarantine stays
// byte-stable and untouchable). Acquisition is a bounded wait over an atomic
// O_EXCL create. A lock this process did NOT create is NEVER removed or
// seized (owner-only deletion): a path lock has no atomic compare-and-delete,
// so a "verify identity then unlink" stale recovery would race the owner and
// let two writers into the critical section. Owner liveness is observed only
// to refuse a seizure and to report the observed owner state faithfully; on
// timeout the commit fails closed no-write with the existing typed `conflict`
// (never auto-retry,
// .agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary).
// ============================================================
const TX_LOCK_STALE_MS = 10_000;
const TX_LOCK_RETRY_MS = 10;
const TX_LOCK_MAX_ATTEMPTS = 500; // bounded wait ≈ 5s
const TX_LOCK_PREFIX = 'proofloop-mes-tx-';

function transactionLockPath(root: string): string {
  const digest = createHash('sha256').update(root).digest('hex').slice(0, 24);
  return path.join(os.tmpdir(), `${TX_LOCK_PREFIX}${digest}.lock`);
}

/**
 * (S16-B-T01 / PO-S16-B-01) Observe — NEVER seize — the lock owner.
 *
 * Owner liveness is used ONLY to refuse a seizure and to report the observed
 * state faithfully:
 *   - a readable, live owner is never stale, even when the lock is older than
 *     TX_LOCK_STALE_MS (a slow transaction must never lose its lock);
 *   - a readable, provably-dead owner (PID gone) leaves a stale-but-NOT-seized
 *     lock — the second writer reports `owner-dead` and fails closed;
 *   - unreadable / unparseable owner bytes (EACCES / EISDIR / non-PID) are
 *     NEVER treated as stale (`unreadable`).
 * The fixed window is consulted for the report only; it never authorizes a
 * foreign deletion.
 */
function observeTransactionLockOwner(lockPath: string): string {
  let ageMs: number;
  let raw: string;
  try {
    ageMs = Date.now() - fs.statSync(lockPath).mtimeMs;
    raw = fs.readFileSync(lockPath, 'utf8');
  } catch {
    return 'unreadable';
  }
  const pid = Number(raw.split('\n')[0]);
  if (!Number.isInteger(pid) || pid <= 0) {
    return ageMs > TX_LOCK_STALE_MS
      ? `unreadable (lock age beyond the fixed stale window ${TX_LOCK_STALE_MS}ms — never seized)`
      : 'unreadable';
  }
  try {
    process.kill(pid, 0);
    return 'owner-alive-slow';
  } catch (err) {
    // ESRCH → the owner process does not exist (stale, never seized).
    // EPERM (or any other signal refusal) → the process exists: alive.
    return (err as NodeJS.ErrnoException).code === 'ESRCH' ? 'owner-dead' : 'owner-alive-slow';
  }
}

/**
 * (S16-B-T01) The per-root cross-process transaction lock — also the critical
 * section guard of the bounded P6 stage-retirement transaction
 * (mes/stage-retirement.ts), which must never run outside the ORIGINAL MES
 * transaction lock. Exported read-only: the acquirer owns release; a lock
 * this process did not create is never removed or seized.
 */
export function acquireTransactionLock(root: string): () => void {
  const lockPath = transactionLockPath(root);
  const deadline = Date.now() + TX_LOCK_RETRY_MS * TX_LOCK_MAX_ATTEMPTS;
  let observedOwnerState: string = 'unreadable';
  for (let attempt = 0; attempt < TX_LOCK_MAX_ATTEMPTS; attempt++) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(fd, `${process.pid}\n${Date.now()}\n`, 'utf8');
      fs.closeSync(fd);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          // (PO-S16-B-01) Owner-only deletion: this closure is handed ONLY to
          // the acquirer, so it removes ONLY the lock this transaction created.
          fs.rmSync(lockPath, { force: true });
        } catch {
          /* ignore */
        }
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') {
        txFail('persist-failed', `cannot acquire MES transaction lock: ${err instanceof Error ? err.message : String(err)}`);
      }
      // (S16-B-T01 / PO-S16-B-01) A lock this process did NOT create is NEVER
      // removed or seized. There is deliberately no verify-then-unlink
      // recovery: a path lock has no atomic compare-and-delete, so removing
      // another owner's lock would race the owner and let two writers into the
      // critical section. The observation below only shapes the faithful
      // report — it never authorizes a seizure.
      observedOwnerState = observeTransactionLockOwner(lockPath);
      if (Date.now() >= deadline) {
        txFail('conflict', `cannot acquire MES transaction lock within the bounded wait — another transaction is in flight (observed owner state: ${observedOwnerState}；契约 §2.1.2：并发写冲突 no-write，无自动 retry，owner-only deletion 不夺取他人锁)`);
      }
      // Bounded wait before the next attempt (never auto-retry the commit).
      const waitUntil = Date.now() + TX_LOCK_RETRY_MS;
      while (Date.now() < waitUntil) {
        /* spin */
      }
    }
  }
  txFail('conflict', `cannot acquire MES transaction lock within the bounded wait — another transaction is in flight (observed owner state: ${observedOwnerState}；契约 §2.1.2：并发写冲突 no-write，无自动 retry，owner-only deletion 不夺取他人锁)`);
}

/** Canonical container digest of a fact set (the exact persisted bytes). */
function canonicalContainer(facts: readonly MesFactEnvelope[]): string {
  return canonicalStringify({ schema_version: MES_SCHEMA_VERSION, facts });
}

/**
 * (S08-A-T01 / PO-S08-A-01) PRE-PERSIST composition of the EXISTING workspace
 * git-fact domain validator (`execute/integration-state.ts`, S03-E-T02): a
 * SUBMITTED `git` fact whose payload the canonical domain validator rejects (a
 * `candidate_ref` that is not the canonical identity of its own scope, a
 * cleanup payload that does not equal the preceding integration apply result,
 * ...) is a typed atomic no-write BEFORE any persist.
 *
 * The rule is never re-implemented here — the transaction layer composes the
 * single existing validator source, so the write boundary and the
 * `projectIntegrationState` read projection cannot disagree about what a
 * canonical git fact is. Retained (non-submitted) git facts are never
 * re-validated: immutable history stays readable and is never silently
 * corrected (.agents/contracts/brain/automation/runtime.md#/entities/mes-invalid-history-oracle). A `git` fact without any execute payload
 * (legacy rehydrate shape) carries no domain payload to validate.
 */
function validateSubmittedGitFactDomains(
  submitted: readonly MesFactEnvelope[],
  resulting: readonly MesFactEnvelope[],
): void {
  for (const fact of submitted) {
    if (fact.fact_kind !== 'git') continue;
    const subkind = fact.git_subkind;
    if (subkind === undefined) continue;
    try {
      if (subkind === 'candidate') {
        validateCandidateFact(fact);
      } else if (subkind === 'integration') {
        validateIntegrationFact(fact);
      } else {
        // A cleanup payload is only meaningful against the EXACT preceding
        // integration fact of the SAME attempt identity: resolve it from the
        // resulting set (submitted ∪ retained) by (scope, work_id) — the
        // cleanup fact's own Work identity / attempt scope — and require a
        // unique match. Never guess between competing integration facts of
        // different attempts; a legacy cleanup fact without work_id falls
        // back to scope-only resolution.
        const scopeKey = canonicalStringify(fact.scope ?? null);
        const workKey = typeof fact.work_id === 'string' ? fact.work_id : undefined;
        const integrations = resulting.filter(
          (candidate) =>
            candidate.fact_kind === 'git' &&
            candidate.git_subkind === 'integration' &&
            canonicalStringify(candidate.scope ?? null) === scopeKey &&
            (workKey === undefined || candidate.work_id === workKey),
        );
        if (integrations.length !== 1) {
          txFail(
            'invalid-fact',
            `submitted cleanup git fact ${JSON.stringify(fact.fact_id)} requires exactly ONE durable integration git fact for scope ${scopeKey}${workKey === undefined ? '' : ` with work_id ${workKey}`} in the resulting set (found ${integrations.length})（domain validator composition，no-write）`,
          );
        }
        validateCleanupFact(fact, integrations[0]);
      }
    } catch (err) {
      if (err instanceof MesTransactionError) throw err;
      if (err instanceof IntegrationStateError) {
        txFail(
          err.code === 'RESULT_BINDING_MISMATCH' ? 'binding-mismatch' : 'invalid-fact',
          `submitted git fact ${JSON.stringify(fact.fact_id)} is rejected by the canonical git-fact domain validator: ${err.message}（契约 §2.1.2/§2.1.3：domain-invalid git fact atomic no-write，snapshot bytes unchanged）`,
        );
      }
      throw err;
    }
  }
}

/**
 * Materialize a submitted delta onto a base fact set (CONCURRENCY-001 seam).
 *
 * preserve-by-default: EVERY unrelated durable fact ID in the base is kept (a
 * partial submission never deletes unrelated durable facts); a byte-identical
 * replay collapses idempotently; a changed payload under an immutable durable
 * fact_id (planning / terminal / recovery / cycle anchor) fails closed as a
 * conflict; a
 * changed payload under a mutable durable fact_id is a legal in-place update;
 * a changed `fact_kind` / `git_subkind` under the same durable `fact_id` is a
 * semantic-identity conflict (PO-S08-A-03) even for a mutable kind.
 * This is the pure merge used BOTH for the initial materialization and for the
 * current-snapshot conflict re-materialization right before persist — the
 * rebase path that preserves a concurrent delta that landed between the
 * transaction's base read and its atomic persist.
 */
export function materializeTransactionDelta(
  submitted: readonly MesFactEnvelope[],
  base: readonly MesFactEnvelope[],
): { resulting: MesFactEnvelope[]; materialized: string[] } {
  const baseById = new Map<string, MesFactEnvelope>();
  for (const fact of base) baseById.set(fact.fact_id, fact);
  const resulting: MesFactEnvelope[] = [...base];
  const materialized: string[] = [];
  for (const fact of submitted) {
    const prior = baseById.get(fact.fact_id);
    if (prior === undefined) {
      resulting.push(fact);
      materialized.push(fact.fact_id);
      continue;
    }
    if (canonicalStringify(prior) === canonicalStringify(fact)) {
      continue; // byte-identical replay — idempotent collapse, no change
    }
    // (S08-A-T01 / PO-S08-A-03) Semantic identity is (fact_id, fact_kind,
    // git_subkind): a durable fact_id may never be re-pointed at a different
    // fact kind — a cleanup payload may not be hung onto an integration
    // fact_id, and a generic fact may not silently replace a durable Git fact.
    if (
      prior.fact_kind !== fact.fact_kind ||
      (prior.git_subkind ?? undefined) !== (fact.git_subkind ?? undefined)
    ) {
      txFail(
        'conflict',
        `fact_id ${JSON.stringify(fact.fact_id)} is a durable ${prior.fact_kind} fact — its fact_kind / git_subkind may not change across submissions (semantic identity is immutable, no-write)`,
      );
    }
    if (isImmutableDurableKind(fact.fact_kind)) {
      txFail('conflict', `fact_id ${JSON.stringify(fact.fact_id)} is an immutable durable ${fact.fact_kind} fact — a different payload across submissions is no-write (only byte-identical replay is legal)`);
    }
    const idx = resulting.findIndex((f) => f.fact_id === fact.fact_id);
    resulting[idx] = fact; // mutable update in place
    materialized.push(fact.fact_id);
  }
  return { resulting, materialized };
}

/** The event-level binding carried by a semantic event. */
export interface MesTransactionBinding {
  readonly execution_mode: 'NORMAL';
  readonly authority_refs: readonly string[];
  readonly git_basis?: MesGitBasis;
}

/**
 * A bounded low-level DURABLE FACT-DELTA transaction input: the already
 * materialized facts + the current execution binding.
 *
 * This is the Runtime-internal engine input. The Brain-facing seam is the
 * semantic-event materializer (`mes/materialize.ts`), which derives this delta
 * from current durable state + an accepted high-level event. The historical
 * name `MesSemanticEvent` was a naming trap — the value is not a semantic
 * event but a pre-materialized fact delta — and survives only as a deprecated
 * alias for the bounded compatibility window (deep-path consumers).
 */
export interface MesFactDeltaTransactionInput {
  readonly facts: readonly MesFactEnvelope[];
  readonly binding: MesTransactionBinding;
  /** Forwarded for new/changed `task` facts (store durable write-through). */
  readonly acceptedPlanTaskGraph?: unknown;
  /**
   * LEGACY raw in-memory trusted-relation input: evidence-derived PA/PVR view
   * envelopes, forwarded to the store admission unchanged and used as the
   * union fallback ONLY when no `resolveRelationBaseline` provider is supplied.
   * The transaction NEVER folds this array itself (the fold belongs to the ONE
   * relation owner and is supplied already folded by the registered provider —
   * see `resolveRelationBaseline`); it never enters `resulting`, never
   * persists, never writes back.
   */
  readonly evidenceViews?: readonly MesFactEnvelope[];
  /**
   * (runtime-repair) READ-ONLY cycle-closure carriers (terminal + planned-Stage
   * accepted-stage supports) that COMPLETE the closedness input of the store's
   * history-only / ambiguity validation. They are supplied by the materializer
   * (already read through the ONE bounded carrier seam — the transaction and the
   * store never read Git or the evidence layout themselves) and they are used
   * ONLY to decide which cycles are ALREADY closed by a legal terminal at the
   * admission boundary. They never enter `resulting`, never persist, never join
   * the relation basis (`basis()`), the occupancy check or any generation /
   * support cohort.
   */
  readonly closureViews?: readonly MesFactEnvelope[];
  /**
   * (S42 SR-S42-R6-01 / PO-S42-A-07) RE-READS the read-only closure carriers on
   * EVERY validation pass (initial + the CONCURRENCY-001 conflict
   * re-materialization) and again at persist time. Precedence over the eager
   * `closureViews` array, which stays supported for deep-path callers.
   *
   * Why a resolver: the durable layer cannot re-read Git itself, but a carrier
   * array captured BEFORE the transaction goes stale exactly like a
   * once-resolved Evidence basis — a closure support that disappears at the new
   * Git HEAD would otherwise keep vouching for a retained terminal, and the
   * conflict pass would reuse the previous pass's closure success. The
   * materializer supplies this thunk (its carrier keys come from
   * `current ∪ handlerViews`, so only the Git read is per-pass). A failing
   * re-read is a typed `unreadable` no-write — never a stale or silently empty
   * closure input.
   *
   * The resolver receives that pass's own concrete fact set (`resulting`), so the
   * carrier key derivation sees exactly what is being validated — no extra
   * snapshot read, and no dependency on what the first pass happened to see.
   */
  readonly resolveClosureViews?: (current: readonly MesFactEnvelope[]) => readonly MesFactEnvelope[];
  /**
   * Re-reads the SAME Evidence basis on EVERY validation pass (same owner:
   * evidence/evidence-binding.ts). The CONCURRENCY-001 conflict
   * re-materialization calls this resolver FRESH — the conflict pass genuinely
   * re-reads the exact refs instead of reusing the once-resolved array
   * (PO-S11-A-08 "并发冲突重物化重读同一 Evidence 依据且结果确定"; deterministic —
   * same exact refs → same views). Absent → byte-identical MES-only behavior.
   */
  readonly resolveEvidenceViews?: () => readonly MesFactEnvelope[];
  /**
   * (S42-A-T01 / PO-S42-A-07) The REGISTERED relation-baseline provider: the
   * semantic-event materializer calls the ONE relation owner
   * (`evidence/evidence-binding.ts#mergeEvidenceViews`) and hands the fold in
   * ALREADY APPLIED to the CURRENT validation pass's `resulting` set. The
   * durable layer therefore never imports, reads or folds the Evidence surface
   * itself — it only consumes the read-only baseline its registered provider
   * derived (`resulting` alone when there is no trusted view).
   *
   * The provider is invoked FRESH on EVERY validation pass (initial and the
   * CONCURRENCY-001 conflict re-materialization), with that pass's `resulting`,
   * so a stale once-computed baseline can never be reused after a conflict
   * re-read. Validation responsibility stays here: every predicate still runs
   * over the supplied baseline; nothing is deleted, skipped or pre-accepted.
   */
  readonly resolveRelationBaseline?: (resulting: readonly MesFactEnvelope[]) => readonly MesFactEnvelope[];
}

/** @deprecated Runtime-internal fact-delta alias; Brain-facing seam = `mes/materialize.ts`. */
export type MesSemanticEvent = MesFactDeltaTransactionInput;

/** Transaction result: only materialized refs + Git/basis facts. */
export interface MesTransactionResult {
  readonly materializedFactIds: readonly string[];
  readonly preservedFactIds: readonly string[];
  readonly resultingFactIds: readonly string[];
  readonly snapshotSha256: string;
  readonly gitBasis?: MesGitBasis;
}


/**
 * Root-bound MES operational transaction layer.
 *
 * `root` is canonicalized through the internal `MesSnapshotStore`, so a
 * symlinked or non-canonical root cannot redirect reads/writes outside the
 * trust boundary.
 */
export class MesTransactionLayer {
  private readonly store: MesSnapshotStore;

  constructor(root: string) {
    try {
      this.store = new MesSnapshotStore(root);
    } catch (err) {
      if (err instanceof MesSnapshotStoreError && err.code === 'escape') {
        throw new MesTransactionError('escape', err.message);
      }
      throw err;
    }
  }

  get root(): string {
    return this.store.root;
  }

  /**
   * Materialize a bounded semantic event durably (see module doc for the
   * full order). Any failure is no-write byte-stable with no auto retry.
   */
  commit(event: MesFactDeltaTransactionInput): MesTransactionResult {
    // 1) Closed event shape: a semantic event carries facts + binding only
    //    (plus the forwarded task graph). Unknown keys — a full snapshot
    //    container, a retention list, a caller-assembled submitted∪retained
    //    state — fail closed (raw full-snapshot writer negative path).
    if (!isRecord(event)) {
      txFail('invalid-event', 'semantic event must be an object (facts + binding)');
    }
    const eventKeys = new Set(Object.keys(event));
    for (const key of eventKeys) {
      if (
        key !== 'facts' &&
        key !== 'binding' &&
        key !== 'acceptedPlanTaskGraph' &&
        key !== 'evidenceViews' &&
        key !== 'resolveEvidenceViews' &&
        key !== 'closureViews' &&
        key !== 'resolveClosureViews' &&
        key !== 'resolveRelationBaseline'
      ) {
        txFail('invalid-event', `semantic event carries unknown field ${JSON.stringify(key)} — the caller must not assemble a full snapshot / retention state`);
      }
    }
    if (!Array.isArray(event.facts) || event.facts.length === 0) {
      txFail('invalid-event', 'semantic event facts must be a non-empty array');
    }

    // 2) Binding: NORMAL mode only (MES_MAINTENANCE never
    //    writes MES), canonical authority refs, optional git basis shape.
    const binding = event.binding;
    if (!isRecord(binding)) {
      txFail('invalid-event', 'semantic event requires a binding record');
    }
    const bindingKeys = new Set(Object.keys(binding));
    for (const key of bindingKeys) {
      if (key !== 'execution_mode' && key !== 'authority_refs' && key !== 'git_basis') {
        txFail('invalid-event', `event binding carries unknown field ${JSON.stringify(key)}`);
      }
    }
    if (binding.execution_mode !== 'NORMAL') {
      txFail('invalid-event', `the MES operational transaction layer is the NORMAL durable mutator — execution_mode must be NORMAL, got ${JSON.stringify(binding.execution_mode)} (MES_MAINTENANCE never writes MES)`);
    }
    const authorityRefs = binding.authority_refs;
    if (!Array.isArray(authorityRefs) || authorityRefs.length === 0) {
      txFail('invalid-event', 'event binding authority_refs must be a non-empty array');
    }
    for (const ref of authorityRefs) {
      if (!isCanonicalAuthorityRef(ref)) {
        txFail('invalid-event', `event binding authority_refs entry ${JSON.stringify(ref)} is not a canonical authority ref`);
      }
    }
    if (binding.git_basis !== undefined) {
      const basisError = gitBasisShapeError(binding.git_basis);
      if (basisError !== undefined) {
        txFail('invalid-event', `event binding ${basisError}`);
      }
    }

    // 3) Envelope validation of every submitted fact (schema fail-closed).
    const submitted: MesFactEnvelope[] = [];
    const submittedById = new Map<string, MesFactEnvelope>();
    for (const raw of event.facts) {
      let fact: MesFactEnvelope;
      try {
        fact = validateMesFactEnvelope(raw);
      } catch (err) {
        const detail =
          err instanceof SchemaValidationError
            ? err.message
            : err instanceof Error
              ? err.message
              : String(err);
        txFail('invalid-fact', `submitted fact fails envelope validation: ${detail}`);
      }
      const seen = submittedById.get(fact.fact_id);
      if (seen !== undefined) {
        if (canonicalStringify(seen) !== canonicalStringify(fact)) {
          txFail('conflict', `semantic event carries fact_id ${JSON.stringify(fact.fact_id)} twice with different payloads (contracts §7 RESULT_INVALID)`);
        }
        continue; // identical duplicate within one event — collapse
      }
      submittedById.set(fact.fact_id, fact);
      submitted.push(fact);
    }

    // 4) (CONCURRENCY-001) Serialize the read→materialize→full-validate→
    //    atomic-persist critical section per canonical root: a persist
    //    computed from a stale base read would silently drop a concurrent
    //    delta (the store retention merge only re-adds retained-kind facts).
    //    Bounded wait; timeout → typed conflict no-write; never auto-retry.
    const releaseTransactionLock = acquireTransactionLock(this.store.root);
    try {
      // 4a) Read the current root-bound snapshot. An unreadable / corrupt
      //     snapshot is NEVER an empty store: the durable retained facts
      //     would be invisible to the merge, so a rewrite would silently
      //     drop them — fail closed no-write (PO-S05-B-04).
      let current: MesFactEnvelope[];
      try {
        current = this.store.read();
      } catch (err) {
        if (err instanceof MesSnapshotStoreError && err.code === 'escape') {
          throw new MesTransactionError('escape', err.message);
        }
        txFail('unreadable', `current MES snapshot is not re-readable (${err instanceof Error ? err.message : String(err)}) — no-write, never treated as an empty store`);
      }

      // 5) Materialize: preserve EVERY unrelated durable fact ID by default;
      //    identical replay collapses; changed immutable payload → conflict;
      //    changed mutable payload → in-place update.
      let { resulting, materialized } = materializeTransactionDelta(submitted, current);
      // Validation baseline: the read-only relation baseline its REGISTERED
      // provider derived for THIS pass's `resulting` (S42-A-T01 / PO-S42-A-07).
      // The durable layer never imports / reads / folds the Evidence surface
      // itself: `mes/materialize.ts#materialize` calls the ONE relation owner
      // (`evidence/evidence-binding.ts#mergeEvidenceViews`) over the freshly
      // re-read exact Evidence basis and hands the already-folded result in.
      // The baseline participates in the validation predicates ONLY — it never
      // enters `resulting` and is never persisted. It is recomputed on EVERY
      // validation pass from the CURRENT `resulting` (a value captured once
      // would go stale when CONCURRENCY-001 re-materializes onto the fresh
      // snapshot), and a conflict re-read can never reuse a stale success.
      //
      // The legacy `evidenceViews` / `resolveEvidenceViews` channel stays a RAW
      // caller-supplied input: without the registered provider its views are
      // unioned with `resulting` exactly as the pre-fold contract did (no fold
      // implementation lives in this durable-layer module).
      // (S51-B-T04 / R2) ONE validation pass validates ONE baseline: the basis
      // (resulting ∪ its registered relation views) is resolved ONCE per
      // `resulting` identity and reused by the two validators of the pass
      // (binding-critical identity + cohort admission). A CONCURRENCY-001
      // conflict re-materialization replaces `resulting`, so the next pass
      // re-reads the relation baseline FRESH exactly as before — no once-resolved
      // array is ever reused across passes, and nothing is cached durably.
      let basisMemo: { readonly forResulting: readonly MesFactEnvelope[]; readonly facts: readonly MesFactEnvelope[] } | undefined;
      const basis = (): readonly MesFactEnvelope[] => {
        if (basisMemo !== undefined && basisMemo.forResulting === resulting) return basisMemo.facts;
        const resolved =
          event.resolveRelationBaseline !== undefined
            ? event.resolveRelationBaseline(resulting)
            : (() => {
                const views = event.resolveEvidenceViews !== undefined ? event.resolveEvidenceViews() : (event.evidenceViews ?? []);
                return views.length > 0 ? [...resulting, ...views] : resulting;
              })();
        basisMemo = { forResulting: resulting, facts: resolved };
        return resolved;
      };
      // (S51-B-T04) The DURABLE-side support-closure scope of THIS pass: the
      // durable set the write started from (`current`) plus the ids this write
      // materializes. One scope per pass carries the ONE canonical classification
      // to every terminal/cohort predicate of the pass (R2), and it is the ONLY
      // thing that can enable the retained-terminal exemption here — a fact that
      // is not a durable member (an Evidence view) or that materializes in THIS
      // write is never exempt.
      let supportScopeMemo:
        | { readonly forResulting: readonly MesFactEnvelope[]; readonly scope: MesSupportClosureScope }
        | undefined;
      const supportScope = (): MesSupportClosureScope => {
        if (supportScopeMemo !== undefined && supportScopeMemo.forResulting === resulting) return supportScopeMemo.scope;
        const scope = createSupportClosureScope({
          durableFactIds: new Set(current.map((fact) => fact.fact_id)),
          materializedIds: new Set(materialized),
        });
        supportScopeMemo = { forResulting: resulting, scope };
        return scope;
      };
      // (SR-S42-R6-01 / PO-S42-A-07) The read-only closure carriers of THIS
      // pass: a closure INPUT for already-durable facts only — see
      // `resolveBinding` below. They are deliberately not folded into
      // `basis()` and never enter `resulting`.
      //
      // `resolveClosureViews` is a RESOLVER for exactly the same reason the
      // Evidence basis is one (PO-S11-A-08): the CONCURRENCY-001 conflict
      // re-materialization validates onto a FRESH snapshot, so an array captured
      // once before the transaction would let a closure support that disappeared
      // at the new Git HEAD keep vouching for a retained terminal — the conflict
      // pass must re-read the carriers and must never reuse the previous pass's
      // closure success. The eager `closureViews` array stays supported
      // (deep-path callers / tests) and is used verbatim.
      const closureViewsOf = (basisFacts: readonly MesFactEnvelope[]): readonly MesFactEnvelope[] => {
        if (event.resolveClosureViews === undefined) return event.closureViews ?? [];
        try {
          return event.resolveClosureViews(basisFacts);
        } catch (err) {
          txFail(
            'unreadable',
            `cycle closure carriers are not re-readable at this validation pass (${err instanceof Error ? err.message : String(err)}) — no-write, never a stale or silently empty closure input`,
          );
        }
      };

      // 6) Binding-critical identity resolution from the CURRENT durable
      //    relation (resulting set = current ∪ materialized). Typo / stale /
      //    missing / ambiguous refs are atomic no-write.
      const resolveBinding = (): void => {
        // (SR-S42-R5-01 / PO-S42-A-03+06+07) The read-only closure carriers reach
        // the binding-critical validation as the SAME scoped closure input the
        // store's write-through validation uses — but ONLY for facts that are
        // already durable. A fact materializing in THIS write (`materialized`,
        // recomputed by every pass, including the CONCURRENCY-001 re-read onto a
        // fresh snapshot) resolves its terminal support obligation from the
        // durable basis alone: a carrier never vouches for a new fact. That is
        // why `basis()` still excludes them — they complete the closure input of
        // retained history, they are never the relation basis itself, never a
        // candidate in the succession/cohort/exact-match checks, and never
        // persisted.
        const closureViews = closureViewsOf(resulting);
        const relationError = resolveTransactionBindingError(basis(), {
          materializedIds: new Set(materialized),
          ...(closureViews.length > 0 ? { closureViews } : {}),
          supportScope: supportScope(),
        });
        if (relationError !== undefined) {
          txFail('binding-mismatch', `binding-critical identity resolution failed: ${relationError}（契约 §2.1.3：typo/旧 ref/近似 ref/缺失/歧义 atomic no-write）`);
        }
        // (S06-R-B-T01 EXACT_MATCH_GATE) Every SUBMITTED fact carrying an
        // accepted plan_binding must exact-resolve to ONE matching durable
        // plan_acceptance relation and EXACTLY equal the canonical binding-
        // critical identity resolved from that relation (.agents/contracts/brain/automation/runtime.md#/entities/mes-binding-critical-identity /
        // E2E-25): missing plan_acceptance, wrong/old accepted Plan, missing
        // support, ambiguous relation, typo / old ref / approximate ref /
        // cross-cycle submitted identities are ALL atomic fail-closed no-write
        // (snapshot bytes and fact identities unchanged). Facts WITHOUT an
        // accepted plan_binding (legacy unbound / candidate-bound facts) carry
        // no binding-critical identity to compare and pass (their own
        // kind/binding rules still apply).
        for (const fact of submitted) {
          // (Reviewer Finding 1 / H1+H4 composition) A `human_required_resolution`
          // of kind RESUME is a HISTORICAL condition-closure relation, NOT a new
          // execution authorization fact: it must bind the source disposition's
          // ORIGIN generation (which an unrelated Replan g2 has since superseded),
          // so the generic "must equal the current canonical tip" gate would
          // deadlock H1 (condition stays OPEN across g2) with H4 (RESUME binds
          // origin). Its binding correctness is FULLY proven by the shared HR
          // legality predicate (resolveHumanRequiredResolutionLegalityError:
          // source F/D, origin generation, stage/cycle, exact origin binding) —
          // skip the exact-match gate here and let that predicate be the single
          // authority for RESUME binding. REPLAN keeps the exact-match gate: it
          // IS the mechanical guarantee that the resolution binds the fresh PA
          // target.
          if (fact.fact_kind === 'human_required_resolution' && fact.resolution_kind === 'RESUME') continue;
          const planBinding = fact.plan_binding;
          if (!planBinding || planBinding.binding_stage !== 'accepted') continue;
          const exactMatchError = exactMatchBindingCriticalIdentityError(basis(), fact);
          if (exactMatchError !== undefined) {
            txFail('binding-mismatch', `binding-critical exact-match gate rejected submitted fact ${JSON.stringify(fact.fact_id)}: ${exactMatchError}（契约 §2.1.3：缺失 PA/旧或错误 accepted Plan/缺失 support/歧义/typo/旧 ref/近似 ref/跨 cycle 均 atomic no-write，snapshot bytes unchanged）`);
          }
        }
      };
      // (S08-A-T01) Every pre-persist admission rule is re-evaluated against
      // the resulting set (submitted ∪ retained) at BOTH call points: after
      // the initial materialization and after the CONCURRENCY-001 conflict
      // re-materialization onto a fresh snapshot.
      const validateResultingSet = (): void => {
        validateSubmittedGitFactDomains(submitted, resulting);
        const cohortError = unambiguousStageSupportCohortsError(basis(), supportScope());
        if (cohortError !== undefined) {
          txFail('binding-mismatch', cohortError);
        }
        // (M1-F1 / Change C write closure) A submitted Work fact that actually
        // materializes (NEW fact_id or changed payload) MUST carry the
        // Work-attempt relation: null = first lineage attempt, exact
        // predecessor fact_id = restart (.agents/contracts/brain/automation/execution.md#/entities/work-attempt-currentness). Retained legacy
        // Work (field omitted) collapses byte-identically above and is never
        // re-admitted — the gate applies to the submitted delta only, so old
        // durable snapshots stay readable.
        const materializedSet = new Set(materialized);
        for (const fact of submitted) {
          if (fact.fact_kind !== 'work') continue;
          if (!materializedSet.has(fact.fact_id)) continue; // retained replay — not re-admitted
          if (fact.supersedes_work_ref === undefined) {
            txFail('invalid-fact', `submitted Work fact ${JSON.stringify(fact.fact_id)} must carry supersedes_work_ref (null = first lineage attempt, exact predecessor fact_id = restart)（契约 §2.1.6：new NORMAL Work write closed，no-write）`);
          }
          if (fact.supersedes_work_ref !== null && (typeof fact.supersedes_work_ref !== 'string' || fact.supersedes_work_ref.length === 0)) {
            txFail('invalid-fact', `submitted Work fact ${JSON.stringify(fact.fact_id)} carries a malformed supersedes_work_ref（no-write）`);
          }
        }
        // (A4 / .agents/contracts/brain/automation/runtime.md#/entities/human-required-condition) REPLAN atomic causal rule: a REPLAN
        // resolution and its target fresh PLAN_ACCEPTANCE must be materialized
        // in the SAME semantic transaction (same submitted event). Target PA
        // must be submitted here (never a pre-existing / retained PA), same
        // Stage / same delivery_cycle_id as the resolution, and be the fresh
        // generation whose PVR support / supersedes-tip / unique-current-tip
        // are closed by resolveTransactionBindingError on the resulting set
        // (verifyPlanAcceptanceSupport / verifyPlanAcceptanceSuccessionGraphError).
        for (const fact of submitted) {
          if (fact.fact_kind !== 'human_required_resolution' || fact.resolution_kind !== 'REPLAN') continue;
          const paRef = fact.resolution_plan_acceptance_ref;
          const pa = submitted.find((f) => f.fact_id === paRef && f.fact_kind === 'plan_acceptance');
          if (pa === undefined || !materializedSet.has(pa.fact_id)) {
            txFail('binding-mismatch', `REPLAN resolution ${JSON.stringify(fact.fact_id)} must target a fresh PLAN_ACCEPTANCE ${JSON.stringify(paRef)} materialized in the SAME semantic transaction — pre-existing / unrelated PA cannot close a HUMAN_REQUIRED condition（A4 atomic causal rule，no-write）`);
          }
          const resStage = fact.scope?.stage_id;
          const paStage = pa.scope?.stage_id;
          const resCycle = fact.plan_binding !== undefined && fact.plan_binding.binding_stage === 'accepted' ? fact.plan_binding.delivery_cycle_id : undefined;
          const paCycle = pa.plan_binding !== undefined && pa.plan_binding.binding_stage === 'accepted' ? pa.plan_binding.delivery_cycle_id : undefined;
          if (resStage !== paStage || resCycle !== paCycle) {
            txFail('binding-mismatch', `REPLAN resolution ${JSON.stringify(fact.fact_id)} target PA ${JSON.stringify(pa.fact_id)} mismatches scope.stage_id / delivery_cycle_id（A4 atomic causal rule，same Stage/same cycle required，no-write）`);
          }
        }
        // (A4 / .agents/contracts/brain/automation/runtime.md#/entities/human-required-condition / §5.1) Terminal interaction: a PROJECT_READY
        // materialization for the CURRENT cycle requires NO open HUMAN_REQUIRED
        // condition in that cycle (terminal relation closure, not a Project Gate).
        // The cycle being terminated is the submitted project_ready's top-level
        // delivery_cycle_id; the shared condition oracle evaluates the resulting
        // set. Historical-cycle conditions never count into a new cycle's guard.
        for (const fact of submitted) {
          if (fact.fact_kind !== 'project_ready') continue;
          const cycle = fact.delivery_cycle_id;
          const openConditions = resolveHumanRequiredConditions(basis(), { currentCycleId: cycle });
          if (openConditions.length > 0) {
            txFail('binding-mismatch', `PROJECT_READY for cycle ${JSON.stringify(cycle)} cannot materialize while open HUMAN_REQUIRED conditions exist: ${openConditions.map((c) => c.finding.fact_id).join(', ')}（contracts §2.2.4 terminal interaction；terminal relation closure，no-write）`);
          }
        }
        resolveBinding();
      };
      validateResultingSet();

      // 6b) (CONCURRENCY-001) Current-snapshot conflict protection: right
      //     before the atomic persist, RE-READ the CURRENT snapshot. If a
      //     bypass writer (e.g. another process that does not take the
      //     transaction lock) changed it since our base read,
      //     RE-MATERIALIZE the submitted delta onto the FRESH snapshot and
      //     re-validate — the concurrent delta is preserved, never silently
      //     dropped (lost-update impossible through this seam).
      let fresh: MesFactEnvelope[];
      try {
        fresh = this.store.read();
      } catch (err) {
        if (err instanceof MesSnapshotStoreError && err.code === 'escape') {
          throw new MesTransactionError('escape', err.message);
        }
        txFail('unreadable', `current MES snapshot is not re-readable at conflict check (${err instanceof Error ? err.message : String(err)}) — no-write, never treated as an empty store`);
      }
      if (canonicalContainer(fresh) !== canonicalContainer(current)) {
        ({ resulting, materialized } = materializeTransactionDelta(submitted, fresh));
        current = fresh;
        validateResultingSet();
      }

      // 7) Validate the COMPLETE resulting fact set (schema, relation
      //    closure, idempotency, conflict) and persist ONCE atomically
      //    through the internal MesSnapshotStore. Any store failure is
      //    no-write and keeps the last valid snapshot byte-stable; never
      //    auto-retry.
      // (SR-S42-R6-01 / PO-S42-A-07) Persist-time closure carriers are re-read
      // through the same resolver: the store's own closedness classification must
      // see the SAME fresh input the last validation pass used, never the array
      // assembled before the transaction started.
      const persistClosureViews = closureViewsOf(resulting);
      try {
this.store.write(
          resulting,
          {
            ...(event.acceptedPlanTaskGraph !== undefined
              ? { acceptedPlanTaskGraph: event.acceptedPlanTaskGraph }
              : {}),
            // (PO-S11-A-08) Store admission receives the SAME fresh Evidence
            // basis re-read at persist time (deterministic — identical exact
            // refs → identical views), never a stale once-resolved cache.
            ...((event.resolveEvidenceViews !== undefined
              ? event.resolveEvidenceViews()
              : event.evidenceViews ?? []
            ).length > 0
              ? {
                  evidenceViews:
                    event.resolveEvidenceViews !== undefined
                      ? event.resolveEvidenceViews()
                      : (event.evidenceViews ?? []),
                }
              : {}),
            // (runtime-repair / SR-S42-R6-01) READ-ONLY closure carriers from
            // the per-pass resolver (the materializer re-reads them through the
            // ONE bounded carrier seam; the transaction never reads Git). They
            // only complete the store's closedness input and never join the
            // persisted set.
            ...(persistClosureViews.length > 0 ? { closureViews: persistClosureViews } : {}),
          },
        );
      } catch (err) {
        if (err instanceof MesSnapshotStoreError) {
          switch (err.code) {
            case 'escape':
              throw new MesTransactionError('escape', err.message);
            case 'corrupt-snapshot':
            case 'unreadable':
              throw new MesTransactionError('unreadable', `MES snapshot is not re-readable at persist (${err.message}) — no-write`);
            case 'invalid-fact':
              throw new MesTransactionError('invalid-fact', `complete resulting fact set failed store validation: ${err.message}`);
            case 'write-failed':
              throw new MesTransactionError('persist-failed', `atomic persist failed: ${err.message}`);
          }
        }
        throw new MesTransactionError('persist-failed', `cannot persist MES snapshot: ${err instanceof Error ? err.message : String(err)}`);
      }

      // 8) Report: materialized / preserved / resulting ids + canonical
      //    container digest (exact persisted bytes) + Git/basis facts.
      const preserved: string[] = [];
      for (const fact of current) {
        if (!materialized.includes(fact.fact_id)) preserved.push(fact.fact_id);
      }
      const container = {
        schema_version: MES_SCHEMA_VERSION,
        facts: resulting,
      };
      return {
        materializedFactIds: materialized,
        preservedFactIds: preserved,
        resultingFactIds: resulting.map((f) => f.fact_id),
        snapshotSha256: sha256Utf8(canonicalStringify(container)),
        gitBasis: binding.git_basis,
      };
    } finally {
      releaseTransactionLock();
    }
  }
}

/** Convenience factory for a root-bound transaction layer. */
export function createMesTransactionLayer(root: string): MesTransactionLayer {
  return new MesTransactionLayer(root);
}
