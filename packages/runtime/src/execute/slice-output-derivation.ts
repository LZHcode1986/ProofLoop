/**
 * Slice-output Runtime derivation (S62-D-T01 / PO-S62-D-01 / PO-S62-D-02 /
 * PO-S62-D-03; `.agents/contracts/brain/automation/commit-boundary.md`).
 *
 * `proofloop boundary close --boundary-type slice-output` must never decide a
 * durable identity from a caller-supplied value:
 *
 *  - the attempt-scoped candidate identity (`proofloop-<stage>-<slice>-<tag>`)
 *    is DERIVED from the current durable lane Work fact
 *    (`mes:work:<stage>:<slice>:<tag>`), the SAME identity
 *    `execute.git_candidate` derives; a relayed `attempt_scope` is only
 *    reconciled against it and a mismatch is a typed no-write BEFORE any Git
 *    write (the S62-C incident: a fabricated `attempt_scope` produced a
 *    candidate ref that the later `execute.git_candidate` could never name);
 *  - the committable module scope is DERIVED from the accepted Plan's per-Task
 *    `execution_scope` of this Slice: a dirty path outside the Slice module
 *    scope is a typed refusal, a path inside the Slice scope but outside the
 *    declared Work Packet scope stays uncommitted and is recorded
 *    (`dirty_after`) — the two-level out-of-scope disposition.
 *
 * Compatibility (PO-S62-D-03 "老 Slice 兼容"): the derivation only ever
 * constrains a lane that IS durably identifiable —
 *  - no MES fact set / no durable Work for this (stage, slice): historical
 *    Slice lanes and pure-Git fixtures keep the original behavior verbatim;
 *  - a durable lane Work whose id carries no 64-hex attempt tag (legacy plain
 *    identity) keeps the original behavior and REFUSES a relayed attempt tag;
 *  - an accepted Plan binding without `plan_digest`, or a Plan whose Tasks of
 *    this Slice declare no `execution_scope` (old generation Plan), keeps the
 *    declared-scope behavior — no Plan byte, digest or history is ever
 *    rewritten or re-computed here;
 *  - SEVERAL accepted generations of ONE lane (the Plan was revised while the
 *    lane ran) are NOT an ambiguous lane identity: a Work attempt is
 *    generation-scoped (`.agents/contracts/brain/automation/execution.md#/entities/work-attempt-currentness`),
 *    so the previous generation's attempt keeps its own lineage and remains its
 *    tip. The current attempt is the ONE candidate whose durable
 *    `plan_binding.plan_digest` IS the digest of the accepted Plan blob in force
 *    at the current accepted generation's OWN Git basis — a content identity,
 *    never the project HEAD (which may carry an unaccepted Plan draft), commit
 *    recency, fact order or a caller hint. Zero / several matches stay typed
 *    no-writes.
 *
 * This module writes nothing and owns no second identity rule: the candidate
 * ref name, the attempt tag grammar and the tag extraction all come from their
 * existing single owners (`git-boundary.canonicalCandidateRef`,
 * `ATTEMPT_SCOPE_RE`, `execute/integration-state.attemptScopeOfWorkId`).
 */
import {
  ATTEMPT_SCOPE_RE,
  GitBoundaryError,
  pathWithin,
} from '../git-boundary';
import { observeGitWorktreeIdentity, resolveExactGitToplevel } from '../git-source';
import {
  isCanonicalRootRelativeRef,
  resolveCurrentAcceptedGeneration,
  resolvePlanAcceptanceGenerationTips,
  resolveWorkLineageTips,
  acceptedGenerationBindingMatches,
  workLineageKeyForAcceptedGeneration,
  workLineageKeyOf,
} from '../mes/binding';
import { readAcceptedPlanExecutionScopes } from '../mes/accepted-plan-reader';
import { MesMaterializationError } from '../mes/materialization-error';
import { createMesSnapshotStore } from '../mes/store';
import type { MesFactEnvelope } from '../mes/types';
import { attemptScopeOfWorkId } from './integration-state';
// (S100-D-T02 / PO-S100-D-02) The pre-freeze durable CV PASS precheck consumes
// the SAME owners `execute.git_candidate` already consumes: the shared Current
// Operational Basis selection, the ONE CV basis reader and the ONE controlled
// basis derivation (the CV write side). No second resolver is introduced.
import { cvRoundIsDurablyAdjudicated, readCvBasis } from './cv-result';
// (保留义务 / retention precheck) The pre-freeze retention check consumes the ONE
// effective-outcome owner, the ONE Git exact-blob reader, the ONE accepted-Plan
// generation relation and the ONE produced-path worktree observation. It adds no
// resolver, no second currentness and no second path state machine.
import {
  resolveEffectiveOutcomes,
  resolvePlanSuccession,
  type TaskEffectiveStatus,
} from './effective-outcome';
import { observeProducedPathInWorktree, resolveActualWorktreeRoot } from './successor-barrier';
import { readGitBlobAtCommit } from '../git-source';
import { deriveControlledBasisVersion } from '../mes/semantic-event-cv';
import { selectCurrentOperationalFacts } from '../mes/status';

/** One Task's declared module scope inside the accepted Plan's Slice. */
export interface SliceOutputTaskScope {
  readonly code_paths: readonly string[];
  readonly test_paths: readonly string[];
}

/** The accepted Plan's module scope for ONE Slice (derived, never caller-declared). */
export interface SliceOutputPlanScope {
  readonly accepted_plan_ref: string;
  readonly accepted_plan_digest: string;
  /**
   * The Git basis the accepted Plan TEXT was read at — A, the accepted
   * generation's own basis. It is deliberately NOT the lane execution basis B
   * (`laneWork.git_basis.head`): A≠B is legal, and the lane tree / CV read set
   * keep using B.
   */
  readonly git_basis_head: string;
  /** Union of the Slice's per-Task `code_paths` + `test_paths` (sorted, unique). */
  readonly slice_roots: readonly string[];
  /** Per-Task module scope of this Slice — the level-1 attribution evidence. */
  readonly task_scopes: Readonly<Record<string, SliceOutputTaskScope>>;
}

/** Runtime-derived slice-output facts. Absent members mean "original behavior". */
export interface SliceOutputDerivation {
  /** The derived attempt-scoped Work identity tag (undefined ⇒ legacy plain). */
  readonly attempt_scope?: string;
  /** The accepted Plan's module scope for this Slice (undefined ⇒ no Plan scope). */
  readonly plan_scope?: SliceOutputPlanScope;
  /**
   * The durable lane Work identity this lane resolves to (S100-D-T02): present
   * exactly when the lane IS durably identifiable (scoped or legacy plain
   * attempt), absent for a historical / pure-Git lane. The public adapter arms
   * the pre-freeze durable CV PASS precheck from THIS same resolution — never a
   * second lane-Work lookup.
   */
  readonly lane_work_id?: string;
}

export interface SliceOutputDerivationInput {
  /** Canonical Project Root — the owner of the durable MES relation. */
  readonly projectRoot: string;
  /** The mechanical transaction root (this Slice's lane worktree). */
  readonly gitRoot: string;
  readonly stage: string;
  readonly slice: string;
  /** Root-relative lane identity the boundary actually targets. */
  readonly lane_worktree: string;
  /** Caller-relayed value; reconciled, NEVER trusted and never used as the identity. */
  readonly attempt_scope?: string;
  /** Declared Work Packet scope (`paths`); reconciled against the Plan module scope. */
  readonly declared_paths?: readonly string[];
  /**
   * The SAME current read set the status projection consumes (durable facts plus
   * the exact-ref Evidence views), handed in by the read-set owner
   * (`cli/proofloop.ts#readStatusClosureInput`) — never composed here (Rule B).
   * It is used for exactly one thing: resolving the accepted generation's OWN
   * text basis A from the current `plan_acceptance` relation. Absent ⇒ basis A is
   * unprovable, so a durable lane fails closed instead of judging the Plan bytes
   * at the lane execution basis B.
   */
  readonly current_facts?: () => readonly MesFactEnvelope[];
}

