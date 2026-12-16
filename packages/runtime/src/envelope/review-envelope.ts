/**
 * @proofloop/runtime — Stage Review envelope single-source schema
 * (S15-C-T01 / PO-S15-C-01).
 *
 * The `review_result_envelope` (Reviewer → Brain structured verdict) is the
 * unique message kind of the Stage Review Contract:
 * `.agents/contracts/brain/automation/stage-review.md`「Envelope schema」(STATIC-29 /
 * tech-spec contracts §2.1.1). This module declares its closed field set
 * through the S15-A-T01 envelope mechanism — ONE declaration executed by the
 * SAME code path for both `construct` (Reviewer send side) and `validate`
 * (Brain receive side) — with the canonical field names, enums, conditional
 * presence and the closed `claimed_route_code` set taken verbatim from
 * `stage-review.md`:
 *
 *   - the closed field-name set equals the `review_result_envelope` YAML
 *     block of stage-review.md (asserted by the family seam);
 *   - the overall `verdict` and the three axis verdicts
 *     (`outcome_verdict` / `composition_verdict` / `authority_verdict`) all
 *     use the closed `PASS | FINDINGS | BLOCKED` enum, each axis declared
 *     independently — no masking (`stage-review.md` 三轴范围);
 *   - PASS 禁止携带 `claimed_route_code` / `subtype`（`reason` 仅 BLOCKED），
 *     FINDINGS/BLOCKED 必须携带 `claimed_route_code` + `subtype`，且 non-PASS
 *     `finding_evidence_refs` 有序非空、PASS = `[]`（review-result-contract
 *     Reviewer→Brain evidence handoff）;
 *   - `claimed_route_code` 闭集不含 `AUTHORITY_GAP`（STATIC-28：Review 是
 *     downstream verifier，只可 claim 六项下游 route；Planning/SPV 的
 *     AUTHORITY_GAP 路由从不属于 Review claim）;
 *   - `maintenanceBinding` 仅 `MES_MAINTENANCE` 必须携带、`NORMAL` 禁止;
 *   - construct→validate round-trip 成立，binding 字段按字节保留；unknown /
 *     missing / 非闭集值 typed fail closed（既有 §7 错误码 RESULT_INVALID）;
 *     本模块不写 MES/Git/文件、不 route、不 dispatch（S15 默认纪律）。
 *
 * The `execute.stage_review` semantic event (`basis_refs` caller field, 恒非空,
 * reviewed by S15-C-T02) is NOT touched here: this module only declares the
 * envelope closed set; the basis_refs ↔ finding_evidence_refs mapping note
 * lives in stage-review.md (owner text).
 *
 * It also owns the Brain→Stage Reviewer dispatch packet
 * `stage_reviewer_dispatch` (S15-F-T05 / PO-S15-F-05): the closed set is the
 * stage-review.md「Required fields」section's 12 existing entries — one field
 * each, no merge / split / added entry — with the SAME `review_scope` ↔
 * `execution_mode` pairing rule, and NO field the section does not list
 * (`target_agent` / `caller` / `expected_result` / `project_root` are
 * deliberately absent). Executed by the same mechanism as a same-source
 * construct/validate pair.
 */
import { defineEnvelopeSchema, declaredFieldNames, EnvelopeValidationError } from './mechanism';
import type { EnvelopeFieldDeclaration, EnvelopePayload, EnvelopePresenceCondition } from './mechanism';
import { isCanonicalRootRelativeRef, isCanonicalAuthorityRef } from '../mes/binding';
import { isCanonicalStageId } from '@proofloop/kernel';
import { isCanonicalWorktreeIdentity } from '../git-worktree';
import { MES_RESUME_TARGETS } from '../mes/types';

// ---------------------------------------------------------------------------
// Canonical closed sets — declared here from stage-review.md (the review
// envelope is a NEW kind with no existing runtime validator to reuse; the
// family seam asserts doc == runtime field by field).
// ---------------------------------------------------------------------------

/** Closed overall / axis verdict enum (`stage-review.md`「Operational verdict」). */
export const REVIEW_VERDICTS = ['PASS', 'FINDINGS', 'BLOCKED'] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];

/** Closed verification-type enum (`stage-review.md`「Required fields」). */
export const REVIEW_VERIFICATION_TYPES = ['initial', 'recheck'] as const;

/** Closed review-scope enum (`stage-review.md`「Required fields」). */
export const REVIEW_SCOPES = ['stage', 'maintenance'] as const;

/** Closed execution-mode enum (`stage-review.md`「Required fields」). */
export const REVIEW_EXECUTION_MODES = ['NORMAL', 'MES_MAINTENANCE'] as const;

/**
 * Closed `claimed_route_code` set (stage-review.md「Envelope schema」+ Return
 * codes; STATIC-28): the six downstream verifier claim routes, NO AUTHORITY_GAP.
 */
export const REVIEW_CLAIMED_ROUTE_CODES = [
  'IMPLEMENTATION_DEFECT',
  'PLAN_GAP',
  'TECHNICAL_UNKNOWN',
  'RUNTIME_BLOCKER',
  'USER_DECISION_REQUIRED',
  'EVIDENCE_GAP',
] as const;
export type ReviewClaimedRouteCode = (typeof REVIEW_CLAIMED_ROUTE_CODES)[number];



/**
 * Closed `review_scope` ↔ `execution_mode` pairing (stage-review.md「Required
 * fields」: `stage` 只能 `NORMAL`；`maintenance` 只能 `MES_MAINTENANCE`).
 */
export const STAGE_REVIEWER_DISPATCH_SCOPE_MODE_PAIRS: readonly (readonly [string, string])[] = [
  ['stage', 'NORMAL'],
  ['maintenance', 'MES_MAINTENANCE'],
];

// ---------------------------------------------------------------------------
// Shared value predicates (same grammar as the existing seams).
// ---------------------------------------------------------------------------

function isGitHead(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
    ? null
    : 'Expected a 40-char lowercase hex Git HEAD';
}

