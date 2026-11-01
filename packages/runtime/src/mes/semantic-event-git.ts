/**
 * @proofloop/runtime — mechanical catalog family: Execute Git lifecycle
 * (R4 / G6, ADR-026 / E2E-33 / STATIC-41, .agents/contracts/framework/runtime.md#/entities/mes-binding-critical-identity /
 * §5.3, .agents/contracts/framework/runtime.md#/entities/mes-operational-transaction-boundary).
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
  resolveCurrentAcceptedGeneration,
  resolveCurrentWorkTip,
} from './binding';
import {
  resolveCurrentOpenCycle,
} from './cycle';
import {
  buildCandidateFact,
  buildIntegrationFact,
  buildCleanupFact,
  attemptScopeOfWorkId,
  isLegacyPlainGitAttempt,
  IntegrationStateError,
} from '../execute/integration-state';
import { canonicalCandidateRef } from '../git-boundary';
import { canonicalStringify } from '../canonical';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readCvBasis } from '../execute/cv-result';
import {
  IntegrationError,
  isGitWorktreePresent,
  readCommitEvidence,
} from '../git-integration';
import type { IntegrationErrorCode } from '../git-integration';
import { materializeFail } from './materialization-error';
import type {
  MesSemanticEvent,
  MesSemanticEventCatalogEntry,
  MesSemanticEventHandler,
  MesSemanticEventMaterialization,
} from './semantic-event';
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
function resolveLaneBasis(
  event: MesSemanticEvent,
  eventKind: string,
  context: { readonly current: readonly MesFactEnvelope[]; readonly replayCycle?: string },
): {
  readonly stageId: string;
  readonly sliceId: string;
  readonly workId: string;
  readonly planBinding: MesPlanBinding;
  readonly gitBasis: MesGitBasis;
} {
  const stageId = payloadString(event, 'stage_id', eventKind);
  const sliceId = payloadString(event, 'slice_id', eventKind);
  if (sliceId.slice(0, sliceId.indexOf('-')) !== stageId) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} slice_id ${JSON.stringify(sliceId)} does not belong to stage ${JSON.stringify(stageId)} — no-write`,
      eventKind,
    );
  }
  const cycle = context.replayCycle ?? resolveCurrentOpenCycle(eventKind, context.current, GIT_TEXTS);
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
  const reading = readCvBasis(current, {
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

/** PO-S21-D-10 — cleanup only after the lane worktree is really gone. */
function gateCleanup(
  eventKind: string,
  args: { readonly root: string; readonly worktreeRef: string },
): void {
  if (readGitEvidence(eventKind, () => isGitWorktreePresent(args.root, args.worktreeRef))) {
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
 * `execute.git_integration` — integration apply after successful mechanical
 * apply with a clean worktree (dirty_after []).
 */
export const gitIntegrationHandler: MesSemanticEventHandler = (event, context) => {
  const eventKind = event.event_kind;
  const basis = resolveLaneBasis(event, eventKind, context);
  const result = isRecord(event.payload.integration_result) ? event.payload.integration_result : undefined;
  if (result === undefined) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires an integration_result payload — no-write`, eventKind);
  }
  const integrationResult = {
    candidate_ref: result.candidate_ref ?? result.candidateRef,
    candidate_base_ref: result.candidate_base_ref ?? result.candidateBaseRef,
    commit_sha: result.commit_sha ?? result.commitSha,
    changed_files: result.changed_files ?? result.changedFiles,
    dirty_after: result.dirty_after ?? result.dirtyAfter ?? [],
  };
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
 * `execute.git_cleanup` — cleanup after integration; the preceding durable
 * integration fact of the current lane is RESOLVED, never caller-supplied.
 */
export const gitCleanupHandler: MesSemanticEventHandler = (event, context) => {
  const eventKind = event.event_kind;
  const basis = resolveLaneBasis(event, eventKind, context);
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
  ],
};
