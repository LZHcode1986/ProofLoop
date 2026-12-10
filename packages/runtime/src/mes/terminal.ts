/**
 * @proofloop/runtime — MES terminal / Review relation closure helpers
 * (S04-B-T01).
 *
 * Machine-closed predicates and pure relational-closure functions for the
 * S04 terminal machinery, consumed by the ONLY durable write boundary
 * (MesSnapshotStore.write):
 *
 *   - `isDurableAcceptedStageSupport(fact)` — exact field-presence predicate
 *     deciding whether a `stage` fact is a durable accepted-stage support:
 *     kind=="stage" + canonical Stage scope + accepted plan_binding +
 *     complete closed per-fact git_basis (head 40-hex / branch non-empty /
 *     worktree canonical root-relative, the trust-root `.` legal) +
 *     non-empty result_ref + created_by: brain. No label / heuristic —
 *     every field is decided by exact machine closure.
 *   - `verifyProjectReadySupportError(projectReady, resultingFacts)` — every
 *     Stage of the closed `planned_stage_ids` set (ascending canonical form)
 *     must be COVERED by a durable accepted-stage support of the SAME cycle in
 *     the SAME persisted result set (submitted ∪ retained facts), and that
 *     support cohort must carry no duplicate Stage ID: missing / duplicate /
 *     unsorted / malformed return a fail-closed message. (S49-B-T01 /
 *     PO-S49-B-02) An EXTRA same-cycle support is NOT a failure — the support
 *     set is a superset obligation, never set equality (ruling C2 retires the
 *     cycle-wide extra-support rejection). Per-fact git_basis values are NEVER
 *     compared across facts — each durable fact carries its own verified basis
 *     (different heads are legal, as the existing S01/S02/S03 accepted stage
 *     supports show) and the terminal relation binds by the planned-set support
 *     obligation only (closure item 1 / item 4, .agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary / §5.1).
 *   - `resolveFindingDispositionRefError(disposition, resultingFacts)` — the
 *     disposition's `finding_ref` must resolve by EXACT fact_id to exactly
 *     one durable `finding` fact in the SAME persisted result set (which
 *     includes the retained durable `finding` / `finding_disposition`
 *     relation facts); missing / ambiguous / non-finding resolution returns
 *     a fail-closed message (STATIC-29 Review→Finding unique mapping).
 *
 * The helpers are pure functions over validated MES fact envelopes: they
 * never read the store, the Project Stage Map, MES status, or any
 * transport/session state (E2E-06 / STATIC-29 / .agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary §5.1
 * §7). MES never reads or generates the Map — the planned set is expressed
 * through the fact payload by Brain.
 */
import { CANONICAL_STAGE_ID_RE } from '@proofloop/kernel';
import {
  duplicateAcceptedStageSupportError,
  isDurableAcceptedStageSupport,
  verifyProjectReadySupportError,
  verifyProjectReadyPlanShapeError,
} from './cycle';
import { resolveHumanRequiredResolutionLegalityError } from './human-required-oracle';
import type { MesFactEnvelope } from './types';

/**
 * (S23-D-T01 / B3) The support-closure owners moved to `./cycle`; this module
 * keeps the historical public value API as a re-export of that ONE
 * implementation (a value re-export from a module with no back edge — `cycle`
 * never imports `terminal`). The values are NOT turned into types: `store`,
 * `status` and `evidence` still call them.
 */
export { duplicateAcceptedStageSupportError, isDurableAcceptedStageSupport, verifyProjectReadyPlanShapeError, verifyProjectReadySupportError };

/**
 * Durable unique resolution for a `finding_disposition.finding_ref`
 * (S04-B-T01 / PO-S04-B-03, STATIC-29 Review→Finding unique mapping,
 * .agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary / §2.2.3 / §7).
 *
 * The ref must resolve by EXACT fact_id to exactly one durable `finding`
 * fact in the SAME persisted result set (`resultingFacts` = submitted ∪
 * retained facts — retained durable `finding` / `finding_disposition`
 * relation facts are part of it). Missing (no fact with that fact_id),
 * ambiguous (more than one fact shares the fact_id) and non-finding
 * resolutions fail closed no-write; the mapping is deterministic and
 * restart-rebuildable from the same durable facts.
 *
 * @returns `undefined` when the mapping is unique and closed, or a
 *   fail-closed message.
 */
