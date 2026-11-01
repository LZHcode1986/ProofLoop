/**
 * @proofloop/runtime — P6 stage-retirement mechanical seam (S32-E-T01).
 *
 * Ownership split (tech-spec/contracts.md §2.6 历史工作集边界声明 +
 * 历史工作集边界声明的读取集定义, acceptance E2E-48 / E2E-50 / E2E-51 /
 * E2E-52; .agents/contracts/framework/runtime.md#/entities/mes-stage-retirement-boundary):
 *
 *  - The retirement is the ONLY mechanical path that may SHRINK the durable
 *    MES fact set (a batch leaves the hot set only after its original bytes
 *    are preserved, Git-referenced and audit-read-back). It is NOT a NORMAL
 *    semantic event: the normal transaction layer keeps its
 *    preserve-by-default behavior untouched, and this seam NEVER accepts a
 *    caller-supplied batch / deletion list — the batch is resolved INTERNALLY
 *    from the current durable relation by (stage, delivery_cycle_id).
 *  - Two bounded entries, both fixture-scope-only by wiring (真实根零退场 —
 *    no automatic real-root retirement is attached anywhere):
 *      1. `preserveStageRetirementAudit` — the independent mechanical
 *         preservation entry. Accepts a root-bound explicit execution
 *         authorization and the EXACT already-accepted outcome, verifies the
 *         unique accepted three-axis PASS Review ref, and preserves the
 *         ORIGINAL snapshot.json / snapshot.previous.json bytes, the Stage
 *         batch envelopes and the C-auditable finding/disposition subset
 *         (plus optional forensic originals) into Stage-directory audit
 *         carriers committed through the EXISTING controlled Git boundary
 *         (`stage-close`). Runs BEFORE the P5 archive — D's rename then
 *         carries the carriers into delivery/archive.
 *      2. `planStageRetirement` (zero-write) / `executeStageRetirement` — the
 *         final retirement. Consumes the P4/P5 acceptance basis, the D
 *         archive commit and the preservation audit refs; re-verifies
 *         EVERYTHING (never trusting caller success strings): accepted
 *         Review by exact ref, the archive commit tree, every carrier digest
 *         at its archived path, the C seam readback
 *         (`readHistoryAuditFacts`) of the finding/disposition carrier, and
 *         the open HUMAN_REQUIRED / necessary-dependency handover. Only then,
 *         under the ORIGINAL MES transaction lock and the store's atomic
 *         persist discipline (previous rotation first), it separates the
 *         offline audit from the hot set and persists the reduced set ONCE.
 *  - Failure closure: every refusal is typed BEFORE any MES write
 *    (MES-first退场 is forbidden); a persist-window failure after the Git and
 *    audit facts are durable reports TYPED partial-success with the ACTUAL
 *    current/previous persistence window and never auto-retries, rolls back,
 *    resets or seizes another writer's lock; a replay over the actual state
 *    resolves an empty batch → idempotent already-retired.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { canonicalPathWithinRoot, PathReadError, readRootBoundFile } from '../path-guard';
import { assertAuthorizationBoundToPreservation, assertStageOperationAuthorization } from '../stage-operation-authorization';
import { canonicalStringify } from '../canonical';
import { closeGitBoundary, GitBoundaryError } from '../git-boundary';
import { readEvidenceUnit } from '../evidence/flow-evidence-read';
import { EvidenceError, parseEvidenceUnitPath } from '../evidence/flow-evidence';
import { validate as validateReviewFamilyUnit } from '../evidence/family-review';
import { mergeEvidenceViews, resolveEvidenceBindingViews } from '../evidence/evidence-binding';

import { verifyWorkLineageGraphError } from './binding';
import {
  resolveTransactionBindingError,
  unambiguousStageSupportCohortsError,
} from './relation-validation';
import { resolveHumanRequiredConditions } from './human-required-oracle';
import { classifyFrozenHistoryGapIds } from './frozen-history-gaps';
import { readHistoryAuditFacts } from './history-audit';

import { acquireTransactionLock, MesTransactionError } from './transaction';
import {
  MES_PREVIOUS_SNAPSHOT_REL,
  MES_SNAPSHOT_REL,
  MesSnapshotStore,
  MesSnapshotStoreError,
} from './store';
import type { MesFactEnvelope } from './types';

// ---------------------------------------------------------------------------
// Closed typed failure surface
// ---------------------------------------------------------------------------

export type StageRetirementErrorCode =
  | 'STAGE_RETIREMENT.REQUEST_INVALID'
  | 'STAGE_RETIREMENT.AUTHORIZATION_INVALID'
  | 'STAGE_RETIREMENT.REVIEW_NOT_ACCEPTED'
  | 'STAGE_RETIREMENT.PRESERVATION_MISSING'
  | 'STAGE_RETIREMENT.ARCHIVE_NOT_VERIFIED'
  | 'STAGE_RETIREMENT.AUDIT_UNRELIABLE'
  | 'STAGE_RETIREMENT.OWNER_NOT_HANDED_OVER'
  | 'STAGE_RETIREMENT.LOCK_BUSY'
  | 'STAGE_RETIREMENT.PARTIAL_SUCCESS';

export interface StageRetirementRefusal {
  readonly code: StageRetirementErrorCode;
  readonly reason: string;
}

/** The ACTUAL durable persistence window after a persist failure (never reset). */
export interface StageRetirementActualState {
  readonly current_present: boolean;
  readonly current_sha256?: string;
  readonly current_fact_count?: number;
  /** Batch identities still present in the ACTUAL current snapshot. */
  readonly current_batch_fact_ids_present: readonly string[];
  readonly previous_present: boolean;
  readonly previous_sha256?: string;
  readonly previous_fact_count?: number;
  readonly previous_batch_fact_ids_present?: readonly string[];
}

export class StageRetirementError extends Error {
  public readonly code: StageRetirementErrorCode;
  public readonly refusals?: readonly StageRetirementRefusal[];
  public readonly actual?: StageRetirementActualState;

  constructor(
    code: StageRetirementErrorCode,
    message: string,
    extras: {
      refusals?: readonly StageRetirementRefusal[];
      actual?: StageRetirementActualState;
    } = {},
  ) {
    super(message);
    this.name = 'StageRetirementError';
    this.code = code;
    this.refusals = extras.refusals;
    this.actual = extras.actual;
  }
}

function retireFail(code: StageRetirementErrorCode, message: string, extras: { refusals?: readonly StageRetirementRefusal[]; actual?: StageRetirementActualState } = {}): never {
  throw new StageRetirementError(code, message, extras);
}

// ---------------------------------------------------------------------------
// Closed request / result shapes
// ---------------------------------------------------------------------------

const STAGE_RE = /^S\d+$/;
const SHA1_RE = /^[a-f0-9]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

/** The exact Evidence ref input (commit + root-relative path + SHA-256). */
export interface StageRetirementExactRef {
  readonly commit: string;
  readonly path: string;
  readonly sha256: string;
}

export type StageRetirementCarrierKind =
  | 'snapshot'
  | 'previous'
  | 'stage-batch'
  | 'stage-findings'
  | 'forensic';

export interface StageRetirementCarrierRef {
  readonly path: string;
  readonly sha256: string;
  readonly kind: StageRetirementCarrierKind;
}

/**
 * The external exact ref of one operation's execution authorization artifact
 * (fixture-scoped; `commit` is mandatory, so the artifact bytes are read from
 * Git — never from the worktree — and the operation scope is proven by the
 * shared stage-operation authorization check).
 */
export interface StageRetirementAuthorizationRef {
  readonly commit: string;
  readonly path: string;
  readonly sha256: string;
}

const FORENSIC_REF_FIELDS = new Set(['commit', 'path', 'sha256']);

function validateExactRef(ref: unknown, label: string): void {
  if (typeof ref !== 'object' || ref === null) retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `${label} must be an object`);
  for (const key of Object.keys(ref as Record<string, unknown>)) {
    if (!FORENSIC_REF_FIELDS.has(key)) {
      retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `unknown field ${JSON.stringify(key)} in ${label} (closed shape)`);
    }
  }
  const value = ref as StageRetirementExactRef;
  if (typeof value.commit !== 'string' || !SHA1_RE.test(value.commit)) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `${label}.commit must be a 40-char lowercase Git SHA`);
  }
  if (typeof value.path !== 'string' || value.path.length === 0 || CONTROL_CHARS_RE.test(value.path)) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `${label}.path must be a non-empty root-relative path`);
  }
  if (typeof value.sha256 !== 'string' || !SHA256_RE.test(value.sha256)) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `${label}.sha256 must be a 64-char lowercase hex SHA-256`);
  }
}

