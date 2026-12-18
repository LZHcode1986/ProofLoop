/**
 * @proofloop/runtime — the ONE read-only Stage readiness query
 * (S93-A-T01 / PO-S93-A-01, PO-S93-A-02; `delivery/stages/S93/plan.md`
 * seam `#seam-s93-readiness`).
 *
 * Authority:
 *   - `tech-spec/contracts.md` §4.4「Stage readiness 判定与输入组装收进 Runtime」；
 *   - `tech-spec/acceptance.md#/entities/E2E-03`（Stage readiness 判定与输入组装
 *     收进 Runtime：Brain 只发起一次只读查询、消费 typed 结论）；
 *   - readiness 语义唯一 owner：`execute/lane.ts#describeExecutionReadyForReview`
 *     （同一判定函数，本模块不复制判定）。
 *
 * What this module IS
 * -------------------
 * The input ASSEMBLY half of the Stage readiness judgement, and nothing else. It
 * takes the already-observed current relation (`stage_id` + `cycle_id` from the
 * existing currentness projection, the merged durable + Evidence fact closure of
 * that observation, and the canonical project root) and derives — from the
 * owners that already own each piece — exactly the inputs the existing judgement
 * consumes:
 *
 *   - the current ACCEPTED GENERATION of that (stage, cycle)
 *     (`mes/binding.ts#resolveCurrentAcceptedGeneration`, the same owner the
 *     Task-start / JIT paths use) → `accepted_plan_ref` / `plan_digest` /
 *     `git_basis.head`;
 *   - the EXACT accepted Plan Git blob at that basis, digest-verified and parsed
 *     by the ONE bounded reader (`mes/accepted-plan-reader.ts`), which is also
 *     the only producer of the branded accepted graph the judgement accepts;
 *   - the COMPLETE planned Slice set — every Slice the accepted Plan itself
 *     classifies (never only the Slices that already appeared in facts);
 *   - the ACTUAL integration HEAD of the canonical project root
 *     (`git-source.ts#readGitHead`) together with the canonical worktree
 *     identity `.` — the real checked-out basis the seam re-proof reads.
 *
 * Consequently the caller passes NO Slice set, NO Plan graph, NO basis, NO
 * impact input and NO facts: those are derived here from the current relation,
 * so a convenient subset or a hand-assembled input can never reach the
 * judgement through this entry.
 *
 * What this module is NOT
 * -----------------------
 * It is not a second readiness classifier, not a Gate, not a route: it returns
 * `ready` / `not-ready` plus the per-Slice answer of the SAME judgement, or the
 * judgement's own typed failure. It never returns a next action, never selects a
 * Task / Slice / route, and it writes nothing — no MES byte, no Git object, no
 * file.
 *
 * `replanImpact` is NOT supplied by the caller (and never can be): the §2.0
 * full projection is derived INSIDE the judgement by the public derivation
 * entry (`execute/slice-proof-projection.ts`) from the durable facts + the two
 * exact digest-verified Plan blobs (S97 H-1..H-7). No caller-assembled impact
 * input can ever reach the judgement through this entry.
 *
 * A HISTORICAL (older-generation) integration cohort is resolved by the
 * judgement's OWN narrow carry leg instead
 * (`tech-spec/contracts.md#/entities/narrow-carry-leg`): the lane derives the
 * per-Slice obligation-fingerprint comparison itself from the trusted persisted
 * fact closure plus the two EXACT digest-verified Plan blobs — each read at its
 * own generation's `plan_acceptance` Git basis, never from the worktree file —
 * so the caller supplies no generation, blob, fingerprint, Plan graph or impact
 * input. When that leg is inapplicable (unresolvable chain, binding outside the
 * chain, unreadable / mismatched blob, any closed-set field difference) the
 * §2.0 FULL projection is derived by the public derivation entry
 * (`execute/slice-proof-projection.ts`, S97 H-1..H-7) from the SAME durable
 * facts + the two EXACT digest-verified blobs — caller zero input, never
 * hand-assembled — and classified by the ONE impact owner. Only when that entry
 * cannot prove an input either does the EXISTING typed `PLAN_GAP` stay, naming
 * the Slice and the unprovable input; nothing is guessed or silently degraded.
 */
import { resolveCurrentAcceptedGeneration } from '../mes/binding';
import { isOwnerDerivedPlanningRelationView } from '../evidence/evidence-binding';
import {
  readAcceptedPlanExecutionGraph,
  readAcceptedPlanSliceObligationFingerprints,
  type AcceptedPlanObligationFingerprints,
} from '../mes/accepted-plan-reader';
import { MesMaterializationError } from '../mes/materialization-error';
import type { MesFactEnvelope } from '../mes/types';
import { readGitHead } from '../git-source';
import {
  describeExecutionReadyForReview,
  deriveNarrowCarryObservations,
  deriveNarrowCarrySliceConclusions,
  LaneProgressionError,
  type ExecutionReadinessSliceView,
  type NarrowCarrySliceObservation,
} from './lane';
import type { AcceptedPlanTaskGraph } from './plan-task-graph';
import {
  buildSlicePrerequisitePlanProjection,
  isLaneBasisWorktreeReality,
  planTaskObligationsOf,
  resolveDependencyEvidenceInConsumerBasis,
  resolveSlicePrerequisitesInConsumerBasis,
  SuccessorBarrierError,
  type PlanTaskObligationInput,
  type SlicePrerequisiteEvaluation,
  type SlicePrerequisitePlanProjection,
} from './successor-barrier';
import {
  deriveSliceProofImpact,
  SliceProofProjectionError,
} from './slice-proof-projection';
import { EffectiveOutcomeError } from './effective-outcome';
import type { ClassifySliceProofImpactInput } from './slice-proof-binding';
import type { MesSliceExecuteState } from '../mes/status';
import type {
  RunnableSlicePlan,
  RunnableSlicePlanEntry,
  RunnableTaskFrontierEntry,
} from '../mes/work-item-query';
/** The query's own event-kind tag (it never changes a decision; owners word their refusals with it). */
const STAGE_READINESS_EVENT_KIND = 'stage.readiness';

