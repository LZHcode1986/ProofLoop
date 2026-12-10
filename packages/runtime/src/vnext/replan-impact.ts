/**
 * S14-A-T01 — Runtime replan impact classifier.
 *
 * Mechanical before/after accepted Thin Plan snapshot + dependency closure
 * classification over the CLOSED four-state impact scope (整改方案 §8.1):
 *
 *   - task-local      changed Task + same-slice successors + downstream
 *                     closure; completed Tasks strictly before the change
 *                     point with an identical contract digest carry forward;
 *   - slice-wide      PRECISE: target Slices + transitive downstream Slices
 *                     only — never the whole Stage by default; completed
 *                     Tasks outside the affected region carry forward;
 *   - stage-wide      only a global Stage boundary change that CANNOT be
 *                     attributed to a PROPER Slice region invalidates every
 *                     execution fact of the current Stage: an unowned Authority
 *                     delta, an attributable region covering every declared
 *                     Slice, or a re-read stage-global requirement/execution
 *                     field (Map goal/entry_criteria/depends_on,
 *                     shared_forbidden_paths, default_required_skills) that
 *                     applies to every Slice. An opaque `stage_contract_digest`
 *                     delta is NEVER a trigger by itself (HP-002 "不以 ...
 *                     digest 单独失效" / E2E-38 "仅 global digest 改变全重跑"):
 *                     the engine re-reads the stage-global semantic facts and
 *                     attributes them (Map Authority refs follow the normal
 *                     owner attribution). When a changed digest has no
 *                     re-readable semantics the impact is unprovable and fails
 *                     closed as STAGE_CONTRACT_UNPROVABLE instead of silently
 *                     carrying every Task forward;
 *   - unresolved      unprovable dependency closure fails closed, never
 *                     guessed as task-local.
 *
 * The classifier derives every derived set itself
 * (changed/carry_forward/invalidated) — caller-supplied derived facts are
 * structurally impossible (HP-021 forbidden shortcut). See
 * tech-spec/architecture.md §7 Hard Parts and Risk Register
 * (HP-002 Replan impact / three-layer binding) and
 * `.agents/contracts/brain/automation/planning-owner.md#/entities/thin-plan-machine-contract` / `.agents/contracts/brain/automation/execution.md#/entities/jit-work-packet` plus `.agents/contracts/brain/automation/execution.md#/entities/stage-readiness`.
 *
 * Inputs are pure operational facts: an accepted Thin Plan snapshot (stage_id,
 * plan_ref, plan_digest, stage_contract_digest + stage_contract_semantics,
 * Git-basis snapshot_digest, authority refs, reference index, Slices, Tasks)
 * plus `completed_task_ids` as MES operational facts supplied to this classifier.
 * pure function: it does not read or write MES and never decides routing.
 */
import { computeDigest } from '@proofloop/kernel';
import { isCanonicalRootRelativeRef } from '../mes/binding';
import type { VNextExecutionScope } from '@proofloop/kernel';

/** Closed four-state impact scope (整改方案 §8.1): task-local / slice-wide /
 *  stage-wide / unresolved. `stage-wide` re-establishes every execution fact
 *  of the current Stage; `slice-wide` is PRECISE — only the target Slices and
 *  their transitive downstream Slices are invalidated, never the whole Stage
 *  by default; `unresolved` fails closed when the dependency closure cannot
 *  be proven. */
export type ReplanImpactScope = 'task-local' | 'slice-wide' | 'stage-wide' | 'unresolved';

export type ReplanExecutionScopeInput = VNextExecutionScope;

export interface ReplanProofIndexInput {
  readonly slice_id: string;
  readonly goal_ref: string;
  readonly task_refs: readonly string[];
  readonly acceptance_refs: readonly string[];
  readonly seam_refs: readonly string[];
  readonly oracle_refs: readonly string[];
  readonly risk_refs: readonly ReplanRiskBindingInput[];
}

export interface ReplanRiskBindingInput {
  readonly ref_id: string;
  readonly applies_to_acceptance_refs: readonly string[];
  readonly applies_to_seam_refs: readonly string[];
}

export interface ReplanTaskContractInput {
  readonly task_id: string;
  readonly slice_id: string;
  readonly goal: string;
  readonly refs: readonly string[];
  readonly dependencies: readonly string[];
  readonly required_skills: readonly string[];
  readonly execution_scope: ReplanExecutionScopeInput;
  /**
   * Task-LEVEL proof-boundary digest (S03-F-T01/cv-1-recheck-1):
   * SHA-256(SPN(...)) over the task's proof-boundary fields that are NOT part
   * of the ordinary task contract digest — {semantic_scope,
   * proof_obligation_ids(顺序), code_anchors(canonical 顺序),
   * verification_refs(canonical 顺序)}. Optional for engine-fixture backward
   * compatibility (absent on both sides → no task-proof-boundary signal); the
   * adapter REQUIRED-fills it. The engine compares it per task per slice
   * UNCONDITIONALLY (before the changedSlices mask) so a completed
   * predecessor's task-level proof-boundary change forces slice-wide
   * invalidation even when another same-slice task has an ordinary change.
   */
  readonly task_proof_digest?: string;
}

export interface ReplanSliceContractInput {
  readonly slice_id: string;
  /** Static Slice contract fingerprint bound at Plan acceptance
   *  (§8.1 slice_contract_digest). */
  readonly slice_contract_digest: string;
  /**
   * Slice-LEVEL proof-boundary digest (S03-F-T01/cv-1): SHA-256(SPN(fields))
   * over the slice's OWN contract fields WITHOUT task blocks
   * ({slice_id, goal, depends_on(顺序), authority_refs(顺序)}). The engine
   * compares it UNCONDITIONALLY (before any changedSlices masking) so a
   * slice-level proof-boundary change forces slice-wide invalidation even
   * when a same-slice task goal/contract also changed (§8.1). Optional for
   * engine-fixture backward compatibility: when absent on both sides the
   * legacy `!changedSlices` slice_contract_digest rule keeps working.
   */
  readonly slice_level_digest?: string;
  readonly depends_on: readonly string[];
  readonly required_skills: readonly string[];
  readonly evidence_path: string;
  readonly proof_index: ReplanProofIndexInput;
  /** Ordered Task ids bound by this slice (execution order). */
  readonly task_ids: readonly string[];
}

export interface ReplanReferenceDescriptorInput {
  readonly kind: string;
  readonly ref: string;
  readonly file_digest: string;
  readonly section_digest: string;
}

/**
 * Re-readable stage-GLOBAL semantic facts (§8.1 / HP-002 / E2E-38): the
 * stage-level fields that feed `stage_contract_digest` but are NOT attributable
 * to one Slice. They let the classifier attribute a global contract delta
 * instead of either invalidating on an opaque digest alone (HP-002 "不以 ...
 * digest 单独失效") or silently carrying every Task forward (E2E-38). The
 * projection REQUIRED-fills them on both sides; when a changed
 * `stage_contract_digest` has no re-readable semantics on either side the
 * impact is unprovable and fails closed (`STAGE_CONTRACT_UNPROVABLE`).
 */
export interface ReplanStageContractInput {
  /** Identity/provenance of the Map entry source. Canonical + validity-checked
   *  at projection; a delta here is identity-only, not a semantic trigger. */
  readonly project_stage_map_ref: string;
  /** SHA-256 of the Map entry `outcome` cell (stage-global requirement). */
  readonly goal_digest: string;
  /** SHA-256 of the Map entry entry_criteria text. */
  readonly entry_criteria_digest: string;
  /** SHA-256 of the Map entry `boundary rationale` text. */
  readonly boundary_rationale_digest: string;
  /** SHA-256 of the Map entry `seam downstream` text. */
  readonly seam_downstream_digest: string;
  /** Map entry stage-level depends_on cell text. */
  readonly stage_depends_on: string;
  /** Canonical Authority refs carried by the Map entry (`exit outcome` cell).
   *  Attribute via the normal ref-owner rule (unowned → unattributable global
   *  → stage-wide). */
  readonly map_authority_refs: readonly string[];
  /** Stage-global execution constraints applied to every Slice. */
  readonly shared_forbidden_paths: readonly string[];
  readonly default_required_skills: readonly string[];
}

/**
 * Closed plan contract facts of ONE snapshot side (previous or candidate).
 * Digests are opaque accepted-Plan / Git-basis facts (plan_digest,
 * stage_contract_digest, slice_contract_digest, Git-basis snapshot_digest);
 * the classifier never accepts a derived disposition set.
 */
