/**
 * Deterministic Git boundary closure for the public `proofloop boundary close`
 * command (the Boundary CLI architecture blueprint,
 * Part B §4–§7; .agents/contracts/brain/automation/commit-boundary.md is the semantic
 * source for per-type scope and canonical commit messages).
 *
 * This module owns only mechanical Git facts and writes. Brain decides when a
 * boundary is appropriate and performs any recovery; this function never
 * stashes, resets, restores, rebases, merges, pushes, or edits artifacts.
 *
 * Worktree semantics: a STRICT dirty gate runs before any Git write — every
 * actual dirty/untracked path must belong to this boundary's normal scope or be
 * explicitly listed in `tolerated_paths`; otherwise the boundary fails closed with
 * `BOUNDARY.SCOPE_VIOLATION` and leaves HEAD and the index unchanged. Explicit
 * tolerated paths are exact files, must already be dirty, and are never staged or
 * committed. `slice-output` keeps its separate typed other-Slice tolerance. Any
 * dirty path that resolves to `.git/**` / `.proofloop/**` or escapes the project
 * root also fails closed before staging (`BOUNDARY.SCOPE_VIOLATION`).
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { canonicalPathWithinRoot } from './path-guard';
import { readGitHead, resolveGitRoot } from './git-source';
import { deriveEnginePublicationProvenance, type EnginePublicationProvenance } from './evidence/source-admission';
import {
  FrontendMergeError,
  FRONTEND_MERGE_REQUEST_FIELDS,
  closeFrontendMerge,
  isFrontendRecordPath,
  validateFrontendMergeRequest,
  type FrontendMergeErrorCode,
  type FrontendMergeRequestFields,
} from './frontend-merge';
export const BOUNDARY_TYPES = [
  'baseline-authority',
  'stage-plan',
  'artifact-archive',
  'map-archive',
  'slice-output',
  'authority-update',
  'workflow-contract-update',
  'prototype-checkpoint',
  'stage-close',
  'direct-fix',
  'runtime-repair',
  // (S125-B-T01 / PO-S125-B-01 / contracts §4.8 `frontend-delivery-boundary`)
  // The ONE added Git boundary kind: the controlled frontend batch merge /
  // adoption registration. Its two closed forms are declared in ONE place
  // (`frontend-merge.ts#FRONTEND_MERGE_FORM_FIELDS`) consumed by the request
  // validator, this module's presence rules and the read-only shape query.
  'frontend-merge',
] as const;

export type BoundaryType = (typeof BOUNDARY_TYPES)[number];

/**
 * (S100-F-T01 / PO-S100-F-01; STATIC-40) The `expected_worktree` TARGET of every
 * boundary type — this module is the Git request owner, so the declaration of
 * "which worktree does this request's mechanical transaction run in" lives here
 * and nowhere else. The record is TOTAL over `BoundaryType`: adding a boundary
 * type is a compile error until its target is declared, so no second list can
 * drift.
 *
 * `ownership` is the closed ownership axis (the query renders the target per
 * kind, the CLI target validator consumes the same declaration instead of
 * keeping its own worktree-targeted set); `diagnostic_label` is the ownership
 * phrase a wrong-side refusal must name, and `expected_worktree` is the
 * operator-facing meaning of the field for that shape.
 */
export type BoundaryExpectedWorktreeOwnership =
  | 'primary-project-root'
  | 'slice-lane-worktree'
  | 'prototype-lane-worktree';

export interface BoundaryExpectedWorktreeTarget {
  readonly ownership: BoundaryExpectedWorktreeOwnership;
  /** Ownership phrase a wrong-side refusal names (never re-typed at the refusal). */
  readonly diagnostic_label: string;
  /** Operator-facing meaning of `expected_worktree` for this boundary type. */
  readonly expected_worktree: string;
}

const PRIMARY_PROJECT_ROOT_TARGET: BoundaryExpectedWorktreeTarget = {
  ownership: 'primary-project-root',
  diagnostic_label: 'the canonical Project Root (主仓)',
  expected_worktree:
    'expected_worktree 的目标归属是主仓（canonical Project Root）：普通 boundary 的机械事务在主仓执行；该字段可省略或必须为 "."，任何其它目标在写前 typed 拒绝',
};
const SLICE_LANE_TARGET: BoundaryExpectedWorktreeTarget = {
  ownership: 'slice-lane-worktree',
  diagnostic_label: 'the canonical Slice lane worktree',
  expected_worktree:
    'expected_worktree 的目标是 canonical Slice lane worktree（同一 Git common repository 的 linked worktree）：必须显式给出，且等于本 boundary 自己 stage 与 slice 的 lane .proofloop/worktrees/<stage>-<slice>；其它 lane 或缺少该字段在写前 typed 拒绝',
};
const PROTOTYPE_LANE_TARGET: BoundaryExpectedWorktreeTarget = {
  ownership: 'prototype-lane-worktree',
  diagnostic_label: 'the Prototype lane worktree',
  expected_worktree:
    'expected_worktree 的目标是 Prototype lane worktree（同一 Git common repository）：必须显式给出且位于 .proofloop/worktrees/prototype- 之下；其它目标或缺少该字段在写前 typed 拒绝',
};

/**
 * Held by reference (never a copy, never frozen — the same discipline as the
 * other owner constants in this module): the query and the CLI target
 * validator both read THIS declaration at call time, so a re-bound declaration
 * moves both answers together.
 */
export const BOUNDARY_EXPECTED_WORKTREE_TARGETS: Readonly<Record<BoundaryType, BoundaryExpectedWorktreeTarget>> = {
  'baseline-authority': PRIMARY_PROJECT_ROOT_TARGET,
  'stage-plan': PRIMARY_PROJECT_ROOT_TARGET,
  'artifact-archive': PRIMARY_PROJECT_ROOT_TARGET,
  'map-archive': PRIMARY_PROJECT_ROOT_TARGET,
  'slice-output': SLICE_LANE_TARGET,
  'authority-update': PRIMARY_PROJECT_ROOT_TARGET,
  'workflow-contract-update': PRIMARY_PROJECT_ROOT_TARGET,
  'prototype-checkpoint': PROTOTYPE_LANE_TARGET,
  'stage-close': PRIMARY_PROJECT_ROOT_TARGET,
  'direct-fix': PRIMARY_PROJECT_ROOT_TARGET,
  'runtime-repair': PRIMARY_PROJECT_ROOT_TARGET,
  // (PO-S125-B-01) the frontend merge / adoption transaction runs in the
  // canonical main repository only: it merges INTO the configured main branch.
  'frontend-merge': PRIMARY_PROJECT_ROOT_TARGET,
};

export interface BoundaryCloseRequest {
  readonly boundary_type: BoundaryType;
  readonly expected_head?: string;
  readonly stage?: string;
  readonly slice?: string;
  /**
   * Attempt-scoped candidate identity (slice-output only): the canonical
   * 64-hex Work identity tag of THIS attempt (`mes:work:<stage>:<slice>:<tag>`).
   * REQUIRED for slice-output; REJECTED for every other boundary type. The
   * durable candidate ref derives as `proofloop-<stage>-<slice>-<attempt_scope>`;
   * a legacy/plain Work identity omits the field and keeps the plain ref.
   */
  readonly attempt_scope?: string;
  /**
   * Files declared dirty by OTHER Slices' persisted Worker facts (slice-output
   * only). Tolerance scope ONLY: these paths may remain dirty in an
   * interleaved worktree but are NEVER selected, staged or committed by this
   * boundary.
   */
  /**
   * Explicitly tolerated dirty files for this boundary. These are exact
   * root-relative paths: they may remain dirty but are never selected, staged,
   * or committed. Every listed path must be dirty at transaction start.
   */
  readonly tolerated_paths?: readonly string[];
  readonly other_slice_declared_files?: readonly string[];
  readonly paths?: readonly string[];
  readonly description?: string;
  readonly expected_branch?: string;
  /**
   * `frontend-merge` ONLY: the closed form discriminator (`batch` | `adoption`
   * — owner `frontend-merge.ts#FRONTEND_MERGE_FORMS`) plus that form's exact
   * binding fields. The file set is NEVER caller-declared here: it is
   * recomputed from the fixed two Git ends.
   */
  readonly frontend_form?: string;
  readonly delivery_cycle_id?: string;
  readonly handoff_commit?: string;
  readonly handoff_blob_sha256?: string;
  readonly batch_id?: string;
  readonly batch_head?: string;
  readonly review_ref?: string;
  readonly finish_commit?: string;
  readonly confirmation_entry_id?: string;
}

/** One Task's declared module scope inside the accepted Plan's Slice. */
export interface BoundaryPlanTaskScope {
  readonly code_paths: readonly string[];
  readonly test_paths: readonly string[];
}

/**
 * The Runtime-derived module scope of ONE Slice (accepted Plan per-Task
 * `execution_scope`). Derived facts only — never a caller-declared value.
 */
export interface BoundaryPlanScope {
  /**
   * Union of this Slice's per-Task `code_paths` + `test_paths`: the TOLERANCE
   * basis (a dirty path inside it but outside the declared Work Packet `paths`
   * is the recorded one-level crossing) and the level-2 refusal boundary.
   */
  readonly slice_roots: readonly string[];
  /** Per-Task module scope of this Slice — the level-1 attribution evidence. */
  readonly task_scopes: Readonly<Record<string, BoundaryPlanTaskScope>>;
}

/**
 * Runtime-derived boundary inputs (S62-D-T01). These are NEVER part of the
 * public request face: the caller cannot declare them, and the Runtime derives
 * them from the durable lane Work / accepted Plan facts it owns.
 */
export interface BoundaryCloseOptions {
  /**
   * `slice-output` ONLY: the accepted Plan's module scope of this Slice.
   * It (a) bounds the tolerated dirty scope (tolerance only — the commit set is
   * never widened by it), and (b) lets the Runtime DERIVE the committable
   * declaration face from the actual dirty set when the caller supplies no
   * `paths` (the derived face is `dirty ∩ slice_roots`).
   */
  readonly plan_scope?: BoundaryPlanScope;
  /**
   * `slice-output` ONLY: the pre-freeze durable CV PASS precheck
   * (contracts §4.4 `slice-output-cv-pass-precheck` / E2E-106).
   *
   * The public adapter supplies it from the SAME `slice-output-derivation` owner
   * that resolved this lane's durable Work (that module owns the read set + the
   * controlled-basis derivation; the boundary engine cannot import the CV basis
   * owner without a module cycle). The engine invokes it EXACTLY ONCE, after the
   * committable face is resolved and BEFORE any staging / commit, and it is
   * ABSENT for a lane with no durable Work, so historical / pure-Git fixtures
   * keep the original behavior byte for byte. The thunk is read-only: it must
   * write neither MES nor Git and refuses with its own typed no-write.
   */
  readonly cv_pass_precheck?: () => void;
}

/**
 * Structured record of ONE tolerated (level-1) out-of-scope dirty path: it lies
 * inside this Slice's accepted-Plan module scope of ANOTHER Task, so it is not
 * committed, but the result names the exact path and the module evidence that
 * tolerates it.
 */
export interface BoundaryPlanScopeCrossing {
  readonly path: string;
  /** Owning Task ids of the SAME Slice whose module scope contains `path`. */
  readonly task_ids: readonly string[];
  /** The matching module roots (their `execution_scope` evidence). */
  readonly module_roots: readonly string[];
}

export interface BoundaryCloseResult {
  readonly boundary_type: BoundaryType;
  readonly pre_commit_head: string;
  readonly commit_sha: string;
  readonly commit_message: string;
  readonly changed_files: readonly string[];
  readonly dirty_after: boolean;
  /** Dirty paths explicitly tolerated and left uncommitted. */
  readonly tolerated_paths: readonly string[];
  /**
   * `slice-output` ONLY, present exactly when the Runtime derived this Slice's
   * accepted-Plan module scope: every tolerated (level-1) dirty path with its
   * owning-Task module evidence. The tolerated set is EMPTY when nothing was
   * tolerated. Absent for every other boundary type and for a lane whose Plan
   * scope is not durably derivable (old generation Plan / no durable Work).
   */
  readonly plan_scope_crossings?: readonly BoundaryPlanScopeCrossing[];
}

export type GitBoundaryErrorCode =
  | 'BOUNDARY.REQUEST_INVALID'
  | 'BOUNDARY.GIT_UNAVAILABLE'
  | 'BOUNDARY.HEAD_MISMATCH'
  | 'BOUNDARY.BRANCH_MISMATCH'
  | 'BOUNDARY.INDEX_NOT_EMPTY'
  | 'BOUNDARY.SCOPE_VIOLATION'
  | 'BOUNDARY.NO_CHANGES'
  | 'BOUNDARY.DIFF_INVALID'
  | 'BOUNDARY.RENAME_INVALID'
  | 'BOUNDARY.COMMIT_FAILED'
  | 'BOUNDARY.POST_COMMIT_INVALID'
  | 'BOUNDARY.SLICE_POLICY_REQUIRED'
  | 'BOUNDARY.SLICE_POLICY_INVALID'
  // (S100-D-T02 / PO-S100-D-02; contracts §4.4 `slice-output-cv-pass-precheck`)
  // The `slice-output` candidate freeze requires the ONE trustworthy current
  // durable CV PASS on the SAME controlled basis the freeze would commit. This is
  // the boundary engine's OWN typed refusal (business precondition, not a
  // malformed request) and the single member this check adds to the closed set.
  | 'BOUNDARY.CV_PASS_REQUIRED'
  // (S125-B-T01 / PO-S125-B-01…08) the controlled `frontend-merge` refusal
  // family: the write lock, the accepted-scope / review bindings, the merge
  // conflict, the user confirmation original and the record replay conflict.
  // The closed member list is owned by `frontend-merge.ts#FrontendMergeErrorCode`
  // (imported as ONE union), so this engine never keeps a second copy.
  | FrontendMergeErrorCode;

