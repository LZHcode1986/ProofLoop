/**
 * @proofloop/runtime — `authority_contribution` channel family single-source
 * envelope (S81-A-T01 / PO-S81-A-01 / PO-S81-A-09).
 *
 * The prd / tech-spec shared dispatch+result channel (`tech-spec/contracts.md#3.4`)
 * is a dedicated envelope INSIDE the existing mechanism: two shapes, one
 * declaration each, executed by the SAME `defineEnvelopeSchema` construct /
 * validate pair the registry exposes (`packages/runtime/src/envelope/registry.ts`,
 * kinds `authority_contribution` / `contribution_complete`). No second message
 * framework, no second field list, no second rejection system (contracts §3.4
 *「通道机械形态」/「不新增第二套消息框架」).
 *
 * Shape overview (the owner text is canonical; this module never re-derives
 * semantics, it only declares the closed sets and executes them):
 *   - dispatch `authority_contribution` — five fields, NO `Acceptance Criteria` /
 *     `Verification Method` and NO write-face scope field (Q6 / Q7):
 *     `user_intent` (PURE MORPHOLOGY, no content keyword scanning — contracts
 *     §3.4: original text passes verbatim; the declared-transcription form is
 *     the exact literal 「转述：」 + non-whitespace body AND a re-readable
 *     `user_intent_refs` path; an illegal annotation form — 「转述」 without the
 *     exact prefix (half-width colon / missing colon / leading whitespace) or an
 *     empty body after it — is undecidable and classified `AMBIGUOUS_FIELD`,
 *     while a declared transcription without a readable refs path is
 *     `MISSING_FIELD`),
 *     `user_intent_refs` (the re-readable path closed set that carries the prd /
 *     tech-spec Entry-conditions path conclusion, explicit `none` included),
 *     `prd_ref` (required exactly when the packet's own `target_agent` is
 *     `tech-spec`; the prd side omits it), `target_agent` (closed enum) and the
 *     opaque `actionToken` (preserved byte for byte — the mechanism never
 *     rewrites a binding value).
 *   - result `contribution_complete` — five fields: the in-packet discriminator
 *     `role` (closed enum), `outputs` (path closed set: every entry a non-empty
 *     string that is not the literal `null` / the string `"null"` — both are
 *     explicitly forbidden by §3.4), `open_items` (may be empty), plus the
 *     role-conditional content
 *     fields: `readiness` required exactly for `role=prd`, `self_check` required
 *     exactly for `role=tech-spec`. The sibling field may be carried (the owner
 *     says "允许缺席、携带不禁止"), so it is `optional` on the other role — never
 *     `forbidden`.
 *
 * Both conditional rules are family-declared `EnvelopePresenceCondition`s read
 * from the packet itself (`target_agent` / `role`), so the entry accepts a
 * payload only: no external role context is needed (contracts §3.4; the
 * `research-prototype-message` conditional-presence precedent).
 *
 * Two-layer refusal (contracts §3.4「缺字段的拒绝语义」+ §3.0 形态层证据口径):
 *   - the shape layer keeps the EXISTING closed §7 typed error (`RESULT_INVALID`
 *     via the shared mechanism, with `{path, message}` field errors naming the
 *     field and the layer's legal closed set);
 *   - the same execution ALSO classifies the refusal into the owner's three
 *     `DISPATCH_INCOMPLETE` subtypes (`MISSING_FIELD` / `SCOPE_CONFLICT` /
 *     `AMBIGUOUS_FIELD`) and attaches that as a ready-to-consume
 *     `general_typed_blocker` payload on the thrown error (`error.blocker`) —
 *     the role-side `validate` / Brain-side construct-time preflight hands it
 *     straight to the EXISTING blocker entry, which accepts it because it is one
 *     of the owner's seven legal `route_code`/`subtype` pairs. The classification
 *     is derived from the SAME field errors the declaration produced (no second
 *     field list, no second rejection table) with a declared precedence:
 *     a missing required field first, then a closed-set extra field, then an
 *     undecidable value — so one refusal is exactly ONE subtype and the three
 *     never mix.
 *
 * `hard_part_id` is NOT declared here: the field is outside both closed sets,
 * so carrying it is a closed-set extra (the `SCOPE_CONFLICT` layer), never a
 * binding judgement — binding mismatch is owned by
 * `.agents/contracts/brain/automation/research.md` and stays outside Runtime shape
 * validation (contracts §3.4「Hard Part 绑定传递」; PO-S81-A-04 / PO-S81-A-05).
 *
 * The preflight is pure: it imports only the pure envelope mechanism, writes no
 * file / MES / Git, never routes and never dispatches (E2E-88: 拒绝在
 * construct/validate 触发、零写零路由零派发).
 */
