/**
 * @proofloop/runtime — frontend handoff and independent batch traceability
 * (S125-A-T01, PO-S125-A-01 / PO-S125-A-02).
 *
 * This module is the ONE read-only mechanism behind the Brain's PROPOSE_READY
 * frontend presentation:
 *
 *   - A frontend handoff exists only when the accepted `tech-spec/frontend.md`
 *     is readable from the exact acceptance commit supplied by the unified
 *     PROPOSE_READY handoff. A worktree file that was never accepted — or a
 *     draft that differs from that commit's blob — is never presented as
 *     scope; a project with no handoff yields a plain `none` and the ordinary
 *     Propose flow stays untouched.
 *   - A handoff's identity is `(delivery_cycle_id, blob sha256)`. The blob is
 *     re-read from Git object bytes on every observation; changing the worktree
 *     after acceptance cannot move the identity. Wrong cycle, digest mismatch
 *     and an unreadable commit are typed refusals, never a silent fallback.
 *   - The presentation names the exact original (`path @ commit`, digest) and
 *     gives the USER the independent execute/review entry points. It never
 *     dispatches, reminds, reviews or writes an execution fact, and this module
 *     imports no MES / boundary / lane / CV / integration / Stage Review module.
 *   - A batch conclusion binds the handoff scope, the review baseline (the
 *     configured main branch commit), the batch HEAD and the actual file set
 *     recomputed by `git diff <main>...fe/<batch-id>` with rename detection
 *     disabled (a rename contributes both sides). All reads are read-only.
 *
 * The Host records/presents the facts through the `proofloop_frontend_handoff`
 * Pi tool in `.pi/extensions/proofloop-flow-control.ts`; records live in the
 * Brain session's existing `proofloop:source_intake_event` entry as a
 * `kind: "frontend_handoff"` fact. There is no second ledger, MES fact, Evidence
 * unit, durable pointer or automation lane.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  GitSourceError,
  listGitDiffPaths,
  readConfiguredMainBranch,
  readGitBlobAtCommit,
  readGitMergeBase,
  resolveGitCommit,
  resolveGitRoot,
} from '../git-source';
import { SOURCE_INTAKE_CAPTURE_ENTRY_TYPE, selectActiveSessionBranch } from './source-intake-session';
import { isNonEmptyString } from '../mes/semantic-event-common';

export const FRONTEND_HANDOFF_PATH = 'tech-spec/frontend.md';
export const FRONTEND_EXECUTE_SKILL = '.agents/skills/frontend-execute/SKILL.md';
export const FRONTEND_REVIEW_SKILL = '.agents/skills/frontend-review/SKILL.md';
export const FRONTEND_HANDOFF_ENTRY_KIND = 'frontend_handoff';

const FULL_GIT_OBJECT_ID = /^[0-9a-f]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const BATCH_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** One frozen accepted handoff record (Brain session entry data). */
export interface FrontendHandoffRecord {
  readonly kind: typeof FRONTEND_HANDOFF_ENTRY_KIND;
  readonly native_key: string;
  readonly delivery_cycle_id: string;
  readonly acceptance_head: string;
  readonly path: typeof FRONTEND_HANDOFF_PATH;
  readonly blob_sha256: string;
}

/** A verified current frontend scope. */
export interface FrontendHandoffScope {
  readonly delivery_cycle_id: string;
  readonly path: typeof FRONTEND_HANDOFF_PATH;
  readonly blobSha256: string;
  readonly gitBasis: { readonly head: string };
}

/** User-controlled independent entry points; every automation flag stays false. */
export interface FrontendIndependentEntry {
  readonly execute: {
    readonly skill: typeof FRONTEND_EXECUTE_SKILL;
    readonly userControlled: true;
    readonly branchPattern: 'fe/<batch-id>';
  };
  readonly review: {
    readonly skill: typeof FRONTEND_REVIEW_SKILL;
    readonly userControlled: true;
    readonly readOnly: true;
  };
  readonly automatedDispatch: false;
  readonly automatedReminder: false;
  readonly automatedReview: false;
}

/** What the Brain presents to the user at PROPOSE_READY. */
export interface FrontendHandoffPresentation {
  readonly scope: FrontendHandoffScope;
  readonly origin: string;
  readonly presentation: string;
  readonly independentEntry: FrontendIndependentEntry;
}

export type FrontendHandoffRefusalCode =
  | 'FRONTEND_HANDOFF.INVALID_INPUT'
  | 'FRONTEND_HANDOFF.DIGEST_MISMATCH'
  | 'FRONTEND_HANDOFF.UNREADABLE';

export type FrontendHandoffRecordResult =
  | {
      readonly status: 'accepted';
      readonly record: FrontendHandoffRecord;
      readonly scope: FrontendHandoffScope;
      readonly presentation: string;
      readonly independentEntry: FrontendIndependentEntry;
    }
  | { readonly status: 'unaccepted'; readonly path: string; readonly reason: string }
  | { readonly status: 'none'; readonly reason: string }
  | { readonly status: 'refused'; readonly code: FrontendHandoffRefusalCode; readonly reason: string };

export type FrontendHandoffResolution =
  | {
      readonly status: 'accepted';
      readonly scope: FrontendHandoffScope;
      readonly presentation: string;
      readonly independentEntry: FrontendIndependentEntry;
    }
  | { readonly status: 'unaccepted'; readonly path: string; readonly reason: string }
  | { readonly status: 'none'; readonly staleRecords: readonly FrontendHandoffRecord[] }
  | { readonly status: 'refused'; readonly code: FrontendHandoffRefusalCode; readonly reason: string };

/** Read-only result of verifying an explicitly presented handoff binding. */
export type FrontendHandoffBindingResolution =
  | {
      readonly status: 'accepted';
      readonly scope: FrontendHandoffScope;
      readonly presentation: string;
      readonly independentEntry: FrontendIndependentEntry;
    }
  | { readonly status: 'unaccepted'; readonly path: string; readonly reason: string }
  | { readonly status: 'refused'; readonly code: FrontendHandoffRefusalCode; readonly reason: string };

interface FrontendHandoffRefused {
  readonly status: 'refused';
  readonly code: FrontendHandoffRefusalCode;
  readonly reason: string;
}

