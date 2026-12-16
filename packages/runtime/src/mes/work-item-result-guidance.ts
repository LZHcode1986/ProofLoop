/**
 * @proofloop/runtime — the ONE result-time guidance projection
 * (S88-B-T01 / PO-S88-06, PO-S88-07; E2E-93).
 *
 * Authority: `tech-spec/contracts.md` §1.5 (the L2 record + its single generated
 * artifact `mes/work-item-rows.ts`), §1.6 / §1.7 (result-time guidance — the
 * consumer of the same rows), `tech-spec/acceptance.md#/entities/E2E-93`.
 *
 * What this module IS
 * -------------------
 * A PURE, read-only projection that answers ONE question: after a role result
 * reached an EXISTING acceptance output and passed the EXISTING acceptance
 * validation, which single L2 `per_result` entry does that result resolve, and
 * which §3.1 row must be read for it.
 *
 * Consequences, all intended:
 *   - NO second result / destination table: the work item comes from the L2
 *     artifact (`WORK_ITEM_ROWS`), the destination from the §3.1 artifact
 *     (`WORKFLOW_POINTER_ROWS`, through `resolvePerResultTargetRow`), and the
 *     legal result labels from the owner constants the row points at
 *     (`resolveResultSelector`) — never from an inlined copy.
 *   - NO second event → action map: the arriving result code is the value of the
 *     owner constants the L2 row itself points at (read from the request fields
 *     that carry them, see `RESULT_VALUE_FIELD`), so the row that owns that code
 *     IS the work item — the L2's own closure decides, not a route table.
 *   - NO early leak: a guidance value exists ONLY for a result that actually
 *     arrived at the acceptance output. The waiting branches keep rendering
 *     `pending` without any destination (`mes/work-item-query.ts`), and this
 *     module never renders a branch whose result code the validated request
 *     does not carry.
 *   - The ARRIVED role result wins over the receiving decision: an acceptance
 *     output carries both the role result it received and the decision it took,
 *     and §1.7 renders the guidance of the RESULT — so a row whose codes come
 *     from the embedded role-result envelope beats one read from a top-level
 *     decision field (the preference is derived, never a hand-kept ranking).
 *   - NO write / route / dispatch: the value is a non-durable string attached
 *     to the acceptance output (contracts §1.7「指引不派发工作、不改变状态、
 *     不构成完成许可」). It adds no MES fact kind, no durable field, no status
 *     projection dimension and no second currentness resolver.
 *   - Fail closed on anything unprovable: an unregistered entry, a missing
 *     owner value, a non-unique matching entry or a target that is not an
 *     automation-side §3.1 row yields NO guidance (never a guess).
 */
import {
  WORK_ITEM_ROWS,
  resolveAllowedResultOwner,
  resolvePerResultTargetRow,
  resolveResultSelector,
  type WorkItemOwnerConstantRef,
  type WorkItemPerResultEntry,
  type WorkItemRow,
} from './work-item-rows';
import { WORKFLOW_POINTER_ROWS, type WorkflowPointerRow } from './workflow-pointer-rows';
import {
  STAGE_SEQUENCE_STEPS,
  resolveStageSequenceStepByShape,
  resolveStepShape,
} from '../cli/stage-sequence-catalog';
import type { StageSequenceShapePointer, StageSequenceStep } from '../cli/stage-sequence-catalog';
import { ACK_CONTINUATION_DISPOSITIONS } from '../execute/task-result-ack';
import { MES_SEMANTIC_EVENT_CATALOG } from './semantic-event';
import { deriveWolEventKind } from '../wol';
import { canonicalCandidateRef, type BoundaryCloseResult } from '../git-boundary';
import type { IntegrationResult } from '../git-integration';
import type { MesFlowStopBlocker } from './status';
import { attemptScopeOfWorkId, type IntegrationStateFactInput } from '../execute/integration-state';
import { STAGE_ARCHIVE_COMMAND_REQUEST_KEYS } from '../stage-archive-command';
import { CV_VERDICTS } from '../execute/cv-result';
import { REVIEW_VERDICTS } from '../envelope/review-envelope';
import { SPV_MAP_VERDICTS, SPV_VERDICTS } from '../envelope/spv-result';

/** The verified result families whose receipt-time guidance uses this ONE projection. */
export type ReviewResultKind = `${'review'}_${'result'}_${'envelope'}`;
export const REVIEW_RESULT_KIND: ReviewResultKind = `${'review'}_${'result'}_${'envelope'}`;
export type VerifiedResultKind = 'cv_result' | 'spv_result' | ReviewResultKind;

/** The verified verification scope a receipt arrived under (never caller-guessed). */
export interface ResultTimeGuidanceScope {
  readonly stage_id?: string;
  readonly slice_id?: string;
  readonly plan_ref?: string;
  readonly project_stage_map_ref?: string;
  readonly candidate_plan_ref?: string | null;
  readonly expected_result?: string;
  readonly validation_scope?: 'Map-only' | 'Plan' | 'stage' | 'maintenance';
  readonly review_scope?: string;
  readonly review_snapshot_ref?: string;
  readonly execution_mode?: string;
}

/** The verified result identity a receiver hands to the shared projection. */
export interface VerifiedResultArrival {
  readonly kind: VerifiedResultKind;
  readonly result: string;
  readonly scope: ResultTimeGuidanceScope;
}

/** One applicable result-time guidance value (the §1.7 one-sentence pointer). */
export interface ResultTimeGuidance {
  /** The L2 work item whose `per_result` entry this result resolves (absent for a no-work-item receipt). */
  readonly work_item?: string;
  /** The verified result kind, retained as display identity for a no-work-item receipt. */
  readonly result_kind?: VerifiedResultKind;
  /** The verified verification scope, retained as display identity / evidence. */
  readonly scope?: ResultTimeGuidanceScope;
  /** The arriving result code, in the L2 combination form (`ACCEPTED + CONTINUE`). */
  readonly result: string;
  /** The §3.1 `WHEN` behavior key (the route code), verbatim. */
  readonly route_code: string;
  /** The §3.1 `READ` pointer, verbatim (`contracts.md` §1.7「读 `<§3.1 READ 指针>`」). */
  readonly read: string;
  /** The §3.1 `owner` column (the declared carrier), verbatim. */
  readonly handler: string;
  /** The ONE-sentence form: `<result> → 去 <work item 或验证范围>，读 <§3.1 READ>`. */
  readonly sentence: string;
}

/** A named gap when the verified result has no unique / readable pointer. */
export interface ResultTimeGuidanceDiagnostic {
  readonly code: 'AUTHORITY_GAP' | 'RUNTIME.INPUT_INVALID';
  readonly message: string;
  readonly identity: {
    readonly result_kind: VerifiedResultKind;
    readonly result: string;
    readonly scope: ResultTimeGuidanceScope;
    readonly work_item?: string;
  };
  readonly missing: readonly string[];
}

/** Outcome of the shared verified-result projection. */
export type VerifiedResultTimeGuidanceResult =
  | { readonly ok: true; readonly guidance: ResultTimeGuidance }
  | { readonly ok: false; readonly diagnostic: ResultTimeGuidanceDiagnostic };

/**
 * The closed request content ONE acceptance output just validated.
 *
 * The caller IS the acceptance output: only a receiver-side adapter
 * (`mes materialize` / `evidence publish`) projects guidance, so a sender-side
 * `envelope construct` structurally cannot leak a destination (§1.7).
 */
export type ResultTimeGuidanceInput = unknown;

/**
 * The ONE join between an owner constant (the L2 artifact's vocabulary) and the
 * closed request field path that carries its value (the state's own closed
 * request shape; a dotted path stays inside the declared caller fields). The
 * artifact names the OWNER, never the field — so the read face of each owner
 * constant is declared exactly once, here, and is never a copy of the owner's
 * members.
 *
 * An owner with no declared read face cannot prove that a result applies, so it
 * yields no guidance (fail closed) instead of a guessed destination.
 */
const RESULT_VALUE_FIELD: Readonly<Record<string, string>> = {
  // The ARRIVED role result: accepting a Worker Task Result embeds the validated
  // Worker Result envelope (`payload.result`, `execute/task-result.ts`), so the
  // Worker's own outcome codes reach the acceptance output under `result.outcome`.
  'packages/runtime/src/execute/task-result.ts#TASK_RESULT_OUTCOMES': 'result.outcome',
  'packages/runtime/src/execute/task-result-ack.ts#ACK_RESULT_DISPOSITIONS': 'result_disposition',
  'packages/runtime/src/execute/task-result-ack.ts#ACK_CONTINUATION_DISPOSITIONS': 'continuation_disposition',
  // The CV verdict sits on the family's own result envelope (`payload.result`),
  // declared by `semantic-event-cv.ts` caller fields — never a second field list.
  'packages/runtime/src/execute/cv-result.ts#CV_VERDICTS': 'result.verdict',
  'packages/runtime/src/envelope/review-envelope.ts#REVIEW_VERDICTS': 'verdict',
};

