/**
 * @proofloop/runtime — mechanical catalog family: integration failure Finding
 * (`.agents/contracts/brain/automation/integration.md` §冲突回传 / §Result
 * handoff、`.agents/contracts/brain/automation/execute.md` §2.7、
 * `tech-spec/contracts.md#/entities/parallel-stage-integration-contract`
 * 「冲突授权」/「同 lane 重建」, E2E-13 / E2E-113).
 *
 * The REAL `proofloop integration apply` hands back a typed failure result:
 * the closed `INTEGRATION.*` code + message, and — EXACTLY on a genuine
 * three-way `INTEGRATION.CONFLICT` — the conflict tuple that very transaction
 * verified (stage / slice / execution_mode / expected_worktree /
 * expected_head / candidate_ref / candidate_sha / candidate_base_ref /
 * base_sha / changed_files). Brain records that result as durable evidence by
 * materializing ONE high-level semantic event `execute.integration_failure`.
 *
 * This family owns exactly the semantic plumbing around the EXISTING pure
 * builder (`execute/integration-state.ts#buildIntegrationFailureFinding`):
 *
 *   - resolve the current lane through the ONE shared owners (open delivery
 *     cycle → current accepted generation → current Work lineage tip) and
 *     select THAT attempt's own durable Git fact (its candidate, or its
 *     recorded integration when one exists) — never a caller-supplied fact;
 *   - refuse every inconsistent / forged / non-current input BEFORE any fact
 *     is derived: a tuple that disagrees with the durable fact (the builder's
 *     own exact re-readable comparison), a non-conflict code carrying a
 *     conflict handback, a conflict code without it, a `MES_MAINTENANCE`
 *     conflict tuple (MES never writes for maintenance), an already-integrated
 *     attempt claiming a conflict, or a lane whose Work attempt is not the
 *     current lineage tip;
 *   - derive the immutable `finding` identity deterministically from the
 *     semantic source (the attempt-scoped identity of the SAME Work attempt),
 *     so a byte-identical replay collapses and a second real conflict of a
 *     successor attempt never collides with the old one.
 *
 * It adds NO fact kind, NO durable schema field, NO second state machine and
 * NO second dependency judgement: the durable output is the EXISTING `finding`
 * fact the pure builder already validates, persisted through the NORMAL MES
 * transaction. Runtime never selects a route from the failure; the finding's
 * `claimed_route_code` is evidence for Brain arbitration.
 *
 * Caller-owned (only what cannot be derived from current durable state):
 *   - the lane subject (`stage_id` / `slice_id`);
 *   - the typed `integration_failure` result of the real apply (`code`,
 *     `message`, and the conflict tuple when the code is `INTEGRATION.CONFLICT`).
 *
 * Runtime-derived (never caller-supplied): the source Git fact + its Work /
 * scope / accepted Plan binding, `fact_id`, the finding claim and its
 * `finding_evidence_refs`.
 */
import {
  resolveCurrentAcceptedGeneration,
  resolveCurrentWorkTip,
} from './binding';
import {
  openCycleDurabilityOfContext,
  resolveCurrentOpenCycle,
} from './cycle';
import { canonicalStringify } from '../canonical';
import { IntegrationError, readCommitEvidence } from '../git-integration';
import { readGitHead } from '../git-source';
import {
  attemptScopeOfWorkId,
  buildIntegrationFailureFinding,
  IntegrationStateError,
} from '../execute/integration-state';
import { materializeFail } from './materialization-error';
import { isNonEmptyString, payloadString } from './semantic-event-common';
import type {
  MesSemanticEvent,
  MesSemanticEventCatalogEntry,
  MesSemanticEventMaterialization,
  MesSemanticEventMaterializationContext,
  MesSemanticEventNestedFieldDeclaration,
  MesSemanticEventHandler,
} from './semantic-event';
import type { MesFactEnvelope, MesPlanBinding } from './types';

/** The one integration-failure Finding event kind. */
export const INTEGRATION_FAILURE_EVENT_KIND = 'execute.integration_failure';

