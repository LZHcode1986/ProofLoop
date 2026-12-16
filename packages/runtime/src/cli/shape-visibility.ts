/**
 * @proofloop/runtime — CLI shape visibility query surface (S57-B-T01 /
 * PO-S57-B-01, `delivery/stages/S57/plan.md`).
 *
 * ONE read-only query face: given `(surface, kind)` it reports that kind's
 * closed shape — every legal field name per layer, each field's requiredness,
 * each DECLARED enum field's closed value set and the unknown-field policy —
 * so a caller (Brain / role agent) can address a mechanical entry without
 * guessing.
 *
 * Closed-set single source (contracts §1.1 owner table / STATIC-49 ①):
 * this module holds NO literal field-name or kind list. Every member is READ
 * from the surface's one program owner at call time:
 *   - kind value domains: `MES_SEMANTIC_EVENT_CATALOG` /
 *     `EVIDENCE_FAMILY_KEYS` / `BOUNDARY_TYPES` / `ENVELOPE_KINDS` /
 *     `WORKFLOW_POINTER_ROWS` (the generated §3.1 all-row artifact);
 *   - field closed sets: `REQUEST_KNOWN_FIELDS_BY_DOMAIN.*`,
 *     catalog entry `caller_fields` / `required_caller_fields`,
 *     `MES_SEMANTIC_EVENT_BINDING_KEYS`, the publish module's exported closed
 *     layers + mode enums, `ENVELOPE_REGISTRY`'s linked field declaration, and
 *     the catalog entry's owner declaration links (`payload_field_declarations`
 *     → `GIT_INTEGRATION_RESULT_DECLARATION` / `FINDING_DISPOSITION_DECLARATIONS`,
 *     binding nesting → `MES_GIT_BASIS_FIELDS` / `AUTHORIZED_EXECUTION_BASIS_FIELDS`
 *     / `MES_EVIDENCE_*`).
 *
 * The only closed set this module owns is the SURFACE axis itself (the six
 * Authority surfaces) plus its own presentation vocabulary (layer ids /
 * presence verdicts / the typed refusal code): no other module declares them,
 * and they are not field-name or kind lists.
 *
 * Symbol-level read-only (STATIC-49 D5/D5a): every import is a declarative
 * constant (or a type); no imported binding — nor any of its members — is
 * called, aliased, spread or forwarded as an executable reference, and no
 * write-capable module is imported (`node:fs` / `node:child_process` / Git or
 * file writers). Reading a member as METADATA (iteration, `Object.entries`,
 * property reads) is the only access form used here, so the surface
 * structurally cannot write MES / Git / files, cannot route, and cannot emit a
 * next action.
 *
 * Requiredness model: a layer whose owner DECLARES a requiredness axis renders
 * it (`catalog required_caller_fields`, the envelope field declaration's
 * `presence`); for a layer whose owner only declares its closed key set (the
 * CLI request roots, the semantic-event binding, the publish binding, and the
 * publish payload union), requiredness is decided by the owner validator per
 * request, so the query reports `conditional` with an explicit note instead of
 * inventing a second presence table (no second literal source).
 *
 * Boundary-close two columns (S91-F-T01 / PO-S91-F-01): the `boundary-close`
 * request root alone also labels each field with the owner declared 必填 /
 * 禁填 column (`required` / `forbidden`), evaluated at query time from
 * `BOUNDARY_REQUEST_FIELD_PRESENCE_RULES` (which holds the validator's own
 * constants — `STAGE_REQUIRED_TYPES` / `EXACT_PATH_TYPES` / `ID_MESSAGE_TYPES` —
 * BY REFERENCE plus its per-type conditions). Fields outside the two columns
 * stay `conditional`, and the layer note states that per-request requiredness
 * remains the owner validator's judgment.
 *
 * Request root for `(evidence-publish, family)` (S93-D-T01 / PO-S93-D-01):
 * the layer reads the `evidence:publish` OPERATION closed set
 * (`REQUEST_KNOWN_FIELDS_BY_OPERATION`), never the `evidence` DOMAIN union —
 * the union also carries the read-only `evidence_basis` observation input of
 * `evidence read`, which is not a publish request field.
 *
 * Payload presentation for `(evidence-publish, family)` (Authority decision
 * D2): the payload layer prints the MECHANICAL UNION of every catalog entry's
 * `caller_fields` plus the authority conditional annotations (planning extras,
 * the acceptance-only `verification_result_ref` condition and the omitted
 * `publish_mode` default) and the publish request root's own condition notes
 * (`role_result` planning-verification-only, `review_report` review-only,
 * `expected_git_basis.head` = current HEAD); it never builds a
 * family → event_kind set and never prints a per-family event_kind subset.
 *
 * Nested closed sets (contracts §1.1 嵌套闭集条款; S84-A-T01): the three owner
 * declared nestings are rendered from the SAME owner declaration objects the
 * validators consume — the payload `integration_result` value declaration (with
 * its owner declared layer note, never presented as a forced closed set), the
 * binding `git_basis` / `authorized_execution_basis` / `evidence_binding` member
 * sets (incl. `evidence_refs` elements and `subject`), and the
 * `finding.disposition` `carrying_*` conditional presence + `carrying_binding`
 * enum. A declared presence FUNCTION stays `conditional`: the owner validator
 * decides per request, so no static required/optional verdict is invented.
 *
 * Accepted-Plan pointer provenance (S94-E repair F3 + S94 SR10 repair F1): a
 * dispatch field whose NAME the accepted Plan itself emits is a POINTER set read
 * from the Plan BINDING, and the answer states BOTH owner axes instead of one
 * branch — WHICH Plan (mode-conditional: the maintenance lane's mode reads the
 * recovery candidate, where the frozen accepted Plan is forbidden; the other
 * declared mode reads the digest-verified accepted Plan) and WHICH SCOPE (the
 * per-Task dispatch face takes that Task's bound pointers; a Slice-level
 * verification face takes the Slice-wide union its owner derivation consumes,
 * never one Plan Coverage row). Both are read from the face's own declarations,
 * and where a `(surface, kind)` answer cannot decide the REQUEST's mode the
 * answer says so.
 *
 * The `workflow` surface (contracts §1.1 / ADR-055) has NO request field layer:
 * it answers the kind's §3.1 row as `pointer: {read, owner}` verbatim from the
 * generated all-row artifact — no route, no dispatch mapping, no cue.
 */
import {
  MES_SEMANTIC_EVENT_CATALOG,
  MES_SEMANTIC_EVENT_BINDING_KEYS,
  MES_SEMANTIC_EVENT_BINDING_NESTED_FIELDS,
  MES_SEMANTIC_EVENT_KEYS,
} from '../mes/semantic-event';
import type {
  MesSemanticEventCatalogEntry,
  MesSemanticEventNestedFieldDeclaration,
  MesSemanticEventPayloadFieldDeclaration,
} from '../mes/semantic-event';
import { WORKFLOW_POINTER_ROWS } from '../mes/workflow-pointer-rows';
import { GIT_CLEANUP_ENTRY, GIT_CLEANUP_EVENT_KIND } from '../mes/semantic-event-git';
import { EVIDENCE_FAMILY_KEYS } from '../evidence/flow-evidence';
import {
  EVIDENCE_PUBLISH_EVENT_BINDING_FIELDS,
  EVIDENCE_PUBLISH_EXECUTION_MODE,
  EVIDENCE_PUBLISH_MODES,
  EVIDENCE_PUBLISH_PLANNING_PAYLOAD_FIELDS,
} from '../evidence/flow-evidence-publish';
import { ENVELOPE_KINDS, ENVELOPE_REGISTRY } from '../envelope/registry';
import type { EnvelopeFieldDeclaration, EnvelopeValueRule } from '../envelope/mechanism';
import { ROLE_DISPATCH_BY_KIND } from '../envelope/role-dispatch';
import type { RoleDispatchSide } from '../envelope/role-dispatch';
import {
  BOUNDARY_EXPECTED_WORKTREE_TARGETS,
  BOUNDARY_REQUEST_FIELD_PRESENCE_RULES,
  BOUNDARY_TYPES,
} from '../git-boundary';
import type { BoundaryType } from '../git-boundary';
import {
  FRONTEND_MERGE_BOUNDARY_TYPE,
  FRONTEND_MERGE_FORM_FIELD,
  FRONTEND_MERGE_FORM_FIELDS,
  FRONTEND_MERGE_FORMS,
} from '../frontend-merge';
import { STAGE_ARCHIVE_EXACT_REF_FIELDS, STAGE_ARCHIVE_REQUEST_KEYS } from '../stage-archive';
import { ACCEPTANCE_BASES } from '../stage-operation-authorization';
import { WOL_OPERATIONS, WOL_REQUEST_KEYS_BY_OPERATION } from '../wol';
import type { WolOperation } from '../wol';
import {
  JIT_READ_SET_DECLARATIONS,
  REPAIR_PACKET_DECLARATIONS,
  SLICE_PACKET_DECLARATIONS,
  WORK_PACKET_CALLERS,
  WORK_PACKET_EXECUTION_MODES,
} from '../execute/work-packet';
import { PLAN_PROOF_ENTITY_FIELDS } from '../mes/plan-entity-fields';
import type { PlanProofEntityKind } from '../mes/plan-entity-fields';
import { REQUEST_KNOWN_FIELDS_BY_DOMAIN, REQUEST_KNOWN_FIELDS_BY_OPERATION } from './proofloop-common';

/**
 * The six closed surfaces of the shape query (FR-022 / contracts §1.1). The
 * `wol` surface's kind value domain is the WOL operation closed set — exactly
 * two members, read from the WOL shell owner constant; the `workflow` surface's
 * kind value domain is the §3.1 all-row WHEN key set, read from the generated
 * pointer-row artifact.
 */