function isRootRelativeRef(value: unknown): string | null {
  return isCanonicalRootRelativeRef(value) ? null : 'Expected a canonical root-relative ref';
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

/** Reuse the repo-wide canonical Stage ID predicate (kernel validators; ^S\d+$). */
function isCanonicalStageIdField(value: unknown): string | null {
  return isCanonicalStageId(value) ? null : 'Expected a canonical Stage ID (^S\\d+$)';
}

/**
 * The Technical Authority Pack (`tech-spec/contracts.md` §1 / FR-002 /
 * STATIC-11): after `PLAN_READY` the downstream normative truth is exactly
 * these three tech-spec files — `authorityRefs` / `authority_refs` are closed
 * to this domain. Same closed list the sibling envelope families
 * (planner-message / spv-result) enforce for their own tech-spec refs.
 */
const TECH_SPEC_AUTHORITY_FILES = ['architecture.md', 'contracts.md', 'acceptance.md'] as const;

/**
 * Tech-spec-only authority ref: `tech-spec/<file>.md#<section/entity>` whose
 * path resolves into the Technical Authority Pack. A canonical authority ref
 * outside that Pack — `PRD.md#...`, `delivery/...`, or a non-Pack file under
 * `tech-spec/` — is NOT a tech-spec ref and fails closed
 * (SR-S15H-REF-DOMAIN-01; STATIC-11 / STATIC-27 downstream normative refs).
 */
function isCanonicalTechSpecRef(value: unknown): string | null {
  if (!isCanonicalAuthorityRef(value)) return 'Expected a canonical tech-spec authority ref';
  const hash = value.indexOf('#');
  const pathPart = value.slice(0, hash);
  if (!pathPart.startsWith('tech-spec/')) {
    return 'Expected a tech-spec authority ref of shape tech-spec/<file>.md#<section/entity>';
  }
  const file = pathPart.slice('tech-spec/'.length);
  if (!(TECH_SPEC_AUTHORITY_FILES as readonly string[]).includes(file)) {
    return 'Expected a tech-spec authority file (architecture.md | contracts.md | acceptance.md)';
  }
  return null;
}

function isSha256Digest(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
    ? null
    : 'Expected a 64-char lowercase hex sha256';
}

function isPositiveFactCount(value: unknown): string | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? null
    : 'Expected a positive integer fact count';
}

/**
 * ONE per-Slice evidence ref of the composition input (stage-review.md「Required
 * fields」): `<slice-id>:<evidence-ref>` — the Slice attribution is the Plan's
 * own Slice identity grammar (`S<digits>-<GROUPS>`, with the MES_MAINTENANCE
 * extra group) and the ref is a single non-empty token. A ref without an
 * attribution (or an empty evidence ref) can never be composed back onto a
 * planned Slice and fails closed.
 */
const SLICE_EVIDENCE_REF_RE = /^(S\d+-[A-Z]+(?:-[A-Z]+)?):(\S+)$/;

function isSliceEvidenceRef(value: unknown): string | null {
  return typeof value === 'string' && SLICE_EVIDENCE_REF_RE.test(value)
    ? null
    : 'Expected a `<slice-id>:<evidence-ref>` per-Slice evidence ref';
}

// ---------------------------------------------------------------------------
// B2 / B3 carrier value rules (S73-A-T01 / PO-S73-A-01 / PO-S73-A-02).
//
// Owner: `.agents/contracts/brain/automation/stage-review.md`「Envelope schema」—
// `enforcement_points: # required on PASS`（本轮新增 / 变更的每条验收义务一条）
// and `non_blocking_observations: # required（可为空）`. The shapes below are the
// CLOSED reading of those entries: a carrier entry that cannot name a real
// obligation / enforcement point / carrying target is not a carrier at all, so
// it fails closed here (the SAME declaration drives construct and validate).
// RESOLVABILITY of a well-formed ref against a real Git tree is the artifact
// leg's job (`evidence/review-report.ts`), because an envelope is produced
// before any review commit exists.
// ---------------------------------------------------------------------------

/**
 * Closed `non_blocking_observations[].binding` set (S112-A-T01 / PO-S112-A-01;
 * `tech-spec/contracts.md#2.1.1` Review PASS 非阻断观察): an observation either
 * binds a re-readable carrying obligation, or explicitly does not carry (with
 * its reason). A retired `backlog` value is NOT a binding — a note that only
 * points at a later-Stage backlog carries no obligation and closes nothing.
 */
export const REVIEW_OBSERVATION_BINDINGS = ['obligation', 'not_carried'] as const;
export type ReviewObservationBinding = (typeof REVIEW_OBSERVATION_BINDINGS)[number];

/** Closed `enforcement_points[]` entry fields (stage-review.md). */
export const REVIEW_ENFORCEMENT_POINT_FIELDS: readonly string[] = ['obligation_ref', 'enforcement_point'];

/** Closed `non_blocking_observations[]` entry fields (stage-review.md). */
export const REVIEW_NON_BLOCKING_OBSERVATION_FIELDS: readonly string[] = [
  'observation',
  'source_ref',
  'binding',
  'target_ref',
  'owner',
  'stage',
  'reason',
];

/**
 * Split a `<root-relative path>#<anchor>` ref at its FIRST `#`.
 */
function splitRootRelativeRef(value: string): { readonly path: string; readonly anchor: string } | null {
  const index = value.indexOf('#');
  if (index < 0) return null;
  const pathPart = value.slice(0, index);
  const anchorPart = value.slice(index + 1);
  if (pathPart.length === 0 || anchorPart.length === 0) return null;
  return { path: pathPart, anchor: anchorPart };
}

/**
 * A canonical accepted-Plan PO / Seam address: `<root-relative path>#<anchor>`.
 *
 * The envelope judges the ADDRESS SHAPE only — whether the ref really is an
 * address of the CURRENT ACCEPTED PLAN is the publisher's membership judgment
 * against the exact Plan blob (`OBLIGATION_COVERAGE`). A technical-authority
 * entity ref is not an obligation address and is refused THERE, never here.
 */
