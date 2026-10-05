/**
 * @proofloop/runtime — successor barrier / dependency-ready task selection
 * (S03-B-T03).
 *
 * Pure predicate/selection seam per contracts.md §4.3 / §5.1 / E2E-19: given
 * the durable task/result facts (consumed read-side through the existing
 * `MesSnapshotStore.read` output) plus the accepted Thin Plan's STABLE task
 * order of the current slice AND a closed CURRENT accepted Plan/work/Git
 * binding input (S03-STAGE-REVIEW-F001), return the FIRST task that is
 * simultaneously incomplete, whose every dependency is reliably satisfied (a
 * producer's own accepted outcome, or an accepted-Plan `EXISTING_SEAM`) AND
 * actually available in the consumer execution basis, and whose binding/scope
 * is current (empty list when no candidate exists). An `EXISTING_SEAM` Task is
 * a satisfied obligation, never a candidate for a new implementation start.
 *
 * This module is the ONE dependency-satisfaction owner (`execute.task.start`
 * and `execute.lane.start` both consume it — no second weaker rule):
 *
 *   - a predecessor is "durably accepted" exactly when a durable `result` fact
 *     exists for that task (NORMAL result facts are only written for ACCEPTED
 *     results — the acceptance barrier writes the fact before the ACK) OR a
 *     durable `task` fact with task_status TASK_COMPLETE exists for it (TASK
 *     COMPLETE only becomes durable after Brain ACCEPTED + durable write).
 *     TASK_RESULT_SUBMITTED / IN_PROGRESS / PLANNED task facts never count:
 *     a submitted-but-not-accepted predecessor blocks every successor (fail
 *     closed, §4.3: 任何 predecessor 未被 durable 接纳时 successor 不得启动);
 *   - (Framework Maintenance C2 ①) the barrier REQUIRES a closed CURRENT
 *     accepted Plan/work/Git binding input; durable outcomes are indexed by
 *     their OWN producer provenance and CLASSIFIED against the current accepted
 *     Plan — an exact current-generation match is valid, an OLDER generation is
 *     decided by the ONE impact owner (`classifySliceProofImpact` over the RAW
 *     `replanImpact` input) as carry / invalidate, and an undecidable one stays
 *     explicitly `unknown` (typed fail-closed, never an automatic redo);
 *   - producer provenance replaces consumer-identity filtering (§2.0 / §4.3,
 *     E2E-35/37): every indexed fact must carry the PRODUCER's own canonical
 *     Work identity + Git basis, self-consistent with the fact's own scope. An
 *     old Work attempt / generation that is no longer the tip keeps its real
 *     outcome, and a cross-slice producer is never matched against the
 *     consumer's work identity;
 *   - (Framework Maintenance C2 ② counterexample closure) availability is proved
 *     from the producer's ACTUAL OUTPUT against the ACTUAL consumer Git reality,
 *     never from a Git-basis string identity: a same-lane proof re-reads the REAL
 *     canonical lane worktree — the path must be a real Git worktree of the SAME
 *     common repository (a FOREIGN clone / nested repo placed at the canonical
 *     lane path is rejected even at a matching HEAD), its ACTUAL checked-out HEAD
 *     must equal the claimed basis, and every recorded output file must match its
 *     Runtime-observed `changed_file_digests` anchor (symlink-safe): a recorded
 *     path must be PHYSICALLY present with bytes hashing to the anchor, while a
 *     recorded `null` DELETION must be ABSENT (overwritten / dirty-reverted / a
 *     re-created deletion / a legacy path-only record is never available). A cross-lane
 *     predecessor is available only when the
 *     producer Slice's DURABLE published output (`candidate` / `integration`
 *     Git fact that passes the FULL closed envelope validation: output
 *     `commit_sha` + `changed_files`) BOTH carries the SAME producer Work/Plan
 *     generation as the Task's own accepted outcome AND is CONTAINED in the
 *     consumer basis, AND the producer Task's OWN recorded output files match
 *     their `changed_file_digests` anchors at the output commit and at the
 *     consumer basis head (a recorded `null` deletion must be absent in both;
 *     only when the task recorded no output files does the published Slice
 *     `changed_files` set stand in, still provenance-tied) —
 *     a later overwrite / a re-created deletion never proves availability, while an
 *     unrelated change or legitimate deletion of a file this dependency did not
 *     produce is never a substantive impact. Availability is READ from the
 *     basis — never a caller boolean, HEAD string or reuse license; an
 *     unprovable relation leaves the successor blocked;
 *   - (Framework Maintenance Finding 1) an EXPLICITLY recorded (empty) output
 *     set on a durable accepted `result` fact satisfies a same-lane OR
 *     cross-lane dependency on the reliable acceptance itself — AFTER the
 *     consumer action environment is still proven (for a same-lane consumer the
 *     canonical lane worktree is a REAL Git worktree of the same common
 *     repository whose ACTUAL checked-out HEAD equals the claimed basis; a
 *     cross-lane consumer proves the SAME on its OWN canonical lane worktree —
 *     no published Slice output is required or fabricated and the producer's
 *     old worktree may be gone after a real cleanup): an empty file set only
 *     skips the per-file content hash, never the authoritative basis proof
 *     (BLOCKER A closure). A legacy record that never recorded its output set
 *     and a bare TASK_COMPLETE task fact never satisfy (fail closed / unproven
 *     — missing output evidence is never a zero-file grant); a real file
 *     output is still verified against its Runtime-observed content anchor and
 *     the actual consumer reality;
 *   - an accepted-Plan `EXISTING_SEAM` is available only when EVERY
 *     root-bound machine seam ref is re-readable at the consumer basis — the
 *     ref's anchor must actually be DEFINED inside the blob (an explicit entity
 *     marker / anchor / heading / definition row; a bare `cat-file -e` that
 *     ignored the anchor, and a substring hit on an ordinary mention, were both
 *     counterexamples);
 *   - an `EXISTING_SEAM` Task is a satisfied obligation, never a candidate for
 *     a new implementation start;
 *   - a missing or malformed binding input, a non-canonical / foreign binding
 *     work identity, malformed durable entries and malformed obligation
 *     classifications produce the typed `SuccessorBarrierError` (fail closed).
 *
 * Selection is deterministic: replay / recovery recomputes the identical
 * result from the same durable facts + task order. The seam produces no
 * next-task directive: the returned list is the pure selection input that
 * Brain 按 Execute Flow Contract（`.agents/contracts/brain/execute.md`）consumes per Step — Brain selects the
 * current dependency-ready Task and only projects that Task's JIT input to the
 * same Worker, which never selects or reorders a successor and never receives a
 * future Task body. Task-order changes are S03-F territory; the replan impact
 * classification consumed here is the ONE shared owner (`classifySliceProofImpact`),
 * never a second classifier.
 *
 * The seam is read-only: it never writes the store and never consults hidden
 * session / conversation / credential chains (fail closed on malformed input
 * via `SuccessorBarrierError`).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MES_SLICE_ID_RE, MES_TASK_ID_RE } from '../mes/types';
import type { MesFactEnvelope } from '../mes/types';
import { isExecuteResult, validateMesFactEnvelope } from '../mes/validate';
import { isCanonicalRootRelativeRef } from '../mes/binding';
import { MES_LANE_WORK_ID_RE } from './lane';
import {
  classifySliceProofImpact,
  type ClassifySliceProofImpactInput,
} from './slice-proof-binding';
import { sameGitCommonRepository } from '../git-source';
import { canonicalPathWithinRoot, isWithinRoot } from '../path-guard';

/** One stable task-order entry projected from the accepted Thin Plan. */
export interface SliceTaskOrderEntry {
  /** Canonical task id of the current slice (e.g. `S03-B-T01`). */
  readonly taskId: string;
  /** Canonical dependency task ids in accepted-plan order (may cross slices). */
  readonly dependsOnTaskIds: readonly string[];
}

/**
 * Closed Task-level obligation classification of the accepted Plan
 * (`tech-spec/contracts.md` §4.1 / §4.1.1). The successor barrier consumes the
 * accepted-Plan classification the reader reconstructs — it never re-derives
 * business requirements.
 */
export type PlanTaskObligationState = 'IMPLEMENTATION_MISSING' | 'EXISTING_SEAM';

/**
 * Retained per-Task obligation classification + machine-verifiable seam refs.
 * An `EXISTING_SEAM` obligation is satisfied by the current code reality (no
 * implementation Work/Task/Result history), so it satisfies a dependency once
 * its seam is actually available in the consumer execution basis.
 */
export interface PlanTaskObligationInput {
  readonly obligation_state: PlanTaskObligationState;
  readonly verification_refs: readonly string[];
}

/**
 * Closed CURRENT accepted Plan / lane work / lane Git binding the barrier
 * indexes durable facts against (S03-STAGE-REVIEW-F001 residuals). The lane
 * executing under the current accepted Plan always knows its work identity
 * and Git basis. This closed binding is what a durable outcome's own generation
 * is classified AGAINST; each durable
 * producer fact is indexed by its OWN producer provenance, never by the
 * consumer's work identity.
 *
 * The input is TRULY CLOSED (residual closure): only these exact top-level
 * fields are accepted (unknown fields → typed SuccessorBarrierError), the
 * git_basis carries exactly head / branch / worktree, `accepted_plan_ref`
 * must be a canonical root-relative Plan ref, `work_id` a canonical MES lane
 * work identity (grammar owned by lane.ts) whose embedded stage/slice must
 * equal the barrier input sliceId (its own stage prefix) — a canonical-but-
 * foreign work identity fails closed before indexing; `head` a 40-hex SHA,
 * `branch` a
 * non-empty branch name and `worktree` a canonical root-relative path that
 * is NOT the reserved `.git` / `.proofloop` directory itself.
 */
