/**
 * @proofloop/runtime — mechanical catalog family: Execute Slice lane start.
 *
 * ONE high-level semantic event `execute.lane.start` (R2-B / G6, ADR-026 /
 * E2E-33 / STATIC-41, tech-spec/contracts.md §2.1.3 / §5.1,
 * architecture #/entities/planning-acceptance-succession / work-lineage).
 *
 * Caller-owned (semantic sources that cannot be derived from current durable
 * state):
 *   - the Brain-authorized transition subject (`stage_id`, `slice_id`);
 *   - the existing lane `actionToken` (Brain-assigned lane token; each new
 *     lane binding requires a unique token — contracts.md §5.1 / §4.3).
 * The NORMAL execution binding (`authority_refs`, current mechanical worktree
 * `git_basis`, and — when the execution basis differs from the accepted Plan
 * text basis A — the explicit Brain-confirmed `authorized_execution_basis`)
 * comes from the event binding. The accepted Plan text basis A is used ONLY to
 * read/verify the exact accepted Plan blob; the execution basis B is never
 * forced to equal A and the repository's latest HEAD is never silently
 * substituted for it (contracts.md §5.3 / E2E-19). The explicit authorization
 * and the Slice's real required dependency set are separate: a Brain-confirmed
 * `authorized_execution_basis` may carry an EMPTY `dependency_output_refs`
 * when that set is empty; the Runtime CLOSES the lane's REAL required basis
 * dependency set (the accepted-Plan cross-Slice dependency edges PLUS the
 * same-Slice EXISTING_SEAM dependency edges of its IMPLEMENTATION_MISSING
 * Tasks — an EXISTING_SEAM is an existing, currently-required input) through
 * the SAME dependency-satisfaction owner before any Work fact is minted — for
 * BOTH the normal A == B path and an explicit A ≠ B authorization: A == B
 * needs no extra authorization object, but it never proves the required
 * dependencies are available. An empty required set is legal, only same-Slice
 * IMPLEMENTATION_MISSING future outputs are never lane-start prerequisites,
 * and caller citations never substitute;
 * every present citation is verified by the ONE
 * dependency-satisfaction owner and the successor barrier still enforces every
 * real dependency edge of the accepted Plan at task.start. Whichever basis is
 * recorded (A == B or explicitly authorized B ≠ A), it must be the
 * basis ACTUALLY checked out in the REAL canonical lane worktree
 * (`.proofloop/worktrees/<stage>-<slice>`) before any Work/Task fact is minted —
 * a nonexistent / fake / wrong-HEAD canonical directory is a typed no-write, so
 * there is no unsafe bypass for the normal path either.
 *
 * Runtime derives (never caller-supplied):
 *   - the current open delivery cycle and the current accepted Plan generation
 *     of the same (stage, cycle) cohort (ambiguous / missing → no-write);
 *   - the accepted-Plan execution-graph capability from the durable
 *     `accepted_plan_ref` blob at the accepted generation's canonical Git
 *     basis (bounded reader → `buildAcceptedPlanTaskGraph` in the SAME
 *     process, so the WeakSet brand stays valid);
 *   - a deterministic fresh Work identity (`work_id` + `fact_id`) from the
 *     semantic replay identity — never from insertion order / timestamps;
 *   - `supersedes_work_ref` when a restart creates a Work-lineage successor
 *     attempt (current lineage tip is the predecessor; a replay keeps the
 *     already-stored predecessor so the replayed event is byte-identical);
 *   - for a mixed Slice, the initial `PLANNED` Task facts of its
 *     IMPLEMENTATION_MISSING Tasks (whose `depends_on_task_ids` EXACTLY equal
 *     the accepted-Plan dependency edge set of the same task); a pure
 *     EXISTING_SEAM Slice opens NO implementation lane (typed no-write).
 *
 * Non-goals: the handler never selects route / next Task / next Stage / next
 * action, never reads a caller-supplied graph / digest, never parses Plan
 * Markdown itself, and never persists anything but the derived fact delta.
 */
import { createHash } from 'node:crypto';
import { canonicalStringify } from '../cli/proofloop-common';
import * as path from 'node:path';
import { canonicalWorktreePath } from '../git-worktree';
import {
  isCycleBearingPlanAcceptanceGeneration,
  resolvePlanAcceptanceGenerationTips,
  resolveWorkLineageTips,
  workLineageKeyOf,
} from './binding';
import { verifyProjectReadySupportError } from './terminal';
import { readAcceptedPlanExecutionGraph } from './accepted-plan-reader';
import { materializeFail } from './materialization-error';
import { buildLaneWorkFact } from '../execute/lane';
import { buildTaskFact } from '../execute/lane';
import {
  isDependencySatisfiedInConsumerBasis,
  isLaneBasisActuallyCheckedOut,
  SuccessorBarrierError,
} from '../execute/successor-barrier';
import type { ClassifySliceProofImpactInput } from '../execute/slice-proof-binding';
import { MES_TASK_ID_RE } from './types';
import type { AcceptedPlanTaskGraph } from '../execute/plan-task-graph';
import type {
  MesSemanticEvent,
  MesSemanticEventCatalogEntry,
  MesSemanticEventHandler,
  MesSemanticEventMaterialization,
} from './semantic-event';
import type { MesFactEnvelope, MesGitBasis, MesPlanBinding } from './types';

