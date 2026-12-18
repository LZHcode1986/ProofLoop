/**
 * @proofloop/runtime — the ONE read-only current work-item query
 * (S88-A-T02 / PO-S88-03, PO-S88-04, PO-S88-05).
 *
 * Authority:
 *   - `tech-spec/contracts.md` §1.5 (the L2 record + its single generated
 *     artifact `mes/work-item-rows.ts`), §1.6 (the one read-only query face),
 *     §1.7 (result-time guidance — the consumer of the same rows);
 *   - `tech-spec/acceptance.md#/entities/E2E-92` / `#/entities/E2E-93`.
 *
 * What this module IS
 * -------------------
 * A PURE projection: it consumes the EXISTING currentness observation
 * (`MesDetailStatus` from `mes/status.ts#projectCycleFilteredDetail` — the same
 * bounded durable + Evidence merged read `status` uses) and the generated L2
 * artifact, and answers ONE question: which work item is current, and what must
 * be read for it.
 *
 * Consequences, all intended:
 *   - NO second currentness resolver: the selection reads the observation's own
 *     phase / planning window / slice states / task statuses. It never re-reads
 *     MES, Git or files, never parses a Plan, never writes.
 *   - The phase only NARROWS the candidate set; an item is selected only when
 *     the existing facts support exactly one. Genuine ambiguity (parallel lanes,
 *     an unobservable transition) and a missing field return the EXISTING typed
 *     gap families with a reason and the sections to read — never a guess.
 *   - (bounded repair — S100 execution selection; S100-J-T01 /
 *     `tech-spec/contracts.md#/entities/work-item-query-contract`
 *     「并行可运行集合」; ADR-090) EXECUTE selection excludes the lanes its OWN
 *     status projection has already proved non-runnable (`BLOCKED_BY` /
 *     `REPLAN`) BEFORE judging parallel ambiguity, and names each excluded lane
 *     (`excluded=<slice>:…`) instead of hiding it. When the caller hands over the
 *     read-side ASSEMBLY input (`RunnableSlicePlan`), the candidate set is decided
 *     from the accepted Plan instead of the observation alone: the assembly owner
 *     (`execute/stage-readiness.ts#readRunnableSliceObservations`) derives the
 *     per-Slice `depends_on` graph and the per-Slice obligation conclusion from
 *     the SAME single bounded accepted-Plan reader and the SAME readiness
 *     judgement `stage-readiness` uses, and this module only PROJECTS them (see
 *     `plannedRunnableMembers`) — no second reader, no second selector, no second
 *     readiness / impact classifier, no MES / Git / Plan read here. ≥2 independent
 *     runnable Slices therefore return the ordered `runnable_slices[]` observation
 *     instead of the uniqueness gap; exactly one runnable Slice, the cold-start
 *     `PLANNING` window and every other non-EXECUTE phase keep the existing
 *     single-item shape. An EMPTY runnable set
 *     is a decided answer: it fails closed naming every exclusion and never falls
 *     back to the observation-only selector, so a lane the accepted Plan does not
 *     declare can never be handed out as the current work item (bounded repair —
 *     `UNPLANNED_ACTIVE_LANE_SELECTED`, finding
 *     `mes:fact:finding:S100:S100-J:9c29859c…` / dispositions
 *     `mes:fact:finding_disposition:S100:d2fcd607…` and `…5c00959c…`).
 *   - The L2 record / allowed-result closure / §3.1 READ + handler / extra reads
 *     come from `WORK_ITEM_ROWS` + `WORKFLOW_POINTER_ROWS` (the two generated
 *     single-source artifacts). This module holds no work-item id table, no
 *     route table and no result-code list.
 *   - A role-result waiting frontier renders `pending` entries WITHOUT any
 *     destination key (no route code / READ pointer / handler): the destination
 *     is supplied only after the result arrives (`contracts.md` §1.6 / §1.7).
 *   - (S93-A-T02 / PO-S93-A-03) A Slice readiness the observation DERIVES from
 *     Task facts (`SLICE_CANDIDATE_READY`: every current Task COMPLETE) is marked
 *     as inferred in the existing `selected_by` token (`basis=task-facts-inferred`);
 *     it is never presented as the Worker's current declaration.
 *   - (S108-A-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
 *     §1.6「选取依据标注」) The answer NAMES the actual basis of the selection in
 *     the EXISTING `selected_by` token list — a projection-only increment: the
 *     `runnable_slices[]` set top level carries `basis=slice-depends-on-only`
 *     ONCE (membership / order come from the accepted Plan's OWN Slice-level
 *     `depends_on` graph plus the EXISTING readiness / effective-outcome
 *     conclusions), while every member and every single-item answer keeps its
 *     own tokens (the cold-start single item keeps `basis=accepted-plan`); a
 *     startable Task with NO dependency edge carries `basis=task-facts-only`
 *     (its basis is the Task facts / satisfied-Slice fallback — no produced
 *     output could have been consumed), and a Task with PROVEN dependency edges
 *     omits it. The labels only describe the selection: they never replace a
 *     named typed gap and never change selection, order or write-side authority.
 *   - (S93-A-T02 / PO-S93-A-04) The EXECUTE working set of this observation holds
 *     only the Slices that already appeared in facts: an empty active set stays a
 *     typed gap that claims nothing about the complete planned Slice set, and the
 *     closing-section readers it names are the existing §3.1 rows.
 *   - (bounded repair — cross-Slice dependency completion) A Task dependency
 *     edge is judged against the observation's OWN stage-level
 *     `TASK_COMPLETE` set, so a completed Task of ANOTHER Slice is a legal
 *     predecessor instead of a missing one (real shape: `S100-D-T02` depends
 *     on `S100-D-T01` + `S100-I-T01`). Only the CANDIDATE Tasks stay the
 *     lane's own, and a dependency no Task fact proves complete stays
 *     unresolved — the existing typed gap, never a guess.
 *   - (bounded repair — live CARRIED predecessor) When the read side supplied
 *     the accepted-Plan assembly input, that same frontier consumes the ONE
 *     satisfied-Slice relation the runnable set is built from: a predecessor
 *     whose Task fact left the current observation because its Slice is
 *     `CARRIED` is satisfied, not missing (real shape: `S100-D-T02` depends
 *     on the carried `S100-I`). An observation Task fact that is present and
 *     not complete still wins, and without the assembly input the dependency
 *     stays unresolved — the existing typed gap, never a guess.
 *   - The same function is the reusable projection S88-B / S88-C consume.
 */
import type { MesDetailStatus, MesSliceExecuteState, MesTaskExecuteState } from './status';
import {
  resolvePerResultTargetRow,
  resolveResultSelector,
  workItemById,
  type WorkItemPerResultEntry,
  type WorkItemRow,
} from './work-item-rows';
import { WORKFLOW_POINTER_ROWS, type WorkflowPointerRow } from './workflow-pointer-rows';

/** One applicable §3.1 pointer (the ONLY place READ / handler are rendered from). */
export interface WorkItemSpecPointer {
  readonly when: string;
  readonly read: string;
  readonly owner: string;
}

/** One `per_result` destination view: pending (no destination) or resolved. */
export interface WorkItemPerResultView {
  readonly status: 'pending' | 'ready';
  /**
   * The result code(s) / branch condition label(s) this entry covers — READY
   * entries only. A pending entry carries exactly its status and the awaited
   * role result (PO-S88-03): no branch label and no destination.
   */
  readonly results?: readonly string[];
  /** The role-result / event the item is waiting on (pending entries only). */
  readonly awaiting?: string;
  /** The automation-side §3.1 WHEN key (the route code) — ready workflow-row entries only. */
  readonly route_code?: string;
  /** The §3.1 READ pointer, verbatim — ready workflow-row entries only. */
  readonly read?: string;
  /** The §3.1 handler column, verbatim — ready workflow-row entries only. */
  readonly handler?: string;
  /** A non-§3.1 owner pointer (e.g. the acceptance-barrier refusal rule) — ready only. */
  readonly pointer?: string;
}

/** The current L2 work item plus its applicable pointers. */
export interface CurrentWorkItem {
  readonly id: string;
  readonly what: string;
  /** The closed allowed-result set, expanded from the owner constants / L2 selectors. */
  readonly allowed_results: readonly string[];
  /** The L2 `allowed_results` cell verbatim when the closure is not a code enum. */
  readonly allowed_results_text?: string;
  readonly per_result: readonly WorkItemPerResultView[];
  readonly completion_criteria: string;
  readonly milestone: string;
}

/** A successful query: the current item, its pointers and the currentness basis. */
export interface WorkItemQuerySuccess {
  readonly ok: true;
  readonly stage_id: string;
  readonly phase: string;
  readonly work_item: CurrentWorkItem;
  readonly pointers: readonly WorkItemSpecPointer[];
  /** The observation fields the selection actually used (independently checkable). */
  readonly selected_by: readonly string[];
}

/**
 * (S100-J-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
 * 「并行可运行集合」) ONE planned Slice of the current accepted Plan, exactly as
 * the read-side ASSEMBLY handed it over: the Plan's OWN Slice-level
 * `depends_on` declaration plus the ONE readiness conclusion of that Slice.
 * Projection-only input — the query itself never reads a Plan, a blob or MES.
 */