export class GitBoundaryError extends Error {
  public readonly code: GitBoundaryErrorCode;

  constructor(code: GitBoundaryErrorCode, message: string) {
    super(message);
    this.name = 'GitBoundaryError';
    this.code = code;
  }
}

interface StatusEntry {
  readonly index: string;
  readonly worktree: string;
  readonly paths: readonly string[];
}

const STAGE_RE = /^S\d+$/;
/**
 * Closed canonical Slice identity language (S08-B / PO-S08-B-01): stage-scoped
 * `S<digits>-<UPPER>` / `S<digits>-<UPPER>-<UPPER>` (normal / maintenance) and their
 * bare-token equivalents `UPPER` / `UPPER-UPPER`.  Anything else — empty or
 * whitespace-only, lowercase or mixed case, embedded digits, `.`, `_`, `..`, `@{`,
 * control characters, a stage-only value, three or more tokens, or a stage prefix
 * that differs from the request stage — fails closed before any Git access.
 */
const STAGE_SCOPED_SLICE_RE = /^(S\d+)-([A-Z]+(?:-[A-Z]+)?)$/;
const SLICE_TOKEN_RE = /^[A-Z]+(?:-[A-Z]+)?$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

const SHA_RE = /^[a-f0-9]{40}$/;
/** Canonical attempt-scoped Work identity tag: exactly 64 lowercase hex (sha256). */
export const ATTEMPT_SCOPE_RE = /^[a-f0-9]{64}$/;
const GIT_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/@-]*$/;
const CANDIDATE_REF_PREFIX = 'proofloop';
/** Read-only archive root: only the controlled artifact-archive transaction may write it. */
const ARCHIVE_ROOT = 'delivery/archive';
/**
 * Legacy ADR-044 Map archive root (tech-spec contracts §6 / §6.1): the
 * generation-directory form `<root>/<cycle-key>/project-stage-map.md` is a
 * READ-ONLY historical snapshot. It is NOT part of the current generation set
 * (ADR-045), it produces no new files, and NO boundary type may write it.
 */
export const MAP_ARCHIVE_LEGACY_ROOT = 'delivery/stage-map-archive';
/**
 * Current Map archive face (ADR-045 / commit-boundary.md): the controlled
 * `map-archive` pure-rename destination is
 * `delivery/archive/project-stage-map-<NN>.md`, `<NN>` two-digit zero-padded,
 * starting at `01` and incremented by exactly one per rotation.
 */
export const MAP_ARCHIVE_PATH_RE = /^delivery\/archive\/project-stage-map-(\d{2})\.md$/;
/** Boundary types whose canonical commit message embeds ids/digests, not a free-form description. */
export const ID_MESSAGE_TYPES: ReadonlySet<BoundaryType> = new Set([
  'baseline-authority',
  'stage-plan',
  'artifact-archive',
  'map-archive',
  'slice-output',
  'stage-close',
  'frontend-merge',
]);

/** Boundary types whose exact commit set is declared by the request `paths`. */
export const EXACT_PATH_TYPES: ReadonlySet<BoundaryType> = new Set([
  'artifact-archive',
  'map-archive',
  'authority-update',
  'workflow-contract-update',
  'prototype-checkpoint',
  'direct-fix',
  'runtime-repair',
]);

/** Boundary types that must declare a canonical stage id. */
export const STAGE_REQUIRED_TYPES: ReadonlySet<BoundaryType> = new Set([
  'stage-plan',
  'artifact-archive',
  'slice-output',
  'stage-close',
]);

/**
 * ONE boundary request-root field's presence rule (S91-F-T01 / PO-S91-F-01;
 * contracts §1.1 `cli-shape-visibility-contract` — the per-kind required /
 * forbidden two columns).
 *
 * This is the DECLARATIVE mirror of the conditions the request validator in
 * this module already applies: it changes NO validation behaviour, and it holds
 * the owner constants BY REFERENCE (never a copy), so a mutated constant moves
 * the rendered column. `field` names a `BoundaryCloseRequest` field; a field
 * with no rule keeps the owner-decides (`conditional`) verdict.
 */
export interface BoundaryRequestFieldPresenceRule {
  readonly field: string;
  /** REQUIRED for the members of any of these LIVE owner constants. */
  readonly required_sets?: readonly ReadonlySet<BoundaryType>[];
  /** REQUIRED for exactly these kinds (an explicit validator condition). */
  readonly required_types?: readonly BoundaryType[];
  /** REQUIRED for every kind that is NOT a member of any of these LIVE owner constants. */
  readonly required_except_sets?: readonly ReadonlySet<BoundaryType>[];
  /** FORBIDDEN for the members of any of these LIVE owner constants. */
  readonly forbidden_sets?: readonly ReadonlySet<BoundaryType>[];
  /** FORBIDDEN for exactly these kinds (an explicit validator condition). */
  readonly forbidden_types?: readonly BoundaryType[];
  /** FORBIDDEN for every kind that is NOT one of these kinds. */
  readonly forbidden_except_types?: readonly BoundaryType[];
  /** REQUIRED regardless of the boundary kind. */
  readonly required_always?: boolean;
  /** FORBIDDEN regardless of the boundary kind. */
  readonly forbidden_always?: boolean;
}

/**
 * The boundary request-root presence columns (必填 / 禁填), derived from the
 * SAME owner constants the validator reads plus that validator's own per-type
 * conditions:
 *   - `STAGE_REQUIRED_TYPES` / `EXACT_PATH_TYPES` / `ID_MESSAGE_TYPES` members;
 *   - the closed `map-archive` request face (expected_head + expected_branch
 *     required; stage / slice / description / tolerated_paths forbidden);
 *   - the `slice-output` face (slice + expected_head + attempt_scope required;
 *     tolerated_paths forbidden);
 *   - `prototype-checkpoint` (expected_branch required);
 *   - `attempt_scope` / `other_slice_declared_files` stay slice-output ONLY;
 *   - `archive_cycle_key` is not part of ANY request face.
 * Requiredness of the fields OUTSIDE these two columns, and any per-request
 * refinement, stays the owner validator's judgment — the query says so.
 */
export const BOUNDARY_REQUEST_FIELD_PRESENCE_RULES: readonly BoundaryRequestFieldPresenceRule[] = [
  { field: 'boundary_type', required_always: true },
  { field: 'stage', required_sets: [STAGE_REQUIRED_TYPES], forbidden_types: ['map-archive', 'frontend-merge'] },
  { field: 'slice', required_types: ['slice-output'], forbidden_types: ['map-archive', 'frontend-merge'] },
  { field: 'expected_head', required_types: ['slice-output', 'map-archive', 'frontend-merge'] },
  { field: 'expected_branch', required_types: ['prototype-checkpoint', 'map-archive', 'frontend-merge'] },
  { field: 'attempt_scope', required_types: ['slice-output'], forbidden_except_types: ['slice-output'] },
  { field: 'other_slice_declared_files', forbidden_except_types: ['slice-output'] },
  { field: 'tolerated_paths', forbidden_types: ['slice-output', 'map-archive', 'frontend-merge'] },
  { field: 'paths', required_sets: [EXACT_PATH_TYPES], forbidden_types: ['frontend-merge'] },
  { field: 'description', required_except_sets: [ID_MESSAGE_TYPES], forbidden_sets: [ID_MESSAGE_TYPES] },
  // (S125-B-T01 / PO-S125-B-01) the `frontend-merge` binding fields: a closed
  // pair of form columns (`frontend-merge.ts#FRONTEND_MERGE_FORM_FIELDS`) decides
  // which member belongs to `batch` / `adoption`; this layer states only that
  // they never travel any other boundary kind.
  { field: 'frontend_form', required_types: ['frontend-merge'], forbidden_except_types: ['frontend-merge'] },
  { field: 'delivery_cycle_id', required_types: ['frontend-merge'], forbidden_except_types: ['frontend-merge'] },
  { field: 'handoff_commit', required_types: ['frontend-merge'], forbidden_except_types: ['frontend-merge'] },
  { field: 'handoff_blob_sha256', required_types: ['frontend-merge'], forbidden_except_types: ['frontend-merge'] },
  { field: 'batch_id', forbidden_except_types: ['frontend-merge'] },
  // (S129-A-T01 / PO-S129-A-03) `batch_head` is the FIXED batch commit SHA:
  // the `batch` form requires it and `adoption` forbids it (that pair stays
  // with the ONE form declaration), and no other boundary kind carries it.
  { field: 'batch_head', forbidden_except_types: ['frontend-merge'] },
  { field: 'review_ref', forbidden_except_types: ['frontend-merge'] },
  { field: 'finish_commit', forbidden_except_types: ['frontend-merge'] },
  { field: 'confirmation_entry_id', forbidden_except_types: ['frontend-merge'] },
  { field: 'archive_cycle_key', forbidden_always: true },
];

function fail(code: GitBoundaryErrorCode, message: string): never {
  throw new GitBoundaryError(code, message);
}


function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function runGit(root: string, args: readonly string[], code: GitBoundaryErrorCode): string {
  try {
    return execFileSync('git', [...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    fail(code, `git ${args.join(' ')} failed: ${errorText(error)}`);
  }
}

/** Read a commit ref without turning a missing candidate into a subprocess error. */
function optionalCommitRef(root: string, ref: string): string | undefined {
  try {
    const output = execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    return SHA_RE.test(output) ? output : undefined;
  } catch {
    return undefined;
  }
}


function isProtectedPath(relative: string): boolean {
  return relative === '.git' || relative.startsWith('.git/') ||
    relative === '.proofloop' || relative.startsWith('.proofloop/');
}

function relativePath(root: string, value: string, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || path.isAbsolute(value)) {
    fail('BOUNDARY.REQUEST_INVALID', `${label} must be a non-empty root-relative path`);
  }
  const canonical = canonicalPathWithinRoot(root, value);
  if (canonical === null) fail('BOUNDARY.SCOPE_VIOLATION', `${label} escapes the project root: ${value}`);
  const relative = path.relative(root, canonical).split(path.sep).join('/');
  if (relative.length === 0 || relative === '..' || relative.startsWith('../')) {
    fail('BOUNDARY.SCOPE_VIOLATION', `${label} escapes the project root: ${value}`);
  }
  if (isProtectedPath(relative)) {
    fail('BOUNDARY.SCOPE_VIOLATION', `${label} targets a protected path: ${relative}`);
  }
  return relative;
}

function validateStage(value: string | undefined, required: boolean): string | undefined {
  if (value === undefined) {
    if (required) fail('BOUNDARY.REQUEST_INVALID', 'boundary requires a canonical stage (S<digits>)');
    return undefined;
  }
  if (!STAGE_RE.test(value)) fail('BOUNDARY.REQUEST_INVALID', `stage must match /^S\\d+$/, received "${value}"`);
  return value;
}

/**
 * Pre-Git Slice identity validation for direct `closeGitBoundary` callers.
 * The accepted language, the stage-equality rule and the derived candidate ref
 * all come from the single canonical identity source below, so a `slice-output`
 * request can never reach Git with an identity that no canonical ref could have
 * been derived from.
 */
function validateSlice(stageId: string | undefined, value: string | undefined): void {
  if (value === undefined) return;
  if (stageId === undefined) {
    fail('BOUNDARY.REQUEST_INVALID', `slice requires a canonical stage (S<digits>), received "${value}"`);
  }
  canonicalSliceToken(stageId, value);
}

/**
 * Resolve a Slice identity request input against the closed canonical language
 * and return its token (stage prefix stripped).
 *
 * Accepted (exactly the closed set of the S08-B obligation):
 *  - stage-scoped `S<digits>-<UPPER>` / `S<digits>-<UPPER>-<UPPER>`, whose
 *    stage prefix MUST equal `stageId`;
 *  - bare `UPPER` / `UPPER-UPPER`, which bind to `stageId`.
 *
 * Everything else fails closed with `BOUNDARY.REQUEST_INVALID`.  This is the
 * single canonical identity source: it serves both the derived candidate ref
 * and the pre-Git `slice-output` request validation.
 */
function canonicalSliceToken(stageId: string, sliceToken: string): string {
  if (typeof sliceToken !== 'string' || sliceToken.length === 0) {
    fail('BOUNDARY.REQUEST_INVALID', `slice must be a canonical Slice identity, received ${JSON.stringify(sliceToken)}`);
  }
  const scoped = STAGE_SCOPED_SLICE_RE.exec(sliceToken);
  if (scoped !== null) {
    if (scoped[1] !== stageId) {
      fail(
        'BOUNDARY.REQUEST_INVALID',
        `slice stage prefix "${scoped[1]}" must equal the request stage "${stageId}", received "${sliceToken}"`
      );
    }
    return scoped[2];
  }
  if (!SLICE_TOKEN_RE.test(sliceToken)) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `slice must be a canonical Slice identity (S<digits>-<UPPER>[-<UPPER>] or <UPPER>[-<UPPER>]), received "${sliceToken}"`
    );
  }
  return sliceToken;
}

