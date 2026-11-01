#!/usr/bin/env node
/**
 * proofloop.ts — public proofloop CLI dispatcher (seam base).
 *
 *   proofloop <domain> <operation> [--request <root-relative-json>]
 *            [--json <closed-json>] [--project-root <path>]
 *
 * Contract:
 *  - stdout carries exactly ONE canonical JSON envelope; no natural-language
 *    prefix on success or refusal;
 *  - exit: 0 = completed/read-ready, 1 = usage/schema/runtime failure,
 *    2 = structured blocked/refused/no-write;
 *  - domain/operation come from the closed registry; unknown domain or
 *    operation fails closed (RUNTIME.SCHEMA_MISMATCH, exit 2) BEFORE any
 *    filesystem write and BEFORE any request input read;
 *  - the canonical trust root is asserted before any artifact path is used;
 *    `--project-root` is a consistency assertion, never an override;
 *  - a Freshness Preflight (`RUNTIME.STALE_DIST`, exit 2) refuses to execute a
 *    Runtime/Kernel build whose compiled outputs are older than the sources
 *    they were built from; it is anchored on the executing artifact, runs
 *    before any request input read / root resolution / write, and never builds;
 *  - the CLI never imports a harness SDK and never writes Receipts/Manifest/
 *    Context/Evidence directly.
 *
 * CLI cutover (bootstrap unlock): every legacy business-control domain
 * (authority/plan/context/stage/review/project/doctor/gate/recovery/cutover)
 * and its handlers/routes were removed — no fallback/compatibility alias
 * remains. The active mechanical routes are the deterministic Git boundary
 * adapter (`boundary close`), the dedicated mechanical Integration adapter
 * (`integration apply`), the mechanical Git worktree seam
 * (`worktree create|list|remove`) and the mechanical MES persistence adapter
 * (`mes materialize`; high-level semantic events only — never routing,
 * dispatch or next action).
 */

import { runBoundaryDomain } from './proofloop-boundary';
import { runIntegrationDomain } from './proofloop-integration';
import { runWorktreeDomain } from './proofloop-worktree';
import { runMesDomain } from './proofloop-mes';
import { runEvidenceDomain } from './proofloop-evidence';
import { runEnvelopeDomain } from './proofloop-envelope';
import { checkRuntimeFreshness } from './runtime-freshness';
import { readMesSeedRecord, isMesSeeded, readMesSnapshotFactsScoped, isMesInitialized } from '../mes/bootstrap';
import { assembleCycleClosureContext } from '../evidence/flow-evidence-publish';
import { readGitHead } from '../git-source';
import type { MesStatusTuple } from '../mes/bootstrap';
import {
  projectSparseStatus,
  projectDetailStatus,
  formatSparseStatus,
  formatDetailStatus,
  projectCycleFilteredStatus,
  projectCycleFilteredDetail,
  projectTerminalAdjunct,
  formatProjectTerminalAdjunct,
  selectWorkingSetRawFacts,
  MesStatusError,
} from '../mes/status';
import type { MesCycleFilteredStatus, MesDetailStatus } from '../mes/status';
import {
  mergeEvidenceViews,
  parseEvidenceBinding,
  rebuildEvidenceBindingViews,
  EvidenceBindingError,
} from '../evidence/evidence-binding';
import { readEvidenceUnit } from '../evidence/flow-evidence-read';
import { EvidenceError } from '../evidence/flow-evidence';
import type { EvidenceUnit } from '../evidence/flow-evidence';
import type { MesFactEnvelope } from '../mes/types';
import {
  CANONICAL_DOMAINS,
  CLI_EXIT,
  DOMAIN_REGISTRY,
  validateEvidenceBasisShape,
  PROOFLOOP_ROOT_ENV,
  PROOFLOOP_RUNTIME_VERSION,
  emitEnvelope,
  emitPacket,
  errorEnvelope,
  isCanonicalDomain,
  isCanonicalOperation,
  okEnvelope,
  parseCliArgs,
  resolveRequestInput,
  resolveTrustRoot,
  TrustRootError,
  type CliCommand,
  type CliEnvelope,
  type ParsedCliArgs,
} from './proofloop-common';

export interface ProofloopCliOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string | undefined>;
}

/**
 * Options of the read-only `proofloop status` observation entry.
 */
export interface StatusCliOptions {
  /** Bounded L2 detail projection requests (`proofloop status --detail`). */
  readonly detail: boolean;
  /** Structured JSON projection (`proofloop status --json`); false = human-readable. */
  readonly jsonOutput: boolean;
  /** Closed optional observation-surface `evidence_basis` input (PO-S11-A-14):
   * the owner-declared exact-ref shape; a malformed basis is a typed no-write
   * BEFORE any read and a missing basis leaves the status behavior unchanged.
   */
  readonly evidenceBasis?: unknown;
}

/**
 * Read-side provenance authority of the in-memory Evidence-derived relation
 * views: the Flow Evidence owner's own declared `authority_ref`
 * (.agents/contracts/framework/runtime.md#/entities/flow-evidence-owner). The
 * owner decorates its rebuild output with it. The views are NEVER persisted and
 * are NOT durable fact envelopes — the read side consumes them as an explicitly
 * declared derived class (`MesStatusProjectionOptions.derivedRelations`), so no
 * new authority, unit field, family key, controlled path layout or durable state
 * is introduced.
 */
const EVIDENCE_READ_AUTHORITY_REFS: readonly string[] = ['tech-spec/contracts.md#9'];

/** The owner-declared closed observation `evidence_basis` exact-ref shape. */
interface ObservationEvidenceBasis {
  readonly commit: string;
  readonly path: string;
  readonly sha256: string;
  readonly scope: {
    readonly kind: 'stage' | 'delivery';
    readonly stage_id?: string;
    readonly delivery_cycle_id: string;
  };
  readonly trusted_source_refs: readonly string[];
}

/**
 * (S13-A-T01 / PO-S13-A-01) Resolve the explicit observation basis into
 * in-memory Evidence-derived views through the SINGLE relation reconstruction
 * owner: the existing exact reader consumes the basis EXACTLY as parsed
 * (commit + root-relative path + content SHA-256 + authorized scope + trusted
 * source refs) and the owner's existing rebuild surface applies the shared
 * rebuild core. No second resolver / relation rebuild / durable pointer /
 * store is introduced and nothing is persisted; the owner's typed errors
 * propagate unchanged (mapped to a typed no-write envelope by the caller).
 */
