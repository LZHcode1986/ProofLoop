/**
 * @proofloop/runtime — mechanical catalog family: Execute Git lifecycle
 * (R4 / G6, ADR-026 / E2E-33 / STATIC-41, .agents/contracts/brain/automation/runtime.md#/entities/mes-binding-critical-identity /
 * §5.3, .agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary).
 *
 * Git mutation stays where it already belongs (boundary close / integration
 * apply / worktree create+remove). After a SUCCESSFUL mechanical Git
 * transaction, Brain authorizes the corresponding semantic persistence event
 * using the MECHANICAL RESULT, never a pre-assembled Git fact envelope:
 *
 *   - `execute.git_candidate`: candidate publication → the existing
 *     `buildCandidateFact` (canonical `candidate_ref` is Runtime-derived from
 *     the canonical Stage/Slice identity, `candidate_base_ref` / `commit_sha`
 *     / `changed_files` equal the mechanical boundary result; the base is a
 *     mechanical Git fact — write-time derive-or-refuse against the candidate
 *     commit's parent, read-side re-derived (ref → commit → parent), never
 *     trusted as a stored copy);
 *   - `execute.git_integration`: integration apply → the existing
 *     `buildIntegrationFact` with field-for-field equality against the
 *     mechanical `integration_result` (dirty_after must be empty);
 *   - `execute.git_cleanup`: cleanup → the existing `buildCleanupFact` bound
 *     to the already-durable integration fact of the current lane (the
 *     preceding integration fact is RESOLVED, never caller-supplied).
 *
 * Runtime derives (never caller-supplied) the current open cycle, the current
 * accepted generation binding, the current Work lineage tip, `work_id`,
 * `plan_binding`, `git_basis` and the exact Git fact equality validation.
 * Git and MES remain distinct authorities with truthful partial-failure
 * semantics — this seam NEVER merges Git mutation and MES persistence into a
 * mega-transaction.
 *
 * Caller-owned: the Brain-authorized transition subject (`stage_id`,
 * `slice_id`) and the mechanical Git result of the completed transaction.
 */
import {
  acceptedGenerationBindingMatches,
  resolveCurrentAcceptedGeneration,
  resolveCurrentWorkTip,
  resolveWorkLineageTips,
  workLineageKeyForAcceptedGeneration,
  workLineageKeyOf,
} from './binding';
import {
  isCycleClosed,
  openCycleDurabilityOfContext,
  resolveCurrentOpenCycle,
  supportScopeOfContext,
} from './cycle';
import {
  buildCandidateFact,
  buildIntegrationFact,
  buildCleanupFact,
  attemptScopeOfWorkId,
  isLegacyPlainGitAttempt,
  IntegrationStateError,
  // (S95-C-T01 / PO-S95-C-01, PO-S95-C-02) the accepted conflict Finding is the
  // ONE currentness fact that closes an old attempt's write/queue eligibility,
  // and it is the ONE source of the same-lane rebuild's exact conflict tuple.
  resolveConflictRebuildBasis,
} from '../execute/integration-state';
// (S95-C-T01 / PO-S95-C-01) the accepted conflict Finding's eligibility closure.
import { conflictClosedWorkIds } from './history-oracle';
import type { ConflictRebuildBasis } from '../execute/integration-state';
// (S95-C-T01 / PO-S95-C-02) The same-lane rebuild is a WORKTREE mechanical
// operation, so its durable precondition speaks the worktree family's typed
// codes — never a second error family for one operation.
import { GitWorktreeError } from '../git-worktree';
import { canonicalCandidateRef } from '../git-boundary';
import { canonicalStringify } from '../canonical';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readCvBasis } from '../execute/cv-result';
// (S93-F-T02 / PO-S93-F-02) The SAME Current Operational Basis selection the
// read projections consume — the gates never feed `readCvBasis` the raw snapshot.
import { selectCurrentOperationalFacts } from './status';
import {
  IntegrationError,
  readGitWorktreePresence,
  readCommitEvidence,
} from '../git-integration';
import type { CommitEvidence } from '../git-integration';
import { createMesSnapshotStore } from './store';
import type { IntegrationErrorCode } from '../git-integration';
import { materializeFail, MesMaterializationError } from './materialization-error';
import { verifyProjectReadySuccessionGraphError } from './terminal';
import type {
  MesSemanticEvent,
  MesSemanticEventCatalogEntry,
  MesSemanticEventHandler,
  MesSemanticEventMaterialization,
  MesSemanticEventNestedFieldDeclaration,
} from './semantic-event';
import { MES_GIT_BASIS_FIELDS } from './types';
import type { MesFactEnvelope, MesGitBasis, MesPlanBinding } from './types';
import { payloadString, isNonEmptyString } from './semantic-event-common';

/** The three Git-lifecycle event kinds. */
export const GIT_CANDIDATE_EVENT_KIND = 'execute.git_candidate';
export const GIT_INTEGRATION_EVENT_KIND = 'execute.git_integration';
export const GIT_CLEANUP_EVENT_KIND = 'execute.git_cleanup';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * (S23-C-T01 / DEV-01) Cycle / accepted-generation / Work-tip resolution is the
 * ONE shared implementation in `./binding`. This family contributes only its own
 * wording — no private copy may decide currentness again.
 */
const GIT_TEXTS = {
  noOpenCycle: 'no Git materialization before an accepted Plan generation exists',
  noAcceptedGeneration: '',
  noWorkAttempt: 'Git lifecycle',
};

/** Shared relation + binding resolution for the three Git lifecycle kinds. */
/** The caller-owned lane subject (`stage_id` / `slice_id`) of one Git event. */
function lanePayloadScope(
  event: MesSemanticEvent,
  eventKind: string,
): { readonly stageId: string; readonly sliceId: string } {
  const stageId = payloadString(event, 'stage_id', eventKind);
  const sliceId = payloadString(event, 'slice_id', eventKind);
  // THE lane addressing form: a slice id carries the canonical `<stage>-`
  // prefix AND a non-empty slice suffix. The former
  // `slice(0, sliceId.indexOf('-'))` comparison dropped only the LAST character
  // of a DASH-FREE id (`'S03X'` read as `'S03'`, `'S03'` read as `'S0'`), so an
  // address that belongs to NO lane was accepted; the empty suffix `'S03-'`
  // passed too. Such requests then fell through to the Work-lineage refusal and
  // blamed a missing attempt instead of naming the malformed address. A slice
  // of a DIFFERENT stage is refused exactly as before.
  const stagePrefix = `${stageId}-`;
  if (!sliceId.startsWith(stagePrefix) || sliceId.length === stagePrefix.length) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} slice_id ${JSON.stringify(sliceId)} does not belong to stage ${JSON.stringify(stageId)} — no-write`,
      eventKind,
    );
  }
  return { stageId, sliceId };
}

/**
 * (contracts.md §2.1.3 增量 / acceptance E2E-97, PO-S96-C-05) Reconcile the
 * SUBMITTED members of one request-level version object with the durable basis
 * of the CURRENT Work attempt.
 *
 * An OMITTED member (whole object or a single member) resolves from the Work
 * basis; a SUBMITTED member is compared EXACTLY and a mismatch is a typed
 * no-write BEFORE any write. Omission is the only way to resolve from the Work:
 * a submitted value is never silently replaced by the Work basis, and the
 * resolution source is never the main repository's latest HEAD.
 */
function requireRequestVersionMembersMatchWorkBasis(
  event: MesSemanticEvent,
  eventKind: string,
  workBasis: MesGitBasis,
): void {
  const requested: unknown = event.binding.git_basis;
  if (requested === undefined) return;
  if (!isRecord(requested)) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} request git_basis must be a version object when present — no-write`,
      eventKind,
    );
  }
  for (const member of MES_GIT_BASIS_FIELDS) {
    const submitted = requested[member];
    if (submitted === undefined) continue;
    if (submitted === workBasis[member]) continue;
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} submitted git_basis.${member} ${JSON.stringify(submitted)} does not equal the current Work basis ${JSON.stringify(workBasis[member])} — a submitted version member is checked exactly (omit it to resolve from the Work attempt), no-write（§2.1.3 / E2E-97）`,
      eventKind,
    );
  }
}

function resolveLaneBasis(
  event: MesSemanticEvent,
  eventKind: string,
  context: { readonly current: readonly MesFactEnvelope[]; readonly replayCycle?: string },
  cycleOverride?: string,
): {
  readonly stageId: string;
  readonly sliceId: string;
  readonly workId: string;
  readonly planBinding: MesPlanBinding;
  readonly gitBasis: MesGitBasis;
} {
  const { stageId, sliceId } = lanePayloadScope(event, eventKind);
  const cycle = cycleOverride ?? context.replayCycle ?? resolveCurrentOpenCycle(eventKind, context.current, openCycleDurabilityOfContext(context), GIT_TEXTS);
  const generation = resolveCurrentAcceptedGeneration(eventKind, context.current, stageId, cycle, GIT_TEXTS);
  const acceptedBinding = generation.plan_binding;
  if (acceptedBinding === undefined || acceptedBinding.binding_stage !== 'accepted') {
    materializeFail('binding-mismatch', `semantic event ${eventKind} accepted generation ${JSON.stringify(generation.fact_id)} carries no accepted binding — no-write`, eventKind);
  }
  const workTip = resolveCurrentWorkTip(
    eventKind,
    context.current,
    stageId,
    sliceId,
    acceptedBinding as unknown as MesPlanBinding & { accepted_plan_ref: string; plan_digest: string },
    GIT_TEXTS,
  );
  const gitBasis = workTip.git_basis;
  if (gitBasis === undefined) {
    materializeFail('binding-mismatch', `semantic event ${eventKind} current Work attempt carries no Git basis — no-write`, eventKind);
  }
  // (contracts.md §2.1.3 增量 / E2E-97, PO-S96-C-05) The Git-lifecycle family has
  // exactly THREE request-version states for an established Work attempt:
  // OMITTED (whole object or any member) resolves from the Work basis; EXPLICIT
  // CORRECT keeps the same durable bytes; EXPLICIT WRONG is a typed no-write
  // BEFORE any write. Every durable git fact always binds the CURRENT Work
  // basis, and its mechanical outputs (candidate_ref / integration payload /
  // cleanup binding) stay derived by the existing builders from the real Git
  // result.
  requireRequestVersionMembersMatchWorkBasis(event, eventKind, gitBasis);
  return {
    stageId,
    sliceId,
    workId: workTip.work_id as string,
    planBinding: acceptedBinding as unknown as MesPlanBinding,
    gitBasis,
  };
}

/** Runtime-derived lane identity of the event being materialized. */
interface LaneIdentity {
  readonly stageId: string;
  readonly sliceId: string;
  readonly workId: string;
}

/** The three Git-lifecycle fact subkinds. */
type GitLifecycleSubkind = 'candidate' | 'integration' | 'cleanup';

/**
 * THE single "durable Git fact of the CURRENT lane" predicate (S21-D-T02,
 * family-complete): a fact speaks for this lane only when it names the same
 * Work identity, the same Stage AND the same Slice scope, and carries NO Task
 * scope. Every candidate / integration selection in this module goes through
 * here — a hand-written filter that omits `stage_id` or accepts a `task_id`
 * would let a foreign or Task-scoped fact stand in for the lane's own.
 */
function isCurrentLaneGitFact(
  fact: MesFactEnvelope,
  lane: LaneIdentity,
  subkind: GitLifecycleSubkind,
): boolean {
  return (
    fact.fact_kind === 'git' &&
    fact.git_subkind === subkind &&
    fact.work_id === lane.workId &&
    fact.scope?.stage_id === lane.stageId &&
    fact.scope?.slice_id === lane.sliceId &&
    fact.scope?.task_id === undefined
  );
}

/** Every durable Git fact of `subkind` that belongs to `lane` (order-preserving). */
function currentLaneGitFacts(
  current: readonly MesFactEnvelope[],
  lane: LaneIdentity,
  subkind: GitLifecycleSubkind,
): MesFactEnvelope[] {
  return current.filter((fact) => isCurrentLaneGitFact(fact, lane, subkind));
}

function builderOrNoWrite(eventKind: string, fn: () => MesFactEnvelope): MesFactEnvelope {
  try {
    return fn();
  } catch (error) {
    const detail =
      error instanceof IntegrationStateError
        ? `${error.code}: ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error);
    materializeFail('invalid-derived-fact', `semantic event ${eventKind} Git fact construction failed: ${detail} — no-write`, eventKind);
  }
}