export interface ReplanPlanSnapshotInput {
  readonly stage_id: string;
  /** Accepted Thin Plan ref (stable ref of the accepted Plan). */
  readonly plan_ref: string;
  readonly plan_digest: string;
  readonly stage_contract_digest: string;
  /**
   * Re-readable stage-global semantics behind `stage_contract_digest`
   * (HP-002 / E2E-38). Optional for raw engine/legacy fixtures; the projection
   * REQUIRED-fills it. A changed digest with the field absent on either side
   * fails closed as `STAGE_CONTRACT_UNPROVABLE`.
   */
  readonly stage_contract_semantics?: ReplanStageContractInput;
  /** Git basis: digest of the Git snapshot the Plan is evaluated against. */
  readonly snapshot_digest: string;
  readonly authority_ref_ids: readonly string[];
  readonly reference_index: Readonly<Record<string, ReplanReferenceDescriptorInput>>;
  readonly slices: readonly ReplanSliceContractInput[];
  readonly tasks: readonly ReplanTaskContractInput[];
  /**
   * Closed execution binding expressed mechanically (S03-F-T01 seam):
   * accepted Plan ref + MES work identity + full Git basis. The raw engine
   * treats this as an OPTIONAL closed field (fixture regression preserved);
   * the slice-proof adapter REQUIRED-fills it and enforces exact equality
   * with the caller-provided binding (RESULT_BINDING_MISMATCH otherwise).
   */
  readonly execution_binding?: ReplanExecutionBindingInput;
}

export interface ReplanExecutionBindingGitBasis {
  readonly head: string;
  readonly branch: string;
  readonly worktree: string;
}

export interface ReplanExecutionBindingInput {
  readonly plan_ref: string;
  readonly work_id: string;
  readonly git_basis: ReplanExecutionBindingGitBasis;
}

/**
 * Reliable accepted-outcome evidence for one completed predecessor Task
 * (.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse impact basis / FR-013 / E2E-35 / E2E-38). The caller
 * supplies the re-readable acceptance conclusion (accepted durable Result ref +
 * payload digest), the ORIGINAL producer provenance (accepted Plan ref + Work
 * identity + Git basis) and the original evidence refs. The classifier never
 * reads MES and never fabricates acceptance; reuse preserves producer
 * provenance instead of copying a completion fact onto the consumer Work.
 * When `accepted_outcomes` is supplied, any Task that would otherwise carry
 * forward must have a matching entry; a missing entry fails closed with
 * `EVIDENCE_INSUFFICIENT` (never auto carry_forward).
 */
export interface ReplanAcceptedOutcomeInput {
  readonly task_id: string;
  /** Accepted durable MES Result ref (the re-readable acceptance conclusion);
   *  must be a canonical root-relative ref. */
  readonly accepted_result_ref: string;
  /** 64-hex digest of the accepted Result payload (re-readable). */
  readonly result_payload_digest: string;
  /** Producer provenance: accepted Plan ref (canonical root-relative) + Work
   *  identity + actual Git basis (40-hex head, branch, canonical worktree). */
  readonly producer_binding: ReplanExecutionBindingInput;
  /** Original re-readable verification/oracle/acceptance evidence refs. REQUIRED
   *  non-empty: an acceptance conclusion without its original evidence is not a
   *  reliable source (§2.0 可靠接纳依据), and a caller cannot stand in for a
   *  missing basis with an arbitrary non-empty string. Every entry must be a
   *  canonical root-relative ref. */
  readonly evidence_refs: readonly string[];
}
export interface ClassifyReplanImpactInput {
  readonly previous: ReplanPlanSnapshotInput;
  readonly candidate: ReplanPlanSnapshotInput;
  /** MES operational facts supplied to this pure classifier: task ids already
   *  recorded as completed by MES. The classifier treats them as facts; it
   *  does not read/write MES and does not decide routing. */
  readonly completed_task_ids: readonly string[];
  /**
   * Optional reliable accepted-outcome evidence index (§2.0 impact basis).
   * Absent (legacy engine fixtures): `completed_task_ids` alone is the
   * completion fact set. Present: it is the authoritative reliable-acceptance
   * source (record-gap Tasks may be accepted without a durable completion
   * projection, and a would-be carry-forward without evidence fails closed).
   */
  readonly accepted_outcomes?: readonly ReplanAcceptedOutcomeInput[];
}

/** Closed unresolved reasons (REPLAN.IMPACT_UNRESOLVED fail-closed cases). */
export const REPLAN_IMPACT_UNRESOLVED_REASONS = [
  'STAGE_MISMATCH',
  'CLOSURE_UNPROVABLE',
  /** A would-be carry-forward Task has no reliable accepted-outcome evidence
   *  (§2.0: 关键证据不足时明确无法判定，不自动 carry_forward). */
  'EVIDENCE_INSUFFICIENT',
  /** A changed `stage_contract_digest` has no re-readable stage-global
   *  semantics on one/both sides: the impact cannot be attributed, so it must
   *  not be silently carried forward nor blanket-invalidated (HP-002/E2E-38). */
  'STAGE_CONTRACT_UNPROVABLE',
] as const;
export type ReplanImpactUnresolvedReason = (typeof REPLAN_IMPACT_UNRESOLVED_REASONS)[number];

/**
 * Disposition schema per contract §8.8 (schema_version 2 = accepted-Plan +
 * MES-facts + Git-basis binding cutover; no credential fields remain).
 * Binds previous_plan_ref/plan_ref, previous_plan_digest/plan_digest and the
 * candidate Git-basis snapshot_digest.
 */
export interface ReplanImpactDisposition {
  readonly schema_version: 2;
  readonly stage_id: string;
  readonly impact_scope: ReplanImpactScope;
  readonly changed_task_ids: readonly string[];
  readonly carry_forward_task_ids: readonly string[];
  readonly invalidated_task_ids: readonly string[];
  readonly previous_plan_ref: string;
  readonly plan_ref: string;
  readonly previous_plan_digest: string;
  readonly plan_digest: string;
  readonly snapshot_digest: string;
  /** Present only when impact_scope === 'unresolved'. */
  readonly unresolved_reason?: ReplanImpactUnresolvedReason;
  /** Original producer provenance of every carried-forward Task; present only
   *  when reliable `accepted_outcomes` were supplied AND at least one Task
   *  actually carries forward. Reuse preserves the producer
   *  Work/Plan/Git/evidence ownership; it is not a new completion
   *  fact for the consumer Work (§2.0). */
  readonly carry_forward_provenance?: readonly ReplanCarryForwardProvenance[];
}

/** Original re-readable provenance of one carried-forward Task (§2.0). */
export interface ReplanCarryForwardProvenance {
  readonly task_id: string;
  readonly accepted_result_ref: string;
  readonly result_payload_digest: string;
  readonly producer_binding: ReplanExecutionBindingInput;
  readonly evidence_refs: readonly string[];
}

/** Typed error for malformed plan contract facts (invalid input must never
 *  produce a disposition). */
export class ReplanImpactError extends Error {
  readonly code = 'REPLAN.IMPACT_INPUT_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'ReplanImpactError';
  }
}

// ============================================================
// Deterministic helpers (order-independent projections)
// ============================================================

function sortStrings(values: readonly string[]): string[] {
  return [...values].sort();
}

/** Canonical digest of one Task contract projection (§10.10): goal, refs,
 *  acceptance/proof refs via the Slice binding, dependencies,
 *  required_skills, execution_scope — every array sorted at projection
 *  construction time (order-independence invariant, §8.2). */
function taskContractDigest(task: ReplanTaskContractInput): string {
  const scope = task.execution_scope;
  return computeDigest({
    task_id: task.task_id,
    slice_id: task.slice_id,
    goal: task.goal,
    refs: sortStrings(task.refs),
    dependencies: sortStrings(task.dependencies),
    required_skills: sortStrings(task.required_skills),
    execution_scope: {
      kind: scope.kind,
      code_paths: sortStrings(scope.code_paths),
      test_paths: sortStrings(scope.test_paths),
      forbidden_paths: sortStrings(scope.forbidden_paths),
    },
  });
}

function assertRecord(value: unknown, name: string): asserts value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ReplanImpactError(`${name} must be an object`);
  }
}

/**
 * Closed-field validation: an object in the input may only carry the
 * documented keys. Any unknown key — including legacy credential fields such
 * as a compiled-plan digest or a parent-snapshot digest — fails closed here
 * and is never silently ignored.
 */
function assertClosedKeys(value: Record<string, unknown>, allowed: readonly string[], name: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new ReplanImpactError(`${name} contains unknown field ${key}`);
    }
  }
}

const ROOT_KEYS = ['previous', 'candidate', 'completed_task_ids', 'accepted_outcomes'];
const SNAPSHOT_KEYS = [
  'stage_id',
  'plan_ref',
  'plan_digest',
  'stage_contract_digest',
  'stage_contract_semantics',
  'snapshot_digest',
  'authority_ref_ids',
  'reference_index',
  'slices',
  'tasks',
  'execution_binding',
];
const SLICE_KEYS = [
  'slice_id',
  'slice_contract_digest',
  'depends_on',
  'required_skills',
  'evidence_path',
  'proof_index',
  'task_ids',
  'slice_level_digest',
];
const PROOF_INDEX_KEYS = ['slice_id', 'goal_ref', 'task_refs', 'acceptance_refs', 'seam_refs', 'oracle_refs', 'risk_refs'];
const RISK_BINDING_KEYS = ['ref_id', 'applies_to_acceptance_refs', 'applies_to_seam_refs'];
const TASK_KEYS = ['task_id', 'slice_id', 'goal', 'refs', 'dependencies', 'required_skills', 'execution_scope', 'task_proof_digest'];
const EXECUTION_SCOPE_KEYS = ['kind', 'code_paths', 'test_paths', 'forbidden_paths'];
const REFERENCE_DESCRIPTOR_KEYS = ['kind', 'ref', 'file_digest', 'section_digest'];
const STAGE_CONTRACT_KEYS = [
  'project_stage_map_ref',
  'goal_digest',
  'entry_criteria_digest',
  'boundary_rationale_digest',
  'seam_downstream_digest',
  'stage_depends_on',
  'map_authority_refs',
  'shared_forbidden_paths',
  'default_required_skills',
];
const EXECUTION_BINDING_KEYS = ['plan_ref', 'work_id', 'git_basis'];
const EXECUTION_BINDING_GIT_KEYS = ['head', 'branch', 'worktree'];
const ACCEPTED_OUTCOME_KEYS = ['task_id', 'accepted_result_ref', 'result_payload_digest', 'producer_binding', 'evidence_refs'];
const GIT_HEAD_HEX_RE = /^[a-f0-9]{40}$/;
function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const SNAPSHOT_HEX_RE = /^[a-f0-9]{40}$|^[a-f0-9]{64}$/;
const EXECUTION_SCOPE_KINDS = new Set(['implementation', 'evidence-only']);

