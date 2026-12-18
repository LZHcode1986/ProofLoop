/**
 * S38-A-T01 — P5/P6 shared early authorization tripwire (execution
 * authorization artifact + target-root isolation).
 *
 * Ownership split (tech-spec/contracts.md#/entities/execution-authorization-artifact,
 * .agents/contracts/brain/automation/rotation.md#/entities/mes-working-set-rotation):
 *
 *  - The FIVE lower-level entries (`stage-archive.ts` plan/execute and
 *    `stage-retirement.ts` preserve/plan/execute) must run ONE mechanical
 *    check at the top of their request validation, BEFORE reading any target
 *    Stage batch, Review Evidence, MES snapshot or archive inventory, and
 *    before any Git/MES mutation. This module is that single check; it is an
 *    internal shared implementation position, not a new Authority and not a
 *    public entry.
 *  - The artifact BODY is closed ({stage, delivery_cycle_id, operation,
 *    root_class}); the CALLER carries a separate EXTERNAL exact ref
 *    ({commit, path, sha256}, `commit` mandatory). The body bytes are read
 *    from `commit:path` through Git — NEVER from the worktree — so a modified
 *    or deleted worktree copy cannot change the verified result.
 *  - Only three reads are allowed to happen earlier than the entry's own
 *    business state: canonical/target root identity metadata, the exact-ref
 *    artifact bytes, and the `commit` reachability / blob content. Everything
 *    else is refused typed with zero Git/MES change.
 *  - Root class is derived INDEPENDENTLY from the caller's declaration:
 *    canonical realpath, target realpath and the Git common repository. A
 *    target equal to the canonical root, or sharing its common repository, is
 *    a real root, and every artifact's declared `root_class` — execution
 *    authorization, opening AND the consumed preservation source — must equal
 *    that derived class. The DEFAULT stays closed at every entry; the only
 *    opening is the Authority-closed S46 restricted branch (a `p5-archive` /
 *    `p6-retire` opening, or the P6 mandatory-preservation step running under
 *    the SAME retirement opening), and no caller-declared `root_class` can
 *    widen it.
 *  - Truthfulness ceiling: the exact ref + digest prove source location and
 *    byte integrity ONLY. They never prove the issuer's authority and are not
 *    equal to "the user authorized it". Semantic keys (issuer, approval,
 *    route / next action) are therefore FORBIDDEN in the body — carrying one
 *    is a typed refusal, never a second semantic authority.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { mapArchivedStagePath } from './evidence/evidence-binding';
import { readEvidenceUnit } from './evidence/flow-evidence-read';
import { parseEvidenceUnitPath, type EvidenceUnit } from './evidence/flow-evidence';
import { rebuild as rebuildReviewFamily, validate as validateReviewFamilyUnit } from './evidence/family-review';
import { readAcceptedPlanExecutionGraph } from './mes/accepted-plan-reader';
import { resolveExactGitToplevel, sameGitCommonRepository } from './git-source';
import { isDurableAcceptedStageSupport } from './mes/cycle';
import { classifyInvalidHistory } from './mes/history-oracle';
import { MesSnapshotStore } from './mes/store';
import type { MesFactEnvelope } from './mes/types';

// ---------------------------------------------------------------------------
// Closed vocabulary (owner: rotation.md#/entities/mes-working-set-exit)
// ---------------------------------------------------------------------------

/** The three stage operations a preservation/archive/retirement artifact covers. */
export type StageOperationKind = 'p5-archive';

/** The caller's authorization-scope declaration (cross-checked against reality). */
export type StageOperationRootClass = 'fixture' | 'real-root';

/** External exact ref carried by the call itself (separate from the body). */
export interface StageOperationAuthorizationRef {
  readonly commit: string;
  readonly path: string;
  readonly sha256: string;
}

/** The closed artifact body read from `commit:path`. */
export interface StageOperationArtifact {
  readonly stage: string;
  readonly delivery_cycle_id: string;
  readonly operation: StageOperationKind;
  readonly root_class: StageOperationRootClass;
}


/** One exact `(stage, delivery_cycle_id)` row of the opening's batch scope. */
export interface StageOperationOpeningScopeRow {
  readonly stage: string;
  readonly delivery_cycle_id: string;
}

/**
 * The closed OPENING artifact body (S46). It carries the exact batch scope,
 * the user authorization record ref and the mechanism acceptance Review ref;
 * like the execution authorization it carries NO issuer / approval / route
 * semantics — the refs prove source + byte integrity only.
 */
export interface StageOperationOpeningArtifact {
  readonly stage: string;
  readonly delivery_cycle_id: string;
  readonly operation: StageOperationKind;
  readonly root_class: StageOperationRootClass;
  readonly opening_scope: readonly StageOperationOpeningScopeRow[];
  readonly user_authorization_ref: StageOperationAuthorizationRef;
  readonly acceptance_ref: StageOperationAuthorizationRef;
}
/** One mechanical check request (the entry's own operation + exact ref). */
export interface StageOperationAuthorizationInput {
  readonly stage: string;
  readonly delivery_cycle_id: string;
  readonly operation: StageOperationKind;
  /** The canonical project root identity supplied by the calling context. */
  readonly canonical_root: string;
  readonly execution_authorization: StageOperationAuthorizationRef;
  /**
   * Optional OPENING artifact exact ref (S46). Required for a real root: the
   * opening binds the exact batch scope, the user authorization record and the
   * mechanism acceptance Review. Absent → the Stage's original behavior
   * (fixture path unchanged, real root still refused).
   */
  readonly opening?: StageOperationAuthorizationRef;
}

export type StageOperationAuthorizationCode =
  | 'STAGE_OPERATION_AUTHORIZATION.REF_SHAPE'
  | 'STAGE_OPERATION_AUTHORIZATION.ROOT_UNRESOLVED'
  | 'STAGE_OPERATION_AUTHORIZATION.REAL_ROOT'
  | 'STAGE_OPERATION_AUTHORIZATION.ROOT_CLASS_MISMATCH'
  | 'STAGE_OPERATION_AUTHORIZATION.PATH_OUTSIDE_ROOT'
  | 'STAGE_OPERATION_AUTHORIZATION.COMMIT_INVALID'
  | 'STAGE_OPERATION_AUTHORIZATION.COMMIT_UNREACHABLE'
  | 'STAGE_OPERATION_AUTHORIZATION.BLOB_MISSING'
  | 'STAGE_OPERATION_AUTHORIZATION.DIGEST_MISMATCH'
  | 'STAGE_OPERATION_AUTHORIZATION.BODY_INVALID'
  | 'STAGE_OPERATION_AUTHORIZATION.BODY_ENUM'
  | 'STAGE_OPERATION_AUTHORIZATION.SCOPE_MISMATCH'
  | 'STAGE_OPERATION_AUTHORIZATION.OPENING_SCOPE'
  | 'STAGE_OPERATION_AUTHORIZATION.USER_AUTHORIZATION_MISMATCH'
  | 'STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_INVALID'
  | 'STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_BASIS'
  | 'STAGE_OPERATION_AUTHORIZATION.LEGACY_SUPPORT_INVALID'
  | 'STAGE_OPERATION_AUTHORIZATION.LEGACY_REVIEW_PRESENT'
  | 'STAGE_OPERATION_AUTHORIZATION.LEGACY_EVIDENCE_UNREADABLE';

export class StageOperationAuthorizationError extends Error {
  public readonly code: StageOperationAuthorizationCode;

  constructor(code: StageOperationAuthorizationCode, message: string) {
    super(message);
    this.name = 'StageOperationAuthorizationError';
    this.code = code;
  }
}

function fail(code: StageOperationAuthorizationCode, message: string): never {
  throw new StageOperationAuthorizationError(code, message);
}

// ---------------------------------------------------------------------------
// Closed shapes
// ---------------------------------------------------------------------------

