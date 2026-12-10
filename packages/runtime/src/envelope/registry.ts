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
 *     (.agents/contracts/brain/automation/runtime.md) == the CLI static seam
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
  ACK_SCHEMA,
  CV_DISPATCH_SCHEMA,
  WORKER_BLOCKER_SCHEMA,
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
  CANDIDATE_PLAN_READY_SCHEMA,
  PLANNER_DISPATCH_SCHEMA,
} from './planner-message';
import {
  constructSpvResultEnvelope,
  validateSpvResultEnvelope,
  constructSpvDispatchEnvelope,
  validateSpvDispatchEnvelope,
  SPV_RESULT_SCHEMA,
  SPV_DISPATCH_SCHEMA,
} from './spv-result';
import {
  constructReviewEnvelope,
  validateReviewEnvelope,
  constructStageReviewerDispatchEnvelope,
  validateStageReviewerDispatchEnvelope,
  REVIEW_SCHEMA,
  STAGE_REVIEWER_DISPATCH_SCHEMA,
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
  constructGeneralCloseoutDispatchEnvelope,
  validateGeneralCloseoutDispatchEnvelope,
  constructGeneralCloseoutResultEnvelope,
  validateGeneralCloseoutResultEnvelope,
  ORDINARY_DIRECT_SCHEMA,
  POINTER_REPAIR_SCHEMA,
  GENERAL_RESULT_SCHEMA,
  GENERAL_TYPED_BLOCKER_SCHEMA,
  GENERAL_CLOSEOUT_DISPATCH_SCHEMA,
  GENERAL_CLOSEOUT_RESULT_SCHEMA,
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
  RESEARCHER_RESULT_NORMAL_SCHEMA,
  RESEARCHER_ROUTE_SCHEMA,
  PROTOTYPE_DISPATCH_SCHEMA,
  PROTOTYPE_RESULT_NORMAL_SCHEMA,
  PROTOTYPE_ROUTE_SCHEMA,
  RESEARCHER_DISPATCH_SCHEMA,
} from './research-prototype-message';
import {
  constructAuthorityContributionEnvelope,
  validateAuthorityContributionEnvelope,
  constructContributionCompleteEnvelope,
  validateContributionCompleteEnvelope,
  AUTHORITY_CONTRIBUTION_SCHEMA,
  CONTRIBUTION_COMPLETE_SCHEMA,
} from './authority-contribution-message';
import type { EnvelopeFieldDeclaration, EnvelopePayload, EnvelopeSchema } from './mechanism';
import type { TaskResultAckInput } from '../execute/task-result-ack';
import { SLICE_PACKET_DECLARATIONS, JIT_READ_SET_DECLARATIONS, REPAIR_PACKET_DECLARATIONS } from '../execute/work-packet';
import { WORKER_RESULT_DECLARATIONS } from '../execute/task-result';
import { CV_RESULT_DECLARATIONS } from '../execute/cv-result';
import { FINDING_DISPOSITION_DECLARATIONS } from '../execute/finding-disposition';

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
  'general_closeout_dispatch',
  'general_closeout_result',
  'authority_contribution',
  'contribution_complete',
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
  | 'research-prototype-message'
  | 'authority-contribution-message';

/** One closed registry entry: kind → the family schema module's construct/validate pair + its ONE field declaration. */
/**
 * The closed ownership set of a kind's `actionToken` (S94-C repair): every kind
 * whose declaration requires the field states exactly one of these, and no kind
 * without the field states either.
 */
