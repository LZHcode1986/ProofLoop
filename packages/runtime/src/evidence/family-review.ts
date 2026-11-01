/**
 * S12-A-T01 Review family adapter (PO-S12-A-01 / PO-S12-A-02).
 *
 * The ONE Review family module, registered under the closed family key
 * `review` in family-registry.ts (`EVIDENCE_FAMILY_MODULES.review =
 * 'family-review'`). Its closed adapter surface is EXACTLY the registry's
 * declared member set `validate | serialize | rebuild` — the module loads
 * through the registry's closed mapping with no missing/extra surface member.
 *
 * Unit identity: family `review` + a STAGE-scoped subject (canonical stage id
 * + opaque delivery cycle). The unit's closed `facts` declare the durable
 * Review outputs, its closed `relations` declare the family's typed relation
 * edges, and its `basis` is the accepted Plan blob the Review ran against:
 *
 *   - `result`          — the Review-owned durable result fact identity;
 *   - `stage` (PASS)    — the accepted-stage support fact identity;
 *   - `finding` (non-PASS) — the Review-owned durable Finding fact identity;
 *   - `review-verification-support` (result → PVR) — the accepted generation's
 *     PLAN_READY verification ref the Review ran under;
 *   - `review-result-support` (stage → result) — the accepted-stage support
 *     edge (PASS only);
 *   - `review-finding-evidence` (finding → reviewer evidence ref) — the
 *     ORDERED, non-empty reviewer evidence refs (non-PASS only; declaration
 *     order is the durable order).
 *
 * REUSE, never re-implement:
 *   - the accepted binding comes from the EXISTING promotion oracle
 *     `promotePlanReadyToAccepted` over the unit's Plan basis + the declared
 *     verification ref (exactly ONE distinct exact-basis identity; 2+ distinct
 *     identities → ambiguous → typed no-write — never a basis[0] selection);
 *   - the accepted-stage ↔ Review-result relation closes through the EXISTING
 *     `verifyAcceptedStageReviewResultSupport` owner;
 *   - no Review-specific replay/hash field and no second Stage schema is
 *     introduced: the rebuilt `stage` envelope is the existing closed accepted
 *     stage-support shape (`acceptedStageSupportShapeError` closes).
 *
 * Family closure is enforced across ALL three adapter operations: `validate`,
 * `serialize` and `rebuild` all fail closed typed on out-of-closure family /
 * scope / field / fact / relation kind — never only at the validate gate.
 */
import { promotePlanReadyToAccepted, verifyAcceptedStageReviewResultSupport } from '../mes/binding';
import {
  EvidenceError,
  serializeEvidenceUnit,
  validateEvidenceUnit,
  type EvidenceErrorCode,
  type EvidenceUnit,
} from './flow-evidence';
import type { MesFactEnvelope } from '../mes/types';

/** The one Review family key (closed). */
const REVIEW_FAMILY_KEY = 'review';

/** Closed supported relation-kind set of the Review family. */
const SUPPORTED_REVIEW_RELATION_KINDS = new Set([
  'review-verification-support',
  'review-result-support',
  'review-finding-evidence',
]);

/** Closed supported durable fact-kind set of the Review family. */
const SUPPORTED_REVIEW_FACT_KINDS = new Set(['result', 'stage', 'finding']);

function fail(code: EvidenceErrorCode, message: string): never {
  throw new EvidenceError(code, message);
}

