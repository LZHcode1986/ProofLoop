/**
 * @proofloop/runtime — Git source facts (S02-C-T02, mechanical subset).
 *
 * Provides only the pure Git work-tree facts consumed by the surviving
 * mechanical seams:
 *   - asserts `projectRoot` IS the git root (`git rev-parse --show-toplevel`
 *     with resolved-path equality) — a non-git root / git-subdir-as-root
 *     makes the Git source unavailable (structured `GitSourceError`,
 *     canonical code `RUNTIME.SCHEMA_MISMATCH`, PO-S02-C-02);
 *   - reads HEAD via `git rev-parse HEAD` (deterministic git subprocess).
 *
 * The retired tasks.md checkbox / slice-Evidence parsers and the composite
 * `gitSource` reader (business reconcile layer) were removed with their
 * owning consumer; no Host / Skill consumer remains.
 *
 * Determinism (HP-003): the git subprocess output is the canonical 40-hex
 * HEAD sha; all parsing is locale-independent plain string matching — the
 * same input always yields the same output. Read-only; never writes or
 * repairs.
 *
 * Failure semantics (fail-closed, never guess): non-git root and unborn HEAD
 * throw `GitSourceError`.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Structured Git-source-unavailable condition (PO-S02-C-02): the canonical
 * code for a non-git root / unavailable Git source is RUNTIME.SCHEMA_MISMATCH.
 */
export class GitSourceError extends Error {
  public readonly code: 'RUNTIME.SCHEMA_MISMATCH' = 'RUNTIME.SCHEMA_MISMATCH';
  public readonly source: 'git' = 'git';
  public readonly reason: string;

  constructor(message: string) {
    super(message);
    this.name = 'GitSourceError';
    this.reason = message;
  }
}

