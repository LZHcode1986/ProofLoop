/**
 * @proofloop/runtime — closed Slice Work Packet validation seam (S03-C-T01).
 *
 * This module validates the three execution inputs owned by Execute: the
 * Slice-level Work Packet, a per-task JIT Read Set, and a bounded repair
 * packet.  They are derived inputs, not planning or authority artifacts.  The
 * validators are pure and never read MES, the filesystem, or Git.
 */
import { CANONICAL_STAGE_ID_RE } from '@proofloop/kernel';
import { MES_SLICE_ID_RE, MES_TASK_ID_RE } from '../mes/types';
import { isCanonicalAuthorityRef, isCanonicalRootRelativeRef } from '../mes/binding';
import { isCanonicalWorktreeIdentity } from '../git-worktree';
import { MAINTENANCE_LANE_PLAN_REF, MAINTENANCE_LANE_STAGE } from '../mes/maintenance-seam';
import type {
  EnvelopeFieldDeclaration,
  EnvelopePresenceCondition,
  EnvelopeValueRule,
} from '../envelope/mechanism';

/** Closed execution branches for Worker packets. */
export const WORK_PACKET_EXECUTION_MODES = ['NORMAL', 'MES_MAINTENANCE'] as const;
export type WorkPacketExecutionMode = (typeof WORK_PACKET_EXECUTION_MODES)[number];

/**
 * Canonical closed field DECLARATIONS + list-field non-empty rules of the three
 * Work Packet shapes. These validators are the single schema source: each
 * validator consumes its own declaration as the closed field set / requiredness
 * rule, and the envelope registry links the SAME declaration object
 * (S15-J-T01 / PO-S15-J-01 / S57-A-T01) — no second hand-maintained field list.
 */

/** Closed `target_agent` enum of the Slice Work Packet shape. */
export const WORK_PACKET_TARGET_AGENTS = ['worker'] as const;

/** Closed `caller` enum of the Slice Work Packet shape. */
export const WORK_PACKET_CALLERS = ['brain'] as const;

/** Closed `expected_result` enum of the Slice Work Packet shape. */
export const SLICE_PACKET_EXPECTED_RESULTS = ['SLICE_CANDIDATE_READY'] as const;

/** Positive-integer value rule (canonical `frozen_fact_count` closure). */
function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

const POSITIVE_INTEGER_RULE: EnvelopeValueRule = {
  kind: 'check',
  check: (value) => (isPositiveInteger(value) ? null : 'Expected a positive integer'),
};

/** Closed nested Git basis declaration carried by a Work Packet. */
const PACKET_GIT_BASIS_DECLARATION: readonly EnvelopeFieldDeclaration[] = [
  { name: 'worktree', presence: 'required', kind: { kind: 'string' } },
  { name: 'base_ref', presence: 'required', kind: { kind: 'opaque' } },
];

