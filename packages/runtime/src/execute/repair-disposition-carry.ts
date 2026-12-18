/**
 * @proofloop/runtime — the ONE durable `finding_disposition` carry relation of
 * a bounded repair re-acceptance (S85-A-T01 / ADR-056).
 *
 * Authority (read these owners before changing anything here):
 *   - `.agents/contracts/brain/automation/execution.md#/entities/effective-outcome-currentness`
 *     「disposition 承接排序」— the ONLY ordering of several reliable Results
 *     inside ONE Work attempt;
 *   - `.agents/contracts/brain/automation/runtime.md#/entities/finding-disposition-contract`
 *     「承接 provenance 边（basis_refs）」— the write-side naming obligation;
 *   - `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier`
 *     — `execute.task_result.accept` stays a refusal by default; the single
 *     exception is a bounded repair delivery carrying `disposition_ref`.
 *
 * What this module owns (and what it deliberately does NOT):
 *
 *   - the carry relation is a MEMBERSHIP relation over durable facts:
 *     `R` is superseded ⇔ ∃ `R′` in B (`R′ ≠ R`) whose disposition's
 *     `basis_refs` names `R`'s durable Result identity, and that naming
 *     exact-resolves to the Task's current effective Result AT THE DISPOSITION
 *     (`R`), inside the same (generation, attempt, Task). The single unnamed
 *     member of B is current. B empty / not unique / any member naming nothing
 *     (or naming a Result of ANOTHER Task) is typed fail closed (ambiguous here,
 *     `no-write` on the write side). A member naming a TASKLESS Slice-level
 *     CV/Review Result is provenance of the Slice re-verification
 *     (`tech-spec/contracts.md#4.3` ②), never a superseded Task Result: both
 *     sides skip it with the SAME rule, so they cannot disagree.
 *   - `git_basis.head` is PROVENANCE ONLY. In a real transaction every Result of
 *     one Work attempt inherits the Work basis head, so head equality is an
 *     identity relation, never an ordering key: this module never reads Git, a
 *     timestamp, an array position, `resultId` lexical order or Git recency.
 *   - it is pure: no store I/O, no writes, no second currentness algorithm and
 *     no route/reasoning. Both the read side (`effective-outcome.ts`) and the
 *     write side (`execute.task_result.accept`, `finding.disposition`) consume
 *     THIS module, so the two sides can never disagree.
 */
import type { MesFactEnvelope } from '../mes/types';

/**
 * The disposition carrying bindings that actually carry an obligation
 * (S112-A-T01 / PO-S112-A-03; `tech-spec/acceptance.md#/entities/E2E-20` +
 * `#/entities/STATIC-28` supplement): ONLY a concrete re-readable obligation
 * authorizes a bounded-repair re-acceptance. `not_carried` closes a disposition
 * without carrying anything, and the retired `backlog` value names a later-Stage
 * note — neither may keep authorizing repairs through this second path.
 */
const CARRYING_BINDINGS_THAT_CARRY: readonly string[] = ['obligation'];

/** Closed typed failure vocabulary of the carry relation (fail closed). */
export type RepairCarryFailureCode =
  /** the Result's `disposition_ref` does not exact-resolve to ONE durable disposition, or that disposition is not an ACCEPTED, `IMPLEMENTATION_DEFECT`-routed, carried disposition of the same scope/generation. */
  | 'disposition-unresolved'
  /** the disposition's `basis_refs` name no Task Result at all. */
  | 'carry-missing'
  /** a Result-identity-shaped `basis_refs` entry resolves to no durable Result. */
  | 'carry-dangling'
  /** the disposition names a Result of ANOTHER Task. */
  | 'carry-cross-task'
  /** the disposition names more than one Result (no unique superseded Result). */
  | 'carry-not-unique'
  /** the named Result is not the Task's current effective Result at that moment (stale / other generation / other attempt). */
  | 'carry-non-current'
  /** the same disposition is already bound by another durable Result of the same Task. */
  | 'carry-duplicate-binding';

export interface RepairCarryFailure {
  readonly code: RepairCarryFailureCode;
  readonly detail: string;
}

export type CarryOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: RepairCarryFailure };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail<T>(code: RepairCarryFailureCode, detail: string): CarryOutcome<T> {
  return { ok: false, failure: { code, detail } };
}