export type FrontendBatchRefusalCode =
  | 'FRONTEND_BATCH.INVALID_BATCH_ID'
  | 'FRONTEND_BATCH.BATCH_UNREADABLE'
  | 'FRONTEND_BATCH.SCOPE_UNREADABLE';

/** The independently reviewable batch conclusion. */
export interface FrontendBatchConclusion {
  readonly delivery_cycle_id: string;
  readonly handoff_blob_sha256: string;
  readonly branch: string;
  readonly review_baseline: string;
  readonly batch_head: string;
  readonly actual_files: readonly string[];
}

export type FrontendBatchResult =
  | { readonly status: 'completed'; readonly batch: FrontendBatchConclusion }
  | { readonly status: 'refused'; readonly code: FrontendBatchRefusalCode; readonly reason: string };

function refusal(code: FrontendHandoffRefusalCode, reason: string): FrontendHandoffRefused {
  return { status: 'refused', code, reason };
}

function batchRefusal(code: FrontendBatchRefusalCode, reason: string): FrontendBatchResult {
  return { status: 'refused', code, reason };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Read one handoff record from a session entry data object, or `undefined` when it is not a valid record. */
function handoffRecordFrom(value: unknown): FrontendHandoffRecord | undefined {
  const data = asRecord(value);
  if (data === undefined) return undefined;
  if (data.kind !== FRONTEND_HANDOFF_ENTRY_KIND) return undefined;
  if (!isNonEmptyString(data.native_key) || !isNonEmptyString(data.delivery_cycle_id)) return undefined;
  if (!isNonEmptyString(data.acceptance_head) || !FULL_GIT_OBJECT_ID.test(data.acceptance_head)) return undefined;
  if (data.path !== FRONTEND_HANDOFF_PATH) return undefined;
  if (!isNonEmptyString(data.blob_sha256) || !SHA256_RE.test(data.blob_sha256)) return undefined;
  return {
    kind: FRONTEND_HANDOFF_ENTRY_KIND,
    native_key: data.native_key,
    delivery_cycle_id: data.delivery_cycle_id,
    acceptance_head: data.acceptance_head,
    path: FRONTEND_HANDOFF_PATH,
    blob_sha256: data.blob_sha256,
  };
}

/**
 * Every frozen frontend handoff record carried by the ACTIVE branch, in branch
 * order. Side branches contribute nothing (the same `selectActiveSessionBranch`
 * owner the source intake uses); malformed custom entries are not records.
 */
export function frontendHandoffRecordsFromBranch(entries: readonly unknown[]): readonly FrontendHandoffRecord[] {
  const records: FrontendHandoffRecord[] = [];
  for (const entry of selectActiveSessionBranch(entries)) {
    if (entry.type !== 'custom' || entry.customType !== SOURCE_INTAKE_CAPTURE_ENTRY_TYPE) continue;
    const record = handoffRecordFrom(entry.data);
    if (record !== undefined) records.push(record);
  }
  return records;
}

/** True when a regular (non-symlink) `tech-spec/frontend.md` sits in the worktree. */
function worktreeHandoffExists(projectRoot: string): boolean {
  try {
    const stat = fs.lstatSync(path.join(projectRoot, FRONTEND_HANDOFF_PATH));
    return stat.isFile();
  } catch {
    return false;
  }
}

/**
 * Compare the worktree `tech-spec/frontend.md` against the accepted blob bytes.
 *
 * The worktree is only an observation surface: a regular file with exactly the
 * accepted bytes is the same copy; any other present entry (a different draft,
 * a symlink, a directory, or an unreadable file) is a different draft and must
 * not let the acceptance gate pass.
 */
function compareWorktreeHandoff(projectRoot: string, acceptedBytes: Buffer): 'absent' | 'same' | 'different' {
  const absolute = path.join(projectRoot, FRONTEND_HANDOFF_PATH);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(absolute);
  } catch {
    return 'absent';
  }
  if (!stat.isFile()) return 'different';
  try {
    return fs.readFileSync(absolute).equals(acceptedBytes) ? 'same' : 'different';
  } catch {
    return 'different';
  }
}

function independentEntry(): FrontendIndependentEntry {
  return {
    execute: {
      skill: FRONTEND_EXECUTE_SKILL,
      userControlled: true,
      branchPattern: 'fe/<batch-id>',
    },
    review: {
      skill: FRONTEND_REVIEW_SKILL,
      userControlled: true,
      readOnly: true,
    },
    automatedDispatch: false,
    automatedReminder: false,
    automatedReview: false,
  };
}

function presentationFor(record: FrontendHandoffRecord): {
  scope: FrontendHandoffScope;
  origin: string;
  presentation: string;
  independentEntry: FrontendIndependentEntry;
} {
  const scope: FrontendHandoffScope = {
    delivery_cycle_id: record.delivery_cycle_id,
    path: FRONTEND_HANDOFF_PATH,
    blobSha256: record.blob_sha256,
    gitBasis: { head: record.acceptance_head },
  };
  const origin = `${FRONTEND_HANDOFF_PATH} @ ${record.acceptance_head}`;
  const lines = [
    `本轮前端范围：delivery_cycle_id=${record.delivery_cycle_id}；原件：${origin}；blob sha256=${record.blob_sha256}。`,
    `独立执行（用户自行启动，非自动化派发）：加载 ${FRONTEND_EXECUTE_SKILL}，按一个可独立评审的成果建立 fe/<batch-id> 批次。`,
    `独立评审（用户自行启动的只读入口）：加载 ${FRONTEND_REVIEW_SKILL}，按评审基线与批次 HEAD 给出独立结论。`,
    '本前端轨不参与自动化派发、提醒、评审、Plan/JIT/Work Packet、lane、CV、integration apply、Stage Review 或 MES。',
  ];
  return { scope, origin, presentation: lines.join('\n'), independentEntry: independentEntry() };
}

function gitRootOf(projectRoot: string): string {
  return resolveGitRoot(projectRoot);
}

function readHandoffBlob(projectRoot: string, acceptanceHead: string): {
  readonly root: string;
  readonly head: string;
  readonly bytes: Buffer;
  readonly sha256: string;
} | undefined {
  const root = gitRootOf(projectRoot);
  const head = resolveGitCommit(root, acceptanceHead);
  const blob = readGitBlobAtCommit(root, head, FRONTEND_HANDOFF_PATH);
  if (blob === undefined) return undefined;
  return { root, head, bytes: blob.bytes, sha256: blob.sha256 };
}

