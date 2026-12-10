/**
 * @proofloop/runtime — derivable DISPATCH `actionToken`
 * (tech-spec/contracts.md#/entities/derivable-action-token-contract §2.1.7 /
 * FR-024 / E2E-99; S94-C-T01 / PO-S94-C-01).
 *
 * A NORMAL delivery-chain dispatch value is not an opaque value a caller
 * invents: §2.1.7 makes it a deterministic marker of ONE readable authorization
 * binding —
 *   "at-dispatch-v1-" + sourceIdentityDigest([
 *     kind, canonicalStringify(subject), canonicalStringify(basis), predecessor
 *   ])
 * — where `kind` is the dispatch registry kind, `subject` / `basis` are the
 * class-fixed arrays below, and `predecessor` is the exact ref of the accepted
 * Result / disposition this dispatch answers (the empty string for the first).
 * Because every input is re-readable, a cold start recomputes the same value, a
 * resend of the same authorization reuses it verbatim, and a newly accepted
 * predecessor makes a new dispatch distinguishable — with no session id,
 * transport id, clock, counter or new persisted field.
 *
 * What this module owns
 * ---------------------
 *   - the FOUR class declarations of §2.1.7 (member meanings, fixed order and
 *     which members may legally be empty);
 *   - the ONE formula above, and one typed entry per class so a caller cannot
 *     scramble a class's member order.
 *
 * What it deliberately does NOT own
 * ---------------------------------
 *   - no field of any envelope: dispatch packet shapes stay with each family's
 *     own declaration (`envelope/registry.ts`); `actionToken` stays `opaque`
 *     there, exactly as the receive-side evidence口径 requires (a family
 *     `validate` has no "current token" input and never judges currentness);
 *   - no publish permission: a matching value only states identity association
 *     (§2.1.7「发布边界」). The controlled publish still demands the real
 *     dispatch/inbound records and the existing ref / digest / verdict checks,
 *     and published Evidence is read back by exact ref + digest;
 *   - no lane value: packets whose owner already says "reuse the lane
 *     `actionToken`" (`at-lane-v1-…` Slice-lane packets and their Role
 *     Result/ACK) keep that value; deriving an independent dispatch value for
 *     them would create a second identity for one packet;
 *   - no write, no route, no dispatch: every entry is a pure read-only
 *     derivation and returns a typed gap instead of guessing.
 *
 * A typed gap is never a fallback: an empty member that §2.1.7 does not allow to
 * be empty, an unregistered kind, a kind whose own declaration carries no
 * `actionToken`, a kind belonging to another class, or a malformed value all
 * return `{ok:false}` with the reason named.
 */
import { canonicalStringify } from '../canonical';
import { sourceIdentityDigest } from '../mes/semantic-event-common';
import { ENVELOPE_REGISTRY, requiresActionToken } from './registry';
import type { EnvelopeActionTokenOwner } from './registry';

/** Closed prefix of a derivable dispatch `actionToken` (§2.1.7). */
export const DISPATCH_ACTION_TOKEN_PREFIX = 'at-dispatch-v1-';

/** The four §2.1.7 dispatch classes. */
export type DispatchActionTokenClass = 'planner' | 'spv' | 'stage-review' | 'delivery-chain';

/** One fixed-order subject / basis member of a class (§2.1.7 wording). */
export interface DispatchActionTokenMember {
  /** What this member is, in the Authority's own terms. */
  readonly meaning: string;
  /** May this member legally be the empty string (§2.1.7「空锚」)? */
  readonly empty_allowed: boolean;
}

/** One class declaration: the registry kind it derives and both fixed-order arrays. */
export interface DispatchActionTokenClassSpec {
  readonly class: DispatchActionTokenClass;
  /**
   * The registry kind this class derives, or `undefined` where the caller names
   * its own dispatch kind (the §2.1.7「其余交付链派发」 remainder).
   */
  readonly kind: string | undefined;
  readonly subject: readonly DispatchActionTokenMember[];
  readonly basis: readonly DispatchActionTokenMember[];
}