/** The one lane-start event kind. */
export const LANE_START_EVENT_KIND = 'execute.lane.start';

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function payloadString(event: MesSemanticEvent, field: string, eventKind: string): string {
  const value = event.payload[field];
  if (!isNonEmptyString(value)) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a non-empty string ${field}`, eventKind);
  }
  return value;
}

/** Deterministic opaque identity of one semantic lane-start source. */
function sourceIdentityDigest(parts: readonly string[]): string {
  return createHash('sha256').update(Buffer.from(canonicalStringify(parts), 'utf8')).digest('hex');
}

/** Cycle anchor: ANY cycle-bearing PVR/PA planning fact (same set as store). */
function isCycleAnchoredPlanningFact(fact: MesFactEnvelope): boolean {
  if (fact.fact_kind !== 'planning_verification_result' && fact.fact_kind !== 'plan_acceptance') return false;
  return isNonEmptyString(fact.plan_binding?.delivery_cycle_id);
}

function isClosedCycle(context: readonly MesFactEnvelope[], cycle: string): boolean {
  return context.some(
    (fact) =>
      fact.fact_kind === 'project_ready' &&
      fact.delivery_cycle_id === cycle &&
      verifyProjectReadySupportError(fact, context) === undefined,
  );
}

/** Resolve the unique current open delivery cycle (fail closed). */
function resolveCurrentOpenCycle(eventKind: string, current: readonly MesFactEnvelope[]): string {
  const openCycles = new Set<string>();
  for (const fact of current) {
    if (!isCycleAnchoredPlanningFact(fact)) continue;
    const cycle = fact.plan_binding?.delivery_cycle_id;
    if (isNonEmptyString(cycle) && !isClosedCycle(current, cycle)) openCycles.add(cycle);
  }
  if (openCycles.size > 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} cannot resolve a unique current open delivery cycle（multiple open cycles: ${[...openCycles].sort().join(', ')}）— no-write`,
      eventKind,
    );
  }
  if (openCycles.size === 1) return [...openCycles][0];
  materializeFail(
    'binding-mismatch',
    `semantic event ${eventKind} has no open delivery cycle — no lane can start before an accepted Plan generation exists, no-write`,
    eventKind,
  );
}

/** Resolve the unique current accepted generation of one (stage, cycle) cohort. */
function resolveCurrentAcceptedGeneration(
  eventKind: string,
  current: readonly MesFactEnvelope[],
  stageId: string,
  cycle: string,
): MesFactEnvelope {
  const resolved = resolvePlanAcceptanceGenerationTips(current);
  if (!resolved.ok) {
    materializeFail('binding-mismatch', `semantic event ${eventKind} cannot resolve accepted-generation tips: ${resolved.error}`, eventKind);
  }
  const cohort = resolved.tips.filter(
    (fact) =>
      fact.scope?.stage_id === stageId &&
      fact.plan_binding?.binding_stage === 'accepted' &&
      fact.plan_binding.delivery_cycle_id === cycle &&
      isCycleBearingPlanAcceptanceGeneration(fact),
  );
  if (cohort.length === 0) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} finds no current accepted Plan generation for stage ${JSON.stringify(stageId)} cycle ${JSON.stringify(cycle)} — lane start requires an accepted Plan, no-write`,
      eventKind,
    );
  }
  if (cohort.length > 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} finds ${cohort.length} accepted generations for stage ${JSON.stringify(stageId)} cycle ${JSON.stringify(cycle)} — no-write`,
      eventKind,
    );
  }
  return cohort[0];
}

