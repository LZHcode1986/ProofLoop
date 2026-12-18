/**
 * Deterministic Git worktree lifecycle primitives for Slice lanes and
 * Prototype lanes.
 *
 * This module owns the mechanical worktree seam only.  Brain owns the Slice
 * lifecycle and candidate-ref decisions; the seam creates/removes/list worktrees
 * and reports the Git facts needed by those decisions.  It never commits,
 * merges, resets, stashes, or deletes candidate refs.
 *
 * The managed paths are deliberately fixed and root-bound:
 *   <trust-root>/.proofloop/worktrees/<stage>-<slice>            (Slice lane)
 *   <trust-root>/.proofloop/worktrees/prototype-<hard-part-id>   (Prototype lane,
 *                                                                 branch `prototype/<hard-part-id>`)
 *
 * `.proofloop/worktrees/**` is a protected runtime-output tree for boundary and
 * integration purposes, but is the canonical destination for this mechanical
 * worktree operation itself.
 *
 * Dependency provisioning (S22-C-T01): when the project HAS an installed
 * `node_modules`, a created lane gets its own `node_modules` whose entries are
 * links INTO the canonical install (share, never copy) and whose `@proofloop`
 * scope points at the LANE's own `packages/*` — so the lane can build and load
 * its own workspace artifacts instead of silently resolving canonical ones.
 * A project without an installed dependency tree keeps the plain Git creation
 * semantics: no implicit `npm install`, no copied `dist`, no broken link.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { canonicalPathWithinRoot, isWithinRoot } from './path-guard';
import { resolveGitRoot } from './git-source';
import { isCanonicalRootRelativeRef } from './canonical';

export interface GitWorktreeRequest {
  /** Canonical Stage id (for example `S03`). */
  readonly stage?: string;
  /** Canonical Slice id/token (for example `S03-E` or `E`). */
  readonly slice?: string;
  /** Canonical Hard Part identity for a Prototype lane (for example `HP-014`). */
  readonly hard_part_id?: string;
  /** Accepted Git ref from which the lane is created (Slice: detached; Prototype: pinned branch). */
  readonly base_ref?: string;
  /** Compatibility spelling for callers using the Stage/Slice object vocabulary. */
  readonly stage_id?: string;
  readonly slice_id?: string;
  /** Compatibility spelling for a Git ref supplied by an adapter. */
  readonly baseRef?: string;
}

export interface GitWorktreeEntry {
  /** Canonical absolute worktree path. */
  readonly path: string;
  /** Canonical path relative to the trust root; the main worktree is `""`. */
  readonly relative_path: string;
  /** Resolved HEAD of this worktree. */
  readonly head: string;
  /** Branch name, or null for a detached worktree. */
  readonly branch: string | null;
  /** True when this worktree has no attached branch. */
  readonly detached: boolean;
  /** Whether Git reports the worktree as locked. */
  readonly locked: boolean;
  /** Whether Git reports stale/prunable administrative metadata. */
  readonly prunable: boolean;
}

export interface GitWorktreeCreateResult extends GitWorktreeEntry {
  readonly stage: string;
  readonly slice: string;
  /** Resolved commit SHA used as the worktree's creation base. */
  readonly base_ref: string;
}

export interface GitWorktreePrototypeCreateResult extends GitWorktreeEntry {
  readonly kind: 'prototype';
  readonly hard_part_id: string;
  /** The pinned Prototype branch created with the lane (`prototype/<hard-part-id>`). */
  readonly branch: string;
  /** Resolved commit SHA used as the worktree's creation base. */
  readonly base_ref: string;
}

/** Create result of either lane. The public overloads below discriminate the
 * Slice vs Prototype surface, so callers never need a discriminator check. */
type GitWorktreeCreateResultUnion =
  | GitWorktreeCreateResult
  | GitWorktreePrototypeCreateResult;

export interface GitWorktreeRemoveResult {
  readonly stage: string;
  readonly slice: string;
  readonly path: string;
  readonly relative_path: string;
  readonly removed: true;
  /** Remaining worktrees after removal/prune validation. */
  readonly worktrees: readonly GitWorktreeEntry[];
}

export interface GitWorktreePrototypeRemoveResult {
  readonly kind: 'prototype';
  readonly hard_part_id: string;
  /** The Prototype branch the removed lane was checked out on (`prototype/<hard-part-id>`); never deleted. */
  readonly branch: string;
  readonly path: string;
  readonly relative_path: string;
  readonly removed: true;
  /** Remaining worktrees after removal/prune validation. */
  readonly worktrees: readonly GitWorktreeEntry[];
}

/** Remove result of either lane (implementation union). */
type GitWorktreeRemoveResultUnion =
  | GitWorktreeRemoveResult
  | GitWorktreePrototypeRemoveResult;
export type GitWorktreeErrorCode =
  | 'WORKTREE.REQUEST_INVALID'
  | 'WORKTREE.GIT_UNAVAILABLE'
  | 'WORKTREE.BASE_REF_INVALID'
  | 'WORKTREE.PATH_INVALID'
  | 'WORKTREE.PATH_OCCUPIED'
  | 'WORKTREE.BRANCH_OCCUPIED'
  | 'WORKTREE.CREATE_FAILED'
  | 'WORKTREE.REMOVE_FAILED'
  | 'WORKTREE.LIST_FAILED'
  | 'WORKTREE.POST_CREATE_INVALID'
  | 'WORKTREE.INDEX_NOT_EMPTY'
  | 'WORKTREE.DIRTY_WORKTREE'
  // (S95-C-T01 / PO-S95-C-02, PO-S95-C-03) the same-lane controlled rebuild of
  // ONE conflicting candidate: an unverifiable request/state, Git's own
  // unresolved conflict inside the lane, an empty increment and a real Git
  // failure keep their own typed outcome (never a fake "rebuilt" claim).
  | 'WORKTREE.REBUILD_INVALID'
  | 'WORKTREE.REBUILD_STATE_MISMATCH'
  | 'WORKTREE.REBUILD_CONFLICT'
  | 'WORKTREE.REBUILD_EMPTY'
  | 'WORKTREE.REBUILD_FAILED'
  // (F7) The durable-side precondition of a Slice-lane `worktree remove`: the
  // lane's currentness cannot be proven from the durable MES relation (an
  // old-generation / unprovable Work attempt), so the canonical lane worktree is
  // never removed on its behalf. It is a request/authorization refusal, not a
  // Git failure, so it never reuses `WORKTREE.REMOVE_FAILED`.
  | 'WORKTREE.REMOVE_INVALID';

export class GitWorktreeError extends Error {
  public readonly code: GitWorktreeErrorCode;
  /**
   * (S95-C-T01 / PO-S95-C-02) The conflicted paths Git itself reported inside
   * the lane, carried on the `WORKTREE.REBUILD_CONFLICT` outcome of ONE
   * controlled same-lane rebuild. It is the ONLY structured handback added: the
   * caller resolves exactly these paths and nothing else.
   */
  public readonly conflicted_paths?: readonly string[];

  constructor(code: GitWorktreeErrorCode, message: string, conflictedPaths?: readonly string[]) {
    super(message);
    this.name = 'GitWorktreeError';
    this.code = code;
    if (conflictedPaths !== undefined) this.conflicted_paths = conflictedPaths;
    Object.setPrototypeOf(this, GitWorktreeError.prototype);
  }
}

const STAGE_RE = /^S\d+$/;
const SLICE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** Canonical Hard Part identity (`HP-<digits>`, for example `HP-014`). */
const HARD_PART_RE = /^HP-\d+$/;
const SHA_RE = /^[a-f0-9]{40}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/@-]*$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const WORKTREE_PREFIX = '.proofloop/worktrees';
/** Dependency tree directory shared INTO a lane (never copied, never moved). */
const LANE_MODULES_DIRNAME = 'node_modules';
/** The local workspace scope whose packages must resolve to the LANE itself. */
const WORKSPACE_SCOPE = '@proofloop';
/**
 * Control characters rejected by the canonical worktree identity predicate —
 * byte-identical set to the former `successor-barrier.hasControlCharacter`
 * (C0, DEL, U+2028/U+2029).
 */
function hasWorktreeControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}

/**
 * SINGLE-SOURCE canonical worktree identity predicate for the `worktree`
 * semantic field (`git_basis.worktree` / `gitBasis.worktree` /
 * `integratedBasis.worktree`) across every Runtime surface: `.` (the repo
 * root / main worktree) or a canonical root-relative path that is never the
 * reserved `.git` / `.proofloop` directory itself (their subpaths — e.g. real
 * lane worktrees under `.proofloop/worktrees/...` — remain legal).
 *
 * Behavior is byte-identical to the former
 * `execute/successor-barrier.ts isCanonicalWorktreePath`; no module defines a
 * second rule for this field (envelope entry side, lane binding checks and
 * the successor barrier all consume THIS predicate).
 */
