/**
 * @proofloop/runtime — envelope registry: the static closed
 * kind → family schema module mapping (S15-E-T01 / PO-S15-E-01/02).
 *
 * This module is the SINGLE closed mapping between the agent-facing message
 * kind set and the family schema module that owns each kind's construct /
 * validate pair. It does NOT copy any family field rule or body (STATIC-11 /
 * STATIC-37 owner layering): each entry only REFERENCES the family module's
 * exported construct/validate functions, so the family module stays the sole
 * schema source.
 *
 * Closed contract (item-by-item equal, PO-S15-E-01):
 *   - the ENVELOPE_KINDS kind set == ENVELOPE_REGISTRY keys == the framework
 *     `public-mechanical-cli` machine declaration `envelope_entry_kinds`
 *     (.agents/contracts/framework/runtime.md) == the CLI static seam
 *     (tests/flow-evidence-cli-contract.test.mjs + mes-public-surface);
 *   - unknown kind / unknown field fail closed typed (existing §7 code
 *     RESULT_INVALID via the same EnvelopeValidationError as the families) —
 *     the entry never writes MES/Git/files, never routes, never dispatches
 *     (S15 Stage default discipline; E2E-33).
 *
 * No filesystem / Git / MES writer is imported here: this module only wires
 * the pure family construct/validate pairs, so it structurally cannot write.
 */
import {
  constructWorkerResultEnvelope,
  validateWorkerResultEnvelope,
  constructTaskResultAckEnvelope,
  validateTaskResultAckEnvelope,
  constructCvResultEnvelope,
  validateCvResultEnvelope,
  constructFindingDispositionEnvelope,
  validateFindingDispositionEnvelope,
  constructCvDispatchEnvelope,
  validateCvDispatchEnvelope,
  constructWorkerBlockerEnvelope,
  validateWorkerBlockerEnvelope,
} from './worker-cv-family';
import {
  constructSliceWorkPacketEnvelope,
  validateSliceWorkPacketEnvelope,
  constructJitReadSetEnvelope,
  validateJitReadSetEnvelope,
  constructRepairWorkPacketEnvelope,
  validateRepairWorkPacketEnvelope,
} from './work-packet-family';
import {
  constructCandidatePlanReadyEnvelope,
  validateCandidatePlanReadyEnvelope,
  constructPlannerDispatchEnvelope,
  validatePlannerDispatchEnvelope,
} from './planner-message';
import {
  constructSpvResultEnvelope,
  validateSpvResultEnvelope,
  constructSpvDispatchEnvelope,
  validateSpvDispatchEnvelope,
} from './spv-result';
import {
  constructReviewEnvelope,
  validateReviewEnvelope,
  constructStageReviewerDispatchEnvelope,
  validateStageReviewerDispatchEnvelope,
} from './review-envelope';
import {
  constructOrdinaryDirectPacketEnvelope,
  validateOrdinaryDirectPacketEnvelope,
  constructPointerRepairPacketEnvelope,
  validatePointerRepairPacketEnvelope,
  constructGeneralResultEnvelope,
  validateGeneralResultEnvelope,
  constructGeneralTypedBlockerEnvelope,
  validateGeneralTypedBlockerEnvelope,
} from './general-message';
import {
  constructResearcherResultNormalEnvelope,
  validateResearcherResultNormalEnvelope,
  constructResearcherRouteEnvelope,
  validateResearcherRouteEnvelope,
  constructPrototypeDispatchEnvelope,
  validatePrototypeDispatchEnvelope,
  constructPrototypeResultNormalEnvelope,
  validatePrototypeResultNormalEnvelope,
  constructPrototypeRouteEnvelope,
  validatePrototypeRouteEnvelope,
  constructResearcherDispatchEnvelope,
  validateResearcherDispatchEnvelope,
} from './research-prototype-message';
import type { EnvelopePayload } from './mechanism';
import type { TaskResultAckInput } from '../execute/task-result-ack';

// ---------------------------------------------------------------------------
// Closed message kind set (the agent-facing kind identifiers).
// ---------------------------------------------------------------------------