function isCanonicalObligationRef(value: unknown): string | null {
  if (typeof value !== 'string') {
    return 'Expected a `<root-relative path>#<anchor>` obligation ref (the current accepted Plan PO/Seam address)';
  }
  const split = splitRootRelativeRef(value);
  if (split === null || !isCanonicalRootRelativeRef(split.path)) {
    return 'Expected a `<root-relative path>#<anchor>` obligation ref (the current accepted Plan PO/Seam address; membership is checked by the publisher against the exact Plan blob)';
  }
  return null;
}

/**
 * An enforcement point: the root-relative file that enforces the obligation
 * plus the symbol inside it (validator entry / static leg / inline assertion).
 * A path-only string names no enforcement point and fails closed.
 */
function isCanonicalEnforcementPoint(value: unknown): string | null {
  if (typeof value !== 'string') return 'Expected a `<root-relative path>#<symbol>` enforcement point';
  const split = splitRootRelativeRef(value);
  if (split === null || !isCanonicalRootRelativeRef(split.path)) {
    return 'Expected a `<root-relative path>#<symbol>` enforcement point';
  }
  if (!/^\S+$/.test(split.anchor)) {
    return 'Expected the enforcement-point symbol to be one non-empty token (validator entry / static leg / inline assertion)';
  }
  return null;
}

/**
 * The observation source is THIS Stage Reviewer envelope, never a durable MES
 * operational fact: CV has no observation channel (`runtime.md`
 * review-result-contract), so a `mes:fact:*` identity can never be a Reviewer
 * observation source and fails closed as a forged source.
 */
function isReviewerObservationSource(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) {
    return 'Expected the reviewer envelope source ref of this observation';
  }
  if (value.startsWith('mes:fact:')) {
    return 'A MES operational fact identity is never an observation source (CV PASS observations have no observation channel; `result_ref` never stands in for a Reviewer observation)';
  }
  return null;
}

// ---------------------------------------------------------------------------
// Conditional presence (stage-review.md conditions, executed by the mechanism
// for BOTH construct and validate).
// ---------------------------------------------------------------------------

/** `claimed_route_code` / `subtype`: required on FINDINGS/BLOCKED, PASS 禁止携带. */
const nonPassClaimPresence: EnvelopePresenceCondition = (received) =>
  received.verdict === 'PASS' ? 'forbidden' : 'required';

/** `reason` is required exactly for BLOCKED. */
const blockedReasonPresence: EnvelopePresenceCondition = (received) =>
  received.verdict === 'BLOCKED' ? 'required' : 'forbidden';

/** `maintenanceBinding` is required exactly under `MES_MAINTENANCE`. */
const maintenanceBindingPresence: EnvelopePresenceCondition = (received) =>
  received.execution_mode === 'MES_MAINTENANCE' ? 'required' : 'forbidden';

/**
 * B2 carrier presence (stage-review.md: `enforcement_points: # required on
 * PASS`): a PASS without the obligation→enforcement-point table is exactly the
 * "机制建好、没人调用" shape the Stage Review must block; a non-PASS verdict may
 * omit it (its evidence handoff is `finding_evidence_refs`).
 */
const enforcementPointsPresence: EnvelopePresenceCondition = (received) =>
  received.verdict === 'PASS' ? 'required' : 'optional';

/**
 * B3 carrier entry presence (stage-review.md observation shape): `obligation`
 * carries a resolvable `target_ref`; `not_carried` omits it and states
 * its `reason` instead (an empty "不承接" without a basis is never accepted).
 */
const observationTargetPresence: EnvelopePresenceCondition = (received) =>
  received.binding === 'not_carried' ? 'forbidden' : 'required';

const observationReasonPresence: EnvelopePresenceCondition = (received) =>
  received.binding === 'not_carried' ? 'required' : 'forbidden';

// ---------------------------------------------------------------------------
// ONE declaration (single schema source) — the following rules are executed
// by the shared executor in BOTH construct and validate.
// ---------------------------------------------------------------------------

