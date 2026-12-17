/**
 * @proofloop/runtime — three-layer slice proof binding projection seam
 * (S03-F-T01; PRD FR-013 / HP-002; E2E-10/11/18).
 *
 * This module is the ONLY PUBLIC classification entry for Slice replan impact:
 * it projects accepted Thin Plan facts (§4.1 shape) + MES work identity + Git
 * basis + a caller-provided resolved reference index into the mechanical
 * `classifyReplanImpact` previous/candidate snapshots (raw engine stays an
 * internal module — `vnext/replan-impact`; never re-exported here).
 *
 * Frozen three-layer fingerprints (no vague normalized placeholder):
 *
 *   SPN(x)        = canonical typed JSON — object keys sorted recursively by
 *                   UTF-16 code-unit order, arrays keep THEIR APPEARANCE ORDER
 *                   (no re-sort, no dedup) — implemented by the kernel's single
 *                   canonicalization (`canonicalJson`); digests are
 *                   SHA-256(UTF-8(SPN(fields))) = kernel `computeDigest`.
 *   stage_contract_digest    = SHA-256(SPN(stage_contract_fields))
 *   proof_boundary_digest(s) = SHA-256(SPN(slice_contract_fields(s)))
 *
 *   stage_contract_fields = stage-global facts ONLY:
 *   { stage_id, project_stage_map_ref, shared_forbidden_paths(顺序),
 *     default_required_skills(顺序), map_entry_facts } — slices/tasks are
 *     EXPLICITLY excluded so slice/task edits never flip the stage digest.
 *   map_entry_facts resolves the current Map row through the existing Map seam
 *   (`resolveStageMapEntry`) and normalizes its closed 7-field row
 *   { stage_id, outcome, boundary_rationale, depends_on, entry_criteria,
 *     exit_outcome, seam_downstream } — any Map row edit flips the stage digest
 *   (FR-013 Case 3); the `exit_outcome` cell is the row's canonical-ref cell
 *   (canonical-only, row order); missing/duplicate/invalid rows fail closed
 *   with PLAN_GAP semantics.
 *
 * Deterministic ref mapping (adapter-owned, no vague passthrough):
 *   - derived plan-internal descriptors per slice/task:
 *       goal_ref  = {kind:'goal',  ref:<plan-ref>#slice-<slice-id>}
 *       task_refs = {kind:'task',  ref:<plan-ref>#<task-id>}
 *     file_digest = SHA-256(plan file bytes at git basis), section_digest =
 *     SHA-256(SPN(slice/task block)). These plan-internal derived refs are
 *     shape-recognized by the engine and EXCLUDED from the Authority content
 *     delta / owner attribution (plan-file edits never leak stage-wide).
 *   - canonical authority/verification refs use the caller's resolved
 *     descriptor.kind (not the file path). Only PRD.md and the three core
 *     tech-spec files are admitted as Authority paths; supported kinds are
 *     acceptance/seam/oracle/risk plus stage-level goal. Authority task and
 *     proof_spec have no projection bucket here and fail closed.
 *     CONSUMED SET (H-7 / ADR-091): only ENTITY-FORM canonical Authority refs
 *     (`<Authority-file>#/entities/<id>`) are resolved, classed, indexed and
 *     listed in the stage authority set. A section anchor is a legal general
 *     canonical ref but not an entity ref, so it is excluded from that set (and
 *     from `tasks[].refs`) while it REMAINS a member of the frozen digest lists
 *     (`slice_level_digest.authority_refs`, `task_proof_digest.verification_refs`
 *     / `code_anchors`) through `isCitableCanonicalRef`; `.agents` bare refs / PO
 *     test identifiers / plan-internal non-derived refs / bare or non-canonical
 *     refs stay excluded
 *     from both faces. Sort within class ascending, dedup. Goal-kind refs are
 *     indexed and tracked in the stage authority set but own no Slice: their
 *     change fails closed to Stage-wide (never guessed task-local). Missing /
 *     mismatched / unsupported resolved descriptors fail closed with
 *     REPLAN.IMPACT_INPUT_INVALID (entity-form refs only — never a section
 *     anchor).
 *
 * Closed execution binding (sealed in this adapter): every projected snapshot
 * REQUIRED-fills `execution_binding` = { plan_ref, work_id, git_basis } and the
 * public classification entry enforces EXACT equality with the caller-provided
 * binding (plan_ref / work_id / git_basis all equal) — mismatch fails closed
 * with RESULT_BINDING_MISMATCH. The disposition snapshot_digest is the 40-hex
 * git-basis head of that binding.
 *
 * Reliable acceptance evidence (§2.0 impact basis / FR-013 / E2E-35 /
 * E2E-38): `ClassifySliceProofImpactInput.accepted_outcomes` is REQUIRED at
 * this public owner. It carries the re-readable accepted Result ref + payload
 * digest + original producer Work/Plan/Git/evidence provenance per completed
 * predecessor Task. A Task that would otherwise carry forward without a
 * matching entry fails closed as `EVIDENCE_INSUFFICIENT` (never auto
 * carry_forward). Carried Tasks echo that provenance in
 * `carry_forward_provenance` — reuse preserves the producer ownership instead
 * of copying a completion fact onto the consumer Work.
 *
 * Task obligation classification (S52 / E2E-38 U4): `TaskFacts.obligation_state`
 * is part of the Task proof boundary, so the projected `task_proof_digest`
 * compares it together with proof_obligation_ids /
 * code_anchors / verification_refs. A cross-generation
 * `EXISTING_SEAM` ⇄ `IMPLEMENTATION_MISSING` flip therefore moves that digest
 * and reaches the discriminator outside the seam-first early return. The field
 * stays OPTIONAL: the projection omits the key entirely for an absent value (an
 * explicit `key: undefined` would canonicalize as `null` and move every existing
 * digest literal), so an absent-vs-absent pair keeps the frozen digest
 * literal (existing fixtures unchanged). A present value must be one of the
 * closed set, else REPLAN.IMPACT_INPUT_INVALID; the rest of the digest formula
 * and the coarser section/file digest granularity are untouched.
 *
 * semantic_scope removal (S97 H-2 / `tech-spec/contracts.md#/entities/slice-proof-projection-input-contract`):
 * the dead U12 field is neither an input of this projection nor part of
 * `task_contract_fields` / the Task proof-boundary digest, so a Plan pair that
 * differs ONLY in that field's prose text projects an equal pair. The digest
 * formula change is carried together with the affected fixture literals; no
 * accepted durable fact or delivered Evidence is rewritten.
 *
 * Pure seam: reads no MES, writes no store, runs no Git commands. Tests live in
 * packages/runtime/test/slice-proof-binding.test.ts (PO-S03-F-01 / F-02).
 */
