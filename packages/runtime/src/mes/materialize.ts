/**
 * @proofloop/runtime — MES semantic-event materializer.
 *
 * Ownership (.agents/contracts/framework/runtime.md#/entities/mes-operational-transaction-boundary / architecture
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
import { assembleCycleClosureContext, type CycleClosureContext } from '../evidence/flow-evidence-publish';
import { canonicalStringify } from '../canonical';
import { isCycleClosed } from './cycle';
import { readGitHead } from '../git-source';
import { isCanonicalAuthorityRef } from './binding';
import { STAGE_REVIEW_EVENT_KIND, resolveStageReviewMesExit } from './semantic-event-review';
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

/** One materialized durable ref: enough for the flow to continue, nothing more. */
export interface MesMaterializedRef {
  readonly fact_kind: MesFactKind;
  readonly fact_id: string;
  readonly result_ref?: string;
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
}

export interface MesSemanticEventMaterializerOptions {
  /**
   * Catalog override. Runtime-internal / test-facing only: the production
   * default is the ONE mechanical `MES_SEMANTIC_EVENT_CATALOG`, so a caller can
   * never register a second mapping owner through the public seam.
   */
  readonly catalog?: MesSemanticEventCatalog;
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
    const materialization = this.invokeHandler(handler, event, { current: handlerCurrent, root: this.store.root });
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
    let materializedIds: readonly string[];
    try {
const transactionResult = this.transaction.commit({
        facts,
        binding: {
          execution_mode: binding.execution_mode,
          authority_refs: binding.authority_refs,
          ...(binding.git_basis !== undefined ? { git_basis: binding.git_basis } : {}),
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
        resolveClosureViews: (current: readonly MesFactEnvelope[]): readonly MesFactEnvelope[] =>
          this.assembleHandlerClosureContext(current, handlerViews, binding.authority_refs, entry.event_kind).carriers,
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
        ...(evidenceViews.length > 0
          ? {
              resolveRelationBaseline: (resulting: readonly MesFactEnvelope[]) => {
                const views =
                  binding.evidence_binding !== undefined
                    ? resolveEvidenceBindingViews(this.store.root, binding.evidence_binding, binding.authority_refs)
                    : evidenceViews;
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

    return {
      event_kind: entry.event_kind,
      materialized,
      ...(binding.git_basis !== undefined ? { git_basis: binding.git_basis } : {}),
      ...(materialization.ack !== undefined ? { ack: materialization.ack } : {}),
      ...(materialization.jitReadSet !== undefined ? { jitReadSet: materialization.jitReadSet } : {}),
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
    context: MesSemanticEventMaterializationContext,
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
    context: MesSemanticEventMaterializationContext,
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
      if (!isCycleClosed(context.current, cycle)) continue;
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
    // A LAZY Git basis: zero bounded keys never resolve HEAD at all.
    const assembled = assembleCycleClosureContext(this.store.root, () => readGitHead(this.store.root), authorityRefs, [current, handlerViews]);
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
    const eventKind = event.event_kind;
    if (typeof eventKind !== 'string' || eventKind.length === 0) {
      materializeFail('invalid-event', 'semantic event requires a non-empty event_kind');
    }
    const entry = this.catalog.entries.get(eventKind);
    if (entry === undefined) {
      materializeFail(
        'unsupported-event-kind',
        `semantic event kind ${JSON.stringify(eventKind)} is not in the mechanical event catalog — the seam fails closed instead of guessing a durable mapping`,
        eventKind,
      );
    }
    if (!isRecord(event.payload)) {
      materializeFail('invalid-event', 'semantic event requires a closed payload object', eventKind);
    }
    this.validatePayload(entry, event.payload);
    const binding = this.validateBinding(event.binding, eventKind);
    return { entry, binding };
  }

  /** Closed caller-owned payload field set; Runtime-derived fields are rejected. */
  private validatePayload(entry: MesSemanticEventCatalogEntry, payload: Record<string, unknown>): void {
    const forbidden = new Set<string>([...MES_FORBIDDEN_CALLER_FIELDS, ...entry.forbidden_caller_fields]);
    for (const key of Object.keys(payload)) {
      if (forbidden.has(key)) {
        materializeFail(
          'invalid-field',
          `semantic event ${entry.event_kind} payload field ${JSON.stringify(key)} is a Runtime-derived / durable-output field and must not be caller-supplied`,
          entry.event_kind,
        );
      }
      if (!entry.caller_fields.includes(key)) {
        materializeFail(
          'invalid-field',
          `semantic event ${entry.event_kind} carries unknown payload field ${JSON.stringify(key)} (closed caller-owned set: ${entry.caller_fields.join(', ')})`,
          entry.event_kind,
        );
      }
    }
    for (const field of entry.required_caller_fields) {
      if (payload[field] === undefined) {
        materializeFail(
          'invalid-field',
          `semantic event ${entry.event_kind} requires caller-owned field ${JSON.stringify(field)}`,
          entry.event_kind,
        );
      }
    }
  }

  /** Closed NORMAL execution binding (MES_MAINTENANCE never writes MES). */
  private validateBinding(binding: unknown, eventKind: string): MesTransactionBinding & { evidence_binding?: MesEvidenceBinding } {
    if (!isRecord(binding)) {
      materializeFail('invalid-event', 'semantic event requires a binding record', eventKind);
    }
    for (const key of Object.keys(binding)) {
      if (!MES_SEMANTIC_EVENT_BINDING_KEYS.includes(key)) {
        materializeFail('invalid-event', `semantic event binding carries unknown field ${JSON.stringify(key)}`, eventKind);
      }
    }
    if (binding.execution_mode !== 'NORMAL') {
      materializeFail(
        'invalid-event',
        `semantic event execution_mode must be NORMAL, got ${JSON.stringify(binding.execution_mode)} (MES_MAINTENANCE never writes MES)`,
        eventKind,
      );
    }
    const authorityRefs = binding.authority_refs;
    if (!Array.isArray(authorityRefs) || authorityRefs.length === 0) {
      materializeFail('invalid-event', 'semantic event binding authority_refs must be a non-empty array', eventKind);
    }
    for (const ref of authorityRefs) {
      if (!isCanonicalAuthorityRef(ref)) {
        materializeFail(
          'invalid-event',
          `semantic event binding authority_refs entry ${JSON.stringify(ref)} is not a canonical authority ref`,
          eventKind,
        );
      }
    }
    if (binding.git_basis !== undefined && !isRecord(binding.git_basis)) {
      materializeFail('invalid-event', 'semantic event binding git_basis must be a closed object', eventKind);
}

    // (S11-A-T02) Closed explicit evidence binding: shape-validated here
    // (unknown subfields / malformed refs / non-root-bound path / bad subject
    // fail typed BEFORE any state is read); resolved into in-memory views
    // after the current-state read.
    let parsedEvidenceBinding: MesEvidenceBinding | undefined;
    if (binding.evidence_binding !== undefined) {
      try {
        parsedEvidenceBinding = parseEvidenceBinding(binding.evidence_binding);
      } catch (error) {
        if (error instanceof EvidenceBindingError) {
          materializeFail('invalid-event', `semantic event binding evidence_binding is invalid: ${error.message}`, eventKind);
        }
        throw error;
      }
    }
    return {
      execution_mode: 'NORMAL',
      authority_refs: authorityRefs as string[],
      ...(binding.git_basis !== undefined ? { git_basis: binding.git_basis as unknown as MesGitBasis } : {}),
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
