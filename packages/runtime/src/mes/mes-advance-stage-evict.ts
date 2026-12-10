/**
 * @proofloop/runtime — the Runtime half of `wol stage-rotation`
 * (`.agents/contracts/brain/automation/rotation.md#/entities/mes-transition-operation`
 * and `#/entities/mes-working-set-rotation`).
 *
 * What this module owns
 * --------------------
 *  1. Phase 1 of ONE `stage-evict` call: it drives the EXISTING controlled
 *     archive owner (`executeStageArchive`) — this module never re-implements
 *     the archive, its closed set, its dirty gate or its authorization face;
 *  2. the idempotent short-circuit. The owner's own replay answer is a typed
 *     `NOT_ARCHIVABLE` (the archive root is single-use), which would deadlock
 *     the transition: "Runtime already archived, process killed before Phase 2"
 *     would refuse forever and Phase 2 would never run. The short-circuit is a
 *     BOOLEAN EXISTENCE probe — Stage directory still tracked at HEAD, archive
 *     root present at HEAD — with no SHA / byte / mode / provenance
 *     verification, no pre-image binding and no cross-step partial;
 *  3. the narrow typed result consumed by Phase 2: `success-performed` carries
 *     the archive commit IN THE RETURN VALUE ONLY (Phase 2 must never read,
 *     verify or persist it), `success-already` carries the short-circuit, and
 *     every refusal keeps its owner's code (`STAGE_ARCHIVE.*`,
 *     `STAGE_OPERATION_AUTHORIZATION.*`) verbatim.
 *
 * What this module deliberately does NOT do
 * ----------------------------------------
 * The probe answers on the DECLARED Stage identity alone (a `/^S\d+$/` path
 * safety guard), so a request whose Stage cannot be path-addressed is forwarded
 * to the owner unchanged and the owner's own `STAGE_ARCHIVE.REQUEST_INVALID`
 * answers. Every other request field belongs to the owner (Phase 1, performed
 * quadrant) or to the MES half (Phase 2), never to this probe.
 *
 * no MES read, no MES lock, no MES write (the commit can never be persisted
 * from here), no Git write beyond the owner's own controlled boundary, no
 * retry, no rollback, and no second archive semantics.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  executeStageArchive,
  StageArchiveError,
  STAGE_ARCHIVE_ROOT,
  STAGE_ARCHIVE_STAGE_DIR,
  type StageArchiveBlockage,
  type StageArchiveActualState,
  type StageArchiveMoveRecord,
  type StageArchiveRequest,
} from '../stage-archive';
import { StageOperationAuthorizationError } from '../stage-operation-authorization';

/**
 * The four outcomes of the boolean existence probe
 * (`Stage directory tracked at HEAD` × `archive root present at HEAD`).
 *
 *  - `perform`: tracked × absent — the owner performs the archive;
 *  - `already`: gone × present — the idempotent short-circuit, zero write;
 *  - `destination-occupied`: tracked × present — a half-completed archive;
 *  - `nothing-to-archive`: gone × absent — there is no object to archive.
 */
export const STAGE_EVICT_QUADRANTS = [
  'perform',
  'already',
  'destination-occupied',
  'nothing-to-archive',
] as const;

export type StageEvictQuadrant = (typeof STAGE_EVICT_QUADRANTS)[number];

/** Typed success of ONE Runtime-half call (`success-performed{commit}`). */
export interface StageEvictPerformedOutcome {
  readonly state: 'success';
  readonly result: 'success-performed';
  readonly quadrant: 'perform';
  /** The archive commit — a RETURN-VALUE fact, never persisted by Phase 2. */
  readonly commit: string;
  readonly pre_commit_head: string;
  readonly commit_message: string;
  readonly cycle_key: string;
  readonly moved: readonly StageArchiveMoveRecord[];
}

/** Idempotent short-circuit: the archive already happened, nothing moved. */
export interface StageEvictAlreadyOutcome {
  readonly state: 'success';
  readonly result: 'success-already';
  readonly quadrant: 'already';
  readonly archive_root: string;
}

