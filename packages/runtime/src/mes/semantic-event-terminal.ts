/**
 * @proofloop/runtime — mechanical catalog family: PROJECT_READY terminal
 * (R5-B / G6, ADR-026 / E2E-33 / STATIC-41, .agents/contracts/brain/automation/execution.md#/entities/stage-readiness /
 * §2.2.2, .agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary /
 * delivery-cycle-semantics).
 *
 * Brain owns the `PROJECT_READY` authorization and the canonical planned
 * Stage-ID set from the active Project Stage Map; Runtime derives the current
 * delivery-cycle identity (when uniquely recoverable), the exact
 * same-cycle accepted-stage support closure, the current terminal chain tip
 * (`supersedes_project_ready_ref` — never caller-supplied) and the open
 * HUMAN_REQUIRED condition check. MES never reads the Project Stage Map and
 * never chooses the planned set.
 *
 * ONE high-level semantic event `project.ready` makes the materializer:
 *
 *   - validate the caller's `planned_stage_ids` (canonical /^S\d+$/,
 *     non-empty, de-duplicated, ascending stable);
 *   - resolve the unique current open delivery cycle over the planning
 *     bindings (ambiguous / missing → typed no-write);
 *   - fail closed when the current cycle has an open legal HUMAN_REQUIRED
 *     condition (resolveHumanRequiredConditions) — a terminal never closes a
 *     cycle with an unresolved user-decision pause (.agents/contracts/brain/automation/execution.md#/entities/stage-readiness);
 *   - resolve the current terminal chain tip (the unique non-referenced
 *     cycle-bearing `project_ready` terminal in the current durable set) and
 *     derive `supersedes_project_ready_ref` (null for a new chain root; the
 *     exact tip fact_id otherwise);
 *   - construct the deterministic terminal fact
 *     (`mes:fact:project_ready:<cycle>`) and PRE-VALIDATE its
 *     cycle-scoped accepted-stage support obligation with the SAME oracle the
 *     store write boundary uses (verifyProjectReadySupportError over
 *     current ∪ submitted) — a missing planned Stage, an unsorted/malformed
 *     planned set and a duplicate accepted-stage support are typed no-writes
 *     here, before the store re-checks them atomically. (S49-B-T01 /
 *     PO-S49-B-02: the cycle-wide EXTRA-support rejection is retired — the
 *     support set is a superset obligation, so an extra same-cycle support is
 *     never a no-write.)
 *
 * Replay is idempotent (byte-identical terminal collapses); a different
 * payload under the same deterministic terminal fact_id is a typed conflict.
 */
import {
  probeCurrentAcceptedGeneration,
} from './binding';
import {
  isCycleClosed,
  supportScopeOfContext,
} from './cycle';
import { verifyProjectReadySupportError } from './terminal';
import { resolveHumanRequiredConditions } from './human-required-oracle';
import { projectPendingCleanupLanes } from './status';
import { canonicalStringify } from '../canonical';
import { materializeFail } from './materialization-error';
import { isCanonicalWorktreeIdentity } from '../git-worktree';
import type {
  MesSemanticEvent,
  MesSemanticEventCatalogEntry,
  MesSemanticEventHandler,
  MesSemanticEventMaterialization,
} from './semantic-event';
import type { MesFactEnvelope, MesGitBasis } from './types';
import { isNonEmptyString } from './semantic-event-common';

/** The one PROJECT_READY event kind. */
export const PROJECT_READY_EVENT_KIND = 'project.ready';

