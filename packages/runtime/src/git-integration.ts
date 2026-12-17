/**
 * Deterministic Git Integration transaction for the public `proofloop
 * integration apply` command (.agents/contracts/brain/automation/integration.md is the
 * semantic source for the closed request schema, the mechanical validation
 * order and the canonical commit message).
 *
 * Integration is the dedicated mechanical transaction that applies a CV
 * `PASS` + durable candidate ref (a Slice candidate commit) into the current
 * Stage worktree. It is deliberately NOT a `boundary close` boundary type and
 * shares no business semantics with it. Brain owns the ready/recovery
 * judgment; this module owns only deterministic Git facts and writes.
 *
 * Transaction order (contract §机械校验与事务顺序):
 *  1. prechecks: canonical root, expected branch, HEAD == expected_head,
 *     empty index, clean worktree (zero-write); under MES_MAINTENANCE the
 *     shared physical quarantine predicate (`verifyMaintenanceQuarantine`
 *     on `.proofloop/mes`, mode 0555) is checked BEFORE any Git write — a
 *     writable `.proofloop/mes` is a typed INTEGRATION.QUARANTINE_VIOLATED
 *     zero-write failure (refs/digests/count exactness alone is not enough);
 *  2. candidate shape: candidate_ref/base_ref resolve to commits, base is an
 *     ancestor of candidate (patch well-formed);
 *  3. base relationship (stale-base allowed): base must be an ancestor of the
 *     current Stage HEAD; fast-forward is NOT required;
 *  4. scope & protected paths: the candidate patch changed-path set must
 *     equal the declared `paths` exactly (no widening, no omission); every
 *     path root-bound, duplicate-free, and outside the .git / .proofloop trees;
 *  5. diff check: `git diff --check` on the candidate patch;
 *  6. conflict precheck: a three-way application of the candidate patch onto
 *     the current HEAD tree must be conflict-free (`git merge-tree
 *     --write-tree --merge-base=<base> <HEAD> <candidate>`). Only Git's own
 *     CONFLICT exit (1) produces `INTEGRATION.CONFLICT` before any
 *     HEAD/index/worktree write — and that refusal carries the structured
 *     handback (`IntegrationConflictEvidence`: the verified Stage HEAD,
 *     candidate ref/SHA and base SHA of this very call); any other non-zero
 *     exit is a Git read failure, never a conflict;
 *  7. apply & commit: deterministic single staged apply (`git apply --3way
 *     --index`), re-verify the staged set equals the declared paths and
 *     `diff --check` passes, then commit with the canonical message
 *     `integration: <stage-id>-<slice-id>`;
 *  8. post-commit verification: HEAD/branch/index/worktree/changed-files/
 *     diff --check, and the candidate ref is never deleted.
 *
 * On commit/hook failure the factual partial staged state is preserved
 * exactly as the Contract specifies: no implicit reset/unstage. On
 * INTEGRATION.CONFLICT no Git write has happened and HEAD/index/worktree
 * equal the pre-call state.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { canonicalPathWithinRoot } from './path-guard';
import { isProtectedForWriter } from './vnext/protected-paths';
import { readGitHead, resolveGitRoot } from './git-source';
import { MaintenanceSeamError, readBranchIdentity, rootRelativeWorktreeIdentity, verifyMaintenanceBindingTuple, verifyMaintenanceQuarantine } from './mes/maintenance-seam';

/**
 * (S100-F-T01 / PO-S100-F-01; STATIC-40 / Integration contract D.1) The closed
 * execution modes of one Integration transaction.
 */
export type IntegrationExecutionMode = 'NORMAL' | 'MES_MAINTENANCE';

/**
 * The `expected_worktree` TARGET of each execution mode — this module is the
 * Git request owner of `integration apply`, so the declaration of "which
 * worktree does the transaction run in" lives here. The record is TOTAL over
 * the closed mode set; `diagnostic_label` is the ownership phrase a wrong-side
 * refusal names (never re-typed at the refusal) and `expected_worktree` is the
 * operator-facing meaning the stage-sequence catalog's owner-declaration step
 * carries for Brain.
 */
export interface IntegrationExpectedWorktreeTarget {
  readonly ownership: 'primary-worktree' | 'maintenance-evidence-worktree';
  /** Ownership phrase a wrong-side refusal names. */
  readonly diagnostic_label: string;
  /** Operator-facing meaning of `expected_worktree` for this execution mode. */
  readonly expected_worktree: string;
}

/**
 * Held by reference (never a copy, never frozen): the Integration request-shape
 * collector reads THIS declaration at call time, so a re-bound declaration
 * moves the refusal message with it. The stage-sequence catalog's
 * owner-declaration step (integration apply) carries the same two branches as a
 * pointer note; the machine semantics — the mode/target refusal — stay here.
 */
export const INTEGRATION_EXPECTED_WORKTREE_TARGETS: Readonly<
  Record<IntegrationExecutionMode, IntegrationExpectedWorktreeTarget>
> = {
  NORMAL: {
    ownership: 'primary-worktree',
    diagnostic_label: 'the canonical Project Root (主仓)',
    expected_worktree:
      '主仓（canonical Project Root）：NORMAL integration 的机械事务在主仓执行；expected_worktree 可省略或必须为 "."，任何其它目标在写前 typed 拒绝',
  },
  MES_MAINTENANCE: {
    ownership: 'maintenance-evidence-worktree',
    diagnostic_label: 'the authorized isolated maintenance evidence worktree',
    expected_worktree:
      '已授权维护例外：MES_MAINTENANCE integration 只在中立的 isolated maintenance evidence worktree（非 "."）执行——维护绑定精确元组与 physical quarantine 先校验，主仓与受保护工作树在写前 typed 拒绝',
  },
};

