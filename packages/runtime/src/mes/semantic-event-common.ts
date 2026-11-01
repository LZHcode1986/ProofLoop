/**
 * @proofloop/runtime — the ONE implementation of the three shared semantic-event
 * helper families (S24-A-T01 / B4).
 *
 * Before this module the runtime carried 32 private copies of three pure
 * helpers — 8× `sourceIdentityDigest`, 9× `payloadString`, 15×
 * `isNonEmptyString` — all byte-identical. They are now defined ONCE here and
 * imported by every handler / evidence / execute consumer.
 *
 * Equality is the entire point of the move:
 *   - `sourceIdentityDigest` feeds durable `fact_id` / `work_id` / `result_ref`
 *     values, so a single changed byte would rewrite every historical identity
 *     and every replay decision. It therefore keeps the S23 canonical serializer
 *     (`canonicalStringify`) — NOT the kernel `canonicalJson`, which is
 *     byte-incompatible on `undefined` keys, `NaN`/`Infinity` and sparse arrays.
 *   - `payloadString` owns an `invalid-field` message that is part of the frozen
 *     no-write contract; code and wording are unchanged.
 *   - `isNonEmptyString` deliberately does NOT trim: `'   '` is a legal non-empty
 *     payload value today, and turning this into a `trim()` check would silently
 *     reject previously accepted events.
 *
 * Dependency direction: this module is a downward leaf. It imports only the
 * canonical serializer, the typed materialization-error helper, a Node builtin
 * and a TYPE-ONLY event shape — never a handler, evidence or execute module.
 */
import { createHash } from 'node:crypto';
import { canonicalStringify } from '../canonical';
import { materializeFail } from './materialization-error';
import type { MesSemanticEvent } from './semantic-event';

/**
 * A non-empty STRING check: length only, no trimming and no normalization. A
 * whitespace-only string is a non-empty string.
 */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Read one REQUIRED string field from the event payload. Missing / empty /
 * non-string values are a typed `invalid-field` no-write failure carrying the
 * frozen message text.
 */
export function payloadString(event: MesSemanticEvent, field: string, eventKind: string): string {
  const value = event.payload[field];
  if (!isNonEmptyString(value)) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a non-empty string ${field}`, eventKind);
  }
  return value;
}

/**
 * Deterministic opaque identity of one semantic acceptance source: sha256 over
 * the CANONICAL JSON of the identity parts (key order normalized, arrays keep
 * their order). Every durable `fact_id` / `work_id` in the MES derives from it.
 */
export function sourceIdentityDigest(parts: readonly string[]): string {
  return createHash('sha256').update(Buffer.from(canonicalStringify(parts), 'utf8')).digest('hex');
}