export type EnvelopeActionTokenOwner = 'lane' | 'dispatch';
export interface EnvelopeRegistryEntry {
  readonly kind: EnvelopeKind;
  /** Canonical family module basename (the sole schema source; no rule copied here). */
  readonly family: EnvelopeFamilyName;
  /** Same-source produce of the SEND content (family construct; input untouched on success). */
  readonly construct: (input: unknown) => EnvelopePayload;
  /** Same-source receive-side check (family validate). */
  readonly validate: (value: unknown) => EnvelopePayload;
  /**
   * (S57-A-T01 / PO-S57-A-01) The kind's closed field declaration — field name,
   * requiredness (`required` / `optional` / a family presence condition) and
   * enum value set. It is a REFERENCE to the one declaration source, never a
   * copied list: the family schema's own `declaration.fields` for a declared
   * kind, or the owning execute module's declarative constant for the six
   * hand-written kinds. Consumers (the S57-B shape query) read the closed set
   * from here instead of maintaining a literal list.
   */
  readonly fields: readonly EnvelopeFieldDeclaration[];
  /**
   * (S94-C repair) WHO owns this kind's `actionToken` — stated here, next to the
   * kind's one field declaration, for EVERY kind whose declaration requires the
   * field. It is the single ownership source the dispatch derivations consult:
   *   - `lane`: the packet rides a Slice-lane token, so its value is the
   *     `at-lane-v1-` identity of the lane entry. It NEVER gets an independent
   *     `at-dispatch-v1-` value (that would be a second identity for one packet).
   *   - `dispatch`: the value comes from the §2.1.7 dispatch derivation — either
   *     the packet IS the dispatch (one of the four classes) or it echoes the
   *     dispatch value it answers.
   * Absent for every kind whose declaration carries no `actionToken`. The
   * closed-per-kind invariant below fails closed at load time if a kind is added
   * without stating its owner, or states an owner without carrying the token.
   */
  readonly actionTokenOwner?: EnvelopeActionTokenOwner;
}

// ---------------------------------------------------------------------------
// Signature adapters (type-level only — the family function IS the executor).
// ---------------------------------------------------------------------------

/** The family function result is a plain object envelope; adapt the typed return. */
function payload(value: unknown): EnvelopePayload {
  return value as unknown as EnvelopePayload;
}

// ---------------------------------------------------------------------------
// kind → field declaration link (S57-A-T01 / PO-S57-A-01).
//
// The 29 kinds are covered by three mechanical shapes:
//   - 20 kinds whose family schema declaration is SAME-NAMED (resolved through
//     `DECLARED_SCHEMA_BY_NAME`, no mapping entry needed);
//   - 3 kinds whose family declaration is differently named (`*_packet`),
//     linked by the explicit name mapping below (the mapping names a
//     declaration; it never carries a field list);
//   - 6 kinds with no `defineEnvelopeSchema` declaration, linked to the
//     declarative field constant of their owning execute module.
// No field list is copied here: every entry holds the owner's own object.
// ---------------------------------------------------------------------------

/** The 23 family schema declarations that own a declared kind's field set. */
const DECLARED_SCHEMA_SOURCES: readonly EnvelopeSchema[] = [
  ACK_SCHEMA,
  CV_DISPATCH_SCHEMA,
  WORKER_BLOCKER_SCHEMA,
  CANDIDATE_PLAN_READY_SCHEMA,
  PLANNER_DISPATCH_SCHEMA,
  RESEARCHER_RESULT_NORMAL_SCHEMA,
  RESEARCHER_ROUTE_SCHEMA,
  PROTOTYPE_RESULT_NORMAL_SCHEMA,
  PROTOTYPE_ROUTE_SCHEMA,
  RESEARCHER_DISPATCH_SCHEMA,
  REVIEW_SCHEMA,
  STAGE_REVIEWER_DISPATCH_SCHEMA,
  SPV_RESULT_SCHEMA,
  SPV_DISPATCH_SCHEMA,
  GENERAL_RESULT_SCHEMA,
  GENERAL_TYPED_BLOCKER_SCHEMA,
  GENERAL_CLOSEOUT_DISPATCH_SCHEMA,
  GENERAL_CLOSEOUT_RESULT_SCHEMA,
  AUTHORITY_CONTRIBUTION_SCHEMA,
  CONTRIBUTION_COMPLETE_SCHEMA,
  ORDINARY_DIRECT_SCHEMA,
  POINTER_REPAIR_SCHEMA,
  PROTOTYPE_DISPATCH_SCHEMA,
];

/** declaration name → the family's ONE schema object (no rule copied). */
const DECLARED_SCHEMA_BY_NAME: ReadonlyMap<string, EnvelopeSchema> = new Map(
  DECLARED_SCHEMA_SOURCES.map((schema) => [schema.declaration.name, schema] as const),
);

/**
 * Explicit kind → declaration-name mapping for the three kinds whose family
 * declaration is named `*_packet`. The mapping names a declaration only; it
 * never restates a field.
 */
