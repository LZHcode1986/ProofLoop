/**
 * @proofloop/runtime — SPV Result family single-source envelope
 * (S15-B-T01 / PO-S15-B-02).
 *
 * SPV Result is the review-loop Result of the Stage Plan Verifier. Its
 * canonical field-set / binding owner is `.agents/skills/stage-plan-verifier/
 * references/stage-plan-verifier-template.md` ("Result envelope" section);
 * the stage-plan-verifier Role Skill references the same source and never
 * copies the schema (STATIC-11 / STATIC-37). This family module makes that
 * owner declaration EXECUTABLE through the S15-A-T01 envelope mechanism: ONE
 * schema declaration executed by ONE implementation providing both
 * `construct` (SPV send side) and `validate` (Brain receive side) — a single
 * schema source, no second hand-maintained field list.
 *
 * Closed set (template "Result envelope" canonical, term by term):
 *   - always-present: `execution_mode` (NORMAL | RECOVERY_REBASELINE),
 *     `actionToken` (opaque), `verdict` (branch-closed: Plan branch
 *     PLAN_READY | FINDINGS | BLOCKED, Map-only branch
 *     MAP_READY | FINDINGS | BLOCKED),
 *     `stage_id`, `candidate_plan_ref`, `project_stage_map_ref`,
 *     `accepted_plan_ref` (required and exactly `null` — pre-accept evidence),
 *     `prd_refs` (PRD handoff refs, read-only), `authority_refs`
 *     (tech-spec-only), `git_basis{head}` (40-hex), `resultRef` (omitted on
 *     the first legal submission — never pre-builds a durable output that
 *     does not exist yet), `claimed_route_code`
 *     (PLAN_GAP | AUTHORITY_GAP | TECHNICAL_UNKNOWN | RUNTIME_BLOCKER | null),
 *     `summary` (non-empty);
 *   - FINDINGS/BLOCKED conditional fields (non-success extension; a
 *     PLAN_READY result never carries them): `subtype`, `finding_id`,
 *     `affected_stage`, `affected_outcomes`, `affected_artifacts`,
 *     `affected_plan_entities`, `evidence`, `reason`, `suggested_owner`
 *     (Brain | planner | User), `invalidation_scope`,
 *     `resume_target{owner, phase, stage}`.
 *
 * Verdict linkage (template "claimed_route_code 语义" / "允许的结果"):
 *   - PLAN_READY carries `claimed_route_code: null` and NO conditional field;
 *   - FINDINGS / BLOCKED REQUIRE the full conditional set and a closed
 *     `claimed_route_code` value; a raw finding is only evidence — Brain
 *     arbitrates (FINDING_DISPOSITION) and replan/route; SPV never creates a
 *     durable finding and never dispatches.
 *
 * Map-only branch (template "Map-only 分支" / "Map-only Result"; PO-S67-A-01):
 * the SAME dispatch packet and the SAME Result envelope carry a Map review —
 * discriminated by `expected_result: MAP_READY` on the dispatch and by
 * `candidate_plan_ref: null` on the Result, with no candidate Plan in
 * existence. The Map-only packet keeps the §调度包 closed set and adds no
 * field: `candidate_plan_ref` is exactly `null` and `scope.stage` names the
 * same Stage as `stage_id` (coverage is NOT narrowed to that Stage). The
 * Map-only Result keeps the always-present set minus `resultRef` (forbidden:
 * evidence-only, no durable output), closes `verdict` to
 * MAP_READY | FINDINGS | BLOCKED (never `PLAN_READY`), and keeps the
 * FINDINGS/BLOCKED conditional set plus the `claimed_route_code` linkage.
 *
 * No MES writing, no routing, no dispatch: the module only declares a schema
 * and executes it (S15 Stage default discipline; entry no-write / no-route;
 * E2E-33).
 *
 * It also owns the Brain→SPV dispatch packet `spv_dispatch` (S15-F-T02 /
 * PO-S15-F-02): the canonical closed set is the template §调度包 declaration,
 * term by term (no §调度包-unlisted field), with `git_basis` / `scope` as
 * closed nested objects and the SAME `execution_mode` closed set as the SPV
 * Result envelope, executed by the same mechanism as a same-source
 * construct/validate pair.
 */