export interface IntegrationRequest {
  readonly expected_head: string;
  readonly expected_branch: string;
  readonly stage: string;
  readonly slice: string;
  readonly candidate_ref: string;
  readonly candidate_base_ref: string;
  readonly paths: readonly string[];
  /**
   * Integration Contract (D.1): NORMAL | MES_MAINTENANCE.
   * Defaults to NORMAL for direct seam callers; the public CLI enforces the
   * closed required schema.
   */
  readonly execution_mode?: IntegrationExecutionMode;
  /** Root-relative mode-specific target worktree ('.' for NORMAL). */
  readonly expected_worktree?: string;
  /**
   * MES_MAINTENANCE only: the exact frozen/forensic/audit tuple. Its
   * refs+digests+count closure is machine-verified via the maintenance
   * entry seam (single fact source) before any Git write.
   */
  readonly maintenance_binding?: unknown;
}

export interface IntegrationResult {
  /** Integration Contract (D.1) handoff: the executed mode + target. */
  readonly execution_mode: IntegrationExecutionMode;
  readonly expected_worktree: string;
  readonly pre_integration_head: string;
  readonly commit_sha: string;
  readonly commit_message: string;
  readonly changed_files: readonly string[];
  readonly candidate_ref: string;
  readonly candidate_base_ref: string;
  readonly dirty_after: readonly string[];
}

/**
 * (S95-B-T01 / PO-S95-B-02; `tech-spec/contracts.md#/entities/parallel-stage-integration-contract`
 * 「冲突授权」) The structured, re-readable evidence of ONE real three-way
 * conflict — the `INTEGRATION.CONFLICT` handback this transaction actually
 * verified, not a caller-supplied value.
 *
 * `expected_head` is the Stage HEAD the three-way precheck ran against (the
 * same reading the `expected_head` precheck proved), `candidate_ref` /
 * `candidate_sha` are the resolved candidate identity, and `base_sha` is the
 * resolved `candidate_base_ref` — the merge base of the failed application.
 * Protected-lane recovery consumes exactly this tuple; every other typed
 * failure (drift, non-ancestor, Git read error) carries no tuple, so it can
 * never be mistaken for an authorization.
 */
export interface IntegrationConflictEvidence {
  readonly stage: string;
  readonly slice: string;
  readonly execution_mode: IntegrationExecutionMode;
  /** Root-relative target worktree identity the call named ('.' for NORMAL). */
  readonly expected_worktree: string;
  /** The Stage HEAD verified at the conflict check (== the request's expected_head). */
  readonly expected_head: string;
  readonly candidate_ref: string;
  /** The commit `candidate_ref` resolved to in this transaction. */
  readonly candidate_sha: string;
  readonly candidate_base_ref: string;
  /** The commit `candidate_base_ref` resolved to (the three-way merge base). */
  readonly base_sha: string;
  /** The candidate patch's exact changed-path set, sorted. */
  readonly changed_files: readonly string[];
}

export type IntegrationErrorCode =
  | 'INTEGRATION.REQUEST_INVALID'
  | 'INTEGRATION.GIT_UNAVAILABLE'
  | 'INTEGRATION.HEAD_MISMATCH'
  | 'INTEGRATION.BRANCH_MISMATCH'
  | 'INTEGRATION.INDEX_NOT_EMPTY'
  | 'INTEGRATION.DIRTY_WORKTREE'
  | 'INTEGRATION.CANDIDATE_REF_INVALID'
  | 'INTEGRATION.CANDIDATE_BASE_INVALID'
  | 'INTEGRATION.BASE_NOT_ANCESTOR'
  | 'INTEGRATION.SCOPE_VIOLATION'
  | 'INTEGRATION.DIFF_INVALID'
  | 'INTEGRATION.CONFLICT'
  | 'INTEGRATION.QUARANTINE_VIOLATED'
  | 'INTEGRATION.COMMIT_FAILED'
  | 'INTEGRATION.POST_COMMIT_INVALID'
  | 'INTEGRATION.PRECONDITION_UNPROVEN';

export class IntegrationError extends Error {
  public readonly code: IntegrationErrorCode;
  /**
   * (S95-B-T01 / PO-S95-B-02) Present EXACTLY on a real three-way
   * `INTEGRATION.CONFLICT`, carrying the tuple this transaction verified. No
   * other refusal path sets it: a drift / non-ancestor / Git read failure can
   * never be replayed as a conflict authorization.
   */
  public readonly conflict?: IntegrationConflictEvidence;

  constructor(code: IntegrationErrorCode, message: string, conflict?: IntegrationConflictEvidence) {
    super(message);
    this.name = 'IntegrationError';
    this.code = code;
    if (conflict !== undefined) this.conflict = conflict;
  }
}

interface StatusEntry {
  readonly index: string;
  readonly worktree: string;
  readonly paths: readonly string[];
}

const STAGE_RE = /^S\d+$/;
const SLICE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SHA_RE = /^[a-f0-9]{40}$/;
/**
 * Protected worktree identities that the MES_MAINTENANCE Integration must
 * NEVER write to: the main worktree ('.') and the frozen S06-C / S06-D stage
 * worktrees stay zero-write during the S06 hard-freeze (recovery-plan-r3 §Stage/
 * Slice 共享默认 / MES_MAINTENANCE execution binding).
 */