import {
  computeDigest,
  sha256Hex,
  validateVNextReferenceIndex,
  type VNextReferenceDescriptor,
  type VNextReferenceIndex,
} from '@proofloop/kernel';
import { isCanonicalAuthorityRef, isCanonicalRootRelativeRef } from '../mes/binding';
import type { PlanTaskObligationState } from './plan-task-graph';
import {
  resolveStageMapEntry,
  StageMapResolutionError,
} from '../vnext/stage-map';
import {
  classifyReplanImpact,
  type ReplanAcceptedOutcomeInput,
  type ReplanExecutionBindingGitBasis,
  type ReplanExecutionBindingInput,
  type ReplanPlanSnapshotInput,
  type ReplanProofIndexInput,
  type ReplanRiskBindingInput,
  type ReplanSliceContractInput,
  type ReplanTaskContractInput,
  type ReplanStageContractInput,
} from '../vnext/replan-impact';

/** Closed execution binding: accepted Plan ref + MES work identity + Git basis. */
export interface ExecutionBinding {
  readonly plan_ref: string;
  readonly work_id: string;
  readonly git_basis: ReplanExecutionBindingGitBasis;
}

/** Thin-Plan execution scope block (§4.1), mirrored from the accepted Plan. */
export interface SliceProofExecutionScope {
  readonly kind: 'implementation' | 'evidence-only';
  readonly code_paths: readonly string[];
  readonly test_paths: readonly string[];
  readonly forbidden_paths: readonly string[];
}

/** Accepted Thin-Plan task block facts consumed by the projection. */
export interface TaskFacts {
  readonly task_id: string;
  readonly slice_id: string;
  readonly goal: string;
  readonly dependencies: readonly string[];
  /**
   * (S133-A-T01 / `tech-spec/contracts.md#/entities/slice-dependency-and-task-order`)
   * Declaration-presence facts of the two retained historical Task-level edge
   * fields, carried from the accepted-plan-reader's digest-verified parse so a
   * full projection distinguishes an explicit empty declaration from an absent
   * one. OPTIONAL: absent on legacy direct callers means the historical default
   * (declared `dependencies`, no `blocked_by`), keeping existing digest literals
   * unchanged; only `dependencies_declared === false` and a declared `blocked_by`
   * enter the closed proof boundary.
   */
  readonly dependencies_declared?: boolean;
  /** `null` ⇒ no `blocked_by` declaration; array ⇒ declared list (may be empty). */
  readonly blocked_by?: readonly string[] | null;
  readonly blocked_by_declared?: boolean;
  readonly required_skills: readonly string[];
  readonly proof_obligation_ids: readonly string[];
  readonly execution_scope: SliceProofExecutionScope;
  readonly code_anchors: readonly string[];
  readonly verification_refs: readonly string[];
  /**
   * Closed Task obligation classification as read from the accepted Plan
   * (S52 / E2E-38 U4). OPTIONAL: absent means "not carried by this side" and
   * the projected `task_proof_digest` then omits the key, so the frozen digest
   * literal of existing callers is unchanged. A present value outside
   * the closed set fails closed with REPLAN.IMPACT_INPUT_INVALID.
   */
  readonly obligation_state?: PlanTaskObligationState;
}

/** Accepted Thin-Plan slice block facts consumed by the projection. */
export interface SliceFacts {
  readonly slice_id: string;
  readonly goal: string;
  readonly depends_on: readonly string[];
  readonly authority_refs: readonly string[];
  readonly task_ids: readonly string[];
}