export const ENVELOPE_KIND_DECLARATION_ALIASES: Readonly<Partial<Record<EnvelopeKind, string>>> = {
  general_ordinary_direct: 'general_ordinary_direct_packet',
  general_pointer_repair: 'general_pointer_repair_packet',
  prototype_dispatch: 'prototype_dispatch_packet',
};

/** The six hand-written kinds' declarative field sets (owning execute modules). */
const IMPLEMENTED_KIND_DECLARATIONS: Readonly<Partial<Record<EnvelopeKind, readonly EnvelopeFieldDeclaration[]>>> = {
  slice_work_packet: SLICE_PACKET_DECLARATIONS,
  jit_read_set: JIT_READ_SET_DECLARATIONS,
  repair_work_packet: REPAIR_PACKET_DECLARATIONS,
  worker_result: WORKER_RESULT_DECLARATIONS,
  cv_result: CV_RESULT_DECLARATIONS,
  finding_disposition: FINDING_DISPOSITION_DECLARATIONS,
};

/**
 * Resolve the ONE declared field set of a kind. A kind with a hand-written
 * declaration links its owner constant; a declared kind links the family schema
 * declaration (same-named, or through the explicit `*_packet` alias). A kind
 * with no reachable declaration fails closed at definition time.
 */
function declarationFieldsOf(kind: EnvelopeKind): readonly EnvelopeFieldDeclaration[] {
  const implemented = IMPLEMENTED_KIND_DECLARATIONS[kind];
  if (implemented !== undefined) return implemented;
  const declarationName = ENVELOPE_KIND_DECLARATION_ALIASES[kind] ?? kind;
  const schema = DECLARED_SCHEMA_BY_NAME.get(declarationName);
  if (schema === undefined) {
    throw new Error(
      `envelope kind ${JSON.stringify(kind)} has no field declaration source (declaration ${JSON.stringify(declarationName)})`,
    );
  }
  return schema.declaration.fields;
}

