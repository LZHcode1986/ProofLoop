/**
 * @proofloop/runtime — mechanical catalog family: Execute CV Result
 * (R3-B / G6, ADR-026 / E2E-33 / STATIC-41, .agents/contracts/brain/automation/runtime.md#/entities/mes-binding-critical-identity /
 * §2.2.3, .agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary).
 *
 * Brain owns whether a fresh verifier CV output is accepted and how the flow
 * proceeds; Runtime only verifies the requested acceptance is legally bindable
 * to the current durable relation and materializes the durable outcome:
 *
 * Caller-owned (semantic sources that cannot be derived from current durable
 * state):
 *   - the submitted CV result (`result` — the exact verifier envelope the
 *     Worker/Verifier produced; Runtime re-validates it with the existing
 *     `validateCvResult` seam and never trusts caller-shaped facts);
 *   - the current Slice-lane action token (`lane_action_token`, Brain-held
 *     opaque token; the submitted CV result's token must equal it, §4.3).
 *
 * Runtime derives (never caller-supplied):
 *   - the current open delivery cycle and the current accepted Plan
 *     generation of the same (stage, cycle) cohort;
 *   - the current Work lineage tip of that (stage, slice, cycle, generation)
 *     lane;
 *   - the durable `result` fact identity (`fact_id` / `result_ref`) from the
 *     semantic replay identity, and the `result_payload_digest` from the
 *     S03-A-T01 canonical digest over the validated CV semantic payload;
 *   - the submitted `resultRef` is an OPTIONAL non-identity claimant: the
 *     first legal NORMAL submission omits it (the CV never predicts/fakes a
 *     durable identity that does not exist yet); the durable `result_ref` is
 *     always derived from the replay tuple and the submitted ref is never
 *     consumed for it. The submitted ref does NOT enter the payload digest:
 *     the digest definition stays byte-identical to the pre-patch owner, so
 *     old accepted submissions (which legally carried resultRef) replay
 *     byte-identically against unmodified snapshots — no same-identity
 *     different-digest conflict — while different-semantic-payload conflicts
 *     keep holding unchanged;
 *   - (S21-D-T01) the basis-version proof `basis_diff_digest` of a NEW NORMAL
 *     Slice-level CV `result` fact (tech-spec/contracts.md §2.6 REQ-5 unique
 *     exception): the canonical sha256 of {recorded head, controlled snapshot
 *     tree of the lane worktree} — derived on an isolated temporary index
 *     (`GIT_INDEX_FILE` → `read-tree <head>` + `add -A` + `write-tree`), so an
 *     ADDED/untracked file, a MODIFICATION, a DELETION and a FILE MODE change
 *     are all covered and the real index / worktree / ref are never touched.
 *     It participates in the replay identity of NEW facts, and it is
 *     mechanically interlocked with the REQUIRED `gitBasis.diffRef` product by
 *     CONTENT (applied to the recorded head tree on a second isolated index it
 *     must reproduce the SAME tree; a missing / escaping / non-regular /
 *     stale / forged / incomplete product is a typed no-write, and a tree
 *     mismatch names BOTH the expected (product-reproduced) tree and the actual
 *     (derived) tree). Registered residue — NOT closed here, and no field /
 *     code / Gate is added for it: a product that was substituted but happens to
 *     reproduce the CURRENT tree is indistinguishable by tree equality; that the
 *     product is the verifier's own round product is guaranteed by Brain's
 *     handover discipline (contracts.md §2.6 / §4.4), not by this derivation.
 *     Facts written by the pre-patch owner carry no such field: their REPLAY is
 *     matched on the pre-patch identity first and stays byte-identical (never back-filled);
 *   - for `FINDINGS`/`BLOCKED`: the required `finding` fact(s) bound to that
 *     durable result (verifier verdict + the CV's non-null claim) — Brain
 *     arbitration is a SEPARATE later event (R3-C), never materialized here.
 *
 * Acceptances for R3 (fail-closed, no-write on any deviation): stale
 * Work/generation/token, ambiguous/missing cycle or accepted generation,
 * cross-stage slice smuggling, non-Slice (task) scope claims, PASS with a
 * non-null claim, FINDINGS/BLOCKED with a null claim, replay with a
 * different payload under the same durable identity (typed conflict), and
 * any attempt to route / choose next action from the verifier claim.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { canonicalStringify } from '../canonical';
// (S93-G-T01 / PO-S93-C-01) The ONE canonical candidate-ref identity owner.
import { canonicalCandidateRef } from '../git-boundary';
import { canonicalPathWithinRoot, openNoFollowRead } from '../path-guard';
import {
  resolveCurrentAcceptedGeneration,
  resolveCurrentWorkTip,
  withResolvedRequestVersionMembers,
} from './binding';
import {
  openCycleDurabilityOfContext,
  resolveCurrentOpenCycle,
} from './cycle';
import { materializeFail } from './materialization-error';
import {
  hasFrozenLegacyCvReceiptShape,
  validateCvResultReceipt,
  CvResultEnvelope,
  CvVerdict,
} from '../execute/cv-result';
import {
  readAcceptedPlanExecutionGraph,
  readAcceptedPlanProofEntities,
} from './accepted-plan-reader';
import {
  CV_PO_REFUTATIONS_PAYLOAD_DECLARATION,
  deriveCvPoRefutations,
  validateCvPoRefutation,
} from '../envelope/worker-cv-family';
import type { CvPoRefutation } from '../envelope/worker-cv-family';
import type {
  MesSemanticEvent,
  MesSemanticEventCatalogEntry,
  MesSemanticEventHandler,
  MesSemanticEventMaterialization,
} from './semantic-event';
import type { MesFactEnvelope, MesGitBasis, MesPlanBinding } from './types';
import { sourceIdentityDigest, payloadString, isNonEmptyString } from '../mes/semantic-event-common';

/** The one CV Result event kind. */
export const CV_RESULT_EVENT_KIND = 'execute.cv_result';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * (S23-C-T01 / DEV-01) Cycle / accepted-generation / Work-tip resolution is the
 * ONE shared implementation in `./binding`. This family contributes only its own
 * wording — no private copy may decide currentness again.
 */
