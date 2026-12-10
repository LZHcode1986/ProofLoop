/**
 * @proofloop/runtime — the ONE bounded work-item SUPPLY of the existing refusals
 * (S88-C-T01 / PO-S88-08, PO-S88-09, PO-S88-10, PO-S88-11; E2E-92 / E2E-94).
 *
 * Authority: `tech-spec/contracts.md` §1.8 (two-point interception + refusal
 * supply), §1.6 / §1.5 (the ONE current work-item query and its generated L2
 * artifact), `tech-spec/acceptance.md#/entities/E2E-92` / `#/entities/E2E-94`.
 *
 * What this module IS
 * -------------------
 * A PURE renderer plus the two COVERED ENTRY declarations of §1.8:
 *
 *   - `renderWorkItemRefusalSupply(query)` turns the successful output of the
 *     SAME read-only query (`mes/work-item-query.ts#queryCurrentWorkItem`) into
 *     the bounded supply text: the current work item id, the COMPLETE
 *     allowed-result closure, every per-result destination (route code + §3.1
 *     READ + carrier) and the applicable §3.1 reads. A waiting frontier keeps
 *     only its `pending (awaiting …)` marker — no destination.
 *   - the covered entry sets: the five progression event kinds of W1 (read from
 *     the existing semantic-event owner constants, never a second literal table)
 *     and the stage-progression dispatch kinds of C1.
 *
 * Consequences, all intended:
 *   - NO second work-item table, NO second result table and NO second
 *     currentness resolver: this module never reads MES/Git/files and never
 *     decides which item is current — it renders what the ONE query returned.
 *     A typed gap (genuine ambiguity / idle / missing field) renders NOTHING, so
 *     the original typed refusal keeps its own code and text (§1.8 停止条件).
 *   - The budget is enforced on the WHOLE supply: if the complete projection of
 *     this work item does not fit `WORK_ITEM_SUPPLY_LIMIT_BYTES` (including the
 *     newline that separates it from the original reason), the supply is
 *     omitted ENTIRELY. Members are never trimmed (§1.8「禁止裁剪补给成员」).
 *   - The supply is a read-only string: no fact, no durable field, no route and
 *     no dispatch. It does not make the caller's request legal either — the
 *     original refusal already happened.
 */
import type { WorkItemQueryResult } from './work-item-query';
import { HUMAN_REQUIRED_RESOLUTION_EVENT_KIND } from './semantic-event-human-required';
import { LANE_START_EVENT_KIND } from './semantic-event-lane';
import { PLANNING_ACCEPTANCE_EVENT_KIND } from './semantic-event-planning';
import { STAGE_REVIEW_EVENT_KIND } from './semantic-event-review';
import { PROJECT_READY_EVENT_KIND } from './semantic-event-terminal';

/**
 * §1.8 supply budget: the ACTUAL appended supply (current work item id, the
 * complete allowed-result closure, every per-result pointer + carrier and the
 * internal formatting overhead) must stay within 1KB UTF-8. The original typed
 * reason is kept independently and is NOT counted (§1.8 拒绝消息字段).
 */
export const WORK_ITEM_SUPPLY_LIMIT_BYTES = 1024;

/** The separator between the original typed reason and the supply (1 byte of overhead). */
export const WORK_ITEM_SUPPLY_SEPARATOR = '\n';

/**
 * §1.8 W1: the event kinds whose refusal is a Stage-transition control action.
 * Read from the EXISTING owner constants of each family (never a second list of
 * event names): Planning acceptance, lane start, Stage review, project terminal
 * and HUMAN_REQUIRED resolution. Pure Execute-internal writes are deliberately
 * absent — §1.8 excludes them from the supply.
 */
export const W1_PROGRESSION_EVENT_KINDS: readonly string[] = [
  PLANNING_ACCEPTANCE_EVENT_KIND,
  LANE_START_EVENT_KIND,
  STAGE_REVIEW_EVENT_KIND,
  PROJECT_READY_EVENT_KIND,
  HUMAN_REQUIRED_RESOLUTION_EVENT_KIND,
];

/** Is this event kind one of the §1.8 W1 Stage-transition control actions? */
export function isW1ProgressionEventKind(eventKind: string): boolean {
  return W1_PROGRESSION_EVENT_KINDS.includes(eventKind);
}

