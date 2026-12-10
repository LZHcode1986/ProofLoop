/**
 * S71-A-T01 — the ONE repository-internal executable entry of the Stage archive
 * (`tech-spec/contracts.md#/entities/stage-archive-single-command-contract`
 * §2.6.4 "台账 A5"; judgement of record `tech-spec/acceptance.md#/entities/E2E-80`
 * and `#/entities/E2E-86`).
 *
 * What this entry IS
 * ------------------
 * A TOOL-LAYER orchestration of five steps, in this order:
 *
 *   1. `preflight`      — assemble the acceptance identity, scan the pre-archive
 *                         residual readers, and run the EXISTING controlled
 *                         archive owner's zero-write dry-run;
 *   2. `git-mv`         — the owner's exact `git mv` batch (observed through the
 *                         owner's own typed Runtime-half result);
 *   3. `boundary-commit`— the owner's ONE controlled `artifact-archive` commit
 *                         (same typed result, reported as its own step);
 *   4. `stage-rotation` — the ONE existing public `wol stage-rotation` call
 *                         (`runWol`), whose Runtime half performs 2+3 and whose
 *                         MES half is the existing working-set exit;
 *   5. `verify`         — an independent post-commit read-back (parent commit,
 *                         blob/mode/suffix equality, source absence, working-set
 *                         counts).
 *
 * A "single command" here means ONE invocation of THIS entry (the executable
 * wrapper is `scripts/stage-archive.mjs`). It is NOT a business CLI domain or
 * operation: it registers nothing, adds no MES fact kind / schema field, and
 * the CLI closed domain registry is untouched
 * (`.agents/contracts/brain/automation/runtime.md#/entities/public-mechanical-cli` "归档能力不新增 CLI
 * domain"). There is deliberately no second Gate, no state machine, no queue,
 * no retry and no durable state of this entry.
 *
 * What this entry deliberately does NOT own
 * -----------------------------------------
 *  - the archive judgement itself: the `p5-archive` §2.6.1 authorization
 *    artifacts, the target-root classification, the closed inventory, the
 *    dirty gate, the destination history rule and the commit are the EXISTING
 *    owner's (`stage-archive.ts` / `git-boundary.ts`); this entry CALLS them and
 *    forwards their typed refusals verbatim;
 *  - the working-set exit: the §4.5 cleanup readability gate, the §2.6.2
 *    terminal ordering precondition, the batch re-resolution under the lock and
 *    every admission closure rule belong to `mes/mes-working-set-exit.ts`
 *    through `wol stage-rotation`; this entry never pre-checks or re-derives
 *    them;
 *  - a second validation semantics: the entry validates only its OWN closed
 *    request root (plus a path-safety guard for the Stage identity, exactly the
 *    shape `mes-advance-stage-evict.ts` already uses) and then forwards the
 *    assembled request to the owners unchanged. Every owner refusal keeps its
 *    own code.
 *
 * The one thing that is genuinely the entry's own is ASSEMBLY (§2.6.4 "自动装配"):
 * `accepted_review_refs` / `trusted_source_refs` / `acceptance_basis` are read
 * from the repository itself instead of being hand-typed by the caller — using
 * the pre-archive path presentation and the parent commit of the archive commit,
 * which is exactly the pre-archive HEAD the entry observed before asking the
 * owner to move anything.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as path from 'node:path';

import {
  LEGACY_ACCEPTANCE_BASIS,
  PUBLISHED_ACCEPTANCE_BASIS,
  realpathOrUndefined,
  StageOperationAuthorizationError,
  type StageAcceptanceBasis,
} from './stage-operation-authorization';
import { EvidenceBindingError, rebuildEvidenceBindingViews } from './evidence/evidence-binding';
import { EvidenceError, parseEvidenceUnitPath, type EvidenceUnit } from './evidence/flow-evidence';
import { readEvidenceUnit } from './evidence/flow-evidence-read';
import { isDurableAcceptedStageSupport } from './mes/cycle';
import { MesSnapshotStore } from './mes/store';
import type { MesFactEnvelope } from './mes/types';
import {
  planStageArchive,
  StageArchiveError,
  STAGE_ARCHIVE_ROOT,
  STAGE_ARCHIVE_STAGE_DIR,
  type StageArchiveBlockage,
  type StageArchiveExactRef,
  type StageArchivePlannedRename,
  type StageArchiveRequest,
  type StageArchiveSkippedNonUnitArtifacts,
} from './stage-archive';
import { runWol, WolError, type WolColumn, type WolOutcome } from './wol';

// ---------------------------------------------------------------------------
// Closed shapes
// ---------------------------------------------------------------------------

/**
 * The CLOSED request root of the entry. `stage` / `delivery_cycle_id` /
 * `description` are required (§2.6.4 "归档请求字段速查": single-line
 * `description`, `stage`, `delivery_cycle_id`), the two §2.6.1 authorization
 * artifacts are forwarded EXACTLY as the caller supplied them (external exact
 * refs are never assembled from the worktree), and `paths` / `legacy_acceptance_ref`
 * are optional declarations that must agree with what the entry derives.
 */
export const STAGE_ARCHIVE_COMMAND_REQUEST_KEYS: readonly string[] = [
  'stage',
  'delivery_cycle_id',
  'description',
  'canonical_root',
  'execution_authorization',
  'opening',
  'paths',
  'legacy_acceptance_ref',
];

export interface StageArchiveCommandRequest {
  readonly stage: string;
  readonly delivery_cycle_id: string;
  /**
   * The Brain-supplied single-line archive description. It is the entry's own
   * request field: the `artifact-archive` boundary owner derives its canonical
   * commit message from `stage` and REFUSES a free-form description, so the
   * entry validates (1..200 characters, no control characters / newline) and
   * echoes it in the typed result instead of forwarding it into a request the
   * owner would refuse.
   */
  readonly description: string;
  readonly canonical_root: string;
  /**
   * §2.6.1 `p5-archive` execution authorization — an EXTERNAL exact ref.
   *
   * OPTIONAL ONLY FOR THE ROUTINE FORM (form ①, `tech-spec/contracts.md#2.6.1`
   * 形态①): when this field is absent and no `opening` is carried, the entry
   * DERIVES the execution authorization from the Stage's own formal three-axis
   * PASS Review unit (the same exact ref it assembled as the acceptance source)
   * and submits it inside the SAME archive transaction. A request carrying
   * `opening` (form ② batch retirement) MUST carry this artifact — the routine
   * form never derives an authorization for a batch request.
   */
  readonly execution_authorization?: StageArchiveExactRef;
  /** §2.6.1 opening artifact — required by the owner for a real root. */
  readonly opening?: StageArchiveExactRef;
  /**
   * OPTIONAL declared rename set (root-relative sources). When present it must
   * be EXACTLY the owner's rename set — one missing or extra member is a typed
   * refusal before any change. When absent the entry derives it from the
   * owner's own dry-run.
   */
  readonly paths?: readonly string[];
  /**
   * OPTIONAL exact durable accepted-stage support identity (the legacy basis).
   * When absent the entry derives the UNIQUE support from the current durable
   * set. It is needed to replay the SAME lawful request after the exit removed
   * that very identity from the active face — the replay then carries the
   * identical value instead of inventing one.
   */
  readonly legacy_acceptance_ref?: string;
}

/** The five steps, in the fixed order of §2.6.4. */
export const STAGE_ARCHIVE_COMMAND_STEPS = [
  'preflight',
  'git-mv',
  'boundary-commit',
  'stage-rotation',
  'verify',
] as const;

