/**
 * @proofloop/runtime — pure sparse status / bounded detail projections
 * (S01-C-T01).
 *
 * Projects the durable MES facts into the two read-only status views the
 * MES Contract defines (mes.md "status 一级视图" / "status 二级视图",
 * .agents/contracts/brain/automation/runtime.md#/entities/status-projection-contract):
 *
 *   - `projectSparseStatus` — the primary view exposes ONLY `scope` /
 *     `phase` and the non-zero sparse anomaly counters
 *     (ADR-009 minimal exposure). Zero counters are omitted, and a counter
 *     set with nothing non-zero is omitted entirely.
 *   - `projectDetailStatus` — the bounded detail view re-reads the SAME
 *     durable facts and adds only the allowed L2 fields the facts actually
 *     carry (Git basis / accepted Plan ref / candidate Plan ref / planning
 *     verification result ref / plan digest); it never
 *     invents current-work / owner / blocked_by / latest Result-Finding ref
 *     when the durable facts do not contain them, is deterministic and
 *     read-only, and FAILS CLOSED on any input that carries
 *     `next_action` / `route` / `reasoning` or other unknown fields
 *     (HP-001 / STATIC-05: MES never generates a next action or routes).
 *
 * This module is a pure fact projection: no store I/O, no writes, no
 * mutation of the input, no second state machine (STATIC-14). The CLI
 * observation entry (S01-C-T02) feeds it the validated root-bound seed
 * record produced by `seedMesBootstrap`.
 */
import { CANONICAL_STAGE_ID_RE } from '@proofloop/kernel';
import {
  MES_ANOMALY_COUNTERS,
  MES_STATUS_PHASES,
  type MesAnomalyCounterKey,
  type MesGitBasis,
  type MesStatusTuple,
  type MesStatusPhase,
} from './bootstrap';
import {
  MES_FACT_KINDS,
  MES_SLICE_ID_RE,
  MES_TASK_ID_RE,
  MES_TASK_STATUSES,
  MES_VERIFIER_VERDICTS,
  MES_FINDING_DISPOSITIONS,
  MES_ROUTE_CODES,
  MES_RESUME_TARGETS,
  MES_GIT_SUBKINDS,
} from './types';
import type { MesFactEnvelope, MesTaskStatus } from './types';
import {
  countOpenHumanRequiredFindings,
  isHistoricallyValidHumanRequiredOrigin,
  resolveHumanRequiredConditions,
  resolveHumanRequiredResolutionLegalityError,
  uniqueFindingClassification,
} from './human-required-oracle';
import type { HumanRequiredOpenCondition } from './human-required-oracle';
import { duplicateAcceptedStageSupportError, isDurableAcceptedStageSupport, verifyProjectReadyPlanShapeError, verifyProjectReadySupportError, verifyProjectReadySuccessionGraphError } from './terminal';
import { createSupportClosureScope, WORKING_SET_EXECUTE_CARRIER_KINDS } from './cycle';
import type { MesSupportClosureScope } from './cycle';
// (S26-A-T01) The CV verdict is NOT re-derived here: the status projection
// consumes the ONE existing durable CV basis reader (Slice-level CV `result` +
// exact `finding_evidence_refs → result_ref` binding) and the ONE shared Task
// lifecycle read seam. Both are plain caller-supplied-fact readers, so the
// dependency graph stays acyclic (no semantic-event handler is imported).
import { readCvBasis } from '../execute/cv-result';
import { resolveLatestTaskFacts } from './task-status';
import { resolvePlanAcceptanceGenerationTips, resolveWorkLineageTips, workLineageKeyOf } from './binding';
import { validateMesFactEnvelope, SchemaValidationError } from './validate';
// (S95-C-T01 / PO-S95-C-01) The invalid-history oracle also owns the ONE
// readable-but-non-authorizing conflict closure this projection consumes (no
// second currentness resolver, no new read-graph edge).
import { classifyInvalidHistory, conflictClosedWorkIds } from './history-oracle';
import type { MesInvalidHistoryClassification } from './history-oracle';
import { classifyFrozenHistoryGapIds } from './frozen-history-gaps';
import { canonicalStringify } from '../canonical';
// (S70-A-T01 / PO-S70-A-03, PO-S70-A-04) The flow-level `stop / non-stop`
// signal and the recovery-blocker judgement are the SAME durable relations the
// §3.1 `owner=status` cue already projects (`unresolvedRecoveryIncidentRefs` is
// the ONE declared∖completed relation reader; no second judgement is created).
import { unresolvedRecoveryIncidentRefs } from './status-cue';
// (S82-A-T01 / PO-S82-A-01..A-07) The C3 Planning-window observation: the pure
// anchor resolution over the bounded Git metadata the read face hands in
// (`mes/planning-window.ts`) plus the value predicates below — ONE projection,
// no second currentness classifier, no Map body, no durable write.
import {
  isPlanContentWriteCommit,
  resolvePlanningWindowAnchor,
  type MesPlanningWindowValue,
  type PlanningWindowAnchor,
  type PlanningWindowGitFacts,
} from './planning-window';
/** Closed failure code for a status projection input violation. */
/** Closed failure codes for a status projection input violation. */
export type MesStatusErrorCode = 'invalid-input' | 'authority-gap';

/**
 * Bounded error raised on any fail-closed projection input. The code
 * discriminates the typed failure class:
 *   - `invalid-input` — malformed / unknown / non-envelope projection input;
 *   - `authority-gap`  — (S05-C-T01) the current-cycle identity / phase
 *     cannot be proven from the durable facts (missing / duplicate /
 *     cross-cycle / no stage provenance); status stops typed AUTHORITY_GAP
 *     instead of inventing semantics (PO-S05-C-01 / STATIC-30 / HP-007).
 */
export class MesStatusError extends Error {
  public readonly code: MesStatusErrorCode;
  /**
   * (S95-A-T01) The INTERNAL, non-public discriminant of the ONE frontier shape
   * that is legal but has no single Stage: a delivery cycle with ≥2 in-flight
   * Stages (`ordinary parallelism`, ADR-090 / FR-025). The Stage-scoped tuple
   * cannot be named, while the CYCLE-level flow judgement still can — the
   * judgement owner reads this marker instead of matching any message text.
   * Absent on every other failure, so a cycle that cannot be decided stays
   * undecidable (no `flow_stop` value is claimed).
   */
  public readonly parallelFrontier?: { readonly cycleId: string };

  constructor(
    message: string,
    code: MesStatusErrorCode = 'invalid-input',
    parallelFrontier?: { readonly cycleId: string },
  ) {
    super(message);
    this.name = 'MesStatusError';
    this.code = code;
    this.parallelFrontier = parallelFrontier;
  }
}

function statusFail(message: string): never {
  throw new MesStatusError(message);
}

/** Fail closed typed AUTHORITY_GAP (S05-C-T01): the current-cycle identity /
 * phase cannot be proven from the durable facts — never invent it. */
function statusAuthorityGap(message: string): never {
  throw new MesStatusError(message, 'authority-gap');
}

/**
 * (S119-A-T01 / PO-S119-A-01..04; contracts §1.9「多 Stage 裸读歧义指引」) THE
 * ONE executable Stage-guidance refusal body. BOTH landings — the ordinary
 * cycle-filtered projection and the legal-idle backtrack — render THIS
 * function's output, so the two texts cannot drift into two hand-maintained
 * copies. The pre-existing reason prefix and Stage ID list are preserved
 * verbatim; only the guidance sentence is appended. The guidance is addressing
 * ONLY: it names exactly the two EXISTING read-only queries, never a
 * `status --stage` scope (that entry does not exist) and never a JSON Stage
 * field (the request input stays closed).
 */
function ambiguousInFlightStageRefusal(stageIds: readonly string[]): string {
  return (
    `ambiguous in-flight stage: ${stageIds.length} same-cycle candidate stages without accepted-stage support (${stageIds.join(', ')}) — ` +
    '按 Stage 查询请用 `proofloop work-item --stage <Sxx>` 或 `proofloop stage-readiness --stage <Sxx>`' +
    '（Stage 是该入口的 CLI 选项，不写进 JSON 请求）；read: tech-spec/contracts.md#/entities/mes-active-handoff-contract §1.9「CLI 注册」'
  );
}

/** True when `value` is a non-negative integer (sparse counter values). */
function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * True when `value` contains any C0 control character (U+0000–U+001F), DEL
 * (U+007F), or Unicode line/paragraph separators (U+2028/U+2029). The
 * fail-closed guard prevents newline/control injection into status output and
 * keeps human/JSON output from emitting routing or next-action text.
 */
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}

/**
 * Require a non-empty string free of control characters (fail closed on
 * newline/CR/control injection into any status text field).
 */
function expectSafeText(field: unknown, label: string): string {
  if (typeof field !== 'string' || (field as string).length === 0) {
    statusFail(`${label} must be a non-empty string`);
  }
  if (hasControlCharacter(field as string)) {
    statusFail(`${label} must not contain control characters`);
  }
  return field as string;
}

/** Closed fields a status tuple may carry (unknown fails closed). */
// `required_skill` retained ONLY for legacy seed tolerance (Phase 2D retirement):
// old tuples may still carry it, but new projections never emit it.
const TUPLE_KNOWN_FIELDS = ['scope', 'phase', 'required_skill', 'counters'] as const;

/** Closed fields the durable seed record (detail input) may carry. */
const SEED_RECORD_KNOWN_FIELDS = [
  'schema_version',
  'seed_id',
  'authority_refs',
  'accepted_plan_ref',
  'plan_digest',
  'candidate_plan_ref',
  'planning_verification_result_ref',
  'git_basis',
  'status',
] as const;

/** Closed fields a Git basis object may carry (unknown fails closed). */
const GIT_BASIS_KNOWN_FIELDS = ['head', 'branch', 'worktree'] as const;

/**
 * Primary (L1) status view: scope / phase plus the
 * non-zero sparse anomaly counters, in canonical counter order. The
 * `counters` field is omitted entirely when nothing is non-zero.
 */
export interface MesSparseStatus {
  /**
   * Per-Stage scope / phase. Omitted on a project-level
   * between-Stage observation (STATIC-35) where no unique in-flight Stage
   * exists and the legal PRE_TERMINAL frontier is reported instead.
   */
  readonly scope?: string;
  readonly phase?: string;
  readonly counters?: Readonly<Partial<Record<MesAnomalyCounterKey, number>>>;
}

/**
 * Bounded detail (L2) view: the primary projection plus ONLY the allowed
 * detail fields the durable seed facts actually carry — the accepted Plan ref,
 * the Plan digest and the planning binding. Fields for which no durable fact
 * exists (current work / owner / blocked_by / latest Result-Finding ref /
 * cleanup) are omitted, never invented.
 *
 * (S77-B-T01 / PO-S77-B-01) A Git basis is NOT an allowed L2 detail field
 * (tech-spec/contracts.md#2.3): the retired `git_basis` projection stays out of
 * this type and out of every detail output. A legal Git basis INPUT is still
 * validated unchanged (PO-S77-B-02).
 */
export interface MesDetailStatus extends MesSparseStatus {
  readonly accepted_plan_ref?: string;
  readonly plan_digest?: string;
  /**
   * Verified candidate (pre-accept) Plan ref, when the durable seed record
   * carries the planning binding (S02-B-T02). Never invented.
   */
  readonly candidate_plan_ref?: string;
  /**
   * Planning verification result ref of the PLAN_READY fact that produced
   * the acceptance, when the durable seed record carries it (S02-B-T02).
   * Never invented.
   */
  readonly planning_verification_result_ref?: string;
  /**
   * (S06-A-T01 / PO-S06-A-02) Projection-only `project_terminal` observation
   * adjunct (.agents/contracts/brain/automation/runtime.md#/entities/current-terminal-public-status): CURRENT_PROJECT_READY /
   * HISTORICAL_PROJECT_READY / PRE_TERMINAL with exact terminal/cycle identity
   * and planned/support closure. Present only when a current cycle / terminal
   * observation is proven; never a MES fact / phase / route / second store.
   */
  readonly project_terminal?: MesProjectTerminalAdjunct;
  /**
   * (S70-A-T01 / PO-S70-A-01, PO-S70-A-05) The PUBLIC observation class of
   * this detail projection: `stage-scoped` / `between-stage` / `cycle-closed` /
   * `idle`. Present on every detail observation so the category is machine
   * readable in the JSON forms, not only in human text (E2E-81 ①).
   */
  readonly observation?: MesStatusObservationClass;
  /**
   * (S70-A-T01 / PO-S70-A-03, PO-S70-A-04) The flow-level `stop / non-stop`
   * observation (contracts §2.3 C1): default `non-stop`, `stop` only for the
   * two existing judgements (recovery blocker / HUMAN_REQUIRED pause covering
   * all remaining runnable work). Read-only observation, never a route.
   */
  readonly flow_stop?: MesFlowStopSignal;
  /** (Change D / STATIC-35) Ascending accepted-stage support ids on a project-level between-Stage observation. */
  readonly accepted_stage_support_ids?: readonly string[];
  /**
   * (M2-F2 / Change G) Stage-scoped execute L2: the current Stage + cycle's
   * slices/tasks projected through the SAME Current Operational Basis as
   * `projectExecuteDetail`, so the PUBLIC `--detail` surface carries the
   * operational frontier (current Work ref / semantic owner / waiting-for /
   * blocked_by / Result-Finding refs / Git refs / cleanup_pending). Present
   * only on a stage-scoped observation; a between-Stage (project-level)
   * observation never fabricates Stage L2.
   */
  readonly slices?: readonly MesSliceExecuteState[];
  readonly tasks?: readonly MesTaskExecuteState[];
  /**
   * (S63-A-T01 / PO-S63-A-03, PO-S63-A-04) L2 `stage_finding_refs`: the exact
   * `fact_id` set of the CURRENT Stage's current-operational STAGE-ONLY
   * Findings under the accepted generation (already-disposed ones INCLUDED),
   * ascending and de-duplicated.
   *
   * It is a projection-only field: absent on a non-stage-scoped observation and
   * absent when the set is empty (never an empty array), and it adds NO durable
   * fact kind / durable field. The Evidence-side carriers of a legally
   * published non-PASS Review unit are handed in as
   * `MesStatusProjectionOptions.stageFindingViews` and folded by identity; a
   * sparse Evidence Finding view never gains an operational field it does not
   * own.
   */
  readonly stage_finding_refs?: readonly string[];
  /**
   * (Reviewer Finding 3 / A4 §4.2) Cycle-level OPEN HUMAN_REQUIRED
   * conditions (same projection `projectExecuteDetail` emits) carried on
   * EVERY public detail observation — stage-scoped AND between-stage — so
   * `proofloop status --detail` can always tell the Brain WHICH Finding /
   * origin work / Stage-Slice locality is waiting for a human decision,
   * even when the open condition belongs to a prior Stage.
   */
  readonly open_human_required?: readonly MesOpenHumanRequired[];
  /**
   * (S82-A-T01 / PO-S82-A-02..A-06) The C3 Planning-window value of THIS
   * observation: `plan_candidate` / `verified` / `accepted` — a projection-only
   * field (never durable, never a fact kind, never a pointer).
   *
   * Present exactly while the Planning window of the observed Stage is OPEN:
   * from the Stage's first observable anchor to the first execute-scope fact or
   * accepted-stage support of that Stage (either one closes it, after which the
   * existing phase predicate takes over and this field is absent). `map_pending`
   * is NEGATIVE semantics — it is never a value here.
   */
  readonly planning?: MesPlanningWindowValue;

  /**
   * (S98-A-T01 / PO-S98-A-01, PO-S98-A-02) The SAME pre-cycle cause annotation
   * as `MesCycleFilteredStatus.planning_cause`, so the `--detail` observation
   * cannot drift from the sparse / JSON forms. Absent outside the pre-cycle
   * shape; never a durable field.
   */
  readonly planning_cause?: MesPlanningWindowCause;
}

/**
 * (S70-A-T01 / PO-S70-A-01, PO-S70-A-05; E2E-81 ①) The PUBLIC observation
 * class of one status read. Four legal classes, `--json` and the detail
 * projection both carry the class verbatim so the Brain can tell them apart
 * mechanically instead of parsing human text.
 *
 * `MesCycleFilteredStatus.observation` keeps its existing three-value closed
 * shape (the currentness oracle forbids adding a value to it); the FOURTH
 * class `idle` is exactly the legal idle shape (`cycle_id === null`) and this
 * public projection is the only place it is named.
 */
export type MesStatusObservationClass = 'stage-scoped' | 'between-stage' | 'cycle-closed' | 'idle';

/** The PUBLIC observation class of one already-computed cycle-filtered observation. */
export function observationClassOf(current: MesCycleFilteredStatus): MesStatusObservationClass {
  if (current.cycle_id === null) {
    // (S82-A-T01 / PO-S82-A-02) The pre-cycle `plan_candidate` observation is
    // NOT idle: it carries a Stage attribution (`scope`) resolved from the
    // candidate boundary commit's exact plan path while the cycle is still
    // unmaterialized. Idle is exactly the shape with no Stage attribution.
    return current.scope === undefined ? 'idle' : 'stage-scoped';
  }
  return current.observation ?? 'stage-scoped';
}

/**
 * (S70-A-T01 / PO-S70-A-03, PO-S70-A-04, PO-S70-A-05; E2E-82 / contracts §2.3
 * C1) The flow-level `stop / non-stop` observation. Default `non-stop`.
 *
 * Exactly TWO existing judgements may produce `stop` — no third rule is added,
 * no route / next action is emitted and the Project Stage Map is never read:
 *
 *   ① the `MES_RECOVERY_REQUIRED` global blocker, whose read-side shape is the
 *      SAME durable relation as the §3.1 cue (`declared \ completed` over the
 *      incident-bearing facts; see `status-cue.ts`). In the CURRENT closed
 *      schema every incident-bearing fact completes the epoch it names, so the
 *      difference is empty by construction — the stop leg is unreachable today
 *      (design fact, not a missing wire) and a historical `recovery_baseline` /
 *      forensic marker never fakes it.
 *   ② the existing `HUMAN_REQUIRED` operational pause covering ALL remaining
 *      runnable work: every still-runnable Slice of the observed Stage is
 *      paused by an open condition (a stage-locality condition pauses the whole
 *      Stage) and at least one runnable Slice remains. Any unrelated runnable
 *      work keeps the flow `non-stop`; a legal idle observation is `non-stop`.
 *
 * A typed refusal is NOT `stop`: evidence insufficiency is a separate axis and
 * the refusal envelope carries no stop signal at all.
 */
export type MesFlowStopSignal = 'stop' | 'non-stop';

/** The closed Slice states that are NOT remaining runnable work. */
const FLOW_TERMINAL_SLICE_STATES: ReadonlySet<string> = new Set(['INTEGRATED', 'CLEANED', 'BLOCKED_BY']);

/** The Stage a Slice id belongs to, from the owner Slice identity (`MES_SLICE_ID_RE`). */
function stageIdOfSliceId(sliceId: string): string | undefined {
  if (!MES_SLICE_ID_RE.test(sliceId)) return undefined;
  return sliceId.slice(0, sliceId.indexOf('-'));
}

/**
 * (S96-D-T01 / PO-S96-D-02; contracts §2.3 「本轮每一个未完成 Stage 都必须等待」)
 * ONE row of the cycle's Project Stage Map as the flow judgement consumes it: the
 * Stage id and the row's `depends_on` cell VERBATIM — the Map owner's own
 * declaration (`.agents/contracts/brain/automation/planning-owner.md#/entities/
 * project-stage-map-contract`). This module READS the declared cell; it keeps no
 * Stage list of its own.
 */
export interface MesStageMapRow {
  readonly stage_id: string;
  /** The Map row's `depends_on` cell text, unchanged (`无` = no prerequisite). */
  readonly depends_on: string;
  /**
   * (S96-C / PO-S96-D-02 read-side closure) The ROTATION owner's own proof that
   * this Map Stage has LEFT the active working set: at the observed basis its plan
   * path is no longer tracked under `delivery/stages/` and IS tracked under
   * `delivery/archive/`. `wol stage-rotation` only archives a Stage whose Review
   * PASS acceptance already holds, and its MES half then retires that Stage's
   * whole Execute working set — including the durable accepted-stage support. A
   * rotated row is therefore CLOSED work: re-demanding the retired support would
   * keep an accepted Stage in the remaining set forever. The read side supplies
   * this fact; `status` itself never reads a file or the archive body.
   */
  readonly rotated?: boolean;
}

/**
 * (S96-D-T01 / PO-S96-D-02) The caller's Map INPUT of one observation: the rows
 * it read at this basis — or the reason it could not read them as a Map.
 *
 * `unreadable` is NOT the same as absent: absent proves "no Map at this basis"
 * (nothing is tracked), while `unreadable` proves a Map exists but its Stage set /
 * `depends_on` cells cannot be read. The flow judgement then answers `non-stop`:
 * an unreadable Map cannot prove coverage, and contracts §2.3 allows `stop` only
 * once the impact on the whole cycle is PROVEN (查询失败本身只给 typed 原因). It
 * never falls back to the narrower fact set and calls that a `stop`.
 */
export type MesStageMapInput =
  | { readonly rows: readonly MesStageMapRow[] }
  | { readonly unreadable: string };

/** The Map's declared "no prerequisite" cell (`project-stage-map.md` row `S94`). */
const STAGE_MAP_NO_PREREQUISITE = '无';

/**
 * The declared prerequisites of ONE Map row, from its `depends_on` cell.
 *
 * The cell is a Stage-id list (separators: `、` / `,` / whitespace) or the Map's
 * own `无`. Anything else is NOT provable: the judgement fails closed typed
 * (`MesStatusError` = the status family's invalid input) instead of silently
 * reading the cell as "no prerequisite" — a mis-read cell would turn "another
 * Stage can still move" into a fabricated `stop`.
 */
function declaredPrerequisitesOf(row: MesStageMapRow): readonly string[] {
  const cell = row.depends_on.trim();
  if (cell === STAGE_MAP_NO_PREREQUISITE) return [];
  const tokens = cell.split(/[、,，\s]+/u).filter((token) => token.length > 0);
  if (tokens.length === 0) {
    statusFail(`stage map row ${row.stage_id}: depends_on cell ${JSON.stringify(row.depends_on)} names no Stage id`);
  }
  for (const token of tokens) {
    if (!CANONICAL_STAGE_ID_RE.test(token)) {
      statusFail(
        `stage map row ${row.stage_id}: depends_on cell ${JSON.stringify(row.depends_on)} is not a Stage-id list (${JSON.stringify(token)})`,
      );
    }
  }
  return tokens;
}

/** The remaining Stages of ONE cycle, with the owner declarations the judgement reads. */
interface RemainingStageSet {
  /** Every remaining Stage: the facts' in-flight set UNION the Map's not-yet-accepted rows. */
  readonly stages: readonly string[];
  /**
   * The Stage ids CLOSED for the judgement: every Stage a durable accepted-stage
   * support closes, plus every Map Stage the rotation owner proves closed
   * (`rotated`) while the durable facts do not still name it in-flight.
   */
  readonly accepted: ReadonlySet<string>;
  /** The Stage ids the durable facts themselves name as not accepted. */
  readonly inFlightFromFacts: ReadonlySet<string>;
  /** A Map row's declared prerequisites; `undefined` when the Map does not name that Stage. */
  readonly prerequisitesOf: (stageId: string) => readonly string[] | undefined;
}

/**
 * The remaining Stages of the observed cycle, from the EXISTING currentness owner
 * (`inFlightStagesOf` over the same non-authorizing groups `classifyInvalidHistory`
 * produces) UNION the caller's Map rows that no durable accepted-stage support
 * closes.
 *
 * The Map is a pure projection INPUT (`MesStatusProjectionOptions.stageMap`):
 * `status` never reads a file. Absent means the caller proved no Map at this
 * basis, so the judgement keeps the durable fact set's own remaining-Stage set —
 * it never widens to a Stage no owner declares.
 */
/** The Map rows of one observation (an absent or unreadable Map contributes none). */
function stageMapRowsOf(opts: MesStatusProjectionOptions): readonly MesStageMapRow[] {
  const input = opts.stageMap;
  if (input === undefined || 'unreadable' in input) return [];
  return input.rows;
}

function remainingStagesOf(
  typed: readonly MesFactEnvelope[],
  cycle: string,
  opts: MesStatusProjectionOptions,
): RemainingStageSet {
  const oracle = classifyInvalidHistory(typed);
  const { acceptedStages, inFlight } = inFlightStagesOf(typed, cycle, [
    oracle.invalidFactIds,
    oracle.unverifiableFactIds,
  ]);
  const prerequisites = new Map<string, readonly string[]>();
  const rows = stageMapRowsOf(opts);
  for (const row of rows) {
    if (!CANONICAL_STAGE_ID_RE.test(row.stage_id)) {
      statusFail(`stage map row ${JSON.stringify(row.stage_id)} is not a canonical Stage id`);
    }
    if (prerequisites.has(row.stage_id)) {
      statusFail(`stage map declares Stage ${row.stage_id} more than once`);
    }
    prerequisites.set(row.stage_id, declaredPrerequisitesOf(row));
  }
  // (S96-C / PO-S96-D-02 read-side closure) A Map row the ROTATION owner proves
  // CLOSED (`rotated`) is accepted work, not remaining work: `wol stage-rotation`
  // retires that Stage's whole Execute working set in MES — the durable
  // accepted-stage support included — so after rotation the support is no longer
  // readable and re-demanding it would keep the accepted Stage in the remaining
  // set forever (the positive `stop` leg would be unreachable). The durable facts
  // still own the frontier: a Stage the facts themselves name not-accepted is
  // never closed by the Map. Closing a rotated Stage in `accepted` (not merely
  // dropping its row) also keeps the dependency propagation sound — a dependent
  // row's rotated prerequisite IS satisfied.
  const closedByRotation = new Set(
    rows.filter((row) => row.rotated === true && !inFlight.includes(row.stage_id)).map((row) => row.stage_id),
  );
  const accepted = new Set<string>([...acceptedStages, ...closedByRotation]);
  const mapRemaining = [...prerequisites.keys()].filter((stage) => !accepted.has(stage));
  return {
    stages: [...new Set([...inFlight, ...mapRemaining])].sort(),
    accepted,
    inFlightFromFacts: new Set(inFlight),
    prerequisitesOf: (stageId) => prerequisites.get(stageId),
  };
}

/**
 * ONE Stage's `HUMAN_REQUIRED` pause coverage (contracts §2.3 「每一个未完成
 * Stage 都必须等待」). The Stage is PROVEN waiting when at least one of the
 * declared relations holds:
 *
 *   ① a stage-locality (no Slice) open condition pauses the whole Stage;
 *   ② every one of its runnable Slices carries the derived pause marker;
 *   ③ it declares NO runnable Slice and every prerequisite the Map declares for
 *      it is not yet accepted (the declared dependency propagation — it cannot
 *      start before them);
 *   ④ it declares no runnable Slice and its own frontier is dependency-blocked
 *      (the existing `BLOCKED_BY` Slice state of the same L2 projection).
 *
 * Anything else keeps the cycle moving: a remaining Stage that could start now
 * (no pause of its own, no unaccepted prerequisite) is never "waiting".
 */
function stageWaitsForHuman(
  conditions: readonly HumanRequiredOpenCondition[],
  projected: readonly MesSliceExecuteState[],
  stageId: string,
  remaining: RemainingStageSet,
): boolean {
  const stageConditions = conditions.filter((condition) => condition.finding.scope?.stage_id === stageId);
  if (stageConditions.some((condition) => typeof condition.finding.scope?.slice_id !== 'string')) return true;
  const runnable = projected.filter(
    (slice) => stageIdOfSliceId(slice.slice_id) === stageId && !FLOW_TERMINAL_SLICE_STATES.has(slice.state),
  );
  if (runnable.length > 0) {
    if (stageConditions.length === 0) return false; // the pause is elsewhere: this Stage still moves
    return runnable.every((slice) => (slice.human_required_disposition_refs?.length ?? 0) > 0);
  }
  const prerequisites = remaining.prerequisitesOf(stageId);
  if (prerequisites !== undefined) {
    // ③ A Map Stage with no runnable work: waiting only while a declared
    // prerequisite is still open. A Stage whose prerequisites are all accepted
    // could start right now — the cycle is NOT waiting on the human.
    return prerequisites.some((prerequisite) => !remaining.accepted.has(prerequisite) && prerequisite !== stageId);
  }
  // ④ A fact-named Stage with nothing runnable: only its own dependency-blocked
  // frontier is a declared reason to wait (nothing else is proven).
  return projected.some((slice) => stageIdOfSliceId(slice.slice_id) === stageId && slice.state === 'BLOCKED_BY');
}

/**
 * ONE Stage's own current-operational Slice frontier: the SAME
 * `projectExecuteDetail` the stage-scoped detail face reads, over the SAME
 * stage+cycle carrier set. It exists so the CYCLE-level flow judgement never
 * depends on one Stage being "the" current one — the pause predicate keeps
 * consuming exactly the L2 markers the public `--detail` face publishes (no
 * second state / classifier / read).
 */
function stageSliceFrontier(
  typed: readonly MesFactEnvelope[],
  cycleId: string,
  stageId: string,
  opts: MesStatusProjectionOptions,
): readonly MesSliceExecuteState[] {
  const stageCycleFacts = typed.filter(
    (fact) =>
      fact.scope?.stage_id === stageId &&
      cycleOf(fact) === cycleId &&
      fact.fact_kind !== 'project_ready',
  );
  return projectExecuteDetail(stageCycleFacts, opts.narrowCarry).slices;
}

/**
 * The `HUMAN_REQUIRED` pause coverage judgement (existing pause predicate, no
 * new rule): the open conditions are the project-scoped
 * `resolveHumanRequiredConditions`, the pause is the derived L2 marker
 * `human_required_disposition_refs` (Slice-scoped) plus a stage-locality
 * condition (`finding.scope.slice_id` absent) for the whole Stage.
 *
 * The judgement covers EVERY remaining Stage of the cycle — the durable facts'
 * own in-flight set plus the Map's not-yet-accepted Stage rows handed in as a
 * pure projection input. `stop` therefore requires an open condition AND at
 * least one in-flight Stage (a legal idle / between-Stage / closed-cycle
 * observation has no stage-scoped runnable work) AND at least one remaining
 * Stage AND every remaining Stage PROVEN to wait (see `stageWaitsForHuman`): an
 * open pause on one Stage never stops the whole cycle while another remaining
 * Stage could still move (E2E-101).
 *
 * Returns the remaining Stage IDs the pause is PROVEN to cover, or `undefined`
 * when the coverage does not hold. The decision depends on the CYCLE only, so it
 * is the same judgement whether the caller observes one in-flight Stage or
 * several (`ordinary parallelism`, ADR-090).
 */
function humanRequiredPauseCoveredStageIds(
  typed: readonly MesFactEnvelope[],
  cycleId: string,
  opts: MesStatusProjectionOptions,
): readonly string[] | undefined {
  const conditions = resolveHumanRequiredConditions(typed);
  if (conditions.length === 0) return undefined; // no open HUMAN_REQUIRED condition at all
  // A Map that EXISTS but cannot be read never proves the whole cycle is waiting:
  // the judgement answers non-stop instead of narrowing to the fact set (a
  // narrowed set would turn an unprovable coverage into a fabricated `stop`).
  if (opts.stageMap !== undefined && 'unreadable' in opts.stageMap) return undefined;
  // Only a cycle with an in-flight Stage has a stage-scoped runnable frontier:
  // idle / between-Stage / closed-cycle observations are never a `stop`.
  const oracle = classifyInvalidHistory(typed);
  const { inFlight } = inFlightStagesOf(typed, cycleId, [oracle.invalidFactIds, oracle.unverifiableFactIds]);
  if (inFlight.length === 0) return undefined;
  const remaining = remainingStagesOf(typed, cycleId, opts);
  if (remaining.stages.length === 0) return undefined;
  const covered = remaining.stages.every((stageId) =>
    stageWaitsForHuman(conditions, stageSliceFrontier(typed, cycleId, stageId, opts), stageId, remaining),
  );
  return covered ? remaining.stages : undefined;
}

/**
 * (S96-D-T01 / PO-S96-D-02; contracts §1.9 `next_step.blockers`) ONE typed
 * reason a `stop` signal rests on: the judgement's own code, a readable reason
 * and the Stage ids that judgement is PROVEN to affect.
 *
 * This is the SAME two-judgement owner `projectFlowStopSignal` consumes —
 * `unresolvedRecoveryIncidentRefs` and the `HUMAN_REQUIRED` pause coverage over
 * the SAME durable input. It adds no third rule, reads no Map body, routes
 * nothing, and a blocker can only exist while its judgement holds, so
 * `blockers` can never disagree with `flow_stop`.
 */
export interface MesFlowStopBlocker {
  readonly code: string;
  readonly reason: string;
  readonly stage_ids: readonly string[];
}

/** The Stage ids one declared-but-unclosed recovery incident is proven to affect. */
function incidentStageIds(facts: readonly MesFactEnvelope[], incident: string): readonly string[] {
  const stages = new Set<string>();
  for (const fact of facts) {
    if (fact.forensic_ref !== incident || fact.fact_kind === 'recovery_baseline') continue;
    const stage = fact.scope?.stage_id;
    if (typeof stage === 'string' && stage.length > 0) stages.add(stage);
  }
  return [...stages].sort();
}

/**
 * THE ONE flow judgement over already-validated facts: the two EXISTING
 * judgements, nothing else. `cycleId` is the stage-scoped cycle of the
 * observation (or the cycle of a legal parallel frontier); `undefined` means the
 * observation is idle / project-level, where only the cycle-independent recovery
 * incident judgement still applies.
 */
function flowStopBlockersOf(
  typed: readonly MesFactEnvelope[],
  cycleId: string | undefined,
  opts: MesStatusProjectionOptions,
): readonly MesFlowStopBlocker[] {
  const blockers: MesFlowStopBlocker[] = [];
  const incidents = unresolvedRecoveryIncidentRefs(typed);
  if (incidents.length > 0) {
    blockers.push({
      code: 'MES_RECOVERY_REQUIRED',
      reason: `unresolved MES recovery incident declared and not re-baselined: ${incidents.join(', ')}`,
      stage_ids: [...new Set(incidents.flatMap((incident) => incidentStageIds(typed, incident)))].sort(),
    });
  }
  if (cycleId === undefined) return blockers;
  const covered = humanRequiredPauseCoveredStageIds(typed, cycleId, opts);
  if (covered === undefined) return blockers;
  // The blocker names the SAME judged set: every remaining Stage the pause is
  // PROVEN to cover, with the open conditions of those Stages.
  const conditions = resolveHumanRequiredConditions(typed).filter((condition) => {
    const stage = condition.finding.scope?.stage_id;
    return typeof stage === 'string' && covered.includes(stage);
  });
  blockers.push({
    code: 'HUMAN_REQUIRED',
    reason: `open HUMAN_REQUIRED condition(s) cover every remaining runnable Slice of the remaining Stage(s) ${covered.join(
      ', ',
    )}: ${conditions.map((condition) => condition.finding.fact_id).join(', ')}`,
    stage_ids: [...covered],
  });
  return blockers;
}

