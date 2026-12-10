/**
 * @proofloop/runtime — Researcher / Prototype one-shot message family
 * single-source envelope (S15-D-T02 / PO-S15-D-02).
 *
 * Wires the canonical one-shot message shapes of
 * `.agents/contracts/brain/shared/research.md` and `.agents/contracts/brain/shared/prototype.md` through the
 * S15-A-T01 envelope mechanism as the SINGLE live schema: canonical
 * closed-set declarations plus a same-source construct/validate pair per
 * shape, executed by the same mechanism (construct output always passes
 * validate of the same schema). No validation rule is rewritten here and no
 * field list is copied into any Contract/Skill text (STATIC-11 / STATIC-37):
 * the names / enums declared below are machine-consumed EQUAL to the owners'
 * machine-parsable closed sets (research.md / prototype.md "Machine-parsable
 * closed sets"), asserted term by term by the family seam (PO-S15-D-02).
 *
 * Shapes (the owner docs are the canonical source, this module never
 * re-derives semantics):
 *   - Researcher Result — normal completion (`result: TECHNICAL_RESULT_READY`,
 *     `producer: Researcher`, bounded technical result fields) OR the
 *     cross-phase routing shape (`route_code: TECHNICAL_UNKNOWN` with the
 *     closed subtype pair set RESEARCH_INCONCLUSIVE / RESEARCH_REQUIRES_
 *     PROTOTYPE — no invented subtype; `finding_id` optional "when
 *     available").
 *   - Prototype Dispatch packet — the fifteen canonical packet fields
 *     (exact-case names incl. `actionToken`; three closed enums: Cleanup
 *     Continuation auto|manual, Checkpoint Commit on-success|always|never,
 *     External Research Status not-required|already-provided|return-research-
 *     required; Current phase owner closed four-phase enum).
 *   - Prototype Result — normal completion (`result: TECHNICAL_RESULT_READY`,
 *     `producer: Prototype`, closed `status` enum VALIDATED |
 *     ASSUMPTION_REJECTED`) OR the routing shape with exactly three routes:
 *     TECHNICAL_UNKNOWN/PROTOTYPE_INCONCLUSIVE, TECHNICAL_UNKNOWN/
 *     RESEARCH_REQUIRED (closed pairs) and RUNTIME_BLOCKER/<open non-empty
 *     subtype> (open subtype per prototype.md "Runtime blocker");
 *     `research_question` required exactly on TECHNICAL_UNKNOWN/RESEARCH_REQUIRED and forbidden
 *     otherwise. prototype worktree / boundary semantics are untouched.
 *
 * No MES writing, no routing, no dispatch (S15 Stage default discipline): the
 * module only declares shapes through the pure mechanism and returns inputs
 * untouched on construct/validate.
 *
 * It also owns the Brain→Researcher dispatch packet `researcher_dispatch`
 * (S15-F-T03 / PO-S15-F-03): the owner is `research.md` §Target-specific
 * required fields, whose machine-consumed mirror is the `## Machine-parsable
 * closed sets` `researcher_dispatch_fields` declaration; `Current phase owner`
 * reuses the family's existing `PHASE_OWNER_VALUES` closed set, executed by
 * the same mechanism as a same-source construct/validate pair.
 */
import { defineEnvelopeSchema, declaredFieldNames, EnvelopeValidationError } from './mechanism';
import type { EnvelopePayload, EnvelopePresenceCondition } from './mechanism';

// ---------------------------------------------------------------------------
// Canonical closed sets (single source; the family seam asserts them equal to
// the research.md / prototype.md machine declarations).
// ---------------------------------------------------------------------------



/** Closed Researcher Result `result` values (research.md §Normal completion). */
export const RESEARCHER_RESULT_VALUES = ['TECHNICAL_RESULT_READY'] as const;

/** Closed Researcher `producer` value (research.md §Normal completion). */
export const RESEARCHER_PRODUCER_VALUES = ['Researcher'] as const;