export type StageArchiveCommandStep = (typeof STAGE_ARCHIVE_COMMAND_STEPS)[number];

/** Closed refusal vocabulary of the ENTRY (owner codes travel inside). */
export const STAGE_ARCHIVE_COMMAND_ERROR_CODES = [
  'STAGE_ARCHIVE_COMMAND.REQUEST_INVALID',
  'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_MISSING',
  'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_AMBIGUOUS',
  'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_UNREADABLE',
  'STAGE_ARCHIVE_COMMAND.PREFLIGHT_REFUSED',
  'STAGE_ARCHIVE_COMMAND.RUNTIME_REJECTED',
  'STAGE_ARCHIVE_COMMAND.MES_REJECTED',
  'STAGE_ARCHIVE_COMMAND.VERIFY_FAILED',
] as const;

export type StageArchiveCommandErrorCode = (typeof STAGE_ARCHIVE_COMMAND_ERROR_CODES)[number];

/** The assembled acceptance identity (never caller-typed Review refs). */
export interface StageArchiveAssembledAcceptance {
  readonly acceptance_basis: StageAcceptanceBasis;
  readonly accepted_review_refs: readonly StageArchiveExactRef[];
  readonly trusted_source_refs: readonly string[];
  readonly legacy_acceptance_ref?: string;
  /**
   * Where the assembled `commit` comes from. `archive-commit-parent` IS the
   * pre-archive HEAD the entry observed; the archive commit the owner creates
   * is its direct child (verified in step 5).
   */
  readonly ref_commit_role: 'archive-commit-parent';
}

/** One residual pre-archive reader (test or doc) still naming the old path. */
export interface StageArchiveResidualStaleReader {
  readonly path: string;
  readonly match_count: number;
}

/**
 * The pre-archive scan result (§2.6.4 "迁移前扫描仍按旧路径读取的测试与文档并
 * 如实列出（不自动改写）"). `text` is rendered from the ONE fixed constant below,
 * so the entry and any asserted output cannot drift.
 */
export interface StageArchiveResidualStaleScan {
  readonly marker: typeof RESIDUAL_STALE_COMMENTS_MARKER;
  readonly text: string;
  readonly readers: readonly StageArchiveResidualStaleReader[];
}

/** The ONE fixed marker + prose of the residual scan (§2.6.4 lockstep). */
export const RESIDUAL_STALE_COMMENTS_MARKER = 'RESIDUAL_STALE_COMMENTS';
export const RESIDUAL_STALE_COMMENTS_TEXT =
  'RESIDUAL_STALE_COMMENTS: tracked test/doc files still read the pre-archive Stage path ' +
  'delivery/stages/<stage>/; this entry lists them verbatim and never rewrites them';

/** Render the scan output from the fixed constant (single source of the prose). */
export function renderResidualStaleComments(patterns: readonly string[], readers: readonly StageArchiveResidualStaleReader[]): string {
  const listed =
    readers.length === 0
      ? 'none'
      : readers.map((reader) => `${reader.path} (${reader.match_count} hit(s))`).join(', ');
  return `${RESIDUAL_STALE_COMMENTS_TEXT} [pattern(s): ${patterns.join(', ')}] [reader(s): ${listed}]`;
}

export type StageArchiveCommandStepRecord =
  | {
      readonly step: 'preflight';
      readonly state: 'success';
      readonly mode: 'perform' | 'already-archived';
      readonly planned_renames: readonly string[];
      readonly acceptance_basis: StageAcceptanceBasis;
      readonly residual_stale_comments: StageArchiveResidualStaleScan;
      /**
       * §2.6.1 ③ skip disclosure of the merged Evidence read (S91-C-T01).
       * Present EXACTLY when that read skipped at least one non-unit `.json`
       * artifact (count + paths); absent when nothing was skipped and on a
       * converged replay, which reads no published unit at all.
       */
      readonly skipped_non_unit_artifacts?: StageArchiveSkippedNonUnitArtifacts;
    }
  | {
      readonly step: 'git-mv';
      readonly state: 'success' | 'noop';
      readonly moved: number;
      readonly sources: readonly string[];
    }
  | {
      readonly step: 'boundary-commit';
      readonly state: 'success' | 'noop';
      readonly commit?: string;
      readonly pre_commit_head?: string;
      readonly message?: string;
    }
  | {
      readonly step: 'stage-rotation';
      readonly state: 'success';
      readonly runtime: WolColumn;
      readonly mes: WolColumn;
    }
  | {
      readonly step: 'verify';
      readonly state: 'success';
      readonly verified_files: number;
      readonly head: string;
    };

/**
 * Where the execution authorization of THIS call came from.
 *
 *  - `caller-artifact` — the caller carried the §2.6.1 exact-ref artifact
 *    (form ② batch retirement always, and any fixture-scoped call);
 *  - `stage-review-pass` — form ①: the entry derived it from this Stage's own
 *    formal three-axis PASS Review unit, submitted in the same transaction.
 */
export type StageArchiveExecutionAuthorizationOrigin = 'caller-artifact' | 'stage-review-pass';

export interface StageArchiveCommandResult {
  readonly state: 'archived' | 'already-archived';
  readonly stage: string;
  readonly delivery_cycle_id: string;
  readonly description: string;
  readonly acceptance: StageArchiveAssembledAcceptance;
  /** The §2.6.1 exact ref the owners actually consumed (derived for form ①). */
  readonly execution_authorization: StageArchiveExactRef;
  /** Whether the ref above was caller-carried or derived from the Review PASS unit. */
  readonly execution_authorization_origin: StageArchiveExecutionAuthorizationOrigin;
  readonly steps: readonly StageArchiveCommandStepRecord[];
  /** The ids that LEFT the active face this call (`[]` on a converged replay). */
  readonly removed_fact_ids: readonly string[];
  /**
   * The facts that REMAIN active after this call. Projected from the owner's
   * own `resulting_fact_count` so a replay reports the SAME number (§2.6.4
   * idempotency: "输出区分 removed / preserved" and the replay is not an error).
   */
  readonly preserved_fact_count: number;
  readonly residual_stale_comments: StageArchiveResidualStaleScan;
  /** The owner's two-column outcome, verbatim (never re-judged here). */
  readonly outcome: WolOutcome;
}

/** Typed refusal of the entry: where it happened, and what the owners said. */
export class StageArchiveCommandError extends Error {
  public readonly code: StageArchiveCommandErrorCode;
  public readonly step: StageArchiveCommandStep;
  public readonly acceptance?: StageArchiveAssembledAcceptance;
  public readonly residual_stale_comments?: StageArchiveResidualStaleScan;
  public readonly blockages?: readonly StageArchiveBlockage[];
  public readonly runtime?: WolColumn;
  public readonly mes?: WolColumn;
  public readonly reasons?: readonly string[];
  public readonly actual_head?: string;

  constructor(
    code: StageArchiveCommandErrorCode,
    step: StageArchiveCommandStep,
    message: string,
    extras: {
      acceptance?: StageArchiveAssembledAcceptance;
      residual_stale_comments?: StageArchiveResidualStaleScan;
      blockages?: readonly StageArchiveBlockage[];
      runtime?: WolColumn;
      mes?: WolColumn;
      reasons?: readonly string[];
      actual_head?: string;
    } = {},
  ) {
    super(message);
    this.name = 'StageArchiveCommandError';
    this.code = code;
    this.step = step;
    this.acceptance = extras.acceptance;
    this.residual_stale_comments = extras.residual_stale_comments;
    this.blockages = extras.blockages;
    this.runtime = extras.runtime;
    this.mes = extras.mes;
    this.reasons = extras.reasons;
    this.actual_head = extras.actual_head;
  }
}

