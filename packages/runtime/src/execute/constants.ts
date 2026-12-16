/**
 * Shared execute-layer constants.
 *
 * S23-B-T01 (B2): `MES_LANE_WORK_ID_RE` was moved here verbatim from
 * `execute/lane.ts`. It is a leaf module — no Runtime imports — precisely so the
 * consumers that only need the grammar (`lane.ts` itself, `effective-outcome.ts`
 * and `successor-barrier.ts`) do not have to depend on the lane reduction.
 * `execute/lane.ts` keeps the old public value as a re-export.
 *
 * The grammar is FROZEN: it decides which durable `work_id` values carry their
 * Stage/Slice, so re-typing it is a data change, not a refactor.
 */

/**
 * Canonical MES lane work-identity grammar (single authority; consumed by
 * both this module's lane scope checks and the successor-barrier closed
 * binding validation).
 */
export const MES_LANE_WORK_ID_RE = /^mes:work:(S\d+):(S\d+-[A-Z]+)(?::.+)?$/;

/**
 * (bounded runtime repair) The ONE lane Work-identity ALIAS rule, in one place.
 *
 * A durable lane Work is named `mes:work:<stage>:<slice>:<tag>`; the SAME Work
 * is also readable under the fact-id spelling
 * `mes:fact:work:<stage>:<slice>:<tag>` (`execute/lane.ts` derives a Work
 * `fact_id` exactly this way), and legacy durable facts carry that spelling as
 * their `work_id` (`mes/frozen-history-gaps.ts`). Both spellings name ONE Work,
 * so any caller that compares a durable Work identity against a
 * `<stage>:<slice>` scope prefix MUST normalize through THIS function instead of
 * re-typing the alias regex — comparing one spelling against the other spelling's
 * prefix is the defect this function exists to prevent.
 *
 * It is deliberately a pure SPELLING normalization: it never rewrites a bare tag,
 * never invents a scope and never decides an identity by itself.
 */
export function laneWorkIdFactForm(workId: string): string {
  return workId.startsWith('mes:work:') ? workId.replace(/^mes:work:/, 'mes:fact:work:') : workId;
}
