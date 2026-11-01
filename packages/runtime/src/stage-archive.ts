/**
 * S32-D-T01 — P5 stage-archive mechanical seam (full-Stage cross-directory
 * archive + public zero-write dry-run + read-only archive protection client).
 *
 * Ownership split (.agents/contracts/brain/commit-boundary.md, S32 plan):
 *  - Brain owns the archive judgment (WHICH Stage, WHEN, WHY) and supplies the
 *    exact accepted Review Evidence refs and trusted source refs.
 *  - This module owns the deterministic mechanical transaction: verify the
 *    unique accepted Review three-axis PASS source by exact ref, enumerate the
 *    complete Stage inventory (tracked / untracked / ignored) with per-item
 *    disposition, refuse untracked/ignored items without reliable Git refs,
 *    then rename EVERY tracked file from `delivery/stages/<stage>/**` into
 *    `delivery/archive/<trusted-cycle-key>/<stage>/<same-relative-path>` with
 *    the Runtime-internal `git mv` batch and ONE controlled
 *    `artifact-archive` boundary commit. It never OS-moves non-tracked files
 *    and never resets/stashes/deletes on failure — failures report the actual
 *    HEAD / index / partial-move state.
 *  - The `delivery/archive` root is read-only for every other writer: ordinary
 *    boundaries, integration, the ordinary Evidence purpose writer, Work
 *    Packet allowed scopes and the canonical protected-path scan all refuse it
 *    (see git-boundary.ts / git-integration.ts / execute/work-packet.ts /
 *    vnext/protected-paths.ts).
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { canonicalPathWithinRoot } from './path-guard';
import { assertStageOperationAuthorization } from './stage-operation-authorization';
import { closeGitBoundary, GitBoundaryError } from './git-boundary';
import { readEvidenceUnit } from './evidence/flow-evidence-read';
import { mergeEvidenceViews, resolveEvidenceBindingViews } from './evidence/evidence-binding';
import type { EvidenceSubject } from './evidence/flow-evidence';
import { EvidenceError } from './evidence/flow-evidence';
import { validate as validateReviewFamilyUnit } from './evidence/family-review';
import { MesSnapshotStore } from './mes/store';
import { projectExecuteDetail, type MesExecuteDetail } from './mes/status';
import { parseEvidenceUnitPath } from './evidence/flow-evidence';
import type { MesFactEnvelope } from './mes/types';

// ---------------------------------------------------------------------------
// Closed request / result shapes
// ---------------------------------------------------------------------------

const STAGE_RE = /^S\d+$/;
/**
 * Canonical cycle-key path segment — EXACTLY the artifact-archive boundary's
 * closed rule (git-boundary ARCHIVE_CYCLE_KEY_RE). The preflight must be
 * byte-identical so an oversized key fails typed BEFORE any `git mv` runs,
 * never as a partial-move EXECUTE_FAILED discovered by the boundary adapter.
 */
const CYCLE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA1_RE = /^[a-f0-9]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

export const STAGE_ARCHIVE_STAGE_DIR = 'delivery/stages';
export const STAGE_ARCHIVE_ROOT = 'delivery/archive';

/** Exact Evidence ref input (commit + root-relative path + content SHA-256). */
export interface StageArchiveExactRef {
  readonly commit: string;
  readonly path: string;
  readonly sha256: string;
}

/** Closed zero-write dry-run request. Brain supplies judgment; this seam verifies mechanically. */
export interface StageArchiveDryRunRequest {
  readonly stage: string;
  /** Trusted delivery-cycle identity the accepted Review ref is bound to. */
  readonly delivery_cycle_id: string;
  /** The stage's accepted Review Evidence refs — exactly ONE distinct identity. */
  readonly accepted_review_refs: readonly StageArchiveExactRef[];
  /** Trusted audit/source refs backing the review read (non-empty required). */
  readonly trusted_source_refs: readonly string[];
  /** Canonical project root identity supplied by the calling context. */
  readonly canonical_root: string;
  /**
   * The external exact ref of this call's `p5-archive` execution
   * authorization artifact. `commit` is mandatory: the artifact bytes are read
   * from `commit:path` (never the worktree) and verified BEFORE any target
   * Stage/MES/inventory read.
   */
  readonly execution_authorization: StageArchiveExactRef;
}