const MAINTENANCE_PROTECTED_WORKTREES = new Set([
  '.',
  '.proofloop/worktrees/S06-S06-C',
  '.proofloop/worktrees/S06-S06-D',
]);
function fail(code: IntegrationErrorCode, message: string, conflict?: IntegrationConflictEvidence): never {
  throw new IntegrationError(code, message, conflict);
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * The explicit stdout/stderr ceiling of every `git` child this module runs.
 *
 * The child-process runner otherwise inherits Node's 1 MiB default, so a
 * candidate patch of a few megabytes — or its `--binary` form — overflows the
 * buffer and fails as a bare spawn ENOBUFS before the transaction can read it.
 * This is the same 64 MiB ceiling the other runtime git readers already declare.
 */
const GIT_OUTPUT_MAX_BYTES = 64 * 1024 * 1024;

/**
 * A maxBuffer overflow surfaces as a bare spawn failure whose only text is
 * `ENOBUFS`, which names neither the ceiling nor why the command was run. Map
 * it to a readable integration failure; every other git failure keeps the
 * previous text exactly.
 */
function gitFailureText(args: readonly string[], error: unknown): string {
  const overflow = (error as { code?: unknown }).code === 'ENOBUFS';
  return overflow
    ? `git ${args.join(' ')} failed: the git output overflowed the ${GIT_OUTPUT_MAX_BYTES}-byte buffer ceiling; ENOBUFS means the patch is larger than the integration transaction can hold`
    : `git ${args.join(' ')} failed: ${errorText(error)}`;
}

function runGit(root: string, args: readonly string[], code: IntegrationErrorCode): string {
  try {
    return execFileSync('git', [...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: GIT_OUTPUT_MAX_BYTES,
    });
  } catch (error) {
    fail(code, gitFailureText(args, error));
  }
}

/** Run git feeding `input` on stdin (used for the deterministic staged apply). */
function runGitInput(root: string, args: readonly string[], input: string, code: IntegrationErrorCode): string {
  try {
    return execFileSync('git', [...args], {
      cwd: root,
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: GIT_OUTPUT_MAX_BYTES,
    });
  } catch (error) {
    fail(code, gitFailureText(args, error));
  }
}

/** Return the git subprocess exit code (0 on success, 1 on failure). */
function gitExit(root: string, args: readonly string[]): number {
  try {
    execFileSync('git', [...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: GIT_OUTPUT_MAX_BYTES,
    });
    return 0;
  } catch (error) {
    const status = (error as { status?: number }).status;
    return typeof status === 'number' ? status : 1;
  }
}

/**
 * (S95-B-T01 / PO-S95-B-02; CV CE-1 bounded repair) Run one read-only git child
 * and report its OWN exit status WITH the failure text instead of collapsing
 * every failure into "failed". The conflict precheck needs exactly this:
 * `git merge-tree --write-tree` exits 1 on a GENUINE conflict, 0 on a clean
 * merge, and any OTHER outcome is a READ failure (e.g. 128 "unable to read
 * tree"). A child that NEVER exited itself — killed by a signal, or a spawn
 * failure such as ENOENT / ENOBUFS — has no numeric status at all (`status`
 * null, `signal` set), so it must NOT be folded into "exit 1": that would let a
 * dead child authorize the conflict branch. `status: undefined` therefore means
 * "the Git read could not decide anything", never a conflict.
 */
interface GitOutcome {
  /** The child's own numeric exit status; `undefined` when it never exited (signal / spawn failure). */
  readonly status: number | undefined;
  /** The POSIX signal that killed the child, when any. */
  readonly signal?: string;
  readonly stderr: string;
}
function runGitOutcome(root: string, args: readonly string[]): GitOutcome {
  try {
    execFileSync('git', [...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: GIT_OUTPUT_MAX_BYTES,
    });
    return { status: 0, stderr: '' };
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    const signal = (error as { signal?: unknown }).signal;
    const stderr = (error as { stderr?: unknown }).stderr;
    return {
      status: typeof status === 'number' ? status : undefined,
      ...(typeof signal === 'string' && signal.length > 0 ? { signal } : {}),
      stderr: typeof stderr === 'string' && stderr.trim().length > 0 ? stderr.trim() : errorText(error),
    };
  }
}

function isProtectedPath(relative: string): boolean {
  // (PO-S125-B-05/06) The protected surface is the EXISTING owner's
  // (`vnext/protected-paths.ts#isProtectedForWriter`): Integration can never
  // write a protected root, and `delivery/frontend/**` belongs to the
  // controlled `frontend-merge` boundary alone.
  return isProtectedForWriter(relative, 'integration');
}

function relativePath(root: string, value: string, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || path.isAbsolute(value)) {
    fail('INTEGRATION.REQUEST_INVALID', `${label} must be a non-empty root-relative path`);
  }
  const canonical = canonicalPathWithinRoot(root, value);
  if (canonical === null) {
    fail('INTEGRATION.SCOPE_VIOLATION', `${label} escapes the project root: ${value}`);
  }
  const relative = path.relative(root, canonical).split(path.sep).join('/');
  if (relative.length === 0 || relative === '..' || relative.startsWith('../')) {
    fail('INTEGRATION.SCOPE_VIOLATION', `${label} escapes the project root: ${value}`);
  }
  if (isProtectedPath(relative)) {
    fail('INTEGRATION.SCOPE_VIOLATION', `${label} targets a protected path: ${relative}`);
  }
  return relative;
}