export function resolveFindingDispositionRefError(
  disposition: MesFactEnvelope,
  resultingFacts: readonly MesFactEnvelope[],
): string | undefined {
  const ref = disposition.finding_ref;
  if (typeof ref !== 'string' || ref.length === 0) {
    return 'finding_disposition requires a non-empty finding_ref';
  }
  const matches = resultingFacts.filter((fact) => fact.fact_id === ref);
  if (matches.length === 0) {
    return `finding_ref ${JSON.stringify(ref)} does not resolve to a durable finding fact in the persisted result set (missing support)`;
  }
  if (matches.length > 1) {
    return `finding_ref ${JSON.stringify(ref)} is ambiguous: ${matches.length} facts share the fact_id (unique resolution required)`;
  }
  const target = matches[0];
  if (target.fact_kind !== 'finding') {
    return `finding_ref ${JSON.stringify(ref)} resolves to fact ${JSON.stringify(target.fact_id)} with kind ${JSON.stringify(target.fact_kind)} — expected a durable finding fact`;
  }
  return undefined;
}

/**
 * (A4 / .agents/contracts/brain/automation/runtime.md#/entities/human-required-condition) Binding-critical resolution validation for a
 * `human_required_resolution` fact over the WHOLE resulting set (submitted
 * ∪ retained facts).
 *
 *   - `source_finding_ref` must exact-resolve by fact_id to exactly one
 *     durable `finding` fact (missing / ambiguous / non-finding fail closed);
 *   - `source_disposition_ref` must exact-resolve by fact_id to exactly one
 *     durable `finding_disposition` fact D, and D must be a QUALIFYING
 *     disposition: D.finding_disposition = ACCEPTED, D.accepted_route_code
 *     = USER_DECISION_REQUIRED, D.finding_ref === resolution.source_finding_ref
 *     (the resolution closes the Finding-level HUMAN_REQUIRED condition that
 *     D opened; a resolution whose disposition does not qualify, or whose
 *     disposition belongs to a different Finding, fails closed);
 *   - a Finding has AT MOST ONE valid resolution outcome: if the resulting
 *     set already contains another `human_required_resolution` with the same
 *     `source_finding_ref`, the conflict fails closed (no insertion order /
 *     newest-wins winner).
 *
 * REPLAN target PA atomicity (resolution + fresh PLAN_ACCEPTANCE in the same
 * semantic transaction, same Stage/cycle, fresh PVR support, supersedes the
 * pre-transaction tip, unique current tip) is validated in transaction.ts
 * where the submitted set and the generation graph are both available.
 *
 * @returns `undefined` when the mapping is unique and closed, or a
 *   fail-closed message.
 */
export function resolveHumanRequiredResolutionError(
  resolution: MesFactEnvelope,
  resultingFacts: readonly MesFactEnvelope[],
): string | undefined {
  // (Reviewer Finding 1) The write boundary and the read projections must
  // consume the SAME resolution-legality predicate: exact source refs, a
  // historically-valid qualifying origin disposition (binding identity /
  // PVR-PA closure / stage-cycle match), shared classification == USER_DECISION_REQUIRED,
  // and one-outcome conflict closure. Delegated to the shared oracle so a
  // malformed / ghost-bound resolution can never be accepted by one seam and
  // rejected by another.
  return resolveHumanRequiredResolutionLegalityError(resolution, resultingFacts);
}


/**
 * Machine-closed terminal succession graph validation (S06-D-T01 /
 * PO-S06-D-02, .agents/contracts/brain/automation/execution.md#/entities/stage-readiness / current-terminal-currentness-oracle /
 * delivery-cycle-semantics / STATIC-30 / E2E-06 / E2E-23).
 *
 * Over the WHOLE resulting set (submitted ∪ retained facts) every
 * cycle-bearing `project_ready` terminal (top-level `delivery_cycle_id`
 * present) must be joinable into ONE acyclic successor chain:
 *
 *   - repeated cycle: two DIFFERENT terminals never share a
 *     `delivery_cycle_id` (each cycle terminates exactly once);
 *   - each non-null `supersedes_project_ready_ref` resolves by EXACT
 *     fact_id to a legal cycle-bearing `project_ready` terminal with a
 *     DIFFERENT `delivery_cycle_id`; self-reference, missing target and
 *     non-terminal / no-cycle-legacy target fail closed;
 *   - duplicate target (branch): two terminals never reference the same
 *     predecessor fact_id;
 *   - directed cycle: following supersedes edges must terminate;
 *   - unique tip: exactly ONE cycle-bearing terminal is not referenced as
 *     a predecessor by any other terminal (the current chain tip); zero
 *     or multiple tips (disjoint chains) fail closed.
 *
 * A `legacy_cycle_anchor` (cycle-bearing, `supersedes_project_ready_ref`
 * omitted) is a read-only compatibility chain root; a newly written chain
 * root carries `null`. No-cycle legacy terminals are history-only and never
 * join the chain. The check is deterministic from the durable facts alone:
 * restart / rehydrate rebuilds the same chain and tip.
 *
 * @returns `undefined` when every discoverable relation closes, or a
 *   fail-closed message (the consuming write boundary wraps it into its
 *   typed no-write error before snapshot replacement).
 */