/** Canonical digest of one Slice proof index (the proof-boundary refs). */
function proofIndexDigest(proofIndex: ReplanProofIndexInput): string {
  return computeDigest({
    goal_ref: proofIndex.goal_ref,
    task_refs: sortStrings(proofIndex.task_refs),
    acceptance_refs: sortStrings(proofIndex.acceptance_refs),
    seam_refs: sortStrings(proofIndex.seam_refs),
    oracle_refs: sortStrings(proofIndex.oracle_refs),
    risk_refs: proofIndex.risk_refs
      .map((r) => ({
        ref_id: r.ref_id,
        applies_to_acceptance_refs: sortStrings(r.applies_to_acceptance_refs),
        applies_to_seam_refs: sortStrings(r.applies_to_seam_refs),
      }))
      .sort((a, b) => a.ref_id.localeCompare(b.ref_id)),
  });
}

/** Canonical digest of the Slice structural facts (depends_on,
 *  required_skills, evidence_path). */
function sliceStructuralDigest(slice: ReplanSliceContractInput): string {
  return computeDigest({
    depends_on: sortStrings(slice.depends_on),
    required_skills: sortStrings(slice.required_skills),
    evidence_path: slice.evidence_path,
  });
}

function assertStringArray(value: unknown, name: string): asserts value is readonly string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new ReplanImpactError(`${name} must be a string array`);
  }
}

function assertHexDigest(value: unknown, name: string, re: RegExp): asserts value is string {
  if (typeof value !== 'string' || !re.test(value)) {
    throw new ReplanImpactError(`${name} must be a ${re === SHA256_HEX_RE ? 'sha256 hex digest' : 'hex digest'}`);
  }
}

/** Closed execution-binding shape (accepted Plan ref + Work identity + Git
 *  basis), shared by snapshot execution_binding and accepted-outcome producer
 *  provenance. */
function assertExecutionBinding(value: unknown, name: string): void {
  assertRecord(value, name);
  assertClosedKeys(value, EXECUTION_BINDING_KEYS, name);
  const eb = value;
  if (typeof eb.plan_ref !== 'string' || eb.plan_ref.length === 0) {
    throw new ReplanImpactError(`${name}.plan_ref must be a non-empty string`);
  }
  // A non-empty Plan ref is not enough: the accepted-Plan source must be a
  // canonical root-relative ref (§2.0 "Plan/Authority 来源 ... 必须可核对").
  if (!isCanonicalRootRelativeRef(eb.plan_ref)) {
    throw new ReplanImpactError(`${name}.plan_ref must be a canonical root-relative Plan ref`);
  }
  if (typeof eb.work_id !== 'string' || eb.work_id.length === 0) {
    throw new ReplanImpactError(`${name}.work_id must be a non-empty string`);
  }
  assertRecord(eb.git_basis, `${name}.git_basis`);
  assertClosedKeys(eb.git_basis, EXECUTION_BINDING_GIT_KEYS, `${name}.git_basis`);
  if (typeof eb.git_basis.head !== 'string' || !GIT_HEAD_HEX_RE.test(eb.git_basis.head)) {
    throw new ReplanImpactError(`${name}.git_basis.head must be a 40-hex git head`);
  }
  if (typeof eb.git_basis.branch !== 'string' || eb.git_basis.branch.length === 0) {
    throw new ReplanImpactError(`${name}.git_basis.branch must be a non-empty string`);
  }
  if (typeof eb.git_basis.worktree !== 'string' || eb.git_basis.worktree.length === 0) {
    throw new ReplanImpactError(`${name}.git_basis.worktree must be a non-empty string`);
  }
  // Actual Git input: the worktree is either the trust root itself or a
  // canonical root-relative path (mirrors the MES git-basis shape rule).
  if (eb.git_basis.worktree !== '.' && !isCanonicalRootRelativeRef(eb.git_basis.worktree)) {
    throw new ReplanImpactError(
      `${name}.git_basis.worktree must be the trust root "." or a canonical root-relative path`,
    );
  }
}

/** Closed stage-global semantics shape behind `stage_contract_digest`. */
function assertStageContractSemantics(value: unknown, name: string): void {
  assertRecord(value, name);
  assertClosedKeys(value, STAGE_CONTRACT_KEYS, name);
  const sc = value;
  if (typeof sc.project_stage_map_ref !== 'string' || sc.project_stage_map_ref.length === 0) {
    throw new ReplanImpactError(`${name}.project_stage_map_ref must be a non-empty string`);
  }
  assertHexDigest(sc.goal_digest, `${name}.goal_digest`, SHA256_HEX_RE);
  assertHexDigest(sc.entry_criteria_digest, `${name}.entry_criteria_digest`, SHA256_HEX_RE);
  assertHexDigest(sc.boundary_rationale_digest, `${name}.boundary_rationale_digest`, SHA256_HEX_RE);
  assertHexDigest(sc.seam_downstream_digest, `${name}.seam_downstream_digest`, SHA256_HEX_RE);
  if (typeof sc.stage_depends_on !== 'string' || sc.stage_depends_on.length === 0) {
    throw new ReplanImpactError(`${name}.stage_depends_on must be a non-empty string`);
  }
  assertStringArray(sc.map_authority_refs, `${name}.map_authority_refs`);
  assertStringArray(sc.shared_forbidden_paths, `${name}.shared_forbidden_paths`);
  assertStringArray(sc.default_required_skills, `${name}.default_required_skills`);
}

/** Structural validation of the whole input. Invalid facts can never be
 *  classified — they throw instead of producing a disposition. */
