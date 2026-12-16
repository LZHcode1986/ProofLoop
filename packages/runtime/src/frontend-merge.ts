/**
 * @proofloop/runtime — the controlled `frontend-merge` boundary
 * (S125-B-T01 / PO-S125-B-01 … PO-S125-B-08).
 *
 * Semantic owner: `.agents/contracts/brain/automation/commit-boundary.md` and
 * `tech-spec/contracts.md#/entities/frontend-delivery-boundary`（并入窗口 /
 * `frontend-merge` 受控边界）. This module owns the TWO closed forms of the ONE
 * boundary kind:
 *
 *   - `batch` — merge one independently reviewable `fe/<batch-id>` batch into
 *     the configured main branch with ONE merge commit whose TWO parents are
 *     the old main HEAD and the batch HEAD, plus ONE Git-tracked record under
 *     `delivery/frontend/<cycle>/`;
 *   - `adoption` — register the user's explicit `frontend finish` confirmation
 *     for an already delivered main-branch commit. The transaction writes ONE
 *     record and never moves business content.
 *
 * Fixed rules this module enforces mechanically (never re-judged by Brain):
 *
 *   - the caller NEVER declares a file set: the business paths come from the
 *     fixed two Git ends (`git diff --name-only main...fe/<batch-id>`), and the
 *     actual merged tree is re-verified against them;
 *   - a `frontend-review` PASS is re-readable Git material (`frontend-review/
 *     <cycle>/<batch-id>` ref, canonical blob path) and must bind the current
 *     main HEAD, the current batch HEAD and the recomputed file set — a PASS
 *     from a moved main line or a drifted batch never authorizes new content;
 *   - a merge commit is DERIVED from the record's exact parents; the record body
 *     never names its own commit;
 *   - an `adoption` requires the user's OWN message original (a `role: user`
 *     Host session entry, re-read by its exact id and digest) — Brain prose, an
 *     agent-relayed message or an unreadable entry never produces a valid
 *     confirmation;
 *   - an unchanged re-submission returns the already written record (same
 *     commit), while the same address with different content is refused.
 *
 * The main-repository write serialization is the EXISTING per-canonical-root
 * transaction lock (`mes/transaction.ts#acquireTransactionLock`), acquired by
 * the public `boundary close` adapter: this module consumes the already-held
 * lock and never opens, copies or re-implements a second lock.
 */
import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  listGitDiffPaths,
  readConfiguredMainBranch,
  readGitBlobAtCommit,
  readGitMergeBase,
  resolveGitCommit,
  resolveGitRoot,
} from './git-source';
import { frontendHandoffRecordsFromBranch, resolveFrontendHandoff } from './evidence/frontend-handoff';
import { isProtectedForWriter } from './vnext/protected-paths';
import {
  SOURCE_INTAKE_PARENT_SESSION_FILE_ENV,
  SOURCE_INTAKE_PARENT_SESSION_ID_ENV,
  selectActiveSessionBranch,
} from './evidence/source-intake-session';

// ---------------------------------------------------------------------------
// The ONE form declaration (request face + record addressing)
// ---------------------------------------------------------------------------

/**
 * The ONE boundary kind that owns this face. Declared HERE (not in the
 * `git-boundary` type list) so the read-only shape query can compare its kind
 * against the owner constant instead of holding a literal closed-set member.
 */
export const FRONTEND_MERGE_BOUNDARY_TYPE = 'frontend-merge';

/** The closed frontend-merge forms. */
export const FRONTEND_MERGE_FORMS = ['batch', 'adoption'] as const;
export type FrontendMergeForm = (typeof FRONTEND_MERGE_FORMS)[number];

/** The form discriminator field of the boundary request. */
export const FRONTEND_MERGE_FORM_FIELD = 'frontend_form';

/**
 * Every request field owned by this boundary type. Anything else travels the
 * ordinary boundary face; `stage` / `slice` / `paths` / `description` are
 * FORBIDDEN here (the file set is never caller-declared and the canonical
 * message carries ids only).
 */
export const FRONTEND_MERGE_REQUEST_FIELDS = [
  'frontend_form',
  'delivery_cycle_id',
  'handoff_commit',
  'handoff_blob_sha256',
  'batch_id',
  'batch_head',
  'review_ref',
  'finish_commit',
  'confirmation_entry_id',
] as const;

export interface FrontendMergeFormFields {
  readonly form: FrontendMergeForm;
  /** Exactly the fields this form carries (all REQUIRED). */
  readonly required: readonly string[];
  /** Every other frontend field + the ordinary-boundary fields never carried here. */
  readonly forbidden: readonly string[];
}

const FRONTEND_COMMON_FIELDS = ['delivery_cycle_id', 'handoff_commit', 'handoff_blob_sha256'] as const;

/**
 * The two forms' exact columns. This is the SINGLE declaration the request
 * validator and the read-only `shape` query render: a member moved here moves
 * both answers together (no second hand-written field list).
 */
export const FRONTEND_MERGE_FORM_FIELDS: readonly FrontendMergeFormFields[] = [
  {
    form: 'batch',
    // (S125-B-T01 / PO-S125-B-03/05, rev4 rules §B) The batch is pinned by its
    // FIXED commit SHA; `review_ref` is display-only and never authorizes.
    required: [FRONTEND_MERGE_FORM_FIELD, ...FRONTEND_COMMON_FIELDS, 'batch_id', 'batch_head'],
    forbidden: [
      'finish_commit',
      'confirmation_entry_id',
      'stage',
      'slice',
      'paths',
      'description',
      'tolerated_paths',
      'other_slice_declared_files',
      'attempt_scope',
    ],
  },
  {
    form: 'adoption',
    required: [FRONTEND_MERGE_FORM_FIELD, ...FRONTEND_COMMON_FIELDS, 'finish_commit', 'confirmation_entry_id'],
    forbidden: [
      'batch_id',
      'batch_head',
      'review_ref',
      'stage',
      'slice',
      'paths',
      'description',
      'tolerated_paths',
      'other_slice_declared_files',
      'attempt_scope',
    ],
  },
];

export const FRONTEND_MERGE_RECORD_SCHEMA = 'proofloop/frontend-merge/v1';
export const FRONTEND_REVIEW_SCHEMA = 'proofloop/frontend-review/v1';
export const FRONTEND_HANDOFF_PATH = 'tech-spec/frontend.md';
export const FRONTEND_RECORD_ROOT = 'delivery/frontend';
export const FRONTEND_REVIEW_REF_PREFIX = 'frontend-review';
export const FRONTEND_BATCH_BRANCH_PREFIX = 'fe/';

const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const FULL_GIT_OBJECT_ID = /^[0-9a-f]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

export type FrontendMergeErrorCode =
  | 'BOUNDARY.REQUEST_INVALID'
  | 'BOUNDARY.NO_CHANGES'
  | 'BOUNDARY.HEAD_MISMATCH'
  | 'BOUNDARY.BRANCH_MISMATCH'
  | 'BOUNDARY.SCOPE_VIOLATION'
  | 'BOUNDARY.COMMIT_FAILED'
  | 'BOUNDARY.POST_COMMIT_INVALID'
  | 'BOUNDARY.FRONTEND_SCOPE_UNREADABLE'
  | 'BOUNDARY.FRONTEND_REVIEW_INVALID'
  | 'BOUNDARY.FRONTEND_CONFLICT'
  | 'BOUNDARY.FRONTEND_CONFIRMATION_INVALID'
  | 'BOUNDARY.FRONTEND_REPLAY_CONFLICT';