function refusedFromGit(error: unknown, context: string): FrontendHandoffRefused {
  if (error instanceof GitSourceError) {
    return refusal('FRONTEND_HANDOFF.UNREADABLE', `${context}: ${error.reason}`);
  }
  return refusal('FRONTEND_HANDOFF.UNREADABLE', `${context}: ${error instanceof Error ? error.message : String(error)}`);
}

/**
 * Record the frontend handoff for one completed unified Propose acceptance.
 *
 * The ONLY acceptance input is the exact 40-hex acceptance commit recorded by
 * the unified PROPOSE_READY handoff: the file is read from that commit's blob.
 * A commit ref such as `HEAD` is not an acceptable stand-in. A worktree file
 * absent from the commit is `unaccepted`; a worktree draft that differs from
 * the accepted blob is also `unaccepted` (a committed old copy plus a newer
 * unaccepted draft is never accepted); absent in both places is a plain `none`.
 * Any Git failure is a typed refusal, never a guessed scope.
 */
export function recordFrontendHandoff(input: {
  readonly projectRoot: string;
  readonly deliveryCycleId: string;
  readonly acceptanceCommit: string;
}): FrontendHandoffRecordResult {
  if (!isNonEmptyString(input.deliveryCycleId)) {
    return refusal('FRONTEND_HANDOFF.INVALID_INPUT', 'delivery_cycle_id must be a non-empty string');
  }
  if (!isNonEmptyString(input.acceptanceCommit) || !FULL_GIT_OBJECT_ID.test(input.acceptanceCommit)) {
    return refusal(
      'FRONTEND_HANDOFF.INVALID_INPUT',
      'acceptanceCommit must be the exact 40-hex acceptance commit recorded by the unified PROPOSE_READY frontend handoff',
    );
  }
  const acceptanceCommit = input.acceptanceCommit;
  let read: ReturnType<typeof readHandoffBlob>;
  try {
    read = readHandoffBlob(input.projectRoot, acceptanceCommit);
  } catch (error) {
    return refusedFromGit(error, 'cannot read the frontend handoff acceptance commit');
  }
  if (read === undefined) {
    if (worktreeHandoffExists(input.projectRoot)) {
      return {
        status: 'unaccepted',
        path: FRONTEND_HANDOFF_PATH,
        reason: `${FRONTEND_HANDOFF_PATH} exists only in the worktree; a completed Propose acceptance must contain it in the acceptance commit ${JSON.stringify(acceptanceCommit)}`,
      };
    }
    return { status: 'none', reason: `no ${FRONTEND_HANDOFF_PATH} exists at the acceptance commit ${JSON.stringify(acceptanceCommit)}` };
  }
  if (compareWorktreeHandoff(input.projectRoot, read.bytes) === 'different') {
    return {
      status: 'unaccepted',
      path: FRONTEND_HANDOFF_PATH,
      reason: `the worktree ${FRONTEND_HANDOFF_PATH} differs from the accepted blob at ${JSON.stringify(read.head)}; an unaccepted draft is never presented as the current scope`,
    };
  }
  const record: FrontendHandoffRecord = {
    kind: FRONTEND_HANDOFF_ENTRY_KIND,
    native_key: `frontend_handoff:${input.deliveryCycleId}:${read.sha256}`,
    delivery_cycle_id: input.deliveryCycleId,
    acceptance_head: read.head,
    path: FRONTEND_HANDOFF_PATH,
    blob_sha256: read.sha256,
  };
  const presentation = presentationFor(record);
  return {
    status: 'accepted',
    record,
    scope: presentation.scope,
    presentation: presentation.presentation,
    independentEntry: presentation.independentEntry,
  };
}

/**
 * Resolve the current frontend scope for one delivery cycle from the frozen
 * records. A record from another cycle is stale and never presented as current;
 * a current record must re-read its exact blob and match its digest. The last
 * current record (branch order) is the newest same-cycle acceptance.
 */
export function resolveFrontendHandoff(input: {
  readonly projectRoot: string;
  readonly deliveryCycleId: string;
  readonly records: readonly FrontendHandoffRecord[];
}): FrontendHandoffResolution {
  if (!isNonEmptyString(input.deliveryCycleId)) {
    return { status: 'refused', code: 'FRONTEND_HANDOFF.INVALID_INPUT', reason: 'delivery_cycle_id must be a non-empty string' };
  }
  const staleRecords = input.records.filter((record) => record.delivery_cycle_id !== input.deliveryCycleId);
  const current = input.records.filter((record) => record.delivery_cycle_id === input.deliveryCycleId);
  if (current.length === 0) {
    if (staleRecords.length === 0 && worktreeHandoffExists(input.projectRoot)) {
      return {
        status: 'unaccepted',
        path: FRONTEND_HANDOFF_PATH,
        reason: `${FRONTEND_HANDOFF_PATH} exists in the worktree, but this session's active branch carries no accepted handoff record for delivery_cycle_id ${JSON.stringify(input.deliveryCycleId)}; a worktree file alone is not acceptance, and this does not mean the Brain session has no accepted record — an independent frontend session can verify the presented binding by passing acceptance_commit (and blob_sha256) to read`,
      };
    }
    return { status: 'none', staleRecords };
  }
  const record = current[current.length - 1];
  let read: ReturnType<typeof readHandoffBlob>;
  try {
    read = readHandoffBlob(input.projectRoot, record.acceptance_head);
  } catch (error) {
    return refusedFromGit(error, 'cannot rebuild the accepted frontend handoff');
  }
  if (read === undefined) {
    return refusal(
      'FRONTEND_HANDOFF.UNREADABLE',
      `the accepted frontend handoff ${FRONTEND_HANDOFF_PATH} is absent from commit ${record.acceptance_head}`,
    );
  }
  if (read.sha256 !== record.blob_sha256) {
    return refusal(
      'FRONTEND_HANDOFF.DIGEST_MISMATCH',
      `the accepted frontend handoff digest does not match: record=${record.blob_sha256}, commit=${read.sha256}`,
    );
  }
  if (compareWorktreeHandoff(input.projectRoot, read.bytes) === 'different') {
    return {
      status: 'unaccepted',
      path: FRONTEND_HANDOFF_PATH,
      reason: `the worktree ${FRONTEND_HANDOFF_PATH} differs from the accepted blob at ${JSON.stringify(record.acceptance_head)}; an unaccepted draft is never presented as the current scope`,
    };
  }
  const presentation = presentationFor(record);
  return {
    status: 'accepted',
    scope: presentation.scope,
    presentation: presentation.presentation,
    independentEntry: presentation.independentEntry,
  };
}

