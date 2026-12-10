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
import { classifyInvalidHistory, type MesInvalidHistoryClassification } from './history-oracle';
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
 * (S51-B-T04) Closed Execute-family durable carrier kinds — Work / Task /
 * Result (CV detail included) / Git candidate/integration/cleanup facts. This
 * is the SAME closed set the legal idle observation uses
 * (`status.ts#hasStageScopedExecuteCarrier`), kept in ONE place so the rotation
 * exemption boundary and the idle working-set predicate can never diverge.
 */
export const WORKING_SET_EXECUTE_CARRIER_KINDS = ['work', 'task', 'result', 'git'] as const;

/**
 * (S56-C-T01 / E2E-64 + E2E-63 legacy-terminal supplement ③) The ONE legacy
 * acceptance cycle, as the legacy-terminal branch of the retained-terminal
 * support exemption reads it.
 *
 * The single owner of this value is `LEGACY_ACCEPTANCE_CYCLE`
 * (`stage-operation-authorization.ts`); this leaf module cannot import it —
 * that module already imports THIS one (`isDurableAcceptedStageSupport`), so a
 * value import would re-create the runtime `require` ring the module header
 * forbids. The value is fixed by the bound Technical Authority (E2E-63
 * legacy-terminal supplement names `legacy-bootstrap` verbatim), not by an
 * implementation choice.
 */
const LEGACY_BOOTSTRAP_ACCEPTANCE_CYCLE = 'legacy-bootstrap';

/**
 * (S51-B-T04 / PO-S51-B-05) The DURABLE-side scope of ONE support-closure
 * validation pass.
 *
 * Two independent things travel in one object:
 *
 *  1. the retained-terminal exemption inputs of the rotation entity
 *     (`.agents/contracts/brain/automation/rotation.md#/entities/mes-working-set-rotation`):
 *     the pass's durable fact-id set (a terminal that is NOT a durable member —
 *     e.g. an Evidence-only carrier — is never exempt) and the ids THIS write
 *     materialized (a NEW/CHANGED terminal is never exempt). Both are
 *     mechanically carried by the caller; the predicate never reads
 *     Evidence/Git and never needs per-fact provenance;
 *  2. an internal, per-pass memo of the ONE canonical classification
 *     (`history-oracle.ts#classifyInvalidHistory`) plus the cycles already
 *     PROVEN closed over the same fact array (R2). Callers compute nothing: a
 *     pass that validates one view pays ONE full classification instead of one
 *     per terminal / per cycle. The memo never outlives the pass and is never
 *     keyed by anything but the fact array identity it was computed over.
 *
 * A call site that carries NO scope (the two-argument direct-test surface and
 * the flow-evidence closure oracle) keeps the original, fully strict
 * behaviour: no exemption and no memo.
 */
export interface MesSupportClosureScope {
  /** The durable fact ids of this pass (absent ⇒ durable membership is unprovable ⇒ never exempt). */
  readonly durableFactIds?: ReadonlySet<string>;
  /** The fact ids materialized (new or changed) by THIS write. */
  readonly materializedIds?: ReadonlySet<string>;
  /** @internal R2 memo — the canonical classification of `classificationFacts`. */
  classification?: MesInvalidHistoryClassification;
  /** @internal R2 memo — the fact array `classification` was computed over. */
  classificationFacts?: readonly MesFactEnvelope[];
  /** @internal R2 memo — cycles already PROVEN closed over `classificationFacts`. */
  closedCycles?: Set<string>;
}

/** The durable-side scope of one pass (exemption inputs); the memo fills itself. */
export function createSupportClosureScope(
  input: { readonly durableFactIds?: ReadonlySet<string>; readonly materializedIds?: ReadonlySet<string> } = {},
): MesSupportClosureScope {
  return {
    ...(input.durableFactIds === undefined ? {} : { durableFactIds: input.durableFactIds }),
    ...(input.materializedIds === undefined ? {} : { materializedIds: input.materializedIds }),
  };
}

/**
 * The durable-side scope a semantic-event handler derives from its materialization
 * context: the materializer supplies the store's durable fact ids next to the
 * (durable ∪ carrier) `current` array it hands the handler. Absent ⇒ no
 * exemption (fail closed), exactly like a caller that carries no scope at all.
 */
export function supportScopeOfContext(context: {
  readonly current: readonly MesFactEnvelope[];
  readonly durableFactIds?: ReadonlySet<string>;
}): MesSupportClosureScope {
  return createSupportClosureScope(
    context.durableFactIds === undefined ? {} : { durableFactIds: context.durableFactIds },
  );
}

