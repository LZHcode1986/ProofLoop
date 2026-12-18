/**
 * @proofloop/runtime — Slice lane facts, progression and milestone barriers
 * (S03-C-T02).
 *
 * The lane seam is deliberately mechanical and read-only.  It constructs and
 * validates Brain-owned MES envelopes, checks the closed Task transition path,
 * and evaluates the two Execute milestones from supplied facts.  It never
 * writes MES, selects a successor, or persists a token.
 */
import { CANONICAL_STAGE_ID_RE, SchemaValidationError } from '@proofloop/kernel';
import {
  MES_SCHEMA_VERSION,
  MES_SLICE_ID_RE,
  MES_TASK_ID_RE,
  MES_TASK_STATUSES,
} from '../mes/types';
import type {
  MesFactEnvelope,
  MesGitBasis,
  MesPlanBinding,
  MesTaskStatus,
} from '../mes/types';
import {
  validateMesFactBinding,
  isCanonicalRootRelativeRef,
  resolveAcceptedGenerationCycle,
} from '../mes/binding';
import { isCanonicalWorktreeIdentity } from '../git-worktree';
import { validateMesFactEnvelope, isExecuteResult } from '../mes/validate';
// (S43-A-T01 / PO-S43-A-01..03) The Evidence owner's read-only source
// qualification for the Planning relations it reconstructed from the exact
// Git-backed read. Read-side only: it never becomes a durable fact and never
// proves Task / Result / Work / Integration / seam.
import { isOwnerDerivedPlanningRelationView } from '../evidence/evidence-binding';
import { MES_LANE_WORK_ID_RE, laneWorkIdFactForm } from './constants';
import {
  EffectiveOutcomeError,
  crossCheckAcceptedOutcomes,
  previousMismatch,
  resolveEffectiveOutcomes,
  resolvePlanSuccession,
} from './effective-outcome';
import type { AcceptedOutcomeCheckInput, PlanSuccession, TaskEffectiveStatus } from './effective-outcome';

import {
  hasAcceptedPlanReaderProvenance,
  readAcceptedPlanReaderProvenance,
  readAcceptedPlanSliceObligationFingerprints,
} from '../mes/accepted-plan-reader';
import type {
  AcceptedPlanObligationFingerprints,
  AcceptedPlanSliceObligationFingerprint,
  AcceptedPlanTaskObligationFingerprint,
} from '../mes/accepted-plan-reader';
import {
  computeGraphDigest,
  isAcceptedPlanTaskGraph,
  type AcceptedPlanTaskGraph,
} from './plan-task-graph';
import {
  isDependencySatisfiedInConsumerBasis,
  isLaneBasisActuallyCheckedOut,
  observeAcceptedIntegratedOutputGaps,
  observeHistoricalSliceOutputAvailability,
  type HistoricalProducedOutputTaskObservation,
  type HistoricalSliceOutputAvailability,
  SuccessorBarrierError,
} from './successor-barrier';
import { readGitHead } from '../git-source';
import {
  classifySliceProofImpact,
  SliceProofBindingError,
  type ClassifySliceProofImpactInput,
} from './slice-proof-binding';
import {
  deriveSliceProofImpact,
  resolveAcceptedGenerationBasisHead,
  SliceProofProjectionError,
} from './slice-proof-projection';

/** Closed lane milestone names. */
export const LANE_MILESTONES = [
  'SLICE_CANDIDATE_READY',
  'EXECUTION_READY_FOR_REVIEW',
] as const;
export type LaneMilestone = (typeof LANE_MILESTONES)[number];
/** Closed Task statuses owned by the MES contract. */
export const LANE_TASK_STATUSES = MES_TASK_STATUSES;
export const TASK_STATUSES = MES_TASK_STATUSES;

/** Typed fail-closed lane outcomes. */
export type LaneProgressionCode =
  | 'RESULT_INVALID'
  | 'RESULT_BINDING_MISMATCH'
  /**
   * (FM C3) A precise, observable Plan/evidence gap: the supplied inputs cannot
   * prove the current accepted-Plan classification / seam availability (missing
   * accepted-graph coverage, EXISTING_SEAM without a re-readable basis) or the
   * unchanged-outcome carry-forward of an older legitimate integration fact.
   * Distinct from `RESULT_BINDING_MISMATCH` (forged / misbound input): the gap
   * never claims the historical fact is invalid — it reports that this seam
   * lacks the re-readable evidence to decide.
   */
  | 'PLAN_GAP';

export interface LaneFieldError {
  readonly path: string;
  readonly message: string;
}

/** Error raised by malformed lane facts, illegal transitions or unmet guards. */
export class LaneProgressionError extends Error {
  public readonly code: LaneProgressionCode;
  /** Alias used by Result-style consumers. */
  public readonly outcome: LaneProgressionCode;
  public readonly fieldErrors: readonly LaneFieldError[];

  constructor(
    code: LaneProgressionCode,
    message: string,
    fieldErrors: readonly LaneFieldError[] = [],
  ) {
    super(message);
    this.name = 'LaneProgressionError';
    this.code = code;
    this.outcome = code;
    this.fieldErrors = fieldErrors;
    Object.setPrototypeOf(this, LaneProgressionError.prototype);
  }
}

/** Input accepted by the Work-fact builder (snake_case is the canonical form). */
export interface LaneWorkFactInput {
  readonly fact_id?: string;
  readonly stage_id: string;
  readonly slice_id: string;
  readonly work_id: string;
  readonly authority_refs: readonly string[];
  readonly plan_binding: MesPlanBinding;
  readonly git_basis: MesGitBasis;
  /** (Change C / .agents/contracts/brain/automation/execution.md#/entities/work-attempt-currentness) Optional Work-attempt successor edge (null = lineage root). */
  readonly supersedes_work_ref?: string | null;
  /** Dispatch token is accepted as projection input but never emitted in the fact. */
  readonly actionToken?: string;
}

/** Builder-only camelCase convenience form; output remains the MES shape. */
export interface LaneWorkFactInputCamel {
  readonly factId?: string;
  readonly stageId: string;
  readonly sliceId: string;
  readonly workId: string;
  readonly authorityRefs: readonly string[];
  readonly planBinding: MesPlanBinding;
  readonly gitBasis: MesGitBasis;
  /** (Change C / .agents/contracts/brain/automation/execution.md#/entities/work-attempt-currentness) Optional Work-attempt successor edge (null = lineage root). */
  readonly supersedesWorkRef?: string | null;
  readonly actionToken?: string;
}

/** Completion proof supplied by Brain after ACK + durable Result write. */
export interface TaskCompletionProof {
  /** Brain ACK disposition; must be ACCEPTED. */
  readonly resultDisposition?: unknown;
  /** True only after the corresponding Result is durably written. */
  readonly resultDurable?: unknown;
  /** Accepted-result aliases are supported for mechanical callers. */
  readonly resultAccepted?: unknown;
  readonly durableResult?: unknown;
  readonly acceptedResultRef?: unknown;
  readonly durableFacts?: readonly unknown[];
  readonly ack?: Record<string, unknown>;
}

/** Object form of a Task transition request. */
export interface TaskTransitionInput {
  readonly currentStatus?: MesTaskStatus;
  readonly nextStatus?: MesTaskStatus;
  readonly from?: MesTaskStatus;
  readonly to?: MesTaskStatus;
  readonly completionProof?: TaskCompletionProof;
  readonly resultDisposition?: unknown;
  readonly resultDurable?: unknown;
  readonly resultAccepted?: unknown;
  readonly durableResult?: unknown;
  readonly acceptedResultRef?: unknown;
  readonly durableFacts?: readonly unknown[];
  /**
   * Expected canonical task id for the completion barrier (residual
   * closure): when supplied, a TASK_COMPLETE completion proof's durable
   * result envelope must be scoped to exactly this task.
   */
  readonly taskId?: string;
  readonly task_id?: string;
}

/** Input to the Slice candidate milestone guard. */
export interface SliceCandidateInput {
  readonly plannedTaskIds?: readonly string[];
  readonly taskStatuses?: readonly unknown[];
  readonly durableFacts?: readonly unknown[];
  readonly selfCheckPassed?: boolean;
}

/** Input to the stage execution milestone guard. */
export interface ExecutionReadyForReviewInput {
  readonly plannedSliceIds?: readonly string[];
  readonly plannedSlices?: readonly string[];
  readonly durableFacts: readonly unknown[];
  /**
   * (Framework Maintenance C3, .agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read / §5.1) The in-process
   * accepted-Plan task-graph capability minted AND sealed by the bounded
   * accepted-Plan reader. It is the ONLY source of the pure/mixed
   * `EXISTING_SEAM` Task classification; a plain JSON / cloned / deserialized
   * shape fails closed (brand + recomputed `graph_digest`), and a graph that
   * carries only the public builder brand — however well-shaped or
   * digest-matching — also fails closed because it never proves the exact
   * accepted Plan blob (reader provenance). Absent → the retained legacy
   * default applies (every planned Slice is `IMPLEMENTATION_MISSING`, never
   * pure seam).
   */
  readonly taskGraph?: unknown;
  /**
   * Canonical project root used to READ accepted `EXISTING_SEAM` obligations at
   * the current integrated snapshot basis (§4.1.1 / §4.3). A dependency seam
   * whose availability cannot be proven from a re-readable basis is never
   * satisfied (fail closed); a caller boolean is never accepted as proof.
   */
  readonly gitRoot?: string;
  /**
   * The current integrated-snapshot Git basis (commit head + canonical lane /
   * primary worktree) at which pure/mixed `EXISTING_SEAM` obligations are
   * re-proven and at which the historical-integration impact classification is
   * bound. The proof is a real Git read at exactly this basis AND the basis must
   * be the ACTUAL checked-out HEAD of a real canonical worktree
   * (`isLaneBasisActuallyCheckedOut`): an arbitrary historical / orphan commit
   * string whose tree merely contains the refs is never the current integrated
   * reality. Never a caller boolean, reuse license or synthetic completion
   * history.
   */
  readonly integratedBasis?: {
    readonly head: string;
    readonly worktree: string;
  };
  /**
   * (Framework Maintenance C3 / .agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse) RAW replan-impact facts
   * consumed when a planned Slice's only durable integration Git fact binds an
   * OLDER accepted Plan generation. It is the ONE impact owner's own input
   * (`ClassifySliceProofImpactInput`): the previous / current accepted-Plan
   * projection facts, the MES-recorded completed Task ids and the reliable
   * accepted-outcome evidence index. It is never a caller pre-classification, a
   * boolean or a reuse credential — the lane re-closes every root / scope /
   * current-graph / Git / ref / digest binding and THEN delegates the ONE
   * `classifySliceProofImpact` classification. Absent → a historical cohort
   * stays a precise `PLAN_GAP` (never an auto carry-forward).
   */
  readonly replanImpact?: ClassifySliceProofImpactInput;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}

function laneFail(
  code: LaneProgressionCode,
  message: string,
  fieldErrors: readonly LaneFieldError[] = [],
): never {
  throw new LaneProgressionError(code, message, fieldErrors);
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || hasControlCharacter(value)) {
    laneFail('RESULT_INVALID', `${label} must be a non-empty string without control characters`, [
      { path: label, message: 'Expected a non-empty string without control characters' },
    ]);
  }
  return value;
}

function canonicalStage(value: unknown, label: string): string {
  const stage = nonEmptyString(value, label);
  if (!CANONICAL_STAGE_ID_RE.test(stage)) laneFail('RESULT_INVALID', `${label} must be a canonical Stage ID`);
  return stage;
}

function canonicalSlice(value: unknown, label: string): string {
  const slice = nonEmptyString(value, label);
  if (!MES_SLICE_ID_RE.test(slice)) laneFail('RESULT_INVALID', `${label} must be a canonical Slice ID`);
  return slice;
}

function canonicalTask(value: unknown, label: string): string {
  const task = nonEmptyString(value, label);
  if (!MES_TASK_ID_RE.test(task)) laneFail('RESULT_INVALID', `${label} must be a canonical Task ID`);
  return task;
}

function expectArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) laneFail('RESULT_INVALID', `${label} must be an array`);
  return value;
}

function ensureNoUnknownFields(value: Record<string, unknown>, known: ReadonlySet<string>, label: string): void {
  const unknown = Object.keys(value).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    laneFail(
      'RESULT_INVALID',
      `${label} contains unknown field(s): ${unknown.map((key) => JSON.stringify(key)).join(', ')}`,
      unknown.map((key) => ({ path: `${label}.${key}`, message: `Unknown field "${key}"` })),
    );
  }
}

function rootRelativeWorktree(value: unknown, label: string): string {
  const worktree = nonEmptyString(value, label);
  if (!isCanonicalWorktreeIdentity(worktree)) {
    laneFail('RESULT_BINDING_MISMATCH', `${label} must be a canonical root-relative worktree path`);
  }
  return worktree;
}

function ensureSliceScope(fact: MesFactEnvelope, label: string): {
  readonly stageId: string;
  readonly sliceId: string;
} {
  const scope = fact.scope;
  if (!isObject(scope)) laneFail('RESULT_BINDING_MISMATCH', `${label} requires a closed scope`);
  const stageId = canonicalStage(scope.stage_id, `${label}.scope.stage_id`);
  const sliceId = canonicalSlice(scope.slice_id, `${label}.scope.slice_id`);
  if (sliceId.slice(0, sliceId.lastIndexOf('-')) !== stageId) {
    laneFail('RESULT_BINDING_MISMATCH', `${label} scope stage/slice mismatch`);
  }
  return { stageId, sliceId };
}

function ensureFactScope(fact: MesFactEnvelope, expectedKind: 'work' | 'task', label: string): {
  readonly stageId: string;
  readonly sliceId: string;
  readonly taskId?: string;
} {
  if (fact.fact_kind !== expectedKind) {
    laneFail('RESULT_INVALID', `${label} must be a ${expectedKind} fact (got ${JSON.stringify(fact.fact_kind)})`);
  }
  const scope = ensureSliceScope(fact, label);
  if (expectedKind === 'work') {
    if (fact.scope?.task_id !== undefined) laneFail('RESULT_INVALID', `${label} lane Work fact must not carry a task scope`);
    return scope;
  }
  const taskId = canonicalTask(fact.scope?.task_id, `${label}.scope.task_id`);
  if (taskId.slice(0, taskId.lastIndexOf('-')) !== scope.sliceId) {
    laneFail('RESULT_BINDING_MISMATCH', `${label} scope task does not belong to its slice`);
  }
  return { ...scope, taskId };
}

/**
 * Canonical MES lane work-identity grammar: the single authority now lives in
 * the leaf module `./constants` (S23-B-T01 / B2), which is what removed the
 * effective-outcome ↔ lane require cycle. This module keeps the old public
 * value as a re-export — a re-export of the one value, never a second copy.
 */
export { MES_LANE_WORK_ID_RE };

function ensureWorkIdentity(fact: MesFactEnvelope, scope: { readonly stageId: string; readonly sliceId: string }, label: string): void {
  const workId = nonEmptyString(fact.work_id, `${label}.work_id`);
  // Work IDs are opaque, but the canonical MES lane form carries its scope.
  // When that form is used, a mismatching Stage/Slice is a binding error;
  // arbitrary opaque IDs remain valid for older planning identities.
  const match = MES_LANE_WORK_ID_RE.exec(workId);
  if (match !== null && (match[1] !== scope.stageId || match[2] !== scope.sliceId)) {
    laneFail('RESULT_BINDING_MISMATCH', `${label}.work_id is bound to ${match[1]}/${match[2]}, not ${scope.stageId}/${scope.sliceId}`);
  }
}

function ensureNormalAcceptedBinding(fact: MesFactEnvelope, label: string): void {
  if (!isObject(fact.plan_binding) || fact.plan_binding.binding_stage !== 'accepted') {
    laneFail('RESULT_BINDING_MISMATCH', `${label} must bind an accepted Plan`);
  }
  if (!isObject(fact.git_basis)) laneFail('RESULT_BINDING_MISMATCH', `${label} requires a Git basis`);
  const head = fact.git_basis.head;
  if (typeof head !== 'string' || !/^[0-9a-f]{40}$/.test(head)) {
    laneFail('RESULT_BINDING_MISMATCH', `${label}.git_basis.head must be a 40-char lowercase Git SHA`);
  }
  nonEmptyString(fact.git_basis.branch, `${label}.git_basis.branch`);
  rootRelativeWorktree(fact.git_basis.worktree, `${label}.git_basis.worktree`);
}

function validateEnvelopeOrLaneError(value: unknown, label: string): MesFactEnvelope {
  try {
    return validateMesFactEnvelope(value);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const fieldErrors = error instanceof SchemaValidationError ? error.fieldErrors : [];
    laneFail('RESULT_INVALID', `${label} failed MES envelope validation: ${detail}`, fieldErrors);
  }
}

/**
 * Validate a lane-start Work fact.  A Work fact is NORMAL/MES-owned, scoped to
 * exactly one Stage and Slice, and deliberately has no action token field.
 */