export function isCanonicalWorktreeIdentity(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || hasWorktreeControlCharacter(value)) return false;
  if (value === '.') return true;
  if (!isCanonicalRootRelativeRef(value)) return false;
  return value !== '.git' && value !== '.proofloop';
}

function fail(code: GitWorktreeErrorCode, message: string): never {
  throw new GitWorktreeError(code, message);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGit(root: string, args: readonly string[], code: GitWorktreeErrorCode): string {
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

/** Worktree creation never hides dirty main-worktree state. */
function assertMainWorktreeClean(root: string): void {
  const output = runGit(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], 'WORKTREE.GIT_UNAVAILABLE');
  const entries = output.split('\u0000').filter((entry) => entry.length > 0);
  if (entries.length === 0) return;
  const hasStaged = entries.some((entry) => entry.length >= 2 && entry[0] !== ' ' && entry[0] !== '?');
  if (hasStaged) {
    fail('WORKTREE.INDEX_NOT_EMPTY', 'worktree creation requires an initially empty Git index');
  }
  fail('WORKTREE.DIRTY_WORKTREE', `worktree creation requires a clean main worktree; dirty path(s): ${entries.map((entry) => entry.slice(3)).join(', ')}`);
}

type WorktreeIdentity =
  | { readonly kind: 'slice'; readonly stage: string; readonly slice: string; readonly baseRef: string }
  | { readonly kind: 'prototype'; readonly hardPartId: string; readonly baseRef: string };

function validateBaseRef(baseRef: string): void {
  if (
    typeof baseRef !== 'string' ||
    baseRef.length === 0 ||
    CONTROL_CHARS_RE.test(baseRef) ||
    !REF_RE.test(baseRef) ||
    baseRef.includes('..') ||
    baseRef.includes('@{')
  ) {
    fail('WORKTREE.REQUEST_INVALID', 'base_ref must be a safe non-empty Git ref');
  }
}

type WorktreeLane =
  | { readonly kind: 'slice'; readonly stage: string; readonly slice: string }
  | { readonly kind: 'prototype'; readonly hardPartId: string };

/**
 * Resolve the canonical lane identity from a request.  Slice (stage/slice) and
 * Prototype (hard_part_id) identities are mutually exclusive; a mixed or
 * missing identity fails closed before any Git write.
 */
function resolveLaneIdentity(request: GitWorktreeRequest): WorktreeLane {
  if (request === null || typeof request !== 'object') {
    fail('WORKTREE.REQUEST_INVALID', 'worktree request must be an object');
  }

  const stage = request.stage ?? request.stage_id;
  const slice = request.slice ?? request.slice_id;
  const hardPartId = request.hard_part_id;
  if (request.stage !== undefined && request.stage_id !== undefined && request.stage !== request.stage_id) {
    fail('WORKTREE.REQUEST_INVALID', 'stage and stage_id must agree when both are supplied');
  }
  if (request.slice !== undefined && request.slice_id !== undefined && request.slice !== request.slice_id) {
    fail('WORKTREE.REQUEST_INVALID', 'slice and slice_id must agree when both are supplied');
  }
  if (hardPartId !== undefined && (stage !== undefined || slice !== undefined)) {
    fail('WORKTREE.REQUEST_INVALID', 'slice (stage/slice) and Prototype (hard_part_id) identities are mutually exclusive');
  }
  if (hardPartId !== undefined) {
    // Hard Part identity is a STRING. Arrays/objects/numbers/null must fail
    // typed no-write instead of being coerced by the RegExp test.
    if (typeof hardPartId !== 'string' || !HARD_PART_RE.test(hardPartId)) {
      fail('WORKTREE.REQUEST_INVALID', `hard_part_id must match /^HP-\\d+$/, received "${String(hardPartId)}"`);
    }
    return { kind: 'prototype', hardPartId };
  }
  if (typeof stage !== 'string' || !STAGE_RE.test(stage)) {
    fail('WORKTREE.REQUEST_INVALID', `stage must match /^S\\d+$/, received "${String(stage)}"`);
  }
  if (typeof slice !== 'string' || !SLICE_RE.test(slice)) {
    fail('WORKTREE.REQUEST_INVALID', `slice must be a canonical identifier, received "${String(slice)}"`);
  }
  return { kind: 'slice', stage, slice };
}

function normalizeIdentity(request: GitWorktreeRequest): WorktreeIdentity {
  const lane = resolveLaneIdentity(request);
  const baseRef = request.base_ref ?? request.baseRef;
  if (request.base_ref !== undefined && request.baseRef !== undefined && request.base_ref !== request.baseRef) {
    fail('WORKTREE.REQUEST_INVALID', 'base_ref and baseRef must agree when both are supplied');
  }
  if (lane.kind === 'prototype') {
    // Prototype lanes are created from a PINNED base ref only — no fallback
    // and no silent default to HEAD.
    if (baseRef === undefined) {
      fail('WORKTREE.REQUEST_INVALID', 'Prototype create requires an explicit pinned base_ref (no fallback to HEAD)');
    }
    validateBaseRef(baseRef);
    return { kind: 'prototype', hardPartId: lane.hardPartId, baseRef };
  }
  const sliceBaseRef = baseRef ?? 'HEAD';
  validateBaseRef(sliceBaseRef);
  return { kind: 'slice', stage: lane.stage, slice: lane.slice, baseRef: sliceBaseRef };
}

function canonicalLaneRelativePath(root: string, component: string): string {
  const relative = `${WORKTREE_PREFIX}/${component}`;
  const canonical = canonicalPathWithinRoot(root, relative);
  if (canonical === null) {
    fail('WORKTREE.PATH_INVALID', `canonical worktree path escapes the project root: ${relative}`);
  }
  // The final destination is a managed directory, never a symlink.  Check the
  // lexical entry (not only canonicalPathWithinRoot's resolved output) so an
  // inside-root symlink cannot silently redirect create/remove to another path.
  const lexicalTarget = path.join(path.resolve(root), relative);
  try {
    if (fs.lstatSync(lexicalTarget).isSymbolicLink()) {
      fail('WORKTREE.PATH_INVALID', `canonical worktree target must not be a symlink: ${relative}`);
    }
  } catch (error) {
    if (error instanceof GitWorktreeError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      fail('WORKTREE.PATH_INVALID', `cannot inspect canonical worktree target: ${errorText(error)}`);
    }
  }
  if (path.resolve(canonical) !== lexicalTarget) {
    fail('WORKTREE.PATH_INVALID', `canonical worktree path uses a symlinked ancestor: ${relative}`);
  }
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(canonical);
  const relativeResolved = path.relative(resolvedRoot, resolved).split(path.sep).join('/');
  if (
    relativeResolved.length === 0 ||
    relativeResolved === '..' ||
    relativeResolved.startsWith('../') ||
    relativeResolved === '.git' ||
    relativeResolved.startsWith('.git/')
  ) {
    fail('WORKTREE.PATH_INVALID', `canonical worktree path is outside the protected root: ${relative}`);
  }
  return relativeResolved;
}

/** Return the canonical absolute path for a lane without creating it. */
export function canonicalWorktreePath(root: string, stage: string, slice: string): string;
export function canonicalWorktreePath(root: string, request: GitWorktreeRequest): string;
export function canonicalWorktreePath(
  root: string,
  stageOrRequest: string | GitWorktreeRequest,
  sliceArgument?: string,
): string {
  if (typeof root !== 'string' || root.length === 0) {
    fail('WORKTREE.REQUEST_INVALID', 'project root must be a non-empty path');
  }
  const lane = typeof stageOrRequest === 'string'
    ? { kind: 'slice' as const, stage: stageOrRequest, slice: sliceArgument }
    : resolveLaneIdentity(stageOrRequest);
  if (lane.kind === 'slice') {
    if (typeof lane.stage !== 'string' || !STAGE_RE.test(lane.stage)) {
      fail('WORKTREE.REQUEST_INVALID', `stage must match /^S\\d+$/, received "${String(lane.stage)}"`);
    }
    if (typeof lane.slice !== 'string' || !SLICE_RE.test(lane.slice)) {
      fail('WORKTREE.REQUEST_INVALID', `slice must be a canonical identifier, received "${String(lane.slice)}"`);
    }
  }
  const rootAbsolute = path.resolve(root);
  const canonicalRoot = canonicalPathWithinRoot(rootAbsolute, '.');
  if (canonicalRoot === null) {
    fail('WORKTREE.PATH_INVALID', `project root cannot be resolved inside its trust boundary: ${root}`);
  }
  const component = lane.kind === 'slice'
    ? `${lane.stage}-${lane.slice}`
    : `prototype-${lane.hardPartId}`;
  const relative = canonicalLaneRelativePath(canonicalRoot, component);
  return path.join(canonicalRoot, relative);
}

function resolveBaseCommit(root: string, baseRef: string): string {
  let output: string;
  try {
    output = execFileSync('git', ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    fail('WORKTREE.BASE_REF_INVALID', `cannot resolve base_ref "${baseRef}": ${errorText(error)}`);
  }
  if (!SHA_RE.test(output)) {
    fail('WORKTREE.BASE_REF_INVALID', `base_ref "${baseRef}" does not resolve to exactly one commit`);
  }
  return output;
}

/**
 * True when a branch ref already exists in the common repository.
 *
 * `git show-ref --verify --quiet <ref>` exits 0 when the branch exists and
 * exactly 1 when the ref is absent (a KNOWN absent branch).  Every other
 * failure (git executable unavailable, not a repository, permission denied)
 * is an UNKNOWN query outcome and must fail closed BEFORE any worktree
 * parent/branch creation — it must never masquerade as "absent" so the
 * safety predicate silently succeeds.
 */
function branchExists(gitRoot: string, branch: string): boolean {
  try {
    execFileSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return true;
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    if (status === 1) return false;
    fail(
      'WORKTREE.GIT_UNAVAILABLE',
      `cannot verify branch "${branch}" before worktree creation: ${errorText(error)}`,
    );
  }
}

function assertTargetAvailable(target: string): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return;
    fail('WORKTREE.PATH_INVALID', `cannot inspect canonical worktree path ${target}: ${errorText(error)}`);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    fail('WORKTREE.PATH_OCCUPIED', `canonical worktree target is not an empty directory: ${target}`);
  }
  let entries: string[];
  try {
    entries = fs.readdirSync(target);
  } catch (error) {
    fail('WORKTREE.PATH_INVALID', `cannot inspect canonical worktree directory ${target}: ${errorText(error)}`);
  }
  if (entries.length > 0) {
    fail('WORKTREE.PATH_OCCUPIED', `canonical worktree target must be absent or empty: ${target}`);
  }
}

