/**
 * @proofloop/runtime — the WOL cross-owner coordination shell
 * (`tech-spec/contracts.md#/entities/wol-coordination-contract`; PRD FR-004
 * target semantics; `.agents/contracts/brain/automation/runtime.md#/entities/public-mechanical-cli`
 * target registration + `.agents/contracts/brain/automation/rotation.md#/entities/mes-transition-operation`).
 *
 * What this module owns
 * --------------------
 *  1. the CLOSED operation set of the WOL shell — exactly `cleanup` and
 *     `stage-rotation`, declared here as the ONE program constant. There is no
 *     third operation, no generic dispatcher, no operation-registration
 *     extension point, no queue, no ACK generator and no automatic retry;
 *  2. the pre-read typed refusals of ONE call: an unknown operation, a
 *     cross-operation load and — on EVERY layer the request actually carries —
 *     the collect-all naming of unknown fields together with that layer's
 *     closed set. All of them fail closed BEFORE any state read and write
 *     nothing;
 *  3. the ONE field whose value the operation alone decides (`event_kind` of the
 *     `execute.git_cleanup` semantic event, contracts §1.2): a request that
 *     omits it is completed from the operation, an explicit value that agrees is
 *     legal as-is and an explicit value that disagrees stays the named
 *     cross-operation refusal — deriving never narrows the closed request set;
 *  4. the two-phase timing and the two-column outcome `{operation, runtime,
 *     mes}`: the Runtime half runs first WITHOUT the MES lock, the MES half runs
 *     second through the EXISTING owner. A Runtime rejection means the MES half
 *     was NOT attempted; a MES rejection never rolls the Runtime action back.
 *
 * What this module deliberately does NOT own
 * ------------------------------------------
 *  - the per-operation request schema: both operations forward the EXISTING
 *    owner closed sets VERBATIM — `cleanup` is the `execute.git_cleanup`
 *    semantic event (`MES_SEMANTIC_EVENT_KEYS` / the catalog entry's caller
 *    fields / `MES_SEMANTIC_EVENT_BINDING_KEYS`), `stage-rotation` is the
 *    controlled archive request (`STAGE_ARCHIVE_REQUEST_KEYS` /
 *    `STAGE_ARCHIVE_EXACT_REF_FIELDS`) consumed by the working-set exit;
 *  - the semantics of either half: the worktree mechanical owner removes the
 *    canonical lane worktree, the archive owner performs the controlled
 *    archive, the ONE materializer/transaction layer writes the cleanup fact
 *    and the working-set exit rotates the active face. The §4.5 cleanup
 *    readability gate and the §2.6.2 terminal write precondition stay where
 *    their owners already put them — the shell NEVER substitutes its own
 *    precheck for a gate (a Runtime success never exempts the MES half);
 *  - any durable state: this shell owns zero fact kind, zero MES schema field,
 *    zero durable pointer and zero store. It never reads the Project Stage Map,
 *    never emits a route / next action and never infers a flow state from
 *    `operation`;
 *  - caller identity: the request schema carries NO caller / role / agent /
 *    actor field. "Only Brain calls WOL" is a DISPATCH discipline of the Brain
 *    workflow, not a mechanical identity gate — this project authenticates no
 *    caller anywhere, and a request carrying such a field is a typed
 *    unknown-field refusal, never a credential check.
 */
import { createMesSemanticEventMaterializer, MesMaterializationError } from './mes/materialize';
import type { MesSemanticEvent } from './mes/semantic-event';
import { MES_SEMANTIC_EVENT_BINDING_KEYS, MES_SEMANTIC_EVENT_KEYS } from './mes/semantic-event';
import { GIT_CLEANUP_ENTRY, GIT_CLEANUP_EVENT_KIND } from './mes/semantic-event-git';
import { mesAdvanceFailureCode } from './mes/mes-advance';
import { runStageEvictRuntimeHalf, type StageEvictRuntimeOutcome } from './mes/mes-advance-stage-evict';
import { runWorkingSetExit, type WorkingSetExitOutcome, type WorkingSetExitRequest } from './mes/mes-working-set-exit';
import {
  STAGE_ARCHIVE_EXACT_REF_FIELDS,
  STAGE_ARCHIVE_REQUEST_KEYS,
  StageArchiveError,
  type StageArchiveRequest,
} from './stage-archive';
import { StageOperationAuthorizationError } from './stage-operation-authorization';
import { GitWorktreeError, removeGitWorktreeIdempotent } from './git-worktree';

