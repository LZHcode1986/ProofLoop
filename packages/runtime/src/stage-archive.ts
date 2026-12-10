/**
 * S32-D-T01 — P5 stage-archive mechanical seam (full-Stage cross-directory
 * archive + public zero-write dry-run + read-only archive protection client).
 *
 * Ownership split (.agents/contracts/brain/automation/commit-boundary.md, S32 plan):
 *  - Brain owns the archive judgment (WHICH Stage, WHEN, WHY) and supplies the
 *    exact accepted Review Evidence refs and trusted source refs.
 *  - This module owns the deterministic mechanical transaction: verify the
 *    unique accepted Review three-axis PASS source by exact ref, enumerate the
 *    complete Stage inventory (tracked / untracked / ignored) with per-item
 *    disposition, refuse untracked/ignored items without reliable Git refs,
 *    then rename EVERY tracked file from `delivery/stages/<stage>/**` into
 *    `delivery/archive/<stage>/<same-relative-path>` with the Runtime-internal
 *    `git mv` batch and ONE controlled `artifact-archive` boundary commit.
 *    (S49-A-T01) The destination is derived from the Stage identity alone —
 *    a delivery cycle key is never part of the target path; a pre-existing
 *    `<cycle-key>/<stage>/` tree is readable history and is never produced,
 *    rewritten or migrated here. The Stage's tracked inventory is closed to
 *    `plan.md` ∪ `evidence/**`; anything else is a typed refusal, so the
 *    closed set IS the refusal face (tech-spec/contracts.md#2.6.1).
 *    It never OS-moves non-tracked files and never resets/stashes/deletes on
 *    failure — failures report the actual HEAD / index / partial-move state.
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
import {
  assertStageOperationAuthorization,
  LEGACY_ACCEPTANCE_BASIS,
  realpathOrUndefined,
  validateStageAcceptanceBasisRequest,
  verifyLegacyStageAcceptanceBasis,
  type StageAcceptanceBasis,
} from './stage-operation-authorization';
import { closeGitBoundary, GitBoundaryError } from './git-boundary';
import { readEvidenceUnit } from './evidence/flow-evidence-read';
import { mergeEvidenceViews, resolveEvidenceBindingViews } from './evidence/evidence-binding';
import type { EvidenceSubject } from './evidence/flow-evidence';
import { EvidenceError } from './evidence/flow-evidence';
import { validate as validateReviewFamilyUnit } from './evidence/family-review';
import { MesSnapshotStore } from './mes/store';
// (S49-C-T01) The batch selector moved into the rotation seam's own module so
// this archive entry never depends on the retired per-batch module.
import { resolveStageBatchFacts } from './mes/working-set-selector';
import { projectExecuteDetail } from './mes/status';
import { parseEvidenceUnitPath } from './evidence/flow-evidence';
import { isReviewReportArtifactPath } from './evidence/review-report';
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

/**
 * The CLOSED request-root key set of the controlled archive (the ONE request
 * schema, consumed verbatim by `validateRequest` below).
 *
 * It is the program owner of the request-root layer for the ONE live caller of
 * the archive boundary (`wol stage-rotation`) and for the FR-022 shape query:
 * neither a second list nor a copied schema is allowed to exist. The
 * retired `mes advance --kind stage-evict` transition shares this same owner —
 * history, not a second caller. The FIXED keys are the six-field discriminated
 * pair every archive/exit call carries; the remaining members are the
 * calling-context root and the §2.6.1 exact authorization artifacts.
 */
export const STAGE_ARCHIVE_REQUEST_FIXED_KEYS: readonly string[] = [
  'stage',
  'delivery_cycle_id',
  'accepted_review_refs',
  'trusted_source_refs',
  'acceptance_basis',
  'legacy_acceptance_ref',
];

/** The closed request-root key set of the archive owner (fixed pair + context/artifacts). */
export const STAGE_ARCHIVE_REQUEST_KEYS: readonly string[] = [
  ...STAGE_ARCHIVE_REQUEST_FIXED_KEYS,
  'canonical_root',
  'execution_authorization',
  'opening',
];

/** The closed key set of ONE request-carried exact ref (`{commit, path, sha256}`). */
export const STAGE_ARCHIVE_EXACT_REF_FIELDS: readonly string[] = ['commit', 'path', 'sha256'];

/** Exact Evidence ref input (commit + root-relative path + content SHA-256). */
export interface StageArchiveExactRef {
  readonly commit: string;
  readonly path: string;
  readonly sha256: string;
}

/**
 * Closed zero-write PUBLISHED dry-run request. Brain supplies judgment; this
 * seam verifies mechanically. The Review-bearing fields are REQUIRED here —
 * the conditional absence lives on the discriminated legacy member below, so
 * the type face never has to be widened or cast to express either basis.
 */