/**
 * Dedup/conflict gate over the deterministic Git fact identity: a byte-
 * identical replay collapses idempotently (return the ALREADY-durable fact
 * so the transaction sees no new materialization); a same fact_id with a
 * different payload is a typed conflict no-write (the git execution payload
 * is all-or-nothing immutable history, R4 acceptance).
 */
function gitReplayOrConflict(
  eventKind: string,
  derived: MesFactEnvelope,
  current: readonly MesFactEnvelope[],
): { readonly facts: MesFactEnvelope[]; readonly isNew: boolean } {
  const derivedLane: LaneIdentity | null =
    isNonEmptyString(derived.work_id) && isNonEmptyString(derived.scope?.stage_id) && isNonEmptyString(derived.scope?.slice_id)
      ? { workId: derived.work_id, stageId: derived.scope.stage_id, sliceId: derived.scope.slice_id }
      : null;
  const existing = current.find(
    (fact) =>
      fact.fact_id === derived.fact_id &&
      fact.fact_kind === 'git' &&
      fact.git_subkind === derived.git_subkind &&
      // A durable fact is only "our own same-identity fact" when it agrees on
      // the lane identity too (same single predicate as every selection).
      (derivedLane === null ||
        isCurrentLaneGitFact(fact, derivedLane, derived.git_subkind as GitLifecycleSubkind)),
  );
  if (existing === undefined) return { facts: [derived], isNew: true };
  // Byte-identical replay of an ALREADY durable Git fact: return it untouched.
  // The S21-D-T02 gates guard NEW writes only — a durable historical fact is
  // never re-judged (PO-S21-D-11).
  if (canonicalStringify(existing) === canonicalStringify(derived)) return { facts: [existing], isNew: false };
  materializeFail(
    'conflict',
    `semantic event ${eventKind} durable git fact ${JSON.stringify(derived.fact_id)} already exists with a different payload — same Git lifecycle identity, different mechanical result, no-write`,
    eventKind,
  );
}


// ---------------------------------------------------------------------------
// S21-D-T02 — CV↔Git closure gates (PO-S21-D-05..10). NEW writes only.
// ---------------------------------------------------------------------------

/** Canonical REQ-5 basis digest of `(head, tree)` (same derivation as the CV). */
function basisDigestOfCommit(head: string, tree: string): string {
  return createHash('sha256').update(Buffer.from(canonicalStringify({ head, tree }), 'utf8')).digest('hex');
}

function requireProjectRoot(eventKind: string, root: string | undefined): string {
  if (!isNonEmptyString(root)) {
    materializeFail(
      'unreadable',
      `semantic event ${eventKind} requires the canonical project root to recheck the Git closure — no-write`,
      eventKind,
    );
  }
  return root as string;
}

/** Run a read-only Git recheck; any Git failure is a typed no-write. */
function readGitEvidence<T>(eventKind: string, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof IntegrationError) {
      materializeFail('unreadable', `semantic event ${eventKind} Git recheck failed (${error.code}: ${error.message}) — no-write`, eventKind);
    }
    throw error;
  }
}

/**
 * PO-S21-D-05 / PO-S21-D-06: require the lane's CURRENT CV round to be uniquely
 * trustworthy and PASS for exactly the given live basis. The judgment is read
 * from durable facts only (finding binding + exact `(head, digest)` match).
 */
function requireCurrentCvPass(
  eventKind: string,
  current: readonly MesFactEnvelope[],
  args: { readonly stageId: string; readonly sliceId: string; readonly head: string; readonly digest: string },
): void {
  // (S93-F-T02 / PO-S93-F-02) SAME read set as `status`: the Current
  // Operational Basis selection (relation-valid ∩ current Work attempt, with
  // dispositions inheriting their owner Finding's currentness) runs FIRST, then
  // the one CV basis reader. A superseded attempt / relation-invalid record
  // therefore never answers — nor collides with — the current round.
  const reading = readCvBasis(selectCurrentOperationalFacts(current), {
    stage_id: args.stageId,
    slice_id: args.sliceId,
    basis: { head: args.head, basis_diff_digest: args.digest },
  });
  if (!reading.trustworthy) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} cannot establish the current CV round (${
        reading.reason
      }) — the verification basis is not provable, no-write`,
      eventKind,
    );
  }
  if (reading.verdict !== 'PASS') {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} current CV round verdict is ${JSON.stringify(
        reading.verdict,
      )} for the live basis — only a PASS record may close the Git fact, no-write`,
      eventKind,
    );
  }
}

/**
 * PO-S21-D-07 — the candidate gate.
 *
 * The candidate ref must resolve, its parent must BE the recorded CV `head`, the
 * digest recomputed from `(head, candidate^{tree})` must BE the record's
 * `basis_diff_digest`, and that record must be the unique trustworthy PASS.
 * Neither the fact this event will write nor the post-freeze live diff is read.
 * The caller-supplied `candidate_base_ref` must resolve (ref or commit) to
 * EXACTLY that parent commit — derive-or-refuse, so a wrong base never
 * becomes durable (NEW writes only; byte-identical durable replays stay
 * idempotent).
 */
function gateCandidate(
  eventKind: string,
  current: readonly MesFactEnvelope[],
  args: { readonly root: string; readonly stageId: string; readonly sliceId: string; readonly candidateRef: string; readonly baseRef: string; readonly commitSha: string },
): void {
  const refEvidence = readGitEvidence(eventKind, () => readCommitEvidence(args.root, args.candidateRef));
  if (refEvidence.commit !== args.commitSha) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} candidate ref ${JSON.stringify(args.candidateRef)} resolves to ${refEvidence.commit}, not the recorded commit ${args.commitSha} — no-write`,
      eventKind,
    );
  }
  // Same single-source rule as the integration gate: the tree/parent judgments
  // use the REF resolution above (the ref was just proven to name exactly
  // `commitSha`), never a second independent reading.
  const commit = refEvidence;
  const parent = commit.parents[0];
  if (parent === undefined) {
    materializeFail('binding-mismatch', `semantic event ${eventKind} candidate commit carries no parent commit — no-write`, eventKind);
  }
  // Write-time derive-or-refuse (the S32 data-entry incident): the base is a
  // MECHANICAL Git fact — the parent of the commit the canonical candidate
  // ref resolves to. A caller-supplied candidate_base_ref (ref or commit)
  // that does not resolve to exactly that parent is a typed no-write, so a
  // wrong value never becomes durable.
  const baseEvidence = readGitEvidence(eventKind, () => readCommitEvidence(args.root, args.baseRef));
  if (baseEvidence.commit !== parent) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} candidate_base_ref ${JSON.stringify(args.baseRef)} resolves to ${baseEvidence.commit}, not the candidate commit's parent ${JSON.stringify(parent)} — no-write`,
      eventKind,
    );
  }
  requireCurrentCvPass(eventKind, current, {
    stageId: args.stageId,
    sliceId: args.sliceId,
    head: parent as string,
    digest: basisDigestOfCommit(parent as string, commit.tree),
  });
}

/**
 * Ancestor-or-equality over the EXISTING read-only evidence seam: walk the
 * parent graph of `commit` with `readCommitEvidence` until `ancestor` shows
 * up. No second Git reading surface — this family keeps consuming the one
 * recheck seam it already owns (`readGitEvidence` + `readCommitEvidence`).
 */
function isAncestorOrEqualCommit(
  eventKind: string,
  root: string,
  ancestor: string,
  commit: string,
): boolean {
  if (ancestor === commit) return true;
  const seen = new Set<string>([commit]);
  const queue: string[] = [commit];
  while (queue.length > 0) {
    const sha = queue.shift() as string;
    const evidence = readGitEvidence(eventKind, () => readCommitEvidence(root, sha));
    for (const parent of evidence.parents) {
      if (parent === ancestor) return true;
      if (!seen.has(parent)) {
        seen.add(parent);
        queue.push(parent);
      }
    }
  }
  return false;
}

