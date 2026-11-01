/**
 * Flow Evidence exact reader (S11-A-T01 / PO-S11-A-02).
 *
 * Reads a published Evidence unit ONLY by an exact ref (commit +
 * root-relative path) and the exact content SHA-256, then verifies the
 * root-bound path layout, the closed unit schema, path/content consistency and
 * the authorized scope. The relation set is rebuilt in memory only — the
 * reader performs zero Git/filesystem writes. It never inspects filenames,
 * timestamps, insertion order or Git history position to pick a unit: an
 * unknown, wrong or ambiguous input fails closed typed and no-write.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as path from 'node:path';
import { resolveGitRoot } from '../git-source';
import { canonicalPathWithinRoot } from '../path-guard';
import {
  EvidenceError,
  deriveEvidenceUnitPath,
  parseEvidenceUnitPath,
  validateEvidenceUnit,
  type EvidenceUnit,
  type EvidenceRelation,
  type EvidenceSubject,
} from './flow-evidence';

/** Authorized scope: stage-scoped or delivery-scoped, always cycle-bound. */
export interface EvidenceReadScope {
  readonly kind: 'stage' | 'delivery';
  readonly stage_id?: string;
  readonly delivery_cycle_id: string;
}

/** Exact read request: commit + root-relative path + content SHA-256 + scope. */
export interface EvidenceReadRequest {
  readonly commit: string;
  readonly path: string;
  readonly sha256: string;
  readonly scope: EvidenceReadScope;
  readonly trusted_source_refs: readonly string[];
}

const SHA1_RE = /^[a-f0-9]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const STAGE_RE = /^S\d+$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

const READ_REQUEST_FIELDS = new Set(['commit', 'path', 'sha256', 'scope', 'trusted_source_refs']);
const READ_SCOPE_FIELDS = new Set(['kind', 'stage_id', 'delivery_cycle_id']);

function fail(code: EvidenceError['code'], message: string): never {
  throw new EvidenceError(code, message);
}

function isProtectedPath(relative: string): boolean {
  return relative === '.git' || relative.startsWith('.git/') || relative === '.proofloop' || relative.startsWith('.proofloop/');
}

function validateRequest(request: EvidenceReadRequest): void {
  if (typeof request !== 'object' || request === null) fail('EVIDENCE.INVALID_REF', 'read request must be an object');
  // Closed request shape (PO-S11-A-02): NO unexpected request field is ever
  // accepted — an unknown key (e.g. a current chain pointer) is a typed
  // no-write BEFORE any read.
  for (const key of Object.keys(request)) {
    if (!READ_REQUEST_FIELDS.has(key)) {
      fail('EVIDENCE.INVALID_REF', `unknown read request field ${JSON.stringify(key)} (closed; no current chain pointer is ever accepted)`);
    }
  }
  if (typeof request.commit !== 'string' || !SHA1_RE.test(request.commit)) {
    fail('EVIDENCE.INVALID_REF', `ref commit must be a 40-char lowercase hex SHA, received ${JSON.stringify(request.commit)}`);
  }
  if (typeof request.sha256 !== 'string' || !SHA256_RE.test(request.sha256)) {
    fail('EVIDENCE.INVALID_REF', `ref sha256 must be a 64-char lowercase hex SHA-256, received ${JSON.stringify(request.sha256)}`);
  }
  if (typeof request.path !== 'string' || request.path.length === 0) {
    fail('EVIDENCE.INVALID_PATH', 'ref path must be a non-empty root-relative path');
  }
  const scope = request.scope;
  if (typeof scope !== 'object' || scope === null) fail('EVIDENCE.INVALID_SCOPE', 'read scope must be an object');
  // Closed scope shape (PO-S11-A-02/01a): only kind/stage_id/
  // delivery_cycle_id may appear — a scope carrying any other key is a typed
  // no-write BEFORE any read.
  for (const key of Object.keys(scope)) {
    if (!READ_SCOPE_FIELDS.has(key)) {
      fail('EVIDENCE.INVALID_SCOPE', `unknown read scope field ${JSON.stringify(key)} (closed scope shape)`);
    }
  }
  if (scope.kind !== 'stage' && scope.kind !== 'delivery') {
    fail('EVIDENCE.INVALID_SCOPE', `read scope kind must be "stage" or "delivery", received ${JSON.stringify(scope.kind)}`);
  }
  if (typeof scope.delivery_cycle_id !== 'string' || scope.delivery_cycle_id.length === 0) {
    fail('EVIDENCE.INVALID_SCOPE', 'read scope requires a non-empty delivery_cycle_id');
  }
  // Kind-specific closure: a stage scope requires the canonical stage_id, and
  // a delivery scope must NEVER carry a stage_id (the delivery scope is
  // cycle-bound only — an extra stage_id is an ambiguous/malformed scope and
  // is typed no-write, never silently ignored).
  if (scope.kind === 'stage') {
    if (typeof scope.stage_id !== 'string' || !STAGE_RE.test(scope.stage_id)) {
      fail('EVIDENCE.INVALID_SCOPE', `stage read scope requires a canonical stage id (S<digits>), received ${JSON.stringify(scope.stage_id)}`);
    }
  } else if (scope.stage_id !== undefined) {
    fail('EVIDENCE.INVALID_SCOPE', `delivery read scope must not carry a stage_id (cycle-bound scope only), received ${JSON.stringify(scope.stage_id)}`);
  }
  if (!Array.isArray(request.trusted_source_refs) || request.trusted_source_refs.length === 0) {
    fail('EVIDENCE.INVALID_SCOPE', 'read request requires a non-empty trusted_source_refs array');
  }
  for (let index = 0; index < request.trusted_source_refs.length; index += 1) {
    const ref = request.trusted_source_refs[index];
    if (typeof ref !== 'string' || ref.length === 0 || CONTROL_CHARS_RE.test(ref)) {
      fail('EVIDENCE.INVALID_SCOPE', `trusted_source_refs[${index}] must be a non-empty string without control characters`);
    }
  }
}