import { defineEnvelopeSchema, declaredFieldNames, EnvelopeValidationError } from './mechanism';
import type { EnvelopeFieldDeclaration, EnvelopePayload, EnvelopePresenceCondition } from './mechanism';
import { isCanonicalRootRelativeRef } from '../mes/binding';
import { isCanonicalStageId } from '@proofloop/kernel';

// ---------------------------------------------------------------------------
// Canonical closed sets (template "Result envelope" declaration, term by
// term).
// ---------------------------------------------------------------------------


/** Closed `execution_mode` value set (template). */
export const SPV_EXECUTION_MODES = ['NORMAL', 'RECOVERY_REBASELINE'] as const;

/** Closed Plan-branch `verdict` value set (template "允许的结果"). */
export const SPV_VERDICTS = ['PLAN_READY', 'FINDINGS', 'BLOCKED'] as const;

/**
 * Closed Map-only `verdict` value set (template "Map-only Result"): the Plan
 * branch's PASS verdict `PLAN_READY` is forbidden — a Map review never claims
 * a Plan verdict; FINDINGS / BLOCKED keep the Plan branch values. The branch
 * discriminant (`candidate_plan_ref` null vs. a root-relative candidate Plan
 * ref) selects exactly one of the two closed sets.
 */
export const SPV_MAP_VERDICTS = ['MAP_READY', 'FINDINGS', 'BLOCKED'] as const;

/**
 * Union the Result schema DECLARES; `assertSpvResultClosedSet` narrows it to
 * exactly one branch set above (declaration + linkage, one schema source).
 */
const SPV_RESULT_VERDICTS = ['PLAN_READY', 'MAP_READY', 'FINDINGS', 'BLOCKED'] as const;

/** Closed `claimed_route_code` route-code set (template "claimed_route_code 语义"; null = PASS). */
export const SPV_CLAIMED_ROUTE_CODES = ['PLAN_GAP', 'AUTHORITY_GAP', 'TECHNICAL_UNKNOWN', 'RUNTIME_BLOCKER'] as const;

/** Closed `suggested_owner` value set (template). */
export const SPV_SUGGESTED_OWNERS = ['Brain', 'planner', 'User'] as const;

/** Closed `resume_target.phase` value set (template). */
export const SPV_RESUME_TARGET_PHASES = ['STAGE_PLANNING', 'AUTHORITY_READINESS', 'RECOVERY_OR_EXCEPTION'] as const;

/** The closed Technical Authority pack files (tech-spec-only `authority_refs`). */
const TECH_SPEC_AUTHORITY_FILES = ['architecture.md', 'contracts.md', 'acceptance.md'] as const;

// ---------------------------------------------------------------------------
// Family value predicates (mechanism executes; family owns the semantics).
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
 * `candidate_plan_ref` value rule: the branch DISCRIMINANT (template
 * "Map-only 分支" / "Map-only Result"). Presence stays required on both
 * branches; only the VALUE tells them apart — exactly `null` on the Map-only
 * branch (no candidate Plan exists yet), a root-relative candidate Thin Plan
 * ref on the Plan branch. The branch/verdict linkage is enforced by the
 * family executors (never derived, never reinterpreted).
 */
function isCandidatePlanRefOrNull(value: unknown): string | null {
  return value === null ? null : isRootRelativeRef(value);
}

/** Reuse the repo-wide canonical Stage ID predicate (kernel validators; ^S\d+$). */
function isCanonicalStageIdField(value: unknown): string | null {
  return isCanonicalStageId(value) ? null : 'Expected a canonical Stage ID (^S\\d+$)';
}