/** Closed input of the read-only Stage readiness query. */
export interface StageReadinessQuery {
  /** Canonical project root: the READ basis of the accepted Plan blob and the integration HEAD. */
  readonly gitRoot: string;
  /**
   * The merged durable + Evidence fact closure of the CURRENT relation (the
   * existing read-only closure owner produces it; this module never re-reads).
   */
  readonly facts: readonly MesFactEnvelope[];
  /** The Stage the existing currentness projection observed as in flight. */
  readonly stageId: string;
  /** The unique current delivery cycle of the same observation. */
  readonly cycleId: string;
}

/**
 * (S107-B-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
 * 「Task frontier 的读面依据」) The closed input of the work-item read face's
 * runnable-Slice + Task-frontier assembly: the SAME readiness query plus the
 * lane rows of the SAME generation-filtered observation the query projects.
 *
 * The lane rows are NOT a second currentness judgement: they are the existing
 * status projection's own `slice_id` / `state` / `current_work_ref` cells, and
 * `current_work_ref` exists only when that projection already proved exactly
 * ONE current-generation authorizing Work. They name WHICH Work's `git_basis`
 * is the consumer basis; the availability decision itself stays with the ONE
 * existing effective-outcome / produced-output owner.
 */
export interface RunnableSliceObservationQuery extends StageReadinessQuery {
  /**
   * (S107-B-T01) The observation's own lane rows. Absent means the read side
   * handed over no observation, so no Task-frontier conclusion is derived — a
   * Task frontier whose consumer-side availability is unproven is then refused
   * by the query instead of being guessed here.
   */
  readonly lanes?: readonly Pick<MesSliceExecuteState, 'slice_id' | 'state' | 'current_work_ref'>[];
}

/** The identity/basis every answer carries (independently checkable). */
export interface StageReadinessBasis {
  readonly stage_id: string;
  readonly cycle_id: string;
  readonly accepted_plan_ref: string;
  readonly accepted_plan_digest: string;
  /** The accepted Plan's own Git basis (the blob is read AT this commit). */
  readonly plan_git_basis_head: string;
  /** The ACTUAL checked-out HEAD of the canonical project root. */
  readonly integrated_head: string;
}

/**
 * The answer: `ready` / `not-ready` over the COMPLETE planned Slice set, with
 * the existing judgement's per-Slice outcome. A `not-ready` answer is a
 * successful observation (like any other read-only projection); an input the
 * judgement or this assembly cannot prove stays the existing typed failure.
 */
export interface StageReadinessAnswer extends StageReadinessBasis {
  readonly state: 'ready' | 'not-ready';
  readonly slices: readonly ExecutionReadinessSliceView[];
}

/** The shared derived inputs every Execute consumer (readiness / work-item / lane.start / task.start / JIT) consumes. */
export interface SharedSlicePrerequisiteInputs {
  readonly plan: SlicePrerequisitePlanProjection;
  readonly obligations: Record<string, PlanTaskObligationInput>;
  readonly projectedReplanImpact: ClassifySliceProofImpactInput | undefined;
  readonly narrowCarriedSlices: readonly string[];
}

/**
 * (S133-B-T01) The ONE projected-replan-impact derivation entry shared by the
 * Execute transaction and readiness assembly. An unprovable derivation is never
 * fabricated; callers keep the existing fail-closed gap.
 */
export function deriveProjectedReplanImpactFor(args: {
  readonly gitRoot: string;
  readonly facts: readonly MesFactEnvelope[];
  readonly stageId: string;
  readonly cycle: string;
}): ClassifySliceProofImpactInput | undefined {
  try {
    return deriveSliceProofImpact({
      gitRoot: args.gitRoot,
      facts: args.facts,
      stageId: args.stageId,
      cycleId: args.cycle,
    }).impact;
  } catch (error) {
    if (error instanceof SliceProofProjectionError || error instanceof EffectiveOutcomeError) return undefined;
    throw error;
  }
}

/** (S133-B-T01) The ONE narrow-carry conclusion derivation at an ACTUAL consumer basis. */
export function deriveNarrowCarriedSlicesFor(args: {
  readonly gitRoot: string;
  readonly facts: readonly MesFactEnvelope[];
  readonly stageId: string;
  readonly acceptedPlanRef: string;
  readonly acceptedPlanDigest: string;
  readonly consumerBasis: { readonly head: string; readonly worktree: string };
}): readonly string[] {
  return [
    ...deriveNarrowCarrySliceConclusions({
      facts: args.facts,
      stageId: args.stageId,
      gitRoot: args.gitRoot,
      acceptedPlanRef: args.acceptedPlanRef,
      acceptedPlanDigest: args.acceptedPlanDigest,
      consumerBasis: args.consumerBasis,
    }),
  ];
}