function resolveObservationEvidenceViews(
  root: string,
  basisInput: ObservationEvidenceBasis | readonly ObservationEvidenceBasis[],
): readonly MesFactEnvelope[] {
  // (S30-A-T02 / PO-S30-A-08) Each named exact basis is read with its OWN
  // scope / trust check through the single owner — never one wide faked scope.
  const bases: readonly ObservationEvidenceBasis[] = Array.isArray(basisInput)
    ? (basisInput as readonly ObservationEvidenceBasis[])
    : [basisInput as ObservationEvidenceBasis];
  // (S34-A-T01 / PO-S34-A-01) The units of ONE subject closure are rebuilt
  // TOGETHER, in a single owner rebuild: the source-relationship fold (the real
  // independent verification carrier vs a PA-local copy of the same PVR
  // identity) is a property of the relation set, not of the input array order.
  // Rebuilding each basis in isolation and merging the results afterwards would
  // hand the caller's array order the verdict. The scope / trust check stays
  // per named basis (above and below) and the per-closure views are merged with
  // the SAME single merge owner — no second resolver, no widened scope.
  const groups = new Map<string, { readonly scope: ObservationEvidenceBasis['scope']; readonly refs: { commit: string; path: string; sha256: string }[]; readonly units: EvidenceUnit[] }>();
  for (const basis of bases) {
    const unit = readEvidenceUnit(root, {
      commit: basis.commit,
      path: basis.path,
      sha256: basis.sha256,
      scope: basis.scope,
      trusted_source_refs: basis.trusted_source_refs,
    });
    const key =
      basis.scope.kind === 'stage'
        ? `stage\u0000${basis.scope.stage_id as string}\u0000${basis.scope.delivery_cycle_id}`
        : `delivery\u0000${basis.scope.delivery_cycle_id}`;
    const group = groups.get(key);
    const ref = { commit: basis.commit, path: basis.path, sha256: basis.sha256 };
    if (group === undefined) {
      groups.set(key, { scope: basis.scope, refs: [ref], units: [unit] });
      continue;
    }
    if (group.refs.some((existing) => existing.commit === ref.commit && existing.path === ref.path && existing.sha256 === ref.sha256)) {
      continue; // the same exact ref named twice is one source, not two
    }
    group.refs.push(ref);
    group.units.push(unit);
  }
  const views: MesFactEnvelope[] = [];
  for (const group of groups.values()) {
    const binding = parseEvidenceBinding({
      evidence_refs: group.refs,
      subject:
        group.scope.kind === 'stage'
          ? { stage_id: group.scope.stage_id as string, delivery_cycle_id: group.scope.delivery_cycle_id }
          : { delivery_cycle_id: group.scope.delivery_cycle_id },
    });
    views.push(...rebuildEvidenceBindingViews(group.units, binding, EVIDENCE_READ_AUTHORITY_REFS));
  }
  return mergeEvidenceViews(views, []);
}

/**
 * (S13-A-T01 / PO-S13-A-02) The SINGLE merge point of the already-resolved
 * Evidence-derived views into the durable facts. Absent views → the durable
 * facts are returned untouched (byte-identical MES-only behavior).
 */
function mergeStatusFacts(
  facts: readonly MesFactEnvelope[],
  evidenceViews: readonly MesFactEnvelope[] | undefined,
): readonly MesFactEnvelope[] {
  return evidenceViews === undefined ? facts : mergeEvidenceViews(facts, evidenceViews);
}

/** The ONE closure-complete status input of one public observation. */
interface StatusClosureInput {
  /** durable facts folded with the observer's own basis and the bounded carriers. */
  readonly facts: readonly MesFactEnvelope[];
  /** in-memory relation carriers a pure projection may admit (never durable). */
  readonly derived: readonly MesFactEnvelope[];
}

/**
 * (S42-A-T01 / PO-S42-A-02, PO-S42-A-03, PO-S42-A-06) THE single status input
 * read: the scoped durable facts PLUS the bounded cycle-closure carriers of the
 * cycles those facts themselves name, assembled by the ONE assembly owner
 * (`assembleCycleClosureContext`) — the same entry the MES write boundary, the
 * Evidence publish gate and the accepted-Plan JIT use.
 *
 * Consequences, all intended: a legally CLOSED cycle whose terminal/support
 * carriers live only in published Evidence reads as closed here too (never
 * PRE_TERMINAL, never "multiple open"); a root with provably no published unit
 * carries no carrier and projects on the durable facts alone; a damaged
 * carrier read is a typed blocked envelope, never a silently durable-only
 * fallback (which is exactly the fork this consolidation removes). Nothing is
 * written; carriers are projection input only.
 */
function readStatusClosureInput(
  root: string,
  evidenceViews: readonly MesFactEnvelope[] | undefined,
): StatusClosureInput {
  // (S45-A-T01 / PO-S45-A-04) The SAME scoped read's RAW metadata is preserved
  // here as ADDRESS HINTS ONLY: `selectWorkingSetRawFacts` is still returned
  // verbatim (the selection, its ids/counts/order and the store's per-fact
  // validation range are untouched), and this layer never parses a cycle, never
  // lists a directory and never re-reads the snapshot. The address
  // qualification, ordering and path safety belong to the cycle-key/assembly
  // owner in `flow-evidence-publish.ts`; excluded carriers never become facts —
  // they are not handed to any projection, only named cycles are probed.
  let scopedMetadata: readonly unknown[] | undefined;
  const durable = readMesSnapshotFactsScoped(root, (rawFacts) => {
    scopedMetadata = rawFacts;
    return selectWorkingSetRawFacts(rawFacts);
  });
  const assembled = assembleCycleClosureContext(
    root,
    () => readGitHead(root),
    [],
    evidenceViews === undefined ? [durable] : [durable, evidenceViews],
    undefined,
    scopedMetadata,
  );
  if (!assembled.ok) {
    throw new Error(`cannot read the bounded cycle closure carriers of the durable cycles (${assembled.reason})`);
  }
  return {
    facts: assembled.context.facts,
    derived: evidenceViews === undefined ? assembled.context.carriers : [...evidenceViews, ...assembled.context.carriers],
  };
}