/**
 * The FOUR §2.1.7 class declarations — the ONE place their subject / basis
 * order and empty-member boundaries live. Class membership of the three named
 * classes is the Authority's own naming; every other registered dispatch kind
 * derives through the remainder class with the same formula.
 */
export const DISPATCH_ACTION_TOKEN_CLASSES: readonly DispatchActionTokenClassSpec[] = [
  {
    class: 'planner',
    kind: 'planner_dispatch',
    subject: [
      { meaning: 'delivery cycle（首次规划尚无 cycle 锚时为空串）', empty_allowed: true },
      { meaning: 'canonical Map 路径', empty_allowed: false },
      { meaning: '目标 Stage ID（尚无可指向目标时为空串）', empty_allowed: true },
    ],
    basis: [
      { meaning: '本次授权的 Git commit', empty_allowed: false },
      { meaning: '该 commit 中 Map blob OID（首次 Map 尚不存在时为空串）', empty_allowed: true },
    ],
  },
  {
    class: 'spv',
    kind: 'spv_dispatch',
    subject: [
      { meaning: 'delivery cycle（受审对象无 cycle 锚时为空串）', empty_allowed: true },
      { meaning: 'Stage ID（Map-only 审查无 Stage 锚时为空串）', empty_allowed: true },
      { meaning: '验证范围', empty_allowed: false },
    ],
    basis: [
      { meaning: '验证所用 Git commit', empty_allowed: false },
      { meaning: '受审 Map / Plan 的 exact 路径', empty_allowed: false },
      { meaning: '该文件的内容 digest', empty_allowed: false },
    ],
  },
  {
    class: 'stage-review',
    kind: 'stage_reviewer_dispatch',
    subject: [
      { meaning: 'delivery cycle', empty_allowed: false },
      { meaning: 'Stage ID', empty_allowed: false },
    ],
    basis: [
      { meaning: 'verification_result_ref', empty_allowed: false },
      { meaning: 'integrated HEAD', empty_allowed: false },
    ],
  },
  {
    class: 'delivery-chain',
    kind: undefined,
    subject: [
      { meaning: 'delivery cycle', empty_allowed: false },
      { meaning: 'Stage ID（该派发不锚 Stage 时为空串）', empty_allowed: true },
      { meaning: 'Slice ID（该派发不锚 Slice 时为空串）', empty_allowed: true },
    ],
    basis: [
      { meaning: '授权对象的 Git basis', empty_allowed: false },
      { meaning: '授权对象的 exact ref', empty_allowed: false },
      { meaning: '该对象可重读内容 digest', empty_allowed: false },
    ],
  },
];

/** Closed typed gap codes of a dispatch-value derivation. */
export type DispatchActionTokenGapCode = 'invalid-field' | 'unsupported-kind';

/** Derivation outcome: the derived value, or a typed gap (never a write). */
export type DispatchActionTokenDerivation =
  | { readonly ok: true; readonly action_token: string }
  | { readonly ok: false; readonly code: DispatchActionTokenGapCode; readonly error: string };

/** Does this value claim the derivable dispatch form (vs a legacy / lane value)? */
export function isDerivedDispatchActionToken(token: string): boolean {
  return token.startsWith(DISPATCH_ACTION_TOKEN_PREFIX);
}

/**
 * The CLOSED derivable dispatch form: `at-dispatch-v1-` + exactly 64 lowercase
 * hex. A value with the prefix and any other suffix is malformed.
 */
export function isCanonicalDispatchActionToken(token: string): boolean {
  if (!isDerivedDispatchActionToken(token)) return false;
  return /^[0-9a-f]{64}$/.test(token.slice(DISPATCH_ACTION_TOKEN_PREFIX.length));
}

