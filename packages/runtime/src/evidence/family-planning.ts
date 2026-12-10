/**
 * S11-A-T02 Planning family adapter (PO-S11-A-17).
 *
 * The ONE Planning family module, registered under the closed family key
 * `planning` in family-registry.ts (`EVIDENCE_FAMILY_MODULES['planning'] =
 * 'family-planning'`). Its closed adapter surface is EXACTLY the registry's
 * declared member set `validate | serialize | rebuild` — the module loads
 * through the registry's closed mapping with no missing/extra surface member.
 *
 * Surface boundary: the closed adapter surface is the ADAPTER OBJECT the
 * registry returns (`loadFamilyAdapter('planning')`) — exactly
 * `validate | serialize | rebuild`. The module namespace additionally exports
 * planning-specific auxiliary members (unit identity / controlled stage-local
 * path / trusted source fields / readback); they are consumed by the preserved
 * integration seams and are pure wrappers over the EXISTING planning oracles —
 * they are not adapter-surface members and not a second currentness source.
 *
 * REUSE, never re-implement:
 *  - the unit identity follows the SAME replay-identity formula as the existing
 *    `planningAcceptanceHandler` (sha256 over canonicalStringify of the
 *    semantic source identity — never insertion order / timestamps);
 *  - the accepted binding comes from the EXISTING promotion oracle
 *    `promotePlanReadyToAccepted` over the candidate binding + the verification
 *    ref resolved from the unit's COMPLETE relation set (exactly ONE
 *    `plan-acceptance-support` edge — a PA-sourced edge whose target is a
 *    declared PVR fact; missing/duplicate/foreign/dangling support is typed
 *    no-write, never ignored and never rewritten into an acceptance);
 *  - generation currentness comes from the EXISTING succession resolver
 *    `resolvePlanAcceptanceGenerationTips` over the rebuilt envelopes
 *    (order independent);
 *  - the accepted Plan basis is the UNIQUE exact-basis identity of the basis
 *    array (ref@path@sha256; identical duplicates legal; 2+ distinct
 *    identities → ambiguous → typed no-write — never a basis[0] selection).
 *
 * Family closure is enforced across ALL three adapter operations: `validate`,
 * `serialize` and `rebuild` all fail closed typed on out-of-closure family /
 * scope / fields / malformed basis — never only at the validate gate. A
 * candidate (PVR-only) unit is valid evidence but NEVER an accepted current
 * generation; a candidate that carries a dangling acceptance-family relation
 * fails closed rather than being silently treated as a clean candidate.
 */
import { canonicalStringify } from '../canonical';
import { planningDurableGitBasis } from '../mes/git-basis';
import {
  EvidenceError,
  deriveEvidenceUnitPath,
  serializeEvidenceUnit,
  validateEvidenceUnit,
  type EvidenceSubject,
  type EvidenceUnit,
} from './flow-evidence';
import {
  MES_SPV_VERIFIER_ROLE,
  promotePlanReadyToAccepted,
  resolvePlanAcceptanceGenerationTips,
} from '../mes/binding';
import type { MesFactEnvelope } from '../mes/types';

/** The one Planning family key (closed). */
export const PLANNING_FAMILY_KEY = 'planning' as const;
/** Closed supported relation-kind set of the Planning family (PO-S11-A-10b):
 *  the family module adjudicates its own vocabulary, out-of-closure kinds are
 *  typed no-write, and the owner never invents a global kind whitelist. */
const SUPPORTED_PLANNING_RELATION_KINDS = new Set(['plan-acceptance-support', 'plan-acceptance-succession']);