function ok<T>(value: T): CarryOutcome<T> {
  return { ok: true, value };
}

/** `true` when the ref is shaped like a durable Result identity (never a Git/Plan/finding ref). */
function looksLikeResultIdentity(ref: string): boolean {
  return ref.startsWith('mes:result:') || ref.startsWith('mes:fact:result:');
}

/** The durable identity refs of one `result` fact (either of them may be named). */
function resultIdentityRefs(fact: MesFactEnvelope): readonly string[] {
  const refs: string[] = [];
  if (typeof fact.result_ref === 'string' && fact.result_ref.length > 0) refs.push(fact.result_ref);
  if (typeof fact.fact_id === 'string' && fact.fact_id.length > 0) refs.push(fact.fact_id);
  return refs;
}

/** The recorded accepted-Plan generation of one durable fact (read-only). */
interface RecordedGeneration {
  readonly planRef: string | undefined;
  readonly planDigest: string | undefined;
  readonly verificationResultRef: string | undefined;
  readonly deliveryCycleId: string | undefined;
}
function factGeneration(fact: MesFactEnvelope): RecordedGeneration {
  const binding = isObject(fact.plan_binding) ? (fact.plan_binding as Record<string, unknown>) : undefined;
  if (binding === undefined || binding.binding_stage !== 'accepted') {
    return { planRef: undefined, planDigest: undefined, verificationResultRef: undefined, deliveryCycleId: undefined };
  }
  return {
    planRef: typeof binding.accepted_plan_ref === 'string' ? binding.accepted_plan_ref : undefined,
    planDigest: typeof binding.plan_digest === 'string' ? binding.plan_digest : undefined,
    verificationResultRef: typeof binding.verification_result_ref === 'string' ? binding.verification_result_ref : undefined,
    deliveryCycleId: typeof binding.delivery_cycle_id === 'string' ? binding.delivery_cycle_id : undefined,
  };
}

/** Exact accepted-generation agreement: Plan ref + digest + verification_result_ref + cycle. */
function sameRecordedGeneration(left: RecordedGeneration, right: RecordedGeneration): boolean {
  return (
    left.planRef !== undefined &&
    right.planRef !== undefined &&
    left.planRef === right.planRef &&
    left.planDigest !== undefined &&
    right.planDigest !== undefined &&
    left.planDigest === right.planDigest &&
    left.verificationResultRef !== undefined &&
    right.verificationResultRef !== undefined &&
    left.verificationResultRef === right.verificationResultRef &&
    left.deliveryCycleId === right.deliveryCycleId
  );
}

function taskIdOf(fact: MesFactEnvelope): string | undefined {
  const scope = isObject(fact.scope) ? (fact.scope as Record<string, unknown>) : undefined;
  return typeof scope?.task_id === 'string' ? scope.task_id : undefined;
}

function stageOfTask(taskId: string): string {
  return taskId.slice(0, taskId.indexOf('-'));
}

function sliceOfTask(taskId: string): string {
  return taskId.slice(0, taskId.lastIndexOf('-'));
}

/**
 * The public identity view of ONE durable Result of an attempt. The read side
 * (indexed Results) and the write side (durable facts) both project into this,
 * so the carry relation sees exactly one shape.
 */
export interface AttemptResultView {
  readonly factId: string;
  readonly taskId: string;
  readonly planRef: string | undefined;
  readonly planDigest: string | undefined;
  readonly verificationResultRef?: string;
  readonly deliveryCycleId?: string;
  readonly workId: string;
  readonly resultRef: string | undefined;
  readonly dispositionRef: string | undefined;
}

/** Project one durable `result` fact into the carry identity view. */
export function attemptResultView(fact: MesFactEnvelope): AttemptResultView {
  const generation = factGeneration(fact);
  const taskId = taskIdOf(fact);
  return {
    factId: fact.fact_id,
    taskId: taskId ?? '',
    planRef: generation.planRef,
    planDigest: generation.planDigest,
    verificationResultRef: generation.verificationResultRef,
    deliveryCycleId: generation.deliveryCycleId,
    workId: typeof fact.work_id === 'string' ? fact.work_id : '',
    resultRef: typeof fact.result_ref === 'string' ? fact.result_ref : undefined,
    dispositionRef:
      typeof fact.disposition_ref === 'string' && fact.disposition_ref.length > 0 ? fact.disposition_ref : undefined,
  };
}

