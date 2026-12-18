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

import { collectBoundaryEntryShapeFindings, runBoundaryDomain } from './proofloop-boundary';
import { collectIntegrationEntryShapeFindings, runIntegrationDomain } from './proofloop-integration';
import { collectWorktreeRequestShapeFindings, runWorktreeDomain } from './proofloop-worktree';
import { collectMesRequestShapeFindings, runMesDomain } from './proofloop-mes';
import { collectWolEntryShapeFindings, runWolDomain } from './proofloop-wol';
import { runEvidenceDomain } from './proofloop-evidence';
import { collectEnvelopeRequestShapeFindings, runEnvelopeDomain } from './proofloop-envelope';
import { describeShape, SHAPE_SURFACES } from './shape-visibility';
import { checkRuntimeFreshness } from './runtime-freshness';
import { readMesSeedRecord, isMesSeeded, readMesSnapshotFacts, readMesSnapshotFactsScoped, isMesInitialized } from '../mes/bootstrap';
import { validateMesFactEnvelope } from '../mes/validate';
// (S98-C-T01 / PO-S98-C-01) the ONE open-cycle owner + the canonical Stage-ID
// predicate the diagnostic ADDRESS reuses (never a second resolver / regex copy).
import { resolveCurrentOpenCycle } from '../mes/cycle';
import { isCanonicalStageId } from '@proofloop/kernel';
import {
  assembleCycleClosureContext,
  describeUnboundPlanningCarriers,
  EVIDENCE_READ_AUTHORITY_REFS,
  readCycleAcceptedStageSupportViews,
  readCyclePlanningEvidenceViews,
  readCycleReviewFindingViews,
  listCyclePlanningCarrierChain,
} from '../evidence/flow-evidence-publish';
import type { CyclePlanningCarrierGeneration, CyclePlanningCarrierRef } from '../evidence/flow-evidence-publish';
import {
  formatStatusCue,
  projectStatusCues,
  sliceFrontierStateTokens,
  unresolvedRecoveryIncidentCueTokens,
  withStatusCuePointer,
} from '../mes/status-cue';
import type { StatusCue } from '../mes/status-cue';
import { readGitHead } from '../git-source';
import { acquireTransactionLock, MesTransactionError } from '../mes/transaction';
import { execFileSync } from 'node:child_process';
import { CANONICAL_PROJECT_STAGE_MAP_PATH, parseStageMap } from '../vnext/stage-map';
import { LANE_START_EVENT_KIND } from '../mes/semantic-event-lane';
import { TASK_START_EVENT_KIND } from '../mes/semantic-event-task-start';
import type { MesStageMapInput, MesStageMapRow } from '../mes/status';
// (S82-A-T01 / PO-S82-A-01..A-07) The C3 Planning-window bounded Git-metadata
// read and its input type — metadata only, threaded into every pure projection.
import { readPlanningWindowGitFacts } from '../mes/planning-window';
import type { PlanningWindowGitFacts } from '../mes/planning-window';
import type { MesStatusTuple } from '../mes/bootstrap';
import {
  projectSparseStatus,
  projectDetailStatus,
  formatSparseStatus,
  formatDetailStatus,
  projectCycleFilteredStatus,
  projectCycleFilteredStatusWithOracle,
  projectCycleFilteredDetail,
  projectTerminalAdjunct,
  formatProjectTerminalAdjunct,
  formatPlanningWindowCause,
  projectPublicTerminalAdjunct,
  projectPublicCycleDetail,
  selectWorkingSetRawFacts,
  selectSupersededWorkRefsBySlice,
  observeOwnRelationCycles,
  MesStatusError,
  observationClassOf,
  projectFlowStopSignal,
  projectFlowStopBlockers,
} from '../mes/status';
import { queryCurrentWorkItem, type WorkItemQueryGap, type WorkItemQueryResult } from '../mes/work-item-query';
// (S96-D-T01 / PO-S96-D-01, PO-S96-D-02) The ACTIVE handoff adapter (§1.9): the
// SAME `next_step` projection every real operation result attaches.
import {
  deriveNextStep,
  withNextStep,
  type HandoffNextStep,
  type HandoffScope,
} from '../mes/work-item-result-guidance';
// (S93-A-T01) The ONE read-only Stage readiness assembly owner + the existing
// readiness judgement's typed failure family the entry maps verbatim.
import {
  readNarrowCarryObservations,
  readRunnableSliceObservations,
  readStageReadiness,
  readinessInputFacts,
} from '../execute/stage-readiness';
// (S96-D-T01 / PO-S96-D-01/02) The owner constants the arriving Evidence publish
// step is derived from (a verification unit vs its acceptance unit).
import {
  EVIDENCE_PUBLISH_DEFAULT_MODE,
  EVIDENCE_PUBLISH_MODE_VERIFICATION,
} from '../evidence/flow-evidence-publish';
import {
  STAGE_SEQUENCE_STEPS,
  describeFlowRequestShapes,
  formatFlowShapeRefusalGuidance,
  resolveFlowShapeRefusalGuidance,
} from './stage-sequence-catalog';
import { LaneProgressionError } from '../execute/lane';
import {
  isW1ProgressionEventKind,
  renderWorkItemRefusalSupply,
  WORK_ITEM_SUPPLY_SEPARATOR,
} from '../mes/work-item-refusal';
import type {
  MesCycleFilteredStatus,
  MesDetailStatus,
  MesFlowStopBlocker,
  MesProjectTerminalAdjunct,
  MesFlowStopSignal,
  MesStatusProjectionOptions,
  MesSliceNarrowCarryProjection,
} from '../mes/status';
import {
  mergeEvidenceViews,
  parseEvidenceBinding,
  rebuildEvidenceBindingViews,
  isOwnerDerivedPlanningRelationView,
  EvidenceBindingError,
  resolveEvidenceBindingViews,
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
  assembleRejection,
  cliExitForEnvelope,
  collectEvidenceRequestShapeFindings,
  isClosedJsonObject,
  REQUEST_KNOWN_FIELDS_BY_DOMAIN,
  resolveTrustRoot,
  TrustRootError,
  type CanonicalDomain,
  type CliCommand,
  type CliEnvelope,
  type CliRequestInput,
  type CliFinding,
  type CliRequestValidation,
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

/**
 * (S133-D-T01 / PO-S133-D-01; `tech-spec/contracts.md#/entities/parallel-stage-integration-contract`
 * 「Git 写前当前代核验（ADR-110）」) THE bounded CLI-side read-only Planning
 * assembly of ONE already-proven target (stage, delivery_cycle_id) scope for
 * the §4.7 Git pre-write checks (NORMAL `integration apply` now and `worktree
 * rebuild` reuse). It reads ONLY that pair's controlled `planning` Evidence
 * dir on the caller's controlled Git basis through the ONE exact reader, and
 * merges the published Planning views with the SAME durable snapshot pass in
 * memory. No cross-stage/cycle enumeration, no worktree discovery, no MES
 * backfill — this CLI module stays the single consumer of the bounded read
 * (STATIC-50 S4).
 */
function mergeTargetScopePlanningEvidence(
  root: string,
  durableFacts: readonly MesFactEnvelope[],
  target: { readonly stage_id: string; readonly delivery_cycle_id: string },
): readonly MesFactEnvelope[] {
  const planning = readCyclePlanningEvidenceViews(
    root,
    () => readGitHead(root),
    [target],
    EVIDENCE_READ_AUTHORITY_REFS,
  );
  if (!planning.ok) {
    throw new Error(
      `cannot read the bounded planning evidence of target scope ${target.stage_id}/${target.delivery_cycle_id} (${planning.reason})`,
    );
  }
  return planning.read.views.length === 0
    ? durableFacts
    : mergeEvidenceViews(durableFacts, planning.read.views);
}

/**
 * (S59-B-T01 / PO-S59-B-01; contracts §2.6.3) The closure-input scope ONE public
 * observation hands to every pure projection: the declared Evidence-derived
 * relation class, the observation address and the caller's ACTUAL durable read
 * set. `StatusClosureInput` is its closure-complete form (it also carries the
 * merged facts).
 */
interface ClosureProjectionScope {
  /** in-memory relation carriers a pure projection may admit (never durable). */
  readonly derived: DeclaredDerivedRelations;
  /** The observation address: the echo gate and the address-free in-flight cohort. */
  readonly address: ObservationAddress | undefined;
  /**
   * (S59-B-T01 / PO-S59-B-01) The `fact_id`s the scoped durable read of THIS
   * observation actually returned. Durable membership of a member is identity
   * here — never a byte comparison against `derived` (contracts §2.6.3).
   */
  readonly durableReadSet: readonly string[];
  /**
   * (S63-A-T01 / PO-S63-A-03, PO-S63-A-04) The Evidence-side FINDING views of
   * the named (stage, cycle) pairs. They feed ONLY the L2 `stage_finding_refs`
   * identity set — never the counters / terminal / currentness inputs, because a
   * sparse Review-unit view carries no operational Finding payload and none is
   * fabricated.
   */
  readonly stageFindingViews?: readonly MesFactEnvelope[];
  /**
   * (S63-A-T01 / PO-S63-A-01, PO-S63-A-02) The OBSERVED state tokens of THIS
   * observation that are not derivable from the projection itself (currently the
   * recovery-incident status the store carries). They are joined with the
   * projection's own observation value / typed code and matched against the
   * generated §3.1 `owner=status` rows — never a `state -> row` table.
   */
  readonly statusCueTokens?: readonly string[];
  /**
   * (S82-A-T01 / PO-S82-A-01..A-07) The BOUNDED Git metadata of the C3 Planning
   * window, read ONCE per observation by the Planning-window owner. Metadata only —
   * never the Map body, never a worktree scan, never `delivery/archive/**`.
   * Absent leaves every projection byte-identical.
   */
  readonly planningWindowGit?: PlanningWindowGitFacts;
}

/** The ONE closure-complete status input of one public observation. */
interface StatusClosureInput extends ClosureProjectionScope {
  /** durable facts folded with the observer's own basis and the bounded carriers. */
  readonly facts: readonly MesFactEnvelope[];
  /** in-memory relation carriers a pure projection may admit (never durable). */
  readonly derived: readonly MesFactEnvelope[];
  /**
   * (S50-A-T01 / PO-S50-A-02, CV hl_mw4ai19s 反例) The caller's exact address
   * (`addressed`, the echo gate) plus the delivery cycles the observation's own
   * ADDRESS-FREE relation set covers (`ownRelationCycles`, the in-flight cohort) —
   * see `ObservationAddress`.
   */
  readonly address: ObservationAddress | undefined;
  /**
   * (S96-D-T01 / PO-S96-D-02) The cycle's Project Stage Map rows as the PURE
   * projection input of the flow judgement (`MesStatusProjectionOptions.stageMap`).
   * Read ONCE here, from the Map tracked at HEAD; `undefined` = no Map tracked at
   * this basis (the judgement then keeps the durable fact set's own remaining set).
   */
  readonly stageMap: MesStageMapInput | undefined;
  /**
   * (S98-B-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 7 条)
   * The narrow-carry conclusion transported by THIS read face: derived ONCE
   * from the same fact closure + exact accepted Plan blob readers, never a
   * second carry judgement. `undefined` leaves every projection unchanged.
   */
  readonly narrowCarry?: readonly MesSliceNarrowCarryProjection[];
  /**
   * (S98-B-T01) The bounded durable historical integration facts restored for
   * the narrow-carry read: the working-set selection drops provably superseded
   * execute carriers, but the carry leg's OWN fact closure must still see them.
   * They are NEVER merged into the general status projection; only the
   * stage-readiness query consumes them as additional durable input.
   */
  readonly carryFacts?: readonly MesFactEnvelope[];
}

/**
 * The working-set-named (stage, cycle) pairs of ONE bounded Status read: a
 * durable fact (or the caller's own exact address) that carries BOTH a canonical
 * Stage scope and a delivery-cycle binding, de-duplicated and deterministically
 * sorted. The ONE pair derivation both bounded reads share — neither read derives
 * a pair itself: no Stage-directory enumeration, no archive key, no Gate / status
 * guess.
 */
function namedStageCyclePairs(
  durable: readonly MesFactEnvelope[],
  evidenceViews: readonly MesFactEnvelope[] | undefined,
): { readonly stage_id: string; readonly delivery_cycle_id: string }[] {
  const pairs = new Map<string, { readonly stage_id: string; readonly delivery_cycle_id: string }>();
  for (const fact of [...durable, ...(evidenceViews ?? [])]) {
    const stage = fact.scope?.stage_id;
    const cycle = fact.plan_binding?.delivery_cycle_id;
    if (typeof stage !== 'string' || !/^S\d+$/.test(stage)) continue;
    if (typeof cycle !== 'string' || cycle.length === 0) continue;
    const key = `${stage}\u0000${cycle}`;
    if (pairs.has(key)) continue;
    pairs.set(key, { stage_id: stage, delivery_cycle_id: cycle });
  }
  return [...pairs.values()].sort((left, right) =>
    left.stage_id === right.stage_id
      ? left.delivery_cycle_id < right.delivery_cycle_id
        ? -1
        : 1
      : left.stage_id < right.stage_id
        ? -1
        : 1,
  );
}

/**
 * (S58-A-T01 / PO-S58-A-02; contracts §2.3.2 ③) The bounded (stage, cycle) pairs
 * of the STATUS-side Rule B read: the shared named-pair set minus every pair the
 * DURABLE facts already terminate with a `plan_acceptance` — Rule B never reads
 * over a durable Plan acceptance.
 */
function planningEvidenceTargets(
  durable: readonly MesFactEnvelope[],
  evidenceViews: readonly MesFactEnvelope[] | undefined,
): { readonly stage_id: string; readonly delivery_cycle_id: string }[] {
  const durablePa = new Set<string>();
  for (const fact of durable) {
    if (fact.fact_kind !== 'plan_acceptance') continue;
    const stage = fact.scope?.stage_id;
    const cycle = fact.plan_binding?.delivery_cycle_id;
    if (typeof stage === 'string' && typeof cycle === 'string' && cycle.length > 0) {
      durablePa.add(`${stage}\u0000${cycle}`);
    }
  }
  return namedStageCyclePairs(durable, evidenceViews).filter((pair) => !durablePa.has(`${pair.stage_id}\u0000${pair.delivery_cycle_id}`));
}

/**
 * (bounded repair; `.agents/contracts/brain/automation/stage-review.md` PASS) The bounded
 * (stage, cycle) pairs of the STATUS-side accepted-stage-support read.
 *
 * A pair is named by the working set itself — exactly the SAME derived set Rule B
 * uses (durable facts / the caller's own exact address), never a directory
 * enumeration, an archive key or a Gate/status guess. A pair the DURABLE side
 * already speaks about keeps its durable verdict: a `stage` fact of that Stage
 * bound to that cycle (or to no cycle, the legacy shape) excludes the pair, so a
 * read-side completion can never supplement a durable acceptance record nor mask
 * a damaged one (a durable record that fails the closed accepted shape stays
 * fail-closed instead of being shadowed by Evidence).
 *
 * (S100-A-T02 / PO-S100-A-04; `tech-spec/contracts.md#/entities/cycle-scoped-archive-discovery-contract`)
 * The regular status read set is EXACTLY the pair set the working set names. A
 * legally EXITED Stage has had its stage-scoped durable facts cleared, so the
 * working set no longer names it: its accepted Git Review PASS survives only at
 * a controlled archive position, and the controlled archive read belongs to the
 * callers that address it explicitly (the exact-address support reader, the
 * publish-side B enumeration) — the ordinary observation never widens to an
 * archive-only pair, so a Stage that only the archive can name neither supplies
 * support here nor makes this observation depend on the archive's state.
 */
function acceptedStageSupportTargets(
  durable: readonly MesFactEnvelope[],
  evidenceViews: readonly MesFactEnvelope[] | undefined,
): { readonly stage_id: string; readonly delivery_cycle_id: string }[] {
  const recorded = new Set<string>();
  for (const fact of durable) {
    if (fact.fact_kind !== 'stage') continue;
    const stage = fact.scope?.stage_id;
    if (typeof stage !== 'string' || !/^S\d+$/.test(stage)) continue;
    const cycle = fact.plan_binding?.delivery_cycle_id;
    recorded.add(typeof cycle === 'string' && cycle.length > 0 ? `${stage}\u0000${cycle}` : stage);
  }
  const named = namedStageCyclePairs(durable, evidenceViews);
  const merged = new Map<string, { readonly stage_id: string; readonly delivery_cycle_id: string }>();
  for (const pair of named) {
    if (recorded.has(`${pair.stage_id}\u0000${pair.delivery_cycle_id}`) || recorded.has(pair.stage_id)) continue;
    merged.set(`${pair.stage_id}\u0000${pair.delivery_cycle_id}`, pair);
  }
  return [...merged.values()].sort((left, right) =>
    left.stage_id === right.stage_id
      ? left.delivery_cycle_id < right.delivery_cycle_id
        ? -1
        : 1
      : left.stage_id < right.stage_id
        ? -1
        : 1,
  );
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
/**
 * (S98-B-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 7 条)
 * The optional read-side narrow-carry observation of ONE assembled status
 * closure input. The CURRENT (stage, cycle) comes from the SAME currentness
 * projection the caller uses; the carry conclusion comes from the public
 * Stage-readiness derivation (`readNarrowCarryObservations`) over the SAME fact
 * closure. A leg that cannot be proven (no current generation, unreadable /
 * mismatched blob, fingerprint change, chain/ambiguity) simply yields no
 * observation: the caller keeps its existing projection and no `CARRIED` is
 * fabricated. It reads only; nothing is written.
 */
function readNarrowCarryForObservation(
  root: string,
  scope: StatusClosureInput,
  rawSnapshotFacts: readonly unknown[],
): { readonly narrowCarry?: readonly MesSliceNarrowCarryProjection[]; readonly carryFacts: readonly MesFactEnvelope[] } {
  try {
    const current = projectCycleFilteredStatus(scope.facts, derivedProjectionOptions(scope));
    if (current.cycle_id === null || current.scope === undefined) return { carryFacts: [] };
    // The daily working-set selection deliberately drops provably superseded
    // execute carriers (the historical integration fact is exactly such a
    // carrier). The narrow carry leg's OWN read is the durable integration
    // fact named by the current relation, so it is restored here as a bounded
    // read input only — never into the general status working set / projection.
    const knownIds = new Set(scope.facts.map((fact) => fact.fact_id));
    const historicalIntegrationFacts: MesFactEnvelope[] = [];
    for (const raw of rawSnapshotFacts) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
      const record = raw as Record<string, unknown>;
      if (record.fact_kind !== 'git' || record.git_subkind !== 'integration') continue;
      let fact: MesFactEnvelope;
      try {
        fact = validateMesFactEnvelope(raw);
      } catch {
        continue;
      }
      if (fact.scope?.stage_id !== current.scope) continue;
      if (fact.plan_binding?.delivery_cycle_id !== current.cycle_id) continue;
      if (knownIds.has(fact.fact_id)) continue;
      historicalIntegrationFacts.push(fact);
    }
    if (
      historicalIntegrationFacts.length === 0 &&
      !scope.facts.some((fact) => fact.fact_kind === 'git' && fact.git_subkind === 'integration')
    ) {
      return { carryFacts: [] };
    }
    // (S100-K-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 8 条)
    // The SAME selection drops the historical Slice's ACCEPTANCE carriers (its
    // old Work, its TASK_COMPLETE task facts and its Result facts). The narrow
    // carry leg's availability proof starts from those accepted outcomes (the ONE
    // produced-output availability owner judges the effective outcome), so
    // without them the leg correctly refuses to prove anything and no `CARRIED`
    // could ever be projected. Exactly the carriers of the generations the
    // historical integration facts bind are restored here as a BOUNDED read
    // input of this leg only: same stage + delivery cycle + accepted (ref,
    // digest) binding, snapshot order, no newest-wins, never merged into the
    // general working set / projection, nothing written.
    const historicalSliceIds = new Set<string>();
    const historicalGenerationKeys = new Set<string>();
    for (const fact of historicalIntegrationFacts) {
      const sliceId = fact.scope?.slice_id;
      const binding = fact.plan_binding;
      if (typeof sliceId !== 'string') continue;
      if (binding === undefined) continue;
      if (typeof binding.accepted_plan_ref !== 'string' || typeof binding.plan_digest !== 'string') continue;
      historicalSliceIds.add(sliceId);
      historicalGenerationKeys.add(`${binding.accepted_plan_ref}\u0000${binding.plan_digest}`);
    }
    const historicalAcceptanceFacts: MesFactEnvelope[] = [];
    if (historicalGenerationKeys.size > 0) {
      for (const raw of rawSnapshotFacts) {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
        const record = raw as Record<string, unknown>;
        const kind = record.fact_kind;
        if (kind !== 'work' && kind !== 'task' && kind !== 'result') continue;
        // A Task that never reached TASK_COMPLETE proves no accepted outcome.
        if (kind === 'task' && record.task_status !== 'TASK_COMPLETE') continue;
        const factId = typeof record.fact_id === 'string' ? record.fact_id : undefined;
        if (factId === undefined || knownIds.has(factId)) continue;
        let fact: MesFactEnvelope;
        try {
          fact = validateMesFactEnvelope(raw);
        } catch {
          continue;
        }
        const sliceId = fact.scope?.slice_id;
        if (typeof sliceId !== 'string' || !historicalSliceIds.has(sliceId)) continue;
        if (fact.scope?.stage_id !== current.scope) continue;
        const binding = fact.plan_binding;
        if (binding === undefined || binding.binding_stage !== 'accepted') continue;
        if (typeof binding.accepted_plan_ref !== 'string' || typeof binding.plan_digest !== 'string') continue;
        if (binding.delivery_cycle_id !== current.cycle_id) continue;
        if (!historicalGenerationKeys.has(`${binding.accepted_plan_ref}\u0000${binding.plan_digest}`)) continue;
        historicalAcceptanceFacts.push(fact);
      }
    }
    const carryFacts = [...historicalIntegrationFacts, ...historicalAcceptanceFacts];
    const observations = readNarrowCarryObservations({
      gitRoot: root,
      facts: [...scope.facts, ...carryFacts],
      stageId: current.scope,
      cycleId: current.cycle_id,
    });
    return {
      ...(observations.length === 0 ? {} : { narrowCarry: observations }),
      carryFacts,
    };
  } catch {
    // The existing status projection / typed path stays authoritative when the
    // narrow leg cannot be proven; never a guessed CARRIED, never a write.
    return { carryFacts: [] };
  }
}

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
  // (S58-A-T01 / PO-S58-A-02; contracts §2.3.2 ③) RULE B — the STATUS-side
  // planning-evidence completion, AFTER the shared assembly and BEFORE any
  // projection: for the (stage, cycle) pairs the working set itself already
  // names and that carry NO durable Plan acceptance, the bounded `planning`
  // Evidence dir is read through the ONE owner (strict discovery + the existing
  // exact read/validation) and merged here. The write preamble is untouched
  // (`assembleCycleClosureContext` / `publishEvidenceUnit` /
  // `collectHandlerContext` / `materialize` never call that read), the existing
  // reads are never reduced, and no archive or Stage directory is enumerated.
  const planningTargets = planningEvidenceTargets(durable, evidenceViews);
  let planningViews: readonly MesFactEnvelope[] = [];
  if (planningTargets.length > 0) {
    const planning = readCyclePlanningEvidenceViews(
      root,
      () => readGitHead(root),
      planningTargets,
      EVIDENCE_READ_AUTHORITY_REFS,
    );
    if (!planning.ok) {
      throw new Error(
        `cannot read the bounded planning evidence of the (stage, cycle) pairs the working set names (${planning.reason})`,
      );
    }
    planningViews = planning.read.views;
  }
  // (bounded repair; `.agents/contracts/brain/automation/stage-review.md` PASS) THE
  // accepted-stage-support completion, on the SAME bounded basis as Rule B and
  // for exactly the same named pairs: the contract carries a Stage's acceptance
  // in the published Review PASS Evidence unit ("支持视图经单一 owner 重建", MES
  // 不写 Stage fact), so the read-side projection can only learn it from that
  // unit. The support view is rebuilt by the ONE relation owner (the family
  // adapter over the published unit — never a second identity, never a
  // hand-assembled envelope) and merged here; the projection keeps judging it
  // with its ONE existing accepted-stage-support predicate. Nothing is written,
  // no durable Stage fact is produced, and the write preamble never calls it.
  // (S100-A-T02 / PO-S100-A-04; §2.6.6) The read set is the pair set the working
  // set names, and nothing else: a Stage whose stage-scoped durable facts were
  // cleared by a legal exit is not named any more, so its archived acceptance is
  // NOT widened in here. That keeps this observation independent of the archive
  // state (an archived-only pair can neither supply support nor make the read
  // fail) while the controlled archive read stays available to its explicit
  // callers. No directory enumeration, no archive key, no unbounded scan.
  const supportTargets = acceptedStageSupportTargets(durable, evidenceViews);
  let supportViews: readonly MesFactEnvelope[] = [];
  if (supportTargets.length > 0) {
    const supports = readCycleAcceptedStageSupportViews(
      root,
      () => readGitHead(root),
      supportTargets,
      EVIDENCE_READ_AUTHORITY_REFS,
    );
    if (!supports.ok) {
      throw new Error(
        `cannot read the bounded accepted-stage-support evidence of the (stage, cycle) pairs the working set names (${supports.reason})`,
      );
    }
    supportViews = supports.read.views;
  }
  // (S63-A-T01 / PO-S63-A-03, PO-S63-A-04) THE Stage-only Finding read-side
  // completion, on the SAME bounded basis as the two reads above: the published
  // non-PASS Review units of the (stage, cycle) pairs the working set or the
  // caller's own address names rebuild their Finding identity through the ONE
  // Review family owner. The views feed ONLY the L2 `stage_finding_refs`
  // identity set (never the counters / terminal / currentness inputs).
  // A same-identity dual carrier is folded by the ONE merge owner (one member,
  // the complete side survives); a same-identity different-origin / different
  // operational payload pair is that owner's typed refusal — never a silent
  // pick of one side.
  const findingTargets = namedStageCyclePairs(durable, evidenceViews);
  let stageFindingViews: readonly MesFactEnvelope[] = [];
  if (findingTargets.length > 0) {
    const findings = readCycleReviewFindingViews(
      root,
      () => readGitHead(root),
      findingTargets,
      EVIDENCE_READ_AUTHORITY_REFS,
    );
    if (!findings.ok) {
      throw new Error(
        `cannot read the bounded review-finding evidence of the (stage, cycle) pairs the working set names (${findings.reason})`,
      );
    }
    if (findings.read.views.length > 0) {
      const durableFindings = durable.filter((fact) => fact.fact_kind === 'finding');
      stageFindingViews = mergeEvidenceViews(durableFindings, findings.read.views);
    }
  }
  const evidenceCompletedViews = [...planningViews, ...supportViews];
  const facts =
    evidenceCompletedViews.length === 0
      ? assembled.context.facts
      : mergeEvidenceViews(assembled.context.facts, evidenceCompletedViews);
  // (S82-A-T01 / PO-S82-A-02, PO-S82-A-07) The BOUNDED C3 Planning-window Git
  // metadata: the canonical Map path's tracked state, the stage plan path
  // pattern's content-write history and the anchoring plan path's tracked state.
  // Read ONCE here, metadata only — the Map body / the worktree / the archive are
  // never read, and nothing is written. A root whose HEAD admits no read (not a
  // Git work tree / unborn HEAD) carries no anchor instead of a fabricated one.
  let planningWindowGit: PlanningWindowGitFacts | undefined;
  try {
    planningWindowGit = readPlanningWindowGitFacts(root);
  } catch (error) {
    throw new Error(`cannot read the bounded Planning-window Git anchors (${errorMessage(error)})`);
  }
  const input: StatusClosureInput = {
    facts,
    derived:
      evidenceViews === undefined
        ? [...assembled.context.carriers, ...planningViews, ...supportViews]
        : [...evidenceViews, ...assembled.context.carriers, ...planningViews, ...supportViews],
    // (S50-A-T01 / PO-S50-A-02, CV hl_mw4ai19s 反例) The in-flight cohort is the
    // observation's OWN relation set: the cycles the scoped durable read names.
    // The address may still widen the READ (its exact units are read like any other
    // Evidence carrier), but a cycle only the address names is echo material — it
    // never becomes the observed current Stage.
    address: {
      addressed: evidenceViews === undefined ? [] : evidenceViews.map((fact) => fact.fact_id),
      ownRelationCycles: observeOwnRelationCycles(scopedMetadata, durable),
      // (S58-A-T01 / PO-S58-A-01) The assembly's own PROVEN source information,
      // carried to the pure projections unchanged.
      backtrackOnlyTerminalIds: [...assembled.context.backtrackOnlyTerminalIds],
    },
    // (S59-B-T01 / PO-S59-B-01; contracts §2.6.3) The caller's ACTUAL durable
    // read set: the identities THIS scoped durable read returned. It is threaded
    // to every pure projection so durable membership is decided by `fact_id`
    // (never by the retired byte proxy against `derived`).
    durableReadSet: durable.map((fact) => fact.fact_id),
    // (S63-A-T01 / PO-S63-A-03, PO-S63-A-04) The folded Finding carriers of the
    // named (stage, cycle) pairs, handed to the L2 `stage_finding_refs`
    // projection only.
    ...(stageFindingViews.length === 0 ? {} : { stageFindingViews }),
    // (S63-A-T01 / PO-S63-A-01, PO-S63-A-02; C3 cue condition) The store-level
    // recovery cue is a DURABLE FACT RELATION — an incident declared by a
    // durable fact that no `recovery_baseline` epoch has re-baselined — so it
    // joins the observation's own state tokens as a PURE function of the durable
    // read: the incident archives are never read here (their capture-time
    // `status` string is history, not a current-blocker report; STATIC-54
    // supplement red leg). No unresolved incident ⇒ no token.
    statusCueTokens: unresolvedRecoveryIncidentCueTokens(durable),
    // (S82-A-T01 / PO-S82-A-02..A-06) The C3 anchor metadata of THIS observation.
    ...(planningWindowGit === undefined ? {} : { planningWindowGit }),
    // (S96-D-T01 / PO-S96-D-02) The Map rows are a PURE projection input: the
    // read happens here (ONE place), the judgement stays in `mes/status.ts`.
    stageMap: readTrackedStageMapRows(root),
  };
  // (S98-B-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 7 条;
  // E2E-85 补充 ⑧) The narrow-carry conclusion of THIS observation is derived
  // ONCE here, on the SAME read set and the SAME exact accepted-Plan/blob
  // readers as the Stage readiness query, and transported to every pure
  // projection through `derivedProjectionOptions`. Any inability to prove the
  // leg leaves it absent (the existing projection / typed path stays in place);
  // it never becomes a guessed CARRIED, a second carry judgement or a write.
  const narrowRead = readNarrowCarryForObservation(root, input, scopedMetadata ?? []);
  return {
    ...input,
    ...(narrowRead.narrowCarry === undefined ? {} : { narrowCarry: narrowRead.narrowCarry }),
    ...(narrowRead.carryFacts.length === 0 ? {} : { carryFacts: narrowRead.carryFacts }),
  };
}