function subjectsEqual(a: EvidenceSubject, b: EvidenceSubject): boolean {
  if (a.kind !== b.kind) return false;
  if (a.delivery_cycle_id !== b.delivery_cycle_id) return false;
  if (a.kind === 'stage' && b.kind === 'stage') return a.stage_id === b.stage_id;
  return true;
}

function scopeMatches(scope: EvidenceReadScope, subject: EvidenceSubject): boolean {
  if (subject.delivery_cycle_id !== scope.delivery_cycle_id) return false;
  if (scope.kind === 'stage') {
    return subject.kind === 'stage' && subject.stage_id === scope.stage_id;
  }
  return subject.kind === 'delivery';
}

function readGitBlob(gitRoot: string, commit: string, relative: string): Buffer {
  try {
    return execFileSync('git', ['cat-file', '-p', `${commit}:${relative}`], {
      cwd: gitRoot,
      encoding: 'buffer',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    fail('EVIDENCE.READ_FAILED', `cannot read Git object ${commit}:${relative}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Exact read entry point. Returns the validated unit; the caller's relation
 * reconstruction is served by `rebuildRelations` from the returned unit. No
 * unit is ever selected by anything other than the exact ref + digest.
 */
export function readEvidenceUnit(root: string, request: EvidenceReadRequest): EvidenceUnit {
  validateRequest(request);
  if (typeof root !== 'string' || root.length === 0) fail('EVIDENCE.INVALID_SCOPE', 'root must be a non-empty path');

  const canonical = canonicalPathWithinRoot(root, request.path);
  if (canonical === null) {
    fail('EVIDENCE.PATH_ESCAPE', `ref path escapes the project root: ${JSON.stringify(request.path)}`);
  }
  const relative = path.relative(root, canonical).split(path.sep).join('/');
  if (relative.length === 0) fail('EVIDENCE.INVALID_PATH', 'ref path must be a root-relative file path');
  if (isProtectedPath(relative)) {
    fail('EVIDENCE.PATH_PROTECTED', `ref path targets a protected location: ${JSON.stringify(relative)}`);
  }
  const parsedPath = parseEvidenceUnitPath(relative);

  let gitRoot: string;
  try {
    gitRoot = resolveGitRoot(root);
  } catch (error) {
    fail('EVIDENCE.READ_FAILED', `canonical Git project root is unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const blob = readGitBlob(gitRoot, request.commit, relative);
  const digest = createHash('sha256').update(blob).digest('hex');
  if (digest !== request.sha256) {
    fail('EVIDENCE.DIGEST_MISMATCH', `content SHA-256 of ${request.commit}:${relative} does not match the requested digest`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(blob.toString('utf8'));
  } catch {
    fail('EVIDENCE.INVALID_UNIT', `evidence unit at ${request.commit}:${relative} is not valid JSON`);
  }
  const unit = validateEvidenceUnit(parsed);

  // Path/content consistency: the unit's family and subject must equal the
  // controlled layout the exact path encodes — a unit is never interpreted by
  // its filename or position.
  if (unit.family !== parsedPath.family) {
    fail('EVIDENCE.SCOPE_MISMATCH', `unit family ${unit.family} does not match the layout path family ${parsedPath.family}`);
  }
  const derived = deriveEvidenceUnitPath(parsedPath.subject, parsedPath.family, parsedPath.unitId);
  if (derived !== relative) {
    fail('EVIDENCE.SCOPE_MISMATCH', `ref path does not match the unit identity layout: expected ${derived}, received ${relative}`);
  }
  if (!subjectsEqual(unit.subject, parsedPath.subject)) {
    fail('EVIDENCE.SCOPE_MISMATCH', 'unit subject does not match the layout path subject');
  }
  if (!scopeMatches(request.scope, unit.subject)) {
    fail('EVIDENCE.SCOPE_MISMATCH', 'unit subject is outside the authorized read scope');
  }
  // Trusted-source verification: every declared provenance source must be
  // among the exact source refs the consumer explicitly trusts. A unit whose
  // sources are not provably trusted fails closed typed — a non-empty label
  // alone is never accepted as source authenticity.
  const trustedSet = new Set(request.trusted_source_refs);
  for (const sourceRef of unit.provenance.source_refs) {
    if (!trustedSet.has(sourceRef)) {
      fail('EVIDENCE.UNTRUSTED_SOURCE', `unit provenance source ${JSON.stringify(sourceRef)} is not among the explicitly trusted source refs of this read request`);
    }
  }
  return unit;
}

/**
 * Rebuild the unit's relation set for consumers. In-memory only: it returns a
 * fresh array over the validated unit and never persists or writes anything.
 */
export function rebuildRelations(unit: EvidenceUnit): readonly EvidenceRelation[] {
  return [...unit.relations];
}