/** One resolved durable carried disposition (its own closed shape re-checked here). */
export interface RepairCarryDisposition {
  readonly ref: string;
  readonly fact: MesFactEnvelope;
  readonly basisRefs: readonly string[];
}

/**
 * Resolve ONE submitted / recorded `disposition_ref` to the unique durable
 * `finding_disposition` fact that actually carries a repair obligation.
 *
 * The closed conditions are exactly the contract's: `finding_disposition =
 * ACCEPTED`, `accepted_route_code = IMPLEMENTATION_DEFECT` (the ONE routing
 * signal — see the route condition below), `carrying_binding = obligation`, a
 * non-empty `carrying_target_ref` and a closed `basis_refs` list. Scope /
 * accepted-Plan generation agreement is checked by the caller, which knows the
 * Result side.
 */
export function resolveCarryDisposition(
  facts: readonly MesFactEnvelope[],
  dispositionRef: string,
): CarryOutcome<RepairCarryDisposition> {
  const matches = facts.filter(
    (fact) =>
      fact.fact_kind === 'finding_disposition' &&
      (fact.disposition_ref === dispositionRef || fact.fact_id === dispositionRef),
  );
  if (matches.length === 0) {
    return fail(
      'disposition-unresolved',
      `disposition_ref ${JSON.stringify(dispositionRef)} does not exact-resolve to a durable finding_disposition fact`,
    );
  }
  if (matches.length > 1) {
    return fail(
      'disposition-unresolved',
      `disposition_ref ${JSON.stringify(dispositionRef)} is ambiguous (${matches.length} durable finding_disposition facts)`,
    );
  }
  const fact = matches[0];
  if (fact.finding_disposition !== 'ACCEPTED') {
    return fail(
      'disposition-unresolved',
      `disposition ${JSON.stringify(dispositionRef)} is ${JSON.stringify(fact.finding_disposition)}, not an ACCEPTED disposition — a repair re-acceptance is never bound to an unsupported claim`,
    );
  }
  // (S113-A-T01 / PO-S113-A-03) `accepted_route_code` is the ONE routing signal
  // (`runtime.md#/entities/finding-disposition-contract` / `effectiveRoute`): a
  // repair re-acceptance IS a producer repair, and only the
  // `IMPLEMENTATION_DEFECT` route names the implementation as the defect owner.
  // A binding obligation / `resume_target` never upgrades a decision Brain made
  // for another owner — a `PLAN_GAP` decision belongs to Planning and must not
  // surface here as a repair carry (typed no-write, no new route pairing table).
  if (fact.accepted_route_code !== 'IMPLEMENTATION_DEFECT') {
    return fail(
      'disposition-unresolved',
      `disposition ${JSON.stringify(dispositionRef)} is ACCEPTED with accepted_route_code ${JSON.stringify(
        fact.accepted_route_code,
      )}, not an IMPLEMENTATION_DEFECT repair authorization — only an implementation-defect route carries a bounded producer repair (a PLAN_GAP decision belongs to Planning, never to the producer)`,
    );
  }
  if (
    typeof fact.carrying_binding !== 'string' ||
    !CARRYING_BINDINGS_THAT_CARRY.includes(fact.carrying_binding)
  ) {
    return fail(
      'disposition-unresolved',
      `disposition ${JSON.stringify(dispositionRef)} carries no obligation (carrying_binding ${JSON.stringify(fact.carrying_binding)}) — only an obligation disposition carries a repair`,
    );
  }
  if (typeof fact.carrying_target_ref !== 'string' || fact.carrying_target_ref.length === 0) {
    return fail(
      'disposition-unresolved',
      `disposition ${JSON.stringify(dispositionRef)} has no carrying_target_ref — an unbound disposition never carries a repair`,
    );
  }
  const basisRefs = fact.basis_refs;
  if (!Array.isArray(basisRefs) || basisRefs.some((ref) => typeof ref !== 'string' || ref.length === 0)) {
    return fail(
      'disposition-unresolved',
      `disposition ${JSON.stringify(dispositionRef)} carries no closed basis_refs list — the carry edge is unreadable`,
    );
  }
  return ok({ ref: dispositionRef, fact, basisRefs: [...(basisRefs as string[])] });
}

