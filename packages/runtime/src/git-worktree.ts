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
  | 'WORKTREE.DIRTY_WORKTREE';

export class GitWorktreeError extends Error {
  public readonly code: GitWorktreeErrorCode;

  constructor(code: GitWorktreeErrorCode, message: string) {
    super(message);
    this.name = 'GitWorktreeError';
    this.code = code;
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
  const target = path.join(gitRoot, relativePath);
  const existing = findWorktree(gitRoot, target);
  if (existing === undefined || existing.relative_path.length === 0) {
    fail('WORKTREE.REMOVE_FAILED', `canonical worktree is not registered: ${relativePath}`);
  }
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

// Explicit aliases keep the mechanical seam readable to adapters that use the
// shorter verb names; no alias changes the Git transaction or its error model.
export const createWorktree = createGitWorktree;
export const removeWorktree = removeGitWorktree;
export const listWorktrees = listGitWorktrees;
