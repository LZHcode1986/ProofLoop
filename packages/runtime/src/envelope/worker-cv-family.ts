/**
 * @proofloop/runtime — Worker / CV message family single-source envelope
 * (S15-A-T02 / PO-S15-A-02).
 *
 * This family module wires the EXISTING Worker Task Result / TASK_RESULT_ACK
 * / CV Result / finding disposition validators into the S15-A-T01 envelope
 * mechanism: each kind gets ONE canonical closed-set declaration plus a
 * same-source construct/validate pair, with the existing validators as the
 * SOLE schema source — no validation rule is rewritten or copied here:
 *
 *   - `validateWorkerResultEnvelope` / `constructWorkerResultEnvelope` (kind:
 *     Worker Task Result) delegate to `validateWorkerTaskResult` (S03-B-T01);
 *   - `constructTaskResultAckEnvelope` (kind: TASK_RESULT_ACK) delegates to
 *     `buildTaskResultAck` (S03-B-T02); `validateTaskResultAckEnvelope`
 *     checks the received ACK through the T01 mechanism declaration below —
 *     the ACK is the only kind without an existing runtime validator, so its
 *     closed field/presence/enum rules are DECLARED here (canonical source:
 *     worker-template "Brain acceptance ACK" + execution.md
 *     task-acceptance-barrier) and asserted equal to the existing builder's
 *     behavior by the family seam (behavior enumeration, no rule rewrite);
 *   - `validateCvResultEnvelope` / `constructCvResultEnvelope` (kind: CV
 *     Result) delegate to `validateCvResult` (S03-D-T01);
 *   - `constructFindingDispositionEnvelope` (kind: finding disposition)
 *     delegates to `buildFindingDisposition` (S03-D-T02);
 *     `validateFindingDispositionEnvelope` checks the durable
 *     `finding_disposition` fact through the existing MES envelope validator;
 *     `validateFindingDispositionDecision` delegates the §2.2.3 DECISION
 *     check to `validateFindingDisposition`.
 *
 * The canonical closed-set declarations exported here (field names, enums,
 * legal ACK combinations) are the pointer target the Flow Contracts /
 * Role Skills reference in their one-line mechanical usage steps — field
 * lists are never copied into Contract/Skill text (STATIC-11 / STATIC-37).
 * Enum constants are RE-EXPORTED from the existing validators (single
 * source); only the field-name closed sets and the legal ACK combinations
 * are declared here and are behaviorally equal to the existing validators /
 * builder (proven by the family seam).
 *
 *
 * It also owns the Brain→CV dispatch packet `cv_dispatch` (S15-F-T04 /
 * PO-S15-F-04): the canonical closed set is the code-verifier template
 * §派发数据包 declaration, term by term (no unlisted field), with `git_basis`
 * and the MES_MAINTENANCE-only `maintenance_binding` as closed nested objects,
 * `verification_type` / `expected_result` / `execution_mode` reusing the
 * existing CV closed sets, executed by the same mechanism as a same-source
 * construct/validate pair.
 *
 * It also owns the structured `worker_blocker` (S15-I-T01 / PO-S15-I-01): the
 * owner worker-template「允许结果」five-field closed set, where `route_code`
 * and `resume_target` are DERIVED from / re-exported by the existing MES
 * closed-set owners (minus the owner-declared `AUTHORITY_GAP` exclusion) and
 * `subtype` / `reason` stay open non-empty strings (no invented closed set).
 * No MES writing, no routing, no dispatch (S15 Stage default discipline):
 * the family only wraps pure validators/builders. Existing validator rule
 * behavior, ACK combinations, Result binding semantics and MES acceptance
 * semantics are unchanged (PO-S15-A-02 done criteria).
 */