/** The terminal's git basis from the event binding (closed shape). */
function terminalGitBasis(event: MesSemanticEvent, eventKind: string): MesGitBasis {
  const basis = event.binding.git_basis;
  if (basis === undefined || typeof basis !== 'object' || basis === null) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a git_basis (integrated snapshot basis) — no-write`, eventKind);
  }
  const record = basis as unknown as Record<string, unknown>;
  const head = record.head;
  const branch = record.branch;
  const worktree = record.worktree;
  if (typeof head !== 'string' || !/^[0-9a-f]{40}$/.test(head)) {
    materializeFail('invalid-field', `semantic event ${eventKind} git_basis.head must be a 40-char lowercase Git SHA — no-write`, eventKind);
  }
  if (!isNonEmptyString(branch)) {
    materializeFail('invalid-field', `semantic event ${eventKind} git_basis.branch must be a non-empty string — no-write`, eventKind);
  }
  if (!isCanonicalWorktreeIdentity(worktree)) {
    materializeFail('invalid-field', `semantic event ${eventKind} git_basis.worktree must be a canonical root-relative path — no-write`, eventKind);
  }
  return { head, branch, worktree };
}

/** Validate the caller's planned Stage-ID set (closed canonical form). */
function canonicalPlannedStageIds(event: MesSemanticEvent, eventKind: string): string[] {
  const raw = event.payload.planned_stage_ids;
  if (!Array.isArray(raw) || raw.length === 0) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a non-empty planned_stage_ids array — no-write`, eventKind);
  }
  const seen = new Set<string>();
  const planned: string[] = [];
  for (const id of raw) {
    if (typeof id !== 'string' || !/^S\d+$/.test(id)) {
      materializeFail('invalid-field', `semantic event ${eventKind} planned_stage_ids entry ${JSON.stringify(id)} is not a canonical Stage ID (/^S\\d+$/) — no-write`, eventKind);
    }
    if (seen.has(id)) {
      materializeFail('invalid-field', `semantic event ${eventKind} planned_stage_ids contains duplicate ${JSON.stringify(id)} — no-write`, eventKind);
    }
    seen.add(id);
    planned.push(id);
  }
  for (let i = 1; i < planned.length; i++) {
    if (planned[i] <= planned[i - 1]) {
      materializeFail('invalid-field', `semantic event ${eventKind} planned_stage_ids must be ascending stable without duplicates — no-write`, eventKind);
    }
  }
  return planned;
}

