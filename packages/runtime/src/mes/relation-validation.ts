/**
 * Shared pure resulting-set validation surface (S11-A-T02 / PO-S11-A-08).
 *
 * Both write modes — the canonical MES-only path and the evidence-bound path
 * (`submitted ∪ MES durable facts ∪ evidence-derived relations` on the SAME
 * baseline) — run the SAME pure closure predicates below: no second algorithm,
 * no second rule copy. The caller (transaction layer) composes them onto its
 * selected `basis` (the persisted resulting set, optionally extended with the
 * in-memory evidence views). These functions are PURE: they return a typed
 * reason string or `undefined`, never throw, never write.
 */
import type { MesFactEnvelope, MesPlanBinding } from './types';
import {
  verifyPlanAcceptanceSupport,
  verifyPlanAcceptanceSuccessionGraphError,
} from './binding';
import { classifyInvalidHistory } from './history-oracle';
import {
  resolveFindingDispositionRefError,
  resolveHumanRequiredResolutionError,
  verifyProjectReadySupportError,
  verifyProjectReadySuccessionGraphError,
  isDurableAcceptedStageSupport,
  duplicateAcceptedStageSupportError,
} from './terminal';
import type { MesSupportClosureScope } from './cycle';

/**
 * Binding-critical identity resolution over ONE fact set ("the call point
 * S06-R-B-T01 deepens in binding.ts"). Every binding-critical relation is
 * resolved from the set itself — never from insertion order, ref spelling,
 * timestamp, Git recency, status projection or newest-wins:
 *   - plan_acceptance.plan_binding.verification_result_ref must EXACTLY
 *     resolve to a unique durable PLAN_READY PVR (verifyPlanAcceptanceSupport);
 *   - finding_disposition.finding_ref must resolve to a unique durable
 *     finding (resolveFindingDispositionRefError);
 *   - every project_ready must close its planned-set support and the
 *     terminal succession chain (verifyProjectReadySupportError /
 *     verifyProjectReadySuccessionGraphError);
 *   - accepted-Plan generation succession closes per (stage, cycle)
 *     (verifyPlanAcceptanceSuccessionGraphError).
 * `undefined` means every binding-critical relation closes.
 */
type VerificationAnchorResolution =
  | { readonly ok: true; readonly pvrByResultRef: ReadonlyMap<string, MesFactEnvelope> }
  | { readonly ok: false; readonly error: string };

/** Exact unique `planning_verification_result` anchor resolution over ONE set. */
function resolveVerificationAnchors(facts: readonly MesFactEnvelope[]): VerificationAnchorResolution {
  const pvrByResultRef = new Map<string, MesFactEnvelope>();
  for (const fact of facts) {
    if (fact.fact_kind !== 'planning_verification_result') continue;
    const ref = fact.result_ref;
    if (ref === undefined) continue;
    const prior = pvrByResultRef.get(ref);
    if (prior !== undefined && prior.fact_id !== fact.fact_id) {
      return {
        ok: false,
        error: `ambiguous planning_verification_result anchors for result_ref ${JSON.stringify(ref)}: ${JSON.stringify(prior.fact_id)} and ${JSON.stringify(fact.fact_id)} (exact unique resolution required)`,
      };
    }
    pvrByResultRef.set(ref, fact);
  }
  return { ok: true, pvrByResultRef };
}

/**
 * Per-fact binding-critical relation closure of `factsToCheck`, with every exact
 * reference resolved against `facts` (the full set the caller validates
 * against). The predicates are the SAME rules the transaction layer runs; the
 * subset parameter only selects WHICH facts carry a strict per-fact obligation.
 */
