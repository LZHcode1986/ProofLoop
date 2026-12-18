/**
 * (Framework Maintenance — Replan 收敛整改 Step 3) The ONE read-side currentness
 * owner: per-Task effective accepted outcome, Plan succession, direct
 * predecessor, Work lineage and accepted-outcome cross-check.
 *
 * Authority: `.agents/contracts/brain/automation/execution.md#/entities/effective-outcome-currentness`,
 * `.agents/contracts/brain/automation/execution.md#/entities/effective-outcome-read-side-owner`,
 * PRD FR-013 Case 10, 整改方案 §4–§6 (`effective-outcome.ts`),
 * `packages/runtime/test/fm-effective-outcome-currentness.test.ts` (RED→GREEN).
 *
 * This module is a PURE function of the durable fact set + the current
 * accepted-Plan binding. It never writes MES, never creates a durable current
 * pointer / `current_result_ref` / second state machine, never uses timestamp /
 * insertion order / newest-wins / array order, and never classifies semantic
 * impact (the ONE pairwise classifier stays in `slice-proof-binding`). The
 * successor barrier, dependency availability and Stage readiness MUST all
 * consume THIS owner — there is no second currentness algorithm anywhere.
 *
 * Resolution (.agents/contracts/brain/automation/execution.md#/entities/effective-outcome-currentness / 整改方案 §4.3): per Task, walk the accepted
 * Plan succession from the CURRENT generation backward; inside each generation
 * resolve the effective Result by Work lineage (tip first, then predecessor
 * attempts); the first generation with a uniquely provable reliable Result wins
 * and the walk stops — earlier Results become history-only and never flip a
 * decided outcome.
 */
import type { MesFactEnvelope } from '../mes/types';
import { MES_TASK_ID_RE } from '../mes/types';
import { isExecuteResult, validateMesFactEnvelope } from '../mes/validate';
import {
  acceptedGenerationBindingMatches,
  closedGitBasisShapeError,
  isCanonicalRootRelativeRef,
  resolveCanonicalAcceptanceRelation,
  resolveWorkLineageTips,
  workLineageKeyOf,
} from '../mes/binding';
// (S85-A-T01 / PO-S85-A-02..05, E2E-89 ②③④⑤) The ONE durable
// `finding_disposition` carry relation of a bounded repair re-acceptance. The
// write side (`execute.task_result.accept` / `finding.disposition`) consumes the
// very same module, so the read side can never disagree with what was written.
// It is a MEMBERSHIP relation over durable facts: `git_basis.head` equality is
// an identity relation inside one Work attempt (every Result inherits the Work
// basis), never an ordering key.
import { resolveAttemptCarryCurrent } from './repair-disposition-carry';
// (S52-A-T01 / PO-S52-A-01) The accepted_outcomes projection target is the
// EXISTING closed classifier input shape (`ReplanAcceptedOutcomeInput`): this
// owner projects INTO it and never re-declares a second accepted-outcome
// schema. The import is type-only, so the runtime module graph is unchanged.
import type { ReplanAcceptedOutcomeInput } from '../vnext/replan-impact';

// (S23-B-T01 / B2) The lane work-id grammar lives in the leaf module
// `./constants`, so this module no longer participates in the old
// effective-outcome ↔ lane require cycle.
import { MES_LANE_WORK_ID_RE } from './constants';
// (S43-A-T01 / PO-S43-A-02) The Evidence owner's read-only source qualification:
// this owner accepts a Planning relation either as a complete durable fact (its
// own durable rule, unchanged) or as THAT owner's exact-source reconstruction —
// never as a caller-declared sparse carrier.
import { isOwnerDerivedPlanningRelationView, isPlanningRelationFactKind } from '../evidence/evidence-binding';

export const DURABLE_ACCEPTED_TASK_STATUS = 'TASK_COMPLETE' as const;

/** Typed fail-closed error of the effective-outcome owner (nothing is guessed). */
export class EffectiveOutcomeError extends Error {
  public readonly code: 'INVALID_FACT' | 'AMBIGUOUS_WORK_LINEAGE' | 'AMBIGUOUS_PLAN_ACCEPTANCE' | 'UNPROJECTABLE_OUTCOME';