export const SHAPE_SURFACES = [
  'mes-materialize',
  'evidence-publish',
  'boundary-close',
  'envelope',
  'wol',
  'workflow',
] as const;
export type ShapeSurface = (typeof SHAPE_SURFACES)[number];

/**
 * The layer axis of one kind's shape (contracts §1.1 — a semantically fixed,
 * program-constant-free axis): the CLI request root, the semantic-event
 * binding, the caller payload and — for `wol stage-rotation` — the §2.6.1
 * exact authorization artifacts nested under the request root.
 */
export type ShapeLayerId = 'request-root' | 'binding' | 'payload' | 'authorization';

/**
 * Closed presence verdicts: declared required / declared optional / forbidden
 * by the owner declaration / decided by the owner validator per request.
 * `forbidden` is the owner-declared 禁填 column (S91-F-T01 / PO-S91-F-01); the
 * envelope mechanism declares the same verb for its own presence axis.
 */
export type ShapeFieldPresence = 'required' | 'optional' | 'conditional' | 'forbidden';

/**
 * The four value-delivery kinds of ONE field description (contracts §1.9
 * 「值交付」): a directly usable `value`, a call-time `source`, a field the
 * dispatcher must `author` itself, or a declared `gap` where the owner gives no
 * attribution. The vocabulary is this module's own presentation axis.
 */
export type ShapeFieldDelivery = 'value' | 'source' | 'author' | 'gap';

/** ONE field's value-delivery guidance (never a route, never a next action). */
export interface ShapeFieldHandoff {
  readonly delivery: ShapeFieldDelivery;
  readonly detail: string;
  /**
   * (S94-A-T02 rev 2 / contracts §1.9 「必填/条件必填」) The field's owner
   * declared PRESENCE CONDITION, evaluated from the declaration's own presence
   * predicate against each value of the discriminant's owner declared closure —
   * so the answer states which mode really requires the field and which mode
   * forbids it, instead of a bare "conditional".
   */
  readonly presence_condition?: {
    /** The declared discriminant field the presence predicate reads (derived, never copied). */
    readonly field: string;
    /** The owner declared discriminant value closure that was probed. */
    readonly values: readonly string[];
    readonly required_in: readonly string[];
    readonly forbidden_in: readonly string[];
    /** The closed member set of this field's OBJECT value, when the owner declares one. */
    readonly members?: readonly string[];
  };
}

/** One legal field of one layer. */
export interface ShapeFieldDescription {
  readonly name: string;
  readonly presence: ShapeFieldPresence;
  /** The field's closed enum value set — present ONLY when the owner declaration carries one. */
  readonly enum_values?: readonly string[];
  /**
   * The owner declared closed sub-members of this field's OBJECT value
   * (nested closed-set rendering; present only when the owner declares one).
   */
  readonly nested_fields?: readonly ShapeFieldDescription[];
  /** The owner declared closed member set of EACH element of this list field. */
  readonly element_fields?: readonly ShapeFieldDescription[];
  /**
   * (S94-A-T02 / contracts §1.9) The field's value-delivery guidance — present
   * only on a fillable Role DISPATCH skeleton, where the query must say whether
   * the value is fixed by the owner, readable at call time, authored by the
   * dispatcher, or a declared gap. Absent on every other surface/layer.
   */
  readonly handoff?: ShapeFieldHandoff;
}

/** One layer of a kind's closed shape. Unknown fields are never allowed on any surface. */
export interface ShapeLayerDescription {
  readonly layer: ShapeLayerId;
  readonly fields: readonly ShapeFieldDescription[];
  readonly unknown_fields_allowed: false;
  /** Closed enum value sets this layer's owner declares (empty when the owner declares none). */
  readonly closed_value_sets: readonly (readonly string[])[];
  /** Conditional-presentation annotations (never a route / next action). */
  readonly notes: readonly string[];
}

/** The closed shape of one `(surface, kind)`. */
export interface ShapeDescription {
  readonly surface: ShapeSurface;
  readonly kind: string;
  readonly layers: readonly ShapeLayerDescription[];
  readonly unknown_fields_allowed: false;
  /**
   * The `workflow` surface's §3.1 row projection (READ pointer + owner column,
   * verbatim from the generated all-row artifact). Absent on every surface that
   * renders request/binding/payload layers.
   */
  readonly pointer?: { readonly read: string; readonly owner: string };
  /**
   * (S94-A-T02 / contracts §1.9 「同源覆盖」) The Role handoff of a declared Role
   * work item: which role, which envelope kinds are the dispatch request and
   * which are the Result envelope, plus — on the DISPATCH side only — the
   * fillable skeleton. Present only for a kind the role dispatch pairing
   * declares, and produced only by this read-only query (never pushed).
   */
  readonly role_handoff?: ShapeRoleHandoff;
}

/**
 * ONE Role work item's handoff answer (contracts §1.9): the role, the two
 * sides, and the fillable dispatch skeleton. `skeleton` exists ONLY on the
 * dispatch side — the Result envelope it answers with is a different kind and
 * is never presented as something to fill.
 */
export interface ShapeRoleHandoff {
  /** The owner declared `config_agent` this role work item is dispatched to. */
  readonly role: string;
  /** Which side of the handoff the addressed kind is. */
  readonly side: RoleDispatchSide;
  /** The dispatch request kinds Brain fills and sends, with their delivery note. */
  readonly dispatch_request: { readonly kinds: readonly string[]; readonly note: string };
  /** The Result envelope kinds that work item returns, with their delivery note. */
  readonly result_envelope: { readonly kinds: readonly string[]; readonly note: string };
  /**
   * The fillable dispatch skeleton of the addressed dispatch kind: the CONSTRUCT
   * payload form — every owner declared field, in declaration order, and NO
   * discriminant key. `kind` is the envelope entry's own argument (never a
   * payload member, see the Host SEND boundary), so it is carried by the sibling
   * `kind` property and never appears inside `message`; what the query returns is
   * therefore exactly what the same-source `construct` accepts once the `null`
   * slots are filled. A field whose value is owner-fixed is pre-filled; every
   * other field is `null` — the skeleton never invents a value and never carries
   * explanation text.
   */
  readonly skeleton?: { readonly kind: string; readonly message: Record<string, unknown> };
}

/** Typed query outcome: the closed shape, or a typed refusal in the existing CLI input family. */
export type ShapeQueryResult =
  | { readonly ok: true; readonly description: ShapeDescription }
  | { readonly ok: false; readonly code: 'RUNTIME.INPUT_INVALID'; readonly message: string };

/**
 * Presence annotation for a layer whose owner declares only its closed key set:
 * the owner validator decides which of them the current request must carry.
 */
const PRESENCE_DECIDED_BY_OWNER =
  '该层 owner 只声明合法字段闭集；逐字段必填性由 owner 校验器按本次请求判定（presence: conditional，查询面不自建第二份必填性清单）';

/**
 * The honest caveat of the `boundary-close` request-root two columns
 * (contracts §1.1 boundary-close clause): the query guarantees the legal field
 * closed set PLUS the per-kind required / forbidden columns — never a complete
 * per-field requiredness answer for the current request, which stays the owner
 * validator's judgment (no second presence table is invented here).
 */
const BOUNDARY_PRESENCE_NOTE =
  '本层只保证 boundary 合法字段闭集与按 kind 的必填 / 禁填两列（presence: required 为必填列、presence: forbidden 为禁填列，两列均自 git-boundary 的 owner 常量与按 kind 声明派生）；两列之外，以及同一字段在特殊请求形态下的逐字段必填性，仍由 owner 校验器按本次请求判定（查询面不自建第二份必填性清单，也不声称这里是完整必填清单）';

/** Conditional annotation ① of the publish payload layer (Authority decision D2). */
const PUBLISH_EVENT_PAYLOAD_NOTE =
  '实际 payload 字段集由调用方提交的 event 决定——event 是调用方提供、没有闭集；本层字段名是全部 catalog entry caller_fields 的机械并集';

/**
 * Resolve ONE field name from an owner closed set by its declared name shape.
 * The query module never carries a literal member name (STATIC-49 ④): it asks
 * the owner set which field plays the role, and omits the clause when the owner
 * no longer declares such a field (an owner mutation follows through instead
 * of leaving a stale, hand-copied member behind).
 */
function ownerFieldEndingWithName(
  fields: ReadonlySet<string> | readonly string[] | undefined,
  suffix: string,
): string | undefined {
  if (fields === undefined) return undefined;
  for (const member of fields) {
    if (member.endsWith(suffix)) return member;
  }
  return undefined;
}

function ownerFieldEndingWith(
  byOperation: Readonly<Record<string, ReadonlySet<string>>>,
  operation: string,
  suffix: string,
): string | undefined {
  return ownerFieldEndingWithName(byOperation[operation], suffix);
}

/**
 * The publish Plan-basis member of the operation closed set, resolved from the
 * owner set at call time (never a second literal list): the `_basis` member
 * that is not the transaction-head `expected_*` one.
 */
function ownerPlanBasisField(
  byOperation: Readonly<Record<string, ReadonlySet<string>>>,
  operation: string,
): string | undefined {
  const fields = byOperation[operation];
  if (fields === undefined) return undefined;
  for (const member of fields) {
    if (member.endsWith('_basis') && !member.startsWith('expected_')) return member;
  }
  return undefined;
}

/**
 * The publish request-root CONDITION annotations (contracts §1.1
 * evidence-publish 呈现模型, PO-S93-D-01; S100-B-T01 / PO-S100-B-02 for the
 * verified-baseline vs transaction-HEAD split). This is presentation text, not
 * a second field/requiredness table: the field names are resolved from the
 * `evidence:publish` operation closed set at call time.
 */
