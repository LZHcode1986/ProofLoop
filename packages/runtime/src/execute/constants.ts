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