export class FrontendMergeError extends Error {
  public readonly code: FrontendMergeErrorCode;

  constructor(code: FrontendMergeErrorCode, message: string) {
    super(message);
    this.name = 'FrontendMergeError';
    this.code = code;
  }
}

function fail(code: FrontendMergeErrorCode, message: string): never {
  throw new FrontendMergeError(code, message);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Canonical record address of one batch. */
export function frontendBatchRecordPath(deliveryCycleId: string, batchId: string): string {
  return `${FRONTEND_RECORD_ROOT}/${deliveryCycleId}/batch-${batchId}.json`;
}

/** Canonical record address of one adoption (addressed by the handoff blob digest). */
export function frontendAdoptionRecordPath(deliveryCycleId: string, handoffBlobSha256: string): string {
  return `${FRONTEND_RECORD_ROOT}/${deliveryCycleId}/adoption-${handoffBlobSha256}.json`;
}

/** Canonical read-only review PASS address (blob path INSIDE the review ref commit). */
export function frontendReviewPath(deliveryCycleId: string, batchId: string): string {
  return `${FRONTEND_REVIEW_REF_PREFIX}-records/${deliveryCycleId}/${batchId}.json`;
}

/** Canonical read-only review ref name. */
export function frontendReviewRef(deliveryCycleId: string, batchId: string): string {
  // A full ref path: the review conclusion lives OUTSIDE every branch of the
  // frontend delivery track, so a main-repository merge can only ever READ it.
  return `refs/${FRONTEND_REVIEW_REF_PREFIX}/${deliveryCycleId}/${batchId}`;
}

/** THE record root is written by this boundary only (single-writer face). */
export function isFrontendRecordPath(relative: string): boolean {
  return relative === FRONTEND_RECORD_ROOT || relative.startsWith(`${FRONTEND_RECORD_ROOT}/`);
}

// ---------------------------------------------------------------------------
// Request validation (the ONE validator the CLI / shape renderer share)
// ---------------------------------------------------------------------------

export interface FrontendMergeRequestFields {
  readonly frontend_form?: string;
  readonly delivery_cycle_id?: string;
  readonly handoff_commit?: string;
  readonly handoff_blob_sha256?: string;
  readonly batch_id?: string;
  /** The FIXED batch commit SHA (rev4 rules §B): the request never re-derives it. */
  readonly batch_head?: string;
  readonly review_ref?: string;
  readonly finish_commit?: string;
  readonly confirmation_entry_id?: string;
  readonly stage?: string;
  readonly slice?: string;
  readonly paths?: readonly string[];
  readonly description?: string;
  readonly tolerated_paths?: readonly string[];
  readonly other_slice_declared_files?: readonly string[];
  readonly attempt_scope?: string;
}

export function frontendMergeFormFields(form: FrontendMergeForm): FrontendMergeFormFields {
  const found = FRONTEND_MERGE_FORM_FIELDS.find((entry) => entry.form === form);
  if (found === undefined) fail('BOUNDARY.REQUEST_INVALID', `unknown frontend-merge form ${JSON.stringify(form)}`);
  return found;
}

function presentFields(request: FrontendMergeRequestFields): string[] {
  const record = request as unknown as Record<string, unknown>;
  return Object.keys(record).filter((key) => record[key] !== undefined);
}

/**
 * The closed request face of `frontend-merge`. Findings are `BOUNDARY.*` typed
 * refusals judged BEFORE any Git access: a mixed form, a missing field, a field
 * that belongs to the other form, or a malformed binding is a named no-write.
 */
export function validateFrontendMergeRequest(request: FrontendMergeRequestFields): void {
  const form = request.frontend_form;
  if (form === undefined) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `frontend-merge requires ${FRONTEND_MERGE_FORM_FIELD} (closed forms: ${FRONTEND_MERGE_FORMS.join('|')})`,
    );
  }
  if (!(FRONTEND_MERGE_FORMS as readonly string[]).includes(form)) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `frontend-merge form ${JSON.stringify(form)} is not one of ${FRONTEND_MERGE_FORMS.join('|')}`,
    );
  }
  const rules = frontendMergeFormFields(form as FrontendMergeForm);
  const present = presentFields(request);
  const carriedElsewhere = new Set(['boundary_type', 'expected_head', 'expected_branch', 'expected_worktree']);
  const unknown = present.filter(
    (key) => !carriedElsewhere.has(key) && !FRONTEND_MERGE_REQUEST_FIELDS.includes(key as never),
  );
  if (unknown.length > 0) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `frontend-merge carries no field(s) ${unknown.join(', ')} — the request face is closed to ${[...FRONTEND_MERGE_REQUEST_FIELDS, 'expected_head', 'expected_branch', 'expected_worktree'].join(', ')}`,
    );
  }
  const missing = rules.required.filter((key) => !present.includes(key));
  if (missing.length > 0) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `frontend-merge ${rules.form} requires ${missing.join(', ')} (closed face: ${rules.required.join(', ')})`,
    );
  }
  const foreign = rules.forbidden.filter((key) => present.includes(key));
  if (foreign.length > 0) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `frontend-merge ${rules.form} does not carry ${foreign.join(', ')} — the ${rules.form} face is ${rules.required.join(', ')}`,
    );
  }
  const cycle = request.delivery_cycle_id as string;
  if (CONTROL_CHARS_RE.test(cycle) || !SEGMENT_RE.test(cycle)) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `delivery_cycle_id ${JSON.stringify(cycle)} must be a single safe path segment`,
    );
  }
  if (!FULL_GIT_OBJECT_ID.test(request.handoff_commit as string)) {
    fail('BOUNDARY.REQUEST_INVALID', 'handoff_commit must be the exact 40-hex acceptance commit of tech-spec/frontend.md');
  }
  if (!SHA256_RE.test(request.handoff_blob_sha256 as string)) {
    fail('BOUNDARY.REQUEST_INVALID', 'handoff_blob_sha256 must be the 64-hex sha256 of the accepted handoff blob');
  }
  if (rules.form === 'batch') {
    const batchId = request.batch_id as string;
    if (!SEGMENT_RE.test(batchId)) {
      fail('BOUNDARY.REQUEST_INVALID', `batch_id ${JSON.stringify(batchId)} must be a single safe path segment`);
    }
    if (!FULL_GIT_OBJECT_ID.test(request.batch_head as string)) {
      fail('BOUNDARY.REQUEST_INVALID', 'batch_head must be the exact 40-hex commit of the independently reviewable batch');
    }
    // `review_ref` is DISPLAY ONLY (rev4 rules §B): when carried it must still be
    // the canonical address of this batch, but it never authorizes the merge.
    const canonicalRef = frontendReviewRef(cycle, batchId);
    if (request.review_ref !== undefined && request.review_ref !== canonicalRef) {
      fail(
        'BOUNDARY.REQUEST_INVALID',
        `review_ref must be the canonical review ref ${canonicalRef} (received ${JSON.stringify(request.review_ref)})`,
      );
    }
  } else {
    if (!FULL_GIT_OBJECT_ID.test(request.finish_commit as string)) {
      fail('BOUNDARY.REQUEST_INVALID', 'finish_commit must be the exact 40-hex delivered main-branch commit');
    }
    if ((request.confirmation_entry_id as string).length === 0) {
      fail('BOUNDARY.REQUEST_INVALID', 'confirmation_entry_id must name the user message original');
    }
  }
}