/** Validate the NORMAL binding carries the mechanical worktree Git basis. */
function bindingGitBasis(event: MesSemanticEvent, eventKind: string): MesGitBasis {
  const basis = event.binding.git_basis;
  if (basis === undefined || typeof basis !== 'object' || basis === null) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a git_basis (current mechanical worktree basis)`, eventKind);
  }
  const record = basis as unknown as Record<string, unknown>;
  const head = record.head;
  const branch = record.branch;
  const worktree = record.worktree;
  if (typeof head !== 'string' || !/^[0-9a-f]{40}$/.test(head)) {
    materializeFail('invalid-field', `semantic event ${eventKind} git_basis.head must be a 40-char lowercase Git SHA`, eventKind);
  }
  if (!isNonEmptyString(branch)) {
    materializeFail('invalid-field', `semantic event ${eventKind} git_basis.branch must be a non-empty string`, eventKind);
  }
  if (!isNonEmptyString(worktree)) {
    materializeFail('invalid-field', `semantic event ${eventKind} git_basis.worktree must be a root-relative path`, eventKind);
  }
  return { head, branch, worktree };
}

/**
 * Validate the OPTIONAL explicit Brain-authorized execution basis (closed
 * shape). Returns `undefined` when the caller submitted none (legal only when
 * the mechanical lane basis equals the accepted Plan text basis).
 * `dependency_output_refs` may be an EMPTY array: the explicit authorization
 * and the Slice's REAL required dependency set are separate — an empty set is
 * legal; every PRESENT citation is resolved and verified by the ONE
 * dependency-satisfaction owner below.
 */
function bindingAuthorizedExecutionBasis(
  event: MesSemanticEvent,
  eventKind: string,
): {
  readonly head: string;
  readonly dependency_output_refs: readonly string[];
  readonly replan_impact?: unknown;
} | undefined {
  const basis = (event.binding as unknown as Record<string, unknown>).authorized_execution_basis;
  if (basis === undefined) return undefined;
  if (typeof basis !== 'object' || basis === null || Array.isArray(basis)) {
    materializeFail('invalid-field', `semantic event ${eventKind} authorized_execution_basis must be a closed object`, eventKind);
  }
  const record = basis as unknown as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== 'head' && key !== 'dependency_output_refs' && key !== 'replan_impact') {
      materializeFail(
        'invalid-field',
        `semantic event ${eventKind} authorized_execution_basis carries unknown field ${JSON.stringify(key)} (closed set: head, dependency_output_refs, replan_impact)`,
        eventKind,
      );
    }
  }
  const head = record.head;
  if (typeof head !== 'string' || !/^[0-9a-f]{40}$/.test(head)) {
    materializeFail('invalid-field', `semantic event ${eventKind} authorized_execution_basis.head must be a 40-char lowercase Git SHA`, eventKind);
  }
  const refs = record.dependency_output_refs;
  // (Framework Maintenance Finding 2) The explicit Brain authorization and the
  // Slice's REAL required dependency set are SEPARATE: an empty
  // `dependency_output_refs` is legal when the accepted-Plan required
  // dependency set is empty — a root Slice with no dependencies needs no output
  // citations to justify a Brain-confirmed execution basis head B (the explicit
  // authorization + the ACTUAL checked-out basis carry the proof, §2.0 / §5.3).
  // When citations ARE present, every one is resolved to a canonical task and
  // checked by the ONE dependency-satisfaction owner below: a missing real
  // accepted output or a fabricated citation is a
  // typed no-write; unrelated citations cannot replace required dependencies.
  // The successor barrier also enforces every real accepted-Plan dependency
  // edge at `execute.task.start`.
  if (!Array.isArray(refs) || refs.some((ref) => !isNonEmptyString(ref))) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} authorized_execution_basis.dependency_output_refs must be an array of non-empty refs (empty is legal when the accepted-Plan required dependency set is empty; each present ref names a re-readable accepted dependency output the Brain-confirmed execution basis carries)`,
      eventKind,
    );
  }
  // (Framework Maintenance C2 ①) Optional RAW reliable-impact facts for an older
  // accepted-Plan generation among the citations. The ONE impact owner
  // re-closes them; an absent value leaves an older-generation citation
  // explicitly unproven (typed no-write), never an automatic carry.
  const replanImpact = record.replan_impact;
  return {
    head,
    dependency_output_refs: refs as string[],
    ...(replanImpact !== undefined ? { replan_impact: replanImpact } : {}),
  };
}

/**
 * Resolve one cited `authorized_execution_basis.dependency_output_refs` entry to
 * the canonical accepted-Plan Task it names: a canonical Task id present in the
 * accepted Plan graph, a durable accepted `result` / TASK_COMPLETE `task`
 * fact's `result_ref`, or a durable `result` / `task` fact scoped to that Task.
 * An unresolvable citation is unsupported (typed no-write) — the Runtime never
 * guesses which output a ref means.
 *
 * (Framework Maintenance C2: this resolver feeds the ONE dependency-satisfaction
 * owner — `isDependencySatisfiedInConsumerBasis` — which re-reads the consumer
 * basis (the same-lane proof reads the ACTUAL lane worktree; a cross-lane proof
 * reads the contained published output at the basis). The lane-start handler
 * itself verifies the mechanical basis is the ACTUAL checked-out HEAD before any
 * citation is consumed; the previous local `isReliableDependencyOutput`
 * predicate was a second, weaker rule with no basis verification.)
 */