/** The closed TECHNICAL_UNKNOWN route_code/subtype pair set (research.md §Cross-phase routing). */
export const RESEARCHER_ROUTE_CODE_PAIRS: readonly (readonly [string, string])[] = [
  ['TECHNICAL_UNKNOWN', 'RESEARCH_INCONCLUSIVE'],
  ['TECHNICAL_UNKNOWN', 'RESEARCH_REQUIRES_PROTOTYPE'],
];

/** Closed Researcher route `route_code` values (derived from the pair set). */
export const RESEARCHER_ROUTE_CODES = ['TECHNICAL_UNKNOWN'] as const;

/** Closed Researcher `suggested_owner` values (research.md §Cross-phase routing). */
export const RESEARCHER_SUGGESTED_OWNERS = ['Researcher', 'Prototype', 'User'] as const;

/** Closed four-phase owner enum (research.md / prototype.md). */
export const PHASE_OWNER_VALUES = ['PROPOSE', 'PLANNING', 'EXECUTE', 'REVIEW'] as const;



/** Closed Prototype `Cleanup Continuation` values (prototype.md §Required fields). */
export const PROTOTYPE_CLEANUP_CONTINUATION_VALUES = ['auto', 'manual'] as const;

/** Closed Prototype `Checkpoint Commit` values (prototype.md §Required fields). */
export const PROTOTYPE_CHECKPOINT_COMMIT_VALUES = ['on-success', 'always', 'never'] as const;

/** Closed Prototype `External Research Status` values (prototype.md §Required fields). */
export const PROTOTYPE_EXTERNAL_RESEARCH_STATUS_VALUES = [
  'not-required',
  'already-provided',
  'return-research-required',
] as const;


/** Closed Prototype Result `result` values (prototype.md §Normal completion). */
export const PROTOTYPE_RESULT_VALUES = ['TECHNICAL_RESULT_READY'] as const;

/** Closed Prototype `producer` value (prototype.md §Normal completion). */
export const PROTOTYPE_PRODUCER_VALUES = ['Prototype'] as const;

/** Closed Prototype `status` enum (prototype.md §Normal completion; PO-S15-D-02). */
export const PROTOTYPE_STATUS_VALUES = ['VALIDATED', 'ASSUMPTION_REJECTED'] as const;


/**
 * The closed TECHNICAL_UNKNOWN subtype pair set (prototype.md "Inconclusive" +
 * "Research required"); the RUNTIME_BLOCKER route carries an OPEN non-empty
 * subtype instead ("<specific blocker>", prototype.md "Runtime blocker").
 */
export const PROTOTYPE_ROUTE_CODE_PAIRS: readonly (readonly [string, string])[] = [
  ['TECHNICAL_UNKNOWN', 'PROTOTYPE_INCONCLUSIVE'],
  ['TECHNICAL_UNKNOWN', 'RESEARCH_REQUIRED'],
];

/** Route codes whose `subtype` is an open non-empty string (prototype.md "Runtime blocker"). */
export const PROTOTYPE_OPEN_SUBTYPE_ROUTE_CODES = ['RUNTIME_BLOCKER'] as const;

/** Closed Prototype route `route_code` values (closed pairs + open-subtype routes). */
export const PROTOTYPE_ROUTE_CODES: readonly string[] = [
  ...new Set([
    ...PROTOTYPE_ROUTE_CODE_PAIRS.map(([code]) => code),
    ...PROTOTYPE_OPEN_SUBTYPE_ROUTE_CODES,
  ]),
];

/** Closed Prototype `suggested_owner` values (prototype.md §Expected results). */
export const PROTOTYPE_SUGGESTED_OWNERS = ['Researcher', 'Prototype', 'User', 'Brain'] as const;

// ---------------------------------------------------------------------------
// Shared declarations / conditional presence (family declares the condition;
// the mechanism executes it).
// ---------------------------------------------------------------------------