/**
 * Classify one `git worktree list` path against the trust root.
 *
 * - In-root entry: returned with canonical path + relative path.  Protected
 *   (`.git`) paths and in-root canonical violations (a lexically in-root
 *   path whose component walk escapes via a symlink / broken chain) still
 *   fail closed with `WORKTREE.PATH_INVALID` — never silenced.
 * - External entry: a path OUTSIDE the trust root that Git legitimately
 *   registers against this repository (e.g. a worktree created by another
 *   tool, like Herdr's own external lanes).  Returns `null` so the seam can
 *   tolerate it: the entry is ignored for this project's list/cleanup and
 *   never inspected, removed or rewritten (EXEC-S05-CLEANUP-WORKTREE-001).
 */
function canonicalPathFromGit(
  root: string,
  listedPath: string,
): { path: string; relative_path: string } | null {
  const candidate = path.resolve(listedPath);
  const canonical = canonicalPathWithinRoot(root, candidate);
  if (canonical !== null) {
    const relative = path.relative(root, canonical).split(path.sep).join('/');
    if (relative === '.git' || relative.startsWith('.git/')) {
      fail('WORKTREE.PATH_INVALID', `Git worktree list contains a protected path: ${relative}`);
    }
    return { path: canonical, relative_path: relative };
  }
  // Failed canonical resolution is only tolerable when the path is genuinely
  // external.  A lexically in-root path that cannot be canonically resolved
  // (symlink escape / broken chain) stays fail-closed.
  const absRoot = path.resolve(root);
  if (isWithinRoot(absRoot, candidate)) {
    fail(
      'WORKTREE.PATH_INVALID',
      `Git worktree list contains a path that fails canonical resolution inside the project root: ${listedPath}`
    );
  }
  let canonicalRoot: string;
  try {
    canonicalRoot = fs.realpathSync(absRoot);
  } catch {
    canonicalRoot = absRoot;
  }
  if (canonicalRoot !== absRoot && isWithinRoot(canonicalRoot, candidate)) {
    fail(
      'WORKTREE.PATH_INVALID',
      `Git worktree list contains a path that fails canonical resolution inside the project root: ${listedPath}`
    );
  }
  return null;
}

function parseWorktreeList(root: string, output: string): GitWorktreeEntry[] {
  const lines = output.split(/\r?\n/);
  const entries: GitWorktreeEntry[] = [];
  let current: { path?: string; head?: string; branch?: string | null; detached?: boolean; locked?: boolean; prunable?: boolean } | undefined;

  const flush = (): void => {
    if (current === undefined) return;
    if (current.path === undefined || current.head === undefined || !SHA_RE.test(current.head)) {
      fail('WORKTREE.LIST_FAILED', `Git worktree list entry is incomplete: ${JSON.stringify(current)}`);
    }
    const resolved = canonicalPathFromGit(root, current.path);
    if (resolved === null) {
      // External worktree outside the trust root: tolerated (skipped) for
      // this project's list/cleanup operations; never inspected here.
      current = undefined;
      return;
    }
    const branch = current.branch ?? null;
    entries.push({
      path: resolved.path,
      relative_path: resolved.relative_path,
      head: current.head,
      branch,
      detached: current.detached === true || branch === null,
      locked: current.locked === true,
      prunable: current.prunable === true,
    });
    current = undefined;
  };

  for (const line of lines) {
    if (line.length === 0) {
      flush();
      continue;
    }
    if (line.startsWith('worktree ')) {
      flush();
      current = { path: line.slice('worktree '.length) };
      continue;
    }
    if (current === undefined) {
      fail('WORKTREE.LIST_FAILED', `unexpected Git worktree list record: ${JSON.stringify(line)}`);
    }
    if (line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length).trim();
    } else if (line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim();
      current.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
      current.detached = false;
    } else if (line === 'detached') {
      current.branch = null;
      current.detached = true;
    } else if (line === 'locked' || line.startsWith('locked ')) {
      current.locked = true;
    } else if (line === 'prunable' || line.startsWith('prunable ')) {
      current.prunable = true;
    } else {
      fail('WORKTREE.LIST_FAILED', `unexpected Git worktree list record: ${JSON.stringify(line)}`);
    }
  }
  flush();
  return entries;
}

/**
 * List the Git worktrees rooted from the canonical project root.
 *
 * Worktrees Git registers against this repository but placed OUTSIDE the
 * trust root (external entries, e.g. created by another tool) are tolerated
 * and omitted: they never block or poison in-root list/create/remove, and
 * the seam never inspects, removes or rewrites them.
 */
export function listGitWorktrees(root: string): readonly GitWorktreeEntry[] {
  const gitRoot = (() => {
    try {
      return resolveGitRoot(root);
    } catch (error) {
      fail('WORKTREE.GIT_UNAVAILABLE', `canonical Git project root is unavailable: ${errorText(error)}`);
    }
  })();
  const output = runGit(gitRoot, ['worktree', 'list', '--porcelain'], 'WORKTREE.LIST_FAILED');
  return parseWorktreeList(gitRoot, output);
}

function lexicalEntry(abs: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(abs);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return undefined;
    fail('WORKTREE.PATH_INVALID', `cannot inspect lane dependency path ${abs}: ${errorText(error)}`);
  }
}