const MAINTENANCE_BINDING_FIELD_DECLS: readonly EnvelopeFieldDeclaration[] = [
  { name: 'frozenSnapshotRef', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
  { name: 'frozenSnapshotSha256', presence: 'required', kind: { kind: 'check', check: isSha256Digest } },
  { name: 'frozenFactCount', presence: 'required', kind: { kind: 'check', check: isPositiveFactCount } },
  { name: 'forensicRef', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
  { name: 'forensicSha256', presence: 'required', kind: { kind: 'check', check: isSha256Digest } },
  { name: 'auditRef', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
  { name: 'auditSha256', presence: 'required', kind: { kind: 'check', check: isSha256Digest } },
];

/**
 * Stage Review 组包材料字段声明（唯一 owner：stage-review.md「Review materials
 * schema」；tech-spec/contracts.md#/entities/review-materials-contract）。
 * 闭合形态由同一 mechanism 在 construct/validate 执行；语义上的 Plan 覆盖、
 * 快照与证据归属验证归 evidence/stage-review-materials.ts。
 */
const REVIEW_MATERIAL_PLAN_FIELDS: readonly EnvelopeFieldDeclaration[] = [
  { name: 'ref', presence: 'required', kind: { kind: 'check', check: isGitHead } },
  { name: 'path', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
  { name: 'sha256', presence: 'required', kind: { kind: 'check', check: isSha256Digest } },
];

const REVIEW_MATERIAL_SNAPSHOT_EVIDENCE_FIELDS: readonly EnvelopeFieldDeclaration[] = [
  { name: 'commit', presence: 'required', kind: { kind: 'check', check: isGitHead } },
  { name: 'path', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
  { name: 'sha256', presence: 'required', kind: { kind: 'check', check: isSha256Digest } },
];

/** `gap` 恰在 `evidence_refs` 为空时必填；有证据时禁止携带。 */
const reviewMaterialGapPresence: EnvelopePresenceCondition = (received) =>
  Array.isArray(received.evidence_refs) && received.evidence_refs.length > 0 ? 'forbidden' : 'required';

const REVIEW_MATERIAL_OBLIGATION_FIELDS: readonly EnvelopeFieldDeclaration[] = [
  { name: 'obligation_ref', presence: 'required', kind: { kind: 'check', check: isCanonicalObligationRef } },
  { name: 'evidence_refs', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  { name: 'gap', presence: reviewMaterialGapPresence, kind: { kind: 'string' } },
];

const REVIEW_MAINTENANCE_BINDING_FIELDS: readonly EnvelopeFieldDeclaration[] = [
  ...MAINTENANCE_BINDING_FIELD_DECLS.map((field) => ({ ...field, presence: 'optional' as const })),
  { name: 'frozen_snapshot_ref', presence: 'optional', kind: { kind: 'check', check: isRootRelativeRef } },
  { name: 'frozen_snapshot_sha256', presence: 'optional', kind: { kind: 'check', check: isSha256Digest } },
  { name: 'frozen_fact_count', presence: 'optional', kind: { kind: 'check', check: isPositiveFactCount } },
  { name: 'forensic_ref', presence: 'optional', kind: { kind: 'check', check: isRootRelativeRef } },
  { name: 'forensic_sha256', presence: 'optional', kind: { kind: 'check', check: isSha256Digest } },
  { name: 'audit_ref', presence: 'optional', kind: { kind: 'check', check: isRootRelativeRef } },
  { name: 'audit_sha256', presence: 'optional', kind: { kind: 'check', check: isSha256Digest } },
];
const REVIEW_MATERIALS_FIELDS_DECL: readonly EnvelopeFieldDeclaration[] = [
  { name: 'plan', presence: 'required', kind: { kind: 'object', fields: REVIEW_MATERIAL_PLAN_FIELDS } },
  {
    name: 'snapshot_evidence_refs',
    presence: 'optional',
    kind: { kind: 'list', nonEmpty: true, element: { kind: 'object', fields: REVIEW_MATERIAL_SNAPSHOT_EVIDENCE_FIELDS } },
  },
  {
    name: 'maintenance_binding',
    presence: 'optional',
    kind: { kind: 'object', fields: REVIEW_MAINTENANCE_BINDING_FIELDS },
  },
  {
    name: 'obligations',
    presence: 'required',
    kind: { kind: 'list', element: { kind: 'object', fields: REVIEW_MATERIAL_OBLIGATION_FIELDS } },
  },
];

export const REVIEW_MATERIALS_SCHEMA = defineEnvelopeSchema({
  name: 'review_materials',
  fields: REVIEW_MATERIALS_FIELDS_DECL,
});

export const REVIEW_MATERIALS_FIELDS = declaredFieldNames(REVIEW_MATERIALS_SCHEMA);
export const REVIEW_SCHEMA = defineEnvelopeSchema({
  name: 'review_result_envelope',
  fields: [
    { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
    { name: 'verdict', presence: 'required', kind: { kind: 'enum', values: [...REVIEW_VERDICTS] } },
    { name: 'outcome_verdict', presence: 'required', kind: { kind: 'enum', values: [...REVIEW_VERDICTS] } },
    { name: 'composition_verdict', presence: 'required', kind: { kind: 'enum', values: [...REVIEW_VERDICTS] } },
    { name: 'authority_verdict', presence: 'required', kind: { kind: 'enum', values: [...REVIEW_VERDICTS] } },
    { name: 'verification_type', presence: 'required', kind: { kind: 'enum', values: [...REVIEW_VERIFICATION_TYPES] } },
    { name: 'stage', presence: 'required', kind: { kind: 'check', check: isCanonicalStageIdField } },
    { name: 'review_scope', presence: 'required', kind: { kind: 'enum', values: [...REVIEW_SCOPES] } },
    { name: 'execution_mode', presence: 'required', kind: { kind: 'enum', values: [...REVIEW_EXECUTION_MODES] } },
    { name: 'planRef', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
    {
      name: 'authorityRefs',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'check', check: isCanonicalTechSpecRef }, nonEmpty: true },
    },
    {
      name: 'maintenanceBinding',
      presence: maintenanceBindingPresence,
      kind: { kind: 'object', fields: MAINTENANCE_BINDING_FIELD_DECLS },
    },
    {
      name: 'gitBasis',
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
    { name: 'reviewSnapshotRef', presence: 'required', kind: { kind: 'string' } },
    {
      name: 'claimed_route_code',
      presence: nonPassClaimPresence,
      kind: { kind: 'enum', values: [...REVIEW_CLAIMED_ROUTE_CODES] },
    },
    { name: 'subtype', presence: nonPassClaimPresence, kind: { kind: 'string' } },
    { name: 'finding_id', presence: 'required', kind: { kind: 'string' } },
    {
      name: 'finding_evidence_refs',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'string' } },
    },
    { name: 'affected_stage', presence: 'required', kind: { kind: 'string' } },
    {
      name: 'affected_outcomes',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'string' } },
    },
    {
      name: 'affected_artifacts',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'check', check: isRootRelativeRef } },
    },
    { name: 'evidence', presence: 'required', kind: { kind: 'string' } },
    // (S130-A-T02 / review-materials-contract) Per-obligation accepted evidence
    // table: every current accepted Plan PO / Seam carries exactly one entry with
    // non-empty accepted evidence_refs OR one named gap (never both). A PASS
    // envelope may not carry a gap (缺证不能 PASS); coverage against the exact
    // accepted Plan blob and real evidence attribution are checked by the
    // publisher / self-check owner.
    {
      name: 'obligation_evidence',
      presence: 'required',
      kind: {
        kind: 'list',
        nonEmpty: true,
        element: { kind: 'object', fields: REVIEW_MATERIAL_OBLIGATION_FIELDS },
      },
    },
    // (B2 / B3 carriers; owner: .agents/contracts/brain/automation/stage-review.md#Envelope schema)
    // `enforcement_points` is required on PASS and `non_blocking_observations` is
    // required (empty allowed) on every verdict: Brain transcribes the two arrays
    // verbatim into the same-commit `review-report.json` artifact (see
    // .agents/contracts/brain/automation/runtime.md#/entities/review-result-contract);
    // they are NOT an Evidence basis entry and never a MES fact on the PASS path.
    {
      name: 'enforcement_points',
      presence: enforcementPointsPresence,
      kind: {
        kind: 'list',
        nonEmpty: true,
        element: {
          kind: 'object',
          fields: [
            // obligation_ref is a canonical accepted-Plan PO / Seam address
            // (`<plan-ref>#<anchor>`); this envelope checks the address SHAPE
            // only, while membership against the exact Plan blob belongs to the
            // publisher (`OBLIGATION_COVERAGE`).
            { name: 'obligation_ref', presence: 'required', kind: { kind: 'check', check: isCanonicalObligationRef } },
            { name: 'enforcement_point', presence: 'required', kind: { kind: 'check', check: isCanonicalEnforcementPoint } },
          ],
        },
      },
    },
    {
      name: 'non_blocking_observations',
      presence: 'required',
      kind: {
        kind: 'list',
        element: {
          kind: 'object',
          fields: [
            { name: 'observation', presence: 'required', kind: { kind: 'string' } },
            { name: 'source_ref', presence: 'required', kind: { kind: 'check', check: isReviewerObservationSource } },
            { name: 'binding', presence: 'required', kind: { kind: 'enum', values: [...REVIEW_OBSERVATION_BINDINGS] } },
            { name: 'target_ref', presence: observationTargetPresence, kind: { kind: 'check', check: isCanonicalObligationRef } },
            { name: 'owner', presence: 'required', kind: { kind: 'string' } },
            { name: 'stage', presence: 'required', kind: { kind: 'string' } },
            { name: 'reason', presence: observationReasonPresence, kind: { kind: 'string' } },
          ],
        },
      },
    },
    { name: 'suggested_solution', presence: 'optional', kind: { kind: 'string' } },
    { name: 'reason', presence: blockedReasonPresence, kind: { kind: 'string' } },
    { name: 'suggested_owner', presence: 'required', kind: { kind: 'string' } },
    {
      name: 'invalidation_scope',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'check', check: isRootRelativeRef } },
    },
    {
      name: 'resume_target',
      presence: 'required',
      kind: {
        kind: 'object',
        fields: [
          { name: 'owner', presence: 'required', kind: { kind: 'enum', values: [...MES_RESUME_TARGETS] } },
          { name: 'phase', presence: 'required', kind: { kind: 'string' } },
          { name: 'stage', presence: 'required', kind: { kind: 'string' } },
        ],
      },
    },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes
// (S15-J-T01 / PO-S15-J-01) — no second hand-maintained field list.
/** Closed top-level field-name set of `review_result_envelope` (stage-review.md). */
export const REVIEW_ENVELOPE_FIELDS = declaredFieldNames(REVIEW_SCHEMA);

/**
 * Cross-field closure (same-shape logic used by BOTH construct and validate —
 * single source): `finding_evidence_refs` is PASS = `[]` and non-PASS ordered
 * non-empty (stage-review.md「Return codes」/ review-result-contract).
 */
function assertFindingEvidenceRefsClosure(envelope: EnvelopePayload): void {
  const evidenceRefs = envelope.finding_evidence_refs;
  const isArray = Array.isArray(evidenceRefs);
  if (envelope.verdict === 'PASS') {
    if (!isArray || evidenceRefs.length !== 0) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        'PASS review envelope must carry finding_evidence_refs = [] (PASS 不携带 evidence handoff)',
        [{ path: 'review_result_envelope.finding_evidence_refs', message: 'PASS requires an empty finding_evidence_refs' }],
      );
    }
    return;
  }
  if (!isArray || evidenceRefs.length === 0) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      'non-PASS review envelope requires a non-empty ordered finding_evidence_refs',
      [{ path: 'review_result_envelope.finding_evidence_refs', message: 'Non-PASS requires a non-empty ordered finding_evidence_refs' }],
    );
  }
}