const CV_TEXTS = {
  noOpenCycle: 'no CV materialization before an accepted Plan generation exists',
  noAcceptedGeneration: 'no CV materialization',
  noWorkAttempt: 'CV result',
};

/** The S03-A-T01 canonical digest over the validated CV semantic payload. */
function cvPayloadDigest(result: CvResultEnvelope): string {
  const payload: Record<string, unknown> = {
    execution_mode: result.execution_mode,
    verdict: result.verdict,
    verification_type: result.verification_type,
    stage_id: result.stage_id,
    slice_id: result.slice_id,
    planRef: result.planRef,
    authorityRefs: result.authorityRefs,
    gitBasis: result.gitBasis,
    summary: result.summary,
    acceptance_refs_checked: result.acceptance_refs_checked,
    failed_acceptance_refs: result.failed_acceptance_refs,
    invalid_tests: result.invalid_tests,
    counterexamples: result.counterexamples,
    scope_violations: result.scope_violations,
    forbidden_substitutions: result.forbidden_substitutions,
    regression_failures: result.regression_failures,
    claimed_route_code: result.claimed_route_code,
  };
  if (result.failed_criterion !== undefined) payload.failed_criterion = result.failed_criterion;
  if (result.failure_signature !== undefined) payload.failure_signature = result.failure_signature;
  if (result.required_recheck_scope !== undefined) payload.required_recheck_scope = result.required_recheck_scope;
  if (result.previous_failure_signature !== undefined) payload.previous_failure_signature = result.previous_failure_signature;
  if (result.repair_diff_basis !== undefined) payload.repair_diff_basis = result.repair_diff_basis;
  if (result.subtype !== undefined) payload.subtype = result.subtype;
  if (result.reason !== undefined) payload.reason = result.reason;
  if (result.invalidation_scope !== undefined) payload.invalidation_scope = result.invalidation_scope;
  if (result.resume_target !== undefined) payload.resume_target = result.resume_target;
  return createHash('sha256').update(canonicalStringify(payload), 'utf8').digest('hex');
}


/**
 * Run one Git plumbing call against either a temporary index
 * (`GIT_INDEX_FILE` → `indexFile`) or the plain environment (the caller's own
 * `GIT_INDEX_FILE` is never inherited: a stale value must not redirect an
 * operation onto the real index). Every failure is a typed no-write.
 */