/** (S133-B-T01) Build the SAME prerequisite projection / obligations / impact / narrow-carry inputs for one consumer basis. */
export function deriveSharedSlicePrerequisiteInputs(input: {
  readonly gitRoot: string;
  readonly facts: readonly MesFactEnvelope[];
  readonly stageId: string;
  readonly cycleId: string;
  readonly acceptedPlanRef: string;
  readonly acceptedPlanDigest: string;
  readonly fingerprints: AcceptedPlanObligationFingerprints;
  readonly consumerBasis: { readonly head: string; readonly worktree: string };
  readonly projectedReplanImpact?: ClassifySliceProofImpactInput;
}): SharedSlicePrerequisiteInputs {
  const plan = buildSlicePrerequisitePlanProjection(input.fingerprints);
  return {
    plan,
    obligations: planTaskObligationsOf(plan),
    projectedReplanImpact:
      input.projectedReplanImpact ??
      deriveProjectedReplanImpactFor({
        gitRoot: input.gitRoot,
        facts: input.facts,
        stageId: input.stageId,
        cycle: input.cycleId,
      }),
    narrowCarriedSlices: deriveNarrowCarriedSlicesFor({
      gitRoot: input.gitRoot,
      facts: input.facts,
      stageId: input.stageId,
      acceptedPlanRef: input.acceptedPlanRef,
      acceptedPlanDigest: input.acceptedPlanDigest,
      consumerBasis: input.consumerBasis,
    }),
  };
}

/**
 * Derive the existing readiness judgement's inputs from the current relation and
 * run the SAME judgement once.
 *
 * @throws {LaneProgressionError} the judgement's own typed failures, plus the
 *   accepted-Plan read failures re-expressed in that closed family
 *   (`PLAN_GAP` stays `PLAN_GAP`; a Plan blob that does not match the accepted
 *   `plan_digest` / the accepted generation identity is a
 *   `RESULT_BINDING_MISMATCH`). Nothing is written on any path.
 */