/** One read-only/objects-only Git step of the recheck, typed like the seams. */
function runReplayGit(
  root: string,
  args: readonly string[],
  code: IntegrationErrorCode,
): string {
  try {
    return execFileSync('git', [...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    throw new IntegrationError(
      code,
      `git ${args.join(' ')} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * The stale-base content oracle: recompute the three-way application of the
 * candidate patch (`base_commit..candidate_commit`) onto the INTEGRATION
 * PARENT's tree and return the resulting tree. This is the applier's own
 * conflict-check primitive (`git merge-tree --write-tree --merge-base`, exit 1
 * on genuine conflict) — it never touches HEAD/index/worktree, and the
 * ancestor relation (ours is behind theirs) resolves trivially, exactly as
 * `applyIntegration` accepts it.
 *
 * `recomputeAppliedTree` replays `base..candidate` onto the base's OWN tree,
 * which can only ever re-derive the candidate tree — it cannot express the
 * stale-base transaction `applyIntegration` performed (patch applied onto an
 * ADVANCED target, Integration Contract §3/§6/§7).
 */
function recomputeIntegratedTree(
  root: string,
  request: {
    readonly base_commit: string;
    readonly parent_commit: string;
    readonly candidate_commit: string;
  },
): string {
  const out = runReplayGit(
    root,
    ['merge-tree', '--write-tree', '--merge-base', request.base_commit, request.parent_commit, request.candidate_commit],
    'INTEGRATION.CONFLICT',
  );
  const tree = out.split('\n')[0].trim();
  if (!/^[0-9a-f]{40}$/u.test(tree)) {
    throw new IntegrationError(
      'INTEGRATION.GIT_UNAVAILABLE',
      `git merge-tree produced no tree oid (first line: ${JSON.stringify(tree.slice(0, 64))})`,
    );
  }
  return tree;
}

/**
 * PO-S21-D-08 — the integration gate (content-level mechanical equivalence).
 * Stale-base allowed per Integration Contract §3: the integration parent must
 * contain the candidate base as an ancestor (fast-forward is the degenerate
 * case), and the candidate patch replayed onto the parent tree must reproduce
 * the integration commit's tree.
 *
 * The base is mechanically derived (ref → commit → parent of the candidate
 * commit); the stored `candidate_base_ref` is never trusted here.
 */
function gateIntegration(
  eventKind: string,
  current: readonly MesFactEnvelope[],
  basis: { readonly stageId: string; readonly sliceId: string; readonly workId: string },
  args: { readonly root: string; readonly commitSha: string; readonly changedFiles: readonly string[] },
): void {
  const candidateFacts = currentLaneGitFacts(
    current,
    { stageId: basis.stageId, sliceId: basis.sliceId, workId: basis.workId },
    'candidate',
  );
  if (candidateFacts.length !== 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} requires exactly ONE durable candidate Git fact of the current lane (found ${candidateFacts.length}) — no-write`,
      eventKind,
    );
  }
  const candidate = candidateFacts[0];
  // (S95-C-T01 / PO-S95-C-01; contracts §4.7「冲突授权」) The Brain's acceptance
  // of the exact conflict Finding closes this attempt's candidate eligibility —
  // the old candidate is never integrated again, not even in the window before a
  // successor Work is durable.
  if (typeof candidate.work_id === 'string' && conflictClosedWorkIds(current).has(candidate.work_id)) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} the lane's candidate belongs to Work attempt ${JSON.stringify(
        candidate.work_id,
      )} whose exact conflict Finding the Brain already ACCEPTED — that attempt's write and queue eligibility is closed (a same-lane rebuild plus a successor Work is the only continuation), no-write`,
      eventKind,
    );
  }
  const candidateCommit = candidate.commit_sha;
  const candidateRef = candidate.candidate_ref;
  if (!isNonEmptyString(candidateCommit) || !isNonEmptyString(candidateRef)) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} durable candidate fact carries no commit/ref — no-write`,
      eventKind,
    );
  }
  if (args.commitSha === candidateCommit) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} the candidate commit itself cannot be the integration result — no-write`,
      eventKind,
    );
  }

  // The candidate ref recorded by the durable candidate fact is the ONE source
  // of the candidate identity at integration time: it must still resolve to the
  // recorded commit. Reading the recorded `commit_sha` alone would let a lane
  // that re-pointed the ref (a) integrate a candidate nobody published and
  // (b) prove the CV basis against a commit the ref no longer names.
  const candidateEvidence = readGitEvidence(eventKind, () => readCommitEvidence(args.root, candidateRef as string));
  if (candidateEvidence.commit !== candidateCommit) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} candidate ref ${JSON.stringify(candidateRef)} now resolves to ${
        candidateEvidence.commit
      }, not the recorded candidate commit ${candidateCommit} — the published candidate is not this one, no-write`,
      eventKind,
    );
  }
  // Every later tree/parent judgment uses THIS resolution (single reading).
  const commit = readGitEvidence(eventKind, () => readCommitEvidence(args.root, args.commitSha));
  const parent = commit.parents[0];
  const cvHead = candidateEvidence.parents[0];
  if (parent === undefined) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} integration commit carries no parent commit — no-write`,
      eventKind,
    );
  }
  if (cvHead === undefined) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} candidate commit carries no parent commit — no-write`,
      eventKind,
    );
  }
  // The base is a MECHANICAL Git fact: the parent of the commit the recorded
  // candidate ref resolves to (`candidateEvidence` — the single reading
  // above). The stored `candidate_base_ref` is caller-supplied history and
  // never enters this judgment (the S32 data-entry incident: a wrong stored
  // base must not be able to block the integration binding).
  // Integration Contract §3 (stale-base allowed): the integration parent must
  // CONTAIN that base as an ancestor (ancestor-or-equal). Fast-forward
  // (parent == base) is the degenerate case; a parent that advanced past the
  // base is legal, a parent outside the base's history is a typed no-write.
  const baseCommit = cvHead as string;
  if (!isAncestorOrEqualCommit(eventKind, args.root, baseCommit, parent as string)) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} integration commit parent ${JSON.stringify(parent)} does not contain the candidate base ${JSON.stringify(baseCommit)} (the parent of the candidate commit) as an ancestor — no-write`,
      eventKind,
    );
  }

  // Integration Contract §7 fixes the canonical message as
  // `integration: <stage-id>-<slice-id>`: the FULL slice id, exactly as the
  // applier (`applyIntegration`) writes it. Stripping the stage prefix here
  // would expect a message the producer never produces, so every real
  // `integration apply` result would be rejected.
  const expectedMessage = `integration: ${basis.stageId}-${basis.sliceId}`;
  if (commit.message.trim() !== expectedMessage) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} integration commit message ${JSON.stringify(commit.message.trim())} is not the canonical ${JSON.stringify(expectedMessage)} — no-write`,
      eventKind,
    );
  }

  const recordedFiles = [...(candidate.changed_files ?? [])].sort();
  const actualFiles = [...args.changedFiles].sort();
  const commitFiles = [...commit.changed_files].sort();
  if (
    recordedFiles.length === 0 ||
    recordedFiles.join('\u0000') !== actualFiles.join('\u0000') ||
    recordedFiles.join('\u0000') !== commitFiles.join('\u0000')
  ) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} integration changed set does not equal the recorded candidate changed set — no-write`,
      eventKind,
    );
  }

  // Content-level equivalence (Integration Contract §6/§7): replaying the
  // candidate patch base..candidate ONTO THE INTEGRATION PARENT's tree must
  // reproduce the integration commit's tree exactly. Fast-forward (parent ==
  // base) degenerates to replaying on the base tree; a stale-base parent is
  // replayed on the advanced tree — the transaction the applier performed.
  const replayedTree = readGitEvidence(eventKind, () => {
    try {
      return recomputeIntegratedTree(args.root, {
        base_commit: baseCommit,
        parent_commit: parent as string,
        candidate_commit: candidateCommit as string,
      });
    } catch (error) {
      if (error instanceof IntegrationError && error.code === 'INTEGRATION.CONFLICT') {
        materializeFail(
          'binding-mismatch',
          `semantic event ${eventKind} candidate patch ${JSON.stringify(
            `${baseCommit}..${candidateCommit}`,
          )} does not apply cleanly onto the integration commit parent ${JSON.stringify(parent)} — the integration result is not bound by content, no-write`,
          eventKind,
        );
      }
      throw error;
    }
  });
  if (replayedTree !== commit.tree) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} integration commit tree ${commit.tree} is not what replaying ${JSON.stringify(
        `${baseCommit}..${candidateCommit}`,
      )} onto the integration commit parent ${JSON.stringify(parent)} produces (${replayedTree}) — the integration result is not bound by content, no-write`,
      eventKind,
    );
  }

  requireCurrentCvPass(eventKind, current, {
    stageId: basis.stageId,
    sliceId: basis.sliceId,
    head: cvHead as string,
    digest: basisDigestOfCommit(cvHead as string, candidateEvidence.tree),
  });
}

/**
 * (S95-B-T01 / PO-S95-B-01; S133-D-T01 / PO-S133-D-01;
 * `tech-spec/contracts.md#/entities/parallel-stage-integration-contract`
 * 「Git 写前当前代核验（ADR-110）」/ `.agents/contracts/brain/automation/integration.md`)
 *
 * The NORMAL `integration apply` PRE-WRITE durable precondition. The public
 * Integration entry must not create the integration commit before the SAME
 * facts `execute.git_integration` re-judges after the write are proven — this
 * is the pre-write half of ONE criterion, never a second one:
 *
 *  0. the target Stage/Slice's durable Work locates the one delivery cycle;
 *     the CLI-side bounded Planning-evidence read supplies the current
 *     generation relation on the operation's controlled Git basis (the same
 *     durable snapshot merged in memory with the published Planning views);
 *     the existing open-cycle owner must confirm that unique open cycle;
 *  1. the unique current accepted Plan generation of that (stage, cycle)
 *     (`resolveCurrentAcceptedGeneration`, the ONE accepted-generation owner)
 *     and the CURRENT Work attempt of the lane in THAT generation
 *     (`resolveWorkLineageTips` + `workLineageKeyOf` +
 *     `acceptedGenerationBindingMatches`): a superseded attempt OR an old
 *     accepted-generation attempt is history, never the subject of a new
 *     integration; zero matches (the current generation has no Work) and
 *     several matches (ambiguous lane identity) both refuse;
 *  2. that attempt's ONE durable candidate Git fact: its published
 *     `candidate_ref` resolves to the recorded candidate commit, and its exact
 *     changed-path set equals the REAL `parent..candidate` patch (the immutable
 *     base/commit pair is derived from Git, never trusted from the caller);
 *  3. the unique trustworthy durable CV PASS of THAT attempt on the candidate
 *     tree basis (`readCvBasis`, the SAME reader the post-write gate consumes;
 *     basis = candidate parent + `basisDigestOfCommit(parent, candidate tree)`).
 *
 * The Planning-evidence read is never performed here: only the CLI
 * (`cli/proofloop.ts`) may perform the bounded Rule-B planning read and merge the
 * published Planning views (STATIC-50 S4). The caller supplies that bounded
 * merge for the PROVEN target pair; without it the current generation cannot
 * be proven and the precondition fails closed (no PA never skips verification).
 *
 * A lane with NO durable Work fact (historical Slice lane / pure-Git fixture)
 * has no durable candidate/CV relation to prove: the precondition does not
 * apply (returns `applies: false`) and the mechanical transaction keeps its
 * original behavior. An unreadable MES relation or an unreadable Planning
 * relation is NEVER "no Work" (fail closed). Read failures, missing PA,
 * broken/unsupported chains, wrong cycles and multiple open cycles all refuse
 * with `INTEGRATION.PRECONDITION_UNPROVEN` before any Git write.
 */
export interface NormalIntegrationTargetScope {
  readonly stage_id: string;
  readonly delivery_cycle_id: string;
}

export type NormalIntegrationCurrentFactsReader = (
  durableFacts: readonly MesFactEnvelope[],
  target: NormalIntegrationTargetScope,
) => readonly MesFactEnvelope[];

export interface NormalIntegrationPreconditionInput {
  /** Canonical Project Root — the owner of the durable MES relation. */
  readonly project_root: string;
  readonly stage: string;
  readonly slice: string;
  readonly candidate_ref: string;
  readonly candidate_base_ref: string;
  /**
   * CLI-side read-only merge of the proven target pair's published Planning
   * views with the SAME durable snapshot pass. Absent ⇒ the current accepted
   * generation is unprovable ⇒ typed no-write.
   */
  readonly readCurrentFacts?: NormalIntegrationCurrentFactsReader;
}

export interface NormalIntegrationPrecondition {
  /** False ⇒ no durable Work for this lane: the historical entry keeps its behavior. */
  readonly applies: boolean;
  readonly work_id?: string;
  readonly candidate_sha?: string;
  readonly base_sha?: string;
}

/**
 * The target-scope view handed to the EXISTING open-cycle owner. The durable
 * snapshot is project-wide and retains historical `cycle_anchor` facts of
 * archived Stages (scope-less, with no surviving `project_ready` closure);
 * those unrelated cycles are not part of the target Stage's open-cycle
 * question. Keep every fact of the target Stage (so a second open cycle of
 * that Stage still reaches the owner as ambiguity) plus every fact naming the
 * target delivery cycle (its anchor, same-cycle supports and terminal), and
 * never drop/relax any rule of `resolveCurrentOpenCycle` itself.
 */