function resolveFactRelationError(
  facts: readonly MesFactEnvelope[],
  pvrByResultRef: ReadonlyMap<string, MesFactEnvelope>,
  factsToCheck: readonly MesFactEnvelope[],
  supportInput: ((fact: MesFactEnvelope) => readonly MesFactEnvelope[]) | undefined = undefined,
  supportScope: MesSupportClosureScope | undefined = undefined,
): string | undefined {
  for (const fact of factsToCheck) {
    if (fact.fact_kind !== 'plan_acceptance') continue;
    const binding = fact.plan_binding;
    if (!binding || binding.binding_stage !== 'accepted') {
      return `plan_acceptance ${JSON.stringify(fact.fact_id)} must bind an accepted Plan`;
    }
    const ref = binding.verification_result_ref;
    if (ref === undefined) {
      return `plan_acceptance ${JSON.stringify(fact.fact_id)} requires an accepted-binding verification_result_ref`;
    }
    const err = verifyPlanAcceptanceSupport(fact, pvrByResultRef.get(ref));
    if (err !== undefined) return err;
  }
  for (const fact of factsToCheck) {
    if (fact.fact_kind !== 'finding_disposition') continue;
    const err = resolveFindingDispositionRefError(fact, facts);
    if (err !== undefined) return err;
  }
  for (const fact of factsToCheck) {
    if (fact.fact_kind !== 'human_required_resolution') continue;
    const err = resolveHumanRequiredResolutionError(fact, facts);
    if (err !== undefined) return err;
  }
  for (const fact of factsToCheck) {
    if (fact.fact_kind !== 'project_ready') continue;
    // (SR-S42-R5-01 / PO-S42-A-03) The terminal support obligation is judged
    // over the CLOSURE INPUT of THAT terminal: an already-durable terminal may
    // count the read-only closure carriers, a terminal materializing in THIS
    // write may not (the caller supplies that scoping). The predicate itself is
    // unchanged — this only decides which facts it sees.
    const err = verifyProjectReadySupportError(
      fact,
      supportInput !== undefined ? supportInput(fact) : facts,
      supportScope,
    );
    if (err !== undefined) return err;
  }
  return undefined;
}

/** Set-level binding-critical integrity: terminal succession + accepted-Plan succession. */
function resolveSetGraphError(facts: readonly MesFactEnvelope[]): string | undefined {
  const terminals = facts.filter((f) => f.fact_kind === 'project_ready');
  const terminalSuccessionError = verifyProjectReadySuccessionGraphError(terminals);
  if (terminalSuccessionError !== undefined) return terminalSuccessionError;
  // (S06 post-recovery Authority update) Accepted-Plan generation succession is
  // binding-critical identity too: the unique current accepted generation per
  // (stage, delivery cycle) chain must resolve from the durable relation alone.
  return verifyPlanAcceptanceSuccessionGraphError(facts);
}

/**
 * Binding-critical identity resolution over ONE fact set ("the call point
 * S06-R-B-T01 deepens in binding.ts"). Every binding-critical relation is
 * resolved from the set itself — never from insertion order, ref spelling,
 * timestamp, Git recency, status projection or newest-wins:
 *   - plan_acceptance.plan_binding.verification_result_ref must EXACTLY
 *     resolve to a unique durable PLAN_READY PVR (verifyPlanAcceptanceSupport);
 *   - finding_disposition.finding_ref must resolve to a unique durable
 *     finding (resolveFindingDispositionRefError);
 *   - every project_ready must close its planned-set support and the
 *     terminal succession chain (verifyProjectReadySupportError /
 *     verifyProjectReadySuccessionGraphError);
 *   - accepted-Plan generation succession closes per (stage, cycle)
 *     (verifyPlanAcceptanceSuccessionGraphError).
 * `undefined` means every binding-critical relation closes.
 *
 * This is the FULL resulting-set verdict every write owner keeps: it gains no
 * exemption for defective retained history. The Evidence publisher's bounded
 * separation of retained-history auditability from a NEW submission's strict
 * validation is a DIFFERENT question, expressed (and used) only through
 * `resolvePublicationHistoryAdmissionError` below.
 */