import {
  defineEnvelopeSchema,
  declaredFieldNames,
  EnvelopeValidationError,
} from './mechanism';
import type {
  EnvelopePayload,
  EnvelopePresenceCondition,
} from './mechanism';
import { validateWorkerTaskResult, TASK_RESULT_MODES, TASK_RESULT_OUTCOMES } from '../execute/task-result';
export { WORKER_RESULT_FIELDS } from '../execute/task-result';
import type { ValidatedWorkerTaskResult } from '../execute/task-result';
import {
  buildTaskResultAck,
  TASK_RESULT_ACK_KIND,
  ACK_RESULT_DISPOSITIONS,
  ACK_CONTINUATION_DISPOSITIONS,
} from '../execute/task-result-ack';
import type { TaskResultAck, TaskResultAckInput } from '../execute/task-result-ack';
import { validateCvResult, CV_VERDICTS, CV_VERIFICATION_TYPES, CV_EXECUTION_MODES, CV_CLAIMED_ROUTE_CODES } from '../execute/cv-result';
export { CV_RESULT_FIELDS } from '../execute/cv-result';
import type { CvResultEnvelope } from '../execute/cv-result';
import {
  validateFindingDisposition,
  buildFindingDisposition,
  FINDING_DISPOSITION_FIELDS,
  FINDING_DISPOSITION_RESUME_TARGETS,
} from '../execute/finding-disposition';
import { validateMesFactEnvelope } from '../mes/validate';
import { isCanonicalWorktreeIdentity } from '../git-worktree';
import { isCanonicalRootRelativeRef } from '../mes/binding';
import { MES_ROUTE_CODES, MES_RESUME_TARGETS } from '../mes/types';
import type { MesFactEnvelope, MesRouteCode } from '../mes/types';

// ---------------------------------------------------------------------------
// Canonical closed sets — re-exported from the existing validators (single
// schema source, no copy).
// ---------------------------------------------------------------------------

export { TASK_RESULT_MODES, TASK_RESULT_OUTCOMES } from '../execute/task-result';
export { TASK_RESULT_ACK_KIND, ACK_RESULT_DISPOSITIONS, ACK_CONTINUATION_DISPOSITIONS } from '../execute/task-result-ack';
export { CV_VERDICTS, CV_VERIFICATION_TYPES, CV_EXECUTION_MODES, CV_CLAIMED_ROUTE_CODES } from '../execute/cv-result';
export { MES_FINDING_DISPOSITION_FIELDS, FINDING_DISPOSITION_FIELDS, FINDING_DISPOSITION_RESUME_TARGETS } from '../execute/finding-disposition';
export type { ValidatedWorkerTaskResult, TaskResultMode, TaskResultOutcome } from '../execute/task-result';
export type { TaskResultAck, TaskResultAckInput } from '../execute/task-result-ack';
export type { CvResultEnvelope, CvVerdict } from '../execute/cv-result';
export type { MesFactEnvelope } from '../mes/types';

// ---------------------------------------------------------------------------
// Canonical closed sets — declared here (behaviorally equal to the existing
// validators / builder; asserted by the family seam).
// ---------------------------------------------------------------------------



/**
 * Legal ACK combinations (worker-template / execution.md
 * task-acceptance-barrier): REJECTED + CONTINUE is illegal. The existing
 * builder enforces this at construction; the family declaration matches it.
 */
export const ACK_LEGAL_COMBINATIONS: readonly (readonly [string, string])[] = [
  ['ACCEPTED', 'CONTINUE'],
  ['ACCEPTED', 'PAUSE'],
  ['REJECTED', 'PAUSE'],
];






/**
 * Closed `worker_blocker` `route_code` set: DERIVED from the existing MES
 * route-code owner (`mes/types.ts` MES_ROUTE_CODES; pointer
 * `.agents/contracts/framework/runtime.md#/entities/finding-disposition-contract`)
 * minus the owner-declared `AUTHORITY_GAP` exclusion — a Worker never claims
 * Product→Technical `AUTHORITY_GAP` (worker SKILL.md Forbidden actions). It is
 * derived at module load, never a copied literal list (single schema source).
 */
export const WORKER_BLOCKER_ROUTE_CODES: readonly Exclude<MesRouteCode, 'AUTHORITY_GAP'>[] =
  MES_ROUTE_CODES.filter((code): code is Exclude<MesRouteCode, 'AUTHORITY_GAP'> => code !== 'AUTHORITY_GAP');

