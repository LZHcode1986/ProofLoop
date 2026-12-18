/**
 * @proofloop/runtime — the public full-projection derivation entry
 * (S97-A-T01 / PO-S97-A-01..05; `tech-spec/contracts.md#/entities/slice-proof-projection-input-contract`,
 * `tech-spec/acceptance.md#/entities/E2E-103`; Plan seam `#seam-s97-projection`).
 *
 * This module is the ONE mechanical producer of the §2.0 full projection
 * (`ClassifySliceProofImpactInput` = `previous` + `candidate`
 * `SliceProofProjectionInput` + `completed_task_ids` + `accepted_outcomes`)
 * from durable facts only. The caller supplies the canonical project root, the
 * merged fact closure and the (stage, cycle) relation — NO Plan blob, Map text,
 * reference index, generation, work identity or classified outcome. Every one
 * of those is derived here from the owners that already hold it:
 *
 *   - current accepted generation: `mes/binding.ts#resolveCurrentAcceptedGeneration`
 *     (the same owner task-start / JIT / readiness use);
 *   - the two generations: `execute/effective-outcome.ts#resolvePlanSuccession`
 *     (`previous` MUST be the DIRECT predecessor, exactly like the submitted
 *     pairwise input);
 *   - each side's EXACT Plan text / parse / fingerprints / proof entities and
 *     Stage-level declarations: the ONE digest-verified bounded reader
 *     (`mes/accepted-plan-reader.ts`) at that generation's own `plan_acceptance`
 *     Git basis — the worktree file is never substituted (H-1);
 *   - `shared_forbidden_paths` / `default_required_skills`: the Plan's own
 *     Stage-level declarations, absent ⇒ [] (H-6);
 *   - `proof_obligation_ids`: the PO entities owned by each Task, in Plan
 *     declaration order, via the existing per-Task pointer projection — the
 *     SAME source the JIT dispatch face uses (H-3);
 *   - `execution_scope.kind`: closed-set validation; a canonical grammar scope
 *     without `kind` normalizes to `implementation`; an undeclared / retained
 *     legacy scope stays ABSENT and the full projection refuses instead of
 *     back-filling it (H-4);
 *   - `resolved_reference_index`: assembled here from each side's Authority file
 *     bytes at that side's Git basis + the explicit entity-marker block (kind
 *     from the marker attribute, block bytes from the marker's line to the next
 *     marker's line; the marker itself may sit inline in its line, H-5/H-7).
 *     Missing / duplicate markers, unsupported kinds and
 *     unreadable files fail closed with a typed error naming the input;
 *   - `execution_binding.work_id`: the Stage-only Review-lane Work identity of
 *     the same (stage, cycle, accepted generation) lineage when a unique tip
 *     exists, otherwise the deterministic, restart-stable readiness accounting
 *     identity derived from the same durable accepted binding — never a durable
 *     fact, never a second pointer (contract §8);
 *   - `completed_task_ids` / `accepted_outcomes`: the ONE effective-outcome
 *     owner's per-Task output (ids and provenance), the same identity as
 *     E2E-39 Case K (提交=派生).
 *
 * The result is delivered UNCLASSIFIED: the single impact owner
 * (`execute/slice-proof-binding.ts#classifySliceProofImpact`) still decides
 * carry / invalidate. This module never classifies, never writes, and never
 * degrades an unprovable input to `unknown` or a hand-assembled placeholder.
 * Readiness (and the Execute transaction in S97-B) consume it only where the
 * narrow carry leg is not applicable.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { type VNextReferenceDescriptor, type VNextReferenceKind } from '@proofloop/kernel';
import { readGitHead } from '../git-source';
import {
  acceptedGenerationBindingMatches,
  isCycleBearingPlanAcceptanceGeneration,
  resolveCurrentAcceptedGeneration,
  resolveWorkLineageTips,
} from '../mes/binding';
import {
  readAcceptedPlanExactText,
  readAcceptedPlanProofEntities,
  readAcceptedPlanSliceObligationFingerprints,
  readAcceptedPlanStageDeclarations,
  projectTaskProofPointers,
} from '../mes/accepted-plan-reader';
import { MesMaterializationError } from '../mes/materialization-error';
import type { MesFactEnvelope, MesPlanBinding } from '../mes/types';
import {
  resolveEffectiveOutcomes,
  resolvePlanSuccession,
  toReplanAcceptedOutcomeInput,
  type PlanSuccession,
} from './effective-outcome';
import {
  isEntityFormAuthorityRef,
  type ClassifySliceProofImpactInput,
  type ExecutionBinding,
  type SliceFacts,
  type SliceProofExecutionScope,
  type SliceProofProjectionInput,
  type TaskFacts,
} from './slice-proof-binding';

/** Typed fail-closed error of the full-projection derivation (no partial output). */
export type SliceProofProjectionErrorCode =
  | 'PLAN_GAP'
  | 'RESULT_BINDING_MISMATCH'
  | 'REPLAN.IMPACT_INPUT_INVALID';