/**
 * The owner constants whose value is collected from a raw acceptance request
 * WITHOUT a verified receiver identity: only the existing Worker/ACK payload
 * faces. CV / SPV / Reviewer receipts cannot be guessed from a bare payload —
 * their receiver passes the verified identity explicitly.
 */
const PAYLOAD_GUIDANCE_OWNER_KEYS: ReadonlySet<string> = new Set([
  'packages/runtime/src/execute/task-result.ts#TASK_RESULT_OUTCOMES',
  'packages/runtime/src/execute/task-result-ack.ts#ACK_RESULT_DISPOSITIONS',
  'packages/runtime/src/execute/task-result-ack.ts#ACK_CONTINUATION_DISPOSITIONS',
]);

function ownerKey(owner: WorkItemOwnerConstantRef): string {
  return `${owner.source}#${owner.symbol}`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The string at one declared field path (a dotted path walks the declared shape). */
function fieldValue(payload: Record<string, unknown>, field: string): string | undefined {
  let current: unknown = payload;
  for (const segment of field.split('.')) {
    const record = asRecord(current);
    if (record === undefined) return undefined;
    current = record[segment];
  }
  return typeof current === 'string' && current.length > 0 ? current : undefined;
}

/**
 * The result values the validated request carries, keyed by the owner constant
 * that declares them (`source#symbol`, the SAME key the L2 artifact uses), each
 * with whether it was read from the ARRIVED role-result envelope (a dotted read
 * face such as `result.outcome` / `result.verdict`) rather than from a top-level
 * acceptance decision field.
 *
 * A value is only collected while its owner constant still declares it (owner
 * closure: deleting a member removes the guidance together with the result —
 * PO-S88-07). An absent / non-member value is simply not collected.
 */
interface CarriedResultValues {
  /** The owner-declared values the payload carries, by owner constant key. */
  readonly values: ReadonlyMap<string, { readonly value: string; readonly nested: boolean }>;
  /**
   * Read faces the payload REALLY carries a string at, whose value the owner
   * constant does NOT declare (an illegal value the upstream validator refuses).
   * Collected BEFORE owner closure so a value is never silently dropped and then
   * read as "no value carried" — that silence is exactly how an illegal input
   * used to become a guessed successor.
   */
  readonly undeclared: ReadonlyMap<string, string>;
}

function carriedResultValues(
  payload: unknown,
  ownerKeys?: ReadonlySet<string>,
): CarriedResultValues {
  const values = new Map<string, { readonly value: string; readonly nested: boolean }>();
  const undeclared = new Map<string, string>();
  const record = asRecord(payload);
  if (record === undefined) return { values, undeclared };
  for (const [key, field] of Object.entries(RESULT_VALUE_FIELD)) {
    if (ownerKeys !== undefined && !ownerKeys.has(key)) continue;
    const value = fieldValue(record, field);
    if (value === undefined) continue;
    const separator = key.indexOf('#');
    const owner: WorkItemOwnerConstantRef = { source: key.slice(0, separator), symbol: key.slice(separator + 1) };
    if (!resolveAllowedResultOwner(owner).includes(value)) {
      undeclared.set(key, value);
      continue;
    }
    values.set(key, { value, nested: field.includes('.') });
  }
  return { values, undeclared };
}

/**
 * The L2 rows whose OWN `allowed_results` closure is exactly the owner set the
 * validated request carries: the row that declares those owner constants is the
 * work item this result belongs to (never a second association table), and the
 * arriving result code is read in that row's own owner order, which is the order
 * the section's labels use (`ACCEPTED + CONTINUE`).
 *
 * When the request carries BOTH the arrived role result and the acceptance
 * decision fields, those two owner sets claim different rows and the ARRIVED
 * role result wins: a decision field records the receiving act, while §1.7
 * renders the guidance of the result that arrived. The preference is derived
 * from the read faces declared above (`result.*` is the embedded role-result
 * envelope), never from a second association table.
 *
 * Two rows remaining tied, a row whose own owner is absent from the request, or
 * an owner with no declared read face yields NO candidate — the branch is then
 * reported instead of guessed.
 */
function candidatesOf(
  payload: unknown,
  options: { readonly preferArrived?: boolean; readonly ownerKeys?: ReadonlySet<string> } = {},
): readonly { readonly row: WorkItemRow; readonly result: string }[] {
  const { values: carried } = carriedResultValues(payload, options.ownerKeys);
  if (carried.size === 0) return [];
  const candidates: { row: WorkItemRow; result: string; arrived: boolean }[] = [];
  for (const row of WORK_ITEM_ROWS) {
    const owners = row.allowed_results.owners;
    if (row.per_result.notApplicable || owners.length === 0) continue;
    const values: string[] = [];
    let complete = true;
    let arrived = true;
    for (const owner of owners) {
      const carriedValue = carried.get(ownerKey(owner));
      if (carriedValue === undefined) {
        complete = false;
        break;
      }
      values.push(carriedValue.value);
      if (!carriedValue.nested) arrived = false;
    }
    if (!complete) continue;
    candidates.push({ row, result: values.join(' + '), arrived });
  }
  if (options.preferArrived === false) return candidates.map(({ row, result }) => ({ row, result }));
  const arrivedCandidates = candidates.filter((candidate) => candidate.arrived);
  const preferred = arrivedCandidates.length > 0 ? arrivedCandidates : candidates;
  return preferred.map(({ row, result }) => ({ row, result }));
}

/** The legal labels of one `per_result` entry, read live from the owner constants. */
function labelsOf(entry: WorkItemPerResultEntry): readonly string[] {
  const labels: string[] = [];
  for (const selector of entry.results) {
    for (const value of resolveResultSelector(selector)) {
      if (!labels.includes(value)) labels.push(value);
    }
  }
  return labels;
}

/** The §3.1 row a resolved entry points at, or `undefined` when it has none. */
function targetRowOf(entry: WorkItemPerResultEntry): WorkflowPointerRow | undefined {
  return resolvePerResultTargetRow(entry.target);
}

function guidanceOf(row: WorkItemRow, result: string, pointer: WorkflowPointerRow): ResultTimeGuidance {
  return {
    work_item: row.id,
    result,
    route_code: pointer.when,
    read: pointer.read,
    handler: pointer.owner,
    sentence: `${result} → 去 \`${row.id}\`，读 ${pointer.read}`,
  };
}

/**
 * Project the ONE applicable result-time guidance of one acceptance output.
 *
 * Returns the guidance only when the L2 row that owns the arriving result code
 * has EXACTLY ONE `per_result` entry whose legal labels carry that code AND the
 * entry resolves to an automation-side §3.1 row. Every other shape (no
 * candidate row, an unprovable result code, an ambiguous branch, a non-§3.1
 * owner pointer) returns `undefined`: the acceptance output then stays
 * byte-identical, and the branch is reported to Brain instead of guessed.
 */
export function deriveResultTimeGuidance(input: ResultTimeGuidanceInput): ResultTimeGuidance | undefined {
  const matches: { readonly row: WorkItemRow; readonly result: string; readonly pointer: WorkflowPointerRow }[] = [];
  for (const { row, result } of candidatesOf(input, { ownerKeys: PAYLOAD_GUIDANCE_OWNER_KEYS })) {
    for (const entry of row.per_result.entries) {
      if (!labelsOf(entry).includes(result)) continue;
      const pointer = targetRowOf(entry);
      if (pointer === undefined) continue;
      matches.push({ row, result, pointer });
    }
  }
  if (matches.length !== 1) return undefined;
  return guidanceOf(matches[0].row, matches[0].result, matches[0].pointer);
}

// ---------------------------------------------------------------------------
// S131-A-T01 — verified receive identity → the SAME projection (§1.7 / E2E-93).
//
// A receipt that passed its family receiver (CV materialization / SPV original
// dispatch binding / Reviewer original dispatch + current-state check) hands
// its VERIFIED kind, actual verdict and scope here. No bare payload string,
// claimed route code, dispatch expected value or Brain decision can stand in
// for that identity. The L2 row / §3.1 pointer are read live from the two
// generated artifacts; a missing / ambiguous / unreadable row returns a named
// diagnostic instead of a guessed destination.
// ---------------------------------------------------------------------------

const VERIFIED_OWNER_KEYS: Readonly<Record<'cv_result' | ReviewResultKind, string>> = {
  cv_result: 'packages/runtime/src/execute/cv-result.ts#CV_VERDICTS',
  [REVIEW_RESULT_KIND]: 'packages/runtime/src/envelope/review-envelope.ts#REVIEW_VERDICTS',
};

type PointerLookup =
  | { readonly ok: true; readonly row: WorkflowPointerRow }
  | {
      readonly ok: false;
      readonly code: ResultTimeGuidanceDiagnostic['code'];
      readonly message: string;
      readonly missing: readonly string[];
    };

/** Read ONE §3.1 row live, failing closed on missing / duplicate / unreadable rows. */
function lookupWorkflowPointer(when: string): PointerLookup {
  const matches = WORKFLOW_POINTER_ROWS.filter((row) => row.when === when);
  if (matches.length === 0) {
    return {
      ok: false,
      code: 'RUNTIME.INPUT_INVALID',
      message: `§3.1 pointer row ${JSON.stringify(when)} is missing from the workflow artifact`,
      missing: [`pointer:${when}`],
    };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      code: 'AUTHORITY_GAP',
      message: `§3.1 pointer row ${JSON.stringify(when)} is ambiguous (${matches.length} rows claim the same behavior key)`,
      missing: [`pointer:${when}`],
    };
  }
  const row = matches[0];
  if (
    typeof row.when !== 'string' ||
    row.when.length === 0 ||
    typeof row.read !== 'string' ||
    row.read.length === 0 ||
    typeof row.owner !== 'string' ||
    row.owner.length === 0
  ) {
    return {
      ok: false,
      code: 'RUNTIME.INPUT_INVALID',
      message: `§3.1 pointer row ${JSON.stringify(when)} is unreadable (missing READ or owner)`,
      missing: [`pointer:${when}`],
    };
  }
  return { ok: true, row };
}

