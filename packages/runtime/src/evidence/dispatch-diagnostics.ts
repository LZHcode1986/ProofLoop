/**
 * @proofloop/runtime — A3 dispatch / receipt FAILURE LAYERS (S69-A-T01).
 *
 * PO: PO-S69-A-01, PO-S69-A-02, PO-S69-A-05, PO-S69-A-06, PO-S69-A-07
 *
 * Authority owner (not restated here):
 * `.agents/contracts/brain/automation/runtime.md#/entities/fail-closed-mechanical-rules`
 * — the A3 machine declaration `dispatch_failure_layers` /
 * `dispatch_failure_layer_sources` / `dispatch_failure_layer_rule` /
 * `dispatch_failure_layer_missing_source`, plus
 * `tech-spec/contracts.md#/entities/dispatch-construction-receipt-contract` §3.2
 * A1/A2/A3 and `tech-spec/acceptance.md#/entities/E2E-79`.
 *
 * What this surface is: the packages-side DIAGNOSIS of a dispatch / receipt
 * failure. It names ONE of the three owner layers, and it never borrows another
 * layer's evidence:
 *
 *   - `DISPATCH_INVALID` — only when the content of the branch's OWN dispatch
 *     send does not pass the kind's family `validate` (the very same
 *     `validate` the closed envelope entry executes — no second schema);
 *   - `INBOUND_MISSING` — only when a durable dispatch basis exists (a frozen
 *     `SourceIntakeDispatchFacts` carrying the real token) and no matching
 *     inbound delivery does;
 *   - `DIGEST_MISMATCH` — only when an inbound delivery IS present but its
 *     digest / closed-set four-tuple (or the declared tuple) does not match the
 *     dispatch basis.
 *
 * Every report carries the real expected token and the real inbound message id.
 * When a durable source for either does not exist, the value is `null` and the
 * source is declared in `unavailable_sources` — the two values are NEVER
 * synthesized (`dispatch_failure_layer_missing_source`).
 *
 * A failure whose shape none of the three layers explains (no durable dispatch
 * basis at all, duplicate inbound records, a delivery for a foreign token) keeps
 * its existing intake owner code via the `unlayered` outcome: a missing record is
 * never inferred into a construction failure, and never reported as inbound
 * evidence that does not exist.
 *
 * No-write / no second model: this module imports only the closed registry and
 * the evidence owner's own fact types. It reads no file, writes nothing, keeps
 * no state, and adds no MES fact kind, business status, second ACK generator or
 * second store. A dispatch ↔ Result token pairing is a pairing, never a
 * receive-time currentness proof (see §3.0「接收侧证据口径」).
 */
import { ENVELOPE_REGISTRY, isEnvelopeKind } from '../envelope/registry';
import type { EnvelopeKind } from '../envelope/registry';
import type { SourceIntakeErrorCode, SourceIntakeRequest } from './source-intake';
import type {
  SourceIntakeDispatchFacts,
  SourceIntakeInboundFacts,
  SourceIntakeInboundInterpretation,
} from './source-intake-session';

// ---------------------------------------------------------------------------
// Closed layer + source sets (the owner's machine declaration, verbatim set).
// ---------------------------------------------------------------------------

/** The closed A3 failure-layer set — exactly the owner's `dispatch_failure_layers`. */
export const DISPATCH_FAILURE_LAYERS = ['DISPATCH_INVALID', 'INBOUND_MISSING', 'DIGEST_MISMATCH'] as const;
export type DispatchFailureLayer = (typeof DISPATCH_FAILURE_LAYERS)[number];

/** The closed source set — exactly the owner's `dispatch_failure_layer_sources`. */
export const DISPATCH_FAILURE_SOURCES = ['expected-token', 'inbound-message-id'] as const;
export type DispatchFailureSource = (typeof DISPATCH_FAILURE_SOURCES)[number];

/** One concrete closed-set failure point (a field path + why it failed). */
export interface DispatchFieldFailure {
  readonly path: string;
  readonly message: string;
}

/**
 * One layered report. `expected_token` / `inbound_message_id` hold a REAL value
 * or `null`; every `null` appears in `unavailable_sources` and is explained in
 * `detail`. `underlying` keeps the originating owner code visible (never masked).
 */
export interface DispatchFailureReport {
  readonly layer: DispatchFailureLayer;
  readonly expected_token: string | null;
  readonly inbound_message_id: string | null;
  readonly unavailable_sources: readonly DispatchFailureSource[];
  readonly detail: string;
  readonly field_errors: readonly DispatchFieldFailure[];
  readonly mismatch_fields: readonly string[];
  readonly underlying: { readonly code: string; readonly reason: string } | null;
}