/** The cycle a stage-scoped observation belongs to; `undefined` for idle / project-level. */
function stageScopedCycleId(current: MesCycleFilteredStatus): string | undefined {
  if (current.cycle_id === null || current.observation !== undefined) return undefined;
  return String(current.cycle_id);
}

/** The flow signal over already-validated facts and an already-computed observation. */
function flowStopSignalFor(
  typed: readonly MesFactEnvelope[],
  current: MesCycleFilteredStatus,
  opts: MesStatusProjectionOptions,
): MesFlowStopSignal {
  return flowStopBlockersOf(typed, stageScopedCycleId(current), opts).length > 0 ? 'stop' : 'non-stop';
}

/**
 * The typed blockers of one durable fact set: exactly the reasons
 * `projectFlowStopSignal` answers `stop` for, each with its affected Stage ids.
 * An empty array is the `non-stop` shape (never a fabricated `stop`).
 *
 * A cycle with ≥2 in-flight Stages is LEGAL parallel work (ADR-090): the
 * stage-scoped tuple has no single Stage, while the CYCLE-level judgement does.
 * That ONE frontier marker is the only failure this read falls back on; every
 * other undecidable relation keeps its typed refusal, so no `flow_stop` value is
 * ever claimed on an undecidable read.
 */
function flowStopBlockersForFacts(
  facts: unknown,
  operation: string,
  opts: MesStatusProjectionOptions,
): readonly MesFlowStopBlocker[] {
  const { typed } = expectValidatedFacts(facts, operation, opts);
  let cycleId: string | undefined;
  try {
    cycleId = stageScopedCycleId(projectCycleFilteredStatus(typed, opts));
  } catch (error) {
    if (!(error instanceof MesStatusError) || error.parallelFrontier === undefined) throw error;
    cycleId = error.parallelFrontier.cycleId;
  }
  return flowStopBlockersOf(typed, cycleId, opts);
}

/**
 * The flow-level `stop / non-stop` observation of one durable fact set
 * (read-only; same input class as every other status projection).
 */
export function projectFlowStopSignal(
  facts: unknown,
  opts: MesStatusProjectionOptions = {},
): MesFlowStopSignal {
  return flowStopBlockersForFacts(facts, 'flow stop signal', opts).length > 0 ? 'stop' : 'non-stop';
}

export function projectFlowStopBlockers(
  facts: unknown,
  opts: MesStatusProjectionOptions = {},
): readonly MesFlowStopBlocker[] {
  return flowStopBlockersForFacts(facts, 'flow stop blockers', opts);
}
/** Validate the Brain-supplied status tuple shape (fail closed). */
function expectStatusTuple(value: unknown): MesStatusTuple {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    statusFail('status must be an object with scope/phase/counters');
  }
  const status = value as Record<string, unknown>;
  for (const key of Object.keys(status)) {
    if (!(TUPLE_KNOWN_FIELDS as readonly string[]).includes(key)) {
      statusFail(`status has unknown field "${key}"`);
    }
  }
  if (typeof status.scope !== 'string' || !CANONICAL_STAGE_ID_RE.test(status.scope)) {
    statusFail(`status.scope must match /^S\\d+$/, got ${JSON.stringify(status.scope)}`);
  }
  expectSafeText(status.phase, 'status.phase');
  // PO-S02-B-04: per-Stage phase is a CLOSED set (.agents/contracts/brain/automation/execution.md#/entities/stage-readiness); the
  // projection only validates the Brain-supplied tuple, never derives or
  // migrates a phase (HP-001 / STATIC-05).
  if (
    typeof status.phase !== 'string' ||
    !(MES_STATUS_PHASES as readonly string[]).includes(status.phase)
  ) {
    statusFail(`status.phase must be one of the closed per-stage phase set: ${MES_STATUS_PHASES.join(' / ')} (got ${JSON.stringify(status.phase)})`);
  }
  // (Phase 2D legacy tolerance) A present legacy `required_skill` is accepted
  // as input but never projected; it must still be a safe text string.
  if (status.required_skill !== undefined) {
    expectSafeText(status.required_skill, 'status.required_skill');
  }
  if (status.counters !== undefined) {
    if (typeof status.counters !== 'object' || status.counters === null || Array.isArray(status.counters)) {
      statusFail('status.counters must be an object');
    }
    for (const [key, val] of Object.entries(status.counters as Record<string, unknown>)) {
      if (!(MES_ANOMALY_COUNTERS as readonly string[]).includes(key)) {
        statusFail(`unknown status counter "${key}"`);
      }
      if (!isNonNegativeInt(val)) {
        statusFail(`status counter ${key} must be a non-negative integer`);
      }
    }
  }
  return status as unknown as MesStatusTuple;
}

/** Validate a Git basis object shape (fail closed on unknown fields). */
function expectGitBasis(value: unknown): MesGitBasis {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    statusFail('git_basis must be an object with head/branch/worktree');
  }
  const basis = value as Record<string, unknown>;
  for (const key of Object.keys(basis)) {
    if (!(GIT_BASIS_KNOWN_FIELDS as readonly string[]).includes(key)) {
      statusFail(`git_basis has unknown field "${key}"`);
    }
  }
  for (const key of ['head', 'branch', 'worktree'] as const) {
    expectSafeText(basis[key], `git_basis.${key}`);
  }
  return { head: basis.head as string, branch: basis.branch as string, worktree: basis.worktree as string };
}

/**
 * Build the sparse counter view: only non-zero counters, in canonical
 * MES_ANOMALY_COUNTERS order; the field is omitted when nothing is non-zero.
 */
function sparseCounters(tuple: MesStatusTuple): Readonly<Partial<Record<MesAnomalyCounterKey, number>>> | undefined {
  if (tuple.counters === undefined) return undefined;
  const out: Partial<Record<MesAnomalyCounterKey, number>> = {};
  let any = false;
  for (const key of MES_ANOMALY_COUNTERS) {
    const value = tuple.counters[key];
    if (value !== undefined && value > 0) {
      out[key] = value;
      any = true;
    }
  }
  return any ? out : undefined;
}

/**
 * Pure primary (L1) projection of a validated status tuple.
 *
 * @param input a status tuple (as persisted by the bootstrap seed); unknown
 * fields fail closed.
 * @returns the sparse status view; never mutates `input`.
 * @throws {MesStatusError} on any fail-closed input.
 */
export function projectSparseStatus(input: unknown): MesSparseStatus {
  const tuple = expectStatusTuple(input);
  const counters = sparseCounters(tuple);
  return {
    scope: tuple.scope,
    phase: tuple.phase,
    ...(counters !== undefined ? { counters } : {}),
  };
}

/**
 * Pure bounded detail (L2) projection of the durable seed record.
 *
 * The detail view is the primary projection plus ONLY the allowed L2 fields
 * the durable facts carry (accepted Plan ref / Plan digest / planning
 * binding). It never mutates the input, is deterministic, and fails closed on
 * any unknown / routing field (`next_action`, `route`, `reasoning`, ...).
 *
 * @param input the validated seed record (as produced by
 * `readMesSeedRecord` / `seedMesBootstrap`).
 * @returns the bounded detail view.
 * @throws {MesStatusError} on any fail-closed input.
 */
export function projectDetailStatus(input: unknown): MesDetailStatus {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    statusFail('detail input must be the seed record object');
  }
  const record = input as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(SEED_RECORD_KNOWN_FIELDS as readonly string[]).includes(key)) {
      statusFail(`detail input has unknown field "${key}"`);
    }
  }
  const tuple = expectStatusTuple(record.status);
  const base = projectSparseStatus(tuple);
  // (S77-B-T01 / PO-S77-B-02) The Git basis is no longer projected, but a
  // legal input carrying it is validated exactly as before — the retired
  // projection weakens no input gate.
  if (record.git_basis !== undefined) {
    expectGitBasis(record.git_basis);
  }
  if (record.accepted_plan_ref !== undefined) {
    expectSafeText(record.accepted_plan_ref, 'accepted_plan_ref');
  }
  if (record.plan_digest !== undefined) {
    expectSafeText(record.plan_digest, 'plan_digest');
  }
  if (record.candidate_plan_ref !== undefined) {
    expectSafeText(record.candidate_plan_ref, 'candidate_plan_ref');
  }
  if (record.planning_verification_result_ref !== undefined) {
    expectSafeText(record.planning_verification_result_ref, 'planning_verification_result_ref');
  }
  return {
    ...base,
    ...(record.accepted_plan_ref !== undefined ? { accepted_plan_ref: record.accepted_plan_ref as string } : {}),
    ...(record.plan_digest !== undefined ? { plan_digest: record.plan_digest as string } : {}),
    ...(record.candidate_plan_ref !== undefined ? { candidate_plan_ref: record.candidate_plan_ref as string } : {}),
    ...(record.planning_verification_result_ref !== undefined
      ? { planning_verification_result_ref: record.planning_verification_result_ref as string }
      : {}),
  };
}

/**
 * Deterministic human-readable rendering of the primary projection
 * (mes.md normal example: `S01 / EXECUTE`, then one `key=value` line per non-zero counter).
 */
export function formatSparseStatus(projection: MesSparseStatus): string {
  // (S49-B-T02 / PO-S49-B-08) The accepted-stage support id list is INTERNAL
  // judgement basis, never public text: a project-level observation renders the
  // L1 counters only (the count / predecessor hint are rendered by the CLI's
  // default-layer line, which is a presentation fact, not this enumeration).
  const lines: string[] = [];
  if (projection.scope !== undefined && projection.phase !== undefined) {
    lines.push(`${projection.scope} / ${projection.phase}`);
  }
  if (projection.counters !== undefined) {
    for (const key of MES_ANOMALY_COUNTERS) {
      const value = projection.counters[key];
      if (value !== undefined && value > 0) {
        lines.push(`${key}=${value}`);
      }
    }
  }
  return lines.join('\n');
}

/**
 * Deterministic human-readable rendering of the bounded detail projection:
 * the primary lines plus one line per allowed detail field the durable facts
 * actually carry (accepted_plan_ref, plan_digest, planning binding). No route /
 * next-action / reasoning text is ever rendered, and (S77-B-T01 /
 * PO-S77-B-01) the retired git_head / git_branch / git_worktree lines are never
 * rendered either.
 */
export function formatDetailStatus(projection: MesDetailStatus): string {
  const lines = formatSparseStatus(projection).split('\n');
  if (projection.accepted_plan_ref !== undefined) {
    lines.push(`accepted_plan_ref=${projection.accepted_plan_ref}`);
  }
  if (projection.plan_digest !== undefined) {
    lines.push(`plan_digest=${projection.plan_digest}`);
  }
  if (projection.candidate_plan_ref !== undefined) {
    lines.push(`candidate_plan_ref=${projection.candidate_plan_ref}`);
  }
  // (S82-A-T01 / PO-S82-A-06) The C3 Planning-window value as the SAME token
  // the JSON forms carry (never a translated verdict, never `map_pending`).
  if (projection.planning !== undefined) {
    lines.push(`planning=${projection.planning}`);
  }
  for (const line of formatPlanningWindowCause(projection.planning_cause)) lines.push(line);
  if (projection.planning_verification_result_ref !== undefined) {
    lines.push(`planning_verification_result_ref=${projection.planning_verification_result_ref}`);
  }
  if (projection.project_terminal !== undefined) {
    lines.push(`project_terminal=${projection.project_terminal.state}`);
  }
  // (M2-R2 / Finding 4) Operational L2 parity: when the detail carries the
  // execute L2 (slices/tasks — stage-scoped current-cycle projection), the
  // HUMAN form renders the SAME read-only projection deterministically:
  // one `slice=` line per slice (ascending slice_id) and one `task=` line
  // per task (ascending fact_id), each carrying only the fields the durable
  // facts provide. Between-Stage (project-level) detail has no slices/tasks
  // and renders none. No route / next-action / reasoning text.
  for (const slice of projection.slices ?? []) {
    const bits = [`slice=${slice.slice_id}:${slice.state}`];
    if (slice.current_work_ref !== undefined) bits.push(`work=${slice.current_work_ref}`);
    if (slice.semantic_owner !== undefined) bits.push(`owner=${slice.semantic_owner}`);
    if (slice.waiting_for !== undefined) bits.push(`wait=${slice.waiting_for}`);
    if (slice.blocked_by !== undefined) bits.push(`blocked_by=${slice.blocked_by}`);
    if (slice.cleanup_pending === true) bits.push('cleanup_pending');
    if (slice.candidate_ref !== undefined) bits.push(`candidate_ref=${slice.candidate_ref}`);
    if (slice.integration_ref !== undefined) bits.push(`integration_ref=${slice.integration_ref}`);
    // (S98-B-T01) The verified ORIGINAL integration binding generation digest(s).
    if (slice.plan_digest !== undefined) bits.push(`plan_digest=${slice.plan_digest}`);
    else if (slice.plan_digests !== undefined && slice.plan_digests.length > 1) bits.push(`plan_digests=${slice.plan_digests.join(',')}`);
    if (slice.latest_finding_ref !== undefined) bits.push(`finding_ref=${slice.latest_finding_ref}`);
    else if (slice.finding_refs !== undefined) bits.push(`finding_refs=${slice.finding_refs.join(',')}`);
    if (slice.latest_result_ref !== undefined) bits.push(`result_ref=${slice.latest_result_ref}`);
    else if (slice.result_refs !== undefined) bits.push(`result_refs=${slice.result_refs.join(',')}`);
    lines.push(bits.join(' '));
  }
  for (const task of projection.tasks ?? []) {
    const bits = [`task=${task.task_id}:${task.task_status}`];
    if (task.blocked_by !== undefined) bits.push(`blocked_by=${task.blocked_by}`);
    lines.push(bits.join(' '));
  }
  // (Reviewer Finding 3) Human parity for the cycle-level open conditions:
  // one `human_required=` line per OPEN Finding with its qualifying
  // disposition refs (canonical sorted), origin work provenance and Stage/Slice
  // locality — the Brain can recover WHICH condition is waiting from public
  // detail alone.
  for (const cond of projection.open_human_required ?? []) {
    const bits = [`human_required=${cond.finding_ref}`];
    bits.push(`dispositions=${cond.disposition_refs.join(',')}`);
    if (cond.work_id !== undefined) bits.push(`work=${cond.work_id}`);
    if (cond.stage_id !== undefined) bits.push(`stage=${cond.stage_id}`);
    if (cond.slice_id !== undefined) bits.push(`slice=${cond.slice_id}`);
    lines.push(bits.join(' '));
  }
  return lines.join('\n');
}

/**
 * Closed Slice execution states (.agents/contracts/brain/automation/execution.md#/entities/stage-readiness / §2.4, S03-A-T02).
 * The projection derives ONLY the member the durable facts support and
 * never invents a state the facts cannot signal (CLEANUP_PENDING is part of
 * the legal closed set; with the current fact vocabulary it is not emitted,
 * matching E2E-15: a cleanup failure keeps the business state INTEGRATED).
 */
export const MES_SLICE_EXECUTE_STATES = [
  'EXECUTING',
  'SLICE_CANDIDATE_READY',
  'CV_PASSED',
  'READY_TO_INTEGRATE',
  'INTEGRATED',
  // (S98-B-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 7 条)
  // Projection-only value: the Slice's durable integration evidence stands on a
  // strictly older accepted generation whose closed obligation fingerprint is
  // field-for-field unchanged. Never a durable MES state / second state machine.
  'CARRIED',
  'CLEANUP_PENDING',
  'CLEANED',
  'REPLAN',
  'BLOCKED_BY',
] as const;
export type MesSliceExecuteStateValue = (typeof MES_SLICE_EXECUTE_STATES)[number];

/** (M2-2 / Change G) Semantic owner of the current slice frontier — a projection of the durable state (contracts §2.4), never process/pane state. */
export type MesSemanticOwner =
  | 'worker'
  | 'code-verifier'
  | 'integrator'
  | 'planner'
  | 'stage-reviewer'
  | 'brain';

/** Per-task L2 projection (S03-A-T02). */
export interface MesTaskExecuteState {
  readonly task_id: string;
  readonly task_status: MesTaskStatus;
  readonly depends_on_task_ids: readonly string[];
  /** Effective blocker: direct blocked_by_task_id or propagated from a
   * blocked dependency along the real depends_on_task_ids edge. */
  readonly blocked_by?: string;
}

/** Per-slice L2 projection (S03-A-T02). */
export interface MesSliceExecuteState {
  readonly slice_id: string;
  readonly state: MesSliceExecuteStateValue;
  /**
   * (S98-B-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 7 条)
   * The integration facts' OWN `plan_binding.plan_digest` values that prove the
   * `CARRIED` state, in the existing canonical fact_id order (no newest-wins).
   * Present ONLY on `CARRIED`; a projection-only read field, never durable.
   */
  readonly plan_digests?: readonly string[];
  /** Single-digest convenience view when exactly one integration binding proves `CARRIED`. */
  readonly plan_digest?: string;
  /** Current Work attempt fact_id (the slice's authorizing Work lineage tip). */
  readonly current_work_ref?: string;
  /**
   * (bounded repair — S100 execution selection; `tech-spec/contracts.md#1.6`
   * 旧代 lane 输入语义 / ADR-093) The Slice's OWN Work fact_ids that the ONE
   * existing currentness oracle classifies `relation-superseded` (provable
   * succession provenance: a non-current accepted generation or a superseded
   * Work attempt), in the canonical ascending fact_id order.
   *
   * Present ONLY when the Slice carries at least one Work fact and EVERY Work
   * fact it carries is provably superseded — i.e. the lane holds ZERO
   * current-generation authorizing Work and its whole Work history is old
   * generation. A lane whose current-generation Work cannot be uniquely proven
   * (several authorizing Works, or an unprovable / misbound Work) carries NO
   * such token, so its consumer keeps the existing typed gap. Projection-only:
   * never a durable fact / schema field / MES state, and never a Work identity.
   */
  readonly superseded_work_refs?: readonly string[];
  /** Semantic owner of the current slice frontier (projection of the durable state, never process/pane state). */
  readonly semantic_owner?: MesSemanticOwner;
  /** What the semantic owner is waiting on (projection; see contracts §2.4). */
  readonly waiting_for?: string;
  /** Propagated effective blocker of the slice (task id), when blocked. */
  readonly blocked_by?: string;
  /** True while an integration git fact exists without a cleanup git fact (§2.4). */
  readonly cleanup_pending?: boolean;
  /** Single result_ref when the current attempt has exactly one authorizing result. */
  readonly latest_result_ref?: string;
  /** Bounded set of current attempt's authorizing result refs when multiple (no relation-defined winner). */
  readonly result_refs?: readonly string[];
  /** Single finding fact_id when the current attempt has exactly one authorizing finding. */
  readonly latest_finding_ref?: string;
  /** Bounded set of current attempt's authorizing finding ids when multiple (no relation-defined winner). */
  readonly finding_refs?: readonly string[];
  /** candidate_ref of the slice's candidate git fact, when present. */
  readonly candidate_ref?: string;
  /** candidate_ref of the slice's integration git fact, when present. */
  readonly integration_ref?: string;
  /**
   * (A4 §4.2 / Reviewer Finding 3) Qualifying ACCEPTED + USER_DECISION_REQUIRED
   * disposition refs of OPEN HUMAN_REQUIRED conditions bound to this Slice's
   * locality (finding.scope.slice_id === this slice). Appears only with an
   * open condition; the slice's semantic_owner/waiting_for then project
   * brain/human_decision (derived pause — Task status is never rewritten,
   * no fake blocked_by, no accepted Result revocation).
   */
  readonly human_required_disposition_refs?: readonly string[];
}

/**
 * (S98-B-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 7 条)
 * One Slice the read-side narrow-carry derivation proved `carried`, with the
 * integration facts' OWN `plan_binding.plan_digest` values in canonical order.
 * This is a projection INPUT assembled by the one read face
 * (`readStatusClosureInput` -> `readNarrowCarryObservations`); it is never a
 * durable fact / schema field and never a second carry judgement.
 */
export interface MesSliceNarrowCarryProjection {
  readonly slice_id: string;
  readonly plan_digests: readonly string[];
}

/**
 * Bounded execute L2 detail view: slices + tasks projected deterministically
 * from the durable MES facts (S03-A-T02).
 */
/**
 * (A4 §4.2 / Reviewer Finding 3) One OPEN HUMAN_REQUIRED condition projected
 * for public consumption: finding + qualifying disposition refs (canonical
 * sorted — no insertion-order winner, F4), affected-work provenance
 * (finding.work_id — the ORIGIN work, never rebound to a successor) and
 * locality (finding.scope: Stage, optionally Slice). Stage-only Findings
 * appear with slice_id omitted and are NOT forced into any Slice.
 */
export interface MesOpenHumanRequired {
  readonly finding_ref: string;
  readonly disposition_refs: readonly string[];
  readonly work_id?: string;
  readonly stage_id?: string;
  readonly slice_id?: string;
}

export interface MesExecuteDetail {
  readonly slices: readonly MesSliceExecuteState[];
  readonly tasks: readonly MesTaskExecuteState[];
  /**
   * (A4 §4.2 / Reviewer Finding 3) Cycle-scoped OPEN HUMAN_REQUIRED
   * conditions over the facts this projection derives from (cycle-level L1
   * counter counterpart at detail level).
   */
  readonly open_human_required?: readonly MesOpenHumanRequired[];
}

/**
 * Read-only L2 execute projection (S03-A-T02, PO-S03-A-03 / PO-S03-A-04).
 *
 * Derives Slice / Task execution state from DURABLE FACTS ONLY (the
 * S03-A-T01-validated task-fact closed payload fields depends_on_task_ids /
 * blocked_by_task_id / task_status plus the git / finding /
 * finding_disposition execute facts). It is Plan-independent (never parses
 * Plan text), deterministic, read-only, emits NO next action / route /
 * reasoning (HP-001 / STATIC-05 / HP-007), never invents a field the facts
 * do not carry, and fails closed on non-array input or unknown fact kinds.
 *
 * Slice state rule (first match wins):
 *   1. cleanup git fact          → CLEANED
 *   2. integration git fact      → INTEGRATED (+ cleanup_pending)
 *   3. any blocked task          → BLOCKED_BY (+ propagated blocked_by)
 *   4. PLAN_GAP disposition      → REPLAN
 *   5. CV PASS + candidate git   → READY_TO_INTEGRATE
 *   6. CV PASS (no candidate)    → CV_PASSED
 *   7. all current tasks COMPLETE→ SLICE_CANDIDATE_READY
 *   8. otherwise                 → EXECUTING
 *
 * (S26-A-T01) "CV PASS" is the durable CV basis reading
 * (`execute/cv-result.ts#readCvBasis`) over the current-operational Slice-level
 * CV `result`s of that slice: ONE trustworthy round whose `result_ref` has no
 * bound finding. A "PASS finding" is not a producible fact (the CV producer
 * writes a finding only for FINDINGS/BLOCKED). "all current tasks COMPLETE" is
 * the shared converged Task fact per Task id (the append-only history's
 * closed-table maximum), never the history itself.
 *
 * @throws {MesStatusError} on any fail-closed input.
 */
/** Ascending lexicographic fact_id comparator — the canonical deterministic view (permutation-invariant). */
function byFactId(a: MesFactEnvelope, b: MesFactEnvelope): number {
  return a.fact_id < b.fact_id ? -1 : a.fact_id > b.fact_id ? 1 : 0;
}


/**
 * (M2-1B) Shared Current Operational Basis builder — a single source of
 * truth for execute detail, L1 counters and L2 detail. Lifted verbatim from
 * `projectExecuteDetail` (M1) with NO semantic change: oracle currentness +
 * per-slice attempt scoping + unified operational predicate + effective
 * blocked graph all live here so the projections never drift apart.
 */
interface CurrentOperationalBasis {
  readonly oracle: ReturnType<typeof classifyInvalidHistory>;
  readonly nonAuthorizingIds: ReadonlySet<string>;
  readonly isAuthorizing: (fact: MesFactEnvelope) => boolean;
  readonly sliceFacts: ReadonlyMap<string, readonly MesFactEnvelope[]>;
  readonly sliceOrder: readonly string[];
  readonly sliceSupersededWorkIds: ReadonlyMap<string, ReadonlySet<string>>;
  readonly isCurrentAttemptFact: (fact: MesFactEnvelope) => boolean;
  readonly taskById: ReadonlyMap<string, MesFactEnvelope>;
  readonly effectiveBlocked: ReadonlyMap<string, string | undefined>;
  /** (S26-A-T01) ONE converged current Task fact per Task id — the append-only
   * Task history resolved through the shared closed-table ranking. */
  readonly currentTaskFacts: readonly MesFactEnvelope[];
  readonly findingById: ReadonlyMap<string, MesFactEnvelope>;
  readonly isCurrentOperationalFact: (fact: MesFactEnvelope) => boolean;
}
function buildCurrentOperationalBasis(typed: readonly MesFactEnvelope[]): CurrentOperationalBasis {
  const oracle = classifyInvalidHistory(typed);
  const nonAuthorizingIds = new Set<string>([...oracle.invalidFactIds, ...oracle.unverifiableFactIds]);
  const isAuthorizing = (fact: MesFactEnvelope): boolean => !nonAuthorizingIds.has(fact.fact_id);

  // --- per-slice grouping; canonical slicing order (ascending slice_id) so
  // the projected Slices array is permutation-invariant, not input-array-order.
  const sliceFacts = new Map<string, MesFactEnvelope[]>();
  for (const fact of typed) {
    const sliceId = fact.scope?.slice_id;
    if (sliceId === undefined) continue;
    const bucket = sliceFacts.get(sliceId);
    if (bucket === undefined) sliceFacts.set(sliceId, [fact]);
    else bucket.push(fact);
  }
  const sliceOrder: string[] = [...sliceFacts.keys()].sort();

  // --- attempt-scoped execute projection: a slice's CURRENT attempt is
  // the unique tip of its Work lineage. Prior/restarted Work facts are history;
  // facts bound to a SUPERSEDED work_id never drive the current Task set,
  // blocked graph, completion predicate, CV state or Git lifecycle. Facts that
  // carry NO work_id (e.g. unbound legacy finding_disposition / git facts)
  // cannot be attributed to a superseded attempt and are kept. A slice with no
  // Work facts has a single implicit attempt — its whole fact set is current.
  const tipsRes = resolveWorkLineageTips(typed);
  const sliceSupersededWorkIds = new Map<string, Set<string>>();
  for (const sliceId of sliceOrder) {
    const sliceFacts0 = sliceFacts.get(sliceId) ?? [];
    const workFacts = sliceFacts0.filter((f) => f.fact_kind === 'work');
    if (workFacts.length === 0) continue; // legacy implicit attempt
    const allWorkIds = new Set<string>();
    for (const w of workFacts) if (typeof w.work_id === 'string') allWorkIds.add(w.work_id);
    // Current tip(s) are the surviving attempts; every OTHER distinct work_id in
    // this slice is a superseded attempt whose facts must be excluded. (M1-F1b
    // composition) A tip only counts as CURRENT when it is relation-valid (the
    // oracle authorizes it): an old-generation Work is its own lineage tip but
    // is classified relation-invalid, so its tasks must NOT enter the current
    // completion / Task set (generation × Work composition).
    const tips = tipsRes.ok ? tipsRes.tips : [];
    const tipWorkIds = new Set<string>();
    for (const tip of tips) {
      if (tip.scope?.slice_id === sliceId && typeof tip.work_id === 'string' && isAuthorizing(tip)) tipWorkIds.add(tip.work_id);
    }
    // Only a work_id that is REPLACED by a surviving tip in THIS slice is
    // superseded. If no tip resolves (single legacy work, field omitted), the
    // whole slice is a current implicit attempt — nothing is dropped.
    const superseded = new Set<string>();
    if (allWorkIds.size > 0 && tipWorkIds.size > 0) {
      for (const wid of allWorkIds) if (!tipWorkIds.has(wid)) superseded.add(wid);
    }
    sliceSupersededWorkIds.set(sliceId, superseded);
  }
  const isCurrentAttemptFact = (fact: MesFactEnvelope): boolean => {
    const sliceId = fact.scope?.slice_id;
    if (sliceId === undefined) return true;
    const superseded = sliceSupersededWorkIds.get(sliceId);
    // Unbound facts (no work_id) can't be attributed to a superseded attempt.
    if (typeof fact.work_id !== 'string' || superseded === undefined || superseded.size === 0) return true;
    return !superseded.has(fact.work_id);
  };

  // (M1-F1b composition / M2-R2 Blocker 1) Unified current-operational-basis
  // predicate FIRST (the task graph below consumes it): a fact participates
  // in the current Task set / completion / CV / disposition / Git lifecycle
  // only when it belongs to the CURRENT accepted generation (relation-valid),
  // is current under Work-attempt currentness, and — for facts without their
  // own work_id (finding_disposition) — inherits currentness through its
  // durable owner relation disposition.finding_ref → finding.work_id.
  // Old-generation / superseded owner facts therefore keep their dispositions
  // out of the current slice (restart boundary can never leak a stale
  // PLAN_GAP arbitration).
  const findingById = new Map<string, MesFactEnvelope>();
  for (const f of typed) {
    if (f.fact_kind === 'finding' && typeof f.fact_id === 'string') findingById.set(f.fact_id, f);
  }
  const isCurrentOperationalFact = (fact: MesFactEnvelope): boolean => {
    if (!isAuthorizing(fact)) return false;
    if (typeof fact.work_id === 'string') return isCurrentAttemptFact(fact);
    if (fact.fact_kind === 'finding_disposition' && typeof fact.finding_ref === 'string') {
      const owner = findingById.get(fact.finding_ref);
      if (owner !== undefined) return isCurrentOperationalFact(owner);
      // Unresolvable owner: leave the existing fail-closed relation checks to
      // rule on it rather than guessing currentness.
      return true;
    }
    return true;
  };

  // --- per-task effective blocked_by (direct wins; propagation along the
  // real depends_on_task_ids edges in fact order; defensive cycle guard).
  // (M2-R2 Blocker 1) ONLY current OPERATIONAL tasks participate — a task
  // must pass the FULL current-operational predicate (current accepted
  // generation AND current Work attempt), so an old-generation task that
  // reuses a current work_id can never enter the task graph, the blocked
  // graph, the completion predicate or the L2 task list, and restart task_id
  // reuse can never bleed between attempts. Permutation-invariant: the graph
  // is built from the current-operational set, never from input order.
  // (S26-A-T01 / PO-S26-A-02) Task facts are APPEND-ONLY: ONE Task legitimately
  // carries PLANNED → IN_PROGRESS → TASK_RESULT_SUBMITTED → TASK_COMPLETE under
  // different fact ids. The Task graph below therefore consumes the ONE shared
  // converged fact per Task id (`resolveLatestTaskFacts` → the closed status
  // table position, the same ranking both Task family handlers execute), never
  // a bare `Map.set` last-write-wins over that history.
  const currentTaskFacts = resolveLatestTaskFacts(
    typed.filter((fact) => fact.fact_kind === 'task' && isCurrentOperationalFact(fact)),
  );
  const taskById = new Map<string, MesFactEnvelope>();
  for (const fact of currentTaskFacts) {
    if (fact.scope?.task_id !== undefined) taskById.set(fact.scope.task_id, fact);
  }
  const effectiveBlocked = new Map<string, string | undefined>();
  // (S04 blocked fix) A blocker is RESOLVED when the CURRENT Task fact
  // `taskById` converged for it has `task_status === TASK_COMPLETE`. The
  // durable `blocked_by_task_id` edge (and the Plan's own blocked_by
  // declaration) stays an untouched, read-only historical observation — only
  // the projection outcome changes. The check sits where a blocker id is
  // produced, so the direct edge and the `depends_on_task_ids` recursion share
  // the SAME rule (and the L1 counter / work-item exclusion consume it).
  const blockerResolved = (blockerTaskId: string): boolean =>
    taskById.get(blockerTaskId)?.task_status === 'TASK_COMPLETE';
  const computeBlocked = (taskId: string, visiting: Set<string>): string | undefined => {
    if (effectiveBlocked.has(taskId)) return effectiveBlocked.get(taskId);
    if (visiting.has(taskId)) return undefined;
    visiting.add(taskId);
    const fact = taskById.get(taskId);
    let result: string | undefined;
    if (fact !== undefined) {
      if (fact.blocked_by_task_id !== undefined) {
        if (!blockerResolved(fact.blocked_by_task_id)) result = fact.blocked_by_task_id;
      } else {
        for (const dep of fact.depends_on_task_ids ?? []) {
          const depBlocked = computeBlocked(dep, visiting);
          if (depBlocked !== undefined) {
            result = depBlocked;
            break;
          }
        }
      }
    }
    visiting.delete(taskId);
    effectiveBlocked.set(taskId, result);
    return result;
  };
  for (const fact of currentTaskFacts) {
    if (fact.scope?.task_id !== undefined) computeBlocked(fact.scope.task_id, new Set());
  }
  return {
    oracle,
    nonAuthorizingIds,
    isAuthorizing,
    sliceFacts,
    sliceOrder,
    sliceSupersededWorkIds,
    isCurrentAttemptFact,
    taskById,
    effectiveBlocked,
    currentTaskFacts,
    findingById,
    isCurrentOperationalFact,
  };
}

/**
 * (S93-F-T02 / PO-S93-F-02) The ONE current-operational selection, shared by
 * the read projections (execute detail / L1 / L2) and the CV↔Git closure gates:
 * a fact participates only when it belongs to the CURRENT accepted generation
 * (relation-valid / authorizing) and is current under Work-attempt currentness,
 * with Finding-owned dispositions inheriting their owner Finding's currentness.
 *
 * The gates consume THIS function before `readCvBasis` so status, `git_candidate`
 * and `git_integration` answer from the same filtered read set — never a second
 * currentness rule (the selection itself stays owned by
 * `buildCurrentOperationalBasis` above).
 */
export function selectCurrentOperationalFacts(
  typed: readonly MesFactEnvelope[],
): readonly MesFactEnvelope[] {
  const basis = buildCurrentOperationalBasis(typed);
  return typed.filter((fact) => basis.isCurrentOperationalFact(fact));
}