/** The ONE code that carries a conflict handback (a real three-way conflict). */
const INTEGRATION_CONFLICT_CODE = 'INTEGRATION.CONFLICT';

/** The closed typed-code prefix of every real apply failure. */
const INTEGRATION_CODE_PREFIX = 'INTEGRATION.';

/**
 * The three shared current-lane owners' family wording (the algorithm stays in
 * `binding.ts` / `cycle.ts`; only the sentence tail belongs to this family).
 */
const INTEGRATION_FAILURE_TEXTS = {
  noOpenCycle: 'no integration failure can be materialized before an accepted Plan generation exists',
  noAcceptedGeneration: '',
  noWorkAttempt: 'this integration failure Finding',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The lane addressing form shared by every lane-scoped family. */
function lanePayloadScope(
  event: MesSemanticEvent,
  eventKind: string,
): { readonly stageId: string; readonly sliceId: string } {
  const stageId = payloadString(event, 'stage_id', eventKind);
  const sliceId = payloadString(event, 'slice_id', eventKind);
  const stagePrefix = `${stageId}-`;
  if (!sliceId.startsWith(stagePrefix) || sliceId.length === stagePrefix.length) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} slice_id ${JSON.stringify(sliceId)} does not belong to stage ${JSON.stringify(stageId)} — no-write`,
      eventKind,
    );
  }
  return { stageId, sliceId };
}

/**
 * The closed keys of the real conflict tuple (`IntegrationConflictEvidence`).
 * The two mode members are not re-judged by the pure builder, so this family
 * checks them itself; the exact tuple/durable-fact equality stays the
 * builder's single judgement.
 */
const CONFLICT_TUPLE_KEYS: readonly string[] = [
  'stage',
  'slice',
  'execution_mode',
  'expected_worktree',
  'expected_head',
  'candidate_ref',
  'candidate_sha',
  'candidate_base_ref',
  'base_sha',
  'changed_files',
];

/** Closed keys of the typed failure object Brain copies from the apply result. */
const INTEGRATION_FAILURE_KEYS: readonly string[] = ['code', 'message', 'conflict', 'integration_conflict'];

/** A typed apply failure as it can be re-read from the failure result. */
interface NormalizedFailure {
  readonly code: string;
  readonly message: string;
  readonly conflict?: unknown;
}

/**
 * Read the ONE typed failure object. `conflict` is the typed error face
 * (`IntegrationError.conflict`); `integration_conflict` is the CLI outcome
 * face (`result.integration_conflict`) — the SAME real tuple under its two
 * published names, so either copy path is accepted and two DIFFERENT tuples in
 * one request are a typed no-write.
 */
function readIntegrationFailure(event: MesSemanticEvent, eventKind: string): NormalizedFailure {
  const raw = event.payload.integration_failure;
  if (!isRecord(raw)) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} requires integration_failure to be the typed failure object of a real integration apply (code / message [/ conflict]) — no-write`,
      eventKind,
    );
  }
  const unknown = Object.keys(raw).filter((key) => !INTEGRATION_FAILURE_KEYS.includes(key));
  if (unknown.length > 0) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} integration_failure carries unknown field(s) ${unknown
        .map((key) => JSON.stringify(key))
        .join(', ')} (closed set: ${INTEGRATION_FAILURE_KEYS.join(', ')}) — no-write`,
      eventKind,
    );
  }
  const code = raw.code;
  const message = raw.message;
  if (!isNonEmptyString(code)) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} requires integration_failure.code to be the typed INTEGRATION.* code of the real apply failure — no-write`,
      eventKind,
    );
  }
  if (!isNonEmptyString(message)) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} requires integration_failure.message to be the non-empty message of the real apply failure — no-write`,
      eventKind,
    );
  }
  if (
    raw.conflict !== undefined &&
    raw.integration_conflict !== undefined &&
    canonicalStringify(raw.conflict) !== canonicalStringify(raw.integration_conflict)
  ) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} integration_failure carries TWO different conflict tuples (conflict / integration_conflict) — a failure result has exactly one verified tuple, no-write`,
      eventKind,
    );
  }
  const conflict = raw.conflict ?? raw.integration_conflict;
  return { code, message, ...(conflict === undefined ? {} : { conflict }) };
}