export function validateLaneWorkFact(value: unknown): MesFactEnvelope {
  const fact = validateEnvelopeOrLaneError(value, 'lane Work fact');
  const scope = ensureFactScope(fact, 'work', 'lane Work fact');
  ensureNormalAcceptedBinding(fact, 'lane Work fact');
  if (fact.created_by !== 'brain') laneFail('RESULT_INVALID', 'lane Work fact must be created_by brain');
  ensureWorkIdentity(fact, scope, 'lane Work fact');
  if (fact.work_id === undefined) laneFail('RESULT_BINDING_MISMATCH', 'lane Work fact requires a work_id');
  nonEmptyString(fact.work_id, 'lane Work fact.work_id');

  // Re-run the canonical fact-kind binding seam with its explicit NORMAL mode;
  // this verifies the same source facts without adding a second persistence
  // path.  `action_token` is rejected by that seam for a work fact.
  try {
    validateMesFactBinding({
      fact_kind: 'work',
      execution_mode: 'NORMAL',
      authority_refs: fact.authority_refs,
      scope: fact.scope,
      work_id: fact.work_id,
      plan_binding: fact.plan_binding,
      git_basis: fact.git_basis,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const fieldErrors = error instanceof SchemaValidationError ? error.fieldErrors : [];
    laneFail('RESULT_BINDING_MISMATCH', `lane Work fact binding failed: ${detail}`, fieldErrors);
  }
  return {
    ...fact,
    scope: { stage_id: scope.stageId, slice_id: scope.sliceId },
  };
}

function readInputField(
  input: Record<string, unknown>,
  snake: string,
  camel: string,
): unknown {
  return Object.prototype.hasOwnProperty.call(input, snake) ? input[snake] : input[camel];
}

/**
 * Construct a canonical lane-start Work fact.  The function accepts either the
 * snake_case builder form or a camelCase convenience form, but its result is
 * always the closed MES envelope and never carries actionToken.
 */
export function buildLaneWorkFact(value: unknown): MesFactEnvelope {
  const input = isObject(value) ? value : undefined;
  if (input === undefined) laneFail('RESULT_INVALID', 'lane Work fact input must be an object');

  // A caller may hand us an already assembled envelope; validate it rather
  // than copying or repairing its fields.
  if (Object.prototype.hasOwnProperty.call(input, 'schema_version') || Object.prototype.hasOwnProperty.call(input, 'fact_kind')) {
    return validateLaneWorkFact(input);
  }

  const allowed = new Set([
    'fact_id', 'factId', 'stage_id', 'stageId', 'slice_id', 'sliceId', 'work_id', 'workId',
    'authority_refs', 'authorityRefs', 'plan_binding', 'planBinding', 'git_basis', 'gitBasis',
    'supersedes_work_ref', 'supersedesWorkRef',
    'actionToken',
  ]);
  ensureNoUnknownFields(input, allowed, 'lane Work fact input');
  if (Object.prototype.hasOwnProperty.call(input, 'actionToken')) nonEmptyString(input.actionToken, 'lane Work fact.actionToken');

  const stageId = canonicalStage(readInputField(input, 'stage_id', 'stageId'), 'lane Work fact.stage_id');
  const sliceId = canonicalSlice(readInputField(input, 'slice_id', 'sliceId'), 'lane Work fact.slice_id');
  if (sliceId.slice(0, sliceId.lastIndexOf('-')) !== stageId) {
    laneFail('RESULT_BINDING_MISMATCH', 'lane Work fact stage_id and slice_id do not match');
  }
  const workId = nonEmptyString(readInputField(input, 'work_id', 'workId'), 'lane Work fact.work_id');
  const suppliedFactId = readInputField(input, 'fact_id', 'factId');
  const factId = suppliedFactId === undefined
    ? workId.startsWith('mes:work:')
      ? laneWorkIdFactForm(workId)
      : `mes:fact:work:${stageId}:${sliceId}:${workId}`
    : nonEmptyString(suppliedFactId, 'lane Work fact.fact_id');

  const envelope = {
    schema_version: MES_SCHEMA_VERSION,
    fact_id: factId,
    fact_kind: 'work' as const,
    created_by: 'brain' as const,
    authority_refs: readInputField(input, 'authority_refs', 'authorityRefs'),
    scope: { stage_id: stageId, slice_id: sliceId },
    work_id: workId,
    supersedes_work_ref: readInputField(input, 'supersedes_work_ref', 'supersedesWorkRef'),
    plan_binding: readInputField(input, 'plan_binding', 'planBinding'),
    git_basis: readInputField(input, 'git_basis', 'gitBasis'),
  };
  return validateLaneWorkFact(envelope);
}

/** Validate a durable Task status fact and its task/slice closure. */
export function validateTaskFact(value: unknown): MesFactEnvelope {
  const fact = validateEnvelopeOrLaneError(value, 'Task fact');
  const scope = ensureFactScope(fact, 'task', 'Task fact');
  ensureNormalAcceptedBinding(fact, 'Task fact');
  if (fact.created_by !== 'brain') laneFail('RESULT_INVALID', 'Task fact must be created_by brain');
  ensureWorkIdentity(fact, scope, 'Task fact');
  if (fact.work_id === undefined) laneFail('RESULT_BINDING_MISMATCH', 'Task fact requires a work_id');
  if (typeof fact.task_status !== 'string' || !(MES_TASK_STATUSES as readonly string[]).includes(fact.task_status)) {
    laneFail('RESULT_INVALID', 'Task fact carries an unknown task_status');
  }
  if (!Array.isArray(fact.depends_on_task_ids)) laneFail('RESULT_INVALID', 'Task fact requires depends_on_task_ids');
  return {
    ...fact,
    scope: { stage_id: scope.stageId, slice_id: scope.sliceId, task_id: scope.taskId },
  };
}

function proofObject(value: unknown): Record<string, unknown> | undefined {
  if (!isObject(value)) return undefined;
  return value;
}

function getProofValue(proof: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(proof, key)) return proof[key];
  }
  return undefined;
}

/**
 * Closed Execute result-ref grammar: canonical MES durable refs are always
 * `mes:result:<...>` (root-relative MES namespace, no control/whitespace). A
 * caller-supplied partial object like `{fact_kind:'result', result_ref:'fake'}`
 * can never satisfy this grammar (S03-STAGE-REVIEW-F001).
 */
function isCanonicalExecuteResultRef(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (!value.startsWith('mes:result:') || value.length <= 'mes:result:'.length) return false;
  if (hasControlCharacter(value)) return false;
  return isCanonicalRootRelativeRef(value);
}

/**
 * A FULLY VALIDATED durable Execute result envelope (S03-STAGE-REVIEW-F001):
 * the supplied object must pass the closed MES envelope validator, be a
 * `result`-kind fact that is an EXECUTE result (legacy S01 results are never a
 * completion proof), carry a canonical `mes:result:` result_ref and a
 * canonical task scope. A caller-supplied partial pseudo-envelope
 * (`{fact_kind:'result', result_ref:'fake'}`) fails envelope validation and
 * returns `undefined` — it can never satisfy TASK_COMPLETE.
 */
function validatedExecuteResultEnvelope(value: unknown): MesFactEnvelope | undefined {
  if (!isObject(value)) return undefined;
  let fact: MesFactEnvelope;
  try {
    fact = validateMesFactEnvelope(value);
  } catch {
    return undefined;
  }
  if (fact.fact_kind !== 'result' || !isExecuteResult(fact)) return undefined;
  const scope = isObject(fact.scope) ? fact.scope : undefined;
  if (typeof scope?.task_id !== 'string' || !MES_TASK_ID_RE.test(scope.task_id)) return undefined;
  if (!isCanonicalExecuteResultRef(fact.result_ref)) return undefined;
  return fact;
}

/**
 * Exact accepted ACK/result relation: the accepted result ref explicitly
 * named by the ACK (or the proof-level alias) that the durable envelope must
 * carry. Returns `undefined` when no ref is named at all (the relation is
 * then closed by the validated envelope + ACCEPTED disposition alone; the
 * boolean flag fixture path is preserved).
 */
function explicitAckResultRef(
  proof: Record<string, unknown>,
  ack: Record<string, unknown> | undefined,
): unknown {
  const direct = getProofValue(proof, 'acceptedResultRef', 'accepted_result_ref');
  if (direct !== undefined) return direct;
  if (ack === undefined) return undefined;
  return getProofValue(ack, 'acceptedResultRef', 'accepted_result_ref', 'resultRef', 'result_ref');
}

/**
 * Durable-result proof path: `true` (mechanical boolean alias, caller-
 * projected and preserved) or a FULLY VALIDATED durable Execute result
 * envelope. A caller-supplied partial object is never accepted.
 */
function durableResultValue(value: unknown): boolean {
  if (value === true) return true;
  return validatedExecuteResultEnvelope(value) !== undefined;
}

/**
 * True only when the supplied proof shows ACK ACCEPTED AND a durable Result.
 *
 * (S03-STAGE-REVIEW-F001) A caller-supplied PARTIAL object can never satisfy
 * completion:
 *   - `durableResult` / `durableFacts` entries must be FULLY VALIDATED durable
 *     Execute result envelopes (closed MES envelope validation + execute-kind
 *     predicate + canonical `mes:result:` ref + canonical task scope) — a
 *     `{fact_kind:'result', result_ref:'fake'}` pseudo-envelope fails closed;
 *   - the durableFacts path additionally requires the EXACT accepted
 *     ACK/result relation: the ref explicitly named by the ACK / proof
 *     (`acceptedResultRef` etc.) must exactly equal the durable envelope
 *     result_ref (no vacuous `undefined` match) and a NON-string named ref
 *     fails closed even in the single durableResult path;
 *   - when an `expectedTaskId` is supplied (durable buildTaskFact / task-
 *     scoped transition), the validated durable envelope's scope.task_id
 *     must EXACTLY equal it — a fully valid envelope / accepted ref for
 *     S03-A-T01 can never satisfy TASK_COMPLETE for S03-A-T02;
 *   - the preserved Brain-projected boolean flag fixture
 *     (`resultDisposition: 'ACCEPTED', resultDurable: true`) and the boolean
 *     durable aliases keep working for mechanical callers.
 */
export function hasAcceptedDurableResult(proofValue: unknown, expectedTaskId?: string): boolean {
  const proof = proofObject(proofValue);
  if (proof === undefined) return false;

  const ack = proofObject(proof.ack);
  const disposition = getProofValue(proof, 'resultDisposition', 'result_disposition', 'ackResultDisposition') ??
    (ack === undefined ? undefined : getProofValue(ack, 'resultDisposition', 'result_disposition'));
  const acceptedAlias = getProofValue(proof, 'resultAccepted', 'result_accepted', 'accepted') === true;
  // An explicit ACK disposition is authoritative; contradictory aliases never
  // upgrade a REJECTED/unknown disposition into an accepted completion.
  if (disposition !== undefined ? disposition !== 'ACCEPTED' : !acceptedAlias) return false;

  // Brain-projected durable flags (closed booleans) — the preserved
  // legitimate completion fixture path.
  const durable = getProofValue(proof, 'resultDurable', 'result_durable', 'resultPersisted', 'result_persisted');
  if (durable === true) return true;

  // Single durableResult path: the object must be a fully validated durable
  // Execute result envelope; when the ACK names an exact accepted result ref,
  // the envelope must carry exactly that ref.
  const durableObject = getProofValue(proof, 'durableResult');
  if (durableResultValue(durableObject)) {
    const envelope = validatedExecuteResultEnvelope(durableObject);
    if (envelope === undefined) return true; // boolean alias — caller-projected, preserved
    // (residual closure) task-scoped relation: the durable envelope must be
    // scoped to the EXACT expected task when one is supplied.
    if (expectedTaskId !== undefined && envelope.scope?.task_id !== expectedTaskId) return false;
    const namedRef = explicitAckResultRef(proof, ack);
    if (namedRef !== undefined) {
      // A NON-string named ref fails closed (it is never treated as absent).
      if (typeof namedRef !== 'string') return false;
      return namedRef === envelope.result_ref;
    }
    return true;
  }

  // durableFacts array path: every counted entry must be a fully validated
  // Execute result envelope AND the ACK must name the exact result ref — a
  // missing named ref never matches vacuously.
  const durableFacts = getProofValue(proof, 'durableFacts');
  if (Array.isArray(durableFacts)) {
    const namedRef = explicitAckResultRef(proof, ack);
    if (namedRef === undefined || typeof namedRef !== 'string') return false;
    return durableFacts.some((fact) => {
      const envelope = validatedExecuteResultEnvelope(fact);
      if (envelope === undefined) return false;
      if (expectedTaskId !== undefined && envelope.scope?.task_id !== expectedTaskId) return false;
      return envelope.result_ref === namedRef;
    });
  }
  return false;
}

/**
 * Forward-monotonic Task status progression (.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse / §4.3 / §5.1):
 * the enum is retained as a real-event record, NOT an independent permission
 * chain. Completion is authorized by the closed TASK_COMPLETE proof
 * (`hasAcceptedDurableResult`), so any non-complete status may complete directly
 * — a record-gap Task advertised as PLANNED (or with no durable process fact)
 * completes without fabricating the missing IN_PROGRESS / TASK_RESULT_SUBMITTED
 * history. No transition moves backwards and TASK_COMPLETE is terminal.
 */
export const TASK_STATUS_TRANSITIONS: Readonly<Record<MesTaskStatus, readonly MesTaskStatus[]>> = {
  PLANNED: ['IN_PROGRESS', 'TASK_COMPLETE'],
  IN_PROGRESS: ['TASK_RESULT_SUBMITTED', 'TASK_COMPLETE'],
  TASK_RESULT_SUBMITTED: ['TASK_COMPLETE'],
  TASK_COMPLETE: [],
};

/**
 * Closed legal transition predicate, including the completion barrier.
 * When an `expectedTaskId` is supplied (durable/task-scoped completion
 * seam), the TASK_COMPLETE proof's durable result envelope must be scoped
 * to exactly that task (S03-STAGE-REVIEW-F001 residual closure).
 */
export function isLegalTaskTransition(
  currentStatus: unknown,
  nextStatus: unknown,
  proof?: unknown,
  expectedTaskId?: string,
): boolean {
  if (
    typeof currentStatus !== 'string' ||
    !(MES_TASK_STATUSES as readonly string[]).includes(currentStatus) ||
    typeof nextStatus !== 'string' ||
    !(MES_TASK_STATUSES as readonly string[]).includes(nextStatus)
  ) return false;
  if (!(TASK_STATUS_TRANSITIONS[currentStatus as MesTaskStatus] as readonly string[]).includes(nextStatus)) return false;
  if (nextStatus === 'TASK_COMPLETE' && !hasAcceptedDurableResult(proof, expectedTaskId)) return false;
  return true;
}

/**
 * Assert that a Task transition is legal and closed. An optional
 * `expectedTaskId` closes the TASK_COMPLETE completion relation to exactly
 * that task (S03-STAGE-REVIEW-F001 residual closure).
 */
export function assertTaskTransition(
  currentStatus: unknown,
  nextStatus: unknown,
  proof?: unknown,
  expectedTaskId?: string,
): asserts nextStatus is MesTaskStatus {
  if (!isLegalTaskTransition(currentStatus, nextStatus, proof, expectedTaskId)) {
    if (nextStatus === 'TASK_COMPLETE') {
      laneFail('RESULT_BINDING_MISMATCH', 'TASK_COMPLETE requires Brain ACCEPTED ACK and a durably written Result bound to the expected task');
    }
    laneFail('RESULT_INVALID', `illegal Task status transition ${JSON.stringify(currentStatus)} → ${JSON.stringify(nextStatus)}`);
  }
}

/**
 * Advance a Task status.  Both `(current, next, proof)` and object forms are
 * accepted for callers at different seams; no object form can smuggle a new
 * status machine because the same closed transition table is always used.
 */
export function transitionTaskStatus(
  currentStatus: MesTaskStatus,
  nextStatus: MesTaskStatus,
  proof?: TaskCompletionProof,
): MesTaskStatus;
export function transitionTaskStatus(input: TaskTransitionInput): MesTaskStatus;
export function transitionTaskStatus(
  currentOrInput: unknown,
  nextMaybe?: unknown,
  proofMaybe?: unknown,
): MesTaskStatus {
  let currentStatus: unknown;
  let nextStatus: unknown;
  let proof: unknown;
  let expectedTaskId: string | undefined;
  if (isObject(currentOrInput)) {
    currentStatus = currentOrInput.currentStatus ?? currentOrInput.from;
    nextStatus = currentOrInput.nextStatus ?? currentOrInput.to;
    proof = currentOrInput.completionProof ?? currentOrInput;
    // (residual closure) an object-form transition may carry the expected
    // task id to close the TASK_COMPLETE completion relation to that task.
    const rawTaskId = currentOrInput.taskId ?? currentOrInput.task_id;
    if (rawTaskId !== undefined) {
      expectedTaskId = canonicalTask(rawTaskId, 'task transition.taskId');
    }
  } else {
    currentStatus = currentOrInput;
    nextStatus = nextMaybe;
    proof = proofMaybe;
  }
  assertTaskTransition(currentStatus, nextStatus, proof, expectedTaskId);
  return nextStatus as MesTaskStatus;
}

