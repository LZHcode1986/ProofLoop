/**
 * @proofloop/runtime — mechanical catalog family: Execute Task Result
 * acceptance.
 *
 * ONE high-level semantic event `execute.task_result.accept` (R3-A / G6,
 * ADR-026 / E2E-33 / STATIC-41, .agents/contracts/brain/automation/runtime.md#/entities/mes-binding-critical-identity / §4.3 /
 * §5.1, .agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary).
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
 *     NOT durable, .agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier).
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
 *   - the durable `result` fact identity from the semantic replay tuple ONLY —
 *     the submitted envelope's `resultRef` is an OPTIONAL non-identity claimant
 *     that this family never consumes: the first legal NORMAL submission omits
 *     it (no pre-constructed durable identity), and a divergent submitted ref
 *     can never bind the derived identity;
 *   - the TASK_COMPLETE Task fact (via the existing lane builder, whose
 *     TASK_COMPLETE gate requires the accepted durable result bound to the
 *     exact Task);
 *   - when the reliable accepted Result is durable but its non-critical
 *     TASK_COMPLETE projection write was lost, the equivalent ACK is still
 *     re-emitted and the projection is safely re-derived from that Result bound
 *     to the exact current attempt/task — never inferred from a bare fact
 *     (.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse / .agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier, E2E-36);
 *   - the real submission Task fact, minted ONLY as the successor of a
 *     durably recorded IN_PROGRESS start; a record-gap Task (durable PLANNED
 *     or no durable process fact) completes directly without fabricating the
 *     missing PLANNED / IN_PROGRESS / TASK_RESULT_SUBMITTED history
 *     (.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse / .agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier / .agents/contracts/brain/automation/execution.md#/entities/stage-readiness);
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
 *     .agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read / .agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier);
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
import { canonicalStringify } from '../canonical';
import {
  resolveCurrentAcceptedGeneration,
  resolveCurrentWorkTip,
  withResolvedRequestVersionMembers,
} from './binding';
import {
  openCycleDurabilityOfContext,
  resolveCurrentOpenCycle,
} from './cycle';
import { verifyProjectReadySupportError } from './terminal';
import { materializeFail } from './materialization-error';
import { readAcceptedPlanExecutionGraph } from './accepted-plan-reader';
import { buildTaskResultAck, TaskResultAckError } from '../execute/task-result-ack';
import {
  validateWorkerTaskResult,
  TaskResultValidationError,
} from '../execute/task-result';
import { buildTaskFact } from '../execute/lane';
// (S85-A-T01 / PO-S85-A-02..05) The ONE durable repair carry relation —
// writer side of the very same module the read side consumes.
import { validateRepairAcceptance } from '../execute/repair-disposition-carry';
import { resolveCurrentTaskStatus } from './task-status';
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
import { sourceIdentityDigest, payloadString, isNonEmptyString } from './semantic-event-common';
import type {
  EnvelopeFieldDeclaration,
  EnvelopePresenceCondition,
} from '../envelope/mechanism';
import {
  compareWorkerResultToFrozenOriginal,
  resolveWorkerResultProvenance,
  type SourceIntakeWorkerResultProvenance,
} from '../evidence/source-intake-session';

/** The one Task-Result-acceptance event kind. */
export const TASK_RESULT_ACCEPT_EVENT_KIND = 'execute.task_result.accept';

/**
 * (S112-B-T01 / PO-S112-B-01 / PO-S112-B-02) The ONE closed acceptance-control
 * value declaration of the Task-Result-acceptance payload. The handler below
 * consumes these SAME constants (never a second hand-written string list) and
 * the catalog entry links the SAME declaration object to the shape query.
 */
const TASK_RESULT_ACCEPT_RESULT_DISPOSITIONS = ['ACCEPTED'] as const;
const TASK_RESULT_ACCEPT_CONTINUATION_DISPOSITIONS = ['CONTINUE', 'PAUSE'] as const;

/**
 * `disposition_ref` presence is decided by the durable Task / repair state —
 * the first acceptance forbids it and only a bounded repair re-acceptance of an
 * already TASK_COMPLETE Task must carry it — so no payload value can decide it.
 * The declaration therefore states no static verdict of its own: the shape
 * query renders a non-literal presence as `conditional`, and the handler's
 * durable-state gates below stay the acceptance authority.
 */
const TASK_RESULT_ACCEPT_DISPOSITION_REF_PRESENCE: EnvelopePresenceCondition = () => 'optional';