  constructor(code: 'INVALID_FACT' | 'AMBIGUOUS_WORK_LINEAGE' | 'AMBIGUOUS_PLAN_ACCEPTANCE' | 'UNPROJECTABLE_OUTCOME', message: string) {
    super(message);
    this.name = 'EffectiveOutcomeError';
    this.code = code;
    Object.setPrototypeOf(this, EffectiveOutcomeError.prototype);
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/**
 * (S43-A-T01 / PO-S43-A-02, PO-S43-A-07) The read-side source boundary of the
 * currentness owner.
 *
 * Every entry keeps its EXISTING input shape, and a genuine durable Planning fact
 * keeps proving itself through the COMPLETE `MesFactEnvelope` validation — nothing
 * here widens a durable rule. The admitted exception is the Planning relation the
 * Evidence owner reconstructed from the exact Git-backed read
 * (`resolveEvidenceBindingViews`). Its guard is the owner's OBJECT-IDENTITY
 * qualification (a module-private WeakSet), NOT a shape difference: a copy is a
 * different object the owner never qualified. The rebuilt PVR view is deliberately
 * sparse in the identity fields (no fabricated `work_id` / `action_token`); the
 * rebuilt PA view IS shape-complete since the durable Planning basis narrowed to
 * head-only (S79-A-T01), which is exactly why the durable shape may not be used as
 * a guard.
 *
 * The durable route's input contract is durable facts — the facts read from the MES
 * snapshot. Planning facts are NOT persistable: planning-owner.md
 * planning-acceptance-succession says new PVR/PA are never written as MES durable
 * facts and only retained legacy ones stay read-only compatible. So there is no
 * production writer of a "head-only durable planning fact", and a rebuilt view
 * re-declared as a durable input is indistinguishable from a durable fact by shape
 * — it is NOT refused here (this owner judges relation SOURCE, never provenance).
 *
 * Retained legacy PVR/PA facts (complete head/branch/worktree basis) stay accepted
 * under exactly the pre-narrowing rules; they are the only Planning shape that
 * exists as a durable MES fact.
 *
 * Any OTHER sparse Planning-shaped entry — a pure projection, a spread /
 * structuredClone / JSON round-trip / Symbol copy, a hand-written lookalike or a
 * caller-side `derivedRelations` declaration — is neither durable nor qualified,
 * so it is a typed fail-closed here.
 * Qualification is a source proof only: it never makes a relation valid,
 * current, authorized or ready (the original owners still decide that).
 */
function assertPlanningRelationSource(facts: readonly MesFactEnvelope[], entry: string): void {
  for (const fact of facts) {
    const kind = (fact as { readonly fact_kind?: unknown } | null | undefined)?.fact_kind;
    if (!isPlanningRelationFactKind(kind)) continue;
    if (isOwnerDerivedPlanningRelationView(fact)) continue;
    try {
      validateMesFactEnvelope(fact);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new EffectiveOutcomeError(
        'INVALID_FACT',
        `${entry}: a ${JSON.stringify(kind)} entry is neither a complete durable MES fact nor the Evidence owner's exact-source Planning relation — a sparse projection / clone / caller re-declaration never carries read-side source qualification (typed fail closed, no waiver): ${detail}`,
      );
    }
  }
}

function factPlanGeneration(fact: MesFactEnvelope): {
  readonly planRef: string | undefined;
  readonly planDigest: string | undefined;
  readonly verificationResultRef: string | undefined;
  readonly deliveryCycleId: string | undefined;
} {
  const pb = isObject(fact.plan_binding) ? (fact.plan_binding as Record<string, unknown>) : undefined;
  if (pb === undefined || pb.binding_stage !== 'accepted') {
    return { planRef: undefined, planDigest: undefined, verificationResultRef: undefined, deliveryCycleId: undefined };
  }
  const planRef = typeof pb.accepted_plan_ref === 'string' ? pb.accepted_plan_ref : undefined;
  const planDigest =
    typeof pb.plan_digest === 'string' && /^[0-9a-f]{64}$/.test(pb.plan_digest) ? pb.plan_digest : undefined;
  const verificationResultRef =
    typeof pb.verification_result_ref === 'string' && pb.verification_result_ref.length > 0
      ? pb.verification_result_ref
      : undefined;
  const deliveryCycleId =
    typeof pb.delivery_cycle_id === 'string' && pb.delivery_cycle_id.length > 0 ? pb.delivery_cycle_id : undefined;
  return { planRef, planDigest, verificationResultRef, deliveryCycleId };
}

/**
 * The unique effective accepted outcome of one Task under the current accepted
 * Plan: the winning generator of the generation walk (its OWN producer
 * provenance), plus the identity/binding fields the consumers need.
 */
export interface EffectiveOutcome {
  readonly taskId: string;
  readonly sliceId: string;
  /** The outcome's OWN producer accepted-Plan generation (its provenance). */
  readonly planRef: string;
  readonly planDigest: string;
  /**
   * The producer accepted generation's exact verified identity
   * (`plan_binding.verification_result_ref`). Two accepted generations sharing
   * the same Plan ref + digest are independent generations and are distinguished
   * by this identity; provenance is never attributed by digest equality alone.
   */
  readonly verificationResultRef?: string;
  /**
   * Whether the producer generation IS the resolved current accepted generation.
   * `false` marks an older generation — even one sharing the same Plan ref +
   * digest — so classification never treats historical output as current by digest.
   */
  readonly generationCurrent?: boolean;
  readonly workId: string;
  /** The lineage node fact id when the producer Work is a chained attempt. */
  readonly workFactId: string | undefined;
  /** Durable fact identity (result fact or bare TASK_COMPLETE task fact). */
  readonly resultFactId: string;
  readonly resultFactKind: 'result' | 'task';
  /** Present only for `result` facts — a bare task fact has no Result identity. */
  readonly resultRef: string | undefined;
  readonly resultPayloadDigest: string | undefined;
  /**
   * The re-readable acceptance evidence refs of THIS outcome: the SAME single
   * derivation the dependency-evidence owner uses (`resultRef ?? resultFactId`).
   * A bare `TASK_COMPLETE` fact therefore cites its own durable task-fact
   * identity — re-readable evidence, never a stand-in for a Result identity.
   */
  readonly evidenceRefs: readonly string[];
  readonly gitHead: string;
  /** The producer's OWN recorded git branch (durable `git_basis.branch`). */
  readonly branch: string;
  readonly worktree: string | undefined;
  readonly producedFiles: readonly string[];
  readonly producedFileDigests: readonly (string | null)[] | undefined;
  readonly explicitZeroFileOutput: boolean;
  /**
   * (S94-F-T01 / restart-published-output-availability) Whether this outcome was
   * produced by a Work attempt that the SAME lineage has already superseded — a
   * same-generation restart / rebuild, never a superseded accepted generation
   * (that is the impact owner's separate question).
   *
   * `false` covers both the lineage tip and a legacy attempt without lineage
   * evidence, so a plain in-attempt state keeps its pre-existing treatment. The
   * consumers use it to re-open ONLY such an attempt's completion for the ONE
   * produced-output availability owner: an unaffected outcome stays exactly as
   * recorded, while an outcome this rebuilt basis provably cannot serve becomes a
   * decided redo (the real new-Work acceptance path).
   */
  readonly workAttemptSuperseded: boolean;
}

/** Per-Task currentness status of the resolver (fail-closed on indeterminacy). */
export type TaskEffectiveStatus =
  | { readonly kind: 'effective'; readonly outcome: EffectiveOutcome }
  | { readonly kind: 'none' }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'ambiguous'; readonly detail: string };

/** Plan succession resolved from the durable `plan_acceptance` chain. */
export interface PlanSuccession {
  /** Whether the current generation resolved from durable plan_acceptance facts. */
  readonly currentResolved: boolean;
  /** Generation refs from CURRENT backward (tip first): walk order. */
  readonly generations: readonly {
    planRef: string;
    planDigest: string;
    /**
     * The generation's exact verified identity. Present on a resolved accepted
     * chain; absent ONLY on the legacy caller-pairwise fallback. Generations
     * sharing the same Plan ref + digest are distinguished by this identity.
     */
    verificationResultRef?: string;
    deliveryCycleId?: string;
  }[];
  /** The immediate predecessor accepted generation, or undefined when the current has none. */
  readonly directPredecessor: { planRef: string; planDigest: string } | undefined;
}

/** One generation entry of the accepted-Plan walk order (current first). */
type PlanGeneration = PlanSuccession['generations'][number];

/** One source's own succession resolution: absent (no generation relation for this Plan) or resolved. */
type SourcePlanSuccession =
  | { readonly kind: 'absent' }
  | { readonly kind: 'resolved'; readonly succession: PlanSuccession };

/**
 * The genuine legacy fallback: NO source carries a resolvable generation
 * relation for this Plan, so consumers degrade to the caller-pairwise model.
 * The caller's own `current` declaration is never upgraded to a resolved chain.
 */
function legacyPlanSuccession(current: { readonly planRef: string; readonly planDigest: string }): PlanSuccession {
  return {
    currentResolved: false,
    generations: [{ planRef: current.planRef, planDigest: current.planDigest }],
    directPredecessor: undefined,
  };
}

/**
 * (S43-A-T02 / PO-S43-A-10 "重复同源读取") One read-side input may name the SAME
 * relation twice (the same exact refs re-read, the same carrier listed twice, the
 * same durable fact repeated). A MES fact identity — `fact_id` — IS the relation
 * identity, so a repeated entry is ONE relation and never a second generation /
 * tip / support. Two DIFFERENT contents sharing one identity are not a repeat:
 * they stay a typed fail-closed inconsistency (the fold owner's job elsewhere,
 * never silently collapsed here).
 *
 * Only PLANNING relations participate in generation resolution, so only they are
 * collapsed here: every other read-side fact (Work / Result / Git / seam) keeps
 * its exact previous treatment, including a caller building cohort variants that
 * reuse one fact identity for different generation payloads.
 */
function dedupePlanningRelationsByFactIdentity(facts: readonly MesFactEnvelope[]): MesFactEnvelope[] {
  const seen = new Map<string, string>();
  const deduped: MesFactEnvelope[] = [];
  for (const fact of facts) {
    if (!isPlanningRelationFactKind((fact as { readonly fact_kind?: unknown }).fact_kind)) {
      deduped.push(fact);
      continue;
    }
    const factId = (fact as { readonly fact_id?: unknown }).fact_id;
    if (typeof factId !== 'string' || factId.length === 0) {
      deduped.push(fact);
      continue;
    }
    const content = JSON.stringify(fact);
    const existing = seen.get(factId);
    if (existing === undefined) {
      seen.set(factId, content);
      deduped.push(fact);
      continue;
    }
    if (existing === content) continue;
    throw new EffectiveOutcomeError(
      'INVALID_FACT',
      `two different read-side Planning relations share the fact identity ${JSON.stringify(factId)} — a repeated read of ONE relation is never a second generation, but conflicting bytes under one identity stay typed fail closed`,
    );
  }
  return deduped;
}

/**
 * Does this source carry ANY accepted `plan_acceptance` relation for `planRef`
 * (cycle-bearing generation or legacy no-cycle acceptance)? This is the MES
 * authority question: a present MES relation is never re-read as an absence.
 */
function carriesPlanAcceptanceFor(planningFacts: readonly MesFactEnvelope[], planRef: string): boolean {
  return planningFacts.some(
    (fact) =>
      fact.fact_kind === 'plan_acceptance' &&
      isObject(fact.plan_binding) &&
      fact.plan_binding.binding_stage === 'accepted' &&
      fact.plan_binding.accepted_plan_ref === planRef,
  );
}

/**
 * Resolve ONE source's accepted-generation succession under the ORIGINAL
 * canonical support / succession rules (`resolveCanonicalAcceptanceRelation`
 * plus the `supersedes_plan_acceptance_ref` walk). `sourceNoun` only names the
 * consulted source in the typed message — it never influences a decision, and
 * the durable-MES wording stays byte-identical.
 */
function resolveSourcePlanSuccession(
  planningFacts: readonly MesFactEnvelope[],
  current: { readonly planRef: string; readonly planDigest: string },
  sourceNoun: string,
): SourcePlanSuccession {
  // (review fix) Distinguish a TRUE legacy absence from a malformed / ambiguous
  // cycle-bearing generation graph:
  //   - NO cycle-bearing plan_acceptance fact binds the current accepted Plan
  //     ref → genuine legacy compatibility fallback (no generation relation);
  //   - cycle-bearing facts for the current ref EXIST but the succession graph
  //     cannot be uniquely resolved (multiple tips / branch / broken chain /
  //     current-unresolved) → typed fail-closed (AUTHORITY_GAP), NEVER silently
  //     downgraded to the caller-pairwise legacy fallback.
  const cycleBoundCurrent = planningFacts.some(
    (fact) =>
      fact.fact_kind === 'plan_acceptance' &&
      isObject(fact.plan_binding) &&
      fact.plan_binding.binding_stage === 'accepted' &&
      fact.plan_binding.accepted_plan_ref === current.planRef &&
      typeof fact.plan_binding.delivery_cycle_id === 'string' &&
      (fact.plan_binding.delivery_cycle_id as string).length > 0,
  );
  if (!cycleBoundCurrent) return { kind: 'absent' };
  const canonical = resolveCanonicalAcceptanceRelation(planningFacts, current.planRef);
  if (!canonical.ok) {
    throw new EffectiveOutcomeError(
      'AMBIGUOUS_PLAN_ACCEPTANCE',
      `accepted-Plan generation currentness cannot be uniquely resolved from the ${sourceNoun} plan_acceptance relation (cycle-bearing generation exists but the chain is malformed / ambiguous / current-unresolved — typed AUTHORITY_GAP, fail closed, never a pairwise-legacy fallback): ${canonical.error}`,
    );
  }
  if (canonical.canonical.plan_digest !== undefined && canonical.canonical.plan_digest !== current.planDigest) {
    // (review fix 3) The relation resolves the current accepted-Plan generation
    // UNIQUELY (P2), but the caller's closed CURRENT binding names a STALE
    // generation (P1). This is a deterministic-currentness binding mismatch,
    // NEVER a legacy absence: typed fail-closed (AUTHORITY_GAP), no Task
    // selection through a pairwise-legacy fallback.
    throw new EffectiveOutcomeError(
      'AMBIGUOUS_PLAN_ACCEPTANCE',
      `closed CURRENT accepted-Plan binding mismatch: the ${sourceNoun} plan_acceptance relation resolves ${JSON.stringify(current.planRef)} to generation ${canonical.canonical.plan_digest}, but the caller binding names stale digest ${current.planDigest} — typed AUTHORITY_GAP, fail closed, never a legacy fallback`,
    );
  }
  const paById = new Map<string, MesFactEnvelope>();
  for (const fact of planningFacts) {
    if (fact.fact_kind === 'plan_acceptance') paById.set(fact.fact_id, fact);
  }
  const currentPA = paById.get(canonical.canonical.acceptance_fact_id);
  if (currentPA === undefined) {
    // (review fix 3) After a SUCCESSFUL canonical resolution the acceptance fact
    // must exist in the consulted set; absence is an internal inconsistency of
    // the relation — fail closed, never re-interpreted as a legacy absence.
    throw new EffectiveOutcomeError(
      'AMBIGUOUS_PLAN_ACCEPTANCE',
      `canonical acceptance fact ${JSON.stringify(canonical.canonical.acceptance_fact_id)} resolved but missing from the ${sourceNoun} set — inconsistent plan_acceptance relation, typed fail closed`,
    );
  }
  const currentGeneration = factPlanGeneration(currentPA);
  const generations: PlanGeneration[] = [
    {
      planRef: current.planRef,
      planDigest: current.planDigest,
      ...(currentGeneration.verificationResultRef !== undefined
        ? { verificationResultRef: currentGeneration.verificationResultRef }
        : {}),
      ...(currentGeneration.deliveryCycleId !== undefined ? { deliveryCycleId: currentGeneration.deliveryCycleId } : {}),
    },
  ];
  let cursor: MesFactEnvelope | undefined = currentPA;
  const seen = new Set<string>([currentPA.fact_id]);
  for (;;) {
    const supersedes = cursor.supersedes_plan_acceptance_ref;
    if (typeof supersedes !== 'string' || supersedes.length === 0) break;
    if (seen.has(supersedes)) break; // defensive: never loop on a broken chain
    const pred = paById.get(supersedes);
    if (pred === undefined) break;
    seen.add(supersedes);
    const pg = factPlanGeneration(pred);
    if (pg.planRef === undefined || pg.planDigest === undefined) break;
    generations.push({
      planRef: pg.planRef,
      planDigest: pg.planDigest,
      ...(pg.verificationResultRef !== undefined ? { verificationResultRef: pg.verificationResultRef } : {}),
      ...(pg.deliveryCycleId !== undefined ? { deliveryCycleId: pg.deliveryCycleId } : {}),
    });
    cursor = pred;
  }
  return {
    kind: 'resolved',
    succession: {
      currentResolved: true,
      generations,
      directPredecessor:
        generations.length > 1
          ? { planRef: generations[1].planRef, planDigest: generations[1].planDigest }
          : undefined,
    },
  };
}

/**
 * (S43-A-T02 / PO-S43-A-10) When BOTH sources resolve, they must agree on the
 * WHOLE generation chain — current generation, direct predecessor and the older
 * generations the effective-outcome walk consumes. Agreement is cross-checked
 * only (the MES chain still decides and nothing is counted twice); any
 * divergence is a typed fail-closed conflict, never a tie-break by timestamp,
 * array order, file or Git recency, and never a silent choice of one source.
 */
function assertPlanSourcesAgree(
  durable: PlanSuccession,
  evidence: PlanSuccession,
  current: { readonly planRef: string; readonly planDigest: string },
): void {
  const same =
    durable.generations.length === evidence.generations.length &&
    durable.generations.every((generation, index) => {
      const other = evidence.generations[index];
      return other !== undefined && other.planRef === generation.planRef && other.planDigest === generation.planDigest;
    });
  if (same) return;
  const render = (succession: PlanSuccession): string =>
    succession.generations.map((generation) => generation.planDigest).join(' → ');
  throw new EffectiveOutcomeError(
    'AMBIGUOUS_PLAN_ACCEPTANCE',
    `the accepted-Plan generation relation for ${JSON.stringify(current.planRef)} is carried by BOTH the durable MES plan_acceptance chain and the Evidence-route exact-source reconstruction, and the two sources disagree (MES: ${render(durable)}; Evidence: ${render(evidence)}) — typed AUTHORITY_GAP, fail closed, no timestamp / array / Git-recency tie-break, neither source replaces, upgrades or repairs the other`,
  );
}

/**
 * Resolve the accepted-Plan succession from the read-side sources
 * (.agents/contracts/brain/automation/execution.md#/entities/effective-outcome-currentness):
 * the current generation is the unique chain tip bound to `current`; earlier
 * generations are walked strictly through `supersedes_plan_acceptance_ref`
 * (never timestamp / Git recency / insertion order).
 *
 * (S43-A-T02 / PO-S43-A-09..12) This ONE owner selects the generation SOURCE
 * without a second resolver, a new input field or a write path. The sources are
 * separated by the S43-A-T01 source qualification alone (a durable MES fact vs
 * the Evidence owner's exact-source reconstruction):
 *   - a durable MES `plan_acceptance` relation for this Plan is authoritative:
 *     the Evidence route never replaces, repairs or upgrades it, and a stale /
 *     unsupportable / broken MES relation stays typed fail-closed instead of
 *     being re-read as an absence;
 *   - ONLY when the durable MES set carries NO relation for this Plan ref may
 *     the Evidence owner's exact PVR/PA reconstruction provide the current
 *     generation — under the SAME canonical support / succession rules, for the
 *     readiness / currentness question only;
 *   - a second, agreeing source is cross-checked and never counted twice; a
 *     disagreeing one fails closed.
 *
 * When NO source carries a resolvable current acceptance (e.g. legacy
 * fixtures), the caller gets `currentResolved: false` and consumers degrade to
 * the pairwise `[current, impactPrevious]` model — never a guess, and never an
 * upgrade of the caller's own declaration.
 */
export function resolvePlanSuccession(
  facts: readonly MesFactEnvelope[],
  current: { readonly planRef: string; readonly planDigest: string },
): PlanSuccession {
  assertPlanningRelationSource(facts, 'resolvePlanSuccession');
  // The ONE source split: the S43-A-T01 qualification is the only marker of an
  // Evidence-route relation, so no caller flag / field / second input exists.
  const durableRead: MesFactEnvelope[] = [];
  const evidenceRead: MesFactEnvelope[] = [];
  for (const fact of facts) {
    if (isOwnerDerivedPlanningRelationView(fact)) evidenceRead.push(fact);
    else durableRead.push(fact);
  }
  // `fact_id` is the relation identity: a repeated read names ONE relation.
  const durableFacts = dedupePlanningRelationsByFactIdentity(durableRead);
  const evidenceFacts = dedupePlanningRelationsByFactIdentity(evidenceRead);

  if (carriesPlanAcceptanceFor(durableFacts, current.planRef)) {
    const durable = resolveSourcePlanSuccession(durableFacts, current, 'durable');
    if (durable.kind === 'absent') {
      // A legacy no-cycle MES acceptance binds this Plan: MES stays
      // authoritative and the Evidence route never redesigns that generation.
      return legacyPlanSuccession(current);
    }
    if (evidenceFacts.length > 0) {
      const evidence = resolveSourcePlanSuccession(evidenceFacts, current, 'Evidence-route exact-source');
      if (evidence.kind === 'resolved') assertPlanSourcesAgree(durable.succession, evidence.succession, current);
    }
    return durable.succession;
  }

  if (evidenceFacts.length > 0) {
    const evidence = resolveSourcePlanSuccession(evidenceFacts, current, 'Evidence-route exact-source');
    if (evidence.kind === 'resolved') return evidence.succession;
  }
  return legacyPlanSuccession(current);
}

/**
 * Direct-predecessor validation (整改方案 §5.1 / §6.4): when the durable
 * acceptance chain resolves, `replanImpact.previous` MUST equal the current
 * generation's direct predecessor. Returns a fail-closed message on mismatch;
 * `undefined` when the chain is unresolvable (legacy — the pairwise fallback
 * applies) or when the previous IS the direct predecessor.
 */
export function previousMismatch(
  succession: PlanSuccession,
  previous: { readonly planRef: string; readonly planDigest: string },
): string | undefined {
  if (!succession.currentResolved) return undefined;
  if (succession.directPredecessor === undefined) {
    return `replanImpact.previous ${JSON.stringify(previous.planRef)}/${previous.planDigest} is illegitimate: the current accepted Plan generation has no predecessor in the durable plan_acceptance chain — only the DIRECT predecessor accepted generation is a valid pairwise impact previous (typed no-write)`;
  }
  const direct = succession.directPredecessor;
  if (direct.planRef !== previous.planRef || direct.planDigest !== previous.planDigest) {
    return `replanImpact.previous must be the DIRECT predecessor accepted generation of the current accepted Plan (expected ${direct.planRef}/${direct.planDigest}, got ${previous.planRef}/${previous.planDigest}) — a caller-picked non-direct predecessor fails closed`;
  }
  return undefined;
}

/** The disposition shape the pairwise impact owner produces (read-side view). */
export interface EffectiveImpact {
  readonly previousPlanRef: string;
  readonly previousPlanDigest: string;
  readonly carryTaskIds: ReadonlySet<string>;
  readonly invalidatedTaskIds: ReadonlySet<string>;
}

/**
 * The ONE current/impact decision over the effective outcome (.agents/contracts/brain/automation/execution.md#/entities/effective-outcome-currentness):
 * current-generation effective → `valid`; otherwise the pairwise impact
 * disposition decides carry (`valid`) / invalidate (`invalid`); no evidence →
 * `unknown` (typed fail-closed, never an automatic redo).
 */
export function classifyEffectiveOutcome(
  outcome: EffectiveOutcome,
  acceptedPlanRef: string,
  planDigest: string,
  impact: EffectiveImpact | undefined,
): 'valid' | 'invalid' | 'unknown' {
  const samePlanContent = outcome.planRef === acceptedPlanRef && outcome.planDigest === planDigest;
  // (S133-C-T03) Digest equality is content identity only. When the resolver
  // resolved the accepted-generation walk, a historical generation that shares
  // the SAME Plan ref + digest still has `generationCurrent === false` and can
  // never be treated as current without explicit carry evidence.
  if (samePlanContent && outcome.generationCurrent !== false) return 'valid';
  if (impact !== undefined) {
    if (impact.carryTaskIds.has(outcome.taskId)) return 'valid';
    if (impact.invalidatedTaskIds.has(outcome.taskId)) return 'invalid';
  }
  return 'unknown';
}

/** The caller-submitted accepted-outcome projection (.agents/contracts/brain/automation/execution.md#/entities/effective-outcome-currentness input). */
export interface AcceptedOutcomeCheckInput {
  readonly task_id: string;
  readonly accepted_result_ref: string;
  readonly result_payload_digest: string;
  readonly producer_binding: {
    readonly plan_ref: string;
    readonly work_id: string;
    readonly git_basis: { readonly head: string; readonly branch: string; readonly worktree: string };
  };
}

/**
 * Accepted-outcome cross-check (整改方案 §6.4 / Case G-J): every submitted
 * outcome must EXACTLY match the durable-derived effective outcome (result
 * identity, payload digest, producer plan/work/Git binding). A task with NO
 * durable effective outcome NEVER accepts a caller-only outcome (the caller
 * cannot fabricate a trusted Result outside the durable history — typed
 * no-write / RESULT_BINDING_MISMATCH); a task whose effective outcome is
 * unknown/ambiguous can never be matched (typed no-write). Returns a
 * fail-closed message or `undefined` when every submitted outcome matches.
 */
export function crossCheckAcceptedOutcomes(
  acceptedOutcomes: readonly AcceptedOutcomeCheckInput[],
  perTask: ReadonlyMap<string, TaskEffectiveStatus>,
): string | undefined {
  for (const outcome of acceptedOutcomes) {
    const eff = perTask.get(outcome.task_id);
    if (eff === undefined || eff.kind === 'none') {
      return `task ${outcome.task_id}: the caller submitted an accepted outcome but the durable facts derive NO effective outcome for it — a caller-only accepted outcome outside the durable history is a fabricated trusted Result (typed no-write / RESULT_BINDING_MISMATCH)`;
    }
    if (eff.kind === 'unknown' || eff.kind === 'ambiguous') {
      return `task ${outcome.task_id} has no uniquely provable effective outcome in the durable facts — the caller-submitted accepted outcome cannot be bound to one (typed no-write)`;
    }
    const winning = eff.outcome;
    const mismatches: string[] = [];
    if (winning.resultRef !== undefined && winning.resultRef !== outcome.accepted_result_ref) {
      mismatches.push('accepted_result_ref');
    }
    if (winning.resultPayloadDigest !== undefined && winning.resultPayloadDigest !== outcome.result_payload_digest) {
      mismatches.push('result_payload_digest');
    }
    if (winning.planRef !== outcome.producer_binding.plan_ref) {
      mismatches.push('producer_binding.plan_ref');
    }
    if (winning.workId !== outcome.producer_binding.work_id) {
      mismatches.push('producer_binding.work_id');
    }
    if (winning.gitHead !== outcome.producer_binding.git_basis.head) {
      mismatches.push('producer_binding.git_basis.head');
    }
    if (
      winning.worktree !== undefined &&
      outcome.producer_binding.git_basis.worktree !== undefined &&
      winning.worktree !== outcome.producer_binding.git_basis.worktree
    ) {
      mismatches.push('producer_binding.git_basis.worktree');
    }
    if (mismatches.length > 0) {
      return `task ${outcome.task_id}: accepted_outcomes does not match the durable effective outcome (${mismatches.join(', ')}) — a stale / superseded / foreign Result must never replace the effective outcome (typed no-write / RESULT_BINDING_MISMATCH)`;
    }
  }
  return undefined;
}

/**
 * (S52-A-T01 / PO-S52-A-01, E2E-39 Case K) The ONE projection from a per-Task
 * effective outcome to the EXISTING `accepted_outcomes` closed input shape
 * (.agents/contracts/brain/automation/execution.md#/entities/effective-outcome-currentness
 * 未提交分支的同恒等式投影). Every projected field is the durable producer
 * fact's OWN value — never a caller value, a default, or a placeholder.
 *
 * Projection rules (each read off the SAME durable fact the outcome comes from):
 *   - `task_id`               — the effective outcome's Task identity;
 *   - `accepted_result_ref`   — the durable `result` fact's `result_ref`;
 *   - `result_payload_digest` — the durable `result` fact's payload digest;
 *   - `producer_binding`      — the producer's OWN accepted Plan ref, Work id and
 *                               Git basis (`head` / `branch` / `worktree`);
 *   - `evidence_refs`         — the re-readable acceptance evidence refs of THIS
 *                               outcome (the ONE dependency-evidence derivation:
 *                               the durable Result ref, or a bare task fact's
 *                               own durable identity).
 *
 * A placeholder IS "被记录的假证据", so anything that is not the durable fact's
 * own closed value is a typed no-write (fail closed, nothing is guessed):
 * an empty / non-canonical evidence or Result ref, a missing producer branch or
 * worktree, a non-digest payload, evidence refs that do not name THIS Result's
 * evidence identity, and a bare `TASK_COMPLETE` fact that carries no Result
 * identity / payload digest at all (the registered record gap). `evidence_refs`
 * never substitutes a missing durable Result identity or provenance.
 */
export function toReplanAcceptedOutcomeInput(outcome: EffectiveOutcome): ReplanAcceptedOutcomeInput {
  const fail = (detail: string): EffectiveOutcomeError =>
    new EffectiveOutcomeError(
      'UNPROJECTABLE_OUTCOME',
      `task ${outcome.taskId}: the effective outcome cannot be projected into an accepted_outcomes entry — ${detail} (typed no-write; a derived projection is never filled with a placeholder / fabricated evidence)`,
    );

  const resultRef = outcome.resultRef;
  if (outcome.resultFactKind !== 'result' || resultRef === undefined) {
    throw fail(
      `the durable facts carry no Result identity for this outcome (record gap: resultFactKind=${JSON.stringify(outcome.resultFactKind)}); evidence_refs can never stand in for a durable result identity`,
    );
  }
  const payloadDigest = outcome.resultPayloadDigest;
  if (payloadDigest === undefined) {
    throw fail('the durable Result fact carries no result_payload_digest (record gap)');
  }
  if (!isCanonicalRootRelativeRef(resultRef)) {
    throw fail(`accepted_result_ref ${JSON.stringify(resultRef)} is not a canonical root-relative ref`);
  }
  if (outcome.evidenceRefs.length === 0) {
    throw fail(
      'evidence_refs is empty — an acceptance conclusion without its re-readable evidence basis is not a reliable source',
    );
  }
  for (const ref of outcome.evidenceRefs) {
    if (!isCanonicalRootRelativeRef(ref)) {
      throw fail(`evidence_refs entry ${JSON.stringify(ref)} is not a canonical root-relative ref`);
    }
  }
  if (!outcome.evidenceRefs.includes(resultRef)) {
    throw fail(
      `evidence_refs ${JSON.stringify(outcome.evidenceRefs)} does not name the re-readable evidence ref ${JSON.stringify(resultRef)} of this durable Result`,
    );
  }
  if (!/^[0-9a-f]{64}$/.test(payloadDigest)) {
    throw fail(`result_payload_digest ${JSON.stringify(payloadDigest)} is not a 64-hex payload digest`);
  }
  const worktree = outcome.worktree;
  if (worktree === undefined) {
    throw fail('the durable producer git_basis.worktree is missing (a producer binding needs its own recorded basis)');
  }
  const gitBasis = { head: outcome.gitHead, branch: outcome.branch, worktree };
  const basisError = closedGitBasisShapeError(gitBasis, 'accepted_outcomes[].producer_binding.git_basis');
  if (basisError !== undefined) {
    throw fail(basisError);
  }
  if (!isCanonicalRootRelativeRef(outcome.planRef)) {
    throw fail(`producer_binding.plan_ref ${JSON.stringify(outcome.planRef)} is not a canonical root-relative ref`);
  }
  return {
    task_id: outcome.taskId,
    accepted_result_ref: resultRef,
    result_payload_digest: payloadDigest,
    producer_binding: {
      plan_ref: outcome.planRef,
      work_id: outcome.workId,
      git_basis: { head: outcome.gitHead, branch: outcome.branch, worktree },
    },
    evidence_refs: [...outcome.evidenceRefs],
  };
}

// ---------------------------------------------------------------------------
// Reliable accepted-Result indexing + effective resolution
// ---------------------------------------------------------------------------

/** One reliable accepted producer outcome indexed from the durable facts. */
interface IndexedResult {
  readonly taskId: string;
  readonly sliceId: string;
  readonly resultFactId: string;
  readonly resultFactKind: 'result' | 'task';
  readonly workId: string;
  readonly workFactId: string | undefined;
  /** The producer Work fact's own accepted-generation identity (Result↔Work attribution). */
  readonly producerWorkGeneration:
    | {
        readonly planRef: string | undefined;
        readonly planDigest: string | undefined;
        readonly verificationResultRef: string | undefined;
        readonly deliveryCycleId: string | undefined;
      }
    | undefined;
  readonly planRef: string | undefined;
  readonly planDigest: string | undefined;
  /** The producer generation's verified identity + cycle (when its binding carries them). */
  readonly verificationResultRef: string | undefined;
  readonly deliveryCycleId: string | undefined;
  readonly gitHead: string;
  /** The producer's OWN recorded git branch (durable `git_basis.branch`). */
  readonly branch: string;
  readonly worktree: string | undefined;
  readonly producedFiles: readonly string[];
  readonly producedFileDigests: readonly (string | null)[] | undefined;
  readonly explicitZeroFileOutput: boolean;
  readonly resultRef: string | undefined;
  readonly resultPayloadDigest: string | undefined;
  /**
   * (S85-A-T01 / E2E-89) The bounded-repair carry binding this reliable Result
   * records (`result` fact `disposition_ref`, per-kind position permission).
   * A Result without one is an ordinary acceptance, never a repair generation.
   */
  readonly dispositionRef: string | undefined;
}

interface WorkChain {
  readonly byWorkId: Map<string, MesFactEnvelope>;
  readonly byFactId: Map<string, MesFactEnvelope>;
  tipWorkId: string | undefined;
  predecessorWorkId: ReadonlyMap<string, string>;
}

function indexReliableResults(
  facts: readonly MesFactEnvelope[],
  workIdToFactId: ReadonlyMap<string, string>,
  workById: ReadonlyMap<string, MesFactEnvelope>,
): Map<string, IndexedResult[]> {
  const byTask = new Map<string, IndexedResult[]>();
  for (const fact of facts) {
    // Fail closed on null / non-object entries: a malformed durable fact must
    // never be silently ignored while others are indexed.
    if (fact === null || typeof fact !== 'object' || Array.isArray(fact)) {
      throw new EffectiveOutcomeError(
        'INVALID_FACT',
        'every durable fact must be a MES fact envelope object (null / non-object entries fail closed)',
      );
    }
    const rawScope: unknown = (fact as { scope?: unknown }).scope;
    const scope: Record<string, unknown> | undefined = isObject(rawScope) ? rawScope : undefined;
    const taskId = scope?.task_id;
    if (typeof taskId !== 'string') continue; // unrelated (work/git/planning...) fact — deterministic skip
    // (residual closure) FULL closed envelope validation before any field is trusted.
    let validated: MesFactEnvelope;
    try {
      validated = validateMesFactEnvelope(fact);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new EffectiveOutcomeError(
        'INVALID_FACT',
        `durable fact ${JSON.stringify((fact as { fact_id?: unknown }).fact_id)} failed closed MES envelope validation: ${detail}`,
      );
    }
    if (!MES_TASK_ID_RE.test(taskId)) {
      throw new EffectiveOutcomeError(
        'INVALID_FACT',
        `durable fact scope.task_id ${JSON.stringify(taskId)} is not a canonical task id (malformed durable entry)`,
      );
    }
    const validatedScope = validated.scope;
    if (validatedScope === undefined) continue;
    // Accepted-output facts must be scope-consistent with the canonical task id
    // before the fact is indexed (a scope-inconsistent predecessor never counts).
    const derivedStage = taskId.slice(0, taskId.indexOf('-'));
    const derivedSlice = taskId.slice(0, taskId.lastIndexOf('-'));
    if (validatedScope.stage_id !== derivedStage || validatedScope.slice_id !== derivedSlice) continue;
    // The producer fact's OWN accepted-Plan generation is recorded as provenance
    // and classified against the CURRENT accepted Plan by the ONE impact owner.
    const planGeneration = factPlanGeneration(validated);
    const producerWorkId = validated.work_id;
    const producerMatch =
      typeof producerWorkId === 'string' ? MES_LANE_WORK_ID_RE.exec(producerWorkId) : null;
    if (producerMatch === null || producerMatch[1] !== derivedStage || producerMatch[2] !== derivedSlice) continue;
    const isAcceptedResult = isExecuteResult(validated);
    const isCompleteTask = validated.fact_kind === 'task' && validated.task_status === DURABLE_ACCEPTED_TASK_STATUS;
    if (!isAcceptedResult && !isCompleteTask) continue;
    const producerWork = workById.get(producerWorkId as string);
    const producerWorkGeneration = producerWork === undefined ? undefined : factPlanGeneration(producerWork);
    // A re-readable producer basis is REQUIRED for the availability proof.
    const producerBasis = isObject(validated.git_basis) ? (validated.git_basis as Record<string, unknown>) : undefined;
    const producerHead =
      producerBasis !== undefined && typeof producerBasis.head === 'string' && /^[0-9a-f]{40}$/.test(producerBasis.head)
        ? producerBasis.head
        : undefined;
    if (producerHead === undefined) continue;
    const worktree =
      producerBasis !== undefined && typeof producerBasis.worktree === 'string' && producerBasis.worktree.length > 0
        ? producerBasis.worktree
        : undefined;

    // (S52-A-T01 / PO-S52-A-01) The producer's OWN branch, read from the SAME
    // durable `git_basis` and extracted exactly like head/worktree. The closed
    // envelope validation above already requires a non-empty branch, so a
    // missing one is a malformed fact: typed fail-closed, never a guessed /
    // placeholder branch (a placeholder would be recorded fake evidence).
    const producerBranch =
      producerBasis !== undefined && typeof producerBasis.branch === 'string' && producerBasis.branch.length > 0
        ? producerBasis.branch
        : undefined;
    if (producerBranch === undefined) {
      throw new EffectiveOutcomeError(
        'INVALID_FACT',
        `durable accepted outcome fact ${JSON.stringify(validated.fact_id)} carries no producer git_basis.branch — the producer Git basis is required to derive the effective outcome's branch (typed fail closed, never a placeholder)`,
      );
    }
    const producedFiles =
      isAcceptedResult && Array.isArray(validated.changed_files)
        ? validated.changed_files.filter(
            (produced): produced is string => typeof produced === 'string' && isCanonicalRootRelativeRef(produced),
          )
        : [];
    // (FM Finding 1) An EXPLICITLY recorded (empty) output set is data about the
    // accepted output — the legal zero-file exception — while an absent field or
    // a bare TASK_COMPLETE task fact never proves zero-file.
    const explicitZeroFileOutput =
      isAcceptedResult && Array.isArray(validated.changed_files) && validated.changed_files.length === 0;
    // Runtime-observed CONTENT anchors, parallel to `producedFiles`. Only a
    // complete, well-formed pair proves a same-lane physical output; absent /
    // mismatched anchors stay unproven. A `null` entry is a legal DELETION.
    let contentDigests: readonly (string | null)[] | undefined;
    if (
      isAcceptedResult &&
      producedFiles.length > 0 &&
      Array.isArray(validated.changed_file_digests) &&
      validated.changed_file_digests.length === producedFiles.length
    ) {
      const mapped: (string | null)[] = [];
      let wellFormed = true;
      for (const digest of validated.changed_file_digests) {
        if (digest === null) {
          mapped.push(null);
        } else if (typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest)) {
          mapped.push(digest);
        } else {
          wellFormed = false;
          break;
        }
      }
      contentDigests = wellFormed ? mapped : undefined;
    }
    const list = byTask.get(taskId) ?? [];
    list.push({
      taskId,
      sliceId: derivedSlice,
      resultFactId: validated.fact_id,
      resultFactKind: isAcceptedResult ? 'result' : 'task',
      workId: producerWorkId as string,
      workFactId: workIdToFactId.get(producerWorkId as string),
      verificationResultRef: planGeneration.verificationResultRef,
      deliveryCycleId: planGeneration.deliveryCycleId,
      producerWorkGeneration,
      planRef: planGeneration.planRef,
      planDigest: planGeneration.planDigest,
      gitHead: producerHead,
      branch: producerBranch,
      worktree,
      producedFiles,
      producedFileDigests: contentDigests,
      explicitZeroFileOutput,
      resultRef: isAcceptedResult && typeof validated.result_ref === 'string' ? validated.result_ref : undefined,
      resultPayloadDigest:
        isAcceptedResult && typeof validated.result_payload_digest === 'string'
          ? validated.result_payload_digest
          : undefined,
      // (S85-A-T01 / E2E-89) The bounded-repair carry binding, read from the
      // SAME durable Result fact (only a `result` fact can carry it — the
      // per-kind closure keeps it off every other kind).
      dispositionRef:
        isAcceptedResult && typeof validated.disposition_ref === 'string' && validated.disposition_ref.length > 0
          ? validated.disposition_ref
          : undefined,
    });
    byTask.set(taskId, list);
  }
  return byTask;
}

