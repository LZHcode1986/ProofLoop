/**
 * S12-A-T03 HUMAN_REQUIRED family adapter (PO-S12-A-05 / PO-S12-A-06).
 *
 * The ONE HUMAN_REQUIRED family module, registered under the closed family key
 * `human-required` in family-registry.ts (`EVIDENCE_FAMILY_MODULES['human-
 * required'] = 'family-human-required'`). Its closed adapter surface is EXACTLY
 * the registry's declared member set `validate | serialize | rebuild` — the
 * module loads through the registry's closed mapping with no missing/extra
 * surface member.
 *
 * Unit identity: family `human-required` + a STAGE-scoped subject (canonical
 * stage id + opaque delivery cycle). The unit's closed `facts` / `relations`
 * declare the durable HR closure; its `basis` is the Plan blob the resolution
 * runs against:
 *
 *   - `human_required_resolution` — the durable Finding-level closure fact;
 *   - `hr-source-finding` (resolution → Finding fact id) — `source_finding_ref`;
 *   - `hr-source-disposition` (resolution → disposition fact id) —
 *     `source_disposition_ref`;
 *   - RESUME: exactly one `planning_verification_result` (the ORIGIN
 *     generation's PVR) — no Plan target, the resolution itself is the closure
 *     evidence and binds the origin accepted generation;
 *   - REPLAN: exactly one `planning_verification_result` (fresh PVR) + exactly
 *     one `plan_acceptance` (fresh PA) + `plan-acceptance-support`
 *     (fresh PA → fresh PVR) + `plan-acceptance-succession`
 *     (fresh PA → pre-transaction origin PA) + `hr-plan-target`
 *     (resolution → the unit's OWN fresh PA).
 *
 * REUSE, never re-implement:
 *   - the accepted binding comes from the EXISTING promotion oracle
 *     `promotePlanReadyToAccepted` over the unit's Plan basis + the declared
 *     verification ref (exactly ONE distinct exact-basis identity; 2+ distinct
 *     identities → ambiguous → typed no-write);
 *   - the resolution's legality (exact source refs, historically-valid
 *     qualifying origin, same-Stage / same-cycle, REPLAN target freshness /
 *     binding equality / structural legality, one-outcome conflict closure) is
 *     judged by the EXISTING `resolveHumanRequiredResolutionLegalityError`
 *     owner; the open/closed condition projection is the EXISTING
 *     `resolveHumanRequiredConditions` owner — never a second HR algorithm.
 *
 * The REPLAN target is ATOMIC to the unit: `resolution_plan_acceptance_ref`
 * must exact-point at the unit's OWN declared fresh PA — a pre-existing /
 * unrelated PA can never serve as the target. RESUME rebuilds ONLY the
 * resolution (no new accepted generation).
 *
 * Family closure is enforced across ALL three adapter operations: `validate`,
 * `serialize` and `rebuild` all fail closed typed on out-of-closure family /
 * scope / field / fact / relation kind — never only at the validate gate.
 */
import { MES_SPV_VERIFIER_ROLE, promotePlanReadyToAccepted } from '../mes/binding';
import { planningDurableGitBasis } from '../mes/git-basis';
import {
  EvidenceError,
  serializeEvidenceUnit,
  validateEvidenceUnit,
  type EvidenceErrorCode,
  type EvidenceUnit,
} from './flow-evidence';
import type { MesFactEnvelope } from '../mes/types';

/** The one HUMAN_REQUIRED family key (closed). */
const HUMAN_REQUIRED_FAMILY_KEY = 'human-required';

/** Closed supported relation-kind set of the HUMAN_REQUIRED family. */
const SUPPORTED_HR_RELATION_KINDS = new Set([
  'hr-source-finding',
  'hr-source-disposition',
  'hr-plan-target',
  'plan-acceptance-support',
  'plan-acceptance-succession',
]);

/** Closed supported durable fact-kind set of the HUMAN_REQUIRED family. */
const SUPPORTED_HR_FACT_KINDS = new Set(['human_required_resolution', 'planning_verification_result', 'plan_acceptance']);