/**
 * (M2-1B / Change F) Derive Stage-scoped L1 anomaly counters from the DURABLE
 * facts via the shared Current Operational Basis — the same single currentness
 * implementation as execute detail / L2, never the seed tuple and never a
 * second classifier. `typed` must be scoped to the observed cycle + Stage.
 *
 * Implemented per contracts §2.3 (Change F) and E2E-30:
 *   `blocked` — Slices in this Stage whose current-attempt Task graph resolves
 *       a dependency blocker (one count per Slice; descendant Tasks on the
 *       dependency chain are NOT double counted). Blocker durably resolving in
 *       the same lineage closes it.
 *   `cleanup` — Slices where an authorizing integration git fact exists but no
 *       cleanup git fact yet (same current attempt); closing cleanup git fact
 *       closes it.
 *   `finding` — actionable FINDINGS/BLOCKED findings of the current attempt
 *       with NO durable Brain disposition edge (finding_ref →
 *       finding_disposition); the durable edge closes it (arbitration-pending
 *       backlog).
 *   `replan` — distinct findings behind CURRENT accepted PLAN_GAP
 *       dispositions; successor accepted generation / currentness closes them
 *       via the shared operational predicate.
 *
 * `repair` / `recovery` are NOT implemented (no closed durable opening +
 * closing predicate; a missing key means "no authorized durable projection",
 * NOT a proven zero). `human_required` is a CYCLE-level counter computed by
 * the caller from the FULL current-cycle facts (Reviewer Finding 2) and
 * merged into every public observation — deliberately NOT derived here, so
 * an unrelated in-flight Stage can never hide an open condition. Zero
 * counters are omitted.
 */
function deriveStageAnomalyCounters(
  typed: readonly MesFactEnvelope[],
  stageId: string,
  currentCycleId: string | undefined,
): Readonly<Partial<Record<MesAnomalyCounterKey, number>>> | undefined {
  const basis = buildCurrentOperationalBasis(typed);
  const counters: Partial<Record<MesAnomalyCounterKey, number>> = {};
  // (M2-F1) Index dispositions by finding_ref, but ONLY the CURRENT
  // operational ones (the shared basis authorizes them): a historical /
  // relation-invalid disposition (old generation, superseded attempt) must
  // NEVER close the current finding backlog — only a current/authorizing
  // Brain arbitration edge does (contracts §2.3 `finding`).
  const dispositionsByFinding = new Map<string, MesFactEnvelope[]>();
  for (const f of typed) {
    if (f.fact_kind === 'finding_disposition' && typeof f.finding_ref === 'string' && basis.isCurrentOperationalFact(f)) {
      const arr = dispositionsByFinding.get(f.finding_ref);
      if (arr === undefined) dispositionsByFinding.set(f.finding_ref, [f]);
      else arr.push(f);
    }
  }
  let blockedSlices = 0;
  let cleanupSlices = 0;
  let pendingFindings = 0;
  const replanFindings = new Set<string>();
  // (R-a) Shared `replan` set semantics: a current-operational ACCEPTED
  // PLAN_GAP disposition whose exact-resolved Finding is uniquely classified
  // PLAN_GAP counts that Finding once. Ambiguity / other route → fail closed.
  const countReplanDisposition = (d: MesFactEnvelope): void => {
    if (d.fact_kind !== 'finding_disposition') return;
    if (!basis.isCurrentOperationalFact(d)) return;
    if (d.accepted_route_code !== 'PLAN_GAP') return;
    if (typeof d.finding_ref !== 'string') return;
    const f = typed.find((x) => x.fact_kind === 'finding' && x.fact_id === d.finding_ref);
    if (f === undefined) return;
    const classification = uniqueFindingClassification(f, typed, typed);
    if (classification !== 'PLAN_GAP') return; // ambiguity / other route → fail closed
    replanFindings.add(d.finding_ref);
  };
  for (const sliceId of basis.sliceOrder) {
    const sliceFacts = (basis.sliceFacts.get(sliceId) ?? []).filter((f) => f.scope?.stage_id === stageId);
    if (sliceFacts.length === 0) continue;
    const current = sliceFacts.filter((f) => basis.isCurrentAttemptFact(f));
    // blocked: any current-attempt Task with an effective blocker counts the Slice once.
    const anyBlockedTask = current.some(
      (f) => f.fact_kind === 'task' && f.scope?.task_id !== undefined && basis.effectiveBlocked.get(f.scope.task_id) !== undefined,
    );
    if (anyBlockedTask) blockedSlices += 1;
    // cleanup: authorizing integration without cleanup in the same current attempt.
    const gitFacts = current.filter((f) => f.fact_kind === 'git');
    const hasIntegration = gitFacts.some((g) => g.git_subkind === 'integration' && basis.isCurrentOperationalFact(g));
    const hasCleanup = gitFacts.some((g) => g.git_subkind === 'cleanup' && basis.isCurrentOperationalFact(g));
    if (hasIntegration && !hasCleanup) cleanupSlices += 1;
    // replan: distinct findings behind current accepted PLAN_GAP dispositions.
    // (A4 / F1 / H8) Consumes the SHARED finding-classification rule via the
    // helper above. Same-route duplicates collapse in the Finding set.
    for (const d of current) countReplanDisposition(d);
  }
  // (F-finding-stage-scope) finding backlog: actionable FINDINGS/BLOCKED
  // findings with no durable disposition edge. Locality is the STAGE, not the
  // Slice: `finding` is arbitration-pending (Brain has not completed the
  // disposition), which is independent of whether the Finding carries a
  // `slice_id`. Slice-level findings remain constrained to the current Work
  // attempt through the shared current-operational predicate; stage-only
  // Review findings are judged at Stage level / current accepted generation.
  // Each Finding counts once (fact_id is unique).
  for (const f of typed) {
    if (f.fact_kind !== 'finding') continue;
    if (f.scope?.stage_id !== stageId) continue;
    if (!basis.isCurrentOperationalFact(f)) continue;
    // (FR-021) An unreadable verdict is NEVER "not actionable": a Finding that
    // carries no closed verifier_verdict must not be silently skipped (that
    // would disguise an unimplemented/unknown count as zero). Fail closed with
    // the SAME typed message the execute detail path uses; only a closed
    // verdict outside FINDINGS/BLOCKED (PASS) legitimately contributes nothing.
    if (
      typeof f.verifier_verdict !== 'string' ||
      !(MES_VERIFIER_VERDICTS as readonly string[]).includes(f.verifier_verdict)
    ) {
      statusFail(`finding fact ${JSON.stringify(f.fact_id)} requires a closed verifier_verdict`);
    }
    if (f.verifier_verdict !== 'FINDINGS' && f.verifier_verdict !== 'BLOCKED') continue;
    const disps = dispositionsByFinding.get(f.fact_id);
    if (disps === undefined || disps.length === 0) pendingFindings += 1;
  }
  // (R-a) Stage-only locality: the owner `replan` predicate carries NO slice
  // qualifier and the contract recognizes stage-only Finding Stage-level
  // locality, so a stage-only (scope.stage_id === stageId, no slice_id)
  // current PLAN_GAP disposition opens replan exactly like the slice-scoped
  // case — same predicate, same set semantics, no guessing from order/time.
  for (const d of typed) {
    if (d.scope?.stage_id !== stageId || d.scope?.slice_id !== undefined) continue;
    countReplanDisposition(d);
  }
  if (blockedSlices > 0) counters.blocked = blockedSlices;
  if (cleanupSlices > 0) counters.cleanup = cleanupSlices;
  if (pendingFindings > 0) counters.finding = pendingFindings;
  if (replanFindings.size > 0) counters.replan = replanFindings.size;
  // (Reviewer Finding 2) `human_required` is NOT stage-scoped: an affected
  // Work may pause while unrelated Stages / Work continue. The L1 counter
  // must be computed CYCLE-level from the full current-cycle facts and
  // merged into every public observation (stage-scoped / STAGE_ACCEPTED /
  // between-stage / PRE_TERMINAL) by the caller — see
  // projectCycleFilteredStatus. It is deliberately absent here.
  return Object.keys(counters).length > 0 ? counters : undefined;
}


/**
 * (A4 §4.2 / Reviewer Finding 3+4) Shared projection of OPEN HUMAN_REQUIRED
 * conditions into the public detail shape: canonical sorted qualifying
 * disposition refs (never one insertion-order winner), origin work_id
 * provenance (never rebound) and Stage/Slice locality (stage-only Findings
 * keep Stage locality, slice_id omitted). Consumed by projectExecuteDetail
 * AND projectCycleFilteredDetail so internal and public surfaces project the
 * SAME shape.
 */
function projectOpenHumanRequired(
  conditions: readonly HumanRequiredOpenCondition[],
): readonly MesOpenHumanRequired[] {
  return conditions.map((c) => ({
    finding_ref: c.finding.fact_id,
    disposition_refs: [...new Set(c.qualifyingDispositionRefs)].sort(),
    ...(typeof c.finding.work_id === 'string' ? { work_id: c.finding.work_id } : {}),
    ...(typeof c.finding.scope?.stage_id === 'string' ? { stage_id: c.finding.scope.stage_id } : {}),
    ...(typeof c.finding.scope?.slice_id === 'string' ? { slice_id: c.finding.scope.slice_id } : {}),
  }));
}

/**
 * (S59-A-T02 / PO-S59-A-02) ONE lane whose current operational Git lifecycle
 * has an authorizing `integration` fact but no authorizing `cleanup` fact — the
 * `cleanup_pending` condition, named at lane granularity instead of slice
 * granularity.
 */
export interface MesPendingCleanupLane {
  readonly stage_id: string;
  readonly slice_id: string;
  readonly work_id?: string;
  /** The authorizing integration fact id(s) that keep this lane pending. */
  readonly integration_refs: readonly string[];
}

/**
 * (S59-A-T02 / PO-S59-A-02 / `tech-spec/contracts.md#/entities/terminal-cleanup-ordering-contract` §2.6.2)
 * The pending-cleanup lanes of the observed facts.
 *
 * This is the SAME `cleanup_pending` rule `projectExecuteDetail` projects
 * (`tech-spec/contracts.md` §2.3 / E2E-30): the SAME current-operational basis
 * (one currentness implementation) and the SAME per-slice authorizing Git
 * selection — a Slice is pending exactly when it carries a current authorizing
 * `integration` git fact and NO current authorizing `cleanup` git fact. It is a
 * projection, never a second judgment: it adds no field, no fact kind and no
 * gate, and it never decides completion.
 *
 * `cycle` (optional) narrows the input to ONE delivery cycle with the SAME
 * cycle-attribution rule the currentness observation uses (`project_ready`
 * carries the cycle at the top level, plan-bound facts inside `plan_binding`).
 * A terminal write passes its own cycle so the result is exactly the lanes of
 * the cycle it is about to close; omitted, the caller's own fact scope is used
 * verbatim.
 *
 * @throws {MesStatusError} on any fail-closed input (same rules as the detail
 *   projection: unknown fact kinds / malformed known payloads).
 */
export function projectPendingCleanupLanes(
  facts: readonly MesFactEnvelope[],
  cycle?: string,
): readonly MesPendingCleanupLane[] {
  if (!Array.isArray(facts)) {
    statusFail('pending cleanup lane input must be an array of validated MES facts');
  }
  const kindSet = new Set<string>(MES_FACT_KINDS as readonly string[]);
  for (const fact of facts) {
    if (typeof fact !== 'object' || fact === null || Array.isArray(fact)) {
      statusFail('pending cleanup lane input facts must be envelope objects');
    }
    const kind = (fact as MesFactEnvelope).fact_kind;
    if (typeof kind !== 'string' || !kindSet.has(kind)) {
      statusFail(`pending cleanup lane input fact has unknown fact_kind ${JSON.stringify(kind)}`);
    }
  }
  const typed = facts as readonly MesFactEnvelope[];
  const scoped = cycle === undefined ? typed : typed.filter((fact) => cycleOf(fact) === cycle);
  const basis = buildCurrentOperationalBasis(scoped);
  const { isCurrentOperationalFact, sliceFacts, sliceOrder } = basis;
  const lanes: MesPendingCleanupLane[] = [];
  for (const sliceId of sliceOrder) {
    const gitFacts = (sliceFacts.get(sliceId) ?? [])
      .filter((fact) => fact.fact_kind === 'git' && isCurrentOperationalFact(fact))
      .sort(byFactId);
    const integrations = gitFacts.filter((fact) => fact.git_subkind === 'integration');
    const cleanups = gitFacts.filter((fact) => fact.git_subkind === 'cleanup');
    if (integrations.length === 0 || cleanups.length > 0) continue;
    const first = integrations[0];
    const stageId = first.scope?.stage_id;
    if (typeof stageId !== 'string' || stageId.length === 0) {
      statusFail(`slice ${sliceId} integration git fact ${JSON.stringify(first.fact_id)} carries no Stage scope — the pending cleanup lane is unnameable`);
    }
    lanes.push({
      stage_id: stageId,
      slice_id: sliceId,
      ...(typeof first.work_id === 'string' ? { work_id: first.work_id } : {}),
      integration_refs: integrations.map((fact) => fact.fact_id),
    });
  }
  return lanes
    .sort((a, b) =>
      a.stage_id === b.stage_id
        ? a.slice_id === b.slice_id
          ? 0
          : a.slice_id < b.slice_id
            ? -1
            : 1
        : a.stage_id < b.stage_id
          ? -1
          : 1,
    );
}
/**
 * (S107-A-T01 / PO-S107-A-01; `tech-spec/contracts.md#/entities/work-item-query-contract`
 * 旧代 lane 输入语义 / ADR-093 §1.6) THE provable old-generation Work set of ONE
 * fact set, keyed by Slice.
 *
 * A Slice is a member exactly when it carries at least one `work` fact and EVERY
 * `work` fact it carries belongs to the ONE existing currentness oracle's
 * `relation-superseded` cohort (`classifyInvalidHistory`) — i.e. the lane holds
 * ZERO current-generation authorizing Work and its whole Work history is provably
 * old generation. The value is that lane's own Work `fact_id`s in the canonical
 * ascending order (exactly the existing `superseded_work_refs` token content).
 *
 * (S107 repair — ONE oracle source) This is a PURE bucket over the cohort the
 * caller already holds: the canonical `classifyInvalidHistory` result of the SAME
 * `typed` fact set, handed in as `supersededFactIds`. It performs no
 * classification of its own, so a projection that already computed the currentness
 * oracle (`buildCurrentOperationalBasis(...).oracle`, or a status observation that
 * hands its own oracle back) never pays a second pass over the same fact set. The
 * judgement is unchanged: the same cohort of the same fact set decides membership.
 *
 * ONE owner for TWO read faces: `projectExecuteDetail` projects the token from it
 * and omits the current execution row that conclusion leaves empty, while the
 * `work-item` read face consumes the SAME conclusion from the SAME selected read
 * set so the omitted lane keeps `lane=no-current-work-fact`. A Slice with no Work
 * fact, or with a Work fact whose supersession cannot be proven (unverifiable /
 * misbound / several authorizing Works), is NOT a member — the existing typed gap
 * and the existing row both stay.
 */
export function selectSupersededWorkRefsBySlice(
  typed: readonly MesFactEnvelope[],
  supersededFactIds: readonly string[],
): ReadonlyMap<string, readonly string[]> {
  const supersededIds = new Set<string>(supersededFactIds);
  const workBySlice = new Map<string, string[]>();
  for (const fact of typed) {
    if (fact.fact_kind !== 'work') continue;
    const sliceId = fact.scope?.slice_id;
    if (typeof sliceId !== 'string') continue;
    const bucket = workBySlice.get(sliceId);
    if (bucket === undefined) workBySlice.set(sliceId, [fact.fact_id]);
    else bucket.push(fact.fact_id);
  }
  const provablyOldGeneration = new Map<string, readonly string[]>();
  for (const [sliceId, workRefs] of workBySlice) {
    if (workRefs.every((factId) => supersededIds.has(factId))) {
      provablyOldGeneration.set(sliceId, [...workRefs].sort());
    }
  }
  return provablyOldGeneration;
}
export function projectExecuteDetail(
  facts: readonly MesFactEnvelope[],
  narrowCarry?: readonly MesSliceNarrowCarryProjection[],
): MesExecuteDetail {
  if (!Array.isArray(facts)) {
    statusFail('execute detail input must be an array of validated MES facts');
  }
  const kindSet = new Set<string>(MES_FACT_KINDS as readonly string[]);
  for (const fact of facts) {
    if (typeof fact !== 'object' || fact === null || Array.isArray(fact)) {
      statusFail('execute detail input facts must be envelope objects');
    }
    const kind = (fact as MesFactEnvelope).fact_kind;
    if (typeof kind !== 'string' || !kindSet.has(kind)) {
      statusFail(`execute detail input fact has unknown fact_kind ${JSON.stringify(kind)}`);
    }
    // Fail closed on malformed KNOWN facts (the closed payload the projection
    // consumes): the projection must never derive from a shape the envelope
    // validator would reject.
    const envelope = fact as MesFactEnvelope;
    if (kind === 'task') {
      if (typeof envelope.task_status !== 'string' || !(MES_TASK_STATUSES as readonly string[]).includes(envelope.task_status)) {
        statusFail(`task fact ${JSON.stringify(envelope.fact_id)} carries a non-closed task_status`);
      }
      const taskId = envelope.scope?.task_id;
      if (typeof taskId !== 'string' || !MES_TASK_ID_RE.test(taskId)) {
        statusFail(`task fact ${JSON.stringify(envelope.fact_id)} requires a canonical task_id scope`);
      }
      const dependsOn = envelope.depends_on_task_ids;
      if (!Array.isArray(dependsOn)) {
        statusFail(`task fact ${JSON.stringify(envelope.fact_id)} requires a depends_on_task_ids array`);
      } else {
        const seenTaskIds = new Set<string>();
        for (const dep of dependsOn) {
          if (typeof dep !== 'string' || !MES_TASK_ID_RE.test(dep)) {
            statusFail(`task fact ${JSON.stringify(envelope.fact_id)} depends_on_task_ids contains a non-canonical task id`);
          }
          if (seenTaskIds.has(dep)) {
            statusFail(`task fact ${JSON.stringify(envelope.fact_id)} depends_on_task_ids contains a duplicate task id`);
          }
          seenTaskIds.add(dep);
        }
      }
      if (envelope.blocked_by_task_id !== undefined && (typeof envelope.blocked_by_task_id !== 'string' || !MES_TASK_ID_RE.test(envelope.blocked_by_task_id))) {
        statusFail(`task fact ${JSON.stringify(envelope.fact_id)} carries a non-canonical blocked_by_task_id`);
      }
    } else if (kind === 'git') {
      // All-or-nothing execute payload + closed git_subkind (CV-S03-A-R2).
      const gitFields = ['git_subkind', 'candidate_ref', 'candidate_base_ref', 'commit_sha', 'changed_files'] as const;
      const presentGit = gitFields.filter((field) => envelope[field] !== undefined);
      if (presentGit.length > 0 && presentGit.length < gitFields.length) {
        statusFail(`git fact ${JSON.stringify(envelope.fact_id)} carries a partial execute payload (all-or-nothing)`);
      }
      if (envelope.git_subkind !== undefined && (typeof envelope.git_subkind !== 'string' || !(MES_GIT_SUBKINDS as readonly string[]).includes(envelope.git_subkind))) {
        statusFail(`git fact ${JSON.stringify(envelope.fact_id)} carries a non-closed git_subkind`);
      }
    } else if (kind === 'finding') {
      // Verifier closed verdict + claim are REQUIRED (CV-S03-A-R2).
      if (typeof envelope.verifier_verdict !== 'string' || !(MES_VERIFIER_VERDICTS as readonly string[]).includes(envelope.verifier_verdict)) {
        statusFail(`finding fact ${JSON.stringify(envelope.fact_id)} requires a closed verifier_verdict`);
      }
      if (typeof envelope.claimed_route_code !== 'string' || !(MES_ROUTE_CODES as readonly string[]).includes(envelope.claimed_route_code)) {
        statusFail(`finding fact ${JSON.stringify(envelope.fact_id)} requires a closed claimed_route_code`);
      }
    } else if (kind === 'finding_disposition') {
      // Brain-owned arbitration closed shape (§2.2.3) is REQUIRED.
      if (typeof envelope.disposition_ref !== 'string' || envelope.disposition_ref.length === 0) {
        statusFail(`finding_disposition fact ${JSON.stringify(envelope.fact_id)} requires a disposition_ref`);
      }
      if (typeof envelope.finding_ref !== 'string' || envelope.finding_ref.length === 0) {
        statusFail(`finding_disposition fact ${JSON.stringify(envelope.fact_id)} requires a finding_ref`);
      }
      if (typeof envelope.finding_disposition !== 'string' || !(MES_FINDING_DISPOSITIONS as readonly string[]).includes(envelope.finding_disposition)) {
        statusFail(`finding_disposition fact ${JSON.stringify(envelope.fact_id)} requires a closed finding_disposition`);
      }
      if (typeof envelope.claimed_route_code !== 'string' || !(MES_ROUTE_CODES as readonly string[]).includes(envelope.claimed_route_code)) {
        statusFail(`finding_disposition fact ${JSON.stringify(envelope.fact_id)} requires a closed claimed_route_code`);
      }
      if (!Array.isArray(envelope.basis_refs)) {
        statusFail(`finding_disposition fact ${JSON.stringify(envelope.fact_id)} requires a basis_refs array`);
      }
      if (typeof envelope.reason !== 'string' || envelope.reason.length === 0) {
        statusFail(`finding_disposition fact ${JSON.stringify(envelope.fact_id)} requires a non-empty reason`);
      }
      if (typeof envelope.resume_target !== 'string' || !(MES_RESUME_TARGETS as readonly string[]).includes(envelope.resume_target)) {
        statusFail(`finding_disposition fact ${JSON.stringify(envelope.fact_id)} requires a closed resume_target`);
      }
      const accepted = envelope.accepted_route_code;
      if (accepted !== null && (typeof accepted !== 'string' || !(MES_ROUTE_CODES as readonly string[]).includes(accepted))) {
        statusFail(`finding_disposition fact ${JSON.stringify(envelope.fact_id)} carries a non-closed accepted_route_code`);
      }
    } else if (kind === 'result') {
      // The projection surfaces the durable result ref; it must be present.
      if (typeof envelope.result_ref !== 'string' || envelope.result_ref.length === 0) {
        statusFail(`result fact ${JSON.stringify(envelope.fact_id)} requires a result_ref`);
      }
    }
  }
  const typed = facts as readonly MesFactEnvelope[];
  // (S06-R-C-T02 / PO: contracts.md #/entities/mes-invalid-history-oracle)
  // Relation-invalid immutable history (misbound binding-critical identity)
  // is readable / auditable but NEVER authorizing: it cannot drive the slice
  // completion states (CLEANED / INTEGRATED / READY_TO_INTEGRATE /
  // SLICE_CANDIDATE_READY) or the CV verdict. The oracle classification is a
  // pure function of the durable fact set, so restart / re-hydrate yields the
  // identical projection.
  // (M2-1B) Shared Current Operational Basis: oracle currentness + per-slice
  // attempt scoping + unified operational predicate + effective blocked graph
  // are consolidated in buildCurrentOperationalBasis so execute detail, L1
  // counters and L2 detail consume exactly one currentness implementation.
  const basis = buildCurrentOperationalBasis(typed);
  const { isAuthorizing, isCurrentAttemptFact, isCurrentOperationalFact, sliceFacts, sliceOrder, effectiveBlocked, currentTaskFacts } = basis;

  // (A4 §4.2 / Reviewer Finding 3) OPEN HUMAN_REQUIRED conditions over the
  // SAME validated facts this projection derives from: origin Finding +
  // qualifying disposition + affected-work provenance (finding.work_id —
  // ORIGIN work, never rebound) + locality (finding.scope). Cycle is NOT
  // re-filtered here (S49-B-T01 / PO-S49-B-03: the blocking oracle is
  // project-scoped by construction, `currentCycleId` is attribution only): the
  // input facts are already stage/cycle scoped by the caller (stageCycleFacts)
  // or a single-cycle fixture; the L1 counter is the ONE caller that groups by
  // `originCycle` (Reviewer Finding 2) and it never decides completion.
  const openConditions = resolveHumanRequiredConditions(typed);

/**
 * (M2-2 / Change G / M2-F4) Closed semantic ownership / wait condition
 * implied by the current durable slice state (contracts §2.4). This is a
 * projection, not a route: it names who owns the current frontier and what
 * durable condition it is waiting on, never "who must act next". Purely
 * derived — never process/pane state, never Herdr liveness; adds no durable
 * owner fact or second state machine. Restart reconstructs the same pair
 * from the same facts.
 *
 * A single CLEANED Slice does NOT prove Stage-level Review readiness
 * (E2E-05 requires all Slices INTEGRATED), so CLEANED declares no owner/wait
 * until Stage-level readiness is mechanically provable elsewhere.
 */
function semanticOwnerOf(
  state: MesSliceExecuteStateValue,
  blockedBy: string | undefined,
): { readonly owner: MesSemanticOwner; readonly waiting: string } | undefined {
  switch (state) {
    case 'EXECUTING':
      return { owner: 'worker', waiting: 'task_result' };
    case 'BLOCKED_BY':
      return blockedBy !== undefined ? { owner: 'worker', waiting: blockedBy } : undefined;
    case 'SLICE_CANDIDATE_READY':
      return { owner: 'code-verifier', waiting: 'verifier_result' };
    case 'CV_PASSED':
      return { owner: 'brain', waiting: 'candidate_git' };
    case 'READY_TO_INTEGRATE':
      return { owner: 'integrator', waiting: 'integration' };
    case 'INTEGRATED':
    case 'CLEANUP_PENDING':
      return { owner: 'integrator', waiting: 'cleanup' };
    case 'REPLAN':
      return { owner: 'planner', waiting: 'plan_revision' };
    case 'CLEANED':
    case 'CARRIED':
      // Slice complete (CLEANED) or its older integration stands unchanged
      // (CARRIED): no owner/wait is declared — in particular CARRIED never
      // projects `waiting_for=task_result` (S98-B-T01).
      return undefined;
  }
}

  // (Change E) Canonical task ordering: ascending fact_id — never input array
  // position — so the projected tasks/slices are permutation-invariant.
  // (S26-A-T01 / PO-S26-A-02) `currentTaskFacts` already holds exactly ONE
  // converged current fact per Task id, so this list is the current Task set —
  // never the append-only history (one row per recorded status would be four
  // rows for one Task).
  const tasks: MesTaskExecuteState[] = [...currentTaskFacts].sort(byFactId).map((fact) => {
    const taskId = fact.scope?.task_id as string;
    const blocked = effectiveBlocked.get(taskId);
    const out: MesTaskExecuteState = {
      task_id: taskId,
      task_status: fact.task_status as MesTaskStatus,
      depends_on_task_ids: fact.depends_on_task_ids ?? [],
      ...(blocked !== undefined ? { blocked_by: blocked } : {}),
    };
    return out;
  });
  // (S98-B-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 7 条)
  // The narrow-carry conclusion transported by the ONE read face. It is a
  // projection input only: absent = the existing projection is unchanged.
  const narrowCarryBySlice = new Map<string, MesSliceNarrowCarryProjection>();
  for (const observation of narrowCarry ?? []) narrowCarryBySlice.set(observation.slice_id, observation);
  // (bounded repair — S100 execution selection; contracts §1.6 旧代 lane 输入语义 /
  // ADR-093) THE provable-supersession set the per-Slice `superseded_work_refs`
  // token reads: the ONE oracle's own `relation-superseded` cohort — no second
  // currentness / generation resolver.
  // (S107-A-T01 / PO-S107-A-01; `tech-spec/contracts.md#/entities/work-item-query-contract`
  // 旧代 lane 输入语义 / ADR-093 §1.6) THE per-Slice provable old-generation Work
  // set: ONE owner for the `superseded_work_refs` token below AND for the
  // `work-item` read face that must keep `lane=no-current-work-fact` for a lane
  // row this projection omits.
  // (S107 repair — ONE oracle source) Bucket over the oracle THIS projection
  // already computed through the shared basis: the bucket adds no second
  // `classifyInvalidHistory` pass over the same fact set.
  const supersededWorkRefsBySlice = selectSupersededWorkRefsBySlice(typed, basis.oracle.supersededFactIds);
  const slices: MesSliceExecuteState[] = sliceOrder.map((sliceId): MesSliceExecuteState | undefined => {
    const sliceFactSet = sliceFacts.get(sliceId)!.filter(isCurrentAttemptFact);
    // (Change E / M1-F3) Canonical per-slice candidate arrays (ascending
    // fact_id) for STABLE PRESENTATION only — never for semantic selection.
    // (M2-R2 Blocker 1) Only CURRENT OPERATIONAL facts participate in the
    // per-slice candidate sets: an old-generation task/git/finding/result
    // that reuses a current work_id is relation-invalid history and must
    // never feed the completion predicate, the blocked graph or the git
    // ambiguity count.
    // (S26-A-T01) The completion predicate / blocked graph read the SAME
    // converged current Task facts as the L2 list — the append-only history of
    // one Task is never several "current" facts.
    const tasksInSlice = currentTaskFacts
      .filter((fact) => fact.scope?.slice_id === sliceId)
      .sort(byFactId);
    const gitFacts = sliceFactSet.filter((fact) => fact.fact_kind === 'git' && isCurrentOperationalFact(fact)).sort(byFactId);
    const findings = sliceFactSet.filter((fact) => fact.fact_kind === 'finding' && isCurrentOperationalFact(fact)).sort(byFactId);
    const results = sliceFactSet.filter((fact) => fact.fact_kind === 'result' && isCurrentOperationalFact(fact)).sort(byFactId);
    const dispositions = sliceFactSet.filter((fact) => fact.fact_kind === 'finding_disposition' && isCurrentOperationalFact(fact)).sort(byFactId);
    // (M1-F3) Same-subkind git facts in the current attempt carry no
    // relation-defined winner: two candidate (or integration/cleanup) git
    // facts would be an ambiguous current Git lifecycle. NEVER pick one by
    // opaque fact_id (the reviewer: "disposition / result / Git 也仍然存在
    // 相同模式") — fail closed typed instead.
    const uniqueGitOf = (subkind: string): MesFactEnvelope | undefined => {
      const matches = gitFacts.filter((fact) => fact.git_subkind === subkind);
      if (matches.length > 1) {
        statusFail(`slice ${sliceId} carries ${matches.length} ${subkind} git facts in the current attempt with no relation-defined winner — ambiguous current ${subkind} (no-write)`);
      }
      return matches[0];
    };
    const cleanupFact = uniqueGitOf('cleanup');
    const integrationFact = uniqueGitOf('integration');
    const candidateFact = uniqueGitOf('candidate');
    // (S06-R-C-T02) Completion-driving git facts must be relation-valid: a
    // misbound (relation-invalid) git fact stays readable/auditable but can
    // never project CLEANED / INTEGRATED / READY_TO_INTEGRATE.
    const authorizingCleanupFact = cleanupFact !== undefined && isCurrentOperationalFact(cleanupFact) ? cleanupFact : undefined;
    const authorizingIntegrationFact = integrationFact !== undefined && isCurrentOperationalFact(integrationFact) ? integrationFact : undefined;
    const authorizingCandidateFact = candidateFact !== undefined && isCurrentOperationalFact(candidateFact) ? candidateFact : undefined;
    // (S95-C-T01 / PO-S95-C-01; contracts §4.7「冲突授权」) The Brain's
    // acceptance of the exact conflict Finding closes that Work attempt's QUEUE
    // eligibility — the SAME durable predicate the normal-write entry consumes.
    // The candidate fact stays readable history; it is simply no longer a
    // queueable READY_TO_INTEGRATE candidate.
    const conflictClosed = conflictClosedWorkIds(typed);
    const queueableCandidateFact =
      authorizingCandidateFact !== undefined &&
      !(typeof authorizingCandidateFact.work_id === 'string' && conflictClosed.has(authorizingCandidateFact.work_id))
        ? authorizingCandidateFact
        : undefined;
    // (S26-A-T01 / PO-S26-A-01 / PO-S26-A-03) The CV verdict is the durable CV
    // BASIS reading of the SAME current-operational facts — the ONE existing
    // oracle (`execute/cv-result.ts#readCvBasis`). A Slice-level CV `result`
    // whose `result_ref` has NO bound finding is a PASS; a FINDINGS/BLOCKED
    // round is bound ONLY through `finding_evidence_refs → result_ref`. The
    // real producer (`semantic-event-cv`) writes a finding ONLY for a non-PASS
    // verdict, so a "PASS finding" is not a producible fact and can never
    // authorize a verdict — and a Task Result (task-scoped) can never
    // substitute a Slice-level CV result. An untrustworthy reading (no CV
    // result, no reviewable basis, or a multi-meaning round on the same basis)
    // is NEVER a trustworthy PASS: it falls through to the Task-driven states.
    const cvFacts = sliceFactSet.filter((fact) => isCurrentOperationalFact(fact));
    const cvStageId = cvFacts.find((fact) => typeof fact.scope?.stage_id === 'string')?.scope?.stage_id;
    const cvReading =
      cvStageId === undefined ? undefined : readCvBasis(cvFacts, { stage_id: cvStageId, slice_id: sliceId });
    const cvPass = cvReading !== undefined && cvReading.trustworthy && cvReading.verdict === 'PASS';
    // (M1-F3 / Reviewer Finding 3) Disposition verdict consumes the SHARED
    // finding-classification rule: a slice is REPLAN only when the PLAN_GAP
    // disposition's Finding classifies UNIQUELY as PLAN_GAP over its
    // historically-valid ACCEPTED dispositions. A Finding with conflicting
    // routes (e.g. USER_DECISION_REQUIRED + PLAN_GAP) is ambiguous → fail
    // closed: neither REPLAN nor the human/pause projection is produced
    // (L1 and L2 stay consistent, H8).
    const authorizingDispositions = dispositions.filter((f) => isCurrentOperationalFact(f));
    const replan = authorizingDispositions.some((d) => {
      if (d.accepted_route_code !== 'PLAN_GAP') return false;
      if (typeof d.finding_ref !== 'string') return false;
      const f = typed.find((x) => x.fact_kind === 'finding' && x.fact_id === d.finding_ref);
      if (f === undefined) return false;
      // The shared classification predicate needs the FULL typed set (the
      // bound accepted generation / PVR-PA closure live outside the slice's
      // local facts) — same call shape as the L1 replan counter.
      return uniqueFindingClassification(f, typed, typed) === 'PLAN_GAP';
    });

    const firstBlockedTask = tasksInSlice.find((fact) => {
      const taskId = fact.scope?.task_id;
      return taskId !== undefined && effectiveBlocked.get(taskId) !== undefined;
    });
    const blockedBy = firstBlockedTask?.scope?.task_id !== undefined
      ? effectiveBlocked.get(firstBlockedTask.scope.task_id)
      : undefined;

    let state: MesSliceExecuteStateValue;
    if (authorizingCleanupFact !== undefined) {
      state = 'CLEANED';
    } else if (authorizingIntegrationFact !== undefined) {
      state = 'INTEGRATED';
    } else if (narrowCarryBySlice.has(sliceId)) {
      // (S98-B-T01) The Slice's durable integration evidence is a provably
      // unchanged older generation: project the explicit CARRIED state — never
      // EXECUTING and never waiting_for=task_result. Cleanup / current-generation
      // integration precedence above is unchanged.
      state = 'CARRIED';
    } else if (blockedBy !== undefined) {
      state = 'BLOCKED_BY';
    } else if (replan) {
      state = 'REPLAN';
    } else if (cvPass && queueableCandidateFact !== undefined) {
      state = 'READY_TO_INTEGRATE';
    } else if (cvPass) {
      state = 'CV_PASSED';
    } else if (
      tasksInSlice.length > 0 &&
      tasksInSlice.every((fact) => isAuthorizing(fact) && fact.task_status === 'TASK_COMPLETE')
    ) {
      state = 'SLICE_CANDIDATE_READY';
    } else {
      state = 'EXECUTING';
    }
    // (M2-2 / Change G) Current Work attempt of this slice: the unique
    // authorizing work fact of the current attempt (the lineage tip). Exposed
    // only when exactly one such work fact exists; never invented.
    const currentWorkFacts = sliceFactSet.filter((f) => f.fact_kind === 'work' && isAuthorizing(f));
    const currentWorkRef = currentWorkFacts.length === 1 ? currentWorkFacts[0].fact_id : undefined;
    // (bounded repair — S100 execution selection; contracts §1.6 旧代 lane 输入
    // 语义 / ADR-093) The lane's PROVABLY old-generation-only Work history: every
    // Work fact this Slice carries is in the ONE oracle's `relation-superseded`
    // class, so the lane holds zero current-generation authorizing Work. A Slice
    // with no Work fact at all, or with a Work fact its supersession cannot prove
    // (unverifiable / misbound / several authorizing Works), gets NO token and
    // keeps the existing typed gap.
    // (S107-A-T01 / PO-S107-A-01) The lane's provably old-generation Work set —
    // the SAME conclusion `selectSupersededWorkRefsBySlice` hands to the
    // `work-item` read face (ONE owner, ONE oracle cohort): present exactly when
    // the Slice carries at least one Work fact and EVERY one of them is provably
    // superseded (zero current-generation authorizing Work).
    const supersededWorkRefs = supersededWorkRefsBySlice.get(sliceId);
    // (M2-2 / Change G) Semantic owner / waiting-for: closed projection of the
    // durable slice state (contracts §2.4) — never process/pane state.
    const semantic = semanticOwnerOf(state, blockedBy);
    // (A4 §4.2 / Reviewer Finding 3) Derived HUMAN_REQUIRED pause on THIS
    // Slice: any open condition whose Finding locality binds this slice
    // (finding.scope.slice_id === sliceId). The slice then projects
    // semantic_owner=brain / waiting_for=human_decision and the qualifying
    // disposition refs — never a new state, never a fake blocked_by, never
    // Task-status rewrite, never a rebind to a successor Work.
    const sliceOpenConditions = openConditions.filter((c) => c.finding.scope?.slice_id === sliceId);
    const humanSemantic =
      sliceOpenConditions.length > 0
        ? { owner: 'brain' as const, waiting: 'human_decision' }
        : semantic;

    // (M2-F3) Current L2 refs come ONLY from current operational facts:
    // a relation-invalid (misbound / superseded-generation) git/result/finding
    // fact NEVER masquerades as the unlabeled current candidate/integration/
    // cleanup/result/finding ref. Invalid immutable history remains durable
    // and readable in raw MES history for audit — it is not stuffed into the
    // current L2 fields without a historical_ label (contracts §2.4).
    const authorizingCleanupRef = authorizingCleanupFact?.candidate_ref;
    const authorizingIntegrationRef = authorizingIntegrationFact?.candidate_ref;
    const authorizingCandidateRef = authorizingCandidateFact?.candidate_ref;
    // (M1-F3) Readable refs: a single result/finding is definite; multiple
    // disjoint candidates carry no relation-defined winner, so expose the
    // bounded set (ascending fact_id) rather than a fake single "latest".
    const resultRefs = results.filter((f) => isCurrentOperationalFact(f)).map((f) => f.result_ref).filter((r): r is string => typeof r === 'string');
    const findingRefs = findings.filter((f) => isCurrentOperationalFact(f)).map((f) => f.fact_id);
    const narrowCarryObservation = narrowCarryBySlice.get(sliceId);
    const out: MesSliceExecuteState = {
      slice_id: sliceId,
      state,
      ...(state === 'CARRIED' && narrowCarryObservation !== undefined
        ? {
            plan_digests: narrowCarryObservation.plan_digests,
            ...(narrowCarryObservation.plan_digests.length === 1 ? { plan_digest: narrowCarryObservation.plan_digests[0] } : {}),
          }
        : {}),
      ...(currentWorkRef !== undefined ? { current_work_ref: currentWorkRef } : {}),
      ...(supersededWorkRefs !== undefined ? { superseded_work_refs: supersededWorkRefs } : {}),
      ...(humanSemantic !== undefined ? { semantic_owner: humanSemantic.owner, waiting_for: humanSemantic.waiting } : {}),
      ...(sliceOpenConditions.length > 0 ? { human_required_disposition_refs: [...new Set(sliceOpenConditions.flatMap((c) => c.qualifyingDispositionRefs))].sort() } : {}),
      ...(blockedBy !== undefined ? { blocked_by: blockedBy } : {}),
      ...(authorizingIntegrationFact !== undefined && authorizingCleanupFact === undefined ? { cleanup_pending: true } : {}),
      ...(resultRefs.length === 1 ? { latest_result_ref: resultRefs[0] } : resultRefs.length > 1 ? { result_refs: resultRefs } : {}),
      ...(findingRefs.length === 1 ? { latest_finding_ref: findingRefs[0] } : findingRefs.length > 1 ? { finding_refs: findingRefs } : {}),
      ...(authorizingCandidateRef !== undefined ? { candidate_ref: authorizingCandidateRef } : {}),
      ...(authorizingIntegrationRef !== undefined ? { integration_ref: authorizingIntegrationRef } : {}),
    };
    // (S107-A-T01 / PO-S107-A-01; contracts §1.6 旧代 lane 输入语义 / ADR-093) A Slice
    // whose ONLY execute evidence is its provably superseded old-generation Work
    // carries no current execution frontier: with zero current-generation
    // authorizing Work the `EXECUTING` row would rest on history alone, so BOTH
    // status faces omit it. Every INDEPENDENT current projection basis keeps the
    // row — a current Task (`tasksInSlice`), a current Result / Finding / Git
    // candidate ref, a HUMAN_REQUIRED pause bound to this Slice, the
    // narrow-carry `CARRIED` conclusion (state) and a current cleanup
    // (`CLEANED`) are all preserved by the conditions below.
    const onlyProvablySupersededOldWork =
      supersededWorkRefs !== undefined &&
      state === 'EXECUTING' &&
      tasksInSlice.length === 0 &&
      sliceOpenConditions.length === 0 &&
      resultRefs.length === 0 &&
      findingRefs.length === 0 &&
      authorizingCandidateRef === undefined;
    return onlyProvablySupersededOldWork ? undefined : out;
  }).filter((row): row is MesSliceExecuteState => row !== undefined);

  // (A4 §4.2 / Reviewer Finding 3) Detail-level open conditions: full
  // projection with affected-work provenance (finding.work_id — ORIGIN,
  // never rebound) and locality (finding.scope; stage-only Findings keep
  // Stage locality, slice_id omitted).
  const openHumanRequired = openConditions.length > 0 ? projectOpenHumanRequired(openConditions) : undefined;

  return {
    slices,
    tasks,
    ...(openHumanRequired !== undefined ? { open_human_required: openHumanRequired } : {}),
  };
}

