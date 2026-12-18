/**
 * @proofloop/runtime — FINDING_DISPOSITION durable fact construct/validate
 * seam (S03-D-T02).
 *
 * Brain-owned arbitration of a verifier finding (.agents/contracts/brain/automation/runtime.md#/entities/finding-disposition-contract /
 * mes.md FINDING_DISPOSITION YAML + E2E-20 + STATIC-13/14):
 *
 *   - `validateFindingDisposition` closed-set-validates the §2.2.3 YAML
 *     decision BEFORE it is assembled into a MES fact: disposition_ref
 *     (MES-generated), finding_ref, finding_disposition ∈ {ACCEPTED,
 *     VERIFIER_OVERREACH}, claimed_route_code (closed — evidence only),
 *     accepted_route_code (closed; VERIFIER_OVERREACH ⇒ must be null),
 *     basis_refs (array of refs), reason (non-empty, no control chars),
 *     resume_target ∈ {producer, planner, authority-owner, research,
 *     recovery, verifier-lane}, created_by: brain, executionMode: NORMAL;
 *   - `buildFindingDisposition` assembles the full durable
 *     `finding_disposition` MES fact envelope. It binds the REAL original
 *     finding: finding_ref must equal the finding fact_id; the claim is
 *     carried over verbatim (claimed_route_code === finding.claimed_route_code
 *     — the verifier's claim is evidence, never editable at arbitration
 *     time); VERIFIER_OVERREACH can only be produced by the Brain (the
 *     finding input never carries a disposition, so a verifier cannot
 *     self-claim overreach) and returns to the verifier lane
 *     (resume_target === verifier-lane) with accepted_route_code null — no
 *     automatic producer repair / Replan / HUMAN_REQUIRED; a PASS finding or
 *     a candidate-plan revision can never produce an acceptance
 *     (§2.2.2 / E2E-20); non-NORMAL evidence never writes this durable fact
 *     (STATIC-13/14: maintenance evidence is Git-bound, no second decision
 *     store). The assembled envelope is re-validated through the canonical
 *     validateMesFactEnvelope so no field can bypass the MES closed set;
 *   - `effectiveRoute` exposes ONLY accepted_route_code read-only —
 *     claimed_route_code never drives routing, only the Brain-accepted route
 *     does, and the seam itself never routes.
 *
 * No MES reasoning, no route decision, no second state machine (STATIC-05/14).
 */
import { execFileSync } from 'node:child_process';
import { SchemaValidationError, isCanonicalStageId } from '@proofloop/kernel';
import { MES_EXECUTION_MODES, resolveWorkLineageTips, workLineageKeyOf } from '../mes/binding';
import {
  MES_SCHEMA_VERSION,
  MES_CREATED_BY,
  MES_FINDING_DISPOSITION_CARRYING_BINDINGS,
  MES_FINDING_DISPOSITIONS,
  MES_ROUTE_CODES,
  MES_RESUME_TARGETS,
} from '../mes/types';
import type {
  FindingDispositionCarryingBinding,
  MesFactEnvelope,
  MesFindingDisposition,
  MesRouteCode,
  MesResumeTarget,
} from '../mes/types';
import { validateMesFactEnvelope } from '../mes/validate';
import type { EnvelopeFieldDeclaration } from '../envelope/mechanism';

/** Closed set of finding_disposition payload fields (§2.2.3 YAML). */

/**
 * Closed resume targets of a finding disposition (§2.2.3 / mes.md).
 *
 * DERIVED from the existing MES resume-target owner (`mes/types.ts`
 * MES_RESUME_TARGETS) — the same runtime binding the finding-disposition
 * validator consumes, never a copied literal list (S15-K-T01 / PO-S15-K-01).
 */
export const FINDING_DISPOSITION_RESUME_TARGETS: readonly MesResumeTarget[] = MES_RESUME_TARGETS;
export const MES_FINDING_DISPOSITION_FIELDS = [
  'disposition_ref',
  'finding_ref',
  'finding_disposition',
  'claimed_route_code',
  'accepted_route_code',
  'basis_refs',
  'reason',
  'resume_target',
  'carrying_binding',
  'carrying_target_ref',
  'carrying_owner',
  'carrying_stage',
  'carrying_reason',
] as const;
export type MesFindingDispositionField = (typeof MES_FINDING_DISPOSITION_FIELDS)[number];

/**
 * Closed carrying-binding set of a non-blocking finding disposition (STATIC-28
 * supplement). DERIVED from the MES owner (`mes/types.ts`
 * MES_FINDING_DISPOSITION_CARRYING_BINDINGS) — never a second literal list.
 */
export const FINDING_DISPOSITION_CARRYING_BINDINGS: readonly FindingDispositionCarryingBinding[] =
  MES_FINDING_DISPOSITION_CARRYING_BINDINGS;
export type { FindingDispositionCarryingBinding };

/**
 * The carrying fields a disposition writes in its own transaction (owner:
 * `tech-spec/contracts.md` §2.2.3 increment / `.agents/contracts/brain/automation/runtime.md#/entities/finding-disposition-contract`).
 * They are named `carrying_*` — NOT bare `binding` / `target_ref` / `stage` /
 * `reason` — because this durable fact ALREADY owns fact-level and payload
 * fields with those names/meanings (`reason` is the arbitration reason,
 * `stage` lives in `scope.stage_id`, `binding`/`plan_binding` is the Plan
 * relation). Reusing them would silently overload two different facts; the
 * prefix keeps the carrying obligation separately re-readable.
 */