/**
 * Closed `worker_blocker` `resume_target` set: the existing MES resume-target
 * owner export, reused directly (no second closed set).
 */
export const WORKER_BLOCKER_RESUME_TARGETS = MES_RESUME_TARGETS;


// ---------------------------------------------------------------------------
// Shared value predicates (the ACK is the only kind without an existing
// runtime validator; its closed value rules are declared here — the existing
// validators use the same shared grammar, no rule is changed).
// ---------------------------------------------------------------------------

function isGitHead(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
    ? null
    : 'Expected a 40-char lowercase hex Git HEAD';
}

/**
 * SINGLE-SOURCE canonical worktree identity (git-worktree.ts): `.` (repo
 * root) legal, canonical root-relative otherwise, never the reserved `.git` /
 * `.proofloop` directory itself.
 */
function isCanonicalWorktree(value: unknown): string | null {
  return isCanonicalWorktreeIdentity(value)
    ? null
    : 'Expected a canonical root-relative worktree path (`.`, or a clean root-relative path that is not .git / .proofloop itself)';
}

/** Canonical root-relative ref (mes/binding single source, same predicate as the SPV family). */
function isRootRelativeRef(value: unknown): string | null {
  return isCanonicalRootRelativeRef(value) ? null : 'Expected a canonical root-relative ref';
}

/** 64-char lowercase hex digest (same grammar as the existing maintenance binding). */
function isSha256(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
    ? null
    : 'Expected a 64-char lowercase hex sha256';
}

/** Positive integer (same rule as the existing maintenance binding fact count). */
function isPositiveInteger(value: unknown): string | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? null
    : 'Expected a positive integer';
}

// ---------------------------------------------------------------------------
// TASK_RESULT_ACK schema — declared through the T01 mechanism (single
// declaration executing construct/validate semantics); cross-field legal
// combination checked after the declaration.
// ---------------------------------------------------------------------------

const ackAcceptedResultRefPresence: EnvelopePresenceCondition = (received) =>
  received.executionMode === 'NORMAL' && received.resultDisposition === 'ACCEPTED'
    ? 'required'
    : 'forbidden';

const ackReasonCodePresence: EnvelopePresenceCondition = (received) =>
  received.resultDisposition === 'REJECTED' || received.continuationDisposition === 'PAUSE'
    ? 'required'
    : 'forbidden';

