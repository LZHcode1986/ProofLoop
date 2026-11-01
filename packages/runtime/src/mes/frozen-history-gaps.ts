/**
 * frozen-history-gaps.ts — (S32-A-T01 / E2E-59) the FROZEN history-gap closed
 * set and its single same-口径 classification entry.
 *
 * The frozen baseline is the 2026-10-25 forensic window's original snapshot
 * (canonical SHA-256 `97bcf22f8d29ddefcea009508e94c98b8d0f36bb50e52013c37aa23fac552a5c`,
 * 1569 facts). Its history-gap members — slice-scoped
 * finding/finding_disposition/task/result carriers whose work_id has NO unique
 * corresponding Work fact — are historical audit-only carriers (82
 * finding/disposition + 30 task/result; the 8 S06 mis-prefixed
 * `mes:fact:work:` work_id members are a subset of the 82). Per E2E-59 this
 * set does not participate in the read-selection origins gate and its presence
 * alone never forces the full-read fallback; current-cycle carriers still need
 * origins === 1, there is no cross-cycle exemption, and the mis-prefixed
 * carriers are never legal current Work sources.
 *
 * The set is a CLOSED frozen constant: it is never derived from a live
 * snapshot at read time, never absorbs new members from a changing store, and
 * only a separately authorized real P6 retirement may shrink it. Membership is
 * EXACT fact identity — a mutated / re-created carrier never re-enters by
 * shape. The independent raw-byte sample and the hand-fixed expected closed
 * set live in the test fixture
 * packages/runtime/test/fixtures/S32-history-gaps.json.
 */

/** The frozen 2026-10-25 forensic window this closed set was derived from. */
export const FROZEN_HISTORY_GAP_WINDOW = {
  captured: "2026-10-25",
  snapshot_sha256: "97bcf22f8d29ddefcea009508e94c98b8d0f36bb50e52013c37aa23fac552a5c",
  total_facts: 1569,
  gap_total: 112,
  gap_finding_disposition: 82,
  gap_task_result: 30,
  wrong_prefix_in_finding_disposition: 8,
} as const;

const FROZEN_GAP_KINDS: ReadonlySet<string> = new Set(["finding", "finding_disposition", "task", "result"]);

/**
 * The frozen closed set: EXACT fact identities, frozen 2026-10-25. Never
 * extended at runtime; a fact_id outside this list is never a frozen gap.
 */