function diagnosticOf(
  arrival: VerifiedResultArrival,
  code: ResultTimeGuidanceDiagnostic['code'],
  message: string,
  missing: readonly string[],
  workItem?: string,
): VerifiedResultTimeGuidanceResult {
  return {
    ok: false,
    diagnostic: {
      code,
      message,
      identity: {
        result_kind: arrival.kind,
        result: arrival.result,
        scope: arrival.scope,
        ...(workItem === undefined ? {} : { work_item: workItem }),
      },
      missing,
    },
  };
}

function safeLabelsOf(entry: WorkItemPerResultEntry): readonly string[] | undefined {
  try {
    return labelsOf(entry);
  } catch {
    return undefined;
  }
}

function verifiedGuidanceOf(
  arrival: VerifiedResultArrival,
  row: WorkItemRow | undefined,
  pointer: WorkflowPointerRow,
  sentenceWorkItem: string,
): VerifiedResultTimeGuidanceResult {
  return {
    ok: true,
    guidance: {
      ...(row === undefined ? {} : { work_item: row.id }),
      result_kind: arrival.kind,
      scope: arrival.scope,
      result: arrival.result,
      route_code: pointer.when,
      read: pointer.read,
      handler: pointer.owner,
      sentence: `${arrival.result} → 去 \`${sentenceWorkItem}\`，读 ${pointer.read}`,
    },
  };
}

/**
 * Project ONE verified result identity through the SAME L2 / §3.1 projection.
 *
 * CV and Reviewer resolve their L2 row by the owner constant that declares
 * their verdict closure; SPV has no work item and uses its verified kind +
 * dispatch scope as display identity (reusing a unique L2 row when one exists).
 * A missing / duplicate / unreadable row or pointer is a typed diagnostic.
 */
export function deriveVerifiedResultTimeGuidance(
  arrival: VerifiedResultArrival,
): VerifiedResultTimeGuidanceResult {
  if (arrival.kind === 'cv_result' || arrival.kind === REVIEW_RESULT_KIND) {
    const ownerKeyStr = VERIFIED_OWNER_KEYS[arrival.kind];
    const ownerValues: readonly string[] =
      arrival.kind === 'cv_result' ? (CV_VERDICTS as readonly string[]) : (REVIEW_VERDICTS as readonly string[]);
    if (!ownerValues.includes(arrival.result)) {
      return diagnosticOf(
        arrival,
        'RUNTIME.INPUT_INVALID',
        `the ${arrival.kind} owner constant no longer declares result ${JSON.stringify(arrival.result)} — no destination is guessed`,
        [`result:${arrival.result}`],
      );
    }
    const rows = WORK_ITEM_ROWS.filter(
      (row) =>
        !row.per_result.notApplicable &&
        row.allowed_results.owners.some((owner) => ownerKey(owner) === ownerKeyStr),
    );
    if (rows.length === 0) {
      return diagnosticOf(
        arrival,
        'RUNTIME.INPUT_INVALID',
        `no L2 work item declares the ${arrival.kind} owner constant ${ownerKeyStr}`,
        [`work_item:${ownerKeyStr}`],
      );
    }
    if (rows.length > 1) {
      return diagnosticOf(
        arrival,
        'AUTHORITY_GAP',
        `${rows.length} L2 work items claim the ${arrival.kind} owner constant ${ownerKeyStr} — the destination is ambiguous`,
        [`work_item:${ownerKeyStr}`],
      );
    }
    const row = rows[0];
    const matches: { readonly pointer: WorkflowPointerRow }[] = [];
    let unreadableTarget = false;
    for (const entry of row.per_result.entries) {
      const labels = safeLabelsOf(entry);
      if (labels === undefined) {
        unreadableTarget = true;
        break;
      }
      if (!labels.includes(arrival.result)) continue;
      if (entry.target.kind !== 'workflow-row') {
        unreadableTarget = true;
        continue;
      }
      const pointer = lookupWorkflowPointer(entry.target.when);
      if (!pointer.ok) {
        return diagnosticOf(arrival, pointer.code, pointer.message, pointer.missing, row.id);
      }
      matches.push({ pointer: pointer.row });
    }
    if (unreadableTarget) {
      return diagnosticOf(
        arrival,
        'RUNTIME.INPUT_INVALID',
        `work item ${row.id} per_result target for ${JSON.stringify(arrival.result)} is not a readable §3.1 workflow row`,
        [`pointer:${row.id}:${arrival.result}`],
        row.id,
      );
    }
    if (matches.length === 0) {
      return diagnosticOf(
        arrival,
        'RUNTIME.INPUT_INVALID',
        `work item ${row.id} has no per_result entry declaring result ${JSON.stringify(arrival.result)}`,
        [`pointer:${row.id}:${arrival.result}`],
        row.id,
      );
    }
    if (matches.length > 1) {
      return diagnosticOf(
        arrival,
        'AUTHORITY_GAP',
        `work item ${row.id} has ${matches.length} per_result entries declaring result ${JSON.stringify(arrival.result)} — the destination is ambiguous`,
        [`pointer:${row.id}:${arrival.result}`],
        row.id,
      );
    }
    return verifiedGuidanceOf(arrival, row, matches[0].pointer, row.id);
  }

  // SPV: no L2 work item of its own. The branch + verdict map to the §3.1 WHEN
  // key only after the live owner closure accepts the verdict.
  const branch = arrival.scope.validation_scope;
  if (branch !== 'Map-only' && branch !== 'Plan') {
    return diagnosticOf(
      arrival,
      'RUNTIME.INPUT_INVALID',
      `spv_result guidance requires a verified Map-only or Plan validation scope, got ${JSON.stringify(branch)}`,
      ['scope:validation_scope'],
    );
  }
  const allowed: readonly string[] =
    branch === 'Map-only' ? (SPV_MAP_VERDICTS as readonly string[]) : (SPV_VERDICTS as readonly string[]);
  if (!allowed.includes(arrival.result)) {
    return diagnosticOf(
      arrival,
      'RUNTIME.INPUT_INVALID',
      `the SPV ${branch} owner closure no longer declares ${JSON.stringify(arrival.result)} — no destination is guessed`,
      [`result:${arrival.result}`],
    );
  }
  let when: string;
  if (arrival.result === 'MAP_READY') {
    if (branch !== 'Map-only') {
      return diagnosticOf(
        arrival,
        'RUNTIME.INPUT_INVALID',
        'MAP_READY is not a legal Plan-branch result',
        ['result:MAP_READY'],
      );
    }
    when = 'MAP_REVIEW_REQUEST';
  } else if (arrival.result === 'PLAN_READY') {
    if (branch !== 'Plan') {
      return diagnosticOf(
        arrival,
        'RUNTIME.INPUT_INVALID',
        'PLAN_READY is not a legal Map-only result',
        ['result:PLAN_READY'],
      );
    }
    when = 'PLAN_READY';
  } else if (arrival.result === 'FINDINGS') {
    when = 'SPV_FINDINGS';
  } else if (arrival.result === 'BLOCKED') {
    when = 'SPV_BLOCKED';
  } else {
    return diagnosticOf(
      arrival,
      'RUNTIME.INPUT_INVALID',
      `no §3.1 route is declared for SPV result ${JSON.stringify(arrival.result)}`,
      [`result:${arrival.result}`],
    );
  }
  const pointer = lookupWorkflowPointer(when);
  if (!pointer.ok) return diagnosticOf(arrival, pointer.code, pointer.message, pointer.missing);

  // A no-work-item receipt may reuse an L2 row ONLY when the route + actual
  // result uniquely restore one; otherwise the verified kind + scope stay the
  // display identity and `work_item` is omitted.
  const rowMatches = WORK_ITEM_ROWS.filter((row) => {
    if (row.per_result.notApplicable) return false;
    return row.per_result.entries.some((entry) => {
      if (entry.target.kind !== 'workflow-row' || entry.target.when !== when) return false;
      const labels = safeLabelsOf(entry);
      return labels !== undefined && labels.includes(arrival.result);
    });
  });
  const row = rowMatches.length === 1 ? rowMatches[0] : undefined;
  const scopeLabel = branch === 'Map-only' ? 'Map-only' : 'Plan';
  const stageLabel = arrival.scope.stage_id ?? 'unknown-stage';
  const displayIdentity = `spv_result (${scopeLabel}, ${stageLabel})`;
  return verifiedGuidanceOf(arrival, row, pointer.row, displayIdentity);
}