/** The (generation, attempt, Task) box a carry edge must stay inside. */
export interface CarryExpectation {
  readonly taskId: string;
  readonly stageId: string;
  readonly sliceId: string;
  readonly planRef: string | undefined;
  readonly planDigest: string | undefined;
  readonly verificationResultRef?: string;
  readonly deliveryCycleId?: string;
  readonly workId: string;
}

/**
 * Resolve the exact accepted generation of the Work attempt an expectation names.
 * An expectation that already carries verification_result_ref is accepted as-is;
 * one that does not (the existing handler/tests shape) derives it from the unique
 * durable Work fact of that same scope/attempt. A missing or ambiguous
 * attribution stays unresolved and later exact-generation checks fail closed.
 */
function expectationWithGeneration(
  facts: readonly MesFactEnvelope[],
  expectation: CarryExpectation,
): CarryOutcome<CarryExpectation> {
  if (expectation.verificationResultRef !== undefined) {
    if (expectation.planRef === undefined || expectation.planDigest === undefined) {
      return fail('carry-non-current', 'the expectation carries no Plan ref / digest to identify its accepted generation');
    }
    return ok(expectation);
  }
  const works = facts.filter((fact) => {
    if (fact.fact_kind !== 'work' || fact.work_id !== expectation.workId) return false;
    const scope = isObject(fact.scope) ? (fact.scope as Record<string, unknown>) : undefined;
    if (scope?.stage_id !== expectation.stageId || scope?.slice_id !== expectation.sliceId) return false;
    const generation = factGeneration(fact);
    return (
      generation.planRef !== undefined &&
      generation.planDigest !== undefined &&
      generation.verificationResultRef !== undefined
    );
  });
  if (works.length !== 1) return ok(expectation);
  const generation = factGeneration(works[0]);
  return ok({
    ...expectation,
    verificationResultRef: generation.verificationResultRef,
    ...(generation.deliveryCycleId !== undefined ? { deliveryCycleId: generation.deliveryCycleId } : {}),
  });
}

/** Exact accepted-generation agreement against a resolved expectation. */
function generationMatchesExpectation(generation: RecordedGeneration, expectation: CarryExpectation): boolean {
  return (
    generation.planRef !== undefined &&
    generation.planDigest !== undefined &&
    generation.verificationResultRef !== undefined &&
    expectation.planRef === generation.planRef &&
    expectation.planDigest === generation.planDigest &&
    expectation.verificationResultRef !== undefined &&
    expectation.verificationResultRef === generation.verificationResultRef &&
    (expectation.deliveryCycleId === undefined || expectation.deliveryCycleId === generation.deliveryCycleId)
  );
}
/** The scope / generation agreement between a disposition and the carried Result. */
function dispositionMatchesExpectation(
  disposition: RepairCarryDisposition,
  expectation: CarryExpectation,
): string | undefined {
  const fact = disposition.fact;
  const scope = isObject(fact.scope) ? (fact.scope as Record<string, unknown>) : undefined;
  if (scope?.stage_id !== expectation.stageId || scope?.slice_id !== expectation.sliceId) {
    return `disposition ${JSON.stringify(disposition.ref)} is scoped ${JSON.stringify(scope?.stage_id)}/${JSON.stringify(
      scope?.slice_id,
    )}, not the carried Result's ${JSON.stringify(expectation.stageId)}/${JSON.stringify(expectation.sliceId)}`;
  }
  const generation = factGeneration(fact);
  if (!generationMatchesExpectation(generation, expectation)) {
    return `disposition ${JSON.stringify(disposition.ref)} binds accepted Plan generation ${JSON.stringify(
      generation.planRef,
    )}/${JSON.stringify(generation.planDigest)} verification ${JSON.stringify(
      generation.verificationResultRef,
    )}, not the carried Result's ${JSON.stringify(expectation.planRef)}/${JSON.stringify(
      expectation.planDigest,
    )} verification ${JSON.stringify(expectation.verificationResultRef)}`;
  }
  return undefined;
}

/**
 * Resolve the ONE superseded Task Result a disposition's `basis_refs` names.
 *
 * Every entry that is shaped like a durable Result identity must resolve (a
 * dangling one fails closed), a Result of ANOTHER Task fails closed, more than
 * one named Result fails closed, and the named Result must live inside the same
 * (generation, attempt, Task) box — i.e. it is exactly the Task's current
 * effective Result at the moment the disposition was made.
 *
 * An entry that resolves to a TASKLESS Slice-level CV/Review Result is
 * provenance of the Slice re-verification, never the superseded Task Result
 * (`tech-spec/contracts.md#4.3` ②): it is skipped with exactly the rule the
 * write side already applies (`validateDispositionCarryEdge`), so a legal
 * disposition naming both still carries its ONE same-Task Result and the
 * reader and the writer never disagree.
 */
