/**
 * mes/cycle.ts — the ONE delivery-cycle closedness / support-closure owner
 * (S23-D-T01 / B3, on top of the S23-C convergence).
 *
 * `isCycleClosed` / `resolveCurrentOpenCycle` decide whether a delivery cycle is
 * open, and they can only do that through the accepted-stage SUPPORT CLOSURE, so
 * `verifyProjectReadySupportError` and its support helpers live here too. Before
 * B3 those functions lived in `terminal.ts` (support closure) and `binding.ts`
 * (cycle selection), and the three modules formed a runtime `require` ring:
 * binding → terminal → binding (+ git-worktree → binding → git-worktree).
 *
 * Legal dependency direction after the move (never reversed):
 *
 *     canonical / git-basis   (leaf predicates)
 *        ↑        ↑
 *     git-worktree  |
 *        ↑          |
 *     binding ──────┘        accepted-generation / Work-tip / fact validation
 *        ↑
 *     history-oracle         the SINGLE currentness classification
 *        ↑
 *     cycle                  ← THIS module: support closure + cycle selection
 *        ↑
 *     terminal, handlers, store, status, evidence
 *
 * `cycle` therefore must not import `binding` directly: the only legal route
 * into binding is the downward one through `history-oracle`, and `binding` must
 * never import or re-export this module.
 *
 * Semantics are UNCHANGED from S23-C (this is a pure move): `classifyInvalidHistory`
 * and every support/ambiguity rule are reused as-is.
 */
import { CANONICAL_STAGE_ID_RE } from '@proofloop/kernel';
import { projectReadyClosedGitBasisError } from './git-basis';
import { classifyInvalidHistory } from './history-oracle';
import { materializeFail } from './materialization-error';
import type { MesFactEnvelope } from './types';

/**
 * The wording of the "no open delivery cycle" failure. Each family passes its
 * own value; the DECISION is shared, only the sentence tail is family-specific.
 */
export interface MesOpenCycleTexts {
  /** Tail of "has no open delivery cycle — <tail>, no-write". */
  readonly noOpenCycle: string;
}

/** Default (task-start) wording of the no-open-cycle failure. */
export const MES_OPEN_CYCLE_TEXTS: MesOpenCycleTexts = {
  noOpenCycle: 'no task can start before an accepted Plan generation exists',
};

/**
 * Machine-closed durable accepted-stage support predicate (S04-B-T01).
 *
 * A `stage` fact is a durable accepted-stage support exactly when it carries
 * the complete accepted shape (.agents/contracts/framework/runtime.md#/entities/mes-operational-transaction-boundary / acceptance E2E-06,
 * S04-A-T01 shape closure on top of which the per-fact git_basis must be
 * the COMPLETE closed set — presence alone is not a closed shape):
 *
 *   kind=="stage" + canonical scope.stage_id (/^S\d+$/) + accepted
 *   plan_binding (binding_stage=="accepted") + complete closed per-fact
 *   git_basis (head 40-hex / branch non-empty / worktree canonical
 *   root-relative, `.` legal) + non-empty result_ref + created_by: brain.
 *
 * No cross-fact basis comparison is ever made: every support fact keeps its
 * own verified basis and different heads are legal.
 *
 * @returns `true` when the fact is a durable accepted-stage support.
 */
export function isDurableAcceptedStageSupport(fact: MesFactEnvelope): boolean {
  if (fact.fact_kind !== 'stage') return false;
  if (fact.created_by !== 'brain') return false;
  const scope = fact.scope;
  if (scope === undefined || typeof scope.stage_id !== 'string' || !CANONICAL_STAGE_ID_RE.test(scope.stage_id)) {
    return false;
  }
  if (fact.plan_binding?.binding_stage !== 'accepted') return false;
  if (typeof fact.result_ref !== 'string' || fact.result_ref.length === 0) return false;
  // The per-fact git_basis must be the complete closed shape (head/branch/
  // worktree full set, head 40-hex, worktree canonical root-relative with
  // the trust-root `.` legal) — reuse the single shared shape validator
  // (S04-A-T01) instead of duplicating the closed-basis rule.
  if (projectReadyClosedGitBasisError(fact.git_basis) !== undefined) return false;
  return true;
}

