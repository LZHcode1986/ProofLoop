/**
 * @proofloop/runtime — mechanical catalog family: Execute Task start.
 *
 * ONE high-level semantic event `execute.task.start` (Authority closure
 * `.agents/contracts/framework/execution.md#/entities/task-acceptance-barrier` / `.agents/contracts/framework/execution.md#/entities/stage-readiness` / `.agents/contracts/framework/runtime.md#/entities/git-worktree-mechanical-ownership`, E2E-19 / E2E-33 /
 * STATIC-41, ADR-026 / ADR-027).
 *
 * Brain owns dependency-ready Task selection (Brain selects the current
 * Task from the accepted Plan's stable order); Runtime NEVER selects a Task.
 * `execute.task.start` only mechanically verifies that the requested Task is
 * legally startable in the current durable relation and materializes the
 * single `Task(IN_PROGRESS)` fact:
 *
 *   - current accepted generation unique;
 *   - current Work lineage tip unique;
 *   - requested task belongs to the current accepted Plan graph;
 *   - requested task belongs to the current Slice (derived from the
 *     canonical task id);
 *   - requested task is the first dependency-ready Task of the current stable
 *     order (the successor-barrier seam is the ONE dependency-satisfaction
 *     owner: a reliably accepted predecessor outcome, or an accepted Plan
 *     `EXISTING_SEAM`, actually available in the consumer execution basis);
 *   - the requested task is an `IMPLEMENTATION_MISSING` obligation (an
 *     `EXISTING_SEAM` obligation is proven on the code reality, never started);
 *   - a durable `PLANNED` predecessor is NOT required (§2.0 / §4.3): a
 *     record-gap Task starts directly and the missing middle states are never
 *     fabricated;
 *   - lane `actionToken` current (re-derived deterministically from the
 *     caller token against the current Work identity — the token itself is
 *     NOT durable, .agents/contracts/framework/execution.md#/entities/task-acceptance-barrier);
 *   - submitted event Git basis equals the current Work lane basis
 *     (relation owner: event → current Work, NOT → planning generation,
 *     .agents/contracts/framework/runtime.md#/entities/git-worktree-mechanical-ownership).
 *
 * It NEVER selects the next Task, routes, outputs a next action, dispatches
 * a Worker, interprets Plan prose or mutates the dependency graph. Replay of
 * the same legal task.start is byte-stable: it returns the already-durable
 * IN_PROGRESS fact (transaction dedup) and never mints a second IN_PROGRESS
 * history; stale token / wrong task / blocked dependency / stale Work /
 * wrong basis are all typed no-write.
 */
import { createHash } from 'node:crypto';
import { canonicalStringify } from '../canonical';
import {
  resolveCurrentAcceptedGeneration,
  resolveCurrentWorkTip,
} from './binding';
import {
  resolveCurrentOpenCycle,
} from './cycle';
import { materializeFail } from './materialization-error';
import {
  deriveAcceptedPlanJitReadSet,
  readAcceptedPlanExecutionGraph,
  readAcceptedPlanExecutionScopes,
} from './accepted-plan-reader';
import { selectNextReadyTask, SuccessorBarrierError } from '../execute/successor-barrier';
import type { ClassifySliceProofImpactInput } from '../execute/slice-proof-binding';
import { buildTaskFact } from '../execute/lane';
import { resolveCurrentTaskStatus } from './task-status';
import { MES_TASK_ID_RE } from './types';
import type {
  MesSemanticEvent,
  MesSemanticEventCatalogEntry,
  MesSemanticEventHandler,
  MesSemanticEventMaterialization,
} from './semantic-event';
import type { MesFactEnvelope, MesGitBasis, MesPlanBinding } from './types';
import { sourceIdentityDigest, payloadString, isNonEmptyString } from './semantic-event-common';

/** The one Execute Task-start event kind. */
export const TASK_START_EVENT_KIND = 'execute.task.start';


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
 * The ONE mechanical Execute Task-start family handler.
 */