// ---------------------------------------------------------------------------
// Public result face (the boundary engine assembles the closed CLI result)
// ---------------------------------------------------------------------------

export interface FrontendMergeOutcome {
  readonly pre_commit_head: string;
  readonly commit_sha: string;
  readonly commit_message: string;
  readonly changed_files: readonly string[];
  readonly dirty_after: boolean;
  readonly tolerated_paths: readonly string[];
  /** True when this call returned the already written record instead of writing. */
  readonly replayed: boolean;
}

export interface FrontendMergeInput {
  /** Canonical Git root (the main repository checkout). */
  readonly gitRoot: string;
  /** The request, already validated by `validateFrontendMergeRequest`. */
  readonly request: FrontendMergeRequestFields;
  /** The pinned main-branch HEAD the caller read under the write lock. */
  readonly preCommitHead: string;
}

// ---------------------------------------------------------------------------
// Git mechanical helpers
// ---------------------------------------------------------------------------

interface GitRunOptions {
  readonly allowFailure?: boolean;
}

function git(gitRoot: string, args: readonly string[], options: GitRunOptions = {}): string {
  try {
    return execFileSync('git', [...args], {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    if (options.allowFailure === true) {
      const stdout = (error as { stdout?: string }).stdout;
      return typeof stdout === 'string' ? stdout : '';
    }
    fail('BOUNDARY.FRONTEND_SCOPE_UNREADABLE', `git ${args.join(' ')} failed: ${errorText(error)}`);
  }
}

interface GitInvocation {
  readonly ok: boolean;
  readonly stdout: string;
  readonly status: number;
}

function gitInvoke(gitRoot: string, args: readonly string[]): GitInvocation {
  try {
    const stdout = execFileSync('git', [...args], {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
    return { ok: true, stdout, status: 0 };
  } catch (error) {
    const stdout = (error as { stdout?: string }).stdout;
    const status = (error as { status?: number }).status;
    return {
      ok: false,
      stdout: typeof stdout === 'string' ? stdout : '',
      status: typeof status === 'number' ? status : -1,
    };
  }
}

function sortUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function statusDirtyPaths(gitRoot: string): string[] {
  const raw = git(gitRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const paths: string[] = [];
  const entries = raw.split('\u0000');
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const first = entry.slice(3);
    paths.push(first);
    if (status.includes('R') || status.includes('C')) {
      index += 1;
      const second = entries[index];
      if (second !== undefined && second.length > 0) paths.push(second);
    }
  }
  return sortUnique(paths);
}

function commitParents(gitRoot: string, commit: string): string[] {
  const line = git(gitRoot, ['rev-list', '--parents', '-n', '1', commit]).trim();
  const fields = line.split(/\s+/).filter((value) => value.length > 0);
  return fields.slice(1);
}

function isAncestor(gitRoot: string, ancestor: string, descendant: string): boolean {
  const run = gitInvoke(gitRoot, ['merge-base', '--is-ancestor', ancestor, descendant]);
  if (run.status === 0) return true;
  if (run.status === 1) return false;
  fail('BOUNDARY.FRONTEND_SCOPE_UNREADABLE', `cannot judge the Git ancestry of ${ancestor} .. ${descendant}`);
}

function diffPaths(gitRoot: string, from: string, to: string): string[] {
  return sortUnique(listGitDiffPaths(gitRoot, from, to));
}

function readBlobAtRev(gitRoot: string, rev: string, relative: string): string | undefined {
  const run = gitInvoke(gitRoot, ['cat-file', '-p', `${rev}:${relative}`]);
  return run.status === 0 ? run.stdout : undefined;
}

function introducingCommit(gitRoot: string, relative: string): string | undefined {
  const out = gitInvoke(gitRoot, ['log', '-1', '--format=%H', '--', relative]);
  if (out.status !== 0) return undefined;
  const value = out.stdout.trim();
  return value.length > 0 ? value : undefined;
}

function canonicalJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function readHandoffBinding(
  gitRoot: string,
  request: FrontendMergeRequestFields,
  mainHead: string,
): { readonly path: string; readonly commit: string; readonly blob_sha256: string } {
  const handoffCommit = request.handoff_commit as string;
  let resolved: string;
  try {
    resolved = resolveGitCommit(gitRoot, handoffCommit);
  } catch (error) {
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      `cannot read the accepted frontend handoff commit ${handoffCommit}: ${errorText(error)}`,
    );
  }
  if (resolved !== handoffCommit) {
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      `the frontend handoff binding must name the exact 40-hex acceptance commit (resolved ${resolved})`,
    );
  }
  if (!isAncestor(gitRoot, resolved, mainHead)) {
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      `the accepted frontend handoff commit ${resolved} is not on the configuration main branch history of ${mainHead}`,
    );
  }
  let blob: { readonly sha256: string } | undefined;
  try {
    blob = readGitBlobAtCommit(gitRoot, resolved, FRONTEND_HANDOFF_PATH);
  } catch (error) {
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      `cannot read ${FRONTEND_HANDOFF_PATH} at ${resolved}: ${errorText(error)}`,
    );
  }
  if (blob === undefined) {
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      `${FRONTEND_HANDOFF_PATH} is absent from the accepted handoff commit ${resolved} — an unaccepted draft is never the current frontend scope`,
    );
  }
  if (blob.sha256 !== request.handoff_blob_sha256) {
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      `the frontend scope binding does not match the accepted blob: request=${request.handoff_blob_sha256}, commit=${blob.sha256}`,
    );
  }
  return { path: FRONTEND_HANDOFF_PATH, commit: resolved, blob_sha256: blob.sha256 };
}

// ---------------------------------------------------------------------------
// batch form
// ---------------------------------------------------------------------------

interface PlannedCrossing {
  readonly stage: string;
  readonly path: string;
}