/**
 * THE closed WOL operation set (machine-declared by the `wol_operations` line
 * of the framework machine block; exactly two members, closed). A third
 * operation is a programming error, never a runtime fallback.
 */
export const WOL_OPERATIONS = ['cleanup', 'stage-rotation'] as const;

export type WolOperation = (typeof WOL_OPERATIONS)[number];

/** Closed outcome fields of ONE call (`{operation, runtime, mes}`). */
export const WOL_OUTCOME_FIELDS = ['operation', 'runtime', 'mes'] as const;

/**
 * Closed per-operation request-root closed sets, derived from the existing
 * owner declarations (never a second field list): `cleanup` is the
 * `execute.git_cleanup` semantic event, `stage-rotation` is the controlled
 * archive request. The CLI closed-request parser registers exactly these sets
 * for `wol cleanup` / `wol stage-rotation`.
 */
export const WOL_REQUEST_KEYS_BY_OPERATION: Readonly<Record<WolOperation, readonly string[]>> = {
  cleanup: MES_SEMANTIC_EVENT_KEYS,
  'stage-rotation': STAGE_ARCHIVE_REQUEST_KEYS,
};

/** The NESTED closed key sets the two operations forward (owner declarations). */
export const WOL_NESTED_KEYS_BY_OPERATION: Readonly<Record<WolOperation, readonly (readonly string[])[]>> = {
  // `cleanup`: the semantic-event binding layer and the cleanup family payload.
  cleanup: [MES_SEMANTIC_EVENT_BINDING_KEYS, GIT_CLEANUP_ENTRY.caller_fields],
  // `stage-rotation`: every request-carried exact authorization artifact.
  'stage-rotation': [STAGE_ARCHIVE_EXACT_REF_FIELDS],
};

/**
 * The ONE request field whose value the operation alone decides
 * (`tech-spec/contracts.md#/entities/wol-coordination-contract` §1.2:
 * "值由 operation 唯一决定"): `cleanup` IS the `execute.git_cleanup` semantic
 * event, so a request that omits `event_kind` is completed here with the value
 * this map fixes, an explicit agreeing value stays legal as-is (the closed
 * request set is NOT narrowed), and an explicit disagreeing value stays the
 * named cross-operation refusal. `stage-rotation` forwards no semantic event,
 * hence no entry — its two events can never leak into one another.
 */
const WOL_DERIVED_EVENT_KIND_BY_OPERATION: Readonly<Partial<Record<WolOperation, string>>> = {
  cleanup: GIT_CLEANUP_EVENT_KIND,
};

/**
 * The semantic event kind ONE WOL operation alone decides (§1.2), read from the
 * owner map above — the value a caller's `event_kind` must carry. An operation
 * that forwards no semantic event (`stage-rotation`) answers `undefined`; an
 * unknown operation never answers a value.
 */
export function deriveWolEventKind(operation: string): string | undefined {
  if (!(WOL_OPERATIONS as readonly string[]).includes(operation)) return undefined;
  return WOL_DERIVED_EVENT_KIND_BY_OPERATION[operation as WolOperation];
}

/**
 * Closed per-column states — the vocabulary
 * `tech-spec/contracts.md#/entities/wol-coordination-contract` §1.2 declares for
 * each column (`none` / `success` / `rejected` / `not-attempted`); it is the
 * retired `mes advance` result vocabulary: that operation no longer reports it,
 * and the current reporter is this module's two-column WOL outcome
 * (`WolColumn` / `WolOutcome`).
 */
export type WolColumnState = 'none' | 'success' | 'rejected' | 'not-attempted';

export interface WolNoneColumn {
  readonly state: 'none';
}

export interface WolSuccessColumn {
  readonly state: 'success';
  /** The forwarded semantic event kind (cleanup only). */
  readonly event_kind?: string;
  readonly result: unknown;
}

export interface WolRejectedColumn {
  readonly state: 'rejected';
  readonly code: string;
  readonly message: string;
  /** The forwarded semantic event kind (cleanup only). */
  readonly event_kind?: string;
}

export interface WolNotAttemptedColumn {
  readonly state: 'not-attempted';
  readonly reason: 'runtime-not-succeeded';
}

export type WolColumn = WolNoneColumn | WolSuccessColumn | WolRejectedColumn | WolNotAttemptedColumn;