export interface SuccessorBarrierBindingInput {
  /** Exact accepted Plan ref (e.g. `delivery/stages/S03/plan.md`). */
  readonly accepted_plan_ref: string;
  /** Exact accepted Plan digest of the caller's current binding. */
  readonly plan_digest: string;
  /** MES work identity of the current (consumer) lane. */
  readonly work_id: string;
  /** Full Git basis of the current lane (head / branch / worktree). */
  readonly git_basis: {
    readonly head: string;
    readonly branch: string;
    readonly worktree: string;
  };
}

/** Input to the successor barrier. */
export interface SuccessorBarrierInput {
  /** Canonical slice id of the lane (e.g. `S03-B`). */
  readonly sliceId: string;
  /** Stable accepted-Thin-Plan task order of the current slice. */
  readonly taskOrder: readonly SliceTaskOrderEntry[];
  /** Durable facts from MesSnapshotStore.read() (never written here). */
  readonly durableFacts: readonly MesFactEnvelope[];
  /** Closed CURRENT accepted Plan/work/Git binding (REQUIRED). */
  readonly binding: SuccessorBarrierBindingInput;
  /**
   * Accepted-Plan per-Task obligation classification, keyed by canonical task
   * id (may cross the current slice). Absent → every Task is treated as
   * `IMPLEMENTATION_MISSING` (retained legacy default). An `EXISTING_SEAM`
   * Task satisfies dependencies through its re-readable seam and is never a
   * candidate for a new implementation start.
   */
  readonly taskObligations?: Readonly<Record<string, PlanTaskObligationInput>>;
  /**
   * Canonical project root used to READ the consumer execution basis while
   * proving availability (§4.3: 已接纳 outcome / `EXISTING_SEAM` 必须在
   * consumer 工作区实际可用). A dependency whose availability cannot be
   * proven from a re-readable basis is never satisfied (fail closed); a
   * caller-supplied boolean is never accepted as proof.
   */
  readonly gitRoot?: string;
  /**
   * (Framework Maintenance C2 ①) RAW reliable-impact input for an OLDER
   * accepted-Plan generation: the previous/candidate accepted-Plan projections
   * + reliable accepted outcomes. The barrier re-closes it against its OWN
   * current binding and delegates the carry/invalidate decision to the ONE
   * classification owner (`classifySliceProofImpact`) — never a caller boolean /
   * carry-list / reuse credential. Absent while an older-generation accepted
   * outcome is consumed → that outcome is `unknown` and fails closed, never an
   * automatic redo.
   */
  readonly replanImpact?: ClassifySliceProofImpactInput;
}

/**
 * Input of the ONE dependency-availability oracle exported for the other
 * Execute seam (`execute.lane.start`'s `authorized_execution_basis` citation
 * check): the same rule that decides `execute.task.start`'s stable order.
 */
export interface DependencyAvailabilityInput {
  /** Canonical dependency Task id being consumed. */
  readonly dependencyTaskId: string;
  /** Durable facts from MesSnapshotStore.read() (read-only). */
  readonly durableFacts: readonly MesFactEnvelope[];
  /** Exact accepted Plan ref of the current generation. */
  readonly acceptedPlanRef: string;
  /** Exact accepted Plan digest of the current generation. */
  readonly planDigest: string;
  /** Consumer execution basis (head + canonical lane worktree identity). */
  readonly consumerBasis: { readonly head: string; readonly worktree: string };
  /** Accepted-Plan obligation classification (may cross the current slice). */
  readonly obligations?: Readonly<Record<string, PlanTaskObligationInput>>;
  /** Canonical project root (READ basis for the availability proof). */
  readonly gitRoot?: string;
  /**
   * (Framework Maintenance C2 ①) RAW reliable-impact input for an OLDER
   * accepted-Plan generation — same ONE classification channel as
   * `SuccessorBarrierInput.replanImpact`.
   */
  readonly replanImpact?: ClassifySliceProofImpactInput;
}

/** Fail-closed typed error for malformed input. */
export class SuccessorBarrierError extends Error {
  public readonly code: 'INVALID_INPUT' = 'INVALID_INPUT';

  constructor(message: string) {
    super(message);
    this.name = 'SuccessorBarrierError';
    Object.setPrototypeOf(this, SuccessorBarrierError.prototype);
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function barrierFail(message: string): never {
  throw new SuccessorBarrierError(message);
}

const BINDING_TOP_LEVEL_FIELDS = new Set(['accepted_plan_ref', 'plan_digest', 'work_id', 'git_basis']);
const BINDING_GIT_BASIS_FIELDS = new Set(['head', 'branch', 'worktree']);

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}

/**
 * Canonical, non-reserved root-relative worktree: `.` (repo root) or a
 * clean relative path that is never the reserved `.git` / `.proofloop`
 * directory itself (their subpaths — e.g. real lane worktrees under
 * `.proofloop/worktrees/...` — remain legal).
 */
function isCanonicalWorktreePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || hasControlCharacter(value)) return false;
  if (value === '.') return true;
  if (!isCanonicalRootRelativeRef(value)) return false;
  return value !== '.git' && value !== '.proofloop';
}

/**
 * Read one blob's exact bytes at ONE Git basis (readable content, never the
 * current worktree file when the basis differs). Any git failure means the
 * content is unreadable at that basis.
 */