/**
 * (S13-A-T01 / PO-S13-A-05) The declared Evidence-derived relation class of one
 * public observation, threaded into every EXISTING pure projection so its input
 * admission can admit the single relation owner's in-memory relation carriers
 * WITHOUT widening or skipping the durable envelope gate. Absent → the
 * durable-only behaviour is byte-identical.
 */
type DeclaredDerivedRelations = readonly MesFactEnvelope[] | undefined;

function derivedProjectionOptions(derived: DeclaredDerivedRelations): { readonly derivedRelations?: readonly MesFactEnvelope[] } {
  return derived === undefined ? {} : { derivedRelations: derived };
}

/** Structured blocked error carrying its canonical finding code. */
export class CliBlockedError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'CliBlockedError';
    this.code = code;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function blockedCodeOf(error: unknown): string {
  if (error instanceof TrustRootError) return error.code;
  if (error instanceof CliBlockedError) return error.code;
  return 'RUNTIME.BLOCKED';
}

/**
 * Read-only `proofloop status` observation entry (S01-C-T02).
 *
 * Projects the durable bootstrap seed facts through the pure status/detail
 * projections (mes.md status L1/L2, .agents/contracts/framework/runtime.md#/entities/status-projection-contract):
 *   - `status` / `status --detail`      — deterministic human-readable view;
 *   - `status --json` / `status --json --detail` — same facts, structured.
 *
 * It NEVER writes facts, is NOT part of DOMAIN_REGISTRY / CANONICAL_DOMAINS
 * (no business-control/legacy domain is added — ADR-009/010, STATIC-05/14)
 * and fails closed (exit 2, structured finding) on a missing, corrupt,
 * not-fully-seeded or unknown root-bound store input without mutating
 * anything. Output never contains next_action / route / reasoning.
 */
export function runStatusDomain(root: string, options: StatusCliOptions): CliEnvelope {
  const command: CliCommand = { domain: 'status', operation: null };
  // (S13-A-T01 / PO-S13-A-01..04) Resolve the explicit observation
  // `evidence_basis` ONCE through the single relation reconstruction owner
  // BEFORE any status read; the resulting in-memory views are merged into the
  // durable facts below so EVERY existing pure projection reads the same
  // merged relation set. A malformed basis is a typed no-write (the dispatcher
  // rejects it before this entry; re-checked here for direct callers) and a
  // legal-shaped but foreign-scope / cross-cycle / untrusted-source /
  // digest-mismatched / escaping basis fails closed typed with zero writes.
  let evidenceViews: readonly MesFactEnvelope[] | undefined;
  if (options.evidenceBasis !== undefined) {
    const basisError = validateEvidenceBasisShape(options.evidenceBasis);
    if (basisError !== undefined) {
      return errorEnvelope(
        command,
        'RUNTIME.INPUT_INVALID',
        `evidence basis is not the owner-declared closed exact-ref shape: ${basisError}`,
      );
    }
    try {
      evidenceViews = resolveObservationEvidenceViews(
        root,
        options.evidenceBasis as ObservationEvidenceBasis | readonly ObservationEvidenceBasis[],
      );
    } catch (error) {
      if (error instanceof EvidenceError || error instanceof EvidenceBindingError) {
        return errorEnvelope(command, error.code, errorMessage(error));
      }
      return errorEnvelope(command, 'RUNTIME.BLOCKED', `cannot resolve the observation evidence basis: ${errorMessage(error)}`);
    }
  }
  let record: ReturnType<typeof readMesSeedRecord>;
  try {
    record = readMesSeedRecord(root);
  } catch (error) {
    return errorEnvelope(command, 'RUNTIME.BLOCKED', `cannot read MES status: ${errorMessage(error)}`);
  }
  // (EC-1 / CV S05-C-cv-1) isMesSeeded re-reads the snapshot store and can
  // fail closed on a corrupt/unreadable snapshot (MesSnapshotStoreError) —
  // the public entry must catch it and return ONE structured
  // RUNTIME.BLOCKED envelope, never throw.
  let seeded = false;
  if (record !== null) {
    try {
      seeded = isMesSeeded(root, selectWorkingSetRawFacts);
    } catch (error) {
      return errorEnvelope(command, 'RUNTIME.BLOCKED', `cannot read MES status: ${errorMessage(error)}`);
    }
  }
  if (!seeded) {
    // (Phase 6 / S05-C-T02) Post-recovery reachability + initialized-store
    // projection: when the store is MES-initialized (init metadata or a
    // legal existing seed) and its durable facts carry a current-cycle PVR/PA
    // or a recovery baseline, the public status derives the cycle-filtered
    // current status from the DURABLE facts alone — it never backfills missing
    // seed-owned facts and never revives PRE_MES_BOOTSTRAP. When the store is
    // initialized but has NO operational facts yet, the entry returns a typed
    // no-operational-state observation instead of demanding `seedMesBootstrap`
    // first (a fresh initialized store is legal).
    let initialized = false;
    try {
      initialized = isMesInitialized(root, selectWorkingSetRawFacts);
    } catch (error) {
      return errorEnvelope(command, 'RUNTIME.BLOCKED', `cannot read MES initialization state: ${errorMessage(error)}`);
    }
    return statusFromDurableFacts(
      root,
      command,
      options,
      record === null
        ? initialized
          ? 'MES initialized but no current operational state (no seed record / recovery baseline / current-cycle planning facts)'
          : 'MES store is not initialized (missing init metadata or seed)'
        : 'MES store is not fully seeded (seed record / snapshot facts mismatch)',
      initialized,
      evidenceViews,
    );
  }
  // (PO-S05-C-03) A SEEDED store may ALSO carry a newer legal NORMAL cycle
  // in its durable facts (a unique same-cycle in-flight candidate/accepted
  // planning binding — e.g. after a legal recovery baseline, the fresh
  // NORMAL cycle's PVR/PA). The public status must then project the CURRENT
  // durable cycle-filtered status instead of the stale seed tuple; the
  // seeded legacy projection below stays only when the durable facts carry
  // no newer current cycle. Typed AUTHORITY_GAP / RUNTIME.BLOCKED envelopes
  // are preserved and nothing is written or backfilled.
  const currentCycleEnvelope = seededStatusFromDurableFacts(root, command, options, evidenceViews);
  if (currentCycleEnvelope !== null) {
    return currentCycleEnvelope;
  }
  // After the early returns above, `record` is a non-null seed record and
  // the durable facts carry no newer current NORMAL cycle — seeded legacy
  // projection of the seed tuple.
  const seedRecord: NonNullable<typeof record> = record as NonNullable<typeof record>;
  try {
    // (repair CV S06-B-restart-cv-1 / contracts 2.3.1) The seeded legacy
    // projection stays primary, but when the DURABLE facts also carry a legal
    // terminal observation (a retained no-cycle legacy PROJECT_READY →
    // HISTORICAL_PROJECT_READY; a legal chain tip → CURRENT_PROJECT_READY; a
    // unique open cycle → PRE_TERMINAL), the public status exposes the
    // projection-only `project_terminal` adjunct in every form — never
    // invented, no write/backfill, same S06-A seam. Broken / ambiguous
    // terminal relations fail closed typed (STATIC-30/31).
    const statusInput = readStatusClosureInput(root, evidenceViews);
    const durableFacts = statusInput.facts;
    const adjunct = projectTerminalAdjunct(durableFacts, derivedProjectionOptions(statusInput.derived));
    // (M2-R2 Blocker 3) The legacy seed tuple remains readable as a historical
    // / bootstrap record (readMesSeedRecord keeps its full status incl.
    // counters), but the PUBLIC anomaly counters are durable-derived
    // projections (contracts §2.3 / Change F) — never projected from the seed
    // tuple, and `repair / human_required / recovery` have no closed durable
    // opening+closing predicate. The legacy fallback therefore projects the
    // seed's scope/phase only; no counters are invented.
    const seedStatusNoCounters: MesStatusTuple = {
      scope: seedRecord.status.scope,
      phase: seedRecord.status.phase,
    };
    const sparseBase = projectSparseStatus(seedStatusNoCounters);
    const detailBase = projectDetailStatus({ ...seedRecord, status: seedStatusNoCounters });
    const result = options.detail
      ? options.jsonOutput
        ? adjunct !== undefined
          ? { ...detailBase, project_terminal: adjunct }
          : detailBase
        : formatDetailStatus(
            adjunct !== undefined ? { ...detailBase, project_terminal: adjunct } : detailBase,
          )
      : options.jsonOutput
        ? adjunct !== undefined
          ? { ...sparseBase, project_terminal: adjunct }
          : sparseBase
        : formatSparseStatus(sparseBase) +
          (adjunct !== undefined ? `\n${formatProjectTerminalAdjunct(adjunct)}` : '');
    return okEnvelope(command, result);
  } catch (error) {
    if (error instanceof MesStatusError && error.code === 'authority-gap') {
      return errorEnvelope(command, 'AUTHORITY_GAP', `cannot project seeded MES status: ${errorMessage(error)}`);
    }
    return errorEnvelope(command, 'RUNTIME.BLOCKED', `cannot project MES status: ${errorMessage(error)}`);
  }
}

