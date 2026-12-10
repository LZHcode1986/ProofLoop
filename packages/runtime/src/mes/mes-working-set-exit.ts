/**
 * S51-B-T02 — the MES half of `wol stage-rotation`
 * (`.agents/contracts/brain/automation/rotation.md#/entities/mes-working-set-exit`,
 * `#/entities/mes-working-set-rotation` step ② and
 * `#/entities/mes-transition-operation` Phase 2).
 *
 * What this module owns
 * --------------------
 * The ONE transaction operation that retires ONE Stage's Execute working set
 * from the active face. It is the SAME transaction layer the normal semantic
 * events use — same canonical-root lock (`acquireTransactionLock`), same
 * `MesSnapshotStore` persistence (atomic temp + fsync + rename, previous /
 * current discipline), same resulting-set validators. It contains exactly four
 * steps plus the acceptance gate:
 *
 *  ⓪ ONE exact Evidence acceptance validation OUTSIDE the lock (three ordered
 *    codes, see below) — typed no-write, nothing else runs;
 *  ① under the lock: RE-RESOLVE the batch by scope (stage-scoped + binding
 *    `delivery_cycle_id`). The caller never submits a batch, a deletion list, a
 *    resulting set or a retained set — it only names `(stage, cycle)`;
 *  ② admission closure over the resulting set: the THREE existing validators
 *    (binding-critical relation closure / accepted-stage cohort ambiguity /
 *    Work lineage graph) plus the two Stage-capability negatives
 *    (`cleanup_pending`, a residual exact reference pointing INTO the batch) and
 *    the open-`HUMAN_REQUIRED` participant rule (a condition whose OWN
 *    participant facts leave the active face is a typed no-write);
 *  ③ atomic persistence of the EXPLICIT ID SET (`current − batch`), one commit,
 *    no intermediate durable state, previous/current discipline unchanged;
 *  ④ report the ACTUAL outcome: `exited` / `already-exited` or a typed refusal.
 *    No cross-step `PARTIAL_SUCCESS` classifier and no pre-image binding.
 *
 * What this module deliberately does NOT do
 * ----------------------------------------
 *  - **Zero Git.** It never runs a Git command, never reads HEAD / a commit / a
 *    tree / provenance and never judges whether the archive happened: the
 *    archive is the Runtime half of the SAME `wol stage-rotation` call
 *    (`mes-advance-stage-evict.ts`), and the MES half only runs after that half
 *    reported `success`. Residual risk ("Git damaged afterwards / unreadable")
 *    is a Git integrity event, never a criterion of this seam.
 *  - **Zero support-closure re-proof.** The three validators run WITHOUT
 *    `closureViews`: the retained-terminal support exemption is carried by the
 *    durable-side scope (`createSupportClosureScope({durableFactIds})`, S51-B-T04)
 *    so no Evidence carrier is re-read and the archived Stage's acceptance
 *    support is never demanded again (rotation entity: "该 Stage 的验收支持事实
 *    不在保留项内……换代不需要、也不得引入任何 terminal 闭合闸门").
 *  - **No second store / lock / pointer / mutator.** No new durable fact kind,
 *    no replay table, no ACK log, no retry queue, no background retry.
 *  - **No archiving.** The archive commit is never recorded, verified or
 *    referenced here (it cannot even be reached: see "Zero Git").
 *
 * The acceptance gate (⓪) — three ordered codes, ONE code per observable
 * condition
 * ------------------------------------------------------------------------
 * The declared acceptance identity is the kind's OWN archive-request field set
 * (`stage` / `delivery_cycle_id` / `accepted_review_refs` /
 * `trusted_source_refs` / `acceptance_basis` / `legacy_acceptance_ref`) — the
 * module derives it from `stage-archive.ts#StageArchiveRequest`, it never
 * declares a second schema.
 *
 * The judgement order is FIXED (`tech-spec/acceptance.md E2E-63` /
 * `PO-S51-B-02a`):
 *
 *  1. **path identity first** — `parseEvidenceUnitPath(ref.path)` must decode a
 *     `review`-family unit whose subject is exactly this `(stage, cycle)`. A
 *     path-level failure ⇒ `ACCEPTANCE_MISSING`, as does a missing / ambiguous /
 *     unaudited declared identity and a readable unit that rebuilds NO
 *     accepted-stage support (a non-PASS Review is not an acceptance).
 *  2. **content identity second** — only once the path is this Stage/cycle's
 *     Review unit: the exact ref is read at its declared `{commit,path,sha256}`
 *     (`readEvidenceUnit`) and rebuilt into its relation views
 *     (`rebuildEvidenceBindingViews`, pure — no second Git read). A digest that
 *     does not match its own bytes, or an exact ref that cannot be rebuilt as
 *     this Stage/cycle's acceptance evidence ⇒ `ACCEPTANCE_MISMATCH`.
 *  3. **read failures** — a read that cannot COMPLETE is never a verdict
 *     (`EVIDENCE.READ_FAILED`, the legacy basis' enumeration failures
 *     `LEGACY_EVIDENCE_UNREADABLE`, and an unreadable durable set for the legacy
 *     basis) ⇒ `ACCEPTANCE_UNREADABLE`.
 *
 * The legacy basis (`legacy-durable-stage-support`) dispatches on the EXISTING
 * verifier's own branches (`verifyLegacyStageAcceptanceBasis`, reused verbatim
 * with ONE scoped durable read outside the lock): an absent / ambiguous support
 * identity and a missing / malformed declared ref ⇒ `ACCEPTANCE_MISSING`; a
 * published Review for the Stage, or an identity that exists but whose
 * attributes / generation / cycle differ ⇒ `ACCEPTANCE_MISMATCH`; the
 * enumeration / durable-set read failures ⇒ `ACCEPTANCE_UNREADABLE`.
 */