/** Build per-lineage Work chains (validated: exactly one acyclic tip each). */
function buildWorkChains(facts: readonly MesFactEnvelope[]): Map<string, WorkChain> {
  const tipCheck = resolveWorkLineageTips(facts);
  if (!tipCheck.ok) {
    throw new EffectiveOutcomeError('AMBIGUOUS_WORK_LINEAGE', tipCheck.error);
  }
  const tipFactIds = new Set(tipCheck.tips.map((fact) => fact.fact_id));
  const chains = new Map<string, WorkChain>();
  for (const fact of facts) {
    if (fact.fact_kind !== 'work') continue;
    const key = workLineageKeyOf(fact);
    if (key === undefined) continue;
    let chain = chains.get(key);
    if (chain === undefined) {
      chain = { byWorkId: new Map(), byFactId: new Map(), tipWorkId: undefined, predecessorWorkId: new Map() };
      chains.set(key, chain);
    }
    chain.byWorkId.set(fact.work_id as string, fact);
    chain.byFactId.set(fact.fact_id, fact);
    if (tipFactIds.has(fact.fact_id)) chain.tipWorkId = fact.work_id as string;
  }
  for (const chain of chains.values()) {
    for (const workFact of chain.byWorkId.values()) {
      const supersedes = workFact.supersedes_work_ref;
      if (typeof supersedes !== 'string' || supersedes.length === 0) continue;
      const pred = chain.byFactId.get(supersedes);
      if (pred !== undefined) {
        chain.predecessorWorkId = new Map([
          ...chain.predecessorWorkId,
          [workFact.work_id as string, pred.work_id as string],
        ]);
      }
    }
  }
  return chains;
}