function fail(code: EvidenceErrorCode, message: string): never {
  throw new EvidenceError(code, message);
}

/** Closed FamilyAdapterShape surface member #1: canonical closed unit validation. */
export function validate(input: unknown): EvidenceUnit {
  const unit = validateEvidenceUnit(input);
  if (unit.family !== HUMAN_REQUIRED_FAMILY_KEY) {
    fail('EVIDENCE.INVALID_UNIT', `family must be ${HUMAN_REQUIRED_FAMILY_KEY}, received ${JSON.stringify(unit.family)}`);
  }
  if (unit.subject.kind !== 'stage') {
    fail('EVIDENCE.INVALID_SUBJECT', 'human-required units require a stage-scoped subject (canonical stage-scope unit identity)');
  }
  for (const relation of unit.relations) {
    if (!SUPPORTED_HR_RELATION_KINDS.has(relation.kind)) {
      fail(
        'EVIDENCE.INVALID_RELATION',
        `human-required family does not support relation kind ${JSON.stringify(relation.kind)} — supported set is hr-source-finding | hr-source-disposition | hr-plan-target | plan-acceptance-support | plan-acceptance-succession (an out-of-closure relation kind is typed no-write)`,
      );
    }
  }
  const foreignFacts = unit.facts.filter((fact) => !SUPPORTED_HR_FACT_KINDS.has(fact.fact_kind));
  if (foreignFacts.length > 0) {
    fail(
      'EVIDENCE.INVALID_FACT',
      `human-required family does not support fact kind ${JSON.stringify(foreignFacts[0].fact_kind)} — supported set is human_required_resolution | planning_verification_result | plan_acceptance (an out-of-closure fact kind is typed no-write)`,
    );
  }
  const resolutionFacts = unit.facts.filter((fact) => fact.fact_kind === 'human_required_resolution');
  if (resolutionFacts.length !== 1) {
    fail('EVIDENCE.INVALID_FACT', `human-required unit must declare exactly ONE human_required_resolution fact (found ${resolutionFacts.length})`);
  }
  const resolutionRef = resolutionFacts[0].ref;
  // Exactly one exact source Finding edge + one exact qualifying disposition edge.
  const sourceFinding = unit.relations.filter((relation) => relation.kind === 'hr-source-finding');
  const sourceDisposition = unit.relations.filter((relation) => relation.kind === 'hr-source-disposition');
  if (sourceFinding.length !== 1 || sourceFinding[0].source_ref !== resolutionRef || sourceFinding[0].target_ref === undefined) {
    fail('EVIDENCE.INVALID_RELATION', 'human-required unit must carry exactly ONE hr-source-finding relation from the resolution to its exact source Finding fact id');
  }
  if (sourceDisposition.length !== 1 || sourceDisposition[0].source_ref !== resolutionRef || sourceDisposition[0].target_ref === undefined) {
    fail('EVIDENCE.INVALID_RELATION', 'human-required unit must carry exactly ONE hr-source-disposition relation from the resolution to its exact qualifying origin disposition fact id');
  }

  const pvrFacts = unit.facts.filter((fact) => fact.fact_kind === 'planning_verification_result');
  const paFacts = unit.facts.filter((fact) => fact.fact_kind === 'plan_acceptance');
  const planTargets = unit.relations.filter((relation) => relation.kind === 'hr-plan-target');
  const supports = unit.relations.filter((relation) => relation.kind === 'plan-acceptance-support');
  const successions = unit.relations.filter((relation) => relation.kind === 'plan-acceptance-succession');
  // A REPLAN-shaped unit (fresh PA target) and a RESUME-shaped unit (origin PVR
  // only) are mutually exclusive closed shapes; a half-shape is typed no-write.
  const replanSignal = planTargets.length > 0 || paFacts.length > 0 || supports.length > 0 || successions.length > 0;
  if (!replanSignal) {
    // RESUME: exactly ONE origin PVR, no Plan target / accepted generation.
    if (pvrFacts.length !== 1) {
      fail('EVIDENCE.INVALID_FACT', `a RESUME human-required unit must declare exactly ONE origin planning_verification_result fact (found ${pvrFacts.length})`);
    }
    return unit;
  }
  // REPLAN: exactly ONE hr-plan-target, ONE fresh PA, ONE fresh PVR, ONE
  // support edge and ONE succession edge; the target is the unit's OWN fresh PA.
  if (planTargets.length !== 1 || paFacts.length !== 1 || pvrFacts.length !== 1 || supports.length !== 1 || successions.length !== 1) {
    fail(
      'EVIDENCE.INVALID_RELATION',
      `a REPLAN human-required unit must declare exactly ONE hr-plan-target / fresh plan_acceptance / fresh planning_verification_result / plan-acceptance-support / plan-acceptance-succession (found ${planTargets.length} target / ${paFacts.length} PA / ${pvrFacts.length} PVR / ${supports.length} support / ${successions.length} succession)`,
    );
  }
  const freshPaRef = paFacts[0].ref;
  const freshPvrRef = pvrFacts[0].ref;
  if (planTargets[0].source_ref !== resolutionRef || planTargets[0].target_ref !== freshPaRef) {
    fail(
      'EVIDENCE.INVALID_RELATION',
      'REPLAN resolution_plan_acceptance_ref must exact-point at the unit\'s OWN declared fresh plan_acceptance fact — a pre-existing / unrelated PA can never serve as the REPLAN target',
    );
  }
  if (supports[0].source_ref !== freshPaRef || supports[0].target_ref !== freshPvrRef) {
    fail('EVIDENCE.INVALID_RELATION', 'REPLAN plan-acceptance-support must originate at the fresh PA and target the fresh PVR');
  }
  if (successions[0].source_ref !== freshPaRef || successions[0].target_ref === undefined) {
    fail('EVIDENCE.INVALID_RELATION', 'REPLAN plan-acceptance-succession must originate at the fresh PA and name its pre-transaction origin PA');
  }
  return unit;
}