function planPathCrossings(gitRoot: string, files: readonly string[]): PlannedCrossing[] {
  const raw = gitInvoke(gitRoot, ['ls-tree', '-r', '--name-only', '-z', 'HEAD', 'delivery/stages']);
  if (raw.status !== 0) return [];
  const plans = raw.stdout
    .split('\u0000')
    .filter((value) => /^delivery\/stages\/S[0-9]+\/plan\.md$/.test(value));
  const archivedRaw = gitInvoke(gitRoot, ['ls-tree', '-r', '--name-only', '-z', 'HEAD', 'delivery/archive']);
  const archivedStages = new Set<string>();
  if (archivedRaw.status === 0) {
    for (const entry of archivedRaw.stdout.split('\u0000')) {
      const match = /^delivery\/archive\/(S[0-9]+)\//.exec(entry);
      if (match !== null) archivedStages.add(match[1]);
    }
  }
  const crossings: PlannedCrossing[] = [];
  for (const planPath of plans) {
    const stage = /^delivery\/stages\/(S[0-9]+)\//.exec(planPath)?.[1];
    if (stage === undefined || archivedStages.has(stage)) continue;
    const body = readBlobAtRev(gitRoot, 'HEAD', planPath);
    if (body === undefined) continue;
    for (const root of declaredStagePaths(body)) {
      if (files.some((file) => file === root || file.startsWith(`${root.replace(/\/$/, '')}/`))) {
        crossings.push({ stage, path: root });
      }
    }
  }
  const seen = new Set<string>();
  return crossings
    .filter((crossing) => {
      const key = `${crossing.stage}\u0000${crossing.path}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => (a.stage === b.stage ? a.path.localeCompare(b.path) : a.stage.localeCompare(b.stage)));
}

/** The `code_paths` / `write_paths` list members of one Stage plan text (line scan, no YAML dependency). */
function declaredStagePaths(planBody: string): string[] {
  const paths: string[] = [];
  let keyIndent: number | undefined;
  for (const line of planBody.split(/\r?\n/)) {
    const keyMatch = /^(\s*)(code_paths|write_paths):\s*$/.exec(line);
    if (keyMatch !== null) {
      keyIndent = keyMatch[1].length;
      continue;
    }
    if (keyIndent === undefined) continue;
    const itemMatch = /^(\s*)-\s+(.+?)\s*$/.exec(line);
    if (itemMatch !== null && itemMatch[1].length > keyIndent) {
      const value = itemMatch[2].replace(/^['"]|['"]$/g, '');
      if (value.length > 0) paths.push(value);
      continue;
    }
    if (line.trim().length === 0) continue;
    if (/^\s*\S/.test(line)) keyIndent = undefined;
  }
  return paths;
}


/**
 * (rev4 rules §A/§E) The merge WINDOW evidence and the cycle binding, from the
 * EXISTING S125-A handoff reader — never from a caller-chosen cycle and never
 * from "HEAD did not move": the Host session's accepted handoff record is the
 * current scope, and its cycle + blob digest must be the request's. An
 * unreadable session / absent accepted record / non-accepted scope is a NAMED
 * zero-write ("the window is unverifiable"), never a silent merge.
 */
function readAcceptedFrontendScope(gitRoot: string): {
  readonly delivery_cycle_id: string;
  readonly blobSha256: string;
  readonly acceptance_head: string;
} {
  let parsed: { readonly entries: readonly Record<string, unknown>[] };
  try {
    parsed = sessionEntries(process.env);
  } catch (error) {
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      `the accepted frontend scope cannot be read from the Host session original (${errorText(error)}) — the merge window is unverifiable, zero write`,
    );
  }
  const records = frontendHandoffRecordsFromBranch(parsed.entries);
  if (records.length === 0) {
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      'no accepted frontend handoff record exists on the active Host session branch — the current scope and the merge window are unverifiable, zero write',
    );
  }
  const newest = records[records.length - 1];
  const resolution = resolveFrontendHandoff({
    projectRoot: gitRoot,
    deliveryCycleId: newest.delivery_cycle_id,
    records,
  });
  if (resolution.status !== 'accepted') {
    const reason = 'reason' in resolution ? resolution.reason : resolution.status;
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      `the current accepted frontend handoff is not resolvable (${String(reason)}) — the merge window is unverifiable, zero write`,
    );
  }
  return {
    delivery_cycle_id: resolution.scope.delivery_cycle_id,
    blobSha256: resolution.scope.blobSha256,
    acceptance_head: resolution.scope.gitBasis.head,
  };
}

function replayOutcome(
  gitRoot: string,
  recordPath: string,
  expectedBytes: string,
  expectedParents: readonly string[],
  preCommitHead: string,
): FrontendMergeOutcome | undefined {
  const existing = readBlobAtRev(gitRoot, 'HEAD', recordPath);
  if (existing === undefined) return undefined;
  if (existing !== expectedBytes) {
    fail(
      'BOUNDARY.FRONTEND_REPLAY_CONFLICT',
      `the frontend record ${recordPath} already exists with different content — the same address never overwrites an existing record`,
    );
  }
  const commit = introducingCommit(gitRoot, recordPath);
  if (commit === undefined) {
    fail(
      'BOUNDARY.FRONTEND_REPLAY_CONFLICT',
      `the frontend record ${recordPath} exists at HEAD but its introducing commit is unreadable`,
    );
  }
  const parents = commitParents(gitRoot, commit);
  if (parents.length !== expectedParents.length || parents.some((value, index) => value !== expectedParents[index])) {
    fail(
      'BOUNDARY.FRONTEND_REPLAY_CONFLICT',
      `the frontend record ${recordPath} was not introduced by the derived transaction (parents ${parents.join(',') || '<none>'} ≠ ${expectedParents.join(',')})`,
    );
  }
  return {
    pre_commit_head: preCommitHead,
    commit_sha: commit,
    commit_message: git(gitRoot, ['log', '-1', '--format=%s', commit]).trim(),
    changed_files: diffPaths(gitRoot, `${commit}^`, commit),
    dirty_after: statusDirtyPaths(gitRoot).length > 0,
    tolerated_paths: [],
    replayed: true,
  };
}

function batchMessage(request: FrontendMergeRequestFields): string {
  return `frontend-merge: batch ${request.batch_id as string}`;
}

function adoptionMessage(request: FrontendMergeRequestFields): string {
  return `frontend-merge: adoption ${request.handoff_blob_sha256 as string}`;
}

function mergeFrontendBatch(
  input: FrontendMergeInput,
  pinnedHead: string,
  currentHead: string,
  handoff: { path: string; commit: string; blob_sha256: string },
  scope: { readonly delivery_cycle_id: string; readonly blobSha256: string },
): FrontendMergeOutcome {
  const mainHead = pinnedHead;
  const { gitRoot, request } = input;
  const deliveryCycleId = request.delivery_cycle_id as string;
  const batchId = request.batch_id as string;
  const batchBranch = `${FRONTEND_BATCH_BRANCH_PREFIX}${batchId}`;
  // (rev4 rules §B) The batch is pinned by its FIXED commit SHA: the same path
  // set with a different content is a different batch and never passes.
  const batchHead = request.batch_head as string;
  const resolvedBatch = ((): string => {
    try {
      return resolveGitCommit(gitRoot, batchHead);
    } catch (error) {
      fail(
        'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
        `the fixed frontend batch commit ${batchHead} is not readable: ${errorText(error)}`,
      );
    }
  })();
  if (resolvedBatch !== batchHead) {
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      `batch_head must be the exact 40-hex batch commit (resolved ${resolvedBatch})`,
    );
  }
  if (scope.delivery_cycle_id !== deliveryCycleId || scope.blobSha256 !== handoff.blob_sha256) {
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      `the accepted frontend scope (${scope.delivery_cycle_id}, ${scope.blobSha256}) is not this request's scope — the merge window is unverifiable (zero write)`,
    );
  }
  const diffBase = ((): string => {
    try {
      return readGitMergeBase(gitRoot, mainHead, batchHead);
    } catch (error) {
      fail('BOUNDARY.FRONTEND_SCOPE_UNREADABLE', `cannot read the batch diff base: ${errorText(error)}`);
    }
  })();
  const files = diffPaths(gitRoot, diffBase, batchHead);
  // (PO-S125-B-05) The protected surface is the EXISTING owner's
  // (`vnext/protected-paths.ts#CANONICAL_PROTECTED_ROOTS`): a batch never writes
  // a canonical protected root, and `delivery/frontend/**` belongs to this
  // boundary alone. Same source, no second list.
  const protectedHit = files.find((file) => isProtectedForWriter(file, 'frontend-merge'));
  if (protectedHit !== undefined) {
    fail(
      'BOUNDARY.SCOPE_VIOLATION',
      `the frontend batch ${batchBranch} touches the protected root ${protectedHit}; protected paths keep their existing classification — this boundary never writes them (zero write)`,
    );
  }
  const recordSurfaceHit = files.find((file) => isFrontendRecordPath(file));
  if (recordSurfaceHit !== undefined) {
    fail(
      'BOUNDARY.SCOPE_VIOLATION',
      `the frontend batch ${batchBranch} changes the record surface ${recordSurfaceHit}; delivery/frontend/** is written by this boundary alone — a batch never carries its own record`,
    );
  }
  const recordPath = frontendBatchRecordPath(deliveryCycleId, batchId);

  // (rev4 rules §D) REPLAY FIRST: read the existing record by cycle+batch (from
  // its own introducing commit on the main history), compare ONLY the fixed
  // batch SHA, and return the recorded transaction. Main/batch advance after
  // the record never invalidates a byte-identical replay.
  const existingRecordCommit = introducingCommit(gitRoot, recordPath);
  if (existingRecordCommit !== undefined) {
    const existingBytes = readBlobAtRev(gitRoot, existingRecordCommit, recordPath);
    if (existingBytes === undefined) {
      fail(
        'BOUNDARY.FRONTEND_REPLAY_CONFLICT',
        `the frontend record ${recordPath} has an introducing commit ${existingRecordCommit} but its bytes are unreadable`,
      );
    }
    let recorded: Record<string, unknown>;
    try {
      recorded = JSON.parse(existingBytes) as Record<string, unknown>;
    } catch (error) {
      fail(
        'BOUNDARY.FRONTEND_REPLAY_CONFLICT',
        `the existing frontend record ${recordPath} is not readable JSON: ${errorText(error)}`,
      );
    }
    if (recorded.batch_head !== batchHead) {
      fail(
        'BOUNDARY.FRONTEND_REPLAY_CONFLICT',
        `the frontend batch ${batchId} is recorded at ${existingRecordCommit} for batch_head ${String(recorded.batch_head)}, not the requested fixed SHA ${batchHead} — the same batch address never records different content`,
      );
    }
    // (PO-S125-B-06) Replay verifies the RECORD's own bytes against its exact
    // parents and against Git truth recomputed from the recorded two ends — a
    // tampered `files` / `diff_base` / `pre_commit_head` never authorizes a
    // replay, and the introducing commit must be exactly the recorded merge.
    const recordedParents = commitParents(gitRoot, existingRecordCommit);
    const recordedPreHead = recorded.pre_commit_head;
    const recordedDiffBase = recorded.diff_base;
    if (
      typeof recordedPreHead !== 'string' ||
      !FULL_GIT_OBJECT_ID.test(recordedPreHead) ||
      typeof recordedDiffBase !== 'string' ||
      !FULL_GIT_OBJECT_ID.test(recordedDiffBase)
    ) {
      fail(
        'BOUNDARY.FRONTEND_REPLAY_CONFLICT',
        `the existing frontend record ${recordPath} does not carry the derived pre_commit_head / diff_base — a tampered record never authorizes a replay`,
      );
    }
    if (
      recordedParents.length !== 2 ||
      recordedParents[0] !== recordedPreHead ||
      recordedParents[1] !== batchHead
    ) {
      fail(
        'BOUNDARY.FRONTEND_REPLAY_CONFLICT',
        `the record ${recordPath} at ${existingRecordCommit} was not introduced by the recorded two-parent merge (parents ${recordedParents.join(',') || '<none>'} ≠ ${recordedPreHead},${batchHead}) — a tampered or foreign commit never authorizes a replay`,
      );
    }
    const recomputedBase = ((): string => {
      try {
        return readGitMergeBase(gitRoot, recordedPreHead, batchHead);
      } catch (error) {
        fail('BOUNDARY.FRONTEND_REPLAY_CONFLICT', `cannot recompute the recorded diff base: ${errorText(error)}`);
      }
    })();
    if (recomputedBase !== recordedDiffBase) {
      fail(
        'BOUNDARY.FRONTEND_REPLAY_CONFLICT',
        `the record ${recordPath} names diff_base ${recordedDiffBase} but Git derives ${recomputedBase} from its own two ends — a tampered record never authorizes a replay`,
      );
    }
    const recomputedFiles = sortUnique(diffPaths(gitRoot, recordedDiffBase, batchHead));
    const recordedFiles = Array.isArray(recorded.files) ? sortUnique(recorded.files as string[]) : undefined;
    if (
      recordedFiles === undefined ||
      recordedFiles.length !== recomputedFiles.length ||
      recordedFiles.some((value, index) => value !== recomputedFiles[index])
    ) {
      fail(
        'BOUNDARY.FRONTEND_REPLAY_CONFLICT',
        `the record ${recordPath} declares file set ${JSON.stringify(recorded.files)} but Git recomputes ${JSON.stringify(recomputedFiles)} from the recorded two ends — a tampered record never authorizes a replay`,
      );
    }
    return {
      pre_commit_head: pinnedHead,
      commit_sha: existingRecordCommit,
      commit_message: git(gitRoot, ['log', '-1', '--format=%s', existingRecordCommit]).trim(),
      changed_files: diffPaths(gitRoot, `${existingRecordCommit}^`, existingRecordCommit),
      dirty_after: statusDirtyPaths(gitRoot).length > 0,
      tolerated_paths: [],
      replayed: true,
    };
  }

  // (PO-S125-B-06) Only a NEW merge (no existing record) checks the active
  // branch: the ACTIVE branch is an observation surface that must still point
  // at the fixed SHA (a moved branch is never silently merged). An existing
  // record replays by its fixed batch SHA even after the branch advances.
  const branchTip = ((): string | undefined => {
    try {
      return resolveGitCommit(gitRoot, batchBranch);
    } catch {
      return undefined;
    }
  })();
  if (branchTip !== undefined && branchTip !== batchHead) {
    fail(
      'BOUNDARY.FRONTEND_REPLAY_CONFLICT',
      `the active batch branch ${batchBranch} points at ${branchTip}, not the fixed batch_head ${batchHead} — the same paths with changed content are never the approved batch (zero write)`,
    );
  }

  if (currentHead !== mainHead) {
    fail(
      'BOUNDARY.HEAD_MISMATCH',
      `HEAD moved under the main-repository write lock (${mainHead} → ${currentHead}) — zero write`,
    );
  }
  if (isAncestor(gitRoot, batchHead, mainHead)) {
    fail(
      'BOUNDARY.NO_CHANGES',
      `the frontend batch ${batchBranch} (${batchHead}) is already part of ${mainHead} while no record exists at ${recordPath} — an untraced merge is never re-recorded here`,
    );
  }

  // (rev4 rules §C) The three-way precheck is the single content authority: only
  // Git's own CONFLICT is a content conflict; any other non-zero exit is a read
  // failure. A clean result is a tree, and the staged business tree must equal it.
  const mergeTree = gitInvoke(gitRoot, [
    'merge-tree',
    '--write-tree',
    `--merge-base=${diffBase}`,
    mainHead,
    batchHead,
  ]);
  if (mergeTree.status === 1) {
    fail(
      'BOUNDARY.FRONTEND_CONFLICT',
      `the frontend batch ${batchBranch} conflicts with ${mainHead}; 真实内容冲突保留既有 Git/Integration 冲突诊断与恢复归属，本边界不仲裁（zero write）`,
    );
  }
  if (mergeTree.status !== 0) {
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      `cannot compute the controlled merge tree of ${batchBranch} into ${mainHead}: git merge-tree exited ${mergeTree.status}`,
    );
  }
  const precheckTree = mergeTree.stdout.trim().split('\n')[0].trim();

  const merged = gitInvoke(gitRoot, ['merge', '--no-ff', '--no-commit', batchHead]);
  if (!merged.ok) {
    // Abort only when a merge is actually in progress; never reset a foreign
    // state, and never leave the prepared record behind as dirt.
    gitInvoke(gitRoot, ['merge', '--abort']);
    fail(
      'BOUNDARY.FRONTEND_CONFLICT',
      `the controlled merge of ${batchBranch} could not be prepared (git merge exited ${merged.status}: ${merged.stdout.trim()}); the transaction left no commit`,
    );
  }
  // (rev4 rules §C) BEFORE any record bytes are written, the staged BUSINESS tree
  // (the index as the merge prepared it) must equal the three-way precheck tree.
  const stagedBusinessTree = ((): string => {
    const run = gitInvoke(gitRoot, ['write-tree']);
    if (!run.ok) {
      gitInvoke(gitRoot, ['merge', '--abort']);
      fail('BOUNDARY.POST_COMMIT_INVALID', `cannot write the staged business tree: git write-tree exited ${run.status}`);
    }
    return run.stdout.trim();
  })();
  if (stagedBusinessTree !== precheckTree) {
    gitInvoke(gitRoot, ['merge', '--abort']);
    fail(
      'BOUNDARY.POST_COMMIT_INVALID',
      `the staged business tree ${stagedBusinessTree} does not equal the three-way precheck tree ${precheckTree} — the merge content is not the approved one (zero write)`,
    );
  }
  const recordAbsolute = path.join(gitRoot, recordPath);
  const record = {
    schema: FRONTEND_MERGE_RECORD_SCHEMA,
    kind: 'batch',
    delivery_cycle_id: deliveryCycleId,
    handoff,
    batch_id: batchId,
    branch: batchBranch,
    diff_base: diffBase,
    batch_head: batchHead,
    pre_commit_head: mainHead,
    // (rev4 rules §B) `review_ref` is DISPLAY ONLY: it never authorizes and the
    // record never claims a PASS verdict or a reviewer instance.
    ...(request.review_ref !== undefined
      ? { review_ref: request.review_ref as string, review_ref_role: 'display-only' }
      : {}),
    files: sortUnique(files),
    plan_path_crossings: planPathCrossings(gitRoot, files),
  };
  const recordBytes = canonicalJson(record);
  try {
    fs.mkdirSync(path.dirname(recordAbsolute), { recursive: true });
    fs.writeFileSync(recordAbsolute, recordBytes, 'utf8');
  } catch (error) {
    gitInvoke(gitRoot, ['merge', '--abort']);
    fail(
      'BOUNDARY.COMMIT_FAILED',
      `cannot write the frontend record ${recordPath}: ${errorText(error)} — the prepared merge was aborted and no commit exists`,
    );
  }
  git(gitRoot, ['add', '--', recordPath]);
  const staged = sortUnique(git(gitRoot, ['diff', '--cached', '--name-only']).split('\n').filter((value) => value.length > 0));
  const expectedStaged = sortUnique([...files, recordPath]);
  if (staged.length !== expectedStaged.length || staged.some((value, index) => value !== expectedStaged[index])) {
    gitInvoke(gitRoot, ['merge', '--abort']);
    fail(
      'BOUNDARY.FRONTEND_CONFLICT',
      `the prepared merge staged a different path set than the approved batch (staged=${staged.join(',')} expected=${expectedStaged.join(',')}) — no commit was created`,
    );
  }
  const message = batchMessage(request);
  const committed = gitInvoke(gitRoot, ['commit', '-m', message]);
  if (!committed.ok) {
    fail(
      'BOUNDARY.COMMIT_FAILED',
      `the frontend merge commit failed (git commit exited ${committed.status}); the factual staged state is preserved and no formal record exists`,
    );
  }
  const commitSha = git(gitRoot, ['rev-parse', 'HEAD']).trim();
  // (rev4 rules §C) POST-COMMIT: only parents, record bytes, and the business
  // diff (record excluded) against the declared file set.
  const parents = commitParents(gitRoot, commitSha);
  if (parents.length !== 2 || parents[0] !== mainHead || parents[1] !== batchHead) {
    fail(
      'BOUNDARY.POST_COMMIT_INVALID',
      `the frontend merge commit ${commitSha} does not have the derived two parents ${mainHead},${batchHead} (actual ${parents.join(',')})`,
    );
  }
  const recordAtCommit = readBlobAtRev(gitRoot, commitSha, recordPath);
  if (recordAtCommit !== recordBytes) {
    fail('BOUNDARY.POST_COMMIT_INVALID', `the frontend record at ${commitSha} does not equal the transaction bytes`);
  }
  const business = diffPaths(gitRoot, mainHead, commitSha).filter((value) => value !== recordPath);
  const approved = sortUnique(files);
  if (business.length !== approved.length || business.some((value, index) => value !== approved[index])) {
    fail(
      'BOUNDARY.POST_COMMIT_INVALID',
      `the merged business tree drifted from the approved file set (merged=${business.join(',')} approved=${approved.join(',')})`,
    );
  }
  return {
    pre_commit_head: mainHead,
    commit_sha: commitSha,
    commit_message: message,
    changed_files: diffPaths(gitRoot, mainHead, commitSha),
    dirty_after: statusDirtyPaths(gitRoot).length > 0,
    tolerated_paths: [],
    replayed: false,
  };
}