/** `delivery/project-stage-map.md#<stage-entry>` (same-basis Map entry pointer). */
function isProjectStageMapRef(value: unknown): string | null {
  if (typeof value !== 'string') return 'Expected a project stage map ref string';
  const hash = value.indexOf('#');
  if (hash === -1) return 'Expected a project stage map ref of shape delivery/project-stage-map.md#<stage-entry>';
  const pathPart = value.slice(0, hash);
  const sectionPart = value.slice(hash + 1);
  return pathPart === 'delivery/project-stage-map.md' && sectionPart.length > 0
    ? null
    : 'Expected a project stage map ref of shape delivery/project-stage-map.md#<stage-entry>';
}

/** PRD handoff ref: `PRD.md#<section>` (SPV reads PRD, never a downstream basis). */
function isPrdRef(value: unknown): string | null {
  if (typeof value !== 'string') return 'Expected a PRD handoff ref string';
  const hash = value.indexOf('#');
  if (hash === -1) return 'Expected a PRD handoff ref of shape PRD.md#<section>';
  const pathPart = value.slice(0, hash);
  const sectionPart = value.slice(hash + 1);
  return pathPart === 'PRD.md' && sectionPart.length > 0
    ? null
    : 'Expected a PRD handoff ref of shape PRD.md#<section>';
}