function validateStageAndCycle(stage: unknown, cycle: unknown): void {
  if (typeof stage !== 'string' || !STAGE_RE.test(stage)) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `stage must match /^S\\d+$/, received ${JSON.stringify(stage)}`);
  }
  if (typeof cycle !== 'string' || cycle.length === 0 || CONTROL_CHARS_RE.test(cycle)) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'delivery_cycle_id must be a non-empty trusted cycle key');
  }
}
function validateAuthorization(ref: unknown, label: string): void {
  if (typeof ref !== 'object' || ref === null) retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `${label} must be an object`);
  for (const key of Object.keys(ref as Record<string, unknown>)) {
    if (key !== 'commit' && key !== 'path' && key !== 'sha256') {
      retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `unknown field ${JSON.stringify(key)} in ${label} (closed shape)`);
    }
  }
  const value = ref as StageRetirementAuthorizationRef;
  if (typeof value.commit !== 'string' || !SHA1_RE.test(value.commit)) {
    retireFail(
      'STAGE_RETIREMENT.REQUEST_INVALID',
      `${label}.commit must be a 40-char lowercase Git SHA — a {path, sha256} pair is an arbitrary anchor, not an execution authorization`,
    );
  }
  if (typeof value.path !== 'string' || value.path.length === 0 || CONTROL_CHARS_RE.test(value.path)) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `${label}.path must be a non-empty root-relative path`);
  }
  if (typeof value.sha256 !== 'string' || !SHA256_RE.test(value.sha256)) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `${label}.sha256 must be a 64-char lowercase hex SHA-256`);
  }
}

export interface StageRetirementPreservationRequest {
  readonly stage: string;
  readonly delivery_cycle_id: string;
  /** The exact accepted three-axis PASS Review Evidence refs — ONE distinct identity. */
  readonly accepted_review_refs: readonly StageRetirementExactRef[];
  /** Trusted audit/source refs backing the review read (non-empty required). */
  readonly trusted_source_refs: readonly string[];
  /** Canonical project root identity supplied by the calling context. */
  readonly canonical_root: string;
  /** The `preserve` operation's own external exact-ref execution authorization. */
  readonly execution_authorization: StageRetirementAuthorizationRef;
  /** Applicable forensic originals (exact root-bound refs, copied verbatim). */
  readonly forensic_refs?: readonly StageRetirementExactRef[];
}

export interface StageRetirementPreservation {
  readonly stage: string;
  readonly cycle_key: string;
  readonly pre_commit_head: string;
  readonly commit_sha: string;
  readonly audit_root: string;
  readonly carriers: readonly StageRetirementCarrierRef[];
  readonly authorization: StageRetirementAuthorizationRef;
  /** The batch identities resolved at preservation time (ascending). */
  readonly batch_fact_ids: readonly string[];
  readonly accepted_review_ref: StageRetirementExactRef;
}

export interface StageRetirementRequest {
  readonly stage: string;
  readonly delivery_cycle_id: string;
  readonly accepted_review_refs: readonly StageRetirementExactRef[];
  readonly trusted_source_refs: readonly string[];
  /** Canonical project root identity supplied by the calling context. */
  readonly canonical_root: string;
  readonly execution_authorization: StageRetirementAuthorizationRef;
  /** The D full-Stage archive commit — re-read from the tree, never trusted. */
  readonly archive_commit: string;
  /**
   * The COMPLETE preservation output (`preserveStageRetirementAudit`'s own
   * result shape) — its provenance is re-proven from Git/bytes at retirement
   * time, never taken as a caller report.
   */
  readonly preservation: StageRetirementPreservation;
}

export interface StageRetirementOpenHumanRequired {
  readonly finding_ref: string;
  readonly stage_id?: string;
  readonly blocks_retirement: boolean;
}

export interface StageRetirementPlan {
  readonly stage: string;
  readonly cycle_key: string;
  readonly retirable: boolean;
  /** The batch resolved INTERNALLY from the current durable relation. */
  readonly batch_fact_ids: readonly string[];
  readonly current_fact_count: number;
  readonly resulting_fact_count: number;
  /** Frozen closed-set members inside the batch — CONSUMED via classifyFrozenHistoryGapIds, never a second list. */
  readonly frozen_gap_fact_ids_in_batch: readonly string[];
  readonly open_human_required: readonly StageRetirementOpenHumanRequired[];
  readonly refusals: readonly StageRetirementRefusal[];
}

export type StageRetirementOutcome = 'retired' | 'already-retired';

export interface StageRetirementResult {
  readonly outcome: StageRetirementOutcome;
  readonly stage: string;
  readonly cycle_key: string;
  readonly removed_fact_ids: readonly string[];
  readonly preserved_fact_count: number;
  readonly resulting_fact_count: number;
  readonly snapshot_sha256: string;
  readonly previous_rotated: boolean;
  readonly archive_commit: string;
  /** The verified audit carriers at their ARCHIVED paths. */
  readonly audit_carriers: readonly StageRetirementCarrierRef[];
}

// ---------------------------------------------------------------------------
// Mechanical helpers
// ---------------------------------------------------------------------------

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGit(root: string, args: readonly string[], encoding: 'utf8' | 'buffer' = 'utf8'): string | Buffer {
  try {
    return execFileSync('git', [...args], {
      cwd: root,
      encoding,
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 1024 * 1024 * 64,
    });
  } catch (error) {
    retireFail('STAGE_RETIREMENT.ARCHIVE_NOT_VERIFIED', `git ${args.join(' ')} failed: ${errorText(error)}`);
  }
}

function gitText(root: string, args: readonly string[]): string {
  return (runGit(root, args, 'utf8') as string).trim();
}

function gitBytes(root: string, args: readonly string[]): Buffer {
  return runGit(root, args, 'buffer') as Buffer;
}

function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function stageDirOf(stage: string): string {
  return `delivery/stages/${stage}`;
}

function auditRootOf(stage: string): string {
  return `${stageDirOf(stage)}/retirement-audit`;
}

function archiveRootOf(cycle: string, stage: string): string {
  return `delivery/archive/${cycle}/${stage}`;
}

/**
 * The deterministic pre-archive → archived carrier mapping: the full-Stage
 * P5 archive renames EVERYTHING under `delivery/stages/<stage>/` by the same
 * relative suffix into `delivery/archive/<cycle-key>/<stage>/`.
 */
/**
 * The ONE authority binding a preservation carrier's `kind` to its canonical
 * path inside the Stage audit root (relative to that root). `kind` is a
 * caller-visible label, so it is never trusted on its own: the label is
 * DERIVED from the path, and a carrier whose declared kind disagrees with its
 * derived kind is a re-labelled artifact (typed refusal, never a silent skip).
 */
const CARRIER_KIND_BY_SUFFIX: Readonly<Record<string, StageRetirementCarrierKind>> = Object.freeze({
  'snapshot.json': 'snapshot',
  'snapshot.previous.json': 'previous',
  'stage-batch.json': 'stage-batch',
  'stage-findings.json': 'stage-findings',
});

/**
 * The carrier kind the carrier's OWN path canonicalizes to, or `undefined`
 * when the path is not a lawful audit-carrier path for this Stage (the
 * `forensic/<basename>` sub-tree is the only nested class, and it must name a
 * real file).
 */
function derivedCarrierKind(carrierPath: string, stage: string): StageRetirementCarrierKind | undefined {
  const auditRoot = auditRootOf(stage);
  const prefix = `${auditRoot}/`;
  if (!carrierPath.startsWith(prefix)) return undefined;
  const relative = carrierPath.slice(prefix.length);
  const bySuffix = CARRIER_KIND_BY_SUFFIX[relative];
  if (bySuffix !== undefined) return bySuffix;
  const forensic = /^forensic\/([^/]+)$/.exec(relative);
  if (forensic !== null && CONTROL_CHARS_RE.test(forensic[1]) === false && forensic[1].length > 0) return 'forensic';
  return undefined;
}

/**
 * The auditing classes every lawful preservation must carry, DERIVED from the
 * preservation commit's own tree (the authoritative artifact of what 保全
 * actually produced) — never a hardcoded class table:
 *   - `snapshot` and `stage-batch` are the unconditional classes;
 *   - `previous` is mandatory iff the preservation really produced a
 *     `snapshot.previous.json` (the store rotates a previous only when a real
 *     pre-image existed, so this is a fact about the artifact, not a policy);
 *   - `stage-findings` is mandatory iff the preserved `stage-batch.json`
 *     carrier itself carries a finding/finding_disposition envelope;
 *   - every `forensic/*` path present in the tree is mandatory too.
 * The reverse direction is enforced as well: a reported class that the tree
 * does not carry is refused (a report cannot invent coverage).
 */
interface PreservationTreeCoverage {
  /** `kind -> the carrier path the preservation commit really carries`. */
  readonly pathsByKind: ReadonlyMap<StageRetirementCarrierKind, readonly string[]>;
}

