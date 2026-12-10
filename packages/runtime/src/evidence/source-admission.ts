/**
 * Source admission (S11-B-T07 / PO-S11-B-18): the SOLE owner surface for
 * legal-target-root determination and engine-derived publication-provenance
 * emission/validation.
 *
 *  - legal target root: a target root is legal when it is the trust root
 *    initialization/safety-write preconditions. An unmet precondition, an
 *    unestablishable identity and a NON-isolated same-common worktree (a lane
 *    / linked worktree of the canonical engineering repo that is NOT the
 *    canonical root's own exact realpath identity) are typed no-write BEFORE
 *    any write (ADR-030 / contracts §9.2 / PO-S11-B-18); the canonical root's
 *    own exact identity is legal when every remaining guard holds.
 *    Root identity is grounded ONLY on existing capabilities — exact Git
 *    toplevel resolution (`resolveExactGitToplevel`), the existing
 *    initialization capability (`isMesInitialized`), and worktree/lane
 *    identity semantics (`sameGitCommonRepository`) — never on a `.proofloop`
 *    existence proxy and never on a new credential/receipt/durable
 *    authorization artifact.
 *
 *  - engine-derived publication provenance: the controlled-purpose
 *    commit/post-commit entry (git-boundary.ts `commitEvidencePurpose`)
 *    EMITS a deterministic provenance record derived from engine facts
 *    (purpose + pinned pre-commit head + commit sha + exact committed set).
 *    The caller cannot choose it — it is never a request field. The admission
 *    predicate accepts exactly that provenance, re-verified against the
 *    actual Git facts of the unit's commit, and rejects a plain Git commit /
 *    schema-readable file whose provenance is missing or does not match the
 *    engine-derived record (caller self-attested fields can never substitute).
 *
 * The Framework owner's admission closed declaration is compared with this
 * module's public export surface + typed error codes by S11-B-T12
 * (PO-S11-B-18b).
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { readGitHead, resolveExactGitToplevel, sameGitCommonRepository } from '../git-source';
import { isMesInitialized } from '../mes/bootstrap';
import { isNonEmptyString } from '../mes/semantic-event-common';

/** Closed evidence purposes the engine may emit publication provenance for (mirror of git-boundary `EVIDENCE_PURPOSES`, asserted equal in tests). */
export const SOURCE_ADMISSION_PURPOSES = ['evidence-publish'] as const;
export type SourceAdmissionPurpose = (typeof SOURCE_ADMISSION_PURPOSES)[number];

/** Closed typed error-code set for source admission (owner machine block compares against this set at S11-B-T12). */
export const SOURCE_ADMISSION_ERROR_CODES = [
  'ADMISSION.REQUEST_INVALID',
  'ADMISSION.ROOT_UNIDENTIFIABLE',
  'ADMISSION.ROOT_CANONICAL',
  'ADMISSION.ROOT_UNINITIALIZED',
  'ADMISSION.PROVENANCE_MISSING',
  'ADMISSION.PROVENANCE_MISMATCH',
] as const;
export type SourceAdmissionErrorCode = (typeof SOURCE_ADMISSION_ERROR_CODES)[number];

export class SourceAdmissionError extends Error {
  public readonly code: SourceAdmissionErrorCode;

  constructor(code: SourceAdmissionErrorCode, message: string) {
    super(message);
    this.name = 'SourceAdmissionError';
    this.code = code;
  }
}

const SHA1_RE = /^[a-f0-9]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

function fail(code: SourceAdmissionErrorCode, message: string): never {
  throw new SourceAdmissionError(code, message);
}

/** Root-relative controlled path shape (no absolute, no escape, no control chars). */
function assertRelativeShape(value: unknown, label: string): string {
  if (!isNonEmptyString(value) || CONTROL_CHARS_RE.test(value)) {
    fail('ADMISSION.REQUEST_INVALID', `${label} must be a non-empty root-relative path without control characters`);
  }
  if (value.startsWith('/') || value.includes('\\')) {
    fail('ADMISSION.REQUEST_INVALID', `${label} must be a root-relative path: ${JSON.stringify(value)}`);
  }
  const segments = value.split('/');
  if (segments.some((segment) => segment === '..' || segment === '.' || segment.length === 0)) {
    fail('ADMISSION.REQUEST_INVALID', `${label} must be a canonical root-relative path: ${JSON.stringify(value)}`);
  }
  return value;
}