import { EvidenceError, parseEvidenceUnitPath } from '../evidence/flow-evidence';
import { readEvidenceUnit } from '../evidence/flow-evidence-read';
import {
  rebuildEvidenceBindingViews,
  type MesEvidenceBinding,
} from '../evidence/evidence-binding';
import type {
  StageArchiveDryRunRequest,
  StageArchiveExactRef,
  StageArchiveLegacyDryRunRequest,
} from '../stage-archive';
import {
  LEGACY_ACCEPTANCE_BASIS,
  PUBLISHED_ACCEPTANCE_BASIS,
  realpathOrUndefined,
  StageOperationAuthorizationError,
  validateStageAcceptanceBasisRequest,
  verifyLegacyStageAcceptanceBasis,
} from '../stage-operation-authorization';
import { verifyWorkLineageGraphError } from './binding';
import { createSupportClosureScope, isDurableAcceptedStageSupport } from './cycle';
import { resolveHumanRequiredConditions } from './human-required-oracle';
import { resolveTransactionBindingError, unambiguousStageSupportCohortsError } from './relation-validation';
import { projectExecuteDetail } from './status';
import { MesSnapshotStore, MesSnapshotStoreError } from './store';
import { acquireTransactionLock, MesTransactionError } from './transaction';
import type { MesFactEnvelope } from './types';
import { resolveStageBatchFacts } from './working-set-selector';

const STAGE_RE = /^S\d+$/;
/** EXACTLY the archive owner's canonical cycle-key path rule (no second rule). */
const CYCLE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

/** The SIX acceptance fields the kind's own archive request declares. */
const EXIT_REQUEST_KEYS = [
  'stage',
  'delivery_cycle_id',
  'accepted_review_refs',
  'trusted_source_refs',
  'acceptance_basis',
  'legacy_acceptance_ref',
] as const;

/**
 * The request is the SAME discriminated pair the archive owner declares: a
 * `published-review` call carries exactly one exact Review ref plus its trusted
 * sources, a `legacy-durable-stage-support` call carries NEITHER and names the
 * durable stage-fact identity instead. Both members type-check exactly as they
 * are sent — no cast and no placeholder Review refs. Nothing else (no facts, no
 * resulting / retained set, no deletion list, no archive commit) is accepted by
 * this operation — the WOL shell refuses those fields before any read.
 */
export type WorkingSetExitRequest =
  | Pick<StageArchiveDryRunRequest, (typeof EXIT_REQUEST_KEYS)[number]>
  | Pick<StageArchiveLegacyDryRunRequest, (typeof EXIT_REQUEST_KEYS)[number]>

/** The closed typed-refusal vocabulary of this operation. */
export const WORKING_SET_EXIT_ERROR_CODES = [
  'WORKING_SET_EXIT.REQUEST_INVALID',
  'WORKING_SET_EXIT.ACCEPTANCE_MISSING',
  'WORKING_SET_EXIT.ACCEPTANCE_MISMATCH',
  'WORKING_SET_EXIT.ACCEPTANCE_UNREADABLE',
  'WORKING_SET_EXIT.LOCK_BUSY',
  'WORKING_SET_EXIT.OWNER_NOT_HANDED_OVER',
  'WORKING_SET_EXIT.CLEANUP_PENDING',
  'WORKING_SET_EXIT.DANGLING_REFERENCE',
  'WORKING_SET_EXIT.STORE_UNREADABLE',
  'WORKING_SET_EXIT.PERSIST_FAILED',
] as const;