function targetScopeOpenCycleFacts(
  facts: readonly MesFactEnvelope[],
  target: { readonly stage_id: string; readonly delivery_cycle_id: string },
): readonly MesFactEnvelope[] {
  return facts.filter((fact) => {
    if (fact.scope?.stage_id === target.stage_id) return true;
    if (fact.plan_binding?.delivery_cycle_id === target.delivery_cycle_id) return true;
    const cycle = (fact as unknown as { readonly delivery_cycle_id?: unknown }).delivery_cycle_id;
    return cycle === target.delivery_cycle_id;
  });
}

export function assertNormalIntegrationPrecondition(
  input: NormalIntegrationPreconditionInput,
): NormalIntegrationPrecondition {
  const laneLabel = `stage ${JSON.stringify(input.stage)} slice ${JSON.stringify(input.slice)}`;
  const refuse = (message: string): never => {
    throw new IntegrationError(
      'INTEGRATION.PRECONDITION_UNPROVEN',
      `integration apply ${laneLabel} ${message} — no Git write`,
    );
  };
  let durableFacts: readonly MesFactEnvelope[];
  try {
    durableFacts = createMesSnapshotStore(input.project_root).read();
  } catch (error) {
    return refuse(
      `cannot read the durable MES relation at ${JSON.stringify(input.project_root)} (${
        error instanceof Error ? error.message : String(error)
      }) — an unreadable relation is never "no durable Work"`,
    );
  }
  const laneScope = (fact: MesFactEnvelope): boolean =>
    fact.scope?.stage_id === input.stage &&
    fact.scope?.slice_id === input.slice &&
    fact.scope?.task_id === undefined;
  const laneWorkFacts = durableFacts.filter((fact) => fact.fact_kind === 'work' && laneScope(fact));
  // No durable Work at all: the historical Slice lane / pure-Git fixture keeps
  // the mechanical transaction's original behavior verbatim.
  if (laneWorkFacts.length === 0) return { applies: false };

  // Locate the target scope's delivery cycle from the durable Work ONLY (never
  // from filenames, candidate refs or caller-reported generations).
  const locatedCycles = new Set<string>();
  const unlocatable = new Set<string>();
  for (const fact of laneWorkFacts) {
    const cycle = fact.plan_binding?.delivery_cycle_id;
    if (typeof cycle === 'string' && cycle.length > 0) locatedCycles.add(cycle);
    else unlocatable.add(String(fact.work_id));
  }
  if (unlocatable.size > 0) {
    return refuse(
      `has durable Work attempt(s) naming no delivery cycle (${[...unlocatable]
        .sort()
        .map((workId) => JSON.stringify(workId))
        .join(', ')}) — the target scope's accepted generation cannot be located`,
    );
  }
  if (locatedCycles.size !== 1) {
    return refuse(
      `has durable Work attempts naming ${locatedCycles.size} delivery cycles (${[...locatedCycles]
        .sort()
        .map((cycle) => JSON.stringify(cycle))
        .join(', ')}) — the target scope's (stage, delivery cycle) is not unique`,
    );
  }
  const targetCycle = [...locatedCycles][0];
  if (input.readCurrentFacts === undefined) {
    return refuse(
      `has no provided read of the published Planning Evidence of target scope ${input.stage}/${targetCycle} — the current accepted generation cannot be proven and is never skipped`,
    );
  }
  let facts: readonly MesFactEnvelope[];
  try {
    facts = input.readCurrentFacts(durableFacts, {
      stage_id: input.stage,
      delivery_cycle_id: targetCycle,
    });
  } catch (error) {
    return refuse(
      `cannot read the published Planning Evidence of target scope ${input.stage}/${targetCycle} (${
        error instanceof Error ? error.message : String(error)
      }) — the current accepted generation cannot be proven`,
    );
  }
  // The EXISTING open-cycle owner must agree that this located pair is the
  // unique open delivery cycle of the target scope relation (unrelated
  // historical cycle anchors of archived Stages are not target scope).
  const openCycleFacts = targetScopeOpenCycleFacts(facts, {
    stage_id: input.stage,
    delivery_cycle_id: targetCycle,
  });
  let openCycle: string;
  try {
    openCycle = resolveCurrentOpenCycle(
      'integration apply',
      openCycleFacts,
      openCycleDurabilityOfContext({
        current: openCycleFacts,
        durableFactIds: new Set(durableFacts.map((fact) => fact.fact_id)),
      }),
      GIT_TEXTS,
    );
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      return refuse(
        `cannot establish the unique open delivery cycle of target scope ${input.stage}/${targetCycle} (${error.message})`,
      );
    }
    throw error;
  }
  if (openCycle !== targetCycle) {
    return refuse(
      `located delivery cycle ${JSON.stringify(targetCycle)} is not the unique current open delivery cycle ${JSON.stringify(openCycle)}`,
    );
  }
  // 1. The unique current accepted Plan generation of this (stage, cycle).
  let generation: MesFactEnvelope;
  try {
    generation = resolveCurrentAcceptedGeneration('integration apply', facts, input.stage, targetCycle, GIT_TEXTS);
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      return refuse(
        `cannot resolve the current accepted Plan generation of target scope ${input.stage}/${targetCycle} (${error.message})`,
      );
    }
    throw error;
  }
  const generationBinding = generation.plan_binding;
  const acceptedBinding = generationBinding?.binding_stage === 'accepted' ? generationBinding : undefined;
  const acceptedRef = acceptedBinding?.accepted_plan_ref;
  const acceptedDigest = acceptedBinding?.plan_digest;
  const acceptedVerificationRef = acceptedBinding?.verification_result_ref;
  if (
    acceptedBinding === undefined ||
    typeof acceptedRef !== 'string' ||
    acceptedRef.length === 0 ||
    typeof acceptedDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(acceptedDigest) ||
    typeof acceptedVerificationRef !== 'string' ||
    acceptedVerificationRef.length === 0
  ) {
    return refuse(
      `current accepted generation ${JSON.stringify(
        String(generation.fact_id),
      )} of target scope ${input.stage}/${targetCycle} carries no exact accepted Plan ref + 64-hex digest + verification_result_ref — the verified generation identity in force is not addressable`,
    );
  }
  // The Slice's unique Work tip IN THAT generation (exact generation binding +
  // lineage key: same digest from another verified generation never matches).
  const tips = resolveWorkLineageTips(facts);
  if (!tips.ok) {
    return refuse(`cannot resolve the current Work lineage tips (${tips.error})`);
  }
  const lineageKey = workLineageKeyForAcceptedGeneration(input.stage, input.slice, acceptedBinding);
  if (lineageKey === undefined) {
    return refuse(
      `current accepted generation ${JSON.stringify(
        String(generation.fact_id),
      )} of target scope ${input.stage}/${targetCycle} carries no proven Work lineage key for this lane`,
    );
  }
  const currentTips = tips.tips.filter(
    (fact) =>
      fact.fact_kind === 'work' &&
      laneScope(fact) &&
      acceptedGenerationBindingMatches(fact.plan_binding, acceptedBinding) &&
      workLineageKeyOf(fact) === lineageKey,
  );
  const workIds = [...new Set(laneWorkFacts.map((fact) => JSON.stringify(String(fact.work_id))))].sort();
  if (currentTips.length === 0) {
    return refuse(
      `has no CURRENT Work attempt in the current accepted Plan generation ${JSON.stringify(
        String(generation.fact_id),
      )} of delivery cycle ${JSON.stringify(targetCycle)} (durable Work attempt(s): ${
        workIds.join(', ') || 'none'
      }) — an old/foreign attempt is never integrated`,
    );
  }
  if (currentTips.length > 1) {
    return refuse(
      `finds ${currentTips.length} CURRENT Work attempts in the current accepted Plan generation ${JSON.stringify(
        String(generation.fact_id),
      )} (${currentTips
        .map((fact) => JSON.stringify(String(fact.work_id)))
        .sort()
        .join(', ')}) — an ambiguous lane Work identity is never integrated`,
    );
  }
  const currentWork = currentTips[0];
  const currentWorkId = String(currentWork.work_id);
  // 2. That attempt's ONE durable candidate, matching the requested ref.
  const candidates = currentLaneGitFacts(
    facts,
    { stageId: input.stage, sliceId: input.slice, workId: currentWorkId },
    'candidate',
  );
  if (candidates.length > 1) {
    return refuse(
      `finds ${candidates.length} durable candidate Git facts on current Work attempt ${JSON.stringify(
        currentWorkId,
      )} — an ambiguous candidate is never integrated`,
    );
  }
  const candidate = candidates.length === 1 ? candidates[0] : undefined;
  if (candidate === undefined || String(candidate.candidate_ref) !== input.candidate_ref) {
    return refuse(
      `candidate_ref ${JSON.stringify(input.candidate_ref)} is not the durable candidate of any CURRENT Work attempt (${JSON.stringify(
        currentWorkId,
      )}) — an old/foreign candidate ref is never integrated`,
    );
  }
  // (S95-C-T01 / PO-S95-C-01; contracts §4.7「冲突授权」) The accepted exact
  // conflict Finding closes this attempt's normal-write and queue eligibility
  // BEFORE any successor Work exists: the same lane must be rebuilt and a new
  // Work attempt opened, never re-integrated from the old candidate.
  if (conflictClosedWorkIds(facts).has(currentWorkId)) {
    return refuse(
      `belongs to the Work attempt ${JSON.stringify(
        currentWorkId,
      )} whose exact conflict Finding the Brain already ACCEPTED — that attempt's normal-write and queue eligibility is closed, so its candidate is never integrated again`,
    );
  }
  const recordedSha = String(candidate.commit_sha);
  const recordedFiles = (candidate.changed_files ?? []).map(String).sort();
  if (recordedFiles.length === 0) {
    return refuse(`durable candidate Git fact ${JSON.stringify(String(candidate.fact_id))} carries no changed-path set`);
  }
  let candidateEvidence: CommitEvidence;
  try {
    candidateEvidence = readCommitEvidence(input.project_root, input.candidate_ref);
  } catch (error) {
    if (error instanceof IntegrationError) throw error;
    return refuse(
      `cannot resolve candidate_ref ${JSON.stringify(input.candidate_ref)} to exactly one commit (${
        error instanceof Error ? error.message : String(error)
      })`,
    );
  }
  if (candidateEvidence.commit !== recordedSha) {
    return refuse(
      `candidate_ref ${JSON.stringify(input.candidate_ref)} now resolves to ${
        candidateEvidence.commit
      }, not the recorded candidate commit ${recordedSha} — the published candidate is not this one`,
    );
  }
  const parent = candidateEvidence.parents[0];
  if (parent === undefined) {
    return refuse(`candidate commit ${recordedSha} carries no parent commit — an immutable base/commit pair cannot be proven`);
  }
  let baseEvidence: CommitEvidence;
  try {
    baseEvidence = readCommitEvidence(input.project_root, input.candidate_base_ref);
  } catch (error) {
    throw new IntegrationError(
      'INTEGRATION.CANDIDATE_BASE_INVALID',
      `integration apply ${laneLabel} cannot resolve candidate_base_ref ${JSON.stringify(input.candidate_base_ref)} (${
        error instanceof Error ? error.message : String(error)
      }) — no Git write`,
    );
  }
  if (baseEvidence.commit !== parent) {
    return refuse(
      `candidate_base_ref ${JSON.stringify(input.candidate_base_ref)} resolves to ${
        baseEvidence.commit
      }, not the durable candidate commit's parent ${parent} — the immutable base/commit pair is not proven`,
    );
  }
  const actualFiles = [...candidateEvidence.changed_files].sort();
  if (recordedFiles.join('\u0000') !== actualFiles.join('\u0000')) {
    return refuse(
      `the durable candidate changed set (${recordedFiles.join(', ')}) does not equal the real ${parent}..${
        candidateEvidence.commit
      } changed-path set (${actualFiles.join(', ')}) — the candidate fact and the immutable base/commit disagree`,
    );
  }
  // 3. The unique trustworthy durable CV PASS of THIS attempt on the candidate tree.
  const digest = basisDigestOfCommit(parent, candidateEvidence.tree);
  const laneFacts = facts.filter(
    (fact) =>
      !(fact.fact_kind === 'result' && typeof fact.work_id === 'string' && fact.work_id !== currentWorkId),
  );
  const reading = readCvBasis(laneFacts, {
    stage_id: input.stage,
    slice_id: input.slice,
    basis: { head: parent, basis_diff_digest: digest },
  });
  if (!reading.trustworthy) {
    return refuse(
      `cannot establish the current Work attempt ${JSON.stringify(
        currentWorkId,
      )} CV round on the candidate tree basis (head ${JSON.stringify(parent)} + digest ${JSON.stringify(
        digest,
      )}): ${reading.reason} — only ONE trustworthy durable CV record may back the integration`,
    );
  }
  if (reading.verdict !== 'PASS') {
    return refuse(
      `the current Work attempt ${JSON.stringify(currentWorkId)} CV round is ${JSON.stringify(
        reading.verdict,
      )} for the candidate tree — only a durable PASS may be integrated`,
    );
  }
  return { applies: true, work_id: currentWorkId, candidate_sha: candidateEvidence.commit, base_sha: parent };
}
/**
 * (S95-C-T01 / PO-S95-C-02, PO-S95-C-03;
 * `tech-spec/contracts.md#/entities/parallel-stage-integration-contract`
 * 「同 lane 重建」)
 *
 * The durable half of the ONE same-lane rebuild precondition. It reads the
 * conflict Finding the Brain already accepted and returns that conflict's exact
 * tuple — recorded conflict-time Stage HEAD, merge base, frozen candidate ref /
 * candidate commit — so the mechanical Git seam never re-derives (and never
 * trusts a caller-supplied) rebuild target.
 *
 * Read set: the durable MES relation (`createMesSnapshotStore`) plus the
 * CLI-side bounded read-only Planning assembly for the target pair — the SAME
 * published-Planning + durable-snapshot merge as
 * `assertNormalIntegrationPrecondition` (S133-D-T02 reuses the T01 assembly;
 * the read itself stays in `cli/proofloop.ts`, STATIC-50 S4). The existing
 * open-cycle and current-accepted-generation owners prove the target scope's
 * current generation; `resolveConflictRebuildBasis` then proves the Finding
 * and its ACCEPTED disposition belong to that generation's unique current
 * Work attempt. Missing PA, unreadable relation, wrong/superseded generation
 * and old/non-tip attempts all fail closed with `WORKTREE.REBUILD_INVALID`
 * before any Git write.
 */