// ---------------------------------------------------------------------------
// The closed registry — every kind maps to exactly one family schema module.
// ---------------------------------------------------------------------------
export const ENVELOPE_REGISTRY: Readonly<Record<EnvelopeKind, EnvelopeRegistryEntry>> = {
  worker_result: {
    kind: 'worker_result',
    actionTokenOwner: 'lane',
    fields: declarationFieldsOf('worker_result'),
    family: 'worker-cv-family',
    construct: constructWorkerResultEnvelope,
    validate: (value: unknown) => payload(validateWorkerResultEnvelope(value)),
  },
  task_result_ack: {
    kind: 'task_result_ack',
    actionTokenOwner: 'lane',
    fields: declarationFieldsOf('task_result_ack'),
    family: 'worker-cv-family',
    construct: (input: unknown) => payload(constructTaskResultAckEnvelope(input as TaskResultAckInput)),
    validate: validateTaskResultAckEnvelope,
  },
  cv_result: {
    kind: 'cv_result',
    actionTokenOwner: 'lane',
    fields: declarationFieldsOf('cv_result'),
    family: 'worker-cv-family',
    construct: (input: unknown) => payload(constructCvResultEnvelope(input)),
    validate: (value: unknown) => payload(validateCvResultEnvelope(value)),
  },
  finding_disposition: {
    kind: 'finding_disposition',
    fields: declarationFieldsOf('finding_disposition'),
    family: 'worker-cv-family',
    construct: (input: unknown) => payload(constructFindingDispositionEnvelope(input)),
    validate: (value: unknown) => payload(validateFindingDispositionEnvelope(value)),
  },
  slice_work_packet: {
    kind: 'slice_work_packet',
    actionTokenOwner: 'lane',
    fields: declarationFieldsOf('slice_work_packet'),
    family: 'work-packet-family',
    construct: constructSliceWorkPacketEnvelope,
    validate: (value: unknown) => payload(validateSliceWorkPacketEnvelope(value)),
  },
  jit_read_set: {
    kind: 'jit_read_set',
    actionTokenOwner: 'lane',
    fields: declarationFieldsOf('jit_read_set'),
    family: 'work-packet-family',
    construct: constructJitReadSetEnvelope,
    validate: (value: unknown) => payload(validateJitReadSetEnvelope(value)),
  },
  repair_work_packet: {
    kind: 'repair_work_packet',
    actionTokenOwner: 'lane',
    fields: declarationFieldsOf('repair_work_packet'),
    family: 'work-packet-family',
    construct: constructRepairWorkPacketEnvelope,
    validate: (value: unknown) => payload(validateRepairWorkPacketEnvelope(value)),
  },
  candidate_plan_ready: {
    kind: 'candidate_plan_ready',
    actionTokenOwner: 'dispatch',
    fields: declarationFieldsOf('candidate_plan_ready'),
    family: 'planner-message',
    construct: constructCandidatePlanReadyEnvelope,
    validate: validateCandidatePlanReadyEnvelope,
  },
  spv_result: {
    kind: 'spv_result',
    actionTokenOwner: 'dispatch',
    fields: declarationFieldsOf('spv_result'),
    family: 'spv-result',
    construct: constructSpvResultEnvelope,
    validate: validateSpvResultEnvelope,
  },
  review_result_envelope: {
    kind: 'review_result_envelope',
    actionTokenOwner: 'dispatch',
    fields: declarationFieldsOf('review_result_envelope'),
    family: 'review-envelope',
    construct: constructReviewEnvelope,
    validate: validateReviewEnvelope,
  },
  general_ordinary_direct: {
    kind: 'general_ordinary_direct',
    fields: declarationFieldsOf('general_ordinary_direct'),
    family: 'general-message',
    construct: constructOrdinaryDirectPacketEnvelope,
    validate: validateOrdinaryDirectPacketEnvelope,
  },
  general_pointer_repair: {
    kind: 'general_pointer_repair',
    actionTokenOwner: 'lane',
    fields: declarationFieldsOf('general_pointer_repair'),
    family: 'general-message',
    construct: constructPointerRepairPacketEnvelope,
    validate: validatePointerRepairPacketEnvelope,
  },
  general_result: {
    kind: 'general_result',
    fields: declarationFieldsOf('general_result'),
    family: 'general-message',
    construct: constructGeneralResultEnvelope,
    validate: validateGeneralResultEnvelope,
  },
  general_typed_blocker: {
    kind: 'general_typed_blocker',
    fields: declarationFieldsOf('general_typed_blocker'),
    family: 'general-message',
    construct: constructGeneralTypedBlockerEnvelope,
    validate: validateGeneralTypedBlockerEnvelope,
  },
  general_closeout_dispatch: {
    kind: 'general_closeout_dispatch',
    fields: declarationFieldsOf('general_closeout_dispatch'),
    family: 'general-message',
    construct: constructGeneralCloseoutDispatchEnvelope,
    validate: validateGeneralCloseoutDispatchEnvelope,
  },
  general_closeout_result: {
    kind: 'general_closeout_result',
    fields: declarationFieldsOf('general_closeout_result'),
    family: 'general-message',
    construct: constructGeneralCloseoutResultEnvelope,
    validate: validateGeneralCloseoutResultEnvelope,
  },
  authority_contribution: {
    kind: 'authority_contribution',
    actionTokenOwner: 'dispatch',
    fields: declarationFieldsOf('authority_contribution'),
    family: 'authority-contribution-message',
    construct: constructAuthorityContributionEnvelope,
    validate: validateAuthorityContributionEnvelope,
  },
  contribution_complete: {
    kind: 'contribution_complete',
    fields: declarationFieldsOf('contribution_complete'),
    family: 'authority-contribution-message',
    construct: constructContributionCompleteEnvelope,
    validate: validateContributionCompleteEnvelope,
  },
  researcher_result_normal: {
    kind: 'researcher_result_normal',
    fields: declarationFieldsOf('researcher_result_normal'),
    family: 'research-prototype-message',
    construct: constructResearcherResultNormalEnvelope,
    validate: validateResearcherResultNormalEnvelope,
  },
  researcher_route: {
    kind: 'researcher_route',
    fields: declarationFieldsOf('researcher_route'),
    family: 'research-prototype-message',
    construct: constructResearcherRouteEnvelope,
    validate: validateResearcherRouteEnvelope,
  },
  prototype_dispatch: {
    kind: 'prototype_dispatch',
    actionTokenOwner: 'dispatch',
    fields: declarationFieldsOf('prototype_dispatch'),
    family: 'research-prototype-message',
    construct: constructPrototypeDispatchEnvelope,
    validate: validatePrototypeDispatchEnvelope,
  },
  prototype_result_normal: {
    kind: 'prototype_result_normal',
    fields: declarationFieldsOf('prototype_result_normal'),
    family: 'research-prototype-message',
    construct: constructPrototypeResultNormalEnvelope,
    validate: validatePrototypeResultNormalEnvelope,
  },
  prototype_route: {
    kind: 'prototype_route',
    fields: declarationFieldsOf('prototype_route'),
    family: 'research-prototype-message',
    construct: constructPrototypeRouteEnvelope,
    validate: validatePrototypeRouteEnvelope,
  },
  planner_dispatch: {
    kind: 'planner_dispatch',
    actionTokenOwner: 'dispatch',
    fields: declarationFieldsOf('planner_dispatch'),
    family: 'planner-message',
    construct: constructPlannerDispatchEnvelope,
    validate: validatePlannerDispatchEnvelope,
  },
  spv_dispatch: {
    kind: 'spv_dispatch',
    actionTokenOwner: 'dispatch',
    fields: declarationFieldsOf('spv_dispatch'),
    family: 'spv-result',
    construct: constructSpvDispatchEnvelope,
    validate: validateSpvDispatchEnvelope,
  },
  researcher_dispatch: {
    kind: 'researcher_dispatch',
    actionTokenOwner: 'dispatch',
    fields: declarationFieldsOf('researcher_dispatch'),
    family: 'research-prototype-message',
    construct: constructResearcherDispatchEnvelope,
    validate: validateResearcherDispatchEnvelope,
  },
  cv_dispatch: {
    kind: 'cv_dispatch',
    actionTokenOwner: 'lane',
    fields: declarationFieldsOf('cv_dispatch'),
    family: 'worker-cv-family',
    construct: constructCvDispatchEnvelope,
    validate: validateCvDispatchEnvelope,
  },
  stage_reviewer_dispatch: {
    kind: 'stage_reviewer_dispatch',
    actionTokenOwner: 'dispatch',
    fields: declarationFieldsOf('stage_reviewer_dispatch'),
    family: 'review-envelope',
    construct: constructStageReviewerDispatchEnvelope,
    validate: validateStageReviewerDispatchEnvelope,
  },
  worker_blocker: {
    kind: 'worker_blocker',
    fields: declarationFieldsOf('worker_blocker'),
    family: 'worker-cv-family',
    construct: constructWorkerBlockerEnvelope,
    validate: validateWorkerBlockerEnvelope,
  },
};