/**
 * The code ↔ conflict-handback closure of the REAL `IntegrationError`: the
 * handback is present EXACTLY on a genuine three-way `INTEGRATION.CONFLICT`, so
 * a non-conflict refusal can never be re-recorded as conflict evidence and a
 * conflict without its re-readable tuple is never durable evidence. The two
 * mode members the pure builder does not re-judge are closed here: a
 * `MES_MAINTENANCE` tuple never authorizes a NORMAL MES finding, and a NORMAL
 * conflict is verified on the main worktree `'.'`.
 */
function validateConflictClaim(failure: NormalizedFailure, eventKind: string): void {
  const claimsConflict = failure.code === INTEGRATION_CONFLICT_CODE;
  if (!claimsConflict && failure.conflict !== undefined) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} carries a conflict tuple with the non-conflict code ${JSON.stringify(
        failure.code,
      )}: only a real three-way ${INTEGRATION_CONFLICT_CODE} produces that tuple, so a non-conflict refusal can never be recorded as conflict evidence — no-write`,
      eventKind,
    );
  }
  if (claimsConflict && failure.conflict === undefined) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} ${INTEGRATION_CONFLICT_CODE} requires the conflict tuple this call verified (stage / slice / expected_head / candidate_ref / candidate_sha / candidate_base_ref / base_sha / changed_files) — a conflict without its re-readable tuple cannot authorize the same-lane rebuild, no-write`,
      eventKind,
    );
  }
  if (!claimsConflict) return;
  if (!isRecord(failure.conflict)) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} conflict handback must be the closed tuple object of the real apply result — no-write`,
      eventKind,
    );
  }
  const unknown = Object.keys(failure.conflict).filter((key) => !CONFLICT_TUPLE_KEYS.includes(key));
  if (unknown.length > 0) {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} conflict handback carries unknown field(s) ${unknown
        .map((key) => JSON.stringify(key))
        .join(', ')} (closed tuple: ${CONFLICT_TUPLE_KEYS.join(', ')}) — no-write`,
      eventKind,
    );
  }
  const executionMode = failure.conflict.execution_mode;
  if (executionMode !== undefined && executionMode !== 'NORMAL') {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} conflict handback was produced under execution mode ${JSON.stringify(
        executionMode,
      )}: MES is written for NORMAL only, so a maintenance tuple never becomes this lane's finding — no-write`,
      eventKind,
    );
  }
  const expectedWorktree = failure.conflict.expected_worktree;
  if (expectedWorktree !== undefined && expectedWorktree !== '.') {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} conflict handback names expected_worktree ${JSON.stringify(
        expectedWorktree,
      )}; a NORMAL integration transaction verifies the conflict on the main worktree '.', so this tuple is not that transaction's — no-write`,
      eventKind,
    );
  }
}

/** One read-only Git recheck; any Git failure is a typed no-write. */
function readGitEvidence<T>(eventKind: string, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof IntegrationError) {
      materializeFail(
        'unreadable',
        `semantic event ${eventKind} Git recheck failed (${error.code}: ${error.message}) — no-write`,
        eventKind,
      );
    }
    throw error;
  }
}

/** Ancestor-or-equality over the existing read-only commit-evidence seam. */
function isAncestorOrEqual(eventKind: string, root: string, ancestor: string, commit: string): boolean {
  if (ancestor === commit) return true;
  const seen = new Set<string>([commit]);
  const queue: string[] = [commit];
  while (queue.length > 0) {
    const sha = queue.shift() as string;
    const evidence = readGitEvidence(eventKind, () => readCommitEvidence(root, sha));
    for (const parent of evidence.parents) {
      if (parent === ancestor) return true;
      if (!seen.has(parent)) {
        seen.add(parent);
        queue.push(parent);
      }
    }
  }
  return false;
}

