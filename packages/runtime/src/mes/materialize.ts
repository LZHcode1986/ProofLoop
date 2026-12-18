/**
 * @proofloop/runtime — MES semantic-event materializer.
 *
 * Ownership (.agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary / architecture
 * #/entities/mes-operational-transaction-boundary; ADR-026 / E2E-33 /
 * STATIC-41). This is the ONE NORMAL Brain-facing durable-mutation seam above
 * the existing transaction layer. For one high-level semantic event it:
 *
 *   1. validates the closed semantic-event input against the mechanical event
 *      catalog (unknown event kind / unknown field / Runtime-derived or
 *      durable-plumbing field / non-NORMAL execution mode all fail closed
 *      BEFORE any state is read);
 *   2. reads the current root-bound durable state ONCE;
 *   3. lets the family handler resolve the current cycle / accepted
 *      generation / Work lineage / source Finding / Git relation and derive the
 *      durable fact delta with the existing builders/validators;
 *   4. validates the derived envelopes and enforces that the family only
 *      materializes the durable outputs its catalog entry owns;
 *   5. invokes the existing `MesTransactionLayer` ONCE for the atomic write
 *      (preserve-by-default, complete-resulting-state validation, idempotency
 *      and conflict semantics all stay in the transaction layer);
 *   6. returns a NARROW materialization result (semantic refs + Git basis) or a
 *      typed no-write failure.
 *
 * It never selects route, repair, Replan, next Task, next Stage or next action;
 * it never retries automatically; the full transaction detail
 * (`preservedFactIds`, resulting set, snapshot SHA) stays inside the
 * transaction result and out of the Brain-facing payload.
 *
 * The materializer is Runtime-internal and reuses the low-level fact-delta
 * transaction API — which is exactly why that API is no longer the normal
 * Brain-facing application seam.
 */
import { MesSnapshotStore, MesSnapshotStoreError } from './store';
import { isMesInitialized, MesBootstrapError } from './bootstrap';
import { MesTransactionError, MesTransactionLayer, type MesTransactionBinding } from './transaction';
import {
  EVIDENCE_NON_EXECUTE_EVENT_KINDS,
  EvidenceBindingError,
  evidenceBoundNonExecuteEventKindError,
  executionFamilyError,
  mergeEvidenceViews,
  parseEvidenceBinding,
  resolveCrossSourceOccupancy,
  resolveEvidenceBindingViews,
  type CrossSourceOccupancyExemption,
  type MesEvidenceBinding,
} from '../evidence/evidence-binding';
import { EvidenceError } from '../evidence/flow-evidence';
import {
  assembleCycleClosureContext,
  readCyclePlanningEvidenceViews,
  type CycleClosureContext,
} from '../evidence/flow-evidence-publish';
import { canonicalStringify } from '../canonical';
import { isCycleClosed, resolveCurrentOpenCycle, supportScopeOfContext } from './cycle';
import { readGitHead } from '../git-source';
import {
  completeRequestVersionObject,
  exactMatchBindingCriticalIdentityError,
  isCanonicalAuthorityRef,
  resolveCurrentAcceptedGeneration,
} from './binding';
import { isCanonicalStageId } from '@proofloop/kernel';
import { STAGE_REVIEW_EVENT_KIND, resolveStageReviewMesExit } from './semantic-event-review';
import {
  GIT_CANDIDATE_EVENT_KIND,
  GIT_CLEANUP_EVENT_KIND,
  GIT_INTEGRATION_EVENT_KIND,
} from './semantic-event-git';
import { LANE_START_EVENT_KIND } from './semantic-event-lane';
import { FINDING_DISPOSITION_EVENT_KIND } from './semantic-event-finding';
import { INTEGRATION_FAILURE_EVENT_KIND } from './semantic-event-integration';
import { TASK_START_EVENT_KIND } from './semantic-event-task-start';
import { TASK_RESULT_ACCEPT_EVENT_KIND } from './semantic-event-task-result';
import { CV_RESULT_EVENT_KIND } from './semantic-event-cv';
import { SchemaValidationError, validateMesFactEnvelope } from './validate';
import {
  MES_FORBIDDEN_CALLER_FIELDS,
  MES_SEMANTIC_EVENT_BINDING_KEYS,
  MES_SEMANTIC_EVENT_CATALOG,
  MES_SEMANTIC_EVENT_KEYS,
  type MesSemanticEvent,
  type MesSemanticEventCatalog,
  type MesSemanticEventCatalogEntry,
  type MesSemanticEventHandler,
  type MesSemanticEventMaterializationContext,
  type MesSemanticEventMaterialization,
} from './semantic-event';
import type { MesFactEnvelope, MesFactKind, MesGitBasis } from './types';

// The typed no-write failure vocabulary lives in its own module so the ONE
// mechanical event catalog and the per-family handlers can raise typed
// failures without importing this composing materializer (no module cycle).
import {
  MesMaterializationError,
  materializeFail,
  type MesMaterializationErrorCode,
} from './materialization-error';

export { MesMaterializationError, materializeFail } from './materialization-error';
export type { MesMaterializationErrorCode } from './materialization-error';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Event-layer shape findings (S94-E-T01 / PO-S94-E-01)
// ---------------------------------------------------------------------------

/**
 * One independently judgeable shape finding of the semantic-event request
 * layers. It keeps the EXISTING typed family code and the pre-patch text, so a
 * single finding stays byte-identical to what the materializer already emitted.
 */
export interface MesEventShapeFinding {
  readonly code: MesMaterializationErrorCode;
  readonly message: string;
  readonly eventKind?: string;
}

function eventShapeFinding(
  code: MesMaterializationErrorCode,
  message: string,
  eventKind?: string,
): MesEventShapeFinding {
  return eventKind === undefined ? { code, message } : { code, message, eventKind };
}

/**
 * (S94-E-T01 / PO-S94-E-01; contracts §1.1「同一对象报全」) The event KIND
 * layer: one closed non-empty kind that the mechanical catalog declares. The
 * payload / binding layers are unreachable without it (the existing order), and
 * this function is the ONE owner of that judgement for both the write path and
 * the CLI rejection assembly.
 */
export function resolveMesEventShapeEntry(
  eventKind: unknown,
  catalog: MesSemanticEventCatalog = MES_SEMANTIC_EVENT_CATALOG,
):
  | { readonly ok: true; readonly entry: MesSemanticEventCatalogEntry }
  | { readonly ok: false; readonly findings: readonly MesEventShapeFinding[] } {
  if (typeof eventKind !== 'string' || eventKind.length === 0) {
    return {
      ok: false,
      findings: [eventShapeFinding('invalid-event', 'semantic event requires a non-empty event_kind')],
    };
  }
  const entry = catalog.entries.get(eventKind);
  if (entry === undefined) {
    return {
      ok: false,
      findings: [
        eventShapeFinding(
          'unsupported-event-kind',
          `semantic event kind ${JSON.stringify(eventKind)} is not in the mechanical event catalog — the seam fails closed instead of guessing a durable mapping`,
          eventKind,
        ),
      ],
    };
  }
  return { ok: true, entry };
}

/**
 * (S94-E-T01 / PO-S94-E-01) The caller-owned payload layer: EVERY independent
 * finding of this layer — the Runtime-derived / durable-output refusal, the
 * collect-all unknown-field refusal with this layer's complete closed set, and
 * each missing required caller-owned field. Judgement order is the PRE-PATCH
 * key-order first-fail order (the first offending KEY decides which class is
 * the FIRST finding), so the single-finding response never changes.
 */
export function collectMesPayloadShapeFindings(
  entry: MesSemanticEventCatalogEntry,
  payload: Record<string, unknown>,
): readonly MesEventShapeFinding[] {
  const findings: MesEventShapeFinding[] = [];
  const forbidden = new Set<string>([...MES_FORBIDDEN_CALLER_FIELDS, ...entry.forbidden_caller_fields]);
  const keys = Object.keys(payload);
  const unknown = keys.filter((key) => !entry.caller_fields.includes(key) && !forbidden.has(key));
  let unknownReported = false;
  for (const key of keys) {
    if (forbidden.has(key)) {
      findings.push(
        eventShapeFinding(
          'invalid-field',
          `semantic event ${entry.event_kind} payload field ${JSON.stringify(key)} is a Runtime-derived / durable-output field and must not be caller-supplied`,
          entry.event_kind,
        ),
      );
      continue;
    }
    if (!entry.caller_fields.includes(key) && !unknownReported) {
      unknownReported = true;
      findings.push(
        eventShapeFinding(
          'invalid-field',
          `semantic event ${entry.event_kind} carries unknown payload field(s) ${unknown
            .map((other) => JSON.stringify(other))
            .join(', ')} (closed caller-owned set: ${entry.caller_fields.join(', ')})`,
          entry.event_kind,
        ),
      );
    }
  }
  for (const field of entry.required_caller_fields) {
    if (payload[field] === undefined) {
      findings.push(
        eventShapeFinding(
          'invalid-field',
          `semantic event ${entry.event_kind} requires caller-owned field ${JSON.stringify(field)}`,
          entry.event_kind,
        ),
      );
    }
  }
  return findings;
}