export class SliceProofProjectionError extends Error {
  readonly code: SliceProofProjectionErrorCode;
  constructor(code: SliceProofProjectionErrorCode, message: string) {
    super(message);
    this.name = 'SliceProofProjectionError';
    this.code = code;
  }
}

function fail(code: SliceProofProjectionErrorCode, message: string): never {
  throw new SliceProofProjectionError(code, message);
}

/** Closed input of the public derivation entry (caller supplies no projection field). */
export interface DeriveSliceProofImpactInput {
  /** Canonical project root (the READ basis of every exact blob and the integrated HEAD). */
  readonly gitRoot: string;
  /** The merged durable / Evidence fact closure of the current relation. */
  readonly facts: readonly MesFactEnvelope[];
  /** The Stage of the current relation. */
  readonly stageId: string;
  /** The unique current delivery cycle of the same relation. */
  readonly cycleId: string;
}

/** One generation's derived side identity (independently re-readable). */
export interface DerivedProjectionGeneration {
  readonly plan_ref: string;
  readonly plan_digest: string;
  /** The generation's own `plan_acceptance` Git basis the blob was read at. */
  readonly git_basis_head: string;
}

/** The derived input + the identities needed to re-read it independently. */
export interface DerivedSliceProofImpact {
  readonly impact: ClassifySliceProofImpactInput;
  readonly previous: DerivedProjectionGeneration;
  readonly candidate: DerivedProjectionGeneration;
  readonly work_id: string;
  readonly git_basis: { readonly head: string; readonly branch: string; readonly worktree: string };
}

const STAGE_REVIEW_IDENTITY_PREFIX = 'stage-review-readiness:';