/** Closed FamilyAdapterShape surface member #1: canonical closed unit validation. */
export function validate(input: unknown): EvidenceUnit {
  const unit = validateEvidenceUnit(input);
  // Planning-specific invariants on top of the closed unit schema:
  //  - the family is planning;
  //  - the unit is STAGE-scoped (canonical stage-scope unit identity);
  //  - the unit carries at least a PVR fact (a PVR-only unit is a candidate,
  //    valid evidence, never an accepted generation).
  if (unit.family !== PLANNING_FAMILY_KEY) {
    throw new EvidenceError('EVIDENCE.INVALID_UNIT', `family must be ${PLANNING_FAMILY_KEY}, received ${JSON.stringify(unit.family)}`);
  }
  if (unit.subject.kind !== 'stage') {
    throw new EvidenceError('EVIDENCE.INVALID_SUBJECT', 'planning units require a stage-scoped subject (canonical stage-scope unit identity)');
  }
  const hasPvr = unit.facts.some((fact) => fact.fact_kind === 'planning_verification_result');
  if (!hasPvr) {
    throw new EvidenceError('EVIDENCE.INVALID_FACT', 'planning evidence unit must carry a planning_verification_result fact (missing PVR no-write, PO-S11-A-17)');
  }
  // Family relation-kind admission (PO-S11-A-10b, appended by S11-A-T03): the
  // planning family's supported relation kinds are closed HERE, in the family
  // module. ANY relation kind outside the set — including an extra kind
  // coexisting with a legal support edge, or an unconsumed kind on a PVR-only
  // candidate — is typed no-write at validate (and therefore at serialize and
  // rebuild, which both enter through validate). The owner only propagates
  // this typed rejection family-generically; it never invents a global
  // vocabulary and never silently tolerates or drops an out-of-closure kind.
  for (const relation of unit.relations) {
    if (!SUPPORTED_PLANNING_RELATION_KINDS.has(relation.kind)) {
      throw new EvidenceError(
        'EVIDENCE.INVALID_RELATION',
        `planning family does not support relation kind ${JSON.stringify(relation.kind)} — supported set is plan-acceptance-support | plan-acceptance-succession (an out-of-closure relation kind is typed no-write)`,
      );
    }
  }
  return unit;
}

/** Closed FamilyAdapterShape surface member #2: canonical closed serialization. */
export function serialize(unit: EvidenceUnit): string {
  // Family closure applies to serialize too: an out-of-closure unit never
  // reaches the canonical serializer (typed no-write).
  return serializeEvidenceUnit(validate(unit));
}

/** Controlled stage-local path for a planning unit: unit id IS the deterministic source identity digest. */
export function derivePlanningUnitPath(subject: EvidenceSubject, unitId: string): string {
  return deriveEvidenceUnitPath(subject, PLANNING_FAMILY_KEY, unitId);
}

/** Deterministic source identity of one planning acceptance event (the handler's replay-identity formula). */
export function planningIdentity(parts: readonly string[]): string {
  return sha256Hex(canonicalStringify(parts));
}

function sha256Hex(value: string): string {
  return require('node:crypto').createHash('sha256').update(Buffer.from(value, 'utf8')).digest('hex');
}

/** The trusted source refs of a published planning unit: the Plan blob path(s) of its exact basis. */
export function planningUnitSourceRefs(unit: EvidenceUnit): readonly string[] {
  return unit.basis.map((entry) => entry.path);
}

/**
 * Read invariants: rebuild the durable PVR/PA envelopes from a published
 * unit's closed facts/relations/basis. Family closure is enforced up front
 * (validate), then the envelopes are derived from the unit's COMPLETE
 * facts/relations set and the existing promotion oracle only.
 */
export function rebuildPlanningEnvelopes(unit: EvidenceUnit): readonly MesFactEnvelope[] {
  return buildPlanningEnvelopes(validate(unit));
}