/**
 * One side (previous / candidate) of the projection input — the accepted Thin
 * Plan facts + MES work identity + Git basis + resolved reference index, all
 * read at the caller's git basis (caller supplies file text; this seam never
 * reads the worktree itself).
 */
export interface SliceProofProjectionInput {
  readonly stage_id: string;
  /** Root-relative accepted Thin Plan ref (stable ref of the accepted Plan). */
  readonly plan_ref: string;
  /** 64-hex plan digest from the MES plan_binding. */
  readonly plan_digest: string;
  /** Plan file bytes at the git basis (for derived descriptor file_digest). */
  readonly plan_markdown: string;
  /** Current Map artifact text at the git basis. */
  readonly map_markdown: string;
  /** `<delivery/project-stage-map.md>#<stage-id>` binding of the Map row. */
  readonly project_stage_map_ref: string;
  readonly shared_forbidden_paths: readonly string[];
  readonly default_required_skills: readonly string[];
  readonly slices: readonly SliceFacts[];
  readonly tasks: readonly TaskFacts[];
  /** Caller-provided resolved reference index (kernel shape). */
  readonly resolved_reference_index: VNextReferenceIndex;
  readonly work_id: string;
  readonly git_basis: ReplanExecutionBindingGitBasis;
}

/** Typed fail-closed error of the binding seam (§7 outcomes). */
export type SliceProofBindingErrorCode =
  | 'PLAN_GAP'
  | 'REPLAN.IMPACT_INPUT_INVALID'
  | 'RESULT_BINDING_MISMATCH';

export class SliceProofBindingError extends Error {
  readonly code: SliceProofBindingErrorCode;
  constructor(code: SliceProofBindingErrorCode, message: string) {
    super(message);
    this.name = 'SliceProofBindingError';
    this.code = code;
  }
}

export interface ClassifySliceProofImpactInput {
  /** Caller-authoritative closed execution binding (current lane). */
  readonly execution_binding: ExecutionBinding;
  readonly previous: SliceProofProjectionInput;
  readonly candidate: SliceProofProjectionInput;
  readonly completed_task_ids: readonly string[];
  /**
   * Reliable accepted-outcome evidence index (§2.0 impact basis). REQUIRED at
   * this public owner: a Task that would carry forward without a matching
   * re-readable acceptance conclusion fails closed as EVIDENCE_INSUFFICIENT
   * (never auto carry_forward). Legacy raw-engine fixtures may omit it; the
   * production projection owner does not.
   */
  readonly accepted_outcomes: readonly ReplanAcceptedOutcomeInput[];
}

// ---------------------------------------------------------------------------
// Deterministic helpers
// ---------------------------------------------------------------------------

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const GIT_HEAD_HEX_RE = /^[a-f0-9]{40}$/;
const ACCEPTANCE_PATH = 'tech-spec/acceptance.md';
const CONTRACTS_PATH = 'tech-spec/contracts.md';
const ARCHITECTURE_PATH = 'tech-spec/architecture.md';
const PRD_PATH = 'PRD.md';

type CanonicalClass = 'acceptance' | 'goal' | 'risk' | 'seam' | 'oracle';

/**
 * Canonical refs only: `path#section`, root-relative, no whitespace, not an
 * `.agents` ref, not a PO test identifier, and not plan-internal (path equals
 * the plan ref). Everything else (bare paths, `.agents` file refs, PO ids,
 * plan-internal non-derived refs, non-canonical strings) is excluded.
 */
export function isCitableCanonicalRef(ref: string, planRef: string): boolean {
  if (!isCanonicalAuthorityRef(ref)) return false;
  const hash = ref.indexOf('#');
  const section = ref.slice(hash + 1);
  if (ref.slice(0, hash).startsWith('.agents')) return false;
  if (/^PO-S\d+/.test(section)) return false;
  if (ref.slice(0, hash) === planRef) return false; // plan-internal non-derived ref
  return true;
}

const ENTITY_ANCHOR_PREFIX = '/entities/';

/**
 * The CONSUMED SET of the full projection (`tech-spec/contracts.md#/entities/slice-proof-projection-input-contract`
 * H-7 consumed-set closure, ADR-091): an entity-form canonical Authority ref
 * `<Authority-file>#/entities/<id>`.
 *
 * A section anchor (`<Authority-file>#<section/heading>`) is a LEGAL general
 * canonical ref and a legal Plan authoring / prose pointer, but it has no marker
 * identity — it is NOT an entity ref. It therefore stays a member of the digest
 * lists (`isCitableCanonicalRef`, frozen H-5 formulas) and is EXCLUDED here from
 * the resolution index, the reference-binding buckets and the per-Task resolvable
 * ref set. That exclusion is an explicit closed-set rule: never a fail-closed
 * case, never a silent degradation, and never a section-level parse / heading
 * digest / second resolution surface.
 *
 * The existing fail-closed rules of an entity-form ref (missing / duplicate
 * marker, unsupported kind, unreadable file) are unchanged.
 */