/** Tech-spec-only authority ref: `tech-spec/<file>.md#<section/entity>`. */
function isTechSpecAuthorityRef(value: unknown): string | null {
  if (typeof value !== 'string') return 'Expected a tech-spec authority ref string';
  const match = /^(tech-spec\/[^#]+)#(.+)$/.exec(value);
  if (match === null || match[2].length === 0) {
    return 'Expected a tech-spec authority ref of shape tech-spec/<file>.md#<section/entity>';
  }
  const pathPart = match[1];
  if (!isCanonicalRootRelativeRef(pathPart)) return 'Expected a canonical root-relative tech-spec path';
  const file = pathPart.slice('tech-spec/'.length);
  if (!(TECH_SPEC_AUTHORITY_FILES as readonly string[]).includes(file)) {
    return 'Expected a tech-spec authority file (architecture.md | contracts.md | acceptance.md)';
  }
  return null;
}

/** `accepted_plan_ref` must be exactly `null` (pre-accept evidence). */
function isNullAcceptedPlanRef(value: unknown): string | null {
  return value === null ? null : 'accepted_plan_ref must be null in a pre-accept SPV Result';
}

/** `claimed_route_code`: null (PLAN_READY) or one closed route code (FINDINGS/BLOCKED). */
function isClosedRouteOrNull(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value === 'string' && (SPV_CLAIMED_ROUTE_CODES as readonly string[]).includes(value)) return null;
  return `Expected null or one of: ${SPV_CLAIMED_ROUTE_CODES.map((c) => JSON.stringify(c)).join(', ')}`;
}

// ---------------------------------------------------------------------------
// Verdict linkage (conditional presence; family owns the business condition).
// ---------------------------------------------------------------------------

/**
 * `resultRef` presence (template "Result envelope" / "Map-only Result"):
 *   - NORMAL is optional (omitted on the first legal submission — a durable
 *     ref is only materialized later);
 *   - RECOVERY_REBASELINE must omit it before baseline;
 *   - a Map-only result (`candidate_plan_ref: null`) FORBIDS it outright: the
 *     Map Result is evidence-only and never pre-builds a durable output.
 * A present `resultRef` in either forbidden case fails closed.
 */
const resultRefPresence: EnvelopePresenceCondition = (received) =>
  received.candidate_plan_ref === null || received.execution_mode === 'RECOVERY_REBASELINE'
    ? 'forbidden'
    : 'optional';

/**
 * The two PASS verdicts carry no non-success field (template "Result envelope"
 * PLAN_READY / "Map-only Result" MAP_READY: the conditional set is forbidden);
 * FINDINGS / BLOCKED REQUIRE the full set.
 */
const SPV_PASS_VERDICTS: readonly string[] = ['PLAN_READY', 'MAP_READY'];
const nonSuccessConditionalPresence: EnvelopePresenceCondition = (received) =>
  typeof received.verdict === 'string' && SPV_PASS_VERDICTS.includes(received.verdict) ? 'forbidden' : 'required';

// ---------------------------------------------------------------------------
// SPV Result schema — one declaration, one executor.
// ---------------------------------------------------------------------------

/**
 * Always-present SPV Result field declarations (template "Result envelope",
 * before the `# ---` FINDINGS/BLOCKED marker).
 */
const SPV_RESULT_ALWAYS_DECLARATIONS: readonly EnvelopeFieldDeclaration[] = [
  { name: 'execution_mode', presence: 'required', kind: { kind: 'enum', values: [...SPV_EXECUTION_MODES] } },
  { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
  { name: 'verdict', presence: 'required', kind: { kind: 'enum', values: [...SPV_RESULT_VERDICTS] } },
  { name: 'stage_id', presence: 'required', kind: { kind: 'check', check: isCanonicalStageIdField } },
  { name: 'candidate_plan_ref', presence: 'required', kind: { kind: 'check', check: isCandidatePlanRefOrNull } },
  { name: 'project_stage_map_ref', presence: 'required', kind: { kind: 'check', check: isProjectStageMapRef } },
  { name: 'accepted_plan_ref', presence: 'required', kind: { kind: 'check', check: isNullAcceptedPlanRef } },
  {
    name: 'prd_refs',
    presence: 'required',
    kind: { kind: 'list', element: { kind: 'check', check: isPrdRef } },
  },
  {
    name: 'authority_refs',
    presence: 'required',
    kind: { kind: 'list', element: { kind: 'check', check: isTechSpecAuthorityRef } },
  },
  {
    name: 'git_basis',
    presence: 'required',
    kind: {
      kind: 'object',
      fields: [{ name: 'head', presence: 'required', kind: { kind: 'check', check: isGitHead } }],
    },
  },
  { name: 'resultRef', presence: resultRefPresence, kind: { kind: 'string' } },
  { name: 'claimed_route_code', presence: 'required', kind: { kind: 'check', check: isClosedRouteOrNull } },
  { name: 'summary', presence: 'required', kind: { kind: 'string' } },
];

/** FINDINGS/BLOCKED conditional field declarations (PLAN_READY forbids them). */
const SPV_RESULT_CONDITIONAL_DECLARATIONS: readonly EnvelopeFieldDeclaration[] = [
  { name: 'subtype', presence: nonSuccessConditionalPresence, kind: { kind: 'string' } },
  { name: 'finding_id', presence: nonSuccessConditionalPresence, kind: { kind: 'string' } },
  { name: 'affected_stage', presence: nonSuccessConditionalPresence, kind: { kind: 'string' } },
  {
    name: 'affected_outcomes',
    presence: nonSuccessConditionalPresence,
    kind: { kind: 'list', element: { kind: 'string' } },
  },
  {
    name: 'affected_artifacts',
    presence: nonSuccessConditionalPresence,
    kind: { kind: 'list', element: { kind: 'string' } },
  },
  {
    name: 'affected_plan_entities',
    presence: nonSuccessConditionalPresence,
    kind: { kind: 'list', element: { kind: 'string' } },
  },
  { name: 'evidence', presence: nonSuccessConditionalPresence, kind: { kind: 'string' } },
  { name: 'reason', presence: nonSuccessConditionalPresence, kind: { kind: 'string' } },
  { name: 'suggested_owner', presence: nonSuccessConditionalPresence, kind: { kind: 'enum', values: [...SPV_SUGGESTED_OWNERS] } },
  {
    name: 'invalidation_scope',
    presence: nonSuccessConditionalPresence,
    kind: { kind: 'list', element: { kind: 'string' } },
  },
  {
    name: 'resume_target',
    presence: nonSuccessConditionalPresence,
    kind: {
      kind: 'object',
      fields: [
        { name: 'owner', presence: 'required', kind: { kind: 'enum', values: [...SPV_SUGGESTED_OWNERS] } },
        { name: 'phase', presence: 'required', kind: { kind: 'enum', values: [...SPV_RESUME_TARGET_PHASES] } },
        { name: 'stage', presence: 'required', kind: { kind: 'string' } },
      ],
    },
  },
];

export const SPV_RESULT_SCHEMA = defineEnvelopeSchema({
  name: 'spv_result',
  fields: [...SPV_RESULT_ALWAYS_DECLARATIONS, ...SPV_RESULT_CONDITIONAL_DECLARATIONS],
});

// Closed-set descriptions derived from the SAME declaration the schema
// executes (S15-J-T01 / PO-S15-J-01) — no second hand-maintained field list.
/** Closed always-present SPV Result top-level field-name set. */
export const SPV_RESULT_FIELDS = declaredFieldNames(SPV_RESULT_ALWAYS_DECLARATIONS);
/** Closed `git_basis` nested field-name set (template: only `head`). */
export const SPV_RESULT_GIT_BASIS_FIELDS = declaredFieldNames(SPV_RESULT_SCHEMA, 'git_basis');
/** Closed FINDINGS/BLOCKED conditional field-name set (PLAN_READY forbids them). */
export const SPV_RESULT_CONDITIONAL_FIELDS = declaredFieldNames(SPV_RESULT_CONDITIONAL_DECLARATIONS);
/** Closed `resume_target` nested field-name set. */
export const SPV_RESUME_TARGET_FIELDS = declaredFieldNames(SPV_RESULT_SCHEMA, 'resume_target');

/**
 * Same-source closed-set executor for the SPV Result kind: the T01 mechanism
 * declaration + the branch and verdict linkage rules (template "Map-only
 * Result" / "claimed_route_code 语义"). BOTH construct (send-side self-check)
 * and validate (receive-side check) use this SAME executor, so SPV can never
 * emit nor Brain accept a result that the family validator rejects:
 *   - the branch discriminant is `candidate_plan_ref`: `null` = Map-only
 *     (verdict closed to MAP_READY | FINDINGS | BLOCKED), a root-relative ref
 *     = Plan branch (verdict closed to PLAN_READY | FINDINGS | BLOCKED) — a
 *     mixed result fails closed and is never reinterpreted;
 *   - PLAN_READY / MAP_READY (the PASS verdicts) → claimed_route_code must be
 *     null (a route code on PASS fails closed);
 *   - FINDINGS / BLOCKED → claimed_route_code must be a closed route code
 *     (null on non-PASS fails closed).
 *
 * @throws {EnvelopeValidationError} on any closed-set violation.
 */
function assertSpvResultClosedSet(value: unknown): EnvelopePayload {
  const envelope = SPV_RESULT_SCHEMA.validate(value);
  const verdict = envelope.verdict;
  const route = envelope.claimed_route_code;
  const mapOnly = envelope.candidate_plan_ref === null;
  const allowedVerdicts: readonly string[] = mapOnly ? SPV_MAP_VERDICTS : SPV_VERDICTS;
  if (typeof verdict !== 'string' || !allowedVerdicts.includes(verdict)) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      `spv_result verdict ${JSON.stringify(verdict)} is not legal on the ${mapOnly ? 'Map-only (candidate_plan_ref: null)' : 'Plan'} branch`,
      [
        {
          path: 'spv_result.verdict',
          message: mapOnly
            ? 'Map-only results accept only MAP_READY | FINDINGS | BLOCKED'
            : 'Plan results accept only PLAN_READY | FINDINGS | BLOCKED',
        },
      ],
    );
  }
  if (verdict === 'PLAN_READY' || verdict === 'MAP_READY') {
    if (route !== null) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        `spv_result verdict ${verdict} must carry claimed_route_code null, got ${JSON.stringify(route)}`,
        [{ path: 'spv_result.claimed_route_code', message: `${verdict} must not carry a claimed route code` }],
      );
    }
  } else if (typeof route !== 'string' || !(SPV_CLAIMED_ROUTE_CODES as readonly string[]).includes(route)) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      `spv_result verdict ${JSON.stringify(verdict)} requires a closed claimed_route_code, got ${JSON.stringify(route)}`,
      [{ path: 'spv_result.claimed_route_code', message: 'FINDINGS/BLOCKED require a closed claimed route code' }],
    );
  }
  return envelope;
}