function parseStatus(output: string): StatusEntry[] {
  if (output.length === 0) return [];
  const tokens = output.split('\u0000');
  const entries: StatusEntry[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.length === 0) continue;
    if (token.length < 4 || token[2] !== ' ') {
      fail('INTEGRATION.GIT_UNAVAILABLE', `unexpected porcelain status record: ${JSON.stringify(token)}`);
    }
    const status = token.slice(0, 2);
    const firstPath = token.slice(3);
    const paths: string[] = [firstPath];
    if (status.includes('R') || status.includes('C')) {
      const secondPath = tokens[index + 1];
      if (secondPath === undefined || secondPath.length === 0) {
        fail('INTEGRATION.GIT_UNAVAILABLE', `rename/copy status record has no destination: ${JSON.stringify(token)}`);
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

function requirePaths(root: string, paths: readonly string[] | undefined): string[] {
  if (paths === undefined || paths.length === 0) {
    fail('INTEGRATION.REQUEST_INVALID', 'integration requires a non-empty paths array');
  }
  const values = paths.map((value, index) => relativePath(root, value, `paths[${index}]`));
  if (new Set(values).size !== values.length) {
    fail('INTEGRATION.REQUEST_INVALID', 'paths contains duplicate entries');
  }
  return values.sort();
}

function assertBranch(root: string, expected: string): void {
  const current = runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], 'INTEGRATION.GIT_UNAVAILABLE').trim();
  if (current !== expected) {
    fail('INTEGRATION.BRANCH_MISMATCH', `expected branch "${expected}", current branch is "${current}"`);
  }
}

/** Resolve a ref to exactly one commit (`<ref>^{commit}`); zero-write. */
function resolveCommit(root: string, ref: string, code: IntegrationErrorCode): string {
  const sha = runGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], code)
    .trim();
  if (sha.length === 0 || !SHA_RE.test(sha)) {
    fail(code, `cannot resolve "${ref}" to exactly one commit`);
  }
  return sha;
}

/** True when `ancestor` is an ancestor of `commit` (or equal). */
function isAncestor(root: string, ancestor: string, commit: string): boolean {
  return gitExit(root, ['merge-base', '--is-ancestor', ancestor, commit]) === 0;
}

/** Exact changed-path set of the candidate patch (`base..candidate`), --no-renames deterministic. */
function patchChangedPaths(root: string, base: string, candidate: string): string[] {
  const output = runGit(
    root,
    ['diff-tree', '-r', '--name-only', '--no-renames', '--no-commit-id', '-z', base, candidate],
    'INTEGRATION.GIT_UNAVAILABLE',
  );
  return output.split('\u0000').filter((entry) => entry.length > 0);
}

function stagedPaths(root: string): string[] {
  const output = runGit(
    root,
    ['diff', '--cached', '--name-only', '-z', '--no-renames', '--'],
    'INTEGRATION.GIT_UNAVAILABLE',
  );
  return output.split('\u0000').filter((entry) => entry.length > 0);
}

function committedPaths(root: string, commitSha: string): string[] {
  const output = runGit(
    root,
    ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', '--no-renames', commitSha, '--'],
    'INTEGRATION.POST_COMMIT_INVALID',
  );
  return output.split('\u0000').filter((entry) => entry.length > 0);
}

function assertExactSet(actual: readonly string[], expected: readonly string[], code: IntegrationErrorCode, what: string): void {
  const wanted = [...new Set(expected)].sort();
  const got = [...new Set(actual)].sort();
  if (wanted.length !== got.length || wanted.some((value, index) => value !== got[index])) {
    fail(code, `${what} set mismatch (expected=${wanted.join(',')} actual=${got.join(',')})`);
  }
}

/** One independently judgeable shape finding of the Integration request. */
export interface IntegrationRequestShapeFinding {
  readonly code: IntegrationErrorCode;
  readonly message: string;
}

/**
 * (S94-E-T01 / PO-S94-E-01, round-3 CV) `skipFields`: the request fields the
 * CALLER's request-root layer already refused. A skipped field has exactly ONE
 * owner (that layer), so this collector does not judge it again — its value is
 * not the caller's value any more. Omitted by `applyIntegration` (the
 * transaction's own first-fail projection is unchanged).
 */
export interface IntegrationRequestShapeOptions {
  readonly skipFields?: ReadonlySet<string>;
}

/**
 * (S94-E-T01 / PO-S94-E-01; contracts §1.1「同一对象报全」) The Integration
 * request's OWN pre-read shape, COLLECT-ALL, in the pre-patch judgement order:
 * the closed static fields, the declared paths (the same owner normalization the
 * transaction uses) and the mode / target consistency rules. Every judgement
 * that needs the real repository (branch / head / candidate resolution, the
 * maintenance tuple and its physical quarantine) keeps its own position inside
 * `applyIntegration` — those can only be decided under the transaction.
 */