export interface RunnableSlicePlanEntry {
  readonly slice_id: string;
  /** The accepted Plan's `depends_on` cell, verbatim (declaration order, duplicates kept). */
  readonly depends_on: readonly string[];
  /**
   * The single readiness conclusion: this Slice's obligation is ALREADY
   * satisfied in the current integrated reality (ready / carried / pure
   * `EXISTING_SEAM` re-proven). Produced by the ONE readiness judgement.
   */
  readonly obligation_satisfied: boolean;
  /**
   * (bounded repair — S100 runtime read face; contracts §1.6 并行可运行集合) The
   * accepted Plan's OWN Task ids of this Slice in declaration order, exactly as
   * the ONE plan reader already projects them
   * (`AcceptedPlanSliceObligationFingerprint.task_ids`) — the SAME stable order
   * the successor-barrier owner
   * (`execute/successor-barrier.ts#selectNextReadyTask`) selects the first
   * dependency-ready Task by. A Slice whose observation carries several
   * dependency-ready Tasks is decided by this ONE declared order instead of a
   * member-level typed gap that would blind the whole runnable set. Absent means
   * the read-side assembly did not hand the order over: the existing typed gap
   * stays and nothing is guessed.
   */
  readonly task_ids?: readonly string[];
  /**
   * (S121-A-T02 / PO-S121-A-04; `tech-spec/contracts.md#/entities/historical-output-availability-and-redo`
   * 「消费者」) The Tasks of THIS Slice whose produced output the ONE availability
   * owner has DETERMINED unavailable in the current consumer basis while the
   * current accepted Plan still requires them. The Slice is `IMPACTED` (not
   * ready); its first dependency-ready redo Task is offered through the EXISTING
   * `execute.task.start` frontier with the `OUTPUT_UNAVAILABLE_REDO` reason —
   * never a §2.0 gap and never a second Task-selection rule. Absent means no
   * decided-unavailable output: the existing frontier / typed gap stays.
   */
  readonly redo_task_ids?: readonly string[];
  /**
   * (S133-B-T01) The SAME shared Slice-prerequisite conclusion in this Slice's
   * actual consumer basis. `false` names waiting / unprovable predecessor input;
   * absent keeps the historical projection behaviour unchanged.
   */
  readonly prerequisite_satisfied?: boolean;
  readonly prerequisite_gap?: string;
  /**
   * (S133-B-T03) True only when the assembly consumed and satisfied a real
   * consumer-side availability conclusion for a non-empty Slice `depends_on`.
   * The work-item label boundary uses it to omit `basis=task-facts-only` on a
   * new-Plan Task that itself carries no Task-level dependency edge.
   */
  readonly prerequisite_verified?: boolean;
}

/**
 * (S107-B-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
 * 「Task frontier 的读面依据」) ONE Task's CONSUMER-SIDE startability conclusion,
 * derived by the read-side assembly (`execute/stage-readiness.ts`) from the SAME
 * digest-verified accepted Plan Task edges plus the ONE existing effective
 * outcome / produced-output availability owner. Projection-only input: the query
 * only consumes it and never re-reads MES, Git or the Plan.
 */
export interface RunnableTaskFrontierEntry {
  readonly task_id: string;
  /** The accepted Plan's OWN Task-level dependency edges, in declaration order. */
  readonly depends_on_task_ids: readonly string[];
  /**
   * The consumer basis every edge was proved at: the unique current-generation
   * authorizing Work's `git_basis` (HEAD + canonical worktree), or — only for a
   * lane that carries no current-generation Work — the legal cold-start project
   * root `.` at its ACTUAL HEAD.
   */
  readonly consumer_basis?: { readonly head: string; readonly worktree: string };
  /** Every accepted dependency edge is proven USABLE in that consumer basis. */
  readonly dependencies_proved: boolean;
  /** The named unprovable input when `dependencies_proved` is false (never a licence). */
  readonly unproven?: string;
}

/**
 * The closed projection-only runnable-slice input of ONE observation: the
 * current accepted generation's exact Plan identity (independently checkable)
 * and every planned Slice in that Plan's OWN declaration order.
 */
export interface RunnableSlicePlan {
  readonly accepted_plan_ref: string;
  readonly accepted_plan_digest: string;
  readonly plan_git_basis_head: string;
  readonly slices: readonly RunnableSlicePlanEntry[];
  /**
   * (S107-B-T01 / contracts §1.6「Task frontier 的读面依据」) The read side's
   * consumer-side Task frontier conclusions of the SAME assembly, one per Task
   * of the accepted Plan in declaration order. Absent means the read side handed
   * no Task-level conclusion over, so a Task with a dependency edge (or any Task
   * of an assembly-supplied set) keeps the EXISTING named typed gap instead of a
   * guessed `execute.task.start`.
   */
  readonly task_frontiers?: readonly RunnableTaskFrontierEntry[];
}

/** ONE member of the ordered parallel observation: the Slice and ITS current frontier. */
export interface RunnableSliceView {
  readonly slice_id: string;
  readonly work_item: CurrentWorkItem;
  readonly pointers: readonly WorkItemSpecPointer[];
  /** The lane fields this member's frontier actually used (same token shape as the single-item answer). */
  readonly selected_by: readonly string[];
}

/**
 * The ordered parallel runnable observation (`runnable_slices[]`): projection
 * only, never a durable fact / MES field / request field / CLI surface.
 *
 * It replaces the single-item shape ONLY where the read side proved ≥2 mutually
 * independent runnable Slices of the accepted Plan; exactly one runnable Slice
 * and every non-cold-start phase keep the existing single-item shape. The
 * cold-start window (contracts §1.6 / ADR-093) supplies THIS answer while
 * `phase` stays `PLANNING`.
 */
export interface WorkItemQueryRunnableSuccess {
  readonly ok: true;
  readonly stage_id: string;
  readonly phase: string;
  readonly runnable_slices: readonly RunnableSliceView[];
  /**
   * The basis of the whole set: the phase, the member count, the exact accepted
   * Plan identity the ordering came from and every named exclusion.
   */
  readonly selected_by: readonly string[];
}

/** A typed gap: the existing families, with the reason and the sections to read. */
export interface WorkItemQueryGap {
  readonly ok: false;
  readonly code: 'AUTHORITY_GAP' | 'RUNTIME.INPUT_INVALID';
  readonly message: string;
  /** The candidate ids / slice ids / task ids when the facts are genuinely ambiguous. */
  readonly candidates?: readonly string[];
  /** The §3.1 rows to read while the gap is resolved. */
  readonly read: readonly WorkItemSpecPointer[];
}

export type WorkItemQueryResult = WorkItemQuerySuccess | WorkItemQueryRunnableSuccess | WorkItemQueryGap;

/**
 * The answer of a query WITHOUT a read-side runnable-slice input: the existing
 * single-item shape or a typed gap — never a parallel set.
 */
export type WorkItemQuerySingleResult = WorkItemQuerySuccess | WorkItemQueryGap;

/** One selection: the current item, the waiting role-result (if any), and the basis. */
interface Selection {
  readonly id: string;
  readonly awaiting?: string;
  readonly selectedBy: readonly string[];
}

/**
 * ONE runnable planned Slice together with its projected frontier. A frontier
 * that cannot be decided stays the existing typed gap (fail closed, no guess).
 */
interface RunnableMember {
  readonly sliceId: string;
  readonly frontier: Selection | WorkItemQueryGap;
}

/** The ordered parallel selection the projection renders as `runnable_slices[]`. */
interface RunnableSelection {
  readonly members: readonly RunnableMember[];
  /** Every named exclusion of this selection (`excluded=<slice>:<reason>`). */
  readonly tokens: readonly string[];
}

/** Compare two Slice ids by their UTF-8 bytes (the declared stable tie-break). */
function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'));
}

const PHASE_PLANNING = 'PLANNING';
const PHASE_EXECUTE = 'EXECUTE';
const PHASE_REVIEW = 'REVIEW';
const PHASE_STAGE_ACCEPTED = 'STAGE_ACCEPTED';

/** The §3.1 row of one WHEN key, or `undefined` when §3.1 no longer declares it. */
function pointerOf(when: string): WorkflowPointerRow | undefined {
  return WORKFLOW_POINTER_ROWS.find((row) => row.when === when);
}

function specPointerOf(when: string): WorkItemSpecPointer | undefined {
  const row = pointerOf(when);
  return row === undefined ? undefined : { when: row.when, read: row.read, owner: row.owner };
}

function gap(
  code: WorkItemQueryGap['code'],
  message: string,
  readWhens: readonly string[],
  candidates?: readonly string[],
): WorkItemQueryGap {
  const read = readWhens.map((when) => specPointerOf(when)).filter((row): row is WorkItemSpecPointer => row !== undefined);
  return {
    ok: false,
    code,
    message,
    ...(candidates === undefined ? {} : { candidates }),
    read,
  };
}