/** True when the subprocess failed because the `git` executable is missing. */
function isExecutableMissing(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

/**
 * Assert that `projectRoot` IS the git root (not merely inside a work tree).
 *
 * Uses `git rev-parse --show-toplevel` and compares the resolved real paths
 * (symlink/alias safe, e.g. macOS `/tmp` → `/private/tmp`). Any git failure
 * or a toplevel that differs from `projectRoot` → `GitSourceError`
 * (`RUNTIME.SCHEMA_MISMATCH` — Git source unavailable, PO-S02-C-02).
 */
export function resolveGitRoot(projectRoot: string): string {
  const resolved = path.resolve(projectRoot);
  let toplevel: string;
  try {
    toplevel = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: resolved,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    if (isExecutableMissing(err)) {
      throw new GitSourceError(
        `git executable is unavailable; cannot resolve a git work tree for ${resolved}`,
      );
    }
    throw new GitSourceError(`projectRoot is not inside a git work tree: ${resolved}`);
  }
  if (toplevel.length === 0) {
    throw new GitSourceError(`projectRoot is not inside a git work tree: ${resolved}`);
  }
  let realTop: string;
  let realRoot: string;
  try {
    realTop = fs.realpathSync(toplevel);
    realRoot = fs.realpathSync(resolved);
  } catch {
    throw new GitSourceError(`projectRoot cannot be resolved: ${resolved}`);
  }
  if (realTop !== realRoot) {
    throw new GitSourceError(`projectRoot is not the git root (git root is ${toplevel})`);
  }
  return toplevel;
}

/**
 * Read the git HEAD sha (`git rev-parse HEAD`). An unborn repository (git
 * init without any commit) fails closed with `GitSourceError` — never
 * guessed.
 */
export function readGitHead(gitRoot: string): string {
  let head: string;
  try {
    head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: gitRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    if (isExecutableMissing(err)) {
      throw new GitSourceError('git executable is unavailable; cannot read HEAD');
    }
    throw new GitSourceError(
      'cannot resolve HEAD (unborn repository?) — Git source unavailable',
    );
  }
  if (head.length === 0) {
    throw new GitSourceError('cannot resolve HEAD (unborn repository?) — Git source unavailable');
  }
  return head;
}

/**
 * Resolve `candidate` as the EXACT Git toplevel of its work tree
 * (`git rev-parse --show-toplevel` with resolved-path equality). A non-git
 * directory, a subdirectory of a work tree, or an unresolvable path fails
 * closed with `GitSourceError` — never guessed, never tolerated.
 */
export function resolveExactGitToplevel(candidate: string): string {
  const resolved = path.resolve(candidate);
  let toplevel: string;
  try {
    toplevel = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: resolved,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    if (isExecutableMissing(err)) {
      throw new GitSourceError(`git executable is unavailable; cannot resolve a git toplevel for ${resolved}`);
    }
    throw new GitSourceError(`${resolved} is not inside a git work tree`);
  }
  if (toplevel.length === 0) {
    throw new GitSourceError(`${resolved} is not inside a git work tree`);
  }
  let realTop: string;
  let realCandidate: string;
  try {
    realTop = fs.realpathSync(toplevel);
    realCandidate = fs.realpathSync(resolved);
  } catch {
    throw new GitSourceError(`cannot resolve the git toplevel for ${resolved}`);
  }
  if (realTop !== realCandidate) {
    throw new GitSourceError(`${resolved} is not the exact git toplevel (git toplevel is ${toplevel})`);
  }
  return toplevel;
}

/**
 * True when two paths belong to the SAME Git common repository
 * (`git rev-parse --git-common-dir` resolved equality). Used to prove an
 * `expected_worktree` belongs to the canonical Project Root's repository
 * (STATIC-40 N1: a foreign repository fails closed before any Git write).
 */
export function sameGitCommonRepository(a: string, b: string): boolean {
  // Boolean facade over the tri-state observation: only a PROVEN same relation
  // is `true` (an unobservable one stays fail-closed `false`). Callers that
  // must distinguish "different" from "unverifiable" use the tri-state owner.
  return observeGitCommonRepositoryRelationship(a, b) === 'same';
}

/** Tri-state observation of one candidate's Git worktree identity. */
export type GitWorktreeIdentity = 'main' | 'linked' | 'unknown';

/**
 * Observe whether `candidate` is the MAIN worktree (the canonical Project Root)
 * or a LINKED (secondary) worktree — three states, never two.
 *
 * `'unknown'` means the observation itself failed (a `rev-parse` probe failed,
 * or the reported git dir could not be resolved). It is NOT a synonym for
 * `'main'`: collapsing "unverifiable" into "proved to be the main root" is a
 * fail-open (S62-D CV5), so every caller must handle the third state
 * explicitly and fail CLOSED.
 */
export function observeGitWorktreeIdentity(candidate: string): GitWorktreeIdentity {
  const resolved = path.resolve(candidate);
  const readDir = (flag: string): string | null => {
    try {
      const raw = execFileSync('git', ['rev-parse', flag], {
        cwd: resolved,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      if (raw.length === 0) return null;
      const abs = path.isAbsolute(raw) ? raw : path.resolve(resolved, raw);
      return fs.realpathSync(abs);
    } catch {
      return null;
    }
  };
  const gitDir = readDir('--git-dir');
  const commonDir = readDir('--git-common-dir');
  if (gitDir === null || commonDir === null) return 'unknown';
  return gitDir === commonDir ? 'main' : 'linked';
}

/** Tri-state observation of the common-repository relationship of two paths. */
export type GitCommonRepositoryRelationship = 'same' | 'different' | 'unknown';

/**
 * Observe whether `a` and `b` belong to the SAME Git common repository —
 * three states, never two. `'unknown'` (a path's common dir could not be
 * observed) is NOT `'different'`: an unobservable relationship must fail
 * closed with a truthful reason, not be reported as a proven mismatch.
 */
export function observeGitCommonRepositoryRelationship(
  a: string,
  b: string,
): GitCommonRepositoryRelationship {
  const commonA = gitCommonRepositoryDir(a);
  const commonB = gitCommonRepositoryDir(b);
  if (commonA === null || commonB === null) return 'unknown';
  return commonA === commonB ? 'same' : 'different';
}

function gitCommonRepositoryDir(candidate: string): string | null {
  const resolved = path.resolve(candidate);
  let commonDir: string;
  try {
    commonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: resolved,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return null;
  }
  if (commonDir.length === 0) return null;
  const abs = path.isAbsolute(commonDir) ? commonDir : path.resolve(resolved, commonDir);
  try {
    return fs.realpathSync(abs);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Exact Git blob facts (S125-A-T01)
//
// These are read-only facts used by the frontend handoff: an accepted handoff
// must be rebuilt from the exact commit's blob bytes, never from the mutable
// worktree. Every function fails closed with the existing GitSourceError on an
// unreadable commit / malformed path; a path that simply does not exist at a
// readable commit returns `undefined` (the caller decides whether absence means
// "no scope" or a broken record).
// ---------------------------------------------------------------------------

/** One exact Git blob read at a commit. */
export interface GitBlobFact {
  readonly commit: string;
  /** Root-relative POSIX path exactly as requested. */
  readonly path: string;
  readonly bytes: Buffer;
  readonly sha256: string;
}

const FULL_GIT_OBJECT_ID = /^[0-9a-f]{40}$/;

/** Resolve one ref to its exact commit object id, or fail closed. */
export function resolveGitCommit(gitRoot: string, ref: string): string {
  if (typeof ref !== 'string' || ref.length === 0) {
    throw new GitSourceError('cannot resolve an empty Git ref');
  }
  let resolved: string;
  try {
    resolved = execFileSync('git', ['rev-parse', '--verify', `${ref}^{commit}`], {
      cwd: gitRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new GitSourceError(`cannot resolve the Git commit ${JSON.stringify(ref)}`);
  }
  if (!FULL_GIT_OBJECT_ID.test(resolved)) {
    throw new GitSourceError(`Git ref ${JSON.stringify(ref)} did not resolve to a 40-hex commit`);
  }
  return resolved;
}

/** Validate one root-relative repository path for a Git read. */
function assertRepoRelativeGitPath(relativePath: string): string {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new GitSourceError('a Git blob read requires a non-empty root-relative path');
  }
  if (path.isAbsolute(relativePath)) {
    throw new GitSourceError(`a Git blob read path must be root-relative, got ${JSON.stringify(relativePath)}`);
  }
  const normalized = path.posix.normalize(relativePath.split(path.sep).join('/'));
  if (normalized === '.' || normalized.startsWith('../') || normalized === '..' || normalized.includes('/../')) {
    throw new GitSourceError(`a Git blob read path must not escape the repository root: ${JSON.stringify(relativePath)}`);
  }
  return normalized;
}

/** SHA-256 of raw bytes (the exact blob identity, no canonicalization). */
export function sha256Bytes(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/**
 * Read one exact blob at `commit:path`. An unreadable commit fails closed; a
 * path absent from that readable commit returns `undefined`.
 */
export function readGitBlobAtCommit(
  gitRoot: string,
  commit: string,
  relativePath: string,
): GitBlobFact | undefined {
  const resolvedCommit = resolveGitCommit(gitRoot, commit);
  const normalizedPath = assertRepoRelativeGitPath(relativePath);
  try {
    execFileSync('git', ['cat-file', '-e', `${resolvedCommit}:${normalizedPath}`], {
      cwd: gitRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return undefined;
  }
  let bytes: Buffer;
  try {
    bytes = execFileSync('git', ['cat-file', 'blob', `${resolvedCommit}:${normalizedPath}`], {
      cwd: gitRoot,
      encoding: 'buffer',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    }) as Buffer;
  } catch {
    throw new GitSourceError(`cannot read the Git blob ${JSON.stringify(`${resolvedCommit}:${normalizedPath}`)}`);
  }
  return { commit: resolvedCommit, path: normalizedPath, bytes, sha256: sha256Bytes(bytes) };
}

/**
 * The exact changed-path set of `from...to` in the repository's own Git, with
 * rename detection disabled so a rename contributes both the deleted and the
 * added path. Paths are sorted and de-duplicated; an escaping path fails closed.
 */
export function listGitDiffPaths(gitRoot: string, fromRef: string, toRef: string): readonly string[] {
  const from = resolveGitCommit(gitRoot, fromRef);
  const to = resolveGitCommit(gitRoot, toRef);
  let output: string;
  try {
    output = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', `${from}...${to}`], {
      cwd: gitRoot,
      encoding: 'buffer',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).toString('utf8');
  } catch {
    throw new GitSourceError(`cannot compute the Git diff ${from}...${to}`);
  }
  const paths = new Set<string>();
  for (const rawPath of output.split('\0')) {
    // `-z` is the only quoting-free format: a path may legitimately contain
    // leading/trailing whitespace, so it must reach the validator verbatim.
    if (rawPath.length === 0) continue;
    paths.add(assertRepoRelativeGitPath(rawPath));
  }
  return [...paths].sort();
}

/** Resolve the repository's configured main branch (explicit Git config only, then the conventional main). */
export function readConfiguredMainBranch(gitRoot: string): string {
  // The remote's recorded default branch is the strongest repository-configured
  // statement; fall back to the local init default, then the conventional main.
  try {
    const remoteHead = execFileSync('git', ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], {
      cwd: gitRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (remoteHead.startsWith('origin/') && remoteHead.length > 'origin/'.length) {
      return remoteHead.slice('origin/'.length);
    }
  } catch {
    // no recorded remote default branch
  }
  try {
    const value = execFileSync('git', ['config', '--get', 'init.defaultBranch'], {
      cwd: gitRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (value.length > 0) return value;
  } catch {
    // fall through to the conventional branch name
  }
  return 'main';
}

/** `git merge-base` of two readable commits, or fail closed. */
export function readGitMergeBase(gitRoot: string, leftRef: string, rightRef: string): string {
  const left = resolveGitCommit(gitRoot, leftRef);
  const right = resolveGitCommit(gitRoot, rightRef);
  let base: string;
  try {
    base = execFileSync('git', ['merge-base', left, right], {
      cwd: gitRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new GitSourceError(`cannot resolve a merge base between ${left} and ${right}`);
  }
  if (!FULL_GIT_OBJECT_ID.test(base)) {
    throw new GitSourceError('git merge-base did not return a 40-hex commit');
  }
  return base;
}