/**
 * Verify an explicitly presented accepted handoff binding from Git facts.
 *
 * An independent frontend session does not share the Brain session's branch
 * record; the binding presented at PROPOSE_READY is `(delivery_cycle_id,
 * acceptance commit, blob sha256)`. This read-only verification re-reads the
 * exact commit's blob (never the worktree as acceptance), checks the presented
 * digest when supplied, and requires the worktree copy to equal the accepted
 * bytes. Nothing is written or frozen: no copied record, durable pointer or
 * second ledger is created.
 */
export function verifyFrontendHandoffBinding(input: {
  readonly projectRoot: string;
  readonly deliveryCycleId: string;
  readonly acceptanceCommit?: string;
  readonly blobSha256?: string;
}): FrontendHandoffBindingResolution {
  if (!isNonEmptyString(input.deliveryCycleId)) {
    return { status: 'refused', code: 'FRONTEND_HANDOFF.INVALID_INPUT', reason: 'delivery_cycle_id must be a non-empty string' };
  }
  if (!isNonEmptyString(input.acceptanceCommit) || !FULL_GIT_OBJECT_ID.test(input.acceptanceCommit)) {
    return {
      status: 'refused',
      code: 'FRONTEND_HANDOFF.INVALID_INPUT',
      reason: 'acceptanceCommit must be the exact 40-hex acceptance commit presented at PROPOSE_READY',
    };
  }
  if (input.blobSha256 !== undefined && (!isNonEmptyString(input.blobSha256) || !SHA256_RE.test(input.blobSha256))) {
    return {
      status: 'refused',
      code: 'FRONTEND_HANDOFF.INVALID_INPUT',
      reason: 'blobSha256 must be the exact 64-hex blob sha256 presented at PROPOSE_READY',
    };
  }
  let read: ReturnType<typeof readHandoffBlob>;
  try {
    read = readHandoffBlob(input.projectRoot, input.acceptanceCommit);
  } catch (error) {
    return refusedFromGit(error, 'cannot read the presented frontend handoff acceptance commit');
  }
  if (read === undefined) {
    return refusal(
      'FRONTEND_HANDOFF.UNREADABLE',
      `the presented frontend handoff ${FRONTEND_HANDOFF_PATH} is absent from acceptance commit ${JSON.stringify(input.acceptanceCommit)}`,
    );
  }
  if (input.blobSha256 !== undefined && read.sha256 !== input.blobSha256) {
    return refusal(
      'FRONTEND_HANDOFF.DIGEST_MISMATCH',
      `the presented frontend handoff digest does not match: presented=${input.blobSha256}, commit=${read.sha256}`,
    );
  }
  if (compareWorktreeHandoff(input.projectRoot, read.bytes) === 'different') {
    return {
      status: 'unaccepted',
      path: FRONTEND_HANDOFF_PATH,
      reason: `the worktree ${FRONTEND_HANDOFF_PATH} differs from the accepted blob at ${JSON.stringify(read.head)}; an unaccepted draft is never presented as the current scope`,
    };
  }
  const record: FrontendHandoffRecord = {
    kind: FRONTEND_HANDOFF_ENTRY_KIND,
    native_key: `frontend_handoff:${input.deliveryCycleId}:${read.sha256}`,
    delivery_cycle_id: input.deliveryCycleId,
    acceptance_head: read.head,
    path: FRONTEND_HANDOFF_PATH,
    blob_sha256: read.sha256,
  };
  const presentation = presentationFor(record);
  return {
    status: 'accepted',
    scope: presentation.scope,
    presentation: presentation.presentation,
    independentEntry: presentation.independentEntry,
  };
}

/**
 * Compute one independently reviewable batch conclusion from real Git facts.
 *
 * `review_baseline` is the configured main branch's current commit;
 * `actual_files` is `git diff <main>...fe/<batch-id>` with rename detection
 * disabled, decoded and sorted as a root-relative POSIX path set. Nothing is
 * written: the main worktree, index and refs stay untouched.
 */
export function computeFrontendBatchConclusion(input: {
  readonly projectRoot: string;
  readonly batchId: string;
  readonly handoff: FrontendHandoffScope;
}): FrontendBatchResult {
  if (!BATCH_ID_RE.test(input.batchId)) {
    return batchRefusal('FRONTEND_BATCH.INVALID_BATCH_ID', `batch id ${JSON.stringify(input.batchId)} must be a single safe path segment`);
  }
  let gitRoot: string;
  let batchHead: string;
  let mainBranch: string;
  let reviewBaseline: string;
  let mergeBase: string;
  let files: readonly string[];
  try {
    gitRoot = resolveGitRoot(input.projectRoot);
    batchHead = resolveGitCommit(gitRoot, `fe/${input.batchId}`);
    mainBranch = readConfiguredMainBranch(gitRoot);
    reviewBaseline = resolveGitCommit(gitRoot, mainBranch);
    mergeBase = readGitMergeBase(gitRoot, mainBranch, `fe/${input.batchId}`);
    files = listGitDiffPaths(gitRoot, mergeBase, batchHead);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return batchRefusal('FRONTEND_BATCH.BATCH_UNREADABLE', `cannot read the independent frontend batch: ${reason}`);
  }
  return {
    status: 'completed',
    batch: {
      delivery_cycle_id: input.handoff.delivery_cycle_id,
      handoff_blob_sha256: input.handoff.blobSha256,
      branch: `fe/${input.batchId}`,
      review_baseline: reviewBaseline,
      batch_head: batchHead,
      actual_files: files,
    },
  };
}

// ---------------------------------------------------------------------------
// S125-C: one recoverable frontend dialog and one source-traceable publish
// observation. The dialog state lives ONLY in the same Host session capture
// entry as the handoff record; the publish observation lives ONLY in the
// terminal Evidence unit's closed `facts` array (one optional fact). Neither is
// a MES fact, a second ledger, a durable pointer or an automation surface.
// ---------------------------------------------------------------------------

