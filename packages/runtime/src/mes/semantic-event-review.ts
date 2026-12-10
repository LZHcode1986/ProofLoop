/**
 * @proofloop/runtime — mechanical catalog family: Execute Stage Review
 * (R5-A / G6, ADR-026 / E2E-33 / STATIC-41, .agents/contracts/brain/automation/runtime.md#/entities/mes-binding-critical-identity /
 * §5.1, .agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary,
 * review-result-contract).
 *
 * ONE high-level semantic event `execute.stage_review` (E2E-33 case 3)
 * materializes the durable Stage Review outcome on the semantic-event seam:
 *
 *   - the shared handler DERIVES the durable Review outcome for BOTH consumers
 *     (the Git Evidence publisher needs the durable Review `result`): PASS
 *     derives a Review-owned `result` + accepted `stage` support fact;
 *     FINDINGS / BLOCKED derives the `result` + the required `finding`
 *     fact(s) whose `finding_evidence_refs` carry the reviewer's submitted
 *     ORDERED evidence refs (event `basis_refs`) verbatim;
 *   - the MES EXIT (`resolveStageReviewMesExit` below) decides what may be
 *     persisted, by outcome + output facts: PASS (or an undeterminable
 *     outcome) writes NOTHING to MES — the Review `result` and the accepted
 *     `stage` support persist ONLY as Git Evidence (accepted-stage support /
 *     Stage acceptance is carried by the Review Evidence unit, MES never
 *     writes a Stage fact); FINDINGS / BLOCKED persist ONLY the operational
 *     `finding`, and only with an explicit `evidence_binding` naming the
 *     exact published Review unit of the SAME Review identity (result +
 *     finding pairing). Brain arbitration stays a SEPARATE later event
 *     (R3-C), never materialized here.
 *
 * Caller-owned (semantic sources that cannot be derived from current durable
 * state): the reviewer verdict + stage identity (`verdict`, `stage_id`), the
 * bounded reviewer basis (`basis_refs`, `summary`), the verifier claim
 * (`claimed_route_code`, required on FINDINGS/BLOCKED) and the integrated
 * snapshot Git basis (`git_basis`) at which the Review ran.
 *
 * Runtime derives (never caller-supplied): the current open cycle, the
 * current accepted generation binding (`accepted_plan_ref` /
 * `verification_result_ref` / `plan_digest` / `delivery_cycle_id`), the
 * Review Work identity, the durable `result`/`finding`/`stage` fact
 * identities and the exact relation closure. No route / next-action /
 * reasoning.
 */
import { createHash } from 'node:crypto';
import { canonicalStringify } from '../canonical';
import { isCanonicalWorktreeIdentity } from '../git-worktree';
import {
  resolveCurrentAcceptedGeneration,
} from './binding';
import {
  openCycleDurabilityOfContext,
  resolveCurrentOpenCycle,
} from './cycle';
import { materializeFail } from './materialization-error';
import type {
  MesSemanticEvent,
  MesSemanticEventMaterializationContext,
  MesSemanticEventCatalogEntry,
  MesSemanticEventHandler,
  MesSemanticEventMaterialization,
} from './semantic-event';
import type { MesFactEnvelope, MesGitBasis, MesPlanBinding } from './types';
import { sourceIdentityDigest, payloadString, isNonEmptyString } from './semantic-event-common';
import type { CrossSourceOccupancyExemption } from '../evidence/evidence-binding';

/** The one Stage-Review event kind. */
export const STAGE_REVIEW_EVENT_KIND = 'execute.stage_review';

const REVIEW_VERDICTS = ['PASS', 'FINDINGS', 'BLOCKED'] as const;
type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];

const CLAIMED_ROUTE_CODES = [
  'IMPLEMENTATION_DEFECT',
  'PLAN_GAP',
  'TECHNICAL_UNKNOWN',
  'RUNTIME_BLOCKER',
  'USER_DECISION_REQUIRED',
  'EVIDENCE_GAP',
] as const;