/**
 * The dependency-ready frontier of ONE lane's current Tasks, judged against
 * the completion facts the WHOLE observation carries (existing facts only).
 *
 * (bounded repair — cross-Slice dependency completion) The observation holds
 * ONE stage-level Task list (`MesDetailStatus.tasks`), so a legal cross-Slice
 * predecessor — a Task of ANOTHER Slice of the same accepted Plan that its own
 * Task fact proves `TASK_COMPLETE` — is complete in exactly the same facts.
 * Judging completion from this lane's Tasks alone therefore read a satisfied
 * predecessor as unresolved and produced a false "no dependency-ready Task"
 * gap (real shape: S100-D-T02 depends on S100-D-T01 + S100-I-T01).
 *
 * (bounded repair — live CARRIED predecessor) The SAME reading also consumes
 * the read side's ONE satisfied-Slice decision whenever the caller supplied
 * the accepted-Plan assembly input: a predecessor whose Task fact has LEFT the
 * current observation because its Slice is `CARRIED` (its accepted-Plan
 * obligation is already met by the carried output — real shape: `S100-I`) is
 * not unproven. The frontier reads that conclusion through `satisfiedSliceOf`
 * — the very closure `plannedRunnableMembers` builds the runnable set from —
 * so no second carry / currentness rule, no Plan read and no old-generation
 * Task fact reintroduction happens here.
 *
 * The boundary stays: only the CANDIDATE set is this lane's own Tasks (never a
 * Task of another Slice); a Task fact this observation DOES carry stays the
 * direct evidence and is never overridden, so a dependency that is present and
 * not `TASK_COMPLETE` remains unresolved; and a dependency with neither a
 * completion fact nor a satisfied Slice behind it stays unresolved — the query
 * never guesses it.
 */
function taskFrontier(
  tasks: readonly MesTaskExecuteState[],
  completeTaskIds: ReadonlySet<string>,
  observedTaskIds: ReadonlySet<string>,
  satisfiedSliceOf?: (sliceId: string) => boolean,
): readonly MesTaskExecuteState[] {
  return tasks.filter(
    (task) =>
      task.task_status !== 'TASK_COMPLETE' &&
      task.blocked_by === undefined &&
      task.depends_on_task_ids.every((dependency) => dependencyProved(dependency, completeTaskIds, observedTaskIds, satisfiedSliceOf)),
  );
}

/**
 * ONE dependency edge of a candidate Task: is the predecessor complete in the
 * facts this observation carries, or — when the read side proved it — satisfied
 * through its own Slice?
 *
 *  - a `TASK_COMPLETE` Task fact of the SAME stage-level list is the direct
 *    completion fact (cross-Slice included);
 *  - otherwise an observation Task fact stays authoritative: a dependency this
 *    observation carries and does not prove complete is never overridden by a
 *    Slice-level conclusion;
 *  - only a dependency whose Task fact is ABSENT may be satisfied by the
 *    read-side satisfied-Slice relation (a `CARRIED` Slice carries no current
 *    Task fact), and only for a Slice that relation actually declares.
 */
function dependencyProved(
  dependencyTaskId: string,
  completeTaskIds: ReadonlySet<string>,
  observedTaskIds: ReadonlySet<string>,
  satisfiedSliceOf: ((sliceId: string) => boolean) | undefined,
): boolean {
  if (completeTaskIds.has(dependencyTaskId)) return true;
  if (satisfiedSliceOf === undefined) return false;
  if (observedTaskIds.has(dependencyTaskId)) return false;
  return satisfiedSliceOf(sliceOfTaskId(dependencyTaskId));
}

/**
 * Every Task id the observation reports `TASK_COMPLETE` — the stage-level
 * completion set a dependency edge is judged against (never a second
 * completion rule: `task_status` of the same current Task facts).
 */
function completeTaskIdsOf(detail: MesDetailStatus): ReadonlySet<string> {
  return new Set(
    (detail.tasks ?? []).filter((task) => task.task_status === 'TASK_COMPLETE').map((task) => task.task_id),
  );
}

/**
 * Every Task id the observation carries AT ALL — the direct task-level facts a
 * dependency edge must respect even when they contradict a Slice-level
 * conclusion (present and not `TASK_COMPLETE` stays unresolved).
 */
function observedTaskIdsOf(detail: MesDetailStatus): ReadonlySet<string> {
  return new Set((detail.tasks ?? []).map((task) => task.task_id));
}

/**
 * The Slice a canonical Task id belongs to — the SAME derivation the readiness
 * assembly uses for the planned Slice set (`<slice>-<task>`, the last `-` starts
 * the Task segment), never a second id grammar: the observation carries ONE
 * stage-level Task list, and a lane's frontier may only see ITS OWN Tasks.
 */
function sliceOfTaskId(taskId: string): string {
  return taskId.slice(0, taskId.lastIndexOf('-'));
}

/**
 * (bounded repair — S100 runtime read face; contracts §1.6 并行可运行集合) THE
 * dependency-ready Task of a Slice whose observation carries SEVERAL of them:
 * the first of the accepted Plan's OWN per-Slice Task declaration order — the
 * SAME stable order the ONE plan reader already projects (`task_ids`) and the
 * successor-barrier owner (`execute/successor-barrier.ts#selectNextReadyTask`)
 * takes the first ready Task from. This is a projection of an EXISTING declared
 * order, never a second selector: no fact_id, time or numeric-suffix ordering
 * is invented here.
 *
 * `undefined` means the order cannot decide the frontier — it was not supplied
 * (the caller carries no accepted-Plan input), it names none of the ready
 * candidates, or a ready candidate is a Task the accepted Plan does not declare
 * (an observation / Plan contradiction) — so the EXISTING typed gap stays and
 * no Task is guessed.
 */
function taskOfDeclaredOrder(
  frontier: readonly MesTaskExecuteState[],
  taskOrder: readonly string[] | undefined,
): MesTaskExecuteState | undefined {
  if (taskOrder === undefined) return undefined;
  const declared = new Set(taskOrder);
  if (!frontier.every((task) => declared.has(task.task_id))) return undefined;
  for (const taskId of taskOrder) {
    const ready = frontier.find((task) => task.task_id === taskId);
    if (ready !== undefined) return ready;
  }
  return undefined;
}

/**
 * (S107-B-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
 * 「Task frontier 的读面依据」) Is this Task's `execute.task.start` frontier
 * PROVEN by the read side?
 *
 * The read side derives, from the SAME digest-verified accepted Plan and the ONE
 * existing effective-outcome / produced-output availability owner, one closed
 * conclusion per Task: the accepted Plan's own dependency edges plus whether
 * every one of them is proven AVAILABLE in the consumer basis (the unique
 * current-generation Work's `git_basis`, or the legal cold-start project root).
 * This projection only CONSUMES that conclusion — it never re-reads MES / Git /
 * the Plan and never invents a second availability rule.
 *
 * Every undecidable answer is the EXISTING typed gap:
 *   - a withheld conclusion (unproven basis / output, or the owner's own typed
 *     refusal) names the unprovable input;
 *   - a durable Task fact whose dependency edges CONTRADICT the digest-verified
 *     accepted blob is never papered over;
 *   - a Task the read side concluded nothing about (or a Task with dependency
 *     edges under an observation-only projection) is never started on the
 *     strength of the completion facts alone. Only a Task with NO dependency
 *     edge keeps the observation-only start (there is no produced output whose
 *     availability could be unproven).
 */
function taskStartabilityOf(
  task: MesTaskExecuteState,
  concluded: ReadonlyMap<string, RunnableTaskFrontierEntry> | undefined,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const observedEdges = [...task.depends_on_task_ids];
  const renderEdges = (edges: readonly string[]): string => edges.map((edge) => JSON.stringify(edge)).join(', ');
  if (concluded === undefined) {
    return observedEdges.length === 0
      ? { ok: true }
      : {
          ok: false,
          reason: `its accepted dependency edge(s) ${renderEdges(observedEdges)} carry no consumer-side availability conclusion from the read-side assembly`,
        };
  }
  const conclusion = concluded.get(task.task_id);
  if (conclusion === undefined) {
    return {
      ok: false,
      reason: 'the read-side assembly concluded no consumer-side availability for it (no Task frontier input)',
    };
  }
  const acceptedEdges = [...conclusion.depends_on_task_ids];
  if (!sameTaskEdges(acceptedEdges, observedEdges)) {
    return {
      ok: false,
      reason: `the observed Task dependency edges [${renderEdges(observedEdges)}] contradict the digest-verified accepted Plan edges [${renderEdges(acceptedEdges)}]`,
    };
  }
  if (!conclusion.dependencies_proved) {
    return {
      ok: false,
      reason: conclusion.unproven ?? 'its accepted dependency edges are not proven available in the consumer basis',
    };
  }
  return { ok: true };
}

/** Order-insensitive equality of TWO Task dependency edge sets (a duplicate is a contradiction). */
function sameTaskEdges(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return sortedLeft.every((edge, index) => edge === sortedRight[index]);
}

/**
 * The machine-readable `selected_by` / gap token of ONE provably non-runnable
 * lane (`BLOCKED_BY` / `REPLAN`): the lane stays NAMED, together with the
 * existing projection's own reason — an exclusion never hides real pending work.
 */
function nonRunnableToken(lane: MesSliceExecuteState): string {
  return `excluded=${lane.slice_id}:${lane.state === 'REPLAN' ? 'replan' : `blocked_by=${lane.blocked_by ?? 'unobservable'}`}`;
}

/**
 * The current frontier of ONE lane the observation actually carries (existing
 * L2 items only). Every undecidable branch stays the EXISTING typed gap — the
 * query never guesses a Task, an item or a route.
 */