/**
 * The closed message kind set — every registered family kind, exactly once.
 * Item-by-item equal to the framework machine declaration
 * `envelope_entry_kinds` and to the ENVELOPE_REGISTRY keys (PO-S15-E-01).
 */
export const ENVELOPE_KINDS = [
  'worker_result',
  'task_result_ack',
  'cv_result',
  'finding_disposition',
  'slice_work_packet',
  'jit_read_set',
  'repair_work_packet',
  'candidate_plan_ready',
  'spv_result',
  'review_result_envelope',
  'general_ordinary_direct',
  'general_pointer_repair',
  'general_result',
  'general_typed_blocker',
  'researcher_result_normal',
  'researcher_route',
  'prototype_dispatch',
  'prototype_result_normal',
  'prototype_route',
  'planner_dispatch',
  'spv_dispatch',
  'researcher_dispatch',
  'cv_dispatch',
  'stage_reviewer_dispatch',
  'worker_blocker',
] as const;

export type EnvelopeKind = (typeof ENVELOPE_KINDS)[number];

/** Canonical family module basename owning a kind's single schema source. */
export type EnvelopeFamilyName =
  | 'worker-cv-family'
  | 'work-packet-family'
  | 'planner-message'
  | 'spv-result'
  | 'review-envelope'
  | 'general-message'
  | 'research-prototype-message';

/** One closed registry entry: kind → the family schema module's construct/validate pair. */
export interface EnvelopeRegistryEntry {
  readonly kind: EnvelopeKind;
  /** Canonical family module basename (the sole schema source; no rule copied here). */
  readonly family: EnvelopeFamilyName;
  /** Same-source produce of the SEND content (family construct; input untouched on success). */
  readonly construct: (input: unknown) => EnvelopePayload;
  /** Same-source receive-side check (family validate). */
  readonly validate: (value: unknown) => EnvelopePayload;
}

// ---------------------------------------------------------------------------
// Signature adapters (type-level only — the family function IS the executor).
// ---------------------------------------------------------------------------

/** The family function result is a plain object envelope; adapt the typed return. */
function payload(value: unknown): EnvelopePayload {
  return value as unknown as EnvelopePayload;
}

// ---------------------------------------------------------------------------
// The closed registry — every kind maps to exactly one family schema module.
// ---------------------------------------------------------------------------

