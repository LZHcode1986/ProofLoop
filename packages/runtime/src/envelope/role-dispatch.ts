/**
 * @proofloop/runtime — role → dispatch/result envelope pairing for the ON-DEMAND
 * fillable dispatch skeleton (S94-A-T02 / PO-S94-A-02).
 *
 * Authority (owners, not restated here):
 *   - `tech-spec/contracts.md#/entities/mes-active-handoff-contract` (§1.9
 *     「同源覆盖」: 角色侧工作项只在 Brain 确定派发后，按该工作项对应的
 *     envelope kind 经既有只读 `shape query` 取可填骨架；「值交付」 defines the
 *     four field-description kinds value / source / author / gap);
 *   - `tech-spec/contracts.md#/entities/dispatch-construction-receipt-contract`
 *     (§3.2 A1: 发送内容 = 通过同源 construct 与同一 validate 的那一份);
 *   - `tech-spec/acceptance.md#/entities/E2E-98`、`#/entities/STATIC-67`.
 *
 * What this module IS
 * -------------------
 * ONE declarative pairing: for a Role work item, which envelope kinds are the
 * DISPATCH REQUEST Brain constructs and sends, and which envelope kinds are the
 * RESULT envelope that work item returns. It does NOT declare a single field
 * name: field names / requiredness / enum closures stay in each kind's own
 * registry-linked declaration (`envelope/registry.ts` `fields`), and the shape
 * query renders the skeleton from that declaration at call time.
 *
 * Why the pairing has to be declared exactly once
 * -----------------------------------------------
 * The correspondence "this role work item is dispatched by THAT kind and answers
 * with THIS kind" is not derivable from a single declaration: a kind's field
 * declaration knows its own fields, not which other kind it answers. What IS
 * owner-derived is every MEMBER of an entry, so the entries below are DERIVED
 * rather than hand-picked (S94-E repair F1: a hand-kept pair list had silently
 * dropped the CV work item the mechanical Stage sequence declares as
 * `execute.cv-result`, so `cv_dispatch` answered no skeleton at all):
 *   - the Role id: the Work Packet's own `target_agent` closure for the worker,
 *     the §1.8 C1 dispatch binding for the CV and the Stage reviewer;
 *   - the DISPATCH kinds: the envelope kinds whose linked field declaration IS
 *     the Work Packet family's own declaration (worker), or the §1.8 C1 dispatch
 *     kind that owner binds to the role (CV / Stage reviewer);
 *   - the RESULT envelope kinds: the envelope kinds whose linked field
 *     declaration IS that Result's own owner declaration (`execute/task-result`
 *     for the Task Result, `execute/cv-result` for the CV Result), or the ONE
 *     sibling kind of the reviewer's own envelope family.
 * Which catalog Role work items exist stays with the mechanical Stage sequence
 * catalog: `s94-role-dispatch-skeleton.test.ts` derives its coverage from that
 * catalog on the `envelope` AND the `mes-materialize` surface, so a Role work
 * item addressed through its durable Result record is covered too.
 *
 * Boundary: pure declaration. No field list, no route / next action, no
 * dispatch, no write, no durable effect, and nothing is produced unless the
 * caller addresses the existing read-only `shape query`.
 */
import { ENVELOPE_KINDS, ENVELOPE_REGISTRY } from './registry';
import type { EnvelopeKind } from './registry';
import type { EnvelopeFieldDeclaration } from './mechanism';
import {
  JIT_READ_SET_DECLARATIONS,
  REPAIR_PACKET_DECLARATIONS,
  SLICE_PACKET_DECLARATIONS,
  WORK_PACKET_TARGET_AGENTS,
} from '../execute/work-packet';
import { WORKER_RESULT_DECLARATIONS } from '../execute/task-result';
import { CV_RESULT_DECLARATIONS } from '../execute/cv-result';
import { C1_PROGRESSION_DISPATCHES } from '../mes/work-item-refusal';

/** Which side of the handoff one envelope kind plays. */
export type RoleDispatchSide = 'dispatch-request' | 'result-envelope';

/** ONE Role work item's handoff pair (role identity + both envelope kind sets). */
export interface RoleDispatchBinding {
  /** The `config_agent` this role work item is dispatched to (owner declared). */
  readonly role: string;
  /** The envelope kinds Brain fills and sends to the role (the declared branches). */
  readonly dispatch_kinds: readonly EnvelopeKind[];
  /** The envelope kinds the role returns to Brain (its Result envelope). */
  readonly result_kinds: readonly EnvelopeKind[];
}

