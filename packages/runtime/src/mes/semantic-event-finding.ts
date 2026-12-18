/**
 * @proofloop/runtime — mechanical catalog family: Finding disposition
 * (R3-C / G6, ADR-026 / E2E-33 / STATIC-41, .agents/contracts/brain/automation/runtime.md#/entities/finding-disposition-contract,
 * .agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary).
 *
 * Brain-owned arbitration of a verifier finding. ONE high-level semantic
 * event `finding.disposition` makes the Runtime:
 *
 *   - resolve the real durable source `finding` fact from the caller's
 *     `finding_ref` (exact fact_id match against the current relation — a
 *     missing / non-finding / PASS-finding / candidate-bound target is a
 *     typed no-write);
 *   - validate the Brain decision through the existing
 *     `validateFindingDisposition` seam (closed disposition set, route-code
 *     fork, VERIFIER_OVERREACH closure, closed resume_target, bounded
 *     basis/reason);
 *   - derive the durable `disposition_ref` deterministically from the
 *     semantic source (never caller-supplied) and assemble the durable
 *     `finding_disposition` fact via the existing `buildFindingDisposition`
 *     builder, which binds the finding's claim verbatim (evidence, never
 *     editable) and re-checks the accepted Plan binding of the finding.
 *
 * Runtime NEVER selects a route from `accepted_route_code`; it only records
 * Brain's arbitration.
 *
 * Caller-owned (semantic sources that cannot be derived from current durable
 * state — contracts §2.2.3 YAML):
 *   - the source finding identity (`finding_ref`);
 *   - Brain's arbitration (`finding_disposition`, `accepted_route_code`),
 *     the bounded `basis_refs` / `reason` and the closed `resume_target`.
 *
 * Runtime-derived (never caller-supplied): the source finding relation,
 * `disposition_ref` / `fact_id`, the verifier claim carried verbatim, the
 * accepted binding / scope / Git basis inherited from the finding.
 */
import { createHash } from 'node:crypto';
import { canonicalStringify } from '../canonical';
import { isCycleClosed, supportScopeOfContext } from './cycle';
// (S98-C-T01 / PO-S98-C-03) The ONE Review finding-id prefix and the canonical
// Stage-ID predicate, shared with their owners (never a second copy).
import { isCanonicalStageId } from '@proofloop/kernel';
import { REVIEW_FINDING_FACT_PREFIX } from './semantic-event-review';
import { materializeFail } from './materialization-error';
import {
  buildFindingDisposition,
  FINDING_DISPOSITION_DECLARATIONS,
  resolveCarryingTarget,
  // (S96-C-T01 / PO-S96-C-01) the repair-order authorization facts
  resolveRepairAuthorizationRound,
  type RepairAuthorizationRound,
  validateFindingDisposition,
} from '../execute/finding-disposition';
// (S85-A-T01 / PO-S85-A-05 / runtime.md finding-disposition-contract「承接
// provenance 边（basis_refs）」) The ONE carry-edge validator — the same module
// the repair re-acceptance and the read side consume.
import { validateDispositionCarryEdge } from '../execute/repair-disposition-carry';
import type {
  MesSemanticEvent,
  MesSemanticEventCatalogEntry,
  MesSemanticEventHandler,
  MesSemanticEventMaterialization,
} from './semantic-event';
import type { MesFactEnvelope } from './types';
import { sourceIdentityDigest, payloadString, isNonEmptyString } from './semantic-event-common';
import { MES_LANE_WORK_ID_RE } from '../execute/constants';
// (S96-C-T01 / 方案 A) the lane Work's OWN candidate identity — the same derivation
// the integration gate uses, so this selection can never pick a guessed commit.
import { attemptScopeOfWorkId } from '../execute/integration-state';
import { canonicalCandidateRef } from '../git-boundary';
// (S96-C-T01 / PO-S96-C-01) the ONE controlled-snapshot basis derivation of the
// CV owner — the repair authorization gate never derives a second version.
import { deriveControlledBasisVersion } from './semantic-event-cv';
// (F3) The ONE existing "which accepted generation is current" owner
// (`mes/binding`): the same tips/cohort algorithm every other handler consumes,
// consumed READ-ONLY here — no second generation resolver and no second
// evidence reader.
import { acceptedGenerationBindingMatches, probeCurrentAcceptedGeneration } from './binding';

/** The one Finding-disposition event kind. */
export const FINDING_DISPOSITION_EVENT_KIND = 'finding.disposition';