function derivationFail(
  code: 'BOUNDARY.REQUEST_INVALID' | 'BOUNDARY.SCOPE_VIOLATION' | 'BOUNDARY.CV_PASS_REQUIRED',
  message: string,
): never {
  throw new GitBoundaryError(code, message);
}

/**
 * The canonical Project Root that owns the durable MES relation — the ONLY
 * legal `projectRoot` of this derivation.
 *
 * A mis-pointed owner (a lane's linked worktree, a subdirectory, a non-Git
 * directory) is a TYPED refusal, never a silent fallback to "no durable Work"
 * and therefore never a silent fallback to the legacy `paths`-required shape:
 * silent degradation would disguise a LOST derivation as an OLD behavior.
 */
function requireCanonicalProjectRoot(projectRoot: string): string {
  let canonicalRoot: string;
  try {
    canonicalRoot = resolveExactGitToplevel(projectRoot);
  } catch (error) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output cannot resolve the canonical Project Root (the owner of the durable MES relation) from ${JSON.stringify(
        projectRoot,
      )}: ${error instanceof Error ? error.message : String(error)} — a Project Root that cannot be resolved is never treated as "no durable lane identity", no-write`,
    );
  }
  // Tri-state identity: only a PROVEN main root may own the durable relation.
  const identity = observeGitWorktreeIdentity(canonicalRoot);
  if (identity === 'unknown') {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output cannot confirm the identity of the Project Root ${JSON.stringify(
        canonicalRoot,
      )} (the Git worktree identity probe failed) — an unverifiable owner is never treated as the canonical main root, no-write`,
    );
  }
  if (identity === 'linked') {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output was given the linked worktree ${JSON.stringify(
        canonicalRoot,
      )} as the Project Root; the durable MES relation is owned by the canonical (main) Project Root — a lane worktree never stands in for it, no-write`,
    );
  }
  return canonicalRoot;
}

/**
 * Is this candidate's accepted generation the accepted Plan TEXT in force at
 * the canonical Project Root? Answered by the ONE accepted-Plan owner
 * (`accepted-plan-reader.readAcceptedPlanExecutionScopes`: exact blob at a Git
 * basis, ONE digest verification, ONE grammar parse) — this module never reads,
 * parses or digests a Plan byte itself.
 *
 * A `binding-mismatch` is the owner's own "the blob at this basis is not the
 * digest you declare" verdict, i.e. NOT a match. Every other failure class stays
 * a typed no-write: an unreadable / malformed Plan blob is never silently
 * treated as "not current".
 */
function acceptedPlanTextIsCurrent(
  canonicalRoot: string,
  acceptedPlanRef: string,
  gitBasisHead: string,
  planDigest: string,
): boolean {
  try {
    readAcceptedPlanExecutionScopes({
      gitRoot: canonicalRoot,
      acceptedPlanRef,
      expectedPlanDigest: planDigest,
      gitBasisHead,
    });
    return true;
  } catch (error) {
    if (error instanceof MesMaterializationError && error.code === 'binding-mismatch') return false;
    throw error;
  }
}

/**
 * Disambiguate SEVERAL current lane Work tips of one (stage, slice).
 *
 * A Work attempt is generation-scoped: `workLineageKeyOf` includes the accepted
 * generation's `verification_result_ref`, so a Plan revision during Execute
 * (revision → new accepted generation → a fresh `execute.lane.start`) mints an
 * attempt in a NEW lineage, while the previous generation's attempt keeps its
 * own lineage and stays that lineage's tip forever: no event retires a Work
 * attempt before the Stage's working set exits, and `execute.lane.start` only
 * ever supersedes inside ONE lineage key. Several generation tips for one lane
 * are therefore the LEGAL shape of "the Plan was revised while the lane was
 * running" (`.agents/contracts/brain/automation/execution.md#/entities/work-attempt-currentness`:
 * an old Work attempt is real and readable but is never "the identity of a
 * current new commit"), never an ambiguity the caller resolves.
 *
 * Currentness is decided by the CURRENT accepted generation's exact Plan text
 * identity: the unique tip of the (stage, delivery cycle) `plan_acceptance`
 * succession chain is resolved through the ONE accepted-generation owner, and
 * its accepted Plan blob is read and digest-verified at that generation's OWN
 * Git basis A — never at the canonical Project Root's HEAD. The project HEAD may
 * legally carry a LATER, UNACCEPTED Plan draft; that draft is not the accepted
 * text in force and can never shadow the accepted generation. The ONE lane Work
 * tip whose durable `plan_binding` matches the current accepted generation's
 * exact verified identity — accepted Plan ref, digest, cycle AND
 * `verification_result_ref` — is the current generation's attempt. Two
 * accepted generations carrying the SAME Plan bytes (same digest) are
 * distinguished by their independent `verification_result_ref`, never by the
 * digest alone; no Git recency, no commit ordering, no fact-array order, no
 * caller-supplied attempt identity.
 *
 * Fail-closed shape:
 *  - exactly one match ⇒ that tip;
 *  - zero matches (the lane was never started under the verified generation
 *    now in force, or a revision is in flight) ⇒ typed no-write, never a
 *    silent fallback to the legacy caller-declared shape;
 *  - two or more matches (ambiguous attempts inside ONE verified generation) ⇒
 *    still an ambiguous lane Work identity, typed no-write — the single-tip
 *    judgement inside ONE generation is never relaxed.
 */
function resolveGenerationScopedLaneTip(
  canonicalRoot: string,
  laneTips: readonly MesFactEnvelope[],
  stageId: string,
  sliceId: string,
  readCurrentFacts: (() => readonly MesFactEnvelope[]) | undefined,
): MesFactEnvelope {
  const laneLabel = `stage ${JSON.stringify(stageId)} slice ${JSON.stringify(sliceId)}`;
  const acceptedPlanRefs = new Set<string>();
  const laneCycles = new Set<string>();
  for (const tip of laneTips) {
    const binding = tip.plan_binding;
    const ref = binding?.accepted_plan_ref;
    if (typeof ref !== 'string' || ref.length === 0) {
      derivationFail(
        'BOUNDARY.REQUEST_INVALID',
        `slice-output finds ${laneTips.length} current Work attempts for ${laneLabel} and one of them (${JSON.stringify(
          String(tip.work_id),
        )}) names no accepted Plan — the accepted Plan text identity of the lane is not addressable, no-write`,
      );
    }
    acceptedPlanRefs.add(ref);
    const cycle = binding?.delivery_cycle_id;
    if (typeof cycle !== 'string' || cycle.length === 0) {
      derivationFail(
        'BOUNDARY.REQUEST_INVALID',
        `slice-output finds ${laneTips.length} current Work attempts for ${laneLabel} and one of them (${JSON.stringify(
          String(tip.work_id),
        )}) names no delivery cycle — the accepted generation relation of the lane is not addressable, no-write`,
      );
    }
    laneCycles.add(cycle);
  }
  if (acceptedPlanRefs.size !== 1) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output finds ${laneTips.length} current Work attempts for ${laneLabel} naming ${acceptedPlanRefs.size} accepted Plan refs (${[
        ...acceptedPlanRefs,
      ].join(', ')}) — the accepted Plan text identity of the lane is ambiguous, no-write`,
    );
  }
  if (laneCycles.size !== 1) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output finds ${laneTips.length} current Work attempts for ${laneLabel} naming ${laneCycles.size} delivery cycles (${[
        ...laneCycles,
      ].join(', ')}) — the lane generation cohort is ambiguous, no-write`,
    );
  }
  const acceptedPlanRef = [...acceptedPlanRefs][0];
  const laneCycle = [...laneCycles][0];
  // The accepted Plan text in force is the CURRENT accepted generation's own
  // binding — never a value guessed from the project HEAD. Without the same
  // status read set the projection consumes, A is unprovable: fail closed
  // instead of reinstating the HEAD-based judgement this fix removes.
  if (readCurrentFacts === undefined) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output finds ${laneTips.length} current Work attempts for ${laneLabel} and cannot resolve the current accepted Plan generation — the current status read set was not supplied, so the accepted Plan text in force is unprovable, no-write`,
    );
  }
  let facts: readonly MesFactEnvelope[];
  try {
    facts = readCurrentFacts();
  } catch (error) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output cannot read the current accepted generation relation of ${laneLabel}: ${
        error instanceof Error ? error.message : String(error)
      } — the accepted Plan text in force is unprovable, no-write`,
    );
  }
  let generation: MesFactEnvelope;
  try {
    generation = resolveCurrentAcceptedGeneration('slice-output', facts, stageId, laneCycle);
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      derivationFail(
        'BOUNDARY.REQUEST_INVALID',
        `slice-output cannot resolve the current accepted Plan generation of ${laneLabel} (cycle ${JSON.stringify(
          laneCycle,
        )}): ${error.message} — the accepted Plan text basis is unprovable, no-write`,
      );
    }
    throw error;
  }
  const generationBinding = generation.plan_binding;
  const acceptedBinding =
    generationBinding?.binding_stage === 'accepted' ? generationBinding : undefined;
  const acceptedDigest = acceptedBinding?.plan_digest;
  const generationRef = acceptedBinding?.accepted_plan_ref;
  const acceptedVerificationRef = acceptedBinding?.verification_result_ref;
  if (
    acceptedBinding === undefined ||
    typeof acceptedDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(acceptedDigest) ||
    typeof generationRef !== 'string' ||
    generationRef.length === 0 ||
    typeof acceptedVerificationRef !== 'string' ||
    acceptedVerificationRef.length === 0
  ) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output current accepted generation ${JSON.stringify(
        String(generation.fact_id),
      )} of ${laneLabel} carries no exact accepted Plan ref + 64-hex digest + verification_result_ref — the verified generation identity in force is not addressable, no-write`,
    );
  }
  if (generationRef !== acceptedPlanRef) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output current accepted generation ${JSON.stringify(
        String(generation.fact_id),
      )} of ${laneLabel} names accepted Plan ${JSON.stringify(
        generationRef,
      )} but the current Work attempts name ${JSON.stringify(
        acceptedPlanRef,
      )} — the lane's accepted Plan text identity is inconsistent, no-write`,
    );
  }
  const gitBasisHead = generation.git_basis?.head;
  if (typeof gitBasisHead !== 'string' || !/^[0-9a-f]{40}$/.test(gitBasisHead)) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output current accepted generation ${JSON.stringify(
        String(generation.fact_id),
      )} of ${laneLabel} carries no canonical Git basis — its accepted Plan text has no read basis, no-write`,
    );
  }
  let acceptedTextIsCurrent: boolean;
  try {
    acceptedTextIsCurrent = acceptedPlanTextIsCurrent(
      canonicalRoot,
      generationRef,
      gitBasisHead,
      acceptedDigest,
    );
  } catch (error) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output cannot read the accepted Plan text of ${JSON.stringify(
        generationRef,
      )} at the current accepted generation's own basis ${gitBasisHead}: ${
        error instanceof Error ? error.message : String(error)
      } — no-write`,
    );
  }
  if (!acceptedTextIsCurrent) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output current accepted generation ${JSON.stringify(
        String(generation.fact_id),
      )} of ${laneLabel} names Plan digest ${JSON.stringify(
        acceptedDigest,
      )} which the blob at its own basis ${gitBasisHead} does not carry — the accepted Plan text in force is not exact, no-write`,
    );
  }
  // Every lane Work tip's durable generation identity must name SOME accepted
  // generation of this (stage, cycle): accepted Plan ref, digest, cycle AND
  // the exact verification_result_ref. The digest alone is only content
  // identity (same-content generations share it), so a tip whose exact
  // identity names no accepted generation is an orphan Work of a non-accepted
  // binding: selecting another generation's Work instead would let an old
  // generation win for a lane whose current Work was never accepted. Fail
  // closed before any generation match.
  const acceptedGenerations: MesFactEnvelope[] = [];
  for (const fact of facts) {
    if (fact.fact_kind !== 'plan_acceptance') continue;
    if (fact.scope?.stage_id !== stageId) continue;
    const binding = fact.plan_binding;
    if (binding?.binding_stage !== 'accepted') continue;
    if (binding.delivery_cycle_id !== laneCycle) continue;
    if (typeof binding.plan_digest === 'string' && /^[0-9a-f]{64}$/.test(binding.plan_digest)) {
      acceptedGenerations.push(fact);
    }
  }
  const unacceptedTips: string[] = [];
  for (const tip of laneTips) {
    const digest = tip.plan_binding?.plan_digest;
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) continue;
    const matchesAccepted = acceptedGenerations.some((acceptedGeneration) =>
      acceptedGenerationBindingMatches(tip.plan_binding, acceptedGeneration.plan_binding),
    );
    if (!matchesAccepted) unacceptedTips.push(String(tip.work_id));
  }
  if (unacceptedTips.length > 0) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output finds ${unacceptedTips.length} current Work attempt(s) for ${laneLabel} binding a Plan generation identity that is not an accepted generation of the lane (${unacceptedTips
        .map((workId) => JSON.stringify(workId))
        .join(', ')}) — the lane must be started under the current accepted generation, no-write`,
    );
  }
  const generationLineageKey = workLineageKeyForAcceptedGeneration(stageId, sliceId, acceptedBinding);
  const currentTips: MesFactEnvelope[] = [];
  const unidentifiable: string[] = [];
  for (const tip of laneTips) {
    const digest = tip.plan_binding?.plan_digest;
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
      // An old-generation binding without a durable Plan digest has NO accepted
      // Plan text identity, so it can never be proven to be the current one.
      unidentifiable.push(String(tip.work_id));
      continue;
    }
    // Current generation = the SAME Work lineage key (stage, slice, cycle,
    // verification_result_ref) AND exact generation binding agreement. Both
    // are needed: the lineage key alone would ignore a divergent digest/ref.
    if (
      acceptedGenerationBindingMatches(tip.plan_binding, acceptedBinding) &&
      workLineageKeyOf(tip) === generationLineageKey
    ) {
      currentTips.push(tip);
    }
  }
  const currentWorkIds = [...new Set(currentTips.map((tip) => String(tip.work_id)))];
  if (currentWorkIds.length === 0) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output finds no current Work attempt for ${laneLabel} whose accepted Plan text is the accepted Plan in force (${JSON.stringify(
        acceptedPlanRef,
      )} digest ${JSON.stringify(acceptedDigest)} at its own basis ${gitBasisHead}) among ${
        laneTips.length
      } current Work attempt(s) (${laneTips
        .map((tip) => JSON.stringify(String(tip.work_id)))
        .join(', ')})${unidentifiable.length > 0 ? `; ${unidentifiable.length} of them carry no durable Plan digest` : ''} — the lane must be started under the current accepted generation, no-write`,
    );
  }
  if (currentWorkIds.length !== 1) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output finds ${currentWorkIds.length} current Work attempts for ${laneLabel} carrying the accepted Plan text in force (${currentWorkIds.join(
        ', ',
      )}) — an ambiguous lane Work identity is never resolved by the caller, no-write`,
    );
  }
  return currentTips[0];
}