const OPERATION_KINDS: readonly StageOperationKind[] = ['p5-archive'];
const ROOT_CLASSES: readonly StageOperationRootClass[] = ['fixture', 'real-root'];
const ARTIFACT_FIELDS = ['stage', 'delivery_cycle_id', 'operation', 'root_class'] as const;
const OPENING_FIELDS = [
  'stage',
  'delivery_cycle_id',
  'operation',
  'root_class',
  'opening_scope',
  'user_authorization_ref',
  'acceptance_ref',
] as const;
const OPENING_SCOPE_FIELDS = ['stage', 'delivery_cycle_id'] as const;
const USER_AUTHORIZATION_FIELDS = ['authorized_batches'] as const;
const AUTHORIZED_BATCH_FIELDS = ['stage', 'delivery_cycle_id', 'operation'] as const;
/**
 * The MECHANISM identity this Stage's opening acceptance must name: the S46
 * Stage Review of the accepted `delivery/stages/S46/plan.md` blob (accepted
 * Plan + Authority binding, `tech-spec/acceptance.md#/entities/STATIC-30`).
 * It is deliberately NOT the target batch's identity: the mechanism cycle is
 * the Review's own cycle and must never be forced equal to the retired batch's.
 */
const MECHANISM_STAGE_ID = 'S46';
const MECHANISM_PLAN_REF = 'delivery/stages/S46/plan.md';
const EXACT_REF_FIELDS = new Set(['commit', 'path', 'sha256']);
const STAGE_RE = /^S\d+$/;
const SHA1_RE = /^[a-f0-9]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

/** Closed external-ref shape: an arbitrary `{path, sha256}` pair is NOT an authorization. */
function validateExactRef(ref: unknown, label: string): StageOperationAuthorizationRef {
  if (typeof ref !== 'object' || ref === null) {
    fail('STAGE_OPERATION_AUTHORIZATION.REF_SHAPE', `${label} must be a closed {commit, path, sha256} exact ref`);
  }
  for (const key of Object.keys(ref as Record<string, unknown>)) {
    if (!EXACT_REF_FIELDS.has(key)) {
      fail(
        'STAGE_OPERATION_AUTHORIZATION.REF_SHAPE',
        `unknown field ${JSON.stringify(key)} in ${label} (closed exact-ref shape)`,
      );
    }
  }
  const value = ref as StageOperationAuthorizationRef;
  if (typeof value.commit !== 'string' || value.commit.length === 0) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.REF_SHAPE',
      `${label}.commit is required — a {path, sha256} pair is an arbitrary anchor, not an execution authorization`,
    );
  }
  if (!SHA1_RE.test(value.commit)) {
    fail('STAGE_OPERATION_AUTHORIZATION.REF_SHAPE', `${label}.commit must be a 40-char lowercase Git SHA`);
  }
  if (typeof value.path !== 'string' || value.path.length === 0 || CONTROL_CHARS_RE.test(value.path)) {
    fail('STAGE_OPERATION_AUTHORIZATION.REF_SHAPE', `${label}.path must be a non-empty root-relative path`);
  }
  if (typeof value.sha256 !== 'string' || !SHA256_RE.test(value.sha256)) {
    fail('STAGE_OPERATION_AUTHORIZATION.REF_SHAPE', `${label}.sha256 must be a 64-char lowercase hex SHA-256`);
  }
  return { commit: value.commit, path: value.path, sha256: value.sha256 };
}

/**
 * The artifact path must stay inside the target root: no absolute path, no
 * `..` / empty segment, no control character. The blob is read by Git, so this
 * is a locator check — an escaping locator is refused before Git is asked.
 */
function validateArtifactPath(relative: string): void {
  if (path.isAbsolute(relative) || /^[A-Za-z]:[\\/]/.test(relative)) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.PATH_OUTSIDE_ROOT',
      `the authorization artifact path ${JSON.stringify(relative)} is absolute — it must stay inside the target root`,
    );
  }
  const segments = relative.split('/');
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.PATH_OUTSIDE_ROOT',
      `the authorization artifact path ${JSON.stringify(relative)} is not a normalized in-root path`,
    );
  }
}

// ---------------------------------------------------------------------------
// Read-only Git helpers (the exact-ref surface only)
// ---------------------------------------------------------------------------

function gitText(root: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function gitBytes(root: string, args: readonly string[]): Buffer {
  return execFileSync('git', [...args], {
    cwd: root,
    encoding: 'buffer',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 1024 * 1024 * 16,
  }) as Buffer;
}

function sha256Hex(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

/**
 * Read ONE declared exact ref's committed blob: full commit resolution,
 * ancestor-or-HEAD reachability, in-tree blob presence and the declared
 * SHA-256. The worktree copy is never consulted. `label` only names the ref in
 * the refusal message — every exact ref (execution authorization, opening,
 * user authorization record, preservation source) goes through THIS one
 * implementation, never a second parser.
 */
function readExactRefBytes(
  root: string,
  ref: StageOperationAuthorizationRef,
  label: string,
): Buffer {
  let resolvedCommit: string;
  try {
    resolvedCommit = gitText(root, ['rev-parse', '--verify', `${ref.commit}^{commit}`]);
  } catch (error) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.COMMIT_INVALID',
      `the ${label} commit ${JSON.stringify(ref.commit)} is not a resolvable commit: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (resolvedCommit !== ref.commit) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.COMMIT_INVALID',
      `the ${label} commit ${JSON.stringify(ref.commit)} resolved to ${JSON.stringify(resolvedCommit)}`,
    );
  }
  let reachable: boolean;
  try {
    gitText(root, ['merge-base', '--is-ancestor', ref.commit, 'HEAD']);
    reachable = true;
  } catch {
    reachable = false;
  }
  if (!reachable) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.COMMIT_UNREACHABLE',
      `the ${label} commit ${JSON.stringify(ref.commit)} is neither the target root's HEAD nor an ancestor of it`,
    );
  }
  let bytes: Buffer;
  try {
    bytes = gitBytes(root, ['cat-file', 'blob', `${ref.commit}:${ref.path}`]);
  } catch (error) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.BLOB_MISSING',
      `no committed blob at ${JSON.stringify(`${ref.commit}:${ref.path}`)} — the artifact is never read from the worktree: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const digest = sha256Hex(bytes);
  if (digest !== ref.sha256) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.DIGEST_MISMATCH',
      `the committed artifact blob ${JSON.stringify(`${ref.commit}:${ref.path}`)} digests to ${digest}, not the declared ${ref.sha256}`,
    );
  }
  return bytes;
}

/**
 * Resolve one path's real presentation (each caller documents WHY it needs it).
 * Exported so the archive/retirement business entries can hand the ORIGINAL
 * exact-Evidence readers a canonical root — a path-presentation normalization,
 * never a second ref resolver.
 */
export function realpathOrUndefined(candidate: string): string | undefined {
  try {
    return fs.realpathSync(path.resolve(candidate));
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Target-root classification (constructive boundary)
// ---------------------------------------------------------------------------

interface RootIdentity {
  readonly targetRealpath: string;
  readonly canonicalRealpath: string;
  /** Derived independently from the declaration, never from `root_class`. */
  readonly actual: StageOperationRootClass;
  /** Human-readable evidence for the refusal message / trace. */
  readonly evidence: string;
}

function classifyTargetRoot(root: string, canonicalRoot: string): RootIdentity {
  let targetToplevel: string;
  try {
    targetToplevel = resolveExactGitToplevel(root);
  } catch (error) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.ROOT_UNRESOLVED',
      `the target root ${JSON.stringify(root)} is not an exact Git toplevel — its identity cannot be proven: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const targetRealpath = realpathOrUndefined(root);
  if (targetRealpath === undefined || realpathOrUndefined(targetToplevel) !== targetRealpath) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.ROOT_UNRESOLVED',
      `the target root realpath ${JSON.stringify(root)} cannot be resolved to its own Git toplevel`,
    );
  }
  let canonicalToplevel: string;
  try {
    canonicalToplevel = resolveExactGitToplevel(canonicalRoot);
  } catch (error) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.ROOT_UNRESOLVED',
      `the canonical root ${JSON.stringify(canonicalRoot)} cannot be resolved as an exact Git toplevel — the target root cannot be classified: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const canonicalRealpath = realpathOrUndefined(canonicalRoot);
  if (canonicalRealpath === undefined || realpathOrUndefined(canonicalToplevel) !== canonicalRealpath) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.ROOT_UNRESOLVED',
      `the canonical root realpath ${JSON.stringify(canonicalRoot)} cannot be resolved`,
    );
  }
  if (targetRealpath === canonicalRealpath) {
    return {
      targetRealpath,
      canonicalRealpath,
      actual: 'real-root',
      evidence: `the target root realpath equals the canonical root realpath (${canonicalRealpath})`,
    };
  }
  if (sameGitCommonRepository(canonicalRoot, root)) {
    return {
      targetRealpath,
      canonicalRealpath,
      actual: 'real-root',
      evidence: `the target root shares the canonical root's Git common repository (${canonicalRealpath})`,
    };
  }
  return {
    targetRealpath,
    canonicalRealpath,
    actual: 'fixture',
    evidence: `the target root is an independent Git common repository from the canonical root (${canonicalRealpath})`,
  };
}