/**
 * Canonical candidate ref for the Worktree → Integration edge.  A Slice id may
 * be supplied as either its full `S03-A` form or its token `A`; the Stage prefix
 * is emitted exactly once (`proofloop-s03-a`).
 */
export function canonicalCandidateRef(stageId: string, sliceToken: string, attemptScope?: string): string {
  if (!STAGE_RE.test(stageId)) {
    fail('BOUNDARY.REQUEST_INVALID', `stage_id must match /^S\\d+$/, received "${stageId}"`);
  }
  const token = canonicalSliceToken(stageId, sliceToken);
  if (attemptScope !== undefined) {
    if (!ATTEMPT_SCOPE_RE.test(attemptScope)) {
      fail(
        'BOUNDARY.REQUEST_INVALID',
        `attempt_scope must be a canonical 64-hex lowercase Work identity tag, received ${JSON.stringify(attemptScope)}`
      );
    }
    return `${CANDIDATE_REF_PREFIX}-${stageId.toLowerCase()}-${token.toLowerCase()}-${attemptScope}`;
  }
  return `${CANDIDATE_REF_PREFIX}-${stageId.toLowerCase()}-${token.toLowerCase()}`;
}



function validateExpectedHead(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!/^[a-f0-9]{40}$/.test(value)) fail('BOUNDARY.REQUEST_INVALID', 'expected_head must be a full lowercase Git SHA');
  return value;
}

function validateDescriptionFormat(value: string, type: BoundaryType): string {
  if (value.length === 0 || value.length > 200 || CONTROL_CHARS_RE.test(value)) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `${type} description must be 1..200 characters with no control characters or newline`,
    );
  }
  return value;
}

function parseStatus(output: string): StatusEntry[] {
  if (output.length === 0) return [];
  const tokens = output.split('\u0000');
  const entries: StatusEntry[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.length === 0) continue;
    if (token.length < 4 || token[2] !== ' ') {
      fail('BOUNDARY.GIT_UNAVAILABLE', `unexpected porcelain status record: ${JSON.stringify(token)}`);
    }
    const status = token.slice(0, 2);
    const firstPath = token.slice(3);
    const paths: string[] = [firstPath];
    if (status.includes('R') || status.includes('C')) {
      const secondPath = tokens[index + 1];
      if (secondPath === undefined || secondPath.length === 0) {
        fail('BOUNDARY.GIT_UNAVAILABLE', `rename/copy status record has no destination: ${JSON.stringify(token)}`);
      }
      paths.push(secondPath);
      index += 1;
    }
    entries.push({ index: status[0], worktree: status[1], paths });
  }
  return entries;
}

function statusPaths(entries: readonly StatusEntry[]): string[] {
  return [...new Set(entries.flatMap((entry) => entry.paths))].sort();
}

function hasStagedIndex(entries: readonly StatusEntry[]): boolean {
  return entries.some((entry) => entry.index !== ' ' && entry.index !== '?');
}

export function pathWithin(relative: string, base: string): boolean {
  return relative === base || relative.startsWith(`${base.replace(/\/$/, '')}/`);
}

/** Root-bound / non-protected / duplicate-free normalisation of ONE path list. */
function normalizeSliceOutputPaths(root: string, values: readonly string[], label: string): string[] {
  const normalized = values.map((value, index) => relativePath(root, value, `${label}[${index}]`));
  if (new Set(normalized).size !== normalized.length) {
    fail('BOUNDARY.SLICE_POLICY_INVALID', `slice-output ${label} must be duplicate-free`);
  }
  return normalized;
}

/**
 * THE single authoritative Slice-policy check over the FINAL committable face
 * and the tolerated other-Slice list.
 *
 * Every committable path and every tolerated other-Slice path is canonical,
 * root-bound and never protected; each list is duplicate-free; and the two
 * lists are mutually NON-OVERLAPPING — a prefix overlap would silently widen
 * the tolerated scope into the committable scope, so it fails closed with
 * `BOUNDARY.SLICE_POLICY_INVALID` before any Git write.
 *
 * It is called exactly ONCE per boundary, after the face is resolved (declared
 * `paths`, or the Runtime-derived `dirty ∩ accepted-Plan Slice scope`) and
 * before any staging, so BOTH input paths pass through the same rules and no
 * route can bypass them.
 */
function assertSliceOutputFacePolicy(
  root: string,
  face: readonly string[],
  toleratedRaw: readonly string[],
): void {
  const committable = normalizeSliceOutputPaths(root, face, 'committable');
  const tolerated = normalizeSliceOutputPaths(root, toleratedRaw, 'other_slice_declared_files');
  for (const value of committable) {
    for (const base of tolerated) {
      if (pathWithin(value, base) || pathWithin(base, value)) {
        fail(
          'BOUNDARY.SLICE_POLICY_INVALID',
          `slice-output committable path and other-Slice tolerated path must not overlap: ${value} vs ${base}`
        );
      }
    }
  }
}

/**
 * Pre-Git Slice-policy input gate (sequential, no `return` branching): `paths`
 * is required (`BOUNDARY.SLICE_POLICY_REQUIRED`) unless a durably identifiable
 * lane lets the Runtime derive the committable face from the actual dirty set,
 * and ONLY the input shapes of the caller-supplied lists are normalised here
 * (root-bound / non-protected / duplicate-free) so a malformed policy fails
 * before any Git access. The overlapping rule needs the resolved face and runs
 * in the single authoritative check above, before staging.
 */
function assertSliceOutputPolicy(
  request: BoundaryCloseRequest,
  root: string,
  options?: BoundaryCloseOptions,
): void {
  const tolerated = request.other_slice_declared_files ?? [];
  const declaredPaths =
    request.paths === undefined || request.paths.length === 0 ? undefined : request.paths;
  if (declaredPaths === undefined && options?.plan_scope === undefined) {
    fail('BOUNDARY.SLICE_POLICY_REQUIRED', 'slice-output requires a declared Work Packet allowed scope (paths)');
  }
  // Sequential, never `return`-branched. A DECLARED face is fully knowable
  // before any Git access, so it is validated here in full (shape + overlap) —
  // a malformed declared policy still fails closed without any Git inspection.
  // With an omitted `paths` only the tolerated list's shape can be checked
  // here; the resolved derived face is then validated by the SAME authoritative
  // call before staging.
  if (declaredPaths !== undefined) {
    assertSliceOutputFacePolicy(root, declaredPaths, tolerated);
  }
  if (declaredPaths === undefined) {
    normalizeSliceOutputPaths(root, tolerated, 'other_slice_declared_files');
  }
}

function requirePaths(request: BoundaryCloseRequest, root: string): string[] {
  if (request.paths === undefined || request.paths.length === 0) {
    fail('BOUNDARY.REQUEST_INVALID', `${request.boundary_type} requires a non-empty paths array`);
  }
  const values = request.paths.map((value, index) => relativePath(root, value, `paths[${index}]`));
  if (new Set(values).size !== values.length) fail('BOUNDARY.REQUEST_INVALID', 'paths contains duplicate entries');
  return values.sort();
}

/**
 * Normalize the explicit dirty paths that this boundary must leave alone.
 * Unlike slice-output's other-Slice list, these are exact files rather than
 * prefixes, so a caller cannot hide an entire subtree from the strict gate.
 */
function requireToleratedPaths(request: BoundaryCloseRequest, root: string): string[] {
  if (request.tolerated_paths === undefined) return [];
  if (request.boundary_type === 'slice-output') {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      'tolerated_paths is not valid for slice-output; use other_slice_declared_files',
    );
  }
  const values = request.tolerated_paths.map((value, index) =>
    relativePath(root, value, `tolerated_paths[${index}]`),
  );
  if (new Set(values).size !== values.length) {
    fail('BOUNDARY.REQUEST_INVALID', 'tolerated_paths contains duplicate entries');
  }
  if (EXACT_PATH_TYPES.has(request.boundary_type)) {
    const committed = requirePaths(request, root);
    if (values.some((value) => committed.includes(value))) {
      fail('BOUNDARY.REQUEST_INVALID', 'tolerated_paths overlaps a committable path');
    }
  }
  return values.sort();
}

/**
 * Approved authority roots (commit-boundary.md authority-update scope).
 *
 * The approved set has two faces: the canonical Authority Pack
 * (`CANONICAL_AUTHORITY_ROOTS`) and the governance record face
 * (`GOVERNANCE_RECORD_ROOTS`). `authority-context.md` is the governance record
 * face — the PRD Context ledger that `workflow.md` pairs with `PRD.md` — and
 * `progress.md` is the human-readable progress projection; both travel in the
 * Authority Pack but are records (`tech-spec/contracts.md` §6.0), not authority.
 *
 * The four members below are the ONLY literal definition of the approved set:
 * the authority-update face and the baseline-authority prefix face consume
 * `APPROVED_ROOTS`, and runtime-repair extends it instead of repeating it.
 */
const CANONICAL_AUTHORITY_ROOTS: readonly string[] = ['PRD.md', 'tech-spec'];
const GOVERNANCE_RECORD_ROOTS: readonly string[] = ['authority-context.md', 'progress.md'];
/** The one approved-root set shared by the authority-update and baseline-authority faces. */
const APPROVED_ROOTS: readonly string[] = [...CANONICAL_AUTHORITY_ROOTS, ...GOVERNANCE_RECORD_ROOTS];

/** Canonical Project Stage Map path (commit-boundary.md stage-plan scope). */
export const CANONICAL_STAGE_MAP_PATH = 'delivery/project-stage-map.md';

/** runtime-repair forbidden roots: Stage artifacts, the approved roots above and agent configuration. */
const RUNTIME_REPAIR_DENIED_ROOTS: readonly string[] = [
  'delivery',
  ...APPROVED_ROOTS,
  '.agents',
  '.opencode',
  '.pi',
];

/**
 * Type guard over the single-writer planning surfaces (commit-boundary.md
 * "Canonical Stage Map path and archive root are type-guarded"):
 *
 *  - the canonical Map path is requested ONLY by `stage-plan` (the Planner
 *    content face) and `map-archive` (as the pure-rename source); every other
 *    type is refused, which mechanically closes the second-writer face;
 *  - the legacy `delivery/stage-map-archive/**` root is READ-ONLY for every
 *    type (a historical snapshot outside the current generation set);
 *  - the current archive face `delivery/archive/project-stage-map-<NN>.md` is
 *    READ-ONLY for every type except the `map-archive` rename destination.
 *
 * The judgement is mechanical (`BOUNDARY.SCOPE_VIOLATION`, no Git access) and
 * runs for EVERY boundary type before any staging or commit.
 */
function assertMapSurfaceTypeGuard(type: BoundaryType, paths: readonly string[]): void {
  for (const value of paths) {
    if (value === CANONICAL_STAGE_MAP_PATH && type !== 'stage-plan' && type !== 'map-archive') {
      fail(
        'BOUNDARY.SCOPE_VIOLATION',
        `${type} boundary cannot write the canonical Project Stage Map ${CANONICAL_STAGE_MAP_PATH}: only stage-plan (content face) and map-archive (rename source) may`,
      );
    }
    if (pathWithin(value, MAP_ARCHIVE_LEGACY_ROOT)) {
      fail(
        'BOUNDARY.SCOPE_VIOLATION',
        `${type} boundary cannot write the read-only legacy Map archive root ${MAP_ARCHIVE_LEGACY_ROOT}: ${value}`,
      );
    }
    if (MAP_ARCHIVE_PATH_RE.test(value) && type !== 'map-archive') {
      fail(
        'BOUNDARY.SCOPE_VIOLATION',
        `${type} boundary cannot write the read-only Map archive face ${ARCHIVE_ROOT}/project-stage-map-<NN>.md: ${value}`,
      );
    }
  }
}

/**
 * Closed `map-archive` request face (commit-boundary.md): EXACTLY two `paths`,
 * in this order — the canonical Map rename source, then
 * `delivery/archive/project-stage-map-<NN>.md`. `<NN>` is two-digit
 * zero-padded, starts at `01` and increments by one per rotation; it travels
 * only inside the destination path and the commit message (no request field,
 * no pointer).
 */
function mapArchiveDestination(request: BoundaryCloseRequest): { readonly path: string; readonly number: number } {
  const paths = request.paths;
  if (paths === undefined || paths.length !== 2) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      'map-archive requires exactly two paths: the canonical Map source followed by the archive destination',
    );
  }
  if (paths[0] !== CANONICAL_STAGE_MAP_PATH) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `map-archive path[0] must be the canonical Map source ${CANONICAL_STAGE_MAP_PATH}, received ${JSON.stringify(paths[0])}`,
    );
  }
  const destination = paths[1];
  if (typeof destination !== 'string') {
    fail('BOUNDARY.REQUEST_INVALID', 'map-archive path[1] must be the archive destination path');
  }
  const match = MAP_ARCHIVE_PATH_RE.exec(destination);
  if (match === null) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `map-archive path[1] must be ${ARCHIVE_ROOT}/project-stage-map-<NN>.md (<NN> two-digit zero-padded), received ${JSON.stringify(destination)}`,
    );
  }
  const number = Number(match[1]);
  if (!Number.isInteger(number) || number < 1) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `map-archive <NN> must be a two-digit zero-padded rotation number starting at 01, received ${JSON.stringify(match[1])}`,
    );
  }
  return { path: destination, number };
}

/**
 * Per-type containment policy over the declared exact paths (blueprint §6 +
 * commit-boundary.md scope column). direct-fix and prototype-checkpoint stay
 * caller-bounded ("bounded scope per task"); the global protected-path guard
 * (.git/** and .proofloop/** trees) always applies on top for every type.
 */