function publishRequestRootConditionNotes(): string[] {
  const notes: string[] = [];
  const roleResult = ownerFieldEndingWith(REQUEST_KNOWN_FIELDS_BY_OPERATION, 'evidence:publish', '_result');
  if (roleResult !== undefined) {
    notes.push(
      `${roleResult} 是 NORMAL Planning 单段接纳发布的来源载体（family=planning）：一次发布内由该已接纳的 SPV 结果派生 PVR、PA 与唯一 plan-acceptance-support（PA → 该 PVR），publish_mode 省略时默认 acceptance（NORMAL 单段）——不得把先发布独立 PVR 或提交其 verification_result_ref 列为前置；历史 verification 双载体模式仅为已发布载体的只读兼容写入形态，同样要求真实已发布 PVR，未发布来源仍 typed 拒绝并零写入；其 git_basis.head 是 SPV 实际验证的 Plan 基线，须位于本次发布事务 HEAD 的 history 上（含相等，既有 git merge-base --is-ancestor 原语），且该基点上的 exact Plan blob SHA-256 必须等于 plan_digest——跨分支、不可达或摘要不符仍是既有 typed no-write`,
    );
  }
  const reviewReport = ownerFieldEndingWith(REQUEST_KNOWN_FIELDS_BY_OPERATION, 'evidence:publish', '_report');
  if (reviewReport !== undefined) {
    notes.push(
      `${reviewReport} 只用于 review family 的 Review PASS 发布（B2 / B3 同一受控提交的报告载体）；其他 family 携带会被现有校验器 typed 拒绝`,
    );
  }
  const planBasis = ownerPlanBasisField(REQUEST_KNOWN_FIELDS_BY_OPERATION, 'evidence:publish');
  if (planBasis !== undefined) {
    notes.push(
      `${planBasis}[].ref 是本次发布授权的 Plan 精确基点（ref + path + sha256）：NORMAL Planning 单段接纳发布中它记录 SPV 实际验证的 Plan 基线，可与发布事务 HEAD 不同（可早于该 HEAD），但必须位于该 HEAD 的 history 上（含相等）——链外 / 不可达基点仍是既有 BASIS_MISMATCH typed no-write；其 blob SHA-256 与 plan_digest、事务 HEAD 上同路径 blob 必须一致（PLAN_BLOB_MISMATCH 族）。同一 unit 的 PVR/PA durable git_basis.head 回读的正是这个验证基点，而不是事务 HEAD`,
    );
  }
  const expectedBasis = ownerFieldEndingWith(REQUEST_KNOWN_FIELDS_BY_OPERATION, 'evidence:publish', '_basis');
  if (expectedBasis !== undefined) {
    notes.push(
      `${expectedBasis}.head 是本次发布的事务 HEAD pin（与上述被验证的 Plan 基线是两个语义不同的字段，不能用 Plan 基线或候选 commit 顶替）：新发布必须是本次发布时的当前 HEAD（发布校验器 HEAD_MISMATCH 判据）；已部署 unit 的 byte-identical 精确重放（现有 exact replay 语义）先经既有幂等/冲突身份门判定，不被 HEAD 前移误拦——同一 identity + 同一内容 SHA-256 才幂等，且声明的基点仍须位于本 HEAD 的 history 上`,
    );
  }
  return notes;
}

// ---------------------------------------------------------------------------
// Layer renderers. Each one reads its owner constant at call time.
// ---------------------------------------------------------------------------

/**
 * Whether ONE kind is a member of an owner constant. Iteration (metadata
 * read) — never a member call — keeps this module symbol-level read-only.
 */
function presenceSetHas(set: ReadonlySet<BoundaryType>, kind: string): boolean {
  for (const member of set) if (member === kind) return true;
  return false;
}

/**
 * Evaluate the owner's declarative presence rules for ONE boundary kind and
 * return the two columns (必填 / 禁填). The rules hold the LIVE owner constants
 * BY REFERENCE, so a mutated constant moves the columns; this module never
 * enumerates a field name or kind of its own.
 */
function boundaryPresenceColumns(kind: string): { readonly required: string[]; readonly forbidden: string[] } {
  const required: string[] = [];
  const forbidden: string[] = [];
  for (const rule of BOUNDARY_REQUEST_FIELD_PRESENCE_RULES) {
    let isRequired = rule.required_always === true;
    let isForbidden = rule.forbidden_always === true;
    for (const set of rule.required_sets ?? []) if (presenceSetHas(set, kind)) isRequired = true;
    for (const set of rule.required_except_sets ?? []) if (!presenceSetHas(set, kind)) isRequired = true;
    for (const set of rule.forbidden_sets ?? []) if (presenceSetHas(set, kind)) isForbidden = true;
    for (const type of rule.required_types ?? []) if (type === kind) isRequired = true;
    for (const type of rule.forbidden_types ?? []) if (type === kind) isForbidden = true;
    for (const type of rule.forbidden_except_types ?? []) if (type !== kind) isForbidden = true;
    if (isRequired) required.push(rule.field);
    if (isForbidden) forbidden.push(rule.field);
  }
  return { required, forbidden };
}

/**
 * (S100-F-T01 / PO-S100-F-01; STATIC-40) The `expected_worktree` TARGET note of
 * ONE boundary kind: the ownership + value constraint is read from the Git
 * request owner's own declaration (`BOUNDARY_EXPECTED_WORKTREE_TARGETS`, total
 * over the boundary closed set) at call time — this module keeps no literal
 * kind, field name or second target list, so a kind the owner no longer
 * declares loses its note instead of leaving a stale copy behind.
 */
function boundaryExpectedWorktreeNote(kind: string): string | undefined {
  for (const [name, target] of Object.entries(BOUNDARY_EXPECTED_WORKTREE_TARGETS)) {
    if (name !== kind) continue;
    return target.expected_worktree;
  }
  return undefined;
}

/**
 * The CLI request-root layer of `boundary-close` (S91-F-T01 / PO-S91-F-01):
 * the legal field closed set from `REQUEST_KNOWN_FIELDS_BY_DOMAIN.boundary`,
 * labelled per field with the owner-derived 必填 / 禁填 column
 * (`presence: required` / `presence: forbidden`). Everything outside the two
 * columns stays `conditional`: the owner validator decides per request.
 */
/**
 * (S125-B-T01 / PO-S125-B-01) The `frontend-merge` TWO-form columns are rendered
 * from the ONE form declaration (`frontend-merge.ts#FRONTEND_MERGE_FORM_FIELDS`)
 * at call time: the read-only query and the request validator therefore can not
 * disagree about the required / forbidden members of `batch` / `adoption`, and
 * the discriminator's closed value set is the same owner constant.
 */
function frontendMergeFormNotes(kind: string): { readonly notes: string[]; readonly valueSets: (readonly string[])[] } {
  if (kind !== FRONTEND_MERGE_BOUNDARY_TYPE) return { notes: [], valueSets: [] };
  const notes: string[] = [];
  for (const entry of FRONTEND_MERGE_FORM_FIELDS) {
    notes.push(
      `形态 ${entry.form}（条件：request.${FRONTEND_MERGE_FORM_FIELD} = ${entry.form}）：必填 ${entry.required.join(', ')}；禁填 ${entry.forbidden.join(', ')}`,
    );
  }
  const forms: string[] = [];
  for (const form of FRONTEND_MERGE_FORMS) forms.push(form);
  return { notes, valueSets: [forms] };
}

function renderBoundaryRequestRootLayer(kind: string): ShapeLayerDescription {
  const columns = boundaryPresenceColumns(kind);
  const fields: ShapeFieldDescription[] = [];
  for (const name of REQUEST_KNOWN_FIELDS_BY_DOMAIN.boundary ?? []) {
    let presence: ShapeFieldPresence = 'conditional';
    for (const requiredName of columns.required) if (requiredName === name) presence = 'required';
    for (const forbiddenName of columns.forbidden) if (forbiddenName === name) presence = 'forbidden';
    fields.push({ name, presence });
  }
  const worktreeNote = boundaryExpectedWorktreeNote(kind);
  const forms = frontendMergeFormNotes(kind);
  const notes = worktreeNote === undefined ? [BOUNDARY_PRESENCE_NOTE] : [BOUNDARY_PRESENCE_NOTE, worktreeNote];
  return {
    layer: 'request-root',
    fields,
    unknown_fields_allowed: false,
    closed_value_sets: forms.valueSets,
    notes: [...notes, ...forms.notes],
  };
}

/** The CLI request-root closed field set of one domain (owner: `REQUEST_KNOWN_FIELDS_BY_DOMAIN`). */
function renderRequestRootLayer(domain: string): ShapeLayerDescription {
  const fields: ShapeFieldDescription[] = [];
  for (const name of REQUEST_KNOWN_FIELDS_BY_DOMAIN[domain] ?? []) fields.push({ name, presence: 'conditional' });
  return {
    layer: 'request-root',
    fields,
    unknown_fields_allowed: false,
    closed_value_sets: [],
    notes: [PRESENCE_DECIDED_BY_OWNER],
  };
}

/**
 * Render ONE owner declared nested field (name / requiredness / enum values /
 * closed sub-members) from the owner declaration object itself. A declared
 * presence FUNCTION stays `conditional` — the owner validator decides per
 * request, so the query never fabricates a static verdict (contracts §1.1
 * 嵌套闭集条款 ③: `carrying_*` must never render as static required/optional).
 */