/**
 * Attach the guidance to an ALREADY-ACCEPTED acceptance output as ONE
 * non-durable string field (`contracts.md` §1.7). Everything else in the
 * envelope — the command, the result, the findings and the refs — is kept
 * byte for byte, so the only observable change is the guidance itself
 * (E2E-93「成功路径输出除指引外零变化」).
 */
export function withResultTimeGuidance<T extends object>(
  envelope: T,
  guidance: ResultTimeGuidance | undefined,
): T & { readonly result_time_guidance?: string } {
  return guidance === undefined ? envelope : { ...envelope, result_time_guidance: guidance.sentence };
}

/** Attach ONE named pointer-gap diagnostic beside the unchanged output keys. */
export function withResultTimeGuidanceDiagnostic<T extends object>(
  envelope: T,
  diagnostic: ResultTimeGuidanceDiagnostic | undefined,
): T & { readonly result_time_guidance_diagnostic?: ResultTimeGuidanceDiagnostic } {
  return diagnostic === undefined ? envelope : { ...envelope, result_time_guidance_diagnostic: diagnostic };
}
// ---------------------------------------------------------------------------
// S96-D-T01 — the `next_step` handoff of ONE real operation result
// (contracts §1.9 / `tech-spec/contracts.md#/entities/mes-active-handoff-contract`;
// PO-S96-D-01 / PO-S96-D-02 / PO-S96-D-03).
//
// What this section IS
// --------------------
// The SAME result adapter that renders `result_time_guidance` (§1.7) also renders
// the ACTIVE handoff (§1.9) beside the unchanged keys: after an EXISTING accepted
// result, ONE `next_step` object says whether the whole cycle is stopped
// (`flow_stop` + typed `blockers`), which mechanical successor the catalog really
// declares (`work_item` / `read` / `operation` / `request`), which on-demand read
// is required instead (`query`), or that nothing remains (`flow_stop` alone).
//
// Consequences, all intended:
//   - NO second work-item / route / field table: the arriving work item is the
//     catalog step the adapter names, its successor edges are the catalog's own
//     `after` graph (the L2 artifact's `next` is its reverse image), the READ
//     pointer is the arriving result's §3.1 row (or the successor's owner
//     completion pointer), and the delivered request shape + field set come from
//     `shape query` (`resolveStepShape`), never from an inlined copy;
//   - NO early leak and no role-side pre-fill: a Role-side successor (an
//     `envelope` shape) is delivered as the EXISTING on-demand skeleton query —
//     the Brain decides WHETHER to dispatch before any skeleton is built;
//   - NO write / route / permission: `flow_stop` is the EXISTING `status` owner's
//     signal over the SAME input, and `next_step` is a non-durable attachment;
//   - fail closed on anything unprovable: an unknown step, an unclassified route
//     or a successor whose shape does not resolve yields NO handoff (never a
//     guessed successor), and a field without a provable value is a `gap`.
// ---------------------------------------------------------------------------

/**
 * ONE delivered field description (`tech-spec/contracts.md` §1.9 值交付).
 *
 * Exactly one of the four tags: `value` (a directly projected trusted value),
 * `source` (a call-time value: WHERE/WHEN to read it, never a snapshot),
 * `author` (by the Brain or the Role: not provided) or `gap` (no provable value
 * — the reason is stated, no guess is filled in).
 */
export type HandoffFieldDescription =
  | { readonly value: unknown }
  | { readonly source: string }
  | { readonly author: string }
  | { readonly gap: string };

/**
 * The request shape ONE successor request is delivered in — the CATALOG'S OWN
 * shape pointer, passed through unchanged (`StageSequenceShapePointer`).
 *
 * (S96-D-T01 / PO-S96-D-01; contracts §1.9 同源覆盖) The catalog is the one owner
 * of "which entry this step really consumes": a public CLI form (`shape-query` /
 * owner declaration) or the tool-layer entry (`entry-declaration`, contracts
 * §2.6.4) whose closed request set IS the entry owner's exported array. This
 * module therefore keeps NO table of its own — a drift between the catalog and the
 * owner is already red in the catalog's own legs.
 */
export type HandoffRequestShape = StageSequenceShapePointer;

/** The successor owner's request pointer + its closed field delivery. */
export interface HandoffRequestDelivery {
  readonly shape: HandoffRequestShape;
  readonly fields: Readonly<Record<string, HandoffFieldDescription>>;
}

/**
 * The on-demand read face of a branch: the EXISTING read-only entry plus the
 * scope it must be read at (`(surface, kind)` for a role skeleton, the current
 * Stage/Slice for the L2 work-item read). A branch never carries a request.
 */
export interface HandoffQueryPointer {
  readonly operation: string;
  readonly scope: Readonly<Record<string, string>>;
}

/** ONE `next_step` object (§1.9): always the flow signal, at most one destination. */
export interface HandoffNextStep {
  readonly flow_stop: 'stop' | 'non-stop';
  /** `stop` only: the typed reasons and the Stage ids they are proven to affect. */
  readonly blockers?: readonly MesFlowStopBlocker[];
  /** Mechanical successor: the L2 work item id. */
  readonly work_item?: string;
  /** Mechanical successor: the canonical READ pointer. */
  readonly read?: string;
  /** Mechanical successor: the catalog's own operation entry. */
  readonly operation?: string;
  /** Mechanical successor: the successor owner's shape + closed field delivery. */
  readonly request?: HandoffRequestDelivery;
  /** Branch / role-side: the EXISTING on-demand read and its scope. */
  readonly query?: HandoffQueryPointer;
  /** Waiting: the object the flow is waiting for (no destination yet). */
  readonly waiting_for?: string;
}

/** The arriving scope the branch query must be read at. */
export interface HandoffScope {
  readonly stage_id?: string;
  readonly slice_id?: string;
}

/** The flow judgement the handoff carries (the SAME owner `status` publishes). */
export interface HandoffFlow {
  readonly flow_stop: 'stop' | 'non-stop';
  readonly blockers?: readonly MesFlowStopBlocker[];
}

/** ONE arriving real result: the catalog step, its validated payload/result, scope and flow. */
export interface HandoffInput {
  /** The catalog step whose real result just arrived (the L2 row's own `step`). */
  readonly step_id?: string;
  /**
   * The arriving step addressed by its OWN catalog shape pointer (`(surface,
   * kind)`), for an adapter whose real operation identity is a shape kind (an
   * event kind / an evidence family). Ignored when `step_id` is given.
   */
  readonly shape?: { readonly surface: 'mes-materialize' | 'evidence-publish' | 'boundary-close' | 'envelope' | 'wol'; readonly kind: string };
  /** The validated request payload the operation actually executed. */
  readonly payload?: unknown;
  /** The validated result value the operation returned (optional). */
  readonly result?: unknown;
  /** The scope the arriving result belongs to, when it is known. */
  readonly scope?: HandoffScope;
  /** The flow judgement from the SAME owner as `status` (required — never assumed). */
  readonly flow: HandoffFlow;
}


/**
 * The target field PATHS of ONE work item's exception, per work item (contracts
 * §1.9 真实例外: 键为工作项及目标字段路径).
 *
 * The domain is the work item's OWN payload declaration — never a global wide
 * type: `IntegrationStateFactInput` also accepts the builder's input aliases
 * (`base_ref`, `candidateRef` …) and the OTHER git kind's `integration_result`,
 * none of which is a field of `execute.git_candidate`'s payload, so a global
 * `keyof` would let a non-member through. The declared members here are the
 * caller-owned payload fields the semantic event owner lists for that kind
 * (`mes/semantic-event-git.ts` catalogue `caller_fields`, rendered as the
 * `payload` layer of the SAME kind's `shape query`) and a leg asserts the two
 * sets are equal in BOTH directions.
 */
interface HandoffExceptionTargetFieldsByWorkItem {
  readonly 'execute.git-candidate':
    | 'payload.stage_id'
    | 'payload.slice_id'
    | 'payload.candidate_base_ref'
    | 'payload.commit_sha'
    | 'payload.changed_files';
  readonly 'execute.git-integration': 'payload.stage_id' | 'payload.slice_id' | 'payload.integration_result';
}