export function resolveNamedCarryResult(
  facts: readonly MesFactEnvelope[],
  disposition: RepairCarryDisposition,
  rawExpectation: CarryExpectation,
): CarryOutcome<MesFactEnvelope> {
  const resolvedExpectation = expectationWithGeneration(facts, rawExpectation);
  if (!resolvedExpectation.ok) return resolvedExpectation;
  const expectation = resolvedExpectation.value;
  const dispositionMismatch = dispositionMatchesExpectation(disposition, expectation);
  if (dispositionMismatch !== undefined) return fail('disposition-unresolved', dispositionMismatch);

  const named = new Map<string, MesFactEnvelope>();
  for (const ref of disposition.basisRefs) {
    const matches = facts.filter(
      (fact) => fact.fact_kind === 'result' && (fact.fact_id === ref || fact.result_ref === ref),
    );
    if (matches.length > 1) {
      return fail(
        'carry-not-unique',
        `basis_refs entry ${JSON.stringify(ref)} of disposition ${JSON.stringify(disposition.ref)} matches ${matches.length} durable Results`,
      );
    }
    if (matches.length === 0) {
      if (looksLikeResultIdentity(ref)) {
        return fail(
          'carry-dangling',
          `basis_refs entry ${JSON.stringify(ref)} of disposition ${JSON.stringify(
            disposition.ref,
          )} is a Result identity that resolves to no durable Result`,
        );
      }
      continue;
    }
    const result = matches[0];
    const resultTaskId = taskIdOf(result);
    if (resultTaskId === undefined) {
      // (contracts §4.3 ②) A Slice-level CV/Review Result carries no Task identity:
      // it is provenance of the Slice re-verification, never a Task Result this
      // disposition supersedes. The write side (`validateDispositionCarryEdge`)
      // already skips it; skipping it here keeps BOTH sides on the same rule.
      continue;
    }
    if (resultTaskId !== expectation.taskId) {
      // Name BOTH sides explicitly: the expected Task and the Task the named Result
      // really belongs to, so a mismatch never reads as a meaningless "Task undefined".
      return fail(
        'carry-cross-task',
        `basis_refs entry ${JSON.stringify(ref)} of disposition ${JSON.stringify(
          disposition.ref,
        )} names Result ${JSON.stringify(result.fact_id)}, whose Task is ${JSON.stringify(
          resultTaskId,
        )} — this carry must name a Result of the carried Task: expected Task ${JSON.stringify(
          expectation.taskId,
        )} / actual Task ${JSON.stringify(resultTaskId)}`,
      );
    }
    named.set(result.fact_id, result);
  }
  if (named.size === 0) {
    return fail(
      'carry-missing',
      `basis_refs ${JSON.stringify(disposition.basisRefs)} of disposition ${JSON.stringify(
        disposition.ref,
      )} name no durable Task Result — a carried repair disposition must name the superseded Result of the same (generation, attempt, Task)`,
    );
  }
  if (named.size > 1) {
    return fail(
      'carry-not-unique',
      `basis_refs of disposition ${JSON.stringify(disposition.ref)} name ${named.size} durable Results (${[
        ...named.keys(),
      ]
        .map((id) => JSON.stringify(id))
        .join(', ')}) — the superseded Result must be unique`,
    );
  }
  const [result] = [...named.values()];
  const generation = factGeneration(result);
  if (
    !generationMatchesExpectation(generation, expectation) ||
    result.work_id !== expectation.workId
  ) {
    return fail(
      'carry-non-current',
      `basis_refs of disposition ${JSON.stringify(disposition.ref)} name Result ${JSON.stringify(
        result.fact_id,
      )}, which belongs to generation ${JSON.stringify(generation.planRef)}/${JSON.stringify(
        generation.planDigest,
      )} attempt ${JSON.stringify(result.work_id)} — the superseded Result must be in the same (generation, attempt, Task) ${JSON.stringify(
        expectation.planRef,
      )}/${JSON.stringify(expectation.planDigest)}/${JSON.stringify(expectation.workId)}`,
    );
  }
  return ok(result);
}

