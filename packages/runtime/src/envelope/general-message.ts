/**
 * @proofloop/runtime — General dispatch / Result family single-source envelope
 * (S15-D-T01 / PO-S15-D-01).
 *
 * Wires the THREE canonical General Dispatch packet branches and the General
 * Result / typed blocker shapes (`.agents/contracts/brain/shared/general.md` —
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
 * Shape overview (exactly the three branches; general.md is the canonical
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
 *   - `cycle-closeout` dispatch packet — the read-only cycle-closeout goal
 *     verification branch (general.md §3): required non-empty
 *     `goal_source_refs` / `delivery_evidence_refs` plus `git_basis`
 *     (`{head: <40-hex>, branch}`); no `actionToken` (one-shot Link reply).
 *     Its ledger Result carries the same `git_basis` shape and a non-empty
 *     `items` list whose every entry is exactly `goal_ref` / `status` /
 *     `evidence_refs` / `gap_description`: `covered` requires a non-empty
 *     `evidence_refs` and forbids `gap_description`, `gap` requires
 *     `gap_description` and forbids `evidence_refs`, and `goal_ref` is
 *     unique within one ledger.
 *   - General Result closed shape: `result` (`Edit complete | Edit blocked`) +
 *     `reason` (optional).
 *   - Typed blocker closed shape: `route_code` + `subtype` — exactly the seven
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
import type {
  EnvelopeFieldDeclaration,
  EnvelopeFieldError,
  EnvelopePayload,
  EnvelopePresenceCondition,
} from './mechanism';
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
  'DISPATCH_INCOMPLETE',
] as const;

/** Closed typed blocker `subtype` values. */
export const GENERAL_ROUTE_SUBTYPES = [
  'GENERAL_SCOPE_EXCEEDED',
  'GENERAL_PLAN_ISSUE',
  'STAGE_OWNED_DEFECT',
  'GENERAL_TECHNICAL_UNKNOWN',
  'MISSING_FIELD',
  'AMBIGUOUS_FIELD',
  'SCOPE_CONFLICT',
] as const;

/**
 * The seven closed `route_code`/`subtype` pairs (general.md §Return codes /
 * machine set `route_code_subtype_pairs`): the four existing result-side pairs
 * unchanged plus the three `DISPATCH_INCOMPLETE` preflight pairs
 * (MISSING_FIELD / AMBIGUOUS_FIELD / SCOPE_CONFLICT — the §3.4 channel
 * refusal closed set; the closed set only ever EXTENDS). Exactly seven; a
 * mismatched pair fails closed.
 */
export const GENERAL_ROUTE_CODE_PAIRS: readonly (readonly [string, string])[] = [
  ['OWNER_MISMATCH', 'GENERAL_SCOPE_EXCEEDED'],
  ['PLAN_GAP', 'GENERAL_PLAN_ISSUE'],
  ['IMPLEMENTATION_DEFECT', 'STAGE_OWNED_DEFECT'],
  ['TECHNICAL_UNKNOWN', 'GENERAL_TECHNICAL_UNKNOWN'],
  ['DISPATCH_INCOMPLETE', 'MISSING_FIELD'],
  ['DISPATCH_INCOMPLETE', 'AMBIGUOUS_FIELD'],
  ['DISPATCH_INCOMPLETE', 'SCOPE_CONFLICT'],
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

/** 40-char lowercase hex Git HEAD (same basis shape as the other families' `git_basis`). */
function isGitHead(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
    ? null
    : 'Expected a 40-char lowercase hex Git HEAD';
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
    { name: 'Expected result', presence: 'optional', kind: { kind: 'enum', values: [...GENERAL_RESULT_VALUES] } },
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
/** Closed pointer-first repair `git_basis` fields (general.md machine set `pointer_repair_git_basis_fields`). */
export const POINTER_REPAIR_GIT_BASIS_FIELDS = declaredFieldNames(POINTER_REPAIR_SCHEMA, 'git_basis');
/** Closed `maintenanceBinding` fields (general.md machine set `maintenance_binding_machine_fields`). */
export const MAINTENANCE_BINDING_FIELDS = declaredFieldNames(POINTER_REPAIR_SCHEMA, 'maintenanceBinding');

// ---------------------------------------------------------------------------
// Cycle-closeout goal verification branch (general.md §3): ONE dispatch shape
// and ONE ledger Result shape, driven by the same mechanism. The owner's
// machine block is the single declaration source; nothing is copied here.
// ---------------------------------------------------------------------------

/** Closed ledger item `status` values (general.md machine set `closeout_item_statuses`). */
export const CLOSEOUT_ITEM_STATUSES = ['covered', 'gap'] as const;

/** `status: covered` ⇒ evidence refs required (non-empty); `gap` ⇒ forbidden. */
const coveredEvidenceRefsPresence: EnvelopePresenceCondition = (item) =>
  item.status === 'covered' ? 'required' : item.status === 'gap' ? 'forbidden' : 'optional';

/** `status: gap` ⇒ gap description required; `covered` ⇒ forbidden. */
const gapDescriptionPresence: EnvelopePresenceCondition = (item) =>
  item.status === 'gap' ? 'required' : item.status === 'covered' ? 'forbidden' : 'optional';

const CLOSEOUT_ITEM_DECLARATIONS: readonly EnvelopeFieldDeclaration[] = [
  { name: 'goal_ref', presence: 'required', kind: { kind: 'string' } },
  { name: 'status', presence: 'required', kind: { kind: 'enum', values: [...CLOSEOUT_ITEM_STATUSES] } },
  {
    name: 'evidence_refs',
    presence: coveredEvidenceRefsPresence,
    kind: { kind: 'list', element: { kind: 'string' }, nonEmpty: true },
  },
  { name: 'gap_description', presence: gapDescriptionPresence, kind: { kind: 'string' } },
];

/**
 * The closeout `git_basis` closed object SHARED by the dispatch and the
 * ledger Result (general.md machine set `closeout_git_basis_fields`): both
 * shapes carry the SAME basis shape.
 */
const CLOSEOUT_GIT_BASIS_DECLARATION: EnvelopeFieldDeclaration = {
  name: 'git_basis',
  presence: 'required',
  kind: {
    kind: 'object',
    fields: [
      { name: 'head', presence: 'required', kind: { kind: 'check', check: isGitHead } },
      { name: 'branch', presence: 'required', kind: { kind: 'string' } },
    ],
  },
};

export const GENERAL_CLOSEOUT_DISPATCH_SCHEMA = defineEnvelopeSchema({
  name: 'general_closeout_dispatch',
  fields: [
    {
      name: 'goal_source_refs',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'string' }, nonEmpty: true },
    },
    {
      name: 'delivery_evidence_refs',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'string' }, nonEmpty: true },
    },
    CLOSEOUT_GIT_BASIS_DECLARATION,
  ],
});

