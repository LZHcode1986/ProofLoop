/**
 * @proofloop/runtime — Slice-level CV result envelope + verdict gate
 * (S03-D-T01; bounded repair S03-D-CV1-r2).
 *
 * Pure, read-only, fail-closed seam for the Code Verifier's allowed-result
 * envelope (code-verifier-template "允许的结果" + HP-005 + E2E-08 / E2E-20 +
 * STATIC-20 / ADR-005). The canonical schema is intentionally MIXED exactly
 * as the template owns it:
 *
 *   - snake_case (template-owned): execution_mode / stage_id / slice_id /
 *     verification_type / acceptance_refs_checked / failed_acceptance_refs /
 *     invalid_tests / counterexamples / scope_violations /
 *     forbidden_substitutions / regression_failures / claimed_route_code /
 *     failed_criterion / failure_signature / required_recheck_scope /
 *     subtype / reason / invalidation_scope / resume_target;
 *   - template camelCase (must remain EXACTLY these): actionToken / verdict /
 *     summary / planRef / authorityRefs / gitBasis (nested head /
 *     candidateRef / diffRef) / resultRef.
 *
 * All-snake substitutions (plan_ref / authority_refs / git_basis /
 * result_ref / candidate_ref / diff_ref) are NOT canonical — they are
 * unknown keys and fail closed, exactly like any other smuggling attempt.
 *
 *   - `validateCvResult` closed-set-validates a Slice-level CV result:
 *     verdict ∈ {PASS, FINDINGS, BLOCKED} (REVIEW_RESET_REQUIRED is a
 *     lifecycle signal only and is never substituted for a verdict),
 *     verification_type ∈ {initial, recheck}, canonical stage/slice ids,
 *     root-relative planRef, canonical authorityRefs, closed gitBasis {head
 *     40-hex, candidateRef, diffRef}, NORMAL resultRef is an OPTIONAL
 *     non-identity claimant (omitted on the first legal NORMAL submission;
 *     format-checked when present and forbidden under non-NORMAL modes),
 *     non-empty summary, the closed
 *     acceptance list fields, claimed_route_code closed (or null), the
 *     FINDINGS criterion `failed_criterion` (required exactly on FINDINGS) and
 *     the independently optional FINDINGS fields (`failure_signature` /
 *     `required_recheck_scope` — each may be omitted, checked when present).
 *     (previous_failure_signature / repair_diff_basis) are NOT part of the
 *     current closed set: the public shape/construct/validate reject them.
 *     They survive only as a FROZEN historical-replay rule for an already
 *     accepted old receipt (see `validateFrozenLegacyCvResult`); a receipt's
 *     shape selects the rule, never the reverse;
 *   - NON-SUCCESS closure (code-verifier-template: 非成功结果必须包含
 *     claimed_route_code、subtype、reason、invalidation_scope 与
 *     resume_target): verdict FINDINGS/BLOCKED requires a non-null closed
 *     claimed_route_code (CV evidence only), a non-empty subtype, a
 *     non-empty reason, an invalidation_scope ref list and a closed
 *     resume_target ∈ {producer, planner, authority-owner, research,
 *     recovery, verifier-lane} (§2.2.3). On PASS these non-success fields
 *     are out-of-place and fail closed (closed-set, no smuggling);
 *   - `gateCvResult` implements the verdict gate (PO-S03-D-02): ONLY
 *     `PASS` (+ candidate ref durable) → READY_TO_INTEGRATE; PASS without a
 *     durable candidate ref is PASS_PENDING_CANDIDATE_REF (never ready);
 *     FINDINGS / BLOCKED are structured findings/blockers routed back to
 *     Brain (E2E-08). The gate never emits a route code, never claims
 *     CV PASS == INTEGRATED (ADR-005: integration is a separate step) and
 *     never makes a route decision — it closes over a fixed state set only.
 *
 * The CV reads its verification basis only from the dispatch packet target /
 * Authority / Plan / Git facts — MES status is never evidence for a
 * PASS/FINDING (HP-005) and Worker Result refs are only supporting evidence,
 * never primary (code-verifier-template). No MES reasoning, no route, no
 * second state machine (STATIC-20/05/14).
 */
import { SchemaValidationError, CANONICAL_STAGE_ID_RE } from '@proofloop/kernel';
import { isCanonicalAuthorityRef, isCanonicalRootRelativeRef } from '../mes/binding';
// (S93-F-T02 / PO-S93-F-03) The ONE finding-classification set-semantics owner.
import { uniqueAcceptedRouteCode } from '../mes/human-required-oracle';
import { MES_RESUME_TARGETS } from '../mes/types';
import type { MesFactEnvelope, MesResumeTarget } from '../mes/types';
import { MAINTENANCE_LANE_PLAN_REF, MAINTENANCE_LANE_STAGE } from '../mes/maintenance-seam';
import type {
  EnvelopeFieldDeclaration,
  EnvelopePresenceCondition,
} from '../envelope/mechanism';

/** Closed CV verdicts (code-verifier-template; HP-005). */
export const CV_VERDICTS = ['PASS', 'FINDINGS', 'BLOCKED'] as const;
export type CvVerdict = (typeof CV_VERDICTS)[number];


/**
 * Closed CV claimed-route set (code-verifier-template "允许的结果"): the CV
 * evidence never claims Product→Technical `AUTHORITY_GAP` — the downstream
 * legal classification is exactly IMPLEMENTATION_DEFECT | PLAN_GAP |
 * TECHNICAL_UNKNOWN | RUNTIME_BLOCKER | USER_DECISION_REQUIRED |
 * EVIDENCE_GAP (or null on PASS).
 */
export const CV_CLAIMED_ROUTE_CODES = [
  'IMPLEMENTATION_DEFECT',
  'PLAN_GAP',
  'TECHNICAL_UNKNOWN',
  'RUNTIME_BLOCKER',
  'USER_DECISION_REQUIRED',
  'EVIDENCE_GAP',
] as const;
export type CvClaimedRouteCode = (typeof CV_CLAIMED_ROUTE_CODES)[number];

/** Closed verification types (initial full vs bounded recheck). */
export const CV_VERIFICATION_TYPES = ['initial', 'recheck'] as const;
export type CvVerificationType = (typeof CV_VERIFICATION_TYPES)[number];

/** Closed execution modes carried by the CV result envelope. */
export const CV_EXECUTION_MODES = ['NORMAL', 'MES_MAINTENANCE'] as const;
export type CvExecutionMode = (typeof CV_EXECUTION_MODES)[number];

/** Closed nested `gitBasis` declaration (`{head, candidateRef, diffRef}`). */
const CV_GIT_BASIS_DECLARATION: readonly EnvelopeFieldDeclaration[] = [
  { name: 'head', presence: 'required', kind: { kind: 'string' } },
  { name: 'candidateRef', presence: 'required', kind: { kind: 'string' } },
  { name: 'diffRef', presence: 'required', kind: { kind: 'string' } },
];