/** The own-send judgment: is the content a constrained registered kind, and does it validate? */
export type DispatchSendJudgment =
  | { readonly constrained: false; readonly reason: string }
  | {
      readonly constrained: true;
      readonly ok: true;
      readonly kind: EnvelopeKind;
      readonly expected_token: string | null;
    }
  | {
      readonly constrained: true;
      readonly ok: false;
      readonly kind: EnvelopeKind;
      readonly report: DispatchFailureReport;
    };

/** One observed inbound delivery: the real carrier message id + the intake's own interpretation. */
export interface DispatchDelivery {
  readonly message_id: string;
  readonly interpretation: SourceIntakeInboundInterpretation;
}

export interface DispatchReplyInput {
  /** The frozen durable dispatch basis (`dispatchFactsFrom`), when this branch froze one. */
  readonly dispatch: SourceIntakeDispatchFacts | undefined;
  readonly deliveries: readonly DispatchDelivery[];
  /** The own-send judgment, when this branch observed its own send attempt. */
  readonly sent?: DispatchSendJudgment;
  /** The flow-declared four-tuple Brain published / admitted, when one was declared. */
  readonly declared?: SourceIntakeRequest;
}

/** Closed reply judgment: paired, one of the three layers, or an owner-typed pass-through. */
export type DispatchReplyJudgment =
  | { readonly outcome: 'paired'; readonly expected_token: string; readonly inbound_message_id: string }
  | { readonly outcome: 'layer'; readonly report: DispatchFailureReport }
  | { readonly outcome: 'unlayered'; readonly code: SourceIntakeErrorCode; readonly reason: string };

// ---------------------------------------------------------------------------
// Small closed helpers.
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** The sources that carry no durable value in this report (never invented). */
function unavailableSources(expectedToken: string | null, inboundMessageId: string | null): DispatchFailureSource[] {
  const unavailable: DispatchFailureSource[] = [];
  if (expectedToken === null) unavailable.push('expected-token');
  if (inboundMessageId === null) unavailable.push('inbound-message-id');
  return unavailable;
}

/** The concrete closed-set failure points a family validator reported. */
function fieldFailuresOf(error: unknown): DispatchFieldFailure[] {
  const raw = (error as { fieldErrors?: unknown }).fieldErrors;
  if (!Array.isArray(raw)) return [];
  const fields: DispatchFieldFailure[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const fieldPath = nonEmptyString(entry.path);
    const message = nonEmptyString(entry.message);
    fields.push({ path: fieldPath ?? '?', message: message ?? '?' });
  }
  return fields;
}

/** The originating owner code of a failure, kept visible instead of masked. */
function underlyingOf(error: unknown): { readonly code: string; readonly reason: string } {
  const code = isRecord(error) ? nonEmptyString(error.code) ?? nonEmptyString(error.outcome) : null;
  const reason = error instanceof Error ? error.message : String(error);
  return { code: code ?? 'RESULT_INVALID', reason };
}

// ---------------------------------------------------------------------------
// Send side: the SAME validate decides (A1 / DISPATCH_INVALID).
// ---------------------------------------------------------------------------

/**
 * Judge the content of ONE dispatch send through the closed registry: when the
 * content carries a REGISTERED kind, the family `validate` that the closed
 * envelope entry executes is run on the payload (the discriminant `kind` is the
 * entry's own argument and is not part of the payload). A failure is
 * `DISPATCH_INVALID` and the content must not be sent.
 *
 * Content carrying no registered kind (prose, Role Skill pointers, unregistered
 * kinds) is NOT judged — this surface adds no second protocol and no kind set.
 */