import { defineEnvelopeSchema, declaredFieldNames, validateDeclaredFieldValue, EnvelopeValidationError } from './mechanism';
import type {
  EnvelopeFieldDeclaration,
  EnvelopeFieldError,
  EnvelopePayload,
  EnvelopePresenceCondition,
} from './mechanism';

// ---------------------------------------------------------------------------
// Canonical closed sets (single source; derived descriptions below read back
// from the SAME declarations the construct/validate pairs execute).
// ---------------------------------------------------------------------------

/** Closed dispatch `target_agent` values (contracts §3.4 派发面：`prd | tech-spec`). */
export const AUTHORITY_CONTRIBUTION_TARGET_AGENTS = ['prd', 'tech-spec'] as const;

/** Closed result `role` values (contracts §3.4 结果面：`prd | tech-spec`). */
export const CONTRIBUTION_ROLES = ['prd', 'tech-spec'] as const;

/** Closed result `readiness` values (contracts §3.4：`ready | mostly ready | needs revision`). */
export const CONTRIBUTION_READINESS_VALUES = ['ready', 'mostly ready', 'needs revision'] as const;

// ---------------------------------------------------------------------------
// Conditional presence (family declares the business condition from the packet
// itself; the mechanism executes it).
// ---------------------------------------------------------------------------

/**
 * `prd_ref` is required exactly for a `tech-spec` dispatch — decided by the
 * packet's own `target_agent` value (no external context). The prd side omits
 * it; carrying it is not a closed-set extra, so it stays `optional` there (the
 * owner declares no prd-side prohibition, and the three-part refusal closed set
 * has no category for it).
 */
const prdRefPresence: EnvelopePresenceCondition = (received) =>
  received.target_agent === 'tech-spec' ? 'required' : 'optional';

/** `readiness` is required exactly for a `prd` result (tech-spec 侧允许缺席、携带不禁止). */
const readinessPresence: EnvelopePresenceCondition = (received) =>
  received.role === 'prd' ? 'required' : 'optional';

/** `self_check` is required exactly for a `tech-spec` result (prd 侧允许缺席、携带不禁止). */
const selfCheckPresence: EnvelopePresenceCondition = (received) =>
  received.role === 'tech-spec' ? 'required' : 'optional';

// ---------------------------------------------------------------------------
// `user_intent` decidability (contracts §3.4: 原文或自标「转述」的摘要).
// ---------------------------------------------------------------------------

/**
 * The shared lexical rule for the `user_intent` text (executed by the SAME
 * mechanism primitive the declared fields use — no second spelling of the
 * non-empty / control-character rule).
 */
const USER_INTENT_TEXT_RULE: EnvelopeFieldDeclaration = {
  name: 'user_intent',
  presence: 'required',
  kind: { kind: 'string' },
};

// ---------------------------------------------------------------------------
// `outputs` path closed set (contracts §3.4: 路径闭集; 字面 null 与字符串
// "null" 明文禁止).
// ---------------------------------------------------------------------------

/** The shared lexical rule for one `outputs` path entry (same mechanism primitive). */
const OUTPUT_PATH_TEXT_RULE: EnvelopeFieldDeclaration = {
  name: 'outputs',
  presence: 'required',
  kind: { kind: 'string' },
};

/** The forbidden literal path spelling (`null` / `"null"`). */
const NULL_PATH_LITERAL = 'null';

/**
 * Every `outputs` entry is a path: a non-empty string that is NOT the string
 * `"null"` (the literal JSON `null` and the string `"null"` are both explicitly
 * forbidden by contracts §3.4). An entry that cannot be decided as a path
 * classifies as `AMBIGUOUS_FIELD`.
 */