/**
 * (dispatch Acceptance Criteria「expected_head/base_sha 与其来源不一致」) The two
 * commit ids of the conflict handback are the ONLY members the durable fact
 * cannot carry, so they are verified against the REAL Git history the failed
 * transaction read:
 *
 *   - `base_sha` IS the commit `candidate_base_ref` resolves to (the
 *     transaction passes it as `git merge-tree --merge-base`), so a base_sha
 *     that disagrees with the durable fact's base ref is not that transaction's;
 *   - `expected_head` must be a REAL commit, the candidate base must be its
 *     ancestor-or-equal (the transaction's BASE_NOT_ANCESTOR precondition), and
 *     it must sit on the NORMAL target's current history (a Stage HEAD only
 *     ever advances after a conflict, so an unrelated commit is forged).
 *
 * Both commit ids are therefore never accepted as bare well-formed SHA strings.
 */
function verifyConflictTupleHistory(
  eventKind: string,
  root: string,
  conflict: Record<string, unknown>,
  candidateBaseRef: unknown,
): void {
  const expectedHead = conflict.expected_head;
  const baseSha = conflict.base_sha;
  if (typeof expectedHead !== 'string' || !/^[a-f0-9]{40}$/.test(expectedHead)) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} conflict handback expected_head must be the full 40-char commit id the failed apply verified — no-write`,
      eventKind,
    );
  }
  if (typeof baseSha !== 'string' || !/^[a-f0-9]{40}$/.test(baseSha)) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} conflict handback base_sha must be the full 40-char merge-base commit id — no-write`,
      eventKind,
    );
  }
  if (typeof candidateBaseRef !== 'string' || candidateBaseRef.length === 0) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} durable candidate fact carries no candidate_base_ref to verify the conflict handback against — no-write`,
      eventKind,
    );
  }
  const baseEvidence = readGitEvidence(eventKind, () => readCommitEvidence(root, candidateBaseRef));
  if (baseEvidence.commit !== baseSha) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} conflict handback base_sha ${JSON.stringify(
        baseSha,
      )} is not the commit candidate_base_ref ${JSON.stringify(candidateBaseRef)} resolves to (${baseEvidence.commit}) — the tuple is not this transaction's, no-write`,
      eventKind,
    );
  }
  let expectedEvidence;
  try {
    expectedEvidence = readCommitEvidence(root, expectedHead);
  } catch (error) {
    if (error instanceof IntegrationError) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} conflict handback expected_head ${JSON.stringify(
          expectedHead,
        )} does not resolve to a real commit in this repository — a fabricated conflict HEAD is never durable evidence, no-write`,
        eventKind,
      );
    }
    throw error;
  }
  if (expectedEvidence.commit !== expectedHead) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} conflict handback expected_head ${JSON.stringify(
        expectedHead,
      )} does not resolve to exactly that commit — no-write`,
      eventKind,
    );
  }
  if (!isAncestorOrEqual(eventKind, root, baseSha, expectedHead)) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} conflict handback base_sha ${JSON.stringify(
        baseSha,
      )} is not an ancestor of the recorded conflict HEAD ${JSON.stringify(
        expectedHead,
      )} — a real three-way application requires that base, no-write`,
      eventKind,
    );
  }
  const liveHead = readGitEvidence(eventKind, () => readGitHead(root));
  if (liveHead !== expectedHead && !isAncestorOrEqual(eventKind, root, expectedHead, liveHead)) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} conflict handback expected_head ${JSON.stringify(
        expectedHead,
      )} is not on the NORMAL target's current history (HEAD ${JSON.stringify(
        liveHead,
      )}) — the recorded conflict HEAD was never this lane's target head, no-write`,
      eventKind,
    );
  }
}

/**
 * Resolve the CURRENT lane through the same three shared owners every Execute
 * family consumes: the open delivery cycle, its unique current accepted
 * generation, and that generation's unique current Work lineage tip.
 */