/**
 * Read the durable MES relation of the canonical Project Root. An unreadable MES
 * is NEVER "no durable identity": reading it as absent would silently reinstate
 * the caller-decided identity this seam removes.
 */
function readDurableFacts(projectRoot: string): readonly MesFactEnvelope[] {
  try {
    return createMesSnapshotStore(projectRoot).read();
  } catch (error) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output cannot read the durable lane Work identity from ${projectRoot}: ${
        error instanceof Error ? error.message : String(error)
      } — an unreadable MES relation is never treated as "no lane identity", no-write`,
    );
  }
}

/** The current durable lane Work fact of (stage, slice), or undefined when none is durable. */
function resolveLaneWork(
  facts: readonly MesFactEnvelope[],
  projectRoot: string,
  stageId: string,
  sliceId: string,
  readCurrentFacts: (() => readonly MesFactEnvelope[]) | undefined,
): MesFactEnvelope | undefined {
  const workFacts = facts.filter((fact) => fact.fact_kind === 'work');
  if (workFacts.length === 0) return undefined;
  const tips = resolveWorkLineageTips(facts);
  if (!tips.ok) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output cannot resolve the current Work lineage tips of the durable relation: ${tips.error} — no-write`,
    );
  }
  const laneTips = tips.tips.filter(
    (fact) =>
      fact.fact_kind === 'work' &&
      fact.scope?.stage_id === stageId &&
      fact.scope?.slice_id === sliceId,
  );
  if (laneTips.length === 0) return undefined;
  const workIds = [...new Set(laneTips.map((fact) => String(fact.work_id)))];
  // A single legacy accepted Plan binding WITHOUT a durable Plan digest has no
  // generation identity: the original declared-scope behavior stays verbatim
  // (PO-S62-D-03). Every complete binding (with a durable digest) is still
  // judged against the CURRENT accepted generation below — a lone old-generation
  // Work is never borrowed for the generation in force.
  if (workIds.length === 1) {
    const only = laneTips[0];
    const binding = only.plan_binding;
    const digest = binding?.plan_digest;
    if (typeof digest !== 'string') return only;
    const cycle =
      binding?.binding_stage === 'accepted' && typeof binding.delivery_cycle_id === 'string'
        ? binding.delivery_cycle_id
        : undefined;
    if (readCurrentFacts === undefined || cycle === undefined) return only;
    let facts: readonly MesFactEnvelope[] | undefined;
    try {
      facts = readCurrentFacts();
    } catch {
      facts = undefined;
    }
    if (facts === undefined) return only;
    const hasAcceptedGenerationRelation = facts.some(
      (fact) =>
        fact.fact_kind === 'plan_acceptance' &&
        fact.scope?.stage_id === stageId &&
        fact.plan_binding?.binding_stage === 'accepted' &&
        fact.plan_binding.delivery_cycle_id === cycle &&
        typeof fact.plan_binding.plan_digest === 'string' &&
        /^[0-9a-f]{64}$/.test(fact.plan_binding.plan_digest),
    );
    if (!hasAcceptedGenerationRelation) return only;
  }
  // Disambiguated ONLY by the verified accepted generation identity in force —
  // never by the caller, never by order / Git recency / Plan digest alone / a
  // second pointer.
  return resolveGenerationScopedLaneTip(projectRoot, laneTips, stageId, sliceId, readCurrentFacts);
}

