/**
 * @proofloop/runtime — mechanical catalog family: Execute Slice lane start.
 *
 * ONE high-level semantic event `execute.lane.start` (R2-B / G6, ADR-026 /
 * E2E-33 / STATIC-41, .agents/contracts/brain/automation/runtime.md#/entities/mes-binding-critical-identity / §5.1,
 * .agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-succession / work-lineage).
 *
 * Caller-owned (semantic sources that cannot be derived from current durable
 * state):
 *   - the Brain-authorized transition subject (`stage_id`, `slice_id`);
 *   - the lane `actionToken`: the DERIVABLE lane value (§2.1.7)
 *     `"at-lane-v1-" + digest([cycle, stage, slice, accepted-generation
 *     verification ref, predecessor])`. A NEW binding must submit exactly that
 *     value, recomputed here from the same trusted inputs before a Work fact is
 *     minted; a legacy opaque value is accepted only as the replay of an
 *     ALREADY-STORED attempt (already-authorized in-flight work / history).
 * The NORMAL execution binding (`authority_refs`, current mechanical worktree
 * `git_basis`, and — when the execution basis differs from the accepted Plan
 * text basis A — the explicit Brain-confirmed `authorized_execution_basis`)
 * comes from the event binding. The accepted Plan text basis A is used ONLY to
 * read/verify the exact accepted Plan blob; the execution basis B is never
 * forced to equal A and the repository's latest HEAD is never silently
 * substituted for it (.agents/contracts/brain/automation/runtime.md#/entities/git-worktree-mechanical-ownership / E2E-19). The explicit authorization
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
import { canonicalStringify } from '../canonical';
import * as path from 'node:path';
import { canonicalWorktreePath, GitWorktreeError, readGitWorktreeLaneRebuiltTreeState } from '../git-worktree';
import {
  resolveCurrentAcceptedGeneration,
  resolveWorkLineageTips,
  workLineageKeyOf,
} from './binding';
import {
  openCycleDurabilityOfContext,
  resolveCurrentOpenCycle,
} from './cycle';
import { verifyProjectReadySupportError } from './terminal';
// (S95-H-T01 / PO-S95-C-05) The ONE durable marker of an accepted real
// conflict (the same invalid-history owner the integration/status gates read).
import { conflictClosedWorkIds, isIntegrationConflictFinding } from './history-oracle';
import {
  readAcceptedPlanExecutionGraph,
  readAcceptedPlanSliceObligationFingerprints,
} from './accepted-plan-reader';
import { materializeFail } from './materialization-error';
import { buildLaneWorkFact } from '../execute/lane';
import { buildTaskFact } from '../execute/lane';
import { IntegrationStateError, resolveConflictRebuildBasis } from '../execute/integration-state';
import {
  describeReadySelection,
  isDependencySatisfiedInConsumerBasis,
  isLaneBasisActuallyCheckedOut,
  resolveDependencyEvidenceInConsumerBasis,
  resolveSlicePrerequisitesInConsumerBasis,
  SuccessorBarrierError,
  type PlanTaskObligationInput,
  type SlicePrerequisitePlanProjection,
} from '../execute/successor-barrier';
import {
  deriveNarrowCarriedSlicesFor,
  deriveProjectedReplanImpactFor,
  deriveSharedSlicePrerequisiteInputs,
} from '../execute/stage-readiness';
import type { ClassifySliceProofImpactInput } from '../execute/slice-proof-binding';
import { AUTHORIZED_EXECUTION_BASIS_FIELDS, MES_TASK_ID_RE } from './types';
import type { AcceptedPlanTaskGraph } from '../execute/plan-task-graph';
import type {
  MesSemanticEvent,
  MesSemanticEventCatalogEntry,
  MesSemanticEventHandler,
  MesSemanticEventMaterialization,
} from './semantic-event';
import type { MesFactEnvelope, MesGitBasis, MesPlanBinding } from './types';
import { sourceIdentityDigest, payloadString, isNonEmptyString } from './semantic-event-common';

/** The one lane-start event kind. */
export const LANE_START_EVENT_KIND = 'execute.lane.start';

/** Cycle anchor: ANY cycle-bearing PVR/PA planning fact (same set as store). */
/**
 * (S23-C-T01 / DEV-01) Cycle / accepted-generation resolution is the ONE shared
 * implementation in `./binding`. This family contributes only its own wording.
 */
const LANE_TEXTS = {
  noOpenCycle: 'no lane can start before an accepted Plan generation exists',
  noAcceptedGeneration: 'lane start requires an accepted Plan',
  noWorkAttempt: 'lane start',
};

// ──────────────────────────────────────────────────────────────────────────
// Derivable lane actionToken (tech-spec/contracts.md#/entities/derivable-action-token-contract
// §2.1.7 / FR-024 / E2E-99)
//
// The Slice lane value is not an opaque value a caller invents: it is a
// deterministic marker of ONE trusted lane binding —
//   "at-lane-v1-" + SHA-256(canonical JSON of
//     [delivery_cycle_id, stage_id, slice_id, verification_result_ref, predecessor])
// — where the first four parts come from the current trusted accepted Plan
// binding and `predecessor` is the exact `fact_id` of the previous attempt of
// the SAME Work lineage (the EMPTY string for the first attempt). The value is
// recomputed from the same inputs before a Work fact is minted, so restart,
// cold-start recomputation, exact replay and stale rejection are decided by
// readable durable relations — never by a session id, transport id, clock,
// counter or a new persisted field.
//
// `resolveLaneActionToken` is the READ-ONLY derivation entry a caller may use
// BEFORE constructing the event: it answers "which lane value does the current
// trusted binding + unique Work tip produce?" from durable facts alone and
// fails closed when the tip is ambiguous. It never writes and never selects a
// route.
// ──────────────────────────────────────────────────────────────────────────

/** Closed prefix of a derivable lane `actionToken` (§2.1.7). */
export const LANE_ACTION_TOKEN_PREFIX = 'at-lane-v1-';

/** The closed identity parts of one derivable lane `actionToken`. */
export interface LaneActionTokenInput {
  readonly delivery_cycle_id: string;
  readonly stage_id: string;
  readonly slice_id: string;
  readonly verification_result_ref: string;
  /** Exact predecessor Work `fact_id` of the same lineage; the empty string for the first attempt. */
  readonly predecessor: string;
}

/** Does this value claim the derivable form (vs a legacy opaque lane token)? */
export function isDerivedLaneActionToken(token: string): boolean {
  return token.startsWith(LANE_ACTION_TOKEN_PREFIX);
}

/**
 * The CLOSED derivable lane form: `at-lane-v1-` + exactly 64 lowercase hex.
 * A value with a derivable prefix but any other suffix is malformed and is a
 * typed no-write — it never falls back to the legacy opaque path.
 */
export function isCanonicalLaneActionToken(token: string): boolean {
  if (!isDerivedLaneActionToken(token)) return false;
  return /^[0-9a-f]{64}$/.test(token.slice(LANE_ACTION_TOKEN_PREFIX.length));
}

/** The ONE derivable lane `actionToken` formula (§2.1.7). */
export function deriveLaneActionToken(input: LaneActionTokenInput): string {
  return (
    LANE_ACTION_TOKEN_PREFIX +
    sourceIdentityDigest([
      input.delivery_cycle_id,
      input.stage_id,
      input.slice_id,
      input.verification_result_ref,
      input.predecessor,
    ])
  );
}

/** Input of the read-only current-lane derivation entry. */
export interface LaneActionTokenResolutionInput {
  /** Current durable facts (a lane never needs Git / Planning views to derive its token). */
  readonly current: readonly MesFactEnvelope[];
  readonly stage_id: string;
  readonly slice_id: string;
  readonly delivery_cycle_id: string;
  readonly verification_result_ref: string;
}