export interface StageArchiveDryRunRequest {
  readonly stage: string;
  /** Trusted delivery-cycle identity the accepted Review ref is bound to. */
  readonly delivery_cycle_id: string;
  /**
   * The stage's accepted Review Evidence refs — exactly ONE distinct identity.
   * CONDITIONAL since S47-A-T01: a `published-review` call (the default) still
   * requires EXACTLY this shape, while a `legacy-durable-stage-support` call
   * carries NONE (absent or empty) and names `legacy_acceptance_ref` instead.
   */
  readonly accepted_review_refs: readonly StageArchiveExactRef[];
  /**
   * Trusted audit/source refs backing the review read. Required (non-empty) for
   * the published basis; optional/empty for the legacy basis, which reads no
   * Review at all.
   */
  readonly trusted_source_refs: readonly string[];
  /**
   * The conditional acceptance basis (S47-A-T01). Absent / explicit
   * `published-review` are the SAME original behavior;
   * `legacy-durable-stage-support` consumes a durable accepted-stage support for
   * a historical Stage that never published a Review.
   */
  readonly acceptance_basis?: StageAcceptanceBasis;
  /**
   * The EXACT durable stage-fact identity of the legacy accepted-stage support.
   * Present exactly for the legacy basis (and then mandatory).
   */
  readonly legacy_acceptance_ref?: string;
  /** Canonical project root identity supplied by the calling context. */
  readonly canonical_root: string;
  /**
   * The external exact ref of this call's `p5-archive` execution
   * authorization artifact. `commit` is mandatory: the artifact bytes are read
   * from `commit:path` (never the worktree) and verified BEFORE any target
   * Stage/MES/inventory read.
   */
  readonly execution_authorization: StageArchiveExactRef;
  /**
   * Optional OPENING exact ref (S46). A real-root archive REQUIRES it; the
   * original fixture request omits the field and keeps its exact behavior. It
   * is verified through the same single guard — no new entry, command or
   * bypass.
   */
  readonly opening?: StageArchiveExactRef;
}

/**
 * Closed zero-write LEGACY dry-run request (S47-A-T01). A historical Stage
 * whose acceptance is durable accepted-stage support instead of a published
 * Review: the Review-bearing fields are OPTIONAL (absent or empty) and the
 * exact durable stage-fact identity is mandatory. Discriminated from the
 * published member by the literal basis, so a lawful legacy call type-checks
 * exactly as it is sent — no cast, no placeholder Review refs.
 */
export interface StageArchiveLegacyDryRunRequest {
  readonly stage: string;
  readonly delivery_cycle_id: string;
  /** Absent or empty: the legacy basis reads no Review at all. */
  readonly accepted_review_refs?: readonly StageArchiveExactRef[];
  /** Absent or empty: no Review source is read. */
  readonly trusted_source_refs?: readonly string[];
  readonly acceptance_basis: typeof LEGACY_ACCEPTANCE_BASIS;
  /** The EXACT durable stage-fact identity of the accepted-stage support. */
  readonly legacy_acceptance_ref: string;
  readonly canonical_root: string;
  readonly execution_authorization: StageArchiveExactRef;
  readonly opening?: StageArchiveExactRef;
}

/** Both lawful shapes of this request (published review | legacy support). */
export type StageArchiveRequest = StageArchiveDryRunRequest | StageArchiveLegacyDryRunRequest;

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
  | 'INVENTORY_OUTSIDE_CLOSED_SET'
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

/**
 * (S91-C-T01 / PO-S91-C-01) §2.6.1 ③ SKIP DISCLOSURE of the merged Evidence
 * reader: the `.json` candidates at NON-controlled evidence paths whose bytes
 * are parseable JSON and carry no unit identity. They are ordinary inventory
 * artifacts — archived byte-for-byte — and every skip is reported here by
 * COUNT and PATH, never silently.
 */
export interface StageArchiveSkippedNonUnitArtifacts {
  readonly count: number;
  readonly paths: readonly string[];
}