/**
 * Fail-closed produce of the SEND content: validates the SPV's declared input
 * through the single template declaration and returns it UNTOUCHED —
 * construct output always passes `validateSpvResultEnvelope` and preserves
 * every binding value byte for byte.
 */
export function constructSpvResultEnvelope(input: unknown): EnvelopePayload {
  return assertSpvResultClosedSet(input);
}

/** Receive-side check: the same template declaration is the sole schema source. */
export function validateSpvResultEnvelope(value: unknown): EnvelopePayload {
  return assertSpvResultClosedSet(value);
}

// ---------------------------------------------------------------------------
// SPV_DISPATCH — the Brain→SPV dispatch packet (template §调度包,
// S15-F-T02 / PO-S15-F-02).
//
// The template §调度包 fenced canonical block is the unique owner of the
// dispatch packet field set. The closed set below derives, term by term, from
// that block and adds NO §调度包-unlisted field:
//   - flat required fields: `execution_mode` (same closed set as the SPV
//     Result envelope) / `target_agent` / `caller` / `stage_id` /
//     `project_root` / `project_stage_map_ref` / `candidate_plan_ref` /
//     `prd_refs` / `authority_refs` / `code_reality_refs` / `actionToken` /
//     `expected_result`;
//   - `git_basis` — closed nested object `{head, branch}`;
//   - `scope` — closed nested object `{stage, candidate_only}`;
//   - `out_of_scope` — list of non-empty strings.
// ---------------------------------------------------------------------------