/** A plain JSON record (the durable fact's own value shape). */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * (S98-C-T01 / PO-S98-C-03) The canonical Review finding IDENTITY carried by a
 * `finding_ref` — `mes:fact:finding:<stageId>:<reviewIdentity>` with the SAME
 * shapes the Stage-Review family derives (`sourceIdentityDigest` identity).
 *
 * CV / Task / integration (and any historical) findings carry a different
 * segment shape and never match, so the Review dual-carrier guidance is never
 * projected onto them. This recognises an identity SHAPE only: it proves no
 * carrier exists and authorizes nothing.
 */
function reviewFindingIdentityOf(findingRef: string): { readonly stageId: string; readonly identity: string } | undefined {
  if (!findingRef.startsWith(REVIEW_FINDING_FACT_PREFIX)) return undefined;
  const rest = findingRef.slice(REVIEW_FINDING_FACT_PREFIX.length);
  const separator = rest.indexOf(':');
  if (separator === -1) return undefined;
  const stageId = rest.slice(0, separator);
  const identity = rest.slice(separator + 1);
  if (!isCanonicalStageId(stageId) || !/^[0-9a-f]{64}$/u.test(identity)) return undefined;
  return { stageId, identity };
}

/**
 * (S96-C-T01 / 方案 A) WHICH integrated commit carries the verified tree of ONE
 * repair round, or `undefined` when this round has no integration fact at all.
 *
 * It answers only "which commit", never "which tree/digest": the tree and the
 * basis version are the CV owner's single derivation
 * (`deriveControlledBasisVersion`), so no second version exists. The commit is
 * selected mechanically — the durable `git` `integration` fact of the SAME
 * Stage/Slice whose `candidate_ref` is the very candidate this round verified
 * (`round.git_basis.candidateRef`). Anything ambiguous stays `undefined`, so the
 * derivation keeps its typed no-write instead of picking a commit by insertion
 * order.
 */
function integratedCommitOfRepairRound(
  facts: readonly MesFactEnvelope[],
  round: RepairAuthorizationRound,
  scope: { readonly stage_id?: unknown; readonly slice_id?: unknown } | undefined,
): { readonly commit: string; readonly source: string } | undefined {
  // The candidate ref is DERIVED from the lane Work's own identity (the same
  // derivation the integration gate uses), never read from a caller claim: the
  // durable CV round records only the normalized basis (head / branch / worktree).
  const stageId = scope?.stage_id;
  const sliceId = scope?.slice_id;
  const workId = round.work.work_id;
  const attemptScope = attemptScopeOfWorkId(typeof workId === 'string' ? workId : undefined);
  if (typeof stageId !== 'string' || typeof sliceId !== 'string' || attemptScope === undefined) return undefined;
  const candidateRef = canonicalCandidateRef(stageId, sliceId, attemptScope);
  const integrations = facts.filter(
    (fact) =>
      fact.fact_kind === 'git' &&
      fact.git_subkind === 'integration' &&
      fact.candidate_ref === candidateRef &&
      (isPlainRecord(fact.scope) ? fact.scope.stage_id : undefined) === stageId &&
      (isPlainRecord(fact.scope) ? fact.scope.slice_id : undefined) === sliceId &&
      acceptedGenerationBindingMatches(fact.plan_binding, round.work.plan_binding),
  );
  if (integrations.length !== 1) return undefined;
  const commit = integrations[0].commit_sha;
  if (typeof commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(commit)) return undefined;
  return {
    commit,
    source: `the integrated commit ${JSON.stringify(commit)} of this round (its tree IS the verified tree); the Work worktree ${JSON.stringify(
      round.worktree,
    )} is no longer reachable`,
  };
}

/**
 * The ONE mechanical Finding-disposition family handler.
 */