export type StageArchiveBlockageCode =
  | 'REVIEW_REF_INVALID'
  | 'REVIEW_REF_AMBIGUOUS'
  | 'REVIEW_NON_PASS'
  | 'TRUSTED_SOURCE_REFS_EMPTY'
  | 'TARGET_OPEN_HUMAN_REQUIRED'
  | 'TARGET_STAGE_NOT_CLEANED'
  | 'WORKTREE_DIRTY'
  | 'INVENTORY_REFUSE_ITEM'
  | 'INVENTORY_UNREADABLE'
  | 'ARCHIVE_DESTINATION_OCCUPIED'
  | 'ARCHIVE_DESTINATION_EXISTED'
  | 'MES_UNREADABLE'
  | 'NO_TRACKED_FILES';

export interface StageArchiveBlockage {
  readonly code: StageArchiveBlockageCode;
  readonly reason: string;
}

export type StageArchiveClassification = 'tracked' | 'untracked' | 'ignored';
/**
 * Exactly two dispositions: a TRACKED file is archived, and EVERY non-tracked
 * Stage-directory item (ignored / untracked / symlink / unclassifiable) is
 * REFUSED. There is deliberately no "retain" class: the accepted Plan requires
 * refusing ignored/untracked content that carries no reliable Git/evidence ref
 * (S32-D-T01, PO-S32-D-01) and requires the archive to be a FULL-Stage
 * same-relative-path pure rename (PO-S32-D-02), so a successful archive always
 * moved the complete Stage directory. Keeping any item behind would leave
 * unreferenced Stage content under delivery/stages and break the D→E handoff.
 */
export type StageArchiveDisposition = 'archive' | 'refuse';

export interface StageArchiveInventoryEntry {
  readonly path: string;
  readonly classification: StageArchiveClassification;
  readonly disposition: StageArchiveDisposition;
  readonly reason?: string;
}

export interface StageArchivePlannedRename {
  readonly source: string;
  readonly destination: string;
}

export interface StageArchiveOpenHumanRequired {
  readonly finding_ref: string;
  readonly stage_id?: string;
  readonly blocks_target_stage: boolean;
}

export interface StageArchiveSliceState {
  readonly slice_id: string;
  readonly state: string;
  readonly cleanup_pending?: boolean;
}

export interface StageArchiveDryRunResult {
  readonly stage: string;
  readonly cycle_key: string;
  readonly archive_root: string;
  readonly review_verdict: 'PASS' | 'NON_PASS';
  readonly archivable: boolean;
  readonly inventory: readonly StageArchiveInventoryEntry[];
  readonly planned_renames: readonly StageArchivePlannedRename[];
  readonly open_human_required: readonly StageArchiveOpenHumanRequired[];
  readonly slice_states: readonly StageArchiveSliceState[];
  readonly blockages: readonly StageArchiveBlockage[];
}

export interface StageArchiveMoveRecord {
  readonly source: string;
  readonly destination: string;
  readonly blob: string;
  readonly mode: string;
}

export interface StageArchiveExecuteResult {
  readonly pre_commit_head: string;
  readonly commit_sha: string;
  readonly commit_message: string;
  readonly cycle_key: string;
  readonly moved: readonly StageArchiveMoveRecord[];
}

/** Actual durable state after a failed archive transaction (never reset). */
export interface StageArchiveActualState {
  readonly head: string;
  readonly staged_paths: readonly string[];
  readonly moved_sources: readonly string[];
}

export class StageArchiveError extends Error {
  public readonly code: 'STAGE_ARCHIVE.REQUEST_INVALID' | 'STAGE_ARCHIVE.NOT_ARCHIVABLE' | 'STAGE_ARCHIVE.EXECUTE_FAILED';
  public readonly blockages?: readonly StageArchiveBlockage[];
  public readonly actual?: StageArchiveActualState;

  constructor(
    code: StageArchiveError['code'],
    message: string,
    extras: { blockages?: readonly StageArchiveBlockage[]; actual?: StageArchiveActualState } = {},
  ) {
    super(message);
    this.name = 'StageArchiveError';
    this.code = code;
    this.blockages = extras.blockages;
    this.actual = extras.actual;
  }
}