/** Read ONE root-relative file blob at ONE exact Git basis (never the worktree). */
function readBlobAtBasis(gitRoot: string, gitBasisHead: string, pathPart: string): Buffer {
  try {
    return execFileSync('git', ['cat-file', 'blob', `${gitBasisHead}:${pathPart}`], {
      cwd: gitRoot,
      encoding: 'buffer',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return fail(
      'PLAN_GAP',
      `Authority file ${JSON.stringify(pathPart)} is not readable at Git basis ${JSON.stringify(gitBasisHead)} under ${gitRoot} — the worktree file is never substituted, so its descriptor cannot be derived`,
    );
  }
}

function readBranch(gitRoot: string): string {
  try {
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: gitRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (branch.length === 0 || branch === 'HEAD') {
      return fail('RESULT_BINDING_MISMATCH', `the canonical project root ${gitRoot} has no named Git branch (detached HEAD) — the integration basis is not provable`);
    }
    return branch;
  } catch (error) {
    if (error instanceof SliceProofProjectionError) throw error;
    return fail('RESULT_BINDING_MISMATCH', `the canonical project root ${gitRoot} branch cannot be read — the integration basis is not provable`);
  }
}

/**
 * The authority marker comment of the Authority marker grammar
 * (`.agents/contracts/brain/shared/authority-entity-markers.md`):
 * `<!-- proofloop:entity id="<id>" kind="<kind>" -->`.
 *
 * The marker is an INLINE HTML comment: the declared entity's body may follow it
 * on the SAME line (a table row / list item is the canonical shape of
 * `tech-spec/acceptance.md`). The marker is therefore matched wherever it
 * occurs inside its line — anchoring it to the line start would silently drop
 * every table-row marker and turn a legal Authority ref into a false
 * "no explicit entity marker" refusal.
 */
const ENTITY_MARKER_SOURCE = '<!--\\s*proofloop:entity\\s+id="([^"]+)"\\s+kind="([a-z_]+)"\\s*-->';

/** Kinds the slice-proof projection buckets can carry (task / proof_spec fail closed). */
const PROJECTABLE_MARKER_KINDS: readonly VNextReferenceKind[] = ['acceptance', 'goal', 'oracle', 'risk', 'seam'];

interface MarkerLine {
  readonly id: string;
  readonly kind: string;
  /** Byte start of the marker's own LINE — the H-5 block boundary never moves. */
  readonly startByte: number;
}

/**
 * Every explicit entity-marker LINE of one Authority blob, with the exact byte
 * start of that line (`tech-spec/contracts.md` H-5: a block starts at the
 * entity's marker line first byte and ends right before the next entity marker
 * line first byte).
 */
function markerLines(blob: Buffer): MarkerLine[] {
  const text = blob.toString('utf8');
  const lines = text.split('\n');
  const markerRe = new RegExp(ENTITY_MARKER_SOURCE, 'g');
  const markers: MarkerLine[] = [];
  let offset = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    for (const match of line.matchAll(markerRe)) markers.push({ id: match[1], kind: match[2], startByte: offset });
    offset += Buffer.byteLength(line, 'utf8') + (index === lines.length - 1 ? 0 : 1);
  }
  return markers;
}

/**
 * The requested marker entity id of one canonical ref (H-5/H-7): the part after
 * `/entities/`, or the whole anchor for the plain `path#<id>` spelling. Any
 * other anchor shape has no marker identity and fails closed at resolution.
 */
function requestedEntityId(ref: string): string {
  const section = ref.slice(ref.indexOf('#') + 1);
  const prefix = '/entities/';
  if (section.startsWith(prefix)) return section.slice(prefix.length);
  return section;
}

/**
 * H-5 / H-7: one external Authority descriptor from the file's exact bytes at
 * THIS side's Git basis. `file_digest` = SHA-256(file bytes);
 * `section_digest` = SHA-256(marker block bytes) where the block starts at the
 * entity's marker LINE and ends right before the next entity marker LINE (or
 * EOF), byte-for-byte, no normalization — the marker itself may sit inline in
 * that line, which never moves the boundary. The kind comes from the marker
 * attribute — never from the path.
 */
function authorityDescriptor(
  gitRoot: string,
  gitBasisHead: string,
  ref: string,
): VNextReferenceDescriptor {
  const hash = ref.indexOf('#');
  const pathPart = ref.slice(0, hash);
  const id = requestedEntityId(ref);
  const blob = readBlobAtBasis(gitRoot, gitBasisHead, pathPart);
  const markers = markerLines(blob);
  const matches = markers.filter((marker) => marker.id === id);
  if (matches.length === 0) {
    fail(
      'PLAN_GAP',
      `Authority ref ${JSON.stringify(ref)} has no explicit entity marker id="${id}" at Git basis ${JSON.stringify(gitBasisHead)} — a bare text mention / heading is never the entity definition`,
    );
  }
  if (matches.length > 1) {
    fail(
      'PLAN_GAP',
      `Authority ref ${JSON.stringify(ref)} names ${matches.length} duplicate entity markers id="${id}" at Git basis ${JSON.stringify(gitBasisHead)} — uniqueness is not provable`,
    );
  }
  const marker = matches[0];
  if (!(PROJECTABLE_MARKER_KINDS as readonly string[]).includes(marker.kind)) {
    fail(
      'REPLAN.IMPACT_INPUT_INVALID',
      `Authority ref ${JSON.stringify(ref)} carries marker kind ${JSON.stringify(marker.kind)} which has no slice-proof projection bucket (supported: ${PROJECTABLE_MARKER_KINDS.join(' / ')}) — no-write`,
    );
  }
  const markerIndex = markers.indexOf(marker);
  const endByte = markerIndex + 1 < markers.length ? markers[markerIndex + 1].startByte : blob.length;
  const section = blob.subarray(marker.startByte, endByte);
  return {
    kind: marker.kind as VNextReferenceKind,
    ref,
    file_digest: createHash('sha256').update(blob).digest('hex'),
    section_digest: createHash('sha256').update(section).digest('hex'),
  };
}

/**
 * The Stage-level execution binding (contract §8): `git_basis` is the ACTUAL
 * checked-out integrated basis (real HEAD + canonical `.`), and `work_id` is
 * the Stage-only Review-lane Work identity of the same (stage, cycle, accepted
 * generation) lineage when a unique tip exists. When no such Work has been
 * established, the readiness accounting identity is derived deterministically
 * from the same durable accepted binding (recomputable, restart-stable,
 * write-free) — never a hand-written value.
 */

/**
 * Resolve the exact Plan-text Git basis head of ONE accepted generation from
 * its OWN cycle-bearing `plan_acceptance` fact. A generation is identified by
 * its exact accepted Plan ref + digest AND its `verification_result_ref`
 * (same-summary independent generations share the content digest but have
 * distinct verification identities and their own Git bases). Zero or several
 * distinct heads is NOT a basis (fail closed) — never digest-only, never the
 * worktree file or Git recency.
 */
export function resolveAcceptedGenerationBasisHead(
  facts: readonly MesFactEnvelope[],
  stageId: string,
  generation: {
    readonly planRef: string;
    readonly planDigest: string;
    readonly verificationResultRef?: string;
    readonly deliveryCycleId?: string;
  },
): string | undefined {
  const heads = new Set<string>();
  for (const fact of facts) {
    if (!isCycleBearingPlanAcceptanceGeneration(fact)) continue;
    if (fact.scope?.stage_id !== stageId) continue;
    const binding = fact.plan_binding;
    if (binding === undefined || binding.binding_stage !== 'accepted') continue;
    if (binding.accepted_plan_ref !== generation.planRef || binding.plan_digest !== generation.planDigest) continue;
    if (generation.deliveryCycleId !== undefined && binding.delivery_cycle_id !== generation.deliveryCycleId) continue;
    if (
      generation.verificationResultRef !== undefined &&
      binding.verification_result_ref !== generation.verificationResultRef
    ) {
      continue;
    }
    const head = fact.git_basis?.head;
    if (typeof head === 'string' && /^[0-9a-f]{40}$/.test(head)) heads.add(head);
  }
  return heads.size === 1 ? [...heads][0] : undefined;
}

function resolveStageReviewWorkId(
  facts: readonly MesFactEnvelope[],
  stageId: string,
  cycleId: string,
  planRef: string,
  planDigest: string,
  currentBinding: Extract<MesPlanBinding, { readonly binding_stage: 'accepted' }>,
): string {
  const tips = resolveWorkLineageTips(facts);
  if (!tips.ok) {
    fail('RESULT_BINDING_MISMATCH', `the Stage Review Work lineage tips cannot be resolved: ${tips.error}`);
  }
  const candidates = tips.tips.filter((fact) => {
    if (fact.fact_kind !== 'work') return false;
    if (fact.scope?.stage_id !== stageId) return false;
    if (typeof fact.scope?.slice_id === 'string' && fact.scope.slice_id.length > 0) return false;
    const binding = fact.plan_binding;
    if (binding === undefined || binding.binding_stage !== 'accepted') return false;
    if (binding.delivery_cycle_id !== cycleId) return false;
    if (binding.accepted_plan_ref !== planRef) return false;
    if (binding.plan_digest !== planDigest) return false;
    // (S133-C-T02 / accepted-generation-consumption) The Stage Review-lane
    // Work is selected by the CURRENT accepted generation's exact binding
    // identity (plan ref + digest + cycle + verification_result_ref), never by
    // digest equality alone. A Work of an older same-summary generation is not
    // borrowed; both same-summary generations' Works never collide as one
    // lineage when each has its own Work.
    return acceptedGenerationBindingMatches(binding, currentBinding);
  });
  if (candidates.length > 1) {
    fail(
      'RESULT_BINDING_MISMATCH',
      `the Stage Review-lane Work of stage ${JSON.stringify(stageId)} / cycle ${JSON.stringify(cycleId)} has ${candidates.length} current lineage tips — the Stage-level execution binding is ambiguous`,
    );
  }
  if (candidates.length === 1) {
    const workId = candidates[0].work_id;
    if (typeof workId !== 'string' || workId.length === 0) {
      fail('RESULT_BINDING_MISMATCH', 'the Stage Review-lane Work tip carries no Work identity — the Stage-level execution binding is not provable');
    }
    return workId;
  }
  // No Review Work of the CURRENT accepted generation yet: deterministic,
  // restart-stable, write-free accounting identity derived from the same
  // durable accepted binding. The verification_result_ref suffix keeps two
  // independently verified same-summary generations distinguishable.
  const verificationIdentity =
    typeof currentBinding.verification_result_ref === 'string' && currentBinding.verification_result_ref.length > 0
      ? `:${currentBinding.verification_result_ref}`
      : '';
  return `${STAGE_REVIEW_IDENTITY_PREFIX}${stageId}:${cycleId}:${planDigest}${verificationIdentity}`;
}

function requireGoal(value: string | null, label: string, planRef: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    fail('PLAN_GAP', `accepted Plan ${planRef} declares no goal for ${label} — the projection input cannot be normalized from an absent goal`);
  }
  return value;
}