function expectationOf(view: AttemptResultView): CarryExpectation {
  return {
    taskId: view.taskId,
    stageId: stageOfTask(view.taskId),
    sliceId: sliceOfTask(view.taskId),
    planRef: view.planRef,
    planDigest: view.planDigest,
    verificationResultRef: view.verificationResultRef,
    deliveryCycleId: view.deliveryCycleId,
    workId: view.workId,
  };
}

/**
 * Resolve the exact generation of a projected view from its durable Result fact
 * when the caller projection omitted verificationResultRef (read-side views).
 */
function expectationFromView(facts: readonly MesFactEnvelope[], view: AttemptResultView): CarryExpectation {
  const base = expectationOf(view);
  if (base.verificationResultRef !== undefined) return base;
  const durable = facts.filter(
    (fact) =>
      fact.fact_kind === 'result' &&
      (fact.fact_id === view.factId || (view.resultRef !== undefined && fact.result_ref === view.resultRef)),
  );
  if (durable.length === 1) {
    const generation = factGeneration(durable[0]);
    if (
      generation.planRef === base.planRef &&
      generation.planDigest === base.planDigest &&
      generation.verificationResultRef !== undefined
    ) {
      return {
        ...base,
        verificationResultRef: generation.verificationResultRef,
        ...(generation.deliveryCycleId !== undefined ? { deliveryCycleId: generation.deliveryCycleId } : {}),
      };
    }
  }
  return base;
}

/**
 * The ONE carry ordering over several reliable Results of ONE (generation,
 * attempt, Task). `not-applicable` means no Result carries a `disposition_ref`
 * — the caller keeps its pre-existing (uncarried) rule; `ambiguous` is typed
 * fail closed; `carry` names the unique current Result and every superseded one.
 */
export type AttemptCarryCurrentness =
  | {
      readonly kind: 'carry';
      readonly currentFactId: string;
      readonly supersededFactIds: readonly string[];
    }
  | { readonly kind: 'not-applicable' }
  | { readonly kind: 'ambiguous'; readonly detail: string };

export function resolveAttemptCarryCurrent(
  facts: readonly MesFactEnvelope[],
  results: readonly AttemptResultView[],
): AttemptCarryCurrentness {
  const carried = results.filter((result) => result.dispositionRef !== undefined);
  if (carried.length === 0) return { kind: 'not-applicable' };

  const superseded = new Set<string>();
  for (const result of carried) {
    const disposition = resolveCarryDisposition(facts, result.dispositionRef as string);
    if (!disposition.ok) {
      return {
        kind: 'ambiguous',
        detail: `Result ${JSON.stringify(result.factId)} declares disposition_ref ${JSON.stringify(
          result.dispositionRef,
        )}, whose durable carry relation cannot be proven (${disposition.failure.code}): ${
          disposition.failure.detail
        } — typed fail closed, never resolved by array order / newest-wins / Git recency`,
      };
    }
    const named = resolveNamedCarryResult(facts, disposition.value, expectationFromView(facts, result));
    if (!named.ok) {
      return {
        kind: 'ambiguous',
        detail: `the carried repair disposition of Result ${JSON.stringify(result.factId)} names no unique superseded Result (${named.failure.code}): ${
          named.failure.detail
        } — typed fail closed, the carry relation is the ONLY ordering`,
      };
    }
    superseded.add(named.value.fact_id);
  }

  const current = carried.filter((result) => !superseded.has(result.factId));
  if (current.length !== 1) {
    return {
      kind: 'ambiguous',
      detail: `the durable disposition carry relation leaves ${current.length} non-superseded reliable Result(s) (${
        current.length === 0
          ? 'every carried Result is named by another one'
          : current.map((result) => JSON.stringify(result.factId)).join(', ')
      }) — exactly one unnamed carried Result must remain current, never array order / newest-wins`,
    };
  }
  return {
    kind: 'carry',
    currentFactId: current[0].factId,
    supersededFactIds: [...superseded],
  };
}

/**
 * The Task's current effective Result inside ONE (generation, attempt, Task):
 * a single durable Result is current by itself; several are ordered ONLY by the
 * carry relation above (typed failure when that is not unique).
 */
