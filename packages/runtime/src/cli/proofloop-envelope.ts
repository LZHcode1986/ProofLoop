/**
 * @proofloop/runtime — agent-facing closed mechanical envelope entry
 * (S15-E-T01 / PO-S15-E-01/02).
 *
 * This is the ONLY agent-facing envelope entry: given a closed kind, a closed
 * operation (`construct` | `validate`) and an input, it executes the family
 * schema module's same-source construct/validate pair through the registry.
 *
 * Contract (PO-S15-E-01/02; E2E-33):
 *   - the entry exposes EXACTLY the closed message kind set (ENVELOPE_KINDS,
 *     item-by-item equal to the registry keys and to the framework
 *     `public-mechanical-cli` machine declaration `envelope_entry_kinds`);
 *   - unknown kind / unknown field → typed fail closed with the existing §7
 *     code RESULT_INVALID (EnvelopeValidationError, structured {path, message}
 *     field errors) BEFORE any family call; no fallback, no guess;
 *   - construct output always passes validate of the same kind through the
 *     SAME entry (round-trip) and binding fields are preserved byte for byte
 *     (the family construct returns the input untouched — PO-S15-E-02);
 *   - no-write / no-route / no-dispatch: this module imports ONLY the pure
 *     registry + the mechanism error/type surface — no filesystem, no Git,
 *     no MES writer, no transport, no dispatcher — so it structurally cannot
 *     write MES/Git/files, route or dispatch (S15 Stage default discipline;
 *     STATIC-11 / STATIC-37 owner layering).
 *
 * The registry (envelope/registry.ts) is the unique closed kind → family
 * schema module mapping; this entry only executes it.
 */
import {
  ENVELOPE_REGISTRY,
  ENVELOPE_KINDS,
  isEnvelopeKind,
} from '../envelope/registry';
import type { EnvelopeKind } from '../envelope/registry';
import { EnvelopeValidationError } from '../envelope/mechanism';
import type { EnvelopePayload } from '../envelope/mechanism';
import {
  errorEnvelope,
  okEnvelope,
  type CliCommand,
  type CliEnvelope,
  type CliRequestInput,
} from './proofloop-common';

// ---------------------------------------------------------------------------
// Closed entry operations (machine-declared `envelope_entry_operations`).
// ---------------------------------------------------------------------------

export const ENVELOPE_ENTRY_OPERATIONS = ['construct', 'validate'] as const;
export type EnvelopeEntryOperation = (typeof ENVELOPE_ENTRY_OPERATIONS)[number];

// ---------------------------------------------------------------------------
// The closed mechanical entry (construct | validate, no write/route/dispatch).
// ---------------------------------------------------------------------------

/**
 * Execute one closed envelope operation for one closed kind through the
 * registry's family schema module.
 *
 * @param operation closed entry operation: 'construct' | 'validate'
 * @param kind      closed message kind (ENVELOPE_KINDS)
 * @param input     the send content (construct) or received content (validate)
 * @returns the envelope (construct returns the input untouched on success;
 *          validate returns the validated envelope)
 * @throws {EnvelopeValidationError} RESULT_INVALID on unknown kind, unknown
 *         operation, or any family-level closed-set violation (unknown field
 *         / missing required / non-closed value) — no write, no route, no
 *         dispatch.
 */
export function envelopeEntry(
  operation: unknown,
  kind: unknown,
  input: unknown,
): EnvelopePayload {
  if (!isEnvelopeKind(kind)) {
    throw new EnvelopeValidationError(
      'RESULT_INVALID',
      `unknown envelope kind ${JSON.stringify(kind)}; closed kind set: ${ENVELOPE_KINDS.join(', ')}`,
      [{ path: 'envelope.kind', message: `Unknown envelope kind ${JSON.stringify(kind)}` }],
    );
  }
  const entry = ENVELOPE_REGISTRY[kind as EnvelopeKind];
  if (operation === 'construct') {
    return entry.construct(input);
  }
  if (operation === 'validate') {
    return entry.validate(input);
  }
  throw new EnvelopeValidationError(
    'RESULT_INVALID',
    `unknown envelope entry operation ${JSON.stringify(operation)}; closed operations: ${ENVELOPE_ENTRY_OPERATIONS.join(', ')}`,
    [{ path: 'envelope.operation', message: `Unknown envelope entry operation ${JSON.stringify(operation)}` }],
  );
}

// ---------------------------------------------------------------------------
// Closed kind set + guard re-exposed at the entry (the agent-facing surface).
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// CLI domain adapter (S15-E-T01; PO-S15-E-01) — `proofloop envelope
// construct|validate`: delegates to the closed registry entry and emits ONE
// canonical CLI envelope per path (ok | typed fail-closed), never writes
// MES/Git/files, never routes, never dispatches.
// ---------------------------------------------------------------------------

function envelopeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Closed §7 typed codes the family validators carry on their own errors
 * (`code` / `outcome` field; existing closed set — fail-closed-mechanical-rules
 * + the retained Work Packet / Task Result / kernel schema seams). Any of
 * these is preserved verbatim by the adapter; binding-class codes are never
 * downgraded to RESULT_INVALID.
 */
