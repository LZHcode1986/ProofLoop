/**
 * @proofloop/runtime — successor barrier / dependency-ready task selection
 * (S03-B-T03).
 *
 * Pure predicate/selection seam per .agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier / §5.1 / E2E-19: given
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
 *     must equal the claimed basis; each recorded output file must either match
 *     its Runtime-observed `changed_file_digests` anchor (symlink-safe: a recorded
 *     path must be PHYSICALLY present with bytes hashing to the anchor, while a
 *     recorded `null` DELETION must be ABSENT), or pass the SAME published-output
 *     equivalence proof used by the cross-lane bounded-repair fallback (same Plan
 *     generation + Work identity, path in published `changed_files`, publish-commit
 *     blob equal to the consumer-head blob, and an acceptance anchor unrecoverable
 *     in the published lineage; same-lane does NOT require commit ancestry). A cross-lane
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
 * Brain 按 Execute Flow Contract（`.agents/contracts/brain/automation/execute.md`）consumes per Step — Brain selects the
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
import { MES_GIT_BASIS_FIELDS, MES_SLICE_ID_RE, MES_TASK_ID_RE } from '../mes/types';
import type { MesFactEnvelope } from '../mes/types';
import { validateMesFactEnvelope } from '../mes/validate';
import { isCanonicalRootRelativeRef, workLineageKeyOf } from '../mes/binding';
import { MES_LANE_WORK_ID_RE, laneWorkIdFactForm } from './constants';
import { isCanonicalWorktreeIdentity } from '../git-worktree';
import {
  DURABLE_ACCEPTED_TASK_STATUS,
  EffectiveOutcomeError,
  classifyEffectiveOutcome,
  crossCheckAcceptedOutcomes,
  factPlanGeneration,
  previousMismatch,
  resolveEffectiveOutcomes,
  resolvePlanSuccession,
  toReplanAcceptedOutcomeInput,
} from './effective-outcome';
import type { EffectiveOutcome, PlanSuccession, TaskEffectiveStatus } from './effective-outcome';
import { cvRoundIsDurablyAdjudicated, readCvBasis } from './cv-result';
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
 * (`.agents/contracts/brain/automation/planning-owner.md#/entities/thin-plan-machine-contract` / `.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read`). The successor barrier consumes the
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
  /**
   * (S97-B-T01 / PO-S97-B-01, PO-S97-B-02) The SAME public full-projection
   * derivation entry's closed pairwise input
   * (`execute/slice-proof-projection.ts#deriveSliceProofImpact`), supplied by the
   * Execute transaction handler — the derivation entry sits ABOVE this pure seam
   * in the module graph because it reads the accepted Plan through
   * `mes/accepted-plan-reader`. The barrier RE-BINDS its Stage-level Work identity
   * to the CURRENT lane Work (contract §8), re-closes it through the SAME
   * `resolveImpactCarryIndex` chain and hands it to the ONE classifier. Absent /
   * unprovable ⇒ the EXISTING E2E-39 Case K minimal derivation stays byte-identical;
   * only a supplied projection with the CURRENT candidate generation is ever used.
   */
  readonly projectedReplanImpact?: ClassifySliceProofImpactInput;
  /**
   * (S100-K-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 8 条,
   * ADR-092) The ONE narrow-carry conclusion of the CURRENT accepted generation,
   * supplied by the Execute transaction handler exactly like
   * `projectedReplanImpact`: the narrow leg reads two exact digest-verified Plan
   * blobs through `mes/accepted-plan-reader`, so it sits ABOVE this pure seam in
   * the module graph. The handler derives it from the SAME facts + the SAME
   * implementation the Stage readiness judgement consumes
   * (`execute/lane.ts#deriveNarrowCarrySliceConclusions`), caller zero input.
   *
   * It grants nothing by itself: only Slices whose produced output the SAME
   * availability owner proves usable here reach `complete-carried` / a satisfied
   * dependency, and the pairwise classification is never rewritten (no
   * disposition, no currentness rewrite). Absent ⇒ the existing §2.0 / typed path
   * stays byte-identical.
   */
  readonly narrowCarriedSlices?: readonly string[];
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
  /**
   * (S97-B-T01 / PO-S97-B-02) The SAME supplied full-projection input as
   * `SuccessorBarrierInput.projectedReplanImpact` — the ONE derivation entry's
   * closed pairwise result, re-bound to this consumer basis and classified by the
   * ONE owner. Absent / unprovable ⇒ the EXISTING Case K minimal derivation stays.
   */
  readonly projectedReplanImpact?: ClassifySliceProofImpactInput;
  /**
   * (S100-K-T01 / narrow-carry-leg 第 8 条) The SAME transaction-derived
   * narrow-carry conclusion as `SuccessorBarrierInput.narrowCarriedSlices`.
   */
  readonly narrowCarriedSlices?: readonly string[];
  /**
   * (S133-B T02 repair) Accepted declared Task order of the current Slice;
   * consumed only by the same-Work cumulative later-accepted supersession proof.
   */
  readonly taskOrder?: readonly string[];
}

/**
 * One dependency-satisfaction DECISION together with the evidence refs the SAME
 * proof actually re-read (S21-A-T01 / REQ-1). `satisfied` and
 * `evidence_refs` come from one computation: a satisfied relation always
 * carries at least one re-readable ref, an unproven one carries none.
 */
export interface DependencyEvidence {
  /** Whether the dependency is reliably satisfied AND available in the basis. */
  readonly satisfied: boolean;
  /** The exact re-readable evidence refs the proof verified (empty when unproven). */
  readonly evidence_refs: readonly string[];
}

/** Fail-closed typed error: malformed/closed-input failure (`INVALID_INPUT`) or
 *  caller Result-binding mismatch (`RESULT_BINDING_MISMATCH`). */
export type SuccessorBarrierErrorCode = 'INVALID_INPUT' | 'RESULT_BINDING_MISMATCH';

export class SuccessorBarrierError extends Error {
  public readonly code: SuccessorBarrierErrorCode;