// ---------------------------------------------------------------------------
// Body verification
// ---------------------------------------------------------------------------

function parseClosedArtifactBody(bytes: Buffer, label: string): StageOperationArtifact {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8')) as unknown;
  } catch (error) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.BODY_INVALID',
      `the ${label} artifact is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', `the ${label} artifact must be a JSON object`);
  }
  const body = parsed as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!(ARTIFACT_FIELDS as readonly string[]).includes(key)) {
      fail(
        'STAGE_OPERATION_AUTHORIZATION.BODY_INVALID',
        `unknown field ${JSON.stringify(key)} in the ${label} artifact (closed body — issuer / approval / route / next-action semantics are forbidden)`,
      );
    }
  }
  for (const key of ARTIFACT_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(body, key)) {
      fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', `the ${label} artifact is missing the field ${JSON.stringify(key)}`);
    }
    if (typeof body[key] !== 'string') {
      fail('STAGE_OPERATION_AUTHORIZATION.BODY_ENUM', `the ${label} artifact field ${JSON.stringify(key)} must be a string`);
    }
  }
  const artifact = body as unknown as StageOperationArtifact;
  if (!STAGE_RE.test(artifact.stage)) {
    fail('STAGE_OPERATION_AUTHORIZATION.BODY_ENUM', `the ${label} stage ${JSON.stringify(artifact.stage)} is not a Stage identity`);
  }
  if (artifact.delivery_cycle_id.length === 0 || CONTROL_CHARS_RE.test(artifact.delivery_cycle_id)) {
    fail('STAGE_OPERATION_AUTHORIZATION.BODY_ENUM', `the ${label} delivery_cycle_id is not a trusted cycle key`);
  }
  if (!OPERATION_KINDS.includes(artifact.operation)) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.BODY_ENUM',
      `the ${label} operation ${JSON.stringify(artifact.operation)} is not one of ${OPERATION_KINDS.join('|')}`,
    );
  }
  if (!ROOT_CLASSES.includes(artifact.root_class)) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.BODY_ENUM',
      `the ${label} root_class ${JSON.stringify(artifact.root_class)} is not one of ${ROOT_CLASSES.join('|')}`,
    );
  }
  return {
    stage: artifact.stage,
    delivery_cycle_id: artifact.delivery_cycle_id,
    operation: artifact.operation,
    root_class: artifact.root_class,
  };
}

/** Exact `(stage, delivery_cycle_id, operation)` equality against the invoked call. */
function assertArtifactScope(
  artifact: StageOperationArtifact,
  expected: { stage: string; delivery_cycle_id: string; operation: StageOperationKind },
  label: string,
): void {
  if (artifact.stage !== expected.stage) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.SCOPE_MISMATCH',
      `the ${label} authorizes Stage ${JSON.stringify(artifact.stage)}, not the invoked Stage ${JSON.stringify(expected.stage)}`,
    );
  }
  if (artifact.delivery_cycle_id !== expected.delivery_cycle_id) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.SCOPE_MISMATCH',
      `the ${label} authorizes cycle ${JSON.stringify(artifact.delivery_cycle_id)}, not the invoked cycle ${JSON.stringify(expected.delivery_cycle_id)}`,
    );
  }
  if (artifact.operation !== expected.operation) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.SCOPE_MISMATCH',
      `the ${label} authorizes operation ${JSON.stringify(artifact.operation)}, not the invoked operation ${JSON.stringify(expected.operation)}`,
    );
  }
}

/** Two-way root-class cross-check against the INDEPENDENTLY derived identity. */
function assertArtifactRootClass(
  artifact: StageOperationArtifact,
  identity: RootIdentity,
  label: string,
): void {
  if (artifact.root_class !== identity.actual) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.ROOT_CLASS_MISMATCH',
      `the ${label} declares root_class ${JSON.stringify(artifact.root_class)} but the target root is independently classified as ${JSON.stringify(
        identity.actual,
      )}: ${identity.evidence}`,
    );
  }
}

function parseArtifact(
  bytes: Buffer,
  input: StageOperationAuthorizationInput,
  identity: RootIdentity,
): StageOperationArtifact {
  const artifact = parseClosedArtifactBody(bytes, 'execution authorization');
  assertArtifactScope(artifact, input, 'execution authorization');
  assertArtifactRootClass(artifact, identity, 'execution authorization');
  return artifact;
}

// ---------------------------------------------------------------------------
// The OPENING artifact: exact batch scope + user record + mechanism acceptance
// ---------------------------------------------------------------------------

function parseOpeningBody(bytes: Buffer): StageOperationOpeningArtifact {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8')) as unknown;
  } catch (error) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.BODY_INVALID',
      `the opening artifact is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', 'the opening artifact must be a JSON object');
  }
  const body = parsed as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!(OPENING_FIELDS as readonly string[]).includes(key)) {
      fail(
        'STAGE_OPERATION_AUTHORIZATION.BODY_INVALID',
        `unknown field ${JSON.stringify(key)} in the opening artifact (closed body — issuer / approval / route / next-action semantics are forbidden)`,
      );
    }
  }
  for (const key of OPENING_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(body, key)) {
      fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', `the opening artifact is missing the field ${JSON.stringify(key)}`);
    }
  }
  for (const key of ['stage', 'delivery_cycle_id', 'operation', 'root_class'] as const) {
    if (typeof body[key] !== 'string') {
      fail('STAGE_OPERATION_AUTHORIZATION.BODY_ENUM', `the opening artifact field ${JSON.stringify(key)} must be a string`);
    }
  }
  const stage = body.stage as string;
  const cycle = body.delivery_cycle_id as string;
  const operation = body.operation as StageOperationKind;
  const rootClass = body.root_class as StageOperationRootClass;
  if (!STAGE_RE.test(stage)) {
    fail('STAGE_OPERATION_AUTHORIZATION.BODY_ENUM', `the opening stage ${JSON.stringify(stage)} is not a Stage identity`);
  }
  if (cycle.length === 0 || CONTROL_CHARS_RE.test(cycle)) {
    fail('STAGE_OPERATION_AUTHORIZATION.BODY_ENUM', 'the opening delivery_cycle_id is not a trusted cycle key');
  }
  if (!OPERATION_KINDS.includes(operation)) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.BODY_ENUM',
      `the opening operation ${JSON.stringify(operation)} is not one of ${OPERATION_KINDS.join('|')}`,
    );
  }
  if (!ROOT_CLASSES.includes(rootClass)) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.BODY_ENUM',
      `the opening root_class ${JSON.stringify(rootClass)} is not one of ${ROOT_CLASSES.join('|')}`,
    );
  }
  if (!Array.isArray(body.opening_scope) || body.opening_scope.length === 0) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.BODY_INVALID',
      'the opening artifact opening_scope must be a NON-EMPTY array of exact (stage, delivery_cycle_id) rows — no wildcard / prefix / cartesian default is ever derived',
    );
  }
  const openingScope: StageOperationOpeningScopeRow[] = [];
  for (const [index, rawRow] of (body.opening_scope as unknown[]).entries()) {
    if (typeof rawRow !== 'object' || rawRow === null || Array.isArray(rawRow)) {
      fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', `opening_scope[${index}] must be a closed {stage, delivery_cycle_id} row`);
    }
    for (const key of Object.keys(rawRow as Record<string, unknown>)) {
      if (!(OPENING_SCOPE_FIELDS as readonly string[]).includes(key)) {
        fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', `unknown field ${JSON.stringify(key)} in opening_scope[${index}] (closed row)`);
      }
    }
    for (const key of OPENING_SCOPE_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(rawRow, key)) {
        fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', `opening_scope[${index}] is missing the field ${JSON.stringify(key)}`);
      }
    }
    const row = rawRow as Record<string, unknown>;
    if (typeof row.stage !== 'string' || !STAGE_RE.test(row.stage)) {
      fail('STAGE_OPERATION_AUTHORIZATION.BODY_ENUM', `opening_scope[${index}].stage must be a Stage identity`);
    }
    if (
      typeof row.delivery_cycle_id !== 'string' ||
      row.delivery_cycle_id.length === 0 ||
      CONTROL_CHARS_RE.test(row.delivery_cycle_id)
    ) {
      fail('STAGE_OPERATION_AUTHORIZATION.BODY_ENUM', `opening_scope[${index}].delivery_cycle_id must be a non-empty trusted cycle key`);
    }
    openingScope.push({ stage: row.stage, delivery_cycle_id: row.delivery_cycle_id });
  }
  return {
    stage,
    delivery_cycle_id: cycle,
    operation,
    root_class: rootClass,
    opening_scope: openingScope,
    user_authorization_ref: validateExactRef(body.user_authorization_ref, 'opening.user_authorization_ref'),
    acceptance_ref: validateExactRef(body.acceptance_ref, 'opening.acceptance_ref'),
  };
}