export function resolveTransactionBindingError(
  facts: readonly MesFactEnvelope[],
  scope?: TransactionBindingScope,
): string | undefined {
  const anchors = resolveVerificationAnchors(facts);
  if (!anchors.ok) return anchors.error;
  const supportInput = resolveTerminalSupportInput(facts, scope);
  const supportScope = scope?.supportScope;
  return (
    resolveFactRelationError(facts, anchors.pvrByResultRef, facts, supportInput, supportScope) ??
    resolveSetGraphError(facts)
  );
}

/**
 * (SR-S42-R5-01 / PO-S42-A-03+06+07) The READ-ONLY closure carriers a caller may
 * hand the write boundary are a CLOSURE INPUT, never a relation basis:
 *
 *   - a fact whose obligation is being ESTABLISHED by this write
 *     (`materializedIds`) resolves it from the durable set alone — a carrier can
 *     never vouch for a new fact, so it cannot open a cycle, close a terminal or
 *     authorize a support it merely projects;
 *   - an already-durable fact (retained, untouched by this write) MAY count them,
 *     because after the Evidence cutover its legal terminal / accepted-stage
 *     support can live only in published Evidence;
 *   - carriers never become candidates: the succession graphs, the cohort
 *     admission and the exact-match gate keep reading the durable relation basis.
 *
 * `same fact_id` collisions resolve to the DURABLE copy (a carrier never shadows
 * persisted bytes, and a duplicate copy must not manufacture cohort ambiguity).
 * The scope is recomputed by the caller on every validation pass, so a
 * conflict re-read never reuses a previous pass's verdict.
 */
export interface TransactionBindingScope {
  /** Fact ids materialized (new or changed) by THIS write. */
  readonly materializedIds?: ReadonlySet<string>;
  /** Read-only closure carriers: closure input only, never persisted. */
  readonly closureViews?: readonly MesFactEnvelope[];
  /**
   * (S51-B-T04) The DURABLE-side support-closure scope of this pass: the durable
   * fact-id set (the store read being validated against) plus the ids this write
   * materialized, and the R2 memo of the ONE canonical classification. It is
   * built ONCE per validation pass by the caller and shared with the cohort
   * admission below, so one write never pays for a classification per terminal or
   * per cycle. Absent ⇒ no exemption and no memo (fully strict, byte-identical).
   */
  readonly supportScope?: MesSupportClosureScope;
}

function resolveTerminalSupportInput(
  facts: readonly MesFactEnvelope[],
  scope?: TransactionBindingScope,
): ((fact: MesFactEnvelope) => readonly MesFactEnvelope[]) | undefined {
  const closureViews = scope?.closureViews ?? [];
  if (closureViews.length === 0) return undefined;
  const durableIds = new Set(facts.map((fact) => fact.fact_id));
  const supplemental = closureViews.filter((fact) => !durableIds.has(fact.fact_id));
  if (supplemental.length === 0) return undefined;
  const materializedIds = scope?.materializedIds;
  return (fact) => (materializedIds !== undefined && materializedIds.has(fact.fact_id) ? facts : [...facts, ...supplemental]);
}