// ---------------------------------------------------------------------------
// adoption form
// ---------------------------------------------------------------------------

interface UserConfirmationOriginal {
  readonly entry_id: string;
  readonly session_id: string;
  readonly sha256: string;
  readonly text: string;
}

function sessionEntries(env: Readonly<Record<string, string | undefined>>): { readonly sessionId: string; readonly entries: readonly Record<string, unknown>[] } {
  const file = env[SOURCE_INTAKE_PARENT_SESSION_FILE_ENV];
  if (file === undefined || file.length === 0) {
    fail(
      'BOUNDARY.FRONTEND_CONFIRMATION_INVALID',
      `cannot read the user confirmation original: ${SOURCE_INTAKE_PARENT_SESSION_FILE_ENV} is absent in this process — an unreadable original never produces a valid confirmation`,
    );
  }
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    fail(
      'BOUNDARY.FRONTEND_CONFIRMATION_INVALID',
      `cannot read the Host session original at ${JSON.stringify(file)}: ${errorText(error)}`,
    );
  }
  const lines = raw.split('\n').filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    fail('BOUNDARY.FRONTEND_CONFIRMATION_INVALID', `the Host session source at ${JSON.stringify(file)} is empty`);
  }
  const parsed: unknown[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    try {
      parsed.push(JSON.parse(lines[index]));
    } catch {
      fail(
        'BOUNDARY.FRONTEND_CONFIRMATION_INVALID',
        `cannot parse the Host session JSONL at ${JSON.stringify(file)} (line ${index + 1}) — a parse failure is never an empty record set`,
      );
    }
  }
  const header = parsed[0] as Record<string, unknown> | undefined;
  if (header === undefined || header.type !== 'session' || typeof header.id !== 'string') {
    fail('BOUNDARY.FRONTEND_CONFIRMATION_INVALID', `the Host session source at ${JSON.stringify(file)} carries no session header`);
  }
  const declaredSession = env[SOURCE_INTAKE_PARENT_SESSION_ID_ENV];
  if (declaredSession !== undefined && declaredSession.length > 0 && declaredSession !== header.id) {
    fail(
      'BOUNDARY.FRONTEND_CONFIRMATION_INVALID',
      `the Host session identity ${JSON.stringify(declaredSession)} does not match the session original ${JSON.stringify(header.id)}`,
    );
  }
  const entries = selectActiveSessionBranch(parsed.slice(1)) as readonly Record<string, unknown>[];
  return { sessionId: header.id, entries };
}