function gitBasisCall(
  eventKind: string,
  cwd: string,
  args: readonly string[],
  indexFile?: string,
  failureCode: 'unreadable' | 'binding-mismatch' = 'unreadable',
): string {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.GIT_INDEX_FILE;
  if (indexFile !== undefined) env.GIT_INDEX_FILE = indexFile;
  try {
    return execFileSync('git', [...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? '').trim();
    materializeFail(
      failureCode,
      `semantic event ${eventKind} could not derive the controlled CV basis snapshot (git ${args[0]} failed${stderr === '' ? '' : `: ${stderr}`}) — no-write`,
      eventKind,
    );
  }
}

/** Best-effort Git probe: `undefined` on ANY failure (a diagnosis probe never decides a no-write). */
function tryGitProbe(cwd: string, args: readonly string[]): string | undefined {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.GIT_INDEX_FILE;
  try {
    const output = execFileSync('git', [...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    }).trim();
    return output === '' ? undefined : output;
  } catch {
    return undefined;
  }
}

/**
 * (S93-G-T01 / PO-S93-C-01, contracts.md §4.4) Why does the lane worktree HEAD
 * differ from the recorded CV head? A moved lane HEAD has many causes, and
 * "the candidate was frozen BEFORE this CV round was materialized" (reversed
 * order) is only ONE of them. It is CONFIRMED by mechanical candidate evidence
 * of THIS attempt — never by the caller's envelope claim:
 *
 *   - the CURRENT attempt's canonical candidate ref, DERIVED here from
 *     stage / slice / attempt scope. The caller's `gitBasis.candidateRef` is
 *     deliberately not consulted: every value `isCanonicalGitRef` accepts is
 *     legal there (`HEAD`, `@`, `ORIG_HEAD`, a bare drift commit SHA …), so it
 *     can never answer "was this commit the frozen candidate of this attempt?";
 *   - the commit chain: the ref must resolve to the LIVE lane HEAD, and that
 *     candidate commit must sit directly on the recorded CV head;
 *   - the live state: the lane worktree is ACTUALLY checked out at that commit
 *     (the observed HEAD above).
 *
 * Every branch names BOTH the actual (live lane HEAD) and the expected
 * (recorded CV head) version, and a missing leg leaves the early-freeze
 * attribution explicitly UNPROVEN instead of blaming the caller for a freeze
 * that the evidence does not support.
 */
function describeLaneHeadDrift(args: {
  readonly worktreeAbs: string;
  readonly head: string;
  readonly observedHead: string;
  readonly attemptCandidateRef: string;
}): string {
  const versions = `actual version (live lane worktree HEAD) ${args.observedHead} / expected version (recorded CV head) ${args.head}`;
  const candidateRef = JSON.stringify(args.attemptCandidateRef);
  const candidateSha = tryGitProbe(args.worktreeAbs, ['rev-parse', '--verify', '--quiet', `${args.attemptCandidateRef}^{commit}`]);
  if (candidateSha === undefined) {
    return `lane worktree HEAD ${args.observedHead} does not equal the recorded CV head ${args.head} — ${versions}: the current attempt's canonical candidate ref ${candidateRef} does not resolve to a commit, so NO candidate evidence exists — an early freeze is POSSIBLE but NOT PROVEN (the lane HEAD may have drifted for any other reason), no-write`;
  }
  if (candidateSha !== args.observedHead) {
    return `lane worktree HEAD ${args.observedHead} does not equal the recorded CV head ${args.head} — ${versions}: the current attempt's canonical candidate ref ${candidateRef} resolves to ${candidateSha}, NOT to the live lane HEAD, so the live state does not prove an early freeze — an early freeze is POSSIBLE but NOT PROVEN, no-write`;
  }
  const chain = tryGitProbe(args.worktreeAbs, ['rev-list', '--parents', '-n', '1', args.observedHead]);
  const parent = chain === undefined ? undefined : chain.split(/\s+/)[1];
  if (parent !== args.head) {
    return `lane worktree HEAD ${args.observedHead} does not equal the recorded CV head ${args.head} — ${versions}: the live lane HEAD IS the current attempt's canonical candidate commit, but its parent ${parent ?? '<root commit>'} is not the recorded CV head, so the commit chain does not prove an early freeze of THIS basis — an early freeze is POSSIBLE but NOT PROVEN, no-write`;
  }
  return `lane worktree HEAD ${args.observedHead} does not equal the recorded CV head ${args.head} — ${versions}: CONFIRMED reversed order — the current attempt's canonical candidate ref ${candidateRef} points at that commit and the candidate commit sits directly on the recorded CV head ${args.head}, so the candidate was frozen BEFORE this CV round was materialized, no-write`;
}

/** Read the REQUIRED `gitBasis.diffRef` product as a root-bound regular file. */
function readDiffRefProduct(eventKind: string, root: string, diffRef: string): Buffer {
  const opened = openNoFollowRead(root, diffRef);
  if (!opened.ok) {
    materializeFail(
      'unreadable',
      `semantic event ${eventKind} requires a readable root-bound regular-file gitBasis.diffRef product ${JSON.stringify(diffRef)} (${opened.reason}) — no-write`,
      eventKind,
    );
  }
  try {
    return fs.readFileSync(opened.fd);
  } catch {
    materializeFail(
      'unreadable',
      `semantic event ${eventKind} could not read the gitBasis.diffRef product ${JSON.stringify(diffRef)} — no-write`,
      eventKind,
    );
  } finally {
    fs.closeSync(opened.fd);
  }
}

/**
 * The ONE controlled-snapshot basis version of a lane worktree
 * (PO-S21-D-01 / PO-S21-D-03; EXPORTED by S96-C-T01 / PO-S96-C-01 so the repair
 * authorization gate asks this SAME owner instead of deriving a second copy):
 *
 *   basis_diff_digest = sha256(canonicalStringify({head, tree}))
 *
 * where `tree` is the CONTROLLED SNAPSHOT TREE of the lane worktree
 * (`read-tree <head>` + `add -A` + `write-tree` on an isolated temporary
 * index — untracked files, modifications, deletions and mode changes are all
 * covered, `.gitignore` is respected, and the real index / worktree / ref are
 * never written). A lane worktree HEAD that is not the recorded `head` is a
 * typed no-write; `describeLaneHeadDrift` supplies the honesty rules of that
 * diagnosis when the caller can name this attempt's canonical candidate ref.
 *
 * This is the module's ONLY basis derivation: the CV materialization interlock
 * below calls it, and so does every later consumer (the `finding.disposition`
 * repair-order gate), so one basis can never have two derived versions.
 */
export interface ControlledBasisVersion {
  /** the lane worktree ref the version was derived in (root-relative) */
  readonly worktree: string;
  /** the recorded execution head the snapshot was taken at */
  readonly head: string;
  /** the CONTROLLED SNAPSHOT TREE object id */
  readonly tree: string;
  /** sha256(canonicalStringify({head, tree})) */
  readonly basis_diff_digest: string;
  /**
   * WHERE the controlled tree was read from (diagnosis only): the live lane
   * worktree, or — when that Work's worktree is gone — the INTEGRATED commit whose
   * tree IS the verified tree. The digest formula is the same either way.
   */
  readonly tree_source: string;
}

/** Resolve the lane worktree inside the canonical root (one failure text for both entries). */
function resolveLaneWorktreeAbs(owner: string, root: string | undefined, worktreeRef: string): string {
  if (!isNonEmptyString(root)) {
    materializeFail(
      'unreadable',
      `semantic event ${owner} requires the canonical project root to derive the CV basis version — no-write`,
      owner,
    );
  }
  const worktreeAbs = canonicalPathWithinRoot(root as string, worktreeRef);
  if (worktreeAbs === null) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${owner} lane worktree ${JSON.stringify(worktreeRef)} does not resolve inside the project root — no-write`,
      owner,
    );
  }
  return worktreeAbs as string;
}

export function deriveControlledBasisVersion(input: {
  /** the calling event/entry kind; used only to compose the failure text */
  readonly owner: string;
  readonly root: string | undefined;
  readonly worktreeRef: string;
  readonly head: string;
  /** this attempt's canonical candidate ref (drift attribution only; may be absent) */
  readonly attemptCandidateRef?: string;
  /**
   * (S96-C-T01 / 方案 A) The INTEGRATED commit whose tree is the tree the verifier
   * observed — supplied only by an entry that already knows the round's
   * integration fact. It is consulted ONLY when the Work's own worktree is
   * unreachable (a cleaned-up lane): an unreachable worktree has no live snapshot
   * to take, and the integration commit's tree IS the committed controlled tree.
   * A reachable worktree is never redirected (identical derivation as before), and
   * an unreachable worktree WITHOUT this value stays a typed no-write.
   */
  readonly unreachableWorktreeCommit?: { readonly commit: string; readonly source: string };
}): ControlledBasisVersion {
  const owner = input.owner;
  const head = input.head;
  const worktreeAbs = resolveLaneWorktreeAbs(owner, input.root, input.worktreeRef);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-cv-basis-'));
  try {
    const snapshotIndex = path.join(tempDir, 'snapshot.index');

    // Is the Work's own worktree still readable at all? A cleaned-up lane Work is
    // the ONLY case in which the controlled tree comes from elsewhere; a reachable
    // worktree with a moved HEAD keeps its own diagnosis below.
    const reachableHead = tryGitProbe(worktreeAbs, ['rev-parse', 'HEAD']);
    if (reachableHead === undefined) {
      const integration = input.unreachableWorktreeCommit;
      if (integration === undefined) {
        materializeFail(
          'unreadable',
          `semantic event ${owner} cannot read the controlled CV basis snapshot: lane worktree ${JSON.stringify(
            input.worktreeRef,
          )} is not reachable (the Work's worktree was removed) and no integrated commit of this round carries the verified tree — no-write`,
          owner,
        );
      }
      const integratedTree = gitBasisCall(owner, String(input.root), ['rev-parse', `${integration.commit}^{tree}`]).trim();
      if (!/^[0-9a-f]{40,64}$/.test(integratedTree)) {
        materializeFail(
          'invalid-derived-fact',
          `semantic event ${owner} derived a non-tree object for the controlled CV snapshot from integrated commit ${JSON.stringify(
            integration.commit,
          )} — no-write`,
          owner,
        );
      }
      // The SAME canonical form as the live snapshot: the recorded head plus the
      // tree the verifier observed.
      const digest = createHash('sha256')
        .update(Buffer.from(canonicalStringify({ head, tree: integratedTree }), 'utf8'))
        .digest('hex');
      return {
        worktree: input.worktreeRef,
        head,
        tree: integratedTree,
        basis_diff_digest: digest,
        tree_source: integration.source,
      };
    }

    const observedHead = gitBasisCall(owner, worktreeAbs, ['rev-parse', 'HEAD']).trim();
    if (observedHead !== head) {
      const versions = `actual version (live lane worktree HEAD) ${observedHead} / expected version (recorded head) ${head}`;
      const drift =
        input.attemptCandidateRef === undefined
          ? `${versions}: no-write`
          : describeLaneHeadDrift({
              worktreeAbs,
              head,
              observedHead,
              attemptCandidateRef: input.attemptCandidateRef,
            });
      materializeFail('binding-mismatch', `semantic event ${owner} ${drift}`, owner);
    }

    gitBasisCall(owner, worktreeAbs, ['read-tree', head], snapshotIndex);
    gitBasisCall(owner, worktreeAbs, ['add', '-A'], snapshotIndex);
    const tree = gitBasisCall(owner, worktreeAbs, ['write-tree'], snapshotIndex).trim();
    if (!/^[0-9a-f]{40,64}$/.test(tree)) {
      materializeFail(
        'invalid-derived-fact',
        `semantic event ${owner} derived a non-tree object for the controlled CV snapshot — no-write`,
        owner,
      );
    }
    const digest = createHash('sha256')
      .update(Buffer.from(canonicalStringify({ head, tree }), 'utf8'))
      .digest('hex');
    return {
      worktree: input.worktreeRef,
      head,
      tree,
      basis_diff_digest: digest,
      tree_source: `the live controlled snapshot of the lane worktree ${JSON.stringify(input.worktreeRef)}`,
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * The CV materialization's basis version: the SAME controlled snapshot as
 * `deriveControlledBasisVersion`, plus the interlock of the REQUIRED `diffRef`
 * product by CONTENT — applied to the recorded `head` tree on a SECOND isolated
 * temporary index it must reproduce the very same tree. Any deviation (missing /
 * escaping / non-regular / unreadable product, a product that is stale, forged
 * or incomplete — e.g. it omits an untracked file) is a typed no-write.
 *
 * (S93-G-T01 / PO-S93-C-01) A lane worktree HEAD that is not the recorded CV
 * head is also a typed no-write, but the diagnosis is NOT allowed to attribute
 * every version mismatch to "you froze the candidate early" (contracts.md §4.4
 * diagnosis honesty) — that decision lives in the ONE shared derivation above.
 *
 * The value is never caller-supplied and never read from the environment.
 */
function deriveBasisDiffDigest(
  eventKind: string,
  root: string | undefined,
  worktreeRef: string,
  head: string,
  diffRef: string,
  attemptCandidateRef: string,
): string {
  const worktreeAbs = resolveLaneWorktreeAbs(eventKind, root, worktreeRef);
  const patchBytes = readDiffRefProduct(eventKind, root as string, diffRef);
  const snapshot = deriveControlledBasisVersion({
    owner: eventKind,
    root,
    worktreeRef,
    head,
    attemptCandidateRef,
  });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-cv-basis-'));
  try {
    const patchIndex = path.join(tempDir, 'patch.index');
    const patchFile = path.join(tempDir, 'basis.patch');

    // Content interlock: the recorded diff product must reproduce THIS tree.
    fs.writeFileSync(patchFile, patchBytes);
    gitBasisCall(eventKind, worktreeAbs, ['read-tree', head], patchIndex);
    // `--allow-empty` only admits a product with NO hunks at all (a legally
    // unchanged controlled snapshot); it never loosens the tree comparison
    // below, so an empty product recorded against a CHANGED worktree still
    // fails closed (patch tree = head tree != derived tree).
    gitBasisCall(eventKind, worktreeAbs, ['apply', '--cached', '--allow-empty', patchFile], patchIndex, 'binding-mismatch');
    const patchTree = gitBasisCall(eventKind, worktreeAbs, ['write-tree'], patchIndex).trim();
    if (patchTree !== snapshot.tree) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} gitBasis.diffRef product ${JSON.stringify(diffRef)} reproduces expected tree ${patchTree} (the verifier-observed basis) but the current controlled CV snapshot tree is ${snapshot.tree} — expected tree ${patchTree} / actual tree ${snapshot.tree}: the recorded basis is not bound by content (a producer write landed after the verdict, e.g. late materialization), no-write`,
        eventKind,
      );
    }
    return snapshot.basis_diff_digest;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * The bound PO pointer set of ONE Slice (S62-E / code-verifier template §逐 PO
 * 反驳): read from the SAME digest-verified accepted Plan the JIT dispatch face
 * reads — the bounded accepted-Plan reader, never a second parser. The Slice's
 * Task set is the graph's own task set (the same identity rule the Task-start
 * family uses: `id.slice(0, id.lastIndexOf('-')) === sliceId`), and a PO is
 * bound by the Slice when its owner Task belongs to it. An accepted Plan of an
 * older generation — or a retained legacy binding without a verified plan read —
 * declares no PO entity at all, so the set is EMPTY and the pre-patch
 * acceptance is preserved byte for byte.
 */
function deriveSliceBoundPoIds(
  eventKind: string,
  root: string | undefined,
  acceptedBinding: { readonly accepted_plan_ref: string; readonly plan_digest?: string },
  generation: MesFactEnvelope,
  sliceId: string,
): readonly string[] {
  const acceptedPlanRef = acceptedBinding.accepted_plan_ref;
  const planDigest = acceptedBinding.plan_digest;
  const gitBasisHead = generation.git_basis?.head;
  if (typeof planDigest !== 'string' || !/^[0-9a-f]{64}$/.test(planDigest)) return [];
  if (typeof gitBasisHead !== 'string' || !/^[0-9a-f]{40}$/.test(gitBasisHead)) return [];
  if (!isNonEmptyString(root)) {
    materializeFail(
      'unreadable',
      `semantic event ${eventKind} requires the canonical project root to read the accepted Plan PO pointers — no-write`,
      eventKind,
    );
  }
  const readInput = {
    gitRoot: root as string,
    acceptedPlanRef,
    expectedPlanDigest: planDigest,
    gitBasisHead,
  };
  const sliceTasks = new Set(
    readAcceptedPlanExecutionGraph(readInput)
      .task_ids.filter((id) => id.slice(0, id.lastIndexOf('-')) === sliceId),
  );
  if (sliceTasks.size === 0) return [];
  return readAcceptedPlanProofEntities(readInput)
    .proof_obligations.filter((po) => sliceTasks.has(po.owner))
    .map((po) => po.po_id);
}

/** The submitted per-PO refutation block, checked against the same-source record declaration. */
function readSubmittedPoRefutations(eventKind: string, value: unknown): readonly CvPoRefutation[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} payload.po_refutations must be the closed per-PO refutation list of the Slice dispatch — no-write`,
      eventKind,
    );
  }
  return value.map((entry, index) => {
    try {
      return validateCvPoRefutation(entry);
    } catch (error) {
      materializeFail(
        'invalid-field',
        `semantic event ${eventKind} payload.po_refutations[${index}] does not satisfy the closed per-PO refutation declaration (${
          error instanceof Error ? error.message : String(error)
        }) — no-write`,
        eventKind,
      );
    }
  });
}