/** True for the house validation-error shape ({path,message}[] `fieldErrors`). */
function isValidationErrorShape(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    Array.isArray((error as { fieldErrors?: unknown }).fieldErrors)
  );
}

/**
 * Map a registry/entry failure onto the canonical CLI failure envelope:
 *  - `EnvelopeValidationError` (the closed entry + mechanism surface) already
 *    carries its own §7 code (RESULT_INVALID | RESULT_BINDING_MISMATCH) —
 *    preserved verbatim;
 *  - family / kernel validation failures (the house {path,message}[]
 *    `fieldErrors` shape — WorkPacketValidationError /
 *    TaskResultValidationError / kernel SchemaValidationError) are
 *    PAYLOAD/SCHEMA violations: unknown field, missing required, enum and
 *    forbidden violations all fail closed with RESULT_INVALID per
 *    public-mechanical-cli (unknown field → RESULT_INVALID, §7), regardless
 *    of the code the family internally carried — RUNTIME.SCHEMA_MISMATCH is
 *    a CLI request-layer code, never an envelope payload-violation code;
 *  - a family error that carries the canonical §7 code RESULT_INVALID
 *    directly (no {path,message}[] fieldErrors — e.g. TaskResultAckError from
 *    the acceptance-barrier builder) also maps to RESULT_INVALID: the carried
 *    §7 code is preserved, never collapsed into RUNTIME.FAILURE;
 *  - binding-class errors (code RESULT_BINDING_MISMATCH) keep that stronger
 *    code — never downgraded to RESULT_INVALID;
 *  - non-validation errors (real runtime faults; no validation shape, no
 *    binding code) stay RUNTIME.FAILURE — never masked as RESULT_INVALID.
 */
function envelopeFailure(command: CliCommand, error: unknown): CliEnvelope {
  if (error instanceof EnvelopeValidationError) {
    return errorEnvelope(command, error.code, envelopeErrorMessage(error));
  }
  const record =
    typeof error === 'object' && error !== null ? (error as { code?: unknown; outcome?: unknown }) : null;
  const code =
    record === null
      ? null
      : typeof record.code === 'string'
        ? record.code
        : typeof record.outcome === 'string'
          ? record.outcome
          : null;
  if (code === 'RESULT_BINDING_MISMATCH') {
    return errorEnvelope(command, 'RESULT_BINDING_MISMATCH', envelopeErrorMessage(error));
  }
  if (code === 'RESULT_INVALID' || isValidationErrorShape(error)) {
    return errorEnvelope(command, 'RESULT_INVALID', envelopeErrorMessage(error));
  }
  return errorEnvelope(command, 'RUNTIME.FAILURE', envelopeErrorMessage(error));
}

/**
 * Run one closed `envelope` CLI operation (`construct` | `validate`) and
 * return the canonical CLI envelope. The request is the closed shape
 * `{ kind: <closed message kind>, payload: <envelope content> }`; `root` is
 * accepted for dispatcher uniformity but never touched (the envelope entry
 * is no-write by construction). Unknown operation / unknown kind / unknown
 * or malformed request fields fail closed typed with the existing CLI
 * envelope + exit semantics; nothing is ever written, routed or dispatched.
 *
 * `options.wire` (S43-B-T01 / PO-S43-B-01) only changes what the DISPATCHER
 * prints on success (the bare packet instead of the canonical CLI envelope).
 * It does not change any judgment: the constructed body is re-checked through
 * the SAME entry's `validate` of the SAME kind before it may be emitted, so a
 * wire body is accepted by construction, and a failure is still the original
 * typed rejection.
 */
export interface EnvelopeDomainOptions {
  /** `--wire`: `envelope construct` only (the dispatcher refuses it elsewhere). */
  readonly wire?: boolean;
}

export function runEnvelopeDomain(
  root: string,
  command: CliCommand,
  request: CliRequestInput,
  options: EnvelopeDomainOptions = {},
): CliEnvelope {
  if (command.operation !== 'construct' && command.operation !== 'validate') {
    return errorEnvelope(
      command,
      'RUNTIME.SCHEMA_MISMATCH',
      `unknown envelope operation "${String(command.operation)}" (closed set: construct|validate)`,
    );
  }
  if (request.kind === undefined || typeof request.kind !== 'string' || request.kind.length === 0) {
    return errorEnvelope(command, 'USAGE', 'envelope <construct|validate> requires the closed "kind" request field');
  }
  if (request.payload === undefined) {
    return errorEnvelope(command, 'USAGE', `envelope ${command.operation} requires the "payload" request field`);
  }
  try {
    const envelope = envelopeEntry(command.operation, request.kind, request.payload);
    if (options.wire === true) {
      // The wire body must be accepted by the SAME entry's validate of the SAME
      // kind (same schema source) before the dispatcher may print it bare.
      envelopeEntry('validate', request.kind, envelope);
    }
    return okEnvelope(command, envelope);
  } catch (error) {
    return envelopeFailure(command, error);
  }
}


export { ENVELOPE_KINDS, isEnvelopeKind } from '../envelope/registry';
export type { EnvelopeKind, EnvelopeRegistryEntry, EnvelopeFamilyName } from '../envelope/registry';