function validateInput(input: ClassifyReplanImpactInput): void {
  assertRecord(input, 'input');
  assertClosedKeys(input, ROOT_KEYS, 'input');
  assertRecord(input.previous, 'input.previous');
  assertRecord(input.candidate, 'input.candidate');

  for (const [name, snap] of [
    ['input.previous', input.previous],
    ['input.candidate', input.candidate],
  ] as const) {
    assertClosedKeys(snap, SNAPSHOT_KEYS, name);
    if (typeof snap.stage_id !== 'string' || snap.stage_id.length === 0) {
      throw new ReplanImpactError(`${name}.stage_id must be a non-empty string`);
    }
    if (typeof snap.plan_ref !== 'string' || snap.plan_ref.length === 0) {
      throw new ReplanImpactError(`${name}.plan_ref must be a non-empty string`);
    }
    assertHexDigest(snap.plan_digest, `${name}.plan_digest`, SHA256_HEX_RE);
    assertHexDigest(snap.stage_contract_digest, `${name}.stage_contract_digest`, SHA256_HEX_RE);
    if (snap.stage_contract_semantics !== undefined) {
      assertStageContractSemantics(snap.stage_contract_semantics, `${name}.stage_contract_semantics`);
    }
    assertHexDigest(snap.snapshot_digest, `${name}.snapshot_digest`, SNAPSHOT_HEX_RE);
    assertStringArray(snap.authority_ref_ids, `${name}.authority_ref_ids`);
    assertRecord(snap.reference_index, `${name}.reference_index`);
    if (snap.execution_binding !== undefined) {
      assertExecutionBinding(snap.execution_binding, `${name}.execution_binding`);
    }

    if (!Array.isArray(snap.slices) || snap.slices.length === 0) {
      throw new ReplanImpactError(`${name}.slices must be a non-empty array`);
    }
    if (!Array.isArray(snap.tasks) || snap.tasks.length === 0) {
      throw new ReplanImpactError(`${name}.tasks must be a non-empty array`);
    }

    const sliceIds = new Set<string>();
    const taskIds = new Set<string>();
    const sliceTaskBindings: Array<readonly string[]> = [];

    for (const s of snap.slices) {
      assertRecord(s, `${name}.slices[]`);
      assertClosedKeys(s, SLICE_KEYS, `${name}.slices[]`);
      if (typeof s.slice_id !== 'string' || s.slice_id.length === 0) {
        throw new ReplanImpactError(`${name}.slices[].slice_id must be a non-empty string`);
      }
      if (sliceIds.has(s.slice_id)) throw new ReplanImpactError(`${name}.slices has duplicate slice_id ${s.slice_id}`);
      sliceIds.add(s.slice_id);
      assertHexDigest(s.slice_contract_digest, `${name}.slices[].slice_contract_digest`, SHA256_HEX_RE);
      if (s.slice_level_digest !== undefined) {
        assertHexDigest(s.slice_level_digest, `${name}.slices[].slice_level_digest`, SHA256_HEX_RE);
      }
      assertStringArray(s.depends_on, `${name}.slices[].depends_on`);
      assertStringArray(s.required_skills, `${name}.slices[].required_skills`);
      if (typeof s.evidence_path !== 'string' || s.evidence_path.length === 0) {
        throw new ReplanImpactError(`${name}.slices[].evidence_path must be a non-empty string`);
      }
      assertRecord(s.proof_index, `${name}.slices[].proof_index`);
      assertClosedKeys(s.proof_index, PROOF_INDEX_KEYS, `${name}.slices[].proof_index`);
      const pi = s.proof_index;
      if (typeof pi.goal_ref !== 'string' || pi.goal_ref.length === 0) {
        throw new ReplanImpactError(`${name}.slices[].proof_index.goal_ref must be a non-empty string`);
      }
      assertStringArray(pi.task_refs, `${name}.slices[].proof_index.task_refs`);
      assertStringArray(pi.acceptance_refs, `${name}.slices[].proof_index.acceptance_refs`);
      assertStringArray(pi.seam_refs, `${name}.slices[].proof_index.seam_refs`);
      assertStringArray(pi.oracle_refs, `${name}.slices[].proof_index.oracle_refs`);
      if (!Array.isArray(pi.risk_refs)) throw new ReplanImpactError(`${name}.slices[].proof_index.risk_refs must be an array`);
      for (const r of pi.risk_refs) {
        assertRecord(r, `${name}.slices[].proof_index.risk_refs[]`);
        assertClosedKeys(r, RISK_BINDING_KEYS, `${name}.slices[].proof_index.risk_refs[]`);
        if (typeof r.ref_id !== 'string' || r.ref_id.length === 0) {
          throw new ReplanImpactError(`${name}.slices[].proof_index.risk_refs[].ref_id must be a non-empty string`);
        }
        assertStringArray(r.applies_to_acceptance_refs, `${name}.slices[].proof_index.risk_refs[].applies_to_acceptance_refs`);
        assertStringArray(r.applies_to_seam_refs, `${name}.slices[].proof_index.risk_refs[].applies_to_seam_refs`);
      }
      if (!Array.isArray(s.task_ids) || s.task_ids.length === 0 || s.task_ids.some((id) => typeof id !== 'string')) {
        throw new ReplanImpactError(`${name}.slices[].task_ids must be a non-empty string array`);
      }
    if (new Set(s.task_ids).size !== s.task_ids.length) {
      throw new ReplanImpactError(`${name}.slices[].task_ids contains duplicates`);
    }
    sliceTaskBindings.push(s.task_ids);
  }

  // depends_on targets must resolve among the slice ids of the SAME snapshot
  // (checked after the id collection pass so forward references are legal).
  for (const s of snap.slices) {
    for (const dep of s.depends_on) {
      if (!sliceIds.has(dep)) throw new ReplanImpactError(`${name}.slices[].depends_on references unknown slice ${dep}`);
    }
  }

    const sliceByTask = new Map<string, string>();
    for (let i = 0; i < snap.slices.length; i += 1) {
      for (const taskId of sliceTaskBindings[i]) {
        if (sliceByTask.has(taskId)) {
          throw new ReplanImpactError(`${name}: task ${taskId} is bound by more than one slice`);
        }
        sliceByTask.set(taskId, snap.slices[i].slice_id);
      }
    }

    for (const t of snap.tasks) {
      assertRecord(t, `${name}.tasks[]`);
      assertClosedKeys(t, TASK_KEYS, `${name}.tasks[]`);
      if (typeof t.task_id !== 'string' || t.task_id.length === 0) {
        throw new ReplanImpactError(`${name}.tasks[].task_id must be a non-empty string`);
      }
      if (taskIds.has(t.task_id)) throw new ReplanImpactError(`${name}.tasks has duplicate task_id ${t.task_id}`);
      taskIds.add(t.task_id);
      if (typeof t.slice_id !== 'string' || !sliceIds.has(t.slice_id)) {
        throw new ReplanImpactError(`${name}.tasks[].slice_id must reference an existing slice`);
      }
      if (sliceByTask.get(t.task_id) !== t.slice_id) {
        throw new ReplanImpactError(`${name}.tasks[].task_id is not bound by its declared slice`);
      }
      if (typeof t.goal !== 'string' || t.goal.length === 0) {
        throw new ReplanImpactError(`${name}.tasks[].goal must be a non-empty string`);
      }
      assertStringArray(t.refs, `${name}.tasks[].refs`);
      if (t.task_proof_digest !== undefined) {
        assertHexDigest(t.task_proof_digest, `${name}.tasks[].task_proof_digest`, SHA256_HEX_RE);
      }
      assertStringArray(t.dependencies, `${name}.tasks[].dependencies`);
      assertStringArray(t.required_skills, `${name}.tasks[].required_skills`);
      assertRecord(t.execution_scope, `${name}.tasks[].execution_scope`);
      assertClosedKeys(t.execution_scope, EXECUTION_SCOPE_KEYS, `${name}.tasks[].execution_scope`);
      const scope = t.execution_scope;
      if (typeof scope.kind !== 'string' || !EXECUTION_SCOPE_KINDS.has(scope.kind)) {
        throw new ReplanImpactError(`${name}.tasks[].execution_scope.kind must be implementation or evidence-only`);
      }
      assertStringArray(scope.code_paths, `${name}.tasks[].execution_scope.code_paths`);
      assertStringArray(scope.test_paths, `${name}.tasks[].execution_scope.test_paths`);
      assertStringArray(scope.forbidden_paths, `${name}.tasks[].execution_scope.forbidden_paths`);
    }

    if (taskIds.size !== sliceByTask.size) {
      throw new ReplanImpactError(`${name}: tasks and slice task bindings do not partition the same set`);
    }

    // Every referenced ref id must resolve in the reference index (the
    // classifier needs binding digests to attribute authority changes).
    const referencedRefIds = new Set<string>();
    for (const s of snap.slices) {
      referencedRefIds.add(s.proof_index.goal_ref);
      for (const ref of [
        ...s.proof_index.task_refs,
        ...s.proof_index.acceptance_refs,
        ...s.proof_index.seam_refs,
        ...s.proof_index.oracle_refs,
        ...s.proof_index.risk_refs.map((r: ReplanRiskBindingInput) => r.ref_id),
      ]) {
        referencedRefIds.add(ref);
      }
    }
    for (const t of snap.tasks) {
      for (const ref of t.refs) referencedRefIds.add(ref);
    }
    for (const refId of referencedRefIds) {
      const desc = snap.reference_index[refId];
      if (desc === undefined) throw new ReplanImpactError(`${name}.reference_index is missing ref ${refId}`);
      assertRecord(desc, `${name}.reference_index[${refId}]`);
      assertClosedKeys(desc, REFERENCE_DESCRIPTOR_KEYS, `${name}.reference_index[${refId}]`);
      if (typeof desc.kind !== 'string' || desc.kind.length === 0) {
        throw new ReplanImpactError(`${name}.reference_index[${refId}].kind must be a non-empty string`);
      }
      if (typeof desc.ref !== 'string' || desc.ref.length === 0) {
        throw new ReplanImpactError(`${name}.reference_index[${refId}].ref must be a non-empty string`);
      }
      assertHexDigest(desc.file_digest, `${name}.reference_index[${refId}].file_digest`, SHA256_HEX_RE);
      assertHexDigest(desc.section_digest, `${name}.reference_index[${refId}].section_digest`, SHA256_HEX_RE);
    }
  }

  assertStringArray(input.completed_task_ids, 'input.completed_task_ids');

  if (input.accepted_outcomes !== undefined) {
    if (!Array.isArray(input.accepted_outcomes)) {
      throw new ReplanImpactError('input.accepted_outcomes must be an array');
    }
    const knownTaskIds = new Set<string>([
      ...input.previous.tasks.map((t) => t.task_id),
      ...input.candidate.tasks.map((t) => t.task_id),
    ]);
    const seen = new Set<string>();
    for (const outcome of input.accepted_outcomes) {
      assertRecord(outcome, 'input.accepted_outcomes[]');
      assertClosedKeys(outcome, ACCEPTED_OUTCOME_KEYS, 'input.accepted_outcomes[]');
      if (typeof outcome.task_id !== 'string' || outcome.task_id.length === 0) {
        throw new ReplanImpactError('input.accepted_outcomes[].task_id must be a non-empty string');
      }
      if (seen.has(outcome.task_id)) {
        throw new ReplanImpactError(`input.accepted_outcomes has duplicate task_id ${outcome.task_id}`);
      }
      seen.add(outcome.task_id);
      if (!knownTaskIds.has(outcome.task_id)) {
        throw new ReplanImpactError(`input.accepted_outcomes[].task_id ${outcome.task_id} is not bound by either plan snapshot`);
      }
      // §2.0 可靠接纳依据: an accepted-outcome entry is a FACT input, not a
      // reuse credential. Every key basis is re-checked structurally below so a
      // non-empty arbitrary string can never stand in for a missing basis.
      if (typeof outcome.accepted_result_ref !== 'string' || !isCanonicalRootRelativeRef(outcome.accepted_result_ref)) {
        throw new ReplanImpactError(
          'input.accepted_outcomes[].accepted_result_ref must be a canonical root-relative Result ref',
        );
      }
      assertHexDigest(outcome.result_payload_digest, 'input.accepted_outcomes[].result_payload_digest', SHA256_HEX_RE);
      assertExecutionBinding(outcome.producer_binding, 'input.accepted_outcomes[].producer_binding');
      // Original re-readable evidence is a key basis: an empty list is a record
      // gap, not a reliable acceptance conclusion.
      if (!Array.isArray(outcome.evidence_refs) || outcome.evidence_refs.length === 0) {
        throw new ReplanImpactError(
          'input.accepted_outcomes[].evidence_refs must be a non-empty array of canonical root-relative refs',
        );
      }
      for (const evidenceRef of outcome.evidence_refs) {
        if (!isCanonicalRootRelativeRef(evidenceRef)) {
          throw new ReplanImpactError(
            `input.accepted_outcomes[].evidence_refs entry ${JSON.stringify(evidenceRef)} must be a canonical root-relative ref`,
          );
        }
      }
    }
  }
}