/** Closed typed gap codes of the read-only current-lane derivation entry. */
export type LaneActionTokenGapCode = 'invalid-field' | 'binding-mismatch';

/** Derivation outcome: the value + its predecessor, or a typed gap (never a write). */
export type LaneActionTokenResolution =
  | { readonly ok: true; readonly action_token: string; readonly predecessor: string }
  | { readonly ok: false; readonly code: LaneActionTokenGapCode; readonly error: string };

/**
 * Derive the CURRENT lane `actionToken` from durable relations only: the given
 * trusted (cycle, Stage, Slice, accepted-generation verification) plus the
 * unique Work-lineage tip as the predecessor. An ambiguous / broken Work
 * lineage is a typed gap — never a guessed predecessor, never "newest wins".
 */
export function resolveLaneActionToken(input: LaneActionTokenResolutionInput): LaneActionTokenResolution {
  const members: readonly (readonly [string, string])[] = [
    ['stage_id', input.stage_id],
    ['slice_id', input.slice_id],
    ['delivery_cycle_id', input.delivery_cycle_id],
    ['verification_result_ref', input.verification_result_ref],
  ];
  for (const [field, value] of members) {
    if (!isNonEmptyString(value)) {
      return { ok: false, code: 'invalid-field', error: `resolveLaneActionToken requires a non-empty string ${field}` };
    }
  }
  const tips = resolveWorkLineageTips(input.current);
  if (!tips.ok) {
    return { ok: false, code: 'binding-mismatch', error: `cannot resolve current Work lineage tips: ${tips.error}` };
  }
  const lineageKey = workLineageKeyOf({
    schema_version: 2,
    fact_id: '',
    fact_kind: 'work',
    created_by: 'brain',
    authority_refs: [],
    scope: { stage_id: input.stage_id, slice_id: input.slice_id },
    plan_binding: {
      binding_stage: 'accepted',
      accepted_plan_ref: '',
      verification_result_ref: input.verification_result_ref,
      delivery_cycle_id: input.delivery_cycle_id,
    },
    supersedes_work_ref: null,
  } as unknown as MesFactEnvelope);
  if (lineageKey === undefined) {
    return {
      ok: false,
      code: 'binding-mismatch',
      error: `cannot derive a Work-lineage key for stage ${JSON.stringify(input.stage_id)} slice ${JSON.stringify(input.slice_id)} cycle ${JSON.stringify(input.delivery_cycle_id)} — no-write`,
    };
  }
  const cohort = tips.tips.filter((fact) => workLineageKeyOf(fact) === lineageKey);
  if (cohort.length > 1) {
    return {
      ok: false,
      code: 'binding-mismatch',
      error: `finds ${cohort.length} current Work tips for the same (stage, slice, cycle, generation) lane — the lane action token is not derivable, no-write`,
    };
  }
  const predecessor = cohort.length === 1 ? cohort[0].fact_id : '';
  return {
    ok: true,
    action_token: deriveLaneActionToken({
      delivery_cycle_id: input.delivery_cycle_id,
      stage_id: input.stage_id,
      slice_id: input.slice_id,
      verification_result_ref: input.verification_result_ref,
      predecessor,
    }),
    predecessor,
  };
}

/**
 * Resolve the ALREADY-STORED lane attempt a token names, if any.
 *
 * The identity is read from the durable Work's OWN saved binding —
 * `workTag = sha256([stage, slice, the Work's cycle, the Work's accepted
 * generation verification ref, token])` — never from the current lane HEAD, the
 * current open cycle or the current accepted generation. That is what makes a
 * replay of a saved attempt byte-identical across an accepted-generation
 * rebind, and it is also why a legacy opaque value is only ever accepted here:
 * as the identity of an attempt that is already durable.
 */