export const FROZEN_HISTORY_GAP_FACT_IDS: readonly string[] = [
  "mes:fact:finding:S06:S06-C:cv-restart-1", "mes:fact:finding_disposition:S06:S06-C:cv-restart-1",
  "mes:fact:finding:S03:S03-A:cv-1", "mes:fact:finding:S03:S03-A:cv-2",
  "mes:fact:finding:S03:S03-A:cv-2-recheck:1", "mes:fact:finding:S03:S03-D:cv-1",
  "mes:fact:finding_disposition:S03:S03-D:cv-1", "mes:fact:finding:S03:S03-D:cv-1-recheck-r2:1",
  "mes:fact:finding:S03:S03-B:cv-1", "mes:fact:finding_disposition:S03:S03-B:cv-1",
  "mes:fact:finding:S03:S03-B:cv-1-recheck:1", "mes:fact:finding:S03:S03-E:cv-1",
  "mes:fact:finding_disposition:S03:S03-E:cv-1", "mes:fact:finding:S03:S03-E:cv-1-recheck:1",
  "mes:fact:finding:S03:S03-F:cv-1", "mes:fact:finding_disposition:S03:S03-F:cv-1",
  "mes:fact:finding:S03:S03-F:cv-1-recheck-1", "mes:fact:finding_disposition:S03:S03-F:cv-1-recheck-1",
  "mes:fact:finding:S03:S03-F:cv-1-recheck-2", "mes:fact:finding_disposition:S03:S03-F:cv-1-recheck-2",
  "mes:fact:finding:S03:S03-F:cv-1-recheck-3", "mes:fact:finding_disposition:S03:S03-F:cv-1-recheck-3",
  "mes:fact:finding:S03:S03-F:cv-1-recheck-3:pass", "mes:fact:finding_disposition:S03:S03-F:cv-1-recheck-3:correction",
  "mes:fact:finding:S04:S04-A:cv-1", "mes:fact:finding_disposition:S04:S04-A:cv-1",
  "mes:fact:finding:S04:S04-B:worker-plan-gap-1", "mes:fact:disposition:S04:S04-B:worker-plan-gap-1",
  "mes:fact:finding:S04:S04-B:cv-1", "mes:fact:disposition:S04:S04-B:cv-1",
  "mes:fact:finding:S04:S04-B:cv-2", "mes:fact:disposition:S04:S04-B:cv-2",
  "mes:fact:finding:S04:S04-B:cv-3", "mes:fact:disposition:S04:S04-B:cv-3",
  "mes:fact:finding:S04:S04-B:cv-4", "mes:fact:finding:S04:S04-C:cv-1",
  "mes:fact:disposition:S04:S04-C:cv-1", "mes:fact:finding:S04:S04-C:cv-2",
  "mes:fact:disposition:S04:S04-C:cv-2", "mes:fact:finding:S04:S04-C:cv-3",
  "mes:fact:finding:S05:S05-A:cv-1", "mes:fact:finding:S05:S05-D:cv-1",
  "mes:fact:finding_disposition:S05:S05-D:cv-1", "mes:fact:finding:S05:S05-D:cv-1-recheck-1",
  "mes:fact:finding:S05:S05-B:cv-1", "mes:fact:finding_disposition:S05:S05-B:cv-1",
  "mes:fact:finding:S05:S05-B:cv-1-recheck-1", "mes:fact:finding_disposition:S05:S05-B:cv-1-recheck-1",
  "mes:fact:finding:S05:S05-B:cv-1-recheck-2", "mes:fact:finding_disposition:S05:S05-B:cv-1-recheck-2",
  "mes:fact:finding:S05:S05-B:cv-1-recheck-3", "mes:fact:finding:S05:S05-C:cv-1",
  "mes:fact:finding_disposition:S05:S05-C:cv-1", "mes:fact:finding:S05:S05-C:cv-1-recheck-1",
  "mes:fact:finding:S06:S06-D:cv-1", "mes:fact:finding_disposition:S06:S06-D:cv-1",
  "mes:fact:finding:S06:S06-D:cv-2", "mes:fact:finding_disposition:S06:S06-D:cv-2",
  "mes:fact:finding:S06:S06-A:cv-1", "mes:fact:finding:S06:S06-A:cv-2",
  "mes:fact:finding:S06:S06-A:cv-3", "mes:fact:finding:S06:S06-A:cv-4",
  "mes:fact:finding:S06:S06-A:cv-5", "mes:fact:finding:S06:S06-A:cv-6",
  "mes:fact:finding:S06:S06-D:recovery-cv-1", "mes:fact:finding:S06:S06-D:recovery-cv-1:recheck-1",
  "mes:fact:finding:S06:S06-D:boundary-post-commit-invalid-candidate-ref-generation-1", "mes:fact:finding:S06:S06-D:runtime-repair-cv-1",
  "mes:fact:finding:S06:S06-A:restart-cv-1", "mes:fact:finding_disposition:S06:S06-A:restart-cv-1",
  "mes:fact:finding:S06:S06-A:restart-cv-recheck-1", "mes:fact:finding:S06:S06-B:restart-cv-1",
  "mes:fact:finding_disposition:S06:S06-B:restart-cv-1", "mes:fact:finding:S06:S06-B:restart-cv-recheck-1",
  "mes:fact:task:S06-C-T01:pa3-1", "mes:fact:result:S06:S06-C-T01:pa3-1",
  "mes:fact:task:S06-E-T01:pa3-1", "mes:fact:result:S06:S06-E-T01:pa3-1",
  "mes:fact:task:S06-C-T02:pa3-1", "mes:fact:result:S06:S06-C-T02:pa3-1",
  "mes:fact:task:S06-C-T03:pa3-1", "mes:fact:result:S06:S06-C-T03:pa3-1",
  "mes:fact:result:S06:S06-C:slice-ready:pa3-1", "mes:fact:task:S06-E-T02:pa3-1",
  "mes:fact:result:S06:S06-E-T02:pa3-1", "mes:fact:result:S06:S06-E:slice-ready:pa3-1",
  "mes:fact:finding:S06:S06-E:cv-initial-pa3-1", "mes:fact:finding_disposition:S06:S06-E:cv-initial-pa3-1",
  "mes:fact:finding:S06:S06-E:cv-recheck-pa3-1", "mes:fact:finding:S06:S06-C:cv-initial-pa3-2",
  "mes:fact:finding_disposition:S06:S06-C:cv-initial-pa3-2", "mes:fact:result:S06:S06-C-T01:pa3-1-repair:1",
  "mes:fact:result:S06:S06-C-T01:pa3-1-repair:2", "mes:fact:finding:S06:S06-C:cv-recheck-pa3-2",
  "mes:fact:finding_disposition:S06:S06-C:cv-recheck-pa3-2", "mes:fact:result:S06:S06-C-T01:pa3-1-repair:3",
  "mes:fact:finding:S06:S06-C:cv-recheck-pa3-3", "mes:fact:task:S07-A-T01:normal-1",
  "mes:fact:result:S07:S07-A-T01:normal-1", "mes:fact:result:S07:S07-A:slice-ready:normal-1",
  "mes:fact:task:S08-A-T01:normal-1", "mes:fact:result:S08:S08-A-T01:normal-1",
  "mes:fact:task:S08-B-T01:normal-1", "mes:fact:result:S08:S08-B-T01:normal-1",
  "mes:fact:result:S08:S08-B:slice-ready:normal-1", "mes:fact:result:S08:S08-A:slice-ready:normal-1",
  "mes:fact:task:S09-A-T01:normal-1", "mes:fact:result:S09:S09-A-T01:normal-1",
  "mes:fact:result:S09:S09-A:repair-1", "mes:fact:task:S10-A-T01:normal-1",
  "mes:fact:result:S10:S10-A-T01:1", "mes:fact:result:S10:S10-A:slice-ready:normal-1",
];