/** Reference binding digest of one ref descriptor. */
function referenceBindingDigest(desc: ReplanReferenceDescriptorInput): string {
  return computeDigest({
    kind: desc.kind,
    ref: desc.ref,
    file_digest: desc.file_digest,
    section_digest: desc.section_digest,
  });
}

/** Slice execution order (Kahn's algorithm over depends_on); null on cycle. */
function sliceTopologicalOrder(slices: readonly ReplanSliceContractInput[]): string[] | null {
  const ids = [...new Set(slices.map((s) => s.slice_id))];
  const deps = new Map(ids.map((id) => [id, new Set<string>()]));
  for (const s of slices) {
    for (const d of s.depends_on) deps.get(s.slice_id)?.add(d);
  }
  const indegree = new Map(ids.map((id) => [id, 0]));
  for (const id of ids) {
    for (const dep of deps.get(id) ?? []) indegree.set(id, (indegree.get(id) ?? 0) + 1);
  }
  const ready = [...indegree.entries()]
    .filter(([, d]) => d === 0)
    .map(([id]) => id)
    .sort();
  const order: string[] = [];
  while (ready.length > 0) {
    const next = ready.shift()!;
    order.push(next);
    for (const id of ids) {
      if ((deps.get(id) ?? new Set()).has(next)) {
        const deg = (indegree.get(id) ?? 0) - 1;
        indegree.set(id, deg);
        if (deg === 0) {
          ready.push(id);
          ready.sort();
        }
      }
    }
  }
  return order.length === ids.length ? order : null;
}

// ============================================================
// Classification
// ============================================================

function computeChangedTaskIds(
  prevDigests: ReadonlyMap<string, string>,
  candDigests: ReadonlyMap<string, string>,
): string[] {
  const changed = new Set<string>();
  for (const [taskId, digest] of prevDigests) {
    if (candDigests.get(taskId) !== digest) changed.add(taskId);
  }
  for (const taskId of candDigests.keys()) {
    if (!prevDigests.has(taskId)) changed.add(taskId);
  }
  return [...changed].sort();
}

function buildDisposition(
  input: ClassifyReplanImpactInput,
  impactScope: ReplanImpactScope,
  changedTaskIds: readonly string[],
  carryForwardTaskIds: readonly string[],
  invalidatedTaskIds: readonly string[],
  unresolvedReason?: ReplanImpactUnresolvedReason,
): ReplanImpactDisposition {
  const acceptedOutcomes = input.accepted_outcomes;
  let scope: ReplanImpactScope = impactScope;
  const changed = changedTaskIds;
  let carry = carryForwardTaskIds;
  const invalidated = invalidatedTaskIds;
  let reason = unresolvedReason;
  let provenance: ReplanCarryForwardProvenance[] | undefined;

  // Reliable-acceptance gate (§2.0 / FR-013 / E2E-35 / E2E-38): when the
  // caller supplies the reliable accepted-outcome index, every Task that would
  // carry forward must have a matching re-readable acceptance conclusion. A
  // would-be carry-forward without one is dropped — never auto carry_forward —
  // and the classification becomes explicitly undeterminable
  // (EVIDENCE_INSUFFICIENT). The gate only guards ACTUAL reuse: it must not
  // erase the independent local impact the classifier already derived (§2.0
  // 局部影响核对) — the changed / invalidated sets stay reported and the
  // evidence-backed carries keep their producer provenance.
  if (acceptedOutcomes !== undefined && reason === undefined) {
    const byTask = new Map(acceptedOutcomes.map((o) => [o.task_id, o] as const));
    const proven = carryForwardTaskIds.filter((id) => byTask.has(id));
    const missing = carryForwardTaskIds.filter((id) => !byTask.has(id));
    carry = proven;
    provenance = proven.length > 0 ? proven.map((id) => {
      const outcome = byTask.get(id)!;
      return {
        task_id: id,
        accepted_result_ref: outcome.accepted_result_ref,
        result_payload_digest: outcome.result_payload_digest,
        producer_binding: outcome.producer_binding,
        evidence_refs: [...outcome.evidence_refs],
      };
    }) : undefined;
    if (missing.length > 0) {
      scope = 'unresolved';
      reason = 'EVIDENCE_INSUFFICIENT';
    }
  }

  return {
    schema_version: 2,
    stage_id: input.candidate.stage_id,
    impact_scope: scope,
    changed_task_ids: [...changed],
    carry_forward_task_ids: [...carry],
    invalidated_task_ids: [...invalidated],
    previous_plan_ref: input.previous.plan_ref,
    plan_ref: input.candidate.plan_ref,
    previous_plan_digest: input.previous.plan_digest,
    plan_digest: input.candidate.plan_digest,
    snapshot_digest: input.candidate.snapshot_digest,
    ...(reason !== undefined ? { unresolved_reason: reason } : {}),
    ...(provenance !== undefined ? { carry_forward_provenance: provenance } : {}),
  };
}

/** Downstream dependency closure of the changed Tasks (§10.10):
 *  - same-slice successors in execution order (后续 Tasks);
 *  - Task-level dependents (tasks whose dependencies reach the closure);
 *  - every Task of Slices that transitively depend on a changed Task's Slice.
 *  Returns null when the closure cannot be proven (unknown dependency target
 *  or a dependency cycle). */
function computeDownstreamClosure(
  changedTaskIds: readonly string[],
  previous: ReplanPlanSnapshotInput,
  candidate: ReplanPlanSnapshotInput,
): Set<string> | null {
  const closure = new Set(changedTaskIds);

  // Task order per slice: candidate order wins; removed Tasks fall back to
  // the previous order so their successors stay determinable.
  const orderBySlice = new Map<string, string[]>();
  const sliceOfTask = new Map<string, string>();
  const tasksBySlice = new Map<string, ReplanTaskContractInput[]>();
  for (const snap of [candidate, previous]) {
    for (const slice of snap.slices) {
      for (const taskId of slice.task_ids) {
        if (!orderBySlice.has(slice.slice_id)) orderBySlice.set(slice.slice_id, []);
        const order = orderBySlice.get(slice.slice_id)!;
        if (!order.includes(taskId)) order.push(taskId);
        if (!sliceOfTask.has(taskId)) sliceOfTask.set(taskId, slice.slice_id);
      }
    }
    for (const t of snap.tasks) {
      const list = tasksBySlice.get(t.slice_id) ?? [];
      if (!list.some((x) => x.task_id === t.task_id)) list.push(t);
      tasksBySlice.set(t.slice_id, list);
    }
  }

  // Every dependency target of every Task in both snapshots must resolve to
  // a known Task id — an unknown target anywhere makes the closure
  // unprovable (fail closed, never guessed as task-local).
  const knownTaskIds = new Set([...candidate.tasks, ...previous.tasks].map((t) => t.task_id));
  for (const snap of [candidate, previous]) {
    for (const t of snap.tasks) {
      for (const dep of t.dependencies) {
        if (!knownTaskIds.has(dep)) return null;
      }
    }
  }

  // Task-level dependents (fixpoint over the dependency edges).
  for (let pass = 0; pass < candidate.tasks.length + 1; pass += 1) {
    let grew = false;
    for (const snap of [candidate, previous]) {
      for (const t of snap.tasks) {
        if (closure.has(t.task_id)) continue;
        if (t.dependencies.some((dep) => closure.has(dep))) {
          closure.add(t.task_id);
          grew = true;
        }
      }
    }
    if (!grew) break;
  }

  // Slice-level downstream: every Slice that DEPENDS on a changed Task's
  // Slice (reverse reachability over depends_on). The changed Slices
  // themselves are never added here — their own Tasks are covered by the
  // successor/dependent rules above, and their PREDECESSORS must stay
  // outside the closure (they are the carry-forward candidates).
  const dependsOn = new Map<string, string[]>();
  for (const snap of [candidate, previous]) {
    for (const s of snap.slices) {
      const deps = dependsOn.get(s.slice_id) ?? [];
      for (const d of s.depends_on) if (!deps.includes(d)) deps.push(d);
      dependsOn.set(s.slice_id, deps);
    }
  }
  const allSliceIds = [...new Set([...previous.slices, ...candidate.slices].map((s) => s.slice_id))];
  // A dependency cycle in the Slice graph makes the downstream closure
  // unorderable and unprovable (fail closed).
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (sliceId: string): boolean => {
    if (visiting.has(sliceId)) return false;
    if (visited.has(sliceId)) return true;
    visiting.add(sliceId);
    for (const dep of dependsOn.get(sliceId) ?? []) {
      if (!visit(dep)) return false;
    }
    visiting.delete(sliceId);
    visited.add(sliceId);
    return true;
  };
  for (const sliceId of allSliceIds) {
    if (!visit(sliceId)) return null;
  }
  const changedSlices = new Set<string>();
  for (const taskId of changedTaskIds) {
    const sliceId = sliceOfTask.get(taskId);
    if (sliceId === undefined) return null;
    changedSlices.add(sliceId);
  }
  const downstreamSlices = new Set<string>();
  for (let pass = 0; pass < allSliceIds.length + 1; pass += 1) {
    let grew = false;
    for (const sliceId of allSliceIds) {
      if (downstreamSlices.has(sliceId) || changedSlices.has(sliceId)) continue;
      const deps = dependsOn.get(sliceId) ?? [];
      if (deps.some((d) => downstreamSlices.has(d) || changedSlices.has(d))) {
        downstreamSlices.add(sliceId);
        grew = true;
      }
    }
    if (!grew) break;
  }
  for (const sliceId of downstreamSlices) {
    for (const t of tasksBySlice.get(sliceId) ?? []) {
      closure.add(t.task_id);
    }
  }

  // Same-slice successors of the changed Tasks (后续 Tasks in execution
  // order, §10.10 "当前 Task 及其后续 Tasks").
  for (const taskId of changedTaskIds) {
    const sliceId = sliceOfTask.get(taskId);
    const order = sliceId === undefined ? undefined : orderBySlice.get(sliceId);
    if (order === undefined) return null;
    const position = order.indexOf(taskId);
    if (position === -1) return null;
    for (let i = position + 1; i < order.length; i += 1) {
      closure.add(order[i]);
    }
  }

  return closure;
}