function messageText(message: unknown): string | undefined {
  if (message === null || typeof message !== 'object') return undefined;
  const role = (message as Record<string, unknown>).role;
  if (role !== 'user') return undefined;
  const content = (message as Record<string, unknown>).content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (part === null || typeof part !== 'object') continue;
      const text = (part as Record<string, unknown>).text;
      if (typeof text === 'string') parts.push(text);
    }
    return parts.length > 0 ? parts.join('\n') : undefined;
  }
  return undefined;
}

/**
 * The user's OWN confirmation original: the exact Host session entry named by
 * `confirmation_entry_id`, which must be a `role: user` message on the active
 * branch, must not be a Link delivery (an agent-relayed user message is never
 * the user's original) and must carry non-empty text.
 */
function readUserConfirmation(entryId: string, env: Readonly<Record<string, string | undefined>>): UserConfirmationOriginal {
  const session = sessionEntries(env);
  const entry = session.entries.find((candidate) => candidate.id === entryId);
  if (entry === undefined) {
    fail(
      'BOUNDARY.FRONTEND_CONFIRMATION_INVALID',
      `the user confirmation original ${JSON.stringify(entryId)} does not exist on the active Host session branch — a Brain statement is never the user's confirmation`,
    );
  }
  const text = messageText(entry.message);
  if (text === undefined) {
    fail(
      'BOUNDARY.FRONTEND_CONFIRMATION_INVALID',
      `the Host session entry ${JSON.stringify(entryId)} is not a user message (an agent-forwarded or self-reported message never confirms)`,
    );
  }
  if (text.includes('[herdr-link/1]')) {
    fail(
      'BOUNDARY.FRONTEND_CONFIRMATION_INVALID',
      `the Host session entry ${JSON.stringify(entryId)} carries an agent Link delivery, not the user's own confirmation`,
    );
  }
  if (text.trim().length === 0) {
    fail('BOUNDARY.FRONTEND_CONFIRMATION_INVALID', `the user confirmation original ${JSON.stringify(entryId)} is empty`);
  }
  const sha256 = crypto.createHash('sha256').update(text, 'utf8').digest('hex');
  return { entry_id: entryId, session_id: session.sessionId, sha256, text };
}