/**
 * (S23-C-T01 / DEV-01) Cycle / accepted-generation resolution is the ONE shared
 * implementation in `./binding`. This family contributes only its own wording.
 */
const REVIEW_TEXTS = {
  noOpenCycle: 'no Review materialization before an accepted Plan generation exists',
  noAcceptedGeneration: '',
  noWorkAttempt: 'Review result',
};

/** Integrated-snapshot Git basis of the Review (caller-owned mechanical basis). */
function reviewGitBasis(event: MesSemanticEvent, eventKind: string): MesGitBasis {
  const basis = event.binding.git_basis;
  if (basis === undefined || typeof basis !== 'object' || basis === null) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a git_basis (integrated snapshot basis) — no-write`, eventKind);
  }
  const record = basis as unknown as Record<string, unknown>;
  const head = record.head;
  const branch = record.branch;
  const worktree = record.worktree;
  if (typeof head !== 'string' || !/^[0-9a-f]{40}$/.test(head)) {
    materializeFail('invalid-field', `semantic event ${eventKind} git_basis.head must be a 40-char lowercase Git SHA — no-write`, eventKind);
  }
  if (!isNonEmptyString(branch)) {
    materializeFail('invalid-field', `semantic event ${eventKind} git_basis.branch must be a non-empty string — no-write`, eventKind);
  }
  if (!isCanonicalWorktreeIdentity(worktree)) {
    materializeFail('invalid-field', `semantic event ${eventKind} git_basis.worktree must be a canonical root-relative worktree path ("." or a root-relative path that is not .git / .proofloop itself) — no-write`, eventKind);
  }
  return { head, branch, worktree };
}

function reviewPayloadDigest(payload: Record<string, unknown>): string {
  return createHash('sha256').update(canonicalStringify(payload), 'utf8').digest('hex');
}

/**
 * The ONE Stage-Review PASS no-write diagnostic (S91-A-T02 / PO-S91-A-04).
 * Shared by the write-path pre-judgement and the MES-exit post rejection, so the
 * two can never grow a second wording for the same refusal.
 */
export function stageReviewPassNoWriteMessage(eventKind: string, verdict: string | undefined): string {
  return `semantic event ${eventKind} outcome ${typeof verdict === 'string' ? JSON.stringify(verdict) : 'PASS'} never writes MES: the Review result / accepted stage persist only as Git Evidence (owner evidence_binding ③) — no-write`;
}

/**
 * The named Stage-Review PASS pre-judgement (S91-A-T02 / PO-S91-A-04).
 *
 * Runs once on the MES write path, AFTER the event is legal and its open
 * delivery cycle is resolved and BEFORE any accepted-generation lookup: an
 * all-PASS Review is a typed no-write there, for bound and unbound requests
 * alike (a PASS has no authorized MES write, so its outcome must not depend on
 * whether a generation happens to resolve). A non-PASS verdict returns without
 * a decision — it still needs the current generation and the exact published
 * Review unit before its operational Finding may persist.
 *
 * The MES exit keeps its post rejection as defense in depth; both emit the
 * SAME diagnostic through `stageReviewPassNoWriteMessage`.
 */
export function assertStageReviewPassNotWritten(eventKind: string, verdict: unknown): void {
  if (verdict !== 'PASS') return;
  // The no-Finding rendering: the MES exit's own PASS case derives no finding
  // verdict, so passing `undefined` here makes both call sites emit
  // BYTE-IDENTICAL text for the same refusal.
  materializeFail('binding-mismatch', stageReviewPassNoWriteMessage(eventKind, undefined), eventKind);
}

/**
 * Is THIS handler invocation the MES write pass? The MES materializer marks its
 * own invocation; the Git Evidence publisher invokes the SAME handler for unit
 * derivation without the marker. Only the write path owns a MES outcome, so only
 * it may apply the PASS pre-judgement.
 */
function isMesWritePath(context: MesSemanticEventMaterializationContext): boolean {
  return (context as { readonly mesWritePath?: unknown }).mesWritePath === true;
}

/** Deterministic Review-owned payload of the review result fact. */
function reviewResultEnvelope(
  eventKind: string,
  context: { readonly current: readonly MesFactEnvelope[]; readonly replayCycle?: string },
  event: MesSemanticEvent,
): {
  readonly stageId: string;
  readonly verdict: ReviewVerdict;
  readonly basisRefs: readonly string[];
  readonly claim: string | null;
  readonly identity: string;
  readonly resultRef: string;
  readonly resultFactId: string;
  readonly workId: string;
  readonly gitBasis: MesGitBasis;
  readonly acceptedBinding: MesPlanBinding & { verification_result_ref: string; delivery_cycle_id: string };
} {
  const stageId = payloadString(event, 'stage_id', eventKind);
  const verdict = event.payload.verdict;
  if (typeof verdict !== 'string' || !(REVIEW_VERDICTS as readonly string[]).includes(verdict as ReviewVerdict)) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires verdict PASS | FINDINGS | BLOCKED — no-write`, eventKind);
  }
  const basisRefs = event.payload.basis_refs;
  if (!Array.isArray(basisRefs) || basisRefs.length === 0) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a non-empty basis_refs array — no-write`, eventKind);
  }
  for (const ref of basisRefs) {
    if (typeof ref !== 'string' || ref.length === 0) {
      materializeFail('invalid-field', `semantic event ${eventKind} basis_refs entries must be non-empty refs — no-write`, eventKind);
    }
  }
  if (!isNonEmptyString(event.payload.summary)) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a non-empty summary — no-write`, eventKind);
  }
  const claim = event.payload.claimed_route_code === undefined ? null : event.payload.claimed_route_code;
  if (verdict !== 'PASS' && (typeof claim !== 'string' || !(CLAIMED_ROUTE_CODES as readonly string[]).includes(claim))) {
    materializeFail('invalid-field', `semantic event ${eventKind} verdict ${JSON.stringify(verdict)} requires a closed claimed_route_code — no-write`, eventKind);
  }
  if (verdict === 'PASS' && claim !== null) {
    materializeFail('invalid-field', `semantic event ${eventKind} PASS verdict must not carry a claimed_route_code — no-write`, eventKind);
  }

  const cycle = context.replayCycle ?? resolveCurrentOpenCycle(eventKind, context.current, openCycleDurabilityOfContext(context), REVIEW_TEXTS);
  // (S91-A-T02 / PO-S91-A-04) the ONE named PASS pre-judgement: on the MES
  // write path only, after the open cycle resolves and before any
  // accepted-generation lookup. The Git Evidence publisher invokes this same
  // handler for unit derivation WITHOUT the write-path marker, so a PASS
  // refusal (a MES-only outcome) never propagates onto that path.
  if (isMesWritePath(context)) assertStageReviewPassNotWritten(eventKind, verdict);
  const generation = resolveCurrentAcceptedGeneration(eventKind, context.current, stageId, cycle, REVIEW_TEXTS);
  const acceptedBinding = generation.plan_binding;
  if (acceptedBinding === undefined || acceptedBinding.binding_stage !== 'accepted') {
    materializeFail('binding-mismatch', `semantic event ${eventKind} accepted generation ${JSON.stringify(generation.fact_id)} carries no accepted binding — no-write`, eventKind);
  }
  const verificationRef = acceptedBinding.verification_result_ref;
  if (!isNonEmptyString(verificationRef)) {
    materializeFail('binding-mismatch', `semantic event ${eventKind} accepted generation carries no verification_result_ref — no-write`, eventKind);
  }

  const gitBasis = reviewGitBasis(event, eventKind);
  // The durable identity is the REVIEW OUTCOME identity (stage, cycle,
  // verification, verdict, basis) — the mutable summary is NOT part of the
  // fact identity, so a changed payload under the SAME identity is a typed
  // conflict (same-identity-different-payload no-write), exactly like the
  // other families. The summary still enters the payload digest.
  const identity = sourceIdentityDigest([stageId, cycle, verificationRef, verdict, ...basisRefs]);
  return {
    stageId,
    verdict: verdict as ReviewVerdict,
    basisRefs,
    claim: typeof claim === 'string' ? claim : null,
    identity,
    resultRef: `mes:result:${stageId}:${identity}`,
    resultFactId: `mes:fact:result:${stageId}:${identity}`,
    workId: `mes:work:${stageId}:review:${identity}`,
    gitBasis,
    acceptedBinding: acceptedBinding as unknown as MesPlanBinding & { verification_result_ref: string; delivery_cycle_id: string },
  };
}