/** The two-column outcome of ONE WOL call. */
export interface WolOutcome {
  readonly operation: WolOperation;
  readonly runtime: WolColumn;
  readonly mes: WolColumn;
}

/** Caller-supplied WOL input after the CLI closed-schema pass. */
export interface WolInput {
  readonly operation: string;
  readonly request: Record<string, unknown>;
}

/** Closed pre-read refusal codes of the WOL shell. */
export type WolErrorCode = 'operation-unknown' | 'request-invalid';

/** Bounded typed pre-read refusal (mapped to `WOL.*` by the CLI). */
export class WolError extends Error {
  public readonly code: WolErrorCode;

  constructor(code: WolErrorCode, message: string) {
    super(message);
    this.name = 'WolError';
    this.code = code;
  }
}

function wolFail(code: WolErrorCode, message: string): never {
  throw new WolError(code, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Closed-operation membership without a second list. */
export function isWolOperation(value: string): value is WolOperation {
  return (WOL_OPERATIONS as readonly string[]).includes(value);
}

/**
 * collect-all unknown-field refusal of ONE layer: every unknown field is named
 * once and the layer's own closed set is attached (contracts §1.1 shape).
 */
function refuseUnknownFields(layer: string, declared: readonly string[], closed: readonly string[]): void {
  const unknown = declared.filter((name) => !closed.includes(name));
  if (unknown.length === 0) return;
  wolFail(
    'request-invalid',
    `unknown field(s) in the ${layer} layer: ${unknown.join(', ')} (closed ${layer} set: ${closed.join(', ')}) — typed no-write before any state read`,
  );
}

/** The exact-ref layers of one request value (each entry is one closed artifact). */
function refuseExactRefFields(layer: string, value: unknown): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    wolFail('request-invalid', `${layer} must be a closed ${STAGE_ARCHIVE_EXACT_REF_FIELDS.join('/')} object`);
  }
  refuseUnknownFields(layer, Object.keys(value), STAGE_ARCHIVE_EXACT_REF_FIELDS);
}


/**
 * (S94-E-T01 / PO-S94-E-01, round-3 CV) `skipFields`: request fields the
 * CALLER's request-root layer already refused. Such a field has exactly ONE
 * owner (that layer), so the shell's own closed layers neither require it nor
 * judge it again. Omitted by both halves and by the call path (the pre-patch
 * first-fail behaviour is unchanged).
 */
export interface WolValidationOptions {
  readonly skipFields?: ReadonlySet<string>;
}
/**
 * Pre-read validation of ONE `cleanup` request: the semantic-event root, the
 * binding layer and the cleanup family payload layer. `event_kind` is never
 * required of the caller — the operation decides its value (§1.2), so it is
 * completed here; an explicit value that disagrees is the cross-operation load,
 * refused as before. The returned request is the ONE request both halves consume,
 * so an omitted and an explicit agreeing value forward the same event.
 */
function validateCleanupRequest(
  request: Record<string, unknown>,
  options: WolValidationOptions = {},
): Record<string, unknown> {
  const root = WOL_REQUEST_KEYS_BY_OPERATION.cleanup;
  const derivedEventKind = WOL_DERIVED_EVENT_KIND_BY_OPERATION.cleanup as string;
  const skip = options.skipFields ?? new Set<string>();
  // (S94-E-T01 / PO-S94-E-01, round-3 CV) A root-refused field is not re-judged
  // here (one owner per field): it is dropped from this layer's own view, so the
  // shell neither requires it nor judges its value twice.
  refuseUnknownFields('request-root', Object.keys(request).filter((key) => !skip.has(key)), root);
  // The caller-supplied required fields: the closed root minus the derived one.
  for (const name of root.filter((entry) => entry !== 'event_kind')) {
    if (request[name] === undefined && !skip.has(name)) {
      wolFail(
        'request-invalid',
        `wol cleanup requires the closed request field "${name}" (closed request-root set: ${root.join(', ')}) — typed no-write before any state read`,
      );
    }
  }
  if (!skip.has('event_kind') && request.event_kind !== undefined && request.event_kind !== derivedEventKind) {
    wolFail(
      'request-invalid',
      `wol cleanup derives the semantic event ${JSON.stringify(derivedEventKind)}, but the request declares ${JSON.stringify(
        request.event_kind,
      )} — cross-operation load is a typed no-write`,
    );
  }
  const binding = request.binding;
  if (!skip.has('binding')) {
    if (!isRecord(binding)) {
      wolFail('request-invalid', `wol cleanup "binding" must be a closed object (binding closed set: ${MES_SEMANTIC_EVENT_BINDING_KEYS.join(', ')})`);
    }
    refuseUnknownFields('binding', Object.keys(binding), MES_SEMANTIC_EVENT_BINDING_KEYS);
  }
  const payload = request.payload;
  if (!skip.has('payload')) {
    if (!isRecord(payload)) {
      wolFail(
        'request-invalid',
        `wol cleanup "payload" must be a closed object (payload closed set: ${GIT_CLEANUP_ENTRY.caller_fields.join(', ')})`,
      );
    }
    refuseUnknownFields('payload', Object.keys(payload), GIT_CLEANUP_ENTRY.caller_fields);
  }
  // The single event kind of this operation, completed when the caller omits it:
  // both halves then consume ONE request, so omitted == explicit agreeing value.
  return { ...request, event_kind: derivedEventKind };
}