function selectLaneFrontier(
  slice: MesSliceExecuteState,
  detail: MesDetailStatus,
  excludedTokens: readonly string[],
  satisfiedSliceOf?: (sliceId: string) => boolean,
  phase: string = PHASE_EXECUTE,
  /**
   * The accepted Plan's OWN per-Slice Task declaration order (projection-only
   * input; see `RunnableSlicePlanEntry.task_ids`). It decides a frontier of
   * several dependency-ready Tasks by the ONE stable declared order.
   */
  taskOrder?: readonly string[],
  /**
   * (S107-B-T01 / contracts §1.6「Task frontier 的读面依据」) The read side's
   * per-Task consumer-side conclusion (see `RunnableSlicePlan.task_frontiers`).
   * Absent means the caller handed no Task-level conclusion over.
   */
  taskStartability?: ReadonlyMap<string, RunnableTaskFrontierEntry>,
  /**
   * (S121-A-T02 / PO-S121-A-04) The Tasks of THIS Slice whose produced output is
   * DETERMINED unavailable in the consumer basis while the current Plan still
   * requires them. When the observed Task facts offer no frontier (a still-required
   * Task may even carry an old TASK_COMPLETE), the first dependency-ready redo Task
   * in the accepted Plan declaration order is offered through the EXISTING
   * `execute.task.start` item with the `OUTPUT_UNAVAILABLE_REDO` reason. Every
   * unproven dependency keeps the EXISTING named typed gap (wait).
   */
  redoTaskIds?: readonly string[],
  /**
   * (S133-B-T03 / contracts §1.6「选取依据标注」) Whether THIS Slice's
   * prerequisite acceptance consumed a real consumer-side availability
   * conclusion (non-empty accepted Slice `depends_on` proved in the actual
   * consumer basis). Such a Task frontier MUST omit `basis=task-facts-only`
   * even when the new-Plan Task itself carries no Task-level dependency edge.
   */
  sliceAvailabilityConsumed: boolean = false,
): Selection | WorkItemQueryGap {
  if (slice.state === 'EXECUTING') {
    if (slice.current_work_ref === undefined) {
      // (bounded repair — contracts §1.6 旧代 lane 输入语义 / ADR-093) A lane whose
      // Work facts are ALL provably superseded has ZERO current-generation
      // authorizing Work, so it is an UNSTARTED current-generation Slice — the
      // existing lane preparation item that CREATES / REUSES the lane worktree and
      // opens the current-generation Work behind `execute.lane.start`. Its old
      // Work stays history: never resumed, never rewritten, never a fabricated
      // Work. The token comes from the observation itself, so an unproven current
      // generation keeps the typed gap below.
      if (isOldGenerationOnlyLane(slice)) {
        return selectUnstartedSliceFrontier(slice.slice_id, phase, 'no-current-work-fact');
      }
      // `worktree create` is not a durable fact, so "no lane Work fact" cannot
      // prove whether the canonical lane worktree exists yet. The two items are
      // the real candidate pair; Brain resolves with the existing Git fact.
      return gap(
        'AUTHORITY_GAP',
        `no unique current work item: Slice ${slice.slice_id} has no lane Work fact (worktree create is not durable)`,
        ['WORKER_RESULT'],
        ['execute.lane-worktree', 'execute.lane.start'],
      );
    }
    // The observation's Task list is STAGE-level: this lane's frontier may only
    // CANDIDATE the Tasks its own Slice id names (the canonical `<slice>-<task>`
    // id), while a dependency edge is judged against the SAME observation's
    // stage-level completion set — a completed Task of another Slice is a legal
    // predecessor (cross-Slice dependency), never a missing one. A predecessor
    // whose Slice the read side already proved satisfied (`CARRIED`) carries no
    // current Task fact at all; the frontier consumes that ONE relation
    // (`satisfiedSliceOf`) instead of demanding the fact the carry dropped.
    const tasks = (detail.tasks ?? []).filter((task) => sliceOfTaskId(task.task_id) === slice.slice_id);
    const frontier = taskFrontier(tasks, completeTaskIdsOf(detail), observedTaskIdsOf(detail), satisfiedSliceOf);
    // (S121-A-T02 / PO-S121-A-04; contracts
    // `#/entities/historical-output-availability-and-redo`「消费者」) A DECIDED
    // `unavailable` produced output makes the still-required Task a REDO frontier:
    // its old Task fact / old outcome is not reusable HERE, so the first
    // dependency-ready redo Task in the accepted Plan declaration order is offered
    // through the EXISTING start item. The dependency conclusion still has to prove
    // every accepted edge (`dependencies_proved`); otherwise the EXISTING named
    // typed gap stays (a real unsatisfied dependency waits — never a guessed start).
    if (frontier.length === 0 && redoTaskIds !== undefined && redoTaskIds.length > 0) {
      const declaredOrder = (taskOrder ?? []).filter((taskId) => redoTaskIds.includes(taskId));
      const redoTaskId = declaredOrder[0] ?? redoTaskIds[0];
      const redoConclusion = redoTaskId === undefined ? undefined : taskStartability?.get(redoTaskId);
      if (redoTaskId === undefined || redoConclusion === undefined || !redoConclusion.dependencies_proved) {
        return gap(
          'AUTHORITY_GAP',
          `no current work item: the decided-unavailable Task ${redoTaskId ?? `(undeclared) of Slice ${slice.slice_id}`} is not startable — ${
            redoConclusion?.unproven ?? 'the read-side assembly carries no consumer-side availability conclusion for it'
          }`,
          ['WORKER_RESULT'],
          redoTaskId === undefined ? undefined : [redoTaskId],
        );
      }
      return {
        id: 'execute.task.start',
        selectedBy: [
          `phase=${phase}`,
          `slice=${slice.slice_id}`,
          'slice_state=EXECUTING',
          `work=${slice.current_work_ref}`,
          `task=${redoTaskId}`,
          'task_status=PLANNED',
          'redo=OUTPUT_UNAVAILABLE_REDO',
          ...excludedTokens,
        ],
      };
    }
    if (frontier.length === 0) {
      return gap(
        'AUTHORITY_GAP',
        `no current work item: Slice ${slice.slice_id} has no dependency-ready Task (check task facts)`,
        ['WORKER_RESULT'],
        tasks.map((task) => task.task_id),
      );
    }
    // (bounded repair — S100 runtime read face; contracts §1.6 并行可运行集合) A
    // Slice whose observation carries SEVERAL dependency-ready Tasks is decided by
    // the accepted Plan's OWN stable Task declaration order (`taskOrder`) — the
    // order the successor-barrier owner selects the first ready Task by — never by
    // a member-level gap that would blind the whole runnable set, and never by
    // fact_id / time / numeric-suffix order. Only an order that cannot decide the
    // frontier keeps the EXISTING typed gap.
    const task = frontier.length === 1 ? frontier[0] : taskOfDeclaredOrder(frontier, taskOrder);
    if (task === undefined) {
      return gap(
        'AUTHORITY_GAP',
        `no unique current work item: ${frontier.length} dependency-ready Tasks in Slice ${slice.slice_id}`,
        ['WORKER_RESULT'],
        frontier.map((ready) => ready.task_id),
      );
    }
    const base = [`phase=${phase}`, `slice=${slice.slice_id}`, 'slice_state=EXECUTING', `work=${slice.current_work_ref}`, `task=${task.task_id}`, ...excludedTokens];
    if (task.task_status === 'PLANNED') {
      // (S107-B-T01 / contracts §1.6「Task frontier 的读面依据」) A start frontier is
      // delivered ONLY when the read side proved the Task's consumer-side
      // availability. Every unproven / contradicted / un-concluded input keeps the
      // EXISTING typed gap, naming the Task and the unprovable input.
      const startable = taskStartabilityOf(task, taskStartability);
      if (!startable.ok) {
        return gap(
          'AUTHORITY_GAP',
          `no current work item: Task ${task.task_id} is not startable — ${startable.reason}`,
          ['WORKER_RESULT'],
          [task.task_id],
        );
      }
      // (S108-A-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
      // (S108-A-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
      // §1.6「选取依据标注」; S133-B-T03 label boundary) The label names the
      // pure-Task-facts basis ONLY when neither a Task dependency edge nor a
      // non-empty Slice prerequisite availability conclusion was consumed. A
      // verified consumer-side availability / integrated / carried Slice
      // prerequisite omits it; an unprovable basis stays the EXISTING typed
      // gap above — the label never substitutes a refusal.
      return {
        id: 'execute.task.start',
        selectedBy: [
          ...base,
          'task_status=PLANNED',
          ...(task.depends_on_task_ids.length === 0 && !sliceAvailabilityConsumed ? ['basis=task-facts-only'] : []),
        ],
      };
    }
    if (task.task_status === 'IN_PROGRESS') {
      return { id: 'execute.task-result', awaiting: 'worker_result', selectedBy: [...base, 'task_status=IN_PROGRESS'] };
    }
    if (task.task_status === 'TASK_RESULT_SUBMITTED') {
      return { id: 'execute.task-result.accept', selectedBy: [...base, 'task_status=TASK_RESULT_SUBMITTED'] };
    }
    return gap(
      'AUTHORITY_GAP',
      `no current work item: Task ${task.task_id} carries an unsupported state ${JSON.stringify(task.task_status)}`,
      ['WORKER_RESULT'],
    );
  }

  const sliceBasis = [`phase=${phase}`, `slice=${slice.slice_id}`, `slice_state=${slice.state}`, ...excludedTokens];
  if (slice.state === 'SLICE_CANDIDATE_READY') {
    // The existing projection names this frontier's owner/wait as
    // code-verifier / verifier_result (`status.ts#semanticOwnerOf`), so the
    // current work item is the CV result; the query keeps that single source.
    //
    // (S93-A-T02 / PO-S93-A-03) This Slice state is an INFERENCE from Task facts
    // (`status.ts`: every current Task COMPLETE), never the Worker's current
    // declaration — a Worker submits `SLICE_CANDIDATE_READY` as a Result, and a
    // missing declaration is fetched from the Worker that still holds that Work
    // (`agent-lifecycle.md#5.1`). The inference therefore rides the existing
    // `selected_by` as the Authority's own token shape (`tech-spec/contracts.md#1.6`:
    // 派生汇总状态须显式标注推断性质), so a consumer can never read this
    // readiness as the declaration itself.
    return {
      id: 'execute.cv-result',
      awaiting: 'verifier_result',
      selectedBy: [...sliceBasis, 'basis=task-facts-inferred'],
    };
  }
  if (slice.state === 'CV_PASSED') {
    return { id: 'execute.slice-output', selectedBy: sliceBasis };
  }
  if (slice.state === 'READY_TO_INTEGRATE') {
    return { id: 'execute.integration-apply', selectedBy: sliceBasis };
  }
  if (slice.state === 'INTEGRATED' || slice.state === 'CLEANUP_PENDING') {
    return { id: 'execute.lane-cleanup', selectedBy: sliceBasis };
  }
  return gap('AUTHORITY_GAP', `no current work item: Slice ${slice.slice_id} carries unsupported state ${JSON.stringify(slice.state)}`, ['WORKER_RESULT']);
}