/**
 * (S05-C-T02 / PO-S05-C-03) Post-recovery cycle-filtered status observation
 * path: reads the durable snapshot facts and — only when the store carries a
 * legal recovery baseline — projects the current NORMAL cycle status
 * (cycle-filtered, evaluated from the durable facts' unique same-cycle
 * in-flight binding). The read NEVER writes: no missing seed-owned facts are
 * backfilled and PRE_MES_BOOTSTRAP stays permanently closed. When the
 * current-cycle observation path cannot be proven from the Authority, the
 * entry stops with a typed AUTHORITY_GAP refusal instead of inventing
 * semantics.
 */
/**
 * True when the durable facts carry at least one cycle-bearing in-flight
 * candidate/accepted planning binding (PVR/PA with a non-empty
 * `plan_binding.delivery_cycle_id`). Used by every durable-facts status
 * projection path.
 */
function hasCurrentCyclePlanningBinding(facts: readonly MesFactEnvelope[]): boolean {
  return facts.some(
    (fact) =>
      (fact.fact_kind === 'planning_verification_result' || fact.fact_kind === 'plan_acceptance') &&
      fact.plan_binding !== undefined &&
      fact.plan_binding.delivery_cycle_id !== undefined &&
      fact.plan_binding.delivery_cycle_id.length > 0,
  );
}

/**
 * (Phase 6 / S05-C-T02 / PO-S05-C-03) Durable-facts status observation path:
 * reads the durable snapshot facts and projects the current NORMAL cycle
 * status from the DURABLE facts alone (never backfilling missing seed-owned
 * facts and never reviving PRE_MES_BOOTSTRAP).
 *
 * Hard boundary (repair review): a normal current-cycle PVR/PA binding may
 * project status ONLY when the store is MES-initialized. An uninitialized
 * store that nevertheless carries normal Planning facts must fail closed
 * with RUNTIME.BLOCKED — raw facts in an uninitialized store never produce a
 * normal PLANNING projection. Legal recovery `recovery_baseline` evidence
 * keeps its existing projection rule unchanged.
 *
 * The read NEVER writes; when no provable current-cycle observation exists
 * the entry stops with the typed `missingMessage` instead of inventing
 * semantics.
 */
function statusFromDurableFacts(
  root: string,
  command: CliCommand,
  options: StatusCliOptions,
  missingMessage: string,
  initialized: boolean,
  evidenceViews: readonly MesFactEnvelope[] | undefined,
): CliEnvelope {
  let input: StatusClosureInput;
  try {
    input = readStatusClosureInput(root, evidenceViews);
  } catch (error) {
    return errorEnvelope(command, 'RUNTIME.BLOCKED', `cannot read MES snapshot facts: ${errorMessage(error)}`);
  }
  const mergedFacts = input.facts;
  // Legal recovery baseline (S05-C-T02 / PO-S05-C-03): a store carrying a
  // recovery_baseline observes via the recovery contract — no init metadata
  // or seed record is required, and the current-cycle PVR/PA written on top
  // of the baseline projects as before (retained unchanged, not rebuilt).
  const hasRecoveryBaseline = mergedFacts.some((fact) => fact.fact_kind === 'recovery_baseline');
  if (hasRecoveryBaseline) {
    return projectCurrentCycleEnvelope(command, options, mergedFacts, input.derived);
  }
  // Pure NORMAL current-cycle projection requires an initialized store: an
  // uninitialized store carrying raw PVR/PA facts must fail closed (hard
  // boundary) — raw facts in an uninitialized store never produce a normal
  // PLANNING projection.
  if (hasCurrentCyclePlanningBinding(mergedFacts)) {
    if (!initialized) {
      return errorEnvelope(
        command,
        'RUNTIME.BLOCKED',
        'MES store is not initialized (missing init metadata or seed) — cannot project normal Planning status from raw durable facts',
      );
    }
    return projectCurrentCycleEnvelope(command, options, mergedFacts, input.derived);
  }
  return errorEnvelope(command, 'RUNTIME.BLOCKED', missingMessage);
}