function readPreservationTreeCoverage(root: string, commitSha: string, stage: string): PreservationTreeCoverage {
  const auditRoot = auditRootOf(stage);
  const listing = gitBytes(root, ['ls-tree', '-r', '--name-only', '-z', commitSha, '--', auditRoot])
    .toString()
    .split('\u0000')
    .filter((entry) => entry.length > 0)
    .sort();
  const pathsByKind = new Map<StageRetirementCarrierKind, string[]>();
  for (const path of listing) {
    const derived = derivedCarrierKind(path, stage);
    if (derived === undefined) continue;
    const list = pathsByKind.get(derived) ?? [];
    list.push(path);
    pathsByKind.set(derived, list);
  }
  return { pathsByKind };
}

/** The classes the tree says MUST be reported (bidirectional coverage). */
function requiredCarrierKinds(coverage: PreservationTreeCoverage, root: string, commitSha: string, stage: string, batchCarrierPath: string): readonly StageRetirementCarrierKind[] {
  const required = new Set<StageRetirementCarrierKind>(['snapshot', 'stage-batch']);
  if ((coverage.pathsByKind.get('previous') ?? []).length > 0) required.add('previous');
  for (const forensicPath of coverage.pathsByKind.get('forensic') ?? []) {
    void forensicPath;
    required.add('forensic');
  }
  // `stage-findings` is required iff the PRESERVED batch carrier itself holds a
  // finding / finding_disposition envelope — read from the tree, not reported.
  try {
    const batchBytes = gitBytes(root, ['show', `${commitSha}:${batchCarrierPath}`]);
    const container = JSON.parse(batchBytes.toString('utf8')) as { facts?: Array<{ fact_kind?: string }> };
    const carriesAudit = (Array.isArray(container.facts) ? container.facts : []).some(
      (fact) => fact.fact_kind === 'finding' || fact.fact_kind === 'finding_disposition',
    );
    if (carriesAudit) required.add('stage-findings');
  } catch {
    // An unreadable preserved batch carrier is itself refused by the digest /
    // coverage legs; keep `stage-findings` out of the derived requirement here.
  }
  return [...required].sort();
}

function archivedCarrierPath(carrierPath: string, cycle: string, stage: string): string {
  const prefix = `${stageDirOf(stage)}/`;
  if (!carrierPath.startsWith(prefix)) {
    retireFail(
      'STAGE_RETIREMENT.REQUEST_INVALID',
      `preservation carrier ${JSON.stringify(carrierPath)} does not live inside ${JSON.stringify(prefix)} — the archive mapping is undefined`,
    );
  }
  return `${archiveRootOf(cycle, stage)}/${carrierPath.slice(prefix.length)}`;
}


/**
 * Verify the unique accepted three-axis PASS Review by exact ref (the same
 * composition the P5 seam uses — one distinct identity, scope-bound read,
 * family validation, a `stage` fact = the PASS acceptance).
 */
function verifyAcceptedReviewPass(root: string, request: { stage: string; delivery_cycle_id: string; accepted_review_refs: readonly StageRetirementExactRef[]; trusted_source_refs: readonly string[] }): StageRetirementExactRef {
  if (request.accepted_review_refs.length === 0) {
    retireFail('STAGE_RETIREMENT.REVIEW_NOT_ACCEPTED', 'no accepted Review ref was supplied — an unaccepted Stage never retires');
  }
  const distinct = new Set(request.accepted_review_refs.map((ref) => `${ref.commit}@${ref.path}@${ref.sha256}`));
  if (distinct.size !== 1) {
    retireFail('STAGE_RETIREMENT.REVIEW_NOT_ACCEPTED', `the accepted Review PASS source must be exactly ONE distinct exact ref identity, found ${distinct.size}`);
  }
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
    if (!pass) {
      retireFail(
        'STAGE_RETIREMENT.REVIEW_NOT_ACCEPTED',
        `the accepted Review unit is not a three-axis PASS acceptance (fact kinds: ${familyUnit.facts
          .map((fact) => fact.fact_kind)
          .join(', ')}) — Review 返工 (FINDINGS/BLOCKED) never retires`,
      );
    }
  } catch (error) {
    const detail = error instanceof EvidenceError ? `${error.code}: ${error.message}` : errorText(error);
    retireFail('STAGE_RETIREMENT.REVIEW_NOT_ACCEPTED', `the accepted Review ref did not verify as a stage-scoped Review Evidence unit: ${detail}`);
  }
  return ref;
}

/**
 * The published-unit Evidence view collection (the same composition the P5
 * seam's execute-detail read uses): every published planning / human-required
 * unit under delivery/stages + delivery/evidence is rebuilt through the
 * single relation owner and merged with the durable facts. Post-archive the
 * retired Stage's units live in delivery/archive and correctly drop out —
 * the batch's own handover state was proven BEFORE the archive.
 */
