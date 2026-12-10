/**
 * S82-A-T01 — the C3 Planning-window primitives (anchor predicate + bounded
 * Git-metadata read).
 *
 * # PO: PO-S82-A-01, PO-S82-A-02, PO-S82-A-04, PO-S82-A-07
 * Authority: `tech-spec/contracts.md#2.3`「产品要求增量（S82：Planning 窗口只读观察）」,
 *            `.agents/contracts/brain/automation/runtime.md#/entities/status-projection-contract` C3,
 *            `tech-spec/acceptance.md#/entities/E2E-87`.
 *
 * This module owns the ANCHOR half of the C3 window and nothing else:
 *
 *   - the closed projection-only value set (`plan_candidate | verified | accepted`);
 *   - the two canonical Git paths the observation is allowed to name
 *     (`delivery/project-stage-map.md` singleton + the stage plan path pattern);
 *   - the bounded Git-metadata INPUT shape the status read face hands in
 *     (`PlanningWindowGitFacts` — never the Map body, never a worktree file);
 *   - the DETERMINISTIC anchor resolution over that metadata: the newest commit
 *     that content-wrote (add/modify; rename source and delete are not content
 *     writes) a stage plan path, which must carry EXACTLY ONE such path; its
 *     stage ownership is the exact path segment.
 *
 * It deliberately holds NO value judgement (the accepted / verified predicates
 * read the durable planning facts and live with the one status projection owner,
 * `mes/status.ts`); the durable read set belongs to the status input assembly.
 * The bounded Git METADATA read lives here too (`readPlanningWindowGitFacts`) so
 * the anchor predicate and its only input shape stay one owner: the Map body,
 * the worktree and `delivery/archive/**` are never read, and nothing is written.
 *
 * A missing Map / no content write / a plan path no longer tracked at HEAD is
 * `none` (the legal idle / closed-window answer, never `map_pending`); ≥2 stage
 * plan paths in the anchoring commit or a non-canonical plan path is `damaged`
 * (typed fail-closed, never a guess).
 */

import { execFileSync } from 'node:child_process';

import { GitSourceError } from '../git-source';

/** The closed C3 Planning-window value set — projection-only, never durable. */
export type MesPlanningWindowValue =
  | 'plan_candidate'
  | 'verified'
  | 'accepted';

/** The canonical Project Stage Map singleton path (`.agents/contracts/brain/automation/commit-boundary.md`). */
export const PLANNING_WINDOW_MAP_REF = 'delivery/project-stage-map.md';

/**
 * The canonical stage plan path pattern: exactly `delivery/stages/<stage>/plan.md`.
 * The stage ownership of a candidate is the EXACT path segment (never a guess
 * over a nearby directory, never the Map content).
 */
export const PLANNING_WINDOW_PLAN_PATH_RE = /^delivery\/stages\/([^/]+)\/plan\.md$/;

/** The canonical Stage id shape the path segment must satisfy. */
export const PLANNING_WINDOW_STAGE_RE = /^S\d+$/;

/**
 * The bounded Git metadata of ONE status observation
 * (`.agents/contracts/brain/automation/runtime.md#/entities/status-projection-contract` C3「有界读取」): the canonical
 * Map path's tracked state at HEAD, the stage plan path history's exact changed
 * paths + write type (add/modify only) and the anchoring plan path's tracked
 * state. It is Git METADATA only — no Map body, no Stage graph, no directory
 * enumeration of the worktree, no archive read.
 */
export interface PlanningWindowGitFacts {
  /** The canonical Map path is tracked at HEAD. */
  readonly mapTracked: boolean;
  /** Content-write commits (newest first) of the stage plan path pattern. */
  readonly planContentWriteCommits: readonly string[];
  /** The exact stage plan paths each of those commits content-wrote. */
  readonly planContentWrites: readonly {
    readonly commit: string;
    readonly paths: readonly string[];
  }[];
  /** The anchoring (newest content-write) stage plan path is still tracked at HEAD. */
  readonly anchorPlanTracked: boolean;
}

/** One resolved candidate boundary: the commit, its exact plan path and the stage it owns. */
export interface PlanningWindowAnchor {
  /** The current candidate boundary commit (newest stage plan content write). */
  readonly commit: string;
  /** The exact `delivery/stages/<stage>/plan.md` path the commit wrote. */
  readonly plan_ref: string;
  /** The Stage the exact path segment names. */
  readonly stage_id: string;
}

/**
 * The anchor resolution of one bounded Git-metadata read.
 *
 *   `none`    — no Map at HEAD / no stage plan content write / the anchoring plan
 *               path left the tracked tree (succession or archive): the window is
 *               closed or never opened. This is a legal lifecycle signal (the
 *               caller keeps its own legal idle / phase projection).
 *   `anchor`  — one candidate boundary commit with EXACTLY one stage plan path.
 *   `damaged` — the anchoring commit does not carry exactly one stage plan path,
 *               or the path is not the canonical stage plan shape: typed
 *               fail-closed, never a guess and never the newest-neighbour pick.
 */