export function collectIntegrationRequestShapeFindings(
  root: string,
  request: IntegrationRequest,
  options: IntegrationRequestShapeOptions = {},
): readonly IntegrationRequestShapeFinding[] {
  const findings: IntegrationRequestShapeFinding[] = [];
  const push = (message: string): void => {
    findings.push({ code: 'INTEGRATION.REQUEST_INVALID', message });
  };
  // (S94-E-T01 / PO-S94-E-01, round-3 CV) ONE owner per request field: a field
  // the CALLER's request-root layer already refused (its own type / enum /
  // requiredness finding) is not judged here again — the value is not the
  // caller's value any more, so the owner's rules cannot be applied to it.
  // `applyIntegration` passes no options (the transaction keeps its own
  // first-fail projection byte for byte).
  const skip = options.skipFields ?? new Set<string>();
  if (!skip.has('stage') && !STAGE_RE.test(request.stage)) push(`stage must match /^S\\d+$/, received "${request.stage}"`);
  if (!skip.has('slice') && !SLICE_RE.test(request.slice)) push(`slice must be a canonical identifier, received "${request.slice}"`);
  if (!skip.has('expected_head') && !SHA_RE.test(request.expected_head)) push('expected_head must be a full lowercase Git SHA');
  if (!skip.has('expected_branch') && (request.expected_branch === undefined || request.expected_branch.length === 0)) {
    push('expected_branch must be a non-empty branch name');
  }
  if (!skip.has('candidate_ref') && (request.candidate_ref === undefined || request.candidate_ref.length === 0)) {
    push('candidate_ref must be a non-empty Git ref');
  }
  if (
    !skip.has('candidate_base_ref') &&
    (request.candidate_base_ref === undefined || request.candidate_base_ref.length === 0)
  ) {
    push('candidate_base_ref must be a non-empty Git ref');
  }
  // The declared-path layer is the SAME owner normalization (`requirePaths`)
  // the transaction runs; its first refusal is one finding (it has no second
  // rule of its own).
  if (!skip.has('paths')) {
    try {
      requirePaths(root, request.paths);
    } catch (error) {
      if (!(error instanceof IntegrationError)) throw error;
      findings.push({ code: error.code, message: error.message });
    }
  }
  // The mode and everything derived from it: without a legal `execution_mode`
  // (or when the root layer refused it) neither the consistency rules nor the
  // requiredness of a mode-specific field are judgeable — never guessed.
  const mode = request.execution_mode ?? 'NORMAL';
  if (!skip.has('execution_mode')) {
    if (mode !== 'NORMAL' && mode !== 'MES_MAINTENANCE') {
      push(`execution_mode must be one of NORMAL | MES_MAINTENANCE, received ${JSON.stringify(mode)}`);
    } else {
      const expectedWorktree = request.expected_worktree ?? '.';
      // maintenance_binding is MES_MAINTENANCE-only: present under NORMAL is a
      // closed-schema violation (zero-write).
      if (mode !== 'MES_MAINTENANCE' && request.maintenance_binding !== undefined && !skip.has('maintenance_binding')) {
        push('maintenance_binding is only valid under execution_mode MES_MAINTENANCE');
      }
      if (!skip.has('expected_worktree')) {
        if (mode === 'NORMAL') {
          if (expectedWorktree !== '.') {
            push(
              `expected_worktree belongs to ${INTEGRATION_EXPECTED_WORKTREE_TARGETS.NORMAL.diagnostic_label} under NORMAL integration and must be "." — received ${JSON.stringify(expectedWorktree)}`,
            );
          }
        } else if (expectedWorktree === '.') {
          push(
            `expected_worktree belongs to ${INTEGRATION_EXPECTED_WORKTREE_TARGETS.MES_MAINTENANCE.diagnostic_label} under ${mode} integration and must not be "." — received ${JSON.stringify(expectedWorktree)}`,
          );
        }
      }
      if (mode === 'MES_MAINTENANCE' && request.maintenance_binding === undefined && !skip.has('maintenance_binding')) {
        push('MES_MAINTENANCE integration requires a maintenance_binding (frozen/forensic/audit exact tuple)');
      }
    }
  }
  return findings;
}
/**
 * Apply one deterministic Integration transaction. The caller (Brain/Host)
 * owns the ready judgment (CV `PASS` + durable candidate ref); this function
 * owns only the mechanical Git transaction and returns the structured Git
 * facts. It never deletes the candidate ref.
 */