function renderNestedDeclaration(declared: MesSemanticEventNestedFieldDeclaration): ShapeFieldDescription {
  let presence: ShapeFieldPresence = 'conditional';
  if (declared.presence === 'required' || declared.presence === 'optional') presence = declared.presence;
  let enumValues: string[] | undefined;
  if (declared.kind.kind === 'enum') {
    enumValues = [];
    for (const value of declared.kind.values) enumValues.push(value);
  }
  let nestedFields: ShapeFieldDescription[] | undefined;
  let elementFields: ShapeFieldDescription[] | undefined;
  if (declared.members !== undefined) {
    const members: ShapeFieldDescription[] = [];
    for (const member of declared.members) members.push(renderNestedDeclaration(member));
    if (declared.members_form === 'list-element') elementFields = members;
    else nestedFields = members;
  }
  return {
    name: declared.name,
    presence,
    ...(enumValues === undefined ? {} : { enum_values: enumValues }),
    ...(nestedFields === undefined ? {} : { nested_fields: nestedFields }),
    ...(elementFields === undefined ? {} : { element_fields: elementFields }),
  };
}

/** The semantic-event binding layer (owner: `MES_SEMANTIC_EVENT_BINDING_KEYS`). */
function renderMesBindingLayer(): ShapeLayerDescription {
  const fields: ShapeFieldDescription[] = [];
  for (const name of MES_SEMANTIC_EVENT_BINDING_KEYS) {
    let nested: ShapeFieldDescription[] | undefined;
    for (const link of MES_SEMANTIC_EVENT_BINDING_NESTED_FIELDS) {
      if (link.field !== name) continue;
      nested = [];
      for (const member of link.nested) nested.push(renderNestedDeclaration(member));
    }
    fields.push(
      nested === undefined ? { name, presence: 'conditional' } : { name, presence: 'conditional', nested_fields: nested },
    );
  }
  return {
    layer: 'binding',
    fields,
    unknown_fields_allowed: false,
    closed_value_sets: [],
    notes: [PRESENCE_DECIDED_BY_OWNER],
  };
}

/**
 * One payload field, enriched by the catalog entry's owner declaration links:
 *   - `attributes` supplies the owner declared ENUM metadata and the CONDITIONAL
 *     presence the owner declares through a presence function (the `carrying_*`
 *     condition) — a static declaration never overrides the catalog's own
 *     caller-field requiredness for this layer;
 *   - `nested` attaches the owner declared closed sub-members of this value.
 */
function renderMesPayloadField(
  entry: MesSemanticEventCatalogEntry,
  declarations: readonly MesSemanticEventPayloadFieldDeclaration[],
  name: string,
): ShapeFieldDescription {
  let presence: ShapeFieldPresence = entry.required_caller_fields.includes(name) ? 'required' : 'optional';
  let enumValues: string[] | undefined;
  let nestedFields: ShapeFieldDescription[] | undefined;
  for (const declaration of declarations) {
    if (declaration.field === name && declaration.nested !== undefined) {
      nestedFields = [];
      for (const member of declaration.nested) nestedFields.push(renderNestedDeclaration(member));
    }
    if (declaration.attributes === undefined) continue;
    for (const declared of declaration.attributes) {
      if (declared.name !== name) continue;
      if (declared.presence !== 'required' && declared.presence !== 'optional') presence = 'conditional';
      if (declared.kind.kind === 'enum') {
        enumValues = [];
        for (const value of declared.kind.values) enumValues.push(value);
      }
    }
  }
  return {
    name,
    presence,
    ...(enumValues === undefined ? {} : { enum_values: enumValues }),
    ...(nestedFields === undefined ? {} : { nested_fields: nestedFields }),
  };
}

/** The semantic-event payload layer (owner: the catalog entry's own caller field sets + declaration links). */
function renderMesPayloadLayer(entry: MesSemanticEventCatalogEntry): ShapeLayerDescription {
  const fields: ShapeFieldDescription[] = [];
  const notes: string[] = [];
  const declarations: readonly MesSemanticEventPayloadFieldDeclaration[] = entry.payload_field_declarations ?? [];
  for (const name of entry.caller_fields) fields.push(renderMesPayloadField(entry, declarations, name));
  for (const declaration of declarations) {
    for (const note of declaration.layer_notes ?? []) notes.push(note);
  }
  return { layer: 'payload', fields, unknown_fields_allowed: false, closed_value_sets: [], notes };
}

/**
 * The publish binding layer (owner: the publish module's exported binding layer
 * + its NORMAL-only execution mode constant).
 */
function renderEvidenceBindingLayer(): ShapeLayerDescription {
  const fields: ShapeFieldDescription[] = [];
  for (const name of EVIDENCE_PUBLISH_EVENT_BINDING_FIELDS) fields.push({ name, presence: 'conditional' });
  const executionModes: string[] = [];
  executionModes.push(EVIDENCE_PUBLISH_EXECUTION_MODE);
  return {
    layer: 'binding',
    fields,
    unknown_fields_allowed: false,
    closed_value_sets: [executionModes],
    notes: [PRESENCE_DECIDED_BY_OWNER],
  };
}

/**
 * The publish request-root layer: the `evidence:publish` OPERATION field source
 * (`REQUEST_KNOWN_FIELDS_BY_OPERATION`; contracts §1.1 owner table). It is
 * deliberately NOT the `evidence` DOMAIN union: that union also carries the
 * read-only `evidence_basis` observation input of `evidence read`, and listing
 * it here would present a read-only field as a legal publish input (PO-S93-D-01).
 */
function renderEvidenceRequestRootLayer(): ShapeLayerDescription {
  const fields: ShapeFieldDescription[] = [];
  for (const name of REQUEST_KNOWN_FIELDS_BY_OPERATION['evidence:publish'] ?? []) {
    fields.push({ name, presence: 'conditional' });
  }
  return {
    layer: 'request-root',
    fields,
    unknown_fields_allowed: false,
    closed_value_sets: [],
    notes: [PRESENCE_DECIDED_BY_OWNER, ...publishRequestRootConditionNotes()],
  };
}

/**
 * The publish payload layer: MECHANICAL union of every catalog entry's
 * `caller_fields` (never a static list, never a family → event_kind set) plus
 * the Authority conditional annotations, the acceptance-only source condition
 * and the converged publish enum.
 */
function renderEvidencePayloadLayer(): ShapeLayerDescription {
  const fields: ShapeFieldDescription[] = [];
  const seen = new Set<string>();
  for (const [, entry] of MES_SEMANTIC_EVENT_CATALOG.entries) {
    for (const name of entry.caller_fields) {
      if (seen.has(name)) continue;
      seen.add(name);
      fields.push({ name, presence: 'conditional' });
    }
  }
  const planningExtras: string[] = [];
  for (const name of EVIDENCE_PUBLISH_PLANNING_PAYLOAD_FIELDS) planningExtras.push(name);
  const publishModes: string[] = [];
  for (const mode of EVIDENCE_PUBLISH_MODES) publishModes.push(mode);
  const conditionNotes: string[] = [];
  const verificationRef = ownerFieldEndingWithName(EVIDENCE_PUBLISH_PLANNING_PAYLOAD_FIELDS, '_ref');
  const publishMode = ownerFieldEndingWithName(EVIDENCE_PUBLISH_PLANNING_PAYLOAD_FIELDS, '_mode');
  if (verificationRef === undefined) {
    // (S111-A-T01) The single-segment publish derives the PVR/PA/support from
    // the accepted role_result; a caller-assembled source ref is not a request
    // field at all (closed payload → unknown field typed no-write).
    conditionNotes.push(
      'acceptance 的来源由 role_result 承载；调用方拼装的 verification_result_ref 不是现行请求字段，不得携带（payload 出现即 unknown field typed 拒绝并零写入）',
    );
  }
  if (verificationRef !== undefined) {
    conditionNotes.push(
      `${verificationRef} 只在 family=planning 且 publish_mode 为 acceptance（省略 publish_mode 即默认 acceptance）时需要；verification publish 不得携带该字段`,
    );
  }
  if (publishMode !== undefined) {
    conditionNotes.push(`${publishMode} 省略时默认 acceptance；显式取值闭集为 ${publishModes.join(' | ')}`);
  }
  return {
    layer: 'payload',
    fields,
    unknown_fields_allowed: false,
    closed_value_sets: [publishModes],
    notes: [
      PUBLISH_EVENT_PAYLOAD_NOTE,
      `同一请求 family 为 planning 时额外接受 ${planningExtras.join(' 与 ')}，与校验器现有分派同源`,
      ...conditionNotes,
    ],
  };
}

/**
 * The single member of an owner declared enum, or `undefined` when the owner
 * declares more than one legal value (the query never picks a value itself).
 */
function singleDeclaredValue(rule: EnvelopeValueRule): string | undefined {
  if (rule.kind !== 'enum') return undefined;
  if (rule.values.length !== 1) return undefined;
  return rule.values[0];
}

/**
 * The declared author of a kind's fields — the dispatch caller of the
 * Brain → role handoff. It is read from the ONE owner declaration of a dispatch
 * caller (`WORK_PACKET_CALLERS`, the `caller` closure the Work Packet validates
 * against):
 *   - when the addressed kind declares a field whose single legal value IS that
 *     caller member, the declaration speaks directly;
 *   - when the kind declares no such field (the bounded repair packet carries no
 *     caller field), the SAME caller closure still owns the convention, so it is
 *     used instead of inventing an author;
 *   - a closure that is not a single member yields `undefined` — the honest gap
 *     (the query never guesses who writes a field).
 *
 * This attribution answers "the dispatching role writes this value itself". It is
 * therefore NEVER used for a dispatch face the owner declares RUNTIME-derived
 * (`runtimeDerivationOfKind`): there the value comes from existing facts, so the
 * field is reported as a `source` before this fallback is ever consulted.
 */