/**
 * §1.8 C1: the dispatch kinds that CONSTITUTE Stage progression — the Brain →
 * role dispatch of a candidate Plan, of the plan verification, of the Slice
 * code verification and of the Stage review. Result / packet / contribution
 * kinds are NOT progression dispatches (§1.8 收窄至真正受影响的控制动作).
 *
 * Real dispatches travel in the canonical Link send form
 * (`workflow.md` §5.1 step 2 / step 7): the first line is the Role Skill pointer
 * naming the target `config_agent`, and the dispatch packet follows WITHOUT a
 * `kind` discriminant (a registry kind is the entry's own argument, never a
 * payload field — see every dispatch declaration). So the Host can only judge a
 * real dispatch if it binds the owner-declared ROLE to the dispatch KIND: that
 * binding is declared here once, for the covered set, and consumed by both the
 * Host boundary and the tests (no second role registry, no second schema).
 */
export interface ProgressionDispatchBinding {
  /** The registry envelope kind that owns the dispatch's closed field closure. */
  readonly kind: string;
  /** The `config_agent` value the pointer line names (`workflow.md` §5.1 step 2). */
  readonly role: string;
}

/** The §1.8 C1 covered dispatches, each with the owner-declared role it is sent to. */
export const C1_PROGRESSION_DISPATCHES: readonly ProgressionDispatchBinding[] = [
  { kind: 'planner_dispatch', role: 'planner' },
  { kind: 'spv_dispatch', role: 'stage-plan-verifier' },
  { kind: 'cv_dispatch', role: 'code-verifier' },
  { kind: 'stage_reviewer_dispatch', role: 'stage-reviewer' },
];

/** Is this envelope kind a §1.8 C1 Stage-progression dispatch? */
export function isProgressionDispatchKind(kind: string): boolean {
  return C1_PROGRESSION_DISPATCHES.some((entry) => entry.kind === kind);
}

/**
 * The covered dispatch kind a Role Skill pointer addresses, or `undefined` when
 * the role is not a covered progression dispatch (worker / general / researcher /
 * prd / tech-spec and every other role stay outside §1.8's narrowed scope).
 */
export function progressionDispatchKindOfRole(role: string): string | undefined {
  return C1_PROGRESSION_DISPATCHES.find((entry) => entry.role === role)?.kind;
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/**
 * Project ONE successful query result into the bounded supply text, or
 * `undefined` when the supply cannot be rendered completely inside the budget.
 */
export function renderWorkItemRefusalSupply(query: WorkItemQueryResult): string | undefined {
  if (!query.ok) return undefined;
  // (S100-J-T01 / contracts §1.6 并行可运行集合) An ordered parallel
  // `runnable_slices[]` answer names NO single current item — the existing
  // single-item decidability rule applies, so there is nothing to supply.
  if (!('work_item' in query)) return undefined;
  const item = query.work_item;
  const lines: string[] = [`current work item: ${item.id}`];

  const closure = item.allowed_results;
  // (PO-S88-08) The closure is COMPLETE: either the owner constants' live
  // members or the L2 cell verbatim when the closure is not a code enum. It is
  // never narrowed to "the members that would have been legal here".
  lines.push(`allowed_results: ${closure.length > 0 ? closure.join(' | ') : (item.allowed_results_text ?? '')}`);

  const printed = new Set<string>();
  const pending: string[] = [];
  for (const view of item.per_result) {
    if (view.status === 'pending') {
      // (§1.6 / §1.8 pending) A waiting branch renders ONLY its status and the
      // role result it waits on — never a route code / READ / carrier.
      if (view.awaiting !== undefined && !pending.includes(view.awaiting)) pending.push(view.awaiting);
      continue;
    }
    const labels = (view.results ?? []).join(' | ');
    if (view.route_code !== undefined) {
      printed.add(view.route_code);
      lines.push(
        `per_result: ${labels} -> route_code: ${view.route_code}; read: ${view.read ?? ''}; handler: ${view.handler ?? ''}`,
      );
      continue;
    }
    if (view.pointer !== undefined) {
      lines.push(`per_result: ${labels} -> pointer: ${view.pointer}`);
    }
  }
  for (const awaiting of pending) {
    lines.push(`per_result: pending (awaiting ${awaiting}) — destination only after the result arrives`);
  }

  for (const pointer of query.pointers) {
    if (printed.has(pointer.when)) continue;
    lines.push(`read: ${pointer.when} -> ${pointer.read}; handler: ${pointer.owner}`);
  }

  const text = lines.join('\n');
  return byteLength(text) + byteLength(WORK_ITEM_SUPPLY_SEPARATOR) <= WORK_ITEM_SUPPLY_LIMIT_BYTES
    ? text
    : undefined;
}