export const findingDispositionHandler: MesSemanticEventHandler = (
  event,
  context,
): MesSemanticEventMaterialization => {
  const eventKind = event.event_kind;
  const findingRef = payloadString(event, 'finding_ref', eventKind);
  const findingDisposition = event.payload.finding_disposition;
  const acceptedRouteCode = event.payload.accepted_route_code ?? null;
  const basisRefs = event.payload.basis_refs ?? [];
  const reason = event.payload.reason;
  const resumeTarget = event.payload.resume_target;
  // (S73-A-T01 / PO-S73-A-04) The B3 carrying binding is caller-owned: it is
  // Brain's decision about WHICH obligation / backlog entry carries the
  // non-blocking finding (or an explicit not_carried + reason), never derivable
  // from the source finding.
  const carryingBinding = event.payload.carrying_binding;
  const carryingTargetRef = event.payload.carrying_target_ref;
  const carryingOwner = event.payload.carrying_owner;
  const carryingStage = event.payload.carrying_stage;
  const carryingReason = event.payload.carrying_reason;

  if (typeof reason !== 'string' || reason.length === 0) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a non-empty reason — no-write`, eventKind);
  }
  if (!Array.isArray(basisRefs)) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires basis_refs to be an array of refs — no-write`, eventKind);
  }
  for (const ref of basisRefs) {
    if (typeof ref !== 'string' || ref.length === 0) {
      materializeFail('invalid-field', `semantic event ${eventKind} basis_refs entries must be non-empty refs — no-write`, eventKind);
    }
  }

  // Resolve the REAL durable source finding (exact fact_id, current relation).
  const findings = context.current.filter((fact) => fact.fact_kind === 'finding' && fact.fact_id === findingRef);
  if (findings.length === 0) {
    // (S98-C-T01 / PO-S98-C-03) A Review finding IDENTITY that resolves to
    // nothing names its SPARSE carrier: only the published Review Evidence
    // unit can hold it, so the identity's MES operational carrier (the only
    // dispositionable side) is what is missing, and the owner order that
    // produces it starts at `execute.stage_review`. Any other finding_ref
    // (CV / Task / integration / historical shapes) keeps the original text.
    const unresolvedReviewIdentity = reviewFindingIdentityOf(findingRef);
    const sparseHint =
      unresolvedReviewIdentity === undefined
        ? ''
        : ` — this finding_ref carries the canonical Review finding identity of stage ${JSON.stringify(unresolvedReviewIdentity.stageId)} (Review identity ${JSON.stringify(unresolvedReviewIdentity.identity)}), but the current relation holds no MES operational carrier for it: the Review dual-carrier chain is INCOMPLETE (the published Review Evidence unit is the identity authority and holds only the sparse Finding, never the operational carrier). The owner order is evidence publish → execute.stage_review → finding.disposition: materialize that Review's operational Finding through execute.stage_review with the same-Review-identity exact published unit (and the same (stage, cycle) Planning carriers in the same evidence_binding), then retry this same disposition request`;
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} finding_ref ${JSON.stringify(findingRef)} does not exact-resolve to a durable finding fact in the current relation${sparseHint} — no-write`,
      eventKind,
    );
  }
  if (findings.length > 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} finding_ref ${JSON.stringify(findingRef)} is ambiguous (${findings.length} durable findings) — no-write`,
      eventKind,
    );
  }

  const sourceFinding = findings[0];

  // (S98-C-T01 / PO-S98-C-03) Dual-carrier closure of the disposition source: a
  // sparse Finding that exists ONLY in the published Review Evidence is never
  // dispositionable. The MES operational carrier is the dispositionable side
  // (owner ④) and it exists only after that Review's own
  // `execute.stage_review` write, so a resolution onto a NON-DURABLE Evidence
  // view is refused with the SAME named prerequisite instead of being consumed
  // as if it were the durable finding (no silent sparse projection, no
  // disposition against an identity the MES side does not carry). A caller
  // that proves no durable membership (the direct two-argument handler
  // surface) keeps its historical behaviour, exactly like the other
  // durable-membership checks of this family.
  const durableFactIds = (context as { readonly durableFactIds?: ReadonlySet<string> }).durableFactIds;
  if (durableFactIds !== undefined && !durableFactIds.has(sourceFinding.fact_id)) {
    const sparseOrigin = reviewFindingIdentityOf(sourceFinding.fact_id);
    const originText =
      sparseOrigin === undefined
        ? 'a non-durable (published Git Evidence) carrier view'
        : `a non-durable (published Git Evidence) carrier view of Review identity ${JSON.stringify(sparseOrigin.identity)} of stage ${JSON.stringify(sparseOrigin.stageId)}`;
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} finding_ref ${JSON.stringify(findingRef)} resolves only to ${originText}, not to a durable MES operational finding in the current relation — the Review dual-carrier chain is INCOMPLETE (the Evidence carrier holds the sparse Finding; the dispositionable operational carrier does not exist): the owner order is evidence publish → execute.stage_review → finding.disposition, so materialize that Review's operational Finding through execute.stage_review with the same-Review-identity exact published unit (and the same (stage, cycle) Planning carriers in the same evidence_binding), then retry this same disposition request — no-write`,
      eventKind,
    );
  }

  // (S32-B-T01 / E2E-59) Production-entry unique Work source: a slice-scoped
  // disposition inherits its finding's real Work identity, so that identity
  // must be a canonical lane Work — a `mes:fact:work:` wrong-prefix identity
  // is never a legal current Work source, and the work_id must exact-resolve
  // to exactly ONE durable Work fact in the current relation. Stage-only
  // findings keep their historical compatibility (no lane Work to resolve).
  const sourceScope = sourceFinding.scope as Record<string, unknown> | undefined;
  if (typeof sourceScope?.slice_id === 'string' && sourceScope.slice_id.length > 0) {
    const findingWorkId = sourceFinding.work_id;
    if (typeof findingWorkId !== 'string' || !findingWorkId.startsWith('mes:work:')) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} source finding work_id ${JSON.stringify(findingWorkId)} is not a canonical mes:work: lane Work source (a mes:fact:work: wrong-prefix identity is never a legal current Work source) — no-write`,
        eventKind,
      );
    }
    // (S32-B-T01 bounded repair) Canonical lane Work identity scope binding: a
    // canonical mes:work: identity embeds its own (stage, slice) lane — a
    // foreign identity (another Stage or another Slice) is never this slice's
    // real lane Work even when it is unique.
    const embeddedLane = MES_LANE_WORK_ID_RE.exec(findingWorkId as string);
    if (
      embeddedLane !== null &&
      (embeddedLane[1] !== sourceScope.stage_id || embeddedLane[2] !== sourceScope.slice_id)
    ) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} source finding work_id ${JSON.stringify(findingWorkId)} is a foreign lane Work identity (embedded ${JSON.stringify(embeddedLane[1])}/${JSON.stringify(embeddedLane[2])}, finding scope ${JSON.stringify(sourceScope.stage_id)}/${JSON.stringify(sourceScope.slice_id)}) — no-write`,
        eventKind,
      );
    }
    const workFacts = context.current.filter((fact) => fact.fact_kind === 'work' && fact.work_id === findingWorkId);
    if (workFacts.length === 0) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} source finding work_id ${JSON.stringify(findingWorkId)} resolves to no durable Work fact in the current relation — no-write`,
        eventKind,
      );
    }
    if (workFacts.length > 1) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} source finding work_id ${JSON.stringify(findingWorkId)} is ambiguous (${workFacts.length} durable Work facts) — no-write`,
        eventKind,
      );
    }
    // (S32-B-T01 bounded repair) The resolved Work fact must itself be bound
    // to the source finding's own (stage, slice) scope — a Work fact bound to
    // another lane is foreign even when its identity string is unique.
    const workFact = workFacts[0];
    const workScope = workFact.scope as Record<string, unknown> | undefined;
    if (workScope?.stage_id !== sourceScope.stage_id || workScope?.slice_id !== sourceScope.slice_id) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} source finding work_id ${JSON.stringify(findingWorkId)} exact-resolves to a Work fact bound to another scope (${JSON.stringify(workScope?.stage_id)}/${JSON.stringify(workScope?.slice_id)} instead of ${JSON.stringify(sourceScope.stage_id)}/${JSON.stringify(sourceScope.slice_id)}) — no-write`,
        eventKind,
      );
    }
  }

  // Deterministic, replay-stable durable disposition identity.
  const identity = sourceIdentityDigest([
    findingRef,
    String(findingDisposition),
    acceptedRouteCode === null ? 'null' : String(acceptedRouteCode),
    String(resumeTarget),
    String(reason),
    canonicalStringify(basisRefs),
    // The carrying binding is disposition CONTENT, not transport: two
    // dispositions of one finding that carry it differently are different
    // durable relations and must not collapse onto one fact_id.
    canonicalStringify([
      carryingBinding ?? null,
      carryingTargetRef ?? null,
      carryingOwner ?? null,
      carryingStage ?? null,
      carryingReason ?? null,
    ]),
  ]);
  const dispositionRef = `mes:disposition:${sourceFinding.scope?.stage_id ?? 'S00'}:${identity}`;

  // Assemble the durable disposition via the existing builder (it re-validates
  // the decision, binds the finding claim verbatim, checks the accepted Plan
  // binding of the finding, and applies the VERIFIER_OVERREACH closure).
  let dispositionFact: MesFactEnvelope;
  try {
    dispositionFact = buildFindingDisposition({
      executionMode: 'NORMAL',
      created_by: 'brain',
      disposition_ref: dispositionRef,
      finding_ref: findingRef,
      finding_disposition: findingDisposition,
      claimed_route_code: sourceFinding.claimed_route_code,
      accepted_route_code: acceptedRouteCode,
      basis_refs: basisRefs,
      reason,
      resume_target: resumeTarget,
      ...(carryingBinding === undefined ? {} : { carrying_binding: carryingBinding }),
      ...(carryingTargetRef === undefined ? {} : { carrying_target_ref: carryingTargetRef }),
      ...(carryingOwner === undefined ? {} : { carrying_owner: carryingOwner }),
      ...(carryingStage === undefined ? {} : { carrying_stage: carryingStage }),
      ...(carryingReason === undefined ? {} : { carrying_reason: carryingReason }),
      finding: sourceFinding,
    });
  } catch (error) {
    // validateFindingDisposition / buildFindingDisposition raise
    // SchemaValidationError with a structured message.
    const detail = error instanceof Error ? error.message : String(error);
    materializeFail('invalid-field', `semantic event ${eventKind} disposition decision is invalid: ${detail} — no-write`, eventKind);
  }

  // (S85-A-T01 / PO-S85-A-05 / runtime.md finding-disposition-contract「承接
  // provenance 边（basis_refs）」) When a disposition actually names a Task
  // Result, that naming IS the carry edge of a bounded repair delivery: it must
  // name exactly ONE Result of its own Task, and that Result must be that Task's
  // CURRENT effective Result at this moment (same generation / attempt / Task).
  // A dangling Result identity or a stale pointer fails closed here. A
  // disposition that names no Task Result is not (yet) evidence of a repair —
  // the "missing edge" leg is judged where the edge is USED (the repair
  // re-acceptance), the only point where that fact is knowable.
  const carryEdge = validateDispositionCarryEdge({
    facts: context.current,
    disposition: {
      ref: String(dispositionFact.disposition_ref),
      fact: dispositionFact,
      basisRefs: [...(dispositionFact.basis_refs ?? [])],
    },
  });
  if (!carryEdge.ok) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} carry edge is not materializable (${carryEdge.failure.code}): ${carryEdge.failure.detail} — a carried repair disposition names exactly the current effective Result it supersedes (no-write)`,
      eventKind,
    );
  }

  // (S73-A-T01 / PO-S73-A-04) B3 carrying-target resolvability — executed HERE,
  // in the real disposition write path, never only in a helper's own test.
  //
  // `mes.md` (Finding disposition): "绑定缺失或目标不可解析不得判为已 disposition".
  // The carrying target is resolved against the tree the finding was raised on
  // (its own `git_basis.head`), so a substituted / dangling obligation cannot
  // close a disposition:
  //   - `resolvable`        → the write proceeds;
  //   - `unresolvable`      → typed no-write (the named obligation does not exist);
  //   - `unreadable-basis`  → typed no-write AS WELL, with its own distinct
  //     reason: a basis nobody can read cannot be confirmed, and "cannot be
  //     confirmed" is never promoted to "carried".
  if (typeof dispositionFact.carrying_target_ref === 'string') {
    const carryingRoot = context.root;
    const basisHead = sourceFinding.git_basis?.head;
    if (typeof carryingRoot !== 'string' || carryingRoot.length === 0 || typeof basisHead !== 'string' || basisHead.length === 0) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} cannot verify its carrying target: the disposition root and/or the source finding's git_basis.head are unavailable, so the carrying obligation is unverified (no-write)`,
        eventKind,
      );
    }
    const resolution = resolveCarryingTarget(carryingRoot, basisHead, dispositionFact.carrying_target_ref);
    if (resolution.kind === 'unresolvable') {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} carrying target is unresolvable: ${resolution.reason} — an unbound / dangling carrying obligation never closes a disposition (no-write)`,
        eventKind,
      );
    }
    if (resolution.kind === 'unreadable-basis') {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} carrying target is unverifiable: ${resolution.reason} — an unreadable basis is never treated as a resolvable obligation (no-write)`,
        eventKind,
      );
    }
  }

  // (S42-A-T02 / PO-S42-A-08) Closed-cycle HUMAN_REQUIRED creation gate.
  //
  // A legally CLOSED cycle is a finished history: its terminal is backed by the
  // same-generation accepted-stage supports of its own Plan, so a NEW
  // USER_DECISION_REQUIRED condition born on it would be a condition no legal
  // resolution can ever satisfy (any fresh REPLAN generation would destroy the
  // terminal's own support) — i.e. an unrepairable state created after the fact.
  // The gate therefore refuses the CREATION of such a condition at its real
  // birth point (this handler), before any fact is derived into the resulting
  // set, so there is no write-then-ignore and the closed cycle is never re-opened.
  //
  // Scope of the gate is deliberately minimal:
  //   - ONLY a newly derived ACCEPTED / USER_DECISION_REQUIRED disposition;
  //     every other route keeps its unchanged behavior (and its own owners);
  //   - an already-durable BYTE-IDENTICAL disposition of the same identity is an
  //     exact replay, not a creation, so replay stays idempotent;
  //   - closedness is asked of the single owner `isCycleClosed` over the folded
  //     context (durable ∪ evidence views ∪ bounded closure carriers assembled by
  //     `assembleCycleClosureContext`), never from a local boolean, threshold or
  //     second resolver, and NEVER from the open-condition set (folding
  //     HUMAN_REQUIRED into the closure rule would turn "file one more condition"
  //     into a way to re-open a cycle).
  // (S51-B-T04) Durable-side closedness scope of this handler (durable membership
  // + the ONE classification of this view).
  const supportScope = supportScopeOfContext(context);
  if (dispositionFact.finding_disposition === 'ACCEPTED' && dispositionFact.accepted_route_code === 'USER_DECISION_REQUIRED') {
    const cycle = dispositionFact.plan_binding?.delivery_cycle_id;
    if (typeof cycle === 'string' && cycle.length > 0 && isCycleClosed(context.current, cycle, supportScope)) {
      const durable = context.current.find((fact) => fact.fact_id === dispositionFact.fact_id);
      const isExactReplay = durable !== undefined && canonicalStringify(durable) === canonicalStringify(dispositionFact);
      if (!isExactReplay) {
        materializeFail(
          'binding-mismatch',
          `semantic event ${eventKind} refuses to CREATE a HUMAN_REQUIRED (USER_DECISION_REQUIRED) condition on the CLOSED cycle ${JSON.stringify(cycle)} — the cycle is closed by a legal matching terminal and a new condition there is unrepairable (any fresh REPLAN generation would invalidate that terminal's own accepted-stage support); a closed cycle is never re-opened by a new condition, and only a legal same-origin RESUME of an ALREADY existing condition, or a byte-identical exact replay, is admissible — no-write`,
          eventKind,
        );
      }
    }
  }

  // (S96-C-T01 / PO-S96-C-01, S113-A-T01 / PO-S113-A-01) REPAIR-ORDER GATE — an
  // `ACCEPTED` disposition whose `accepted_route_code` is `IMPLEMENTATION_DEFECT`
  // IS the durable normal repair authorization: it is what enables the producer
  // to write. `accepted_route_code` is the ONE routing signal (finding-
  // disposition-contract / `effectiveRoute`); `resume_target` is a separate
  // projection and never substitutes for it, so the gate keys on the route only
  // (no route↔target pairing table is introduced). contracts.md §4.4 / execute.md
  // §2.4 require the round's conclusion (CV `result` + Finding) to be
  // materialized FIRST and to bind the controlled tree the verifier actually
  // observed, so a NEW authorization is written only while that round's recorded
  // basis version still describes the live controlled tree of the SAME Work.
  // Every other branch keeps its pre-existing semantics: a PASS produces no
  // finding at all, a VERIFIER_OVERREACH (accepted_route_code null) / another
  // route authorizes no producer write, and an EXACT replay of an
  // already-durable disposition stays byte-identical (recorded history and
  // precise replay are never re-gated).
  // Scope: a LANE (Slice-scoped) finding authorizes writes inside a lane
  // worktree, so only those dispositions are repair authorizations. A stage-only
  // finding has no lane Work and no CV round to bind — it keeps its historical
  // compatibility exactly as the Work-identity check above does (unchanged).
  const laneScopedFinding =
    typeof sourceScope?.slice_id === 'string' && sourceScope.slice_id.length > 0;
  const authorizesProducerRepair =
    laneScopedFinding &&
    dispositionFact.finding_disposition === 'ACCEPTED' &&
    dispositionFact.accepted_route_code === 'IMPLEMENTATION_DEFECT';
  if (authorizesProducerRepair) {
    const durableDisposition = context.current.find((fact) => fact.fact_id === dispositionFact.fact_id);
    const isExactReplay =
      durableDisposition !== undefined &&
      canonicalStringify(durableDisposition) === canonicalStringify(dispositionFact);
    if (!isExactReplay) {
      // (F3) The finding's OWN accepted-Plan generation must BE the current
      // accepted generation of its own (stage, delivery cycle).
      //
      // `resolveRepairAuthorizationRound` below proves that the finding's Work is
      // the unique tip of its OWN Work lineage — and an OLD generation's attempt
      // always remains the unique tip of its own (generation-keyed) lineage, so
      // a lineage-tip proof alone can never see that the GENERATION was
      // superseded. A repair authorization written for such a finding would only
      // be caught much later, by the transaction's canonical exact-match (and a
      // stale evidence binding can even make the OLD generation look canonical).
      // The generation is therefore resolved HERE, through the ONE existing owner
      // (`probeCurrentAcceptedGeneration`: the same chain-tip / cohort rule every
      // other handler consumes — no second resolver, no second evidence reader),
      // over the SAME handler context the round resolution reads.
      const generationStage = sourceScope?.stage_id;
      const generationCycle = sourceFinding.plan_binding?.delivery_cycle_id;
      if (
        typeof generationStage !== 'string' ||
        generationStage.length === 0 ||
        typeof generationCycle !== 'string' ||
        generationCycle.length === 0
      ) {
        materializeFail(
          'binding-mismatch',
          `semantic event ${eventKind} refuses a NEW producer repair authorization: finding ${JSON.stringify(
            sourceFinding.fact_id,
          )} carries no accepted-Plan (stage, delivery cycle) generation identity, so its generation can never be proven current — an unprovable generation never authorizes a producer repair (no-write)`,
          eventKind,
        );
      }
      const currentGeneration = probeCurrentAcceptedGeneration(
        eventKind,
        context.current,
        generationStage,
        generationCycle,
      );
      if (currentGeneration === undefined) {
        materializeFail(
          'binding-mismatch',
          `semantic event ${eventKind} refuses a NEW producer repair authorization: no current accepted Plan generation of stage ${JSON.stringify(
            generationStage,
          )} cycle ${JSON.stringify(
            generationCycle,
          )} can be resolved from the current relation, so finding ${JSON.stringify(
            sourceFinding.fact_id,
          )} (bound to accepted Plan ${JSON.stringify(
            sourceFinding.plan_binding?.accepted_plan_ref,
          )} / digest ${JSON.stringify(
            sourceFinding.plan_binding?.plan_digest ?? null,
          )}) can never be proven to belong to the current accepted generation — a SUPERSEDED or unprovable generation never authorizes a repair (no-write)`,
          eventKind,
        );
      }
      const findingBinding = sourceFinding.plan_binding;
      const currentBinding = currentGeneration.plan_binding;
      if (
        findingBinding?.binding_stage !== 'accepted' ||
        currentBinding?.binding_stage !== 'accepted' ||
        !acceptedGenerationBindingMatches(findingBinding, currentBinding)
      ) {
        materializeFail(
          'binding-mismatch',
          `semantic event ${eventKind} refuses a NEW producer repair authorization: finding ${JSON.stringify(
            sourceFinding.fact_id,
          )} is bound to the accepted Plan generation ${JSON.stringify(
            findingBinding?.binding_stage === 'accepted' ? findingBinding.accepted_plan_ref : null,
          )}/${JSON.stringify(
            findingBinding?.binding_stage === 'accepted' ? (findingBinding.plan_digest ?? null) : null,
          )}, but the CURRENT accepted generation of stage ${JSON.stringify(
            generationStage,
          )} cycle ${JSON.stringify(
            generationCycle,
          )} is ${JSON.stringify(currentGeneration.fact_id)} binding ${JSON.stringify(
            currentBinding?.binding_stage === 'accepted' ? currentBinding.accepted_plan_ref : null,
          )}/${JSON.stringify(
            currentBinding?.binding_stage === 'accepted' ? (currentBinding.plan_digest ?? null) : null,
          )} — the finding belongs to a SUPERSEDED (non-current) generation, which never authorizes a repair (no-write)`,
          eventKind,
        );
      }
      const resolution = resolveRepairAuthorizationRound({ facts: context.current, finding: sourceFinding });
      if (!resolution.ok) {
        materializeFail(
          'binding-mismatch',
          `semantic event ${eventKind} refuses a NEW producer repair authorization (${resolution.code}): ${resolution.detail} — materialize that round's CV result and Finding first, then authorize the repair — no-write`,
          eventKind,
        );
      }
      // (S96-C-T01 / 方案 A) A lane that was integrated and CLEANED UP has no live
      // snapshot left: its Work worktree is gone, so the controlled tree is the one
      // the INTEGRATED commit carries (the tree the verifier observed, committed).
      // The derivation itself stays the CV owner's single implementation — this
      // handler only supplies WHICH integrated commit belongs to the round.
      const integrated = integratedCommitOfRepairRound(context.current, resolution.value, sourceScope);
      const observed = deriveControlledBasisVersion({
        owner: eventKind,
        root: context.root,
        worktreeRef: resolution.value.worktree,
        head: resolution.value.head,
        ...(integrated === undefined ? {} : { unreachableWorktreeCommit: integrated }),
      });
      if (observed.basis_diff_digest !== resolution.value.recorded_basis_diff_digest) {
        materializeFail(
          'binding-mismatch',
          `semantic event ${eventKind} refuses a NEW producer repair authorization: the actual controlled tree (${observed.tree_source}) at head ${JSON.stringify(
            resolution.value.head,
          )} derives basis version ${JSON.stringify(observed.basis_diff_digest)} but CV round ${JSON.stringify(
            resolution.value.round.fact_id,
          )} recorded ${JSON.stringify(
            resolution.value.recorded_basis_diff_digest,
          )} — expected (recorded round basis) ${JSON.stringify(
            resolution.value.recorded_basis_diff_digest,
          )} / actual (${observed.tree_source}) ${JSON.stringify(
            observed.basis_diff_digest,
          )}: a producer write landed after the verdict (late materialization or an early repair dispatch), so the recorded conclusion is not bound to the current tree, no-write`,
          eventKind,
        );
      }
    }
  }

  return { facts: [dispositionFact] };
};