/** The accepted Plan's module scope for ONE Slice, digest-verified from the lane Git basis. */
/**
 * The accepted GENERATION's own text basis **A** (S100-D-T02 / PO-S100-D-02).
 *
 * The `plan_acceptance` relation owns "which bytes are the accepted Plan"; its
 * `git_basis.head` is the exact commit those bytes are readable at. The lane
 * Work's `git_basis.head` is the lane EXECUTION basis **B** — a different,
 * independently legal basis. Reading the Plan blob at B would compare the
 * historical text against the current generation digest, which is a defect, not
 * a mismatch of the durable relation.
 *
 * The read set is the SAME one the status projection consumes (handed in by the
 * read-set owner); this module never composes it and never adds a second parser.
 * `undefined` ⇒ A is unprovable here and the Plan bytes are NOT judged at all.
 */
function resolveAcceptedGenerationTextBasis(
  input: SliceOutputDerivationInput,
  laneWork: MesFactEnvelope,
): string | undefined {
  const facts = input.current_facts?.();
  if (facts === undefined) return undefined;
  const tips = resolvePlanAcceptanceGenerationTips(facts);
  if (!tips.ok) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output cannot read the accepted generation relation from the current read set (${tips.error}) — the accepted Plan text basis is unprovable, no-write`,
    );
  }
  // (S95-C-T02 normal repair / PO-S100-D-02) The uniqueness of A is PER
  // GENERATION, never per read set: `mes/binding.ts` owns the accepted
  // generation per (stage, delivery cycle), so two Stages of the SAME cycle
  // each being accepted is the legal normal case. Flattening every
  // `plan_acceptance` tip of the read set would make any lane's freeze fail as
  // soon as a second Stage was accepted. The cohort is therefore narrowed to
  // the ONE generation this lane's own accepted binding names — the same
  // (stage, cycle, accepted_plan_ref, plan_digest) scoping the owner uses —
  // and foreign Stages never take part.
  const laneBinding = laneWork.plan_binding;
  const heads = new Set<string>();
  if (laneBinding !== undefined && laneBinding.binding_stage === 'accepted') {
    for (const tip of tips.tips) {
      if (tip.fact_kind !== 'plan_acceptance') continue;
      const binding = tip.plan_binding;
      if (binding?.binding_stage !== 'accepted') continue;
      // Foreign Stage: never part of this lane's generation.
      if (tip.scope?.stage_id !== laneWork.scope?.stage_id) continue;
      // Another generation of the same Stage (other cycle / other Plan text):
      // not this lane's accepted generation either.
      if (binding.delivery_cycle_id !== laneBinding.delivery_cycle_id) continue;
      if (binding.accepted_plan_ref !== laneBinding.accepted_plan_ref) continue;
      if (binding.plan_digest !== laneBinding.plan_digest) continue;
      if (binding.verification_result_ref !== laneBinding.verification_result_ref) continue;
      const head = tip.git_basis?.head;
      if (typeof head !== 'string' || head.length === 0) continue;
      heads.add(head);
    }
  }
  // Zero ⇒ A is unprovable here and the Plan bytes are NOT judged at all (the
  // existing `undefined` path, unchanged).
  if (heads.size === 0) return undefined;
  // Several distinct bases INSIDE the lane's OWN generation still fail closed:
  // per-generation uniqueness is never relaxed.
  if (heads.size > 1) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output sees ${heads.size} distinct accepted generation text bases (${JSON.stringify([
        ...heads,
      ].sort())}) for the lane's OWN accepted generation (stage ${JSON.stringify(
        laneWork.scope?.stage_id,
      )}, cycle ${JSON.stringify(laneBinding?.delivery_cycle_id)}) — the accepted Plan bytes of that generation are not uniquely readable, no-write`,
    );
  }
  return [...heads][0];
}