/**
 * (S94-E-T01 / PO-S94-E-01) The NORMAL binding layer: EVERY independent
 * finding — the collect-all unknown-key refusal with the binding's complete
 * closed set, `execution_mode`, `authority_refs`, `git_basis` and the explicit
 * evidence binding — in the pre-existing judgement order (the first finding is
 * exactly the pre-patch refusal).
 */
export function collectMesBindingShapeFindings(
  binding: unknown,
  eventKind: string,
): readonly MesEventShapeFinding[] {
  if (!isRecord(binding)) {
    return [eventShapeFinding('invalid-event', 'semantic event requires a binding record', eventKind)];
  }
  const findings: MesEventShapeFinding[] = [];
  const unknownBindingFields: string[] = [];
  for (const key of Object.keys(binding)) {
    if (!MES_SEMANTIC_EVENT_BINDING_KEYS.includes(key)) unknownBindingFields.push(key);
  }
  if (unknownBindingFields.length > 0) {
    findings.push(
      eventShapeFinding(
        'invalid-event',
        `semantic event binding carries unknown field(s) ${unknownBindingFields
          .map((key) => JSON.stringify(key))
          .join(', ')} (closed schema: ${MES_SEMANTIC_EVENT_BINDING_KEYS.join(', ')})`,
        eventKind,
      ),
    );
  }
  if (binding.execution_mode !== 'NORMAL') {
    findings.push(
      eventShapeFinding(
        'invalid-event',
        `semantic event execution_mode must be NORMAL, got ${JSON.stringify(binding.execution_mode)} (MES_MAINTENANCE never writes MES)`,
        eventKind,
      ),
    );
  }
  const authorityRefs = binding.authority_refs;
  if (!Array.isArray(authorityRefs) || authorityRefs.length === 0) {
    findings.push(
      eventShapeFinding('invalid-event', 'semantic event binding authority_refs must be a non-empty array', eventKind),
    );
  } else {
    for (const ref of authorityRefs) {
      if (!isCanonicalAuthorityRef(ref)) {
        findings.push(
          eventShapeFinding(
            'invalid-event',
            `semantic event binding authority_refs entry ${JSON.stringify(ref)} is not a canonical authority ref`,
            eventKind,
          ),
        );
      }
    }
  }
  if (binding.git_basis !== undefined && !isRecord(binding.git_basis)) {
    findings.push(
      eventShapeFinding('invalid-event', 'semantic event binding git_basis must be a closed object', eventKind),
    );
  }
  // (S11-A-T02) Closed explicit evidence binding: shape-validated here
  // (unknown subfields / malformed refs / non-root-bound path / bad subject
  // fail typed BEFORE any state is read).
  if (binding.evidence_binding !== undefined) {
    try {
      parseEvidenceBinding(binding.evidence_binding);
    } catch (error) {
      if (error instanceof EvidenceBindingError) {
        findings.push(
          eventShapeFinding(
            'invalid-event',
            `semantic event binding evidence_binding is invalid: ${error.message}`,
            eventKind,
          ),
        );
      } else {
        throw error;
      }
    }
  }
  return findings;
}

/**
 * (contracts.md §2.1.3 增量 / acceptance E2E-97, PO-S93-B-01) The event kinds
 * whose request-level version object (`binding.git_basis`) may leave members
 * to the CURRENT Work attempt's durable basis: the four Work-bound Execute
 * families (Task start, Task Result acceptance, CV Result, Git lifecycle).
 *
 * CLOSED set. `execute.lane.start` is NOT in it — establishing the Work is the
 * caller's explicit choice of a starting code version and keeps requiring the
 * basis. Non-Execute families keep their own binding shapes byte for byte.
 */
const WORK_BOUND_VERSIONED_EVENT_KINDS: readonly string[] = [
  TASK_START_EVENT_KIND,
  TASK_RESULT_ACCEPT_EVENT_KIND,
  CV_RESULT_EVENT_KIND,
  GIT_CANDIDATE_EVENT_KIND,
  GIT_INTEGRATION_EVENT_KIND,
  GIT_CLEANUP_EVENT_KIND,
];

/** One materialized durable ref: enough for the flow to continue, nothing more. */
export interface MesMaterializedRef {
  readonly fact_kind: MesFactKind;
  readonly fact_id: string;
  readonly result_ref?: string;
}

/**
 * (S59-A-T02 / PO-S59-A-02 / contracts §2.6.2 criterion 5) The non-durable
 * honest report of a cleanup write that could only have been accepted through
 * the closed-cycle supplement: a NEW `execute.git_cleanup` fact whose own
 * delivery cycle provably closes under the ONE closedness owner.
 *
 * This is a REPORT derived from the accepted durable facts, not a gate: the
 * write already happened (or is being committed) under the family's own
 * criteria. An ordinary cleanup (open cycle), a replay (nothing materialized),
 * a non-cleanup family and a fact without a cycle report nothing.
 */
function closedCycleCleanupSupplementReport(
  eventKind: string,
  facts: readonly MesFactEnvelope[],
  materializedIds: ReadonlySet<string>,
  current: readonly MesFactEnvelope[],
  context: { readonly current: readonly MesFactEnvelope[]; readonly durableFactIds?: ReadonlySet<string> },
): { readonly delivery_cycle_id: string; readonly fact_ids: readonly string[] } | undefined {
  if (eventKind !== GIT_CLEANUP_EVENT_KIND) return undefined;
  const written = facts.filter(
    (fact) =>
      materializedIds.has(fact.fact_id) && fact.fact_kind === 'git' && fact.git_subkind === 'cleanup',
  );
  if (written.length === 0) return undefined;
  const cycles = new Set<string>();
  for (const fact of written) {
    const cycle = fact.plan_binding?.delivery_cycle_id;
    if (typeof cycle !== 'string' || cycle.length === 0) return undefined;
    cycles.add(cycle);
  }
  if (cycles.size !== 1) return undefined;
  const cycle = [...cycles][0];
  if (!isCycleClosed(current, cycle, supportScopeOfContext(context))) return undefined;
  return { delivery_cycle_id: cycle, fact_ids: written.map((fact) => fact.fact_id).sort() };
}

/**
 * Narrow Brain-facing materialization result. Deliberately NOT the transaction
 * result: no preserved/resulting set, no snapshot SHA, and never a route,
 * next action or reasoning.
 */
export interface MesMaterializationResult {
  readonly event_kind: string;
  readonly materialized: readonly MesMaterializedRef[];
  readonly git_basis?: MesGitBasis;
  /**
   * Optional family-produced non-durable control envelope (e.g. the closed
   * TASK_RESULT_ACK). Never route / next action / reasoning; the handler
   * set it in the materialization and it is forwarded verbatim.
   */
  readonly ack?: unknown;
  /**
   * (S21-A-T02 / REQ-2①) The derived per-Task JIT Read Set of one
   * `execute.task.start` materialization — the SAME non-durable control channel
   * as `ack`, forwarded verbatim from the family handler. Never durable, never
   * route / next action / reasoning, never a packet mechanism: it is absent when
   * the accepted-Plan Task structure declares no `execution_scope`.
   */
  readonly jitReadSet?: unknown;
  /**
   * (S72-A-T01 / PO-S72-A-03) The ready-selection description a successful
   * `execute.task.start` ACTUALLY decided from: every candidate Task of the
   * stable accepted-Plan order with its CLOSED typed reason, on the SAME
   * non-durable control channel as `ack` / `jitReadSet`. Never durable, never a
   * route / next action, absent on a replay (zero write) and on every other
   * family.
   */
  readonly describeReadySelection?: unknown;
  /**
   * (S59-A-T02 / PO-S59-A-02 / tech-spec/contracts.md#/entities/terminal-cleanup-ordering-contract)
   * Non-durable honest report of a NEW cleanup write accepted through the
   * CLOSED-CYCLE supplement (the bounded recovery branch of a locked site):
   * the delivery cycle it belongs to and the exact cleanup fact id(s) written.
   * It is DERIVED from the accepted durable facts over the ONE closedness owner
   * (`isCycleClosed`) — never a second judgment, never persisted — and it is
   * absent for an ordinary open-cycle cleanup, for a replay (zero write) and
   * for every other family.
   */
  readonly cleanup_supplement?: {
    readonly delivery_cycle_id: string;
    readonly fact_ids: readonly string[];
  };
}

export interface MesSemanticEventMaterializerOptions {
  /**
   * Catalog override. Runtime-internal / test-facing only: the production
   * default is the ONE mechanical `MES_SEMANTIC_EVENT_CATALOG`, so a caller can
   * never register a second mapping owner through the public seam.
   */
  readonly catalog?: MesSemanticEventCatalog;
}

/**
 * The handler context of THIS MES write pass: the materializer's durable member
 * identities plus the explicit write-path marker. The marker is what lets a
 * family express a MES-only outcome (e.g. the Stage-Review PASS no-write) on the
 * write path while the Git Evidence publisher — which invokes the SAME handler
 * for unit derivation — keeps the family's original derivation semantics.
 */
type MesWritePathHandlerContext = MesSemanticEventMaterializationContext & {
  readonly durableFactIds: ReadonlySet<string>;
  readonly mesWritePath: true;
};