export const taskStartHandler: MesSemanticEventHandler = (event, context): MesSemanticEventMaterialization => {
  const eventKind = event.event_kind;
  const taskId = payloadString(event, 'task_id', eventKind);
  if (!MES_TASK_ID_RE.test(taskId)) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} task_id ${JSON.stringify(taskId)} is not a canonical Task ID — no-write`,
      eventKind,
    );
  }
  const laneActionToken = payloadString(event, 'lane_action_token', eventKind);
  // Stage/slice derive from the canonical task id (S03-A-T01 → S03 / S03-A).
  const sliceId = taskId.slice(0, taskId.lastIndexOf('-'));
  const stageId = sliceId.slice(0, sliceId.indexOf('-'));
  if (!isNonEmptyString(stageId) || !isNonEmptyString(sliceId)) {
    materializeFail('invalid-field', `semantic event ${eventKind} cannot derive stage/slice from task_id ${JSON.stringify(taskId)} — no-write`, eventKind);
  }

  // Fail-fast closed-input validation BEFORE any state read: a task-start
  // request always requires the current mechanical worktree basis.
  const gitBasis = bindingGitBasis(event, eventKind);
  const gitRoot = context.root;
  if (!isNonEmptyString(gitRoot)) {
    materializeFail('unreadable', `semantic event ${eventKind} requires a canonical project root to read the accepted Plan blob — no-write`, eventKind);
  }

  const cycle = context.replayCycle ?? resolveCurrentOpenCycle(
    eventKind,
    context.current,
    // (S43-B-T02 gen8 / PO-S43-B-03) The request Stage this handler already
    // derived from the canonical task_id: the no-open-cycle diagnosis may only
    // use facts of THIS Stage. The default (task-start) wording is kept.
    // Selection / generation / closedness are unchanged.
    { requestStageId: stageId },
  );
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

  // Bounded accepted-Plan execution-graph reader: same-process WeakSet brand.
  const graph = readAcceptedPlanExecutionGraph({
    gitRoot,
    acceptedPlanRef: accepted_plan_ref,
    expectedPlanDigest: plan_digest,
    gitBasisHead,
  });

  // Requested task must belong to the current accepted Plan graph.
  if (!graph.task_ids.includes(taskId)) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} task ${JSON.stringify(taskId)} is not in the current accepted Plan graph — no-write`,
      eventKind,
    );
  }
  // Requested task must belong to the current Slice (canonical slice of the
  // derived lane; the graph carries the slice's task set).
  const sliceTasks = graph.task_ids.filter((id) => id.slice(0, id.lastIndexOf('-')) === sliceId);
  if (!sliceTasks.includes(taskId)) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} task ${JSON.stringify(taskId)} does not belong to slice ${JSON.stringify(sliceId)} of the accepted Plan graph — no-write`,
      eventKind,
    );
  }

  // (.agents/contracts/framework/planning.md#/entities/accepted-plan-machine-read / §4.3) an EXISTING_SEAM obligation is already
  // satisfied by the current code reality: it is never a new implementation
  // start, and starting it would fabricate Work/Task/Result history.
  if (graph.task_obligations[taskId]?.obligation_state === 'EXISTING_SEAM') {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} task ${JSON.stringify(taskId)} is an EXISTING_SEAM obligation proven on the current code reality — no implementation start is opened, no-write`,
      eventKind,
    );
  }

  const acceptedBindingTyped = acceptedBinding as unknown as MesPlanBinding & { accepted_plan_ref: string; plan_digest: string };
  const workTip = resolveCurrentWorkTip(eventKind, context.current, stageId, sliceId, acceptedBindingTyped);
  const workId = workTip.work_id as string;

  // Lane actionToken current: the token is NOT durable (.agents/contracts/framework/execution.md#/entities/task-acceptance-barrier);
  // the Work identity embeds it deterministically, so re-deriving the lane's
  // work identity from the caller token must equal the current Work tip.
  const expectedWorkTag = sourceIdentityDigest([stageId, sliceId, cycle, verification_result_ref, laneActionToken]);
  const expectedWorkId = `mes:work:${stageId}:${sliceId}:${expectedWorkTag}`;
  if (workId !== expectedWorkId) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} lane action token does not resolve to the current Work attempt (stale token / non-current lane, no-write; §4.3)`,
      eventKind,
    );
  }

  // Submitted event Git basis must equal the current Work lane basis
  // (relation owner: event → current Work, NOT → planning generation; §5.3).
  const workBasis = workTip.git_basis;
  if (
    workBasis === undefined ||
    workBasis.head !== gitBasis.head ||
    workBasis.branch !== gitBasis.branch ||
    workBasis.worktree !== gitBasis.worktree
  ) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} submitted event Git basis does not equal the current Work lane basis — no-write（§5.3）`,
      eventKind,
    );
  }

  // Dependency readiness is NOT re-derived here (no second dependency owner):
  // the ONE successor-barrier seam below (§4.3) enforces the stable ready order
  // from the durable relation. The materialized fact records the accepted-Plan
  // dependency edge set of the requested Task.
  const dependencies = graph.edges
    .filter((edge) => edge.kind === 'dependency' && edge.from === taskId)
    .map((edge) => edge.to);

  // Deterministic, replay-stable IN_PROGRESS identity.
  const identity = sourceIdentityDigest([stageId, sliceId, cycle, verification_result_ref, taskId, laneActionToken]);
  const inProgressFactId = `mes:fact:task:${taskId}:${identity}:IN_PROGRESS`;
  const existing = context.current.find((fact) => fact.fact_kind === 'task' && fact.fact_id === inProgressFactId);
  if (existing !== undefined) {
    // Byte-identical replay: return the already-durable IN_PROGRESS fact;
    // the transaction dedups byte-identical facts, so there is never a second
    // IN_PROGRESS history and the snapshot semantics never change.
    return { facts: [existing], acceptedPlanTaskGraph: graph };
  }
  // (Authority E2E-19 stable-order) the requested Task must be the FIRST
  // dependency-ready Task of the accepted-Plan stable order. The Runtime
  // oracle computes first-ready deterministically from the durable state;
  // Brain owns Task SELECTION, but a request that skips a ready predecessor
  // (same Slice, both dependency-ready) is typed no-write. Reuses the
  // existing successor-barrier oracle (no reinvented selection rules).
  let firstReady: string[] = [];
  // (Framework Maintenance C2 ①) Optional RAW reliable-impact facts for an
  // older accepted-Plan generation: the successor barrier re-closes them against
  // its own CURRENT accepted binding and delegates the carry/invalidate decision
  // to the ONE impact owner (`classifySliceProofImpact`). It is never a caller
  // carry-list / boolean; an absent value leaves an older-generation outcome
  // explicitly `unknown` (typed no-write), never an automatic redo.
  const rawReplanImpact: unknown = event.payload.replan_impact;
  try {
    firstReady = selectNextReadyTask({
      sliceId,
      taskOrder: sliceTasks.map((task) => ({
        taskId: task,
        dependsOnTaskIds: graph.edges
          .filter((edge) => edge.kind === 'dependency' && edge.from === task)
          .map((edge) => edge.to),
      })),
      durableFacts: context.current,
      binding: {
        accepted_plan_ref,
        plan_digest,
        work_id: workId,
        git_basis: workBasis,
      },
      taskObligations: graph.task_obligations,
      gitRoot,
      replanImpact: rawReplanImpact as ClassifySliceProofImpactInput | undefined,
    });
  } catch (error) {
    if (error instanceof SuccessorBarrierError && error.code === 'RESULT_BINDING_MISMATCH') {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} ready-task oracle rejected stale/misbound accepted outcome: ${error.message} — no-write`,
        eventKind,
      );
    }
    materializeFail(
      'invalid-derived-fact',
      `semantic event ${eventKind} ready-task oracle failed: ${error instanceof Error ? error.message : String(error)}`,
      eventKind,
    );
  }
  if (firstReady.length === 0 || firstReady[0] !== taskId) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} task ${JSON.stringify(taskId)} is not the first dependency-ready Task of the accepted-Plan stable order (first-ready: ${JSON.stringify(firstReady[0] ?? '(none)')}) — wrong Task relative to stable ready order, no-write（E2E-19）`,
      eventKind,
    );
  }


  // Record-gap tolerant start (.agents/contracts/framework/execution.md#/entities/outcome-recording-and-reuse / §4.3 / §5.1): the durable
  // Task process enum is a real-event record, NOT an independent permission
  // chain. `execute.task.start` does not require a durable `PLANNED`
  // predecessor — a Task with no durable process fact of the current attempt
  // starts directly, and the missing middle states are never fabricated. A Task
  // already past the start (IN_PROGRESS / TASK_RESULT_SUBMITTED / TASK_COMPLETE)
  // is a typed no-write; a byte-identical replay was returned above from its
  // durable IN_PROGRESS fact.
  const currentTask = resolveCurrentTaskStatus(context.current, taskId, workId);
  if (currentTask !== undefined && currentTask.task_status !== 'PLANNED') {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} Task ${JSON.stringify(taskId)} is already at ${JSON.stringify(currentTask.task_status)} in the current Work attempt — task.start is not re-materialized, no-write`,
      eventKind,
    );
  }

  // (S21-A-T02 / REQ-2①④) Per-Task JIT applicability + mechanical derivation.
  //
  // Applicability is a property of the digest-verified accepted Plan's OWN Task
  // structure: that Task either declares an `execution_scope` or it does not.
  // There is NO caller switch, no environment branch, no `jit_eligible` field
  // and no "skip derivation this round" bypass — the caller payload is the
  // closed `task_id` / `lane_action_token` / `replan_impact` set, and the
  // accepted-Plan scope reader is the ONLY classification oracle.
  //
  // The disposition runs AFTER every existing authorization check (so no
  // existing input's failure order / error class / error text changes) and
  // AFTER the replay early-return above (so a replay of an already-durable
  // start fact is never re-judged by this gate), and BEFORE any fact is
  // constructed:
  //
  //   - scope UNDECLARED for the whole Task => legal graph-only Task: the ONE
  //     derivation entry is never called and no JIT content is produced — the
  //     event keeps its pre-existing behavior byte for byte;
  //   - scope DECLARED and structurally valid => derive. A derivation failure
  //     (a missing single source for a static field, or dependency evidence not
  //     provable in this consumer basis) is a typed no-write raised HERE: no
  //     IN_PROGRESS fact, no JIT, no packet, nothing to retry from;
  //   - a scope declared only PARTIALLY, malformed (non-object / non-string
  //     list / unknown key) or CONFLICTING (two readers of the same verified
  //     blob disagree) never reaches the graph-only branch and never downgrades
  //     to it: the accepted-Plan reader, or the cross-check below, fails closed.
  const executionScopes = readAcceptedPlanExecutionScopes({
    gitRoot,
    acceptedPlanRef: accepted_plan_ref,
    expectedPlanDigest: plan_digest,
    gitBasisHead,
  });
  const declaredScope = Object.prototype.hasOwnProperty.call(executionScopes.task_execution_scopes, taskId)
    ? executionScopes.task_execution_scopes[taskId]
    : undefined;
  let jitReadSet: Record<string, unknown> | undefined;
  if (declaredScope !== undefined) {
    // The ONE derivation entry (`.agents/contracts/brain/execute.md`): its input
    // is derived entirely from this event's already-validated current relation —
    // the caller never supplies a static field, a scope or any dependency value.
    const derivation = deriveAcceptedPlanJitReadSet({
      gitRoot,
      durableFacts: context.current,
      taskId,
      laneActionToken,
      gitBasis: workBasis,
      ...(rawReplanImpact !== undefined ? { replanImpact: rawReplanImpact } : {}),
    });
    // (PO-S21-A-12 source conflict) Two independent readers of the SAME
    // digest-verified blob must agree on this Task's classification; a
    // disagreement is a typed no-write — never a silent pick of one side and
    // never a graph-only fallback.
    const derived = derivation.execution_scope;
    if (
      declaredScope.code_paths.length !== derived.code_paths.length ||
      declaredScope.test_paths.length !== derived.test_paths.length ||
      !declaredScope.code_paths.every((entry, index) => entry === derived.code_paths[index]) ||
      !declaredScope.test_paths.every((entry, index) => entry === derived.test_paths[index])
    ) {
      materializeFail(
        'invalid-derived-fact',
        `semantic event ${eventKind} Task ${JSON.stringify(taskId)} accepted-Plan scope classification conflicts with the derived scope (${accepted_plan_ref}) — no JIT, no-write`,
        eventKind,
      );
    }
    jitReadSet = derivation.jit_send_content;
  }
  const planBinding = acceptedBinding as unknown as MesPlanBinding;
  let inProgressFact: MesFactEnvelope;
  try {
    inProgressFact = buildTaskFact({
      task_id: taskId,
      task_status: 'IN_PROGRESS',
      depends_on_task_ids: dependencies,
      work_id: workId,
      fact_id: inProgressFactId,
      authority_refs: [...event.binding.authority_refs],
      plan_binding: planBinding,
      git_basis: workBasis,
    });
  } catch (error) {
    materializeFail(
      'invalid-derived-fact',
      `semantic event ${eventKind} IN_PROGRESS construction failed: ${error instanceof Error ? error.message : String(error)}`,
      eventKind,
    );
  }

  return {
    facts: [inProgressFact],
    acceptedPlanTaskGraph: graph,
    // The derived JIT Read Set travels on the SAME non-durable control channel
    // as the family ACK: verbatim, never re-serialized, never durable. Absent on
    // the graph-only path, so that path's narrow result is unchanged.
    ...(jitReadSet !== undefined ? { jitReadSet } : {}),
  };
};

/**
 * The ONE mechanical catalog entry of the Execute Task-start family.
 */
export const TASK_START_ENTRY: MesSemanticEventCatalogEntry = {
  event_kind: TASK_START_EVENT_KIND,
  caller_fields: ['task_id', 'lane_action_token', 'replan_impact'],
  required_caller_fields: ['task_id', 'lane_action_token'],
  runtime_derived_fields: [
    'fact_id',
    'stage_id',
    'slice_id',
    'work_id',
    'work_tip',
    'task_fact',
    'task_status',
    'depends_on_task_ids',
    'plan_binding',
    'delivery_cycle_id',
    'generation',
    'graph',
    'jit_read_set',
  ],
  durable_outputs: [
    { fact_kind: 'task', mutability: 'immutable' },
  ],
  reused_oracles: [
    'readAcceptedPlanExecutionGraph',
    'readAcceptedPlanExecutionScopes',
    'deriveAcceptedPlanJitReadSet',
    'buildAcceptedPlanTaskGraph',
    'buildTaskFact',
    'resolvePlanAcceptanceGenerationTips',
    'isCycleBearingPlanAcceptanceGeneration',
    'verifyProjectReadySupportError',
    'resolveWorkLineageTips',
    'workLineageKeyOf',
  ],
  forbidden_caller_fields: [
    'fact_id',
    'stage_id',
    'slice_id',
    'work_id',
    'work_fact',
    'task_fact',
    'task_status',
    'depends_on_task_ids',
    'plan_binding',
    'delivery_cycle_id',
    'generation',
    'work_tip',
    'graph',
    'durable_facts',
    'facts',
    'supersedes_work_ref',
    'accepted_plan_ref',
    'accepted_plan_digest',
    'accepted_plan_task_graph',
    'graph_digest',
    'thin_plan_ref',
    'plan_digest',
    'verification_result_ref',
  ],
  failure_codes: ['invalid-field', 'binding-mismatch', 'conflict', 'invalid-derived-fact', 'unreadable'],
  replay_identity: ['stage_id', 'slice_id', 'delivery_cycle_id', 'verification_result_ref', 'task_id', 'lane_action_token'],
  canonicalization: [
    'IN_PROGRESS fact_id = sha256(canonicalStringify(replay_identity)) prefixes (no timestamps, no snapshot digest, no insertion order)',
    'stage/slice derived from the canonical task id (never caller-supplied)',
    'work_id re-derived from the caller lane token must equal the current Work lineage tip (stale token → no-write)',
    'event Git basis must equal the current Work lane basis (relation owner: event → current Work, §5.3)',
    'task_status = IN_PROGRESS; depends_on_task_ids EXACTLY the accepted-Plan dependency edge set of the task',
    'dependency-ready (single owner = successor-barrier): a reliably accepted predecessor outcome or an accepted Plan EXISTING_SEAM, producer-provenance verified and ACTUALLY AVAILABLE in the consumer execution basis — same-lane recorded output physically present in the lane worktree (an EXPLICITLY recorded legal zero-file accepted outcome satisfies on the reliable acceptance itself, after the real canonical lane-basis / actual-HEAD proof still passes — same-lane AND cross-lane: a cross-lane consumer proves its OWN consumer basis and needs no published Slice output for an empty declared file set, and the producer\'s old worktree may be gone after a real cleanup; a legacy record without its output set and a bare TASK_COMPLETE never do), or the producer Slice\'s contained published output unchanged at the consumer basis, or an EXISTING_SEAM whose anchored refs resolve there; an EXISTING_SEAM Task is never started',
    'no durable PLANNED predecessor is required (record-gap start); a byte-identical replay returns the durable IN_PROGRESS fact and no second start history is minted',
    'accepted binding + plan_digest + Git basis copied from the current accepted generation fact',
    'task.start never selects next Task / routes / dispatches / mutates the dependency graph',
    'per-Task JIT applicability is read from the accepted-Plan Task structure only (the declared execution_scope classification); no caller switch / jit_eligible field / environment branch exists — a declared scope derives the ONE JIT Read Set through the single entry, an undeclared scope stays graph-only with no JIT content, and a derivation failure is a typed no-write raised before any fact is constructed',
  ],
};