// Closed-set descriptions derived from the SAME declaration the schema executes.
/** Closed cycle-closeout dispatch fields (general.md machine set `closeout_packet_fields`). */
export const CLOSEOUT_PACKET_FIELDS = declaredFieldNames(GENERAL_CLOSEOUT_DISPATCH_SCHEMA);
/** Closed closeout `git_basis` fields (general.md machine set `closeout_git_basis_fields`). */
export const CLOSEOUT_GIT_BASIS_FIELDS = declaredFieldNames(GENERAL_CLOSEOUT_DISPATCH_SCHEMA, 'git_basis');

export const GENERAL_CLOSEOUT_RESULT_SCHEMA = defineEnvelopeSchema({
  name: 'general_closeout_result',
  fields: [
    CLOSEOUT_GIT_BASIS_DECLARATION,
    {
      name: 'items',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'object', fields: CLOSEOUT_ITEM_DECLARATIONS }, nonEmpty: true },
    },
  ],
});

// Closed-set descriptions derived from the SAME declaration the schema executes.
/** Closed cycle-closeout ledger Result fields (general.md machine set `closeout_result_fields`). */
export const CLOSEOUT_RESULT_FIELDS = declaredFieldNames(GENERAL_CLOSEOUT_RESULT_SCHEMA);
/** Closed ledger item fields, read back from the `items` list declaration the schema executes. */
function declaredCloseoutItemFields(): readonly string[] {
  const items = GENERAL_CLOSEOUT_RESULT_SCHEMA.declaration.fields.find((field) => field.name === 'items');
  if (items === undefined || items.kind.kind !== 'list' || items.kind.element.kind !== 'object') {
    throw new Error('general_closeout_result.items must be declared as a closed object list');
  }
  return items.kind.element.fields.map((field) => field.name);
}
/** Closed ledger item fields (general.md machine set `closeout_item_fields`). */
export const CLOSEOUT_ITEM_FIELDS = declaredCloseoutItemFields();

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
  'cycle-closeout': GENERAL_CLOSEOUT_DISPATCH_SCHEMA,
} as const;

/** Closed General dispatch branch ids DERIVED from the per-key identity binding (key set). */
export const GENERAL_DISPATCH_BRANCHES: readonly GeneralDispatchBranch[] = Object.keys(
  GENERAL_DISPATCH_BRANCH_SCHEMAS,
) as GeneralDispatchBranch[];

export type GeneralDispatchBranch = keyof typeof GENERAL_DISPATCH_BRANCH_SCHEMAS;

// ---------------------------------------------------------------------------
// Branch discriminator (shape-only; never touches a token) and the closed
// seven-pair rule (same pattern as the ACK legal combinations).
// ---------------------------------------------------------------------------