/** Closed nested `maintenanceBinding` declaration (camelCase canonical tuple). */
const CV_MAINTENANCE_BINDING_DECLARATION: readonly EnvelopeFieldDeclaration[] = [
  { name: 'frozenSnapshotRef', presence: 'required', kind: { kind: 'string' } },
  { name: 'frozenSnapshotSha256', presence: 'required', kind: { kind: 'string' } },
  {
    name: 'frozenFactCount',
    presence: 'required',
    kind: {
      kind: 'check',
      check: (value) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? null : 'Expected a positive integer'),
    },
  },
  { name: 'forensicRef', presence: 'required', kind: { kind: 'string' } },
  { name: 'forensicSha256', presence: 'required', kind: { kind: 'string' } },
  { name: 'auditRef', presence: 'required', kind: { kind: 'string' } },
  { name: 'auditSha256', presence: 'required', kind: { kind: 'string' } },
];

/** Non-success closure fields: required exactly on FINDINGS/BLOCKED, forbidden on PASS. */
const CV_NON_SUCCESS_PRESENCE: EnvelopePresenceCondition = (received) =>
  received.verdict === 'FINDINGS' || received.verdict === 'BLOCKED' ? 'required' : 'forbidden';

/** `failed_criterion`: REQUIRED exactly on a FINDINGS verdict, forbidden otherwise. */
const CV_FINDINGS_PRESENCE: EnvelopePresenceCondition = (received) =>
  received.verdict === 'FINDINGS' ? 'required' : 'forbidden';

/**
 * INDEPENDENTLY OPTIONAL FINDINGS fields (`failure_signature` /
 * `required_recheck_scope`; contracts §4.4「CV 回执字段」): each may be omitted
 * on a FINDINGS verdict — absence is legal — while any presence under another
 * verdict stays forbidden. A present value is still checked by the same value
 * rules in `validateCvResultAgainst`.
 */
const CV_FINDINGS_OPTIONAL_PRESENCE: EnvelopePresenceCondition = (received) =>
  received.verdict === 'FINDINGS' ? 'optional' : 'forbidden';

/**
 * FROZEN historical-replay rule (tech-spec/contracts.md §4.4「已接纳 CV 回执的
 * 重放兼容」): the two retired recheck fields, validated exactly as the
 * pre-patch owner did — required exactly on `verification_type === "recheck"`,
 * forbidden otherwise, non-empty control-free strings. They are NOT part of
 * the current public declaration below; only a receipt that ALREADY carries
 * one of them is validated by this frozen rule (`validateCvResultReceipt`), so
 * the shape selects the rule and a new submission can never re-introduce them.
 */
const CV_FROZEN_LEGACY_RECHECK_FIELDS = ['previous_failure_signature', 'repair_diff_basis'] as const;
const CV_FROZEN_LEGACY_KEYS: ReadonlySet<string> = new Set(CV_FROZEN_LEGACY_RECHECK_FIELDS);
const CV_FROZEN_RECHECK_PRESENCE: EnvelopePresenceCondition = (received) =>
  received.verification_type === 'recheck' ? 'required' : 'forbidden';

/** Does this raw receipt carry either removed key (the frozen legacy shape)? */
export function hasFrozenLegacyCvReceiptShape(value: unknown): boolean {
  return (
    isObject(value) &&
    Object.keys(value).some((field) => CV_FROZEN_LEGACY_KEYS.has(field))
  );
}

/** `resultRef`: optional claimant under NORMAL, forbidden under MES_MAINTENANCE. */
const CV_RESULT_REF_PRESENCE: EnvelopePresenceCondition = (received) =>
  received.execution_mode === 'MES_MAINTENANCE' ? 'forbidden' : 'optional';

/** `maintenanceBinding`: required exactly under MES_MAINTENANCE, forbidden under NORMAL. */
const CV_MAINTENANCE_BINDING_PRESENCE: EnvelopePresenceCondition = (received) =>
  received.execution_mode === 'MES_MAINTENANCE' ? 'required' : 'forbidden';

/**
 * Canonical closed CV Result field DECLARATION (code-verifier-template
 * 「允许的结果」; intentionally mixed snake/camel): field name + requiredness +
 * enum value set in ONE declarative source. This validator consumes the SAME
 * declaration as its closed field set and conditional presence rules, and the
 * envelope registry links this exact object (S15-J-T01 / PO-S15-J-01 /
 * S57-A-T01) — no second hand-maintained field list.
 */