/** Closed nested Slice Work Packet scope declaration. */
const SLICE_SCOPE_DECLARATION: readonly EnvelopeFieldDeclaration[] = [
  { name: 'allowed_paths', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'forbidden_paths', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
];

/** Closed nested JIT Read Set `allowed_scope` declaration. */
/** Closed nested JIT Read Set `allowed_scope` declaration: module-level production paths + project forbidden paths. */
const JIT_SCOPE_DECLARATION: readonly EnvelopeFieldDeclaration[] = [
  { name: 'code_paths', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'forbidden_paths', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
];

/**
 * Closed nested JIT `git_basis` declaration: the start commit + the worktree the
 * Task is dispatched into. `branch` is deliberately absent — a detached lane has
 * none, and hand-filled branch values were a repeated source of wrong dispatch.
 */
const JIT_GIT_BASIS_DECLARATION: readonly EnvelopeFieldDeclaration[] = [
  { name: 'head', presence: 'required', kind: { kind: 'string' } },
  { name: 'worktree', presence: 'required', kind: { kind: 'string' } },
];

/**
 * Closed Seam basis kinds (`.agents/contracts/brain/automation/planning-owner.md`): an
 * existing interface / test, or a new-behaviour design basis. There is NO
 * agreed / pending two-state — a Seam written in the Plan is decided.
 */
export const JIT_SEAM_BASIS_KINDS = ['existing', 'new'] as const;

/**
 * Seam POINTER (dispatch face item 10): the identity plus its basis. The Plan
 * owns the Seam entity, so the packet carries the three pointer members only —
 * the member closure is enforced by `seamPointers` (the ONE validator), and this
 * declaration delegates to it instead of restating the members here.
 */
const JIT_SEAM_POINTER_KIND: EnvelopeValueRule = {
  kind: 'check',
  check: (value) => {
    try {
      seamPointers(value, 'jit_read_set.seams', false);
      return null;
    } catch (error) {
      return error instanceof WorkPacketValidationError ? error.message : 'Invalid Seam pointer list';
    }
  },
};

/**
 * Closed nested `maintenance_binding` declaration (canonical §4.2 snake_case
 * tuple). Schema-only — the exact file-digest match is the maintenance entry
 * seam's machine closure.
 */
const MAINTENANCE_BINDING_DECLARATION: readonly EnvelopeFieldDeclaration[] = [
  { name: 'frozen_snapshot_ref', presence: 'required', kind: { kind: 'string' } },
  { name: 'frozen_snapshot_sha256', presence: 'required', kind: { kind: 'string' } },
  { name: 'frozen_fact_count', presence: 'required', kind: POSITIVE_INTEGER_RULE },
  { name: 'forensic_ref', presence: 'required', kind: { kind: 'string' } },
  { name: 'forensic_sha256', presence: 'required', kind: { kind: 'string' } },
  { name: 'audit_ref', presence: 'required', kind: { kind: 'string' } },
  { name: 'audit_sha256', presence: 'required', kind: { kind: 'string' } },
];

/**
 * Conditional presence of `maintenance_binding` (required exactly under
 * MES_MAINTENANCE, forbidden under NORMAL) — the ONE declared rule the three
 * packet validators and the envelope registry both read.
 */
const MAINTENANCE_BINDING_PRESENCE: EnvelopePresenceCondition = (received) =>
  received.execution_mode === 'MES_MAINTENANCE' ? 'required' : 'forbidden';

/** Declared field names whose presence is `required`, in declaration order. */
function requiredFieldNames(fields: readonly EnvelopeFieldDeclaration[]): readonly string[] {
  return fields.filter((field) => field.presence === 'required').map((field) => field.name);
}

/** Declared field names, in declaration order (the closed field set). */
function declaredNames(fields: readonly EnvelopeFieldDeclaration[]): readonly string[] {
  return fields.map((field) => field.name);
}

/** Declarative field set + requiredness of the closed Slice Work Packet shape. */
export const SLICE_PACKET_DECLARATIONS: readonly EnvelopeFieldDeclaration[] = [
  { name: 'execution_mode', presence: 'required', kind: { kind: 'enum', values: WORK_PACKET_EXECUTION_MODES } },
  { name: 'target_agent', presence: 'required', kind: { kind: 'enum', values: WORK_PACKET_TARGET_AGENTS } },
  { name: 'caller', presence: 'required', kind: { kind: 'enum', values: WORK_PACKET_CALLERS } },
  { name: 'stage_id', presence: 'required', kind: { kind: 'string' } },
  { name: 'slice_id', presence: 'required', kind: { kind: 'string' } },
  { name: 'project_root', presence: 'required', kind: { kind: 'string' } },
  { name: 'thin_plan_ref', presence: 'required', kind: { kind: 'string' } },
  { name: 'authority_refs', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
  { name: 'code_anchors', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  {
    name: 'maintenance_binding',
    presence: MAINTENANCE_BINDING_PRESENCE,
    kind: { kind: 'object', fields: MAINTENANCE_BINDING_DECLARATION },
  },
  { name: 'git_basis', presence: 'required', kind: { kind: 'object', fields: PACKET_GIT_BASIS_DECLARATION } },
  { name: 'scope', presence: 'required', kind: { kind: 'object', fields: SLICE_SCOPE_DECLARATION } },
  { name: 'required_skills', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'slice_task_ids', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'stop_conditions', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  {
    name: 'expected_result',
    presence: 'required',
    kind: { kind: 'enum', values: SLICE_PACKET_EXPECTED_RESULTS },
  },
];

/** Closed Slice-level Work Packet field-name set (derived from the declaration). */
export const SLICE_PACKET_FIELDS: readonly string[] = declaredNames(SLICE_PACKET_DECLARATIONS);

/** Slice-level Work Packet fields whose presence is `required` (derived). */
export const SLICE_PACKET_REQUIRED_FIELDS: readonly string[] = requiredFieldNames(SLICE_PACKET_DECLARATIONS);

/** Declarative field set + requiredness of the closed JIT Read Set shape. */
/**
 * Declarative field set + requiredness of the closed per-Task dispatch face
 * (worker-template「per-Task JIT Read Set」/ `.agents/contracts/brain/automation/execution.md#/entities/jit-work-packet`).
 *
 * The order follows the 11 items of `tech-spec/contracts.md#4.1` (U12); the
 * three dispatch-mechanical fields (`execution_mode` / `actionToken` /
 * `maintenance_binding`) sit outside the 11 and are not information items.
 */
export const JIT_READ_SET_DECLARATIONS: readonly EnvelopeFieldDeclaration[] = [
  // Dispatch-mechanical discriminant: NORMAL vs the bounded maintenance lane.
  { name: 'execution_mode', presence: 'required', kind: { kind: 'enum', values: WORK_PACKET_EXECUTION_MODES } },
  // Item 1: the three identities (never the parent goal body).
  { name: 'stage_id', presence: 'required', kind: { kind: 'string' } },
  { name: 'slice_id', presence: 'required', kind: { kind: 'string' } },
  { name: 'task_id', presence: 'required', kind: { kind: 'string' } },
  // Item 2: result-style goal ("what the world looks like once done").
  { name: 'task_goal', presence: 'required', kind: { kind: 'string' } },
  // Item 11: the normative pointers — the accepted Plan that owns PO / Seam /
  // Authority text, the bound Authority refs, and the module-level code anchors.
  { name: 'plan_ref', presence: 'required', kind: { kind: 'string' } },
  // Item 4: start commit + worktree (no branch).
  { name: 'git_basis', presence: 'required', kind: { kind: 'object', fields: JIT_GIT_BASIS_DECLARATION } },
  // Item 5: the skills to load.
  { name: 'required_skills', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  // Item 6 (module-level production paths) + item 8 (project-level forbidden paths).
  { name: 'allowed_scope', presence: 'required', kind: { kind: 'object', fields: JIT_SCOPE_DECLARATION } },
  // Item 9: PO pointers (identities only — the Plan owns the statements).
  { name: 'po_ids', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  // Item 10: seam pointers (identity + basis).
  {
    name: 'seams',
    presence: 'required',
    kind: JIT_SEAM_POINTER_KIND,
  },
  { name: 'authority_refs', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'code_anchors', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  // Item 3: decidable done criteria + stop conditions (no test file paths).
  { name: 'done_criteria', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'stop_conditions', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  {
    name: 'maintenance_binding',
    presence: MAINTENANCE_BINDING_PRESENCE,
    kind: { kind: 'object', fields: MAINTENANCE_BINDING_DECLARATION },
  },
  // Dispatch-mechanical: the current lane binding token.
  { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
];

/** Closed enum of the dispatch face's seam basis kinds (worker-template declaration term). */
export type JitSeamBasisKind = (typeof JIT_SEAM_BASIS_KINDS)[number];

/** Closed per-Task JIT Read Set field-name set (derived from the declaration). */
export const JIT_READ_SET_FIELDS: readonly string[] = declaredNames(JIT_READ_SET_DECLARATIONS);

/** JIT Read Set fields whose presence is `required` (derived). */
export const JIT_READ_SET_REQUIRED_FIELDS: readonly string[] = requiredFieldNames(JIT_READ_SET_DECLARATIONS);

/** Declarative field set + requiredness of the closed bounded Repair packet shape. */
export const REPAIR_PACKET_DECLARATIONS: readonly EnvelopeFieldDeclaration[] = [
  { name: 'finding_ref', presence: 'required', kind: { kind: 'string' } },
  { name: 'disposition_ref', presence: 'required', kind: { kind: 'string' } },
  { name: 'current_basis_refs', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'allowed_scope', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'forbidden_scope', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
  { name: 'expected_result', presence: 'required', kind: { kind: 'string' } },
];

/** Closed bounded Repair Work Packet field-name set (derived from the declaration). */
export const REPAIR_PACKET_FIELDS: readonly string[] = declaredNames(REPAIR_PACKET_DECLARATIONS);

/** bounded Repair packet fields whose presence is `required` (derived). */
export const REPAIR_PACKET_REQUIRED_FIELDS: readonly string[] = requiredFieldNames(REPAIR_PACKET_DECLARATIONS);

/** Slice packet list fields that MUST be non-empty (empty array fails closed). */
export const SLICE_NON_EMPTY_LIST_FIELDS: readonly string[] = [
  'authority_refs',
  'code_anchors',
  'scope.allowed_paths',
  'required_skills',
  'slice_task_ids',
  'stop_conditions',
];

/** Slice packet list fields that MAY be empty. */
export const SLICE_EMPTY_ALLOWED_LIST_FIELDS: readonly string[] = ['scope.forbidden_paths'];

/** JIT Read Set list fields that MUST be individually non-empty (empty array fails closed). */
export const JIT_NON_EMPTY_LIST_FIELDS: readonly string[] = ['authority_refs', 'code_anchors', 'done_criteria', 'stop_conditions', 'required_skills'];

/**
 * JIT Read Set list fields that MAY be empty on their own.
 *
 * `allowed_scope.code_paths` is empty-allowed because a pure-test Task
 * (`obligation_state=IMPLEMENTATION_MISSING` with a non-empty Plan `test_paths`,
 * E2E-77 ④ — the behavior exists, only the verification surface is new work) has
 * no production scope; its test writes are authorised by the test-write RULE,
 * not by a projected path list. `EXISTING_SEAM` is NOT this carrier: it means
 * the obligation is already satisfied, so it opens no lane at all.
 * `po_ids` / `seams` are empty for an accepted Plan of an older generation that
 * declares no PO / Seam entity — the Worker then returns to Brain before writing
 * the first test instead of being refused mechanically.
 */
export const JIT_EMPTY_ALLOWED_LIST_FIELDS: readonly string[] = ['allowed_scope.code_paths', 'allowed_scope.forbidden_paths', 'po_ids', 'seams'];

/**
 * JIT Read Set list fields forming a union-non-empty group.
 *
 * The dispatch face has NO such group: the historical `code_paths + test_paths`
 * union was the "at least one declared path" rule, and the test-path list left
 * the face when test writes became a RULE. The class machinery stays (a shape
 * declaring a group is still enforced); this group is empty and the empty value
 * is asserted, so a silently re-introduced `test_paths` membership turns red.
 */
export const JIT_UNION_NON_EMPTY_LIST_FIELDS: readonly string[] = [];

/**
 * JIT Read Set list fields the MES_MAINTENANCE lane keeps individually non-empty
 * on top of the three NORMAL classes: the recovery lane never dispatches a Task
 * with no production scope (the historical `code_paths + test_paths` union did
 * that through NORMAL, which now authorises test writes by RULE instead).
 */
export const JIT_MAINTENANCE_NON_EMPTY_LIST_FIELDS: readonly string[] = ['allowed_scope.code_paths'];

/** bounded Repair packet list fields that MUST be non-empty. */
export const REPAIR_NON_EMPTY_LIST_FIELDS: readonly string[] = ['current_basis_refs', 'allowed_scope'];

/** bounded Repair packet list fields that MAY be empty. */
export const REPAIR_EMPTY_ALLOWED_LIST_FIELDS: readonly string[] = ['forbidden_scope'];

/**
 * True when the declared rule lists mark this packet field path as INDIVIDUALLY
 * non-empty.
 *
 * ALL THREE halves of the closed empty-rule declaration are load-bearing: every
 * list field of a shape must be classified in EXACTLY ONE of that shape's
 * NON_EMPTY / EMPTY_ALLOWED / UNION_NON_EMPTY lists, and the validator's
 * empty-array behavior is driven by that classification (S15-K-T01 /
 * S17-A-T01 / PO-S15-K-01). A member of a declared union-non-empty group is
 * individually optional; the group's MERGED list must hold at least one entry
 * (`validateJitScope`). The dispatch face declares no such group today, but the
 * machinery stays generic. Mutating any list changes the validator outcome for at
 * least one list field; a field classified in none of the lists or in more than
 * one fails closed.
 */
function listFieldNonEmpty(
  nonEmptyFields: readonly string[],
  emptyAllowedFields: readonly string[],
  field: string,
  unionNonEmptyFields: readonly string[] = [],
): boolean {
  const declaredNonEmpty = nonEmptyFields.includes(field);
  const declaredEmptyAllowed = emptyAllowedFields.includes(field);
  const declaredUnionNonEmpty = unionNonEmptyFields.includes(field);
  const classifiedCount = [declaredNonEmpty, declaredEmptyAllowed, declaredUnionNonEmpty].filter(Boolean).length;
  if (classifiedCount !== 1) {
    fail(
      'RESULT_INVALID',
      `list field ${JSON.stringify(field)} must be classified in exactly one of the declared non-empty / empty-allowed / union-non-empty rule lists`,
      [
        {
          path: field,
          message: 'List field empty-rule classification must be exactly one of non-empty / empty-allowed / union-non-empty',
        },
      ],
    );
  }
  return declaredNonEmpty;
}

/**
 * Individual empty-array rule of one JIT Read Set list field, resolved from the
 * three declared classes (S17-A-T01 / PO-S17-A-01, PO-S17-A-02).
 *
 * Under NORMAL a union-non-empty group member is individually optional — the
 * group's MERGED list is what must be non-empty. Under MES_MAINTENANCE every
 * group member stays individually non-empty, so the group rule never relaxes
 * the maintenance constraint.
 */
function jitListFieldNonEmpty(field: string, mode: WorkPacketExecutionMode): boolean {
  const individuallyNonEmpty = listFieldNonEmpty(
    JIT_NON_EMPTY_LIST_FIELDS,
    JIT_EMPTY_ALLOWED_LIST_FIELDS,
    field,
    JIT_UNION_NON_EMPTY_LIST_FIELDS,
  );
  return individuallyNonEmpty
    || (mode === 'MES_MAINTENANCE'
      && (JIT_UNION_NON_EMPTY_LIST_FIELDS.includes(field) || JIT_MAINTENANCE_NON_EMPTY_LIST_FIELDS.includes(field)));
}

/**
 * The union-non-empty group members that live inside `allowed_scope`, expressed
 * scope-relative for `validateJitScope` (derived from the single declared group
 * — no second hand-maintained list).
 */
function jitScopeUnionNonEmptyFields(): readonly string[] {
  return JIT_UNION_NON_EMPTY_LIST_FIELDS
    .filter((field) => field.startsWith('allowed_scope.'))
    .map((field) => field.slice('allowed_scope.'.length));
}

/**
 * Recovery candidate Plan slice/task grammar for the MES_MAINTENANCE lane
 * (recovery-plan-r3.md slices like S06-R-D with tasks S06-R-D-T01). The
 * lane binds the recovery candidate Plan, not MES canonical identity, so its
 * ids may carry one extra `-[A-Z]+` group. NORMAL keeps
 * the strict canonical grammar unchanged (no second NORMAL schema).
 */
const MAINTENANCE_SLICE_ID_RE = /^S\d+-[A-Z]+(?:-[A-Z]+)?$/;
const MAINTENANCE_TASK_ID_RE = /^S\d+-[A-Z]+(?:-[A-Z]+)?-T\d+$/;

function isLaneSliceId(mode: WorkPacketExecutionMode, id: string): boolean {
  return mode === 'MES_MAINTENANCE' ? MAINTENANCE_SLICE_ID_RE.test(id) : MES_SLICE_ID_RE.test(id);
}

function isLaneTaskId(mode: WorkPacketExecutionMode, id: string): boolean {
  return mode === 'MES_MAINTENANCE' ? MAINTENANCE_TASK_ID_RE.test(id) : MES_TASK_ID_RE.test(id);
}
/** Typed fail-closed outcomes used by the Work Packet seam. */
export type WorkPacketValidationCode =
  | 'RESULT_INVALID'
  | 'RESULT_BINDING_MISMATCH'
  | 'PLAN_GAP';

export interface WorkPacketFieldError {
  readonly path: string;
  readonly message: string;
}

/**
 * Closed error for malformed or stale Work Packet inputs.  `outcome` is kept
 * as an alias for callers that use the Result-validation error convention;
 * `code` is the canonical property for this seam.
 */
export class WorkPacketValidationError extends Error {
  public readonly code: WorkPacketValidationCode;
  public readonly outcome: WorkPacketValidationCode;
  public readonly fieldErrors: readonly WorkPacketFieldError[];

  constructor(
    code: WorkPacketValidationCode,
    message: string,
    fieldErrors: readonly WorkPacketFieldError[] = [],
  ) {
    super(message);
    this.name = 'WorkPacketValidationError';
    this.code = code;
    this.outcome = code;
    this.fieldErrors = fieldErrors;
    Object.setPrototypeOf(this, WorkPacketValidationError.prototype);
  }
}

/** Closed nested Git basis carried by a Work Packet. */
export interface WorkPacketGitBasis {
  readonly worktree: string;
  readonly base_ref: string;
}


/**
 * Closed MES_MAINTENANCE binding carried by a packet (canonical §4.2
 * snake_case tuple: frozen snapshot ref/sha256/count + forensic ref/sha256
 * + audit ref/sha256). Schema-only — the exact file-digest match is the
 * maintenance entry seam's machine closure.
 */
export interface WorkPacketMaintenanceBinding {
  readonly frozen_snapshot_ref: string;
  readonly frozen_snapshot_sha256: string;
  readonly frozen_fact_count: number;
  readonly forensic_ref: string;
  readonly forensic_sha256: string;
  readonly audit_ref: string;
  readonly audit_sha256: string;
}
/** Closed allowed/forbidden scope of a Slice Work Packet. */
export interface WorkPacketScope {
  readonly allowed_paths: readonly string[];
  readonly forbidden_paths: readonly string[];
}

/** The canonical Slice-level packet projected by Execute. */
export interface SliceWorkPacket {
  readonly execution_mode: WorkPacketExecutionMode;
  readonly target_agent: 'worker';
  readonly caller: 'brain';
  readonly stage_id: string;
  readonly slice_id: string;
  readonly project_root: string;
  readonly thin_plan_ref: string;
  readonly authority_refs: readonly string[];
  readonly actionToken: string;
  readonly code_anchors: readonly string[];
  /** MES_MAINTENANCE only (worker-template §4.2); omitted otherwise. */
  readonly maintenance_binding?: WorkPacketMaintenanceBinding;
  readonly git_basis: WorkPacketGitBasis;
  readonly scope: WorkPacketScope;
  readonly required_skills: readonly string[];
  readonly slice_task_ids: readonly string[];
  readonly stop_conditions: readonly string[];
  readonly expected_result: 'SLICE_CANDIDATE_READY';
}

/** The canonical per-task JIT Read Set projected inside a Slice lane. */
/**
 * The canonical per-task dispatch face projected inside a Slice lane: the
 * 11-item Plan information surface of `tech-spec/contracts.md#4.1` (U12).
 *
 * Not part of the face (typed no-write as unknown fields): `dependency_outputs`
 * (upstream output is an integration / dependency question the Worker does not
 * consume), the test-path list (test writes are a RULE — the seam's module test
 * directory), `branch` (head + worktree suffice), and the retired existing-
 * assertion / affected-verification / environment / escalation tables (behaviour
 * rules and self-discovered facts belong to the worker skill, not the face).
 */
export interface JitReadSet {
  readonly execution_mode: WorkPacketExecutionMode;
  /** Item 1: the three identities (the parent goal body is never disclosed). */
  readonly stage_id: string;
  readonly slice_id: string;
  readonly task_id: string;
  /** Item 2: result-style goal. */
  readonly task_goal: string;
  /**
   * Item 11: canonical worker-template field name `plan_ref` in every mode
   * (NORMAL = same thin-plan-ref; MES_MAINTENANCE = recovery candidate Thin Plan ref). The
   * non-canonical `accepted_plan_ref` alias is NOT part of the canonical
   * maintenance schema and is rejected as an unknown field.
   */
  readonly plan_ref: string;
  /** Item 4: start commit + worktree identity; never a branch. */
  readonly git_basis: {
    readonly head: string;
    readonly worktree: string;
  };
  /** Item 5: skills to load. */
  readonly required_skills: readonly string[];
  /**
   * Item 6 + item 8: module-level production paths and the project-level
   * forbidden paths (the latter may be empty).
   */
  readonly allowed_scope: {
    readonly code_paths: readonly string[];
    readonly forbidden_paths: readonly string[];
  };
  /** Item 9: PO pointers (identities only). */
  readonly po_ids: readonly string[];
  /** Item 10: seam pointers (identity + basis). */
  readonly seams: readonly JitSeamPointer[];
  /** Item 11: bound normative refs + module-level code anchors. */
  readonly authority_refs: readonly string[];
  readonly code_anchors: readonly string[];
  /** Item 3: decidable done criteria + stop conditions. */
  readonly done_criteria: readonly string[];
  readonly stop_conditions: readonly string[];
  /** MES_MAINTENANCE only; omitted otherwise. */
  readonly maintenance_binding?: WorkPacketMaintenanceBinding;
  /** Dispatch-mechanical: current lane binding token. */
  readonly actionToken: string;
}

/** One Seam pointer of the dispatch face: identity + basis, never the entity body. */
export interface JitSeamPointer {
  readonly seam_id: string;
  readonly basis_kind: JitSeamBasisKind;
  readonly basis_refs: readonly string[];
}

/** Closed Git basis of the dispatch face (head + worktree; no branch). */
export interface JitGitBasis {
  readonly head: string;
  readonly worktree: string;
}

/**
 * Canonical bounded Repair Work Packet (worker-template, pointer-first). It
 * is intentionally taskless: Brain points at the CV finding (`finding_ref`)
 * and its disposition (`disposition_ref`) plus the current basis refs; the
 * Worker re-reads the finding content itself through `finding_ref`, so the
 * packet NEVER transcribes repair content (no `repair_scope` /
 * `failed_criterion` / `concrete_counterexample` / `required_recheck_scope` /
 * `repair_diff_basis` — those are the retired five-field shape and are
 * unknown fields, fail closed).
 */
export interface BoundedRepairWorkPacket {
  readonly finding_ref: string;
  readonly disposition_ref: string;
  readonly current_basis_refs: readonly string[];
  readonly allowed_scope: readonly string[];
  readonly forbidden_scope: readonly string[];
  readonly actionToken: string;
  readonly expected_result: string;
}

/** Alias used by callers that spell the type with the template's wording. */
export type TaskJitReadSet = JitReadSet;
export type PerTaskJitReadSet = JitReadSet;
export type RepairWorkPacket = BoundedRepairWorkPacket;

export type WorkPacketShape = 'slice' | 'jit' | 'repair';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}

function fail(
  code: WorkPacketValidationCode,
  message: string,
  fieldErrors: readonly WorkPacketFieldError[] = [],
): never {
  throw new WorkPacketValidationError(code, message, fieldErrors);
}

function objectOrFail(value: unknown, label: string): Record<string, unknown> {
  if (!isObject(value)) fail('RESULT_INVALID', `${label} must be an object`);
  return value;
}

/**
 * Closed-set description of ONE declaration layer, derived from the SAME
 * declaration the membership check reads (no second field list).
 */
function closedSchemaText(fields: readonly EnvelopeFieldDeclaration[]): string {
  return declaredNames(fields).join(', ');
}

/**
 * Unknown keys of one closed layer fail closed and name the concrete problem:
 * every offending key in ONE refusal plus THIS layer's complete legal closed
 * set (the layer's own declaration; a nested object prints its own set, never
 * the top-level one — contracts §3.0 shape layer / PO-S64-A-02).
 */
function checkUnknownFields(
  value: Record<string, unknown>,
  fields: readonly EnvelopeFieldDeclaration[],
  label: string,
): void {
  const known = new Set(declaredNames(fields));
  const closedSchema = closedSchemaText(fields);
  const unknown = Object.keys(value).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    fail(
      'RESULT_INVALID',
      `${label} contains unknown field(s): ${unknown.map((key) => JSON.stringify(key)).join(', ')} (closed schema: ${closedSchema})`,
      unknown.map((key) => ({
        path: `${label}.${key}`,
        message: `Unknown field "${key}" (closed schema: ${closedSchema})`,
      })),
    );
  }
}

function requireFields(
  value: Record<string, unknown>,
  fields: readonly string[],
  label: string,
): void {
  const missing = fields.filter((field) => !Object.prototype.hasOwnProperty.call(value, field));
  if (missing.length > 0) {
    fail(
      'RESULT_INVALID',
      `${label} is missing required field(s): ${missing.join(', ')}`,
      missing.map((field) => ({ path: `${label}.${field}`, message: 'Required field is missing' })),
    );
  }
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || hasControlCharacter(value)) {
    fail('RESULT_INVALID', `${label} must be a non-empty string without control characters`, [
      { path: label, message: 'Expected a non-empty string without control characters' },
    ]);
  }
  return value;
}

/** Lexical root-relative path check; it performs no filesystem lookup. */
function rootRelativePath(value: unknown, label: string, allowDot = false): string {
  const stringValue = nonEmptyString(value, label);
  if (
    stringValue.startsWith('/') ||
    stringValue.startsWith('//') ||
    stringValue.includes('\\') ||
    /^[A-Za-z]:/.test(stringValue)
  ) {
    fail('RESULT_INVALID', `${label} must be a canonical root-relative path`, [
      { path: label, message: 'Absolute, drive-letter and backslash paths are not allowed' },
    ]);
  }
  const parts = stringValue.split('/');
  if (
    parts.some((part) => part.length === 0 || part === '..' || (part === '.' && !(allowDot && parts.length === 1)))
  ) {
    fail('RESULT_INVALID', `${label} must be a canonical root-relative path`, [
      { path: label, message: 'Empty, dot and traversal segments are not allowed' },
    ]);
  }
  // Keep the canonical helper as the common grammar authority where it can
  // express this path.  The explicit checks above additionally reject control
  // characters and make the `.` worktree root explicit.
  if (!allowDot || stringValue !== '.') {
    if (!isCanonicalRootRelativeRef(stringValue)) {
      fail('RESULT_INVALID', `${label} must be a canonical root-relative path`, [
        { path: label, message: 'Path is not root-bound' },
      ]);
    }
  }
  return stringValue;
}

function listOfStrings(
  value: unknown,
  label: string,
  options: { readonly nonEmpty?: boolean; readonly paths?: boolean } = {},
): string[] {
  if (!Array.isArray(value)) fail('RESULT_INVALID', `${label} must be an array`);
  if (options.nonEmpty === true && value.length === 0) {
    fail('RESULT_INVALID', `${label} must be non-empty`);
  }
  const output: string[] = [];
  const seen = new Set<string>();
  value.forEach((entry, index) => {
    const entryLabel = `${label}[${index}]`;
    const normalized = options.paths === true
      ? rootRelativePath(entry, entryLabel)
      : nonEmptyString(entry, entryLabel);
    if (seen.has(normalized)) {
      fail('RESULT_INVALID', `${label} contains duplicate entry ${JSON.stringify(normalized)}`, [
        { path: entryLabel, message: 'Duplicate entries are not allowed' },
      ]);
    }
    seen.add(normalized);
    output.push(normalized);
  });
  return output;
}

function authorityRefs(value: unknown, label: string, nonEmpty: boolean): string[] {
  if (!Array.isArray(value)) fail('RESULT_INVALID', `${label} must be an array of canonical authority refs`);
  if (nonEmpty && value.length === 0) fail('RESULT_INVALID', `${label} must be non-empty`);
  const seen = new Set<string>();
  const output: string[] = [];
  value.forEach((entry, index) => {
    if (!isCanonicalAuthorityRef(entry) || hasControlCharacter(entry)) {
      fail('RESULT_INVALID', `${label}[${index}] must be a canonical authority ref`, [
        { path: `${label}[${index}]`, message: 'Expected <root-relative-path>#<section/entity>' },
      ]);
    }
    if (seen.has(entry)) fail('RESULT_INVALID', `${label} contains duplicate entry ${JSON.stringify(entry)}`);
    seen.add(entry);
    output.push(entry);
  });
  return output;
}

function opaque(value: unknown, label: string): string {
  return nonEmptyString(value, label);
}

function executionMode(value: unknown, label: string): WorkPacketExecutionMode {
  if (
    typeof value !== 'string' ||
    !(WORK_PACKET_EXECUTION_MODES as readonly string[]).includes(value)
  ) {
    fail('RESULT_INVALID', `${label} must be one of ${WORK_PACKET_EXECUTION_MODES.join(', ')}`);
  }
  return value as WorkPacketExecutionMode;
}

function stageId(value: unknown, label: string): string {
  const id = nonEmptyString(value, label);
  if (!CANONICAL_STAGE_ID_RE.test(id)) fail('RESULT_INVALID', `${label} must be a canonical Stage ID (e.g. S03)`);
  return id;
}

function sliceId(value: unknown, label: string, mode: WorkPacketExecutionMode): string {
  const id = nonEmptyString(value, label);
  if (!isLaneSliceId(mode, id)) fail('RESULT_INVALID', `${label} must be a canonical Slice ID (e.g. S03-C)`);
  return id;
}

function taskId(value: unknown, label: string, mode: WorkPacketExecutionMode): string {
  const id = nonEmptyString(value, label);
  if (!isLaneTaskId(mode, id)) fail('RESULT_INVALID', `${label} must be a canonical Task ID (e.g. S03-C-T01)`);
  return id;
}

function plainTextList(value: unknown, label: string, nonEmpty = false): string[] {
  return listOfStrings(value, label, { nonEmpty });
}

function assertNoProtectedPath(paths: readonly string[], label: string): void {
  for (const entry of paths) {
    if (
      entry === '.git' ||
      entry.startsWith('.git/') ||
      entry === '.proofloop' ||
      entry.startsWith('.proofloop/') ||
      // Read-only archive roots (PO-S32-D-03 / commit-boundary.md): the Work
      // Packet allowed scope can never include the controlled archive
      // transaction's root (which also carries the current numbered Map archive
      // face), nor the legacy Map generation-directory root.
      entry === 'delivery/archive' ||
      entry.startsWith('delivery/archive/') ||
      entry === 'delivery/stage-map-archive' ||
      entry.startsWith('delivery/stage-map-archive/') ||
      // (S125-B-T01 / PO-S125-B-06) the frontend record surface is written by
      // the ONE controlled `frontend-merge` boundary only: a Work Packet
      // allowed scope can never carry it.
      entry === 'delivery/frontend' ||
      entry.startsWith('delivery/frontend/')
    ) {
      fail('RESULT_INVALID', `${label} must not include a protected path: ${entry}`);
    }
  }
}

function pathWithin(value: string, base: string): boolean {
  return value === base || value.startsWith(`${base}/`);
}

function assertDisjoint(
  first: readonly string[],
  second: readonly string[],
  firstLabel: string,
  secondLabel: string,
): void {
  for (const left of first) {
    for (const right of second) {
      if (pathWithin(left, right) || pathWithin(right, left)) {
        fail('RESULT_INVALID', `${firstLabel} overlaps ${secondLabel}: ${left} / ${right}`);
      }
    }
  }
}

function validateScope(
  value: unknown,
  label: string,
  allowedPathsNonEmpty: boolean,
  forbiddenPathsNonEmpty: boolean,
): WorkPacketScope {
  const scope = objectOrFail(value, label);
  checkUnknownFields(scope, SLICE_SCOPE_DECLARATION, label);
  requireFields(scope, declaredNames(SLICE_SCOPE_DECLARATION), label);
  const allowed = listOfStrings(scope.allowed_paths, `${label}.allowed_paths`, { nonEmpty: allowedPathsNonEmpty, paths: true });
  const forbidden = listOfStrings(scope.forbidden_paths, `${label}.forbidden_paths`, { nonEmpty: forbiddenPathsNonEmpty, paths: true });
  assertNoProtectedPath(allowed, `${label}.allowed_paths`);
  assertDisjoint(allowed, forbidden, `${label}.allowed_paths`, `${label}.forbidden_paths`);
  return { allowed_paths: allowed, forbidden_paths: forbidden };
}

function validateJitScope(
  value: unknown,
  label: string,
  codePathsNonEmpty: boolean,
  forbiddenPathsNonEmpty: boolean,
  unionNonEmptyFields: readonly string[],
): JitReadSet['allowed_scope'] {
  const scope = objectOrFail(value, label);
  checkUnknownFields(scope, JIT_SCOPE_DECLARATION, label);
  requireFields(scope, declaredNames(JIT_SCOPE_DECLARATION), label);
  const codePaths = listOfStrings(scope.code_paths, `${label}.code_paths`, { nonEmpty: codePathsNonEmpty, paths: true });
  const forbidden = listOfStrings(scope.forbidden_paths, `${label}.forbidden_paths`, { nonEmpty: forbiddenPathsNonEmpty, paths: true });
  // Declared union-non-empty groups: a group's MERGED list must hold at least
  // one entry. Members are individually optional where the group is declared
  // (NORMAL); under MES_MAINTENANCE every member is already required
  // individually non-empty, so this check never relaxes the maintenance rule.
  const unionMembers: string[][] = [];
  if (unionNonEmptyFields.includes('code_paths')) unionMembers.push(codePaths);
  if (unionNonEmptyFields.includes('forbidden_paths')) unionMembers.push(forbidden);
  if (unionMembers.length > 0 && unionMembers.every((member) => member.length === 0)) {
    fail(
      'RESULT_INVALID',
      `${label} must contain at least one entry across its declared union-non-empty list fields (${unionNonEmptyFields.join(', ')})`,
      [{ path: label, message: 'The declared union-non-empty group must hold at least one entry' }],
    );
  }
  assertNoProtectedPath(codePaths, `${label}.code_paths`);
  assertDisjoint(codePaths, forbidden, `${label}.code_paths`, `${label}.forbidden_paths`);
  return { code_paths: codePaths, forbidden_paths: forbidden };
}

function validatePacketGitBasis(value: unknown, label: string): WorkPacketGitBasis {
  const basis = objectOrFail(value, label);
  checkUnknownFields(basis, PACKET_GIT_BASIS_DECLARATION, label);
  requireFields(basis, declaredNames(PACKET_GIT_BASIS_DECLARATION), label);
  const worktree = nonEmptyString(basis.worktree, `${label}.worktree`);
  if (!isCanonicalWorktreeIdentity(worktree)) {
    fail('RESULT_INVALID', `${label}.worktree must be a canonical root-relative worktree path`, [
      { path: `${label}.worktree`, message: 'Not a canonical root-relative worktree path' },
    ]);
  }
  return {
    worktree,
    base_ref: opaque(basis.base_ref, `${label}.base_ref`),
  };
}

/**
 * Closed validation of the dispatch face's `git_basis` (start commit +
 * worktree). `branch` is not a member: a detached lane has none.
 */
function validateJitGitBasis(value: unknown, label: string): JitGitBasis {
  const basis = objectOrFail(value, label);
  checkUnknownFields(basis, JIT_GIT_BASIS_DECLARATION, label);
  requireFields(basis, declaredNames(JIT_GIT_BASIS_DECLARATION), label);
  const head = nonEmptyString(basis.head, `${label}.head`);
  if (!/^[0-9a-f]{40}$/.test(head)) {
    fail('RESULT_INVALID', `${label}.head must be a 40-char lowercase hex commit`, [
      { path: `${label}.head`, message: 'Expected a 40-char lowercase hex commit' },
    ]);
  }
  const worktree = nonEmptyString(basis.worktree, `${label}.worktree`);
  if (!isCanonicalWorktreeIdentity(worktree)) {
    fail('RESULT_INVALID', `${label}.worktree must be a canonical root-relative worktree path`, [
      { path: `${label}.worktree`, message: 'Not a canonical root-relative worktree path' },
    ]);
  }
  return { head, worktree };
}

/**
 * Closed validation of the dispatch face's Seam pointers: identity + basis kind
 * + basis refs. The Plan owns the Seam entity; a pointer carries no anchor, no
 * statement and no agreed/pending state.
 */
function seamPointers(value: unknown, label: string, nonEmpty: boolean): JitSeamPointer[] {
  if (!Array.isArray(value)) fail('RESULT_INVALID', `${label} must be an array of Seam pointers`);
  if (nonEmpty && value.length === 0) fail('RESULT_INVALID', `${label} must be non-empty`);
  const seen = new Set<string>();
  const output: JitSeamPointer[] = [];
  value.forEach((entry, index) => {
    const entryLabel = `${label}[${index}]`;
    const pointer = objectOrFail(entry, entryLabel);
    // Closed member set: identity + basis kind + basis refs. Checked by presence
    // and total member count, so the closure lives ONLY here (no second list).
    const members = Object.keys(pointer);
    if (
      members.length !== 3 ||
      !Object.prototype.hasOwnProperty.call(pointer, 'seam_id') ||
      !Object.prototype.hasOwnProperty.call(pointer, 'basis_kind') ||
      !Object.prototype.hasOwnProperty.call(pointer, 'basis_refs')
    ) {
      const unknown = members.filter(
        (key) => !(key === 'seam_id' || key === 'basis_kind' || key === 'basis_refs'),
      );
      fail(
        'RESULT_INVALID',
        unknown.length > 0
          ? `${entryLabel} contains unknown field(s): ${unknown.map((key) => JSON.stringify(key)).join(', ')}`
          : `${entryLabel} must carry exactly seam_id / basis_kind / basis_refs`,
        [{ path: entryLabel, message: 'A Seam pointer is identity + basis kind + basis refs only' }],
      );
    }
    const seamId = nonEmptyString(pointer.seam_id, `${entryLabel}.seam_id`);
    if (seen.has(seamId)) {
      fail('RESULT_INVALID', `${label} contains duplicate seam_id ${JSON.stringify(seamId)}`, [
        { path: `${entryLabel}.seam_id`, message: 'Duplicate Seam pointers are not allowed' },
      ]);
    }
    seen.add(seamId);
    const basisKind = pointer.basis_kind;
    if (!(JIT_SEAM_BASIS_KINDS as readonly unknown[]).includes(basisKind)) {
      fail('RESULT_INVALID', `${entryLabel}.basis_kind must be one of ${JIT_SEAM_BASIS_KINDS.join(', ')}`);
    }
    const basisRefs = plainTextList(pointer.basis_refs, `${entryLabel}.basis_refs`, true);
    output.push({ seam_id: seamId, basis_kind: basisKind as JitSeamBasisKind, basis_refs: basisRefs });
  });
  return output;
}

/**
 * Closed-shape validation of a packet maintenance_binding (canonical §4.2
 * snake_case tuple). Schema-only; unknown fields / bad digests / non-positive
 * counts fail closed.
 */
function validateMaintenanceBinding(value: unknown, label: string): WorkPacketMaintenanceBinding {
  const binding = objectOrFail(value, label);
  const KNOWN = declaredNames(MAINTENANCE_BINDING_DECLARATION);
  checkUnknownFields(binding, MAINTENANCE_BINDING_DECLARATION, label);
  requireFields(binding, KNOWN, label);
  for (const refField of ['frozen_snapshot_ref', 'forensic_ref', 'audit_ref'] as const) {
    rootRelativePath(binding[refField], `${label}.${refField}`);
  }
  for (const digestField of ['frozen_snapshot_sha256', 'forensic_sha256', 'audit_sha256'] as const) {
    const digest = binding[digestField];
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
      fail('RESULT_INVALID', `${label}.${digestField} must be a 64-char lowercase hex sha256`);
    }
  }
  const count = binding.frozen_fact_count;
  if (!isPositiveInteger(count)) {
    fail('RESULT_INVALID', `${label}.frozen_fact_count must be a positive integer`);
  }
  return {
    frozen_snapshot_ref: binding.frozen_snapshot_ref as string,
    frozen_snapshot_sha256: binding.frozen_snapshot_sha256 as string,
    frozen_fact_count: count,
    forensic_ref: binding.forensic_ref as string,
    forensic_sha256: binding.forensic_sha256 as string,
    audit_ref: binding.audit_ref as string,
    audit_sha256: binding.audit_sha256 as string,
  };
}

/**
 * Mode closure of the packet maintenance_binding: required exactly under
 * MES_MAINTENANCE and forbidden under NORMAL (no second
 * schema, no smuggling).
 */
function closeMaintenanceBinding(mode: WorkPacketExecutionMode, value: unknown, label: string): WorkPacketMaintenanceBinding | undefined {
  const present = value !== undefined;
  // Presence verdict comes from the ONE declared presence rule (same constant
  // the envelope registry links), so the mode closure has a single source.
  const verdict = MAINTENANCE_BINDING_PRESENCE({ execution_mode: mode });
  if (verdict === 'required' && !present) {
    fail('RESULT_INVALID', `${label} requires maintenance_binding under MES_MAINTENANCE (frozen/forensic/audit exact tuple)`);
  }
  if (verdict === 'forbidden' && present) {
    fail('RESULT_INVALID', `${label}.maintenance_binding is only valid under MES_MAINTENANCE`);
  }
  return present ? validateMaintenanceBinding(value, `${label}.maintenance_binding`) : undefined;
}

/** Validate a projected Slice-level Work Packet. */
export function validateSliceWorkPacket(value: unknown): SliceWorkPacket {
  const packet = objectOrFail(value, 'work_packet');
  checkUnknownFields(packet, SLICE_PACKET_DECLARATIONS, 'work_packet');
  // maintenance_binding is CONDITIONAL (required exactly under
  // MES_MAINTENANCE): it belongs to the closed known set but never to the
  // always-required set (closeMaintenanceBinding enforces the mode rule).
  requireFields(packet, SLICE_PACKET_REQUIRED_FIELDS, 'work_packet');

  const mode = executionMode(packet.execution_mode, 'work_packet.execution_mode');
  if (!(WORK_PACKET_TARGET_AGENTS as readonly unknown[]).includes(packet.target_agent)) fail('RESULT_INVALID', 'work_packet.target_agent must be "worker"');
  if (!(WORK_PACKET_CALLERS as readonly unknown[]).includes(packet.caller)) fail('RESULT_INVALID', 'work_packet.caller must be "brain"');
  const stage = stageId(packet.stage_id, 'work_packet.stage_id');
  const slice = sliceId(packet.slice_id, 'work_packet.slice_id', mode);
  if (slice.slice(0, slice.indexOf('-')) !== stage) {
    fail('RESULT_INVALID', `work_packet.slice_id ${slice} must belong to stage ${stage}`);
  }
  const projectRoot = nonEmptyString(packet.project_root, 'work_packet.project_root');
  const planRef = rootRelativePath(packet.thin_plan_ref, 'work_packet.thin_plan_ref');
  if (mode === 'MES_MAINTENANCE') {
    if (stage !== MAINTENANCE_LANE_STAGE) {
      fail('RESULT_INVALID', `work_packet.stage_id under MES_MAINTENANCE must be EXACTLY ${MAINTENANCE_LANE_STAGE} — the maintenance lane is ${MAINTENANCE_LANE_STAGE}-scoped (no lane widening)`);
    }
    if (planRef !== MAINTENANCE_LANE_PLAN_REF) {
      fail('RESULT_INVALID', `work_packet.thin_plan_ref under MES_MAINTENANCE must EXACTLY equal the recovery candidate ${MAINTENANCE_LANE_PLAN_REF} (stale candidate / accepted Plan substitution fails closed)`);
    }
  }
  const refs = authorityRefs(packet.authority_refs, 'work_packet.authority_refs', listFieldNonEmpty(SLICE_NON_EMPTY_LIST_FIELDS, SLICE_EMPTY_ALLOWED_LIST_FIELDS, 'authority_refs'));
  const token = opaque(packet.actionToken, 'work_packet.actionToken');
  const anchors = listOfStrings(packet.code_anchors, 'work_packet.code_anchors', { nonEmpty: listFieldNonEmpty(SLICE_NON_EMPTY_LIST_FIELDS, SLICE_EMPTY_ALLOWED_LIST_FIELDS, 'code_anchors'), paths: true });
  assertNoProtectedPath(anchors, 'work_packet.code_anchors');
  const gitBasis = validatePacketGitBasis(packet.git_basis, 'work_packet.git_basis');
  const scope = validateScope(
    packet.scope,
    'work_packet.scope',
    listFieldNonEmpty(SLICE_NON_EMPTY_LIST_FIELDS, SLICE_EMPTY_ALLOWED_LIST_FIELDS, 'scope.allowed_paths'),
    listFieldNonEmpty(SLICE_NON_EMPTY_LIST_FIELDS, SLICE_EMPTY_ALLOWED_LIST_FIELDS, 'scope.forbidden_paths'),
  );
  const skills = plainTextList(packet.required_skills, 'work_packet.required_skills', listFieldNonEmpty(SLICE_NON_EMPTY_LIST_FIELDS, SLICE_EMPTY_ALLOWED_LIST_FIELDS, 'required_skills'));
  const taskIds = listOfStrings(packet.slice_task_ids, 'work_packet.slice_task_ids', { nonEmpty: listFieldNonEmpty(SLICE_NON_EMPTY_LIST_FIELDS, SLICE_EMPTY_ALLOWED_LIST_FIELDS, 'slice_task_ids') });
  for (const [index, id] of taskIds.entries()) {
    if (!isLaneTaskId(mode, id)) fail('RESULT_INVALID', `work_packet.slice_task_ids[${index}] must be a canonical Task ID`);
    if (id.slice(0, id.lastIndexOf('-')) !== slice) {
      fail('RESULT_INVALID', `work_packet.slice_task_ids[${index}] must belong to slice ${slice}`);
    }
  }
  const stopConditions = plainTextList(packet.stop_conditions, 'work_packet.stop_conditions', listFieldNonEmpty(SLICE_NON_EMPTY_LIST_FIELDS, SLICE_EMPTY_ALLOWED_LIST_FIELDS, 'stop_conditions'));
  if (!(SLICE_PACKET_EXPECTED_RESULTS as readonly unknown[]).includes(packet.expected_result)) {
    fail('RESULT_INVALID', 'work_packet.expected_result must be "SLICE_CANDIDATE_READY"');
  }

  // `mode` is deliberately read/validated here even though both branches use
  // the same lexical Plan-ref grammar.  The branch distinction belongs to the
  // caller's binding; this seam must not invent MES prerequisites for any mode.
  return {
    execution_mode: mode,
    target_agent: 'worker',
    caller: 'brain',
    stage_id: stage,
    slice_id: slice,
    project_root: projectRoot,
    thin_plan_ref: planRef,
    authority_refs: refs,
    actionToken: token,
    code_anchors: anchors,
    maintenance_binding: closeMaintenanceBinding(mode, packet.maintenance_binding, 'work_packet'),
    git_basis: gitBasis,
    scope,
    required_skills: skills,
    slice_task_ids: taskIds,
    stop_conditions: stopConditions,
    expected_result: 'SLICE_CANDIDATE_READY',
  };
}

/**
 * The accepted Plan's canonical Task-id set of ONE Slice, as the accepted-Plan
 * reader already projects it (`readAcceptedPlanSliceObligationFingerprints` →
 * `slice_id` / `task_ids`; the same Slice/Task closure the readiness assembly
 * consumes). It arrives as an INPUT because this seam is PURE: it reads no MES
 * fact, no Git object and no file, so the Plan's set can only be handed to it —
 * and handing it over is what makes the comparison below possible at all.
 */
export interface AcceptedPlanSliceTaskSet {
  readonly slice_id: string;
  readonly task_ids: readonly string[];
}

/**
 * Validate a projected Slice-level Work Packet AGAINST the accepted Plan's
 * canonical Task-id set of that Slice.
 *
 * `slice_task_ids` is 「当前 Slice 的 canonical Task ID 集合」(worker-template
 * `## Slice Work Packet schema`), so the list must BE the Plan's set: a planned
 * Task the packet omits, a Task the Plan does not declare for this Slice, or
 * another Slice's identity is a typed `RESULT_BINDING_MISMATCH` no-write — never
 * a silently accepted transcription (a duplicated id is already refused by the
 * shape pass's own list rule). `validateSliceWorkPacket` above cannot decide this
 * by itself — a packet carries no Plan — so the Plan's set is an explicit input
 * here instead of an optional refinement of the shape pass.
 */
export function validateSliceWorkPacketAgainstPlan(
  value: unknown,
  planSlice: AcceptedPlanSliceTaskSet,
): SliceWorkPacket {
  const packet = validateSliceWorkPacket(value);
  const provided: unknown = planSlice;
  if (typeof provided !== 'object' || provided === null || Array.isArray(provided)) {
    fail('RESULT_INVALID', 'accepted Plan Slice task set must be a { slice_id, task_ids } object', [
      { path: 'accepted_plan', message: 'Expected the accepted Plan Slice task set object' },
    ]);
  }
  const record = provided as Record<string, unknown>;
  const planSliceId = sliceId(record.slice_id, 'accepted_plan.slice_id', packet.execution_mode);
  if (planSliceId !== packet.slice_id) {
    fail(
      'RESULT_BINDING_MISMATCH',
      `work_packet.slice_task_ids must be the accepted Plan's canonical Task set of Slice ${packet.slice_id}, but the Plan set names Slice ${planSliceId} — a packet is never checked against another Slice's Tasks`,
      [{ path: 'work_packet.slice_task_ids', message: `Plan set slice ${planSliceId} != packet slice ${packet.slice_id}` }],
    );
  }
  const planTaskIds = listOfStrings(record.task_ids, 'accepted_plan.task_ids', { nonEmpty: true });
  const planned = new Set<string>();
  for (const [index, id] of planTaskIds.entries()) {
    if (!isLaneTaskId(packet.execution_mode, id)) {
      fail('RESULT_INVALID', `accepted_plan.task_ids[${index}] must be a canonical Task ID`);
    }
    if (id.slice(0, id.lastIndexOf('-')) !== planSliceId) {
      fail('RESULT_INVALID', `accepted_plan.task_ids[${index}] must belong to slice ${planSliceId}`);
    }
    if (planned.has(id)) {
      fail('RESULT_INVALID', `accepted_plan.task_ids carries ${id} twice — the accepted Plan declares a Task once`);
    }
    planned.add(id);
  }

  // Same members, order-insensitive: the owner declares a SET. A duplicated id
  // never reaches here — the shape pass above already refuses it.
  const listed = new Set<string>();
  for (const id of packet.slice_task_ids) listed.add(id);
  const missing: string[] = [];
  for (const id of planTaskIds) {
    if (!listed.has(id)) missing.push(id);
  }
  const unplanned: string[] = [];
  for (const id of packet.slice_task_ids) {
    if (!planned.has(id) && !unplanned.includes(id)) unplanned.push(id);
  }
  if (missing.length > 0 || unplanned.length > 0) {
    const parts: string[] = [];
    if (missing.length > 0) parts.push(`missing planned Task(s) ${JSON.stringify(missing)}`);
    if (unplanned.length > 0) parts.push(`Task(s) the accepted Plan does not declare for this Slice ${JSON.stringify(unplanned)}`);
    fail(
      'RESULT_BINDING_MISMATCH',
      `work_packet.slice_task_ids ${JSON.stringify([...packet.slice_task_ids])} is not the accepted Plan's canonical Task set ${JSON.stringify([...planTaskIds])} of Slice ${planSliceId}: ${parts.join('; ')}`,
      [{ path: 'work_packet.slice_task_ids', message: parts.join('; ') }],
    );
  }
  return packet;
}

/** Validate a per-task JIT Read Set. */
/**
 * Validate the per-task dispatch face (the 11-item Plan information surface of
 * `tech-spec/contracts.md#4.1`, U12).
 *
 * The face projects pointers only: the Plan owns PO / Seam / Authority text, the
 * recipient resolves them through `plan_ref`. A retired projection
 * (`dependency_outputs` / a test-path list / `branch`) is an unknown field and
 * fails closed, so an old packet shape never silently rides along.
 */
export function validateJitReadSet(value: unknown): JitReadSet {
  const readSet = objectOrFail(value, 'jit_read_set');
  checkUnknownFields(readSet, JIT_READ_SET_DECLARATIONS, 'jit_read_set');
  // maintenance_binding is CONDITIONAL (required exactly under
  // MES_MAINTENANCE): it belongs to the closed known set but never to the
  // always-required set (closeMaintenanceBinding enforces the mode rule).
  requireFields(readSet, JIT_READ_SET_REQUIRED_FIELDS, 'jit_read_set');
  const mode = executionMode(readSet.execution_mode, 'jit_read_set.execution_mode');
  const id = taskId(readSet.task_id, 'jit_read_set.task_id', mode);
  const slice = sliceId(readSet.slice_id, 'jit_read_set.slice_id', mode);
  const stage = stageId(readSet.stage_id, 'jit_read_set.stage_id');
  // The three identities describe the SAME Task — no cross-lane widening.
  if (slice !== id.slice(0, id.lastIndexOf('-'))) {
    fail('RESULT_INVALID', `jit_read_set.slice_id ${slice} must be the Slice of task_id ${id}`);
  }
  if (stage !== slice.slice(0, slice.indexOf('-'))) {
    fail('RESULT_INVALID', `jit_read_set.stage_id ${stage} must be the Stage of slice_id ${slice}`);
  }
  const goal = nonEmptyString(readSet.task_goal, 'jit_read_set.task_goal');
  const planRef = rootRelativePath(readSet.plan_ref, 'jit_read_set.plan_ref');
  if (mode === 'MES_MAINTENANCE') {
    if (stage !== MAINTENANCE_LANE_STAGE) {
      fail('RESULT_INVALID', `jit_read_set.stage_id under MES_MAINTENANCE must belong to the ${MAINTENANCE_LANE_STAGE} maintenance lane (no lane widening)`);
    }
    if (planRef !== MAINTENANCE_LANE_PLAN_REF) {
      fail('RESULT_INVALID', `jit_read_set.plan_ref under MES_MAINTENANCE must EXACTLY equal the recovery candidate ${MAINTENANCE_LANE_PLAN_REF} (stale candidate / accepted Plan substitution fails closed)`);
    }
  }
  const gitBasis = validateJitGitBasis(readSet.git_basis, 'jit_read_set.git_basis');
  const skills = plainTextList(readSet.required_skills, 'jit_read_set.required_skills', jitListFieldNonEmpty('required_skills', mode));
  const scope = validateJitScope(
    readSet.allowed_scope,
    'jit_read_set.allowed_scope',
    jitListFieldNonEmpty('allowed_scope.code_paths', mode),
    jitListFieldNonEmpty('allowed_scope.forbidden_paths', mode),
    jitScopeUnionNonEmptyFields(),
  );
  const poIds = plainTextList(readSet.po_ids, 'jit_read_set.po_ids', jitListFieldNonEmpty('po_ids', mode));
  const seenPoIds = new Set<string>();
  for (const poId of poIds) {
    if (seenPoIds.has(poId)) {
      fail('RESULT_INVALID', `jit_read_set.po_ids contains duplicate pointer ${JSON.stringify(poId)}`);
    }
    seenPoIds.add(poId);
  }
  const seams = seamPointers(readSet.seams, 'jit_read_set.seams', jitListFieldNonEmpty('seams', mode));
  const refs = authorityRefs(readSet.authority_refs, 'jit_read_set.authority_refs', jitListFieldNonEmpty('authority_refs', mode));
  const anchors = listOfStrings(readSet.code_anchors, 'jit_read_set.code_anchors', { nonEmpty: jitListFieldNonEmpty('code_anchors', mode), paths: true });
  assertNoProtectedPath(anchors, 'jit_read_set.code_anchors');
  const doneCriteria = plainTextList(readSet.done_criteria, 'jit_read_set.done_criteria', jitListFieldNonEmpty('done_criteria', mode));
  const stopConditions = plainTextList(readSet.stop_conditions, 'jit_read_set.stop_conditions', jitListFieldNonEmpty('stop_conditions', mode));
  const token = opaque(readSet.actionToken, 'jit_read_set.actionToken');
  return {
    execution_mode: mode,
    stage_id: stage,
    slice_id: slice,
    task_id: id,
    task_goal: goal,
    plan_ref: planRef,
    git_basis: gitBasis,
    required_skills: skills,
    allowed_scope: scope,
    po_ids: poIds,
    seams,
    authority_refs: refs,
    code_anchors: anchors,
    done_criteria: doneCriteria,
    stop_conditions: stopConditions,
    maintenance_binding: closeMaintenanceBinding(mode, readSet.maintenance_binding, 'jit_read_set'),
    actionToken: token,
  };
}

/** Validate a taskless bounded Repair Work Packet. */
/**
 * Validate a taskless bounded Repair Work Packet (worker-template
 * pointer-first closed set: `finding_ref` / `disposition_ref` /
 * `current_basis_refs` / `allowed_scope` / `forbidden_scope` /
 * `actionToken` / `expected_result`). The retired five-field repair shape
 * (repair_scope / failed_criterion / concrete_counterexample /
 * required_recheck_scope / repair_diff_basis) is outside the closed set and
 * fails closed as unknown fields — finding content is never transcribed
 * into the packet, it is re-read by the Worker through `finding_ref`.
 */
export function validateBoundedRepairWorkPacket(value: unknown): BoundedRepairWorkPacket {
  const packet = objectOrFail(value, 'repair_work_packet');
  checkUnknownFields(packet, REPAIR_PACKET_DECLARATIONS, 'repair_work_packet');
  requireFields(packet, REPAIR_PACKET_REQUIRED_FIELDS, 'repair_work_packet');
  const findingRef = rootRelativePath(packet.finding_ref, 'repair_work_packet.finding_ref');
  const dispositionRef = rootRelativePath(packet.disposition_ref, 'repair_work_packet.disposition_ref');
  const basisRefs = listOfStrings(packet.current_basis_refs, 'repair_work_packet.current_basis_refs', {
    nonEmpty: listFieldNonEmpty(REPAIR_NON_EMPTY_LIST_FIELDS, REPAIR_EMPTY_ALLOWED_LIST_FIELDS, 'current_basis_refs'),
    paths: true,
  });
  const repairScope = listOfStrings(packet.allowed_scope, 'repair_work_packet.allowed_scope', {
    nonEmpty: listFieldNonEmpty(REPAIR_NON_EMPTY_LIST_FIELDS, REPAIR_EMPTY_ALLOWED_LIST_FIELDS, 'allowed_scope'),
    paths: true,
  });
  const forbiddenScope = listOfStrings(packet.forbidden_scope, 'repair_work_packet.forbidden_scope', { nonEmpty: listFieldNonEmpty(REPAIR_NON_EMPTY_LIST_FIELDS, REPAIR_EMPTY_ALLOWED_LIST_FIELDS, 'forbidden_scope'), paths: true });
  assertNoProtectedPath(basisRefs, 'repair_work_packet.current_basis_refs');
  assertNoProtectedPath(repairScope, 'repair_work_packet.allowed_scope');
  return {
    finding_ref: findingRef,
    disposition_ref: dispositionRef,
    current_basis_refs: basisRefs,
    allowed_scope: repairScope,
    forbidden_scope: forbiddenScope,
    actionToken: opaque(packet.actionToken, 'repair_work_packet.actionToken'),
    expected_result: nonEmptyString(packet.expected_result, 'repair_work_packet.expected_result'),
  };
}

/** Canonical alias matching the short template name. */
export const validateRepairWorkPacket = validateBoundedRepairWorkPacket;
/** Canonical aliases used by callers that spell out the per-task wording. */
export const validateTaskJitReadSet = validateJitReadSet;
export const validatePerTaskJitReadSet = validateJitReadSet;

/**
 * Determine which closed Work Packet shape an input intends to use.  This is
 * only a dispatch helper; it does not accept the input or relax a validator.
 */
export function getWorkPacketShape(value: unknown): WorkPacketShape {
  const object = isObject(value) ? value : undefined;
  if (object !== undefined && Object.prototype.hasOwnProperty.call(object, 'finding_ref')) return 'repair';
  if (object !== undefined && Object.prototype.hasOwnProperty.call(object, 'task_id')) return 'jit';
  return 'slice';
}

export type ValidatedWorkPacket = SliceWorkPacket | JitReadSet | BoundedRepairWorkPacket;

/** Validate any of the three canonical shapes using closed-shape dispatch. */
export function validateWorkPacket(value: unknown, shape: WorkPacketShape = getWorkPacketShape(value)): ValidatedWorkPacket {
  if (shape === 'slice') return validateSliceWorkPacket(value);
  if (shape === 'jit') return validateJitReadSet(value);
  if (shape === 'repair') return validateBoundedRepairWorkPacket(value);
  // Defensive guard for JavaScript callers passing an unknown discriminator.
  fail('RESULT_INVALID', `unknown Work Packet shape ${JSON.stringify(shape)}`);
}

/** Convenience alias for generic callers. */
export const validatePacket = validateWorkPacket;