export interface StageArchiveDryRunResult {
  readonly stage: string;
  readonly cycle_key: string;
  readonly archive_root: string;
  /**
   * The published Review verdict. CONDITIONAL (S47-A-T01): a published call
   * keeps this field byte-for-byte, while a legacy call OMITS it — a legacy
   * acceptance is never dressed as a Review verdict.
   */
  readonly review_verdict?: 'PASS' | 'NON_PASS';
  /** Present exactly for the legacy basis; absent for every published call. */
  readonly acceptance_basis?: StageAcceptanceBasis;
  /** The consumed legacy durable stage-fact identity (legacy basis only). */
  readonly legacy_acceptance_ref?: string;
  readonly archivable: boolean;
  readonly inventory: readonly StageArchiveInventoryEntry[];
  readonly planned_renames: readonly StageArchivePlannedRename[];
  readonly open_human_required: readonly StageArchiveOpenHumanRequired[];
  readonly slice_states: readonly StageArchiveSliceState[];
  /**
   * §2.6.1 ③ skip disclosure (S91-C-T01). Present EXACTLY when the merged
   * Evidence read skipped at least one non-unit artifact: the report then
   * carries the COUNT and the PATHS. Absent when nothing was skipped (so the
   * pinned pre-S91 published dry-run shape is unchanged) and absent when that
   * read failed — the archive is then refused `MES_UNREADABLE` and no skip is
   * claimed either.
   */
  readonly skipped_non_unit_artifacts?: StageArchiveSkippedNonUnitArtifacts;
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
  /**
   * The conditional acceptance basis (S47-A-T01). CONDITIONAL exactly like the
   * dry-run result: a published archive keeps its ORIGINAL field set and bytes,
   * while a legacy archive identifies the basis it consumed plus the exact
   * durable stage-fact identity — the two bases are never indistinguishable.
   */
  readonly acceptance_basis?: StageAcceptanceBasis;
  /** The consumed legacy durable stage-fact identity (legacy basis only). */
  readonly legacy_acceptance_ref?: string;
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
function validateRequest(request: StageArchiveRequest): void {
  if (typeof request !== 'object' || request === null) requestFail('request must be an object');
  const declaredKeys = Object.keys(request as unknown as Record<string, unknown>);
  const unknownKeys = declaredKeys.filter((key) => !STAGE_ARCHIVE_REQUEST_KEYS.includes(key));
  if (unknownKeys.length > 0) {
    // collect-all naming + the layer's own closed set (contracts §1.1
    // unknown-field shape): never first-fail, never a silently ignored field.
    requestFail(
      `unknown request field(s) ${unknownKeys.map((key) => JSON.stringify(key)).join(', ')} (closed request schema: ${STAGE_ARCHIVE_REQUEST_KEYS.join(', ')})`,
    );
  }
  if (typeof request.stage !== 'string' || !STAGE_RE.test(request.stage)) {
    requestFail(`stage must match /^S\\d+$/, received ${JSON.stringify(request.stage)}`);
  }
  if (typeof request.delivery_cycle_id !== 'string' || !CYCLE_KEY_RE.test(request.delivery_cycle_id)) {
    requestFail(
      `delivery_cycle_id must be a canonical trusted cycle-key path segment, received ${JSON.stringify(request.delivery_cycle_id)}`,
    );
  }
  // The conditional ACCEPTANCE BASIS (S47-A-T01). `published-review` (absent or
  // explicit) keeps the ORIGINAL exact-Review-ref shape; the legacy basis
  // carries no Review refs and names the durable support identity instead.
  const acceptance = validateStageAcceptanceBasisRequest(request);
  if (!acceptance.ok) requestFail(acceptance.reason);
  if (acceptance.selection.basis !== LEGACY_ACCEPTANCE_BASIS) {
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
  } else {
    // The legacy basis reads NO Review, so there is no Review source to back:
    // the only closed shape is "no refs" + the already-validated support
    // identity. A stray trusted ref list is still shape-checked, never used.
    if (request.trusted_source_refs !== undefined) {
      if (!Array.isArray(request.trusted_source_refs)) {
        requestFail('trusted_source_refs must be a string array');
      }
      for (const [index, ref] of request.trusted_source_refs.entries()) {
        if (typeof ref !== 'string' || ref.length === 0 || CONTROL_CHARS_RE.test(ref)) {
          requestFail(`trusted_source_refs[${index}] must be a non-empty string without control characters`);
        }
      }
    }
  }
  if (typeof request.canonical_root !== 'string' || request.canonical_root.length === 0) {
    requestFail('canonical_root must be the calling context\'s canonical project root identity');
  }
  assertRequestExactRef(request.execution_authorization, 'execution_authorization');
  // Optional OPENING exact ref (S46): only REQUIRED for a real root, so the
  // original fixture request keeps its exact closed shape.
  if (request.opening !== undefined) assertRequestExactRef(request.opening, 'opening');
}

/** One request-carried exact ref: closed `{commit, path, sha256}`, `commit` mandatory. */
function assertRequestExactRef(value: unknown, label: string): void {
  const ref = value as Partial<StageArchiveExactRef> | null;
  if (
    typeof ref !== 'object' ||
    ref === null ||
    Object.keys(ref as unknown as Record<string, unknown>).some(
      (key) => !STAGE_ARCHIVE_EXACT_REF_FIELDS.includes(key),
    ) ||
    typeof ref.commit !== 'string' ||
    !SHA1_RE.test(ref.commit) ||
    typeof ref.path !== 'string' ||
    ref.path.length === 0 ||
    CONTROL_CHARS_RE.test(ref.path) ||
    typeof ref.sha256 !== 'string' ||
    !SHA256_RE.test(ref.sha256)
  ) {
    requestFail(`${label} must be a closed {commit, path, sha256} exact ref — a {path, sha256} pair is not an authorization`);
  }
}


function stageDir(stage: string): string {
  return `${STAGE_ARCHIVE_STAGE_DIR}/${stage}`;
}
/**
 * (S49-A-T01 / PO-S49-A-01) The ONE controlled archive destination of a Stage:
 * derived from the Stage identity alone, never from a delivery cycle key.
 */
function archiveRoot(stage: string): string {
  return `${STAGE_ARCHIVE_ROOT}/${stage}`;
}

/** The Stage plan file the controlled archive migrates (Stage-relative). */
const ARCHIVE_CLOSED_SET_PLAN_FILE = 'plan.md';

/** The ONE Evidence directory of a Stage directory (Stage-relative). */
const ARCHIVE_CLOSED_SET_EVIDENCE_DIR = 'evidence';

/**
 * (S49-A-T01 / PO-S49-A-02) The closed archive set IS the refusal face. A Stage
 * directory may carry its own `plan.md` and its `evidence/**` and nothing else:
 * any other tracked entry (an independent top-level file, a sibling directory of
 * `evidence/`, the `retirement-audit/` carrier shape) refuses typed. The archive
 * never widens its range and never silently drops Stage content — Brain handles
 * the file first. The same closed set is enforced independently by the boundary
 * owner (`git-boundary.ts#assertArtifactArchiveRename`).
 */
function isClosedSetStageSuffix(stageRelative: string): boolean {
  return (
    stageRelative === ARCHIVE_CLOSED_SET_PLAN_FILE ||
    stageRelative.startsWith(`${ARCHIVE_CLOSED_SET_EVIDENCE_DIR}/`)
  );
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
// Helper-boundary path-presentation normalization: this collector hands its
// refs to the ORIGINAL exact-Evidence readers, which derive controlled paths
// from `path.relative(root, canonicalBlobPath)` and therefore need the
// canonical presentation whenever the same repository is reached through a
// realpath alias / linked worktree (a real deployment pattern). EVERY Git call
// and the binding resolution below use `base`; this is NOT a second ref
// resolver — ref bytes are verified upstream and every reader rule still
// applies.
interface CollectedEvidenceViews {
  readonly views: readonly MesFactEnvelope[];
  /**
   * §2.6.1 ③ non-unit artifacts the reader skipped — the public archive output
   * reports their COUNT and PATHS, so no skip is ever silent.
   */
  readonly skippedNonUnitArtifactPaths: readonly string[];
}

function collectPublishedEvidenceViews(root: string): CollectedEvidenceViews {
  const base = realpathOrUndefined(root) ?? root;
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: base, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const candidates = runGit(base, ['ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', 'delivery/stages', 'delivery/evidence'])
    .split('\u0000')
    .filter((entry) => entry.length > 0)
    .filter((entry) => entry.includes('/evidence/'))
    // An Evidence directory is a CONTROLLED UNIT layout, but historical fixes
    // have committed non-unit artifacts beside the units (e.g. a CV diff
    // product). The controlled unit layout itself requires the `.json` suffix
    // (owner: `evidence_path_layout`), so every OTHER name is structurally
    // incapable of being a unit: it is a plain inventory artifact, archived
    // byte-for-byte, never judged by tier and never part of the skip disclosure
    // (S91-C-T01 / PO-S91-C-01).
    .filter((entry) => entry.endsWith('.json'))
    // (S73-A-T01 / PO-S73-A-03) The Review report artifact lives in the SAME
    // stage/cycle evidence dir as the units, but it is a CONTROLLED ARTIFACT, not
    // a unit: its basename can never be a unit identity, and it carries no
    // verifier/digest view of its own (runtime.md review-result-contract). It is
    // skipped by name here — enumerating every `.json` as a unit would fail
    // closed on the artifact's own file name and make the Stage unarchivable.
    .filter((entry) => !isReviewReportArtifactPath(entry));
  // (S91-C-T01 / PO-S91-C-01; tech-spec/contracts.md#2.6.1) Every `.json`
  // candidate is judged by whether the reader can PROVE it is a unit:
  //   ① controlled unit path ⇒ the unchanged unit read + content validation;
  //   ② uncontrolled path, parseable JSON, unit identity present ⇒ fail closed
  //     (a real unit placed outside the controlled layout is never skipped);
  //   ③ uncontrolled path, parseable JSON, NO unit identity ⇒ NON-UNIT artifact:
  //     skipped here, disclosed by count + path, archived as inventory;
  //   ④ uncontrolled path, unparseable JSON ⇒ fail closed (its non-unit-ness is
  //     not provable).
  const unitPaths: string[] = [];
  const skippedNonUnitArtifactPaths: string[] = [];
  // The execute-detail projection derives open HUMAN_REQUIRED conditions and
  // cleanup state from the accepted GENERATION origins (planning PVR/PA) and
  // HR resolutions. Review findings are NOT CV findings (their rebuilt view
  // carries no closed verifier_verdict; the Review verdict itself is verified
  // separately from the request's exact ref), so review/terminal units stay
  // out of this merged view set.
  for (const candidate of candidates) {
    let parsedCandidate: ReturnType<typeof parseEvidenceUnitPath>;
    try {
      parsedCandidate = parseEvidenceUnitPath(candidate);
    } catch (pathError) {
      if (!(pathError instanceof EvidenceError) || pathError.code !== 'EVIDENCE.INVALID_PATH') throw pathError;
      const strayBlob = execFileSync('git', ['show', `${head}:${candidate}`], {
        cwd: base,
        encoding: 'buffer',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let strayContent: unknown;
      try {
        strayContent = JSON.parse(strayBlob.toString('utf8'));
      } catch (parseError) {
        throw new EvidenceError(
          'EVIDENCE.INVALID_PATH',
          `the evidence candidate ${candidate} is not at a controlled unit path and its bytes are not parseable JSON (${errorText(
            parseError,
          )}), so the reader cannot prove it is not a unit — fail closed (tech-spec/contracts.md#2.6.1 ④)`,
        );
      }
      if (carriesEvidenceUnitIdentity(strayContent)) {
        throw new EvidenceError(
          'EVIDENCE.INVALID_PATH',
          `the evidence candidate ${candidate} is not at a controlled unit path but carries unit identity (family + subject + facts) — a unit placed outside the controlled layout is refused, never skipped (tech-spec/contracts.md#2.6.1 ②)`,
        );
      }
      skippedNonUnitArtifactPaths.push(candidate);
      continue;
    }
    if (parsedCandidate.family !== 'planning' && parsedCandidate.family !== 'human-required') continue;
    unitPaths.push(candidate);
  }
  // Group every published unit of one (stage|delivery, cycle) subject into ONE
  // binding resolution — the same single-owner relation closure the publish
  // side assembles — so the same fact rebuilt from two units collapses
  // idempotently instead of duplicating inside the merged view set.
  const groups = new Map<string, { subject: EvidenceSubject; refs: { commit: string; path: string; sha256: string }[] }>();
  // The exact blob of each collected unit is kept so the declared basis refs
  // can be re-read at their own commits AFTER the single owner has validated the
  // unit (S80-A-T01): a validated unit is never trusted about the blobs its
  // rebuilt generation derives from.
  const publishedUnitBlobs: { path: string; blob: Buffer }[] = [];
  for (const relative of unitPaths) {
    const parsed = parseEvidenceUnitPath(relative);
    const blob = execFileSync('git', ['show', `${head}:${relative}`], { cwd: base, encoding: 'buffer', stdio: ['ignore', 'pipe', 'pipe'] });
    const sha256 = createHash('sha256').update(blob).digest('hex');
    publishedUnitBlobs.push({ path: relative, blob });
    const key = `${parsed.subject.kind}:${parsed.subject.kind === 'stage' ? parsed.subject.stage_id : ''}:${parsed.subject.delivery_cycle_id}`;
    const group = groups.get(key) ?? { subject: parsed.subject, refs: [] };
    group.refs.push({ commit: head, path: relative, sha256 });
    groups.set(key, group);
  }
  const views: MesFactEnvelope[] = [];
  // Only units the owner read REALLY accepted are basis-verified: a unit the
  // owner refused (or never read) is refused by that same owner read, so this
  // check never has to invent a verdict about content it could not validate.
  const ownerReadUnitPaths = new Set<string>();
  for (const group of groups.values()) {
    views.push(
      ...resolveEvidenceBindingViews(
        base,
        { evidence_refs: [...group.refs].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)), subject: group.subject },
        [],
      ),
    );
    for (const ref of group.refs) ownerReadUnitPaths.add(ref.path);
  }
  // (S80-A-T01 / PO-S80-A-01, PO-S80-A-02) The owner read + rebuild completed,
  // so every collected blob is a validated closed unit: its DECLARED basis refs
  // are now re-read from Git and compared against their own digests. A unit
  // whose internal `basis[0].sha256` was changed still reads as a legal unit,
  // but rebuilds an ACCEPTED generation with a different Plan digest and makes
  // the still-open HUMAN_REQUIRED whose origin closes on the real generation
  // vanish from the merged view — the precheck would then report
  // `archivable = true` while a human decision is unclosed. Failing here is a
  // typed refusal before any `git mv` / commit / MES write.
  assertCollectedUnitBasisVerifiable(
    base,
    publishedUnitBlobs.filter((unit) => ownerReadUnitPaths.has(unit.path)),
  );
  return { views, skippedNonUnitArtifactPaths: [...skippedNonUnitArtifactPaths].sort() };
}

/**
 * (S91-C-T01 / PO-S91-C-01) §2.6.1 ② UNIT IDENTITY: a document carrying the
 * `family` + `subject` + `facts` triple IS a unit, whatever its path claims.
 * This is a PRESENCE test only — the reader REFUSES such a document, so content
 * validation never gains a second authority here.
 */
function carriesEvidenceUnitIdentity(candidate: unknown): boolean {
  if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
  const record = candidate as Record<string, unknown>;
  return 'family' in record && 'subject' in record && 'facts' in record;
}

/** Exact Git blob digest at `ref:path` — the SAME exact-ref rule the publish side applies to every declared basis ref. */
function exactBlobDigest(base: string, ref: string, relative: string): string {
  return createHash('sha256')
    .update(
      execFileSync('git', ['cat-file', '-p', `${ref}:${relative}`], { cwd: base, encoding: 'buffer', stdio: ['ignore', 'pipe', 'pipe'] }),
    )
    .digest('hex');
}

/**
 * (S80-A-T01 / PO-S80-A-01, PO-S80-A-02) Declared-basis integrity of the
 * published units this precheck collects.
 *
 * The exact reader proves each unit's OWN content SHA-256 — nothing about the
 * blobs its rebuilt durable facts are derived from (`family-planning` /
 * `family-human-required` build the accepted generation's `plan_digest` from
 * the unit's internal `basis[0]`). A unit whose declared digest was changed
 * therefore still reads back as a legal unit and rebuilds a DIFFERENT accepted
 * generation, and the open `HUMAN_REQUIRED` whose origin closes on the real
 * generation silently leaves the merged view — the precheck would report
 * `archivable = true` while a human decision is still unclosed.
 *
 * Each closed `basis` entry is itself an EXACT ref, so it is re-read from Git at
 * its OWN commit/path and its content digest compared with the declared one:
 * the SAME exact-ref rule the publish side already applies to every declared
 * basis ref (an unresolvable or digest-mismatched basis ref is a typed refusal,
 * never a silent skip). This runs AFTER the single owner read, so every unit
 * here is already a validated closed unit; it adds no state, field, pointer,
 * cache or second currentness verdict.
 */
function assertCollectedUnitBasisVerifiable(
  base: string,
  units: readonly { readonly path: string; readonly blob: Buffer }[],
): void {
  for (const unit of units) {
    const parsed = JSON.parse(unit.blob.toString('utf8')) as {
      readonly basis?: readonly { readonly ref?: unknown; readonly path?: unknown; readonly sha256?: unknown }[];
    };
    for (const [index, entry] of (parsed.basis ?? []).entries()) {
      if (typeof entry.ref !== 'string' || typeof entry.path !== 'string' || typeof entry.sha256 !== 'string') {
        throw new EvidenceError(
          'EVIDENCE.INVALID_BASIS',
          `published Evidence unit ${unit.path} basis[${index}] is not a closed exact ref — the evidence basis is not verifiable (证据依据不可验证)`,
        );
      }
      let observed: string;
      try {
        observed = exactBlobDigest(base, entry.ref, entry.path);
      } catch (error) {
        throw new EvidenceError(
          'EVIDENCE.READ_FAILED',
          `published Evidence unit ${unit.path} declares basis[${index}] ${entry.ref}:${entry.path}, but that exact Git blob is not readable (${errorText(error)}) — the evidence basis is not verifiable (证据依据不可验证)`,
        );
      }
      if (observed !== entry.sha256) {
        throw new EvidenceError(
          'EVIDENCE.DIGEST_MISMATCH',
          `published Evidence unit ${unit.path} declares basis[${index}] ${entry.ref}:${entry.path} with content SHA-256 ${entry.sha256}, but the referenced Git blob's content SHA-256 is ${observed} — the evidence basis is not verifiable (证据依据不可验证)`,
        );
      }
    }
  }
}

/**
 * The CURRENT durable set plus the merged (durable + published Evidence view)
 * set the execute-detail projection closes over. Both are read ONCE so the
 * result-state gate below reprojects the SAME current relation minus the
 * retired Stage batch — never a second, independent read.
 */
interface StageArchiveExecuteState {
  readonly durable: readonly MesFactEnvelope[];
  readonly merged: readonly MesFactEnvelope[];
  /** §2.6.1 ③ — the non-unit artifacts this read skipped (count + paths reported). */
  readonly skippedNonUnitArtifactPaths: readonly string[];
}

function readExecuteState(root: string): { state?: StageArchiveExecuteState; error?: string } {
  try {
    // MES/evidence reads inside this detail projection use the ORIGINAL exact
    // readers, which need the canonical path presentation (alias / linked
    // worktree); this is path normalization only, not a second ref resolver.
    const mesRoot = realpathOrUndefined(root) ?? root;
    const durable = new MesSnapshotStore(mesRoot).read();
    const collected = collectPublishedEvidenceViews(mesRoot);
    return {
      state: {
        durable,
        merged: mergeEvidenceViews(durable, collected.views),
        skippedNonUnitArtifactPaths: collected.skippedNonUnitArtifactPaths,
      },
    };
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
export function planStageArchive(root: string, request: StageArchiveRequest): StageArchiveDryRunResult {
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
    ...(request.opening !== undefined ? { opening: request.opening } : {}),
  });
  const blockages: StageArchiveBlockage[] = [];
  const stagePath = stageDir(request.stage);
  const rootPath = archiveRoot(request.stage);
  const acceptedReviewRefs = request.accepted_review_refs ?? [];
  const trustedSourceRefs = request.trusted_source_refs ?? [];
  const acceptance = validateStageAcceptanceBasisRequest(request);
  const basisSelection = acceptance.ok ? acceptance.selection : requestFail(acceptance.reason);
  const legacyAcceptance = basisSelection.basis === LEGACY_ACCEPTANCE_BASIS;
  const legacyAcceptanceRef = basisSelection.legacy_acceptance_ref;
  if (legacyAcceptance && legacyAcceptanceRef === undefined) {
    requestFail('legacy_acceptance_ref is required for the legacy-durable-stage-support acceptance basis');
  }
  if (legacyAcceptance) {
    // The legacy acceptance basis is proven HERE: after the original guard and
    // BEFORE the accepted-Review / MES-detail / inventory business reads and
    // any write. The empty-refs shape pass above is NOT a success and never
    // skips the support / classification / no-Review / cycle legs.
    verifyLegacyStageAcceptanceBasis(root, {
      stage: request.stage,
      delivery_cycle_id: request.delivery_cycle_id,
      legacy_acceptance_ref: legacyAcceptanceRef as string,
    });
  }

  // ---- Unique accepted Review three-axis PASS source, by exact ref ----
  // PUBLISHED basis only: the legacy basis reads NO Review at all and never
  // fabricates a verdict.
  let reviewVerdict: 'PASS' | 'NON_PASS' = 'NON_PASS';
  if (!legacyAcceptance) {
    const distinctRefs = new Set(acceptedReviewRefs.map((ref) => `${ref.commit}@${ref.path}@${ref.sha256}`));
    if (trustedSourceRefs.length === 0) {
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
    } else if (trustedSourceRefs.length > 0) {
      const ref = acceptedReviewRefs[0];
      try {
        // The SAME repository may be presented through a realpath alias or a
        // linked worktree; the ORIGINAL exact-Evidence reader derives its
        // controlled path from `path.relative(root, canonicalBlobPath)`, so it
        // needs the canonical presentation. This is path-presentation
        // normalization only — NOT a second ref resolver: the ref's commit
        // reachability/blob/digest were already verified, and the reader still
        // enforces its own exact path/byte rules below.
        const evidenceRoot = realpathOrUndefined(root) ?? root;
        const unit = readEvidenceUnit(evidenceRoot, {
          commit: ref.commit,
          path: ref.path,
          sha256: ref.sha256,
          scope: { kind: 'stage', stage_id: request.stage, delivery_cycle_id: request.delivery_cycle_id },
          trusted_source_refs: [...trustedSourceRefs],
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
  }

  // ---- MES-derived target-stage conditions (open HR / cleanup / repair) ----
  const openHumanRequired: StageArchiveOpenHumanRequired[] = [];
  const sliceStates: StageArchiveSliceState[] = [];
  let skippedNonUnitArtifacts: StageArchiveSkippedNonUnitArtifacts | undefined;
  const mes = readExecuteState(root);
  if (mes.state === undefined) {
    blockages.push({
      code: 'MES_UNREADABLE',
      reason: `the MES store could not be read, so the absence of target-stage open HUMAN_REQUIRED conditions and cleanup state cannot be proven: ${mes.error}`,
    });
  } else {
    if (mes.state.skippedNonUnitArtifactPaths.length > 0) {
      skippedNonUnitArtifacts = {
        count: mes.state.skippedNonUnitArtifactPaths.length,
        paths: [...mes.state.skippedNonUnitArtifactPaths],
      };
    }
    // The CURRENT-state observation (unchanged): open HUMAN_REQUIRED stays a
    // current-state judgement, and `slice_states` stays an honest report of the
    // slices the durable set carries RIGHT NOW.
    const currentDetail = projectExecuteDetail(mes.state.merged);
    for (const condition of currentDetail.open_human_required ?? []) {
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
    for (const slice of currentDetail.slices) {
      if (!slice.slice_id.startsWith(`${request.stage}-`)) continue;
      sliceStates.push({
        slice_id: slice.slice_id,
        state: slice.state,
        ...(slice.cleanup_pending === true ? { cleanup_pending: true } : {}),
      });
    }
    // The slice GATE reads the RESULT state, never the current state: archive
    // runs immediately before this Stage's whole batch leaves the hot set, so a
    // slice that is only kept non-CLEANED by the batch's own facts must not
    // block its own archive. The batch is resolved by the ONE stage selector
    // and the resulting set is REPROJECTED through the same public
    // execute-detail owner — a per-fact "is it inside the batch" trace would
    // disagree with the projection whenever the two selectors diverge.
    const batch = resolveStageBatchFacts(mes.state.durable, request.stage, request.delivery_cycle_id);
    const batchIds = new Set(batch.map((fact) => fact.fact_id));
    const resultingDetail = projectExecuteDetail(mes.state.merged.filter((fact) => !batchIds.has(fact.fact_id)));
    for (const slice of resultingDetail.slices) {
      if (!slice.slice_id.startsWith(`${request.stage}-`)) continue;
      if (slice.state !== 'CLEANED') {
        blockages.push({
          code: 'TARGET_STAGE_NOT_CLEANED',
          reason: `Slice ${slice.slice_id} is ${slice.state}${
            slice.cleanup_pending === true ? ' (cleanup_pending)' : ''
          } after this Stage batch is removed — the target Stage is not fully cleaned up (active repair/replan/integration included)`,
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
  // (S49-A-T01 / PO-S49-A-02) The closed set is an EXPLICIT boundary, never an
  // observation ("currently only two kinds of file exist"). The untracked /
  // ignored / symlink / unreadable refusals below keep their own dispositions —
  // the closed-set judgement never short-circuits them.
  const outsideClosedSet = tracked.filter((file) => !isClosedSetStageSuffix(file.slice(stagePath.length + 1)));
  if (outsideClosedSet.length > 0) {
    blockages.push({
      code: 'INVENTORY_OUTSIDE_CLOSED_SET',
      reason: `the Stage directory carries tracked content outside the closed archive set (${ARCHIVE_CLOSED_SET_PLAN_FILE} ∪ ${ARCHIVE_CLOSED_SET_EVIDENCE_DIR}/**): ${outsideClosedSet.join(', ')} — Brain must handle that content first; the archive neither widens its range nor drops it`,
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

  // (S49-A-T01 / PO-S49-A-03 layers ①②) The archive ROOT is the canonical
  // destination of a FULL-STAGE archive, so a second archive of the same Stage is
  // refused at the ROOT — independently of the per-file destination checks below.
  // Those stay (a per-file line of defence) but may never substitute for this
  // judgement: with a fresh suffix set every per-file check passes while the ROOT
  // is still the same single-use destination.
  if (destinationOccupied(path.join(root, rootPath))) {
    blockages.push({
      code: 'ARCHIVE_DESTINATION_OCCUPIED',
      reason: `the archive root already exists on disk: ${rootPath}`,
    });
  }
  if (runGit(root, ['rev-list', 'HEAD', '--', rootPath]).trim().length > 0) {
    blockages.push({
      code: 'ARCHIVE_DESTINATION_EXISTED',
      reason: `the archive root existed in Git history (even though now deleted): ${rootPath}`,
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
    ...(legacyAcceptance
      ? {
          acceptance_basis: LEGACY_ACCEPTANCE_BASIS,
          legacy_acceptance_ref: legacyAcceptanceRef,
        }
      : { review_verdict: reviewVerdict }),
    archivable: blockages.length === 0,
    inventory,
    planned_renames: plannedRenames,
    open_human_required: openHumanRequired,
    slice_states: sliceStates,
    ...(skippedNonUnitArtifacts !== undefined ? { skipped_non_unit_artifacts: skippedNonUnitArtifacts } : {}),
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
export function executeStageArchive(root: string, request: StageArchiveRequest): StageArchiveExecuteResult {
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
    // The basis the DRY-RUN actually verified (single source, never re-derived):
    // a legacy result is distinguishable from a published one field by field.
    ...(dry.acceptance_basis === LEGACY_ACCEPTANCE_BASIS
      ? {
          acceptance_basis: LEGACY_ACCEPTANCE_BASIS,
          legacy_acceptance_ref: dry.legacy_acceptance_ref,
        }
      : {}),
  };
}