type TaskResolution =
  | { readonly kind: 'found'; readonly result: IndexedResult; readonly generationCurrent: boolean }
  | { readonly kind: 'ambiguous'; readonly detail: string }
  | { readonly kind: 'unplaced' };

/**
 * (S133-C-T03 / PO-S133-C-04, E2E-111) Which accepted generation of the walk
 * does one reliable Result provably belong to?
 *
 * The verified `verification_result_ref` is the exact generation identity:
 * when a Result names a generation present in the walk, it must agree with
 * that generation's Plan ref / digest / delivery cycle as well — a swapped or
 * misbound verification reference never falls back to digest equality. Two
 * accepted generations may carry the SAME Plan content (ref + digest) while
 * being independently verified generations; they are NEVER merged by digest.
 * Only a `(planRef, planDigest)` pair that is unique in the walk may place a
 * Result whose verification reference names no generation (the legacy /
 * reconstructed-Evidence shape with no verified discriminator).
 */
function attributeResultToGeneration(
  result: IndexedResult,
  generations: readonly PlanGeneration[],
): { readonly kind: 'placed'; readonly generationIndex: number } | { readonly kind: 'unplaced' } {
  if (result.verificationResultRef !== undefined) {
    const named: { readonly generation: PlanGeneration; readonly index: number }[] = [];
    for (const [index, generation] of generations.entries()) {
      if (generation.verificationResultRef === result.verificationResultRef) named.push({ generation, index });
    }
    if (named.length === 1) {
      const match = named[0];
      const generation = match.generation;
      const sameIdentity =
        result.planRef === generation.planRef &&
        result.planDigest === generation.planDigest &&
        (generation.deliveryCycleId === undefined ||
          result.deliveryCycleId === undefined ||
          generation.deliveryCycleId === result.deliveryCycleId);
      // A verified identity whose Plan content / cycle disagrees with that
      // generation cannot be located to a trusted producing generation: it is
      // unplaced (typed unknown at the Task), never silently matched by digest.
      return sameIdentity ? { kind: 'placed', generationIndex: match.index } : { kind: 'unplaced' };
    }
    if (named.length > 1) return { kind: 'unplaced' };
  }
  const workGeneration = result.producerWorkGeneration;
  const workAgreesWithResult =
    workGeneration !== undefined &&
    workGeneration.planRef === result.planRef &&
    workGeneration.planDigest === result.planDigest &&
    workGeneration.deliveryCycleId === result.deliveryCycleId &&
    workGeneration.verificationResultRef === result.verificationResultRef;
  const chainHasVerifiedIdentities = generations.some((generation) => generation.verificationResultRef !== undefined);
  if (chainHasVerifiedIdentities && result.verificationResultRef !== undefined && !workAgreesWithResult) {
    // A Result whose verification reference names NO generation of a verified
    // accepted chain (and does not even agree with its own producer Work) cannot
    // be attributed by digest equality: it is unplaceable, never silently accepted.
    return { kind: 'unplaced' };
  }
  const digestMatches: number[] = [];
  for (const [index, generation] of generations.entries()) {
    if (result.planRef === generation.planRef && result.planDigest === generation.planDigest) digestMatches.push(index);
  }
  if (digestMatches.length === 1) return { kind: 'placed', generationIndex: digestMatches[0] };
  // Same Plan content shared by several accepted generations with no verified
  // discriminator on this Result: NEVER merge them by digest (unplaceable).
  return { kind: 'unplaced' };
}

