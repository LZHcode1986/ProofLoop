/**
 * @proofloop/runtime — Planner message family single-source envelope
 * (S15-B-T01 / PO-S15-B-01).
 *
 * CANDIDATE_PLAN_READY is the Planner handoff Result of the Planning Flow.
 * Its canonical field-set / binding owner is `.agents/contracts/brain/automation/planning.md` §2.2 (the Planning Flow Contract); the planner Role Skill
 * references the same source and never copies the schema (STATIC-11 /
 * STATIC-37). This family module makes that owner declaration EXECUTABLE
 * through the S15-A-T01 envelope mechanism: ONE schema declaration executed
 * by ONE implementation providing both `construct` (Planner send side) and
 * `validate` (Brain receive side) — a single schema source, no second
 * hand-maintained field list.
 *
 * Closed set (planning.md §2.2 canonical, term by term):
 *   - `candidate_plan_ref`     — root-relative candidate Thin Plan ref,
 *     pre-accept (never labeled accepted);
 *   - `project_stage_map_ref`  — `delivery/project-stage-map.md#<stage-entry>`
 *     (same Git basis as the candidate Plan; Map body never enters the
 *     envelope);
 *   - `stage_id`               — canonical Stage ID;
 *   - `authority_refs`         — tech-spec-only refs
 *     (`tech-spec/architecture.md` | `contracts.md` | `acceptance.md`
 *     `#<section/entity>`); PRD refs never enter;
 *   - `git_basis`              — `{head: <40-hex>, branch: <stage branch>}`
 *     (same candidate basis shape as the SPV template `git_basis`);
 *   - `actionToken`            — opaque ephemeral dispatch/lane binding.
 *
 * The BRIDGE fields `delivery_cycle_id` / `plan_digest` are NOT envelope
 * fields: they are supplemental inputs the Brain carries when authorizing the
 * `planning.acceptance` semantic event (`packages/runtime/src/mes/
 * semantic-event-planning.ts` caller fields). Putting them (or any unknown
 * field) into this envelope fails closed.
 *
 * No MES writing, no routing, no dispatch: the module only declares a schema
 * and executes it (S15 Stage default discipline; entry no-write / no-route;
 * E2E-33).
 *
 * It also owns the Brain→Planner dispatch packet `planner_dispatch`
 * (S15-F-T01 / PO-S15-F-01): the canonical closed set is machine-derived,
 * term by term, from `.agents/contracts/brain/automation/planning.md` §2.1's existing
 * dispatch content items (no §2.1-unlisted content — no `target_agent` /
 * `caller` / `expected_result`), executed by the same mechanism as a
 * same-source construct/validate pair.
 */
import { defineEnvelopeSchema, declaredFieldNames } from './mechanism';
import type { EnvelopePayload } from './mechanism';
import { isCanonicalRootRelativeRef } from '../mes/binding';
import { isCanonicalStageId } from '@proofloop/kernel';

// ---------------------------------------------------------------------------
// Canonical closed sets (planning.md §2.2 declaration, term by term).
// ---------------------------------------------------------------------------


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

// ---------------------------------------------------------------------------
// CANDIDATE_PLAN_READY schema — one declaration, one executor (construct +
// validate through the S15-A-T01 mechanism).
// ---------------------------------------------------------------------------

export const CANDIDATE_PLAN_READY_SCHEMA = defineEnvelopeSchema({
  name: 'candidate_plan_ready',
  fields: [
    { name: 'candidate_plan_ref', presence: 'required', kind: { kind: 'check', check: isRootRelativeRef } },
    { name: 'project_stage_map_ref', presence: 'required', kind: { kind: 'check', check: isProjectStageMapRef } },
    { name: 'stage_id', presence: 'required', kind: { kind: 'check', check: isCanonicalStageIdField } },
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
        fields: [
          { name: 'head', presence: 'required', kind: { kind: 'check', check: isGitHead } },
          { name: 'branch', presence: 'required', kind: { kind: 'string' } },
        ],
      },
    },
    { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
  ],
});