/**
 * Derive ONE side's complete `SliceProofProjectionInput` from that generation's
 * exact digest-verified Plan blob, its own Git basis' Map text and Authority
 * file bytes, and the Plan-side Stage declarations.
 */
function deriveSide(
  args: {
    readonly gitRoot: string;
    readonly stageId: string;
    readonly generation: DerivedProjectionGeneration;
    readonly binding: ExecutionBinding;
  },
): SliceProofProjectionInput {
  const { gitRoot, stageId, generation, binding } = args;
  const { plan_ref: planRef, plan_digest: planDigest, git_basis_head: basis } = generation;
  let exact;
  let declarations;
  let fingerprints;
  let entities;
  try {
    exact = readAcceptedPlanExactText({
      gitRoot,
      acceptedPlanRef: planRef,
      expectedPlanDigest: planDigest,
      gitBasisHead: basis,
    });
    declarations = readAcceptedPlanStageDeclarations({
      gitRoot,
      acceptedPlanRef: planRef,
      expectedPlanDigest: planDigest,
      gitBasisHead: basis,
    });
    fingerprints = readAcceptedPlanSliceObligationFingerprints({
      gitRoot,
      acceptedPlanRef: planRef,
      expectedPlanDigest: planDigest,
      gitBasisHead: basis,
    });
    entities = readAcceptedPlanProofEntities({
      gitRoot,
      acceptedPlanRef: planRef,
      expectedPlanDigest: planDigest,
      gitBasisHead: basis,
    });
  } catch (error) {
    if (error instanceof SliceProofProjectionError) throw error;
    if (error instanceof MesMaterializationError) {
      fail(
        error.code === 'binding-mismatch' ? 'RESULT_BINDING_MISMATCH' : 'PLAN_GAP',
        `the exact accepted Plan ${JSON.stringify(planRef)} / ${JSON.stringify(planDigest)} cannot be read at its own Git basis ${JSON.stringify(basis)}: ${error.message}`,
      );
    }
    throw error;
  }
  if (declarations.stage_id !== stageId) {
    fail(
      'RESULT_BINDING_MISMATCH',
      `accepted Plan ${JSON.stringify(planRef)} declares Stage ${JSON.stringify(declarations.stage_id)} but the readiness relation is Stage ${JSON.stringify(stageId)}`,
    );
  }
  const mapPath = declarations.project_stage_map_ref.slice(0, declarations.project_stage_map_ref.indexOf('#'));
  const mapText = readBlobAtBasis(gitRoot, basis, mapPath).toString('utf8');

  const slices: SliceFacts[] = [];
  const tasks: TaskFacts[] = [];
  for (const sliceId of Object.keys(fingerprints.slices)) {
    const slice = fingerprints.slices[sliceId];
    slices.push({
      slice_id: slice.slice_id,
      goal: requireGoal(slice.goal, `Slice ${slice.slice_id}`, planRef),
      depends_on: [...slice.depends_on],
      authority_refs: [...slice.authority_refs],
      task_ids: [...slice.task_ids],
    });
    for (const task of slice.tasks) {
      const scope = task.execution_scope;
      if (scope === null) {
        fail(
          'PLAN_GAP',
          `accepted Plan ${planRef} Task ${JSON.stringify(task.task_id)} declares no execution_scope — a retained legacy / undeclared scope stays ABSENT (it is never back-filled with a default), so the full projection cannot be derived`,
        );
      }
      const declaredKind = scope.kind;
      let kind: SliceProofExecutionScope['kind'];
      if (declaredKind === null) {
        kind = 'implementation';
      } else if (declaredKind === 'implementation' || declaredKind === 'evidence-only') {
        kind = declaredKind;
      } else {
        fail(
          'REPLAN.IMPACT_INPUT_INVALID',
          `accepted Plan ${planRef} Task ${JSON.stringify(task.task_id)} declares execution_scope.kind ${JSON.stringify(declaredKind)} outside the closed implementation | evidence-only set — no-write`,
        );
      }
      const pointers = projectTaskProofPointers({ entities, taskId: task.task_id });
      const taskFact: TaskFacts = {
        task_id: task.task_id,
        slice_id: slice.slice_id,
        goal: requireGoal(task.goal, `Task ${task.task_id}`, planRef),
        dependencies: task.dependencies === null ? [] : [...task.dependencies],
        dependencies_declared: task.dependencies !== null,
        blocked_by: task.blocked_by === null ? null : [...task.blocked_by],
        blocked_by_declared: task.blocked_by !== null,
        required_skills: [...task.required_skills],
        proof_obligation_ids: [...pointers.po_ids],
        execution_scope: {
          kind,
          code_paths: [...scope.code_paths],
          test_paths: [...scope.test_paths],
          forbidden_paths: [...scope.forbidden_paths],
        },
        code_anchors: [...task.code_anchors],
        verification_refs: [...task.verification_refs],
        obligation_state: task.obligation_state,
      };
      tasks.push(taskFact);
    }
  }

  // H-7 consumed set (closed to entity-form, ADR-091): only
  // `<Authority-file>#/entities/<id>` refs enter the resolved reference index,
  // each resolved at THIS generation's own Git basis. A legal SECTION anchor
  // (`<file>#<section/heading>`) is not an entity ref: it stays a member of the
  // frozen digest lists (isCitableCanonicalRef) and is excluded here — never a
  // PLAN_GAP, never a heading digest / section kind, no second resolution
  // surface. The entity-form fail-closed rules are unchanged (missing /
  // duplicate marker, unsupported kind, unreadable file).
  const citedRefs = new Set<string>();
  for (const slice of slices) {
    for (const ref of slice.authority_refs) {
      if (isEntityFormAuthorityRef(ref, planRef)) citedRefs.add(ref);
    }
  }
  for (const task of tasks) {
    for (const ref of task.verification_refs) {
      if (isEntityFormAuthorityRef(ref, planRef)) citedRefs.add(ref);
    }
  }
  const resolved_reference_index: Record<string, VNextReferenceDescriptor> = {};
  for (const ref of [...citedRefs].sort()) {
    resolved_reference_index[ref] = authorityDescriptor(gitRoot, basis, ref);
  }

  return {
    stage_id: stageId,
    plan_ref: planRef,
    plan_digest: planDigest,
    plan_markdown: exact.text,
    map_markdown: mapText,
    project_stage_map_ref: declarations.project_stage_map_ref,
    shared_forbidden_paths: [...declarations.shared_forbidden_paths],
    default_required_skills: [...declarations.default_required_skills],
    slices,
    tasks,
    resolved_reference_index,
    work_id: binding.work_id,
    git_basis: binding.git_basis,
  };
}