export const FINDING_DISPOSITION_CARRYING_FIELDS = [
  'carrying_binding',
  'carrying_target_ref',
  'carrying_owner',
  'carrying_stage',
  'carrying_reason',
] as const;

/** `carrying_*` presence: required for ACCEPTED, forbidden for VERIFIER_OVERREACH. */
function acceptedCarryingPresence(received: Record<string, unknown>): 'required' | 'forbidden' {
  return received.finding_disposition === 'VERIFIER_OVERREACH' ? 'forbidden' : 'required';
}

/** `carrying_target_ref`: required unless the disposition explicitly does not carry. */
function carryingTargetPresence(received: Record<string, unknown>): 'required' | 'forbidden' {
  return received.carrying_binding === 'not_carried' ? 'forbidden' : 'required';
}

/** `carrying_reason`: required exactly when the disposition records "not carried". */
function carryingReasonPresence(received: Record<string, unknown>): 'required' | 'forbidden' {
  return received.carrying_binding === 'not_carried' ? 'required' : 'forbidden';
}

/** The carrying Stage is a canonical Stage ID (a Stage, not free text). */
function isCanonicalCarryingStage(value: unknown): string | null {
  return isCanonicalStageId(value) ? null : 'Expected a canonical carrying Stage ID (^S\\d+$)';
}

/**
 * Canonical closed finding-disposition DECISION field DECLARATION: the §2.2.3
 * YAML payload fields (`MES_FINDING_DISPOSITION_FIELDS`) plus the three
 * decision-envelope fields the existing validator accepts (`executionMode` /
 * `created_by` / `finding`), in ONE declarative source carrying field name /
 * requiredness / enum value set. The validator consumes this declaration as its
 * closed field set and the envelope registry links this exact object
 * (S15-J-T01 / PO-S15-J-01 / S57-A-T01) — no second hand-maintained field list.
 */
export const FINDING_DISPOSITION_DECLARATIONS: readonly EnvelopeFieldDeclaration[] = [
  { name: 'disposition_ref', presence: 'required', kind: { kind: 'string' } },
  { name: 'finding_ref', presence: 'required', kind: { kind: 'string' } },
  { name: 'finding_disposition', presence: 'required', kind: { kind: 'enum', values: MES_FINDING_DISPOSITIONS } },
  { name: 'claimed_route_code', presence: 'required', kind: { kind: 'enum', values: MES_ROUTE_CODES } },
  // `null` is the legal value of a VERIFIER_OVERREACH disposition; every other
  // disposition carries a closed route code (validator rule, unchanged).
  { name: 'accepted_route_code', presence: 'required', kind: { kind: 'enum', values: MES_ROUTE_CODES } },
  { name: 'basis_refs', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'reason', presence: 'required', kind: { kind: 'string' } },
  {
    name: 'resume_target',
    presence: 'required',
    kind: { kind: 'enum', values: FINDING_DISPOSITION_RESUME_TARGETS },
  },
  // ── S73-A-T01 / PO-S73-A-04 (B3): the NON-BLOCKING CARRYING BINDING ────────
  // tech-spec/contracts.md §2.2.3 increment + STATIC-28 supplement: a Brain
  // disposition must bind a carrying obligation (a concrete Stage / Plan
  // obligation, with owner and carrying Stage), or record an
  // explicit "not carried" together with its reason/basis. Only writing the
  // observation somewhere does not carry it, so the binding is written in the
  // SAME disposition transaction and is required for every ACCEPTED
  // disposition; a VERIFIER_OVERREACH (the claim itself is unsupported) has
  // nothing to carry and may not fake a target.
  {
    name: 'carrying_binding',
    presence: acceptedCarryingPresence,
    kind: { kind: 'enum', values: FINDING_DISPOSITION_CARRYING_BINDINGS },
  },
  {
    name: 'carrying_target_ref',
    presence: carryingTargetPresence,
    kind: { kind: 'string' },
  },
  { name: 'carrying_owner', presence: acceptedCarryingPresence, kind: { kind: 'string' } },
  {
    name: 'carrying_stage',
    presence: acceptedCarryingPresence,
    kind: { kind: 'check', check: isCanonicalCarryingStage },
  },
  { name: 'carrying_reason', presence: carryingReasonPresence, kind: { kind: 'string' } },
  { name: 'executionMode', presence: 'required', kind: { kind: 'enum', values: MES_EXECUTION_MODES } },
  { name: 'created_by', presence: 'required', kind: { kind: 'enum', values: MES_CREATED_BY } },
  { name: 'finding', presence: 'optional', kind: { kind: 'opaque' } },
];

/** Canonical closed finding-disposition DECISION field-name set (derived from the declaration). */
export const FINDING_DISPOSITION_FIELDS: readonly string[] = FINDING_DISPOSITION_DECLARATIONS.map(
  (field) => field.name,
);

/** finding-disposition fields whose presence is `required` (derived). */
export const FINDING_DISPOSITION_REQUIRED_FIELDS: readonly string[] = FINDING_DISPOSITION_DECLARATIONS
  .filter((field) => field.presence === 'required')
  .map((field) => field.name);


function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}

interface FieldError {
  path: string;
  message: string;
}