/** Carry-forward rule (§8.8): only Tasks that are completed, contract-digest
 *  identical, outside the invalidated closure, and strictly BEFORE the first
 *  changed Task of their Slice may carry forward. */
function computeCarryForward(
  completedTaskIds: readonly string[],
  changedTaskIds: readonly string[],
  invalidated: ReadonlySet<string>,
  prevDigests: ReadonlyMap<string, string>,
  candDigests: ReadonlyMap<string, string>,
  candidate: ReplanPlanSnapshotInput,
): string[] {
  const sliceOrder = new Map(candidate.slices.map((s) => [s.slice_id, s.task_ids]));
  const sliceOfTask = new Map(candidate.tasks.map((t) => [t.task_id, t.slice_id]));
  const carry: string[] = [];
  for (const taskId of uniqueSorted(completedTaskIds)) {
    if (!candDigests.has(taskId)) continue; // removed from the candidate plan
    if (invalidated.has(taskId)) continue; // affected by the change
    if (prevDigests.get(taskId) !== candDigests.get(taskId)) continue; // contract changed
    const sliceId = sliceOfTask.get(taskId);
    const order = sliceId === undefined ? undefined : sliceOrder.get(sliceId);
    if (order === undefined) continue;
    const firstChanged = order.find((id) => changedTaskIds.includes(id));
    if (firstChanged !== undefined && order.indexOf(taskId) > order.indexOf(firstChanged)) {
      continue; // not strictly before the first changed Task of its Slice
    }
    carry.push(taskId);
  }
  return carry;
}

/** Transitive downstream Slices of the target Slices (§8.1 slice-wide):
 *  every Slice that depends on a target Slice directly or transitively,
 *  over the merged previous+candidate dependency graph. The graph is
 *  acyclic by construction (the caller has already proven a topological
 *  order), so reverse reachability always terminates. */
function computeDownstreamSlices(
  targetSliceIds: readonly string[],
  previous: ReplanPlanSnapshotInput,
  candidate: ReplanPlanSnapshotInput,
): Set<string> {
  const dependents = new Map<string, string[]>();
  for (const snap of [previous, candidate]) {
    for (const s of snap.slices) {
      const list = dependents.get(s.slice_id) ?? [];
      for (const d of s.depends_on) if (!list.includes(d)) list.push(d);
      dependents.set(s.slice_id, list);
    }
  }
  // Reverse adjacency: dependency slice → slices that depend on it.
  const reverse = new Map<string, string[]>();
  for (const [sliceId, deps] of dependents) {
    for (const d of deps) {
      const list = reverse.get(d) ?? [];
      if (!list.includes(sliceId)) list.push(sliceId);
      reverse.set(d, list);
    }
  }
  const downstream = new Set<string>();
  const queue = [...targetSliceIds];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const dependent of reverse.get(current) ?? []) {
      if (!downstream.has(dependent)) {
        downstream.add(dependent);
        queue.push(dependent);
      }
    }
  }
  return downstream;
}

/** Task ids bound by the given Slices across BOTH snapshots (a removed
 *  Slice's Tasks are still part of the invalidation report). */
function taskIdsOfSlices(
  sliceIds: ReadonlySet<string>,
  previous: ReplanPlanSnapshotInput,
  candidate: ReplanPlanSnapshotInput,
): string[] {
  const ids = new Set<string>();
  for (const snap of [previous, candidate]) {
    for (const s of snap.slices) {
      if (!sliceIds.has(s.slice_id)) continue;
      for (const taskId of s.task_ids) ids.add(taskId);
    }
  }
  return [...ids].sort();
}

/** Carry-forward rule for PRECISE slice-wide dispositions (§8.2): completed
 *  Tasks outside the invalidated region whose contract digest is unchanged
 *  keep their accepted facts (A/B=CURRENT in the acceptance example). */
function computeCarryForwardOutsideInvalidated(
  completedTaskIds: readonly string[],
  invalidated: ReadonlySet<string>,
  prevDigests: ReadonlyMap<string, string>,
  candDigests: ReadonlyMap<string, string>,
): string[] {
  const carry: string[] = [];
  for (const taskId of uniqueSorted(completedTaskIds)) {
    if (invalidated.has(taskId)) continue;
    if (!candDigests.has(taskId)) continue; // removed from the candidate plan
    if (prevDigests.get(taskId) !== candDigests.get(taskId)) continue; // contract changed
    carry.push(taskId);
  }
  return carry;
}

/**
 * Plan-internal derived descriptor shape (S03-F-T01 locality): a descriptor
 * generated from the Thin Plan itself — `<plan-ref>#slice-<slice-id>` (goal
 * refs) or `<plan-ref>#<task-id>` (task refs) — is recognized by its
 * descriptor.ref shape relative to THIS snapshot's plan_ref. Such
 * plan-internal derived refs are EXCLUDED from Authority content delta
 * (bindingDelta) and from owner attribution (buildRefOwnerSlices), so a
 * Plan-file edit (Case 4 metadata change) never leaks stage-wide through
 * the derived descriptors' file_digest. External canonical Authority refs
 * keep their normal indexed/attributed semantics (Case 5).
 */
function isPlanInternalDerivedRef(snapshot: ReplanPlanSnapshotInput, refId: string): boolean {
  const desc = snapshot.reference_index[refId];
  if (desc === undefined) return false;
  const prefix = `${snapshot.plan_ref}#`;
  if (!desc.ref.startsWith(prefix)) return false;
  const fragment = desc.ref.slice(prefix.length);
  if (fragment.startsWith('slice-')) return fragment.length > 'slice-'.length;
  return /^S\d+-[A-Z]+-T\d+$/.test(fragment);
}

/** ref id → set of Slices that reference it (proof index or Task refs)
 *  across both snapshots — the attribution basis for authority changes.
 *  Plan-internal derived refs (goal/task descriptors generated from the
 *  Thin Plan) are skipped: they never own a Slice (locality, no stage-wide
 *  leak via plan file digest). */
function buildRefOwnerSlices(
  previous: ReplanPlanSnapshotInput,
  candidate: ReplanPlanSnapshotInput,
): Map<string, Set<string>> {
  const owners = new Map<string, Set<string>>();
  const add = (refId: string, sliceId: string): void => {
    if (!owners.has(refId)) owners.set(refId, new Set());
    owners.get(refId)!.add(sliceId);
  };
  const addIfExternal = (snap: ReplanPlanSnapshotInput, refId: string, sliceId: string): void => {
    if (isPlanInternalDerivedRef(snap, refId)) return;
    add(refId, sliceId);
  };
  for (const snap of [previous, candidate]) {
    for (const s of snap.slices) {
      addIfExternal(snap, s.proof_index.goal_ref, s.slice_id);
      for (const ref of [
        ...s.proof_index.task_refs,
        ...s.proof_index.acceptance_refs,
        ...s.proof_index.seam_refs,
        ...s.proof_index.oracle_refs,
        ...s.proof_index.risk_refs.map((r: ReplanRiskBindingInput) => r.ref_id),
      ]) {
        addIfExternal(snap, ref, s.slice_id);
      }
    }
    for (const t of snap.tasks) {
      for (const ref of t.refs) addIfExternal(snap, ref, t.slice_id);
    }
  }
  return owners;
}