/**
 * (S133-D-T04 / PO-S133-D-04, PO-S133-D-05; contracts
 * `execute-binding-currentness` ADR-094 step 2) The Execute families whose NEW
 * writes depend on the current accepted Plan generation. Every one of them is
 * checked against the controlled Git HEAD's published Planning Evidence —
 * independent of the request's explicit `evidence_binding` views — and the
 * supplementary read may ONLY refuse (it never enters the handler context,
 * relation baseline or persisted facts).
 */
const PUBLISHED_GENERATION_GATED_EVENT_KINDS: ReadonlySet<string> = new Set([
  LANE_START_EVENT_KIND,
  TASK_START_EVENT_KIND,
  TASK_RESULT_ACCEPT_EVENT_KIND,
  CV_RESULT_EVENT_KIND,
  FINDING_DISPOSITION_EVENT_KIND,
  GIT_CANDIDATE_EVENT_KIND,
  GIT_INTEGRATION_EVENT_KIND,
  GIT_CLEANUP_EVENT_KIND,
  STAGE_REVIEW_EVENT_KIND,
  INTEGRATION_FAILURE_EVENT_KIND,
]);

/** Normalized field key used by the generic snake_case / camelCase payload walk. */
function normalizedPublishedTargetKey(key: string): string {
  return key.replace(/[^A-Za-z0-9]/gu, '').toLowerCase();
}

/** Canonical Stage from a direct Stage id or a leading Stage of a Slice / Task id. */
function stageFromScopedIdentifier(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (isCanonicalStageId(value)) return value;
  const match = /^(S\d+)-/u.exec(value);
  return match !== null && isCanonicalStageId(match[1]) ? match[1] : undefined;
}

/**
 * Generic Stage extraction over the validated event payload tree: every
 * controlled family may spell its identity in snake_case or camelCase, at the
 * payload root or nested under `result` / `scope` / `integration_result` /
 * `integration_failure`. The resolver therefore walks the structured value by
 * normalized field name (never by event-kind special cases), accepting a
 * direct Stage field or a Slice/Task id's leading Stage.
 */
function publishedStageFromStructuredValue(value: unknown, depth = 0): string | undefined {
  if (depth > 8 || value === null || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = publishedStageFromStructuredValue(item, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const record = value as Record<string, unknown>;
  for (const [key, field] of Object.entries(record)) {
    const normalized = normalizedPublishedTargetKey(key);
    if (
      normalized === 'stageid' ||
      normalized === 'stage' ||
      normalized === 'targetstageid' ||
      normalized === 'targetstage'
    ) {
      const stage = stageFromScopedIdentifier(field);
      if (stage !== undefined) return stage;
    }
  }
  for (const [key, field] of Object.entries(record)) {
    const normalized = normalizedPublishedTargetKey(key);
    if (
      normalized === 'taskid' ||
      normalized === 'task' ||
      normalized === 'sliceid' ||
      normalized === 'slice' ||
      normalized === 'targettaskid' ||
      normalized === 'targetsliceid'
    ) {
      const stage = stageFromScopedIdentifier(field);
      if (stage !== undefined) return stage;
    }
  }
  for (const field of Object.values(record)) {
    if (field !== null && typeof field === 'object') {
      const stage = publishedStageFromStructuredValue(field, depth + 1);
      if (stage !== undefined) return stage;
    }
  }
  return undefined;
}

/** Generic delivery-cycle extraction over the validated event payload tree. */
function publishedCyclesFromStructuredValue(value: unknown, found: Set<string>, depth = 0): void {
  if (depth > 8 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) publishedCyclesFromStructuredValue(item, found, depth + 1);
    return;
  }
  const record = value as Record<string, unknown>;
  for (const [key, field] of Object.entries(record)) {
    const normalized = normalizedPublishedTargetKey(key);
    if (
      (normalized === 'deliverycycleid' || normalized === 'cycleid' || normalized === 'cycle') &&
      typeof field === 'string' &&
      field.length > 0
    ) {
      found.add(field);
      continue;
    }
    if (field !== null && typeof field === 'object') {
      publishedCyclesFromStructuredValue(field, found, depth + 1);
    }
  }
}

/** The canonical Stage a gated event targets (generic snake_case / camelCase walk). */
function publishedGenerationTargetStage(
  event: MesSemanticEvent,
  durableFacts: readonly MesFactEnvelope[],
): string | undefined {
  const payloadStage = publishedStageFromStructuredValue(event.payload);
  if (payloadStage !== undefined) return payloadStage;
  const payload = event.payload;
  if (event.event_kind === FINDING_DISPOSITION_EVENT_KIND && typeof payload.finding_ref === 'string') {
    const finding = durableFacts.find(
      (fact) => fact.fact_kind === 'finding' && fact.fact_id === payload.finding_ref,
    );
    const scopeStage = finding?.scope?.stage_id;
    if (isCanonicalStageId(scopeStage)) return scopeStage;
  }
  return undefined;
}

/**
 * Resolve the verified `(stage, cycle)` address for the independent published
 * check. Stage comes from the event target; the cycle must be corroborated by
 * the durable target-scope facts, the payload's own cycle field and/or the
 * explicit binding's subject — a disagreement is a typed binding refusal.
 */
function publishedGenerationTargetCycle(
  eventKind: string,
  targetStage: string,
  durableFacts: readonly MesFactEnvelope[],
  binding: MesTransactionBinding & { readonly evidence_binding?: MesEvidenceBinding },
  event?: MesSemanticEvent,
): string | undefined {
  const durableCycles = new Set<string>();
  for (const fact of durableFacts) {
    if (fact.scope?.stage_id !== targetStage) continue;
    const cycle = fact.plan_binding?.delivery_cycle_id;
    if (typeof cycle === 'string' && cycle.length > 0) durableCycles.add(cycle);
    const direct = (fact as unknown as { readonly delivery_cycle_id?: unknown }).delivery_cycle_id;
    if (typeof direct === 'string' && direct.length > 0) durableCycles.add(direct);
  }
  const payloadCycles = new Set<string>();
  if (event !== undefined) publishedCyclesFromStructuredValue(event.payload, payloadCycles);
  // Payload cycle fields are validated against the durable/subject address below;
  // they never silently replace the target-scope cycle derived from durable facts.
  let subjectCycle: string | undefined;
  const parsedBinding = binding.evidence_binding;
  if (parsedBinding !== undefined) {
    const subject = parsedBinding.subject;
    if ('stage_id' in subject) {
      if (subject.stage_id !== targetStage) {
        materializeFail(
          'binding-mismatch',
          `semantic event ${eventKind} evidence_binding subject stage ${JSON.stringify(
            subject.stage_id,
          )} does not match the event target stage ${JSON.stringify(targetStage)} — subject mismatch no-write`,
          eventKind,
        );
      }
      subjectCycle = subject.delivery_cycle_id;
    } else {
      subjectCycle = subject.delivery_cycle_id;
    }
  }
  const assertPayloadCyclesAligned = (cycle: string): void => {
    if (payloadCycles.size === 0) return;
    if (payloadCycles.size > 1 || !payloadCycles.has(cycle)) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} payload delivery cycle identifier(s) ${[...payloadCycles]
          .sort()
          .map((value) => JSON.stringify(value))
          .join(', ')} do not match the verified target scope cycle ${JSON.stringify(cycle)} for stage ${JSON.stringify(
          targetStage,
        )} — subject mismatch no-write`,
        eventKind,
      );
    }
  };
  if (durableCycles.size === 1) {
    const cycle = [...durableCycles][0];
    if (subjectCycle !== undefined && subjectCycle !== cycle) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} evidence_binding subject cycle ${JSON.stringify(
          subjectCycle,
        )} does not match the target scope cycle ${JSON.stringify(cycle)} for stage ${JSON.stringify(
          targetStage,
        )} — subject mismatch no-write`,
        eventKind,
      );
    }
    assertPayloadCyclesAligned(cycle);
    return cycle;
  }
  if (durableCycles.size > 1) {
    try {
      const open = resolveCurrentOpenCycle(eventKind, durableFacts, {
        durableFactIds: new Set(durableFacts.map((fact) => fact.fact_id)),
      });
      if (subjectCycle !== undefined && subjectCycle !== open) {
        materializeFail(
          'binding-mismatch',
          `semantic event ${eventKind} evidence_binding subject cycle ${JSON.stringify(
            subjectCycle,
          )} does not match the current open delivery cycle ${JSON.stringify(open)} — subject mismatch no-write`,
          eventKind,
        );
      }
      assertPayloadCyclesAligned(open);
      return open;
    } catch {
      // An explicit binding subject may still name the verified target cycle;
      // otherwise the handler's own open-cycle refusal stays untouched.
      const cycle = subjectCycle ?? (payloadCycles.size === 1 ? [...payloadCycles][0] : undefined);
      if (cycle !== undefined) {
        assertPayloadCyclesAligned(cycle);
        return cycle;
      }
      return undefined;
    }
  }
  if (payloadCycles.size > 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} carries ambiguous delivery cycle identifiers (${[...payloadCycles]
        .sort()
        .map((cycle) => JSON.stringify(cycle))
        .join(', ')}) for target stage ${JSON.stringify(targetStage)} — no-write`,
      eventKind,
    );
  }
  const payloadCycle = payloadCycles.size === 1 ? [...payloadCycles][0] : undefined;
  if (subjectCycle !== undefined && payloadCycle !== undefined && subjectCycle !== payloadCycle) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} evidence_binding subject cycle ${JSON.stringify(
        subjectCycle,
      )} does not match the target payload cycle ${JSON.stringify(payloadCycle)} for stage ${JSON.stringify(
        targetStage,
      )} — subject mismatch no-write`,
      eventKind,
    );
  }
  return payloadCycle ?? subjectCycle;
}

