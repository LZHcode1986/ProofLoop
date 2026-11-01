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

/** Closed execution branches for Worker packets. */
export const WORK_PACKET_EXECUTION_MODES = ['NORMAL', 'MES_MAINTENANCE'] as const;
export type WorkPacketExecutionMode = (typeof WORK_PACKET_EXECUTION_MODES)[number];

/**
 * Canonical closed field-name sets + list-field non-empty rules of the three
 * Work Packet shapes. These validators are the single schema source: each
 * validator consumes its own list as the closed field set / non-empty rule,
 * and the envelope family re-exports the lists (S15-J-T01 / PO-S15-J-01) — no
 * second hand-maintained field list.
 */

/** Closed Slice-level Work Packet field-name set. */
export const SLICE_PACKET_FIELDS: readonly string[] = [
  'execution_mode',
  'target_agent',
  'caller',
  'stage_id',
  'slice_id',
  'project_root',
  'thin_plan_ref',
  'authority_refs',
  'actionToken',
  'code_anchors',
  'maintenance_binding',
  'git_basis',
  'scope',
  'required_skills',
  'slice_task_ids',
  'stop_conditions',
  'expected_result',
];

/** Closed per-Task JIT Read Set field-name set. */
export const JIT_READ_SET_FIELDS: readonly string[] = [
  'execution_mode',
  'task_id',
  'task_goal',
  'plan_ref',
  'authority_refs',
  'code_anchors',
  'maintenance_binding',
  'allowed_scope',
  'dependency_outputs',
  'done_criteria',
  'stop_conditions',
  'required_skills',
  'actionToken',
];

/** Closed bounded Repair Work Packet field-name set (pointer-first; taskless). */
export const REPAIR_PACKET_FIELDS: readonly string[] = [
  'finding_ref',
  'disposition_ref',
  'current_basis_refs',
  'allowed_scope',
  'forbidden_scope',
  'actionToken',
  'expected_result',
];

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

/** JIT Read Set list fields that MAY be empty on their own. */
export const JIT_EMPTY_ALLOWED_LIST_FIELDS: readonly string[] = ['allowed_scope.forbidden_paths', 'dependency_outputs'];

/**
 * JIT Read Set list fields that form the union-non-empty group (S17-A-T01 /
 * PO-S17-A-02). Each member MAY be empty on its own under NORMAL, but the
 * group's MERGED list must hold at least one entry; under MES_MAINTENANCE every
 * member stays individually non-empty, so the group rule never relaxes the
 * maintenance constraint.
 */