/** The walk index of one durable accepted binding's generation, if it maps uniquely. */
function generationIndexOfBinding(
  binding: {
    readonly planRef: string | undefined;
    readonly planDigest: string | undefined;
    readonly verificationResultRef: string | undefined;
    readonly deliveryCycleId: string | undefined;
  },
  generations: readonly PlanGeneration[],
): number | undefined {
  if (binding.verificationResultRef !== undefined) {
    for (const [index, generation] of generations.entries()) {
      if (
        generation.verificationResultRef === binding.verificationResultRef &&
        generation.planRef === binding.planRef &&
        generation.planDigest === binding.planDigest &&
        (generation.deliveryCycleId === undefined ||
          binding.deliveryCycleId === undefined ||
          generation.deliveryCycleId === binding.deliveryCycleId)
      ) {
        return index;
      }
    }
  }
  const digestMatches: number[] = [];
  for (const [index, generation] of generations.entries()) {
    if (generation.planRef === binding.planRef && generation.planDigest === binding.planDigest) digestMatches.push(index);
  }
  return digestMatches.length === 1 ? digestMatches[0] : undefined;
}

/**
 * (S85-A-T01 / PO-S85-A-02..05, E2E-89 ③④⑤) Resolve several reliable Result
 * facts of ONE Work attempt through the durable disposition carry relation.
 *
 * `carry` — the unique Result no other carried Result's disposition names is
 * the current effective one; every named Result becomes history.
 * `not-applicable` (no Result carries a `disposition_ref`) — the caller keeps
 * its pre-existing uncarried rule and byte-identical detail.
 * `ambiguous` — B empty / non-unique survivor / a carry edge that names nothing
 * unique: typed fail closed, never array order / newest-wins / Git recency.
 */