function checkUnknownFields(
  data: Record<string, unknown>,
  known: ReadonlySet<string>,
  path: string,
  errors: FieldError[],
): void {
  for (const key of Object.keys(data)) {
    if (!known.has(key)) {
      errors.push({ path: `${path}.${key}`, message: `Unknown field "${key}"` });
    }
  }
}

function expectNonEmptyString(value: unknown, path: string, errors: FieldError[], label: string): string | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    errors.push({
      path,
      message: `Expected a non-empty string for ${label}, got ${value === null ? 'null' : typeof value}`,
    });
    return undefined;
  }
  return value;
}

function observeStringNoControl(
  value: unknown,
  path: string,
  errors: FieldError[],
  label: string,
): string | undefined {
  const str = expectNonEmptyString(value, path, errors, label);
  if (str !== undefined && hasControlCharacter(str)) {
    errors.push({ path, message: `${label} must not contain control characters` });
    return undefined;
  }
  return str;
}

function collectErrors(label: string, fn: (errors: FieldError[]) => unknown): unknown {
  const errors: FieldError[] = [];
  const result = fn(errors);
  if (errors.length > 0) {
    throw new SchemaValidationError(
      `${label} validation failed: ${errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`,
      errors,
    );
  }
  return result;
}

/**
 * Closed-set validation of the §2.2.3 finding-disposition DECISION (the YAML
 * before it becomes a MES fact envelope). Pure and read-only; the finding
 * input is intentionally not consulted here (it only binds at construction).
 *
 * @throws {SchemaValidationError} on any violation.
 */
export function validateFindingDisposition(value: unknown): Record<string, unknown> {
  return collectErrors('FindingDisposition', (errors) => {
    const obj = isObject(value) ? value : undefined;
    if (!obj) {
      errors.push({ path: 'finding_disposition', message: 'Expected a finding disposition object' });
      return undefined;
    }
    checkUnknownFields(
      obj,
      new Set(FINDING_DISPOSITION_FIELDS),
      'finding_disposition',
      errors,
    );

    const executionMode = obj.executionMode;
    if (
      typeof executionMode !== 'string' ||
      !(MES_EXECUTION_MODES as readonly string[]).includes(executionMode)
    ) {
      errors.push({
        path: 'finding_disposition.executionMode',
        message: `Expected one of: ${MES_EXECUTION_MODES.map((m) => JSON.stringify(m)).join(', ')}`,
      });
    } else if (executionMode !== 'NORMAL') {
      // STATIC-13/14: non-NORMAL evidence never writes a durable disposition
      // fact — maintenance evidence is Git-bound, there is no second decision
      // store/log.
      errors.push({
        path: 'finding_disposition.executionMode',
        message: `finding_disposition is a NORMAL-only durable fact (non-NORMAL evidence never writes it; maintenance evidence is Git-bound, no second decision store)`,
      });
    }

    observeStringNoControl(obj.disposition_ref, 'finding_disposition.disposition_ref', errors, 'disposition_ref');
    observeStringNoControl(obj.finding_ref, 'finding_disposition.finding_ref', errors, 'finding_ref');

    const disposition = obj.finding_disposition;
    if (typeof disposition !== 'string' || !(MES_FINDING_DISPOSITIONS as readonly string[]).includes(disposition)) {
      errors.push({
        path: 'finding_disposition.finding_disposition',
        message: `Expected one of: ${MES_FINDING_DISPOSITIONS.map((d) => JSON.stringify(d)).join(', ')}`,
      });
    }

    const claim = obj.claimed_route_code;
    if (typeof claim !== 'string' || !(MES_ROUTE_CODES as readonly string[]).includes(claim)) {
      errors.push({
        path: 'finding_disposition.claimed_route_code',
        message: `Expected one of: ${MES_ROUTE_CODES.map((c) => JSON.stringify(c)).join(', ')}`,
      });
    }

    const accepted = obj.accepted_route_code;
    const isOverreach = disposition === 'VERIFIER_OVERREACH';
    if (isOverreach) {
      if (accepted !== null) {
        errors.push({
          path: 'finding_disposition.accepted_route_code',
          message: 'accepted_route_code must be null when finding_disposition is VERIFIER_OVERREACH',
        });
      }
      // Overreach is Brain-owned and returns to the verifier lane; pointing
      // at producer/planner/research/recovery would auto-trigger a route
      // (E2E-20 BLOCK condition).
    } else if (disposition === 'ACCEPTED') {
      if (typeof accepted !== 'string' || !(MES_ROUTE_CODES as readonly string[]).includes(accepted)) {
        errors.push({
          path: 'finding_disposition.accepted_route_code',
          message: 'accepted_route_code must be a legal route code when finding_disposition is ACCEPTED',
        });
      }
    }

    const target = obj.resume_target;
    if (typeof target !== 'string' || !(FINDING_DISPOSITION_RESUME_TARGETS as readonly string[]).includes(target)) {
      errors.push({
        path: 'finding_disposition.resume_target',
        message: `Expected one of: ${FINDING_DISPOSITION_RESUME_TARGETS.map((t) => JSON.stringify(t)).join(', ')}`,
      });
    } else if (isOverreach && target !== 'verifier-lane') {
      errors.push({
        path: 'finding_disposition.resume_target',
        message:
          'VERIFIER_OVERREACH has no automatic producer repair / Replan / HUMAN_REQUIRED — resume_target must be verifier-lane (correct packet/scope/basis, then return to the verifier lane)',
      });
    }

    const basisRefs = obj.basis_refs;
    if (!Array.isArray(basisRefs)) {
      errors.push({ path: 'finding_disposition.basis_refs', message: 'basis_refs must be an array of refs' });
    } else {
      basisRefs.forEach((ref, i) => {
        if (typeof ref !== 'string' || ref.length === 0 || hasControlCharacter(ref)) {
          errors.push({ path: `finding_disposition.basis_refs[${i}]`, message: 'Expected a non-empty ref string without control characters' });
        }
      });
    }

    observeStringNoControl(obj.reason, 'finding_disposition.reason', errors, 'reason');

    // ── S73-A-T01 / PO-S73-A-04: the B3 carrying binding is part of the SAME
    // disposition decision (STATIC-28 supplement): a non-blocking finding is
    // bound to a concrete obligation with its owner and
    // carrying Stage, or records an explicit "not carried" WITH its reason.
    // A VERIFIER_OVERREACH carries nothing (the claim itself is unsupported).
    const carryingPresent = FINDING_DISPOSITION_CARRYING_FIELDS.filter(
      (field) => obj[field] !== undefined,
    );
    if (disposition === 'VERIFIER_OVERREACH') {
      if (carryingPresent.length > 0) {
        errors.push({
          path: `finding_disposition.${carryingPresent[0]}`,
          message:
            'a VERIFIER_OVERREACH disposition carries nothing (accepted_route_code is null and the claim is unsupported) — carrying_* fields are forbidden',
        });
      }
    } else {
      const carryingBinding = obj.carrying_binding;
      if (
        typeof carryingBinding !== 'string' ||
        !(FINDING_DISPOSITION_CARRYING_BINDINGS as readonly string[]).includes(carryingBinding)
      ) {
        errors.push({
          path: 'finding_disposition.carrying_binding',
          message: `a disposition must bind a carrying obligation — expected one of: ${FINDING_DISPOSITION_CARRYING_BINDINGS.map((b) =>
            JSON.stringify(b),
          ).join(', ')} (an unbound non-blocking finding never closes a disposition)`,
        });
      }
      observeStringNoControl(obj.carrying_owner, 'finding_disposition.carrying_owner', errors, 'carrying_owner');
      const carryingStage = obj.carrying_stage;
      if (typeof carryingStage !== 'string' || !isCanonicalStageId(carryingStage)) {
        errors.push({
          path: 'finding_disposition.carrying_stage',
          message: 'Expected a canonical carrying Stage ID (^S\\d+$) for the Stage that accepts the carrying obligation',
        });
      }
      if (carryingBinding === 'not_carried') {
        if (obj.carrying_target_ref !== undefined) {
          errors.push({
            path: 'finding_disposition.carrying_target_ref',
            message: 'a not_carried disposition omits its target (there is nothing to point at) and states carrying_reason instead',
          });
        }
        observeStringNoControl(
          obj.carrying_reason,
          'finding_disposition.carrying_reason',
          errors,
          'carrying_reason',
        );
      } else {
        observeStringNoControl(
          obj.carrying_target_ref,
          'finding_disposition.carrying_target_ref',
          errors,
          'carrying_target_ref',
        );
        if (obj.carrying_reason !== undefined) {
          errors.push({
            path: 'finding_disposition.carrying_reason',
            message: 'carrying_reason belongs to a not_carried disposition only (a carried obligation is named by its target)',
          });
        }
      }
    }

    const createdBy = obj.created_by;
    if (typeof createdBy !== 'string' || !(MES_CREATED_BY as readonly string[]).includes(createdBy)) {
      errors.push({
        path: 'finding_disposition.created_by',
        message: `finding_disposition is Brain-owned arbitration — created_by must be one of: ${MES_CREATED_BY.map((c) => JSON.stringify(c)).join(', ')}`,
      });
    }

    return obj;
  }) as Record<string, unknown>;
}