export type PlanningWindowAnchorResolution =
  | { readonly kind: 'none' }
  | { readonly kind: 'anchor'; readonly anchor: PlanningWindowAnchor }
  | { readonly kind: 'damaged'; readonly reason: string };

/**
 * Resolve the current candidate boundary from the bounded Git metadata.
 *
 * Pure and total: the same metadata always yields the same resolution. The
 * Map-only `stage-plan` revision commits (0 stage plan paths) and the plan-only
 * candidate commits are simply absent from `planContentWrites` — only commits
 * that CONTENT-WROTE a stage plan path can anchor, so the three legal commit
 * shapes (Map+plan, Map-only revision after the anchor, plan-only) all resolve
 * to the same candidate boundary.
 */
export function resolvePlanningWindowAnchor(
  git: PlanningWindowGitFacts | undefined,
): PlanningWindowAnchorResolution {
  // `map_pending` is NEGATIVE semantics: an untracked Map (including a Map that
  // only exists as an untracked worktree file) is never an anchor and never a
  // projected value — the caller keeps the legal idle observation.
  if (git === undefined || !git.mapTracked) return { kind: 'none' };
  const [newest] = git.planContentWrites;
  if (newest === undefined) return { kind: 'none' };
  if (newest.paths.length !== 1) {
    return {
      kind: 'damaged',
      reason: `the newest stage plan content-write commit ${newest.commit} carries ${newest.paths.length} stage plan paths (exactly one is required for an unambiguous stage attribution)`,
    };
  }
  const planRef = newest.paths[0];
  const match = PLANNING_WINDOW_PLAN_PATH_RE.exec(planRef);
  if (match === null) {
    return {
      kind: 'damaged',
      reason: `the newest stage plan content-write commit ${newest.commit} carries a path outside the canonical stage plan shape: ${JSON.stringify(planRef)}`,
    };
  }
  const stageId = match[1];
  if (!PLANNING_WINDOW_STAGE_RE.test(stageId)) {
    return {
      kind: 'damaged',
      reason: `the newest stage plan content-write path ${JSON.stringify(planRef)} carries a non-canonical stage id ${JSON.stringify(stageId)}`,
    };
  }
  // Succession / archive witness: the anchoring plan path left the tracked tree,
  // so this Stage is no longer a Planning observation object. The window stays
  // closed — an older content write must never resurrect it.
  if (!git.anchorPlanTracked) return { kind: 'none' };
  return { kind: 'anchor', anchor: { commit: newest.commit, plan_ref: planRef, stage_id: stageId } };
}

/**
 * Whether a commit is a stage plan CONTENT WRITE (add/modify) of the bounded
 * history. Used by the `verified` freshness predicate: a PVR whose
 * `git_basis.head` is not such a commit is shape damage (typed fail-closed),
 * while a head that IS one but is not the current candidate boundary is mere
 * staleness (fall back to `plan_candidate`).
 */
export function isPlanContentWriteCommit(
  git: PlanningWindowGitFacts | undefined,
  commit: string | undefined,
): boolean {
  if (git === undefined || typeof commit !== 'string' || commit.length === 0) return false;
  return git.planContentWriteCommits.includes(commit);
}

// ---------------------------------------------------------------------------
// The bounded Git METADATA read of ONE status observation (no Map body).
// ---------------------------------------------------------------------------

/** One content-write commit of the stage plan path pattern and the exact paths it wrote. */
interface PlanContentWrite {
  readonly commit: string;
  readonly paths: string[];
}

/** True when the subprocess failed because the `git` executable is missing. */
function isExecutableMissing(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'ENOENT';
}

/**
 * Parse `git log -z --format=%H --name-status --diff-filter=AM` output into
 * content-write commits (newest first) with their exact changed paths.
 *
 * The record shape is `<sha>\0` per commit, then `<STATUS>\0<path>\0` per
 * changed file (the FIRST status token of a commit carries the commit header's
 * newline). A path may be followed by either the next commit header or the next
 * status token; both are decided by their own closed shape (a 40-hex commit, a
 * name-status letter, while a stage plan path always carries a `/`). A token
 * outside those shapes fails closed, so the anchor reader never silently drops a
 * commit or a path.
 */