// ---------------------------------------------------------------------------
// Mechanical helpers (read-only)
// ---------------------------------------------------------------------------

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function git(root: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function gitBuffer(root: string, args: readonly string[]): Buffer {
  return execFileSync('git', [...args], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
}

function splitNul(output: string): string[] {
  return output.split('\u0000').filter((entry) => entry.length > 0);
}

function headOf(root: string): string {
  return git(root, ['rev-parse', 'HEAD']).trim();
}

/** Boolean existence ONLY: does this ref track anything under the path? */
function trackedAt(root: string, ref: string, relative: string): boolean {
  return git(root, ['ls-tree', '-r', '--name-only', ref, '--', relative]).split('\n').some((line) => line.trim().length > 0);
}

interface BlobMode {
  readonly mode: string;
  readonly blob: string;
}

function blobModeAt(root: string, ref: string, relative: string): BlobMode | undefined {
  const line = git(root, ['ls-tree', ref, '--', relative]).trim();
  if (line.length === 0) return undefined;
  const [meta] = line.split('\t');
  const parts = meta.split(' ');
  return parts.length === 3 ? { mode: parts[0], blob: parts[2] } : undefined;
}

function blobSha256(root: string, ref: string, relative: string): string {
  const bytes = gitBuffer(root, ['show', `${ref}:${relative}`]);
  return createHash('sha256').update(bytes).digest('hex');
}

/** The path-safety guard only (the owner re-validates every other request field). */
const STAGE_PATH_SAFE_RE = /^S\d+$/;

function stageDir(stage: string): string {
  return `${STAGE_ARCHIVE_STAGE_DIR}/${stage}`;
}

function archiveDir(stage: string): string {
  return `${STAGE_ARCHIVE_ROOT}/${stage}`;
}

// ---------------------------------------------------------------------------
// The closed request-root validation (this entry's ONE face)
// ---------------------------------------------------------------------------

const DESCRIPTION_MAX = 200;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

function requestFail(reason: string): never {
  throw new StageArchiveCommandError('STAGE_ARCHIVE_COMMAND.REQUEST_INVALID', 'preflight', reason);
}

const EXACT_REF_FIELDS: readonly string[] = ['commit', 'path', 'sha256'];
const SHA1_RE = /^[a-f0-9]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

/** Closed external exact-ref shape — a {path, sha256} pair is never an authorization. */
function isClosedExactRef(value: unknown): value is StageArchiveExactRef {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const ref = value as Record<string, unknown>;
  const declared = Object.keys(ref);
  if (declared.length !== EXACT_REF_FIELDS.length || declared.some((key) => !EXACT_REF_FIELDS.includes(key))) return false;
  return (
    typeof ref.commit === 'string' &&
    SHA1_RE.test(ref.commit) &&
    typeof ref.path === 'string' &&
    ref.path.length > 0 &&
    !CONTROL_CHARS_RE.test(ref.path) &&
    typeof ref.sha256 === 'string' &&
    SHA256_RE.test(ref.sha256)
  );
}

/**
 * The entry's OWN closed request validation — the ONE face the tool-layer script
 * (`scripts/stage-archive.mjs`) forwards to, and the validator the Brain handoff
 * names as the consumer of `STAGE_ARCHIVE_COMMAND_REQUEST_KEYS` (§2.6.4).
 *
 * Exported so the handoff's delivered request can be FED to the real validator
 * instead of a re-derived copy of its closed set.
 */
export function validateStageArchiveCommandRequest(request: StageArchiveCommandRequest): void {
  if (typeof request !== 'object' || request === null) requestFail('the request must be an object');
  const declared = Object.keys(request as unknown as Record<string, unknown>);
  const unknown = declared.filter((key) => !STAGE_ARCHIVE_COMMAND_REQUEST_KEYS.includes(key));
  if (unknown.length > 0) {
    requestFail(
      `unknown request field(s) ${unknown.map((key) => JSON.stringify(key)).join(', ')} (closed request schema: ${STAGE_ARCHIVE_COMMAND_REQUEST_KEYS.join(', ')})`,
    );
  }
  for (const required of ['stage', 'delivery_cycle_id', 'description', 'canonical_root'] as const) {
    if ((request as unknown as Record<string, unknown>)[required] === undefined) {
      requestFail(
        `the request must carry the closed field "${required}" (closed request schema: ${STAGE_ARCHIVE_COMMAND_REQUEST_KEYS.join(', ')})`,
      );
    }
  }

  // §2.6.1 form discrimination happens on the ARTIFACTS the call carries:
  //  - carrying an opening (form ② batch retirement) requires the caller's
  //    execution_authorization artifact; the routine form never derives one for
  //    a batch request, so form ② judgement is never relaxed;
  //  - carrying NEITHER the artifact nor an opening is form ①, whose
  //    authorization the entry derives from the Stage's own Review PASS unit.
  const declaredAuthorization = (request as unknown as { readonly execution_authorization?: unknown }).execution_authorization;
  if (declaredAuthorization !== undefined && !isClosedExactRef(declaredAuthorization)) {
    requestFail(
      'execution_authorization must be a closed {commit, path, sha256} exact ref — a {path, sha256} pair is not an authorization',
    );
  }
  if (request.opening !== undefined && declaredAuthorization === undefined) {
    requestFail(
      'the request carries an opening artifact (form ② batch retirement); §2.6.1 requires the execution_authorization artifact as well — the routine form never derives an authorization for a batch request',
    );
  }
  if (typeof request.stage !== 'string' || !STAGE_PATH_SAFE_RE.test(request.stage)) {
    // Path-safety only: the archive cannot be path-addressed without a Stage
    // identity of this shape (the owner re-validates the full request).
    requestFail(`stage must be path-addressable as /^S\\d+$/, received ${JSON.stringify(request.stage)}`);
  }
  if (typeof request.delivery_cycle_id !== 'string' || request.delivery_cycle_id.length === 0) {
    requestFail('delivery_cycle_id must be the non-empty trusted cycle identity of the batch');
  }
  if (
    typeof request.description !== 'string' ||
    request.description.length === 0 ||
    request.description.length > DESCRIPTION_MAX ||
    CONTROL_CHARS_RE.test(request.description)
  ) {
    requestFail(
      `description must be ONE single line of 1..${DESCRIPTION_MAX} characters with no control characters or newline, received ${JSON.stringify(
        request.description,
      )}`,
    );
  }
  if (typeof request.canonical_root !== 'string' || request.canonical_root.length === 0) {
    requestFail('canonical_root must be the calling context\'s canonical project root identity');
  }
  if (request.paths !== undefined) {
    if (!Array.isArray(request.paths) || request.paths.length === 0) {
      requestFail('paths must be a non-empty array of root-relative Stage-inventory sources when declared');
    }
    for (const [index, entry] of request.paths.entries()) {
      if (typeof entry !== 'string' || entry.length === 0 || CONTROL_CHARS_RE.test(entry)) {
        requestFail(`paths[${index}] must be a non-empty control-free root-relative path`);
      }
    }
  }
  if (request.legacy_acceptance_ref !== undefined) {
    if (typeof request.legacy_acceptance_ref !== 'string' || request.legacy_acceptance_ref.length === 0) {
      requestFail('legacy_acceptance_ref must be the exact non-empty durable stage-fact identity when declared');
    }
  }
}

// ---------------------------------------------------------------------------
// Step 1a — acceptance ASSEMBLY (§2.6.4)
// ---------------------------------------------------------------------------

export interface StageArchiveAssemblyInput {
  readonly stage: string;
  readonly delivery_cycle_id: string;
  readonly descriptor: string;
}

/** The pre-archive commit the assembled exact refs must point at. */
/** Where the Stage inventory stands at the observed HEAD (no judgement, only existence). */
interface StageQuadrant {
  readonly stageTracked: boolean;
  readonly archiveTracked: boolean;
  readonly mode: 'perform' | 'already-archived' | 'absent';
}

function stageQuadrant(root: string, head: string, stage: string): StageQuadrant {
  const stageTracked = trackedAt(root, head, stageDir(stage));
  const archiveTracked = trackedAt(root, head, archiveDir(stage));
  if (stageTracked) return { stageTracked, archiveTracked, mode: 'perform' };
  if (archiveTracked) return { stageTracked, archiveTracked, mode: 'already-archived' };
  return { stageTracked, archiveTracked, mode: 'absent' };
}
interface PreArchiveBasis {
  readonly commit: string;
  readonly archivedAtHead: boolean;
}

/**
 * The pre-archive basis: the commit whose tree carries the Stage at its
 * `delivery/stages/<stage>/...` presentation.
 *
 *  - Stage still active  ⇒ it IS the current HEAD (the archive commit the owner
 *    creates becomes its direct child);
 *  - Stage already archived ⇒ the archive commit is the last commit that
 *    touched the pre-archive path, so ITS PARENT is the pre-archive basis. That
 *    is exactly "归档提交的父提交" for the replay of the same request.
 */
function resolvePreArchiveBasis(root: string, stage: string): PreArchiveBasis {
  const head = headOf(root);
  if (trackedAt(root, head, `${stageDir(stage)}/plan.md`) || trackedAt(root, head, stageDir(stage))) {
    return { commit: head, archivedAtHead: false };
  }
  const touching = git(root, ['rev-list', '-1', 'HEAD', '--', stageDir(stage)]).trim();
  if (touching.length === 0) {
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_MISSING',
      'preflight',
      `the repository carries no pre-archive basis for Stage ${JSON.stringify(
        stage,
      )}: neither the active Stage directory nor a commit that ever tracked it was found (nothing is inferred, nothing is selected by recency)`,
    );
  }
  let parent: string;
  try {
    parent = git(root, ['rev-parse', `${touching}^`]).trim();
  } catch {
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_MISSING',
      'preflight',
      `the commit ${touching} that removed the Stage directory ${stageDir(stage)}/ has no parent, so the archive commit's parent commit (the single pre-archive presentation) does not exist`,
    );
  }
  return { commit: parent, archivedAtHead: true };
}