const RESUME_TARGET_DECLARATION = [
  { name: 'owner', presence: 'required', kind: { kind: 'string' } },
  { name: 'phase', presence: 'required', kind: { kind: 'enum', values: [...PHASE_OWNER_VALUES] } },
  { name: 'stage', presence: 'required', kind: { kind: 'string' } },
] as const;

// Closed-set description derived from the SAME declaration the route schemas execute.
/** Closed `resume_target` object fields (research.md / prototype.md). */
export const RESUME_TARGET_FIELDS = declaredFieldNames(RESUME_TARGET_DECLARATION);

/** `research_question` exists exactly on the TECHNICAL_UNKNOWN / RESEARCH_REQUIRED route — the branch discriminator is `route_code` (prototype.md §Research required). */
const researchQuestionPresence: EnvelopePresenceCondition = (received) =>
  received.route_code === 'TECHNICAL_UNKNOWN' && received.subtype === 'RESEARCH_REQUIRED'
    ? 'required'
    : 'forbidden';

/**
 * `evidence` exists exactly on the TECHNICAL_UNKNOWN / PROTOTYPE_INCONCLUSIVE
 * route (prototype.md §Inconclusive — has `evidence: <re-readable experiment
 * evidence>`; §Research required / §Runtime blocker carry NO evidence field).
 * The branch discriminator is `route_code` (prototype.md §Expected results).
 */
const prototypeEvidencePresence: EnvelopePresenceCondition = (received) =>
  received.route_code === 'TECHNICAL_UNKNOWN' && received.subtype === 'PROTOTYPE_INCONCLUSIVE'
    ? 'required'
    : 'forbidden';

// ---------------------------------------------------------------------------
// Schemas — one declaration per shape through the S15-A-T01 mechanism.
// ---------------------------------------------------------------------------