/**
 * (S13-A-T01 / PO-S13-A-05) Explicitly declared in-memory Evidence-derived
 * relation class of one read-only public observation.
 *
 * The members are EXACTLY the single relation reconstruction owner's rebuild
 * output (`evidence/evidence-binding.ts` → the family adapter `rebuild` over an
 * exact-read Evidence unit). They are relation carriers, NOT durable facts:
 * they are never persisted and do NOT satisfy the durable fact envelope
 * contract (owner `flow-evidence-owner` ①: in memory, never persisted). The read
 * side therefore consumes them as an EXPLICITLY DECLARED class — a member
 * byte-identical to a declared member is admitted WITHOUT the durable envelope
 * gate (owner closure + the closed relation shape the projection actually
 * consumes bound what it can contribute), while EVERY other member still passes
 * the unchanged durable envelope gate. A member that is neither durable-valid
 * nor declared-derived fails closed typed — never silently dropped, never
 * silently degraded.
 */
export interface MesStatusProjectionOptions {
  /** Pin the observed current cycle (existing option). */
  readonly currentCycleId?: string;
  /**
   * (S98-B-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 7 条)
   * The narrow-carry conclusion transported by the ONE status read face
   * (`readStatusClosureInput` -> `readNarrowCarryObservations`). Absent leaves
   * every projection byte-identical; present is a projection input only.
   */
  readonly narrowCarry?: readonly MesSliceNarrowCarryProjection[];
  /**
   * The explicitly declared Evidence-derived relation class. Absent (the
   * default) leaves every projection entry byte-identical to the durable-only
   * behaviour.
   */
  readonly derivedRelations?: readonly MesFactEnvelope[];
  /**
   * (S50-A-T01 / PO-S50-A-02 / PO-S50-A-07) The FACT IDENTITIES carried by ONE
   * explicit exact observation address (`status --evidence-basis`).
   *
   * Absent (the default) is the BARE observation: `status` projects only the
   * in-flight working context, so it never emits a ready conclusion
   * (`CURRENT_PROJECT_READY` / `HISTORICAL_PROJECT_READY`) — a retained legal
   * cycle-bearing terminal is not re-projected as current, and a bare closed
   * cycle without an Execute working set is the ONE legal idle observation.
   *
   * Present is the read-only ECHO of the addressed unit's own formal
   * conclusion: only a terminal fact whose `fact_id` is one of these named
   * identities may be echoed, and the echo never changes currentness (it never
   * invents a current Stage, never suppresses in-flight work, never re-opens a
   * cycle). A merely visible / auto-assembled carrier is never enough — the
   * address is the authority. The address is never persisted and is not a
   * second pointer; damage / ambiguity / an unclosed anomaly still fails
   * closed typed before any echo.
   */
  readonly addressedFactRefs?: readonly string[];
  /**
   * (S50-A-T01 / PO-S50-A-02, CV hl_mw4ai19s 反例) The delivery-cycle identities the
   * observation's OWN, ADDRESS-FREE relation set covers (see
   * `observeOwnRelationCycles`). Absent means "every admitted member belongs to it".
   *
   * The in-flight context (`hasStageScopedExecuteCarrier` / `resolveCurrentCycle`)
   * is decided on exactly this cohort, so an explicit exact address can only add
   * the read-only ECHO — it never changes the observed Stage, phase or
   * currentness. Both observations run the SAME predicate over their own relation
   * set; only the echo is gated by the address.
   */
  readonly ownRelationCycles?: readonly string[];
  /**
   * (S58-A-T01 / PO-S58-A-01; contracts §2.3.2 ② + ⑦ NEW) The PROVEN source
   * information of the assembly that produced this input: the cycle-bearing
   * terminals read ONLY through the Rule A locator walk (`CycleClosureContext`'s
   * `backtrackOnlyTerminalIds`).
   *
   * Those terminals are succession relation INPUTS, not their own
   * accepted-stage support-closure candidates; every OTHER source (durable
   * facts, an explicit exact address, a fact-derived key, a working-set address
   * hint, any other non-backtrack read) keeps the original support obligation and
   * the existing exemptions, and a terminal with BOTH a backtrack and another
   * source is never exempt.
   *
   * Absent (the default) is the pre-existing STRICT behaviour: source
   * information that is not proven is never assumed, so a caller that does not
   * carry it (every pre-S58 caller and every direct pure-projection call) keeps
   * the unchanged closure verification.
   */
  readonly backtrackOnlyTerminalIds?: readonly string[];
  /**
   * (S59-B-T01 / PO-S59-B-01; contracts §2.6.3 `durable-identity-post-exit-terminal-contract`,
   * ADR-043 ruling A / c2) The caller's ACTUAL durable read set: the `fact_id`s
   * the closure-input assembly read from the durable MES snapshot for THIS
   * observation.
   *
   * Durable membership of a member is this set's `fact_id` membership — never a
   * byte comparison against the declared Evidence-derived class. A member that
   * truly is durable therefore keeps its durable identity even when an Evidence
   * view of the same identity carries the SAME bytes (that overlap is exactly
   * what the retired byte proxy mis-read as "carrier", which cost a retained
   * terminal its exemption input and turned the post-exit explicit address into
   * `AUTHORITY_GAP`). The declared Evidence-derived class keeps its ORIGINAL
   * admission meaning: a member of it is admitted without the durable envelope
   * gate, and a member that is NOT in this set is never durable — an
   * Evidence-only terminal stays unexempted.
   *
   * Absent (the default) preserves the pre-S59 behaviour: a caller that carries
   * no durable membership proof (every direct pure-projection call) keeps the
   * existing admission-based classification, so no read face changes semantics
   * without handing its own durable read set in.
   */
  readonly durableReadSet?: readonly string[];
  /**
   * (S63-A-T01 / PO-S63-A-03, PO-S63-A-04; `tech-spec/contracts.md` §2.3
   * 「产品要求增量（PRD Context U10）」方案 A) The Evidence-side FINDING views of
   * the (stage, cycle) pairs the working set names: the Review family's
   * `finding` output rebuilt by its ONE relation owner from published non-PASS
   * Review units.
   *
   * They are handed on ONLY to the L2 `stage_finding_refs` projection — the
   * Stage-only Finding identity set of the current Stage / accepted generation.
   * They are deliberately NOT merged into the projection's fact set: a sparse
   * Evidence Finding view carries none of the operational payload
   * (`verifier_verdict` / `claimed_route_code` / `work_id`) and none is ever
   * fabricated, so the counters / finding-backlog / terminal projections keep
   * judging exactly the durable operational carriers they judged before.
   *
   * Absent (the default) leaves every projection byte-identical.
   */
  readonly stageFindingViews?: readonly MesFactEnvelope[];
  /**
   * (S82-A-T01 / PO-S82-A-01..A-07; `.agents/contracts/brain/automation/runtime.md#/
   * entities/status-projection-contract` C3) The BOUNDED Git metadata of the C3
   * Planning window: the canonical Map path's tracked state, the stage plan path
   * pattern's content-write history and the anchoring plan path's tracked state
   * (`mes/planning-window.ts#readPlanningWindowGitFacts`). Pure projection input —
   * the Map
   * BODY, the worktree and `delivery/archive/**` are never read.
   *
   * Absent (the default) means "no Git anchor information available": every
   * projection stays byte-identical to the pre-S82 behaviour and no Planning
   * value is ever invented. Present-but-anchorless is the legal idle shape (the
   * untracked-Map window must NOT project `map_pending`).
   */
  readonly planningWindowGit?: PlanningWindowGitFacts;
  /**
   * (S96-D-T01 / PO-S96-D-02; contracts §2.3 「本轮每一个未完成 Stage 都必须等待」)
   * The CURRENT cycle's Project Stage Map rows, handed in as a PURE projection
   * input: status never reads the Map file.
   *
   * The flow judgement's remaining-Stage set is the durable facts' own in-flight
   * set UNION these rows minus the Stages a durable accepted-stage support closes
   * (or the rotation owner proves closed, `rotated`), and a row that declares no
   * runnable work waits only while one of its declared prerequisites is still open
   * (the Map's own dependency declaration). That is
   * what makes "another remaining Stage could still move" expressible — without
   * the Map a Stage that has not started yet has no fact to be observed in.
   *
   * Absent (the default) means the caller proved no Map at this basis: the
   * judgement keeps the durable fact set's own remaining-Stage set unchanged.
   * A row whose cells cannot be read fails closed typed (never "no prerequisite").
   */
  readonly stageMap?: MesStageMapInput;
  /**
   * (S95-A-T01 / `tech-spec/contracts.md#/entities/mes-active-handoff-contract`
   * §1.9; FR-025) The Stage LOCATOR of the two existing read-only queries:
   * when several Stages of the same cycle are in flight, the caller may name
   * WHICH Stage the answer is about.
   *
   * It is addressing ONLY — never a semantic input. The value is checked
   * against the trusted current relation (the current cycle's candidate Stages
   * from the same durable read) BEFORE any projection; an unknown / out-of-cycle
   * / non-canonical address is a typed refusal, and an accepted Stage is not in
   * flight. The caller can neither submit a planned Slice set, facts, a Plan
   * graph, a basis nor an impact through it, and nothing is re-read or written.
   * Absent ⇒ the bare call keeps its existing unique-Stage semantics.
   */
  readonly addressedStageId?: string;
}

/** Identity set of the explicitly addressed conclusion facts (undefined = bare observation). */
function addressedFactIdentities(opts: MesStatusProjectionOptions): ReadonlySet<string> | undefined {
  const refs = opts.addressedFactRefs;
  if (refs === undefined) return undefined;
  return new Set(refs);
}

/**
 * Byte-identical identity set of the declared derived relation class (undefined
 * = no declaration). (S59-B-T01) This set now decides ADMISSION only — a member
 * matching it is admitted without the durable envelope gate, exactly as before.
 * It never decides durable MEMBERSHIP: that is the caller's durable read set
 * (`fact_id` membership, see `expectValidatedFacts`).
 */
function declaredDerivedIdentities(derived: readonly MesFactEnvelope[] | undefined): ReadonlySet<string> | undefined {
  if (derived === undefined) return undefined;
  return new Set(derived.map((member) => canonicalStringify(member)));
}

/**
 * (S50-A-T01 / PO-S50-A-02, CV hl_mw4ai19s 反例) The validated projection input.
 *
 * `typed` is every admitted member: the durable facts plus the explicitly
 * declared Evidence-derived relation class (owner ① never persists those — they
 * are in-memory relation carriers, see `expectValidatedFacts`).
 *
 * `carrierCohort` is the ONE input of the in-flight Execute-carrier judgement
 * (`hasStageScopedExecuteCarrier`), for BOTH the address-free and the addressed
 * observation — there is no second predicate and no branch on whether an address
 * is present. It contains:
 *
 *   - every DURABLE member, and
 *   - the observation's OWN bounded-read relation carriers (the declared derived
 *     class the read range assembled from the store's own units — the S42/S45
 *     Evidence-only cycle discovery depends on them),
 *
 * but only while their delivery cycle belongs to the observation's OWN, address-free
 * relation set (`ownRelationCycles`). A relation view whose delivery cycle exists
 * only because the caller's exact address named it is a formal conclusion to
 * ECHO — never in-flight work — so an address can never create a current Stage or
 * change currentness.
 *
 * Deciding membership happens in exactly this one place (next to the existing
 * `declaredDerivedIdentities` recognition point); no caller re-derives it.
 */
interface ValidatedObservationSet {
  readonly typed: readonly MesFactEnvelope[];
  readonly carrierCohort: readonly MesFactEnvelope[];
  /**
   * (S51-B-T04 / S59-B-T01) The DURABLE member identities of `typed` — the
   * mechanical identity the rotation entity's retained-terminal exemption is
   * scoped to (an Evidence-only terminal is never exempt).
   *
   * The criterion is the member's `fact_id` membership in the caller's ACTUAL
   * durable read set (`MesStatusProjectionOptions.durableReadSet`), never a byte
   * comparison against the declared Evidence-derived class: a truly durable
   * member that an Evidence view of the same identity reproduces byte-for-byte
   * stays durable (contracts §2.6.3, ADR-043 ruling A / c2), while a member
   * outside the read set is never durable. Only a caller that hands no read set
   * in keeps the pre-S59 admission-based classification (every admitted,
   * non-declared-derived member is durable — exactly the pre-S51 assumption).
   */
  readonly durableFactIds: ReadonlySet<string>;
  /**
   * (S58-A-T01 / PO-S58-A-01; contracts §2.3.2 ②) The members carrying PROVEN
   * only-backtrack source information: admitted as in-memory carriers (never
   * durable) and reported by the assembly as read ONLY for the succession
   * relation. The succession / reference validation applies to them unchanged;
   * only their own support-closure candidacy is answered by this set.
   */
  readonly backtrackOnlyTerminalIds: ReadonlySet<string>;
}

/**
 * Validate a read-only projection input fact array (S05-C-T01): every fact
 * must be an envelope with a CLOSED fact kind and pass the full envelope
 * validator (unknown fields, inherited Stage/Work/Result binding on
 * project_ready, malformed git_basis / created_by / authority_refs and
 * partial accepted-stage shapes fail closed with a TYPED MesStatusError —
 * never an untyped TypeError). Shared by the terminal and cycle-filtered
 * projections.
 */
function expectValidatedFacts(
  facts: unknown,
  label: string,
  opts: MesStatusProjectionOptions = {},
): ValidatedObservationSet {
  if (!Array.isArray(facts)) {
    statusFail(`${label} input must be an array of validated MES facts`);
  }
  const kindSet = new Set<string>(MES_FACT_KINDS as readonly string[]);
  const declared = declaredDerivedIdentities(opts.derivedRelations);
  // (S59-B-T01 / PO-S59-B-01; contracts §2.6.3 `durable-identity-post-exit-terminal-contract`)
  // The caller's ACTUAL durable read set. Durable membership of a member is
  // `fact_id` membership HERE — never a byte comparison against the declared
  // derived class. Absent ⇒ the caller carries no durable membership proof and
  // the admission-based classification below is kept byte-identically.
  const durableReadSet = opts.durableReadSet === undefined ? undefined : new Set<string>(opts.durableReadSet);
  const addressed = addressedFactIdentities(opts);
  const typed: MesFactEnvelope[] = [];
  const durableFactIds = new Set<string>();
  const carrierCohort: MesFactEnvelope[] = [];
  for (const fact of facts) {
    if (typeof fact !== 'object' || fact === null || Array.isArray(fact)) {
      statusFail(`${label} input facts must be envelope objects`);
    }
    const envelope = fact as MesFactEnvelope;
    // (S59-B-T01 / PO-S59-B-01) Durable identity is FACT IDENTITY: a member of
    // the caller's durable read set stays durable even when an Evidence view of
    // the same identity carries the SAME bytes (the retired byte proxy read that
    // overlap as "carrier", cost a retained terminal its exemption input and
    // turned the post-exit explicit address into AUTHORITY_GAP). A member that
    // is NOT in the read set is never durable, so an Evidence-only terminal keeps
    // its support obligation. `undefined` = no proof handed in: the pre-S59
    // admission-based classification applies unchanged.
    const inDurableReadSet = durableReadSet === undefined ? undefined : durableReadSet.has(envelope.fact_id);
    // (PO-S13-A-05) A member byte-identical to the explicitly declared
    // Evidence-derived relation class is the single relation owner's in-memory
    // relation carrier: it is admitted WITHOUT the durable envelope gate (it is
    // NOT a durable fact; owner ① never persists it). Its closed fact kind is
    // still checked, and the projection consumes only the closed relation shapes
    // it reads. Every other member passes the UNCHANGED durable envelope gate.
    if (declared !== undefined && declared.has(canonicalStringify(fact))) {
      const derivedKind = envelope.fact_kind;
      if (typeof derivedKind !== 'string' || !kindSet.has(derivedKind)) {
        statusFail(`${label} input fact has unknown fact_kind ${JSON.stringify(derivedKind)}`);
      }
      typed.push(envelope);
      // The byte overlap decides ADMISSION only, never durable identity.
      if (inDurableReadSet === true) durableFactIds.add(envelope.fact_id);
      // The observation's OWN bounded-read relation carrier: it counts for the
      // in-flight judgement (the address filter below only drops addressed ones).
      carrierCohort.push(envelope);
      continue;
    }
    try {
      validateMesFactEnvelope(fact);
    } catch (err) {
      if (err instanceof SchemaValidationError) {
        statusFail(`${label} input fact fails closed envelope validation: ${(err as Error).message}`);
      }
      throw err;
    }
    const kind = envelope.fact_kind;
    if (typeof kind !== 'string' || !kindSet.has(kind)) {
      statusFail(`${label} input fact has unknown fact_kind ${JSON.stringify(kind)}`);
    }
    typed.push(envelope);
    // An envelope-valid member OUTSIDE the caller's durable read set has no
    // durable membership proof: it is a carrier, never an exempted terminal.
    if (inDurableReadSet !== false) durableFactIds.add(envelope.fact_id);
    carrierCohort.push(envelope);
  }
  // (S58-A-T01 / PO-S58-A-01; contracts §2.3.2 ②) The PROVEN only-backtrack
  // source information: it may only ever describe a NON-durable member of this
  // input. A claimed identity that is not an admitted member, or that is
  // DURABLE, contradicts the assembly's own "other source wins" rule and is
  // therefore dropped — the strict obligation stays. The claim never adds a
  // member, never removes one and never changes which facts are visible.
  const claimedBacktrackOnly = opts.backtrackOnlyTerminalIds;
  const admittedIds = new Set<string>(typed.map((fact) => fact.fact_id));
  const backtrackOnlyTerminalIds = new Set<string>(
    (claimedBacktrackOnly ?? []).filter((factId) => admittedIds.has(factId) && !durableFactIds.has(factId)),
  );
  // (PO-S50-A-02) The in-flight context is decided on the observation's OWN
  // relation set: a member whose delivery cycle the address introduced (and the
  // durable side never names) is echo material only. ONE predicate, one cohort
  // question — the address never changes what counts as in-flight work.
  const own = opts.ownRelationCycles === undefined ? undefined : new Set(opts.ownRelationCycles);
  if (own === undefined) return { typed, carrierCohort, durableFactIds, backtrackOnlyTerminalIds };
  return {
    typed,
    carrierCohort: carrierCohort.filter((fact) => {
      const cycle = cycleOf(fact);
      return cycle === undefined || own.has(cycle);
    }),
    durableFactIds,
    backtrackOnlyTerminalIds,
  };
}

/**
 * Durable delivery-cycle identity of a fact (architecture
 * delivery-cycle-semantics "Field placement is closed"): plan-bound facts
 * carry the opaque ID INSIDE `plan_binding`; ONLY the `project_ready`
 * terminal carries it at the envelope TOP LEVEL. Legacy retained facts /
 * recovery_baseline facts carry none and stay history-only.
 */
function cycleOf(fact: MesFactEnvelope): string | undefined {
  if (fact.fact_kind === 'project_ready') {
    return fact.delivery_cycle_id;
  }
  return fact.plan_binding?.delivery_cycle_id;
}

/**
 * (S06-A-T01 / PO-S06-A-01) Durable-fact currentness observation per the
 * current-terminal-currentness-oracle (contracts §2.3 /
 * /entities/current-terminal-currentness-oracle; STATIC-30/31; E2E-23):
 * terminal validation precedes selection, then open_cycle_ids decide the
 * current cycle.
 *
 * Participating terminals are the cycle-bearing `project_ready` facts whose
 * delivery_cycle_id appears among the cycle-bearing PVR/PA planning bindings
 * (planning_verification_result / plan_acceptance with a closed
 * plan_binding.delivery_cycle_id). Every participating terminal's OWN
 * cycle-scoped accepted-stage support relation must exactly close, and the
 * participating succession chain must be one acyclic chain with a unique tip
 * (missing target / branch / directed cycle / repeated cycle / multiple tips
 * fail closed typed AUTHORITY_GAP). Foreign-cycle terminals (no planning
 * binding for their cycle in this store) and no-cycle legacy terminals are
 * history-only and NEVER poison selection (EC-2 / EC-5 / CV S05-C-cv-1).
 *
 * open_cycle_ids = cycle-bearing PVR/PA cycles with NO legal matching
 * terminal. Open determination depends ONLY on "no legal matching terminal",
 * never on accepted-stage support completeness — a cycle whose accepted-stage
 * supports all exist but that has no terminal stays OPEN (PRE_TERMINAL /
 * distinguishable pre-terminal STAGE_ACCEPTED). Exactly one open cycle is
 * current (open-cycle precedence); zero open cycles select the validated chain
 * tip (current legal PROJECT_READY); no cycle-bearing terminal means legacy
 * history only. Currentness never consults insertion order / fact ID ordering
 * / Git recency / filenames / Map / timestamp / actionToken / transport / a
 * second pointer (STATIC-30).
 */
interface CurrentnessObservation {
  /** Distinct delivery-cycle ids carried by cycle-bearing PVR/PA planning bindings. */
  readonly planningCycles: string[];
  /** Cycle-bearing project_ready whose delivery_cycle_id appears among planningCycles. */
  readonly participating: MesFactEnvelope[];
  /** open_cycle_ids: planningCycles with no legal matching participating terminal. */
  readonly openCycleIds: string[];
  /** Validated unique chain tip (zero open cycles) — the current legal PROJECT_READY terminal. */
  readonly tip?: MesFactEnvelope;
}

/**
 * (repair S57 Status Physics) The succession-graph candidate set of ONE
 * currentness pass.
 *
 * A terminal is a relation-basis candidate when it is a DURABLE member of the
 * pass, or when its conclusion identity is part of THIS observation (the
 * caller's exact address names it), or when the DURABLE set already terminates
 * the same delivery cycle (a provable identity conflict). Every other
 * cycle-bearing terminal is a bounded cycle-closure CARRIER — closure INPUT for
 * somebody else's closure, never a candidate (SR-S42-R5-01 / PO-S42-A-03).
 */
function successionCandidates(
  cycleTerminals: readonly MesFactEnvelope[],
  durableFactIds: ReadonlySet<string>,
  addressed: ReadonlySet<string> | undefined,
): readonly MesFactEnvelope[] {
  const durableTerminalCycles = new Set(
    cycleTerminals.filter((fact) => durableFactIds.has(fact.fact_id)).map((fact) => fact.delivery_cycle_id as string),
  );
  const byId = new Map(cycleTerminals.map((fact) => [fact.fact_id, fact] as const));
  const included = new Set<string>();
  const frontier: MesFactEnvelope[] = [];
  for (const fact of cycleTerminals) {
    const seed =
      durableFactIds.has(fact.fact_id) ||
      addressed?.has(fact.fact_id) === true ||
      durableTerminalCycles.has(fact.delivery_cycle_id as string);
    if (!seed) continue;
    included.add(fact.fact_id);
    frontier.push(fact);
  }
  // The candidate relation is CLOSED under the succession edges of the same
  // cycle-bearing set: a candidate's declared predecessor/successor is part of
  // the relation it must be able to resolve (an Evidence-only predecessor chain
  // of an addressed conclusion stays whole). Connectivity only — what may be
  // concluded about an edge is still the ONE graph owner's question below.
  while (frontier.length > 0) {
    const terminal = frontier.pop() as MesFactEnvelope;
    const ref = terminal.supersedes_project_ready_ref;
    if (typeof ref === 'string' && ref.length > 0) {
      const predecessor = byId.get(ref);
      if (predecessor !== undefined && !included.has(predecessor.fact_id)) {
        included.add(predecessor.fact_id);
        frontier.push(predecessor);
      }
    }
    for (const other of cycleTerminals) {
      if (other.supersedes_project_ready_ref !== terminal.fact_id) continue;
      if (included.has(other.fact_id)) continue;
      included.add(other.fact_id);
      frontier.push(other);
    }
  }
  return cycleTerminals.filter((fact) => included.has(fact.fact_id));
}

/**
 * (terminal post-exit read repair; contracts §2.6.3
 * `durable-identity-post-exit-terminal-contract` — the "退场后只读显式寻址"
 * clause, FR-008 / E2E-74 ①③) The READ-face post-exit exemption of ONE
 * Evidence-only terminal.
 *
 * All THREE conditions are required:
 *
 *   - EXPLICITLY ADDRESSED: the caller's own exact address names this terminal
 *     (`addressed`, i.e. `--evidence-basis` rebuilt it). The Authority's clause
 *     is the post-exit READ of the addressed conclusion; a terminal the
 *     observation merely carries (a bounded carrier, a locator-walked
 *     succession input) never reaches this rule, so the S58-A "proven source
 *     information" boundary and every carrier-read obligation stay as strict as
 *     before;
 *   - PROVEN NON-DURABLE: the caller handed a durable read set in and this
 *     terminal's `fact_id` is NOT a member of it (an Evidence-only conclusion,
 *     the shape an exact address rebuilds after the cycle's own working set left
 *     the active surface). Without a durable read set the caller carries no
 *     membership proof and the fully strict verdict stays;
 *   - RETIRED: the terminal is cycle-bearing and NO planned Stage of the
 *     terminal's OWN cycle still carries a stage-scoped Execute carrier
 *     (Work / Task / Result / Git) in the observed fact set — the SAME
 *     `WORKING_SET_EXECUTE_CARRIER_KINDS` + `plan_binding.delivery_cycle_id`
 *     judgement the retained-terminal exemption uses. If even ONE planned Stage
 *     is still on the active face the terminal keeps its FULL support-closure
 *     obligation (the anti-self-attestation leg: an in-flight cycle may never
 *     certify its own readiness through an Evidence view).
 *
 * Read projection only: the write faces (`semantic-event-terminal` support
 * pre-check, the `flow-evidence-publish` merged closure, and
 * `cycle.ts#retainedTerminalSupportExempt`'s `!durable.has(...)` gate) never
 * consult this predicate, and no Evidence archive / retirement history is read
 * here — the judgement is made over the facts this observation already holds.
 */
function retiredEvidenceOnlyTerminalExempt(
  terminal: MesFactEnvelope,
  facts: readonly MesFactEnvelope[],
  scope: MesSupportClosureScope | undefined,
  addressed: ReadonlySet<string> | undefined,
): boolean {
  const durable = scope?.durableFactIds;
  if (durable === undefined) return false;
  // The Authority's clause is the post-exit READ of the caller's OWN explicit
  // exact address (--evidence-basis): a terminal the observation knows for some
  // OTHER reason (a bounded carrier, a locator-walked succession input) is never
  // reached here — the S58-A "proven source information" boundary and every
  // carrier-read obligation stay exactly as strict as before.
  if (addressed === undefined || !addressed.has(terminal.fact_id)) return false;
  if (durable.has(terminal.fact_id)) return false;
  if (scope?.materializedIds?.has(terminal.fact_id) === true) return false;
  const cycle = terminal.delivery_cycle_id;
  if (typeof cycle !== 'string' || cycle.length === 0) return false;
  const planned = terminal.planned_stage_ids;
  if (!Array.isArray(planned) || planned.length === 0) return false;
  const plannedStages = new Set<string>(planned);
  for (const fact of facts) {
    if (!(WORKING_SET_EXECUTE_CARRIER_KINDS as readonly string[]).includes(fact.fact_kind)) continue;
    const stageId = fact.scope?.stage_id;
    if (typeof stageId !== 'string' || !plannedStages.has(stageId)) continue;
    if (fact.plan_binding?.delivery_cycle_id !== cycle) continue;
    return false;
  }
  return true;
}