/** The work items that may declare a real exception (the git lifecycle pair). */
export type HandoffExceptionWorkItem = keyof HandoffExceptionTargetFieldsByWorkItem;

/** The target field paths of ONE work item (closed by work item, not globally). */
export type HandoffExceptionTargetField<WorkItem extends HandoffExceptionWorkItem = HandoffExceptionWorkItem> =
  HandoffExceptionTargetFieldsByWorkItem[WorkItem];

/**
 * The ARRIVING entry of each exception work item — the catalog's OWN `after` edge
 * (`cli/stage-sequence-catalog.ts`): a work item's exception reads the EXIT of the
 * step that must have completed first. This is not a second edge list: a leg
 * asserts BOTH directions that the entry named here is exactly the catalog's
 * declared predecessor of that work item, so an owner edge change cannot leave it
 * silently stale.
 */
export const HANDOFF_EXCEPTION_ARRIVING_STEP = {
  'execute.git-candidate': 'execute.slice-output',
  'execute.git-integration': 'execute.integration-apply',
} as const satisfies Readonly<Record<HandoffExceptionWorkItem, string>>;

/**
 * The EXIT PROJECTION of ONE arriving catalog entry, keyed by that entry's OWN id
 * — the type its operation really returns (`boundary close` / `integration
 * apply`). An arriving entry with no declared projection cannot carry an
 * exception: the work-item map above would not type-check.
 */
interface HandoffArrivingExitByStep {
  readonly 'execute.slice-output': BoundaryCloseResult;
  readonly 'execute.integration-apply': IntegrationResult;
}

/** The exit projection of ONE exception work item's arriving entry. */
export type HandoffExceptionArrivingExit<WorkItem extends HandoffExceptionWorkItem> =
  HandoffArrivingExitByStep[(typeof HANDOFF_EXCEPTION_ARRIVING_STEP)[WorkItem]];

/**
 * The readable SOURCE paths of ONE work item's exception: ONLY the arriving
 * entry's own exit projection — never a global union of every exit. A path that
 * belongs to another exit (`pre_integration_head` when the arriving entry is
 * `boundary close`) is not in this domain, so such an entry cannot compile.
 */
export type HandoffExceptionSourcePath<WorkItem extends HandoffExceptionWorkItem = HandoffExceptionWorkItem> = {
  [Key in HandoffExceptionWorkItem]: keyof HandoffExceptionArrivingExit<Key>;
}[WorkItem];

/** The VALUE TYPE one source path of THAT work item's arriving exit carries. */
export type HandoffExceptionSourceValue<
  WorkItem extends HandoffExceptionWorkItem,
  From extends string,
> = From extends keyof HandoffExceptionArrivingExit<WorkItem>
  ? HandoffExceptionArrivingExit<WorkItem>[From]
  : never;

/**
 * The VALUE TYPE of one target field path, from the existing owner type
 * (`execute/integration-state.ts#IntegrationStateFactInput`): the last path
 * segment is the owner member. An owner member the type does not declare yields
 * `unknown` — it can never narrow the compatibility check by accident.
 */
export type HandoffExceptionTargetValue<Field extends string> = Field extends `${string}.${infer Name}`
  ? Name extends keyof IntegrationStateFactInput
    ? IntegrationStateFactInput[Name]
    : unknown
  : unknown;

/**
 * The source/target compatibility of ONE exception, decided by the TYPES: the
 * value the ARRIVING EXIT's `from` path really carries must be assignable to the
 * target field's own type. An incompatible pair resolves to `never`, so the entry
 * does not compile (mapping `changed_files` to `payload.candidate_base_ref` is a
 * type error, not a comment).
 */
export type HandoffExceptionCompatibility<
  WorkItem extends HandoffExceptionWorkItem,
  Field extends string,
  From extends string,
> = [HandoffExceptionSourceValue<WorkItem, From>] extends [HandoffExceptionTargetValue<Field>]
  ? unknown
  : never;

/**
 * The opaque marker the HELPER stamps on every exception it returns.
 *
 * The marker is NOT what validates an entry: the exported element type is (see
 * `HandoffValueException` below — the union of the accepted combinations). A row
 * that keeps the marker but names a foreign target path or an incompatible source
 * is not a member of that union, so appending it to `HANDOFF_VALUE_EXCEPTIONS` is
 * a COMPILE error; and the real list is declared `as const satisfies readonly
 * HandoffValueException[]`, so it is checked entry by entry.
 */
export const HANDOFF_EXCEPTION_TOKEN: unique symbol = Symbol('proofloop.handoff.exception');

/**
 * ONE member combination of the exception VALUE TYPE domain: the work item, its
 * OWN declared target field path and the readable source path, together. The
 * source/target value compatibility is part of the member (`& ...`), so an
 * incompatible pair is `never` — the combination does not exist as a type.
 */
export type HandoffValueExceptionMember<WorkItem extends HandoffExceptionWorkItem = HandoffExceptionWorkItem> = {
  [Field in HandoffExceptionTargetField<WorkItem>]: {
    [From in HandoffExceptionSourcePath<WorkItem>]: {
      readonly work_item: WorkItem;
      readonly field: Field;
      readonly from: From;
      /** @internal The helper's marker — a bare literal can never carry it. */
      readonly [HANDOFF_EXCEPTION_TOKEN]: true;
    } & HandoffExceptionCompatibility<WorkItem, Field, From>;
  }[HandoffExceptionSourcePath<WorkItem>];
}[HandoffExceptionTargetField<WorkItem>];

/**
 * ONE real exception of the value delivery (§1.9 真实例外): the TARGET work item
 * (the owner of the delivered request) + its declared field path, and the
 * readable path of THIS call's own exit projection the value is read from.
 *
 * The type is the UNION of exactly the accepted member combinations — never a
 * wide `{ field: string }` record. That is what makes the EXPORTED list itself
 * per-member checked (contracts §1.9 「`as const satisfies` 逐条目」/ STATIC-67): a
 * member whose target path is not that work item's owner declaration, or whose
 * source value does not fit the target type, is simply not one of the members, so
 * appending it to `HANDOFF_VALUE_EXCEPTIONS` is a COMPILE error — the marker alone
 * cannot smuggle it in.
 */
export type HandoffValueException = {
  [WorkItem in HandoffExceptionWorkItem]: HandoffValueExceptionMember<WorkItem>;
}[HandoffExceptionWorkItem];

/**
 * The ONE declaration form of an exception (the compile surface STATIC-67 type
 * checks). The generics are inferred from the entry itself, so the work item, its
 * own target path and the source value type are checked at the SAME time:
 *   - an unknown / misspelled work item is not a `HandoffExceptionWorkItem`;
 *   - a field that is not a path of THAT work item's payload is not a
 *     `HandoffExceptionTargetField<WorkItem>`;
 *   - an unknown / misspelled source path — or one belonging to ANOTHER exit — is
 *     not a path of THIS work item's arriving exit projection;
 *   - a readable source whose VALUE type does not fit the target field is a type
 *     error (`HandoffExceptionCompatibility` = `never`).
 */
export function defineHandoffValueException<
  WorkItem extends HandoffExceptionWorkItem,
  Field extends HandoffExceptionTargetField<WorkItem>,
  From extends HandoffExceptionSourcePath<WorkItem>,
>(
  exception: {
    readonly work_item: WorkItem;
    readonly field: Field;
    readonly from: From;
  } & HandoffExceptionCompatibility<WorkItem, Field, From>,
): HandoffValueException {
  return { ...exception, [HANDOFF_EXCEPTION_TOKEN]: true } as unknown as HandoffValueException;
}

/**
 * THE sparse exception list (§1.9 真实例外).
 *
 * Only a value whose NAME/PATH differs between the arriving exit and the target
 * owner field lives here. Name unification comes FIRST (§1.9 「优先统一投影名称消除
 * 例外」): the scope identities and the changed-file set are projected by
 * `HANDOFF_UNIFIED_PROJECTIONS`, so what remains is a genuinely different path.
 * Time-sensitive (`expected_*`) and authored fields are decided BEFORE this list
 * is consulted, so an exception can never smuggle a snapshot or a call-time value.
 * The list carries no member-count obligation: a new real exception is one entry
 * that type-checks, a dead one is one entry that does not.
 */
export const HANDOFF_VALUE_EXCEPTIONS = [
  // `boundary close` returns `pre_commit_head`: that IS the candidate's base.
  defineHandoffValueException({
    work_item: 'execute.git-candidate',
    field: 'payload.candidate_base_ref',
    from: 'pre_commit_head',
  }),
] as const satisfies readonly HandoffValueException[];

/**
 * The fields the Brain / the arriving Role WRITES. §1.9 marks these per field
 * "由你撰写，不提供值"; they are the contract's own examples of authored members
 * (`verdict` / `summary` / `result` / `finding`), never a value the Runtime can
 * project. The set is membership-guarded against the delivered shape fields.
 */