export function applyIntegration(root: string, request: IntegrationRequest): IntegrationResult {
  // (S94-E-T01 / PO-S94-E-01) The request's OWN static shape and its
  // mode / target consistency come from the ONE collector below — the same
  // source the common rejection assembly reads. Its first finding is the
  // pre-patch refusal (byte for byte); every judgement that needs the real
  // repository keeps its position after this point.
  const shapeFindings = collectIntegrationRequestShapeFindings(root, request);
  if (shapeFindings.length > 0) fail(shapeFindings[0].code, shapeFindings[0].message);
  const declared = requirePaths(root, request.paths);

  // ---- 1. Mode / target resolution + canonical Git facts / prechecks
  //         (zero-write; any failure before the staged apply leaves
  //         HEAD/index/worktree byte-identical) ----
  const mode = request.execution_mode ?? 'NORMAL';
  const expectedWorktree = request.expected_worktree ?? '.';
  // maintenance_binding / target consistency are part of the collector above:
  // only the judgements that need the real repository remain here.
  if (mode === 'MES_MAINTENANCE') {
      try {
        verifyMaintenanceBindingTuple(root, request.maintenance_binding);
      } catch (error) {
        if (error instanceof MaintenanceSeamError) {
          fail('INTEGRATION.REQUEST_INVALID', `maintenance_binding is not exact (${error.code}): ${error.reason}`);
        }
        throw error;
      }
      // Physical quarantine is the shared predicate (maintenance-seam.ts):
      // the MES_MAINTENANCE Integration must fail BEFORE any candidate
      // apply/stage/commit when `.proofloop/mes` is writable (e.g. mode
      // 0755) — refs/digests/count exactness alone is not enough.
      try {
        verifyMaintenanceQuarantine(root);
      } catch (error) {
        if (error instanceof MaintenanceSeamError) {
          fail('INTEGRATION.QUARANTINE_VIOLATED', `maintenance physical quarantine is not in place (${error.code}): ${error.reason} — no Git write`);
        }
        throw error;
      }
  }

  const gitRoot = (() => {
    try {
      return resolveGitRoot(root);
    } catch (error) {
      fail('INTEGRATION.GIT_UNAVAILABLE', `canonical Git project root is unavailable: ${errorText(error)}`);
    }
  })();
  // The transaction runs IN the mode-specific target worktree (its own
  // HEAD/index/worktree): NORMAL = the current Stage worktree (== git root);
  // MES_MAINTENANCE = the root-bound isolated evidence
  // worktree. The candidate refs live in the same repository (shared object
  // store), so ref resolution / ancestry / patch diff are worktree-agnostic.
  let target = gitRoot;
  if (mode !== 'NORMAL') {
    const resolvedTarget = canonicalPathWithinRoot(root, expectedWorktree);
    if (resolvedTarget === null) {
      fail('INTEGRATION.SCOPE_VIOLATION', `expected_worktree escapes the project root: ${expectedWorktree}`);
    }
    try {
      target = resolveGitRoot(resolvedTarget);
    } catch (error) {
      fail('INTEGRATION.GIT_UNAVAILABLE', `expected_worktree is not a git worktree: ${errorText(error)}`);
    }
  }

  // MES_MAINTENANCE Integration may only target the maintenance lane's
  // isolated evidence worktree: the protected main / S06-C / S06-D worktrees
  // are rejected HERE — before any Git write — while the expected_branch
  // exact check below and the NORMAL behavior stay unchanged.
  if (mode === 'MES_MAINTENANCE') {
    let targetIdentity: string;
    try {
      targetIdentity = rootRelativeWorktreeIdentity(target, target);
    } catch (error) {
      fail('INTEGRATION.GIT_UNAVAILABLE', `cannot resolve the target worktree identity: ${errorText(error)}`);
    }
    if (MAINTENANCE_PROTECTED_WORKTREES.has(targetIdentity)) {
      fail(
        'INTEGRATION.SCOPE_VIOLATION',
        `maintenance integration must not target the protected worktree "${targetIdentity}" (main / S06-C / S06-D are zero-write during the S06 hard-freeze → no Git write)`,
      );
    }
  }

  const preIntegrationHead = (() => {
    try {
      return readGitHead(target);
    } catch (error) {
      fail('INTEGRATION.GIT_UNAVAILABLE', `current Git HEAD is unavailable: ${errorText(error)}`);
    }
  })();
  if (mode === 'NORMAL') {
    assertBranch(target, request.expected_branch);
  } else {
    // Evidence worktrees are detached: the actual branch identity of a
    // detached HEAD is the literal `HEAD`. The EXACT expected branch
    // identity is checked BEFORE any Git write — a NOT-HEAD
    // expected_branch on a detached target (or a branch target when
    // expected_branch is HEAD) is a typed zero-write mismatch.
    const actualBranch = readBranchIdentity(target);
    if (actualBranch !== request.expected_branch) {
      fail('INTEGRATION.BRANCH_MISMATCH', `expected branch identity "${request.expected_branch}", current identity is "${actualBranch}"`);
    }
  }
  if (request.expected_head !== preIntegrationHead) {
    fail(
      'INTEGRATION.HEAD_MISMATCH',
      `expected_head "${request.expected_head}" does not match current HEAD "${preIntegrationHead}"`,
    );
  }
  // Integration targets the mode-specific worktree with NO other-Slice
  // tolerance scope: the index must be empty and the worktree fully clean.
  const before = parseStatus(
    runGit(target, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], 'INTEGRATION.GIT_UNAVAILABLE'),
  );
  if (hasStagedIndex(before)) {
    fail('INTEGRATION.INDEX_NOT_EMPTY', 'integration requires an initially empty Git index');
  }
  if (before.length > 0) {
    const dirty = statusPaths(before).map((value, index) =>
      relativePath(gitRoot, value, `Git changed path[${index}]`),
    );
    fail('INTEGRATION.DIRTY_WORKTREE', `integration requires a clean worktree; dirty path(s): ${dirty.join(', ')}`);
  }

  // ---- 2. Candidate shape (zero-write) ----
  const candidateSha = resolveCommit(target, request.candidate_ref, 'INTEGRATION.CANDIDATE_REF_INVALID');
  const candidateBaseSha = resolveCommit(target, request.candidate_base_ref, 'INTEGRATION.CANDIDATE_BASE_INVALID');
  if (!isAncestor(target, candidateBaseSha, candidateSha)) {
    fail(
      'INTEGRATION.CANDIDATE_BASE_INVALID',
      `candidate_base_ref "${request.candidate_base_ref}" is not an ancestor of candidate_ref "${request.candidate_ref}"`,
    );
  }

  // ---- 3. Base relationship (stale-base allowed, zero-write) ----
  if (!isAncestor(target, candidateBaseSha, preIntegrationHead)) {
    fail(
      'INTEGRATION.BASE_NOT_ANCESTOR',
      `candidate_base_ref "${request.candidate_base_ref}" is not an ancestor of the current Stage HEAD`,
    );
  }

  // ---- 4. Scope & protected paths (zero-write) ----
  const patchPaths = patchChangedPaths(target, candidateBaseSha, candidateSha);
  if (patchPaths.length === 0) {
    fail('INTEGRATION.SCOPE_VIOLATION', 'candidate patch has no changed paths');
  }
  const patchCanonical = patchPaths.map((value, index) =>
    relativePath(gitRoot, value, `candidate changed path[${index}]`),
  );
  assertExactSet(patchCanonical, declared, 'INTEGRATION.SCOPE_VIOLATION', 'candidate changed-path/declared-path');

  // ---- 5. diff check on the candidate patch (zero-write) ----
  runGit(target, ['diff', '--check', candidateBaseSha, candidateSha], 'INTEGRATION.DIFF_INVALID');

  // ---- 6. Conflict precheck: three-way application onto the current HEAD
  // tree. `git merge-tree --write-tree` computes the merge (exit 1 on a
  // GENUINE conflict) WITHOUT touching HEAD/index/worktree; the current Stage
  // worktree stays byte-identical on failure. Only Git's OWN numeric conflict
  // exit (1) authorizes the conflict branch: a read failure (exit 128 etc.) AND
  // a child that never exited itself (signal death / spawn ENOENT / ENOBUFS,
  // `status: undefined`) are typed Git read failures, so neither can ever be
  // replayed as a real conflict. ----
  //
  // `--no-messages`, NEVER `--quiet`: Git 2.55.0's `--quiet` lets a CLEAN
  // recursive subtree merge that sorts AFTER the conflict AND is changed on BOTH
  // sides overwrite the recorded conflict status and exit 0 — which skipped this
  // branch and let `git apply --3way --index` half-apply the conflicting patch.
  // `--no-messages` keeps the exit code authoritative; stdout is never parsed.
  const conflictCheck = runGitOutcome(target, [
    'merge-tree',
    '--no-messages',
    '--write-tree',
    '--merge-base',
    candidateBaseSha,
    preIntegrationHead,
    candidateSha,
  ]);
  if (conflictCheck.status === 1) {
    fail(
      'INTEGRATION.CONFLICT',
      'candidate patch conflicts with the current Stage HEAD (three-way precheck failed); no Git write was performed',
      {
        stage: request.stage,
        slice: request.slice,
        execution_mode: mode,
        expected_worktree: expectedWorktree,
        expected_head: preIntegrationHead,
        candidate_ref: request.candidate_ref,
        candidate_sha: candidateSha,
        candidate_base_ref: request.candidate_base_ref,
        base_sha: candidateBaseSha,
        changed_files: [...patchCanonical].sort(),
      },
    );
  }
  if (conflictCheck.status !== 0) {
    // (CV CE-1 bounded repair) A child that never exited (signal death / spawn
    // failure) has NO numeric status — it is a Git read failure, never a
    // conflict. Folding it into "exit 1" let a dead child authorize recovery.
    const cause =
      conflictCheck.status === undefined
        ? `the git child did not exit itself${
            conflictCheck.signal !== undefined ? ` (killed by signal ${conflictCheck.signal})` : ''
          }${conflictCheck.stderr.length > 0 ? `: ${conflictCheck.stderr}` : ''}`
        : `exit status ${conflictCheck.status} (${conflictCheck.stderr})`;
    fail(
      'INTEGRATION.GIT_UNAVAILABLE',
      `git merge-tree could not decide the three-way application — ${cause}; a Git read/spawn failure is never a conflict, no Git write was performed`,
    );
  }

  // ---- 7. Deterministic single staged apply + commit ----
  const patch = runGit(
    target,
    ['diff', '--full-index', '--binary', '--no-renames', candidateBaseSha, candidateSha],
    'INTEGRATION.GIT_UNAVAILABLE',
  );
  runGitInput(target, ['apply', '--3way', '--index'], patch, 'INTEGRATION.COMMIT_FAILED');
  // Re-verify the staged set equals the declared paths and diff --check
  // passes before the canonical integration commit. Failures here are
  // post-staging: the factual partial staged state is preserved, never reset.
  const staged = stagedPaths(target).map((value, index) =>
    relativePath(gitRoot, value, `staged path[${index}]`),
  );
  assertExactSet(staged, declared, 'INTEGRATION.COMMIT_FAILED', 'staged/declared-path');
  runGit(target, ['diff', '--cached', '--check', '--'], 'INTEGRATION.COMMIT_FAILED');
  const message = `integration: ${request.stage}-${request.slice}`;
  runGit(target, ['commit', '-m', message], 'INTEGRATION.COMMIT_FAILED');

  // ---- 8. Post-commit verification (keep written facts for Brain recheck) ----
  let commitSha: string;
  try {
    commitSha = readGitHead(target);
  } catch (error) {
    fail('INTEGRATION.POST_COMMIT_INVALID', `committed HEAD is unavailable: ${errorText(error)}`);
  }
  if (mode === 'NORMAL') {
    assertBranch(target, request.expected_branch);
  } else if (readBranchIdentity(target) !== request.expected_branch) {
    fail('INTEGRATION.POST_COMMIT_INVALID', 'post-commit branch identity drifted from the expected branch identity');
  }
  const committed = committedPaths(target, commitSha);
  if (committed.length === 0 || committed.some(isProtectedPath)) {
    fail('INTEGRATION.POST_COMMIT_INVALID', 'commit changed-file set is empty or contains a protected path');
  }
  assertExactSet(committed, declared, 'INTEGRATION.POST_COMMIT_INVALID', 'committed changed-file/declared-path');
  const after = parseStatus(
    runGit(target, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], 'INTEGRATION.POST_COMMIT_INVALID'),
  );
  if (hasStagedIndex(after) || after.length > 0) {
    const dirty = statusPaths(after);
    fail('INTEGRATION.POST_COMMIT_INVALID', `integration did not produce a clean post-state; dirty path(s): ${dirty.join(', ')}`);
  }
  runGit(target, ['diff', '--check', '--'], 'INTEGRATION.POST_COMMIT_INVALID');
  // Candidate traceability: the transaction never deletes the candidate ref.
  resolveCommit(target, request.candidate_ref, 'INTEGRATION.POST_COMMIT_INVALID');
  resolveCommit(target, request.candidate_base_ref, 'INTEGRATION.POST_COMMIT_INVALID');

  return {
    execution_mode: mode,
    expected_worktree: expectedWorktree,
    pre_integration_head: preIntegrationHead,
    commit_sha: commitSha,
    commit_message: message,
    changed_files: committed,
    candidate_ref: request.candidate_ref,
    candidate_base_ref: request.candidate_base_ref,
    dirty_after: [],
  };
}