function derivePlanScope(
  gitRoot: string,
  laneWork: MesFactEnvelope,
  sliceId: string,
  planBasisHead: string | undefined,
): SliceOutputPlanScope | undefined {
  const binding = laneWork.plan_binding;
  if (binding === undefined || binding.binding_stage !== 'accepted') {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output lane Work ${JSON.stringify(laneWork.work_id)} carries no accepted Plan binding — the Slice module scope cannot be derived, no-write`,
    );
  }
  const acceptedPlanRef = binding.accepted_plan_ref;
  const planDigest = binding.plan_digest;
  // Old generation Plan binding: no durable digest exists, so no Plan byte may
  // be judged here. The declared-scope behavior stays in force (PO-S62-D-03).
  if (planDigest === undefined) return undefined;
  // A first: the generation's own basis. B is the lane execution basis and is
  // NEVER the basis of the accepted Plan bytes when A is provable.
  const gitBasisHead = planBasisHead ?? laneWork.git_basis?.head;
  if (gitBasisHead === undefined) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output lane Work ${JSON.stringify(laneWork.work_id)} carries no Git basis head for the accepted Plan ${JSON.stringify(
        acceptedPlanRef,
      )} — no-write`,
    );
  }
  let taskScopes: Readonly<Record<string, SliceOutputTaskScope>>;
  try {
    taskScopes = readAcceptedPlanExecutionScopes({
      gitRoot,
      acceptedPlanRef,
      expectedPlanDigest: planDigest,
      gitBasisHead,
    }).task_execution_scopes;
  } catch (error) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output cannot derive the Slice module scope from the accepted Plan ${JSON.stringify(
        acceptedPlanRef,
      )} at ${gitBasisHead}: ${error instanceof Error ? error.message : String(error)} — no-write`,
    );
  }
  const sliceScopes: Record<string, SliceOutputTaskScope> = {};
  for (const [taskId, scope] of Object.entries(taskScopes)) {
    if (!taskId.startsWith(`${sliceId}-T`)) continue;
    for (const ref of [...scope.code_paths, ...scope.test_paths]) {
      if (!isCanonicalRootRelativeRef(ref)) {
        derivationFail(
          'BOUNDARY.REQUEST_INVALID',
          `accepted Plan task ${JSON.stringify(taskId)} execution_scope entry ${JSON.stringify(
            ref,
          )} is not a canonical root-bound ref — no-write`,
        );
      }
    }
    sliceScopes[taskId] = { code_paths: [...scope.code_paths], test_paths: [...scope.test_paths] };
  }
  const sliceRoots = [
    ...new Set(
      Object.values(sliceScopes).flatMap((scope) => [...scope.code_paths, ...scope.test_paths]),
    ),
  ].sort();
  // A Slice whose Tasks declare no execution_scope (old generation Plan) keeps
  // the declared-scope behavior: nothing is derived, nothing is refused.
  if (sliceRoots.length === 0) return undefined;
  return {
    accepted_plan_ref: acceptedPlanRef,
    accepted_plan_digest: planDigest,
    git_basis_head: gitBasisHead,
    slice_roots: sliceRoots,
    task_scopes: sliceScopes,
  };
}

/**
 * Derive the slice-output identity + module scope from the durable lane facts.
 * Every refusal happens before any Git write.
 */
export function deriveSliceOutput(input: SliceOutputDerivationInput): SliceOutputDerivation {
  const { projectRoot, gitRoot, stage, slice, lane_worktree, attempt_scope, declared_paths } = input;
  const canonicalRoot = requireCanonicalProjectRoot(projectRoot);
  const facts = readDurableFacts(canonicalRoot);
  const laneWork = resolveLaneWork(facts, canonicalRoot, stage, slice, input.current_facts);
  // No durable lane Work (historical Slice lane, maintenance fixture, pure-Git
  // fixture): the original behavior stays byte-identical.
  if (laneWork === undefined) return {};
  const laneWorkId = String(laneWork.work_id);
  const planBasisHead = resolveAcceptedGenerationTextBasis(input, laneWork);
  const laneWorktree = laneWork.git_basis?.worktree;
  if (laneWorktree !== undefined && laneWorktree !== lane_worktree) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output targets worktree ${JSON.stringify(lane_worktree)} but the current lane Work ${JSON.stringify(
        laneWorkId,
      )} belongs to ${JSON.stringify(laneWorktree)} — a derived identity that disagrees with the current Work is a typed no-write`,
    );
  }
  const derivedScope = attemptScopeOfWorkId(laneWorkId);
  if (derivedScope === undefined) {
    // Legacy plain lane Work identity: no attempt tag exists, so a scoped
    // candidate ref could never be named by `execute.git_candidate`.
    if (attempt_scope !== undefined) {
      derivationFail(
        'BOUNDARY.REQUEST_INVALID',
        `slice-output received attempt_scope ${JSON.stringify(
          attempt_scope,
        )} but the current lane Work identity ${JSON.stringify(
          laneWorkId,
        )} carries no 64-hex attempt tag (legacy plain identity, candidate ref stays plain) — the identity is never caller-assembled, no-write`,
      );
    }
    return { lane_work_id: laneWorkId };
  }
  if (!ATTEMPT_SCOPE_RE.test(derivedScope)) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output derived a non-canonical attempt identity from lane Work ${JSON.stringify(laneWorkId)} — no-write`,
    );
  }
  // Omitting `attempt_scope` is LEGAL and is the normal shape: the durable
  // attempt identity is DERIVED from the current lane Work, so a caller that
  // only identifies the lane reaches the very same candidate ref. A relayed
  // value is corroboration ONLY — reconciled just below and never used as the
  // identity. (One口径: the identity is never caller-assembled, and it is
  // never caller-required either; `tech-spec/contracts.md` §4.1 / ADR-048.)
  if (attempt_scope !== undefined && attempt_scope !== derivedScope) {
    derivationFail(
      'BOUNDARY.REQUEST_INVALID',
      `slice-output attempt_scope ${JSON.stringify(
        attempt_scope,
      )} does not match the attempt-scoped Work identity of the current lane (${JSON.stringify(
        derivedScope,
      )}, from ${JSON.stringify(laneWorkId)}) — the identity is derived by Runtime, never caller-assembled, no-write`,
    );
  }
  // Basis A, the accepted GENERATION's own text basis: resolved from the current
  // `plan_acceptance` relation of the SAME read set the status projection uses.
  // The lane execution basis B stays the basis of the real lane tree and of the
  // CV read set — A≠B is legal and is never "repaired" by advancing either side.
  const planScope = derivePlanScope(gitRoot, laneWork, slice, planBasisHead);
  if (planScope === undefined) return { attempt_scope: derivedScope, lane_work_id: laneWorkId };
  // Level-2 (cross-Slice) refusal: a declared committable path that lies
  // outside the accepted Plan's module scope of this Slice is never accepted,
  // so a declared scope can neither smuggle a foreign module nor widen the
  // commit set beyond what the Plan proves.
  for (const declared of declared_paths ?? []) {
    if (!planScope.slice_roots.some((root) => pathWithin(declared, root))) {
      derivationFail(
        'BOUNDARY.SCOPE_VIOLATION',
        `slice-output declared path ${JSON.stringify(
          declared,
        )} is outside the accepted Plan's module scope of ${slice} (${planScope.slice_roots.join(
          ', ',
        )}) — a cross-Slice change is a typed no-write`,
      );
    }
  }
  return { attempt_scope: derivedScope, plan_scope: planScope, lane_work_id: laneWorkId };
}

/**
 * (保留义务 / `tech-spec/contracts.md#/entities/restart-published-output-availability`
 * 「保留义务」) The committable face THIS freeze will carry, as the boundary engine
 * already resolved it: the caller-declared Work Packet scope (`paths`, verbatim)
 * or — when no `paths` was declared — the accepted Plan's module scope of this
 * Slice (`dirty ∩ slice_roots`).
 *
 * The pre-freeze retention check judges the tree ABOUT TO BE COMMITTED, so it
 * needs exactly one thing from the engine: which of the recorded retention paths
 * the commit actually selects. The non-selected part of the tree keeps the pinned
 * HEAD bytes; a working-tree deletion outside the face therefore deletes nothing.
 * This is a per-path selection predicate over the SAME face value the engine
 * resolved — never a second derivation of the commit set (the tolerated
 * `other_slice_declared_files` list can never overlap the committable face: an
 * overlap is refused earlier by `BOUNDARY.SLICE_POLICY_INVALID`).
 */