/** Closed SPV dispatch `target_agent` value (template §调度包). */
const SPV_DISPATCH_TARGET_AGENTS = ['stage-plan-verifier'] as const;

/** Closed SPV dispatch `caller` value (template §调度包). */
const SPV_DISPATCH_CALLERS = ['brain'] as const;

/**
 * Closed SPV dispatch `expected_result` value (template §调度包 + "Map-only
 * 分支"): the dispatch BRANCH discriminant — `PLAN_READY` is the existing Plan
 * branch, `MAP_READY` is the Map-only branch (`candidate_plan_ref: null`).
 */
export const SPV_DISPATCH_EXPECTED_RESULTS = ['PLAN_READY', 'MAP_READY'] as const;

/** `scope.candidate_only` is the literal `true` (template §调度包). */
function isLiteralTrue(value: unknown): string | null {
  return value === true ? null : 'Expected the literal true';
}

export const SPV_DISPATCH_SCHEMA = defineEnvelopeSchema({
  name: 'spv_dispatch',
  fields: [
    { name: 'execution_mode', presence: 'required', kind: { kind: 'enum', values: [...SPV_EXECUTION_MODES] } },
    { name: 'target_agent', presence: 'required', kind: { kind: 'enum', values: [...SPV_DISPATCH_TARGET_AGENTS] } },
    { name: 'caller', presence: 'required', kind: { kind: 'enum', values: [...SPV_DISPATCH_CALLERS] } },
    { name: 'stage_id', presence: 'required', kind: { kind: 'check', check: isCanonicalStageIdField } },
    { name: 'project_root', presence: 'required', kind: { kind: 'string' } },
    { name: 'project_stage_map_ref', presence: 'required', kind: { kind: 'check', check: isProjectStageMapRef } },
    { name: 'candidate_plan_ref', presence: 'required', kind: { kind: 'check', check: isCandidatePlanRefOrNull } },
    { name: 'prd_refs', presence: 'required', kind: { kind: 'list', element: { kind: 'check', check: isPrdRef } } },
    {
      name: 'authority_refs',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'check', check: isTechSpecAuthorityRef } },
    },
    {
      name: 'code_reality_refs',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'check', check: isRootRelativeRef } },
    },
    { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
    {
      name: 'git_basis',
      presence: 'required',
      kind: {
        kind: 'object',
        fields: [
          { name: 'head', presence: 'required', kind: { kind: 'check', check: isGitHead } },
          { name: 'branch', presence: 'required', kind: { kind: 'string' } },
        ],
      },
    },
    {
      name: 'scope',
      presence: 'required',
      kind: {
        kind: 'object',
        fields: [
          { name: 'stage', presence: 'required', kind: { kind: 'check', check: isCanonicalStageIdField } },
          { name: 'candidate_only', presence: 'required', kind: { kind: 'check', check: isLiteralTrue } },
        ],
      },
    },
    { name: 'out_of_scope', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    {
      name: 'expected_result',
      presence: 'required',
      kind: { kind: 'enum', values: [...SPV_DISPATCH_EXPECTED_RESULTS] },
    },
  ],
});