export function readStageReadiness(query: StageReadinessQuery): StageReadinessAnswer {
  const { gitRoot, facts, stageId, cycleId } = query;

  // (1) The current accepted generation of THIS (stage, cycle) — the same owner
  //     the Task-start / JIT paths use, so a stale / ambiguous / absent accepted
  //     Plan identity fails exactly as it does there.
  const generation = resolveCurrentAcceptedGeneration(STAGE_READINESS_EVENT_KIND, facts, stageId, cycleId);
  const binding = generation.plan_binding;
  const acceptedPlanRef = binding?.binding_stage === 'accepted' ? binding.accepted_plan_ref : undefined;
  const planDigest = binding?.binding_stage === 'accepted' ? binding.plan_digest : undefined;
  const planGitBasisHead = generation.git_basis?.head;
  if (typeof acceptedPlanRef !== 'string' || acceptedPlanRef.length === 0) {
    throw new LaneProgressionError(
      'RESULT_BINDING_MISMATCH',
      `stage readiness accepted generation ${JSON.stringify(generation.fact_id)} carries no accepted Plan ref — no readiness answer`,
    );
  }
  if (typeof planDigest !== 'string' || !/^[0-9a-f]{64}$/.test(planDigest)) {
    throw new LaneProgressionError(
      'RESULT_BINDING_MISMATCH',
      `stage readiness accepted generation ${JSON.stringify(generation.fact_id)} carries no 64-hex plan_digest — the exact accepted Plan cannot be verified`,
    );
  }
  if (typeof planGitBasisHead !== 'string' || !/^[0-9a-f]{40}$/.test(planGitBasisHead)) {
    throw new LaneProgressionError(
      'RESULT_BINDING_MISMATCH',
      `stage readiness accepted generation ${JSON.stringify(generation.fact_id)} carries no canonical Git basis — the accepted Plan blob has no read basis`,
    );
  }

  // (2) The EXACT accepted Plan blob at its own basis, digest-verified and parsed
  //     by the ONE bounded reader; its graph is the planned-set authority and the
  //     only graph the judgement accepts (same-process reader provenance).
  let graph: AcceptedPlanTaskGraph;
  try {
    graph = readAcceptedPlanExecutionGraph({
      gitRoot,
      acceptedPlanRef,
      expectedPlanDigest: planDigest,
      gitBasisHead: planGitBasisHead,
    });
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      throw new LaneProgressionError(
        error.code === 'binding-mismatch' ? 'RESULT_BINDING_MISMATCH' : 'PLAN_GAP',
        `stage readiness cannot read the exact accepted Plan ${JSON.stringify(acceptedPlanRef)} at ${planGitBasisHead}: ${error.message}`,
      );
    }
    throw error;
  }
  let fingerprints: AcceptedPlanObligationFingerprints;
  try {
    fingerprints = readAcceptedPlanSliceObligationFingerprints({
      gitRoot,
      acceptedPlanRef,
      expectedPlanDigest: planDigest,
      gitBasisHead: planGitBasisHead,
    });
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      throw new LaneProgressionError(
        error.code === 'binding-mismatch' ? 'RESULT_BINDING_MISMATCH' : 'PLAN_GAP',
        `stage readiness cannot read the exact accepted Plan Slice fingerprints ${JSON.stringify(acceptedPlanRef)} at ${planGitBasisHead}: ${error.message}`,
      );
    }
    throw error;
  }

  // (3) The COMPLETE planned Slice set — every Slice the accepted Plan itself
  //     classifies for this Stage. A Slice that never appeared in a fact is still
  //     planned, so it can never be omitted by the observation.
  const plannedSlices = [...new Set(graph.task_ids.map((taskId) => taskId.slice(0, taskId.lastIndexOf('-'))))].sort();

  // (4) The ACTUAL integration basis: the real checked-out HEAD of the canonical
  //     project root (never a caller basis, never a historical / orphan commit).
  const integratedHead = readGitHead(gitRoot);
  const consumerBasis = { head: integratedHead, worktree: '.' };

  // (5) The EXISTING judgement, once. Its per-Slice answer is reported as-is.
  const view = describeExecutionReadyForReview({
    plannedSliceIds: plannedSlices,
    durableFacts: facts,
    taskGraph: graph,
    gitRoot,
    integratedBasis: consumerBasis,
  });

  // (5a) (S133-B-T01) New-plan Slice prerequisites are evaluated from the SAME
  //      shared construction (task ids / obligations / actual consumer basis /
  //      projected impact / narrow carry) the work-item and Execute entries use.
  //      A waiting or unprovable prerequisite can never report a consumer Slice
  //      ready; existing original reasons are preserved verbatim.
  const sharedInputs = deriveSharedSlicePrerequisiteInputs({
    gitRoot,
    facts,
    stageId,
    cycleId,
    acceptedPlanRef,
    acceptedPlanDigest: planDigest,
    fingerprints,
    consumerBasis,
  });
  const slices =
    sharedInputs.plan.has_legacy_task_edges
      ? view.slices
      : view.slices.map((sliceView) => {
          const evaluation = resolveSlicePrerequisitesInConsumerBasis({
            sliceId: sliceView.slice_id,
            plan: sharedInputs.plan,
            durableFacts: facts,
            acceptedPlanRef,
            planDigest,
            consumerBasis,
            obligations: sharedInputs.obligations,
            gitRoot,
            projectedReplanImpact: sharedInputs.projectedReplanImpact,
            narrowCarriedSlices: sharedInputs.narrowCarriedSlices,
          });
          if (evaluation.satisfied) return sliceView;
          if (!sliceView.ready && sliceView.reason === 'IMPACTED') return sliceView;
          const marker = evaluation.unprovable.length > 0 ? 'prerequisite unprovable' : 'prerequisite waiting';
          const detail = `${marker}: ${evaluation.detail ?? ''}${sliceView.detail === undefined ? '' : ` | existing: ${sliceView.detail}`}`;
          return {
            slice_id: sliceView.slice_id,
            ready: false as const,
            reason: 'PENDING_INTEGRATION' as const,
            detail,
          };
        });

  return {
    state: slices.every((slice) => slice.ready) ? 'ready' : 'not-ready',
    stage_id: stageId,
    cycle_id: cycleId,
    accepted_plan_ref: acceptedPlanRef,
    accepted_plan_digest: planDigest,
    plan_git_basis_head: planGitBasisHead,
    integrated_head: integratedHead,
    slices,
  };
}

/**
 * (S98-B-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 7 条;
 * E2E-85 补充 ⑧) The READ-side narrow-carry observation of ONE current
 * (stage, cycle): the SAME accepted-generation reader, the SAME exact
 * digest-verified Plan blob reader and the SAME `resolveNarrowCarryLeg`
 * conclusion the Stage readiness judgement consumes. The status / work-item
 * read face transports THIS conclusion; it never re-derives a second carry
 * judgement and never supplies a generation / blob / fingerprint / impact.
 *
 * A Slice the leg cannot prove is simply absent (the caller keeps the existing
 * projection / typed path), never a guessed `carried`.
 */
export function readNarrowCarryObservations(query: StageReadinessQuery): readonly NarrowCarrySliceObservation[] {
  const { gitRoot, facts, stageId, cycleId } = query;
  const generation = resolveCurrentAcceptedGeneration(STAGE_READINESS_EVENT_KIND, facts, stageId, cycleId);
  const binding = generation.plan_binding;
  const acceptedPlanRef = binding?.binding_stage === 'accepted' ? binding.accepted_plan_ref : undefined;
  const planDigest = binding?.binding_stage === 'accepted' ? binding.plan_digest : undefined;
  const planGitBasisHead = generation.git_basis?.head;
  if (
    typeof acceptedPlanRef !== 'string' ||
    acceptedPlanRef.length === 0 ||
    typeof planDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(planDigest) ||
    typeof planGitBasisHead !== 'string' ||
    !/^[0-9a-f]{40}$/.test(planGitBasisHead)
  ) {
    throw new LaneProgressionError(
      'RESULT_BINDING_MISMATCH',
      `narrow-carry observation of ${JSON.stringify(generation.fact_id)} has no readable accepted Plan identity / Git basis`,
    );
  }
  let graph: AcceptedPlanTaskGraph;
  try {
    graph = readAcceptedPlanExecutionGraph({
      gitRoot,
      acceptedPlanRef,
      expectedPlanDigest: planDigest,
      gitBasisHead: planGitBasisHead,
    });
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      throw new LaneProgressionError(
        error.code === 'binding-mismatch' ? 'RESULT_BINDING_MISMATCH' : 'PLAN_GAP',
        `narrow-carry observation cannot read the exact accepted Plan ${JSON.stringify(acceptedPlanRef)} at ${planGitBasisHead}: ${error.message}`,
      );
    }
    throw error;
  }
  return deriveNarrowCarryObservations({ graph, facts, stageId, gitRoot });
}