export function resolveAttemptCurrentResult(
  facts: readonly MesFactEnvelope[],
  rawExpectation: CarryExpectation,
): CarryOutcome<MesFactEnvelope> {
  const resolvedExpectation = expectationWithGeneration(facts, rawExpectation);
  if (!resolvedExpectation.ok) return resolvedExpectation;
  const expectation = resolvedExpectation.value;
  const results = facts.filter((fact) => {
    if (fact.fact_kind !== 'result') return false;
    if (taskIdOf(fact) !== expectation.taskId) return false;
    if (fact.work_id !== expectation.workId) return false;
    return generationMatchesExpectation(factGeneration(fact), expectation);
  });
  if (results.length === 0) {
    return fail(
      'carry-missing',
      `Task ${JSON.stringify(expectation.taskId)} carries no durable Result in generation ${JSON.stringify(
        expectation.planRef,
      )}/${JSON.stringify(expectation.planDigest)} attempt ${JSON.stringify(expectation.workId)}`,
    );
  }
  if (results.length === 1) return ok(results[0]);
  const carry = resolveAttemptCarryCurrent(facts, results.map(attemptResultView));
  if (carry.kind === 'carry') {
    const current = results.find((fact) => fact.fact_id === carry.currentFactId);
    if (current === undefined) {
      return fail(
        'carry-non-current',
        `the carry relation resolved ${JSON.stringify(carry.currentFactId)} but that Result is not in the supplied set`,
      );
    }
    return ok(current);
  }
  if (carry.kind === 'ambiguous') return fail('carry-not-unique', carry.detail);
  return fail(
    'carry-not-unique',
    `Task ${JSON.stringify(expectation.taskId)} carries ${results.length} durable Results in the same Work attempt and none of them records a disposition carry relation — no current Result can be proven`,
  );
}

/**
 * WRITE SIDE (`execute.task_result.accept`): validate the submitted repair
 * binding before the second Result is materialized.
 *
 * Every failure is a typed no-write: the disposition must exact-resolve to ONE
 * ACCEPTED carried disposition of the same scope / accepted generation, it must
 * not already be bound by another Result of the same Task, its `basis_refs` must
 * name exactly the superseded Task Result (same generation / attempt / Task),
 * and that Result must be the Task's CURRENT effective Result at this moment.
 */
export function validateRepairAcceptance(input: {
  readonly facts: readonly MesFactEnvelope[];
  readonly dispositionRef: string;
  readonly expectation: CarryExpectation;
  readonly submittedTaskId: string;
}): CarryOutcome<{ readonly disposition: RepairCarryDisposition; readonly superseded: MesFactEnvelope }> {
  const disposition = resolveCarryDisposition(input.facts, input.dispositionRef);
  if (!disposition.ok) return disposition;

  const boundElsewhere = input.facts.filter(
    (fact) =>
      fact.fact_kind === 'result' &&
      taskIdOf(fact) === input.submittedTaskId &&
      typeof fact.disposition_ref === 'string' &&
      (fact.disposition_ref === disposition.value.ref || fact.disposition_ref === disposition.value.fact.fact_id),
  );
  if (boundElsewhere.length > 0) {
    return fail(
      'carry-duplicate-binding',
      `disposition ${JSON.stringify(disposition.value.ref)} is already bound by durable Result ${JSON.stringify(
        boundElsewhere[0].fact_id,
      )} of Task ${JSON.stringify(input.submittedTaskId)} — one disposition carries one repair Result`,
    );
  }

  const superseded = resolveNamedCarryResult(input.facts, disposition.value, input.expectation);
  if (!superseded.ok) return superseded;

  const current = resolveAttemptCurrentResult(input.facts, input.expectation);
  if (!current.ok) return current;
  if (current.value.fact_id !== superseded.value.fact_id) {
    return fail(
      'carry-non-current',
      `disposition ${JSON.stringify(disposition.value.ref)} names Result ${JSON.stringify(
        superseded.value.fact_id,
      )} as the superseded Result, but Task ${JSON.stringify(
        input.expectation.taskId,
      )} currently resolves to Result ${JSON.stringify(
        current.value.fact_id,
      )} — a carry edge always names the current effective Result it supersedes`,
    );
  }
  return ok({ disposition: disposition.value, superseded: superseded.value });
}

