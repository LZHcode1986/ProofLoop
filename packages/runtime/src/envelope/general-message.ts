/**
 * @proofloop/runtime — General dispatch / Result family single-source envelope
 * (S15-D-T01 / PO-S15-D-01).
 *
 * Wires the TWO canonical General Dispatch packet branches and the General
 * Result / typed blocker shapes (`.agents/contracts/brain/general.md` —
 * "Packet branches and required fields" / "Expected results") through the
 * S15-A-T01 envelope mechanism as the SINGLE live schema: canonical
 * closed-set declarations plus a same-source construct/validate pair per
 * shape, executed by the same mechanism (construct output always passes
 * validate of the same schema). No validation rule is rewritten here and no
 * field list is copied into any Contract/Skill text (STATIC-11 / STATIC-37):
 * the names / enums declared below are machine-consumed EQUAL to the owner's
 * machine-parsable closed sets (general.md "Machine-parsable closed sets"),
 * asserted term by term by the family seam (PO-S15-D-01).
 *
 * Shape overview (exactly the two branches; general.md is the canonical
 * source, this module never re-derives semantics):
 *   - `ordinary-direct` packet — one-shot, lane-less direct dispatch. Closed
 *     fields `Basis` / `Objective` / `Allowed Scope` / `Forbidden Scope` /
 *     `Acceptance Criteria` / `Verification Method` / `Expected result`. The
 *     closed set has NO `actionToken` channel at all: any carried token is
 *     unknown content and fails closed — this branch neither produces nor
 *     validates a lane token ("本分支为无 lane 的 one-shot direct dispatch，
 *     字段闭集不含 actionToken").
 *   - `pointer-first-repair` packet — bounded repair routed by Brain.
 *     `execution_mode` (`NORMAL | MES_MAINTENANCE`) + mode-conditional
 *     pointer fields + required current basis refs (`plan_ref` /
 *     `tech_spec_refs` / `git_basis`) + `Allowed Scope` / `Forbidden Scope` +
 *     `actionToken` (required) + `expected_result`. Mode `NORMAL` requires
 *     `finding_ref` / `disposition_ref`; evidence-only `MES_MAINTENANCE`
 *     omits and forbids them and instead requires `finding_evidence_refs` /
 *     `accepted_route_code` / `maintenanceBinding` (general.md §2).
 *   - General Result closed shape: `result` (`Edit complete | Edit blocked`) +
 *     `reason` (optional).
 *   - Typed blocker closed shape: `route_code` + `subtype` — exactly the four
 *     closed pairs of general.md §Return codes (machine set
 *     `route_code_subtype_pairs`) — plus required `reason` and optional
 *     `affected_artifacts` / `suggested_owner`. A mismatched code/subtype
 *     pair fails closed (same pattern as the ACK legal combinations in
 *     worker-cv-family).
 *
 * No MES writing, no routing, no dispatch (S15 Stage default discipline): the
 * module only declares shapes through the pure mechanism and returns inputs
 * untouched on construct/validate; the only shape-dependent helper is the
 * branch discriminator (like `getWorkPacketShape`), which reads the packet
 * shape and never touches a token.
 */
import { defineEnvelopeSchema, declaredFieldNames, EnvelopeValidationError } from './mechanism';
import type { EnvelopePayload, EnvelopePresenceCondition } from './mechanism';
import { WORK_PACKET_EXECUTION_MODES } from '../execute/work-packet';
import { isCanonicalWorktreeIdentity } from '../git-worktree';

// ---------------------------------------------------------------------------
// Canonical closed sets (single source; re-exported / declared here — the
// family seam asserts them equal to general.md machine declarations).
// ---------------------------------------------------------------------------

/** Single-source NORMAL | MES_MAINTENANCE pair (re-exported from work-packet). */
export { WORK_PACKET_EXECUTION_MODES as GENERAL_EXECUTION_MODES } from '../execute/work-packet';


/** Closed General Result `result` values (general.md §Expected results). */
export const GENERAL_RESULT_VALUES = ['Edit complete', 'Edit blocked'] as const;


/** Closed typed blocker `route_code` values. */
export const GENERAL_ROUTE_CODES = [
  'OWNER_MISMATCH',
  'PLAN_GAP',
  'IMPLEMENTATION_DEFECT',
  'TECHNICAL_UNKNOWN',
] as const;