/**
 * (PO-S05-C-03) Seeded-store current-cycle observation: when a seeded store
 * ALSO contains a newer legal NORMAL cycle — its durable facts carry at least
 * one cycle-bearing in-flight candidate/accepted planning binding (PVR/PA
 * with a non-empty `plan_binding.delivery_cycle_id`) — the public status
 * projects the CURRENT durable cycle-filtered status instead of the stale
 * seed tuple.
 *
 * Returns `null` when the durable facts carry NO current-cycle planning
 * binding (a purely legacy seeded store — the caller keeps the seeded legacy
 * projection of the seed tuple). A present but ambiguous / unprovable current
 * cycle fails closed with the typed envelope — the stale seed tuple is never
 * returned and nothing is written or backfilled.
 */
function seededStatusFromDurableFacts(
  root: string,
  command: CliCommand,
  options: StatusCliOptions,
  evidenceViews: readonly MesFactEnvelope[] | undefined,
): CliEnvelope | null {
  let input: StatusClosureInput;
  try {
    input = readStatusClosureInput(root, evidenceViews);
  } catch (error) {
    return errorEnvelope(command, 'RUNTIME.BLOCKED', `cannot read MES snapshot facts: ${errorMessage(error)}`);
  }
  const mergedFacts = input.facts;
  if (!hasCurrentCyclePlanningBinding(mergedFacts)) {
    return null;
  }
  return projectCurrentCycleEnvelope(command, options, mergedFacts, input.derived);
}

/**
 * (S21-B-T01 / REQ-3 · tech-spec/acceptance.md#/entities/REQ-3-status-default-display-layering,
 * tech-spec/contracts.md#1 分层边界 / §2.6 最小展示)
 *
 * DEFAULT display layer of a project-level cycle-frontier observation
 * (`between-stage` / `cycle-closed`).
 *
 * The internal judgement basis is the enumerated accepted-stage support set
 * (which old Stages closed the current cycle); the default Brain-facing
 * observation must NOT re-inject that list. The default layer therefore carries
 * only what a Brain needs to act without reading the full provenance:
 *
 *   - `cycle_id` / `observation` — stable identity of the current cycle and of
 *     the project-level observation;
 *   - `accepted_stage_support_count` — the L1 count, not the enumeration;
 *   - `latest_accepted_stage` — the necessary predecessor hint (the most recent
 *     accepted Stage of the current cycle), never a Stage the surface invents
 *     or selects for the next step;
 *   - the L1 anomaly counters (incl. the cycle-level OPEN `HUMAN_REQUIRED`
 *     count) and the EXISTING `project_terminal` adjunct (the terminal
 *     conclusion) — both unchanged, never recomputed here.
 *
 * Every value is read off the SAME projections the `--detail` form uses; no
 * currentness / terminal / rejection decision is derived here, and no second
 * status projection source is introduced (HP-015 / HP-016).
 */
function projectCycleFrontierDefaultLayer(
  current: MesCycleFilteredStatus,
  detail: MesDetailStatus,
): Record<string, unknown> {
  const supportIds = detail.accepted_stage_support_ids ?? [];
  const latest = supportIds.length > 0 ? supportIds[supportIds.length - 1] : undefined;
  return {
    cycle_id: current.cycle_id,
    observation: current.observation,
    accepted_stage_support_count: supportIds.length,
    ...(latest !== undefined ? { latest_accepted_stage: latest } : {}),
    ...(detail.counters !== undefined ? { counters: detail.counters } : {}),
    ...(detail.project_terminal !== undefined ? { project_terminal: detail.project_terminal } : {}),
  };
}

/**
 * (S21-B-T01) Human-readable rendering of the DEFAULT cycle-frontier layer —
 * the same information as `projectCycleFrontierDefaultLayer` without ever
 * printing the completed old Stage id list. The `L1` counters are rendered by
 * the existing `formatSparseStatus` (single counter renderer) and the terminal
 * line by `formatProjectTerminalAdjunct`; nothing is duplicated here.
 */
function formatCycleFrontierDefaultLine(
  current: MesCycleFilteredStatus,
  detail: MesDetailStatus,
): string {
  const supportIds = detail.accepted_stage_support_ids ?? [];
  const latest = supportIds.length > 0 ? supportIds[supportIds.length - 1] : undefined;
  return [
    current.cycle_id,
    current.observation ?? 'between-stage',
    `accepted_stage_support_count=${supportIds.length}`,
    ...(latest !== undefined ? [`latest_accepted_stage=${latest}`] : []),
  ].join(' / ');
}

/**
 * Shared current-cycle projection envelope: cycle-filtered status (and, for
 * `--detail`, the bounded binding detail) projected from the durable facts.
 * Failures map to the typed envelopes: `AUTHORITY_GAP` when the current-cycle
 * observation path cannot be proven from the Authority, `RUNTIME.BLOCKED`
 * otherwise. Read-only: never writes, never backfills, emits no route / next
 * action / reasoning (HP-001 / HP-007 / STATIC-05).
 */