/** Closed FamilyAdapterShape surface member #1: canonical closed unit validation. */
export function validate(input: unknown): EvidenceUnit {
  const unit = validateEvidenceUnit(input);
  if (unit.family !== REVIEW_FAMILY_KEY) {
    fail('EVIDENCE.INVALID_UNIT', `family must be ${REVIEW_FAMILY_KEY}, received ${JSON.stringify(unit.family)}`);
  }
  if (unit.subject.kind !== 'stage') {
    fail('EVIDENCE.INVALID_SUBJECT', 'review units require a stage-scoped subject (canonical stage-scope unit identity)');
  }
  // The family owns its closed relation vocabulary: an out-of-closure relation
  // kind is typed no-write at validate (and therefore at serialize and rebuild,
  // which both enter through validate).
  for (const relation of unit.relations) {
    if (!SUPPORTED_REVIEW_RELATION_KINDS.has(relation.kind)) {
      fail(
        'EVIDENCE.INVALID_RELATION',
        `review family does not support relation kind ${JSON.stringify(relation.kind)} — supported set is review-verification-support | review-result-support | review-finding-evidence (an out-of-closure relation kind is typed no-write)`,
      );
    }
  }
  // Closed fact multiset: exactly one Review `result` + exactly one of
  // (`stage` PASS | `finding` non-PASS).
  const resultFacts = unit.facts.filter((fact) => fact.fact_kind === 'result');
  const stageFacts = unit.facts.filter((fact) => fact.fact_kind === 'stage');
  const findingFacts = unit.facts.filter((fact) => fact.fact_kind === 'finding');
  const foreignFacts = unit.facts.filter((fact) => !SUPPORTED_REVIEW_FACT_KINDS.has(fact.fact_kind));
  if (foreignFacts.length > 0) {
    fail(
      'EVIDENCE.INVALID_FACT',
      `review family does not support fact kind ${JSON.stringify(foreignFacts[0].fact_kind)} — supported set is result | stage | finding (an out-of-closure fact kind is typed no-write)`,
    );
  }
  if (resultFacts.length !== 1) {
    fail('EVIDENCE.INVALID_FACT', `review unit must declare exactly ONE durable result fact (found ${resultFacts.length})`);
  }
  if (stageFacts.length + findingFacts.length !== 1) {
    fail(
      'EVIDENCE.INVALID_FACT',
      `review unit must declare exactly ONE of an accepted stage fact (PASS) or a finding fact (non-PASS) — found ${stageFacts.length} stage / ${findingFacts.length} finding`,
    );
  }
  const pass = stageFacts.length === 1;
  const resultRef = resultFacts[0].ref;

  // Exactly one verification support edge sourced at the declared result.
  const verification = unit.relations.filter((relation) => relation.kind === 'review-verification-support');
  if (verification.length !== 1) {
    fail(
      'EVIDENCE.INVALID_RELATION',
      `review unit must carry exactly ONE review-verification-support relation (found ${verification.length}) — the accepted generation verification ref must resolve to exactly one PLAN_READY PVR`,
    );
  }
  if (verification[0].source_ref !== resultRef || verification[0].target_ref === undefined) {
    fail(
      'EVIDENCE.INVALID_RELATION',
      'review-verification-support must originate at the declared result fact and name its verification ref (dangling verification support is typed no-write)',
    );
  }

  if (pass) {
    const supports = unit.relations.filter((relation) => relation.kind === 'review-result-support');
    const evidence = unit.relations.filter((relation) => relation.kind === 'review-finding-evidence');
    if (supports.length !== 1 || evidence.length !== 0) {
      fail(
        'EVIDENCE.INVALID_RELATION',
        `a PASS review unit must carry exactly ONE review-result-support relation and no finding-evidence relation (found ${supports.length} support / ${evidence.length} evidence)`,
      );
    }
    if (supports[0].source_ref !== stageFacts[0].ref || supports[0].target_ref !== resultRef) {
      fail(
        'EVIDENCE.INVALID_RELATION',
        'review-result-support must originate at the declared accepted stage and target the declared Review result (dangling accepted-stage support is typed no-write)',
      );
    }
  } else {
    const supports = unit.relations.filter((relation) => relation.kind === 'review-result-support');
    const evidence = unit.relations.filter((relation) => relation.kind === 'review-finding-evidence');
    if (supports.length !== 0) {
      fail('EVIDENCE.INVALID_RELATION', 'a non-PASS review unit must not carry an accepted-stage support relation');
    }
    if (evidence.length === 0) {
      fail(
        'EVIDENCE.INVALID_RELATION',
        'a non-PASS review unit must carry at least one ordered review-finding-evidence relation (finding_evidence_refs must be non-empty)',
      );
    }
    for (const edge of evidence) {
      if (edge.source_ref !== findingFacts[0].ref || edge.target_ref === undefined) {
        fail(
          'EVIDENCE.INVALID_RELATION',
          'every review-finding-evidence relation must originate at the declared finding fact and name one reviewer evidence ref',
        );
      }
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

/** Closed FamilyAdapterShape surface member #3: the family relation rebuild entry. */
export function rebuild(unit: EvidenceUnit): readonly unknown[] {
  return projectReviewCarrier(validate(unit));
}

export function projectReviewCarrier(unit: EvidenceUnit): readonly MesFactEnvelope[] {
  const stageId = unit.subject.kind === 'stage' ? unit.subject.stage_id : undefined;
  if (stageId === undefined) {
    fail('EVIDENCE.INVALID_SUBJECT', 'review units require a stage subject');
  }
  const cycle = unit.subject.delivery_cycle_id;
  // The accepted Plan basis must be UNIQUELY resolvable from the basis array
  // WITHOUT insertion-order selection: exactly ONE distinct exact-basis
  // identity (ref@path@sha256). Identical duplicates are legal; 2+ distinct
  // identities make the accepted Plan basis ambiguous → typed no-write.
  const distinctBasis = new Set(unit.basis.map((entry) => `${entry.ref}@${entry.path}@${entry.sha256}`));
  if (distinctBasis.size !== 1) {
    fail(
      'EVIDENCE.INVALID_BASIS',
      `review evidence unit must resolve to exactly ONE distinct accepted Plan blob basis (ref@path@sha256) — found ${distinctBasis.size} distinct identities — ambiguous accepted Plan basis`,
    );
  }
  const planBasis = unit.basis[0];
  const resultFact = unit.facts.find((fact) => fact.fact_kind === 'result')!;
  const verificationRef = unit.relations.find((relation) => relation.kind === 'review-verification-support')!.target_ref!;
  const acceptedBinding = promotePlanReadyToAccepted({
    candidate: {
      binding_stage: 'candidate',
      candidate_plan_ref: planBasis.path,
      accepted_plan_ref: null,
      verdict: 'PLAN_READY',
      plan_digest: planBasis.sha256,
      delivery_cycle_id: cycle,
    },
    verification_result_ref: verificationRef,
  });
  const gitBasis = { head: planBasis.ref, branch: 'HEAD', worktree: '.' } as const;

  const resultEnvelope: MesFactEnvelope = {
    schema_version: 2,
    fact_id: resultFact.ref,
    fact_kind: 'result',
    created_by: 'brain',
    authority_refs: [],
    scope: { stage_id: stageId },
    result_ref: resultFact.ref,
    plan_binding: acceptedBinding,
    git_basis: gitBasis,
  } as MesFactEnvelope;

  const stageFact = unit.facts.find((fact) => fact.fact_kind === 'stage');
  if (stageFact !== undefined) {
    const stageEnvelope: MesFactEnvelope = {
      schema_version: 2,
      fact_id: stageFact.ref,
      fact_kind: 'stage',
      created_by: 'brain',
      authority_refs: [],
      scope: { stage_id: stageId },
      result_ref: resultFact.ref,
      plan_binding: acceptedBinding,
      git_basis: gitBasis,
    } as MesFactEnvelope;
    // The accepted stage ↔ Review result relation closes through the EXISTING
    // review oracle — never a second review relation algorithm.
    const supportError = verifyAcceptedStageReviewResultSupport(stageEnvelope, resultEnvelope);
    if (supportError !== undefined) {
      fail('EVIDENCE.INVALID_RELATION', `review accepted-stage support failed the existing review oracle: ${supportError}`);
    }
    return [resultEnvelope, stageEnvelope];
  }

  const findingFact = unit.facts.find((fact) => fact.fact_kind === 'finding')!;
  const evidenceRefs = unit.relations
    .filter((relation) => relation.kind === 'review-finding-evidence')
    .map((relation) => relation.target_ref as string);
  const findingEnvelope: MesFactEnvelope = {
    schema_version: 2,
    fact_id: findingFact.ref,
    fact_kind: 'finding',
    created_by: 'brain',
    authority_refs: [],
    scope: { stage_id: stageId },
    plan_binding: acceptedBinding,
    git_basis: gitBasis,
    finding_evidence_refs: evidenceRefs,
  } as MesFactEnvelope;
  return [resultEnvelope, findingEnvelope];
}

// ---------------------------------------------------------------------------
// S18-G-T02 (originally S18-E-T04) — identity-only fold closure set (PO-S18-E-01).
//
// The single merge owner (evidence-binding.ts) folds a same-`fact_id` envelope
// meeting to exactly ONE carrier on TWO paths that ask the SAME question ("is
// this the same durable fact?"):
//   - durable (MES) vs view          → `mergeEvidenceViews`;
//   - view vs view (two published units) → `appendUnitViews`.
// "Which fields are compared" is owned HERE by the derived family and the SAME
// declared closure governs BOTH paths: the closed set is exactly the fields
// both constructors necessarily emit with equal values (S18-E 折叠判据 table) —
// `schema_version` / `fact_kind` / `created_by` (hard-coded literals on both
// sides) + `fact_id` (the fold key). Out-of-closure provenance fields
// (`git_basis.*` / `authority_refs` / `plan_binding.*` / relation ref fields /
// durable-only payload) NEVER participate — their differences never constitute
// a conflict (registered residual R2; identity-only, not content equality).
//
// S32-LANDING-F-001 (bounded repair): the view-vs-view path used to compare the
// full canonical bytes instead, so a pure `git_basis.head` difference between
// two published units of the SAME fact identity was refused as a content
// conflict — the declaration above was honoured on one path and silently
// contradicted on the other. The declaration now drives both.
// ---------------------------------------------------------------------------

/** Fold comparison closed set: the fields the identity-only fold may compare. */
export const REVIEW_FOLD_CLOSURE: readonly string[] = ['schema_version', 'fact_kind', 'created_by', 'fact_id'];

/**
 * Identity-only fold comparison over the family-declared closed set: returns
 * the first closed-set field whose value differs between two carriers of the
 * SAME `fact_id` (or `undefined` when they carry the SAME closed-set identity).
 * `leftLabel` / `rightLabel` name the two sources so the fail cites them
 * exactly; the durable-vs-view merge passes its own labels.
 */
export function foldClosureInequality(
  left: MesFactEnvelope,
  right: MesFactEnvelope,
  leftLabel: string,
  rightLabel: string,
): string | undefined {
  const leftRec = left as unknown as Record<string, unknown>;
  const rightRec = right as unknown as Record<string, unknown>;
  for (const field of REVIEW_FOLD_CLOSURE) {
    const leftValue = leftRec[field];
    const rightValue = rightRec[field];
    if (leftValue !== rightValue) {
      return `closed-set field ${JSON.stringify(field)} differs: ${leftLabel} has ${JSON.stringify(leftValue)} while ${rightLabel} has ${JSON.stringify(rightValue)}`;
    }
  }
  return undefined;
}
/** Durable-vs-view fold comparison (the merge owner's original entry): the SAME declared closure, with the two source labels the merge fail cites. */
export function reviewFoldClosureInequality(durable: MesFactEnvelope, view: MesFactEnvelope): string | undefined {
  return foldClosureInequality(durable, view, 'durable MES fact', 'Evidence view');
}

// ---------------------------------------------------------------------------
// S33-A-T01 — Review Finding FIELD layer on the SAME fold owner (PO-S33-A-01 /
// PO-S33-A-02 / PO-S33-A-03).
//
// The identity closure above stays EXACTLY the declared closed set — it is
// never widened. A Review non-PASS Finding, however, has TWO carriers of ONE
// identity:
//   - the COMPLETE MES operational Finding the Review handler persists
//     (`verifier_verdict` / `claimed_route_code` / `work_id` on top of the
//     accepted Plan relation and the ordered reviewer evidence refs);
//   - the SPARSE Review-unit projection `projectReviewCarrier` rebuilds
//     (identity + scope + plan_binding + ordered `finding_evidence_refs`).
// The identity-only fold alone would let the sparse view displace the
// complete carrier, so the operational payload would vanish from every
// downstream consumer of the merged set. Two declarations close that FIELD
// layer:
//
//   - `FINDING_ORIGIN_FIELDS`: the SAME-ORIGIN relation two carriers of one
//     Review Finding identity must agree on — scope, the accepted Plan
//     binding (ref / digest / PVR / cycle / generation relation) and the
//     ORDERED `finding_evidence_refs`. A difference in EITHER direction is a
//     typed no-write (never a silent choice of one side);
//   - `FINDING_OPERATIONAL_FIELDS`: the operational payload only a complete
//     carrier owns. An overlapping field with a different value is a typed
//     no-write in either direction; a sparse carrier never displaces a
//     complete one; two sparse carriers never get fields fabricated; and
//     fields are NEVER assembled across carriers.
//
// `git_basis` is deliberately in NEITHER set: two carriers of ONE identity
// legally carry different bases (the accepted Plan blob is what is compared,
// not the HEAD each carrier was reconstructed at). The Reviewer→Brain
// `reviewSnapshotRef` is not a Finding field at all and therefore can never
// participate in the fold or in the conflict judgement.
// ---------------------------------------------------------------------------

/** Fields two carriers of one Review Finding identity must AGREE on (same-origin relation). */
export const FINDING_ORIGIN_FIELDS: readonly string[] = ['scope', 'plan_binding', 'finding_evidence_refs'];

/** The operational payload fields a COMPLETE MES Review Finding carries (a sparse unit view owns none of them). */
export const FINDING_OPERATIONAL_FIELDS: readonly string[] = ['verifier_verdict', 'claimed_route_code', 'work_id'];

/**
 * Canonical rendering of one fold-compared value: array ORDER stays
 * significant (the `finding_evidence_refs` declaration order is the durable
 * order), object keys are order-insensitive, and an explicit `undefined`
 * member is the same as an absent one.
 */
function canonicalFoldFieldValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalFoldFieldValue(entry)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalFoldFieldValue(record[key])}`).join(',')}}`;
  }
  if (value === undefined) return 'undefined';
  return JSON.stringify(value);
}