function selectCarriedAttemptResult(
  resultFacts: readonly IndexedResult[],
  facts: readonly MesFactEnvelope[],
  uncarriedDetail: string,
): { readonly kind: 'found'; readonly result: IndexedResult } | { readonly kind: 'ambiguous'; readonly detail: string } {
  const carry = resolveAttemptCarryCurrent(
    facts,
    resultFacts.map((r) => ({
      factId: r.resultFactId,
      taskId: r.taskId,
      planRef: r.planRef,
      planDigest: r.planDigest,
      workId: r.workId,
      resultRef: r.resultRef,
      dispositionRef: r.dispositionRef,
    })),
  );
  if (carry.kind === 'ambiguous') return { kind: 'ambiguous', detail: carry.detail };
  if (carry.kind === 'not-applicable') return { kind: 'ambiguous', detail: uncarriedDetail };
  const current = resultFacts.find((r) => r.resultFactId === carry.currentFactId);
  if (current === undefined) {
    return {
      kind: 'ambiguous',
      detail: `the durable disposition carry relation resolved ${JSON.stringify(
        carry.currentFactId,
      )}, which is not one of this Work attempt's reliable Results — typed fail closed`,
    };
  }
  return { kind: 'found', result: current };
}

/**
 * Resolve ONE Task's effective outcome via the generation walk (整改方案 §4.3 / §4.2).
 *
 * (S85-A-T01 / E2E-89 ②③④⑤) Several reliable Results of ONE Work attempt are
 * ordered ONLY by the durable disposition carry relation
 * (`resolveAttemptCarryCurrent`); an uncarried multi-Result attempt keeps its
 * pre-existing typed ambiguity, and the carry relation can never pick a Result
 * by array order, timestamp, `resultId` order or Git recency.
 */