/**
 * Cross-field closure (same-shape logic used by BOTH construct and validate —
 * single source): `review_scope` ↔ `execution_mode` pairing
 * (stage-review.md「Required fields」: `stage` 只能 `NORMAL`；`maintenance`
 * 只能 `MES_MAINTENANCE`).
 */
function assertScopeModePairing(envelope: EnvelopePayload): void {
  const scope = envelope.review_scope;
  const mode = envelope.execution_mode;
  if (scope === 'stage' && mode !== 'NORMAL') {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      'review_scope=stage requires execution_mode=NORMAL',
      [{ path: 'review_result_envelope.execution_mode', message: 'stage review must run under NORMAL' }],
    );
  }
  if (scope === 'maintenance' && mode !== 'MES_MAINTENANCE') {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      'review_scope=maintenance requires execution_mode=MES_MAINTENANCE',
      [{ path: 'review_result_envelope.execution_mode', message: 'maintenance review must run under MES_MAINTENANCE' }],
    );
  }
}

/**
 * Cross-field closure (same-shape logic used by BOTH construct and validate —
 * single source): overall `verdict` ↔ three-axis closure, strictly per the
 * owner text (runtime.md review-result-contract;
 * .agents/contracts/brain/automation/runtime.md「review-result-contract」)「overall verdict 遵守 no-masking：任一
 * BLOCKED → BLOCKED，否则任一 FINDINGS → FINDINGS，仅全 PASS → PASS」：
 *   - 任一轴 BLOCKED ⇒ overall 必须 BLOCKED；
 *   - 无 BLOCKED 且任一轴 FINDINGS ⇒ overall 必须 FINDINGS；
 *   - 全 PASS ⇒ overall 必须 PASS。
 * This makes BLOCKED's existing `reason` requirement apply exactly when an
 * axis is BLOCKED (no masking ever hides a BLOCKED axis behind an overall
 * FINDINGS / PASS).
 */
function assertVerdictAxisClosure(envelope: EnvelopePayload): void {
  const verdict = envelope.verdict;
  const axes = [envelope.outcome_verdict, envelope.composition_verdict, envelope.authority_verdict];
  const anyBlocked = axes.some((axis) => axis === 'BLOCKED');
  const anyFindings = axes.some((axis) => axis === 'FINDINGS');
  const expected = anyBlocked ? 'BLOCKED' : anyFindings ? 'FINDINGS' : 'PASS';
  if (verdict !== expected) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      `overall verdict ${JSON.stringify(verdict)} must be ${expected} per the no-masking axis closure (任一轴 BLOCKED → BLOCKED；无 BLOCKED 且任一轴 FINDINGS → FINDINGS；仅全 PASS → PASS)`,
      [{ path: 'review_result_envelope.verdict', message: `overall verdict must be ${expected} per the no-masking axis closure` }],
    );
  }
}