/** The single fold decision over two carriers of ONE `fact_id`. */
export type FindingFoldDecision =
  | { readonly kind: 'not-finding' }
  | { readonly kind: 'survivor'; readonly survivor: 'left' | 'right' }
  | { readonly kind: 'conflict'; readonly reason: string };

/**
 * The Review Finding FIELD-layer fold decision (the single owner entry the
 * merge calls on each same-`fact_id` meeting). `left` is the carrier the fold
 * already holds (durable side / earlier incoming carrier / earlier unit) and
 * `right` the one that arrives now; both label strings name the sources
 * exactly as the identity closure already does.
 *
 *   - either side is not a `finding` → `not-finding` (the identity-only
 *     outcome stays untouched — no second predicate for other carriers);
 *   - a same-origin difference → `conflict` (typed no-write upstream);
 *   - an overlapping operational field with a different value → `conflict`;
 *   - a carrier whose operational payload COVERS the other side's (`{work_id,
 *     verifier_verdict, claimed_route_code}` superset) → that carrier is the
 *     survivor (complete wins in either direction);
 *   - two sparse carriers → the first-seen carrier survives verbatim (never a
 *     fabricated field);
 *   - neither covers the other and both carry something → `conflict` (fields
 *     are never assembled across carriers).
 */
export function resolveFindingFoldDecision(
  left: MesFactEnvelope,
  right: MesFactEnvelope,
  leftLabel: string,
  rightLabel: string,
): FindingFoldDecision {
  if (left.fact_kind !== 'finding' || right.fact_kind !== 'finding') return { kind: 'not-finding' };
  const leftRec = left as unknown as Record<string, unknown>;
  const rightRec = right as unknown as Record<string, unknown>;
  for (const field of FINDING_ORIGIN_FIELDS) {
    const leftValue = leftRec[field];
    const rightValue = rightRec[field];
    if (leftValue === undefined || rightValue === undefined) continue; // absent on one side is legal (never fabricated)
    if (canonicalFoldFieldValue(leftValue) !== canonicalFoldFieldValue(rightValue)) {
      return {
        kind: 'conflict',
        reason: `same-identity Review Finding origin field ${JSON.stringify(field)} differs: ${leftLabel} has ${JSON.stringify(leftValue)} while ${rightLabel} has ${JSON.stringify(rightValue)} — same fact_id, different origin relation, typed no-write`,
      };
    }
  }
  for (const field of FINDING_OPERATIONAL_FIELDS) {
    const leftValue = leftRec[field];
    const rightValue = rightRec[field];
    if (leftValue === undefined || rightValue === undefined) continue;
    if (canonicalFoldFieldValue(leftValue) !== canonicalFoldFieldValue(rightValue)) {
      return {
        kind: 'conflict',
        reason: `same-identity Review Finding operational field ${JSON.stringify(field)} differs: ${leftLabel} has ${JSON.stringify(leftValue)} while ${rightLabel} has ${JSON.stringify(rightValue)} — the payload of one Finding is never overwritten, typed no-write`,
      };
    }
  }
  const leftFields = FINDING_OPERATIONAL_FIELDS.filter((field) => leftRec[field] !== undefined);
  const rightFields = FINDING_OPERATIONAL_FIELDS.filter((field) => rightRec[field] !== undefined);
  const leftCovers = leftFields.length > 0 && rightFields.every((field) => leftFields.includes(field));
  const rightCovers = rightFields.length > 0 && leftFields.every((field) => rightFields.includes(field));
  if (rightCovers && !leftCovers) return { kind: 'survivor', survivor: 'right' };
  if (leftCovers || (leftFields.length === 0 && rightFields.length === 0)) return { kind: 'survivor', survivor: 'left' };
  return {
    kind: 'conflict',
    reason: `two carriers of ONE Review Finding identity hold DISJOINT operational payloads (${leftLabel} carries ${JSON.stringify(leftFields)}, ${rightLabel} carries ${JSON.stringify(rightFields)}) — no single complete carrier exists and fields are never assembled across carriers, typed no-write`,
  };
}

// The Review family adapter loads through the closed registry surface check
// (validate|serialize|rebuild ONLY). The S18-G-T02 fold helpers are REAL
// exports (imported by evidence-binding.ts) but are marked non-enumerable the
// same way family-planning hides its helper exports, so the registry's
// Object.keys surface check never sees them as adapter surface members.
for (const name of [
  'REVIEW_FOLD_CLOSURE',
  'foldClosureInequality',
  'projectReviewCarrier',
  'reviewFoldClosureInequality',
  // S33-A-T01 field layer: real exports consumed by the merge owner, hidden
  // from the closed adapter surface exactly like the identity fold helpers.
  'FINDING_ORIGIN_FIELDS',
  'FINDING_OPERATIONAL_FIELDS',
  'resolveFindingFoldDecision',
] as const) {
  Object.defineProperty(exports, name, { enumerable: false, configurable: true });
}