/**
 * (bounded repair — `tech-spec/contracts.md#/entities/work-item-query-contract`
 * 旧代 lane 输入语义 / ADR-093 §1.6) Is this lane row PROVABLY old generation
 * only? The observation's OWN `superseded_work_refs` token is present exactly
 * when EVERY Work fact the lane carries is provably superseded (zero
 * current-generation authorizing Work). Absent means the lane's Work is
 * genuinely missing (the worktree is not a durable fact) or its current
 * generation cannot be uniquely proven (several authorizing Works, an
 * unverifiable / misbound one) — then the EXISTING typed gap stays.
 */
function isOldGenerationOnlyLane(slice: MesSliceExecuteState): boolean {
  return slice.superseded_work_refs !== undefined && slice.superseded_work_refs.length > 0;
}

/**
 * The accepted-Plan frontier of ONE planned Slice the CURRENT generation carries
 * no authorizing lane Work for: the existing lane preparation item (which CREATES
 * or REUSES the canonical lane worktree), never a lane state the facts do not
 * carry, never a fabricated Work, and never a resumed old-generation Work. The
 * source of the inference is named in the existing token shape; `laneToken` says
 * WHICH fact is absent — no lane fact at all, or a lane row whose
 * current-generation attempt carries no authorizing Work (ADR-093 §1.6).
 */
function selectUnstartedSliceFrontier(
  sliceId: string,
  phase: string,
  laneToken: string = 'no-lane-fact',
): Selection {
  return {
    id: 'execute.lane-worktree',
    selectedBy: [`phase=${phase}`, `slice=${sliceId}`, `lane=${laneToken}`, 'basis=accepted-plan'],
  };
}

/**
 * (S100-J-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
 * 「并行可运行集合」; ADR-090; cold-start window ADR-093) The accepted Plan's OWN
 * runnable Slice set of ONE observation (the EXECUTE working set OR the
 * cold-start `PLANNING` window), in the deterministic output order.
 *
 * A planned Slice is a member when — from the SAME inputs the other read faces
 * already consume:
 *   - its lane is not already satisfied (`CLEANED`, or `CARRIED` by the narrow
 *     carry leg) and is neither `BLOCKED_BY` nor `REPLAN`; both stay NAMED
 *     through the existing `excluded=<slice>:…` tokens, and an observed lane the
 *     current accepted Plan does not declare is named `not-in-accepted-plan` —
 *     an exclusion never hides real pending work;
 *   - its implementation obligation is NOT yet satisfied in the current
 *     integrated reality (the ONE readiness conclusion) — a ready / carried /
 *     pure-`EXISTING_SEAM`-proven Slice is never re-implemented — OR its lane
 *     carries the CURRENT cleanup obligation (`INTEGRATED` / `CLEANUP_PENDING`),
 *     which is visible through the existing single-item cleanup item instead of
 *     being read as a new implementation lane;
 *   - every Slice its accepted-Plan `depends_on` names is already satisfied, so
 *     an unsatisfied descendant never enters the set and is never started early.
 *   - a lane row that still projects `EXECUTING` while it carries ZERO
 *     current-generation authorizing Work is the OLD generation's lane: it is
 *     consumed as an unstarted current-generation Slice (`execute.lane-worktree`,
 *     `lane=no-current-work-fact`), never as a resumed Work and never through the
 *     current-generation no-Work gap. In the cold-start window the window itself
 *     proves it (zero current-generation execute-scope facts); OUTSIDE the window
 *     the SAME conclusion needs the lane's own provable supersession token
 *     (`MesSliceExecuteState.superseded_work_refs`, contracts §1.6 旧代 lane 输入
 *     语义 / ADR-093), so a current-generation Work that is merely unproven keeps
 *     the existing typed gap;
 *
 * Ordering is for DETERMINISM only (the Plan's declaration order, then the Slice
 * id's UTF-8 byte order as the stable tie-break); it never serialises Slices that
 * are genuinely independent. Nothing is guessed: an unprovable member frontier
 * stays the existing typed gap.
 */
function plannedRunnableMembers(
  detail: MesDetailStatus,
  plan: RunnableSlicePlan,
  oldGenerationOnlySliceIds?: ReadonlySet<string>,
): readonly RunnableMember[] {
  // The projected phase token is the observation's OWN phase: EXECUTE keeps the
  // existing tokens byte for byte, and the cold-start window (ADR-093) names
  // PLANNING because that is the phase the query still reports there.
  const phase = detail.phase ?? PHASE_EXECUTE;
  // THE cold-start window of THIS observation: no CURRENT-generation
  // execute-scope fact (the phase predicate's own `PLANNING`) while the Planning
  // window value is the current accepted Plan. Only then is an old-generation
  // lane row consumed as an unstarted current-generation Slice (§1.6).
  const coldStart = phase === PHASE_PLANNING && detail.planning === 'accepted';
  const planned = new Map<string, RunnableSlicePlanEntry>();
  const declarationOrder = new Map<string, number>();
  for (const entry of plan.slices) {
    if (planned.has(entry.slice_id)) continue;
    declarationOrder.set(entry.slice_id, planned.size);
    planned.set(entry.slice_id, entry);
  }
  const lanes = new Map<string, MesSliceExecuteState>();
  for (const lane of detail.slices ?? []) lanes.set(lane.slice_id, lane);
  // THE ONE satisfied-Slice decision of this projection: the accepted-Plan
  // readiness conclusion for a declared Slice, or the lane's own `CARRIED` /
  // `CLEANED` state. It decides membership (`runnable`) AND is handed to the
  // Task frontier as the dependency-satisfaction relation, so a carried
  // predecessor is judged by the SAME decision — never a second rule.
  const satisfied = (sliceId: string): boolean => {
    const entry = planned.get(sliceId);
    if (entry === undefined) return false;
    if (entry.obligation_satisfied) return true;
    const lane = lanes.get(sliceId);
    return lane !== undefined && (lane.state === 'CARRIED' || lane.state === 'CLEANED');
  };
  const runnable = [...planned.values()].filter((entry) => {
    const lane = lanes.get(entry.slice_id);
    if (lane !== undefined && (lane.state === 'CLEANED' || lane.state === 'CARRIED')) return false;
    if (lane !== undefined && (lane.state === 'BLOCKED_BY' || lane.state === 'REPLAN')) return false;
    if (entry.prerequisite_satisfied === false) return false;
    if (lane !== undefined && (lane.state === 'INTEGRATED' || lane.state === 'CLEANUP_PENDING')) return true;
    if (entry.obligation_satisfied) return false;
    return entry.depends_on.every(satisfied);
  });
  runnable.sort((left, right) => {
    const byDeclaration = (declarationOrder.get(left.slice_id) ?? 0) - (declarationOrder.get(right.slice_id) ?? 0);
    return byDeclaration !== 0 ? byDeclaration : compareUtf8(left.slice_id, right.slice_id);
  });
  // (S107-B-T01 / contracts §1.6「Task frontier 的读面依据」) THE ONE consumer-side
  // Task frontier conclusion the assembly handed over, keyed by Task id. An
  // assembly-supplied input WITHOUT a conclusion proves nothing about a Task's
  // consumer-side availability, so such a Task is refused instead of guessed —
  // the observation-only projection (no assembly input at all) keeps the existing
  // behaviour and is gated by `taskStartabilityOf` itself.
  const taskStartability = new Map((plan.task_frontiers ?? []).map((frontier) => [frontier.task_id, frontier]));
  return runnable.map((entry) => {
    const lane = lanes.get(entry.slice_id);
    // (S100-J-T01 cold-start window / ADR-093 §1.6) In the cold-start window the
    // phase predicate says `PLANNING` — zero CURRENT-generation execute-scope
    // facts. A lane row that still projects `EXECUTING` therefore cannot carry
    // current-generation authorizing Work: it is the OLD generation's lane, and
    // §1.6 consumes it as an unstarted current-generation Slice through
    // `execute.lane-worktree` — never as a resumed Work and never through the
    // current-generation no-Work typed gap. Outside the window the SAME
    // conclusion is decided by the lane's OWN provable supersession token inside
    // `selectLaneFrontier` (contracts §1.6 旧代 lane 输入语义), so a
    // current-generation lane whose Work is merely unproven keeps that typed gap
    // byte for byte.
    const oldGenerationLane =
      coldStart && lane !== undefined && lane.state === 'EXECUTING' && lane.current_work_ref === undefined;
    // (S107-A-T01 / PO-S107-A-01; contracts §1.6 旧代 lane 输入语义 / ADR-093) A
    // lane row the status projection OMITTED because its whole Work history is
    // provably superseded carries the SAME conclusion here, handed in by the SAME
    // read assembly (ONE owner: `status.ts#selectSupersededWorkRefsBySlice` over
    // the SAME selected facts). It is the existing lane preparation item with the
    // existing `lane=no-current-work-fact` token — never `no-lane-fact` inferred
    // from the row's absence. A Slice the assembly does NOT name keeps that
    // existing token: its Work history is genuinely missing (the worktree is not a
    // durable fact) or its supersession cannot be proven.
    const omittedOldGenerationLane =
      lane === undefined && oldGenerationOnlySliceIds?.has(entry.slice_id) === true;
    return {
      sliceId: entry.slice_id,
      frontier:
        lane === undefined
          ? omittedOldGenerationLane
            ? selectUnstartedSliceFrontier(entry.slice_id, phase, 'no-current-work-fact')
            : selectUnstartedSliceFrontier(entry.slice_id, phase)
          : oldGenerationLane
            ? selectUnstartedSliceFrontier(entry.slice_id, phase, 'no-current-work-fact')
            : selectLaneFrontier(
                lane,
                detail,
                [],
                satisfied,
                phase,
                entry.task_ids,
                taskStartability,
                entry.redo_task_ids,
                entry.prerequisite_verified === true,
              ),
    };
  });
}