/** Input of the §2.1.7 dispatch formula (already ordered by the caller's class). */
export interface DispatchActionTokenInput {
  readonly kind: string;
  readonly subject: readonly string[];
  readonly basis: readonly string[];
  /** Exact accepted predecessor Result / disposition ref; the empty string for the first. */
  readonly predecessor: string;
}

const SPECIALIST_CLASSES = DISPATCH_ACTION_TOKEN_CLASSES.filter((spec) => spec.kind !== undefined);

/** The kind's declared token owner, read from the ONE registry ownership declaration. */
function actionTokenOwnerOf(kind: string): EnvelopeActionTokenOwner | undefined {
  const entry = (ENVELOPE_REGISTRY as Readonly<Record<string, { actionTokenOwner?: EnvelopeActionTokenOwner }>>)[kind];
  return entry?.actionTokenOwner;
}

/** Is this kind one of the three §2.1.7 classes that own a distinct subject/basis? */
function specialistClassOf(kind: string): DispatchActionTokenClassSpec | undefined {
  return SPECIALIST_CLASSES.find((spec) => spec.kind === kind);
}

/**
 * The ONE ownership/kind guard of an INDEPENDENT dispatch derivation. It reads
 * the registry's own declaration — the single source that says who owns each
 * kind's `actionToken` — so a lane-owned packet is refused here by ownership,
 * never inferred from the mere presence of a required `actionToken` field:
 *   - an unregistered kind, or a kind whose declaration carries no
 *     `actionToken`, cannot be given one;
 *   - a `lane`-owned kind keeps the `at-lane-v1-` identity of the lane entry —
 *     an independent dispatch value would be a second identity for one packet;
 *   - a kind of one of the three named classes derives through that class'
 *     fixed subject/basis order, not through the remainder.
 */
function independentDispatchGap(
  entry: string,
  kind: string,
): { readonly code: DispatchActionTokenGapCode; readonly error: string } | undefined {
  if (typeof kind !== 'string' || !requiresActionToken(kind)) {
    return {
      code: 'unsupported-kind',
      error: `${entry}: a derivable dispatch action token needs a registered kind whose own declaration requires actionToken; ${JSON.stringify(kind)} does not (§2.1.7)`,
    };
  }
  if (actionTokenOwnerOf(kind) === 'lane') {
    return {
      code: 'unsupported-kind',
      error: `${entry}: dispatch kind ${JSON.stringify(kind)} is lane-owned — it rides the Slice lane token and keeps the at-lane-v1- identity derived by the lane entry; an independent dispatch value would be a second identity for one packet (§2.1.7)`,
    };
  }
  const specialist = specialistClassOf(kind);
  if (specialist !== undefined) {
    return {
      code: 'unsupported-kind',
      error: `${entry}: dispatch kind ${JSON.stringify(kind)} belongs to the ${specialist.class} class — derive it through its own class entry, whose subject/basis order is fixed by §2.1.7`,
    };
  }
  return undefined;
}

/**
 * The ONE §2.1.7 dispatch formula: `"at-dispatch-v1-" + digest([kind,
 * canonicalStringify(subject), canonicalStringify(basis), predecessor])`.
 *
 * The kind must be a registered dispatch kind (its own declaration carries a
 * required `actionToken`). A kind that belongs to one of the three named classes
 * is refused here: its subject/basis arrays are class-fixed, so deriving it
 * through this raw entry would silently produce a value for the wrong class.
 */
export function deriveDispatchActionToken(input: DispatchActionTokenInput): DispatchActionTokenDerivation {
  const gap = independentDispatchGap('deriveDispatchActionToken', input.kind);
  if (gap !== undefined) {
    return { ok: false, code: gap.code, error: gap.error };
  }
  for (const [field, value] of [
    ['subject', input.subject],
    ['basis', input.basis],
  ] as const) {
    if (!Array.isArray(value) || !value.every((member) => typeof member === 'string')) {
      return {
        ok: false,
        code: 'invalid-field',
        error: `${field} must be an array of strings (§2.1.7 fixed-order members)`,
      };
    }
  }
  if (typeof input.predecessor !== 'string') {
    return { ok: false, code: 'invalid-field', error: 'predecessor must be a string (the empty string for a first dispatch)' };
  }
  return computeDispatchActionToken(input);
}