/** The ONE role a §1.8 C1 progression dispatch kind is sent to, or undefined. */
function progressionRoleOfDispatchKind(kind: string): string | undefined {
  for (const binding of C1_PROGRESSION_DISPATCHES) {
    if (binding.kind === kind) return binding.role;
  }
  return undefined;
}

/**
 * The worker role, read from the Work Packet's own `target_agent` closure — the
 * declaration the packet's `target_agent` field validates against.
 */
const WORKER_ROLE = WORK_PACKET_TARGET_AGENTS[0];

/**
 * The CV role, read from the §1.8 C1 dispatch binding of the `cv_dispatch` kind
 * — the same ONE owner declaration the Stage reviewer role is read from. The
 * mechanical Stage sequence declares this Role work item (`execute.cv-result`),
 * so leaving it out of the pairing silently drops a whole dispatch face.
 */
const CV_DISPATCH_KIND = 'cv_dispatch';
const CV_ROLE = progressionRoleOfDispatchKind(CV_DISPATCH_KIND);

/**
 * The Stage reviewer role, read from the §1.8 C1 dispatch binding of the
 * `stage_reviewer_dispatch` kind (the ONE owner declaration that binds a
 * progression dispatch kind to its role).
 */
const STAGE_REVIEWER_DISPATCH_KIND = 'stage_reviewer_dispatch';
const STAGE_REVIEWER_ROLE = progressionRoleOfDispatchKind(STAGE_REVIEWER_DISPATCH_KIND);

if (STAGE_REVIEWER_ROLE === undefined) {
  throw new Error(
    `the §1.8 C1 dispatch binding no longer declares ${STAGE_REVIEWER_DISPATCH_KIND}; the role dispatch pairing has no role to report`,
  );
}

/**
 * The envelope kinds whose LINKED field declaration IS one given owner
 * declaration (identity, never a copied name list): a hand-written kind links
 * its owner constant, a family-declared kind links its own schema's
 * `declaration.fields`, so this comparison follows the owner module instead of
 * restating its members here.
 */
function kindsDeclaredBy(declarations: readonly EnvelopeFieldDeclaration[]): EnvelopeKind[] {
  const kinds: EnvelopeKind[] = [];
  for (const kind of ENVELOPE_KINDS) {
    if (ENVELOPE_REGISTRY[kind].fields === declarations) kinds.push(kind);
  }
  return kinds;
}

/**
 * The dispatch envelope kinds the §1.8 C1 owner binds to ONE role — the ONE
 * existing declaration that pairs a Stage-progression dispatch kind with its
 * role. Read by value, so a rebind follows through instead of leaving a stale
 * kind behind.
 */
function progressionDispatchKindsOfRole(role: string | undefined): EnvelopeKind[] {
  const kinds: EnvelopeKind[] = [];
  if (role === undefined) return kinds;
  for (const binding of C1_PROGRESSION_DISPATCHES) {
    if (binding.role !== role) continue;
    for (const kind of ENVELOPE_KINDS) {
      if (kind === binding.kind) kinds.push(kind);
    }
  }
  return kinds;
}

/**
 * The ONE Result envelope kind a role answers with INSIDE the envelope family its
 * dispatch kinds belong to: the Stage Review family declares exactly the dispatch
 * request and the Result envelope, so the answer is read from the family
 * membership the registry states instead of from a copied kind name. A family
 * that declares several other kinds yields NOTHING (the answer then has to come
 * from that Result's own declaration, never from a guess).
 */
function siblingResultKindsOf(dispatchKinds: readonly EnvelopeKind[]): EnvelopeKind[] {
  const dispatch = dispatchKinds[0];
  if (dispatch === undefined) return [];
  const family = ENVELOPE_REGISTRY[dispatch].family;
  const siblings: EnvelopeKind[] = [];
  for (const kind of ENVELOPE_KINDS) {
    if (ENVELOPE_REGISTRY[kind].family !== family) continue;
    if (dispatchKinds.includes(kind)) continue;
    siblings.push(kind);
  }
  return siblings.length === 1 ? siblings : [];
}