/** ONE consumer execution basis the Task frontier is proven at (Work `git_basis`, or the legal cold-start root). */
interface TaskConsumerBasis {
  readonly head: string;
  readonly worktree: string;
}

/** ONE dependency edge's conclusion in ONE consumer basis (fail closed, never a licence). */
interface TaskDependencyConclusion {
  readonly proved: boolean;
  readonly unproven?: string;
}

/**
 * (S107-B-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
 * 「Task frontier 的读面依据」) Derive ONE Task-frontier conclusion per Task of
 * the accepted Plan: the accepted Plan's OWN Task-level dependency edges
 * (declaration order, from the SAME digest-verified per-Slice projection the
 * runnable set comes from) plus whether every edge is proven AVAILABLE in the
 * CONSUMER basis by the ONE existing effective-outcome / produced-output
 * availability owner (`execute/successor-barrier.ts`).
 *
 * The consumer basis is the relation the query itself names: the unique
 * current-generation authorizing Work of the Task's own lane (`git_basis` —
 * HEAD + canonical worktree), proven to be the REAL checked-out lane by the
 * existing Git-basis reality check. Only a lane that carries NO
 * current-generation Work at all falls back to the project root worktree `.`
 * and its ACTUAL HEAD — the legal cold-start basis (§1.6). A claimed basis the
 * real checkout does not descend from is NEVER accepted, and the root fallback
 * can never stand in for an EXECUTE lane.
 *
 * Nothing here parses the Plan text again, re-derives a currentness / carry /
 * impact rule, or writes a byte: the Plan edges come from the ONE bounded
 * reader, the narrow-carry conclusion from the ONE leg, and the availability
 * decision from the ONE owner. An unprovable edge is a NAMED conclusion, never
 * a guess.
 */
interface ConsumerBasisResolution {
  readonly ok: boolean;
  readonly basis?: TaskConsumerBasis;
  readonly unproven?: string;
}

interface ConsumerBasisContext {
  readonly gitRoot: string;
  readonly lanes: ReadonlyMap<string, Pick<MesSliceExecuteState, 'slice_id' | 'state' | 'current_work_ref'>>;
  readonly workFacts: ReadonlyMap<string, MesFactEnvelope>;
  readonly coldStartBasis: TaskConsumerBasis;
}

function makeConsumerBasisContext(query: RunnableSliceObservationQuery): ConsumerBasisContext {
  const lanes = new Map<string, Pick<MesSliceExecuteState, 'slice_id' | 'state' | 'current_work_ref'>>(
    (query.lanes ?? []).map((lane) => [lane.slice_id, lane]),
  );
  const workFacts = new Map<string, MesFactEnvelope>();
  for (const fact of query.facts) {
    if (fact.fact_kind === 'work') workFacts.set(fact.fact_id, fact);
  }
  return {
    gitRoot: query.gitRoot,
    lanes,
    workFacts,
    coldStartBasis: { head: readGitHead(query.gitRoot), worktree: '.' },
  };
}

function resolveConsumerBasisForSlice(context: ConsumerBasisContext, sliceId: string): ConsumerBasisResolution {
  const workRef = context.lanes.get(sliceId)?.current_work_ref;
  if (workRef === undefined) return { ok: true, basis: context.coldStartBasis };
  const recorded = context.workFacts.get(workRef)?.git_basis;
  if (recorded === undefined) {
    return {
      ok: false,
      unproven: `the unique current-generation Work ${JSON.stringify(workRef)} of Slice ${sliceId} carries no readable git_basis — the consumer basis is unproven`,
    };
  }
  const basis: TaskConsumerBasis = { head: recorded.head, worktree: recorded.worktree };
  if (!isLaneBasisWorktreeReality(context.gitRoot, basis)) {
    return {
      ok: false,
      basis,
      unproven: `the consumer basis ${recorded.head} @ ${JSON.stringify(recorded.worktree)} of the unique current-generation Work ${JSON.stringify(workRef)} of Slice ${sliceId} is not the REAL checked-out lane (canonical worktree / actual HEAD unproven)`,
    };
  }
  return { ok: true, basis };
}