/** Closed validation of the finding input must bind (finding kind). */
function isFindingFact(value: unknown): value is MesFactEnvelope {
  return isObject(value) && value.fact_kind === 'finding';
}

/**
 * Assemble the durable `finding_disposition` MES fact envelope from a
 * validated decision + the REAL original finding fact.
 *
 * @throws {SchemaValidationError} on any closed-set or binding violation.
 */
export function buildFindingDisposition(input: unknown): MesFactEnvelope {
  return collectErrors('FindingDispositionFact', (errors) => {
    // Phase 1 — closed-set decision validation (same rules as
    // validateFindingDisposition; duplicated checks are cheap and keep the
    // constructor self-contained for consumers that skip the pre-check).
    const decision = validateFindingDisposition(input);
    const source = isObject(input) ? input : undefined;
    if (!source) {
      errors.push({ path: 'finding_disposition', message: 'Expected a finding disposition input object' });
      return undefined;
    }

    // Phase 2 — bind the REAL durable finding (contracts §2.2.3: disposition
    // binds finding_ref to the original verifier finding).
    const findingInput = source.finding;
    if (!isFindingFact(findingInput)) {
      errors.push({
        path: 'finding_disposition.finding',
        message: 'finding must be a real durable `finding` MES fact (verifier verdict + evidence)',
      });
      return undefined;
    }
    const finding = validateMesFactEnvelope(findingInput);
    if (finding.fact_kind !== 'finding') {
      errors.push({ path: 'finding_disposition.finding', message: `expected a finding fact, got ${JSON.stringify(finding.fact_kind)}` });
      return undefined;
    }
    const verdict = finding.verifier_verdict;
    if (verdict !== 'FINDINGS' && verdict !== 'BLOCKED') {
      errors.push({
        path: 'finding_disposition.finding.verifier_verdict',
        message: `only real FINDINGS/BLOCKED findings can be arbitrated — got ${JSON.stringify(verdict)} (a PASS finding never produces a disposition; candidate revisions never produce acceptance)`,
      });
      return undefined;
    }

    const binding = finding.plan_binding;
    if (binding === undefined || binding.binding_stage !== 'accepted') {
      errors.push({
        path: 'finding_disposition.finding.plan_binding',
        message: 'finding_disposition must bind the accepted Plan of its finding (a candidate revision can never produce acceptance — §2.2.2/§2.2.3)',
      });
      return undefined;
    }

    const findingRef = decision.finding_ref;
    if (findingRef !== finding.fact_id) {
      errors.push({
        path: 'finding_disposition.finding_ref',
        message: `finding_ref ${JSON.stringify(findingRef)} must equal the original finding fact_id ${JSON.stringify(finding.fact_id)}`,
      });
      return undefined;
    }

    // Phase 3 — claim carried over verbatim (evidence, never editable).
    const decisionClaim = decision.claimed_route_code;
    if (decisionClaim !== finding.claimed_route_code) {
      errors.push({
        path: 'finding_disposition.claimed_route_code',
        message: `claimed_route_code ${JSON.stringify(decisionClaim)} must equal the finding's claim ${JSON.stringify(finding.claimed_route_code)} (verifier claim is evidence, carried over verbatim)`,
      });
      return undefined;
    }

    // Phase 4 — assemble the durable envelope; the canonical MES validator
    // re-checks every field (no smuggling around the MES closed set).
    const disposition = decision.finding_disposition as MesFindingDisposition;
    const acceptedRoute = (decision.accepted_route_code as MesRouteCode | null) ?? null;
    const resumeTarget = decision.resume_target as MesResumeTarget;
    const dispositionRef = decision.disposition_ref as string;

    // The B3 carrying binding travels with the fact it belongs to (same
    // transaction): present fields only, never an `undefined` key.
    const carryingFields: Record<string, unknown> = {};
    if (disposition !== 'VERIFIER_OVERREACH') {
      for (const field of FINDING_DISPOSITION_CARRYING_FIELDS) {
        const value = decision[field];
        if (value !== undefined) carryingFields[field] = value;
      }
    }

    const envelope = validateMesFactEnvelope({
      schema_version: MES_SCHEMA_VERSION,
      fact_id: dispositionRef.replace(/^mes:disposition:/, 'mes:fact:finding_disposition:'),
      fact_kind: 'finding_disposition',
      created_by: 'brain',
      authority_refs: finding.authority_refs,
      scope: finding.scope,
      // (S32-B-T01 / E2E-59) A slice-scoped disposition carries the real Work
      // identity of its finding verbatim; stage-only findings keep their
      // historical unbound compatibility.
      ...(typeof finding.scope?.slice_id === 'string' && finding.scope.slice_id.length > 0
        ? { work_id: finding.work_id }
        : {}),
      plan_binding: finding.plan_binding,
      git_basis: finding.git_basis,
      disposition_ref: dispositionRef,
      finding_ref: findingRef,
      finding_disposition: disposition,
      claimed_route_code: decisionClaim,
      accepted_route_code: acceptedRoute,
      basis_refs: decision.basis_refs as string[],
      reason: decision.reason as string,
      resume_target: resumeTarget,
      ...carryingFields,
    });

    // Overreach closure is enforced twice: the decision validator already
    // rejected non-null accepted_route_code / non-verifier-lane targets, and
    // the MES validator re-checks the ACCEPTED/OVERREACH fork. This assert is
    // a belt-and-braces guard for the seam contract.
    if (disposition === 'VERIFIER_OVERREACH') {
      if (envelope.accepted_route_code !== null || envelope.resume_target !== 'verifier-lane') {
        errors.push({
          path: 'finding_disposition.accepted_route_code',
          message: 'VERIFIER_OVERREACH must keep accepted_route_code null and resume_target verifier-lane (no automatic producer repair / Replan / HUMAN_REQUIRED)',
        });
        return undefined;
      }
    }

    return envelope;
  }) as MesFactEnvelope;
}