function parsePlanContentWrites(output: string): PlanContentWrite[] {
  const writes: PlanContentWrite[] = [];
  let current: PlanContentWrite | undefined;
  // `commit` = a commit header is due, `status` = a name-status token is due,
  // `path` = a changed path is due, `next` = a path was just consumed.
  let expected: 'commit' | 'status' | 'path' | 'next' = 'commit';
  const commitToken = (token: string): boolean => /^[0-9a-f]{40}$/.test(token);
  const statusToken = (token: string): boolean => /^\n?[A-Z][0-9]*$/.test(token);
  for (const token of output.split('\u0000')) {
    if (token.length === 0) continue;
    if (expected === 'path') {
      current!.paths.push(token);
      expected = 'next';
      continue;
    }
    const isCommit = expected === 'commit' || (expected === 'next' && commitToken(token));
    if (isCommit) {
      if (!commitToken(token)) {
        throw new GitSourceError(`unexpected git log token ${JSON.stringify(token)} in the bounded plan-history read`);
      }
      current = { commit: token, paths: [] };
      writes.push(current);
      expected = 'status';
      continue;
    }
    if (!statusToken(token)) {
      throw new GitSourceError(`unexpected git name-status token ${JSON.stringify(token)} in the bounded plan-history read`);
    }
    expected = 'path';
  }
  if (writes.length === 0) {
    // No commit ever content-wrote a stage plan path: no candidate boundary.
    if (expected !== 'commit') {
      throw new GitSourceError('the bounded plan-history read ends inside a commit record (truncated output)');
    }
    return [];
  }
  if (expected !== 'next') {
    throw new GitSourceError('the bounded plan-history read ends inside a commit record (truncated output)');
  }
  for (const write of writes) {
    if (write.paths.length === 0) {
      throw new GitSourceError(`the bounded plan-history read returned commit ${write.commit} without a changed path`);
    }
  }
  return writes;
}

/** `git <args>` in `gitRoot`, failing closed with a Git source reason. */
function gitMetadata(gitRoot: string, args: readonly string[], label: string): string {
  try {
    return execFileSync('git', [...args], {
      cwd: gitRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    if (isExecutableMissing(err)) {
      throw new GitSourceError(`git executable is unavailable; cannot ${label}`);
    }
    throw new GitSourceError(`cannot ${label} in ${gitRoot}`);
  }
}

/**
 * Read the bounded C3 Planning-window Git metadata of ONE status observation
 * (`.agents/contracts/brain/automation/runtime.md#/entities/status-projection-contract`
 * C3「有界读取」).
 *
 * Only METADATA is read, and only of the two canonical paths: the Project Stage
 * Map singleton's tracked state at HEAD, the stage plan path pattern's history
 * commits with their exact changed paths and write type (add/modify), and the
 * anchoring plan path's tracked state. The Map BODY is never read, no worktree
 * directory is enumerated, `delivery/archive/**` is never touched, and nothing
 * is written.
 *
 * A root that is not a Git work tree or has an unborn HEAD carries no anchor
 * (the legal idle observation) — that is not a shape damage. Any FAILURE of a
 * read the root's own HEAD admits is thrown: an unreadable history is never
 * silently reported as "no anchor".
 */
export function readPlanningWindowGitFacts(projectRoot: string): PlanningWindowGitFacts {
  const noAnchor: PlanningWindowGitFacts = {
    mapTracked: false,
    planContentWriteCommits: [],
    planContentWrites: [],
    anchorPlanTracked: false,
  };
  let head: string;
  try {
    head = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: projectRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    // Not a Git work tree (or an unborn HEAD): no anchor, and `map_pending` is
    // never projected — the caller keeps its legal idle observation.
    if (isExecutableMissing(err)) {
      throw new GitSourceError('git executable is unavailable; cannot read the Planning-window anchors');
    }
    return noAnchor;
  }
  if (!/^[0-9a-f]{40}$/.test(head)) return noAnchor;
  const mapTracked =
    gitMetadata(projectRoot, ['ls-tree', head, '--', PLANNING_WINDOW_MAP_REF], 'read the canonical Map tracked state')
      .trim()
      .length > 0;
  if (!mapTracked) return noAnchor;
  const writes = parsePlanContentWrites(
    gitMetadata(
      projectRoot,
      ['log', '-z', '--format=%H', '--name-status', '--diff-filter=AM', '--', ':(glob)delivery/stages/*/plan.md'],
      'read the bounded stage plan path history',
    ),
  );
  const [newest] = writes;
  const anchorPlanTracked =
    newest !== undefined &&
    newest.paths.length === 1 &&
    gitMetadata(projectRoot, ['ls-tree', head, '--', newest.paths[0]], 'read the anchoring plan path tracked state')
      .trim()
      .length > 0;
  return {
    mapTracked: true,
    planContentWriteCommits: writes.map((write) => write.commit),
    planContentWrites: writes.map((write) => ({ commit: write.commit, paths: [...write.paths] })),
    anchorPlanTracked,
  };
}
