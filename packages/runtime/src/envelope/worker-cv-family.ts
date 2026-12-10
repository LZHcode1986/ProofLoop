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
 * construct/validate pair. The dispatch closure (S62-E-T01 / PO-S62-E-01) also
 * requires the Slice goal ref to resolve to the DISPATCHED Plan entry
 * (`<thin_plan_ref>#<slice_id>`) and the bound PO pointer set (`po_ids`) to be
 * non-empty, canonical and unique, so CV can never be dispatched with an
 * unaddressable goal or an ambiguous PO set.
 *
 * It also owns the CV per-PO refutation closure (S62-E-T01 / PO-S62-E-01): the
 * per-PO record declaration (`po_id` + closed `VERIFIED | FAILED`) and the ONE
 * derivation over the dispatch `po_ids` plus the CV result's obligation-level
 * lists, taken from the code-verifier template §逐 PO 反驳 / §允许的结果. It adds
 * no message kind and rewrites no existing result rule: the existing
 * `validateCvResult` stays the sole result schema source.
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
import { validateCvResult, validateCvResultReceipt, CV_VERDICTS, CV_VERIFICATION_TYPES, CV_EXECUTION_MODES, CV_CLAIMED_ROUTE_CODES } from '../execute/cv-result';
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
import { MES_ROUTE_CODES, MES_RESUME_TARGETS, CV_PO_REFUTATION_STATUSES } from '../mes/types';
import type { CvPoRefutation } from '../mes/types';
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
 * `.agents/contracts/brain/automation/runtime.md#/entities/finding-disposition-contract`)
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

/** Canonical accepted-Plan PO identity (same grammar as the bounded Plan reader). */
function isCanonicalPoId(value: unknown): string | null {
  return typeof value === 'string' && /^PO-[A-Z0-9-]+$/.test(value)
    ? null
    : 'Expected a canonical accepted-Plan PO identity (PO-[A-Z0-9-]+)';
}

/**
 * A Plan-resolvable pointer: `<root-relative-plan-ref>#<identity>` — the same
 * `<path>#<identity>` shape the Map / Plan pointers already use. A bare ref id
 * never resolves to an accepted Plan entry and fails closed.
 */
function planEntryRefParts(value: unknown): { planRef: string; entry: string } | null {
  if (isRootRelativeRef(value) !== null) return null;
  const ref = value as string;
  const hash = ref.indexOf('#');
  if (hash <= 0 || hash === ref.length - 1) return null;
  const planRef = ref.slice(0, hash);
  const entry = ref.slice(hash + 1);
  // The identity segment must be a single clean token (no nested fragments).
  if (entry.includes('#')) return null;
  return { planRef, entry };
}

/** Canonical Slice identity carried by a per-Slice evidence ref (`S<digits>-<GROUPS>`). */
const SLICE_ATTRIBUTION_RE = /^S\d+-[A-Z]+(?:-[A-Z]+)?$/;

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
    { name: 'slice_goal_ref', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
    {
      name: 'po_ids',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'check', check: isCanonicalPoId }, nonEmpty: true },
    },
    { name: 'authority_refs', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    {
      name: 'acceptance_refs',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'string' }, nonEmpty: true },
    },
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
 * Cross-field closure of the CV dispatch — executed by BOTH construct and
 * validate (one source): the Slice goal ref must resolve to the DISPATCHED Plan
 * entry, i.e. exactly `<thin_plan_ref>#<slice_id>`, and the PO pointers are
 * unique. A bare ref id, another Plan or another Slice never resolves, so the CV
 * can never be dispatched with an unaddressable goal or an ambiguous PO set
 * (code-verifier template §派发数据包 / §逐 PO 反驳).
 */
function assertCvDispatchClosure(envelope: EnvelopePayload): EnvelopePayload {
  const goalRef = envelope.slice_goal_ref;
  const expected = `${String(envelope.thin_plan_ref)}#${String(envelope.slice_id)}`;
  const parts = planEntryRefParts(goalRef);
  if (parts === null || parts.planRef !== envelope.thin_plan_ref || parts.entry !== envelope.slice_id) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      `cv_dispatch.slice_goal_ref ${JSON.stringify(goalRef)} must resolve to the dispatched Plan entry \`<thin_plan_ref>#<slice_id>\` (${JSON.stringify(expected)})`,
      [{ path: 'cv_dispatch.slice_goal_ref', message: 'Slice goal ref must be `<thin_plan_ref>#<slice_id>`' }],
    );
  }
  const poIds = envelope.po_ids as readonly string[];
  if (new Set(poIds).size !== poIds.length) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      'cv_dispatch.po_ids must not repeat a PO pointer',
      [{ path: 'cv_dispatch.po_ids', message: 'Duplicate PO pointer' }],
    );
  }
  return envelope;
}