interface ReviewCandidate {
  readonly path: string;
  readonly sha256: string;
}

/** Every tracked Review-family unit of this (stage, cycle) at the basis commit. */
function reviewCandidates(root: string, basis: PreArchiveBasis, stage: string, cycle: string): ReviewCandidate[] {
  const evidenceRoot = `${stageDir(stage)}/evidence`;
  const paths = splitNul(git(root, ['ls-tree', '-r', '--name-only', '-z', basis.commit, '--', evidenceRoot]));
  const candidates: ReviewCandidate[] = [];
  for (const relative of paths.sort()) {
    let parsed: ReturnType<typeof parseEvidenceUnitPath>;
    try {
      parsed = parseEvidenceUnitPath(relative);
    } catch {
      continue; // not a controlled Evidence unit path — never a candidate
    }
    if (parsed.family !== 'review' || parsed.subject.kind !== 'stage') continue;
    if (parsed.subject.stage_id !== stage || parsed.subject.delivery_cycle_id !== cycle) continue;
    if (blobModeAt(root, basis.commit, relative) === undefined) continue;
    candidates.push({ path: relative, sha256: blobSha256(root, basis.commit, relative) });
  }
  return candidates;
}

/** The unit's OWN declared provenance refs — never a guessed trusted set. */
function declaredTrustedSources(root: string, basis: PreArchiveBasis, relative: string): string[] {
  const bytes = gitBuffer(root, ['show', `${basis.commit}:${relative}`]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_UNREADABLE',
      'preflight',
      `the candidate Review unit ${relative} could not be parsed as JSON, so its declared trusted sources are unreadable: ${errorText(error)}`,
    );
  }
  const provenance = (parsed as { readonly provenance?: { readonly source_refs?: unknown } } | null)?.provenance;
  const refs = provenance?.source_refs;
  if (!Array.isArray(refs) || refs.length === 0) {
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_UNREADABLE',
      'preflight',
      `the candidate Review unit ${relative} declares no provenance.source_refs — the exact reader is never called with a fabricated trusted set`,
    );
  }
  const trusted: string[] = [];
  for (const ref of refs) {
    if (typeof ref !== 'string' || ref.length === 0 || CONTROL_CHARS_RE.test(ref)) {
      throw new StageArchiveCommandError(
        'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_UNREADABLE',
        'preflight',
        `the candidate Review unit ${relative} carries a malformed provenance source ref ${JSON.stringify(ref)}`,
      );
    }
    trusted.push(ref);
  }
  return [...new Set(trusted)].sort();
}

interface ClassifiedUnit {
  readonly candidate: ReviewCandidate;
  readonly basis: StageAcceptanceBasis;
  readonly trusted: readonly string[];
}

/**
 * Classify ONE candidate through the EXISTING predicate: the accepted-stage
 * support predicate of the working-set exit. Nothing is re-implemented here.
 * S76-A-T01: a non-PASS (FINDINGS / BLOCKED) unit is NOT a candidate at all —
 * the retired third basis used to admit it, and a FINDINGS unit must never be
 * elected as an acceptance source (it rebuilds no `stage` view).
 */
function classifyCandidate(
  root: string,
  basis: PreArchiveBasis,
  stage: string,
  cycle: string,
  candidate: ReviewCandidate,
): ClassifiedUnit | undefined {
  const trusted = declaredTrustedSources(root, basis, candidate.path);
  const subject = { kind: 'stage' as const, stage_id: stage, delivery_cycle_id: cycle };
  const exactRef: StageArchiveExactRef = { commit: basis.commit, path: candidate.path, sha256: candidate.sha256 };
  let unit: EvidenceUnit;
  try {
    unit = readEvidenceUnit(root, {
      commit: exactRef.commit,
      path: exactRef.path,
      sha256: exactRef.sha256,
      scope: subject,
      trusted_source_refs: trusted,
    });
  } catch (error) {
    if (error instanceof EvidenceError && error.code !== 'EVIDENCE.READ_FAILED') {
      // A readable unit that does not rebuild as THIS Stage/cycle's acceptance
      // evidence is not a candidate at all — never an elected one.
      return undefined;
    }
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_UNREADABLE',
      'preflight',
      `the exact read of the candidate acceptance unit ${candidate.path} could not complete (no verdict is drawn from a failed read): ${errorText(error)}`,
    );
  }
  let views: readonly MesFactEnvelope[];
  try {
    views = rebuildEvidenceBindingViews([unit], { evidence_refs: [exactRef], subject }, []);
  } catch (error) {
    // A unit whose declared sources are not bound by this exact ref, or whose
    // relation set does not rebuild, is NOT this Stage/cycle's acceptance
    // evidence — never an elected one, and never reported as a read failure.
    if (error instanceof EvidenceBindingError || error instanceof EvidenceError) return undefined;
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_UNREADABLE',
      'preflight',
      `the candidate acceptance unit ${candidate.path} could not be rebuilt (no verdict is drawn from a failed read): ${errorText(error)}`,
    );
  }
  if (views.some((view) => view.fact_kind === 'stage' && isDurableAcceptedStageSupport(view))) {
    return { candidate, basis: PUBLISHED_ACCEPTANCE_BASIS, trusted };
  }
  return undefined;
}