export function verifyProjectReadySuccessionGraphError(
  resultingFacts: readonly MesFactEnvelope[],
): string | undefined {
  const byId = new Map<string, MesFactEnvelope>();
  for (const fact of resultingFacts) byId.set(fact.fact_id, fact);
  const cycleBearer = (fact: MesFactEnvelope): boolean =>
    fact.fact_kind === 'project_ready' &&
    typeof fact.delivery_cycle_id === 'string' &&
    fact.delivery_cycle_id.length > 0;
  const terminals = resultingFacts.filter(cycleBearer);
  if (terminals.length === 0) return undefined; // no cycle-bearing terminal — nothing to chain

  // 1) Repeated cycle id: every cycle terminates exactly once.
  const cycleOwner = new Map<string, string>();
  for (const fact of terminals) {
    const cycle = fact.delivery_cycle_id!;
    const prior = cycleOwner.get(cycle);
    if (prior !== undefined && prior !== fact.fact_id) {
      return `repeated delivery_cycle_id ${JSON.stringify(cycle)} across project_ready terminals ${JSON.stringify(prior)} and ${JSON.stringify(fact.fact_id)}（RESULT_INVALID：每 cycle 只能有一个 terminal）`;
    }
    cycleOwner.set(cycle, fact.fact_id);
  }

  // 2) Successor edges: non-null supersedes refs resolve by exact fact_id to
  //    a legal cycle-bearing terminal with a DIFFERENT delivery_cycle_id; a
  //    predecessor is referenced at most once (no branch).
  const referencedPredecessors = new Map<string, string>();
  for (const fact of terminals) {
    const ref = fact.supersedes_project_ready_ref;
    if (ref === null || ref === undefined) continue; // chain root (null) / retained anchor (omitted)
    if (typeof ref !== 'string' || ref.length === 0) {
      return `project_ready terminal ${JSON.stringify(fact.fact_id)} carries a malformed supersedes_project_ready_ref（no-write）`;
    }
    if (ref === fact.fact_id) {
      return `project_ready terminal ${JSON.stringify(fact.fact_id)} supersedes itself（self-reference no-write）`;
    }
    const target = byId.get(ref);
    if (target === undefined) {
      return `project_ready terminal ${JSON.stringify(fact.fact_id)} supersedes_project_ready_ref ${JSON.stringify(ref)} does not resolve to a durable terminal in the resulting set（missing target no-write）`;
    }
    if (!cycleBearer(target)) {
      return `project_ready terminal ${JSON.stringify(fact.fact_id)} supersedes_project_ready_ref ${JSON.stringify(ref)} resolves to non-terminal / no-cycle legacy fact ${JSON.stringify(target.fact_id)}（non-terminal target no-write）`;
    }
    if (target.delivery_cycle_id === fact.delivery_cycle_id) {
      return `project_ready terminal ${JSON.stringify(fact.fact_id)} supersedes a same-cycle terminal ${JSON.stringify(target.fact_id)}（cross-cycle edge required，no-write）`;
    }
    const referrer = referencedPredecessors.get(ref);
    if (referrer !== undefined && referrer !== fact.fact_id) {
      return `project_ready terminals ${JSON.stringify(referrer)} and ${JSON.stringify(fact.fact_id)} both supersede ${JSON.stringify(ref)}（duplicate target / branch no-write）`;
    }
    referencedPredecessors.set(ref, fact.fact_id);
  }

  // 3) Directed cycle: following supersedes edges from any terminal must
  //    terminate (each terminal has at most one outgoing edge; a revisit
  //    means the successor relation loops).
  for (const start of terminals) {
    const seen = new Set<string>();
    let cursor = start;
    while (typeof cursor.supersedes_project_ready_ref === 'string') {
      if (seen.has(cursor.fact_id)) {
        return `project_ready succession contains a directed cycle through ${JSON.stringify(cursor.fact_id)}（directed cycle no-write）`;
      }
      seen.add(cursor.fact_id);
      const next = byId.get(cursor.supersedes_project_ready_ref);
      if (next === undefined) break; // missing target already reported above
      cursor = next;
    }
  }

  // 4) Unique chain tip: exactly one cycle-bearing terminal is not
  //    referenced as a predecessor by any other terminal. Zero tips (the
  //    directed-cycle case over the whole set) and multiple tips (disjoint
  //    chains) fail closed.
  const tips = terminals.filter((fact) => !referencedPredecessors.has(fact.fact_id));
  if (tips.length !== 1) {
    return `cycle-bearing project_ready terminals must form exactly one acyclic chain with a unique tip; found ${tips.length} tip(s)（zero/multiple tips no-write）`;
  }
  return undefined;
}