/** Closed typed blocker `subtype` values. */
export const GENERAL_ROUTE_SUBTYPES = [
  'GENERAL_SCOPE_EXCEEDED',
  'GENERAL_PLAN_ISSUE',
  'STAGE_OWNED_DEFECT',
  'GENERAL_TECHNICAL_UNKNOWN',
] as const;

/**
 * The four closed `route_code`/`subtype` pairs (general.md §Return codes /
 * machine set `route_code_subtype_pairs`). Exactly four; a mismatched pair
 * fails closed.
 */
export const GENERAL_ROUTE_CODE_PAIRS: readonly (readonly [string, string])[] = [
  ['OWNER_MISMATCH', 'GENERAL_SCOPE_EXCEEDED'],
  ['PLAN_GAP', 'GENERAL_PLAN_ISSUE'],
  ['IMPLEMENTATION_DEFECT', 'STAGE_OWNED_DEFECT'],
  ['TECHNICAL_UNKNOWN', 'GENERAL_TECHNICAL_UNKNOWN'],
];



// ---------------------------------------------------------------------------
// Mode-conditional presence (family declares the business condition; the
// mechanism executes it).
// ---------------------------------------------------------------------------

const normalFindingRefPresence: EnvelopePresenceCondition = (received) =>
  received.execution_mode === 'NORMAL' ? 'required' : 'forbidden';

const normalDispositionRefPresence: EnvelopePresenceCondition = (received) =>
  received.execution_mode === 'NORMAL' ? 'required' : 'forbidden';

const maintenanceEvidenceRefsPresence: EnvelopePresenceCondition = (received) =>
  received.execution_mode === 'MES_MAINTENANCE' ? 'required' : 'forbidden';

const maintenanceAcceptedRouteCodePresence: EnvelopePresenceCondition = (received) =>
  received.execution_mode === 'MES_MAINTENANCE' ? 'required' : 'forbidden';

const maintenanceBindingPresence: EnvelopePresenceCondition = (received) =>
  received.execution_mode === 'MES_MAINTENANCE' ? 'required' : 'forbidden';

// ---------------------------------------------------------------------------
// Value predicates (shared primitives; family owns the semantics).
// ---------------------------------------------------------------------------

function isNoneNegativeInteger(value: unknown): string | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? null
    : 'Expected a non-negative integer';
}

/**
 * SINGLE-SOURCE canonical worktree identity (git-worktree.ts): `.` (repo
 * root) legal, canonical root-relative otherwise, never the reserved `.git` /
 * `.proofloop` directory itself.
 */
function isCanonicalWorktree(value: unknown): string | null {
  return isCanonicalWorktreeIdentity(value)
    ? null
    : 'Expected a canonical root-relative worktree path (`.`, or a clean root-relative path that is not .git / .proofloop itself)';
}

// ---------------------------------------------------------------------------
// Schemas — one declaration per shape through the S15-A-T01 mechanism.
// ---------------------------------------------------------------------------

