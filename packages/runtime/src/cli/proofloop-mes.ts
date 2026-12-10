/**
 * Public `proofloop mes materialize` adapter (ADR-026 / E2E-33 / STATIC-41).
 *
 * The ONE shared agent-facing NORMAL MES durable-mutation transport. Both
 * hosts (Pi and OpenCode) use the same executable, so neither host needs
 * arbitrary-Node MES write permission and no second host-specific adapter
 * exists (.agents/contracts/brain/automation/runtime.md#/entities/public-mechanical-cli, acceptance STATIC-41).
 *
 * The request is a closed high-level semantic event: `event_kind` + its
 * caller-owned `payload` + the NORMAL `binding`. The adapter:
 *
 *   - never accepts `facts` / any durable-output or retention field — the
 *     closed request schema and the mechanical event catalog reject them
 *     BEFORE any state is read or written;
 *   - never routes, dispatches, arbitrates or emits a next action — it returns
 *     the narrow materialized refs/basis or a typed failure;
 *   - maps every fail-closed condition onto the canonical typed failure
 *     envelope (exit 2) and never retries;
 *   - rejects `execution_mode: MES_MAINTENANCE` (NORMAL-only seam).
 *
 * `mes` exposes EXACTLY this one operation. The former Stage-transition shell
 * is retired (`.agents/contracts/brain/automation/runtime.md#/entities/public-mechanical-cli`):
 * an `advance` operation is refused by the closed-registry gate as an unknown
 * operation BEFORE the request input or any state is read, and the target
 * coordination face is the WOL shell's `cleanup` / `stage-rotation`
 * (`packages/runtime/src/cli/proofloop-wol.ts`). There is no fallback, no
 * second dispatcher and no transitional kind registration here.
 */
import { createMesSemanticEventMaterializer, MesMaterializationError } from '../mes/materialize';
import type { MesMaterializationResult } from '../mes/materialize';
import { TASK_START_EVENT_KIND } from '../mes/semantic-event-task-start';
import type { MesSemanticEvent, MesSemanticEventBinding } from '../mes/semantic-event';
import { deriveResultTimeGuidance, withResultTimeGuidance } from '../mes/work-item-result-guidance';
import {
  collectMesBindingShapeFindings,
  collectMesPayloadShapeFindings,
  resolveMesEventShapeEntry,
  type MesEventShapeFinding,
} from '../mes/materialize';
import {
  errorEnvelope,
  isClosedJsonObject,
  okEnvelope,
  type CliCommand,
  type CliEnvelope,
  type CliFinding,
  type CliRequestInput,
} from './proofloop-common';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Canonical typed failure code for one materialization failure code. */
function failureCode(code: string): string {
  return `MES.${code.toUpperCase().replace(/-/g, '_')}`;
}

/**
 * (S93-B-T02 / PO-S93-B-03 / contracts §4.2 增量) Public provenance marker of a
 * RE-DELIVERED JIT Read Set.
 *
 * A replayed `execute.task.start` materializes nothing (its durable IN_PROGRESS
 * fact already exists) yet still returns the Task's CURRENT derived JIT. This
 * marker is what states that semantic on the public face: the delivered read set
 * was projected NOW from the current accepted Plan + Work basis, and is never a
 * verbatim replay of the original dispatch's text. It is absent whenever this
 * call wrote the start itself (there the JIT IS the dispatch content) and absent
 * for a graph-only Task (no JIT at all).
 */
const CURRENT_DERIVATION = 'CURRENT_DERIVATION';

function taskStartJitProjection(eventKind: string, result: MesMaterializationResult): string | undefined {
  if (eventKind !== TASK_START_EVENT_KIND) return undefined;
  if (result.jitReadSet === undefined) return undefined;
  if (result.materialized.length > 0) return undefined;
  return CURRENT_DERIVATION;
}