export const ENVELOPE_REGISTRY: Readonly<Record<EnvelopeKind, EnvelopeRegistryEntry>> = {
  worker_result: {
    kind: 'worker_result',
    family: 'worker-cv-family',
    construct: constructWorkerResultEnvelope,
    validate: (value: unknown) => payload(validateWorkerResultEnvelope(value)),
  },
  task_result_ack: {
    kind: 'task_result_ack',
    family: 'worker-cv-family',
    construct: (input: unknown) => payload(constructTaskResultAckEnvelope(input as TaskResultAckInput)),
    validate: validateTaskResultAckEnvelope,
  },
  cv_result: {
    kind: 'cv_result',
    family: 'worker-cv-family',
    construct: (input: unknown) => payload(constructCvResultEnvelope(input)),
    validate: (value: unknown) => payload(validateCvResultEnvelope(value)),
  },
  finding_disposition: {
    kind: 'finding_disposition',
    family: 'worker-cv-family',
    construct: (input: unknown) => payload(constructFindingDispositionEnvelope(input)),
    validate: (value: unknown) => payload(validateFindingDispositionEnvelope(value)),
  },
  slice_work_packet: {
    kind: 'slice_work_packet',
    family: 'work-packet-family',
    construct: constructSliceWorkPacketEnvelope,
    validate: (value: unknown) => payload(validateSliceWorkPacketEnvelope(value)),
  },
  jit_read_set: {
    kind: 'jit_read_set',
    family: 'work-packet-family',
    construct: constructJitReadSetEnvelope,
    validate: (value: unknown) => payload(validateJitReadSetEnvelope(value)),
  },
  repair_work_packet: {
    kind: 'repair_work_packet',
    family: 'work-packet-family',
    construct: constructRepairWorkPacketEnvelope,
    validate: (value: unknown) => payload(validateRepairWorkPacketEnvelope(value)),
  },
  candidate_plan_ready: {
    kind: 'candidate_plan_ready',
    family: 'planner-message',
    construct: constructCandidatePlanReadyEnvelope,
    validate: validateCandidatePlanReadyEnvelope,
  },
  spv_result: {
    kind: 'spv_result',
    family: 'spv-result',
    construct: constructSpvResultEnvelope,
    validate: validateSpvResultEnvelope,
  },
  review_result_envelope: {
    kind: 'review_result_envelope',
    family: 'review-envelope',
    construct: constructReviewEnvelope,
    validate: validateReviewEnvelope,
  },
  general_ordinary_direct: {
    kind: 'general_ordinary_direct',
    family: 'general-message',
    construct: constructOrdinaryDirectPacketEnvelope,
    validate: validateOrdinaryDirectPacketEnvelope,
  },
  general_pointer_repair: {
    kind: 'general_pointer_repair',
    family: 'general-message',
    construct: constructPointerRepairPacketEnvelope,
    validate: validatePointerRepairPacketEnvelope,
  },
  general_result: {
    kind: 'general_result',
    family: 'general-message',
    construct: constructGeneralResultEnvelope,
    validate: validateGeneralResultEnvelope,
  },
  general_typed_blocker: {
    kind: 'general_typed_blocker',
    family: 'general-message',
    construct: constructGeneralTypedBlockerEnvelope,
    validate: validateGeneralTypedBlockerEnvelope,
  },
  researcher_result_normal: {
    kind: 'researcher_result_normal',
    family: 'research-prototype-message',
    construct: constructResearcherResultNormalEnvelope,
    validate: validateResearcherResultNormalEnvelope,
  },
  researcher_route: {
    kind: 'researcher_route',
    family: 'research-prototype-message',
    construct: constructResearcherRouteEnvelope,
    validate: validateResearcherRouteEnvelope,
  },
  prototype_dispatch: {
    kind: 'prototype_dispatch',
    family: 'research-prototype-message',
    construct: constructPrototypeDispatchEnvelope,
    validate: validatePrototypeDispatchEnvelope,
  },
  prototype_result_normal: {
    kind: 'prototype_result_normal',
    family: 'research-prototype-message',
    construct: constructPrototypeResultNormalEnvelope,
    validate: validatePrototypeResultNormalEnvelope,
  },
  prototype_route: {
    kind: 'prototype_route',
    family: 'research-prototype-message',
    construct: constructPrototypeRouteEnvelope,
    validate: validatePrototypeRouteEnvelope,
  },
  planner_dispatch: {
    kind: 'planner_dispatch',
    family: 'planner-message',
    construct: constructPlannerDispatchEnvelope,
    validate: validatePlannerDispatchEnvelope,
  },
  spv_dispatch: {
    kind: 'spv_dispatch',
    family: 'spv-result',
    construct: constructSpvDispatchEnvelope,
    validate: validateSpvDispatchEnvelope,
  },
  researcher_dispatch: {
    kind: 'researcher_dispatch',
    family: 'research-prototype-message',
    construct: constructResearcherDispatchEnvelope,
    validate: validateResearcherDispatchEnvelope,
  },
  cv_dispatch: {
    kind: 'cv_dispatch',
    family: 'worker-cv-family',
    construct: constructCvDispatchEnvelope,
    validate: validateCvDispatchEnvelope,
  },
  stage_reviewer_dispatch: {
    kind: 'stage_reviewer_dispatch',
    family: 'review-envelope',
    construct: constructStageReviewerDispatchEnvelope,
    validate: validateStageReviewerDispatchEnvelope,
  },
  worker_blocker: {
    kind: 'worker_blocker',
    family: 'worker-cv-family',
    construct: constructWorkerBlockerEnvelope,
    validate: validateWorkerBlockerEnvelope,
  },
};

/** Closed kind guard (fail closed on anything outside ENVELOPE_KINDS). */
export function isEnvelopeKind(value: unknown): value is EnvelopeKind {
  return typeof value === 'string' && (ENVELOPE_KINDS as readonly string[]).includes(value);
}