/** The single closed-set executor shared by construct and validate (cv_dispatch). */
function assertCvDispatchClosedSet(value: unknown): EnvelopePayload {
  return assertCvDispatchClosure(CV_DISPATCH_SCHEMA.validate(value));
}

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
  return assertCvDispatchClosedSet(CV_DISPATCH_SCHEMA.construct(input));
}

/** Receive-side check: the same owner declaration + closure is the sole schema source. */
export function validateCvDispatchEnvelope(value: unknown): EnvelopePayload {
  return assertCvDispatchClosedSet(value);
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

// --- CV per-PO refutation (S62-E-T01 / PO-S62-E-01) ---
//
// The verification side of the Plan↔Execute field contract: the CV must refute
// EVERY bound PO and the result must distinguish the CHECKED POs from the FAILED
// POs. The owner texts are the code-verifier template §逐 PO 反驳 (record fields /
// closed statuses / which obligation-level lists the closure reads) and
// §允许的结果 (the two obligation-level lists the existing `validateCvResult`
// already bounds). This module executes ONE closure over them — no second result
// schema, no new message kind, no MES/Git/file write.

/**
 * Closed per-PO refutation statuses + record of the code-verifier template
 * §逐 PO 反驳. The tuple is DECLARED ONCE, in the MES durable envelope owner
 * (`mes/types.ts`), because the durable `result` fact carries the record; this
 * module imports it for the declaration below and re-exports the SAME tuple as
 * the CV-side same-source entry (no second hand-maintained copy, and no
 * validate → envelope import edge).
 */
export { CV_PO_REFUTATION_STATUSES } from '../mes/types';
export type { CvPoRefutation, CvPoRefutationStatus } from '../mes/types';

/**
 * The per-PO refutation record — ONE declaration executed by the same mechanism
 * for construct (derivation self-check) and validate (received content).
 */
export const CV_PO_REFUTATION_SCHEMA = defineEnvelopeSchema({
  name: 'cv_po_refutation',
  fields: [
    { name: 'po_id', presence: 'required', kind: { kind: 'check', check: isCanonicalPoId } },
    { name: 'status', presence: 'required', kind: { kind: 'enum', values: [...CV_PO_REFUTATION_STATUSES] } },
  ],
});

/** Closed per-PO refutation field-name set (derived from the declaration above). */
export const CV_PO_REFUTATION_FIELDS = declaredFieldNames(CV_PO_REFUTATION_SCHEMA);

/**
 * The obligation-level lists the per-PO closure reads (template §逐 PO 反驳):
 * the dispatch's PO pointers plus the CV result's checked / failed obligation
 * lists. Declared, not copied: the closure below consumes exactly these.
 */
export const CV_PO_REFUTATION_INPUT_FIELDS = ['po_ids', 'acceptance_refs_checked', 'failed_acceptance_refs'] as const;

/** The derived per-PO refutation set of one CV session (dispatch order preserved). */
export interface CvPoRefutationDerivation {
  readonly po_refutations: readonly CvPoRefutation[];
}

/**
 * Receive-side check of one per-PO refutation record (same declaration the
 * derivation emits through).
 *
 * @throws {EnvelopeValidationError} on any closed-set violation.
 */
export function validateCvPoRefutation(value: unknown): CvPoRefutation {
  return CV_PO_REFUTATION_SCHEMA.validate(value) as unknown as CvPoRefutation;
}

/**
 * Derive the per-PO refutation outcome from the dispatch's PO pointers and the
 * CV result's obligation-level lists — the SAME closure for construct and
 * recheck (single source), fail-closed:
 *
 *   - every bound PO pointer is canonical, unique and present in
 *     `acceptance_refs_checked` (an unrefuted bound PO can never read VERIFIED);
 *   - every PO-shaped entry of `acceptance_refs_checked` / `failed_acceptance_refs`
 *     belongs to the bound set (a foreign or smuggled PO id is not a basis);
 *   - `PASS` carries no failed obligation; `FINDINGS` carries at least one
 *     (the existing `validateCvResult` already closes `failed_acceptance_refs ⊆
 *     acceptance_refs_checked`, so the closure reuses it instead of re-checking).
 *
 * @throws {EnvelopeValidationError} on any closure violation.
 */
export function deriveCvPoRefutations(input: unknown): CvPoRefutationDerivation {
  const received = (input ?? {}) as { po_ids?: unknown; cv_result?: unknown };
  const poIds = received.po_ids;
  if (!Array.isArray(poIds) || poIds.length === 0) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      'cv_po_refutation.po_ids must be the non-empty bound PO pointer set of the dispatch',
      [{ path: 'cv_po_refutation.po_ids', message: 'Expected the dispatch PO pointer set' }],
    );
  }
  poIds.forEach((poId, index) => {
    const problem = isCanonicalPoId(poId);
    if (problem !== null) {
      throw new EnvelopeValidationError('RESULT_INVALID', `cv_po_refutation.po_ids[${index}]: ${problem}`, [
        { path: `cv_po_refutation.po_ids[${index}]`, message: problem },
      ]);
    }
  });
  const bound = new Set(poIds as readonly string[]);
  if (bound.size !== poIds.length) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      'cv_po_refutation.po_ids must not repeat a bound PO pointer',
      [{ path: 'cv_po_refutation.po_ids', message: 'Duplicate PO pointer' }],
    );
  }

  // The existing CV result validator is the sole schema source of the result.
  // Shape selects the rule: a frozen legacy receipt (either removed key
  // present) is validated by the old recheck rule, exactly like the receive
  // side; the per-PO closure therefore also sees a bound-PO legacy receipt.
  const result = validateCvResultReceipt(received.cv_result);
  const checked = result.acceptance_refs_checked;
  for (const poId of checked) {
    if (/^PO-/.test(poId) && !bound.has(poId)) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        `cv_po_refutation.po_ids: checked PO ${JSON.stringify(poId)} is not a bound PO pointer of the dispatch`,
        [{ path: 'cv_po_refutation.po_ids', message: `Unbound PO id ${poId}` }],
      );
    }
  }
  for (const poId of poIds as readonly string[]) {
    if (!checked.includes(poId)) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        `cv_po_refutation.po_ids: bound PO ${JSON.stringify(poId)} is missing from acceptance_refs_checked (unrefuted PO)`,
        [{ path: 'cv_po_refutation.po_ids', message: `Unrefuted bound PO ${poId}` }],
      );
    }
  }
  for (const failedRef of result.failed_acceptance_refs) {
    if (/^PO-/.test(failedRef) && !bound.has(failedRef)) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        `cv_po_refutation.po_ids: failed PO ${JSON.stringify(failedRef)} is not a bound PO pointer of the dispatch`,
        [{ path: 'cv_po_refutation.po_ids', message: `Unbound failed PO ${failedRef}` }],
      );
    }
  }
  if (result.verdict === 'PASS' && result.failed_acceptance_refs.length > 0) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      'cv_po_refutation: a PASS result must not carry a failed obligation',
      [{ path: 'cv_po_refutation.po_ids', message: 'PASS requires an empty failed set' }],
    );
  }
  if (result.verdict === 'FINDINGS' && result.failed_acceptance_refs.length === 0) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      'cv_po_refutation: a FINDINGS result requires at least one failed obligation',
      [{ path: 'cv_po_refutation.po_ids', message: 'FINDINGS requires a failed entry' }],
    );
  }

  const failed = new Set(result.failed_acceptance_refs);
  const poRefutations = (poIds as readonly string[]).map((poId) =>
    CV_PO_REFUTATION_SCHEMA.validate({
      po_id: poId,
      status: failed.has(poId) ? 'FAILED' : 'VERIFIED',
    }) as unknown as CvPoRefutation,
  );
  return { po_refutations: poRefutations };
}