export const ACK_SCHEMA = defineEnvelopeSchema({
  name: 'task_result_ack',
  fields: [
    { name: 'kind', presence: 'required', kind: { kind: 'enum', values: [TASK_RESULT_ACK_KIND] } },
    { name: 'executionMode', presence: 'required', kind: { kind: 'enum', values: [...TASK_RESULT_MODES] } },
    { name: 'stageId', presence: 'required', kind: { kind: 'string' } },
    { name: 'sliceId', presence: 'required', kind: { kind: 'string' } },
    { name: 'taskId', presence: 'required', kind: { kind: 'string' } },
    { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
    { name: 'resultId', presence: 'required', kind: { kind: 'opaque' } },
    { name: 'resultDisposition', presence: 'required', kind: { kind: 'enum', values: [...ACK_RESULT_DISPOSITIONS] } },
    { name: 'continuationDisposition', presence: 'required', kind: { kind: 'enum', values: [...ACK_CONTINUATION_DISPOSITIONS] } },
    { name: 'acceptedResultRef', presence: ackAcceptedResultRefPresence, kind: { kind: 'string' } },
    {
      name: 'validatedGitBasis',
      presence: 'required',
      kind: {
        kind: 'object',
        fields: [
          { name: 'head', presence: 'required', kind: { kind: 'check', check: isGitHead } },
          { name: 'branch', presence: 'required', kind: { kind: 'string' } },
          { name: 'worktree', presence: 'required', kind: { kind: 'check', check: isCanonicalWorktree } },
        ],
      },
    },
    { name: 'reasonCode', presence: ackReasonCodePresence, kind: { kind: 'string' } },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes
// (S15-J-T01 / PO-S15-J-01) — no second hand-maintained field list.
/** Closed TASK_RESULT_ACK field-name set (worker-template Brain acceptance ACK). */
export const TASK_RESULT_ACK_FIELDS = declaredFieldNames(ACK_SCHEMA);

// ---------------------------------------------------------------------------
// Construct / validate pairs (one per kind; same source, no rewritten rules).
// ---------------------------------------------------------------------------

// --- Worker Task Result ---

/**
 * Fail-closed produce of the SEND content: validates the producer's declared
 * input through the existing validator (sole schema source) and returns it
 * UNTOUCHED — construct output always passes `validateWorkerResultEnvelope`
 * (PO-S15-A-02 round-trip) and preserves every declared binding value
 * byte for byte. The normalized envelope (subShape + resultPayloadDigest)
 * stays available via `validateWorkerResultEnvelope` for the acceptance /
 * materializer flow.
 */
export function constructWorkerResultEnvelope(input: unknown): EnvelopePayload {
  validateWorkerTaskResult(input);
  return input as EnvelopePayload;
}

/** Receive-side check: the existing validator is the sole schema source; returns the normalized envelope (subShape + resultPayloadDigest). */
export function validateWorkerResultEnvelope(input: unknown): ValidatedWorkerTaskResult {
  return validateWorkerTaskResult(input);
}

// --- TASK_RESULT_ACK ---

/**
 * Same-source closed-set executor for the TASK_RESULT_ACK kind: the T01
 * mechanism declaration + the closed legal-combination rule. BOTH construct
 * (as a self-check on the builder output) and validate (on received content)
 * use this SAME executor, so the family can never emit nor accept an ACK
 * that its own validator rejects (S15-A repair / ACK_SCHEMA_CLOSED_SET_MISMATCH).
 *
 * @throws {EnvelopeValidationError} on any closed-set violation.
 */
function assertAckClosedSet(value: unknown): EnvelopePayload {
  const envelope = ACK_SCHEMA.validate(value);
  const legal = ACK_LEGAL_COMBINATIONS.some(
    ([disposition, continuation]) =>
      envelope.resultDisposition === disposition && envelope.continuationDisposition === continuation,
  );
  if (!legal) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      `task_result_ack combination ${JSON.stringify(envelope.resultDisposition)} + ${JSON.stringify(
        envelope.continuationDisposition,
      )} is not legal (only ACCEPTED+CONTINUE / ACCEPTED+PAUSE / REJECTED+PAUSE)`,
      [{ path: 'task_result_ack.resultDisposition', message: 'Illegal ACK combination' }],
    );
  }
  return envelope;
}

/**
 * Produce the closed ACK through the existing acceptance-barrier builder,
 * then run the SAME-SOURCE self-check: never emit an ACK that the family
 * validator rejects (typed fail closed on any closed-set violation).
 */
export function constructTaskResultAckEnvelope(input: TaskResultAckInput): TaskResultAck {
  const ack = buildTaskResultAck(input);
  assertAckClosedSet(ack);
  return ack;
}

/**
 * Receive-side check: the SAME executor as construct (single source).
 *
 * @throws {EnvelopeValidationError} on any closed-set violation.
 */
export function validateTaskResultAckEnvelope(value: unknown): EnvelopePayload {
  return assertAckClosedSet(value);
}

// --- CV Result ---

/** Fail-closed produce: validates the producer's declared input through the existing validator and returns it. */
export function constructCvResultEnvelope(input: unknown): CvResultEnvelope {
  return validateCvResult(input);
}

/** Receive-side check: the existing validator is the sole schema source. */
export function validateCvResultEnvelope(input: unknown): CvResultEnvelope {
  return validateCvResult(input);
}

// --- Finding disposition ---

/** Assemble the durable `finding_disposition` fact through the existing builder. */
export function constructFindingDispositionEnvelope(input: unknown): MesFactEnvelope {
  return buildFindingDisposition(input);
}

/**
 * Receive-side check of the durable `finding_disposition` fact: the existing
 * MES envelope validator (sole schema source) + a thin fact-kind closure.
 *
 * @throws {EnvelopeValidationError} on a non-finding_disposition fact.
 */
export function validateFindingDispositionEnvelope(value: unknown): MesFactEnvelope {
  const fact = validateMesFactEnvelope(value);
  if (fact.fact_kind !== 'finding_disposition') {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      `expected a finding_disposition fact envelope, got ${JSON.stringify(fact.fact_kind)}`,
      [{ path: 'finding_disposition.fact_kind', message: 'Expected fact_kind "finding_disposition"' }],
    );
  }
  return fact;
}

/** Decision-side check: the §2.2.3 finding-disposition DECISION through the existing validator. */
export function validateFindingDispositionDecision(input: unknown): Record<string, unknown> {
  return validateFindingDisposition(input);
}

// --- CV dispatch (S15-F-T04 / PO-S15-F-04) ---

/** Closed CV dispatch `target_agent` value (template §派发数据包). */
const CV_DISPATCH_TARGET_AGENTS = ['code-verifier'] as const;

/** Closed CV dispatch `caller` value (template §派发数据包). */
const CV_DISPATCH_CALLERS = ['brain'] as const;

/**
 * `maintenance_binding` presence by execution_mode (template §派发数据包):
 * required exactly on MES_MAINTENANCE, forbidden (omitted) for NORMAL.
 */
const cvDispatchMaintenanceBindingPresence: EnvelopePresenceCondition = (received) =>
  received.execution_mode === 'MES_MAINTENANCE' ? 'required' : 'forbidden';

export const CV_DISPATCH_SCHEMA = defineEnvelopeSchema({
  name: 'cv_dispatch',
  fields: [
    { name: 'execution_mode', presence: 'required', kind: { kind: 'enum', values: [...CV_EXECUTION_MODES] } },
    { name: 'target_agent', presence: 'required', kind: { kind: 'enum', values: [...CV_DISPATCH_TARGET_AGENTS] } },
    { name: 'caller', presence: 'required', kind: { kind: 'enum', values: [...CV_DISPATCH_CALLERS] } },
    { name: 'verification_type', presence: 'required', kind: { kind: 'enum', values: [...CV_VERIFICATION_TYPES] } },
    { name: 'stage_id', presence: 'required', kind: { kind: 'string' } },
    { name: 'slice_id', presence: 'required', kind: { kind: 'string' } },
    { name: 'project_root', presence: 'required', kind: { kind: 'string' } },
    { name: 'thin_plan_ref', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
    { name: 'slice_goal_ref', presence: 'required', kind: { kind: 'string' } },
    { name: 'authority_refs', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'acceptance_refs', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    {
      name: 'maintenance_binding',
      presence: cvDispatchMaintenanceBindingPresence,
      kind: {
        kind: 'object',
        fields: [
          { name: 'frozen_snapshot_ref', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
          { name: 'frozen_snapshot_sha256', presence: 'required', kind: { kind: 'check', check: isSha256 } },
          { name: 'frozen_fact_count', presence: 'required', kind: { kind: 'check', check: isPositiveInteger } },
          { name: 'forensic_ref', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
          { name: 'forensic_sha256', presence: 'required', kind: { kind: 'check', check: isSha256 } },
          { name: 'audit_ref', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
          { name: 'audit_sha256', presence: 'required', kind: { kind: 'check', check: isSha256 } },
        ],
      },
    },
    { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
    {
      name: 'git_basis',
      presence: 'required',
      kind: {
        kind: 'object',
        fields: [
          { name: 'candidate_ref', presence: 'required', kind: { kind: 'string' } },
          { name: 'diff_ref', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
          { name: 'head', presence: 'required', kind: { kind: 'check', check: isGitHead } },
        ],
      },
    },
    { name: 'tests_ref', presence: 'required', kind: { kind: 'string' } },
    { name: 'worker_result_refs', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'forbidden_scope', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'expected_result', presence: 'required', kind: { kind: 'enum', values: [...CV_VERDICTS] } },
  ],
});

// Closed-set descriptions derived from the SAME declaration the schema executes.
/** Closed CV_DISPATCH field-name set (code-verifier template §派发数据包). */
export const CV_DISPATCH_FIELDS = declaredFieldNames(CV_DISPATCH_SCHEMA);
/** Closed `maintenance_binding` nested field-name set (MES_MAINTENANCE only). */
export const CV_DISPATCH_MAINTENANCE_BINDING_FIELDS = declaredFieldNames(CV_DISPATCH_SCHEMA, 'maintenance_binding');
/** Closed `git_basis` nested field-name set. */
export const CV_DISPATCH_GIT_BASIS_FIELDS = declaredFieldNames(CV_DISPATCH_SCHEMA, 'git_basis');

/**
 * `worker_blocker` single-source schema (worker-template「允许结果」): the
 * owner's five required structured-blocker fields. `route_code` /
 * `resume_target` reuse the existing MES closed-set owners (derived /
 * re-exported), `subtype` / `reason` stay OPEN non-empty strings (owner does
 * not declare a closed set — same pattern as the prototype open subtype and
 * the CV result subtype), `invalidation_scope` is a list of canonical
 * root-relative refs through the existing shared predicate.
 */
export const WORKER_BLOCKER_SCHEMA = defineEnvelopeSchema({
  name: 'worker_blocker',
  fields: [
    { name: 'route_code', presence: 'required', kind: { kind: 'enum', values: [...WORKER_BLOCKER_ROUTE_CODES] } },
    { name: 'subtype', presence: 'required', kind: { kind: 'string' } },
    { name: 'reason', presence: 'required', kind: { kind: 'string' } },
    {
      name: 'invalidation_scope',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'check', check: isRootRelativeRef } },
    },
    { name: 'resume_target', presence: 'required', kind: { kind: 'enum', values: [...WORKER_BLOCKER_RESUME_TARGETS] } },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes.
/**
 * Closed `worker_blocker` field-name set (worker-template「允许结果」machine
 * declaration): the owner's five required structured-blocker fields, term by
 * term — `route_code` / `subtype` / `reason` / `invalidation_scope` /
 * `resume_target`. No unlisted field exists (no `target_agent` / `caller` /
 * `expected_result` / `project_root` / `execution_mode` / `stage_id`).
 */
export const WORKER_BLOCKER_FIELDS = declaredFieldNames(WORKER_BLOCKER_SCHEMA);

/**
 * Fail-closed produce of the SEND content: validates the Brain's declared
 * §派发数据包 dispatch input through the single owner declaration and returns
 * it UNTOUCHED — construct output always passes `validateCvDispatchEnvelope`
 * and preserves every binding value byte for byte.
 */
export function constructCvDispatchEnvelope(input: unknown): EnvelopePayload {
  return CV_DISPATCH_SCHEMA.construct(input);
}

/** Receive-side check: the same owner declaration is the sole schema source. */
export function validateCvDispatchEnvelope(value: unknown): EnvelopePayload {
  return CV_DISPATCH_SCHEMA.validate(value);
}

// --- worker_blocker (S15-I-T01 / PO-S15-I-01) ---

/**
 * Fail-closed produce of the SEND content for the structured Worker blocker:
 * validates the producer's declared input through the single owner declaration
 * and returns it UNTOUCHED — construct output always passes
 * `validateWorkerBlockerEnvelope` and preserves every field value byte for
 * byte.
 */
export function constructWorkerBlockerEnvelope(input: unknown): EnvelopePayload {
  return WORKER_BLOCKER_SCHEMA.construct(input);
}

/** Receive-side check: the same owner declaration is the sole schema source. */
export function validateWorkerBlockerEnvelope(value: unknown): EnvelopePayload {
  return WORKER_BLOCKER_SCHEMA.validate(value);
}