/**
 * (S100-J-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
 * 「并行可运行集合」; ADR-090; cold-start window ADR-093) THE accepted-Plan
 * runnable selection ONE observation hands to BOTH windows: the EXECUTE working
 * set and the cold-start PLANNING window consume the SAME projection, so they can
 * never drift.
 *
 * Exactly one runnable member keeps the existing single-item shape (the named
 * exclusions still ride `selected_by`), ≥2 return the ordered `RunnableSelection`,
 * and an EMPTY set is a decided answer: it fails closed and NAMES every exclusion
 * instead of falling back to the observation-only selector, so a lane the
 * accepted Plan does not declare (or a planned lane that is merely blocked /
 * already satisfied) can never become the current work item (bounded repair —
 * finding `mes:fact:finding:S100:S100-J:9c29859c…`,
 * `UNPLANNED_ACTIVE_LANE_SELECTED`).
 */
function selectPlannedRunnable(
  detail: MesDetailStatus,
  runnablePlan: RunnableSlicePlan,
  oldGenerationOnlySliceIds?: ReadonlySet<string>,
): Selection | RunnableSelection | WorkItemQueryGap {
  const active = (detail.slices ?? []).filter((slice) => slice.state !== 'CLEANED' && slice.state !== 'CARRIED');
  const declared = new Set(runnablePlan.slices.map((entry) => entry.slice_id));
  const nonRunnable = active.filter((slice) => slice.state === 'BLOCKED_BY' || slice.state === 'REPLAN');
  const planForeign = active.filter((slice) => !declared.has(slice.slice_id));
  const prerequisiteExcluded = runnablePlan.slices.filter((entry) => entry.prerequisite_satisfied === false);
  const tokens = [
    ...nonRunnable.map(nonRunnableToken),
    ...planForeign.map((slice) => `excluded=${slice.slice_id}:not-in-accepted-plan`),
    ...prerequisiteExcluded.map(
      (entry) =>
        `excluded=${entry.slice_id}:${(entry.prerequisite_gap ?? 'prerequisite-unprovable').replace(/\s+/gu, ' ')}`,
    ),
  ];
  const members = plannedRunnableMembers(detail, runnablePlan, oldGenerationOnlySliceIds);
  if (members.length === 1) {
    // One runnable Slice keeps the existing single-item shape, but the named
    // exclusions still ride the existing `selected_by` token list.
    const frontier = members[0].frontier;
    if ('ok' in frontier || tokens.length === 0) return frontier;
    return { ...frontier, selectedBy: [...frontier.selectedBy, ...tokens] };
  }
  if (members.length > 1) return { members, tokens };
  // An EMPTY runnable set of the accepted Plan is a decided answer, not a reason
  // to look somewhere else: the observation-only selector must never run while
  // the Plan input is present. Fail closed and NAME everything that was excluded.
  const declaredNonRunnable = nonRunnable.filter((slice) => declared.has(slice.slice_id));
  const readWhens: readonly string[] = [
    ...(declaredNonRunnable.some((slice) => slice.state === 'BLOCKED_BY') ? ['WORKER_RESULT'] : []),
    ...(declaredNonRunnable.some((slice) => slice.state === 'REPLAN') ? ['FINDING_DISPOSITION'] : []),
    ...(declaredNonRunnable.length === 0 ? ['WOL_CLEANUP_CLEANED', 'STAGE_REVIEW_DISPATCH'] : []),
  ];
  return gap(
    'AUTHORITY_GAP',
    `no current work item: the current accepted Plan ${JSON.stringify(runnablePlan.accepted_plan_ref)} declares no runnable Slice${tokens.length === 0 ? ' — every planned Slice obligation is already satisfied in the current integrated reality' : ` (${tokens.join('; ')})`} — a lane the accepted Plan does not declare is never a candidate, and a satisfied / provably non-runnable planned Slice is never swapped for another lane`,
    readWhens,
    planForeign.length === 0 ? undefined : planForeign.map((slice) => slice.slice_id),
  );
}

/**
 * Select the current work item from the EXISTING observation.
 *
 * The phase narrows the candidate set; the slice/task facts must then support
 * exactly one item. Every `undefined` branch is a genuine "the facts do not
 * support a unique item" case and becomes a typed gap (never a guess).
 *
 * With the optional read-side `RunnableSlicePlan` the EXECUTE candidate set is
 * the accepted Plan's own runnable set (see `plannedRunnableMembers`), so the
 * selection is the ordered `RunnableSelection` when ≥2 Slices are independent
 * and the existing single `Selection` when exactly one is. The SAME input answers
 * the cold-start PLANNING window (`planning=accepted`, zero current-generation
 * execute-scope facts) through `selectPlannedRunnable`, so the reported phase
 * stays PLANNING while the runnable conclusion is supplied.
 */