/**
 * The ONE mechanical Execute Stage-Review family handler.
 */
export const stageReviewHandler: MesSemanticEventHandler = (event, context) => {
  const eventKind = event.event_kind;
  const r = reviewResultEnvelope(eventKind, context, event);

  const payloadDigest = reviewPayloadDigest({
    stage_id: r.stageId,
    verdict: r.verdict,
    basis_refs: r.basisRefs,
    summary: event.payload.summary,
    claimed_route_code: r.claim,
  });

  // Deterministic replay / conflict gate over the review result identity.
  const existingResult = context.current.find(
    (fact) => fact.fact_kind === 'result' && fact.fact_id === r.resultFactId,
  );
  if (existingResult !== undefined) {
    // (S42-A-T01 / D-route, Authority-decided) `result_payload_digest` is a
    // DURABLE-only field: an Evidence-rebuilt Review result view (the bounded
    // cycle-closure carrier of an already-published Review unit, see
    // `evidence/family-review.ts`) carries NO payload digest, because the
    // evidence unit stores only `{ fact_kind, ref }` and that field is
    // Runtime-derived, never caller-supplied.
    //
    // A MISSING digest means "NOT COMPARABLE", never "different": the old
    // comparison (`undefined !== sha`) turned an incomparable field into a
    // fabricated conflict — the exact opposite of the one-fact-set-one-answer
    // rule this Task restores. So the digest judgement runs ONLY when a durable
    // digest actually exists (then the original criterion, wording and
    // precedence are unchanged, byte for byte); a digest-less existing result
    // defers to the downstream EXACT-CONTENT comparison the publish layer
    // already performs on the deployed unit:
    //   - byte-identical content  → the deployed-unit gate returns
    //     `idempotent: true` with zero writes;
    //   - different content       → the existing `CONFLICT_IDENTITY` no-write.
    // Neither outcome can write, and neither can call different content
    // idempotent, so nothing is relaxed: only the false positive is removed.
    const durablePayloadDigest = existingResult.result_payload_digest;
    if (typeof durablePayloadDigest === 'string' && durablePayloadDigest !== payloadDigest) {
      materializeFail(
        'conflict',
        `semantic event ${eventKind} durable review result ${JSON.stringify(r.resultFactId)} already exists with a different payload digest — same Review identity, different payload, no-write`,
        eventKind,
      );
    }
    const reviewResult = existingResult;
    const facts: MesFactEnvelope[] = [reviewResult];
    if (r.verdict === 'PASS') {
      const stageId = `mes:fact:stage:${r.stageId}:${r.identity}`;
      const existingStage = context.current.find((fact) => fact.fact_id === stageId && fact.fact_kind === 'stage');
      if (existingStage !== undefined) facts.push(existingStage);
    } else {
      const findingId = `mes:fact:finding:${r.stageId}:${r.identity}`;
      const existingFinding = context.current.find((fact) => fact.fact_id === findingId && fact.fact_kind === 'finding');
      if (existingFinding !== undefined) facts.push(existingFinding);
    }
    return { facts };
  }

  const planBinding = r.acceptedBinding as unknown as MesPlanBinding;
  const reviewResult: MesFactEnvelope = {
    schema_version: 2,
    fact_id: r.resultFactId,
    fact_kind: 'result',
    created_by: 'brain',
    authority_refs: [...event.binding.authority_refs],
    scope: { stage_id: r.stageId },
    work_id: r.workId,
    result_ref: r.resultRef,
    plan_binding: planBinding,
    git_basis: r.gitBasis,
    result_id: `review-${r.identity}`,
    result_payload_digest: payloadDigest,
  } as MesFactEnvelope;

  const facts: MesFactEnvelope[] = [reviewResult];

  if (r.verdict === 'PASS') {
    // Accepted stage support: result_ref → this Review result; the accepted
    // binding's verification_result_ref exact-resolves to the durable PVR.
    const stageFact: MesFactEnvelope = {
      schema_version: 2,
      fact_id: `mes:fact:stage:${r.stageId}:${r.identity}`,
      fact_kind: 'stage',
      created_by: 'brain',
      authority_refs: [...event.binding.authority_refs],
      scope: { stage_id: r.stageId },
      result_ref: r.resultRef,
      plan_binding: planBinding,
      git_basis: r.gitBasis,
    } as MesFactEnvelope;
    facts.push(stageFact);
  } else {
    const findingFact: MesFactEnvelope = {
      schema_version: 2,
      fact_id: `mes:fact:finding:${r.stageId}:${r.identity}`,
      fact_kind: 'finding',
      created_by: 'brain',
      authority_refs: [...event.binding.authority_refs],
      scope: { stage_id: r.stageId },
      work_id: r.workId,
      plan_binding: planBinding,
      git_basis: r.gitBasis,
      verifier_verdict: r.verdict,
      claimed_route_code: r.claim as string,
      // review-result-contract：non-PASS finding_evidence_refs must be the
      // ordered, non-empty reviewer evidence refs (event basis_refs), so the
      // owner can re-read the SAME refs from the durable Finding. The result
      // pointer stays derivable via the shared Review identity; PASS carries
      // no Finding at all.
      finding_evidence_refs: [...r.basisRefs],
    } as MesFactEnvelope;
    facts.push(findingFact);
  }

  return { facts };
};