const FROZEN_GAP_IDS: ReadonlySet<string> = new Set(FROZEN_HISTORY_GAP_FACT_IDS);

/** EXACT-identity membership probe (no shape/prefix/cycle inference). */
export function isFrozenHistoryGapFactId(factId: string | undefined): boolean {
  return factId !== undefined && FROZEN_GAP_IDS.has(factId);
}

/**
 * (S32-A-T01 / E2E-59) The single same-口径 classification: the subset of the
 * FROZEN closed set present in `rawFacts` that is STILL a structurally
 * slice-scoped no-unique-Work carrier (kind among the four gap kinds, slice
 * scope, non-empty work_id, and ZERO Work facts carrying that work_id).
 *
 * The structural half is the SAME enumeration the origins guard uses — a
 * frozen member that has acquired a (unique or ambiguous) Work origin is NOT
 * classified here and falls through to the unchanged owners. The returned set
 * can therefore never exceed the frozen closed set: unknown fact ids, new
 * orphans and mutated carriers are never absorbed.
 */
export function classifyFrozenHistoryGapIds(rawFacts: readonly unknown[]): ReadonlySet<string> {
  const gapIds = new Set<string>();
  if (!Array.isArray(rawFacts)) return gapIds;
  const workOriginCounts = new Map<string, number>();
  for (const raw of rawFacts) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    if (record.fact_kind !== "work") continue;
    const workId = record.work_id;
    if (typeof workId !== "string" || workId.length === 0) continue;
    workOriginCounts.set(workId, (workOriginCounts.get(workId) ?? 0) + 1);
  }
  for (const raw of rawFacts) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    if (typeof record.fact_kind !== "string" || !FROZEN_GAP_KINDS.has(record.fact_kind)) continue;
    const factId = record.fact_id;
    if (typeof factId !== "string" || !FROZEN_GAP_IDS.has(factId)) continue;
    const scope = record.scope;
    const sliceId =
      scope !== null && typeof scope === "object"
        ? (scope as Record<string, unknown>).slice_id
        : undefined;
    if (typeof sliceId !== "string" || sliceId.length === 0) continue;
    const workId = record.work_id;
    if (typeof workId !== "string" || workId.length === 0) continue;
    if ((workOriginCounts.get(workId) ?? 0) !== 0) continue;
    gapIds.add(factId);
  }
  return gapIds;
}