/**
 * (terminal post-exit read repair; contracts §2.6.3) THE terminal relation
 * question of the READ face, asking the one owner for the shape this terminal
 * is actually in:
 *
 *   - a proven non-durable terminal whose planned Stages have all left the
 *     active face keeps its OWN structural relation only
 *     (`verifyProjectReadyPlanShapeError`) — the support closure is answered by
 *     the retirement rule, never by demanding a support the retirement defined
 *     away;
 *   - EVERY other terminal (not the caller's exact address, durable, freshly
 *     materialized, no durable scope handed in, still-in-flight cycle, legacy
 *     no-cycle shape) keeps the unchanged full oracle
 *     (`verifyProjectReadySupportError`), byte for byte.
 *     unchanged full oracle (`verifyProjectReadySupportError`), byte for byte.
 *
 * One rule, one place: the currentness closure loop and the terminal
 * projection both ask THIS function, so the two faces of one observation can
 * never disagree about the same terminal.
 */
function terminalSupportRelationError(
  terminal: MesFactEnvelope,
  facts: readonly MesFactEnvelope[],
  scope: MesSupportClosureScope | undefined,
  addressed: ReadonlySet<string> | undefined,
): string | undefined {
  if (retiredEvidenceOnlyTerminalExempt(terminal, facts, scope, addressed)) {
    return verifyProjectReadyPlanShapeError(terminal);
  }
  return verifyProjectReadySupportError(terminal, facts, scope);
}
function observeCurrentness(
  typed: readonly MesFactEnvelope[],
  scope?: MesSupportClosureScope,
  addressed?: ReadonlySet<string>,
  backtrackOnly?: ReadonlySet<string>,
): CurrentnessObservation {
  const planningSet = new Set<string>();
  for (const fact of typed) {
    if (fact.fact_kind !== 'planning_verification_result' && fact.fact_kind !== 'plan_acceptance') continue;
    const cycle = fact.plan_binding?.delivery_cycle_id;
    if (cycle !== undefined && cycle.length > 0) planningSet.add(cycle);
  }
  const planningCycles = [...planningSet];
  const cycleTerminals = typed.filter(
    (fact) =>
      fact.fact_kind === 'project_ready' &&
      typeof fact.delivery_cycle_id === 'string' &&
      fact.delivery_cycle_id.length > 0,
  );
  // (CV S06-A-cv-1 + cv-2) Terminal relation validation precedes selection:
  // every cycle-bearing terminal in the CHAIN DOMAIN (participating +
  // supersedes-connected predecessors/successors, or all cycle-bearing
  // terminals when none participates) must exactly close against its OWN
  // cycle-scoped accepted-stage supports — including a retained
  // legacy_cycle_anchor or legal chain tip whose cycle has no PVR/PA planning
  // binding. Disconnected cycle-bearing terminals that are neither
  // participating nor supersedes-connected stay history-only and NEVER enter
  // closure or chain validation (EC-2 / EC-5 / CV S05-C-cv-1 poisonFree).
  const participating = cycleTerminals.filter((fact) => planningSet.has(fact.delivery_cycle_id as string));
  const cycleTerminalById = new Map(cycleTerminals.map((fact) => [fact.fact_id, fact] as const));
  const inChain = new Set<string>(participating.map((fact) => fact.fact_id));
  const chainDomain: MesFactEnvelope[] = [...participating];
  let chainGrew = true;
  while (chainGrew) {
    chainGrew = false;
    for (const terminal of [...chainDomain]) {
      const ref = terminal.supersedes_project_ready_ref;
      if (typeof ref === 'string' && ref.length > 0) {
        const predecessor = cycleTerminalById.get(ref);
        if (predecessor !== undefined && !inChain.has(predecessor.fact_id)) {
          inChain.add(predecessor.fact_id);
          chainDomain.push(predecessor);
          chainGrew = true;
        }
      }
      for (const other of cycleTerminals) {
        if (other.supersedes_project_ready_ref === terminal.fact_id && !inChain.has(other.fact_id)) {
          inChain.add(other.fact_id);
          chainDomain.push(other);
          chainGrew = true;
        }
      }
    }
  }
  const effectiveChain = chainDomain.length > 0 ? chainDomain : [...cycleTerminals];
  // (CV S06-A-cv-2) Complete closure validation: EVERY terminal in the chain
  // domain must exactly close against its own cycle-scoped supports — not just
  // participating ones. A malformed connected anchor (in chainDomain via
  // supersedes) and a malformed lone cycle-bearing terminal (zero participating
  // → effectiveChain = all cycle-bearing) previously escaped closure validation.
  // (S58-A-T01 / PO-S58-A-01; contracts §2.3.2 ② + ⑦) A terminal the assembly read
  // ONLY through the Rule A locator walk is a succession relation INPUT: it is
  // not its own accepted-stage support-closure candidate (its Stage Evidence is
  // deliberately never read — ② forbids widening the read into a historical
  // Stage directory). Every other terminal keeps the unchanged obligation: a
  // durable, explicitly addressed, fact-derived-key, working-set-hint or
  // otherwise non-backtrack read terminal is still verified here, and a terminal
  // with no proven source information is never exempt. This changes NOTHING else:
  // the succession graph, candidate set, ambiguity cohorts and currentness
  // selection are untouched, and the only-backtrack terminals still have to pass
  // the succession / reference owners above and below.
  for (const terminal of effectiveChain) {
    if (backtrackOnly?.has(terminal.fact_id) === true) continue;
    // (terminal post-exit read repair; contracts §2.6.3) THE read-face terminal
    // relation question: a proven non-durable terminal whose planned Stages have
    // ALL left the active face keeps its OWN structural leg only (the support
    // closure is answered by the retirement rule), while every other terminal
    // keeps the unchanged full oracle. Never reached for a still-in-flight cycle.
    const closureError = terminalSupportRelationError(terminal, typed, scope, addressed);
    if (closureError !== undefined) {
      statusAuthorityGap(`cycle-bearing terminal ${JSON.stringify(terminal.fact_id)} relation is broken: ${closureError}`);
    }
  }
  // (CV S06-A-cv-3 + cv-4 + cv-5 + cv-6) Complete-graph validation covers
  // EVERY DURABLE cycle-bearing terminal — no history-only filter may exclude a
  // durable cycle-bearing terminal before validation. A legal (own
  // relation closes) INDEPENDENT cycle-bearing terminal disjoint from the
  // participating chain forms a second chain, a cycle-bearing terminal
  // carrying an explicit supersedes_project_ready_ref (null or exact ref)
  // is a NORMAL/submitted shape, and a malformed OMITTED-predecessor
  // cycle-bearing terminal — with NO own-cycle accepted-stage support cohort
  // (cv-5) or with a NON-EMPTY but non-closing own-cycle support cohort
  // (cv-6) — is a malformed/half-new submitted terminal: “A malformed or
  // half-new submitted terminal is not treated as history” (contracts §2.3)
  // and a legacy_cycle_anchor requires “its own support closure remains
  // valid” (architecture delivery-cycle-semantics). ALL of them enter the
  // complete graph validation: the whole set can never be one acyclic chain
  // with a unique tip → fail closed AUTHORITY_GAP (oracle Succession
  // relation: all cycle-bearing terminals in the resulting durable set must
  // form one acyclic chain). Only a NO-CYCLE legacy terminal (never present
  // in cycleTerminals) is history-only; a retained foreign-cycle cohort
  // stays legal only as a chain-connected predecessor whose own relation
  // closes, never as an invisible disjoint root.
  //
  // (repair S57 Status Physics / SR-S42-R5-01 + PO-S42-A-03 "carriers never
  // become candidates") The candidate set of this graph is the DURABLE
  // cycle-bearing terminals of the pass. A bounded cycle-closure CARRIER
  // terminal is an in-memory relation carrier (owner ① never persists it) that
  // only completes the closure INPUT of already-durable facts: its
  // `supersedes_project_ready_ref` may resolve into Evidence history this
  // observation never read, so treating it as a candidate makes a complete
  // chain look broken (`… does not resolve to a durable terminal in the
  // resulting set`, the S56 carrier face). Durable membership
  // (`ValidatedObservationSet.durableFactIds`) is the discriminator; a caller
  // that carries no scope holds no durable membership proof, so every
  // cycle-bearing terminal stays a candidate there (the strict behaviour).
  //
  // A non-durable terminal still belongs to the relation basis in exactly the
  // two shapes where its own conclusion identity is PART OF this observation
  // rather than closure history read for somebody else's closure:
  //   - the caller's ONE explicit exact address names it (`addressed`, the
  //     observed unit's own formal conclusion — PO-S50-A-02); its declared
  //     predecessor relation is then the subject of this read, so a missing
  //     predecessor must stay the succession refusal it always was;
  //   - the DURABLE set already terminates the SAME delivery cycle: "every
  //     cycle terminates exactly once" is then an identity conflict provable
  //     from durable facts alone, never a silent pick.
  // Every DURABLE cycle-bearing terminal keeps the complete validation below —
  // none is ever excluded, and the refusal text is unchanged.
  const durableTerminalIds = scope?.durableFactIds;
  const graphTerminals =
    durableTerminalIds === undefined
      ? cycleTerminals
      : successionCandidates(cycleTerminals, durableTerminalIds, addressed);
  if (graphTerminals.length > 0) {
    const graphError = verifyProjectReadySuccessionGraphError(graphTerminals);
    if (graphError !== undefined) {
      statusAuthorityGap(`cycle-bearing terminal succession is broken: ${graphError}`);
    }
  }
  const closedCycles = new Set(participating.map((fact) => fact.delivery_cycle_id as string));
  const openCycleIds = planningCycles.filter((cycle) => !closedCycles.has(cycle));
  let tip: MesFactEnvelope | undefined;
  // The chain tip is read off the WHOLE cycle-bearing set (durable ∪ carriers),
  // exactly as before: a legally CLOSED cycle whose terminal lives only in
  // published Evidence is a closed cycle here too (never PRE_TERMINAL, never
  // "multiple open"), so the candidate filter above never moves currentness.
  if (openCycleIds.length === 0 && cycleTerminals.length > 0) {
    const referenced = new Set(
      cycleTerminals
        .filter((fact) => typeof fact.supersedes_project_ready_ref === 'string')
        .map((fact) => fact.supersedes_project_ready_ref as string),
    );
    const tips = cycleTerminals.filter((fact) => !referenced.has(fact.fact_id));
    if (tips.length !== 1) {
      statusAuthorityGap('cycle-bearing terminals must form one acyclic chain with a unique tip');
    }
    tip = tips[0];
  }
  return { planningCycles, participating, openCycleIds, tip };
}

/**
 * (repair CV S50-A finding 3f91f1be / PO-S50-A-03) The ADDRESSED-ECHO currentness
 * discriminator of the Authority
 * (`.agents/contracts/brain/automation/runtime.md#/entities/status-projection-contract`):
 * the retained conclusion is only registered as CURRENT when NO work is in flight
 * and as HISTORICAL while the cycle's Execute working set is still on the active
 * face.
 *
 * The question is asked of the SAME carrier cohort `resolveCurrentCycle` uses for
 * the legal-idle verdict (`ValidatedObservationSet.carrierCohort`), so the echo can
 * never claim CURRENT for a store the same observation projects as in flight (nor
 * HISTORICAL for the idle shape). "Some candidate Stage of the cycle is not
 * accepted yet" is NOT the question: a LEGAL terminal requires every planned Stage
 * to be accepted, so asking it makes HISTORICAL unreachable for exactly the
 * pre-eviction shape (closed cycle + retained Execute carrier) the PO declares.
 */
function hasInFlightWorkSet(carrierCohort: readonly MesFactEnvelope[]): boolean {
  return hasStageScopedExecuteCarrier(carrierCohort);
}

/** Ascending canonical accepted-stage support ids bound to `cycle` (undefined = no-cycle cohort). */
function cycleScopedAcceptedStageIds(typed: readonly MesFactEnvelope[], cycle: string | undefined): string[] {
  return typed
    .filter(
      (fact) =>
        isDurableAcceptedStageSupport(fact) &&
        (fact.plan_binding?.delivery_cycle_id ?? undefined) === (cycle ?? undefined),
    )
    .map((fact) => fact.scope!.stage_id)
    .sort();
}

/**
 * (S06 post-recovery Authority update) The SINGLE ambiguity-cohort gate EVERY
 * closure / readiness-declaring projection must pass before it may declare
 * `exact_closure:true`, `CURRENT_PROJECT_READY`, `PRE_TERMINAL` support ids or a
 * terminal detail: the cycle's AMBIGUITY cohort (cycle-matched durable
 * accepted-stage supports minus the PROVABLY-superseded members) must not carry
 * a duplicate Stage ID. `cycle === undefined` denotes the no-cycle legacy cohort.
 *
 * It reuses the SHARED `duplicateAcceptedStageSupportError` single source
 * (`terminal.ts`) — which itself reuses the single canonical classification
 * source — so no projection can invent its own cohort rule and the write
 * boundary / read projections can never disagree.
 */
function assertUnambiguousCycleSupport(
  typed: readonly MesFactEnvelope[],
  cycle: string | undefined,
  scope?: MesSupportClosureScope,
): void {
  const duplicateSupportError = duplicateAcceptedStageSupportError(typed, cycle, scope);
  if (duplicateSupportError !== undefined) {
    statusAuthorityGap(duplicateSupportError);
  }
}

/**
 * (S49-C-T01 / PO-S49-C-04) The ONE legal idle working set
 * (.agents/contracts/brain/automation/rotation.md#/entities/mes-working-set-rotation):
 * no stage-scoped Execute carrier (Work / Task / Result / CV / Git), no open
 * cycle and no current terminal. The caller has already established the last
 * two facts from the currentness oracle; this predicate contributes ONLY the
 * Execute-carrier leg, so it can never re-open a cycle or re-derive currentness.
 *
 * `finding` / `finding_disposition` / `human_required_resolution` are
 * deliberately NOT Execute carriers: an unclosed HUMAN_REQUIRED condition must
 * stay observable in the idle observation instead of turning it into work.
 *
 * (S50-A-T01 / PO-S50-A-02, CV hl_mw4ai19s 反例) The input must be
 * `ValidatedObservationSet.carrierCohort`: durable facts plus the observation's
 * own bounded-read relation carriers, NEVER the members the caller's exact
 * address named (those are echo-only conclusions, not in-flight work). Both the
 * bare and the addressed observation use this SAME predicate and the SAME
 * cohort — the address only gates the echoed conclusion.
 */
function hasStageScopedExecuteCarrier(typed: readonly MesFactEnvelope[]): boolean {
  return typed.some((fact) => {
    if (!(WORKING_SET_EXECUTE_CARRIER_KINDS as readonly string[]).includes(fact.fact_kind)) return false;
    const stageId = fact.scope?.stage_id;
    return typeof stageId === 'string' && stageId.length > 0;
  });
}

/**
 * Resolve the unique current NORMAL cycle per the currentness oracle
 * (open-cycle precedence / validated chain tip).
 *
 * @returns the unique current cycle ID, or `null` for the ONE legal idle
 *   observation (no open cycle and no stage-scoped Execute carrier — even when
 *   a legal cycle-bearing terminal is retained).
 * @throws {MesStatusError} code `authority-gap` when no current cycle can be
 *   proven (multiple open cycles, broken chain, or non-idle legacy history).
 */
function resolveCurrentCycle(
  obs: CurrentnessObservation,
  opts: { currentCycleId?: string },
  /**
   * (S50-A-T01 / PO-S50-A-02) The carrier cohort of `typed`
   * (`ValidatedObservationSet.carrierCohort`): the Execute-carrier leg of the idle
   * question, identical for the address-free and the addressed observation.
   */
  carrierCohort: readonly MesFactEnvelope[],
): string | null {
  if (opts.currentCycleId !== undefined) {
    const pinned = opts.currentCycleId;
    if (pinned.length === 0) {
      statusAuthorityGap('current cycle id must be a non-empty opaque string');
    }
    // Cross-cycle check against OPEN cycles only: retained closed-cycle facts
    // are history-only and never poison the pinned observation.
    for (const cycle of obs.openCycleIds) {
      if (cycle !== pinned) {
        statusAuthorityGap(`cross-cycle durable facts: found open cycle ${JSON.stringify(cycle)} while observing current cycle ${JSON.stringify(pinned)}`);
      }
    }
    if (obs.openCycleIds.length === 0 && obs.tip !== undefined && obs.tip.delivery_cycle_id !== pinned) {
      statusAuthorityGap(`cross-cycle durable facts: chain tip cycle ${JSON.stringify(obs.tip.delivery_cycle_id)} while observing current cycle ${JSON.stringify(pinned)}`);
    }
    return pinned;
  }
  if (obs.openCycleIds.length === 1) return obs.openCycleIds[0];
  if (obs.openCycleIds.length > 1) {
    statusAuthorityGap(`cross-cycle durable facts: multiple open cycles present (${obs.openCycleIds.join(', ')}) — status cannot select the current cycle`);
  }
  // (S50-A-T01 / PO-S50-A-01) `status` projects only the CURRENT IN-FLIGHT
  // context: with no open cycle and NO stage-scoped Execute carrier the
  // observation is the ONE legal idle shape even when a legal cycle-bearing
  // terminal is retained on the active face. A retained terminal tip is a
  // formal conclusion, not in-flight work — it never re-opens a current cycle
  // by itself, and the terminal relation was already validated above (a
  // damaged / ambiguous / conflicting relation still fails closed typed
  // instead of being read as idle).
  if (!hasStageScopedExecuteCarrier(carrierCohort)) return null;
  if (obs.tip !== undefined) return obs.tip.delivery_cycle_id as string;
  statusAuthorityGap('no current NORMAL delivery cycle: no open cycle and no cycle-bearing terminal (legacy history only)');
}

/**
 * (S50-A-T01 / PO-S50-A-01 / PO-S21-C-01..03) The READ-RANGE cycle of the daily
 * observation selection.
 *
 * The PROJECTED current context is `resolveCurrentCycle` above: it is the legal
 * idle observation as soon as no stage-scoped Execute carrier remains, even when
 * a legal cycle-bearing terminal is still retained. The READ RANGE is a
 * different question — it decides which snapshot facts the daily read validates
 * at all — and must NEVER widen to the full snapshot merely because the working
 * set is empty: the last validated cycle's necessary-predecessor terminal graph,
 * its own-cycle support cohort and its unclosed anomalies are exactly what that
 * read keeps validating, and an EXCLUDED ordinary carrier of another cycle must
 * still never be parsed (S21-C / S37-A / S45-A read-cost and pollution
 * isolation).
 *
 * So this owner composes the SAME `observeCurrentness` currentness owner (no
 * second algorithm, no second pointer) and keeps its original range answer:
 * the unique open cycle, else the validated chain tip; `null` (full read) when
 * neither is provable. `resolveCurrentCycle` is not duplicated here — only the
 * range question is asked of the same observation.
 */
function resolveReadRangeCycle(typed: readonly MesFactEnvelope[]): string | null {
  const obs = observeCurrentness(typed);
  if (obs.openCycleIds.length === 1) return obs.openCycleIds[0];
  if (obs.openCycleIds.length > 1) return null;
  if (obs.tip !== undefined) return obs.tip.delivery_cycle_id as string;
  return null;
}

/**
 * (S19-A-T01 / PO-S19-A-01) Structural delivery-cycle identity of a RAW
 * (not-yet-validated) snapshot fact, per the closed field placement
 * (architecture delivery-cycle-semantics): plan-bound kinds carry the opaque ID
 * inside `plan_binding`; ONLY the `project_ready` terminal carries it at the
 * envelope top level. Legacy / no-cycle carriers carry none.
 */
function rawCycleIdOf(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (obj.fact_kind === 'project_ready') {
    return typeof obj.delivery_cycle_id === 'string' && obj.delivery_cycle_id.length > 0
      ? obj.delivery_cycle_id
      : undefined;
  }
  const binding = obj.plan_binding;
  if (typeof binding !== 'object' || binding === null || Array.isArray(binding)) return undefined;
  const cycle = (binding as Record<string, unknown>).delivery_cycle_id;
  return typeof cycle === 'string' && cycle.length > 0 ? cycle : undefined;
}

/**
 * (S50-A-T01 / PO-S50-A-02, CV hl_mw4ai19s 反例) The delivery-cycle identities the
 * observation's OWN, address-free relation set covers: the cycles its durable
 * facts name, plus the cycles the SAME scoped read's RAW metadata structurally
 * names (the `rawCycleIdOf` rule the selection itself uses — an excluded carrier
 * still ADDRESSES its cycle, it is never parsed as a fact).
 *
 * This is the cohort question of the in-flight context: a cycle an explicit exact
 * address introduces and this set does not cover is echo material only, so the
 * address can never create a current Stage. It is a pure structural read of the
 * same bounded metadata (`scopedMetadata`), never a directory scan, never a
 * second pointer and never a store write.
 */
export function observeOwnRelationCycles(
  rawMetadata: readonly unknown[] | undefined,
  durableFacts: readonly MesFactEnvelope[],
): readonly string[] {
  const cycles = new Set<string>();
  for (const fact of durableFacts) {
    const cycle = cycleOf(fact);
    if (cycle !== undefined) cycles.add(cycle);
  }
  for (const raw of rawMetadata ?? []) {
    const cycle = rawCycleIdOf(raw);
    if (cycle !== undefined) cycles.add(cycle);
  }
  return [...cycles].sort();
}

function rawFactIdOf(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const id = (raw as Record<string, unknown>).fact_id;
  return typeof id === 'string' && id.length > 0 ? id : undefined;
}

function rawFactKindOf(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const kind = (raw as Record<string, unknown>).fact_kind;
  return typeof kind === 'string' ? kind : undefined;
}
/** The Stage identity of a RAW fact (`scope.stage_id`), when present. */
function rawStageIdOf(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const scope = (raw as Record<string, unknown>).scope;
  if (typeof scope !== 'object' || scope === null || Array.isArray(scope)) return undefined;
  const stageId = (scope as Record<string, unknown>).stage_id;
  return typeof stageId === 'string' && stageId.length > 0 ? stageId : undefined;
}

/** The Slice identity of a RAW fact (`scope.slice_id`), when present. A
 * slice-scoped carrier is LANE-bound (it can bind a Work attempt); a
 * stage-only carrier (e.g. the legacy stage-scoped review `result`) is not. */
function rawSliceIdOf(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const scope = (raw as Record<string, unknown>).scope;
  if (typeof scope !== 'object' || scope === null || Array.isArray(scope)) return undefined;
  const sliceId = (scope as Record<string, unknown>).slice_id;
  return typeof sliceId === 'string' && sliceId.length > 0 ? sliceId : undefined;
}

function rawSupersedesTerminalRefOf(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const ref = (raw as Record<string, unknown>).supersedes_project_ready_ref;
  return typeof ref === 'string' && ref.length > 0 ? ref : undefined;
}

/** The Work-lineage chain edge of a RAW fact (`work.supersedes_work_ref`). */
function rawSupersedesWorkRefOf(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const ref = (raw as Record<string, unknown>).supersedes_work_ref;
  return typeof ref === 'string' && ref.length > 0 ? ref : undefined;
}

/**
 * (S19-A-T01 repair 2 / CV `recheck`) Is the Work-lineage predecessor proof of
 * the RETAINED carriers complete within the durable snapshot?
 *
 * `resolveWorkLineageTips` (the EXISTING lineage owner) fails closed when a Work
 * fact's `supersedes_work_ref` does not resolve in the set it is given, while the
 * projection still succeeds (`tipsRes.ok ? tipsRes.tips : []`) — so a narrowed
 * read set that drops a referenced predecessor would be silently inconsistent.
 * A predecessor that is excluded by the narrowing is NOT a problem (the
 * selection closure retains it), so only facts ABSENT from the snapshot count.
 */
function isWorkLineagePredecessorClosureComplete(
  rawFacts: readonly unknown[],
  excludedIds: ReadonlySet<string>,
): boolean {
  const byId = new Map<string, unknown>();
  for (const raw of rawFacts) {
    const id = rawFactIdOf(raw);
    if (id !== undefined && !byId.has(id)) byId.set(id, raw);
  }
  const pending: string[] = [];
  for (const raw of rawFacts) {
    const id = rawFactIdOf(raw);
    if (id !== undefined && excludedIds.has(id)) continue; // not retained by the narrowing
    if (rawFactKindOf(raw) !== 'work') continue;
    const ref = rawSupersedesWorkRefOf(raw);
    if (ref !== undefined) pending.push(ref);
  }
  const visited = new Set<string>();
  while (pending.length > 0) {
    const ref = pending.pop()!;
    if (visited.has(ref)) continue;
    visited.add(ref);
    const predecessor = byId.get(ref);
    if (predecessor === undefined) return false; // dangling edge → cannot complete
    const next = rawSupersedesWorkRefOf(predecessor);
    if (next !== undefined) pending.push(next);
  }
  return true;
}

/**
 * (S19-A-T01 repair / CV `WORKING_SET_SELECTION_LEAK`) Same-cycle EXECUTE
 * carrier kinds whose currentness is owned by the shared Current Operational
 * Basis. `plan_acceptance` / `planning_verification_result` (the accepted-Plan
 * generation cohort the succession chain and the HUMAN_REQUIRED origin
 * reconstruction need), `finding` / `finding_disposition` /
 * `human_required_resolution` (the arbitration / HUMAN_REQUIRED carriers, which
 * must stay readable even when their origin generation is superseded — only a
 * legal resolution closes a condition), and `stage` / `project_ready` /
 * `recovery_baseline` (closure / terminal / recovery evidence) are deliberately
 * NOT narrowed here.
 */

/**
 * The PROVABLY SUPERSEDED same-cycle execute carriers (non-necessary working-set
 * carriers), decided by the EXISTING currentness owners: the canonical
 * `classifyInvalidHistory` oracle composes the accepted-Plan generation tip
 * (`resolvePlanAcceptanceGenerationTips`), the Work lineage / direct-predecessor
 * tip (`resolveWorkLineageTips`) and the canonical acceptance relation, and its
 * `relation-superseded` class is exactly "provable succession provenance".
 *
 * Only the `relation-superseded` class is excluded: a misbound / unverifiable
 * carrier is NOT provably superseded and keeps its frozen authorizing semantics
 * (it still keeps its Stage in flight), so this narrowing never rewrites the
 * existing typo / fail-closed behaviour. No second currentness algorithm,
 * resolver, store, validator, schema field, durable pointer or Gate is added.
 */
function selectSupersededExecuteCarrierIds(
  cohortFacts: readonly MesFactEnvelope[],
  currentCycle: string,
): ReadonlySet<string> {
  const sameCycle = cohortFacts.filter((fact) => cycleOf(fact) === currentCycle);
  const basis = buildCurrentOperationalBasis(sameCycle);
  const superseded = new Set(basis.oracle.supersededFactIds);
  const carriers = new Set<string>();
  for (const fact of sameCycle) {
    if (!(WORKING_SET_EXECUTE_CARRIER_KINDS as readonly string[]).includes(fact.fact_kind)) continue;
    // Provable succession provenance (accepted-Plan generation tip / Work
    // lineage tip) AND not current under the shared current-operational basis
    // ("effective outcome"): a carrier that is still current is never dropped.
    if (!superseded.has(fact.fact_id) || basis.isCurrentOperationalFact(fact)) continue;
    carriers.add(fact.fact_id);
  }
  return carriers;
}
/**
 * (S26-A-T02 / PO-S26-A-04) Resolve the EXACT Work lineage that the shared
 * currentness owner needs in order to EXPLAIN a RETAINED fact bound to an
 * EXCLUDED, provably-superseded Work attempt, and return the carrier indexes +
 * fact ids to restore:
 *
 *   - the ORIGIN Work fact of the retained fact's `work_id` (the finding /
 *     disposition binds a Work-attempt id, so its origin attempt must come
 *     back into the read set for `classifyInvalidHistory` to classify it);
 *   - every SUCCESSOR that PROVES the supersession (walking
 *     `supersedes_work_ref` forward) — restoring only the origin without the
 *     superseding successor is the negative control: the origin then reads as a
 *     lone lineage tip and the retained finding is silently whitewashed back to
 *     current-authorizing history;
 *   - every necessary PREDECESSOR along `supersedes_work_ref` backwards.
 *
 * Returns `undefined` (fail-closed: the caller keeps the original FULL fallback
 * input with its multiplicity) when the structural identity cannot be exactly
 * resolved — a needed `work_id` whose origin Work is absent from the durable
 * snapshot (dangling even without a dangling `supersedes_work_ref` edge), a
 * `work_id` shared by several Work facts (non-unique resolution), or a
 * predecessor / successor edge that cannot be closed on the durable Work
 * facts. No second identity comparator and no new error code: the original
 * owners judge the unresolvable input exactly as before.
 */
function explainExcludedWorkLineages(
  rawFacts: readonly unknown[],
  indexById: ReadonlyMap<string, number>,
  needsExplanation: ReadonlySet<string>,
): { readonly ids: ReadonlySet<string>; readonly indexes: readonly number[] } | undefined {
  const originByWorkId = new Map<string, number>();
  for (let index = 0; index < rawFacts.length; index += 1) {
    if (rawFactKindOf(rawFacts[index]) !== 'work') continue;
    const workId = rawWorkIdOf(rawFacts[index]);
    if (workId === undefined || !needsExplanation.has(workId)) continue;
    if (originByWorkId.has(workId)) return undefined; // non-unique work_id resolution
    originByWorkId.set(workId, index);
  }
  for (const workId of needsExplanation) {
    if (!originByWorkId.has(workId)) return undefined; // retained fact's work_id finds no origin Work
  }
  const restoredIndexes = new Set<number>();
  const restoredIds = new Set<string>();
  const pending: number[] = [...originByWorkId.values()];
  while (pending.length > 0) {
    const index = pending.pop()!;
    if (restoredIndexes.has(index)) continue;
    restoredIndexes.add(index);
    const raw = rawFacts[index];
    const id = rawFactIdOf(raw);
    if (id !== undefined) restoredIds.add(id);
    const predecessorRef = rawSupersedesWorkRefOf(raw);
    if (predecessorRef !== undefined) {
      const target = indexById.get(predecessorRef);
      if (target === undefined || rawFactKindOf(rawFacts[target]) !== 'work') return undefined; // lineage cannot close
      pending.push(target);
    }
    let successors = 0;
    for (let other = 0; other < rawFacts.length; other += 1) {
      if (restoredIndexes.has(other)) continue;
      if (rawFactKindOf(rawFacts[other]) !== 'work') continue;
      const ref = rawSupersedesWorkRefOf(rawFacts[other]);
      if (ref !== undefined && id !== undefined && ref === id) {
        successors += 1;
        // Branching lineage: more than one successor claims the same
        // predecessor — no unique tip can be proven, so the FULL fallback
        // input stays with the original owners (`verifyWorkLineageGraphError`
        // rejects the same shape at the write boundary).
        if (successors > 1) return undefined;
        pending.push(other);
      }
    }
  }
  return { ids: restoredIds, indexes: [...restoredIndexes] };
}
/**
 * (S21-C-T01 / PO-S21-C-01..03) The three read-only, SAME-ALGORITHM working-set
 * read-scope counters (contracts §2.6「读取边界 / 成本可度量」): the total durable
 * fact count, the number of facts the SELECTION actually put through per-fact
 * envelope validation (the structurally retained set), and the finally selected
 * fact count. They are a pure derivation of the SAME selection — no durable
 * counter fact, no second store / metering system / credential / resident
 * report, and no admission gate derives from them.
 */
export interface MesWorkingSetReadScopeCounts {
  readonly total_facts: number;
  readonly attempted_facts: number;
  readonly selected_facts: number;
}

/** The daily observation read scope: the selected RAW facts plus its counters. */
export interface MesWorkingSetReadScope {
  readonly counts: MesWorkingSetReadScopeCounts;
  readonly selected: readonly unknown[];
}

function isWorkingSetExecuteCarrierKind(kind: string | undefined): boolean {
  return kind !== undefined && (WORKING_SET_EXECUTE_CARRIER_KINDS as readonly string[]).includes(kind);
}

/** The opaque `work_id` of a RAW fact (used only for the exclusion ambiguity guard). */
function rawWorkIdOf(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const workId = (raw as Record<string, unknown>).work_id;
  return typeof workId === 'string' && workId.length > 0 ? workId : undefined;
}

/**
 * (S19-A-T01 / PO-S19-A-01; repair: CV `WORKING_SET_SELECTION_LEAK`;
 * S21-C-T01 / PO-S21-C-01..03) The SINGLE working-set range-selection owner for
 * the daily observation read path. It is applied to the RAW snapshot facts at
 * READ TIME (before any envelope validation): only the selected facts are ever
 * parsed into validated envelopes by the store, so the daily observation's read
 * set IS the selection — never "read the whole snapshot then filter the output".
 *
 * The selection composes ONLY the existing currentness owners (no second
 * currentness algorithm / resolver / store / validator / Gate):
 *
 *   - `resolveCurrentCycle` over the structurally cycle-bearing cohort decides
 *     the unique current cycle;
 *   - the shared Current Operational Basis (`buildCurrentOperationalBasis` →
 *     the canonical `classifyInvalidHistory` oracle, which itself composes the
 *     accepted-Plan generation tip, the Work lineage tip and the canonical
 *     acceptance relation) decides which same-cycle EXECUTE carriers are
 *     PROVABLY SUPERSEDED and therefore not part of the working set;
 *   - the controlled recovery baseline (a necessary basis, never history);
 *   - the DURABLE TERMINAL GRAPH DOMAIN (S37-A-T01 / PO-S37-A-01..03): every
 *     cycle-bearing `project_ready` plus each of those terminals' OWN cycle's
 *     accepted-stage support cohort and the (stage, cycle) planning cohort that
 *     classifies those supports. An Evidence-only terminal is published AFTER
 *     this scoped read and merged in by the caller, so it is never a selected
 *     seed — but its `supersedes_project_ready_ref` names a durable predecessor
 *     and the existing succession / support owners validate the COMPLETE merged
 *     cycle-bearing terminal graph (a unique acyclic chain whose every member
 *     exactly closes against its own cycle's supports). The closed older cycles
 *     are therefore a NECESSARY PREDECESSOR closure of the current one, not old
 *     ordinary history. Retaining the whole graph domain (never only one legal
 *     predecessor chain) keeps the original branch / ring / multi-tip / missing
 *     target refusals intact, and retaining the COMPLETE own-cycle support
 *     cohort keeps extra / duplicate / misbound / superseded members visible
 *     instead of deleting witnesses into health. Ordinary EXECUTE carriers of a
 *     closed old cycle, no-cycle legacy carriers and unrelated Stages' planning
 *     cohorts are NOT pulled in.
 *
 * (S21-C-T01) The exclusion happens in TWO stages, so that ordinary carriers
 * unrelated to the current work / its necessary dependencies / its unclosed
 * anomalies are never validated at all:
 *
 *   Stage 1 — validate ONLY the non-EXECUTE carriers that carry a closed cycle
 *     identity (planning verification / acceptance, accepted-stage supports,
 *     terminals, finding / disposition / resolution, recovery basis). That
 *     cohort is everything the existing currentness owners consume, so the
 *     current cycle — and the completed old Stages of that cycle — are decided
 *     identically to the pre-change full cohort;
 *   Stage 2 — structurally exclude, by RAW identity only, the ordinary
 *     `work` / `task` / `result` / `git` carriers of (a) any OTHER cycle and
 *     (b) a COMPLETED old Stage of the current cycle, and validate only the
 *     retained set. Both classes are outside `当前工作集 + 必要前驱 +
 *     未闭合异常`, so no working-set member, necessary predecessor or unclosed
 *     anomaly is excluded, and the finally selected set (id + order) is
 *     unchanged.
 *
 * The exclusion is abandoned (FULL raw set returned, everything validated)
 * whenever it cannot be PROVEN safe: no provable unique current cycle
 * (legacy-only store / ambiguous currentness), or an excluded Work carrier that
 * is a superseded attempt of the lineage a retained fact is bound to. The
 * narrowing therefore never silently hides an ambiguity and never re-classifies
 * retained history.
 */