export interface LaneRebuildPreconditionInput {
  /** Canonical Project Root — the owner of the durable MES relation. */
  readonly project_root: string;
  readonly stage: string;
  readonly slice: string;
  /** The exact durable conflict Finding fact the rebuild continues. */
  readonly conflict_finding_ref: string;
  /**
   * CLI-side read-only merge of the proven target pair's published Planning
   * views with the SAME durable snapshot pass (S133-D-T02; the T01 bounded
   * assembly reused). Absent ⇒ the current accepted generation is unprovable
   * ⇒ typed WORKTREE.REBUILD_INVALID, zero Git write.
   */
  readonly readCurrentFacts?: NormalIntegrationCurrentFactsReader;
}

export interface LaneRebuildPrecondition {
  readonly conflict_finding_ref: string;
  readonly work_id: string;
  readonly conflict_head: string;
  readonly base_sha: string;
  readonly candidate_ref: string;
  readonly candidate_sha: string;
  readonly changed_files: readonly string[];
}

export function assertLaneRebuildPrecondition(input: LaneRebuildPreconditionInput): LaneRebuildPrecondition {
  const laneLabel = `stage ${JSON.stringify(input.stage)} slice ${JSON.stringify(input.slice)}`;
  const refuse = (message: string): never => {
    throw new GitWorktreeError('WORKTREE.REBUILD_INVALID', `same-lane rebuild ${laneLabel} ${message} — no Git write`);
  };
  let durableFacts: readonly MesFactEnvelope[];
  try {
    durableFacts = createMesSnapshotStore(input.project_root).read();
  } catch (error) {
    return refuse(
      `cannot read the durable MES relation at ${JSON.stringify(input.project_root)} (${
        error instanceof Error ? error.message : String(error)
      }) — an unreadable relation never authorizes a rebuild`,
    );
  }
  const laneScope = (fact: MesFactEnvelope): boolean =>
    fact.scope?.stage_id === input.stage &&
    fact.scope?.slice_id === input.slice &&
    fact.scope?.task_id === undefined;
  const laneWorkFacts = durableFacts.filter((fact) => fact.fact_kind === 'work' && laneScope(fact));
  if (laneWorkFacts.length === 0) {
    return refuse(
      'has no durable Work attempt for this lane — the target scope delivery cycle and its current accepted Plan generation cannot be located',
    );
  }
  const locatedCycles = new Set<string>();
  const unlocatable = new Set<string>();
  for (const fact of laneWorkFacts) {
    const cycle = fact.plan_binding?.delivery_cycle_id;
    if (typeof cycle === 'string' && cycle.length > 0) locatedCycles.add(cycle);
    else unlocatable.add(String(fact.work_id));
  }
  if (unlocatable.size > 0) {
    return refuse(
      `has durable Work attempt(s) naming no delivery cycle (${[...unlocatable]
        .sort()
        .map((workId) => JSON.stringify(workId))
        .join(', ')}) — the target scope's accepted generation cannot be located`,
    );
  }
  if (locatedCycles.size !== 1) {
    return refuse(
      `has durable Work attempts naming ${locatedCycles.size} delivery cycles (${[...locatedCycles]
        .sort()
        .map((cycle) => JSON.stringify(cycle))
        .join(', ')}) — the target scope's (stage, delivery cycle) is not unique`,
    );
  }
  const targetCycle = [...locatedCycles][0];
  if (input.readCurrentFacts === undefined) {
    return refuse(
      `has no provided read of the published Planning Evidence of target scope ${input.stage}/${targetCycle} — the current accepted generation cannot be proven and is never skipped`,
    );
  }
  let facts: readonly MesFactEnvelope[];
  try {
    facts = input.readCurrentFacts(durableFacts, {
      stage_id: input.stage,
      delivery_cycle_id: targetCycle,
    });
  } catch (error) {
    return refuse(
      `cannot read the published Planning Evidence of target scope ${input.stage}/${targetCycle} (${
        error instanceof Error ? error.message : String(error)
      }) — the current accepted generation cannot be proven`,
    );
  }
  const openCycleFacts = targetScopeOpenCycleFacts(facts, {
    stage_id: input.stage,
    delivery_cycle_id: targetCycle,
  });
  let openCycle: string;
  try {
    openCycle = resolveCurrentOpenCycle(
      'worktree rebuild',
      openCycleFacts,
      openCycleDurabilityOfContext({
        current: openCycleFacts,
        durableFactIds: new Set(durableFacts.map((fact) => fact.fact_id)),
      }),
      GIT_TEXTS,
    );
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      return refuse(`cannot establish the unique open delivery cycle of target scope ${input.stage}/${targetCycle} (${error.message})`);
    }
    throw error;
  }
  if (openCycle !== targetCycle) {
    return refuse(`located delivery cycle ${JSON.stringify(targetCycle)} is not the unique current open delivery cycle ${JSON.stringify(openCycle)}`);
  }
  try {
    resolveCurrentAcceptedGeneration('worktree rebuild', facts, input.stage, targetCycle, GIT_TEXTS);
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      return refuse(
        `cannot resolve the current accepted Plan generation of target scope ${input.stage}/${targetCycle} (${error.message})`,
      );
    }
    throw error;
  }
  let basis: ConflictRebuildBasis;
  try {
    basis = resolveConflictRebuildBasis(facts, {
      stage: input.stage,
      slice: input.slice,
      conflict_finding_ref: input.conflict_finding_ref,
    });
  } catch (error) {
    if (error instanceof IntegrationStateError) {
      return refuse(error.message);
    }
    throw error;
  }
  return {
    conflict_finding_ref: basis.finding_fact_id,
    work_id: basis.work_id,
    conflict_head: basis.conflict_head,
    base_sha: basis.base_sha,
    candidate_ref: basis.candidate_ref,
    candidate_sha: basis.candidate_sha,
    changed_files: basis.changed_files,
  };
}

/** PO-S21-D-10 — cleanup only after the lane worktree is really gone. */
function gateCleanup(
  eventKind: string,
  args: { readonly root: string; readonly worktreeRef: string },
): void {
  const presence = readGitEvidence(eventKind, () => readGitWorktreePresence(args.root, args.worktreeRef));
  if (presence.state === 'unreadable') {
    materializeFail(
      'unreadable',
      `semantic event ${eventKind} cannot establish that lane worktree ${JSON.stringify(args.worktreeRef)} is gone: ${presence.input} is unreadable (${presence.reason}) — a worktree state that cannot be determined is never treated as cleaned up, no-write`,
      eventKind,
    );
  }
  if (presence.state === 'present') {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} lane worktree ${JSON.stringify(args.worktreeRef)} still exists — cleanup requires the worktree to be gone, no-write`,
      eventKind,
    );
  }
}

/** canonical root-relative Git ref field (candidate_ref / base_ref). */
function canonicalRef(eventKind: string, value: unknown, label: string): string {
  const raw = isNonEmptyString(value) ? value : undefined;
  if (raw === undefined || raw.startsWith('/') || raw.startsWith('./') || raw.includes('../') || raw.includes('\\')) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a canonical root-relative ${label} — no-write`, eventKind);
  }
  return raw;
}