function projectCurrentCycleEnvelope(
  command: CliCommand,
  options: StatusCliOptions,
  facts: readonly MesFactEnvelope[],
  derivedRelations: DeclaredDerivedRelations,
): CliEnvelope {
  try {
    const current = projectCycleFilteredStatus(facts, derivedProjectionOptions(derivedRelations));
    const adjunct = projectTerminalAdjunct(facts, derivedProjectionOptions(derivedRelations));
    // (Change D / STATIC-35 + post-terminal conformance audit repair)
    // Legitimate project-level observations with no unique in-flight Stage:
    // the open-cycle Stage-to-Stage boundary (PRE_TERMINAL) and the CLOSED
    // current cycle whose validated terminal is the unique chain tip
    // (CURRENT_PROJECT_READY). The public surface reports the project-level
    // observation and NEVER invents a Stage or picks the next one (Brain +
    // Map own next-Stage selection).
    if (current.observation === 'between-stage' || current.observation === 'cycle-closed') {
      const detail = projectCycleFilteredDetail(facts, derivedProjectionOptions(derivedRelations));
      // (Reviewer Finding 2) Public-surface L1/L2 boundary: plain status
      // carries the L1 counters (terminal + accepted supports + anomaly
      // counters); --detail additionally carries the open condition locality
      // (L2). JSON plain must NOT unconditionally leak open_human_required —
      // only --detail does.
      if (options.jsonOutput) {
        // (final review / .agents/contracts/framework/runtime.md#/entities/current-terminal-public-status) The projection-only
        // `project_terminal` adjunct must appear in BOTH JSON result forms
        // (plain AND --detail) — stage-scoped JSON already carries it; the
        // between-stage JSON plain must not drop it. L2
        // `open_human_required` stays --detail-only.
        // (S21-B-T01 / REQ-3 + tech-spec/contracts.md#1 / §2.6 最小展示)
        // DEFAULT DISPLAY LAYERING: the internal judgement basis (the
        // enumerated accepted-stage support ids) and the default Brain-facing
        // observation are two different things. The default layer carries only
        // stable identifiers (current cycle + observation + accepted-stage
        // COUNT + the necessary predecessor hint), the L1 counters and the
        // existing terminal adjunct — it never injects the completed old Stage
        // list. `--detail` (the existing flag) still returns the COMPLETE
        // basis. Nothing here changes a currentness / terminal / rejection
        // decision: every value is read off the SAME projections as before.
        const defaultLayer = projectCycleFrontierDefaultLayer(current, detail);
        const result = options.detail ? detail : defaultLayer;
        return okEnvelope(command, result);
      }
      const terminalLine =
        detail.project_terminal !== undefined
          ? formatProjectTerminalAdjunct(detail.project_terminal)
          : 'project_terminal=PRE_TERMINAL';
      // (final review) `formatDetailStatus` ALREADY renders the
      // project_terminal line (plus accepted supports, counters and the L2
      // open_human_required locality) — prepending `terminalLine` there
      // would duplicate the terminal line. Only the PLAIN human form
      // prepends it once.
      const human = options.detail
        ? formatDetailStatus(detail)
        : [
            terminalLine,
            formatCycleFrontierDefaultLine(current, detail),
            formatSparseStatus({ ...(detail.counters !== undefined ? { counters: detail.counters } : {}) }),
          ]
            .filter((line) => line.length > 0)
            .join('\n');
      return okEnvelope(command, human);
    }
    // (M2-1B / Change F) Thread the DERIVED L1 counters from the durable facts
    // through to the sparse tuple (projectSparseStatus surfaces non-zero ones).
    const tuple: MesStatusTuple = {
      scope: current.scope as string,
      phase: current.phase as string,
      ...(current.counters !== undefined ? { counters: current.counters } : {}),
    };
    // (PO-S06-B-01) The projection-only `project_terminal` adjunct (contracts
    // 2.3.1) is exposed by the PUBLIC status surface in BOTH sparse forms
    // (human + JSON) when a current cycle/terminal observation is provable —
    // not only in `--detail` (which already carries it through
    // projectCycleFilteredDetail / formatDetailStatus). Reuses the S06-A
    // projection seam (projectTerminalAdjunct); nothing is written, no
    // second store/pointer, no route/next-action (STATIC-14/30/31).
    const result = options.detail
      ? options.jsonOutput
        ? projectCycleFilteredDetail(facts, derivedProjectionOptions(derivedRelations))
        : formatDetailStatus(projectCycleFilteredDetail(facts, derivedProjectionOptions(derivedRelations)))
      : options.jsonOutput
        ? {
            ...projectSparseStatus(tuple),
            ...(adjunct !== undefined ? { project_terminal: adjunct } : {}),
          }
        : formatSparseStatus(projectSparseStatus(tuple)) +
          (adjunct !== undefined ? `\n${formatProjectTerminalAdjunct(adjunct)}` : '');
    return okEnvelope(command, result);
  } catch (error) {
    if (error instanceof MesStatusError && error.code === 'authority-gap') {
      return errorEnvelope(command, 'AUTHORITY_GAP', `cannot project cycle-filtered MES status: ${errorMessage(error)}`);
    }
    return errorEnvelope(command, 'RUNTIME.BLOCKED', `cannot project MES status: ${errorMessage(error)}`);
  }
}

function usageText(): string {
  return (
    'proofloop <domain> <operation> [--request <root-relative-json>] ' +
    '[--json <closed-json>] [--project-root <path>]'
  );
}

function usageEnvelope(message: string): CliEnvelope {
  return errorEnvelope(
    { domain: null, operation: null },
    'USAGE',
    `usage: ${usageText()}${message.length > 0 ? ` — ${message}` : ''}`,
  );
}

/**
 * Run the proofloop CLI for the given argv and return the exit code.
 * Prints exactly one canonical JSON envelope to stdout in every path.
 */