const HANDOFF_AUTHORED_FIELDS: ReadonlySet<string> = new Set(['verdict', 'summary', 'result', 'finding']);

/**
 * The §3.1 route rows whose arriving result ADVANCES the mechanical sequence: the
 * catalog's declared successor is the next legal step. Every row is an existing
 * §3.1 `WHEN` key already referenced by the L2 artifact; the partition is closed
 * (a row outside both sets falls back to the branch read, never to a successor).
 */
const HANDOFF_ADVANCING_ROUTES: ReadonlySet<string> = new Set([
  'WORKER_RESULT',
  'CV_PASS',
  'STAGE_REVIEW_PASS',
  'accepted',
  'READY_TO_INTEGRATE',
  'FINDING_DISPOSITION',
  'WOL_STAGE_ROTATION_EXITED',
  'WOL_STAGE_ROTATION_ALREADY_EXITED',
]);

/**
 * The §3.1 route rows whose arriving result requires a DECISION (a Finding, a
 * repair route, a blocked verdict): the handoff points at the SAME-scope read
 * and never at a mechanical successor.
 */
const HANDOFF_BRANCH_ROUTES: ReadonlySet<string> = new Set([
  'CV_FINDINGS',
  'STAGE_REVIEW_FINDINGS',
  'STAGE_REVIEW_BLOCKED',
]);

function stageStepOf(id: string): StageSequenceStep | undefined {
  return STAGE_SEQUENCE_STEPS.find((step) => step.id === id);
}

function rowAtStep(id: string): WorkItemRow | undefined {
  return WORK_ITEM_ROWS.find((row) => row.runtime_links.step === id);
}

/** A Role-side catalog step owns an on-demand `envelope` skeleton, never a Brain request. */
function isRoleSideStep(step: StageSequenceStep): boolean {
  return step.shape.pointer === 'shape-query' && step.shape.surface === 'envelope';
}

/** The catalog's declared mechanical successors of one step (the `after` reverse image). */
function mechanicalSuccessors(stepId: string): readonly StageSequenceStep[] {
  return STAGE_SEQUENCE_STEPS.filter((step) => step.after.includes(stepId));
}

/**
 * The arriving route of ONE result: the L2 `per_result` entry whose legal labels
 * carry the arriving code, or — for a code-less success branch (`发布成功` /
 * `写入成功`) — the ONE condition entry the L2 declares. More than one match is
 * unprovable and yields `undefined`.
 */
type ArrivingRoute =
  | { readonly kind: 'route'; readonly pointer: WorkflowPointerRow; readonly result: string }
  | { readonly kind: 'unclassified' }
  | { readonly kind: 'declared-mechanical' };

function arrivingRoute(row: WorkItemRow, payload: unknown): ArrivingRoute {
  // The ARRIVING STEP's own row wins: the route is read in THAT row's declared
  // owner set, never from the nested envelope a request happens to embed. (The
  // arriving step is the work item — §1.9 同源覆盖 — so a nested role result can
  // never outvote the acceptance decision the same payload carries.)
  // The ARRIVING STEP's own row wins: the route is read in THAT row's declared
  // owner set, never from the nested envelope a request happens to embed (the
  // arriving step IS the work item — §1.9 同源覆盖 — so a nested role result can
  // never outvote the acceptance decision the same payload carries).
  // An ILLEGAL value (carried at the row's own read face, declared by no owner
  // member) is never an "unclassified but plausible" successor: fail closed.
  const { undeclared } = carriedResultValues(payload);
  for (const owner of row.allowed_results.owners) {
    const key = ownerKey(owner);
    if (undeclared.has(key)) return { kind: 'unclassified' };
  }
  const carriedCandidates = candidatesOf(payload, { preferArrived: false });
  const arrived = carriedCandidates.filter((candidate) => candidate.row === row);
  /** The row declares a CLOSED result domain, and the payload completed it. */
  const classifiedDomain = row.allowed_results.owners.length > 0 && arrived.length > 0;
  /** Codes the payload carries FOR THIS ROW (the row's own owner set was complete). */
  const arrivedForThisRow = carriedCandidates.some((candidate) => candidate.row === row);
  const matches: { readonly pointer: WorkflowPointerRow; readonly result: string }[] = [];
  for (const candidate of arrived) {
    for (const entry of row.per_result.entries) {
      if (!labelsOf(entry).includes(candidate.result)) continue;
      const pointer = targetRowOf(entry);
      if (pointer !== undefined) matches.push({ pointer, result: candidate.result });
    }
  }
  if (matches.length === 1) return { kind: 'route', pointer: matches[0].pointer, result: matches[0].result };
  // A CLOSED result domain that the payload completed, with no declared label
  // matching it (or matching more than one): UNCLASSIFIED. The caller answers the
  // same-scope read instead of a guessed successor. The discriminator is the
  // owner's own declaration (the row's owner set + its label set) — never a
  // second classification table here.
  if (classifiedDomain) return { kind: 'unclassified' };
  const conditions = row.per_result.entries.filter((entry) => entry.condition !== null);
  if (conditions.length !== 1) return { kind: 'declared-mechanical' };
  const pointer = targetRowOf(conditions[0]);
  return pointer === undefined ? { kind: 'declared-mechanical' } : { kind: 'route', pointer, result: '' };
}

/**
 * The route class of ONE arriving result, from the EXISTING owner constants:
 * an ACK advances only for the acceptance barrier's continue disposition, every
 * other ACK continuation is a pause (the flow waits), a declared decision route
 * is a branch, and anything unclassified is a branch (fail closed: a guessed
 * successor is worse than a read).
 */
function routeClassOf(
  route: { readonly pointer: WorkflowPointerRow } | undefined,
  payload: unknown,
): 'advance' | 'waiting' | 'branch' {
  // `undefined` here is the row that declares NO per-result branch at all (its
  // mechanical successor is the catalog's own single `after` edge), so the
  // declared classification IS `advance`. An arriving result whose value matches
  // no declared label never reaches this function: it is marked `unclassified`
  // upstream and answers the same-scope read.
  if (route === undefined) return 'advance';
  const when = route.pointer.when;
  if (when === 'TASK_RESULT_ACK') {
    const continuation = asRecord(payload)?.continuation_disposition;
    const declared =
      typeof continuation === 'string' && (ACK_CONTINUATION_DISPOSITIONS as readonly string[]).includes(continuation);
    return declared && continuation === 'CONTINUE' ? 'advance' : 'waiting';
  }
  if (HANDOFF_BRANCH_ROUTES.has(when)) return 'branch';
  return HANDOFF_ADVANCING_ROUTES.has(when) ? 'advance' : 'branch';
}

/** The one scope object a branch query is read at (only the known members). */
function scopeRecord(scope: HandoffScope | undefined): Readonly<Record<string, string>> {
  return {
    ...(scope?.stage_id === undefined ? {} : { stage_id: scope.stage_id }),
    ...(scope?.slice_id === undefined ? {} : { slice_id: scope.slice_id }),
  };
}