function declaredAuthorOf(fields: readonly EnvelopeFieldDeclaration[]): string | undefined {
  for (const declared of fields) {
    const declaredValue = singleDeclaredValue(declared.kind);
    if (declaredValue === undefined) continue;
    for (const declaredCaller of WORK_PACKET_CALLERS) {
      if (declaredCaller === declaredValue) return declaredValue;
    }
  }
  let author: string | undefined;
  for (const declaredCaller of WORK_PACKET_CALLERS) {
    if (author !== undefined) return undefined;
    author = declaredCaller;
  }
  return author;
}

/**
 * Whether the owner declares ONE dispatch face as RUNTIME-derived, and which
 * derivation entry it names (§1.9「值交付」/ Execute Flow `execute.task.start`):
 * the MES semantic-event catalog owns the statement that a payload face is
 * derived by the transaction layer instead of being caller-supplied, and its
 * `reused_oracles` names the derivation entry that does it. The face is matched
 * BY VALUE against that declaration — the query keeps no hand-copied kind or
 * field list, and a face nobody declares stays on the ordinary value-origin
 * rules below.
 *
 * Two declarations that disagree on the deriving oracle yield no invented name
 * (`oracle: undefined`): the answer then still reports the face as derived, but
 * names no entry it cannot prove.
 */
function runtimeDerivationOfKind(kind: string): { readonly oracle: string | undefined } | undefined {
  for (const [, entry] of MES_SEMANTIC_EVENT_CATALOG.entries) {
    if (!entry.runtime_derived_fields.includes(kind)) continue;
    let oracle: string | undefined;
    for (const candidate of entry.reused_oracles) {
      if (!candidate.startsWith('derive')) continue;
      if (oracle !== undefined && oracle !== candidate) return { oracle: undefined };
      oracle = candidate;
    }
    return { oracle };
  }
  return undefined;
}

/**
 * Whether the addressed dispatch face's field set IS one of the Work Packet
 * family's OWN declarations (`execute/work-packet.ts` owns the Slice-level and
 * bounded-repair packet schemas) — in which case the owner declares the face a
 * PROJECTION of the accepted Plan: the packet carries the Plan's own Slice /
 * Task block values (anchors, skills, stop conditions, scope, the Slice's
 * canonical Task-id set) instead of values the dispatcher invents.
 *
 * Membership is decided by the DECLARATION IDENTITY the envelope registry links,
 * so the query keeps no hand-copied kind or field list; the per-field value form
 * (list / nested object) then decides which fields the owner can only project.
 */
function acceptedPlanProjectionFaceOf(fields: readonly EnvelopeFieldDeclaration[]): boolean {
  if (fields === SLICE_PACKET_DECLARATIONS) return true;
  if (fields === REPAIR_PACKET_DECLARATIONS) return true;
  return false;
}

/**
 * The ONE declared field whose enum closure IS the owner declared execution-mode
 * closure (`WORK_PACKET_EXECUTION_MODES`). It is found BY VALUE, never by name:
 * the query asks the declaration which field carries the mode axis.
 */
function declaredModeFieldOf(fields: readonly EnvelopeFieldDeclaration[]): EnvelopeFieldDeclaration | undefined {
  for (const declared of fields) {
    if (declared.kind.kind !== 'enum') continue;
    let matches = declared.kind.values.length === WORK_PACKET_EXECUTION_MODES.length;
    for (const mode of WORK_PACKET_EXECUTION_MODES) {
      if (!declared.kind.values.includes(mode)) matches = false;
    }
    if (matches) return declared;
  }
  return undefined;
}

/**
 * The field's owner declared PRESENCE CONDITION, read from the declaration's own
 * presence predicate: the predicate is applied to each value of the discriminant
 * closure, so the reported required / forbidden sets are what the owner really
 * declares (the query neither restates nor guesses "NORMAL-only" / "maintenance
 * only"). A literal presence yields no condition; a conditional field whose
 * discriminant cannot be derived yields none either (an honest gap).
 */
function declaredPresenceCondition(
  declared: EnvelopeFieldDeclaration,
  fields: readonly EnvelopeFieldDeclaration[],
): ShapeFieldHandoff['presence_condition'] {
  if (typeof declared.presence === 'string') return undefined;
  const modeField = declaredModeFieldOf(fields);
  if (modeField === undefined) return undefined;
  const values: string[] = [];
  const requiredIn: string[] = [];
  const forbiddenIn: string[] = [];
  for (const mode of WORK_PACKET_EXECUTION_MODES) {
    values.push(mode);
    // The predicate IS the owner declaration (it arrives through `declared`);
    // applying it to a synthetic discriminant value only READS what it declares.
    const verdict = declared.presence({ [modeField.name]: mode });
    if (verdict === 'required') requiredIn.push(mode);
    if (verdict === 'forbidden') forbiddenIn.push(mode);
  }
  const members: string[] = [];
  if (declared.kind.kind === 'object') {
    for (const member of declared.kind.fields) members.push(member.name);
  }
  return {
    field: modeField.name,
    values,
    required_in: requiredIn,
    forbidden_in: forbiddenIn,
    ...(members.length === 0 ? {} : { members }),
  };
}

/** The member names an object field declares, in declaration order. */
function objectMembersOf(declared: EnvelopeFieldDeclaration): string[] {
  const members: string[] = [];
  if (declared.kind.kind === 'object') {
    for (const member of declared.kind.fields) members.push(member.name);
  }
  return members;
}

/**
 * Whether an object field's declared member set is a FACTUAL BINDING tuple: every
 * member is a reference / digest / count / id of state that ALREADY EXISTS (the
 * owner's frozen snapshot, forensic report, audit record). Such a value is read
 * from those facts — never authored afresh — whatever its presence rule says, so
 * this axis is projected independently of `presence` (a field that becomes
 * optional does not change where its value comes from).
 */
function isDeclaredFactualBinding(declared: EnvelopeFieldDeclaration): boolean {
  const members = objectMembersOf(declared);
  if (members.length === 0) return false;
  for (const member of members) {
    if (!/(_ref|_refs|_sha256|_digest|_count|_id)$/u.test(member)) return false;
  }
  return true;
}

/**
 * The mode under which THIS face's OWN declarations make a FACTUAL recovery
 * binding (the frozen / forensic / audit tuple) required — the maintenance
 * lane's execution mode, read by applying the owner's own presence predicate to
 * every declared mode value instead of naming the mode here (S94 SR10 repair F1).
 * `undefined` when this face declares no such field, or when more than one mode
 * makes one required: the axis is then undecidable from the declaration itself
 * and the answer says so rather than picking a branch.
 */
function factualBindingRequiredModeOf(
  fields: readonly EnvelopeFieldDeclaration[],
  modeField: EnvelopeFieldDeclaration,
): string | undefined {
  if (modeField.kind.kind !== 'enum') return undefined;
  const requiredIn: string[] = [];
  for (const value of modeField.kind.values) {
    let requiresFactualBinding = false;
    for (const declared of fields) {
      if (typeof declared.presence !== 'function') continue;
      if (!isDeclaredFactualBinding(declared)) continue;
      if (declared.presence({ [modeField.name]: value }) === 'required') requiresFactualBinding = true;
    }
    if (requiresFactualBinding) requiredIn.push(value);
  }
  return requiredIn.length === 1 ? requiredIn[0] : undefined;
}

/**
 * (S94 SR10 repair F1 / contracts §1.9「值交付」) WHICH Plan an accepted-Plan
 * pointer of ONE dispatch face is read from. The Authority owners make that
 * binding MODE-CONDITIONAL: the maintenance lane's mode reads the RECOVERY
 * CANDIDATE Plan and the frozen accepted Plan is explicitly forbidden as its
 * `plan_ref` (owner: `.agents/contracts/brain/automation/execution.md` mode
 * binding, enforced by the plan-reference rules of the work-packet / CV / Task
 * Result validators); every other declared mode reads the digest-verified
 * accepted Plan.
 *
 * Both branches are named from the face's OWN declared mode closure and decided
 * by the owners' own presence predicate (`factualBindingRequiredModeOf`), never
 * by a copied mode name. The query answers per `(surface, kind)`, while the mode
 * is a REQUEST value: so the answer states both branches and states that it does
 * not decide which one the current dispatch takes. A face whose own declarations
 * cannot carry the axis says exactly that instead of asserting one branch.
 */
function acceptedPlanOriginOf(fields: readonly EnvelopeFieldDeclaration[]): string {
  const modeField = declaredModeFieldOf(fields);
  if (modeField === undefined || modeField.kind.kind !== 'enum') {
    return '该面未声明执行模式判别字段，单一只读查询无法判定本次派发按哪一 mode 的 Plan 读取，取值时必须按本次派发实际的 Plan 绑定判断';
  }
  const modeNames: string[] = [];
  for (const value of modeField.kind.values) modeNames.push(value);
  const maintenanceMode = factualBindingRequiredModeOf(fields, modeField);
  const acceptedModes: string[] = [];
  if (maintenanceMode !== undefined) {
    for (const value of modeNames) if (value !== maintenanceMode) acceptedModes.push(value);
  }
  if (maintenanceMode === undefined || acceptedModes.length === 0) {
    return `该面自己声明的执行模式分支（${modeField.name} = ${modeNames.join(' / ')}）无法从 owner 声明判定哪一支读 recovery candidate Plan，单一只读查询不猜测，取值时按本次派发实际的 Plan 绑定判断`;
  }
  return `${modeField.name} = ${acceptedModes.join(' / ')} 读 digest-verified accepted Plan；${modeField.name} = ${maintenanceMode} 读 recovery candidate Plan（该 mode 下冻结的 accepted Plan 被 owner 明文禁止作为 Plan 引用）。${modeField.name} 是本次派发的请求值，查询面只列这两个分支、不判定本次派发取哪一支`;
}