/** commit_sha — 40-hex lowercase Git SHA. */
function canonicalCommitSha(eventKind: string, value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value)) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a 40-char lowercase Git commit_sha — no-write`, eventKind);
  }
  return value;
}

/** changed_files — non-empty array of canonical root-relative paths (no protected paths). */
function canonicalChangedFiles(eventKind: string, value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a non-empty changed_files array — no-write`, eventKind);
  }
  const files: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length === 0 || entry === '.git' || entry.startsWith('.git/') || entry === '.proofloop' || entry.startsWith('.proofloop/')) {
      materializeFail('invalid-field', `semantic event ${eventKind} changed_files entry ${JSON.stringify(entry)} is not a protected-path-free root-relative path — no-write`, eventKind);
    }
    if (entry.startsWith('./') || entry.startsWith('/') || entry.includes('../') || entry.includes('\\')) {
      materializeFail('invalid-field', `semantic event ${eventKind} changed_files entry ${JSON.stringify(entry)} is not a canonical root-relative path — no-write`, eventKind);
    }
    if (seen.has(entry)) {
      materializeFail('invalid-field', `semantic event ${eventKind} changed_files contains duplicate ${JSON.stringify(entry)} — no-write`, eventKind);
    }
    seen.add(entry);
    files.push(entry);
  }
  return files;
}

/**
 * `execute.git_candidate` — candidate publication after successful boundary.
 */
export const gitCandidateHandler: MesSemanticEventHandler = (event, context) => {
  const eventKind = event.event_kind;
  const basis = resolveLaneBasis(event, eventKind, context);
// The canonical candidate_ref is derived from the Stage/Slice identity AND
  // the attempt-scoped Work identity tag (attemptScopeOfWorkId(basis.workId))
  // by the trusted builder (canonicalCandidateRef) — never caller-supplied.
  // A legacy/plain Work identity keeps the legacy plain ref name.
  // F-A/F-B (round-6): the handler derives the SAME effective identity as the
  // builder (isLegacyPlainGitAttempt): a legacy-plain attempt (ANY plain-id
  // git fact under the same Work id) takes the canonical PLAIN ref, otherwise
  // the attempt-scoped canonical ref — replay stays idempotent and the builder
  // never has to overwrite a caller-supplied value.
  const candidateRef = isLegacyPlainGitAttempt(context.current, basis.workId)
    ? canonicalCandidateRef(basis.stageId, basis.sliceId)
    : canonicalCandidateRef(basis.stageId, basis.sliceId, attemptScopeOfWorkId(basis.workId));
  const baseRef = canonicalRef(eventKind, event.payload.candidate_base_ref, 'candidate_base_ref');
  const commitSha = canonicalCommitSha(eventKind, event.payload.commit_sha);
  const changedFiles = canonicalChangedFiles(eventKind, event.payload.changed_files);

  const fact = builderOrNoWrite(eventKind, () =>
    buildCandidateFact(
      {
        stage_id: basis.stageId,
        slice_id: basis.sliceId,
        work_id: basis.workId,
        authority_refs: [...event.binding.authority_refs],
        plan_binding: basis.planBinding,
        git_basis: basis.gitBasis,
        candidate_ref: candidateRef,
        candidate_base_ref: baseRef,
        commit_sha: commitSha,
        changed_files: changedFiles,
      },
      context.current,
    ),
  );
  const deduped = gitReplayOrConflict(eventKind, fact, context.current);
  if (!deduped.isNew) return { facts: deduped.facts };
  // NEW write only: PO-S21-D-07 candidate gate (a durable fact is never
  // re-judged — byte-identical replays return above).
  gateCandidate(eventKind, context.current, {
    root: requireProjectRoot(eventKind, context.root),
    stageId: basis.stageId,
    sliceId: basis.sliceId,
    candidateRef,
    baseRef,
    commitSha,
  });
  return { facts: deduped.facts };
};

/**
 * (S84-A-T01 / PO-S84-A-01, PO-S84-A-03, E3-B) The `integration_result` payload
 * VALUE declaration: the five sub-fields of a mechanical integration apply
 * result with their snake/camel aliases. The family handler picks the KNOWN
 * keys from this declaration and the shape query renders the names /
 * requiredness from the SAME object — one declaration, no second hand copy.
 *
 * The five fields are a DOCUMENTED declaration (E3-B): the unknown-nested-key
 * policy is NOT enforced on this value (extra nested keys are picked past and
 * silently dropped — a registered gap, never a validation rule), so the query
 * layer carries the layer note below instead of presenting a forced closed set.
 */
export const GIT_INTEGRATION_RESULT_DECLARATION: readonly MesSemanticEventNestedFieldDeclaration[] = [
  { name: 'candidate_ref', presence: 'required', kind: { kind: 'string' }, aliases: ['candidateRef'] },
  { name: 'candidate_base_ref', presence: 'required', kind: { kind: 'string' }, aliases: ['candidateBaseRef'] },
  { name: 'commit_sha', presence: 'required', kind: { kind: 'string' }, aliases: ['commitSha'] },
  { name: 'changed_files', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } }, aliases: ['changedFiles'] },
  { name: 'dirty_after', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } }, aliases: ['dirtyAfter'] },
];

/**
 * The `integration_result` LAYER NOTE (contracts §1.1 已知空档登记 / E3-B): the
 * shape query renders this string verbatim, so an output can never present the
 * layer as a forced closed set. Deleting the catalog entry's link to it removes
 * the marker from the answer (same-source).
 */
export const GIT_INTEGRATION_RESULT_LAYER_NOTE =
  'integration_result 的五字段是文档声明（E3-B 裁定）：未知嵌套键当前不校验，handler 按本声明 pick 已知键（含 snake/camel 别名）后静默丢弃；「未知嵌套键静默丢弃」是已登记空档，留待后续裁定，本次不改其校验行为。';

/**
 * Pick the KNOWN `integration_result` keys named by the declaration (aliases in
 * declaration order).
 *
 * The pick reproduces the ORIGINAL `name ?? alias ?? default` coalescing
 * semantics EXACTLY: an ABSENT value and an explicit `null` are equivalent and
 * both fall back to the snake/camel alias — never to a new typed rejection
 * (PO-S84-A-02: existing five-field value / requiredness / snake-camel handling
 * preserved). A field that is `null`/`undefined` after the alias walk stays
 * absent, so the existing canonical checks keep failing closed as before.
 */
function pickIntegrationResult(result: Record<string, unknown>): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const declared of GIT_INTEGRATION_RESULT_DECLARATION) {
    let value = result[declared.name];
    for (const alias of declared.aliases ?? []) {
      if (value === undefined || value === null) value = result[alias];
    }
    if (value !== undefined && value !== null) picked[declared.name] = value;
  }
  // `dirty_after` keeps its existing default (absent / null ⇒ clean after
  // apply); every other field stays absent so the canonical checks fail closed.
  if (picked.dirty_after === undefined) picked.dirty_after = [];
  return picked;
}

// ---------------------------------------------------------------------------
// (ADR-096, user-authorized 2026-12-06) ONE-TIME producer-provenance record gap
//
// S95-A's effective Result (`aa0c988a`) belongs to Work `08f8ce00` under the
// accepted Plan `afa43e09`, while the Slice's ONLY integration commit
// (`5b6607ea`) was recorded under Work `972e5757` / generation `fe7f29d0`.
// `successor-barrier.ts#sameProducerProvenance` therefore never closes (exact
// plan_ref + plan_digest is the anti-forgery boundary), so the narrow carry leg
// can never carry A — the gap is in the integration producer provenance, never
// in the content.
//
// The NORMAL family below mandates the CURRENT accepted generation
// (`resolveCurrentAcceptedGeneration`), the CURRENT Work tip
// (`resolveCurrentWorkTip`) and the CURRENT Work Git basis
// (`requireRequestVersionMembersMatchWorkBasis`) — binding the old generation
// necessarily trips those three permanent gates, and they stay byte-identical.
// This branch is the bounded ONE-TIME exception: reachable ONLY for the exact
// tuple below AND only while every missing link is already self-evidencing from
// durable facts (the OLD Work attempt, its accepted Result, and the published
// integration commit carried by the not-old Work's OWN durable integration Git
// fact). It writes exactly ONE `git`/`integration` fact binding the OLD Work +
// accepted generation and the EXISTING real commit, grants no new acceptance,
// rewrites no existing fact, and is NEVER replayable (a consumed tuple is a
// typed no-write — no general exemption is left behind).
// ---------------------------------------------------------------------------

/** The OLD Work attempt of the ADR-096 tuple (S95-A / `08f8ce00`). */
const RECORD_GAP_WORK_FACT_ID =
  'mes:fact:work:S95:S95-A:08f8ce00ca04f847c360912e9dca8ee57637e020f04685ae54619943187d0d57';
/** The OLD Work attempt's durable accepted Result (`aa0c988a`). */
const RECORD_GAP_RESULT_FACT_ID =
  'mes:fact:result:S95:S95-A:aa0c988af390f8c3f5b2d8345c08f0b337de3cbd74f31e992cdf0a60203f5fe4';
/** The accepted Plan generation the OLD Work attempt binds (`afa43e09`). */
const RECORD_GAP_ACCEPTED_PLAN_REF = 'delivery/stages/S95/plan.md';
const RECORD_GAP_PLAN_DIGEST = 'afa43e09fac8ab8fd40ece80ed450416fb000a0d6f529692f8237a8b8f75884c';
/** The EXISTING real integration commit the record-gap fact references. */
const RECORD_GAP_COMMIT_SHA = '5b6607ea3bb36bdbe70e9959bae7fdcacab104c9';
/** The integration changed set of that commit (13 paths, kept in Git order). */
const RECORD_GAP_CHANGED_FILES: readonly string[] = [
  'packages/runtime/src/cli/proofloop.ts',
  'packages/runtime/src/mes/status.ts',
  'packages/runtime/test/flow-evidence-cycle-read-set.test.ts',
  'packages/runtime/test/flow-evidence-observation-order.test.ts',
  'packages/runtime/test/flow-evidence-read-path.test.ts',
  'packages/runtime/test/mes-generation-binding-currentness.test.ts',
  'packages/runtime/test/mes-public-surface.test.ts',
  'packages/runtime/test/mes-status-idle.test.ts',
  'packages/runtime/test/s70-status-observation-flow.test.ts',
  'packages/runtime/test/s82-planning-window.test.ts',
  'packages/runtime/test/s93-stage-readiness-cli.test.ts',
  'packages/runtime/test/s95-a-stage-addressing.test.ts',
  'packages/runtime/test/s96-d-handoff-next-step.test.ts',
];

/** The lane basis of the ONE bounded record-gap write (same shape as NORMAL). */
interface RecordGapIntegrationBasis {
  readonly stageId: string;
  readonly sliceId: string;
  readonly workId: string;
  readonly planBinding: MesPlanBinding;
  readonly gitBasis: MesGitBasis;
}

/** Canonical changed-set identity of one `changed_files` list (order-insensitive). */
function changedSetIdentity(files: readonly unknown[]): string {
  return files.map((file) => String(file)).sort().join('\u0000');
}

/**
 * (ADR-096) Resolve the ONE bounded record-gap write, or `undefined` when the
 * request is not the tuple (the NORMAL family then runs byte-identically).
 *
 * A request that NAMES the tuple (S95/S95-A + the exact integration commit) but
 * does not satisfy every precondition is a typed no-write — it never falls back
 * to the NORMAL family, whose current-generation gates would refuse this tuple
 * for the right reason (the three permanent gates stay verbatim).
 */