export const ORDINARY_DIRECT_SCHEMA = defineEnvelopeSchema({
  name: 'general_ordinary_direct_packet',
  fields: [
    { name: 'Basis', presence: 'optional', kind: { kind: 'string' } },
    { name: 'Objective', presence: 'required', kind: { kind: 'string' } },
    { name: 'Allowed Scope', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'Forbidden Scope', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'Acceptance Criteria', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'Verification Method', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'Expected result', presence: 'optional', kind: { kind: 'string' } },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes
// (S15-J-T01 / PO-S15-J-01) — no second hand-maintained field list.
/** Closed ordinary direct-task packet fields (general.md §1; no `actionToken` channel). */
export const ORDINARY_DIRECT_PACKET_FIELDS = declaredFieldNames(ORDINARY_DIRECT_SCHEMA);

export const POINTER_REPAIR_SCHEMA = defineEnvelopeSchema({
  name: 'general_pointer_repair_packet',
  fields: [
    { name: 'execution_mode', presence: 'required', kind: { kind: 'enum', values: [...WORK_PACKET_EXECUTION_MODES] } },
    { name: 'finding_ref', presence: normalFindingRefPresence, kind: { kind: 'string' } },
    { name: 'disposition_ref', presence: normalDispositionRefPresence, kind: { kind: 'string' } },
    {
      name: 'finding_evidence_refs',
      presence: maintenanceEvidenceRefsPresence,
      kind: { kind: 'list', element: { kind: 'string' } },
    },
    { name: 'accepted_route_code', presence: maintenanceAcceptedRouteCodePresence, kind: { kind: 'string' } },
    {
      name: 'maintenanceBinding',
      presence: maintenanceBindingPresence,
      kind: {
        kind: 'object',
        fields: [
          { name: 'frozenSnapshotRef', presence: 'required', kind: { kind: 'string' } },
          { name: 'frozenSnapshotSha256', presence: 'required', kind: { kind: 'string' } },
          { name: 'frozenFactCount', presence: 'required', kind: { kind: 'check', check: isNoneNegativeInteger } },
          { name: 'forensicRef', presence: 'required', kind: { kind: 'string' } },
          { name: 'forensicSha256', presence: 'required', kind: { kind: 'string' } },
          { name: 'auditRef', presence: 'required', kind: { kind: 'string' } },
          { name: 'auditSha256', presence: 'required', kind: { kind: 'string' } },
        ],
      },
    },
    { name: 'plan_ref', presence: 'required', kind: { kind: 'string' } },
    { name: 'tech_spec_refs', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    {
      name: 'git_basis',
      presence: 'required',
      kind: {
        kind: 'object',
        fields: [
          { name: 'worktree', presence: 'required', kind: { kind: 'check', check: isCanonicalWorktree } },
          { name: 'base_ref', presence: 'required', kind: { kind: 'string' } },
        ],
      },
    },
    { name: 'Allowed Scope', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'Forbidden Scope', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
    { name: 'expected_result', presence: 'required', kind: { kind: 'string' } },
  ],
});

// Closed-set descriptions derived from the SAME declaration the schema executes.
/** Closed pointer-first repair packet fields (general.md §2; mixed snake/exact-case). */
export const POINTER_REPAIR_PACKET_FIELDS = declaredFieldNames(POINTER_REPAIR_SCHEMA);
/** Closed `git_basis` fields (general.md machine set `git_basis_machine_fields`). */
export const GIT_BASIS_FIELDS = declaredFieldNames(POINTER_REPAIR_SCHEMA, 'git_basis');
/** Closed `maintenanceBinding` fields (general.md machine set `maintenance_binding_machine_fields`). */
export const MAINTENANCE_BINDING_FIELDS = declaredFieldNames(POINTER_REPAIR_SCHEMA, 'maintenanceBinding');

export const GENERAL_RESULT_SCHEMA = defineEnvelopeSchema({
  name: 'general_result',
  fields: [
    { name: 'result', presence: 'required', kind: { kind: 'enum', values: [...GENERAL_RESULT_VALUES] } },
    { name: 'reason', presence: 'optional', kind: { kind: 'string' } },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes.
/** Closed General Result fields (general.md §Expected results). */
export const GENERAL_RESULT_FIELDS = declaredFieldNames(GENERAL_RESULT_SCHEMA);

export const GENERAL_TYPED_BLOCKER_SCHEMA = defineEnvelopeSchema({
  name: 'general_typed_blocker',
  fields: [
    { name: 'route_code', presence: 'required', kind: { kind: 'enum', values: [...GENERAL_ROUTE_CODES] } },
    { name: 'subtype', presence: 'required', kind: { kind: 'enum', values: [...GENERAL_ROUTE_SUBTYPES] } },
    { name: 'reason', presence: 'required', kind: { kind: 'string' } },
    { name: 'affected_artifacts', presence: 'optional', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'suggested_owner', presence: 'optional', kind: { kind: 'string' } },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes.
/** Closed typed blocker fields (general.md §Expected results). */
export const GENERAL_TYPED_BLOCKER_FIELDS = declaredFieldNames(GENERAL_TYPED_BLOCKER_SCHEMA);

// ---------------------------------------------------------------------------
// Canonical per-key `branch → executable schema` identity binding: the closed
// branch set is DERIVED from this map (key set), and each key MUST map to its
// canonical executable schema by IDENTITY — a same-key swap (ordinary-direct →
// pointer schema) or an unrelated schema is not a valid binding
// (S15-K-T01 / PO-S15-K-01).
// ---------------------------------------------------------------------------

/** Canonical `branch → executable schema` identity binding (general.md machine set `general_dispatch_branches`). */
export const GENERAL_DISPATCH_BRANCH_SCHEMAS = {
  'ordinary-direct': ORDINARY_DIRECT_SCHEMA,
  'pointer-first-repair': POINTER_REPAIR_SCHEMA,
} as const;

/** Closed General dispatch branch ids DERIVED from the per-key identity binding (key set). */
export const GENERAL_DISPATCH_BRANCHES: readonly GeneralDispatchBranch[] = Object.keys(
  GENERAL_DISPATCH_BRANCH_SCHEMAS,
) as GeneralDispatchBranch[];

export type GeneralDispatchBranch = keyof typeof GENERAL_DISPATCH_BRANCH_SCHEMAS;

// ---------------------------------------------------------------------------
// Branch discriminator (shape-only; never touches a token) and the closed
// four-pair rule (same pattern as the ACK legal combinations).
// ---------------------------------------------------------------------------

/**
 * Classify a General dispatch payload by its shape: `ordinary-direct` when it
 * carries no `execution_mode` (one-shot, lane-less — no token channel at
 * all), `pointer-first-repair` otherwise. The branch discriminant is packet
 * shape, never a token value.
 *
 * @throws {EnvelopeValidationError} on a non-object input.
 */
export function getGeneralDispatchBranch(input: unknown): GeneralDispatchBranch {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new EnvelopeValidationError('RESULT_INVALID', 'general dispatch envelope must be an object', [
      { path: 'general_dispatch', message: 'Expected a closed object' },
    ]);
  }
  return Object.prototype.hasOwnProperty.call(input, 'execution_mode') ? 'pointer-first-repair' : 'ordinary-direct';
}

/**
 * Same-source closed-set executor for the typed blocker: the mechanism
 * declaration plus the closed four-pair rule (general.md §Return codes) —
 * BOTH construct and validate use this SAME executor, so the family can
 * never emit nor accept a blocker whose route_code/subtype is not one of the
 * four closed pairs.
 *
 * @throws {EnvelopeValidationError} on any closed-set / pair violation.
 */
function assertTypedBlockerClosedSet(value: unknown): EnvelopePayload {
  const envelope = GENERAL_TYPED_BLOCKER_SCHEMA.validate(value);
  const legal = GENERAL_ROUTE_CODE_PAIRS.some(
    ([routeCode, subtype]) => envelope.route_code === routeCode && envelope.subtype === subtype,
  );
  if (!legal) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      `general_typed_blocker route_code/subtype pair ${JSON.stringify(envelope.route_code)} + ${JSON.stringify(
        envelope.subtype,
      )} is not one of the four closed pairs`,
      [{ path: 'general_typed_blocker.subtype', message: 'route_code/subtype pair is not in the closed four-pair set' }],
    );
  }
  return envelope;
}

// ---------------------------------------------------------------------------
// Construct / validate pairs (one per shape; same source, no rewritten rules).
// ---------------------------------------------------------------------------

/** Fail-closed produce of the SEND content (ordinary branch): returns the input untouched and always passes `validate`. */
export function constructOrdinaryDirectPacketEnvelope(input: unknown): EnvelopePayload {
  return ORDINARY_DIRECT_SCHEMA.construct(input);
}

/** Receive-side check (ordinary branch): closed field set — a carried `actionToken` is unknown content and fails closed. */
export function validateOrdinaryDirectPacketEnvelope(input: unknown): EnvelopePayload {
  return ORDINARY_DIRECT_SCHEMA.validate(input);
}

/** Fail-closed produce of the SEND content (pointer-first repair branch): returns the input untouched. */
export function constructPointerRepairPacketEnvelope(input: unknown): EnvelopePayload {
  return POINTER_REPAIR_SCHEMA.construct(input);
}

/** Receive-side check (pointer-first repair branch): mode-conditional pointer fields, required basis refs, required actionToken. */
export function validatePointerRepairPacketEnvelope(input: unknown): EnvelopePayload {
  return POINTER_REPAIR_SCHEMA.validate(input);
}

/** Fail-closed produce of the SEND content (General Result): returns the input untouched. */
export function constructGeneralResultEnvelope(input: unknown): EnvelopePayload {
  return GENERAL_RESULT_SCHEMA.construct(input);
}

/** Receive-side check (General Result). */
export function validateGeneralResultEnvelope(input: unknown): EnvelopePayload {
  return GENERAL_RESULT_SCHEMA.validate(input);
}

/** Fail-closed produce of the SEND content (typed blocker): closed four-pair rule enforced at construct. */
export function constructGeneralTypedBlockerEnvelope(input: unknown): EnvelopePayload {
  return assertTypedBlockerClosedSet(input);
}

/** Receive-side check (typed blocker): the SAME executor as construct (single source). */
export function validateGeneralTypedBlockerEnvelope(input: unknown): EnvelopePayload {
  return assertTypedBlockerClosedSet(input);
}