/**
 * Engine-derived publication provenance: purpose + the PINNED pre-commit head
 * + the commit sha + the exact committed changed set. All fields come from
 * the controlled-purpose entry's own engine facts; the caller never chooses
 * them. The record is deterministic and re-derivable from the actual Git
 * commit, which is what the admission predicate verifies.
 */
export interface EnginePublicationProvenance {
  readonly purpose: SourceAdmissionPurpose;
  readonly pre_commit_head: string;
  readonly commit_sha: string;
  readonly changed_files: readonly string[];
}

/** Pure emission derivation: validate the closed shape and return the frozen engine-derived record. */
export function deriveEnginePublicationProvenance(input: {
  readonly purpose: string;
  readonly pre_commit_head: string;
  readonly commit_sha: string;
  readonly changed_files: readonly string[];
}): EnginePublicationProvenance {
  if (typeof input !== 'object' || input === null) {
    fail('ADMISSION.REQUEST_INVALID', 'engine publication provenance must be an object');
  }
  if (typeof input.purpose !== 'string' || !(SOURCE_ADMISSION_PURPOSES as readonly string[]).includes(input.purpose)) {
    fail('ADMISSION.REQUEST_INVALID', `provenance purpose must be one of ${SOURCE_ADMISSION_PURPOSES.join('|')}, received ${JSON.stringify(input.purpose)}`);
  }
  if (!SHA1_RE.test(input.pre_commit_head)) {
    fail('ADMISSION.REQUEST_INVALID', `provenance pre_commit_head must be a 40-char lowercase hex SHA, received ${JSON.stringify(input.pre_commit_head)}`);
  }
  if (!SHA1_RE.test(input.commit_sha)) {
    fail('ADMISSION.REQUEST_INVALID', `provenance commit_sha must be a 40-char lowercase hex SHA, received ${JSON.stringify(input.commit_sha)}`);
  }
  if (!Array.isArray(input.changed_files) || input.changed_files.length === 0) {
    fail('ADMISSION.REQUEST_INVALID', 'provenance changed_files must be a non-empty array of root-relative paths');
  }
  const changed = input.changed_files.map((value, index) => assertRelativeShape(value, `changed_files[${index}]`));
  return {
    purpose: input.purpose as SourceAdmissionPurpose,
    pre_commit_head: input.pre_commit_head,
    commit_sha: input.commit_sha,
    changed_files: [...changed].sort(),
  };
}

/**
 * Legal target root determination (grounded on existing capabilities only):
 *  - identity: the root IS the exact Git toplevel of its worktree
 *    (`resolveExactGitToplevel`) — a non-Git directory, a subdirectory of a
 *    worktree or an unresolvable path means the identity cannot be
 *    established → typed no-write;
 *  - safe-write basis: a resolvable HEAD (`readGitHead`) — an unborn
 *    repository has no committed identity to pin → typed no-write;
 *  - not a same-common impostor: a root that is NOT the canonical root itself
 *    (realpath-identical) AND shares the canonical root's Git common
 *    repository (a lane / linked worktree of the canonical engineering repo
 *    is not an isolated target root, contracts §9.2 / ADR-030) → typed
 *    no-write; the canonical root's own exact identity is legal;
 *    root, contracts §9.2 / ADR-030) → typed no-write;
 *  - mechanism initialization / safety-write precondition: the existing
 *    initialization capability (`isMesInitialized`) must hold at the root →
 *    typed no-write when unmet.
 *
 * Never a `.proofloop` existence proxy; never a new credential/receipt/
 * durable authorization artifact. Returns the resolved exact git root when
 * the target root is legal.
 */