/**
 * Typed no-write refusal. `code` is the owner's own code
 * (`STAGE_ARCHIVE.*` / `STAGE_OPERATION_AUTHORIZATION.*`) verbatim, so a refusal
 * is never reclassified on this half.
 */
export interface StageEvictRejectedOutcome {
  readonly state: 'rejected';
  readonly code: string;
  readonly message: string;
  /** Present whenever the existence probe ran (a request-shape refusal has none). */
  readonly quadrant?: StageEvictQuadrant;
  readonly blockages?: readonly StageArchiveBlockage[];
  readonly actual?: StageArchiveActualState;
}

export type StageEvictRuntimeOutcome =
  | StageEvictPerformedOutcome
  | StageEvictAlreadyOutcome
  | StageEvictRejectedOutcome;

/** Fail-closed code for an unexpected failure inside the Runtime half. */
export const STAGE_EVICT_RUNTIME_FAILURE_CODE = 'STAGE_EVICT.RUNTIME_FAILURE';

/**
 * Runtime half of `wol stage-rotation`: pre-read short-circuit →
 * the existing archive owner. Never retries, never rolls back, never writes MES.
 */
export function runStageEvictRuntimeHalf(
  root: string,
  request: StageArchiveRequest,
): StageEvictRuntimeOutcome {
  const stage = probeStageOf(request);
  if (stage === undefined) {
    // The closed request schema belongs to the archive owner: a request whose
    // Stage identity cannot even be probed is forwarded UNCHANGED, so the
    // owner's own `STAGE_ARCHIVE.REQUEST_INVALID` refusal answers.
    return runArchiveOwner(root, request, undefined);
  }
  let stageDirTracked: boolean;
  let archiveRootAtHead: boolean;
  try {
    stageDirTracked = gitTrackedAtHead(root, `${STAGE_ARCHIVE_STAGE_DIR}/${stage}`);
    archiveRootAtHead = gitTrackedAtHead(root, `${STAGE_ARCHIVE_ROOT}/${stage}`);
  } catch (error) {
    // The probe is the ONLY read this half performs on its own; a probe failure
    // fails closed WITHOUT touching the archive owner or any MES state.
    const detail = error instanceof Error ? error.message : String(error);
    return {
      state: 'rejected',
      code: STAGE_EVICT_RUNTIME_FAILURE_CODE,
      message: 'the stage-evict existence probe failed closed (no archive action, no MES change): ' + detail,
    };
  }
  if (stageDirTracked) {
    // Half-completed archive: the Stage directory is still present AND the
    // destination already exists. A genuine closed-set violation — typed refusal,
    // never a second archive on top of it.
    if (archiveRootAtHead) return halfCompletedArchiveRefusal(root, stage);
    return runArchiveOwner(root, request, 'perform');
  }
  if (archiveRootAtHead) {
    // The idempotent short-circuit: the Stage directory is gone and the archive
    // root is at HEAD. No move, no second archive event and — deliberately — no
    // SHA / byte / mode / provenance verification.
    return {
      state: 'success',
      result: 'success-already',
      quadrant: 'already',
      archive_root: `${STAGE_ARCHIVE_ROOT}/${stage}`,
    };
  }
  return nothingToArchiveRefusal(stage);
}

/** The Stage identity the existence probe may path-address (the owner re-validates). */
const STAGE_PROBE_RE = /^S\d+$/;

function probeStageOf(request: StageArchiveRequest): string | undefined {
  const stage = (request as { readonly stage?: unknown } | null | undefined)?.stage;
  return typeof stage === 'string' && STAGE_PROBE_RE.test(stage) ? stage : undefined;
}

/** Boolean existence ONLY: does HEAD track anything under this root-relative path? */
function gitTrackedAtHead(root: string, relative: string): boolean {
  const listing = execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD', '--', relative], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return listing.split('\n').some((entry) => entry.trim().length > 0);
}

function presentOnDisk(root: string, relative: string): boolean {
  try {
    fs.lstatSync(path.join(root, relative));
    return true;
  } catch {
    return false;
  }
}