/** Directory-ness of an existing entry (a symlinked install dir still counts). */
function isDirectoryEntry(abs: string): boolean {
  try {
    return fs.statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Share the canonical project's installed dependency tree INTO a freshly
 * created lane, so the lane can build and load ITS OWN workspace artifacts.
 *
 * Rules (each one is a hard constraint):
 *  - SHARE, never copy: every canonical `node_modules` entry is symlinked by
 *    absolute path, so installed dependencies are reused and nothing is
 *    duplicated into the lane (no copied `dist`, no new install).
 *  - WORKSPACE ISOLATION: `node_modules/@proofloop` is materialized as a REAL
 *    directory whose members point at the LANE's own `packages/<name>`.
 *    Symlinking the whole canonical `node_modules` instead would follow
 *    canonical's *relative* `../../packages/<name>` workspace links and
 *    silently resolve back to the CANONICAL packages — the lane's edited
 *    kernel/runtime sources would be ignored.
 *  - UNINSTALLED REPO: a project without an installed dependency tree keeps
 *    the original creation semantics (no `node_modules`, no broken link, no
 *    implicit `npm install`).
 *  - NO OVERWRITE: an existing lane dependency path is never replaced.
 *  - HONEST FAILURE: provisioning failures surface the existing
 *    `WORKTREE.*` typed errors and state that the worktree itself WAS created
 *    (this seam never claims an atomic rollback and never deletes the lane).
 */
function provisionLaneDependencies(gitRoot: string, laneDir: string, relativePath: string): void {
  const canonicalModules = path.join(gitRoot, LANE_MODULES_DIRNAME);
  const canonicalEntry = lexicalEntry(canonicalModules);
  if (canonicalEntry === undefined) return;
  if (!isDirectoryEntry(canonicalModules)) {
    fail(
      'WORKTREE.CREATE_FAILED',
      `cannot share dependencies into ${relativePath}: ${canonicalModules} exists but is not a directory (the worktree itself WAS created; no atomic rollback)`,
    );
  }
  const laneModules = path.join(laneDir, LANE_MODULES_DIRNAME);
  if (lexicalEntry(laneModules) !== undefined) {
    fail(
      'WORKTREE.PATH_OCCUPIED',
      `lane dependency path already exists and is never overwritten: ${relativePath}/${LANE_MODULES_DIRNAME} (the worktree itself WAS created and is still registered; no atomic rollback, inspect the lane before removing it)`,
    );
  }
  let entries: string[];
  try {
    entries = fs.readdirSync(canonicalModules).slice().sort();
  } catch (error) {
    fail(
      'WORKTREE.CREATE_FAILED',
      `cannot read the canonical dependency tree ${canonicalModules} (the worktree itself WAS created; no atomic rollback): ${errorText(error)}`,
    );
  }
  const linkEntry = (target: string, linkPath: string): void => {
    fs.symlinkSync(target, linkPath, isDirectoryEntry(target) ? 'dir' : 'file');
  };
  try {
    fs.mkdirSync(laneModules);
    if (entries.includes(WORKSPACE_SCOPE) && isDirectoryEntry(path.join(canonicalModules, WORKSPACE_SCOPE))) {
      const canonicalScope = path.join(canonicalModules, WORKSPACE_SCOPE);
      const laneScope = path.join(laneModules, WORKSPACE_SCOPE);
      fs.mkdirSync(laneScope);
      const members = fs.readdirSync(canonicalScope).slice().sort();
      for (const member of members) {
        const lanePackage = path.join(laneDir, 'packages', member);
        // A workspace package that exists in THIS lane resolves to the lane;
        // anything else (a genuinely external @proofloop dependency) stays shared.
        const target = isDirectoryEntry(lanePackage) ? lanePackage : path.join(canonicalScope, member);
        linkEntry(target, path.join(laneScope, member));
      }
    }
    for (const entry of entries) {
      if (entry === WORKSPACE_SCOPE) continue;
      linkEntry(path.join(canonicalModules, entry), path.join(laneModules, entry));
    }
  } catch (error) {
    fail(
      'WORKTREE.CREATE_FAILED',
      `lane dependency provisioning failed at ${relativePath}/${LANE_MODULES_DIRNAME} (the worktree itself WAS created and is still registered; no atomic rollback, inspect the lane before removing it): ${errorText(error)}`,
    );
  }
}

function findWorktree(root: string, target: string): GitWorktreeEntry | undefined {
  return listGitWorktrees(root).find((entry) => entry.path === target);
}

/**
 * Create one canonical lane worktree at the fixed Runtime-owned path.
 *
 * Slice lanes are detached (`<stage>-<slice>`); Prototype lanes are created
 * with the pinned branch `prototype/<hard-part-id>` at a caller-supplied base
 * ref.  The main worktree's HEAD/index/worktree are not changed and an
 * existing Prototype branch is never overwritten.
 */
export function createGitWorktree(
  root: string,
  request: GitWorktreeRequest & { hard_part_id: string },
): GitWorktreePrototypeCreateResult;
export function createGitWorktree(root: string, request: GitWorktreeRequest): GitWorktreeCreateResult;
export function createGitWorktree(root: string, stage: string, slice: string, baseRef?: string): GitWorktreeCreateResult;
export function createGitWorktree(
  root: string,
  requestOrStage: GitWorktreeRequest | string,
  sliceArgument?: string,
  baseRefArgument?: string,
): GitWorktreeCreateResultUnion {
  const request = typeof requestOrStage === 'string'
    ? {
        stage: requestOrStage,
        slice: sliceArgument,
        ...(baseRefArgument !== undefined ? { base_ref: baseRefArgument } : {}),
      }
    : requestOrStage;
  const identity = normalizeIdentity(request);
  const gitRoot = (() => {
    try {
      return resolveGitRoot(root);
    } catch (error) {
      fail('WORKTREE.GIT_UNAVAILABLE', `canonical Git project root is unavailable: ${errorText(error)}`);
    }
  })();
  const relativePath = identity.kind === 'slice'
    ? canonicalLaneRelativePath(gitRoot, `${identity.stage}-${identity.slice}`)
    : canonicalLaneRelativePath(gitRoot, `prototype-${identity.hardPartId}`);
  assertMainWorktreeClean(gitRoot);
  const target = path.join(gitRoot, relativePath);
  assertTargetAvailable(target);
  const baseHead = resolveBaseCommit(gitRoot, identity.baseRef);

  if (identity.kind === 'prototype') {
    const branch = `prototype/${identity.hardPartId}`;
    if (branchExists(gitRoot, branch)) {
      fail('WORKTREE.BRANCH_OCCUPIED', `Prototype branch "${branch}" already exists; never overwrite an existing branch/ref`);
    }
  }

  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  } catch (error) {
    fail('WORKTREE.CREATE_FAILED', `cannot create worktree parent directory: ${errorText(error)}`);
  }

  if (identity.kind === 'prototype') {
    const branch = `prototype/${identity.hardPartId}`;
    runGit(gitRoot, ['worktree', 'add', '-b', branch, target, baseHead], 'WORKTREE.CREATE_FAILED');
    let created = findWorktree(gitRoot, target);
    if (created === undefined || created.head !== baseHead || created.branch !== branch || created.detached) {
      fail(
        'WORKTREE.POST_CREATE_INVALID',
        `created Prototype worktree failed branch/base postcondition: expected ${branch} at ${baseHead}`,
      );
    }
    // `findWorktree` returns a fresh object from the list parser; retain its
    // canonical path and facts as the source of truth for the result.
    created = { ...created, path: target, relative_path: relativePath };
    // Share the installed dependency tree into the lane; `@proofloop/*` resolves
    // to THIS lane's packages. A typed failure leaves the worktree in place.
    provisionLaneDependencies(gitRoot, target, relativePath);
    return {
      ...created,
      kind: 'prototype',
      hard_part_id: identity.hardPartId,
      branch,
      base_ref: baseHead,
    };
  }

  runGit(gitRoot, ['worktree', 'add', '--detach', target, identity.baseRef], 'WORKTREE.CREATE_FAILED');
  let created = findWorktree(gitRoot, target);
  if (created === undefined || created.head !== baseHead || !created.detached) {
    fail(
      'WORKTREE.POST_CREATE_INVALID',
      `created worktree failed detached/base postcondition: expected ${baseHead} at ${target}`,
    );
  }
  // `findWorktree` returns a fresh object from the list parser; retain its
  // canonical path and facts as the source of truth for the result.
  created = { ...created, path: target, relative_path: relativePath };
  // Share the installed dependency tree into the lane; `@proofloop/*` resolves
  // to THIS lane's packages. A typed failure leaves the worktree in place.
  provisionLaneDependencies(gitRoot, target, relativePath);
  return {
    ...created,
    stage: identity.stage,
    slice: identity.slice,
    base_ref: baseHead,
  };
}

/**
 * Remove one canonical lane worktree and verify Git's administrative list no
 * longer contains it.  Dirty worktrees are not force-removed: the typed error
 * preserves uncommitted work for Brain cleanup/recovery decisions.  Removing a
 * Prototype lane never deletes the `prototype/<hard-part-id>` branch ref or any
 * protected evidence/branch refs, and does not express business completion.
 */
export function removeGitWorktree(
  root: string,
  request: GitWorktreeRequest & { hard_part_id: string },
): GitWorktreePrototypeRemoveResult;
export function removeGitWorktree(root: string, request: GitWorktreeRequest): GitWorktreeRemoveResult;
export function removeGitWorktree(root: string, stage: string, slice: string): GitWorktreeRemoveResult;
export function removeGitWorktree(
  root: string,
  requestOrStage: GitWorktreeRequest | string,
  sliceArgument?: string,
): GitWorktreeRemoveResultUnion {
  const request = typeof requestOrStage === 'string'
    ? { stage: requestOrStage, slice: sliceArgument }
    : requestOrStage;
  const lane = resolveLaneIdentity(request);
  if (request.base_ref !== undefined && request.baseRef !== undefined && request.base_ref !== request.baseRef) {
    fail('WORKTREE.REQUEST_INVALID', 'base_ref and baseRef must agree when both are supplied');
  }
  const suppliedBaseRef = request.base_ref ?? request.baseRef;
  if (suppliedBaseRef !== undefined) validateBaseRef(suppliedBaseRef);
  const resolved = resolveRemovalTarget(root, lane);
  const existing = findWorktree(resolved.gitRoot, resolved.target);
  if (existing === undefined || existing.relative_path.length === 0) {
    fail('WORKTREE.REMOVE_FAILED', `canonical worktree is not registered: ${resolved.relativePath}`);
  }
  return removeRegisteredLane(resolved, existing);
}

/**
 * Resolve the canonical removal target of one lane. The destination is ALWAYS
 * derived from the lane identity under the canonical Git root — never a
 * caller-supplied path — and a Git root that cannot be resolved fails typed
 * before any list/removal read.
 */
interface WorktreeRemovalTarget {
  readonly gitRoot: string;
  readonly lane: WorktreeLane;
  readonly target: string;
  readonly relativePath: string;
}

function resolveRemovalTarget(root: string, lane: WorktreeLane): WorktreeRemovalTarget {
  const gitRoot = (() => {
    try {
      return resolveGitRoot(root);
    } catch (error) {
      fail('WORKTREE.GIT_UNAVAILABLE', `canonical Git project root is unavailable: ${errorText(error)}`);
    }
  })();
  const relativePath = lane.kind === 'slice'
    ? canonicalLaneRelativePath(gitRoot, `${lane.stage}-${lane.slice}`)
    : canonicalLaneRelativePath(gitRoot, `prototype-${lane.hardPartId}`);
  return { gitRoot, lane, target: path.join(gitRoot, relativePath), relativePath };
}

/**
 * Remove ONE registered lane worktree and verify Git's administrative list no
 * longer contains it. Dirty worktrees are never force-removed: the typed error
 * preserves uncommitted work for Brain cleanup/recovery decisions.
 */
function removeRegisteredLane(
  resolved: WorktreeRemovalTarget,
  existing: GitWorktreeEntry,
): GitWorktreeRemoveResultUnion {
  const { gitRoot, lane, target, relativePath } = resolved;
  if (lane.kind === 'prototype') {
    const branch = `prototype/${lane.hardPartId}`;
    // Refuse to remove a lane that is not actually on the expected Prototype
    // branch — never remove someone else's work from a borrowed path.
    if (existing.branch !== branch) {
      fail(
        'WORKTREE.REMOVE_FAILED',
        `registered lane at ${relativePath} is not on the expected Prototype branch "${branch}"; refusing to remove another lane's worktree`,
      );
    }
  }

  runGit(gitRoot, ['worktree', 'remove', target], 'WORKTREE.REMOVE_FAILED');
  runGit(gitRoot, ['worktree', 'prune', '--expire', 'now'], 'WORKTREE.REMOVE_FAILED');
  const remaining = listGitWorktrees(gitRoot);
  if (remaining.some((entry) => entry.path === target || entry.relative_path === relativePath)) {
    fail('WORKTREE.REMOVE_FAILED', `Git worktree list still contains removed path: ${relativePath}`);
  }
  if (lane.kind === 'prototype') {
    const branch = `prototype/${lane.hardPartId}`;
    return {
      kind: 'prototype',
      hard_part_id: lane.hardPartId,
      branch,
      path: target,
      relative_path: relativePath,
      removed: true,
      worktrees: remaining,
    };
  }
  return {
    stage: lane.stage,
    slice: lane.slice,
    path: target,
    relative_path: relativePath,
    removed: true,
    worktrees: remaining,
  };
}

/** `removed`: this call really removed the registered Slice lane worktree. */
export interface GitWorktreeRemovedResult {
  readonly state: 'removed';
  readonly worktree: GitWorktreeRemoveResult;
}

/**
 * `already-absent`: the canonical Slice lane worktree is NOT registered.
 *
 * This is the WOL `cleanup` Runtime half's idempotent form (E2E-71 ①/④,
 * `tech-spec/contracts.md#/entities/wol-coordination-contract`): a replay after
 * a completed removal converges with ZERO Git write instead of reporting the
 * original `WORKTREE.REMOVE_FAILED`. The state is only ever produced by a
 * SUCCESSFUL `git worktree list` read that does not contain the target: a list
 * read that fails stays the owner's typed `WORKTREE.LIST_FAILED` /
 * `WORKTREE.GIT_UNAVAILABLE` (an unreadable worktree state is NEVER "absent").
 */
export interface GitWorktreeAlreadyAbsentResult {
  readonly state: 'already-absent';
  readonly stage: string;
  readonly slice: string;
  readonly path: string;
  readonly relative_path: string;
}

export type GitWorktreeIdempotentRemoveOutcome =
  | GitWorktreeRemovedResult
  | GitWorktreeAlreadyAbsentResult;

/**
 * Idempotent Slice-lane removal for the WOL `cleanup` Runtime half.
 *
 * One typed outcome tells "this call removed it" apart from "it is already
 * gone" — the existing `removeGitWorktree` keeps its original
 * `WORKTREE.REMOVE_FAILED` refusal for an absent target (public `worktree
 * remove` semantics are unchanged). A Prototype identity, an unreadable
 * worktree list, a dirty worktree and every other owner refusal keep their
 * existing typed errors; nothing here treats a failed read as absence.
 */
export function removeGitWorktreeIdempotent(
  root: string,
  request: GitWorktreeRequest,
): GitWorktreeIdempotentRemoveOutcome {
  const lane = resolveLaneIdentity(request);
  if (lane.kind !== 'slice') {
    fail(
      'WORKTREE.REQUEST_INVALID',
      'idempotent removal addresses a Slice lane (stage + slice); a Prototype lane is never a cleanup target',
    );
  }
  const resolved = resolveRemovalTarget(root, lane);
  const existing = findWorktree(resolved.gitRoot, resolved.target);
  if (existing === undefined || existing.relative_path.length === 0) {
    return {
      state: 'already-absent',
      stage: lane.stage,
      slice: lane.slice,
      path: resolved.target,
      relative_path: resolved.relativePath,
    };
  }
  return { state: 'removed', worktree: removeRegisteredLane(resolved, existing) as GitWorktreeRemoveResult };
}

// Explicit aliases keep the mechanical seam readable to adapters that use the
// shorter verb names; no alias changes the Git transaction or its error model.
export const createWorktree = createGitWorktree;
export const removeWorktree = removeGitWorktree;
export const listWorktrees = listGitWorktrees;

// ===========================================================================
// Same-lane controlled rebuild of ONE conflicting candidate
// (S95-C-T01 / PO-S95-C-02, PO-S95-C-03;
//  `tech-spec/contracts.md#/entities/parallel-stage-integration-contract`
//  「同 lane 重建」/「重启时以旧 candidate SHA、固定冲突 HEAD 和原 lane 的
//  Git 重建状态对账」)
// ===========================================================================

/**
 * The EXACT conflict tuple Runtime verified before authorizing one rebuild:
 * the recorded conflict-time Stage HEAD (the fixed new base), the frozen old
 * candidate ref + the candidate commit the lane started from, and the
 * candidate commit's parent (the three-way merge base). Every member is a
 * value Runtime itself re-read; nothing here is re-derived from a caller
 * claim, and the frozen candidate ref is never moved.
 */
export interface GitWorktreeLaneRebuildRequest {
  readonly stage: string;
  readonly slice: string;
  /** The Stage HEAD the failed three-way application verified (the fixed new base). */
  readonly conflict_head: string;
  /** The frozen old candidate ref that must still name `candidate_sha`. */
  readonly candidate_ref: string;
  /** The recorded candidate commit the lane started from. */
  readonly candidate_sha: string;
  /** The candidate commit's parent (the three-way merge base). */
  readonly base_sha: string;
}

/**
 * How this call reached the tree-to-verify state — the restart ledger of ONE
 * rebuild. `fresh` really started the rebase here; the three `resumed-*`
 * values continue an interruption at Git's rebase stage, at the single
 * rebuilt commit stage, and at the already-restored staged-tree stage.
 */
export type GitWorktreeLaneRebuildResolution =
  | 'fresh'
  | 'resumed-conflict-resolution'
  | 'resumed-rebuilt-commit'
  | 'resumed-tree';

/**
 * The tree-to-verify state: the lane HEAD is the recorded conflict HEAD and the
 * index/worktree carry the rebuilt increment, exactly what a fresh integration
 * would have produced from the same three-way merge.
 */
export interface GitWorktreeLaneRebuildResult {
  readonly stage: string;
  readonly slice: string;
  readonly path: string;
  readonly relative_path: string;
  readonly state: 'REBUILT';
  readonly resolution: GitWorktreeLaneRebuildResolution;
  /** Lane HEAD after the rebuild: the recorded conflict HEAD. */
  readonly head: string;
  /** The tree Git produced by replaying the candidate increment onto that HEAD. */
  readonly tree: string;
  /** The staged changed-path set of that tree (never empty). */
  readonly changed_files: readonly string[];
  readonly candidate_ref: string;
  readonly candidate_sha: string;
  readonly base_sha: string;
  readonly conflict_head: string;
}

interface GitAttempt {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** ONE non-throwing Git invocation: an EXPECTED non-zero exit is a value, not a failure. */
function gitAttempt(root: string, args: readonly string[], env?: NodeJS.ProcessEnv): GitAttempt {
  try {
    const stdout = execFileSync('git', [...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(env === undefined ? {} : { env }),
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const failure = error as { status?: unknown; stdout?: unknown; stderr?: unknown };
    return {
      status: typeof failure.status === 'number' ? failure.status : -1,
      stdout: typeof failure.stdout === 'string' ? failure.stdout : '',
      stderr: typeof failure.stderr === 'string' ? failure.stderr : errorText(error),
    };
  }
}

/** Git never opens an editor for the mechanical continuation. */
const REBUILD_GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_EDITOR: 'true',
  GIT_SEQUENCE_EDITOR: 'true',
  GIT_TERMINAL_PROMPT: '0',
};

function rebuildFail(
  code: GitWorktreeErrorCode,
  message: string,
  conflictedPaths?: readonly string[],
): never {
  throw new GitWorktreeError(code, message, conflictedPaths);
}

/** The lane's OWN administrative path for one rebase/interrupt marker. */
function laneGitPath(laneDir: string, relative: string): string {
  const attempt = gitAttempt(laneDir, ['rev-parse', '--git-path', relative]);
  if (attempt.status !== 0) {
    rebuildFail('WORKTREE.GIT_UNAVAILABLE', `cannot read the lane Git path ${JSON.stringify(relative)}: ${attempt.stderr.trim()}`);
  }
  const raw = attempt.stdout.trim();
  if (raw.length === 0) {
    rebuildFail('WORKTREE.GIT_UNAVAILABLE', `the lane Git path ${JSON.stringify(relative)} is unavailable`);
  }
  return path.isAbsolute(raw) ? raw : path.resolve(laneDir, raw);
}

function entryKind(target: string): 'absent' | 'directory' | 'file' {
  try {
    const stat = fs.lstatSync(target);
    if (stat.isDirectory()) return 'directory';
    return 'file';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
    rebuildFail('WORKTREE.GIT_UNAVAILABLE', `cannot inspect ${target}: ${errorText(error)}`);
  }
}

function readMarker(target: string): string | undefined {
  try {
    return fs.readFileSync(target, 'utf8').trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    rebuildFail('WORKTREE.GIT_UNAVAILABLE', `cannot read ${target}: ${errorText(error)}`);
  }
}

function requireSha(field: string, value: unknown): string {
  if (typeof value !== 'string' || !SHA_RE.test(value)) {
    rebuildFail('WORKTREE.REBUILD_INVALID', `${field} must be a full lowercase Git commit id`);
  }
  return value;
}

/** One commit's parent, or `undefined` for a root commit. */
function parentOf(root: string, commit: string): string | undefined {
  const attempt = gitAttempt(root, ['rev-parse', '--verify', '--quiet', `${commit}^`]);
  if (attempt.status !== 0) return undefined;
  const parent = attempt.stdout.trim();
  return SHA_RE.test(parent) ? parent : undefined;
}

function treeOf(root: string, commit: string): string {
  const attempt = gitAttempt(root, ['rev-parse', '--verify', '--quiet', `${commit}^{tree}`]);
  const tree = attempt.stdout.trim();
  if (attempt.status !== 0 || !SHA_RE.test(tree)) {
    rebuildFail('WORKTREE.REBUILD_STATE_MISMATCH', `cannot read the tree of ${JSON.stringify(commit)}`);
  }
  return tree;
}

function resolveCommitOrFail(root: string, ref: string, label: string): string {
  const attempt = gitAttempt(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  const commit = attempt.stdout.trim();
  if (attempt.status !== 0 || !SHA_RE.test(commit)) {
    rebuildFail('WORKTREE.REBUILD_STATE_MISMATCH', `${label} ${JSON.stringify(ref)} does not resolve to exactly one commit`);
  }
  return commit;
}

/** The unmerged (Git-marked conflict) paths of the lane, sorted and duplicate-free. */
function conflictedPaths(laneDir: string): readonly string[] {
  const attempt = gitAttempt(laneDir, ['ls-files', '-u', '-z']);
  if (attempt.status !== 0) {
    rebuildFail('WORKTREE.GIT_UNAVAILABLE', `cannot read the lane's unmerged entries: ${attempt.stderr.trim()}`);
  }
  const paths = new Set<string>();
  for (const entry of attempt.stdout.split('\u0000')) {
    if (entry.length === 0) continue;
    // `<mode> <object> <stage>\t<path>`
    const tab = entry.indexOf('\t');
    if (tab === -1) continue;
    paths.add(entry.slice(tab + 1));
  }
  return [...paths].sort();
}

function laneStatusIsClean(laneDir: string): boolean {
  const attempt = gitAttempt(laneDir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (attempt.status !== 0) {
    rebuildFail('WORKTREE.GIT_UNAVAILABLE', `cannot read the lane worktree state: ${attempt.stderr.trim()}`);
  }
  return attempt.stdout.length === 0;
}

/**
 * The ONE fixed-base rebase of the original candidate increment inside the
 * original lane. Git itself performs the three-way merge (so auto-merged
 * independent changes are carried by Git, not by this seam) and the ledger is
 * read back from `.git` before anything is trusted.
 */
function runRebuildRebase(laneDir: string, request: GitWorktreeLaneRebuildRequest): GitAttempt {
  return gitAttempt(laneDir, ['rebase', '--onto', request.conflict_head, request.base_sha], REBUILD_GIT_ENV);
}

/**
 * Assert the in-progress rebase is THIS authorization's own rebase, then either
 * report Git's unresolved conflicts or continue it. `undefined` means the
 * rebase finished during this call.
 */
function continueAuthorizedRebase(laneDir: string, request: GitWorktreeLaneRebuildRequest): GitAttempt | undefined {
  const rebaseMerge = laneGitPath(laneDir, 'rebase-merge');
  if (entryKind(rebaseMerge) !== 'directory') {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      'the lane carries a rebase/apply interrupt that is not the resume-capable rebase of this authorization',
    );
  }
  const onto = readMarker(path.join(rebaseMerge, 'onto'));
  const origHead = readMarker(path.join(rebaseMerge, 'orig-head'));
  if (onto !== request.conflict_head || origHead !== request.candidate_sha) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `the lane's in-progress rebase is not this conflict's rebuild (onto ${JSON.stringify(onto)} / orig-head ${JSON.stringify(
        origHead,
      )} vs expected ${JSON.stringify(request.conflict_head)} / ${JSON.stringify(request.candidate_sha)})`,
    );
  }
  const unresolved = conflictedPaths(laneDir);
  if (unresolved.length > 0) {
    rebuildFail(
      'WORKTREE.REBUILD_CONFLICT',
      `the same-lane rebuild stopped on Git's conflicts: ${unresolved.join(', ')} — resolve exactly these paths in the lane and re-run the same rebuild request`,
      unresolved,
    );
  }
  return gitAttempt(laneDir, ['rebase', '--continue'], REBUILD_GIT_ENV);
}

/** The rebuilt single commit currently at the lane HEAD, when it really is one. */
function rebuiltCommitAtHead(laneDir: string, conflictHead: string): string | undefined {
  const head = resolveCommitOrFail(laneDir, 'HEAD', 'lane HEAD');
  if (head === conflictHead) return undefined;
  if (parentOf(laneDir, head) !== conflictHead) return undefined;
  const count = gitAttempt(laneDir, ['rev-list', '--count', `${conflictHead}..${head}`]);
  if (count.status !== 0 || count.stdout.trim() !== '1') return undefined;
  return head;
}

/**
 * The rebuilt commit found through the lane's OWN reflog (the restart path when
 * the lane HEAD already moved back to the fixed base): the newest reflog entry
 * whose parent is the recorded conflict HEAD.
 */
function rebuiltCommitFromReflog(laneDir: string, conflictHead: string): string | undefined {
  const attempt = gitAttempt(laneDir, ['log', '-g', '--format=%H', '--max-count=32', 'HEAD']);
  if (attempt.status !== 0) {
    rebuildFail('WORKTREE.GIT_UNAVAILABLE', `cannot read the lane's reflog: ${attempt.stderr.trim()}`);
  }
  for (const line of attempt.stdout.split('\n')) {
    const commit = line.trim();
    if (!SHA_RE.test(commit) || commit === conflictHead) continue;
    if (parentOf(laneDir, commit) === conflictHead) return commit;
  }
  return undefined;
}

/** The staged changed-path set of the tree-to-verify state (never empty). */
function stagedChangedFiles(laneDir: string): readonly string[] {
  const attempt = gitAttempt(laneDir, ['diff', '--cached', '--name-only', '-z']);
  if (attempt.status !== 0) {
    rebuildFail('WORKTREE.GIT_UNAVAILABLE', `cannot read the lane's staged changed set: ${attempt.stderr.trim()}`);
  }
  return attempt.stdout
    .split('\u0000')
    .filter((entry) => entry.length > 0)
    .sort();
}

/**
 * Rebuild ONE conflicting candidate inside its ORIGINAL lane.
 *
 * Contract (`.agents/contracts/brain/automation/execution.md` +
 * `tech-spec/contracts.md#/entities/parallel-stage-integration-contract`): the
 * frozen candidate increment `base_sha..candidate_sha` is replayed by Git onto
 * the recorded conflict-time Stage HEAD inside the canonical lane, the lane is
 * returned to the tree-to-verify state, and the frozen candidate ref is never
 * moved. No file is ever hand-written by this seam and no raw-Git bypass exists.
 *
 * Restartability (PO-S95-C-03) is over Git's REAL state, in this order:
 *   1. an in-progress rebase that matches `(onto, orig-head)` — unresolved
 *      conflicts are the typed `WORKTREE.REBUILD_CONFLICT` handback; otherwise
 *      the rebase is continued;
 *   2. the lane HEAD is the single rebuilt commit (parent == conflict HEAD);
 *   3. the lane HEAD is already the fixed base and the index/worktree still
 *      carry that same rebuilt tree (found through the lane's own reflog).
 * Anything else is `WORKTREE.REBUILD_STATE_MISMATCH` with the lane preserved.
 */
export function rebuildGitWorktreeLane(
  root: string,
  request: GitWorktreeLaneRebuildRequest,
): GitWorktreeLaneRebuildResult {
  if (request === null || typeof request !== 'object') {
    rebuildFail('WORKTREE.REBUILD_INVALID', 'same-lane rebuild requires a request object');
  }
  const conflictHead = requireSha('conflict_head', request.conflict_head);
  const candidateSha = requireSha('candidate_sha', request.candidate_sha);
  const baseSha = requireSha('base_sha', request.base_sha);
  const candidateRef = typeof request.candidate_ref === 'string' ? request.candidate_ref : '';
  if (candidateRef.length === 0 || CONTROL_CHARS_RE.test(candidateRef) || !REF_RE.test(candidateRef) || candidateRef.includes('..')) {
    rebuildFail('WORKTREE.REBUILD_INVALID', 'candidate_ref must be a safe non-empty Git ref');
  }
  const lane = resolveLaneIdentity(request);
  if (lane.kind !== 'slice') {
    rebuildFail('WORKTREE.REBUILD_INVALID', 'same-lane rebuild addresses a Slice lane (stage + slice); a Prototype lane has no candidate lineage');
  }
  if (baseSha === candidateSha) {
    rebuildFail('WORKTREE.REBUILD_EMPTY', `the candidate increment ${candidateSha}..${candidateSha} is empty — there is nothing to rebuild`);
  }
  const resolved = resolveRemovalTarget(root, lane);
  const existing = findWorktree(resolved.gitRoot, resolved.target);
  if (existing === undefined || existing.relative_path.length === 0) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `lane ${resolved.relativePath} is not a registered canonical worktree — a rebuild never creates a second lane`,
    );
  }
  const laneDir = existing.path;
  // The frozen candidate ref is history: it must still name the recorded commit
  // and it is never moved by this transaction.
  const refCommit = resolveCommitOrFail(laneDir, candidateRef, 'candidate_ref');
  if (refCommit !== candidateSha) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `candidate_ref ${JSON.stringify(candidateRef)} now resolves to ${refCommit}, not the recorded candidate commit ${candidateSha} — the frozen candidate identity is not this one`,
    );
  }
  const ancestry = gitAttempt(laneDir, ['merge-base', '--is-ancestor', baseSha, candidateSha]);
  if (ancestry.status !== 0) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `the recorded base ${baseSha} is not an ancestor of the recorded candidate ${candidateSha} — the immutable base/commit pair is not proven`,
    );
  }
  if (gitAttempt(laneDir, ['rev-parse', '--verify', '--quiet', `${conflictHead}^{commit}`]).status !== 0) {
    rebuildFail('WORKTREE.REBUILD_STATE_MISMATCH', `the recorded conflict HEAD ${conflictHead} is not a readable commit`);
  }
  // Unrelated in-flight Git operations are never silently absorbed.
  for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    if (entryKind(laneGitPath(laneDir, marker)) !== 'absent') {
      rebuildFail(
        'WORKTREE.REBUILD_STATE_MISMATCH',
        `the lane carries an unrelated in-flight Git operation (${marker}) — no rebuild happens on top of it`,
      );
    }
  }

  const rebaseMerge = laneGitPath(laneDir, 'rebase-merge');
  const rebaseApply = laneGitPath(laneDir, 'rebase-apply');
  const rebaseInProgress = entryKind(rebaseMerge) === 'directory' || entryKind(rebaseApply) === 'directory';
  let resolution: GitWorktreeLaneRebuildResolution;
  let rebuiltCommit: string;

  if (rebaseInProgress) {
    const continued = continueAuthorizedRebase(laneDir, request);
    resolution = 'resumed-conflict-resolution';
    if (continued !== undefined && continued.status !== 0) {
      if (entryKind(laneGitPath(laneDir, 'rebase-merge')) === 'directory' || entryKind(laneGitPath(laneDir, 'rebase-apply')) === 'directory') {
        const unresolved = conflictedPaths(laneDir);
        rebuildFail(
          'WORKTREE.REBUILD_CONFLICT',
          `the same-lane rebuild stopped on Git's conflicts: ${unresolved.join(', ')} — resolve exactly these paths in the lane and re-run the same rebuild request`,
          unresolved,
        );
      }
      rebuildFail('WORKTREE.REBUILD_FAILED', `git rebase --continue failed: ${continued.stderr.trim()}`);
    }
    const atHead = rebuiltCommitAtHead(laneDir, conflictHead);
    if (atHead === undefined) {
      rebuildFail(
        'WORKTREE.REBUILD_STATE_MISMATCH',
        `the continued rebase did not leave ONE rebuilt commit whose parent is the recorded conflict HEAD ${conflictHead}`,
      );
    }
    rebuiltCommit = atHead;
  } else {
    const head = resolveCommitOrFail(laneDir, 'HEAD', 'lane HEAD');
    if (head === conflictHead) {
      // Interruption point 3: already back on the fixed base.
      const fromReflog = rebuiltCommitFromReflog(laneDir, conflictHead);
      if (fromReflog === undefined) {
        rebuildFail(
          'WORKTREE.REBUILD_STATE_MISMATCH',
          `lane HEAD is already the recorded conflict HEAD ${conflictHead}, but no rebuilt commit for it is readable from the lane's own reflog — the interrupted state cannot be verified`,
        );
      }
      rebuiltCommit = fromReflog;
      resolution = 'resumed-tree';
    } else {
      const atHead = rebuiltCommitAtHead(laneDir, conflictHead);
      if (atHead !== undefined) {
        // Interruption point 2: the single rebuilt commit is already generated.
        rebuiltCommit = atHead;
        resolution = 'resumed-rebuilt-commit';
      } else if (head === candidateSha) {
        // Fresh start: the lane really begins at the recorded candidate commit.
        if (!existing.detached) {
          rebuildFail(
            'WORKTREE.REBUILD_STATE_MISMATCH',
            'the lane is not the detached candidate start point — a rebuild never moves an attached branch',
          );
        }
        if (!laneStatusIsClean(laneDir)) {
          rebuildFail(
            'WORKTREE.REBUILD_INVALID',
            'the lane carries its own edits (dirty index or worktree) — a rebuild never absorbs a writer\'s work',
          );
        }
        const rebased = runRebuildRebase(laneDir, request);
        resolution = 'fresh';
        if (rebased.status !== 0) {
          if (entryKind(rebaseMerge) === 'directory' || entryKind(rebaseApply) === 'directory') {
            const unresolved = conflictedPaths(laneDir);
            if (unresolved.length > 0) {
              rebuildFail(
                'WORKTREE.REBUILD_CONFLICT',
                `the same-lane rebuild stopped on Git's conflicts: ${unresolved.join(', ')} — resolve exactly these paths in the lane and re-run the same rebuild request`,
                unresolved,
              );
            }
            rebuildFail(
              'WORKTREE.REBUILD_FAILED',
              `git rebase --onto ${conflictHead} ${baseSha} failed without a resolvable conflict: ${rebased.stderr.trim()}`,
            );
          }
          rebuildFail('WORKTREE.REBUILD_FAILED', `git rebase --onto ${conflictHead} ${baseSha} failed: ${rebased.stderr.trim()}`);
        }
        const produced = rebuiltCommitAtHead(laneDir, conflictHead);
        if (produced === undefined) {
          rebuildFail(
            'WORKTREE.REBUILD_STATE_MISMATCH',
            `the rebuild did not leave ONE rebuilt commit whose parent is the recorded conflict HEAD ${conflictHead}`,
          );
        }
        rebuiltCommit = produced;
      } else {
        rebuildFail(
          'WORKTREE.REBUILD_STATE_MISMATCH',
          `lane HEAD ${head} is neither the recorded candidate start point ${candidateSha}, nor the recorded conflict HEAD ${conflictHead}, nor a single rebuilt commit on top of it`,
        );
      }
    }
  }

  const tree = treeOf(laneDir, rebuiltCommit);
  if (resolution === 'fresh' || resolution === 'resumed-conflict-resolution' || resolution === 'resumed-rebuilt-commit') {
    // Interruption point 2 → 3: keep the index/worktree tree, move only the
    // movable lane HEAD back to the fixed base.
    const reset = gitAttempt(laneDir, ['reset', '--soft', conflictHead], REBUILD_GIT_ENV);
    if (reset.status !== 0) {
      rebuildFail('WORKTREE.REBUILD_FAILED', `cannot return the lane to the tree-to-verify state: ${reset.stderr.trim()}`);
    }
  }
  const finalHead = resolveCommitOrFail(laneDir, 'HEAD', 'lane HEAD');
  if (finalHead !== conflictHead) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `lane HEAD ${finalHead} is not the recorded conflict HEAD ${conflictHead} after the rebuild`,
    );
  }
  if (treeOf(laneDir, finalHead) === tree) {
    rebuildFail(
      'WORKTREE.REBUILD_EMPTY',
      `the rebuilt tree equals the recorded conflict HEAD tree ${tree} — there is no increment to verify`,
    );
  }
  // The index and the worktree still hold THAT tree: `git diff --cached --quiet
  // <rebuilt>` succeeds exactly when the index matches it, and `git diff --quiet`
  // succeeds exactly when the worktree matches the index.
  if (gitAttempt(laneDir, ['diff', '--cached', '--quiet', rebuiltCommit]).status !== 0) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `the lane index does not carry the rebuilt tree ${tree} of ${rebuiltCommit} — the tree-to-verify state is not this rebuild's`,
    );
  }
  if (gitAttempt(laneDir, ['diff', '--quiet']).status !== 0) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `the lane worktree differs from its index after the rebuild — the tree-to-verify state is not this rebuild's`,
    );
  }
  const changedFiles = stagedChangedFiles(laneDir);
  if (changedFiles.length === 0) {
    rebuildFail('WORKTREE.REBUILD_EMPTY', 'the rebuilt tree carries no staged increment — there is nothing to freeze or verify');
  }
  // The frozen candidate ref is history: re-read it after the writes.
  if (resolveCommitOrFail(laneDir, candidateRef, 'candidate_ref') !== candidateSha) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `candidate_ref ${JSON.stringify(candidateRef)} no longer names the frozen candidate commit ${candidateSha}`,
    );
  }
  return {
    stage: lane.stage,
    slice: lane.slice,
    path: resolved.target,
    relative_path: resolved.relativePath,
    state: 'REBUILT',
    resolution,
    head: conflictHead,
    tree,
    changed_files: changedFiles,
    candidate_ref: candidateRef,
    candidate_sha: candidateSha,
    base_sha: baseSha,
    conflict_head: conflictHead,
  };
}