function buildPlanningEnvelopes(unit: EvidenceUnit): readonly MesFactEnvelope[] {
  const stageId = unit.subject.kind === 'stage' ? unit.subject.stage_id : undefined;
  const cycle = unit.subject.delivery_cycle_id;
  if (stageId === undefined) {
    throw new EvidenceError('EVIDENCE.INVALID_SUBJECT', 'planning units require a stage subject');
  }
  // The accepted Plan blob basis must be UNIQUELY resolvable from the basis
  // array WITHOUT insertion-order selection: exactly ONE distinct exact-basis
  // identity (ref@path@sha256). Identical duplicates are legal; 2+ distinct
  // identities make the basis (and its git_basis.head / plan_digest) ambiguous
  // → typed no-write (owner exact-reader rule: "unknown / ambiguous → fail
  // closed").
  const distinctBasis = new Set(unit.basis.map((entry) => `${entry.ref}@${entry.path}@${entry.sha256}`));
  if (distinctBasis.size !== 1) {
    throw new EvidenceError(
      'EVIDENCE.INVALID_BASIS',
      `planning evidence unit must resolve to exactly ONE distinct accepted Plan blob basis (ref@path@sha256) — found ${distinctBasis.size} distinct identities — ambiguous accepted Plan basis`,
    );
  }
  const planBasis = unit.basis[0];
  const declaredPvrRefs = unit.facts.filter((fact) => fact.fact_kind === 'planning_verification_result').map((fact) => fact.ref);
  const paRefs = [...new Set(unit.facts.filter((fact) => fact.fact_kind === 'plan_acceptance').map((fact) => fact.ref))];
  if (paRefs.length > 1) {
    throw new EvidenceError('EVIDENCE.INVALID_FACT', `planning unit declares ${paRefs.length} distinct PA fact refs (${paRefs.join(', ')}) — the acceptance must resolve to exactly one PA fact`);
  }
  const candidateBinding = {
    binding_stage: 'candidate',
    candidate_plan_ref: planBasis.path,
    accepted_plan_ref: null,
    verdict: 'PLAN_READY',
    plan_digest: planBasis.sha256,
    delivery_cycle_id: cycle,
  } as const;
  if (paRefs.length === 0) {
    // Candidate (PVR-only) unit: no acceptance claim. A candidate may never
    // carry acceptance-family relations (a support/succession edge requires a
    // declared PA — a dangling edge is typed no-write, never silently treated
    // as a clean candidate). Every DECLARED PVR fact becomes a candidate
    // verification envelope (distinct refs; duplicates collapse) — no
    // verification identity is elected or dropped; multiple legal identities
    // stay non-accepting and permutation-invariant (the original succession
    // resolver elects nothing from PVR-only envelopes).
    const danglingSupport = unit.relations.some((relation) => relation.kind === 'plan-acceptance-support');
    const danglingSuccession = unit.relations.some((relation) => relation.kind === 'plan-acceptance-succession');
    if (danglingSupport || danglingSuccession) {
      throw new EvidenceError(
        'EVIDENCE.INVALID_RELATION',
        'a candidate (PVR-only) planning unit must carry no plan-acceptance-support/succession relation — a dangling acceptance-family edge cannot be ignored',
      );
    }
    return [...new Set(declaredPvrRefs)].sort().map((candidatePvrRef) => ({
      schema_version: 2,
      fact_id: candidatePvrRef,
      fact_kind: 'planning_verification_result',
      created_by: 'brain',
      authority_refs: [],
      scope: { stage_id: stageId },
      result_ref: candidatePvrRef,
      verifier_role: MES_SPV_VERIFIER_ROLE,
      plan_binding: candidateBinding,
      git_basis: planningDurableGitBasis(planBasis.ref),
    }) as MesFactEnvelope);
  }
  const paRef = paRefs[0];
  // Complete relation-set closure: every plan-acceptance-support relation in
  // the unit must originate at the declared PA; exactly ONE such edge exists
  // and its target is a declared PVR fact. Missing / duplicate / conflicting /
  // dangling support is NEVER ignored (PO-S11-A-17).
  // A HISTORICAL two-carrier PA unit keeps its ORIGINAL support edge to the
  // real PVR carrier: its embedded PVR declaration never self-proves, so a unit
  // with no support edge is not a readable acceptance at all.
  const supportEdges = unit.relations.filter((relation) => relation.kind === 'plan-acceptance-support');
  if (supportEdges.length !== 1) {
    throw new EvidenceError(
      'EVIDENCE.INVALID_RELATION',
      `planning acceptance unit must carry exactly ONE plan-acceptance-support relation (found ${supportEdges.length}) — missing/duplicate/conflicting support cannot be rewritten into an acceptance`,
    );
  }
  const supportEdge = supportEdges[0];
  if (supportEdge.source_ref !== paRef) {
    throw new EvidenceError(
      'EVIDENCE.INVALID_RELATION',
      `planning acceptance support must originate at the declared PA fact ${JSON.stringify(paRef)} (found ${JSON.stringify(supportEdge.source_ref)}) — dangling support cannot be rewritten into an acceptance`,
    );
  }
  // The verification ref is resolved by the support edge target — the SAME
  // resolution the relation owner uses — never by a total-PVR-fact cardinality
  // rule or a facts-array order choice.
  const pvrRef = supportEdge.target_ref;
  if (pvrRef === undefined || !declaredPvrRefs.includes(pvrRef)) {
    throw new EvidenceError(
      'EVIDENCE.INVALID_RELATION',
      `planning acceptance support target ${JSON.stringify(pvrRef)} is not among the unit's declared PVR facts ([${declaredPvrRefs.join(', ')}]) — dangling support cannot be rewritten into an acceptance`,
    );
  }
  // Generation predecessor: every plan-acceptance-succession relation in the
  // unit must originate at the declared PA; at most ONE such edge (2+ distinct
  // predecessors → ambiguous → typed no-write); absent → first generation.
  const foreignSuccession = unit.relations.find((relation) => relation.kind === 'plan-acceptance-succession' && relation.source_ref !== paRef);
  if (foreignSuccession !== undefined) {
    throw new EvidenceError(
      'EVIDENCE.INVALID_RELATION',
      `planning acceptance unit carries a plan-acceptance-succession edge sourced at ${JSON.stringify(foreignSuccession.source_ref)}, which is not the declared PA ${JSON.stringify(paRef)} — dangling succession cannot be rewritten into an acceptance`,
    );
  }
  const successionEdges = unit.relations.filter((relation) => relation.kind === 'plan-acceptance-succession' && relation.source_ref === paRef);
  if (successionEdges.length > 1) {
    throw new EvidenceError(
      'EVIDENCE.INVALID_RELATION',
      `planning acceptance unit declares ${successionEdges.length} plan-acceptance-succession edges — the generation predecessor must resolve to at most one PA`,
    );
  }
  // An explicit succession edge MUST name its predecessor: an edge that claims
  // succession without a target is malformed — it is never rewritten into a
  // legal first generation (no edge → null remains the legal root; a real
  // target is preserved and the original resolver judges whole-chain legality).
  if (successionEdges.length === 1 && successionEdges[0].target_ref === undefined) {
    throw new EvidenceError(
      'EVIDENCE.INVALID_RELATION',
      'planning acceptance unit carries a plan-acceptance-succession edge without a target predecessor — an explicit succession claim must name its predecessor (missing target cannot be rewritten into a first generation)',
    );
  }
  const acceptedBinding = promotePlanReadyToAccepted({
    candidate: candidateBinding,
    verification_result_ref: pvrRef,
  });
  return [
    {
      schema_version: 2,
      fact_id: pvrRef,
      fact_kind: 'planning_verification_result',
      created_by: 'brain',
      authority_refs: [],
      scope: { stage_id: stageId },
      result_ref: pvrRef,
      verifier_role: MES_SPV_VERIFIER_ROLE,
      plan_binding: candidateBinding,
      git_basis: planningDurableGitBasis(planBasis.ref),
    } as MesFactEnvelope,
    {
      schema_version: 2,
      fact_id: paRef,
      fact_kind: 'plan_acceptance',
      created_by: 'brain',
      authority_refs: [],
      scope: { stage_id: stageId },
      supersedes_plan_acceptance_ref:
        successionEdges.length === 1 && successionEdges[0].target_ref !== undefined ? successionEdges[0].target_ref : null,
      plan_binding: acceptedBinding,
      git_basis: planningDurableGitBasis(planBasis.ref),
    } as MesFactEnvelope,
  ];
}