/**
 * The user authorization record is a CLOSED `{authorized_batches}` list; THIS
 * call must hit one COMPLETE `(stage, delivery_cycle_id, operation)` triple.
 * There is no "some authorization exists" boolean, no first-element and no
 * cross-row concatenation.
 */
function verifyUserAuthorization(
  root: string,
  ref: StageOperationAuthorizationRef,
  target: { stage: string; delivery_cycle_id: string; operation: StageOperationKind },
): void {
  validateArtifactPath(ref.path);
  const bytes = readExactRefBytes(root, ref, 'user authorization');
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8')) as unknown;
  } catch (error) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.BODY_INVALID',
      `the user authorization record is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', 'the user authorization record must be a JSON object');
  }
  const body = parsed as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!(USER_AUTHORIZATION_FIELDS as readonly string[]).includes(key)) {
      fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', `unknown field ${JSON.stringify(key)} in the user authorization record (closed body)`);
    }
  }
  if (!Object.prototype.hasOwnProperty.call(body, 'authorized_batches')) {
    fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', 'the user authorization record is missing the field "authorized_batches"');
  }
  if (!Array.isArray(body.authorized_batches) || body.authorized_batches.length === 0) {
    fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', 'authorized_batches must be a NON-EMPTY array of closed batch triples');
  }
  let matched = false;
  for (const [index, rawBatch] of (body.authorized_batches as unknown[]).entries()) {
    if (typeof rawBatch !== 'object' || rawBatch === null || Array.isArray(rawBatch)) {
      fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', `authorized_batches[${index}] must be a closed batch triple`);
    }
    for (const key of Object.keys(rawBatch as Record<string, unknown>)) {
      if (!(AUTHORIZED_BATCH_FIELDS as readonly string[]).includes(key)) {
        fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', `unknown field ${JSON.stringify(key)} in authorized_batches[${index}] (closed triple)`);
      }
    }
    for (const key of AUTHORIZED_BATCH_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(rawBatch, key)) {
        fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', `authorized_batches[${index}] is missing the field ${JSON.stringify(key)}`);
      }
    }
    const batch = rawBatch as Record<string, unknown>;
    if (typeof batch.stage !== 'string' || !STAGE_RE.test(batch.stage)) {
      fail('STAGE_OPERATION_AUTHORIZATION.BODY_ENUM', `authorized_batches[${index}].stage must be a Stage identity`);
    }
    if (
      typeof batch.delivery_cycle_id !== 'string' ||
      batch.delivery_cycle_id.length === 0 ||
      CONTROL_CHARS_RE.test(batch.delivery_cycle_id)
    ) {
      fail('STAGE_OPERATION_AUTHORIZATION.BODY_ENUM', `authorized_batches[${index}].delivery_cycle_id must be a non-empty trusted cycle key`);
    }
    if (!OPERATION_KINDS.includes(batch.operation as StageOperationKind)) {
      fail(
        'STAGE_OPERATION_AUTHORIZATION.BODY_ENUM',
        `authorized_batches[${index}].operation ${JSON.stringify(batch.operation)} is not one of ${OPERATION_KINDS.join('|')}`,
      );
    }
    // Case-sensitive, untrimmed, exact triple — never a wildcard / prefix / default-all.
    if (
      batch.stage === target.stage &&
      batch.delivery_cycle_id === target.delivery_cycle_id &&
      batch.operation === target.operation
    ) {
      matched = true;
    }
  }
  if (!matched) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.USER_AUTHORIZATION_MISMATCH',
      `the user authorization record carries no exact (${JSON.stringify(target.stage)}, ${JSON.stringify(
        target.delivery_cycle_id,
      )}, ${JSON.stringify(target.operation)}) batch — the tuple must be present, never inferred`,
    );
  }
}

/**
 * Verify the MECHANISM acceptance: the exact S46 Stage PASS Review unit over
 * the accepted `delivery/stages/S46/plan.md` blob. Reuses the ORIGINAL exact
 * Evidence reader + Review family rebuild (unique accepted Plan basis, PASS
 * result→stage support) + accepted-Plan reader (one blob read / digest check /
 * grammar). The Review's OWN cycle is its subject cycle; it is never forced to
 * equal the retired batch's cycle.
 */
function verifyMechanismAcceptance(root: string, ref: StageOperationAuthorizationRef): void {
  validateArtifactPath(ref.path);
  readExactRefBytes(root, ref, 'acceptance');
  try {
    const parsedPath = parseEvidenceUnitPath(ref.path);
    if (parsedPath.subject.kind !== 'stage' || parsedPath.subject.stage_id !== MECHANISM_STAGE_ID) {
      fail(
        'STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_INVALID',
        `the acceptance ref ${JSON.stringify(ref.path)} is not a ${MECHANISM_STAGE_ID} stage-scoped Review unit`,
      );
    }
    // The original exact Evidence reader expects the CANONICAL root: a
    // realpath alias / linked-worktree presentation is resolved to the same
    // repository here (this is not a second ref resolver — the ref itself was
    // already byte-verified above).
    const evidenceRoot = realpathOrUndefined(root) ?? root;
    const unit = readEvidenceUnit(evidenceRoot, {
      commit: ref.commit,
      path: ref.path,
      sha256: ref.sha256,
      scope: {
        kind: 'stage',
        stage_id: parsedPath.subject.stage_id,
        delivery_cycle_id: parsedPath.subject.delivery_cycle_id,
      },
      trusted_source_refs: [ref.path],
    });
    if (!unit.facts.some((fact) => fact.fact_kind === 'stage')) {
      fail(
        'STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_INVALID',
        'the acceptance Review is not a three-axis PASS acceptance (a FINDINGS/BLOCKED unit never accepts this mechanism)',
      );
    }
    // The family rebuild enforces PASS result→stage support and EXACTLY ONE
    // distinct accepted Plan basis (2+ identities are ambiguous, never basis[0]).
    rebuildReviewFamily(unit);
    const basis = unit.basis[0];
    if (basis === undefined || basis.path !== MECHANISM_PLAN_REF) {
      fail(
        'STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_INVALID',
        `the accepted Plan basis ${JSON.stringify(basis?.path)} is not the ${MECHANISM_STAGE_ID} mechanism Plan ${JSON.stringify(
          MECHANISM_PLAN_REF,
        )}`,
      );
    }
    // The accepted Plan blob/digest is read back at the Review's OWN basis commit.
    readAcceptedPlanExecutionGraph({
      gitRoot: evidenceRoot,
      acceptedPlanRef: basis.path,
      expectedPlanDigest: basis.sha256,
      gitBasisHead: basis.ref,
    });
  } catch (error) {
    if (error instanceof StageOperationAuthorizationError) throw error;
    fail(
      'STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_INVALID',
      `the acceptance ref ${JSON.stringify(`${ref.commit}:${ref.path}`)} is not the ${MECHANISM_STAGE_ID} mechanism PASS Review with a unique accepted Plan basis: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/**
 * Verify the OPENING artifact and its declared dependencies. Runs BEFORE the
 * main artifact body and before any target business read.
 *
 * `openingOperation` is the operation the OPENING must authorize — NOT always
 * the invoked operation. For `p5-archive` / `p6-retire` it is the call's own
 * operation. For the P6 mandatory-preservation step (OP-A) the invoked operation
 * is `preserve` while the opening it carries is the RETIREMENT opening, so the
 * expected operation is `p6-retire`: the opening artifact's `operation` stays
 * the retirement one and the preserve execution artifact stays `preserve`
 * (the two are never forced equal, and no preserve opening ever exists).
 */