/** The accepted-stage support identities of this Stage inside ONE durable set. */
function legacySupportIdentities(facts: readonly MesFactEnvelope[], stage: string): string[] {
  const expectedPlanRef = `${stageDir(stage)}/plan.md`;
  return [
    ...new Set(
      facts
        .filter((fact) => fact.fact_kind === 'stage' && isDurableAcceptedStageSupport(fact))
        .filter((fact) => fact.scope?.stage_id === stage)
        .filter((fact) => fact.plan_binding?.accepted_plan_ref === expectedPlanRef)
        .map((fact) => fact.fact_id),
    ),
  ].sort();
}

type DurableSetSource = 'active-face' | 'previous-version';

interface DurableSetRead {
  readonly source: DurableSetSource;
  readonly facts: readonly MesFactEnvelope[];
}

/**
 * The ONE durable read of the legacy identity derivation: the ACTIVE face first,
 * and — only for an already-archived Stage — the store's PREVIOUS-version record
 * (the verbatim pre-write bytes the rotation itself saved).
 *
 * Why the second source exists (CV S71-A finding / PO-S71-A-03): the entry
 * derives the legacy identity on the first call, and the SAME command retires
 * that very identity together with its batch. A verbatim replay therefore cannot
 * find it on the active face any more. The store's previous-version bytes are the
 * durable record of what left the active face, so the replay reproduces the SAME
 * identity from them instead of refusing itself. It is the SAME single store and
 * the SAME accepted-support predicate — never a fabricated identity, never a
 * recency election and never a second acceptance judgement. A previous record
 * that is provably absent, or one that has itself been rotated by a later write,
 * yields a typed refusal that names the exact `legacy_acceptance_ref` to declare.
 */
function readDurableSet(store: MesSnapshotStore, mode: 'perform' | 'already-archived'): readonly DurableSetRead[] {
  let active: readonly MesFactEnvelope[];
  try {
    active = store.read();
  } catch (error) {
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_UNREADABLE',
      'preflight',
      `the current durable MES set could not be read, so the acceptance basis cannot be decided (an unreadable set is never treated as absent): ${errorText(error)}`,
    );
  }
  const sets: DurableSetRead[] = [{ source: 'active-face', facts: active }];
  if (mode !== 'already-archived') return sets;
  let previous: readonly MesFactEnvelope[] | undefined;
  try {
    previous = store.readPrevious();
  } catch (error) {
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_UNREADABLE',
      'preflight',
      `the previous-version durable record could not be read, so the replay could not reproduce the acceptance identity (an unreadable record is never treated as absent): ${errorText(error)}`,
    );
  }
  if (previous !== undefined) sets.push({ source: 'previous-version', facts: previous });
  return sets;
}

/**
 * Assemble the acceptance identity (§2.6.4). The published / dispositioned
 * basis is assembled from the pre-archive presentation of the Stage's own
 * Review unit (path = pre-archive path, commit = the archive commit's parent);
 * the legacy basis names the UNIQUE durable support identity — taken from the
 * caller's declared exact value when present, otherwise derived from the durable
 * record (active face; for an already-archived Stage also the store's own
 * previous-version record, so the SAME request replays without modifying it).
 */
function assembleAcceptance(
  root: string,
  request: StageArchiveCommandRequest,
  mode: 'perform' | 'already-archived',
): StageArchiveAssembledAcceptance {
  const basis = resolvePreArchiveBasis(root, request.stage);
  const candidates = reviewCandidates(root, basis, request.stage, request.delivery_cycle_id);
  const classified = candidates
    .map((candidate) => classifyCandidate(root, basis, request.stage, request.delivery_cycle_id, candidate))
    .filter((entry): entry is ClassifiedUnit => entry !== undefined);

  if (classified.length > 1) {
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_AMBIGUOUS',
      'preflight',
      `the (stage, cycle) carries ${classified.length} independently acceptable Review units (${classified
        .map((entry) => entry.candidate.path)
        .join(', ')}) — the assembled acceptance identity must be exactly ONE, never basis[0]`,
    );
  }
  if (classified.length === 1) {
    const chosen = classified[0];
    if (request.legacy_acceptance_ref !== undefined) {
      requestFail(
        'the request declares legacy_acceptance_ref but the Stage carries a published Review unit; the acceptance bases are mutually exclusive and never fall back into each other',
      );
    }
    return {
      acceptance_basis: chosen.basis,
      accepted_review_refs: [{ commit: basis.commit, path: chosen.candidate.path, sha256: chosen.candidate.sha256 }],
      trusted_source_refs: [...chosen.trusted],
      ref_commit_role: 'archive-commit-parent',
    };
  }

  // No Review unit: the legacy durable-support basis is the only remaining
  // lawful basis, and it must be proven by the SAME owner that consumes it.
  const declared = request.legacy_acceptance_ref;
  if (declared !== undefined) {
    return {
      acceptance_basis: LEGACY_ACCEPTANCE_BASIS,
      accepted_review_refs: [],
      trusted_source_refs: [],
      legacy_acceptance_ref: declared,
      ref_commit_role: 'archive-commit-parent',
    };
  }

  // Derive the ONE identity from the durable record(s) — the active face, and
  // for an already-archived Stage the store's own previous-version record (the
  // same command retired that identity with its batch, so a verbatim replay can
  // only reproduce it from what the store recorded as leaving).
  const store = new MesSnapshotStore(realpathOrUndefined(root) ?? root);
  const sets = readDurableSet(store, mode);
  let seen: readonly string[] = [];
  for (const set of sets) {
    const identities = legacySupportIdentities(set.facts, request.stage);
    if (identities.length > 1) {
      throw new StageArchiveCommandError(
        'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_AMBIGUOUS',
        'preflight',
        `the ${set.source} durable set carries ${identities.length} accepted-stage support identities for Stage ${JSON.stringify(
          request.stage,
        )} (${identities.join(', ')}) — an ambiguous acceptance source is never elected by order or recency`,
      );
    }
    if (identities.length === 1) {
      return {
        acceptance_basis: LEGACY_ACCEPTANCE_BASIS,
        accepted_review_refs: [],
        trusted_source_refs: [],
        legacy_acceptance_ref: identities[0],
        ref_commit_role: 'archive-commit-parent',
      };
    }
    seen = [...seen, set.source];
  }
  throw new StageArchiveCommandError(
    'STAGE_ARCHIVE_COMMAND.ACCEPTANCE_MISSING',
    'preflight',
    `the Stage carries no acceptable Review unit and no durable accepted-stage support of Stage ${JSON.stringify(
      request.stage,
    )} could be derived from ${seen.join(' / ')} — the acceptance identity is never inferred; declare the exact legacy_acceptance_ref (the durable stage-fact identity) to archive or to replay the identical request`,
  );
}

/** The §2.6.1 execution authorization actually forwarded, and where it came from. */
interface ResolvedExecutionAuthorization {
  readonly ref: StageArchiveExactRef;
  readonly origin: StageArchiveExecutionAuthorizationOrigin;
}