export function assertLegalTargetRoot(targetRoot: string, canonicalRoot: string): { readonly git_root: string } {
  if (!isNonEmptyString(targetRoot)) fail('ADMISSION.REQUEST_INVALID', 'target root must be a non-empty path');
  // S53-A-T01 / PO-S53-A-01: the canonical root side is a LOCATOR value supplied
  // by the flow/Host context. Its refusals name that locator value explicitly so
  // an illegal locator (empty / non-toplevel / unresolvable) is never readable as
  // a target-root identity failure. Message layer only: the closed code set and
  // every judgment stay byte-identical.
  if (!isNonEmptyString(canonicalRoot)) {
    fail('ADMISSION.REQUEST_INVALID', 'the supplied canonical root locator value must be a non-empty path');
  }

  // (1) identity: exact Git toplevel.
  let gitRoot: string;
  try {
    gitRoot = resolveExactGitToplevel(targetRoot);
  } catch {
    fail('ADMISSION.ROOT_UNIDENTIFIABLE', `target root identity cannot be established (not the exact Git toplevel of a worktree): ${targetRoot}`);
  }
  // (2) safe-write basis: resolvable HEAD.
  try {
    readGitHead(gitRoot);
  } catch {
    fail('ADMISSION.ROOT_UNINITIALIZED', `target root has no resolvable HEAD (unborn repository — no safe write basis): ${gitRoot}`);
  }
  // (3) canonical engineering root identity / isolation. S28 ③: the
  // canonical root ITSELF (or a realpath alias of it) is the legal EXACT
  // identity — being the canonical root is no longer a denial. A DIFFERENT
  // realpath that shares the canonical root's Git common repository (a lane
  // / linked worktree of the canonical engineering repo) is still refused as
  // a non-isolated target root (contracts §9.2 / ADR-030).
  let canonicalGitRoot: string;
  try {
    canonicalGitRoot = resolveExactGitToplevel(canonicalRoot);
  } catch {
    fail('ADMISSION.REQUEST_INVALID', `the supplied canonical root locator value is not the exact Git toplevel of a worktree: ${canonicalRoot}`);
  }
  let targetReal: string;
  let canonicalReal: string;
  try {
    targetReal = fs.realpathSync(gitRoot);
    canonicalReal = fs.realpathSync(canonicalGitRoot);
  } catch {
    fail('ADMISSION.ROOT_UNIDENTIFIABLE', `cannot resolve realpaths for the target root / the supplied canonical root locator value: ${gitRoot} / ${canonicalGitRoot}`);
  }
  if (targetReal !== canonicalReal && sameGitCommonRepository(gitRoot, canonicalGitRoot)) {
    fail('ADMISSION.ROOT_CANONICAL', `target root is not the canonical root itself but shares the canonical root's Git common repository (a lane/worktree of the canonical engineering repo is not an isolated target root): ${gitRoot}`);
  }
  // (4) mechanism initialization / safety-write precondition.
  let initialized = false;
  try {
    initialized = isMesInitialized(gitRoot);
  } catch {
    initialized = false;
  }
  if (!initialized) {
    fail('ADMISSION.ROOT_UNINITIALIZED', `target root does not satisfy the mechanism initialization/safe-write precondition: ${gitRoot}`);
  }
  return { git_root: gitRoot };
}

/** One exact unit ref the admission predicate validates (commit + root-relative path + content SHA-256). */
export interface AdmissionUnitRef {
  readonly commit: string;
  readonly path: string;
  readonly sha256: string;
}

function gitParentOf(root: string, commit: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--verify', '--quiet', `${commit}^`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    fail('ADMISSION.PROVENANCE_MISMATCH', `cannot resolve the parent commit of ${commit} at ${root} (a controlled publication always pins a pre-commit head)`);
  }
}