// ---------------------------------------------------------------------------
// Mechanical helpers
// ---------------------------------------------------------------------------

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** lstat-based existence: a DANGLING SYMLINK occupies its path (fs.existsSync misses it). */
function destinationOccupied(absolute: string): boolean {
  try {
    fs.lstatSync(absolute);
    return true;
  } catch {
    return false;
  }
}

function runGit(root: string, args: readonly string[]): string {
  try {
    return execFileSync('git', [...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    throw new StageArchiveError('STAGE_ARCHIVE.EXECUTE_FAILED', `git ${args.join(' ')} failed: ${errorText(error)}`);
  }
}

function splitNul(output: string): string[] {
  return output.split('\u0000').filter((entry) => entry.length > 0);
}

function requestFail(message: string): never {
  throw new StageArchiveError('STAGE_ARCHIVE.REQUEST_INVALID', message);
}

/** Closed request validation — fail closed typed BEFORE any read. */
function validateRequest(request: StageArchiveDryRunRequest): void {
  if (typeof request !== 'object' || request === null) requestFail('request must be an object');
  for (const key of Object.keys(request as unknown as Record<string, unknown>)) {
    if (
      ![
        'stage',
        'delivery_cycle_id',
        'accepted_review_refs',
        'trusted_source_refs',
        'canonical_root',
        'execution_authorization',
      ].includes(key)
    ) {
      requestFail(`unknown request field ${JSON.stringify(key)} (closed schema)`);
    }
  }
  if (typeof request.stage !== 'string' || !STAGE_RE.test(request.stage)) {
    requestFail(`stage must match /^S\\d+$/, received ${JSON.stringify(request.stage)}`);
  }
  if (typeof request.delivery_cycle_id !== 'string' || !CYCLE_KEY_RE.test(request.delivery_cycle_id)) {
    requestFail(
      `delivery_cycle_id must be a canonical trusted cycle-key path segment, received ${JSON.stringify(request.delivery_cycle_id)}`,
    );
  }
  if (!Array.isArray(request.accepted_review_refs) || request.accepted_review_refs.length === 0) {
    requestFail('accepted_review_refs must be a non-empty array of exact Evidence refs');
  }
  for (const [index, ref] of request.accepted_review_refs.entries()) {
    if (
      typeof ref !== 'object' ||
      ref === null ||
      typeof ref.commit !== 'string' ||
      !SHA1_RE.test(ref.commit) ||
      typeof ref.path !== 'string' ||
      ref.path.length === 0 ||
      CONTROL_CHARS_RE.test(ref.path) ||
      typeof ref.sha256 !== 'string' ||
      !SHA256_RE.test(ref.sha256)
    ) {
      requestFail(`accepted_review_refs[${index}] must be a closed {commit, path, sha256} exact ref`);
    }
  }
  if (!Array.isArray(request.trusted_source_refs)) {
    requestFail('trusted_source_refs must be a string array');
  }
  for (const [index, ref] of request.trusted_source_refs.entries()) {
    if (typeof ref !== 'string' || ref.length === 0 || CONTROL_CHARS_RE.test(ref)) {
      requestFail(`trusted_source_refs[${index}] must be a non-empty string without control characters`);
    }
  }
  if (typeof request.canonical_root !== 'string' || request.canonical_root.length === 0) {
    requestFail('canonical_root must be the calling context\'s canonical project root identity');
  }
  const authorization = request.execution_authorization;
  if (
    typeof authorization !== 'object' ||
    authorization === null ||
    Object.keys(authorization as unknown as Record<string, unknown>).some((key) => !['commit', 'path', 'sha256'].includes(key)) ||
    typeof authorization.commit !== 'string' ||
    !SHA1_RE.test(authorization.commit) ||
    typeof authorization.path !== 'string' ||
    authorization.path.length === 0 ||
    CONTROL_CHARS_RE.test(authorization.path) ||
    typeof authorization.sha256 !== 'string' ||
    !SHA256_RE.test(authorization.sha256)
  ) {
    requestFail(
      'execution_authorization must be a closed {commit, path, sha256} exact ref — a {path, sha256} pair is not an authorization',
    );
  }
}

function stageDir(stage: string): string {
  return `${STAGE_ARCHIVE_STAGE_DIR}/${stage}`;
}

function archiveRoot(cycleKey: string, stage: string): string {
  return `${STAGE_ARCHIVE_ROOT}/${cycleKey}/${stage}`;
}

/**
 * Walk the Stage directory read-only. Symlinks are reported SEPARATELY (never
 * recursed into, never treated as plain files — P5 archive never moves a
 * symlink) and unreadable directories are reported (fail closed, never
 * silently skipped — a skipped directory would make the inventory incomplete).
 */
interface StageWalk {
  readonly files: readonly string[];
  readonly symlinks: readonly string[];
  readonly unreadable: readonly string[];
}

function walkStageDirectory(root: string, relative: string): StageWalk {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(path.join(root, relative), { withFileTypes: true });
  } catch {
    return { files: [], symlinks: [], unreadable: [relative] };
  }
  const files: string[] = [];
  const symlinks: string[] = [];
  const unreadable: string[] = [];
  for (const entry of entries) {
    const child = relative.length === 0 ? entry.name : `${relative}/${entry.name}`;
    if (entry.isSymbolicLink()) {
      symlinks.push(child);
    } else if (entry.isDirectory()) {
      const nested = walkStageDirectory(root, child);
      files.push(...nested.files);
      symlinks.push(...nested.symlinks);
      unreadable.push(...nested.unreadable);
    } else {
      files.push(child);
    }
  }
  return { files, symlinks, unreadable };
}

/** Actual durable state of a (possibly partially moved) transaction. */
function readActualState(root: string, sources: readonly string[]): StageArchiveActualState {
  let head = '<unavailable>';
  try {
    head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch {
    // Keep the placeholder; the head is genuinely unreadable.
  }
  let staged: string[] = [];
  try {
    staged = splitNul(
      execFileSync('git', ['diff', '--cached', '--name-only', '-z', '--no-renames', '--'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );
  } catch {
    staged = [];
  }
  const movedSources = sources.filter((source) => !fs.existsSync(path.join(root, source)));
  return { head, staged_paths: staged.sort(), moved_sources: [...movedSources].sort() };
}

/**
 * Published Evidence units are the durable home of the non-Execute planning /
 * review / terminal / HR-resolution facts. The execute-detail projection's
 * HUMAN_REQUIRED origin oracle and cleanup selection close ONLY over the
 * merged view set (durable MES facts + Evidence-rebuilt views) — the same
 * shape every other consumer assembles. Reading durable facts alone would
 * silently under-detect open HUMAN_REQUIRED conditions, so this collector
 * rebuilds the views for EVERY published unit under the Stage evidence layout
 * (read-only, at HEAD, through the single relation owner).
 */
function collectPublishedEvidenceViews(root: string): readonly MesFactEnvelope[] {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const unitPaths = runGit(root, ['ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', 'delivery/stages', 'delivery/evidence'])
    .split('\u0000')
    .filter((entry) => entry.length > 0)
    .filter((entry) => entry.includes('/evidence/'))
    // The execute-detail projection derives open HUMAN_REQUIRED conditions and
    // cleanup state from the accepted GENERATION origins (planning PVR/PA) and
    // HR resolutions. Review findings are NOT CV findings (their rebuilt view
    // carries no closed verifier_verdict; the Review verdict itself is verified
    // separately from the request's exact ref), so review/terminal units stay
    // out of this merged view set.
    .filter((entry) => {
      const family = parseEvidenceUnitPath(entry).family;
      return family === 'planning' || family === 'human-required';
    });
  // Group every published unit of one (stage|delivery, cycle) subject into ONE
  // binding resolution — the same single-owner relation closure the publish
  // side assembles — so the same fact rebuilt from two units collapses
  // idempotently instead of duplicating inside the merged view set.
  const groups = new Map<string, { subject: EvidenceSubject; refs: { commit: string; path: string; sha256: string }[] }>();
  for (const relative of unitPaths) {
    const parsed = parseEvidenceUnitPath(relative);
    const sha256 = createHash('sha256')
      .update(
        execFileSync('git', ['show', `${head}:${relative}`], { cwd: root, encoding: 'buffer', stdio: ['ignore', 'pipe', 'pipe'] }),
      )
      .digest('hex');
    const key = `${parsed.subject.kind}:${parsed.subject.kind === 'stage' ? parsed.subject.stage_id : ''}:${parsed.subject.delivery_cycle_id}`;
    const group = groups.get(key) ?? { subject: parsed.subject, refs: [] };
    group.refs.push({ commit: head, path: relative, sha256 });
    groups.set(key, group);
  }
  const views: MesFactEnvelope[] = [];
  for (const group of groups.values()) {
    views.push(
      ...resolveEvidenceBindingViews(
        root,
        { evidence_refs: [...group.refs].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)), subject: group.subject },
        [],
      ),
    );
  }
  return views;
}

function readExecuteDetail(root: string): { detail?: MesExecuteDetail; error?: string } {
  try {
    const durable = new MesSnapshotStore(root).read();
    const views = collectPublishedEvidenceViews(root);
    return { detail: projectExecuteDetail(mergeEvidenceViews(durable, views)) };
  } catch (error) {
    return { error: errorText(error) };
  }
}

function lsTreeAt(root: string, ref: string, relative: string): { mode: string; blob: string } | undefined {
  const line = runGit(root, ['ls-tree', ref, '--', relative]).trim();
  if (line.length === 0) return undefined;
  const tab = line.indexOf('\t');
  const meta = tab === -1 ? line : line.slice(0, tab);
  const parts = meta.split(' ');
  if (parts.length !== 3) return undefined;
  return { mode: parts[0], blob: parts[2] };
}

// ---------------------------------------------------------------------------
// P5 public dry-run (zero-write)
// ---------------------------------------------------------------------------

/** Zero-write dry-run: verify and report; never move, stage or commit. */
export function planStageArchive(root: string, request: StageArchiveDryRunRequest): StageArchiveDryRunResult {
  validateRequest(request);
  if (canonicalPathWithinRoot(root, '.') === null) {
    requestFail('root is not a canonical project root');
  }
  // Early authorization tripwire: the `p5-archive` exact-ref artifact and the
  // target-root isolation are verified BEFORE the accepted Review, MES,
  // inventory or worktree state is read (S38-A-T01). A refusal here performs
  // no Git/MES change and touches no target business state.
  assertStageOperationAuthorization(root, {
    stage: request.stage,
    delivery_cycle_id: request.delivery_cycle_id,
    operation: 'p5-archive',
    canonical_root: request.canonical_root,
    execution_authorization: request.execution_authorization,
  });
  const blockages: StageArchiveBlockage[] = [];
  const stagePath = stageDir(request.stage);
  const rootPath = archiveRoot(request.delivery_cycle_id, request.stage);

  // ---- Unique accepted Review three-axis PASS source, by exact ref ----
  let reviewVerdict: 'PASS' | 'NON_PASS' = 'NON_PASS';
  const distinctRefs = new Set(
    request.accepted_review_refs.map((ref) => `${ref.commit}@${ref.path}@${ref.sha256}`),
  );
  if (request.trusted_source_refs.length === 0) {
    blockages.push({
      code: 'TRUSTED_SOURCE_REFS_EMPTY',
      reason: 'no trusted audit/source refs supplied — the accepted Review source cannot be verified (无可信审计引用不可归档)',
    });
  }
  if (distinctRefs.size !== 1) {
    blockages.push({
      code: 'REVIEW_REF_AMBIGUOUS',
      reason: `the accepted Review PASS source must be exactly ONE distinct exact ref identity, found ${distinctRefs.size}`,
    });
  } else if (request.trusted_source_refs.length > 0) {
    const ref = request.accepted_review_refs[0];
    try {
      const unit = readEvidenceUnit(root, {
        commit: ref.commit,
        path: ref.path,
        sha256: ref.sha256,
        scope: { kind: 'stage', stage_id: request.stage, delivery_cycle_id: request.delivery_cycle_id },
        trusted_source_refs: [...request.trusted_source_refs],
      });
      const familyUnit = validateReviewFamilyUnit(unit);
      const pass = familyUnit.facts.some((fact) => fact.fact_kind === 'stage');
      reviewVerdict = pass ? 'PASS' : 'NON_PASS';
      if (!pass) {
        blockages.push({
          code: 'REVIEW_NON_PASS',
          reason: `the accepted Review unit is not a three-axis PASS acceptance (fact kinds: ${familyUnit.facts
            .map((fact) => fact.fact_kind)
            .join(', ')}) — FINDINGS/BLOCKED stages are not archivable`,
        });
      }
    } catch (error) {
      const detail = error instanceof EvidenceError ? `${error.code}: ${error.message}` : errorText(error);
      blockages.push({
        code: 'REVIEW_REF_INVALID',
        reason: `the accepted Review ref did not verify as a stage-scoped Review Evidence unit: ${detail}`,
      });
    }
  }

  // ---- MES-derived target-stage conditions (open HR / cleanup / repair) ----
  const openHumanRequired: StageArchiveOpenHumanRequired[] = [];
  const sliceStates: StageArchiveSliceState[] = [];
  const mes = readExecuteDetail(root);
  if (mes.detail === undefined) {
    blockages.push({
      code: 'MES_UNREADABLE',
      reason: `the MES store could not be read, so the absence of target-stage open HUMAN_REQUIRED conditions and cleanup state cannot be proven: ${mes.error}`,
    });
  } else {
    for (const condition of mes.detail.open_human_required ?? []) {
      const blocksTargetStage = condition.stage_id === request.stage;
      openHumanRequired.push({
        finding_ref: condition.finding_ref,
        ...(condition.stage_id !== undefined ? { stage_id: condition.stage_id } : {}),
        blocks_target_stage: blocksTargetStage,
      });
      if (blocksTargetStage) {
        blockages.push({
          code: 'TARGET_OPEN_HUMAN_REQUIRED',
          reason: `the target Stage carries an OPEN HUMAN_REQUIRED condition (${condition.finding_ref}) — not archivable`,
        });
      }
    }
    for (const slice of mes.detail.slices) {
      if (!slice.slice_id.startsWith(`${request.stage}-`)) continue;
      sliceStates.push({
        slice_id: slice.slice_id,
        state: slice.state,
        ...(slice.cleanup_pending === true ? { cleanup_pending: true } : {}),
      });
      if (slice.state !== 'CLEANED') {
        blockages.push({
          code: 'TARGET_STAGE_NOT_CLEANED',
          reason: `Slice ${slice.slice_id} is ${slice.state}${
            slice.cleanup_pending === true ? ' (cleanup_pending)' : ''
          } — the target Stage is not fully cleaned up (active repair/replan/integration included)`,
        });
      }
    }
  }

  // ---- Real worktree cleanliness (ignored files are not dirt) ----
  const dirty = splitNul(runGit(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).map((entry) =>
    entry.replace(/^.. /, '').split('\u0000')[0],
  );
  if (dirty.length > 0) {
    blockages.push({
      code: 'WORKTREE_DIRTY',
      reason: `the real worktree is not clean (dirty/active repair): ${dirty.slice(0, 10).join(', ')}${
        dirty.length > 10 ? `, … (${dirty.length} total)` : ''
      }`,
    });
  }

  // ---- Complete Stage inventory: tracked / untracked / ignored ----
  const tracked = splitNul(runGit(root, ['ls-files', '-z', '--', stagePath]));
  const untracked = new Set(splitNul(runGit(root, ['ls-files', '-z', '--others', '--exclude-standard', '--', stagePath])));
  const ignored = new Set(
    splitNul(runGit(root, ['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=all', '--', stagePath]))
      .filter((entry) => entry.startsWith('!! '))
      .map((entry) => entry.slice(3).split('\u0000')[0]),
  );
  if (tracked.length === 0) {
    blockages.push({
      code: 'NO_TRACKED_FILES',
      reason: `the Stage directory ${stagePath}/ carries no tracked file — nothing to archive`,
    });
  }
  const walk = walkStageDirectory(root, stagePath);
  if (walk.unreadable.length > 0) {
    blockages.push({
      code: 'INVENTORY_UNREADABLE',
      reason: `Stage-directory content could not be read — the inventory is incomplete, fail closed (never silently skipped): ${walk.unreadable.join(', ')}`,
    });
  }
  // R1: symlinks (tracked or untracked) are NEVER moved — P5 refuse, typed.
  const symlinks = new Set(walk.symlinks);
  // R2: ignored/untracked classification closes over path PREFIXES — when an
  // ancestor directory is ignored, EVERY file below it is ignored (git lists
  // `!! dir/` in directory form, not each nested file).
  const ignoredRoots = new Set([...ignored].map((value) => value.replace(/\/$/, '')));
  const isIgnoredPath = (file: string): boolean => {
    if (ignoredRoots.has(file)) return true;
    let cut = file.lastIndexOf('/');
    while (cut !== -1) {
      if (ignoredRoots.has(file.slice(0, cut))) return true;
      cut = file.lastIndexOf('/', cut - 1);
    }
    return false;
  };
  const inventory: StageArchiveInventoryEntry[] = [];
  const seen = new Set<string>();
  for (const file of [...tracked, ...walk.files, ...walk.symlinks].sort()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const symlinkRefusal = symlinks.has(file)
      ? { disposition: 'refuse' as const, reason: 'symbolic link — P5 archive never moves symlinks (tracked or untracked, refuse typed)' }
      : undefined;
    if (tracked.includes(file)) {
      inventory.push(
        symlinkRefusal !== undefined
          ? { path: file, classification: 'tracked', ...symlinkRefusal }
          : { path: file, classification: 'tracked', disposition: 'archive' },
      );
    } else if (isIgnoredPath(file)) {
      inventory.push(
        symlinkRefusal !== undefined
          ? { path: file, classification: 'ignored', ...symlinkRefusal }
          : {
              path: file,
              classification: 'ignored',
              disposition: 'refuse',
              reason:
                'ignored file without a reliable Git/evidence ref — refuse (never OS-moved, and never archived as a partial Stage)',
            },
      );
    } else if (untracked.has(file)) {
      inventory.push(
        symlinkRefusal !== undefined
          ? { path: file, classification: 'untracked', ...symlinkRefusal }
          : {
              path: file,
              classification: 'untracked',
              disposition: 'refuse',
              reason: 'untracked non-ignored file without a reliable Git/evidence ref — refuse, do not OS-move',
            },
      );
    } else {
      inventory.push({
        path: file,
        classification: 'untracked',
        disposition: 'refuse',
        reason: 'on-disk state could not be classified as tracked/untracked/ignored — refuse (fail closed)',
      });
    }
  }
  const refuseItems = inventory.filter((entry) => entry.disposition === 'refuse');
  if (refuseItems.length > 0) {
    blockages.push({
      code: 'INVENTORY_REFUSE_ITEM',
      reason: `unarchivable Stage-directory items (no reliable Git ref): ${refuseItems.map((entry) => `${entry.path} (${entry.reason ?? 'unclassified'})`).join(', ')}`,
    });
  }

  // ---- Planned renames + destination checks (absent, never existed) ----
  const plannedRenames: StageArchivePlannedRename[] = tracked
    .filter((source) => !symlinks.has(source))
    .slice()
    .sort()
    .map((source) => ({
      source,
      destination: `${rootPath}/${source.slice(stagePath.length + 1)}`,
    }));
  for (const rename of plannedRenames) {
    if (destinationOccupied(path.join(root, rename.destination))) {
      blockages.push({
        code: 'ARCHIVE_DESTINATION_OCCUPIED',
        reason: `the archive destination already exists on disk: ${rename.destination}`,
      });
      continue;
    }
    // A regular FILE occupying a destination parent directory blocks mkdir.
    let parent = path.posix.dirname(rename.destination);
    while (parent.startsWith(`${STAGE_ARCHIVE_ROOT}`) && parent !== STAGE_ARCHIVE_ROOT) {
      try {
        const stat = fs.lstatSync(path.join(root, parent));
        if (!stat.isDirectory()) {
          blockages.push({
            code: 'ARCHIVE_DESTINATION_OCCUPIED',
            reason: `a non-directory occupies the archive destination parent: ${parent}`,
          });
          break;
        }
      } catch {
        // Parent absent — fine, the transaction mkdir -p's it.
      }
      parent = path.posix.dirname(parent);
    }
    if (runGit(root, ['rev-list', 'HEAD', '--', rename.destination]).trim().length > 0) {
      blockages.push({
        code: 'ARCHIVE_DESTINATION_EXISTED',
        reason: `the archive destination existed in Git history (even though now deleted): ${rename.destination}`,
      });
    }
  }

  return {
    stage: request.stage,
    cycle_key: request.delivery_cycle_id,
    archive_root: rootPath,
    review_verdict: reviewVerdict,
    archivable: blockages.length === 0,
    inventory,
    planned_renames: plannedRenames,
    open_human_required: openHumanRequired,
    slice_states: sliceStates,
    blockages,
  };
}

// ---------------------------------------------------------------------------
// P5 archive transaction (Runtime-internal git mv batch + ONE boundary commit)
// ---------------------------------------------------------------------------

/**
 * Execute the full-Stage cross-directory archive: verify with a fresh dry-run
 * (zero-write), then run the Runtime-internal `git mv` batch and ONE
 * controlled `artifact-archive` boundary commit. Every failure is reported
 * typed with the ACTUAL HEAD / index / partial-move state — this function
 * never resets, unstages, stashes or deletes.
 */
export function executeStageArchive(root: string, request: StageArchiveDryRunRequest): StageArchiveExecuteResult {
  validateRequest(request);
  const dry = planStageArchive(root, request);
  const sources = dry.planned_renames.map((rename) => rename.source);
  if (!dry.archivable) {
    throw new StageArchiveError('STAGE_ARCHIVE.NOT_ARCHIVABLE', `the Stage is not archivable: ${dry.blockages
      .map((blockage) => `${blockage.code} (${blockage.reason})`)
      .join('; ')}`, {
      blockages: dry.blockages,
      actual: readActualState(root, sources),
    });
  }
  const headBefore = runGit(root, ['rev-parse', 'HEAD']).trim();
  const destinations = dry.planned_renames.map((rename) => rename.destination);
  try {
    for (const rename of dry.planned_renames) {
      fs.mkdirSync(path.dirname(path.join(root, rename.destination)), { recursive: true });
      runGit(root, ['mv', rename.source, rename.destination]);
    }
    closeGitBoundary(root, {
      boundary_type: 'artifact-archive',
      stage: request.stage,
      paths: [...sources, ...destinations].sort(),
      expected_head: headBefore,
      archive_cycle_key: request.delivery_cycle_id,
    });
  } catch (error) {
    const detail = error instanceof GitBoundaryError ? `${error.code}: ${error.message}` : errorText(error);
    throw new StageArchiveError(
      'STAGE_ARCHIVE.EXECUTE_FAILED',
      `the archive transaction failed without any reset/recovery — re-read the actual Git state before recovery: ${detail}`,
      { actual: readActualState(root, sources) },
    );
  }
  const commitSha = runGit(root, ['rev-parse', 'HEAD']).trim();
  const moved = dry.planned_renames.map((rename) => {
    const entry = lsTreeAt(root, commitSha, rename.destination);
    if (entry === undefined) {
      throw new StageArchiveError('STAGE_ARCHIVE.EXECUTE_FAILED', `the committed archive destination is missing at HEAD: ${rename.destination}`, {
        actual: readActualState(root, sources),
      });
    }
    return { source: rename.source, destination: rename.destination, blob: entry.blob, mode: entry.mode };
  });
  // A successful archive moved the COMPLETE Stage directory: the dry-run
  // refused every non-tracked item, so after the commit NOTHING may remain
  // under delivery/stages/<stage> (tracked, untracked or ignored). Content
  // that appeared between the dry-run and the commit would otherwise be
  // abandoned outside the archive; report the actual state instead of a false
  // "archived" success (never reset/delete).
  const leftovers = splitNul(
    runGit(root, ['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=all', '--', stageDir(request.stage)]),
  ).map((entry) => entry.replace(/^.. /, ''));
  if (leftovers.length > 0) {
    throw new StageArchiveError(
      'STAGE_ARCHIVE.EXECUTE_FAILED',
      `the archive commit ${commitSha} did not move the COMPLETE Stage directory — content remains under ${stageDir(request.stage)}: ${leftovers.join(', ')}`,
      { actual: readActualState(root, sources) },
    );
  }
  return {
    pre_commit_head: headBefore,
    commit_sha: commitSha,
    commit_message: `artifact-archive: ${request.stage}`,
    cycle_key: request.delivery_cycle_id,
    moved,
  };
}
