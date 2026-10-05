/**
 * @proofloop/runtime — mechanical catalog family: Execute Task Result
 * acceptance.
 *
 * ONE high-level semantic event `execute.task_result.accept` (R3-A / G6,
 * ADR-026 / E2E-33 / STATIC-41, tech-spec/contracts.md §2.1.3 / §4.3 /
 * §5.1, architecture #/entities/mes-operational-transaction-boundary).
 *
 * Brain owns whether a fresh Worker Task Result is accepted and whether the
 * lane continues or pauses; Runtime only verifies that the requested
 * acceptance is legally bindable to the current durable relation and
 * materializes the durable outcome:
 *
 * Caller-owned (semantic sources that cannot be derived from current durable
 * state):
 *   - the submitted Worker Task Result (`result` — the exact envelope the
 *     Worker produced; Runtime re-validates it with the existing
 *     `validateWorkerTaskResult` seam and never trusts caller-shaped facts);
 *   - the Brain acceptance disposition (`ACCEPTED + CONTINUE|PAUSE`) as
 *     control input (REJECTED never produces a durable result / Task
 *     completion, so it is not a materializable acceptance);
 *   - the current Slice-lane action token (`lane_action_token`, Brain-held
 *     opaque token; the submitted result's token must equal it — the token is
 *     NOT durable, contracts.md §4.3).
 *
 * Runtime derives (never caller-supplied):
 *   - the current open delivery cycle and the current accepted Plan
 *     generation of the same (stage, cycle) cohort;
 *   - the current Work lineage tip of that (stage, slice, cycle, generation)
 *     lane, and the current Task of that attempt (its durable status is the
 *     transition source for TASK_COMPLETE);
 *   - the durable `result` fact identity (`fact_id` / `result_ref`) from the
 *     semantic replay identity, and the `result_payload_digest` from the
 *     existing S03-A-T01 digest oracle;
 *   - the TASK_COMPLETE Task fact (via the existing lane builder, whose
 *     TASK_COMPLETE gate requires the accepted durable result bound to the
 *     exact Task);
 *   - when the reliable accepted Result is durable but its non-critical
 *     TASK_COMPLETE projection write was lost, the equivalent ACK is still
 *     re-emitted and the projection is safely re-derived from that Result bound
 *     to the exact current attempt/task — never inferred from a bare fact
 *     (contracts §2.0 / §4.3, E2E-36);
 *   - the real submission Task fact, minted ONLY as the successor of a
 *     durably recorded IN_PROGRESS start; a record-gap Task (durable PLANNED
 *     or no durable process fact) completes directly without fabricating the
 *     missing PLANNED / IN_PROGRESS / TASK_RESULT_SUBMITTED history
 *     (contracts §2.0 / §4.3 / §5.1);
 *   - the closed TASK_RESULT_ACK envelope via the existing ACK builder over
 *     the durable facts — Brain never supplies raw `durableFacts`.
 *
 * Acceptances for R3 (fail-closed, no-write on any deviation): stale
 * Work/generation:
 *   - ambiguous / missing current open cycle or accepted generation;
 *   - the submitted result's stage/slice/task do not belong to the current
 *     lane;
 *   - the Task is a Task of the accepted Plan execution graph and its
 *     obligation classification is IMPLEMENTATION_MISSING (an EXISTING_SEAM
 *     seam Task is already satisfied and never re-completed through a new
 *     implementation Result — mixed Slice authorizes only its missing Tasks,
 *     contracts §4.1.1 / §4.3);
 *   - the Task is already TASK_COMPLETE (cannot re-accept);
 *   - the lane token is stale (submitted token != current lane token);
 *   - replay with a different payload under the same durable identity is a
 *     typed conflict; idempotent replay is byte-stable and returns the
 *     equivalent ACK without a duplicate TASK_COMPLETE.
 *
 * The handler never selects route / next Task / next Stage / next action,
 * never parses Plan Markdown, never reads a caller-supplied graph/fact
 * envelope, and never persists anything but the derived fact delta.
 */
import { createHash } from 'node:crypto';
import { canonicalStringify } from '../cli/proofloop-common';
import {
  isCycleBearingPlanAcceptanceGeneration,
  resolvePlanAcceptanceGenerationTips,
  resolveWorkLineageTips,
  workLineageKeyOf,
} from './binding';
import { verifyProjectReadySupportError } from './terminal';
import { materializeFail } from './materialization-error';
import { readAcceptedPlanExecutionGraph } from './accepted-plan-reader';
import { buildTaskResultAck, TaskResultAckError } from '../execute/task-result-ack';
import {
  validateWorkerTaskResult,
  TaskResultValidationError,
} from '../execute/task-result';
import { buildTaskFact, TASK_STATUSES } from '../execute/lane';
import {
  isLaneBasisWorktreeReality,
  observeProducedPathInWorktree,
  resolveActualWorktreeRoot,
} from '../execute/successor-barrier';
import type {
  MesSemanticEvent,
  MesSemanticEventCatalogEntry,
  MesSemanticEventHandler,
  MesSemanticEventMaterialization,
} from './semantic-event';
import type { MesFactEnvelope, MesGitBasis, MesPlanBinding } from './types';