/**
 * WRITE SIDE (`finding.disposition`): validate a carry edge the moment Brain
 * writes it.
 *
 * A disposition that names no Task Result is not (yet) evidence of a repair, so
 * nothing is assumed: only a `basis_refs` list that actually participates in a
 * Task-Result naming is checked here (exactly one Result, same Task, and that
 * Result must be its own Task's current effective Result). The "missing edge"
 * leg is judged where the disposition is USED — the repair re-acceptance — which
 * is the only point where "this disposition carries a Task repair" is
 * mechanically knowable (`validateRepairAcceptance`).
 */
export function validateDispositionCarryEdge(input: {
  readonly facts: readonly MesFactEnvelope[];
  readonly disposition: RepairCarryDisposition;
}): CarryOutcome<MesFactEnvelope | undefined> {
  const named = new Map<string, MesFactEnvelope>();
  for (const ref of input.disposition.basisRefs) {
    const matches = input.facts.filter(
      (fact) => fact.fact_kind === 'result' && (fact.fact_id === ref || fact.result_ref === ref),
    );
    if (matches.length > 1) {
      return fail(
        'carry-not-unique',
        `basis_refs entry ${JSON.stringify(ref)} matches ${matches.length} durable Results`,
      );
    }
    if (matches.length === 0) {
      if (looksLikeResultIdentity(ref)) {
        return fail(
          'carry-dangling',
          `basis_refs entry ${JSON.stringify(ref)} is a Result identity that resolves to no durable Result`,
        );
      }
      continue;
    }
    const result = matches[0];
    const resultTaskId = taskIdOf(result);
    if (resultTaskId === undefined) continue; // a Slice-level CV/Review result carries no Task — never a repair edge
    named.set(result.fact_id, result);
  }
  if (named.size === 0) return ok(undefined);
  if (named.size > 1) {
    return fail(
      'carry-not-unique',
      `basis_refs name ${named.size} Task Results (${[...named.keys()]
        .map((id) => JSON.stringify(id))
        .join(', ')}) — a carry edge names exactly the one superseded Result`,
    );
  }
  const [result] = [...named.values()];
  const generation = factGeneration(result);
  const dispositionGeneration = factGeneration(input.disposition.fact);
  const resultWorkId = typeof result.work_id === 'string' ? result.work_id : '';
  const dispositionWorkId = typeof input.disposition.fact.work_id === 'string' ? input.disposition.fact.work_id : '';
  if (!sameRecordedGeneration(dispositionGeneration, generation) || dispositionWorkId !== resultWorkId) {
    return fail(
      'carry-non-current',
      `basis_refs name Result ${JSON.stringify(result.fact_id)} of generation ${JSON.stringify(generation.planRef)}/${JSON.stringify(
        generation.planDigest,
      )} verification ${JSON.stringify(generation.verificationResultRef)} attempt ${JSON.stringify(resultWorkId)}, but disposition ${JSON.stringify(
        input.disposition.ref,
      )} binds generation ${JSON.stringify(dispositionGeneration.planRef)}/${JSON.stringify(
        dispositionGeneration.planDigest,
      )} verification ${JSON.stringify(dispositionGeneration.verificationResultRef)} attempt ${JSON.stringify(
        dispositionWorkId,
      )} — a carry edge must name the same original Work and exact accepted generation`,
    );
  }
  const expectation: CarryExpectation = {
    taskId: taskIdOf(result) as string,
    stageId: stageOfTask(taskIdOf(result) as string),
    sliceId: sliceOfTask(taskIdOf(result) as string),
    planRef: generation.planRef,
    planDigest: generation.planDigest,
    verificationResultRef: generation.verificationResultRef,
    deliveryCycleId: generation.deliveryCycleId,
    workId: typeof result.work_id === 'string' ? result.work_id : '',
  };
  const current = resolveAttemptCurrentResult(input.facts, expectation);
  if (!current.ok) return current;
  if (current.value.fact_id !== result.fact_id) {
    return fail(
      'carry-non-current',
      `basis_refs name Result ${JSON.stringify(result.fact_id)} of Task ${JSON.stringify(
        expectation.taskId,
      )}, but that Task currently resolves to Result ${JSON.stringify(
        current.value.fact_id,
      )} — a carry edge always names the current effective Result it supersedes`,
    );
  }
  return ok(result);
}

/** Re-export the identity refs helper for callers that need the rejected ref shape. */
export { resultIdentityRefs };
