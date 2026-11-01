/**
 * S38-A-T01 — P5/P6 shared early authorization tripwire (execution
 * authorization artifact + target-root isolation).
 *
 * Ownership split (tech-spec/contracts.md#/entities/execution-authorization-artifact,
 * .agents/contracts/framework/runtime.md#/entities/mes-stage-retirement-boundary):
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
 *    a real root and is refused at EVERY entry — real-root execution stays
 *    closed for this Stage, so no caller-declared `root_class: fixture` can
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

import { resolveExactGitToplevel, sameGitCommonRepository } from './git-source';

// ---------------------------------------------------------------------------
// Closed vocabulary (owner: runtime.md#/entities/mes-stage-retirement-boundary)
// ---------------------------------------------------------------------------

/** The three stage operations a preservation/archive/retirement artifact covers. */
export type StageOperationKind = 'preserve' | 'p5-archive' | 'p6-retire';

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

/** One mechanical check request (the entry's own operation + exact ref). */
export interface StageOperationAuthorizationInput {
  readonly stage: string;
  readonly delivery_cycle_id: string;
  readonly operation: StageOperationKind;
  /** The canonical project root identity supplied by the calling context. */
  readonly canonical_root: string;
  readonly execution_authorization: StageOperationAuthorizationRef;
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
  | 'STAGE_OPERATION_AUTHORIZATION.SCOPE_MISMATCH';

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

const OPERATION_KINDS: readonly StageOperationKind[] = ['preserve', 'p5-archive', 'p6-retire'];
const ROOT_CLASSES: readonly StageOperationRootClass[] = ['fixture', 'real-root'];
const ARTIFACT_FIELDS = ['stage', 'delivery_cycle_id', 'operation', 'root_class'] as const;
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

function realpathOrUndefined(candidate: string): string | undefined {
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

function parseArtifact(
  bytes: Buffer,
  input: StageOperationAuthorizationInput,
  identity: RootIdentity,
): StageOperationArtifact {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8')) as unknown;
  } catch (error) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.BODY_INVALID',
      `the execution authorization artifact is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', 'the execution authorization artifact must be a JSON object');
  }
  const body = parsed as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!(ARTIFACT_FIELDS as readonly string[]).includes(key)) {
      fail(
        'STAGE_OPERATION_AUTHORIZATION.BODY_INVALID',
        `unknown field ${JSON.stringify(key)} in the execution authorization artifact (closed body — issuer / approval / route / next-action semantics are forbidden)`,
      );
    }
  }
  for (const key of ARTIFACT_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(body, key)) {
      fail('STAGE_OPERATION_AUTHORIZATION.BODY_INVALID', `the execution authorization artifact is missing the field ${JSON.stringify(key)}`);
    }
    if (typeof body[key] !== 'string') {
      fail('STAGE_OPERATION_AUTHORIZATION.BODY_ENUM', `the execution authorization artifact field ${JSON.stringify(key)} must be a string`);
    }
  }
  const artifact = body as unknown as StageOperationArtifact;
  if (!STAGE_RE.test(artifact.stage)) {
    fail('STAGE_OPERATION_AUTHORIZATION.BODY_ENUM', `the artifact stage ${JSON.stringify(artifact.stage)} is not a Stage identity`);
  }
  if (artifact.delivery_cycle_id.length === 0 || CONTROL_CHARS_RE.test(artifact.delivery_cycle_id)) {
    fail('STAGE_OPERATION_AUTHORIZATION.BODY_ENUM', 'the artifact delivery_cycle_id is not a trusted cycle key');
  }
  if (!OPERATION_KINDS.includes(artifact.operation)) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.BODY_ENUM',
      `the artifact operation ${JSON.stringify(artifact.operation)} is not one of ${OPERATION_KINDS.join('|')}`,
    );
  }
  if (!ROOT_CLASSES.includes(artifact.root_class)) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.BODY_ENUM',
      `the artifact root_class ${JSON.stringify(artifact.root_class)} is not one of ${ROOT_CLASSES.join('|')}`,
    );
  }
  if (artifact.stage !== input.stage) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.SCOPE_MISMATCH',
      `the artifact authorizes Stage ${JSON.stringify(artifact.stage)}, not the invoked Stage ${JSON.stringify(input.stage)}`,
    );
  }
  if (artifact.delivery_cycle_id !== input.delivery_cycle_id) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.SCOPE_MISMATCH',
      `the artifact authorizes cycle ${JSON.stringify(artifact.delivery_cycle_id)}, not the invoked cycle ${JSON.stringify(input.delivery_cycle_id)}`,
    );
  }
  if (artifact.operation !== input.operation) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.SCOPE_MISMATCH',
      `the artifact authorizes operation ${JSON.stringify(artifact.operation)}, not the invoked operation ${JSON.stringify(input.operation)}`,
    );
  }
  if (artifact.root_class !== identity.actual) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.ROOT_CLASS_MISMATCH',
      `the artifact declares root_class ${JSON.stringify(artifact.root_class)} but the target root is independently classified as ${JSON.stringify(
        identity.actual,
      )}: ${identity.evidence}`,
    );
  }
  return {
    stage: artifact.stage,
    delivery_cycle_id: artifact.delivery_cycle_id,
    operation: artifact.operation,
    root_class: artifact.root_class,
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
  const ref = validateExactRef(input.execution_authorization, 'execution_authorization');
  validateArtifactPath(ref.path);

  // 1) Root identity metadata only (no target business state).
  const identity = classifyTargetRoot(root, input.canonical_root);
  if (identity.actual === 'real-root') {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.REAL_ROOT',
      `the target root is a real root and real-root execution is closed for this stage: ${identity.evidence}`,
    );
  }

  // 2) The exact ref's commit reachability and blob content only.
  let resolvedCommit: string;
  try {
    resolvedCommit = gitText(root, ['rev-parse', '--verify', `${ref.commit}^{commit}`]);
  } catch (error) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.COMMIT_INVALID',
      `the authorization commit ${JSON.stringify(ref.commit)} is not a resolvable commit: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (resolvedCommit !== ref.commit) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.COMMIT_INVALID',
      `the authorization commit ${JSON.stringify(ref.commit)} resolved to ${JSON.stringify(resolvedCommit)}`,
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
      `the authorization commit ${JSON.stringify(ref.commit)} is neither the target root's HEAD nor an ancestor of it`,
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

  // 3) The closed body, cross-checked against this call and the derived root class.
  return parseArtifact(bytes, input, identity);
}

/**
 * Bind a `preserve` authorization ref to the preservation commit it produced.
 *
 * The tripwire above proves "a LEGAL preserve artifact was presented". It does
 * not prove that the artifact is the SAME source the preservation was actually
 * produced from: a caller can commit a second artifact with the identical
 * closed body and rewrite the producer → consumer provenance. PO-S38-A-05 (and
 * `mes-stage-retirement-boundary` "保全来源须可证而非自报") require that the
 * preservation output's recorded `preserve` source be provable, not declared.
 *
 * The only mechanical tie available inside the CLOSED carrier set is Git
 * itself: the authorization blob must already be committed, unchanged, in the
 * preservation commit's own tree. A ref committed after the preservation (the
 * substitution counterexample), a path absent from that tree, or bytes that
 * differ from the declared digest at that snapshot cannot be the source that
 * justified it.
 *
 * Ceiling (unchanged): this proves the artifact existed at or before the
 * preservation and was carried by it. It still proves nothing about the
 * issuer's authority, and it does not turn the artifact into a second semantic
 * authority.
 */
export function assertAuthorizationBoundToPreservation(
  root: string,
  input: {
    readonly preservation_commit: unknown;
    readonly execution_authorization: unknown;
    readonly label?: string;
  },
): StageOperationAuthorizationRef {
  if (typeof root !== 'string' || root.length === 0) {
    fail('STAGE_OPERATION_AUTHORIZATION.ROOT_UNRESOLVED', 'the target root must be a non-empty path');
  }
  if (typeof input !== 'object' || input === null) {
    fail('STAGE_OPERATION_AUTHORIZATION.REF_SHAPE', 'the preservation binding input must be an object');
  }
  const label = input.label ?? 'preservation.authorization';
  const ref = validateExactRef(input.execution_authorization, label);
  const preservationCommit = input.preservation_commit;
  if (typeof preservationCommit !== 'string' || !/^[0-9a-f]{40}$/.test(preservationCommit)) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.COMMIT_INVALID',
      `the preservation commit must be a 40-char lowercase hex SHA, received ${JSON.stringify(preservationCommit)}`,
    );
  }
  // A preservation commit that does not resolve is the entry's OWN
  // preservation-provenance defect (`STAGE_RETIREMENT.PRESERVATION_MISSING`),
  // never this tripwire's: the binding check defers so the original business
  // refusal reason survives instead of being collapsed into an auth failure.
  let resolved: string;
  try {
    resolved = gitText(root, ['rev-parse', '--verify', `${preservationCommit}^{commit}`]).trim();
  } catch {
    return ref;
  }
  if (resolved !== preservationCommit) return ref;
  // Same deferral for a preservation commit outside this root's own history:
  // "归档先于保全"/detached preservation commit is the entry's business
  // refusal, and this binding never widens or replaces it.
  try {
    gitText(root, ['merge-base', '--is-ancestor', preservationCommit, 'HEAD']);
  } catch {
    return ref;
  }
  let carried: boolean;
  try {
    gitText(root, ['merge-base', '--is-ancestor', ref.commit, preservationCommit]);
    carried = true;
  } catch {
    carried = false;
  }
  if (!carried) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.COMMIT_UNREACHABLE',
      `the ${label} ref is committed at ${JSON.stringify(ref.commit)}, which is neither the preservation commit ${JSON.stringify(preservationCommit)} nor an ancestor of it — an artifact committed after the preservation cannot be the source that justified it`,
    );
  }
  let bytes: Buffer;
  try {
    bytes = gitBytes(root, ['cat-file', 'blob', `${preservationCommit}:${ref.path}`]);
  } catch (error) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.BLOB_MISSING',
      `the preservation commit ${JSON.stringify(preservationCommit)} does not carry ${JSON.stringify(ref.path)} — the recorded ${label} source is not part of the preservation output: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const digest = sha256Hex(bytes);
  if (digest !== ref.sha256) {
    fail(
      'STAGE_OPERATION_AUTHORIZATION.DIGEST_MISMATCH',
      `the ${label} blob ${JSON.stringify(`${preservationCommit}:${ref.path}`)} digests to ${digest}, not the declared ${ref.sha256} — the recorded source bytes are not the ones the preservation carries`,
    );
  }
  return ref;
}