// Closed-set descriptions derived from the SAME declaration the schema
// executes (S15-J-T01 / PO-S15-J-01) — no second hand-maintained field list.
/** Closed CANDIDATE_PLAN_READY top-level field-name set (planning.md §2.2). */
export const CANDIDATE_PLAN_READY_FIELDS = declaredFieldNames(CANDIDATE_PLAN_READY_SCHEMA);
/** Closed `git_basis` nested field-name set (planning.md §2.2). */
export const CANDIDATE_PLAN_READY_GIT_BASIS_FIELDS = declaredFieldNames(CANDIDATE_PLAN_READY_SCHEMA, 'git_basis');

/**
 * Fail-closed produce of the SEND content: validates the Planner's declared
 * input through the single §2.2 declaration and returns it UNTOUCHED —
 * construct output always passes `validateCandidatePlanReadyEnvelope` and
 * preserves every binding value byte for byte.
 */
export function constructCandidatePlanReadyEnvelope(input: unknown): EnvelopePayload {
  return CANDIDATE_PLAN_READY_SCHEMA.construct(input);
}

/** Receive-side check: the same §2.2 declaration is the sole schema source. */
export function validateCandidatePlanReadyEnvelope(value: unknown): EnvelopePayload {
  return CANDIDATE_PLAN_READY_SCHEMA.validate(value);
}

// ---------------------------------------------------------------------------
// PLANNER_DISPATCH — the Brain→Planner dispatch packet (planning.md §2.1,
// S15-F-T01 / PO-S15-F-01).
//
// planning.md §2.1 is the unique owner of the Planner dispatch content: the
// Brain passes only the current target / binding / fact refs / mutation
// boundary. The six fields below derive, term by term, from the §2.1 dispatch
// content items — one field each, no merge, no split, no §2.1-unlisted
// content (no `target_agent` / `caller` / `expected_result`):
//   - `project_root`           — current target (canonical trust root);
//   - `project_stage_map_ref`  — active Map target/path
//     (`delivery/project-stage-map.md#<stage-entry>`);
//   - `authority_refs`         — canonical Authority refs (tech-spec-only);
//   - `git_basis`              — current MES/Git facts / Git basis
//     (`{head, branch}`, same candidate basis shape as §2.2);
//   - `write_paths`            — Planner write paths (mutation boundary,
//     root-relative refs);
//   - `actionToken`            — opaque ephemeral dispatch/lane binding.
// ---------------------------------------------------------------------------


export const PLANNER_DISPATCH_SCHEMA = defineEnvelopeSchema({
  name: 'planner_dispatch',
  fields: [
    { name: 'project_root', presence: 'required', kind: { kind: 'string' } },
    { name: 'project_stage_map_ref', presence: 'required', kind: { kind: 'check', check: isProjectStageMapRef } },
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
        fields: [
          { name: 'head', presence: 'required', kind: { kind: 'check', check: isGitHead } },
          { name: 'branch', presence: 'required', kind: { kind: 'string' } },
        ],
      },
    },
    {
      name: 'write_paths',
      presence: 'required',
      kind: { kind: 'list', element: { kind: 'check', check: isRootRelativeRef } },
    },
    { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
  ],
});

// Closed-set descriptions derived from the SAME declaration the schema
// executes (S15-J-T01 / PO-S15-J-01).
/** Closed PLANNER_DISPATCH top-level field-name set (planning.md §2.1). */
export const PLANNER_DISPATCH_FIELDS = declaredFieldNames(PLANNER_DISPATCH_SCHEMA);
/** Closed `git_basis` nested field-name set (planning.md §2.1). */
export const PLANNER_DISPATCH_GIT_BASIS_FIELDS = declaredFieldNames(PLANNER_DISPATCH_SCHEMA, 'git_basis');

/**
 * Fail-closed produce of the SEND content: validates the Brain's declared
 * §2.1 dispatch input through the single §2.1 declaration and returns it
 * UNTOUCHED — construct output always passes `validatePlannerDispatchEnvelope`
 * and preserves every binding value byte for byte.
 */
export function constructPlannerDispatchEnvelope(input: unknown): EnvelopePayload {
  return PLANNER_DISPATCH_SCHEMA.construct(input);
}

/** Receive-side check: the same §2.1 declaration is the sole schema source. */
export function validatePlannerDispatchEnvelope(value: unknown): EnvelopePayload {
  return PLANNER_DISPATCH_SCHEMA.validate(value);
}