function assertExactTypeScope(request: BoundaryCloseRequest, declared: readonly string[]): void {
  assertMapSurfaceTypeGuard(request.boundary_type, declared);
  switch (request.boundary_type) {
    case 'authority-update':
      for (const value of declared) {
        if (!APPROVED_ROOTS.some((base) => pathWithin(value, base))) {
          fail(
            'BOUNDARY.SCOPE_VIOLATION',
            `authority-update paths are limited to approved authority roots (${APPROVED_ROOTS.join(', ')}): ${value}`,
          );
        }
      }
      return;
    case 'workflow-contract-update': {
      // The exact-path policy covers active Skills, Contracts, the configured
      // agent map, and active host surfaces. It must NOT expand to arbitrary
      // files under .agents or .pi.
      const bases: readonly string[] = [
        '.agents/skills',
        '.agents/contracts',
        '.agents/agent_config.json',
        '.opencode/agents',
        '.pi/extensions',
      ];
      for (const value of declared) {
        if (!bases.some((base) => pathWithin(value, base))) {
          fail(
            'BOUNDARY.SCOPE_VIOLATION',
            `workflow-contract-update paths are limited to active Skill/Contract/agent-config/host paths (${bases.join(', ')}): ${value}`,
          );
        }
      }
      return;
    }
    case 'runtime-repair':
      for (const value of declared) {
        if (RUNTIME_REPAIR_DENIED_ROOTS.some((base) => pathWithin(value, base))) {
          fail(
            'BOUNDARY.SCOPE_VIOLATION',
            `runtime-repair forbids Stage/Receipt/Authority/agent-configuration paths: ${value}`,
          );
        }
      }
      return;
    case 'map-archive':
      // The request face is closed by mapArchiveDestination(): exactly the two
      // canonical paths (rename source then the numbered archive destination).
      // Nothing else may travel in `paths` for this type.
      mapArchiveDestination(request);
      return;
    default:
      return;
  }
}

/** Fixed/prefix scope for the boundary types whose area is defined by the contract, not by `paths`. */
function prefixScope(request: BoundaryCloseRequest): readonly string[] {
  const type = request.boundary_type;
  const stage = validateStage(request.stage, STAGE_REQUIRED_TYPES.has(type));
  switch (type) {
    case 'baseline-authority':
      return APPROVED_ROOTS;
    case 'stage-plan':
      return [`delivery/stages/${stage as string}`, CANONICAL_STAGE_MAP_PATH];
    case 'stage-close':
      return [`delivery/stages/${stage as string}`, 'progress.md'];
    default:
      return [];
  }
}

/**
 * Resolve the exact path set this boundary will commit:
 *  - exact-path types: the declared `paths`, each of which must actually be
 *    dirty (a declared-but-clean path is a request/state mismatch);
 *  - prefix types: every currently dirty path inside the fixed contract scope,
 *    after the caller's exact `tolerated_paths` have been excluded.
 *
 * The caller MUST run assertStrictBoundaryScope() BEFORE this function: the
 * strict dirty gate has already rejected any dirty/untracked path outside the
 * allowed or explicitly tolerated scope.
 */
function requestedPaths(
  request: BoundaryCloseRequest,
  root: string,
  actual: readonly string[],
  options?: BoundaryCloseOptions,
): string[] {
  if (EXACT_PATH_TYPES.has(request.boundary_type)) {
    const declared = requirePaths(request, root);
    assertExactTypeScope(request, declared);
    // Pre-staged-rename types: the declared paths ARE the (staged) rename
    // endpoints, so the ordinary "declared path is dirty" check does not apply.
    if (request.boundary_type === 'artifact-archive' || request.boundary_type === 'map-archive') return declared;
    const dirty = new Set(actual);
    const missing = declared.filter((value) => !dirty.has(value));
    if (missing.length > 0) {
      fail(
        'BOUNDARY.NO_CHANGES',
        `declared boundary paths have no pending Git changes: ${missing.join(', ')}`,
      );
    }
    return declared;
  }
  const allowed = request.boundary_type === 'slice-output'
    ? sliceOutputCommittableAllowed(request, actual, options)
    : prefixScope(request);
  const selected = actual.filter((value) => allowed.some((base) => pathWithin(value, base)));
  if (selected.length === 0) {
    fail(
      'BOUNDARY.NO_CHANGES',
      `no pending Git changes inside the ${request.boundary_type} scope (${allowed.join(', ')})`,
    );
  }
  return selected;
}

/**
 * `slice-output`'s committable declaration face. A declared Work Packet scope
 * (`paths`) is used verbatim (explicit narrowing stays legal). Without one, the
 * Runtime derives the face from the ACTUAL dirty set intersecting the accepted
 * Plan's module scope of this Slice — never from a caller-supplied business
 * list, and never wider than the Plan proves.
 */
function sliceOutputCommittableAllowed(
  request: BoundaryCloseRequest,
  actual: readonly string[],
  options?: BoundaryCloseOptions,
): readonly string[] {
  if (request.paths !== undefined && request.paths.length > 0) return request.paths;
  const planScope = options?.plan_scope;
  if (planScope === undefined) {
    fail('BOUNDARY.SLICE_POLICY_REQUIRED', 'slice-output requires a declared Work Packet allowed scope (paths)');
  }
  const derived = actual.filter((value) => planScope.slice_roots.some((base) => pathWithin(value, base)));
  if (derived.length === 0) {
    fail(
      'BOUNDARY.NO_CHANGES',
      `no pending Git changes inside the accepted Plan module scope of this Slice (${planScope.slice_roots.join(', ')})`,
    );
  }
  return derived;
}

/**
 * Slice-output is the only boundary that may legitimately run inside a
 * DETACHED Slice worktree: `createGitWorktree` creates detached worktrees
 * (`git worktree add --detach`), so the canonical Slice transaction pins the
 * detached identity with the `expected_branch: "HEAD"` sentinel.  The
 * sentinel is VERIFIED, never assumed — the boundary accepts it only when
 * HEAD is genuinely detached; every other boundary type/name keeps the
 * strict symbolic-ref comparison unchanged.
 */
function assertBranch(root: string, expected: string | undefined, boundaryType: BoundaryType): void {
  if (expected === undefined) return;
  if (boundaryType === 'slice-output' && expected === 'HEAD') {
    // On a detached HEAD, `git symbolic-ref --quiet --short HEAD` exits
    // non-zero (HEAD is not a symbolic ref).  readGitHead has already
    // resolved HEAD successfully before this check, so a non-zero exit at
    // this point can only mean genuinely detached — an unborn/broken
    // repository never reaches this branch identity check.  A SUCCESSFUL
    // symbolic-ref proves an attached branch: the caller claimed detached
    // but HEAD sits on a real branch, so fail closed before any Git write.
    let attached: string | undefined;
    try {
      attached = execFileSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch {
      // Non-zero exit: HEAD is not a symbolic ref — genuinely detached.
      // The detached commit identity is already pinned by the expected_head
      // check that runs before this function.
      return;
    }
    fail('BOUNDARY.BRANCH_MISMATCH', `expected detached HEAD, current branch is "${attached ?? '<unknown>'}"`);
  }
  const current = runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], 'BOUNDARY.GIT_UNAVAILABLE').trim();
  if (current !== expected) fail('BOUNDARY.BRANCH_MISMATCH', `expected branch "${expected}", current branch is "${current}"`);
}

function parseGitObjectLine(line: string, label: string): { readonly mode: string; readonly blob: string } {
  const tab = line.indexOf('\t');
  const meta = tab === -1 ? line : line.slice(0, tab);
  const parts = meta.split(' ');
  if (parts.length !== 3 || parts[1] !== 'blob' || !/^[a-f0-9]{40}$/.test(parts[2])) {
    fail('BOUNDARY.RENAME_INVALID', `${label} is not a tracked regular Git blob: ${JSON.stringify(line)}`);
  }
  return { mode: parts[0], blob: parts[2] };
}

function parseIndexEntryLine(line: string, label: string): { readonly mode: string; readonly blob: string; readonly stage: string } {
  const tab = line.indexOf('\t');
  const meta = tab === -1 ? line : line.slice(0, tab);
  const parts = meta.split(' ');
  if (parts.length !== 3 || !/^[a-f0-9]{40}$/.test(parts[1])) {
    fail('BOUNDARY.RENAME_INVALID', `${label} has an unexpected index record: ${JSON.stringify(line)}`);
  }
  return { mode: parts[0], blob: parts[1], stage: parts[2] };
}

function readIndexEntries(root: string, path: string): readonly string[] {
  return runGit(root, ['ls-files', '-s', '--', path], 'BOUNDARY.RENAME_INVALID')
    .trim()
    .split('\n')
    .filter((line) => line.length > 0);
}

/**
 * (S49-A-T01 / PO-S49-A-06) The closed set of a full-Stage archive: the Stage's
 * own `plan.md` and its `evidence/**` only. Kept byte-equivalent to the
 * entry-layer rule in `stage-archive.ts` (the two layers must not answer for one
 * another, so each owns its own judgement over the same closed set).
 */
function isClosedArchiveSetStageSuffix(stageRelative: string): boolean {
  return stageRelative === 'plan.md' || stageRelative.startsWith('evidence/');
}

/**
 * Validate the already-staged exact pure rename set for artifact-archive.
 * Two closed forms (commit-boundary.md), discriminated STRUCTURALLY:
 *  - LEGACY: exactly ONE staged pure Git rename whose source AND destination
 *    stay inside the same Stage directory.
 *  - FULL-STAGE ARCHIVE: a bounded multi-file rename set covering EXACTLY the
 *    complete tracked inventory of `delivery/stages/<stage>/**` at the
 *    pre-commit HEAD, each file renamed (same relative suffix) into
 *    `delivery/archive/<stage>/**`. (S49-A-T01) The destination derives from the
 *    Stage identity ALONE — `archive_cycle_key` is not part of the request face
 *    — and the migrated inventory is closed to `plan.md` ∪ `evidence/**`, so the
 *    closed set IS the refusal face at this boundary owner too.
 * Brain (or the controlled stage-archive transaction) pre-executes the
 * `git mv` batch; the adapter verifies that the staged result covers precisely
 * the declared source/destination paths, preserves each source blob/mode, and
 * stages no other path. It understands only source/destination/path/stage/Git
 * facts, never any Manifest credential or naming convention. This validator
 * never changes the worktree or index.
 */