/**
 * (contracts `execute-binding-currentness` step 2–3) Independent published
 * Planning-chain cross-check. Reads ONLY the proven target `(stage, cycle)` at
 * the controlled Git HEAD via the existing bounded Rule-B owner, merges the
 * published views with the durable facts (NOT the request's declared Evidence),
 * and compares the valid current accepted-generation tip on both sides. A
 * mismatch, stale/superseded tip, broken/ambiguous published chain or read
 * failure refuses the whole write. The views are local to this check and never
 * reach the handler context / transaction baseline / persisted facts.
 */
function assertPublishedPlanningCurrentGeneration(
  root: string,
  event: MesSemanticEvent,
  durableFacts: readonly MesFactEnvelope[],
  explicitViews: readonly MesFactEnvelope[],
  binding: MesTransactionBinding & { readonly evidence_binding?: MesEvidenceBinding },
): void {
  const eventKind = event.event_kind;
  if (!PUBLISHED_GENERATION_GATED_EVENT_KINDS.has(eventKind)) return;
  const targetStage = publishedGenerationTargetStage(event, durableFacts);
  if (targetStage === undefined) return;
  const targetCycle = publishedGenerationTargetCycle(eventKind, targetStage, durableFacts, binding, event);
  if (targetCycle === undefined) return;
  const published = readCyclePlanningEvidenceViews(
    root,
    () => readGitHead(root),
    [{ stage_id: targetStage, delivery_cycle_id: targetCycle }],
    binding.authority_refs,
  );
  if (!published.ok) {
    materializeFail(
      'unreadable',
      `semantic event ${eventKind} cannot read the published Planning Evidence of target scope ${targetStage}/${targetCycle} at the controlled Git HEAD (${published.reason}) — no-write`,
      eventKind,
    );
  }
  const publishedViews = published.read.views;
  let explicitSide: readonly MesFactEnvelope[];
  let publishedSide: readonly MesFactEnvelope[] = durableFacts;
  try {
    explicitSide = explicitViews.length > 0 ? mergeEvidenceViews(durableFacts, explicitViews) : durableFacts;
    if (publishedViews.length > 0) {
      publishedSide = mergeEvidenceViews(durableFacts, publishedViews);
    }
  } catch (error) {
    if (error instanceof EvidenceBindingError) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} independent published Planning check for target scope ${targetStage}/${targetCycle} conflicts with durable/Evidence carriers: ${error.message} — no-write`,
        eventKind,
      );
    }
    if (error instanceof EvidenceError) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} independent published Planning check for target scope ${targetStage}/${targetCycle} failed exact reading: ${error.message} — no-write`,
        eventKind,
      );
    }
    throw error;
  }
  const hasPa = (facts: readonly MesFactEnvelope[]): boolean =>
    facts.some(
      (fact) =>
        fact.fact_kind === 'plan_acceptance' &&
        fact.scope?.stage_id === targetStage &&
        fact.plan_binding?.delivery_cycle_id === targetCycle,
    );
  const matchesTargetPlanning = (fact: MesFactEnvelope): boolean =>
    (fact.fact_kind === 'plan_acceptance' || fact.fact_kind === 'planning_verification_result') &&
    fact.scope?.stage_id === targetStage &&
    fact.plan_binding?.delivery_cycle_id === targetCycle;
  const matchesTargetPa = (fact: MesFactEnvelope): boolean =>
    fact.fact_kind === 'plan_acceptance' &&
    fact.scope?.stage_id === targetStage &&
    fact.plan_binding?.delivery_cycle_id === targetCycle;
  const explicitClaimsPublishedPa = explicitViews.some(matchesTargetPa);
  const explicitClaimsPublishedPlanning = explicitViews.some(matchesTargetPlanning);
  const publishedHasPlanningSurface = publishedViews.some(matchesTargetPlanning);
  if (!hasPa(publishedSide)) {
    if (explicitClaimsPublishedPa || (explicitClaimsPublishedPlanning && !publishedHasPlanningSurface)) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} explicit evidence_binding claims a published Planning basis for target scope ${targetStage}/${targetCycle}, but the current published Planning surface at the controlled Git HEAD is missing that basis (no ancestor/side-branch legacy exemption) — no-write`,
        eventKind,
      );
    }
    return;
  }
  let publishedTip: MesFactEnvelope;
  try {
    publishedTip = resolveCurrentAcceptedGeneration(eventKind, publishedSide, targetStage, targetCycle);
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      materializeFail(
        error.code,
        `semantic event ${eventKind} independent published Planning check for target scope ${targetStage}/${targetCycle} failed: ${error.message} — no-write`,
        eventKind,
      );
    }
    throw error;
  }
  let explicitTip: MesFactEnvelope;
  try {
    explicitTip = resolveCurrentAcceptedGeneration(eventKind, explicitSide, targetStage, targetCycle);
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      // Preserve the family's original missing-target/support refusal (and its
      // E2E-120 carrier diagnosis at the CLI boundary) byte for byte.
      return;
    }
    throw error;
  }
  if (explicitTip.fact_id !== publishedTip.fact_id) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} explicit evidence_binding does not cover the current published Planning generation of target scope ${targetStage}/${targetCycle}: bound tip ${JSON.stringify(
        explicitTip.fact_id,
      )} is superseded/stale — the current published tip is ${JSON.stringify(
        publishedTip.fact_id,
      )} (no-write)`,
      eventKind,
    );
  }
}

/** Root-bound MES semantic-event materializer. */
export class MesSemanticEventMaterializer {
  private readonly store: MesSnapshotStore;
  private readonly transaction: MesTransactionLayer;
  private readonly catalog: MesSemanticEventCatalog;

  constructor(root: string, options?: MesSemanticEventMaterializerOptions) {
    try {
      this.store = new MesSnapshotStore(root);
      this.transaction = new MesTransactionLayer(this.store.root);
    } catch (error) {
      if (error instanceof MesSnapshotStoreError && error.code === 'escape') {
        throw new MesMaterializationError('escape', error.message);
      }
      throw error;
    }
    this.catalog = options?.catalog ?? MES_SEMANTIC_EVENT_CATALOG;
  }

  get root(): string {
    return this.store.root;
  }