// ---------------------------------------------------------------------------
// S33-B-T01 — the MES EXIT discrimination of the Stage-Review family
// (.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner
// evidence_binding ③ / ④; STATIC-48 / STATIC-29 / E2E-20).
//
// The ONE family handler above stays the shared producer for BOTH consumers
// (the Git Evidence publisher REQUIRES the durable Review result), so the MES
// exit — not the handler — decides what may be persisted, by OUTCOME +
// OUTPUT FACTS, never by an event-level all-reject and never by a
// result/finding fact-kind cut:
//
//   - PASS (or an undeterminable outcome)  ⇒ this family writes NOTHING to
//     MES: `result` and `stage` persist only as Git Evidence;
//   - non-PASS (FINDINGS / BLOCKED)        ⇒ `result` / `stage` still never
//     enter MES; ONLY the operational `finding` may persist, and only when
//     the SAME write declares an explicit `evidence_binding` whose
//     reconstructed TRUSTED VIEWS carry exactly ONE `result` and exactly ONE
//     `finding` of the SAME Review identity, with the same scope, the same
//     accepted `plan_binding` and item-wise equal ordered
//     `finding_evidence_refs` (the owner's pairing criterion);
//   - anything else                        ⇒ typed `binding-mismatch` no-write.
//
// The pairing proof is taken from the trusted views ALONE (never from the
// event payload, never from `finding_evidence_refs` by itself, never from the
// handler's freshly derived result, never from the filtered output): dropping
// the `result` from the persisted delta must not erase it. The surviving
// Finding keeps the COMPLETE operational carrier the handler derived
// (`verifier_verdict` / `claimed_route_code` / `work_id` / accepted binding /
// ordered evidence refs).
// ---------------------------------------------------------------------------