export function proofloopCli(
  argv: readonly string[],
  options: ProofloopCliOptions = {},
): number {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();

  let parsed: ParsedCliArgs;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    emitEnvelope(usageEnvelope(errorMessage(error)));
    return CLI_EXIT.USAGE;
  }

  const command: CliCommand = {
    domain: parsed.positionals[0] ?? null,
    operation: parsed.positionals[1] ?? null,
  };

  // (S22-A-T01 / DEV-04 / PO-S22-A-01) Freshness Preflight. The public entry
  // refuses to execute a build whose compiled outputs are older than the
  // sources they were produced from — "the source was edited but nobody
  // rebuilt" must never silently run stale product code. It runs BEFORE help /
  // version / any domain dispatch, BEFORE the trust-root resolution and BEFORE
  // any request input is read, so it cannot be bypassed by a caller (no flag,
  // no `--project-root`, no `PROOFLOOP_ROOT`), it follows the EXECUTING
  // artifact (`__dirname`, never cwd), and it never builds or writes anything.
  const freshness = checkRuntimeFreshness();
  if (!freshness.fresh) {
    emitEnvelope(errorEnvelope(command, freshness.code, freshness.message));
    return CLI_EXIT.BLOCKED;
  }

  if (parsed.help) {
    emitEnvelope(
      okEnvelope(command, { usage: usageText(), domains: [...CANONICAL_DOMAINS] }),
    );
    return CLI_EXIT.OK;
  }
  if (parsed.version) {
    emitEnvelope(okEnvelope(command, { version: PROOFLOOP_RUNTIME_VERSION }));
    return CLI_EXIT.OK;
  }

  // status: the ONLY read-only top-level observation entry. It is handled
  // BEFORE the closed-registry checks, never enters DOMAIN_REGISTRY /
  // CANONICAL_DOMAINS, accepts no request input, and never writes facts.
  if (parsed.positionals[0] === 'status') {
    const statusCommand: CliCommand = { domain: 'status', operation: null };
    if (parsed.positionals.length !== 1) {
      emitEnvelope(
        errorEnvelope(
          statusCommand,
          'RUNTIME.SCHEMA_MISMATCH',
          `status is a top-level read-only entry and takes no <operation> (received: ${parsed.positionals.slice(1).join(' ')})`,
        ),
      );
      return CLI_EXIT.BLOCKED;
    }
    if (parsed.stage !== undefined) {
      emitEnvelope(
        errorEnvelope(
          statusCommand,
          'RUNTIME.INPUT_INVALID',
          'status accepts no --stage scope selector; read the seeded status without a stage filter',
        ),
      );
      return CLI_EXIT.BLOCKED;
    }
    if (parsed.requestPath !== undefined || parsed.jsonInput !== undefined) {
      emitEnvelope(
        errorEnvelope(
          statusCommand,
          'RUNTIME.INPUT_INVALID',
          'status accepts no request input; use a bare --json for structured output',
        ),
      );
      return CLI_EXIT.BLOCKED;
    }
    if (parsed.wire === true) {
      // S43-B-T01 / PO-S43-B-01: `--wire` is declared for `envelope construct`
      // only. The read-only status entry refuses it typed BEFORE any read —
      // never silently ignoring a declared option.
      emitEnvelope(
        errorEnvelope(
          statusCommand,
          'RUNTIME.INPUT_INVALID',
          'status accepts no --wire: the bare-packet wire output applies to "envelope construct" only',
        ),
      );
      return CLI_EXIT.BLOCKED;
    }
    let statusRoot: string;
    try {
      const explicitRoot = parsed.projectRoot ?? env[PROOFLOOP_ROOT_ENV];
      statusRoot = resolveTrustRoot({ explicitRoot, cwd }).root;
    } catch (error) {
      emitEnvelope(errorEnvelope(statusCommand, blockedCodeOf(error), errorMessage(error)));
      return CLI_EXIT.BLOCKED;
    }
    let evidenceBasisInput: unknown;
    if (parsed.evidenceBasis !== undefined) {
      // PO-S11-A-14: the observation surface accepts ONLY the owner-declared
      // closed `evidence_basis` exact-ref shape; a malformed basis is a typed
      // no-write BEFORE any read, never silently ignored.
      let parsedBasis: unknown;
      try {
        parsedBasis = JSON.parse(parsed.evidenceBasis) as unknown;
      } catch {
        emitEnvelope(
          errorEnvelope(statusCommand, 'RUNTIME.INPUT_INVALID', '--evidence-basis must be valid closed JSON'),
        );
        return CLI_EXIT.BLOCKED;
      }
      const basisError = validateEvidenceBasisShape(parsedBasis);
      if (basisError !== undefined) {
        emitEnvelope(
          errorEnvelope(statusCommand, 'RUNTIME.INPUT_INVALID', `--evidence-basis is not the owner-declared closed exact-ref shape: ${basisError}`),
        );
        return CLI_EXIT.BLOCKED;
      }
      evidenceBasisInput = parsedBasis;
    }
    const statusEnvelope = runStatusDomain(statusRoot, {
      detail: parsed.detail ?? false,
      jsonOutput: parsed.jsonOutput ?? false,
      ...(evidenceBasisInput !== undefined ? { evidenceBasis: evidenceBasisInput } : {}),
    });
    emitEnvelope(statusEnvelope);
    return statusEnvelope.ok ? CLI_EXIT.OK : CLI_EXIT.BLOCKED;
  }
  if (parsed.positionals.length < 2) {
    emitEnvelope(
      usageEnvelope(
        parsed.positionals.length === 0
          ? ''
          : `missing <operation> for domain "${parsed.positionals[0]}"`,
      ),
    );
    return CLI_EXIT.USAGE;
  }
  // Closed positional count — exactly <domain> <operation>; any extra
  // positional fails closed (exit 2) BEFORE the root assertion, the request
  // input read or any handler runs.
  if (parsed.positionals.length > 2) {
    emitEnvelope(
      errorEnvelope(
        command,
        'RUNTIME.SCHEMA_MISMATCH',
        `too many positional arguments: expected exactly "<domain> <operation>", received ${parsed.positionals.length} (${parsed.positionals.join(' ')})`,
      ),
    );
    return CLI_EXIT.BLOCKED;
  }

  // Canonical trust root assertion — before any artifact path/domain handling.
  let root: string;
  try {
    const explicitRoot = parsed.projectRoot ?? env[PROOFLOOP_ROOT_ENV];
    const resolution = resolveTrustRoot({ explicitRoot, cwd });
    root = resolution.root;
  } catch (error) {
    emitEnvelope(
      errorEnvelope(command, blockedCodeOf(error), errorMessage(error)),
    );
    return CLI_EXIT.BLOCKED;
  }

  // Closed domain/operation check: fail closed BEFORE any write and BEFORE
  // any request input read.
  const domain = command.domain as string;
  const operation = command.operation as string;
  if (!isCanonicalDomain(domain)) {
    emitEnvelope(
      errorEnvelope(
        command,
        'RUNTIME.SCHEMA_MISMATCH',
        `unknown domain "${domain}" (closed set: ${CANONICAL_DOMAINS.join('|')})`,
      ),
    );
    return CLI_EXIT.BLOCKED;
  }
  if (!isCanonicalOperation(domain, operation)) {
    emitEnvelope(
      errorEnvelope(
        command,
        'RUNTIME.SCHEMA_MISMATCH',
        `unknown operation "${operation}" for domain "${domain}" (closed set: ${DOMAIN_REGISTRY[domain].operations.join('|')})`,
      ),
    );
    return CLI_EXIT.BLOCKED;
  }

  // S43-B-T01 / PO-S43-B-01: `--wire` is declared for the closed
  // `envelope construct` operation only. Every other domain/operation refuses
  // it typed BEFORE the request input is read (no write, never silently
  // ignored, no second command surface).
  if (parsed.wire === true && !(domain === 'envelope' && operation === 'construct')) {
    emitEnvelope(
      errorEnvelope(
        command,
        'RUNTIME.INPUT_INVALID',
        `--wire applies to "envelope construct" only (received "${domain} ${operation}") — the bare-packet body is the construct send content, not a transport for other operations`,
      ),
    );
    return CLI_EXIT.BLOCKED;
  }

  // Closed request input: root-bound/no-follow `--request` file or inline
  // `--json`; unknown fields / conflicts fail closed BEFORE any handler runs
  // (dispatcher maps every failure to exit 2, no write).
  const requestValidation = resolveRequestInput(root, command, parsed);
  if (!requestValidation.ok) {
    emitEnvelope(errorEnvelope(command, requestValidation.code, requestValidation.message));
    return CLI_EXIT.BLOCKED;
  }

  // boundary: the mechanical deterministic Git adapter. It owns only
  // mechanical status/index/stage/commit/post-commit checks; Brain still owns
  // boundary selection and all recovery decisions.
  if (domain === 'boundary') {
    const envelope = runBoundaryDomain(root, command, requestValidation.request);
    emitEnvelope(envelope);
    return !envelope.ok && envelope.findings.some((finding) => finding.code === 'USAGE')
      ? CLI_EXIT.USAGE
      : envelope.ok ? CLI_EXIT.OK : CLI_EXIT.BLOCKED;
  }

  // integration: the dedicated mechanical Integration adapter. It is NOT a
  // `boundary close` boundary type; it owns only the deterministic Git
  // transaction (prechecks / candidate shape / stale-base / scope / conflict
  // precheck / staged apply / commit / post-commit). Brain still owns the
  // ready (CV PASS + durable candidate ref) and all recovery decisions.
  if (domain === 'integration') {
    const envelope = runIntegrationDomain(root, command, requestValidation.request);
    emitEnvelope(envelope);
    return !envelope.ok && envelope.findings.some((finding) => finding.code === 'USAGE')
      ? CLI_EXIT.USAGE
      : envelope.ok ? CLI_EXIT.OK : CLI_EXIT.BLOCKED;
  }

  // worktree: the mechanical Git worktree seam adapter. It exposes the
  // existing git-worktree primitives (create/list/remove) as the ONLY
  // agent-facing lane seam; it owns no Execute lifecycle decision. Brain
  // still decides WHEN/WHICH Slice lane and the cleanup timing.
  if (domain === 'worktree') {
    const envelope = runWorktreeDomain(root, command, requestValidation.request);
    emitEnvelope(envelope);
    return !envelope.ok && envelope.findings.some((finding) => finding.code === 'USAGE')
      ? CLI_EXIT.USAGE
      : envelope.ok ? CLI_EXIT.OK : CLI_EXIT.BLOCKED;
  }

  // mes: the mechanical MES persistence adapter. It owns only the
  // deterministic high-level-semantic-event → durable-fact materialization and
  // the atomic transaction; Brain owns accept/arbitrate/transition and all
  // routing / recovery decisions.
  if (domain === 'mes') {
    const envelope = runMesDomain(root, command, requestValidation.request);
    emitEnvelope(envelope);
    return !envelope.ok && envelope.findings.some((finding) => finding.code === 'USAGE')
      ? CLI_EXIT.USAGE
      : envelope.ok ? CLI_EXIT.OK : CLI_EXIT.BLOCKED;
  }
  // evidence: the controlled Flow Evidence mechanical entry (PO-S11-A-14..16).
  // `evidence publish|read` is the ONLY public entry that can select the
  // controlled `evidence-publish` purpose; public `boundary close` can never
  // choose that purpose or a destination. The adapter resolves the closed
  // request (family/subject/basis/event) through the A-T05 publish transaction
  // and the owner-declared `evidence_basis` through the A-T01 exact reader;
  // the caller can never supply a destination path, durable facts, snapshot or
  // current chain pointer.
  if (domain === 'evidence') {
    const envelope = runEvidenceDomain(root, command, requestValidation.request);
    emitEnvelope(envelope);
    return !envelope.ok && envelope.findings.some((finding) => finding.code === 'USAGE')
      ? CLI_EXIT.USAGE
      : envelope.ok ? CLI_EXIT.OK : CLI_EXIT.BLOCKED;
  }