const TASK_RESULT_ACCEPT_PAYLOAD_DECLARATIONS: readonly EnvelopeFieldDeclaration[] = [
  {
    name: 'result_disposition',
    presence: 'required',
    kind: { kind: 'enum', values: TASK_RESULT_ACCEPT_RESULT_DISPOSITIONS },
  },
  {
    name: 'continuation_disposition',
    presence: 'required',
    kind: { kind: 'enum', values: TASK_RESULT_ACCEPT_CONTINUATION_DISPOSITIONS },
  },
  {
    name: 'disposition_ref',
    presence: TASK_RESULT_ACCEPT_DISPOSITION_REF_PRESENCE,
    kind: { kind: 'string' },
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type TaskResultAcceptResultDisposition = (typeof TASK_RESULT_ACCEPT_RESULT_DISPOSITIONS)[number];
type TaskResultAcceptContinuationDisposition = (typeof TASK_RESULT_ACCEPT_CONTINUATION_DISPOSITIONS)[number];

/** The value-domain guard the handler and the shape declaration share. */
function isTaskResultAcceptResultDisposition(value: unknown): value is TaskResultAcceptResultDisposition {
  return typeof value === 'string' && (TASK_RESULT_ACCEPT_RESULT_DISPOSITIONS as readonly string[]).includes(value);
}

/** The value-domain guard the handler and the shape declaration share. */
function isTaskResultAcceptContinuationDisposition(value: unknown): value is TaskResultAcceptContinuationDisposition {
  return typeof value === 'string' && (TASK_RESULT_ACCEPT_CONTINUATION_DISPOSITIONS as readonly string[]).includes(value);
}


/** Cycle anchor: ANY cycle-bearing PVR/PA planning fact (same set as store). */
/**
 * (S23-C-T01 / DEV-01) Cycle / accepted-generation / Work-tip resolution is the
 * ONE shared implementation in `./binding`. This family contributes only its own
 * wording — no private copy may decide currentness again.
 */
const TASK_RESULT_TEXTS = {
  noOpenCycle: 'no acceptance before an accepted Plan generation exists',
  noAcceptedGeneration: 'no acceptance',
  noWorkAttempt: 'result acceptance',
};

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

  // (S85-A-T01 / PO-S85-A-02 / ADR-056 / execution.md:90) The bounded-repair
  // carry binding is caller-owned: a repair re-acceptance names the durable
  // carried disposition it is bound to. It is omitted on every ordinary
  // acceptance, and a FIRST acceptance may never carry one (see the closure
  // below). The value is an existing envelope field — no Worker Result field is
  // added and no result-side supersede edge is introduced.
  const submittedDispositionRef = event.payload.disposition_ref;
  if (
    submittedDispositionRef !== undefined &&
    (typeof submittedDispositionRef !== 'string' || submittedDispositionRef.length === 0)
  ) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} requires disposition_ref, when present, to be a non-empty durable disposition ref — no-write`,
      eventKind,
    );
  }
  if (!isTaskResultAcceptResultDisposition(resultDisposition)) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} requires result_disposition ACCEPTED to materialize an acceptance (REJECTED never writes MES; got ${JSON.stringify(resultDisposition)}) — no-write`,
      eventKind,
    );
  }
  if (!isTaskResultAcceptContinuationDisposition(continuationDisposition)) {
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

  // (contracts §9.1 `worker-result-provenance-interlock` / E2E-107 / ADR-077)
  // TRANSMISSION INTEGRITY, before any durable write: the object Brain accepts
  // must BE the object Brain itself received. The frozen original is resolved
  // ONLY from this call's own parent-session branch (never a caller self-report,
  // never a "latest session", never the submitted envelope's own claim). A
  // branch that carries no inbound Worker Result over Link is not this interlock's
  // case at all (`no_link_context`): the library seam / pure fixture path keeps
  // its exact durable output (E2E-33 / STATIC-41 adapter↔library equivalence).
  const provenance: SourceIntakeWorkerResultProvenance = isNonEmptyString(context.root)
    ? resolveWorkerResultProvenance(
        context.root,
        // The round THIS call closes: its submitted resultId plus the current
        // Slice-lane actionToken. Another round's delivery names neither, so it
        // stays an observation of that superseded round.
        { resultId: validated.resultId, actionToken: laneActionToken },
        process.env,
      )
    : { state: 'no_link_context', cause: 'no_parent_session', reason: 'this write pass carries no canonical project root to address a parent session' };
  if (provenance.state === 'unresolved') {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} cannot resolve the frozen Worker Result original for resultId ${JSON.stringify(validated.resultId)} (${provenance.code}): ${provenance.reason} — no-write; retrieve the delivered original with \`proofloop evidence read\` using the closed \`worker_result_original\` form ({result_id, action_token}) from the SAME Brain session`,
      eventKind,
    );
  }
  if (provenance.state === 'resolved') {
    const divergence = compareWorkerResultToFrozenOriginal(provenance.original, rawResult, validated);
    if (divergence !== undefined) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} submitted Worker Result is not the delivered original (${divergence.member}${divergence.path === undefined ? '' : `; first differing member ${divergence.path}`}): ${divergence.detail} (frozen Link delivery ${JSON.stringify(provenance.original.native_key)}) — durable write refused, no-write; retrieve the delivered original with \`proofloop evidence read\` using the closed \`worker_result_original\` form ({result_id, action_token}) and submit that object unchanged — the refusal locates the first difference only and never echoes the delivered text`,
        eventKind,
      );
    }
  }

  const stageId = validated.stageId;
  const sliceId = validated.sliceId;
  const taskId = validated.taskId;

  const cycle = context.replayCycle ?? resolveCurrentOpenCycle(eventKind, context.current, openCycleDurabilityOfContext(context), TASK_RESULT_TEXTS);
  const generation = resolveCurrentAcceptedGeneration(eventKind, context.current, stageId, cycle, TASK_RESULT_TEXTS);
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
  const workTip = resolveCurrentWorkTip(
    eventKind,
    context.current,
    stageId,
    sliceId,
    acceptedBinding as unknown as MesPlanBinding & { accepted_plan_ref: string; plan_digest: string },
    TASK_RESULT_TEXTS,
  );
  const workId = workTip.work_id as string;
  const expectedWorkTag = sourceIdentityDigest([stageId, sliceId, cycle, acceptedBinding.verification_result_ref, laneActionToken]);
  const expectedWorkId = `mes:work:${stageId}:${sliceId}:${expectedWorkTag}`;
  if (workId !== expectedWorkId) {
    materializeFail('binding-mismatch', `semantic event ${eventKind} lane action token does not resolve to the current Work attempt (stale token / non-current lane, no-write; §4.3)`, eventKind);
  }
  const workBasis = workTip.git_basis;
  const eventBasis = event.binding.git_basis;
  if (workBasis === undefined || (eventBasis !== undefined && (typeof eventBasis !== 'object' || eventBasis === null))) {
    materializeFail('binding-mismatch', `semantic event ${eventKind} requires a full execution Git basis on submitted Result, event binding and current Work — no-write（§5.3）`, eventKind);
  }
  // (contracts.md §2.1.3 / E2E-97) the request-level version object may omit the
  // whole object or a resolvable member: those are resolved FROM the current
  // Work's durable basis, while every submitted member is passed through
  // untouched so the exact comparison below still refuses a wrong explicit value.
  // The RESULT side (`submitted Result.gitBasis`) is never relaxed by this.
  const eventBasisRec = withResolvedRequestVersionMembers(eventBasis, workBasis);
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
    // (S85-A-T01 / PO-S85-A-06) A replay names the SAME acceptance identity: the
    // durable repair binding cannot be swapped under it. The submitted
    // disposition_ref must equal the one recorded on the durable Result.
    const durableDispositionRef =
      typeof existingResult.disposition_ref === 'string' ? existingResult.disposition_ref : undefined;
    if (durableDispositionRef !== submittedDispositionRef) {
      materializeFail(
        'conflict',
        `semantic event ${eventKind} durable result ${JSON.stringify(resultFactId)} already exists bound to disposition_ref ${JSON.stringify(durableDispositionRef)} (submitted ${JSON.stringify(submittedDispositionRef)}) — same acceptance identity, different repair binding, no-write`,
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
      const replayTask = resolveCurrentTaskStatus(context.current, taskId, workId);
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
  const currentTask = resolveCurrentTaskStatus(context.current, taskId, workTip.work_id as string);
  const taskAlreadyComplete = currentTask?.task_status === 'TASK_COMPLETE';
  // (S85-A-T01 / PO-S85-A-01, PO-S85-A-02 / ADR-056 / execution.md:90) A
  // TASK_COMPLETE Task stays a REFUSAL by default — the refusal text below is
  // byte-identical to the pre-repair behaviour, and an acceptance without a
  // repair binding never materializes a second Result. The single exception is
  // a bounded repair delivery carrying a `disposition_ref` that resolves to ONE
  // durable ACCEPTED carried disposition of this Task's scope / accepted
  // generation, whose carry edge names the current effective Result it
  // supersedes (`validateRepairAcceptance`, the same module the read side uses).
  // A FIRST acceptance may never carry a disposition_ref.
  if (taskAlreadyComplete && submittedDispositionRef === undefined) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} Task ${JSON.stringify(taskId)} is already TASK_COMPLETE in the current attempt — cannot re-accept, no-write`,
      eventKind,
    );
  }
  if (!taskAlreadyComplete && submittedDispositionRef !== undefined) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} Task ${JSON.stringify(taskId)} is completing for the FIRST time and must not carry disposition_ref ${JSON.stringify(submittedDispositionRef)} — a repair re-acceptance binds an already accepted Task to a durable carried disposition, no-write`,
      eventKind,
    );
  }
  if (submittedDispositionRef !== undefined) {
    const repairCarry = validateRepairAcceptance({
      facts: context.current,
      dispositionRef: submittedDispositionRef,
      submittedTaskId: taskId,
      expectation: {
        taskId,
        stageId,
        sliceId,
        planRef: acceptedBinding.accepted_plan_ref,
        planDigest,
        workId,
      },
    });
    if (!repairCarry.ok) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} bounded repair binding is not materializable (${repairCarry.failure.code}): ${repairCarry.failure.detail} — no-write`,
        eventKind,
      );
    }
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
    // (S85-A-T01 / PO-S85-A-02 / ADR-056) The bounded-repair carry binding of
    // this accepted Result — the EXISTING envelope field, permitted on the
    // `result` kind only. Omitted on every ordinary (first) acceptance.
    ...(submittedDispositionRef === undefined ? {} : { disposition_ref: submittedDispositionRef as string }),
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
  // (S85-A-T01 / PO-S85-A-02 / ADR-056) `disposition_ref` is an OPTIONAL caller
  // field: it is present exactly on a bounded repair re-acceptance (a second
  // Result of an already TASK_COMPLETE Task bound to a durable carried
  // disposition) and omitted on every ordinary acceptance. Every Worker Result
  // field set / ACK closed set is unchanged.
  caller_fields: [
    'result',
    'lane_action_token',
    'result_disposition',
    'continuation_disposition',
    'reason_code',
    'disposition_ref',
  ],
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
    'submitted resultRef is never consumed for the durable identity — the envelope field is an OPTIONAL claimant omitted on the first legal NORMAL submission (durable result_ref is materializer-derived from the replay tuple and returned via ACK acceptedResultRef; a divergent submitted ref cannot bind)',
    'result_payload_digest from the S03-A-T01 oracle over the validated Worker Task Result',
    'accepted binding + Git basis verified against the current accepted generation; Work tip = current lineage tip',
    'TASK_COMPLETE only via the lane builder gate (ACCEPTED + durable Result bound to exact Task)',
    'bounded repair re-acceptance (S85-A-T01 / ADR-056): a TASK_COMPLETE Task stays a refusal unless the event carries an optional `disposition_ref` that uniquely resolves to ONE durable ACCEPTED/disposition-carried `finding_disposition` of the same scope+accepted generation, not already bound by another durable Result of the same Task, whose `basis_refs` name exactly the same (generation, attempt, Task) Result that is CURRENT at this moment (the durable disposition carry relation is the only ordering — never head equality / array order / newest-wins); only then is a second `result` fact (own resultId, carrying the EXISTING `disposition_ref` envelope field on the `result` kind) plus its own TASK_COMPLETE projection materialized, Task status stays TASK_COMPLETE, and the first acceptance never carries the field',
    'record-gap completion: a Task durable at PLANNED / with no durable process fact still completes from a reliable accepted submission; the missing PLANNED / IN_PROGRESS / TASK_RESULT_SUBMITTED states are never fabricated (TASK_RESULT_SUBMITTED is minted only as the real successor of a durable IN_PROGRESS start)',
    'obligation closure: only an accepted-Plan IMPLEMENTATION_MISSING Task may complete through this event; an EXISTING_SEAM seam Task is already satisfied by its machine seam and a submitted Result for it is an atomic no-write (mixed Slice authorizes only missing Tasks, contracts §4.1.1 / §4.3)',
    'lost non-critical projection: a durable accepted Result whose TASK_COMPLETE Task fact was not persisted still re-emits the equivalent ACK and safely re-derives the projection from that Result bound to the exact current attempt/task — never from a bare fact (E2E-36)',
    'TASK_RESULT_ACK built by the existing ACK oracle over durable facts (never caller-supplied durableFacts)',
    'explicitly recorded (empty) output set (Finding 1): an accepted Result with an empty changedFiles persists changed_files: [] + changed_file_digests: [] (existing schema fields; data about the accepted output, not a license) — the accepted zero-file outcome satisfies a same-lane OR cross-lane dependency on the reliable acceptance itself AFTER the real lane-basis / actual-HEAD proof (a cross-lane consumer needs no published Slice output); an absent changed_files stays unprovable and never proves a zero-file outcome',
  ],
  // (S112-B-T01 / PO-S112-B-01) The single payload declaration link: the
  // shape query renders the two owner value domains and the conditional
  // `disposition_ref` presence from this SAME object the handler validates.
  payload_field_declarations: [{ attributes: TASK_RESULT_ACCEPT_PAYLOAD_DECLARATIONS }],
};