function resolveStoredLaneWork(
  eventKind: string,
  current: readonly MesFactEnvelope[],
  stageId: string,
  sliceId: string,
  actionToken: string,
): MesFactEnvelope | undefined {
  const matches = current.filter((fact) => {
    if (fact.fact_kind !== 'work') return false;
    if (fact.scope?.stage_id !== stageId || fact.scope?.slice_id !== sliceId) return false;
    const binding = fact.plan_binding;
    if (binding === undefined || binding.binding_stage !== 'accepted') return false;
    const cycle = binding.delivery_cycle_id;
    const verification = binding.verification_result_ref;
    if (!isNonEmptyString(cycle) || !isNonEmptyString(verification)) return false;
    const workTag = sourceIdentityDigest([stageId, sliceId, cycle, verification, actionToken]);
    return fact.fact_id === `mes:fact:work:${stageId}:${sliceId}:${workTag}`;
  });
  if (matches.length > 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} finds ${matches.length} stored Work attempts named by lane action_token ${JSON.stringify(actionToken)} — ambiguous stored identity, no-write (§2.1.7)`,
      eventKind,
    );
  }
  return matches[0];
}

/**
 * (S94-B repair / disposition mes:fact:finding_disposition:S94:731e55…)
 * The accepted-Plan TEXT basis A of an ALREADY-STORED lane attempt.
 *
 * A replay must resolve A the SAME way the create branch does — from this
 * attempt's OWN accepted Plan generation, never from the stored execution basis
 * B (`storedWork.git_basis.head`). Reading the accepted Plan blob at B would
 * ask Git for a commit at which the Plan text may already have moved, so a
 * legitimate A ≠ B replay would fail the plan_digest gate it was created under.
 * The bounded read is over THIS request's durable read set only:
 *   1. the `plan_acceptance` generation whose own accepted binding IS this
 *      attempt's binding (same accepted_plan_ref / plan_digest /
 *      verification_result_ref) — the same fact the create branch names
 *      `generation`;
 *   2. otherwise the PLAN_READY `planning_verification_result` the binding
 *      exact-resolves to (both denote the same basis on the creation path);
 *   3. otherwise A stays unknown — `undefined` rather than guessed — and the
 *      caller keeps the pre-existing stored-head read for a corpus that no
 *      longer carries this attempt's generation.
 */
function resolveStoredPlanTextBasisHead(
  current: readonly MesFactEnvelope[],
  binding: Extract<MesPlanBinding, { readonly binding_stage: 'accepted' }>,
): string | undefined {
  const canonicalHead = (fact: MesFactEnvelope): string | undefined => {
    const value = fact.git_basis?.head;
    return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value) ? value : undefined;
  };
  const generation = current.find(
    (fact) =>
      fact.fact_kind === 'plan_acceptance' &&
      fact.plan_binding !== undefined &&
      fact.plan_binding.binding_stage === 'accepted' &&
      fact.plan_binding.accepted_plan_ref === binding.accepted_plan_ref &&
      fact.plan_binding.plan_digest === binding.plan_digest &&
      fact.plan_binding.verification_result_ref === binding.verification_result_ref,
  );
  const generationHead = generation === undefined ? undefined : canonicalHead(generation);
  if (generationHead !== undefined) return generationHead;
  const verificationFact = current.find(
    (fact) => fact.fact_kind === 'planning_verification_result' && fact.fact_id === binding.verification_result_ref,
  );
  return verificationFact === undefined ? undefined : canonicalHead(verificationFact);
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
    if (!(AUTHORIZED_EXECUTION_BASIS_FIELDS as readonly string[]).includes(key)) {
      materializeFail(
        'invalid-field',
        `semantic event ${eventKind} authorized_execution_basis carries unknown field ${JSON.stringify(key)} (closed set: ${AUTHORIZED_EXECUTION_BASIS_FIELDS.join(', ')})`,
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
  obligations?: Readonly<Record<string, PlanTaskObligationInput>>,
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
  if (typeof byResultRef?.scope?.task_id === 'string') return byResultRef.scope.task_id;
  if (obligations !== undefined) {
    for (const [taskId, obligation] of Object.entries(obligations)) {
      if (obligation.obligation_state === 'EXISTING_SEAM' && obligation.verification_refs.includes(ref)) return taskId;
    }
  }
  return undefined;
}
/**
 * The ONE mechanical Execute lane-start family handler.
 */
/**
 * (S97-B-T01 / PO-S97-B-01, PO-S97-B-02) The SAME public full-projection
 * derivation entry the Stage readiness seam consumes, invoked INSIDE this
 * `execute.lane.start` transaction: the closed pairwise input is derived from the
 * durable fact closure + the two EXACT digest-verified Plan blobs (each at its own
 * `plan_acceptance` Git basis) and handed to the successor barrier, which
 * re-binds it to THIS lane Work identity and lets the ONE impact owner classify
 * it. A caller / Worker supplies nothing.
 *
 * An input the derivation cannot prove is never fabricated: the barrier then
 * keeps the EXISTING E2E-39 Case K minimal derivation byte-identically. The
 * derivation is read-only and never degrades an unprovable input to `unknown`.
 */

/**
/**
 * (Authority §2.0 / §5.3 / Framework Maintenance C2 / Finding 2 / BLOCKER B;
 * S94-B repair / PO-S94-B-02 / E2E-99)
 * Close the lane's REAL required basis dependency set BEFORE any Work fact is
 * minted. Every required dependency (and every submitted citation) is proven by
 * the ONE dependency-satisfaction owner over the ACTUAL consumer execution
 * basis — a replay reproduces an already-authorized attempt and never re-proves
 * dependencies against a later basis.
 *
 * `authorized_execution_basis.dependency_output_refs` is the SAME member on both
 * sides of the lane identity and is judged by the SAME rule: a NEW binding and
 * a REPLAY of a stored attempt must both submit exactly this lane's closed
 * required basis dependency set in canonical order. An added / removed /
 * reordered citation is a typed `invalid-field` no-write naming the derived set,
 * so no stored attempt can carry a member the Runtime cannot identify later.
 */
function assertLaneBasisDependencies(input: {
  readonly eventKind: string;
  readonly current: readonly MesFactEnvelope[];
  readonly graph: AcceptedPlanTaskGraph;
  readonly implementationTaskIds: readonly string[];
  readonly sliceId: string;
  readonly acceptedPlanRef: string;
  readonly planDigest: string;
  readonly gitBasis: MesGitBasis;
  readonly gitRoot: string;
  readonly authorizedBasis:
    | { readonly head: string; readonly dependency_output_refs: readonly string[]; readonly replan_impact?: unknown }
    | undefined;
  /** The unique current delivery cycle of the accepted generation (S97-B-T01). */
  readonly cycle: string;
  /** Pre-derived in the same transaction (S102-A-T02): the SAME inputs the readiness guard consumes. */
  readonly projectedReplanImpact?: ClassifySliceProofImpactInput;
  readonly narrowCarriedSlices?: readonly string[];
  /** (S133-B-T01) The SAME shared Slice-prerequisite projection / obligations construction. */
  readonly plan: SlicePrerequisitePlanProjection;
  readonly obligations: Readonly<Record<string, PlanTaskObligationInput>>;
  /** (S133-B-T04) True when this event replays an already-stored Work attempt. */
  readonly isReplay: boolean;
}): void {
  const {
    eventKind,
    current,
    graph,
    plan,
    obligations,
    implementationTaskIds,
    sliceId,
    acceptedPlanRef: accepted_plan_ref,
    planDigest: plan_digest,
    cycle,
    projectedReplanImpact: precomputedProjectedReplanImpact,
    narrowCarriedSlices: precomputedNarrowCarriedSlices,
    gitBasis,
    gitRoot,
    authorizedBasis,
    isReplay,
  } = input;
  // (S97-B-T01 / PO-S97-B-02) The cross-generation pairwise proof is derived by
  // the SAME public entry the readiness seam consumes (durable facts + the two
  // EXACT digest-verified Plan blobs at their own bases) and handed to the ONE
  // dependency owner; an unprovable derivation keeps the EXISTING Case K minimal
  // derivation, never a fabricated projection.
  const projectedReplanImpact =
    precomputedProjectedReplanImpact ??
    deriveProjectedReplanImpactFor({
      gitRoot,
      facts: current,
      stageId: sliceId.slice(0, sliceId.indexOf('-')),
      cycle,
    });
  // (S100-K-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 8 条,
  // ADR-092) The ONE narrow-carry conclusion of THIS transaction, derived from the
  // SAME facts + exact digest-verified blobs + availability owner the Stage
  // readiness judgement consumes (that leg reads the accepted Plan above this
  // seam). Every required / cited basis dependency below is judged by the SAME
  // dependency owner with it, so a narrow-carried Slice's older-generation
  // outcome is not blocked by an independently invalidated projection — caller
  // zero input, no disposition rewrite, no second carry judgement.
  const narrowCarriedSlices =
    precomputedNarrowCarriedSlices ??
    [
      ...deriveNarrowCarriedSlicesFor({
        facts: current,
        stageId: sliceId.slice(0, sliceId.indexOf('-')),
        gitRoot,
        acceptedPlanRef: accepted_plan_ref,
        acceptedPlanDigest: plan_digest,
        consumerBasis: { head: gitBasis.head, worktree: gitBasis.worktree },
      }),
    ];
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
  // (S133-B-T01) New-plan Slice-level prerequisites (Slice depends_on) are the
  // WHOLE predecessor Slice and are decided by the ONE shared evaluator on the
  // ACTUAL lane execution basis. Waiting and unprovable reasons each keep their
  // own named wording; zero Work/Task facts are minted on refusal. Legacy plans
  // keep their original task-edge path (including cross-Slice old edges).
  let newPlanEvaluation: ReturnType<typeof resolveSlicePrerequisitesInConsumerBasis> | undefined;
  if (!plan.has_legacy_task_edges) {
    const evaluation = resolveSlicePrerequisitesInConsumerBasis({
      sliceId,
      plan,
      durableFacts: current,
      acceptedPlanRef: accepted_plan_ref,
      planDigest: plan_digest,
      consumerBasis: { head: gitBasis.head, worktree: gitBasis.worktree },
      obligations,
      gitRoot,
      replanImpact: authorizedBasis?.replan_impact as ClassifySliceProofImpactInput | undefined,
      projectedReplanImpact,
      narrowCarriedSlices,
    });
    newPlanEvaluation = evaluation;
    if (!evaluation.satisfied) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} lane-start Slice prerequisite refused: ${evaluation.detail ?? `Slice ${sliceId} prerequisites are not satisfied`} — no-write`,
        eventKind,
      );
    }
  }
  const evidenceSet = new Set<string>(newPlanEvaluation?.evidence_refs ?? []);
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
  // (S94-B repair / PO-S94-B-02, E2E-99) The submitted citation set is the
  // SAME member on both sides of the lane identity, so it is judged ONCE, after
  // the two satisfaction gates below: a NEW binding and a REPLAY must both
  // submit exactly this lane's closed required basis dependency set in canonical
  // order. The equality check sits last on purpose — a citation the ONE
  // dependency-satisfaction owner already refuses keeps its own "missing
  // dependency output" refusal, while an EXTRA citation that is genuinely
  // satisfiable (the former create-side tolerance) is refused here as an
  // invalid-field naming the derived set instead of being silently accepted and
  // then unverifiable at replay.
  for (const dependencyTaskId of requiredBasisDeps) {
    let satisfiedDependency = false;
    try {
      const evidence = resolveDependencyEvidenceInConsumerBasis({
        dependencyTaskId,
        durableFacts: current,
        acceptedPlanRef: accepted_plan_ref,
        planDigest: plan_digest,
        consumerBasis: { head: gitBasis.head, worktree: gitBasis.worktree },
        obligations: graph.task_obligations,
        gitRoot,
        replanImpact: authorizedBasis?.replan_impact as ClassifySliceProofImpactInput | undefined,
        projectedReplanImpact,
        narrowCarriedSlices,
      });
      satisfiedDependency = evidence.satisfied;
      if (satisfiedDependency) for (const ref of evidence.evidence_refs) evidenceSet.add(ref);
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
  if (authorizedBasis !== undefined && plan.has_legacy_task_edges) {
    for (const ref of authorizedBasis.dependency_output_refs) {
      const dependencyTaskId = resolveCitedDependencyTask(ref, current, graph, graph.task_obligations);
      let satisfied = false;
      if (dependencyTaskId !== undefined) {
        try {
          satisfied = isDependencySatisfiedInConsumerBasis({
            dependencyTaskId,
            durableFacts: current,
            acceptedPlanRef: accepted_plan_ref,
            planDigest: plan_digest,
            consumerBasis: { head: gitBasis.head, worktree: gitBasis.worktree },
            obligations: graph.task_obligations,
            gitRoot,
            replanImpact: authorizedBasis.replan_impact as ClassifySliceProofImpactInput | undefined,
            projectedReplanImpact,
            narrowCarriedSlices,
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
  // 3) The citation IDENTITY: the submitted array must EQUAL the derived
  //    required basis dependency set in canonical order — the SAME rule for a
  //    NEW binding and a REPLAY (this member is not persisted on the Work fact,
  //    so its derivable form is the only identity the Runtime can prove on
  //    either side). Placed after the satisfaction gates: an unsatisfiable
  //    citation keeps its own refusal, a satisfiable EXTRA one is refused here.
  if (authorizedBasis !== undefined) {
    const derivedCitations = [...evidenceSet].sort();
    const legacyTaskCitations = [...requiredBasisDeps].sort();
    const submittedCitations = [...authorizedBasis.dependency_output_refs];
    const matchesDerived = canonicalStringify(submittedCitations) === canonicalStringify(derivedCitations);
    const matchesLegacyReplay =
      isReplay &&
      plan.has_legacy_task_edges &&
      canonicalStringify(submittedCitations) === canonicalStringify(legacyTaskCitations);
    if (!matchesDerived && !matchesLegacyReplay) {
      materializeFail(
        'invalid-field',
        `semantic event ${eventKind} authorized_execution_basis.dependency_output_refs ${JSON.stringify(submittedCitations)} must equal this lane's derived required evidence refs (canonical order: ${JSON.stringify(derivedCitations)}${isReplay && plan.has_legacy_task_edges ? `; legacy stored Task refs: ${JSON.stringify(legacyTaskCitations)}` : ''}) — the same member is judged by the same rule on a NEW binding and on the replay of a stored attempt, so an extra / missing / reordered / Task-id-only / foreign citation is refused where it is first submitted instead of becoming unverifiable later (no-write; §2.1.7 / §5.3)`,
        eventKind,
      );
    }
  }

}

/**
 * (S102-A-T02 / `tech-spec/contracts.md#/entities/completed-slice-reopen-guard`,
 * ADR-095, E2E-113) The ONE mechanical completion reading of a fresh lane
 * request, taken from the SAME `describeReadySelection` owner the Task-start /
 * Stage-readiness seams consume. It never re-derives Task currentness: the
 * accepted Plan is the exact digest-verified current generation graph already
 * read by this transaction, and every reason comes from the ready-selection
 * entry of that same owner.
 *
 * Returns the per-Task completion reasons ONLY when the Slice's non-empty
 * IMPLEMENTATION_MISSING Task set is, item by item, `COMPLETED_CURRENT` or
 * `COMPLETED_CARRIED` (mixed allowed). Any incomplete / invalidated /
 * unavailable / unproven Task leaves the existing lane path byte-identical.
 */
function completedImplementationTaskReasons(input: {
  readonly eventKind: string;
  readonly current: readonly MesFactEnvelope[];
  readonly graph: AcceptedPlanTaskGraph;
  readonly sliceId: string;
  readonly implementationTaskIds: readonly string[];
  readonly acceptedPlanRef: string;
  readonly planDigest: string;
  readonly gitBasis: MesGitBasis;
  readonly gitRoot: string;
  readonly workId: string;
  readonly projectedReplanImpact?: ClassifySliceProofImpactInput;
  readonly narrowCarriedSlices: readonly string[];
}): readonly { readonly taskId: string; readonly reason: string }[] | undefined {
  const sliceTasks = input.graph.task_ids.filter(
    (taskId) => taskId.slice(0, taskId.lastIndexOf('-')) === input.sliceId,
  );
  // The completion reading is only meaningful when every IMPLEMENTATION_MISSING
  // Task of THIS Slice has at least one durable TASK_COMPLETE record. This is
  // not a currentness judgement: it only keeps an obviously unfinished Slice on
  // its existing transaction path (the one `describeReadySelection` owner below
  // still decides every reason).
  const recordedComplete = new Set(
    input.current
      .filter((fact) => fact.fact_kind === 'task' && fact.task_status === 'TASK_COMPLETE')
      .map((fact) => fact.scope?.task_id)
      .filter((taskId): taskId is string => typeof taskId === 'string'),
  );
  if (!input.implementationTaskIds.every((taskId) => recordedComplete.has(taskId))) return undefined;
  const implementation = new Set(input.implementationTaskIds);
  let description;
  try {
    description = describeReadySelection({
      sliceId: input.sliceId,
      taskOrder: sliceTasks.map((taskId) => ({
        taskId,
        dependsOnTaskIds: input.graph.edges
          .filter((edge) => edge.kind === 'dependency' && edge.from === taskId)
          .map((edge) => edge.to),
      })),
      durableFacts: input.current,
      binding: {
        accepted_plan_ref: input.acceptedPlanRef,
        plan_digest: input.planDigest,
        work_id: input.workId,
        git_basis: input.gitBasis,
      },
      taskObligations: input.graph.task_obligations,
      gitRoot: input.gitRoot,
      projectedReplanImpact: input.projectedReplanImpact,
      narrowCarriedSlices: input.narrowCarriedSlices,
    });
  } catch (error) {
    if (error instanceof SuccessorBarrierError && error.code === 'RESULT_BINDING_MISMATCH') {
      materializeFail(
        'binding-mismatch',
        `semantic event ${input.eventKind} slice ${JSON.stringify(input.sliceId)} completion currentness cannot be proven by the ready-selection owner: ${error.message} — no-write`,
        input.eventKind,
      );
    }
    materializeFail(
      'invalid-derived-fact',
      `semantic event ${input.eventKind} slice ${JSON.stringify(input.sliceId)} completion check failed: ${error instanceof Error ? error.message : String(error)} — no-write`,
      input.eventKind,
    );
  }
  const entries = description.entries.filter((entry) => implementation.has(entry.taskId));
  if (entries.length === 0 || entries.length !== implementation.size) return undefined;
  const completedReasons = new Set(['COMPLETED_CURRENT', 'COMPLETED_CARRIED']);
  if (!entries.every((entry) => completedReasons.has(entry.reason))) return undefined;
  return entries.map((entry) => ({ taskId: entry.taskId, reason: entry.reason }));
}

/**
 * (S102-A-T02 / `tech-spec/contracts.md#/entities/parallel-stage-integration-contract`
 * §4.7「完成 Task 后申请冲突 successor」/ E2E-113) The ONE exception to the
 * completed-Slice reopen guard: a REAL accepted conflict of the current lineage
 * tip authorizes exactly ONE same-generation Work successor at the fixed
 * conflict HEAD, and only after the original lane really carries the rebuilt
 * tree. Every member is read from the existing owners — the Finding tuple via
 * `resolveConflictRebuildBasis`, the rebuilt tree via the read-only
 * `git-worktree` owner. A missing / ambiguous / misbound / already-integrated
 * candidate or a lane without a provable rebuild is a typed no-write.
 */
function conflictAuthorizesCompletedSliceReopen(input: {
  readonly eventKind: string;
  readonly current: readonly MesFactEnvelope[];
  readonly stageId: string;
  readonly sliceId: string;
  readonly currentTip: MesFactEnvelope | undefined;
  readonly acceptedPlanRef: string;
  readonly acceptedPlanDigest: string;
  readonly gitBasis: MesGitBasis;
  readonly gitRoot: string;
}): boolean {
  const workId = input.currentTip === undefined ? undefined : String(input.currentTip.work_id ?? '');
  if (workId === undefined || workId.length === 0 || !conflictClosedWorkIds(input.current).has(workId)) return false;
  const findings = input.current.filter(
    (fact) =>
      fact.fact_kind === 'finding' &&
      isIntegrationConflictFinding(fact) &&
      String(fact.work_id ?? '') === workId &&
      fact.scope?.stage_id === input.stageId &&
      fact.scope?.slice_id === input.sliceId,
  );
  if (findings.length !== 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${input.eventKind} slice ${JSON.stringify(input.sliceId)} carries ${findings.length} INTEGRATION.CONFLICT Finding(s) for the current Work tip ${JSON.stringify(workId)} — a conflict-authorized successor requires exactly ONE such accepted Finding (missing / ambiguous authorization never reopens a completed Slice; no-write; §4.7 / E2E-113)`,
      input.eventKind,
    );
  }
  const finding = findings[0];
  const findingBinding = finding.plan_binding;
  if (
    findingBinding === undefined ||
    findingBinding.binding_stage !== 'accepted' ||
    findingBinding.accepted_plan_ref !== input.acceptedPlanRef ||
    findingBinding.plan_digest !== input.acceptedPlanDigest
  ) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${input.eventKind} slice ${JSON.stringify(input.sliceId)} conflict Finding ${JSON.stringify(finding.fact_id)} does not bind the current accepted Plan generation (${JSON.stringify(input.acceptedPlanRef)} / ${JSON.stringify(input.acceptedPlanDigest)}) — a conflict of another generation never authorizes this successor (no-write; §4.7 / E2E-113)`,
      input.eventKind,
    );
  }
  let basis;
  try {
    basis = resolveConflictRebuildBasis(input.current, {
      stage: input.stageId,
      slice: input.sliceId,
      conflict_finding_ref: String(finding.fact_id),
    });
  } catch (error) {
    if (error instanceof IntegrationStateError) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${input.eventKind} slice ${JSON.stringify(input.sliceId)} conflict authorization is not closed: ${error.message}`,
        input.eventKind,
      );
    }
    throw error;
  }
  if (input.gitBasis.head !== basis.conflict_head) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${input.eventKind} slice ${JSON.stringify(input.sliceId)} conflict-authorized successor must execute at the recorded conflict HEAD ${JSON.stringify(basis.conflict_head)}, not ${JSON.stringify(input.gitBasis.head)} (no-write; §4.7 / E2E-113)`,
      input.eventKind,
    );
  }
  const alreadyIntegrated = input.current.some(
    (fact) =>
      fact.fact_kind === 'git' &&
      fact.git_subkind === 'integration' &&
      (String(fact.work_id ?? '') === basis.work_id ||
        fact.commit_sha === basis.candidate_sha ||
        fact.candidate_ref === basis.candidate_ref),
  );
  if (alreadyIntegrated) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${input.eventKind} slice ${JSON.stringify(input.sliceId)} conflict Finding ${JSON.stringify(finding.fact_id)} names candidate ${JSON.stringify(basis.candidate_sha)} / ${JSON.stringify(basis.candidate_ref)} that is already integrated — an integrated candidate never opens a successor (no-write; §4.7 / E2E-113)`,
      input.eventKind,
    );
  }
  let rebuilt;
  try {
    rebuilt = readGitWorktreeLaneRebuiltTreeState(input.gitRoot, {
      stage: input.stageId,
      slice: input.sliceId,
      conflict_head: basis.conflict_head,
      candidate_ref: basis.candidate_ref,
      candidate_sha: basis.candidate_sha,
      base_sha: basis.base_sha,
    });
  } catch (error) {
    if (error instanceof GitWorktreeError) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${input.eventKind} slice ${JSON.stringify(input.sliceId)} conflict Finding ${JSON.stringify(finding.fact_id)} has no provable rebuilt tree in the original lane at the fixed HEAD: ${error.message} — rebuild the lane through the existing public worktree rebuild entry before opening the successor (no-write; §4.7 / E2E-113)`,
        input.eventKind,
      );
    }
    throw error;
  }
  if (canonicalStringify([...rebuilt.changed_files]) !== canonicalStringify([...basis.changed_files])) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${input.eventKind} slice ${JSON.stringify(input.sliceId)} conflict Finding ${JSON.stringify(finding.fact_id)} records changed files ${JSON.stringify([...basis.changed_files])} that differ from the actually rebuilt tree's ${JSON.stringify([...rebuilt.changed_files])} — the conflict tuple is not this rebuild (no-write; §4.7 / E2E-113)`,
      input.eventKind,
    );
  }
  return true;
}