export function isEntityFormAuthorityRef(ref: string, planRef: string): boolean {
  if (!isCitableCanonicalRef(ref, planRef)) return false;
  const section = ref.slice(ref.indexOf('#') + 1);
  if (!section.startsWith(ENTITY_ANCHOR_PREFIX)) return false;
  return section.length > ENTITY_ANCHOR_PREFIX.length;
}

/** Path is an Authority allowlist; only the resolved descriptor owns the kind. */
function classifyRef(ref: string, desc: VNextReferenceDescriptor): CanonicalClass {
  const path = ref.slice(0, ref.indexOf('#'));
  if (path !== ACCEPTANCE_PATH && path !== PRD_PATH && path !== ARCHITECTURE_PATH && path !== CONTRACTS_PATH) {
    throw new SliceProofBindingError(
      'REPLAN.IMPACT_INPUT_INVALID',
      `canonical ref ${JSON.stringify(ref)} has no allowed Authority path`,
    );
  }
  if (desc.ref !== ref) {
    throw new SliceProofBindingError(
      'REPLAN.IMPACT_INPUT_INVALID',
      `resolved descriptor ref ${JSON.stringify(desc.ref)} does not equal requested ref ${JSON.stringify(ref)}`,
    );
  }
  switch (desc.kind) {
    case 'acceptance':
    case 'goal':
    case 'risk':
    case 'seam':
    case 'oracle':
      return desc.kind;
    default:
      throw new SliceProofBindingError(
        'REPLAN.IMPACT_INPUT_INVALID',
        `resolved descriptor kind ${JSON.stringify(desc.kind)} for ${JSON.stringify(ref)} has no Authority proof projection`,
      );
  }
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function canonicalOnly(values: readonly string[], planRef: string): string[] {
  return [...new Set(values.filter((v) => isCitableCanonicalRef(v, planRef)))];
}

/**
 * The CONSUMED SET of one ref list: entity-form canonical Authority refs only.
 * Used for every face that must RESOLVE a ref (reference index, reference-binding
 * buckets, per-Task `refs`), never for the frozen digest lists.
 */
function entityFormOnly(values: readonly string[], planRef: string): string[] {
  return [...new Set(values.filter((v) => isEntityFormAuthorityRef(v, planRef)))];
}

/** Row-order tokenization of an opaque Map authority-refs cell. */
function mapCellCanonicalRefs(cell: string): string[] {
  return cell
    .split(/[；、，,;\s]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && isCanonicalAuthorityRef(t));
}

// ---------------------------------------------------------------------------
// Frozen SPN digest formulas (S03-F-T01)
// ---------------------------------------------------------------------------

/** `task_contract_fields(task)` as a typed object (SPN block). */
function taskContractBlock(task: TaskFacts, planRef: string): Record<string, unknown> {
  return {
    task_id: task.task_id,
    goal: task.goal,
    dependencies: [...task.dependencies],
    required_skills: [...task.required_skills],
    proof_obligation_ids: [...task.proof_obligation_ids],
    execution_scope: {
      kind: task.execution_scope.kind,
      code_paths: [...task.execution_scope.code_paths],
      test_paths: [...task.execution_scope.test_paths],
    },
    code_anchors: [...canonicalOnly(task.code_anchors, planRef)],
    verification_refs: [...canonicalOnly(task.verification_refs, planRef)],
  };
}

/** `slice_contract_fields(slice)` as a typed object (SPN block). */
function sliceContractBlock(
  slice: SliceFacts,
  tasks: readonly TaskFacts[],
  planRef: string,
): Record<string, unknown> {
  const byId = new Map(tasks.map((t) => [t.task_id, t]));
  const taskBlocks = slice.task_ids.map((taskId) => {
    const task = byId.get(taskId);
    if (task === undefined) {
      throw new SliceProofBindingError(
        'REPLAN.IMPACT_INPUT_INVALID',
        `slice ${JSON.stringify(slice.slice_id)} references unknown task ${JSON.stringify(taskId)}, or the task is not bound to this slice`,
      );
    }
    if (task.slice_id !== slice.slice_id) {
      throw new SliceProofBindingError(
        'REPLAN.IMPACT_INPUT_INVALID',
        `task ${JSON.stringify(taskId)} is declared in slice ${JSON.stringify(task.slice_id)} but listed in slice ${JSON.stringify(slice.slice_id)} task_ids`,
      );
    }
    return taskContractBlock(task, planRef);
  });
  return {
    slice_id: slice.slice_id,
    goal: slice.goal,
    depends_on: [...slice.depends_on],
    authority_refs: [...canonicalOnly(slice.authority_refs, planRef)],
    tasks: taskBlocks,
  };
}

// ---------------------------------------------------------------------------
// Projection
// ---------------------------------------------------------------------------

function assertSha256Hex(value: unknown, name: string): void {
  if (typeof value !== 'string' || !SHA256_HEX_RE.test(value)) {
    throw new SliceProofBindingError(
      'REPLAN.IMPACT_INPUT_INVALID',
      `${name} must be a 64-hex sha256 digest`,
    );
  }
}

function assertGitHead(value: unknown, name: string): void {
  if (typeof value !== 'string' || !GIT_HEAD_HEX_RE.test(value)) {
    throw new SliceProofBindingError(
      'REPLAN.IMPACT_INPUT_INVALID',
      `${name} must be a 40-hex git head`,
    );
  }
}

function assertNonEmptyString(value: unknown, name: string): void {
  if (typeof value !== 'string' || value.length === 0) {
    throw new SliceProofBindingError(
      'REPLAN.IMPACT_INPUT_INVALID',
      `${name} must be a non-empty string`,
    );
  }
}

/** Closed Task obligation classification set (.agents/contracts/brain/automation/planning-owner.md#/entities/thin-plan-machine-contract §4.1.1). */
const PLAN_TASK_OBLIGATION_STATES: readonly PlanTaskObligationState[] = [
  'IMPLEMENTATION_MISSING',
  'EXISTING_SEAM',
];

/**
 * Close one Task's obligation classification for the proof digest (S52 /
 * E2E-38 U4). Absent stays `undefined` and the projection then omits the digest
 * key entirely, so an absent-vs-absent pair keeps the frozen digest literal. A present
 * value must be in the closed set; anything else (JS callers, deserialized
 * shapes) fails closed instead of being silently ignored.
 */
function taskObligationState(task: TaskFacts): PlanTaskObligationState | undefined {
  const raw: unknown = task.obligation_state;
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !(PLAN_TASK_OBLIGATION_STATES as readonly string[]).includes(raw)) {
    throw new SliceProofBindingError(
      'REPLAN.IMPACT_INPUT_INVALID',
      `task ${JSON.stringify(task.task_id)} obligation_state ${JSON.stringify(raw)} is not the closed IMPLEMENTATION_MISSING | EXISTING_SEAM value`,
    );
  }
  return raw as PlanTaskObligationState;
}