function resolveCurrentLane(
  event: MesSemanticEvent,
  eventKind: string,
  context: MesSemanticEventMaterializationContext,
): { readonly stageId: string; readonly sliceId: string; readonly workId: string } {
  const { stageId, sliceId } = lanePayloadScope(event, eventKind);
  const cycle = resolveCurrentOpenCycle(
    eventKind,
    context.current,
    openCycleDurabilityOfContext(context),
    INTEGRATION_FAILURE_TEXTS,
  );
  const generation = resolveCurrentAcceptedGeneration(
    eventKind,
    context.current,
    stageId,
    cycle,
    INTEGRATION_FAILURE_TEXTS,
  );
  const acceptedBinding = generation.plan_binding;
  if (acceptedBinding === undefined || acceptedBinding.binding_stage !== 'accepted') {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} accepted generation ${JSON.stringify(generation.fact_id)} carries no accepted binding — no-write`,
      eventKind,
    );
  }
  const workTip = resolveCurrentWorkTip(
    eventKind,
    context.current,
    stageId,
    sliceId,
    acceptedBinding as unknown as MesPlanBinding & { accepted_plan_ref: string; plan_digest: string },
    INTEGRATION_FAILURE_TEXTS,
  );
  const workId = workTip.work_id;
  if (!isNonEmptyString(workId)) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} current Work attempt ${JSON.stringify(workTip.fact_id)} carries no Work identity — no-write`,
      eventKind,
    );
  }
  return { stageId, sliceId, workId };
}

/**
 * The durable Git facts of `subkind` that belong to THIS lane attempt. ONE
 * predicate, exactly like the Git-lifecycle family's own lane selection: same
 * Work identity, same Stage AND Slice scope, no Task scope. A foreign or
 * Task-scoped fact can never stand in for the attempt's own Git result.
 */
function laneGitFactsOf(
  current: readonly MesFactEnvelope[],
  lane: { readonly stageId: string; readonly sliceId: string; readonly workId: string },
  subkind: 'candidate' | 'integration',
): MesFactEnvelope[] {
  return current.filter(
    (fact) =>
      fact.fact_kind === 'git' &&
      fact.git_subkind === subkind &&
      fact.work_id === lane.workId &&
      fact.scope?.stage_id === lane.stageId &&
      fact.scope?.slice_id === lane.sliceId &&
      fact.scope?.task_id === undefined,
  );
}

/**
 * The ONE mechanical integration-failure family handler.
 */