/**
 * The ONE mechanical Execute lane-start family handler.
 *
 * Two mechanically distinct requests reach this handler (tech-spec/contracts.md#/entities/derivable-action-token-contract
 * §2.1.7 / E2E-99):
 *
 *   A. a NEW lane binding — no durable Work attempt carries this token yet.
 *      The value MUST be the derivable form (`at-lane-v1-` + 64 lowercase hex)
 *      recomputed from the current accepted binding and the unique Work tip;
 *      anything else (including a legacy opaque value) is a typed no-write.
 *   B. a REPLAY of an ALREADY-STORED attempt — the token names a durable Work
 *      attempt through that Work's OWN saved binding. It is accepted and
 *      re-produced byte for byte (stored binding, stored predecessor, no new
 *      fact, no restored Task/CV authority), whatever the current lane HEAD or
 *      accepted generation now is: a legacy opaque value can only travel this
 *      path, as the already-authorized in-flight/history identity it is.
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
  // §2.1.7 closed lane-value form, checked BEFORE any state read: a malformed
  // derivable value never falls back to the legacy opaque path.
  if (isDerivedLaneActionToken(actionToken) && !isCanonicalLaneActionToken(actionToken)) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} lane action_token ${JSON.stringify(actionToken)} is a malformed derivable lane value (closed form: "at-lane-v1-" + 64 lowercase hex) — no-write (§2.1.7)`,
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

  // B first: does this token already name a durable lane attempt? The identity
  // is resolved from the STORED Work's own binding, never from the current HEAD
  // or the current accepted generation.
  const storedWork = resolveStoredLaneWork(eventKind, context.current, stageId, sliceId, actionToken);

  let acceptedBinding: MesPlanBinding;
  let acceptedPlanRef: string;
  let acceptedPlanDigest: string;
  let verificationResultRef: string;
  let gitBasisHead: string;
  let supersedesWorkRef: string | null;
  let lanePredecessor: string;
  /** The NEW binding's unique current Work-lineage tip (absent on the first attempt of a lineage). */
  let currentLineageTip: MesFactEnvelope | undefined;

  if (storedWork !== undefined) {
    // ── B. REPLAY of an already-stored lane identity ─────────────────────────
    const storedBinding = storedWork.plan_binding;
    if (storedBinding === undefined || storedBinding.binding_stage !== 'accepted') {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} the stored Work attempt ${JSON.stringify(storedWork.fact_id)} carries no accepted binding — its lane identity cannot be replayed, no-write (§2.1.7)`,
        eventKind,
      );
    }
    acceptedBinding = storedBinding;
    const storedPlanRef = storedBinding.accepted_plan_ref;
    const storedPlanDigest = storedBinding.plan_digest;
    const storedVerificationRef = storedBinding.verification_result_ref;
    if (
      !isNonEmptyString(storedPlanRef) ||
      !isNonEmptyString(storedVerificationRef) ||
      typeof storedPlanDigest !== 'string' ||
      !/^[0-9a-f]{64}$/.test(storedPlanDigest)
    ) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} the stored Work attempt ${JSON.stringify(storedWork.fact_id)} carries an incomplete accepted binding (accepted_plan_ref / plan_digest / verification_result_ref) — its lane identity cannot be replayed, no-write (§2.1.7)`,
        eventKind,
      );
    }
    const storedHead = storedWork.git_basis?.head;
    if (typeof storedHead !== 'string' || !/^[0-9a-f]{40}$/.test(storedHead)) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} the stored Work attempt ${JSON.stringify(storedWork.fact_id)} carries no canonical Git basis — its lane identity cannot be replayed, no-write (§2.1.7)`,
        eventKind,
      );
    }
    acceptedPlanRef = storedPlanRef;
    acceptedPlanDigest = storedPlanDigest;
    verificationResultRef = storedVerificationRef;
    // (S94-B repair / disposition mes:fact:finding_disposition:S94:731e55…)
    // A is resolved from THIS attempt's own accepted Plan generation, exactly as
    // the create branch resolves it — never from the stored execution basis B.
    // `resolvedPlanTextBasisHead` is `undefined` only when this request's read
    // set no longer carries the attempt's generation; the A/B decisions below
    // then fall back to the stored head they have always used.
    const resolvedPlanTextBasisHead = resolveStoredPlanTextBasisHead(context.current, storedBinding);
    gitBasisHead = resolvedPlanTextBasisHead ?? storedHead;
    // The request must be the SAVED one: a replay reproduces the stored
    // envelope, so the submitted Git basis and Authority refs are compared to
    // the stored attempt instead of being silently replaced by it.
    if (canonicalStringify({ ...gitBasis }) !== canonicalStringify({ ...(storedWork.git_basis as MesGitBasis) })) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} lane action_token ${JSON.stringify(actionToken)} replays the stored attempt ${JSON.stringify(storedWork.fact_id)} but the submitted Git basis differs from that attempt's stored basis — a replay reproduces the saved event, it never rewrites it (no-write; §2.1.7)`,
        eventKind,
      );
    }
    if (canonicalStringify([...event.binding.authority_refs]) !== canonicalStringify([...(storedWork.authority_refs ?? [])])) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} lane action_token ${JSON.stringify(actionToken)} replays the stored attempt ${JSON.stringify(storedWork.fact_id)} but the submitted authority_refs differ from that attempt's stored refs — a replay reproduces the saved event, it never rewrites it (no-write; §2.1.7)`,
        eventKind,
      );
    }
    // ── B.1 A replay may not APPEND a binding member the saved event lacked ──
    // (§2.1.7 / PO-S94-B-02 / E2E-99) `materialized: []` must never cover a
    // self-contradictory binding: a Brain reader would read it as "this replay
    // was accepted, identity consistent" while the submitted binding is not the
    // saved one.
    //
    // `execution_mode` is the closed literal 'NORMAL' (parse refuses any other),
    // `git_basis` / `authority_refs` are compared to the stored fact above, and
    // `plan_binding` is taken from the stored Work. `authorized_execution_basis`
    // is the ONE binding member with NO stored record (a Work fact records
    // head / branch / worktree / authority_refs / plan_binding /
    // supersedes_work_ref only), so it cannot be byte-compared. It is therefore
    // held to the SAME two binding checks a new binding must pass — the head
    // must be the mechanical lane basis head (below) and every citation is
    // resolved + satisfied by the ONE dependency-satisfaction owner (the
    // `assertLaneBasisDependencies` gate below) — instead of being ignored.
    // A claim that fails either check is a typed no-write; a claim that passes
    // both is the saved event's own authorization, so the replay stays a zero
    // write.
    if (authorizedBasis !== undefined && authorizedBasis.head !== gitBasis.head) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} lane action_token ${JSON.stringify(actionToken)} replays the stored attempt ${JSON.stringify(storedWork.fact_id)} but appends an authorized_execution_basis whose head ${JSON.stringify(authorizedBasis.head)} is not the mechanical lane basis head ${JSON.stringify(gitBasis.head)} — a replay reproduces the SAVED binding and may never attach an authorization of its own (no-write; §2.1.7 / §5.3)`,
        eventKind,
      );
    }
    // ── B.2 WHETHER the saved event carried that authorization is derivable ──
    // (S94-B repair / disposition mes:fact:finding_disposition:S94:b718fae6…)
    // The Work fact records no `authorized_execution_basis`, but its own bytes
    // settle the question, because the creation path is normative: a NEW binding
    // at an execution basis B different from the accepted Plan text basis A
    // cannot exist without an explicit authorization (the A ≠ B gate above
    // refuses it), and a NEW binding at B == A is REFUSED the member as a
    // no-op. So `work.git_basis.head` versus A is the distinguishing fact — it
    // is read here from this attempt's OWN accepted-Plan generation (the same
    // bounded resolution the create branch uses, see
    // `resolveStoredPlanTextBasisHead`). Replaying the
    // saved event therefore means reproducing the SAVED form: B ≠ A ⇒ the
    // authorization member must be present, B == A ⇒ it must be absent. Both
    // mismatches are typed no-writes, so neither an appended nor an omitted
    // authorization can ride on `materialized: []`.
    //
    // A generation absent from this request's read set (Evidence not bound,
    // post-cleanup corpus) leaves A unknown: then only the head + citation
    // validation above/below applies, and a legitimate replay is never refused
    // for a fact this read cannot see.
    const planTextBasisHead = resolvedPlanTextBasisHead;
    if (typeof planTextBasisHead === 'string' && /^[0-9a-f]{40}$/.test(planTextBasisHead)) {
      {
        const savedAttemptWasAuthorized = storedHead !== planTextBasisHead;
        if (savedAttemptWasAuthorized && authorizedBasis === undefined) {
          materializeFail(
            'binding-mismatch',
            `semantic event ${eventKind} lane action_token ${JSON.stringify(actionToken)} replays the stored attempt ${JSON.stringify(storedWork.fact_id)} whose execution basis ${JSON.stringify(storedHead)} is not the accepted Plan text basis A ${JSON.stringify(planTextBasisHead)} — that attempt could only exist under an explicit authorized_execution_basis, so a replay must reproduce that saved member instead of omitting it (no-write; §2.1.7 / §5.3)`,
            eventKind,
          );
        }
        if (!savedAttemptWasAuthorized && authorizedBasis !== undefined) {
          materializeFail(
            'binding-mismatch',
            `semantic event ${eventKind} lane action_token ${JSON.stringify(actionToken)} replays the stored attempt ${JSON.stringify(storedWork.fact_id)} whose execution basis equals the accepted Plan text basis A ${JSON.stringify(planTextBasisHead)} — that saved attempt needed no authorized_execution_basis, so a replay never appends one (no-write; §2.1.7 / §5.3)`,
            eventKind,
          );
        }
      }
    }
    supersedesWorkRef = storedWork.supersedes_work_ref ?? null;
    lanePredecessor = storedWork.supersedes_work_ref ?? '';
    // A DERIVABLE stored value must recompute from ITS OWN saved binding and
    // saved predecessor (a tampered value cannot replay a stored identity). A
    // legacy opaque stored value is accepted as that already-authorized
    // attempt's identity — there is nothing to recompute it from.
    if (isDerivedLaneActionToken(actionToken)) {
      const expectedStoredToken = deriveLaneActionToken({
        delivery_cycle_id: acceptedBinding.delivery_cycle_id as string,
        stage_id: stageId,
        slice_id: sliceId,
        verification_result_ref: verificationResultRef,
        predecessor: lanePredecessor,
      });
      if (actionToken !== expectedStoredToken) {
        materializeFail(
          'binding-mismatch',
          `semantic event ${eventKind} lane action_token ${JSON.stringify(actionToken)} does not recompute from the stored attempt's own binding (expected ${JSON.stringify(expectedStoredToken)}) — a derivable value that does not recompute can neither open a new binding nor replay a stored one (no-write; §2.1.7)`,
          eventKind,
        );
      }
    }
  } else {
    // ── A. NEW lane binding: the value MUST be derivable ─────────────────────
    const cycle = context.replayCycle ?? resolveCurrentOpenCycle(
      eventKind,
      context.current,
      // (S43-B-T02 gen8 / PO-S43-B-03) The request Stage this handler already
      // validated from its own payload: the no-open-cycle diagnosis may only use
      // facts of THIS Stage. Selection / generation / closedness are unchanged.
      { requestStageId: stageId, ...openCycleDurabilityOfContext(context) },
      LANE_TEXTS,
    );
    const generation = resolveCurrentAcceptedGeneration(eventKind, context.current, stageId, cycle, LANE_TEXTS);
    acceptedBinding = generation.plan_binding as MesPlanBinding;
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
    const gitBasisHeadValue = generation.git_basis?.head;
    if (typeof gitBasisHeadValue !== 'string' || !/^[0-9a-f]{40}$/.test(gitBasisHeadValue)) {
      materializeFail('binding-mismatch', `semantic event ${eventKind} accepted generation ${JSON.stringify(generation.fact_id)} has no canonical Git basis — no-write`, eventKind);
    }
    acceptedPlanRef = accepted_plan_ref;
    acceptedPlanDigest = plan_digest;
    verificationResultRef = verification_result_ref;
    gitBasisHead = gitBasisHeadValue;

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
  } else if (authorizedBasis !== undefined) {
    // (S94-B repair / disposition mes:fact:finding_disposition:S94:b718fae6…)
    // B == A: the accepted generation already authorizes exactly this head, so an
    // explicit authorization here carries no information and must not be
    // recordable. Refusing the no-op form AT CREATION is what lets the persisted
    // facts alone decide whether a SAVED attempt carried the member — stored
    // `work.git_basis.head != A` proves it did, `== A` proves it did not — with
    // zero new durable fields and no inference from A == B.
    if (authorizedBasis.head !== gitBasis.head) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} authorized_execution_basis.head ${JSON.stringify(authorizedBasis.head)} does not equal the mechanical lane basis head ${JSON.stringify(gitBasis.head)} — no-write (§5.3)`,
        eventKind,
      );
    }
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} submitted an authorized_execution_basis whose head ${JSON.stringify(authorizedBasis.head)} duplicates the accepted Plan text basis A ${JSON.stringify(gitBasisHead)} — an explicit execution-basis authorization is legal only when the execution basis B differs from A; at B == A the accepted generation already authorizes exactly this head, so the member carries no information and is not recordable (no-write; §5.3 / §2.1.7)`,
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

  // Slice classification (.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read / §4.3 / §5.1): a pure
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

    // The unique lineage tip of THIS (stage, slice, cycle, generation) lane is
    // the predecessor a fresh attempt chains onto (none ⇒ the first attempt).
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
    const cohortTips = tips.tips.filter((fact) => workLineageKeyOf(fact) === lineageKey);
    if (cohortTips.length > 1) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} finds ${cohortTips.length} current Work tips for the same (stage, slice, cycle, generation) lineage — no-write`,
        eventKind,
      );
    }
    supersedesWorkRef = cohortTips.length === 1 ? cohortTips[0].fact_id : null;
    currentLineageTip = cohortTips.length === 1 ? cohortTips[0] : undefined;
    lanePredecessor = supersedesWorkRef ?? '';
    // (tech-spec/contracts.md#/entities/derivable-action-token-contract §2.1.7 /
    // E2E-99) A NEW binding is authorized ONLY by the value derivable from this
    // same accepted binding + this same predecessor: a stale / foreign /
    // tampered / legacy opaque value writes nothing, and the refusal names the
    // expected derivable value so the caller can recompute it.
    const expectedToken = deriveLaneActionToken({
      delivery_cycle_id: cycle,
      stage_id: stageId,
      slice_id: sliceId,
      verification_result_ref: verificationResultRef,
      predecessor: lanePredecessor,
    });
    if (!isCanonicalLaneActionToken(actionToken) || actionToken !== expectedToken) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} a NEW lane binding requires the derivable lane action_token ("at-lane-v1-" + 64 lowercase hex) recomputed from the accepted binding and the unique Work tip: submitted ${JSON.stringify(actionToken)}, expected ${JSON.stringify(expectedToken)} (accepted generation verification_result_ref ${JSON.stringify(verificationResultRef)}, predecessor ${JSON.stringify(lanePredecessor)}) — no stored Work attempt matches this token, and the legacy opaque form is accepted only as the replay of an ALREADY-STORED attempt (no-write; §2.1.7)`,
        eventKind,
      );
    }
    // (S95-H-T01 / PO-S95-C-05, PO-S95-C-06; contracts §4.7「冲突授权」/
    // 「新代次身份与顺序」) ONE real accepted conflict authorizes exactly ONE
    // Work successor. When the current tip IS that successor and a NEW real
    // `INTEGRATION.CONFLICT` of THIS attempt has not been accepted, a further
    // successor is a typed no-write: a re-derived token on the fresh tip is not
    // a new authorization. A second real conflict closes the successor itself
    // (`conflictClosedWorkIds`), which is what re-opens exactly one more
    // generation. The closure is read from the SAME durable invalid-history
    // owner; no new field, state or resolver is added.
    const conflictClosed = conflictClosedWorkIds(context.current);
    const currentTip = cohortTips.length === 1 ? cohortTips[0] : undefined;
    if (currentTip !== undefined && !conflictClosed.has(String(currentTip.work_id))) {
      const priorRef = currentTip.supersedes_work_ref;
      const prior =
        typeof priorRef === 'string' && priorRef.length > 0
          ? context.current.find((fact) => fact.fact_id === priorRef)
          : undefined;
      if (prior !== undefined && prior.fact_kind === 'work' && conflictClosed.has(String(prior.work_id))) {
        materializeFail(
          'binding-mismatch',
          `semantic event ${eventKind} the current Work tip ${JSON.stringify(
            currentTip.fact_id,
          )} is the ONE successor the accepted conflict Finding of ${JSON.stringify(
            prior.fact_id,
          )} already authorized — another Work successor requires a NEW real accepted INTEGRATION.CONFLICT of THIS attempt (the fresh tip ${JSON.stringify(
            currentTip.fact_id,
          )} is not conflict-closed), and a re-derived lane action_token is not a second authorization; no-write (§4.7「冲突授权」/「新代次身份与顺序」)`,
          eventKind,
        );
      }
    }
  }

  // ── Common derivation from the resolved attempt binding ───────────────────
  const bindingCycle = acceptedBinding.delivery_cycle_id;
  if (!isNonEmptyString(bindingCycle)) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} the resolved accepted binding carries no delivery_cycle_id — the lane identity is not derivable, no-write`,
      eventKind,
    );
  }
  // Deterministic, replay-stable Work lineage identity. The replay identity is
  // (stage, slice, cycle, accepted generation, lane action token): a restart is
  // a NEW lane binding with a fresh actionToken, so it derives a fresh Work
  // attempt rather than rewriting the prior lineage tip's facts.
  const workTag = sourceIdentityDigest([stageId, sliceId, bindingCycle, verificationResultRef, actionToken]);
  const workId = `mes:work:${stageId}:${sliceId}:${workTag}`;
  const workFactId = `mes:fact:work:${stageId}:${sliceId}:${workTag}`;

  // Bounded accepted-Plan execution-graph reader: same-process WeakSet brand.
  const graph = readAcceptedPlanExecutionGraph({
    gitRoot,
    acceptedPlanRef,
    expectedPlanDigest: acceptedPlanDigest,
    gitBasisHead,
  });

  // Slice classification (.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read / §4.3 / §5.1): a pure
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

  // A NEW binding proves its required dependency set against the CURRENT
  // consumer basis. A plain replay re-produces an already-authorized attempt and
  // re-proves nothing (the frozen physical basis is gone after cleanup, §2.1.7),
  // but a replay that ATTACHES an explicit authorized_execution_basis is making a
  // positive citation claim, so it is held to exactly the same owner (§5.3).
  let projectedReplanImpact: ClassifySliceProofImpactInput | undefined;
  let narrowCarriedSlices: readonly string[] = [];
  if (storedWork === undefined || authorizedBasis !== undefined) {
    let fingerprints;
    try {
      fingerprints = readAcceptedPlanSliceObligationFingerprints({
        gitRoot,
        acceptedPlanRef,
        expectedPlanDigest: acceptedPlanDigest,
        gitBasisHead,
      });
    } catch (error) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} cannot read the accepted Plan Slice prerequisites for ${JSON.stringify(sliceId)}: ${error instanceof Error ? error.message : String(error)} — no-write`,
        eventKind,
      );
    }
    const shared = deriveSharedSlicePrerequisiteInputs({
      gitRoot,
      facts: context.current,
      stageId,
      cycleId: acceptedBinding.delivery_cycle_id as string,
      acceptedPlanRef,
      acceptedPlanDigest,
      fingerprints,
      consumerBasis: { head: gitBasis.head, worktree: gitBasis.worktree },
    });
    projectedReplanImpact = shared.projectedReplanImpact;
    narrowCarriedSlices = shared.narrowCarriedSlices;
    assertLaneBasisDependencies({
      eventKind,
      current: context.current,
      graph,
      plan: shared.plan,
      obligations: shared.obligations,
      implementationTaskIds,
      sliceId,
      acceptedPlanRef,
      planDigest: acceptedPlanDigest,
      gitBasis,
      gitRoot,
      authorizedBasis,
      isReplay: storedWork !== undefined,
      cycle: acceptedBinding.delivery_cycle_id as string,
      projectedReplanImpact,
      narrowCarriedSlices,
    });
  }
  // (S102-A-T02 / `tech-spec/contracts.md#/entities/completed-slice-reopen-guard`,
  // ADR-095, E2E-113) A fresh lane binding for a Slice whose non-empty
  // IMPLEMENTATION_MISSING Task set is, item by item, COMPLETED_CURRENT or
  // COMPLETED_CARRIED is an ordinary restart / generation-change reopening of an
  // already completed Slice. It is refused with the EXISTING typed family BEFORE
  // the first Work / Task PLANNED fact is minted; a material change belongs to a
  // NEW Slice. A stored request's exact replay stays on its own idempotent path
  // above (never reaches this guard), and any incomplete / invalidated /
  // unavailable Task leaves the existing transaction unchanged.
  if (storedWork === undefined) {
    const completedReasons = completedImplementationTaskReasons({
      eventKind,
      current: context.current,
      graph,
      sliceId,
      implementationTaskIds,
      acceptedPlanRef,
      planDigest: acceptedPlanDigest,
      gitBasis,
      gitRoot,
      workId,
      projectedReplanImpact,
      narrowCarriedSlices,
    });
    if (
      completedReasons !== undefined &&
      !conflictAuthorizesCompletedSliceReopen({
        eventKind,
        current: context.current,
        stageId,
        sliceId,
        currentTip: currentLineageTip,
        acceptedPlanRef,
        acceptedPlanDigest,
        gitBasis,
        gitRoot,
      })
    ) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} slice ${JSON.stringify(sliceId)} cannot open a new implementation attempt: every current accepted-generation implementation Task is already complete (${completedReasons
          .map((entry) => `${entry.taskId}=${entry.reason}`)
          .join(', ')}) — an ordinary restart / generation change never reopens a completed Slice; a material change to its completed or integrated content requires a NEW Slice (no-write; FR-013 / ADR-095 / E2E-113)`,
        eventKind,
      );
    }
  }

  // Deterministic, replay-stable Work lineage identity. The replay identity is
  // (stage, slice, cycle, accepted generation, lane action token): a restart is
  // a NEW lane binding with a fresh actionToken, so it derives a fresh Work
  // attempt rather than rewriting the prior lineage tip's facts.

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
    'deriveLaneActionToken',
    'conflictClosedWorkIds',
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
    'ONE real accepted conflict authorizes exactly ONE Work successor: a fresh attempt whose predecessor tip is itself the successor of an accepted conflict-closed Work is a typed no-write unless that tip is ALSO closed by a NEW accepted INTEGRATION.CONFLICT — the same replay identity stays byte-identical, and a re-derived token on the fresh tip is never a second authorization',
    'lane action_token closed forms: (A) a NEW binding (no stored Work attempt names this token) MUST be "at-lane-v1-" + sha256(canonicalStringify([delivery_cycle_id, stage_id, slice_id, verification_result_ref, predecessor])) recomputed from the SAME current accepted generation and the SAME predecessor edge (unique lineage tip, the empty string for a first attempt); a stale / foreign / tampered / legacy OPAQUE value is a typed no-write whose message names the expected derivable value, and a malformed derivable value (at-lane-v1- without 64 lowercase hex) is an invalid-field no-write before any state read; (B) a REPLAY of an ALREADY-STORED attempt is resolved from that Work own saved binding + saved predecessor (never the current HEAD / generation), must re-submit the stored Git basis and authority_refs, and reproduces the stored facts byte for byte with no new write — the ONLY path a legacy opaque value can travel, as the already-authorized in-flight/history identity; no new caller field / durable output / persisted field / session-transport-clock input',
    'mixed Slice: task_status = PLANNED + depends_on_task_ids EXACTLY the accepted-Plan dependency edge set, for IMPLEMENTATION_MISSING Tasks only; pure EXISTING_SEAM Slice opens no implementation lane',
    'accepted binding + plan_digest copied from the current accepted generation fact; the accepted Plan text basis A is used ONLY to read/verify the Plan blob',
    'execution basis B = the mechanical lane git_basis; it may differ from A only with an explicit Brain-confirmed authorized_execution_basis (head = B, dependency_output_refs — the SAME member is judged by the SAME rule on a NEW binding and on a REPLAY: it must EQUAL the derived required basis dependency set of this lane in canonical order, and an extra / missing / reordered citation is a typed invalid-field no-write naming the derived set; every citation is also verified by the ONE dependency-satisfaction owner) — latest HEAD is never implicitly substituted; when B = A the accepted generation authorizes the head; the recorded mechanical lane basis (the normal A == B path OR an explicit B ≠ A authorization) must be the ACTUAL checked-out HEAD of a REAL canonical lane worktree (`isLaneBasisActuallyCheckedOut`); every citation is resolved to a canonical accepted-Plan Task and checked by the ONE dependency-satisfaction owner (successor-barrier `isDependencySatisfiedInConsumerBasis`) — and the REAL required basis dependency set of this lane (the accepted-Plan cross-Slice edges PLUS the same-Slice EXISTING_SEAM edges of its IMPLEMENTATION_MISSING Tasks) is closed through that same owner BEFORE any Work fact is minted, for BOTH the normal A == B path and an explicit A ≠ B authorization (A == B needs no extra authorization object but never proves the required dependencies are available): an empty required set is legal, only same-Slice IMPLEMENTATION_MISSING future outputs are task.start territory, and caller citations never substitute for it; the owner re-reads the consumer basis (same-lane actual worktree output verified against the Runtime-observed content anchor / recorded deletion, or a provenance-tied contained published output whose recorded content anchors match at the output commit and the consumer basis, or an anchored EXISTING_SEAM seam) — never a citation-only / caller-boolean rule',
  ],
};