/**
 * Read-side route view of a disposition fact: ONLY accepted_route_code can
 * drive routing; claimed_route_code is evidence and this seam never routes.
 * Returns `null` for VERIFIER_OVERREACH (no automatic route).
 */
export function effectiveRoute(
  disposition: MesFactEnvelope | { readonly accepted_route_code?: MesRouteCode | null },
): MesRouteCode | null {
  const accepted = disposition.accepted_route_code;
  return accepted ?? null;
}
// ---------------------------------------------------------------------------
// S73-A-T01 / PO-S73-A-04 — carrying-target resolvability.
//
// `.agents/contracts/brain/automation/mes.md` (Finding disposition): "绑定缺失或目标不可解析
// 不得判为已 disposition". The carrying target is a `<root-relative path>#<anchor>`
// reference (a Plan obligation / Seam address); it is resolvable exactly
// when the declared tree actually carries that path AND that anchor.
//
// The declared tree is the source finding's own `git_basis.head` — the reality
// the finding was raised against. A disposition whose declared head is not even
// present in the local object store cannot be verified by ANY reader (an
// archived/foreign basis is unverifiable, not "resolvable" and not "invalid"), so
// this helper reports that case distinctly instead of pretending either way; the
// caller decides (the handler fails the write only on a REAL unresolvable
// reference inside a readable tree).
// ---------------------------------------------------------------------------