export const integrationFailureHandler: MesSemanticEventHandler = (
  event,
  context,
): MesSemanticEventMaterialization => {
  const eventKind = event.event_kind;
  const failure = readIntegrationFailure(event, eventKind);
  validateConflictClaim(failure, eventKind);
  const lane = resolveCurrentLane(event, eventKind, context);

  // The attempt's OWN durable Git fact is the source of the Finding — never a
  // caller-supplied envelope. A conflict finding binds the candidate the
  // failed apply consumed; a non-conflict failure of an attempt whose
  // integration is already durable binds that integration fact.
  const candidates = laneGitFactsOf(context.current, lane, 'candidate');
  if (candidates.length !== 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} requires exactly ONE durable candidate Git fact of the current Work attempt ${JSON.stringify(
        lane.workId,
      )} (found ${candidates.length}) — an integration failure Finding binds that attempt's own candidate, no-write`,
      eventKind,
    );
  }
  const integrations = laneGitFactsOf(context.current, lane, 'integration');
  if (integrations.length > 1) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} finds ${integrations.length} durable integration Git facts of the current Work attempt ${JSON.stringify(
        lane.workId,
      )} — the Finding source is ambiguous, no-write`,
      eventKind,
    );
  }
  if (failure.code === INTEGRATION_CONFLICT_CODE && integrations.length > 0) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} claims ${INTEGRATION_CONFLICT_CODE} but the current Work attempt ${JSON.stringify(
        lane.workId,
      )} already carries a durable integration Git fact ${JSON.stringify(
        String(integrations[0].fact_id),
      )}: a genuine conflict performs NO Git write (and no integration fact), so this tuple can never be that attempt's conflict — no-write`,
      eventKind,
    );
  }
  const source = integrations.length === 1 ? integrations[0] : candidates[0];

  // The two commit ids of the handback (expected_head / base_sha) have no
  // durable carrier on the candidate fact, so they are re-read against the
  // REAL Git history the failed transaction verified — a bare well-formed SHA
  // is never evidence. (The builder re-checks the fact-carried members.)
  if (failure.code === INTEGRATION_CONFLICT_CODE) {
    const root = context.root;
    if (!isNonEmptyString(root)) {
      materializeFail(
        'unreadable',
        `semantic event ${eventKind} requires the canonical project root to verify the conflict handback against the real Git history — no-write`,
        eventKind,
      );
    }
    verifyConflictTupleHistory(
      eventKind,
      root,
      failure.conflict as Record<string, unknown>,
      source.candidate_base_ref,
    );
  }

  // Deterministic, replay-stable IMMUTABLE Finding identity: the SAME semantic
  // source (this attempt + this typed failure code) reconstructs the SAME
  // fact; a byte-identical replay collapses in the transaction, and a
  // successor attempt (a second real conflict) derives its own identity
  // through the SAME attempt-scope derivation the Git facts use.
  const attemptScope = attemptScopeOfWorkId(lane.workId);
  const codeSuffix = failure.code.startsWith(INTEGRATION_CODE_PREFIX)
    ? failure.code.slice(INTEGRATION_CODE_PREFIX.length).toLowerCase()
    : failure.code.toLowerCase();
  const factId = `mes:fact:finding:${lane.stageId}:${lane.sliceId}:integration-${codeSuffix}${
    attemptScope === undefined ? '' : `:${attemptScope}`
  }`;

  // Assemble the EXISTING finding fact through the ONE pure builder: it
  // re-validates the closed INTEGRATION.* code, re-checks the conflict tuple
  // against the durable fact (stage / slice / candidate ref/SHA / base ref /
  // changed files / expected_head / base_sha) and writes the re-readable
  // evidence (`candidate_ref:` / `candidate_base_ref:` / `commit_sha:` /
  // `expected_head:` / `base_sha:` / `changed_file:*`).
  let finding: MesFactEnvelope;
  try {
    finding = buildIntegrationFailureFinding({
      ...(integrations.length === 1 ? { integration_fact: source } : { candidate_fact: source }),
      error: failure,
      fact_id: factId,
    });
  } catch (error) {
    if (error instanceof IntegrationStateError) {
      materializeFail(
        error.code === 'RESULT_INVALID' ? 'invalid-field' : 'binding-mismatch',
        `semantic event ${eventKind} ${error.message}`,
        eventKind,
      );
    }
    throw error;
  }
  return { facts: [finding] };
};

/**
 * The `integration_failure` payload VALUE declaration (contracts §1.1 嵌套闭集
 * 条款 ①): the typed failure object with its two published conflict names. The
 * handler picks these keys and the shape query renders the names /
 * requiredness from the SAME object.
 */