export interface SliceOutputRetentionFace {
  /** The caller-declared committable scope; empty ⇒ the PLAN face is in force. */
  readonly declared_paths: readonly string[];
  /** The accepted Plan's module scope of this Slice (the derived committable face). */
  readonly slice_roots: readonly string[];
}

export interface SliceOutputCvPassPrecheckInput {
  /** Canonical Project Root — the owner of the durable MES relation. */
  readonly projectRoot: string;
  /**
   * The SAME read set the status projection consumes — supplied by the ONE
   * composition owner (`cli/proofloop.ts#readStatusClosureInput`: durable facts
   * merged with the exact-ref Evidence views), never re-composed here. A live
   * cycle's accepted generation lives in that Evidence, so an MES-only read
   * would classify every Execute fact as relation-unverifiable.
   */
  readonly current_facts: () => readonly MesFactEnvelope[];
  readonly stage: string;
  readonly slice: string;
  /** Root-relative lane worktree identity — the controlled tree about to freeze. */
  readonly lane_worktree: string;
  /**
   * (保留义务) The committable face the boundary engine resolved for THIS freeze.
   * The public adapter always supplies it; a caller that omits it cannot prove
   * which part of the working tree the commit selects, so a retention path is a
   * typed gap (never a guess in either direction).
   */
  readonly retention_face?: SliceOutputRetentionFace;
  /** The pinned commit the freeze is based on (the boundary already proved == lane HEAD). */
  readonly expected_head: string;
}


/**
 * (S112-C-T01 / PO-S112-C-01 / PO-S112-C-02; `tech-spec/acceptance.md#/entities/E2E-20`,
 * `tech-spec/acceptance.md#/entities/E2E-106`) M1: every NON-PASS CV round of the
 * SAME Stage / cycle / Slice lane must already be durably adjudicated before a
 * candidate freeze.
 *
 * The checked range is the durable CV history the freeze can read
 * (`readCvBasis(facts, {stage_id, slice_id})` with `basis` OMITTED): a trusted
 * current PASS answers ONE tree, not whether an earlier round of the same lane
 * was ever carried. The `basis`-scoped read the current-round precheck uses
 * deliberately CANNOT serve here — it filters every earlier round out by
 * construction (that is exactly the S110 counterexample the plan pins).
 * `readCvBasis`'s top-level `verdict` / `trustworthy` are NOT consulted: with
 * several rounds they are `none` / `false` by definition and carry no signal;
 * only `items[]` is judged, and `items[]` already excludes the rounds the
 * existing owner classification removes (`VERIFIER_OVERREACH` / `EVIDENCE_GAP`).
 *
 * The carry relation is exact and never inferred: a durable
 * `finding_disposition` whose `finding_disposition` is `ACCEPTED` AND whose
 * `finding_ref` IS the `fact_id` of a finding bound to THAT round through
 * `finding.finding_evidence_refs → round.result_ref`. A disposition of another
 * round / Slice / cycle therefore never closes this one. `carrying_target_ref`
 * keeps its obligation identity (a Git `path#anchor`) and is never matched
 * against an MES result ref.
 *
 * Round granularity (at least ONE ACCEPTED disposition over the round's bound
 * findings) is what the plan's M1 judgement fixes: a round whose every finding
 * is excluded never reaches `items[]`, and a round under an accepted route code
 * stays answerable by its own verdict. Missing ⇒ typed no-write, zero Git write.
 */
function assertNonPassCvRoundsAreDisposed(
  facts: readonly MesFactEnvelope[],
  lane: {
    readonly stage: string;
    readonly slice: string;
    readonly label: string;
    readonly cycle: string | undefined;
  },
): void {
  const rounds = readCvBasis(facts, { stage_id: lane.stage, slice_id: lane.slice });
  if (!rounds.items.some((round) => round.verdict !== 'PASS')) return;
  const cycleLabel =
    lane.cycle === undefined ? 'an unresolved delivery cycle' : JSON.stringify(lane.cycle);
  for (const round of rounds.items) {
    if (round.verdict === 'PASS') continue;
    // The ONE adjudication relation (`cv-result.ts#cvRoundIsDurablyAdjudicated`):
    // the accepted+integrated Slice index consumes the SAME owner, so a round's
    // disposition can never be judged two ways.
    if (cvRoundIsDurablyAdjudicated(facts, round)) continue;
    derivationFail(
      'BOUNDARY.CV_PASS_REQUIRED',
      `slice-output cannot freeze ${lane.label} (cycle ${cycleLabel}): the durable CV round ${JSON.stringify(
        round.result_fact_id,
      )} (${JSON.stringify(round.result_ref)}) of this Slice is ${JSON.stringify(
        round.verdict,
      )} and no durable ACCEPTED finding_disposition carries it — the exact relation finding_ref → the round's finding fact_id (whose finding_evidence_refs names that result_ref) is missing, so every non-PASS round of the same Stage / cycle / Slice must be adjudicated before a candidate freeze, no-write`,
    );
  }
}

/**
 * The pre-freeze durable CV PASS precheck (S100-D-T02 / PO-S100-D-02;
 * `tech-spec/contracts.md#/entities/slice-output-cv-pass-precheck`, E2E-106).
 *
 * Read-only. It resolves the SAME durable lane Work the identity derivation
 * resolves, derives the controlled snapshot basis of the lane worktree at the
 * pinned head through the SAME `deriveControlledBasisVersion` the CV write side
 * uses, and feeds the SAME filtered Current Operational Basis
 * (`selectCurrentOperationalFacts`, over the SAME read set the status projection
 * consumes) plus the ONE CV basis reader (`readCvBasis`)
 * the `execute.git_candidate` gate consumes — never a second read set, a second
 * basis derivation, a second currentness resolver or a MES write.
 *
 * Refusals are the boundary engine's typed no-write (`BOUNDARY.CV_PASS_REQUIRED`)
 * and name the (stage, slice) plus the CV evidence that is missing / not PASS /
 * not on this basis. A lane with NO durable Work (historical Slice lane /
 * pure-Git fixture) has no durable CV relation to prove, so the precheck does
 * not apply and the original behavior stays; an unreadable MES or an
 * unprovable basis stays fail-closed (never "no Work").
 */