export function observeWorkingSetReadScope(rawFacts: readonly unknown[]): MesWorkingSetReadScope {
  if (!Array.isArray(rawFacts)) {
    return { counts: { total_facts: 0, attempted_facts: 0, selected_facts: 0 }, selected: [] };
  }
  const total = rawFacts.length;
  // Index-keyed envelope-validation cache: a retained fact is validated at MOST
  // once (Stage 1 facts are re-used in Stage 2), so `attempted_facts` is exactly
  // the number of facts the selection put through `validateMesFactEnvelope`.
  const validated = new Map<number, MesFactEnvelope | undefined>();
  const validateAt = (index: number): MesFactEnvelope | undefined => {
    if (validated.has(index)) return validated.get(index);
    let fact: MesFactEnvelope | undefined;
    try {
      fact = validateMesFactEnvelope(rawFacts[index]);
    } catch {
      // A non-working-set fact the envelope validator rejects is skipped here.
      // A rejected fact that structurally belongs to the resolved current cycle
      // is kept by the selection below, so the store's fail-closed validation
      // still rejects it (never silently narrowed away).
      fact = undefined;
    }
    validated.set(index, fact);
    return fact;
  };
  // No provable unique current cycle: keep the existing full-read behaviour.
  // The selection then IS the full raw set, so every fact is validated per fact
  // by the read path and all three counters equal the total fact count.
  const fullReadScope = (): MesWorkingSetReadScope => ({
    counts: { total_facts: total, attempted_facts: total, selected_facts: total },
    selected: rawFacts,
  });

  // ── Stage 1: structural currentness cohort (non-EXECUTE carriers only) ────
  // The existing currentness owners (open cycles / participating terminals /
  // accepted-stage support closure / succession graph / acceptance relation)
  // consume exactly these carriers; ordinary execute carriers never take part,
  // so leaving them out cannot change the resolved current cycle.
  const cohortFacts: MesFactEnvelope[] = [];
  for (let index = 0; index < total; index += 1) {
    const raw = rawFacts[index];
    if (rawCycleIdOf(raw) === undefined) continue;
    if (isWorkingSetExecuteCarrierKind(rawFactKindOf(raw))) continue;
    const fact = validateAt(index);
    if (fact !== undefined) cohortFacts.push(fact);
  }
  let currentCycle: string | null;
  try {
    currentCycle = resolveReadRangeCycle(cohortFacts);
  } catch {
    return fullReadScope();
  }
  // (S49-C-T01 / PO-S49-C-04 / PO-S21-C-03) The legal idle observation has no
  // current cycle to narrow against: keep the FULL raw read so every fact is
  // still validated and the counters keep their original meaning (a legacy-only
  // / idle store is NOT an `AUTHORITY_GAP` and no working-set member may be
  // silently dropped by an empty cohort).
  if (currentCycle === null) return fullReadScope();
  // (pointer-first repair / PO-S19-A-01..02: architecture 旧记录保持可读但不
  // 进入日常全局读取集合) Completed old-Stage detection — a Stage whose durable
  // accepted-stage support (`isDurableAcceptedStageSupport`, reusing the SAME
  // owner the projection composes for `acceptedStages`) is present in the
  // CURRENT cycle and NOT relation-invalid under the shared oracle is a
  // COMPLETED stage. Its ORDINARY carriers (work/task/result/git) are old
  // ordinary carriers: excluded in Stage 2, so they are never parsed/validated
  // on the daily read (E2E-48: real read set). The accepted-stage support
  // itself, the old Stage's PVR/PA, findings / finding_disposition /
  // human_required_resolution (unclosed HUMAN_REQUIRED incl. cross old Stage —
  // E2E-51), recovery_baseline and every necessary predecessor stay readable.
  const sameCycleCohort = cohortFacts.filter((fact) => cycleOf(fact) === currentCycle);
  const besidesOracle = classifyInvalidHistory(sameCycleCohort);
  const besidesNonAuthorizing = new Set<string>([...besidesOracle.invalidFactIds, ...besidesOracle.unverifiableFactIds]);
  const completedStageIds = new Set<string>();
  for (const fact of sameCycleCohort) {
    if (!isDurableAcceptedStageSupport(fact) || besidesNonAuthorizing.has(fact.fact_id)) continue;
    const stageId = fact.scope?.stage_id;
    if (stageId !== undefined) completedStageIds.add(stageId);
  }
  const byId = new Map<string, unknown>();
  const indexById = new Map<string, number>();
  for (let index = 0; index < total; index += 1) {
    const id = rawFactIdOf(rawFacts[index]);
    if (id !== undefined && !byId.has(id)) {
      byId.set(id, rawFacts[index]);
      indexById.set(id, index);
    }
  }
// (S26-A-T02 / Plan element 2) Structural identity multiplicity is checked
  // BEFORE any pruning: a duplicate raw `fact_id` keeps the FULL fallback input
  // (with its multiplicity) for the original validation owners — the selection
  // never first-match-narrows a duplicate away, and no second identity
  // comparator is introduced. (`indexById` above is first-match by design; it
  // is only consulted by the guarded lineage restoration below, which this gate
  // guarantees is never fed a duplicated identity.)
  const seenRawFactIds = new Set<string>();
  for (let index = 0; index < total; index += 1) {
    const id = rawFactIdOf(rawFacts[index]);
    if (id === undefined) continue;
    if (seenRawFactIds.has(id)) return fullReadScope();
    seenRawFactIds.add(id);
  }

  // ── Stage 2: structural exclusion BEFORE per-fact envelope validation ─────
  // (S21-C-T01 / PO-S21-C-02) Only RAW structural identity decides here; no
  // envelope is parsed for a carrier that is excluded, so a polluted old
  // ordinary carrier can neither block the daily read nor inflate the counters.
  const excludedIndexes = new Set<number>();
  for (let index = 0; index < total; index += 1) {
    const raw = rawFacts[index];
    if (!isWorkingSetExecuteCarrierKind(rawFactKindOf(raw))) continue;
    // (a) Another cycle — or a no-cycle legacy carrier — is never current work.
    if (rawCycleIdOf(raw) !== currentCycle) {
      excludedIndexes.add(index);
      continue;
    }
    // (b) A COMPLETED old Stage's ordinary carrier of the CURRENT cycle.
    const stageId = rawStageIdOf(raw);
    if (stageId !== undefined && completedStageIds.has(stageId)) excludedIndexes.add(index);
  }
  // (S32-A-T01 / E2E-59) The frozen history-gap classification — ONE
  // same-口径 entry over the raw input (`classifyFrozenHistoryGapIds`): the
  // FROZEN closed-set members that are still slice-scoped no-unique-Work
  // carriers. Computed once; consumed by the origins gate below. It can never
  // exceed the frozen closed set and never absorbs new orphans from a
  // changing snapshot.
  const frozenGapIds = classifyFrozenHistoryGapIds(rawFacts);
  // (S26-A-T02 / PO-S26-A-05) Retained facts that bind a REAL Work attempt
  // (execute carriers + the anomaly/arbitration kinds) must find EXACTLY ONE
  // origin Work fact in the whole durable snapshot BEFORE any narrowing
  // action: a work_id that resolves to no Work fact — or to several — cannot
  // be explained by any lineage restoration, so the FULL fallback input is
  // kept (with its multiplicity) for the original owners. Planning-cohort
  // (S26-A-T02 r3 / PO-S26-A-05) "Attempt-bound" is LANE-bound: ONLY a
  // slice-scoped carrier can bind a Work attempt of a lane. A stage-only
  // carrier — the legacy stage-scoped review `result` whose work_id is a
  // stage review lane id that has NO Work fact at all — carries no attempt
  // provenance, so this uniqueness guard must NOT apply to it (the frozen
  // S19-E-T01 obligation requires such a carrier to STAY selected, never to
  // drag the read into the full fallback). Planning-cohort facts (pvr /
  // plan_acceptance / accepted-stage support / terminal / recovery) likewise
  // carry plan refs (and the planning pseudo work_id 'w-plan'), never a Work
  // attempt.
  for (let index = 0; index < total; index += 1) {
    if (excludedIndexes.has(index)) continue;
    if (rawSliceIdOf(rawFacts[index]) === undefined) continue;
    const kind = rawFactKindOf(rawFacts[index]);
    if (
      kind !== 'work' &&
      kind !== 'task' &&
      kind !== 'result' &&
      kind !== 'git' &&
      kind !== 'finding' &&
      kind !== 'finding_disposition' &&
      kind !== 'human_required_resolution'
    ) {
      continue;
    }
    const workId = rawWorkIdOf(rawFacts[index]);
    if (workId === undefined) continue;
    let origins = 0;
    for (let other = 0; other < total; other += 1) {
      if (rawFactKindOf(rawFacts[other]) === 'work' && rawWorkIdOf(rawFacts[other]) === workId) origins += 1;
      if (origins > 1) return fullReadScope();
    }
    if (origins === 0) {
      // (S32-A-T01 / E2E-59) A FROZEN history-gap member (exact closed-set
      // identity, `classifyFrozenHistoryGapIds`) is an audit-only historical
      // carrier: it does not participate in the origins gate and its dangling
      // work_id alone never forces the full-read fallback. Current-cycle
      // carriers, non-frozen gaps and ambiguous origins keep the unchanged
      // fail-closed owners — no cross-cycle exemption, and the frozen set can
      // never grow at runtime.
      const gapId = rawFactIdOf(rawFacts[index]);
      if (gapId === undefined || !frozenGapIds.has(gapId)) return fullReadScope();
      continue;
    }
  }
  // (S26-A-T02 / PO-S26-A-05) Ambiguity guard over ALL Stage-2-excluded Work
  // carriers (not only a superseded-predecessor cohort): any RETAINED fact
  // bound to an excluded Work attempt needs its exact lineage restored so the
  // shared currentness owners explain it — origin + every successor proving
  // supersession + the necessary predecessors (`explainExcludedWorkLineages`,
  // fail-closed when the structural identity cannot be exactly closed). The
  // unrelated carriers of the completed old Stage stay excluded; retained
  // facts are never silently re-classified and never silently dropped.
  const excludedWorkIds = new Set<string>();
  for (let index = 0; index < total; index += 1) {
    if (!excludedIndexes.has(index)) continue;
    const workId = rawWorkIdOf(rawFacts[index]);
    if (workId !== undefined) excludedWorkIds.add(workId);
  }
  let explainedCarrierIds: ReadonlySet<string> | undefined;
  if (excludedWorkIds.size > 0) {
    const needsExplanation = new Set<string>();
    for (let index = 0; index < total; index += 1) {
      if (excludedIndexes.has(index)) continue;
      const workId = rawWorkIdOf(rawFacts[index]);
      if (workId === undefined || !excludedWorkIds.has(workId)) continue;
      // (S26-A-T02 r3 attempt-bound law — the SAME principle the origins gate
      // applies) ONLY a slice-scoped carrier binds a Work attempt of a lane:
      // a stage-only retained fact carries no attempt provenance, so its
      // sharing of an excluded carrier's review-lane work_id never demands a
      // lineage restoration. (S32-A-T01 / E2E-59) The frozen-gap
      // classification also runs through here: a FROZEN gap member's work_id
      // provably has NO Work fact anywhere (that is the gap condition), so it
      // can never demand a lineage restoration and never re-force the
      // full-read fallback through this path. Slice-scoped non-frozen
      // retained facts keep the unchanged owner.
      if (rawSliceIdOf(rawFacts[index]) === undefined) continue;
      const memberId = rawFactIdOf(rawFacts[index]);
      if (memberId === undefined || !frozenGapIds.has(memberId)) needsExplanation.add(workId);
    }
    if (needsExplanation.size > 0) {
      const explained = explainExcludedWorkLineages(rawFacts, indexById, needsExplanation);
      if (explained === undefined) return fullReadScope();
      explainedCarrierIds = explained.ids;
      for (const index of explained.indexes) excludedIndexes.delete(index);
    }
  }
  // Validate the retained set (Stage 1 results are re-used, never re-validated).
  const retainedFacts: MesFactEnvelope[] = [];
  for (let index = 0; index < total; index += 1) {
    if (excludedIndexes.has(index)) continue;
    const fact = validateAt(index);
    if (fact !== undefined) retainedFacts.push(fact);
  }
  // (S19-A-T01 repair / CV `WORKING_SET_SELECTION_LEAK`) Same-cycle execute
  // carriers PROVABLY superseded under the existing currentness owners are NOT
  // working-set members: they are dropped HERE, in the selection, so they never
  // leave `readScoped` (never an output-side filter). Only facts that passed
  // envelope validation can be excluded, so a rejected current-cycle fact still
  // reaches the store and still fails closed.
  // A retained carrier's referenced predecessors must stay readable (the
  // closure below restores them), and the returned set must be SELF-CONSISTENT
  // for the existing lineage owner: if a `supersedes_work_ref` edge cannot be
  // resolved from the durable snapshot at all (a shape the write boundary
  // rejects at persist time), no narrowing is applied, so the pre-repair
  // cycle-scoped selection is returned byte-identically instead of a set whose
  // lineage owner fails closed while the projection still succeeds.
  const sameCycleRetained = retainedFacts.filter((fact) => cycleOf(fact) === currentCycle);
  let supersededCarrierIds = selectSupersededExecuteCarrierIds(sameCycleRetained, currentCycle);
  if (supersededCarrierIds.size > 0 && !isWorkLineagePredecessorClosureComplete(rawFacts, supersededCarrierIds)) {
    supersededCarrierIds = new Set<string>();
  }
  const selected: unknown[] = [];
  const included = new Set<string>();
  const push = (raw: unknown): void => {
    selected.push(raw);
    const id = rawFactIdOf(raw);
    if (id !== undefined) included.add(id);
  };
  // (S37-A-T01 / PO-S37-A-01..03) The DURABLE TERMINAL GRAPH DOMAIN — the
  // necessary predecessor closure of a terminal that is merged in from Evidence
  // AFTER this scoped read (see the selector header). Structural identity only:
  // the graph domain is every cycle-bearing `project_ready` (never merely one
  // legal predecessor path, so a branch / ring / multi-tip / malformed member
  // can never be hidden by the narrowing), and the necessary support basis of
  // each such terminal is its OWN cycle's complete `stage` cohort plus the
  // (stage, cycle) planning cohort that classifies exactly those supports.
  const terminalCycleIds = new Set<string>();
  for (let index = 0; index < total; index += 1) {
    if (rawFactKindOf(rawFacts[index]) !== 'project_ready') continue;
    const cycle = rawCycleIdOf(rawFacts[index]);
    if (cycle !== undefined) terminalCycleIds.add(cycle);
  }
  const terminalSupportStagesByCycle = new Map<string, Set<string>>();
  if (terminalCycleIds.size > 0) {
    for (let index = 0; index < total; index += 1) {
      const raw = rawFacts[index];
      if (rawFactKindOf(raw) !== 'stage') continue;
      const cycle = rawCycleIdOf(raw);
      if (cycle === undefined || !terminalCycleIds.has(cycle)) continue;
      const stageId = rawStageIdOf(raw);
      if (stageId === undefined) continue;
      const stages = terminalSupportStagesByCycle.get(cycle);
      if (stages === undefined) terminalSupportStagesByCycle.set(cycle, new Set([stageId]));
      else stages.add(stageId);
    }
  }
  const isTerminalGraphDomainCarrier = (raw: unknown): boolean => {
    if (terminalCycleIds.size === 0) return false;
    const kind = rawFactKindOf(raw);
    if (kind === 'project_ready') return rawCycleIdOf(raw) !== undefined;
    const cycle = rawCycleIdOf(raw);
    if (cycle === undefined || !terminalCycleIds.has(cycle)) return false;
    if (kind === 'stage') return true;
    if (kind !== 'plan_acceptance' && kind !== 'planning_verification_result') return false;
    const stageId = rawStageIdOf(raw);
    return stageId !== undefined && terminalSupportStagesByCycle.get(cycle)?.has(stageId) === true;
  };
  for (const raw of rawFacts) {
    if (
      rawFactKindOf(raw) === 'recovery_baseline' ||
      rawCycleIdOf(raw) === currentCycle ||
      isTerminalGraphDomainCarrier(raw)
    ) {
      const id = rawFactIdOf(raw);
      // (S26-A-T02 / PO-S26-A-04) A lineage member restored to EXPLAIN
      // retained history is not "unrelated old history": it stays in the read
      // set even though it is a superseded carrier of a completed old Stage —
      // the shared oracle needs it to rebuild the exact classification
      // (dropping it here would whitewash the retained finding / disposition
      // back to current-authorizing history).
      const isExplained = explainedCarrierIds !== undefined && id !== undefined && explainedCarrierIds.has(id);
      // A validated, provably-superseded same-cycle execute carrier is not part
      // of the working set (a rejected fact never has a validated id, so it is
      // (S26-A-T02 / PO-S26-A-06) NO superseded-branch exemption is needed:
      // an explained lineage member is by construction a completed-old-Stage
      // carrier (Stage 2 excludes only other-cycle or completed-Stage
      // carriers, and other-cycle members never enter this push loop), so the
      // completed-Stage exemption directly below already keeps it — an
      // `&& !isExplained` on THIS line would be unreachable redundant code
      // (mutation-proven: removing it changes nothing).
      if (id !== undefined && supersededCarrierIds.has(id)) continue;
      // (pointer-first repair) A COMPLETED old Stage's ORDINARY carriers
      // (work/task/result/git) are old ordinary carriers — not working-set
      // members: excluded here so they are never parsed/validated on the
      // daily read (they stay readable via the full offline read).
      if (isWorkingSetExecuteCarrierKind(rawFactKindOf(raw))) {
// (kept) The completed-old-Stage exemption with the explained-member carve-out
        // must stay: dropping it drops the explained lineage (red, selected 9≠11).
        const stageId = rawStageIdOf(raw);
        if (stageId !== undefined && completedStageIds.has(stageId) && !isExplained) continue;
      }
      push(raw);
    }
  }
  // Necessary-predecessor closure (same technique as the terminal chain, now
  // also covering the Work-lineage chain): a retained carrier's referenced
  // predecessors must stay in the returned set, otherwise the EXISTING owners
  // (`resolveWorkLineageTips` / `verifyProjectReadySuccessionGraphError`) fail
  // closed on the returned set while the projection still succeeds.
  const pending: string[] = [];
  const enqueuePredecessors = (raw: unknown): void => {
    const kind = rawFactKindOf(raw);
    if (kind === 'work') {
      const ref = rawSupersedesWorkRefOf(raw);
      if (ref !== undefined) pending.push(ref);
      return;
    }
    if (kind === 'project_ready') {
      const ref = rawSupersedesTerminalRefOf(raw);
      if (ref !== undefined) pending.push(ref);
    }
  };
  for (const raw of [...selected]) enqueuePredecessors(raw);
  const resolvedRefs = new Set<string>();
  while (pending.length > 0) {
    const ref = pending.pop()!;
    if (resolvedRefs.has(ref)) continue;
    resolvedRefs.add(ref);
    const predecessor = byId.get(ref);
    if (predecessor === undefined) continue;
    if (!included.has(ref)) {
      push(predecessor);
      // A predecessor TERMINAL also brings its own cycle-scoped accepted-stage
      // supports (the projection must still resolve them); a predecessor WORK
      // fact brings only itself (its tasks are not part of the lineage proof).
      if (rawFactKindOf(predecessor) === 'project_ready') {
        const predecessorCycle = rawCycleIdOf(predecessor);
        if (predecessorCycle !== undefined) {
          for (const raw of rawFacts) {
            if (rawFactKindOf(raw) !== 'stage' || rawCycleIdOf(raw) !== predecessorCycle) continue;
            const id = rawFactIdOf(raw);
            if (id === undefined || included.has(id)) continue;
            push(raw);
          }
        }
      }
    }
    enqueuePredecessors(predecessor);
  }
  // The closure may restore a structurally EXCLUDED carrier (a referenced
  // predecessor). Whatever the selection returns IS the store's per-fact
  // validation range, so those facts are validated here too and counted.
  const selectedRaw = new Set<unknown>(selected);
  for (let index = 0; index < total; index += 1) {
    if (selectedRaw.has(rawFacts[index])) validateAt(index);
  }
  return {
    counts: { total_facts: total, attempted_facts: validated.size, selected_facts: selected.length },
    selected,
  };
}

/**
 * The working-set range selection itself: the `selected` half of
 * `observeWorkingSetReadScope` — the very same algorithm, never a second
 * projection (the counters and the selection can therefore not drift).
 */
export function selectWorkingSetRawFacts(rawFacts: readonly unknown[]): readonly unknown[] {
  return observeWorkingSetReadScope(rawFacts).selected;
}

/**
 * (S19-A-T01 / PO-S19-A-05) Read-side HUMAN_REQUIRED source-integrity guard.
 *
 * A current-cycle finding that carries an ACCEPTED `USER_DECISION_REQUIRED`
 * disposition whose origin generation / scope / trusted source cannot be
 * reconstructed would be silently dropped by the shared origin oracle. The
 * daily observation must NEVER report that as a healthy status: it fails closed
 * typed AUTHORITY_GAP instead of showing `ok=true` with no counter and no
 * explanation. Reuses the existing origin predicate and resolution-legality
 * oracle — no second HR judge / validator / field / Gate.
 */
function assertHumanRequiredSourceIntegrity(typed: readonly MesFactEnvelope[], currentCycle?: string): void {
  // (S50-A-T01 / PO-S50-A-01) The gate is OBSERVATION-INDEPENDENT: the idle
  // observation reports a PROJECT-scoped condition count, so `currentCycle` is
  // omitted there and every condition carrying a cycle is gated — a condition
  // whose origin does not reconstruct must never disappear into a healthy idle
  // zero either.
  const scopeLabel = currentCycle === undefined ? 'project-scoped' : 'current-cycle';
  const findings = typed.filter(
    (fact) => fact.fact_kind === 'finding' && (currentCycle === undefined || cycleOf(fact) === currentCycle),
  );
  if (findings.length === 0) return;
  const dispositions = typed.filter((fact) => fact.fact_kind === 'finding_disposition');
  const resolutions = typed.filter((fact) => fact.fact_kind === 'human_required_resolution');
  for (const finding of findings) {
    const claimed = dispositions.filter(
      (disposition) =>
        disposition.finding_ref === finding.fact_id &&
        disposition.finding_disposition === 'ACCEPTED' &&
        disposition.accepted_route_code === 'USER_DECISION_REQUIRED',
    );
    if (claimed.length === 0) continue;
    if (claimed.some((disposition) => isHistoricallyValidHumanRequiredOrigin(disposition, finding, typed))) continue;
    const closed = resolutions.some(
      (resolution) =>
        resolution.source_finding_ref === finding.fact_id &&
        resolveHumanRequiredResolutionLegalityError(resolution, typed) === undefined,
    );
    if (closed) continue;
    statusAuthorityGap(
      `HUMAN_REQUIRED condition source integrity: ${scopeLabel} finding ${JSON.stringify(finding.fact_id)} carries an ACCEPTED USER_DECISION_REQUIRED disposition (${claimed
        .map((disposition) => JSON.stringify(disposition.fact_id))
        .join(', ')}) whose origin generation / scope / trusted source does not resolve — the daily observation must not report a healthy status`,
    );
  }
}

/**
 * (S98-A-T01 / PO-S98-A-01, PO-S98-A-02; `tech-spec/contracts.md` §2.3「S98 台账 1.3」增量 /
 * §2.3.2 ⑩; ADR-078) The closed, projection-only CAUSE annotation of a PRE-CYCLE
 * `plan_candidate` observation.
 *
 * A (stage, cycle) pair is named ONLY by the §2.3.2 ④ sources — a durable fact
 * carrying BOTH a canonical Stage scope and a delivery-cycle binding, or the
 * caller's own `--evidence-basis` exact address. `cycle_anchor` carries neither
 * (no scope, no plan binding), so it never names a pair; the PRE-CYCLE window
 * (`cycle_id: null`, no `phase`) therefore cannot prove whether unnamed PVR/PA
 * Evidence exists, and the three Planning states are observationally identical
 * there. This annotation says exactly that and names the ONE trusted review
 * path. It is present IFF the value rides the pre-cycle shape: the in-cycle
 * freshness fallback (pair named, PVR stale) never carries it.
 *
 * Projection-only: no durable fact kind / MES schema field / durable pointer /
 * fifth observation class; human / JSON / detail carry the SAME cause.
 */
export interface MesPlanningWindowCause {
  /** The ONE closed cause token: the merged read set names no (stage, cycle) pair. */
  readonly cause: MesPlanningWindowCauseCode;
  /** The `--evidence-basis` review pointer of this pair's trusted value ladder. */
  readonly review: string;
}

/** The closed cause-token set of the pre-cycle `plan_candidate` annotation (one value). */
export type MesPlanningWindowCauseCode = 'read_set_pair_not_named';

/** The ONE closed cause token of the pre-cycle `plan_candidate` annotation. */
export const PLANNING_WINDOW_CAUSE_PAIR_NOT_NAMED: MesPlanningWindowCauseCode = 'read_set_pair_not_named';

/** The ONE `--evidence-basis` review pointer that can resolve the pre-cycle boundary. */
export const PLANNING_WINDOW_REVIEW_POINTER =
  'proofloop status --evidence-basis <closed exact-ref JSON of a published Planning Evidence unit naming this (stage, cycle)>';

/** The immutable pre-cycle cause annotation (projection-only, never durable). */
export const PRE_CYCLE_PLANNING_WINDOW_CAUSE: MesPlanningWindowCause = Object.freeze({
  cause: PLANNING_WINDOW_CAUSE_PAIR_NOT_NAMED,
  review: PLANNING_WINDOW_REVIEW_POINTER,
});

/** The human rendering of ONE cause annotation (the SAME two lines in every human form). */
export function formatPlanningWindowCause(cause: MesPlanningWindowCause | undefined): string[] {
  if (cause === undefined) return [];
  return [`planning_cause=${cause.cause}`, `planning_review=${cause.review}`];
}

/**
 * Cycle-filtered status currentness (S05-C-T01 / PO-S05-C-01).
 *
 * Derives the current scope / phase of the current NORMAL
 * delivery cycle from the DURABLE MES facts alone (mes.md status 一级视图,
 * .agents/contracts/brain/automation/runtime.md#/entities/status-projection-contract, architecture delivery-cycle-semantics "Current phase is
 * cycle-filtered"):
 *
 *   1. the unique current cycle is the opaque delivery_cycle_id shared by
 *      the cycle's plan-bound facts (`project_ready` carries it top-level);
 *   2. the current Stage is the UNIQUE same-cycle in-flight candidate — a
 *      same-cycle stage-scoped planning binding or downstream fact whose
 *      stage has NO same-cycle accepted-stage support (zero / multiple /
 *      cross-cycle / no stage provenance fail closed typed AUTHORITY_GAP);
 *   3. the phase is derived from the same-cycle scope shapes: stage-only
 *      Review work/result/finding → REVIEW; task or slice/task-scoped
 *      execution facts → EXECUTE; otherwise the current planning binding
 *      → PLANNING. The `task` fact participates in the current-scope
 *      candidate.
 *
 * The projection is read-only, deterministic, Plan-independent, emits NO
 * next action / route / reasoning (HP-001 / HP-007 / STATIC-05) and never
 * infers the current Stage from Map, filenames, Git ordering, insertion
 * order or opaque refs (STATIC-30). Legacy retained facts (no cycle
 * field) stay history-only and never participate.
 *
 * @throws {MesStatusError} on any fail-closed input; code `authority-gap`
 *   when the current-cycle observation path cannot be proven.
 */
export interface MesCycleFilteredStatus {
  /**
   * The unique opaque current delivery-cycle ID, or `null` for the ONE legal
   * idle observation (S49-C-T01 / PO-S49-C-04): no Execute working set, no
   * open cycle and no cycle-bearing terminal. `null` iff idle — a non-idle
   * observation always carries a non-empty string (never `''` / `'-'`).
   */
  readonly cycle_id: string | null;
  /**
   * Observation shape. `stage-scoped` (default, omitted field) carries the
   * per-Stage tuple below; `between-stage` is the legal Stage-to-Stage
   * Rolling-Wave boundary of an OPEN cycle (no unique in-flight Stage, PROVES
   * PRE_TERMINAL) and carries `accepted_stage_support_ids` instead of a Stage
   * tuple; `cycle-closed` is the CLOSED current cycle whose validated terminal
   * is the unique chain tip (every candidate Stage accepted, current legal
   * state `PROJECT_READY`) and likewise carries `accepted_stage_support_ids`
   * plus the projection-only `CURRENT_PROJECT_READY` terminal adjunct.
   */
  readonly observation?: 'stage-scoped' | 'between-stage' | 'cycle-closed';
  /** Current in-flight Stage (`^S\d+$`) — present iff stage-scoped. */
  readonly scope?: string;
  /** Cycle-filtered per-stage phase: PLANNING / EXECUTE / REVIEW / STAGE_ACCEPTED. */
  readonly phase?: MesStatusPhase;
  /** Ascending canonical accepted-stage support ids (between-Stage observation only). */
  /** Ascending canonical accepted-stage support ids (between-Stage observation only). */
  readonly accepted_stage_support_ids?: string[];
  /**
   * (M2-1B / Change F) Sparse L1 anomaly counters DERIVED from the durable
   * (M2-1B / Change F) Sparse L1 anomaly counters DERIVED from the durable
   * facts: stage-local `blocked` / `cleanup` / `finding` / `replan` over the
   * current Stage's same-cycle current-attempt facts, merged with the
   * CYCLE-level `human_required` (distinct OPEN Finding count over the FULL
   * current-cycle facts — Reviewer Finding 2: an unrelated in-flight Stage
   * must never hide an open condition), so every public observation
   * (stage-scoped / STAGE_ACCEPTED / between-stage) carries it. Never read
   * from the seed tuple; `repair` / `recovery` are intentionally not
   * implemented (their durable closing predicates are not closed — a missing
   * key means "no authorized projection", NOT zero). Zero counters are
   * omitted.
   */
  readonly counters?: Readonly<Partial<Record<MesAnomalyCounterKey, number>>>;
  /**
   * (S82-A-T01 / PO-S82-A-02..A-06) The C3 Planning-window value of this
   * cycle-filtered observation (`plan_candidate` / `verified` / `accepted`).
   *
   * Present only while the observed Stage's Planning window is open. In the
   * pre-cycle shape the value rides a Stage attribution with `cycle_id: null`
   * (the cycle has not been materialized by a cycle-bearing fact yet) and NO
   * `phase`; once a PVR/PA materializes the cycle the same value rides the
   * stage-scoped `PLANNING` tuple.
   */
  readonly planning?: MesPlanningWindowValue;

  /**
   * (S98-A-T01 / PO-S98-A-01, PO-S98-A-02) The projection-only CAUSE of a
   * PRE-CYCLE `plan_candidate` observation: the merged read set names no
   * (stage, cycle) pair for this Stage's window, so PVR/PA existence is
   * undecidable here and `--evidence-basis` is the ONE review path. Present IFF
   * the value rides the pre-cycle shape (`cycle_id: null`, no `phase`); the
   * in-cycle freshness fallback never carries it (no durable field / fact kind).
   */
  readonly planning_cause?: MesPlanningWindowCause;
}

/**
 * (S50-A-T01 / PO-S50-A-01 / PO-S50-A-02) The in-flight frontier of ONE cycle: the
 * same-cycle candidate Stages that carry no AUTHORIZING accepted-stage support
 * (a relation-invalid / relation-unverifiable support closes nothing).
 *
 * It is the ONE predicate behind the "exactly one in-flight Stage" rule: the
 * Stage-scoped projection asks it for the current cycle, and the legal idle
 * observation asks it for the retained terminal's cycle — an ambient ambiguous
 * frontier (two or more unaccepted Stages) is a typed `AUTHORITY_GAP` in both
 * observations instead of being hidden by the idle short-circuit.
 */
function inFlightStagesOf(
  typed: readonly MesFactEnvelope[],
  cycle: string,
  nonAuthorizingGroups: readonly (readonly string[])[],
): { readonly candidateStages: readonly string[]; readonly acceptedStages: ReadonlySet<string>; readonly inFlight: readonly string[] } {
  const nonAuthorizingIds = new Set<string>(nonAuthorizingGroups.flat());
  const candidateStages = new Set<string>();
  for (const fact of typed) {
    if (cycleOf(fact) !== cycle || fact.fact_kind === 'project_ready') continue;
    const stageId = fact.scope?.stage_id;
    if (typeof stageId === 'string' && stageId.length > 0) candidateStages.add(stageId);
  }
  const acceptedStages = new Set<string>();
  for (const fact of typed) {
    if (!isDurableAcceptedStageSupport(fact)) continue;
    if (fact.plan_binding?.delivery_cycle_id !== cycle) continue;
    if (nonAuthorizingIds.has(fact.fact_id)) continue;
    const stageId = fact.scope?.stage_id;
    if (typeof stageId === 'string' && stageId.length > 0) acceptedStages.add(stageId);
  }
  return {
    candidateStages: [...candidateStages].sort(),
    acceptedStages,
    inFlight: [...candidateStages].filter((stage) => !acceptedStages.has(stage)).sort(),
  };
}

// ---------------------------------------------------------------------------
// (S82-A-T01) C3 Planning window — the ONE anchor + value projection
// ---------------------------------------------------------------------------

/**
 * The C3 Planning-window anchor of one observation, or `undefined` when the
 * window is closed / never opened (no Map at HEAD, no stage plan content write,
 * or the anchoring plan path left the tracked tree through succession/archive).
 *
 * A DAMAGED anchor shape is the existing typed `AUTHORITY_GAP` family: the
 * observation never picks a value, never falls back to the newest neighbour and
 * never reports damage as idle.
 */