/** Run one closed `mes` operation and return the canonical CLI envelope. */
export function runMesDomain(root: string, command: CliCommand, request: CliRequestInput): CliEnvelope {
  if (command.operation !== 'materialize') {
    return errorEnvelope(
      command,
      'RUNTIME.SCHEMA_MISMATCH',
      `unknown mes operation "${String(command.operation)}"`,
    );
  }
  if (request.event_kind === undefined) {
    return errorEnvelope(command, 'USAGE', 'mes materialize requires --json or --request with event_kind');
  }
  try {
    const event: MesSemanticEvent = {
      event_kind: request.event_kind,
      payload: request.payload ?? {},
      binding: (request.binding ?? {}) as unknown as MesSemanticEventBinding,
    };
    const result = createMesSemanticEventMaterializer(root).materialize(event);
    // (S88-B-T01 / PO-S88-06 / E2E-93) The EXISTING acceptance validation has
    // already run (binding / schema / Git basis, no-write on any failure). The
    // result-time guidance is added AFTER it as a read-only, non-durable
    // pointer — it never gates the write, never routes and never dispatches.
    // A replay (nothing materialized) is an EXPIRED result: it adds none.
    const guidance = result.materialized.length === 0 ? undefined : deriveResultTimeGuidance(event.payload);
    // (S93-B-T02 / PO-S93-B-03) The re-delivered JIT of a still-valid replay is
    // marked as a CURRENT derivation on the same narrow result; every other
    // materialization result stays byte-identical to what the family returned.
    const projection = taskStartJitProjection(event.event_kind, result);
    const delivered =
      projection === undefined
        ? result
        : { ...result, jit_read_set_projection: projection };
    return withResultTimeGuidance(okEnvelope(command, delivered), guidance);
  } catch (error) {
    if (error instanceof MesMaterializationError) {
      return errorEnvelope(command, failureCode(error.code), error.message);
    }
    return errorEnvelope(command, 'MES.RUNTIME_FAILURE', errorMessage(error));
  }
}

/** One MES event-layer finding on the CLI's own typed code (same owner map). */
function mesFindingToCliFinding(finding: MesEventShapeFinding): CliFinding {
  return { code: failureCode(finding.code), message: finding.message };
}

/**
 * (S94-E-T01 / PO-S94-E-01; contracts §1.1「同一对象报全」) The `mes
 * materialize` entry layers, in the entry's existing order from the raw request
 * object: the entry's own `event_kind` requirement, then the event kind ⇒
 * payload ⇒ binding layers, where a payload refusal still blocks every binding
 * diagnostic and a parent value that is not an object is only reported as its
 * own type by the request-root layer.
 *
 * The `event_kind` requirement stays with its single owner (`runMesDomain`,
 * whose guard runs BEFORE any state read or materializer work): asking that
 * same adapter for the finding keeps the rule and its exact text single-source —
 * no second copy in this boundary — and the refusal stays a typed no-write.
 */
export function collectMesRequestShapeFindings(
  root: string,
  command: CliCommand,
  request: CliRequestInput,
  record: Record<string, unknown>,
): readonly CliFinding[] {
  const kind = record.event_kind;
  if (kind === undefined) {
    const refused = runMesDomain(root, command, request);
    return refused.ok ? [] : [...refused.findings];
  }
  // A non-string `event_kind` is the request-root layer's own type finding.
  if (typeof kind !== 'string') return [];
  const resolved = resolveMesEventShapeEntry(kind);
  if (!resolved.ok) return resolved.findings.map(mesFindingToCliFinding);
  const payload = record.payload === undefined ? {} : record.payload;
  if (!isClosedJsonObject(payload)) return [];
  const payloadFindings = collectMesPayloadShapeFindings(resolved.entry, payload);
  if (payloadFindings.length > 0) return payloadFindings.map(mesFindingToCliFinding);
  const binding = record.binding === undefined ? {} : record.binding;
  if (!isClosedJsonObject(binding)) return [];
  return collectMesBindingShapeFindings(binding, kind).map(mesFindingToCliFinding);
}