  /** Materialize one high-level semantic event durably (see module doc). */
  materialize(event: MesSemanticEvent): MesMaterializationResult {
    const { entry, binding } = this.validateEvent(event);
    // (S11-A-T02 / PO-S11-A-07, §9.1 Review family; S30-B-T01 closes the
    // unbound entry; S33-B-T01 aligns the Review family with the owner's
    // outcome + output-fact criterion) THREE flow-family EVENTs (Planning /
    // Project terminal / HUMAN_REQUIRED) are a typed no-write BEFORE any state
    // is read — bound AND unbound alike (PO-S30-B-01..03): those formal
    // results persist ONLY as Git Evidence through the formal Evidence route,
    // and their durable outputs share fact kinds with the Execute families, so
    // only the event discriminates them. `execute.stage_review` is NOT closed
    // by this blanket gate (owner evidence_binding ③): its MES exit is decided
    // by OUTCOME + OUTPUT FACTS after the trusted views are reconstructed (see
    // `resolveStageReviewMesExit` below). Execute-family events
    // (lane/task-start/task-result/cv/git/finding) keep their writes.
    const stageReviewExit = entry.event_kind === STAGE_REVIEW_EVENT_KIND;
    const familyError = evidenceBoundNonExecuteEventKindError(entry.event_kind);
    if (!stageReviewExit && familyError !== undefined) {
      materializeFail('binding-mismatch', familyError, entry.event_kind);
    }
    const handler = this.catalog.handlers.get(entry.event_kind);
    if (handler === undefined) {
      materializeFail(
        'unsupported-event-kind',
        `semantic event kind ${JSON.stringify(entry.event_kind)} has no materialization handler`,
        entry.event_kind,
      );
    }

    // The ONE current-state read for this operation. The transaction layer
    // re-reads and re-validates against its own base + conflict re-read, so a
    // concurrent writer can never be silently dropped.
    const current = this.readCurrent(entry.event_kind);
// (S11-A-T02) Evidence-bound context assembly: ONLY when the binding
    // explicitly carries `evidence_binding`, extend the handler's current
    // state with the deterministic in-memory trusted relation views (one
    // reconstruction owner: evidence/evidence-binding.ts). The views never
    // enter the durable set and never persist; absent binding → identical
    // current-state read. A resolution failure (unreadable / untrusted /
    // malformed evidence unit, self-citation, missing or mismatched declared
    // support relation) is a typed no-write before the handler derives
    // anything.
    let evidenceViews: readonly MesFactEnvelope[] = [];
    if (binding.evidence_binding !== undefined) {
      try {
        evidenceViews = resolveEvidenceBindingViews(this.store.root, binding.evidence_binding, binding.authority_refs);
      } catch (error) {
        if (error instanceof EvidenceBindingError) {
          materializeFail('binding-mismatch', `evidence-bound relation reconstruction failed: ${error.message} — no-write`, entry.event_kind);
        }
        if (error instanceof EvidenceError) {
          materializeFail('binding-mismatch', `evidence-bound exact read failed: ${error.message} — no-write`, entry.event_kind);
        }
        throw error;
      }
    }
    // (S33-B-T01 / PO-S33-B-01, PO-S33-B-07) The Review unit's OWN formal
    // carriers (`result` / `stage` / `finding` projections) are NOT durable
    // replay state for this event: they are the pairing evidence the exit
    // discrimination reads directly from `evidenceViews`. Feeding them into the
    // shared handler would let a reconstructed `result` view masquerade as an
    // already-durable Review result (a false same-identity payload conflict)
    // and would let a filtered output pretend to be the pairing proof. Only the
    // relation inputs the handler genuinely resolves from (Planning PVR/PA etc.)
    // extend its current state; MES durable facts are untouched.
    // (S133-D-T04 / PO-S133-D-04, PO-S133-D-05; contracts
    // `execute-binding-currentness` step 2–3) Independent published Planning
    // current-generation check. It reads ONLY the proven target `(stage,cycle)`
    // at the controlled Git HEAD, compares the published current accepted tip
    // with the bound/durable side, and may ONLY refuse — `evidenceViews` /
    // `handlerCurrent` / the transaction baseline and persisted facts are never
    // extended with the supplementary read.
    // (S133-D-T05 / PO-S133-D-06) Capture the independent refusal instead of
    // throwing before the handler: an E2E-99 exact historical replay must
    // still be able to derive its original bytes and prove every derived fact
    // is already durable (zero-write). Any fact that would be a NEW write is
    // rejected by this captured refusal unchanged.
    let publishedPlanningRefusal: MesMaterializationError | undefined;
    try {
      assertPublishedPlanningCurrentGeneration(
        this.store.root,
        event,
        current,
        evidenceViews,
        binding,
      );
    } catch (error) {
      if (error instanceof MesMaterializationError && error.code === 'binding-mismatch') publishedPlanningRefusal = error;
      else throw error;
    }
    const handlerViews = stageReviewExit
      ? evidenceViews.filter((view) => view.fact_kind !== 'result' && view.fact_kind !== 'stage' && view.fact_kind !== 'finding')
      : evidenceViews;
    // (S42-A-T01 / PO-S42-A-01..06) The handler's "current open delivery
    // cycle" resolution must see the SAME closure carriers the Planning
    // evidence publish gate and the public observation read. A cycle's durable
    // PVR/PA can be pre-cutover while its `project_ready` terminal and later
    // planned-Stage accepted-stage supports live ONLY in Evidence, so a
    // durable-only `current` makes a legally CLOSED cycle look OPEN and a legal
    // next cycle is refused with "multiple open cycles". The assembled context
    // is THE single assembly entry (`assembleCycleClosureContext`): its key set
    // is exactly the cycles the cycle-bearing PVR/PA facts ALREADY in this
    // handler context name (durable ∪ the event's binding views) — no directory
    // scan, no full-root anchor discovery and no caller-selectable threshold, so
    // ONE key and N keys follow the SAME rule as the publish/status/JIT
    // boundaries. The carriers enter the in-memory handler context ONLY:
    // closedness still belongs to the single owner `isCycleClosed` (no boolean
    // lifted from the gate, no second rule, no cache), they never join the
    // relation baseline and they are never persisted.
    const closure = this.assembleHandlerClosureContext(
      current,
      handlerViews,
      binding.authority_refs,
      entry.event_kind,
    );
    const handlerCurrent = closure.facts;
    // (S51-B-T04) The DURABLE member identities of this pass travel NEXT TO the
    // (durable ∪ carrier) handler `current` array: the handler's currentness
    // resolution must distinguish a durable retained terminal (eligible for the
    // rotation entity's support exemption) from an Evidence-only carrier terminal
    // (never eligible). The store read is the mechanical identity, so it is taken
    // here, once, and never re-derived by a handler.
    const durableFactIds = new Set(current.map((fact) => fact.fact_id));
    const closureCarriers = closure.carriers;

    // (S25-A-T01 / PO-S25-A-01..03) An explicitly evidence-bound write requires
    // an ALREADY-INITIALIZED root. This is the ONE acceptance-boundary check:
    // it runs AFTER the family gate and the exact Evidence reconstruction (so a
    // source / family failure keeps its original precedence) and BEFORE the
    // handler derives anything or the transaction commits. The initialization
    // identity is the bootstrap one (`isMesInitialized`: legal init record /
    // complete legacy seed / legal recovery epoch) — never an init.json re-parse,
    // never an empty-snapshot inference, never an automatic initialization just
    // to let the write through. The no-binding governance path is deliberately
    // NOT gated here (contracts.md §2.6: that switch is not activated).
    if (binding.evidence_binding !== undefined) {
      let initialized: boolean;
      try {
        initialized = isMesInitialized(this.store.root);
      } catch (error) {
        if (error instanceof MesBootstrapError) {
          materializeFail(
            'binding-mismatch',
            `evidence-bound write requires an initialized MES root: initialization identity is not readable (${error.code}: ${error.message}) — no-write`,
            entry.event_kind,
          );
        }
        throw error;
      }
      if (!initialized) {
        materializeFail(
          'binding-mismatch',
          'evidence-bound write requires an initialized MES root: initialization gap (no legal init record, complete legacy seed or legal recovery epoch) — no-write',
          entry.event_kind,
        );
      }
    }
    // (S91-A-T02 / PO-S91-A-04) `mesWritePath` marks THIS pass as the MES write
    // path whose exit is `resolveStageReviewMesExit`. The Git Evidence publisher
    // invokes the SAME family handler for unit derivation WITHOUT the marker, so
    // a Review PASS refusal (a MES-only outcome) never propagates onto the
    // Evidence publish path.
    const handlerContext: MesWritePathHandlerContext = { current: handlerCurrent, root: this.store.root, mesWritePath: true, durableFactIds };
    let materialization: MesSemanticEventMaterialization;
    try {
      materialization = this.invokeHandler(handler, event, handlerContext);
    } catch (error) {
      if (publishedPlanningRefusal !== undefined) throw publishedPlanningRefusal;
      throw error;
    }
    const derivedFacts = this.validateDerivedFacts(entry, materialization);
    // (S33-B-T01 / PO-S33-B-01..03, PO-S33-B-07) The Stage-Review MES exit is
    // decided by OUTCOME + OUTPUT FACTS on the reconstructed TRUSTED views
    // (owner evidence_binding ③): PASS writes nothing; non-PASS persists ONLY
    // the operational Finding after the same-Review-identity result+finding
    // pairing proof; `result` / `stage` never enter MES. Filtering the
    // `result` out of the persisted delta does NOT erase the pairing proof
    // (it was taken from `evidenceViews`, never from the filtered output).
    let facts: MesFactEnvelope[] = derivedFacts;
    let occupancyExemption: CrossSourceOccupancyExemption | undefined;
    if (stageReviewExit) {
      const reviewExit = resolveStageReviewMesExit(entry.event_kind, derivedFacts, evidenceViews, binding.evidence_binding !== undefined);
      facts = [...reviewExit.facts];
      occupancyExemption = reviewExit.occupancyExemption;
    }

    // (S11-A-T02 / PO-S11-A-07; S30-B-T01 closes the unbound entry) Execute-only
    // persistence: a submitted non-Execute family fact is a typed no-write for
    // bound AND unbound writes — MES persists only Execute-family facts (owner
    // rule ①). The discrimination is by fact family (closed non-Execute kinds +
    // Review-family accepted-stage support), never by `result` / `finding` kind
    // wholesale — a result/finding-kind-wide rejection would break the legal
    // CV / Task / Finding legs (PO-S30-B-03 reverse discrimination).
    for (const fact of facts) {
      const familyError = executionFamilyError(fact);
      if (familyError !== undefined) {
        materializeFail(
          'binding-mismatch',
          `MES rejects non-Execute persisted fact: ${familyError} — no-write`,
          entry.event_kind,
        );
      }
    }

    // (S29-A-T02 / PO-S29-A-03..06; S30-B-T01; S33-B-T01) Cross-source
    // existing-occupancy admission: the SHARED predicate checks the OTHER side
    // — the controlled Evidence layout of this event's stage/cycle — for the
    // to-be-written durable fact identities, BEFORE the transaction commits. It
    // runs only for the four non-Execute flow families (their formal results
    // also exist as Evidence); Execute events are never intercepted. For the
    // three event-level-closed families this MES-side admission is
    // defense-in-depth (a disposable mutation restoring the old unbound pass is
    // still held by the same shared predicate, PO-S30-B-03). For a LEGAL
    // `execute.stage_review` non-PASS Finding the scan STILL RUNS and only the
    // declared operational Finding identity of THIS Review is exempt
    // (owner evidence_binding ④「跨源占用的适用边界」): the same Review identity's
    // formal result lives in the declared published unit with ONE persistence
    // owner, so the hit is not a second writer. `result` / `stage`, other
    // families and other stage/cycle scopes stay fully guarded; no durable
    // second declaration of the exemption exists. This is a SEQUENTIAL
    // admission, NOT a cross-store atomic uniqueness guarantee — atomicity is
    // closed only by the ⑤ single-write-owner handover (see
    // evidence/evidence-binding.ts#resolveCrossSourceOccupancy).
    // 本检查跨存储非原子，原子性由 ⑤ 的单写 owner 闭合
    if ((EVIDENCE_NON_EXECUTE_EVENT_KINDS as readonly string[]).includes(entry.event_kind)) {
      const occupancy = resolveCrossSourceOccupancy(this.store.root, facts, {
        side: 'evidence',
        ...(occupancyExemption !== undefined ? { exemption: occupancyExemption } : {}),
      });
      if (occupancy.kind === 'conflict') {
        materializeFail(
          'conflict',
          `cross-source occupancy: durable fact ${JSON.stringify(occupancy.factId)} already exists on the other side (a published Evidence unit carries the same fact identity under this event's stage/cycle layout) — typed no-write`,
          entry.event_kind,
        );
      }
      if (occupancy.kind === 'unreadable') {
        materializeFail(
          'unreadable',
          `cross-source occupancy check cannot read the other-side Evidence store: ${occupancy.reason} — typed no-write (fail-closed, never treated as an empty store)`,
          entry.event_kind,
        );
      }
    }
    // (contracts.md §2.1.3 增量 / E2E-97) A Work-bound request may omit the
    // version object or resolvable members: the family already resolved them
    // from the current Work basis and compared every SUBMITTED member exactly,
    // so only a COMPLETE closed object enters the durable transaction binding
    // (whose own shape is all-or-nothing) — an omission is never forwarded as a
    // partial object and never becomes a silent default.
    const commitGitBasis = this.commitVersionObject(entry.event_kind, binding.git_basis);
    // (tech-spec/contracts.md#/entities/derivable-action-token-contract §2.1.7 /
    // E2E-99) EXACT REPLAY of an ALREADY-DURABLE identity whose accepted
    // generation has since been superseded. When EVERY derived fact is byte
    // identical to a fact that is already durable, the request reproduces
    // stored bytes and cannot widen authority: nothing is written. The
    // binding-critical exact-match gate exists to refuse NEW writes that claim
    // a non-current accepted binding; applied to such a replay it would refuse
    // the historical replay the contract admits ("已落盘 lane-start 的重放 …
    // 按原 Work 自己的 predecessor 复现原字节；此路径只承认对应的历史重放，不把
    // 旧 token 提升为当前授权"). The zero delta is therefore returned WITHOUT a
    // mutating transaction. BOTH conditions are required, so a same-generation
    // replay keeps the ordinary transaction path (and its own conflict /
    // occupancy validations) byte-identically as before.
    const durableKeys = new Set(current.map((fact) => canonicalStringify(fact)));
    const everyDerivedFactAlreadyDurable =
      facts.length > 0 && facts.every((fact) => durableKeys.has(canonicalStringify(fact)));
    const zeroWriteReplayResult = () => ({
      event_kind: entry.event_kind,
      materialized: [] as readonly MesMaterializedRef[],
      ...(commitGitBasis !== undefined ? { git_basis: commitGitBasis } : {}),
      ...(materialization.ack !== undefined ? { ack: materialization.ack } : {}),
      ...(materialization.jitReadSet !== undefined ? { jitReadSet: materialization.jitReadSet } : {}),
      ...(materialization.describeReadySelection !== undefined
        ? { describeReadySelection: materialization.describeReadySelection }
        : {}),
    });
    if (publishedPlanningRefusal !== undefined) {
      // (S133-D-T05 / PO-S133-D-06; E2E-99) The independent published-chain
      // check refused the bound generation, but an EXACT historical replay
      // whose every derived fact is already durable byte-identically writes
      // nothing and cannot widen authority: preserve the zero-write replay.
      // Any new/changed fact is a new write under a stale baseline → refuse
      // with the independent refusal before any transaction/persist.
      if (!everyDerivedFactAlreadyDurable) throw publishedPlanningRefusal;
      return zeroWriteReplayResult();
    }
    const replaysSupersededAcceptedBinding =
      everyDerivedFactAlreadyDurable &&
      facts.some(
        (fact) =>
          fact.plan_binding?.binding_stage === 'accepted' &&
          exactMatchBindingCriticalIdentityError(handlerCurrent, fact) !== undefined,
      );
    if (replaysSupersededAcceptedBinding) {
      return zeroWriteReplayResult();
    }
    // (S133-D-T05 / PO-S133-D-06) Per-pass transaction re-authorization: the
    // materializer (never the durable layer) re-reads the same Evidence basis
    // and the controlled Git published chain for THIS pass's concrete fact set,
    // so the initial validation, CONCURRENCY-001 conflict re-materialization
    // and the pre-persist pass each re-prove the write authorization instead
    // of reusing the pre-handler conclusion. Errors stay typed; no storage/Git
    // read is added to the transaction/store layers.
    const resolveFreshExplicitViews = (): readonly MesFactEnvelope[] => {
      if (binding.evidence_binding === undefined) return [];
      try {
        return resolveEvidenceBindingViews(this.store.root, binding.evidence_binding, binding.authority_refs);
      } catch (error) {
        if (error instanceof EvidenceBindingError) {
          throw new MesMaterializationError(
            'binding-mismatch',
            `evidence-bound relation reconstruction failed: ${error.message} — no-write`,
            entry.event_kind,
          );
        }
        if (error instanceof EvidenceError) {
          throw new MesMaterializationError(
            'binding-mismatch',
            `evidence-bound exact read failed: ${error.message} — no-write`,
            entry.event_kind,
          );
        }
        throw error;
      }
    };
    let materializedIds: readonly string[];
    try {
const transactionResult = this.transaction.commit({
        facts,
        binding: {
          execution_mode: binding.execution_mode,
          authority_refs: binding.authority_refs,
          ...(commitGitBasis !== undefined ? { git_basis: commitGitBasis } : {}),
        },
        ...(materialization.acceptedPlanTaskGraph !== undefined
          ? { acceptedPlanTaskGraph: materialization.acceptedPlanTaskGraph }
          : {}),
        ...(evidenceViews.length > 0 ? { evidenceViews } : {}),
        // (runtime-repair / S42 SR-S42-R6-01) The bounded closure carriers the
        // handler resolved over, PLUS a per-pass resolver: the transaction
        // re-drives binding-critical validation on a FRESH snapshot after a
        // CONCURRENCY-001 conflict, so the carriers are re-read at the new Git
        // HEAD on each pass instead of reusing the array assembled before the
        // transaction started (PO-S42-A-07: a support that disappeared on the
        // fresh snapshot is a typed no-write, never a stale closure success).
        // Carriers stay READ-ONLY closedness input — never persisted, never part
        // of the relation basis; the transaction/store still never read Git.
        ...(closureCarriers.length > 0 ? { closureViews: closureCarriers } : {}),
        // (S42 SR-S42-R9-01 / PO-S42-A-07) The per-pass closure resolver is
        // supplied for EVERY handler write — Evidence-bound AND the legacy
        // no-binding path. Gating it on `evidence_binding` left the legacy path
        // reusing the array assembled before the transaction started, so a
        // CONCURRENCY-001 conflict re-read could still admit a write whose
        // accepted-stage support had disappeared at the new Git HEAD (a stale
        // closure success). A concurrent writer can also make a retained terminal
        // (and the cycle-bearing PVR/PA naming its cycle) nameable only on that
        // re-read (SR-S42-R8-01), so no write may be excluded from the resolver.
        // The resolver is handed the pass's OWN `resulting` set, so the key
        // derivation sees exactly what is being validated: no extra snapshot
        // read, no stale array, no first-pass dependency. With an empty key set
        // the assembly resolves no Git basis at all (it is lazy), so a zero-key
        // write pays nothing and the no-binding SUCCESS path stays byte-identical
        // to the 8c8298b baseline transaction (S30-B closure).
        resolveClosureViews: (current: readonly MesFactEnvelope[]): readonly MesFactEnvelope[] => {
          const freshExplicit = resolveFreshExplicitViews();
          assertPublishedPlanningCurrentGeneration(this.store.root, event, current, freshExplicit, binding);
          return this.assembleHandlerClosureContext(current, handlerViews, binding.authority_refs, entry.event_kind).carriers;
        },
        ...(binding.evidence_binding !== undefined
          ? {
              // (PO-S11-A-08) The transaction RE-READS the SAME Evidence basis
              // fresh on EVERY validation pass (initial + CONCURRENCY-001
              // conflict re-materialization): never cache-reuse of the
              // handler-context array above. Deterministic — same exact refs.
              resolveEvidenceViews: () =>
                resolveEvidenceBindingViews(this.store.root, binding.evidence_binding!, binding.authority_refs),
            }
          : {}),
        // (S42-A-T01 / PO-S42-A-07) The REGISTERED folded relation baseline:
        // the materializer — never the durable layer — calls the ONE relation
        // owner and hands the fold in ALREADY APPLIED to this pass's
        // `resulting`. The Evidence basis is re-read FRESH on every validation
        // pass (initial + CONCURRENCY-001 conflict re-materialization), so the
        // transaction can never reuse an expired closure/baseline success. The
        // closure carriers stay OUT of this baseline: they only complete the
        // closedness input, never the business relation basis. Absent (no
        // trusted view at all) the durable layer keeps its byte-identical
        // MES-only behavior and no provider key is added.
        ...(evidenceViews.length > 0 || binding.evidence_binding !== undefined
          ? {
              resolveRelationBaseline: (resulting: readonly MesFactEnvelope[]) => {
                const freshExplicit = resolveFreshExplicitViews();
                const views = binding.evidence_binding !== undefined ? freshExplicit : evidenceViews;
                assertPublishedPlanningCurrentGeneration(this.store.root, event, resulting, views, binding);
                return views.length > 0 ? mergeEvidenceViews(resulting, views) : resulting;
              },
            }
          : {}),
      });
      materializedIds = transactionResult.materializedFactIds;
    } catch (error) {
      throw translateTransactionError(error, entry.event_kind);
    }

    const materializedSet = new Set(materializedIds);
    const materialized: MesMaterializedRef[] = facts
      .filter((fact) => materializedSet.has(fact.fact_id))
      .map((fact) => ({
        fact_kind: fact.fact_kind,
        fact_id: fact.fact_id,
        ...(fact.result_ref !== undefined ? { result_ref: fact.result_ref } : {}),
      }));

    const cleanupSupplement = closedCycleCleanupSupplementReport(
      entry.event_kind,
      facts,
      materializedSet,
      handlerCurrent,
      handlerContext,
    );

    return {
      event_kind: entry.event_kind,
      materialized,
      ...(commitGitBasis !== undefined ? { git_basis: commitGitBasis } : {}),
      ...(materialization.ack !== undefined ? { ack: materialization.ack } : {}),
      ...(materialization.jitReadSet !== undefined ? { jitReadSet: materialization.jitReadSet } : {}),
      ...(materialization.describeReadySelection !== undefined
        ? { describeReadySelection: materialization.describeReadySelection }
        : {}),
      ...(cleanupSupplement !== undefined ? { cleanup_supplement: cleanupSupplement } : {}),
    };
  }