export const RESEARCHER_RESULT_NORMAL_SCHEMA = defineEnvelopeSchema({
  name: 'researcher_result_normal',
  fields: [
    { name: 'result', presence: 'required', kind: { kind: 'enum', values: [...RESEARCHER_RESULT_VALUES] } },
    { name: 'producer', presence: 'required', kind: { kind: 'enum', values: [...RESEARCHER_PRODUCER_VALUES] } },
    { name: 'hard_part_id', presence: 'optional', kind: { kind: 'string' } },
    { name: 'findings', presence: 'required', kind: { kind: 'string' } },
    { name: 'sources', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'conclusion', presence: 'required', kind: { kind: 'string' } },
    { name: 'affected_hard_parts', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'validated_constraints', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'remaining_unknowns', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'recommended_actions', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes.
/** Closed Researcher Result normal-completion fields (research.md §Normal completion). */
export const RESEARCHER_RESULT_FIELDS = declaredFieldNames(RESEARCHER_RESULT_NORMAL_SCHEMA);

export const RESEARCHER_ROUTE_SCHEMA = defineEnvelopeSchema({
  name: 'researcher_route',
  fields: [
    { name: 'route_code', presence: 'required', kind: { kind: 'enum', values: [...RESEARCHER_ROUTE_CODES] } },
    {
      name: 'subtype',
      presence: 'required',
      kind: { kind: 'enum', values: [...RESEARCHER_ROUTE_CODE_PAIRS.map(([, subtype]) => subtype)] },
    },
    { name: 'finding_id', presence: 'optional', kind: { kind: 'string' } },
    { name: 'hard_part_id', presence: 'optional', kind: { kind: 'string' } },
    { name: 'evidence', presence: 'required', kind: { kind: 'string' } },
    { name: 'reason', presence: 'required', kind: { kind: 'string' } },
    { name: 'suggested_owner', presence: 'required', kind: { kind: 'enum', values: [...RESEARCHER_SUGGESTED_OWNERS] } },
    { name: 'invalidation_scope', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'resume_target', presence: 'required', kind: { kind: 'object', fields: [...RESUME_TARGET_DECLARATION] } },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes.
/** Closed Researcher routing fields (research.md §Cross-phase routing). */
export const RESEARCHER_ROUTE_FIELDS = declaredFieldNames(RESEARCHER_ROUTE_SCHEMA);

export const PROTOTYPE_DISPATCH_SCHEMA = defineEnvelopeSchema({
  name: 'prototype_dispatch_packet',
  fields: [
    { name: 'Hard Part ID', presence: 'required', kind: { kind: 'string' } },
    { name: 'Prototype ID', presence: 'required', kind: { kind: 'string' } },
    { name: 'Base Ref', presence: 'required', kind: { kind: 'string' } },
    { name: 'Branch Name', presence: 'required', kind: { kind: 'string' } },
    { name: 'Worktree Path', presence: 'required', kind: { kind: 'string' } },
    { name: 'Tech Spec Refs', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'Current phase owner', presence: 'required', kind: { kind: 'enum', values: [...PHASE_OWNER_VALUES] } },
    { name: 'Validation Question', presence: 'required', kind: { kind: 'string' } },
    { name: 'Success Criteria', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'Failure Criteria', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'Environment', presence: 'required', kind: { kind: 'string' } },
    {
      name: 'Cleanup Continuation',
      presence: 'required',
      kind: { kind: 'enum', values: [...PROTOTYPE_CLEANUP_CONTINUATION_VALUES] },
    },
    {
      name: 'Checkpoint Commit',
      presence: 'required',
      kind: { kind: 'enum', values: [...PROTOTYPE_CHECKPOINT_COMMIT_VALUES] },
    },
    {
      name: 'External Research Status',
      presence: 'required',
      kind: { kind: 'enum', values: [...PROTOTYPE_EXTERNAL_RESEARCH_STATUS_VALUES] },
    },
    { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes.
/** Closed Prototype Dispatch packet fields (prototype.md §Required fields). */
export const PROTOTYPE_DISPATCH_FIELDS = declaredFieldNames(PROTOTYPE_DISPATCH_SCHEMA);

export const PROTOTYPE_RESULT_NORMAL_SCHEMA = defineEnvelopeSchema({
  name: 'prototype_result_normal',
  fields: [
    { name: 'result', presence: 'required', kind: { kind: 'enum', values: [...PROTOTYPE_RESULT_VALUES] } },
    { name: 'producer', presence: 'required', kind: { kind: 'enum', values: [...PROTOTYPE_PRODUCER_VALUES] } },
    { name: 'status', presence: 'required', kind: { kind: 'enum', values: [...PROTOTYPE_STATUS_VALUES] } },
    { name: 'hard_part_id', presence: 'required', kind: { kind: 'string' } },
    { name: 'prototype_id', presence: 'required', kind: { kind: 'string' } },
    { name: 'conclusion', presence: 'required', kind: { kind: 'string' } },
    { name: 'validated_constraints', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'rejected_assumptions', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    {
      name: 'recommended_tech_spec_changes',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'string' } },
    },
    { name: 'remaining_unknowns', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'evidence', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes.
/** Closed Prototype Result normal-completion fields (prototype.md §Normal completion). */
export const PROTOTYPE_RESULT_FIELDS = declaredFieldNames(PROTOTYPE_RESULT_NORMAL_SCHEMA);

export const PROTOTYPE_ROUTE_SCHEMA = defineEnvelopeSchema({
  name: 'prototype_route',
  fields: [
    { name: 'route_code', presence: 'required', kind: { kind: 'enum', values: [...PROTOTYPE_ROUTE_CODES] } },
    { name: 'subtype', presence: 'required', kind: { kind: 'string' } },
    { name: 'hard_part_id', presence: 'required', kind: { kind: 'string' } },
    { name: 'reason', presence: 'required', kind: { kind: 'string' } },
    { name: 'evidence', presence: prototypeEvidencePresence, kind: { kind: 'string' } },
    { name: 'research_question', presence: researchQuestionPresence, kind: { kind: 'string' } },
    { name: 'suggested_owner', presence: 'required', kind: { kind: 'enum', values: [...PROTOTYPE_SUGGESTED_OWNERS] } },
    { name: 'invalidation_scope', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'resume_target', presence: 'required', kind: { kind: 'object', fields: [...RESUME_TARGET_DECLARATION] } },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes.
/** Closed Prototype routing fields (prototype.md §Expected results — three routes). */
export const PROTOTYPE_ROUTE_FIELDS = declaredFieldNames(PROTOTYPE_ROUTE_SCHEMA);

// ---------------------------------------------------------------------------
// Closed route-set executors (same-source for construct AND validate).
// ---------------------------------------------------------------------------

function routePairError(shape: string, routeCode: unknown, subtype: unknown): EnvelopeValidationError {
  return new EnvelopeValidationError(
    'RESULT_INVALID',
    `${shape} route_code/subtype pair ${JSON.stringify(routeCode)} + ${JSON.stringify(subtype)} is not in the closed set`,
    [{ path: `${shape}.subtype`, message: 'route_code/subtype pair is not in the closed set' }],
  );
}

/**
 * Same-source executor for the Researcher route: the declaration + the closed
 * pair rule (research.md §Cross-phase routing) — construct and validate share
 * it, so the family never emits nor accepts an invented subtype pair.
 *
 * @throws {EnvelopeValidationError} on any closed-set / pair violation.
 */
function assertResearcherRouteClosedSet(value: unknown): EnvelopePayload {
  const envelope = RESEARCHER_ROUTE_SCHEMA.validate(value);
  const legal = RESEARCHER_ROUTE_CODE_PAIRS.some(
    ([routeCode, subtype]) => envelope.route_code === routeCode && envelope.subtype === subtype,
  );
  if (!legal) {
    throw routePairError('researcher_route', envelope.route_code, envelope.subtype);
  }
  return envelope;
}

/**
 * Same-source executor for the Prototype route: the declaration + the closed
 * pair rule with the open RUNTIME_BLOCKER subtype exception (prototype.md
 * §Expected results — closed TECHNICAL_UNKNOWN pairs; `RUNTIME_BLOCKER` takes
 * an open non-empty subtype). construct and validate share it.
 *
 * @throws {EnvelopeValidationError} on any closed-set / pair violation.
 */
/**
 * Branch field/value closure for the Prototype route, executed by the SAME
 * executor for construct AND validate (single source; owner: prototype.md
 * §Expected results — the canonical YAML blocks; the branch discriminator is
 * `route_code`, and within `TECHNICAL_UNKNOWN` the `subtype` selects one of
 * the two closed pairs):
 *   - TECHNICAL_UNKNOWN / PROTOTYPE_INCONCLUSIVE — carries `evidence` (schema presence requires
 *     it), `suggested_owner` one of Researcher | Prototype | User (never
 *     Brain) and an open `resume_target.owner` (`<role or Skill owner>`);
 *   - TECHNICAL_UNKNOWN / RESEARCH_REQUIRED — NO `evidence` (schema presence forbids it),
 *     `suggested_owner` is the literal `Researcher` and `resume_target.owner`
 *     the literal `Prototype` (prototype.md §Research required);
 *   - RUNTIME_BLOCKER (any non-empty `subtype`) — NO `evidence` (schema presence forbids it),
 *     `suggested_owner` is the literal `Brain` and `resume_target.owner` the
 *     literal `Prototype` (prototype.md §Runtime blocker).
 *
 * These are value constraints on top of the single schema declaration; the
 * global 4-value `prototype_suggested_owners` machine closed set is kept
 * (asserted by the family seam) and the shared executor narrows it per branch.
 *
 * @throws {EnvelopeValidationError} on any closed-set / pair / branch
 *         shape-violation.
 */
const PROTOTYPE_INCONCLUSIVE_OWNERS = ['Researcher', 'Prototype', 'User'] as const;

function prototypeBranchShapeError(shape: string, path: string, message: string): EnvelopeValidationError {
  return new EnvelopeValidationError('RESULT_INVALID', `${shape} ${message}`, [{ path, message }]);
}

function assertPrototypeRouteClosedSet(value: unknown): EnvelopePayload {
  const envelope = PROTOTYPE_ROUTE_SCHEMA.validate(value);
  const closedPair = PROTOTYPE_ROUTE_CODE_PAIRS.some(
    ([routeCode, subtype]) => envelope.route_code === routeCode && envelope.subtype === subtype,
  );
  const openRoute = PROTOTYPE_OPEN_SUBTYPE_ROUTE_CODES.includes(
    envelope.route_code as (typeof PROTOTYPE_OPEN_SUBTYPE_ROUTE_CODES)[number],
  );
  if (!closedPair && !openRoute) {
    throw routePairError('prototype_route', envelope.route_code, envelope.subtype);
  }

  // Branch value closure (owner: prototype.md §Expected results).
  const routeCode = envelope.route_code;
  const subtype = envelope.subtype;
  const suggestedOwner = envelope.suggested_owner;
  const resumeOwner = (envelope.resume_target as { owner?: unknown } | undefined)?.owner;
  if (routeCode === 'TECHNICAL_UNKNOWN' && subtype === 'PROTOTYPE_INCONCLUSIVE') {
    if (!(PROTOTYPE_INCONCLUSIVE_OWNERS as readonly string[]).includes(suggestedOwner as string)) {
      throw prototypeBranchShapeError(
        'prototype_route',
        'prototype_route.suggested_owner',
        `PROTOTYPE_INCONCLUSIVE suggested_owner must be one of ${PROTOTYPE_INCONCLUSIVE_OWNERS.join(' | ')} (owner prototype.md §Inconclusive)`,
      );
    }
    // resume_target.owner stays open on this branch (`<role or Skill owner>`).
  } else if (routeCode === 'TECHNICAL_UNKNOWN' && subtype === 'RESEARCH_REQUIRED') {
    if (suggestedOwner !== 'Researcher') {
      throw prototypeBranchShapeError(
        'prototype_route',
        'prototype_route.suggested_owner',
        'RESEARCH_REQUIRED suggested_owner must be exactly the literal "Researcher" (owner prototype.md §Research required)',
      );
    }
    if (resumeOwner !== 'Prototype') {
      throw prototypeBranchShapeError(
        'prototype_route',
        'prototype_route.resume_target.owner',
        'RESEARCH_REQUIRED resume_target.owner must be exactly the literal "Prototype" (owner prototype.md §Research required)',
      );
    }
  } else {
    // RUNTIME_BLOCKER (open subtype; the only remaining route — the two
    // `route_code`-gated branches above exclude both closed TECHNICAL_UNKNOWN pairs).
    if (suggestedOwner !== 'Brain') {
      throw prototypeBranchShapeError(
        'prototype_route',
        'prototype_route.suggested_owner',
        'RUNTIME_BLOCKER suggested_owner must be exactly the literal "Brain" (owner prototype.md §Runtime blocker)',
      );
    }
    if (resumeOwner !== 'Prototype') {
      throw prototypeBranchShapeError(
        'prototype_route',
        'prototype_route.resume_target.owner',
        'RUNTIME_BLOCKER resume_target.owner must be exactly the literal "Prototype" (owner prototype.md §Runtime blocker)',
      );
    }
  }
  return envelope;
}

// ---------------------------------------------------------------------------
// Construct / validate pairs (one per shape; same source, no rewritten rules).
// ---------------------------------------------------------------------------

/** Fail-closed produce of the SEND content (Researcher normal completion). */
export function constructResearcherResultNormalEnvelope(input: unknown): EnvelopePayload {
  return RESEARCHER_RESULT_NORMAL_SCHEMA.construct(input);
}

/** Receive-side check (Researcher normal completion). */
export function validateResearcherResultNormalEnvelope(input: unknown): EnvelopePayload {
  return RESEARCHER_RESULT_NORMAL_SCHEMA.validate(input);
}

/** Fail-closed produce of the SEND content (Researcher TECHNICAL_UNKNOWN route). */
export function constructResearcherRouteEnvelope(input: unknown): EnvelopePayload {
  return assertResearcherRouteClosedSet(input);
}

/** Receive-side check (Researcher TECHNICAL_UNKNOWN route — same executor as construct). */
export function validateResearcherRouteEnvelope(input: unknown): EnvelopePayload {
  return assertResearcherRouteClosedSet(input);
}

/** Fail-closed produce of the SEND content (Prototype Dispatch packet). */
export function constructPrototypeDispatchEnvelope(input: unknown): EnvelopePayload {
  return PROTOTYPE_DISPATCH_SCHEMA.construct(input);
}

/** Receive-side check (Prototype Dispatch packet). */
export function validatePrototypeDispatchEnvelope(input: unknown): EnvelopePayload {
  return PROTOTYPE_DISPATCH_SCHEMA.validate(input);
}

/** Fail-closed produce of the SEND content (Prototype normal completion). */
export function constructPrototypeResultNormalEnvelope(input: unknown): EnvelopePayload {
  return PROTOTYPE_RESULT_NORMAL_SCHEMA.construct(input);
}

/** Receive-side check (Prototype normal completion). */
export function validatePrototypeResultNormalEnvelope(input: unknown): EnvelopePayload {
  return PROTOTYPE_RESULT_NORMAL_SCHEMA.validate(input);
}

/** Fail-closed produce of the SEND content (Prototype route — three routes). */
export function constructPrototypeRouteEnvelope(input: unknown): EnvelopePayload {
  return assertPrototypeRouteClosedSet(input);
}

/** Receive-side check (Prototype route — same executor as construct). */
export function validatePrototypeRouteEnvelope(input: unknown): EnvelopePayload {
  return assertPrototypeRouteClosedSet(input);
}

// ---------------------------------------------------------------------------
// RESEARCHER_DISPATCH — the Brain→Researcher dispatch packet
// (research.md §Target-specific required fields, S15-F-T03 / PO-S15-F-03).
//
// The owner §Target-specific required fields is the unique schema source; the
// closed set below derives from it term by term and adds NO unlisted field:
//   - `Research Goal` / `Research Question` / `Why It Matters` — free text;
//   - `Preferred Sources` / `Out of Scope` — string lists;
//   - `Current phase owner` — the family's existing `PHASE_OWNER_VALUES`
//     closed set (PROPOSE | PLANNING | EXECUTE | REVIEW);
//   - `actionToken` — opaque binding (the packet also carries the current
//     business binding the owner names in the same bullet).
// ---------------------------------------------------------------------------


export const RESEARCHER_DISPATCH_SCHEMA = defineEnvelopeSchema({
  name: 'researcher_dispatch',
  fields: [
    { name: 'Research Goal', presence: 'required', kind: { kind: 'string' } },
    { name: 'Research Question', presence: 'required', kind: { kind: 'string' } },
    { name: 'Why It Matters', presence: 'required', kind: { kind: 'string' } },
    { name: 'Preferred Sources', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'Out of Scope', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'Current phase owner', presence: 'required', kind: { kind: 'enum', values: [...PHASE_OWNER_VALUES] } },
    { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes.
/** Closed RESEARCHER_DISPATCH field-name set (research.md §Target-specific required fields). */
export const RESEARCHER_DISPATCH_FIELDS = declaredFieldNames(RESEARCHER_DISPATCH_SCHEMA);

/**
 * Fail-closed produce of the SEND content: validates the Brain's declared
 * §Target-specific required fields dispatch input through the single owner
 * declaration and returns it UNTOUCHED — construct output always passes
 * `validateResearcherDispatchEnvelope` and preserves every binding value byte
 * for byte.
 */
export function constructResearcherDispatchEnvelope(input: unknown): EnvelopePayload {
  return RESEARCHER_DISPATCH_SCHEMA.construct(input);
}

/** Receive-side check: the same owner declaration is the sole schema source. */
export function validateResearcherDispatchEnvelope(value: unknown): EnvelopePayload {
  return RESEARCHER_DISPATCH_SCHEMA.validate(value);
}