export type WorkingSetExitErrorCode = (typeof WORKING_SET_EXIT_ERROR_CODES)[number];

/** `exited`: this call removed the re-resolved batch and rotated `previous`. */
export interface WorkingSetExitExitedOutcome {
  readonly state: 'exited';
  readonly stage: string;
  readonly cycle_key: string;
  /** The EXPLICIT id set that left the active face (sorted, batch-scoped). */
  readonly removed_fact_ids: readonly string[];
  readonly preserved_fact_count: number;
  readonly resulting_fact_count: number;
  readonly snapshot_sha256: string;
  readonly previous_rotated: boolean;
}

/**
 * `already-exited`: the scope resolved an EMPTY batch. Nothing can be removed,
 * so this is a ZERO write and `previous` is not rotated (rotation entity:
 * "批次为空 ⇒ already-exited（零写、不轮换 previous）").
 */
export interface WorkingSetExitAlreadyExitedOutcome {
  readonly state: 'already-exited';
  readonly stage: string;
  readonly cycle_key: string;
  readonly removed_fact_ids: readonly string[];
  readonly preserved_fact_count: number;
  readonly resulting_fact_count: number;
  readonly previous_rotated: false;
}

/** Typed no-write refusal: the working set is unchanged and may be replayed. */
export interface WorkingSetExitRejectedOutcome {
  readonly state: 'rejected';
  readonly code: WorkingSetExitErrorCode;
  readonly message: string;
  /** Every reason of this pass, in judgement order (the first one names the code). */
  readonly reasons: readonly { readonly code: WorkingSetExitErrorCode; readonly reason: string }[];
}

export type WorkingSetExitOutcome =
  | WorkingSetExitExitedOutcome
  | WorkingSetExitAlreadyExitedOutcome
  | WorkingSetExitRejectedOutcome;

interface ExitReason {
  readonly code: WorkingSetExitErrorCode;
  readonly reason: string;
}