function checkOutputPath(value: unknown): string | null {
  const lexicalErrors = validateDeclaredFieldValue(OUTPUT_PATH_TEXT_RULE, value, 'outputs[]');
  if (lexicalErrors.length > 0) {
    return lexicalErrors.map((error) => error.message).join('; ');
  }
  if ((value as string).trim().toLowerCase() === NULL_PATH_LITERAL) {
    return 'An outputs entry must be a re-readable path, never the literal null / the string "null" (contracts §3.4)';
  }
  return null;
}

/**
 * The ONLY legal transcription mark (contracts §3.4): the exact literal
 * 「转述：」 — full-width colon, no leading whitespace.
 */
const TRANSCRIPTION_PREFIX = '转述：';

/** The mark's leading text, used ONLY to detect an ILLEGAL annotation form. */
const TRANSCRIPTION_MARKER = '转述';

/**
 * `user_intent` is a PURE MORPHOLOGY three-state check (contracts §3.4 —
 * 正文关键字扫描 forbidden; 「请为报告生成摘要」 must pass as the original text):
 *   ① original form — not starting with `P` and its `trimStart` not starting
 *     with 「转述」 ⇒ accepted verbatim (no content is ever inspected);
 *   ② declared-transcription form — starts with `P` + non-whitespace body ⇒ the
 *     morphology passes here and the re-readable `user_intent_refs` requirement
 *     is enforced by the cross-field rule below (so its absence classifies as
 *     MISSING_FIELD, never AMBIGUOUS_FIELD);
 *   ③ illegal annotation form — `trimStart` starts with 「转述」 while the value
 *     does not start with `P` (half-width colon / missing colon / leading
 *     whitespace), or `P` followed by an empty / all-whitespace body ⇒
 *     undecidable → the §3.4 `AMBIGUOUS_FIELD` layer.
 */