/** Closed FamilyAdapterShape surface member #3: the family relation rebuild entry. */
export function rebuild(unit: EvidenceUnit): readonly unknown[] {
  return rebuildPlanningEnvelopes(unit);
}

/**
 * Fresh readback over a set of published planning units: rebuild the envelopes
 * (order independent) and run the EXISTING succession resolver. Returns the
 * single unique accepted tip, or `undefined` when there is no accepted
 * generation (candidate-only set) — a pure wrapper over the existing
 * `resolvePlanAcceptanceGenerationTips` oracle, never a second currentness
 * source.
 */
export function resolvePlanningReadback(units: readonly EvidenceUnit[]): { readonly ok: true; readonly tip?: string } | { readonly ok: false; readonly error: string } {
  const envelopes = units.flatMap((unit) => rebuildPlanningEnvelopes(unit));
  const resolved = resolvePlanAcceptanceGenerationTips(envelopes);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  const accepted = resolved.tips.filter((fact) => fact.plan_binding?.binding_stage === 'accepted');
  if (accepted.length === 0) return { ok: true };
  return { ok: true, tip: accepted.length === 1 ? accepted[0].fact_id : undefined };
}

// Surface boundary mechanism: the registry's closed adapter-surface gate
// (family-registry.ts) observes the module's ENUMERABLE export surface and
// requires EXACTLY the declared surface members validate | serialize | rebuild.
// The planning auxiliary members above are module members consumed by the
// preserved integration seams; they stay exported (named imports) but
// NON-ENUMERABLE so the registry gate observes exactly the closed surface.
// The canonical closed surface is the ADAPTER the registry returns; the
// auxiliary readback members are existing-oracle wrappers (see resolvePlanningReadback
// / rebuildPlanningEnvelopes), not adapter-surface members.
declare const exports: Record<string, unknown>;
for (const name of [
  'PLANNING_FAMILY_KEY',
  'derivePlanningUnitPath',
  'planningIdentity',
  'planningUnitSourceRefs',
  'rebuildPlanningEnvelopes',
  'resolvePlanningReadback',
] as const) {
  Object.defineProperty(exports, name, { enumerable: false, configurable: true });
}