/**
 * (S94 SR10 repair F1) The SCOPE of one accepted-Plan pointer set on ONE
 * dispatch face — decided by the face's OWN declaration identity, never by a
 * copied kind or field list:
 *   - the per-Task dispatch face (`execute/work-packet.ts`
 *     `JIT_READ_SET_DECLARATIONS`) carries THAT Task's bound pointers
 *     (`mes/accepted-plan-reader.ts` `projectTaskProofPointers`);
 *   - a Slice-level verification face takes the SLICE-WIDE union — every PO
 *     whose owning Task belongs to the Slice — which is exactly the set the CV
 *     owner's own derivation consumes (`mes/semantic-event-cv.ts`
 *     `deriveSliceBoundPoIds`).
 * Either way the value is a pointer SET derived from the Plan binding: never one
 * Plan Coverage row, and never a single Task projection standing in for the
 * Slice-wide set.
 */
function acceptedPlanPointerScopeOf(fields: readonly EnvelopeFieldDeclaration[]): string {
  if (fields === JIT_READ_SET_DECLARATIONS) {
    return '该面是 per-Task 的 JIT Read Set（owner: execute/work-packet.ts 的 JIT_READ_SET_DECLARATIONS），只取该 Task 自己绑定的同名字段指针（owner: mes/accepted-plan-reader.ts 的 Task 证明指针投影），不是 Plan Coverage 表的某一行';
  }
  return '该面是 Slice 级验证面：取整个 Slice 的并集——PO 的 owning Task 属于该 Slice 的都算（owner: mes/semantic-event-cv.ts 的 deriveSliceBoundPoIds 消费的同一派生），不是某个 Task 的单独投影，也不是 Plan Coverage 表的某一行';
}

/**
 * (S94-E repair F3 / contracts §1.9「值交付」) The accepted Plan PROOF-ENTITY kind
 * whose OWN declared field list carries a field of this name, or `undefined`.
 *
 * The accepted Plan owns the proof entities and their machine fields
 * (`packages/runtime/src/mes/plan-entity-fields.ts` is generated from
 * `.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read`);
 * a dispatch face carries POINTERS to them, never a value the dispatcher invents
 * (`packages/runtime/src/mes/accepted-plan-reader.ts` `projectTaskProofPointers`
 * projects a Task's bound `po_ids` from that Plan). So a dispatch field whose
 * NAME is one of those Plan-emitted fields is read from the accepted Plan — its
 * provenance is derived from the owner that already produces the value, not from
 * the field's spelling (`po_ids` ends in neither `_ref` nor `_basis`, and would
 * otherwise be reported as dispatcher-authored).
 *
 * Matched BY NAME against the owner declaration, so no dispatch kind or field
 * list is copied here and a Plan entity field that stops being emitted stops
 * widening provenance. The NAME match only says the Plan emits that name: the
 * value is the bound pointer SET of the Plan binding (see
 * `acceptedPlanOriginOf` / `acceptedPlanPointerScopeOf`), not that entity's row.
 */
function acceptedPlanEntityFieldOf(declared: EnvelopeFieldDeclaration): PlanProofEntityKind | undefined {
  const entityKinds = Object.keys(PLAN_PROOF_ENTITY_FIELDS) as PlanProofEntityKind[];
  for (const entityKind of entityKinds) {
    for (const entityField of PLAN_PROOF_ENTITY_FIELDS[entityKind]) {
      if (entityField.name === declared.name) return entityKind;
    }
  }
  return undefined;
}

/**
 * ONE field's VALUE-ORIGIN guidance — derived from the field's OWN declaration
 * (plus the owner statement that the face as a whole is Runtime-derived), and
 * deliberately blind to `presence`: where a value comes from does not depend on
 * whether this request requires it.
 *   - an owner-fixed single-value enum is a directly usable `value`;
 *   - an opaque binding / a `*_basis` / a `*_ref(s)` is a call-time `source`;
 *   - an object whose members are all existing-state refs / digests / counts is a
 *     factual binding read from those facts (`source`), never authored afresh;
 *   - a field whose NAME is one the accepted Plan itself emits (its proof-entity
 *     machine read field list) is a POINTER into that Plan — see
 *     `acceptedPlanEntityFieldOf` — so its value comes from the Plan's bound
 *     entities for the addressed Slice / Task and it is `source` too: the
 *     dispatching role transcribes nothing, whatever the caller convention says;
 *   - on a face the owner declares RUNTIME-derived, the remaining fields are
 *     `source` too: they are read from the accepted Plan / the current lane
 *     binding by that derivation entry, so the dispatching role writes none of
 *     them (`derived`), whatever the caller convention of other faces says;
 *   - on a Work Packet face whose owner declares it a PROJECTION of the accepted
 *     Plan (see `acceptedPlanProjectionFaceOf`), a list / nested-object field IS
 *     the Plan's own Slice / Task block value, so it is `source` too — it can
 *     never be reported as authored by the dispatcher, whatever the caller
 *     convention says;
 *   - on every other face the remaining fields are `author`-written by the
 *     declared caller, and with no declared caller the answer is the honest `gap`.
 */
function baseHandoffOf(
  declared: EnvelopeFieldDeclaration,
  author: string | undefined,
  derived: { readonly oracle: string | undefined } | undefined,
  projected: boolean,
  fields: readonly EnvelopeFieldDeclaration[],
): ShapeFieldHandoff {
  const single = singleDeclaredValue(declared.kind);
  if (single !== undefined) {
    return { delivery: 'value', detail: `owner 声明该字段只有一个合法取值（${single}），骨架直接填该值` };
  }
  if (declared.kind.kind === 'opaque') {
    return {
      delivery: 'source',
      detail: '绑定 / 通行码类取值：由调用时的当前受信绑定或实际结果提供，骨架不预填（§1.9 值交付）',
    };
  }
  if (declared.name.endsWith('_basis')) {
    return {
      delivery: 'source',
      detail: '调用时读取目标工作树的当前 Git basis（例如在目标 worktree 执行 git rev-parse HEAD），骨架不预填快照',
    };
  }
  if (declared.name.endsWith('_ref') || declared.name.endsWith('_refs')) {
    return {
      delivery: 'source',
      detail: '从当前 accepted Plan、已发布证据或当前 observation 的 exact ref 读取，骨架不预填',
    };
  }
  if (isDeclaredFactualBinding(declared)) {
    return {
      delivery: 'source',
      detail: `取值来自既有冻结 / 审计事实（成员：${objectMembersOf(declared).join(', ')}），按同一 recovery 绑定读取，不得现编`,
    };
  }
  // (S94-E repair F3 / S94 SR10 repair F1) A field the accepted Plan itself
  // emits (its OWN machine read field list) is a POINTER into that Plan: the
  // value is the Plan BINDING's pointer set, so the dispatching role writes none
  // of it. WHICH Plan that is depends on the dispatch's execution mode, and the
  // SCOPE of the set depends on the addressed verification — both are stated from
  // the face's own declarations by the two helpers below, never by a copied
  // dispatch field / kind list or a copied mode name (`po_ids` ends in neither
  // `_ref` nor `_basis`, and would otherwise be reported as dispatcher-authored).
  const planEntityField = acceptedPlanEntityFieldOf(declared);
  if (planEntityField !== undefined) {
    return {
      delivery: 'source',
      detail: `该字段名由 accepted Plan 自己的证明实体声明持有（${planEntityField}.${declared.name}），派发面只携带该 Plan 绑定的同名字段指针集合（不是该实体的某一行）：派发方不撰写、查询面不提供值。${acceptedPlanOriginOf(fields)}。指针集合的范围：${acceptedPlanPointerScopeOf(fields)}`,
    };
  }
  if (derived !== undefined) {
    // The owner declares this whole dispatch face Runtime-derived: the value is
    // read from the accepted Plan / the current lane binding by the named
    // derivation entry, so the dispatching role never authors it. No hand-copied
    // field list: the statement comes from the catalog declaration itself.
    return {
      delivery: 'source',
      detail:
        derived.oracle === undefined
          ? '该派发面的取值由 Runtime 从 digest-verified accepted Plan 与该 Task 的当前 lane binding 派生（派生入口由该派发面的 owner 声明持有），派发方不手填；查询面不提供值'
          : `该派发面的取值由 Runtime 的 ${derived.oracle} 从 digest-verified accepted Plan 与该 Task 的当前 lane binding 派生，派发方不手填；查询面不提供值`,
    };
  }
  if (projected) {
    // The owner declares this Work Packet face a projection of the accepted
    // Plan: a list / nested-object value is the Plan's own Slice / Task block
    // value (§1.9「值交付」: 可复用同名值从 accepted Plan 等可重读事实直接投影),
    // so the dispatching role transcribes nothing. No hand-copied field list: the
    // statement comes from the packet owner's declaration this face links.
    return {
      delivery: 'source',
      detail: '该字段是 accepted Plan 中该 Slice / Task 区块已有的同名取值（owner 声明该派发面为 Plan 投影），按 Plan 读取，派发方不撰写；查询面不提供值',
    };
  }
  if (author !== undefined) {
    return { delivery: 'author', detail: `由派发方撰写（owner 声明发放方为 ${author}），查询面不提供值` };
  }
  return {
    delivery: 'gap',
    detail: '该 owner 声明未给出作者归属（未声明 caller 闭集）；按 §1.9 列明缺口，不填猜测值',
  };
}