function resolveForTask(
  results: readonly IndexedResult[],
  chains: ReadonlyMap<string, WorkChain>,
  generations: readonly PlanGeneration[],
  facts: readonly MesFactEnvelope[],
): TaskResolution {

  // (S133-C-T03 / PO-S133-C-04, E2E-111) Attribute every reliable Result to the
  // accepted generation it provably belongs to (verified identity first, never
  // digest equality alone). A Result spliced onto a Work of another generation,
  // or one whose verification reference disagrees with the generation it names,
  // cannot be located to a trusted producing generation -> typed fail-closed.
  const placements = new Map<IndexedResult, number>();
  for (const r of results) {
    const attribution = attributeResultToGeneration(r, generations);
    if (attribution.kind !== 'placed') continue;
    const workGeneration = r.producerWorkGeneration;
    if (workGeneration !== undefined) {
      const workGenerationIndex = generationIndexOfBinding(workGeneration, generations);
      if (workGenerationIndex === undefined) {
        return {
          kind: 'ambiguous',
          detail: `durable outcome ${JSON.stringify(r.resultFactId)} cannot locate its producer Work's accepted generation (${JSON.stringify(workGeneration.verificationResultRef ?? workGeneration.planDigest ?? null)}) to a trusted accepted generation of the current walk — typed fail-closed`,
        };
      }
      if (attribution.generationIndex > workGenerationIndex) {
        return {
          kind: 'ambiguous',
          detail: `durable outcome ${JSON.stringify(r.resultFactId)} claims accepted generation ${JSON.stringify(r.verificationResultRef ?? r.planDigest)} that is OLDER than its producer Work's accepted generation ${JSON.stringify(workGeneration.verificationResultRef ?? workGeneration.planDigest)} — an old Result spliced onto a Work of a newer accepted generation cannot be located to a trusted producing generation (typed fail-closed)`,
        };
      }
    }
    placements.set(r, attribution.generationIndex);
  }
  // A bare `TASK_COMPLETE` task fact (`resultFactKind: 'task'`, no Result identity)
  // is NOT the "reliable Result" the generation walk stops at:
  // `.agents/contracts/brain/automation/execution.md#/entities/effective-outcome-currentness`
  // decides on "第一个可唯一证明的可靠 Result", and this module's own contract says
  // "the first generation with a uniquely provable reliable Result wins".  A
  // bare-only generation therefore means "未产出可靠 Result" and may never SHADOW a
  // strictly older generation's real Result (same intent as Case E, one generation
  // apart).  The pre-existing bare-outcome behaviour is preserved byte for byte for
  // a ONE-generation (legacy / no predecessor chain) read; with a predecessor chain
  // present and no reliable Result anywhere, a CURRENT-generation bare acceptance
  // stays unplaced; an OLDER-generation bare acceptance keeps its pre-existing
  // record-gap identity (unprojectable at the adapter, never a fabricated output).
  const legacySingleGeneration = generations.length === 1;
  let bareFallback: IndexedResult | undefined;
  let bareFallbackCurrent = false;
  for (const [generationIndex, gen] of generations.entries()) {
    const genResults = results.filter((r) => placements.get(r) === generationIndex);
    if (genResults.length === 0) continue;
    // Group by Work ATTEMPT (work_id): a durable accepted `result` fact plus its
    // bare TASK_COMPLETE task fact of the SAME attempt are ONE acceptance, not
    // two competing outcomes (the result fact carries the output identity).
    const attempts = new Map<string, IndexedResult[]>();
    for (const r of genResults) {
      const list = attempts.get(r.workId) ?? [];
      list.push(r);
      attempts.set(r.workId, list);
    }

    if (attempts.size === 1) {
      const only = [...attempts.values()][0];
      const resultFacts = only.filter((r) => r.resultFactKind === 'result');
      if (resultFacts.length > 1) {
        const carried = selectCarriedAttemptResult(
          resultFacts,
          facts,
          `multiple reliable Result facts are recorded for the single Work attempt ${only[0].workId} in generation ${gen.planDigest}`,
        );
        return carried.kind === 'found'
          ? { kind: 'found', result: carried.result, generationCurrent: generationIndex === 0 }
          : carried;
      }
      if (resultFacts.length === 1) return { kind: 'found', result: resultFacts[0], generationCurrent: generationIndex === 0 };
      // Bare acceptance only: it is NOT a reliable Result, so the walk always
      // continues to an older generation's real Result. The bare outcome is kept
      // as the pre-existing legacy fallback ONLY for a one-generation read or for
      // an OLDER-generation record gap; a CURRENT-generation bare acceptance may
      // never become the effective output identity by itself.
      if (legacySingleGeneration || generationIndex > 0) {
        bareFallback = only[0];
        bareFallbackCurrent = generationIndex === 0;
      }
      continue;
    }
    // Multiple attempts inside ONE generation: only Work lineage can order them
    // (never array order / newest-wins). Legacy attempts (no chained Work) are
    // compatible candidates ONLY when uniquely provable — coexisting with
    // lineage-bound or other legacy attempts they are ambiguous (Case F).
    const chainKeyOf = (r: IndexedResult): string | undefined => {
      if (r.workFactId === undefined) return undefined;
      for (const [key, chain] of chains) {
        if (chain.byWorkId.has(r.workId)) return key;
      }
      return undefined;
    };
    const attemptsList = [...attempts.entries()];
    const linked = attemptsList.filter(([, list]) => chainKeyOf(list[0]) !== undefined);
    const legacy = attemptsList.filter(([, list]) => chainKeyOf(list[0]) === undefined);
    if (legacy.length > 0) {
      return {
        kind: 'ambiguous',
        detail: `task outcomes in generation ${gen.planDigest} include legacy attempt(s) that the Work lineage cannot uniquely order against lineage-bound attempts`,
      };
    }
    const keys = new Set<string>();
    for (const [, list] of linked) {
      const k = chainKeyOf(list[0]);
      if (k !== undefined) keys.add(k);
    }
    if (keys.size !== 1) {
      return {
        kind: 'ambiguous',
        detail: `task outcomes in generation ${gen.planDigest} belong to multiple Work lineages and cannot be uniquely ordered`,
      };
    }
    const chain = chains.get([...keys][0]);
    if (chain === undefined) {
      return { kind: 'ambiguous', detail: 'task outcomes resolve to an unknown Work lineage chain' };
    }
    // Walk the lineage from the CURRENT attempt (tip) backward: the tip-most
    // attempt that produced a reliable Result wins; an attempt without a Result
    // lets its predecessor's Result continue as effective evidence (Case E). A bare
    // acceptance is never that stopping point: it is only remembered as the legacy
    // fallback (a one-generation read or an OLDER-generation record gap).
    let cursorWorkId: string | undefined = chain.tipWorkId;
    const seen = new Set<string>();
    let found: IndexedResult | undefined;
    let bareAtAttempt: IndexedResult | undefined;
    while (cursorWorkId !== undefined && !seen.has(cursorWorkId)) {
      seen.add(cursorWorkId);
      const atWork = attempts.get(cursorWorkId);
      if (atWork !== undefined) {
        const resultFacts = atWork.filter((r) => r.resultFactKind === 'result');
        if (resultFacts.length > 1) {
          const carried = selectCarriedAttemptResult(
            resultFacts,
            facts,
            `multiple reliable Result facts are recorded for the single Work attempt ${cursorWorkId}`,
          );
          return carried.kind === 'found'
            ? { kind: 'found', result: carried.result, generationCurrent: generationIndex === 0 }
            : carried;
        }
        if (resultFacts.length === 1) {
          found = resultFacts[0];
          break;
        }
        bareAtAttempt ??= atWork[0];
      }
      cursorWorkId = chain.predecessorWorkId.get(cursorWorkId);
    }
    if (found !== undefined) return { kind: 'found', result: found, generationCurrent: generationIndex === 0 };
    if (bareAtAttempt !== undefined) {
      if (legacySingleGeneration || generationIndex > 0) {
        bareFallback = bareAtAttempt;
        bareFallbackCurrent = generationIndex === 0;
      }
      continue;
    }
    return {
      kind: 'ambiguous',
      detail: `the Work lineage tip walk found no reliable Result for generation ${gen.planDigest}`,
    };
  }
  if (bareFallback !== undefined) return { kind: 'found', result: bareFallback, generationCurrent: bareFallbackCurrent };
  return { kind: 'unplaced' };
}