function deriveTaskFrontierEntries(input: {
  readonly query: RunnableSliceObservationQuery;
  readonly fingerprints: AcceptedPlanObligationFingerprints;
  readonly planRef: string;
  readonly planDigest: string;
  readonly plan: SlicePrerequisitePlanProjection;
  readonly obligations: Readonly<Record<string, PlanTaskObligationInput>>;
  readonly projectedReplanImpact?: ClassifySliceProofImpactInput;
}): readonly RunnableTaskFrontierEntry[] {
  const { query, fingerprints, planRef, planDigest, plan, obligations, projectedReplanImpact } = input;
  const gitRoot = query.gitRoot;
  const facts = query.facts;
  const basisContext = makeConsumerBasisContext(query);
  const narrowCache = new Map<string, readonly string[]>();
  const narrowForBasis = (basis: TaskConsumerBasis): readonly string[] => {
    const key = `${basis.head}@${basis.worktree}`;
    const cached = narrowCache.get(key);
    if (cached !== undefined) return cached;
    const derived = deriveNarrowCarriedSlicesFor({
      gitRoot,
      facts,
      stageId: query.stageId,
      acceptedPlanRef: planRef,
      acceptedPlanDigest: planDigest,
      consumerBasis: basis,
    });
    narrowCache.set(key, derived);
    return derived;
  };
  const memo = new Map<string, TaskDependencyConclusion>();

  const proveDependency = (dependencyTaskId: string, basis: TaskConsumerBasis, sliceId: string): TaskDependencyConclusion => {
    const key = `${dependencyTaskId}@${basis.head}@${basis.worktree}@${sliceId}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    const narrowCarriedSlices = narrowForBasis(basis);
    let conclusion: TaskDependencyConclusion;
    try {
      const evidence = resolveDependencyEvidenceInConsumerBasis({
        dependencyTaskId,
        durableFacts: facts,
        acceptedPlanRef: planRef,
        planDigest,
        consumerBasis: basis,
        obligations,
        gitRoot,
        projectedReplanImpact,
        taskOrder: fingerprints.slices[sliceId]?.tasks.map((task) => task.task_id) ?? [],
        narrowCarriedSlices,
      }, { sliceId });
      conclusion = evidence.satisfied
        ? { proved: true }
        : {
            proved: false,
            unproven: `the accepted dependency ${JSON.stringify(dependencyTaskId)} is not proven usable in the consumer basis ${basis.head} @ ${JSON.stringify(basis.worktree)} (effective outcome / produced-output availability unproven)`,
          };
    } catch (error) {
      if (!(error instanceof SuccessorBarrierError)) throw error;
      conclusion = {
        proved: false,
        unproven: `the accepted dependency ${JSON.stringify(dependencyTaskId)} cannot be judged in the consumer basis ${basis.head} @ ${JSON.stringify(basis.worktree)}: ${error.message}`,
      };
    }
    memo.set(key, conclusion);
    return conclusion;
  };

  const entries: RunnableTaskFrontierEntry[] = [];
  for (const sliceId of Object.keys(fingerprints.slices)) {
    const basisResult = resolveConsumerBasisForSlice(basisContext, sliceId);
    let slicePrerequisiteUnproven: string | undefined;
    if (!basisResult.ok) {
      slicePrerequisiteUnproven = basisResult.unproven;
    } else if (basisResult.basis !== undefined && !plan.has_legacy_task_edges) {
      const evaluation = resolveSlicePrerequisitesInConsumerBasis({
        sliceId,
        plan,
        durableFacts: facts,
        acceptedPlanRef: planRef,
        planDigest,
        consumerBasis: basisResult.basis,
        obligations,
        gitRoot,
        projectedReplanImpact,
        narrowCarriedSlices: narrowForBasis(basisResult.basis),
      });
      if (!evaluation.satisfied) {
        slicePrerequisiteUnproven = evaluation.detail ?? `Slice ${sliceId} prerequisites are not satisfied in the consumer basis`;
      }
    }
    for (const task of fingerprints.slices[sliceId].tasks) {
      const dependsOn = task.dependencies === null ? [] : [...task.dependencies];
      let unproven: string | undefined = slicePrerequisiteUnproven ?? (basisResult.ok ? undefined : basisResult.unproven);
      if (unproven === undefined && basisResult.basis !== undefined) {
        for (const dependency of dependsOn) {
          const conclusion = proveDependency(dependency, basisResult.basis, sliceId);
          if (conclusion.proved) continue;
          unproven = conclusion.unproven;
          break;
        }
      }
      entries.push({
        task_id: task.task_id,
        depends_on_task_ids: dependsOn,
        ...(basisResult.basis === undefined ? {} : { consumer_basis: basisResult.basis }),
        dependencies_proved: unproven === undefined,
        ...(unproven === undefined ? {} : { unproven }),
      });
    }
  }
  return entries;
}

/**
 * (S100-J-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
 * 「并行可运行集合」; E2E-92 并行补充) The READ-side assembly of the work-item
 * query's runnable-Slice input of ONE current (stage, cycle): the SAME accepted
 * generation, the SAME exact digest-verified Plan blob, the SAME single bounded
 * reader and the SAME readiness judgement `readStageReadiness` runs.
 *
 * It adds exactly ONE thing to that chain — the accepted Plan's own Slice-level
 * `depends_on` declarations in declaration order, read through the reader's
 * EXISTING closed per-Slice projection (no second parser, no second graph, no
 * second readiness / impact classifier) — and closes the two inputs a runnable
 * set cannot be guessed from:
 *   - a planned Slice the readiness judgement did not classify,
 *   - a `depends_on` entry that is not a Slice of the same accepted Plan.
 * Both are the EXISTING typed `PLAN_GAP` naming the unprovable input; nothing is
 * guessed and nothing is written.
 *
 * @throws {LaneProgressionError} the readiness judgement's own typed failures
 *   (unchanged) plus the two closure failures above.
 */
export function readRunnableSliceObservations(query: RunnableSliceObservationQuery): RunnableSlicePlan {
  const answer = readStageReadiness(query);
  let fingerprints: AcceptedPlanObligationFingerprints;
  try {
    fingerprints = readAcceptedPlanSliceObligationFingerprints({
      gitRoot: query.gitRoot,
      acceptedPlanRef: answer.accepted_plan_ref,
      expectedPlanDigest: answer.accepted_plan_digest,
      gitBasisHead: answer.plan_git_basis_head,
    });
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      throw new LaneProgressionError(
        error.code === 'binding-mismatch' ? 'RESULT_BINDING_MISMATCH' : 'PLAN_GAP',
        `runnable-Slice observation cannot read the exact accepted Plan ${JSON.stringify(answer.accepted_plan_ref)} at ${answer.plan_git_basis_head}: ${error.message}`,
      );
    }
    throw error;
  }
  // (S133-B-T01) The SAME shared prerequisite construction (Plan projection,
  // obligations, projected replan impact) every Execute consumer reads. The
  // narrow-carry conclusion is derived per ACTUAL consumer basis below.
  const shared = deriveSharedSlicePrerequisiteInputs({
    gitRoot: query.gitRoot,
    facts: query.facts,
    stageId: query.stageId,
    cycleId: query.cycleId,
    acceptedPlanRef: answer.accepted_plan_ref,
    acceptedPlanDigest: answer.accepted_plan_digest,
    fingerprints,
    consumerBasis: { head: answer.integrated_head, worktree: '.' },
  });
  const basisContext = makeConsumerBasisContext(query);
  const narrowCache = new Map<string, readonly string[]>([
    [`${basisContext.coldStartBasis.head}@${basisContext.coldStartBasis.worktree}`, shared.narrowCarriedSlices],
  ]);
  const narrowForBasis = (basis: TaskConsumerBasis): readonly string[] => {
    const key = `${basis.head}@${basis.worktree}`;
    const cached = narrowCache.get(key);
    if (cached !== undefined) return cached;
    const derived = deriveNarrowCarriedSlicesFor({
      gitRoot: query.gitRoot,
      facts: query.facts,
      stageId: query.stageId,
      acceptedPlanRef: answer.accepted_plan_ref,
      acceptedPlanDigest: answer.accepted_plan_digest,
      consumerBasis: basis,
    });
    narrowCache.set(key, derived);
    return derived;
  };
  const readiness = new Map(answer.slices.map((slice) => [slice.slice_id, slice]));
  const declared = Object.keys(fingerprints.slices);
  const declaredSet = new Set(declared);
  // Both halves come from the SAME digest-verified blob, so a Slice the
  // readiness judgement concluded but the Plan does not declare is a
  // contradiction, not a member.
  for (const sliceId of readiness.keys()) {
    if (declaredSet.has(sliceId)) continue;
    throw new LaneProgressionError(
      'PLAN_GAP',
      `the readiness judgement concluded Slice ${JSON.stringify(sliceId)}, which the current accepted Plan ${JSON.stringify(answer.accepted_plan_ref)} does not declare — the runnable set cannot be proven`,
    );
  }
  const slices: RunnableSlicePlanEntry[] = declared.map((sliceId) => {
    const conclusion = readiness.get(sliceId);
    if (conclusion === undefined) {
      throw new LaneProgressionError(
        'PLAN_GAP',
        `planned Slice ${JSON.stringify(sliceId)} of the accepted Plan ${JSON.stringify(answer.accepted_plan_ref)} has no per-Slice readiness conclusion — the runnable set cannot be proven`,
      );
    }
    const obligationSatisfied = conclusion.ready;
    const dependsOn = fingerprints.slices[sliceId].depends_on;
    for (const dependency of dependsOn) {
      if (declaredSet.has(dependency)) continue;
      throw new LaneProgressionError(
        'PLAN_GAP',
        `planned Slice ${JSON.stringify(sliceId)} declares depends_on ${JSON.stringify(dependency)}, which is not a Slice of the current accepted Plan ${JSON.stringify(answer.accepted_plan_ref)} — the Slice dependency cannot be proven`,
      );
    }
    const sliceDependencySatisfied = dependsOn.every((dependency) => {
      if (readiness.get(dependency)?.ready === true) return true;
      const dependencyLane = basisContext.lanes.get(dependency);
      return dependencyLane !== undefined && (dependencyLane.state === 'CARRIED' || dependencyLane.state === 'CLEANED');
    });
    const hasCurrentWork = basisContext.lanes.get(sliceId)?.current_work_ref !== undefined;
    const basisResult = resolveConsumerBasisForSlice(basisContext, sliceId);
    let prerequisiteFields: { readonly prerequisite_satisfied?: false; readonly prerequisite_gap?: string; readonly prerequisite_verified?: boolean } = {};
    if (!shared.plan.has_legacy_task_edges || (sliceDependencySatisfied && !hasCurrentWork)) {
      if (basisResult.ok && basisResult.basis !== undefined) {
        const evaluation = resolveSlicePrerequisitesInConsumerBasis({
          sliceId,
          plan: shared.plan,
          durableFacts: query.facts,
          acceptedPlanRef: answer.accepted_plan_ref,
          planDigest: answer.accepted_plan_digest,
          consumerBasis: basisResult.basis,
          obligations: shared.obligations,
          gitRoot: query.gitRoot,
          projectedReplanImpact: shared.projectedReplanImpact,
          narrowCarriedSlices: narrowForBasis(basisResult.basis),
        });
        if (!evaluation.satisfied) {
          prerequisiteFields = {
            prerequisite_satisfied: false,
            prerequisite_gap: evaluation.detail ?? `Slice ${sliceId} prerequisites are not satisfied in the consumer basis`,
          };
        } else if (dependsOn.length > 0) {
          prerequisiteFields = { prerequisite_verified: true };
        }
      } else if (!shared.plan.has_legacy_task_edges) {
        prerequisiteFields = {
          prerequisite_satisfied: false,
          prerequisite_gap: `unprovable: ${basisResult.unproven ?? `Slice ${sliceId} consumer basis is unproven`}`,
        };
      }
    } else if (dependsOn.length > 0 && sliceDependencySatisfied) {
      prerequisiteFields = { prerequisite_verified: true };
    }
    return {
      slice_id: sliceId,
      depends_on: [...dependsOn],
      obligation_satisfied: obligationSatisfied,
      // (bounded repair — S100 runtime read face; contracts §1.6 并行可运行集合)
      // The accepted Plan's OWN per-Slice Task declaration order, taken from the
      // SAME digest-verified fingerprint the `depends_on` above comes from (no
      // second parser, no second Plan read). It lets the work-item read face
      // decide a Slice's several dependency-ready Tasks by the stable declared
      // order instead of a member-level gap that would blind the runnable set.
      task_ids: [...fingerprints.slices[sliceId].task_ids],
      // (S121-A-T02 / PO-S121-A-04) The SAME readiness conclusion carries the
      // decided-unavailable Tasks; the work-item frontier offers their redo through
      // the existing execute.task.start item (OUTPUT_UNAVAILABLE_REDO).
      ...(conclusion.redo_task_ids === undefined ? {} : { redo_task_ids: [...conclusion.redo_task_ids] }),
      ...prerequisiteFields,
    };
  });
  // (S107-B-T01 / `tech-spec/contracts.md#/entities/work-item-query-contract`
  // 「Task frontier 的读面依据」) The CONSUMER-side Task frontier conclusion of
  // THIS observation. It is derived only when the read side really handed the
  // observation over: without it nothing can be proven, and the query then
  // refuses a Task frontier instead of guessing one. The narrow-carry
  // conclusion is the SAME leg the status / readiness faces consume, so an
  // older-generation effective outcome is judged by the same relation — and the
  // ONE availability owner still has to prove its produced output usable here.
  let taskFrontiers: readonly RunnableTaskFrontierEntry[] | undefined;
  if (query.lanes !== undefined) {
    taskFrontiers = deriveTaskFrontierEntries({
      query,
      fingerprints,
      planRef: answer.accepted_plan_ref,
      planDigest: answer.accepted_plan_digest,
      plan: shared.plan,
      obligations: shared.obligations,
      projectedReplanImpact: shared.projectedReplanImpact,
    });
  }
  return {
    accepted_plan_ref: answer.accepted_plan_ref,
    accepted_plan_digest: answer.accepted_plan_digest,
    plan_git_basis_head: answer.plan_git_basis_head,
    slices,
    ...(taskFrontiers === undefined ? {} : { task_frontiers: taskFrontiers }),
  };
}

/**
 * (S112 runtime-repair) The facts an Execute milestone / Stage-readiness judgement
 * may see.
 *
 * The cycle closure merges durable MES facts with the Evidence carrier views the
 * same read rebuilt (`StatusClosureInput.derived`). The readiness / runnable
 * judgement is a function of the DURABLE relation (`contracts.md` §4.1), and a
 * rebuilt carrier is not durable: `evidence-binding.ts#finishViews` re-stamps
 * every view's `authority_refs` with the closure's own (empty) declaration, so
 * handing carriers over fails the MES fact schema on `authority_refs` and takes
 * the whole read down. Only the owner-qualified Planning relations — the exact
 * objects the Evidence owner rebuilt after its Git-backed read — legitimately
 * join the durable set here; the narrow-carry facts the carry leg already
 * consumes are kept verbatim.
 */
export function readinessInputFacts(scope: {
  readonly facts: readonly MesFactEnvelope[];
  readonly carryFacts?: readonly MesFactEnvelope[];
  readonly durableReadSet?: readonly string[];
}): MesFactEnvelope[] {
  const durableIds = new Set(scope.durableReadSet ?? []);
  const durableAndRelations = scope.facts.filter(
    (fact) => durableIds.has(fact.fact_id) || isOwnerDerivedPlanningRelationView(fact),
  );
  const carried = scope.carryFacts ?? [];
  return carried.length === 0 ? durableAndRelations : [...durableAndRelations, ...carried];
}