function adoptionRecord(
  request: FrontendMergeRequestFields,
  handoff: { path: string; commit: string; blob_sha256: string },
  confirmation: UserConfirmationOriginal,
  finishCommit: string,
): string {
  return canonicalJson({
    schema: FRONTEND_MERGE_RECORD_SCHEMA,
    kind: 'adoption',
    delivery_cycle_id: request.delivery_cycle_id as string,
    handoff,
    finish_commit: finishCommit,
    confirmation: {
      source: 'user_message',
      session_id: confirmation.session_id,
      entry_id: confirmation.entry_id,
      sha256: confirmation.sha256,
    },
  });
}

function writeSingleRecordCommit(gitRoot: string, recordPath: string, recordBytes: string, message: string): string {
  const absolute = path.join(gitRoot, recordPath);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, recordBytes, 'utf8');
  git(gitRoot, ['add', '--', recordPath]);
  const staged = sortUnique(git(gitRoot, ['diff', '--cached', '--name-only']).split('\n').filter((value) => value.length > 0));
  if (staged.length !== 1 || staged[0] !== recordPath) {
    fail(
      'BOUNDARY.SCOPE_VIOLATION',
      `the adoption transaction staged a different path set (${staged.join(',') || '<empty>'}) than the one record ${recordPath}`,
    );
  }
  const committed = gitInvoke(gitRoot, ['commit', '-m', message]);
  if (!committed.ok) {
    fail(
      'BOUNDARY.COMMIT_FAILED',
      `the frontend adoption commit failed (git commit exited ${committed.status}); the factual staged state is preserved and no formal record exists`,
    );
  }
  return git(gitRoot, ['rev-parse', 'HEAD']).trim();
}