function verifyOpening(
  root: string,
  ref: StageOperationAuthorizationRef,
  input: StageOperationAuthorizationInput,
  identity: RootIdentity,
  openingOperation: StageOperationKind,
): void {
  const target = {
    stage: input.stage,
    delivery_cycle_id: input.delivery_cycle_id,
    operation: openingOperation,
  };
  validateArtifactPath(ref.path);
  const body = parseOpeningBody(readExactRefBytes(root, ref, 'opening'));
  assertArtifactScope(body, target, 'opening');
  assertArtifactRootClass(body, identity, 'opening');
  const covered = body.opening_scope.some(
    (row) => row.stage === input.stage && row.delivery_cycle_id === input.delivery_cycle_id,
  );
  if (!covered) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.OPENING_SCOPE',
      `the opening scope carries no exact (${JSON.stringify(input.stage)}, ${JSON.stringify(
        input.delivery_cycle_id,
      )}) row — the invoked batch is not in the authorized scope`,
    );
  }
  verifyUserAuthorization(root, body.user_authorization_ref, target);
  verifyMechanismAcceptance(root, body.acceptance_ref);
}

// ---------------------------------------------------------------------------
// S47-A-T01 — the conditional ACCEPTANCE BASIS
// (published Review vs. durable accepted-stage support)
// ---------------------------------------------------------------------------
//
// A historical Stage may carry NO published Review at all: its acceptance is
// the durable accepted-stage support the OLD runtime already persisted. Both
// operation modules (P5 archive and the P6 preserve/plan/execute entries)
// therefore accept ONE conditional acceptance basis:
//
//   - `published-review` (the DEFAULT, and the explicit value — the two are
//     equivalent): the original unique three-axis PASS Review exact-ref
//     verification stays EXACTLY as it was;
//   - `legacy-durable-stage-support`: `accepted_review_refs` is absent or
//     empty and `legacy_acceptance_ref` (the EXACT durable stage-fact identity)
//     is mandatory. The support is re-read from the current durable set and the
//     operation layer COMPLETES the shared machine-closed predicate with the
//     target Stage / exact accepted Plan path / unique identity / CURRENTNESS
//     and cycle equivalence checks, then proves the absence of a target-Stage
//     Review across the three controlled Evidence roots.
//
// The two bases are MUTUALLY EXCLUSIVE and never fall back into each other:
// a published request never carries a legacy ref, a legacy request never
// carries Review refs, an unreadable Evidence root is never "absent", and the
// legacy outcome is reported through `acceptance_basis` — NEVER through a
// fabricated Review verdict.

/** The closed acceptance-basis vocabulary. */
export type StageAcceptanceBasis = 'published-review' | 'legacy-durable-stage-support';

export const PUBLISHED_ACCEPTANCE_BASIS: StageAcceptanceBasis = 'published-review';
export const LEGACY_ACCEPTANCE_BASIS = 'legacy-durable-stage-support';
/**
 * S76-A-T01: the S56 third basis `dispositioned-findings-closure` was retired
 * with ADR-035 (Status=superseded in `tech-spec/architecture.md`), whose forward
 * input set was the empty set: a Stage reaches `STAGE_ACCEPTED` only through the
 * three-axis PASS Review, and every lawful FINDINGS route ends in repair or
 * replanning. The S52/S53 historical archives stay readable as they are —
 * nothing is migrated or rewritten. The two remaining members are MUTUALLY
 * EXCLUSIVE and never fall back into each other.
 */
/**
 * The ONLY delivery cycle a cycle-less (legacy-shaped) accepted-stage support
 * may be consumed under: the historical batch key the legacy facts were
 * written with. A cycle-bearing support is compared EXACTLY instead.
 */
export const LEGACY_ACCEPTANCE_CYCLE = 'legacy-bootstrap';

/**
 * The ONE consumable acceptance-basis registry (member order = the Authority
 * declaration `.agents/contracts/brain/automation/rotation.md#/entities/mes-working-set-exit`
 * member ⓪).
 * The request-shape validator derives its closed set from it and
 * `packages/runtime/test/s61-wol-retirement.test.ts` asserts, item by item, that
 * the Authority member and this registry are the SAME closed set — never a
 * second list. The retired transitional machine block declared the same set as
 * `mes_advance_stage_evict_acceptance_bases`; that key was retired with the
 * block and is registered nowhere.
 */
export const ACCEPTANCE_BASES: readonly StageAcceptanceBasis[] = [PUBLISHED_ACCEPTANCE_BASIS, LEGACY_ACCEPTANCE_BASIS];

/** The three controlled Evidence roots the no-Review scan MUST enumerate. */
const LEGACY_REVIEW_SCAN_ROOTS = ['delivery/stages', 'delivery/archive', 'delivery/evidence'] as const;

export interface StageAcceptanceBasisSelection {
  readonly basis: StageAcceptanceBasis;
  /** Present exactly for the legacy basis (already shape-validated). */
  readonly legacy_acceptance_ref?: string;
}

export type StageAcceptanceBasisShapeOutcome =
  | { readonly ok: true; readonly selection: StageAcceptanceBasisSelection }
  | { readonly ok: false; readonly reason: string };

/**
 * PURE request-shape check (no business I/O): decide WHICH acceptance basis the
 * call declares and enforce the mutual-exclusion / required-source rules.
 * Callers turn `{ok: false}` into their OWN typed REQUEST_INVALID.
 */
export function validateStageAcceptanceBasisRequest(input: unknown): StageAcceptanceBasisShapeOutcome {
  if (typeof input !== 'object' || input === null) {
    return { ok: false, reason: 'the acceptance basis input must be an object' };
  }
  const request = input as Record<string, unknown>;
  const declared = request.acceptance_basis;
  let basis: StageAcceptanceBasis;
  if (declared === undefined) {
    basis = PUBLISHED_ACCEPTANCE_BASIS;
  } else if (typeof declared === 'string' && (ACCEPTANCE_BASES as readonly string[]).includes(declared)) {
    basis = declared as StageAcceptanceBasis;
  } else {
    return {
      ok: false,
      reason: `acceptance_basis ${JSON.stringify(declared)} is not one of ${ACCEPTANCE_BASES.join('|')} — an unknown basis is never defaulted`,
    };
  }
  const refs = request.accepted_review_refs;
  const legacyRef = request.legacy_acceptance_ref;
  if (basis === PUBLISHED_ACCEPTANCE_BASIS) {
    if (legacyRef !== undefined) {
      return {
        ok: false,
        reason:
          'a published-review request must not carry legacy_acceptance_ref — the two acceptance bases are mutually exclusive and never fall back into each other',
      };
    }
    if (refs !== undefined && !Array.isArray(refs)) {
      return { ok: false, reason: 'accepted_review_refs must be an array of exact Evidence refs' };
    }
    return { ok: true, selection: { basis } };
  }
  // The shape of a durable accepted-stage support identity: the MES fact
  // namespace the store itself uses for `stage` facts.
  const LEGACY_ACCEPTANCE_REF_RE = /^mes:fact:stage:[^\s/\\]+$/;
  if (refs !== undefined && (!Array.isArray(refs) || refs.length > 0)) {
    return {
      ok: false,
      reason:
        'a legacy-durable-stage-support request must carry no accepted_review_refs — the legacy basis never presents itself as a published Review',
    };
  }
  if (typeof legacyRef !== 'string' || legacyRef.length === 0 || CONTROL_CHARS_RE.test(legacyRef)) {
    return {
      ok: false,
      reason:
        'legacy_acceptance_ref must be the exact non-empty durable stage-fact identity string of the accepted-stage support this call consumes',
    };
  }
  // SHAPE first (request layer, before any business read): the basis must name a
  // durable `mes:fact:stage:<...>` identity. An opaque alias can never be
  // resolved against the current set, so it is refused as a REQUEST defect —
  // EXISTENCE and the support predicate are the separate basis-phase checks.
  if (!LEGACY_ACCEPTANCE_REF_RE.test(legacyRef)) {
    return {
      ok: false,
      reason: `legacy_acceptance_ref ${JSON.stringify(
        legacyRef,
      )} is not a durable stage-fact identity of the shape ${String(LEGACY_ACCEPTANCE_REF_RE)} — an opaque alias is never resolved against the current durable set`,
    };
  }
  return { ok: true, selection: { basis, legacy_acceptance_ref: legacyRef } };
}