/**
 * Derive the complete `ClassifySliceProofImpactInput` from durable facts only.
 *
 * @throws {SliceProofProjectionError} every unprovable input, with the precise
 *   missing / ambiguous / unreadable / mismatched input named. Nothing is
 *   written on any path.
 */
export function deriveSliceProofImpact(input: DeriveSliceProofImpactInput): DerivedSliceProofImpact {
  const { gitRoot, facts, stageId, cycleId } = input;
  if (typeof gitRoot !== 'string' || gitRoot.length === 0) {
    fail('RESULT_BINDING_MISMATCH', 'the full-projection derivation requires the canonical project root as its read basis');
  }
  if (typeof stageId !== 'string' || !/^S\d+$/.test(stageId)) {
    fail('RESULT_BINDING_MISMATCH', `the full-projection derivation Stage id ${JSON.stringify(stageId)} is not canonical`);
  }
  if (typeof cycleId !== 'string' || cycleId.length === 0) {
    fail('RESULT_BINDING_MISMATCH', 'the full-projection derivation requires the unique current delivery cycle of the relation');
  }

  let generation: MesFactEnvelope;
  try {
    generation = resolveCurrentAcceptedGeneration('slice-proof.projection', facts, stageId, cycleId);
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      fail('RESULT_BINDING_MISMATCH', `the current accepted Plan generation of stage ${JSON.stringify(stageId)} / cycle ${JSON.stringify(cycleId)} cannot be resolved: ${error.message}`);
    }
    throw error;
  }
  const generationBinding = generation.plan_binding;
  const currentBinding = generationBinding?.binding_stage === 'accepted' ? generationBinding : undefined;
  const planRef = currentBinding?.accepted_plan_ref;
  const planDigest = currentBinding?.plan_digest;
  if (currentBinding === undefined || typeof planRef !== 'string' || typeof planDigest !== 'string') {
    fail('RESULT_BINDING_MISMATCH', `the current accepted generation ${JSON.stringify(generation.fact_id)} carries no accepted Plan ref + digest — the projection has no identity`);
  }

  const succession: PlanSuccession = resolvePlanSuccession(facts, { planRef, planDigest });
  if (!succession.currentResolved) {
    fail(
      'PLAN_GAP',
      `the accepted-Plan succession chain of stage ${JSON.stringify(stageId)} / cycle ${JSON.stringify(cycleId)} cannot be resolved from the durable plan_acceptance relation — the pairwise previous / candidate generation identities are not provable`,
    );
  }
  const currentGeneration = succession.generations[0];
  if (
    currentGeneration === undefined ||
    currentGeneration.planRef !== planRef ||
    currentGeneration.planDigest !== planDigest ||
    (currentGeneration.verificationResultRef !== undefined &&
      currentBinding.verification_result_ref !== undefined &&
      currentGeneration.verificationResultRef !== currentBinding.verification_result_ref)
  ) {
    fail('RESULT_BINDING_MISMATCH', `the resolved current accepted generation ${JSON.stringify(currentGeneration?.verificationResultRef ?? '<none>')} does not match the current accepted binding ${JSON.stringify(currentBinding.verification_result_ref ?? '<none>')} — the projection identity is not provable`);
  }
  const predecessor = succession.directPredecessor;
  const predecessorGeneration = succession.generations[1];
  if (predecessor === undefined || predecessorGeneration === undefined) {
    fail(
      'PLAN_GAP',
      `the current accepted Plan generation ${planRef} / ${planDigest} has no direct predecessor in the durable plan_acceptance chain — a full previous / candidate projection cannot be derived`,
    );
  }
  if (predecessorGeneration.planRef !== predecessor.planRef || predecessorGeneration.planDigest !== predecessor.planDigest) {
    fail('PLAN_GAP', `the resolved direct predecessor accepted generation does not match the succession chain entry — the pairwise previous projection identity is not provable`);
  }

  const basisOf = (
    label: string,
    identity: {
      readonly planRef: string;
      readonly planDigest: string;
      readonly verificationResultRef?: string;
      readonly deliveryCycleId?: string;
    },
  ): string => {
    const basis = resolveAcceptedGenerationBasisHead(facts, stageId, identity);
    if (basis === undefined) {
      fail(
        'PLAN_GAP',
        `${label} (${identity.planRef} / ${identity.planDigest}) has no unique Plan-text Git basis in the same (stage, cycle) plan_acceptance relation — its exact blob has no read basis`,
      );
    }
    return basis;
  };
  const candidate: DerivedProjectionGeneration = {
    plan_ref: planRef,
    plan_digest: planDigest,
    git_basis_head: basisOf('the CURRENT accepted generation', {
      planRef,
      planDigest,
      verificationResultRef: currentBinding.verification_result_ref,
      deliveryCycleId: currentBinding.delivery_cycle_id,
    }),
  };
  const previous: DerivedProjectionGeneration = {
    plan_ref: predecessor.planRef,
    plan_digest: predecessor.planDigest,
    git_basis_head: basisOf('the DIRECT predecessor accepted generation', {
      planRef: predecessorGeneration.planRef,
      planDigest: predecessorGeneration.planDigest,
      verificationResultRef: predecessorGeneration.verificationResultRef,
      deliveryCycleId: predecessorGeneration.deliveryCycleId,
    }),
  };

  const head = readGitHead(gitRoot);
  const branch = readBranch(gitRoot);
  const gitBasis = { head, branch, worktree: '.' };
  const workId = resolveStageReviewWorkId(facts, stageId, cycleId, planRef, planDigest, currentBinding);
  const binding: ExecutionBinding = { plan_ref: planRef, work_id: workId, git_basis: gitBasis };

  const previousInput = deriveSide({ gitRoot, stageId, generation: previous, binding });
  const candidateInput = deriveSide({ gitRoot, stageId, generation: candidate, binding });

  // 提交=派生 (E2E-39 Case K): completed ids + accepted outcomes are the ONE
  // effective-outcome owner's output for the current Plan's own Tasks.
  const currentTaskIds = new Set(candidateInput.tasks.map((task) => task.task_id));
  let perTask;
  try {
    perTask = resolveEffectiveOutcomes(facts, { planRef, planDigest }, succession, predecessor).perTask;
  } catch (error) {
    fail(
      'PLAN_GAP',
      `the effective accepted outcome per Task cannot be resolved for stage ${JSON.stringify(stageId)} / cycle ${JSON.stringify(cycleId)}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const completedTaskIds: string[] = [];
  const acceptedOutcomes: ClassifySliceProofImpactInput['accepted_outcomes'][number][] = [];
  for (const [taskId, status] of perTask) {
    if (status.kind !== 'effective') continue;
    if (!currentTaskIds.has(taskId)) continue;
    completedTaskIds.push(taskId);
    try {
      acceptedOutcomes.push(toReplanAcceptedOutcomeInput(status.outcome));
    } catch (error) {
      fail(
        'PLAN_GAP',
        `the effective accepted outcome of Task ${JSON.stringify(taskId)} cannot be projected into the closed accepted_outcomes identity: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  completedTaskIds.sort();
  acceptedOutcomes.sort((left, right) => (left.task_id < right.task_id ? -1 : left.task_id > right.task_id ? 1 : 0));

  return {
    impact: {
      execution_binding: binding,
      previous: previousInput,
      candidate: candidateInput,
      completed_task_ids: completedTaskIds,
      accepted_outcomes: acceptedOutcomes,
    },
    previous,
    candidate,
    work_id: workId,
    git_basis: gitBasis,
  };
}

/**
 * The Stage-level Review Work identity the projection entry uses (contract §8):
 * exposed read-only so readiness / tests can re-read the SAME identity without
 * re-deriving the projection.
 */
export function deriveStageReviewWorkId(
  facts: readonly MesFactEnvelope[],
  stageId: string,
  cycleId: string,
  planRef: string,
  planDigest: string,
): string {
  let generation: MesFactEnvelope;
  try {
    generation = resolveCurrentAcceptedGeneration('slice-proof.projection', facts, stageId, cycleId);
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      fail(
        'RESULT_BINDING_MISMATCH',
        `the Stage Review-lane Work identity of stage ${JSON.stringify(stageId)} / cycle ${JSON.stringify(cycleId)} cannot resolve the current accepted generation: ${error.message}`,
      );
    }
    throw error;
  }
  const binding = generation.plan_binding;
  if (
    binding === undefined ||
    binding.binding_stage !== 'accepted' ||
    binding.accepted_plan_ref !== planRef ||
    binding.plan_digest !== planDigest
  ) {
    fail(
      'RESULT_BINDING_MISMATCH',
      `the current accepted generation ${JSON.stringify(generation.fact_id)} does not match the requested accepted Plan ${JSON.stringify(planRef)} / ${JSON.stringify(planDigest)} — the Stage Review-lane Work identity is not provable`,
    );
  }
  return resolveStageReviewWorkId(facts, stageId, cycleId, planRef, planDigest, binding);
}