function resolveCitedDependencyTask(
  ref: string,
  current: readonly MesFactEnvelope[],
  graph: AcceptedPlanTaskGraph,
): string | undefined {
  if (MES_TASK_ID_RE.test(ref)) {
    if (Object.prototype.hasOwnProperty.call(graph.task_obligations, ref)) return ref;
    const scoped = current.find(
      (fact) =>
        (fact.fact_kind === 'result' || fact.fact_kind === 'task') &&
        (fact.scope?.task_id === ref || fact.result_ref === ref),
    );
    return typeof scoped?.scope?.task_id === 'string' ? scoped.scope.task_id : undefined;
  }
  const byResultRef = current.find(
    (fact) =>
      (fact.fact_kind === 'result' ||
        (fact.fact_kind === 'task' && fact.task_status === 'TASK_COMPLETE')) &&
      fact.result_ref === ref &&
      typeof fact.scope?.task_id === 'string',
  );
  return typeof byResultRef?.scope?.task_id === 'string' ? byResultRef.scope.task_id : undefined;
}
/**
 * The ONE mechanical Execute lane-start family handler.
 */
export const laneStartHandler: MesSemanticEventHandler = (event, context): MesSemanticEventMaterialization => {
  const eventKind = event.event_kind;
  const stageId = payloadString(event, 'stage_id', eventKind);
  const sliceId = payloadString(event, 'slice_id', eventKind);
  const actionToken = payloadString(event, 'action_token', eventKind);
  if (sliceId.slice(0, sliceId.indexOf('-')) !== stageId) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} slice_id ${JSON.stringify(sliceId)} does not belong to stage ${JSON.stringify(stageId)} — no-write`,
      eventKind,
    );
  }
  // Fail-fast closed-input validation BEFORE any state read: a lane-start
  // request always requires the current mechanical worktree basis.
  const gitBasis = bindingGitBasis(event, eventKind);
  const authorizedBasis = bindingAuthorizedExecutionBasis(event, eventKind);
  const gitRoot = context.root;
  if (!isNonEmptyString(gitRoot)) {
    materializeFail('unreadable', `semantic event ${eventKind} requires a canonical project root to read the accepted Plan blob — no-write`, eventKind);
  }

  const cycle = resolveCurrentOpenCycle(eventKind, context.current);
  const generation = resolveCurrentAcceptedGeneration(eventKind, context.current, stageId, cycle);
  const acceptedBinding = generation.plan_binding;
  if (acceptedBinding === undefined || acceptedBinding.binding_stage !== 'accepted') {
    materializeFail('binding-mismatch', `semantic event ${eventKind} accepted generation ${JSON.stringify(generation.fact_id)} carries no accepted binding — no-write`, eventKind);
  }
  const { accepted_plan_ref, plan_digest, verification_result_ref } = acceptedBinding;
  if (!isNonEmptyString(accepted_plan_ref) || !isNonEmptyString(verification_result_ref)) {
    materializeFail('binding-mismatch', `semantic event ${eventKind} accepted generation ${JSON.stringify(generation.fact_id)} has no accepted_plan_ref / verification_result_ref — no-write`, eventKind);
  }
  if (typeof plan_digest !== 'string' || !/^[0-9a-f]{64}$/.test(plan_digest)) {
    materializeFail('binding-mismatch', `semantic event ${eventKind} accepted generation ${JSON.stringify(generation.fact_id)} has no valid plan_digest — no-write`, eventKind);
  }
  const gitBasisHead = generation.git_basis?.head;
  if (typeof gitBasisHead !== 'string' || !/^[0-9a-f]{40}$/.test(gitBasisHead)) {
    materializeFail('binding-mismatch', `semantic event ${eventKind} accepted generation ${JSON.stringify(generation.fact_id)} has no canonical Git basis — no-write`, eventKind);
  }
  // (Authority §5.3 / E2E-19) the accepted Plan text basis A (`gitBasisHead`)
  // is used ONLY to read/verify the exact accepted Plan blob below. The
  // execution basis B (the mechanical lane `git_basis`) is a SEPARATE,
  // Brain-authorized code baseline: it is never required to equal A and the
  // repository's latest HEAD is never implicitly substituted for it.
  //
  // When B differs from A the event must carry the explicit
  // `authorized_execution_basis` naming B and the re-readable accepted
  // dependency outputs B carries (E2E-19: A≠B is legal only for an explicitly
  // confirmed B that contains the required accepted outputs). When B equals A
  // the accepted generation itself already authorizes that exact head.
  if (gitBasis.head !== gitBasisHead) {
    if (authorizedBasis === undefined) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} execution basis head ${JSON.stringify(gitBasis.head)} differs from the accepted Plan text basis A ${JSON.stringify(gitBasisHead)} but no explicit authorized_execution_basis was submitted — the repository's latest HEAD is never implicitly substituted for the Brain-confirmed execution basis (no-write; §5.3)`,
        eventKind,
      );
    }
    if (authorizedBasis.head !== gitBasis.head) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} authorized_execution_basis.head ${JSON.stringify(authorizedBasis.head)} does not equal the mechanical lane basis head ${JSON.stringify(gitBasis.head)} — the Brain-confirmed execution basis must be the basis actually checked out in the lane (no-write; §5.3)`,
        eventKind,
      );
    }
  } else if (authorizedBasis !== undefined && authorizedBasis.head !== gitBasis.head) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} authorized_execution_basis.head ${JSON.stringify(authorizedBasis.head)} does not equal the mechanical lane basis head ${JSON.stringify(gitBasis.head)} — no-write (§5.3)`,
      eventKind,
    );
  }
  // (Authority §5.3 / E2E-19) the NORMAL lane worktree identity must be the
  // canonical Runtime-owned lane `.proofloop/worktrees/<stage>-<slice>` —
  // never the primary worktree (`.`) or a caller-defined path. Reuse the
  // canonical worktree oracle (no reinvented path rules).
  const canonicalWorktree = path
    .relative(path.resolve(gitRoot), canonicalWorktreePath(path.resolve(gitRoot), stageId, sliceId))
    .split(path.sep)
    .join('/');
  if (gitBasis.worktree !== canonicalWorktree) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} submitted event Git basis worktree ${JSON.stringify(gitBasis.worktree)} does not equal the canonical lane worktree ${JSON.stringify(canonicalWorktree)} (NORMAL lane worktree = .proofloop/worktrees/<stage>-<slice>; primary worktree / caller-defined path never substitutes, no-write; §5.3)`,
      eventKind,
    );
  }
  // (Framework Maintenance C2 ② / Authority §5.3 / E2E-19) the mechanical lane
  // basis — for BOTH the normal A == B path and an explicit A ≠ B authorization
  // — must be the basis ACTUALLY checked out in the canonical mechanical lane
  // worktree: the root-relative worktree must resolve to a REAL Git worktree
  // whose actual HEAD IS the claimed head. A caller-supplied head / worktree
  // string is never trusted as the execution basis (no unsafe bypass for the
  // normal path: a nonexistent / fake / wrong-HEAD canonical directory is a
  // typed no-write, never a minted Work).
  if (!isLaneBasisActuallyCheckedOut(gitRoot, gitBasis)) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} mechanical lane basis head ${JSON.stringify(gitBasis.head)} is not the ACTUAL checked-out HEAD of the canonical lane worktree ${JSON.stringify(gitBasis.worktree)} (or that path is not a real Git worktree) — the execution basis must really be checked out in the lane (no-write; §5.3)`,
      eventKind,
    );
  }

  // Bounded accepted-Plan execution-graph reader: same-process WeakSet brand.
  const graph = readAcceptedPlanExecutionGraph({
    gitRoot,
    acceptedPlanRef: accepted_plan_ref,
    expectedPlanDigest: plan_digest,
    gitBasisHead,
  });

  // Slice classification (contracts.md §4.1.1 / §4.3 / §5.1): a pure
  // EXISTING_SEAM Slice has NO implementation lane — its obligations are
  // re-proven on the current integrated code reality, so opening a Work/Task
  // lane would fabricate candidate/completion history. A mixed Slice authorizes
  // ONLY its IMPLEMENTATION_MISSING Tasks.
  const graphSliceTasks = graph.task_ids.filter((taskId) => taskId.slice(0, taskId.lastIndexOf('-')) === sliceId);
  if (graphSliceTasks.length === 0) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} accepted Plan graph has no task for slice ${JSON.stringify(sliceId)} — no-write`,
      eventKind,
    );
  }
  const implementationTaskIds = graphSliceTasks.filter(
    (taskId) => graph.task_obligations[taskId]?.obligation_state === 'IMPLEMENTATION_MISSING',
  );
  if (implementationTaskIds.length === 0) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} slice ${JSON.stringify(sliceId)} is a pure EXISTING_SEAM slice with no IMPLEMENTATION_MISSING task — no implementation lane is opened; its obligations are re-proven on the integrated code reality (no-write)`,
      eventKind,
    );
  }

  // (Authority §2.0 / §5.3, Framework Maintenance C2 / Finding 2 / BLOCKER B)
  // The lane's REAL required basis dependency set is CLOSED before any Work
  // fact is minted — for BOTH the normal A == B path and an explicit A ≠ B
  // authorization. A == B needs no extra authorization object (the accepted
  // generation authorizes the head), but it never proves the required
  // dependencies are available: only the ONE dependency-satisfaction owner
  // over the ACTUAL consumer execution basis decides that. The required basis
  // dependency set of THIS lane is derived from the accepted Plan graph: every
  // cross-Slice dependency edge of the slice's IMPLEMENTATION_MISSING Tasks,
  // PLUS every same-Slice EXISTING_SEAM dependency edge (an EXISTING_SEAM is
  // an existing, currently-required INPUT of the lane — not an output this
  // lane will create). Each must be reliably satisfied AND actually available
  // in the consumer execution basis, checked by the ONE dependency-satisfaction
  // owner (`isDependencySatisfiedInConsumerBasis`): a durable accepted producer
  // outcome whose actual output is contained/unchanged in the basis (or shares
  // this lane), or an accepted `EXISTING_SEAM` whose anchored refs resolve at
  // the basis. Only a same-Slice IMPLEMENTATION_MISSING dependency is a FUTURE
  // intra-lane output and stays task.start territory — the successor barrier
  // gates it in ready-order; the required set is never expanded to all Stage /
  // future-Task dependencies, and an EMPTY required set is legal. The
  // `authorized_execution_basis.dependency_output_refs` below are Brain's
  // ADDITIONAL business citations: they are verified through the SAME owner,
  // but they can NEVER substitute for or bypass the real required set (an
  // unrelated satisfied citation does not satisfy a missing real dependency,
  // and the Runtime never fabricates a citation). A missing real required
  // output is a typed no-write BEFORE any Work/Task fact is minted (atomic;
  // §5.3: reject missing dependency code in the confirmed lane basis).
  // 1) REAL required basis dependencies of this lane (accepted-Plan graph
  //    edges): every cross-Slice dependency PLUS every same-Slice
  //    EXISTING_SEAM dependency — an EXISTING_SEAM is a currently-required
  //    INPUT, not an output this lane will create. Only a same-Slice
  //    IMPLEMENTATION_MISSING dependency is a FUTURE intra-lane output and
  //    stays task.start territory (the barrier gates it in ready-order).
  const requiredBasisDeps = new Set<string>();
  for (const taskId of implementationTaskIds) {
    for (const edge of graph.edges) {
      if (edge.kind !== 'dependency' || edge.from !== taskId) continue;
      const dep = edge.to;
      const depObligation = graph.task_obligations[dep]?.obligation_state;
      if (dep.slice(0, dep.lastIndexOf('-')) === sliceId && depObligation === 'IMPLEMENTATION_MISSING') continue;
      requiredBasisDeps.add(dep);
    }
  }
  for (const dependencyTaskId of requiredBasisDeps) {
    let satisfiedDependency = false;
    try {
      satisfiedDependency = isDependencySatisfiedInConsumerBasis({
        dependencyTaskId,
        durableFacts: context.current,
        acceptedPlanRef: accepted_plan_ref,
        planDigest: plan_digest,
        consumerBasis: { head: gitBasis.head, worktree: gitBasis.worktree },
        obligations: graph.task_obligations,
        gitRoot,
        replanImpact: authorizedBasis?.replan_impact as ClassifySliceProofImpactInput | undefined,
      });
    } catch (error) {
      if (error instanceof SuccessorBarrierError) {
        materializeFail(
          'binding-mismatch',
          `semantic event ${eventKind} lane-start required-dependency check failed closed: ${error.message} — no-write`,
          eventKind,
        );
      }
      throw error;
    }
    if (!satisfiedDependency) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} the accepted-Plan REQUIRED basis dependency ${JSON.stringify(dependencyTaskId)} of slice ${JSON.stringify(sliceId)} is not a reliably re-readable accepted outcome ACTUALLY AVAILABLE in the lane execution basis (a reliable accepted predecessor outcome, including an explicitly recorded empty output set, available at the consumer basis, or an accepted EXISTING_SEAM whose anchored refs resolve at the basis) — missing dependency output, lane.start atomic no-write (§2.0 / §5.3)`,
        eventKind,
      );
    }
  }
  // 2) Brain-cited dependency outputs (business-judgement refs) — only carried
  //    by an explicit `authorized_execution_basis`; same owner, same physical
  //    verification; never a substitute for the required set.
  if (authorizedBasis !== undefined) {
    for (const ref of authorizedBasis.dependency_output_refs) {
      const dependencyTaskId = resolveCitedDependencyTask(ref, context.current, graph);
      let satisfied = false;
      if (dependencyTaskId !== undefined) {
        try {
          satisfied = isDependencySatisfiedInConsumerBasis({
            dependencyTaskId,
            durableFacts: context.current,
            acceptedPlanRef: accepted_plan_ref,
            planDigest: plan_digest,
            consumerBasis: { head: gitBasis.head, worktree: gitBasis.worktree },
            obligations: graph.task_obligations,
            gitRoot,
            replanImpact: authorizedBasis.replan_impact as ClassifySliceProofImpactInput | undefined,
          });
        } catch (error) {
          if (error instanceof SuccessorBarrierError) {
            materializeFail(
              'binding-mismatch',
              `semantic event ${eventKind} authorized execution basis dependency-output check failed closed: ${error.message} — no-write`,
              eventKind,
            );
          }
          throw error;
        }
      }
      if (!satisfied) {
        materializeFail(
          'binding-mismatch',
          `semantic event ${eventKind} authorized execution basis cites dependency output ${JSON.stringify(ref)} that is not a reliably re-readable accepted outcome ACTUALLY AVAILABLE in the consumer execution basis (durable TASK_COMPLETE / result whose contained published output is unchanged, or an accepted EXISTING_SEAM whose anchored refs resolve at the basis) — missing dependency output, no-write (§2.0 / §5.3)`,
          eventKind,
        );
      }
    }
  }

  // Deterministic, replay-stable Work lineage identity. The replay identity is
  // (stage, slice, cycle, accepted generation, lane action token): a restart is
  // a NEW lane binding with a fresh actionToken, so it derives a fresh Work
  // attempt rather than rewriting the prior lineage tip's facts.
  const workTag = sourceIdentityDigest([stageId, sliceId, cycle, verification_result_ref, actionToken]);
  const workId = `mes:work:${stageId}:${sliceId}:${workTag}`;
  const workFactId = `mes:fact:work:${stageId}:${sliceId}:${workTag}`;

  // Replay stability: an already-durable attempt keeps its stored predecessor
  // (replayed event reproduces the durable envelope byte-for-byte); a genuinely
  // new attempt resolves the current lineage tip as its successor edge.
  const existingWork = context.current.find((fact) => fact.fact_id === workFactId && fact.fact_kind === 'work');
  let supersedesWorkRef: string | null;
  if (existingWork !== undefined) {
    supersedesWorkRef = existingWork.supersedes_work_ref ?? null;
  } else {
    const lineageKey = workLineageKeyOf({
      ...({} as MesFactEnvelope),
      fact_kind: 'work',
      scope: { stage_id: stageId, slice_id: sliceId },
      plan_binding: acceptedBinding,
      supersedes_work_ref: null,
    } as MesFactEnvelope);
    const tips = resolveWorkLineageTips(context.current);
    if (!tips.ok) {
      materializeFail('binding-mismatch', `semantic event ${eventKind} cannot resolve current Work lineage tips: ${tips.error}`, eventKind);
    }
    const cohortTips = tips.tips.filter((fact) => fact.fact_id !== workFactId && workLineageKeyOf(fact) === lineageKey);
    if (cohortTips.length > 1) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} finds ${cohortTips.length} current Work tips for the same (stage, slice, cycle, generation) lineage — no-write`,
        eventKind,
      );
    }
    supersedesWorkRef = cohortTips.length === 1 ? cohortTips[0].fact_id : null;
  }

  const planBinding = acceptedBinding as unknown as MesPlanBinding;

  let workFact: MesFactEnvelope;
  try {
    workFact = buildLaneWorkFact({
      stage_id: stageId,
      slice_id: sliceId,
      work_id: workId,
      fact_id: workFactId,
      authority_refs: [...event.binding.authority_refs],
      plan_binding: planBinding,
      git_basis: gitBasis,
      supersedes_work_ref: supersedesWorkRef,
    });
  } catch (error) {
    materializeFail(
      'invalid-derived-fact',
      `semantic event ${eventKind} Work fact construction failed: ${error instanceof Error ? error.message : String(error)}`,
      eventKind,
    );
  }

  // Implementation Task facts for the Slice: ONLY the IMPLEMENTATION_MISSING
  // Tasks of a mixed Slice (the pure branch already fail-closed above), status
  // PLANNED, dependencies EXACTLY the accepted-Plan edge set.
  const taskFacts: MesFactEnvelope[] = [];
  for (const taskId of implementationTaskIds) {
    const dependencies = graph.edges
      .filter((edge) => edge.kind === 'dependency' && edge.from === taskId)
      .map((edge) => edge.to);
    try {
      const taskFact = buildTaskFact({
        task_id: taskId,
        task_status: 'PLANNED',
        depends_on_task_ids: dependencies,
        work_id: workId,
        fact_id: `mes:fact:task:${taskId}:${workTag}:PLANNED`,
        authority_refs: [...event.binding.authority_refs],
        plan_binding: planBinding,
        git_basis: gitBasis,
      });
      taskFacts.push(taskFact);
    } catch (error) {
      materializeFail(
        'invalid-derived-fact',
        `semantic event ${eventKind} Task fact construction failed for ${taskId}: ${error instanceof Error ? error.message : String(error)}`,
        eventKind,
      );
    }
  }

  return {
    facts: [workFact, ...taskFacts],
    acceptedPlanTaskGraph: graph,
  };
};