function readBlobAtBasis(gitRoot: string, head: string, pathPart: string): string | undefined {
  try {
    return execFileSync('git', ['cat-file', 'blob', `${head}:${pathPart}`], {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return undefined;
  }
}

/** The 40-hex blob object id of one path at one Git basis, or undefined. */
function blobObjectIdAtBasis(gitRoot: string, head: string, pathPart: string): string | undefined {
  try {
    const out = execFileSync('git', ['rev-parse', '--verify', '--quiet', `${head}:${pathPart}`], {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    return /^[0-9a-f]{40}$/.test(out) ? out : undefined;
  } catch {
    return undefined;
  }
}

/** Escape a literal string for safe embedding in a RegExp. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The explicit Authority entity marker
 * `<!-- proofloop:entity id="<id>" kind="<kind>" -->`
 * (`.agents/contracts/brain/authority-entity-markers.md`: the marker must
 * DIRECTLY belong to its declared entity — a heading, table row or full-text
 * search is never a substitute).
 */
function hasEntityMarkerDefinition(blob: string, id: string): boolean {
  return new RegExp(
    `<!--\\s*proofloop:entity\\s+id="${escapeRegExp(id)}"\\s+kind="[a-z_]+"\\s*-->`,
  ).test(blob);
}

/** An explicit HTML/Markdown anchor definition (`<a name="x">` / `<a id="x">`). */
function hasExplicitAnchorDefinition(blob: string, anchor: string): boolean {
  return new RegExp(`<a\\s+[^>]*\\b(?:name|id)=["']${escapeRegExp(anchor)}["']`, 'i').test(blob);
}

/**
 * A code-symbol DEFINITION of the anchor: a declaration line introducing the
 * identifier (`export const foo =`, `function foo(`, `class foo`, `def foo(`, …).
 * A bare symbol mention (comment, import, call site) is never a definition.
 */
function hasCodeDefinition(blob: string, anchor: string): boolean {
  const name = escapeRegExp(anchor);
  const declaration = new RegExp(
    `(?:^|[^A-Za-z0-9_$])(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?` +
      `(?:function|class|interface|type|enum|const|let|var|def|fn|struct|trait|impl|record)\\s+${name}(?![A-Za-z0-9_$])`,
    'm',
  );
  return declaration.test(blob);
}

/**
 * Mechanical DEFINITION resolution (no command execution, no arbitrary oracle
 * interpreter): an anchor is readable exactly when the blob holds a DEFINITION
 * of it — never a mere body mention.
 *
 *   - `#/entities/<id>`: the canonical Authority entity ref resolves ONLY
 *     through its explicit entity marker (see `hasEntityMarkerDefinition`);
 *   - any id-bearing anchor: an explicit `<a name=...>` / `<a id=...>`
 *     definition or the entity marker with that exact id;
 *   - a section anchor: a Markdown heading whose slug equals the anchor or
 *     continues it (`### 4.3 ...` for `#4.3`), or a table row whose FIRST cell
 *     is exactly the anchor (`| E2E-23 | ... |` — the acceptance-item
 *     definition shape);
 *   - a code-symbol anchor: a declaration line introducing the identifier
 *     (`export const existing_seam_anchor =`, `export function foo(`, …) —
 *     a comment / import / call-site mention is never a definition.
 *
 * (Framework Maintenance C2 counterexample closure: a bare `git cat-file -e`
 * that ignored the anchor, and a `blob.includes(tail)` substring hit that
 * counted an ordinary mention as an entity definition, are both NOT
 * readable-seam proofs.)
 */
function anchorResolvesInBlob(blob: string, anchor: string): boolean {
  if (anchor.length === 0) return true; // bare `path#` reads as the whole file
  const segments = anchor.split('/');
  const tail = segments[segments.length - 1];
  if (tail.length === 0) return false;
  // An explicit entity marker / HTML anchor DEFINITION always resolves.
  if (hasEntityMarkerDefinition(blob, tail) || hasExplicitAnchorDefinition(blob, tail)) return true;
  // A canonical entity ref (`#/entities/<id>`) has NO other resolution: a plain
  // mention of `<id>` anywhere in the blob is not the entity definition.
  if (segments.length >= 2 && segments[segments.length - 2] === 'entities') return false;
  const wanted = anchor.toLowerCase();
  const wantedTail = tail.toLowerCase();
  for (const line of blob.split('\n')) {
    const match = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (match === null) continue;
    const slug = match[1]
      .trim()
      .toLowerCase()
      .replace(/[`*_~[\](){}<>.,:;!?'"“”‘’]/g, '')
      .replace(/\s+/g, '-');
    // A numbered / term section heading defines the anchor when its leading
    // token IS the anchor (`### 4.3 ...` for `#4.3`); the slug compare stays
    // for slug-style anchors (`# Present Anchor` for `#Present-Anchor`).
    const headingToken = match[1].trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    if (headingToken === wantedTail) return true;
    if (slug === wanted || slug === wantedTail || slug.startsWith(`${wantedTail}-`)) return true;
  }
  // A code-symbol declaration DEFINITION (`export const existing_seam_anchor =`,
  // `export function resolveCurrentCycle(`, …).
  if (hasCodeDefinition(blob, tail)) return true;
  // A definition row whose FIRST cell is exactly the anchor.
  return new RegExp(`^\\s*\\|\\s*${escapeRegExp(tail)}\\s*\\|`, 'm').test(blob);
}

/**
 * Whether one root-bound ref (a path, or `path#anchor`) is actually readable
 * at ONE exact Git basis (contracts.md §4.3 / §4.1.1). The consumer execution
 * basis is read with the read-only `git cat-file` pattern — never the current
 * worktree file when the basis differs — and a bare-path ref only needs to
 * exist, while an anchored ref must additionally resolve its anchor inside the
 * blob. Any git failure means the ref is NOT proven readable (fail closed,
 * never a caller boolean).
 */
function isRefReadableAtBasis(gitRoot: string, head: string, ref: string): boolean {
  const hash = ref.indexOf('#');
  const pathPart = hash === -1 ? ref : ref.slice(0, hash);
  if (pathPart.length === 0) return false;
  if (hash === -1) {
    try {
      execFileSync('git', ['cat-file', '-e', `${head}:${pathPart}`], {
        cwd: gitRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return true;
    } catch {
      return false;
    }
  }
  const blob = readBlobAtBasis(gitRoot, head, pathPart);
  if (blob === undefined) return false;
  return anchorResolvesInBlob(blob, ref.slice(hash + 1));
}

/**
 * Whether the published output commit `ancestor` is contained in the consumer
 * execution basis `descendant` (equal or a real ancestor). A reliable accepted
 * outcome published as a Git commit is available in the consumer basis exactly
 * when the consumer basis contains it; an unprovable relation fails closed.
 */
function isCommitContained(gitRoot: string, ancestor: string, descendant: string): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], {
      cwd: gitRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether one produced path is present AND UNCHANGED in the consumer basis
 * relative to the producer's published output commit: the blob at the output
 * commit and at the consumer basis head must be the same Git object. A deleted
 * output (`cat-file` fails) and a later-modified output (different blob object)
 * NEVER prove availability.
 */
function isProducedPathUnchanged(
  gitRoot: string,
  outputCommit: string,
  consumerHead: string,
  pathPart: string,
): boolean {
  const produced = blobObjectIdAtBasis(gitRoot, outputCommit, pathPart);
  if (produced === undefined) return false;
  const consumed = blobObjectIdAtBasis(gitRoot, consumerHead, pathPart);
  return consumed !== undefined && consumed === produced;
}

/** One blob's exact BYTES at one Git basis, or `undefined` (binary-safe). */
function readBlobBufferAtBasis(gitRoot: string, head: string, pathPart: string): Buffer | undefined {
  try {
    return execFileSync('git', ['cat-file', 'blob', `${head}:${pathPart}`], {
      cwd: gitRoot,
      encoding: 'buffer',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return undefined;
  }
}

/**
 * (Framework Maintenance C2 ② / ④) Whether one produced path is available at the
 * consumer basis through the producer's published output commit, verified against
 * the Runtime-observed CONTENT anchor:
 *
 *   - `expectedDigest === null` is a Runtime-observed legal DELETION: the path must
 *     be ABSENT both at the published output commit AND at the consumer basis
 *     (a still-present / later-restored file never proves the deletion outcome);
 *   - otherwise the blob must be IDENTICAL at the output commit and at the
 *     consumer basis (containment, not a divergent overwrite) AND the blob bytes at
 *     the output commit must hash to the recorded digest — a later attempt /
 *     candidate that overwrote the file with different content never proves the
 *     old producer's output, even when the consumer basis contains that overwrite.
 */
function isProducedPathContentUnchanged(
  gitRoot: string,
  outputCommit: string,
  consumerHead: string,
  pathPart: string,
  expectedDigest: string | null,
): boolean {
  const produced = blobObjectIdAtBasis(gitRoot, outputCommit, pathPart);
  const consumed = blobObjectIdAtBasis(gitRoot, consumerHead, pathPart);
  if (expectedDigest === null) {
    return produced === undefined && consumed === undefined;
  }
  if (produced === undefined || consumed === undefined || produced !== consumed) return false;
  const bytes = readBlobBufferAtBasis(gitRoot, outputCommit, pathPart);
  if (bytes === undefined) return false;
  return createHash('sha256').update(bytes).digest('hex') === expectedDigest;
}

/**
 * (Framework Maintenance C2 ②) The picked published output must be the SAME
 * producer's own Work/Plan generation — never another attempt / candidate of the
 * same Slice. A legacy record / published fact without its own accepted-Plan
 * generation provenance cannot be tied and stays unproven (typed fail-closed,
 * never a silent "output exists" default).
 */
function sameProducerProvenance(record: ReliableAcceptedOutput, output: PublishedSliceOutput): boolean {
  if (record.planRef === undefined || record.planDigest === undefined) return false;
  if (output.planRef === undefined || output.planDigest === undefined) return false;
  return output.planRef === record.planRef && output.planDigest === record.planDigest;
}

/** Closed task statuses that mark a durably ACCEPTED output. */
const DURABLE_ACCEPTED_TASK_STATUS = 'TASK_COMPLETE' as const;

/** One reliable accepted producer outcome indexed from the durable facts. */
interface ReliableAcceptedOutput {
  readonly taskId: string;
  readonly sliceId: string;
  /** The producer's own recorded lane worktree identity (its Git basis). */
  readonly worktree: string | undefined;
  /** The producer's own recorded actual output paths (accepted Result). */
  readonly producedFiles: readonly string[];
  /** The producer fact's OWN accepted-Plan generation (its own provenance). */
  readonly planRef: string | undefined;
  readonly planDigest: string | undefined;
  /**
   * The Runtime-observed CONTENT anchors of `producedFiles` (accepted Result
   * `changed_file_digests`), parallel to `producedFiles`; `undefined` on a
   * legacy fact that recorded paths without content evidence.
   */
  readonly producedFileDigests: readonly (string | null)[] | undefined;
  /**
   * (Framework Maintenance Finding 1) Whether the accepted `result` fact
   * explicitly recorded its (empty) output set — DATA about the accepted
   * output (a PRESENT, empty `changed_files`), not an additional license: a
   * legal zero-file acceptance needs no per-file content proof, though the
   * consumer action environment is still proven before it satisfies. An ABSENT
   * field is a legacy/partial record that stays UNPROVEN for this exemption
   * (the durable old outcome is retained; only its zero-file status cannot be
   * assumed), and a bare TASK_COMPLETE task fact never sets this.
   */
  readonly explicitZeroFileOutput: boolean;
}

/** One Slice's durable PUBLISHED output (candidate / integration Git fact). */
interface PublishedSliceOutput {
  readonly sliceId: string;
  readonly commitSha: string;
  readonly changedFiles: readonly string[];
  /** The published fact's OWN accepted-Plan generation (producer provenance). */
  readonly planRef: string | undefined;
  readonly planDigest: string | undefined;
}

/** Exact match against the CURRENT accepted Plan binding (§2.0 / §4.3). */
function factPlanGeneration(fact: MesFactEnvelope): {
  readonly planRef: string | undefined;
  readonly planDigest: string | undefined;
} {
  const pb = isObject(fact.plan_binding) ? (fact.plan_binding as Record<string, unknown>) : undefined;
  if (pb === undefined || pb.binding_stage !== 'accepted') return { planRef: undefined, planDigest: undefined };
  const planRef = typeof pb.accepted_plan_ref === 'string' ? pb.accepted_plan_ref : undefined;
  const planDigest =
    typeof pb.plan_digest === 'string' && /^[0-9a-f]{64}$/.test(pb.plan_digest) ? pb.plan_digest : undefined;
  return { planRef, planDigest };
}

/**
 * The ONE semantic-impact decision over an OLDER accepted-Plan generation
 * (Framework Maintenance C2 ①; contracts §2.0 / §4.3, E2E-35/38). A durable
 * accepted outcome bound to an older generation is NEVER auto-invalidated by
 * identity alone. The caller supplies the RAW `ClassifySliceProofImpactInput`
 * (previous/candidate accepted-Plan projections + reliable accepted outcomes)
 * and the barrier re-closes it against its OWN current accepted binding before
 * delegating the carry/invalidate decision to the ONE classification owner
 * (`classifySliceProofImpact`) — never a caller carry-list, boolean or reuse
 * credential, and never a second classifier.
 */
interface ImpactCarryIndex {
  readonly previousPlanRef: string;
  readonly previousPlanDigest: string;
  readonly carryTaskIds: ReadonlySet<string>;
  readonly invalidatedTaskIds: ReadonlySet<string>;
}

function resolveImpactCarryIndex(
  raw: unknown,
  context: {
    readonly acceptedPlanRef: string;
    readonly planDigest: string;
    readonly workId?: string;
    readonly gitBasis?: { readonly head: string; readonly branch: string; readonly worktree: string };
    /** Consumer execution basis (head + canonical lane worktree) the RAW impact input is bound to. */
    readonly consumerBasis?: { readonly head: string; readonly worktree: string };
  },
): ImpactCarryIndex {
  if (!isObject(raw)) {
    barrierFail('replanImpact must be a closed ClassifySliceProofImpactInput object');
  }
  const record = raw as unknown as Record<string, unknown>;
  const candidate = isObject(record.candidate) ? (record.candidate as Record<string, unknown>) : undefined;
  const candidatePlanRef = candidate?.plan_ref;
  const candidatePlanDigest = candidate?.plan_digest;
  if (candidatePlanRef !== context.acceptedPlanRef || candidatePlanDigest !== context.planDigest) {
    barrierFail('replanImpact.candidate must be the CURRENT accepted Plan generation (plan_ref + plan_digest) — no-write');
  }
  const previous = isObject(record.previous) ? (record.previous as Record<string, unknown>) : undefined;
  const previousPlanRef = previous?.plan_ref;
  const previousPlanDigest = previous?.plan_digest;
  if (typeof previousPlanRef !== 'string' || typeof previousPlanDigest !== 'string') {
    barrierFail('replanImpact.previous must be a closed previous accepted-Plan projection (plan_ref + plan_digest)');
  }
  const executionBinding = isObject(record.execution_binding) ? (record.execution_binding as Record<string, unknown>) : undefined;
  if (executionBinding === undefined || executionBinding.plan_ref !== context.acceptedPlanRef) {
    barrierFail('replanImpact.execution_binding must name the current accepted Plan ref — no-write');
  }
  if (context.workId !== undefined && executionBinding.work_id !== context.workId) {
    barrierFail('replanImpact.execution_binding.work_id must equal the current lane work identity — no-write');
  }
  if (context.gitBasis !== undefined) {
    const basis = isObject(executionBinding.git_basis) ? (executionBinding.git_basis as Record<string, unknown>) : undefined;
    if (
      basis === undefined ||
      basis.head !== context.gitBasis.head ||
      basis.branch !== context.gitBasis.branch ||
      basis.worktree !== context.gitBasis.worktree
    ) {
      barrierFail('replanImpact.execution_binding.git_basis must equal the current lane Git basis — no-write');
    }
  }
  if (context.consumerBasis !== undefined) {
    const basis = isObject(executionBinding.git_basis) ? (executionBinding.git_basis as Record<string, unknown>) : undefined;
    if (
      basis === undefined ||
      basis.head !== context.consumerBasis.head ||
      basis.worktree !== context.consumerBasis.worktree
    ) {
      barrierFail('replanImpact.execution_binding.git_basis must name the consumer execution basis (head + worktree) — no-write');
    }
  }
  let disposition: ReturnType<typeof classifySliceProofImpact> | undefined;
  try {
    disposition = classifySliceProofImpact(raw as unknown as ClassifySliceProofImpactInput);
  } catch (error) {
    barrierFail(`replanImpact classification failed closed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (disposition === undefined) {
    barrierFail('replanImpact classification produced no disposition');
  }
  return {
    previousPlanRef,
    previousPlanDigest,
    carryTaskIds: new Set(disposition.carry_forward_task_ids),
    invalidatedTaskIds: new Set(disposition.invalidated_task_ids),
  };
}

/**
 * Whether one indexed producer outcome is still valid under the CURRENT
 * accepted Plan (`valid`), was semantically invalidated (`invalid`, it must be
 * redone), or cannot be decided from the supplied impact evidence (`unknown`,
 * fail closed — never an automatic redo, never an automatic carry).
 */
function classifyAcceptedRecord(
  record: ReliableAcceptedOutput,
  acceptedPlanRef: string,
  planDigest: string,
  impact: ImpactCarryIndex | undefined,
): 'valid' | 'invalid' | 'unknown' {
  if (record.planRef === acceptedPlanRef && (record.planDigest ?? undefined) === planDigest) return 'valid';
  if (
    impact !== undefined &&
    record.planRef === impact.previousPlanRef &&
    (record.planDigest ?? undefined) === impact.previousPlanDigest
  ) {
    if (impact.carryTaskIds.has(record.taskId)) return 'valid';
    if (impact.invalidatedTaskIds.has(record.taskId)) return 'invalid';
  }
  return 'unknown';
}

/**
 * Normalize + validate the closed per-Task obligation classification (fail
 * closed on unknown states / non-canonical keys / refs / seam-less seams).
 */
function normalizeObligations(raw: unknown): Record<string, PlanTaskObligationInput> {
  const obligations: Record<string, PlanTaskObligationInput> = {};
  if (raw === undefined) return obligations;
  if (!isObject(raw)) {
    barrierFail('taskObligations must be an object keyed by canonical task id when provided');
  }
  for (const key of Object.keys(raw)) {
    if (!MES_TASK_ID_RE.test(key)) {
      barrierFail(`taskObligations key ${JSON.stringify(key)} is not a canonical task id`);
    }
    const value = raw[key];
    if (!isObject(value)) {
      barrierFail(`taskObligations[${JSON.stringify(key)}] must be a closed {obligation_state, verification_refs} object`);
    }
    const state = value.obligation_state;
    if (state !== 'IMPLEMENTATION_MISSING' && state !== 'EXISTING_SEAM') {
      barrierFail(`taskObligations[${JSON.stringify(key)}].obligation_state ${JSON.stringify(state)} is not the closed IMPLEMENTATION_MISSING | EXISTING_SEAM value`);
    }
    const refs = value.verification_refs;
    if (!Array.isArray(refs) || refs.some((ref) => typeof ref !== 'string' || !isCanonicalRootRelativeRef(ref))) {
      barrierFail(`taskObligations[${JSON.stringify(key)}].verification_refs must be an array of canonical root-bound refs`);
    }
    if (state === 'EXISTING_SEAM' && refs.length === 0) {
      barrierFail(`taskObligations[${JSON.stringify(key)}] is EXISTING_SEAM without a non-empty machine-verifiable seam — never a dependency-ready grant`);
    }
    obligations[key] = { obligation_state: state as PlanTaskObligationState, verification_refs: [...(refs as string[])] };
  }
  return obligations;
}

/**
 * Index every RELIABLE ACCEPTED producer outcome (contracts §2.0 / §4.3): a
 * durable accepted `result` fact (is_execute_result — legacy S01 facts never
 * count) or a durable accepted-bound `task` fact at TASK_COMPLETE, scoped to
 * the task, carrying its OWN accepted-Plan provenance + a canonical producer
 * Work identity self-consistent with the fact's own scope AND a re-readable
 * Git basis (the producer's OWN provenance, never the consumer's work
 * identity). An older-generation outcome is NOT filtered out here — it is
 * classified against the current accepted Plan by the ONE impact owner, so a
 * legitimately carried-forward outcome stays usable while an invalidated one is
 * re-implemented.
 *
 * A result fact also carries the Runtime-observed `changed_file_digests` of its
 * `changed_files`; a record whose anchors are absent / incomplete is indexed but
 * can never prove a same-lane physical availability. An EXPLICITLY recorded
 * (empty) `changed_files` is the legal zero-file exception: after the real
 * lane-basis / actual-HEAD proof, it satisfies a same-lane OR cross-lane
 * dependency on the reliable acceptance itself (a cross-lane consumer needs no
 * published Slice output; Framework Maintenance Finding 1).
 *
 * EVERY task-scoped durable fact must pass the FULL closed MES envelope
 * validation — partial entries fail closed with the typed `SuccessorBarrierError`.
 */
function buildReliableOutputIndex(
  durableFacts: readonly MesFactEnvelope[],
): Map<string, ReliableAcceptedOutput[]> {
  const byTask = new Map<string, ReliableAcceptedOutput[]>();
  for (const fact of durableFacts) {
    // Fail closed on null / non-object entries: a malformed durable fact
    // must never be silently ignored while others are indexed.
    if (fact === null || typeof fact !== 'object' || Array.isArray(fact)) {
      barrierFail('every durable fact must be a MES fact envelope object (null / non-object entries fail closed)');
    }
    const rawScope: unknown = (fact as { scope?: unknown }).scope;
    const scope: Record<string, unknown> | undefined = isObject(rawScope) ? rawScope : undefined;
    const taskId = scope?.task_id;
    if (typeof taskId !== 'string') continue; // unrelated (work/git/planning...) fact — deterministic skip
    // (residual closure) FULL closed envelope validation for every
    // task-scoped durable fact BEFORE any field is trusted.
    let validated: MesFactEnvelope;
    try {
      validated = validateMesFactEnvelope(fact);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      barrierFail(`durable fact ${JSON.stringify((fact as { fact_id?: unknown }).fact_id)} failed closed MES envelope validation: ${detail}`);
    }
    if (!MES_TASK_ID_RE.test(taskId)) {
      barrierFail(`durable fact scope.task_id ${JSON.stringify(taskId)} is not a canonical task id (malformed durable entry)`);
    }
    const validatedScope = validated.scope;
    if (validatedScope === undefined) continue;
    // Accepted-output facts must be scope-consistent: the stage/slice
    // derived from the canonical task_id must match the fact scope before
    // the fact is indexed (a scope-inconsistent predecessor is never counted).
    const derivedStage = taskId.slice(0, taskId.indexOf('-'));
    const derivedSlice = taskId.slice(0, taskId.lastIndexOf('-'));
    if (validatedScope.stage_id !== derivedStage || validatedScope.slice_id !== derivedSlice) continue;
    // (Framework Maintenance C2 ①) The producer fact's OWN accepted-Plan
    // generation is recorded as provenance and classified against the CURRENT
    // accepted Plan below — an older-generation outcome is never dropped by an
    // exact ref/digest identity filter; it is decided by semantic impact.
    const planGeneration = factPlanGeneration(validated);
    // Producer provenance: the fact's OWN Work identity must be canonical and
    // self-consistent with the fact's OWN scope — never compared to the
    // consumer's work identity.
    const producerWorkId = validated.work_id;
    const producerMatch = typeof producerWorkId === 'string' ? MES_LANE_WORK_ID_RE.exec(producerWorkId) : null;
    if (producerMatch === null || producerMatch[1] !== derivedStage || producerMatch[2] !== derivedSlice) continue;
    const isAcceptedResult = isExecuteResult(validated);
    const isCompleteTask = validated.fact_kind === 'task' && validated.task_status === DURABLE_ACCEPTED_TASK_STATUS;
    if (!isAcceptedResult && !isCompleteTask) continue;
    // A re-readable producer basis is REQUIRED for the availability proof.
    const producerBasis = isObject(validated.git_basis) ? (validated.git_basis as Record<string, unknown>) : undefined;
    const producerHead =
      producerBasis !== undefined && typeof producerBasis.head === 'string' && /^[0-9a-f]{40}$/.test(producerBasis.head)
        ? producerBasis.head
        : undefined;
    if (producerHead === undefined) continue;
    const worktree =
      producerBasis !== undefined && typeof producerBasis.worktree === 'string' && producerBasis.worktree.length > 0
        ? producerBasis.worktree
        : undefined;
    const producedFiles =
      isAcceptedResult && Array.isArray(validated.changed_files)
        ? validated.changed_files.filter(
            (produced): produced is string => typeof produced === 'string' && isCanonicalRootRelativeRef(produced),
          )
        : [];
    // (Framework Maintenance Finding 1) The accepted Result fact explicitly
    // recorded its (EMPTY) output set — data about the accepted output, not a
    // license. A legacy fact that never recorded its output and a bare
    // TASK_COMPLETE task fact (no result fact) never prove a zero-file
    // outcome (their zero-file status stays unproven).
    const explicitZeroFileOutput =
      isAcceptedResult && Array.isArray(validated.changed_files) && validated.changed_files.length === 0;
    // (Framework Maintenance C2 ②) Runtime-observed CONTENT anchors, parallel
    // to `producedFiles`. Only a complete, well-formed pair proves a same-lane
    // physical output; an absent / mismatched anchor stays unproven.
    // (Framework Maintenance C2 ② / ④) Runtime-observed CONTENT anchors, parallel
    // to `producedFiles`. Only a complete, well-formed pair proves a physical
    // output; an absent / mismatched anchor stays unproven. A `null` entry is a
    // Runtime-observed legal DELETION of that path (the file was absent from the
    // real lane worktree at acceptance), not a missing / unreadable output.
    let contentDigests: readonly (string | null)[] | undefined;
    if (
      isAcceptedResult &&
      producedFiles.length > 0 &&
      Array.isArray(validated.changed_file_digests) &&
      validated.changed_file_digests.length === producedFiles.length
    ) {
      const mapped: (string | null)[] = [];
      let wellFormed = true;
      for (const digest of validated.changed_file_digests) {
        if (digest === null) {
          mapped.push(null);
        } else if (typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest)) {
          mapped.push(digest);
        } else {
          wellFormed = false;
          break;
        }
      }
      contentDigests = wellFormed ? mapped : undefined;
    }
    const list = byTask.get(taskId) ?? [];
    list.push({
      taskId,
      sliceId: derivedSlice,
      planRef: planGeneration.planRef,
      planDigest: planGeneration.planDigest,
      worktree,
      producedFiles,
      producedFileDigests: contentDigests,
      explicitZeroFileOutput,
    });
    byTask.set(taskId, list);
  }
  return byTask;
}

/**
 * Index every Slice's durable PUBLISHED output (contracts §5.3 / E2E-37): a
 * candidate / integration `git` fact carrying a canonical `commit_sha` +
 * non-empty `changed_files`. This is the real Git physical output a cross-lane
 * consumer basis must CONTAIN; the fact's own Plan generation is provenance
 * (the consuming Task's accepted outcome is classified against the current
 * accepted Plan by the ONE impact owner), never an index-time identity filter.
 */
function buildPublishedOutputIndex(
  durableFacts: readonly MesFactEnvelope[],
): Map<string, PublishedSliceOutput[]> {
  const bySlice = new Map<string, PublishedSliceOutput[]>();
  for (const fact of durableFacts) {
    if (fact === null || typeof fact !== 'object' || Array.isArray(fact)) continue;
    if (fact.fact_kind !== 'git') continue;
    if (fact.git_subkind !== 'candidate' && fact.git_subkind !== 'integration') continue;
    // (Framework Maintenance C2 counterexample closure) A Slice-level `git`
    // fact is proof ONLY when it passes the FULL closed MES envelope validation:
    // a hand-built partial / forged candidate/integration shape must never be
    // consumed as physical output evidence.
    let validated: MesFactEnvelope;
    try {
      validated = validateMesFactEnvelope(fact);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      barrierFail(`published-output git fact ${JSON.stringify((fact as { fact_id?: unknown }).fact_id)} failed closed MES envelope validation: ${detail}`);
    }
    const sliceId = validated.scope?.slice_id;
    if (typeof sliceId !== 'string' || sliceId.length === 0) continue;
    // (Framework Maintenance C2 ①) A published Slice output is the real Git
    // physical container a cross-lane consumer basis must CONTAIN. Its own Plan
    // generation is provenance, not an identity filter: the consuming Task's
    // accepted outcome is classified against the CURRENT accepted Plan by the
    // ONE impact owner, and the physical containment + unchanged blob are what
    // prove availability. An exact-generation identity filter here would drop
    // the physical output of a legitimately carried-forward producer Slice.
    const commitSha = validated.commit_sha;
    if (typeof commitSha !== 'string' || !/^[0-9a-f]{40}$/.test(commitSha)) continue;
    if (!Array.isArray(validated.changed_files) || validated.changed_files.length === 0) continue;
    const changedFiles = validated.changed_files.filter(
      (path): path is string => typeof path === 'string' && isCanonicalRootRelativeRef(path),
    );
    if (changedFiles.length !== validated.changed_files.length) continue;
    // (Framework Maintenance C2 ②) The published fact's OWN accepted-Plan
    // generation, carried as producer provenance so a consumer can tie the picked
    // published commit to the producer Task's own Work/Plan — never to another
    // attempt / candidate of the same Slice.
    const planGeneration = factPlanGeneration(validated);
    const list = bySlice.get(sliceId) ?? [];
    list.push({ sliceId, commitSha, changedFiles, planRef: planGeneration.planRef, planDigest: planGeneration.planDigest });
    bySlice.set(sliceId, list);
  }
  return bySlice;
}

/**
 * Resolve the ACTUAL Git worktree root of one root-relative lane worktree
 * (`.` = the project root itself) against real Git reality, or `undefined`
 * when the claim cannot be proved:
 *
 *   - the canonical path must stay inside the project root (no traversal /
 *     absolute escape);
 *   - following SYMLINKS must still stay inside the (real) project root — a
 *     symlinked path that resolves outside the root is never a lane worktree;
 *   - the directory must be an ACTUAL Git worktree whose `git rev-parse
 *     --show-toplevel` IS this directory (a plain directory, a sub-directory
 *     of the repo or a symlink alias is not a lane basis).
 */
export function resolveActualWorktreeRoot(gitRoot: string, worktree: string): string | undefined {
  const root = path.resolve(gitRoot);
  const target = path.resolve(root, worktree === '.' ? '' : worktree);
  const relative = path.relative(root, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = fs.realpathSync(root);
    realTarget = fs.realpathSync(target);
  } catch {
    return undefined;
  }
  const realRelative = path.relative(realRoot, realTarget);
  if (realRelative.length > 0 && (realRelative.startsWith('..') || path.isAbsolute(realRelative))) return undefined;
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: realTarget,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (top.length === 0) return undefined;
    const realTop = fs.realpathSync(top);
    if (realTop !== realTarget) return undefined;
  } catch {
    return undefined;
  }
  // (Framework Maintenance C2 ② / contracts §5.3) The lane worktree must belong
  // to the SAME Git common repository as the canonical Project Root. A FOREIGN
  // cloned / nested repository placed at the canonical lane path — even one that
  // is a real Git worktree checked out at the same SHA — is NOT this project's
  // lane basis and must never be accepted (wrong/foreign worktree no-write).
  if (!sameGitCommonRepository(root, realTarget)) return undefined;
  return realTarget;
}

/** The ACTUAL checked-out HEAD of one real worktree, or `undefined`. */
function actualWorktreeHead(worktreeRoot: string): string | undefined {
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: worktreeRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    return /^[0-9a-f]{40}$/.test(head) ? head : undefined;
  } catch {
    return undefined;
  }
}

/**
 * (Framework Maintenance C2 ② / ④ residual closure) The ONE read-side
 * observation of one produced path inside a REAL, root-proven lane worktree.
 * BOTH the successor barrier's availability proof AND the Result-acceptance
 * content capture consume THIS owner — there is no second, weaker absence
 * fallback.
 *
 * The observation strictly separates a TRUE absence from an UNREADABLE path
 * (the counterexample: a bare `!fs.existsSync(path) => null` and a blanket
 * `catch { return true }` both collapsed `EACCES` / `ELOOP` / `ENOTDIR` AND an
 * escaping parent symlink into a fake legal deletion):
 *
 *   - `content`: the path resolves to a REGULAR file whose REAL location stays
 *     inside the worktree; its SHA-256 bytes are returned;
 *   - `absent`: the path is TRULY missing (`ENOENT`) with every EXISTING
 *     ancestor component — symlink parents included — resolving INSIDE the
 *     real worktree (a legal recorded deletion);
 *   - `unproven`: the path escapes the worktree, an ancestor symlink escapes it
 *     (even to a missing target), the path is unreadable (`EACCES`, `ELOOP`,
 *     `ENOTDIR`, …) or is not a regular file. Never present AND never a legal
 *     deletion (fail closed) — a full-field capture failure is never written as
 *     a `null` deletion.
 */
export type ProducedPathObservation =
  | { readonly kind: 'content'; readonly digest: string }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unproven' };

export function observeProducedPathInWorktree(
  worktreeRoot: string,
  file: string,
): ProducedPathObservation {
  if (typeof worktreeRoot !== 'string' || worktreeRoot.length === 0) return { kind: 'unproven' };
  if (typeof file !== 'string' || file.length === 0) return { kind: 'unproven' };
  const target = path.resolve(worktreeRoot, file);
  const relative = path.relative(worktreeRoot, target);
  if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
    return { kind: 'unproven' };
  }
  try {
    fs.lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      // Unreadable / unresolvable (`EACCES`, `ELOOP`, `ENOTDIR`, …) is NEVER a
      // proven absence — only a genuinely missing entry can be a deletion.
      return { kind: 'unproven' };
    }
    // A genuinely missing leaf proves a deletion ONLY when every EXISTING
    // ancestor component — symlink parents included — resolves inside the real
    // worktree. The path-guard owner follows each symlink chain component-wise
    // and returns `null` on an escape (a parent symlink pointing at an outside
    // / missing location is a fail-closed escape, never an absence).
    let contained: string | null;
    try {
      contained = canonicalPathWithinRoot(worktreeRoot, target);
    } catch {
      return { kind: 'unproven' };
    }
    return contained === null ? { kind: 'unproven' } : { kind: 'absent' };
  }
  // The entry EXISTS (regular file, symlink or special file): read its REAL
  // content. A symlink / special file whose real target leaves the worktree is
  // never a present file.
  try {
    const realTarget = fs.realpathSync(target);
    if (!isWithinRoot(worktreeRoot, realTarget)) return { kind: 'unproven' };
    if (!fs.statSync(realTarget).isFile()) return { kind: 'unproven' };
    return {
      kind: 'content',
      digest: createHash('sha256').update(fs.readFileSync(realTarget)).digest('hex'),
    };
  } catch {
    return { kind: 'unproven' };
  }
}

/**
 * Whether one produced file is PHYSICALLY present AND its CONTENT still matches
 * the Runtime-observed anchor in the consumer's ACTUAL canonical lane worktree
 * (same-lane availability; Framework Maintenance C2 ②). The observation is
 * delegated to the ONE shared path owner above: a recorded `null` DELETION is
 * available ONLY for a TRULY absent path inside the root-proven worktree
 * (never a dangling symlink, an escaping parent symlink or an unreadable
 * path), and a recorded digest is available ONLY for a regular file whose
 * current bytes hash to it.
 */
function isProducedFileContentPresent(
  worktreeRoot: string,
  file: string,
  expectedDigest: string | null,
): boolean {
  const observation = observeProducedPathInWorktree(worktreeRoot, file);
  if (expectedDigest === null) return observation.kind === 'absent';
  return observation.kind === 'content' && observation.digest === expectedDigest;
}

/**
 * The ONE dependency-satisfaction rule (contracts §2.0 / §4.3 / §4.1.1):
 * a dependency Task is satisfied exactly when
 *
 *   reliable accepted predecessor outcome/evidence
 *     OR verified EXISTING_SEAM
 *   AND actually available in the consumer execution basis.
 * 已可靠接纳且语义仍有效的 Result 若明确记录空文件产出集，同/cross-lane
 * 使用同一规则：核对 consumer 属于同一 Git repository 的真实 worktree 和
 * 实际 checked-out HEAD；无文件需要搬运，不要求 published Slice artifact，
 * 也不要求 producer 的旧 worktree 在 cleanup 后仍存在。
 * 有文件产出时保留物理证明：same-lane 核对 producer 所记 worktree 与 consumer
 * 一致，并核对实际文件内容；cross-lane 核对 producer provenance 绑定的 published
 * commit 包含于 consumer basis，且产出文件内容一致。旧记录缺少文件产出集时
 * 不推断为空集；其既有 published-Slice 文件证明路径仍保留。
 * EXISTING_SEAM 的每个 machine ref（含 anchor 定义）须在 consumer basis 可读。
 * caller boolean / reuse license 不构成证明；无法证明时 fail closed。
 */
function isDependencySatisfiedFromIndex(
  dependencyTaskId: string,
  obligations: Readonly<Record<string, PlanTaskObligationInput>>,
  consumerBasis: { readonly head: string; readonly worktree: string },
  gitRoot: string | undefined,
  reliable: Map<string, ReliableAcceptedOutput[]>,
  published: Map<string, PublishedSliceOutput[]>,
  acceptedPlanRef: string,
  planDigest: string,
  impact: ImpactCarryIndex | undefined,
): boolean {
  // Availability is READ from a real basis: without a project root there is
  // nothing to read, so the relation stays unproven (fail closed). A claimed
  // consumer HEAD is validated against the ACTUAL lane worktree by the LANE
  // START family that owns the mechanical basis (`semantic-event-lane.ts`); a
  // pure read-side basis (C3 `integratedBasis`) legitimately reads a Git object
  // that need not be the checked-out HEAD.
  if (gitRoot === undefined) return false;

  const obligation = obligations[dependencyTaskId];
  if (obligation !== undefined && obligation.obligation_state === 'EXISTING_SEAM') {
    if (obligation.verification_refs.length === 0) return false;
    return obligation.verification_refs.every((ref) => isRefReadableAtBasis(gitRoot, consumerBasis.head, ref));
  }
  const records = reliable.get(dependencyTaskId);
  if (records === undefined || records.length === 0) return false;
  return records.some((record) => {
    // (Framework Maintenance C2 ①) An outcome bound to an older accepted-Plan
    // generation counts only when the ONE impact owner proves it still carries
    // forward under the CURRENT accepted Plan; an invalidated record must be
    // redone, and an undecidable one stays unproven (never assumed satisfied).
    if (classifyAcceptedRecord(record, acceptedPlanRef, planDigest, impact) !== 'valid') return false;
    // (unified zero-file rule) An EXPLICITLY recorded (empty) output set on a
    // durable accepted producer Result is available the SAME way whether the
    // producer shares the consumer lane or not: there is no produced path to
    // move, so no published Slice output (candidate / integration Git fact)
    // is required or fabricated. The proof is the reliable acceptance itself
    // (the indexed record), the producer's OWN provenance and semantic
    // currentness/impact (decided above), PLUS the consumer ACTION environment
    // independently proven — the consumer's canonical lane worktree must be a
    // REAL Git worktree of the same common repository whose ACTUAL checked-out
    // HEAD equals the claimed consumer basis (a missing / fake / wrong-HEAD /
    // foreign-repo consumer lane fails closed; the exemption never skips the
    // authoritative basis proof). The producer's old worktree is never
    // required to still exist — a real cleanup does not negate a legitimate
    // accepted outcome. A legacy record that never recorded its output set and
    // a bare TASK_COMPLETE task fact never grant this exemption (missing
    // output evidence is never a zero-file grant).
    if (record.producedFiles.length === 0 && record.explicitZeroFileOutput) {
      const worktreeRoot = resolveActualWorktreeRoot(gitRoot, consumerBasis.worktree);
      if (worktreeRoot === undefined) return false;
      if (actualWorktreeHead(worktreeRoot) !== consumerBasis.head) return false;
      return true;
    }
    // Shared canonical lane, REAL file output: the producer's own recorded
    // worktree identity names the consumer's ACTUAL lane, so its accepted
    // output is available only when that lane worktree is REALLY the recorded
    // basis (its actual checked-out HEAD is the claimed basis) AND every
    // recorded output is physically present with unchanged CONTENT — an
    // identity match, an empty record or a legacy path-only record proves
    // nothing (C2 ②); the unified zero-file rule above already owns empty
    // sets, so only real per-file output remains here.
    if (record.worktree !== undefined && record.worktree === consumerBasis.worktree) {
      const worktreeRoot = resolveActualWorktreeRoot(gitRoot, consumerBasis.worktree);
      if (worktreeRoot === undefined) return false;
      if (actualWorktreeHead(worktreeRoot) !== consumerBasis.head) return false;
      const digests = record.producedFileDigests;
      if (digests === undefined || digests.length !== record.producedFiles.length) {
        return false;
      }
      return record.producedFiles.every((file, index) =>
        isProducedFileContentPresent(worktreeRoot, file, digests[index]),
      );
    }
    // Cross-lane: the consumer basis must CONTAIN the producer Slice's real
    // published output, and the picked published commit must belong to the SAME
    // producer's own Work/Plan generation (never another attempt / candidate of the
    // Slice). The producer Task's OWN recorded output files are then verified
    // against their Runtime-observed CONTENT anchors at the output commit AND at the
    // consumer basis — a later overwrite that merely coincides with the consumer
    // blob never proves the old producer's output. Only when the Task recorded no
    // output files at all does the published Slice `changed_files` set stand in
    // (still provenance-tied + contained + unchanged).
    const outputs = published.get(record.sliceId) ?? [];
    const digests = record.producedFileDigests;
    return outputs.some((output) => {
      if (!sameProducerProvenance(record, output)) return false;
      if (!isCommitContained(gitRoot, output.commitSha, consumerBasis.head)) return false;
      if (
        record.producedFiles.length > 0 &&
        digests !== undefined &&
        digests.length === record.producedFiles.length
      ) {
        return record.producedFiles.every((file, index) =>
          isProducedPathContentUnchanged(gitRoot, output.commitSha, consumerBasis.head, file, digests[index]),
        );
      }
      // Legacy record lacking content anchors: the producer's own recorded paths (or,
      // when the Task recorded no output at all, the published Slice output set) must
      // be a real subset of THIS published output and unchanged at the consumer basis
      // — never a silent "the output exists" default.
      const files = record.producedFiles.length > 0 ? record.producedFiles : output.changedFiles;
      return files.every(
        (file) =>
          (record.producedFiles.length === 0 || output.changedFiles.includes(file)) &&
          isProducedPathUnchanged(gitRoot, output.commitSha, consumerBasis.head, file),
      );
    });
  });
}

/**
 * (Framework Maintenance C2 ②) Verify that a MECHANICAL lane basis is the REAL
 * checked-out basis: the root-relative worktree must resolve to an actual Git
 * worktree whose ACTUAL HEAD IS the claimed head — a caller-supplied head
 * string is never trusted. The lane-start family owns the mechanical basis and
 * calls this before recording a Work; the pure read-side C3 `integratedBasis`
 * deliberately reads Git objects at an arbitrary basis and does NOT call it.
 */
export function isLaneBasisActuallyCheckedOut(
  gitRoot: string,
  basis: { readonly head: string; readonly worktree: string },
): boolean {
  const worktreeRoot = resolveActualWorktreeRoot(gitRoot, basis.worktree);
  if (worktreeRoot === undefined) return false;
  return actualWorktreeHead(worktreeRoot) === basis.head;
}

/**
 * (Framework Maintenance C2 ③) Whether one lane worktree is the REAL mechanical
 * lane reality of a claimed Work base: the root-relative worktree resolves to an
 * actual Git worktree of the SAME common repository, and the immutable Work base
 * is CONTAINED in its actual checked-out HEAD. The actual HEAD is deliberately
 * NEVER forced to equal the immutable Work base — a Task-local worker commit on
 * top of the base is a real Runtime outcome, so the base only needs to be an
 * ancestor of (or equal to) the current HEAD. A foreign clone / nested repo, an
 * orphan worktree or a worktree whose HEAD does not descend from the claimed base
 * is rejected (wrong basis / worktree no-write).
 */
export function isLaneBasisWorktreeReality(
  gitRoot: string,
  basis: { readonly head: string; readonly worktree: string },
): boolean {
  const worktreeRoot = resolveActualWorktreeRoot(gitRoot, basis.worktree);
  if (worktreeRoot === undefined) return false;
  const actualHead = actualWorktreeHead(worktreeRoot);
  if (actualHead === undefined) return false;
  if (actualHead === basis.head) return true;
  return isCommitContained(gitRoot, basis.head, actualHead);
}

/**
 * The ONE exported dependency-availability oracle the other Execute seam
 * (`execute.lane.start`'s authorized-execution-basis citation check) consumes:
 * same rule, same owner, no second weaker classifier. Throws the typed
 * `SuccessorBarrierError` on malformed closed input.
 */
export function isDependencySatisfiedInConsumerBasis(input: DependencyAvailabilityInput): boolean {
  if (!isObject(input)) {
    barrierFail('dependency availability input must be an object');
  }
  const { dependencyTaskId, durableFacts, acceptedPlanRef, planDigest, consumerBasis, obligations, gitRoot } = input;
  const rawImpact: unknown = (input as DependencyAvailabilityInput).replanImpact;
  if (typeof dependencyTaskId !== 'string' || !MES_TASK_ID_RE.test(dependencyTaskId)) {
    barrierFail(`dependencyTaskId must be a canonical task id matching /^S\\d+-[A-Z]+-T\\d+$/ (got ${JSON.stringify(dependencyTaskId)})`);
  }
  if (!Array.isArray(durableFacts)) {
    barrierFail('durableFacts must be an array of MES fact envelopes');
  }
  if (typeof acceptedPlanRef !== 'string' || !isCanonicalRootRelativeRef(acceptedPlanRef)) {
    barrierFail(`acceptedPlanRef must be a canonical root-relative Plan ref (got ${JSON.stringify(acceptedPlanRef)})`);
  }
  if (typeof planDigest !== 'string' || !/^[0-9a-f]{64}$/.test(planDigest)) {
    barrierFail('planDigest must be a 64-char lowercase hex SHA-256 digest');
  }
  if (
    !isObject(consumerBasis) ||
    typeof consumerBasis.head !== 'string' ||
    !/^[0-9a-f]{40}$/.test(consumerBasis.head) ||
    typeof consumerBasis.worktree !== 'string' ||
    !isCanonicalWorktreePath(consumerBasis.worktree)
  ) {
    barrierFail('consumerBasis must carry a 40-hex head and a canonical root-relative lane worktree');
  }
  const normalizedObligations = normalizeObligations(obligations);
  const normalizedGitRoot = typeof gitRoot === 'string' && gitRoot.length > 0 ? gitRoot : undefined;
  const impact =
    rawImpact !== undefined
      ? resolveImpactCarryIndex(rawImpact, {
          acceptedPlanRef,
          planDigest,
          consumerBasis: { head: consumerBasis.head, worktree: consumerBasis.worktree },
        })
      : undefined;
  const reliable = buildReliableOutputIndex(durableFacts);
  const published = buildPublishedOutputIndex(durableFacts);
  return isDependencySatisfiedFromIndex(
    dependencyTaskId,
    normalizedObligations,
    { head: consumerBasis.head, worktree: consumerBasis.worktree },
    normalizedGitRoot,
    reliable,
    published,
    acceptedPlanRef,
    planDigest,
    impact,
  );
}

/**
 * Select the first dependency-ready task of the current slice.
 *
 * @param input the lane slice id, the accepted-Thin-Plan task order, the
 *   durable facts, the REQUIRED closed CURRENT accepted Plan/work/Git binding
 *   (S03-STAGE-REVIEW-F001) and the optional accepted-Plan obligation
 *   classification + project root used to prove consumer-basis availability.
 * @returns a list containing the first ready task id, or `[]` when no task
 *   is ready (every incomplete candidate is blocked on an unsatisfied OR
 *   actually-unavailable dependency).
 * @throws {SuccessorBarrierError} on malformed closed input.
 */
export function selectNextReadyTask(input: SuccessorBarrierInput): string[] {
  if (!isObject(input)) {
    barrierFail('successor barrier input must be an object');
  }
  const { sliceId, taskOrder, durableFacts, binding } = input;

  // 1) Closed input: canonical slice id, ordered array of canonical task
  //    entries without duplicates, canonical dependencies.
  if (typeof sliceId !== 'string' || !MES_SLICE_ID_RE.test(sliceId)) {
    barrierFail(`sliceId must be a canonical Slice ID matching /^S\\d+-[A-Z]+$/ (got ${JSON.stringify(sliceId)})`);
  }
  // 1a) (residual closure) TRULY closed binding input is REQUIRED: only the
  //     exact top-level fields above are accepted, the git_basis is closed to
  //     head / branch / worktree and every value is validated canonically —
  //     unknown fields / malformed values fail with the typed
  //     SuccessorBarrierError BEFORE any indexing.
  if (!isObject(binding)) {
    barrierFail('successor barrier requires a closed binding input (accepted_plan_ref / plan_digest / work_id / git_basis{head,branch,worktree})');
  }
  for (const key of Object.keys(binding)) {
    if (!BINDING_TOP_LEVEL_FIELDS.has(key)) {
      barrierFail(`binding carries an unknown field ${JSON.stringify(key)} (closed binding: accepted_plan_ref / plan_digest / work_id / git_basis only)`);
    }
  }
  const bindingRecord = binding as unknown as SuccessorBarrierBindingInput;
  if (typeof bindingRecord.accepted_plan_ref !== 'string' || !isCanonicalRootRelativeRef(bindingRecord.accepted_plan_ref)) {
    barrierFail(`binding.accepted_plan_ref must be a canonical root-relative Plan ref (got ${JSON.stringify(bindingRecord.accepted_plan_ref)})`);
  }
  if (typeof bindingRecord.plan_digest !== 'string' || !/^[0-9a-f]{64}$/.test(bindingRecord.plan_digest)) {
    barrierFail('binding.plan_digest must be a 64-char lowercase hex SHA-256 digest');
  }
  if (
    typeof bindingRecord.work_id !== 'string' ||
    bindingRecord.work_id.length === 0 ||
    hasControlCharacter(bindingRecord.work_id) ||
    /\s/.test(bindingRecord.work_id) ||
    !MES_LANE_WORK_ID_RE.test(bindingRecord.work_id)
  ) {
    barrierFail(`binding.work_id must be a canonical MES work identity matching /^mes:work:S\\d+:S\\d+-[A-Z]+(?::.+)?$/ (got ${JSON.stringify(bindingRecord.work_id)})`);
  }
  // (recheck residual S03-STAGE-REVIEW-F001-recheck-1) The binding work
  // identity must be the CURRENT lane's: the stage/slice embedded in the
  // canonical work_id must equal the barrier input sliceId (and its stage
  // prefix) — a canonical-but-foreign work id (mes:work:S02:S03-B:1 →
  // foreign stage; mes:work:S03:S03-A:1 → foreign slice) fails closed with
  // the typed error BEFORE any indexing.
  const workIdMatch = MES_LANE_WORK_ID_RE.exec(bindingRecord.work_id);
  if (workIdMatch === null) {
    barrierFail(`binding.work_id must be a canonical MES work identity (got ${JSON.stringify(bindingRecord.work_id)})`);
  }
  const workIdStage = workIdMatch[1];
  const workIdSlice = workIdMatch[2];
  const sliceIdStage = sliceId.slice(0, sliceId.lastIndexOf('-'));
  if (workIdStage !== sliceIdStage || workIdSlice !== sliceId) {
    barrierFail(`binding.work_id ${JSON.stringify(bindingRecord.work_id)} embeds ${workIdStage}/${workIdSlice}, which must equal the barrier input slice ${sliceIdStage}/${sliceId} (foreign work identity fails closed before indexing)`);
  }
  if (!isObject(bindingRecord.git_basis)) {
    barrierFail('binding.git_basis must be a closed object with exactly head / branch / worktree');
  }
  const gitBasis = bindingRecord.git_basis as unknown as Record<string, unknown>;
  for (const key of Object.keys(gitBasis)) {
    if (!BINDING_GIT_BASIS_FIELDS.has(key)) {
      barrierFail(`binding.git_basis carries an unknown field ${JSON.stringify(key)} (closed git basis: head / branch / worktree only)`);
    }
  }
  if (typeof gitBasis.head !== 'string' || !/^[0-9a-f]{40}$/.test(gitBasis.head)) {
    barrierFail('binding.git_basis.head must be a 40-char lowercase hex commit SHA');
  }
  if (typeof gitBasis.branch !== 'string' || gitBasis.branch.length === 0 || hasControlCharacter(gitBasis.branch)) {
    barrierFail('binding.git_basis.branch must be a non-empty branch name without control characters');
  }
  if (!isCanonicalWorktreePath(gitBasis.worktree)) {
    barrierFail(`binding.git_basis.worktree must be a canonical root-relative path (no absolute / traversal, not the reserved .git or .proofloop dirs) (got ${JSON.stringify(gitBasis.worktree)})`);
  }
  if (!Array.isArray(taskOrder)) {
    barrierFail('taskOrder must be an array of {taskId, dependsOnTaskIds} entries');
  }
  // Re-bind the narrowed array to the closed entry type (Array.isArray would
  // otherwise widen the loop variable to any[]).
  const orderEntries = taskOrder as readonly SliceTaskOrderEntry[];
  if (!Array.isArray(durableFacts)) {
    barrierFail('durableFacts must be an array of MES fact envelopes');
  }
  const seen = new Set<string>();
  for (const entry of orderEntries) {
    if (!isObject(entry) || typeof entry.taskId !== 'string' || !MES_TASK_ID_RE.test(entry.taskId)) {
      barrierFail(`every taskOrder entry must carry a canonical task id matching /^S\\d+-[A-Z]+-T\\d+$/`);
    }
    // Every taskOrder taskId must belong to the input slice; cross-slice
    // ids are only allowed inside dependsOnTaskIds.
    if (entry.taskId.slice(0, entry.taskId.lastIndexOf('-')) !== sliceId) {
      barrierFail(`taskOrder task ${JSON.stringify(entry.taskId)} must belong to the input slice ${JSON.stringify(sliceId)} (cross-slice ids are only allowed in dependsOnTaskIds)`);
    }
    if (seen.has(entry.taskId)) {
      barrierFail(`duplicate task id ${JSON.stringify(entry.taskId)} in the task order`);
    }
    seen.add(entry.taskId);
    if (!Array.isArray(entry.dependsOnTaskIds)) {
      barrierFail(`task ${JSON.stringify(entry.taskId)} dependsOnTaskIds must be an array of canonical task ids`);
    }
    for (const dep of entry.dependsOnTaskIds as readonly unknown[]) {
      if (typeof dep !== 'string' || !MES_TASK_ID_RE.test(dep)) {
        barrierFail(`task ${JSON.stringify(entry.taskId)} dependency ${JSON.stringify(dep)} is not a canonical task id`);
      }
    }
  }

  // 1b) Accepted-Plan obligation classification + the optional read basis
  //     (closed input, fail-closed). An absent `taskObligations` keeps the
  //     retained legacy default (every Task IMPLEMENTATION_MISSING). `gitRoot`
  //     is only a READ basis for the availability proof below — never a caller
  //     boolean or an arbitrary caller-owned availability flag.
  const rawObligations: unknown = (input as SuccessorBarrierInput).taskObligations;
  const obligations = normalizeObligations(rawObligations);
  const rawGitRoot: unknown = (input as SuccessorBarrierInput).gitRoot;
  if (rawGitRoot !== undefined && (typeof rawGitRoot !== 'string' || rawGitRoot.length === 0)) {
    barrierFail('gitRoot must be a non-empty canonical project root when provided');
  }
  const gitRoot = rawGitRoot as string | undefined;

  // 2) Durable accepted-output index (§2.0 / §4.3) + the published Slice
  //    output index used for cross-lane availability. Validating/indexing all
  //    facts up front keeps malformed durable entries fail-closed even when
  //    the first candidate has no dependency.
  const acceptedPlanRef = bindingRecord.accepted_plan_ref;
  const planDigest = bindingRecord.plan_digest;
  const bindingWorkId = bindingRecord.work_id;
  const bindingGitBasis = bindingRecord.git_basis;
  const rawImpact: unknown = (input as SuccessorBarrierInput).replanImpact;
  const impact =
    rawImpact !== undefined
      ? resolveImpactCarryIndex(rawImpact, {
          acceptedPlanRef,
          planDigest,
          workId: bindingWorkId,
          gitBasis: bindingGitBasis,
        })
      : undefined;
  const reliable = buildReliableOutputIndex(durableFacts);
  const published = buildPublishedOutputIndex(durableFacts);
  const consumerBasis = { head: bindingGitBasis.head, worktree: bindingGitBasis.worktree };
  const dependencySatisfied = (dep: string): boolean =>
    isDependencySatisfiedFromIndex(
      dep,
      obligations,
      consumerBasis,
      gitRoot,
      reliable,
      published,
      acceptedPlanRef,
      planDigest,
      impact,
    );

  // (Framework Maintenance C2 ①) Completeness of one task under the CURRENT
  // accepted Plan: a durable accepted outcome is `valid` (current generation or
  // provably carried forward), must be redone when `invalid` (semantically
  // invalidated), and is explicitly `unknown` when no impact evidence can decide
  // it. An unknown consumed Task is a typed fail-closed — never an automatic
  // redo of every producer.
  const acceptedStatus = (taskId: string): 'valid' | 'invalid' | 'unknown' => {
    const records = reliable.get(taskId);
    if (records === undefined || records.length === 0) return 'invalid';
    let unknown = false;
    for (const record of records) {
      const status = classifyAcceptedRecord(record, acceptedPlanRef, planDigest, impact);
      if (status === 'valid') return 'valid';
      if (status === 'unknown') unknown = true;
    }
    return unknown ? 'unknown' : 'invalid';
  };

  const consumed = new Set<string>();
  for (const entry of orderEntries) {
    consumed.add(entry.taskId);
    for (const dep of entry.dependsOnTaskIds) consumed.add(dep);
  }
  for (const taskId of consumed) {
    if (obligations[taskId]?.obligation_state === 'EXISTING_SEAM') continue;
    if (acceptedStatus(taskId) === 'unknown') {
      barrierFail(
        `task ${JSON.stringify(taskId)} carries a durable accepted outcome that cannot be proven current or carried forward under the current accepted Plan (missing / unresolved replan-impact evidence) — explicit unknown, no automatic redo (§2.0 / C2 ①)`,
      );
    }
  }

  // 3) First incomplete IMPLEMENTATION_MISSING task whose every dependency is
  //    reliably satisfied AND actually available (stable accepted-plan order);
  //    empty when no candidate. An EXISTING_SEAM Task is never a candidate for
  //    a new implementation start (its obligation is a satisfied seam, not
  //    missing work).
  for (const entry of orderEntries) {
    if (obligations[entry.taskId]?.obligation_state === 'EXISTING_SEAM') continue;
    if (acceptedStatus(entry.taskId) === 'valid') continue; // complete — not a candidate
    if (!entry.dependsOnTaskIds.every(dependencySatisfied)) continue; // successor barrier holds
    return [entry.taskId];
  }
  return [];
}