function selectCurrentItem(
  detail: MesDetailStatus,
  runnablePlan?: RunnableSlicePlan,
  oldGenerationOnlySliceIds?: ReadonlySet<string>,
): Selection | RunnableSelection | WorkItemQueryGap {
  if (detail.observation === 'between-stage' || detail.observation === 'cycle-closed') {
    return gap(
      'AUTHORITY_GAP',
      `no current work item: the observation is ${detail.observation} (no unique in-flight Stage)`,
      ['STAGE_REVIEW_PASS', 'cycle-closed'],
    );
  }
  const phase = detail.phase;
  if (phase === undefined) {
    return gap('AUTHORITY_GAP', 'no current work item: the observation carries no Stage phase (idle)', ['CANDIDATE_PLAN_READY', 'PLAN_READY']);
  }

  if (phase === PHASE_PLANNING) {
    const planning = detail.planning;
    if (planning === 'plan_candidate' || planning === 'verified') {
      // (S111-A-T02 / PO-S111-A-05..06) After the single-unit cutover the
      // catalog declares ONE Planning publish step (`planning.pa-publish`).
      // Both pre-acceptance observations — no PVR yet (`plan_candidate`) and a
      // verified candidate without an accepted generation (`verified`) — select
      // that same single work item; `accepted` continues to the worktree step.
      return { id: 'planning.pa-publish', selectedBy: ['phase=PLANNING', `planning=${planning}`] };
    }
    if (planning === 'accepted') {
      // (S100-J-T01 cold-start window / ADR-093) The accepted-Plan read-side
      // assembly answers here through the SAME projection the EXECUTE path uses,
      // while the reported phase stays PLANNING until the first current
      // execute-scope fact. Without the assembly input the existing single
      // pointer is unchanged.
      if (runnablePlan !== undefined) return selectPlannedRunnable(detail, runnablePlan, oldGenerationOnlySliceIds);
      return { id: 'execute.lane-worktree', selectedBy: ['phase=PLANNING', 'planning=accepted'] };
    }
    return gap(
      'AUTHORITY_GAP',
      'no current work item: the PLANNING window is not open (no Map / stage-plan anchor)',
      ['CANDIDATE_PLAN_READY'],
    );
  }

  if (phase === PHASE_REVIEW) {
    // (PO-S88-03) A stage-scoped Finding being on record does NOT prove another
    // Finding must be written now (a repair / recheck / arbitration may be in
    // flight), and the L2 detail cannot distinguish those: a non-empty
    // `stage_finding_refs` therefore keeps the real ambiguity as the EXISTING
    // typed gap instead of selecting `stage.review-findings`. Only an envelope
    // with no Finding yet is a decidable Review frontier.
    const stageFindings = detail.stage_finding_refs ?? [];
    if (stageFindings.length > 0) {
      return gap(
        'AUTHORITY_GAP',
        `no unique current work item: ${stageFindings.length} stage Finding(s) are already on record (write done; a repair / recheck / arbitration may follow)`,
        ['STAGE_REVIEW_FINDINGS', 'FINDING_DISPOSITION'],
        stageFindings,
      );
    }
    return {
      id: 'stage.review-envelope',
      awaiting: 'reviewer_result',
      selectedBy: ['phase=REVIEW', 'stage_finding_refs=0'],
    };
  }
  if (phase === PHASE_STAGE_ACCEPTED) {
    return { id: 'stage.rotation', selectedBy: ['phase=STAGE_ACCEPTED'] };
  }
  if (phase !== PHASE_EXECUTE) {
    return gap('AUTHORITY_GAP', `no current work item: unknown phase ${JSON.stringify(phase)}`, ['CANDIDATE_PLAN_READY']);
  }

  const slices = detail.slices ?? [];
  // (S98-B-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract` 承接排除顺序)
  // EXECUTE work-item selection excludes the Slice whose status projection is
  // CARRIED BEFORE judging parallel ambiguity — the SAME observation / narrow
  // carry conclusion status detail consumes; never a second carry judgement.
  // A true cleanup obligation (INTEGRATED / CLEANUP_PENDING) is not excluded.
  const active = slices.filter((slice) => slice.state !== 'CLEANED' && slice.state !== 'CARRIED');
  // (S100-J-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
  // 「并行可运行集合」; ADR-090) When the caller handed over the read-side
  // ASSEMBLY input, the candidate set is the accepted Plan's OWN runnable set —
  // built from the SAME readiness conclusion and the SAME declared
  // `depends_on` cells `stage-readiness` consumes — instead of the Slices this
  // observation happens to carry. The observation stays the lane / Task source
  // and every nameable exclusion stays named. ≥2 members is the ordered parallel
  // observation; exactly one member keeps the existing single-item shape.
  if (runnablePlan !== undefined) return selectPlannedRunnable(detail, runnablePlan, oldGenerationOnlySliceIds);
  if (active.length === 0) {
    return gap(
      'AUTHORITY_GAP',
      // (S93-A-T02 / PO-S93-A-04) The observation only speaks about the working
      // set it actually carries — the Slices that already appeared in facts. An
      // empty active set therefore NEVER reads as "the complete planned Slice
      // set is cleaned": a planned Slice that has not started yet leaves no
      // fact here, and the query has no accepted-Plan reader to learn it.
      'no current work item: no active Slice in the observed EXECUTE working set (the observation carries only Slices that already appeared in facts — it makes no claim about the complete planned Slice set or about their cleanup)',
      // (PO-S90-B-01) With no active lane observed, no lane can still produce a
      // Worker Result or a candidate publication, so the lane-level rows are no
      // longer what to read. The next readers stay the two existing §3.1 keys:
      // the cleanup outcome (§2.7, which now also gives the `proofloop
      // stage-readiness` call) and the Stage Review dispatch discipline. Still a
      // typed gap — the readiness proof needs facts this observation does not
      // carry, and the query neither dispatches nor judges completion.
      ['WOL_CLEANUP_CLEANED', 'STAGE_REVIEW_DISPATCH'],
    );
  }
  // (bounded repair — S100 execution selection; S100-J-T01 / contracts §1.6
  // 「并行可运行集合」) EXECUTE work-item selection excludes a lane whose OWN
  // status projection has already proved it CANNOT hold the current work item —
  // `BLOCKED_BY` (the effective acceptance blocker of its Task graph is
  // unsatisfied) and `REPLAN` (a plan decision is due) — BEFORE judging parallel
  // ambiguity. Both predicates are the SAME canonical projection status consumes
  // (no second blocker judgement, no MES / Git / Plan re-read), so a
  // dependency-unsatisfied lane is never presented as a parallel candidate, and
  // the exclusion never hides it: the selection names each excluded lane as
  // `excluded=<slice>:blocked_by=<task>` / `excluded=<slice>:replan`.
  //
  // Without the read-side assembly input (`RunnableSlicePlan`) this projection
  // still cannot prove the accepted Plan's `depends_on` DAG or a per-Slice
  // readiness conclusion — `MesDetailStatus` carries neither — so ≥2 candidate
  // lanes keep the EXISTING typed gap and nothing is guessed. That gap is NOT the
  // contract's answer for proven independent parallelism: the public read chain
  // (`proofloop work-item`) always supplies the assembly input, whose ≥2-member
  // answer is the ordered `runnable_slices[]` observation below.
  const excluded = active.filter((slice) => slice.state === 'BLOCKED_BY' || slice.state === 'REPLAN');
  const runnable = active.filter((slice) => slice.state !== 'BLOCKED_BY' && slice.state !== 'REPLAN');
  const excludedTokens = excluded.map(nonRunnableToken);
  if (runnable.length === 0) {
    const only = active.length === 1 ? active[0] : undefined;
    if (only !== undefined && only.state === 'BLOCKED_BY') {
      return gap(
        'AUTHORITY_GAP',
        `no current work item: Slice ${only.slice_id} is blocked${only.blocked_by === undefined ? '' : ` by ${only.blocked_by}`}`,
        ['WORKER_RESULT'],
        only.blocked_by === undefined ? [only.slice_id] : [only.blocked_by],
      );
    }
    if (only !== undefined) {
      return gap('AUTHORITY_GAP', `no current work item: Slice ${only.slice_id} requires replan`, ['FINDING_DISPOSITION']);
    }
    return gap(
      'AUTHORITY_GAP',
      `no current work item: no runnable Slice in the observed EXECUTE working set (${excludedTokens.join('; ')}) — every observed lane is provably non-runnable, so the next step is their blocker / plan resolution`,
      ['AUTHORITY_GAP', ...(excluded.some((lane) => lane.state === 'BLOCKED_BY') ? ['WORKER_RESULT'] : []), ...(excluded.some((lane) => lane.state === 'REPLAN') ? ['FINDING_DISPOSITION'] : [])],
      excluded.map((lane) => lane.slice_id),
    );
  }
  if (runnable.length > 1) {
    return gap(
      'AUTHORITY_GAP',
      `no unique current work item: ${runnable.length} parallel runnable Slices (parallel lanes are a real ambiguity) — this is ordinary parallelism, not a missing or contradictory fact, and this read face carries no accepted-Plan Slice-dependency / readiness proof to order them${excludedTokens.length === 0 ? '' : `; excluded provably non-runnable lanes: ${excludedTokens.join(', ')}`}`,
      ['AUTHORITY_GAP', 'WORKER_RESULT'],
      runnable.map((lane) => lane.slice_id),
    );
  }

  return selectLaneFrontier(runnable[0], detail, excludedTokens);
}

/** The live member closure of a row's owners (union), read from the owner constants. */
function liveMembersOf(row: WorkItemRow): ReadonlySet<string> {
  const members = new Set<string>();
  for (const owner of row.allowed_results.owners) {
    for (const value of resolveResultSelector({ kind: 'owner-constant', owner })) members.add(value);
  }
  return members;
}

/**
 * The legal result labels of ONE `per_result` entry — the SAME owner-member rule
 * `allowed_results` uses (one implementation, two consumers): a label is legal
 * only while EVERY combination member it names is still declared by one of the
 * row's owners. A row with no owner constant keeps its declared labels verbatim.
 */
function legalEntryResultsOf(row: WorkItemRow, entry: WorkItemPerResultEntry): readonly string[] {
  const values = expandEntry(entry);
  if (row.allowed_results.owners.length === 0) return values;
  const members = liveMembersOf(row);
  return values.filter((label) => splitCombination(label).every((token) => members.has(token)));
}