/**
 * (S96-C / PO-S96-D-02 read-side closure) The ROTATION owner's OWN Git fact for
 * ONE Map Stage: `wol stage-rotation` moves the Stage's tracked plan from
 * `delivery/stages/<id>/` into `delivery/archive/<id>/` (its acceptance gate has
 * already proven the Stage Review PASS), and the MES half of the SAME operation
 * then retires that Stage's whole Execute working set — the durable accepted-stage
 * support included. After that only this tracked-state pair still proves the
 * Stage CLOSED, so the read side hands the judgement the fact instead of
 * re-demanding support the rotation removed (`mes/status.ts#MesStageMapRow.rotated`).
 *
 * The read is METADATA ONLY (`git cat-file -e` on the exact plan paths at HEAD) —
 * the same read class as the Planning-window anchor, never the archive body. It
 * feeds the FLOW judgement (PO-S96-D-02) only: the C3 Planning-window observation
 * keeps its own boundary and still reads no `delivery/archive/**`.
 * Both-unproven (a plan still active, no plan at all, or a failed Git read) is
 * NOT closed: the judgement then keeps the Stage as remaining, which can only
 * narrow a `stop`, never fabricate one.
 */
function stageRotatedAtHead(root: string, head: string, stageId: string): boolean {
  const tracked = (trackedPath: string): boolean => {
    try {
      execFileSync('git', ['cat-file', '-e', `${head}:${trackedPath}`], {
        cwd: root,
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      return true;
    } catch {
      return false;
    }
  };
  return !tracked(`delivery/stages/${stageId}/plan.md`) && tracked(`delivery/archive/${stageId}/plan.md`);
}

/**
 * (S96-D-T01 / PO-S96-D-02; contracts §2.3 「本轮每一个未完成 Stage 都必须等待」)
 * The cycle's Project Stage Map rows, read as the flow judgement's PURE
 * projection INPUT (`mes/status.ts` never reads a file).
 *
 * The body comes from the Map TRACKED at HEAD — the read-only `git cat-file`
 * pattern the Execute read path already uses (`execute/successor-barrier.ts`), so
 * an uncommitted worktree draft can never move the cycle-level stop judgement.
 *
 *   - no Map tracked at this basis → `undefined` (the caller proved no Map: the
 *     judgement keeps the durable fact set's own remaining-Stage set);
 *   - a tracked Map whose table / cells cannot be read → `parseStageMap`'s typed
 *     error, thrown to the caller and surfaced as the existing typed refusal. A
 *     Map input is NEVER silently dropped after being found, and a row's
 *     `depends_on` cell it declares is never re-read here (the judgement does).
 *   - a row whose Stage the ROTATION owner proves archived at HEAD (`rotated`) is
 *     CLOSED work: `wol stage-rotation` retired its durable accepted-stage support
 *     in the same operation, so the row must never be read back as remaining.
 */
function readTrackedStageMapRows(root: string): MesStageMapInput | undefined {
  let head: string;
  try {
    head = readGitHead(root);
  } catch {
    return undefined; // no commit at all (unborn repository): nothing is tracked
  }
  try {
    execFileSync('git', ['cat-file', '-e', `${head}:${CANONICAL_PROJECT_STAGE_MAP_PATH}`], {
      cwd: root,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
  } catch {
    return undefined; // the Map is not tracked at HEAD: no Map input at this basis
  }
  const blob = execFileSync('git', ['cat-file', 'blob', `${head}:${CANONICAL_PROJECT_STAGE_MAP_PATH}`], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const rows: readonly MesStageMapRow[] = parseStageMap(blob).map((entry) => ({
      stage_id: entry.stage_id,
      depends_on: entry.depends_on,
      // (S96-C / PO-S96-D-02 read-side closure) ONE tracked-state read per row:
      // a Stage the rotation owner proves archived is CLOSED work for the flow
      // judgement (its durable accepted-stage support left MES with the same
      // rotation). Never inferred from the Map body — only from the owner's own
      // Git fact, and never assumed when the read cannot prove it.
      ...(stageRotatedAtHead(root, head, entry.stage_id) ? { rotated: true } : {}),
    }));
    return { rows };
  } catch (error) {
    // A tracked Map that is NOT the canonical Map cannot prove the cycle is
    // waiting: the input is handed on as `unreadable` (the judgement answers
    // `non-stop`, contracts §2.3) instead of being dropped, which would let the
    // narrowed fact set fabricate a `stop`.
    return { unreadable: errorMessage(error) };
  }
}

/**
 * (S13-A-T01 / PO-S13-A-05) The declared Evidence-derived relation class of one
 * public observation, threaded into every EXISTING pure projection so its input
 * admission can admit the single relation owner's in-memory relation carriers
 * WITHOUT widening or skipping the durable envelope gate. Absent → the
 * durable-only behaviour is byte-identical.
 */
type DeclaredDerivedRelations = readonly MesFactEnvelope[] | undefined;

/**
 * (S50-A-T01 / PO-S50-A-02 / PO-S50-A-08) The FACT IDENTITIES carried by the
 * caller's ONE explicit exact observation address (`--evidence-basis`). Absent
 * means the BARE read-only observation: the public status then never echoes a
 * ready conclusion (`CURRENT_PROJECT_READY` / `HISTORICAL_PROJECT_READY`).
 * The set is derived from the views the existing exact reader already produced
 * — it is not a second resolver, pointer or store, and it names only identities
 * the address itself supplied.
 */
type AddressedFactRefs = readonly string[] | undefined;

/**
 * (S50-A-T01 / PO-S50-A-02, CV hl_mw4ai19s 反例) The in-flight currentness cohort
 * of one public observation.
 *
 * `addressed` is the ONE explicit exact observation address (`--evidence-basis`)
 * and gates the read-only echo of the addressed unit's formal conclusion.
 *
 * `currentness` is the fact-identity set of the observation's OWN, ADDRESS-FREE
 * relation set (the durable facts plus the carriers the store's own bounded read
 * range assembles). The in-flight context is decided on exactly that cohort, so
 * the address adds an echo and NOTHING else: it cannot create a current Stage, a
 * phase or a cycle. Both the bare and the addressed observation run the same
 * predicate over their own cohort.
 */
interface ObservationAddress {
  /** The addressed fact identities (the echo gate); empty = bare observation. */
  readonly addressed: readonly string[];
  /** The delivery cycles the observation's own, address-free relation set covers. */
  readonly ownRelationCycles: readonly string[];
  /**
   * (S58-A-T01 / PO-S58-A-01; contracts §2.3.2 ②) The PROVEN source information
   * of the ONE closure assembly this observation consumed: the cycle-bearing
   * terminals read ONLY through the Rule A locator walk. It is carried to the
   * pure projections unchanged (never re-derived, never widened): those
   * terminals are succession relation inputs and are not their own
   * accepted-stage support-closure candidates, while every other source keeps
   * the unchanged obligation. Empty = no such terminal was read.
   */
  readonly backtrackOnlyTerminalIds: readonly string[];
}

/**
 * (S59-B-T01 / PO-S59-B-01) The ONE translation of a closure-input scope into the
 * pure projections' option object. Every option is carried verbatim: the declared
 * derived class (admission only), the address (echo gate + address-free in-flight
 * cohort) and the caller's ACTUAL durable read set (durable identity by `fact_id`).
 */
function derivedProjectionOptions(scope: StatusClosureInput): {
  readonly derivedRelations?: readonly MesFactEnvelope[];
  readonly addressedFactRefs?: readonly string[];
  readonly ownRelationCycles?: readonly string[];
  readonly backtrackOnlyTerminalIds?: readonly string[];
  readonly durableReadSet?: readonly string[];
  readonly planningWindowGit?: PlanningWindowGitFacts;
  readonly narrowCarry?: readonly MesSliceNarrowCarryProjection[];
} {
  const derived = scope.derived;
  const address = scope.address;
  return {
    ...(derived === undefined ? {} : { derivedRelations: derived }),
    ...(address === undefined || address.addressed.length === 0 ? {} : { addressedFactRefs: address.addressed }),
    ...(address === undefined ? {} : { ownRelationCycles: address.ownRelationCycles }),
    ...(address === undefined || address.backtrackOnlyTerminalIds.length === 0
      ? {}
      : { backtrackOnlyTerminalIds: address.backtrackOnlyTerminalIds }),
    durableReadSet: scope.durableReadSet,
    ...(scope.stageFindingViews === undefined ? {} : { stageFindingViews: scope.stageFindingViews }),
    // (S82-A-T01 / PO-S82-A-01..A-07) The bounded C3 anchor metadata rides the
    // SAME option object every pure projection already reads — no second
    // projection path and no re-read per form.
    ...(scope.planningWindowGit === undefined ? {} : { planningWindowGit: scope.planningWindowGit }),
    // (S96-D-T01 / PO-S96-D-02) The cycle Map rows ride the SAME option object:
    // the flow judgement is the ONE consumer, and no projection re-reads them.
    ...(scope.stageMap === undefined ? {} : { stageMap: scope.stageMap }),
    // (S98-B-T01) The narrow-carry conclusion rides the SAME option object the
    // pure detail projection already reads — never a second projection path.
    ...(scope.narrowCarry === undefined ? {} : { narrowCarry: scope.narrowCarry }),
  };
}

/**
 * (S96-D-T01 / PO-S96-D-01) The arriving Stage/Slice scope of ONE operation
 * result: the identity fields the validated request/payload itself carries
 * (`stage_id`/`slice_id` in an event payload, `stage`/`slice` in a mechanical
 * request). Absent members stay absent — the scope is never guessed.
 */
function handoffScopeOf(source: unknown): HandoffScope {
  const record =
    typeof source === 'object' && source !== null && !Array.isArray(source)
      ? (source as Record<string, unknown>)
      : undefined;
  const text = (value: unknown): string | undefined =>
    typeof value === 'string' && value.length > 0 ? value : undefined;
  const stage = text(record?.stage_id) ?? text(record?.stage);
  const slice = text(record?.slice_id) ?? text(record?.slice);
  return {
    ...(stage === undefined ? {} : { stage_id: stage }),
    ...(slice === undefined ? {} : { slice_id: slice }),
  };
}

/**
 * (S96-D-T01 / PO-S96-D-01; contracts §1.7 时机 / §1.9) A `wol` REPLAY records no
 * new arrival, so it carries no handoff (the same rule the result-time guidance
 * already follows): the MES half of the replay materialized nothing
 * (`cleanup`) or reports the owner's own convergence state
 * (`stage-rotation` → `already-exited`). The values are the owners' closed ones,
 * never a guessed string.
 */
function wolOutcomeIsReplay(result: unknown, operation: 'cleanup' | 'stage-rotation'): boolean {
  const mes = (result as { readonly mes?: { readonly result?: unknown } } | undefined)?.mes;
  const mesResult =
    typeof mes?.result === 'object' && mes.result !== null && !Array.isArray(mes.result)
      ? (mes.result as Record<string, unknown>)
      : undefined;
  if (mesResult === undefined) return false;
  const materialized = mesResult.materialized;
  if (Array.isArray(materialized) && materialized.length === 0) return true;
  return operation === 'stage-rotation' && mesResult.state === 'already-exited';
}

/** ONE arriving real result: the catalog step pointer plus the exit's own values. */
interface HandoffArrival {
  readonly step_id?: string;
  readonly shape?: {
    readonly surface: 'mes-materialize' | 'evidence-publish' | 'boundary-close' | 'envelope' | 'wol';
    readonly kind: string;
  };
  readonly payload?: unknown;
  readonly result?: unknown;
  readonly scope?: HandoffScope;
}

/**
 * (S96-D-T01 / PO-S96-D-01; contracts §1.9 同源覆盖) The arriving catalog step of
 * ONE Brain operation, read from the owners themselves — never from a second
 * step table:
 *   - `mes materialize`: the event kind IS the step's own `mes-materialize`
 *     shape kind (a replayed event materialized nothing, so it records no
 *     arrival and answers none);
 *   - `evidence publish`: the Evidence family IS the step's `evidence-publish`
 *     shape kind, except the Planning family whose two publishes share one kind
 *     — the catalog's own `after` chain decides which one ran, and the owner's
 *     closed `publish_mode` says whether this was the verification unit or the
 *     acceptance unit (an idempotent replay answers none);
 *   - every other covered Brain operation names its own catalog step (the
 *     Slice-lane worktree create only: the Prototype lane is not a catalog
 *     step; a boundary close only for the `slice-output` candidate freeze; the
 *     WOL cleanup / stage-rotation halves of their catalog steps).
 * The Role-side envelope / the read-only queries are NOT Brain operations and
 * therefore carry no handoff.
 */
function arrivingHandoff(
  command: CliCommand,
  request: CliRequestInput,
  result: unknown,
): HandoffArrival | undefined {
  const domain = command.domain;
  const operation = command.operation;
  const scope = handoffScopeOf(request);
  if (domain === 'mes' && operation === 'materialize') {
    const kind = request.event_kind;
    if (typeof kind !== 'string') return undefined;
    const materialized = (result as { readonly materialized?: readonly unknown[] } | undefined)?.materialized;
    if (Array.isArray(materialized) && materialized.length === 0) return undefined;
    // The arriving scope is the event's OWN payload scope; a semantic event that
    // nests its role result under `payload.result` (the CV / review family) carries
    // the same identity there, so the adapter reads it from that one owner value.
    const eventPayload = request.payload as { readonly result?: unknown } | undefined;
    const scope =
      Object.keys(handoffScopeOf(request.payload)).length > 0
        ? handoffScopeOf(request.payload)
        : handoffScopeOf(eventPayload?.result);
    return {
      shape: { surface: 'mes-materialize', kind },
      payload: request.payload,
      result,
      scope,
    };
  }
  if (domain === 'evidence' && operation === 'publish') {
    if ((result as { readonly idempotent?: boolean } | undefined)?.idempotent === true) return undefined;
    const family = request.family;
    if (typeof family !== 'string') return undefined;
    if (family !== 'planning') {
      return { shape: { surface: 'evidence-publish', kind: family }, payload: request.payload, result, scope };
    }
    // (S111-A-T02 / PO-S111-A-05..06; contracts §1.9) The mechanical sequence
    // carries exactly ONE Planning publish step (single-unit acceptance).
    // A normal (default/acceptance) publish arrives at it, and its successor is
    // derived from the SAME reverse `after` image (never a second graph).
    // A HISTORICAL `publish_mode: verification` write is a read-only-compat
    // write shape, not a normal sequence step: it emits no handoff rather than
    // claiming the acceptance step arrived before the PA exists.
    const planning = STAGE_SEQUENCE_STEPS.filter(
      (candidate) =>
        candidate.shape.pointer === 'shape-query' &&
        candidate.shape.surface === 'evidence-publish' &&
        candidate.shape.kind === family,
    );
    if (planning.length !== 1) return undefined;
    const mode = request.payload?.publish_mode ?? EVIDENCE_PUBLISH_DEFAULT_MODE;
    if (mode === EVIDENCE_PUBLISH_MODE_VERIFICATION) return undefined;
    return {
      step_id: planning[0].id,
      payload: request.payload,
      result,
      scope,
    };
  }
  if (domain === 'worktree' && operation === 'create') {
    if (request.hard_part_id !== undefined || request.stage === undefined || request.slice === undefined) return undefined;
    return { step_id: 'execute.lane-worktree', payload: request, result, scope: handoffScopeOf(result) };
  }
  if (domain === 'worktree' && operation === 'rebuild') {
    // (S95-C-T01 / PO-S95-C-02; contracts §4.7「同 lane 重建」/ §1.9) The
    // controlled rebuild is a Brain operation of the mechanical sequence, so its
    // result carries the SAME-source handoff: the arriving step is the catalog's
    // `execute.lane-rebuild` and its successor comes from the same `after` graph.
    if (request.stage === undefined || request.slice === undefined) return undefined;
    return { step_id: 'execute.lane-rebuild', payload: request, result, scope };
  }
  if (domain === 'boundary' && operation === 'close') {
    if (request.boundary_type !== 'slice-output') return undefined;
    return { step_id: 'execute.slice-output', payload: request, result, scope };
  }
  if (domain === 'integration' && operation === 'apply') {
    return { step_id: 'execute.integration-apply', payload: request, result, scope };
  }
  if (domain === 'wol' && operation === 'cleanup') {
    if (wolOutcomeIsReplay(result, 'cleanup')) return undefined;
    return { step_id: 'execute.lane-cleanup', payload: request, result, scope };
  }
  if (domain === 'wol' && operation === 'stage-rotation') {
    if (wolOutcomeIsReplay(result, 'stage-rotation')) return undefined;
    return { step_id: 'stage.rotation', payload: request, result, scope };
  }
  return undefined;
}

/**
 * (S96-D-T01 / PO-S96-D-01, PO-S96-D-02) Attach the ACTIVE handoff (§1.9) to ONE
 * already-accepted Brain operation result at the ONE result adapter boundary.
 *
 * A refusal (`ok: false`), a non-Brain operation or an unprovable destination
 * attaches NO `next_step` (the existing result keeps its bytes), and a failed
 * observation never becomes a `stop` / `non-stop` claim.
 *
 * (S96-D-T01 / PO-S96-D-02; contracts §2.3 查询失败本身只给 typed 原因) A flow
 * observation the owner CANNOT make is NOT silently dropped: the successful exit
 * carries the typed reason on its own `findings` (the envelope's existing typed
 * surface), so the Brain can tell "no handoff" (no successor) from "handoff
 * unavailable" (the cycle itself is unprovable) and never mistakes the omission
 * for `non-stop`. No `flow_stop` value of any kind is claimed in that case.
 */
/**
 * (S123-B-T01 / PO-S123-B-03..B-10; contracts §1.10) Append the ONE
 * operation-specific shape correction to an ALREADY-REFUSED real request.
 *
 * The refusal itself (typed code / order / no-write) stays untouched: this
 * suffix names the addressed catalog step/branch, its condition, the current
 * caller-owned field paths, the matching common cause, the operation-specific
 * correction and the real owner pointer. It never repairs, routes or writes.
 * A success envelope, an untouched operation, or a refusal with no matching
 * hint keeps its bytes unchanged.
 */
function withFlowShapeRefusalGuidance(
  envelope: CliEnvelope,
  command: CliCommand,
  request: CliRequestInput | Record<string, unknown> | undefined,
): CliEnvelope {
  if (envelope.ok || envelope.findings.length === 0) return envelope;
  if (envelope.findings.some((finding) => finding.message.includes('flow shape correction (read-only'))) return envelope;
  const record =
    typeof request === 'object' && request !== null ? (request as Record<string, unknown>) : undefined;
  const guidance = resolveFlowShapeRefusalGuidance(
    command.domain,
    command.operation,
    record,
    envelope.findings.map((finding) => finding.message),
  );
  if (guidance === undefined) return envelope;
  const [first, ...rest] = envelope.findings;
  return {
    ...envelope,
    findings: [
      { ...first, message: `${first.message}\n${formatFlowShapeRefusalGuidance(guidance)}` },
      ...rest,
    ],
  };
}

function attachHandoffForExecution(
  root: string,
  command: CliCommand,
  request: CliRequestInput,
  envelope: CliEnvelope,
): CliEnvelope {
  if (!envelope.ok) return withFlowShapeRefusalGuidance(envelope, command, request);
  const arriving = arrivingHandoff(command, request, envelope.result);
  if (arriving === undefined) return envelope;
  const flow = readHandoffFlowStop(root);
  if (flow.kind === 'unavailable') {
    return {
      ...envelope,
      findings: [
        ...envelope.findings,
        {
          code: flow.code,
          message: `next_step unavailable: the cycle-level flow observation cannot be made (${flow.message}) — this is a typed reason, never a \`stop\` or \`non-stop\``,
        },
      ],
    };
  }
  const nextStep: HandoffNextStep | undefined = deriveNextStep({ ...arriving, flow: flow.flow });
  return withNextStep(envelope, nextStep);
}

/**
 * (S96-D-T01 / PO-S96-D-01, PO-S96-D-02; contracts §1.9) The flow judgement ONE
 * operation result's `next_step` carries: the SAME owner `status` publishes
 * (`projectFlowStopSignal`) over the SAME status-closure input, plus that
 * judgement's typed blockers when (and only when) it answers `stop`.
 *
 * Read-only. A typed read failure returns `undefined` — the caller then attaches
 * no handoff at all, so a failed observation can never manufacture a `stop` NOR
 * claim a `non-stop` it did not prove (`contracts §2.3`: 查询失败本身只给 typed
 * 原因，只有已证明其影响覆盖整个 cycle 才可发 `stop`).
 */
/**
 * (S96-D-T01 / PO-S96-D-02; contracts §2.3) The flow read of ONE operation result:
 * the owner's judgement, or the TYPED reason the judgement cannot be made (an
 * ambiguous in-flight Stage set, a cross-cycle durable set, a damaged relation …).
 *
 * The reason is never swallowed: the caller delivers it on the exit's typed
 * `findings` (§2.3 「查询失败本身只给 typed 原因」) instead of dropping the handoff
 * silently, and it is never turned into a `stop` / `non-stop` claim.
 */
type HandoffFlowRead =
  | {
      readonly kind: 'judged';
      readonly flow: { readonly flow_stop: 'stop' | 'non-stop'; readonly blockers?: readonly MesFlowStopBlocker[] };
    }
  | { readonly kind: 'unavailable'; readonly code: string; readonly message: string };

/** The typed code of a failed flow observation, from the existing status family. */
function handoffFlowFailureCode(error: unknown): string {
  if (error instanceof MesStatusError) {
    if (error.code === 'authority-gap') return 'AUTHORITY_GAP';
    if (error.code === 'invalid-input') return 'RUNTIME.INPUT_INVALID';
  }
  return blockedCodeOf(error);
}

function readHandoffFlowStop(root: string): HandoffFlowRead {
  try {
    const input = readStatusClosureInput(root, undefined);
    const options = derivedProjectionOptions(input);
    const flowStop = projectFlowStopSignal(input.facts, options);
    if (flowStop !== 'stop') return { kind: 'judged', flow: { flow_stop: 'non-stop' } };
    return { kind: 'judged', flow: { flow_stop: 'stop', blockers: projectFlowStopBlockers(input.facts, options) } };
  } catch (error) {
    return { kind: 'unavailable', code: handoffFlowFailureCode(error), message: errorMessage(error) };
  }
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
 * projections (mes.md status L1/L2, .agents/contracts/brain/automation/runtime.md#/entities/status-projection-contract):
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
  // (S63-A-T01 / PO-S63-A-02) A fail-closed observation carries 原因 + 该读哪一节:
  // the §3.1 `owner=status` section pointer is appended to the typed refusal
  // message, projected from the generated owner table (never hand-written). A
  // successful observation keeps every byte and receives its cue inside the
  // release envelope builder below.
  return withStatusRefusalCue(observeStatusDomain(root, options));
}

/**
 * The read-only `status` observation body: resolves the observation address,
 * the store and the ONE bounded read set, then projects ONE public observation.
 * Its refusals are decorated with the §3.1 section pointer by `runStatusDomain`.
 */
function observeStatusDomain(root: string, options: StatusCliOptions): CliEnvelope {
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
    const adjunct = projectTerminalAdjunct(
      durableFacts,
      derivedProjectionOptions(statusInput),
    );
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
    // (S49-B-T02 / PO-S49-B-08) The public JSON form filters the internal
    // display basis through the ONE public seam; the human form renders the
    // state only (the other internal fields are never rendered).
    const publicAdjunct = adjunct !== undefined ? projectPublicTerminalAdjunct(adjunct) : undefined;
    const result = options.detail
      ? options.jsonOutput
        ? publicAdjunct !== undefined
          ? { ...detailBase, project_terminal: publicAdjunct }
          : detailBase
        : formatDetailStatus(
            adjunct !== undefined ? { ...detailBase, project_terminal: adjunct } : detailBase,
          )
      : options.jsonOutput
        ? publicAdjunct !== undefined
          ? { ...sparseBase, project_terminal: publicAdjunct }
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
    return projectCurrentCycleEnvelope(command, options, mergedFacts, input);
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
    return projectCurrentCycleEnvelope(command, options, mergedFacts, input);
  }
  // (S49-C-T01 / PO-S49-C-04) An initialized store with no Execute working set,
  // no open cycle and no cycle-bearing terminal observes the ONE legal idle
  // state successfully — the absence of operational facts is no longer a typed
  // failure by itself. A non-idle set keeps the original typed message (and a
  // damaged / uninitialized store still fails closed before this point).
  if (initialized) {
    const idle = idleStatusEnvelope(command, options, mergedFacts, input);
    if (idle !== null) return idle;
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
  if (hasCurrentCyclePlanningBinding(mergedFacts)) {
    return projectCurrentCycleEnvelope(command, options, mergedFacts, input);
  }
  // (S49-C-T01 / PO-S49-C-04) A seeded store whose durable facts are the ONE
  // legal idle observation must project idle instead of the stale seed tuple:
  // the seed record proves initialization identity, never an in-flight
  // scope/phase tuple. A non-idle legacy seeded store keeps returning `null`
  // so the caller's seeded legacy projection (with the HISTORICAL adjunct)
  // stays byte-identical.
  // (S70-A-T01 / PO-S70-A-02 "非 idle 保持原有投影路径") The seeded legacy
  // path keeps its ORIGINAL behaviour byte for byte: a typed failure of this
  // opportunistic idle probe is not the observation here (the seed tuple is),
  // so it returns `null` and the caller keeps the seeded legacy projection.
  const idle = idleStatusEnvelope(command, options, mergedFacts, input, false);
  if (idle !== null) return idle;
  return null;
}

/**
 * (S95-A-T01 / PO-S95-A-02; contracts §2.3; `.agents/contracts/brain/automation/runtime.md#/entities/status-projection-contract`
 * C1) THE public sparse-JSON flow face: `non-stop` is OMITTED (an absent
 * `flow_stop` reads as 「未形成 stop」 — never as a failed read or an implicit
 * blocker), while a proven global `stop` carries the signal together with the
 * SAME-owner typed `blockers` (reason + affected Stage ids). The judgement is
 * the ONE existing owner; this adapter only decides PRESENCE.
 */
function publicSparseFlow(
  flowStop: MesFlowStopSignal | undefined,
  facts: readonly unknown[],
  options: MesStatusProjectionOptions,
): Record<string, unknown> {
  if (flowStop !== 'stop') return {};
  return { flow_stop: 'stop', blockers: projectFlowStopBlockers(facts, options) };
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
 *   - `observation` — the project-level observation;
 *   - the L1 anomaly counters (incl. the cycle-level OPEN `HUMAN_REQUIRED`
 *     count) and the EXISTING `project_terminal` adjunct (the terminal
 *     conclusion) — both unchanged, never recomputed here.
 *
 * (S49-SR08 F02 ruling — public surface must not carry support count / latest
 * stage) The accepted-stage SUPPORT SET is an internal judgement basis: its size
 * (`accepted_stage_support_count`) and its last member (`latest_accepted_stage`)
 * are that set in another form, so the public layer carries NEITHER — no alias,
 * no embedded text. `PO-S49-B-08`(α) forbids the support set (ids, count, latest
 * stage) and the generation identity on the public face; `PO-S49-B-09`(β) keeps
 * them in the internal projections (`projectCycleFilteredStatus` /
 * `projectCycleFilteredDetail` / `projectTerminalAdjunct`).
 *
 * Every value is read off the SAME projections the `--detail` form uses; no
 * currentness / terminal / rejection decision is derived here, and no second
 * status projection source is introduced (HP-015 / HP-016).
 */
function projectCycleFrontierDefaultLayer(
  current: MesCycleFilteredStatus,
  detail: MesDetailStatus,
  facts: readonly MesFactEnvelope[],
  options: MesStatusProjectionOptions,
): Record<string, unknown> {
  return {
    // (S49-B-T02 / PO-S49-B-08 + S49-SR08 F02 ruling) The delivery generation
    // identity AND the accepted-stage support set (its enumeration, its COUNT and
    // its `latest` member) are INTERNAL: the public default layer carries the
    // observation, the counters and the terminal conclusion — nothing else.
    observation: current.observation,
    // (S70-A-T01 / PO-S70-A-03) The flow-level stop/non-stop signal rides the
    // SAME public default layer as the observation and the counters.
    // (S95-A-T01 / PO-S95-A-02) The public sparse face OMITS a non-stop value
    // and carries the SIGNAL + same-owner blockers only for a proven stop.
    ...publicSparseFlow(detail.flow_stop, facts, options),
    ...(detail.counters !== undefined ? { counters: detail.counters } : {}),
    ...(detail.project_terminal !== undefined
      ? { project_terminal: projectPublicTerminalAdjunct(detail.project_terminal) }
      : {}),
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
  // (S49-B-T02 / PO-S49-B-08 + S49-SR08 F02 ruling) No generation identity and no
  // form of the support set (count / latest member) in the public text: the L1 line
  // carries the observation only; counters and `project_terminal=` are rendered by
  // their own existing renderers.
  return current.observation ?? 'between-stage';
}

/**
 * (S49-C-T01 / PO-S49-C-04) The ONE legal idle observation attempt.
 *
 * Returns the successful idle envelope when the durable set is provably idle
 * (no Execute working set, no open cycle, no cycle-bearing terminal), and
 * `null` for every other shape so the caller keeps its ORIGINAL behaviour
 * (typed failure / seeded legacy projection / current-cycle projection). It
 * adds no second judgement: the decision comes from the SAME
 * `projectCycleFilteredStatus` currentness projection every other form uses,
 * and a broken / ambiguous relation keeps failing closed typed (it is not
 * swallowed into idle).
 */
function idleStatusEnvelope(
  command: CliCommand,
  options: StatusCliOptions,
  facts: readonly MesFactEnvelope[],
  scope: StatusClosureInput,
  /**
   * (S70-A-T01 / PO-S70-A-02) `true` only on the durable-facts status path,
   * where the idle attempt IS the observation: its typed failure must be
   * surfaced verbatim. The seeded legacy path passes `false` so its original
   * `null → seeded legacy projection` behaviour is preserved byte for byte.
   */
  surfaceTypedFailure = true,
): CliEnvelope | null {
  try {
    const current = projectCycleFilteredStatus(facts, derivedProjectionOptions(scope));
    if (current.cycle_id !== null) return null;
  } catch (error) {
    // (S70-A-T01 / PO-S70-A-02; E2E-81 ②) An idle ATTEMPT that hits a typed
    // projection failure must NOT be swallowed into `null` (which the caller
    // turns into the fixed "no in-flight work" message): the original typed
    // reason (and its §3.1 section pointer, appended by `runStatusDomain` on the
    // refusal envelope) is the observation. `catch → null` was exactly the C2
    // shape this leg forbids. A non-idle set still returns `null` above, and the
    // seeded legacy path (`surfaceTypedFailure === false`) keeps its original
    // projection path.
    if (!surfaceTypedFailure) return null;
    if (error instanceof MesStatusError && error.code === 'authority-gap') {
      return errorEnvelope(command, 'AUTHORITY_GAP', `cannot project cycle-filtered MES status: ${errorMessage(error)}`);
    }
    return errorEnvelope(command, 'RUNTIME.BLOCKED', `cannot project cycle-filtered MES status: ${errorMessage(error)}`);
  }
  return projectCurrentCycleEnvelope(command, options, facts, scope);
}


/**
 * (S63-A-T01 / PO-S63-A-01) Attach the mechanically projected §3.1 cue to ONE
 * status result value: the JSON forms carry it as the `cue` member (an array of
 * `{ when, read }`), the human forms render one `cue=<WHEN> -> <READ>` line per
 * projected row. An empty cue set leaves the value byte-identical — no empty
 * array, no blank line, no translated verdict.
 */
function withStatusCueValue(value: unknown, cues: readonly StatusCue[]): unknown {
  if (cues.length === 0) return value;
  if (typeof value === 'string') {
    return [value, ...cues.map(formatStatusCue)].filter((line) => line.length > 0).join('\n');
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return { ...(value as Record<string, unknown>), cue: cues };
  }
  return value;
}

/**
 * (S63-A-T01 / PO-S63-A-02) The typed refusal's section pointer: a fail-closed
 * status observation carries 原因 + 该读哪一节, projected from the §3.1
 * `owner=status` row whose `WHEN` key equals the refusal's own code. A code
 * without such a row keeps its message byte-identical (no invented pointer).
 */
function withStatusRefusalCue(envelope: CliEnvelope): CliEnvelope {
  if (envelope.ok) return envelope;
  return {
    ...envelope,
    findings: envelope.findings.map((finding) => ({
      ...finding,
      message: withStatusCuePointer(finding.message, finding.code),
    })),
  };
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
  scope: StatusClosureInput,
): CliEnvelope {
  try {
    const current = projectCycleFilteredStatus(facts, derivedProjectionOptions(scope));
    const adjunct = projectTerminalAdjunct(facts, derivedProjectionOptions(scope));
    // (S70-A-T01 / PO-S70-A-03, PO-S70-A-04) The flow-level `stop / non-stop`
    // observation of THIS durable set, from the SAME projections every other
    // value reads (no new judgement, no route). (S96-D-T01) The judgement's ONE
    // extra input is the cycle Map's Stage set + `depends_on` cells, read ONCE by
    // `readStatusClosureInput` as a pure projection option — status itself reads
    // no file, and no other status value consumes it.
    const flowStop = projectFlowStopSignal(facts, derivedProjectionOptions(scope));
    // (S63-A-T01 / PO-S63-A-01; tech-spec/contracts.md §2.3.2 cue 语义) THE cue
    // of THIS observation: the §3.1 `owner=status` rows whose `WHEN` key equals
    // one of the observation's OWN state tokens — the store-recovery incident
    // status it observed, the projection's own observation value, and (for the
    // stage-scoped shape) the Execute L2 Slice frontier states. The rows are the
    // generated §3.1 artifact, so the cue neither invents a pointer nor becomes
    // a routing decision (`owner=wol/mes/brain` rows are never projected by
    // status).
    //
    // (S67 status cue, Slice frontier) A cue is a state SIGNPOST, not "the event
    // arrived": while the frontier state persists every `status` projects its
    // row, and whether the CV / integration work is really in flight stays
    // Brain's judgement from Link / lifecycle facts. The frontier is read
    // through the SAME pure `projectCycleFilteredDetail` the `--detail` form
    // renders, so bare / `--json` / `--detail` cannot drift (E2E-76 ①); only the
    // stage-scoped shape has a Slice frontier at all (idle / between-stage /
    // cycle-closed carry none).
    const stageScopedFrontier =
      current.cycle_id !== null && current.observation === undefined
        ? projectCycleFilteredDetail(facts, derivedProjectionOptions(scope)).slices
        : undefined;
    const cues = projectStatusCues([
      ...(scope.statusCueTokens ?? []),
      current.observation,
      // (S82-A-T01 / PO-S82-A-06) The C3 Planning-window value is one of the
      // observation's OWN state tokens: it matches the §3.1 `owner=status` row
      // whose `WHEN` key is that value (verbatim — no translation, no table).
      current.planning,
      ...sliceFrontierStateTokens(stageScopedFrontier),
      // (P8 / Q3 裁定) The `owner=status` `stop` row is projected by the value
      // `status` ALREADY computes for `flow_stop` — the strict stop branch of
      // `projectFlowStopSignal` (`'stop'`) — never "a blocker exists", never a
      // typed refusal, never unconditional. The original value is passed
      // untranslated; this adds no second stop judgement and no route decision.
      flowStop,
    ]);
    const okWithCue = (value: unknown): CliEnvelope => okEnvelope(command, withStatusCueValue(value, cues));
    // (S49-C-T01 / PO-S49-C-04) Legal idle routing: the ONE idle observation
    // (no Execute working set, no open cycle, no cycle-bearing terminal) is a
    // SUCCESS — never `RUNTIME.BLOCKED`, never `AUTHORITY_GAP`, and never a
    // BARE `PROJECT_READY` conclusion. It reuses the SAME public presentation
    // seam as every other form (B-T02 filter / formatters) and serializes no
    // per-Stage tuple, no internal generation identity, no support cohort and
    // no `exact_closure`.
    //
    // (S50-A-T01 / PO-S50-A-01) The idle observation carries the closed empty
    // NONE shape: it reports that no Stage is in flight (or that the retained
    // terminal is a formal conclusion) and never a readiness claim. The
    // projection's own adjunct is passed through unchanged, so a legal addressed
    // echo is never silently replaced by a literal.
    if (current.cycle_id === null) {
      const idleAdjunct: MesProjectTerminalAdjunct = adjunct ?? {
        state: 'NONE',
        project_ready: false,
        planned_stage_ids: [],
        accepted_stage_support_ids: [],
        exact_closure: false,
      };
      const detail = projectCycleFilteredDetail(facts, derivedProjectionOptions(scope));
      // (S82-A-T01 / PO-S82-A-02, PO-S82-A-06, PO-S82-A-07) The PRE-CYCLE
      // `plan_candidate` observation is NOT idle: it carries the candidate
      // commit's Stage attribution and the C3 value, and still NO cycle and NO
      // phase (no cycle-bearing fact exists). The `map_pending` window (no
      // tracked Map) never reaches this branch — it is the idle shape below.
      if (current.scope !== undefined) {
        const planningAdjunct: MesProjectTerminalAdjunct = adjunct ?? idleAdjunct;
        if (options.jsonOutput) {
          return okWithCue(
            options.detail
              ? projectPublicCycleDetail({ ...detail, project_terminal: planningAdjunct })
              : {
                  observation: observationClassOf(current),
                  ...publicSparseFlow(detail.flow_stop, facts, derivedProjectionOptions(scope)),
                  scope: current.scope,
                  ...(current.planning !== undefined ? { planning: current.planning } : {}),
                  // (S98-A-T01 / PO-S98-A-01, PO-S98-A-02) The pre-cycle cause annotation +
                  // `--evidence-basis` review pointer, from the SAME observation the other
                  // two forms read (projection-only; never a durable field).
                  ...(current.planning_cause !== undefined ? { planning_cause: current.planning_cause } : {}),
                  project_terminal: projectPublicTerminalAdjunct(planningAdjunct),
                },
          );
        }
        const planningHuman = options.detail
          ? formatDetailStatus({ ...detail, project_terminal: planningAdjunct })
          : [
              `scope=${current.scope}`,
              ...(current.planning !== undefined ? [`planning=${current.planning}`] : []),
              ...formatPlanningWindowCause(current.planning_cause),
              formatProjectTerminalAdjunct(planningAdjunct),
            ]
              .filter((line) => line.length > 0)
              .join('\n');
        return okWithCue(planningHuman);
      }
      if (options.jsonOutput) {
        return okWithCue(
          options.detail
            ? projectPublicCycleDetail({ ...detail, project_terminal: idleAdjunct })
            : {
                // (S70-A-T01 / PO-S70-A-01, PO-S70-A-03) The public idle
                // observation carries the FOURTH observation class and the
                // flow-level signal (`non-stop`: idle is neither stop nor
                // completion).
                observation: observationClassOf(current),
                ...publicSparseFlow(detail.flow_stop, facts, derivedProjectionOptions(scope)),
                ...(detail.counters !== undefined ? { counters: detail.counters } : {}),
                project_terminal: projectPublicTerminalAdjunct(idleAdjunct),
              },
        );
      }
      const human = options.detail
        ? formatDetailStatus({ ...detail, project_terminal: idleAdjunct })
        : [
            formatProjectTerminalAdjunct(idleAdjunct),
            formatSparseStatus({ ...(detail.counters !== undefined ? { counters: detail.counters } : {}) }),
          ]
            .filter((line) => line.length > 0)
            .join('\n');
      return okWithCue(human);
    }
    // (Change D / STATIC-35 + post-terminal conformance audit repair)
    // Legitimate project-level observations with no unique in-flight Stage:
    // the open-cycle Stage-to-Stage boundary (PRE_TERMINAL) and the CLOSED
    // current cycle whose validated terminal is the unique chain tip
    // (CURRENT_PROJECT_READY). The public surface reports the project-level
    // observation and NEVER invents a Stage or picks the next one (Brain +
    // Map own next-Stage selection).
    if (current.observation === 'between-stage' || current.observation === 'cycle-closed') {
      const detail = projectCycleFilteredDetail(facts, derivedProjectionOptions(scope));
      // (Reviewer Finding 2) Public-surface L1/L2 boundary: plain status
      // carries the L1 counters (terminal + accepted supports + anomaly
      // counters); --detail additionally carries the open condition locality
      // (L2). JSON plain must NOT unconditionally leak open_human_required —
      // only --detail does.
      if (options.jsonOutput) {
        // (final review / .agents/contracts/brain/automation/runtime.md#/entities/current-terminal-public-status) The projection-only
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
        // list. `--detail` (the existing flag) still carries the complete basis
        // INTERNALLY, while its PUBLIC projection drops the same internal
        // display basis (S49-B-T02 / PO-S49-B-08). Nothing here changes a
        // currentness / terminal / rejection
        // decision: every value is read off the SAME projections as before.
        const defaultLayer = projectCycleFrontierDefaultLayer(current, detail, facts, derivedProjectionOptions(scope));
        // (S49-B-T02 / PO-S49-B-08) `--detail` keeps the COMPLETE internal
        // basis, but the PUBLIC form filters the generation identity / support
        // cohort / closure flag through the ONE public seam.
        const result = options.detail ? projectPublicCycleDetail(detail) : defaultLayer;
        return okWithCue(result);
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
      return okWithCue(human);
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
    // (S49-B-T02 / PO-S49-B-08) PUBLIC JSON: both forms go through the ONE
    // public seam — the detail keeps its complete internal basis, while the
    // public projection drops the generation identity / support cohort / closure
    // flag; the sparse form only needs the filtered terminal adjunct.
    const result = options.detail
      ? options.jsonOutput
        ? projectPublicCycleDetail(projectCycleFilteredDetail(facts, derivedProjectionOptions(scope)))
        : formatDetailStatus(projectCycleFilteredDetail(facts, derivedProjectionOptions(scope)))
      : options.jsonOutput
        ? {
            // (S70-A-T01 / PO-S70-A-01, PO-S70-A-03) The sparse public JSON
            // carries the observation class and the flow-level signal.
            observation: observationClassOf(current),
            ...publicSparseFlow(flowStop, facts, derivedProjectionOptions(scope)),
            ...projectSparseStatus(tuple),
            // (S82-A-T01 / PO-S82-A-06) The C3 Planning-window value on the
            // SPARSE public JSON — the same token the cue / `--detail` carry.
            ...(current.planning !== undefined ? { planning: current.planning } : {}),
            ...(adjunct !== undefined ? { project_terminal: projectPublicTerminalAdjunct(adjunct) } : {}),
          }
        : [
            formatSparseStatus(projectSparseStatus(tuple)),
            // (S82-A-T01 / PO-S82-A-06) The C3 value as its own line, in the
            // same order as the JSON forms (tuple → planning → terminal).
            ...(current.planning !== undefined ? [`planning=${current.planning}`] : []),
            ...(adjunct !== undefined ? [formatProjectTerminalAdjunct(adjunct)] : []),
          ]
            .filter((line) => line.length > 0)
            .join('\n');
    return okWithCue(result);
  } catch (error) {
    if (error instanceof MesStatusError && error.code === 'authority-gap') {
      return errorEnvelope(command, 'AUTHORITY_GAP', `cannot project cycle-filtered MES status: ${errorMessage(error)}`);
    }
    return errorEnvelope(command, 'RUNTIME.BLOCKED', `cannot project MES status: ${errorMessage(error)}`);
  }
}

/**
 * Run one closed `shape query` request (S57-B-T02 / PO-S57-B-02, contracts §1.1
 * `cli-shape-visibility-contract`).
 *
 * The adapter is deliberately thin: it validates ONLY that the closed request
 * carries the two addressing strings, then hands the pair to the ONE renderer
 * (`cli/shape-visibility.ts`). The surface / kind closed sets and their typed
 * refusal stay with that renderer, so this seam never keeps a second list and
 * never re-derives an answer. No MES / Git / file access, no route, no next
 * action, no dispatch: the request is answered from the owner constants alone.
 */
function runShapeDomain(command: CliCommand, request: CliRequestInput): CliEnvelope {
// The pair is required and non-empty; both are narrowed here so the surface
  // owner receives the same values the refusal judgement above saw.
  const surface = typeof request.surface === 'string' ? request.surface : '';
  const kind = typeof request.kind === 'string' ? request.kind : '';
  // (S94-E-T01 / PO-S94-E-01) The pair requirement is the SAME finding the
  // common rejection assembly reads (`shapeQueryPairFinding`): one source, and
  // this unchanged path keeps its pre-patch response byte for byte.
  const [pairRefusal] = collectShapeQueryRequestShapeFindings(command, request, new Set());
  if (pairRefusal !== undefined) {
    return errorEnvelope(command, pairRefusal.code, pairRefusal.message);
  }
  const result = describeShape(surface, kind);
  if (!result.ok) return errorEnvelope(command, result.code, result.message);
  return okEnvelope(command, result.description);
}

/** Render one typed query gap with its reason, candidates and the sections to read. */
function formatWorkItemGap(gap: WorkItemQueryGap): string {
  const parts = [gap.message];
  if (gap.candidates !== undefined && gap.candidates.length > 0) {
    parts.push(`candidates: ${gap.candidates.join(', ')}`);
  }
  if (gap.read.length > 0) {
    parts.push(`read: ${gap.read.map((row) => `${row.when} → ${row.read}`).join(' | ')}`);
  }
  return parts.join('; ');
}

/**
 * (S100-J-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
 * 「并行可运行集合」) THE ONE work-item read chain: the SAME bounded closure
 * input, the SAME currentness projection and the SAME projection-only
 * runnable-slice input every work-item consumer uses (the bare `work-item`
 * entry and the §1.8 refusal supply), so the two can never disagree.
 *
 * The runnable-slice input is derived while the EXECUTE working set is the
 * question AND in the cold-start window (`PLANNING` + `planning=accepted`, i.e.
 * the accepted Plan exists with zero current-generation execute-scope facts — it
 * is judged on the SAME generation-filtered detail that derives the phase
 * predicate): the assembly owner
 * (`execute/stage-readiness.ts#readRunnableSliceObservations`) resolves the
 * current accepted generation, reads the exact digest-verified Plan blob through
 * the ONE bounded reader, runs the ONE readiness judgement and hands back
 * per-Slice `depends_on` + obligation conclusions. Every other non-EXECUTE phase
 * (or an observation without a unique in-flight Stage / cycle) keeps the existing
 * single-item answer with no extra read at all — the phase predicate itself is
 * untouched, so the cold-start answer still reports `PLANNING`.
 *
 * Failures are the OWNER's own typed refusals (`PLAN_GAP` /
 * `RESULT_BINDING_MISMATCH` naming the unprovable input) — never a guessed set.
 * Reads only: no MES / Git / file byte is written on any path.
 */
function readWorkItemQuery(
  root: string,
  evidenceViews: readonly MesFactEnvelope[] | undefined,
  onUnproven: 'throw' | 'observation-only' = 'throw',
  /**
   * (S95-A-T01 / PO-S95-A-01; contracts §1.9) The optional Stage LOCATOR of a
   * parallel round. It is addressing only: it rides the SAME projection option
   * object (checked against the trusted relation by the ONE currentness owner)
   * and never adds a fact / Plan / Slice / basis input.
   */
  addressedStage?: string,
): WorkItemQueryResult {
  const scope = readStatusClosureInput(root, evidenceViews);
  const projectionOptions = {
    ...derivedProjectionOptions(scope),
    ...(addressedStage === undefined ? {} : { addressedStageId: addressedStage }),
  };
  const detail = projectCycleFilteredDetail(scope.facts, projectionOptions);
  // (S100-J-T01 / ADR-093) THE cold-start window: the SAME generation-filtered
  // detail that derives the phase predicate says `PLANNING` (no current-generation
  // execute-scope fact) while the Planning window value is `accepted` (the
  // current accepted Plan). Only then does the SAME assembly answer here; every
  // other non-EXECUTE phase keeps its existing single-item answer with no extra
  // read at all.
  const coldStart = detail.phase === 'PLANNING' && detail.planning === 'accepted';
  if (detail.phase !== 'EXECUTE' && !coldStart) return queryCurrentWorkItem(detail);
  const milestoneFacts = readinessInputFacts(scope);
  // (S107 repair — ONE oracle source) The SAME stage-scoped status projection as
  // before, now handing back the ONE canonical classification it performed over
  // this read set. The old-generation Work bucket below consumes THAT result, so
  // this read set is classified once — never a second `classifyInvalidHistory`.
  const { status: current, oracle: currentnessOracle } = projectCycleFilteredStatusWithOracle(scope.facts, projectionOptions);
  if (current.scope === undefined || current.cycle_id === null) return queryCurrentWorkItem(detail);
  let runnable: ReturnType<typeof readRunnableSliceObservations>;
  try {
    runnable = readRunnableSliceObservations({
      gitRoot: root,
      // The narrow-carry read restored the bounded durable historical integration
      // facts the readiness judgement's own carry leg consumes; they are NEVER
      // merged into the general status projection.
      facts: milestoneFacts,
      stageId: current.scope,
      cycleId: current.cycle_id,
      // (S107-B-T01 / contracts §1.6「Task frontier 的读面依据」) The SAME
      // generation-filtered observation the query projects: its lane rows name
      // the unique current-generation authorizing Work whose `git_basis` is the
      // consumer basis of that lane's Task frontier. It is the projection's OWN
      // identity (never a second currentness judgement) and it is handed to the
      // ONE assembly, which proves the basis against the ACTUAL checkout.
      lanes: detail.slices,
    });
  } catch (error) {
    // The bare entry reports the owner's typed refusal (the runnable set cannot
    // be proven). The §1.8 supply is a BOUNDED convenience appended to an
    // already-typed refusal and must never become a second failure, so it
    // degrades to the SAME query's observation-only mode — the exact answer it
    // gave before the runnable set existed, claiming no set and no proof.
    if (onUnproven === 'observation-only') return queryCurrentWorkItem(detail);
    throw error;
  }
  // (S107-A-T01 / PO-S107-A-01; contracts §1.6 旧代 lane 输入语义 / ADR-093 §1.6)
  // THE SAME provable old-generation Work conclusion the status projection
  // consumed to omit a lane row: bucketed from the SAME selected read set
  // (`scope.facts` = the SAME `readStatusClosureInput` assembly) and the SAME
  // canonical classification that status projection just performed
  // (`status.ts#projectCycleFilteredStatusWithOracle` → `classifyInvalidHistory`).
  // `work-item` therefore keeps naming the omitted Slice's
  // `execute.lane-worktree` with the EXISTING `lane=no-current-work-fact` token —
  // never `no-lane-fact` inferred from the row's absence, and never a second
  // judgement or a new field.
  const oldGenerationOnlySliceIds = new Set(
    selectSupersededWorkRefsBySlice(scope.facts, currentnessOracle.supersededFactIds).keys(),
  );
  return queryCurrentWorkItem(detail, runnable, oldGenerationOnlySliceIds);
}

/**
 * (S88-C-T01 / PO-S88-08, PO-S88-10; `tech-spec/contracts.md#1.8`) THE
 * on-demand, read-only work-item supply of the EXISTING W1 / W2 refusals.
 *
 * It reuses the SAME chain the bare `work-item` entry uses
 * (`readWorkItemQuery`: `readStatusClosureInput` → `projectCycleFilteredDetail`
 * with the same `derivedProjectionOptions` → the same projection-only
 * runnable-slice input → `queryCurrentWorkItem`), so the supply can never
 * disagree with the query — no second currentness resolver, no second read set
 * and no second field table. It runs AFTER the original typed refusal (the
 * materializer refuses before it, the WOL pre-read validates before it) and
 * writes nothing.
 *
 * Anything the shared read cannot decide (idle / between stages / a genuine
 * ambiguity / missing L2 field / unreadable root) yields `undefined`: the
 * original typed refusal then stands alone, exactly as before this increment.
 * So does the ordered parallel `runnable_slices[]` answer: it names NO single
 * current item, so there is nothing to supply.
 *
 * A runnable set the read side cannot PROVE degrades to the SAME query's
 * observation-only mode (it supplies the observation's decidable single item or
 * nothing) instead of surfacing the owner's typed gap a second time: the supply
 * decorates an already-refused request and must never become a new failure.
 */
export function readWorkItemRefusalSupply(root: string): string | undefined {
  try {
    return renderWorkItemRefusalSupply(readWorkItemQuery(root, undefined, 'observation-only'));
  } catch {
    // (§1.8 停止条件) No trustworthy projection ⇒ no supply. The original typed
    // refusal keeps its own code and text; a failed supply read never becomes a
    // second failure of the caller's request.
    return undefined;
  }
}

/**
 * Append the §1.8 supply to an ALREADY-REFUSED envelope's single typed reason.
 *
 * Everything else is kept byte for byte (code, result / two-column outcome,
 * refs, runtime): the original reason stays a byte-exact prefix and only the
 * bounded supply follows it. A success envelope, a non-covered entry, a
 * diagnostic without a single reason, or an undecidable read returns the
 * envelope UNCHANGED — so the success path is byte-identical by construction.
 */
function withWorkItemRefusalSupply(
  envelope: CliEnvelope,
  root: string,
  covered: boolean,
): CliEnvelope {
  if (!covered || envelope.ok) return envelope;
  if (envelope.findings.length !== 1) return envelope;
  const supply = readWorkItemRefusalSupply(root);
  if (supply === undefined) return envelope;
  const [finding] = envelope.findings;
  return {
    ...envelope,
    findings: [{ ...finding, message: `${finding.message}${WORK_ITEM_SUPPLY_SEPARATOR}${supply}` }],
  };
}

/** (§1.8 W1) W1 supply coverage: a progression event kind refused as a typed MES no-write. */
function mesRefusalCarriesSupply(envelope: CliEnvelope, eventKind: unknown): boolean {
  if (envelope.ok) return false;
  if (typeof eventKind !== 'string' || !isW1ProgressionEventKind(eventKind)) return false;
  return envelope.findings.length === 1 && envelope.findings[0].code.startsWith('MES.');
}

/**
 * (S98-C-T01 / PO-S98-C-01) The MISSING-PLANNING-CARRIER diagnosis of one
 * accepted-generation refusal, at the PUBLIC entry's refusal boundary.
 *
 * Why here and not inside the writer: the write decision (typed code, order,
 * no-write) stays exactly where it is, and the write preamble keeps its
 * original shape — it still reads ONLY what the request explicitly names
 * (`evidence_binding`), never a Planning Evidence dir of its own accord. This
 * supplement runs AFTER the writer already refused, exactly like the existing
 * §1.8 refusal supply, and only for the ONE refusal it addresses: the frozen
 * "finds no current accepted Plan generation for stage …" sentence of a request
 * that declared NO `evidence_binding`.
 *
 * The (stage, cycle) it probes is a DIAGNOSTIC ADDRESS, never a semantic input:
 * the stage is read from the request's own payload with the same shape the
 * family payload declares, and the cycle is resolved by the ONE existing owner
 * (`resolveCurrentOpenCycle`) over the durable read-only facts. An
 * unprovable address, an unreadable root or a scope with no legal carrier
 * leaves the refusal byte for byte unchanged (the read-only listing owner
 * decides that, never this boundary). The appended text names exact
 * `commit/path/sha256` carriers and the explicit binding; it authorizes
 * nothing and never becomes a write input.
 */
function withMissingPlanningCarrierDiagnostic(
  envelope: CliEnvelope,
  root: string,
  request: CliRequestInput,
): CliEnvelope {
  if (envelope.ok || envelope.findings.length !== 1) return envelope;
  const eventKind = request.event_kind;
  if (typeof eventKind !== 'string') return envelope;
  const binding = request.binding;
  if (binding === undefined) return envelope;
  // An EXPLICIT binding keeps the entry's ORIGINAL typed decision and no-write.
  // The two S123 shapes (a tip-only binding, a binding that drops one
  // generation's independent PVR) are supplemented AFTER the refusal by the
  // SAME read-only carrier listing — see `withIncompletePlanningCarrierDiagnostic`.
  if ('evidence_binding' in binding) {
    return withIncompletePlanningCarrierDiagnostic(envelope, root, request, binding, eventKind);
  }
  const [finding] = envelope.findings;
  if (finding.code !== 'MES.BINDING_MISMATCH') return envelope;
  if (!finding.message.startsWith(`semantic event ${eventKind} finds no current accepted Plan generation for stage `)) {
    return envelope;
  }
  const pair = acceptedGenerationGapDiagnosticAddress(root, eventKind, request.payload);
  if (pair === undefined) return envelope;
  const authorityRefs = Array.isArray(binding.authority_refs)
    ? binding.authority_refs.filter((ref): ref is string => typeof ref === 'string')
    : [];
  if (authorityRefs.length === 0) return envelope;
  const hint = describeUnboundPlanningCarriers(root, pair.stage_id, pair.delivery_cycle_id, authorityRefs, eventKind);
  if (hint === undefined) return envelope;
  return {
    ...envelope,
    findings: [{ ...finding, message: `${finding.message}. ${hint}` }],
  };
}

/**
 * (S123-A-T01 / PO-S123-A-01..04) The MISSING-PREDECESSOR / MISSING-SUPPORT
 * diagnosis of one ALREADY-REFUSED `execute.lane.start` / `execute.task.start`
 * request that DID carry an explicit `evidence_binding`.
 *
 * The refusal itself (typed code, order, no-write) stays exactly where it is:
 * the write preamble keeps reading ONLY the carriers the request names, and the
 * succession/support oracle keeps deciding from that read set. What this
 * supplement answers is the question the refusal wording leaves open — "does
 * `resulting set` mean MES durable facts only?" — with the ONE read-only carrier
 * listing of the SAME (stage, cycle): the exact published `plan_acceptance` /
 * `planning_verification_result` carriers of the chain, tip to root.
 *
 * It never widens authorization: a published-but-unnamed carrier is named only
 * with verified `commit/path/sha256` material the owner itself re-read; a fact
 * whose carrier this (stage, cycle) does not publish is called exactly that and
 * NO ref is offered; anything the exact reader refuses (unprovable commit, bad
 * digest, foreign subject, malformed unit, forged support relation) keeps the
 * original refusal byte for byte. The listing is diagnostic material for
 * assembling an EXPLICIT request — never a write input, never a cache.
 */
function withIncompletePlanningCarrierDiagnostic(
  envelope: CliEnvelope,
  root: string,
  request: CliRequestInput,
  binding: Record<string, unknown>,
  eventKind: string,
): CliEnvelope {
  if (eventKind !== LANE_START_EVENT_KIND && eventKind !== TASK_START_EVENT_KIND) return envelope;
  if (envelope.findings.length !== 1) return envelope;
  const [finding] = envelope.findings;
  if (finding.code !== 'MES.BINDING_MISMATCH') return envelope;
  // The refusal must be the "a named chain step is absent from THIS read set"
  // shape. Any other BINDING_MISMATCH (stale token, wrong worktree, forged
  // support target, …) keeps its own text untouched.
  const missingTargetRefusal =
    finding.message.includes('cannot resolve accepted-generation tips:') && finding.message.includes('（missing target no-write）');
  const missingSupportRefusal =
    finding.message.includes('plan_acceptance verification_result_ref') &&
    finding.message.includes('does not resolve to a durable planning_verification_result fact');
  if (!missingTargetRefusal && !missingSupportRefusal) return envelope;
  let parsed: ReturnType<typeof parseEvidenceBinding>;
  try {
    parsed = parseEvidenceBinding(binding.evidence_binding);
  } catch {
    // An unparseable explicit binding is the entry's own typed refusal.
    return envelope;
  }
  if (!('stage_id' in parsed.subject)) return envelope;
  const stageId = parsed.subject.stage_id;
  const cycle = parsed.subject.delivery_cycle_id;
  const requestStage = diagnosticStageIdOf(request.payload ?? {});
  if (requestStage !== undefined && requestStage !== stageId) return envelope;
  const authorityRefs = Array.isArray(binding.authority_refs)
    ? binding.authority_refs.filter((ref): ref is string => typeof ref === 'string')
    : [];
  if (authorityRefs.length === 0) return envelope;
  // The request's OWN read set, through the SAME exact reader the writer used:
  // an unreadable / untrusted / foreign carrier throws and keeps the refusal.
  let boundViews: readonly MesFactEnvelope[];
  try {
    boundViews = resolveEvidenceBindingViews(root, parsed, authorityRefs);
  } catch {
    return envelope;
  }
  let chain: ReturnType<typeof listCyclePlanningCarrierChain>;
  try {
    chain = listCyclePlanningCarrierChain(root, () => readGitHead(root), stageId, cycle, authorityRefs);
  } catch {
    return envelope;
  }
  if (!chain.ok || chain.read.generations.length === 0) return envelope;
  const byPa = new Map(chain.read.generations.map((generation) => [generation.pa_fact_id, generation] as const));
  const boundIds = new Set(boundViews.map((fact) => fact.fact_id));
  const referencedByBound = new Set(
    boundViews
      .filter((fact) => fact.fact_kind === 'plan_acceptance')
      .map((fact) => fact.supersedes_plan_acceptance_ref)
      .filter((ref): ref is string => typeof ref === 'string' && ref.length > 0),
  );
  const boundTips = boundViews.filter(
    (fact) => fact.fact_kind === 'plan_acceptance' && !referencedByBound.has(fact.fact_id),
  );
  // The generation THIS request aimed at is its own bound tip; the published tip
  // is only the fallback when the request named no unique PA (never a semantic
  // input — the diagnosis only explains the refusal the request itself caused).
  const startId = boundTips.length === 1 ? boundTips[0].fact_id : chain.read.generations[0].pa_fact_id;
  const start = byPa.get(startId);
  if (start === undefined) return envelope;
  const walked: CyclePlanningCarrierGeneration[] = [];
  const missingPa: CyclePlanningCarrierGeneration[] = [];
  const missingPvr: CyclePlanningCarrierGeneration[] = [];
  const unresolved: { readonly kind: 'plan_acceptance' | 'planning_verification_result'; readonly fact_id: string; readonly pa_fact_id?: string }[] = [];
  const seen = new Set<string>();
  let cursor: CyclePlanningCarrierGeneration | undefined = start;
  while (cursor !== undefined) {
    if (seen.has(cursor.pa_fact_id)) return envelope;
    seen.add(cursor.pa_fact_id);
    walked.push(cursor);
    if (!boundIds.has(cursor.pa_fact_id)) {
      if (cursor.pa_carriers.length === 0) unresolved.push({ kind: 'plan_acceptance', fact_id: cursor.pa_fact_id });
      else missingPa.push(cursor);
    }
    const pvr = cursor.verification_result_ref;
    if (pvr !== undefined && !boundIds.has(pvr)) {
      if (cursor.pvr_carriers.length === 0) unresolved.push({ kind: 'planning_verification_result', fact_id: pvr, pa_fact_id: cursor.pa_fact_id });
      else missingPvr.push(cursor);
    }
    if (cursor.predecessor === null) break;
    const next = byPa.get(cursor.predecessor);
    if (next === undefined) {
      unresolved.push({ kind: 'plan_acceptance', fact_id: cursor.predecessor });
      break;
    }
    cursor = next;
  }
  // Tie the supplement to the ACTUAL refusal: the entry must have named at
  // least one of the facts this chain walk found missing / unprovable.
  const missingIds = [...missingPa.map((g) => g.pa_fact_id), ...missingPvr.map((g) => g.verification_result_ref as string), ...unresolved.map((entry) => entry.fact_id)];
  if (!missingIds.some((factId) => finding.message.includes(JSON.stringify(factId)))) return envelope;
  const refText = (ref: CyclePlanningCarrierRef): string => `${ref.commit}:${ref.path} sha256=${ref.sha256}`;
  const carrierText = (refs: readonly CyclePlanningCarrierRef[]): string =>
    refs.length === 0 ? 'no verified carrier' : refs.map(refText).join(', ');
  const sentences: string[] = [
    'missing-planning-carrier diagnosis (read-only; authorizes no write): the resulting set of this write is the durable facts ∪ the exact Evidence carriers that evidence_binding.evidence_refs names — a published Planning carrier this request did not name is missing from that set, which is never evidence that MES did not persist it',
  ];
  for (const generation of missingPa) {
    sentences.push(
      generation.pa_fact_id === startId
        ? `missing plan_acceptance generation "${generation.pa_fact_id}"`
        : `missing predecessor plan_acceptance generation "${generation.pa_fact_id}"`,
    );
  }
  for (const generation of missingPvr) {
    sentences.push(
      `missing support planning_verification_result "${generation.verification_result_ref as string}" of plan_acceptance generation "${generation.pa_fact_id}"`,
    );
  }
  for (const entry of unresolved) {
    const subject =
      entry.kind === 'plan_acceptance'
        ? `predecessor plan_acceptance generation "${entry.fact_id}"`
        : `support planning_verification_result "${entry.fact_id}" of plan_acceptance generation "${entry.pa_fact_id as string}"`;
    sentences.push(
      `the ${subject} is not provided by any published carrier of this (stage, cycle) — no exact ref is offered because none is verified; use this Stage/cycle's read-only published Planning carrier listing before resending`,
    );
  }
  const missingRefs: CyclePlanningCarrierRef[] = [];
  const seenRefs = new Set<string>();
  const offer = (refs: readonly CyclePlanningCarrierRef[]): void => {
    for (const ref of refs) {
      const key = `${ref.commit}:${ref.path}`;
      if (seenRefs.has(key)) continue;
      seenRefs.add(key);
      missingRefs.push(ref);
    }
  };
  for (const generation of walked) {
    if (missingPa.includes(generation)) offer(generation.pa_carriers);
    if (missingPvr.includes(generation)) offer(generation.pvr_carriers);
  }
  if (missingRefs.length > 0) {
    sentences.push(`missing evidence_binding.evidence_refs [${missingRefs.map(refText).join('; ')}]`);
  }
  sentences.push(
    `published carrier chain of (stage "${stageId}", cycle "${cycle}") from tip to root — every generation's plan_acceptance carrier and its planning_verification_result support carrier must be named: ${walked
      .map(
        (generation, index) =>
          `${index === 0 ? '[tip]' : '[predecessor]'} plan_acceptance "${generation.pa_fact_id}" carrier ${carrierText(generation.pa_carriers)} -> planning_verification_result "${generation.verification_result_ref as string}" carrier ${carrierText(generation.pvr_carriers)}`,
      )
      .join('; ')}`,
  );
  sentences.push(
    'resend the SAME request with exactly those missing refs added to evidence_binding.evidence_refs (subject and every other member unchanged) — a read-only carrier listing authorizes no write',
  );
  return {
    ...envelope,
    findings: [{ ...finding, message: `${finding.message}. ${sentences.join('. ')}` }],
  };
}

/** The DIAGNOSTIC (stage, cycle) address of one accepted-generation gap (never a semantic input). */
function acceptedGenerationGapDiagnosticAddress(
  root: string,
  eventKind: string,
  payload: Record<string, unknown> | undefined,
): { readonly stage_id: string; readonly delivery_cycle_id: string } | undefined {
  if (payload === undefined) return undefined;
  const stageId = diagnosticStageIdOf(payload);
  if (stageId === undefined) return undefined;
  let facts: readonly MesFactEnvelope[];
  try {
    facts = readMesSnapshotFacts(root);
  } catch {
    return undefined;
  }
  try {
    const cycle = resolveCurrentOpenCycle(eventKind, facts, {
      durableFactIds: new Set(facts.map((fact) => fact.fact_id)),
    });
    return { stage_id: stageId, delivery_cycle_id: cycle };
  } catch {
    // No unique open cycle (or an unreadable relation): no diagnostic address.
    return undefined;
  }
}

/**
 * The stage an Execute request's payload names, read the SAME way each family
 * payload declares it (`stage_id`, the task id's stage prefix, or the bounded
 * result scope). A value that is not a canonical Stage ID is never guessed; the
 * caller simply gets no diagnostic.
 */
function diagnosticStageIdOf(payload: Record<string, unknown>): string | undefined {
  if (isCanonicalStageId(payload.stage_id)) return payload.stage_id;
  if (typeof payload.task_id === 'string') {
    const fromTask = /^(S\d+)-/u.exec(payload.task_id);
    if (fromTask !== null) return fromTask[1];
  }
  const result = payload.result;
  if (typeof result === 'object' && result !== null && !Array.isArray(result)) {
    const scope = (result as Record<string, unknown>).scope;
    if (typeof scope === 'object' && scope !== null && !Array.isArray(scope)) {
      const scoped = (scope as Record<string, unknown>).stage_id;
      if (isCanonicalStageId(scoped)) return scoped;
    }
    const named = (result as Record<string, unknown>).stage_id;
    if (isCanonicalStageId(named)) return named;
  }
  return undefined;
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

// ---------------------------------------------------------------------------
// Common request-shape rejection boundary (S94-E-T01 / PO-S94-E-01)
// ---------------------------------------------------------------------------

/**
 * (S94-E-T01 / PO-S94-E-01; contracts §1.1「同一对象报全」) The inputs of ONE
 * domain's OWN request-shape contribution.
 */
export interface RequestShapeContext {
  readonly root: string;
  readonly command: CliCommand;
  readonly request: CliRequestInput;
  readonly record: Record<string, unknown>;
  readonly alreadyRejected: boolean;
  /**
   * (S94-E-T01 / PO-S94-E-01) The request fields the REQUEST-ROOT layer already
   * refused (`resolveRequestInput`'s `rejectedFields`). A field in this set has
   * exactly ONE owner — the root layer — so an entry collector must not judge it
   * again: the value is not the caller's value any more (a non-string is not a
   * lane id, an invalid enum is not a mode), and reporting it twice would break
   * the single-error response's byte compatibility. Collect-all is unaffected:
   * findings about OTHER fields are still collected.
   */
  readonly rootRejectedFields: ReadonlySet<string>;
}

export type RequestShapeCollector = (context: RequestShapeContext) => readonly CliFinding[];

/**
 * (S94-E-T01 / PO-S94-E-01) DERIVED delegation coverage — the ONE place that
 * says how each domain's OWN request-shape layers join the common assembly.
 *
 * The record is TOTAL over `CanonicalDomain` (the closed domain matrix is the
 * machine owner of that set): adding a domain to `CANONICAL_DOMAINS` fails the
 * build until its owner collector is registered here, so no domain can silently
 * lose its layer findings — the defect this repair closes (evidence publish's
 * subject/basis were dropped because the delegation list was hand-written).
 * Every entry delegates to the domain's OWN module; no rule is copied here and
 * the assembly never dispatches on a hand-maintained domain name list.
 */
export const REQUEST_SHAPE_COLLECTORS: Readonly<Record<CanonicalDomain, RequestShapeCollector>> = {
  boundary: ({ command, request }) => collectBoundaryEntryShapeFindings(command, request),
  integration: ({ root, command, request, rootRejectedFields }) =>
    collectIntegrationEntryShapeFindings(root, command, request, rootRejectedFields),
  worktree: ({ command, request, rootRejectedFields }) =>
    collectWorktreeRequestShapeFindings(command, request, rootRejectedFields),
  mes: ({ root, command, request, record }) => collectMesRequestShapeFindings(root, command, request, record),
  evidence: ({ command, request, rootRejectedFields }) =>
    collectEvidenceRequestShapeFindings(command, request, rootRejectedFields),
  envelope: ({ command, record, alreadyRejected }) =>
    collectEnvelopeRequestShapeFindings(command, record, alreadyRejected),
  shape: ({ command, request, rootRejectedFields }) =>
    collectShapeQueryRequestShapeFindings(command, request, rootRejectedFields),
  wol: ({ command, request, alreadyRejected, rootRejectedFields }) =>
    collectWolEntryShapeFindings(command, request, alreadyRejected, rootRejectedFields),
  // The two bare read-only queries own NO operation and NO request input: the
  // dispatcher handles them BEFORE any `--json` / `--request` input exists, so
  // there is no entry-shaped layer to contribute. This is a declared, reviewable
  // zero — not "we judged there is none".
  'work-item': () => [],
  'stage-readiness': () => [],
};

/**
 * The `shape` query's OWN request layer: the closed `(surface, kind)` pair is a
 * requirement of the entry, and once the pair is present BOTH values are judged
 * by the surface owner (`describeShape`), whose typed refusal stays its own.
 *
 * (S94-E repair F2 / contracts §1.1「同一对象报全」) Each member is judged ONCE
 * and INDEPENDENTLY: a member the request-root layer already refused keeps that
 * owner's single finding, and the OTHER member's missing-required defect is still
 * reported — a root-layer rejection of one member never suppresses the findings
 * the same request object still allows. A request whose only defect is the
 * incomplete pair keeps the pre-patch single message byte for byte.
 */
function shapeQueryClosedSchemaText(): string {
  const closedSchema = REQUEST_KNOWN_FIELDS_BY_DOMAIN.shape;
  return `closed schema: ${[...(closedSchema ?? [])].join(', ')}; closed surface set: ${SHAPE_SURFACES.join(', ')}`;
}

function shapeQueryPairFinding(): CliFinding {
  return {
    code: 'RUNTIME.INPUT_INVALID',
    message: `shape query requires the closed request fields "surface" and "kind" (${shapeQueryClosedSchemaText()})`,
  };
}

/**
 * ONE missing member of the pair, reported NEXT TO another member's root-layer
 * refusal. The pre-patch pair message stays reserved for the case where the pair
 * is the request's only defect, so this message names the member that is really
 * absent (the other one carries its root owner's finding already).
 */
function shapeQueryMissingFieldFinding(field: string): CliFinding {
  return {
    code: 'RUNTIME.INPUT_INVALID',
    message: `shape query requires the closed request field "${field}" (${shapeQueryClosedSchemaText()})`,
  };
}

function collectShapeQueryRequestShapeFindings(
  command: CliCommand,
  request: CliRequestInput,
  rootRejectedFields: ReadonlySet<string>,
): readonly CliFinding[] {
  if (command.operation !== 'query') return [];
  const surface = request.surface;
  const kind = request.kind;
  const surfaceUsable = typeof surface === 'string' && surface.length > 0;
  const kindUsable = typeof kind === 'string' && kind.length > 0;
  const surfaceDeclared = surfaceUsable && SHAPE_SURFACES.some((declared) => declared === surface);
  const findings: CliFinding[] = [];
  // A member is MISSING only when the request-root layer did not already refuse
  // it: a refused member's value is no longer the caller's value, and its own
  // single type / enum finding already stands.
  const missing: string[] = [];
  // (S94-E repair F3 / contracts §1.1「同一对象报全」) Each member is judged ONCE,
  // against the declaration that OWNS it, and never on behalf of its sibling:
  //   - `surface` is closed by the owner declared surface set, so a present value
  //     is judgeable on its OWN — even when `kind` is absent or was refused by
  //     the request-root layer (a sibling's defect never suppresses it);
  //   - `kind`'s value domain belongs to the surface that selects it, so it is
  //     judged only when `surface` is a declared member (with no surface there is
  //     no value domain to close `kind` against, and its absence is reported by
  //     the pair rule instead).
  if (!surfaceUsable) {
    if (!rootRejectedFields.has('surface')) missing.push('surface');
  } else if (!surfaceDeclared) {
    const surfaceRefusal = describeShape(surface, kindUsable ? kind : '');
    if (!surfaceRefusal.ok) findings.push({ code: surfaceRefusal.code, message: surfaceRefusal.message });
  }
  if (!kindUsable) {
    if (!rootRejectedFields.has('kind')) missing.push('kind');
  } else if (surfaceDeclared) {
    const described = describeShape(surface, kind);
    if (!described.ok) findings.push({ code: described.code, message: described.message });
  }
  if (missing.length === 0) return findings;
  // The incomplete pair as the request's ONLY defect keeps the pre-patch single
  // message byte for byte (no judged value beside it, no root-layer refusal).
  // Otherwise every missing member is named on its own, after the independent
  // value findings, so all defects of the same request stay judgeable at once.
  if (findings.length === 0 && !rootRejectedFields.has('surface') && !rootRejectedFields.has('kind')) {
    return [shapeQueryPairFinding()];
  }
  return [...findings, ...missing.map((field) => shapeQueryMissingFieldFinding(field))];
}

/**
 * (S94-E-T01 / PO-S94-E-01; contracts §1.1「同一对象报全」) The ONE ordered
 * request-shape collection at the CLI's common rejection boundary. The
 * request-root layer is already collected by `resolveRequestInput`; this adds
 * the entry's OWN owner layers through `REQUEST_SHAPE_COLLECTORS` (total over
 * the closed domain matrix), in each entry's pre-existing judgement order. Each
 * layer's rules stay with its owner module — this function only orders them and
 * hands the ordered findings to the ONE assembly component (`assembleRejection`,
 * which also owns the exit code).
 *
 * A request with NO finding takes the unchanged command path, so a single shape
 * error keeps its pre-patch response byte for byte and a shape-valid request
 * keeps its existing business first-reject untouched.
 */
function collectRequestEntryShapeFindings(context: RequestShapeContext): readonly CliFinding[] {
  const domain = context.command.domain;
  if (domain === null || !isCanonicalDomain(domain)) return [];
  return REQUEST_SHAPE_COLLECTORS[domain](context);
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

  // (S123-B-T01 / contracts §1.10) `--catalog` is the read-only flow quick
  // reference of the EXISTING `shape query` operation only. Every other entry
  // refuses the declared flag typed instead of silently ignoring it.
  if (parsed.catalog === true && !(command.domain === 'shape' && command.operation === 'query')) {
    emitEnvelope(
      errorEnvelope(
        command,
        'RUNTIME.INPUT_INVALID',
        'only "proofloop shape query --catalog" accepts --catalog; it is the read-only flow request-shape quick reference',
      ),
    );
    return CLI_EXIT.BLOCKED;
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
  // work-item: the ONE read-only current work-item query (S88-A-T02 /
  // contracts §1.6; S94-A-T01 declares it in the closed registry). It is a
  // top-level read-only entry — handled BEFORE the closed-registry checks and
  // BEFORE the generic `<domain> <operation>` requirement, so its own branch
  // owns the "no operation" shape. It IS registered in `CANONICAL_DOMAINS` /
  // `DOMAIN_REGISTRY` (discoverable public face) with an EMPTY `operations`
  // list: the empty list only says "no subcommand" and never makes the generic
  // dispatcher reach a bare command. It accepts no request input and NEVER
  // writes MES/Git/files. It reuses the SAME
  // bounded durable + Evidence merged read and the SAME currentness projection
  // `status` consumes (`readStatusClosureInput` → `projectCycleFilteredDetail`),
  // so it introduces no second currentness resolver.
  if (parsed.positionals[0] === 'work-item') {
    const workItemCommand: CliCommand = { domain: 'work-item', operation: null };
    const refuse = (code: string, message: string): number => {
      emitEnvelope(errorEnvelope(workItemCommand, code, message));
      return CLI_EXIT.BLOCKED;
    };
    if (parsed.positionals.length !== 1) {
      return refuse(
        'RUNTIME.SCHEMA_MISMATCH',
        `work-item is a top-level read-only entry and takes no <operation> (received: ${parsed.positionals.slice(1).join(' ')})`,
      );
    }
    // (S95-A-T01 / PO-S95-A-01; contracts §1.9「CLI 注册」/ FR-025) When several
    // Stages of this cycle are in flight, the caller may NAME the Stage the
    // answer is about. The value is addressing only — the Runtime checks it
    // against the current trusted relation before projecting; an unknown /
    // out-of-cycle / already-accepted address is the existing typed refusal.
    const addressedWorkItemStage = parsed.stage;
    if (addressedWorkItemStage !== undefined && !isCanonicalStageId(addressedWorkItemStage)) {
      return refuse(
        'RUNTIME.INPUT_INVALID',
        `work-item --stage must be a canonical Stage id (/^S\\d+$/, received ${JSON.stringify(addressedWorkItemStage)})`,
      );
    }
    if (parsed.requestPath !== undefined || parsed.jsonInput !== undefined) {
      return refuse('RUNTIME.INPUT_INVALID', 'work-item accepts no request input; it is a bare read-only query');
    }
    if (parsed.wire === true) {
      return refuse('RUNTIME.INPUT_INVALID', 'work-item accepts no --wire: the bare-packet wire output applies to "envelope construct" only');
    }
    if (parsed.detail === true) {
      return refuse('RUNTIME.INPUT_INVALID', 'work-item accepts no --detail: the query already returns the full L2 record and its pointers');
    }
    let workItemRoot: string;
    try {
      const explicitRoot = parsed.projectRoot ?? env[PROOFLOOP_ROOT_ENV];
      workItemRoot = resolveTrustRoot({ explicitRoot, cwd }).root;
    } catch (error) {
      return refuse(blockedCodeOf(error), errorMessage(error));
    }
    let queryEvidenceBasis: unknown;
    if (parsed.evidenceBasis !== undefined) {
      let parsedBasis: unknown;
      try {
        parsedBasis = JSON.parse(parsed.evidenceBasis) as unknown;
      } catch {
        return refuse('RUNTIME.INPUT_INVALID', '--evidence-basis must be valid closed JSON');
      }
      const basisError = validateEvidenceBasisShape(parsedBasis);
      if (basisError !== undefined) {
        return refuse('RUNTIME.INPUT_INVALID', `--evidence-basis is not the owner-declared closed exact-ref shape: ${basisError}`);
      }
      queryEvidenceBasis = parsedBasis;
    }
    let queryEvidenceViews: readonly MesFactEnvelope[] | undefined;
    if (queryEvidenceBasis !== undefined) {
      try {
        queryEvidenceViews = resolveObservationEvidenceViews(
          workItemRoot,
          queryEvidenceBasis as ObservationEvidenceBasis | readonly ObservationEvidenceBasis[],
        );
      } catch (error) {
        if (error instanceof EvidenceError || error instanceof EvidenceBindingError) {
          return refuse(error.code, errorMessage(error));
        }
        return refuse('RUNTIME.BLOCKED', `cannot resolve the observation evidence basis: ${errorMessage(error)}`);
      }
    }
    try {
      const result = readWorkItemQuery(
        workItemRoot,
        queryEvidenceViews,
        'throw',
        addressedWorkItemStage,
      );
      if (result.ok) {
        emitEnvelope(okEnvelope(workItemCommand, result));
        return CLI_EXIT.OK;
      }
      emitEnvelope(errorEnvelope(workItemCommand, result.code, formatWorkItemGap(result)));
      return CLI_EXIT.BLOCKED;
    } catch (error) {
      // The readiness / accepted-Plan assembly's OWN typed refusals
      // (PLAN_GAP / RESULT_BINDING_MISMATCH, naming the unprovable input) are
      // reported verbatim — the same family `stage-readiness` reports. A typed
      // read-set refusal (ambiguous in-flight Stages / an unprovable Stage
      // address) keeps the SAME `AUTHORITY_GAP` family the status face reports,
      // never a generic runtime failure.
      if (error instanceof LaneProgressionError) return refuse(error.code, error.message);
      if (error instanceof MesStatusError) return refuse(handoffFlowFailureCode(error), errorMessage(error));
      return refuse(blockedCodeOf(error), `cannot read the current work item: ${errorMessage(error)}`);
    }
  }
  // stage-readiness: the ONE read-only Stage readiness query (S93-A-T01 /
  // PO-S93-A-01, PO-S93-A-02; contracts §4.4「Stage readiness 判定与输入组装收进
  // Runtime」; S94-A-T01 declares it in the closed registry). Like `status` /
  // `work-item` it is a top-level read-only entry — handled BEFORE the
  // closed-registry checks and BEFORE the generic `<domain> <operation>`
  // requirement, so its own branch owns the "no operation" shape. It IS
  // registered in `CANONICAL_DOMAINS` / `DOMAIN_REGISTRY` (discoverable public
  // face) with an EMPTY `operations` list: the empty list only says "no
  // subcommand" and never makes the generic dispatcher reach a bare command.
  // It accepts no request input and NEVER writes MES/Git/files.
  //
  // It assembles NO caller answer: the current in-flight Stage and its unique
  // delivery cycle come from the SAME currentness projection `status` /
  // `work-item` consume, the fact closure (durable + Evidence) from the SAME
  // bounded read, and every readiness input (accepted Plan blob identity, the
  // complete planned Slice set, the actual integration HEAD) is derived by the
  // ONE assembly owner (`execute/stage-readiness.ts`) before the EXISTING
  // judgement runs once. No Slice set / Plan graph / basis / impact / facts are
  // accepted from the caller, and the answer carries no next action.
  if (parsed.positionals[0] === 'stage-readiness') {
    const readinessCommand: CliCommand = { domain: 'stage-readiness', operation: null };
    const refuse = (code: string, message: string): number => {
      emitEnvelope(errorEnvelope(readinessCommand, code, message));
      return CLI_EXIT.BLOCKED;
    };
    if (parsed.positionals.length !== 1) {
      return refuse(
        'RUNTIME.SCHEMA_MISMATCH',
        `stage-readiness is a top-level read-only entry and takes no <operation> (received: ${parsed.positionals.slice(1).join(' ')})`,
      );
    }
    // (S95-A-T01 / PO-S95-A-01; contracts §1.9「CLI 注册」/ FR-025) When several
    // Stages of this cycle are in flight, the caller may NAME the Stage the
    // question is about; the address is checked against the current trusted
    // relation (never supplied facts / Plan / Slice set / basis) before the
    // SAME readiness assembly runs. A non-canonical value is an input refusal.
    const addressedReadinessStage = parsed.stage;
    if (addressedReadinessStage !== undefined && !isCanonicalStageId(addressedReadinessStage)) {
      return refuse(
        'RUNTIME.INPUT_INVALID',
        `stage-readiness --stage must be a canonical Stage id (/^S\\d+$/, received ${JSON.stringify(addressedReadinessStage)})`,
      );
    }
    if (parsed.requestPath !== undefined || parsed.jsonInput !== undefined) {
      return refuse(
        'RUNTIME.INPUT_INVALID',
        'stage-readiness accepts no request input: the planned Slice set, Plan graph, basis, impact and facts are derivable Runtime inputs, not caller fields',
      );
    }
    if (parsed.wire === true) {
      return refuse('RUNTIME.INPUT_INVALID', 'stage-readiness accepts no --wire: the bare-packet wire output applies to "envelope construct" only');
    }
    if (parsed.detail === true) {
      return refuse('RUNTIME.INPUT_INVALID', 'stage-readiness accepts no --detail: the answer already carries the per-Slice outcome and its reasons');
    }
    if (parsed.evidenceBasis !== undefined) {
      return refuse(
        'RUNTIME.INPUT_INVALID',
        'stage-readiness accepts no --evidence-basis: it observes the current relation, never a caller-supplied evidence address',
      );
    }
    let readinessRoot: string;
    try {
      const explicitRoot = parsed.projectRoot ?? env[PROOFLOOP_ROOT_ENV];
      readinessRoot = resolveTrustRoot({ explicitRoot, cwd }).root;
    } catch (error) {
      return refuse(blockedCodeOf(error), errorMessage(error));
    }
    let readinessScope: StatusClosureInput;
    try {
      readinessScope = readStatusClosureInput(readinessRoot, undefined);
    } catch (error) {
      return refuse(blockedCodeOf(error), `cannot read MES snapshot facts: ${errorMessage(error)}`);
    }
    let current: MesCycleFilteredStatus;
    try {
      // (S95-A-T01 / PO-S95-A-01) The optional Stage address rides the SAME
      // projection option object; the ONE currentness owner checks it against the
      // trusted relation and refuses an unknown / out-of-cycle / accepted Stage.
      current = projectCycleFilteredStatus(readinessScope.facts, {
        ...derivedProjectionOptions(readinessScope),
        ...(addressedReadinessStage === undefined ? {} : { addressedStageId: addressedReadinessStage }),
      });
    } catch (error) {
      if (error instanceof MesStatusError && error.code === 'authority-gap') {
        return refuse('AUTHORITY_GAP', `cannot project cycle-filtered MES status: ${errorMessage(error)}`);
      }
      return refuse(blockedCodeOf(error), `cannot project cycle-filtered MES status: ${errorMessage(error)}`);
    }
    // The readiness question is only addressable while the current relation
    // proves ONE in-flight Stage of ONE open cycle. Anything else (idle, a
    // between-Stage / closed-cycle observation) is the existing typed gap — the
    // query never guesses a Stage from the seed, a Map entry or an incidental
    // Slice.
    if (current.cycle_id === null || current.scope === undefined) {
      return refuse(
        'AUTHORITY_GAP',
        'stage-readiness cannot resolve a unique in-flight Stage of the current delivery cycle from the durable relation (no readiness question is addressable here — read `proofloop status` for the current observation)',
      );
    }
    try {
      const answer = readStageReadiness({
        gitRoot: readinessRoot,
        facts: readinessInputFacts(readinessScope),
        stageId: current.scope,
        cycleId: current.cycle_id,
      });
      emitEnvelope(okEnvelope(readinessCommand, answer));
      return CLI_EXIT.OK;
    } catch (error) {
      if (error instanceof LaneProgressionError) {
        return refuse(error.code, error.message);
      }
      return refuse(blockedCodeOf(error), `cannot read the Stage readiness: ${errorMessage(error)}`);
    }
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

  // (S115-A-T01 / PO-S115-A-03; `tech-spec/contracts.md#/entities/mes-init-cli-contract`)
  // `mes init` is a request-free infrastructure operation. The OTHER operations'
  // options (a stage selector, the L2 detail projection, a caller evidence basis
  // and the construct-only wire output) are refused typed BEFORE the initializer
  // runs — never silently ignored, never a second input channel for init. The
  // `--wire` flag is already part of the global rule above; the remaining three
  // are scoped to this operation only.
  if (domain === 'mes' && operation === 'init') {
    const refusedOptions: string[] = [];
    if (parsed.stage !== undefined) refusedOptions.push('--stage');
    if (parsed.detail === true) refusedOptions.push('--detail');
    if (parsed.evidenceBasis !== undefined) refusedOptions.push('--evidence-basis');
    if (refusedOptions.length > 0) {
      emitEnvelope(
        errorEnvelope(
          command,
          'RUNTIME.INPUT_INVALID',
          `mes init accepts no operation options (received: ${refusedOptions.join(', ')}) — initialization takes the project root only, never a selector, a detail projection or a caller evidence basis`,
        ),
      );
      return CLI_EXIT.BLOCKED;
    }
  }

  // Closed request input: root-bound/no-follow `--request` file or inline
  // `--json`; unknown fields / conflicts fail closed BEFORE any handler runs
  // (dispatcher maps every failure to exit 2, no write).
  const requestValidation = resolveRequestInput(root, command, parsed);
  // (S94-E-T01 / PO-S94-E-01) The CLI's common rejection boundary: the
  // request-root layer's findings plus the entry's OWN owner layers, assembled
  // ONCE. A request whose shape layers are all clean takes the unchanged
  // command path, so a single shape error keeps its pre-patch response byte for
  // byte and a shape-valid request keeps its existing business first-reject.
  const entryShapeFindings =
    requestValidation.record === undefined || requestValidation.request === undefined
      ? []
      : collectRequestEntryShapeFindings({
          root,
          command,
          request: requestValidation.request,
          record: requestValidation.record,
          alreadyRejected: !requestValidation.ok,
          rootRejectedFields: new Set(
            requestValidation.ok ? [] : requestValidation.rejectedFields ?? [],
          ),
        });
  const shapeFindings = requestValidation.ok
    ? entryShapeFindings
    : [...requestValidation.findings, ...entryShapeFindings];
  if (!requestValidation.ok || shapeFindings.length > 0) {
    // ONE assembled refusal for the SAME request object — never a handler call,
    // so the refusal stays a typed no-write.
    const rejection = assembleRejection(command, shapeFindings);
    // The `mes` branch's existing W1 supply projection is applied to the
    // assembled envelope exactly as the command path applies it (its own guard
    // already requires exactly one MES.* finding, so a combined refusal adds
    // none and a single MES finding keeps its pre-patch response).
    const envelope =
      command.domain === 'mes'
        ? withWorkItemRefusalSupply(
            rejection.envelope,
            root,
            mesRefusalCarriesSupply(rejection.envelope, requestValidation.record?.event_kind),
          )
        : rejection.envelope;
    emitEnvelope(envelope);
    return cliExitForEnvelope(envelope);
  }

  // boundary: the mechanical deterministic Git adapter. It owns only
  // mechanical status/index/stage/commit/post-commit checks; Brain still owns
  // boundary selection and all recovery decisions.
  if (domain === 'boundary') {
    // (S96-D-T01 / PO-S96-D-01) The accepted result carries the ACTIVE handoff.
    // (S125-B-T01 / PO-S125-B-02) every boundary close runs under the ONE
    // public dispatch-level main-repository write lock (re-read baseline).
    const envelope = attachHandoffForExecution(
      root,
      command,
      requestValidation.request,
      withMainWriteSerialization(root, command, () => runBoundaryDomain(root, command, requestValidation.request, {
        // (S100-D-T02 / PO-S100-D-02) `boundary close slice-output` carries the
        // pre-freeze durable CV PASS precondition, judged over THIS SAME read set
        // (the status input composition is invoked at most once per close).
        currentStatusFacts: () => readStatusClosureInput(root, undefined).facts,
      })),
    );
    emitEnvelope(envelope);
    return cliExitForEnvelope(envelope);
  }

  // integration: the dedicated mechanical Integration adapter. It is NOT a
  // `boundary close` boundary type; it owns only the deterministic Git
  // transaction (prechecks / candidate shape / stale-base / scope / conflict
  // precheck / staged apply / commit / post-commit). Brain still owns the
  // ready (CV PASS + durable candidate ref) and all recovery decisions.
  if (domain === 'integration') {
    // (S125-B-T01 / PO-S125-B-02) `integration apply` runs under the SAME
    // public dispatch-level main-repository write lock (re-read baseline).
    const envelope = attachHandoffForExecution(
      root,
      command,
      requestValidation.request,
      withMainWriteSerialization(root, command, () =>
        runIntegrationDomain(root, command, requestValidation.request, {
          readCurrentFacts: (durableFacts, target) =>
            mergeTargetScopePlanningEvidence(root, durableFacts, target),
        })),
    );
    emitEnvelope(envelope);
    return cliExitForEnvelope(envelope);
  }

  // worktree: the mechanical Git worktree seam adapter. It exposes the
  // existing git-worktree primitives (create/list/remove) as the ONLY
  // agent-facing lane seam; it owns no Execute lifecycle decision. Brain
  // still decides WHEN/WHICH Slice lane and the cleanup timing.
  if (domain === 'worktree') {
    const envelope = attachHandoffForExecution(
      root,
      command,
      requestValidation.request,
      runWorktreeDomain(root, command, requestValidation.request, {
        readCurrentFacts: (durableFacts, target) =>
          mergeTargetScopePlanningEvidence(root, durableFacts, target),
      }),
    );
    emitEnvelope(envelope);
    return cliExitForEnvelope(envelope);
  }

  // mes: the mechanical MES persistence adapter. It owns the deterministic
  // high-level-semantic-event → durable-fact materialization + atomic
  // transaction (`materialize`) and the request-free infrastructure
  // initialization (`init`, S115-A-T01: the closed-registry gate + the EMPTY
  // request root already ran above, and the adapter only calls the existing
  // `initializeMes`). The former table-driven Stage-transition entry is
  // RETIRED: it is not a closed operation any more, so its kinds are refused as
  // unknown operations before any request input / state read. Brain still owns
  // accept/arbitrate/transition, the Planning-entry predicate and all routing /
  // recovery decisions.
  if (domain === 'mes') {
    // (S88-C-T01 / PO-S88-08, PO-S88-10; contracts §1.8) W1: the materializer
    // has ALREADY produced its own typed no-write (for Planning / terminal /
    // HUMAN_REQUIRED before any state read). Only then — and only for the §1.8
    // progression event kinds — the SAME read-only query projects the bounded
    // supply onto the existing reason. A success envelope is untouched.
    const refused = runMesDomain(root, command, requestValidation.request);
    // (S96-D-T01 / PO-S96-D-01) The accepted result carries the ACTIVE handoff;
    // a typed no-write is untouched.
    const envelope = attachHandoffForExecution(
      root,
      command,
      requestValidation.request,
      withWorkItemRefusalSupply(
        // (S98-C-T01 / PO-S98-C-01) The accepted-generation gap's missing-carrier
        // diagnosis is appended BEFORE the §1.8 supply: the original typed reason
        // stays a byte-exact prefix, an unprovable / carrier-less scope adds
        // nothing, and the W1 budget is measured on the supply part only.
        withMissingPlanningCarrierDiagnostic(refused, root, requestValidation.request),
        root,
        mesRefusalCarriesSupply(refused, requestValidation.request.event_kind),
      ),
    );
    emitEnvelope(envelope);
    return cliExitForEnvelope(envelope);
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
    const envelope = attachHandoffForExecution(
      root,
      command,
      requestValidation.request,
      runEvidenceDomain(root, command, requestValidation.request),
    );
    emitEnvelope(envelope);
    return cliExitForEnvelope(envelope);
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
    return cliExitForEnvelope(envelope);
  }
  // shape: the read-only CLI shape visibility query face (S57-B-T02 /
  // contracts §1.1). It answers ONE `(surface, kind)` with that kind's closed
  // shape rendered from the surface owner constants — no MES/Git/file access,
  // no route, no next action, no dispatch, no durable effect.
  if (domain === 'shape') {
    if (parsed.catalog === true) {
      // (S123-B-T01 / contracts §1.10) ONE read from the existing catalog:
      // Execute → 收口, in catalog order, with the owner-resolved fields,
      // conditions, common rejection causes and owner pointers. Read-only.
      if (parsed.requestPath !== undefined || parsed.jsonInput !== undefined) {
        const refusal = errorEnvelope(
          command,
          'RUNTIME.INPUT_INVALID',
          'shape query --catalog is the bare flow request-shape quick reference and accepts no request input',
        );
        emitEnvelope(refusal);
        return cliExitForEnvelope(refusal);
      }
      const reference = describeFlowRequestShapes();
      if (!reference.ok || reference.reference === undefined) {
        const refusal = errorEnvelope(
          command,
          reference.code ?? 'RUNTIME.INPUT_INVALID',
          reference.message ?? 'the flow request-shape quick reference could not be resolved',
        );
        emitEnvelope(refusal);
        return cliExitForEnvelope(refusal);
      }
      const envelope = okEnvelope(command, reference.reference);
      emitEnvelope(envelope);
      return CLI_EXIT.OK;
    }
    const envelope = runShapeDomain(command, requestValidation.request);
    emitEnvelope(envelope);
    return cliExitForEnvelope(envelope);
  }
  // wol: the cross-owner coordination shell (S61-A-T01 / contracts §1.2). It
  // owns EXACTLY two operations — `cleanup` (existing worktree mechanical
  // removal, then the existing `execute.git_cleanup` materialization) and
  // `stage-rotation` (existing controlled archive, then the existing
  // working-set exit) — each forwarding the owner closed request sets verbatim
  // and reporting its own two-column outcome. No third operation, no generic
  // dispatcher, no durable state, no route / next action.
  if (domain === 'wol') {
    // (S88-C-T01 / PO-S88-08; contracts §1.8) W2: the shell's OWN closed
    // pre-read (`validateWolRequest` / the forwarded owner validators) has
    // already refused. The TWO WOL operations ARE the covered set (the shell's
    // closed operation list — the domain/operation check above already ran), so
    // every refused column gains the same bounded, same-source supply while its
    // two-column outcome and typed code stay byte-identical.
    const refused = runWolDomain(root, command, requestValidation.request);
    // (S96-D-T01 / PO-S96-D-01) The accepted two-column outcome carries the
    // ACTIVE handoff of its own catalog step; a rejected column is untouched.
    const envelope = attachHandoffForExecution(
      root,
      command,
      requestValidation.request,
      withWorkItemRefusalSupply(refused, root, true),
    );
    emitEnvelope(envelope);
    return cliExitForEnvelope(envelope);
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


/**
 * (S125-B-T01 / PO-S125-B-02, revised) The ONE main-repository write
 * serialization point of the public dispatch layer. It consumes the EXISTING
 * per-canonical-root transaction lock (`mes/transaction.ts#acquireTransactionLock`:
 * same owner, same path formula, same discipline) — this shell never opens,
 * copies or re-implements a second lock, and never adds a second code family.
 *
 * The baseline is RE-READ after the lock is taken (a pre-lock reading is never
 * trusted): a HEAD move or a newly-appearing dirty path while waiting for the
 * lock is a typed no-write. When uncontended the pre/post readings are equal by
 * construction, so every existing domain outcome stays byte-identical.
 */
function withMainWriteSerialization(root: string, command: CliCommand, run: () => CliEnvelope): CliEnvelope {
  const snapshot = (): { head: string; dirty: string } => ({
    head: readGitHead(root),
    dirty: execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], { cwd: root, encoding: 'utf8' }),
  });
  let before: { head: string; dirty: string } | undefined;
  try {
    before = snapshot();
  } catch {
    // A read-only baseline probe failure is not this guard's refusal: the
    // domain's own typed Git failures own that surface.
    before = undefined;
  }
  let releaseMainWriteSerialization: () => void;
  try {
    releaseMainWriteSerialization = acquireTransactionLock(root);
  } catch (error) {
    // The EXISTING transaction owner's own held / owner-dead / unreadable-lock
    // refusal keeps its existing public surface (`MES.RUNTIME_FAILURE`) and its
    // own message; this shell never invents a second lock code.
    if (error instanceof MesTransactionError) {
      return errorEnvelope(command, 'MES.RUNTIME_FAILURE', errorMessage(error));
    }
    throw error;
  }
  try {
    if (before !== undefined) {
      let after: { head: string; dirty: string } | undefined;
      try {
        after = snapshot();
      } catch {
        after = undefined;
      }
      if (after !== undefined) {
        if (after.head !== before.head) {
          return errorEnvelope(
            command,
            'MES.RUNTIME_FAILURE',
            `the main-repository baseline moved while the write lock was being acquired (HEAD ${before.head} → ${after.head}) — the request is refused on the re-read baseline, zero write`,
          );
        }
        if (before.dirty === '' && after.dirty !== '') {
          return errorEnvelope(
            command,
            'MES.RUNTIME_FAILURE',
            `a main-repository write appeared while the write lock was being acquired (${after.dirty.trim().split('\n').slice(0, 5).join('; ')}) — the request is refused on the re-read baseline, zero write`,
          );
        }
      }
    }
    return run();
  } finally {
    releaseMainWriteSerialization();
  }
}

if (require.main === module) {
  void (async () => {
    process.exitCode = await proofloopCli(process.argv.slice(2));
  })();
}