/**
 * Cross-field closure (same-shape logic used by BOTH construct and validate —
 * single source): the B2 obligation table names each obligation at most once.
 * The table is per-obligation (`本轮新增 / 变更的每条验收义务一条`), so a repeated
 * `obligation_ref` would let one obligation pose as several and hides which
 * obligation has no enforcement point.
 */
function assertEnforcementPointClosure(envelope: EnvelopePayload): void {
  const points = envelope.enforcement_points;
  if (!Array.isArray(points)) return; // presence/absence is the schema's business
  const seen = new Set<string>();
  for (const [index, entry] of points.entries()) {
    const record = entry as Record<string, unknown>;
    const obligationRef = record.obligation_ref;
    if (typeof obligationRef !== 'string') continue; // schema already failed closed
    if (seen.has(obligationRef)) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        `enforcement_points repeats obligation_ref ${JSON.stringify(obligationRef)} — each newly added / changed acceptance obligation is reported exactly once`,
        [
          {
            path: `review_result_envelope.enforcement_points[${index}].obligation_ref`,
            message: 'Duplicate obligation_ref in the same PASS report',
          },
        ],
      );
    }
    seen.add(obligationRef);
  }
}

/** The single closed-set executor shared by construct and validate. */
/**
 * Cross-field closure (S130-A-T02): the per-obligation evidence table names
 * each Plan PO / Seam address at most once, every address must belong to the
 * envelope's own planRef, and a PASS may not carry an evidence gap.
 */
function assertObligationEvidenceClosure(envelope: EnvelopePayload): void {
  const entries = envelope.obligation_evidence;
  if (!Array.isArray(entries)) return; // schema presence already failed closed
  const seen = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    const record = entry as Record<string, unknown>;
    const obligationRef = record.obligation_ref;
    if (typeof obligationRef !== 'string') continue;
    const split = splitRootRelativeRef(obligationRef);
    if (seen.has(obligationRef)) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        `obligation_evidence repeats obligation_ref ${JSON.stringify(obligationRef)} — each Plan PO / Seam obligation is reported exactly once`,
        [{ path: `review_result_envelope.obligation_evidence[${index}].obligation_ref`, message: 'Duplicate obligation_ref in obligation_evidence' }],
      );
    }
    seen.add(obligationRef);
    if (envelope.verdict === 'PASS') {
      const evidenceRefs = record.evidence_refs;
      if (Array.isArray(evidenceRefs) && evidenceRefs.length === 0) {
        throw new EnvelopeValidationError(
          'RESULT_INVALID',
          `PASS review envelope obligation_evidence[${index}] ${JSON.stringify(obligationRef)} carries no accepted evidence — 缺证不能 PASS`,
          [{ path: `review_result_envelope.obligation_evidence[${index}].evidence_refs`, message: 'PASS requires non-empty accepted evidence_refs for every obligation' }],
        );
      }
    }
  }
}

export interface ReviewEnvelopeCheckOptions {
  readonly gitRoot?: string;
  readonly root?: string;
  readonly projectRoot?: string;
  readonly deliveryCycleId?: string;
  readonly delivery_cycle_id?: string;
  readonly cycleId?: string;
  readonly plan?: { readonly ref: string; readonly path: string; readonly sha256: string };
  readonly planBasis?: { readonly ref: string; readonly path: string; readonly sha256: string };
  readonly expectedPlan?: { readonly ref: string; readonly path: string; readonly sha256: string };
  readonly acceptedPlan?: { readonly ref: string; readonly path: string; readonly sha256: string };
}

function assertReviewEnvelopeCurrentStateClosure(envelope: EnvelopePayload, options?: ReviewEnvelopeCheckOptions): void {
  if (options === undefined) return;
  const gitRoot = options.gitRoot ?? options.root ?? options.projectRoot;
  if (typeof gitRoot !== 'string' || gitRoot.length === 0) {
    throw new EnvelopeValidationError('RESULT_INVALID', 'review envelope semantic self-check requires the project Git root', [
      { path: 'review_result_envelope.obligation_evidence', message: 'project Git root is required for review envelope verification' },
    ]);
  }
  const deliveryCycleId = options.deliveryCycleId ?? options.delivery_cycle_id ?? options.cycleId;
  const plan = options.plan ?? options.planBasis ?? options.expectedPlan ?? options.acceptedPlan;
  // Lazy require keeps the pure envelope module free of a static runtime cycle.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const materials = (module as { require: (id: string) => unknown }).require('../evidence/stage-review-materials') as typeof import('../evidence/stage-review-materials');
  const result = materials.validateReviewEnvelopeAgainstCurrentState({
    gitRoot,
    deliveryCycleId,
    plan,
    envelope,
  });
  if (!result.ok) {
    const message = result.message ?? 'review envelope obligation_evidence verification failed';
    throw new EnvelopeValidationError('RESULT_INVALID', message, [
      { path: 'review_result_envelope.obligation_evidence', message },
    ]);
  }
}
function assertReviewClosedSet(value: unknown, options?: ReviewEnvelopeCheckOptions): EnvelopePayload {
  const envelope = REVIEW_SCHEMA.validate(value);
  assertFindingEvidenceRefsClosure(envelope);
  assertScopeModePairing(envelope);
  assertVerdictAxisClosure(envelope);
  assertEnforcementPointClosure(envelope);
  assertObligationEvidenceClosure(envelope);
  assertReviewEnvelopeCurrentStateClosure(envelope, options);
  return envelope;
}

/**
 * Fail-closed produce of the SEND content (Reviewer side): validates the
 * declared envelope through the SAME closed-set executor as `validate` and
 * returns the input UNTOUCHED — construct output always passes
 * `validateReviewEnvelope` (round-trip) and preserves every binding value
 * byte for byte.
 *
 * @throws {EnvelopeValidationError} on any closed-set violation.
 */