function adoptFrontendDelivery(
  input: FrontendMergeInput,
  pinnedHead: string,
  currentHead: string,
  handoff: { path: string; commit: string; blob_sha256: string },
  scope: { readonly delivery_cycle_id: string; readonly blobSha256: string },
): FrontendMergeOutcome {
  const mainHead = pinnedHead;
  const { gitRoot, request } = input;
  const deliveryCycleId = request.delivery_cycle_id as string;
  const finishCommit = ((): string => {
    try {
      return resolveGitCommit(gitRoot, request.finish_commit as string);
    } catch (error) {
      fail(
        'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
        `cannot read the delivered frontend commit ${request.finish_commit as string}: ${errorText(error)}`,
      );
    }
  })();
  if (!isAncestor(gitRoot, finishCommit, mainHead)) {
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      `the delivered frontend commit ${finishCommit} is not on the configuration main branch history of ${mainHead} — a non-main or unreadable commit never becomes an adoption target`,
    );
  }
  const confirmation = readUserConfirmation(
    request.confirmation_entry_id as string,
    process.env as Readonly<Record<string, string | undefined>>,
  );
  const recordPath = frontendAdoptionRecordPath(deliveryCycleId, handoff.blob_sha256);
  const recordBytes = adoptionRecord(request, handoff, confirmation, finishCommit);
  const replay = replayOutcome(gitRoot, recordPath, recordBytes, [mainHead], mainHead);
  if (replay !== undefined) return replay;

  if (currentHead !== mainHead) {
    fail(
      'BOUNDARY.HEAD_MISMATCH',
      `HEAD moved under the main-repository write lock (${mainHead} → ${currentHead}) — zero write`,
    );
  }
  const message = adoptionMessage(request);
  const commitSha = writeSingleRecordCommit(gitRoot, recordPath, recordBytes, message);
  const parents = commitParents(gitRoot, commitSha);
  if (parents.length !== 1 || parents[0] !== mainHead) {
    fail(
      'BOUNDARY.POST_COMMIT_INVALID',
      `the adoption commit ${commitSha} does not have the single parent ${mainHead} (actual ${parents.join(',')})`,
    );
  }
  const recordAtCommit = readBlobAtRev(gitRoot, commitSha, recordPath);
  if (recordAtCommit !== recordBytes) {
    fail('BOUNDARY.POST_COMMIT_INVALID', `the adoption record at ${commitSha} does not equal the transaction bytes`);
  }
  const changed = diffPaths(gitRoot, mainHead, commitSha);
  if (changed.length !== 1 || changed[0] !== recordPath) {
    fail(
      'BOUNDARY.POST_COMMIT_INVALID',
      `the adoption transaction changed business content (${changed.join(',')}) — an adoption writes the one record only`,
    );
  }
  return {
    pre_commit_head: mainHead,
    commit_sha: commitSha,
    commit_message: message,
    changed_files: changed,
    dirty_after: statusDirtyPaths(gitRoot).length > 0,
    tolerated_paths: [],
    replayed: false,
  };
}

/**
 * The ONE `frontend-merge` transaction. The caller has already validated the
 * request face, resolved the main HEAD under the main-repository write lock and verified
 * `expected_head` / `expected_branch` / the clean baseline.
 */
export function closeFrontendMerge(input: FrontendMergeInput): FrontendMergeOutcome {
  const { gitRoot, request, preCommitHead } = input;
  const mainBranch = ((): string => {
    try {
      return readConfiguredMainBranch(gitRoot);
    } catch (error) {
      fail('BOUNDARY.FRONTEND_SCOPE_UNREADABLE', `cannot read the configured main branch: ${errorText(error)}`);
    }
  })();
  const gitRootResolved = ((): string => {
    try {
      return resolveGitRoot(gitRoot);
    } catch (error) {
      fail('BOUNDARY.FRONTEND_SCOPE_UNREADABLE', `cannot resolve the canonical Git root: ${errorText(error)}`);
    }
  })();
  // (PO-S125-B-02) A staged path is an INTERRUPTED main-repository writer's
  // partial transaction (HITL boundary / integration apply / publish): the
  // window is not provable while any writer's stage is still present. Judged
  // BEFORE the generic dirty gate so the interruption is named, not the file.
  const stagedPaths = git(gitRootResolved, ['diff', '--cached', '--name-only']).split('\n').filter((value) => value.length > 0);
  if (stagedPaths.length > 0) {
    fail(
      'BOUNDARY.SCOPE_VIOLATION',
      `an in-flight main-repository writer left staged path(s) (${stagedPaths.slice(0, 5).join(', ')}); no in-flight integration / publish / HITL write is provable — zero write`,
    );
  }
  const dirty = statusDirtyPaths(gitRootResolved);
  if (dirty.length > 0) {
    fail(
      'BOUNDARY.SCOPE_VIOLATION',
      `frontend-merge requires a clean main-repository baseline before the write lock is taken (dirty: ${dirty.join(', ')}); an in-flight uncommitted HITL write is never a provable window`,
    );
  }
  const currentHead = git(gitRootResolved, ['rev-parse', 'HEAD']).trim();
  const pinnedResolved = (() => {
    try {
      return resolveGitCommit(gitRootResolved, preCommitHead);
    } catch (error) {
      fail(
        'BOUNDARY.HEAD_MISMATCH',
        `expected_head ${preCommitHead} is not a readable commit: ${errorText(error)}`,
      );
    }
  })();
  if (pinnedResolved !== preCommitHead) {
    fail('BOUNDARY.HEAD_MISMATCH', `expected_head must be the exact 40-hex commit (resolved ${pinnedResolved})`);
  }
  // The pinned input must be on THIS main line: a record is only ever replayed
  // or written for the exact main history the caller pinned. A replay after the
  // record's own commit moved HEAD stays legal (the pinned head is an ancestor);
  // a moved / rewritten main line never does.
  if (!isAncestor(gitRootResolved, preCommitHead, currentHead)) {
    fail(
      'BOUNDARY.HEAD_MISMATCH',
      `the pinned expected_head ${preCommitHead} is not on the current main history ${currentHead} — a moved main line never replays or writes this record`,
    );
  }
  // The main target is the CONFIGURED main branch (never the caller's claim):
  // a wrong repo / wrong branch is a typed no-write BEFORE any write.
  const currentBranch = git(gitRootResolved, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowFailure: true }).trim();
  if (currentBranch !== mainBranch) {
    fail(
      'BOUNDARY.BRANCH_MISMATCH',
      `frontend-merge must run on the configuration main branch ${mainBranch}, not ${currentBranch.length > 0 ? currentBranch : '<detached>'} — the serialization is only provable on the real main line`,
    );
  }
  const handoff = readHandoffBinding(gitRootResolved, request, preCommitHead);
  // (rev4 rules §A/§E) window evidence + cycle binding BEFORE any write.
  const scope = readAcceptedFrontendScope(gitRootResolved);
  if (scope.delivery_cycle_id !== (request.delivery_cycle_id as string)) {
    fail(
      'BOUNDARY.REQUEST_INVALID',
      `delivery_cycle_id ${JSON.stringify(request.delivery_cycle_id)} is not the current accepted frontend cycle ${JSON.stringify(scope.delivery_cycle_id)} — the caller never chooses the cycle`,
    );
  }
  // (PO-S125-B-07 "精确指回范围") The request must name the CURRENT accepted
  // handoff: an old range's commit/digest never confirms a newer delivered
  // commit (and vice versa).
  if (scope.acceptance_head !== (request.handoff_commit as string)) {
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      `the request's handoff_commit ${JSON.stringify(request.handoff_commit)} is not the current accepted frontend acceptance commit ${JSON.stringify(scope.acceptance_head)} — an old range never confirms this delivery (zero write)`,
    );
  }
  if (scope.blobSha256 !== (request.handoff_blob_sha256 as string)) {
    fail(
      'BOUNDARY.FRONTEND_SCOPE_UNREADABLE',
      `the request's handoff digest is not the current accepted frontend scope digest — an old range never confirms this delivery (zero write)`,
    );
  }
  const form = request.frontend_form as FrontendMergeForm;
  return form === 'batch'
    ? mergeFrontendBatch(input, preCommitHead, currentHead, handoff, scope)
    : adoptFrontendDelivery(input, preCommitHead, currentHead, handoff, scope);
}