/**
 * (S08-A-T01 / PO-S08-A-02) The SINGLE cohort-ambiguity rule.
 *
 * Two schema-valid durable accepted-stage supports for ONE Stage inside the
 * SAME cohort make the cohort ambiguous: the durable set can no longer
 * identify which accepted-Plan generation authorizes the Stage. Runtime:
 * cohort = durable accepted-stage supports whose `plan_binding`
 * `delivery_cycle_id` equals `cycle` (`undefined` = the legacy no-cycle
 * cohort) MINUS the facts PROVABLY bound to a superseded generation
 * (`classifyInvalidHistory(...).supersededFactIds`); a misbound support is NOT
 * provably superseded and stays an ambiguity member.
 *
 * This ONE function serves BOTH the write admission (`transaction.ts`
 * pre-persist gate) and every read projection
 * (`status.ts#assertUnambiguousCycleSupport` and the terminal closure in
 * `verifyProjectReadySupportError`) so no projection can invent a parallel
 * cohort rule and the write boundary / read projections can never disagree.
 *
 * @returns `undefined` when the cohort carries no duplicate Stage ID, or the
 *   fail-closed message (the caller turns it into its own typed error).
 */
export function duplicateAcceptedStageSupportError(
  facts: readonly MesFactEnvelope[],
  cycle: string | undefined,
): string | undefined {
  const superseded = new Set<string>(classifyInvalidHistory(facts).supersededFactIds);
  const seen = new Set<string>();
  for (const fact of facts) {
    if (!isDurableAcceptedStageSupport(fact)) continue;
    // A superseded (non-current generation) support is provably not the
    // current one and never joins the ambiguity cohort; a misbound support is
    // NOT provably superseded and stays an ambiguity member.
    if (superseded.has(fact.fact_id)) continue;
    if ((fact.plan_binding?.delivery_cycle_id ?? undefined) !== (cycle ?? undefined)) continue;
    const stageId = fact.scope!.stage_id;
    if (seen.has(stageId)) {
      return `duplicate accepted-stage support for stage ${JSON.stringify(stageId)} in the persisted result set`;
    }
    seen.add(stageId);
  }
  return undefined;
}

/**
 * Relational closure for a durable `project_ready` terminal fact
 * (S04-B-T01 / PO-S04-B-01, .agents/contracts/framework/execution.md#/entities/stage-readiness / acceptance E2E-06 / §7;
 * S05-D-T01 / PO-S05-D-01 cycle equality, .agents/contracts/framework/execution.md#/entities/stage-readiness /
 * architecture delivery-cycle-semantics / STATIC-30 / E2E-23).
 *
 * The closed `planned_stage_ids` set must EXACTLY equal the set of durable
 * accepted-stage supports present in the SAME persisted result set
 * (`resultingFacts` = submitted ∪ retained facts): every planned Stage ID
 * has a durable accepted-stage support and the support set has no
 * missing / duplicate / extra / unsorted Stage ID. Per-fact git_basis
 * values are never compared — the terminal relation binds by planned-set
 * equality only.
 *
 * (S05-D repair / CV S05-D-cv-1) Each PROJECT_READY terminal resolves its
 * OWN accepted-stage support relation, scoped by cycle identity (E2E-23 /
 * STATIC-30 / architecture delivery-cycle-semantics "Cross-fact cycle
 * equality is a write invariant"): a current NORMAL terminal (top-level
 * `delivery_cycle_id` present) binds ONLY the durable accepted-stage
 * supports carrying the SAME cycle in their own `plan_binding`; a legacy
 * terminal (no cycle field) binds ONLY the durable accepted-stage supports
 * WITHOUT a cycle field (legacy history-only, no backfill). Legacy and
 * current terminals with the SAME planned Stage IDs therefore coexist and
 * rehydrate independently in one persisted result set — a support
 * belonging to another cycle's relation never counts (and never fails)
 * this terminal. Missing / empty / non-string / mismatched support cycles
 * never join a current terminal's relation (no-write fail closed);
 * planned-set exact equality is enforced over the terminal's own
 * cycle-scoped support set (STATIC-30 / E2E-23).
 *
 * (S06 post-recovery Authority update) Generation currentness is authoritative
 * for this closure exactly as it is for the read projections: a durable
 * accepted-stage support bound to a NON-CURRENT (superseded) accepted-Plan
 * generation of its own (stage, cycle) is readable/auditable immutable history
 * but PERMANENTLY NON-AUTHORIZING (contracts §2.2.2 / architecture
 * #/entities/planning-acceptance-succession) — it can never back a terminal
 * (`STAGE_ACCEPTED` / support closure). The filter reuses the SINGLE canonical
 * classification source (`history-oracle.ts`) instead of a second currentness
 * inference, so the write boundary and the read projection can never
 * disagree. A GENUINE duplicate (two supports for one Stage in the current
 * cycle that both bind the CURRENT generation) still fails closed.
 *
 * MES never reads the Project Stage Map: the planned set is expressed
 * through the fact payload by Brain (the Map is not a MES input).
 *
 * @returns `undefined` when the closure holds, or a fail-closed message.
 */