function collectPublishedEvidenceViews(
  root: string,
  archivedStage?: { readonly cycle: string; readonly stage: string },
): readonly MesFactEnvelope[] {
  let head: string;
  let unitPaths: string[];
  try {
    head = gitText(root, ['rev-parse', 'HEAD']);
    unitPaths = gitBytes(root, ['ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', 'delivery/stages', 'delivery/evidence'])
      .toString()
      .split('\u0000')
      .filter((entry) => entry.length > 0)
      .filter((entry) => entry.includes('/evidence/'))
      .filter((entry) => {
        const family = parseEvidenceUnitPath(entry).family;
        return family === 'planning' || family === 'human-required';
      });
    // The retired Stage's own published units live in delivery/archive AFTER
    // the P5 archive. The handover safety check must still see them (the
    // batch's open-HR origins and resolutions are proven against their own
    // generation), so the retirement seam reads them from the ARCHIVED paths
    // and parses them under their original stage-local identities — an
    // explicit, retirement-scoped offline read that never enters normal
    // status/writer reads.
    if (archivedStage !== undefined) {
      const archivedRoot = archiveRootOf(archivedStage.cycle, archivedStage.stage);
      const originalPrefix = `${stageDirOf(archivedStage.stage)}/`;
      const archivedUnits = gitBytes(root, ['ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', archivedRoot])
        .toString()
        .split('\u0000')
        .filter((entry) => entry.length > 0 && entry.includes('/evidence/'))
        .filter((entry) => {
          const original = `${originalPrefix}${entry.slice(archivedRoot.length + 1)}`;
          const family = parseEvidenceUnitPath(original).family;
          return family === 'planning' || family === 'human-required';
        });
      unitPaths.push(...archivedUnits);
    }
  } catch (error) {
    if (error instanceof StageRetirementError && error.code === 'STAGE_RETIREMENT.ARCHIVE_NOT_VERIFIED') {
      // No Git repo / no HEAD in a bare fixture — there are no published
      // views to merge; the durable facts alone decide.
      return [];
    }
    throw error;
  }
  const groups = new Map<string, { subject: ReturnType<typeof parseEvidenceUnitPath>['subject']; refs: Array<{ commit: string; path: string; sha256: string }> }>();
  const archivedPrefix = archivedStage !== undefined ? `${archiveRootOf(archivedStage.cycle, archivedStage.stage)}/` : '';
  const rewrite = (relative: string): string =>
    archivedPrefix !== '' && relative.startsWith(archivedPrefix)
      ? `${stageDirOf(archivedStage!.stage)}/${relative.slice(archivedPrefix.length)}`
      : relative;
  for (const relative of unitPaths) {
    const isArchived = archivedPrefix !== '' && relative.startsWith(archivedPrefix);
    const parsed = parseEvidenceUnitPath(rewrite(relative));
    const bytes = gitBytes(root, ['show', `${head}:${relative}`]);
    // An archived unit is referenced at its ORIGINAL publish commit + path:
    // the P5 archive is a pure rename (blob/mode preserved), so the unit at
    // its pre-archive location verifies byte-identically and the view
    // resolver reads a path shape it owns.
    const refPath = isArchived ? rewrite(relative) : relative;
    const refCommit = isArchived
      ? gitText(root, ['log', '--diff-filter=A', '--format=%H', '-1', '--', refPath])
      : head;
    const key = `${parsed.subject.kind}:${parsed.subject.kind === 'stage' ? parsed.subject.stage_id : ''}:${parsed.subject.delivery_cycle_id}`;
    const group = groups.get(key) ?? { subject: parsed.subject, refs: [] };
    group.refs.push({ commit: refCommit, path: refPath, sha256: sha256Hex(bytes) });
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

/**
 * Prove a submitted preservation output against Git + bytes (never against
 * its own claims), in the pre-MES-write phase:
 *
 *  a) every carrier's declared `kind` equals the kind its OWN path derives
 *     (re-labelling is refused), no duplicate / foreign carrier path is
 *     accepted, and the mandatory classes plus the batch-conditional
 *     `stage-findings` class are all present;
 *  b) the declared `commit_sha` is a real commit, every carrier exists in ITS
 *     tree at its ORIGINAL (pre-archive) path with a byte-identical digest,
 *     that commit is an ANCESTOR of the archive commit (保全 before 归档), and
 *     `pre_commit_head` is its parent;
 *  c) `stage` / `cycle_key` / `audit_root` / `accepted_review_ref` match this
 *     request, and the recorded `batch_fact_ids` are exactly the finding /
 *     disposition identities the `stage-findings` carrier carries, with the
 *     recorded batch being a SUBSET of the batch the seam resolves now
 *     (facts legally added after 保全 stay covered by the batch-carrier digest
 *     plus the handover checks, never by a stale audit claim).
 *
 * Every failure is a typed refusal; the caller then runs the C readback and
 * the archive-tree checks exactly as before.
 */
function verifyPreservationProvenance(
  root: string,
  request: StageRetirementRequest,
  batch: readonly MesFactEnvelope[],
  current: readonly MesFactEnvelope[],
  push: (code: StageRetirementErrorCode, reason: string) => void,
): void {
  const p = request.preservation;
  const carriers = p.carriers;

  if (p.stage !== request.stage) {
    push('STAGE_RETIREMENT.PRESERVATION_MISSING', `the preservation belongs to Stage ${JSON.stringify(p.stage)}, not the retired Stage ${JSON.stringify(request.stage)}`);
  }
  if (p.cycle_key !== request.delivery_cycle_id) {
    push('STAGE_RETIREMENT.PRESERVATION_MISSING', `the preservation belongs to cycle ${JSON.stringify(p.cycle_key)}, not ${JSON.stringify(request.delivery_cycle_id)}`);
  }
  if (p.audit_root !== auditRootOf(request.stage)) {
    push('STAGE_RETIREMENT.PRESERVATION_MISSING', `the preservation audit root ${JSON.stringify(p.audit_root)} is not the Stage audit root ${JSON.stringify(auditRootOf(request.stage))}`);
  }
  if (
    p.accepted_review_ref.commit !== request.accepted_review_refs[0]?.commit ||
    p.accepted_review_ref.path !== request.accepted_review_refs[0]?.path ||
    p.accepted_review_ref.sha256 !== request.accepted_review_refs[0]?.sha256
  ) {
    push('STAGE_RETIREMENT.REVIEW_NOT_ACCEPTED', 'the preservation recorded a different accepted Review ref than the retired request verifies');
  }
  // The preservation's recorded authorization is its own `preserve` source: it
  // is re-verified as a distinct legal preserve artifact at the plan entry
  // (same Stage/cycle/root), so it is never forced to equal the `p6-retire`
  // exact ref of this call.

  // (a) kind ↔ path binding, no duplicates, mandatory + conditional classes.
  const byKind = new Map<StageRetirementCarrierKind, StageRetirementCarrierRef>();
  const seenPaths = new Set<string>();
  for (const carrier of carriers) {
    const derived = derivedCarrierKind(carrier.path, request.stage);
    if (derived === undefined) {
      push('STAGE_RETIREMENT.PRESERVATION_MISSING', `the carrier ${JSON.stringify(carrier.path)} is not a lawful Stage audit-carrier path`);
      continue;
    }
    if (carrier.kind !== derived) {
      push(
        'STAGE_RETIREMENT.PRESERVATION_MISSING',
        `the carrier ${JSON.stringify(carrier.path)} declares kind ${JSON.stringify(carrier.kind)} but its canonical kind is ${JSON.stringify(derived)} — a re-labelled carrier is never accepted`,
      );
      continue;
    }
    if (seenPaths.has(carrier.path)) {
      push('STAGE_RETIREMENT.PRESERVATION_MISSING', `the carrier path ${JSON.stringify(carrier.path)} is submitted twice`);
      continue;
    }
    seenPaths.add(carrier.path);
    if (byKind.has(derived)) {
      push('STAGE_RETIREMENT.PRESERVATION_MISSING', `two carriers claim the canonical class ${JSON.stringify(derived)}`);
      continue;
    }
    byKind.set(derived, carrier);
  }
  const findingsCarrier = byKind.get('stage-findings');
  const stagedAuditRefs = p.batch_fact_ids.filter((id) => id.startsWith('mes:fact:finding:') || id.startsWith('mes:fact:finding_disposition:'));

  // (b) Git provenance: real commit, carriers in ITS tree at the original
  //     paths, ancestor of the archive commit, parent = pre_commit_head.
  if (!SHA1_RE.test(p.commit_sha)) {
    push('STAGE_RETIREMENT.PRESERVATION_MISSING', 'the preservation commit is not a canonical Git SHA');
    return;
  }
  try {
    gitText(root, ['rev-parse', '--verify', `${p.commit_sha}^{commit}`]);
  } catch (error) {
    push('STAGE_RETIREMENT.PRESERVATION_MISSING', `the preservation commit ${JSON.stringify(p.commit_sha)} is not a resolvable commit: ${errorText(error)}`);
    return;
  }
  let ancestors = false;
  try {
    gitText(root, ['merge-base', '--is-ancestor', p.commit_sha, request.archive_commit]);
    ancestors = true;
  } catch {
    ancestors = false;
  }
  if (!ancestors) {
    push('STAGE_RETIREMENT.PRESERVATION_MISSING', `the preservation commit ${JSON.stringify(p.commit_sha)} is not an ancestor of the archive commit — 归档 must follow 保全`);
  }
  let parentOfPreservation: string | undefined;
  try {
    parentOfPreservation = gitText(root, ['rev-parse', '--verify', `${p.commit_sha}^`]);
  } catch {
    parentOfPreservation = undefined; // root commit — no pre-image head
  }
  if (parentOfPreservation !== undefined && parentOfPreservation !== p.pre_commit_head) {
    push('STAGE_RETIREMENT.PRESERVATION_MISSING', `the preservation's pre-commit head ${JSON.stringify(p.pre_commit_head)} is not its own parent ${JSON.stringify(parentOfPreservation)}`);
  }
  for (const carrier of carriers) {
    if (derivedCarrierKind(carrier.path, request.stage) === undefined) continue;
    let treeBytes: Buffer | undefined;
    try {
      treeBytes = gitBytes(root, ['show', `${p.commit_sha}:${carrier.path}`]);
    } catch {
      treeBytes = undefined;
    }
    if (treeBytes === undefined) {
      push('STAGE_RETIREMENT.PRESERVATION_MISSING', `the preservation commit tree does not carry ${JSON.stringify(carrier.path)} — the carrier is not源自那份 preservation`);
      continue;
    }
    if (sha256Hex(treeBytes) !== carrier.sha256) {
      push('STAGE_RETIREMENT.AUDIT_UNRELIABLE', `the carrier ${JSON.stringify(carrier.path)} in the preservation commit does not match its declared digest (同身份异内容)`);
    }
  }

  // (a′) Bidirectional carrier-class coverage DERIVED from the preservation
  //      commit's own tree: a class the artifact really produced must be
  //      reported (CE-A), and a reported class the artifact does not carry is
  //      refused (a report cannot invent coverage).
  // The two unconditional classes can never be justified by any tree (a
  // preservation without them is not a preservation), so they are refused
  // directly — this also keeps the derivation from being skipped by omission.
  for (const baseKind of ['snapshot', 'stage-batch'] as const) {
    if (!byKind.has(baseKind)) {
      push('STAGE_RETIREMENT.PRESERVATION_MISSING', `the unconditional preservation carrier class ${JSON.stringify(baseKind)} was never preserved`);
    }
  }
  let coverageDerived = false;
  if (byKind.has('stage-batch')) {
    try {
      const coverage = readPreservationTreeCoverage(root, p.commit_sha, request.stage);
      const required = requiredCarrierKinds(coverage, root, p.commit_sha, request.stage, byKind.get('stage-batch')!.path);
      coverageDerived = true;
      for (const kind of required) {
        if (!byKind.has(kind)) {
          push(
            'STAGE_RETIREMENT.PRESERVATION_MISSING',
            `the preservation really produced the carrier class ${JSON.stringify(kind)} but it was not reported — the submitted preservation is incomplete`,
          );
        }
      }
      for (const kind of byKind.keys()) {
        if (!required.includes(kind)) {
          push(
            'STAGE_RETIREMENT.PRESERVATION_MISSING',
            `the reported carrier class ${JSON.stringify(kind)} is not carried by the preservation commit tree — the report cannot invent coverage`,
          );
        }
      }
      // The tree's auditable refs are the authority for the C gate.
    } catch (error) {
      push('STAGE_RETIREMENT.PRESERVATION_MISSING', `the preservation commit tree could not be enumerated for the carrier coverage: ${errorText(error)}`);
    }
  }
  void coverageDerived;

  // (c) The recorded batch must be a SUBSET of the durable set this retirement
  //     actually covers: facts legally added AFTER 保全 stay lawful (they are
  //     covered by the batch-carrier digest + the handover checks, never by a
  //     stale audit claim), while a recorded identity that the durable set
  //     never carried — or one that is out of this (stage, cycle) batch —
  //     proves the submitted preservation belongs to some other batch.
  const durableIds = new Set(current.map((fact) => fact.fact_id));
  const batchIds = new Set(batch.map((fact) => fact.fact_id));
  const alreadyRetired = batch.length === 0;
  for (const id of p.batch_fact_ids) {
    // A recorded identity that the durable set never carried, and that no
    // retirement of this batch could have removed, proves the submitted
    // preservation belongs to some other batch / some other Stage state.
    const removedByThisRetirement = alreadyRetired && (durableIds.has(id) === false);
    if (!durableIds.has(id) && !removedByThisRetirement) {
      push('STAGE_RETIREMENT.PRESERVATION_MISSING', `the preservation recorded the batch identity ${JSON.stringify(id)} which the durable set never carried — 保全的不是这一批`);
      continue;
    }
    if (!alreadyRetired && !batchIds.has(id)) {
      push('STAGE_RETIREMENT.PRESERVATION_MISSING', `the preservation recorded the identity ${JSON.stringify(id)} of ANOTHER batch — 保全的不是这一批`);
    }
  }
  if (findingsCarrier !== undefined) {
    const archived = archivedCarrierPath(findingsCarrier.path, request.delivery_cycle_id, request.stage);
    let carrierAuditRefs: string[] = [];
    try {
      const container = JSON.parse(readRootBoundFile(root, archived).content) as { facts?: Array<{ fact_id?: string; fact_kind?: string }> };
      carrierAuditRefs = (Array.isArray(container.facts) ? container.facts : [])
        .filter((fact) => typeof fact?.fact_id === 'string' && (fact.fact_kind === 'finding' || fact.fact_kind === 'finding_disposition'))
        .map((fact) => fact.fact_id as string)
        .sort();
    } catch (error) {
      push('STAGE_RETIREMENT.AUDIT_UNRELIABLE', `the stage-findings carrier is not readable at ${archived}: ${errorText(error)}`);
    }
    const expectedCarrierRefs = [...stagedAuditRefs].sort();
    if (JSON.stringify(carrierAuditRefs) !== JSON.stringify(expectedCarrierRefs)) {
      push(
        'STAGE_RETIREMENT.PRESERVATION_MISSING',
        `the stage-findings carrier carries ${JSON.stringify(carrierAuditRefs)} but the preservation recorded the auditable subset ${JSON.stringify(expectedCarrierRefs)} — the submitted preservation is not the genuine C-auditable output`,
      );
    }
    // CE-B: the ACTUAL durable batch's auditable identities must never escape.
    // The recorded subset is only an upper-bound witness; the actual batch is
    // the authority. A caller-narrowed recorded list can therefore never
    // disable the gate (post-preservation additions are still lawful: they are
    // simply not required to appear in the carrier).
    const actualAuditRefs = batch
      .filter((fact) => fact.fact_kind === 'finding' || fact.fact_kind === 'finding_disposition')
      .map((fact) => fact.fact_id)
      .sort();
    const recordedSet = new Set(stagedAuditRefs);
    const escaping = actualAuditRefs.filter((id) => !recordedSet.has(id));
    if (escaping.length > 0 && actualAuditRefs.length > 0) {
      // A post-preservation addition is lawful only when the preservation was
      // genuinely complete for the batch it recorded: the escape is refused
      // when the *carrier* itself drops auditable identities the preserved
      // batch already carried. Distinguish by the preserved batch carrier.
      const preservedBatchAuditRefs = readPreservedBatchAuditRefs(root, request, p, byKind, push);
      const preservedSet = new Set(preservedBatchAuditRefs);
      const droppedFromPreservedBatch = escaping.filter((id) => preservedSet.has(id));
      if (droppedFromPreservedBatch.length > 0) {
        push(
          'STAGE_RETIREMENT.PRESERVATION_MISSING',
          `the preserved batch carrier holds the auditable identities ${JSON.stringify(droppedFromPreservedBatch)} but the reported preservation omits them — the caller narrowed the auditable subset`,
        );
      }
      if (carrierAuditRefs.length === 0 && preservedBatchAuditRefs.length > 0) {
        push('STAGE_RETIREMENT.AUDIT_UNRELIABLE', 'the stage-findings carrier parses no finding/disposition ref while the preserved batch carries them — the C audit readback can never be skipped');
      }
    }
  }
}

/**
 * The auditable identities the PRESERVED `stage-batch.json` carrier itself
 * carries — read from the preservation commit tree, so it is an artifact fact
 * rather than a caller report. This is what distinguishes a lawful
 * post-preservation addition (absent from the preserved batch: lawful) from a
 * caller-narrowed recorded subset (present in the preserved batch: refused).
 */
function readPreservedBatchAuditRefs(
  root: string,
  request: StageRetirementRequest,
  preservation: StageRetirementPreservation,
  byKind: ReadonlyMap<StageRetirementCarrierKind, StageRetirementCarrierRef>,
  push: (code: StageRetirementErrorCode, reason: string) => void,
): readonly string[] {
  const batchCarrier = byKind.get('stage-batch');
  if (batchCarrier === undefined) return [];
  try {
    const bytes = gitBytes(root, ['show', `${preservation.commit_sha}:${batchCarrier.path}`]);
    const container = JSON.parse(bytes.toString('utf8')) as { facts?: Array<{ fact_id?: string; fact_kind?: string }> };
    return (Array.isArray(container.facts) ? container.facts : [])
      .filter(
        (fact) =>
          typeof fact?.fact_id === 'string' &&
          (fact.fact_kind === 'finding' || fact.fact_kind === 'finding_disposition') &&
          (fact.fact_id.startsWith('mes:fact:finding:') || fact.fact_id.startsWith('mes:fact:finding_disposition:')),
      )
      .map((fact) => fact.fact_id as string)
      .sort();
  } catch (error) {
    push(
      'STAGE_RETIREMENT.PRESERVATION_MISSING',
      `the preserved batch carrier ${JSON.stringify(batchCarrier.path)} is not readable in the preservation commit: ${errorText(error)}`,
    );
    return [];
  }
}

/**
 * The single batch resolution rule (one source, used by BOTH entries): a
 * durable fact belongs to the retired Stage batch iff
 *   - `fact.scope?.stage_id === stage`, AND
 *   - the fact carries no plan_binding, or its `plan_binding.delivery_cycle_id`
 *     equals the retired cycle.
 * Facts outside the rule (other Stages/cycles, scope-less facts, terminals)
 * are never part of a caller-visible batch — the caller cannot submit one.
 */
function resolveStageBatchFacts(facts: readonly MesFactEnvelope[], stage: string, cycle: string): readonly MesFactEnvelope[] {
  return facts.filter((fact) => {
    if (fact.scope?.stage_id !== stage) return false;
    const bindingCycle = fact.plan_binding?.delivery_cycle_id;
    return bindingCycle === undefined || bindingCycle === cycle;
  });
}

/** Actual durable persistence state, read from the REAL current/previous bytes. */
function readActualRetirementState(root: string, batchIds: ReadonlySet<string>): StageRetirementActualState {
  const readOne = (rel: string): { present: boolean; sha256?: string; count?: number; batchPresent?: string[] } => {
    try {
      const bytes = readRootBoundFile(root, rel).content;
      let count: number | undefined;
      let batchPresent: string[] | undefined;
      try {
        const parsed = JSON.parse(bytes) as { facts?: Array<{ fact_id?: string }> };
        if (Array.isArray(parsed.facts)) {
          count = parsed.facts.length;
          batchPresent = parsed.facts.map((fact) => fact.fact_id ?? '').filter((id) => batchIds.has(id)).sort();
        }
      } catch {
        // Corrupt bytes — presence + digest are still reported faithfully.
      }
      return { present: true, sha256: sha256Hex(bytes), count, batchPresent };
    } catch {
      return { present: false };
    }
  };
  const current = readOne(MES_SNAPSHOT_REL);
  const previous = readOne(MES_PREVIOUS_SNAPSHOT_REL);
  return {
    current_present: current.present,
    ...(current.sha256 !== undefined ? { current_sha256: current.sha256 } : {}),
    ...(current.count !== undefined ? { current_fact_count: current.count } : {}),
    current_batch_fact_ids_present: current.batchPresent ?? [],
    previous_present: previous.present,
    ...(previous.sha256 !== undefined ? { previous_sha256: previous.sha256 } : {}),
    ...(previous.count !== undefined ? { previous_fact_count: previous.count } : {}),
    ...(previous.batchPresent !== undefined ? { previous_batch_fact_ids_present: previous.batchPresent } : {}),
  };
}

// ---------------------------------------------------------------------------
// Entry 1 — preservation (保全准备; BEFORE the P5 archive)
// ---------------------------------------------------------------------------

/**
 * Preserve the retired Stage's audit carriers into its Stage directory and
 * commit them through the EXISTING controlled Git boundary (`stage-close`).
 * Zero MES writes: the durable snapshot is only ever read.
 */
export function preserveStageRetirementAudit(root: string, request: StageRetirementPreservationRequest): StageRetirementPreservation {
  if (typeof request !== 'object' || request === null) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'preservation request must be an object');
  }
  for (const key of Object.keys(request as unknown as Record<string, unknown>)) {
    if (
      ![
        'stage',
        'delivery_cycle_id',
        'accepted_review_refs',
        'trusted_source_refs',
        'execution_authorization',
        'forensic_refs',
        'canonical_root',
      ].includes(key)
    ) {
      retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `unknown preservation request field ${JSON.stringify(key)} (closed schema)`);
    }
  }
  validateStageAndCycle(request.stage, request.delivery_cycle_id);
  validateAuthorization(request.execution_authorization, 'execution_authorization');
  if (!Array.isArray(request.accepted_review_refs) || request.accepted_review_refs.length === 0) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'accepted_review_refs must be a non-empty array of exact Evidence refs');
  }
  for (const ref of request.accepted_review_refs) validateExactRef(ref, 'accepted_review_refs[]');
  if (!Array.isArray(request.trusted_source_refs) || request.trusted_source_refs.length === 0) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'trusted_source_refs must be a non-empty string array — the accepted Review source cannot be verified without it');
  }
  if (request.forensic_refs !== undefined) {
    if (!Array.isArray(request.forensic_refs)) {
      retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'forensic_refs must be an array of exact refs');
    }
    for (const ref of request.forensic_refs) validateExactRef(ref, 'forensic_refs[]');
  }
  if (canonicalPathWithinRoot(root, '.') === null) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'root is not a canonical project root');
  }
  if (typeof request.canonical_root !== 'string' || request.canonical_root.length === 0) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', "canonical_root must be the calling context's canonical project root identity");
  }
  // Early authorization tripwire (shared with P5/P6): the `preserve` exact-ref
  // artifact and the target-root isolation are verified BEFORE the accepted
  // Review, the MES bytes or any carrier is touched. A refusal here makes no
  // Git/MES change.
  assertStageOperationAuthorization(root, {
    stage: request.stage,
    delivery_cycle_id: request.delivery_cycle_id,
    operation: 'preserve',
    canonical_root: request.canonical_root,
    execution_authorization: request.execution_authorization,
  });

  const acceptedReviewRef = verifyAcceptedReviewPass(root, request);

  // ORIGINAL MES bytes: current (required) + previous (when rotated).
  let snapshotBytes: string;
  try {
    snapshotBytes = readRootBoundFile(root, MES_SNAPSHOT_REL).content;
  } catch (error) {
    if (error instanceof PathReadError && error.code === 'escape') {
      retireFail('STAGE_RETIREMENT.PRESERVATION_MISSING', 'the MES snapshot path escapes the trust root');
    }
    retireFail('STAGE_RETIREMENT.PRESERVATION_MISSING', `the durable MES snapshot is not readable — nothing to preserve: ${errorText(error)}`);
  }
  let previousBytes: string | undefined;
  try {
    previousBytes = readRootBoundFile(root, MES_PREVIOUS_SNAPSHOT_REL).content;
  } catch {
    previousBytes = undefined; // first-version store: no previous pre-image exists
  }

  // The Stage batch (envelopes validated; identity 原样).
  const store = new MesSnapshotStore(root);
  const current = store.read();
  const batch = resolveStageBatchFacts(current, request.stage, request.delivery_cycle_id);
  const batchFindings = batch.filter(
    (fact) => (fact.fact_kind === 'finding' || fact.fact_kind === 'finding_disposition') && fact.plan_binding?.delivery_cycle_id === request.delivery_cycle_id,
  );

  // Carrier bytes (exact; the batch container is the canonical envelope
  // serialization, the snapshot/previous carriers are the ORIGINAL bytes).
  const batchContainer = canonicalStringify({ schema_version: 2, facts: batch });
  const findingsContainer = canonicalStringify({ schema_version: 2, facts: batchFindings });
  const files = new Map<string, { bytes: string; kind: StageRetirementCarrierKind }>();
  files.set(`${auditRootOf(request.stage)}/snapshot.json`, { bytes: snapshotBytes, kind: 'snapshot' });
  if (previousBytes !== undefined) {
    files.set(`${auditRootOf(request.stage)}/snapshot.previous.json`, { bytes: previousBytes, kind: 'previous' });
  }
  files.set(`${auditRootOf(request.stage)}/stage-batch.json`, { bytes: batchContainer, kind: 'stage-batch' });
  if (batchFindings.length > 0) {
    files.set(`${auditRootOf(request.stage)}/stage-findings.json`, { bytes: findingsContainer, kind: 'stage-findings' });
  }
  // Applicable forensic originals — copied VERBATIM, digest-verified.
  const forensicBasenames = new Set<string>();
  for (const ref of request.forensic_refs ?? []) {
    let bytes: string;
    try {
      bytes = readRootBoundFile(root, ref.path).content;
    } catch (error) {
      if (error instanceof PathReadError && error.code === 'escape') {
        retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `forensic ref path escapes the project root: ${ref.path}`);
      }
      retireFail('STAGE_RETIREMENT.PRESERVATION_MISSING', `the applicable forensic original is not readable at ${JSON.stringify(ref.path)}`);
    }
    if (sha256Hex(bytes) !== ref.sha256) {
      retireFail('STAGE_RETIREMENT.PRESERVATION_MISSING', `the forensic original ${JSON.stringify(ref.path)} does not match its declared digest`);
    }
    const base = path.posix.basename(ref.path);
    if (forensicBasenames.has(base)) {
      retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `two forensic refs share the basename ${JSON.stringify(base)} — ambiguous carrier mapping`);
    }
    forensicBasenames.add(base);
    files.set(`${auditRootOf(request.stage)}/forensic/${base}`, { bytes, kind: 'forensic' });
  }

  // Write the carriers (worktree only — the durable MES bytes are untouched).
  for (const [rel, entry] of files) {
    const abs = path.join(root, rel);
    const canonical = canonicalPathWithinRoot(root, rel);
    if (canonical === null) {
      retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `the audit carrier path escapes the project root: ${rel}`);
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, entry.bytes, 'utf8');
  }

  // Form reliable refs through the EXISTING controlled Git boundary.
  const preCommitHead = gitText(root, ['rev-parse', 'HEAD']);
  let commitSha: string;
  try {
    commitSha = closeGitBoundary(root, {
      boundary_type: 'stage-close',
      stage: request.stage,
      expected_head: preCommitHead,
    }).commit_sha;
  } catch (error) {
    const detail = error instanceof GitBoundaryError ? `${error.code}: ${error.message}` : errorText(error);
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `the preservation commit through the controlled stage-close boundary failed: ${detail}`);
  }

  const carriers: StageRetirementCarrierRef[] = [...files.entries()]
    .map(([rel, entry]) => ({ path: rel, sha256: sha256Hex(entry.bytes), kind: entry.kind }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return {
    stage: request.stage,
    cycle_key: request.delivery_cycle_id,
    pre_commit_head: preCommitHead,
    commit_sha: commitSha,
    audit_root: auditRootOf(request.stage),
    carriers,
    authorization: {
      commit: request.execution_authorization.commit,
      path: request.execution_authorization.path,
      sha256: request.execution_authorization.sha256,
    },
    batch_fact_ids: batch.map((fact) => fact.fact_id).sort(),
    accepted_review_ref: acceptedReviewRef,
  };
}


// ---------------------------------------------------------------------------
// Entry 2 — plan (zero-write) + execute (bounded retirement transaction)
// ---------------------------------------------------------------------------

/**
 * Zero-write retirement plan: verify every input and resolve the batch from
 * the CURRENT durable relation. Refusals are REPORTED (typed codes), never
 * written; only a malformed request throws immediately.
 */
export function planStageRetirement(root: string, request: StageRetirementRequest): StageRetirementPlan {
  validateRetirementRequest(request);
  const refusals: StageRetirementRefusal[] = [];
  const push = (code: StageRetirementErrorCode, reason: string): void => {
    refusals.push({ code, reason });
  };

  // Early authorization tripwires (shared with P5/preserve): this entry's own
  // `p6-retire` exact ref, then the `preserve` source this retirement plan is
  // built from. Both are verified BEFORE the accepted Review, the MES snapshot
  // or any archive inventory is read, and before any Git/MES change. The two
  // operations are distinct: the retire ref is never forced to equal the
  // preservation's recorded preserve source.
  assertStageOperationAuthorization(root, {
    stage: request.stage,
    delivery_cycle_id: request.delivery_cycle_id,
    operation: 'p6-retire',
    canonical_root: request.canonical_root,
    execution_authorization: request.execution_authorization,
  });
  assertStageOperationAuthorization(root, {
    stage: request.stage,
    delivery_cycle_id: request.delivery_cycle_id,
    operation: 'preserve',
    canonical_root: request.canonical_root,
    execution_authorization: request.preservation.authorization,
  });

  // The preservation's recorded `preserve` source must be the one the
  // preservation commit itself carries: a later, substituted artifact with an
  // identical closed body would otherwise rewrite the producer → consumer
  // provenance undetected (PO-S38-A-05).
  assertAuthorizationBoundToPreservation(root, {
    preservation_commit: request.preservation.commit_sha,
    execution_authorization: request.preservation.authorization,
  });

  // The exact accepted three-axis PASS Review (P4 验收依据; Review 返工 refuses).
  try {
    verifyAcceptedReviewPass(root, request);
  } catch (error) {
    if (error instanceof StageRetirementError) push(error.code, error.message);
    else throw error;
  }

  // The D archive commit — re-read from the tree, never the caller's word.
  const carriers = request.preservation.carriers;
  let archiveVerified = true;
  try {
    gitText(root, ['rev-parse', '--verify', `${request.archive_commit}^{commit}`]);
  } catch (error) {
    archiveVerified = false;
    push('STAGE_RETIREMENT.ARCHIVE_NOT_VERIFIED', `the D archive commit ${JSON.stringify(request.archive_commit)} is not a resolvable commit: ${errorText(error)}`);
  }
  if (archiveVerified) {
    if (gitText(root, ['ls-tree', request.archive_commit, '--', stageDirOf(request.stage)]).length > 0) {
      archiveVerified = false;
      push('STAGE_RETIREMENT.ARCHIVE_NOT_VERIFIED', `the Stage directory ${stageDirOf(request.stage)} is still present at the archive commit — the Stage was never fully archived`);
    }
    if (gitText(root, ['ls-tree', request.archive_commit, '--', archiveRootOf(request.delivery_cycle_id, request.stage)]).length === 0) {
      archiveVerified = false;
      push('STAGE_RETIREMENT.ARCHIVE_NOT_VERIFIED', `the archive root ${archiveRootOf(request.delivery_cycle_id, request.stage)} is absent at the archive commit`);
    }
    for (const carrier of carriers) {
      const archived = archivedCarrierPath(carrier.path, request.delivery_cycle_id, request.stage);
      let treeBytes: Buffer | undefined;
      try {
        treeBytes = gitBytes(root, ['show', `${request.archive_commit}:${archived}`]);
      } catch {
        treeBytes = undefined;
      }
      if (treeBytes === undefined) {
        push('STAGE_RETIREMENT.PRESERVATION_MISSING', `the preserved audit carrier is absent from the archive commit tree: ${archived}`);
        continue;
      }
      if (sha256Hex(treeBytes) !== carrier.sha256) {
        push('STAGE_RETIREMENT.AUDIT_UNRELIABLE', `the audit carrier at ${archived} does not match its preserved digest (同身份异内容)`);
      }
    }
  }

  // Current durable facts + the internally resolved batch. The preservation
  // SOURCE is then PROVEN (not reported): kind↔path binding, mandatory
  // classes, Git provenance of the preservation commit, and the recorded
  // batch ↔ actual batch relation.
  const store = new MesSnapshotStore(root);
  const current = store.read();
  const batch = resolveStageBatchFacts(current, request.stage, request.delivery_cycle_id);
  const batchIds = new Set(batch.map((fact) => fact.fact_id));
  const resulting = current.filter((fact) => !batchIds.has(fact.fact_id));

  if (carriers.length === 0) {
    push('STAGE_RETIREMENT.PRESERVATION_MISSING', 'no preservation audit carriers were supplied — the batch was never 保全');
  } else {
    verifyPreservationProvenance(root, request, batch, current, push);
  }

  // Consume A's frozen closed set (never a second list): the frozen-gap
  // members inside this batch, per the SAME classification A uses.
  const frozenGaps = [...classifyFrozenHistoryGapIds(current)].filter((id) => batchIds.has(id)).sort();

  // The C seam readback of the finding/disposition carrier (可靠引用确认):
  // the audited refs are EXACTLY the finding/disposition identities the
  // preservation carrier itself carries — the carrier is audited as preserved,
  // and durable facts added to the batch AFTER the preservation are covered by
  // the batch-carrier digest plus the handover checks below, never by a stale
  // audit claim.
  // The C seam readback runs whenever the PRESERVED auditable subset is
  // non-empty — it is never conditional on what the carrier happens to parse.
  const findingsCarrier = carriers.find((carrier) => carrier.kind === 'stage-findings');
  const preservedAuditRefs = request.preservation.batch_fact_ids.filter(
    (id) => id.startsWith('mes:fact:finding:') || id.startsWith('mes:fact:finding_disposition:'),
  );
  const preservedFindingRefs = preservedAuditRefs.filter((id) => !id.startsWith('mes:fact:finding_disposition:')).sort();
  const preservedDispositionRefs = preservedAuditRefs.filter((id) => id.startsWith('mes:fact:finding_disposition:')).sort();
  if (preservedAuditRefs.length > 0) {
    if (findingsCarrier === undefined) {
      push('STAGE_RETIREMENT.PRESERVATION_MISSING', 'the Stage batch carries findings/dispositions but no stage-findings audit carrier was preserved');
    } else {
      const archived = archivedCarrierPath(findingsCarrier.path, request.delivery_cycle_id, request.stage);
      try {
        readHistoryAuditFacts({
          root,
          carrier_path: archived,
          expected_sha256: findingsCarrier.sha256,
          scope: { stage_id: request.stage, delivery_cycle_id: request.delivery_cycle_id },
          finding_refs: preservedFindingRefs,
          disposition_refs: preservedDispositionRefs,
        });
      } catch (error) {
        push('STAGE_RETIREMENT.AUDIT_UNRELIABLE', `the C history-audit readback of ${archived} failed: ${errorText(error)}`);
      }
    }
  }

  // Open HUMAN_REQUIRED / necessary-dependency handover.
  const openHumanRequired: StageRetirementOpenHumanRequired[] = [];
  try {
    const views = collectPublishedEvidenceViews(root, { cycle: request.delivery_cycle_id, stage: request.stage });
    const merged = mergeEvidenceViews(current, views);
    for (const condition of resolveHumanRequiredConditions(merged)) {
      const stageId = condition.finding.scope?.stage_id;
      const blocks = stageId === request.stage || batchIds.has(condition.finding.fact_id);
      openHumanRequired.push({
        finding_ref: condition.finding.fact_id,
        ...(stageId !== undefined ? { stage_id: stageId } : {}),
        blocks_retirement: blocks,
      });
      if (blocks) {
        push('STAGE_RETIREMENT.OWNER_NOT_HANDED_OVER', `the retired Stage carries an OPEN HUMAN_REQUIRED condition (${condition.finding.fact_id}) — its owner was never handed over`);
      }
    }
  } catch (error) {
    if (error instanceof StageRetirementError) push(error.code, error.message);
    else push('STAGE_RETIREMENT.ARCHIVE_NOT_VERIFIED', `the published Evidence views could not be read for the handover check: ${errorText(error)}`);
  }
  const closureError = completeResultingSetClosure(resulting);
  if (closureError !== undefined) {
    push(
      'STAGE_RETIREMENT.OWNER_NOT_HANDED_OVER',
      `retiring the batch would break a binding-critical relation of the retained set — a cross-Stage necessary producer / terminal predecessor / accepted support was never handed over: ${closureError}`,
    );
  }

  return {
    stage: request.stage,
    cycle_key: request.delivery_cycle_id,
    retirable: refusals.length === 0,
    batch_fact_ids: batch.map((fact) => fact.fact_id).sort(),
    current_fact_count: current.length,
    resulting_fact_count: resulting.length,
    frozen_gap_fact_ids_in_batch: frozenGaps,
    open_human_required: openHumanRequired,
    refusals,
  };
}

/** The complete resulting-set closure (composed ONCE from the transaction layer's own validators). */
function completeResultingSetClosure(resulting: readonly MesFactEnvelope[]): string | undefined {
  const relationError = resolveTransactionBindingError(resulting);
  if (relationError !== undefined) return relationError;
  const cohortError = unambiguousStageSupportCohortsError(resulting);
  if (cohortError !== undefined) return cohortError;
  const lineageError = verifyWorkLineageGraphError(resulting);
  if (lineageError !== undefined) return lineageError;
  return undefined;
}

function validateRetirementRequest(request: StageRetirementRequest): void {
  if (typeof request !== 'object' || request === null) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'retirement request must be an object');
  }
  const allowed = new Set([
    'stage',
    'delivery_cycle_id',
    'accepted_review_refs',
    'trusted_source_refs',
    'execution_authorization',
    'archive_commit',
    'preservation',
    'canonical_root',
  ]);
  for (const key of Object.keys(request as unknown as Record<string, unknown>)) {
    if (!allowed.has(key)) {
      retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `unknown field ${JSON.stringify(key)} in the retirement request (closed schema — the caller must never submit a batch / deletion list)`);
    }
  }
  validateStageAndCycle(request.stage, request.delivery_cycle_id);
  if (typeof request.canonical_root !== 'string' || request.canonical_root.length === 0) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', "canonical_root must be the calling context's canonical project root identity");
  }
  validateAuthorization(request.execution_authorization, 'execution_authorization');
  if (!Array.isArray(request.accepted_review_refs) || request.accepted_review_refs.length === 0) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'accepted_review_refs must be a non-empty array of exact Evidence refs');
  }
  for (const ref of request.accepted_review_refs) validateExactRef(ref, 'accepted_review_refs[]');
  if (!Array.isArray(request.trusted_source_refs) || request.trusted_source_refs.length === 0) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'trusted_source_refs must be a non-empty string array — the accepted Review source cannot be verified without it');
  }
  if (typeof request.archive_commit !== 'string' || !SHA1_RE.test(request.archive_commit)) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'archive_commit must be a 40-char lowercase Git SHA');
  }
  if (typeof request.preservation !== 'object' || request.preservation === null) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'preservation must be an object');
  }
  // The preservation output is a CLOSED shape (same discipline as the request,
  // each carrier and the authorization): its provenance fields cannot be
  // smuggled away or extended.
  const preservationFields = new Set([
    'stage',
    'cycle_key',
    'pre_commit_head',
    'commit_sha',
    'audit_root',
    'carriers',
    'authorization',
    'batch_fact_ids',
    'accepted_review_ref',
  ]);
  for (const key of Object.keys(request.preservation as unknown as Record<string, unknown>)) {
    if (!preservationFields.has(key)) {
      retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `unknown field ${JSON.stringify(key)} in preservation (closed shape)`);
    }
  }
  for (const field of preservationFields) {
    if (!Object.prototype.hasOwnProperty.call(request.preservation, field)) {
      retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `preservation is missing the provenance field ${JSON.stringify(field)} (closed shape) — the retirement cannot prove this preservation is the real, complete output`);
    }
  }
  if (typeof request.preservation.stage !== 'string' || !STAGE_RE.test(request.preservation.stage)) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'preservation.stage must match /^S\d+$/');
  }
  if (typeof request.preservation.cycle_key !== 'string' || request.preservation.cycle_key.length === 0 || CONTROL_CHARS_RE.test(request.preservation.cycle_key)) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'preservation.cycle_key must be a non-empty trusted cycle key');
  }
  if (typeof request.preservation.commit_sha !== 'string' || !SHA1_RE.test(request.preservation.commit_sha)) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'preservation.commit_sha must be a 40-char lowercase Git SHA');
  }
  if (typeof request.preservation.pre_commit_head !== 'string' || !SHA1_RE.test(request.preservation.pre_commit_head)) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'preservation.pre_commit_head must be a 40-char lowercase Git SHA');
  }
  if (typeof request.preservation.audit_root !== 'string' || request.preservation.audit_root.length === 0 || CONTROL_CHARS_RE.test(request.preservation.audit_root)) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'preservation.audit_root must be a non-empty root-relative path');
  }
  validateExactRef(request.preservation.accepted_review_ref, 'preservation.accepted_review_ref');
  if (!Array.isArray(request.preservation.batch_fact_ids) || request.preservation.batch_fact_ids.length === 0) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'preservation.batch_fact_ids must be a non-empty array of durable fact ids');
  }
  for (const id of request.preservation.batch_fact_ids) {
    if (typeof id !== 'string' || id.length === 0 || CONTROL_CHARS_RE.test(id)) {
      retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'preservation.batch_fact_ids entries must be non-empty fact ids');
    }
  }
  validateAuthorization(request.preservation.authorization, 'preservation.authorization');
  if (!Array.isArray(request.preservation.carriers)) {
    retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'preservation.carriers must be an array of carrier refs');
  }
  for (const carrier of request.preservation.carriers) {
    if (typeof carrier !== 'object' || carrier === null) {
      retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'preservation.carriers entries must be objects');
    }
    for (const key of Object.keys(carrier as Record<string, unknown>)) {
      if (key !== 'path' && key !== 'sha256' && key !== 'kind') {
        retireFail('STAGE_RETIREMENT.REQUEST_INVALID', `unknown field ${JSON.stringify(key)} in preservation.carriers[] (closed shape)`);
      }
    }
    const value = carrier as StageRetirementCarrierRef;
    if (typeof value.path !== 'string' || value.path.length === 0 || CONTROL_CHARS_RE.test(value.path)) {
      retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'preservation.carriers[].path must be a non-empty root-relative path');
    }
    if (typeof value.sha256 !== 'string' || !SHA256_RE.test(value.sha256)) {
      retireFail('STAGE_RETIREMENT.REQUEST_INVALID', 'preservation.carriers[].sha256 must be a 64-char lowercase hex SHA-256');
    }
  }
}
/**
 * The final bounded retirement: plan fresh (all Git / audit checks pass
 * BEFORE any MES write), then — under the ORIGINAL MES transaction lock —
 * re-resolve the batch from the actual current relation, re-check the
 * handover closure, and persist the reduced set ONCE with the store's
 * previous-rotation discipline. Any persist-window failure reports TYPED
 * partial-success with the ACTUAL current/previous state and never retries,
 * rolls back, resets or seizes another writer's lock.
 */