function rejection(reasons: readonly ExitReason[]): WorkingSetExitRejectedOutcome {
  const first = reasons[0];
  return {
    state: 'rejected',
    code: first.code,
    message: reasons.map((reason) => `${reason.code} (${reason.reason})`).join('; '),
    reasons: [...reasons],
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------
// ⓪ the ONE exact Evidence acceptance validation (outside the lock)
// ---------------------------------------------------------------------------

function invalidRequest(reason: string): ExitReason {
  return { code: 'WORKING_SET_EXIT.REQUEST_INVALID', reason };
}

function shapeRefusal(request: WorkingSetExitRequest): ExitReason | undefined {
  if (typeof request !== 'object' || request === null) return invalidRequest('the request must be an object');
  if (typeof request.stage !== 'string' || !STAGE_RE.test(request.stage)) {
    return invalidRequest(`the request must name a canonical Stage identity (S<digits>), received ${JSON.stringify(request.stage)}`);
  }
  if (typeof request.delivery_cycle_id !== 'string' || !CYCLE_KEY_RE.test(request.delivery_cycle_id)) {
    return invalidRequest(
      `the request must name a canonical delivery cycle key, received ${JSON.stringify(request.delivery_cycle_id)}`,
    );
  }
  return undefined;
}

/** The declared PUBLISHED Review refs — exactly ONE distinct exact identity. */
function declaredReviewRef(request: WorkingSetExitRequest): StageArchiveExactRef | ExitReason {
  const refs = Array.isArray(request.accepted_review_refs) ? request.accepted_review_refs : [];
  const distinct = new Set(refs.map((ref) => `${ref.commit}@${ref.path}@${ref.sha256}`));
  if (distinct.size !== 1) {
    return {
      code: 'WORKING_SET_EXIT.ACCEPTANCE_MISSING',
      reason: `the accepted Review source must be exactly ONE distinct exact ref identity, found ${distinct.size} — no provable acceptance identity`,
    };
  }
  return refs[0];
}

function declaredTrustedSources(request: WorkingSetExitRequest): string[] | ExitReason {
  const refs = Array.isArray(request.trusted_source_refs) ? request.trusted_source_refs : [];
  if (refs.length === 0) {
    return {
      code: 'WORKING_SET_EXIT.ACCEPTANCE_MISSING',
      reason: 'no trusted audit/source refs were declared — the acceptance identity has no audited source to read it through',
    };
  }
  for (const ref of refs) {
    if (typeof ref !== 'string' || ref.length === 0 || CONTROL_CHARS_RE.test(ref)) {
      return {
        code: 'WORKING_SET_EXIT.ACCEPTANCE_MISSING',
        reason: `a declared trusted source ref is malformed (${JSON.stringify(ref)}) — no provable acceptance identity`,
      };
    }
  }
  return [...refs];
}

function isExitReason(value: unknown): value is ExitReason {
  return typeof value === 'object' && value !== null && typeof (value as { code?: unknown }).code === 'string';
}

/**
 * Content identity of ONE declared Review ref: read it by its exact triple and
 * rebuild its relation views (pure projection, no second Git read). `undefined`
 * means the unit DID rebuild as this Stage/cycle's accepted-stage support.
 */
function reviewContentRefusal(
  root: string,
  ref: StageArchiveExactRef,
  stage: string,
  cycle: string,
  trustedSourceRefs: readonly string[],
  subject: { readonly kind: 'stage'; readonly stage_id: string; readonly delivery_cycle_id: string },
): ExitReason | undefined {
  let unit;
  try {
    unit = readEvidenceUnit(root, {
      commit: ref.commit,
      path: ref.path,
      sha256: ref.sha256,
      scope: { kind: 'stage', stage_id: stage, delivery_cycle_id: cycle },
      trusted_source_refs: [...trustedSourceRefs],
    });
  } catch (error) {
    // A read that cannot COMPLETE is never a verdict (UNREADABLE); every other
    // read-layer failure means the declared triple is not this Stage/cycle's
    // acceptance evidence (MISMATCH).
    if (error instanceof EvidenceError && error.code !== 'EVIDENCE.READ_FAILED') {
      return {
        code: 'WORKING_SET_EXIT.ACCEPTANCE_MISMATCH',
        reason: `the exact acceptance ref cannot be rebuilt as this Stage/cycle's Review acceptance evidence: ${error.code}: ${error.message}`,
      };
    }
    return {
      code: 'WORKING_SET_EXIT.ACCEPTANCE_UNREADABLE',
      reason: `the declared acceptance ref could not be READ at all (no verdict is drawn from a failed read): ${errorText(error)}`,
    };
  }
  const binding: MesEvidenceBinding = { evidence_refs: [ref], subject };
  let views: readonly MesFactEnvelope[];
  try {
    views = rebuildEvidenceBindingViews([unit], binding, []);
  } catch (error) {
    if (error instanceof EvidenceError && error.code !== 'EVIDENCE.READ_FAILED') {
      return {
        code: 'WORKING_SET_EXIT.ACCEPTANCE_MISMATCH',
        reason: `the acceptance unit cannot be rebuilt as this Stage/cycle's acceptance evidence: ${error.code}: ${error.message}`,
      };
    }
    return {
      code: 'WORKING_SET_EXIT.ACCEPTANCE_UNREADABLE',
      reason: `the acceptance unit could not be REBUILT (no verdict is drawn from a failed read): ${errorText(error)}`,
    };
  }
  const accepted = views.some((view) => view.fact_kind === 'stage' && isDurableAcceptedStageSupport(view));
  if (!accepted) {
    return {
      code: 'WORKING_SET_EXIT.ACCEPTANCE_MISSING',
      reason:
        'the readable Review unit rebuilds NO accepted-stage support for this Stage/cycle (a FINDINGS/BLOCKED Review is not an acceptance) — the accepted conclusion identity is missing',
    };
  }
  return undefined;
}

/** The PUBLISHED basis: path identity FIRST, content identity SECOND. */
function publishedAcceptanceRefusal(root: string, request: WorkingSetExitRequest): ExitReason | undefined {
  const ref = declaredReviewRef(request);
  if (isExitReason(ref)) return ref;
  const trusted = declaredTrustedSources(request);
  if (isExitReason(trusted)) return trusted;
  // (1) PATH identity — decided from the declared path alone, before any read.
  let parsed: ReturnType<typeof parseEvidenceUnitPath>;
  try {
    parsed = parseEvidenceUnitPath(ref.path);
  } catch (error) {
    return {
      code: 'WORKING_SET_EXIT.ACCEPTANCE_MISSING',
      reason: `the declared acceptance ref is not a controlled Evidence unit path (path identity fails): ${errorText(error)}`,
    };
  }
  if (parsed.family !== 'review' || parsed.subject.kind !== 'stage' || parsed.subject.stage_id !== request.stage) {
    return {
      code: 'WORKING_SET_EXIT.ACCEPTANCE_MISSING',
      reason: `the declared acceptance ref is not a Stage Review unit of this Stage (family ${JSON.stringify(
        parsed.family,
      )}, subject ${JSON.stringify(parsed.subject)})`,
    };
  }
  if (parsed.subject.delivery_cycle_id !== request.delivery_cycle_id) {
    return {
      code: 'WORKING_SET_EXIT.ACCEPTANCE_MISSING',
      reason: `the declared acceptance ref belongs to delivery cycle ${JSON.stringify(
        parsed.subject.delivery_cycle_id,
      )}, not the invoked ${JSON.stringify(request.delivery_cycle_id)}`,
    };
  }
  // (2) CONTENT identity — the exact triple must resolve to this very unit and
  // rebuild an accepted-stage support for this Stage/cycle.
  return reviewContentRefusal(
    root,
    ref,
    request.stage,
    request.delivery_cycle_id,
    trusted,
    { kind: 'stage', stage_id: request.stage, delivery_cycle_id: request.delivery_cycle_id },
  );
}

/**
 * The LEGACY durable-support basis: reuse the EXISTING verifier verbatim over
 * ONE scoped durable read (`facts`), and dispatch on ITS OWN branches — no
 * message parsing, no re-implemented predicate.
 */
function legacyAcceptanceRefusal(root: string, request: WorkingSetExitRequest): ExitReason | undefined {
  const legacyRef = request.legacy_acceptance_ref;
  if (typeof legacyRef !== 'string' || legacyRef.length === 0) {
    return {
      code: 'WORKING_SET_EXIT.ACCEPTANCE_MISSING',
      reason: 'the legacy acceptance basis declares no durable stage-fact identity — no provable acceptance identity',
    };
  }
  let facts: readonly MesFactEnvelope[];
  try {
    facts = new MesSnapshotStore(root).read();
  } catch (error) {
    return {
      code: 'WORKING_SET_EXIT.ACCEPTANCE_UNREADABLE',
      reason: `the durable MES set could not be read, so the legacy accepted-stage support cannot be proven (an unreadable set is never treated as absent): ${errorText(error)}`,
    };
  }
  // (S51-B Slice CV finding 1 / bounded repair) POST-EXIT / REPLAY shape: the
  // FIRST exit deletes the legacy acceptance identity TOGETHER with the batch it
  // authorized (it belongs to the stage-scoped set). An EMPTY batch therefore has
  // nothing left to retire, and the idempotent replay must converge on the same
  // `already-exited` answer the empty-batch short-circuit reports for the
  // published basis — never on "the identity is missing", which would let the
  // SAME lawful request refuse itself the second time. The verdict itself is
  // still taken UNDER THE LOCK below from the same store; this early answer only
  // keeps the ⓪ gate from refusing a converged replay.
  if (resolveStageBatchFacts(facts, request.stage, request.delivery_cycle_id).length === 0) {
    return undefined;
  }
  if (facts.filter((fact) => fact.fact_id === legacyRef).length !== 1) {
    return {
      code: 'WORKING_SET_EXIT.ACCEPTANCE_MISSING',
      reason: `the durable set carries no UNIQUE fact ${JSON.stringify(legacyRef)} — the legacy acceptance identity is not provable (a support is never inferred, selected by recency or replaced)`,
    };
  }
  try {
    verifyLegacyStageAcceptanceBasis(root, {
      stage: request.stage,
      delivery_cycle_id: request.delivery_cycle_id,
      legacy_acceptance_ref: legacyRef,
      facts,
    });
    return undefined;
  } catch (error) {
    const code = error instanceof StageOperationAuthorizationError ? error.code : undefined;
    if (code === 'STAGE_OPERATION_AUTHORIZATION.LEGACY_EVIDENCE_UNREADABLE') {
      return {
        code: 'WORKING_SET_EXIT.ACCEPTANCE_UNREADABLE',
        reason: `the legacy no-Review enumeration could not complete (no verdict is drawn from a failed read): ${errorText(error)}`,
      };
    }
    if (code === 'STAGE_OPERATION_AUTHORIZATION.LEGACY_REVIEW_PRESENT') {
      return {
        code: 'WORKING_SET_EXIT.ACCEPTANCE_MISMATCH',
        reason: `the Stage carries a published Review, so it never consumes a legacy durable-stage support: ${errorText(error)}`,
      };
    }
    if (code === 'STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_BASIS') {
      return {
        code: 'WORKING_SET_EXIT.ACCEPTANCE_MISSING',
        reason: `the legacy acceptance ref is missing or malformed: ${errorText(error)}`,
      };
    }
    if (code === 'STAGE_OPERATION_AUTHORIZATION.LEGACY_SUPPORT_INVALID') {
      return {
        code: 'WORKING_SET_EXIT.ACCEPTANCE_MISMATCH',
        reason: `the declared legacy support identity exists but its attributes / generation / cycle do not authorize this Stage/cycle: ${errorText(error)}`,
      };
    }
    if (code === 'STAGE_OPERATION_AUTHORIZATION.ROOT_UNRESOLVED') {
      return invalidRequest(`the target root cannot be resolved: ${errorText(error)}`);
    }
    return {
      code: 'WORKING_SET_EXIT.ACCEPTANCE_UNREADABLE',
      reason: `the legacy acceptance basis could not be verified (no verdict is drawn from a failed read): ${errorText(error)}`,
    };
  }
}

/* S76-A-T01: the retired S56 third basis (`dispositionedFindingsRefusal`) is
 * gone with its member. A non-PASS Review unit is never an acceptance source
 * here: the published basis requires a rebuilt `stage` support and the legacy
 * basis names a durable support identity. */

/**
 * ⓪ ONE exact Evidence acceptance validation: three ordered codes, decided
 * BEFORE the lock and BEFORE the batch re-resolution.
 */
function acceptanceRefusal(root: string, request: WorkingSetExitRequest): ExitReason | undefined {
  const basis = validateStageAcceptanceBasisRequest(request);
  if (!basis.ok) {
    // A declared legacy basis whose SHAPE does not close is still an ACCEPTANCE
    // defect, never a generic request defect: the caller named the basis but did
    // not prove an admissible durable support identity. Any other unclosable
    // shape (including the RETIRED third basis value) is a request defect — the
    // closed set is two members and an unknown value is never defaulted.
    if (request.acceptance_basis === LEGACY_ACCEPTANCE_BASIS) {
      return {
        code: 'WORKING_SET_EXIT.ACCEPTANCE_MISSING',
        reason: `the legacy acceptance basis declares no lawful durable stage-fact identity: ${basis.reason}`,
      };
    }
    return invalidRequest(basis.reason);
  }
  if (basis.selection.basis === PUBLISHED_ACCEPTANCE_BASIS) return publishedAcceptanceRefusal(root, request);
  return legacyAcceptanceRefusal(root, request);
}

// ---------------------------------------------------------------------------
// ② admission closure over the resulting set (existing validators only)
// ---------------------------------------------------------------------------

/**
 * The open-`HUMAN_REQUIRED` participant rule: a condition blocks ONLY when its
 * OWN participant facts (the finding + its qualifying dispositions) would leave
 * the active face with this batch. A same-Stage condition of ANOTHER cycle is a
 * RETAINED item — never de-structured into an orphan and never blocking.
 */
function humanRequiredRefusals(current: readonly MesFactEnvelope[], batchIds: ReadonlySet<string>): ExitReason[] {
  let conditions: ReturnType<typeof resolveHumanRequiredConditions>;
  try {
    conditions = resolveHumanRequiredConditions(current);
  } catch (error) {
    return [
      {
        code: 'WORKING_SET_EXIT.OWNER_NOT_HANDED_OVER',
        reason: `the durable HUMAN_REQUIRED relation could not be read (typed anomaly) — no exit while the handed-over owner set is unprovable: ${errorText(error)}`,
      },
    ];
  }
  const reasons: ExitReason[] = [];
  for (const condition of conditions) {
    const participantIds = [condition.finding.fact_id, ...condition.qualifyingDispositionRefs];
    if (!participantIds.some((id) => batchIds.has(id))) continue;
    reasons.push({
      code: 'WORKING_SET_EXIT.OWNER_NOT_HANDED_OVER',
      reason: `the Stage working set still carries an OPEN HUMAN_REQUIRED condition (${condition.finding.fact_id}) whose participant facts are inside the batch — its owner was never handed over, so it is never de-structured into an orphan`,
    });
  }
  return reasons;
}

/** Capability (c): the Stage's execution cleanup is closed. */
function cleanupPendingRefusals(batch: readonly MesFactEnvelope[]): ExitReason[] {
  let detail: ReturnType<typeof projectExecuteDetail>;
  try {
    detail = projectExecuteDetail(batch);
  } catch (error) {
    return [
      {
        code: 'WORKING_SET_EXIT.CLEANUP_PENDING',
        reason: `the Stage execution state cannot be projected (typed anomaly): ${errorText(error)}`,
      },
    ];
  }
  const pending = (detail.slices ?? []).filter((slice) => slice.cleanup_pending === true).map((slice) => slice.slice_id);
  if (pending.length === 0) return [];
  return [
    {
      code: 'WORKING_SET_EXIT.CLEANUP_PENDING',
      reason: `the Stage still carries unclosed execution cleanup (cleanup_pending) for slice(s) ${pending.join(', ')}`,
    },
  ];
}

/** Capability (d): an exact reference outside the batch never points INTO it. */
function danglingReferenceRefusals(
  resulting: readonly MesFactEnvelope[],
  batch: readonly MesFactEnvelope[],
): ExitReason[] {
  const removedFactIds = new Set<string>(batch.map((fact) => fact.fact_id));
  const removedTaskIds = new Set<string>();
  for (const fact of batch) {
    if (fact.fact_kind !== 'task') continue;
    const taskId = fact.scope?.task_id;
    if (typeof taskId === 'string' && taskId.length > 0) removedTaskIds.add(taskId);
  }
  for (const fact of resulting) {
    const record = fact as unknown as Record<string, unknown>;
    const refs: string[] = [];
    if (typeof record.blocked_by_task_id === 'string') refs.push(record.blocked_by_task_id);
    if (Array.isArray(record.depends_on_task_ids)) {
      for (const entry of record.depends_on_task_ids) if (typeof entry === 'string') refs.push(entry);
    }
    for (const ref of refs) {
      if (!removedFactIds.has(ref) && !removedTaskIds.has(ref)) continue;
      return [
        {
          code: 'WORKING_SET_EXIT.DANGLING_REFERENCE',
          reason: `retained fact ${JSON.stringify(fact.fact_id)} still holds the exact reference ${JSON.stringify(
            ref,
          )} to a Task inside the retiring batch`,
        },
      ];
    }
  }
  return [];
}

/**
 * The THREE existing validators over the resulting set, run WITHOUT
 * `closureViews`: the retained-terminal support exemption is carried by the
 * DURABLE-side scope, so this pass performs ZERO Evidence / Git reads.
 */
function admissionClosureRefusals(
  resulting: readonly MesFactEnvelope[],
  durableFactIds: ReadonlySet<string>,
): ExitReason[] {
  const supportScope = createSupportClosureScope({ durableFactIds });
  const reasons: ExitReason[] = [];
  const relationError = resolveTransactionBindingError(resulting, { supportScope });
  if (relationError !== undefined) {
    reasons.push({
      code: 'WORKING_SET_EXIT.OWNER_NOT_HANDED_OVER',
      reason: `the resulting set (current − batch, retained terminals included) fails its binding-critical relation closure — a necessary producer was never handed over: ${relationError}`,
    });
    return reasons;
  }
  const cohortError = unambiguousStageSupportCohortsError(resulting, supportScope);
  if (cohortError !== undefined) {
    reasons.push({
      code: 'WORKING_SET_EXIT.OWNER_NOT_HANDED_OVER',
      reason: `the resulting set would carry an ambiguous accepted-stage support cohort: ${cohortError}`,
    });
    return reasons;
  }
  const lineageError = verifyWorkLineageGraphError(resulting);
  if (lineageError !== undefined) {
    reasons.push({
      code: 'WORKING_SET_EXIT.OWNER_NOT_HANDED_OVER',
      reason: `the resulting set's Work lineage graph does not close: ${lineageError}`,
    });
  }
  return reasons;
}

// ---------------------------------------------------------------------------
// The ONE transaction operation
// ---------------------------------------------------------------------------

/**
 * Retire ONE Stage's Execute working set from the active face
 * (`.agents/contracts/brain/automation/rotation.md#/entities/mes-working-set-exit`). The caller names `(stage, cycle)` and the
 * declared acceptance identity; it never names a batch, a deletion list, a
 * resulting set, a retained set, an archive commit or a Git fact.
 *
 * Called ONLY after the Runtime half of the SAME `wol stage-rotation` call reported
 * `success` / `success-already`; this function itself never reads Git, never
 * verifies the archive and never records it.
 */
export function runWorkingSetExit(root: string, request: WorkingSetExitRequest): WorkingSetExitOutcome {
  const shape = shapeRefusal(request);
  if (shape !== undefined) return rejection([shape]);
  // The EXACT readers need the canonical path presentation (a realpath alias /
  // linked worktree is a real deployment shape): path normalization only, never
  // a second ref resolver.
  const canonicalRoot = realpathOrUndefined(root) ?? root;

  // ⓪ BEFORE the lock and BEFORE the batch re-resolution: the ONE exact Evidence
  // acceptance validation (three ordered codes), typed no-write.
  const acceptance = acceptanceRefusal(canonicalRoot, request);
  if (acceptance !== undefined) return rejection([acceptance]);

  const store = new MesSnapshotStore(root);
  let release: () => void;
  try {
    release = acquireTransactionLock(store.root);
  } catch (error) {
    if (error instanceof MesTransactionError && error.code === 'conflict') {
      return rejection([
        {
          code: 'WORKING_SET_EXIT.LOCK_BUSY',
          reason: `the MES transaction lock is held by a live writer — this operation never seizes it, never judges it stale by timeout and writes nothing: ${error.message}`,
        },
      ]);
    }
    return rejection([
      {
        code: 'WORKING_SET_EXIT.LOCK_BUSY',
        reason: `the MES transaction lock could not be acquired (zero write): ${errorText(error)}`,
      },
    ]);
  }
  try {
    // ① The batch is RE-RESOLVED by scope under THIS lock from the ONE durable
    // read of this pass.
    let facts: MesFactEnvelope[];
    try {
      facts = store.read();
    } catch (error) {
      return rejection([
        {
          code: 'WORKING_SET_EXIT.STORE_UNREADABLE',
          reason: `the MES snapshot cannot be read under the lock, so the batch cannot be re-resolved (zero write, replayable): ${
            error instanceof MesSnapshotStoreError ? `${error.code}: ${error.message}` : errorText(error)
          }`,
        },
      ]);
    }
    const batch = resolveStageBatchFacts(facts, request.stage, request.delivery_cycle_id);
    if (batch.length === 0) {
      // ④ An EMPTY batch means nothing leaves the active face: `already-exited`,
      // zero write, `previous` is NOT rotated. This is decided here (and only
      // here) — never by re-evaluating the predicate during a replay, and never
      // by "the acceptance identity is gone".
      return {
        state: 'already-exited',
        stage: request.stage,
        cycle_key: request.delivery_cycle_id,
        removed_fact_ids: [],
        preserved_fact_count: facts.length,
        resulting_fact_count: facts.length,
        previous_rotated: false,
      };
    }
    const batchIds = new Set(batch.map((fact) => fact.fact_id));
    const resulting = facts.filter((fact) => !batchIds.has(fact.fact_id));

    // ② The admission closure of the resulting set: the two Stage-capability
    // negatives, the HUMAN_REQUIRED participant rule and the THREE existing
    // validators (no closureViews, no Evidence / Git read).
    const durableFactIds = new Set(facts.map((fact) => fact.fact_id));
    const refusals: ExitReason[] = [
      ...humanRequiredRefusals(facts, batchIds),
      ...cleanupPendingRefusals(batch),
      ...danglingReferenceRefusals(resulting, batch),
    ];
    if (refusals.length === 0) refusals.push(...admissionClosureRefusals(resulting, durableFactIds));
    if (refusals.length > 0) return rejection(refusals);

    // ③ ONE atomic persistence of the EXPLICIT id set, under the SAME
    // previous/current discipline the store already owns (temp + fsync + rename,
    // `previous` written before `current` is replaced, an absent current is only
    // ever a first write and an unreadable one is never treated as empty). There
    // is deliberately NO `expected_pre_write` argument: this operation has no
    // cross-step pre-image binding (rotation entity「结果」条).
    try {
      const persisted = store.persistRetirementSnapshot(resulting);
      return {
        state: 'exited',
        stage: request.stage,
        cycle_key: request.delivery_cycle_id,
        removed_fact_ids: [...batchIds].sort(),
        preserved_fact_count: facts.length,
        resulting_fact_count: persisted.resulting_fact_count,
        snapshot_sha256: persisted.snapshot_sha256,
        previous_rotated: persisted.previous_rotated,
      };
    } catch (error) {
      // ④ The persistence window is reported AS IT IS: no automatic retry, no
      // rollback, no cross-step partial classifier — the call is replayable.
      return rejection([
        {
          code: 'WORKING_SET_EXIT.PERSIST_FAILED',
          reason: `the atomic persistence of the resulting set failed (current/previous are reported as they actually are, no automatic retry, replayable): ${
            error instanceof MesSnapshotStoreError ? `${error.code}: ${error.message}` : errorText(error)
          }`,
        },
      ]);
    }
  } finally {
    release();
  }
}