/**
 * Classify a General dispatch payload by its shape: `pointer-first-repair`
 * when it carries `execution_mode`, `cycle-closeout` when it carries the
 * closeout sources / Git basis without a lane mode, and `ordinary-direct`
 * otherwise (one-shot, lane-less — no token channel at all). The branch
 * discriminant is packet shape, never a token value.
 *
 * @throws {EnvelopeValidationError} on a non-object input.
 */
export function getGeneralDispatchBranch(input: unknown): GeneralDispatchBranch {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new EnvelopeValidationError('RESULT_INVALID', 'general dispatch envelope must be an object', [
      { path: 'general_dispatch', message: 'Expected a closed object' },
    ]);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'execution_mode')) return 'pointer-first-repair';
  if (
    Object.prototype.hasOwnProperty.call(input, 'goal_source_refs') ||
    Object.prototype.hasOwnProperty.call(input, 'delivery_evidence_refs') ||
    Object.prototype.hasOwnProperty.call(input, 'git_basis')
  ) {
    return 'cycle-closeout';
  }
  return 'ordinary-direct';
}

/**
 * Same-source closed-set executor for the typed blocker: the mechanism
 * declaration plus the closed seven-pair rule (general.md §Return codes) —
 * BOTH construct and validate use this SAME executor, so the family can
 * never emit nor accept a blocker whose route_code/subtype is not one of the
 * seven closed pairs.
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
      )} is not one of the seven closed pairs`,
      [{ path: 'general_typed_blocker.subtype', message: 'route_code/subtype pair is not in the closed seven-pair set' }],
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

/** Fail-closed produce of the SEND content (cycle-closeout dispatch): returns the input untouched. */
export function constructGeneralCloseoutDispatchEnvelope(input: unknown): EnvelopePayload {
  return GENERAL_CLOSEOUT_DISPATCH_SCHEMA.construct(input);
}

/** Receive-side check (cycle-closeout dispatch): required non-empty sources + Git basis. */
export function validateGeneralCloseoutDispatchEnvelope(input: unknown): EnvelopePayload {
  return GENERAL_CLOSEOUT_DISPATCH_SCHEMA.validate(input);
}

/**
 * Same-source ledger executor: the mechanism declaration plus the owner's
 * uniqueness rule (`goal_ref` unique within one ledger) — BOTH construct and
 * validate use this SAME executor, so a ledger can neither be emitted nor
 * accepted with a duplicated goal.
 *
 * @throws {EnvelopeValidationError} on any closed-set / uniqueness violation.
 */
function assertCloseoutLedgerClosedSet(value: unknown): EnvelopePayload {
  const envelope = GENERAL_CLOSEOUT_RESULT_SCHEMA.validate(value);
  const items = envelope.items as readonly EnvelopePayload[];
  const seen = new Set<string>();
  const errors: EnvelopeFieldError[] = [];
  items.forEach((item, index) => {
    const goalRef = item.goal_ref as string;
    if (seen.has(goalRef)) {
      errors.push({
        path: `general_closeout_result.items[${index}].goal_ref`,
        message: `Duplicate goal_ref ${JSON.stringify(goalRef)} (goal_ref must be unique within the ledger)`,
      });
      return;
    }
    seen.add(goalRef);
  });
  if (errors.length > 0) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      `general_closeout_result ledger validation failed: ${errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`,
      errors,
    );
  }
  return envelope;
}

/** Fail-closed produce of the SEND content (cycle-closeout ledger Result): uniqueness enforced at construct. */
export function constructGeneralCloseoutResultEnvelope(input: unknown): EnvelopePayload {
  return assertCloseoutLedgerClosedSet(input);
}

/** Receive-side check (cycle-closeout ledger Result): the SAME executor as construct (single source). */
export function validateGeneralCloseoutResultEnvelope(input: unknown): EnvelopePayload {
  return assertCloseoutLedgerClosedSet(input);
}

/** Fail-closed produce of the SEND content (General Result): returns the input untouched. */
export function constructGeneralResultEnvelope(input: unknown): EnvelopePayload {
  return GENERAL_RESULT_SCHEMA.construct(input);
}

/** Receive-side check (General Result). */
export function validateGeneralResultEnvelope(input: unknown): EnvelopePayload {
  return GENERAL_RESULT_SCHEMA.validate(input);
}

/** Fail-closed produce of the SEND content (typed blocker): closed seven-pair rule enforced at construct. */
export function constructGeneralTypedBlockerEnvelope(input: unknown): EnvelopePayload {
  return assertTypedBlockerClosedSet(input);
}

/** Receive-side check (typed blocker): the SAME executor as construct (single source). */
export function validateGeneralTypedBlockerEnvelope(input: unknown): EnvelopePayload {
  return assertTypedBlockerClosedSet(input);
}