export function executeStageRetirement(root: string, request: StageRetirementRequest): StageRetirementResult {
  const plan = planStageRetirement(root, request);
  if (!plan.retirable) {
    const first = plan.refusals[0];
    retireFail(first.code, `the Stage is not retirable: ${plan.refusals.map((refusal) => `${refusal.code} (${refusal.reason})`).join('; ')}`, {
      refusals: plan.refusals,
    });
  }

  const store = new MesSnapshotStore(root);
  let release: () => void;
  try {
    release = acquireTransactionLock(store.root);
  } catch (error) {
    if (error instanceof MesTransactionError && error.code === 'conflict') {
      retireFail('STAGE_RETIREMENT.LOCK_BUSY', `the MES transaction lock is held by a live writer — retirement never seizes it: ${error.message}`);
    }
    throw error;
  }
  try {
    // Re-resolve everything batch-dependent from the ACTUAL current relation
    // under the lock (TOCTOU re-check; a concurrent writer's delta is honored).
    const current = store.read();
    const batch = resolveStageBatchFacts(current, request.stage, request.delivery_cycle_id);
    const batchIds = new Set(batch.map((fact) => fact.fact_id));
    const resulting = current.filter((fact) => !batchIds.has(fact.fact_id));

    const views = collectPublishedEvidenceViews(root, { cycle: request.delivery_cycle_id, stage: request.stage });
    const merged = mergeEvidenceViews(current, views);
    for (const condition of resolveHumanRequiredConditions(merged)) {
      const blocks = condition.finding.scope?.stage_id === request.stage || batchIds.has(condition.finding.fact_id);
      if (blocks) {
        retireFail('STAGE_RETIREMENT.OWNER_NOT_HANDED_OVER', `the actual current relation carries an OPEN HUMAN_REQUIRED owner inside the batch (${condition.finding.fact_id}) — no-write`);
      }
    }
    const closureError = completeResultingSetClosure(resulting);
    if (closureError !== undefined) {
      retireFail('STAGE_RETIREMENT.OWNER_NOT_HANDED_OVER', `the actual resulting set fails its binding-critical closure — a necessary producer was never handed over: ${closureError}`);
    }

    const archivedCarriers = request.preservation.carriers.map((carrier) => ({
      path: archivedCarrierPath(carrier.path, request.delivery_cycle_id, request.stage),
      sha256: carrier.sha256,
      kind: carrier.kind,
    }));

    // Idempotent replay: the batch is already gone from the hot set.
    if (batch.length === 0) {
      return {
        outcome: 'already-retired',
        stage: request.stage,
        cycle_key: request.delivery_cycle_id,
        removed_fact_ids: [],
        preserved_fact_count: current.length,
        resulting_fact_count: current.length,
        snapshot_sha256: sha256Hex(canonicalStringify({ schema_version: 2, facts: current })),
        previous_rotated: false,
        archive_commit: request.archive_commit,
        audit_carriers: archivedCarriers,
      };
    }

    try {
      const persist = store.persistRetirementSnapshot(resulting);
      return {
        outcome: 'retired',
        stage: request.stage,
        cycle_key: request.delivery_cycle_id,
        removed_fact_ids: batch.map((fact) => fact.fact_id).sort(),
        preserved_fact_count: current.length,
        resulting_fact_count: persist.resulting_fact_count,
        snapshot_sha256: persist.snapshot_sha256,
        previous_rotated: persist.previous_rotated,
        archive_commit: request.archive_commit,
        audit_carriers: archivedCarriers,
      };
    } catch (error) {
      if (error instanceof MesSnapshotStoreError) {
        // Git + audit facts are durable; the MES persist hit its crash/sync
        // window. Report the ACTUAL window typed — never auto-retry, never
        // roll back, never reset, never pretend the write did not happen.
        retireFail(
          'STAGE_RETIREMENT.PARTIAL_SUCCESS',
          `the MES retirement persist failed after the Git/audit facts were durable — actual persistence window reported, no automatic retry/rollback/reset: ${error.message}`,
          { actual: readActualRetirementState(root, batchIds) },
        );
      }
      throw error;
    }
  } finally {
    release();
  }
}