  /**
   * (S42-A-T01 / PO-S42-A-04, PO-S42-A-05) Invoke a family handler and, when it
   * refuses because NO delivery cycle is open, try the EXACT-REPLAY proof.
   *
   * The separation is proof-carrying, never a relaxation:
   *
   *   - a replay is accepted ONLY when, for one already-CLOSED cycle, the family
   *     derives a NON-EMPTY fact set whose every envelope already exists
   *     BYTE-IDENTICALLY in the durable snapshot (so the transaction collapses
   *     it: zero write, original ACK / control envelope preserved verbatim);
   *   - a new identity on the same closed cycle derives at least one fact that
   *     does not exist, so the proof fails and the family's ORIGINAL typed
   *     "no open delivery cycle" refusal is re-raised unchanged (closed-cycle
   *     new writes stay impossible, R03 / D1 negative legs);
   *   - closedness comes from `mes/cycle.ts#isCycleClosed` (the single owner)
   *     and the candidate set is bounded by the cycles already present in this
   *     handler context — no second resolver, no forged open cycle, no removal
   *     of closure input.
   */
  private invokeHandler(
    handler: MesSemanticEventHandler,
    event: MesSemanticEvent,
    context: MesWritePathHandlerContext,
  ): MesSemanticEventMaterialization {
    try {
      return handler(event, context);
    } catch (error) {
      const replay = this.exactReplayMaterialization(handler, event, context, error);
      if (replay === undefined) throw error;
      return replay;
    }
  }