  constructor(code: SuccessorBarrierErrorCode, message: string) {
    super(message);
    this.name = 'SuccessorBarrierError';
    this.code = code;
    Object.setPrototypeOf(this, SuccessorBarrierError.prototype);
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function barrierFail(message: string): never {
  throw new SuccessorBarrierError('INVALID_INPUT', message);
}

/** Fail-closed typed error for a caller accepted_outcome that does not match
 *  the durable-derived effective outcome (stale / superseded / foreign /
 *  fabricated). Public seam maps this to `binding-mismatch` → no-write. */
function barrierBindingFail(message: string): never {
  throw new SuccessorBarrierError('RESULT_BINDING_MISMATCH', message);
}

const BINDING_TOP_LEVEL_FIELDS = new Set(['accepted_plan_ref', 'plan_digest', 'work_id', 'git_basis']);
const BINDING_GIT_BASIS_FIELDS = new Set<string>(MES_GIT_BASIS_FIELDS);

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
 *
 * SINGLE SOURCE: `isCanonicalWorktreeIdentity` («git-worktree.ts») — the
 * former private `isCanonicalWorktreePath` inlined here was byte-identical
 * and has been removed; this module only consumes the shared predicate.
 */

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
 * (`.agents/contracts/brain/shared/authority-entity-markers.md`: the marker must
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
 * at ONE exact Git basis (.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier / §4.1.1). The consumer execution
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
 * (bounded runtime repair / `tech-spec/contracts.md#/entities/restart-published-output-availability`
 * 「Git 与内容判据」) The REAL changed-path set of one published commit at the
 * read basis, or `undefined` when Git cannot read it. It is ONLY ever used to
 * cross-check a publication fact's own `changed_files`; it is never a grant and
 * never a substitute for the acceptance+integration binding. `--no-renames`
 * keeps the set deterministic (the same read the Integration owner performs).
 */
function readCommitChangedPaths(gitRoot: string, commitSha: string): string[] | undefined {
  try {
    const output = execFileSync('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', '--no-renames', commitSha, '--'], {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
    return output.split('\u0000').filter((value) => value.length > 0);
  } catch {
    return undefined;
  }
}

/**
 * (bounded runtime repair / `tech-spec/contracts.md#/entities/restart-published-output-availability`
 * 「Git 与内容判据」「已接纳且已集成的 Slice」) Whether one TRUSTED integration
 * fact still DESCRIBES ITS OWN commit. The accepted+integrated branch no longer
 * re-judges the produced output by per-file set containment of the publication,
 * so the remaining fail-closed judgement is that the publication is real:
 *
 *   - no fabricated publication entry — a published `changed_files` path the
 *     integration commit never changed is forged evidence, never a grant;
 *   - no forged omission — a produced path the CURRENT acceptance records but
 *     the publication omits must really be absent from the commit's own diff
 *     (that is the legitimate pre-freeze deletion shape, registered as a named
 *     observation); omitting a path the commit DID change is a forged
 *     `changed_files` and stays a named evidence gap.
 *
 * An unreadable commit / diff is never a silent grant either.
 */
function isPublishedChangedFilesConsistentWithCommit(
  gitRoot: string,
  trusted: TrustedIntegratedSlice,
  producedFiles: readonly string[],
): boolean {
  const realChangedPaths = readCommitChangedPaths(gitRoot, trusted.integrationCommit);
  if (realChangedPaths === undefined) return false;
  const realChanged = new Set(realChangedPaths);
  if (!trusted.changedFiles.every((file) => realChanged.has(file))) return false;
  const omittedRecorded = producedFiles.filter((file) => !trusted.changedFiles.includes(file));
  return omittedRecorded.every((file) => !realChanged.has(file));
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
 * (bounded framework repair) Prove that ONE produced file of a cross-lane
 * producer Result is still "actually available" because a LATER accepted Result
 * of the SAME Stage legitimately carries it forward in the consumer basis.
 *
 * This is an ADDITIONAL proof path, never an exemption: the previous per-file
 * proofs run first (acceptance-anchor equality at publish commit and consumer
 * basis, then the taskless bounded-repair alignment), and this one only decides
 * the case they provably cannot cover. It requires, all at once:
 *
 *   - the producer's anchor is a real content anchor (a recorded DELETION is
 *     never superseded into availability);
 *   - the consumer basis carries a DIFFERENT content, and that content's bytes
 *     equal the LATER Result's durable acceptance anchor for the same path;
 *   - that later Result belongs to the SAME Stage as the producer (`S49-A` ↔
 *     `S49`) and is a DIFFERENT Work (a later accepted attempt, never the
 *     producer's own Work or a missing identity);
 *   - the producer's published commit is an ancestor of the later Result's own
 *     Git basis, and that basis is contained in the consumer basis — real
 *     ordering, not a coincidental blob;
 *   - the path is inside the producer Slice's own published output set.
 *
 * A foreign overwrite, an unaccepted/forged Result, a cross-Stage edit, an
 * unreadable basis or a reordered history all stay unproven (fail closed).
 */
function isSupersededByLaterAcceptedResult(
  gitRoot: string,
  output: PublishedSliceOutput,
  record: { readonly sliceId: string; readonly workId?: string },
  consumerHead: string,
  file: string,
  anchor: string | null,
  laterAccepted: Map<string, LaterAcceptedOutput[]>,
  published: Map<string, PublishedSliceOutput[]>,
  workLineage: WorkLineageIndex,
): boolean {
  if (anchor === null) return false;
  if (!output.changedFiles.includes(file)) return false;
  const stageId = /^(S\d+)-/.exec(record.sliceId)?.[1];
  if (stageId === undefined) return false;
  if (record.workId === undefined) return false;
  const consumerDigest = blobBytesDigestAtBasis(gitRoot, consumerHead, file);
  if (consumerDigest === undefined || consumerDigest === anchor) return false;
  const candidates = laterAccepted.get(file);
  if (candidates === undefined || candidates.length === 0) return false;
  return candidates.some((candidate) => {
    if (candidate.digest === null) return false;
    if (candidate.digest !== consumerDigest) return false;
    // The later Result's OWN published Slice output must really carry the content
    // it recorded: a Result that merely DECLARES the consumer's bytes is not a
    // proof that it produced them. (The Work base is deliberately NOT used — it
    // predates the Task's own work, so the published commit is the only basis in
    // which the accepted content is physically observable.)
    //
    // (CV S94-G counterexample closure) The publication must also belong to THAT
    // acceptance: the published Git fact's OWN `work_id` is the later acceptance's
    // Work (or a strict successor of it on the same legal, unambiguous lineage) and
    // its OWN accepted-Plan binding is the later acceptance's generation. A foreign
    // Work / generation publishing the same bytes in the same Slice is never this
    // acceptance's proof — otherwise `slice_id` alone would stand in for producer
    // provenance and any attempt of the Slice could vouch for another's content.
    const candidateOutputs = published.get(candidate.sliceId) ?? [];
    const produced = candidateOutputs.some((candidateOutput) => {
      if (candidateOutput.workId === undefined) return false;
      if (candidateOutput.planRef === undefined || candidateOutput.planDigest === undefined) return false;
      if (!sameProducerProvenance(candidate, candidateOutput)) return false;
      if (candidateOutput.workId !== candidate.workId) {
        if (!isSuccessorWorkOfPublishedOutput(workLineage, candidateOutput.workId, candidate.workId)) return false;
      }
      return (
        isCommitContained(gitRoot, candidateOutput.commitSha, consumerHead) &&
        candidateOutput.changedFiles.includes(file) &&
        blobBytesDigestAtBasis(gitRoot, candidateOutput.commitSha, file) === candidate.digest
      );
    });
    if (!produced) return false;
    if (candidate.stageId !== stageId) return false;
    if (candidate.workId === record.workId) return false;
    if (!isCommitContained(gitRoot, output.commitSha, candidate.basisHead)) return false;
    if (!isCommitContained(gitRoot, candidate.basisHead, consumerHead)) return false;
    return true;
  });
}
/**
 * (S133-B T02 repair) Cumulative same-Work / same-Slice later accepted output
 * supersession. Inside ONE Work's shared cumulative worktree (contract §4.1
 * `Slice 内`), a later accepted Task may edit the same file; the earlier Task's
 * acceptance-time bytes legitimately change. This proof is ADDITIONAL and
 * fail-closed: the later Result must be an effective current acceptance of a
 * LATER Task in the accepted declaration order, in the SAME Slice and SAME Work
 * (canonical lineage alias) and SAME accepted-Plan generation, and the ACTUAL
 * consumer worktree bytes must equal that later Result's durable content anchor.
 * It authorizes no publication, no foreign Work, no deletion and no arbitrary
 * overwrite: any other change stays unavailable/unproven under the existing
 * owner.
 */
function isSupersededByLaterSameWorkAcceptedResult(
  record: EffectiveOutcome,
  worktreeRoot: string,
  file: string,
  anchor: string | null,
  laterAccepted: Map<string, LaterAcceptedOutput[]>,
  taskOrder: readonly string[] | undefined,
): boolean {
  if (anchor === null) return false;
  if (!record.producedFiles.includes(file)) return false;
  if (taskOrder === undefined) return false;
  const recordIndex = taskOrder.indexOf(record.taskId);
  if (recordIndex < 0) return false;
  const candidates = laterAccepted.get(file);
  if (candidates === undefined || candidates.length === 0) return false;
  const stageId = record.sliceId.slice(0, record.sliceId.indexOf('-'));
  return candidates.some((candidate) => {
    if (candidate.taskId === undefined || candidate.taskId === record.taskId) return false;
    if (candidate.digest === null) return false;
    if (candidate.sliceId !== record.sliceId) return false;
    if (candidate.stageId !== stageId) return false;
    if (laneWorkIdFactForm(candidate.workId) !== laneWorkIdFactForm(record.workId)) return false;
    if (!sameProducerProvenance(record, candidate)) return false;
    const candidateIndex = taskOrder.indexOf(candidate.taskId);
    if (candidateIndex <= recordIndex) return false;
    return isProducedFileContentPresent(worktreeRoot, file, candidate.digest);
  });
}

/**
 * (bounded-repair alignment) Whether the recorded acceptance-time CONTENT anchor
 * is recoverable at ANY ancestor commit of the cited published output commit —
 * i.e. whether the acceptance-time content was itself ever part of the published
 * lineage. A bounded repair is contractually TASKLESS: it changes the content
 * AFTER acceptance but BEFORE this Slice's own publication and never forms a new
 * Task completion / re-acceptance, so the durable `changed_file_digests` stays at
 * the acceptance-time content while the repaired bytes were committed only at
 * slice publication. Consequently a legitimately repaired path's acceptance-time
 * anchor is recoverable NOWHERE in the producer's published lineage (the real
 * S15 repair anchors match no blob in the entire repository). An anchor that IS
 * recoverable at an earlier ancestor means the old content was genuinely
 * published and the cited publish commit carries a LATER overwrite of a
 * still-observable old output — that stays fail-closed. An unreadable /
 * non-enumerable lineage never grants the fallback (fail closed).
 */
export function isAnchorRecoverableInPublishedLineage(
  gitRoot: string,
  outputCommit: string,
  pathPart: string,
  expectedDigest: string,
): boolean {
  // (PO-S100-I-02) The lineage is read in a BOUNDED number of batched Git
  // subprocesses — never one `ls-tree` (plus one blob read) per ancestor — so a
  // long history of UNRELATED ancestors cannot multiply the cost of ONE proof.
  // The proof itself is unchanged: every parent branch is walked, every
  // reachable version of the path is read, and every read failure fails closed.
  // A batch request is line framed, so a path that cannot be framed can never be
  // proven absent: fail closed instead of guessing.
  if (pathPart.length === 0 || /[\r\n]/.test(pathPart)) return true;
  // The published commit's OWN header must be readable FIRST. A true root is
  // proven ONLY by a successfully read header with zero `parent` lines — an
  // unreadable commit object or an unenumerable lineage is a Git read failure
  // and fails closed (the anchor is treated as recoverable).
  let header: string;
  try {
    header = execFileSync('git', ['cat-file', 'commit', outputCommit], {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return true;
  }
  const parents = header
    .split('\n')
    .filter((line) => line.startsWith('parent '))
    .filter((line) => /^parent [0-9a-f]{40}$/.test(line));
  // Successful header read, zero parents → provably a root with an EMPTY
  // lineage: the acceptance-time anchor cannot be anywhere in the lineage.
  if (parents.length === 0) return false;
  // Enumerate ALL ancestors reachable from ALL parents (a merge's every parent
  // branch is walked, never first-parent-only). Any enumeration failure is a
  // real read failure → fail closed.
  let ancestors: string[];
  try {
    ancestors = gitLines(
      execFileSync('git', ['rev-list', '--reverse', `${outputCommit}^@`], {
        cwd: gitRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );
  } catch {
    return true;
  }
  // EVERY ancestor's tree must stay readable, in ONE batched read: a missing /
  // unreadable commit or tree object is a REAL Git read failure (fail closed),
  // never evidence that the anchor simply was not there.
  let treeReply: string[];
  try {
    treeReply = catFileBatchCheck(
      gitRoot,
      ancestors.map((ancestor) => `${ancestor}^{tree}`),
    );
  } catch {
    return true;
  }
  if (treeReply.length !== ancestors.length) return true;
  if (!treeReply.every((line) => /^[0-9a-f]{40} tree \d+$/.test(line))) return true;
  // Every version the path takes at a reachable ancestor, read in bounded
  // batches; then hash the DISTINCT blobs against the acceptance-time digest.
  const versions = readPathVersionsInLineage(gitRoot, outputCommit, pathPart);
  if (versions.status === 'read-error') return true; // real Git read failure → fail closed
  const blobOids = [...new Set(versions.blobOids)];
  if (blobOids.length === 0) return false;
  let contents: Buffer[];
  try {
    contents = readBatchObjectContents(gitRoot, blobOids);
  } catch {
    return true;
  }
  for (const bytes of contents) {
    if (createHash('sha256').update(bytes).digest('hex') === expectedDigest) return true;
  }
  return false;
}

/** One lineage proof's batched reads carry every ancestor of that lineage. */
const LINEAGE_BATCH_MAX_BUFFER = 64 * 1024 * 1024;

/** The non-empty lines of one Git listing (`rev-list` / `--batch-check` reply). */
function gitLines(output: string): string[] {
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * ONE `git cat-file --batch-check` for MANY object names: `<oid> <type> <size>`
 * per resolvable name, the echoed `<name> missing` per unresolvable one.
 */
function catFileBatchCheck(gitRoot: string, requests: readonly string[]): string[] {
  if (requests.length === 0) return [];
  return gitLines(
    execFileSync('git', ['cat-file', '--batch-check'], {
      cwd: gitRoot,
      encoding: 'utf8',
      input: `${requests.join('\n')}\n`,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: LINEAGE_BATCH_MAX_BUFFER,
    }),
  );
}

/**
 * ONE `git cat-file --batch` for MANY blob objects, content in request order.
 * Anything but a readable blob is a real read failure (the caller fails closed).
 */
function readBatchObjectContents(gitRoot: string, blobOids: readonly string[]): Buffer[] {
  const output: Buffer = execFileSync('git', ['cat-file', '--batch'], {
    cwd: gitRoot,
    // No `encoding`: the raw bytes come back as a Buffer (`encoding: 'buffer'`
    // cannot be combined with the `input` this batched request needs).
    input: `${blobOids.join('\n')}\n`,
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: LINEAGE_BATCH_MAX_BUFFER,
  });
  const contents: Buffer[] = [];
  let cursor = 0;
  for (let index = 0; index < blobOids.length; index += 1) {
    const newline = output.indexOf(0x0a, cursor);
    if (newline < 0) throw new Error('truncated `git cat-file --batch` header');
    const replyHeader = output.subarray(cursor, newline).toString('utf8');
    const match = /^[0-9a-f]{40} blob (\d+)$/.exec(replyHeader);
    if (match === null) throw new Error(`unexpected \`git cat-file --batch\` header: ${replyHeader}`);
    const contentEnd = newline + 1 + Number(match[1]);
    if (contentEnd > output.length) throw new Error('truncated `git cat-file --batch` content');
    contents.push(output.subarray(newline + 1, contentEnd));
    cursor = contentEnd + 1; // each content is followed by exactly one LF
  }
  return contents;
}

type LineageVersionRead =
  | { readonly status: 'ok'; readonly blobOids: readonly string[] }
  | { readonly status: 'read-error' };

/**
 * Every version the path takes at a REACHABLE ancestor, read in bounded batches.
 *
 * A version present at an ancestor was necessarily INTRODUCED by a commit that
 * adds or changes that path, so `rev-list --full-history ... -- <path>` — no
 * first-parent-only walk, no simplification-pruned parent — names all of them,
 * and that commit's own `<commit>:<path>` resolves to the blob of that version.
 *
 * A NORMAL absence (the path genuinely does not exist at that commit) must stay
 * distinct from a REAL read failure: `--batch-check` echoes `missing` for both,
 * so only the (few) path-touching commits behind a `missing` reply are re-read
 * with a `ls-tree` — no entry ⇒ absence, an entry whose blob cannot be read ⇒
 * read failure (fail closed, never read as absence).
 */
function readPathVersionsInLineage(
  gitRoot: string,
  outputCommit: string,
  pathPart: string,
): LineageVersionRead {
  let touching: string[];
  try {
    touching = gitLines(
      execFileSync('git', ['rev-list', '--reverse', '--full-history', `${outputCommit}^@`, '--', pathPart], {
        cwd: gitRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );
  } catch {
    return { status: 'read-error' };
  }
  if (touching.length === 0) return { status: 'ok', blobOids: [] };
  let reply: string[];
  try {
    reply = catFileBatchCheck(
      gitRoot,
      touching.map((commit) => `${commit}:${pathPart}`),
    );
  } catch {
    return { status: 'read-error' };
  }
  if (reply.length !== touching.length) return { status: 'read-error' };
  const blobOids: string[] = [];
  const ambiguous: string[] = [];
  for (let index = 0; index < touching.length; index += 1) {
    const line = reply[index] ?? '';
    const blob = /^([0-9a-f]{40}) blob \d+$/.exec(line);
    if (blob !== null) {
      blobOids.push(blob[1]);
      continue;
    }
    // A directory at that commit is never the produced file (the same answer the
    // per-ancestor `ls-tree` read gave).
    if (/^[0-9a-f]{40} tree \d+$/.test(line)) continue;
    ambiguous.push(touching[index]);
  }
  for (const commit of ambiguous) {
    let listing: string;
    try {
      listing = execFileSync('git', ['ls-tree', '-z', commit, '--', pathPart], {
        cwd: gitRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      return { status: 'read-error' };
    }
    if (listing.length === 0) continue; // normal absence at this commit
    // ls-tree [-z] entry: "<mode> <type> <oid>\t<path>"
    const entry = listing.split('\0')[0] ?? '';
    const match = /^(\d{6}) (tree|blob) [0-9a-f]{40}\t/.exec(entry);
    if (match === null) return { status: 'read-error' };
    if (match[2] === 'tree') continue; // a directory is never the produced file
    // The entry exists but its blob object cannot be read: a REAL read failure.
    return { status: 'read-error' };
  }
  return { status: 'ok', blobOids };
}

/**
 * (Framework Maintenance C2 ②) The picked published output must be the SAME
 * producer's own Work/Plan generation — never another attempt / candidate of the
 * same Slice. A legacy record / published fact without its own accepted-Plan
 * generation provenance cannot be tied and stays unproven (typed fail-closed,
 * never a silent "output exists" default).
 */
interface GenerationIdentity {
  readonly planRef: string | undefined;
  readonly planDigest: string | undefined;
  readonly verificationResultRef: string | undefined;
}

/**
 * Exact accepted-generation identity: Plan ref + digest + verification_result_ref.
 * Two independently verified generations sharing the same Plan bytes/digest are
 * distinguished by verification_result_ref; digest equality alone is content
 * equality, never generation identity. A legacy pair that carries no
 * verification_result_ref on either side keeps the pre-existing content match
 * (never widened when one side names a verification identity).
 */
function sameGenerationIdentity(left: GenerationIdentity, right: GenerationIdentity): boolean {
  if (left.planRef === undefined || left.planDigest === undefined) return false;
  if (right.planRef === undefined || right.planDigest === undefined) return false;
  if (left.planRef !== right.planRef || left.planDigest !== right.planDigest) return false;
  if (left.verificationResultRef !== undefined || right.verificationResultRef !== undefined) {
    return left.verificationResultRef === right.verificationResultRef;
  }
  return true;
}

function factGenerationIdentity(fact: MesFactEnvelope): GenerationIdentity {
  const generation = factPlanGeneration(fact);
  return {
    planRef: generation.planRef,
    planDigest: generation.planDigest,
    verificationResultRef: generation.verificationResultRef,
  };
}

/**
 * Whether ONE generation identity is a member of the CURRENT accepted Plan's
 * resolved succession (or the legacy content match when the chain is
 * unresolved). Every member is compared by its exact generation identity, never
 * by Plan digest alone.
 */
function generationInSuccession(
  generation: GenerationIdentity,
  succession: PlanSuccession | undefined,
  acceptedPlanRef: string,
  planDigest: string,
): boolean {
  if (generation.planRef === undefined || generation.planDigest === undefined) return false;
  if (succession === undefined || !succession.currentResolved) {
    return generation.planRef === acceptedPlanRef && generation.planDigest === planDigest;
  }
  return succession.generations.some((entry) =>
    sameGenerationIdentity(generation, {
      planRef: entry.planRef,
      planDigest: entry.planDigest,
      verificationResultRef: entry.verificationResultRef,
    }),
  );
}

/**
 * (Framework Maintenance C2 ② / S133-C-T04) The picked published output must be
 * the SAME producer's own Work/Plan generation — never another attempt /
 * candidate of the same Slice, and never another same-summary generation. A
 * legacy record / published fact without its own accepted-Plan generation
 * provenance cannot be tied and stays unproven (typed fail-closed, never a
 * silent "output exists" default).
 */
function sameProducerProvenance(
  record: { readonly planRef?: string; readonly planDigest?: string; readonly verificationResultRef?: string },
  output: { readonly planRef?: string; readonly planDigest?: string; readonly verificationResultRef?: string },
): boolean {
  return sameGenerationIdentity(
    { planRef: record.planRef, planDigest: record.planDigest, verificationResultRef: record.verificationResultRef },
    { planRef: output.planRef, planDigest: output.planDigest, verificationResultRef: output.verificationResultRef },
  );
}

/**
 * (bounded framework repair) One DURABLE accepted Result's per-file acceptance
 * anchor, used ONLY to prove that a producer's accepted output file was
 * legitimately SUPERSEDED inside the same Stage by a LATER accepted Result.
 *
 * The Authority requirement is that a predecessor's real output be ACTUALLY
 * AVAILABLE in the consumer workspace (.agents/contracts/brain/automation/execution.md
 * / entities/outcome-recording-and-reuse `:79`, and `:80` "跨 Slice dependency
 * 按 producer 自己的 Work/Plan/Git/evidence 验证"). It does NOT require every
 * historical file of that Result to stay byte-identical forever: when the Plan
 * itself authorizes several Tasks of the SAME Stage to edit one shared file
 * (whole-`test()` single ownership), a LATER accepted Result legitimately
 * carries that file forward, and the older Result's acceptance-time anchor can
 * never match again. Exempting such a path requires a reliable, re-readable
 * proof — never a caller assertion and never "same file changed ⇒ available":
 *
 *   (0) that later Result is the ONE effective acceptance of its Task (the
 *       shared effective-outcome owner decides that — a superseded /
 *       history-only / ambiguous acceptance never vouches), and its accepted-Plan
 *       generation is a member of the CURRENT accepted generation's durable
 *       `plan_acceptance` succession chain (the current generation or a
 *       strictly older generation it supersedes). A generation outside that
 *       chain is never a cross-generation carry proof;
 *   (1) the consumer basis genuinely carries the LATER Result's accepted
 *       content for that exact path (byte digest equal to its durable anchor);
*   (2) that later Result is a DIFFERENT Work of the SAME Stage (an accepted
 *       attempt of the producer's own Stage, not a foreign stage/repo), and the
 *       published Git fact it relies on is the publication of THAT acceptance
 *       itself: the published fact's OWN `work_id` is the later acceptance's Work
 *       (or a strict successor of it on the same legal lineage) and its OWN
 *       accepted-Plan binding is the later acceptance's generation. A foreign
 *       Work / generation publishing the same bytes is never that acceptance's
 *       proof, even when the Slice, the commit or the timing coincide;
 *   (3) it happened AFTER the producer published (the producer's published
 *       commit is an ancestor of the later Result's own Git basis), and its
 *       basis is contained in the consumer basis (real ordering, not a
 *       coincidental blob).
 * Anything else stays fail-closed exactly as before.
 */
interface LaterAcceptedOutput {
  readonly file: string;
  /** `null` = the later Result recorded a DELETION (never a supersession proof). */
  readonly digest: string | null;
  readonly resultRef: string;
  readonly taskId: string;
  readonly workId: string;
  readonly stageId: string;
  readonly sliceId: string;
  /** The later acceptance's OWN accepted-Plan generation (its producer binding). */
  readonly planRef: string;
  readonly planDigest: string;
  readonly verificationResultRef?: string;
  readonly basisHead: string;
}


/**
 * (S126-A-T01 / `tech-spec/contracts.md#/entities/restart-published-output-availability`,
 * `tech-spec/contracts.md#/entities/historical-output-availability-and-redo`)
 * ONE Slice whose acceptance and integration are BOTH readable from durable
 * facts: the integration Git fact is fully envelope-valid, binds an accepted
 * Plan generation that belongs to the CURRENT accepted-Plan succession chain,
 * and names ONE unambiguous integration commit. The Slice's OWN integration
 * commit is its fixed consumer basis — downstream does NOT re-prove its output
 * against a later HEAD / worktree.
 */
export interface TrustedIntegratedSlice {
  readonly sliceId: string;
  readonly integrationCommit: string;
  readonly changedFiles: readonly string[];
  readonly planRef: string;
  readonly planDigest: string;
  /** Exact verified generation identity (same-summary generations differ here). */
  readonly verificationResultRef?: string;
  /** The integrating Work fact's own Work identity. */
  readonly workId?: string;
  /** (S133-B-T04) The producer integration fact ids that formed this trusted entry. */
  readonly integrationFactIds?: readonly string[];
}

/** One Slice's durable PUBLISHED output (candidate / integration Git fact). */
interface PublishedSliceOutput {
  readonly sliceId: string;
  readonly commitSha: string;
  readonly changedFiles: readonly string[];
  /** The published fact's OWN accepted-Plan generation (producer provenance). */
  readonly planRef: string | undefined;
  readonly planDigest: string | undefined;
  readonly verificationResultRef?: string;
  /** The published Git fact's OWN Work identity (the producer's attempt Work). */
  readonly workId: string | undefined;
  /** The published Git fact's subkind (candidate vs integration). */
  readonly subkind: 'candidate' | 'integration';
  /** The published fact's own durable identity (original re-readable evidence ref). */
  readonly factId?: string;
}

/**
 * The ONE semantic-impact decision over an OLDER accepted-Plan generation
 * (Framework Maintenance C2 ①; .agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse / .agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier, E2E-35/38). A durable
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
  /** The SAME caller accepted_outcomes that survived closed-input + classifier
   *  shape validation — later cross-checked against the durable-derived
   *  effective outcome (no second parse of the raw object). */
  readonly acceptedOutcomes: ClassifySliceProofImpactInput['accepted_outcomes'];
  /**
   * (S72-A-T01 / PO-S72-A-02, 台账 D1) The carry CANDIDATES whose produced output
   * is PROVABLY not available in the consumer execution basis. They are NOT
   * carried (`carryTaskIds` never contains them) and they are NOT a caller
   * invalidation: the ONE availability owner observed a real read basis and the
   * produced output was missing / 摘要不符 / not contained in the consumer basis.
   * Read-side only, never durable, never caller-supplied: the SUBMITTED branch
   * leaves it empty (a caller carry whose availability fails is caught by the
   * SAME owner at the selection / dependency face, never re-labelled here).
   */
  readonly unavailableTaskIds: ReadonlySet<string>;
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
    acceptedOutcomes: (raw as unknown as ClassifySliceProofImpactInput).accepted_outcomes,
    // The submitted branch names no consumer-basis unavailability: the SAME
    // availability owner judges it at the selection / dependency face.
    unavailableTaskIds: new Set<string>(),
  };
}

/**
 * (S52-A-T02 / PO-S52-A-02, E2E-39 Case K) The UNSUBMITTED branch of the ONE
 * identity ("提交=派生"): when the caller submits no `replanImpact`, the SAME
 * transaction derives that input from the durable facts it has ALREADY resolved
 * — no second resolver, no durable pointer, no `replan_impacts` array, no
 * public CLI surface, and no guessed default:
 *
 *   - `previous` is the durable `plan_acceptance` chain's direct predecessor
 *     (the same `resolvePlanSuccession` source; a first generation has none,
 *     which is a legal non-failure and leaves the decision to the current
 *     generation itself);
 *   - `completed_task_ids` is the U3 MINIMAL legal set: the Tasks the current
 *     accepted Plan still owns (an obligation exists) AND whose effective
 *     outcome is durably provable — a wider set is never added;
 *   - `accepted_outcomes` is the S52-A-T01 projection of exactly those
 *     outcomes (same Task-id set), so the identity "carry == accepted_outcomes
 *     ids" holds mechanically and the values still flow through the SAME
 *     `crossCheckAcceptedOutcomes` chain at the call site;
 *   - `invalidated` is empty: the derived branch has no structured comparison
 *     face, so invalidation is only ever proved by the SUBMITTED pairwise
 *     classifier (two forms of ONE identity, never two impact semantics).
 *   - (S72-A-T01 / PO-S72-A-02, 台账 D1) a candidate is carried ONLY when the
 *     SAME availability owner that decides dependency satisfaction can actually
 *     observe its produced output in the CONSUMER execution basis. A candidate
 *     whose output is provably unavailable is reported as `unavailableTaskIds`
 *     (not carried, not invalidated): the derived input is never completed with
 *     a placeholder and never silently degraded to `unknown`.
 *
 * Anything unprovable — an unprojectable outcome (the registered bare
 * `TASK_COMPLETE` record gap with no Result identity) or a malformed derived
 * component — is a typed no-write here: the derived input is never completed
 * with a placeholder and never silently degraded to `unknown`.
 */
function deriveImpactCarryIndex(
  perTask: ReadonlyMap<string, TaskEffectiveStatus>,
  obligations: Readonly<Record<string, PlanTaskObligationInput>>,
  previous: { readonly planRef: string; readonly planDigest: string },
  isAvailable: (outcome: EffectiveOutcome) => boolean,
): ImpactCarryIndex {
  type AcceptedOutcomeEntry = NonNullable<ClassifySliceProofImpactInput['accepted_outcomes']>[number];
  const carryTaskIds = new Set<string>();
  const unavailableTaskIds = new Set<string>();
  const acceptedOutcomes: AcceptedOutcomeEntry[] = [];
  for (const [taskId, status] of perTask) {
    if (status.kind !== 'effective') continue; // none / unknown / ambiguous are never carried
    if (!Object.prototype.hasOwnProperty.call(obligations, taskId)) continue; // not currently owned
    // (S72-A-T01 / PO-S72-A-02, 台账 D1) carry and dependency satisfaction consume
    // THE SAME availability owner: an outcome whose produced output the consumer
    // execution basis cannot actually use is never carried, and it is never
    // silently degraded to `unknown` either — it is named as a carry candidate
    // whose output is unavailable, so the Task stays dispatchable (redo) instead
    // of producing the "producer cannot be re-dispatched / successor dependency
    // unprovable" dead end.
    if (!isAvailable(status.outcome)) {
      unavailableTaskIds.add(taskId);
      continue;
    }
    let entry: AcceptedOutcomeEntry;
    try {
      entry = toReplanAcceptedOutcomeInput(status.outcome);
    } catch (error) {
      if (error instanceof EffectiveOutcomeError) {
        barrierFail(`derived replanImpact.accepted_outcomes (unsubmitted impact, E2E-39 Case K): ${error.message}`);
      }
      throw error;
    }
    carryTaskIds.add(taskId);
    acceptedOutcomes.push(entry);
  }
  // Canonical order (task id): the same durable facts derive byte-identical
  // input regardless of the durable fact array order.
  acceptedOutcomes.sort((left, right) => (left.task_id < right.task_id ? -1 : left.task_id > right.task_id ? 1 : 0));
  return {
    previousPlanRef: previous.planRef,
    previousPlanDigest: previous.planDigest,
    carryTaskIds,
    invalidatedTaskIds: new Set<string>(),
    acceptedOutcomes,
    unavailableTaskIds,
  };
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
 * Index every Slice's durable PUBLISHED output (.agents/contracts/brain/automation/runtime.md#/entities/git-worktree-mechanical-ownership / E2E-37): a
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
    list.push({ sliceId, commitSha, changedFiles, planRef: planGeneration.planRef, planDigest: planGeneration.planDigest, verificationResultRef: planGeneration.verificationResultRef, workId: typeof validated.work_id === 'string' ? validated.work_id : undefined, subkind: validated.git_subkind === 'integration' ? 'integration' : 'candidate', factId: String(validated.fact_id) });
    bySlice.set(sliceId, list);
  }
  return bySlice;
}


/**
 * (S126-A-T01 / `tech-spec/contracts.md#/entities/restart-published-output-availability`,
 * `tech-spec/contracts.md#/entities/historical-output-availability-and-redo`)
 * The Slice-level accepted+integrated index the ONE produced-output availability
 * owner consumes.
 *
 * A Slice enters the index ONLY when:
 *   - it carries a FULLY envelope-validated `git_integration` fact (the same
 *     `buildPublishedOutputIndex` validation);
 *   - that fact binds an `accepted` Plan generation that is the CURRENT accepted
 *     generation or a strictly older member of its durable `plan_acceptance`
 *     succession chain (a foreign / wrong-generation publication never counts);
 *   - every such integration fact names the SAME integration commit (an
 *     ambiguous integration binding is NOT a grant);
 *   - its changed-path set is non-empty and canonical.
 *
 * The Slice's own integration commit is then the FIXED consumer basis for its
 * accepted outputs. Downstream dependency / readiness / carry faces no longer
 * re-read the later HEAD / worktree for it. An unavailable / ambiguous / foreign
 * fact simply omits the Slice: the existing per-file path (or its typed gap)
 * decides — never a fabricated grant.
 */
export function buildTrustedIntegratedSliceIndex(
  facts: readonly MesFactEnvelope[],
  published: ReadonlyMap<string, readonly PublishedSliceOutput[]>,
  succession: PlanSuccession | undefined,
  acceptedPlanRef: string,
  planDigest: string,
): ReadonlyMap<string, TrustedIntegratedSlice> {
  const result = new Map<string, TrustedIntegratedSlice>();
  for (const [sliceId, outputs] of published) {
    const stageId = sliceId.slice(0, sliceId.indexOf('-'));
    if (!/^S\d+$/.test(stageId)) continue;
    const integrations = outputs.filter(
      (output) => {
        if (output.subkind !== 'integration') return false;
        if (output.planRef === undefined || output.planDigest === undefined) return false;
        const outputGeneration: GenerationIdentity = {
          planRef: output.planRef,
          planDigest: output.planDigest,
          verificationResultRef: output.verificationResultRef,
        };
        // (S133-C-T04) Exact accepted-generation membership: two same-summary
        // generations are distinct; digest equality never collapses them.
        if (!generationInSuccession(outputGeneration, succession, acceptedPlanRef, planDigest)) return false;
        // 错血缘 / foreign Work identity never counts: the published integration
        // must name a REAL durable Work of THIS Slice's own lane AND that Work's
        // accepted binding must be the SAME exact generation as the integration
        // fact (a cross-generation splice is never supported).
        // (bounded runtime repair) The lane Work identity is compared through the
        // ONE alias normalizer (`execute/constants.ts#laneWorkIdFactForm`): the
        // durable spellings `mes:work:<stage>:<slice>:<tag>` and
        // `mes:fact:work:<stage>:<slice>:<tag>` name the SAME lane Work, so the
        // scope prefix is judged on the normalized FACT spelling — never by
        // re-typing the alias regex here. The durable Work-fact identity check
        // below stays EXACT (the anti-forgery half is unchanged).
        if (output.workId === undefined) return false;
        if (!laneWorkIdFactForm(output.workId).startsWith(`mes:fact:work:${stageId}:${sliceId}:`)) return false;
        return facts.some((fact) => {
          if (fact.fact_kind !== 'work') return false;
          if (fact.work_id !== output.workId) return false;
          if (fact.scope?.slice_id !== sliceId || fact.scope?.stage_id !== stageId) return false;
          return sameGenerationIdentity(factGenerationIdentity(fact), outputGeneration);
        });
      },
    );
    if (integrations.length === 0) continue;
    const commits = [...new Set(integrations.map((output) => output.commitSha))];
    if (commits.length !== 1) continue;
    const changed = [...new Set(integrations.flatMap((output) => output.changedFiles))];
    if (changed.length === 0) continue;
    const producer = integrations[0];
    if (producer.planRef === undefined || producer.planDigest === undefined) continue;
    const producerGeneration: GenerationIdentity = {
      planRef: producer.planRef,
      planDigest: producer.planDigest,
      verificationResultRef: producer.verificationResultRef,
    };
    // (S126-A-T01 / restart-published-output-availability「Git 与内容判据」)
    // ONLY a Slice that has REALLY obtained a durable CV PASS is "accepted and
    // integrated": the CV round is the independent proof the Slice's Task
    // Results were accepted and reviewed before integration. The round is read
    // from the INTEGRATING Work attempt itself (the same work-scoped read the
    // integration gate uses), so another attempt's PASS/FAIL never answers this
    // integration. A bare integration fact without CV never upgrades itself.
    //
    // (bounded runtime repair) The REAL lifecycle shape is a FINDINGS round that
    // a bounded repair answered with a FRESH CV PASS on the new basis — the
    // delivered S125-A relation is exactly that. "Every round must be PASS" would
    // therefore exclude a Slice that really holds a durable CV PASS, which
    // contradicts this entity's own acceptance criterion. The judgement is the
    // ONE the freeze precheck already owns: at least one PASS round AND every
    // NON-PASS round durably adjudicated by an ACCEPTED `finding_disposition`
    // (`cv-result.ts#cvRoundIsDurablyAdjudicated`; the S110 counterexample — a
    // FINDINGS round with zero disposition — stays a named refusal).
    // (S133-C-T04) CV support must also belong to the producer's exact accepted
    // generation: a same-summary generation's CV round is never this integration's
    // support evidence.
    const laneEvidenceFacts = facts.filter((fact) => {
      if (
        fact.fact_kind === 'result' &&
        typeof fact.work_id === 'string' &&
        fact.work_id !== producer.workId
      ) {
        return false;
      }
      if (fact.fact_kind === 'result') {
        const binding = fact.plan_binding;
        if (binding !== undefined && binding.binding_stage === 'accepted') {
          if (!sameGenerationIdentity(factGenerationIdentity(fact), producerGeneration)) return false;
        }
      }
      return true;
    });
    const cv = readCvBasis(laneEvidenceFacts, { stage_id: stageId, slice_id: sliceId });
    const hasPassRound = cv.items.some((item) => item.verdict === 'PASS');
    const undecidedNonPassRound = cv.items.some(
      (item) => item.verdict !== 'PASS' && !cvRoundIsDurablyAdjudicated(laneEvidenceFacts, item),
    );
    if (!hasPassRound || undecidedNonPassRound) continue;
    result.set(sliceId, {
      sliceId,
      integrationCommit: commits[0],
      changedFiles: changed,
      planRef: producer.planRef,
      planDigest: producer.planDigest,
      ...(producer.verificationResultRef !== undefined
        ? { verificationResultRef: producer.verificationResultRef }
        : {}),
      ...(producer.workId !== undefined ? { workId: producer.workId } : {}),
      integrationFactIds: [...new Set(integrations.map((entry) => entry.factId).filter((id): id is string => typeof id === 'string'))].sort(),
    });
  }
  return result;
}

/**
 * (S133-B-T01 / `tech-spec/contracts.md#/entities/slice-dependency-and-task-order`,
 * `status-read-face-currentness-contract`) The ONE projection of the accepted
 * Plan's Slice prerequisite cells consumed by readiness, work-item, lane.start,
 * task.start and JIT. Built from the digest-verified per-Slice obligation
 * fingerprint so every consumer reads the SAME task ids, Slice depends_on and
 * task-level dependency declarations.
 */
export interface SlicePrerequisiteTaskProjection {
  readonly task_id: string;
  readonly obligation_state: PlanTaskObligationState;
  readonly verification_refs: readonly string[];
  readonly dependencies: readonly string[] | null;
  readonly blocked_by: readonly string[] | null;
}

export interface SlicePrerequisiteSliceProjection {
  readonly slice_id: string;
  readonly depends_on: readonly string[];
  readonly task_ids: readonly string[];
  readonly tasks: readonly SlicePrerequisiteTaskProjection[];
}

export interface SlicePrerequisitePlanProjection {
  readonly slices: Readonly<Record<string, SlicePrerequisiteSliceProjection>>;
  /** True when ANY Task declares task-level dependency cells (legacy plan shape). */
  readonly has_legacy_task_edges: boolean;
}

export function buildSlicePrerequisitePlanProjection(
  fingerprints: {
    readonly slices: Readonly<
      Record<
        string,
        {
          readonly slice_id: string;
          readonly depends_on: readonly string[];
          readonly task_ids: readonly string[];
          readonly tasks: readonly {
            readonly task_id: string;
            readonly obligation_state: PlanTaskObligationState;
            readonly verification_refs: readonly string[];
            readonly dependencies: readonly string[] | null;
            readonly blocked_by: readonly string[] | null;
          }[];
        }
      >
    >;
  },
): SlicePrerequisitePlanProjection {
  const slices: Record<string, SlicePrerequisiteSliceProjection> = {};
  let hasLegacyTaskEdges = false;
  for (const [key, slice] of Object.entries(fingerprints.slices)) {
    const tasks = slice.tasks.map((task) => {
      if (task.dependencies !== null || task.blocked_by !== null) hasLegacyTaskEdges = true;
      return {
        task_id: task.task_id,
        obligation_state: task.obligation_state,
        verification_refs: [...task.verification_refs],
        dependencies: task.dependencies === null ? null : [...task.dependencies],
        blocked_by: task.blocked_by === null ? null : [...task.blocked_by],
      };
    });
    const sliceId = slice.slice_id ?? key;
    slices[sliceId] = {
      slice_id: sliceId,
      depends_on: [...slice.depends_on],
      task_ids: [...slice.task_ids],
      tasks,
    };
  }
  return { slices, has_legacy_task_edges: hasLegacyTaskEdges };
}

export function planTaskObligationsOf(
  plan: SlicePrerequisitePlanProjection,
): Record<string, PlanTaskObligationInput> {
  const obligations: Record<string, PlanTaskObligationInput> = {};
  for (const slice of Object.values(plan.slices)) {
    for (const task of slice.tasks) {
      obligations[task.task_id] = {
        obligation_state: task.obligation_state,
        verification_refs: [...task.verification_refs],
      };
    }
  }
  return obligations;
}

export interface SlicePrerequisiteEvaluation {
  readonly satisfied: boolean;
  /** Known waiting reasons (predecessor not yet integrated/accepted/seam-proven). */
  readonly waiting: readonly string[];
  /** Missing / contradictory evidence reasons (unprovable prerequisites). */
  readonly unprovable: readonly string[];
  readonly detail?: string;
  /** (S133-B-T04) Canonical re-readable evidence refs of the satisfied prerequisites. */
  readonly evidence_refs: readonly string[];
}

export interface SlicePrerequisiteEvaluationInput {
  readonly sliceId: string;
  readonly plan: SlicePrerequisitePlanProjection;
  readonly durableFacts: readonly MesFactEnvelope[];
  readonly acceptedPlanRef: string;
  readonly planDigest: string;
  readonly consumerBasis: { readonly head: string; readonly worktree: string };
  readonly obligations?: Readonly<Record<string, PlanTaskObligationInput>>;
  readonly gitRoot: string;
  readonly replanImpact?: ClassifySliceProofImpactInput;
  readonly projectedReplanImpact?: ClassifySliceProofImpactInput;
  readonly narrowCarriedSlices?: readonly string[];
}

function commitIsReadable(gitRoot: string, commitSha: string): boolean {
  try {
    execFileSync('git', ['cat-file', '-e', `${commitSha}^{commit}`], {
      cwd: gitRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * (S133-B-T01) The ONE Slice-prerequisite evaluator. New-plan Slice `depends_on`
 * edges require the WHOLE predecessor Slice: implementation half via trusted
 * acceptance+integration (or the derived narrow-carry conclusion) and pure/mixed
 * seam half re-proven in the consumer basis; consumer baseline must contain the
 * trusted integration commit. Legacy task-level cross-Slice edges keep the
 * original-producer effective-outcome / availability rule; same-Slice edges
 * never participate in output availability.
 */
export function resolveSlicePrerequisitesInConsumerBasis(
  input: SlicePrerequisiteEvaluationInput,
): SlicePrerequisiteEvaluation {
  const { sliceId, plan, durableFacts, acceptedPlanRef, planDigest, consumerBasis, gitRoot } = input;
  const obligations = input.obligations ?? planTaskObligationsOf(plan);
  const target = plan.slices[sliceId];
  if (target === undefined) {
    return { satisfied: false, waiting: [], unprovable: [`planned Slice ${JSON.stringify(sliceId)} is not in the accepted Plan projection`], detail: `unprovable: planned Slice ${JSON.stringify(sliceId)} is not in the accepted Plan projection`, evidence_refs: [] };
  }
  const waiting: string[] = [];
  const unprovable: string[] = [];
  const narrowCarried = new Set(input.narrowCarriedSlices ?? []);
  const evidenceSet = new Set<string>();
  const resolveEvidence = (dependencyTaskId: string) =>
    resolveDependencyEvidenceInConsumerBasis({
      dependencyTaskId,
      durableFacts,
      acceptedPlanRef,
      planDigest,
      consumerBasis,
      obligations,
      gitRoot,
      replanImpact: input.replanImpact,
      projectedReplanImpact: input.projectedReplanImpact,
      narrowCarriedSlices: input.narrowCarriedSlices,
    });

  const addLegacyEdgeFailures = (): void => {
    for (const task of target.tasks) {
      const deps = task.dependencies === null ? [] : task.dependencies;
      for (const depTaskId of deps) {
        const depSlice = depTaskId.slice(0, depTaskId.lastIndexOf('-'));
        const sameSlice = depSlice === sliceId;
        const depObligation = obligations[depTaskId];
        if (sameSlice && depObligation?.obligation_state !== 'EXISTING_SEAM') continue;
        let satisfied = false;
        try {
          const evidence = resolveEvidence(depTaskId);
          satisfied = evidence.satisfied;
          if (satisfied) for (const ref of evidence.evidence_refs) evidenceSet.add(ref);
        } catch (error) {
          if (!(error instanceof SuccessorBarrierError)) throw error;
          unprovable.push(`predecessor Task ${depTaskId} of Slice ${depSlice} cannot be judged in consumer basis ${consumerBasis.head} @ ${JSON.stringify(consumerBasis.worktree)}: ${error.message}`);
          continue;
        }
        if (satisfied) continue;
        if (depObligation?.obligation_state === 'EXISTING_SEAM') {
          waiting.push(`predecessor Task ${depTaskId} (EXISTING_SEAM) of Slice ${depSlice} is not re-proven in consumer basis ${consumerBasis.head} @ ${JSON.stringify(consumerBasis.worktree)}`);
          continue;
        }
        if (sameSlice) continue;
        const hasAcceptedOutcome = durableFacts.some(
          (fact) =>
            fact.scope?.task_id === depTaskId &&
            (fact.fact_kind === 'result' || (fact.fact_kind === 'task' && fact.task_status === DURABLE_ACCEPTED_TASK_STATUS)),
        );
        if (!hasAcceptedOutcome) {
          waiting.push(`predecessor Task ${depTaskId} of Slice ${depSlice} has no durable accepted outcome yet`);
        } else {
          unprovable.push(`predecessor Task ${depTaskId} of Slice ${depSlice} has an accepted outcome whose produced output is not proven available in consumer basis ${consumerBasis.head} @ ${JSON.stringify(consumerBasis.worktree)}`);
        }
    }
    }
  };

  if (plan.has_legacy_task_edges) {
    addLegacyEdgeFailures();
  } else {
    // New-plan Slice-level prerequisite: the WHOLE predecessor Slice.
    for (const predecessorId of [...new Set(target.depends_on)]) {
      if (predecessorId === sliceId) {
        unprovable.push(`Slice ${sliceId} declares depends_on itself`);
        continue;
      }
      const predecessor = plan.slices[predecessorId];
      if (predecessor === undefined) {
        unprovable.push(`Slice ${sliceId} declares depends_on ${predecessorId}, which is not declared by the accepted Plan`);
        continue;
      }
      const implementationTasks = predecessor.tasks.filter((task) => task.obligation_state !== 'EXISTING_SEAM');
      const seamTasks = predecessor.tasks.filter((task) => task.obligation_state === 'EXISTING_SEAM');

      let implementationSatisfied = implementationTasks.length === 0 || narrowCarried.has(predecessorId);
      if (!implementationSatisfied) {
        let published: ReadonlyMap<string, readonly PublishedSliceOutput[]>;
        let succession: PlanSuccession | undefined;
        let successionError: string | undefined;
        try {
          published = buildPublishedOutputIndex(durableFacts);
        } catch (error) {
          published = new Map();
          successionError = error instanceof Error ? error.message : String(error);
        }
        try {
          succession = resolvePlanSuccession(durableFacts, { planRef: acceptedPlanRef, planDigest });
        } catch (error) {
          if (!(error instanceof EffectiveOutcomeError)) throw error;
          successionError = successionError ?? error.message;
        }
        if (successionError !== undefined) {
          unprovable.push(`predecessor Slice ${predecessorId} published-output evidence cannot be read: ${successionError}`);
        } else {
          let trusted: ReadonlyMap<string, TrustedIntegratedSlice> = new Map();
          try {
            trusted = buildTrustedIntegratedSliceIndex(durableFacts, published, succession, acceptedPlanRef, planDigest);
          } catch (error) {
            if (!(error instanceof SuccessorBarrierError) && !(error instanceof EffectiveOutcomeError)) throw error;
            unprovable.push(`predecessor Slice ${predecessorId} trusted-acceptance index cannot be read: ${error.message}`);
          }
          const integrated = trusted.get(predecessorId);
          if (integrated !== undefined) {
            const currentIdentity = {
              planRef: acceptedPlanRef,
              planDigest,
              verificationResultRef: succession?.currentResolved
                ? succession.generations[0]?.verificationResultRef
                : undefined,
            };
            const integratedIsCurrent = sameGenerationIdentity(
              {
                planRef: integrated.planRef,
                planDigest: integrated.planDigest,
                verificationResultRef: integrated.verificationResultRef,
              },
              currentIdentity,
            );
            let effectiveCarry = integratedIsCurrent || narrowCarried.has(predecessorId);
            if (!effectiveCarry) {
              try {
                effectiveCarry = implementationTasks.every((task) =>
                  isDependencySatisfiedInConsumerBasis({
                    dependencyTaskId: task.task_id,
                    durableFacts,
                    acceptedPlanRef,
                    planDigest,
                    consumerBasis,
                    obligations,
                    gitRoot,
                    replanImpact: input.replanImpact,
                    projectedReplanImpact: input.projectedReplanImpact,
                    narrowCarriedSlices: input.narrowCarriedSlices,
                  }),
                );
              } catch (error) {
                if (!(error instanceof SuccessorBarrierError)) throw error;
                effectiveCarry = false;
              }
            }
            if (!commitIsReadable(gitRoot, integrated.integrationCommit)) {
              unprovable.push(`predecessor Slice ${predecessorId} integration commit ${integrated.integrationCommit} is unreadable in Git`);
            } else if (!effectiveCarry) {
              unprovable.push(`predecessor Slice ${predecessorId} older-generation trusted integration is not proven carried into the current accepted Plan (narrow carry / §2.0 full projection unproven)`);
            } else if (!isCommitContained(gitRoot, integrated.integrationCommit, consumerBasis.head)) {
              waiting.push(`predecessor Slice ${predecessorId} integration commit ${integrated.integrationCommit} is not contained in the consumer basis ${consumerBasis.head} @ ${JSON.stringify(consumerBasis.worktree)}`);
            } else {
              implementationSatisfied = true;
            }
          } else {
            const outputs = published.get(predecessorId) ?? [];
            const integrations = outputs.filter((output) => output.subkind === 'integration');
            const rawIntegrationFacts = durableFacts.filter(
              (fact) =>
                fact.fact_kind === 'git' &&
                fact.git_subkind === 'integration' &&
                fact.scope?.slice_id === predecessorId,
            );
            if (integrations.length === 0) {
              if (rawIntegrationFacts.length > 0) {
                unprovable.push(`predecessor Slice ${predecessorId} carries an integration fact without a usable canonical publication (changed_files / binding unprovable)`);
              } else if (outputs.some((output) => output.subkind === 'candidate')) {
                waiting.push(`predecessor Slice ${predecessorId} has only a candidate publication (not integrated yet)`);
              } else {
                waiting.push(`predecessor Slice ${predecessorId} has no durable integration fact yet`);
              }
            } else {
              const commits = [...new Set(integrations.map((output) => output.commitSha))];
              if (commits.length !== 1) {
                unprovable.push(`predecessor Slice ${predecessorId} has ambiguous integration commits ${commits.join(', ')}`);
              } else if (!commitIsReadable(gitRoot, commits[0])) {
                unprovable.push(`predecessor Slice ${predecessorId} integration commit ${commits[0]} is unreadable in Git`);
              } else if (
                integrations.some((output) => {
                  if (output.planRef === undefined || output.planDigest === undefined) return true;
                  return !generationInSuccession(
                    {
                      planRef: output.planRef,
                      planDigest: output.planDigest,
                      verificationResultRef: output.verificationResultRef,
                    },
                    succession,
                    acceptedPlanRef,
                    planDigest,
                  );
                })
              ) {
                unprovable.push(`predecessor Slice ${predecessorId} integration fact binds a foreign or wrong accepted generation`);
              } else if (
                integrations.some((output) => {
                  if (output.workId === undefined) return true;
                  const stageId = predecessorId.slice(0, predecessorId.indexOf('-'));
                  if (!laneWorkIdFactForm(output.workId).startsWith(`mes:fact:work:${stageId}:${predecessorId}:`)) return true;
                  return !durableFacts.some((fact) => {
                    if (fact.fact_kind !== 'work') return false;
                    if (fact.work_id !== output.workId) return false;
                    if (fact.scope?.slice_id !== predecessorId || fact.scope?.stage_id !== stageId) return false;
                    return sameGenerationIdentity(factGenerationIdentity(fact), {
                      planRef: output.planRef,
                      planDigest: output.planDigest,
                      verificationResultRef: output.verificationResultRef,
                    });
                  });
                })
              ) {
                unprovable.push(`predecessor Slice ${predecessorId} integration fact has missing or foreign Work lineage`);
              } else {
                // Structural integration evidence is coherent; the trusted index
                // still requires a durable CV PASS tied to this exact generation.
                waiting.push(`predecessor Slice ${predecessorId} has integration evidence but its trusted acceptance (CV PASS) is not proven yet`);
              }
            }
          }
        }
      }
      if (implementationSatisfied && implementationTasks.length > 0) {
        let collected = 0;
        for (const task of implementationTasks) {
          try {
            const evidence = resolveEvidence(task.task_id);
            if (!evidence.satisfied) continue;
            for (const ref of evidence.evidence_refs) {
              evidenceSet.add(ref);
              collected += 1;
            }
          } catch (error) {
            if (!(error instanceof SuccessorBarrierError)) throw error;
          }
        }
        if (collected === 0) {
          const integrationIds = durableFacts
            .filter(
              (fact) =>
                fact.fact_kind === 'git' &&
                fact.git_subkind === 'integration' &&
                fact.scope?.slice_id === predecessorId &&
                typeof fact.fact_id === 'string',
            )
            .map((fact) => String(fact.fact_id))
            .sort();
          for (const ref of integrationIds) evidenceSet.add(ref);
        }
      }

      let seamsSatisfied = true;
      for (const seamTask of seamTasks) {
        let seamOk = false;
        try {
          const evidence = resolveEvidence(seamTask.task_id);
          seamOk = evidence.satisfied;
          if (seamOk) for (const ref of evidence.evidence_refs) evidenceSet.add(ref);
        } catch (error) {
          if (!(error instanceof SuccessorBarrierError)) throw error;
          seamsSatisfied = false;
          unprovable.push(`predecessor Slice ${predecessorId} EXISTING_SEAM Task ${seamTask.task_id} cannot be judged in consumer basis ${consumerBasis.head} @ ${JSON.stringify(consumerBasis.worktree)}: ${error.message}`);
          continue;
        }
        if (!seamOk) {
          seamsSatisfied = false;
          waiting.push(`predecessor Slice ${predecessorId} EXISTING_SEAM Task ${seamTask.task_id} is not re-proven in consumer basis ${consumerBasis.head} @ ${JSON.stringify(consumerBasis.worktree)}`);
        }
      }
      if (!implementationSatisfied && implementationTasks.length > 0) {
        // If no specific reason was recorded yet (e.g. trusted index omitted for
        // an unclassified reason), keep a fail-closed named gap.
        const named = [...waiting, ...unprovable].some((entry) => entry.includes(`Slice ${predecessorId}`));
        if (!named) unprovable.push(`predecessor Slice ${predecessorId} does not prove whole-Slice trusted acceptance+integration or valid narrow carry`);
      }
      void seamsSatisfied;
    }
  }

  if (waiting.length === 0 && unprovable.length === 0) {
    return { satisfied: true, waiting, unprovable, evidence_refs: [...evidenceSet].sort() };
  }
  const parts: string[] = [];
  if (waiting.length > 0) parts.push(`waiting: ${waiting.join('; ')}`);
  if (unprovable.length > 0) parts.push(`unprovable: ${unprovable.join('; ')}`);
  return {
    satisfied: false,
    waiting,
    unprovable,
    detail: `Slice ${sliceId} prerequisites not satisfied in consumer basis ${consumerBasis.head} @ ${JSON.stringify(consumerBasis.worktree)} — ${parts.join(' | ')}`,
    evidence_refs: [...evidenceSet].sort(),
  };
}

/**
 * (S94-G-T01 / PO-S94-G-01, PO-S94-G-02) Index every DURABLE accepted Result's
 * per-file acceptance anchors, keyed by path — restricted to the ONE EFFECTIVE
 * acceptance of each Task and to accepted-Plan generations that belong to the
 * CURRENT accepted generation's durable succession chain.
 *
 * The Authority requirement is that a predecessor's real output be ACTUALLY
 * AVAILABLE in the consumer workspace, and that a shared file it published can be
 * carried forward by a LATER accepted Result of the SAME Stage
 * (`tech-spec/contracts.md#/entities/restart-published-output-availability`
 * 「严格内容命中、显式零文件成果和已有后续真实 Task 接纳的承接各沿用原判据」).
 * A Plan generation change that leaves the predecessor's Task untouched is exactly
 * the case where this proof must keep working, so the index is NOT filtered to the
 * literal current generation:
 *
 *   - the accepted Result must be the Task's CURRENT effective acceptance as the
 *     ONE effective-outcome owner resolves it (Plan succession + Work lineage +
 *     the durable disposition carry relation). A superseded / history-only /
 *     ambiguous acceptance is never a claim about what the consumer basis really
 *     carries;
 *   - its accepted-Plan generation must be the CURRENT generation or a strictly
 *     older member of the durable `plan_acceptance` succession chain. A Result
 *     bound to a generation OUTSIDE that chain is a foreign generation (链外) and
 *     proves nothing — the chain is the ONE succession source, never a timestamp
 *     or a "same Plan ref" guess;
 *   - the carrying acceptance must ITSELF be current under the ONE currentness
 *     owner (`classifyEffectiveOutcome`) and the SAME resolved pairwise
 *     classification this call was given: an acceptance bound to the current
 *     generation, an older-generation acceptance that classification provably
 *     carries forward, or an older-generation acceptance of a Slice this SAME
 *     derivation has already proven narrowly carried (`establishedCarriedSlices`).
 *     An INVALIDATED acceptance WITHOUT such an established narrow-carry proof
 *     (the file's later bytes came from work this revision must actually redo) and
 *     an acceptance whose currentness cannot be established at all are equally
 *     never a carry proof — the second case is what makes the DERIVED
 *     (unsubmitted) branch fail closed instead of answering differently just
 *     because no classification was submitted.
 *
 * No second impact / currentness semantics is introduced: the generation chain is
 * `resolvePlanSuccession`'s own output, the acceptance choice is
 * `resolveEffectiveOutcomes`'s own output, and the currentness verdict is the ONE
 * `classifyEffectiveOutcome` owner applied to the ALREADY-RESOLVED classification
 * (the submitted one; without a submitted classification only a same-generation
 * acceptance is provably current, so a cross-generation carrying acceptance stays
 * fail-closed — `deriveImpactCarryIndex` builds no invalidation face of its own).
 */
function buildLaterAcceptedOutputIndex(
  perTask: ReadonlyMap<string, TaskEffectiveStatus>,
  succession: PlanSuccession,
  acceptedPlanRef: string,
  planDigest: string,
  impact: ImpactCarryIndex | undefined,
  /**
   * (read-closure currentness) The Slice ids the SAME derivation has already
   * proven carried. Their older-generation acceptances are CURRENT by that
   * established conclusion, so they may vouch for a shared file; a Slice that is
   * not established carried never does (fail closed). Absent ⇒ the pre-existing
   * same-generation-only rule.
   */
  establishedCarriedSlices: ReadonlySet<string> = new Set(),
): Map<string, LaterAcceptedOutput[]> {
  const byFile = new Map<string, LaterAcceptedOutput[]>();
  // The accepted-Plan succession chain of THIS generation (current + the strictly
  // older generations it durably supersedes). `currentResolved === false` is the
  // legacy no-relation fallback: only the current generation is legitimate there.
  // matched by EXACT generation identity (Plan ref + digest + verification_result_ref),
  // never by digest alone. currentResolved === false is the legacy no-relation fallback.
  for (const [taskId, status] of perTask) {
    if (status.kind !== 'effective') continue;
    const outcome = status.outcome;
    if (outcome.resultFactKind !== 'result') continue;
    const resultRef = outcome.resultRef;
    if (typeof resultRef !== 'string' || !resultRef.startsWith('mes:result:')) continue;
    if (outcome.planRef === undefined || outcome.planDigest === undefined) continue;
    if (!generationInSuccession({ planRef: outcome.planRef, planDigest: outcome.planDigest, verificationResultRef: outcome.verificationResultRef }, succession, acceptedPlanRef, planDigest)) continue;
    // The carrying acceptance must itself be CURRENT under the ONE currentness
    // owner and the same resolved classification: current generation, or an
    // older-generation acceptance this SAME derivation has already proven carried
    // (`establishedCarriedSlices`). A `valid` classification and an ESTABLISHED
    // narrow-carry conclusion for the acceptance's own Slice are the two sufficient
    // currentness proofs; an explicitly INVALIDATED acceptance WITHOUT such a proof
    // never vouches (the invariant "显式失效且无承接证明的接纳永不背书" stays), and
    // neither does one whose currentness is not established at all (no submitted
    // classification and no established carry conclusion ⇒ fail closed here instead
    // of answering differently merely because no classification was submitted).
    const classification = classifyEffectiveOutcome(outcome, acceptedPlanRef, planDigest, impact);
    if (classification !== 'valid' && !establishedCarriedSlices.has(outcome.sliceId)) continue;
    // An EXECUTE acceptance only: the outcome must carry the closed execution
    // identity (canonical Task + Slice + Work) — a Review-family `result` view
    // shares the fact kind but never a task identity, so it can never stand in for
    // a Task's accepted output here.
    if (!MES_TASK_ID_RE.test(taskId)) continue;
    const stageId = taskId.slice(0, taskId.indexOf('-'));
    const sliceId = outcome.sliceId;
    if (!/^S\d+$/.test(stageId)) continue;
    if (typeof sliceId !== 'string' || sliceId.length === 0) continue;
    // The SAME alias normalizer the accepted+integrated index uses: both durable
    // lane Work spellings name ONE Work (`execute/constants.ts#laneWorkIdFactForm`).
    if (!laneWorkIdFactForm(outcome.workId).startsWith(`mes:fact:work:${stageId}:${sliceId}:`)) continue;
    if (!/^[0-9a-f]{40}$/.test(outcome.gitHead)) continue;
    const digests = outcome.producedFileDigests;
    if (digests === undefined || digests.length !== outcome.producedFiles.length) continue;
    if (outcome.producedFiles.length === 0) continue;
    for (const [index, file] of outcome.producedFiles.entries()) {
      const digest = digests[index];
      if (!isCanonicalRootRelativeRef(file)) continue;
      if (digest !== null && (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest))) continue;
      const list = byFile.get(file) ?? [];
      list.push({
        file,
        digest,
        resultRef,
        taskId,
        workId: outcome.workId,
        stageId,
        sliceId,
        planRef: outcome.planRef,
        planDigest: outcome.planDigest,
        ...(outcome.verificationResultRef !== undefined ? { verificationResultRef: outcome.verificationResultRef } : {}),
        basisHead: outcome.gitHead,
      });
      byFile.set(file, list);
    }
  }
  return byFile;
}

/**
 * (S97-B-T01 / PO-S97-B-01, PO-S97-B-02) Does the CURRENT durable relation hold
 * an accepted outcome of a STRICTLY OLDER accepted-Plan generation that the
 * current accepted Plan still owns? Only such an outcome needs the pairwise
 * carry / invalidate proof; a relation with no older-generation outcome keeps
 * the existing same-generation behaviour untouched.
 */
function hasOlderGenerationCarryCandidate(
  perTask: ReadonlyMap<string, TaskEffectiveStatus>,
  obligations: Readonly<Record<string, PlanTaskObligationInput>>,
  acceptedPlanRef: string,
  planDigest: string,
): boolean {
  for (const [taskId, status] of perTask) {
    if (status.kind !== 'effective') continue;
    if (!Object.prototype.hasOwnProperty.call(obligations, taskId)) continue;
    const outcome = status.outcome;
    const samePlanContent = outcome.planRef === acceptedPlanRef && outcome.planDigest === planDigest;
    if (samePlanContent && outcome.generationCurrent !== false) continue;
    return true;
  }
  return false;
}

/**
 * (S97-B-T01 / PO-S97-B-01, PO-S97-B-02) The Execute transaction consumes the
 * SAME public full-projection derivation entry the Stage readiness seam consumes
 * (`execute/slice-proof-projection.ts#deriveSliceProofImpact` — it derives the
 * pairwise previous / candidate input from the durable fact closure + the two
 * EXACT digest-verified Plan blobs, each read at its OWN `plan_acceptance` Git
 * basis; H-1..H-7). The entry is invoked by the transaction handler (the module
 * graph places the derivation above this pure seam), and the barrier RE-BINDS
 * its Stage-level `execution_binding` to the CURRENT lane Work identity (contract
 * §8: an execution transaction with a unique lane Work keeps the lane identity,
 * candidate full equality preserved) before re-closing it through the SAME
 * `resolveImpactCarryIndex` chain and handing it to the ONE classifier.
 *
 * Returns `undefined` when no projection was supplied or when its candidate
 * generation is NOT the lane's own binding — the caller then keeps the EXISTING
 * E2E-39 Case K minimal derivation byte-identically. Neither this seam nor the
 * handler ever hand-assembles a projection, guesses, or degrades an unprovable
 * input to `unknown`.
 */
function rebindProjectedImpact(
  raw: ClassifySliceProofImpactInput | undefined,
  args: {
    readonly acceptedPlanRef: string;
    readonly planDigest: string;
    readonly workId: string | undefined;
    readonly basis: { readonly head: string; readonly worktree: string; readonly branch?: string };
  },
): ClassifySliceProofImpactInput | undefined {
  if (raw === undefined) return undefined;
  if (raw.candidate.plan_ref !== args.acceptedPlanRef || raw.candidate.plan_digest !== args.planDigest) return undefined;
  const workId = args.workId ?? raw.execution_binding.work_id;
  const gitBasis = {
    head: args.basis.head,
    branch: args.basis.branch ?? raw.execution_binding.git_basis.branch,
    worktree: args.basis.worktree,
  };
  return {
    ...raw,
    execution_binding: { plan_ref: raw.execution_binding.plan_ref, work_id: workId, git_basis: { ...gitBasis } },
    previous: { ...raw.previous, work_id: workId, git_basis: { ...gitBasis } },
    candidate: { ...raw.candidate, work_id: workId, git_basis: { ...gitBasis } },
  };
}

/**
 * (S97-B-T01 / PO-S97-B-01) H-3 closure at the transaction boundary: a
 * caller-submitted projection's per-Task `proof_obligation_ids` is
 * authoritative ONLY when it equals the digest-verified accepted Plan's own
 * derived PO set (the SAME per-Task pointer projection the JIT dispatch face
 * uses). The comparison runs only when the full projection is derivable, so the
 * existing E2E-39 Case G/H/J/K submission behaviour (and every fixture without a
 * provable exact blob) is unchanged — a PO set the derivation cannot corroborate
 * is never silently preferred, and a mismatch is a typed no-write.
 */
function assertSubmittedProjectionObligations(
  raw: unknown,
  derived: ClassifySliceProofImpactInput | undefined,
): void {
  if (derived === undefined || !isObject(raw)) return;
  for (const sideName of ['previous', 'candidate'] as const) {
    const side = isObject(raw[sideName]) ? (raw[sideName] as Record<string, unknown>) : undefined;
    const tasks = side?.tasks;
    if (!Array.isArray(tasks)) continue;
    const derivedTasks = new Map(derived[sideName].tasks.map((task) => [task.task_id, task] as const));
    for (const entry of tasks) {
      if (!isObject(entry) || typeof entry.task_id !== 'string') continue;
      const derivedTask = derivedTasks.get(entry.task_id);
      if (derivedTask === undefined) continue;
      const submitted = entry.proof_obligation_ids;
      if (!Array.isArray(submitted) || submitted.some((id) => typeof id !== 'string')) continue;
      const expected = derivedTask.proof_obligation_ids;
      if (submitted.length === expected.length && submitted.every((id, index) => id === expected[index])) continue;
      barrierBindingFail(
        `replanImpact.${sideName} Task ${JSON.stringify(entry.task_id)} proof_obligation_ids ${JSON.stringify(submitted)} must equal the digest-verified accepted Plan's DERIVED PO set ${JSON.stringify(expected)} — a caller-submitted PO set that disagrees with the derivation is a forged projection input (H-3 / S97-B-T01), no-write`,
      );
    }
  }
}

/**
 * The ONE availability owner still decides whether a CLASSIFIED carry is
 * ACTUALLY usable in this consumer execution basis (PO-S72-A-02 台账 D1): a
 * carry candidate whose produced output is PROVABLY unavailable is not carried —
 * it is named as a decided redo, never re-classified by a second impact owner and
 * never released by a caller boolean.
 */
function withoutUnavailableCarry(
  index: ImpactCarryIndex,
  perTask: ReadonlyMap<string, TaskEffectiveStatus>,
  context: ProducedOutputAvailabilityContext,
): ImpactCarryIndex {
  const carryTaskIds = new Set<string>();
  const unavailableTaskIds = new Set<string>(index.unavailableTaskIds);
  for (const taskId of index.carryTaskIds) {
    const status = perTask.get(taskId);
    if (
      status !== undefined &&
      status.kind === 'effective' &&
      observeProducedOutputAvailability(status.outcome, context) === 'unavailable'
    ) {
      unavailableTaskIds.add(taskId);
      continue;
    }
    carryTaskIds.add(taskId);
  }
  return { ...index, carryTaskIds, unavailableTaskIds };
}

/**
 * (S94-G repair / PO-S94-G-01, PO-S94-G-02; S97-B-T01) The ONE settlement of
 * "which pairwise classification does THIS transaction use, and which
 * later-accepted index does that classification justify" — never a second one:
 *
 *   - a SUBMITTED `replanImpact` settles byte-identically to before: the index is
 *     the submitted-classification index and the decision is returned unchanged
 *     (only the caller's closed previous/candidate projections can reach the ONE
 *     pairwise classifier this way);
 *   - a SUPPLIED full projection (`projection`, S97-B-T01) is the SAME public
 *     derivation entry's closed previous/candidate input, re-bound to this lane
 *     Work identity and classified by the SAME ONE owner; that decision is
 *     filtered by the SAME availability owner (台账 D1). The later-accepted index
 *     it justifies is therefore the classified one, never a guessed one;
 *   - an UNSUBMITTED one without a projection is derived in-transaction
 *     (`deriveImpactCarryIndex`) and decides ONLY the currentness of the
 *     older-generation outcome the dependency itself is about — the E2E-39 Case
 *     K identity "carry == accepted_outcomes ids". It NEVER proves a LATER
 *     acceptance of an older generation current: the minimal derived form has no
 *     structured pairwise comparison face of its own, so it cannot decide
 *     invalidation at all. Deriving an empty `invalidatedTaskIds` and then
 *     letting every later acceptance of an older generation vouch for a shared
 *     file would release bytes whose carrying acceptance this revision must
 *     actually redo — a consumer would then admit output that the submitted form
 *     (N5) correctly refuses. With no durable invalidation face the minimal
 *     derived form therefore FAILS CLOSED on that proof instead of guessing: the
 *     later-accepted index it justifies is the same-generation index plus the
 *     older-generation acceptances of the Slices THIS SAME derivation has already
 *     proven narrowly carried (`establishedCarriedSlices`) — their currentness is
 *     that established conclusion, never a guess about the missing invalidation
 *     face.
 *
 * The `decision` shape is unchanged: the minimal derived form keeps
 * `invalidatedTaskIds` empty (nothing invalidated was PROVED), so an
 * older-generation outcome it did not carry stays `unknown` — a typed
 * fail-closed, never an automatic redo — and its carry set is the same finite
 * per-Task effective-outcome set as before. Only an ESTABLISHED narrow carry
 * admits an older-generation acceptance of its own Slice into the index, and the
 * SAME availability owner still decides whether that produced output is usable.
 */
function resolveImpactDecision(input: {
  readonly submitted: ImpactCarryIndex | undefined;
  /**
   * (S97-B-T01 / PO-S97-B-02) The SAME public derivation entry's closed pairwise
   * input, re-bound to the CURRENT lane binding and already closed by
   * `resolveImpactCarryIndex` — the transaction-internal form of the submitted
   * proof. When present (no submitted input), its classification IS the decision,
   * filtered by the SAME availability owner; the E2E-39 Case K minimal derivation
   * below stays the fallback for an input the derivation cannot prove.
   */
  readonly projection: ImpactCarryIndex | undefined;
  readonly perTask: ReadonlyMap<string, TaskEffectiveStatus>;
  readonly obligations: Readonly<Record<string, PlanTaskObligationInput>>;
  readonly succession: PlanSuccession;
  readonly acceptedPlanRef: string;
  readonly planDigest: string;
  /**
   * (S106-A-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 8 条) The
   * SAME established narrow-carry conclusion the readiness judgement derives
   * (`execute/lane.ts#deriveNarrowCarrySliceConclusions`). The later-accepted index
   * admits an older-generation acceptance of such a Slice whether the pairwise
   * classification calls it `unknown` or explicitly `invalidated`: the established
   * conclusion IS its currentness proof in this basis, and the SAME availability
   * owner still has to prove the produced output usable. A Slice that is NOT
   * established carried never vouches. Absent / empty ⇒ the pre-existing
   * same-generation-only rule.
   */
  readonly establishedCarriedSlices: ReadonlySet<string>;
  readonly availabilityContext: (
    laterAccepted: Map<string, LaterAcceptedOutput[]>,
  ) => ProducedOutputAvailabilityContext;
}): {
  readonly decision: ImpactCarryIndex | undefined;
  readonly laterAccepted: Map<string, LaterAcceptedOutput[]>;
  readonly derived: boolean;
} {
  const build = (impact: ImpactCarryIndex | undefined): Map<string, LaterAcceptedOutput[]> =>
    buildLaterAcceptedOutputIndex(
      input.perTask,
      input.succession,
      input.acceptedPlanRef,
      input.planDigest,
      impact,
      input.establishedCarriedSlices,
    );
  if (input.submitted !== undefined) {
    return { decision: input.submitted, laterAccepted: build(input.submitted), derived: false };
  }
  // (S97-B-T01 / PO-S97-B-02) The transaction-internal full-projection form:
  // the SAME public derivation entry the Stage readiness seam consumes produced
  // the pairwise previous / candidate input from durable facts + the two EXACT
  // digest-verified blobs, re-bound to this lane's Work identity and closed by
  // the SAME classifier. Its carry / invalidated decision is therefore the ONE
  // impact semantics (never a second classification), and the SAME availability
  // owner still excludes a carry whose produced output is unusable here.
  if (input.projection !== undefined) {
    const laterAccepted = build(input.projection);
    const context = input.availabilityContext(laterAccepted);
    return {
      decision: withoutUnavailableCarry(input.projection, input.perTask, context),
      laterAccepted,
      derived: true,
    };
  }
  // The derived form justifies ONLY the same-generation index: a cross-generation
  // acceptance's invalidation status is undecidable without the pairwise
  // projections, so it is never admitted as a carry proof here.
  const laterAccepted = build(undefined);
  if (!input.succession.currentResolved || input.succession.directPredecessor === undefined) {
    // A first generation carries no pairwise predecessor: nothing is derived.
    return { decision: undefined, laterAccepted, derived: false };
  }
  const context = input.availabilityContext(laterAccepted);
  const derived = deriveImpactCarryIndex(input.perTask, input.obligations, input.succession.directPredecessor, (outcome) =>
    observeProducedOutputAvailability(outcome, context) !== 'unavailable',
  );
  return { decision: derived, laterAccepted, derived: true };
}


/** The SHA-256 of one path's blob bytes at ONE Git basis (unreadable ⇒ undefined). */
function blobBytesDigestAtBasis(gitRoot: string, head: string, pathPart: string): string | undefined {
  const bytes = readBlobBufferAtBasis(gitRoot, head, pathPart);
  if (bytes === undefined) return undefined;
  return createHash('sha256').update(bytes).digest('hex');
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
  // (Framework Maintenance C2 ② / .agents/contracts/brain/automation/runtime.md#/entities/git-worktree-mechanical-ownership) The lane worktree must belong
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
 * (S94-F bounded repair) Whether the ACTUAL consumer worktree still carries the
 * REVIEWED committed bytes of one produced path at the claimed basis head.
 *
 * The published-output equivalence proof is a COMMITTED-objects proof (publish
 * commit blob vs consumer head blob). In the same-lane branch the execution
 * basis is that lane's ACTUAL worktree, so the proof may only stand in while the
 * worktree really carries those committed bytes for the produced path: a path
 * mutated after the commit (uncommitted bytes) or deleted from the worktree is
 * NOT the reviewed output and must fail closed. Read through the ONE
 * path-observation owner (no second, weaker absence fallback): an unreadable
 * path, a symlink escape or a deletion never satisfies this condition.
 */
function isWorktreeCarryingBasisBytes(
  gitRoot: string,
  worktreeRoot: string,
  head: string,
  file: string,
): boolean {
  const expected = blobBytesDigestAtBasis(gitRoot, head, file);
  if (expected === undefined) return false;
  const observation = observeProducedPathInWorktree(worktreeRoot, file);
  return observation.kind === 'content' && observation.digest === expected;
}

/**
 * (S94-G bounded repair) The CROSS-LANE counterpart of the physical guard above:
 * whether one produced path of the consumer basis is REALLY carried by the
 * consumer lane's ACTUAL worktree at the claimed basis head.
 *
 * The cross-lane availability proof is a committed-objects proof (publish commit
 * vs consumer head). Reading Git objects alone would still report the output as
 * usable while the consumer's working tree carries different (uncommitted) bytes
 * or the path was deleted there — neither is the reviewed output. The observation
 * goes through the ONE path-observation owner (never a bare `existsSync`): an
 * unreadable path / symlink escape is never a legal absence, and a recorded
 * DELETION is available only for a truly absent path whose basis blob is absent
 * too.
 */
function isWorktreeCarryingBasisFilePath(
  gitRoot: string,
  worktreeRoot: string,
  head: string,
  file: string,
  expectedDigest: string | null | undefined,
): boolean {
  const expected = blobBytesDigestAtBasis(gitRoot, head, file);
  const observation = observeProducedPathInWorktree(worktreeRoot, file);
  if (expected === undefined) return expectedDigest === null && observation.kind === 'absent';
  if (expectedDigest === null) return false;
  return observation.kind === 'content' && observation.digest === expected;
}

/**
 * 同一套 published-output 等值证明：验收后、发布前的 taskless bounded repair
 * 会让 durable `changed_file_digests` 仍指向验收时字节，而发布 commit 与 consumer
 * head 已经是修正后的字节。严格物理字节命中之外，逐文件还可在以下 5 个条件
 * 同时成立时证明产出仍可用：
 *   1. anchor 是非空内容摘要（记录删除永不获豁免）；
 *   2. 路径属于该 Slice 自己的 published `changed_files`；
 *   3. 发布 commit 与该路径在 consumer head 的 Git blob 完全一致
 *      （`isProducedPathUnchanged`；同 lane 不复用 cross-lane 的祖先关系）；
 *   4. 验收时字节在发布 lineage 的祖先里不可恢复；
 *   5. published Git fact 的 Work identity 等于可靠 Result 的 Work identity。
 * 另要求 published fact 与 Result 属于同一 accepted Plan generation；任何不可读、
 * 外来或不可证明的关系都 fail closed。
 */
/**
 * The durable Work-lineage index the published-output equivalence proof reads:
 * every VALIDATED `work` fact keyed by its `work_id` (unique resolution) and by
 * its own `fact_id` (`supersedes_work_ref` targets are fact ids).
 *
 * Only a fully closed MES envelope is indexed — a forged / partial Work shape
 * never certifies a lineage. Work facts are pure durable facts; nothing here
 * re-decides currentness (that stays the effective-outcome owner).
 */
interface WorkLineageIndex {
  readonly byWorkId: ReadonlyMap<string, readonly MesFactEnvelope[]>;
  readonly byFactId: ReadonlyMap<string, MesFactEnvelope>;
}

function buildWorkLineageIndex(durableFacts: readonly MesFactEnvelope[]): WorkLineageIndex {
  const byWorkId = new Map<string, MesFactEnvelope[]>();
  const byFactId = new Map<string, MesFactEnvelope>();
  const duplicatedFactIds = new Set<string>();
  for (const fact of durableFacts) {
    if (fact === null || typeof fact !== 'object' || Array.isArray(fact)) continue;
    if (fact.fact_kind !== 'work') continue;
    let validated: MesFactEnvelope;
    try {
      validated = validateMesFactEnvelope(fact);
    } catch {
      // A Work whose envelope cannot be trusted never becomes lineage evidence.
      continue;
    }
    const workId = validated.work_id;
    if (typeof workId !== 'string' || workId.length === 0) continue;
    const list = byWorkId.get(workId) ?? [];
    list.push(validated);
    byWorkId.set(workId, list);
    if (byFactId.has(validated.fact_id)) duplicatedFactIds.add(validated.fact_id);
    else byFactId.set(validated.fact_id, validated);
  }
  // A repeated `fact_id` with different bytes is not ONE relation: never resolve it.
  for (const factId of duplicatedFactIds) byFactId.delete(factId);
  return { byWorkId, byFactId };
}

/** A `work_id` resolves to its trusted Work fact only when EXACTLY one exists. */
function resolveWorkLineageNode(index: WorkLineageIndex, workId: string): MesFactEnvelope | undefined {
  const facts = index.byWorkId.get(workId);
  if (facts === undefined || facts.length !== 1) return undefined;
  return facts[0];
}

/**
 * (restart-published-output-availability「等值证明范围」) Whether the published
 * Work is a STRICT successor of the reliable Result's own Work on ONE legal,
 * unambiguous Work lineage — i.e. the published `git_candidate` / `git_integration`
 * fact was published by a later attempt (direct or multi-hop) of the SAME cycle,
 * Stage, Slice and accepted generation, never by an unrelated attempt.
 *
 * The proof is read-only and fail-closed: both `work_id`s must uniquely resolve
 * to a validated `work` fact; both must carry the SAME `workLineageKeyOf` (that
 * key IS the cycle / Stage / Slice / accepted-generation lineage); and walking
 * the published Work's OWN `supersedes_work_ref` chain backwards must reach the
 * Result Work with every hop inside that lineage. A missing / foreign / reversed
 * / branching / cyclic relation proves nothing (an ancestor that merely shares a
 * Slice, Plan digest, Git ancestry or publish time is never equivalence).
 */
function isSuccessorWorkOfPublishedOutput(
  index: WorkLineageIndex,
  publishedWorkId: string | undefined,
  resultWorkId: string,
): boolean {
  if (publishedWorkId === undefined || publishedWorkId === resultWorkId) return false;
  const published = resolveWorkLineageNode(index, publishedWorkId);
  const result = resolveWorkLineageNode(index, resultWorkId);
  if (published === undefined || result === undefined) return false;
  const lineageKey = workLineageKeyOf(published);
  if (lineageKey === undefined || lineageKey !== workLineageKeyOf(result)) return false;
  const visited = new Set<string>();
  let cursor = published;
  for (;;) {
    if (visited.has(cursor.fact_id)) return false; // directed cycle: never a lineage proof
    visited.add(cursor.fact_id);
    const predecessorRef = cursor.supersedes_work_ref;
    if (typeof predecessorRef !== 'string' || predecessorRef.length === 0) return false;
    const predecessor = index.byFactId.get(predecessorRef);
    if (predecessor === undefined) return false; // dangling / untrusted edge
    if (workLineageKeyOf(predecessor) !== lineageKey) return false; // cross-lineage hop
    if (predecessor.fact_id === result.fact_id) return true;
    cursor = predecessor;
  }
}

/**
 * 同一套 published-output 等值证明：验收后、发布前的 taskless bounded repair
 * 会让 durable `changed_file_digests` 仍指向验收时字节，而发布 commit 与 consumer
 * head 已经是修正后的字节。严格物理字节命中之外，逐文件还可在以下 5 个条件
 * 同时成立时证明产出仍可用：
 *   1. anchor 是非空内容摘要（记录删除永不获豁免）；
 *   2. 路径属于该 Slice 自己的 published `changed_files`；
 *   3. 发布 commit 与该路径在 consumer head 的 Git blob 完全一致
 *      （`isProducedPathUnchanged`；同 lane 不复用 cross-lane 的祖先关系）；
 *   4. 验收时字节在发布 lineage 的祖先里不可恢复；
 *   5. published Git fact 的 Work identity 是可靠 Result 自己的 Work，或是其同一
 *      Work lineage 上更晚的严格后继 Work（直接 / 多跳，见
 *      `isSuccessorWorkOfPublishedOutput`）。
 * 另要求 published fact 与 Result 属于同一 accepted Plan generation；任何不可读、
 * 外来或不可证明的关系都 fail closed。
 */
function isPublishedOutputEquivalenceProven(
  gitRoot: string,
  output: PublishedSliceOutput,
  record: EffectiveOutcome,
  consumerHead: string,
  file: string,
  digest: string | null,
  workLineage: WorkLineageIndex,
): boolean {
  if (!sameProducerProvenance(record, output)) return false;
  const producedByResultWork = output.workId !== undefined && output.workId === record.workId;
  const producedBySuccessorWork = isSuccessorWorkOfPublishedOutput(workLineage, output.workId, record.workId);
  if (!producedByResultWork && !producedBySuccessorWork) return false;
  return (
    digest !== null &&
    output.changedFiles.includes(file) &&
    isProducedPathUnchanged(gitRoot, output.commitSha, consumerHead, file) &&
    !isAnchorRecoverableInPublishedLineage(gitRoot, output.commitSha, file, digest)
  );
}

/**
 * (S72-A-T01 / PO-S72-A-02 and PO-S72-A-03, 台账 D1 — the ONE produced-output
 * availability owner) Whether one durable effective outcome's produced output is
 * ACTUALLY usable in the CONSUMER execution basis.
 *
 * This is the SINGLE availability decision the framework executes on: dependency
 * satisfaction (`resolveDependencyEvidenceFromIndex`, `isDependencySatisfiedInConsumerBasis`,
 * `execute.lane.start`) AND the cross-generation carry derivation
 * (`deriveImpactCarryIndex`) AND the ready-selection description
 * (`describeReadySelection`) all consume THIS function. There is no second
 * availability algorithm, no caller boolean and no reuse license: 成果存在但产出
 * 不可用 ⇒ 不 carry（该 Task 保持可派发）.
 *
 * The tri-state is deliberate, because "the consumer cannot use the output" and
 * "nothing proves anything here" are different facts and must not be collapsed:
 *
 *   - `available`   — a real read basis proves the produced output usable (strict
 *     byte / content anchor, explicit zero-file acceptance on the REAL consumer
 *     lane, the published-output equivalence proof, or a contained published
 *     output whose anchors hold at the output commit AND the consumer basis);
 *   - `unavailable` — a real read basis was consulted and the proof FAILED (the
 *     file is missing / the bytes differ / the consumer basis lacks the code /
 *     the consumer lane is not the real checked-out basis) ⇒ this Task's outcome
 *     is not reusable here: it stays dispatchable instead of blocking everything
 *     downstream of it;
 *   - `unproven`    — no read basis or a record gap (no canonical project root, a
 *     legacy record without acceptance-time content anchors, a producer Slice
 *     with no published output fact) ⇒ availability cannot be judged at all, so
 *     nothing is inferred in either direction (dependency stays fail-closed, the
 *     carry decision keeps its pre-D1 evidence).
 */
export type ProducedOutputAvailability = 'available' | 'unavailable' | 'unproven';

/** The read basis + indexes one availability observation consumes. */
export interface ProducedOutputAvailabilityContext {
  /** Canonical project root (READ basis of the availability proof). */
  readonly gitRoot: string | undefined;
  /** The consumer execution basis the output must be usable in. */
  readonly consumerBasis: { readonly head: string; readonly worktree: string };
  readonly published: Map<string, PublishedSliceOutput[]>;
  readonly laterAccepted: Map<string, LaterAcceptedOutput[]>;
  /** The durable Work lineage the published-output equivalence proof reads. */
  readonly workLineage: WorkLineageIndex;
  /**
   * (S126-A-T01) The Slice-level accepted+integrated index built from the SAME
   * durable facts. A Slice in this index presents its OWN integration commit as
   * its fixed consumer basis; downstream does NOT re-read a later HEAD / worktree
   * for it. Absent ⇒ every Slice keeps the pre-existing per-file condition.
   */
  readonly trustedIntegrated?: ReadonlyMap<string, TrustedIntegratedSlice>;
  /**
   * (S133-B T02 repair) Accepted declared Task order of the current Slice; used
   * only to prove that a later accepted same-Work/same-Slice Task is genuinely
   * later than the record whose output it carries forward. Absent ⇒ no
   * same-Work supersession (fail closed).
   */
  readonly taskOrder?: readonly string[];
}

export function observeProducedOutputAvailability(
  record: EffectiveOutcome,
  context: ProducedOutputAvailabilityContext,
): ProducedOutputAvailability {
  const { consumerBasis, published, laterAccepted, workLineage } = context;
  const gitRoot = context.gitRoot;
  // WITHOUT a real read basis there is nothing to read: availability cannot be
  // judged (neither proven nor disproven), so the observation is `unproven` and
  // no caller boolean / Git-basis string identity stands in for the read.
  if (gitRoot === undefined) return 'unproven';
  // (S126-A-T01 / restart-published-output-availability「Git 与内容判据」;
  // historical-output-availability-and-redo「已接纳且已集成的 Slice」)
  // An ACCEPTED AND INTEGRATED Slice's consumer basis is FIXED to its own trusted
  // integration commit: downstream confirms the prerequisite from that fact and
  // does NOT re-judge the produced bytes against a later HEAD / worktree. The
  // index only admits a fully validated, accepted-generation-bound integration
  // fact — a candidate-only / foreign-generation / ambiguous / non-publishing
  // fact is NOT a grant and keeps the existing per-file path below.
  // (bounded runtime repair / restart-published-output-availability「Git 与内容
  // 判据」「已接纳且已集成的 Slice」) A Slice's own recorded produced paths are
  // NOT re-judged by the publication's per-file set containment: a path the
  // CURRENT effective acceptance records but the publication omits is a NAMED
  // Stage-Review observation (`observeAcceptedIntegratedOutputGaps`), never a
  // dependency block, never a redo. What still fails closed is a publication
  // fact that does not describe its OWN commit (a fabricated `changed_files`).
  const trusted = context.trustedIntegrated?.get(record.sliceId);
  // (S126-A-T01 bounded repair / PO-S126-A-03) A ZERO-FILE accepted outcome
  // (`producedFiles.length === 0 && explicitZeroFileOutput`) MUST first pass the
  // zero-file branch's own consumer proof below (`resolveActualWorktreeRoot` +
  // `actualWorktreeHead === consumerBasis.head`). `Array.prototype.every` is
  // vacuously true on an empty array, so the trusted-integration branch may only
  // serve REAL file outputs; otherwise a forged / missing consumer lane would
  // be granted `available` — a fail-open. The non-zero trusted branch keeps its
  // own fact-integrity checks below.
  if (
    record.producedFiles.length > 0 &&
    trusted !== undefined &&
    sameProducerProvenance(record, trusted)
  ) {
    // The integration commit must still be a REAL readable Git object at the
    // read basis; an unreadable publication is a named evidence gap, never a
    // silent grant.
    if (!isCommitContained(gitRoot, trusted.integrationCommit, trusted.integrationCommit)) return 'unproven';
    // (bounded runtime repair / restart-published-output-availability「Git 与内容
    // 判据」「已接纳且已集成的 Slice」) The accepted+integrated Slice's produced
    // output is confirmed from its OWN trusted acceptance and integration facts,
    // NOT by re-judging the publication's per-file set containment. The
    // publication must still describe its OWN integration commit: a fabricated
    // `changed_files` (a published path the commit never changed, or a produced
    // path the publication omits although the commit DID change it) stays a
    // named evidence gap and never becomes a grant.
    if (!isPublishedChangedFilesConsistentWithCommit(gitRoot, trusted, record.producedFiles)) return 'unproven';
    return 'available';
  }
  // (unified zero-file rule) An EXPLICITLY recorded (empty) output set on a
  // durable accepted producer Result is available the SAME way whether the
  // producer shares the consumer lane or not: there is no produced path to move,
  // so no published Slice output (candidate / integration Git fact) is required
  // or fabricated. The proof is the reliable acceptance itself (the indexed
  // record), the producer's OWN provenance and semantic currentness/impact
  // (decided by the caller), PLUS the consumer ACTION environment independently
  // proven — the consumer's canonical lane worktree must be a REAL Git worktree
  // of the same common repository whose ACTUAL checked-out HEAD equals the
  // claimed consumer basis (a missing / fake / wrong-HEAD / foreign-repo
  // consumer lane cannot serve the output; the exemption never skips the
  // authoritative basis proof). The producer's old worktree is never required to
  // still exist — a real cleanup does not negate a legitimate accepted outcome. A
  // legacy record that never recorded its output set and a bare TASK_COMPLETE
  // task fact never grant this exemption (missing output evidence is never a
  // zero-file grant).
  if (record.producedFiles.length === 0 && record.explicitZeroFileOutput) {
    const worktreeRoot = resolveActualWorktreeRoot(gitRoot, consumerBasis.worktree);
    if (worktreeRoot === undefined) return 'unavailable';
    if (actualWorktreeHead(worktreeRoot) !== consumerBasis.head) return 'unavailable';
    return 'available';
  }
  // 共享 canonical lane、REAL file output：producer 所记 worktree 必须真的是
  // consumer 的 ACTUAL lane，且其 checked out HEAD 等于声明 basis。逐文件先做
  // 严格物理字节命中；失败时再查同一 Slice 的 published output 是否能用同一套
  // 5 条件证成等值。这里不复用 cross-lane 的 `isCommitContained`：同 lane 的
  // 物理证明就是 consumer 自己 checkout 的 HEAD 字节。
  //
  // (S94-F bounded repair) 等值证明本身只读 COMMITTED Blob（发布 commit ↔ consumer
  // head），而同 lane 的执行基线是这条 lane 的 ACTUAL worktree。worktree 里一个
  // 未提交的改动（字节 ≠ head Blob）或已被删除的产出路径，都不是被验收的那份产出，
  // 因此等值证明只在 worktree 仍携带 consumer head Blob 字节时成立；否则该路径不可
  // 用（fail closed），不会被纯对象比较当成"HEAD 里还在"就够了。
  if (record.worktree !== undefined && record.worktree === consumerBasis.worktree) {
    const worktreeRoot = resolveActualWorktreeRoot(gitRoot, consumerBasis.worktree);
    if (worktreeRoot === undefined) return 'unavailable';
    if (actualWorktreeHead(worktreeRoot) !== consumerBasis.head) return 'unavailable';
    const digests = record.producedFileDigests;
    if (digests === undefined || digests.length !== record.producedFiles.length) {
      // Acceptance-time content anchors are absent (legacy record): availability
      // is NOT judgeable from bytes, so nothing is inferred about the output.
      return 'unproven';
    }
    const outputs = published.get(record.sliceId) ?? [];
    const proven = record.producedFiles.every(
      (file, index) =>
        isProducedFileContentPresent(worktreeRoot, file, digests[index]) ||
        isSupersededByLaterSameWorkAcceptedResult(
          record,
          worktreeRoot,
          file,
          digests[index],
          laterAccepted,
          context.taskOrder,
        ) ||
        (isWorktreeCarryingBasisBytes(gitRoot, worktreeRoot, consumerBasis.head, file) &&
          outputs.some(
            (output) => {
              // (S94-G bounded repair) 同 lane 与 cross-lane 用同一套等值证明，也必须
              // 用同一个「后续有效接纳承接」owner：共享文件一旦被同 Stage 的后续可靠
              // 接纳承接并自己发布，就不再要求前序 Task 重做。上面的 worktree 物理守卫
              // 仍然成立，所以本 lane 里未提交的改动 / 已删除路径绝不会通过。
              // (S121-A-T01 / PO-S121-A-01, PO-S121-A-02;
              // `tech-spec/contracts.md#/entities/historical-output-availability-and-redo`
              // 「同源判定」) 凡使用发布事实作证明，同 lane 与 cross-lane 都先经同一个
              // `sameProducerProvenance`：发布事实的 planRef / planDigest 必须逐项等于
              // 生产者 Result 的绑定。另一 Plan 代次的发布不得充当原生产者的发布，其
              // 提交本身也不证明原生产者发布；随后才可使用等值或后续可靠接纳的承接判据。
              if (!sameProducerProvenance(record, output)) return false;
              return (
                isPublishedOutputEquivalenceProven(gitRoot, output, record, consumerBasis.head, file, digests[index], workLineage) ||
                isSupersededByLaterAcceptedResult(
                  gitRoot,
                  output,
                  record,
                  consumerBasis.head,
                  file,
                  digests[index],
                  laterAccepted,
                  published,
                  workLineage,
                )
              );
            },
          )),
    );
    return proven ? 'available' : 'unavailable';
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
  // (S94-G bounded repair) When the consumer basis IS the lane's ACTUAL
  // checked-out worktree (its real HEAD equals the claimed basis head), the
  // committed-objects proof alone is not enough: every produced path must really
  // carry those basis bytes on disk. This closes the counterexample where the
  // shared file was mutated (uncommitted) or deleted inside the consumer worktree
  // while the Git objects still matched. A purely READ-side historical basis (the
  // claimed head is NOT the worktree's actual HEAD, e.g. the C3 integrated
  // snapshot) keeps the existing committed-objects read: such a basis is never
  // claimed to be the checked-out worktree, so its working bytes say nothing about
  // it. A missing / fake / foreign worktree therefore never becomes physical
  // evidence either way.
  const consumerWorktreeRoot = resolveActualWorktreeRoot(gitRoot, consumerBasis.worktree);
  const consumerWorktreeIsBasis =
    consumerWorktreeRoot !== undefined && actualWorktreeHead(consumerWorktreeRoot) === consumerBasis.head;
  const outputs = published.get(record.sliceId) ?? [];
  if (outputs.length === 0) {
    // No published Slice output fact at all: nothing proves (or disproves) that
    // the consumer basis carries this producer's real output.
    return 'unproven';
  }
  const digests = record.producedFileDigests;
  const proven = outputs.some((output) => {
    if (!sameProducerProvenance(record, output)) return false;
    if (output.workId !== undefined) {
      const publishedWork = resolveWorkLineageNode(workLineage, output.workId);
      if (
        publishedWork !== undefined &&
        output.planRef !== undefined &&
        output.planDigest !== undefined &&
        !sameGenerationIdentity(factGenerationIdentity(publishedWork), {
          planRef: output.planRef,
          planDigest: output.planDigest,
          verificationResultRef: output.verificationResultRef,
        })
      ) {
        return false;
      }
    }
    if (!isCommitContained(gitRoot, output.commitSha, consumerBasis.head)) return false;
    if (
      record.producedFiles.length > 0 &&
      digests !== undefined &&
      digests.length === record.producedFiles.length
    ) {
      return record.producedFiles.every((file, index) => {
        // (S94-G bounded repair) The per-file Git proof below only decides the
        // COMMITTED objects; when this consumer basis really IS the checked-out
        // lane worktree, the produced path must carry those basis bytes on disk
        // too, otherwise it is not usable here (mutated / deleted working file).
        if (
          consumerWorktreeRoot !== undefined &&
          consumerWorktreeIsBasis &&
          !isWorktreeCarryingBasisFilePath(gitRoot, consumerWorktreeRoot, consumerBasis.head, file, digests[index])
        ) {
          return false;
        }
        // The recorded acceptance-time CONTENT anchor is the FIRST per-file
        // proof (Framework Maintenance C2 ②): the blob at the published output
        // commit AND at the consumer basis head must both hash to the anchor.
        if (isProducedPathContentUnchanged(gitRoot, output.commitSha, consumerBasis.head, file, digests[index])) {
          return true;
        }
        // (bounded-repair alignment) 与 shared-lane 分支使用同一套
        // published-output 等值证明；cross-lane 的 commit 包含关系仍由外层
        // `isCommitContained` 决定，绝不作为同 lane 的物理证明替代品。
        if (
          isPublishedOutputEquivalenceProven(
            gitRoot,
            output,
            record,
            consumerBasis.head,
            file,
            digests[index],
            workLineage,
          )
        ) {
          return true;
        }
        // (bounded framework repair) LATER-ACCEPTED SUPERSESSION: a shared file
        // this Plan authorizes several Tasks of the SAME Stage to carry forward
        // (whole-`test()` single ownership) legitimately loses the producer's
        // acceptance-time bytes once a later accepted Result edits it. That path
        // stays available ONLY with re-readable proof that the consumer basis
        // carries the LATER accepted content and that the later Result is a
        // different Work of the same Stage which happened after the producer
        // published. Everything else keeps failing closed.
        return isSupersededByLaterAcceptedResult(
          gitRoot,
          output,
          record,
          consumerBasis.head,
          file,
          digests[index],
          laterAccepted,
          published,
          workLineage,
        );
      });
    }
    // Legacy record lacking content anchors: the producer's own recorded paths (or,
    // when the Task recorded no output at all, the published Slice output set) must
    // be a real subset of THIS published output and unchanged at the consumer basis
    // — never a silent "the output exists" default.
    const files = record.producedFiles.length > 0 ? record.producedFiles : output.changedFiles;
    return files.every(
      (file) =>
        (record.producedFiles.length === 0 || output.changedFiles.includes(file)) &&
        isProducedPathUnchanged(gitRoot, output.commitSha, consumerBasis.head, file) &&
        // (S94-G bounded repair) 旧记录缺少内容摘要时，若本 consumer basis 就是实际
        // checked-out 的 lane worktree，同样要求它真的携带 basis 字节（未提交改动 /
        // 删除都不算可用）。
        (consumerWorktreeRoot === undefined ||
          !consumerWorktreeIsBasis ||
          isWorktreeCarryingBasisFilePath(gitRoot, consumerWorktreeRoot, consumerBasis.head, file, undefined)),
    );
  });
  return proven ? 'available' : 'unavailable';
}

/**
 * (S100-K-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 8 条 /
 * `tech-spec/acceptance.md#/entities/E2E-85` 补充 ⑪⑫; ADR-092) Whether ONE
 * historical Slice's durable accepted OUTPUTS are ACTUALLY usable in the current
 * consumer execution basis.
 *
 * This is NOT a second availability algorithm: every per-Task observation is made
 * by the SAME exported owner `observeProducedOutputAvailability` over the SAME
 * read basis (`gitRoot` + the consumer basis, the published Slice output index,
 * the later-accepted index and the durable Work lineage). It exists only so the
 * narrow carry leg — which lives in the readiness owner and has no effective
 * outcome / published index of its own — can consume that ONE owner without
 * re-deriving any of it.
 *
 * Read rules (all mechanical, caller supplies no boolean and no reuse licence):
 *   - EVERY accepted outcome of the supplied Tasks must be `effective` and its
 *     produced output `available`; a superseded / undecidable outcome, or an
 *     unavailable / unproven output, makes the historical produced output NOT
 *     provable ⇒ `proven: false` naming the exact Task;
 *   - at least ONE supplied Task must carry such a proven accepted outcome: a
 *     Task that was never accepted owns no historical output (skipped), so a
 *     Slice whose every implementation Task is unaccepted proves nothing and is
 *     NOT `proven` — a matching worktree file is never evidence of an accepted
 *     outcome (CV d31b1753);
 *   - the later-accepted index consumes ONLY this derivation's established
 *     carried/currentness conclusion: a later accepted Result of an
 *     already-carried Slice may vouch for a shared file, while a Slice whose
 *     carry is not established never does (fail closed; the caller's
 *     classification face stays the ONE impact owner);
 *   - `unavailable` AND `unproven` both mean "not proven usable": 产出不可用或
 *     证据不足 ⇒ the narrow carry leg is not applicable and the existing typed
 *     path decides (fail closed, never a silent carry).
 */
/**
 * (S121-A-T02 / PO-S121-A-03..05;
 * `tech-spec/contracts.md#/entities/historical-output-availability-and-redo`
 * 「三态和诊断」) ONE historical implementation Task's produced-output
 * observation: the tri-state is PRESERVED (never collapsed into the Slice-level
 * boolean), together with the Task id, the produced paths it stands on, the
 * EXACT consumer Git basis the observation read, and the real reason.
 */
export interface HistoricalProducedOutputTaskObservation {
  readonly task_id: string;
  readonly availability: ProducedOutputAvailability;
  readonly produced_files: readonly string[];
  readonly consumer_basis: { readonly head: string; readonly worktree: string };
  readonly detail: string;
}

/** The historical Slice observation: the boolean + the preserved per-Task tri-state. */
export interface HistoricalSliceOutputAvailability {
  readonly proven: boolean;
  readonly detail: string;
  readonly tasks: readonly HistoricalProducedOutputTaskObservation[];
}

/** The real reason of ONE non-available Task outcome (Task + paths + digests + exact basis). */
function producedOutputTaskReason(
  taskId: string,
  availability: ProducedOutputAvailability,
  record: EffectiveOutcome,
  consumerBasis: { readonly head: string; readonly worktree: string },
): string {
  const files =
    record.producedFiles.length === 0
      ? 'its recorded produced-output set is empty'
      : `its produced path(s) ${record.producedFiles.map((file) => JSON.stringify(file)).join(', ')} with acceptance-time digest(s) ${(
          record.producedFileDigests ?? []
        )
          .map((digest) => digest ?? 'deleted')
          .join(', ')}`;
  const basis = `${consumerBasis.head} @ ${JSON.stringify(consumerBasis.worktree)}`;
  if (availability === 'unavailable') {
    return `Task ${taskId}: ${files} is/are NOT the accepted bytes in the consumer execution basis ${basis}, and no same-source publication / later accepted-result supersession proves them usable there`;
  }
  return `Task ${taskId}: ${files} CANNOT be judged in the consumer execution basis ${basis} — the evidence needed to prove or disprove availability is missing (no readable published Slice output, no acceptance-time content anchors, or no canonical project root)`;
}
export function observeHistoricalSliceOutputAvailability(input: {
  readonly facts: readonly MesFactEnvelope[];
  readonly gitRoot: string | undefined;
  readonly consumerBasis: { readonly head: string; readonly worktree: string } | undefined;
  readonly acceptedPlanRef: string;
  readonly acceptedPlanDigest: string;
  /** The Slice's own implementation Tasks (an `EXISTING_SEAM` needs no output). */
  readonly taskIds: readonly string[];
  /**
   * (read-closure currentness) The Slice ids THIS SAME derivation has already
   * proven carried. The later-accepted index consumes exactly that established
   * conclusion: an older-generation acceptance of an already-carried Slice may
   * vouch for a shared file, and a Slice that is not established carried never
   * does (fail closed). Absent ⇒ the pre-existing same-generation-only rule.
   */
  readonly establishedCarriedSlices?: readonly string[];
}): HistoricalSliceOutputAvailability {
  const {
    facts,
    gitRoot,
    consumerBasis,
    acceptedPlanRef,
    acceptedPlanDigest,
    taskIds,
    establishedCarriedSlices: establishedCarriedRaw,
  } = input;
  if (gitRoot === undefined || consumerBasis === undefined) {
    return {
      proven: false,
      detail: 'no canonical project root / consumer execution basis was supplied, so no produced output can be observed',
      tasks: [],
    };
  }
  let succession: PlanSuccession;
  let perTask: ReadonlyMap<string, TaskEffectiveStatus>;
  try {
    succession = resolvePlanSuccession(facts, { planRef: acceptedPlanRef, planDigest: acceptedPlanDigest });
    perTask = resolveEffectiveOutcomes(facts, { planRef: acceptedPlanRef, planDigest: acceptedPlanDigest }, succession).perTask;
  } catch (error) {
    // An unresolvable / ambiguous relation is NOT a grant: the historical output
    // stays unproven and the existing typed path decides.
    return {
      proven: false,
      detail: `the accepted-Plan relation / effective outcome needed to observe the historical output failed closed: ${error instanceof Error ? error.message : String(error)}`,
      tasks: [],
    };
  }
  const published = buildPublishedOutputIndex(facts);
  const workLineage = buildWorkLineageIndex(facts);
  // The later-accepted index consumes the SAME established carried/currentness
  // conclusion this derivation already proved (never a second, conservative
  // re-judgement): a later accepted Result of an already-carried Slice can vouch
  // for a shared file, while a Slice that is not established carried never does.
  const laterAccepted = buildLaterAcceptedOutputIndex(
    perTask,
    succession,
    acceptedPlanRef,
    acceptedPlanDigest,
    undefined,
    normalizeNarrowCarriedSlices(establishedCarriedRaw, 'establishedCarriedSlices'),
  );
  const context: ProducedOutputAvailabilityContext = {
    gitRoot,
    consumerBasis,
    published,
    laterAccepted,
    workLineage,
    trustedIntegrated: buildTrustedIntegratedSliceIndex(facts, published, succession, acceptedPlanRef, acceptedPlanDigest),
  };
  // (S121-A-T02 / PO-S121-A-03..05) The tri-state is PRESERVED per Task: a Task
  // whose produced output is `unavailable` is a DECIDED fact (the Task stays
  // dispatchable), while `unproven` is a real evidence gap. The two must never be
  // folded back into one Slice-level boolean — readiness / work-item / the ready
  // selection route them differently (redo vs typed gap), and the per-Task entry
  // names the Task, the produced paths, the exact consumer Git basis and the real
  // reason.
  const taskObservations: HistoricalProducedOutputTaskObservation[] = [];
  const provenTaskIds: string[] = [];
  const unacceptedTaskIds: string[] = [];
  /**
   * (S121-A-T02 repair / PO-S121-A-03) The observations that BLOCK the Slice-level
   * boolean, collected over the WHOLE Task loop instead of returning early from it:
   * a `DECIDED` `unavailable` Task is a real redo conclusion the consumers must see
   * even when an EARLIER (or LATER) Task's evidence is merely `unproven`. The
   * Slice-level answer is derived from this list AFTER the loop, so the per-Task
   * tri-state is complete and order-independent — the exact facts / bytes, only a
   * different Task declaration order, always yield the same Slice-level answer.
   */
  const blockingObservations: Array<{
    readonly task_id: string;
    readonly availability: ProducedOutputAvailability;
    readonly detail: string;
  }> = [];
  const consumerizedBasis = { head: consumerBasis.head, worktree: consumerBasis.worktree };
  for (const taskId of taskIds) {
    const status = perTask.get(taskId);
    // A Task that has NEVER been accepted owns no historical produced output, so
    // there is nothing to prove for it (e.g. a Task of the current Plan that was
    // never executed). It is NOT a grant either: the count below requires the
    // Task to carry at least ONE accepted outcome that really proves its output
    // — an integration fact whose every implementation Task is unaccepted proves
    // nothing (S100-K-T01 bounded repair / CV d31b1753).
    if (status === undefined || status.kind === 'none') {
      unacceptedTaskIds.push(taskId);
      taskObservations.push({
        task_id: taskId,
        availability: 'unproven',
        produced_files: [],
        consumer_basis: consumerizedBasis,
        detail: `Task ${taskId} carries no durable accepted outcome, so it owns no historical produced output to observe (nothing is inferred in either direction)`,
      });
      continue;
    }
    // A recorded but undecidable acceptance (unknown / ambiguous) is NOT a grant.
    // (S121-A-T02 repair) It is recorded as THIS Task's own `unproven` tri-state
    // and the traversal CONTINUES: an early return here would truncate the Task
    // loop, so a LATER Task's DECIDED `unavailable` output would be lost behind an
    // earlier evidence gap and the consumers would degrade the whole Slice into a
    // `PLAN_GAP` (contracts「不得因遍历顺序、另一 Task 的证据缺口或上层分类而丢失该
    // 结论」). The Slice-level boolean is derived AFTER the whole loop instead.
    if (status.kind !== 'effective') {
      taskObservations.push({
        task_id: taskId,
        availability: 'unproven',
        produced_files: [],
        consumer_basis: consumerizedBasis,
        detail: `Task ${taskId} carries a durable acceptance whose effective outcome is ${status.kind}${status.kind === 'ambiguous' ? ` (${status.detail})` : ''}, so its historical produced output cannot be judged at all`,
      });
      blockingObservations.push({
        task_id: taskId,
        availability: 'unproven',
        detail: `Task ${taskId} carries a durable acceptance whose effective outcome is ${status.kind}, so its historical produced output cannot be proven usable`,
      });
      continue;
    }
    const availability = observeProducedOutputAvailability(status.outcome, context);
    if (availability !== 'available') {
      const detail = producedOutputTaskReason(taskId, availability, status.outcome, consumerBasis);
      taskObservations.push({
        task_id: taskId,
        availability,
        produced_files: [...status.outcome.producedFiles],
        consumer_basis: consumerizedBasis,
        detail,
      });
      blockingObservations.push({
        task_id: taskId,
        availability,
        detail: `the produced output of Task ${taskId} is ${availability} in the consumer execution basis (${consumerBasis.head} @ ${consumerBasis.worktree})`,
      });
      continue;
    }
    taskObservations.push({
      task_id: taskId,
      availability: 'available',
      produced_files: [...status.outcome.producedFiles],
      consumer_basis: consumerizedBasis,
      detail: '',
    });
    provenTaskIds.push(taskId);
  }
  // (S121-A-T02 repair / PO-S121-A-03, PO-S121-A-04) The Slice-level answer is
  // derived from the COMPLETE per-Task tri-state, so no decided conclusion can be
  // lost to the Task declaration order:
  //   - a DECIDED `unavailable` Task is the strongest conclusion and is named
  //     first (the still-required Task is redoable — never folded into a gap);
  //   - otherwise an `unproven` Task keeps the exact evidence gap it names;
  //   - the boolean stays fail-closed (`proven` requires EVERY Task available).
  const byTaskId = (
    left: { readonly task_id: string },
    right: { readonly task_id: string },
  ): number => (left.task_id < right.task_id ? -1 : left.task_id > right.task_id ? 1 : 0);
  const unavailableBlockers = blockingObservations
    .filter((entry) => entry.availability === 'unavailable')
    .slice()
    .sort(byTaskId);
  const unprovenBlockers = blockingObservations
    .filter((entry) => entry.availability !== 'unavailable')
    .slice()
    .sort(byTaskId);
  if (unavailableBlockers.length > 0) {
    return {
      proven: false,
      detail: `the produced output of ${unavailableBlockers.length === 1 ? 'Task' : 'Tasks'} ${unavailableBlockers
        .map((entry) => entry.task_id)
        .join(', ')} is DETERMINED UNAVAILABLE in the consumer execution basis (${consumerBasis.head} @ ${consumerBasis.worktree}); the still-required Task(s) are redoable through the existing start entry (OUTPUT_UNAVAILABLE_REDO)${
        unprovenBlockers.length === 0
          ? ''
          : `; independently unproven (the existing typed evidence gap, NOT a redo conclusion): ${unprovenBlockers
              .map((entry) => entry.detail)
              .join('; ')}`
      }`,
      tasks: taskObservations,
    };
  }
  if (unprovenBlockers.length > 0) {
    return {
      proven: false,
      detail: unprovenBlockers.map((entry) => entry.detail).join('; '),
      tasks: taskObservations,
    };
  }
  if (provenTaskIds.length === 0) {
    return {
      proven: false,
      detail: `none of the Slice's implementation Tasks carries a durable accepted outcome${unacceptedTaskIds.length === 0 ? '' : ` (unaccepted: ${unacceptedTaskIds.join(', ')})`}, so the historical integration evidence has no proven produced output to stand on`,
      tasks: taskObservations,
    };
  }
  return { proven: true, detail: '', tasks: taskObservations };
}

/**
 * (S126-A-T01 / `tech-spec/contracts.md#/entities/historical-output-availability-and-redo`
 * 「已接纳且已集成的 Slice」) The READ-side Stage-Review observation of ONE
 * accepted+integrated Slice.
 *
 * The Slice's prerequisite stands on its OWN trusted acceptance/integration
 * facts (never re-proven against a later HEAD). Separately, TWO shapes are named
 * observations for the Stage Reviewer — NOT a redo, NOT a reopened Slice, NOT a
 * new Plan generation and NOT a Task-Result resubmission:
 *
 *   1. a Task-recorded produced path REALLY ABSENT from the current integrated
 *      tree with no later effective Task acceptance covering it;
 *   2. (bounded runtime repair / 「Git 与内容判据」) a path recorded by the
 *      CURRENT effective acceptance that is NOT part of the Slice's published
 *      integration fact `changed_files` — the acceptance record and the
 *      publication disagree about the produced set, so the Stage Reviewer reads
 *      it instead of the dependency face re-judging it.
 *
 * A merely changed shared file is NOT a gap (only absence is observed there).
 */
export interface AcceptedIntegratedOutputObservation {
  readonly slice_id: string;
  readonly task_id: string;
  readonly produced_file: string;
  readonly integration_commit: string;
  readonly integrated_head: string;
  readonly detail: string;
}

export function observeAcceptedIntegratedOutputGaps(input: {
  readonly facts: readonly MesFactEnvelope[];
  readonly gitRoot: string;
  /** The CURRENT integrated HEAD the observation reads (never a producer worktree). */
  readonly integratedHead: string;
  readonly acceptedPlanRef: string;
  readonly acceptedPlanDigest: string;
  /** Per Slice, the accepted Plan's implementation Task ids. */
  readonly taskIdsBySlice: ReadonlyMap<string, readonly string[]>;
}): readonly AcceptedIntegratedOutputObservation[] {
  let succession: PlanSuccession;
  let perTask: ReadonlyMap<string, TaskEffectiveStatus>;
  try {
    succession = resolvePlanSuccession(input.facts, {
      planRef: input.acceptedPlanRef,
      planDigest: input.acceptedPlanDigest,
    });
    perTask = resolveEffectiveOutcomes(
      input.facts,
      { planRef: input.acceptedPlanRef, planDigest: input.acceptedPlanDigest },
      succession,
    ).perTask;
  } catch {
    // An unresolvable relation is the existing typed gap's business, never a
    // fabricated Stage-Review observation.
    return [];
  }
  const published = buildPublishedOutputIndex(input.facts);
  const trusted = buildTrustedIntegratedSliceIndex(
    input.facts,
    published,
    succession,
    input.acceptedPlanRef,
    input.acceptedPlanDigest,
  );
  // Every path ANY effective acceptance covers: a later Task acceptance that
  // rewrites OR records the deletion of the path is the "后续有对应任务" case
  // and never produces this diagnostic.
  const coveredByAnyOutcome = new Set<string>();
  for (const [, status] of perTask) {
    if (status.kind !== 'effective') continue;
    for (const file of status.outcome.producedFiles) coveredByAnyOutcome.add(file);
  }
  const observed: AcceptedIntegratedOutputObservation[] = [];
  for (const [sliceId, tasks] of input.taskIdsBySlice) {
    const slice = trusted.get(sliceId);
    if (slice === undefined) continue;
    for (const taskId of tasks) {
      const status = perTask.get(taskId);
      if (status === undefined || status.kind !== 'effective') continue;
      const digests = status.outcome.producedFileDigests;
      if (digests === undefined || digests.length !== status.outcome.producedFiles.length) continue;
      for (const [index, file] of status.outcome.producedFiles.entries()) {
        // A recorded deletion (null) is the Task's own accepted fact, not a gap.
        if (digests[index] === null) continue;
        // (bounded runtime repair / `tech-spec/contracts.md#/entities/restart-published-output-availability`
        // 「Git 与内容判据」「已接纳且已集成的 Slice」) A path the CURRENT
        // effective acceptance records but the Slice's published integration
        // fact `changed_files` does not carry is the SAME named Stage-Review
        // observation, independent of the integrated tree: the accepted Result
        // and the publication disagree about the produced set. It is NEVER a
        // dependency block, never a redo and never a new generation.
        if (!slice.changedFiles.includes(file)) {
          observed.push({
            slice_id: sliceId,
            task_id: taskId,
            produced_file: file,
            integration_commit: slice.integrationCommit,
            integrated_head: input.integratedHead,
            detail: `accepted+integrated Slice ${sliceId} Task ${taskId} recorded produced output ${JSON.stringify(
              file,
            )} (acceptance digest ${JSON.stringify(
              digests[index],
            )}) in its CURRENT effective acceptance, but the path is NOT part of the Slice's published integration fact changed_files; the Slice's own trusted integration baseline is ${slice.integrationCommit}. This observation is NOT a dependency block and NOT a redo: do not reopen the Slice, do not resubmit a Task Result and do not create a new Plan generation. Record the observation and hand it to the Stage Reviewer through the existing Stage Review entry; a Reviewer FINDINGS plus Brain bounded-recheck authorization lets General repair it through direct-fix, then the Reviewer re-verifies.`,
          });
          continue;
        }
        // A path that still exists (even with different bytes — a legitimate
        // later shared-file edit) is not "actually missing".
        if (readBlobBufferAtBasis(input.gitRoot, input.integratedHead, file) !== undefined) continue;
        // Covered by ANOTHER Task's effective acceptance (rewrite / deletion):
        // the later corresponding Task exists, so this is not the no-corresponding-
        // task case.
        const coveredElsewhere = [...perTask.entries()].some(
          ([otherTaskId, other]) =>
            otherTaskId !== taskId &&
            other.kind === 'effective' &&
            other.outcome.producedFiles.includes(file),
        );
        if (coveredElsewhere) continue;
        if (!coveredByAnyOutcome.has(file)) continue;
        observed.push({
          slice_id: sliceId,
          task_id: taskId,
          produced_file: file,
          integration_commit: slice.integrationCommit,
          integrated_head: input.integratedHead,
          detail: `accepted+integrated Slice ${sliceId} Task ${taskId} recorded produced output ${JSON.stringify(
            file,
          )} (acceptance digest ${JSON.stringify(
            digests[index],
          )}), but the path is ABSENT from the current integrated tree ${input.integratedHead}; the Slice's own trusted integration baseline is ${slice.integrationCommit}. This observation is NOT a redo: do not reopen the Slice, do not resubmit a Task Result and do not create a new Plan generation. Record the observation and hand it to the Stage Reviewer through the existing Stage Review entry; a Reviewer FINDINGS plus Brain bounded-recheck authorization lets General repair it through direct-fix, then the Reviewer re-verifies.`,
        });
      }
    }
  }
  return observed.sort((left, right) =>
    left.slice_id !== right.slice_id
      ? left.slice_id < right.slice_id
        ? -1
        : 1
      : left.task_id !== right.task_id
        ? left.task_id < right.task_id
          ? -1
          : 1
        : left.produced_file < right.produced_file
          ? -1
          : left.produced_file > right.produced_file
            ? 1
            : 0,
  );
}
/**
 * The ONE dependency-satisfaction rule (.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse / .agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier / .agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read):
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
 * 一致、实际 checked-out HEAD 等于声明 basis；逐文件接受严格字节命中，OR 同一套
 * published-output 等值证明（不改变上游 satisfied / evidence_refs 判定）。该等值
 * 证明以 consumer head 与发布 commit 的字节一致为条件，不要求 commit 祖先关系；且
 * same-lane 的该证明只在 ACTUAL worktree 仍携带 consumer head Blob 字节时成立
 * （worktree 里未提交的改动 / 已删除的产出路径都使产出不可用）。
 * cross-lane 仍核对 published commit 包含于 consumer basis；当 consumer basis 就是实际
 * checked-out 的 lane worktree 时，也要求它真的携带 basis 字节（未提交改动 / 删除都不算
 * 可用，纯 Git 对象比较不足以证明可用），而纯只读的历史 basis 行为保持不变。旧记录
 * 缺少文件产出集时
 * 不推断为空集；其既有 published-Slice 文件证明路径仍保留。
 * EXISTING_SEAM 的每个 machine ref（含 anchor 定义）须在 consumer basis 可读。
 * caller boolean / reuse license 不构成证明；无法证明时 fail closed。
 *
 * @returns the SAME decision together with the EXACT evidence refs the proof
 *   actually re-read — the ONE implementation, never a second equivalent
 *   computation. A satisfied relation ALWAYS returns a non-empty ref list (the
 *   durable acceptance evidence ref of the new-implementation outcome, or the
 *   obligation's machine seam refs for an `EXISTING_SEAM`); an unproven
 *   relation returns no ref at all (an unverified ref is never evidence).
 */
/**
 * (S100-K-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 8 条)
 * Normalize the transaction-derived narrow-carry conclusion. It is a CLOSED list
 * of canonical Slice ids (never a boolean / reuse licence / caller carry-list at
 * the CLI boundary): the Execute transaction handler derives it with the SAME
 * implementation the readiness judgement consumes, exactly like
 * `projectedReplanImpact`. A malformed entry fails closed typed.
 */
function normalizeNarrowCarriedSlices(raw: unknown, label = 'narrowCarriedSlices'): ReadonlySet<string> {
  if (raw === undefined) return new Set<string>();
  if (!Array.isArray(raw)) {
    barrierFail(`${label} must be an array of canonical Slice ids when provided`);
  }
  const out = new Set<string>();
  for (const entry of raw as readonly unknown[]) {
    if (typeof entry !== 'string' || !MES_SLICE_ID_RE.test(entry)) {
      barrierFail(`${label} entry ${JSON.stringify(entry)} is not a canonical Slice id matching /^S\\d+-[A-Z]+$/`);
    }
    out.add(entry);
  }
  return out;
}
function resolveDependencyEvidenceFromIndex(
  dependencyTaskId: string,
  obligations: Readonly<Record<string, PlanTaskObligationInput>>,
  consumerBasis: { readonly head: string; readonly worktree: string },
  gitRoot: string | undefined,
perTask: ReadonlyMap<string, TaskEffectiveStatus>,
  published: Map<string, PublishedSliceOutput[]>,
  laterAccepted: Map<string, LaterAcceptedOutput[]>,
  workLineage: WorkLineageIndex,
  trustedIntegrated: ReadonlyMap<string, TrustedIntegratedSlice>,
  acceptedPlanRef: string,
  planDigest: string,
  impact: ImpactCarryIndex | undefined,
  /**
   * (S100-K-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 8 条)
   * The Slice ids the ONE narrow carry leg proved carried under the CURRENT
   * accepted generation. For such a Slice the older-generation effective outcome
   * IS the Slice's sufficient currentness / availability conclusion, so the
   * pairwise classification never invalidates it — the SAME availability owner
   * below still has to prove the produced output usable in THIS basis.
   */
  narrowCarriedSlices: ReadonlySet<string>,
  /**
   * (S133-B T02 repair) Accepted declared Task order of the current Slice,
   * consumed ONLY by the same-Work cumulative later-accepted supersession proof
   * in the ONE availability owner. Absent ⇒ regular availability only.
   */
  taskOrder?: readonly string[],
): DependencyEvidence {
  // Availability is READ from a real basis: without a project root there is
  // nothing to read, so the relation stays unproven (fail closed). A claimed
  // consumer HEAD is validated against the ACTUAL lane worktree by the LANE
  // START family that owns the mechanical basis (`semantic-event-lane.ts`); a
  // pure read-side basis (C3 `integratedBasis`) legitimately reads a Git object
  // that need not be the checked-out HEAD.
  if (gitRoot === undefined) return { satisfied: false, evidence_refs: [] };

  const obligation = obligations[dependencyTaskId];
  if (obligation !== undefined && obligation.obligation_state === 'EXISTING_SEAM') {
    // An `EXISTING_SEAM` obligation is satisfied by its OWN machine seam refs
    // (never by a fabricated Work / Task / Result completion history): the
    // citation IS exactly those refs, and only when every one of them is really
    // re-readable at the consumer basis.
    const seamRefs = obligation.verification_refs;
    if (seamRefs.length === 0) return { satisfied: false, evidence_refs: [] };
    const readable = seamRefs.every((ref) => isRefReadableAtBasis(gitRoot, consumerBasis.head, ref));
    return readable
      ? { satisfied: true, evidence_refs: [...seamRefs] }
      : { satisfied: false, evidence_refs: [] };
  }
  // (Replan 收敛整改 §6.3) Dependency proof starts from the durable EFFECTIVE
  // outcome ONLY: a superseded history Result never satisfies a dependency, and
  // an undecided (unknown / ambiguous) effective outcome stays unproven. The
  // ONE impact owner still decides carry / invalidate for older generations.
  const eff = perTask.get(dependencyTaskId);
  if (eff === undefined || eff.kind !== 'effective') return { satisfied: false, evidence_refs: [] };
  const record = eff.outcome;
  const classification = classifyEffectiveOutcome(record, acceptedPlanRef, planDigest, impact);
  // (S100-K-T01) The ONLY override of the pairwise classification: the ONE
  // narrow carry leg's sufficient conclusion for THIS Slice under the CURRENT
  // accepted generation. It is not a second classification — it never yields
  // carried/invalidated dispositions and never rewrites the effective outcome;
  // it only keeps the same availability-gated conclusion the readiness and the
  // ready-selection description consume (`同一结论`).
  const narrowCarried =
    classification !== 'valid' &&
    (record.planRef !== acceptedPlanRef ||
      record.planDigest !== planDigest ||
      record.generationCurrent === false) &&
    narrowCarriedSlices.has(record.taskId.slice(0, record.taskId.lastIndexOf('-')));
  if (classification !== 'valid' && !narrowCarried) {
    return { satisfied: false, evidence_refs: [] };
  }
  // The acceptance EVIDENCE ref this very proof is about: the durable Result of
  // the effective outcome (a bare TASK_COMPLETE task fact carries no Result
  // identity, so its own durable fact identity is the re-readable evidence).
  const evidenceRef = record.resultRef ?? record.resultFactId;
  // The output availability decision is NOT re-derived here: it is the ONE
  // `observeProducedOutputAvailability` owner the carry derivation and the
  // ready-selection description consume too (台账 D1 — no second algorithm).
  const availability = observeProducedOutputAvailability(record, {
    gitRoot,
    consumerBasis,
    published,
    laterAccepted,
    workLineage,
    trustedIntegrated,
    ...(taskOrder === undefined ? {} : { taskOrder }),
  });
  return availability === 'available'
    ? { satisfied: true, evidence_refs: [evidenceRef] }
    : { satisfied: false, evidence_refs: [] };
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
 * The ONE dependency-satisfaction implementation, exposed with the EXACT
 * evidence refs it actually re-read (S21-A-T01 / REQ-1).
 *
 * The refs are not a second computation: the SAME availability proof that
 * decides `satisfied` returns the citation it proved —
 *
 *   - a new-implementation predecessor ⇒ the effective outcome's durable
 *     acceptance evidence ref (its Result ref, or the durable task-fact
 *     identity of a bare `TASK_COMPLETE` acceptance);
 *   - an accepted-Plan `EXISTING_SEAM` ⇒ that obligation's
 *     `verification_refs` (never a fabricated Work / Task / Result history).
 *
 * A satisfied relation ALWAYS carries at least one re-readable ref, and an
 * unproven relation carries none — so "is it satisfied" and "what is the
 * evidence" can never disagree. Throws the typed `SuccessorBarrierError` on
 * malformed closed input.
 */
export function resolveDependencyEvidenceInConsumerBasis(
  input: DependencyAvailabilityInput,
  orderContext?: { readonly sliceId?: string; readonly taskOrder?: readonly string[] },
): DependencyEvidence {
  if (!isObject(input)) {
    barrierFail('dependency availability input must be an object');
  }
  const { dependencyTaskId, durableFacts, acceptedPlanRef, planDigest, consumerBasis, obligations, gitRoot } = input;
  const rawImpact: unknown = (input as DependencyAvailabilityInput).replanImpact;
  const projectedRaw: ClassifySliceProofImpactInput | undefined = (input as DependencyAvailabilityInput).projectedReplanImpact;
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
    !isCanonicalWorktreeIdentity(consumerBasis.worktree)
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
// (residual closure) Every durable entry must be a fact-envelope object before
  // any relation pass reads it (null / non-object entries fail closed typed).
  for (const [index, raw] of durableFacts.entries()) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      barrierFail(`durable fact ${index} must be a MES fact envelope object (null / non-object entries fail closed)`);
    }
  }
  // (S97-B-T01 / PO-S97-B-01) The SAME submitted-vs-derived closure as the ready
  // selection face: a caller-submitted PO set is authoritative only when the
  // public derivation entry corroborates it (typed no-write otherwise). Only a
  // supplied (provable) projection participates, so existing Case G/H/J/K
  // fixtures without an exact blob keep their behaviour byte-identically.
  if (rawImpact !== undefined) {
    assertSubmittedProjectionObligations(
      rawImpact,
      rebindProjectedImpact(projectedRaw, {
        acceptedPlanRef,
        planDigest,
        workId: undefined,
        basis: { head: consumerBasis.head, worktree: consumerBasis.worktree },
      }),
    );
  }
  // (Replan 收敛整改 §6.4) The ONE read-side currentness owner: Plan succession
  // + direct-predecessor validation + per-Task effective outcome.
  let perTask: ReadonlyMap<string, TaskEffectiveStatus>;
  let succession: PlanSuccession;
  try {
    succession = resolvePlanSuccession(durableFacts, { planRef: acceptedPlanRef, planDigest });
    if (impact !== undefined) {
      const mismatch = previousMismatch(succession, {
        planRef: impact.previousPlanRef,
        planDigest: impact.previousPlanDigest,
      });
      if (mismatch !== undefined) barrierFail(mismatch);
    }
    perTask = resolveEffectiveOutcomes(
      durableFacts,
      { planRef: acceptedPlanRef, planDigest },
      succession,
      impact !== undefined
        ? { planRef: impact.previousPlanRef, planDigest: impact.previousPlanDigest }
        : undefined,
    ).perTask;
  } catch (error) {
    if (error instanceof EffectiveOutcomeError) barrierFail(error.message);
    throw error;
  }
  // Cross-check the caller accepted_outcomes (already shape-validated by
  // resolveImpactCarryIndex) against the durable-derived effective outcome —
  // the SAME single-owner check as selectNextReadyTask, so the shared
  // dependency-availability seam never accepts a stale caller projection.
  if (impact !== undefined) {
    const mismatch = crossCheckAcceptedOutcomes(impact.acceptedOutcomes, perTask);
    if (mismatch !== undefined) {
      barrierBindingFail(`replanImpact.accepted_outcomes: ${mismatch}`);
    }
  }
  // (S97-B-T01 / PO-S97-B-02) The SAME transaction-internal pairwise proof as the
  // ready-selection face: a strictly older-generation accepted outcome this Plan
  // still owns is decided by the ONE classifier over the SAME public derivation
  // entry's input (re-bound to the consumer basis). An unprovable input keeps the
  // EXISTING Case K minimal derivation below byte-identically.
  let projectionImpact: ImpactCarryIndex | undefined;
  if (
    impact === undefined &&
    hasOlderGenerationCarryCandidate(perTask, normalizedObligations, acceptedPlanRef, planDigest)
  ) {
    const derivedImpact = rebindProjectedImpact(projectedRaw, {
      acceptedPlanRef,
      planDigest,
      workId: undefined,
      basis: { head: consumerBasis.head, worktree: consumerBasis.worktree },
    });
    if (derivedImpact !== undefined) {
      projectionImpact = resolveImpactCarryIndex(derivedImpact, {
        acceptedPlanRef,
        planDigest,
        consumerBasis: { head: consumerBasis.head, worktree: consumerBasis.worktree },
      });
      const mismatch = previousMismatch(succession, {
        planRef: projectionImpact.previousPlanRef,
        planDigest: projectionImpact.previousPlanDigest,
      });
      if (mismatch !== undefined) barrierFail(`derived ${mismatch}`);
    }
  }
  // (S52-A-T02 / PO-S52-A-02, E2E-39 Case K) The UNSUBMITTED branch of the
  // SAME identity as `selectNextReadyTask` — the shared dependency-availability
  // seam derives the impact input in-transaction from the facts it already
  // resolved (previous = the chain's direct predecessor; no predecessor ⇒
  // nothing to derive) and cross-checks the derived accepted outcomes through
  // the SAME identity chain. A submitted input always wins (byte-identical).
  const published = buildPublishedOutputIndex(durableFacts);
  const trustedIntegrated = buildTrustedIntegratedSliceIndex(durableFacts, published, succession, acceptedPlanRef, planDigest);
  // (S94-F-T01 / restart-published-output-availability) The durable Work lineage
  // the same availability owner reads to prove a successor Work's publication.
  const workLineage = buildWorkLineageIndex(durableFacts);
  // (S94-G-T01 / PO-S94-G-01, PO-S94-G-02) The later-accepted proof reads the ONE
  // effective acceptance of each Task and the durable accepted-Plan succession
  // chain, and requires that acceptance's OWN currentness from the ONE currentness
  // owner under the SAME classification this judgement consumes — the submitted
  // one, or the in-transaction derived one of the same identity. The index and the
  // classification are therefore settled TOGETHER (`resolveImpactDecision`): a
  // cross-generation carrying acceptance is provable in the derived form exactly
  // when the availability owner proves its OWN output usable in this basis.
  // (S106-A-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 8 条) The
  // SAME established narrow-carry conclusion THIS consumer decides with is handed
  // to the later-accepted index, so an older-generation acceptance of an
  // already-carried Slice can attribute a shared file here exactly as the readiness
  // judgement and the ready-selection description do — one conclusion, one set, no
  // second carry rule.
  const narrowCarriedSlices = normalizeNarrowCarriedSlices((input as DependencyAvailabilityInput).narrowCarriedSlices);
  const resolvedImpact = resolveImpactDecision({
    submitted: impact,
    projection: projectionImpact,
    perTask,
    obligations: normalizedObligations,
    succession,
    acceptedPlanRef,
    planDigest,
    establishedCarriedSlices: narrowCarriedSlices,
    availabilityContext: (laterAccepted) => ({
      gitRoot: normalizedGitRoot,
      consumerBasis: { head: consumerBasis.head, worktree: consumerBasis.worktree },
      published,
      laterAccepted,
      workLineage,
      trustedIntegrated,
      taskOrder: input.taskOrder ?? orderContext?.taskOrder,
    }),
  });
  const impactDecision: ImpactCarryIndex | undefined = resolvedImpact.decision;
  if (resolvedImpact.derived && impactDecision !== undefined) {
    // (S52-A-T02) "提交=派生": the derived accepted outcomes flow through the SAME
    // `crossCheckAcceptedOutcomes` identity chain, never a bypass.
    const mismatch = crossCheckAcceptedOutcomes(impactDecision.acceptedOutcomes, perTask);
    if (mismatch !== undefined) {
      barrierBindingFail(`derived replanImpact.accepted_outcomes: ${mismatch}`);
    }
  }
  return resolveDependencyEvidenceFromIndex(
    dependencyTaskId,
    normalizedObligations,
    { head: consumerBasis.head, worktree: consumerBasis.worktree },
    normalizedGitRoot,
perTask,
    published,
    resolvedImpact.laterAccepted,
    workLineage,
    trustedIntegrated,
    acceptedPlanRef,
    planDigest,
    impactDecision,
    // (S100-K-T01 / narrow-carry-leg 第 8 条) The SAME narrow-carry conclusion
    // the readiness judgement / status face consume, derived from THIS fact
    // closure + the CURRENT accepted identity + the consumer basis.
    narrowCarriedSlices,
    input.taskOrder ?? orderContext?.taskOrder,
  );
}

/**
 * Boolean view of the SAME owner above (the existing `execute.lane.start`
 * citation check): it never decides anything on its own.
 */
export function isDependencySatisfiedInConsumerBasis(input: DependencyAvailabilityInput): boolean {
  return resolveDependencyEvidenceInConsumerBasis(input).satisfied;
}

/**
 * The CLOSED typed reason a candidate Task is / is not the selected ready Task
 * (S72-A-T01 / PO-S72-A-03, acceptance E2E-85). The description is a pure
 * read-side projection of the SAME first-ready order and dependency judgement the
 * selection itself uses — it never carries a route, a next action, a
 * recommendation or a decision:
 *
 *   - `DEPENDENCY_READY`               — dependency-ready `IMPLEMENTATION_MISSING`
 *     candidate that is NOT the current selection because a stable-order earlier
 *     ready Task took it (a statement about the order, never an instruction);
 *   - `COMPLETED_CURRENT`              — reliably completed in the CURRENT
 *     accepted Plan generation (not a candidate);
 *   - `COMPLETED_CARRIED`              — reliably completed by an OLDER accepted
 *     generation and provably reusable here (carried; not a candidate);
 *   - `INVALIDATED_REDO`               — the ONE pairwise impact owner invalidated
 *     this Task, so it must be redone in the new lifecycle;
 *   - `OUTPUT_UNAVAILABLE_REDO`        — a durable effective outcome exists but
 *     its produced output is PROVABLY not available in this consumer execution
 *     basis, so it is not reusable here and the Task stays dispatchable
 *     (carry and availability consume the SAME owner — the dead end where the
 *     producer could not be re-dispatched while its successor's dependency was
 *     unprovable is closed);
 *   - `INCOMPLETE_NO_EFFECTIVE_OUTCOME` — no durable effective outcome: normal
 *     new implementation;
 *   - `DEPENDENCY_UNSATISFIED`         — a declared dependency is not satisfied
 *     (reliable accepted outcome or verified `EXISTING_SEAM`, actually available)
 *     in this consumer basis;
 *   - `EXISTING_SEAM_OBLIGATION`       — an `EXISTING_SEAM` obligation is proven
 *     on the code reality and is never a new implementation start;
 *   - `CURRENTNESS_UNPROVEN`           — defensive only: an effective outcome
 *     whose currentness is undecidable fails closed BEFORE any description is
 *     produced, so this reason is never returned by this owner.
 */
export type ReadySelectionReason =
  | 'DEPENDENCY_READY'
  | 'COMPLETED_CURRENT'
  | 'COMPLETED_CARRIED'
  | 'INVALIDATED_REDO'
  | 'OUTPUT_UNAVAILABLE_REDO'
  | 'INCOMPLETE_NO_EFFECTIVE_OUTCOME'
  | 'DEPENDENCY_UNSATISFIED'
  | 'EXISTING_SEAM_OBLIGATION'
  | 'CURRENTNESS_UNPROVEN';

/**
 * One candidate Task of the stable order: whether it IS the current ready Task,
 * plus its CLOSED typed standing reason (which is also why it is or is not
 * startable right now — a REDO reason therefore survives its own selection).
 */
export interface ReadySelectionEntry {
  readonly taskId: string;
  readonly selected: boolean;
  readonly reason: ReadySelectionReason;
}

/** The CLOSED ready-selection description (`describeReadySelection`). */
export interface ReadySelectionDescription {
  readonly sliceId: string;
  /** The selected Task of the stable order, or `null` when no Task is ready. */
  readonly selectedTaskId: string | null;
  /** ONE entry per candidate Task of the stable accepted-Plan order. */
  readonly entries: readonly ReadySelectionEntry[];
}

/**
 * Describe the ready selection of the current slice: for EVERY candidate Task of
 * the stable accepted-Plan order, whether it is the selected ready Task and the
 * CLOSED typed reason (S72-A-T01 / PO-S72-A-03).
 *
 * This is the ONE selection implementation: `selectNextReadyTask` returns exactly
 * this description's `selectedTaskId`, so the description can never disagree with
 * the decision the JIT derivation / `execute.task.start` / lane start consume. It
 * is a pure read (no MES write, no Git mutation) and it never emits a route or a
 * next action.
 *
 * @param input the lane slice id, the accepted-Thin-Plan task order, the
 *   durable facts, the REQUIRED closed CURRENT accepted Plan/work/Git binding
 *   (S03-STAGE-REVIEW-F001) and the optional accepted-Plan obligation
 *   classification + project root used to prove consumer-basis availability.
 * @returns the description of every candidate Task (`selectedTaskId: null` when
 *   no Task is ready).
 * @throws {SuccessorBarrierError} on malformed closed input and on an
 *   indeterminate (`unknown` / `ambiguous`) consumed outcome (typed fail-closed).
 */
export function describeReadySelection(input: SuccessorBarrierInput): ReadySelectionDescription {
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
  if (!isCanonicalWorktreeIdentity(gitBasis.worktree)) {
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
  const projectedRaw: ClassifySliceProofImpactInput | undefined = (input as SuccessorBarrierInput).projectedReplanImpact;
  const impact =
    rawImpact !== undefined
      ? resolveImpactCarryIndex(rawImpact, {
          acceptedPlanRef,
          planDigest,
          workId: bindingWorkId,
          gitBasis: bindingGitBasis,
        })
      : undefined;
// (residual closure) Every durable entry must be a fact-envelope object before
  // any relation pass reads it (null / non-object entries fail closed typed).
  for (const [index, raw] of durableFacts.entries()) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      barrierFail(`durable fact ${index} must be a MES fact envelope object (null / non-object entries fail closed)`);
    }
  }
  // (S97-B-T01 / PO-S97-B-01) 「提交与派生证明对照」: a caller-submitted pairwise
  // projection is closed against the SAME public derivation entry the readiness
  // seam consumes (same durable facts, same two exact digest-verified blobs). The
  // comparison is attempted only for a SUPPLIED, provable projection — the
  // existing E2E-39 Case G/H/J/K submission path (and every fixture without a
  // provable exact blob) keeps its submitted behaviour byte-identically. A derived
  // PO set that disagrees with the submission is a forged projection input ⇒ typed
  // no-write (H-3 / S97-B-T01).
  if (rawImpact !== undefined) {
    assertSubmittedProjectionObligations(
      rawImpact,
      rebindProjectedImpact(projectedRaw, {
        acceptedPlanRef,
        planDigest,
        workId: bindingWorkId,
        basis: bindingGitBasis,
      }),
    );
  }
  // (Replan 收敛整改 Steps 3–5) The ONE read-side currentness owner: Plan
  // succession + direct-predecessor validation + per-Task effective outcome.
  // `replanImpact.previous` must be the DIRECT predecessor derived from the
  // durable plan_acceptance chain (§5.1 / Case H); the effective outcome is
  // resolved by Plan succession + Work lineage + reliable Result binding.
  let perTask: ReadonlyMap<string, TaskEffectiveStatus>;
  let succession: PlanSuccession;
  try {
    succession = resolvePlanSuccession(durableFacts, { planRef: acceptedPlanRef, planDigest });
    if (impact !== undefined) {
      const mismatch = previousMismatch(succession, {
        planRef: impact.previousPlanRef,
        planDigest: impact.previousPlanDigest,
      });
      if (mismatch !== undefined) barrierFail(mismatch);
    }
    perTask = resolveEffectiveOutcomes(
      durableFacts,
      { planRef: acceptedPlanRef, planDigest },
      succession,
      impact !== undefined
        ? { planRef: impact.previousPlanRef, planDigest: impact.previousPlanDigest }
        : undefined,
    ).perTask;
  } catch (error) {
    if (error instanceof EffectiveOutcomeError) barrierFail(error.message);
    throw error;
  }
  // Cross-check the caller accepted_outcomes (already shape-validated by
  // resolveImpactCarryIndex) against the durable-derived effective outcome —
  // the SAME single-owner check as isDependencySatisfiedInConsumerBasis, so a
  // stale/superseded/foreign/fabricated accepted outcome is a typed binding
  // failure before any ready decision.
  if (impact !== undefined) {
    const mismatch = crossCheckAcceptedOutcomes(impact.acceptedOutcomes, perTask);
    if (mismatch !== undefined) {
      barrierBindingFail(`replanImpact.accepted_outcomes: ${mismatch}`);
    }
  }
  // (S97-B-T01 / PO-S97-B-02) 「跨代后续接纳的成对证明」: a STRICTLY OLDER-generation
  // accepted outcome that the current accepted Plan still owns needs the pairwise
  // carry / invalidate proof. Derive the SAME closed input the Stage readiness
  // seam derives (public entry, durable facts + the two exact digest-verified Plan
  // blobs), RE-BIND it to THIS lane's Work identity (contract §8) and hand it to
  // the ONE classifier — never a second classification, never a hand-assembled
  // projection. An input the derivation cannot prove keeps the EXISTING E2E-39
  // Case K minimal derivation below byte-identically.
  let projectionImpact: ImpactCarryIndex | undefined;
  if (
    impact === undefined &&
    hasOlderGenerationCarryCandidate(perTask, obligations, acceptedPlanRef, planDigest)
  ) {
    const derivedImpact = rebindProjectedImpact(projectedRaw, {
      acceptedPlanRef,
      planDigest,
      workId: bindingWorkId,
      basis: bindingGitBasis,
    });
    if (derivedImpact !== undefined) {
      projectionImpact = resolveImpactCarryIndex(derivedImpact, {
        acceptedPlanRef,
        planDigest,
        workId: bindingWorkId,
        gitBasis: bindingGitBasis,
      });
      const mismatch = previousMismatch(succession, {
        planRef: projectionImpact.previousPlanRef,
        planDigest: projectionImpact.previousPlanDigest,
      });
      if (mismatch !== undefined) barrierFail(`derived ${mismatch}`);
    }
  }
  // The published Slice output index (cross-lane availability) and the per-file
  // later-accepted index (bounded-repair supersession) are read by the ONE
  // produced-output availability owner below, and the carry decision consumes
  // that same owner (台账 D1).
  const published = buildPublishedOutputIndex(durableFacts);
  const trustedIntegrated = buildTrustedIntegratedSliceIndex(durableFacts, published, succession, acceptedPlanRef, planDigest);
  const consumerBasis = { head: bindingGitBasis.head, worktree: bindingGitBasis.worktree };
  // (S94-F-T01 / restart-published-output-availability) The durable Work lineage
  // the same availability owner reads to prove a successor Work's publication.
  const workLineage = buildWorkLineageIndex(durableFacts);
  // (S94-G-T01 / PO-S94-G-01, PO-S94-G-02 / S52-A-T02, E2E-39 Case K) The
  // later-accepted index and the pairwise classification are settled TOGETHER:
  // a SUBMITTED `replanImpact` wins byte-identically, and an UNSUBMITTED one is
  // derived in-transaction and closed against the SAME availability owner, so a
  // cross-generation carrying acceptance is provably current exactly when that
  // owner proves its own output usable here. Building the index from the ABSENT
  // classification would let the derived form answer differently from the
  // evidence it already read.
  // (S106-A-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 8 条;
  // ADR-092) The ONE narrow-carry conclusion this barrier consumes: the Slice's
  // obligation fingerprint is unchanged between its fact-bound accepted
  // generation and the CURRENT one, AND its historical produced output is proven
  // usable here. For such a Slice that conclusion is the SUFFICIENT currentness /
  // availability answer, so the independently invalidated full projection does
  // not overturn it. The SAME set is therefore handed to the later-accepted index
  // below, so the dependency proof and the ready-selection description settle on
  // ONE judgement — derived from the SAME facts / exact blobs / availability
  // owner as readiness, never a caller input, a boolean or a second resolver.
  const narrowCarriedSlices = normalizeNarrowCarriedSlices((input as SuccessorBarrierInput).narrowCarriedSlices);
  const resolvedImpact = resolveImpactDecision({
    submitted: impact,
    projection: projectionImpact,
    perTask,
    obligations,
    succession,
    acceptedPlanRef,
    planDigest,
    establishedCarriedSlices: narrowCarriedSlices,
    availabilityContext: (laterAccepted) => ({
      gitRoot,
      consumerBasis,
      published,
      laterAccepted,
      workLineage,
      trustedIntegrated,
      taskOrder: orderEntries.map((entry) => entry.taskId),
    }),
  });
  const impactDecision: ImpactCarryIndex | undefined = resolvedImpact.decision;
  const laterAccepted = resolvedImpact.laterAccepted;
  if (resolvedImpact.derived && impactDecision !== undefined) {
    // (S52-A-T02) "提交=派生": the derived accepted outcomes flow through the SAME
    // `crossCheckAcceptedOutcomes` identity chain, never a bypass.
    const mismatch = crossCheckAcceptedOutcomes(impactDecision.acceptedOutcomes, perTask);
    if (mismatch !== undefined) {
      barrierBindingFail(`derived replanImpact.accepted_outcomes: ${mismatch}`);
    }
  }
  const availabilityContext: ProducedOutputAvailabilityContext = {
    gitRoot,
    consumerBasis,
    published,
    laterAccepted,
    workLineage,
    trustedIntegrated,
    taskOrder: orderEntries.map((entry) => entry.taskId),
  };
  // The ONE dependency-satisfaction implementation (the same one the exported
  // evidence oracle wraps) — the boolean is its decision, never a parallel rule.
  const dependencySatisfied = (dep: string): boolean =>
    resolveDependencyEvidenceFromIndex(
      dep,
      obligations,
      consumerBasis,
      gitRoot,
perTask,
      published,
      laterAccepted,
      workLineage,
      trustedIntegrated,
      acceptedPlanRef,
      planDigest,
      impactDecision,
      narrowCarriedSlices,
      orderEntries.map((entry) => entry.taskId),
    ).satisfied;

  // (Framework Maintenance C2 ① / S72-A-T01 PO-S72-A-02) The standing of one Task
  // under the CURRENT accepted Plan AND in THIS consumer execution basis. It is the
  // ONE internal classification both the fail-closed pre-pass and the ready
  // description consume, and it reuses the same availability owner the dependency
  // and carry decisions consume (台账 D1):
  //
  //   - `complete-current`   — a durable effective outcome of the current generation;
  //   - `complete-carried`   — an OLDER-generation effective outcome the ONE impact
  //     owner provably carries AND whose produced output this consumer basis does
  //     not prove unusable;
  //   - `redo-invalidated`   — the ONE impact owner invalidated it (real Task-contract
  //     change): it must be redone;
  //   - `redo-unavailable`   — a durable accepted outcome exists, but its produced
  //     output is PROVABLY not available here, so reuse is impossible in this basis:
  //     the Task stays dispatchable (redo) instead of blocking every successor on a
  //     dependency that can never be proven (the D1 dead end);
  //   - `incomplete`         — no durable effective outcome: normal new work;
  //   - `unknown`            — currentness is unprovable: an EXPLICIT typed
  //     fail-closed, never an automatic redo of every producer.
  type TaskStanding =
    | { readonly kind: 'seam' }
    | { readonly kind: 'complete-current' }
    | { readonly kind: 'complete-carried' }
    | { readonly kind: 'redo-invalidated' }
    | { readonly kind: 'redo-unavailable' }
    | { readonly kind: 'incomplete' }
    | { readonly kind: 'unknown' };

  const standingOf = (taskId: string): TaskStanding => {
    if (obligations[taskId]?.obligation_state === 'EXISTING_SEAM') return { kind: 'seam' };
    const eff = perTask.get(taskId);
    if (eff === undefined || eff.kind === 'none') return { kind: 'incomplete' };
    if (eff.kind === 'unknown' || eff.kind === 'ambiguous') return { kind: 'unknown' };
    const outcome = eff.outcome;
    const classification = classifyEffectiveOutcome(outcome, acceptedPlanRef, planDigest, impactDecision);
    if (classification === 'valid') {
      // The CURRENT generation's own accepted outcome is complete as recorded —
      // completion is never re-opened by re-reading its output bytes. The ONE
      // exception is a same-generation RESTART / rebuild: an outcome produced by a
      // Work attempt this lineage already superseded is reusable in the rebuilt
      // basis only when the SAME availability owner does not prove it unusable
      // (an unaffected Task keeps its provenance; an outcome the rebuilt tree no
      // longer carries becomes a decided redo, which is what opens the real
      // new-Work acceptance path — `tech-spec/contracts.md#/entities/restart-published-output-availability`).
      if (outcome.planRef === acceptedPlanRef && outcome.planDigest === planDigest && outcome.generationCurrent !== false) {
        if (!outcome.workAttemptSuperseded) return { kind: 'complete-current' };
        return observeProducedOutputAvailability(outcome, availabilityContext) === 'unavailable'
          ? { kind: 'redo-unavailable' }
          : { kind: 'complete-current' };
      }
      // An OLDER-generation outcome is reusable HERE only when reuse is decided
      // (carry) AND the SAME availability owner does not prove the output unusable.
      return observeProducedOutputAvailability(outcome, availabilityContext) === 'unavailable'
        ? { kind: 'redo-unavailable' }
        : { kind: 'complete-carried' };
    }
    // (S100-K-T01 / narrow-carry-leg 第 8 条) The ONE narrow-carry conclusion is
    // the SUFFICIENT currentness / availability answer for an older-generation
    // outcome of a carried Slice: the independently classified `invalidated`
    // (or its absence) never overturns it, and the SAME availability owner still
    // has to prove the produced output usable in THIS basis.
    if (
      (outcome.planRef !== acceptedPlanRef ||
        outcome.planDigest !== planDigest ||
        outcome.generationCurrent === false) &&
      narrowCarriedSlices.has(taskId.slice(0, taskId.lastIndexOf('-'))) &&
      observeProducedOutputAvailability(outcome, availabilityContext) === 'available'
    ) {
      return { kind: 'complete-carried' };
    }
    if (classification === 'invalid') return { kind: 'redo-invalidated' };
    // `unknown`: no impact evidence decides currentness. The ONLY case that is not
    // an indeterminate fail-closed is a carry candidate the availability owner
    // excluded in the derived branch — there the outcome IS proven unusable in this
    // basis, which is a decided redo, not an undecidable currentness.
    if (impactDecision?.unavailableTaskIds.has(taskId)) return { kind: 'redo-unavailable' };
    return { kind: 'unknown' };
  };

  const consumed = new Set<string>();
  for (const entry of orderEntries) {
    consumed.add(entry.taskId);
    for (const dep of entry.dependsOnTaskIds) consumed.add(dep);
  }
  for (const taskId of consumed) {
    if (obligations[taskId]?.obligation_state === 'EXISTING_SEAM') continue;
    const eff = perTask.get(taskId);
    // Ambiguity is a perTask-level indeterminacy: multiple reliable outcomes the
    // durable Work lineage cannot uniquely order → typed fail-closed, never
    // resolved by array order / newest-wins (§2.0.1 / Case F).
    if (eff?.kind === 'ambiguous') {
      barrierFail(
        `task ${JSON.stringify(taskId)} carries multiple reliable outcomes that the durable Work lineage cannot uniquely order — ambiguous effective outcome, typed fail-closed (never resolved by array order / newest-wins) (§2.0.1 / Case F)`,
      );
    }
    // The CLASSIFIED standing owns currentness: an effective outcome bound to an
    // older accepted-Plan generation stays `unknown` until the ONE impact owner
    // proves carry / invalidate, or until the SAME availability owner proves the
    // output unusable here (a decided redo) — a superseded or unproven older
    // outcome never fabricates a redo or a carry (§2.0 / C2 ①).
    if (standingOf(taskId).kind === 'unknown') {
      barrierFail(
        `task ${JSON.stringify(taskId)} carries a durable accepted outcome that cannot be proven current or carried forward under the current accepted Plan (missing / unresolved replan-impact evidence) — explicit unknown, no automatic redo (§2.0 / C2 ①)`,
      );
    }
  }

  // 3) First incomplete IMPLEMENTATION_MISSING task whose every dependency is
  //    reliably satisfied AND actually available (stable accepted-plan order);
  //    `selectedTaskId: null` when no candidate. An EXISTING_SEAM Task is never a
  //    candidate for a new implementation start (its obligation is a satisfied
  //    seam, not missing work). The description is projected in the SAME pass, so
  //    it can never disagree with the selection.
  const entries: ReadySelectionEntry[] = [];
  let selectedTaskId: string | null = null;
  for (const entry of orderEntries) {
    const standing = standingOf(entry.taskId);
    let reason: ReadySelectionReason;
    let candidate: boolean;
    switch (standing.kind) {
      case 'seam':
        reason = 'EXISTING_SEAM_OBLIGATION';
        candidate = false;
        break;
      case 'complete-current':
        reason = 'COMPLETED_CURRENT';
        candidate = false;
        break;
      case 'complete-carried':
        reason = 'COMPLETED_CARRIED';
        candidate = false;
        break;
      case 'redo-invalidated':
        reason = 'INVALIDATED_REDO';
        candidate = true;
        break;
      case 'redo-unavailable':
        reason = 'OUTPUT_UNAVAILABLE_REDO';
        candidate = true;
        break;
      case 'incomplete':
        reason = 'INCOMPLETE_NO_EFFECTIVE_OUTCOME';
        candidate = true;
        break;
      default:
        // Defensive: the pre-pass above already failed closed on an unprovable
        // currentness, so a description never reports one as selectable.
        reason = 'CURRENTNESS_UNPROVEN';
        candidate = false;
        break;
    }
    let selected = false;
    if (candidate) {
      if (!entry.dependsOnTaskIds.every(dependencySatisfied)) {
        // The successor barrier holds: a declared dependency is not satisfied in
        // this consumer basis (the ONE dependency-satisfaction owner above).
        reason = 'DEPENDENCY_UNSATISFIED';
      } else if (selectedTaskId === null) {
        // The first dependency-ready candidate of the stable order is the current
        // ready Task; its standing reason is KEPT (a redo Task says WHY it is
        // being redone instead of losing that fact to a bare "selected").
        selectedTaskId = entry.taskId;
        selected = true;
      } else {
        // Dependency-ready but a stable-order earlier ready Task took the
        // selection: a description of the order, never an instruction.
        reason = 'DEPENDENCY_READY';
      }
    }
    entries.push({ taskId: entry.taskId, selected, reason });
  }
  return { sliceId, selectedTaskId, entries };
}

/**
 * Render one ready-selection description as the deterministic, human-readable
 * text the typed refusal carries (S72-A-T01 / PO-S72-A-03 / PO-S72-A-04).
 *
 * The rendering is a PROJECTION of the closed description only: it names every
 * candidate Task with its closed typed reason and the selected Task, so a
 * failure explains WHY nothing is startable instead of only `(none)`. It never
 * renders a route, a next action or a replan decision.
 */
export function renderReadySelection(description: ReadySelectionDescription): string {
  const entries = description.entries
    .map((entry) => `${entry.taskId}=${entry.reason}`)
    .join(', ');
  return `describeReadySelection: [${entries}] selected=${description.selectedTaskId ?? 'none'}`;
}

/**
 * The first dependency-ready Task of the current slice: EXACTLY the
 * `describeReadySelection` owner's `selectedTaskId` (one implementation, one
 * decision), projected as the list shape the existing consumers use.
 *
 * @returns a list containing the first ready task id, or `[]` when no task is
 *   ready (every incomplete candidate is blocked on an unsatisfied OR
 *   actually-unavailable dependency).
 * @throws {SuccessorBarrierError} on malformed closed input.
 */
export function selectNextReadyTask(input: SuccessorBarrierInput): string[] {
  const description = describeReadySelection(input);
  return description.selectedTaskId === null ? [] : [description.selectedTaskId];
}