export function constructReviewEnvelope(input: unknown, options?: ReviewEnvelopeCheckOptions): EnvelopePayload {
  return assertReviewClosedSet(input, options);
}

/**
 * Receive-side check (Brain side): the SAME closed-set executor as construct
 * (single schema source).
 *
 * @throws {EnvelopeValidationError} on any closed-set violation.
 */
export function validateReviewEnvelope(value: unknown, options?: ReviewEnvelopeCheckOptions): EnvelopePayload {
  return assertReviewClosedSet(value, options);
}

// ---------------------------------------------------------------------------
// STAGE_REVIEWER_DISPATCH — the Brain→Stage Reviewer dispatch packet
// (stage-review.md「Required fields」, S15-F-T05 / PO-S15-F-05).
//
// The section's 12 existing entries are the unique schema source: one field per
// entry, no merge / split / added entry, and NO field the section does not list
// (`target_agent` / `caller` / `expected_result` / `project_root` are
// deliberately absent). `review_scope` / `execution_mode` /
// `verification_type` reuse the existing review closed sets; the scope↔mode
// pairing is the same rule the review envelope already enforces.
//
// The composition input is `slice_evidence_refs` (S62-E-T01 / PO-S62-E-02):
// ONE `<slice-id>:<evidence-ref>` per PLANNED Slice, so the Reviewer can compose
// the accepted Plan's Slice `interface` with each Slice's evidence and the Stage
// risk / NFR obligations (both carried by `plan_ref`) instead of a retired
// task-list pointer that never existed in this model.
// ---------------------------------------------------------------------------

/** Closed `clean_room_requirement` value set (stage-review.md: yes / no). */
const STAGE_REVIEWER_DISPATCH_CLEAN_ROOM_VALUES = ['yes', 'no'] as const;

export const STAGE_REVIEWER_DISPATCH_SCHEMA = defineEnvelopeSchema({
  name: 'stage_reviewer_dispatch',
  fields: [
    { name: 'review_scope', presence: 'required', kind: { kind: 'enum', values: [...REVIEW_SCOPES] } },
    { name: 'execution_mode', presence: 'required', kind: { kind: 'enum', values: [...REVIEW_EXECUTION_MODES] } },
    { name: 'stage_id', presence: 'required', kind: { kind: 'check', check: isCanonicalStageIdField } },
    { name: 'plan_ref', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
    { name: 'project_stage_map_ref', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
    {
      name: 'authority_refs',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'check', check: isCanonicalTechSpecRef } },
    },
    { name: 'branch_ref', presence: 'required', kind: { kind: 'string' } },
    {
      name: 'slice_evidence_refs',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'check', check: isSliceEvidenceRef }, nonEmpty: true },
    },
    { name: 'review_materials', presence: 'required', kind: { kind: 'object', fields: REVIEW_MATERIALS_FIELDS_DECL } },
    { name: 'review_snapshot_ref', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
    { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
    { name: 'verification_type', presence: 'required', kind: { kind: 'enum', values: [...REVIEW_VERIFICATION_TYPES] } },
    {
      name: 'clean_room_requirement',
      presence: 'required',
      kind: { kind: 'enum', values: [...STAGE_REVIEWER_DISPATCH_CLEAN_ROOM_VALUES] },
    },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes
// (S15-J-T01 / PO-S15-J-01).
/**
 * Closed `stage_reviewer_dispatch` field-name set (stage-review.md「Required
 * fields」, S15-F-T05 / PO-S15-F-05): the section's 12 existing entries, one
 * field each (no merge / split / added entry).
 */
export const STAGE_REVIEWER_DISPATCH_FIELDS = declaredFieldNames(STAGE_REVIEWER_DISPATCH_SCHEMA);

/**
 * Cross-field closure (same-shape logic used by BOTH construct and validate —
 * single source): `review_scope` ↔ `execution_mode` pairing
 * (stage-review.md「Required fields」: `stage` 只能 `NORMAL`；`maintenance`
 * 只能 `MES_MAINTENANCE`).
 *
 * @throws {EnvelopeValidationError} on a scope/mode pairing violation.
 */
function assertDispatchScopeModePairing(envelope: EnvelopePayload): EnvelopePayload {
  const scope = envelope.review_scope;
  const mode = envelope.execution_mode;
  const legal = STAGE_REVIEWER_DISPATCH_SCOPE_MODE_PAIRS.some(([s, m]) => scope === s && mode === m);
  if (!legal) {
    const expected = STAGE_REVIEWER_DISPATCH_SCOPE_MODE_PAIRS.find(([s]) => s === scope)?.[1] ?? null;
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      `stage_reviewer_dispatch review_scope ${JSON.stringify(scope)} requires execution_mode ${JSON.stringify(
        expected,
      )}, got ${JSON.stringify(mode)}`,
      [{ path: 'stage_reviewer_dispatch.execution_mode', message: 'review_scope must pair with its execution_mode' }],
    );
  }
  return envelope;
}

/**
 * Cross-field closure (same-shape logic used by BOTH construct and validate —
 * single source): each PLANNED Slice contributes exactly ONE evidence ref, so a
 * Slice attribution is never duplicated (stage-review.md「Required fields」: the
 * composition input is `各 Slice evidence`).
 *
 * @throws {EnvelopeValidationError} on a duplicated Slice attribution.
 */
function assertSliceEvidenceAttribution(envelope: EnvelopePayload): EnvelopePayload {
  const refs = envelope.slice_evidence_refs as readonly string[];
  const seen = new Set<string>();
  for (const ref of refs) {
    const slice = ref.slice(0, ref.indexOf(':'));
    if (seen.has(slice)) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        `stage_reviewer_dispatch.slice_evidence_refs repeats the Slice attribution ${JSON.stringify(slice)} (one evidence ref per planned Slice)`,
        [{ path: 'stage_reviewer_dispatch.slice_evidence_refs', message: 'Duplicate Slice attribution' }],
      );
    }
    seen.add(slice);
  }
  return envelope;
}