/** Whether the SAME lineage already supersedes this Work attempt (tip = current). */
function isSupersededWorkAttempt(workId: string, chains: ReadonlyMap<string, WorkChain>): boolean {
  for (const chain of chains.values()) {
    if (!chain.byWorkId.has(workId)) continue;
    return chain.tipWorkId !== undefined && chain.tipWorkId !== workId;
  }
  return false; // no lineage evidence (legacy) ⇒ not a superseded attempt
}

function toEffectiveOutcome(
  result: IndexedResult,
  workAttemptSuperseded: boolean,
  generationCurrent: boolean,
): EffectiveOutcome {
  return {
    taskId: result.taskId,
    sliceId: result.sliceId,
    planRef: result.planRef as string,
    planDigest: result.planDigest as string,
    workId: result.workId,
    workFactId: result.workFactId,
    resultFactId: result.resultFactId,
    resultFactKind: result.resultFactKind,
    resultRef: result.resultRef,
    resultPayloadDigest: result.resultPayloadDigest,
    // The ONE dependency-evidence derivation (`resultRef ?? resultFactId`): the
    // durable Result ref of THIS outcome, or a bare task fact's own identity.
    evidenceRefs: [result.resultRef ?? result.resultFactId],
    gitHead: result.gitHead,
    branch: result.branch,
    worktree: result.worktree,
    producedFiles: result.producedFiles,
    producedFileDigests: result.producedFileDigests,
    explicitZeroFileOutput: result.explicitZeroFileOutput,
    workAttemptSuperseded,
    verificationResultRef: result.verificationResultRef,
    generationCurrent,
  };
}

export interface EffectiveResolution {
  readonly perTask: ReadonlyMap<string, TaskEffectiveStatus>;
}

/**
 * The ONE read-side currentness resolution over the durable facts:
 *
 *   durable facts + current binding → per-Task effective outcome (or none /
 *   unknown / ambiguous fail-closed).
 *
 * Per 整改方案 §4.3 the generation walk uses Plan succession (+ the pairwise
 * `impactPrevious` ONLY as the legacy fallback when the durable acceptance
 * chain is unresolvable) and stops at the nearest generation that has a
 * uniquely provable reliable Result; everything older is history-only.
 */
export function resolveEffectiveOutcomes(
  facts: readonly MesFactEnvelope[],
  current: { readonly planRef: string; readonly planDigest: string },
  succession: PlanSuccession,
  impactPrevious?: { readonly planRef: string; readonly planDigest: string },
): EffectiveResolution {
  assertPlanningRelationSource(facts, 'resolveEffectiveOutcomes');
  const workIdToFactId = new Map<string, string>();
  const workById = new Map<string, MesFactEnvelope>();
  for (const fact of facts) {
    if (fact.fact_kind === 'work' && typeof fact.work_id === 'string') {
      workIdToFactId.set(fact.work_id, fact.fact_id);
      workById.set(fact.work_id, fact);
    }
  }
  const byTask = indexReliableResults(facts, workIdToFactId, workById);
  const chains = buildWorkChains(facts);
  const generations: PlanGeneration[] = succession.currentResolved
    ? [...succession.generations]
    : [
        { planRef: current.planRef, planDigest: current.planDigest },
        ...(impactPrevious === undefined ? [] : [impactPrevious]),
      ];
  const perTask = new Map<string, TaskEffectiveStatus>();
  for (const [taskId, results] of byTask) {
    const resolution = resolveForTask(results, chains, generations, facts);
    if (resolution.kind === 'found') {
      const outcome = toEffectiveOutcome(
        resolution.result,
        isSupersededWorkAttempt(resolution.result.workId, chains),
        resolution.generationCurrent,
      );
      perTask.set(taskId, { kind: 'effective', outcome });
    } else if (resolution.kind === 'ambiguous') {
      perTask.set(taskId, { kind: 'ambiguous', detail: resolution.detail });
    } else if (results.length === 0) {
      perTask.set(taskId, { kind: 'none' });
    } else {
      // Reliable results exist but none can be placed in the generation walk —
      // typed unknown (never an automatic redo).
      perTask.set(taskId, { kind: 'unknown' });
    }
  }
  return { perTask };
}

export { factPlanGeneration };