/**
 * ONE field's answer: the value-origin verdict (above) plus, for a conditionally
 * present field, the owner declared APPLICABILITY (which mode requires it, which
 * forbids it). The two axes are projected independently: turning a field optional
 * changes `required_in` / `forbidden_in`, never `delivery` (contracts §1.9
 * 「必填、条件必填」 + 「值交付」).
 */
function fieldHandoffOf(
  declared: EnvelopeFieldDeclaration,
  author: string | undefined,
  fields: readonly EnvelopeFieldDeclaration[],
  derived: { readonly oracle: string | undefined } | undefined,
  projected: boolean,
): ShapeFieldHandoff {
  const base = baseHandoffOf(declared, author, derived, projected, fields);
  const condition = declaredPresenceCondition(declared, fields);
  if (condition === undefined) return base;
  const requiredIn = condition.required_in.join(' / ');
  const forbiddenIn = condition.forbidden_in.join(' / ');
  let applicability: string;
  if (condition.required_in.length > 0) {
    applicability =
      condition.forbidden_in.length > 0
        ? `只在 ${condition.field} = ${requiredIn} 时必填、在 ${condition.field} = ${forbiddenIn} 时禁填`
        : `只在 ${condition.field} = ${requiredIn} 时必填`;
  } else {
    applicability =
      condition.forbidden_in.length > 0
        ? `owner 声明的 presence 谓词按请求判定（判别字段 ${condition.field}；没有任何必填模式，禁填模式为 ${forbiddenIn}）`
        : `owner 声明的 presence 谓词按请求判定（判别字段 ${condition.field}；当前声明下既非必填也非禁填）`;
  }
  return {
    delivery: base.delivery,
    detail: `${applicability}（由 owner 声明的 presence 谓词逐值判定，与取值归属互不影响）；${base.detail}`,
    presence_condition: condition,
  };
}

/**
 * The skeleton value of ONE declared field: owner-fixed value, nested shape, or
 * `null`. A conditional-presence field stays `null` even when its value is an
 * object: expanding it would put a mode-forbidden object into the default
 * skeleton, contradicting the condition the answer reports.
 */
function skeletonValueOf(declared: EnvelopeFieldDeclaration): unknown {
  const single = singleDeclaredValue(declared.kind);
  if (single !== undefined) return single;
  if (typeof declared.presence !== 'string') return null;
  if (declared.kind.kind === 'object') return skeletonValuesOf(declared.kind.fields);
  return null;
}


/** The skeleton values of a declared field set, in declaration order. */
function skeletonValuesOf(fields: readonly EnvelopeFieldDeclaration[]): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const declared of fields) values[declared.name] = skeletonValueOf(declared);
  return values;
}

/**
 * The fillable CONSTRUCT payload of one dispatch kind: every declared field, in
 * declaration order, and nothing else. The kind discriminant is deliberately NOT
 * injected: it is the envelope entry's own argument (the Host SEND boundary
 * states the same rule), so a `kind` key here would be an unknown payload field
 * that the same-source `construct` rejects.
 */
function skeletonMessageOf(fields: readonly EnvelopeFieldDeclaration[]): Record<string, unknown> {
  return skeletonValuesOf(fields);
}

/** The delivery note of the DISPATCH side (never a route or a next action). */
const ROLE_HANDOFF_DISPATCH_NOTE =
  '该信封是 Brain 构造并发送的派发请求：填写后必须经该 kind 的同源 construct 通过，发送内容只能是那一份（§3.2 A1）；骨架只在 Brain 已决定派发后按需查询取得，任何操作结果与 status 都不主动推送骨架';

/** The delivery note of the RESULT side (explicitly NOT a dispatch skeleton). */
const ROLE_HANDOFF_RESULT_NOTE =
  '该信封是该工作项返回给 Brain 的 Result 信封，不是派发请求：不要把 Result 信封当作派发骨架填写；它的字段闭集由它自己的 owner 声明持有';

/**
 * The Role handoff answer of ONE kind, or `undefined` when the kind is not a
 * declared Role work item's dispatch request or Result envelope.
 */
function roleHandoffOf(kind: string, fields: readonly EnvelopeFieldDeclaration[]): ShapeRoleHandoff | undefined {
  let role: string | undefined;
  let side: RoleDispatchSide | undefined;
  const dispatchKinds: string[] = [];
  const resultKinds: string[] = [];
  for (const [indexedKind, indexed] of Object.entries(ROLE_DISPATCH_BY_KIND)) {
    if (indexedKind !== kind) continue;
    role = indexed.role;
    side = indexed.side;
    for (const dispatchKind of indexed.binding.dispatch_kinds) dispatchKinds.push(dispatchKind);
    for (const resultKind of indexed.binding.result_kinds) resultKinds.push(resultKind);
  }
  if (role === undefined || side === undefined) return undefined;
  return {
    role,
    side,
    dispatch_request: { kinds: dispatchKinds, note: ROLE_HANDOFF_DISPATCH_NOTE },
    result_envelope: { kinds: resultKinds, note: ROLE_HANDOFF_RESULT_NOTE },
    ...(side === 'dispatch-request'
      ? { skeleton: { kind, message: skeletonMessageOf(fields) } }
      : {}),
  };
}

/**
 * The envelope payload layer (owner: the registry entry's linked field
 * declaration). `author` / `derived` / `projected` are supplied ONLY when the
 * kind is a Role dispatch request: then every rendered field also carries its
 * value-delivery guidance (contracts §1.9), derived from that same declaration
 * plus the owner statement of whether the face is Runtime-derived and/or a
 * projection of the accepted Plan.
 */
function renderEnvelopePayloadLayer(
  fields: readonly EnvelopeFieldDeclaration[],
  author: string | undefined,
  withHandoff: boolean,
  derived: { readonly oracle: string | undefined } | undefined,
  projectedFace: boolean,
): ShapeLayerDescription {
  const rendered: ShapeFieldDescription[] = [];
  for (const declared of fields) {
    const presence: ShapeFieldPresence =
      declared.presence === 'required' || declared.presence === 'optional' ? declared.presence : 'conditional';
    let enumValues: string[] | undefined;
    if (declared.kind.kind === 'enum') {
      enumValues = [];
      for (const value of declared.kind.values) enumValues.push(value);
    }
    // On a face the owner declares a projection of the accepted Plan, a
    // list / nested-object field carries the Plan's own Slice / Task block value,
    // so the dispatcher never authors it (see `acceptedPlanProjectionFaceOf`).
    const projected = projectedFace && (declared.kind.kind === 'list' || declared.kind.kind === 'object');
    const handoff = withHandoff ? { handoff: fieldHandoffOf(declared, author, fields, derived, projected) } : {};
    rendered.push(
      enumValues === undefined
        ? { name: declared.name, presence, ...handoff }
        : { name: declared.name, presence, enum_values: enumValues, ...handoff },
    );
  }
  return { layer: 'payload', fields: rendered, unknown_fields_allowed: false, closed_value_sets: [], notes: [] };
}

// ---------------------------------------------------------------------------
// Typed refusals (existing CLI input family; the legal closed set is named).
// ---------------------------------------------------------------------------

function copiedSurfaces(): string[] {
  const surfaces: string[] = [];
  for (const name of SHAPE_SURFACES) surfaces.push(name);
  return surfaces;
}

function copiedEventKinds(): string[] {
  const kinds: string[] = [];
  for (const [eventKind] of MES_SEMANTIC_EVENT_CATALOG.entries) kinds.push(eventKind);
  return kinds;
}

function copiedFamilyKeys(): string[] {
  const families: string[] = [];
  for (const family of EVIDENCE_FAMILY_KEYS) families.push(family);
  return families;
}

function copiedBoundaryTypes(): string[] {
  const boundaryTypes: string[] = [];
  for (const boundaryType of BOUNDARY_TYPES) boundaryTypes.push(boundaryType);
  return boundaryTypes;
}

function copiedEnvelopeKinds(): string[] {
  const kinds: string[] = [];
  for (const envelopeKind of ENVELOPE_KINDS) kinds.push(envelopeKind);
  return kinds;
}

function refuseUnknownSurface(surface: string): ShapeQueryResult {
  return {
    ok: false,
    code: 'RUNTIME.INPUT_INVALID',
    message: `unknown shape surface ${JSON.stringify(surface)} (closed surface set: ${copiedSurfaces().join(', ')})`,
  };
}

function refuseUnknownKind(surface: ShapeSurface, kind: string, legal: readonly string[]): ShapeQueryResult {
  return {
    ok: false,
    code: 'RUNTIME.INPUT_INVALID',
    message: `unknown kind ${JSON.stringify(kind)} for surface ${JSON.stringify(surface)} (closed kind set: ${legal.join(', ')})`,
  };
}

// ---------------------------------------------------------------------------
// Per-surface shape assembly.
// ---------------------------------------------------------------------------

function mesEntryOf(kind: string): MesSemanticEventCatalogEntry | undefined {
  for (const [eventKind, entry] of MES_SEMANTIC_EVENT_CATALOG.entries) {
    if (eventKind === kind) return entry;
  }
  return undefined;
}

function describeMesMaterialize(kind: string): ShapeQueryResult {
  const entry = mesEntryOf(kind);
  if (entry === undefined) return refuseUnknownKind('mes-materialize', kind, copiedEventKinds());
  return {
    ok: true,
    description: {
      surface: 'mes-materialize',
      kind,
      layers: [renderRequestRootLayer('mes'), renderMesBindingLayer(), renderMesPayloadLayer(entry)],
      unknown_fields_allowed: false,
    },
  };
}