const REVIEW_RESULT_FACT_PREFIX = 'mes:fact:result:';
/**
 * The canonical Review-side fact-id prefix. Exported (S98-C-T01 /
 * PO-S98-C-03) so the Finding-disposition family can recognise a Review
 * finding IDENTITY without a second copy of the prefix literal.
 */
export const REVIEW_FINDING_FACT_PREFIX = 'mes:fact:finding:';

/** The Review identity embedded in one Review-side fact id (`<stageId>:<identity>`). */
function reviewIdentityOf(factId: string, prefix: string): string | undefined {
  if (!factId.startsWith(prefix)) return undefined;
  const stageAndIdentity = factId.slice(prefix.length);
  const separator = stageAndIdentity.indexOf(':');
  if (separator <= 0 || separator === stageAndIdentity.length - 1) return undefined;
  return stageAndIdentity.slice(separator + 1);
}

/** Order-sensitive canonical rendering of one compared relation field. */
function canonicalExitField(value: unknown): string {
  return canonicalStringify(value ?? null);
}

/** The MES exit verdict of one Stage-Review derivation (filtered facts + the narrow occupancy context). */
export interface StageReviewMesExit {
  /** The durable delta this family may persist (non-PASS: the operational Finding ONLY). */
  readonly facts: readonly MesFactEnvelope[];
  /**
   * The NARROW cross-source occupancy authorization for the SAME operational
   * Finding — present only after the pairing proof above succeeded. In-memory
   * only; the shared predicate still scans the other side.
   */
  readonly occupancyExemption?: CrossSourceOccupancyExemption;
}