function resolveRecordGapIntegrationBasis(
  event: MesSemanticEvent,
  eventKind: string,
  context: { readonly current: readonly MesFactEnvelope[] },
): RecordGapIntegrationBasis | undefined {
  const { stageId, sliceId } = lanePayloadScope(event, eventKind);
  if (stageId !== 'S95' || sliceId !== 'S95-A') return undefined;
  const rawResult = isRecord(event.payload.integration_result) ? event.payload.integration_result : undefined;
  if (rawResult === undefined) return undefined;
  const integrationResult = pickIntegrationResult(rawResult);
  if (integrationResult.commit_sha !== RECORD_GAP_COMMIT_SHA) return undefined;
  // From here on the request CLAIMS the ADR-096 tuple: every deviation is a
  // typed no-write, never the NORMAL family and never a partial write.
  const refuse: (message: string) => never = (message) =>
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} ${message} — the ADR-096 record-gap branch never falls back to the NORMAL family, no-write`,
      eventKind,
    );
  const expectedChangedSet = changedSetIdentity(RECORD_GAP_CHANGED_FILES);
  const submittedFiles = integrationResult.changed_files;
  if (!Array.isArray(submittedFiles) || changedSetIdentity(submittedFiles) !== expectedChangedSet) {
    refuse(
      `integration_result.changed_files does not equal the ADR-096 record-gap integration changed set (${RECORD_GAP_CHANGED_FILES.length} paths)`,
    );
  }
  // 1. The OLD Work attempt and its accepted generation must be self-evidencing
  // from durable facts — never caller-supplied.
  const oldWork = context.current.find((fact) => fact.fact_id === RECORD_GAP_WORK_FACT_ID);
  if (
    oldWork === undefined ||
    oldWork.fact_kind !== 'work' ||
    oldWork.scope?.stage_id !== 'S95' ||
    oldWork.scope?.slice_id !== 'S95-A' ||
    oldWork.scope?.task_id !== undefined
  ) {
    refuse(
      `finds no durable OLD Work attempt ${JSON.stringify(RECORD_GAP_WORK_FACT_ID)} for S95/S95-A (the record gap requires the OLD Work, its accepted Result and the published commit to be self-evidencing from durable facts)`,
    );
  }
  const oldBinding = oldWork.plan_binding;
  if (
    oldBinding === undefined ||
    oldBinding.binding_stage !== 'accepted' ||
    oldBinding.accepted_plan_ref !== RECORD_GAP_ACCEPTED_PLAN_REF ||
    oldBinding.plan_digest !== RECORD_GAP_PLAN_DIGEST
  ) {
    refuse(
      `the OLD Work attempt ${JSON.stringify(RECORD_GAP_WORK_FACT_ID)} does not bind the ADR-096 accepted generation (${JSON.stringify(
        RECORD_GAP_ACCEPTED_PLAN_REF,
      )} / ${JSON.stringify(RECORD_GAP_PLAN_DIGEST)})`,
    );
  }
  // 2. The OLD Work attempt's accepted Result must be durable: the record gap
  // restores the producer provenance of an EXISTING Result, it never mints one.
  const oldResult = context.current.find((fact) => fact.fact_id === RECORD_GAP_RESULT_FACT_ID);
  if (
    oldResult === undefined ||
    oldResult.fact_kind !== 'result' ||
    oldResult.work_id !== oldWork.work_id ||
    oldResult.scope?.stage_id !== 'S95' ||
    oldResult.scope?.slice_id !== 'S95-A'
  ) {
    refuse(
      `finds no durable accepted Result ${JSON.stringify(RECORD_GAP_RESULT_FACT_ID)} under the OLD Work attempt ${JSON.stringify(
        RECORD_GAP_WORK_FACT_ID,
      )}`,
    );
  }
  // 3. The published integration commit must ALREADY be self-evidencing from the
  // not-old Work's OWN durable integration Git fact (exact commit + exact changed
  // set). The branch never reads Git and never trusts a bare SHA.
  const published = context.current.find(
    (fact) =>
      fact.fact_kind === 'git' &&
      fact.git_subkind === 'integration' &&
      fact.commit_sha === RECORD_GAP_COMMIT_SHA &&
      fact.work_id !== oldWork.work_id &&
      Array.isArray(fact.changed_files) &&
      changedSetIdentity(fact.changed_files) === expectedChangedSet,
  );
  if (published === undefined) {
    refuse(
      `finds no durable integration Git fact publishing commit ${JSON.stringify(
        RECORD_GAP_COMMIT_SHA,
      )} with the ADR-096 changed set under a DIFFERENT Work attempt`,
    );
  }
  // 4. NEVER REPLAYABLE: once the OLD Work attempt carries its integration Git
  // fact the one-time exception is consumed. A replay is a typed no-write — the
  // ordinary idempotent Git replay would keep the exception alive as a general
  // mechanism, which the authorization explicitly forbids.
  const existing = currentLaneGitFacts(
    context.current,
    { stageId, sliceId, workId: String(oldWork.work_id) },
    'integration',
  );
  if (existing.length > 0) {
    materializeFail(
      'conflict',
      `semantic event ${eventKind} the OLD Work attempt ${JSON.stringify(
        oldWork.work_id,
      )} already carries its integration Git fact (${existing
        .map((fact) => JSON.stringify(fact.fact_id))
        .join(', ')}) — the ADR-096 record-gap exception is consumed and never replayable, no-write`,
      eventKind,
    );
  }
  // 5. The request's mechanical identity must be the tuple's derived identity:
  // the OLD attempt's canonical candidate ref and the published candidate base.
  const oldWorkId = String(oldWork.work_id);
  const expectedCandidateRef = isLegacyPlainGitAttempt(context.current, oldWorkId)
    ? canonicalCandidateRef(stageId, sliceId)
    : canonicalCandidateRef(stageId, sliceId, attemptScopeOfWorkId(oldWorkId));
  if (integrationResult.candidate_ref !== expectedCandidateRef) {
    refuse(
      `integration_result.candidate_ref ${JSON.stringify(
        integrationResult.candidate_ref,
      )} is not the OLD attempt's canonical candidate ref ${JSON.stringify(expectedCandidateRef)}`,
    );
  }
  const publishedBase = String(published.candidate_base_ref);
  if (integrationResult.candidate_base_ref !== publishedBase) {
    refuse(
      `integration_result.candidate_base_ref ${JSON.stringify(
        integrationResult.candidate_base_ref,
      )} is not the published candidate base ${JSON.stringify(publishedBase)}`,
    );
  }
  // 6. The record-gap fact's Git basis: the EXISTING integration commit as HEAD,
  // on the OLD Work attempt's own branch/worktree. A SUBMITTED version object is
  // still checked exactly (contracts §2.1.3 / E2E-97) — omission never becomes a
  // silent default, and a submitted value is never silently replaced.
  const oldBasis = oldWork.git_basis;
  if (oldBasis === undefined || !isNonEmptyString(oldBasis.branch) || !isNonEmptyString(oldBasis.worktree)) {
    refuse(`the OLD Work attempt ${JSON.stringify(oldWorkId)} carries no complete Git basis`);
  }
  const gitBasis: MesGitBasis = {
    head: RECORD_GAP_COMMIT_SHA,
    branch: oldBasis.branch,
    worktree: oldBasis.worktree,
  };
  requireRequestVersionMembersMatchWorkBasis(event, eventKind, gitBasis);
  return {
    stageId,
    sliceId,
    workId: oldWorkId,
    planBinding: oldBinding as unknown as MesPlanBinding,
    gitBasis,
  };
}

/**
 * `execute.git_integration` — integration apply after successful mechanical
 * apply with a clean worktree (dirty_after []).
 */
export const gitIntegrationHandler: MesSemanticEventHandler = (event, context) => {
  const eventKind = event.event_kind;
  // (ADR-096) The bounded ONE-TIME record-gap branch resolves BEFORE the NORMAL
  // currentness gates; it is `undefined` for every other input, which then takes
  // the byte-identical NORMAL path below (the three permanent gates stay verbatim).
  const recordGap = resolveRecordGapIntegrationBasis(event, eventKind, context);
  const basis = recordGap ?? resolveLaneBasis(event, eventKind, context);
  const result = isRecord(event.payload.integration_result) ? event.payload.integration_result : undefined;
  if (result === undefined) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires an integration_result payload — no-write`, eventKind);
  }
  const integrationResult = pickIntegrationResult(result);
  if (!Array.isArray(integrationResult.changed_files) || integrationResult.changed_files.length === 0) {
    materializeFail('invalid-field', `semantic event ${eventKind} integration_result.changed_files must be a non-empty array — no-write`, eventKind);
  }
  if (!Array.isArray(integrationResult.dirty_after) || integrationResult.dirty_after.length !== 0) {
    materializeFail('invalid-field', `semantic event ${eventKind} integration_result must be clean after apply (dirty_after []) — no-write`, eventKind);
  }
  canonicalRef(eventKind, integrationResult.candidate_ref, 'integration_result.candidate_ref');
  canonicalRef(eventKind, integrationResult.candidate_base_ref, 'integration_result.candidate_base_ref');
  canonicalCommitSha(eventKind, integrationResult.commit_sha);

  const fact = builderOrNoWrite(eventKind, () =>
    buildIntegrationFact(
      {
        stage_id: basis.stageId,
        slice_id: basis.sliceId,
        work_id: basis.workId,
        authority_refs: [...event.binding.authority_refs],
        plan_binding: basis.planBinding,
        git_basis: basis.gitBasis,
      },
      {
        candidate_ref: String(integrationResult.candidate_ref),
        candidate_base_ref: String(integrationResult.candidate_base_ref),
        commit_sha: String(integrationResult.commit_sha),
        changed_files: [...(integrationResult.changed_files as string[])],
        dirty_after: [],
      },
      context.current,
    ),
  );
  if (recordGap !== undefined) {
    // (ADR-096) Exactly ONE fact, never an ordinary replay: the pre-write
    // precondition already refused a consumed tuple, and the NORMAL S21-D-T02
    // gates (candidate + CV + content equivalence) are the CURRENT-generation
    // proof this ONE-TIME record-gap exception must never claim.
    return { facts: [fact] };
  }
  const deduped = gitReplayOrConflict(eventKind, fact, context.current);
  if (!deduped.isNew) return { facts: deduped.facts };
  // NEW write only: PO-S21-D-08 content-level integration gate.
  gateIntegration(
    eventKind,
    context.current,
    { stageId: basis.stageId, sliceId: basis.sliceId, workId: basis.workId },
    {
      root: requireProjectRoot(eventKind, context.root),
      commitSha: String(integrationResult.commit_sha),
      changedFiles: [...(integrationResult.changed_files as string[])],
    },
  );
  return { facts: deduped.facts };
};


/**
 * (S59-A-T02 / PO-S59-A-02 / tech-spec/contracts.md#/entities/terminal-cleanup-ordering-contract §2.6.2)
 * The ONE closed delivery cycle this cleanup write may supplement, or
 * `undefined` when the ordinary open-cycle path owns the outcome.
 *
 * The closed-cycle supplement is legal ONLY for a locked site produced by the
 * historical ordering defect. This function enforces exactly the cycle-shape
 * criteria; the family's existing criteria (exactly one preceding durable
 * integration of the SAME lane, the worktree gate = definitely absent, lane
 * basis / binding / identity / replay rules) stay enforced unchanged by the
 * handler body that runs AFTER it:
 *
 *  1. the caller's ordinary resolution refused because NO delivery cycle is
 *     open (an open cycle keeps the normal path — the supplement is then
 *     structurally unreachable);
 *  2. the lane's own cycle is closed by EXACTLY ONE of its own cycle-bearing
 *     terminals, over the ONE succession-graph owner (repeated cycle id /
 *     branch / directed cycle / missing target stay typed no-writes), and the
 *     cycle provably closes under the ONE closedness owner (`isCycleClosed`,
 *     carrying the SAME durable-side scope the caller handed the resolver).
 *
 * A lane that names no cycle, or a cycle that does not close, keeps the
 * ORIGINAL refusal (no supplement is guessed into existence).
 */
function closedCycleCleanupSupplementCycle(
  event: MesSemanticEvent,
  eventKind: string,
  context: {
    readonly current: readonly MesFactEnvelope[];
    readonly replayCycle?: string;
    readonly durableFactIds?: ReadonlySet<string>;
  },
  refusal: unknown,
): string | undefined {
  // Criterion 1: only the "no open delivery cycle" refusal is supplemented. Any
  // other refusal (ambiguous open cycles, missing accepted generation, ...)
  // keeps its own meaning.
  if (!(refusal instanceof MesMaterializationError)) return undefined;
  if (refusal.code !== 'binding-mismatch') return undefined;
  if (!refusal.message.includes('has no open delivery cycle')) return undefined;
  // The supplement is the NORMAL-write branch: the materializer's internal
  // exact-replay channel already proved a byte-identical fact set and never
  // needs a new write.
  if (context.replayCycle !== undefined) return undefined;
  const { stageId, sliceId } = lanePayloadScope(event, eventKind);
  const laneCycles = new Set<string>();
  for (const fact of context.current) {
    if (fact.scope?.stage_id !== stageId || fact.scope?.slice_id !== sliceId) continue;
    const cycle = fact.plan_binding?.delivery_cycle_id;
    if (typeof cycle === 'string' && cycle.length > 0) laneCycles.add(cycle);
  }
  const cycles = [...laneCycles].sort();
  if (cycles.length > 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} lane ${stageId}/${sliceId} names ${cycles.length} delivery cycles (${cycles.map((cycle) => JSON.stringify(cycle)).join(', ')}) — the closed-cycle cleanup supplement requires exactly one, no-write`,
      eventKind,
    );
  }
  if (cycles.length === 0) return undefined;
  const cycle = cycles[0];
  const terminals = context.current.filter(
    (fact) => fact.fact_kind === 'project_ready' && fact.delivery_cycle_id === cycle,
  );
  if (terminals.length > 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} delivery cycle ${JSON.stringify(cycle)} is carried by ${terminals.length} project_ready terminals (${terminals.map((fact) => JSON.stringify(fact.fact_id)).join(', ')}) — the closed-cycle cleanup supplement requires exactly one, no-write`,
      eventKind,
    );
  }
  if (terminals.length === 0) return undefined;
  const graphError = verifyProjectReadySuccessionGraphError(
    context.current.filter((fact) => fact.fact_kind === 'project_ready'),
  );
  if (graphError !== undefined) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} terminal succession graph is not the single acyclic chain the closed-cycle cleanup supplement requires: ${graphError} — no-write`,
      eventKind,
    );
  }
  // Criterion 2 (closedness half): the ONE owner decides, over the SAME
  // durable-side scope the ordinary resolution was handed. Not closed ⇒ the
  // original "no open delivery cycle" refusal stands.
  if (!isCycleClosed(context.current, cycle, supportScopeOfContext(context))) return undefined;
  return cycle;
}