export function assertSliceOutputCvPassPrecheck(input: SliceOutputCvPassPrecheckInput): void {
  const canonicalRoot = requireCanonicalProjectRoot(input.projectRoot);
  const facts = readDurableFacts(canonicalRoot);
  const laneWork = resolveLaneWork(facts, canonicalRoot, input.stage, input.slice, input.current_facts);
  if (laneWork === undefined) return;
  const laneLabel = `stage ${JSON.stringify(input.stage)} slice ${JSON.stringify(input.slice)}`;
  const laneWorkId = String(laneWork.work_id);
  const laneWorktree = laneWork.git_basis?.worktree;
  if (laneWorktree !== undefined && laneWorktree !== input.lane_worktree) {
    derivationFail(
      'BOUNDARY.CV_PASS_REQUIRED',
      `slice-output targets worktree ${JSON.stringify(input.lane_worktree)} but the current lane Work ${JSON.stringify(
        laneWorkId,
      )} belongs to ${JSON.stringify(laneWorktree)} — the tree about to freeze is not the work the CV observed, no-write`,
    );
  }
  let basis: { readonly head: string; readonly basis_diff_digest: string };
  try {
    const version = deriveControlledBasisVersion({
      owner: 'boundary close slice-output CV precheck',
      root: canonicalRoot,
      worktreeRef: input.lane_worktree,
      head: input.expected_head,
    });
    basis = { head: version.head, basis_diff_digest: version.basis_diff_digest };
  } catch (error) {
    derivationFail(
      'BOUNDARY.CV_PASS_REQUIRED',
      `slice-output cannot establish the controlled CV basis of ${laneLabel} at ${JSON.stringify(
        input.expected_head,
      )}: ${error instanceof Error ? error.message : String(error)} — the tree about to freeze must carry exactly ONE trustworthy durable CV record on the SAME basis, no-write`,
    );
  }
  // The SAME filtered read set + the ONE CV basis reader the git_candidate gate
  // consumes: a superseded / relation-invalid / basis-less / multi-meaning
  // round is never lifted into a freeze.
  // ONE read of the read set the status projection consumes. The SAME merged
  // input (durable facts ∪ the Evidence-owner's exact Planning / acceptance
  // views) also feeds the retention relation below: a live cycle's accepted
  // generation lives in that Evidence, so an MES-only read could not resolve the
  // Plan succession the currently effective accepted Results are walked through.
  const closureFacts = input.current_facts();
  const readSet = selectCurrentOperationalFacts(closureFacts);
  const reading = readCvBasis(readSet, {
    stage_id: input.stage,
    slice_id: input.slice,
    basis,
  });
  if (!reading.trustworthy) {
    derivationFail(
      'BOUNDARY.CV_PASS_REQUIRED',
      `slice-output cannot establish the current CV round of ${laneLabel} (${reading.reason}) — the tree about to freeze must carry exactly ONE trustworthy durable CV record on the SAME basis (head ${JSON.stringify(
        basis.head,
      )} + digest ${JSON.stringify(basis.basis_diff_digest)}), no-write`,
    );
  }
  if (reading.verdict !== 'PASS') {
    derivationFail(
      'BOUNDARY.CV_PASS_REQUIRED',
      `slice-output current CV round of ${laneLabel} is ${JSON.stringify(
        reading.verdict,
      )} for the tree about to freeze — only a durable PASS record may freeze the candidate, no-write`,
    );
  }
  // (S112-C-T01 / PO-S112-C-01 / PO-S112-C-02) M1: the CURRENT round being a
  // trusted PASS only answers the tree about to freeze. The SAME durable history
  // of this Slice may still hold an earlier NON-PASS round that was never
  // adjudicated (the S110 shape: a FINDINGS round with zero disposition plus a
  // later PASS on another basis). That closure is checked on the SAME filtered
  // read set, with the basis deliberately OMITTED.
  assertNonPassCvRoundsAreDisposed(readSet, {
    stage: input.stage,
    slice: input.slice,
    label: laneLabel,
    cycle:
      typeof laneWork.plan_binding?.delivery_cycle_id === 'string'
        ? laneWork.plan_binding.delivery_cycle_id
        : undefined,
  });
  // (保留义务) The retention obligation is judged on the SAME pre-freeze point:
  // the committable face is resolved, nothing is staged yet, and the refusal
  // names the Task, the path and the two legal exits.
  assertSliceOutputRetentionPrecheck(input, canonicalRoot, laneWork, closureFacts, laneLabel);
}

// ---------------------------------------------------------------------------
// (保留义务) Pre-freeze retention precheck
// ---------------------------------------------------------------------------

/**
 * 「保留义务」(`tech-spec/contracts.md#/entities/restart-published-output-availability`
 * 同名段落；台账 #42/#44)：a bounded repair must NOT delete a path a
 * CURRENTLY EFFECTIVE accepted Result recorded; the freeze of a `slice-output`
 * candidate refuses such a deletion by name, and the only two legal exits are
 * (a) keep the path in the committed tree, or (b) have a LATER Task / Slice of
 * the same Stage carry the deletion through its own reliable effective
 * acceptance.
 *
 * The judgement is about the tree ABOUT TO BE COMMITTED, never about the raw
 * working tree: the selected part of the face comes from the controlled
 * worktree, and every path the commit does NOT select keeps the pinned HEAD
 * bytes (`tech-spec` 台账 #42/#44: `expected_head` alone or the `git diff`
 * `D` status alone is NOT enough — a path created and then deleted, or one that
 * never entered HEAD, shows no `D` at all yet still leaves the candidate tree
 * without it).
 *
 * Read-only: it writes no MES fact and no Git byte. Refusals are the existing
 * typed family (`BOUNDARY.SCOPE_VIOLATION` for a real deletion,
 * `BOUNDARY.REQUEST_INVALID` for the existing typed gap) — no new code family,
 * no second retention list, no second currentness resolver and no second path
 * state machine: the records come from the ONE `effective-outcome` owner, the
 * worktree observation from the ONE produced-path owner, and the selection
 * predicate reads the SAME face value the boundary engine resolved.
 */
interface RetentionRecord {
  readonly taskId: string;
  readonly file: string;
  /** `null` = the acceptance recorded a DELETION of that path. */
  readonly digest: string | null;
  readonly resultFactId: string;
  readonly workId: string;
}

/** The deterministic (Stage, Slice token, Task ordinal) position of a canonical Task id. */
interface TaskPosition {
  readonly stageOrdinal: number;
  readonly sliceToken: string;
  readonly sliceId: string;
  readonly taskOrdinal: number;
}

function taskPosition(taskId: string): TaskPosition | undefined {
  const ordinal = /-T(\d+)$/.exec(taskId);
  if (ordinal === null) return undefined;
  const sliceId = taskId.slice(0, ordinal.index);
  const slice = /^S(\d+)-(.+)$/.exec(sliceId);
  if (slice === null) return undefined;
  const taskOrdinal = Number(ordinal[1]);
  const stageOrdinal = Number(slice[1]);
  if (!Number.isSafeInteger(taskOrdinal) || !Number.isSafeInteger(stageOrdinal)) return undefined;
  return { stageOrdinal, sliceToken: slice[2], sliceId, taskOrdinal };
}

/**
 * Whether `taskId` is a STRICTLY LATER Task / Slice of the SAME Stage than
 * `earlierTaskId` — the deterministic canonical id order (Stage ordinal, Slice
 * token, Task ordinal), never array order, fact order or Git recency.
 */
function isLaterTaskOfStage(taskId: string, earlierTaskId: string): boolean {
  const later = taskPosition(taskId);
  const earlier = taskPosition(earlierTaskId);
  if (later === undefined || earlier === undefined) return false;
  if (later.stageOrdinal !== earlier.stageOrdinal) return false;
  if (later.sliceToken !== earlier.sliceToken) return later.sliceToken > earlier.sliceToken;
  return later.taskOrdinal > earlier.taskOrdinal;
}

function retentionRefusal(message: string): never {
  throw new GitBoundaryError('BOUNDARY.SCOPE_VIOLATION', message);
}

function retentionGap(message: string): never {
  throw new GitBoundaryError('BOUNDARY.REQUEST_INVALID', message);
}

/**
 * Does the tree ABOUT TO BE COMMITTED carry `pathRef`?
 *
 *  - a path the committable face SELECTS takes the controlled worktree state
 *    (an absent working path is staged as the deletion and leaves the tree
 *    without it);
 *  - every other path keeps the pinned HEAD bytes (`expected_head` is the head
 *    the boundary already proved), so a working-tree deletion OUTSIDE the face
 *    deletes nothing from the candidate.
 *
 * An unprovable side (unreadable pinned head, unresolvable / unreadable lane
 * worktree) is the existing typed gap — never a silent "not carried" and never
 * a silent "carried".
 */
