/**
 * @proofloop/runtime — the ONE shared Task-lifecycle read seam (S26-A-T01).
 *
 * The durable Task process facts are APPEND-ONLY: one Task in one Work attempt
 * legitimately carries several facts with DIFFERENT fact ids
 * (`PLANNED` → `IN_PROGRESS` → `TASK_RESULT_SUBMITTED` → `TASK_COMPLETE`) plus
 * the edges it was started with. "The current status of that Task" is
 * therefore NOT the last array element, NOT the largest / smallest opaque
 * `fact_id` and NOT a bare `Map.set` (last-write-wins) — it is the fact whose
 * `task_status` holds the highest position in the CLOSED status table
 * (`MES_TASK_STATUSES`, the same table the store/envelope validation closes
 * over). That ranking already existed, duplicated verbatim, inside the two
 * Execute Task family handlers (`execute.task.start` /
 * `execute.task_result.accept`); it is lifted here unchanged as the single
 * implementation, and both handlers plus the status projection consume it.
 *
 * Properties (unchanged from the lifted owners):
 *   - input is the caller-supplied durable fact set (`MesFactEnvelope[]`); the
 *     Task / Work scope of every read is an explicit argument, so a caller can
 *     never widen the observed attempt;
 *   - the returned fact is one of the supplied facts — facts are never
 *     rewritten, re-ordered or synthesized;
 *   - no typed error is raised here: "no doomed Task fact yet" is `undefined`
 *     (a record-gap Task), which is the pre-existing contract of both
 *     handlers;
 *   - pure and read-only: no store I/O, no writes, no second state machine.
 *
 * `resolveLatestTaskFacts` is a THIN per-`task_id` wrapper over the very same
 * ranking (no second ordering table, no second resolver): it groups the
 * supplied facts by Task id and delegates each group, so the status projection
 * consumes exactly one converged current fact per Task id.
 */
import { MES_TASK_STATUSES } from './types';
import type { MesFactEnvelope } from './types';

/**
 * The current fact of ONE append-only Task history: the highest position in
 * the closed status table wins. `task_status` is a validated closed value on
 * every task fact the envelope gate admits, so a fact without one simply
 * never outranks another.
 */
function latestOfTaskFacts(taskFacts: readonly MesFactEnvelope[]): MesFactEnvelope | undefined {
  if (taskFacts.length === 0) return undefined;
  // The status with the highest position in the closed status list is the
  // current one (append-only Task history; same-machine order is never used).
  let currentFact = taskFacts[0];
  for (const fact of taskFacts) {
    if (fact.task_status !== undefined && currentFact.task_status !== undefined) {
      const a = MES_TASK_STATUSES.indexOf(fact.task_status);
      const b = MES_TASK_STATUSES.indexOf(currentFact.task_status);
      if (a > b) currentFact = fact;
    }
  }
  return currentFact;
}

/**
 * Find the current durable status of one Task within one Work attempt.
 *
 * @param current the caller-supplied durable fact set (never widened here).
 * @param taskId the canonical Task id whose current fact is asked for.
 * @param workId the current Work attempt id the Task facts must be bound to.
 * @returns the converged current fact, or `undefined` when the attempt holds
 *   no Task fact for that Task yet (record gap — never an error).
 */
export function resolveCurrentTaskStatus(
  current: readonly MesFactEnvelope[],
  taskId: string,
  workId: string,
): MesFactEnvelope | undefined {
  return latestOfTaskFacts(
    current.filter(
      (fact) => fact.fact_kind === 'task' && fact.work_id === workId && fact.scope?.task_id === taskId,
    ),
  );
}

/**
 * Converge a caller-supplied fact set to at most ONE current Task fact per
 * Task id — the per-`task_id` view of `resolveCurrentTaskStatus`.
 *
 * Delegation is the whole implementation: every group is handed to the same
 * single ranking above, so a slice's Task list / blocked graph / completion
 * predicate all read one and the same currentness decision. A group that still
 * spans several Work ids (only reachable from a deliberately un-scoped input;
 * the status projection pre-filters by current attempt) is decided by that
 * same function over the group — this seam never introduces a second ordering.
 *
 * @returns the converged facts, in input-group discovery order (callers that
 *   need a canonical presentation order sort them; presentation order is never
 *   semantics).
 */
export function resolveLatestTaskFacts(current: readonly MesFactEnvelope[]): readonly MesFactEnvelope[] {
  const byTaskId = new Map<string, MesFactEnvelope[]>();
  for (const fact of current) {
    if (fact.fact_kind !== 'task') continue;
    const taskId = fact.scope?.task_id;
    if (typeof taskId !== 'string') continue;
    const bucket = byTaskId.get(taskId);
    if (bucket === undefined) byTaskId.set(taskId, [fact]);
    else bucket.push(fact);
  }
  const latest: MesFactEnvelope[] = [];
  for (const [taskId, taskFacts] of byTaskId) {
    const workIds = new Set<string>();
    for (const fact of taskFacts) {
      if (typeof fact.work_id === 'string') workIds.add(fact.work_id);
    }
    const converged =
      workIds.size === 1
        ? resolveCurrentTaskStatus(current, taskId, [...workIds][0])
        : latestOfTaskFacts(taskFacts);
    if (converged !== undefined) latest.push(converged);
  }
  return latest;
}