/**
 * The lane basis of one cleanup event: the ordinary open-cycle resolution
 * first, and the closed-cycle supplement ONLY as its bounded recovery branch.
 */
function resolveCleanupLaneBasis(
  event: MesSemanticEvent,
  eventKind: string,
  context: {
    readonly current: readonly MesFactEnvelope[];
    readonly replayCycle?: string;
    readonly durableFactIds?: ReadonlySet<string>;
  },
): {
  readonly stageId: string;
  readonly sliceId: string;
  readonly workId: string;
  readonly planBinding: MesPlanBinding;
  readonly gitBasis: MesGitBasis;
} {
  try {
    return resolveLaneBasis(event, eventKind, context);
  } catch (error) {
    const supplementCycle = closedCycleCleanupSupplementCycle(event, eventKind, context, error);
    if (supplementCycle === undefined) throw error;
    return resolveLaneBasis(event, eventKind, context, supplementCycle);
  }
}

/**
 * `execute.git_cleanup` — cleanup after integration; the preceding durable
 * integration fact of the current lane is RESOLVED, never caller-supplied.
 */
export const gitCleanupHandler: MesSemanticEventHandler = (event, context) => {
  const eventKind = event.event_kind;
  const basis = resolveCleanupLaneBasis(event, eventKind, context);
  // Same single predicate: a foreign-stage or Task-scoped integration fact can
  // never stand in as this lane's preceding integration.
  const integrationFacts = currentLaneGitFacts(
    context.current,
    { stageId: basis.stageId, sliceId: basis.sliceId, workId: basis.workId },
    'integration',
  );
  if (integrationFacts.length === 0) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} finds no durable integration Git fact for the current lane (${basis.stageId}/${basis.sliceId}) — cleanup requires a preceding integration, no-write`,
      eventKind,
    );
  }
  if (integrationFacts.length > 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} finds ${integrationFacts.length} durable integration facts for the current lane — no-write`,
      eventKind,
    );
  }
  const integration = integrationFacts[0];
  const fact = builderOrNoWrite(eventKind, () =>
    buildCleanupFact(
      {
        stage_id: basis.stageId,
        slice_id: basis.sliceId,
        work_id: basis.workId,
        authority_refs: [...event.binding.authority_refs],
        plan_binding: basis.planBinding,
        git_basis: basis.gitBasis,
        integration_fact: integration,
      },
      context.current,
    ),
  );
  const deduped = gitReplayOrConflict(eventKind, fact, context.current);
  if (!deduped.isNew) return { facts: deduped.facts };
  // NEW write only: PO-S21-D-10 cleanup gate (the worktree must really be gone).
  gateCleanup(eventKind, {
    root: requireProjectRoot(eventKind, context.root),
    worktreeRef: basis.gitBasis.worktree,
  });
  return { facts: deduped.facts };
};

/** The catalog entries of the three Git-lifecycle families. */
const gitEntryBase = {
  runtime_derived_fields: ['fact_id', 'work_id', 'plan_binding', 'git_basis', 'candidate_ref', 'delivery_cycle_id', 'generation', 'work_tip'],
  reused_oracles: [
    'buildCandidateFact',
    'buildIntegrationFact',
    'buildCleanupFact',
    'resolvePlanAcceptanceGenerationTips',
    'isCycleBearingPlanAcceptanceGeneration',
    'resolveWorkLineageTips',
    'workLineageKeyOf',
  ],
  forbidden_caller_fields: [
    'fact_id',
    'fact_ids',
    'work_id',
    'plan_binding',
    'git_basis',
    'delivery_cycle_id',
    'generation',
    'work_tip',
    'facts',
    'mes_fact_envelopes',
    'integration_fact',
    'candidate_ref',
    'git_fact',
    'next_action',
    'route',
  ],
  failure_codes: ['invalid-field', 'binding-mismatch', 'conflict', 'invalid-derived-fact', 'unreadable'],
};

export const GIT_CANDIDATE_ENTRY: MesSemanticEventCatalogEntry = {
  ...gitEntryBase,
  event_kind: GIT_CANDIDATE_EVENT_KIND,
  caller_fields: ['stage_id', 'slice_id', 'candidate_base_ref', 'commit_sha', 'changed_files'],
  required_caller_fields: ['stage_id', 'slice_id', 'candidate_base_ref', 'commit_sha', 'changed_files'],
  durable_outputs: [{ fact_kind: 'git', mutability: 'immutable' }],
  replay_identity: ['stage_id', 'slice_id', 'delivery_cycle_id', 'verification_result_ref', 'candidate_base_ref', 'commit_sha', 'changed_files'],
  canonicalization: [
    'fact_id = mes:fact:git:<stage>:<slice>:candidate[:<workTag>] (deterministic; attempt scope appended from the binding Work identity when the tag is canonical 64-hex, legacy plain ids unchanged)',
    'candidate_ref = canonicalCandidateRef(stage, slice[, attemptScope]) derived by the existing builder (never caller-supplied)',
    'candidate_base_ref must resolve to the candidate commit\'s parent commit (write-time derive-or-refuse, NEW writes only)',
    'the integration gate re-derives the base from ref → commit → parent and never trusts the stored copy',
    'commit_sha / changed_files equal the mechanical boundary result',
  ],
};

export const GIT_INTEGRATION_ENTRY: MesSemanticEventCatalogEntry = {
  ...gitEntryBase,
  event_kind: GIT_INTEGRATION_EVENT_KIND,
  caller_fields: ['stage_id', 'slice_id', 'integration_result'],
  required_caller_fields: ['stage_id', 'slice_id', 'integration_result'],
  durable_outputs: [{ fact_kind: 'git', mutability: 'immutable' }],
  replay_identity: ['stage_id', 'slice_id', 'delivery_cycle_id', 'verification_result_ref', 'integration_result'],
  canonicalization: [
    'fact_id = mes:fact:git:<stage>:<slice>:integration (deterministic)',
    'integration payload field-for-field equals the mechanical integration apply result (dirty_after must be [])',
    'binding/work_id/git_basis resolved from the current accepted generation + Work lineage tip',
  ],
  // The integration_result VALUE declaration link (contracts §1.1 嵌套闭集条款
  // ① / E3-B): the shape query renders names + requiredness from this SAME
  // object and carries the owner declared layer note verbatim.
  payload_field_declarations: [
    {
      field: 'integration_result',
      nested: GIT_INTEGRATION_RESULT_DECLARATION,
      layer_notes: [GIT_INTEGRATION_RESULT_LAYER_NOTE],
    },
  ],
};

export const GIT_CLEANUP_ENTRY: MesSemanticEventCatalogEntry = {
  ...gitEntryBase,
  event_kind: GIT_CLEANUP_EVENT_KIND,
  caller_fields: ['stage_id', 'slice_id'],
  required_caller_fields: ['stage_id', 'slice_id'],
  durable_outputs: [{ fact_kind: 'git', mutability: 'immutable' }],
  replay_identity: ['stage_id', 'slice_id', 'delivery_cycle_id', 'verification_result_ref'],
  canonicalization: [
    'fact_id = mes:fact:git:<stage>:<slice>:cleanup (deterministic)',
    'the preceding durable integration fact of the current lane is resolved, never caller-supplied',
    'cleanup payload field-for-field equals the preceding integration fact (existing builder)',
    'an ORDINARY cleanup requires an open delivery cycle; the ONLY closed-cycle path is the bounded supplement of contracts §2.6.2 (exactly one lane cycle, closed by exactly one of its own terminals over the single succession-graph owner, same family criteria, worktree gate = definitely absent, one cleanup fact only, no terminal/closedness/INTEGRATED/acceptance change)',
  ],
};