function describeEvidencePublish(kind: string): ShapeQueryResult {
  let known = false;
  for (const family of EVIDENCE_FAMILY_KEYS) {
    if (family === kind) {
      known = true;
      break;
    }
  }
  if (!known) return refuseUnknownKind('evidence-publish', kind, copiedFamilyKeys());
  return {
    ok: true,
    description: {
      surface: 'evidence-publish',
      kind,
      layers: [renderEvidenceRequestRootLayer(), renderEvidenceBindingLayer(), renderEvidencePayloadLayer()],
      unknown_fields_allowed: false,
    },
  };
}

function describeBoundaryClose(kind: string): ShapeQueryResult {
  let known = false;
  for (const boundaryType of BOUNDARY_TYPES) {
    if (boundaryType === kind) {
      known = true;
      break;
    }
  }
  if (!known) return refuseUnknownKind('boundary-close', kind, copiedBoundaryTypes());
  return {
    ok: true,
    description: {
      surface: 'boundary-close',
      kind,
      layers: [renderBoundaryRequestRootLayer(kind)],
      unknown_fields_allowed: false,
    },
  };
}

function describeEnvelope(kind: string): ShapeQueryResult {
  let known = false;
  for (const envelopeKind of ENVELOPE_KINDS) {
    if (envelopeKind === kind) {
      known = true;
      break;
    }
  }
  if (!known) return refuseUnknownKind('envelope', kind, copiedEnvelopeKinds());
  for (const [registeredKind, registered] of Object.entries(ENVELOPE_REGISTRY)) {
    if (registeredKind !== kind) continue;
    const handoff = roleHandoffOf(kind, registered.fields);
    const isDispatchRequest = handoff !== undefined && handoff.side === 'dispatch-request';
    // A dispatch face the owner declares Runtime-derived is reported field by
    // field as a `source` (owner: the MES catalog's `runtime_derived_fields` and
    // the derivation entry its `reused_oracles` names) — the dispatching role
    // authors none of it, so the caller convention never applies there.
    const derived = isDispatchRequest ? runtimeDerivationOfKind(kind) : undefined;
    // A dispatch face whose owner declares it a PROJECTION of the accepted Plan
    // keeps its Plan-projected list / object fields as `source` even though the
    // caller closure names a dispatcher: the value already exists in the Plan.
    const projectedFace = isDispatchRequest && acceptedPlanProjectionFaceOf(registered.fields);
    return {
      ok: true,
      description: {
        surface: 'envelope',
        kind,
        layers: [
          renderEnvelopePayloadLayer(
            registered.fields,
            isDispatchRequest && derived === undefined ? declaredAuthorOf(registered.fields) : undefined,
            isDispatchRequest,
            derived,
            projectedFace,
          ),
        ],
        unknown_fields_allowed: false,
        ...(handoff === undefined ? {} : { role_handoff: handoff }),
      },
    };
  }
  // A kind in the closed kind set with no reachable declaration is a broken
  // link (S57-A-T01 owns it), never a silently empty shape.
  return refuseUnknownKind('envelope', kind, copiedEnvelopeKinds());
}

/** Copied WOL operation kinds (the surface's own kind value domain, owner constant). */
function copiedWolOperations(): string[] {
  const operations: string[] = [];
  for (const operation of WOL_OPERATIONS) operations.push(operation);
  return operations;
}

/** Conditional annotation of the `wol stage-rotation` authorization layer. */
const ARCHIVE_AUTHORIZATION_NOTE =
  'execution_authorization / opening 与 accepted_review_refs 的每个成员都是同一 {commit, path, sha256} exact-ref 闭集；具体取值与字节校验由受控归档 owner 持有（查询面不复制第二份 schema）';

/**
 * The CLI request-root closed set of ONE WOL operation (owner:
 * `REQUEST_KNOWN_FIELDS_BY_OPERATION`, itself derived from the forwarded owner
 * constants). The optional closed value sets are the owner's declared enums.
 */
function renderWolRequestRootLayer(
  operation: WolOperation,
  closedValueSets: readonly (readonly string[])[] = [],
): ShapeLayerDescription {
  const fields: ShapeFieldDescription[] = [];
  for (const [key, closed] of Object.entries(REQUEST_KNOWN_FIELDS_BY_OPERATION)) {
    if (key !== `wol:${operation}`) continue;
    for (const name of closed) fields.push({ name, presence: 'conditional' });
  }
  return {
    layer: 'request-root',
    fields,
    unknown_fields_allowed: false,
    closed_value_sets: closedValueSets,
    notes: [PRESENCE_DECIDED_BY_OWNER],
  };
}

/**
 * The §2.6.1 authorization-artifact layer of `wol stage-rotation` (owner: the
 * controlled archive's `STAGE_ARCHIVE_EXACT_REF_FIELDS` declaration consumed by
 * its request validator).
 */
function renderArchiveAuthorizationLayer(): ShapeLayerDescription {
  const fields: ShapeFieldDescription[] = [];
  for (const name of STAGE_ARCHIVE_EXACT_REF_FIELDS) fields.push({ name, presence: 'conditional' });
  return {
    layer: 'authorization',
    fields,
    unknown_fields_allowed: false,
    closed_value_sets: [],
    notes: [ARCHIVE_AUTHORIZATION_NOTE],
  };
}

/** The declared acceptance-basis closure of the archive/exit request (owner registry). */
function copiedAcceptanceBases(): string[] {
  const bases: string[] = [];
  for (const basis of ACCEPTANCE_BASES) bases.push(basis);
  return bases;
}

/**
 * Whether ONE operation forwards the given owner request root. The comparison is
 * an IDENTITY comparison against the owner declaration (never a copied name):
 * the WOL shell assigns the owner array itself, so a layer dispatch that
 * matches here is by construction the same closed set the owner validates.
 */
function forwardsOwnerRoot(operation: string, ownerRoot: readonly string[]): boolean {
  for (const [name, root] of Object.entries(WOL_REQUEST_KEYS_BY_OPERATION)) {
    if (name === operation && root === ownerRoot) return true;
  }
  return false;
}

/**
 * The two `wol` kinds (contracts §1.1 `wol` row / §1.2). Both forward the
 * EXISTING owner closed sets verbatim:
 *   - the operation that forwards the semantic-event request root renders the
 *     `mes-materialize` layers (request root / binding / cleanup-family
 *     payload) — the same owner, the same closed sets;
 *   - the operation that forwards the controlled archive request renders its
 *     root plus the §2.6.1 authorization-artifact layer.
 * No operation name, field name or kind value is copied into this module.
 */
function describeWol(kind: string): ShapeQueryResult {
  let known = false;
  for (const operation of WOL_OPERATIONS) {
    if (operation === kind) {
      known = true;
      break;
    }
  }
  if (!known) return refuseUnknownKind('wol', kind, copiedWolOperations());
  const operation = kind as WolOperation;
  if (forwardsOwnerRoot(operation, MES_SEMANTIC_EVENT_KEYS)) {
    const entry = mesEntryOf(GIT_CLEANUP_EVENT_KIND);
    if (entry === undefined) return refuseUnknownKind('wol', kind, copiedWolOperations());
    return {
      ok: true,
      description: {
        surface: 'wol',
        kind,
        layers: [renderWolRequestRootLayer(operation), renderMesBindingLayer(), renderMesPayloadLayer(entry)],
        unknown_fields_allowed: false,
      },
    };
  }
  if (forwardsOwnerRoot(operation, STAGE_ARCHIVE_REQUEST_KEYS)) {
    return {
      ok: true,
      description: {
        surface: 'wol',
        kind,
        layers: [
          renderWolRequestRootLayer(operation, [copiedAcceptanceBases()]),
          renderArchiveAuthorizationLayer(),
        ],
        unknown_fields_allowed: false,
      },
    };
  }
  // A kind in the closed operation set whose forwarded root is not a known
  // owner declaration is a broken link, never a silently empty shape.
  return refuseUnknownKind('wol', kind, copiedWolOperations());
}

/** Copied workflow pointer kinds (the surface's own kind value domain, generated artifact). */
function copiedWorkflowPointerKinds(): string[] {
  const kinds: string[] = [];
  for (const row of WORKFLOW_POINTER_ROWS) kinds.push(row.when);
  return kinds;
}

/**
 * The `workflow` surface (contracts §1.1 `workflow` row / ADR-055): the kind
 * value domain is the §3.1 all-row WHEN key set, and the answer is that row's
 * `pointer: {read, owner}` verbatim. There is NO request field layer (the
 * `layers` axis is empty), no cue, no route and no dispatch-action mapping.
 */
function describeWorkflow(kind: string): ShapeQueryResult {
  for (const row of WORKFLOW_POINTER_ROWS) {
    if (row.when !== kind) continue;
    return {
      ok: true,
      description: {
        surface: 'workflow',
        kind,
        layers: [],
        unknown_fields_allowed: false,
        pointer: { read: row.read, owner: row.owner },
      },
    };
  }
  return refuseUnknownKind('workflow', kind, copiedWorkflowPointerKinds());
}

/**
 * Answer one `(surface, kind)` shape query. Pure and read-only: no MES / Git /
 * file access, no route, no next action, no durable effect.
 */
export function describeShape(surface: string, kind: string): ShapeQueryResult {
  if (typeof surface !== 'string' || typeof kind !== 'string') {
    return refuseUnknownSurface(typeof surface === 'string' ? surface : String(surface));
  }
  if (surface === 'mes-materialize') return describeMesMaterialize(kind);
  if (surface === 'evidence-publish') return describeEvidencePublish(kind);
  if (surface === 'boundary-close') return describeBoundaryClose(kind);
  if (surface === 'envelope') return describeEnvelope(kind);
  if (surface === 'wol') return describeWol(kind);
  if (surface === 'workflow') return describeWorkflow(kind);
  return refuseUnknownSurface(surface);
}