function assertArtifactArchiveRename(
  root: string,
  request: BoundaryCloseRequest,
  before: readonly StatusEntry[],
  requested: readonly string[],
  preCommitHead: string,
): void {
  const stagedEntries = before.filter((entry) => entry.index !== ' ' && entry.index !== '?');
  for (const entry of stagedEntries) {
    if (entry.index !== 'R' || entry.worktree !== ' ' || entry.paths.length !== 2) {
      fail(
        'BOUNDARY.RENAME_INVALID',
        'artifact-archive requires staged pure Git renames only (worktree clean for every renamed path)',
      );
    }
  }
  const renamePaths = stagedEntries.flatMap((entry) => entry.paths).sort();
  if (requested.length !== renamePaths.length || requested.some((value, index) => value !== renamePaths[index])) {
    fail(
      'BOUNDARY.RENAME_INVALID',
      'artifact-archive requires the declared paths to cover exactly the staged pure Git rename set',
    );
  }
  // Porcelain -z rename records carry both paths without a stable side
  // order; identify the roles mechanically: after `git mv`, EXACTLY ONE
  // side remains in the index (the destination) while the other was removed
  // by the move (the source). This also proves the source is fully unstaged.
  const stageBase = `delivery/stages/${request.stage as string}`;
  const archiveBase = `${ARCHIVE_ROOT}/${request.stage as string}`;
  // (S49-A-T01) The two lawful forms are discriminated by the STAGED RENAME
  // SHAPE, never by a request field: a staged destination under the read-only
  // archive root is the full-Stage cross-directory archive; every other staged
  // rename is the legacy single same-Stage form. A request field could be
  // silently dropped, a staged tree cannot.
  const crossDirectory = stagedEntries.some((entry) =>
    entry.paths.some((stagedPath) => pathWithin(stagedPath, ARCHIVE_ROOT)),
  );
  if (!crossDirectory && stagedEntries.length !== 1) {
    fail(
      'BOUNDARY.RENAME_INVALID',
      `artifact-archive requires exactly one staged pure same-Stage Git rename when no destination is staged under ${ARCHIVE_ROOT}/ (found ${stagedEntries.length})`,
    );
  }
  if (crossDirectory) {
    // (S49-A-T01 / PO-S49-A-03 layer ③) The archive ROOT is the canonical
    // destination of a full-Stage archive, so a ROOT that ever existed in Git
    // history makes this a SECOND archive of the same Stage — refused here,
    // independently of the per-file destination history check below (with a fresh
    // suffix set that check passes while the ROOT is still single-use).
    if (runGit(root, ['rev-list', 'HEAD', '--', archiveBase], 'BOUNDARY.RENAME_INVALID').trim().length > 0) {
      fail(
        'BOUNDARY.RENAME_INVALID',
        `artifact-archive full-Stage archive root must never have existed in Git history: ${archiveBase}`,
      );
    }
  }
  if (crossDirectory) {
    // Full-Stage archive mode: the staged sources must cover EXACTLY the
    // complete tracked inventory of the Stage directory at the pre-commit HEAD
    // (source inventory drift — an extra or missing tracked file — fails).
    const trackedSources = runGit(root, ['ls-tree', '-r', '--name-only', '-z', preCommitHead, '--', stageBase], 'BOUNDARY.RENAME_INVALID')
      .split('\u0000')
      .filter((value) => value.length > 0)
      .sort();
    const stagedSources = stagedEntries.map((entry) => entry.paths).map((paths) => {
      // Role identification happens below; here both sides are candidates.
      return paths;
    }).flat().filter((value) => pathWithin(value, stageBase)).sort();
    if (
      trackedSources.length !== stagedSources.length ||
      trackedSources.some((value, index) => value !== stagedSources[index])
    ) {
      fail(
        'BOUNDARY.SCOPE_VIOLATION',
        `artifact-archive full-Stage rename must cover exactly the tracked Stage inventory (expected=${trackedSources.join(',')} actual=${stagedSources.join(',')})`,
      );
    }
    // (S49-A-T01 / PO-S49-A-06) The closed archive set is the boundary OWNER's
    // own refusal face: the Stage may carry `plan.md` and `evidence/**` only.
    // This judgement is independent of the entry-layer precheck in
    // stage-archive.ts — neither may answer for the other.
    const outsideClosedSet = stagedSources.filter(
      (source) => !isClosedArchiveSetStageSuffix(source.slice(stageBase.length + 1)),
    );
    if (outsideClosedSet.length > 0) {
      fail(
        'BOUNDARY.SCOPE_VIOLATION',
        `artifact-archive full-Stage archive is closed to plan.md ∪ evidence/** at ${stageBase}/; out-of-set staged Stage entries: ${outsideClosedSet.join(',')}`,
      );
    }
  }
  for (const entry of stagedEntries) {
    const pathA = entry.paths[0];
    const pathB = entry.paths[1];
    const indexEntriesA = readIndexEntries(root, pathA);
    const indexEntriesB = readIndexEntries(root, pathB);
    let source: string;
    let destination: string;
    let destinationEntries: readonly string[];
    if (indexEntriesA.length > 0 && indexEntriesB.length === 0) {
      destination = pathA;
      destinationEntries = indexEntriesA;
      source = pathB;
    } else if (indexEntriesB.length > 0 && indexEntriesA.length === 0) {
      destination = pathB;
      destinationEntries = indexEntriesB;
      source = pathA;
    } else {
      fail(
        'BOUNDARY.RENAME_INVALID',
        `artifact-archive requires exactly one staged rename side (one path in the index, the other fully removed): ${pathA}, ${pathB}`,
      );
    }
    if (!crossDirectory) {
      // Legacy same-Stage containment (commit-boundary.md: source and
      // destination are explicit paths inside the same Stage directory).
      if (!pathWithin(source, stageBase) || !pathWithin(destination, stageBase)) {
        fail(
          'BOUNDARY.SCOPE_VIOLATION',
          `artifact-archive source and destination must stay inside ${stageBase}/`,
        );
      }
    } else {
      // Full-Stage cross-directory containment: sources inside the Stage
      // directory, destinations inside the trusted cycle-key archive root,
      // same relative suffix (a cross-Stage or out-of-archive destination
      // fails closed).
      if (!pathWithin(source, stageBase)) {
        fail(
          'BOUNDARY.SCOPE_VIOLATION',
          `artifact-archive archive-mode source must stay inside ${stageBase}/: ${source}`,
        );
      }
      if (!pathWithin(destination, archiveBase)) {
        fail(
          'BOUNDARY.SCOPE_VIOLATION',
          `artifact-archive archive-mode destination must stay inside ${archiveBase}/: ${destination}`,
        );
      }
      const suffix = source.slice(stageBase.length + 1);
      if (destination !== `${archiveBase}/${suffix}`) {
        fail(
          'BOUNDARY.RENAME_INVALID',
          `artifact-archive must preserve the source relative path under the archive root (expected ${archiveBase}/${suffix}, actual ${destination})`,
        );
      }
    }
    // Blob identity: HEAD:<source> vs the staged destination index entry.
    const headLines = runGit(root, ['ls-tree', preCommitHead, '--', source], 'BOUNDARY.RENAME_INVALID')
      .trim()
      .split('\n')
      .filter((line) => line.length > 0);
    if (headLines.length !== 1) {
      fail('BOUNDARY.RENAME_INVALID', `artifact-archive source is not tracked at the pre-commit HEAD: ${source}`);
    }
    const headObject = parseGitObjectLine(headLines[0], `HEAD:${source}`);
    // Destination novelty (commit-boundary.md: the destination is absent):
    // nothing may be tracked at that path in the pre-commit HEAD.
    const destinationHeadLines = runGit(root, ['ls-tree', preCommitHead, '--', destination], 'BOUNDARY.RENAME_INVALID')
      .trim()
      .split('\n')
      .filter((line) => line.length > 0);
    if (destinationHeadLines.length !== 0) {
      fail(
        'BOUNDARY.RENAME_INVALID',
        `artifact-archive destination must be absent at the pre-commit HEAD: ${destination}`,
      );
    }
    // Full-Stage archive mode additionally refuses a destination that EVER
    // existed in Git history (even though now deleted) — archive destinations
    // are single-use.
    if (crossDirectory && runGit(root, ['rev-list', 'HEAD', '--', destination], 'BOUNDARY.RENAME_INVALID').trim().length > 0) {
      fail(
        'BOUNDARY.RENAME_INVALID',
        `artifact-archive destination must never have existed in Git history: ${destination}`,
      );
    }
    if (destinationEntries.length !== 1) {
      fail('BOUNDARY.RENAME_INVALID', `artifact-archive destination is not staged uniquely: ${destination}`);
    }
    const destinationEntry = parseIndexEntryLine(destinationEntries[0], `index:${destination}`);
    if (destinationEntry.stage !== '0') {
      fail(
        'BOUNDARY.RENAME_INVALID',
        `artifact-archive destination has unresolved merge-conflict stages: ${destination}`,
      );
    }
    if (destinationEntry.blob !== headObject.blob || destinationEntry.mode !== headObject.mode) {
      fail(
        'BOUNDARY.RENAME_INVALID',
        `artifact-archive must be a pure rename: the staged destination blob/mode differs from the HEAD source (${destinationEntry.blob} ${destinationEntry.mode} != ${headObject.blob} ${headObject.mode})`,
      );
    }
  }
}

/**
 * Validate the already-staged exact pure rename set for `map-archive`
 * (commit-boundary.md / E2E-75 ①+②).
 *
 * Brain pre-executes the exact `git mv`
 * `delivery/project-stage-map.md` → `delivery/archive/project-stage-map-<NN>.md`;
 * this validator NEVER runs `git mv`, never writes Map bytes and never changes
 * the worktree or index. It understands only mechanical Git facts:
 *  - exactly ONE staged pure rename (index `R`, clean worktree on both
 *    endpoints) and no other index entry, covering precisely the declared paths;
 *  - the source is the canonical Map path, tracked at the pre-commit HEAD;
 *  - the destination is absent at the pre-commit HEAD and NEVER existed in Git
 *    history (single-use archive);
 *  - the destination `<NN>` is the NEXT two-digit rotation number (starting at
 *    01, incrementing by one; no decrement, gap or collision);
 *  - the staged destination blob/mode equals the HEAD source blob/mode
 *    byte-for-byte (a copy+delete or rename+edit is not a rename).
 */
function assertMapArchiveRename(
  root: string,
  request: BoundaryCloseRequest,
  before: readonly StatusEntry[],
  requested: readonly string[],
  preCommitHead: string,
): void {
  const archiveDestination = mapArchiveDestination(request);
  const source = CANONICAL_STAGE_MAP_PATH;
  const destination = archiveDestination.path;
  const stagedEntries = before.filter((entry) => entry.index !== ' ' && entry.index !== '?');
  for (const entry of stagedEntries) {
    if (entry.index !== 'R' || entry.worktree !== ' ' || entry.paths.length !== 2) {
      fail(
        'BOUNDARY.RENAME_INVALID',
        'map-archive requires exactly one staged pure rename with a clean worktree on both endpoints',
      );
    }
  }
  if (stagedEntries.length !== 1) {
    fail(
      'BOUNDARY.RENAME_INVALID',
      `map-archive requires exactly one staged pure Git rename (found ${stagedEntries.length})`,
    );
  }
  const renamePaths = stagedEntries[0].paths.slice().sort();
  if (requested.length !== renamePaths.length || requested.some((value, index) => value !== renamePaths[index])) {
    fail(
      'BOUNDARY.RENAME_INVALID',
      'map-archive requires the declared paths to cover exactly the staged pure Git rename set',
    );
  }
  // Role identification is mechanical: after `git mv` the SOURCE is fully
  // removed from the index and only the destination remains staged.
  const sourceIndex = readIndexEntries(root, source);
  const destinationIndex = readIndexEntries(root, destination);
  if (sourceIndex.length !== 0 || destinationIndex.length !== 1) {
    fail(
      'BOUNDARY.RENAME_INVALID',
      `map-archive requires the canonical Map source to be fully removed from the index and only the archive destination staged: ${source}, ${destination}`,
    );
  }
  // Source tracked at the pre-commit HEAD.
  const headLines = runGit(root, ['ls-tree', preCommitHead, '--', source], 'BOUNDARY.RENAME_INVALID')
    .trim()
    .split('\n')
    .filter((line) => line.length > 0);
  if (headLines.length !== 1) {
    fail('BOUNDARY.RENAME_INVALID', `map-archive source is not tracked at the pre-commit HEAD: ${source}`);
  }
  const headObject = parseGitObjectLine(headLines[0], `HEAD:${source}`);
  // Destination novelty at the pre-commit HEAD.
  const destinationHeadLines = runGit(root, ['ls-tree', preCommitHead, '--', destination], 'BOUNDARY.RENAME_INVALID')
    .trim()
    .split('\n')
    .filter((line) => line.length > 0);
  if (destinationHeadLines.length !== 0) {
    fail(
      'BOUNDARY.RENAME_INVALID',
      `map-archive destination must be absent at the pre-commit HEAD: ${destination}`,
    );
  }
  // Generation identity is single-use: a destination that EVER existed in Git
  // history (even when deleted at the read head) is refused.
  if (runGit(root, ['rev-list', 'HEAD', '--', destination], 'BOUNDARY.RENAME_INVALID').trim().length > 0) {
    fail(
      'BOUNDARY.RENAME_INVALID',
      `map-archive destination must never have existed in Git history: ${destination}`,
    );
  }
  // Rotation numbering (ADR-045): `<NN>` starts at 01 and increments by
  // exactly one per archive. A decrement, a skipped number or a collision with
  // an existing archive is a typed refusal — never guessed or fallback-admitted.
  const existingNumbers = runGit(root, ['ls-tree', '-r', '--name-only', preCommitHead, '--', ARCHIVE_ROOT], 'BOUNDARY.RENAME_INVALID')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => MAP_ARCHIVE_PATH_RE.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => Number(match[1]));
  const expectedNumber = existingNumbers.length === 0 ? 1 : Math.max(...existingNumbers) + 1;
  if (archiveDestination.number !== expectedNumber) {
    fail(
      'BOUNDARY.RENAME_INVALID',
      `map-archive <NN> must be the next two-digit rotation number ${String(expectedNumber).padStart(2, '0')} (starting at 01, incrementing by one), received ${String(archiveDestination.number).padStart(2, '0')}`,
    );
  }
  const destinationEntry = parseIndexEntryLine(destinationIndex[0], `index:${destination}`);
  if (destinationEntry.stage !== '0') {
    fail('BOUNDARY.RENAME_INVALID', `map-archive destination has unresolved merge-conflict stages: ${destination}`);
  }
  if (destinationEntry.blob !== headObject.blob || destinationEntry.mode !== headObject.mode) {
    fail(
      'BOUNDARY.RENAME_INVALID',
      `map-archive must be a pure rename: the staged destination blob/mode differs from the HEAD source (${destinationEntry.blob} ${destinationEntry.mode} != ${headObject.blob} ${headObject.mode})`,
    );
  }
}

/**
 * Canonical commit messages (commit-boundary.md workflows, blueprint §19):
 * id-bearing types use the fixed `<type>: <ids>` form and reject a free-form
 * description; the rest require a single-line description and emit
 * `<type>: <description>`. No silent dropping of caller input.
 */
function commitMessage(request: BoundaryCloseRequest): string {
  const type = request.boundary_type;
  if (ID_MESSAGE_TYPES.has(type)) {
    if (request.description !== undefined) {
      fail(
        'BOUNDARY.REQUEST_INVALID',
        `description is not part of the canonical ${type} commit message`,
      );
    }
    switch (type) {
      case 'baseline-authority':
        return 'baseline-authority: initial authority documents';
      case 'stage-plan':
      case 'stage-close':
        return `${type}: ${request.stage as string}`;
      case 'artifact-archive':
        return `artifact-archive: ${request.stage as string}`;
      case 'map-archive':
        // The <NN> rotation number travels only inside the destination path and
        // this stable message; the archived bytes stay byte-identical.
        return `map-archive: ${String(mapArchiveDestination(request).number).padStart(2, '0')}`;
      case 'slice-output':
        return `slice-output: ${request.stage as string}-${request.slice as string}`;
    }
  }
  if (request.description === undefined) {
    fail('BOUNDARY.REQUEST_INVALID', `${type} requires a 1..200 character single-line description`);
  }
  return `${type}: ${validateDescriptionFormat(request.description, type)}`;
}