  /** The bounded exact-replay proof behind `invokeHandler` (see its contract). */
  private exactReplayMaterialization(
    handler: MesSemanticEventHandler,
    event: MesSemanticEvent,
    context: MesWritePathHandlerContext,
    error: unknown,
  ): MesSemanticEventMaterialization | undefined {
    if (!(error instanceof MesMaterializationError)) return undefined;
    if (error.code !== 'binding-mismatch') return undefined;
    if (!error.message.includes('has no open delivery cycle')) return undefined;
    const cycles = [
      ...new Set(
        context.current
          .map((fact) => fact.plan_binding?.delivery_cycle_id)
          .filter((cycle): cycle is string => typeof cycle === 'string' && cycle.length > 0),
      ),
    ].sort();
    const proofs: MesSemanticEventMaterialization[] = [];
    for (const cycle of cycles) {
      // (S51-B Slice CV finding 2 / bounded repair) The replay's closedness
      // question is the SAME question the handler asked, so it carries the SAME
      // durable-side scope: without it a post-eviction corpus (a retained terminal
      // whose planned Stage left with no Execute carrier) looks OPEN here while the
      // write side, the status projection and the handler's own resolution judge it
      // CLOSED — and a legitimate idempotent replay becomes a typed no-write.
      // The scope is the materializer's OWN durable read (one store read, taken
      // above), never re-derived from the merged handler array.
      if (!isCycleClosed(context.current, cycle, supportScopeOfContext(context))) continue;
      let produced: MesSemanticEventMaterialization;
      try {
        produced = handler(event, { ...context, replayCycle: cycle });
      } catch {
        continue;
      }
      if (produced.facts.length === 0) continue;
      const durableKeys = new Set(context.current.map((fact) => canonicalStringify(fact)));
      if (produced.facts.every((fact) => durableKeys.has(canonicalStringify(fact)))) proofs.push(produced);
    }
    // Exactly one provenance or none: an ambiguous proof is NOT a proof.
    return proofs.length === 1 ? proofs[0] : undefined;
  }

  /**
   * (S42-A-T01 / PO-S42-A-01..06) Assemble this handler context through THE
   * single cycle-closure assembly entry (`assembleCycleClosureContext` in
   * `evidence/flow-evidence-publish.ts`), exactly like the Planning publish
   * gate, the non-Planning handler context, the public status read and the
   * accepted-Plan JIT.
   *
   * Boundedness / scope: the carrier keys come ONLY from the cycle-bearing
   * PVR/PA facts already in this handler context (`current ∪ handlerViews`); a
   * context with no such fact reads NOTHING (no Git read at all), and ONE key

   * is read by the SAME rule as N keys — there is no caller-selectable 1-vs-2
   * threshold, so a legally CLOSED single cycle cannot look OPEN on this side
   * while the publish / observation side sees it closed. An unreadable carrier
   * (or a cross-source fold inequality) is a typed no-write — never a silently
   * empty read, never an OPEN conclusion fabricated from a read failure.
   */
  private assembleHandlerClosureContext(
    current: readonly MesFactEnvelope[],
    handlerViews: readonly MesFactEnvelope[],
    authorityRefs: readonly string[],
    eventKind: string,
  ): CycleClosureContext {
    // (S86-A-T01 / PO-S86-A-11..13) The Execute-family WRITE side (cleanup /
    // Execute lane / task / cv / git) resolves its current open cycle from this
    // handler context, so the SAME durable snapshot's minimal `cycle_anchor`
    // cycles are named as explicit bounded read ADDRESSES: a cycle a legal
    // matching terminal already closed must not keep looking OPEN only because
    // its anchor outlived the Stage rotation. This is PURE DATA from the snapshot
    // the caller already read (no new read, no discovery, no new import); the
    // non-Execute families pass nothing (the anchor is not an obligation of
    // their read faces) — with ONE exception: `execute.stage_review`'s handler
    // DOES resolve the current open delivery cycle
    // (`semantic-event-review.ts#resolveCurrentOpenCycle`), so it is a real
    // consumer and joins the explicit-address set. The three event-level-closed
    // families (Planning acceptance / `project.ready` /
    // `human_required.resolve`) keep `undefined` byte for byte (PO-S86-A-11/13
    // frozen legs), and the Review MES exit still answers PASS with the owner's
    // typed no-write (`resolveStageReviewMesExit`) instead of a wrong
    // cycle-resolution error.
    const anchorCycles =
      EVIDENCE_NON_EXECUTE_EVENT_KINDS.includes(eventKind) && eventKind !== STAGE_REVIEW_EVENT_KIND
        ? undefined
      : current
          .filter(
            (fact) =>
              fact.fact_kind === 'cycle_anchor' &&
              typeof fact.delivery_cycle_id === 'string' &&
              fact.delivery_cycle_id.length > 0,
          )
          .map((fact) => fact.delivery_cycle_id as string);
    // A LAZY Git basis: zero bounded keys never resolve HEAD at all.
    const assembled = assembleCycleClosureContext(
      this.store.root,
      () => readGitHead(this.store.root),
      authorityRefs,
      [current, handlerViews],
      undefined,
      undefined,
      anchorCycles,
    );
    if (!assembled.ok) {
      materializeFail(
        'unreadable',
        assembled.phase === 'read'
          ? `semantic event ${eventKind} cannot read the bounded cycle closure carriers of the cycles already in its current state (${assembled.reason}) — no-write`
          : `semantic event ${eventKind} cannot fold its current state with the bounded cycle closure carriers (${assembled.reason}) — no-write`,
        eventKind,
      );
    }
    return assembled.context;
  }