/** Declare ONE derived Role work item; a member the owners no longer declare fails closed here. */
function declareRoleWorkItem(
  role: string | undefined,
  dispatchKinds: readonly EnvelopeKind[],
  resultKinds: readonly EnvelopeKind[],
  label: string,
): RoleDispatchBinding {
  if (role === undefined) {
    throw new Error(`the owner declarations no longer name the ${label} role; the role dispatch pairing has no role to report`);
  }
  if (dispatchKinds.length === 0) {
    throw new Error(`the owner declarations no longer back a dispatch request kind for the ${label} role`);
  }
  if (resultKinds.length === 0) {
    throw new Error(`the owner declarations no longer declare a Result envelope kind for the ${label} role`);
  }
  return { role, dispatch_kinds: dispatchKinds, result_kinds: resultKinds };
}

/**
 * The worker's dispatch branches: the Work Packet family's OWN declarations
 * (the Slice-level dispatch, the per-Task dispatch face it carries, and the
 * bounded repair packet) — found by declaration identity, never by name.
 */
const WORKER_DISPATCH_KINDS: readonly EnvelopeKind[] = [
  ...kindsDeclaredBy(SLICE_PACKET_DECLARATIONS),
  ...kindsDeclaredBy(JIT_READ_SET_DECLARATIONS),
  ...kindsDeclaredBy(REPAIR_PACKET_DECLARATIONS),
];

/**
 * The declared Role work items of the mechanical Stage sequence, one entry per
 * role — DERIVED from the owner declarations (role closure, dispatch kind
 * ownership, Result declaration identity / envelope family), see the module
 * header. What Brain sends and what the role answers with are read straight from
 * those owners; the field sets of every named kind are read from
 * `ENVELOPE_REGISTRY` at call time.
 */
export const ROLE_DISPATCH_BINDINGS: readonly RoleDispatchBinding[] = [
  declareRoleWorkItem(WORKER_ROLE, WORKER_DISPATCH_KINDS, kindsDeclaredBy(WORKER_RESULT_DECLARATIONS), 'worker'),
  declareRoleWorkItem(CV_ROLE, progressionDispatchKindsOfRole(CV_ROLE), kindsDeclaredBy(CV_RESULT_DECLARATIONS), 'CV'),
  declareRoleWorkItem(
    STAGE_REVIEWER_ROLE,
    progressionDispatchKindsOfRole(STAGE_REVIEWER_ROLE),
    siblingResultKindsOf(progressionDispatchKindsOfRole(STAGE_REVIEWER_ROLE)),
    'Stage reviewer',
  ),
];

/** One indexed kind: which role it belongs to and which side of the handoff it is. */
export interface RoleDispatchIndexEntry {
  readonly role: string;
  readonly side: RoleDispatchSide;
  readonly binding: RoleDispatchBinding;
}

/**
 * Index every declared kind of every binding by kind (dispatch side and result
 * side). Built from `ROLE_DISPATCH_BINDINGS` only; a kind claimed by two roles
 * or by both sides is a declaration defect and fails closed at load time.
 */
function indexRoleDispatchBindings(
  bindings: readonly RoleDispatchBinding[],
): Readonly<Record<string, RoleDispatchIndexEntry>> {
  const index: Record<string, RoleDispatchIndexEntry> = {};
  const claim = (kind: EnvelopeKind, side: RoleDispatchSide, binding: RoleDispatchBinding): void => {
    if (!(ENVELOPE_KINDS as readonly string[]).includes(kind)) {
      throw new Error(`role dispatch pairing names ${JSON.stringify(kind)}, which is not a registered envelope kind`);
    }
    const existing = index[kind];
    if (existing !== undefined) {
      throw new Error(
        `envelope kind ${JSON.stringify(kind)} is claimed twice by the role dispatch pairing (${JSON.stringify(existing.role)} ${existing.side} / ${JSON.stringify(binding.role)} ${side})`,
      );
    }
    index[kind] = { role: binding.role, side, binding };
  };
  for (const binding of bindings) {
    for (const kind of binding.dispatch_kinds) claim(kind, 'dispatch-request', binding);
    for (const kind of binding.result_kinds) claim(kind, 'result-envelope', binding);
  }
  return index;
}

/** The closed kind → (role, side) index of the declared Role work items. */
export const ROLE_DISPATCH_BY_KIND: Readonly<Record<string, RoleDispatchIndexEntry>> =
  indexRoleDispatchBindings(ROLE_DISPATCH_BINDINGS);