/** Build a durable Task fact from a builder input (Brain still owns the write). */
export function buildTaskFact(value: unknown, completionProof?: TaskCompletionProof): MesFactEnvelope {
  const input = isObject(value) ? value : undefined;
  if (input === undefined) laneFail('RESULT_INVALID', 'Task fact input must be an object');
  if (Object.prototype.hasOwnProperty.call(input, 'schema_version') || Object.prototype.hasOwnProperty.call(input, 'fact_kind')) {
    const candidate = { ...input };
    const embeddedProof = candidate.completionProof;
    delete candidate.completionProof;
    const fact = validateTaskFact(candidate);
    // (residual closure) durable TASK_COMPLETE building requires the proof's
    // durable Execute result envelope to be scoped to EXACTLY this task.
    if (fact.task_status === 'TASK_COMPLETE' && !hasAcceptedDurableResult(completionProof ?? embeddedProof, fact.scope?.task_id)) {
      laneFail('RESULT_BINDING_MISMATCH', 'building TASK_COMPLETE requires an ACCEPTED + durable Result proof bound to the exact task');
    }
    return fact;
  }

  const known = new Set([
    'fact_id', 'factId', 'task_id', 'taskId', 'task_status', 'status', 'depends_on_task_ids',
    'dependsOnTaskIds', 'blocked_by_task_id', 'blockedByTaskId', 'authority_refs', 'authorityRefs',
    'work_id', 'workId', 'plan_binding', 'planBinding', 'git_basis', 'gitBasis', 'completionProof',
  ]);
  ensureNoUnknownFields(input, known, 'Task fact input');
  const id = canonicalTask(readInputField(input, 'task_id', 'taskId'), 'Task fact.task_id');
  const statusValue = readInputField(input, 'task_status', 'status');
  if (typeof statusValue !== 'string' || !(MES_TASK_STATUSES as readonly string[]).includes(statusValue)) {
    laneFail('RESULT_INVALID', 'Task fact.status must be a closed MES task status');
  }
  const status = statusValue as MesTaskStatus;
  const stageId = id.slice(0, id.indexOf('-'));
  const sliceId = id.slice(0, id.lastIndexOf('-'));
  const workId = nonEmptyString(readInputField(input, 'work_id', 'workId'), 'Task fact.work_id');
  const suppliedFactId = readInputField(input, 'fact_id', 'factId');
  const factId = suppliedFactId === undefined
    ? `mes:fact:task:${id}:${status}`
    : nonEmptyString(suppliedFactId, 'Task fact.fact_id');
  const depends = readInputField(input, 'depends_on_task_ids', 'dependsOnTaskIds');
  const blocked = readInputField(input, 'blocked_by_task_id', 'blockedByTaskId');
  const proof = completionProof ?? input.completionProof;
  // (residual closure) durable TASK_COMPLETE building requires the proof's
  // durable Execute result envelope to be scoped to EXACTLY this task id.
  if (status === 'TASK_COMPLETE' && !hasAcceptedDurableResult(proof, id)) {
    laneFail('RESULT_BINDING_MISMATCH', 'building TASK_COMPLETE requires an ACCEPTED + durable Result proof bound to the exact task');
  }
  const envelope: Record<string, unknown> = {
    schema_version: MES_SCHEMA_VERSION,
    fact_id: factId,
    fact_kind: 'task',
    created_by: 'brain',
    authority_refs: readInputField(input, 'authority_refs', 'authorityRefs'),
    scope: { stage_id: stageId, slice_id: sliceId, task_id: id },
    work_id: workId,
    plan_binding: readInputField(input, 'plan_binding', 'planBinding'),
    git_basis: readInputField(input, 'git_basis', 'gitBasis'),
    task_status: status,
    depends_on_task_ids: depends,
  };
  if (blocked !== undefined) envelope.blocked_by_task_id = blocked;
  return validateTaskFact(envelope);
}

/** Alias matching callers that use the progression wording. */
export const buildTaskProgressionFact = buildTaskFact;
export const validateTaskProgressionFact = validateTaskFact;

function normalizeTaskIds(value: unknown, label: string): string[] {
  const values = expectArray(value, label);
  if (values.length === 0) laneFail('RESULT_INVALID', `${label} must be non-empty`);
  const seen = new Set<string>();
  const output: string[] = [];
  values.forEach((entry, index) => {
    const id = canonicalTask(entry, `${label}[${index}]`);
    if (seen.has(id)) laneFail('RESULT_INVALID', `${label} contains duplicate task ${id}`);
    seen.add(id);
    output.push(id);
  });
  return output;
}

function normalizeStatuses(value: unknown, label: string): MesTaskStatus[] {
  const values = expectArray(value, label);
  if (values.length === 0) laneFail('RESULT_INVALID', `${label} must be non-empty`);
  return values.map((entry, index) => {
    if (typeof entry !== 'string' || !(MES_TASK_STATUSES as readonly string[]).includes(entry)) {
      laneFail('RESULT_INVALID', `${label}[${index}] is not a closed MES task status`);
    }
    return entry as MesTaskStatus;
  });
}

function taskStatusesFromFacts(value: unknown): Map<string, MesTaskStatus> {
  const facts = expectArray(value, 'slice_candidate.durableFacts');
  const latest = new Map<string, MesTaskStatus>();
  for (const [index, raw] of facts.entries()) {
    if (!isObject(raw)) laneFail('RESULT_INVALID', `slice_candidate.durableFacts[${index}] must be an object`);
    if (raw.fact_kind !== 'task') continue;
    // A TASK_COMPLETE marker is only meaningful when the entire durable Task
    // envelope is closed and accepted-bound.  Do not trust a status field from
    // a caller-provided projection as a substitute for Brain/MES facts.
    const fact = validateTaskFact(raw);
    const id = fact.scope?.task_id;
    if (id === undefined) laneFail('RESULT_BINDING_MISMATCH', `slice_candidate.durableFacts[${index}] has no task scope`);
    const status = fact.task_status;
    if (typeof status !== 'string' || !(MES_TASK_STATUSES as readonly string[]).includes(status)) {
      laneFail('RESULT_INVALID', `slice_candidate.durableFacts[${index}] carries an unknown task_status`);
    }
    latest.set(id, status as MesTaskStatus);
  }
  return latest;
}

function evaluateSliceCandidate(value: unknown): boolean {
  const input = isObject(value) ? value : undefined;
  if (input === undefined) laneFail('RESULT_INVALID', 'slice candidate input must be an object');
  ensureNoUnknownFields(input, new Set(['plannedTaskIds', 'taskStatuses', 'durableFacts', 'selfCheckPassed', 'planned_task_ids', 'task_statuses', 'durable_facts', 'self_check_passed']), 'slice_candidate');
  const selfCheck = input.selfCheckPassed ?? input.self_check_passed;
  if (selfCheck !== undefined && typeof selfCheck !== 'boolean') laneFail('RESULT_INVALID', 'slice_candidate.selfCheckPassed must be boolean');
  if (selfCheck !== true) return false;
  const rawIds = input.plannedTaskIds ?? input.planned_task_ids;
  const plannedIds = rawIds === undefined ? undefined : normalizeTaskIds(rawIds, 'slice_candidate.plannedTaskIds');
  if (plannedIds === undefined) return false;
  const rawStatuses = input.taskStatuses ?? input.task_statuses;
  const statuses = rawStatuses === undefined ? undefined : normalizeStatuses(rawStatuses, 'slice_candidate.taskStatuses');
  const rawFacts = input.durableFacts ?? input.durable_facts;
  const factStatuses = rawFacts === undefined ? undefined : taskStatusesFromFacts(rawFacts);

  if (statuses === undefined && factStatuses === undefined) {
    laneFail('RESULT_INVALID', 'slice_candidate requires taskStatuses or durableFacts');
  }
  if (plannedIds !== undefined && statuses !== undefined && statuses.length !== plannedIds.length) return false;
  if (plannedIds !== undefined && factStatuses !== undefined) {
    return plannedIds.every((id) => factStatuses.get(id) === 'TASK_COMPLETE') &&
      (statuses === undefined || statuses.every((status) => status === 'TASK_COMPLETE'));
  }
  if (statuses !== undefined) return statuses.every((status) => status === 'TASK_COMPLETE');
  return [...factStatuses!.values()].length > 0 && [...factStatuses!.values()].every((status) => status === 'TASK_COMPLETE');
}

/** Return whether the Slice has crossed the candidate-ready barrier. */
export function isSliceCandidateReady(value: unknown): boolean {
  return evaluateSliceCandidate(value);
}

/** Assert and return the closed Slice candidate milestone. */
export function assertSliceCandidateReady(value: unknown): 'SLICE_CANDIDATE_READY' {
  if (!evaluateSliceCandidate(value)) laneFail('RESULT_INVALID', 'SLICE_CANDIDATE_READY requires all planned Tasks TASK_COMPLETE and self-check passed');
  return 'SLICE_CANDIDATE_READY';
}

/** Read-only result object for callers that prefer an explicit readiness view. */
export function checkSliceCandidateReady(value: unknown): { readonly state: LaneMilestone; readonly ready: boolean } {
  return {
    state: 'SLICE_CANDIDATE_READY',
    ready: evaluateSliceCandidate(value),
  };
}

function normalizeSliceIds(value: unknown, label: string): string[] {
  const values = expectArray(value, label);
  if (values.length === 0) laneFail('RESULT_INVALID', `${label} must be non-empty`);
  const seen = new Set<string>();
  const output: string[] = [];
  values.forEach((entry, index) => {
    const id = canonicalSlice(entry, `${label}[${index}]`);
    if (seen.has(id)) laneFail('RESULT_INVALID', `${label} contains duplicate Slice ${id}`);
    seen.add(id);
    output.push(id);
  });
  return output;
}

/**
 * Canonical Stage prefix of a canonical Slice id (`S03-A` → `S03`).
 */
function sliceStageOf(sliceId: string): string {
  return sliceId.slice(0, sliceId.lastIndexOf('-'));
}

/**
 * Canonical Slice prefix of a canonical Task id (`S03-A-T01` → `S03-A`).
 */
function taskSliceOf(taskId: string): string {
  return taskId.slice(0, taskId.lastIndexOf('-'));
}


/** Exact accepted-generation lookup key: plan ref + digest + verification_result_ref. */
function generationBindingKey(ref: string, digest: string, verificationResultRef: string | undefined): string {
  return `${ref}\u0000${digest}\u0000${verificationResultRef ?? ''}`;
}

interface GenerationKeyParts {
  readonly ref: string;
  readonly digest: string;
  readonly verificationResultRef: string | undefined;
}

function generationKeyParts(key: string): GenerationKeyParts {
  const parts = key.split('\u0000');
  return { ref: parts[0] ?? '', digest: parts[1] ?? '', verificationResultRef: parts[2] === undefined || parts[2].length === 0 ? undefined : parts[2] };
}

function acceptedBindingVerificationRef(binding: { readonly verification_result_ref?: string }): string | undefined {
  const value = binding.verification_result_ref;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Match one integration-cohort key against a resolved generation identity.
 * A resolved/current accepted chain is matched EXACTLY (including
 * verification_result_ref) so same-summary generations never collapse; the
 * legacy unresolved-chain fallback keeps the pre-existing content-identity match.
 */
function cohortKeyMatchesGeneration(
  cohortKey: string,
  identity: { readonly planRef: string; readonly planDigest: string; readonly verificationResultRef?: string },
  exact: boolean,
): boolean {
  const parts = generationKeyParts(cohortKey);
  if (parts.ref !== identity.planRef || parts.digest !== identity.planDigest) return false;
  if (!exact) return true;
  return parts.verificationResultRef === (identity.verificationResultRef ?? undefined);
}

/** Exact verification identity is required only when the chain has >1 generation sharing the Plan ref+digest. */
function generationMatchNeedsExact(
  generations: readonly { readonly planRef: string; readonly planDigest: string }[],
  planRef: string,
  planDigest: string,
): boolean {
  return generations.filter((generation) => generation.planRef === planRef && generation.planDigest === planDigest).length > 1;
}

/**
 * Close the optional accepted-Plan task-graph capability accepted by the Stage
 * execution milestone (Framework Maintenance C3 / .agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read / §5.1).
 *
 * The ONLY accepted value is the in-process branded capability minted by the
 * bounded accepted-Plan reader; a plain JSON object, a deserialized shape or ANY
 * clone (spread / structuredClone / symbol-copied) is not in the reader-minted
 * WeakSet registry and fails closed. The capability's own `graph_digest` is
 * RECOMPUTED from its frozen task set / edges (accepted-graph-digest
 * verification) and its accepted Plan ref / digest are re-closed before any
 * Slice is classified.
 *
 * The builder brand ALONE is not provenance: it proves only that the public
 * `buildAcceptedPlanTaskGraph` surface minted the pure task/dependency shape,
 * never that the graph was reconstructed from the exact accepted Plan blob
 * (whose Task-level obligation classification is what can grant readiness
 * without an integration). The capability MUST also carry the bounded
 * accepted-Plan reader exact-blob provenance
 * (`hasAcceptedPlanReaderProvenance`) — an exported-builder graph with a
 * matching `graph_digest` fails closed.
 */
function closeAcceptedPlanGraph(value: unknown): AcceptedPlanTaskGraph | undefined {
  if (value === undefined) return undefined;
  if (!isAcceptedPlanTaskGraph(value)) {
    laneFail(
      'RESULT_BINDING_MISMATCH',
      'execution_milestone.taskGraph must be the in-process accepted Plan task graph minted by the bounded accepted-Plan reader (plain / cloned / deserialized shapes fail closed)',
    );
  }
  const graph = value;
  // (FM C3 reader-provenance closure) The builder brand proves only that the
  // PUBLIC builder minted the graph — never that the graph was reconstructed
  // from the exact accepted Plan blob. Only the bounded accepted-Plan reader
  // records that provenance (the exact accepted-generation Git basis it read and
  // hash-verified), so a public-builder graph whose `task_obligations` claim a
  // pure/mixed `EXISTING_SEAM` under a matching `graph_digest` (the frozen
  // formula covers only task ids / edges) can never supply the readiness
  // classification (.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read / §4.3 / §5.1).
  if (!hasAcceptedPlanReaderProvenance(graph)) {
    laneFail(
      'RESULT_BINDING_MISMATCH',
      'execution_milestone.taskGraph carries no bounded accepted-Plan reader provenance: the public builder mints only a pure task/dependency graph and never proves the exact accepted Plan blob, so its obligation classification is not accepted — read the graph with the bounded accepted-Plan reader at the accepted generation Git basis (fail closed, FM C3)',
    );
  }
  if (computeGraphDigest(graph.task_ids, graph.edges) !== graph.graph_digest) {
    laneFail('RESULT_BINDING_MISMATCH', 'execution_milestone.taskGraph.graph_digest does not recompute from its own task set / edges');
  }
  if (typeof graph.accepted_plan_ref !== 'string' || !isCanonicalRootRelativeRef(graph.accepted_plan_ref)) {
    laneFail('RESULT_BINDING_MISMATCH', 'execution_milestone.taskGraph.accepted_plan_ref must be a canonical root-relative Plan ref');
  }
  if (typeof graph.accepted_plan_digest !== 'string' || !/^[0-9a-f]{64}$/.test(graph.accepted_plan_digest)) {
    laneFail('RESULT_BINDING_MISMATCH', 'execution_milestone.taskGraph.accepted_plan_digest must be a 64-char lowercase hex digest');
  }
  return graph;
}

/**
 * Close the optional current integrated-snapshot Git basis (Framework
 * Maintenance C3): the read basis at which accepted `EXISTING_SEAM`
 * obligations are re-proven. It is never a caller boolean or a reuse license —
 * availability is only READ from real Git objects at this basis by the ONE
 * dependency-availability owner (`isDependencySatisfiedInConsumerBasis`).
 */
function closeIntegratedBasis(value: unknown): { readonly head: string; readonly worktree: string } | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) {
    laneFail('RESULT_INVALID', 'execution_milestone.integratedBasis must be a closed {head, worktree} object');
  }
  ensureNoUnknownFields(value, new Set(['head', 'worktree']), 'execution_milestone.integratedBasis');
  const head = value.head;
  if (typeof head !== 'string' || !/^[0-9a-f]{40}$/.test(head)) {
    laneFail('RESULT_BINDING_MISMATCH', 'execution_milestone.integratedBasis.head must be a 40-char lowercase hex Git SHA');
  }
  const worktree = rootRelativeWorktree(value.worktree, 'execution_milestone.integratedBasis.worktree');
  return { head, worktree };
}

/**
 * Re-prove ONE accepted-Plan `EXISTING_SEAM` obligation at the current
 * integrated snapshot basis by delegating to the ONE dependency-availability
 * owner (`isDependencySatisfiedInConsumerBasis`) — no second, weaker readiness
 * classifier. Every root-bound seam ref (anchor included) must resolve in a
 * real Git object at the basis; a missing ref / anchor, an unreadable basis or
 * a caller boolean is never a grant. The typed `SuccessorBarrierError` from
 * malformed closed input is converted into the lane's fail-closed error.
 */
function existingSeamSatisfied(
  taskId: string,
  facts: readonly unknown[],
  graph: AcceptedPlanTaskGraph,
  gitRoot: string,
  basis: { readonly head: string; readonly worktree: string },
): boolean {
  // (FM C3 reliability closure) Availability is bound to the REAL current
  // integrated reality: the claimed basis must be the ACTUAL checked-out HEAD
  // of a real canonical worktree — never an arbitrary historical / orphan commit
  // whose tree merely contains the seam refs.
  if (!isLaneBasisActuallyCheckedOut(gitRoot, basis)) return false;
  try {
    return isDependencySatisfiedInConsumerBasis({
      dependencyTaskId: taskId,
      durableFacts: facts as readonly MesFactEnvelope[],
      acceptedPlanRef: graph.accepted_plan_ref,
      planDigest: graph.accepted_plan_digest,
      consumerBasis: { head: basis.head, worktree: basis.worktree },
      obligations: graph.task_obligations,
      gitRoot,
    });
  } catch (error) {
    if (error instanceof SuccessorBarrierError) {
      laneFail('RESULT_BINDING_MISMATCH', `execution_milestone EXISTING_SEAM availability check for ${taskId} failed closed: ${error.message}`);
    }
    throw error;
  }
}