/** Result of the internal candidate-ref establishment/recovery seam. */
export interface CandidateRefResult {
  readonly candidate_ref: string;
  readonly candidate_base_ref: string;
  readonly commit_sha: string;
  readonly created: boolean;
}

function validateCandidateRefInput(stageId: string, sliceToken: string, commitSha: string, baseRef: string, attemptScope?: string): void {
  if (!STAGE_RE.test(stageId)) {
    fail('BOUNDARY.REQUEST_INVALID', `stage_id must match /^S\\d+$/, received "${stageId}"`);
  }
  // canonicalCandidateRef performs the closed Slice-token AND attempt-scope validation.
  canonicalCandidateRef(stageId, sliceToken, attemptScope);
  if (!SHA_RE.test(commitSha)) {
    fail('BOUNDARY.POST_COMMIT_INVALID', `candidate commit_sha is not a 40-char lowercase Git SHA: ${commitSha}`);
  }
  if (typeof baseRef !== 'string' || baseRef.length === 0 || CONTROL_CHARS_RE.test(baseRef) || !GIT_REF_RE.test(baseRef) || baseRef.includes('..') || baseRef.includes('@{')) {
    fail('BOUNDARY.POST_COMMIT_INVALID', `candidate base_ref is not a safe Git ref: ${baseRef}`);
  }
}

function resolveRequiredCommit(root: string, ref: string, label: string): string {
  const resolved = optionalCommitRef(root, ref);
  if (resolved === undefined) {
    fail('BOUNDARY.POST_COMMIT_INVALID', `cannot resolve ${label} as a commit: ${ref}`);
  }
  return resolved;
}

/**
 * Establish or recover the canonical candidate ref after a slice-output commit.
 * This is intentionally ref-only: it never calls boundary close, does not pin an
 * expected HEAD, and never resets/unstages the worktree.  Existing refs are
 * idempotent only when they already point to the same commit.
 */
export function ensureCandidateRef(
  root: string,
  stage_id: string,
  slice_token: string,
  commit_sha: string,
  base_ref: string,
  attempt_scope?: string,
 ): CandidateRefResult {
  validateCandidateRefInput(stage_id, slice_token, commit_sha, base_ref, attempt_scope);
  const gitRoot = (() => {
    try {
      return resolveGitRoot(root);
    } catch (error) {
      fail('BOUNDARY.POST_COMMIT_INVALID', `canonical Git project root is unavailable: ${errorText(error)}`);
    }
  })();
  const baseSha = resolveRequiredCommit(gitRoot, base_ref, 'candidate base_ref');
  if (!isAncestorCommit(gitRoot, baseSha, commit_sha)) {
    fail('BOUNDARY.POST_COMMIT_INVALID', `candidate base_ref ${base_ref} is not an ancestor of candidate commit ${commit_sha}`);
  }
  const candidate_ref = `refs/heads/${canonicalCandidateRef(stage_id, slice_token, attempt_scope)}`;
  const existing = optionalCommitRef(gitRoot, candidate_ref);
  if (existing !== undefined) {
    if (existing !== commit_sha) {
      fail(
        'BOUNDARY.POST_COMMIT_INVALID',
        `candidate ref ${candidate_ref} already points to ${existing}, not ${commit_sha}; refusing to overwrite`,
      );
    }
    return {
      candidate_ref: candidate_ref.slice('refs/heads/'.length),
      candidate_base_ref: base_ref,
      commit_sha,
      created: false,
    };
  }
  try {
    // Supplying the zero old-value makes creation fail closed if a concurrent
    // writer establishes the ref between the read and this update.  We never
    // overwrite an existing candidate ref.
    runGit(
      gitRoot,
      ['update-ref', candidate_ref, commit_sha, '0000000000000000000000000000000000000000'],
      'BOUNDARY.POST_COMMIT_INVALID',
    );
  } catch (error) {
    if (error instanceof GitBoundaryError && error.code === 'BOUNDARY.POST_COMMIT_INVALID') {
      const now = optionalCommitRef(gitRoot, candidate_ref);
      if (now === commit_sha) {
        return {
          candidate_ref: candidate_ref.slice('refs/heads/'.length),
          candidate_base_ref: base_ref,
          commit_sha,
          created: false,
        };
      }
      throw error;
    }
    fail('BOUNDARY.POST_COMMIT_INVALID', `candidate ref write failed: ${errorText(error)}`);
  }
  const written = optionalCommitRef(gitRoot, candidate_ref);
  if (written !== commit_sha) {
    fail('BOUNDARY.POST_COMMIT_INVALID', `candidate ref ${candidate_ref} did not resolve to ${commit_sha} after write`);
  }
  return {
    candidate_ref: candidate_ref.slice('refs/heads/'.length),
    candidate_base_ref: base_ref,
    commit_sha,
    created: true,
  };
}

/** True when `ancestor` is an ancestor of `commit` (or equal). */
function isAncestorCommit(root: string, ancestor: string, commit: string): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', ancestor, commit], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return true;
  } catch {
    return false;
  }
}

/** Narrow post-stage guard: every path this boundary committed to must be
 * fully staged (no worktree drift between status snapshot and add). Dirty
 * paths OUTSIDE the boundary scope are irrelevant and never block here.
 */
function assertBoundaryPathsStaged(
  root: string,
  requested: readonly string[],
): void {
  const requestedSet = new Set(requested);
  const entries = parseStatus(runGit(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], 'BOUNDARY.GIT_UNAVAILABLE'));
  for (const entry of entries) {
    if (entry.worktree !== ' ' && entry.worktree !== '?' && entry.paths.some((value) => requestedSet.has(value))) {
      fail(
        'BOUNDARY.DIFF_INVALID',
        `boundary path changed while the boundary was being closed (unstaged drift): ${entry.paths.join(', ')}`,
      );
    }
  }
}

function stagedPaths(root: string): string[] {
  // --no-renames keeps the staged listing deterministic regardless of the
  // caller's diff.renames config: a pure staged rename lists BOTH paths,
  // matching the porcelain rename record parsed above.
  const output = runGit(root, ['diff', '--cached', '--name-only', '-z', '--no-renames', '--'], 'BOUNDARY.GIT_UNAVAILABLE');
  return output.split('\u0000').filter((entry) => entry.length > 0).sort();
}

function assertStagedSet(root: string, expected: readonly string[]): void {
  const staged = stagedPaths(root).map((value, index) => relativePath(root, value, `staged path[${index}]`));
  if (staged.length === 0) fail('BOUNDARY.NO_CHANGES', 'boundary close produced an empty Git index');
  const actual = [...new Set(staged)].sort();
  const wanted = [...new Set(expected)].sort();
  if (actual.length !== wanted.length || actual.some((value, index) => value !== wanted[index])) {
    fail(
      'BOUNDARY.SCOPE_VIOLATION',
      `staged path set does not match the validated boundary (expected=${wanted.join(',')} actual=${actual.join(',')})`,
    );
  }
}

/**
 * Shared mechanical engine (PO-S11-A-11a / F4): stage the EXACT validated
 * path set, run the narrow post-stage drift guard AND the staged-set barrier
 * (`assertBoundaryPathsStaged` + `assertStagedSet`) AFTER `git add` and
 * BEFORE the commit, then diff --cached check and commit. Both the public
 * `closeGitBoundary` and the controlled `commitEvidencePurpose` entry reuse
 * this SAME engine, so a concurrently injected index entry fails
 * BOUNDARY.SCOPE_VIOLATION pre-commit with HEAD/index unchanged — never
 * committed first and corrected after the fact.
 */
function stageExactSetAndCommit(root: string, requested: readonly string[], message: string): void {
  runGit(root, ['diff', '--check', '--', ...requested], 'BOUNDARY.DIFF_INVALID');
  runGit(root, ['add', '--', ...requested], 'BOUNDARY.COMMIT_FAILED');
  assertBoundaryPathsStaged(root, requested);
  assertStagedSet(root, requested);
  runGit(root, ['diff', '--cached', '--check', '--'], 'BOUNDARY.DIFF_INVALID');
  runGit(root, ['commit', '-m', message], 'BOUNDARY.COMMIT_FAILED');
}