/** The verdict of one carrying-target resolution attempt. */
export type CarryingTargetResolution =
  | { readonly kind: 'resolved' }
  | { readonly kind: 'unresolvable'; readonly reason: string }
  | { readonly kind: 'unreadable-basis'; readonly reason: string };

function gitText(root: string, args: readonly string[]): { readonly ok: true; readonly text: string } | { readonly ok: false } {
  try {
    const text = execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, text };
  } catch {
    return { ok: false };
  }
}

/**
 * Resolve one carrying target against the tree of `head` in `root`.
 *
 * - `resolved`: the path exists at that commit and carries the anchor;
 * - `unresolvable`: the commit is readable but the path / anchor is not there —
 *   the obligation this finding is carried by does not exist, so the
 *   disposition may not close;
 * - `unreadable-basis`: the commit itself is not in this object store, so no
 *   reader can answer; reported as its own state, never silently folded into
 *   either verdict.
 */
export function resolveCarryingTarget(
  root: string,
  head: string,
  targetRef: string,
): CarryingTargetResolution {
  if (!gitText(root, ['cat-file', '-e', `${head}^{commit}`]).ok) {
    return {
      kind: 'unreadable-basis',
      reason: `the carrying target ${JSON.stringify(targetRef)} names a basis commit ${JSON.stringify(head)} that is not readable in this repository`,
    };
  }
  const hash = targetRef.indexOf('#');
  if (hash <= 0 || hash === targetRef.length - 1) {
    return {
      kind: 'unresolvable',
      reason: `the carrying target ${JSON.stringify(targetRef)} is not a <root-relative path>#<anchor> ref`,
    };
  }
  const pathPart = targetRef.slice(0, hash);
  const anchorPart = targetRef.slice(hash + 1);
  const blob = gitText(root, ['cat-file', '-p', `${head}:${pathPart}`]);
  if (!blob.ok) {
    return {
      kind: 'unresolvable',
      reason: `the carrying target ${JSON.stringify(targetRef)} names ${JSON.stringify(pathPart)}, which does not exist at ${JSON.stringify(head)}`,
    };
  }
  const segments = anchorPart.replace(/^\/+/, '').split('/').filter((segment) => segment.length > 0);
  const id = segments.length === 0 ? anchorPart : segments[segments.length - 1];
  if (!blob.text.includes(`id="${id}"`) && !blob.text.includes(anchorPart)) {
    return {
      kind: 'unresolvable',
      reason: `the carrying target ${JSON.stringify(targetRef)} names the anchor ${JSON.stringify(id)}, which ${JSON.stringify(pathPart)} does not carry at ${JSON.stringify(head)}`,
    };
  }
  return { kind: 'resolved' };
}

// ---------------------------------------------------------------------------
// S96-C-T01 / PO-S96-C-01 — the repair-order authorization facts.
//
// `finding.disposition` is the ONE durable "normal repair authorization": an
// `ACCEPTED` decision whose `resume_target` is `producer` is what enables the
// producer to repair. `tech-spec/contracts.md` §4.4 (and execute.md §2.4)
// require every CV round's conclusion to be MATERIALIZED FIRST and to bind the
// controlled tree the verifier actually observed, so a repair authorization may
// only be written while that round's recorded basis version still describes the
// live controlled tree.
//
// This module owns the FACT-MEMBERSHIP part of that judgement (pure: it reads
// only the durable fact set it is given and never Git / MES / the filesystem);
// the concrete controlled-tree fingerprint is derived by its single owner
// (`mes/semantic-event-cv.ts#deriveControlledBasisVersion`) and compared by the
// handler that has the repository root. No field, fact kind, error code or
// second ordering (timestamp / insertion order / newest-wins) is introduced:
// every refusal below is the existing §7 failure class of the calling event.
// ---------------------------------------------------------------------------

/** Closed refusal vocabulary of the repair-order facts (one per rejected cause). */
export type RepairAuthorizationRefusalCode =
  /** the finding's evidence refs name no durable CV `result` fact */
  | 'round-missing'
  /** the finding's evidence refs name MORE than one durable CV `result` fact */
  | 'round-ambiguous'
  /** the round predates the Runtime-derived basis version (`basis_diff_digest`) */
  | 'round-basis-version-missing'
  /** the round belongs to another Work / generation / scope than the finding */
  | 'round-work-mismatch'
  /** the finding's Work identity resolves to no (or several) durable `work` facts */
  | 'work-missing'
  /** the finding's Work is not the unique current tip of its own Work lineage */
  | 'work-not-current-tip'
  /** the same controlled basis already carries a round with NO finding (a PASS conclusion) */
  | 'same-basis-conclusion-conflict';

/** The materialized round a producer repair authorization is based on. */
export interface RepairAuthorizationRound {
  /** the finding's own (unique) durable Work fact */
  readonly work: MesFactEnvelope;
  /** the durable CV `result` fact of the round that produced the finding */
  readonly round: MesFactEnvelope;
  /** the round's Runtime-derived basis version (the tree the verifier observed) */
  readonly recorded_basis_diff_digest: string;
  /** the lane worktree the round was observed in (root-relative, from the Work) */
  readonly worktree: string;
  /** the recorded execution head the round was observed at */
  readonly head: string;
}