/** Resolve the current terminal chain tip (unique non-referenced cycle-bearing terminal). */
function resolveTerminalChainTip(eventKind: string, current: readonly MesFactEnvelope[]): string | null {
  const terminals = current.filter(
    (fact) => fact.fact_kind === 'project_ready' && isNonEmptyString(fact.delivery_cycle_id),
  );
  if (terminals.length === 0) return null;
  const referenced = new Set<string>();
  for (const terminal of terminals) {
    const ref = terminal.supersedes_project_ready_ref;
    if (typeof ref === 'string' && ref.length > 0) referenced.add(ref);
  }
  const tips = terminals.filter((terminal) => !referenced.has(terminal.fact_id));
  if (tips.length === 0) {
    // The existing chain is broken (directed cycle) — fail closed instead of
    // guessing a predecessor; the store would reject it identically.
    materializeFail('binding-mismatch', `semantic event ${eventKind} existing terminal chain has no tip (directed cycle) — no-write`, eventKind);
  }
  if (tips.length > 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} existing terminal chain has ${tips.length} tips — unable to derive a unique predecessor, no-write`,
      eventKind,
    );
  }
  return tips[0].fact_id;
}

/**
 * The ONE mechanical PROJECT_READY family handler.
 */
export const projectReadyHandler: MesSemanticEventHandler = (event, context) => {
  const eventKind = event.event_kind;
  const planned = canonicalPlannedStageIds(event, eventKind);
  const gitBasis = terminalGitBasis(event, eventKind);

  // Resolve the TARGET cycle: every cycle carried by the cycle-anchored
  // planning bindings. Once a terminal exists for that cycle, the cycle is
  // closed, so replay/conflict detection must still reach the terminal even
  // though there is no OPEN cycle left.
  const allCycles = new Set<string>();
  for (const fact of context.current) {
    // Candidate cycles come from the cycle-anchored PLANNING bindings; whether
    // a candidate is CLOSED is decided only by the owner below.
    if (fact.fact_kind !== 'planning_verification_result' && fact.fact_kind !== 'plan_acceptance') continue;
    const cycle = fact.plan_binding?.delivery_cycle_id;
    if (isNonEmptyString(cycle)) allCycles.add(cycle);
  }
  if (allCycles.size === 0) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} has no open delivery cycle — PROJECT_READY requires an accepted Plan generation, no-write`,
      eventKind,
    );
  }
  // (S51-B-T04) Durable-side closedness scope of this resolution (see the same
  // wiring in the Planning handler): durable membership + the ONE classification
  // of this view, shared by every cycle asked below.
  const supportScope = supportScopeOfContext(context);
  const openCycles = new Set<string>();
  for (const cycle of allCycles) {
    // (S23-C-T01 / DEV-01) The ONE owner decides closedness over the FULL
    // accepted-stage support closure: a residual terminal never closes a cycle.
    if (!isCycleClosed(context.current, cycle, supportScope)) openCycles.add(cycle);
  }
  let cycle: string;
  if (allCycles.size === 1) {
    cycle = [...allCycles][0];
  } else if (openCycles.size === 1) {
    cycle = [...openCycles][0];
  } else {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} cannot resolve a unique current delivery cycle（cycles: ${[...allCycles].sort().join(', ')}）— no-write`,
      eventKind,
    );
  }

  // Replay / conflict gate over the deterministic terminal fact identity
  // (one terminal per cycle). Byte-identical replay collapses; a different
  // payload under the same terminal identity is a typed conflict no-write.
  const terminalFactId = `mes:fact:project_ready:${cycle}`;
  const existingTerminal = context.current.find(
    (fact) => fact.fact_kind === 'project_ready' && fact.fact_id === terminalFactId,
  );
  if (existingTerminal !== undefined) {
    const samePayload =
      existingTerminal.planned_stage_ids !== undefined &&
      existingTerminal.planned_stage_ids.join(',') === planned.join(',') &&
      existingTerminal.delivery_cycle_id === cycle &&
      existingTerminal.git_basis !== undefined &&
      canonicalStringify(existingTerminal.git_basis) === canonicalStringify(gitBasis);
    if (samePayload) return { facts: [existingTerminal] }; // byte-identical replay
    materializeFail(
      'conflict',
      `semantic event ${eventKind} durable project_ready terminal ${JSON.stringify(terminalFactId)} already exists with a different payload — same terminal identity, different planned set / basis, no-write`,
      eventKind,
    );
  }

  // (S59-A-T02 / PO-S59-A-02 / tech-spec/contracts.md#/entities/terminal-cleanup-ordering-contract)
  // Necessary cleanup precedes the terminal that closes the cycle. The judgment
  // is the SAME `cleanup_pending` rule the status projection derives (per-lane
  // authorizing integration without a same-lane authorizing cleanup), narrowed
  // to THIS terminal's own delivery cycle: every lane this cycle left pending
  // blocks the write and is named. A completed same-cycle cleanup closes the
  // condition (the projection then names nothing) — the ordering edge is
  // one-way (cleanup → terminal) and cleanup never reads a terminal fact.
  const pendingCleanup = ((): ReturnType<typeof projectPendingCleanupLanes> => {
    try {
      return projectPendingCleanupLanes(context.current, cycle);
    } catch (error) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} cannot derive the pending execution cleanup of delivery cycle ${JSON.stringify(cycle)}: ${error instanceof Error ? error.message : String(error)} — terminal write fail closed, no-write`,
        eventKind,
      );
    }
  })();
  if (pendingCleanup.length > 0) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} delivery cycle ${JSON.stringify(cycle)} still carries pending execution cleanup for lane(s) ${pendingCleanup
        .map((lane) => `${lane.stage_id}/${lane.slice_id}${lane.work_id === undefined ? '' : ` (${lane.work_id})`}`)
        .join(', ')} — cleanup precedes the terminal that closes the cycle, no-write`,
      eventKind,
    );
  }

  // Any OPEN HUMAN_REQUIRED condition blocks the terminal
  // (.agents/contracts/brain/automation/execution.md#/entities/stage-readiness: "open HUMAN_REQUIRED condition 存在时 terminal write
  // fail closed"). (S49-B-T01 / PO-S49-B-03) The condition set is PROJECT-SCOPED:
  // the target cycle is passed as an ATTRIBUTION hint only, so an unresolved
  // human decision of a historical generation blocks the conclusion just like a
  // current one — the generation that originated a condition is reported, never
  // used to exempt it.
  const openConditions = resolveHumanRequiredConditions(context.current, { currentCycleId: cycle });
  if (openConditions.length > 0) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} delivery cycle ${JSON.stringify(cycle)} has ${openConditions.length} open HUMAN_REQUIRED condition(s) in the PROJECT scope: ${openConditions
        .map((condition) => `${JSON.stringify(condition.finding.fact_id)} (origin delivery cycle ${JSON.stringify(condition.originCycle)})`)
        .join(', ')} — terminal write fail closed, no-write`,
      eventKind,
    );
  }

  // Every planned Stage must carry a durable accepted-Plan generation of the
  // SAME cycle (the terminal's support cohort closes against these).
  for (const stageId of planned) {
    probeCurrentAcceptedGeneration(eventKind, context.current, stageId, cycle);
  }

  // Derive the terminal predecessor from the current chain (never caller-
  // supplied).
  const supersedes = resolveTerminalChainTip(eventKind, context.current);

  const terminal: MesFactEnvelope = {
    schema_version: 2,
    fact_id: terminalFactId,
    fact_kind: 'project_ready',
    created_by: 'brain',
    authority_refs: [...event.binding.authority_refs],
    planned_stage_ids: planned,
    delivery_cycle_id: cycle,
    supersedes_project_ready_ref: supersedes,
    git_basis: gitBasis,
  } as MesFactEnvelope;

  // PRE-VALIDATE the cycle-scoped accepted-stage support obligation with
  // the SAME oracle the store write boundary uses (over current ∪ submitted),
  // so a missing planned Stage, an unsorted/malformed planned set and a
  // duplicate same-cycle support are typed no-writes here before the store
  // re-checks them atomically (an EXTRA same-cycle support is retired as a
  // rejection — S49-B-T01 / PO-S49-B-02).
  const closureError = verifyProjectReadySupportError(terminal, [...context.current, terminal]);
  if (closureError !== undefined) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} PROJECT_READY support closure failed: ${closureError} — no-write`,
      eventKind,
    );
  }

  return { facts: [terminal] };
};

/**
 * The ONE mechanical catalog entry of the PROJECT_READY family.
 */
export const PROJECT_READY_ENTRY: MesSemanticEventCatalogEntry = {
  event_kind: PROJECT_READY_EVENT_KIND,
  caller_fields: ['planned_stage_ids'],
  required_caller_fields: ['planned_stage_ids'],
  runtime_derived_fields: [
    'fact_id',
    'delivery_cycle_id',
    'supersedes_project_ready_ref',
    'generation',
    'accepted_stage_support',
    'planned_set_closure',
    'open_human_required',
  ],
  durable_outputs: [{ fact_kind: 'project_ready', mutability: 'immutable' }],
  reused_oracles: [
    'resolvePlanAcceptanceGenerationTips',
    'isCycleBearingPlanAcceptanceGeneration',
    'verifyProjectReadySupportError',
    'resolveHumanRequiredConditions',
  ],
  forbidden_caller_fields: [
    'fact_id',
    'delivery_cycle_id',
    'supersedes_project_ready_ref',
    'generation',
    'accepted_stage_support',
    'planned_set_closure',
    'open_human_required',
    'facts',
    'route',
    'next_action',
  ],
  failure_codes: ['invalid-field', 'binding-mismatch', 'conflict', 'invalid-derived-fact', 'unreadable'],
  replay_identity: ['delivery_cycle_id', 'planned_stage_ids'],
  canonicalization: [
    'fact_id = mes:fact:project_ready:<cycle> (deterministic; one terminal per cycle)',
    'delivery_cycle_id = unique current open cycle resolved from planning bindings',
    'supersedes_project_ready_ref = current unique terminal chain tip or null (never caller-supplied)',
    'every planned Stage is COVERED by a same-cycle accepted-stage support; a duplicate same-cycle support is a no-write; an extra same-cycle support is NOT a no-write (verifyProjectReadySupportError)',
    'any open HUMAN_REQUIRED condition of the PROJECT (any delivery generation; not generation-filtered) blocks terminal write (fail closed)',
  ],
};