/**
 * Does this kind's OWN field declaration require `actionToken`? (The one test
 * that decides whether the kind must state an owner — never a second kind list.)
 */
export function requiresActionToken(kind: string): boolean {
  const entry = (ENVELOPE_REGISTRY as Readonly<Record<string, EnvelopeRegistryEntry | undefined>>)[kind];
  if (entry === undefined) return false;
  const declared = entry.fields.find((field) => field.name === 'actionToken');
  return declared !== undefined && declared.presence === 'required';
}

/**
 * Closed-per-kind ownership invariant (S94-C repair): a kind that requires
 * `actionToken` states its owner, a kind that does not states no owner. Checked
 * at load time, so a newly registered kind can neither lose its ownership
 * declaration nor inherit one it does not own.
 */
function assertActionTokenOwnershipDeclaration(): void {
  for (const kind of ENVELOPE_KINDS) {
    const entry = ENVELOPE_REGISTRY[kind];
    const requires = requiresActionToken(kind);
    if (requires && entry.actionTokenOwner === undefined) {
      throw new Error(
        `envelope kind ${JSON.stringify(kind)} declares a required actionToken but states no actionTokenOwner ('lane' | 'dispatch')`,
      );
    }
    if (!requires && entry.actionTokenOwner !== undefined) {
      throw new Error(
        `envelope kind ${JSON.stringify(kind)} declares no actionToken but states actionTokenOwner ${JSON.stringify(entry.actionTokenOwner)}`,
      );
    }
  }
}

assertActionTokenOwnershipDeclaration();

/** Closed kind guard (fail closed on anything outside ENVELOPE_KINDS). */
export function isEnvelopeKind(value: unknown): value is EnvelopeKind {
  return typeof value === 'string' && (ENVELOPE_KINDS as readonly string[]).includes(value);
}