function readCommittedPaths(root: string, commitSha: string): string[] {
  // Plumbing diff-tree has no rename detection by default; --no-renames makes
  // that explicit so a pure archive rename reports both paths deterministically.
  const output = runGit(root, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', '--no-renames', commitSha, '--'], 'BOUNDARY.POST_COMMIT_INVALID');
  return output.split('\u0000').filter((entry) => entry.length > 0).map((value, index) => relativePath(root, value, `committed path[${index}]`)).sort();
}

/**
 * Derive this boundary's tolerated scope without inspecting the dirty set or
 * selected commit paths. Explicit `tolerated_paths` are exact files that stay
 * dirty but are never selected, staged, or committed by this transaction.
 */
function toleratedBoundaryScope(
  request: BoundaryCloseRequest,
  root: string,
  explicitTolerated: readonly string[],
  options?: BoundaryCloseOptions,
): readonly string[] {
  if (request.boundary_type === 'slice-output') {
    // slice-output has its own typed other-Slice tolerance field, plus the
    // Runtime-derived Slice module scope (accepted Plan execution_scope of this
    // Slice): a dirty path inside the Plan's Slice scope but outside the
    // declared Work Packet `paths` is the recorded one-level crossing — it
    // stays uncommitted and is reported through `plan_scope_crossings`, never
    // committed. The derived scope is TOLERANCE ONLY: the committed set stays
    // `dirty ∩ paths`, or `dirty ∩ slice_roots` when `paths` is omitted.
    return [
      ...(request.paths ?? []),
      ...(request.other_slice_declared_files ?? []),
      ...(options?.plan_scope?.slice_roots ?? []),
    ];
  }
  if (EXACT_PATH_TYPES.has(request.boundary_type)) {
    const declared = requirePaths(request, root);
    assertExactTypeScope(request, declared);
    return [...declared, ...explicitTolerated];
  }
  return [...prefixScope(request), ...explicitTolerated];
}

function assertToleratedPathsAreDirty(
  tolerated: readonly string[],
  actual: readonly string[],
 ): void {
  const actualSet = new Set(actual);
  const missing = tolerated.filter((value) => !actualSet.has(value));
  if (missing.length > 0) {
    fail(
      'BOUNDARY.SCOPE_VIOLATION',
      `tolerated_paths are not dirty at transaction start: ${missing.join(', ')}`,
    );
  }
}

/**
 * Strict dirty gate (blueprint): runs BEFORE any Git write AND before
 * requestedPaths(). Every actual dirty/untracked path must belong to the
 * boundary prefix/exact scope or be explicitly listed as tolerated; tolerated
 * files remain in the worktree and are never staged by requestedPaths().
 */
function assertStrictBoundaryScope(
  request: BoundaryCloseRequest,
  root: string,
  actual: readonly string[],
  explicitTolerated: readonly string[],
  options?: BoundaryCloseOptions,
): void {
  const tolerated = toleratedBoundaryScope(request, root, explicitTolerated, options);
  const outside = actual.filter((value) => !tolerated.some((base) => pathWithin(value, base)));
  if (outside.length > 0) {
    fail(
      'BOUNDARY.SCOPE_VIOLATION',
      `boundary scope violation: dirty/untracked path(s) outside the ${request.boundary_type} scope: ${outside.join(', ')}`,
    );
  }
}

/** Close one deterministic Git boundary. The caller owns recovery decisions. */
/**
 * The `frontend-merge` transaction (PO-S125-B-01…08): the ONE boundary kind
 * that writes the main repository outside the ordinary linear-commit path. The
 * main-repository write serialization is the EXISTING MES transaction lock the
 * public boundary adapter acquires for every `boundary close`
 * (`mes/transaction.ts#acquireTransactionLock`); this engine consumes it and
 * never opens a second lock. Every mechanical decision stays with the single
 * owner `frontend-merge.ts`.
 */
function runFrontendMergeTransaction(
  gitRoot: string,
  request: BoundaryCloseRequest,
  pinnedHead: string,
): BoundaryCloseResult {
  let outcome;
  try {
    outcome = closeFrontendMerge({
      gitRoot,
      request: request as FrontendMergeRequestFields,
      preCommitHead: pinnedHead,
    });
  } catch (error) {
    if (error instanceof FrontendMergeError) fail(error.code, error.message);
    throw error;
  }
  return {
    boundary_type: 'frontend-merge',
    pre_commit_head: outcome.pre_commit_head,
    commit_sha: outcome.commit_sha,
    commit_message: outcome.commit_message,
    changed_files: outcome.changed_files,
    dirty_after: outcome.dirty_after,
    tolerated_paths: outcome.tolerated_paths,
  };
}

export function closeGitBoundary(
  root: string,
  request: BoundaryCloseRequest,
  options?: BoundaryCloseOptions,
): BoundaryCloseResult {
  // ---- Closed static request validation (no Git access, fail fast) ----
  // Public-export contract: direct callers bypass the CLI closed-schema
  // parser, so the boundary_type closed set is re-checked HERE, before any
  // Git access (an unknown value must never fall through scope derivation).
  if (!(BOUNDARY_TYPES as readonly string[]).includes(request.boundary_type)) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `boundary_type must be one of ${BOUNDARY_TYPES.join('|')}`,
    );
  }
  // Stage ids are mechanically required by their types regardless of scope
  // shape (exact-path types never reach prefixScope()).
  validateStage(request.stage, STAGE_REQUIRED_TYPES.has(request.boundary_type));
  const expectedHead = validateExpectedHead(request.expected_head);
  validateSlice(request.stage, request.slice);
  if (request.expected_branch !== undefined && request.expected_branch.length === 0) {
    fail('BOUNDARY.REQUEST_INVALID', 'expected_branch must be a non-empty branch name');
  }
  if (request.boundary_type === 'prototype-checkpoint' && request.expected_branch === undefined) {
    fail('BOUNDARY.REQUEST_INVALID', 'prototype-checkpoint requires expected_branch');
  }
  // (S125-B-T01 / PO-S125-B-01) the controlled frontend merge / adoption:
  // expected_head pins the main line, expected_branch pins the configured main
  // branch, and the TWO closed forms are judged by the ONE declaration before
  // any Git access (a mixed form / a missing binding / a foreign field is a
  // named no-write).
  // (PO-S125-B-01) the frontend binding fields never travel another boundary
  // kind: every one of them is a named no-write before any Git access.
  if (request.boundary_type !== 'frontend-merge') {
    const record = request as unknown as Record<string, unknown>;
    const leaked = FRONTEND_MERGE_REQUEST_FIELDS.filter((field) => record[field] !== undefined);
    if (leaked.length > 0) {
      fail(
        'BOUNDARY.REQUEST_INVALID',
        `${request.boundary_type} carries no frontend-merge field(s) ${leaked.join(', ')} — they are closed to ${BOUNDARY_TYPES.includes('frontend-merge') ? 'frontend-merge' : ''}`,
      );
    }
  }
  if (request.boundary_type === 'frontend-merge') {
    if (expectedHead === undefined) {
      fail('BOUNDARY.REQUEST_INVALID', 'frontend-merge requires expected_head (the pinned main-branch HEAD)');
    }
    if (request.expected_branch === undefined) {
      fail('BOUNDARY.REQUEST_INVALID', 'frontend-merge requires expected_branch (the configured main branch)');
    }
    try {
      validateFrontendMergeRequest(request as FrontendMergeRequestFields);
    } catch (error) {
      if (error instanceof FrontendMergeError) fail(error.code, error.message);
      throw error;
    }
  }
  if (request.boundary_type === 'slice-output') {
    // expected_head is REQUIRED for slice-output: the current HEAD must be
    // pinned so that a HEAD mismatch fails before any Git write. The Work
    // Packet declares the allowed scope via `paths` (no receipt/manifest
    // binding). attempt_scope is the REQUIRED attempt-scoped Work identity tag
    // (canonical 64-hex) that scopes the durable candidate ref.
    if (
      request.stage === undefined ||
      request.slice === undefined ||
      expectedHead === undefined
    ) {
      fail(
        'BOUNDARY.REQUEST_INVALID',
        'slice-output requires stage, slice, and expected_head',
      );
    }
    if (request.attempt_scope === undefined) {
      fail(
        'BOUNDARY.REQUEST_INVALID',
        'slice-output requires attempt_scope (canonical 64-hex Work identity tag)',
      );
    }
    if (!ATTEMPT_SCOPE_RE.test(request.attempt_scope)) {
      fail(
        'BOUNDARY.REQUEST_INVALID',
        `attempt_scope must be a canonical 64-hex lowercase Work identity tag, received ${JSON.stringify(request.attempt_scope)}`,
      );
    }
  }
  // other_slice_declared_files is slice-output ONLY: the tolerance-scope
  // separation is a Slice boundary policy, never an exact/prefix-type field.
  if (request.boundary_type !== 'slice-output' && request.other_slice_declared_files !== undefined) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `other_slice_declared_files is only valid for slice-output, not ${request.boundary_type}`
    );
  }
  // attempt_scope is slice-output ONLY: the attempt-scoped candidate identity
  // is a Slice boundary policy, never an exact/prefix-type field.
  if (request.boundary_type !== 'slice-output' && request.attempt_scope !== undefined) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `attempt_scope is only valid for slice-output, not ${request.boundary_type}`
    );
  }
  if (request.boundary_type === 'slice-output' && request.tolerated_paths !== undefined) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      'tolerated_paths is not valid for slice-output; use other_slice_declared_files',
    );
  }
  // (S49-A-T01 / PO-S49-A-03) `archive_cycle_key` is NOT part of the current
  // request face: the controlled full-Stage archive destination is derived from
  // the Stage identity alone (`delivery/archive/<stage>/`). A request that still
  // carries the field — own property, ANY value — is a typed no-write, never a
  // silently ignored surplus field (a "value-only" check would let the field
  // pass whenever it is present without a valid cycle-key shape).
  if (Object.prototype.hasOwnProperty.call(request as object, 'archive_cycle_key')) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `archive_cycle_key is not part of the ${request.boundary_type} request face (the archive destination is derived from the Stage: delivery/archive/<stage>/)`,
    );
  }
  // `map-archive` carries NO Stage/Slice/tolerance/description face: the
  // rotation judgment (when to rotate, i.e. the `<NN>` rotation number) is
  // Brain's, relayed ONLY through the canonical two-path rename request and the
  // stable commit message. Every other request field is a typed no-write.
  if (request.boundary_type === 'map-archive') {
    if (expectedHead === undefined) {
      fail('BOUNDARY.REQUEST_INVALID', 'map-archive requires expected_head');
    }
    if (request.expected_branch === undefined) {
      fail('BOUNDARY.REQUEST_INVALID', 'map-archive requires expected_branch');
    }
    if (request.stage !== undefined) {
      fail('BOUNDARY.REQUEST_INVALID', 'map-archive carries no stage (the Map generation is not Stage-scoped)');
    }
    if (request.slice !== undefined) {
      fail('BOUNDARY.REQUEST_INVALID', 'map-archive carries no slice');
    }
    if (request.description !== undefined) {
      fail('BOUNDARY.REQUEST_INVALID', 'description is not part of the canonical map-archive commit message');
    }
    if (request.tolerated_paths !== undefined) {
      fail('BOUNDARY.REQUEST_INVALID', 'map-archive carries no tolerance list: the only scope is the exact rename pair');
    }
    mapArchiveDestination(request);
  }

  // ---- Canonical Git facts ----
  const gitRoot = (() => {
    try {
      return resolveGitRoot(root);
    } catch (error) {
      fail('BOUNDARY.GIT_UNAVAILABLE', `canonical Git project root is unavailable: ${errorText(error)}`);
    }
  })();
  const preCommitHead = (() => {
    try {
      return readGitHead(gitRoot);
    } catch (error) {
      fail('BOUNDARY.GIT_UNAVAILABLE', `current Git HEAD is unavailable: ${errorText(error)}`);
    }
  })();
  // (S125-B-T01 / PO-S125-B-06) `frontend-merge` replays by its FIXED original
  // input: an already written record returns the same commit even after its own
  // transaction moved HEAD, so the strict equality check is deferred to that
  // boundary's owner (which accepts `expected_head` as an ancestor of the
  // recorded commit only through the derived-parent replay rule).
  if (request.boundary_type !== 'frontend-merge' && expectedHead !== undefined && expectedHead !== preCommitHead) {
    fail('BOUNDARY.HEAD_MISMATCH', `expected_head "${expectedHead}" does not match current HEAD "${preCommitHead}"`);
  }
  assertBranch(gitRoot, request.expected_branch, request.boundary_type);
  if (request.boundary_type === 'frontend-merge') {
    // (PO-S125-B-02 / PO-S125-B-03) the controlled merge runs under the SAME
    // main-repository write lock every other main-repository writer passes
    // through (acquired by the public `boundary close` adapter), and derives the
    // commit from fixed Git facts. The pinned head is the request's exact
    // `expected_head` (required for this kind).
    return runFrontendMergeTransaction(gitRoot, request, expectedHead as string);
  }
  // Slice-output Work Packet path policy (canonical/root-bound/protected,
  // duplicate-free, mutually non-overlapping) runs BEFORE any status parse or
  // strict dirty gate: a malformed policy fails closed without any Git
  // inspection, and the tolerated-scope derivation below can trust the
  // already-validated lists.
  if (request.boundary_type === 'slice-output') {
    assertSliceOutputPolicy(request, gitRoot, options);
  }

  const before = parseStatus(runGit(gitRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], 'BOUNDARY.GIT_UNAVAILABLE'));
  // Ordinary boundaries require an initially empty Git index. artifact-archive
  // and map-archive are the TWO pre-staged-rename exceptions: Brain
  // pre-executes the exact `git mv`, so the index already carries a single
  // staged rename, which the matching validator below verifies is the ONLY
  // staged entry before commit.
  if (
    request.boundary_type !== 'artifact-archive' &&
    request.boundary_type !== 'map-archive' &&
    hasStagedIndex(before)
  ) {
    fail('BOUNDARY.INDEX_NOT_EMPTY', 'boundary close requires an initially empty Git index');
  }
  // Root-bound/protection gate over EVERY dirty path: a modified tracked file
  // under .git/**/.proofloop/** (or anything resolving outside the root) is a
  // broken repository state that Brain must recover — never silently commit
  // around it.
  const actual = statusPaths(before).map((value, index) => relativePath(gitRoot, value, `Git changed path[${index}]`));
  const toleratedPaths = requireToleratedPaths(request, gitRoot);
  assertToleratedPathsAreDirty(toleratedPaths, actual);
  // Strict dirty gate runs before staging: listed tolerated files are allowed
  // to remain dirty, but the candidate selection below excludes them exactly.
  assertStrictBoundaryScope(request, gitRoot, actual, toleratedPaths, options);
  const selectionActual = actual.filter((value) => !toleratedPaths.includes(value));
  const requested = requestedPaths(request, gitRoot, selectionActual, options);
  if (request.boundary_type === 'slice-output') {
    // The FINAL committable face — declared `paths` or the Runtime-derived
    // `dirty ∩ accepted-Plan Slice scope` — always passes the SAME policy rule
    // set before staging: a tolerated other-Slice path can never reach the
    // commit set, and the derived face is never silently subtracted from (an
    // overlap is a typed no-write, not a filtered commit).
    assertSliceOutputFacePolicy(gitRoot, requested, request.other_slice_declared_files ?? []);
  }
  // Single-writer planning surfaces (commit-boundary.md): the canonical Map
  // path only for stage-plan/map-archive, the Map archive root only for
  // map-archive. Applied to the FINAL selected set for EVERY boundary type,
  // before any staging or commit.
  assertMapSurfaceTypeGuard(request.boundary_type, requested);
  // (PO-S125-B-06) `delivery/frontend/<cycle>/` is the ONE record surface of the
  // `frontend-merge` boundary: every other boundary type (and every declared /
  // tolerated path) is refused BEFORE any Git write, so no second writer can
  // overwrite a frontend record.
  const recordHit = requested.find((value) => isFrontendRecordPath(value));
  if (recordHit !== undefined) {
    fail(
      'BOUNDARY.SCOPE_VIOLATION',
      `${request.boundary_type} boundary cannot write the frontend record surface (${recordHit}); it is owned by frontend-merge alone`,
    );
  }

  // Read-only archive protection (PO-S32-D-03): only the controlled
  // artifact-archive transaction may write delivery/archive — plus, on the
  // current Map archive face, the controlled `map-archive` numbered pure-rename
  // destination. Every other boundary path refuses it fail-closed BEFORE any
  // Git write.
  if (request.boundary_type !== 'artifact-archive') {
    const archiveHit = requested.find((value) => value === ARCHIVE_ROOT || value.startsWith(`${ARCHIVE_ROOT}/`));
    if (archiveHit !== undefined) {
      const isMapArchiveDestination = request.boundary_type === 'map-archive' && MAP_ARCHIVE_PATH_RE.test(archiveHit);
      if (!isMapArchiveDestination) {
        fail(
          'BOUNDARY.SCOPE_VIOLATION',
          `${request.boundary_type} boundary cannot write the read-only archive root ${ARCHIVE_ROOT}: ${archiveHit}`,
        );
      }
    }
  }
  let preStagedRename = false;
  if (request.boundary_type === 'artifact-archive') {
    // Artifact-archive responsibility: Brain pre-executes the exact `git mv`
    // and leaves the rename staged. This adapter NEVER runs `git mv`; it only
    // validates the already-staged exact pure rename and commits it. All
    // source/destination, same-stage, HEAD tracked/absent and blob/mode checks
    // complete against the CURRENT status before commit; a validation failure
    // must not change worktree or index.
    assertArtifactArchiveRename(gitRoot, request, before, requested, preCommitHead);
    preStagedRename = true;
  }
  if (request.boundary_type === 'map-archive') {
    // Map-archive responsibility (Brain owns which cycle / when / the
    // `<cycle-key>`): Brain pre-executes the exact Map `git mv` and leaves the
    // single pure rename staged. This adapter NEVER runs `git mv`, never writes
    // Map bytes, and validates only the mechanical Git facts against the
    // CURRENT status before commit.
    assertMapArchiveRename(gitRoot, request, before, requested, preCommitHead);
    preStagedRename = true;
  }
  // (S100-D-T02 / PO-S100-D-02; contracts §4.4 `slice-output-cv-pass-precheck`)
  // The committable face is resolved; BEFORE any staging / commit the tree being
  // frozen must already carry the ONE trustworthy current durable CV PASS on the
  // SAME controlled basis (`execute.git_candidate` consumes the same filtered
  // read set + the same CV basis reader). The check is supplied by the public
  // adapter from the SAME `slice-output-derivation` owner that resolved this
  // lane's durable Work, and it is ABSENT for a lane with no durable Work
  // (historical / pure-Git fixtures keep the original behavior). Read-only: it
  // writes neither MES nor Git, and a refusal leaves HEAD / index / worktree as
  // they were. The earlier `BOUNDARY.NO_CHANGES` path already returned, so a
  // frozen lane's idempotent rerun keeps its existing shape.
  if (request.boundary_type === 'slice-output') options?.cv_pass_precheck?.();
  const message = commitMessage(request);