function planningWindowAnchor(opts: MesStatusProjectionOptions): PlanningWindowAnchor | undefined {
  const resolved = resolvePlanningWindowAnchor(opts.planningWindowGit);
  if (resolved.kind === 'damaged') {
    statusAuthorityGap(`Planning window anchor shape is damaged: ${resolved.reason}`);
  }
  return resolved.kind === 'anchor' ? resolved.anchor : undefined;
}

/**
 * The ONE C3 value predicate (`按在场最强事实取值`):
 *
 *   `accepted`      — a Plan acceptance of the observed (stage, cycle) is the
 *                     unique tip of its succession chain (a multi-tip / broken
 *                     chain is the existing typed `AUTHORITY_GAP`);
 *   `verified`      — a CURRENT FRESH candidate PVR is present: its
 *                     `candidate_plan_ref` is exactly the candidate's plan path,
 *                     it carries no accepted ref, and its `git_basis.head` IS the
 *                     current candidate boundary commit;
 *   `plan_candidate`— otherwise the anchor alone (a stale PVR — its head is a
 *                     plan content write but not the boundary commit — falls
 *                     back here; that is freshness, not ambiguity).
 *
 * A candidate PVR whose `git_basis.head` is NOT a stage plan content-write
 * commit at all is shape damage (typed `AUTHORITY_GAP`), never a silent
 * "stale" and never a projected `verified`.
 */
function projectPlanningWindowValue(
  typed: readonly MesFactEnvelope[],
  anchor: PlanningWindowAnchor,
  stageId: string,
  cycleId: string,
  opts: MesStatusProjectionOptions,
): MesPlanningWindowValue {
  const planFacts = typed.filter(
    (fact) =>
      fact.scope?.stage_id === stageId &&
      cycleOf(fact) === cycleId &&
      (fact.fact_kind === 'plan_acceptance' || fact.fact_kind === 'planning_verification_result'),
  );
  const paTips = resolvePlanAcceptanceGenerationTips(planFacts.filter((fact) => fact.fact_kind === 'plan_acceptance'));
  if (!paTips.ok) {
    statusAuthorityGap(
      `Planning window accepted-Plan succession is ambiguous for ${stageId}/${cycleId}: ${paTips.error}`,
    );
  }
  if (paTips.tips.length === 1) return 'accepted';
  // (S82-A repair R1 / PO-S82-A-04; CV R1 counterexample) The DAMAGE check runs
  // over EVERY candidate-stage PVR of the window read set BEFORE any
  // `candidate_plan_ref` filter: a PVR whose `git_basis.head` is not a stage plan
  // content-write commit is shape damage whatever plan path it claims, so a PVR
  // naming a FOREIGN plan ref can never skip the check and project
  // `plan_candidate`. Staleness on the SAME path stays a freshness matter (its
  // head IS a content write, just not the current boundary) and still falls back
  // to `plan_candidate` after the loop.
  let fresh = false;
  for (const fact of planFacts) {
    if (fact.fact_kind !== 'planning_verification_result') continue;
    if (fact.plan_binding?.binding_stage !== 'candidate') continue;
    const head = fact.git_basis?.head;
    if (!isPlanContentWriteCommit(opts.planningWindowGit, head)) {
      statusAuthorityGap(
        `Planning window anchor shape is damaged: candidate PVR ${JSON.stringify(fact.fact_id)} carries git_basis.head ${JSON.stringify(head)}, which is not a stage plan content-write commit`,
      );
    }
    if (fact.plan_binding.candidate_plan_ref !== anchor.plan_ref) continue;
    if (head === anchor.commit) fresh = true;
  }
  if (fresh) return 'verified';
  return 'plan_candidate';
}

/**
 * The PRE-EXECUTE half of the C3 window — what `status` observes when the
 * current-cycle predicate resolves NO in-flight Stage.
 *
 *   `undefined`      — no anchor, or the window is closed: the caller keeps the
 *                      unchanged legal idle observation.
 *   pre-cycle shape  — the anchor's Stage, `cycle_id: null` and NO `phase`: no
 *                      cycle-bearing fact has materialized the cycle yet, so the
 *                      value is `plan_candidate` and the Stage attribution comes
 *                      from the candidate commit's exact plan path.
 *   planning tuple   — the anchor Stage's PVR/PA materialized an OPEN cycle: the
 *                      stage-scoped `PLANNING` tuple, with the cycle-level
 *                      `human_required` counter merged exactly as every other
 *                      stage-scoped observation does.
 */
function projectPlanningWindowBeforeExecute(
  typed: readonly MesFactEnvelope[],
  openCycleIds: readonly string[],
  opts: MesStatusProjectionOptions,
): MesCycleFilteredStatus | undefined {
  const anchor = planningWindowAnchor(opts);
  if (anchor === undefined) return undefined;
  const attributed = new Set<string>();
  for (const fact of typed) {
    if (fact.fact_kind !== 'plan_acceptance' && fact.fact_kind !== 'planning_verification_result') continue;
    if (fact.scope?.stage_id !== anchor.stage_id) continue;
    const cycle = fact.plan_binding?.delivery_cycle_id;
    if (typeof cycle === 'string' && cycle.length > 0) attributed.add(cycle);
  }
  if (attributed.size > 1) {
    statusAuthorityGap(
      `Planning window stage ${anchor.stage_id} carries more than one delivery cycle (${[...attributed]
        .sort()
        .join(', ')}) — the cycle attribution is ambiguous`,
    );
  }
  const [attributedCycle] = [...attributed];
  if (attributedCycle !== undefined) {
    // A Planning cycle only materializes (and only stays the observed window)
    // while it is OPEN; a closed cycle is history and never re-projects.
    if (!openCycleIds.includes(attributedCycle)) return undefined;
    assertHumanRequiredSourceIntegrity(typed, attributedCycle);
    const cycleFacts = typed.filter(
      (fact) => cycleOf(fact) === attributedCycle && fact.fact_kind !== 'project_ready',
    );
    const cycleHumanRequired = countOpenHumanRequiredFindings(cycleFacts, attributedCycle);
    return {
      cycle_id: attributedCycle,
      scope: anchor.stage_id,
      phase: 'PLANNING',
      planning: projectPlanningWindowValue(typed, anchor, anchor.stage_id, attributedCycle, opts),
      ...(cycleHumanRequired > 0 ? { counters: { human_required: cycleHumanRequired } } : {}),
    };
  }
  // No cycle-bearing Planning fact of the anchor Stage: only a genuinely
  // pre-cycle store (no open cycle at all) may carry the pre-cycle shape — an
  // OPEN cycle of another Stage is the observation object, never replaced by a
  // second planning observation for this anchor.
  if (openCycleIds.length > 0) return undefined;
  return {
    cycle_id: null,
    scope: anchor.stage_id,
    planning: 'plan_candidate',
    // (S98-A-T01 / PO-S98-A-01, PO-S98-A-02) The pre-cycle window carries its
    // projection-only cause annotation + `--evidence-basis` review pointer, so
    // the three Planning states are NOT read as a "no PVR/PA" conclusion.
    planning_cause: PRE_CYCLE_PLANNING_WINDOW_CAUSE,
  };
}

/**
 * The in-cycle half of the C3 window: the value of the observed Stage when the
 * existing phase predicate already resolved it as `PLANNING` (no execute-scope
 * fact and no accepted-stage support of that Stage ⇒ the window is open and the
 * anchor must belong to that same Stage).
 */
function projectPlanningWindowForStage(
  typed: readonly MesFactEnvelope[],
  stageId: string,
  cycleId: string,
  opts: MesStatusProjectionOptions,
): MesPlanningWindowValue | undefined {
  const anchor = planningWindowAnchor(opts);
  if (anchor === undefined || anchor.stage_id !== stageId) return undefined;
  return projectPlanningWindowValue(typed, anchor, stageId, cycleId, opts);
}

/**
 * (S107 repair — ONE oracle source) The cycle-filtered status projection TOGETHER
 * with the ONE canonical classification it consumed for its own relation
 * (`classifyInvalidHistory` over the SAME validated fact set). A read assembly
 * that needs that cohort as well (the `work-item` old-generation lane token)
 * consumes this result instead of classifying the SAME fact set a second time.
 * It is the SAME oracle, the SAME fact set and the SAME projection options — the
 * status itself is byte-identical to `projectCycleFilteredStatus`.
 */
export interface MesCycleFilteredStatusObservation {
  readonly status: MesCycleFilteredStatus;
  readonly oracle: MesInvalidHistoryClassification;
}

export function projectCycleFilteredStatus(
  facts: unknown,
  opts: MesStatusProjectionOptions = {},
): MesCycleFilteredStatus {
  return projectCycleFilteredStatusOf(expectValidatedFacts(facts, 'cycle-filtered status', opts), opts);
}

export function projectCycleFilteredStatusWithOracle(
  facts: unknown,
  opts: MesStatusProjectionOptions = {},
): MesCycleFilteredStatusObservation {
  const validated = expectValidatedFacts(facts, 'cycle-filtered status', opts);
  const oracle = classifyInvalidHistory(validated.typed);
  return { status: projectCycleFilteredStatusOf(validated, opts, oracle), oracle };
}

function projectCycleFilteredStatusOf(
  validated: ValidatedObservationSet,
  opts: MesStatusProjectionOptions,
  canonicalOracle?: MesInvalidHistoryClassification,
): MesCycleFilteredStatus {
  const { typed, carrierCohort, durableFactIds, backtrackOnlyTerminalIds } = validated;
  const supportScope = createSupportClosureScope({ durableFactIds });
  // (PO-S50-A-02) The in-flight context is decided on the carrier cohort, over the
  // SAME single currentness observation the idle validation below reuses.
  const currentness = observeCurrentness(typed, supportScope, addressedFactIdentities(opts), backtrackOnlyTerminalIds);
  const currentCycle = resolveCurrentCycle(currentness, opts, carrierCohort);
  if (currentCycle === null) {
    // (S95-A-T01 / PO-S95-A-01; contracts §1.9「CLI 注册」) The Stage selector is
    // addressing only, checked against THIS cycle's trusted relation before any
    // projection. An observation with no current cycle / in-flight Stage has no
    // relation to check it against — the address must then fail closed with a
    // NAMED typed reason instead of being silently dropped into a generic idle /
    // planning answer the caller could read as an answer about the named Stage.
    // The BARE read is untouched: addressing never turns legal idle into an error.
    if (opts.addressedStageId !== undefined) {
      statusAuthorityGap(
        `stage selector ${JSON.stringify(opts.addressedStageId)} cannot be proven: this observation has no current delivery cycle / in-flight Stage to check the address against (idle / pre-cycle planning observation); the selector is addressing only — never a caller-supplied Slice set, fact, Plan graph, basis or impact; read: tech-spec/contracts.md#/entities/mes-active-handoff-contract §1.9`,
      );
    }
    // (S50-A-T01 / PO-S50-A-01 / PO-S50-A-02) The idle short-circuit must never
    // hide an AMBIENT ambiguous frontier: a retained terminal's cycle whose
    // same-cycle candidate Stages carry no authorizing accepted-stage support (two
    // or more) is the SAME typed AUTHORITY_GAP the Stage-scoped projection reports
    // — an idle observation is a legal shape, not a way to skip the relation.
    if (currentness.tip !== undefined) {
      const idleOracle = canonicalOracle ?? classifyInvalidHistory(typed);
      const idleFrontier = inFlightStagesOf(typed, currentness.tip.delivery_cycle_id as string, [
        idleOracle.invalidFactIds,
        idleOracle.unverifiableFactIds,
      ]);
      if (idleFrontier.inFlight.length > 1) {
        statusAuthorityGap(ambiguousInFlightStageRefusal(idleFrontier.inFlight));
      }
    }
    // (S82-A-T01 / PO-S82-A-01, PO-S82-A-02, PO-S82-A-03, PO-S82-A-04) The C3
    // Planning window: with no in-flight Execute Stage, an OPEN Planning window
    // is NOT idle (the anchor is a real fact). The pre-cycle shape carries only
    // a Stage attribution (`cycle_id: null`, no `phase`); a materialized
    // planning cycle rides the stage-scoped `PLANNING` tuple. No anchor ⇒ the
    // legal idle observation below, unchanged (never `map_pending`).
    const planningWindow = projectPlanningWindowBeforeExecute(typed, currentness.openCycleIds, opts);
    if (planningWindow !== undefined) return planningWindow;
    // (S49-C-T01 / PO-S49-C-04) The ONE legal idle observation: no per-Stage
    // `scope`/`phase` tuple, no current-cycle identity, no invented Stage. An
    // unclosed HUMAN_REQUIRED condition is NOT Execute work and must stay
    // observable (rotation.md#/entities/mes-working-set-rotation), so it keeps
    // the cycle-level counter; damaged relations were already rejected typed by
    // the currentness oracle and are never turned into idle.
    // (S19-A-T01 / PO-S19-A-05 + PO-S50-A-01) The source-integrity gate runs
    // BEFORE the idle counters: an idle observation must never turn a condition
    // whose origin is broken into a healthy idle zero.
    assertHumanRequiredSourceIntegrity(typed);
    const idleConditions = resolveHumanRequiredConditions(typed);
    return {
      cycle_id: null,
      ...(idleConditions.length > 0 ? { counters: { human_required: idleConditions.length } } : {}),
    };
  }
  // (repair CV S06-A-restart-cv-1 + S06 post-recovery Authority update) Duplicate
  // same-cycle accepted-stage supports are ambiguous provenance: the SINGLE
  // ambiguity-cohort gate fails closed typed AUTHORITY_GAP before phase projection
  // instead of deduping silently via Set. A superseded-generation support is
  // provably non-current and never joins the cohort; a misbound one does.
  assertUnambiguousCycleSupport(typed, currentCycle, supportScope);

  // Same-cycle non-terminal facts: `project_ready` never carries a scope.
  const sameCycle: MesFactEnvelope[] = [];
  for (const fact of typed) {
    if (cycleOf(fact) === currentCycle && fact.fact_kind !== 'project_ready') sameCycle.push(fact);
  }
  // Stage provenance is REQUIRED for every same-cycle fact: a cycle-carrying
  // fact without a canonical stage scope can never supply the current Stage
  // identity (STATIC-30 / PO-S05-C-01).
  for (const fact of sameCycle) {
    const stageId = fact.scope?.stage_id;
    if (typeof stageId !== 'string' || !CANONICAL_STAGE_ID_RE.test(stageId)) {
      statusAuthorityGap(`same-cycle fact ${JSON.stringify(fact.fact_id)} carries no canonical stage provenance (scope.stage_id must match /^S\d+$/)`);
    }
  }

  // (S19-A-T01 / PO-S19-A-05) Source-integrity gate BEFORE any counter /
  // phase projection: a current-cycle HUMAN_REQUIRED condition whose origin
  // cannot be reconstructed must never be silently dropped into a healthy
  // observation.
  assertHumanRequiredSourceIntegrity(typed, currentCycle);

  // (Reviewer Finding 2) `human_required` is a CYCLE-level L1 counter: the
  // affected Work may pause while unrelated Stages / Work continue, and the
  // current in-flight Stage changes even when prior Stages still carry open
  // conditions. Compute it ONCE over the FULL current-cycle facts and merge
  // into every public observation below (stage-scoped / STAGE_ACCEPTED /
  // between-stage / PRE_TERMINAL) so the read side sees it no matter which
  // Stage is currently in flight.
  // (S49-B-T01 / PO-S49-B-03) The per-generation grouping is the COUNTER's own
  // responsibility (`countOpenHumanRequiredFindings` groups the project-scoped
  // blocking set by `originCycle`); the blocking judgement never reads it, so a
  // historical generation's condition cannot pollute this count and this count
  // cannot shrink the blocking set.
  const cycleHumanRequired = countOpenHumanRequiredFindings(sameCycle, currentCycle);
  const cycleHumanRequiredCounters:
    | Readonly<Partial<Record<MesAnomalyCounterKey, number>>>
    | undefined = cycleHumanRequired > 0 ? { human_required: cycleHumanRequired } : undefined;

  // (S06 post-recovery Authority update; supersedes the EC-3 distinct-plan-
  // identity check) Accepted-Plan currentness is decided by the (stage, cycle)
  // accepted-Plan generation chain tip — NOT by the set of distinct plan
  // identities among same-cycle PVR/PA facts. Candidate `planning_verification_
  // result` facts are verification evidence only and do not participate;
  // several PVRs / generations may legitimately carry a different or an
  // identical (accepted) plan ref and digest. A broken / ambiguous chain
  // (branch, directed cycle, multiple tips, cross-stage / cross-cycle / missing
  // target, explicit null predecessor next to another generation) fails closed
  // typed AUTHORITY_GAP; no generation is ever chosen by (ref, digest),
  // fingerprint, insertion order or newest-wins.
  const generationTips = resolvePlanAcceptanceGenerationTips(sameCycle);
  if (!generationTips.ok) {
    statusAuthorityGap(`accepted-Plan generation succession is ambiguous in the current cycle: ${generationTips.error}`);
  }


  // (S06-R-C-T02) A relation-invalid accepted-stage support is readable
  // immutable history but can NEVER authorize STAGE_ACCEPTED: the stage it
  // claims to close stays in-flight on its remaining valid same-cycle facts.
  const oracle = canonicalOracle ?? classifyInvalidHistory(typed);
  const { candidateStages, acceptedStages, inFlight } = inFlightStagesOf(typed, currentCycle, [
    oracle.invalidFactIds,
    oracle.unverifiableFactIds,
  ]);
  // (S95-A-T01 / PO-S95-A-01; contracts §1.9) THE Stage LOCATOR: the caller may
  // name WHICH Stage of this cycle the observation is about (several Stages of
  // one cycle are legal parallel work, ADR-090). The address is checked against
  // the SAME trusted relation computed above BEFORE any projection — the current
  // cycle's candidate Stages from the same durable read. It never widens the
  // read (no fact / Plan / Slice / basis comes from the caller), never invents a
  // Stage and never picks one for a bare call.
  const locatedStage = opts.addressedStageId;
  if (locatedStage !== undefined && !CANONICAL_STAGE_ID_RE.test(locatedStage)) {
    statusFail(
      `stage selector ${JSON.stringify(locatedStage)} is not a canonical Stage id (expected /^S\\d+$/)`,
    );
  }
  // The trusted relation the address must belong to: the current cycle's
  // candidate Stages (durable facts) UNION the Map's declared Stages (a Stage of
  // this round that has no fact yet is KNOWN, it simply has no work to ask about
  // — that is the in-flight check below, not "unknown"). The Map is the SAME
  // pure projection input the flow judgement consumes; an absent / unreadable Map
  // contributes no row.
  const relationStageIds = new Set<string>([
    ...candidateStages,
    ...stageMapRowsOf(opts).map((row) => row.stage_id),
  ]);
  if (locatedStage !== undefined && !relationStageIds.has(locatedStage)) {
    // Distinguish "unknown" from "out of this round" whenever the read set can
    // PROVE it: a Stage named by another durable delivery cycle is a cross-cycle
    // address, never this cycle's Stage.
    const otherCycles = [
      ...new Set(
        typed
          .filter((fact) => fact.scope?.stage_id === locatedStage)
          .map((fact) => cycleOf(fact))
          .filter((cycle): cycle is string => cycle !== undefined && cycle !== currentCycle),
      ),
    ].sort();
    const reason =
      otherCycles.length === 0
        ? 'no fact of the current relation names that Stage (unknown address)'
        : `that Stage belongs to another delivery cycle (${otherCycles.join(', ')}), not to this round`;
    statusAuthorityGap(
      `stage selector ${JSON.stringify(locatedStage)} is not a Stage of the current delivery cycle ${JSON.stringify(
        currentCycle,
      )}: ${reason}; read: tech-spec/contracts.md#/entities/work-item-query-contract → tech-spec/contracts.md#1.9`,
    );
  }
  if (locatedStage !== undefined && !inFlight.includes(locatedStage)) {
    statusAuthorityGap(
      `stage selector ${JSON.stringify(locatedStage)} is not an in-flight Stage of this cycle (a Map-declared Stage with no current work, or a Stage whose same-cycle accepted-stage support already closes it) — it has no current work / readiness question; read: tech-spec/contracts.md#/entities/mes-active-handoff-contract §1.9`,
    );
  }
  // The addressed Stage IS the frontier of this observation; without an address
  // the pre-existing unique-Stage invariant is untouched (a bare call with ≥2
  // in-flight Stages keeps its named ambiguity refusal).
  const frontier = locatedStage === undefined ? inFlight : [locatedStage];

  if (frontier.length === 1) {
    const stage = frontier[0];
    const stageFacts = sameCycle.filter((fact) => fact.scope!.stage_id === stage);
    // (Change D / STATIC-36) Generation-filtered phase: only facts NOT
    // PROVABLY SUPERSEDED (non-current accepted generation / non-current Work
    // attempt) derive the phase. Superseded-generation / superseded-attempt
    // stage-only Review facts stay readable but can never flip the current
    // phase to REVIEW. Plain misbound (typo) execution facts keep the stage
    // in-flight (EXECUTE/REVIEW) per S06-R-C-T02 and NEVER authorize
    // STAGE_ACCEPTED.
    const supersededIds = new Set<string>(oracle.supersededFactIds);
    const phaseStageFacts = stageFacts.filter((fact) => !supersededIds.has(fact.fact_id));
    // mes.md current-phase ordering: stage-only Review work/result/finding
    // → REVIEW (Review wins over the coexisting slice-scoped execute facts).
    const reviewFact = phaseStageFacts.some(
      (fact) =>
        (fact.fact_kind === 'work' || fact.fact_kind === 'result' || fact.fact_kind === 'finding') &&
        fact.scope?.slice_id === undefined &&
        fact.scope?.task_id === undefined,
    );
    // task or slice/task-scoped execution facts → EXECUTE; the `task` fact
    // must participate in the current-scope candidate.
    const executeFact = phaseStageFacts.some((fact) => {
      if (fact.fact_kind === 'task') return true;
      const scope = fact.scope;
      return (
        (fact.fact_kind === 'work' ||
          fact.fact_kind === 'result' ||
          fact.fact_kind === 'git' ||
          fact.fact_kind === 'finding' ||
          fact.fact_kind === 'finding_disposition') &&
        (scope?.slice_id !== undefined || scope?.task_id !== undefined)
      );
    });
    const phase: MesStatusPhase = reviewFact ? 'REVIEW' : executeFact ? 'EXECUTE' : 'PLANNING';
    // (M2-1B / Change F) Derived sparse L1 anomaly counters for this Stage
    // over its same-cycle current-attempt facts (never the seed tuple).
    const stageCycleFacts = sameCycle.filter((fact) => fact.scope!.stage_id === stage);
    const counters = deriveStageAnomalyCounters(stageCycleFacts, stage, currentCycle);
    // (Reviewer Finding 2) merge the CYCLE-level human_required counter
    // (computed over the full current-cycle facts) with the Stage-local
    // blocked/cleanup/finding/replan set.
    const mergedCounters =
      counters === undefined
        ? cycleHumanRequiredCounters
        : cycleHumanRequiredCounters === undefined
          ? counters
          : { ...counters, ...cycleHumanRequiredCounters };
    // (S82-A-T01 / PO-S82-A-03, PO-S82-A-05) The C3 window of the observed
    // Stage: `PLANNING` is exactly "no execute-scope fact and no accepted-stage
    // support of this Stage" (the two closing witnesses), so the window is open
    // iff the existing phase predicate says PLANNING — and then the anchor must
    // name this same Stage (another Stage's anchor never attaches a second
    // observation and never overrides the current cycle).
    const planning =
      phase === 'PLANNING' ? projectPlanningWindowForStage(typed, stage, currentCycle, opts) : undefined;
    return {
      cycle_id: currentCycle,
      scope: stage,
      phase,
      ...(planning !== undefined ? { planning } : {}),
      ...(mergedCounters !== undefined ? { counters: mergedCounters } : {}),
    };
  }
  if (inFlight.length === 0 && candidateStages.length === 1) {
    // The unique in-flight stage now carries a same-cycle accepted-stage
    // support (.agents/contracts/brain/automation/execution.md#/entities/stage-readiness).
    return {
      cycle_id: currentCycle,
      scope: candidateStages[0],
      phase: 'STAGE_ACCEPTED',
      ...(cycleHumanRequiredCounters !== undefined ? { counters: cycleHumanRequiredCounters } : {}),
    };
  }
  if (inFlight.length === 0) {
    // (Change D / STATIC-35) Legitimate Stage-to-Stage Rolling-Wave boundary:
    // the current cycle is OPEN (no legal matching terminal → provable
    // PRE_TERMINAL) and every same-cycle candidate carries an accepted-stage
    // support, so NO unique in-flight Stage exists. This is a legal project-
    // level frontier, NOT AUTHORITY_GAP: status returns the project-level
    // between-Stage PRE_TERMINAL observation and MES does not invent a Stage.
    const hasSameCycleTerminal = typed.some(
      (fact) => fact.fact_kind === 'project_ready' && fact.delivery_cycle_id === currentCycle,
    );
    if (hasSameCycleTerminal) {
      // (post-terminal conformance audit repair) CLOSED current cycle: every
      // same-cycle candidate Stage carries an accepted-stage support AND the
      // cycle carries its legal matching terminal, so there is NO unique
      // in-flight Stage and the current legal state is the cycle's validated
      // chain-tip PROJECT_READY. Project the project-level closed-cycle
      // observation (ascending accepted-stage support ids + the
      // projection-only CURRENT_PROJECT_READY terminal adjunct) — never
      // AUTHORITY_GAP and never an invented Stage; the public envelope still
      // reports `project_terminal=CURRENT_PROJECT_READY`.
      //
      // (terminal post-exit read repair; contracts §2.6.3) The SAME closed-cycle
      // observation answers the ZERO-candidate shape: a cycle whose whole
      // executing generation has legitimately left the active surface (the
      // post-exit explicit address of its formal conclusion) carries NO
      // same-cycle candidate at all. That is not a "missing in-flight candidate"
      // — the cycle carries its own legal terminal, validated by the currentness
      // oracle above and by the terminal projection below — so the honest
      // project-level observation is the closed one, never AUTHORITY_GAP.
      return {
        cycle_id: currentCycle,
        observation: 'cycle-closed',
        accepted_stage_support_ids: [...acceptedStages].sort(),
        // (Reviewer Finding 2) the project-level closed-cycle observation
        // still exposes the cycle-level human_required counter (unrelated
        // Stage progress must not hide an open condition).
        ...(cycleHumanRequiredCounters !== undefined ? { counters: cycleHumanRequiredCounters } : {}),
      };
    }
    if (candidateStages.length > 1) {
      return {
        cycle_id: currentCycle,
        observation: 'between-stage',
        accepted_stage_support_ids: [...acceptedStages].sort(),
        // (Reviewer Finding 2) between-Stage / PRE_TERMINAL still exposes
        // the cycle-level human_required counter (unrelated Stage progress
        // must not hide an open condition).
        ...(cycleHumanRequiredCounters !== undefined ? { counters: cycleHumanRequiredCounters } : {}),
      };
    }
    statusAuthorityGap('no in-flight stage: every same-cycle candidate stage has a same-cycle accepted-stage support (missing in-flight candidate)');
  }
  // (S95-A-T01 / PO-S95-A-01; E2E-101 ordinary parallel） ≥2 in-flight Stages are
  // LEGAL work, but a bare call has no single Stage to name — the named refusal
  // carries the internal cycle marker so the CYCLE-level flow judgement can still
  // answer over the whole cycle (`projectFlowStopSignal` / blockers).
  throw new MesStatusError(ambiguousInFlightStageRefusal(inFlight), 'authority-gap', {
    cycleId: currentCycle,
  });
}

/**
 * (S63-A-T01 / PO-S63-A-03, PO-S63-A-04) THE L2 `stage_finding_refs` projection:
 * the exact `fact_id` set of the observed Stage's current-operational
 * STAGE-ONLY Findings, ascending and de-duplicated.
 *
 * Candidates = the admitted facts (durable carriers + the owner-declared derived
 * relation class) PLUS the Evidence-side Finding views of the named (stage,
 * cycle) pairs handed in by the caller. Both sides are judged by the SAME
 * Current Operational Basis (accepted generation + attempt currentness +
 * "unverifiable is never current"), so an old-generation / relation-invalid /
 * other-Stage / Slice-scoped Finding never enters the set — and an
 * already-disposed Finding is NOT filtered out (a disposition closes the
 * backlog, never the identity).
 *
 * Identity folding: a `fact_id` carried by both sides enters ONCE. The fold
 * owner (`evidence/evidence-binding.ts` over the Review family's declared
 * finding closure) refuses a same-identity different-origin / different
 * operational-payload pair upstream, so a conflicting pair is a typed refusal
 * and never two members here.
 */
function projectStageFindingRefs(
  typed: readonly MesFactEnvelope[],
  stageId: string,
  opts: MesStatusProjectionOptions,
): readonly string[] | undefined {
  const evidenceViews = opts.stageFindingViews ?? [];
  const cohort = evidenceViews.length === 0 ? typed : [...typed, ...evidenceViews];
  const basis = buildCurrentOperationalBasis(cohort);
  const ids = new Set<string>();
  for (const fact of cohort) {
    if (fact.fact_kind !== 'finding') continue;
    if (typeof fact.fact_id !== 'string' || fact.fact_id.length === 0) continue;
    if (fact.scope?.stage_id !== stageId) continue;
    // Stage-only locality: a Slice/Task-scoped Finding is never a Stage Finding.
    if (fact.scope?.slice_id !== undefined || fact.scope?.task_id !== undefined) continue;
    if (!basis.isCurrentOperationalFact(fact)) continue;
    ids.add(fact.fact_id);
  }
  return ids.size === 0 ? undefined : [...ids].sort();
}
/**
 * Cycle-filtered bounded detail (L2) view (S05-C-T02 / PO-S05-C-03): the
 * sparse cycle-filtered status plus ONLY the allowed detail fields the
 * same-cycle binding facts actually carry — the durable Git basis and the
 * accepted Plan ref / digest (from the current-cycle plan_acceptance
 * binding) and the candidate Plan ref / planning verification result ref
 * (from the current-cycle planning_verification_result). Fields for which
 * no durable fact exists are omitted, never invented; no next action /
 * route / reasoning is emitted (HP-001 / STATIC-05 / HP-007).
 */