/**
 * The formula itself (no kind classification): both the raw entry and every
 * class entry reach it, so there is exactly ONE byte-producing implementation.
 */
function computeDispatchActionToken(input: DispatchActionTokenInput): DispatchActionTokenDerivation {
  return {
    ok: true,
    action_token:
      DISPATCH_ACTION_TOKEN_PREFIX +
      sourceIdentityDigest([
        input.kind,
        canonicalStringify([...input.subject]),
        canonicalStringify([...input.basis]),
        input.predecessor,
      ]),
  };
}

/**
 * Validate one class's ordered members against its own declaration and derive.
 * Length, member emptiness and the kind guard all fail closed typed.
 */
function deriveForClass(
  entry: string,
  spec: DispatchActionTokenClassSpec,
  kind: string,
  subject: readonly string[],
  basis: readonly string[],
  predecessor: string,
): DispatchActionTokenDerivation {
  if (spec.kind !== undefined && kind !== spec.kind) {
    return {
      ok: false,
      code: 'unsupported-kind',
      error: `${entry} derives the ${spec.class} class, whose registry kind is ${JSON.stringify(spec.kind)}; ${JSON.stringify(kind)} does not belong to it`,
    };
  }
  // The remainder class takes its dispatch kind from the caller: the ONE
  // ownership guard refuses lane-owned / tokenless / specialist kinds; the three
  // named classes require their own kind to be dispatch-owned.
  if (spec.kind === undefined) {
    const gap = independentDispatchGap(entry, kind);
    if (gap !== undefined) {
      return { ok: false, code: gap.code, error: gap.error };
    }
  } else if (actionTokenOwnerOf(kind) !== 'dispatch') {
    return {
      ok: false,
      code: 'unsupported-kind',
      error: `${entry} derives the ${spec.class} class, whose kind ${JSON.stringify(kind)} is not dispatch-owned in the registry declaration — no independent dispatch value exists for it`,
    };
  }
  const arrays: readonly (readonly [string, readonly string[], readonly DispatchActionTokenMember[]])[] = [
    ['subject', subject, spec.subject],
    ['basis', basis, spec.basis],
  ];
  for (const [field, values, members] of arrays) {
    if (!Array.isArray(values) || values.length !== members.length) {
      return {
        ok: false,
        code: 'invalid-field',
        error: `${entry} requires exactly ${members.length} ${field} member(s) in the §2.1.7 fixed order (${members.map((member) => member.meaning).join(' / ')}); got ${Array.isArray(values) ? values.length : 'a non-array'}`,
      };
    }
    for (let index = 0; index < members.length; index += 1) {
      const value = values[index];
      if (typeof value !== 'string') {
        return { ok: false, code: 'invalid-field', error: `${entry} requires a string ${field}[${index}] (${members[index].meaning})` };
      }
      if (value.length === 0 && !members[index].empty_allowed) {
        return {
          ok: false,
          code: 'invalid-field',
          error: `${entry} requires a non-empty ${field}[${index}] (${members[index].meaning}); §2.1.7 does not allow this member to be empty`,
        };
      }
    }
  }
  return computeDispatchActionToken({ kind, subject, basis, predecessor });
}

/** §2.1.7 Planner dispatch: subject [cycle, canonical Map path, target Stage]; basis [commit, Map blob OID]. */
export interface PlannerDispatchActionTokenInput {
  /** First Planning has no cycle anchor yet: the empty string. */
  readonly delivery_cycle_id: string;
  readonly project_stage_map_path: string;
  /** The empty string while no target Stage is anchored. */
  readonly target_stage_id: string;
  readonly authorized_commit: string;
  /** The empty string while the Map does not exist in that commit yet. */
  readonly project_stage_map_blob_oid: string;
  readonly predecessor: string;
}