export function classifyReplanImpact(input: ClassifyReplanImpactInput): ReplanImpactDisposition {
  validateInput(input);

  const { previous: prev, candidate: cand } = input;

  // Fail-closed unresolved cases (§10.10 / §8.8: REPLAN.IMPACT_UNRESOLVED).
  if (prev.stage_id !== cand.stage_id) {
    return buildDisposition(input, 'unresolved', [], [], [], 'STAGE_MISMATCH');
  }

  const prevTaskDigests = new Map(prev.tasks.map((t) => [t.task_id, taskContractDigest(t)]));
  const candTaskDigests = new Map(cand.tasks.map((t) => [t.task_id, taskContractDigest(t)]));
  const changedTaskIds = computeChangedTaskIds(prevTaskDigests, candTaskDigests);
  // Reliable completion basis. Legacy fixtures pass only `completed_task_ids`;
  // when the caller supplies accepted-outcome evidence it is the authoritative
  // reliable-acceptance set and may cover record-gap Tasks whose durable
  // completion projection is missing (§2.0 / E2E-10 / E2E-35).
  const reliableCompletion =
    input.accepted_outcomes === undefined
      ? input.completed_task_ids
      : uniqueSorted([...input.completed_task_ids, ...input.accepted_outcomes.map((o) => o.task_id)]);

  // Stage-wide disposition: an unattributable global boundary change (an
  // unowned Authority delta, or an attributable region covering every declared
  // Slice) re-establishes the whole Stage execution boundary — nothing carries
  // forward and every declared Task re-runs. A `stage_contract_digest` delta
  // alone is not such a trigger (see classifyReplanImpact below).
  const stageWide = (): ReplanImpactDisposition =>
    buildDisposition(
      input,
      'stage-wide',
      changedTaskIds,
      [],
      uniqueSorted([...prevTaskDigests.keys(), ...candTaskDigests.keys()]),
    );

  // Precise slice-wide disposition (§8.1/§8.2): ONLY the target Slices and
  // their transitive downstream Slices are invalidated — never the whole
  // Stage by default. Completed Tasks outside the affected region with an
  // unchanged contract digest carry forward (acceptance example:
  // A/B=CURRENT, C=REPLAN, D=INVALIDATED).
  const sliceWideOver = (
    targetSliceIds: ReadonlySet<string>,
    changedRoots: readonly string[] = [],
  ): ReplanImpactDisposition => {
    const downstream = computeDownstreamSlices([...targetSliceIds], prev, cand);
    const affected = new Set<string>([...targetSliceIds, ...downstream]);
    const invalidated = new Set<string>(taskIdsOfSlices(affected, prev, cand));
    // (S103-A-T01 / E2E-38 / E2E-39 Case B/C) A Task-contract change OUTSIDE
    // the attributable structural / boundary region is still a real Task-level
    // impact root. Resolve its conclusion with the SAME task-level closure rule
    // the task-local exit uses (changed Task + same-slice successors + task
    // dependents + downstream Slices): a changed Task is never left in
    // `changed_task_ids`-only limbo while its old accepted outcome is still
    // owned by the current Plan — every completed Task gets exactly ONE carry
    // or invalidate conclusion. Unaffected siblings keep their original
    // accepted outcome. An unprovable closure fails closed exactly like the
    // task-local exit (never guessed, never silently carried).
    if (changedRoots.length > 0) {
      const closure = computeDownstreamClosure(changedRoots, prev, cand);
      if (closure === null) {
        return buildDisposition(input, 'unresolved', [], [], [], 'CLOSURE_UNPROVABLE');
      }
      for (const taskId of closure) invalidated.add(taskId);
    }
    const carry = computeCarryForwardOutsideInvalidated(
      reliableCompletion,
      invalidated,
      prevTaskDigests,
      candTaskDigests,
    );
    return buildDisposition(input, 'slice-wide', changedTaskIds, carry, [...invalidated].sort());
  };

  // The Stage Contract fingerprint (adapter: stage-global fields ONLY) is a
  // GLOBAL boundary fact, but a delta on it is NOT an invalidation trigger by
  // itself: HP-002 forbids invalidating on a digest alone ("不以 ... digest 单独
  // 失效") and E2E-38 forbids "仅 global digest 改变全重跑". The engine instead
  // attributes the impact through the Slice / Task / Authority facts it can
  // actually re-read (subset-global: only the affected Slices plus their
  // downstream Slices invalidate, unaffected completed Tasks carry forward).
  // It escalates to stage-wide only where a global delta is provably
  // unattributable — an unowned Authority ref, or an attributable region that
  // already covers every declared Slice — or where a non-empty attributable
  // region leaves no slice-local remainder to preserve.

  // A cyclic Slice dependency graph makes the execution order (and therefore
  // the downstream closure) unprovable: fail closed as unresolved before any
  // structural comparison is trusted (§10.10: 无法完整证明 → fail-closed).
  const topoOrder = sliceTopologicalOrder([...prev.slices, ...cand.slices]);
  if (topoOrder === null) {
    return buildDisposition(input, 'unresolved', [], [], [], 'CLOSURE_UNPROVABLE');
  }

  const prevSliceIds = new Set(prev.slices.map((s) => s.slice_id));
  const candSliceIds = new Set(cand.slices.map((s) => s.slice_id));

  // Structural boundary targets accumulate into ONE precise slice-wide exit;
  // a global authority change that cannot be attributed to Slices escalates
  // to stage-wide immediately (§8.1).
  const boundaryTargets = new Set<string>();

  // Slice set identity: adding or removing a Slice targets exactly the added/
  // removed Slices plus their transitive downstream Slices (§8.1: 结构变化可
  // 局部证明安全时按 slice-wide 精确失效).
  for (const sliceId of prevSliceIds) if (!candSliceIds.has(sliceId)) boundaryTargets.add(sliceId);
  for (const sliceId of candSliceIds) if (!prevSliceIds.has(sliceId)) boundaryTargets.add(sliceId);

  // Authority reference SET identity + content attribution (§8.1: 全局
  // Authority 改变无法归属单个 Slice 时 → stage-wide；归属明确时按所属
  // Slice 精确 slice-wide).
  const sameSet = (a: readonly string[], b: readonly string[]): boolean => {
    const sa = uniqueSorted(a);
    const sb = uniqueSorted(b);
    return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
  };
  const refOwners = buildRefOwnerSlices(prev, cand);
  if (!sameSet(prev.authority_ref_ids, cand.authority_ref_ids)) {
    const prevAuth = new Set(prev.authority_ref_ids);
    const candAuth = new Set(cand.authority_ref_ids);
    const deltaRefs = [...prevAuth, ...candAuth].filter((id) => !prevAuth.has(id) || !candAuth.has(id));
    for (const refId of uniqueSorted(deltaRefs)) {
      const owners = refOwners.get(refId);
      if (owners === undefined || owners.size === 0) return stageWide();
      for (const owner of owners) boundaryTargets.add(owner);
    }
  }

  // Stage-GLOBAL contract semantics (§8.1 / HP-002 / E2E-38). A changed
  // `stage_contract_digest` is NOT an invalidation trigger by itself — an
  // opaque digest only says "the stage-global boundary MAY have moved". The
  // engine re-reads the semantic facts and attributes the delta:
  //   - Map-entry Authority ref deltas follow the SAME owner attribution as a
  //     normal Authority delta (unowned → unattributable global → stage-wide;
  //     owned → exactly those Slices);
  //   - a proven stage-global requirement / execution-boundary delta (Map
  //     goal / entry_criteria / depends_on, shared_forbidden_paths,
  //     default_required_skills) applies to EVERY declared Slice, so its
  //     attributable region is the whole declared Stage boundary → stage-wide;
  //   - an identity-only delta (e.g. project_stage_map_ref re-spelling) changes
  //     no semantic field and triggers nothing.
  // When the digest moved but either side carries no re-readable semantics the
  // impact is unprovable: fail closed as STAGE_CONTRACT_UNPROVABLE — never
  // silently carry every Task forward, never blanket-invalidate on the hash.
  if (prev.stage_contract_digest !== cand.stage_contract_digest) {
    const prevStage = prev.stage_contract_semantics;
    const candStage = cand.stage_contract_semantics;
    if (prevStage === undefined || candStage === undefined) {
      return buildDisposition(input, 'unresolved', [], [], [], 'STAGE_CONTRACT_UNPROVABLE');
    }
    if (!sameSet(prevStage.map_authority_refs, candStage.map_authority_refs)) {
      const prevMapAuth = new Set(prevStage.map_authority_refs);
      const candMapAuth = new Set(candStage.map_authority_refs);
      const deltaRefs = [...prevMapAuth, ...candMapAuth].filter((id) => !prevMapAuth.has(id) || !candMapAuth.has(id));
      for (const refId of uniqueSorted(deltaRefs)) {
        const owners = refOwners.get(refId);
        if (owners === undefined || owners.size === 0) return stageWide();
        for (const owner of owners) boundaryTargets.add(owner);
      }
    }
    const stageGlobalSemanticDelta =
      prevStage.goal_digest !== candStage.goal_digest ||
      prevStage.entry_criteria_digest !== candStage.entry_criteria_digest ||
      prevStage.boundary_rationale_digest !== candStage.boundary_rationale_digest ||
      prevStage.seam_downstream_digest !== candStage.seam_downstream_digest ||
      prevStage.stage_depends_on !== candStage.stage_depends_on ||
      !sameSet(prevStage.shared_forbidden_paths, candStage.shared_forbidden_paths) ||
      !sameSet(prevStage.default_required_skills, candStage.default_required_skills);
    if (stageGlobalSemanticDelta) return stageWide();
  }

  // Per-Slice proof boundary and structural facts must be identical; a Slice
  // without changed Tasks must also keep its whole Slice contract digest
  // (§10.10: Slice proof index / 执行范围变化 → 该 Slice 及下游 slice-wide).
  const sliceOfTask = new Map<string, string>();
  for (const snap of [prev, cand]) {
    for (const t of snap.tasks) {
      if (!sliceOfTask.has(t.task_id)) sliceOfTask.set(t.task_id, t.slice_id);
    }
  }
  const changedSlices = new Set<string>();
  for (const taskId of changedTaskIds) {
    const sliceId = sliceOfTask.get(taskId);
    if (sliceId !== undefined) changedSlices.add(sliceId);
  }
  const prevSliceById = new Map(prev.slices.map((s) => [s.slice_id, s]));
  const candSliceById = new Map(cand.slices.map((s) => [s.slice_id, s]));
  const prevTaskById = new Map(prev.tasks.map((t) => [t.task_id, t]));
  const candTaskById = new Map(cand.tasks.map((t) => [t.task_id, t]));
  for (const sliceId of candSliceIds) {
    if (!prevSliceIds.has(sliceId)) continue; // handled by the set identity rule
    const ps = prevSliceById.get(sliceId)!;
    const cs = candSliceById.get(sliceId)!;
    // Slice-LEVEL proof-boundary comparison (cv-1 repair): the slice's own
    // contract digest (goal/depends_on/authority refs, WITHOUT task blocks)
    // is compared UNCONDITIONALLY — a slice-level boundary change forces
    // slice-wide invalidation even when a same-slice task goal/contract also
    // changed (which previously masked it via changedSlices).
    if (ps.slice_level_digest !== cs.slice_level_digest) boundaryTargets.add(sliceId);
    else if (proofIndexDigest(ps.proof_index) !== proofIndexDigest(cs.proof_index)) boundaryTargets.add(sliceId);
    else if (sliceStructuralDigest(ps) !== sliceStructuralDigest(cs)) boundaryTargets.add(sliceId);
    // TASK-LEVEL proof-boundary comparison (cv-1-recheck-1): a task's
    // proof-boundary digest (semantic_scope / proof_obligation_ids /
    // code_anchors / verification_refs) is compared per task UNCONDITIONALLY
    // — the completed predecessor's boundary change must not be masked by
    // another same-slice task's ordinary goal change. Absent on both sides
    // (raw engine fixtures) → no signal.
    else if (
      ps.task_ids.some(
        (taskId) =>
          (prevTaskById.get(taskId)?.task_proof_digest ?? undefined) !==
          (candTaskById.get(taskId)?.task_proof_digest ?? undefined),
      )
    )
      boundaryTargets.add(sliceId);
    else if (!changedSlices.has(sliceId) && ps.slice_contract_digest !== cs.slice_contract_digest) boundaryTargets.add(sliceId);
  }

  // Reference binding attribution: an authority CONTENT change outside the
  // changed Tasks is slice-wide when attributable to Slices, and stage-wide
  // when no Slice references it (global authority, §8.1); the replanned
  // Task's own entity re-render is expected and absorbed by the Task-level
  // closure.
  const prevBindings = new Map(
    Object.entries(prev.reference_index).map(([refId, desc]) => [refId, referenceBindingDigest(desc)] as const),
  );
  const candBindings = new Map(
    Object.entries(cand.reference_index).map(([refId, desc]) => [refId, referenceBindingDigest(desc)] as const),
  );
  // Plan-internal derived descriptors (goal/task refs generated from the
  // Thin Plan) never participate in the Authority content delta — their
  // file/section digests track plan-file/block edits, which are plan
  // metadata travelling through execution_binding / plan_digest instead
  // (S03-F-T01 locality; Case 4 metadata-only change stays task-local).
  const bindingDelta = new Set<string>([
    ...[...prevBindings.keys(), ...candBindings.keys()].filter(
      (refId) =>
        !isPlanInternalDerivedRef(prev, refId) &&
        !isPlanInternalDerivedRef(cand, refId) &&
        prevBindings.get(refId) !== candBindings.get(refId),
    ),
  ]);
  if (bindingDelta.size > 0) {
    const ownedByChanged = new Set<string>();
    for (const snap of [prev, cand]) {
      for (const t of snap.tasks) {
        if (changedTaskIds.includes(t.task_id)) for (const ref of t.refs) ownedByChanged.add(ref);
      }
    }
    for (const refId of [...bindingDelta].sort()) {
      if (ownedByChanged.has(refId)) continue;
      const owners = refOwners.get(refId);
      if (owners === undefined || owners.size === 0) return stageWide();
      for (const owner of owners) boundaryTargets.add(owner);
    }
  }

  if (boundaryTargets.size > 0) {
    // §8.1: an Authority/binding-only change (NO Task contract root) whose
    // affected Slice closure already covers EVERY declared Slice leaves no
    // slice-local remainder — the whole Stage re-establishes, so the honest
    // classification is stage-wide: empty changed root, nothing carried
    // forward, the full declared Stage task set invalidated. Genuinely
    // PARTIAL regions stay slice-wide (and keep requiring a non-empty
    // changed root at admission time).
    if (changedTaskIds.length === 0) {
      const downstreamOfTargets = computeDownstreamSlices([...boundaryTargets], prev, cand);
      const affected = new Set<string>([...boundaryTargets, ...downstreamOfTargets]);
      const declaredSlices = new Set<string>([...prevSliceIds, ...candSliceIds]);
      if ([...declaredSlices].every((sliceId) => affected.has(sliceId))) return stageWide();
    }
    return sliceWideOver(boundaryTargets, changedTaskIds);
  }

  if (changedTaskIds.length === 0) {
    // No Task contract changed and no attributable Slice/Authority delta: a
    // task-local no-op. A `stage_contract_digest` delta was already resolved
    // above — a real stage-global semantic delta either attributed to a proper
    // Slice region or escalated to stage-wide, an unprovable delta failed
    // closed, and only an identity-only / no-semantic-impact delta reaches
    // here. So every completed Task still in the candidate plan carries
    // forward (its own contract digest matches by construction); the Stage
    // Review still re-establishes the Stage boundary on the integrated
    // snapshot.
    const carry = uniqueSorted(reliableCompletion.filter((id) => candTaskDigests.has(id)));
    return buildDisposition(input, 'task-local', [], carry, []);
  }

  // Single-root rule: the change must be "current Task + its downstream
  // dependency closure" (§10.10). The root is the earliest changed Task in
  // global execution order; every other changed Task must lie inside the
  // root's closure, otherwise the change has independent roots → slice-wide.
  const globalOrder: string[] = [];
  for (const sliceId of topoOrder) {
    for (const taskId of candSliceById.get(sliceId)?.task_ids ?? prevSliceById.get(sliceId)?.task_ids ?? []) {
      if (!globalOrder.includes(taskId)) globalOrder.push(taskId);
    }
  }
  const root = [...changedTaskIds].sort((a, b) => globalOrder.indexOf(a) - globalOrder.indexOf(b))[0];

  const closure = computeDownstreamClosure([root], prev, cand);
  if (closure === null) {
    // The dependency closure cannot be proven (unknown dependency target or
    // a dependency cycle): fail closed, never guess task-local.
    return buildDisposition(input, 'unresolved', [], [], [], 'CLOSURE_UNPROVABLE');
  }
  if (changedTaskIds.some((taskId) => !closure.has(taskId))) {
    // Independent change roots cannot be proven local: the precise slice-wide
    // region covers every changed Task's Slice plus its downstream Slices.
    const roots = new Set<string>();
    for (const taskId of changedTaskIds) {
      const sliceId = sliceOfTask.get(taskId);
      if (sliceId === undefined) return buildDisposition(input, 'unresolved', [], [], [], 'CLOSURE_UNPROVABLE');
      roots.add(sliceId);
    }
    return sliceWideOver(roots);
  }

  const invalidated = [...closure].sort();
  const carry = computeCarryForward(
    reliableCompletion,
    changedTaskIds,
    closure,
    prevTaskDigests,
    candTaskDigests,
    cand,
  );
  return buildDisposition(input, 'task-local', changedTaskIds, carry, invalidated);
}