/** A deterministic identity for a projected value (object/array conflicts are real conflicts). */
function stableValueId(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** The declared field's value at the exit projection root (a direct field, never a guess). */
function projectedValue(source: unknown, field: string): unknown {
  const record = asRecord(source);
  if (record === undefined) return undefined;
  return Object.prototype.hasOwnProperty.call(record, field) ? record[field] : undefined;
}

/** One delivered field PATH split into its owner layer and its owner member name. */
function handoffPathParts(path: string): { readonly layer: string | undefined; readonly name: string } {
  const dot = path.indexOf('.');
  if (dot < 0) return { layer: undefined, name: path };
  return { layer: path.slice(0, dot), name: path.slice(dot + 1) };
}

/** The `request-root` layer id of the owner's own path axis (contracts §1.9 字段路径). */
const HANDOFF_REQUEST_ROOT_LAYER = 'request-root';

/**
 * The request-root CONTAINER members: their value is assembled from the delivered
 * layer paths (`payload.*` / `binding.*`), so they are the caller's to assemble —
 * never a projected value and never a "missing value" gap.
 */
const HANDOFF_CONTAINER_FIELDS: ReadonlySet<string> = new Set(['payload', 'binding']);

/** The arriving call's own scope identity, by the target's name (`stage` / `stage_id`). */
function scopeProjection(input: HandoffInput, key: 'stage_id' | 'slice_id'): unknown {
  const direct = key === 'stage_id' ? input.scope?.stage_id : input.scope?.slice_id;
  if (direct !== undefined) return direct;
  // The arriving request may carry the same identity under the OTHER name
  // (`stage` / `slice` — the boundary / worktree / wol request forms).
  const alias = key === 'stage_id' ? 'stage' : 'slice';
  for (const source of [input.payload, input.result]) {
    const value = projectedValue(source, key) ?? projectedValue(source, alias);
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * The arriving call's own commit: the boundary result names it `commit` while the
 * git event payload names it `commit_sha` — ONE fact, two names (§1.9 优先统一投影
 * 名称消除例外).
 */
function commitProjection(input: HandoffInput): unknown {
  for (const source of [input.result, input.payload]) {
    const value = projectedValue(source, 'commit');
    if (value !== undefined) return value;
  }
  return undefined;
}

/** The arriving call's own changed-file set (the target name is `paths`). */
function changedFilesProjection(input: HandoffInput): unknown {
  for (const source of [input.result, input.payload]) {
    const value = projectedValue(source, 'changed_files');
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * The arriving call's own integration result: the `integration apply` result this
 * step returned. Only a value that carries the owner-declared apply-result
 * members is projected — anything else is not that result and stays a gap.
 */
function integrationResultProjection(input: HandoffInput): unknown {
  const result = asRecord(input.result);
  if (result === undefined) return undefined;
  const declared = ['candidate_ref', 'candidate_base_ref', 'commit_sha', 'changed_files', 'dirty_after'];
  return declared.some((member) => result[member] !== undefined) ? input.result : undefined;
}

/**
 * The candidate fact ids the arriving call itself MATERIALIZED, read from the
 * owner-declared fact identity `mes:fact:git:<stage>:<slice>:candidate[:<tag>]`
 * (`execute/integration-state.ts` canonicalization of `execute.git_candidate`).
 * Anything that is not that identity is simply not a candidate fact.
 */
function materializedCandidateFactIds(result: unknown): readonly string[] {
  const materialized = asRecord(result)?.materialized;
  if (!Array.isArray(materialized)) return [];
  const ids: string[] = [];
  for (const ref of materialized) {
    const record = asRecord(ref);
    if (record === undefined || record.fact_kind !== 'git' || typeof record.fact_id !== 'string') continue;
    const parts = record.fact_id.split(':');
    if (parts.length < 6 || parts[0] !== 'mes' || parts[1] !== 'fact' || parts[2] !== 'git') continue;
    if (parts[5] !== 'candidate') continue;
    ids.push(record.fact_id);
  }
  return ids;
}

/**
 * The arriving call's own durable CANDIDATE identity (contracts §1.9 值交付 /
 * `contracts.md:228` 同 scope 可重读事实直接投影): the ONE `execute.git_candidate`
 * fact this call just materialized in the SAME scope, whose attempt-scoped
 * identity IS the canonical candidate ref the owner's own derivation returns
 * (`canonicalCandidateRef`).
 *
 * Projected only when the fact is UNIQUE and its scope is the arriving one; a
 * second candidate fact, a foreign scope or an unreadable identity yields
 * `undefined`, so the ordinary rules decide and no ref is guessed.
 */
function candidateRefProjection(input: HandoffInput): unknown {
  const factIds = materializedCandidateFactIds(input.result);
  if (factIds.length !== 1) return undefined;
  const parts = factIds[0].split(':');
  const stageId = parts[3];
  const sliceId = parts[4];
  if (stageId === undefined || sliceId === undefined) return undefined;
  const arrivingStage = scopeProjection(input, 'stage_id');
  const arrivingSlice = scopeProjection(input, 'slice_id');
  if (arrivingStage !== undefined && arrivingStage !== stageId) return undefined;
  if (arrivingSlice !== undefined && arrivingSlice !== sliceId) return undefined;
  try {
    return canonicalCandidateRef(stageId, sliceId, attemptScopeOfWorkId(factIds[0]));
  } catch {
    return undefined;
  }
}

/**
 * The declared NAME UNIFICATION of the value delivery (§1.9 「优先统一投影名称消除
 * 例外」+「包含既有 `scope.*` 归一」): the successor field NAMES that are the arriving
 * call's own scope / output under ANOTHER name. ONE table keyed by the TARGET name
 * (never by work item), so every successor that reuses the name is covered and no
 * per-work-item exception is needed. A name whose source is absent falls through to
 * the ordinary rules (same-named value, exception, gap). The `candidate_ref` entry
 * is the one directly-projected DURABLE fact identity (contracts.md:228: the fact
 * is unique and in the arriving scope, and the ref is the owner's own derivation).
 */
const HANDOFF_UNIFIED_PROJECTIONS: Readonly<Record<string, (input: HandoffInput) => unknown>> = {
  stage: (input) => scopeProjection(input, 'stage_id'),
  stage_id: (input) => scopeProjection(input, 'stage_id'),
  slice: (input) => scopeProjection(input, 'slice_id'),
  slice_id: (input) => scopeProjection(input, 'slice_id'),
  commit_sha: commitProjection,
  paths: changedFilesProjection,
  integration_result: integrationResultProjection,
  candidate_ref: candidateRefProjection,
};

/**
 * The OWNER event identity a `shape-query` entry consumes, read from THAT
 * surface's own declaration — never from the query's `kind` (a `wol` kind is an
 * operation, an `evidence-publish` kind is a family, and neither is an event):
 *   - `mes-materialize`: the shape kind IS a registered semantic-event kind
 *     (`MES_SEMANTIC_EVENT_CATALOG`), so it is delivered only while registered;
 *   - `wol`: the OPERATION alone decides its event kind (§1.2), so the value is
 *     the WOL owner's own derivation;
 *   - every other surface declares no single event identity: `evidence publish`
 *     carries the caller's registered event and has NO family → event_kind set
 *     (contracts §1.1), so there is no owner event name to deliver.
 */
function entryEventKindOf(step: StageSequenceStep): string | undefined {
  if (step.shape.pointer !== 'shape-query') return undefined;
  const shape = step.shape;
  if (shape.surface === 'mes-materialize') {
    return MES_SEMANTIC_EVENT_CATALOG.entries.has(shape.kind) ? shape.kind : undefined;
  }
  if (shape.surface === 'wol') return deriveWolEventKind(shape.kind);
  return undefined;
}

/**
 * Describe ONE successor field PATH (`tech-spec/contracts.md` §1.9 值交付).
 *
 * Order is semantic:
 *   ① a call-time value (`expected_*`) is ALWAYS a `source`, and an authored
 *      member is ALWAYS the caller's (`author`) — neither can be overridden;
 *   ② the successor ENTRY's own declarations (`domain` / `operation` / the event
 *      kind) are the catalog's values, never the arriving call's same-named ones;
 *   ③ a request-root container is the caller's to assemble from the delivered
 *      layer paths;
 *   ④ the declared name unification (`HANDOFF_UNIFIED_PROJECTIONS`) projects the
 *      arriving call's own scope / output under the target's name;
 *   ⑤ the binding members an existing Work already authorizes are call-time
 *      reads (`source`), never values of THIS call;
 *   ⑥ then a directly trusted same-named value, then a declared exception.
 *
 * A conflict between two sources and an unreadable exception source are `gap`s,
 * never a silent pick.
 */
function describeHandoffField(
  workItem: string,
  path: string,
  input: HandoffInput,
  successor: StageSequenceStep,
  arrivingStepId: string | undefined,
): HandoffFieldDescription {
  const { layer, name } = handoffPathParts(path);
  if (name.startsWith('expected_')) {
    return {
      source: `调用时读取 \`${path}\`（对象：目标现场 / 当前 worktree），禁止携带快照值`,
    };
  }
  if (HANDOFF_AUTHORED_FIELDS.has(name)) {
    return { author: `由你撰写，不提供值（\`${path}\` 的作者归属见该 owner 声明）` };
  }
  // ② The successor entry's OWN declaration (contracts §1.9 值交付: `domain` /
  // `operation` name the entry the request is FOR, not the call that just ran).
  const entryRoot = entryRootValuesOf(successor);
  const declaredRoot = entryRoot[name];
  // A FLAT declaration's members ARE the request root, so an unlayered path is a
  // request-root member too (the owner declares no second layer for it).
  const atRequestRoot = layer === HANDOFF_REQUEST_ROOT_LAYER || layer === undefined;
  if (atRequestRoot && declaredRoot !== undefined) return { value: declaredRoot };
  if (atRequestRoot && name === 'event_kind') {
    const kind = entryEventKindOf(successor);
    if (kind !== undefined) return { value: kind };
    // A publish entry's event is the caller's own registered event (no closed
    // set, contracts §1.1), so it is written, never a projected shape kind.
    if (successor.shape.pointer === 'shape-query' && successor.shape.surface === 'evidence-publish') {
      return {
        author: `由你撰写：本次 publish 的 \`event_kind\`（owner: mes/semantic-event.ts#MES_SEMANTIC_EVENT_CATALOG 的已登记事件；evidence publish 的 event 由调用方提供、无闭集）`,
      };
    }
  }
  // ③ A request-root container: assembled from the delivered layer paths.
  if (layer === HANDOFF_REQUEST_ROOT_LAYER && HANDOFF_CONTAINER_FIELDS.has(name)) {
    return {
      author: `由 \`${name}.*\` 各字段组成（组装时不得补充或改写；各成员的取值见同名路径）`,
    };
  }
  // ④ The declared name unification (scope identities / path set / apply result).
  const unified = HANDOFF_UNIFIED_PROJECTIONS[name];
  if (unified !== undefined) {
    const projected = unified(input);
    if (projected !== undefined) return { value: projected };
  }
  // ⑤ The binding members the existing Work already authorizes: a call-time read
  // that a post-Work event may OMIT (contracts §2.1.3 已建立 Work 的后续动作版本字段
  // 可省略), so they are never a value of THIS call.
  // ⑥a `execution_mode` / `authority_refs` are the CALLER's own declaration: the
  // materializer REQUIRES them on every semantic event (no owner can derive them
  // from a result), so they are authored, never "missing".
  if (name === 'execution_mode') {
    return { author: `由你撰写：该 request 的 \`execution_mode\`（owner: mes/semantic-event.ts#MesSemanticEventBinding）` };
  }
  if (name === 'authority_refs') {
    return { author: `由你撰写：本次请求所依据的 Authority 引用（owner: mes/materialize.ts 的 binding.authority_refs 校验）` };
  }
  // ⑥b The version members an EXISTING Work already authorizes: a call-time read the
  // event MAY omit (contracts §2.1.3), so they are never a value of THIS call.
  if (layer === 'binding') {
    return {
      source: `调用时从该 Work 的 durable 授权关系解析（已建立 Work 的后续事件可省略，显式提交即精确校验；owner: tech-spec/contracts.md §2.1.3）`,
    };
  }
  const carried: unknown[] = [];
  for (const source of [input.payload, input.result]) {
    const value = projectedValue(source, name);
    if (value !== undefined) carried.push(value);
  }
  const identities = new Set(carried.map((value) => stableValueId(value)));
  if (identities.size === 1) return { value: carried[0] };
  if (identities.size > 1) {
    return {
      gap: `同名值冲突：本次结果携带多个不同的 \`${path}\` 取值，来源不唯一，不填猜测值`,
    };
  }
  // (S96 SR-2 recheck D4) A real exception reads the exit of the work item's OWN
  // arriving entry — the catalog's `after` predecessor. The exception applies only
  // while the arriving step really IS that entry; an unknown / different arrival
  // leaves the field a gap (fail closed), never a value read from another exit.
  const declaredArrivingStep = (HANDOFF_EXCEPTION_ARRIVING_STEP as Readonly<Record<string, string>>)[workItem];
  const exception =
    arrivingStepId !== undefined && declaredArrivingStep === arrivingStepId
      ? (HANDOFF_VALUE_EXCEPTIONS as readonly HandoffValueException[]).find(
          (candidate) => candidate.work_item === workItem && candidate.field === path,
        )
      : undefined;
  if (exception !== undefined) {
    for (const source of [input.result, input.payload]) {
      const value = projectedValue(source, exception.from);
      if (value !== undefined) return { value };
    }
    return { gap: `例外来源 \`${exception.from}\` 在本结果中不可读，不填猜测值` };
  }
  return {
    gap: `本结果未携带 \`${path}\` 的同名可信值：按目标 owner 声明取值，不填猜测值`,
  };
}

/** The closed field delivery of one successor request shape (the owner's field paths). */
function deliverHandoffFields(
  workItem: string,
  fields: readonly string[],
  input: HandoffInput,
  successor: StageSequenceStep,
  arrivingStepId: string | undefined,
): Readonly<Record<string, HandoffFieldDescription>> {
  const delivery: Record<string, HandoffFieldDescription> = {};
  for (const field of fields) {
    delivery[field] = describeHandoffField(workItem, field, input, successor, arrivingStepId);
  }
  return delivery;
}

/**
 * (STATIC-67 / contracts §1.9) The closed field delivery of ONE catalog work item's
 * successor request — the SAME projection `deriveNextStep` attaches, exposed so a
 * leg can check EVERY entry's delivered values against its own owner validator,
 * including an entry no catalog predecessor reaches. Pure: it reads the owner
 * declarations (`resolveStepShape`) and the arriving call only.
 */
export function deliverHandoffRequest(
  workItem: string,
  input: HandoffInput,
): HandoffRequestDelivery | undefined {
  const step = stageStepOf(workItem);
  if (step === undefined) return undefined;
  const requestShape = resolveStepShape(step);
  if (!requestShape.ok) return undefined;
  // The arriving step is not named here, so an exception (which reads the arriving
  // EXIT) stays a gap: the delivered SHAPE is what this seam answers.
  return { shape: step.shape, fields: deliverHandoffFields(step.id, requestShape.fields, input, step, undefined) };
}

/**
 * (S96-D-T01 / PO-S96-D-01; contracts §1.9) The successor ENTRY's own root
 * values, read from the catalog's `operation` declaration of that step: the
 * declaration IS `proofloop <domain> <operation>` for every public CLI form, and
 * the tool-layer entries (a script) declare neither.
 */
function entryRootValuesOf(step: StageSequenceStep): Readonly<Record<string, string>> {
  const match = /^proofloop (\S+) (\S+)$/u.exec(step.operation);
  if (match === null) return {};
  return { domain: match[1], operation: match[2] };
}

/**
 * Derive the ONE `next_step` of an already-accepted real result (§1.9).
 *
 * Returns `undefined` when the arriving step is not a catalog step or when the
 * destination cannot be proven from the owners — the operation output then stays
 * byte-identical instead of carrying a guess.
 */
export function deriveNextStep(input: HandoffInput): HandoffNextStep | undefined {
  const step =
    input.step_id === undefined
      ? input.shape === undefined
        ? undefined
        : resolveStageSequenceStepByShape(input.shape.surface, input.shape.kind)
      : stageStepOf(input.step_id);
  if (step === undefined) return undefined;
  const row = rowAtStep(step.id);
  if (row === undefined) return undefined;
  // The flow signal is the EXISTING owner's answer: `stop` delivers its typed
  // blockers ONLY (a stopped cycle has no legal successor).
  if (input.flow.flow_stop === 'stop') {
    return { flow_stop: 'stop', blockers: [...(input.flow.blockers ?? [])] };
  }
  const arrived = arrivingRoute(row, input.payload);
  if (arrived.kind === 'unclassified') {
    // FAIL CLOSED (§1.9): an arriving value the owner does not classify is never
    // read as a successor — the Brain gets the SAME-scope read instead.
    return {
      flow_stop: 'non-stop',
      query: { operation: 'proofloop work-item', scope: scopeRecord(input.scope) },
    };
  }
  const route = arrived.kind === 'route' ? { pointer: arrived.pointer, result: arrived.result } : undefined;
  const routeClass = routeClassOf(route, input.payload);
  if (routeClass === 'waiting') {
    return { flow_stop: 'non-stop', waiting_for: 'brain_continuation_decision' };
  }
  if (routeClass === 'branch') {
    return {
      flow_stop: 'non-stop',
      query: { operation: 'proofloop work-item', scope: scopeRecord(input.scope) },
    };
  }
  const successors = mechanicalSuccessors(step.id);
  if (successors.length === 0) return { flow_stop: 'non-stop' };
  if (successors.length > 1) {
    // Two declared successors: WHICH one applies is the Brain's branch decision,
    // taken on the L2 record the existing read query renders.
    return {
      flow_stop: 'non-stop',
      query: { operation: 'proofloop work-item', scope: scopeRecord(input.scope) },
    };
  }
  const successor = successors[0];
  if (isRoleSideStep(successor)) {
    // The Role skeleton is built ON DEMAND from the existing shape query after
    // the Brain decides to dispatch — never pre-filled into the handoff.
    if (successor.shape.pointer !== 'shape-query') return undefined;
    return {
      flow_stop: 'non-stop',
      query: {
        operation: 'proofloop shape query',
        scope: { surface: 'envelope', kind: successor.shape.kind },
      },
    };
  }
  const successorRow = rowAtStep(successor.id);
  const requestShape = resolveStepShape(successor);
  if (!requestShape.ok) return undefined;
  const read = route === undefined ? successorRow?.completion_criteria : route.pointer.read;
  if (read === undefined) return undefined;
  return {
    flow_stop: 'non-stop',
    work_item: successor.id,
    read,
    operation: successor.operation,
    request: {
      shape: successor.shape,
      fields: deliverHandoffFields(successor.id, requestShape.fields, input, successor, step.id),
    },
  };
}

/**
 * Attach the handoff to an ALREADY-ACCEPTED operation result as ONE non-durable
 * object field beside the existing keys (§1.9). Everything else in the envelope
 * is kept byte for byte; an unprovable handoff attaches nothing.
 */
export function withNextStep<T extends object>(
  envelope: T,
  nextStep: HandoffNextStep | undefined,
): T & { readonly next_step?: HandoffNextStep } {
  return nextStep === undefined ? envelope : { ...envelope, next_step: nextStep };
}