/**
 * The acceptance-side per-PO refutation closure (S62-E / E2E-77): when the
 * Slice dispatch binds PO pointers, the accepted CV result must carry ONE closed
 * `VERIFIED | FAILED` record per bound PO, in dispatch order, and the record
 * must agree with the obligation-level lists the result itself declares (the
 * SAME derivation the envelope family owns). The derived record — never the
 * submitter's copy — is what the durable result fact keeps. A dispatch that
 * binds no PO pointer keeps the pre-patch behaviour: no record is required, and
 * a submitted one is refused instead of being silently dropped.
 */
function assertCvPoRefutationClosure(
  eventKind: string,
  boundPoIds: readonly string[],
  submitted: readonly CvPoRefutation[] | undefined,
  validated: CvResultEnvelope,
): readonly CvPoRefutation[] | undefined {
  if (boundPoIds.length === 0) {
    if (submitted !== undefined) {
      materializeFail(
        'invalid-field',
        `semantic event ${eventKind} carries payload.po_refutations but the current accepted Plan binds no PO pointer for this Slice (legacy / unbound dispatch form) — no-write`,
        eventKind,
      );
    }
    return undefined;
  }
  if (submitted === undefined) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} requires payload.po_refutations with ONE closed VERIFIED | FAILED record per bound PO pointer (${boundPoIds.join(
        ', ',
      )}) — no-write`,
      eventKind,
    );
  }
  let derived: readonly CvPoRefutation[];
  try {
    derived = deriveCvPoRefutations({ po_ids: boundPoIds, cv_result: validated }).po_refutations;
  } catch (error) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} rejected the submitted CV result by the per-PO refutation closure (${
        error instanceof Error ? error.message : String(error)
      }) — no-write`,
      eventKind,
    );
  }
  if (submitted.length !== derived.length) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} payload.po_refutations carries ${submitted.length} record(s) for ${derived.length} bound PO pointer(s) — a missing, extra or repeated entry, no-write`,
      eventKind,
    );
  }
  const expectedStatus = new Map(derived.map((entry) => [entry.po_id, entry.status] as const));
  const seen = new Set<string>();
  for (const entry of submitted) {
    if (seen.has(entry.po_id)) {
      materializeFail(
        'invalid-field',
        `semantic event ${eventKind} payload.po_refutations records PO ${JSON.stringify(entry.po_id)} more than once — no-write`,
        eventKind,
      );
    }
    seen.add(entry.po_id);
    const expected = expectedStatus.get(entry.po_id);
    if (expected === undefined) {
      materializeFail(
        'invalid-field',
        `semantic event ${eventKind} payload.po_refutations references PO ${JSON.stringify(entry.po_id)} that the Slice dispatch does not bind (dead PO reference) — no-write`,
        eventKind,
      );
    }
    if (expected !== entry.status) {
      materializeFail(
        'invalid-field',
        `semantic event ${eventKind} payload.po_refutations records PO ${JSON.stringify(entry.po_id)} as ${
          entry.status
        } while the submitted obligation lists derive ${expected} — no-write`,
        eventKind,
      );
    }
  }
  if (!submitted.every((entry, index) => entry.po_id === derived[index]?.po_id)) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} payload.po_refutations must follow the dispatch PO order (${derived
        .map((entry) => entry.po_id)
        .join(', ')}) — no-write`,
      eventKind,
    );
  }
  return derived;
}