/**
 * Resolve the §2.6.1 execution authorization of ONE archive call.
 *
 * Form ② (an `opening` is carried) forwards the caller's artifact EXACTLY and
 * never derives anything — `validateStageArchiveCommandRequest` already refuses a form ②
 * request that omits it.
 *
 * Form ① (no `opening`) derives the authorization from the Stage's own formal
 * three-axis PASS Review unit, which is EXACTLY the exact ref the acceptance
 * assembly classified from the pre-archive basis. The ref is `commit`-reachable,
 * byte-digested and rebuilt by the existing owners inside the same transaction.
 * Without such a unit there is no routine derivation source at all, so the
 * refusal names the only lawful alternatives instead of inventing an anchor.
 */
function resolveExecutionAuthorization(
  request: StageArchiveCommandRequest,
  acceptance: StageArchiveAssembledAcceptance,
): ResolvedExecutionAuthorization {
  if (request.execution_authorization !== undefined) {
    return { ref: request.execution_authorization, origin: 'caller-artifact' };
  }
  if (request.opening !== undefined) {
    // Unreachable through `runStageArchiveCommand` (`validateStageArchiveCommandRequest`
    // refuses first); kept as an explicit guard so the routine derivation can
    // never be reached for a form ② request.
    requestFail(
      'the request carries an opening artifact; §2.6.1 form ② requires the execution_authorization artifact and never derives one',
    );
  }
  if (acceptance.acceptance_basis !== PUBLISHED_ACCEPTANCE_BASIS || acceptance.accepted_review_refs.length !== 1) {
    requestFail(
      `the routine single-Stage archive form derives its §2.6.1 execution_authorization from the Stage's own formal three-axis PASS Review unit, but the assembled acceptance basis is ${JSON.stringify(
        acceptance.acceptance_basis,
      )} (${acceptance.accepted_review_refs.length} Review ref(s)) — declare the execution_authorization artifact for the legacy / batch form`,
    );
  }
  return { ref: acceptance.accepted_review_refs[0], origin: 'stage-review-pass' };
}

/** Fold the assembled identity into the ONE archive request the owners consume. */
function archiveRequestFor(
  request: StageArchiveCommandRequest,
  acceptance: StageArchiveAssembledAcceptance,
  authorization: ResolvedExecutionAuthorization,
): StageArchiveRequest {
  const shared = {
    stage: request.stage,
    delivery_cycle_id: request.delivery_cycle_id,
    canonical_root: request.canonical_root,
    execution_authorization: authorization.ref,
    ...(request.opening !== undefined ? { opening: request.opening } : {}),
  };
  if (acceptance.acceptance_basis === LEGACY_ACCEPTANCE_BASIS) {
    return {
      ...shared,
      acceptance_basis: LEGACY_ACCEPTANCE_BASIS,
      legacy_acceptance_ref: acceptance.legacy_acceptance_ref as string,
    };
  }
  return {
    ...shared,
    acceptance_basis: acceptance.acceptance_basis,
    accepted_review_refs: [...acceptance.accepted_review_refs],
    trusted_source_refs: [...acceptance.trusted_source_refs],
  };
}

// ---------------------------------------------------------------------------
// Step 1b — pre-archive residual reader scan
// ---------------------------------------------------------------------------

/** Tracked test / doc pathspecs of the pre-archive scan (never a code surface). */
const RESIDUAL_SCAN_PATHSPECS: readonly string[] = ['*.md', '*.test.ts', '*.test.mjs'];

/**
 * List — verbatim, never rewritten — every tracked test/doc file that still
 * reads the pre-archive Stage path. Read through `git grep` at the basis commit
 * so the scan observes the pre-archive presentation (untracked / dirty content
 * never changes the answer, and the archive move cannot skew it).
 */
function scanResidualStaleReaders(root: string, stage: string, commit: string): StageArchiveResidualStaleScan {
  const pattern = `${stageDir(stage)}/`;
  const excluded = `:(exclude)${stageDir(stage)}/**`;
  let output: string;
  try {
    output = git(root, ['grep', '-F', '-l', '--full-name', '-z', '-e', pattern, commit, '--', ...RESIDUAL_SCAN_PATHSPECS, excluded]);
  } catch (error) {
    // `git grep` exits 1 when nothing matched — that is the ONLY empty result.
    const status = (error as { status?: number } | null)?.status;
    if (status === 1) output = '';
    else
      throw new StageArchiveCommandError(
        'STAGE_ARCHIVE_COMMAND.VERIFY_FAILED',
        'preflight',
        `the pre-archive residual reader scan could not complete (an unreadable scan is never reported as "no stale reader"): ${errorText(error)}`,
      );
  }
  const counts = new Map<string, number>();
  for (const entry of output.split('\u0000').filter((value) => value.length > 0)) {
    const relative = entry.startsWith(`${commit}:`) ? entry.slice(commit.length + 1) : entry;
    counts.set(relative, (counts.get(relative) ?? 0) + 1);
  }
  const readers = [...counts.entries()]
    .map(([relative, count]) => ({ path: relative, match_count: count }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const patterns = [pattern, ...RESIDUAL_SCAN_PATHSPECS, excluded];
  return {
    marker: RESIDUAL_STALE_COMMENTS_MARKER,
    text: renderResidualStaleComments(patterns, readers),
    readers,
  };
}

// ---------------------------------------------------------------------------
// Step 1c — preflight on the EXISTING owner dry-run
// ---------------------------------------------------------------------------

interface PreflightOutcome {
  readonly mode: 'perform' | 'already-archived';
  readonly planned: readonly StageArchivePlannedRename[];
  /** §2.6.1 ③ — the owner dry-run's skip disclosure (absent on a replay). */
  readonly skippedNonUnitArtifacts?: StageArchiveSkippedNonUnitArtifacts;
}

function preflight(
  root: string,
  request: StageArchiveCommandRequest,
  archiveRequest: StageArchiveRequest,
  head: string,
  mode: 'perform' | 'already-archived',
): PreflightOutcome {
  const stagePath = stageDir(request.stage);

  if (mode === 'already-archived') {
    // Converged replay: the existing owner's own idempotent forms answer
    // `success-already` + `already-exited` — the entry never re-archives.
    if (request.paths !== undefined) {
      requestFail(
        'the request declares paths but the Stage inventory already left the active face; a converged replay declares no rename set (the owner would move nothing)',
      );
    }
    return { mode: 'already-archived', planned: [] };
  }

  // The §2.6.1 required core: the Stage's `plan.md` bytes. The closed archive set
  // is `plan.md ∪ evidence/**`, and the contract names `plan.md` the 必备核心 —
  // an evidence-only directory is not a Stage output set that may be archived
  // (E2E-86 ③ / PO-S71-A-07). This is the ENTRY's preflight judgement and it is
  // taken BEFORE any change; every other inventory judgement stays the owner's.
  const planTracked = trackedAt(root, head, `${stagePath}/plan.md`);
  const dry = planStageArchive(root, archiveRequest);
  if (!planTracked) {
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.PREFLIGHT_REFUSED',
      'preflight',
      `the Stage directory ${stagePath}/ carries no tracked plan.md — the required core of a Stage archive is the plan.md bytes (§2.6.1), so an evidence-only inventory is not archivable`,
      { blockages: dry.blockages },
    );
  }
  if (!dry.archivable) {
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.PREFLIGHT_REFUSED',
      'preflight',
      `the Stage is not archivable — the existing owner's zero-write dry-run refused it: ${dry.blockages
        .map((blockage) => `${blockage.code} (${blockage.reason})`)
        .join('; ')}`,
      { blockages: dry.blockages },
    );
  }
  const derived = dry.planned_renames.map((rename) => rename.source).sort();
  if (request.paths !== undefined) {
    const declared = [...request.paths].sort();
    const mismatch = declared.length !== derived.length || declared.some((value, index) => value !== derived[index]);
    if (mismatch) {
      requestFail(
        `the declared paths are not exactly the owner's rename set (declared: ${declared.join(', ')}; derived: ${derived.join(
          ', ',
        )}) — paths must cover the exact rename set`,
      );
    }
  }
  return { mode: 'perform', planned: dry.planned_renames, skippedNonUnitArtifacts: dry.skipped_non_unit_artifacts };
}