/**
 * Deterministically derive the closed snapshot descriptor for one accepted
 * Plan side. Never reads files / MES / Git: the caller supplies the plan
 * bytes, the Map text and the resolved reference index at the git basis.
 */
export function projectSliceProofSnapshot(
  side: SliceProofProjectionInput,
  binding: ExecutionBinding,
): ReplanPlanSnapshotInput {
  assertNonEmptyString(side.stage_id, 'stage_id');
  assertNonEmptyString(side.plan_ref, 'plan_ref');
  assertSha256Hex(side.plan_digest, 'plan_digest');
  assertNonEmptyString(side.plan_markdown, 'plan_markdown');
  assertNonEmptyString(side.map_markdown, 'map_markdown');
  assertNonEmptyString(side.project_stage_map_ref, 'project_stage_map_ref');
  assertNonEmptyString(side.work_id, 'work_id');
  assertGitHead(side.git_basis.head, 'git_basis.head');
  assertNonEmptyString(side.git_basis.branch, 'git_basis.branch');
  assertNonEmptyString(side.git_basis.worktree, 'git_basis.worktree');

  // Map row resolution (existing seam, PLAN_GAP fail-closed semantics).
  let entry;
  try {
    entry = resolveStageMapEntry(side.map_markdown, side.project_stage_map_ref);
  } catch (error) {
    if (error instanceof StageMapResolutionError) {
      throw new SliceProofBindingError('PLAN_GAP', `Map entry resolution failed: ${error.message}`);
    }
    throw error;
  }
  if (entry.stage_id !== side.stage_id) {
    throw new SliceProofBindingError(
      'PLAN_GAP',
      `Map entry stage ${JSON.stringify(entry.stage_id)} does not equal plan stage_id ${JSON.stringify(side.stage_id)}`,
    );
  }

  // --- stage_contract_fields (stage-global facts only; slices/tasks excluded) ---
  // --- stage_contract_fields (stage-global facts only; slices/tasks excluded) ---
  // The Map row is the closed 7-field §4.0 form; every raw cell participates in
  // the frozen digest, so ANY row edit moves `stage_contract_digest` (FR-013
  // Case 3). The canonical-ref cell of that form is `exit outcome` (where the
  // Stage cites the acceptance anchors it exits on); it feeds owner attribution
  // exactly as the legacy `Authority refs` cell did.
  const mapEntryFacts = {
    stage_id: entry.stage_id,
    outcome: entry.outcome,
    boundary_rationale: entry.boundary_rationale,
    depends_on: entry.depends_on,
    entry_criteria: entry.entry_criteria,
    exit_outcome: entry.exit_outcome,
    seam_downstream: entry.seam_downstream,
  };
  const mapAuthorityRefs = mapCellCanonicalRefs(entry.exit_outcome);
  const stageContractFields = {
    stage_id: side.stage_id,
    project_stage_map_ref: side.project_stage_map_ref,
    shared_forbidden_paths: [...side.shared_forbidden_paths],
    default_required_skills: [...side.default_required_skills],
    map_entry_facts: mapEntryFacts,
  };
  const stageContractDigest = computeDigest(stageContractFields);

  // Re-readable stage-global semantics behind the digest (HP-002 / E2E-38):
  // the classifier attributes a stage_contract_digest delta through these
  // facts instead of the opaque hash — Map-entry Authority refs by owner,
  // stage-global requirement/execution fields to the whole Stage boundary, and
  // an identity-only Map-source re-spelling to nothing.
  const stageContractSemantics: ReplanStageContractInput = {
    project_stage_map_ref: side.project_stage_map_ref,
    goal_digest: computeDigest(entry.outcome),
    entry_criteria_digest: computeDigest(entry.entry_criteria),
    boundary_rationale_digest: computeDigest(entry.boundary_rationale),
    seam_downstream_digest: computeDigest(entry.seam_downstream),
    stage_depends_on: entry.depends_on,
    map_authority_refs: mapAuthorityRefs,
    shared_forbidden_paths: [...side.shared_forbidden_paths],
    default_required_skills: [...side.default_required_skills],
  };

  // --- per-slice contract blocks + deterministic ref mapping ---
  const sliceById = new Map(side.slices.map((s) => [s.slice_id, s]));
  const tasksBySlice = new Map<string, TaskFacts[]>();
  for (const t of side.tasks) {
    if (!sliceById.has(t.slice_id)) {
      throw new SliceProofBindingError(
        'REPLAN.IMPACT_INPUT_INVALID',
        `task ${JSON.stringify(t.task_id)} declares unknown slice ${JSON.stringify(t.slice_id)}`,
      );
    }
    const list = tasksBySlice.get(t.slice_id) ?? [];
    list.push(t);
    tasksBySlice.set(t.slice_id, list);
  }
  for (const slice of side.slices) {
    const bound = tasksBySlice.get(slice.slice_id) ?? [];
    const boundIds = new Set(bound.map((t) => t.task_id));
    if (slice.task_ids.length === 0 || slice.task_ids.some((id) => !boundIds.has(id))) {
      throw new SliceProofBindingError(
        'REPLAN.IMPACT_INPUT_INVALID',
        `slice ${JSON.stringify(slice.slice_id)} task_ids must be a non-empty subset of its declared tasks in plan order`,
      );
    }
  }

  // Ref source = slice authority_refs + task verification_refs, FILTERED to the
  // H-7 consumed set (entity-form). Section anchors are legal declarations but
  // contribute no descriptor, no binding bucket and no authority id.
  const stageCanonical = new Map<string, CanonicalClass>();
  const sliceAcceptance = new Map<string, string[]>();
  const sliceSeam = new Map<string, string[]>();
  const sliceOracle = new Map<string, string[]>();
  const sliceRisk = new Map<string, string[]>();
  const addClassed = (sliceId: string, ref: string): void => {
    if (!isEntityFormAuthorityRef(ref, side.plan_ref)) return;
    const desc = side.resolved_reference_index[ref];
    if (desc === undefined || desc === null || typeof desc !== 'object' || Array.isArray(desc)) {
      throw new SliceProofBindingError(
        'REPLAN.IMPACT_INPUT_INVALID',
        `resolved reference index is missing descriptor for canonical ref ${JSON.stringify(ref)}`,
      );
    }
    const cls = classifyRef(ref, desc);
    stageCanonical.set(ref, cls);
    const bucket =
      cls === 'acceptance' ? sliceAcceptance : cls === 'seam' ? sliceSeam :
      cls === 'oracle' ? sliceOracle : cls === 'risk' ? sliceRisk : null;
    if (bucket === null) return; // goal-kind Authority refs stay stage-level
    const list = bucket.get(sliceId) ?? [];
    list.push(ref);
    bucket.set(sliceId, list);
  };
  for (const slice of side.slices) {
    for (const ref of slice.authority_refs) addClassed(slice.slice_id, ref);
    for (const t of side.tasks) {
      if (t.slice_id !== slice.slice_id) continue;
      for (const ref of t.verification_refs) addClassed(slice.slice_id, ref);
    }
  }

  // Every classed canonical ref must resolve in the caller's index (fail-closed).
  const referenceIndex: Record<string, VNextReferenceDescriptor> = {};
  for (const ref of stageCanonical.keys()) {
    referenceIndex[ref] = side.resolved_reference_index[ref];
  }

  // Derived plan-internal descriptors (goal/task refs).
  const planFileDigest = sha256Hex(side.plan_markdown);
  const derivedGoalRefs = new Map<string, string>(); // sliceId -> ref id
  const derivedTaskRefs = new Map<string, string>(); // taskId -> ref id
  for (const slice of side.slices) {
    const goalRef = `${side.plan_ref}#slice-${slice.slice_id}`;
    derivedGoalRefs.set(slice.slice_id, goalRef);
    const sliceBlock = sliceContractBlock(slice, side.tasks, side.plan_ref);
    referenceIndex[goalRef] = {
      kind: 'goal',
      ref: goalRef,
      file_digest: planFileDigest,
      section_digest: computeDigest(sliceBlock),
    };
    for (const taskId of slice.task_ids) {
      const taskRef = `${side.plan_ref}#${taskId}`;
      derivedTaskRefs.set(taskId, taskRef);
      const task = side.tasks.find((t) => t.task_id === taskId)!;
      referenceIndex[taskRef] = {
        kind: 'task',
        ref: taskRef,
        file_digest: planFileDigest,
        section_digest: computeDigest(taskContractBlock(task, side.plan_ref)),
      };
    }
  }

  // Assembled index still passes the kernel validator (incl. generated ones).
  try {
    validateVNextReferenceIndex(referenceIndex);
  } catch (error) {
    throw new SliceProofBindingError(
      'REPLAN.IMPACT_INPUT_INVALID',
      `assembled reference index failed vNext validation: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // --- engine slice contracts (proof_index + derived digests) ---
  const slices: ReplanSliceContractInput[] = side.slices.map((slice) => {
    const achievement = sliceAcceptance.get(slice.slice_id) ?? [];
    const seam = sliceSeam.get(slice.slice_id) ?? [];
    const risk = sliceRisk.get(slice.slice_id) ?? [];
    const oracle = sliceOracle.get(slice.slice_id) ?? [];
    const proofIndex: ReplanProofIndexInput = {
      slice_id: slice.slice_id,
      goal_ref: derivedGoalRefs.get(slice.slice_id)!,
      task_refs: slice.task_ids.map((id) => derivedTaskRefs.get(id)!),
      acceptance_refs: uniqueSorted(achievement),
      seam_refs: uniqueSorted(seam),
      oracle_refs: uniqueSorted(oracle),
      risk_refs: uniqueSorted(risk).map(
        (refId): ReplanRiskBindingInput => ({
          ref_id: refId,
          applies_to_acceptance_refs: [],
          applies_to_seam_refs: [],
        }),
      ),
    };
    return {
      slice_id: slice.slice_id,
      slice_contract_digest: computeDigest(sliceContractBlock(slice, side.tasks, side.plan_ref)),
      // Slice-LEVEL proof-boundary digest (engine cv-1 guard): the slice's
      // OWN contract fields WITHOUT task blocks — goal / depends_on /
      // authority refs — so a slice-level boundary change is visible even
      // when a same-slice task goal/contract also changed (the engine
      // compares it before the changedSlices mask).
      slice_level_digest: computeDigest({
        slice_id: slice.slice_id,
        goal: slice.goal,
        depends_on: [...slice.depends_on],
        authority_refs: [...canonicalOnly(slice.authority_refs, side.plan_ref)],
      }),
      depends_on: [...slice.depends_on],
      required_skills: [],
      evidence_path: `delivery/stages/${side.stage_id}/evidence/${slice.slice_id}.md`,
      proof_index: proofIndex,
      task_ids: [...slice.task_ids],
    };
  });

  const tasks: ReplanTaskContractInput[] = side.tasks.map((t) => {
    // Task-LEVEL proof-boundary digest (cv-1-recheck-1): the task's
    // proof-boundary fields that are NOT part of the ordinary task contract
    // digest. The engine compares it per task per slice UNCONDITIONALLY so a
    // completed predecessor's boundary change forces slice-wide invalidation
    // even when another same-slice task has an ordinary change. The obligation
    // classification belongs to that boundary (S52 / E2E-38 U4): an
    // EXISTING_SEAM ⇄ IMPLEMENTATION_MISSING flip must move this digest and
    // reach the discriminator outside the seam-first early return.
    const proofBoundary: Record<string, unknown> = {
      proof_obligation_ids: [...t.proof_obligation_ids],
      code_anchors: [...canonicalOnly(t.code_anchors, side.plan_ref)],
      verification_refs: [...canonicalOnly(t.verification_refs, side.plan_ref)],
    };
    // (S133-A-T01) Declaration presence of the two retained historical Task
    // edge fields stays inside the closed proof boundary: an ABSENT
    // `dependencies` declaration is encoded explicitly while the declared
    // shape keeps its pre-existing literal, and a declared `blocked_by`
    // (including the explicit empty table) is carried as its declared list.
    if (t.dependencies_declared === false) proofBoundary.dependencies_declared = false;
    if (t.blocked_by_declared === true || (t.blocked_by !== undefined && t.blocked_by !== null)) {
      proofBoundary.blocked_by = [...(t.blocked_by ?? [])];
    }
    // An absent classification stays ABSENT, never `key: undefined`: the frozen
    // canonicalization renders an explicit undefined as `null`, which would
    // move the digest literal of every existing caller. Absent-vs-absent keeps
    // the pre-merge literal (both-sides-default equivalence).
    const obligationState = taskObligationState(t);
    if (obligationState !== undefined) proofBoundary.obligation_state = obligationState;
    return {
      task_id: t.task_id,
      slice_id: t.slice_id,
      goal: t.goal,
      // Resolvable reference set (H-7 consumed set): entity-form only. A section
      // anchor stays in `task_proof_digest.verification_refs` (digest list) but
      // is never a reference-index / binding entry here.
      refs: uniqueSorted(entityFormOnly(t.verification_refs, side.plan_ref)),
      dependencies: [...t.dependencies],
      required_skills: [...t.required_skills],
      execution_scope: {
        kind: t.execution_scope.kind,
        code_paths: [...t.execution_scope.code_paths],
        test_paths: [...t.execution_scope.test_paths],
        forbidden_paths: [...t.execution_scope.forbidden_paths],
      },
      task_proof_digest: computeDigest(proofBoundary),
    };
  });

  const executionBinding: ReplanExecutionBindingInput = {
    plan_ref: binding.plan_ref,
    work_id: binding.work_id,
    git_basis: binding.git_basis,
  };

  return {
    stage_id: side.stage_id,
    plan_ref: side.plan_ref,
    plan_digest: side.plan_digest,
    stage_contract_digest: stageContractDigest,
    stage_contract_semantics: stageContractSemantics,
    snapshot_digest: side.git_basis.head,
    authority_ref_ids: uniqueSorted([...stageCanonical.keys()]),
    reference_index: referenceIndex,
    slices,
    tasks,
    execution_binding: executionBinding,
  };
}

function assertBindingShape(binding: ExecutionBinding): void {
  // Closed top-level field set (cv-1-recheck-2): only plan_ref / work_id /
  // git_basis are legal; any unknown key fails closed before projection.
  const allowedTopLevel = new Set(['plan_ref', 'work_id', 'git_basis']);
  for (const key of Object.keys(binding)) {
    if (!allowedTopLevel.has(key)) {
      throw new SliceProofBindingError(
        'RESULT_BINDING_MISMATCH',
        `execution_binding contains unknown top-level field ${JSON.stringify(key)}`,
      );
    }
  }
  if (typeof binding.git_basis !== 'object' || binding.git_basis === null || Array.isArray(binding.git_basis)) {
    throw new SliceProofBindingError(
      'RESULT_BINDING_MISMATCH',
      'execution_binding.git_basis must be a closed object',
    );
  }
  const allowedGit = new Set(['head', 'branch', 'worktree']);
  for (const key of Object.keys(binding.git_basis)) {
    if (!allowedGit.has(key)) {
      throw new SliceProofBindingError(
        'RESULT_BINDING_MISMATCH',
        `execution_binding.git_basis contains unknown field ${JSON.stringify(key)}`,
      );
    }
  }
  // plan_ref must be a canonical root-relative accepted Plan ref — absolute
  // / non-canonical refs fail closed (cv-1-recheck-2).
  assertNonEmptyString(binding.plan_ref, 'execution_binding.plan_ref');
  if (!isCanonicalRootRelativeRef(binding.plan_ref)) {
    throw new SliceProofBindingError(
      'RESULT_BINDING_MISMATCH',
      `execution_binding.plan_ref ${JSON.stringify(binding.plan_ref)} must be a canonical root-relative accepted Plan ref`,
    );
  }
  assertNonEmptyString(binding.work_id, 'execution_binding.work_id');
  assertGitHead(binding.git_basis.head, 'execution_binding.git_basis.head');
  assertNonEmptyString(binding.git_basis.branch, 'execution_binding.git_basis.branch');
  assertNonEmptyString(binding.git_basis.worktree, 'execution_binding.git_basis.worktree');
}

/**
 * The ONLY public classification entry. Projects both sides REQUIRED-filling
 * `execution_binding` and enforces EXACT equality with the caller-provided
 * binding against the candidate side (the current lane execution basis):
 * plan_ref / work_id / git_basis must all equal — otherwise
 * RESULT_BINDING_MISMATCH (no wrap, never guessed).
 */
export function classifySliceProofImpact(
  input: ClassifySliceProofImpactInput,
): ReturnType<typeof classifyReplanImpact> {
  assertBindingShape(input.execution_binding);
  // The public owner REQUIRES the reliable accepted-outcome evidence index; a
  // JS caller omitting it would otherwise bypass the §2.0 gate. Fail closed.
  if (!Array.isArray(input.accepted_outcomes)) {
    throw new SliceProofBindingError(
      'REPLAN.IMPACT_INPUT_INVALID',
      'accepted_outcomes is required at the public slice-proof classification owner',
    );
  }
  const binding = input.execution_binding;
  // Candidate is the current execution binding: exact equality enforced.
  if (binding.plan_ref !== input.candidate.plan_ref) {
    throw new SliceProofBindingError(
      'RESULT_BINDING_MISMATCH',
      `execution_binding.plan_ref ${JSON.stringify(binding.plan_ref)} must equal candidate plan_ref ${JSON.stringify(input.candidate.plan_ref)}`,
    );
  }
  if (binding.work_id !== input.candidate.work_id) {
    throw new SliceProofBindingError(
      'RESULT_BINDING_MISMATCH',
      `execution_binding.work_id ${JSON.stringify(binding.work_id)} must equal candidate work_id ${JSON.stringify(input.candidate.work_id)}`,
    );
  }
  if (
    binding.git_basis.head !== input.candidate.git_basis.head ||
    binding.git_basis.branch !== input.candidate.git_basis.branch ||
    binding.git_basis.worktree !== input.candidate.git_basis.worktree
  ) {
    throw new SliceProofBindingError(
      'RESULT_BINDING_MISMATCH',
      'execution_binding.git_basis must exactly equal candidate git_basis',
    );
  }

  const previousSnapshot = projectSliceProofSnapshot(input.previous, binding);
  const candidateSnapshot = projectSliceProofSnapshot(input.candidate, binding);
  return classifyReplanImpact({
    previous: previousSnapshot,
    candidate: candidateSnapshot,
    completed_task_ids: [...input.completed_task_ids],
    accepted_outcomes: [...input.accepted_outcomes],
  });
}