/**
 * Pre-read validation of ONE `stage-rotation` request: the archive owner's
 * request root plus every request-carried exact authorization artifact (the
 * §2.6.1 nested layer). Value-level shape stays with the archive / exit
 * validators (the single owners).
 */
function validateStageRotationRequest(
  request: Record<string, unknown>,
  options: WolValidationOptions = {},
): void {
  const root = WOL_REQUEST_KEYS_BY_OPERATION['stage-rotation'];
  const skip = options.skipFields ?? new Set<string>();
  // A root-refused field is dropped from this layer's own view (one owner per
  // field): neither its unknown-key check nor its value shape is judged again.
  refuseUnknownFields('request-root', Object.keys(request).filter((key) => !skip.has(key)), root);
  if (!skip.has('execution_authorization')) {
    refuseExactRefFields('execution_authorization', request.execution_authorization);
  }
  if (!skip.has('opening')) {
    refuseExactRefFields('opening', request.opening);
  }
  const reviewRefs = request.accepted_review_refs;
  if (reviewRefs !== undefined && !skip.has('accepted_review_refs')) {
    if (!Array.isArray(reviewRefs)) {
      wolFail('request-invalid', 'accepted_review_refs must be an array of closed exact refs');
    }
    for (const [index, entry] of reviewRefs.entries()) {
      refuseExactRefFields(`accepted_review_refs[${index}]`, entry);
    }
  }
}

/**
 * Pre-read dispatch: the operation's own closed layers, then nothing else. The
 * returned request is what both halves forward (the derived field included);
 * `stage-rotation` forwards its request unchanged.
 */
function validateWolRequest(
  operation: WolOperation,
  request: Record<string, unknown>,
  options: WolValidationOptions = {},
): Record<string, unknown> {
  if (operation === 'cleanup') return validateCleanupRequest(request, options);
  validateStageRotationRequest(request, options);
  return request;
}

/**
 * (S94-E-T01 / PO-S94-E-01; contracts §1.1「同一对象报全」) The WOL shell's
 * OWN pre-read request layers as a finding list: the SAME validator the call
 * runs (`validateWolRequest`), whose sequential closed-layer rules keep their
 * own order — its first refusal is the call's pre-patch refusal. The shell
 * forwards its operations' owner closed sets verbatim, so no second rule is
 * introduced here.
 */
export function collectWolRequestShapeFindings(
  operation: WolOperation,
  request: Record<string, unknown>,
  options: WolValidationOptions = {},
): readonly { readonly code: WolErrorCode; readonly message: string }[] {
  try {
    validateWolRequest(operation, request, options);
    return [];
  } catch (error) {
    if (error instanceof WolError) return [{ code: error.code, message: error.message }];
    throw error;
  }
}

/**
 * Runtime half of `cleanup`: the EXISTING worktree mechanical owner removes the
 * canonical Slice-lane worktree. The target is DERIVED from the lane identity
 * the MES half consumes (`payload.stage_id` / `payload.slice_id`) — never a
 * request field — and the owner's own idempotent form answers `already-absent`
 * for a target that is really not registered. A worktree state that cannot be
 * read stays the owner's typed refusal; it is NEVER treated as absent.
 */