/**
 * (S34-B-T01 / PO-S34-B-01..04) BOUNDED historical admission for ONE Evidence
 * publish — the separation of two questions the full closure above answers
 * together at the MES transaction boundary:
 *
 *   (a) the RETAINED history's complete, readable, auditable relation verdict,
 *       already classified by the one history oracle
 *       (`history-oracle.ts#classifyInvalidHistory`): a provably NON-authorizing
 *       generation (an own-generation support error, or a provable succession)
 *       must not blanket-block a fresh, independently proven generation from
 *       being published on top of it; and
 *   (b) the STRICT validation of the NEW submission itself (exact source,
 *       support closure, succession target) plus the resulting set's structural
 *       integrity — all of which keep their original typed no-write.
 *
 * Bounded admission is granted ONLY when ALL of the following hold; every other
 * situation keeps the original closure verdict:
 *   1. exact unique `planning_verification_result` anchors still resolve over
 *      the resulting set (real ambiguity is never admitted);
 *   2. every SUBMITTED fact closes its own binding-critical relation against the
 *      resulting set (a new-submission error is never admitted);
 *   3. the resulting set's succession/terminal graphs still form their unique
 *      chains (a fork / cycle / multiple tip / missing target is never admitted)
 *      over the WHOLE resulting set — a retained terminal/`project_ready`
 *      relation is never dropped from the graph by a kind filter;
 *   4. the admission scopes what it EXEMPTS, never what it can SEE: the caller's
 *      retained set is a whole MES working set (work / task / result / git /
 *      finding / ... facts), and only a PLANNING acceptance generation the one
 *      oracle classifies as `relation-invalid` / `relation-superseded` is
 *      exempted from its own relation closure. Every other retained fact — a
 *      valid one and a BROKEN one alike — keeps its strict per-fact closure, so
 *      a damaged foreign fact can neither be refused merely for its kind nor
 *      become invisible and turn the original fail-closed verdict into
 *      fail-open;
 *   5. every succession dependency of a submitted acceptance — the predecessor
 *      chain it actually claims — is PROVABLY classified: a predecessor whose
 *      own relation cannot be resolved (`relation-unverifiable`: missing or
 *      ambiguous canonical relation) is an unproven dependency and is never
 *      admitted, while a provably invalid or provably superseded predecessor is.
 *
 * Pure: returns a typed reason or `undefined`; never writes, never deletes or
 * rewrites retained facts.
 */
export function resolvePublicationHistoryAdmissionError(
  submitted: readonly MesFactEnvelope[],
  history: readonly MesFactEnvelope[],
  /**
   * (S57 runtime repair / E2E-63 legacy-terminal supplement) The SAME
   * durable-side support-closure scope the write boundary's resulting-set
   * closure carries: the durable fact ids of this pass plus the ids the write
   * materializes. It reaches the identical per-fact predicate
   * (`verifyProjectReadySupportError`), so the bounded admission can never
   * disagree with the full closure about a retained terminal's support
   * exemption. Absent ⇒ no exemption and no memo, byte-identical to before.
   */
  supportScope?: MesSupportClosureScope,
): string | undefined {
  // The admission sees the WHOLE resulting set (the caller's retained set a
  // NORMAL publisher reads is the complete MES working set). What it scopes is
  // the EXEMPTION: only a retained Planning acceptance generation the one
  // history oracle can prove non-authorizing (`relation-invalid`) or provably
  // superseded (`relation-superseded`) is released from its own relation
  // closure. A `relation-unverifiable` generation is never exempted, and every
  // retained non-Planning fact keeps its strict closure — a broken one stays
  // fail-closed instead of disappearing behind a kind filter.
  const resulting = [...submitted, ...history];
  // (1) exact unique anchors over the resulting set.
  const anchors = resolveVerificationAnchors(resulting);
  if (!anchors.ok) return anchors.error;
  const statusById = new Map(classifyInvalidHistory(resulting).facts.map((fact) => [fact.fact_id, fact.status] as const));
  const isExemptPlanningGeneration = (fact: MesFactEnvelope): boolean => {
    if (fact.fact_kind !== 'plan_acceptance' && fact.fact_kind !== 'planning_verification_result') return false;
    const status = statusById.get(fact.fact_id);
    return status === 'relation-invalid' || status === 'relation-superseded';
  };
  // (2) the NEW submission's own relations close strictly, and so does every
  // retained fact that is not an exempt Planning generation.
  const submittedError = resolveFactRelationError(
    resulting,
    anchors.pvrByResultRef,
    [...submitted, ...history.filter((fact) => !isExemptPlanningGeneration(fact))],
    // No closure-carrier scoping here (the resulting set is the whole input), but
    // the SAME durable-side exemption scope the full closure was handed.
    undefined,
    supportScope,
  );
  if (submittedError !== undefined) {
    return `the submitted or retained non-exempt facts do not close their own relation (${submittedError}) — a broken new submission or a broken retained fact is never admitted as bounded history`;
  }
  // (3) structural integrity of the WHOLE resulting set is unchanged.
  const graphError = resolveSetGraphError(resulting);
  if (graphError !== undefined) {
    return `the resulting set's succession graph does not close (${graphError}) — chain ambiguity/branch is never admitted as bounded history`;
  }
  // (4) every claimed succession dependency must be provably classified by the
  // ONE history oracle over the same resulting set (reused above).
  for (const fact of submitted) {
    if (fact.fact_kind !== 'plan_acceptance') continue;
    for (const status of walkPredecessorChain(resulting, statusById, fact)) {
      if (status === 'relation-unverifiable') {
        return `the submitted acceptance's predecessor chain carries a relation-unverifiable generation — its own replacement relation is missing/ambiguous, so the predecessor cannot be uniquely proven, typed no-write`;
      }
    }
  }
  return undefined;
}