// envelope: the agent-facing closed mechanical envelope entry (S15-E-T01).
  // It only constructs/validates closed message kinds through the registry —
  // no MES/Git/file write, no route, no dispatch; the adapter delegates to
  // the same `envelopeEntry` and never copies family rules.
  if (domain === 'envelope') {
    const envelope = runEnvelopeDomain(root, command, requestValidation.request, { wire: parsed.wire === true });
    if (parsed.wire === true && envelope.ok) {
      // S43-B-T01 / PO-S43-B-01: `--wire` prints the bare, same-source
      // validated packet (the construct send content) — never the
      // `{kind,payload}` request wrapper and never this CLI result envelope.
      emitPacket(envelope.result);
      return CLI_EXIT.OK;
    }
    emitEnvelope(envelope);
    return !envelope.ok && envelope.findings.some((finding) => finding.code === 'USAGE')
      ? CLI_EXIT.USAGE
      : envelope.ok ? CLI_EXIT.OK : CLI_EXIT.BLOCKED;
  }
  // The closed operation is known but has no handler yet.
  emitEnvelope(
    errorEnvelope(
      command,
      'RUNTIME.NOT_IMPLEMENTED',
      `operation "${domain} ${operation}" is a closed command without a handler yet`,
    ),
  );
  return CLI_EXIT.BLOCKED;
}

if (require.main === module) {
  void (async () => {
    process.exitCode = await proofloopCli(process.argv.slice(2));
  })();
}