function committedTreeCarriesPath(
  input: SliceOutputCvPassPrecheckInput,
  canonicalRoot: string,
  pathRef: string,
  laneLabel: string,
): boolean {
  const faceInput = input.retention_face;
  if (faceInput === undefined) {
    retentionGap(
      `slice-output cannot freeze ${laneLabel}: the committable face this freeze selects (the declared Work Packet paths, or the accepted Plan's Slice module scope) was not supplied, so whether ${JSON.stringify(
        pathRef,
      )} enters the tree about to be committed is unprovable — the retention obligation is never guessed, no-write`,
    );
  }
  const declared = faceInput.declared_paths;
  const face = declared.length > 0 ? declared : faceInput.slice_roots;
  const selected = face.some((base) => pathWithin(pathRef, base));
  if (!selected) {
    let blob: ReturnType<typeof readGitBlobAtCommit>;
    try {
      blob = readGitBlobAtCommit(canonicalRoot, input.expected_head, pathRef);
    } catch (error) {
      retentionGap(
        `slice-output cannot freeze ${laneLabel}: cannot read ${JSON.stringify(pathRef)} at the pinned head ${JSON.stringify(
          input.expected_head,
        )} to judge the tree about to be committed (${
          error instanceof Error ? error.message : String(error)
        }) — the retention obligation is unprovable, no-write`,
      );
    }
    return blob !== undefined;
  }
  const worktreeRoot = resolveActualWorktreeRoot(canonicalRoot, input.lane_worktree);
  if (worktreeRoot === undefined) {
    retentionGap(
      `slice-output cannot freeze ${laneLabel}: cannot resolve the REAL lane worktree ${JSON.stringify(
        input.lane_worktree,
      )} to observe the selected path ${JSON.stringify(
        pathRef,
      )} — the tree about to be committed is unprovable, no-write`,
    );
  }
  const observation = observeProducedPathInWorktree(worktreeRoot, pathRef);
  if (observation.kind === 'unproven') {
    retentionGap(
      `slice-output cannot freeze ${laneLabel}: the selected path ${JSON.stringify(pathRef)} in the lane worktree ${JSON.stringify(
        input.lane_worktree,
      )} is neither readable content nor a true absence (unreadable / escaping / not a regular file) — the tree about to be committed is unprovable, no-write`,
    );
  }
  return observation.kind === 'content';
}

/**
 * The pre-freeze «保留义务» check (see the block comment above). Every exit that
 * cannot PROVE the current effective accepted-Result relation is the existing
 * typed gap: nothing is guessed, nothing is waived and nothing defaults to pass.
 */
function assertSliceOutputRetentionPrecheck(
  input: SliceOutputCvPassPrecheckInput,
  canonicalRoot: string,
  laneWork: MesFactEnvelope,
  facts: readonly MesFactEnvelope[],
  laneLabel: string,
): void {
  const binding = laneWork.plan_binding;
  const acceptedPlanRef = binding?.binding_stage === 'accepted' ? binding.accepted_plan_ref : undefined;
  const planDigest = binding?.binding_stage === 'accepted' ? binding.plan_digest : undefined;
  if (
    typeof acceptedPlanRef !== 'string' ||
    acceptedPlanRef.length === 0 ||
    typeof planDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(planDigest)
  ) {
    // (PO-S62-D-03 compatibility, the SAME rule `derivePlanScope` applies) An
    // accepted Plan binding of an OLD generation carries no durable Plan digest,
    // so there is NO accepted generation whose currently effective accepted
    // Results could be named: the retention obligation has no subject here and
    // the pre-existing declared-scope behavior stays in force. This is the
    // documented legacy shape, never a guess about a currently effective Result.
    return;
  }
  const current = { planRef: acceptedPlanRef, planDigest };
  let perTask: ReadonlyMap<string, TaskEffectiveStatus>;
  try {
    const succession = resolvePlanSuccession(facts, current);
    perTask = resolveEffectiveOutcomes(facts, current, succession).perTask;
  } catch (error) {
    retentionGap(
      `slice-output cannot freeze ${laneLabel}: the currently effective accepted-Result relation of the accepted Plan generation (${JSON.stringify(
        acceptedPlanRef,
      )} digest ${JSON.stringify(planDigest)}) failed closed (${
        error instanceof Error ? error.message : String(error)
      }) — the retention obligation cannot be proven either way, no-write`,
    );
  }
  const records: RetentionRecord[] = [];
  for (const [taskId, status] of perTask) {
    const position = taskPosition(taskId);
    if (position === undefined || !taskId.startsWith(`${input.stage}-`)) continue;
    if (status.kind === 'unknown' || status.kind === 'ambiguous') {
      // Only THIS Slice's own retention set is judged here: another Slice's
      // undecidable Task cannot name a path this Slice has to keep.
      if (position.sliceId !== input.slice) continue;
      retentionGap(
        `slice-output cannot freeze ${laneLabel}: Task ${JSON.stringify(taskId)} has reliable accepted Results but its CURRENTLY EFFECTIVE acceptance cannot be proven (${
          status.kind === 'ambiguous'
            ? status.detail
            : 'no reliable Result could be placed in the current accepted generation'
        }) — the paths the retention obligation protects are unprovable, no-write`,
      );
    }
    if (status.kind !== 'effective') continue;
    const outcome = status.outcome;
    // A bare `TASK_COMPLETE` acceptance carries no Result identity and no
    // content anchors, so it can never record (or be) a retained path.
    if (outcome.resultFactKind !== 'result') continue;
    const digests = outcome.producedFileDigests;
    if (digests === undefined || digests.length !== outcome.producedFiles.length) continue;
    for (const [index, file] of outcome.producedFiles.entries()) {
      const digest = digests[index];
      if (digest !== null && (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest))) continue;
      records.push({ taskId, file, digest, resultFactId: outcome.resultFactId, workId: outcome.workId });
    }
  }
  // Retention set = the paths THIS Slice's currently effective acceptances
  // recorded with CONTENT (a `null` digest records an accepted DELETION, which
  // retains nothing). A path recorded only by HISTORY (an outcome that is not
  // currently effective) never blocks: it is simply not in this set.
  const retainedByFile = new Map<string, RetentionRecord>();
  for (const record of records) {
    if (taskPosition(record.taskId)?.sliceId !== input.slice) continue;
    if (record.digest === null) continue;
    const existing = retainedByFile.get(record.file);
    if (existing === undefined || isLaterTaskOfStage(record.taskId, existing.taskId)) {
      retainedByFile.set(record.file, record);
    }
  }
  if (retainedByFile.size === 0) return;
  const retained = [...retainedByFile.values()].sort((left, right) =>
    left.file < right.file ? -1 : left.file > right.file ? 1 : 0,
  );
  for (const record of retained) {
    // A LATER Task / Slice of this Stage whose own reliable effective acceptance
    // records the DELETION of that path discharges the retention obligation.
    const carrying = records.find(
      (candidate) =>
        candidate.file === record.file &&
        candidate.digest === null &&
        isLaterTaskOfStage(candidate.taskId, record.taskId),
    );
    if (carrying !== undefined) continue;
    if (committedTreeCarriesPath(input, canonicalRoot, record.file, laneLabel)) continue;
    retentionRefusal(
      `slice-output cannot freeze ${laneLabel} at ${JSON.stringify(
        input.expected_head,
      )}: the tree about to be committed no longer carries ${JSON.stringify(
        record.file,
      )}, which the currently effective accepted Result of Task ${JSON.stringify(
        record.taskId,
      )} (${JSON.stringify(record.resultFactId)}, work ${JSON.stringify(
        record.workId,
      )}) recorded — the retention obligation allows exactly two exits: keep ${JSON.stringify(
        record.file,
      )} in the committed tree, or have a LATER Task / Slice of this Stage carry the deletion through its own reliable effective acceptance; no-write`,
    );
  }
}