export function verifyProjectReadySupportError(
  projectReady: MesFactEnvelope,
  resultingFacts: readonly MesFactEnvelope[],
): string | undefined {
  const planned = projectReady.planned_stage_ids;
  if (!Array.isArray(planned) || planned.length === 0) {
    return 'project_ready requires a non-empty planned_stage_ids array';
  }
  const seen = new Set<string>();
  for (let i = 0; i < planned.length; i++) {
    const id = planned[i];
    if (typeof id !== 'string' || !CANONICAL_STAGE_ID_RE.test(id)) {
      return `planned_stage_ids[${i}] is not a canonical Stage ID (expected /^S\\d+$/)`;
    }
    if (seen.has(id)) {
      return `planned_stage_ids contains a duplicate Stage ID ${JSON.stringify(id)}`;
    }
    seen.add(id);
    if (i > 0 && planned[i] <= planned[i - 1]) {
      return 'planned_stage_ids must be in ascending canonical order without duplicates';
    }
  }

  // (S05-D repair / CV S05-D-cv-1) Each PROJECT_READY terminal resolves its
  // OWN accepted-stage support relation, scoped by cycle identity (E2E-23 /
  // STATIC-30 / architecture delivery-cycle-semantics "Cross-fact cycle
  // equality is a write invariant"):
  //   - current NORMAL terminal (top-level delivery_cycle_id present): only
  //     durable accepted-stage supports carrying the SAME cycle in their own
  //     plan_binding belong to its relation; missing / empty / non-string /
  //     mismatched support cycles never join it (a planned stage without a
  //     same-cycle support fails closed no-write);
  //   - legacy terminal (no cycle field): only durable accepted-stage
  //     supports WITHOUT a cycle field belong to its relation (legacy
  //     history-only, no backfill).
  // Legacy and current terminals with the SAME planned Stage IDs therefore
  // coexist and rehydrate independently in one persisted result set: each
  // terminal counts only its own cycle's supports (E2E-23 machine closure).
  const terminalCycle = projectReady.delivery_cycle_id;
  // (S06 post-recovery Authority update) Generation currentness is authoritative
  // here through the SINGLE canonical classification source (`history-oracle.ts`),
  // so the write boundary and the read projection can never disagree:
  //   - CLOSURE cohort (missing / extra): a relation-invalid support is bound to a
  //     superseded OR misbound accepted-Plan identity and can never join the
  //     terminal relation — the same exclusion the read projections apply;
  //     relation-unverifiable supports keep their frozen authorizing semantics
  //     (S04/S05-C/S06-A terminal contract: only the misbound class is
  //     non-authorizing);
  //   - AMBIGUITY cohort (duplicate): only a support PROVABLY bound to a
  //     NON-CURRENT (superseded) generation is excluded — a superseded support
  //     can never be the current one, so a legal successor generation is not a
  //     duplicate. A misbound support is NOT provably superseded and stays an
  //     ambiguity member (a genuine duplicate pair that both binds the CURRENT
  //     generation still fails closed).
  const oracle = classifyInvalidHistory(resultingFacts);
  const nonAuthorizing = new Set<string>(oracle.invalidFactIds);
  const cycleMatched = resultingFacts.filter(
    (fact) =>
      isDurableAcceptedStageSupport(fact) &&
      (fact.plan_binding?.delivery_cycle_id ?? undefined) === (terminalCycle ?? undefined),
  );
  const supports = cycleMatched.filter((fact) => !nonAuthorizing.has(fact.fact_id));
  const supportIds = supports.map((fact) => fact.scope!.stage_id);
  const supportSeen = new Set<string>();
  for (const id of supportIds) supportSeen.add(id);
  const duplicateSupportError = duplicateAcceptedStageSupportError(resultingFacts, terminalCycle);
  if (duplicateSupportError !== undefined) return duplicateSupportError;

  const missing = planned.filter((id) => !supportSeen.has(id));
  const extra = supportIds.filter((id) => !seen.has(id));
  if (missing.length > 0 || extra.length > 0) {
    const parts: string[] = [];
    if (missing.length > 0) {
      parts.push(`planned Stage ${missing.map((id) => JSON.stringify(id)).join(', ')} has no durable accepted-stage support in the persisted result set`);
    }
    if (extra.length > 0) {
      parts.push(`durable accepted-stage support ${extra.map((id) => JSON.stringify(id)).join(', ')} is not part of the planned set`);
    }
    return parts.join('; ');
  }
  // Cycle equality is enforced BY the scoped selection above: every
  // support in this terminal's relation carries exactly the terminal's
  // top-level delivery_cycle_id (or both carry none, for legacy history).
  return undefined;
}