/** Split a declared combination label (`ACCEPTED + CONTINUE`) into its member keys. */
function splitCombination(label: string): readonly string[] {
  return label
    .split('+')
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

/** Expand one entry's selectors into the concrete result codes (owner constants read live). */
function expandEntry(entry: WorkItemPerResultEntry): readonly string[] {
  const out: string[] = [];
  for (const selector of entry.results) {
    for (const value of resolveResultSelector(selector)) {
      if (!out.includes(value)) out.push(value);
    }
  }
  return out;
}

/**
 * The closed allowed-result set of one row.
 *
 * (PO-S88-02 / PO-S88-03) The OWNER constant is authoritative: a row that names
 * exactly ONE owner expands that owner's live members, so deleting a member from
 * the owner constant removes it from the query result immediately. The L2
 * `per_result` selectors only SUPPLEMENT — they carry the legal cross-product
 * narrowing (two-owner rows such as the ACK combination) and the labels of rows
 * whose closure has no enum owner. Never the other way round: a per_result
 * literal must not keep a member the owner already dropped.
 */
function allowedResultsOf(row: WorkItemRow): readonly string[] {
  const owners = row.allowed_results.owners;
  if (owners.length === 1) {
    return resolveResultSelector({ kind: 'owner-constant', owner: owners[0] });
  }
  const declared: string[] = [];
  for (const entry of row.per_result.entries) {
    for (const value of legalEntryResultsOf(row, entry)) if (!declared.includes(value)) declared.push(value);
  }
  if (owners.length > 1) return declared;
  const closure: string[] = [];
  for (const owner of owners) {
    for (const value of resolveResultSelector({ kind: 'owner-constant', owner })) {
      if (!closure.includes(value) && !declared.includes(value)) closure.push(value);
    }
  }
  return [...declared, ...closure];
}

/** One projected entry, or the §3.1 row it could not resolve. */
type PerResultProjection =
  | { readonly view: WorkItemPerResultView }
  | { readonly missingPointer: string };

function perResultViewOf(
  row: WorkItemRow,
  entry: WorkItemPerResultEntry,
  awaiting: string | undefined,
): PerResultProjection {
  const condition = entry.condition;
  const results = legalEntryResultsOf(row, entry);
  if (awaiting !== undefined) {
    // (PO-S88-03) A waiting frontier exposes ONLY its status and the role result
    // it waits on — no branch labels and no destination.
    return { view: { status: 'pending', awaiting } };
  }
  const labels = condition === null ? results : [...results, condition];
  const target = entry.target;
  if (target.kind === 'owner-pointer') {
    return { view: { status: 'ready', results: labels, pointer: target.pointer } };
  }
  const pointerRow = resolvePerResultTargetRow(target);
  if (pointerRow === undefined) {
    return { missingPointer: target.when };
  }
  return { view: { status: 'ready', results: labels, route_code: pointerRow.when, read: pointerRow.read, handler: pointerRow.owner } };
}

/**
 * Project ONE decided selection: the L2 record + applicable §3.1 pointers, or
 * the existing typed gap family. Pure and read-only.
 */
function projectSelection(detail: MesDetailStatus, selection: Selection): WorkItemQuerySuccess | WorkItemQueryGap {
  const row = workItemById(selection.id);
  if (row === undefined) {
    return gap('RUNTIME.INPUT_INVALID', `the L2 artifact carries no work item ${JSON.stringify(selection.id)}`, ['CANDIDATE_PLAN_READY']);
  }

  // (PO-S88-04) A missing L2 field is the EXISTING typed gap — never a silently
  // thin answer and never a TypeError out of the read-only query. Each check is
  // a presence/type read, so an artifact with a dropped key (or a non-object
  // row) fails closed with the field name and the section to read.
  const missing = missingL2Field(row);
  if (missing !== undefined) {
    const naRule = NA_ONLY_FIELDS.has(missing)
      ? '; a non-applicable value must be the string `N/A` — null is not representable (contracts.md#1.5)'
      : '';
    return gap(
      'RUNTIME.INPUT_INVALID',
      `work item ${JSON.stringify(row.id)} misses its \`${missing}\` field (the generated L2 artifact is the single source)${naRule}`,
      ['CANDIDATE_PLAN_READY'],
    );
  }
  if (!row.per_result.notApplicable && row.per_result.entries.length === 0) {
    return gap('RUNTIME.INPUT_INVALID', `work item ${row.id} misses its \`per_result\` entries`, ['CANDIDATE_PLAN_READY']);
  }

  const per_result: WorkItemPerResultView[] = [];
  for (const entry of row.per_result.entries) {
    const projected = perResultViewOf(row, entry, selection.awaiting);
    if ('missingPointer' in projected) {
      // (PO-S88-04) A ready branch whose §3.1 row no longer resolves is a gap,
      // not a destination-less "ready" entry.
      return gap(
        'RUNTIME.INPUT_INVALID',
        `work item ${row.id}: per_result target ${JSON.stringify(projected.missingPointer)} is not an automation-side §3.1 row`,
        ['CANDIDATE_PLAN_READY'],
      );
    }
    per_result.push(projected.view);
  }

  const pointerWhens: string[] = [...row.per_result.extraReads];
  if (selection.awaiting === undefined) {
    for (const view of per_result) if (view.route_code !== undefined) pointerWhens.push(view.route_code);
  }
  const allowedResults = allowedResultsOf(row);
  const pointers: WorkItemSpecPointer[] = [];
  for (const when of pointerWhens) {
    const pointer = specPointerOf(when);
    if (pointer !== undefined && !pointers.some((existing) => existing.when === pointer.when)) pointers.push(pointer);
  }

  return {
    ok: true,
    stage_id: detail.scope ?? '',
    phase: detail.phase as string,
    work_item: {
      id: row.id,
      what: row.what,
      allowed_results: allowedResults,
      ...(allowedResults.length === 0 ? { allowed_results_text: row.allowed_results.text } : {}),
      per_result,
      completion_criteria: row.completion_criteria,
      milestone: row.milestone,
    },
    pointers,
    selected_by: selection.selectedBy,
  };
}

/**
 * Project the current work item from the EXISTING observation.
 *
 * Without the read-side assembly input the answer is the existing single-item
 * shape or the existing typed gap family (`AUTHORITY_GAP` /
 * `RUNTIME.INPUT_INVALID`) with the reason and the sections to read.
 *
 * With it (`RunnableSlicePlan`, derived by the public read chain from the
 * current accepted Plan) the EXECUTE answer is the accepted Plan's own runnable
 * set: exactly one runnable Slice keeps the single-item shape, ≥2 independent
 * runnable Slices return the ordered `runnable_slices[]` observation. Pure and
 * read-only either way: no MES / Git / file / Plan access here.
 * (S107-A-T01 / PO-S107-A-01) `oldGenerationOnlySliceIds` is the SAME
 * provable old-generation Work conclusion the status projection consumed to omit
 * a lane row (`status.ts#selectSupersededWorkRefsBySlice` over the SAME selected
 * read set). It only selects WHICH existing lane token a row-less planned Slice
 * carries; it adds no state, field or second judgement.
 */
export function queryCurrentWorkItem(detail: MesDetailStatus): WorkItemQuerySingleResult;
export function queryCurrentWorkItem(
  detail: MesDetailStatus,
  runnable: RunnableSlicePlan,
  oldGenerationOnlySliceIds?: ReadonlySet<string>,
): WorkItemQueryResult;
export function queryCurrentWorkItem(
  detail: MesDetailStatus,
  runnable?: RunnableSlicePlan,
  oldGenerationOnlySliceIds?: ReadonlySet<string>,
): WorkItemQueryResult {
  const selection = selectCurrentItem(detail, runnable, oldGenerationOnlySliceIds);
  if ('members' in selection) {
    const views: RunnableSliceView[] = [];
    for (const member of selection.members) {
      if ('ok' in member.frontier) return member.frontier;
      const projected = projectSelection(detail, member.frontier);
      if (!projected.ok) return projected;
      views.push({
        slice_id: member.sliceId,
        work_item: projected.work_item,
        pointers: projected.pointers,
        selected_by: projected.selected_by,
      });
    }
    // The set itself is the answer — never one of its members presented as the
    // single current item — so a consumer can only start / resume what the read
    // side proved runnable, and never reads a member as a uniqueness claim.
    return {
      ok: true,
      stage_id: detail.scope ?? '',
      phase: detail.phase as string,
      runnable_slices: views,
      selected_by: [
        `phase=${detail.phase as string}`,
        `runnable_slices=${views.length}`,
        `plan=${runnable?.accepted_plan_ref ?? ''}`,
        `plan_digest=${runnable?.accepted_plan_digest ?? ''}`,
        `plan_git_basis=${runnable?.plan_git_basis_head ?? ''}`,
        // (S108-A-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
        // §1.6「选取依据标注」; E2E-92 并行补充 / cold-start 补充) The ordered set is
        // decided by the current accepted Plan's OWN Slice-level `depends_on` graph
        // TOGETHER WITH the EXISTING readiness / effective-outcome conclusions — the
        // ONE basis declaration this projection adds. It is a SET-level token only:
        // members keep their own frontier tokens (they never inherit it), and the
        // single-item answers (including the cold-start `basis=accepted-plan`) keep
        // their existing bases byte for byte.
        'basis=slice-depends-on-only',
        ...selection.tokens,
      ],
    };
  }
  if ('ok' in selection) return selection;
  return projectSelection(detail, selection);
}

/** Fields whose non-applicable form is the literal string `N/A` (never null / empty). */
const NA_ONLY_FIELDS: ReadonlySet<string> = new Set(['prior', 'next', 'what', 'completion_criteria', 'milestone']);

/**
 * The first L2 field the query needs but cannot read, in a deterministic order.
 * `prior` may legitimately be `null` (the entry item) — it must be PRESENT.
 */
function missingL2Field(row: WorkItemRow): string | undefined {
  const record = row as unknown as Record<string, unknown>;
  if (typeof record.work_item !== 'undefined') {
    // (defensive) a non-row object is reported against its id below
  }
  if (typeof record.id !== 'string' || record.id.length === 0) return 'id';
  for (const field of ['what', 'completion_criteria', 'milestone'] as const) {
    if (typeof record[field] !== 'string' || (record[field] as string).trim().length === 0) return field;
  }
  const allowed = record.allowed_results as { text?: unknown; owners?: unknown } | undefined;
  if (allowed === undefined || allowed === null || typeof allowed.text !== 'string' || !Array.isArray(allowed.owners)) {
    return 'allowed_results';
  }
  const runtimeLinks = record.runtime_links as { ref?: unknown; source?: unknown; step?: unknown } | undefined;
  if (
    runtimeLinks === undefined ||
    runtimeLinks === null ||
    typeof runtimeLinks !== 'object' ||
    Array.isArray(runtimeLinks) ||
    typeof runtimeLinks.ref !== 'string' ||
    typeof runtimeLinks.source !== 'string' ||
    typeof runtimeLinks.step !== 'string'
  ) {
    return 'runtime_links';
  }
  if (typeof record.prior !== 'string' || record.prior.length === 0) return 'prior';
  const perResult = record.per_result as { entries?: unknown; extraReads?: unknown; notApplicable?: unknown } | undefined;
  if (perResult === undefined || perResult === null || !Array.isArray(perResult.entries) || !Array.isArray(perResult.extraReads)) {
    return 'per_result';
  }
  return undefined;
}