/**
 * The ONE mechanical catalog entry of the Execute lane-start family.
 */
export const LANE_START_ENTRY: MesSemanticEventCatalogEntry = {
  event_kind: LANE_START_EVENT_KIND,
  caller_fields: ['stage_id', 'slice_id', 'action_token'],
  required_caller_fields: ['stage_id', 'slice_id', 'action_token'],
  runtime_derived_fields: [
    'fact_id',
    'work_id',
    'supersedes_work_ref',
    'plan_binding',
    'delivery_cycle_id',
    'accepted_plan_ref',
    'accepted_plan_digest',
    'accepted_plan_task_graph',
    'task_facts',
  ],
  durable_outputs: [
    { fact_kind: 'work', mutability: 'immutable' },
    { fact_kind: 'task', mutability: 'immutable' },
  ],
  reused_oracles: [
    'resolvePlanAcceptanceGenerationTips',
    'isCycleBearingPlanAcceptanceGeneration',
    'verifyProjectReadySupportError',
    'resolveWorkLineageTips',
    'workLineageKeyOf',
    'readAcceptedPlanExecutionGraph',
    'buildAcceptedPlanTaskGraph',
    'buildLaneWorkFact',
    'buildTaskFact',
  ],
  forbidden_caller_fields: [
    'work_id',
    'fact_id',
    'work_fact',
    'task_facts',
    'supersedes_work_ref',
    'plan_binding',
    'delivery_cycle_id',
    'accepted_plan_ref',
    'accepted_plan_digest',
    'accepted_plan_task_graph',
    'graph_digest',
    'thin_plan_ref',
    'plan_digest',
    'verification_result_ref',
  ],
  failure_codes: ['invalid-field', 'binding-mismatch', 'conflict', 'invalid-derived-fact', 'unreadable'],
  replay_identity: ['stage_id', 'slice_id', 'delivery_cycle_id', 'verification_result_ref', 'action_token'],
  canonicalization: [
    'work_id / work fact_id / task fact_ids = sha256(canonicalStringify(replay_identity)) prefixes (no timestamps, no snapshot digest, no insertion order)',
    'supersedes_work_ref = current lineage tip (fresh attempt) or stored predecessor (byte-identical replay)',
    'mixed Slice: task_status = PLANNED + depends_on_task_ids EXACTLY the accepted-Plan dependency edge set, for IMPLEMENTATION_MISSING Tasks only; pure EXISTING_SEAM Slice opens no implementation lane',
    'accepted binding + plan_digest copied from the current accepted generation fact; the accepted Plan text basis A is used ONLY to read/verify the Plan blob',
    'execution basis B = the mechanical lane git_basis; it may differ from A only with an explicit Brain-confirmed authorized_execution_basis (head = B, dependency_output_refs — empty legal when the accepted-Plan required dependency set is empty; every present citation verified by the ONE dependency-satisfaction owner) — latest HEAD is never implicitly substituted; when B = A the accepted generation authorizes the head; the recorded mechanical lane basis (the normal A == B path OR an explicit B ≠ A authorization) must be the ACTUAL checked-out HEAD of a REAL canonical lane worktree (`isLaneBasisActuallyCheckedOut`); every citation is resolved to a canonical accepted-Plan Task and checked by the ONE dependency-satisfaction owner (successor-barrier `isDependencySatisfiedInConsumerBasis`) — and the REAL required basis dependency set of this lane (the accepted-Plan cross-Slice edges PLUS the same-Slice EXISTING_SEAM edges of its IMPLEMENTATION_MISSING Tasks) is closed through that same owner BEFORE any Work fact is minted, for BOTH the normal A == B path and an explicit A ≠ B authorization (A == B needs no extra authorization object but never proves the required dependencies are available): an empty required set is legal, only same-Slice IMPLEMENTATION_MISSING future outputs are task.start territory, and caller citations never substitute for it; the owner re-reads the consumer basis (same-lane actual worktree output verified against the Runtime-observed content anchor / recorded deletion, or a provenance-tied contained published output whose recorded content anchors match at the output commit and the consumer basis, or an anchored EXISTING_SEAM seam) — never a citation-only / caller-boolean rule',
  ],
};