/** Walk one acceptance's claimed predecessor chain, yielding each dependency's classification. */
function* walkPredecessorChain(
  facts: readonly MesFactEnvelope[],
  statusById: ReadonlyMap<string, string>,
  acceptance: MesFactEnvelope,
): Generator<string> {
  const visited = new Set<string>();
  let cursor = acceptance.supersedes_plan_acceptance_ref;
  while (typeof cursor === 'string' && cursor.length > 0) {
    // The succession graph check above already rejects cycles / missing
    // targets; this guard only keeps the walk total.
    if (visited.has(cursor)) return;
    visited.add(cursor);
    const predecessor = facts.find((candidate) => candidate.fact_id === cursor);
    if (predecessor === undefined) return;
    const status = statusById.get(cursor);
    if (status === undefined) return;
    yield status;
    cursor = predecessor.supersedes_plan_acceptance_ref;
  }
}

/**
 * (S08-A-T01 / PO-S08-A-02) PRE-PERSIST cohort-ambiguity closure, as a pure
 * reason: a durable set must never become UNRECOVERABLY ambiguous. If the set
 * (submitted ∪ retained ∪ optional evidence views) would carry a SECOND
 * authorizing accepted-stage support for one Stage inside the same
 * (stage, delivery_cycle_id) cohort — including the legacy no-cycle cohort —
 * the write is a typed atomic no-write with the last valid snapshot
 * byte-stable. The verdict comes from the ONE shared rule
 * (`terminal.ts#duplicateAcceptedStageSupportError`), which the read
 * projections use too, so the write boundary and `status` can never disagree
 * about the same cohort (no second/parallel rule).
 */
export function unambiguousStageSupportCohortsError(
  facts: readonly MesFactEnvelope[],
  supportScope?: MesSupportClosureScope,
): string | undefined {
  const cohorts = new Set<string | undefined>();
  for (const fact of facts) {
    if (!isDurableAcceptedStageSupport(fact)) continue;
    cohorts.add(fact.plan_binding?.delivery_cycle_id ?? undefined);
  }
  for (const cycle of cohorts) {
    const duplicateError = duplicateAcceptedStageSupportError(facts, cycle, supportScope);
    if (duplicateError !== undefined) {
      return `cohort ambiguity admission failed: ${duplicateError}（契约 §2.1.3：同一 (stage, delivery_cycle_id) cohort 内的重复 authorizing accepted-stage support 是 binding-critical 歧义，atomic no-write，snapshot bytes 与 unrelated fact IDs 不变）`;
    }
  }
  return undefined;
}

// Keep the plan-binding type imported for typed third-party reuse.
export type { MesPlanBinding };