export function judgeDispatchSend(content: unknown): DispatchSendJudgment {
  let parsed: unknown = content;
  if (typeof content === 'string') {
    try {
      parsed = JSON.parse(content) as unknown;
    } catch {
      return { constrained: false, reason: 'the send content is not a JSON object — not a constrained send' };
    }
  }
  if (!isRecord(parsed) || !isEnvelopeKind(parsed.kind)) {
    return {
      constrained: false,
      reason: 'the send content carries no registered envelope kind — prose, pointers and unregistered kinds are not judged',
    };
  }
  const kind = parsed.kind;
  const payload: Record<string, unknown> = { ...parsed };
  delete payload.kind;
  const expectedToken = nonEmptyString(parsed.actionToken);
  try {
    ENVELOPE_REGISTRY[kind].validate(payload);
    return { constrained: true, ok: true, kind, expected_token: expectedToken };
  } catch (error) {
    const underlying = underlyingOf(error);
    return {
      constrained: true,
      ok: false,
      kind,
      report: {
        layer: 'DISPATCH_INVALID',
        expected_token: expectedToken,
        inbound_message_id: null,
        unavailable_sources: unavailableSources(expectedToken, null),
        detail:
          `the ${JSON.stringify(kind)} envelope does not pass the same validate as its family entry — ` +
          `not a send. ${underlying.reason}`,
        field_errors: fieldFailuresOf(error),
        mismatch_fields: [],
        underlying,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Reply side: A2 pairing + A3 layers 2/3.
// ---------------------------------------------------------------------------

/** The declared dispatch ↔ Result correspondence fields, in report order. */
const CORRESPONDENCE_FIELDS = ['dispatch_token', 'candidate_ref', 'git_head', 'stage_id', 'sender', 'verdict'] as const;

/**
 * The A2 pairing decision: which declared correspondence fields a delivered
 * Result fails to share with the dispatch it answers. Empty ⇒ the two pair on
 * the full declared correspondence (token + recipient/sender + head + candidate
 * ref + stage + verdict). A pairing is never a receive-time currentness claim.
 */
export function dispatchReplyMismatchFields(
  dispatch: SourceIntakeDispatchFacts,
  delivered: SourceIntakeInboundFacts,
): string[] {
  const actual: Readonly<Record<(typeof CORRESPONDENCE_FIELDS)[number], readonly [string, string]>> = {
    dispatch_token: [dispatch.dispatch_token, delivered.dispatch_token],
    candidate_ref: [dispatch.candidate_ref, delivered.candidate_ref],
    git_head: [dispatch.git_head, delivered.git_head],
    stage_id: [dispatch.stage_id, delivered.stage_id],
    sender: [dispatch.recipient, delivered.sender],
    verdict: [dispatch.verdict, delivered.verdict],
  };
  return CORRESPONDENCE_FIELDS.filter((field) => {
    const [expected, received] = actual[field];
    return expected !== received;
  });
}

/** The flow-declared four-tuple vs the derived dispatch basis (digest / ref / verdict). */
function declaredMismatchFields(dispatch: SourceIntakeDispatchFacts, declared: SourceIntakeRequest): string[] {
  const fields: string[] = [];
  if (declared.candidate_ref !== dispatch.candidate_ref) fields.push('candidate_ref');
  if (declared.candidate_digest !== dispatch.candidate_digest) fields.push('candidate_digest');
  if (declared.verdict !== dispatch.verdict) fields.push('verdict');
  return fields;
}

/** Does this delivery's interpretation PRESENT the given dispatch token at all? */
function presentsToken(interpretation: SourceIntakeInboundInterpretation, token: string): boolean {
  if (interpretation.outcome === 'record') return interpretation.facts.dispatch_token === token;
  if (interpretation.outcome === 'unreadable') return (interpretation.tokens ?? []).includes(token);
  return false;
}

/** Does this delivery present ANY closed Result / any presented Result token? */
function presentsAnyResult(interpretation: SourceIntakeInboundInterpretation): boolean {
  if (interpretation.outcome === 'record') return true;
  if (interpretation.outcome === 'unreadable') return (interpretation.tokens?.length ?? 0) > 0;
  return false;
}

/**
 * Diagnose ONE dispatch / receipt chain: the own-send judgment (layer 1), the
 * durable dispatch basis, and the deliveries observed for the branch.
 *
 * Order is load-bearing: a construction failure is reported as
 * `DISPATCH_INVALID` FIRST, so the defect shape「派发包没构造成功 ⇒ 无 dispatch
 * 记录 ⇒ 后续合法 Result 被报成入站缺失」can no longer be replayed into layer 2
 * (`tech-spec/acceptance.md#/entities/E2E-79` ④).
 */
export function diagnoseDispatchReply(input: DispatchReplyInput): DispatchReplyJudgment {
  const sent = input.sent;

  // Layer 1 — the own send never passed the same validate. Nothing else may
  // explain this failure: even a later Result for the same token must not turn
  // a construction failure into an absent-inbound report.
  if (sent !== undefined && sent.constrained && !sent.ok) {
    return { outcome: 'layer', report: sent.report };
  }

  const dispatch = input.dispatch;
  if (dispatch === undefined) {
    // No durable dispatch basis: the legality of the dispatch and the token that
    // was expected are not recorded anywhere. Neither layer 2 nor layer 3 can be
    // claimed from a missing record, so the intake owner's own code is kept.
    const anyPresented = input.deliveries.some((entry) => presentsAnyResult(entry.interpretation));
    if (anyPresented) {
      return {
        outcome: 'unlayered',
        code: 'INTAKE.DISPATCH_MISMATCH',
        reason:
          'a delivery presents a Result but no durable dispatch record carries a dispatch token — ' +
          'the dispatch↔Result cross-check basis is unavailable, so no A3 layer can be named from the missing record',
      };
    }
    return {
      outcome: 'unlayered',
      code: 'INTAKE.RECORD_MISSING',
      reason:
        'no durable dispatch record and no own-send observation carry the dispatch — ' +
        'neither the expected token nor an inbound message id is available, and a missing record is never inferred into a layer',
    };
  }

  const token = dispatch.dispatch_token;
  const closed = input.deliveries.filter(
    (entry) => entry.interpretation.outcome === 'record' && entry.interpretation.facts.dispatch_token === token,
  );
  const unreadable = input.deliveries.filter(
    (entry) => entry.interpretation.outcome === 'unreadable' && presentsToken(entry.interpretation, token),
  );

  // Pre-existing duplicate / ambiguity semantics: exactly one inbound delivery
  // record is required, and this is not one of the three layers.
  if (closed.length + unreadable.length > 1) {
    return {
      outcome: 'unlayered',
      code: 'INTAKE.RECORD_AMBIGUOUS',
      reason: `multiple inbound deliveries present dispatch token ${JSON.stringify(token)} — exactly one is required`,
    };
  }

  if (closed.length === 0) {
    if (unreadable.length === 1) {
      // A record IS present and addresses the token, but it cannot close as a
      // closed-set Result: a present, non-matching record — layer 3, with its own
      // owner code kept visible.
      const delivery = unreadable[0];
      const interpretation = delivery.interpretation;
      const underlying =
        interpretation.outcome === 'unreadable'
          ? { code: interpretation.code, reason: interpretation.reason }
          : underlyingOf(undefined);
      return {
        outcome: 'layer',
        report: {
          layer: 'DIGEST_MISMATCH',
          expected_token: token,
          inbound_message_id: delivery.message_id,
          unavailable_sources: [],
          detail:
            `the inbound delivery ${JSON.stringify(delivery.message_id)} presents dispatch token ${JSON.stringify(token)} ` +
            `but does not match the closed-set four-tuple — a present record that cannot close is not a missing inbound`,
          field_errors: [],
          mismatch_fields: ['closed_set'],
          underlying,
        },
      };
    }
    // A durable dispatch basis exists and no matching inbound does.
    return {
      outcome: 'layer',
      report: {
        layer: 'INBOUND_MISSING',
        expected_token: token,
        inbound_message_id: null,
        unavailable_sources: unavailableSources(token, null),
        detail:
          `a durable dispatch record carries token ${JSON.stringify(token)} but no inbound delivery record does — ` +
          'no inbound message id exists because no inbound delivery exists',
        field_errors: [],
        mismatch_fields: [],
        underlying: null,
      },
    };
  }

  const delivery = closed[0];
  const interpretation = delivery.interpretation;
  if (interpretation.outcome !== 'record') {
    // Unreachable by construction (closed only holds `record`); fail closed.
    return {
      outcome: 'unlayered',
      code: 'INTAKE.UNREADABLE',
      reason: 'the closed inbound selection lost its record interpretation',
    };
  }
  const facts = interpretation.facts;
  const declared = input.declared;
  if (declared !== undefined && declared.dispatch_token !== token) {
    return {
      outcome: 'unlayered',
      code: 'INTAKE.DISPATCH_MISMATCH',
      reason:
        `the declared tuple names dispatch token ${JSON.stringify(declared.dispatch_token)} but the durable dispatch basis is ` +
        `${JSON.stringify(token)} — a declared tuple for another dispatch is not a digest mismatch`,
    };
  }
  const mismatches = [
    ...dispatchReplyMismatchFields(dispatch, facts),
    ...(declared === undefined ? [] : declaredMismatchFields(dispatch, declared)),
  ];

  if (mismatches.length === 0) {
    return { outcome: 'paired', expected_token: token, inbound_message_id: delivery.message_id };
  }
  return {
    outcome: 'layer',
    report: {
      layer: 'DIGEST_MISMATCH',
      expected_token: token,
      inbound_message_id: delivery.message_id,
      unavailable_sources: [],
      detail:
        `the inbound delivery ${JSON.stringify(delivery.message_id)} is present but does not match the dispatch basis ` +
        `(${mismatches.join(', ')}) — a present record that differs, never a missing inbound`,
      field_errors: [],
      mismatch_fields: mismatches,
      underlying: null,
    },
  };
}