/**
 * Cross-field closure (same-shape logic used by BOTH construct and validate —
 * single source): the review_materials carrier binds the scope/mode-specific
 * evidence kind and the dispatch's own Plan path (stage-review.md「Review
 * materials schema」; contracts review-materials-contract).
 */
function assertMaintenanceBindingFieldSet(binding: unknown): void {
  if (typeof binding !== 'object' || binding === null || Array.isArray(binding)) return;
  const record = binding as Record<string, unknown>;
  const camel = ['frozenSnapshotRef', 'frozenSnapshotSha256', 'frozenFactCount', 'forensicRef', 'forensicSha256', 'auditRef', 'auditSha256'];
  const snake = ['frozen_snapshot_ref', 'frozen_snapshot_sha256', 'frozen_fact_count', 'forensic_ref', 'forensic_sha256', 'audit_ref', 'audit_sha256'];
  const camelPresent = camel.filter((key) => Object.hasOwn(record, key)).length;
  const snakePresent = snake.filter((key) => Object.hasOwn(record, key)).length;
  const camelMissing = camel.filter((key) => !Object.hasOwn(record, key) && record[key] === undefined);
  const snakeMissing = snake.filter((key) => !Object.hasOwn(record, key) && record[key] === undefined);
  const camelComplete = camel.every((key) => Object.hasOwn(record, key));
  const snakeComplete = snake.every((key) => Object.hasOwn(record, key));
  if (camelComplete && snakePresent === 0) return;
  if (snakeComplete && camelPresent === 0) return;
  const missing = snakePresent > camelPresent ? snakeMissing : camelMissing;
  const style = snakePresent > camelPresent ? 'snake_case' : 'camelCase';
  throw new EnvelopeValidationError(
    'RESULT_INVALID',
    'stage_reviewer_dispatch review_materials.maintenance_binding must be one complete ' + style + ' frozen/forensic/audit binding; missing ' + missing.join(', '),
    missing.map((key) => ({ path: 'stage_reviewer_dispatch.review_materials.maintenance_binding.' + key, message: 'Required field is missing' })),
  );
}
function assertDispatchReviewMaterialsClosure(envelope: EnvelopePayload): EnvelopePayload {
  const materials = envelope.review_materials as Record<string, unknown> | undefined;
  if (materials === undefined || typeof materials !== 'object' || materials === null || Array.isArray(materials)) {
    return envelope; // schema presence already failed closed
  }
  const mode = envelope.execution_mode;
  const hasSnapshotRefs = Array.isArray(materials.snapshot_evidence_refs);
  const hasMaintenanceBinding = materials.maintenance_binding !== undefined;
  if (mode === 'NORMAL') {
    if (!hasSnapshotRefs || (materials.snapshot_evidence_refs as readonly unknown[]).length === 0) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        'stage_reviewer_dispatch review_materials.snapshot_evidence_refs is required for NORMAL review (the applied verification artifact reference)',
        [{ path: 'stage_reviewer_dispatch.review_materials.snapshot_evidence_refs', message: 'NORMAL requires the applicable snapshot evidence references' }],
      );
    }
    if (hasMaintenanceBinding) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        'stage_reviewer_dispatch review_materials.maintenance_binding is forbidden for NORMAL review',
        [{ path: 'stage_reviewer_dispatch.review_materials.maintenance_binding', message: 'NORMAL must not carry a maintenance binding' }],
      );
    }
  } else if (mode === 'MES_MAINTENANCE') {
    if (!hasMaintenanceBinding) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        'stage_reviewer_dispatch review_materials.maintenance_binding is required for MES_MAINTENANCE review (frozen/forensic/audit evidence)',
        [{ path: 'stage_reviewer_dispatch.review_materials.maintenance_binding', message: 'MES_MAINTENANCE requires the existing frozen/forensic/audit binding' }],
      );
    }
    assertMaintenanceBindingFieldSet(materials.maintenance_binding);
    if (hasSnapshotRefs) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        'stage_reviewer_dispatch review_materials.snapshot_evidence_refs is forbidden for MES_MAINTENANCE review — normal integrated snapshot/artifact cannot substitute for maintenance evidence',
        [{ path: 'stage_reviewer_dispatch.review_materials.snapshot_evidence_refs', message: 'MES_MAINTENANCE must not carry normal snapshot evidence refs' }],
      );
    }
  }
  const plan = materials.plan as Record<string, unknown> | undefined;
  if (plan !== undefined && typeof plan.path === 'string' && plan.path !== envelope.plan_ref) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      'stage_reviewer_dispatch review_materials.plan.path ' + JSON.stringify(plan.path) + ' does not equal the dispatch plan_ref ' + JSON.stringify(envelope.plan_ref) + ' — the materials must bind this dispatch\'s Plan',
      [{ path: 'stage_reviewer_dispatch.review_materials.plan.path', message: 'review_materials.plan.path must equal plan_ref' }],
    );
  }
  return envelope;
}
/** The single closed-set executor shared by construct and validate. */
function assertStageReviewerDispatchClosedSet(value: unknown): EnvelopePayload {
  return assertDispatchReviewMaterialsClosure(
    assertSliceEvidenceAttribution(
      assertDispatchScopeModePairing(STAGE_REVIEWER_DISPATCH_SCHEMA.validate(value)),
    ),
  );
}

/**
 * Fail-closed produce of the SEND content: validates the Brain's declared
 * dispatch input through the single owner declaration and returns it UNTOUCHED
 * — construct output always passes `validateStageReviewerDispatchEnvelope` and
 * preserves every binding value byte for byte.
 *
 * @throws {EnvelopeValidationError} on any closed-set violation.
 */
export function constructStageReviewerDispatchEnvelope(input: unknown): EnvelopePayload {
  return assertStageReviewerDispatchClosedSet(input);
}

/**
 * Receive-side check: the SAME closed-set executor as construct (single
 * schema source).
 *
 * @throws {EnvelopeValidationError} on any closed-set violation.
 */
export function validateStageReviewerDispatchEnvelope(value: unknown): EnvelopePayload {
  return assertStageReviewerDispatchClosedSet(value);
}