function checkUserIntent(value: unknown): string | null {
  const lexicalErrors = validateDeclaredFieldValue(USER_INTENT_TEXT_RULE, value, 'user_intent');
  if (lexicalErrors.length > 0) {
    return lexicalErrors.map((error) => error.message).join('; ');
  }
  const text = value as string;
  if (text.startsWith(TRANSCRIPTION_PREFIX)) {
    const body = text.slice(TRANSCRIPTION_PREFIX.length);
    if (body.trim().length === 0) {
      return `Declared-transcription form requires non-whitespace body text after the exact literal "${TRANSCRIPTION_PREFIX}" (contracts §3.4)`;
    }
    return null;
  }
  if (text.trimStart().startsWith(TRANSCRIPTION_MARKER)) {
    return `The only legal transcription mark is the exact literal "${TRANSCRIPTION_PREFIX}" with no leading whitespace (contracts §3.4); otherwise send the original text verbatim`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// §3.4 refusal classification — the owner's three DISPATCH_INCOMPLETE subtypes,
// derived from the SAME field errors the declaration produced.
// ---------------------------------------------------------------------------

/** The owner's first refusal ingredient: a required field is missing. */
const MISSING_FIELD_MESSAGE = 'Required field is missing';
/** The owner's closed-set refusal ingredient: a field outside the closed set. */
const UNKNOWN_FIELD_PREFIX = 'Unknown field "';

/**
 * Build the `general_typed_blocker` payload for one channel refusal.
 *
 * `reason` names the offending field(s) verbatim from the field error the
 * declaration emitted (which already carries THIS layer's legal closed set for
 * an extra field); `affected_artifacts` names the channel artifact. Precedence
 * is declared, so one refusal is exactly one subtype:
 *   1. any missing required field  → `MISSING_FIELD`
 *   2. any closed-set extra field  → `SCOPE_CONFLICT`
 *   3. anything else (non-closed value, undecidable text) → `AMBIGUOUS_FIELD`
 */
function buildPreflightBlocker(schemaName: string, fieldErrors: readonly EnvelopeFieldError[]): EnvelopePayload {
  const missing = fieldErrors.filter((error) => error.message === MISSING_FIELD_MESSAGE);
  const extra = fieldErrors.filter((error) => error.message.startsWith(UNKNOWN_FIELD_PREFIX));
  const undecidable = fieldErrors.filter((error) => !missing.includes(error) && !extra.includes(error));

  const detail = (errors: readonly EnvelopeFieldError[]): string =>
    errors.map((error) => `${error.path}: ${error.message}`).join('; ');

  if (missing.length > 0) {
    return {
      route_code: 'DISPATCH_INCOMPLETE',
      subtype: 'MISSING_FIELD',
      reason: `${schemaName} preflight rejected the packet: missing required field(s) — ${detail(missing)}`,
      affected_artifacts: [schemaName],
    };
  }
  if (extra.length > 0) {
    return {
      route_code: 'DISPATCH_INCOMPLETE',
      subtype: 'SCOPE_CONFLICT',
      reason: `${schemaName} preflight rejected the packet: field outside the closed set — ${detail(extra)}`,
      affected_artifacts: [schemaName],
    };
  }
  return {
    route_code: 'DISPATCH_INCOMPLETE',
    subtype: 'AMBIGUOUS_FIELD',
    reason: `${schemaName} preflight rejected the packet: undecidable value — ${detail(undecidable)}`,
    affected_artifacts: [schemaName],
  };
}

/**
 * The thrown shape-layer error, carrying the §3.4 typed classification produced
 * by the SAME execution. `error.blocker` is a complete `general_typed_blocker`
 * payload (one of the owner's seven legal pairs) — hand it to the existing
 * blocker entry, which validates it unchanged.
 */
export interface ChannelPreflightRefusalError extends EnvelopeValidationError {
  readonly blocker: EnvelopePayload;
}

/** The explicit "no re-readable path" sentinel §3.4 allows for the path set. */
const NONE_SENTINEL = 'none';

/** The `none` sentinel (case/whitespace insensitive); every other entry must be a path. */
function isNoneSentinel(entry: unknown): boolean {
  return typeof entry === 'string' && entry.trim().toLowerCase() === NONE_SENTINEL;
}

/**
 * The declared-transcription cross-field rule (contracts §3.4 form ②): when
 * `user_intent` carries the exact `P` prefix, `user_intent_refs` is the
 * RE-READABLE path closed set — it must hold at least one path AND must not
 * contain the explicit `none` sentinel at all (a mixed set such as
 * `["PRD.md", "none"]` is refused too: the sentinel means "no re-readable
 * path", which contradicts the declared-transcription form). The refusal is a
 * MISSING required value, not an undecidable one — it classifies as
 * `MISSING_FIELD` (named `user_intent_refs`), never `AMBIGUOUS_FIELD`.
 *
 * The field-level morphology check cannot see a sibling field, so this rule runs
 * after the declaration — with the SAME error shape the declaration emits, so
 * the shape layer's code and the §3.4 classification stay one path.
 */
function transcriptionRefErrors(payload: EnvelopePayload): readonly EnvelopeFieldError[] {
  const userIntent = payload.user_intent;
  if (typeof userIntent !== 'string' || !userIntent.startsWith(TRANSCRIPTION_PREFIX)) return [];
  const refs = payload.user_intent_refs;
  const carriesNoneSentinel = Array.isArray(refs) && refs.some(isNoneSentinel);
  const hasReadablePath = Array.isArray(refs) && refs.length > 0;
  return hasReadablePath && !carriesNoneSentinel
    ? []
    : [{ path: 'authority_contribution.user_intent_refs', message: MISSING_FIELD_MESSAGE }];
}

/**
 * Execute one shape and, on a closed-set violation, attach the §3.4 typed
 * classification to the SAME thrown error (the §7 `RESULT_INVALID` code and the
 * `{path, message}` field errors stay untouched). Construct and validate share
 * this executor — including the declared-transcription cross-field rule — so the
 * two faces can never classify differently.
 */
function executeWithRefusal(
  run: (input: unknown) => EnvelopePayload,
  schemaName: string,
  input: unknown,
  crossField: (payload: EnvelopePayload) => readonly EnvelopeFieldError[] = () => [],
): EnvelopePayload {
  try {
    const envelope = run(input);
    const crossFieldErrors = crossField(envelope);
    if (crossFieldErrors.length > 0) {
      throw new EnvelopeValidationError(
        'RESULT_INVALID',
        `${schemaName} envelope validation failed: ${crossFieldErrors
          .map((error) => `${error.path}: ${error.message}`)
          .join('; ')}`,
        crossFieldErrors,
      );
    }
    return envelope;
  } catch (error) {
    if (error instanceof EnvelopeValidationError && error.fieldErrors.length > 0) {
      const classification = buildPreflightBlocker(schemaName, error.fieldErrors);
      (error as EnvelopeValidationError & { blocker?: EnvelopePayload }).blocker = classification;
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Schemas — one declaration per shape through the S15-A-T01 mechanism.
// ---------------------------------------------------------------------------

export const AUTHORITY_CONTRIBUTION_SCHEMA = defineEnvelopeSchema({
  name: 'authority_contribution',
  fields: [
    { name: 'user_intent', presence: 'required', kind: { kind: 'check', check: checkUserIntent } },
    { name: 'user_intent_refs', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
    { name: 'prd_ref', presence: prdRefPresence, kind: { kind: 'string' } },
    { name: 'target_agent', presence: 'required', kind: { kind: 'enum', values: [...AUTHORITY_CONTRIBUTION_TARGET_AGENTS] } },
    { name: 'actionToken', presence: 'required', kind: { kind: 'opaque' } },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes
// (S15-J-T01 / PO-S15-J-01) — no second hand-maintained field list.
/** Closed dispatch fields (contracts §3.4 派发面，五项). */
export const AUTHORITY_CONTRIBUTION_FIELDS = declaredFieldNames(AUTHORITY_CONTRIBUTION_SCHEMA);

export const CONTRIBUTION_COMPLETE_SCHEMA = defineEnvelopeSchema({
  name: 'contribution_complete',
  fields: [
    { name: 'role', presence: 'required', kind: { kind: 'enum', values: [...CONTRIBUTION_ROLES] } },
    { name: 'outputs', presence: 'required', kind: { kind: 'list', element: { kind: 'check', check: checkOutputPath } } },
    { name: 'readiness', presence: readinessPresence, kind: { kind: 'enum', values: [...CONTRIBUTION_READINESS_VALUES] } },
    { name: 'self_check', presence: selfCheckPresence, kind: { kind: 'string' } },
    { name: 'open_items', presence: 'required', kind: { kind: 'list', element: { kind: 'string' } } },
  ],
});

// Closed-set description derived from the SAME declaration the schema executes.
/** Closed result fields (contracts §3.4 结果面，五项). */
export const CONTRIBUTION_COMPLETE_FIELDS = declaredFieldNames(CONTRIBUTION_COMPLETE_SCHEMA);

// ---------------------------------------------------------------------------
// Construct / validate pairs (same source, no rewritten rules).
// ---------------------------------------------------------------------------

/** Fail-closed produce of the SEND content (dispatch): returns the input untouched and always passes `validate`. */
export function constructAuthorityContributionEnvelope(input: unknown): EnvelopePayload {
  return executeWithRefusal(
    AUTHORITY_CONTRIBUTION_SCHEMA.construct,
    'authority_contribution',
    input,
    transcriptionRefErrors,
  );
}

/** Receive-side preflight (dispatch): the SAME executor (closed set + target-conditional `prd_ref` + typed classification). */
export function validateAuthorityContributionEnvelope(input: unknown): EnvelopePayload {
  return executeWithRefusal(
    AUTHORITY_CONTRIBUTION_SCHEMA.validate,
    'authority_contribution',
    input,
    transcriptionRefErrors,
  );
}

/** Fail-closed produce of the SEND content (result): returns the input untouched and always passes `validate`. */
export function constructContributionCompleteEnvelope(input: unknown): EnvelopePayload {
  return executeWithRefusal(CONTRIBUTION_COMPLETE_SCHEMA.construct, 'contribution_complete', input);
}

/** Receive-side preflight (result): the SAME executor (closed set + role-conditional readiness/self_check + typed classification). */
export function validateContributionCompleteEnvelope(input: unknown): EnvelopePayload {
  return executeWithRefusal(CONTRIBUTION_COMPLETE_SCHEMA.validate, 'contribution_complete', input);
}