function changedFilesOf(root: string, commit: string): string[] {
  try {
    const output = execFileSync('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', '--no-renames', commit, '--'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return output.split('\u0000').filter((value) => value.length > 0).sort();
  } catch {
    fail('ADMISSION.PROVENANCE_MISMATCH', `cannot read the changed-file set of commit ${commit} at ${root}`);
  }
}

function blobSha256Of(root: string, commit: string, relative: string): string {
  let blob: Buffer;
  try {
    blob = execFileSync('git', ['cat-file', '-p', `${commit}:${relative}`], {
      cwd: root,
      encoding: 'buffer',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    fail('ADMISSION.PROVENANCE_MISMATCH', `cannot read the unit blob ${commit}:${relative} at ${root}`);
  }
  return createHash('sha256').update(blob).digest('hex');
}

/**
 * Admission predicate (PO-S11-B-18): accepts a unit whose provenance is the
 * ENGINE-DERIVED publication provenance for its actual commit, on a legal
 * target root; rejects (typed no-write) a plain Git commit / schema-readable
 * file whose provenance is missing or does not match the actual Git facts.
 *
 * The predicate re-derives the engine facts from Git and requires exact
 * equality with the supplied provenance — caller self-attested fields can
 * never substitute the engine-derived record.
 */
export function assertAdmittedPublicationProvenance(
  root: string,
  canonicalRoot: string,
  ref: AdmissionUnitRef,
  provenance: unknown,
): EnginePublicationProvenance {
  const legal = assertLegalTargetRoot(root, canonicalRoot);
  // Closed ref shape.
  if (typeof ref !== 'object' || ref === null) fail('ADMISSION.REQUEST_INVALID', 'unit ref must be an object');
  const refRecord = ref as unknown as Record<string, unknown>;
  const refKeys = ['commit', 'path', 'sha256'];
  for (const key of Object.keys(refRecord)) {
    if (!refKeys.includes(key)) fail('ADMISSION.REQUEST_INVALID', `unknown unit ref field ${JSON.stringify(key)}`);
  }
  if (!SHA1_RE.test(ref.commit)) fail('ADMISSION.REQUEST_INVALID', `unit ref commit must be a 40-char lowercase hex SHA, received ${JSON.stringify(ref.commit)}`);
  const relativePath = assertRelativeShape(ref.path, 'unit ref path');
  if (!SHA256_RE.test(ref.sha256)) fail('ADMISSION.REQUEST_INVALID', `unit ref sha256 must be a 64-char lowercase hex SHA-256, received ${JSON.stringify(ref.sha256)}`);

  // Engine-derived provenance is REQUIRED: a plain Git commit emits none.
  if (provenance === undefined || provenance === null) {
    fail('ADMISSION.PROVENANCE_MISSING', 'no engine-derived publication provenance supplied — a plain Git commit / schema-readable file is never admitted');
  }
  const verified = deriveEnginePublicationProvenance(provenance as { purpose: string; pre_commit_head: string; commit_sha: string; changed_files: readonly string[] });
  if (verified.commit_sha !== ref.commit) {
    fail('ADMISSION.PROVENANCE_MISMATCH', `provenance commit_sha ${verified.commit_sha} does not match the unit ref commit ${ref.commit}`);
  }
  if (!verified.changed_files.includes(relativePath)) {
    fail('ADMISSION.PROVENANCE_MISMATCH', `unit path ${relativePath} is not among the publication changed files`);
  }
  // Re-derive the engine facts from Git and require exact equality.
  const gitRoot = legal.git_root;
  const parent = gitParentOf(gitRoot, verified.commit_sha);
  if (parent !== verified.pre_commit_head) {
    fail('ADMISSION.PROVENANCE_MISMATCH', `provenance pre_commit_head ${verified.pre_commit_head} does not match the actual parent commit ${parent}`);
  }
  const actualChanged = changedFilesOf(gitRoot, verified.commit_sha);
  if (
    actualChanged.length !== verified.changed_files.length ||
    actualChanged.some((value, index) => value !== verified.changed_files[index])
  ) {
    fail('ADMISSION.PROVENANCE_MISMATCH', `provenance changed_files do not match the actual committed set of ${verified.commit_sha}`);
  }
  const actualDigest = blobSha256Of(gitRoot, verified.commit_sha, relativePath);
  if (actualDigest !== ref.sha256) {
    fail('ADMISSION.PROVENANCE_MISMATCH', `unit ref sha256 does not match the committed blob content at ${verified.commit_sha}:${relativePath}`);
  }
  return verified;
}