/* S76-A-T01: the retired S56 three-member basis predicate
 * (`verifyDispositionedFindingsClosureViews`, E2E-65) is gone with the third
 * member itself. A non-PASS (FINDINGS) Review is never an acceptance source on
 * either half, so no admission predicate exists for it here. */
/** One verified legacy acceptance basis (the identity actually consumed). */
export interface VerifiedLegacyStageAcceptance {
  readonly acceptance_basis: StageAcceptanceBasis;
  readonly legacy_acceptance_ref: string;
  readonly support_cycle?: string;
}

function currentDurableFacts(root: string): readonly MesFactEnvelope[] {
  // The MES store is read through the ONE shared reader; a missing snapshot is
  // an empty store (absence of the named support is then refused below), while
  // an UNREADABLE / corrupt store fails closed instead of pretending absence.
  const base = realpathOrUndefined(root) ?? root;
  try {
    return new MesSnapshotStore(base).read();
  } catch (error) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.LEGACY_SUPPORT_INVALID',
      `the current durable MES set could not be read, so the legacy accepted-stage support cannot be proven (an unreadable set is never treated as absent): ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/**
 * Enumerate ONE controlled Evidence root from the working-tree presentation.
 * `ENOENT` is a legitimately empty root; EVERY other failure (permission,
 * ENOTDIR, a broken symlink chain) is a typed fail-closed refusal — a root that
 * cannot be read is NEVER treated as "carries no Review".
 */
function listEvidenceRoot(root: string, relative: string, stage: string): readonly string[] {
  const base = realpathOrUndefined(root) ?? root;
  const absolute = path.join(base, relative);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(absolute, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    fail(
      'STAGE_OPERATION_AUTHORIZATION.LEGACY_EVIDENCE_UNREADABLE',
      `the controlled Evidence root ${JSON.stringify(relative)} could not be enumerated for the target Stage ${JSON.stringify(
        stage,
      )} — an unreadable root is never treated as carrying no Review: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const collected: string[] = [];
  for (const entry of entries) {
    const child = `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      collected.push(...listEvidenceRoot(root, child, stage));
    } else {
      // Files, symlinks and every other leaf are listed as-is; the controlled
      // layout parser below decides whether the path IS a Review unit.
      collected.push(child);
    }
  }
  return collected;
}

/**
 * Is this path a target-Stage REVIEW unit under the controlled layouts? Only
 * the ORIGINAL Evidence owner's own stage layout (`delivery/stages/<stage>/
 * evidence/<cycle>/review/<unit>.json`) and the controlled archive positions of
 * that Stage form a hit:
 *  · retained `delivery/archive/<cycle-key>/<stage>/<same-relative-path>`;
 *  · current  `delivery/archive/<stage>/<same-relative-path>`.
 * (S49-A-T01) The two prefixes are the SAME rule the single archive-position
 * owner applies (`resolveArchivedUnitLocations`: candidate enumeration + the
 * retained-prefix-wins collision resolution) — this predicate only maps one
 * given path back and never enumerates. No second recognizer is built over
 * arbitrary bytes or `/review/` path fragments.
 */
function isTargetStageReviewPath(relative: string, stage: string): boolean {
  const isReviewOfStage = (candidate: string): boolean => {
    let parsed: ReturnType<typeof parseEvidenceUnitPath>;
    try {
      parsed = parseEvidenceUnitPath(candidate);
    } catch {
      return false;
    }
    return parsed.family === 'review' && parsed.subject.kind === 'stage' && parsed.subject.stage_id === stage;
  };
  if (relative.startsWith('delivery/stages/')) return isReviewOfStage(relative);
  const archivePrefix = 'delivery/archive/';
  if (!relative.startsWith(archivePrefix)) return false;
  // (S49-SR-01 F7) ONE discriminator, no local prefix semantics: the archive
  // POSITION owner maps one archive-relative path back to its stage-local
  // counterpart (retained `/` current prefixes, retained-prefix-wins collision).
  // This predicate never re-implements that rule, so the three consumers can
  // never disagree about the same input.
  const mapped = mapArchivedStagePath(relative.slice(archivePrefix.length), stage);
  if (mapped === undefined) return false;
  return isReviewOfStage(`delivery/stages/${stage}/${mapped.stageRelative}`);
}

/**
 * The no-Review scan (a non-existence proof, never a second Evidence
 * resolver): ALL THREE controlled roots are actually enumerated, and any
 * target-Stage Review unit — PASS or non-PASS, at its stage path or through the
 * controlled archive mapping — refuses the legacy basis. `delivery/evidence/**`
 * carries only delivery-scoped terminal units in the controlled layout, so it
 * contributes no hit leg; enumerating it is what proves a same-cycle lawful
 * `project-ready` unit cannot be mistaken for (or block on) a target Review.
 */
export function assertNoTargetStageReview(root: string, stage: string): void {
  if (typeof stage !== 'string' || !STAGE_RE.test(stage)) {
    fail('STAGE_OPERATION_AUTHORIZATION.LEGACY_SUPPORT_INVALID', `the target Stage ${JSON.stringify(stage)} is not a Stage identity`);
  }
  // Enumerate EVERY root FIRST (all three must be actually read, even when a
  // hit is already known), then decide.
  const enumerated = LEGACY_REVIEW_SCAN_ROOTS.map((relative) => ({ relative, files: listEvidenceRoot(root, relative, stage) }));
  const hits: string[] = [];
  for (const rootEntries of enumerated) {
    if (rootEntries.relative === 'delivery/evidence') continue; // terminal-only layout: enumerated, never a Review hit
    for (const file of rootEntries.files) {
      if (isTargetStageReviewPath(file, stage)) hits.push(file);
    }
  }
  if (hits.length > 0) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.LEGACY_REVIEW_PRESENT',
      `the target Stage ${JSON.stringify(
        stage,
      )} carries Review Evidence at ${JSON.stringify(hits[0])} — a Stage with a published Review never consumes a legacy durable-stage support, and the legacy basis never masquerades as one`,
    );
  }
}

/**
 * Verify the legacy acceptance basis against the CURRENT durable set.
 *
 * `isDurableAcceptedStageSupport` (cycle.ts) stays the ONE owner of the
 * machine-closed support predicate (kind / creator / accepted binding / result
 * ref / closed git_basis); this operation-layer check COMPLETES it with the
 * target Stage, the exact `delivery/stages/<stage>/plan.md` accepted Plan path,
 * the unique identity hit, the existing history classification's
 * `invalidFactIds` / `supersededFactIds` exclusion (plus, for a cycle-bearing
 * support, the `unverifiableFactIds` exclusion), the no-Review scan, and the
 * exact cycle equivalence. `predicate === true` alone is therefore never
 * sufficient.
 */