// Closed-set descriptions derived from the SAME declaration the schema
// executes (S15-J-T01 / PO-S15-J-01).
/** Closed SPV_DISPATCH top-level field-name set (template §调度包). */
export const SPV_DISPATCH_FIELDS = declaredFieldNames(SPV_DISPATCH_SCHEMA);
/** Closed `git_basis` nested field-name set (template §调度包). */
export const SPV_DISPATCH_GIT_BASIS_FIELDS = declaredFieldNames(SPV_DISPATCH_SCHEMA, 'git_basis');
/** Closed `scope` nested field-name set (template §调度包). */
export const SPV_DISPATCH_SCOPE_FIELDS = declaredFieldNames(SPV_DISPATCH_SCHEMA, 'scope');

/**
 * Same-source closed-set executor for the SPV dispatch kind: the T01 mechanism
 * declaration + the dispatch branch linkage (template "Map-only 分支"). BOTH
 * construct (Brain send side) and validate (SPV receive side) use this SAME
 * executor:
 *   - `expected_result: MAP_READY` is the Map-only branch: `candidate_plan_ref`
 *     is exactly `null` (no candidate Plan exists yet) and `scope.stage` names
 *     the same Stage as `stage_id` — coverage is NOT narrowed to that Stage;
 *   - `expected_result: PLAN_READY` is the existing Plan branch: a
 *     root-relative candidate Thin Plan ref is required.
 * A mixed packet fails closed and is never reinterpreted.
 *
 * @throws {EnvelopeValidationError} on any closed-set violation.
 */
function assertSpvDispatchClosedSet(value: unknown): EnvelopePayload {
  const envelope = SPV_DISPATCH_SCHEMA.validate(value);
  const mapOnly = envelope.expected_result === 'MAP_READY';
  const planRef = envelope.candidate_plan_ref;
  if (mapOnly) {
    if (planRef !== null) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        `spv_dispatch expected_result MAP_READY requires candidate_plan_ref null, got ${JSON.stringify(planRef)}`,
        [{ path: 'spv_dispatch.candidate_plan_ref', message: 'The Map-only branch reviews a Map, not a candidate Plan' }],
      );
    }
    const scope = envelope.scope as { stage?: unknown } | null;
    if (scope === null || typeof scope !== 'object' || scope.stage !== envelope.stage_id) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        `spv_dispatch expected_result MAP_READY requires scope.stage === stage_id, got ${JSON.stringify(scope?.stage)} vs ${JSON.stringify(envelope.stage_id)}`,
        [{ path: 'spv_dispatch.scope.stage', message: 'scope.stage must name the same Stage as stage_id' }],
      );
    }
  } else if (planRef === null) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      'spv_dispatch expected_result PLAN_READY requires a root-relative candidate_plan_ref',
      [{ path: 'spv_dispatch.candidate_plan_ref', message: 'The Plan branch verifies a candidate Thin Plan' }],
    );
  }
  return envelope;
}

/**
 * Fail-closed produce of the SEND content: validates the Brain's declared
 * §调度包 dispatch input through the single template declaration and returns
 * it UNTOUCHED — construct output always passes `validateSpvDispatchEnvelope`
 * and preserves every binding value byte for byte.
 */
export function constructSpvDispatchEnvelope(input: unknown): EnvelopePayload {
  return assertSpvDispatchClosedSet(input);
}

/** Receive-side check: the same template declaration is the sole schema source. */
export function validateSpvDispatchEnvelope(value: unknown): EnvelopePayload {
  return assertSpvDispatchClosedSet(value);
}