// ---------------------------------------------------------------------------
// Step 5 — independent post-commit read-back
// ---------------------------------------------------------------------------

interface VerifyInput {
  readonly head: string;
  readonly mode: 'perform' | 'already-archived';
  readonly planned: readonly StageArchivePlannedRename[];
  readonly outcome: WolOutcome;
}

function verify(root: string, request: StageArchiveCommandRequest, input: VerifyInput): { verifiedFiles: number; head: string } {
  const stagePath = stageDir(request.stage);
  const archivePath = archiveDir(request.stage);
  const head = headOf(root);

  if (input.mode === 'perform') {
    const runtime = input.outcome.runtime as { readonly result?: unknown };
    const performed = runtime.result as
      | { readonly result?: string; readonly commit?: string; readonly pre_commit_head?: string; readonly moved?: readonly StageArchivePlannedRename[] }
      | undefined;
    const commit = performed?.commit;
    if (typeof commit !== 'string') {
      throw new StageArchiveCommandError(
        'STAGE_ARCHIVE_COMMAND.VERIFY_FAILED',
        'verify',
        'the Runtime half reported success without an archive commit — no verification can be drawn from it',
      );
    }
    const parent = git(root, ['rev-parse', `${commit}^`]).trim();
    if (parent !== input.head) {
      throw new StageArchiveCommandError(
        'STAGE_ARCHIVE_COMMAND.VERIFY_FAILED',
        'verify',
        `the archive commit ${commit} is not the direct child of the pre-archive HEAD ${input.head} (its parent is ${parent}) — the assembled acceptance refs would not point at the archive commit's parent`,
      );
    }
    if (head !== commit) {
      throw new StageArchiveCommandError(
        'STAGE_ARCHIVE_COMMAND.VERIFY_FAILED',
        'verify',
        `the archive commit ${commit} is not the current HEAD ${head} — the entry archives ONE Stage in ONE commit and never merges unrelated work`,
      );
    }
    const moved = performed?.moved ?? [];
    const movedSources = moved.map((entry) => entry.source).sort();
    const plannedSources = input.planned.map((entry) => entry.source).sort();
    if (movedSources.length !== plannedSources.length || movedSources.some((value, index) => value !== plannedSources[index])) {
      throw new StageArchiveCommandError(
        'STAGE_ARCHIVE_COMMAND.VERIFY_FAILED',
        'verify',
        `the owner moved ${movedSources.join(', ')} but the preflight rename set was ${plannedSources.join(', ')} — the boundary request did not cover the exact rename set`,
      );
    }
    for (const rename of input.planned) {
      const before = blobModeAt(root, input.head, rename.source);
      const after = blobModeAt(root, commit, rename.destination);
      if (before === undefined || after === undefined || before.blob !== after.blob || before.mode !== after.mode) {
        throw new StageArchiveCommandError(
          'STAGE_ARCHIVE_COMMAND.VERIFY_FAILED',
          'verify',
          `the archived file ${rename.destination} is not byte-identical (blob/mode) to its pre-archive source ${rename.source} (before ${JSON.stringify(
            before,
          )}, after ${JSON.stringify(after)})`,
        );
      }
      const suffix = rename.source.slice(stagePath.length + 1);
      if (rename.destination !== `${archivePath}/${suffix}`) {
        throw new StageArchiveCommandError(
          'STAGE_ARCHIVE_COMMAND.VERIFY_FAILED',
          'verify',
          `the archived destination ${rename.destination} does not preserve the relative suffix ${suffix}`,
        );
      }
    }
  }

  if (trackedAt(root, head, stagePath)) {
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.VERIFY_FAILED',
      'verify',
      `the Stage directory ${stagePath}/ is still tracked at HEAD ${head} after the rotation — the archive did not retire the active inventory`,
    );
  }
  if (!trackedAt(root, head, `${archivePath}/plan.md`)) {
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.VERIFY_FAILED',
      'verify',
      `the archive root ${archivePath}/ carries no plan.md at HEAD ${head} — the required core did not arrive in the archive`,
    );
  }
  const archivedCount = splitNul(git(root, ['ls-tree', '-r', '--name-only', '-z', head, '--', archivePath])).length;
  return { verifiedFiles: archivedCount, head };
}

/** The exit counts of the owner's MES column, read without re-judging them. */
function exitCounts(outcome: WolOutcome, root: string, request: StageArchiveCommandRequest): { removed: readonly string[]; preserved: number } {
  const mes = outcome.mes;
  const result = (mes as { readonly result?: unknown }).result as
    | { readonly state?: string; readonly removed_fact_ids?: readonly string[]; readonly resulting_fact_count?: number }
    | undefined;
  if (result === undefined || (result.state !== 'exited' && result.state !== 'already-exited')) {
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.VERIFY_FAILED',
      'verify',
      `the MES column reported success without an exited / already-exited result — no working-set outcome can be read from it: ${JSON.stringify(
        mes,
      )}`,
    );
  }
  const removed = [...(result.removed_fact_ids ?? [])];
  // The current durable set must really not carry the reported ids, and the
  // reported resulting count must equal it (an honest read, never a re-judge).
  const facts = new MesSnapshotStore(realpathOrUndefined(root) ?? root).read();
  const live = new Set(facts.map((fact) => fact.fact_id));
  const stillPresent = removed.filter((id) => live.has(id));
  if (stillPresent.length > 0) {
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.VERIFY_FAILED',
      'verify',
      `the MES column reported ${stillPresent.join(', ')} as removed, but the durable set still carries them — the exit is not what it reported`,
    );
  }
  if (typeof result.resulting_fact_count === 'number' && result.resulting_fact_count !== facts.length) {
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.VERIFY_FAILED',
      'verify',
      `the MES column reported ${result.resulting_fact_count} resulting fact(s) but the durable set carries ${facts.length}`,
    );
  }
  void request;
  return { removed, preserved: typeof result.resulting_fact_count === 'number' ? result.resulting_fact_count : facts.length };
}

// ---------------------------------------------------------------------------
// The ONE entry
// ---------------------------------------------------------------------------

/**
 * Run the ONE Stage-archive command: assemble → preflight → the existing
 * `wol stage-rotation` (whose Runtime half performs the exact `git mv` batch
 * and the ONE controlled boundary commit) → independent verification.
 *
 * Idempotent by construction: a converged replay takes the owner's own
 * `success-already` / `already-exited` forms and reports `removed_fact_ids: []`
 * with the SAME preserved count. A mid-state (archive performed, exit rejected)
 * is a typed `MES_REJECTED` refusal carrying both columns; replaying the same
 * request converges through the same owners.
 */