export function verifyLegacyStageAcceptanceBasis(
  root: string,
  input: {
    readonly stage: string;
    readonly delivery_cycle_id: string;
    readonly legacy_acceptance_ref: string;
    /** A current set the caller ALREADY read (never a second, racing read). */
    readonly facts?: readonly MesFactEnvelope[];
  },
): VerifiedLegacyStageAcceptance {
  if (typeof root !== 'string' || root.length === 0) {
    fail('STAGE_OPERATION_AUTHORIZATION.ROOT_UNRESOLVED', 'the target root must be a non-empty path');
  }
  if (typeof input.legacy_acceptance_ref !== 'string' || input.legacy_acceptance_ref.length === 0) {
    fail('STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_BASIS', 'the legacy acceptance ref must be the exact durable stage-fact identity');
  }
  const facts = input.facts ?? currentDurableFacts(root);
  const matches = facts.filter((fact) => fact.fact_id === input.legacy_acceptance_ref);
  if (matches.length === 0) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.LEGACY_SUPPORT_INVALID',
      `the current durable set carries no fact ${JSON.stringify(
        input.legacy_acceptance_ref,
      )} — a legacy acceptance basis is never inferred, never selected by recency and never replaced by another lawful support`,
    );
  }
  if (matches.length > 1) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.LEGACY_SUPPORT_INVALID',
      `the current durable set carries ${matches.length} facts with the identity ${JSON.stringify(
        input.legacy_acceptance_ref,
      )} — an ambiguous support identity is never resolved by fact order`,
    );
  }
  const support = matches[0];
  if (support.fact_kind !== 'stage') {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.LEGACY_SUPPORT_INVALID',
      `the declared legacy acceptance fact ${JSON.stringify(input.legacy_acceptance_ref)} is a ${JSON.stringify(
        support.fact_kind,
      )} fact, not an accepted-stage support`,
    );
  }
  if (!isDurableAcceptedStageSupport(support)) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.LEGACY_SUPPORT_INVALID',
      `the declared legacy acceptance fact ${JSON.stringify(
        input.legacy_acceptance_ref,
      )} does not satisfy the machine-closed accepted-stage support predicate (kind / created_by=brain / canonical stage scope / accepted binding / non-empty result_ref / complete closed git_basis)`,
    );
  }
  const supportStage = support.scope?.stage_id;
  if (supportStage !== input.stage) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.LEGACY_SUPPORT_INVALID',
      `the declared legacy acceptance fact authorizes Stage ${JSON.stringify(supportStage)}, not the invoked Stage ${JSON.stringify(
        input.stage,
      )}`,
    );
  }
  const expectedPlanRef = `delivery/stages/${input.stage}/plan.md`;
  const acceptedPlanRef = support.plan_binding?.accepted_plan_ref;
  if (acceptedPlanRef !== expectedPlanRef) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.LEGACY_SUPPORT_INVALID',
      `the declared legacy acceptance fact binds the accepted Plan ${JSON.stringify(
        acceptedPlanRef,
      )}, not the Stage's exact accepted Plan path ${JSON.stringify(expectedPlanRef)} — a basename or another Stage's Plan is never accepted`,
    );
  }
  // The EXISTING currentness owner decides: a relation-invalid OR superseded
  // support is not the current generation and never authorizes this call.
  //
  // (F5) A CYCLE-BEARING support whose own accepted relation is
  // `relation-unverifiable` is equally non-authorizing: "the relation cannot be
  // proven from the current durable set" is never promoted to "valid current
  // generation". That is exactly the durable-only read-set shape in which the
  // Planning PA/PVR carriers of a (stage, cycle) live outside the durable MES
  // relation: an OLD-generation support then has no generation chain to be
  // measured against, and consuming it as current authorization would let a
  // superseded Stage support authorize this call. A NO-CYCLE legacy support
  // keeps its frozen S04 / S05-C / S06-A semantics — it never carried a
  // generation relation to prove, and it is the historical shape this endpoint
  // exists for.
  let oracle: ReturnType<typeof classifyInvalidHistory>;
  try {
    oracle = classifyInvalidHistory(facts);
  } catch (error) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.LEGACY_SUPPORT_INVALID',
      `the current durable set could not be classified by the existing history oracle, so the legacy support's currentness cannot be proven: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const supportCycleForCurrentness = support.plan_binding?.delivery_cycle_id;
  const supportIsCycleBearing =
    typeof supportCycleForCurrentness === 'string' && supportCycleForCurrentness.length > 0;
  const nonCurrentClassification: 'relation-invalid' | 'relation-superseded' | 'relation-unverifiable' | undefined =
    oracle.supersededFactIds.includes(support.fact_id)
      ? 'relation-superseded'
      : oracle.invalidFactIds.includes(support.fact_id)
        ? 'relation-invalid'
        : oracle.unverifiableFactIds.includes(support.fact_id)
          ? 'relation-unverifiable'
          : undefined;
  if (
    nonCurrentClassification !== undefined &&
    (nonCurrentClassification !== 'relation-unverifiable' || supportIsCycleBearing)
  ) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.LEGACY_SUPPORT_INVALID',
      `the declared legacy acceptance fact ${JSON.stringify(
        support.fact_id,
      )} is not the CURRENT accepted generation (existing classification: ${nonCurrentClassification}) — the historical classifier is reused, never re-implemented or bypassed, and a cycle-bearing support whose own accepted relation cannot be verified is never treated as a valid current authorization`,
    );
  }
  // The no-Review proof (three roots, all enumerated).
  assertNoTargetStageReview(root, input.stage);
  // Cycle equivalence LAST: exact equality when the support carries a cycle,
  // the literal historical batch key when it carries none.
  const supportCycle = support.plan_binding?.delivery_cycle_id;
  if (supportCycle === undefined) {
    if (input.delivery_cycle_id !== LEGACY_ACCEPTANCE_CYCLE) {
      fail(
        'STAGE_OPERATION_AUTHORIZATION.LEGACY_SUPPORT_INVALID',
        `the declared legacy acceptance fact carries no delivery cycle, so the batch may only be consumed under the literal ${JSON.stringify(
          LEGACY_ACCEPTANCE_CYCLE,
        )} key — this call names ${JSON.stringify(input.delivery_cycle_id)}, and a cycle is never inferred`,
      );
    }
  } else if (supportCycle !== input.delivery_cycle_id) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.LEGACY_SUPPORT_INVALID',
      `the declared legacy acceptance fact carries delivery cycle ${JSON.stringify(
        supportCycle,
      )}, not the invoked ${JSON.stringify(input.delivery_cycle_id)} — same Stage never swallows a cycle difference`,
    );
  }
  return {
    acceptance_basis: LEGACY_ACCEPTANCE_BASIS,
    legacy_acceptance_ref: support.fact_id,
    ...(supportCycle !== undefined ? { support_cycle: supportCycle } : {}),
  };
}

/** This Stage's own accepted Plan path (the Review PASS unit's unique basis). */
function stagePlanRef(stage: string): string {
  return `delivery/stages/${stage}/plan.md`;
}

/**
 * S77-A-T01 — form ① routine single-Stage archive authorization
 * (`tech-spec/contracts.md#2.6.1` 形态①, `tech-spec/contracts.md#2.6.4`).
 *
 * The routine form does NOT carry a caller-fabricated closed authorization
 * body: the archive entry derives `execution_authorization` from the Stage's
 * OWN acceptance evidence — the formal three-axis PASS Review unit — and
 * submits that exact ref inside the SAME archive transaction. This function is
 * the ONE mechanical verification of that derived source:
 *
 *  - the ref must be a controlled Review Evidence unit path; a non-unit path is
 *    not a routine source at all, so a caller-supplied closed artifact body
 *    keeps its original semantics;
 *  - the unit's subject must be EXACTLY the invoked (stage, cycle);
 *  - the committed blob is read through the SAME exact-ref reader (commit
 *    reachability + byte digest, never the worktree copy), then rebuilt through
 *    the EXISTING Review family owner (three-axis PASS + unique accepted Plan
 *    basis), and that unique basis must be THIS Stage's own plan;
 *  - the derived artifact body is the mechanically determined tuple: the
 *    invoked stage/cycle, the invoked operation and the INDEPENDENTLY derived
 *    root class. The caller never supplies any of those values.
 *
 * Any failure is a typed refusal. Nothing here widens form ②: when an OPENING
 * is carried the routine branch is never entered, so every batch-retirement
 * condition stays exactly as it was.
 */
function routineArchiveCandidatePath(ref: StageOperationAuthorizationRef): ReturnType<typeof parseEvidenceUnitPath> | undefined {
  let parsed: ReturnType<typeof parseEvidenceUnitPath>;
  try {
    parsed = parseEvidenceUnitPath(ref.path);
  } catch {
    // Not a controlled Evidence unit path: the ordinary closed artifact body
    // remains the only interpretation of this ref.
    return undefined;
  }
  if (parsed.family !== 'review' || parsed.subject.kind !== 'stage') return undefined;
  return parsed;
}