/**
 * (S102-A-T02 / `tech-spec/contracts.md#/entities/parallel-stage-integration-contract`
 * 「同 lane 重建」/ E2E-113) READ-ONLY proof that THIS conflict authorization's
 * rebuilt tree currently exists in the original lane: the lane is at the fixed
 * conflict HEAD, its own reflog records exactly one rebuilt commit whose parent
 * is that HEAD, and the index/worktree still carry that commit's tree. It never
 * mutates Git — a missing rebuild is a typed rejection, never an implicit
 * `rebuildGitWorktreeLane` call.
 */
export interface GitWorktreeLaneRebuiltTreeState {
  readonly stage: string;
  readonly slice: string;
  readonly path: string;
  readonly relative_path: string;
  readonly state: 'REBUILT';
  readonly head: string;
  readonly tree: string;
  readonly changed_files: readonly string[];
  readonly candidate_ref: string;
  readonly candidate_sha: string;
  readonly base_sha: string;
  readonly conflict_head: string;
}

export function readGitWorktreeLaneRebuiltTreeState(
  root: string,
  request: GitWorktreeLaneRebuildRequest,
): GitWorktreeLaneRebuiltTreeState {
  if (request === null || typeof request !== 'object') {
    rebuildFail('WORKTREE.REBUILD_INVALID', 'same-lane rebuilt-state read requires a request object');
  }
  const conflictHead = requireSha('conflict_head', request.conflict_head);
  const candidateSha = requireSha('candidate_sha', request.candidate_sha);
  const baseSha = requireSha('base_sha', request.base_sha);
  const candidateRef = typeof request.candidate_ref === 'string' ? request.candidate_ref : '';
  if (candidateRef.length === 0 || CONTROL_CHARS_RE.test(candidateRef) || !REF_RE.test(candidateRef) || candidateRef.includes('..')) {
    rebuildFail('WORKTREE.REBUILD_INVALID', 'candidate_ref must be a safe non-empty Git ref');
  }
  const lane = resolveLaneIdentity(request);
  if (lane.kind !== 'slice') {
    rebuildFail('WORKTREE.REBUILD_INVALID', 'same-lane rebuilt-state read addresses a Slice lane (stage + slice)');
  }
  const resolved = resolveRemovalTarget(root, lane);
  const existing = findWorktree(resolved.gitRoot, resolved.target);
  if (existing === undefined || existing.relative_path.length === 0) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `lane ${resolved.relativePath} is not a registered canonical worktree — no rebuilt tree can be proven`,
    );
  }
  const laneDir = existing.path;
  if (resolveCommitOrFail(laneDir, candidateRef, 'candidate_ref') !== candidateSha) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `candidate_ref ${JSON.stringify(candidateRef)} does not name the recorded candidate commit ${candidateSha}`,
    );
  }
  if (gitAttempt(laneDir, ['merge-base', '--is-ancestor', baseSha, candidateSha]).status !== 0) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `the recorded base ${baseSha} is not an ancestor of the recorded candidate ${candidateSha} — the immutable base/commit pair is not proven`,
    );
  }
  if (gitAttempt(laneDir, ['rev-parse', '--verify', '--quiet', `${conflictHead}^{commit}`]).status !== 0) {
    rebuildFail('WORKTREE.REBUILD_STATE_MISMATCH', `the recorded conflict HEAD ${conflictHead} is not a readable commit`);
  }
  const head = resolveCommitOrFail(laneDir, 'HEAD', 'lane HEAD');
  if (head !== conflictHead) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `lane HEAD ${head} is not the recorded conflict HEAD ${conflictHead} — the lane is not in this conflict's tree-to-verify state`,
    );
  }
  const rebuiltCommit = rebuiltCommitFromReflog(laneDir, conflictHead);
  if (rebuiltCommit === undefined) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `the lane's own reflog carries no single rebuilt commit whose parent is the recorded conflict HEAD ${conflictHead} — no rebuilt tree is proven`,
    );
  }
  const tree = treeOf(laneDir, rebuiltCommit);
  if (tree === treeOf(laneDir, conflictHead)) {
    rebuildFail('WORKTREE.REBUILD_EMPTY', `the rebuilt tree equals the recorded conflict HEAD tree ${tree} — there is no increment`);
  }
  if (gitAttempt(laneDir, ['diff', '--cached', '--quiet', rebuiltCommit]).status !== 0) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `the lane index does not carry the rebuilt tree ${tree} of ${rebuiltCommit} — the tree-to-verify state is not this rebuild's`,
    );
  }
  if (gitAttempt(laneDir, ['diff', '--quiet']).status !== 0) {
    rebuildFail(
      'WORKTREE.REBUILD_STATE_MISMATCH',
      `the lane worktree differs from its index — the tree-to-verify state is not this rebuild's`,
    );
  }
  const changedFiles = stagedChangedFiles(laneDir);
  if (changedFiles.length === 0) {
    rebuildFail('WORKTREE.REBUILD_EMPTY', 'the rebuilt tree carries no staged increment');
  }
  return {
    stage: lane.stage,
    slice: lane.slice,
    path: resolved.target,
    relative_path: resolved.relativePath,
    state: 'REBUILT',
    head: conflictHead,
    tree,
    changed_files: changedFiles,
    candidate_ref: candidateRef,
    candidate_sha: candidateSha,
    base_sha: baseSha,
    conflict_head: conflictHead,
  };
}

export const rebuildLane = rebuildGitWorktreeLane;