// ---------------------------------------------------------------------------
// Read-only recheck seams (S21-D-T02 / PO-S21-D-07 / PO-S21-D-08 / PO-S21-D-10)
// ---------------------------------------------------------------------------

/** Read-only evidence of ONE resolvable commit (never mutates any tree/ref). */
export interface CommitEvidence {
  readonly commit: string;
  readonly tree: string;
  readonly parents: readonly string[];
  /** First-parent subject line, exactly as Git stores it. */
  readonly message: string;
  /** Changed paths against the first parent (`diff-tree --name-only`). */
  readonly changed_files: readonly string[];
}

/**
 * Resolve `ref` to exactly one commit and read its mechanical identity.
 *
 * Unresolvable refs / unreadable objects are typed `IntegrationError`s — the
 * caller turns them into a typed no-write. Nothing is written.
 */
export function readCommitEvidence(root: string, ref: string): CommitEvidence {
  const commit = resolveCommit(root, ref, 'INTEGRATION.CANDIDATE_REF_INVALID');
  const tree = runGit(root, ['rev-parse', `${commit}^{tree}`], 'INTEGRATION.GIT_UNAVAILABLE').trim();
  const parents = runGit(root, ['rev-list', '--parents', '-n', '1', commit], 'INTEGRATION.GIT_UNAVAILABLE')
    .trim()
    .split(/\s+/)
    .slice(1);
  const message = runGit(root, ['log', '-1', '--format=%s', commit], 'INTEGRATION.GIT_UNAVAILABLE');
  const changedFiles = parents.length === 0 ? [] : patchChangedPaths(root, parents[0], commit);
  return { commit, tree, parents, message, changed_files: changedFiles };
}