/**
 * The ONE mechanical Execute CV Result family handler.
 */
export const cvResultHandler: MesSemanticEventHandler = (event, context): MesSemanticEventMaterialization => {
  const eventKind = event.event_kind;
  const resultRaw = event.payload.result;
  const laneActionToken = payloadString(event, 'lane_action_token', eventKind);

  // Fail-fast closed-field rejections BEFORE full validation.
  const raw = isRecord(resultRaw) ? resultRaw : undefined;
  if (raw === undefined) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a CV result object — no-write`, eventKind);
  }
  if (raw.execution_mode !== 'NORMAL') {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} only materializes NORMAL CV Results (got ${JSON.stringify(raw.execution_mode)}) — MES_MAINTENANCE never writes MES, no-write`,
      eventKind,
    );
  }

  // Re-validate the submitted CV result through the existing seam. A receipt
  // that carries either removed legacy key is validated by the FROZEN old rule
  // (shape selects the rule); every other receipt goes through the current
  // public closed set. The frozen path is historical replay only — it may never
  // perform a first write (rejected below when the identity has no durable fact).
  const frozenLegacyReceipt = hasFrozenLegacyCvReceiptShape(raw);
  const validated = validateCvResultReceipt(resultRaw);
  if (validated.actionToken !== laneActionToken) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} submitted actionToken does not equal the current lane token — stale token, no-write（§4.3）`,
      eventKind,
    );
  }

  const stageId = validated.stage_id;
  const sliceId = validated.slice_id;
  const verdict = validated.verdict as CvVerdict;

  const cycle = context.replayCycle ?? resolveCurrentOpenCycle(eventKind, context.current, openCycleDurabilityOfContext(context), CV_TEXTS);
  const generation = resolveCurrentAcceptedGeneration(eventKind, context.current, stageId, cycle, CV_TEXTS);
  const acceptedBinding = generation.plan_binding;
  if (acceptedBinding === undefined || acceptedBinding.binding_stage !== 'accepted') {
    materializeFail('binding-mismatch', `semantic event ${eventKind} accepted generation ${JSON.stringify(generation.fact_id)} carries no accepted binding — no-write`, eventKind);
  }
  if (acceptedBinding.accepted_plan_ref !== validated.planRef) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} submitted planRef ${JSON.stringify(validated.planRef)} does not equal the current accepted Plan ${JSON.stringify(acceptedBinding.accepted_plan_ref)} — stale generation, no-write`,
      eventKind,
    );
  }
  // CV results are Slice-level verifications; a task-scoped CV claim fails closed.
  if (validated.verification_type !== 'initial' && validated.verification_type !== 'recheck') {
    materializeFail('invalid-field', `semantic event ${eventKind} CV result requires a closed verification_type — no-write`, eventKind);
  }


  // Per-PO refutation closure (S62-E / code-verifier template §逐 PO 反驳): the
  // bound PO pointer set is READ from the digest-verified accepted Plan (never
  // caller-supplied), and the accepted CV result must carry ONE closed
  // VERIFIED | FAILED record per bound PO. A dispatch that binds no PO pointer
  // (older-generation / legacy binding) keeps the pre-patch write byte for byte.
  const boundPoIds = deriveSliceBoundPoIds(
    eventKind,
    context.root,
    acceptedBinding as unknown as { readonly accepted_plan_ref: string; readonly plan_digest?: string },
    generation,
    sliceId,
  );
  const submittedPoRefutations = readSubmittedPoRefutations(eventKind, event.payload.po_refutations);
  const poRefutations = assertCvPoRefutationClosure(eventKind, boundPoIds, submittedPoRefutations, validated);
  // Authority: the accepted generation Git basis is the Plan TEXT provenance
  // basis only.  The live CV verifies the current Slice Work execution basis,
  // which may legally differ from the Plan text basis (PRD FR-006/FR-014,
  // Contracts §5.3, E2E-19).  Resolve the current Work first, then bind BOTH
  // caller surfaces to that durable execution identity instead of forcing A==B.
  const workTip = resolveCurrentWorkTip(
    eventKind,
    context.current,
    stageId,
    sliceId,
    acceptedBinding as unknown as MesPlanBinding & { accepted_plan_ref: string; plan_digest: string },
    CV_TEXTS,
  );
  const workId = workTip.work_id as string;

  // The lane token is caller-held/opaque, but lane.start embeds it in the
  // deterministic Work identity.  Comparing the two caller copies is not
  // enough: a stale token submitted consistently in both fields must still
  // fail against the CURRENT Work attempt.
  const expectedWorkTag = sourceIdentityDigest([
    stageId,
    sliceId,
    cycle,
    acceptedBinding.verification_result_ref,
    laneActionToken,
  ]);
  const expectedWorkId = `mes:work:${stageId}:${sliceId}:${expectedWorkTag}`;
  if (workId !== expectedWorkId) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} lane action token does not resolve to the current Work attempt (stale token / non-current lane, no-write; §5.3)`,
      eventKind,
    );
  }

  // (S93-G-T01 / PO-S93-C-01) The CURRENT attempt's canonical candidate ref is
  // DERIVED from the same Work identity the token check above just confirmed —
  // never read from the caller's `gitBasis.candidateRef`, which is legal for
  // any canonical-looking value (`HEAD`, `@`, `ORIG_HEAD`, a bare drift SHA …)
  // and therefore proves nothing. Only the derived ref, its commit chain and
  // the live lane state can confirm a reversed order.
  const attemptCandidateRef = canonicalCandidateRef(stageId, sliceId, expectedWorkTag);

  // Live CV basis relation owner: CV/event -> current Work.  The CV envelope
  // owns live HEAD + candidate/diff evidence; the semantic-event binding owns
  // the full mechanical execution tuple.  HEAD must agree with current Work,
  // and the event tuple must agree on head+branch+worktree.  Neither is
  // rewritten to the accepted Plan text basis.
  const workBasis = workTip.git_basis;
  const eventBasis = event.binding.git_basis;
  if (workBasis === undefined || (eventBasis !== undefined && (typeof eventBasis !== 'object' || eventBasis === null))) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} requires a live execution Git basis on the CV result, event binding and current Work — no-write (§5.3)`,
      eventKind,
    );
  }
  // (contracts.md §2.1.3 / E2E-97) the request-level version object may omit the
  // whole object or a resolvable member: those are resolved FROM the current
  // Work's durable basis, while every submitted member is passed through
  // untouched so the exact comparison below still refuses a wrong explicit value.
  // The CV envelope's own `gitBasis.head` (live) is never relaxed by this.
  const eventBasisRec = withResolvedRequestVersionMembers(eventBasis, workBasis);
  if (
    validated.gitBasis.head !== workBasis.head ||
    eventBasisRec.head !== workBasis.head ||
    eventBasisRec.branch !== workBasis.branch ||
    eventBasisRec.worktree !== workBasis.worktree
  ) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} live CV Git basis mismatch: CV result head and event binding.git_basis must match the current Work execution basis (Plan text basis is separate; no-write; §5.3)`,
      eventKind,
    );
  }

  // Deterministic, replay-stable durable identities from the semantic source:
  // the closed semantic tuple (pre-patch identity input) plus — for NEW facts —
  // the mechanically derived basis version, so the SAME HEAD with a different
  // controlled diff can never collide with an older fact.
  const semanticIdentityParts: readonly string[] = [
    stageId,
    sliceId,
    cycle,
    acceptedBinding.verification_result_ref,
    validated.actionToken,
    verdict,
    validated.verification_type,
  ];

  /** Replay (byte-stable) / typed conflict of ONE already-durable CV acceptance. */
  const replayOrConflict = (existingResult: MesFactEnvelope, identity: string): MesSemanticEventMaterialization => {
    const durableFactId = existingResult.fact_id;
    if (existingResult.result_payload_digest !== cvPayloadDigest(validated)) {
      materializeFail(
        'conflict',
        `semantic event ${eventKind} durable result ${JSON.stringify(durableFactId)} already exists with a different payload digest — same CV identity, different payload, no-write`,
        eventKind,
      );
    }
    const findingId = `mes:fact:finding:${stageId}:${sliceId}:${identity}`;
    const existingFindings = context.current.filter(
      (fact) => fact.fact_kind === 'finding' && fact.fact_id === findingId,
    );
    // Replay: re-materialize the identical facts (transaction dedups).
    const facts: MesFactEnvelope[] = [existingResult, ...existingFindings];
    if (existingFindings.length === 0 && verdict !== 'PASS') {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} durable result ${JSON.stringify(durableFactId)} exists but its required Finding is missing — inconsistent prior acceptance, no-write`,
        eventKind,
      );
    }
    return { facts };
  };

  // Resolution order is FIXED (PO-S21-D-02 / PO-S21-D-04, rev11e): derive THIS
  // basis FIRST, then look for a digest-bearing identity.
  //
  // A durable CV fact written by the pre-patch owner carries no basis field and
  // its identity is the bare semantic tuple; it holds NO reviewable basis
  // evidence (the durable `git_basis` closure is only head/branch/worktree, and
  // `gitBasis.diffRef` lives on the event side), so re-deriving today's tree can
  // never prove "the same historical basis". The historical tuple and a
  // basis-bound write are therefore DIFFERENT identities: the first basis-bound
  // write on that tuple appends EXACTLY ONE fact (the historical one stays
  // readable, byte-identical, never back-filled), and every later replay of the
  // same basis hits its digest-bearing identity and is idempotent. There is no
  // second write branch, so the append cannot repeat.
  // NEW facts carry the Runtime-derived basis version of the controlled change
  // snapshot; it enters the replay identity (never caller-supplied).
  const basisDiffDigest = deriveBasisDiffDigest(
    eventKind,
    context.root,
    workBasis.worktree,
    workBasis.head,
    validated.gitBasis.diffRef,
    attemptCandidateRef,
  );
  const identity = sourceIdentityDigest([...semanticIdentityParts, basisDiffDigest]);
  const resultFactId = `mes:fact:result:${stageId}:${sliceId}:${identity}`;

  // Same durable identity already materialized → idempotent replay (byte
  // stability) or typed conflict (different payload under the same identity).
  const existingResult = context.current.find(
    (fact) => fact.fact_kind === 'result' && fact.fact_id === resultFactId,
  );
  if (existingResult !== undefined) return replayOrConflict(existingResult, identity);
  // FROZEN historical replay is EXACTLY that: it can only reuse an already
  // durable, already accepted fact of this identity. A legacy-shaped receipt
  // whose identity has no durable CV Result is a typed no-write — the
  // compatibility branch can never become a first write, on an open or a
  // closed cycle (the closed cycle keeps its original exact-replay refusal).
  if (frozenLegacyReceipt) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} legacy-shaped CV receipt carries the removed recheck fields but no already-accepted durable CV Result exists for its resolved identity (${JSON.stringify(resultFactId)}) — historical replay only, no first write, no-write`,
      eventKind,
    );
  }
  const resultRef = `mes:result:${stageId}:${sliceId}:${identity}`;

  const gitBasis = workBasis;
  const planBinding = acceptedBinding as unknown as MesPlanBinding;
  const payloadDigest = cvPayloadDigest(validated);

  const resultFact: MesFactEnvelope = {
    schema_version: 2,
    fact_id: resultFactId,
    fact_kind: 'result',
    created_by: 'brain',
    authority_refs: [...event.binding.authority_refs],
    scope: { stage_id: stageId, slice_id: sliceId },
    work_id: workId,
    result_ref: resultRef,
    plan_binding: planBinding,
    git_basis: gitBasis,
    result_id: `cv-${identity}`,
    result_payload_digest: payloadDigest,
    basis_diff_digest: basisDiffDigest,
    ...(poRefutations === undefined
      ? {}
      : { po_refutations: poRefutations.map((entry) => ({ po_id: entry.po_id, status: entry.status })) }),
  } as MesFactEnvelope;

  const facts: MesFactEnvelope[] = [resultFact];

  // FINDINGS / BLOCKED → required Finding fact(s) bound to this result
  // (Brain arbitration is a SEPARATE later event, never here).
  if (verdict !== 'PASS') {
    if (validated.claimed_route_code === null || typeof validated.claimed_route_code !== 'string') {
      materializeFail(
        'invalid-field',
        `semantic event ${eventKind} CV verdict ${JSON.stringify(verdict)} requires a non-null claimed_route_code (verifier evidence only) — no-write`,
        eventKind,
      );
    }
    const findingFact: MesFactEnvelope = {
      schema_version: 2,
      fact_id: `mes:fact:finding:${stageId}:${sliceId}:${identity}`,
      fact_kind: 'finding',
      created_by: 'brain',
      authority_refs: [...event.binding.authority_refs],
      scope: { stage_id: stageId, slice_id: sliceId },
      work_id: workId,
      plan_binding: planBinding,
      git_basis: gitBasis,
      verifier_verdict: verdict,
      claimed_route_code: validated.claimed_route_code,
      finding_evidence_refs: [resultRef],
    } as MesFactEnvelope;
    facts.push(findingFact);
  }

  return { facts };
};

/**
 * The ONE mechanical catalog entry of the Execute CV Result family.
 */
export const CV_RESULT_ENTRY: MesSemanticEventCatalogEntry = {
  event_kind: CV_RESULT_EVENT_KIND,
  caller_fields: ['result', 'lane_action_token', 'po_refutations'],
  required_caller_fields: ['result', 'lane_action_token'],
  runtime_derived_fields: [
    'fact_id',
    'result_ref',
    'result_payload_digest',
    'basis_diff_digest',
    'result_id',
    'work_id',
    'plan_binding',
    'finding_fact',
    'finding_refs',
    'delivery_cycle_id',
    'generation',
    'work_tip',
  ],
  durable_outputs: [
    { fact_kind: 'result', mutability: 'immutable' },
    { fact_kind: 'finding', mutability: 'immutable' },
  ],
  reused_oracles: [
    'validateCvResult',
    'resolvePlanAcceptanceGenerationTips',
    'isCycleBearingPlanAcceptanceGeneration',
    'resolveWorkLineageTips',
    'workLineageKeyOf',
  ],
  forbidden_caller_fields: [
    'fact_id',
    'result_ref',
    'result_payload_digest',
    'basis_diff_digest',
    'result_id',
    'work_id',
    'finding_fact',
    'plan_binding',
    'delivery_cycle_id',
    'generation',
    'work_tip',
    'verifier_role',
    'accepted_plan_ref',
    'accepted_plan_digest',
    'graph_digest',
    'thin_plan_ref',
  ],
  failure_codes: ['invalid-field', 'binding-mismatch', 'conflict', 'invalid-derived-fact', 'unreadable'],
  replay_identity: ['stage_id', 'slice_id', 'delivery_cycle_id', 'verification_result_ref', 'action_token', 'verdict', 'verification_type', 'basis_diff_digest'],
  canonicalization: [
    'result_ref / result fact_id / finding fact_id = sha256(canonicalStringify(replay_identity)) prefixes (no timestamps, no snapshot digest, no insertion order)',
    'submitted resultRef is never consumed for the durable identity nor the payload digest — the envelope field is an OPTIONAL claimant omitted on the first legal NORMAL submission (durable result_ref is derived from the replay tuple; the digest definition is unchanged from the pre-patch owner, so old submissions carrying resultRef replay byte-identically against unmodified snapshots; different-semantic-payload conflict rule unchanged)',
    'result_payload_digest = S03-A-T01 canonical digest over the validated CV semantic payload',
    'basis_diff_digest (NEW facts only) = sha256(canonicalStringify({head, tree})) where tree = the controlled snapshot of the lane worktree on an isolated temporary index (GIT_INDEX_FILE: read-tree <head> + add -A + write-tree — untracked/added, modified, deleted and mode-changed paths all covered, .gitignore respected, real index/worktree/ref untouched); it enters the replay identity, and the REQUIRED gitBasis.diffRef product is interlocked by CONTENT (applied to the recorded head tree on a SECOND isolated index it must reproduce the same tree; missing / escaping / non-regular / stale / forged / incomplete ⇒ typed no-write, with the diagnostic naming BOTH the expected product-reproduced tree and the actual derived tree). Caller-supplied values are never adopted',
    'resolution order is fixed: derive THIS basis first, then match the digest-bearing identity (idempotent replay / typed conflict); a durable fact lacking basis_diff_digest holds no reviewable basis evidence (durable git_basis closure = head/branch/worktree; diffRef is event-side), so its bare tuple is NOT the same identity as a basis-bound write — the FIRST basis-bound write on that tuple appends EXACTLY ONE fact (the historical fact keeps its bytes and identity, never back-filled, never re-derived), and later replays of that basis are idempotent on the digest identity (there is no second write branch, so the append cannot repeat); derivation failure (product missing/escaping/unreadable/tree mismatch, worktree unavailable, HEAD mismatch) is a typed no-write and mints no identity',
    'result_id = cv-<identity> (durable replay key, never caller-supplied)',
    'accepted Plan binding verified against the current accepted generation; live CV/result Git basis verified against the current Work execution basis (Plan text basis may differ)',
    'FINDINGS/BLOCKED require a non-null verifier claim; Brain arbitration is a separate later event (never here)',
    'po_refutations is a CALLER-OWNED claimant only: when the Slice dispatch binds PO pointers (read from the digest-verified accepted Plan through the bounded accepted-Plan reader), ONE closed VERIFIED | FAILED record per bound PO is REQUIRED in dispatch order, the record is re-derived from the dispatch PO set plus the result obligation-level lists through deriveCvPoRefutations, a missing / extra / repeated / dead / status-contradicting entry is a typed no-write, and the DURABLE result fact keeps the Runtime-derived record (never the submitter copy); a dispatch that binds no PO pointer (older-generation / retained legacy binding) requires no record, rejects a submitted one, and writes the byte-identical pre-patch fact',
  ],
  // The `po_refutations` VALUE declaration link (contracts §1.1 嵌套闭集条款
  // ①③ / PO-S100-D-01): the shape query renders the record members and the
  // closed `VERIFIED | FAILED` status set from the SAME
  // `CV_PO_REFUTATION_SCHEMA` declaration the envelope construct/validate entry
  // executes, and the claimant's presence stays owner-decided (never a static
  // verdict). No second field list and no second enum enters this entry.
  payload_field_declarations: [CV_PO_REFUTATIONS_PAYLOAD_DECLARATION],
};