/** The pass's canonical classification: computed ONCE per fact array (R2). */
function classificationForScope(
  scope: MesSupportClosureScope | undefined,
  facts: readonly MesFactEnvelope[],
): MesInvalidHistoryClassification {
  if (scope === undefined) return classifyInvalidHistory(facts);
  if (scope.classificationFacts !== facts || scope.classification === undefined) {
    scope.classificationFacts = facts;
    scope.classification = classifyInvalidHistory(facts);
    scope.closedCycles = new Set<string>();
  }
  return scope.classification;
}

/**
 * (S51-B-T04 / PO-S51-B-05) The rotation entity's retained-terminal support
 * exemption, for ONE planned Stage of ONE terminal:
 *
 *   - the terminal must be a DURABLE member of this pass and NOT materialized
 *     (new or changed) by this write — an Evidence-only carrier terminal and a
 *     freshly submitted terminal are never exempt;
 *   - the terminal must be cycle-bearing, OR carry the legacy shape of the
 *     E2E-63 legacy-terminal supplement (BOTH current-generation keys absent:
 *     no `delivery_cycle_id` AND no `supersedes_project_ready_ref`). A legacy
 *     no-cycle terminal has no working set of its own, but its retained support
 *     relation is exactly the S56 retirement case (§2.6 legacy-terminal 豁免) —
 *     see below;
 *   - the planned Stage must carry NO accepted-stage support at all (any cycle:
 *     a support present in ANOTHER cycle is the cross-cycle relation-damage
 *     signal and keeps the original fail-closed verdict). The legacy branch is
 *     the ONE narrow exception: there, a support of the LEGACY lineage — the
 *     `legacy-bootstrap` acceptance cycle or no cycle — is the exempt side,
 *     while any current-generation support keeps the obligation;
 *   - the planned Stage must carry NO stage-scoped Execute carrier in the
 *     terminal's OWN cycle (a still-present Execute working set keeps the
 *     original closure obligation — the S45(b) / S42-R5-01 refusal face).
 *
 * Purely durable-fact based: zero Evidence/Git reads, no retirement history, no
 * previous snapshot, no deletion-set record.
 */
function retainedTerminalSupportExempt(
  terminal: MesFactEnvelope,
  stageId: string,
  facts: readonly MesFactEnvelope[],
  scope: MesSupportClosureScope | undefined,
): boolean {
  const durable = scope?.durableFactIds;
  if (durable === undefined) return false;
  if (!durable.has(terminal.fact_id)) return false;
  if (scope?.materializedIds?.has(terminal.fact_id) === true) return false;
  const cycle = terminal.delivery_cycle_id;
  const cycleBearing = typeof cycle === 'string' && cycle.length > 0;
  // (S56-C-T01 / E2E-64 + E2E-63 legacy-terminal supplement ①②) The LEGACY
  // LIMITED branch: a terminal that carries NEITHER current-generation key is
  // the pre-`delivery_cycle_id` / pre-succession shape. Both keys come from the
  // same closed write path, so no current-generation terminal can satisfy it
  // (the branch is not openable) and the succession model is untouched.
  const legacyShape = !cycleBearing && terminal.supersedes_project_ready_ref === undefined;
  if (!cycleBearing && !legacyShape) return false;
  for (const fact of facts) {
    if (!isDurableAcceptedStageSupport(fact)) continue;
    if (fact.scope?.stage_id !== stageId) continue;
    // Cycle-bearing terminal: a support present in ANY cycle is the cross-cycle
    // relation-damage signal (unchanged S51-B-T04 semantics).
    if (cycleBearing) return false;
    // Legacy terminal (supplement ③): only a CURRENT-generation support keeps
    // the obligation. `legacy-bootstrap` is the ONE legacy acceptance cycle
    // (`LEGACY_ACCEPTANCE_CYCLE` in `stage-operation-authorization.ts`, the
    // single owner; this leaf module must not import upward — that module
    // imports THIS one), a missing cycle is a legacy no-cycle support.
    const supportCycle = fact.plan_binding?.delivery_cycle_id;
    if (typeof supportCycle === 'string' && supportCycle.length > 0 && supportCycle !== LEGACY_BOOTSTRAP_ACCEPTANCE_CYCLE) {
      return false;
    }
  }
  for (const fact of facts) {
    if (fact.scope?.stage_id !== stageId) continue;
    if (!(WORKING_SET_EXECUTE_CARRIER_KINDS as readonly string[]).includes(fact.fact_kind)) continue;
    if (fact.plan_binding?.delivery_cycle_id !== cycle) continue;
    return false;
  }
  return true;
}
/**
 * Machine-closed durable accepted-stage support predicate (S04-B-T01).
 *
 * A `stage` fact is a durable accepted-stage support exactly when it carries
 * the complete accepted shape (.agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary / acceptance E2E-06,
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
  scope?: MesSupportClosureScope,
): string | undefined {
  return duplicateAcceptedStageSupportErrorWithSuperseded(
    facts,
    cycle,
    new Set<string>(classificationForScope(scope, facts).supersededFactIds),
  );
}

/**
 * (S50-B-T01 / PO-S50-B-02) The SAME cohort rule over a set whose canonical
 * classification the caller has ALREADY computed over exactly these facts: the
 * full support closure (`verifyProjectReadySupportError`) classifies once and
 * hands its `supersededFactIds` in, so one closure proof never pays for a
 * second, whole-set canonical-relation classification. The decision, the
 * superseded exclusion and the fail-closed message are byte-identical to the
 * exported entry; this is the same single rule, not a second one.
 */