export const FRONTEND_DIALOG_ENTRY_KIND = 'frontend_dialog';
export const FRONTEND_FINISH_TOKEN = 'frontend finish';
export const FRONTEND_OBSERVATION_FACT_KIND = 'frontend_delivery_observation';
export const FRONTEND_OBSERVATION_REF_PREFIX = 'frontend-observation:v1:';

/** One frozen question record for one `(cycle, handoff blob digest)` scope. */
export interface FrontendDialogRecord {
  readonly kind: typeof FRONTEND_DIALOG_ENTRY_KIND;
  readonly native_key: string;
  readonly delivery_cycle_id: string;
  readonly acceptance_head: string;
  readonly handoff_blob_sha256: string;
  readonly question: string;
  readonly question_sha256: string;
}

/** One exact Git record the publish observation cites. */
export interface FrontendObservationRecordRef {
  readonly kind: 'batch' | 'adoption';
  readonly commit: string;
  readonly path: string;
  readonly sha256: string;
}

export interface FrontendObservationHandoff {
  readonly path: typeof FRONTEND_HANDOFF_PATH;
  readonly commit: string;
  readonly sha256: string;
}

/**
 * The ONE frontend observation carried by a terminal Evidence unit. `records`
 * are exact re-readable Git refs of matching `delivery/frontend/<cycle>/`
 * records; `pending` means an accepted handoff exists with no covering record.
 */
export interface FrontendObservation {
  readonly status: 'merged' | 'adopted' | 'pending' | 'unverifiable';
  readonly delivery_cycle_id: string;
  readonly handoff?: FrontendObservationHandoff;
  readonly records: readonly FrontendObservationRecordRef[];
  readonly reason?: string;
}

export type FrontendDialogResolution =
  | { readonly status: 'no_scope' }
  | { readonly status: 'unverifiable'; readonly reason: string; readonly observation: FrontendObservation }
  | { readonly status: 'confirmed'; readonly observation: FrontendObservation }
  | {
      readonly status: 'ask';
      readonly question: string;
      readonly record: FrontendDialogRecord;
      readonly observation: FrontendObservation;
    }
  | {
      readonly status: 'asked_unanswered';
      readonly question: string;
      readonly question_entry_id?: string;
      readonly observation: FrontendObservation;
    }
  | {
      readonly status: 'answered_not_confirmed';
      readonly question: string;
      readonly question_entry_id?: string;
      readonly reply_entry_id: string;
      readonly reply_sha256: string;
      readonly observation: FrontendObservation;
    }
  | {
      readonly status: 'confirmed_reply';
      readonly question: string;
      readonly question_entry_id?: string;
      readonly confirmation_entry_id: string;
      readonly confirmation_sha256: string;
      readonly observation: FrontendObservation;
      readonly adoption_request: FrontendAdoptionRequest;
    }
  | {
      readonly status: 'send_unknown';
      readonly question: string;
      readonly observation: FrontendObservation;
      readonly reason: string;
    };