export type RepairAuthorizationResolution =
  | { readonly ok: true; readonly value: RepairAuthorizationRound }
  | { readonly ok: false; readonly code: RepairAuthorizationRefusalCode; readonly detail: string };

function repairOrderRefusal(
  code: RepairAuthorizationRefusalCode,
  detail: string,
): RepairAuthorizationResolution {
  return { ok: false, code, detail };
}

/** The exact accepted-Plan generation of one fact (ref + digest + cycle + verification_result_ref). */
function acceptedGenerationOf(
  fact: MesFactEnvelope,
): {
  readonly planRef: string;
  readonly planDigest: string;
  readonly verificationResultRef: string;
  readonly deliveryCycleId: string | undefined;
} | undefined {
  const binding = isObject(fact.plan_binding) ? (fact.plan_binding as Record<string, unknown>) : undefined;
  if (binding === undefined || binding.binding_stage !== 'accepted') return undefined;
  const planRef = binding.accepted_plan_ref;
  const planDigest = binding.plan_digest;
  const verificationResultRef = binding.verification_result_ref;
  if (typeof planRef !== 'string' || planRef.length === 0) return undefined;
  if (typeof planDigest !== 'string' || planDigest.length === 0) return undefined;
  if (typeof verificationResultRef !== 'string' || verificationResultRef.length === 0) return undefined;
  return {
    planRef,
    planDigest,
    verificationResultRef,
    deliveryCycleId: typeof binding.delivery_cycle_id === 'string' ? binding.delivery_cycle_id : undefined,
  };
}

/** Two facts bind the SAME accepted generation (never Plan digest equality alone). */
function sameAcceptedGeneration(
  left: ReturnType<typeof acceptedGenerationOf>,
  right: ReturnType<typeof acceptedGenerationOf>,
): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.planRef === right.planRef &&
    left.planDigest === right.planDigest &&
    left.verificationResultRef === right.verificationResultRef &&
    left.deliveryCycleId === right.deliveryCycleId
  );
}

/** The durable identity refs of one CV round (either form may be named by a finding). */
function roundRefsOf(fact: MesFactEnvelope): readonly string[] {
  const refs: string[] = [];
  if (typeof fact.result_ref === 'string' && fact.result_ref.length > 0) refs.push(fact.result_ref);
  if (typeof fact.fact_id === 'string' && fact.fact_id.length > 0) refs.push(fact.fact_id);
  return refs;
}

/** Does this durable `finding` name that round? (its OWN evidence link, verbatim) */
function findingNamesRound(fact: MesFactEnvelope, round: MesFactEnvelope): boolean {
  if (fact.fact_kind !== 'finding') return false;
  const refs = roundRefsOf(round);
  const evidence = Array.isArray(fact.finding_evidence_refs) ? fact.finding_evidence_refs : [];
  return evidence.some((ref) => typeof ref === 'string' && refs.includes(ref));
}

/**
 * Resolve the durable round a producer-repair authorization would be based on,
 * and refuse every shape in which that basis is not provably the current one.
 *
 * The caller (the `finding.disposition` handler) owns the LAST step: deriving
 * the live controlled-tree fingerprint through the single CV basis owner and
 * comparing it with `recorded_basis_diff_digest`.
 */