function deriveRoutineArchiveArtifact(
  root: string,
  ref: StageOperationAuthorizationRef,
  bytes: Buffer,
  input: StageOperationAuthorizationInput,
  identity: RootIdentity,
  parsed: ReturnType<typeof parseEvidenceUnitPath>,
): StageOperationArtifact {
  const subject = parsed.subject as {
    readonly kind: 'stage';
    readonly stage_id: string;
    readonly delivery_cycle_id: string;
  };
  if (subject.stage_id !== input.stage || subject.delivery_cycle_id !== input.delivery_cycle_id) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.SCOPE_MISMATCH',
      `the routine archive authorization source ${JSON.stringify(ref.path)} is the Review unit of (${JSON.stringify(
        subject.stage_id,
      )}, ${JSON.stringify(subject.delivery_cycle_id)}), not the invoked (${JSON.stringify(input.stage)}, ${JSON.stringify(
        input.delivery_cycle_id,
      )}) — a Review PASS unit of another Stage or cycle never authorizes this archive`,
    );
  }
  let parsedUnit: unknown;
  try {
    parsedUnit = JSON.parse(bytes.toString('utf8')) as unknown;
  } catch (error) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_INVALID',
      `the routine archive authorization source ${JSON.stringify(ref.path)} is not JSON, so its declared provenance is unreadable: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const provenance = (parsedUnit as { readonly provenance?: { readonly source_refs?: unknown } } | null)?.provenance;
  const declaredSources = provenance?.source_refs;
  if (!Array.isArray(declaredSources) || declaredSources.length === 0) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_INVALID',
      `the routine archive authorization source ${JSON.stringify(ref.path)} declares no provenance.source_refs — the exact Evidence reader is never called with a fabricated trusted set`,
    );
  }
  const trusted: string[] = [];
  for (const source of declaredSources) {
    if (typeof source !== 'string' || source.length === 0 || CONTROL_CHARS_RE.test(source)) {
      fail(
        'STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_INVALID',
        `the routine archive authorization source ${JSON.stringify(ref.path)} carries a malformed provenance source ref ${JSON.stringify(source)}`,
      );
    }
    trusted.push(source);
  }
  const evidenceRoot = realpathOrUndefined(root) ?? root;
  let unit: EvidenceUnit;
  try {
    unit = readEvidenceUnit(evidenceRoot, {
      commit: ref.commit,
      path: ref.path,
      sha256: ref.sha256,
      scope: { kind: 'stage', stage_id: input.stage, delivery_cycle_id: input.delivery_cycle_id },
      trusted_source_refs: [...new Set(trusted)],
    });
  } catch (error) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_INVALID',
      `the routine archive authorization source ${JSON.stringify(`${ref.commit}:${ref.path}`)} is not an exact readable Review unit: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  try {
    const familyUnit = validateReviewFamilyUnit(unit);
    if (!familyUnit.facts.some((fact) => fact.fact_kind === 'stage')) {
      fail(
        'STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_INVALID',
        `the routine archive authorization source ${JSON.stringify(ref.path)} is not a three-axis PASS acceptance (a FINDINGS/BLOCKED unit never authorizes an archive)`,
      );
    }
    rebuildReviewFamily(familyUnit);
    const basis = familyUnit.basis[0];
    if (basis === undefined || basis.path !== stagePlanRef(input.stage)) {
      fail(
        'STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_INVALID',
        `the routine archive authorization source ${JSON.stringify(ref.path)} resolves its accepted Plan basis to ${JSON.stringify(
          basis?.path,
        )}, not this Stage's own ${JSON.stringify(stagePlanRef(input.stage))}`,
      );
    }
  } catch (error) {
    if (error instanceof StageOperationAuthorizationError) throw error;
    fail(
      'STAGE_OPERATION_AUTHORIZATION.ACCEPTANCE_INVALID',
      `the routine archive authorization source ${JSON.stringify(ref.path)} did not rebuild as a formal PASS Review unit: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  return {
    stage: input.stage,
    delivery_cycle_id: input.delivery_cycle_id,
    operation: input.operation,
    root_class: identity.actual,
  };
}

// ---------------------------------------------------------------------------
// The single mechanical check (five entries share it)
// ---------------------------------------------------------------------------

/**
 * Verify the execution authorization artifact and the target-root isolation
 * BEFORE any target business read. Throws a typed
 * `StageOperationAuthorizationError` on every refusal — the caller must invoke
 * this as the first step after its closed request-shape validation, so a
 * refusal happens with zero Git/MES change and zero target business I/O.
 */
export function assertStageOperationAuthorization(
  root: string,
  input: StageOperationAuthorizationInput,
): StageOperationArtifact {
  if (typeof root !== 'string' || root.length === 0) {
    fail('STAGE_OPERATION_AUTHORIZATION.ROOT_UNRESOLVED', 'the target root must be a non-empty path');
  }
  if (typeof input !== 'object' || input === null) {
    fail('STAGE_OPERATION_AUTHORIZATION.REF_SHAPE', 'the authorization input must be an object');
  }
  if (typeof input.stage !== 'string' || !STAGE_RE.test(input.stage)) {
    fail('STAGE_OPERATION_AUTHORIZATION.SCOPE_MISMATCH', `stage must match /^S\\d+$/, received ${JSON.stringify(input.stage)}`);
  }
  if (typeof input.delivery_cycle_id !== 'string' || input.delivery_cycle_id.length === 0 || CONTROL_CHARS_RE.test(input.delivery_cycle_id)) {
    fail('STAGE_OPERATION_AUTHORIZATION.SCOPE_MISMATCH', 'delivery_cycle_id must be a non-empty trusted cycle key');
  }
  if (!OPERATION_KINDS.includes(input.operation)) {
    fail('STAGE_OPERATION_AUTHORIZATION.BODY_ENUM', `operation ${JSON.stringify(input.operation)} is not one of ${OPERATION_KINDS.join('|')}`);
  }
  if (typeof input.canonical_root !== 'string' || input.canonical_root.length === 0) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.ROOT_UNRESOLVED',
      'canonical_root must be supplied by the calling context — the target root is never promoted to canonical',
    );
  }
  const opening = input.opening === undefined ? undefined : validateExactRef(input.opening, 'opening');
  // The OPENING has exactly ONE lawful shape after S49-C-T02: the operation's
  // OWN opening — a `p5-archive` invocation whose opening authorizes the SAME
  // operation. The retired P6 entries no longer present one.
  const openingOperation: StageOperationKind = input.operation;
  if (opening !== undefined) validateArtifactPath(opening.path);
  const ref = validateExactRef(input.execution_authorization, 'execution_authorization');
  validateArtifactPath(ref.path);

  /**
   * Form ① is discriminated by the artifact the call actually carries, never by
   * a request field: a Review PASS unit exact ref (no OPENING) is the routine
   * authorization the archive entry derives; every other ref keeps the closed
   * artifact-body semantics unchanged.
   */
  const routine = opening === undefined ? routineArchiveCandidatePath(ref) : undefined;

  // 1) Root identity metadata only (no target business state).
  const identity = classifyTargetRoot(root, input.canonical_root);
  if (identity.actual === 'real-root' && opening === undefined && routine === undefined) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.REAL_ROOT',
      `the target root is a real root and real-root execution is closed for this stage: ${identity.evidence}`,
    );
  }

  // 2) The OPENING graph — the opening artifact and its declared user-record /
  // acceptance-Review / accepted-Plan dependencies — before the main body and
  // before any target business read. The opening never opens an independent
  // preserve write entry and never widens a fixture-only caller.
  if (opening !== undefined) {
    verifyOpening(root, opening, input, identity, openingOperation);
  }

  // 3) The derived routine authorization (form ①) or the closed artifact body.
  if (routine !== undefined) {
    return deriveRoutineArchiveArtifact(
      root,
      ref,
      readExactRefBytes(root, ref, 'routine archive authorization source'),
      input,
      identity,
      routine,
    );
  }
  return parseArtifact(readExactRefBytes(root, ref, 'authorization'), input, identity);
}