export const INTEGRATION_FAILURE_DECLARATION: readonly MesSemanticEventNestedFieldDeclaration[] = [
  { name: 'code', presence: 'required', kind: { kind: 'string' } },
  { name: 'message', presence: 'required', kind: { kind: 'string' } },
  {
    // The conflict handback VALUE (an object); its closed members follow, the
    // SAME name-only nested convention the binding layer uses for `subject`.
    name: 'conflict',
    presence: 'conditional',
    kind: { kind: 'string' },
    aliases: ['integration_conflict'],
    members: [
      { name: 'stage', presence: 'required', kind: { kind: 'string' } },
      { name: 'slice', presence: 'required', kind: { kind: 'string' } },
      {
        name: 'execution_mode',
        presence: 'optional',
        kind: { kind: 'enum', values: ['NORMAL', 'MES_MAINTENANCE'] },
      },
      { name: 'expected_worktree', presence: 'optional', kind: { kind: 'string' } },
      { name: 'expected_head', presence: 'required', kind: { kind: 'string' } },
      { name: 'candidate_ref', presence: 'required', kind: { kind: 'string' } },
      { name: 'candidate_sha', presence: 'required', kind: { kind: 'string' } },
      { name: 'candidate_base_ref', presence: 'required', kind: { kind: 'string' } },
      { name: 'base_sha', presence: 'required', kind: { kind: 'string' } },
      { name: 'changed_files', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    ],
    members_form: 'object',
  },
];

/** The owner layer note the shape query renders verbatim. */
export const INTEGRATION_FAILURE_LAYER_NOTE =
  'integration_failure 是真实 integration apply 的 typed 失败结果：code / message 必填；conflict（CLI 面同义字段 integration_conflict）仅在 INTEGRATION.CONFLICT 时携带，且必须原样是本次调用核对过的元组，handler 将其与当前 Work attempt 的 durable candidate Git fact 逐项核对后经既有 buildIntegrationFailureFinding 生成 finding 证据。';

/**
 * The ONE mechanical catalog entry of the integration-failure family.
 */
export const INTEGRATION_FAILURE_ENTRY: MesSemanticEventCatalogEntry = {
  event_kind: INTEGRATION_FAILURE_EVENT_KIND,
  caller_fields: ['stage_id', 'slice_id', 'integration_failure'],
  required_caller_fields: ['stage_id', 'slice_id', 'integration_failure'],
  runtime_derived_fields: [
    'fact_id',
    'work_id',
    'scope',
    'plan_binding',
    'git_basis',
    'authority_refs',
    'verifier_verdict',
    'claimed_route_code',
    'finding_evidence_refs',
  ],
  durable_outputs: [{ fact_kind: 'finding', mutability: 'immutable' }],
  reused_oracles: [
    'buildIntegrationFailureFinding',
    'resolveCurrentOpenCycle',
    'resolveCurrentAcceptedGeneration',
    'resolveCurrentWorkTip',
    'attemptScopeOfWorkId',
  ],
  forbidden_caller_fields: [
    'fact_id',
    'work_id',
    'scope',
    'plan_binding',
    'git_basis',
    'authority_refs',
    'candidate_ref',
    'candidate_fact',
    'integration_fact',
    'finding',
    'finding_evidence_refs',
    'verifier_verdict',
    'claimed_route_code',
    'facts',
    'fact_ids',
    'mes_fact_envelopes',
    'route',
    'next_action',
  ],
  failure_codes: ['invalid-field', 'binding-mismatch', 'conflict', 'invalid-derived-fact', 'unreadable'],
  replay_identity: ['stage_id', 'slice_id', 'integration_failure'],
  canonicalization: [
    "fact_id = mes:fact:finding:<stage>:<slice>:integration-<code suffix>[:<attempt scope>] (deterministic; the attempt scope is derived from the current Work identity, legacy plain Work ids keep the plain id)",
    'the source Git fact (candidate, or the already-recorded integration) is RESOLVED from the current Work lineage tip, never caller-supplied',
    'the conflict tuple is compared field-for-field against that durable fact by the pure builder (forged / drifted tuples write nothing)',
    'finding_evidence_refs carries the re-readable tuple (candidate_ref / candidate_base_ref / commit_sha / expected_head / base_sha / changed_file:*)',
    "verifier_verdict = 'BLOCKED' and claimed_route_code = 'RUNTIME_BLOCKER' are evidence for Brain arbitration, never an automatic route",
  ],
  payload_field_declarations: [
    {
      field: 'integration_failure',
      nested: INTEGRATION_FAILURE_DECLARATION,
      layer_notes: [INTEGRATION_FAILURE_LAYER_NOTE],
    },
  ],
};