/**
 * One typed no-write refusal of the short-circuit, in the archive owner's own
 * refusal family: the same `STAGE_ARCHIVE.NOT_ARCHIVABLE` code and the owner's
 * own blockage codes, so Phase 2 consumes ONE refusal vocabulary.
 */
function stageEvictRefusal(
  quadrant: StageEvictQuadrant,
  blockages: readonly StageArchiveBlockage[],
): StageEvictRejectedOutcome {
  return {
    state: 'rejected',
    code: 'STAGE_ARCHIVE.NOT_ARCHIVABLE',
    quadrant,
    message: `the Stage is not archivable (stage-evict short-circuit ${quadrant}): ${blockages
      .map((blockage) => `${blockage.code} (${blockage.reason})`)
      .join('; ')}`,
    blockages,
  };
}

/**
 * Half-completed archive: the Stage directory is still tracked at HEAD while the
 * archive root already exists. A genuine closed-set violation — reported with the
 * owner's destination blockages, never "repaired" by a second archive.
 */
function halfCompletedArchiveRefusal(root: string, stage: string): StageEvictRejectedOutcome {
  const rootPath = `${STAGE_ARCHIVE_ROOT}/${stage}`;
  const stagePath = `${STAGE_ARCHIVE_STAGE_DIR}/${stage}`;
  const blockages: StageArchiveBlockage[] = [];
  if (presentOnDisk(root, rootPath)) {
    blockages.push({ code: 'ARCHIVE_DESTINATION_OCCUPIED', reason: `the archive root already exists on disk: ${rootPath}` });
  }
  blockages.push({
    code: 'ARCHIVE_DESTINATION_EXISTED',
    reason: `the archive root is already present at HEAD while the Stage directory ${stagePath}/ is still tracked — a half-completed archive is never re-archived`,
  });
  return stageEvictRefusal('destination-occupied', blockages);
}

/** Nothing to archive: neither the Stage directory nor the archive root exists at HEAD. */
function nothingToArchiveRefusal(stage: string): StageEvictRejectedOutcome {
  const stagePath = `${STAGE_ARCHIVE_STAGE_DIR}/${stage}`;
  return stageEvictRefusal('nothing-to-archive', [
    {
      code: 'NO_TRACKED_FILES',
      reason: `the Stage directory ${stagePath}/ carries no tracked file at HEAD and the archive root ${STAGE_ARCHIVE_ROOT}/${stage} is absent at HEAD — nothing to archive`,
    },
  ]);
}

/** Forward to the EXISTING controlled archive owner (no second semantics). */
function runArchiveOwner(
  root: string,
  request: StageArchiveRequest,
  quadrant: StageEvictQuadrant | undefined,
): StageEvictRuntimeOutcome {
  try {
    const result = executeStageArchive(root, request);
    return {
      state: 'success',
      result: 'success-performed',
      quadrant: 'perform',
      commit: result.commit_sha,
      pre_commit_head: result.pre_commit_head,
      commit_message: result.commit_message,
      cycle_key: result.cycle_key,
      moved: result.moved,
    };
  } catch (error) {
    return ownerRejection(error, quadrant);
  }
}

/**
 * Pass the owner's typed refusal through VERBATIM. A refusal is the owner's
 * judgement, never re-derived here; an unexpected error fails closed.
 */
function ownerRejection(error: unknown, quadrant: StageEvictQuadrant | undefined): StageEvictRejectedOutcome {
  const shared = quadrant === undefined ? {} : { quadrant };
  if (error instanceof StageArchiveError) {
    return {
      state: 'rejected',
      code: error.code,
      message: error.message,
      ...shared,
      ...(error.blockages === undefined ? {} : { blockages: error.blockages }),
      ...(error.actual === undefined ? {} : { actual: error.actual }),
    };
  }
  if (error instanceof StageOperationAuthorizationError) {
    return { state: 'rejected', code: error.code, message: error.message, ...shared };
  }
  return {
    state: 'rejected',
    code: STAGE_EVICT_RUNTIME_FAILURE_CODE,
    message: error instanceof Error ? error.message : String(error),
    ...shared,
  };
}