export function projectCycleFilteredDetail(
  facts: unknown,
  opts: MesStatusProjectionOptions = {},
): MesDetailStatus {
  const { typed } = expectValidatedFacts(facts, 'cycle-filtered detail', opts);
  const current = projectCycleFilteredStatus(typed, opts);
  if (current.cycle_id === null) {
    // (S82-A-T01 / PO-S82-A-02, PO-S82-A-07) The PRE-CYCLE `plan_candidate`
    // observation is NOT idle: it carries the anchor's Stage attribution and the
    // C3 value, and still no cycle, no phase, no slices / tasks (no
    // cycle-bearing fact exists yet). The idle shape below is exactly the
    // observation with NO Stage attribution.
    if (current.scope !== undefined) {
      const planningAdjunct = projectTerminalAdjunct(typed, opts);
      return {
        scope: current.scope,
        observation: observationClassOf(current),
        flow_stop: flowStopSignalFor(typed, current, opts),
        ...(current.planning !== undefined ? { planning: current.planning } : {}),
        ...(current.planning_cause !== undefined ? { planning_cause: current.planning_cause } : {}),
        ...(current.counters !== undefined ? { counters: current.counters } : {}),
        ...(planningAdjunct !== undefined ? { project_terminal: planningAdjunct } : {}),
      };
    }
    // (S49-C-T01 / PO-S49-C-04) Idle detail: no per-Stage tuple, no slices /
    // tasks, no generation identity — only the observable L1 counters plus the
    // project-scoped open HUMAN_REQUIRED conditions (an unclosed decision is
    // never hidden by the absence of a working set) and the `NONE` adjunct.
    const idleAdjunct = projectTerminalAdjunct(typed, opts);
    const idleConditions = resolveHumanRequiredConditions(typed);
    const idleOpenHumanRequired = idleConditions.length > 0 ? projectOpenHumanRequired(idleConditions) : undefined;
    return {
      observation: observationClassOf(current),
      flow_stop: flowStopSignalFor(typed, current, opts),
      ...(current.counters !== undefined ? { counters: current.counters } : {}),
      ...(idleOpenHumanRequired !== undefined ? { open_human_required: idleOpenHumanRequired } : {}),
      ...(idleAdjunct !== undefined ? { project_terminal: idleAdjunct } : {}),
    };
  }
  // (Change D / STATIC-35 + post-terminal conformance audit repair) Legal
  // project-level observations with no unique in-flight Stage → no per-Stage
  // tuple: `between-stage` (OPEN cycle, PRE_TERMINAL) and `cycle-closed`
  // (CLOSED current cycle whose validated terminal is the chain tip,
  // CURRENT_PROJECT_READY). Detail returns the accepted-stage support ids +
  // the projection-only project_terminal adjunct; MES never invents a Stage
  // or chooses the next one.
  if (current.observation === 'between-stage' || current.observation === 'cycle-closed') {
    const adjunct = projectTerminalAdjunct(typed, opts);
    // (Reviewer Finding 3) The public PRE_TERMINAL detail must NOT swallow
    // the cycle-level human_required counter NOR the open conditions (a
    // prior Stage's HUMAN_REQUIRED pause stays visible while unrelated
    // Stages continue). Compute the PROJECT-SCOPED open conditions over the
    // FULL validated facts (S49-B-T01 / PO-S49-B-03: `currentCycleId` is
    // attribution only — a condition of another generation is still listed,
    // with its own origin cycle, and is still blocking; the L1 counter is the
    // ONE place that groups by generation).
    const openConditions = resolveHumanRequiredConditions(typed, { currentCycleId: current.cycle_id });
    const openHumanRequired = openConditions.length > 0 ? projectOpenHumanRequired(openConditions) : undefined;
    return {
      observation: observationClassOf(current),
      flow_stop: flowStopSignalFor(typed, current, opts),
      accepted_stage_support_ids: current.accepted_stage_support_ids ?? [],
      ...(current.counters !== undefined ? { counters: current.counters } : {}),
      ...(openHumanRequired !== undefined ? { open_human_required: openHumanRequired } : {}),
      ...(adjunct !== undefined ? { project_terminal: adjunct } : {}),
    };
  }
  const base: MesDetailStatus = {
    scope: current.scope,
    phase: current.phase,
    // (S82-A-T01 / PO-S82-A-06) The C3 Planning-window value rides the SAME
    // stage-scoped detail the other forms read, so human / JSON / detail cannot
    // drift. Absent outside the open window (never `map_pending`).
    ...(current.planning !== undefined ? { planning: current.planning } : {}),
  };
  // (EC-4 / CV S05-C-cv-1) The detail binding facts are resolved from the
  // SELECTED current stage + cycle only: a same-cycle PA/PVR of another
  // stage (e.g. an earlier accepted stage of the same cycle) must never
  // supply the binding detail via first fact-order.
  // (S06 post-recovery Authority update) The accepted detail comes from the
  // CURRENT accepted generation — the unique tip of the (stage, cycle)
  // `plan_acceptance` chain — never from an earlier generation and never from
  // first fact-order. A broken / ambiguous chain was already rejected as typed
  // AUTHORITY_GAP by the filtered status projection; no generation is guessed
  // here.
  const generationCandidates = typed.filter(
    (fact) =>
      fact.fact_kind === 'plan_acceptance' &&
      fact.scope?.stage_id === current.scope &&
      cycleOf(fact) === current.cycle_id,
  );
  const generationTips = resolvePlanAcceptanceGenerationTips(generationCandidates);
  const paFact = generationTips.ok && generationTips.tips.length === 1 ? generationTips.tips[0] : undefined;
  const candidatePvrs = typed.filter(
    (fact) =>
      fact.fact_kind === 'planning_verification_result' &&
      fact.scope?.stage_id === current.scope &&
      cycleOf(fact) === current.cycle_id,
  );
  // Candidate `planning_verification_result` facts are evidence only: when a
  // current generation exists its bound PVR is the honest detail; otherwise a
  // single unique candidate PVR is unambiguous, and multiple distinct
  // candidates are never resolved by insertion order / fact-id order (the
  // candidate detail is simply omitted).
  const pvrFact = (() => {
    if (paFact !== undefined && paFact.plan_binding?.binding_stage === 'accepted') {
      const boundRef = paFact.plan_binding.verification_result_ref;
      return candidatePvrs.find((fact) => fact.result_ref === boundRef);
    }
    return candidatePvrs.length === 1 ? candidatePvrs[0] : undefined;
  })();
  const extra: Record<string, string> = {};
  if (paFact !== undefined) {
    const binding = paFact.plan_binding;
    if (binding !== undefined && binding.binding_stage === 'accepted') {
      extra.accepted_plan_ref = binding.accepted_plan_ref;
      if (binding.plan_digest !== undefined) extra.plan_digest = binding.plan_digest;
    }
    // (S77-B-T01 / PO-S77-B-01) The durable PA's Git basis is NOT an allowed L2
    // detail field: the retired `git_basis` projection is never emitted, in
    // either the accepted (PA) or the candidate-only (PVR) shape.
  }
  if (pvrFact !== undefined && pvrFact.plan_binding?.binding_stage === 'candidate') {
    extra.candidate_plan_ref = pvrFact.plan_binding.candidate_plan_ref;
    if (pvrFact.result_ref !== undefined) extra.planning_verification_result_ref = pvrFact.result_ref;
  }
  const adjunct = projectTerminalAdjunct(typed, opts);
  // (M2-1B / Change F) The bounded detail view carries the same derived L1
  // counters as the sparse status (stage-scoped observation), so --detail
  // never loses them.
  // (M2-F2 / Change G) Stage-scoped execute L2: merge the current Stage +
  // cycle's slices/tasks through the SAME Current Operational Basis as
  // projectExecuteDetail, so the PUBLIC --detail surface carries the
  // operational frontier (current Work ref / semantic owner / waiting-for /
  // blocked_by / Result-Finding refs / Git refs / cleanup_pending). Only the
  // observed Stage's same-cycle facts feed the projection; between-Stage
  // (project-level) never fabricates Stage L2 (handled above).
  const stageCycleFacts = typed.filter(
    (fact) =>
      fact.scope?.stage_id === current.scope &&
      cycleOf(fact) === current.cycle_id &&
      fact.fact_kind !== 'project_ready',
  );
  const execute = projectExecuteDetail(stageCycleFacts, opts.narrowCarry);
  // (S63-A-T01 / PO-S63-A-03, PO-S63-A-04) The Stage-only Finding identity set
  // of THIS observation: durable operational carriers + the owner-declared
  // Evidence-side Finding views of the named (stage, cycle) pairs, both judged
  // by ONE Current Operational Basis (accepted generation + attempt currentness).
  // Disposed Findings stay in the set; an empty set omits the key.
  const stageFindingRefs = projectStageFindingRefs(typed, current.scope as string, opts);
  // (Reviewer Finding 3) Stage-scoped detail ALSO carries the cycle-level
  // open conditions (a prior Stage's HUMAN_REQUIRED pause must stay visible
  // even though the observed Stage is unrelated and in flight).
  // (S49-B-T01 / PO-S49-B-03) Project-scoped, like every other blocking read:
  // the attribution hint never removes a condition, and each listed condition
  // keeps its own origin cycle. The L1 counter is the only per-generation
  // grouping.
  const openConditions = resolveHumanRequiredConditions(typed, { currentCycleId: current.cycle_id });
  const openHumanRequired = openConditions.length > 0 ? projectOpenHumanRequired(openConditions) : undefined;
  return {
    ...base,
    observation: observationClassOf(current),
    flow_stop: flowStopSignalFor(typed, current, opts),
    ...(current.counters !== undefined ? { counters: current.counters } : {}),
    slices: execute.slices,
    tasks: execute.tasks,
    ...(stageFindingRefs !== undefined ? { stage_finding_refs: stageFindingRefs } : {}),
    ...(openHumanRequired !== undefined ? { open_human_required: openHumanRequired } : {}),
    ...(extra as Partial<MesDetailStatus>),
    ...(adjunct !== undefined ? { project_terminal: adjunct } : {}),
  };
}
/**
 * Terminal (PROJECT_READY) read-only detail view (S04-C-T01,
 * PO-S04-C-01 / E2E-06 / .agents/contracts/brain/automation/execution.md#/entities/stage-readiness).
 *
 * Deterministically projects the PROJECT_READY terminal state from the
 * SAME validated durable MES facts as `projectExecuteDetail`: whether a
 * durable `project_ready` terminal fact exists, its closed
 * `planned_stage_ids` (ascending canonical), the durable accepted-stage
 * support set (ascending canonical; machine-closed predicate
 * `isDurableAcceptedStageSupport` reused from terminal.ts — never
 * re-implemented here) and whether the planned set is COVERED by that support
 * relation. (S49-B-T01 / PO-S49-B-02) The support set is a SUPERSET obligation,
 * not an equality: an extra same-cycle support is no longer a projection
 * failure.
 *
 * The projection NEVER fabricates a completion state (STATIC-10 /
 * HP-007): a broken relation (missing / mismatched / duplicate
 * support, malformed planned set, conflicting terminal facts, unknown
 * fact kind, non-envelope input) fails closed with a typed
 * `MesStatusError`. A durable set WITHOUT a terminal fact projects
 * project_ready=false with the honest support set — it is a legal
 * pre-terminal state, not an error.
 *
 * Re-read of the same durable facts (restart) yields the identical
 * view — deterministic, no hidden state, no cache — and the output
 * contains no next action / route / reasoning / Stage graph
 * (HP-001 / STATIC-05 / STATIC-20).
 */
export interface MesTerminalDetail {
  /** Whether a durable `project_ready` terminal fact exists. */
  readonly project_ready: boolean;
  /**
   * Ascending canonical planned Stage IDs carried by the terminal fact
   * (empty when no terminal fact exists).
   */
  readonly planned_stage_ids: readonly string[];
  /**
   * Ascending canonical Stage IDs of the durable accepted-stage
   * supports projected from the facts (empty when none exist).
   */
  readonly accepted_stage_support_ids: readonly string[];
  /**
   * Whether the planned set exactly equals the accepted-stage support
   * set. Only ever true when a terminal fact exists AND the durable
   * relation exactly closes; every broken closure fails closed above.
   */
  readonly exact_closure: boolean;
}

/**
 * Pure read-only terminal projection (S04-C-T01, PO-S04-C-01).
 *
 * @throws {MesStatusError} on any fail-closed input (unknown kind,
 *   non-envelope shape, malformed terminal payload, or a durable
 *   terminal relation that does not exactly close).
 */
export function projectTerminalDetail(
  facts: unknown,
  opts: MesStatusProjectionOptions = {},
): MesTerminalDetail {
  const { typed, durableFactIds, backtrackOnlyTerminalIds } = expectValidatedFacts(facts, 'terminal detail', opts);
  const supportScope = createSupportClosureScope({ durableFactIds });

  // (S06-A-T01 / PO-S06-A-01) Current-cycle identity follows the
  // currentness oracle: terminal validation precedes selection (participating
  // cycle-bearing terminals only — foreign-cycle and no-cycle legacy facts are
  // history-only and never poison selection); exactly one open cycle is
  // current; zero open cycles select the validated chain tip (current legal
  // PROJECT_READY); no cycle-bearing terminal means legacy history only
  // (currentCycle undefined). Pinned observations cross-check OPEN cycles and
  // the chain-tip cycle only — retained closed-cycle facts never poison.
  const observation = observeCurrentness(typed, supportScope, addressedFactIdentities(opts), backtrackOnlyTerminalIds);
  let currentCycle: string | undefined;
  if (opts.currentCycleId !== undefined) {
    const pinned = opts.currentCycleId;
    if (pinned.length === 0) {
      statusAuthorityGap('current cycle id must be a non-empty opaque string');
    }
    for (const cycle of observation.openCycleIds) {
      if (cycle !== pinned) {
        statusAuthorityGap(`cross-cycle durable facts: found open cycle ${JSON.stringify(cycle)} while observing current cycle ${JSON.stringify(pinned)}`);
      }
    }
    if (observation.openCycleIds.length === 0 && observation.tip !== undefined && observation.tip.delivery_cycle_id !== pinned) {
      statusAuthorityGap(`cross-cycle durable facts: chain tip cycle ${JSON.stringify(observation.tip.delivery_cycle_id)} while observing current cycle ${JSON.stringify(pinned)}`);
    }
    currentCycle = pinned;
  } else if (observation.openCycleIds.length === 1) {
    currentCycle = observation.openCycleIds[0];
  } else if (observation.openCycleIds.length > 1) {
    statusAuthorityGap(`cross-cycle durable facts: multiple open cycles present (${observation.openCycleIds.join(', ')}) — status cannot select the current cycle`);
  } else if (observation.tip !== undefined) {
    currentCycle = observation.tip.delivery_cycle_id;
  } else {
    currentCycle = undefined; // legacy history only
  }

  // Cycle-scoped accepted-stage support cohort (ascending canonical): a
  // current NORMAL terminal binds ONLY the same-cycle accepted-stage
  // supports; a legacy terminal (no cycle) binds ONLY the no-cycle
  // supports. Legacy and current cohorts with the SAME planned Stage IDs
  // coexist and rebuild independently (E2E-23 / STATIC-30 / PO-S05-C-02).
  // (cv-s06-r-c2) Relation-invalid immutable history supports are readable
  // but NEVER authorize terminal completion: a support with a misbound
  // binding-critical identity (typo against a RESOLVED canonical PVR/PA
  // relation) closes nothing. Relation-unverifiable supports (legacy
  // no-cycle / no-plan_acceptance durable history whose canonical relation
  // cannot be resolved from the set) keep their frozen authorizing
  // semantics — the established S04/S05-C/S06-A terminal contract (only a
  // misbound support can never close). Restart / re-hydrate of the same
  // durable bytes classify identically.
  // (S06 post-recovery Authority update / F3) This projection DECLARES a terminal
  // detail (support ids + `exact_closure`) and therefore must pass the SAME
  // ambiguity-cohort gate as `projectCycleFilteredStatus` / `projectTerminalAdjunct`
  // BEFORE emitting anything: a cycle whose cycle-matched supports carry a
  // duplicate Stage ID (a misbound support is a cohort member; a superseded one
  // is not) can never be projected as a closed terminal — it fails closed typed
  // AUTHORITY_GAP, exactly like the phase and adjunct projections.
  assertUnambiguousCycleSupport(typed, currentCycle, supportScope);
  const terminalOracle = classifyInvalidHistory(typed);
  const terminalNonAuthorizing = new Set<string>(terminalOracle.invalidFactIds);
  // Authorizing view: relation-invalid facts are excluded from closure
  // computation everywhere below (support cohort + verifyProjectReadySupportError)
  // so a misbound support can never close a terminal; relation-unverifiable
  // and relation-valid durable facts remain (frozen terminal contract).
  const authorizingFacts = typed.filter((fact) => !terminalNonAuthorizing.has(fact.fact_id));
  const supportIds: string[] = authorizingFacts
    .filter(
      (fact) =>
        isDurableAcceptedStageSupport(fact) &&
        (fact.plan_binding?.delivery_cycle_id ?? undefined) === (currentCycle ?? undefined) &&
        !terminalNonAuthorizing.has(fact.fact_id),
    )
    .map((fact) => fact.scope!.stage_id)
    .sort();
  const supportSeen = new Set<string>();
  for (const id of supportIds) {
    if (supportSeen.has(id)) {
      statusFail(`duplicate accepted-stage support for stage ${JSON.stringify(id)} in the persisted result set`);
    }
    supportSeen.add(id);
  }

  // Terminal facts of the CURRENT cohort only: historical/legacy terminals
  // never participate in current phase/route; they are attached as
  // historical detail only when no new cycle has started.
  const terminalFacts = typed.filter(
    (fact) =>
      fact.fact_kind === 'project_ready' &&
      (fact.delivery_cycle_id ?? undefined) === (currentCycle ?? undefined),
  );
  // (EC-5 / CV S05-C-cv-1) Duplicate current-cycle PROJECT_READY terminals
  // are duplicate terminal provenance: a cycle's legal current cohort is
  // EXACTLY ONE terminal fact. Two same-cycle terminals (identical or
  // conflicting payload) fail typed AUTHORITY_GAP — the projection never
  // picks one silently. Legacy history (currentCycle undefined) keeps its
  // deterministic collapse of identical payloads (S04 behavior) and valid
  // history/current coexistence stays legal.
  if (currentCycle !== undefined && terminalFacts.length > 1) {
    statusAuthorityGap(`duplicate current-cycle PROJECT_READY terminals (${terminalFacts.length} facts carry delivery_cycle_id ${JSON.stringify(currentCycle)}) — a legal current cohort is exactly one terminal`);
  }
  if (terminalFacts.length === 0) {
    // Legal pre-terminal state: no current-cycle terminal → the project is
    // simply not ready; the honest cycle-scoped support set is still
    // projected and no closure is invented.
    return {
      project_ready: false,
      planned_stage_ids: [],
      accepted_stage_support_ids: supportIds,
      exact_closure: false,
    };
  }

  // Every current-cohort terminal must close against the SAME persisted result
  // set (submitted ∪ retained facts): the planned set must be COVERED by the
  // cycle-scoped accepted-stage support set, ascending canonical form.
  // Missing / mismatched / duplicate / malformed planned sets fail
  // closed (RESULT_INVALID / RESULT_BINDING_MISMATCH, .agents/contracts/brain/automation/runtime.md#/entities/fail-closed-mechanical-rules);
  // an EXTRA same-cycle support is NOT a failure (superset obligation,
  // S49-B-T01 / PO-S49-B-02);
  // CONFLICTING terminal facts (different planned sets in the same cycle)
  // cannot both close against one durable set, so at least one fails
  // closed deterministically (E2E-06 / STATIC-10 / PO-S05-C-02).
  let planned: readonly string[] = [];
  for (const pr of terminalFacts) {
    const closureError = terminalSupportRelationError(pr, authorizingFacts, supportScope, addressedFactIdentities(opts));
    if (closureError !== undefined) {
      statusFail(closureError);
    }
    const prPlanned = pr.planned_stage_ids as readonly string[] | undefined;
    if (planned.length > 0 && JSON.stringify(prPlanned ?? []) !== JSON.stringify(planned)) {
      statusFail('conflicting project_ready facts with different planned Stage IDs in the current cycle');
    }
    planned = prPlanned ?? [];
  }
  return {
    project_ready: true,
    planned_stage_ids: [...planned],
    accepted_stage_support_ids: supportIds,
    exact_closure: true,
  };
}

/**
 * Projection-only `project_terminal` adjunct states (.agents/contracts/brain/automation/runtime.md#/entities/current-terminal-public-status): the
 * current legal PROJECT_READY terminal, the unique open-cycle pre-terminal, or
 * a valid historical (legacy/no-cycle) terminal. The adjunct is NOT a MES fact,
 * phase, route, cache or second store (STATIC-14 / STATIC-30/31).
 */
export type MesProjectTerminalState =
  | 'CURRENT_PROJECT_READY'
  | 'HISTORICAL_PROJECT_READY'
  | 'PRE_TERMINAL'
  // (S49-C-T01 / PO-S49-C-04) The ONE legal idle state: no Execute working set,
  // no open cycle and no cycle-bearing terminal. It is NOT a completion
  // conclusion and carries the closed empty shape below.
  | 'NONE';

/**
 * Projection-only `project_terminal` observation adjunct (.agents/contracts/brain/automation/runtime.md#/entities/current-terminal-public-status
 * closed shape): `CURRENT_PROJECT_READY` (unique legal chain-tip terminal +
 * non-empty cycle + exact project_ready_ref + exact planned/support closure +
 * exact_closure: true), `PRE_TERMINAL` (unique open cycle — even when all
 * accepted-stage supports exist the cycle stays open; omits project_ready_ref;
 * project_ready: false; planned_stage_ids: []; support ids from that current
 * cycle; exact_closure: false), or `HISTORICAL_PROJECT_READY` (a valid terminal
 * that is not current, incl. legacy/no-cycle history; delivery_cycle_id omitted
 * only for legacy HISTORICAL; no routing authority). `project_ready_ref` is a
 * projection of the durable fact's `fact_id`, never a new pointer.
 */
export interface MesProjectTerminalAdjunct {
  readonly state: MesProjectTerminalState;
  readonly project_ready: boolean;
  readonly project_ready_ref?: string;
  readonly delivery_cycle_id?: string;
  readonly planned_stage_ids: readonly string[];
  readonly accepted_stage_support_ids: readonly string[];
  readonly exact_closure: boolean;
}

/**
 * Project the projection-only `project_terminal` adjunct (PO-S06-A-02).
 *
 * Follows the same currentness oracle as the status projections: exactly one
 * open cycle → PRE_TERMINAL; zero open cycles with a validated chain tip →
 * CURRENT_PROJECT_READY (exact terminal/cycle identity + exact closure); zero
 * open cycles without a cycle-bearing terminal → HISTORICAL_PROJECT_READY for a
 * valid no-cycle legacy terminal; nothing provable → `undefined` (adjunct
 * omitted). Ambiguity (multiple open cycles / multi-tip / broken chain / broken
 * participating terminal relation) fails closed typed AUTHORITY_GAP.
 */
export function projectTerminalAdjunct(
  facts: unknown,
  opts: MesStatusProjectionOptions = {},
): MesProjectTerminalAdjunct | undefined {
  const { typed, carrierCohort, durableFactIds, backtrackOnlyTerminalIds } = expectValidatedFacts(facts, 'project_terminal adjunct', opts);
  const supportScope = createSupportClosureScope({ durableFactIds });
  // (cv-s06-r-c2 + S06 post-recovery Authority update / F1) Currentness and
  // closure are derived from the SAME cohort rules as every other projection and
  // as the write boundary: `verifyProjectReadySupportError` (closure cohort =
  // cycle-matched supports − relation-invalid; ambiguity cohort = cycle-matched
  // supports − provably-superseded) resolves against the FULL validated fact set,
  // never against a pre-filtered view. A relation-invalid support therefore still
  // cannot drive CURRENT_PROJECT_READY / PRE_TERMINAL (it is excluded from the
  // closure cohort) while a misbound one still makes the cohort ambiguous (it is
  // NOT provably superseded) — so this projection can no longer disagree with
  // `projectTerminalDetail` / `projectCycleFilteredStatus`. `authorizingFacts` is
  // used ONLY for the reported support-id cohort (relation-invalid excluded),
  // never for currentness selection.
  const adjunctOracle = classifyInvalidHistory(typed);
  const adjunctNonAuthorizing = new Set<string>(adjunctOracle.invalidFactIds);
  const authorizingFacts = typed.filter((fact) => !adjunctNonAuthorizing.has(fact.fact_id));
  const obs = observeCurrentness(typed, supportScope, addressedFactIdentities(opts), backtrackOnlyTerminalIds);
  if (opts.currentCycleId !== undefined) {
    const pinned = opts.currentCycleId;
    if (pinned.length === 0) {
      statusAuthorityGap('current cycle id must be a non-empty opaque string');
    }
    for (const cycle of obs.openCycleIds) {
      if (cycle !== pinned) {
        statusAuthorityGap(`cross-cycle durable facts: found open cycle ${JSON.stringify(cycle)} while observing current cycle ${JSON.stringify(pinned)}`);
      }
    }
    if (obs.openCycleIds.length === 0 && obs.tip !== undefined && obs.tip.delivery_cycle_id !== pinned) {
      statusAuthorityGap(`cross-cycle durable facts: chain tip cycle ${JSON.stringify(obs.tip.delivery_cycle_id)} while observing current cycle ${JSON.stringify(pinned)}`);
    }
  }
  if (obs.openCycleIds.length === 1) {
    const cycle = obs.openCycleIds[0];
    // (repair CV S06-A-restart-cv-1 + S06 post-recovery Authority update) The
    // open cycle's own accepted-stage support cohort must not carry a duplicate
    // Stage ID — the SAME single ambiguity-cohort gate as every other
    // closure-declaring projection (a superseded member is excluded; a misbound
    // member is not), so PRE_TERMINAL can never project duplicates.
    assertUnambiguousCycleSupport(typed, cycle, supportScope);
    return {
      state: 'PRE_TERMINAL',
      project_ready: false,
      delivery_cycle_id: cycle,
      planned_stage_ids: [],
      accepted_stage_support_ids: cycleScopedAcceptedStageIds(authorizingFacts, cycle),
      exact_closure: false,
    };
  }
  if (obs.openCycleIds.length > 1) {
    statusAuthorityGap(`cross-cycle durable facts: multiple open cycles present (${obs.openCycleIds.join(', ')}) — status cannot select the current cycle`);
  }
  if (obs.tip !== undefined) {
    const tip = obs.tip;
    // (S06 post-recovery Authority update / F1) Declaring
    // `CURRENT_PROJECT_READY` + `exact_closure:true` requires the tip cycle's
    // ambiguity cohort to be unambiguous — the SAME gate as every other
    // closure-declaring projection. Without it a raw fact set that the write
    // boundary already refuses (terminal + current-generation support + misbound
    // support for one Stage) could still be projected as an exact closure here
    // while `projectTerminalDetail` / `projectCycleFilteredStatus` fail closed.
    assertUnambiguousCycleSupport(typed, tip.delivery_cycle_id as string, supportScope);
    // (S42-A-T02 / PO-S42-A-10) Closed cycle + OPEN HUMAN_REQUIRED condition is
    // a TYPED ANOMALY, never project readiness.
    //
    // A cycle can be legally closed by its terminal while an already-durable
    // USER_DECISION_REQUIRED condition is still open on it (a recovery/legacy
    // shape: the condition predates the sealing of the cycle, and a new one is
    // refused at its birth point by `findingDispositionHandler`). Declaring
    // project readiness there would silently swallow an unresolved human decision
    // — and re-opening the cycle is forbidden (a fresh generation would invalidate
    // the terminal's own accepted-stage support). The READ side therefore reports
    // a typed anomaly that names the closed cycle, the closure basis (the terminal
    // fact that closes it) and the origin of each open condition, so the anomaly is
    // observable and repairable by the ONE legal exit: a same-origin RESUME of the
    // already-durable condition (which closes the condition without appending a
    // generation and without touching the accepted outcome chain).
    //
    // Read-only: nothing here writes, re-opens, or re-classifies the cycle, and the
    // closedness judgement itself stays with the single owner `isCycleClosed` /
    // `verifyProjectReadySupportError` — the open-condition set is NEVER folded into
    // the closure rule (doing so would make "file one more condition" a way to
    // re-open a closed cycle).
    // (S49-B-T01 / PO-S49-B-03) The anomaly is PROJECT-SCOPED: any OPEN
    // condition of any generation blocks the readiness conclusion. Each condition
    // is reported with its OWN origin generation, so a condition that originated
    // in another delivery cycle is never re-attributed to this terminal's cycle —
    // the terminal identity and every finding's true cycle stay exact.
    const openOnClosed = resolveHumanRequiredConditions(typed);
    if (openOnClosed.length > 0) {
      const conditionRefs = openOnClosed
        .map(
          (condition) =>
            `${condition.qualifyingDispositionRefs.join('+')} (origin finding ${condition.finding.fact_id}, origin delivery cycle ${JSON.stringify(condition.originCycle)})`,
        )
        .join(', ');
      statusAuthorityGap(
        `the delivery cycle ${JSON.stringify(tip.delivery_cycle_id)} is CLOSED by its legal terminal ${JSON.stringify(tip.fact_id)} yet the PROJECT still carries ${openOnClosed.length} OPEN HUMAN_REQUIRED condition(s): ${conditionRefs} — status refuses to report project readiness while an unresolved human decision exists in the project scope (typed anomaly, read-only: the closed cycle is neither silently treated as open nor automatically re-opened, and each condition keeps its own origin generation); the only legal exit is a same-origin RESUME of each existing condition (it closes the condition without appending a Plan generation or altering the accepted outcome chain)`,
      );
    }
    // (S50-A-T01 / PO-S50-A-01 / PO-S50-A-02 / PO-S50-A-03) BARE observation:
    // a retained legal chain tip is NOT re-projected as the public current
    // conclusion. `status` reports the legal ready conclusion only as a
    // read-only ECHO of an explicitly addressed unit (below); without that
    // address the retained terminal stays a formal Evidence conclusion, the
    // in-flight context continues unchanged (or the store is idle) and the
    // adjunct carries the closed empty NONE shape. The anomaly above already
    // ran, so damage / an unclosed condition is never hidden by NONE.
    const addressed = addressedFactIdentities(opts);
    if (addressed === undefined || !addressed.has(tip.fact_id)) {
      return {
        state: 'NONE',
        project_ready: false,
        planned_stage_ids: [],
        accepted_stage_support_ids: [],
        exact_closure: false,
      };
    }
    // Addressed echo: the named unit's OWN conclusion, byte-identical to the
    // S06-A ready shape. The state distinguishes whether the addressed
    // conclusion is still the CURRENT one: while this cycle's Execute working
    // set is still on the active face (pre-eviction), the addressed terminal is
    // a previous conclusion — HISTORICAL — and the echo neither suppresses nor
    // re-binds that work; once no work of the observed store is in flight the
    // addressed terminal IS the current legal PROJECT_READY. The echo never
    // changes `cycle_id` / `scope` / `phase`.
    // (repair CV S50-A finding 3f91f1be) The in-flight question is the ONE the
    // legal-idle verdict asks (`hasStageScopedExecuteCarrier` over the SAME
    // carrier cohort): the Authority's discriminator is "有在办工作", not "some
    // candidate Stage of the cycle is not accepted yet" — a legal terminal
    // requires every planned Stage to be accepted, so the latter would make
    // HISTORICAL unreachable and would project CURRENT alongside an in-flight
    // STAGE_ACCEPTED tuple.
    return {
      state: hasInFlightWorkSet(carrierCohort)
        ? 'HISTORICAL_PROJECT_READY'
        : 'CURRENT_PROJECT_READY',
      project_ready: true,
      project_ready_ref: tip.fact_id,
      delivery_cycle_id: tip.delivery_cycle_id as string,
      planned_stage_ids: [...(tip.planned_stage_ids ?? [])],
      accepted_stage_support_ids: cycleScopedAcceptedStageIds(authorizingFacts, tip.delivery_cycle_id),
      exact_closure: true,
    };
  }
  // Zero open cycles + no cycle-bearing terminal: a VALID no-cycle legacy
  // terminal is attached as HISTORICAL detail only (no routing authority);
  // broken / conflicting legacy relations fail closed (S04 legacy behavior).
  // (S06 post-recovery Authority update) The no-cycle legacy cohort obeys the
  // SAME ambiguity-cohort gate (`cycle === undefined`): a duplicate Stage ID
  // among the no-cycle supports — a superseded member never exists without a
  // cycle, so any same-Stage duplicate counts — can never be projected as an
  // exact legacy closure.
  assertUnambiguousCycleSupport(typed, undefined, supportScope);
  const legacy = typed.filter(
    (fact) => fact.fact_kind === 'project_ready' && (fact.delivery_cycle_id ?? undefined) === undefined,
  );
  let planned: readonly string[] | undefined;
  for (const pr of legacy) {
    const closureError = verifyProjectReadySupportError(pr, authorizingFacts, supportScope);
    if (closureError !== undefined) statusFail(closureError);
    const prPlanned = pr.planned_stage_ids ?? [];
    if (planned !== undefined && JSON.stringify(prPlanned) !== JSON.stringify(planned)) {
      statusFail('conflicting legacy project_ready facts with different planned Stage IDs');
    }
    planned = prPlanned;
  }
  // (S49-C-T01 / PO-S49-C-04) The ONE legal idle observation takes precedence
  // over the legacy HISTORICAL detail: with no Execute working set, no open
  // cycle and no cycle-bearing terminal, a retained no-cycle legacy terminal is
  // HISTORY ONLY (no routing authority) and must never keep the store out of
  // idle. The legacy relation was validated ABOVE, so a damaged / conflicting
  // legacy relation stays a typed refusal instead of being read as `NONE`.
  if (!hasStageScopedExecuteCarrier(carrierCohort)) {
    return {
      state: 'NONE',
      project_ready: false,
      planned_stage_ids: [],
      accepted_stage_support_ids: [],
      exact_closure: false,
    };
  }
  if (legacy.length === 0) return undefined;
  // (S50-A-T01 / PO-S50-A-02 / PO-S50-A-07) A valid no-cycle legacy terminal is
  // echoed ONLY when the explicit address names that exact unit — the bare
  // observation never re-projects retained history as a ready conclusion (the
  // S49-C β-legacy working-set leg keeps the working set, not the conclusion).
  const legacyAddressed = addressedFactIdentities(opts);
  if (legacyAddressed === undefined || !legacyAddressed.has(legacy[0].fact_id)) {
    return {
      state: 'NONE',
      project_ready: false,
      planned_stage_ids: [],
      accepted_stage_support_ids: [],
      exact_closure: false,
    };
  }
  return {
    state: 'HISTORICAL_PROJECT_READY',
    project_ready: true,
    project_ready_ref: legacy[0].fact_id,
    planned_stage_ids: [...(planned ?? [])],
    accepted_stage_support_ids: cycleScopedAcceptedStageIds(authorizingFacts, undefined),
    exact_closure: true,
  };
}

/** Human renderer of the projection-only adjunct (.agents/contracts/brain/automation/runtime.md#/entities/current-terminal-public-status: renders `project_terminal=<state>`). */
export function formatProjectTerminalAdjunct(adjunct: MesProjectTerminalAdjunct): string {
  return `project_terminal=${adjunct.state}`;
}

// ---------------------------------------------------------------------------
// Public presentation seam (S49-B-T02 / PO-S49-B-08 / PO-S49-B-09)
// ---------------------------------------------------------------------------

/**
 * The internal display basis that NEVER crosses the public seam.
 *
 * (S49-B-T02) The delivery generation identity (`cycle_id` /
 * `delivery_cycle_id`), the enumerated accepted-stage support cohort
 * (`accepted_stage_support_ids`) and the closure flag (`exact_closure`) are part
 * of the Authority-owned INTERNAL projection shapes (`projectTerminalAdjunct`,
 * `projectCycleFilteredStatus`, `projectCycleFilteredDetail`), which keep them
 * byte for byte. Only the public presentation seam removes them: the plain
 * `status --json` / `status --detail --json` result and the human renderers.
 *
 * The filter is deliberately a pure projection of an already-computed
 * projection: it never re-derives a decision, never renames a field into an
 * alias that carries the same generation, and is reusable by every public
 * branch (including a future legal-idle branch).
 */
export const MES_PUBLIC_INTERNAL_DISPLAY_KEYS = [
  'cycle_id',
  'delivery_cycle_id',
  'accepted_stage_support_ids',
  'exact_closure',
] as const;

/** Public view of the terminal adjunct: no generation identity, no support cohort, no closure flag. */
export type MesProjectTerminalPublic = Omit<
  MesProjectTerminalAdjunct,
  'delivery_cycle_id' | 'accepted_stage_support_ids' | 'exact_closure' | 'project_ready_ref'
>;

/** Public view of the bounded detail: no generation identity, no support cohort, filtered terminal adjunct. */
export interface MesCycleFilteredDetailPublic
  extends Omit<MesDetailStatus, 'accepted_stage_support_ids' | 'project_terminal'> {
  readonly project_terminal?: MesProjectTerminalPublic;
}

/** Shallow key removal over the DECLARED public view (no re-derivation, no alias). */
function omitPublicKeys<T extends object, K extends string>(value: T, keys: readonly K[]): Omit<T, K> {
  const clone: Record<string, unknown> = { ...(value as unknown as Record<string, unknown>) };
  for (const key of keys) {
    delete clone[key];
  }
  return clone as unknown as Omit<T, K>;
}

/**
 * Public projection of the terminal adjunct (PO-S49-B-08 / S49-SR-01 F6 /
 * S49-SR08 F02 ruling — public surface must not carry support count / latest
 * stage): `state` / `project_ready` / `planned_stage_ids` stay public; the
 * internal generation identity, the enumerated support cohort, the closure flag
 * AND the `project_ready_ref` fact id do not — that id embeds the generation
 * (cycle) key, so publishing it leaked the cycle through an opaque-looking string.
 * The internal projection keeps it (the β legs still assert it internally).
 *
 * NOTE (S49-SR08 F02): this adjunct carries NO `accepted_stage_support_count` and
 * NO `latest_accepted_stage` field at all — the support set is an internal
 * judgement basis and every one of its forms (ids, count, latest member) is barred
 * from the public face. An earlier revision of this comment listed them as
 * "stay public", which contradicted that ruling; the comment is corrected here and
 * NO behaviour changes.
 */
export function projectPublicTerminalAdjunct(adjunct: MesProjectTerminalAdjunct): MesProjectTerminalPublic {
  return omitPublicKeys(adjunct, [
    'delivery_cycle_id',
    'accepted_stage_support_ids',
    'exact_closure',
    'project_ready_ref',
  ] as const);
}

/** Public projection of the bounded detail: generation identity / support cohort removed, terminal adjunct filtered. */
export function projectPublicCycleDetail(detail: MesDetailStatus): MesCycleFilteredDetailPublic {
  const terminal = detail.project_terminal;
  const filtered = omitPublicKeys(detail, ['cycle_id', 'accepted_stage_support_ids'] as const);
  return {
    ...filtered,
    ...(terminal !== undefined ? { project_terminal: projectPublicTerminalAdjunct(terminal) } : {}),
  };
}