/** The one Task-Result-acceptance event kind. */
export const TASK_RESULT_ACCEPT_EVENT_KIND = 'execute.task_result.accept';

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}


function payloadString(event: MesSemanticEvent, field: string, eventKind: string): string {
  const value = event.payload[field];
  if (!isNonEmptyString(value)) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a non-empty string ${field}`, eventKind);
  }
  return value;
}

/** Deterministic opaque identity of one semantic acceptance source. */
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
    `semantic event ${eventKind} has no open delivery cycle — no acceptance before an accepted Plan generation exists, no-write`,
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
      `semantic event ${eventKind} finds no current accepted Plan generation for stage ${JSON.stringify(stageId)} cycle ${JSON.stringify(cycle)} — no acceptance, no-write`,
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

/** Resolve the unique current Work-lineage tip of the (stage, slice, cycle, generation) lane. */
function resolveCurrentWorkTip(
  eventKind: string,
  current: readonly MesFactEnvelope[],
  stageId: string,
  sliceId: string,
  acceptedBinding: MesPlanBinding & { accepted_plan_ref: string; plan_digest: string },
): MesFactEnvelope {
  const tips = resolveWorkLineageTips(current);
  if (!tips.ok) {
    materializeFail('binding-mismatch', `semantic event ${eventKind} cannot resolve current Work lineage tips: ${tips.error}`, eventKind);
  }
  const lineageKey = workLineageKeyOf({
    schema_version: 2,
    fact_id: '',
    fact_kind: 'work',
    created_by: 'brain',
    authority_refs: [],
    scope: { stage_id: stageId, slice_id: sliceId },
    plan_binding: acceptedBinding,
    supersedes_work_ref: null,
  } as MesFactEnvelope);
  const cohortTips = tips.tips.filter((fact) => workLineageKeyOf(fact) === lineageKey);
  if (cohortTips.length > 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} finds ${cohortTips.length} current Work tips for the same (stage, slice, cycle, generation) lane — no-write`,
      eventKind,
    );
  }
  if (cohortTips.length === 0) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} finds no current Work attempt for stage ${JSON.stringify(stageId)} slice ${JSON.stringify(sliceId)} — lane start must precede result acceptance, no-write`,
      eventKind,
    );
  }
  return cohortTips[0];
}

/** Find the current durable status of one Task within one Work attempt. */
function resolveCurrentTaskStatus(
  eventKind: string,
  current: readonly MesFactEnvelope[],
  taskId: string,
  workId: string,
): MesFactEnvelope | undefined {
  const taskFacts = current.filter(
    (fact) => fact.fact_kind === 'task' && fact.work_id === workId && fact.scope?.task_id === taskId,
  );
  if (taskFacts.length === 0) return undefined;
  // The status with the highest position in the closed status list is the
  // current one (append-only Task history; same-machine order is never used).
  let currentFact = taskFacts[0];
  for (const fact of taskFacts) {
    if (fact.task_status !== undefined && currentFact.task_status !== undefined) {
      const a = TASK_STATUSES.indexOf(fact.task_status);
      const b = TASK_STATUSES.indexOf(currentFact.task_status);
      if (a > b) currentFact = fact;
    }
  }
  return currentFact;
}

/**
 * The ONE mechanical Execute Task-Result-acceptance family handler.
 */
/**
 * (Framework Maintenance C2 ② / ④) Compute the Runtime-observed CONTENT anchor of
 * a Worker Task's produced files, read from the REAL lane worktree the Result is
 * bound to. The digest is never caller-supplied: the Worker only declares the
 * paths (`changedFiles`), and Runtime hashes the actual bytes through the ONE
 * shared path owner (`observeProducedPathInWorktree`). A path that is TRULY
 * absent inside the root-proven lane worktree is recorded as a `null` DELETION
 * anchor (a legal output removal); a dangling symlink, an escaping parent
 * symlink, an unreadable path (`EACCES` / `ELOOP` / `ENOTDIR`, …) or a
 * non-regular file yields `undefined`, so the physical proof stays unproven
 * (never a fake deletion, never a silent success).
 */
function computeProducedFileDigests(
  gitRoot: string,
  worktree: string,
  files: readonly string[],
): (string | null)[] | undefined {
  if (files.length === 0) return undefined;
  const worktreeRoot = resolveActualWorktreeRoot(gitRoot, worktree);
  if (worktreeRoot === undefined) return undefined;
  const digests: (string | null)[] = [];
  for (const file of files) {
    const observation = observeProducedPathInWorktree(worktreeRoot, file);
    if (observation.kind === 'unproven') return undefined;
    digests.push(observation.kind === 'absent' ? null : observation.digest);
  }
  return digests;
}

export const taskResultAcceptHandler: MesSemanticEventHandler = (
  event,
  context,
): MesSemanticEventMaterialization => {
  const eventKind = event.event_kind;
  const resultRaw = event.payload.result;
  const laneActionToken = payloadString(event, 'lane_action_token', eventKind);
  const resultDisposition = event.payload.result_disposition;
  const continuationDisposition = event.payload.continuation_disposition;

  if (resultDisposition !== 'ACCEPTED') {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} requires result_disposition ACCEPTED to materialize an acceptance (REJECTED never writes MES; got ${JSON.stringify(resultDisposition)}) — no-write`,
      eventKind,
    );
  }
  if (continuationDisposition !== 'CONTINUE' && continuationDisposition !== 'PAUSE') {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} requires continuation_disposition CONTINUE or PAUSE (control input) — no-write`,
      eventKind,
    );
  }
  const reasonCode = event.payload.reason_code;
  if (continuationDisposition === 'PAUSE' && isNonEmptyString(reasonCode) === false) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} requires a non-empty reason_code when continuation_disposition is PAUSE (mirrors the closed ACK rule) — no-write`,
      eventKind,
    );
  }
  if (continuationDisposition === 'CONTINUE' && reasonCode !== undefined) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} forbids reason_code on ACCEPTED + CONTINUE (mirrors the closed ACK rule) — no-write`,
      eventKind,
    );
  }


  // Fail-fast on the raw envelope's discriminating fields BEFORE the full
  // Worker Result re-validation: this family is NORMAL + per-task only, so
  // MES_MAINTENANCE results and taskless (slice-ready/repair) results are
  // closed-field rejections (invalid-field), not derived-fact failures.
  const rawResult = isRecord(resultRaw) ? resultRaw : undefined;
  if (rawResult === undefined) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a Worker Task Result object — no-write`, eventKind);
  }
  if (rawResult.executionMode !== 'NORMAL') {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} only materializes NORMAL Executions (got ${JSON.stringify(rawResult.executionMode)}) — MES_MAINTENANCE never writes MES, no-write`,
      eventKind,
    );
  }
  if (rawResult.taskId === undefined || typeof rawResult.taskId !== 'string' || rawResult.taskId.length === 0) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} requires a per-task validated Result (subShape 'task'); taskless slice-ready/repair results are not Task acceptances — no-write`,
      eventKind,
    );
  }
  // Re-validate the submitted Worker Task Result through the existing seam
  // (never trusts caller-shaped facts; digest is Runtime-computed).
  let validated: ReturnType<typeof validateWorkerTaskResult>;
  try {
    validated = validateWorkerTaskResult(resultRaw);
  } catch (error) {
    const detail =
      error instanceof TaskResultValidationError ? error.message : String(error);
    materializeFail('invalid-derived-fact', `semantic event ${eventKind} carries an invalid Worker Task Result: ${detail}`, eventKind);
  }
  if (validated.executionMode !== 'NORMAL') {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} only materializes NORMAL Executions (got ${JSON.stringify(validated.executionMode)}) — MES_MAINTENANCE never writes MES, no-write`,
      eventKind,
    );
  }
  if (validated.subShape !== 'task' || validated.taskId === undefined) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} requires a per-task validated Result (subShape 'task'); taskless slice-ready/repair results are not Task acceptances — no-write`,
      eventKind,
    );
  }
  if ((validated.actionToken as string) !== laneActionToken) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} submitted actionToken does not equal the current lane token — stale token, no-write（§4.3）`,
      eventKind,
    );
  }

  const stageId = validated.stageId;
  const sliceId = validated.sliceId;
  const taskId = validated.taskId;

  const cycle = resolveCurrentOpenCycle(eventKind, context.current);
  const generation = resolveCurrentAcceptedGeneration(eventKind, context.current, stageId, cycle);
  const acceptedBinding = generation.plan_binding;
  if (acceptedBinding === undefined || acceptedBinding.binding_stage !== 'accepted') {
    materializeFail('binding-mismatch', `semantic event ${eventKind} accepted generation ${JSON.stringify(generation.fact_id)} carries no accepted binding — no-write`, eventKind);
  }
  if (acceptedBinding.accepted_plan_ref !== validated.planRef) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} submitted planRef ${JSON.stringify(validated.planRef)} does not equal the current accepted Plan ${JSON.stringify(acceptedBinding.accepted_plan_ref)} — stale generation, no-write`,
      eventKind,
    );
  }
  // (Authority §5.3 / §7) the accepted generation's Git basis head is used
  // ONLY for exact accepted-Plan blob reconstruction; the Result basis
  // relation owner is the current Work attempt (validated in the fresh
  // path), NOT the planning generation — no Result↔generation comparison.
  const gitBasisHead = generation.git_basis?.head;
  if (typeof gitBasisHead !== 'string' || !/^[0-9a-f]{40}$/.test(gitBasisHead)) {
    materializeFail('binding-mismatch', `semantic event ${eventKind} accepted generation ${JSON.stringify(generation.fact_id)} has no canonical Git basis — no-write`, eventKind);
  }

  // Replay stability: deterministic durable identities from the semantic
  // source — computed BEFORE any write decision, so a replay is recognised
  // against the already-durable acceptance (never from insertion order).
  const identity = sourceIdentityDigest([
    stageId,
    sliceId,
    cycle,
    acceptedBinding.verification_result_ref,
    taskId,
    validated.resultId,
  ]);
  const resultRef = `mes:result:${stageId}:${sliceId}:${identity}`;
  const resultFactId = `mes:fact:result:${stageId}:${sliceId}:${identity}`;

  // R3-A: the TASK_COMPLETE Task fact write triggers the store's accepted-Plan
  // graph binding gate, so the handler reconstructs the branded graph from the
  // durable accepted-Plan identity (same process, G6) — never from the caller.
  const planDigest = acceptedBinding.plan_digest;
  if (typeof planDigest !== 'string' || !/^[0-9a-f]{64}$/.test(planDigest)) {
    materializeFail('binding-mismatch', `semantic event ${eventKind} accepted generation ${JSON.stringify(generation.fact_id)} has no valid plan_digest — no-write`, eventKind);
  }
  const gitRoot = context.root;
  if (!isNonEmptyString(gitRoot)) {
    materializeFail('unreadable', `semantic event ${eventKind} requires a canonical project root to rebuild the accepted Plan graph — no-write`, eventKind);
  }
  const graph = readAcceptedPlanExecutionGraph({
    gitRoot,
    acceptedPlanRef: acceptedBinding.accepted_plan_ref,
    expectedPlanDigest: planDigest,
    gitBasisHead,
  });

  // (Authority §4.1.1 / §4.3, FM §5 C2) obligation closure: only an
  // IMPLEMENTATION_MISSING Task may be completed through this acceptance event.
  // A Task the accepted Plan classifies EXISTING_SEAM is satisfied by its
  // machine-verifiable seam in the current code reality — a pure seam Slice
  // opens no implementation lane and a mixed Slice authorizes ONLY its missing
  // Tasks, so a submitted Result for a seam Task is a Plan-binding deviation.
  // This gate runs BEFORE the replay shortcut and any fact construction, so it
  // is an atomic no-write.
  if (!Object.prototype.hasOwnProperty.call(graph.task_obligations, taskId)) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} Task ${JSON.stringify(taskId)} is not a Task of the accepted Plan execution graph — no acceptance, no-write`,
      eventKind,
    );
  }
  const taskObligation = graph.task_obligations[taskId];
  if (taskObligation.obligation_state !== 'IMPLEMENTATION_MISSING') {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} Task ${JSON.stringify(taskId)} is classified ${JSON.stringify(taskObligation.obligation_state)} in the current accepted Plan — an EXISTING_SEAM obligation is already satisfied by its machine seam and is never completed through a new implementation Result (mixed Slice authorizes only IMPLEMENTATION_MISSING), no-write（§4.1.1 / §4.3）`,
      eventKind,
    );
  }

  // (Authority §5.3 / §4.3) BEFORE any replay shortcut, resolve the current
  // Work lineage tip, verify the lane token resolves to it, and verify the
  // FULL execution Git basis tuple (head/branch/worktree) is equal across
  // submitted Result.gitBasis == event binding.git_basis == current Work.
  // A stale lane (fresh/recovery/rebind successor) is typed no-write even
  // when the same result identity was accepted earlier.
  const workTip = resolveCurrentWorkTip(eventKind, context.current, stageId, sliceId, acceptedBinding as unknown as MesPlanBinding & { accepted_plan_ref: string; plan_digest: string });
  const workId = workTip.work_id as string;
  const expectedWorkTag = sourceIdentityDigest([stageId, sliceId, cycle, acceptedBinding.verification_result_ref, laneActionToken]);
  const expectedWorkId = `mes:work:${stageId}:${sliceId}:${expectedWorkTag}`;
  if (workId !== expectedWorkId) {
    materializeFail('binding-mismatch', `semantic event ${eventKind} lane action token does not resolve to the current Work attempt (stale token / non-current lane, no-write; §4.3)`, eventKind);
  }
  const workBasis = workTip.git_basis;
  const eventBasis = event.binding.git_basis;
  if (workBasis === undefined || eventBasis === undefined || typeof eventBasis !== 'object' || eventBasis === null) {
    materializeFail('binding-mismatch', `semantic event ${eventKind} requires a full execution Git basis on submitted Result, event binding and current Work — no-write（§5.3）`, eventKind);
  }
  const eventBasisRec = eventBasis as unknown as Record<string, unknown>;
  if (
    validated.gitBasis.head !== workBasis.head ||
    validated.gitBasis.branch !== workBasis.branch ||
    validated.gitBasis.worktree !== workBasis.worktree ||
    eventBasisRec.head !== workBasis.head ||
    eventBasisRec.branch !== workBasis.branch ||
    eventBasisRec.worktree !== workBasis.worktree
  ) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} execution Git basis mismatch: submitted Result.gitBasis, event binding.git_basis and current Work.git_basis must be equal on head+branch+worktree (relation owner: Result → current Work; no-write; §5.3)`,
      eventKind,
    );
  }

  // Idempotent replay: the EXACT acceptance (same durable identity) is
  // already materialized. Return the already-durable fact pair plus the
  // equivalent closed ACK over the durable state — the transaction dedups
  // byte-identical facts, so there is never a second TASK_COMPLETE.
  const existingResult = context.current.find(
    (fact) => fact.fact_kind === 'result' && fact.fact_id === resultFactId,
  );
  if (existingResult !== undefined) {
    // (Authority §4.3 / review) the accepted result must belong to the
    // CURRENT Work attempt — a stale-lane replay of a previous attempt's
    // accepted result is no-write. The durable result identity is
    // lane-independent, so the token gate alone cannot prevent cross-attempt
    // identity reuse: the durable work_id is the same-attempt check.
    if (existingResult.work_id !== workId) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} durable result ${JSON.stringify(resultFactId)} belongs to Work attempt ${JSON.stringify(existingResult.work_id)}, not the current Work attempt ${JSON.stringify(workId)} — stale-lane replay, no-write（§4.3）`,
        eventKind,
      );
    }
    if (existingResult.result_payload_digest !== validated.resultPayloadDigest) {
      materializeFail(
        'conflict',
        `semantic event ${eventKind} durable result ${JSON.stringify(resultFactId)} already exists with a different payload digest (${JSON.stringify(existingResult.result_payload_digest)} vs ${JSON.stringify(validated.resultPayloadDigest)}) — same acceptance identity, different payload, no-write`,
        eventKind,
      );
    }
    const completedTaskId = `mes:fact:task:${taskId}:${identity}:TASK_COMPLETE`;
    const existingCompleted = context.current.find(
      (fact) => fact.fact_kind === 'task' && fact.fact_id === completedTaskId,
    );
    let completedTaskFact: MesFactEnvelope;
    if (existingCompleted !== undefined) {
      completedTaskFact = existingCompleted;
    } else {
      // (Authority §2.0 / §4.3 / E2E-36) the durable Result IS the reliable
      // acceptance basis (`acceptedResultRef`); its TASK_COMPLETE Task fact is
      // the completion projection. A lost projection write (board / non-critical
      // process failure) must not revoke the saved acceptance nor suppress the
      // equivalent ACK — the projection is re-derived here from the durable
      // accepted Result bound to the EXACT current attempt/task (same Work
      // attempt + payload digest proven above; `buildTaskFact`'s TASK_COMPLETE
      // gate re-validates ACCEPTED + the exact-task Result), never from the bare
      // result fact alone.
      const replayTask = resolveCurrentTaskStatus(eventKind, context.current, taskId, workId);
      const replayDependsOn = replayTask?.depends_on_task_ids ?? graph.edges
        .filter((edge) => edge.kind === 'dependency' && edge.from === taskId)
        .map((edge) => edge.to);
      const replayBlockedBy = replayTask?.blocked_by_task_id ?? graph.edges
        .find((edge) => edge.kind === 'blocked_by' && edge.from === taskId)?.to;
      try {
        completedTaskFact = buildTaskFact(
          {
            task_id: taskId,
            task_status: 'TASK_COMPLETE',
            depends_on_task_ids: replayDependsOn,
            ...(replayBlockedBy !== undefined ? { blocked_by_task_id: replayBlockedBy } : {}),
            work_id: workId,
            fact_id: completedTaskId,
            authority_refs: [...event.binding.authority_refs],
            plan_binding: existingResult.plan_binding,
            git_basis: existingResult.git_basis,
          },
          {
            resultDisposition: 'ACCEPTED',
            durableResult: existingResult,
            acceptedResultRef: resultRef,
          },
        );
      } catch (error) {
        materializeFail(
          'invalid-derived-fact',
          `semantic event ${eventKind} TASK_COMPLETE reconstruction from the durable accepted Result failed: ${error instanceof Error ? error.message : String(error)}`,
          eventKind,
        );
      }
    }
    let replayAck: unknown;
    try {
      replayAck = buildTaskResultAck({
        laneActionToken,
        submitted: validated,
        decision: {
          resultDisposition: 'ACCEPTED',
          continuationDisposition,
          acceptedResultRef: resultRef,
          ...(typeof reasonCode === 'string' ? { reasonCode } : {}),
        },
        durableFacts: [...context.current, completedTaskFact],
      });
    } catch (error) {
      if (error instanceof TaskResultAckError) {
        materializeFail(
          'binding-mismatch',
          `semantic event ${eventKind} TASK_RESULT_ACK construction failed: ${error.message}`,
          eventKind,
        );
      }
      materializeFail(
        'invalid-derived-fact',
        `semantic event ${eventKind} TASK_RESULT_ACK construction failed: ${error instanceof Error ? error.message : String(error)}`,
        eventKind,
      );
    }
    return {
      facts: [existingResult, completedTaskFact],
      acceptedPlanTaskGraph: graph,
      ack: replayAck,
    };
  }

  // (fresh path) current Work tip + full execution basis were resolved and
  // validated above (before the replay gate) — no second resolution here.
  //
  // (Authority §2.0 / §4.3 / §5.1) process state is NOT an independent
  // permission chain: a record-gap Task — durable at PLANNED, or carrying no
  // durable process fact at all for the current attempt — is completed straight
  // from a reliable accepted submission. The real submission is recorded only as
  // the successor of a durably recorded IN_PROGRESS start; a retained
  // TASK_RESULT_SUBMITTED is never duplicated, and the missing PLANNED /
  // IN_PROGRESS / TASK_RESULT_SUBMITTED states are never fabricated.
  const currentTask = resolveCurrentTaskStatus(eventKind, context.current, taskId, workTip.work_id as string);
  if (currentTask?.task_status === 'TASK_COMPLETE') {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} Task ${JSON.stringify(taskId)} is already TASK_COMPLETE in the current attempt — cannot re-accept, no-write`,
      eventKind,
    );
  }
  const shouldRecordSubmission = currentTask?.task_status === 'IN_PROGRESS';
  // Dependency / blocked provenance: the durable Task edge set when the Task
  // process fact exists, otherwise the accepted Plan graph edge set of the task
  // (the store re-validates both against the branded accepted-Plan graph).
  const dependsOnTaskIds = currentTask?.depends_on_task_ids ?? graph.edges
    .filter((edge) => edge.kind === 'dependency' && edge.from === taskId)
    .map((edge) => edge.to);
  const graphBlockedBy = graph.edges.find((edge) => edge.kind === 'blocked_by' && edge.from === taskId)?.to;
  const blockedByTaskId = currentTask?.blocked_by_task_id ?? graphBlockedBy;


  const gitBasis: MesGitBasis = {
    head: validated.gitBasis.head,
    branch: validated.gitBasis.branch,
    worktree: validated.gitBasis.worktree,
  };
  // (Framework Maintenance C2 ③) Lane-start verification is NOT a permanent fact:
  // re-verify at acceptance time that the claimed immutable Work base really is the
  // mechanical lane reality — a REAL Git worktree of the SAME common repository
  // whose actual checked-out HEAD CONTAINS (or equals) the Work base. A Task-local
  // worker commit on top of the base is a real Runtime outcome and is allowed; a
  // foreign / orphan / wrong-base worktree is a typed no-write.
  if (!isLaneBasisWorktreeReality(gitRoot, { head: gitBasis.head, worktree: gitBasis.worktree })) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} execution basis ${JSON.stringify(gitBasis.worktree)}@${JSON.stringify(gitBasis.head)} is not the REAL canonical lane worktree (a real Git worktree of the same common repository whose actual checked-out HEAD contains the immutable Work base) — wrong basis / worktree, no-write（§5.3 / C2 ③）`,
      eventKind,
    );
  }
  const planBinding = acceptedBinding as unknown as MesPlanBinding;
  // (Framework Maintenance C2 ② / ④) Runtime-observed CONTENT anchor of the
  // produced files, read from the REAL lane worktree — never caller-supplied;
  // `null` marks an observed legal DELETION and `undefined` (an unreadable /
  // unobservable output) stores no content evidence, so a same-lane consumer can
  // never assume the output.
  const producedFileDigests = computeProducedFileDigests(gitRoot, gitBasis.worktree, validated.changedFiles);
  const resultFact: MesFactEnvelope = {
    schema_version: 2,
    fact_id: resultFactId,
    fact_kind: 'result',
    created_by: 'brain',
    authority_refs: [...event.binding.authority_refs],
    scope: { stage_id: stageId, slice_id: sliceId, task_id: taskId },
    work_id: workTip.work_id,
    result_ref: resultRef,
    plan_binding: planBinding,
    git_basis: gitBasis,
    result_id: validated.resultId,
    result_payload_digest: validated.resultPayloadDigest,
    // The producer's ACTUAL output record (Framework Maintenance C2): the
    // canonical produced paths a consumer execution basis must contain. A
    // legal zero-file acceptance is recorded EXPLICITLY (a PRESENT empty
    // changed_files + parallel empty digests — existing schema fields): DATA
    // about the accepted output set, not an additional license. It only records
    // that THIS accepted Result produced no output files — no produced path
    // needs per-file proof; the reliable acceptance, the CURRENT requirements
    // and the provenance / real-basis checks stay independent, and a same-lane
    // consumer is satisfied
    // by the reliable acceptance itself (Framework Maintenance Finding 1; the
    // real lane-basis / actual-HEAD proof still applies before it satisfies —
    // a same-lane OR cross-lane consumer: an empty declared file set has no
    // path to move, so a cross-lane consumer needs no published Slice output
    // and the producer's old worktree may be gone after a real cleanup).
    // An ABSENT field stays unprovable for this exemption — nothing-recorded
    // never proves a zero-file outcome (the durable old outcome is retained).
    ...(validated.changedFiles.length > 0
      ? {
          changed_files: [...validated.changedFiles],
          ...(producedFileDigests !== undefined ? { changed_file_digests: producedFileDigests } : {}),
        }
      : { changed_files: [], changed_file_digests: [] }),
  } as MesFactEnvelope;


  // (Authority §4.3) the real submission is materialized as
  // TASK_RESULT_SUBMITTED only when a durable IN_PROGRESS start of the current
  // attempt is the real predecessor — the Result + TASK_COMPLETE are always
  // materialized in the SAME atomic acceptance transaction. A retained historical
  // Task already durably at TASK_RESULT_SUBMITTED never mints a duplicate
  // (shouldRecordSubmission is false → no SUBMITTED fact here), and a record-gap
  // Task (PLANNED / no process fact) records the completion without fabricating
  // the missing start / intermediate states.
  let submittedTaskFact: MesFactEnvelope | undefined;
  if (shouldRecordSubmission) {
    try {
      submittedTaskFact = buildTaskFact({
        task_id: taskId,
        task_status: 'TASK_RESULT_SUBMITTED',
        depends_on_task_ids: dependsOnTaskIds,
        ...(blockedByTaskId !== undefined ? { blocked_by_task_id: blockedByTaskId } : {}),
        work_id: workTip.work_id,
        fact_id: `mes:fact:task:${taskId}:${identity}:TASK_RESULT_SUBMITTED`,
        authority_refs: [...event.binding.authority_refs],
        plan_binding: planBinding,
        git_basis: gitBasis,
      });
    } catch (error) {
      materializeFail(
        'invalid-derived-fact',
        `semantic event ${eventKind} TASK_RESULT_SUBMITTED construction failed: ${error instanceof Error ? error.message : String(error)}`,
        eventKind,
      );
    }
  }

  let completedTaskFact: MesFactEnvelope;
  try {
    completedTaskFact = buildTaskFact(
      {
        task_id: taskId,
        task_status: 'TASK_COMPLETE',
        depends_on_task_ids: dependsOnTaskIds,
        ...(blockedByTaskId !== undefined ? { blocked_by_task_id: blockedByTaskId } : {}),
        work_id: workTip.work_id,
        fact_id: `mes:fact:task:${taskId}:${identity}:TASK_COMPLETE`,
        authority_refs: [...event.binding.authority_refs],
        plan_binding: planBinding,
        git_basis: gitBasis,
      },
      { resultDisposition: 'ACCEPTED', durableResult: resultFact, acceptedResultRef: resultRef },
    );
  } catch (error) {
    materializeFail(
      'invalid-derived-fact',
      `semantic event ${eventKind} TASK_COMPLETE construction failed: ${error instanceof Error ? error.message : String(error)}`,
      eventKind,
    );
  }

  // Build the closed TASK_RESULT_ACK over the durable facts (current +
  // this submission) — Brain never supplies raw durableFacts.
  let ack: unknown;
  try {
    ack = buildTaskResultAck({
      laneActionToken,
      submitted: validated,
      decision: {
        resultDisposition: 'ACCEPTED',
        continuationDisposition,
        acceptedResultRef: resultRef,
        ...(typeof reasonCode === 'string' ? { reasonCode } : {}),
      },
      durableFacts: [...context.current, ...(submittedTaskFact !== undefined ? [submittedTaskFact] : []), resultFact, completedTaskFact],
    });
  } catch (error) {
    if (error instanceof TaskResultAckError) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} TASK_RESULT_ACK construction failed: ${error.message}`,
        eventKind,
      );
    }
    materializeFail(
      'invalid-derived-fact',
      `semantic event ${eventKind} TASK_RESULT_ACK construction failed: ${error instanceof Error ? error.message : String(error)}`,
      eventKind,
    );
  }

  return {
    facts: [...(submittedTaskFact !== undefined ? [submittedTaskFact] : []), resultFact, completedTaskFact],
    acceptedPlanTaskGraph: graph,
    ack,
  };
};

/**
 * The ONE mechanical catalog entry of the Execute Task-Result-acceptance
 * family.
 */
export const TASK_RESULT_ACCEPT_ENTRY: MesSemanticEventCatalogEntry = {
  event_kind: TASK_RESULT_ACCEPT_EVENT_KIND,
  caller_fields: ['result', 'lane_action_token', 'result_disposition', 'continuation_disposition', 'reason_code'],
  required_caller_fields: ['result', 'lane_action_token', 'result_disposition', 'continuation_disposition'],
  runtime_derived_fields: [
    'fact_id',
    'result_ref',
    'result_payload_digest',
    'work_id',
    'plan_binding',
    'delivery_cycle_id',
    'generation',
    'work_tip',
    'task_fact',
    'ack',
  ],
  durable_outputs: [
    { fact_kind: 'result', mutability: 'immutable' },
    { fact_kind: 'task', mutability: 'immutable' },
  ],
  reused_oracles: [
    'validateWorkerTaskResult',
    'computeResultPayloadDigest',
    'buildTaskResultAck',
    'buildTaskFact',
    'resolvePlanAcceptanceGenerationTips',
    'isCycleBearingPlanAcceptanceGeneration',
    'verifyProjectReadySupportError',
    'resolveWorkLineageTips',
    'workLineageKeyOf',
  ],
  forbidden_caller_fields: [
    'fact_id',
    'result_ref',
    'result_payload_digest',
    'work_id',
    'work_fact',
    'task_fact',
    'plan_binding',
    'delivery_cycle_id',
    'generation',
    'work_tip',
    'ack',
    'durable_facts',
    'facts',
    'supersedes_work_ref',
    'accepted_plan_ref',
    'accepted_plan_digest',
    'graph_digest',
    'thin_plan_ref',
  ],
  failure_codes: ['invalid-field', 'binding-mismatch', 'conflict', 'invalid-derived-fact', 'unreadable'],
  replay_identity: ['stage_id', 'slice_id', 'delivery_cycle_id', 'verification_result_ref', 'task_id', 'result_id'],
  canonicalization: [
    'result_ref / result fact_id / TASK_COMPLETE fact_id = sha256(canonicalStringify(replay_identity)) prefixes (no timestamps, no snapshot digest, no insertion order)',
    'result_payload_digest from the S03-A-T01 oracle over the validated Worker Task Result',
    'accepted binding + Git basis verified against the current accepted generation; Work tip = current lineage tip',
    'TASK_COMPLETE only via the lane builder gate (ACCEPTED + durable Result bound to exact Task)',
    'record-gap completion: a Task durable at PLANNED / with no durable process fact still completes from a reliable accepted submission; the missing PLANNED / IN_PROGRESS / TASK_RESULT_SUBMITTED states are never fabricated (TASK_RESULT_SUBMITTED is minted only as the real successor of a durable IN_PROGRESS start)',
    'obligation closure: only an accepted-Plan IMPLEMENTATION_MISSING Task may complete through this event; an EXISTING_SEAM seam Task is already satisfied by its machine seam and a submitted Result for it is an atomic no-write (mixed Slice authorizes only missing Tasks, contracts §4.1.1 / §4.3)',
    'lost non-critical projection: a durable accepted Result whose TASK_COMPLETE Task fact was not persisted still re-emits the equivalent ACK and safely re-derives the projection from that Result bound to the exact current attempt/task — never from a bare fact (E2E-36)',
    'TASK_RESULT_ACK built by the existing ACK oracle over durable facts (never caller-supplied durableFacts)',
    'explicitly recorded (empty) output set (Finding 1): an accepted Result with an empty changedFiles persists changed_files: [] + changed_file_digests: [] (existing schema fields; data about the accepted output, not a license) — the accepted zero-file outcome satisfies a same-lane OR cross-lane dependency on the reliable acceptance itself AFTER the real lane-basis / actual-HEAD proof (a cross-lane consumer needs no published Slice output); an absent changed_files stays unprovable and never proves a zero-file outcome',
  ],
};