/**
 * @proofloop/runtime — mechanical catalog family: Finding disposition
 * (R3-C / G6, ADR-026 / E2E-33 / STATIC-41, .agents/contracts/framework/runtime.md#/entities/finding-disposition-contract,
 * .agents/contracts/framework/runtime.md#/entities/mes-operational-transaction-boundary).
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
import { isCycleClosed } from './cycle';
import { materializeFail } from './materialization-error';
import {
  buildFindingDisposition,
  validateFindingDisposition,
} from '../execute/finding-disposition';
import type {
  MesSemanticEvent,
  MesSemanticEventCatalogEntry,
  MesSemanticEventHandler,
  MesSemanticEventMaterialization,
} from './semantic-event';
import type { MesFactEnvelope } from './types';
import { sourceIdentityDigest, payloadString, isNonEmptyString } from './semantic-event-common';
import { MES_LANE_WORK_ID_RE } from '../execute/constants';

/** The one Finding-disposition event kind. */
export const FINDING_DISPOSITION_EVENT_KIND = 'finding.disposition';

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
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} finding_ref ${JSON.stringify(findingRef)} does not exact-resolve to a durable finding fact in the current relation — no-write`,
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
      finding: sourceFinding,
    });
  } catch (error) {
    // validateFindingDisposition / buildFindingDisposition raise
    // SchemaValidationError with a structured message.
    const detail = error instanceof Error ? error.message : String(error);
    materializeFail('invalid-field', `semantic event ${eventKind} disposition decision is invalid: ${detail} — no-write`, eventKind);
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
  if (dispositionFact.finding_disposition === 'ACCEPTED' && dispositionFact.accepted_route_code === 'USER_DECISION_REQUIRED') {
    const cycle = dispositionFact.plan_binding?.delivery_cycle_id;
    if (typeof cycle === 'string' && cycle.length > 0 && isCycleClosed(context.current, cycle)) {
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

  return { facts: [dispositionFact] };
};

/**
 * The ONE mechanical catalog entry of the Finding-disposition family.
 */
export const FINDING_DISPOSITION_ENTRY: MesSemanticEventCatalogEntry = {
  event_kind: FINDING_DISPOSITION_EVENT_KIND,
  caller_fields: ['finding_ref', 'finding_disposition', 'accepted_route_code', 'basis_refs', 'reason', 'resume_target'],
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
  replay_identity: ['finding_ref', 'finding_disposition', 'accepted_route_code', 'resume_target', 'reason', 'basis_refs'],
  canonicalization: [
    'disposition_ref / fact_id = mes:disposition:<stage>:sha256(canonicalStringify(replay_identity)) (no timestamps, no snapshot digest, no insertion order)',
    'claimed_route_code carried verbatim from the durable source finding (evidence, never editable)',
    'accepted binding / scope / Git basis / authority_refs inherited from the source finding',
    'VERIFIER_OVERREACH closure (accepted_route_code null + resume_target verifier-lane) via buildFindingDisposition',
    "work_id (S32-B-T01 / E2E-59): a slice-scoped disposition inherits the durable source finding's real Work identity verbatim; the production entry requires a canonical mes:work: identity exact-resolving to ONE durable Work fact in the current relation (a mes:fact:work: wrong-prefix source, a missing or a duplicate Work are typed no-writes); stage-only findings keep their historical unbound compatibility",
  ],
};