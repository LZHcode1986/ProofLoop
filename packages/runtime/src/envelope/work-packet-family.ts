/**
 * @proofloop/runtime — Work Packet family single-source envelope
 * (S15-A-T03 / PO-S15-A-03/04/05).
 *
 * Wires the three EXISTING Work Packet validators (Slice Work Packet /
 * per-Task JIT Read Set / bounded Repair Work Packet) into the S15-A-T01
 * envelope mechanism as the SINGLE live schema for packet kinds: canonical
 * closed-set declarations plus a same-source construct/validate pair per
 * shape, with the existing validators as the sole schema source — the
 * "三校验器接线" of PO-S15-A-05 (wired, not experimental/unwired). No
 * validation rule is rewritten or copied here:
 *
 *   - `validateSliceWorkPacketEnvelope` / `constructSliceWorkPacketEnvelope`
 *     (delegate to `validateSliceWorkPacket`);
 *   - `validateJitReadSetEnvelope` / `constructJitReadSetEnvelope`
 *     (delegate to `validateJitReadSet`);
 *   - `validateRepairWorkPacketEnvelope` / `constructRepairWorkPacketEnvelope`
 *     (delegate to `validateBoundedRepairWorkPacket` — pointer-first closed
 *     set: finding_ref / disposition_ref / current_basis_refs /
 *     allowed_scope / forbidden_scope / actionToken / expected_result; the
 *     retired five-field repair shape is rejected, PO-S15-A-04).
 *
 * `construct*` fails closed through the existing validator and returns the
 * input UNTOUCHED (the send content always passes the same schema);
 * `validate*` returns the normalized packet. The canonical field-name closed
 * sets and the per-list-field empty-rule classes declared here (non-empty /
 * empty-allowed / union-non-empty group) match the
 * worker-template explicit declarations term by term (PO-S15-A-03) and the
 * existing validators behaviorally.
 *
 * No MES writing, no routing, no dispatch; packet projection method stays
 * with the owner docs (execute.md / worker-template, STATIC-25); no new
 * packet shape, no lane/task.start event or MES acceptance change.
 */
import {
  validateSliceWorkPacket,
  validateJitReadSet,
  validateBoundedRepairWorkPacket,
  getWorkPacketShape,
  WORK_PACKET_EXECUTION_MODES,
  WorkPacketValidationError,
} from '../execute/work-packet';
import type {
  SliceWorkPacket,
  JitReadSet,
  BoundedRepairWorkPacket,
  WorkPacketShape,
  ValidatedWorkPacket,
} from '../execute/work-packet';

// ---------------------------------------------------------------------------
// Single live schema: the three existing validators re-exported (no second
// schema system; PO-S15-A-05).
// ---------------------------------------------------------------------------

export {
  validateSliceWorkPacket,
  validateJitReadSet,
  validateBoundedRepairWorkPacket,
  getWorkPacketShape,
  WORK_PACKET_EXECUTION_MODES,
  WorkPacketValidationError,
  SLICE_PACKET_FIELDS,
  JIT_READ_SET_FIELDS,
  REPAIR_PACKET_FIELDS,
  SLICE_NON_EMPTY_LIST_FIELDS,
  SLICE_EMPTY_ALLOWED_LIST_FIELDS,
  JIT_NON_EMPTY_LIST_FIELDS,
  JIT_EMPTY_ALLOWED_LIST_FIELDS,
  JIT_UNION_NON_EMPTY_LIST_FIELDS,
  JIT_MAINTENANCE_NON_EMPTY_LIST_FIELDS,
  REPAIR_NON_EMPTY_LIST_FIELDS,
  REPAIR_EMPTY_ALLOWED_LIST_FIELDS,
} from '../execute/work-packet';
export type {
  SliceWorkPacket,
  JitReadSet,
  BoundedRepairWorkPacket,
  WorkPacketShape,
  ValidatedWorkPacket,
  WorkPacketExecutionMode,
  WorkPacketValidationCode,
  WorkPacketFieldError,
  WorkPacketGitBasis,
  WorkPacketScope,
} from '../execute/work-packet';

// ---------------------------------------------------------------------------
// Canonical field-name closed sets (worker-template explicit declarations;
// behaviorally equal to the existing validators — asserted by the seam).
// ---------------------------------------------------------------------------




// ---------------------------------------------------------------------------
// Per-list-field non-empty rules (each matches the worker-template explicit
// declaration term by term; PO-S15-A-03).
// ---------------------------------------------------------------------------







// ---------------------------------------------------------------------------
// Construct / validate pairs (one per shape; same source, no rewritten rules).
// ---------------------------------------------------------------------------

/** Fail-closed produce of the SEND content: validates through the existing validator and returns the input untouched. */
export function constructSliceWorkPacketEnvelope(input: unknown): Record<string, unknown> {
  validateSliceWorkPacket(input);
  return input as Record<string, unknown>;
}

/** Receive-side check: the existing validator is the sole schema source. */
export function validateSliceWorkPacketEnvelope(input: unknown): SliceWorkPacket {
  return validateSliceWorkPacket(input);
}

/** Fail-closed produce of the SEND content: validates through the existing validator and returns the input untouched. */
export function constructJitReadSetEnvelope(input: unknown): Record<string, unknown> {
  validateJitReadSet(input);
  return input as Record<string, unknown>;
}

/** Receive-side check: the existing validator is the sole schema source. */
export function validateJitReadSetEnvelope(input: unknown): JitReadSet {
  return validateJitReadSet(input);
}

/** Fail-closed produce of the SEND content: validates through the existing validator and returns the input untouched. */
export function constructRepairWorkPacketEnvelope(input: unknown): Record<string, unknown> {
  validateBoundedRepairWorkPacket(input);
  return input as Record<string, unknown>;
}

/** Receive-side check: the existing validator is the sole schema source (pointer-first closed set). */
export function validateRepairWorkPacketEnvelope(input: unknown): BoundedRepairWorkPacket {
  return validateBoundedRepairWorkPacket(input);
}