/** Closed FamilyAdapterShape surface member #2: canonical closed serialization. */
export function serialize(unit: EvidenceUnit): string {
  // Family closure applies to serialize too: an out-of-closure unit never
  // reaches the canonical serializer (typed no-write).
  return serializeEvidenceUnit(validate(unit));
}

/** Closed FamilyAdapterShape surface member #3: the family relation rebuild entry. */
export function rebuild(unit: EvidenceUnit): readonly unknown[] {
  return buildHumanRequiredEnvelopes(validate(unit));
}

function buildHumanRequiredEnvelopes(unit: EvidenceUnit): readonly MesFactEnvelope[] {
  const stageId = unit.subject.kind === 'stage' ? unit.subject.stage_id : undefined;
  if (stageId === undefined) {
    fail('EVIDENCE.INVALID_SUBJECT', 'human-required units require a stage subject');
  }
  const cycle = unit.subject.delivery_cycle_id;
  // The Plan basis must be UNIQUELY resolvable from the basis array WITHOUT
  // insertion-order selection: exactly ONE distinct exact-basis identity
  // (ref@path@sha256). Identical duplicates are legal; 2+ distinct identities
  // make the Plan basis ambiguous → typed no-write.
  const distinctBasis = new Set(unit.basis.map((entry) => `${entry.ref}@${entry.path}@${entry.sha256}`));
  if (distinctBasis.size !== 1) {
    fail(
      'EVIDENCE.INVALID_BASIS',
      `human-required evidence unit must resolve to exactly ONE distinct Plan blob basis (ref@path@sha256) — found ${distinctBasis.size} distinct identities — ambiguous Plan basis`,
    );
  }
  const planBasis = unit.basis[0];
  // (S79-A-T01 / PO-S79-A-07) PLANNING durable facts (the fresh REPLAN PVR/PA)
  // are HEAD-ONLY; the non-Planning resolution keeps its COMPLETE basis.
  const planningGitBasis = planningDurableGitBasis(planBasis.ref);
  const gitBasis = { head: planBasis.ref, branch: 'HEAD', worktree: '.' } as const;
  const resolutionFact = unit.facts.find((fact) => fact.fact_kind === 'human_required_resolution')!;
  const sourceFindingRef = unit.relations.find((relation) => relation.kind === 'hr-source-finding')!.target_ref!;
  const sourceDispositionRef = unit.relations.find((relation) => relation.kind === 'hr-source-disposition')!.target_ref!;

  const candidate = {
    binding_stage: 'candidate' as const,
    candidate_plan_ref: planBasis.path,
    accepted_plan_ref: null,
    verdict: 'PLAN_READY' as const,
    plan_digest: planBasis.sha256,
    delivery_cycle_id: cycle,
  };

  const planTarget = unit.relations.find((relation) => relation.kind === 'hr-plan-target');
  if (planTarget === undefined) {
    // RESUME: the resolution itself is the closure evidence — it binds the
    // EXACT origin accepted generation of the source disposition (no new Plan
    // target, no rebind to a successor generation).
    const originPvrRef = unit.facts.find((fact) => fact.fact_kind === 'planning_verification_result')!.ref;
    const originBinding = promotePlanReadyToAccepted({ candidate, verification_result_ref: originPvrRef });
    const resolutionEnvelope: MesFactEnvelope = {
      schema_version: 2,
      fact_id: resolutionFact.ref,
      fact_kind: 'human_required_resolution',
      created_by: 'brain',
      authority_refs: [],
      scope: { stage_id: stageId },
      plan_binding: originBinding,
      git_basis: gitBasis,
      source_finding_ref: sourceFindingRef,
      source_disposition_ref: sourceDispositionRef,
      resolution_kind: 'RESUME',
    } as MesFactEnvelope;
    return [resolutionEnvelope];
  }

  // REPLAN: materialize a FRESH PVR + FRESH PA (reusing the EXISTING promotion
  // oracle) and attach the resolution whose resolution_plan_acceptance_ref
  // exact-points at that fresh PA — the atomic same-event causal rule.
  const freshPvrRef = unit.facts.find((fact) => fact.fact_kind === 'planning_verification_result')!.ref;
  const freshPaRef = unit.facts.find((fact) => fact.fact_kind === 'plan_acceptance')!.ref;
  const freshPaBinding = promotePlanReadyToAccepted({ candidate, verification_result_ref: freshPvrRef });
  const successionTarget = unit.relations.find((relation) => relation.kind === 'plan-acceptance-succession')!.target_ref!;
  const freshPvrEnvelope: MesFactEnvelope = {
    schema_version: 2,
    fact_id: freshPvrRef,
    fact_kind: 'planning_verification_result',
    created_by: 'brain',
    authority_refs: [],
    scope: { stage_id: stageId },
    result_ref: freshPvrRef,
    verifier_role: MES_SPV_VERIFIER_ROLE,
    plan_binding: candidate,
    git_basis: planningGitBasis,
  } as MesFactEnvelope;
  const freshPaEnvelope: MesFactEnvelope = {
    schema_version: 2,
    fact_id: freshPaRef,
    fact_kind: 'plan_acceptance',
    created_by: 'brain',
    authority_refs: [],
    scope: { stage_id: stageId },
    plan_binding: freshPaBinding,
    supersedes_plan_acceptance_ref: successionTarget,
    git_basis: planningGitBasis,
  } as MesFactEnvelope;
  const resolutionEnvelope: MesFactEnvelope = {
    schema_version: 2,
    fact_id: resolutionFact.ref,
    fact_kind: 'human_required_resolution',
    created_by: 'brain',
    authority_refs: [],
    scope: { stage_id: stageId },
    plan_binding: freshPaBinding,
    git_basis: gitBasis,
    source_finding_ref: sourceFindingRef,
    source_disposition_ref: sourceDispositionRef,
    resolution_kind: 'REPLAN',
    resolution_plan_acceptance_ref: freshPaRef,
  } as MesFactEnvelope;
  // The full legality closure (exact source refs, qualifying origin, target
  // freshness / binding equality, one-outcome conflict closure) is judged by
  // the EXISTING HR legality oracle over the merged durable set — the adapter
  // never re-implements it. The unit's OWN atomic same-target + fresh PVR/PA
  // structure is already enforced by `validate`.
  return [freshPvrEnvelope, freshPaEnvelope, resolutionEnvelope];
}