// ---- Stage exactly the validated set + run the shared staged-set barrier,
  //      then commit. The barrier (assertBoundaryPathsStaged + assertStagedSet)
  //      runs AFTER git add and BEFORE git commit, so a concurrently injected
  //      index entry fails BOUNDARY.SCOPE_VIOLATION pre-commit with HEAD
  //      unchanged — the SAME engine path the purpose entry reuses (F4).
  if (preStagedRename) {
    // Brain already staged the exact rename; the shared barrier still runs
    // (staged-set equality + drift guard) BEFORE the commit — same engine.
    assertBoundaryPathsStaged(gitRoot, requested);
    assertStagedSet(gitRoot, requested);
    runGit(gitRoot, ['diff', '--cached', '--check', '--'], 'BOUNDARY.DIFF_INVALID');
    runGit(gitRoot, ['commit', '-m', message], 'BOUNDARY.COMMIT_FAILED');
  } else {
    stageExactSetAndCommit(gitRoot, requested, message);
  }

  // ---- Post-commit facts ----
  let commitSha: string;
  try {
    commitSha = readGitHead(gitRoot);
  } catch (error) {
    fail('BOUNDARY.POST_COMMIT_INVALID', `committed HEAD is unavailable: ${errorText(error)}`);
  }

  // A slice-output commit is also the candidate-ref establishment boundary.
  // The public BoundaryCloseResult remains unchanged; the ref is an internal
  // traceability fact and is never deleted here.  If this post-commit write
  // fails, the commit remains durable and POST_COMMIT_INVALID is returned.
  if (request.boundary_type === 'slice-output') {
    ensureCandidateRef(gitRoot, request.stage as string, request.slice as string, commitSha, preCommitHead, request.attempt_scope);
  }
  const committed = readCommittedPaths(gitRoot, commitSha);
  if (committed.length === 0 || committed.some(isProtectedPath)) {
    fail('BOUNDARY.POST_COMMIT_INVALID', 'commit changed-file set is empty or contains a protected path');
  }
  if (
    committed.length !== requested.length ||
    committed.some((value, index) => value !== requested[index])
  ) {
    fail(
      'BOUNDARY.POST_COMMIT_INVALID',
      `committed changed-file set drifted from the validated boundary (expected=${requested.join(',')} actual=${committed.join(',')})`,
    );
  }
  const postCommitStatus = parseStatus(runGit(gitRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], 'BOUNDARY.POST_COMMIT_INVALID'));
  const dirtyAfter = statusPaths(postCommitStatus).length > 0;
  // Level-1 crossings are a STRUCTURED record, not just `dirty_after = true`:
  // each tolerated dirty path inside this Slice's accepted-Plan module scope is
  // named together with the owning Task(s) of the SAME Slice and the exact
  // module roots that tolerate it. Present only when the Runtime derived the
  // Plan scope; every other boundary type/lane keeps the closed result shape.
  const planScope = request.boundary_type === 'slice-output' ? options?.plan_scope : undefined;
  const planScopeCrossings: BoundaryPlanScopeCrossing[] | undefined =
    planScope === undefined
      ? undefined
      : statusPaths(postCommitStatus)
          .map((value, index) => relativePath(gitRoot, value, `dirty path after commit[${index}]`))
          .filter((value) => !committed.includes(value) && planScope.slice_roots.some((base) => pathWithin(value, base)))
          .sort()
          .map((value) => {
            const owning = Object.entries(planScope.task_scopes)
              .map(([taskId, scope]) => ({
                taskId,
                roots: [...scope.code_paths, ...scope.test_paths].filter((base) => pathWithin(value, base)),
              }))
              .filter((entry) => entry.roots.length > 0);
            return {
              path: value,
              task_ids: owning.map((entry) => entry.taskId).sort(),
              module_roots: [...new Set(owning.flatMap((entry) => entry.roots))].sort(),
            };
          });
  return {
    boundary_type: request.boundary_type,
    pre_commit_head: preCommitHead,
    commit_sha: commitSha,
    commit_message: message,
    changed_files: committed,
    dirty_after: dirtyAfter,
    tolerated_paths: toleratedPaths,
    ...(planScopeCrossings !== undefined ? { plan_scope_crossings: planScopeCrossings } : {}),
  };
}
/**
 * Closed controlled Git purposes for Flow Evidence writes (S11-A / PO-S11-A-04).
 *
 * The purpose is a SEPARATE closed set from `BOUNDARY_TYPES`: the public
 * `boundary close` CLI can never select an Evidence purpose or destination
 * (.agents/contracts/brain/automation/commit-boundary.md; the destination is derived by
 * the Evidence layer from the unit identity). Only the Evidence publish
 * transaction (a later Task) drives Git writes through this purpose, reusing
 * the existing dirty-gate / index / scope / commit / post-commit engine —
 * no second Git commit implementation is added here.
 */
export const EVIDENCE_PURPOSES = ['evidence-publish'] as const;
export type EvidencePurpose = (typeof EVIDENCE_PURPOSES)[number];

/**
 * Pre-Git validation of a controlled Evidence purpose write: the purpose must
 * be closed, and every exact path must be canonical, root-bound, non-protected
 * and duplicate-free. Fails closed typed before any Git access.
 */
export function assertEvidencePurposeScope(root: string, purpose: EvidencePurpose, exactPaths: readonly string[]): string[] {
  if (!(EVIDENCE_PURPOSES as readonly string[]).includes(purpose)) {
    fail('BOUNDARY.REQUEST_INVALID', `purpose must be one of ${EVIDENCE_PURPOSES.join('|')}, received "${String(purpose)}"`);
  }
  if (!Array.isArray(exactPaths) || exactPaths.length === 0) {
    fail('BOUNDARY.REQUEST_INVALID', 'evidence purpose requires a non-empty exact path set');
  }
  const resolved = exactPaths.map((value, index) => relativePath(root, value, `evidence path[${index}]`));
  if (new Set(resolved).size !== resolved.length) {
    fail('BOUNDARY.REQUEST_INVALID', 'evidence paths must be duplicate-free');
  }
  // Read-only archive protection (PO-S32-D-03 / commit-boundary.md): the
  // ordinary Evidence purpose writer can never target the controlled Stage
  // archive root (the Map archive face lives inside it), nor the legacy Map
  // generation-directory root.
  for (const archiveRoot of [ARCHIVE_ROOT, MAP_ARCHIVE_LEGACY_ROOT]) {
    const archiveHit = resolved.find((value) => pathWithin(value, archiveRoot));
    if (archiveHit !== undefined) {
      fail(
        'BOUNDARY.SCOPE_VIOLATION',
        `the controlled Evidence writer cannot write the read-only archive root ${archiveRoot}: ${archiveHit}`,
      );
    }
  }
  return resolved.sort();
}

/**
 * Git dirty-gate for a controlled Evidence purpose: resolve the canonical Git
 * root, require an initially empty index, and require every actual
 * dirty/untracked path to stay inside the exact Evidence paths. Fails closed
 * typed (BOUNDARY.*) leaving HEAD, the index and the worktree unchanged.
 */
export function assertEvidencePurposeClean(root: string, purpose: EvidencePurpose, exactPaths: readonly string[]): void {
  const gitRoot = (() => {
    try {
      return resolveGitRoot(root);
    } catch (error) {
      fail('BOUNDARY.GIT_UNAVAILABLE', `canonical Git project root is unavailable: ${errorText(error)}`);
    }
  })();
  const resolved = assertEvidencePurposeScope(gitRoot, purpose, exactPaths);
  const before = parseStatus(runGit(gitRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], 'BOUNDARY.GIT_UNAVAILABLE'));
  if (hasStagedIndex(before)) {
    fail('BOUNDARY.INDEX_NOT_EMPTY', 'evidence purpose requires an initially empty Git index');
  }
  const actual = statusPaths(before).map((value, index) => relativePath(gitRoot, value, `Git changed path[${index}]`));
  const outside = actual.filter((value) => !resolved.some((base) => pathWithin(value, base)));
  if (outside.length > 0) {
    fail(
      'BOUNDARY.SCOPE_VIOLATION',
      `evidence purpose scope violation: dirty/untracked path(s) outside the exact evidence paths: ${outside.join(', ')}`,
    );
  }
}
/**
 * Controlled-purpose commit/post-commit entry for Flow Evidence
 * (PO-S11-A-11a): the ONLY Git mutator the Evidence layer may drive.
 *
 * Reuses the existing dirty-gate / index / scope engine
 * (`assertEvidencePurposeScope` + `assertEvidencePurposeClean`) and the
 * existing commit / post-commit machinery with `BOUNDARY.*` typed codes, so
 * the Evidence layer never carries a second `git add` / `git commit`
 * implementation. Public `boundary close` (`BOUNDARY_TYPES`) can never select
 * an Evidence purpose (disjoint closed sets). The caller prepares the exact
 * root-bound path content; this entry stages the exact path set, commits, and
 * post-commit re-reads HEAD + the changed set.
 */
export interface EvidencePurposeCommitRequest {
  readonly purpose: EvidencePurpose;
  readonly exact_paths: readonly string[];
  readonly expected_head: string;
  readonly commit_message: string;
}

export interface EvidencePurposeCommitResult {
  readonly pre_commit_head: string;
  readonly commit_sha: string;
  readonly changed_files: readonly string[];
  /** Engine-derived publication provenance (S11-B-T07 / PO-S11-B-18): derived by the entry from its own engine facts — the caller never chooses it. */
  readonly publication_provenance: EnginePublicationProvenance;
}

export function commitEvidencePurpose(root: string, request: EvidencePurposeCommitRequest): EvidencePurposeCommitResult {
  if (!(EVIDENCE_PURPOSES as readonly string[]).includes(request.purpose)) {
    fail('BOUNDARY.REQUEST_INVALID', `purpose must be one of ${EVIDENCE_PURPOSES.join('|')}, received "${String(request.purpose)}"`);
  }
  if (typeof request !== 'object' || request === null || !Array.isArray(request.exact_paths) || request.exact_paths.length === 0) {
    fail('BOUNDARY.REQUEST_INVALID', 'evidence purpose commit requires a non-empty exact path set');
  }
  if (typeof request.commit_message !== 'string' || request.commit_message.length === 0 || CONTROL_CHARS_RE.test(request.commit_message)) {
    fail('BOUNDARY.REQUEST_INVALID', 'evidence purpose commit requires a non-empty commit message');
  }
  const gitRoot = (() => {
    try {
      return resolveGitRoot(root);
    } catch (error) {
      fail('BOUNDARY.GIT_UNAVAILABLE', `canonical Git project root is unavailable: ${errorText(error)}`);
    }
  })();
  const preCommitHead = readGitHead(gitRoot);
  if (request.expected_head !== preCommitHead) {
    fail('BOUNDARY.HEAD_MISMATCH', `expected HEAD ${JSON.stringify(request.expected_head)} does not match current HEAD ${JSON.stringify(preCommitHead)}`);
  }
  // Reuse the existing dirty-gate / index / scope engine (index empty; every
  // dirty/untracked path inside the exact Evidence paths), then the staged
  // exact-path set must equal the request set.
  assertEvidencePurposeClean(gitRoot, request.purpose, request.exact_paths);
  const resolved = assertEvidencePurposeScope(gitRoot, request.purpose, request.exact_paths);
  // Shared mechanical engine (PO-S11-A-11a / F4): stage the EXACT paths and
  // run the SAME post-stage drift guard + staged-set barrier as the public
  // `closeGitBoundary` — one engine, one staged-set barrier, `BOUNDARY.*`
  // typed codes. A concurrently injected index entry fails
  // BOUNDARY.SCOPE_VIOLATION BEFORE the commit; HEAD/index stay unchanged.
  stageExactSetAndCommit(gitRoot, resolved, request.commit_message);
  const commitSha = readGitHead(gitRoot);
  // POST-COMMIT re-read: the committed changed set must equal the exact paths.
  const committed = readCommittedPaths(gitRoot, commitSha);
  if (committed.length !== resolved.length || committed.some((value, index) => value !== resolved[index])) {
    fail('BOUNDARY.POST_COMMIT_INVALID', `committed changed set drifted from the exact evidence paths (expected=${resolved.join(',')} actual=${committed.join(',')})`);
  }
  // EMIT the engine-derived publication provenance (S11-B-T07 / PO-S11-B-18):
  // purpose + pinned pre-commit head + commit sha + exact committed changed
  // set — ALL fields come from this entry's own engine facts; the caller never
  // chooses them (the request carries no provenance field). Reuses the same
  // shared commit/post-commit engine; public `boundary close` semantics
  // unchanged.
  const publicationProvenance = deriveEnginePublicationProvenance({
    purpose: request.purpose,
    pre_commit_head: preCommitHead,
    commit_sha: commitSha,
    changed_files: committed,
  });
  return { pre_commit_head: preCommitHead, commit_sha: commitSha, changed_files: committed, publication_provenance: publicationProvenance };
}