export const JIT_UNION_NON_EMPTY_LIST_FIELDS: readonly string[] = ['allowed_scope.code_paths', 'allowed_scope.test_paths'];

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
 * S17-A-T01 / PO-S15-K-01). A member of the union-non-empty group is
 * individually optional; the group's MERGED list must hold at least one entry
 * (`validateJitScope`). Mutating any list changes the validator outcome for at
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
    || (mode === 'MES_MAINTENANCE' && JIT_UNION_NON_EMPTY_LIST_FIELDS.includes(field));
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
export interface JitReadSet {
  readonly execution_mode: WorkPacketExecutionMode;
  readonly task_id: string;
  readonly task_goal: string;
  /**
   * Canonical worker-template field name: `plan_ref` in every mode
   * (NORMAL = same thin-plan-ref; MES_MAINTENANCE = recovery candidate Thin Plan ref). The
   * non-canonical `accepted_plan_ref` alias is NOT part of the canonical
   * maintenance schema and is rejected as an unknown field.
   */
  readonly plan_ref: string;
  readonly authority_refs: readonly string[];
  readonly code_anchors: readonly string[];
  /** MES_MAINTENANCE only; omitted otherwise. */
  readonly maintenance_binding?: WorkPacketMaintenanceBinding;
  readonly allowed_scope: {
    readonly code_paths: readonly string[];
    readonly test_paths: readonly string[];
    readonly forbidden_paths: readonly string[];
  };
  readonly dependency_outputs: readonly string[];
  readonly done_criteria: readonly string[];
  readonly stop_conditions: readonly string[];
  readonly required_skills: readonly string[];
  readonly actionToken: string;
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

function checkUnknownFields(
  value: Record<string, unknown>,
  known: ReadonlySet<string>,
  label: string,
): void {
  const unknown = Object.keys(value).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    fail(
      'RESULT_INVALID',
      `${label} contains unknown field(s): ${unknown.map((key) => JSON.stringify(key)).join(', ')}`,
      unknown.map((key) => ({ path: `${label}.${key}`, message: `Unknown field "${key}"` })),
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
      // Read-only archive root (PO-S32-D-03): the Work Packet allowed scope
      // can never include the controlled archive transaction's root.
      entry === 'delivery/archive' ||
      entry.startsWith('delivery/archive/')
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
  checkUnknownFields(scope, new Set(['allowed_paths', 'forbidden_paths']), label);
  requireFields(scope, ['allowed_paths', 'forbidden_paths'], label);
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
  testPathsNonEmpty: boolean,
  forbiddenPathsNonEmpty: boolean,
  unionNonEmptyFields: readonly string[],
): JitReadSet['allowed_scope'] {
  const scope = objectOrFail(value, label);
  checkUnknownFields(scope, new Set(['code_paths', 'test_paths', 'forbidden_paths']), label);
  requireFields(scope, ['code_paths', 'test_paths', 'forbidden_paths'], label);
  const codePaths = listOfStrings(scope.code_paths, `${label}.code_paths`, { nonEmpty: codePathsNonEmpty, paths: true });
  const testPaths = listOfStrings(scope.test_paths, `${label}.test_paths`, { nonEmpty: testPathsNonEmpty, paths: true });
  const forbidden = listOfStrings(scope.forbidden_paths, `${label}.forbidden_paths`, { nonEmpty: forbiddenPathsNonEmpty, paths: true });
  // Declared union-non-empty groups: a group's MERGED list must hold at least
  // one entry. Members are individually optional where the group is declared
  // (NORMAL); under MES_MAINTENANCE every member is already required
  // individually non-empty, so this check never relaxes the maintenance rule.
  const unionMembers: string[][] = [];
  if (unionNonEmptyFields.includes('code_paths')) unionMembers.push(codePaths);
  if (unionNonEmptyFields.includes('test_paths')) unionMembers.push(testPaths);
  if (unionNonEmptyFields.includes('forbidden_paths')) unionMembers.push(forbidden);
  if (unionMembers.length > 0 && unionMembers.every((member) => member.length === 0)) {
    fail(
      'RESULT_INVALID',
      `${label} must contain at least one entry across its declared union-non-empty list fields (${unionNonEmptyFields.join(', ')})`,
      [{ path: label, message: 'The declared union-non-empty group must hold at least one entry' }],
    );
  }
  assertNoProtectedPath(codePaths, `${label}.code_paths`);
  assertNoProtectedPath(testPaths, `${label}.test_paths`);
  assertDisjoint(codePaths, forbidden, `${label}.code_paths`, `${label}.forbidden_paths`);
  assertDisjoint(testPaths, forbidden, `${label}.test_paths`, `${label}.forbidden_paths`);
  return { code_paths: codePaths, test_paths: testPaths, forbidden_paths: forbidden };
}

function validatePacketGitBasis(value: unknown, label: string): WorkPacketGitBasis {
  const basis = objectOrFail(value, label);
  checkUnknownFields(basis, new Set(['worktree', 'base_ref']), label);
  requireFields(basis, ['worktree', 'base_ref'], label);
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
 * Closed-shape validation of a packet maintenance_binding (canonical §4.2
 * snake_case tuple). Schema-only; unknown fields / bad digests / non-positive
 * counts fail closed.
 */
function validateMaintenanceBinding(value: unknown, label: string): WorkPacketMaintenanceBinding {
  const binding = objectOrFail(value, label);
  const KNOWN = new Set([
    'frozen_snapshot_ref',
    'frozen_snapshot_sha256',
    'frozen_fact_count',
    'forensic_ref',
    'forensic_sha256',
    'audit_ref',
    'audit_sha256',
  ]);
  checkUnknownFields(binding, KNOWN, label);
  requireFields(binding, [...KNOWN], label);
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
  if (typeof count !== 'number' || !Number.isInteger(count) || count <= 0) {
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
  if (mode === 'MES_MAINTENANCE' && !present) {
    fail('RESULT_INVALID', `${label} requires maintenance_binding under MES_MAINTENANCE (frozen/forensic/audit exact tuple)`);
  }
  if (mode !== 'MES_MAINTENANCE' && present) {
    fail('RESULT_INVALID', `${label}.maintenance_binding is only valid under MES_MAINTENANCE`);
  }
  return present ? validateMaintenanceBinding(value, `${label}.maintenance_binding`) : undefined;
}

/** Validate a projected Slice-level Work Packet. */
export function validateSliceWorkPacket(value: unknown): SliceWorkPacket {
  const packet = objectOrFail(value, 'work_packet');
  const known = new Set(SLICE_PACKET_FIELDS);
  checkUnknownFields(packet, known, 'work_packet');
  // maintenance_binding is CONDITIONAL (required exactly under
  // MES_MAINTENANCE): it belongs to the closed known set but never to the
  // always-required set (closeMaintenanceBinding enforces the mode rule).
  requireFields(
    packet,
    SLICE_PACKET_FIELDS.filter((field) => field !== 'maintenance_binding'),
    'work_packet',
  );

  const mode = executionMode(packet.execution_mode, 'work_packet.execution_mode');
  if (packet.target_agent !== 'worker') fail('RESULT_INVALID', 'work_packet.target_agent must be "worker"');
  if (packet.caller !== 'brain') fail('RESULT_INVALID', 'work_packet.caller must be "brain"');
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
  if (packet.expected_result !== 'SLICE_CANDIDATE_READY') {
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

/** Validate a per-task JIT Read Set. */
export function validateJitReadSet(value: unknown): JitReadSet {
  const readSet = objectOrFail(value, 'jit_read_set');
  const known = new Set(JIT_READ_SET_FIELDS);
  checkUnknownFields(readSet, known, 'jit_read_set');
  // maintenance_binding is CONDITIONAL (required exactly under
  // MES_MAINTENANCE): it belongs to the closed known set but never to the
  // always-required set (closeMaintenanceBinding enforces the mode rule).
  requireFields(
    readSet,
    JIT_READ_SET_FIELDS.filter((field) => field !== 'maintenance_binding'),
    'jit_read_set',
  );
  const mode = executionMode(readSet.execution_mode, 'jit_read_set.execution_mode');
  const id = taskId(readSet.task_id, 'jit_read_set.task_id', mode);
  const goal = nonEmptyString(readSet.task_goal, 'jit_read_set.task_goal');
  const planRef = rootRelativePath(readSet.plan_ref, 'jit_read_set.plan_ref');
  if (mode === 'MES_MAINTENANCE') {
    if (id.slice(0, id.indexOf('-')) !== MAINTENANCE_LANE_STAGE) {
      fail('RESULT_INVALID', `jit_read_set.task_id under MES_MAINTENANCE must belong to the ${MAINTENANCE_LANE_STAGE} maintenance lane (no lane widening)`);
    }
    if (planRef !== MAINTENANCE_LANE_PLAN_REF) {
      fail('RESULT_INVALID', `jit_read_set.plan_ref under MES_MAINTENANCE must EXACTLY equal the recovery candidate ${MAINTENANCE_LANE_PLAN_REF} (stale candidate / accepted Plan substitution fails closed)`);
    }
  }
  const refs = authorityRefs(readSet.authority_refs, 'jit_read_set.authority_refs', jitListFieldNonEmpty('authority_refs', mode));
  const anchors = listOfStrings(readSet.code_anchors, 'jit_read_set.code_anchors', { nonEmpty: jitListFieldNonEmpty('code_anchors', mode), paths: true });
  assertNoProtectedPath(anchors, 'jit_read_set.code_anchors');
  const scope = validateJitScope(
    readSet.allowed_scope,
    'jit_read_set.allowed_scope',
    jitListFieldNonEmpty('allowed_scope.code_paths', mode),
    jitListFieldNonEmpty('allowed_scope.test_paths', mode),
    jitListFieldNonEmpty('allowed_scope.forbidden_paths', mode),
    jitScopeUnionNonEmptyFields(),
  );
  const dependencyOutputs = plainTextList(readSet.dependency_outputs, 'jit_read_set.dependency_outputs', jitListFieldNonEmpty('dependency_outputs', mode));
  const doneCriteria = plainTextList(readSet.done_criteria, 'jit_read_set.done_criteria', jitListFieldNonEmpty('done_criteria', mode));
  const stopConditions = plainTextList(readSet.stop_conditions, 'jit_read_set.stop_conditions', jitListFieldNonEmpty('stop_conditions', mode));
  const skills = plainTextList(readSet.required_skills, 'jit_read_set.required_skills', jitListFieldNonEmpty('required_skills', mode));
  const token = opaque(readSet.actionToken, 'jit_read_set.actionToken');
  return {
    execution_mode: mode,
    task_id: id,
    task_goal: goal,
    plan_ref: planRef,
    authority_refs: refs,
    code_anchors: anchors,
    maintenance_binding: closeMaintenanceBinding(mode, readSet.maintenance_binding, 'jit_read_set'),
    allowed_scope: scope,
    dependency_outputs: dependencyOutputs,
    done_criteria: doneCriteria,
    stop_conditions: stopConditions,
    required_skills: skills,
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
  const known = new Set(REPAIR_PACKET_FIELDS);
  checkUnknownFields(packet, known, 'repair_work_packet');
  requireFields(packet, REPAIR_PACKET_FIELDS, 'repair_work_packet');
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
