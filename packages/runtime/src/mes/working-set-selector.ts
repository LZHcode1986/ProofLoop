/**
 * S49-C-T01 — the ONE Stage-batch selection rule of the working-set rotation
 * seam (.agents/contracts/brain/automation/rotation.md#/entities/mes-working-set-rotation).
 *
 * The batch selection is a PURE, read-only structural filter over the durable
 * fact set. It is the SAME rule the retired per-batch seam used (verbatim move,
 * no semantic change): a durable fact belongs to a Stage's Execute working set
 * iff
 *   - `fact.scope?.stage_id === stage`, AND
 *   - the fact carries no plan-binding cycle, or its
 *     `plan_binding.delivery_cycle_id` equals the retiring cycle.
 *
 * (S56-C-T02 / PO-S56-C-02 / E2E-63 legacy-scope planning facts supplement) ONE
 * legacy-limited clause is added to that closed set: a scope-LESS planning fact
 * (`planning_verification_result` / `plan_acceptance`, `scope` absent, no
 * cycle) whose `plan_binding.accepted_plan_ref` or `candidate_plan_ref` is
 * exactly `delivery/stages/<stage>/plan.md` belongs to that Stage's batch.
 * Legacy planning facts predate the stage-scoped write shape, so without this
 * clause their retirement batch could never reach them; the clause is
 * deliberately (a) REF-decided (never the fact id / a Stage name embedded in
 * it), (b) cycle-less only (any current-generation cycle keeps the original
 * rule), (c) KIND-closed (no terminal, no `recovery_baseline`, no other
 * scope-less fact can ever join), and (d) reached only when the fact is not
 * stage-scoped. Triggering stays `(stage, cycle)`; the caller still submits no
 * batch and no deletion set.
 *
 * Facts outside the rule (other Stages / cycles, scope-less facts other than the
 * legacy-scope clause above, terminals) are never part of any caller-visible
 * batch — the caller cannot submit a batch, a deletion list or a resulting set;
 * it only names the Stage + cycle.
 *
 * Why a separate module: the archive seam (`stage-archive.ts`) consumes the
 * SAME selector, so retiring the old per-batch module must not be blocked by a
 * second copy of this rule. No second algorithm, cache, store or query API is
 * introduced.
 */
import type { MesFactEnvelope } from './types';

export function resolveStageBatchFacts(
  facts: readonly MesFactEnvelope[],
  stage: string,
  cycle: string,
): readonly MesFactEnvelope[] {
  const legacyPlanRef = `delivery/stages/${stage}/plan.md`;
  return facts.filter((fact) => {
    if (fact.scope?.stage_id === stage) {
      const bindingCycle = fact.plan_binding?.delivery_cycle_id;
      return bindingCycle === undefined || bindingCycle === cycle;
    }
    return isLegacyScopePlanningFactOfStage(fact, legacyPlanRef);
  });
}

/**
 * (S56-C-T02 / E2E-63 legacy-scope planning facts supplement) The ONE legacy
 * clause of the selection closed set: a scope-less, cycle-less planning fact
 * whose binding names this Stage's `plan.md`. Membership is decided by the
 * exact REF (never by the fact id or a Stage name embedded in it); the kind set
 * is closed so a terminal / `recovery_baseline` / any other scope-less fact can
 * never join a retirement batch.
 */
function isLegacyScopePlanningFactOfStage(fact: MesFactEnvelope, planRef: string): boolean {
  if (fact.fact_kind !== 'planning_verification_result' && fact.fact_kind !== 'plan_acceptance') return false;
  if (fact.scope !== undefined) return false;
  // The closed binding union: a candidate PVR names `candidate_plan_ref`, an
  // accepted PA names `accepted_plan_ref`; both arms carry the cycle key.
  const binding = fact.plan_binding as
    | { readonly delivery_cycle_id?: string; readonly accepted_plan_ref?: string | null; readonly candidate_plan_ref?: string }
    | undefined;
  if (binding === undefined) return false;
  if (binding.delivery_cycle_id !== undefined) return false;
  return binding.accepted_plan_ref === planRef || binding.candidate_plan_ref === planRef;
}