/** Cycle anchor: ANY cycle-bearing PVR/PA planning fact (same set as store). */
function isCycleAnchoredPlanningFact(fact: MesFactEnvelope): boolean {
  if (fact.fact_kind !== 'planning_verification_result' && fact.fact_kind !== 'plan_acceptance') return false;
  return typeof fact.plan_binding?.delivery_cycle_id === 'string' && (fact.plan_binding.delivery_cycle_id as string).length > 0;
}

/**
 * (S23-C-T01 / DEV-01) THE cycle-closedness owner.
 *
 * A delivery cycle is closed ONLY when a durable `project_ready` terminal for
 * that cycle passes the Class 1 accepted-stage support closure
 * (`verifyProjectReadySupportError` — the SAME oracle the store write boundary
 * uses). Existence of a terminal fact is NOT closure: a residual terminal whose
 * support relation does not hold (missing Stage Review support, an unsupported
 * planned Stage, a support bound to a superseded generation, a malformed
 * planned set) leaves its cycle OPEN.
 *
 * Before S23-C the `cv` / `git` / `review` / `terminal` families each carried a
 * private shallow "a terminal exists" predicate, so the same durable set could
 * be read as OPEN by `binding` and CLOSED by those handlers (the DEV-01
 * OPEN/CLOSED fork). Every consumer now asks THIS function.
 */
export function isCycleClosed(context: readonly MesFactEnvelope[], cycle: string): boolean {
  return context.some(
    (fact) =>
      fact.fact_kind === 'project_ready' &&
      fact.delivery_cycle_id === cycle &&
      verifyProjectReadySupportError(fact, context) === undefined,
  );
}

/**
 * (S43-B-T02 / PO-S43-B-03) The delivery cycles THIS call's own submitted facts
 * can prove while carrying NO cycle-anchored Planning carrier.
 *
 * A fact proves an accepted Plan generation for its cycle exactly when its own
 * `plan_binding` is the ACCEPTED binding (`binding_stage: 'accepted'`, which by
 * schema carries `accepted_plan_ref` + `verification_result_ref`) and it names a
 * delivery cycle. `work` / `task` / `result` / `git` facts are all plan-bound, so
 * an accepted-bound Execute fact is the mechanical proof that a generation of
 * its cycle was accepted, without needing the Planning carriers themselves.
 *
 * A cycle is reported ONLY when no `planning_verification_result` / `plan_acceptance`
 * fact of THIS input anchors it (the caller's input is missing the carriers).
 * This is a statement about the submitted facts alone: it is never a claim about
 * the whole durable store, no carrier is derived, searched for or injected, and
 * a cycle that no accepted-bound fact proves is never reported (an unprovable
 * input keeps the original no-open-cycle refusal).
 *
 * @returns the sorted cycle identities with a provable accepted generation but
 *   no Planning carrier in this input (`[]` = nothing provable).
 */
function cyclesCarriedWithoutPlanningCarrier(
  current: readonly MesFactEnvelope[],
  requestStageId?: string,
): string[] {
  const planningCarrierCycles = new Set<string>();
  for (const fact of current) {
    if (!isCycleAnchoredPlanningFact(fact)) continue;
    planningCarrierCycles.add(fact.plan_binding!.delivery_cycle_id as string);
  }
  const proven = new Set<string>();
  for (const fact of current) {
    if (fact.plan_binding?.binding_stage !== 'accepted') continue;
    // (S43-B-T02 gen8 / PO-S43-B-03) Only a fact whose OWN `scope.stage_id`
    // equals the REQUEST Stage can be evidence about this request's cycle: the
    // requested stage is a caller-derived diagnostic association, never a filter
    // on cycle selection / generation / closedness. Another stage's accepted
    // generation is not this request's cycle and is never named here.
    if (requestStageId !== undefined && fact.scope?.stage_id !== requestStageId) continue;
    const cycle = fact.plan_binding.delivery_cycle_id;
    if (typeof cycle !== 'string' || cycle.length === 0) continue;
    // The Planning carrier IS present for this cycle: the ordinary resolution
    // path (open / closed / current generation) owns the outcome, not the
    // diagnostic.
    if (planningCarrierCycles.has(cycle)) continue;
    proven.add(cycle);
  }
  return [...proven].sort();
}