/**
 * The ONE mechanical catalog entry of the Finding-disposition family.
 */
export const FINDING_DISPOSITION_ENTRY: MesSemanticEventCatalogEntry = {
  event_kind: FINDING_DISPOSITION_EVENT_KIND,
  caller_fields: [
    'finding_ref',
    'finding_disposition',
    'accepted_route_code',
    'basis_refs',
    'reason',
    'resume_target',
    // S73-A-T01 / PO-S73-A-04 (B3) — the carrying binding of a non-blocking
    // finding. Conditionally required (ACCEPTED) / forbidden
    // (VERIFIER_OVERREACH) by the decision seam this handler reuses, so it is a
    // caller field but not a static required caller field.
    'carrying_binding',
    'carrying_target_ref',
    'carrying_owner',
    'carrying_stage',
    'carrying_reason',
  ],
  required_caller_fields: ['finding_ref', 'finding_disposition', 'basis_refs', 'reason', 'resume_target'],
  runtime_derived_fields: [
    'disposition_ref',
    'fact_id',
    'work_id',
    'claimed_route_code',
    'finding',
    'source_finding',
    'plan_binding',
    'scope',
    'git_basis',
    'authority_refs',
  ],
  durable_outputs: [{ fact_kind: 'finding_disposition', mutability: 'immutable' }],
  reused_oracles: ['validateFindingDisposition', 'buildFindingDisposition'],
  forbidden_caller_fields: [
    'disposition_ref',
    'fact_id',
    'claimed_route_code',
    'finding',
    'source_finding',
    'plan_binding',
    'scope',
    'git_basis',
    'authority_refs',
    'facts',
    'route',
    'next_action',
  ],
  failure_codes: ['invalid-field', 'binding-mismatch', 'conflict', 'invalid-derived-fact', 'unreadable'],
  replay_identity: [
    'finding_ref',
    'finding_disposition',
    'accepted_route_code',
    'resume_target',
    'reason',
    'basis_refs',
    'carrying_binding',
    'carrying_target_ref',
    'carrying_owner',
    'carrying_stage',
    'carrying_reason',
  ],
  canonicalization: [
    'disposition_ref / fact_id = mes:disposition:<stage>:sha256(canonicalStringify(replay_identity)) (no timestamps, no snapshot digest, no insertion order)',
    'claimed_route_code carried verbatim from the durable source finding (evidence, never editable)',
    'accepted binding / scope / Git basis / authority_refs inherited from the source finding',
    'VERIFIER_OVERREACH closure (accepted_route_code null + resume_target verifier-lane) via buildFindingDisposition',
    "work_id (S32-B-T01 / E2E-59): a slice-scoped disposition inherits the durable source finding's real Work identity verbatim; the production entry requires a canonical mes:work: identity exact-resolving to ONE durable Work fact in the current relation (a mes:fact:work: wrong-prefix source, a missing or a duplicate Work are typed no-writes); stage-only findings keep their historical unbound compatibility",
  ],
  // The FINDING_DISPOSITION_DECLARATIONS link (contracts §1.1 嵌套闭集条款 ③):
  // the payload field NAMES are already caller_fields; this link only supplies
  // the carrying_* conditional presence and the carrying_binding enum from the
  // SAME declaration the validator and the envelope registry consume.
  payload_field_declarations: [{ attributes: FINDING_DISPOSITION_DECLARATIONS }],
};