export function resolveRepairAuthorizationRound(input: {
  readonly facts: readonly MesFactEnvelope[];
  readonly finding: MesFactEnvelope;
}): RepairAuthorizationResolution {
  const { facts, finding } = input;
  const workId = finding.work_id;
  if (typeof workId !== 'string' || workId.length === 0) {
    return repairOrderRefusal('work-missing', 'the source finding carries no Work identity');
  }

  // 1) the finding's OWN Work must exist exactly once and be the current tip of
  //    its lineage (a superseded attempt never authorizes a new repair).
  const works = facts.filter((fact) => fact.fact_kind === 'work' && fact.work_id === workId);
  if (works.length !== 1) {
    return repairOrderRefusal(
      'work-missing',
      `Work ${JSON.stringify(workId)} resolves to ${works.length} durable work fact(s) in the current relation`,
    );
  }
  const work = works[0];
  const workScope = isObject(work.scope) ? work.scope : undefined;
  const findingScope = isObject(finding.scope) ? finding.scope : undefined;
  if (
    workScope?.stage_id !== findingScope?.stage_id ||
    workScope?.slice_id !== findingScope?.slice_id
  ) {
    return repairOrderRefusal(
      'work-missing',
      `Work ${JSON.stringify(workId)} is bound to another scope than its finding`,
    );
  }
  const lineageKey = workLineageKeyOf(work);
  if (lineageKey === undefined) {
    return repairOrderRefusal(
      'work-not-current-tip',
      `Work ${JSON.stringify(workId)} is not a cycle-bearing lane Work, so its lineage tip cannot be proven`,
    );
  }
  const tips = resolveWorkLineageTips(facts);
  if (!tips.ok) {
    return repairOrderRefusal('work-not-current-tip', tips.error);
  }
  const lineageTips = tips.tips.filter((tip) => workLineageKeyOf(tip) === lineageKey);
  if (lineageTips.length !== 1 || lineageTips[0].fact_id !== work.fact_id) {
    return repairOrderRefusal(
      'work-not-current-tip',
      `Work ${JSON.stringify(workId)} is not the unique current tip of its Work lineage (${lineageTips
        .map((tip) => JSON.stringify(tip.fact_id))
        .join(', ') || 'no tip'}) — a superseded attempt never authorizes a new repair`,
    );
  }

  // 2) the finding's OWN evidence refs must name exactly ONE durable CV round.
  const evidence = Array.isArray(finding.finding_evidence_refs) ? finding.finding_evidence_refs : [];
  const named = new Map<string, MesFactEnvelope>();
  for (const ref of evidence) {
    if (typeof ref !== 'string' || ref.length === 0) continue;
    for (const fact of facts) {
      if (fact.fact_kind !== 'result') continue;
      if (!roundRefsOf(fact).includes(ref)) continue;
      named.set(fact.fact_id, fact);
    }
  }
  if (named.size === 0) {
    return repairOrderRefusal(
      'round-missing',
      `finding ${JSON.stringify(finding.fact_id)} names no durable CV round (evidence ${JSON.stringify(
        evidence,
      )}) — the conclusion this repair would be based on was never materialized`,
    );
  }
  if (named.size > 1) {
    return repairOrderRefusal(
      'round-ambiguous',
      `finding ${JSON.stringify(finding.fact_id)} names ${named.size} durable CV rounds (${[
        ...named.keys(),
      ].map((id) => JSON.stringify(id)).join(', ')}) — the base round is not uniquely determined`,
    );
  }
  const round = [...named.values()][0];

  // 3) the round must carry the Runtime-derived basis version and belong to the
  //    SAME Work, scope and accepted Plan generation as its finding.
  const recorded = round.basis_diff_digest;
  if (typeof recorded !== 'string' || !/^[0-9a-f]{64}$/.test(recorded)) {
    return repairOrderRefusal(
      'round-basis-version-missing',
      `CV round ${JSON.stringify(round.fact_id)} records no basis version (basis_diff_digest), so the controlled tree it observed cannot be proven — a round that predates the field stays readable but never authorizes a NEW repair`,
    );
  }
  const roundGeneration = acceptedGenerationOf(round);
  const findingGeneration = acceptedGenerationOf(finding);
  if (
    round.work_id !== finding.work_id ||
    (isObject(round.scope) ? round.scope.stage_id : undefined) !== findingScope?.stage_id ||
    (isObject(round.scope) ? round.scope.slice_id : undefined) !== findingScope?.slice_id ||
    roundGeneration === undefined ||
    findingGeneration === undefined ||
    !sameAcceptedGeneration(roundGeneration, findingGeneration) ||
    !sameAcceptedGeneration(acceptedGenerationOf(work), findingGeneration)
  ) {
    return repairOrderRefusal(
      'round-work-mismatch',
      `CV round ${JSON.stringify(round.fact_id)} does not belong to Work ${JSON.stringify(
        workId,
      )} of the same scope and accepted Plan generation as its finding`,
    );
  }
  const workBasis = isObject(work.git_basis) ? (work.git_basis as Record<string, unknown>) : undefined;
  const roundBasis = isObject(round.git_basis) ? (round.git_basis as Record<string, unknown>) : undefined;
  const findingBasis = isObject(finding.git_basis) ? (finding.git_basis as Record<string, unknown>) : undefined;
  const head = workBasis?.head;
  const worktree = workBasis?.worktree;
  if (
    typeof head !== 'string' ||
    head.length === 0 ||
    typeof worktree !== 'string' ||
    worktree.length === 0 ||
    roundBasis?.head !== head ||
    roundBasis?.worktree !== worktree ||
    findingBasis?.head !== head ||
    findingBasis?.worktree !== worktree
  ) {
    return repairOrderRefusal(
      'round-work-mismatch',
      `CV round ${JSON.stringify(round.fact_id)} is not bound to the live execution basis of Work ${JSON.stringify(
        workId,
      )} (head / worktree)`,
    );
  }

  // 4) the SAME controlled basis must not already carry a conflicting
  //    conclusion: a round on the same (Work, generation, basis version) with
  //    NO finding IS a PASS (the CV owner writes FINDINGS/BLOCKED findings in the
  //    same transaction, and refuses to materialize a non-PASS round without
  //    one). Authorizing a repair there would pick a winner between two
  //    conclusions on one basis, which is exactly the multi-meaning case that
  //    fails closed — never resolved by insertion order / timestamps.
  const sameBasis = facts.filter(
    (fact) =>
      fact.fact_kind === 'result' &&
      fact.work_id === workId &&
      (isObject(fact.scope) ? fact.scope.stage_id : undefined) === findingScope?.stage_id &&
      (isObject(fact.scope) ? fact.scope.slice_id : undefined) === findingScope?.slice_id &&
      fact.basis_diff_digest === recorded &&
      sameAcceptedGeneration(acceptedGenerationOf(fact), findingGeneration),
  );
  const passRounds = sameBasis.filter(
    (fact) => !facts.some((candidate) => findingNamesRound(candidate, fact)),
  );
  if (passRounds.length > 0) {
    return repairOrderRefusal(
      'same-basis-conclusion-conflict',
      `the controlled basis ${JSON.stringify(recorded)} already carries ${
        passRounds.length
      } CV round(s) with NO finding (a PASS conclusion): ${passRounds
        .map((fact) => JSON.stringify(fact.fact_id))
        .join(', ')} — a repair authorization never picks a winner between two conclusions on one basis`,
    );
  }

  return {
    ok: true,
    value: {
      work,
      round,
      recorded_basis_diff_digest: recorded,
      worktree,
      head,
    },
  };
}