  /**
   * Closed event + binding validation against the mechanical catalog. Runs
   * BEFORE the current-state read: an illegal request never touches MES.
   */
  private validateEvent(event: MesSemanticEvent): {
    readonly entry: MesSemanticEventCatalogEntry;
    readonly binding: MesTransactionBinding & { evidence_binding?: MesEvidenceBinding };
  } {
    if (!isRecord(event)) {
      materializeFail('invalid-event', 'semantic event must be a closed object');
    }
    for (const key of Object.keys(event)) {
      if (!MES_SEMANTIC_EVENT_KEYS.includes(key)) {
        materializeFail(
          'invalid-event',
          `semantic event carries unknown field ${JSON.stringify(key)} (closed schema: ${MES_SEMANTIC_EVENT_KEYS.join(', ')})`,
        );
      }
    }
    // (S94-E-T01 / PO-S94-E-01) Kind / payload / binding keep their own layer
    // collectors; the write path refuses with the FIRST finding of the FIRST
    // reached layer — the unchanged pre-patch order and short-circuit (a
    // payload refusal still blocks every binding diagnostic).
    const resolvedKind = resolveMesEventShapeEntry(event.event_kind, this.catalog);
    if (!resolvedKind.ok) {
      materializeFail(
        resolvedKind.findings[0].code,
        resolvedKind.findings[0].message,
        resolvedKind.findings[0].eventKind,
      );
    }
    const entry = resolvedKind.entry;
    if (!isRecord(event.payload)) {
      materializeFail('invalid-event', 'semantic event requires a closed payload object', entry.event_kind);
    }
    this.validatePayload(entry, event.payload);
    const binding = this.validateBinding(event.binding, entry.event_kind);
    return { entry, binding };
  }

  /**
   * Closed caller-owned payload field set; Runtime-derived fields are rejected.
   *
   * (S57-C-T01 / contracts §1.1「现状与实现义务」①, E2E-66 ②) Unknown payload
   * fields are COLLECTED and named in ONE refusal that also attaches this
   * layer's complete legal closed set — the entry's own `caller_fields`, the
   * same constant the membership check reads, never a second hand-copied list.
   * Judgement order is the PRE-PATCH key-order first-fail order (S57-C repair,
   * CV finding): the first offending KEY decides the class — an unknown key that
   * comes first wins over a later Runtime-derived key, and a Runtime-derived key
   * that comes first keeps its verbatim refusal. Collect-all only widens the
   * unknown-field report to this layer's every unknown key; it never hoists one
   * class above the other. The required-field check stays last.
   */
  /**
   * Closed caller-owned payload field set; Runtime-derived fields are rejected.
   *
   * (S57-C-T01 / contracts §1.1; S94-E-T01 / PO-S94-E-01) The collect-all
   * judgement — the Runtime-derived refusal, the unknown-field refusal with this
   * layer's complete legal closed set, then the required caller-owned fields, in
   * the pre-patch key-order first-fail order — lives in the ONE layer owner
   * `collectMesPayloadShapeFindings`; the write path keeps refusing with its
   * FIRST finding.
   */
  private validatePayload(entry: MesSemanticEventCatalogEntry, payload: Record<string, unknown>): void {
    const findings = collectMesPayloadShapeFindings(entry, payload);
    if (findings.length > 0) {
      materializeFail(findings[0].code, findings[0].message, findings[0].eventKind);
    }
  }

  /** Closed NORMAL execution binding (MES_MAINTENANCE never writes MES). */
  private validateBinding(binding: unknown, eventKind: string): MesTransactionBinding & { evidence_binding?: MesEvidenceBinding } {
    // (S57-C-T01 / contracts §1.1; S94-E-T01 / PO-S94-E-01) The binding-layer
    // collect-all judgement (unknown keys with the binding's complete closed
    // set, `execution_mode`, `authority_refs`, `git_basis`, evidence binding)
    // lives in the ONE layer owner `collectMesBindingShapeFindings`; the write
    // path keeps refusing with its FIRST finding.
    const findings = collectMesBindingShapeFindings(binding, eventKind);
    if (findings.length > 0) {
      materializeFail(findings[0].code, findings[0].message, findings[0].eventKind);
    }
    const record = binding as Record<string, unknown>;
    // (S11-A-T02) The closed explicit evidence binding was shape-validated
    // above; it is resolved into in-memory views after the current-state read.
    let parsedEvidenceBinding: MesEvidenceBinding | undefined;
    if (record.evidence_binding !== undefined) {
      parsedEvidenceBinding = parseEvidenceBinding(record.evidence_binding);
    }
    return {
      execution_mode: 'NORMAL',
      authority_refs: record.authority_refs as string[],
      ...(record.git_basis !== undefined ? { git_basis: record.git_basis as unknown as MesGitBasis } : {}),
      ...(parsedEvidenceBinding !== undefined ? { evidence_binding: parsedEvidenceBinding } : {}),
    };
  }

  /** The ONE current-state read; an unreadable snapshot is never an empty store. */
  private readCurrent(eventKind: string): readonly MesFactEnvelope[] {
    try {
      return this.store.read();
    } catch (error) {
      if (error instanceof MesSnapshotStoreError && error.code === 'escape') {
        throw new MesMaterializationError('escape', error.message, eventKind);
      }
      materializeFail(
        'unreadable',
        `current MES snapshot is not re-readable (${error instanceof Error ? error.message : String(error)}) — no-write, never treated as an empty store`,
        eventKind,
      );
    }
  }

  /**
   * (contracts.md §2.1.3 增量 / E2E-97) The request-level version object as it
   * may enter the durable transaction binding.
   *
   * A Work-bound family may leave members to the current Work basis; the
   * transaction layer's binding shape is all-or-nothing, so an incomplete
   * object is NOT forwarded (the family already compared every submitted
   * member exactly and derives the durable fact's own basis from the Work).
   * Every other event keeps the byte-identical pass-through of the caller's
   * object, including its own completeness requirement.
   */
  private commitVersionObject(eventKind: string, gitBasis: unknown): MesGitBasis | undefined {
    if (!WORK_BOUND_VERSIONED_EVENT_KINDS.includes(eventKind)) {
      return gitBasis as MesGitBasis | undefined;
    }
    return completeRequestVersionObject(gitBasis);
  }

  /**
   * Validate the derived envelopes and enforce catalog output ownership: a
   * family may only materialize the durable fact kinds its entry declares.
   */
  private validateDerivedFacts(
    entry: MesSemanticEventCatalogEntry,
    materialization: MesSemanticEventMaterialization,
  ): MesFactEnvelope[] {
    if (!isRecord(materialization) || !Array.isArray(materialization.facts) || materialization.facts.length === 0) {
      materializeFail('invalid-event', `semantic event ${entry.event_kind} produced no durable facts`, entry.event_kind);
    }
    const facts: MesFactEnvelope[] = [];
    for (const raw of materialization.facts) {
      let fact: MesFactEnvelope;
      try {
        fact = validateMesFactEnvelope(raw);
      } catch (error) {
        const detail =
          error instanceof SchemaValidationError
            ? error.message
            : error instanceof Error
              ? error.message
              : String(error);
        materializeFail(
          'invalid-derived-fact',
          `semantic event ${entry.event_kind} derived an invalid durable fact: ${detail}`,
          entry.event_kind,
        );
      }
      if (!entry.durable_outputs.some((output) => output.fact_kind === fact.fact_kind)) {
        materializeFail(
          'invalid-derived-fact',
          `semantic event ${entry.event_kind} is not the catalog owner of derived durable output ${fact.fact_kind}`,
          entry.event_kind,
        );
      }
      facts.push(fact);
    }
    return facts;
  }
}

/** Map the low-level transaction failure onto the typed materialization failure. */
function translateTransactionError(error: unknown, eventKind: string): MesMaterializationError {
  if (error instanceof MesMaterializationError) return error;
  if (error instanceof MesTransactionError) {
    const code: MesMaterializationErrorCode =
      error.code === 'invalid-fact'
        ? 'invalid-derived-fact'
        : (error.code as MesMaterializationErrorCode);
    return new MesMaterializationError(code, error.message, eventKind);
  }
  return new MesMaterializationError(
    'persist-failed',
    `MES transaction failed: ${error instanceof Error ? error.message : String(error)}`,
    eventKind,
  );
}

/** Convenience factory for a root-bound semantic-event materializer. */
export function createMesSemanticEventMaterializer(
  root: string,
  options?: MesSemanticEventMaterializerOptions,
): MesSemanticEventMaterializer {
  return new MesSemanticEventMaterializer(root, options);
}