/** The exact fields the EXISTING `frontend-merge` adoption boundary consumes. */
export interface FrontendAdoptionRequest {
  readonly boundary_type: 'frontend-merge';
  readonly frontend_form: 'adoption';
  readonly expected_head: string;
  readonly expected_branch: string;
  readonly delivery_cycle_id: string;
  readonly handoff_commit: string;
  readonly handoff_blob_sha256: string;
  readonly finish_commit: string;
  readonly confirmation_entry_id: string;
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function entryMessage(entry: Record<string, unknown>): Record<string, unknown> | undefined {
  return recordValue(entry.message) ?? entry;
}

function entryRole(entry: Record<string, unknown>): string | undefined {
  const message = entryMessage(entry);
  return typeof message?.role === 'string' ? (message.role as string) : undefined;
}

function entryText(entry: Record<string, unknown>): string | undefined {
  const message = entryMessage(entry);
  if (message === undefined) return undefined;
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    const part = recordValue(block);
    if (part !== undefined && part.type === 'text' && typeof part.text === 'string') {
      parts.push(part.text);
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

function dialogRecordFrom(value: unknown): FrontendDialogRecord | undefined {
  const data = recordValue(value);
  if (data === undefined) return undefined;
  if (data.kind !== FRONTEND_DIALOG_ENTRY_KIND) return undefined;
  if (!nonEmpty(data.native_key) || !nonEmpty(data.delivery_cycle_id)) return undefined;
  if (!nonEmpty(data.acceptance_head) || !FULL_GIT_OBJECT_ID.test(data.acceptance_head)) return undefined;
  if (!nonEmpty(data.handoff_blob_sha256) || !SHA256_RE.test(data.handoff_blob_sha256)) return undefined;
  if (!nonEmpty(data.question) || !nonEmpty(data.question_sha256) || !SHA256_RE.test(data.question_sha256)) return undefined;
  return {
    kind: FRONTEND_DIALOG_ENTRY_KIND,
    native_key: data.native_key,
    delivery_cycle_id: data.delivery_cycle_id,
    acceptance_head: data.acceptance_head,
    handoff_blob_sha256: data.handoff_blob_sha256,
    question: data.question,
    question_sha256: data.question_sha256,
  };
}

/** Every dialog record on the ACTIVE Host session branch, in branch order. */
export function frontendDialogRecordsFromBranch(entries: readonly unknown[]): readonly FrontendDialogRecord[] {
  const records: FrontendDialogRecord[] = [];
  for (const entry of selectActiveSessionBranch(entries)) {
    if (entry.type !== 'custom' || entry.customType !== SOURCE_INTAKE_CAPTURE_ENTRY_TYPE) continue;
    const record = dialogRecordFrom(entry.data);
    if (record !== undefined) records.push(record);
  }
  return records;
}

function isAncestorCommit(gitRoot: string, ancestor: string, descendant: string): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], {
      cwd: gitRoot,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    return true;
  } catch {
    return false;
  }
}

function frontendRecordPaths(gitRoot: string, head: string, cycle: string): { readonly ok: true; readonly paths: readonly string[] } | { readonly ok: false; readonly reason: string } {
  const prefix = `delivery/frontend/${cycle}`;
  try {
    const raw = execFileSync('git', ['-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', head, '--', prefix], {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const paths = raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .filter((line) => line.startsWith(`${prefix}/`))
      .filter((line) => !line.slice(prefix.length + 1).includes('/'));
    return { ok: true, paths: [...new Set(paths)].sort() };
  } catch (error) {
    return {
      ok: false,
      reason: `cannot enumerate the controlled frontend records under ${JSON.stringify(prefix)} at ${JSON.stringify(head)}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function recordIntroducingCommit(gitRoot: string, head: string, relative: string): string | undefined {
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%H', head, '--', relative], {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    return FULL_GIT_OBJECT_ID.test(out) ? out : undefined;
  } catch {
    return undefined;
  }
}

type FrontendRecordRead =
  | { readonly ok: true; readonly records: readonly FrontendObservationRecordRef[] }
  | { readonly ok: false; readonly reason: string };

function readFrontendRecordsAt(input: {
  readonly gitRoot: string;
  readonly head: string;
  readonly cycle: string;
  readonly handoffSha256: string;
}): FrontendRecordRead {
  const listed = frontendRecordPaths(input.gitRoot, input.head, input.cycle);
  if (!listed.ok) return listed;
  const records: FrontendObservationRecordRef[] = [];
  for (const relative of listed.paths) {
    const base = relative.slice(relative.lastIndexOf('/') + 1);
    const isBatch = /^batch-[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(base);
    const isAdoption = /^adoption-[a-f0-9]{64}\.json$/.test(base);
    if (!isBatch && !isAdoption) continue;
    let blob: { readonly bytes: Buffer; readonly sha256: string } | undefined;
    try {
      blob = readGitBlobAtCommit(input.gitRoot, input.head, relative);
    } catch (error) {
      return {
        ok: false,
        reason: `frontend record ${JSON.stringify(relative)} is unreadable at ${JSON.stringify(input.head)}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (blob === undefined) {
      return { ok: false, reason: `frontend record ${JSON.stringify(relative)} is absent at ${JSON.stringify(input.head)} although it was enumerated` };
    }
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(blob.bytes.toString('utf8')) as Record<string, unknown>;
    } catch {
      return { ok: false, reason: `frontend record ${JSON.stringify(relative)} is not valid JSON` };
    }
    if (data.schema !== 'proofloop/frontend-merge/v1' || data.kind !== (isBatch ? 'batch' : 'adoption')) {
      return { ok: false, reason: `frontend record ${JSON.stringify(relative)} does not carry the controlled merge-record schema/kind` };
    }
    if (data.delivery_cycle_id !== input.cycle) {
      return { ok: false, reason: `frontend record ${JSON.stringify(relative)} names another delivery cycle` };
    }
    const handoff = recordValue(data.handoff);
    if (handoff === undefined || handoff.path !== FRONTEND_HANDOFF_PATH || typeof handoff.blob_sha256 !== 'string') {
      return { ok: false, reason: `frontend record ${JSON.stringify(relative)} carries no closed handoff binding` };
    }
    // A record for another accepted handoff range is a foreign record: it is
    // NEVER converted into coverage of the current scope.
    if (handoff.blob_sha256 !== input.handoffSha256) continue;
    if (isBatch) {
      const expectedId = base.slice('batch-'.length, -'.json'.length);
      if (data.batch_id !== expectedId || !nonEmpty(data.batch_head) || !FULL_GIT_OBJECT_ID.test(data.batch_head)) {
        return { ok: false, reason: `frontend batch record ${JSON.stringify(relative)} does not carry its own batch identity / fixed head` };
      }
    } else {
      const expectedDigest = base.slice('adoption-'.length, -'.json'.length);
      if (handoff.blob_sha256 !== expectedDigest) {
        return { ok: false, reason: `frontend adoption record ${JSON.stringify(relative)} is not addressed by its own handoff digest` };
      }
      const confirmation = recordValue(data.confirmation);
      if (confirmation === undefined || confirmation.source !== 'user_message' || !nonEmpty(confirmation.entry_id) || !nonEmpty(confirmation.sha256)) {
        return { ok: false, reason: `frontend adoption record ${JSON.stringify(relative)} carries no user-message confirmation` };
      }
      if (!nonEmpty(data.finish_commit) || !FULL_GIT_OBJECT_ID.test(data.finish_commit)) {
        return { ok: false, reason: `frontend adoption record ${JSON.stringify(relative)} carries no exact finish commit` };
      }
    }
    const commit = recordIntroducingCommit(input.gitRoot, input.head, relative);
    if (commit === undefined) {
      return { ok: false, reason: `frontend record ${JSON.stringify(relative)} has no readable introducing commit` };
    }
    let atCommit: { readonly sha256: string } | undefined;
    try {
      atCommit = readGitBlobAtCommit(input.gitRoot, commit, relative);
    } catch (error) {
      return {
        ok: false,
        reason: `frontend record ${JSON.stringify(relative)} cannot be re-read at its introducing commit ${JSON.stringify(commit)}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (atCommit === undefined || atCommit.sha256 !== blob.sha256) {
      return {
        ok: false,
        reason: `frontend record ${JSON.stringify(relative)} differs from its introducing commit ${JSON.stringify(commit)} — a mutable record never covers the current scope`,
      };
    }
    records.push({ kind: isBatch ? 'batch' : 'adoption', commit, path: relative, sha256: blob.sha256 });
  }
  return { ok: true, records };
}

/**
 * Derive the ONE frontend observation from the accepted handoff record on the
 * active Host session branch and the controlled `delivery/frontend/<cycle>/`
 * records visible at `head`. Absent handoff records (or a handoff accepted
 * after `head`) produce NO observation, so a historical publish basis is not
 * retroactively changed. Any unreadable input yields `unverifiable` — never a
 * guessed completion and never a publish blocker.
 */
/** Current Git head of the project root (the dialog's recovery surface). */
export function readFrontendDialogHead(projectRoot: string): string {
  return resolveGitCommit(resolveGitRoot(projectRoot), 'HEAD');
}

export function observeFrontendDelivery(input: {
  readonly projectRoot: string;
  readonly head: string;
  readonly deliveryCycleId: string;
  readonly entries: readonly unknown[];
}): FrontendObservation | undefined {
  const records = frontendHandoffRecordsFromBranch(input.entries).filter(
    (record) => record.delivery_cycle_id === input.deliveryCycleId,
  );
  if (records.length === 0) return undefined;
  const record = records[records.length - 1];
  const resolution = resolveFrontendHandoff({
    projectRoot: input.projectRoot,
    deliveryCycleId: input.deliveryCycleId,
    records,
  });
  if (resolution.status === 'none') return undefined;
  if (resolution.status !== 'accepted') {
    return {
      status: 'unverifiable',
      delivery_cycle_id: input.deliveryCycleId,
      records: [],
      reason: `the accepted frontend handoff is not currently resolvable (${resolution.reason})`,
    };
  }
  let gitRoot: string;
  try {
    gitRoot = resolveGitRoot(input.projectRoot);
  } catch (error) {
    return {
      status: 'unverifiable',
      delivery_cycle_id: input.deliveryCycleId,
      records: [],
      reason: `cannot resolve the canonical Git root for the frontend observation: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  // Acceptance after this publish basis is not part of that basis: replaying an
  // older publish must never see a later handoff/confirmation.
  if (!isAncestorCommit(gitRoot, record.acceptance_head, input.head)) {
    return undefined;
  }
  let blob: { readonly sha256: string } | undefined;
  try {
    blob = readGitBlobAtCommit(gitRoot, record.acceptance_head, FRONTEND_HANDOFF_PATH);
  } catch (error) {
    return {
      status: 'unverifiable',
      delivery_cycle_id: input.deliveryCycleId,
      handoff: { path: FRONTEND_HANDOFF_PATH, commit: record.acceptance_head, sha256: record.blob_sha256 },
      records: [],
      reason: `cannot read the accepted frontend handoff at ${JSON.stringify(record.acceptance_head)}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (blob === undefined || blob.sha256 !== record.blob_sha256) {
    return {
      status: 'unverifiable',
      delivery_cycle_id: input.deliveryCycleId,
      handoff: { path: FRONTEND_HANDOFF_PATH, commit: record.acceptance_head, sha256: record.blob_sha256 },
      records: [],
      reason: `the accepted frontend handoff blob does not match its record digest at ${JSON.stringify(record.acceptance_head)}`,
    };
  }
  const handoff: FrontendObservationHandoff = {
    path: FRONTEND_HANDOFF_PATH,
    commit: record.acceptance_head,
    sha256: record.blob_sha256,
  };
  const read = readFrontendRecordsAt({
    gitRoot,
    head: input.head,
    cycle: input.deliveryCycleId,
    handoffSha256: record.blob_sha256,
  });
  if (!read.ok) {
    return {
      status: 'unverifiable',
      delivery_cycle_id: input.deliveryCycleId,
      handoff,
      records: [],
      reason: read.reason,
    };
  }
  if (read.records.length === 0) {
    return { status: 'pending', delivery_cycle_id: input.deliveryCycleId, handoff, records: [] };
  }
  const adopted = read.records.some((entry) => entry.kind === 'adoption');
  return {
    status: adopted ? 'adopted' : 'merged',
    delivery_cycle_id: input.deliveryCycleId,
    handoff,
    records: read.records,
  };
}

/** Canonical desensitized observation locator carried by the one fact ref. */
export function serializeFrontendObservation(observation: FrontendObservation): string {
  const body: Record<string, unknown> = {
    status: observation.status,
    delivery_cycle_id: observation.delivery_cycle_id,
    ...(observation.handoff === undefined ? {} : { handoff: {
      path: observation.handoff.path,
      commit: observation.handoff.commit,
      sha256: observation.handoff.sha256,
    } }),
    records: observation.records.map((record) => ({
      kind: record.kind,
      commit: record.commit,
      path: record.path,
      sha256: record.sha256,
    })),
    ...(observation.reason === undefined ? {} : { reason: observation.reason }),
  };
  return `${FRONTEND_OBSERVATION_REF_PREFIX}${JSON.stringify(body)}`;
}

export function parseFrontendObservationReference(ref: string): FrontendObservation | undefined {
  if (!ref.startsWith(FRONTEND_OBSERVATION_REF_PREFIX)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(ref.slice(FRONTEND_OBSERVATION_REF_PREFIX.length));
  } catch {
    return undefined;
  }
  const value = recordValue(parsed);
  if (value === undefined) return undefined;
  const status = value.status;
  if (status !== 'merged' && status !== 'adopted' && status !== 'pending' && status !== 'unverifiable') return undefined;
  if (!nonEmpty(value.delivery_cycle_id)) return undefined;
  const handoffValue = recordValue(value.handoff);
  const handoff: FrontendObservationHandoff | undefined =
    handoffValue !== undefined &&
    handoffValue.path === FRONTEND_HANDOFF_PATH &&
    nonEmpty(handoffValue.commit) &&
    FULL_GIT_OBJECT_ID.test(handoffValue.commit) &&
    nonEmpty(handoffValue.sha256) &&
    SHA256_RE.test(handoffValue.sha256)
      ? { path: FRONTEND_HANDOFF_PATH, commit: handoffValue.commit, sha256: handoffValue.sha256 }
      : undefined;
  const recordsValue = value.records;
  if (!Array.isArray(recordsValue)) return undefined;
  const records: FrontendObservationRecordRef[] = [];
  for (const item of recordsValue) {
    const record = recordValue(item);
    if (record === undefined) return undefined;
    if (record.kind !== 'batch' && record.kind !== 'adoption') return undefined;
    if (!nonEmpty(record.commit) || !FULL_GIT_OBJECT_ID.test(record.commit)) return undefined;
    if (!nonEmpty(record.path) || !nonEmpty(record.sha256) || !SHA256_RE.test(record.sha256)) return undefined;
    records.push({ kind: record.kind, commit: record.commit, path: record.path, sha256: record.sha256 });
  }
  return {
    status,
    delivery_cycle_id: value.delivery_cycle_id,
    ...(handoff === undefined ? {} : { handoff }),
    records,
    ...(typeof value.reason === 'string' && value.reason.length > 0 ? { reason: value.reason } : {}),
  };
}

/** True only for the exact user answer the one-time question asks for. */
export function isExplicitFrontendFinish(text: string): boolean {
  return text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[。.!！]+$/g, '')
    .trim()
    .toLowerCase() === FRONTEND_FINISH_TOKEN;
}

function frontendDialogQuestion(observation: FrontendObservation): string {
  const handoff = observation.handoff;
  const origin = handoff === undefined ? FRONTEND_HANDOFF_PATH : `${handoff.path} @ ${handoff.commit}`;
  const digest = handoff === undefined ? '' : `；blob sha256=${handoff.sha256}`;
  return [
    `本轮前端范围：delivery_cycle_id=${observation.delivery_cycle_id}；原件：${origin}${digest}。`,
    '发布 PROJECT_READY 前确认一次：本轮前端成果是否已完成并达到 frontend finish？',
    '如已完成，请只回复“frontend finish”；如未完成或无法确认，请直接说明。该答复不会阻断原交付核对与发布。',
  ].join('\n');
}

function makeDialogRecord(observation: FrontendObservation): FrontendDialogRecord {
  const question = frontendDialogQuestion(observation);
  const handoff = observation.handoff;
  const nativeKey = `frontend_dialog:${observation.delivery_cycle_id}:${handoff?.sha256 ?? 'unverifiable'}`;
  return {
    kind: FRONTEND_DIALOG_ENTRY_KIND,
    native_key: nativeKey,
    delivery_cycle_id: observation.delivery_cycle_id,
    acceptance_head: handoff?.commit ?? '0'.repeat(40),
    handoff_blob_sha256: handoff?.sha256 ?? '0'.repeat(64),
    question,
    question_sha256: sha256Text(question),
  };
}

/**
 * Resolve the one-time frontend-finish dialog for the current accepted scope.
 *
 * Recovery order is fixed: an existing adoption record wins (no question); a
 * recorded question is re-read before any new question (never re-ask); a
 * recorded question with no matching assistant message is an explicit
 * `send_unknown` gap (neither resend nor wait). Only an exact `frontend finish`
 * user reply returns the adoption request of the SAME controlled boundary.
 */
export function resolveFrontendDialog(input: {
  readonly projectRoot: string;
  readonly head: string;
  readonly deliveryCycleId: string;
  readonly entries: readonly unknown[];
}): FrontendDialogResolution {
  const observation = observeFrontendDelivery(input);
  if (observation === undefined) return { status: 'no_scope' };
  if (observation.status === 'unverifiable') {
    return { status: 'unverifiable', reason: observation.reason ?? 'the frontend facts are unverifiable', observation };
  }
  if (observation.status === 'adopted') {
    return { status: 'confirmed', observation };
  }
  const branch = selectActiveSessionBranch(input.entries);
  const dialogEntries: { readonly record: FrontendDialogRecord; readonly index: number; readonly entryId?: string }[] = [];
  for (let index = 0; index < branch.length; index += 1) {
    const entry = branch[index];
    if (entry.type !== 'custom' || entry.customType !== SOURCE_INTAKE_CAPTURE_ENTRY_TYPE) continue;
    const record = dialogRecordFrom(entry.data);
    if (record === undefined) continue;
    if (record.delivery_cycle_id !== input.deliveryCycleId) continue;
    if (record.handoff_blob_sha256 !== observation.handoff?.sha256) continue;
    dialogEntries.push({ record, index, ...(typeof entry.id === 'string' ? { entryId: entry.id } : {}) });
  }
  if (dialogEntries.length === 0) {
    return { status: 'ask', question: frontendDialogQuestion(observation), record: makeDialogRecord(observation), observation };
  }
  const latest = dialogEntries[dialogEntries.length - 1];
  let questionIndex = -1;
  let questionEntryId: string | undefined;
  for (let index = latest.index + 1; index < branch.length; index += 1) {
    const entry = branch[index];
    if (entryRole(entry) !== 'assistant') continue;
    const text = entryText(entry);
    if (text !== undefined && text.includes(latest.record.question)) {
      questionIndex = index;
      if (typeof entry.id === 'string') questionEntryId = entry.id;
      break;
    }
  }
  if (questionIndex < 0) {
    return {
      status: 'send_unknown',
      question: latest.record.question,
      observation,
      reason:
        'the recorded frontend question has no matching assistant message on the active Host session branch — the send result is unknown; do NOT resend it and do NOT wait for it',
    };
  }
  for (let index = questionIndex + 1; index < branch.length; index += 1) {
    const entry = branch[index];
    if (entryRole(entry) !== 'user') continue;
    const text = entryText(entry);
    if (text === undefined || text.trim().length === 0) continue;
    if (text.includes('[herdr-link/1]')) continue; // a relayed Link delivery is never the user's own answer
    const replySha256 = sha256Text(text);
    const replyEntryId = typeof entry.id === 'string' ? entry.id : '';
    if (!isExplicitFrontendFinish(text)) {
      return {
        status: 'answered_not_confirmed',
        question: latest.record.question,
        ...(questionEntryId === undefined ? {} : { question_entry_id: questionEntryId }),
        reply_entry_id: replyEntryId,
        reply_sha256: replySha256,
        observation,
      };
    }
    const handoff = observation.handoff;
    if (handoff === undefined) {
      return { status: 'unverifiable', reason: 'the accepted handoff binding is unreadable', observation };
    }
    let mainBranch: string;
    try {
      mainBranch = readConfiguredMainBranch(resolveGitRoot(input.projectRoot));
    } catch (error) {
      return {
        status: 'unverifiable',
        reason: `cannot read the configured main branch for the adoption request: ${error instanceof Error ? error.message : String(error)}`,
        observation,
      };
    }
    return {
      status: 'confirmed_reply',
      question: latest.record.question,
      ...(questionEntryId === undefined ? {} : { question_entry_id: questionEntryId }),
      confirmation_entry_id: replyEntryId,
      confirmation_sha256: replySha256,
      observation,
      adoption_request: {
        boundary_type: 'frontend-merge',
        frontend_form: 'adoption',
        expected_head: input.head,
        expected_branch: mainBranch,
        delivery_cycle_id: input.deliveryCycleId,
        handoff_commit: handoff.commit,
        handoff_blob_sha256: handoff.sha256,
        finish_commit: input.head,
        confirmation_entry_id: replyEntryId,
      },
    };
  }
  return {
    status: 'asked_unanswered',
    question: latest.record.question,
    ...(questionEntryId === undefined ? {} : { question_entry_id: questionEntryId }),
    observation,
  };
}