function duplicateAcceptedStageSupportErrorWithSuperseded(
  facts: readonly MesFactEnvelope[],
  cycle: string | undefined,
  superseded: ReadonlySet<string>,
): string | undefined {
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
 * (terminal post-exit read repair; contracts §2.6.3
 * `durable-identity-post-exit-terminal-contract`) The `planned_stage_ids`
 * SHAPE leg of the terminal relation, on its own.
 *
 * A terminal's OWN structural closure is exactly this leg: the declared planned
 * set is a non-empty, duplicate-free, ascending canonical Stage-ID array. It is
 * SEPARATE from the support closure (does every planned Stage carry a durable
 * accepted-stage support in the terminal's own cycle) because the two legs have
 * different owners on the READ face: a legally retired cycle's Evidence-only
 * terminal keeps this shape obligation while its support obligation is
 * answered by the retirement rule of the status read projection
 * (`packages/runtime/src/mes/status.ts`, the post-exit explicit address).
 *
 * The support oracle below runs this leg FIRST, so a malformed planned set can
 * never be read as "support missing" and the write face keeps the identical
 * verdict and byte-identical message it always had.
 *
 * @returns `undefined` when the terminal's own planned set is well formed.
 */
export function verifyProjectReadyPlanShapeError(projectReady: MesFactEnvelope): string | undefined {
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
  return undefined;
}

/**
 * Relational closure for a durable `project_ready` terminal fact
 * (S04-B-T01 / PO-S04-B-01, .agents/contracts/brain/automation/execution.md#/entities/stage-readiness / acceptance E2E-06 / §7;
 * S05-D-T01 / PO-S05-D-01 cycle equality, .agents/contracts/brain/automation/execution.md#/entities/stage-readiness /
 * architecture delivery-cycle-semantics / STATIC-30 / E2E-23).
 *
 * Every Stage of the closed `planned_stage_ids` set must be COVERED by a
 * durable accepted-stage support visible in the SAME persisted result set
 * (`resultingFacts` = submitted ∪ retained facts): a planned Stage without
 * one, and a duplicate Stage-ID support in the terminal's own cycle-scoped
 * cohort, both fail closed. (S49-B-T01 / PO-S49-B-02) The
 * support set is a SUPERSET obligation, not an equality: a durable support
 * that is not part of the planned set is no longer a closure failure, so extra
 * same-cycle supports can never produce a false read-side rejection. Missing
 * and duplicate remain fail-closed, byte for byte. Per-fact git_basis values
 * are never compared — the terminal relation binds by the planned-set support
 * obligation only.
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
 * never join a current terminal's relation (no-write fail closed); the
 * planned Stage set must be COVERED by the terminal's own cycle-scoped
 * support set (STATIC-30 / E2E-23).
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
  scope?: MesSupportClosureScope,
): string | undefined {
  // The terminal's OWN structural leg first (the same rule this oracle always
  // ran inline), then the support closure over the SAME fact set.
  const shapeError = verifyProjectReadyPlanShapeError(projectReady);
  if (shapeError !== undefined) return shapeError;
  const planned = projectReady.planned_stage_ids as readonly string[];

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
  const oracle = classificationForScope(scope, resultingFacts);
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
  // (S50-B-T01 / PO-S50-B-02) The ambiguity cohort reuses THIS closure's already
  // computed classification instead of classifying the whole set a second time;
  // the superseded exclusion and the fail-closed message stay the SAME rule.
  const duplicateSupportError = duplicateAcceptedStageSupportErrorWithSuperseded(
    resultingFacts,
    terminalCycle,
    new Set<string>(oracle.supersededFactIds),
  );
  if (duplicateSupportError !== undefined) return duplicateSupportError;

  // (S49-B-T01 / PO-S49-B-02) ONLY the missing closure remains: the cycle-wide
  // extra-support rejection is retired (the support set is a superset
  // obligation). The missing sentence stays byte-identical.
  const missing = planned.filter((id) => !supportSeen.has(id));
  // (S51-B-T04 / PO-S51-B-05) The rotation entity's retained-terminal support
  // exemption: for a DURABLE, already-retained, cycle-bearing terminal, a
  // planned Stage whose accepted-stage support left the active surface with the
  // Stage's own Execute working set no longer carries a support obligation —
  // the support fact "is not in the retention set: it exits the active surface
  // with the Stage's execution working set". A planned Stage that still has an
  // Execute carrier in the SAME cycle keeps the original closure (S42-R5-01 /
  // S45(b)), a support present in ANY other cycle keeps the cross-cycle
  // relation-damage verdict, an Evidence-only / newly submitted terminal is
  // never exempt, and a caller that carries no durable scope keeps the fully
  // strict verdict (the missing sentence stays byte-identical).
  const unexemptedMissing = missing.filter(
    (id) => !retainedTerminalSupportExempt(projectReady, id, resultingFacts, scope),
  );
  if (unexemptedMissing.length > 0) {
    return `planned Stage ${unexemptedMissing.map((id) => JSON.stringify(id)).join(', ')} has no durable accepted-stage support in the persisted result set`;
  }
  // Cycle equality is enforced BY the scoped selection above: every
  // support in this terminal's relation carries exactly the terminal's
  // top-level delivery_cycle_id (or both carry none, for legacy history).
  return undefined;
}
/**
 * (S86-A-T01 / ADR-059 / ADR-060 / contracts §2.6.2) The ONE cycle-identity
 * extraction predicate of this open-cycle resolver: the cycle a durable fact
 * names, through its closed per-kind position —
 *
 *   - a `cycle_anchor` fact names its cycle at the envelope TOP LEVEL (the
 *     minimal anchor that survives a Stage-level rotation);
 *   - a cycle-bearing PVR/PA planning fact names it INSIDE `plan_binding` (the
 *     same set the store's `planningBindingCycles` derives).
 *
 * Nothing else names a cycle here: an Execute-family fact's own cycle is not
 * an open-cycle INPUT (it is admitted only with an existing planning binding),
 * and no directory / Evidence / status read ever contributes a key.
 */
function cycleIdentityOf(fact: MesFactEnvelope): string | undefined {
  if (fact.fact_kind === 'cycle_anchor') {
    const anchored = fact.delivery_cycle_id;
    return typeof anchored === 'string' && anchored.length > 0 ? anchored : undefined;
  }
  if (fact.fact_kind !== 'planning_verification_result' && fact.fact_kind !== 'plan_acceptance') return undefined;
  const cycle = fact.plan_binding?.delivery_cycle_id;
  return typeof cycle === 'string' && cycle.length > 0 ? cycle : undefined;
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
/**
 * (S51-B-T04) `scope` carries the durable-side exemption inputs and the R2
 * memo of THIS pass: the same fact array is classified ONCE and a cycle proven
 * closed is not re-proven. Called WITHOUT a scope (the two-argument direct-test
 * surface, the flow-evidence closure oracle) the function keeps its original
 * strict behaviour byte for byte.
 */
export function isCycleClosed(
  context: readonly MesFactEnvelope[],
  cycle: string,
  scope?: MesSupportClosureScope,
): boolean {
  if (scope !== undefined && scope.classificationFacts === context && scope.closedCycles?.has(cycle) === true) {
    return true;
  }
  const closed = context.some(
    (fact) =>
      fact.fact_kind === 'project_ready' &&
      fact.delivery_cycle_id === cycle &&
      verifyProjectReadySupportError(fact, context, scope) === undefined,
  );
  // Memoize ONLY a proof over exactly this pass's fact array: a scope rebound to
  // another view has already reset its memo (`classificationForScope`).
  if (closed && scope !== undefined && scope.classificationFacts === context) {
    (scope.closedCycles ??= new Set<string>()).add(cycle);
  }
  return closed;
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
    const cycle = cycleIdentityOf(fact);
    if (cycle === undefined) continue;
    planningCarrierCycles.add(cycle);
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
  /** (S51-B-T04) The pass's durable identities; absent/undefined ⇒ no exemption (strict). */
  readonly durableFactIds?: ReadonlySet<string>;
}

/**
 * (S51-B-T04) The DURABLE-side scope a handler hands the ONE open-cycle owner.
 *
 * The materializer already reads the durable snapshot of the pass (one store
 * read) and supplies its fact ids next to the (durable ∪ carrier) array it
 * hands the handler. Passing those identities here keeps the rotation entity's
 * exemption reachable at the resolver family — the closedness answer must agree
 * with the write side on the SAME corpus. The key is ALWAYS declared: an
 * explicit `undefined` is "this caller proves no durable membership" (strict,
 * exactly like the historical bare 2-arg call).
 */
export interface MesOpenCycleDurabilityScope {
  readonly durableFactIds: ReadonlySet<string> | undefined;
}

/** The carrier a handler builds from its materialization context (never self-derived). */
export function openCycleDurabilityOfContext(context: {
  readonly current: readonly MesFactEnvelope[];
  readonly durableFactIds?: ReadonlySet<string>;
}): MesOpenCycleDurabilityScope {
  return { durableFactIds: context.durableFactIds };
}

/**
 * Resolve the unique current open delivery cycle (fail closed).
 *
 * Two legal call shapes: the historical `<eventKind, current [, texts]>` (the
 * default is the task-start wording) and `<eventKind, current, scope, texts>`
 * for a handler that owns its own wording AND its derived request Stage. The
 * third position may also carry the DURABLE-side scope alone
 * (`MesOpenCycleDurabilityScope`) for a handler whose family wording is the
 * default — the durable faces are otherwise indistinguishable from the strict
 * ones, so the exemption would be unreachable exactly where production asks.
 * The wording stays the LAST argument so every family keeps passing its own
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
  durabilityScope: MesOpenCycleDurabilityScope,
): string;
export function resolveCurrentOpenCycle(
  eventKind: string,
  current: readonly MesFactEnvelope[],
  durabilityScope: MesOpenCycleDurabilityScope,
  texts: MesOpenCycleTexts,
): string;
export function resolveCurrentOpenCycle(
  eventKind: string,
  current: readonly MesFactEnvelope[],
  textsOrScope:
    | MesOpenCycleTexts
    | MesOpenCycleRequestScope
    | MesOpenCycleDurabilityScope = MES_OPEN_CYCLE_TEXTS,
  texts: MesOpenCycleTexts = MES_OPEN_CYCLE_TEXTS,
): string {
  // A scope argument declares at least one of the two closed keys; anything else
  // is the historical wording argument.
  const scopeArgument =
    'requestStageId' in textsOrScope || 'durableFactIds' in textsOrScope ? textsOrScope : undefined;
  const requestStageId =
    scopeArgument !== undefined && 'requestStageId' in scopeArgument ? scopeArgument.requestStageId : undefined;
  const durableFactIds =
    scopeArgument !== undefined && 'durableFactIds' in scopeArgument ? scopeArgument.durableFactIds : undefined;
  const wording: MesOpenCycleTexts =
    scopeArgument === undefined ? (textsOrScope as MesOpenCycleTexts) : texts;
  // (S50-B-T01 / PO-S50-B-02) Closedness is a property of a DELIVERY CYCLE, not
  // of each of its Planning members: the SAME cycle is asked exactly ONCE, no
  // matter how many PVR/PA facts accumulated for it over the batch history. Both
  // halves below re-read the same input and stay linear; nothing is assumed
  // closed — every distinct cycle still goes through the ONE closure owner
  // (`isCycleClosed`), so a broken / missing / mismatched historical proof keeps
  // its cycle OPEN exactly as before. Only the redundant per-member repetition
  // (each member re-verifying the same already-proven cohort) is removed.
  const planningCycles = new Set<string>();
  for (const fact of current) {
    const cycle = cycleIdentityOf(fact);
    if (cycle !== undefined) planningCycles.add(cycle);
  }
  const openCycles = new Set<string>();
  // (S51-B-T04 / R2) Closedness is asked of the ONE owner per distinct cycle, but
  // the canonical classification the owner needs is a property of the VIEW, not of
  // the cycle: one scope memoizes it for this resolution (the per-member
  // repetition removed by S50-B and the per-CYCLE repetition here are the same
  // class of redundant work). No cycle to ask about ⇒ no classification at all.
  // (S51-B-T04) The DURABLE-side scope travels with the scope argument: a caller
  // that declares the pass's durable identities gets the rotation entity's
  // retained-terminal exemption (identical to the write side / status face); a
  // caller that declares nothing stays on the strict historical path.
  const scope =
    planningCycles.size === 0
      ? undefined
      : createSupportClosureScope(durableFactIds === undefined ? {} : { durableFactIds });
  for (const cycle of planningCycles) {
    if (!isCycleClosed(current, cycle, scope)) openCycles.add(cycle);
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