function runCleanupRuntimeHalf(root: string, request: Record<string, unknown>): WolColumn {
  const payload = request.payload as Record<string, unknown>;
  try {
    const outcome = removeGitWorktreeIdempotent(root, {
      stage: payload.stage_id as string,
      slice: payload.slice_id as string,
    });
    return { state: 'success', result: outcome };
  } catch (error) {
    if (error instanceof GitWorktreeError) {
      return { state: 'rejected', code: error.code, message: error.message };
    }
    return { state: 'rejected', code: 'WORKTREE.REMOVE_FAILED', message: errorMessage(error) };
  }
}

/** Runtime half of `stage-rotation`: the EXISTING controlled archive owner. */
function runRotationRuntimeHalf(root: string, request: Record<string, unknown>): WolColumn {
  let outcome: StageEvictRuntimeOutcome;
  try {
    outcome = runStageEvictRuntimeHalf(root, { ...request } as unknown as StageArchiveRequest);
  } catch (error) {
    return { state: 'rejected', code: 'STAGE_EVICT.RUNTIME_FAILURE', message: errorMessage(error) };
  }
  if (outcome.state === 'success') return { state: 'success', result: outcome };
  return { state: 'rejected', code: outcome.code, message: outcome.message };
}

/**
 * MES half of `cleanup`: the EXISTING `execute.git_cleanup` semantic event
 * through the ONE materializer / transaction layer. The §4.5 readability gate
 * is consumed by that owner — this shell never pre-checks it, and a successful
 * Runtime removal never exempts it.
 */
function runCleanupMesHalf(root: string, request: Record<string, unknown>): WolColumn {
  const eventKind = GIT_CLEANUP_EVENT_KIND;
  try {
    const event = { ...request } as unknown as MesSemanticEvent;
    const result = createMesSemanticEventMaterializer(root).materialize(event);
    return { state: 'success', event_kind: eventKind, result };
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      return {
        state: 'rejected',
        code: mesAdvanceFailureCode(error.code),
        message: error.message,
        event_kind: eventKind,
      };
    }
    return { state: 'rejected', code: 'MES.RUNTIME_FAILURE', message: errorMessage(error), event_kind: eventKind };
  }
}

/** MES half of `stage-rotation`: the EXISTING working-set exit transaction. */
function runRotationMesHalf(root: string, request: Record<string, unknown>): WolColumn {
  let outcome: WorkingSetExitOutcome;
  try {
    outcome = runWorkingSetExit(root, { ...request } as unknown as WorkingSetExitRequest);
  } catch (error) {
    if (error instanceof StageArchiveError || error instanceof StageOperationAuthorizationError) {
      return { state: 'rejected', code: error.code, message: error.message };
    }
    return { state: 'rejected', code: 'MES.RUNTIME_FAILURE', message: errorMessage(error) };
  }
  if (outcome.state === 'rejected') return { state: 'rejected', code: outcome.code, message: outcome.message };
  return { state: 'success', result: outcome };
}

/**
 * Run ONE WOL call: closed-operation check → pre-read layer refusals → Runtime
 * half (no MES lock) → MES half (existing owner). Never retries the Runtime
 * half, never rolls back across the boundary, never synthesises a mixed state.
 */
export function runWol(root: string, input: WolInput): WolOutcome {
  const operation = input.operation;
  if (typeof operation !== 'string' || !isWolOperation(operation)) {
    wolFail(
      'operation-unknown',
      `wol operation ${JSON.stringify(operation)} is not in the closed operation set (${WOL_OPERATIONS.join(', ')}) — no state was read`,
    );
  }
  const request = input.request;
  if (!isRecord(request)) {
    wolFail('request-invalid', `wol ${operation} requires a closed "request" object`);
  }
  // The ONE request both halves forward: the operation's own closed layers were
  // accepted and its derived field is completed (never a second, re-shaped copy).
  const forwarded = validateWolRequest(operation, request);

  const runtime = operation === 'cleanup'
    ? runCleanupRuntimeHalf(root, forwarded)
    : runRotationRuntimeHalf(root, forwarded);
  if (runtime.state === 'rejected') {
    return {
      operation,
      runtime,
      mes: { state: 'not-attempted', reason: 'runtime-not-succeeded' },
    };
  }
  const mes = operation === 'cleanup'
    ? runCleanupMesHalf(root, forwarded)
    : runRotationMesHalf(root, forwarded);
  return { operation, runtime, mes };
}