/**
 * The ONE Stage-Review MES exit discrimination (see the block comment above).
 * Throws the typed no-write on every non-qualifying case.
 */
export function resolveStageReviewMesExit(
  eventKind: string,
  derivedFacts: readonly MesFactEnvelope[],
  evidenceViews: readonly MesFactEnvelope[],
  hasEvidenceBinding: boolean,
): StageReviewMesExit {
  const findings = derivedFacts.filter((fact) => fact.fact_kind === 'finding');
  const stages = derivedFacts.filter((fact) => fact.fact_kind === 'stage');
  const verdict = findings.length === 1 ? findings[0].verifier_verdict : undefined;
  const nonPass = verdict === 'FINDINGS' || verdict === 'BLOCKED';
  if (!nonPass) {
    materializeFail(
      'binding-mismatch',
      stageReviewPassNoWriteMessage(eventKind, typeof verdict === 'string' ? verdict : undefined),
      eventKind,
    );
  }
  if (stages.length > 0) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} must never carry an accepted \`stage\` fact into MES (the accepted-stage support persists only as Git Evidence) — no-write`,
      eventKind,
    );
  }
  if (findings.length !== 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} must derive exactly ONE operational Review finding (found ${findings.length}) — no-write`,
      eventKind,
    );
  }
  const finding = findings[0];
  if (!hasEvidenceBinding) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} non-PASS operational Finding requires an explicit evidence_binding naming the exact published Review unit (same Review identity result + finding pair) — no-write`,
      eventKind,
    );
  }
  const stageId = finding.scope?.stage_id;
  const reviewIdentity = reviewIdentityOf(finding.fact_id, REVIEW_FINDING_FACT_PREFIX);
  if (
    typeof stageId !== 'string' ||
    stageId.length === 0 ||
    reviewIdentity === undefined ||
    !finding.fact_id.startsWith(`${REVIEW_FINDING_FACT_PREFIX}${stageId}:`)
  ) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} operational Review finding ${JSON.stringify(finding.fact_id)} does not carry a canonical mes:fact:finding:<stageId>:<reviewIdentity> identity — no-write`,
      eventKind,
    );
  }
  const resultFactId = `${REVIEW_RESULT_FACT_PREFIX}${stageId}:${reviewIdentity}`;
  const resultViews = evidenceViews.filter((view) => view.fact_kind === 'result' && view.fact_id === resultFactId);
  const findingViews = evidenceViews.filter((view) => view.fact_kind === 'finding' && view.fact_id === finding.fact_id);
  if (resultViews.length !== 1 || findingViews.length !== 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} evidence_binding does not carry the SAME Review identity pairing: the reconstructed trusted views must hold exactly ONE result (${JSON.stringify(resultFactId)}) and exactly ONE finding (${JSON.stringify(finding.fact_id)}) of Review identity ${JSON.stringify(reviewIdentity)} — found ${resultViews.length} result / ${findingViews.length} finding — no-write (the payload and finding_evidence_refs never prove the pairing)`,
      eventKind,
    );
  }
  const resultView = resultViews[0];
  const findingView = findingViews[0];
  const expectedScope = canonicalExitField(finding.scope);
  const expectedBinding = canonicalExitField(finding.plan_binding);
  const expectedEvidenceRefs = canonicalExitField(finding.finding_evidence_refs);
  if (
    canonicalExitField(resultView.scope) !== expectedScope ||
    canonicalExitField(findingView.scope) !== expectedScope
  ) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} Review pairing is not same-origin: the trusted result / finding views do not share the written Finding's scope — no-write`,
      eventKind,
    );
  }
  if (
    canonicalExitField(resultView.plan_binding) !== expectedBinding ||
    canonicalExitField(findingView.plan_binding) !== expectedBinding
  ) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} Review pairing is not same-origin: the trusted result / finding views do not share the written Finding's accepted plan_binding — no-write`,
      eventKind,
    );
  }
  if (canonicalExitField(findingView.finding_evidence_refs) !== expectedEvidenceRefs) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} Review pairing is not same-origin: the trusted finding view's ordered finding_evidence_refs do not equal the written Finding's (order is significant) — no-write`,
      eventKind,
    );
  }
  return {
    facts: [finding],
    occupancyExemption: {
      family: 'execute.stage_review',
      outcome: verdict,
      reviewIdentity,
      findingFactId: finding.fact_id,
    },
  };
}

/**
 * The ONE mechanical catalog entry of the Execute Stage-Review family.
 */
export const STAGE_REVIEW_ENTRY: MesSemanticEventCatalogEntry = {
  event_kind: STAGE_REVIEW_EVENT_KIND,
  caller_fields: ['stage_id', 'verdict', 'basis_refs', 'summary', 'claimed_route_code'],
  required_caller_fields: ['stage_id', 'verdict', 'basis_refs', 'summary'],
  runtime_derived_fields: [
    'fact_id',
    'result_ref',
    'result_id',
    'result_payload_digest',
    'work_id',
    'plan_binding',
    'delivery_cycle_id',
    'verification_result_ref',
    'generation',
    'stage_fact',
    'finding_fact',
  ],
  durable_outputs: [
    { fact_kind: 'result', mutability: 'immutable' },
    { fact_kind: 'stage', mutability: 'immutable' },
    { fact_kind: 'finding', mutability: 'immutable' },
  ],
  reused_oracles: [
    'resolvePlanAcceptanceGenerationTips',
    'isCycleBearingPlanAcceptanceGeneration',
    'verifyAcceptedStageReviewResultSupport',
  ],
  forbidden_caller_fields: [
    'fact_id',
    'result_ref',
    'result_id',
    'result_payload_digest',
    'work_id',
    'plan_binding',
    'delivery_cycle_id',
    'verification_result_ref',
    'generation',
    'stage_fact',
    'finding_fact',
    'facts',
    'route',
    'next_action',
  ],
  failure_codes: ['invalid-field', 'binding-mismatch', 'conflict', 'invalid-derived-fact', 'unreadable'],
  replay_identity: ['stage_id', 'delivery_cycle_id', 'verification_result_ref', 'verdict', 'basis_refs'],
  canonicalization: [
    'result_ref / result fact_id / stage fact_id / finding fact_id = sha256(canonicalStringify(replay_identity)) prefixes (no timestamps, no snapshot digest, no insertion order)',
    'result_payload_digest = S03-A-T01 canonical digest over the validated review semantic payload',
    'result_id = review-<identity> (durable replay key, never caller-supplied)',
    'accepted binding + verification_result_ref from the current accepted generation; work_id = mes:work:<stage>:review:<identity>',
    'PASS materializes Review Result + accepted Stage atomically; FINDINGS/BLOCKED materialize Review Result + Finding(s) whose finding_evidence_refs = the reviewer submitted ordered evidence refs (Brain arbitration is a separate later event)',
  ],
};