/**
 * Replay `base_commit..candidate_ref` onto the `base_commit` tree inside an
 * ISOLATED temporary index and return the resulting tree object.
 *
 * This is the content-level equivalence oracle of the integration gate: the
 * recorded patch must reproduce the integration commit's tree exactly. It
 * never touches the real index, the worktree or any ref (only objects + a
 * temp `GIT_INDEX_FILE`).
 */
export function recomputeAppliedTree(
  root: string,
  request: { readonly base_commit: string; readonly candidate_ref: string },
): string {
  const base = resolveCommit(root, request.base_commit, 'INTEGRATION.CANDIDATE_BASE_INVALID');
  const candidate = resolveCommit(root, request.candidate_ref, 'INTEGRATION.CANDIDATE_REF_INVALID');
  const patch = runGit(root, ['diff', '--binary', '--no-renames', base, candidate], 'INTEGRATION.DIFF_INVALID');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-integration-recheck-'));
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: path.join(tempRoot, 'index') };
  const readOnly = (args: readonly string[], code: IntegrationErrorCode, input?: string): string => {
    try {
      return execFileSync('git', [...args], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        maxBuffer: GIT_OUTPUT_MAX_BYTES,
        env,
        ...(input === undefined ? {} : { input }),
      });
    } catch (error) {
      fail(code, gitFailureText(args, error));
    }
  };
  try {
    readOnly(['read-tree', base], 'INTEGRATION.GIT_UNAVAILABLE');
    readOnly(['apply', '--cached', '--allow-empty', '-'], 'INTEGRATION.DIFF_INVALID', patch);
    return readOnly(['write-tree'], 'INTEGRATION.GIT_UNAVAILABLE').trim();
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

/**
 * The mechanical presence of a root-relative lane worktree, as THREE states.
 *
 * FR-006 / `tech-spec/contracts.md#/entities/cleanup-worktree-readability-gate-contract`
 * (§4.5): the cleanup gate must tell "definitely absent" apart from "cannot be
 * determined". `unreadable` carries the FAILING INPUT and the REASON so the
 * consuming gate can report both in its typed no-write; it is never folded into
 * `absent`.
 */
export type GitWorktreePresence =
  | { readonly state: 'present' }
  | { readonly state: 'absent' }
  | { readonly state: 'unreadable'; readonly input: string; readonly reason: string };

/**
 * Whether a root-relative path is currently a registered Git worktree.
 *
 * Read-only: it asks Git for the worktree list. A removed / closed lane
 * worktree therefore reports `absent`, which is what the cleanup gate requires.
 * A path that cannot be resolved inside the project root, a failing
 * `git worktree list`, and an output that carries no readable `worktree`
 * record are all `unreadable` (never `absent`).
 */
export function readGitWorktreePresence(root: string, worktreeRef: string): GitWorktreePresence {
  const input = `canonical root-relative worktree path ${JSON.stringify(worktreeRef)} under ${JSON.stringify(root)}`;
  const target = canonicalPathWithinRoot(root, worktreeRef);
  if (target === null) {
    return {
      state: 'unreadable',
      input,
      reason: 'path resolution failed (the path escapes the project root trust boundary, or a component is unreadable)',
    };
  }
  const listInput = `git worktree list --porcelain in ${JSON.stringify(root)}`;
  let list: string;
  try {
    list = runGit(root, ['worktree', 'list', '--porcelain'], 'INTEGRATION.GIT_UNAVAILABLE');
  } catch (error) {
    const reason = error instanceof IntegrationError ? `${error.code}: ${error.message}` : errorText(error);
    return { state: 'unreadable', input: listInput, reason };
  }
  const normalized = path.resolve(target);
  const entries: string[] = [];
  for (const line of list.split('\n')) {
    if (!line.startsWith('worktree ')) continue;
    const entry = line.slice('worktree '.length).trim();
    if (entry.length === 0) {
      return { state: 'unreadable', input: listInput, reason: `the output carries an empty "worktree" record (${JSON.stringify(line)})` };
    }
    entries.push(path.resolve(entry));
  }
  if (entries.length === 0) {
    return {
      state: 'unreadable',
      input: listInput,
      reason: `the output carries no readable "worktree" record (${JSON.stringify(list.slice(0, 200))})`,
    };
  }
  return entries.includes(normalized) ? { state: 'present' } : { state: 'absent' };
}
