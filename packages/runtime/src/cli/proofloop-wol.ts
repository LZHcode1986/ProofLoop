/**
 * Public `proofloop wol` adapter (S61-A-T01 / contracts §1.2
 * `wol-coordination-contract`; PRD FR-004 target semantics).
 *
 * The ONE public face of the WOL cross-owner coordination shell with EXACTLY
 * two operations — `wol cleanup` and `wol stage-rotation`. The adapter is
 * deliberately thin:
 *
 *   - it hands the operation plus the operation's OWN closed request fields to
 *     the shell (`../wol`), which forwards them VERBATIM to the existing
 *     owners. The field closed sets are the owner declarations
 *     (`WOL_REQUEST_KEYS_BY_OPERATION`), so this seam never keeps a second
 *     request schema, never invents a caller / role / agent / actor field and
 *     never authenticates a caller (dispatch discipline is the Brain's);
 *   - it reports the shell's two-column outcome `{operation, runtime, mes}`
 *     faithfully: a rejected column is a typed no-write (exit 2) with the
 *     owner's own code, never a synthesised mixed state;
 *   - it maps the shell's closed pre-read refusals onto the canonical typed
 *     envelope (`WOL.OPERATION_UNKNOWN` / `WOL.REQUEST_INVALID`) and never
 *     retries, routes or emits a next action.
 */
import {
  collectWolRequestShapeFindings,
  isWolOperation,
  runWol,
  WOL_REQUEST_KEYS_BY_OPERATION,
  WolError,
  type WolErrorCode,
  type WolOperation,
  type WolOutcome,
} from '../wol';
import {
  errorEnvelope,
  okEnvelope,
  outcomeEnvelope,
  type CliCommand,
  type CliEnvelope,
  type CliFinding,
  type CliRequestInput,
} from './proofloop-common';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Canonical typed code of one WOL pre-read refusal. */
const WOL_FAILURE_CODES: Readonly<Record<WolErrorCode, string>> = {
  'operation-unknown': 'WOL.OPERATION_UNKNOWN',
  'request-invalid': 'WOL.REQUEST_INVALID',
};

/**
 * The shell input of ONE call: exactly the operation's own closed request
 * fields (owner declaration), never the CLI base fields. Nothing is added,
 * renamed or defaulted — the request is forwarded verbatim.
 */
function shellRequest(operation: WolOperation, request: CliRequestInput): Record<string, unknown> {
  const source = request as unknown as Record<string, unknown>;
  const forwarded: Record<string, unknown> = {};
  for (const name of WOL_REQUEST_KEYS_BY_OPERATION[operation]) {
    if (source[name] !== undefined) forwarded[name] = source[name];
  }
  return forwarded;
}

/**
 * (S94-E-T01 / PO-S94-E-01; contracts §1.1「同一对象报全」) The `wol` entry's
 * OWN pre-read layer for the common rejection assembly: the shell's closed
 * request layers (`cleanup`'s forwarded semantic-event layers / `stage-rotation`'s
 * forwarded exit layers) judged by the SAME owner validator the call runs, over
 * the SAME forwarded request object. Its typed WOL code is kept verbatim; every
 * later half belongs to its own owner.
 */
export function collectWolEntryShapeFindings(
  command: CliCommand,
  request: CliRequestInput,
  alreadyRejected: boolean,
  rootRejectedFields: ReadonlySet<string> = new Set(),
): readonly CliFinding[] {
  // A WOL refusal is reported with the shell's OWN two-column outcome
  // (`runtime` / `mes`), so a request whose ONLY defect is a shell layer keeps
  // the shell's response byte for byte — the same rule (and the same reason) as
  // the envelope payload layer: the entry layers join the common refusal only
  // while the refusal is ALREADY certain (an earlier finding of the SAME
  // request object exists).
  if (!alreadyRejected) return [];
  if (!isWolOperation(command.operation as string)) return [];
  const operation = command.operation as WolOperation;
  // The request-root layer already refused these fields: the shell's own closed
  // layers neither require them again nor judge their values (one owner per field).
  return collectWolRequestShapeFindings(operation, shellRequest(operation, request), {
    skipFields: rootRejectedFields,
  }).map((finding) => ({
    code: WOL_FAILURE_CODES[finding.code],
    message: finding.message,
  }));
}

/**
 * Two-column envelope of one WOL call. Each column reports its OWN typed
 * result; a rejected column is a typed no-write (exit 2) and the reported
 * outcome stays the faithful two-column report.
 */
function wolOutcomeEnvelope(command: CliCommand, outcome: WolOutcome): CliEnvelope {
  if (outcome.runtime.state === 'rejected') {
    return outcomeEnvelope(command, outcome, outcome.runtime.code, outcome.runtime.message);
  }
  if (outcome.mes.state === 'rejected') {
    return outcomeEnvelope(command, outcome, outcome.mes.code, outcome.mes.message);
  }
  return okEnvelope(command, outcome);
}

/** Run one closed `wol` operation and return the canonical CLI envelope. */
export function runWolDomain(root: string, command: CliCommand, request: CliRequestInput): CliEnvelope {
  const operation = command.operation as string;
  if (!isWolOperation(operation)) {
    return errorEnvelope(
      command,
      WOL_FAILURE_CODES['operation-unknown'],
      `wol operation "${operation}" is not a closed operation of this domain`,
    );
  }
  try {
    const outcome = runWol(root, { operation, request: shellRequest(operation, request) });
    return wolOutcomeEnvelope(command, outcome);
  } catch (error) {
    if (error instanceof WolError) {
      return errorEnvelope(command, WOL_FAILURE_CODES[error.code], error.message);
    }
    return errorEnvelope(command, 'WOL.RUNTIME_FAILURE', errorMessage(error));
  }
}