/**
 * (S43-B-T02 gen8 / PO-S43-B-03) The diagnostic association a requesting
 * handler passes for the no-open-cycle CARRIER check: the Stage the handler
 * derived from its OWN request (lane: the validated `stage_id`; task: the
 * canonical `task_id`). It is never part of the cycle selection / generation /
 * closedness input, and no caller may pass it on behalf of an event it did not
 * derive. When supplied, only submitted facts whose own `scope.stage_id` equals
 * it may prove a carrierless cycle; when absent the previous behaviour holds.
 */
export interface MesOpenCycleRequestScope {
  readonly requestStageId: string;
}

/**
 * Resolve the unique current open delivery cycle (fail closed).
 *
 * Two legal call shapes: the historical `<eventKind, current [, texts]>` (the
 * default is the task-start wording) and `<eventKind, current, scope, texts>`
 * for a handler that owns its own wording AND its derived request Stage. The
 * wording stays the LAST argument so every family keeps passing its own
 * constant to the shared owner.
 */
export function resolveCurrentOpenCycle(
  eventKind: string,
  current: readonly MesFactEnvelope[],
  texts?: MesOpenCycleTexts,
): string;
export function resolveCurrentOpenCycle(
  eventKind: string,
  current: readonly MesFactEnvelope[],
  requestScope: MesOpenCycleRequestScope,
): string;
export function resolveCurrentOpenCycle(
  eventKind: string,
  current: readonly MesFactEnvelope[],
  requestScope: MesOpenCycleRequestScope,
  texts: MesOpenCycleTexts,
): string;
export function resolveCurrentOpenCycle(
  eventKind: string,
  current: readonly MesFactEnvelope[],
  textsOrScope: MesOpenCycleTexts | MesOpenCycleRequestScope = MES_OPEN_CYCLE_TEXTS,
  texts: MesOpenCycleTexts = MES_OPEN_CYCLE_TEXTS,
): string {
  const requestStageId =
    'requestStageId' in textsOrScope ? textsOrScope.requestStageId : undefined;
  const wording = 'requestStageId' in textsOrScope ? texts : textsOrScope;
  const openCycles = new Set<string>();
  for (const fact of current) {
    if (!isCycleAnchoredPlanningFact(fact)) continue;
    const cycle = fact.plan_binding?.delivery_cycle_id;
    if (typeof cycle === 'string' && cycle.length > 0 && !isCycleClosed(current, cycle)) openCycles.add(cycle);
  }
  if (openCycles.size > 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} cannot resolve a unique current open delivery cycle（multiple open cycles: ${[...openCycles].sort().join(', ')}）— no-write`,
      eventKind,
    );
  }
  if (openCycles.size === 1) return [...openCycles][0];
  // (S43-B-T02 / PO-S43-B-03) No OPEN cycle resolved. Two mechanically
  // different inputs must not read as one conclusion: when THIS call's own
  // submitted facts prove an accepted generation of a cycle while carrying no
  // cycle-anchored Planning carrier, the correct statement is "the carrier input
  // for that cycle is missing", not "no accepted generation exists". The
  // decision (reject, `binding-mismatch`, no-write), the closedness rule and the
  // accepted-generation selection are UNCHANGED; only the sentence tail after
  // the literal prefix `has no open delivery cycle` is more specific, and an
  // input that proves nothing keeps the original text byte for byte.
  // (S43-B-T02 gen8) When the requesting handler passed its own derived Stage,
  // only facts whose `scope.stage_id` equals that Stage may prove a carrierless
  // cycle here: an unrelated stage's accepted generation keeps the original
  // text and mixed input diagnoses exactly the matching stage's cycle.
  const carrierless = cyclesCarriedWithoutPlanningCarrier(current, requestStageId);
  if (carrierless.length > 0) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} has no open delivery cycle — ${wording.noOpenCycle}; this call's submitted facts bind delivery cycle ${carrierless
        .map((cycle) => JSON.stringify(cycle))
        .join(', ')} through accepted Plan-bound facts but carry no cycle-anchored Planning carrier: the planning_verification_result (PVR) / plan_acceptance (PA) facts for that cycle are missing from the submitted input, so no accepted Plan generation can be resolved from it (a missing carrier input is not proof that no accepted generation exists, and no carrier is derived or injected) — no-write`,
      eventKind,
    );
  }
  materializeFail(
    'binding-mismatch',
    `semantic event ${eventKind} has no open delivery cycle — ${wording.noOpenCycle}, no-write`,
    eventKind,
  );
}