/**
 * Outcome of ONE historical (older-generation) integration cohort under the
 * CURRENT accepted Plan generation (Framework Maintenance C3 / §2.0).
 */
type HistoricalIntegrationOutcome =
  | { readonly kind: 'carried' }
  | { readonly kind: 'impacted'; readonly detail?: string }
  | { readonly kind: 'unprovable'; readonly detail: string };

/**
 * (S93-H-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg`) One planned
 * Slice's narrow-carry answer: `carried` when the closed obligation fingerprint
 * is proven equal across every strictly older fact-bound generation AND the
 * Slice's historical produced output is proven usable in the current consumer
 * basis, otherwise `not-applicable` with the exact input that could not be proven.
 */
type NarrowCarryOutcome =
  | { readonly kind: 'carried'; readonly planDigests: readonly string[] }
  | { readonly kind: 'not-applicable'; readonly detail: string };

/** Canonical JSON equality of ONE closed fingerprint field (order-sensitive). */
function sameFingerprintValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Per-Task closed-field differences (empty ⇒ the Task's obligations are unchanged). */
function taskObligationFingerprintDiff(
  factBound: AcceptedPlanTaskObligationFingerprint,
  current: AcceptedPlanTaskObligationFingerprint,
): string[] {
  if (factBound.task_id !== current.task_id) {
    return [`Task id ${JSON.stringify(factBound.task_id)} ≠ ${JSON.stringify(current.task_id)} (Task added / removed / reordered)`];
  }
  const label = `Task ${factBound.task_id}`;
  const diff: string[] = [];
  if (factBound.goal !== current.goal) diff.push(`${label} goal text changed`);
  if (factBound.done !== current.done) diff.push(`${label} done text changed`);
  if (factBound.stop !== current.stop) diff.push(`${label} stop text changed`);
  for (const field of ['dependencies', 'blocked_by', 'verification_refs', 'required_skills', 'code_anchors', 'authority_refs'] as const) {
    if (!sameFingerprintValue(factBound[field], current[field])) diff.push(`${label} ${field} changed`);
  }
  if (factBound.obligation_state !== current.obligation_state) {
    diff.push(`${label} obligation_state ${factBound.obligation_state} ≠ ${current.obligation_state}`);
  }
  if (!sameFingerprintValue(factBound.execution_scope, current.execution_scope)) {
    diff.push(`${label} execution_scope changed`);
  }
  return diff;
}

/** Per-Slice closed-field differences (empty ⇒ the Slice's obligations are unchanged). */
function sliceObligationFingerprintDiff(
  factBound: AcceptedPlanSliceObligationFingerprint,
  current: AcceptedPlanSliceObligationFingerprint,
): string[] {
  const diff: string[] = [];
  if (factBound.goal !== current.goal) diff.push('Slice goal text changed');
  if (!sameFingerprintValue(factBound.depends_on, current.depends_on)) diff.push('Slice depends_on changed');
  if (!sameFingerprintValue(factBound.authority_refs, current.authority_refs)) diff.push('Slice authority_refs changed');
  if (!sameFingerprintValue(factBound.task_ids, current.task_ids)) {
    diff.push(`Slice Task set / declaration order ${JSON.stringify(factBound.task_ids)} ≠ ${JSON.stringify(current.task_ids)}`);
  }
  const shared = Math.min(factBound.tasks.length, current.tasks.length);
  for (let index = 0; index < shared; index += 1) {
    diff.push(...taskObligationFingerprintDiff(factBound.tasks[index], current.tasks[index]));
  }
  return diff;
}

/**
 * The Plan-text Git basis of ONE accepted Plan generation is resolved by the ONE
 * binding owner (`resolvePlanTextBasisHead`): a generation blob is never read
 * from a guessed commit, the worktree file or Git recency.
 */

/**
 * (S93-H-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 1–2 条)
 * Resolve, per historical Slice, whether the窄 carry leg is a SUFFICIENT proof
 * that its durable integration evidence still stands under the CURRENT accepted
 * generation.
 *
 * Requirements, all mechanical from trusted persisted facts + the two EXACT
 * Plan blobs (caller supplies NO generation / blob / fingerprint / graph /
 * impact input):
 *   - every integration fact of the Slice binds a generation that the ONE
 *     succession owner put STRICTLY OLDER than the current generation in the
 *     same (stage, cycle) `plan_acceptance` chain (a fact bound two or more
 *     generations back is therefore `carried` exactly like a direct-predecessor
 *     one — the comparison base is the fact's OWN binding, never the direct
 *     predecessor);
 *   - each of those generations' blobs is read AT that generation's own
 *     `plan_acceptance` Git basis and digest-verified (the worktree file is
 *     never substituted);
 *   - the closed per-Slice obligation fingerprint (see the reader's projection)
 *     is field-for-field equal to the current generation's.
 *
 * ANY unprovable precondition (chain unresolvable, binding not a strict-older
 * member, blob unreadable, digest mismatch, Slice absent, fingerprint
 * difference) makes the leg NOT applicable for that Slice: it produces no
 * impacted / invalidated disposition and leaves the existing branch (the
 * supplied §2.0 classification, or its exact typed gap) unchanged.
 */
/** The integration facts' OWN plan_binding digests, in the existing canonical fact_id order (never newest-wins). */
function orderedIntegrationPlanDigests(
  facts: readonly MesFactEnvelope[],
  sliceId: string,
  cohort: ReadonlySet<string>,
): readonly string[] {
  const integrationFacts = facts
    .filter(
      (fact) =>
        fact.fact_kind === 'git' &&
        fact.git_subkind === 'integration' &&
        fact.scope?.slice_id === sliceId,
    )
    .slice()
    .sort((left, right) => (left.fact_id < right.fact_id ? -1 : left.fact_id > right.fact_id ? 1 : 0));
  const digests: string[] = [];
  for (const fact of integrationFacts) {
    const binding = fact.plan_binding;
    if (binding === undefined || binding.binding_stage !== 'accepted') continue;
    if (typeof binding.accepted_plan_ref !== 'string' || typeof binding.plan_digest !== 'string') continue;
    if (!cohort.has(generationBindingKey(binding.accepted_plan_ref, binding.plan_digest, acceptedBindingVerificationRef(binding)))) continue;
    if (!digests.includes(binding.plan_digest)) digests.push(binding.plan_digest);
  }
  return digests;
}
/**
 * (S100-K-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 8 条,
 * ADR-092) The CURRENT accepted generation identity the closed obligation
 * fingerprint comparison is closed against: its Plan ref / digest plus the
 * Plan-text Git basis head that generation's OWN `plan_acceptance` fact names.
 */
interface NarrowCarryCurrentGeneration {
  readonly planRef: string;
  readonly planDigest: string;
  readonly verificationResultRef?: string;
  readonly basisHead: string | undefined;
}

function resolveNarrowCarryLeg(input: {
  readonly current: NarrowCarryCurrentGeneration;
  readonly succession: PlanSuccession | undefined;
  readonly facts: readonly MesFactEnvelope[];
  readonly stageId: string;
  readonly gitRoot: string | undefined;
  readonly consumerBasis: { readonly head: string; readonly worktree: string } | undefined;
  readonly historicalCohorts: ReadonlyMap<string, ReadonlySet<string>>;
}): ReadonlyMap<string, NarrowCarryOutcome> {
  const { current, succession, gitRoot, stageId, historicalCohorts } = input;
  const notApplicableToAll = (detail: string): ReadonlyMap<string, NarrowCarryOutcome> => {
    const all = new Map<string, NarrowCarryOutcome>();
    for (const sliceId of historicalCohorts.keys()) all.set(sliceId, { kind: 'not-applicable', detail });
    return all;
  };

  if (gitRoot === undefined) {
    return notApplicableToAll('no canonical gitRoot read basis was supplied, so neither generation exact Plan blob can be read');
  }
  if (succession === undefined || !succession.currentResolved) {
    return notApplicableToAll(
      `the accepted-Plan succession chain of stage ${JSON.stringify(stageId)} / the current delivery cycle cannot be resolved from the durable plan_acceptance relation, so no fact-bound generation can be proven STRICTLY older than the current one`,
    );
  }
  if (current.basisHead === undefined) {
    return notApplicableToAll('the current accepted generation has no unique Plan-text Git basis in its own (stage, cycle) plan_acceptance relation, so the current generation blob has no read basis');
  }
  const olderGenerations = new Map<string, PlanSuccession['generations'][number]>();
  for (const generation of succession.generations.slice(1)) {
    olderGenerations.set(generationBindingKey(generation.planRef, generation.planDigest, generation.verificationResultRef), generation);
  }
  if (olderGenerations.size === 0) {
    return notApplicableToAll('the current accepted Plan generation has no strictly older generation in the durable plan_acceptance chain');
  }

  const readFingerprints = (
    label: string,
    planRef: string,
    planDigest: string,
    basisHead: string | undefined,
  ): AcceptedPlanObligationFingerprints | { readonly failure: string } => {
    if (basisHead === undefined) {
      return { failure: `${label} has no unique Plan-text Git basis in the same (stage, cycle) plan_acceptance relation` };
    }
    try {
      return readAcceptedPlanSliceObligationFingerprints({
        gitRoot,
        acceptedPlanRef: planRef,
        expectedPlanDigest: planDigest,
        gitBasisHead: basisHead,
      });
    } catch (error) {
      return {
        failure: `${label} exact Plan blob cannot be read / digest-verified at its own Git basis: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  };

  const currentFingerprints = readFingerprints(
    `the CURRENT accepted generation (${current.planRef} / ${current.planDigest})`,
    current.planRef,
    current.planDigest,
    current.basisHead,
  );
  if ('failure' in currentFingerprints) return notApplicableToAll(currentFingerprints.failure);

  const generationFingerprints = new Map<string, AcceptedPlanObligationFingerprints | { readonly failure: string }>();
  const resolution = new Map<string, NarrowCarryOutcome>();
  /**
   * (read-closure currentness) The Slices THIS SAME derivation has already proven
   * carried, consumed by the ONE availability owner as its established currentness
   * conclusion — never a second, more conservative re-judgement. A later accepted
   * Result of an already-carried Slice may vouch for a shared file; a Slice that is
   * NOT established carried never does (fail closed).
   *
   * The conclusion is order-independent: a Slice whose availability only needs
   * same-generation acceptances is established first, then the remaining Slices are
   * re-observed against the grown set until no further Slice is proven. The answer
   * therefore never depends on the fact-array / cohort iteration order.
   */
  const establishedCarried = new Set<string>();
  const pendingAvailability: Array<{
    readonly sliceId: string;
    readonly cohort: ReadonlySet<string>;
    readonly implementationTaskIds: readonly string[];
  }> = [];
  for (const [sliceId, cohort] of historicalCohorts) {
    let detail: string | undefined;
    const factBoundFingerprints: AcceptedPlanSliceObligationFingerprint[] = [];
    for (const key of cohort) {
      const parts = generationKeyParts(key);
      const planRef = parts.ref;
      const planDigest = parts.digest;
      const generation = olderGenerations.get(key);
      if (generation === undefined) {
        detail = `the integration fact binding ${JSON.stringify(planRef)} / ${JSON.stringify(planDigest)} is NOT a strictly older generation of the same (stage, cycle) accepted-Plan succession chain`;
        break;
      }
      let fingerprints = generationFingerprints.get(key);
      if (fingerprints === undefined) {
        fingerprints = readFingerprints(
          `the fact-bound accepted generation (${generation.planRef} / ${generation.planDigest})`,
          generation.planRef,
          generation.planDigest,
          resolveAcceptedGenerationBasisHead(input.facts, stageId, generation),
        );
        generationFingerprints.set(key, fingerprints);
      }
      if ('failure' in fingerprints) {
        detail = fingerprints.failure;
        break;
      }
      const factBound = fingerprints.slices[sliceId];
      if (factBound === undefined) {
        detail = `Slice ${sliceId} does not exist in the fact-bound accepted generation ${JSON.stringify(generation.planDigest)} — the Slice itself was added by the revision`;
        break;
      }
      factBoundFingerprints.push(factBound);
    }
    if (detail !== undefined) {
      resolution.set(sliceId, { kind: 'not-applicable', detail });
      continue;
    }
    const currentSlice = currentFingerprints.slices[sliceId];
    if (currentSlice === undefined) {
      resolution.set(sliceId, {
        kind: 'not-applicable',
        detail: `Slice ${sliceId} does not exist in the CURRENT accepted generation ${JSON.stringify(current.planDigest)} — the Slice itself was removed by the revision`,
      });
      continue;
    }
    let mismatch: string | undefined;
    for (const factBound of factBoundFingerprints) {
      const diff = sliceObligationFingerprintDiff(factBound, currentSlice);
      if (diff.length > 0) {
        mismatch = `the closed obligation fingerprint of ${sliceId} differs between the fact-bound generation and the current generation: ${diff.join('; ')}`;
        break;
      }
    }
    if (mismatch !== undefined) {
      resolution.set(sliceId, { kind: 'not-applicable', detail: mismatch });
      continue;
    }
    // (S100-K-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 8 条)
    // An unchanged closed fingerprint is NOT yet the Slice's sufficient
    // currentness / availability conclusion: the historical produced output must
    // be ACTUALLY usable in the current consumer execution basis, judged by the
    // SAME availability owner the dependency-satisfaction decision consumes (the
    // single composition `execute/successor-barrier.ts` exports for this leg).
    // 产出不可用 / 无法证明 ⇒ this leg is NOT applicable and the existing typed
    // path (the full projection, or its exact typed gap) decides. The check reads
    // the durable accepted outcomes of the Slice's own implementation Tasks; an
    // `EXISTING_SEAM` obligation is re-proven at the current basis separately and
    // never asks for output availability.
    pendingAvailability.push({
      sliceId,
      cohort,
      implementationTaskIds: currentSlice.tasks
        .filter((task) => task.obligation_state !== 'EXISTING_SEAM')
        .map((task) => task.task_id),
    });
  }
  let progress = true;
  while (progress) {
    progress = false;
    for (let index = pendingAvailability.length - 1; index >= 0; index -= 1) {
      const entry = pendingAvailability[index];
      const availability = observeHistoricalSliceOutputAvailability({
        facts: input.facts,
        gitRoot,
        consumerBasis: input.consumerBasis,
        acceptedPlanRef: current.planRef,
        acceptedPlanDigest: current.planDigest,
        taskIds: entry.implementationTaskIds,
        establishedCarriedSlices: [...establishedCarried],
      });
      if (!availability.proven) continue;
      resolution.set(entry.sliceId, {
        kind: 'carried',
        planDigests: orderedIntegrationPlanDigests(input.facts, entry.sliceId, entry.cohort),
      });
      establishedCarried.add(entry.sliceId);
      pendingAvailability.splice(index, 1);
      progress = true;
    }
  }
  for (const entry of pendingAvailability) {
    // Still pending after the fixed point: the output depends on an acceptance
    // this derivation could NOT establish as carried ⇒ the leg stays NOT
    // applicable with the availability owner's exact (final-state) detail.
    const availability = observeHistoricalSliceOutputAvailability({
      facts: input.facts,
      gitRoot,
      consumerBasis: input.consumerBasis,
      acceptedPlanRef: current.planRef,
      acceptedPlanDigest: current.planDigest,
      taskIds: entry.implementationTaskIds,
      establishedCarriedSlices: [...establishedCarried],
    });
    resolution.set(entry.sliceId, {
      kind: 'not-applicable',
      detail: `the historical produced output of Slice ${entry.sliceId} is NOT proven usable in the current consumer execution basis, so the narrow carry leg is not a sufficient availability conclusion: ${availability.detail}`,
    });
  }
  // Keep the ORIGINAL cohort order in the returned map: the fixed point may
  // establish Slices in a different order, and every consumer's answer must stay
  // independent of both the fact-array order and the establishment order.
  const ordered = new Map<string, NarrowCarryOutcome>();
  for (const sliceId of historicalCohorts.keys()) {
    const outcome = resolution.get(sliceId);
    if (outcome !== undefined) ordered.set(sliceId, outcome);
  }
  return ordered;
}

/** One Slice the narrow carry leg proved carried: its consumed integration-binding Plan digests (canonical fact order). */
export interface NarrowCarrySliceObservation {
  readonly slice_id: string;
  readonly plan_digests: readonly string[];
}

/**
 * (S98-B-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 7 条)
 * The READ-side narrow-carry observation for ONE current (stage, cycle): the SAME
 * `resolveNarrowCarryLeg` conclusion and the SAME exact digest-verified blob
 * readers the Stage readiness judgement uses, but reported per Slice so a pure
 * status projection can consume it without re-judging readiness.
 *
 * Caller zero input beyond the trusted persisted fact closure + the exact
 * accepted-Plan identity + the canonical root: never a generation, blob,
 * fingerprint, graph or impact input. Any unprovable precondition simply omits
 * that Slice (the caller keeps its existing projection); this function never
 * guesses, never hand-assembles and never returns a fabricated digest.
 */
function deriveNarrowCarryReadObservations(input: {
  readonly facts: readonly MesFactEnvelope[];
  readonly stageId: string;
  readonly gitRoot: string | undefined;
  readonly acceptedPlanRef: string;
  readonly acceptedPlanDigest: string;
  /** The bounded-reader exact-blob provenance of the CURRENT accepted generation. */
  readonly basisHead: string | undefined;
}): readonly NarrowCarrySliceObservation[] {
  let succession: PlanSuccession;
  try {
    succession = resolvePlanSuccession(input.facts, {
      planRef: input.acceptedPlanRef,
      planDigest: input.acceptedPlanDigest,
    });
  } catch {
    return [];
  }
  if (!succession.currentResolved) return [];
  const currentGeneration = succession.generations[0];
  if (currentGeneration === undefined) return [];
  const currentIdentity = {
    planRef: input.acceptedPlanRef,
    planDigest: input.acceptedPlanDigest,
    verificationResultRef: currentGeneration.verificationResultRef,
  };
  const historicalCohorts = collectHistoricalIntegrationCohorts(
    input.facts,
    input.stageId,
    currentIdentity,
    generationMatchNeedsExact(succession.generations, currentIdentity.planRef, currentIdentity.planDigest),
  );
  if (historicalCohorts.size === 0) return [];
  const currentBasisHead =
    input.basisHead ?? resolveAcceptedGenerationBasisHead(input.facts, input.stageId, currentGeneration);
  const resolution = resolveNarrowCarryLeg({
    current: {
      planRef: currentIdentity.planRef,
      planDigest: currentIdentity.planDigest,
      ...(currentIdentity.verificationResultRef !== undefined
        ? { verificationResultRef: currentIdentity.verificationResultRef }
        : {}),
      basisHead: currentBasisHead,
    },
    succession,
    facts: input.facts,
    stageId: input.stageId,
    gitRoot: input.gitRoot,
    consumerBasis: integratedConsumerBasis(input.gitRoot),
    historicalCohorts,
  });
  const observations: NarrowCarrySliceObservation[] = [];
  for (const [sliceId, outcome] of resolution) {
    if (outcome.kind === 'carried') observations.push({ slice_id: sliceId, plan_digests: outcome.planDigests });
  }
  return observations;
}

/**
 * (S100-K-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 8 条)
 * The SAME `resolveNarrowCarryLeg` conclusion the Stage readiness judgement and
 * the status / work-item read face consume, reported as the carried Slice set so
 * the Execute transaction can derive it ONCE and hand it to the ONE successor
 * barrier's ready-selection / dependency-satisfaction judgement and to the JIT
 * derivation — neither of which may read the accepted Plan (they sit BELOW this
 * module in the runtime graph). It needs no Plan graph and no caller-supplied
 * impact input: the current accepted generation identity and the canonical root
 * are all it needs (the same exact digest-verified blob readers, the same
 * succession owner, the same availability owner).
 *
 * Any unprovable precondition simply omits the Slice — the barrier then keeps its
 * existing §2.0 / typed path. It never guesses and never fabricates a carry.
 */
export function deriveNarrowCarrySliceConclusions(input: {
  readonly facts: readonly MesFactEnvelope[];
  readonly stageId: string;
  readonly gitRoot: string | undefined;
  readonly acceptedPlanRef: string;
  readonly acceptedPlanDigest: string;
  readonly consumerBasis: { readonly head: string; readonly worktree: string } | undefined;
}): ReadonlySet<string> {
  let succession: PlanSuccession;
  try {
    succession = resolvePlanSuccession(input.facts, {
      planRef: input.acceptedPlanRef,
      planDigest: input.acceptedPlanDigest,
    });
  } catch {
    return new Set<string>();
  }
  if (!succession.currentResolved) return new Set<string>();
  const currentGeneration = succession.generations[0];
  if (currentGeneration === undefined) return new Set<string>();
  const currentIdentity = {
    planRef: input.acceptedPlanRef,
    planDigest: input.acceptedPlanDigest,
    verificationResultRef: currentGeneration.verificationResultRef,
  };
  const historicalCohorts = collectHistoricalIntegrationCohorts(
    input.facts,
    input.stageId,
    currentIdentity,
    generationMatchNeedsExact(succession.generations, currentIdentity.planRef, currentIdentity.planDigest),
  );
  if (historicalCohorts.size === 0) return new Set<string>();
  const resolution = resolveNarrowCarryLeg({
    current: {
      planRef: currentIdentity.planRef,
      planDigest: currentIdentity.planDigest,
      ...(currentIdentity.verificationResultRef !== undefined
        ? { verificationResultRef: currentIdentity.verificationResultRef }
        : {}),
      basisHead: resolveAcceptedGenerationBasisHead(input.facts, input.stageId, currentGeneration),
    },
    succession,
    facts: input.facts,
    stageId: input.stageId,
    gitRoot: input.gitRoot,
    consumerBasis: input.consumerBasis,
    historicalCohorts,
  });
  const carried = new Set<string>();
  for (const [sliceId, outcome] of resolution) {
    if (outcome.kind === 'carried') carried.add(sliceId);
  }
  return carried;
}

/**
 * The REAL integrated basis a pure READ-side availability observation reads: the
 * canonical project root checked out at its ACTUAL HEAD, with the canonical `.`
 * lane. Unreadable / absent root ⇒ no read basis (the availability owner then
 * reports `unproven`, never a grant).
 */
function integratedConsumerBasis(
  gitRoot: string | undefined,
): { readonly head: string; readonly worktree: string } | undefined {
  if (gitRoot === undefined) return undefined;
  try {
    return { head: readGitHead(gitRoot), worktree: '.' };
  } catch {
    return undefined;
  }
}

/**
 * Every Slice of the ADDRESSED Stage whose durable integration Git facts bind at
 * least one accepted generation OTHER than the supplied current generation — the
 * historical cohort shape the narrow carry leg is about. Currentness is
 * per-(stage, cycle), so a fact of another Stage never joins this cohort. Read
 * leniently (an invalid envelope is skipped) because this is the OBSERVATION
 * path; the readiness judgement closes the same facts strictly on its own path.
 */
function collectHistoricalIntegrationCohorts(
  facts: readonly MesFactEnvelope[],
  stageId: string,
  currentIdentity: { readonly planRef: string; readonly planDigest: string; readonly verificationResultRef?: string },
  exactCurrentMatch: boolean,
): ReadonlyMap<string, ReadonlySet<string>> {
  const integrationCohort = new Map<string, Set<string>>();
  for (const raw of facts) {
    if (isOwnerDerivedPlanningRelationView(raw)) continue;
    let fact: MesFactEnvelope;
    try {
      fact = validateMesFactEnvelope(raw);
    } catch {
      continue;
    }
    if (fact.fact_kind !== 'git' || fact.git_subkind !== 'integration') continue;
    const sliceId = fact.scope?.slice_id;
    if (typeof sliceId !== 'string') continue;
    // currentness is per-(stage, cycle): a fact of ANOTHER Stage never joins this
    // Stage's historical cohort (it can never be explained by this chain).
    if (fact.scope?.stage_id !== stageId) continue;
    const binding = fact.plan_binding;
    if (binding === undefined || binding.binding_stage !== 'accepted') continue;
    if (typeof binding.accepted_plan_ref !== 'string' || typeof binding.plan_digest !== 'string') continue;
    const cohort = integrationCohort.get(sliceId) ?? new Set<string>();
    cohort.add(
      generationBindingKey(
        binding.accepted_plan_ref,
        binding.plan_digest,
        acceptedBindingVerificationRef(binding),
      ),
    );
    integrationCohort.set(sliceId, cohort);
  }
  const historicalCohorts = new Map<string, ReadonlySet<string>>();
  for (const [sliceId, cohort] of integrationCohort) {
    if (![...cohort].some((key) => cohortKeyMatchesGeneration(key, currentIdentity, exactCurrentMatch))) {
      historicalCohorts.set(sliceId, cohort);
    }
  }
  return historicalCohorts;
}

/**
 * (S98-B-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 7 条)
 * The READ-side narrow-carry observation for ONE current (stage, cycle):
 * the SAME `resolveNarrowCarryLeg` conclusion and the SAME exact digest-verified
 * blob readers the Stage readiness judgement uses, but reported per Slice so a
 * pure status projection can consume it without re-judging readiness.
 *
 * Caller zero input beyond the trusted persisted fact closure + the exact
 * accepted-Plan identity + the canonical root: never a generation, blob,
 * fingerprint, graph or impact input. Any unprovable precondition simply omits
 * that Slice (the caller keeps its existing projection); this function never
 * guesses, never hand-assembles and never returns a fabricated digest.
 */
export function deriveNarrowCarryObservations(input: {
  readonly graph: AcceptedPlanTaskGraph;
  readonly facts: readonly MesFactEnvelope[];
  readonly stageId: string;
  readonly gitRoot: string | undefined;
}): readonly NarrowCarrySliceObservation[] {
  // The implementation lives in the ONE availability/dependency owner (the
  // successor barrier) so readiness, status/work-item and the barrier share ONE
  // derived conclusion without a runtime module cycle; this entry only closes the
  // exact-blob provenance the accepted graph carries.
  return deriveNarrowCarryReadObservations({
    facts: input.facts,
    stageId: input.stageId,
    gitRoot: input.gitRoot,
    acceptedPlanRef: input.graph.accepted_plan_ref,
    acceptedPlanDigest: input.graph.accepted_plan_digest,
    basisHead: readAcceptedPlanReaderProvenance(input.graph)?.git_basis_head,
  });
}

/**
 * (S43-A-T02 / PO-S43-A-09..12) The lane's ONLY generation-source seam: the
 * same read-side currentness owner resolves the current accepted generation from
 * the validated durable facts PLUS the owner-qualified Evidence-route relations.
 * The lane never re-implements the source choice (MES priority, Evidence-only
 * fallback, two-source agreement / conflict) and never re-maps the typed codes:
 * `AMBIGUOUS_PLAN_ACCEPTANCE` keeps its existing `RESULT_BINDING_MISMATCH`
 * meaning and every other owner failure stays `RESULT_INVALID`.
 */
function resolveCurrentAcceptedPlanSuccession(
  facts: readonly MesFactEnvelope[],
  graph: AcceptedPlanTaskGraph,
  context: string,
): PlanSuccession {
  try {
    return resolvePlanSuccession(facts, {
      planRef: graph.accepted_plan_ref,
      planDigest: graph.accepted_plan_digest,
    });
  } catch (error) {
    if (error instanceof EffectiveOutcomeError) {
      laneFail(
        error.code === 'AMBIGUOUS_PLAN_ACCEPTANCE' ? 'RESULT_BINDING_MISMATCH' : 'RESULT_INVALID',
        `${context} effective-outcome resolution failed closed: ${error.message}`,
      );
    }
    throw error;
  }
}

/**
 * Resolve, per historical Slice, whether an OLDER-generation durable integration
 * Git fact is provably unaffected by the current accepted Plan revision
 * (Framework Maintenance C3 / .agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse).
 *
 * The classification itself is delegated to the ONE impact owner
 * (`classifySliceProofImpact`) — never a second classifier, a caller
 * pre-classification, a boolean or a reuse credential. The lane only re-closes
 * the RAW facts against the CURRENT accepted graph and the REAL checked-out
 * integrated reality:
 *
 *   - the candidate projection IS the current accepted graph generation
 *     (plan_ref + plan_digest + stage) and its Task set per historical Slice IS
 *     the accepted graph Task set (current-graph re-check);
 *   - the candidate basis IS the ACTUAL checked-out integrated basis
 *     (`isLaneBasisActuallyCheckedOut`, Git re-check);
 *   - the previous projection IS the exact accepted Plan generation the
 *     historical integration facts bind (history / scope re-check);
 *   - every ref / digest is re-closed by the projection owner
 *     (`projectSliceProofSnapshot` + kernel index validation) and every
 *     accepted-outcome entry by the impact owner.
 *
 * A malformed / forged / misbound input fails closed with a lane error. A
 * legitimate historical fact whose carry-forward cannot be proven is reported as
 * `unprovable` (an observable `PLAN_GAP`), never fabricated into success.
 */
function resolveHistoricalIntegrations(
  rawImpact: unknown,
  graph: AcceptedPlanTaskGraph,
  stageId: string,
  gitRoot: string | undefined,
  integratedBasis: { readonly head: string; readonly worktree: string } | undefined,
  historicalCohorts: ReadonlyMap<string, ReadonlySet<string>>,
  durableFacts: readonly MesFactEnvelope[],
): ReadonlyMap<string, HistoricalIntegrationOutcome> {
  const allUnprovable = (detail: string): ReadonlyMap<string, HistoricalIntegrationOutcome> => {
    const result = new Map<string, HistoricalIntegrationOutcome>();
    for (const sliceId of historicalCohorts.keys()) result.set(sliceId, { kind: 'unprovable', detail });
    return result;
  };

  if (gitRoot === undefined || integratedBasis === undefined) {
    return allUnprovable('no gitRoot / integratedBasis read basis was supplied to bind the impact classification to the current integrated code reality');
  }
  if (!isLaneBasisActuallyCheckedOut(gitRoot, integratedBasis)) {
    return allUnprovable('the supplied integratedBasis is not the ACTUAL checked-out HEAD of a real canonical worktree, so the impact classification is not bound to the current integrated reality');
  }
  if (!isObject(rawImpact)) {
    laneFail('RESULT_INVALID', 'execution_milestone.replanImpact must be a raw impact-facts object');
  }
  ensureNoUnknownFields(
    rawImpact,
    new Set(['execution_binding', 'previous', 'candidate', 'completed_task_ids', 'accepted_outcomes']),
    'execution_milestone.replanImpact',
  );
  if (!isObject(rawImpact.execution_binding)) {
    laneFail('RESULT_INVALID', 'execution_milestone.replanImpact.execution_binding must be the closed current execution binding {plan_ref, work_id, git_basis}');
  }
  const candidate = isObject(rawImpact.candidate) ? rawImpact.candidate : undefined;
  const previous = isObject(rawImpact.previous) ? rawImpact.previous : undefined;
  if (candidate === undefined || previous === undefined) {
    laneFail('RESULT_BINDING_MISMATCH', 'execution_milestone.replanImpact requires closed previous / candidate accepted-Plan projection facts');
  }
  if (candidate.stage_id !== stageId || previous.stage_id !== stageId) {
    laneFail('RESULT_BINDING_MISMATCH', `execution_milestone.replanImpact previous / candidate stage_id must both equal the Stage ${stageId}`);
  }
  if (candidate.plan_ref !== graph.accepted_plan_ref) {
    laneFail('RESULT_BINDING_MISMATCH', `execution_milestone.replanImpact.candidate.plan_ref ${JSON.stringify(candidate.plan_ref)} must equal the CURRENT accepted Plan ref ${JSON.stringify(graph.accepted_plan_ref)}`);
  }
  if (candidate.plan_digest !== graph.accepted_plan_digest) {
    laneFail('RESULT_BINDING_MISMATCH', `execution_milestone.replanImpact.candidate.plan_digest ${JSON.stringify(candidate.plan_digest)} must equal the CURRENT accepted Plan digest ${JSON.stringify(graph.accepted_plan_digest)}`);
  }
  const candidateGit = isObject(candidate.git_basis) ? candidate.git_basis : undefined;
  if (
    candidateGit === undefined ||
    candidateGit.head !== integratedBasis.head ||
    candidateGit.worktree !== integratedBasis.worktree
  ) {
    laneFail('RESULT_BINDING_MISMATCH', 'execution_milestone.replanImpact.candidate.git_basis must equal the ACTUAL current integrated basis (head + worktree)');
  }
  // (Replan 收敛整改 §6.4) The ONE read-side currentness owner cross-checks the
  // raw impact input against the durable facts BEFORE classification:
  //   - `previous` must be the DIRECT predecessor of the current accepted
  //     generation when the durable plan_acceptance chain resolves (Case H);
  //   - every caller-submitted accepted outcome must EXACTLY match the
  //     durable-derived effective outcome (Case G/J — a stale / superseded /
  //     foreign Result is a typed no-write, never a readiness bypass).
  // Successor barrier and Stage readiness consume the same owner.
  let effectivePerTask: ReadonlyMap<string, TaskEffectiveStatus>;
  // (S43-A-T03) The ONE resolved succession is also the authority for WHICH
  // older accepted generations may explain a historical cohort (below). It is
  // resolved by the same currentness owner call — never by a second source.
  let succession: PlanSuccession;
  try {
    succession = resolveCurrentAcceptedPlanSuccession(durableFacts, graph, 'execution_milestone.replanImpact');
    const previousRef = typeof previous.plan_ref === 'string' ? previous.plan_ref : '';
    const previousDigest = typeof previous.plan_digest === 'string' ? previous.plan_digest : '';
    const predecessorError = previousMismatch(succession, { planRef: previousRef, planDigest: previousDigest });
    if (predecessorError !== undefined) {
      laneFail('RESULT_BINDING_MISMATCH', `execution_milestone.replanImpact: ${predecessorError}`);
    }
    effectivePerTask = resolveEffectiveOutcomes(
      durableFacts,
      { planRef: graph.accepted_plan_ref, planDigest: graph.accepted_plan_digest },
      succession,
      { planRef: previousRef, planDigest: previousDigest },
    ).perTask;
    const rawOutcomes = (rawImpact as Record<string, unknown>).accepted_outcomes;
    const acceptedOutcomes = Array.isArray(rawOutcomes) ? (rawOutcomes as readonly AcceptedOutcomeCheckInput[]) : [];
    const crossCheckError = crossCheckAcceptedOutcomes(acceptedOutcomes, effectivePerTask);
    if (crossCheckError !== undefined) {
      laneFail('RESULT_BINDING_MISMATCH', `execution_milestone.replanImpact: ${crossCheckError}`);
    }
  } catch (error) {
    if (error instanceof EffectiveOutcomeError) {
      // (review fix 2) A cycle-bearing plan_acceptance graph that cannot be
      // uniquely resolved is a BINDING/currentness ambiguity (typed
      // AUTHORITY_GAP fail-closed), distinct from an ordinary invalid fact.
      laneFail(
        error.code === 'AMBIGUOUS_PLAN_ACCEPTANCE' ? 'RESULT_BINDING_MISMATCH' : 'RESULT_INVALID',
        `execution_milestone.replanImpact effective-outcome resolution failed closed: ${error.message}`,
      );
    }
    throw error;
  }

  const previousIdentity = {
    planRef: typeof previous.plan_ref === 'string' ? previous.plan_ref : '',
    planDigest: typeof previous.plan_digest === 'string' ? previous.plan_digest : '',
  };
  // (S43-A-T03 / multi-generation cohorts) ONE Stage may legitimately carry
  // historical integration cohorts bound to DIFFERENT older accepted
  // generations (Slice A integrated at G7, Slice B re-integrated at G8 while
  // the current generation is G10). The "who explains this cohort" question is
  // therefore answered PER cohort, from the exact generation set the ONE
  // succession owner resolved — never from a single global generation:
  //   - a cohort is explained when SOME of its exact integration facts binds a
  //     generation that the succession owner put in the accepted chain AND that
  //     is strictly OLDER than the current generation (`generations[0]` IS the
  //     current generation, so the walk starts at index 1);
  //   - with an unresolvable chain (legacy) the caller's `previous` stays the
  //     ONLY explainable generation, so the legacy pairwise behaviour is
  //     unchanged.
  // Everything else is untouched: `previous` is still required to be the DIRECT
  // predecessor (validated above by `previousMismatch`), the §2.0 impact
  // classification still runs between `previous` and `candidate`, and a cohort
  // that no resolvable older generation explains stays the same typed
  // fail-closed refusal with the unchanged message. No N-way impact array, no
  // newest-wins, no array / timestamp / Git-recency tie-break: membership in
  // the succession chain is the only explainability criterion.
  const explainableGenerations: Array<{
    readonly planRef: string;
    readonly planDigest: string;
    readonly verificationResultRef?: string;
  }> = succession.currentResolved
    ? succession.generations.slice(1).map((generation) => ({
        planRef: generation.planRef,
        planDigest: generation.planDigest,
        ...(generation.verificationResultRef !== undefined
          ? { verificationResultRef: generation.verificationResultRef }
          : {}),
      }))
    : [previousIdentity];
  for (const [sliceId, cohort] of historicalCohorts) {
    if (
      ![...cohort].some((key) =>
        explainableGenerations.some((generation) =>
          cohortKeyMatchesGeneration(
            key,
            generation,
            succession.currentResolved &&
              generationMatchNeedsExact(explainableGenerations, generation.planRef, generation.planDigest),
          ),
        ),
      )
    ) {
      laneFail('RESULT_BINDING_MISMATCH', `execution_milestone.replanImpact.previous accepted Plan generation does not explain the historical integration Git fact(s) of ${sliceId} (previous.plan_ref / previous.plan_digest must be the generation those facts bind)`);
    }
  }
  const candidateSlices = Array.isArray(candidate.slices) ? candidate.slices : [];
  for (const sliceId of historicalCohorts.keys()) {
    const expected = graph.task_ids.filter((taskId) => taskSliceOf(taskId) === sliceId).sort();
    const projected = candidateSlices.find((entry) => isObject(entry) && entry.slice_id === sliceId);
    const projectedIds = isObject(projected) && Array.isArray(projected.task_ids)
      ? projected.task_ids.filter((taskId): taskId is string => typeof taskId === 'string').sort()
      : [];
    if (expected.length !== projectedIds.length || expected.some((taskId, index) => taskId !== projectedIds[index])) {
      laneFail('RESULT_BINDING_MISMATCH', `execution_milestone.replanImpact.candidate Task set for ${sliceId} (${projectedIds.join(', ') || '<none>'}) must equal the CURRENT accepted Plan graph Task set (${expected.join(', ')})`);
    }
  }

  let disposition: ReturnType<typeof classifySliceProofImpact>;
  try {
    disposition = classifySliceProofImpact(rawImpact as unknown as ClassifySliceProofImpactInput);
  } catch (error) {
    if (error instanceof SliceProofBindingError) {
      if (error.code === 'PLAN_GAP') {
        laneFail('PLAN_GAP', `execution_milestone.replanImpact classification failed closed: ${error.message}`);
      }
      laneFail(
        error.code === 'RESULT_BINDING_MISMATCH' ? 'RESULT_BINDING_MISMATCH' : 'RESULT_INVALID',
        `execution_milestone.replanImpact classification failed closed: ${error.message}`,
      );
    }
    laneFail('RESULT_INVALID', `execution_milestone.replanImpact classification failed closed: ${error instanceof Error ? error.message : String(error)}`);
  }

  const changed = new Set(disposition.changed_task_ids);
  const invalidated = new Set(disposition.invalidated_task_ids);
  const carried = new Set(disposition.carry_forward_task_ids);
  const resolution = new Map<string, HistoricalIntegrationOutcome>();
  for (const sliceId of historicalCohorts.keys()) {
    const sliceTasks = graph.task_ids.filter((taskId) => taskSliceOf(taskId) === sliceId);
    if (sliceTasks.some((taskId) => changed.has(taskId) || invalidated.has(taskId))) {
      resolution.set(sliceId, { kind: 'impacted' });
      continue;
    }
    const implementationTasks = sliceTasks.filter(
      (taskId) => graph.task_obligations[taskId]?.obligation_state !== 'EXISTING_SEAM',
    );
    const uncovered = implementationTasks.filter((taskId) => !carried.has(taskId));
    if (uncovered.length > 0) {
      resolution.set(sliceId, {
        kind: 'unprovable',
        detail: disposition.unresolved_reason !== undefined
          ? `the §2.0 impact classification is unresolved (${disposition.unresolved_reason})`
          : `the unchanged implementation Task(s) ${uncovered.join(', ')} are not covered by re-readable reliable accepted-outcome evidence`,
      });
      continue;
    }
    resolution.set(sliceId, { kind: 'carried' });
  }
  return resolution;
}

/**
 * (S100-J repair / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 8 条 /
 * `tech-spec/contracts.md#/entities/slice-proof-projection-input-contract` 第 9 条)
 * The produced-output availability precondition of a DERIVED §2.0 carry-forward
 * conclusion.
 *
 * An unchanged closed obligation fingerprint — or an unaffected pairwise
 * classification — proves the HISTORICAL obligation only. It does NOT prove that
 * the producer's accepted output is still usable in the CURRENT consumer
 * execution basis, and a carried Slice releases its dependent Slice (readiness,
 * `work-item`'s `obligation_satisfied`, the successor barrier). So the DERIVED
 * conclusion — the only shape the READ faces consume — must also pass the SAME
 * produced-output availability owner the dependency-satisfaction decision
 * consumes: the single composition
 * `execute/successor-barrier.ts#observeHistoricalSliceOutputAvailability` (which
 * delegates to the ONE availability owner inside that module). 没有第二套
 * availability / currentness / impact 判定，也不从 caller boolean、worktree 文件名、
 * Git 新近度或 newest-wins 选择里推断可用性。
 *
 * `unavailable` AND `unproven` both mean "not proven usable" ⇒ the Slice is NOT
 * carried and the EXISTING typed gap decides (fail closed; a genuinely available
 * accepted outcome stays carried). A pure `EXISTING_SEAM` Slice owns no
 * implementation output — its seam is re-proven at the current integrated basis
 * separately — so it never asks for output availability.
 *
 * A caller-SUBMITTED raw `replanImpact` is deliberately NOT gated here: that is
 * the Execute transaction's own re-closed pairwise input, whose dependency
 * availability is owned by the successor barrier (the read faces never submit
 * one — `execute/stage-readiness.ts` always derives).
 */
function proveDerivedHistoricalOutputUsable(
  resolution: ReadonlyMap<string, HistoricalIntegrationOutcome>,
  graph: AcceptedPlanTaskGraph,
  facts: readonly MesFactEnvelope[],
  gitRoot: string | undefined,
  consumerBasis: { readonly head: string; readonly worktree: string } | undefined,
): ReadonlyMap<string, HistoricalIntegrationOutcome> {
  if (gitRoot === undefined || consumerBasis === undefined) return resolution;
  const gated = new Map<string, HistoricalIntegrationOutcome>();
  /**
   * (read-closure currentness) The §2.0 classification carried these Slices, and
   * the SAME cell then proves their produced output usable in THIS basis. A Slice
   * established available here is a currentness conclusion the ONE availability
   * owner consumes for a later accepted Result covering another Slice's shared
   * file; a Slice that is NOT established never vouches (fail closed). The fixed
   * point makes the answer independent of the resolution-map / fact order.
   */
  const carriedCandidates = [...resolution.entries()].filter(([, outcome]) => outcome.kind === 'carried');
  const establishedAvailable = new Set<string>();
  const settled = new Set<string>();
  const lastAvailability = new Map<string, HistoricalSliceOutputAvailability>();
  let progress = true;
  while (progress) {
    progress = false;
    for (const [sliceId] of carriedCandidates) {
      if (settled.has(sliceId)) continue;
      const implementationTasks = graph.task_ids.filter(
        (taskId) =>
          taskSliceOf(taskId) === sliceId &&
          graph.task_obligations[taskId]?.obligation_state !== 'EXISTING_SEAM',
      );
      if (implementationTasks.length === 0) {
        // A pure EXISTING_SEAM Slice owns no implementation output; its seam is
        // re-proven at the current basis separately, so it asks for no output
        // availability and never becomes a produced-output carrier.
        settled.add(sliceId);
        continue;
      }
      const availability = observeHistoricalSliceOutputAvailability({
        facts,
        gitRoot,
        consumerBasis,
        acceptedPlanRef: graph.accepted_plan_ref,
        acceptedPlanDigest: graph.accepted_plan_digest,
        taskIds: implementationTasks,
        establishedCarriedSlices: [...establishedAvailable],
      });
      lastAvailability.set(sliceId, availability);
      if (!availability.proven) continue;
      establishedAvailable.add(sliceId);
      settled.add(sliceId);
      progress = true;
    }
  }
  for (const [sliceId, outcome] of resolution) {
    if (outcome.kind !== 'carried' || settled.has(sliceId)) {
      gated.set(sliceId, outcome);
      continue;
    }
    const finalAvailability = lastAvailability.get(sliceId);
    const unavailableDetail = unavailableProducedOutputDetail(finalAvailability);
    if (unavailableDetail !== undefined) {
      // (S121-A-T02 / PO-S121-A-03, PO-S121-A-04) 产出已 DETERMINED 不可用 ⇒ 该 Slice
      // 仍是当前代所需义务，按既有 Task 重做路径返回 `IMPACTED`（`OUTPUT_UNAVAILABLE_REDO`），
      // 绝不再谎报为「§2.0 carry-forward 未能证明」的 typed gap；只有 `unproven` 才落
      // 既有 fail-closed 缺口。
      gated.set(sliceId, {
        kind: 'impacted',
        detail: `the historical produced output of Slice ${sliceId} is DETERMINED UNAVAILABLE in the current consumer execution basis, so the still-required Task(s) are redoable (OUTPUT_UNAVAILABLE_REDO) — this is NOT a §2.0 carry-forward gap: ${unavailableDetail}`,
      });
      continue;
    }
    gated.set(sliceId, {
      kind: 'unprovable',
      detail: `the produced output of the unchanged historical Slice is NOT proven usable in the current consumer execution basis, so the §2.0 carry-forward classification is not a carry conclusion: ${
        finalAvailability?.detail ?? 'the availability owner could not prove it'
      }`,
    });
  }
  return gated;
}

/** The UNAVAILABLE produced-output entries of ONE historical Slice observation. */
function unavailableProducedOutputTasks(
  availability: HistoricalSliceOutputAvailability | undefined,
): readonly HistoricalProducedOutputTaskObservation[] {
  // (S121-A-T02 repair / PO-S121-A-03) Ordered by Task id, so the conclusion — and
  // the `redo_task_ids` a consumer offers — never depends on the Task declaration
  // order: the exact same durable facts / bytes answer identically either way
  // (contracts「不得因遍历顺序、另一 Task 的证据缺口或上层分类而丢失该结论」).
  return (availability?.tasks ?? [])
    .filter((task) => task.availability === 'unavailable')
    .slice()
    .sort((left, right) => (left.task_id < right.task_id ? -1 : left.task_id > right.task_id ? 1 : 0));
}

/** The real reason of ONE observation’s unavailable entries (Task + paths + digests + basis). */
function unavailableProducedOutputDetail(
  availability: HistoricalSliceOutputAvailability | undefined,
): string | undefined {
  const unavailable = unavailableProducedOutputTasks(availability);
  if (unavailable.length === 0) return undefined;
  return unavailable.map((task) => task.detail).join('; ');
}

/**
 * (S121-A-T02 repair / PO-S121-A-03) The NAMED evidence gap of ONE observation’s
 * `unproven` entries. It is reported NEXT TO the decided redo conclusion, never
 * instead of it and never folded into it: a Slice whose Task set carries both a
 * DECIDED `unavailable` output and a genuinely unprovable one keeps BOTH readable
 * conclusions (the redo names the redoable Task, this clause names the missing
 * input). Ordered by Task id, so the same durable facts answer identically for any
 * Task declaration order.
 */
function unprovenProducedOutputDetail(
  availability: HistoricalSliceOutputAvailability | undefined,
): string | undefined {
  const unproven = (availability?.tasks ?? [])
    .filter((task) => task.availability === 'unproven')
    .slice()
    .sort((left, right) => (left.task_id < right.task_id ? -1 : left.task_id > right.task_id ? 1 : 0));
  if (unproven.length === 0) return undefined;
  return `independently unproven (the existing typed evidence gap, NOT a redo conclusion): ${unproven
    .map((task) => task.detail)
    .join('; ')}`;
}

// (S93-A-T01 / PO-S93-A-01, PO-S93-A-02) The ONE per-Slice outcome token of the
// EXISTING readiness judgement. It is the SAME classification the boolean
// `isExecutionReadyForReview` has always computed; naming the two not-ready
// cases only makes the answer locatable (which Slice, which reason) for the
// read-only `proofloop stage-readiness` query. It adds no second judgement.
type PlannedSliceOutcome = 'ready' | 'PENDING_INTEGRATION' | 'IMPACTED';

/**
 * (S121-A-T02 / PO-S121-A-03..05) The readiness conclusion of ONE planned Slice:
 * the existing outcome token PLUS the read-side detail a decided `unavailable`
 * produced output must carry (Task / paths / exact consumer Git basis / reason)
 * and the redo Task ids that make the Task dispatchable through the EXISTING
 * `execute.task.start` frontier (`OUTPUT_UNAVAILABLE_REDO`). Purely read-side:
 * no durable field, no second availability judgement.
 */
interface PlannedSliceConclusion {
  readonly outcome: PlannedSliceOutcome;
  readonly detail?: string;
  readonly redoTaskIds?: readonly string[];
}

/** The DECIDED-UNAVAILABLE redo conclusion of ONE Slice (Task ids + real reason), if any. */
function redoImpactConclusion(
  sliceId: string,
  availability: HistoricalSliceOutputAvailability | undefined,
): PlannedSliceConclusion | undefined {
  const unavailable = unavailableProducedOutputTasks(availability);
  if (unavailable.length === 0) return undefined;
  return {
    outcome: 'IMPACTED',
    detail: `Slice ${sliceId} is IMPACTED: the produced output of the still-required Task(s) ${unavailable
      .map((task) => task.task_id)
      .join(', ')} is DETERMINED UNAVAILABLE in the current consumer execution basis, so it must be redone through the existing start entry (OUTPUT_UNAVAILABLE_REDO): ${unavailableProducedOutputDetail(availability)}${
      unprovenProducedOutputDetail(availability) === undefined
        ? ''
        : ` — ${unprovenProducedOutputDetail(availability)}`
    }`,
    redoTaskIds: unavailable.map((task) => task.task_id),
  };
}

/**
 * Evaluate ONE planned Slice against the accepted-Plan obligation
 * classification (.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read / §5.1 / Framework Maintenance C3):
 *   - implementation-missing (any `IMPLEMENTATION_MISSING` Task) requires the
 *     Slice's real durable integration Git fact;
 *   - a pure `EXISTING_SEAM` Slice (every Task `EXISTING_SEAM`) never requires
 *     candidate / `INTEGRATED` / completion history — only its seam refs;
 *   - a mixed Slice requires BOTH the integration Git fact AND its seam refs.
 * `EXISTING_SEAM` availability is proven by real Git reads at the integrated
 * basis; a missing read basis / graph coverage is a precise bounded gap, never
 * a grant, and absence of classification is never read as pure seam.
 */
function evaluatePlannedSliceOutcome(
  sliceId: string,
  graph: AcceptedPlanTaskGraph | undefined,
  facts: readonly unknown[],
  gitRoot: string | undefined,
  integratedBasis: { readonly head: string; readonly worktree: string } | undefined,
  integrated: ReadonlySet<string>,
  historicalCohorts: ReadonlyMap<string, ReadonlySet<string>>,
  historicalResolution: ReadonlyMap<string, HistoricalIntegrationOutcome> | undefined,
  narrowCarry: ReadonlyMap<string, NarrowCarryOutcome> | undefined,
  fullProjectionFailure: string | undefined,
  historicalOutputAvailability: ReadonlyMap<string, HistoricalSliceOutputAvailability> | undefined,
): PlannedSliceConclusion {
  // Retained legacy: no accepted-Plan classification was supplied, so every
  // planned Slice stays IMPLEMENTATION_MISSING and needs a real integration.
  if (graph === undefined) return { outcome: integrated.has(sliceId) ? 'ready' : 'PENDING_INTEGRATION' };

  const sliceTasks = graph.task_ids.filter((taskId) => taskSliceOf(taskId) === sliceId);
  if (sliceTasks.length === 0) {
    // Bounded gap: the accepted graph cannot classify this planned Slice. Never
    // guess a pure seam; report the precise gap instead of treating it as ready.
    laneFail(
      'PLAN_GAP',
      `execution_milestone planned Slice ${sliceId} has no Task in the supplied accepted Plan graph — pure/mixed classification is unprovable (bounded gap; the accepted graph and the planned Slice set must come from the same accepted Plan)`,
    );
  }
  const seamTaskIds = sliceTasks.filter((taskId) => graph.task_obligations[taskId]?.obligation_state === 'EXISTING_SEAM');
  const implementationMissing = sliceTasks.length !== seamTaskIds.length;
  if (implementationMissing && !integrated.has(sliceId)) {
    // (S93-H-T01 / PO-S93-H-01, PO-S93-H-02 / `tech-spec/contracts.md#/entities/narrow-carry-leg`;
    // E2E-85 ⑥) The FIRST sufficient-condition branch of the unchanged-outcome
    // proof: every integration fact of the Slice binds a STRICTLY OLDER
    // generation of the same succession chain, and the closed obligation
    // fingerprint is equal between that fact-bound generation and the current
    // one (both read from the EXACT digest-verified blob at each generation's own
    // plan_acceptance Git basis). The Slice's own durable integration evidence is
    // retained — no fabricated Work/Task/Result/Git history, no disposition, no
    // currentness rewrite. It is checked BEFORE the §2.0 pairwise classification
    // (a provably unchanged obligation needs no full projection); a mixed Slice
    // still re-proves its EXISTING_SEAM obligations below at the CURRENT
    // integrated basis.
    const narrowCarryOutcome = narrowCarry?.get(sliceId);
    if (narrowCarryOutcome?.kind === 'carried') {
      // Carried: the durable integration evidence stands as-is.
    } else {
      const outcome = historicalResolution?.get(sliceId);
      // (S121-A-T02 / PO-S121-A-04) The ONE decided-unavailable conclusion of THIS
      // Slice (Task ids + real reason), computed once and consumed below; `unproven`
      // never reaches it (it keeps the existing typed gap).
      const redo = redoImpactConclusion(sliceId, historicalOutputAvailability?.get(sliceId));
      if (outcome?.kind === 'carried') {
        // Provably unaffected older integration under the §2.0 pairwise
        // classification: the Slice's own durable integration evidence is
        // retained (no fabricated Work/Task/Result/Git history). A mixed Slice
        // still re-proves its EXISTING_SEAM obligations below at the current
        // integrated basis.
      } else if (outcome?.kind === 'impacted') {
        // Genuine §2.0 impact: the older integration does not stand, so the
        // Slice must be re-implemented and re-integrated normally (not ready now).
        //
        // (S121-A-T02 / PO-S121-A-04) The decided-unavailable Tasks of THIS Slice
        // ride along so the work-item frontier can offer their redo; the detail
        // prefers the per-Task availability reason (Task / paths / exact basis).
        return {
          outcome: 'IMPACTED',
          ...(redo?.detail === undefined
            ? outcome.detail === undefined
              ? {}
              : { detail: outcome.detail }
            : { detail: redo.detail }),
          ...(redo === undefined ? {} : { redoTaskIds: redo.redoTaskIds }),
        };
      } else if (redo !== undefined) {
        // (S121-A-T02 / PO-S121-A-04) A DECIDED `unavailable` produced output is never
        // reported as a §2.0 carry-forward gap: the output IS determined unusable and
        // the still-required Task is redoable through the existing start entry.
        return redo;
      } else if (outcome?.kind === 'unprovable') {
        laneFail(
          'PLAN_GAP',
          `execution_milestone planned Slice ${sliceId} needs new implementation and its only durable integration Git fact binds an older accepted Plan generation — the §2.0 impact classification could not prove the unaffected carry-forward: ${outcome.detail} (the historical fact stays legitimate and is never invalidated by digest alone; no guessed carry-forward, no boolean/reuse credential)`,
        );
      } else if (historicalCohorts.has(sliceId)) {
        // (S72-A-T01 / PO-S72-A-05, 台账 D2; S97 H-1..H-7) Neither the narrow
        // carry leg nor the §2.0 full projection could prove the carry-forward.
        // The full projection is NO LONGER caller-hand-assembled: the public
        // derivation entry derives it from durable facts + the two EXACT
        // digest-verified Plan blobs (and their own Git-basis Map / Authority
        // bytes), caller zero input. When even THAT cannot prove an input, this
        // is the explicit observable gap: the historical fact stays legitimate,
        // nothing is invalidated by digest alone, and recovery is the EXISTING
        // structural-order rule (exclude the light paths first — bounded repair /
        // in-place fix — and treat only a genuine "Plan revision after the
        // Stage's first Slice integration" as a replan; this seam never decides a
        // replan itself).
        const narrowCarrySuffix =
          narrowCarryOutcome !== undefined && narrowCarryOutcome.kind === 'not-applicable'
            ? ` The narrow carry leg is NOT applicable either: ${narrowCarryOutcome.detail}.`
            : '';
        const fullProjectionSuffix =
          fullProjectionFailure !== undefined
            ? ` The §2.0 full projection derivation entry could not prove the input either: ${fullProjectionFailure}.`
            : '';
        laneFail(
          'PLAN_GAP',
          `execution_milestone planned Slice ${sliceId} needs new implementation but its only durable integration Git fact binds a different accepted Plan generation than the supplied accepted graph — the unchanged-outcome carry-forward requires the §2.0 FULL projection (previous + candidate accepted-Plan projection facts), derived mechanically from the durable facts + the two exact digest-verified Plan blobs; calling no derivation entry, hand-assembling the projection is forbidden (self-manufactured evidence) and silently degrading to \`unknown\` is forbidden too. The historical fact stays legitimate and is not invalidated by digest alone. Typed gap: no carry-forward is guessed, no forged-history finding is claimed, and no business write happens on this path. Recovery is the existing structural-order rule — exclude the light paths (bounded repair / in-place fix) first, and only a genuine "Plan revision after the Stage's first Slice integration" is a replan; this seam never decides one${narrowCarrySuffix}${fullProjectionSuffix}`,
        );
      } else {
        return { outcome: 'PENDING_INTEGRATION' };
      }
    }
  }
  if (seamTaskIds.length === 0) return { outcome: 'ready' };

  // Every existing seam of the Slice is re-proven at the CURRENT integrated
  // snapshot basis; a missing read basis is a bounded gap, never a grant.
  if (gitRoot === undefined || integratedBasis === undefined) {
    laneFail(
      'PLAN_GAP',
      `execution_milestone Slice ${sliceId} carries EXISTING_SEAM obligations but no gitRoot / integratedBasis read basis was supplied — the seam is not proven actually available in the integrated code reality (fail closed; a caller boolean is never evidence)`,
    );
  }
  return {
    outcome: seamTaskIds.every((taskId) => existingSeamSatisfied(taskId, facts, graph, gitRoot, integratedBasis))
      ? 'ready'
      : 'PENDING_INTEGRATION',
  };
}

/**
 * (S93-A-T01 / PO-S93-A-01, PO-S93-A-02) One planned Slice's line of the
 * readiness view: the SAME judgement's per-Slice answer, so the read-only
 * `proofloop stage-readiness` query can locate the gap without re-deriving the
 * classification. `reason` names the outcome the judgement already produced.
 */
export interface ExecutionReadinessSliceView {
  readonly slice_id: string;
  readonly ready: boolean;
  readonly reason?: 'PENDING_INTEGRATION' | 'IMPACTED';
  /**
   * (S121-A-T02 / PO-S121-A-03..05) The real reason of a non-ready conclusion:
   * for a DECIDED unavailable produced output it names the Task, the produced
   * paths / acceptance digests, the exact consumer Git basis and why the
   * evidence failed — never a generic cause and never a §2.0 gap when the output
   * is determined unusable. (S126-A-T01) On a READY accepted+integrated Slice it
   * carries the Stage-Review output-gap observation instead: the produced path,
   * the Slice's integration baseline and the existing Stage Review entry — still
   * read-side only (never a durable field, never a redo or new Plan generation).
   */
  readonly detail?: string;
  /**
   * (S121-A-T02 / PO-S121-A-04) The still-required Tasks whose produced output is
   * DETERMINED unavailable here; their redo is offered by the existing work-item
   * Task frontier / ready selection as `OUTPUT_UNAVAILABLE_REDO`. Read-side only.
   */
  readonly redo_task_ids?: readonly string[];
}

/** The EXISTING Stage readiness judgement plus its per-Slice answer. */
export interface ExecutionReadinessView {
  readonly state: 'EXECUTION_READY_FOR_REVIEW';
  readonly ready: boolean;
  readonly slices: readonly ExecutionReadinessSliceView[];
}

/**
 * Stage execution milestone guard (.agents/contracts/brain/automation/execution.md#/entities/stage-readiness `EXECUTION_READY_FOR_REVIEW`).
 *
 * A planned Slice is ready when its accepted-Plan obligation is complete in the
 * current integrated code reality:
 *   - a planned Slice that needs new implementation (any `IMPLEMENTATION_MISSING`
 *     Task) requires its real durable integration Git fact;
 *   - a pure `EXISTING_SEAM` Slice never requires candidate / `INTEGRATED` /
 *     completion history — it is ready once every machine seam ref resolves at
 *     the current integrated snapshot basis;
 *   - a mixed Slice requires BOTH its integration Git fact AND its existing-seam
 *     refs re-proven at the same basis.
 *
 * The accepted graph (when supplied) is the ONLY authority for the Stage's
 * planned Slice set: the supplied `plannedSliceIds` must cover every planned
 * Slice the accepted Plan classifies for the Stage, so a pure subset can never
 * reach readiness while an implementation-missing Slice is omitted. Integration
 * evidence for one Slice is evaluated as an order-independent COHORT: a
 * current-generation fact satisfies it regardless of coexisting older legitimate
 * facts (never insertion / newest-wins), while a cohort that only carries older
 * generations is resolved through the RAW §2.0 impact facts supplied as
 * `replanImpact`: the older integration is retained only when the ONE impact
 * owner (`classifySliceProofImpact`) proves its implementation Tasks provably
 * unaffected; a genuine impact, an unprovable carry-forward or an absent input
 * stays a precise `PLAN_GAP` / not-ready — never called forged and never
 * auto-carried-forward by guessing. When the narrow carry leg is inapplicable,
 * the §2.0 FULL projection is derived by the public derivation entry
 * (`execute/slice-proof-projection.ts`) from the same durable facts + the two
 * exact Plan blobs and classified by the ONE impact owner below.
 *
 * Without a supplied accepted graph the retained legacy default applies: every
 * planned Slice is `IMPLEMENTATION_MISSING`, so the integration fact is still
 * required and absence of classification is NEVER read as pure seam.
 *
 * This seam only closes the Execute ENTRY condition. `EXECUTION_READY_FOR_REVIEW`
 * is not a Stage Review outcome: Stage Review is never skipped and still
 * independently re-proves every planned obligation on the integrated snapshot;
 * any unknown input field (e.g. a smuggled review verdict) fails closed, and
 * nothing here writes MES or fabricates Work/Task/Result/Git history.
 */

/**
 * The EXISTING Stage execution-milestone guard, returning its per-Slice answer.
 * Behaviour is unchanged: every exported entry above consumes `.ready`.
 */
function evaluateExecutionReadiness(value: unknown): ExecutionReadinessView {
  const input = isObject(value) ? value : undefined;
  if (input === undefined) laneFail('RESULT_INVALID', 'execution milestone input must be an object');
  ensureNoUnknownFields(
    input,
    new Set([
      'plannedSliceIds', 'plannedSlices', 'planned_slice_ids',
      'durableFacts', 'durable_facts',
      'taskGraph', 'gitRoot', 'integratedBasis', 'replanImpact',
    ]),
    'execution_milestone',
  );
  const rawSlices = input.plannedSliceIds ?? input.plannedSlices ?? input.planned_slice_ids;
  const planned = normalizeSliceIds(rawSlices, 'execution_milestone.plannedSliceIds');
  const rawFacts = input.durableFacts ?? input.durable_facts;
  const facts = expectArray(rawFacts, 'execution_milestone.durableFacts');

  // (FM C3 reliability closure) The milestone is a STAGE-level question: every
  // supplied planned Slice must belong to ONE Stage, so several Stages can never
  // be spliced into one readiness answer.
  const stageIds = new Set(planned.map(sliceStageOf));
  if (stageIds.size !== 1) {
    laneFail('RESULT_INVALID', 'execution_milestone planned Slice ids must all belong to a single Stage');
  }
  const stageId = [...stageIds][0];

  // 1) Accepted-Plan classification + integrated read basis (closed, fail
  //    closed). An absent graph keeps the retained legacy default.
  const graph = closeAcceptedPlanGraph(input.taskGraph);
  const rawGitRoot = input.gitRoot;
  const gitRoot = rawGitRoot === undefined ? undefined : nonEmptyString(rawGitRoot, 'execution_milestone.gitRoot');
  const integratedBasis = closeIntegratedBasis(input.integratedBasis);

  // 1a) (FM C3 reliability closure) The accepted graph is the ONLY authority for
  //     the Stage's planned Slice set. The supplied set must cover EVERY planned
  //     Slice the accepted Plan classifies for the Stage, so a caller can never
  //     reach readiness by naming only a convenient pure subset and silently
  //     omitting implementation-missing Slices. A supplied Slice the graph does
  //     not know is reported per-Slice below.
  if (graph !== undefined) {
    const stageSlices = new Set<string>();
    for (const taskId of graph.task_ids) stageSlices.add(taskSliceOf(taskId));
    const plannedSet = new Set(planned);
    const omitted = [...stageSlices]
      .filter((sliceId) => sliceStageOf(sliceId) === stageId && !plannedSet.has(sliceId))
      .sort();
    if (omitted.length > 0) {
      laneFail(
        'RESULT_BINDING_MISMATCH',
        `execution_milestone planned Slice set omits the accepted Plan Slice(s) ${omitted.join(', ')} of Stage ${stageId} — the whole Stage planned set must be evaluated (a pure subset can never reach EXECUTION_READY_FOR_REVIEW)`,
      );
    }
  }

  // 2) Durable integration Git facts (MES-validated, Slice-scoped,
  //    accepted-bound). A malformed known fact is never silently ignored.
  //
  //    (FM C3 reliability closure) All bindings of ONE Slice form a COHORT: the
  //    current-generation fact and legitimate older historical facts may coexist
  //    in any array order, so the index is a SET of exact (ref, digest) tuples —
  //    never a last-write / newest-wins overwrite.
  //
  //    (S43-A-T01 / PO-S43-A-01..03, -07) The input SHAPE is unchanged and every
  //    genuine durable fact still goes through the COMPLETE envelope validation.
  //    Only the Planning relations the Evidence owner reconstructed from the exact
  //    Git-backed read (`resolveEvidenceBindingViews`) are admitted read-only
  //    through the owner's own source qualification: they never become durable
  //    facts and never prove Task / Result / Work / Integration / seam. A sparse
  //    projection, clone, JSON round-trip or caller re-declaration of the same
  //    bytes carries no qualification, so it falls into the durable path below and
  //    is typed-rejected (never a silently ignored fact, never a waiver).
  const integrationCohort = new Map<string, Set<string>>();
  const durableFacts: MesFactEnvelope[] = [];
  const planningRelations: MesFactEnvelope[] = [];
  for (const [index, raw] of facts.entries()) {
    if (!isObject(raw)) laneFail('RESULT_INVALID', `execution_milestone.durableFacts[${index}] must be an object`);
    if (isOwnerDerivedPlanningRelationView(raw)) {
      // Owner-qualified: kept as a read-only relation carrier only.
      planningRelations.push(raw as unknown as MesFactEnvelope);
      continue;
    }
    let fact: MesFactEnvelope;
    try {
      fact = validateMesFactEnvelope(raw);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      laneFail('RESULT_INVALID', `execution_milestone durable fact validation failed: ${detail}`);
    }
    durableFacts.push(fact);
    if (fact.fact_kind !== 'git' || fact.git_subkind !== 'integration') continue;
    const scope = ensureSliceScope(fact, 'integration Git fact');
    // (read-closure currentness) The integration cohort is per-ADDRESSED Stage:
    // a Slice-level integration fact of another Stage never enters this Stage's
    // cohort, so the addressed Stage's succession chain never has to "explain" a
    // foreign Stage's generation (and can never fail closed on one).
    if (scope.stageId !== stageId) continue;
    if (fact.scope?.task_id !== undefined) laneFail('RESULT_INVALID', 'integration Git fact must be Slice-scoped, not Task-scoped');
    ensureNormalAcceptedBinding(fact, 'integration Git fact');
    const planBinding = isObject(fact.plan_binding) ? (fact.plan_binding as Record<string, unknown>) : undefined;
    const ref = typeof planBinding?.accepted_plan_ref === 'string' ? planBinding.accepted_plan_ref : undefined;
    const digest = typeof planBinding?.plan_digest === 'string' ? planBinding.plan_digest : undefined;
    if (ref === undefined || digest === undefined) {
      laneFail('RESULT_BINDING_MISMATCH', `execution_milestone integration Git fact for ${scope.sliceId} does not bind an accepted Plan ref + digest`);
    }
    const cohort = integrationCohort.get(scope.sliceId) ?? new Set<string>();
    cohort.add(generationBindingKey(ref, digest, typeof planBinding?.verification_result_ref === 'string' && planBinding.verification_result_ref.length > 0 ? planBinding.verification_result_ref : undefined));
    integrationCohort.set(scope.sliceId, cohort);
  }
  /**
   * What the downstream seam / currentness owners consume: the validated durable
   * facts PLUS the owner-qualified Planning relations. The Planning relations are
   * read-only relation carriers for the EXISTING succession / support owner — they
   * add no proof of their own.
   */
  const relationFacts: readonly MesFactEnvelope[] = [...durableFacts, ...planningRelations];
  // (S43-A-T02 / PO-S43-A-11) The ORDINARY readiness path consumes the SAME
  // currentness owner as the historical impact path, so a MES / Evidence source
  // conflict, a stale MES current binding or a present-but-unsupportable MES
  // chain is never skipped just because the Slice already carries a
  // current-generation Integration fact. Without a supplied graph — and for every
  // fact set that carries no resolvable relation — the untouched legacy fallback
  // applies (the owner decides that, not the lane).
  let succession: PlanSuccession | undefined;
  if (graph !== undefined) {
    // The resolved succession is RETAINED (S93-H-T01): the narrow carry leg's
    // strict-older membership question is answered by this ONE owner, never by a
    // second chain walk.
    succession = resolveCurrentAcceptedPlanSuccession(relationFacts, graph, 'execution_milestone');
  }

  // 3) Current-generation integration (order-independent): a Slice counts as
  //    integrated under the supplied accepted graph iff SOME fact of its cohort
  //    binds exactly (graph.accepted_plan_ref, graph.accepted_plan_digest). A
  //    cohort without a current-generation fact is HISTORICAL, not forged: it is
  //    reported per-Slice as a precise PLAN_GAP, never auto-carried-forward.
  //    Without a supplied graph the retained legacy default counts any reliable
  //    integration fact (there is no generation to bind).
  const integrated = new Set<string>();
  const historicalCohorts = new Map<string, ReadonlySet<string>>();
  if (graph === undefined) {
    for (const sliceId of integrationCohort.keys()) integrated.add(sliceId);
  } else {
    const exactCurrent =
      succession?.currentResolved === true &&
      generationMatchNeedsExact(succession.generations, graph.accepted_plan_ref, graph.accepted_plan_digest);
    const currentIdentity = {
      planRef: graph.accepted_plan_ref,
      planDigest: graph.accepted_plan_digest,
      verificationResultRef: succession?.currentResolved ? succession.generations[0]?.verificationResultRef : undefined,
    };
    for (const [sliceId, cohort] of integrationCohort) {
      if ([...cohort].some((key) => cohortKeyMatchesGeneration(key, currentIdentity, exactCurrent))) {
        integrated.add(sliceId);
      } else {
        historicalCohorts.set(sliceId, cohort);
      }
    }
  }

  // 3a) (S93-H-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg`) The FIRST proof
  //     form of an unchanged older integration: the ONE sufficient-condition
  //     narrow carry leg, which needs NO caller input. EVERY integration fact of
  //     the Slice must bind a STRICTLY OLDER generation of the SAME succession
  //     chain, and the Slice's closed obligation fingerprint must be
  //     field-for-field EQUAL between that fact-bound generation and the CURRENT
  //     accepted generation — both sides read from the EXACT digest-verified Plan
  //     blob at each generation's own `plan_acceptance` Git basis (never the
  //     worktree file). It runs BEFORE the §2.0 full projection: a provably
  //     unchanged obligation never needs the pairwise proof.
  const narrowCarry =
    graph !== undefined && historicalCohorts.size > 0 && input.replanImpact === undefined
      ? resolveNarrowCarryLeg({
          current: {
            planRef: graph.accepted_plan_ref,
            planDigest: graph.accepted_plan_digest,
            ...(succession?.currentResolved && succession.generations[0]?.verificationResultRef !== undefined
              ? { verificationResultRef: succession.generations[0].verificationResultRef }
              : {}),
            basisHead: readAcceptedPlanReaderProvenance(graph)?.git_basis_head,
          },
          succession,
          facts: relationFacts,
          stageId,
          gitRoot,
          consumerBasis: integratedBasis,
          historicalCohorts,
        })
      : undefined;

  // 3b) (FM C3 §2.0 impact closure / S97 H-1..H-7) A historical cohort the narrow
  //     leg cannot carry is resolved through the ONE §2.0 impact classification:
  //       - a caller-supplied RAW `replanImpact` keeps its existing path (the lane
  //         only re-closes every root / scope / current-graph / Git / ref / digest
  //         binding);
  //       - otherwise the public full-projection derivation entry
  //         (`execute/slice-proof-projection.ts`) mechanically derives the SAME
  //         closed input from durable facts + the two EXACT digest-verified Plan
  //         blobs and their own Git-basis Map / Authority bytes — caller zero
  //         input, no hand-assembly, no silent `unknown`. The derived input then
  //         goes through the SAME re-closure and the SAME single impact owner.
  //     A derivation that cannot prove an input leaves the existing per-Slice
  //     typed gap in place (its unprovable input is appended there), never a
  //     guessed carry-forward.
  let historicalResolution: ReadonlyMap<string, HistoricalIntegrationOutcome> | undefined;
  let fullProjectionFailure: string | undefined;
  if (graph !== undefined && historicalCohorts.size > 0) {
    if (input.replanImpact !== undefined) {
      historicalResolution = resolveHistoricalIntegrations(
        input.replanImpact,
        graph,
        stageId,
        gitRoot,
        integratedBasis,
        historicalCohorts,
        relationFacts,
      );
    } else if ([...historicalCohorts.keys()].some((sliceId) => narrowCarry?.get(sliceId)?.kind !== 'carried')) {
      const cycleId = resolveAcceptedGenerationCycle(
        relationFacts,
        stageId,
        graph.accepted_plan_ref,
        graph.accepted_plan_digest,
      );
      if (gitRoot === undefined) {
        fullProjectionFailure =
          'no canonical gitRoot read basis was supplied, so neither generation exact Plan blob can be read for the §2.0 full projection';
      } else if (cycleId === undefined) {
        fullProjectionFailure =
          'the unique delivery cycle of the current accepted generation cannot be resolved from the durable plan_acceptance relation, so the full projection has no (stage, cycle) relation to read';
      } else {
        try {
          const derived = deriveSliceProofImpact({ gitRoot, facts: relationFacts, stageId, cycleId });
          // The DERIVED projection is the READ-FACE conclusion: a `carried`
          // answer only stands once the SAME produced-output availability owner
          // proves the historical output usable in this consumer execution basis
          // (the submitted raw-impact path above keeps its own barrier-owned
          // availability, and the read faces never submit one).
          historicalResolution = proveDerivedHistoricalOutputUsable(
            resolveHistoricalIntegrations(
              derived.impact,
              graph,
              stageId,
              gitRoot,
              integratedBasis,
              historicalCohorts,
              relationFacts,
            ),
            graph,
            relationFacts,
            gitRoot,
            integratedBasis,
          );
        } catch (error) {
          if (error instanceof SliceProofProjectionError) {
            fullProjectionFailure = `${error.code}: ${error.message}`;
          } else {
            throw error;
          }
        }
      }
    }
  }

  // (S121-A-T02 / PO-S121-A-03..05) ONE per-Slice, per-Task tri-state read over
  // the SAME durable facts / exact accepted identity / ACTUAL integrated basis the
  // narrow-carry and §2.0 faces consume (the ONE availability owner — no second
  // algorithm). It is what keeps a DECIDED `unavailable` output from being folded
  // into a §2.0 typed gap: readiness reports `IMPACTED` + the named Task / paths /
  // basis, and the existing start entry offers the redo; `unproven` keeps the
  // existing typed gap.
  const historicalOutputAvailability = new Map<string, HistoricalSliceOutputAvailability>();
  // (S121-A-T02 repair / PO-S121-A-03) A DECIDED `unavailable` may only be decided on
  // a basis that IS the real checked-out integrated reality — the SAME precondition
  // the §2.0 impact classification already enforces above. On any other basis the
  // observation is an UNREADABLE basis (contracts「Git 无法读取 ⇒ unproven」), never
  // a decided unavailability: observing there would turn the existing typed
  // carry-forward gap into a fabricated redo conclusion. The existing typed gap is
  // therefore kept byte for byte for such a basis.
  const availabilityBasisIsReal =
    gitRoot !== undefined && integratedBasis !== undefined && isLaneBasisActuallyCheckedOut(gitRoot, integratedBasis);
  if (graph !== undefined && gitRoot !== undefined && integratedBasis !== undefined && availabilityBasisIsReal) {
    const establishedCarried = new Set<string>();
    if (narrowCarry !== undefined) {
      for (const [sliceId, outcome] of narrowCarry) if (outcome.kind === 'carried') establishedCarried.add(sliceId);
    }
    if (historicalResolution !== undefined) {
      for (const [sliceId, outcome] of historicalResolution) if (outcome.kind === 'carried') establishedCarried.add(sliceId);
    }
    for (const sliceId of historicalCohorts.keys()) {
      const implementationTasks = graph.task_ids.filter(
        (taskId) =>
          taskSliceOf(taskId) === sliceId &&
          graph.task_obligations[taskId]?.obligation_state !== 'EXISTING_SEAM',
      );
      historicalOutputAvailability.set(
        sliceId,
        observeHistoricalSliceOutputAvailability({
          facts: relationFacts,
          gitRoot,
          consumerBasis: integratedBasis,
          acceptedPlanRef: graph.accepted_plan_ref,
          acceptedPlanDigest: graph.accepted_plan_digest,
          taskIds: implementationTasks,
          establishedCarriedSlices: [...establishedCarried],
        }),
      );
    }
  }
  // (S126-A-T01 / `tech-spec/contracts.md#/entities/historical-output-availability-and-redo`
  // 「已接纳且已集成的 Slice」) The accepted+integrated Slice's prerequisite is
  // settled by its OWN trusted integration baseline; a produced path REALLY
  // ABSENT from the current integrated tree with no later corresponding Task
  // acceptance is a named Stage-Review observation (NOT a redo). It is reported
  // through the EXISTING per-Slice `detail` cell — no new field / state / route.
  const acceptedIntegratedReviewGaps = new Map<string, string[]>();
  if (graph !== undefined && gitRoot !== undefined && integratedBasis !== undefined && availabilityBasisIsReal) {
    const implementationTaskIdsBySlice = new Map<string, string[]>();
    for (const taskId of graph.task_ids) {
      if (graph.task_obligations[taskId]?.obligation_state === 'EXISTING_SEAM') continue;
      const sliceId = taskSliceOf(taskId);
      const list = implementationTaskIdsBySlice.get(sliceId) ?? [];
      list.push(taskId);
      implementationTaskIdsBySlice.set(sliceId, list);
    }
    for (const observation of observeAcceptedIntegratedOutputGaps({
      facts: relationFacts,
      gitRoot,
      integratedHead: integratedBasis.head,
      acceptedPlanRef: graph.accepted_plan_ref,
      acceptedPlanDigest: graph.accepted_plan_digest,
      taskIdsBySlice: implementationTaskIdsBySlice,
    })) {
      const list = acceptedIntegratedReviewGaps.get(observation.slice_id) ?? [];
      list.push(observation.detail);
      acceptedIntegratedReviewGaps.set(observation.slice_id, list);
    }
  }

  // 4) Per-Slice readiness (pure / mixed / implementation classification).
  const slices = planned.map((sliceId) => {
    const conclusion = evaluatePlannedSliceOutcome(
      sliceId,
      graph,
      relationFacts,
      gitRoot,
      integratedBasis,
      integrated,
      historicalCohorts,
      historicalResolution,
      narrowCarry,
      fullProjectionFailure,
      historicalOutputAvailability,
    );
    const reviewGaps = acceptedIntegratedReviewGaps.get(sliceId);
    return conclusion.outcome === 'ready'
      ? {
          slice_id: sliceId,
          ready: true as const,
          ...(reviewGaps === undefined ? {} : { detail: reviewGaps.join(' | ') }),
        }
      : {
          slice_id: sliceId,
          ready: false as const,
          reason: conclusion.outcome,
          ...(conclusion.detail === undefined ? {} : { detail: conclusion.detail }),
          ...(conclusion.redoTaskIds === undefined ? {} : { redo_task_ids: [...conclusion.redoTaskIds] }),
        };
  });
  return {
    state: 'EXECUTION_READY_FOR_REVIEW',
    ready: slices.every((slice) => slice.ready),
    slices,
  };
}

/**
 * Return whether every planned Slice is complete in the current integrated code
 * reality: implementation-missing Slices via their durable integration Git fact;
 * pure `EXISTING_SEAM` Slices via their re-readable seam refs; mixed Slices via
 * both. Without a supplied accepted graph the retained legacy default still
 * requires the integration fact for every planned Slice.
 */
export function isExecutionReadyForReview(value: unknown): boolean {
  return evaluateExecutionReadiness(value).ready;
}

/** Assert and return the closed Stage execution milestone. */
export function assertExecutionReadyForReview(value: unknown): 'EXECUTION_READY_FOR_REVIEW' {
  if (!evaluateExecutionReadiness(value).ready) {
    laneFail('RESULT_INVALID', 'EXECUTION_READY_FOR_REVIEW requires every implementation-missing planned Slice to be INTEGRATED and every pure/mixed EXISTING_SEAM obligation to be re-proven at the current integrated snapshot basis');
  }
  return 'EXECUTION_READY_FOR_REVIEW';
}

/** Explicit readiness view for the stage-level barrier. */
export function checkExecutionReadyForReview(value: unknown): { readonly state: LaneMilestone; readonly ready: boolean } {
  const view = evaluateExecutionReadiness(value);
  return {
    state: view.state,
    ready: view.ready,
  };
}

/**
 * (S93-A-T01 / PO-S93-A-01, PO-S93-A-02) The read-only Stage readiness view.
 *
 * It is the SAME judgement `isExecutionReadyForReview` / `assertExecutionReadyForReview`
 * / `checkExecutionReadyForReview` expose — one evaluation, no second classifier —
 * reporting additionally WHICH planned Slice is not ready and the outcome token
 * the judgement produced for it. Every typed failure (unknown input field, an
 * omitted planned Slice, an unprovable seam / historical cohort, …) keeps its
 * existing code and message.
 */
export function describeExecutionReadyForReview(value: unknown): ExecutionReadinessView {
  return evaluateExecutionReadiness(value);
}

/** Aliases for generic lane consumers. */
export const validateWorkFact = validateLaneWorkFact;
export const createLaneWorkFact = buildLaneWorkFact;
export const canCompleteTask = hasAcceptedDurableResult;
export const validateTaskStatusTransition = assertTaskTransition;
export const buildWorkFact = buildLaneWorkFact;
export const validateLaneStartWorkFact = validateLaneWorkFact;
export const buildLaneStartFact = buildLaneWorkFact;
export const transitionTask = transitionTaskStatus;
export const advanceTaskStatus = transitionTaskStatus;
export const isValidTaskTransition = isLegalTaskTransition;
export const validateTaskTransition = assertTaskTransition;
export function assertTaskComplete(proof: unknown, expectedTaskId?: string): void {
  if (!hasAcceptedDurableResult(proof, expectedTaskId)) {
    laneFail('RESULT_BINDING_MISMATCH', 'TASK_COMPLETE requires Brain ACCEPTED ACK and a durably written Result bound to the expected task');
  }
}
export const validateSliceCandidate = assertSliceCandidateReady;
export const validateExecutionReadyForReview = assertExecutionReadyForReview;
export const LaneError = LaneProgressionError;
export const TaskProgressionError = LaneProgressionError;