/**
 * Presence of the `po_refutations` MES payload claimant.
 *
 * The Slice dispatch's PO binding decides it — ONE closed record per bound PO is
 * REQUIRED on a PO-bound dispatch, and a submitted record is FORBIDDEN on the
 * unbound / legacy binding form — and that binding is Runtime-derived from the
 * digest-verified accepted Plan, so no payload value can decide it (the
 * `acceptance_refs_checked` list a legacy submission carries is not a PO
 * binding). This declaration therefore states no static verdict of its own: the
 * shape query renders a non-literal presence as `conditional`, and the MES
 * closure (`assertCvPoRefutationClosure`) stays the acceptance authority.
 */
export const CV_PO_REFUTATIONS_PRESENCE: EnvelopePresenceCondition = () => 'optional';

/**
 * The payload-LAYER declaration link of the `po_refutations` claimant
 * (contracts §1.1 嵌套闭集条款 ①③): the value's closed record members, the
 * closed `VERIFIED | FAILED` status set and the claimant's presence all come
 * from the SAME `CV_PO_REFUTATION_SCHEMA` declaration the construct/validate
 * entry executes — no second field list, no second enum. The element rule
 * reuses the schema's field declaration array BY REFERENCE.
 */
export const CV_PO_REFUTATIONS_PAYLOAD_DECLARATION = {
  field: 'po_refutations',
  nested: CV_PO_REFUTATION_SCHEMA.declaration.fields.map((field) => ({
    name: field.name,
    presence:
      field.presence === 'required' || field.presence === 'optional' ? field.presence : ('conditional' as const),
    kind: field.kind,
  })),
  attributes: [
    {
      name: 'po_refutations',
      presence: CV_PO_REFUTATIONS_PRESENCE,
      kind: {
        kind: 'list' as const,
        element: { kind: 'object' as const, fields: CV_PO_REFUTATION_SCHEMA.declaration.fields },
      },
    },
  ],
} as const;