export const CV_RESULT_DECLARATIONS: readonly EnvelopeFieldDeclaration[] = [
  { name: 'execution_mode', presence: 'required', kind: { kind: 'enum', values: CV_EXECUTION_MODES } },
  { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
  { name: 'verdict', presence: 'required', kind: { kind: 'enum', values: CV_VERDICTS } },
  { name: 'stage_id', presence: 'required', kind: { kind: 'string' } },
  { name: 'slice_id', presence: 'required', kind: { kind: 'string' } },
  { name: 'verification_type', presence: 'required', kind: { kind: 'enum', values: CV_VERIFICATION_TYPES } },
  { name: 'planRef', presence: 'required', kind: { kind: 'string' } },
  { name: 'authorityRefs', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'gitBasis', presence: 'required', kind: { kind: 'object', fields: CV_GIT_BASIS_DECLARATION } },
  { name: 'resultRef', presence: CV_RESULT_REF_PRESENCE, kind: { kind: 'string' } },
  {
    name: 'maintenanceBinding',
    presence: CV_MAINTENANCE_BINDING_PRESENCE,
    kind: { kind: 'object', fields: CV_MAINTENANCE_BINDING_DECLARATION },
  },
  { name: 'summary', presence: 'required', kind: { kind: 'string' } },
  { name: 'acceptance_refs_checked', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'failed_acceptance_refs', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'invalid_tests', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'counterexamples', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'scope_violations', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'forbidden_substitutions', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'regression_failures', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  // `null` is the legal PASS value; a non-success verdict requires a closed code.
  { name: 'claimed_route_code', presence: 'required', kind: { kind: 'enum', values: CV_CLAIMED_ROUTE_CODES } },
  { name: 'failed_criterion', presence: CV_FINDINGS_PRESENCE, kind: { kind: 'string' } },
  { name: 'failure_signature', presence: CV_FINDINGS_OPTIONAL_PRESENCE, kind: { kind: 'string' } },
  { name: 'required_recheck_scope', presence: CV_FINDINGS_OPTIONAL_PRESENCE, kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'subtype', presence: CV_NON_SUCCESS_PRESENCE, kind: { kind: 'string' } },
  { name: 'reason', presence: CV_NON_SUCCESS_PRESENCE, kind: { kind: 'string' } },
  { name: 'invalidation_scope', presence: CV_NON_SUCCESS_PRESENCE, kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'resume_target', presence: CV_NON_SUCCESS_PRESENCE, kind: { kind: 'enum', values: MES_RESUME_TARGETS } },
];

/** Canonical closed CV Result field-name set (derived from the declaration). */
export const CV_RESULT_FIELDS: readonly string[] = CV_RESULT_DECLARATIONS.map((field) => field.name);

/** CV Result fields whose presence is unconditionally `required` (derived). */
export const CV_RESULT_REQUIRED_FIELDS: readonly string[] = CV_RESULT_DECLARATIONS
  .filter((field) => field.presence === 'required')
  .map((field) => field.name);
/**
 * Lifecycle signal requesting a fresh full initial — NOT a verdict. It can
 * never be substituted for PASS / FINDINGS / BLOCKED inside the result
 * envelope (code-verifier-template: "REVIEW_RESET_REQUIRED 只用于要求 fresh
 * full initial 的 lifecycle 信号，不是可替代 PASS 的结果").
 */
export const CV_REVIEW_RESET_SIGNAL = 'REVIEW_RESET_REQUIRED' as const;



/**
 * Closed MES_MAINTENANCE binding carried by a CV result (code-verifier
 * template, camelCase canonical fields). Omitted for NORMAL /
 * Omitted for NORMAL; required under MES_MAINTENANCE.
 */
export interface CvMaintenanceBinding {
  readonly frozenSnapshotRef: string;
  readonly frozenSnapshotSha256: string;
  readonly frozenFactCount: number;
  readonly forensicRef: string;
  readonly forensicSha256: string;
  readonly auditRef: string;
  readonly auditSha256: string;
}
/** Closed Git basis of the verified candidate (packet basis, not MES status). */
export interface CvGitBasis {
  readonly head: string;
  readonly candidateRef: string;
  readonly diffRef: string;
}

/**
 * Closed Slice-level CV result envelope (code-verifier-template "允许的结果").
 * Canonical schema is intentionally mixed: snake_case fields below + template
 * camelCase fields (actionToken / verdict / summary / planRef / authorityRefs
 * / gitBasis / resultRef). All-snake or all-camel substitutes are unknown
 * keys and fail closed.
 */
export interface CvResultEnvelope {
  readonly execution_mode: CvExecutionMode;
  readonly actionToken: string;
  readonly verdict: CvVerdict;
  readonly stage_id: string;
  readonly slice_id: string;
  readonly verification_type: CvVerificationType;
  readonly planRef: string;
  readonly authorityRefs: string[];
  readonly gitBasis: CvGitBasis;
  /** NORMAL: OPTIONAL non-identity claimant — omitted on the first legal NORMAL
   * submission (the durable result_ref is materializer-derived, never
   * predicted/faked); a present ref is format-checked but never consumed for
   * the durable identity nor the payload digest (the digest definition stays
   * byte-identical to the pre-patch owner, preserving old-to-new replay).
   * Maintenance: omitted. */
  readonly resultRef?: string;
  /** MES_MAINTENANCE only; omitted for NORMAL. */
  readonly maintenanceBinding?: CvMaintenanceBinding;
  readonly summary: string;
  readonly acceptance_refs_checked: string[];
  readonly failed_acceptance_refs: string[];
  readonly invalid_tests: string[];
  readonly counterexamples: string[];
  readonly scope_violations: string[];
  readonly forbidden_substitutions: string[];
  readonly regression_failures: string[];
  readonly claimed_route_code: CvClaimedRouteCode | null;
  /** FINDINGS-only: REQUIRED exactly when verdict === FINDINGS. */
  readonly failed_criterion?: string;
  /** FINDINGS-only, independently OPTIONAL: value-checked only when present. */
  readonly failure_signature?: string;
  readonly required_recheck_scope?: string[];
  /**
   * HISTORICAL REPLAY ONLY (not part of the current public declaration):
   * present only on a frozen legacy receipt validated by
   * `validateFrozenLegacyCvResult`; the current shape/construct/validate
   * reject either key. Their values enter the original payload digest
   * comparison byte for byte when an already-accepted old receipt replays.
   */
  readonly previous_failure_signature?: string;
  readonly repair_diff_basis?: string;
  /** Non-success only (required exactly when verdict is FINDINGS/BLOCKED). */
  readonly subtype?: string;
  readonly reason?: string;
  readonly invalidation_scope?: string[];
  readonly resume_target?: MesResumeTarget;
}

/** Closed gate state set — never a route code, never INTEGRATED itself. */
export type CvGateState =
  | 'READY_TO_INTEGRATE'
  | 'PASS_PENDING_CANDIDATE_REF'
  | 'FINDINGS'
  | 'BLOCKED';

/**
 * Executable gate-state mapping — the single source for the closed gate-state
 * set: every closed verdict maps to the gate state(s) `gateCvResult` can
 * produce for it. A non-PASS verdict is returned through its mapping entry;
 * PASS splits on candidate-ref durability. `CV_GATE_STATES` is DERIVED from
 * this mapping and `gateCvResult` executes it, so the exported description and
 * the gate are single-source (S15-K-T01 / PO-S15-K-01).
 */
const CV_GATE_STATE_MAP = {
  PASS: ['READY_TO_INTEGRATE', 'PASS_PENDING_CANDIDATE_REF'],
  FINDINGS: ['FINDINGS'],
  BLOCKED: ['BLOCKED'],
} as const satisfies Record<CvVerdict, readonly CvGateState[]>;

/**
 * Closed gate state set — never a route code, never INTEGRATED itself.
 *
 * DERIVED from the executable gate-state mapping (`CV_GATE_STATE_MAP`) that
 * `gateCvResult` itself executes: the non-PASS states come from the mapping's
 * verdict entries and the two PASS states from its PASS entry — never a copied
 * literal gate-state list.
 */
export const CV_GATE_STATES: readonly CvGateState[] = Object.values(CV_GATE_STATE_MAP).flat();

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

function expectNonEmptyString(
  value: unknown,
  path: string,
  errors: FieldError[],
  label: string,
): string | undefined {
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

/** Canonical Git ref name: no whitespace/control, no backslash, no `..`, no leading `/`. */
function isCanonicalGitRef(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (hasControlCharacter(value) || /\s/.test(value)) return false;
  if (value.includes('\\') || value.includes('..') || value.startsWith('/')) return false;
  return true;
}

/** Canonical stage scope for a Slice-level CV result. */
function expectStageAndSlice(
  value: unknown,
  path: string,
  errors: FieldError[],
): void {
  if (typeof value !== 'string' || !CANONICAL_STAGE_ID_RE.test(value)) {
    errors.push({ path, message: 'Expected a canonical Stage ID matching /^S\\d+$/, e.g. S03' });
  }
}

const CV_RESULT_KNOWN_FIELDS = new Set(CV_RESULT_FIELDS);
/** Known-set used ONLY by the frozen historical-replay rule (current closed set + the two retired keys). */
const CV_RESULT_KNOWN_FIELDS_WITH_FROZEN_LEGACY = new Set([...CV_RESULT_FIELDS, ...CV_FROZEN_LEGACY_RECHECK_FIELDS]);

const GIT_BASIS_KNOWN_FIELDS = new Set(CV_GIT_BASIS_DECLARATION.map((field) => field.name));

function validateGitBasisInto(
  value: unknown,
  path: string,
  errors: FieldError[],
): CvGitBasis | undefined {
  const obj = isObject(value) ? value : undefined;
  if (!obj) {
    errors.push({ path, message: 'gitBasis must be an object with head / candidateRef / diffRef' });
    return undefined;
  }
  checkUnknownFields(obj, GIT_BASIS_KNOWN_FIELDS, path, errors);
  const head = obj.head;
  if (typeof head !== 'string' || !/^[0-9a-f]{40}$/.test(head)) {
    errors.push({ path: `${path}.head`, message: 'head must be a 40-char lowercase hex commit SHA' });
  }
  const candidateRef = obj.candidateRef;
  if (!isCanonicalGitRef(candidateRef)) {
    errors.push({
      path: `${path}.candidateRef`,
      message: 'candidateRef must be a canonical Git ref (no whitespace/control, no .., no leading /, no backslash)',
    });
  }
  const diffRef = obj.diffRef;
  if (typeof diffRef !== 'string' || hasControlCharacter(diffRef) || !isCanonicalRootRelativeRef(diffRef)) {
    errors.push({
      path: `${path}.diffRef`,
      message: 'diffRef must be a canonical root-relative path (no traversal / absolute / backslash / empty segment)',
    });
  }
  return { head: head as string, candidateRef: candidateRef as string, diffRef: diffRef as string };
}

/** A ref-list field: array of non-empty strings without control characters. */
function validateRefListInto(
  value: unknown,
  path: string,
  errors: FieldError[],
): void {
  if (!Array.isArray(value)) {
    errors.push({ path, message: 'Expected an array of ref strings' });
    return;
  }
  value.forEach((entry, i) => {
    if (typeof entry !== 'string' || entry.length === 0 || hasControlCharacter(entry)) {
      errors.push({ path: `${path}[${i}]`, message: 'Expected a non-empty ref string without control characters' });
    }
  });
}

/** Closed maintenance binding fields on a CV result (camelCase). */
const CV_MAINTENANCE_BINDING_FIELDS = new Set(
  CV_MAINTENANCE_BINDING_DECLARATION.map((field) => field.name),
);

/** Closed-shape validation of the CV result maintenanceBinding (schema-only). */
function validateCvMaintenanceBindingInto(
  value: unknown,
  path: string,
  errors: FieldError[],
): void {
  const binding = isObject(value) ? value : undefined;
  if (!binding) {
    errors.push({ path, message: 'maintenanceBinding must be an object with the frozen/forensic/audit tuple' });
    return;
  }
  checkUnknownFields(binding, CV_MAINTENANCE_BINDING_FIELDS, path, errors);
  for (const refField of ['frozenSnapshotRef', 'forensicRef', 'auditRef'] as const) {
    const ref = binding[refField];
    if (typeof ref !== 'string' || !isCanonicalRootRelativeRef(ref)) {
      errors.push({ path: `${path}.${refField}`, message: 'Expected a canonical root-relative ref' });
    }
  }
  for (const digestField of ['frozenSnapshotSha256', 'forensicSha256', 'auditSha256'] as const) {
    const digest = binding[digestField];
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
      errors.push({ path: `${path}.${digestField}`, message: 'Expected a 64-char lowercase hex sha256' });
    }
  }
  const count = binding.frozenFactCount;
  if (typeof count !== 'number' || !Number.isInteger(count) || count <= 0) {
    errors.push({ path: `${path}.frozenFactCount`, message: 'Expected a positive integer' });
  }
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
 * Fail-closed closed-set validation of a Slice-level CV result envelope
 * (code-verifier-template "允许的结果"; intentionally mixed canonical schema).
 *
 * @returns the validated, typed envelope.
 * @throws {SchemaValidationError} on any violation.
 */
export function validateCvResult(value: unknown): CvResultEnvelope {
  return validateCvResultAgainst(value, false);
}

/**
 * The FROZEN pre-patch rules, selected by a receipt's own shape (either removed
 * key present). The only difference from the current rule is the two legacy
 * recheck fields: their closed-set membership and the old recheck-only
 * presence/value constraints. Everything else is the same schema/semantics, so
 * the receipt shape selects the rule and never relaxes another field.
 */
export function validateFrozenLegacyCvResult(value: unknown): CvResultEnvelope {
  return validateCvResultAgainst(value, true);
}

/**
 * The ONE receipt-shape selector used by the receive side and the per-PO
 * closure: a receipt carrying either removed key is validated by the frozen
 * legacy rule; otherwise the current public closed set decides. The shape
 * never widens the current schema (a new submission with a removed key is
 * still rejected by the public `construct`/`validate`).
 */
export function validateCvResultReceipt(value: unknown): CvResultEnvelope {
  return hasFrozenLegacyCvReceiptShape(value) ? validateFrozenLegacyCvResult(value) : validateCvResult(value);
}

function validateCvResultAgainst(value: unknown, frozenLegacy: boolean): CvResultEnvelope {
  return collectErrors('CvResultEnvelope', (errors) => {
    const obj = isObject(value) ? value : undefined;
    if (!obj) {
      errors.push({ path: 'cv_result', message: 'Expected a CV result object' });
      return undefined;
    }
    checkUnknownFields(
      obj,
      frozenLegacy ? CV_RESULT_KNOWN_FIELDS_WITH_FROZEN_LEGACY : CV_RESULT_KNOWN_FIELDS,
      'cv_result',
      errors,
    );

    const executionMode = obj.execution_mode;
    if (
      typeof executionMode !== 'string' ||
      !(CV_EXECUTION_MODES as readonly string[]).includes(executionMode)
    ) {
      errors.push({
        path: 'cv_result.execution_mode',
        message: `Expected one of: ${CV_EXECUTION_MODES.map((m) => JSON.stringify(m)).join(', ')}`,
      });
    }

    observeStringNoControl(obj.actionToken, 'cv_result.actionToken', errors, 'actionToken');

    const verdict = obj.verdict;
    if (typeof verdict !== 'string' || !(CV_VERDICTS as readonly string[]).includes(verdict)) {
      if (verdict === CV_REVIEW_RESET_SIGNAL) {
        errors.push({
          path: 'cv_result.verdict',
          message:
            'REVIEW_RESET_REQUIRED is a lifecycle signal requesting a fresh full initial, never a verdict inside the result envelope (it cannot substitute PASS/FINDINGS/BLOCKED)',
        });
      } else {
        errors.push({
          path: 'cv_result.verdict',
          message: `Expected one of: ${CV_VERDICTS.map((v) => JSON.stringify(v)).join(', ')}`,
        });
      }
    }

    const stageId = obj.stage_id;
    expectStageAndSlice(stageId, 'cv_result.stage_id', errors);
    const sliceId = obj.slice_id;
    if (typeof sliceId !== 'string' || !/^S\d+-[A-Z]+(?:-[A-Z]+)?$/.test(sliceId)) {
      errors.push({ path: 'cv_result.slice_id', message: 'Expected a canonical Slice ID shape like S03-D' });
    } else if (typeof stageId === 'string' && CANONICAL_STAGE_ID_RE.test(stageId)) {
      // (S03-STAGE-REVIEW-F001) Stage/slice closure: the Slice's stage prefix
      // must EXACTLY equal the result's stage_id — a CV result declaring
      // stage_id S03 together with slice_id S04-F is a cross-stage smuggling
      // attempt and fails closed, never silently narrowed.
      const sliceStagePrefix = sliceId.slice(0, sliceId.indexOf('-'));
      if (sliceStagePrefix !== stageId) {
        errors.push({
          path: 'cv_result.slice_id',
          message: `Slice ID ${JSON.stringify(sliceId)} stage prefix ${JSON.stringify(sliceStagePrefix)} must equal the CV result stage_id ${JSON.stringify(stageId)} (cross-stage slice failed closed)`,
        });
      }
    }

    const verificationType = obj.verification_type;
    if (
      typeof verificationType !== 'string' ||
      !(CV_VERIFICATION_TYPES as readonly string[]).includes(verificationType)
    ) {
      errors.push({
        path: 'cv_result.verification_type',
        message: `Expected one of: ${CV_VERIFICATION_TYPES.map((t) => JSON.stringify(t)).join(', ')}`,
      });
    }

    const planRef = obj.planRef;
    if (executionMode === 'MES_MAINTENANCE') {
      if (typeof stageId === 'string' && stageId !== MAINTENANCE_LANE_STAGE) {
        errors.push({
          path: 'cv_result.stage_id',
          message: `MES_MAINTENANCE CV results must carry stage_id EXACTLY ${MAINTENANCE_LANE_STAGE} — the maintenance lane is ${MAINTENANCE_LANE_STAGE}-scoped (no lane widening)`,
        });
      }
      if (typeof planRef === 'string' && planRef !== MAINTENANCE_LANE_PLAN_REF) {
        errors.push({
          path: 'cv_result.planRef',
          message: `MES_MAINTENANCE planRef must EXACTLY equal the recovery candidate ${MAINTENANCE_LANE_PLAN_REF} (stale candidate / accepted Plan substitution fails closed)`,
        });
      }
    }
    if (typeof planRef !== 'string' || !isCanonicalRootRelativeRef(planRef)) {
      errors.push({
        path: 'cv_result.planRef',
        message: 'planRef must be a canonical root-relative Plan ref (no absolute path, no .., no backslash, no empty segment)',
      });
    }

    const authorityRefs = obj.authorityRefs;
    if (!Array.isArray(authorityRefs) || authorityRefs.length === 0) {
      errors.push({ path: 'cv_result.authorityRefs', message: 'Expected a non-empty array of canonical authority refs' });
    } else {
      authorityRefs.forEach((ref, i) => {
        if (!isCanonicalAuthorityRef(ref)) {
          errors.push({
            path: `cv_result.authorityRefs[${i}]`,
            message: 'Expected canonical authority ref "<root-relative-path>#<section/entity>"',
          });
        }
      });
    }

    validateGitBasisInto(obj.gitBasis, 'cv_result.gitBasis', errors);

    const resultRef = obj.resultRef;
    // NORMAL resultRef is an OPTIONAL non-identity claimant: the first legal
    // NORMAL submission OMITS it — the durable result_ref is materializer-
    // derived from the replay tuple only after acceptance, so requiring it
    // here would force the CV to predict/fake an identity that does not exist
    // yet. When present it must still be a canonical root-relative ref, but it
    // is never consumed for the durable identity nor the payload digest (the
    // digest definition is unchanged from the pre-patch owner, so old
    // submissions carrying resultRef replay byte-identically against
    // unmodified snapshots; different-semantic-payload conflicts keep
    // holding). Non-NORMAL (MES_MAINTENANCE) must omit it entirely (omit-ref
    // discipline).
    if (CV_RESULT_REF_PRESENCE(obj) === 'optional') {
      if (
        resultRef !== undefined &&
        (typeof resultRef !== 'string' || !isCanonicalRootRelativeRef(resultRef))
      ) {
        errors.push({
          path: 'cv_result.resultRef',
          message: 'resultRef must be omitted on the first NORMAL submission or be a canonical root-relative ref when present (the durable result_ref is materializer-derived, never caller-supplied)',
        });
      }
    } else if (resultRef !== undefined) {
      errors.push({
        path: 'cv_result.resultRef',
        message: 'Non-NORMAL CV results (MES_MAINTENANCE) must omit resultRef (Git-bound Link evidence only)',
      });
    }
    // maintenanceBinding: REQUIRED exactly under MES_MAINTENANCE; forbidden
    // under NORMAL (no second schema, no smuggling).
    const maintenancePresence = CV_MAINTENANCE_BINDING_PRESENCE(obj);
    if (maintenancePresence === 'required' && obj.maintenanceBinding === undefined) {
      errors.push({
        path: 'cv_result.maintenanceBinding',
        message: 'MES_MAINTENANCE CV results require a maintenanceBinding (frozen/forensic/audit exact tuple)',
      });
    } else if (maintenancePresence === 'forbidden' && obj.maintenanceBinding !== undefined) {
      errors.push({
        path: 'cv_result.maintenanceBinding',
        message: 'maintenanceBinding is only valid under MES_MAINTENANCE',
      });
    } else if (obj.maintenanceBinding !== undefined) {
      validateCvMaintenanceBindingInto(obj.maintenanceBinding, 'cv_result.maintenanceBinding', errors);
    }

    observeStringNoControl(obj.summary, 'cv_result.summary', errors, 'summary');

    validateRefListInto(obj.acceptance_refs_checked, 'cv_result.acceptance_refs_checked', errors);
    validateRefListInto(obj.invalid_tests, 'cv_result.invalid_tests', errors);
    validateRefListInto(obj.counterexamples, 'cv_result.counterexamples', errors);
    validateRefListInto(obj.scope_violations, 'cv_result.scope_violations', errors);
    validateRefListInto(obj.forbidden_substitutions, 'cv_result.forbidden_substitutions', errors);
    validateRefListInto(obj.regression_failures, 'cv_result.regression_failures', errors);

    // failed_acceptance_refs is a referential subset closure: a failed
    // acceptance ref must have been part of the checked set (a forged failure
    // outside the checked refs fails closed).
    validateRefListInto(obj.failed_acceptance_refs, 'cv_result.failed_acceptance_refs', errors);
    if (Array.isArray(obj.acceptance_refs_checked) && Array.isArray(obj.failed_acceptance_refs)) {
      const checked = new Set(obj.acceptance_refs_checked);
      (obj.failed_acceptance_refs as unknown[]).forEach((ref, i) => {
        if (typeof ref === 'string' && !checked.has(ref)) {
          errors.push({
            path: `cv_result.failed_acceptance_refs[${i}]`,
            message: `failed acceptance ref ${JSON.stringify(ref)} is not part of acceptance_refs_checked (referential closure)`,
          });
        }
      });
    }

    // Non-success closure (code-verifier-template): claimed_route_code is
    // REQUIRED non-null on FINDINGS/BLOCKED (CV evidence only); subtype,
    // reason, invalidation_scope and resume_target are REQUIRED on
    // FINDINGS/BLOCKED and OUT-OF-PLACE on PASS (no smuggling).
    const isNonSuccess = verdict === 'FINDINGS' || verdict === 'BLOCKED';
    const claimed = obj.claimed_route_code;
    if (isNonSuccess) {
      if (typeof claimed !== 'string' || !(CV_CLAIMED_ROUTE_CODES as readonly string[]).includes(claimed)) {
        errors.push({
          path: 'cv_result.claimed_route_code',
          message: `non-success results require a closed claimed_route_code (CV evidence only): one of ${CV_CLAIMED_ROUTE_CODES.map((c) => JSON.stringify(c)).join(', ')}`,
        });
      }
    } else if (claimed !== null && (typeof claimed !== 'string' || !(CV_CLAIMED_ROUTE_CODES as readonly string[]).includes(claimed))) {
      errors.push({
        path: 'cv_result.claimed_route_code',
        message: `claimed_route_code must be null or one of: ${CV_CLAIMED_ROUTE_CODES.map((c) => JSON.stringify(c)).join(', ')}`,
      });
    }

    const nonSuccessFields = ['subtype', 'reason', 'invalidation_scope', 'resume_target'] as const;
    for (const field of nonSuccessFields) {
      const present = obj[field] !== undefined;
      if (CV_NON_SUCCESS_PRESENCE(obj) === 'required' && !present) {
        errors.push({ path: `cv_result.${field}`, message: `${field} is REQUIRED on a non-success verdict (FINDINGS/BLOCKED structured blocker closure)` });
      } else if (CV_NON_SUCCESS_PRESENCE(obj) === 'forbidden' && present) {
        errors.push({ path: `cv_result.${field}`, message: `${field} is only valid on a non-success verdict (FINDINGS/BLOCKED)` });
      }
    }
    if (isNonSuccess) {
      observeStringNoControl(obj.subtype, 'cv_result.subtype', errors, 'subtype');
      observeStringNoControl(obj.reason, 'cv_result.reason', errors, 'reason');
      validateRefListInto(obj.invalidation_scope, 'cv_result.invalidation_scope', errors);
      const resumeTarget = obj.resume_target;
      if (typeof resumeTarget !== 'string' || !(MES_RESUME_TARGETS as readonly string[]).includes(resumeTarget)) {
        errors.push({
          path: 'cv_result.resume_target',
          message: `Expected one of: ${MES_RESUME_TARGETS.map((t) => JSON.stringify(t)).join(', ')}`,
        });
      }
    }

    // FINDINGS fields: `failed_criterion` is REQUIRED exactly when
    // verdict === FINDINGS; `failure_signature` / `required_recheck_scope` may
    // be omitted INDEPENDENTLY on FINDINGS (contracts §4.4「CV 回执字段」) and
    // are value-checked only when present. Any presence under another verdict
    // fails closed (closed set, no smuggling).
    const isFindings = verdict === 'FINDINGS';
    const findingsFields: ReadonlyArray<readonly [string, EnvelopePresenceCondition]> = [
      ['failed_criterion', CV_FINDINGS_PRESENCE],
      ['failure_signature', CV_FINDINGS_OPTIONAL_PRESENCE],
      ['required_recheck_scope', CV_FINDINGS_OPTIONAL_PRESENCE],
    ];
    for (const [field, presenceOf] of findingsFields) {
      const present = obj[field] !== undefined;
      const presence = presenceOf(obj);
      if (presence === 'required' && !present) {
        errors.push({ path: `cv_result.${field}`, message: `${field} is REQUIRED on a FINDINGS verdict (the failed criterion names the refuted obligation)` });
      } else if (presence === 'forbidden' && present) {
        errors.push({ path: `cv_result.${field}`, message: `${field} is only valid on a FINDINGS verdict` });
      }
    }
    if (isFindings) {
      observeStringNoControl(obj.failed_criterion, 'cv_result.failed_criterion', errors, 'failed_criterion');
      if (obj.failure_signature !== undefined) {
        observeStringNoControl(obj.failure_signature, 'cv_result.failure_signature', errors, 'failure_signature');
      }
      const recheckScope = obj.required_recheck_scope;
      if (recheckScope !== undefined) {
        if (!Array.isArray(recheckScope) || recheckScope.length === 0) {
          errors.push({ path: 'cv_result.required_recheck_scope', message: 'required_recheck_scope must be a non-empty array of bounded recheck refs' });
        } else {
          validateRefListInto(recheckScope, 'cv_result.required_recheck_scope', errors);
        }
      }
    }

    // FROZEN historical-replay rule (removed keys only): selected by the
    // receipt's own shape, never by a new submission. The old rule requires
    // BOTH keys exactly on `verification_type === "recheck"`, forbids them
    // otherwise, and applies the original non-empty/control-free value rule.
    if (frozenLegacy) {
      for (const field of CV_FROZEN_LEGACY_RECHECK_FIELDS) {
        const present = obj[field] !== undefined;
        if (CV_FROZEN_RECHECK_PRESENCE(obj) === 'required' && !present) {
          errors.push({ path: `cv_result.${field}`, message: `${field} is REQUIRED on a recheck (frozen historical rule)` });
        } else if (CV_FROZEN_RECHECK_PRESENCE(obj) === 'forbidden' && present) {
          errors.push({ path: `cv_result.${field}`, message: `${field} is only valid on a recheck (verification_type === "recheck")` });
        }
      }
      if (verificationType === 'recheck') {
        observeStringNoControl(obj.previous_failure_signature, 'cv_result.previous_failure_signature', errors, 'previous_failure_signature');
        observeStringNoControl(obj.repair_diff_basis, 'cv_result.repair_diff_basis', errors, 'repair_diff_basis');
      }
    }

    // PASS requires no concrete counterexample (code-verifier-template: PASS =
    // no counterexample after refutation completes).
    if (verdict === 'PASS' && Array.isArray(obj.counterexamples) && obj.counterexamples.length > 0) {
      errors.push({
        path: 'cv_result.counterexamples',
        message: 'PASS verdict is inconsistent with concrete counterexamples (PASS requires refutation completed with no counterexample)',
      });
    }

    return obj as unknown as CvResultEnvelope;
  }) as CvResultEnvelope;
}

/**
 * Verdict gate (PO-S03-D-02 / E2E-08 / ADR-005).
 *
 * Only `PASS` **with a durable candidate ref** closes READY_TO_INTEGRATE.
 * PASS without a durable candidate ref is PASS_PENDING_CANDIDATE_REF (the
 * CV verdict is not the integration trigger — the candidate ref durability
 * is a separate Git fact). FINDINGS / BLOCKED are structured findings or
 * blockers routed back to Brain; the gate never chooses a route code, never
 * claims CV PASS == INTEGRATED and never decides the owner of a repair.
 *
 * @param candidateRefDurable whether the candidate Git ref is durable
 *   (a Git fact, not MES status — HP-005).
 */
export function gateCvResult(
  result: CvResultEnvelope,
  opts: { readonly candidateRefDurable: boolean },
): { readonly state: CvGateState } {
  if (result.verdict !== 'PASS') {
    return { state: CV_GATE_STATE_MAP[result.verdict][0] };
  }
  return {
    state: opts.candidateRefDurable
      ? CV_GATE_STATE_MAP.PASS[0]
      : CV_GATE_STATE_MAP.PASS[1],
  };
}

/** Convenience closed-predicate view of the gate. */
export function isReadyToIntegrate(
  result: CvResultEnvelope,
  opts: { readonly candidateRefDurable: boolean },
): boolean {
  return gateCvResult(result, opts).state === 'READY_TO_INTEGRATE';
}
// ---------------------------------------------------------------------------
// Durable CV basis reading (S21-D-T02 / PO-S21-D-05 / PO-S21-D-06)
// ---------------------------------------------------------------------------

/**
 * ONE durable CV record as it is re-read from the facts (never recomputed).
 *
 * `basis_diff_digest` is `'absent'` when the durable fact does not carry the
 * REQ-5 basis field (a pre-patch / historical record). It is NEVER inferred —
 * a fact without the field carries no reviewable basis evidence.
 */
export interface CvBasisItem {
  readonly result_fact_id: string;
  readonly result_ref: string | null;
  readonly verdict: CvVerdict;
  readonly head: string;
  readonly basis_diff_digest: string | 'absent';
}

/** The exact live basis a caller asks about (`head` + REQ-5 basis digest). */
export interface CvLiveBasis {
  readonly head: string;
  readonly basis_diff_digest: string;
}

/**
 * Closed reading of the durable CV evidence of ONE Slice lane.
 *
 * `verdict` is the judgment derived from the facts ALONE (`PASS` when a CV
 * result has no finding bound to its `result_ref`, the finding's
 * `verifier_verdict` when one is bound, `none` when there is no usable CV
 * record). `trustworthy` is the PO-S21-D-06 currentness predicate: exactly one
 * record, carrying a basis, and — when a live basis was requested — exactly
 * matching it with no conflicting judgment. A caller that must not act on an
 * ambiguous round checks this flag and fails closed.
 */
export interface CvBasisReading {
  readonly verdict: CvVerdict | 'none';
  readonly basis: { readonly head: string; readonly basis_diff_digest: string | 'absent' } | null;
  readonly items: readonly CvBasisItem[];
  readonly trustworthy: boolean;
  readonly reason: string;
}

function isSliceLevelCvResult(fact: MesFactEnvelope, stageId: string, sliceId: string): boolean {
  return (
    fact.fact_kind === 'result' &&
    fact.scope?.stage_id === stageId &&
    fact.scope?.slice_id === sliceId &&
    fact.scope?.task_id === undefined
  );
}

/** Read one durable CV record + the verdict its bound finding owns (if any). */
/** Findings bound to ONE CV result through `finding_evidence_refs → result_ref`. */
function boundFindings(
  resultRef: string | null,
  findings: readonly MesFactEnvelope[],
): MesFactEnvelope[] {
  if (resultRef === null) {
    return [];
  }
  return findings.filter(
    (finding) =>
      finding.fact_kind === 'finding' &&
      Array.isArray(finding.finding_evidence_refs) &&
      finding.finding_evidence_refs.includes(resultRef),
  );
}

/** Read one durable CV record + the verdict its bound finding owns (if any). */
function readCvItem(fact: MesFactEnvelope, findings: readonly MesFactEnvelope[]): CvBasisItem {
  const resultRef = typeof fact.result_ref === 'string' ? fact.result_ref : null;
  const bound = boundFindings(resultRef, findings);
  const verdicts = new Set(bound.map((finding) => finding.verifier_verdict));
  const verdict: CvVerdict =
    verdicts.size === 0
      ? 'PASS'
      : verdicts.size === 1 && (CV_VERDICTS as readonly unknown[]).includes([...verdicts][0])
        ? ([...verdicts][0] as CvVerdict)
        : 'BLOCKED';
  return {
    result_fact_id: fact.fact_id,
    result_ref: resultRef,
    verdict,
    head: typeof fact.git_basis?.head === 'string' ? fact.git_basis.head : 'absent',
    basis_diff_digest: typeof fact.basis_diff_digest === 'string' ? fact.basis_diff_digest : 'absent',
  };
}

/**
/**
 * The exclusion classification of ONE finding (S93-F-T02 / PO-S93-F-03).
 *
 * The SHARED finding-classification set semantics is resolved FIRST, before any
 * disposition may exclude a round: same-route duplicates collapse, distinct
 * `accepted_route_code` > 1 ⇒ ambiguity ⇒ `undefined` (the round keeps
 * answering by its own verdict — fail closed, never pick one arbitration).
 *
 *   - `EVIDENCE_GAP` only when the finding's unique accepted route IS
 *     `EVIDENCE_GAP` AND the finding carries no `VERIFIER_OVERREACH`
 *     disposition (mixed route kinds are not a usable classification);
 *   - `VERIFIER_OVERREACH` only when the finding carries overreach
 *     dispositions and no accepted route at all (Authority: an overreach
 *     disposition must carry an empty `accepted_route_code`).
 */
function exclusionClassificationOf(
  finding: MesFactEnvelope,
  dispositions: readonly MesFactEnvelope[],
): 'EVIDENCE_GAP' | 'VERIFIER_OVERREACH' | undefined {
  const bound = dispositions.filter(
    (disposition) =>
      disposition.fact_kind === 'finding_disposition' && disposition.finding_ref === finding.fact_id,
  );
  const overreach = bound.some((disposition) => disposition.finding_disposition === 'VERIFIER_OVERREACH');
  const accepted = bound.filter((disposition) => disposition.finding_disposition === 'ACCEPTED');
  const route = accepted.length === 0 ? undefined : uniqueAcceptedRouteCode(accepted);
  if (route !== undefined) return route === 'EVIDENCE_GAP' && !overreach ? 'EVIDENCE_GAP' : undefined;
  if (accepted.length > 0) return undefined; // classification ambiguity → fail closed
  return overreach ? 'VERIFIER_OVERREACH' : undefined;
}

/**
 * Brain-overturned round (finding-disposition-contract): EVERY finding this CV
 * result produced has the UNIQUE exclusion classification `VERIFIER_OVERREACH`.
 * Such a result no longer answers its basis and leaves the currentness
 * candidate set — the verifier lane re-answers the same basis. A PASS round (no
 * bound finding), a partially-arbitrated round and an AMBIGUOUSLY classified
 * finding are NEVER excluded.
 */
function isOverturnedCvResult(
  fact: MesFactEnvelope,
  findings: readonly MesFactEnvelope[],
  dispositions: readonly MesFactEnvelope[],
): boolean {
  const resultRef = typeof fact.result_ref === 'string' ? fact.result_ref : null;
  const bound = boundFindings(resultRef, findings);
  if (bound.length === 0) {
    return false;
  }
  return bound.every((finding) => exclusionClassificationOf(finding, dispositions) === 'VERIFIER_OVERREACH');
}
/**
 * Brain-closed EVIDENCE_GAP round (finding-disposition-contract): EVERY finding
 * this CV result produced has the UNIQUE exclusion classification
 * `EVIDENCE_GAP` — the adjudicated defect lives in the artifact/evidence layer
 * OUTSIDE the lane tree, so the legal repair cannot change the lane basis and
 * the verifier lane re-answers it. Such a round leaves the currentness
 * candidate set exactly like a fully-overturned one. An ACCEPTed round under
 * any OTHER route code (IMPLEMENTATION_DEFECT, …) still answers: the lane tree
 * owns that defect and a same-basis PASS must stay blocked. A PASS round (no
 * bound finding), a partially-arbitrated round, an ambiguously classified
 * finding (distinct accepted routes, or mixed with an overreach rejection) and
 * a mixed-route round are NEVER excluded.
 */
function isEvidenceGapClosedCvResult(
  fact: MesFactEnvelope,
  findings: readonly MesFactEnvelope[],
  dispositions: readonly MesFactEnvelope[],
): boolean {
  const resultRef = typeof fact.result_ref === 'string' ? fact.result_ref : null;
  const bound = boundFindings(resultRef, findings);
  if (bound.length === 0) {
    return false;
  }
  return bound.every((finding) => exclusionClassificationOf(finding, dispositions) === 'EVIDENCE_GAP');
}
/**
 * Derive the CV judgment + basis version of one Slice lane from durable facts.
 *
 * Binding is read ONLY through the existing `finding_evidence_refs → result_ref`
 * relation, and the current round is matched ONLY by the exact `(head,
 * basis_diff_digest)` pair — never by insertion order, write time or identity
 * lexicography (PO-S21-D-06).
 *
 * A CV result whose EVERY bound finding is durably rejected as
 * VERIFIER_OVERREACH was overturned by Brain arbitration and leaves the
 * currentness candidate set entirely; so does a round whose EVERY bound
 * finding is durably ACCEPTed with accepted_route_code EVIDENCE_GAP — the
 * adjudicated defect lives outside the lane tree (artifact/evidence layer),
 * so the verifier lane re-answers the same basis (finding-disposition-
 * contract). ACCEPTed rounds under any other route code, a PASS round (no
 * bound finding) and a partially-arbitrated round still answer by their own
 * verdict.
 */
export function readCvBasis(
  facts: readonly MesFactEnvelope[],
  query: { readonly stage_id: string; readonly slice_id: string; readonly basis?: CvLiveBasis },
): CvBasisReading {
  const findings = facts.filter((fact) => fact.fact_kind === 'finding');
  const dispositions = facts.filter((fact) => fact.fact_kind === 'finding_disposition');
  const records = facts.filter((fact) => isSliceLevelCvResult(fact, query.stage_id, query.slice_id));
  const items = records
    .filter(
      (fact) =>
        !isOverturnedCvResult(fact, findings, dispositions) &&
        !isEvidenceGapClosedCvResult(fact, findings, dispositions),
    )
    .map((fact) => readCvItem(fact, findings));

  const scoped =
    query.basis === undefined
      ? items
      : items.filter(
          (item) =>
            item.head === query.basis!.head && item.basis_diff_digest === query.basis!.basis_diff_digest,
        );

  if (scoped.length === 0) {
    return {
      verdict: 'none',
      basis: null,
      items: scoped,
      trustworthy: false,
      reason:
        query.basis === undefined
          ? 'no durable CV result fact for this Slice lane'
          : `no durable CV result fact matches the live basis ${JSON.stringify(query.basis)}`,
    };
  }
  if (scoped.length > 1) {
    return {
      verdict: 'none',
      basis: null,
      items: scoped,
      trustworthy: false,
      reason: `${scoped.length} durable CV result facts answer the same question — multi-meaning round, no currentness`,
    };
  }

  const only = scoped[0];
  if (only.basis_diff_digest === 'absent') {
    return {
      verdict: only.verdict,
      basis: { head: only.head, basis_diff_digest: 'absent' },
      items: scoped,
      trustworthy: false,
      reason: 'the durable CV record carries no basis_diff_digest (historical record) — no reviewable basis evidence',
    };
  }
  if (only.head === 'absent') {
    return {
      verdict: only.verdict,
      basis: null,
      items: scoped,
      trustworthy: false,
      reason: 'the durable CV record carries no git_basis.head',
    };
  }
  return {
    verdict: only.verdict,
    basis: { head: only.head, basis_diff_digest: only.basis_diff_digest },
    items: scoped,
    trustworthy: true,
    reason: `single CV record ${JSON.stringify(only.result_fact_id)} answers the live basis`,
  };
}

/**
 * (S112-C-T01 / PO-S112-C-01; `tech-spec/acceptance.md#/entities/E2E-20`,
 * `tech-spec/acceptance.md#/entities/E2E-106`) Whether ONE durable NON-PASS CV
 * round of a Slice lane is DURABLY ADJUDICATED.
 *
 * The relation is exact and never inferred: a durable `finding` is bound to the
 * round through `finding.finding_evidence_refs → round.result_ref`, and at least
 * ONE such bound finding carries a durable `finding_disposition` whose
 * `finding_disposition` is `ACCEPTED` and whose `finding_ref` IS that finding's
 * `fact_id`. A disposition of another round / Slice / cycle never answers this
 * one, and a Git `carrying_target_ref` is never matched against an MES ref.
 *
 * This is the SAME relation the `slice-output` freeze precheck enforces over the
 * whole round history; the accepted+integrated Slice index consumes it too
 * instead of demanding that every round be `PASS` (a FINDINGS round answered by
 * a bounded repair and a fresh CV PASS is the legal normal lifecycle).
 */
export function cvRoundIsDurablyAdjudicated(
  facts: readonly MesFactEnvelope[],
  round: CvBasisItem,
): boolean {
  const findings = facts.filter((fact) => fact.fact_kind === 'finding');
  const bound = boundFindings(round.result_ref, findings);
  if (bound.length === 0) return false;
  const adjudicated = new Set(
    facts
      .filter(
        (fact) =>
          fact.fact_kind === 'finding_disposition' &&
          fact.finding_disposition === 'ACCEPTED' &&
          typeof fact.finding_ref === 'string',
      )
      .map((fact) => String(fact.finding_ref)),
  );
  return bound.some((finding) => adjudicated.has(String(finding.fact_id)));
}