export function runStageArchiveCommand(root: string, request: StageArchiveCommandRequest): StageArchiveCommandResult {
  validateStageArchiveCommandRequest(request);
  const canonicalRoot = realpathOrUndefined(root) ?? root;
  const head = headOf(canonicalRoot);

  // ---- step 1: preflight (inventory quadrant → required core → assembly →
  // residual scan → owner dry-run) ----
  const quadrant = stageQuadrant(canonicalRoot, head, request.stage);
  if (quadrant.mode === 'absent') {
    // Nothing to archive: forward to the owner so ITS quadrant refusal answers.
    // The forward happens BEFORE assembly (a Stage that carries no tracked
    // inventory has no acceptance identity to assemble), writes nothing, and
    // keeps the owner's own refusal code.
    const forwardRequest = {
      stage: request.stage,
      delivery_cycle_id: request.delivery_cycle_id,
      canonical_root: request.canonical_root,
      execution_authorization: request.execution_authorization,
      ...(request.opening !== undefined ? { opening: request.opening } : {}),
    };
    let absent: WolOutcome;
    try {
      absent = runWol(canonicalRoot, { operation: 'stage-rotation', request: forwardRequest });
    } catch (error) {
      throw new StageArchiveCommandError(
        'STAGE_ARCHIVE_COMMAND.REQUEST_INVALID',
        'preflight',
        `the request did not pass the WOL entry's closed pre-read (no state was read or written): ${errorText(error)}`,
      );
    }
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.RUNTIME_REJECTED',
      'preflight',
      `the Stage carries no tracked inventory at HEAD ${head} and no archive root — the existing owner's own quadrant refusal is forwarded verbatim (zero write): ${JSON.stringify(
        absent.runtime,
      )}`,
      { runtime: absent.runtime, mes: absent.mes },
    );
  }
  if (quadrant.mode === 'perform' && !trackedAt(canonicalRoot, head, `${stageDir(request.stage)}/plan.md`)) {
    // The §2.6.1 required core, checked BEFORE the acceptance assembly and
    // before any change: `plan.md` is the core of a Stage archive, so an
    // evidence-only inventory is not archivable (E2E-86 ③ / PO-S71-A-07).
    throw new StageArchiveCommandError(
      'STAGE_ARCHIVE_COMMAND.PREFLIGHT_REFUSED',
      'preflight',
      `the Stage directory ${stageDir(request.stage)}/ carries no tracked plan.md — the required core of a Stage archive is the plan.md bytes (§2.6.1), so an evidence-only inventory is not archivable`,
    );
  }
  const acceptance = assembleAcceptance(canonicalRoot, request, quadrant.mode);
  const residual = scanResidualStaleReaders(canonicalRoot, request.stage, head);
  const authorization = resolveExecutionAuthorization(request, acceptance);
  const archiveRequest = archiveRequestFor(request, acceptance, authorization);
  let outcome: WolOutcome;
  try {
    const planned = preflight(canonicalRoot, request, archiveRequest, head, quadrant.mode);
    const preflightStep: StageArchiveCommandStepRecord = {
      step: 'preflight',
      state: 'success',
      mode: planned.mode,
      planned_renames: planned.planned.map((rename) => rename.source),
      acceptance_basis: acceptance.acceptance_basis,
      residual_stale_comments: residual,
      ...(planned.skippedNonUnitArtifacts !== undefined
        ? { skipped_non_unit_artifacts: planned.skippedNonUnitArtifacts }
        : {}),
    };

    // ---- steps 2-4: the ONE existing public rotation call ----
    try {
      outcome = runWol(canonicalRoot, { operation: 'stage-rotation', request: { ...archiveRequest } });
    } catch (error) {
      if (error instanceof WolError) {
        throw new StageArchiveCommandError(
          'STAGE_ARCHIVE_COMMAND.REQUEST_INVALID',
          'stage-rotation',
          `the assembled request did not pass the WOL entry's closed pre-read (no state was read or written): ${error.code}: ${error.message}`,
          { acceptance, residual_stale_comments: residual },
        );
      }
      throw error;
    }
    if (outcome.runtime.state === 'rejected') {
      throw new StageArchiveCommandError(
        'STAGE_ARCHIVE_COMMAND.RUNTIME_REJECTED',
        'stage-rotation',
        `the archive half refused typed before any change: ${JSON.stringify(outcome.runtime)}`,
        { acceptance, residual_stale_comments: residual, runtime: outcome.runtime, mes: outcome.mes },
      );
    }
    if (outcome.mes.state === 'rejected') {
      throw new StageArchiveCommandError(
        'STAGE_ARCHIVE_COMMAND.MES_REJECTED',
        'stage-rotation',
        `the archive half succeeded (${JSON.stringify(outcome.runtime)}), the working-set exit refused typed (${JSON.stringify(
          outcome.mes,
        )}) — the Runtime action is never rolled back; replay the same request to converge`,
        { acceptance, residual_stale_comments: residual, runtime: outcome.runtime, mes: outcome.mes },
      );
    }

    const runtimeResult = (outcome.runtime as { readonly result?: unknown }).result as
      | { readonly result?: string; readonly commit?: string; readonly pre_commit_head?: string; readonly commit_message?: string; readonly moved?: readonly StageArchivePlannedRename[] }
      | undefined;
    const performing = runtimeResult?.result === 'success-performed';
    const moved = performing ? runtimeResult?.moved ?? [] : [];

    const steps: StageArchiveCommandStepRecord[] = [
      preflightStep,
      {
        step: 'git-mv',
        state: performing ? 'success' : 'noop',
        moved: moved.length,
        sources: moved.map((entry) => entry.source),
      },
      {
        step: 'boundary-commit',
        state: performing ? 'success' : 'noop',
        ...(performing
          ? {
              commit: runtimeResult?.commit,
              pre_commit_head: runtimeResult?.pre_commit_head,
              message: runtimeResult?.commit_message,
            }
          : {}),
      },
      { step: 'stage-rotation', state: 'success', runtime: outcome.runtime, mes: outcome.mes },
    ];

    // ---- step 5: verification ----
    const verified = verify(canonicalRoot, request, {
      head,
      mode: planned.mode,
      planned: planned.planned,
      outcome,
    });
    const counts = exitCounts(outcome, canonicalRoot, request);
    steps.push({ step: 'verify', state: 'success', verified_files: verified.verifiedFiles, head: verified.head });

    return {
      state: planned.mode === 'perform' ? 'archived' : 'already-archived',
      stage: request.stage,
      delivery_cycle_id: request.delivery_cycle_id,
      description: request.description,
      acceptance,
      execution_authorization: authorization.ref,
      execution_authorization_origin: authorization.origin,
      steps,
      removed_fact_ids: counts.removed,
      preserved_fact_count: counts.preserved,
      residual_stale_comments: residual,
      outcome,
    };
  } catch (error) {
    if (error instanceof StageArchiveError) {
      throw new StageArchiveCommandError(
        'STAGE_ARCHIVE_COMMAND.RUNTIME_REJECTED',
        'preflight',
        `the existing archive owner refused typed (no reset, no retry): ${error.code}: ${error.message}`,
        { acceptance, residual_stale_comments: residual, blockages: error.blockages },
      );
    }
    if (error instanceof StageOperationAuthorizationError) {
      // The §2.6.1 authorization face answers BEFORE any business read; its own
      // code is preserved verbatim in the refusal.
      throw new StageArchiveCommandError(
        'STAGE_ARCHIVE_COMMAND.RUNTIME_REJECTED',
        'preflight',
        `the §2.6.1 authorization face refused typed before any change: ${error.code}: ${error.message}`,
        { acceptance, residual_stale_comments: residual },
      );
    }
    throw error;
  }
}

/**
 * Re-exported for the executable wrapper: the entry is invoked through a JSON
 * request, and the refusal class is what a caller maps to its exit code.
 */
export type { WolOutcome };
export { path as nodePath };