/** Derive the Planner dispatch value from its own readable authorization. */
export function derivePlannerDispatchActionToken(
  input: PlannerDispatchActionTokenInput,
): DispatchActionTokenDerivation {
  return deriveForClass(
    'derivePlannerDispatchActionToken',
    DISPATCH_ACTION_TOKEN_CLASSES[0],
    'planner_dispatch',
    [input.delivery_cycle_id, input.project_stage_map_path, input.target_stage_id],
    [input.authorized_commit, input.project_stage_map_blob_oid],
    input.predecessor,
  );
}

/** §2.1.7 SPV dispatch: subject [cycle, Stage, verification scope]; basis [commit, reviewed path, digest]. */
export interface SpvDispatchActionTokenInput {
  /** The empty string when the reviewed object carries no cycle anchor. */
  readonly delivery_cycle_id: string;
  /** The empty string for a Map-only review without a Stage anchor. */
  readonly stage_id: string;
  readonly verification_scope: string;
  readonly git_commit: string;
  readonly reviewed_path: string;
  readonly reviewed_digest: string;
  readonly predecessor: string;
}

/** Derive the SPV dispatch value from its own readable authorization. */
export function deriveSpvDispatchActionToken(input: SpvDispatchActionTokenInput): DispatchActionTokenDerivation {
  return deriveForClass(
    'deriveSpvDispatchActionToken',
    DISPATCH_ACTION_TOKEN_CLASSES[1],
    'spv_dispatch',
    [input.delivery_cycle_id, input.stage_id, input.verification_scope],
    [input.git_commit, input.reviewed_path, input.reviewed_digest],
    input.predecessor,
  );
}

/** §2.1.7 Stage Review dispatch: subject [cycle, Stage]; basis [verification_result_ref, integrated HEAD]. */
export interface StageReviewDispatchActionTokenInput {
  readonly delivery_cycle_id: string;
  readonly stage_id: string;
  readonly verification_result_ref: string;
  readonly integrated_head: string;
  readonly predecessor: string;
}

/** Derive the Stage Review dispatch value from the Stage's own verified readiness. */
export function deriveStageReviewDispatchActionToken(
  input: StageReviewDispatchActionTokenInput,
): DispatchActionTokenDerivation {
  return deriveForClass(
    'deriveStageReviewDispatchActionToken',
    DISPATCH_ACTION_TOKEN_CLASSES[2],
    'stage_reviewer_dispatch',
    [input.delivery_cycle_id, input.stage_id],
    [input.verification_result_ref, input.integrated_head],
    input.predecessor,
  );
}

/** §2.1.7 remainder: subject [cycle, Stage, Slice]; basis [Git basis, exact ref, content digest]. */
export interface DeliveryChainDispatchActionTokenInput {
  /** The dispatch request kind named by this delivery (from the closed registry). */
  readonly kind: string;
  readonly delivery_cycle_id: string;
  /** The empty string when this dispatch does not anchor a Stage. */
  readonly stage_id: string;
  /** The empty string when this dispatch does not anchor a Slice. */
  readonly slice_id: string;
  readonly git_basis: string;
  readonly exact_ref: string;
  readonly content_digest: string;
  readonly predecessor: string;
}

/**
 * Derive the remainder-class dispatch value from its own readable authorization.
 * The caller names the dispatch kind it is about to send; a kind of one of the
 * three named classes, or a kind whose declaration carries no `actionToken`, is
 * a typed gap.
 */
export function deriveDeliveryChainDispatchActionToken(
  input: DeliveryChainDispatchActionTokenInput,
): DispatchActionTokenDerivation {
  return deriveForClass(
    'deriveDeliveryChainDispatchActionToken',
    DISPATCH_ACTION_TOKEN_CLASSES[3],
    input.kind,
    [input.delivery_cycle_id, input.stage_id, input.slice_id],
    [input.git_basis, input.exact_ref, input.content_digest],
    input.predecessor,
  );
}
