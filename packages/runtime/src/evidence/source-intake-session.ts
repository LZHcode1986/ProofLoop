/**
 * S41-A-T01 / PO-S41-A-01..06 — the intake-local, CALL-SCOPED source production
 * of the EXISTING `proofloop evidence publish` path.
 *
 * S68-B-T01 (contracts §9.1 U16/O-S5): this transcript derivation is ONE of the
 * two carriers of a verification publish's real Role Result — never a
 * precondition. A publish that carries the Role Result itself
 * (`role_result`, its own family construct output) is admitted with NO witness
 * and NO Herdr Link send/dispatch binding, and this module is not consulted at
 * all; the derivation's own typed failures below stay what they always were
 * (they describe THIS witness, never a publish permission).
 *
 * What this module owns (and what it deliberately does not):
 *  - On-demand preparation. The parent Pi session is located ONLY from the
 *    shell-tool-injected `PI_SESSION_FILE` / `PI_SESSION_ID` context — never from
 *    a workspace "latest session", a peer/private session, a publish request
 *    self-report or an inherited shared view. Nothing is persisted about the
 *    locator: the derived locator/context belongs to THIS call and is handed to
 *    the existing intake owner (`observeSourceIntake`) as a plain argument, so no
 *    `process.env` value is ever written (PO-S41-A-04).
 *  - One shared extraction/correspondence implementation. The receiver's OWN
 *    native branch entries (a successful `herdr_link_send` tool call + its
 *    `{status:'sent'}` result, and a real inbound `herdr-link/1` delivery) and
 *    the EXISTING minimal capture entries (`proofloop:source_intake_event`, the
 *    bounded Host `tool_result` hook's frozen SUCCESSFUL-SEND facts) are replayed
 *    through the SAME closed SPV dispatch/Result validators used by the Host
 *    adapter. A capture entry only ever preserves a send: a capture entry that
 *    claims `kind:'inbound'` is a copy, never a new event, so it contributes no
 *    inbound record (real inbound comes only from the native delivery). The
 *    candidate digest comes from the dispatch's OWN
 *    `(git_basis.head, candidate_plan_ref)` exact Git blob bytes — never the
 *    worktree, never the latest HEAD. One native id counts once even when both
 *    representations exist; genuinely distinct ids stay distinct (so a real
 *    duplicate send/delivery still reaches the intake owner as ambiguity).
 *  - Session isolation. The derived schema-v2 view path is keyed by the session
 *    identity hash (never by workspace order), stays inside the addressed Host
 *    session root, never aliases the native `.jsonl`, and is replaced as a whole
 *    (tmp + rename) so no reader can observe a half view. Two identities never
 *    alias one path; the same identity always rebuilds one complete view.
 *  - Strict isolation of a supplied locator. A failed parent-session derivation
 *    is returned as its own typed failure and NEVER falls back to a
 *    caller/inherited `PROOFLOOP_*` locator (an inherited triple is exactly
 *    such a name, so it could otherwise select another session's view). A
 *    supplied locator can only ever RESTATE this call's own parent session
 *    record (same native file / identity / root), which grants no capability;
 *    anything else is refused with the derivation's own code and a reason that
 *    names the refused locator. With no parent context there is no locator
 *    channel at all.
 *  - Honest failure. Header identity / cwd / file preconditions / parsing
 *    failures and failed writes are typed with the intake owner's EXISTING
 *    closed code set (`INTAKE.*`) — a parse failure is never folded into a legal
 *    empty record set, and a failed write never falls back to a previously
 *    successful view.
 *  - Honest carrier failure, scoped to PRESENTATION. A delivery owes a typed
 *    `INTAKE.UNREADABLE` only when it PRESENTS a Result for a dispatch token
 *    this branch knows — i.e. the presented JSON object is closed-Result-shaped
 *    (its own `actionToken` field names that token AND it has a `verdict`) but
 *    cannot be closed (a closed-set failure, or an unparseable segment that is
 *    itself a Result attempt because it carries the `verdict` marker and the
 *    token). It is never a silently absent record (`INTAKE.RECORD_MISSING`) in
 *    that case. Everything else keeps the existing semantics (no record, no
 *    error): a token restated in prose, a `herdr-link/1` envelope, and a
 *    candidate-plan notice / dispatch echo / ACK / task summary that merely
 *    mentions the token in a JSON field are NOT Result presentations — a real
 *    session carries many of them, and treating them as carriers would reject
 *    every later publish that uses the same token.
 *  - The retired shared view `<sessionRoot>/proofloop-source-view.json` is never
 *    read, upgraded, overwritten or auto-cleaned: this module writes a different
 *    (identity-keyed) file name and refuses to address the retired one.
 *
 * Honest limits (shared declaration ③): no same-UID/alias tamper-proofing claim;
 * no proof that the peer executed its Role Skill; a session record observed while
 * the Host is still appending a torn last line is a typed `INTAKE.UNREADABLE`
 * (never a silently truncated record set); the real Host capture hook itself is
 * a separate `.pi/**` boundary owned by Brain.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { SPV_MAP_VERDICTS, SPV_VERDICTS, validateSpvDispatchEnvelope, validateSpvResultEnvelope } from '../envelope/spv-result';
import { isNonEmptyString } from '../mes/semantic-event-common';
import type {
  ResultTimeGuidance,
  ResultTimeGuidanceDiagnostic,
  ResultTimeGuidanceScope,
} from '../mes/work-item-result-guidance';
import { canonicalStringify } from '../canonical';
import { computeResultPayloadDigest, validateWorkerTaskResult } from '../execute/task-result';
import type { ValidatedWorkerTaskResult } from '../execute/task-result';
import {
  SOURCE_INTAKE_KNOWN_SCHEMA_VERSIONS,
  SOURCE_INTAKE_TRANSCRIPT_ENV,
  type SourceIntakeEnv,
  type SourceIntakeErrorCode,
  type SourceIntakeHostContext,
} from './source-intake';

/** Durable session-entry type carrying ONE real native event's frozen facts (existing Host capture entry). */
export const SOURCE_INTAKE_CAPTURE_ENTRY_TYPE = 'proofloop:source_intake_event';

/** Pi's own Host session locators — injected by pi into every tool subprocess (parent context, addressing only). */
export const SOURCE_INTAKE_PARENT_SESSION_FILE_ENV = 'PI_SESSION_FILE';
export const SOURCE_INTAKE_PARENT_SESSION_ID_ENV = 'PI_SESSION_ID';

/** The identity-keyed derived view name (deliberately NOT the retired shared view name). */
export const SOURCE_INTAKE_SESSION_VIEW_FILE_PREFIX = 'proofloop-source-view-v2.';
/** The retired shared view file name: never read, upgraded, overwritten or auto-cleaned. */
export const SOURCE_INTAKE_RETIRED_SHARED_VIEW_FILE = 'proofloop-source-view.json';

/**
 * The closed set of transport tool names that ARE the Herdr Link send seam.
 *
 * The transport is one gateway with two host bindings: the legacy direct tools
 * (`herdr_link_send`) and the MCP binding (`mcp__herdr_link__herdr_link_send`
 * plus the gateway form `mcp__herdr_link__herdr_link` dispatched with
 * `action: "send"`). A record still has to satisfy the SAME correspondence
 * (successful `{status:'sent', to}` result, matching recipient, one closed
 * dispatch packet) in every case — widening the name set never widens what a
 * delivery must prove.
 */
const SEND_TOOL_NAMES: ReadonlySet<string> = new Set([
  'herdr_link_send',
  'mcp__herdr_link__herdr_link_send',
  'mcp__herdr_link__herdr_link',
]);
const LINK_PROTOCOL_ID = 'herdr-link/1';
const INBOUND_MARKER = `[${LINK_PROTOCOL_ID}]`;
const SHA256_RE = /^[a-f0-9]{64}$/;

/** The schema version this module derives (the intake owner's newest known version). */
const DERIVED_VIEW_SCHEMA_VERSION = SOURCE_INTAKE_KNOWN_SCHEMA_VERSIONS[SOURCE_INTAKE_KNOWN_SCHEMA_VERSIONS.length - 1];

// ---------------------------------------------------------------------------
// Frozen native facts (ONE shape shared with the Host capture hook)
// ---------------------------------------------------------------------------

export interface SourceIntakeDispatchFacts {
  readonly kind: 'dispatch';
  readonly native_key: string;
  readonly dispatch_token: string;
  readonly candidate_ref: string;
  readonly candidate_digest: string;
  readonly verdict: string;
  readonly git_head: string;
  readonly stage_id: string;
  readonly recipient: string;
}

/**
 * The correspondence fields a Result delivery must share with the dispatch it
 * answers (`.agents/` intake owner: token + recipient/sender + head +
 * candidate ref + stage). ONE shape so the SAME `corresponds` owner decides a
 * bare inbound fact AND a wrapper observation (S43-R-002).
 */
export interface SourceIntakeCorrespondence {
  readonly dispatch_token: string;
  readonly candidate_ref: string;
  readonly git_head: string;
  readonly stage_id: string;
  readonly sender: string;
}

export interface SourceIntakeInboundFacts extends SourceIntakeCorrespondence {
  readonly kind: 'inbound';
  readonly native_key: string;
  readonly verdict: string;
}

export type SourceIntakeNativeFacts = SourceIntakeDispatchFacts | SourceIntakeInboundFacts;

/** One schema-v2 four-tuple source record (the intake owner's closed record shape). */
export interface SourceIntakeSessionRecord {
  readonly kind: 'dispatch' | 'inbound';
  readonly dispatch_token: string;
  readonly candidate_ref: string;
  readonly candidate_digest: string;
  readonly verdict: string;
}

/** The transport envelope of a real inbound delivery (transport shape, not a ProofLoop schema). */
export interface SourceIntakeLinkEnvelope {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly message: string;
}

/**
 * A caller/inherited locator offered for THIS call's source (never derived).
 *
 * It is NOT a source in its own right any more: strict session isolation means
 * a locator can never select a session this call does not already address, so
 * this shape only lets the preparation name a REFUSED locator (the retired
 * shared view, or another session's locator) with a typed reason.
 */
export interface SourceIntakeExplicitLocator {
  readonly transcript: string;
  readonly session_root: string;
  readonly session_identity: string;
}

export interface SourceIntakePreparedIntake {
  readonly env: Readonly<Record<string, string>>;
  readonly host: SourceIntakeHostContext;
}

/** Closed preparation result: a call-scoped intake context, or a typed no-write with the owner's existing code set. */
export type SourceIntakePreparation =
  | {
      readonly ok: true;
      readonly source: 'parent_session';
      /** The identity-keyed derived view this call's intake reads. */
      readonly view_file: string;
      /**
       * Wrapper mis-send observations of this call's own parent-session source
       * (S43-B-T01 / PO-S43-B-02). Pure in-memory evidence about the deliveries
       * that hid a closed packet inside a wrapper (CLI wrapper or repeated transport envelope): never a record, never
       * persisted, never a new source.
       */
      readonly wrapper_presentations: readonly SourceIntakeWrapperPresentation[];
      /**
       * The successful dispatches THIS branch really sent (the frozen send
       * facts). A wrapper observation can only be named as THIS call's
       * mis-send when it matches one of these on the full declared
       * correspondence (`corresponds`) — a foreign sender / candidate / head /
       * stage with the same token is never this dispatch (S43-R-002).
       */
      readonly dispatch_facts: readonly SourceIntakeDispatchFacts[];
      readonly intake: SourceIntakePreparedIntake;
    }
  | { readonly ok: false; readonly code: SourceIntakeErrorCode; readonly reason: string };

function failure(code: SourceIntakeErrorCode, reason: string): { readonly ok: false; readonly code: SourceIntakeErrorCode; readonly reason: string } {
  return { ok: false, code, reason };
}

// ---------------------------------------------------------------------------
// Identity-keyed, session-isolated view path
// ---------------------------------------------------------------------------

/**
 * Derive the session-isolated view path: a hex identity digest inside the
 * addressed Host session root. The identity is never interpolated into the path,
 * so path-special characters / `..` / separators can never move the view out of
 * its own session root or alias the native `.jsonl` record.
 */
export function deriveSessionViewPath(sessionRoot: string, sessionIdentity: string): string {
  const digest = crypto.createHash('sha256').update(sessionIdentity, 'utf8').digest('hex');
  return path.join(sessionRoot, `${SOURCE_INTAKE_SESSION_VIEW_FILE_PREFIX}${digest}.json`);
}

function isInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}

// ---------------------------------------------------------------------------
// Native branch selection (the receiver's OWN branch only)
// ---------------------------------------------------------------------------

type EntryRecord = Record<string, unknown>;

function asRecord(value: unknown): EntryRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as EntryRecord) : undefined;
}

/**
 * The active branch of a Host-written session JSONL: the `parentId` chain that
 * ends at the last recorded entry (the Host's own leaf). A side branch never
 * contributes a source record.
 */
export function selectActiveSessionBranch(entries: readonly unknown[]): readonly EntryRecord[] {
  const records: EntryRecord[] = [];
  const byId = new Map<string, EntryRecord>();
  for (const entry of entries) {
    const record = asRecord(entry);
    if (record === undefined) continue;
    records.push(record);
    const id = record.id;
    if (isNonEmptyString(id)) byId.set(id, record);
  }
  if (byId.size === 0) return records;
  const leaf = [...records].reverse().find((record) => isNonEmptyString(record.id));
  if (leaf === undefined) return records;
  const branch: EntryRecord[] = [];
  const seen = new Set<string>();
  let current: EntryRecord | undefined = leaf;
  while (current !== undefined) {
    const id = current.id;
    const key = isNonEmptyString(id) ? id : undefined;
    if (key !== undefined) {
      if (seen.has(key)) break;
      seen.add(key);
    }
    branch.push(current);
    const parentId: unknown = current.parentId;
    current = isNonEmptyString(parentId) ? byId.get(parentId) : undefined;
  }
  return branch.reverse();
}

// ---------------------------------------------------------------------------
// Shared extraction / correspondence (the ONLY implementation)
// ---------------------------------------------------------------------------

/**
 * One closed brace span carried by a message body (string-aware scan), parsed
 * or not. The RAW span text is kept so a caller can decide whether a token is
 * carried INSIDE this span (the only evidence that the span is meant as a
 * source carrier) — prose elsewhere in the body is never such evidence.
 */
type CarriedSpan =
  | { readonly ok: true; readonly text: string; readonly value: unknown }
  | { readonly ok: false; readonly text: string; readonly cause: string };

/**
 * Extract every top-level JSON object span carried by a message body. A span is
 * reported even when it is NOT valid JSON, so a caller that owes a typed
 * failure (the inbound Result carrier, PO-S41-A-03) can distinguish "this span
 * carried unreadable source material" from "this body carried nothing at all" —
 * a parse failure must never be silently indistinguishable from an absent
 * carrier.
 */
function carriedSpans(text: string): CarriedSpan[] {
  const spans: CarriedSpan[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      continue;
    }
    if (character === '{') {
      if (depth === 0) start = index;
      depth += 1;
      continue;
    }
    if (character !== '}') continue;
    if (depth === 0) continue;
    depth -= 1;
    if (depth !== 0 || start < 0) continue;
    const span = text.slice(start, index + 1);
    try {
      spans.push({ ok: true, text: span, value: JSON.parse(span) });
    } catch {
      spans.push({ ok: false, text: span, cause: 'the carried brace span is not parseable JSON' });
    }
    start = -1;
  }
  if (depth > 0 && start >= 0) {
    spans.push({ ok: false, text: text.slice(start), cause: 'the carried JSON object span is unterminated' });
  }
  return spans;
}

/** The successfully parsed carried objects only (the successful-send dispatch path). */
function carriedObjects(text: string): unknown[] {
  const objects: unknown[] = [];
  for (const span of carriedSpans(text)) {
    if (span.ok) objects.push(span.value);
  }
  return objects;
}

function textOf(message: unknown): string | undefined {
  if (typeof message === 'string') return message;
  const record = asRecord(message);
  if (record === undefined) return undefined;
  const content = record.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    const part = asRecord(block);
    if (part !== undefined && part.type === 'text' && typeof part.text === 'string') parts.push(part.text);
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

export function isLinkEnvelope(value: unknown): value is SourceIntakeLinkEnvelope {
  const candidate = asRecord(value);
  if (candidate === undefined) return false;
  return (
    candidate.protocol === LINK_PROTOCOL_ID &&
    isNonEmptyString(candidate.id) &&
    isNonEmptyString(candidate.from) &&
    isNonEmptyString(candidate.to) &&
    isNonEmptyString(candidate.message)
  );
}

/** Receiver-side counterpart of the delivery wrapper: the envelope keeps exactly the herdr-link/1 fields. */
export function extractLinkEnvelope(text: string): SourceIntakeLinkEnvelope | undefined {
  if (!text.includes(INBOUND_MARKER)) return undefined;
  const lines = text.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line.startsWith('{')) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isLinkEnvelope(parsed)) return parsed;
    } catch {
      // not JSON on this line; keep scanning upwards
    }
  }
  return undefined;
}

/** The successful-send result shape the Host recorded (`{status:'sent', ...}`); anything else is not a dispatch. */
export function sentResultRecipient(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    const part = asRecord(block);
    if (part === undefined || part.type !== 'text' || typeof part.text !== 'string') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(part.text);
    } catch {
      continue;
    }
    const result = asRecord(parsed);
    if (result !== undefined && result.status === 'sent' && isNonEmptyString(result.to)) return result.to;
  }
  return undefined;
}

const digestCache = new Map<string, string | undefined>();

/**
 * Derive the candidate digest from the EXACT Git blob bytes at the packet's own
 * `(head, ref)`: the object type must be `blob` and SHA-256 covers the raw bytes
 * (including any trailing newline). A missing object / non-blob / missing repo
 * leaves the source unaddressable (no record).
 */
export function deriveExactBlobDigest(projectRoot: string, head: string, ref: string): string | undefined {
  const cacheKey = `${projectRoot}\u0000${head}\u0000${ref}`;
  if (digestCache.has(cacheKey)) return digestCache.get(cacheKey);
  const object = `${head}:${ref}`;
  const type = spawnSync('git', ['-C', projectRoot, 'cat-file', '-t', object], { encoding: 'buffer', maxBuffer: 1024 * 1024 });
  const digest = (() => {
    if (type.status !== 0) return undefined;
    if (String(type.stdout ?? '').trim() !== 'blob') return undefined;
    const blob = spawnSync('git', ['-C', projectRoot, 'cat-file', 'blob', object], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
    if (blob.status !== 0) return undefined;
    return crypto.createHash('sha256').update(blob.stdout).digest('hex');
  })();
  digestCache.set(cacheKey, digest);
  return digest;
}

/**
 * Does the packet's own `project_root` DENOTE the root this call addresses?
 *
 * A dispatch names a DIRECTORY, not a spelling: `"project_root": "."` (the
 * flow-legal relative form a sender can use for the very root it works in) and
 * the absolute path are the same root. Both sides are resolved the way this
 * module already resolves the session source's own root/cwd, so a form that
 * denotes any OTHER directory — an absolute path elsewhere, `..`, `sub/../sub`
 * — is still never this call's dispatch record. Only the spelling is
 * normalized; the packet / token / recipient / stage / exact-blob-digest
 * criteria below are unchanged, and a dispatch with NO root is still no
 * dispatch.
 *
 * (Measured defect this answers: a real successful Link send whose packet used
 * `"."` produced NO frozen dispatch capture at send time, because the Host
 * capture hook judges the packet against `ctx.cwd` — so `evidence publish` then
 * rejected the branch's own real send as `INTAKE.RECORD_MISSING`.)
 */
export function sameProjectRoot(projectRoot: string, declaredRoot: unknown): boolean {
  if (!isNonEmptyString(declaredRoot)) return false;
  let resolvedRoot: string;
  let resolvedDeclared: string;
  try {
    resolvedRoot = path.resolve(projectRoot);
    resolvedDeclared = path.resolve(projectRoot, declaredRoot);
  } catch {
    return false;
  }
  return resolvedDeclared === resolvedRoot;
}

/** One successful send carrying EXACTLY ONE closed SPV dispatch packet becomes a dispatch fact. */
export function dispatchFactsFrom(
  message: string,
  toolCallId: string,
  recipient: string,
  projectRoot: string,
): SourceIntakeDispatchFacts | undefined {
  const packets: EntryRecord[] = [];
  for (const carried of carriedObjects(message)) {
    try {
      packets.push(validateSpvDispatchEnvelope(carried));
    } catch {
      // not the flow-declared dispatch packet
    }
  }
  if (packets.length === 1) {
    const packet = packets[0];
    const stageId = packet.stage_id;
    const mapRef = packet.project_stage_map_ref;
    const gitBasis = asRecord(packet.git_basis);
    const scope = asRecord(packet.scope);
    const head = gitBasis?.head;
    const candidateRef = packet.candidate_plan_ref;
    if (!sameProjectRoot(projectRoot, packet.project_root)) return undefined;
    if (!isNonEmptyString(stageId) || scope?.stage !== stageId) return undefined;
    if (mapRef !== `delivery/project-stage-map.md#${stageId}`) return undefined;
    if (!isNonEmptyString(head) || !isNonEmptyString(candidateRef)) return undefined;
    if (!isNonEmptyString(packet.actionToken) || !isNonEmptyString(packet.expected_result)) return undefined;
    const digest = deriveExactBlobDigest(projectRoot, head, candidateRef);
    if (digest === undefined) return undefined;
    return {
      kind: 'dispatch',
      native_key: `dispatch:${toolCallId}`,
      dispatch_token: packet.actionToken,
      candidate_ref: candidateRef,
      candidate_digest: digest,
      verdict: packet.expected_result,
      git_head: head,
      stage_id: stageId,
      recipient,
    };
  }
  if (packets.length > 1) return undefined;
  // S130-A-T02: the Brain→Stage Reviewer dispatch is the "original dispatch
  // binding" a Review Result must correspond to. It has no dispatch envelope
  // family in source-intake before S130; capture its exact Plan triple,
  // integration snapshot and token here (same shape, never a second source).
  let reviewerPackets: EntryRecord[] = [];
  try {
    // Lazy require avoids a static cycle through review-envelope.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const reviewerEnvelope = (module as { require: (id: string) => unknown }).require('../envelope/review-envelope') as typeof import('../envelope/review-envelope');
    for (const carried of carriedObjects(message)) {
      try {
        const validated = reviewerEnvelope.validateStageReviewerDispatchEnvelope(carried as unknown);
        if (validated !== undefined) reviewerPackets.push(validated as EntryRecord);
      } catch {
        // not the flow-declared Stage Reviewer dispatch packet
      }
    }
  } catch {
    return undefined;
  }
  if (reviewerPackets.length !== 1) return undefined;
  const packet = reviewerPackets[0];
  const stageId = packet.stage_id;
  const planRef = packet.plan_ref;
  const snapshotRef = packet.review_snapshot_ref;
  const materials = asRecord(packet.review_materials);
  const plan = asRecord(materials?.plan);
  if (!isNonEmptyString(stageId) || !isNonEmptyString(packet.actionToken) || !isNonEmptyString(planRef)) return undefined;
  if (!isNonEmptyString(snapshotRef)) return undefined;
  if (!isNonEmptyString(plan?.path) || !isNonEmptyString(plan?.sha256) || !isNonEmptyString(plan?.ref)) return undefined;
  if (plan.path !== planRef) return undefined;
  const digest = deriveExactBlobDigest(projectRoot, plan.ref, plan.path);
  if (digest === undefined || digest !== plan.sha256) return undefined;
  return {
    kind: 'dispatch',
    native_key: `dispatch:${toolCallId}`,
    dispatch_token: packet.actionToken,
    candidate_ref: planRef,
    candidate_digest: digest,
    verdict: 'REVIEW',
    git_head: snapshotRef,
    stage_id: stageId,
    recipient,
  };
}

/**
 * Closed interpretation of ONE inbound delivery body:
 *  - `record` — exactly one closed SPV Result envelope became the inbound fact;
 *  - `not_a_record` — the delivery does not PRESENT this call's Result: no
 *    presented JSON is closed-Result-shaped for a known dispatch token (prose
 *    restatements, `herdr-link/1` envelopes, candidate-plan notices, dispatch
 *    echoes, ACKs and task summaries all stay here), or it presents several
 *    distinct closed Results (pre-existing duplicate/ambiguity semantics for
 *    the intake owner);
 *  - `unreadable` — the delivery PRESENTS a Result for a known dispatch token
 *    (a Result-shaped object whose own `actionToken` names it, or an
 *    unparseable segment carrying both the token and the `verdict` marker) but
 *    it cannot become a closed Result (invalid JSON, a non-closed envelope, or
 *    a closed envelope without the required correspondence fields).
 *    PO-S41-A-03: such a presentation is a typed `INTAKE.UNREADABLE`, never an
 *    empty record set (never `INTAKE.RECORD_MISSING`).
 */
export type SourceIntakeInboundInterpretation =
  | { readonly outcome: 'record'; readonly facts: SourceIntakeInboundFacts }
  | { readonly outcome: 'not_a_record' }
  | {
      readonly outcome: 'unreadable';
      readonly code: SourceIntakeErrorCode;
      readonly reason: string;
      /** The known dispatch tokens this delivery PRESENTED (never prose mentions). */
      readonly tokens?: readonly string[];
    };

/** The closed-set failure cause of one carried span (schema-level only, never body content). */
function resultEnvelopeCause(error: unknown): string {
  const code = asRecord(error)?.code;
  return `not the closed spv_result envelope${typeof code === 'string' ? ` (${code})` : ''}`;
}

/** The closed Result's own marker: a presented Result always names a verdict. */
const RESULT_VERDICT_MARKER_RE = /"verdict"\s*:/u;

/**
 * Strip ONE surrounding code fence when the WHOLE text is a single fenced block
 * (` ```json … ``` `). Peers routinely fence the JSON they present.
 */
function unfenced(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```[A-Za-z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/u.exec(trimmed);
  return fenced === null ? trimmed : fenced[1].trim();
}

/** Parse a whole text as EXACTLY ONE JSON value (fence-tolerant), else `undefined`. */
function wholeJsonValue(text: string): unknown {
  try {
    return JSON.parse(unfenced(text)) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The text one delivery can PRESENT a Result in: its own body (the peer's own
 * send content). A `herdr-link/1` envelope carried INSIDE that body is a
 * nested transport envelope, never a trusted inbound carrier: it is
 * deliberately NOT unwrapped here. `wrapperPresentationsFrom` names it as a
 * mis-send observation when it hides a closed packet for this dispatch
 * (S122-B-T01 / E2E-118).
 */
function inboundPayloadTexts(body: string): string[] {
  return [body];
}

/**
 * The JSON segments one payload text carries, in order: the whole text when it
 * parses as exactly one JSON value (a bare Result body), otherwise every
 * top-level brace span it carries (prose around fenced blocks stays prose).
 */
function payloadSegments(text: string): CarriedSpan[] {
  const whole = wholeJsonValue(text);
  if (whole !== undefined) return [{ ok: true, text: unfenced(text), value: whole }];
  return carriedSpans(text);
}

// ---------------------------------------------------------------------------
// Wrapper mis-send observation (S43-B-T01 / PO-S43-B-02)
// ---------------------------------------------------------------------------

/**
 * The closed wrapper shapes a delivery can carry a constructed packet inside.
 * The two CLI wrappers are mistakes of the SENDER's transport, never ProofLoop
 * schemas: the `{kind, payload}` request body and the canonical CLI result
 * envelope (`{ok, command, result, …}`). The third is a delivery whose Result
 * body repeated the `herdr-link/1` transport envelope: the inner envelope's
 * `message` is the peer's actual send content. The intake never unbundles any
 * of them into a trusted inbound record.
 */
export type SourceIntakeWrapperKind = 'kind_payload' | 'cli_envelope' | 'link_envelope';

/**
 * ONE real inbound delivery that presented a CLOSED packet for this branch ONLY
 * inside a wrapper. It is a pure observation of the delivery body: it is NOT a
 * record, it adds no fact, and the exactly-one dispatch + exactly-one inbound
 * counting is unchanged.
 */
export interface SourceIntakeWrapperPresentation extends SourceIntakeCorrespondence {
  readonly envelope_id: string;
  readonly wrapper: SourceIntakeWrapperKind;
  /** The closed carried packet kind the wrapper hid (`spv_result` | `spv_dispatch`). */
  readonly packet_kind: string;
}

/** The wrapper body's inner payload, or `undefined` when the value is no wrapper. */
function wrapperInnerPayload(value: unknown): { readonly wrapper: SourceIntakeWrapperKind; readonly inner: unknown } | undefined {
  const record = asRecord(value);
  if (record === undefined) return undefined;
  // A Result body that repeated the transport envelope: the inner `message` is
  // the peer's actual send content. An absent / non-JSON message is never
  // claimed as a wrapper mis-send (only a closed packet is named below).
  if (isLinkEnvelope(record)) {
    const inner = wholeJsonValue(record.message);
    return inner === undefined ? undefined : { wrapper: 'link_envelope', inner };
  }
  // The CLI request wrapper is EXACTLY `{kind, payload}`.
  if (isNonEmptyString(record.kind) && asRecord(record.payload) !== undefined && Object.keys(record).length === 2) {
    return { wrapper: 'kind_payload', inner: record.payload };
  }
  // The canonical CLI result envelope: `{ok, command, result, findings, …}`.
  if (typeof record.ok === 'boolean' && asRecord(record.command) !== undefined && 'result' in record) {
    return { wrapper: 'cli_envelope', inner: record.result };
  }
  return undefined;
}

/** The closed packet kinds a wrapper can hide (the SAME closed family validators). */
const WRAPPER_CARRIED_PACKETS: readonly (readonly [string, (value: unknown) => unknown])[] = [
  ['spv_result', validateSpvResultEnvelope],
  ['spv_dispatch', validateSpvDispatchEnvelope],
];

/**
 * The CLOSED packets this delivery presented ONLY inside a wrapper. Empty when
 * the delivery carries no wrapper, or when the wrapper's inner value does not
 * close as one of the known packets (a malformed inner body is never claimed as
 * a wrapper mis-send).
 */
function wrapperPresentationsFrom(body: string, envelope: SourceIntakeLinkEnvelope): SourceIntakeWrapperPresentation[] {
  const presentations: SourceIntakeWrapperPresentation[] = [];
  for (const payload of inboundPayloadTexts(body)) {
    for (const span of payloadSegments(payload)) {
      if (!span.ok) continue;
      const wrapper = wrapperInnerPayload(span.value);
      if (wrapper === undefined) continue;
      for (const [packetKind, validate] of WRAPPER_CARRIED_PACKETS) {
        // A repeated transport envelope is a Result-body mistake only; a nested
        // dispatch envelope is never named as this Result mis-send.
        if (wrapper.wrapper === 'link_envelope' && packetKind !== 'spv_result') continue;
        let packet: EntryRecord | undefined;
        try {
          packet = asRecord(validate(wrapper.inner));
        } catch {
          // not this closed packet kind
          continue;
        }
        if (packet === undefined) continue;
        const token = packet.actionToken;
        const candidateRef = packet.candidate_plan_ref;
        const stageId = packet.stage_id;
        const innerHead = asRecord(packet.git_basis)?.head;
        if (!isNonEmptyString(token) || !isNonEmptyString(candidateRef) || !isNonEmptyString(stageId) || !isNonEmptyString(innerHead)) continue;
        presentations.push({
          envelope_id: envelope.id,
          sender: envelope.from,
          wrapper: wrapper.wrapper,
          packet_kind: packetKind,
          dispatch_token: token,
          candidate_ref: candidateRef,
          git_head: innerHead,
          stage_id: stageId,
        });
        break;
      }
    }
  }
  return presentations;
}

/** One real inbound delivery PRESENTING exactly one closed SPV Result envelope becomes an inbound fact. */
export function inboundFactsFrom(
  body: string,
  envelope: SourceIntakeLinkEnvelope,
  knownDispatchTokens: readonly string[],
): SourceIntakeInboundInterpretation {
  const results: EntryRecord[] = [];
  const causes: string[] = [];
  const mentioned = new Set<string>();
  for (const payload of inboundPayloadTexts(body)) {
    for (const span of payloadSegments(payload)) {
      if (!span.ok) {
        // An unparseable segment owes the typed failure ONLY when it is a Result
        // PRESENTATION attempt: it names a known dispatch token AND carries the
        // closed Result's own `verdict` marker. A corrupt candidate-plan notice,
        // dispatch echo or ACK is not a presented Result and stays "no record".
        const carriedTokens = knownDispatchTokens.filter((token) => span.text.includes(token));
        if (carriedTokens.length === 0 || !RESULT_VERDICT_MARKER_RE.test(span.text)) continue;
        for (const token of carriedTokens) mentioned.add(token);
        causes.push(span.cause);
        continue;
      }
      const candidate = asRecord(span.value);
      const token = candidate !== undefined && typeof candidate.actionToken === 'string' ? candidate.actionToken : undefined;
      // PRESENTATION, not mention: only a closed-Result-SHAPED object (its own
      // `actionToken` field naming THIS branch's dispatch token, plus a `verdict`
      // field) can become — or fail to become — this call's record. A peer's
      // candidate-plan notice, dispatch echo, ACK or summary can carry the token
      // in a field and is still never a Result presentation.
      if (candidate === undefined || token === undefined || !('verdict' in candidate)) continue;
      if (!knownDispatchTokens.includes(token)) continue;
      try {
        results.push(validateSpvResultEnvelope(candidate));
      } catch (error) {
        mentioned.add(token);
        causes.push(resultEnvelopeCause(error));
      }
    }
  }
  // More than one closed Result in ONE delivery body keeps the pre-existing
  // duplicate semantics (no fact; a genuinely duplicate DELIVERY with its own
  // envelope id still reaches the intake owner as a real ambiguity).
  if (results.length > 1) return { outcome: 'not_a_record' };
  if (results.length === 0) {
    // Only a Result PRESENTATION that cannot be closed owes the typed failure; a
    // delivery that presents nothing (or mentions a token only in prose / in a
    // non-Result JSON) keeps the existing "no record" semantics.
    if (mentioned.size === 0) return { outcome: 'not_a_record' };
    const causeText = causes.length > 0 ? [...new Set(causes)].join('; ') : 'the presented segment is not a closed spv_result envelope';
    return {
      outcome: 'unreadable',
      code: 'INTAKE.UNREADABLE',
      reason: `the inbound delivery ${JSON.stringify(envelope.id)} presents dispatch token ${[...mentioned]
        .map((token) => JSON.stringify(token))
        .join(', ')} as a Result but it cannot become a closed SPV Result envelope (${causeText}) — a presented Result that cannot be closed is a typed unreadable source, never an empty record set`,
      tokens: [...mentioned],
    };
  }
  const result = results[0];
  const gitBasis = asRecord(result.git_basis);
  const head = gitBasis?.head;
  const missing: string[] = [];
  if (!isNonEmptyString(result.actionToken)) missing.push('actionToken');
  if (!isNonEmptyString(result.candidate_plan_ref)) missing.push('candidate_plan_ref');
  if (!isNonEmptyString(result.stage_id)) missing.push('stage_id');
  if (!isNonEmptyString(result.verdict)) missing.push('verdict');
  if (!isNonEmptyString(head)) missing.push('git_basis.head');
  if (missing.length > 0) {
    return {
      outcome: 'unreadable',
      code: 'INTAKE.UNREADABLE',
      reason: `the inbound delivery ${JSON.stringify(envelope.id)} carries a closed spv_result envelope without the required correspondence fields (${missing.join(', ')}) — a target source carrier that cannot close the Result correspondence is a typed unreadable source, never an empty record set`,
    };
  }
  return {
    outcome: 'record',
    facts: {
      kind: 'inbound',
      native_key: `inbound:${envelope.id}`,
      dispatch_token: result.actionToken as string,
      candidate_ref: result.candidate_plan_ref as string,
      verdict: result.verdict as string,
      git_head: head as string,
      stage_id: result.stage_id as string,
      sender: envelope.from,
    },
  };
}

/** A Result delivery corresponds to a dispatch only on the full declared correspondence. */
export function corresponds(dispatch: SourceIntakeDispatchFacts, delivered: SourceIntakeCorrespondence): boolean {
  return (
    dispatch.dispatch_token === delivered.dispatch_token &&
    dispatch.recipient === delivered.sender &&
    dispatch.git_head === delivered.git_head &&
    dispatch.candidate_ref === delivered.candidate_ref &&
    dispatch.stage_id === delivered.stage_id
  );
}

function isNativeFacts(value: unknown): value is SourceIntakeNativeFacts {
  const facts = asRecord(value);
  if (facts === undefined) return false;
  if (facts.kind !== 'dispatch' && facts.kind !== 'inbound') return false;
  for (const field of ['native_key', 'dispatch_token', 'candidate_ref', 'verdict', 'git_head', 'stage_id']) {
    if (!isNonEmptyString(facts[field])) return false;
  }
  if (!/^[0-9a-f]{40}$/.test(facts.git_head as string)) return false;
  if (facts.kind === 'dispatch') {
    return (
      isNonEmptyString(facts.candidate_digest) &&
      SHA256_RE.test(facts.candidate_digest) &&
      isNonEmptyString(facts.recipient)
    );
  }
  return isNonEmptyString(facts.sender);
}

/**
 * Closed replay outcome: the frozen native facts of this call's own branch, or
 * a typed unreadable source. A carried target-Result span that cannot become a
 * closed Result (PO-S41-A-03) is a typed failure of the whole replay — it is
 * never folded into a legal (possibly empty) fact set.
 */
export type SourceIntakeReplayResult =
  | {
      readonly ok: true;
      readonly facts: readonly SourceIntakeNativeFacts[];
      /**
       * Wrapper mis-send observations of THIS branch (S43-B-T01 / PO-S43-B-02):
       * deliveries that hid a closed packet inside a wrapper (CLI or repeated transport envelope). Observations
       * only — they add no fact and change no counting.
       */
      readonly wrapper_presentations: readonly SourceIntakeWrapperPresentation[];
      /**
       * Unreadable Result presentations of rounds THIS call does not close:
       * observations of abandoned/superseded rounds only — they add no fact, they
       * never become a record, and they are never this call's typed failure.
       */
      readonly out_of_focus_unreadable?: readonly { envelope_id: string; tokens: string[] }[];
    }
  | { readonly ok: false; readonly code: SourceIntakeErrorCode; readonly reason: string };

/**
 * Replay the active branch: the existing minimal capture entries FIRST (they are
 * the Host hook's frozen SUCCESSFUL-SEND facts, authoritative when the native
 * record of the same native id is bounded/truncated), then the native events,
 * deduped by native id. A capture entry never supplies an inbound fact (see
 * below). A genuinely distinct duplicate keeps its own id and therefore stays a
 * real duplicate for the intake owner.
 */
export function replaySessionFacts(
  branch: readonly EntryRecord[],
  projectRoot: string,
  /**
   * The ONE dispatch token THIS call closes (a publish's own `action_token`).
   *
   * A delivery that PRESENTS a Result for that token but cannot become a closed
   * envelope is a typed `INTAKE.UNREADABLE` — the anti-fabrication guard, kept
   * exactly as before. An unreadable presentation of some OTHER token is an
   * OBSERVATION of that abandoned round, never this call's source: a superseded
   * round whose transport mangled its envelope must not poison every later call
   * in the same session (the guard protects the token being accepted, not the
   * history around it). `undefined` keeps the pre-existing whole-branch rule.
   */
  focusToken?: string,
): SourceIntakeReplayResult {
  const byKey = new Map<string, SourceIntakeNativeFacts>();
  for (const entry of branch) {
    if (entry.type !== 'custom' || entry.customType !== SOURCE_INTAKE_CAPTURE_ENTRY_TYPE) continue;
    const data = entry.data;
    if (!isNativeFacts(data)) continue;
    // A capture entry may only preserve a SUCCESSFUL SEND. A capture entry that
    // claims `kind:'inbound'` is a COPY of a native event, never a new event:
    // S41 requires "只接受自身成功 send 与真实 inbound … 不能把旁支、compaction
    // summary、模型改写或 custom 条目副本当作新事件" and "真实 inbound 仍取自身原生
    // delivery". Such a copy therefore contributes no fact, no error and no known
    // dispatch token; the inbound record can only come from pass 2 below.
    if (data.kind !== 'dispatch') continue;
    if (!byKey.has(data.native_key)) byKey.set(data.native_key, data);
  }
  const sentByToolCallId = new Map<string, unknown>();
  for (const entry of branch) {
    const message = entryRecordMessage(entry);
    if (message?.role !== 'toolResult' || !SEND_TOOL_NAMES.has(String(message.toolName))) continue;
    if (message.isError === true) continue;
    const toolCallId = message.toolCallId;
    if (!isNonEmptyString(toolCallId)) continue;
    if (!sentByToolCallId.has(toolCallId)) sentByToolCallId.set(toolCallId, message.content);
  }
  // Pass 1 — the native sends of this branch (assistant tool call + its OWN
  // successful `{status:'sent', to}` result), deduped by native id.
  for (const entry of branch) {
    const message = entryRecordMessage(entry);
    if (message === undefined || message.role !== 'assistant') continue;
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      const call = asRecord(block);
      if (call === undefined || call.type !== 'toolCall' || !SEND_TOOL_NAMES.has(String(call.name))) continue;
      const toolCallId = call.id;
      if (!isNonEmptyString(toolCallId)) continue;
      const key = `dispatch:${toolCallId}`;
      if (byKey.has(key)) continue;
      const input = asRecord(call.arguments);
      const carried = input?.message;
      const recipient = input?.to;
      if (typeof carried !== 'string' || !isNonEmptyString(recipient)) continue;
      const sent = sentResultRecipient(sentByToolCallId.get(toolCallId));
      if (sent === undefined || sent !== recipient) continue;
      const dispatch = dispatchFactsFrom(carried, toolCallId, recipient, projectRoot);
      if (dispatch !== undefined) byKey.set(key, dispatch);
    }
  }
  // The dispatch tokens this branch knows (capture facts + native sends, in
  // branch order): only a delivery that LITERALLY carries one of them owes the
  // typed unreadable-carrier failure below.
  const knownDispatchTokens = [
    ...new Set([...byKey.values()].filter((facts) => facts.kind === 'dispatch').map((facts) => facts.dispatch_token)),
  ];
  // Wrapper mis-send observations of the SAME pass: a delivery that hides a
  // closed packet inside a CLI wrapper contributes NO record (counting is
  // unchanged) but is remembered so a missing-record rejection can name it.
  const wrapperPresentations: SourceIntakeWrapperPresentation[] = [];
  // Unreadable Result presentations of rounds this call does NOT close, observed
  // only (see the `focusToken` note above). Never records, never failures.
  const outOfFocusUnreadable: { envelope_id: string; tokens: string[] }[] = [];
  // Pass 2 — the real inbound deliveries. A delivery whose body literally
  // carries a known dispatch token but cannot become a closed Result is a
  // typed INTAKE.UNREADABLE (PO-S41-A-03), never a silently absent record.
  for (const entry of branch) {
    const message = entryRecordMessage(entry);
    if (message === undefined || message.role !== 'user') continue;
    const text = textOf(message);
    if (text === undefined) continue;
    const envelope = extractLinkEnvelope(text);
    if (envelope === undefined) continue;
    const key = `inbound:${envelope.id}`;
    if (byKey.has(key)) continue;
    const interpretation = inboundFactsFrom(envelope.message, envelope, knownDispatchTokens);
    if (interpretation.outcome === 'unreadable') {
      if (focusToken !== undefined && !(interpretation.tokens ?? []).includes(focusToken)) {
        // Out-of-focus: an abandoned/superseded round's mangled presentation.
        // Observed (never silently promoted into a record), and never this
        // call's typed failure.
        outOfFocusUnreadable.push({ envelope_id: envelope.id, tokens: [...(interpretation.tokens ?? [])] });
        continue;
      }
      return { ok: false, code: interpretation.code, reason: interpretation.reason };
    }
    if (interpretation.outcome === 'record') byKey.set(key, interpretation.facts);
    if (interpretation.outcome === 'not_a_record') {
      wrapperPresentations.push(...wrapperPresentationsFrom(envelope.message, envelope));
    }
  }
  return {
    ok: true,
    facts: [...byKey.values()],
    wrapper_presentations: wrapperPresentations,
    out_of_focus_unreadable: outOfFocusUnreadable,
  };
}

function entryRecordMessage(entry: EntryRecord): EntryRecord | undefined {
  if (entry.type !== 'message') return undefined;
  return asRecord(entry.message);
}

/** Project the frozen native facts onto the schema-v2 four-tuple source records. */
export function projectSourceRecords(facts: readonly SourceIntakeNativeFacts[]): SourceIntakeSessionRecord[] {
  const dispatches = facts.filter((entry): entry is SourceIntakeDispatchFacts => entry.kind === 'dispatch');
  const records: SourceIntakeSessionRecord[] = dispatches.map((dispatch) => ({
    kind: 'dispatch',
    dispatch_token: dispatch.dispatch_token,
    candidate_ref: dispatch.candidate_ref,
    candidate_digest: dispatch.candidate_digest,
    verdict: dispatch.verdict,
  }));
  for (const inbound of facts) {
    if (inbound.kind !== 'inbound') continue;
    const dispatch = dispatches.find((candidate) => corresponds(candidate, inbound));
    if (dispatch === undefined) continue;
    records.push({
      kind: 'inbound',
      dispatch_token: inbound.dispatch_token,
      candidate_ref: inbound.candidate_ref,
      candidate_digest: dispatch.candidate_digest,
      verdict: inbound.verdict,
    });
  }
  return records;
}

// ---------------------------------------------------------------------------
// Parent session parsing (read-only) + on-demand preparation
// ---------------------------------------------------------------------------

interface ParsedSession {
  readonly session_identity: string;
  readonly cwd: string;
  readonly branch: readonly EntryRecord[];
}

type ParsedSessionResult = { readonly ok: true; readonly value: ParsedSession } | { readonly ok: false; readonly code: SourceIntakeErrorCode; readonly reason: string };

function parseParentSession(raw: string, file: string): ParsedSessionResult {
  const lines = raw.split('\n').filter((line) => line.trim().length > 0);
  if (lines.length === 0) return failure('INTAKE.UNREADABLE', `the parent session source at ${JSON.stringify(file)} is empty (no session header)`);
  const parsed: unknown[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    try {
      parsed.push(JSON.parse(lines[index]));
    } catch {
      return failure('INTAKE.UNREADABLE', `cannot parse the parent session JSONL at ${JSON.stringify(file)} (line ${index + 1}: not JSON) — a parse failure is never an empty record set`);
    }
  }
  const header = asRecord(parsed[0]);
  if (header === undefined || header.type !== 'session') {
    return failure('INTAKE.UNREADABLE', `the parent session source at ${JSON.stringify(file)} does not start with a session header`);
  }
  if (!isNonEmptyString(header.id) || !isNonEmptyString(header.cwd)) {
    return failure('INTAKE.UNREADABLE', `the parent session header at ${JSON.stringify(file)} carries no session identity / cwd`);
  }
  return {
    ok: true,
    value: {
      session_identity: header.id,
      cwd: header.cwd,
      branch: selectActiveSessionBranch(parsed.slice(1)),
    },
  };
}

function writeSessionView(
  viewFile: string,
  sessionIdentity: string,
  projectRoot: string,
  records: readonly SourceIntakeSessionRecord[],
): { readonly ok: true } | { readonly ok: false; readonly code: SourceIntakeErrorCode; readonly reason: string } {
  const body = {
    schema_version: DERIVED_VIEW_SCHEMA_VERSION,
    session_identity: sessionIdentity,
    cwd: projectRoot,
    records,
  };
  const directory = path.dirname(viewFile);
  const temporary = path.join(
    directory,
    `.${path.basename(viewFile)}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    fs.mkdirSync(directory, { recursive: true });
  } catch {
    return failure('INTAKE.UNREADABLE', `cannot prepare the session root directory ${JSON.stringify(directory)} for this call's derived view`);
  }
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(body, null, 2)}\n`, 'utf8');
    fs.renameSync(temporary, viewFile);
    return { ok: true };
  } catch {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      // best effort only: a failed write leaves the previous view untouched and unused
    }
    return failure('INTAKE.UNREADABLE', `cannot persist this call's derived source view at ${JSON.stringify(viewFile)} — a failed write never falls back to a previous view`);
  }
}

// ---------------------------------------------------------------------------
// Worker Result provenance interlock (tech-spec/contracts.md §9.1
// `worker-result-provenance-interlock` / E2E-107, ADR-077)
//
// Transmission integrity only: "the object Brain accepts == the object Brain
// itself received over Link". It is NOT an independent-source witness and NOT a
// Herdr-Link-binding precondition (the retired U16 form): peer identity and what
// the Worker executed stay outside this check.
// ---------------------------------------------------------------------------

/**
 * ONE frozen original of a real inbound Link delivery that carried EXACTLY ONE
 * closed NORMAL per-task Worker Task Result.
 *
 * It is carried by the SAME existing `proofloop:source_intake_event` entry the
 * dispatch capture already uses: the entry freezes the delivered object bytes and
 * their canonical SHA-256 under the delivery's own native Link id. There is no
 * second ledger, no new durable fact kind, no MES fact and no new schema field.
 */
export interface SourceIntakeWorkerResultOriginal {
  readonly kind: 'worker_result';
  /** `inbound:<herdr-link/1 envelope id>` — the delivery's own native id. */
  readonly native_key: string;
  readonly result_id: string;
  /** The EXISTING `computeResultPayloadDigest` value of the delivered object. */
  readonly payload_digest: string;
  /** SHA-256 over `canonicalStringify(object)` — the exact delivered bytes. */
  readonly canonical_sha256: string;
  readonly stage_id: string;
  readonly slice_id: string;
  readonly task_id: string;
  readonly action_token: string;
  readonly git_basis_head: string;
  readonly git_basis_branch: string;
  readonly git_basis_worktree: string;
  /** The delivered object itself (closed-set; never re-shaped by this module). */
  readonly result: Readonly<Record<string, unknown>>;
}

/** Canonical SHA-256 of one carried object's own bytes. */
function canonicalObjectDigest(object: unknown): string {
  return crypto.createHash('sha256').update(canonicalStringify(object), 'utf8').digest('hex');
}

function workerResultOriginalOf(
  validated: ValidatedWorkerTaskResult,
  object: Readonly<Record<string, unknown>>,
  nativeKey: string,
): SourceIntakeWorkerResultOriginal {
  return {
    kind: 'worker_result',
    native_key: nativeKey,
    result_id: validated.resultId,
    payload_digest: computeResultPayloadDigest(validated),
    canonical_sha256: canonicalObjectDigest(object),
    stage_id: validated.stageId,
    slice_id: validated.sliceId,
    task_id: String(validated.taskId),
    action_token: validated.actionToken,
    git_basis_head: validated.gitBasis.head,
    git_basis_branch: validated.gitBasis.branch,
    git_basis_worktree: validated.gitBasis.worktree,
    result: object,
  };
}

/**
 * Every legal NORMAL per-task Worker Result original carried by ONE inbound
 * delivery body. The SAME closed `validateWorkerTaskResult` seam decides what is
 * an original; MES_MAINTENANCE and taskless (slice-ready / repair) Results never
 * travel this interlock (§9.1 boundary) and are therefore never collected.
 */
export function workerResultOriginalsFrom(message: string, nativeKey: string): SourceIntakeWorkerResultOriginal[] {
  const originals: SourceIntakeWorkerResultOriginal[] = [];
  for (const carried of carriedObjects(message)) {
    const object = asRecord(carried);
    if (object === undefined) continue;
    if (object.executionMode !== 'NORMAL') continue;
    if (!isNonEmptyString(object.taskId)) continue;
    let validated: ValidatedWorkerTaskResult;
    try {
      validated = validateWorkerTaskResult(object);
    } catch {
      // Not a closed Worker Result: the SPV/intake owner decides what that means.
      continue;
    }
    if (validated.subShape !== 'task' || validated.taskId === undefined) continue;
    originals.push(workerResultOriginalOf(validated, object, nativeKey));
  }
  return originals;
}

/** The delivery's OWN single legal original, or `undefined` when it carries none/several (the Host freezes only the unique one). */
export function soleWorkerResultOriginalFrom(message: string, nativeKey: string): SourceIntakeWorkerResultOriginal | undefined {
  const originals = workerResultOriginalsFrom(message, nativeKey);
  return originals.length === 1 ? originals[0] : undefined;
}

/** Whole inbound delivery text → its unique legal Worker Result original (native id = the Link envelope id). */
export function inboundDeliveryWorkerResultOriginal(text: string): SourceIntakeWorkerResultOriginal | undefined {
  const envelope = extractLinkEnvelope(text);
  if (envelope === undefined) return undefined;
  return soleWorkerResultOriginalFrom(envelope.message, `inbound:${envelope.id}`);
}

/**
 * The interlock judges NORMAL per-task Results only (§9.1 boundary): a
 * MES_MAINTENANCE Result and a taskless (slice-ready / repair) Result never
 * travel it, so an inbound delivery carrying one is not this call's case.
 */
function attemptedNormalTaskResult(object: Readonly<Record<string, unknown>>): boolean {
  return object.executionMode === 'NORMAL' && isNonEmptyString(object.taskId);
}

/**
 * The round THIS accept call closes: the submitted `resultId` plus the current
 * Slice-lane `actionToken`. This reuses the existing out-of-focus semantics the
 * SPV replay already owns (`replaySessionFacts`'s `focusToken`): a presentation
 * that names NEITHER member belongs to an abandoned/superseded round, so it is
 * observed and never promoted into this call's typed failure. ONE matching
 * member keeps a delivery in focus, so a half-rewritten carrier still fails
 * closed. No second source index is introduced.
 */
export interface SourceIntakeWorkerResultFocus {
  readonly resultId: string;
  readonly actionToken: string;
}

/**
 * What ONE inbound delivery text is, for the provenance interlock:
 *  - `not_a_delivery` — no inbound Link marker at all.
 *  - `no_result` — a readable delivery carrying no NORMAL per-task Result
 *    attempt (a dispatch, a taskless / maintenance Result, prose): not this
 *    interlock's case.
 *  - `original` — the delivery's own single legal Worker Result original.
 *  - `illegal` — a delivery IS present but cannot yield a legal original: an
 *    unreadable herdr-link/1 envelope, a malformed / non-legal NORMAL per-task
 *    Result, or several originals in one delivery. This is the fail-closed
 *    edge: a real Link that carries a broken original must NEVER collapse into
 *    the `no_link_context` library seam (E2E-107).
 *  - `other_round` — a readable delivery whose NORMAL per-task attempt belongs
 *    to ANOTHER round: it names NEITHER focus member, or its only same-lane
 *    attempt declares its own explicit valid `resultId` (a retry round rewrites
 *    the replay key but keeps the lane token). Either way it is an observation
 *    of a superseded round and never this call's typed failure.
 */
type InboundWorkerResultDelivery =
  | { readonly state: 'not_a_delivery' }
  | { readonly state: 'no_result' }
  | { readonly state: 'original'; readonly original: SourceIntakeWorkerResultOriginal }
  | { readonly state: 'other_round'; readonly native_key: string }
  | { readonly state: 'illegal'; readonly code: SourceIntakeErrorCode; readonly reason: string };

/**
 * A carried attempt's OWN replay key, when it declares one the closed Worker
 * Result validator would accept (non-empty, no control characters). It is the
 * only member that separates a superseded retry round's attempt — which rewrote
 * `resultId` but kept the lane `actionToken` — from THIS call's broken original;
 * a missing or invalid key stays in focus and fails closed.
 */
function explicitWorkerResultId(object: Readonly<Record<string, unknown>>): string | undefined {
  const value = object.resultId;
  if (!isNonEmptyString(value)) return undefined;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) return undefined;
  }
  return value;
}

function classifyInboundWorkerResultDelivery(text: string, focus: SourceIntakeWorkerResultFocus): InboundWorkerResultDelivery {
  if (!text.includes(INBOUND_MARKER)) return { state: 'not_a_delivery' };
  const envelope = extractLinkEnvelope(text);
  if (envelope === undefined) {
    return {
      state: 'illegal',
      code: 'INTAKE.UNREADABLE',
      reason: 'an inbound herdr-link delivery is present but its herdr-link/1 envelope is not readable — the delivered object is not determined, so this is never the no-Link library seam',
    };
  }
  const nativeKey = `inbound:${envelope.id}`;
  const originals = workerResultOriginalsFrom(envelope.message, nativeKey);
  if (originals.length > 1) {
    return {
      state: 'illegal',
      code: 'INTAKE.RECORD_AMBIGUOUS',
      reason: `inbound delivery ${JSON.stringify(nativeKey)} carries ${originals.length} Worker Result originals — one delivery freezes exactly one object, so the delivered original is not determined`,
    };
  }
  if (originals.length === 1) return { state: 'original', original: originals[0] };
  const carried = carriedObjects(envelope.message)
    .map((value) => asRecord(value))
    .filter((value): value is Record<string, unknown> => value !== undefined);
  const namesThisResult = carried.some((object) => object.resultId === focus.resultId);
  // Only the interlock's own case counts: a maintenance / taskless delivery is
  // never pulled into focus by the lane token it happens to carry.
  const sameLaneAttempts = carried.filter(
    (object) => attemptedNormalTaskResult(object) && object.actionToken === focus.actionToken,
  );
  const namesThisActionToken = sameLaneAttempts.length > 0;
  const attempted = carried.some(attemptedNormalTaskResult);
  if (!namesThisResult && !namesThisActionToken) {
    // Neither focus member names this call: this is another round's delivery.
    if (attempted) return { state: 'other_round', native_key: nativeKey };
    return { state: 'no_result' };
  }
  // A retry round rewrites its replay key but keeps the lane token, so the lane
  // token alone cannot tell that superseded round's mangled attempt from THIS
  // call's broken original. When the delivery's only in-focus-looking member is
  // a same-lane attempt that declares its OWN explicit valid `resultId`, the
  // attempt belongs to that other round: observed, never promoted into this
  // call's typed failure. A missing or invalid key — and a same-lane attempt
  // that itself names the current resultId — stays this call's case and keeps
  // failing closed.
  if (!namesThisResult && sameLaneAttempts.every((object) => explicitWorkerResultId(object) !== undefined)) {
    return { state: 'other_round', native_key: nativeKey };
  }
  return {
    state: 'illegal',
    code: 'INTAKE.RECORD_MISSING',
    reason: `inbound delivery ${JSON.stringify(nativeKey)} carries a NORMAL per-task Worker Result attempt that is not the closed legal original (it does not pass the same Worker Result validator) — a broken delivered original is a typed no-write, never the no-Link library seam`,
  };
}

const FROZEN_WORKER_RESULT_STRING_FIELDS = [
  'native_key',
  'result_id',
  'stage_id',
  'slice_id',
  'task_id',
  'action_token',
  'git_basis_head',
  'git_basis_branch',
  'git_basis_worktree',
] as const;

/** Read ONE frozen capture entry back as an original (closed shape; `undefined` when the entry is not one). */
function frozenWorkerResultOriginal(data: unknown): SourceIntakeWorkerResultOriginal | undefined {
  const record = asRecord(data);
  if (record === undefined || record.kind !== 'worker_result') return undefined;
  const result = asRecord(record.result);
  if (result === undefined) return undefined;
  for (const field of FROZEN_WORKER_RESULT_STRING_FIELDS) {
    if (!isNonEmptyString(record[field])) return undefined;
  }
  if (!SHA256_RE.test(String(record.payload_digest)) || !SHA256_RE.test(String(record.canonical_sha256))) return undefined;
  const value = (field: (typeof FROZEN_WORKER_RESULT_STRING_FIELDS)[number]): string => String(record[field]);
  return {
    kind: 'worker_result',
    native_key: value('native_key'),
    result_id: value('result_id'),
    payload_digest: String(record.payload_digest),
    canonical_sha256: String(record.canonical_sha256),
    stage_id: value('stage_id'),
    slice_id: value('slice_id'),
    task_id: value('task_id'),
    action_token: value('action_token'),
    git_basis_head: value('git_basis_head'),
    git_basis_branch: value('git_basis_branch'),
    git_basis_worktree: value('git_basis_worktree'),
    result,
  };
}

/**
 * Resolution of the frozen original for ONE submitted `resultId` against THIS
 * call's own parent session branch:
 *  - `no_link_context` — no parent session addresses this root, or this branch
 *    received no Worker Result over Link at all. The interlock does not apply
 *    (library seam / pure fixture paths are exactly this case, so the
 *    adapter↔library equivalence of E2E-33 / STATIC-41 is preserved).
 *    A delivery of ANOTHER round is an observation of that superseded round: it
 *    never becomes this call's failure, and it keeps the branch Link-carrying
 *    (so a current `resultId` with no original is RECORD_MISSING, not absent).
 *  - `resolved` — exactly one distinct original for that `resultId`.
 *  - `unresolved` — a Link-carrying branch that cannot answer: no original for
 *    the submitted `resultId` (rewritten identity), several CONFLICTING originals,
 *    an unreadable/tampered frozen entry, or an unusable locator. The caller
 *    fails closed typed before any durable write and names the missing input.
 */
export type SourceIntakeWorkerResultProvenance =
  | {
      readonly state: 'no_link_context';
      /**
       * WHAT made this branch unable to answer. The accept path treats every
       * cause as "the interlock does not apply to this library seam"; the
       * explicit read entry (S122-C-T01) must name the cause instead, so the
       * one resolver exposes it here rather than letting a caller parse reasons.
       */
      readonly cause: 'no_parent_session' | 'foreign_workspace' | 'no_original';
      readonly reason: string;
    }
  | { readonly state: 'resolved'; readonly original: SourceIntakeWorkerResultOriginal }
  | { readonly state: 'unresolved'; readonly code: SourceIntakeErrorCode; readonly reason: string };

export function resolveWorkerResultProvenance(
  projectRoot: string,
  focus: SourceIntakeWorkerResultFocus,
  env: SourceIntakeEnv = process.env,
): SourceIntakeWorkerResultProvenance {
  const resolvedRoot = path.resolve(projectRoot);
  const sessionFile = env[SOURCE_INTAKE_PARENT_SESSION_FILE_ENV];
  const sessionIdentity = env[SOURCE_INTAKE_PARENT_SESSION_ID_ENV];
  if (!isNonEmptyString(sessionFile) || !isNonEmptyString(sessionIdentity)) {
    return {
      state: 'no_link_context',
      cause: 'no_parent_session',
      reason: `no parent session context (${SOURCE_INTAKE_PARENT_SESSION_FILE_ENV} / ${SOURCE_INTAKE_PARENT_SESSION_ID_ENV}) — the original is never read from a workspace "latest session"`,
    };
  }
  const resolvedFile = path.resolve(sessionFile);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(resolvedFile);
  } catch {
    return { state: 'unresolved', code: 'INTAKE.UNREADABLE', reason: `cannot stat the parent session source at ${JSON.stringify(resolvedFile)}` };
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    return { state: 'unresolved', code: 'INTAKE.NOT_REGULAR', reason: `the parent session source at ${JSON.stringify(resolvedFile)} is not a regular non-symlink file` };
  }
  const resolvedSessionRoot = path.dirname(resolvedFile);
  let realFile: string;
  let realRoot: string;
  try {
    realFile = fs.realpathSync(resolvedFile);
    realRoot = fs.realpathSync(resolvedSessionRoot);
  } catch {
    return { state: 'unresolved', code: 'INTAKE.OUTSIDE_SESSION_ROOT', reason: `cannot resolve realpaths of the parent session source / session root: ${resolvedFile}` };
  }
  if (!isInside(realFile, realRoot)) {
    return { state: 'unresolved', code: 'INTAKE.OUTSIDE_SESSION_ROOT', reason: `the parent session source ${JSON.stringify(resolvedFile)} is outside its session root ${JSON.stringify(resolvedSessionRoot)}` };
  }
  let raw: string;
  try {
    raw = fs.readFileSync(resolvedFile, 'utf8');
  } catch {
    return { state: 'unresolved', code: 'INTAKE.UNREADABLE', reason: `cannot read the parent session source at ${JSON.stringify(resolvedFile)}` };
  }
  const parsed = parseParentSession(raw, resolvedFile);
  if (!parsed.ok) return { state: 'unresolved', code: parsed.code, reason: parsed.reason };
  if (parsed.value.session_identity !== sessionIdentity) {
    return {
      state: 'unresolved',
      code: 'INTAKE.SESSION_IDENTITY_MISMATCH',
      reason: `the parent session header identity ${JSON.stringify(parsed.value.session_identity)} does not equal the parent context identity ${JSON.stringify(sessionIdentity)}`,
    };
  }
  // A session recorded in another cwd IS another workspace's session (the same
  // rule the on-demand source owns), so it never carries this root's Link chain.
  if (path.resolve(parsed.value.cwd) !== resolvedRoot) {
    return {
      state: 'no_link_context',
      cause: 'foreign_workspace',
      reason: `the parent session header cwd ${JSON.stringify(parsed.value.cwd)} is not this accept root ${JSON.stringify(resolvedRoot)} — another workspace's session never carries this root's Link chain`,
    };
  }
  const originals: SourceIntakeWorkerResultOriginal[] = [];
  // Deliveries of OTHER rounds that this branch still carries. They never
  // become this call's source or failure, but they DO prove the branch really
  // is Link-carrying, so a missing original for the submitted resultId stays a
  // typed `INTAKE.RECORD_MISSING` instead of degrading to the library seam.
  const otherRoundDeliveries: string[] = [];
  for (const entry of parsed.value.branch) {
    if (entry.type === 'custom' && entry.customType === SOURCE_INTAKE_CAPTURE_ENTRY_TYPE) {
      const data = asRecord(entry.data);
      if (data === undefined || data.kind !== 'worker_result') continue;
      const original = frozenWorkerResultOriginal(data);
      if (original === undefined) {
        return { state: 'unresolved', code: 'INTAKE.UNREADABLE', reason: `the frozen worker_result original entry in ${JSON.stringify(resolvedFile)} is not a readable original (its own closed shape is incomplete)` };
      }
      // A frozen entry whose declared digest no longer matches its own bytes was
      // rewritten after the freeze: it can never witness the delivery.
      const recomputed = canonicalObjectDigest(original.result);
      if (recomputed !== original.canonical_sha256) {
        return {
          state: 'unresolved',
          code: 'INTAKE.UNREADABLE',
          reason: `the frozen worker_result original ${JSON.stringify(original.native_key)} declares canonical SHA-256 ${original.canonical_sha256} but its own bytes hash to ${recomputed} — a rewritten original never becomes a source`,
        };
      }
      originals.push(original);
      continue;
    }
    const message = entryRecordMessage(entry);
    if (message === undefined || message.role !== 'user') continue;
    const text = textOf(message);
    if (text === undefined) continue;
    const delivery = classifyInboundWorkerResultDelivery(text, focus);
    if (delivery.state === 'illegal') {
      // The delivery exists and names THIS call, but its original is not legal:
      // fail closed typed BEFORE any durable write instead of falling back to
      // no_link_context.
      return { state: 'unresolved', code: delivery.code, reason: delivery.reason };
    }
    if (delivery.state === 'other_round') {
      // A superseded round's attempt: observed only, never this call's failure.
      otherRoundDeliveries.push(delivery.native_key);
      continue;
    }
    if (delivery.state === 'original') originals.push(delivery.original);
  }
  if (originals.length === 0 && otherRoundDeliveries.length === 0) {
    return {
      state: 'no_link_context',
      cause: 'no_original',
      reason: `this call's own branch carries no inbound Link Worker Result original — the interlock applies only where the Result really arrived over Link`,
    };
  }
  const frozenIds = [...new Set(originals.map((original) => original.result_id))];
  const otherRounds =
    otherRoundDeliveries.length === 0
      ? ''
      : `; it also carried other rounds' deliveries (${JSON.stringify(otherRoundDeliveries)}) that are not this call's source`;
  const matches = originals.filter((original) => original.result_id === focus.resultId);
  const distinct = new Map<string, SourceIntakeWorkerResultOriginal>();
  for (const match of matches) {
    if (!distinct.has(match.canonical_sha256)) distinct.set(match.canonical_sha256, match);
  }
  if (matches.length === 0) {
    return {
      state: 'unresolved',
      code: 'INTAKE.RECORD_MISSING',
      reason: `no frozen Worker Result original with resultId ${JSON.stringify(focus.resultId)} on this call's own branch (this branch froze ${JSON.stringify(frozenIds)}${otherRounds}) — a rewritten identity is never the delivered original`,
    };
  }
  if (distinct.size > 1) {
    return {
      state: 'unresolved',
      code: 'INTAKE.RECORD_AMBIGUOUS',
      reason: `resultId ${JSON.stringify(focus.resultId)} has ${distinct.size} CONFLICTING frozen originals on this call's own branch (${JSON.stringify(matches.map((match) => match.native_key))}) — the delivered object is not determined`,
    };
  }
  return { state: 'resolved', original: [...distinct.values()][0] };
}

/**
 * S122-C-T01 — the explicit read entry's resolution of ONE frozen Worker Result
 * original (contracts §9.1 `worker-result-original-read`).
 *
 * It reuses `resolveWorkerResultProvenance` verbatim — the SAME root / session
 * branch / identity / canonical-digest verification the accept provenance
 * interlock performs — and adds only the read-entry obligations:
 *  - every `no_link_context` cause becomes a NAMED refusal (an explicit read has
 *    no "not applicable" library seam);
 *  - the delivered original must have been sent under the CURRENT authorization
 *    this call presents (`action_token`): an expired/superseded authorization
 *    never retrieves the delivery;
 *  - the frozen entry's own payload digest is recomputed through the existing
 *    Result seam, so the returned canonical content and digests are the
 *    delivered ones.
 * It writes NOTHING: no session view, no MES fact, no Git object.
 */
export interface WorkerResultOriginalReadValue {
  readonly delivery: {
    readonly native_key: string;
    readonly result_id: string;
    readonly payload_digest: string;
    readonly canonical_sha256: string;
  };
  readonly original: Readonly<Record<string, unknown>>;
}

export type WorkerResultOriginalReadResult =
  | { readonly ok: true; readonly value: WorkerResultOriginalReadValue }
  | { readonly ok: false; readonly code: SourceIntakeErrorCode; readonly reason: string };

export function readWorkerResultOriginal(
  projectRoot: string,
  focus: SourceIntakeWorkerResultFocus,
  env: SourceIntakeEnv = process.env,
): WorkerResultOriginalReadResult {
  const provenance = resolveWorkerResultProvenance(projectRoot, focus, env);
  if (provenance.state === 'no_link_context') {
    const code: SourceIntakeErrorCode =
      provenance.cause === 'foreign_workspace'
        ? 'INTAKE.CWD_MISMATCH'
        : provenance.cause === 'no_parent_session'
          ? 'INTAKE.NO_LOCATOR'
          : 'INTAKE.RECORD_MISSING';
    return { ok: false, code, reason: provenance.reason };
  }
  if (provenance.state === 'unresolved') {
    return { ok: false, code: provenance.code, reason: provenance.reason };
  }
  const original = provenance.original;
  if (original.action_token !== focus.actionToken) {
    return {
      ok: false,
      code: 'INTAKE.RECORD_FACT_MISMATCH',
      reason: `the frozen original ${JSON.stringify(original.native_key)} for resultId ${JSON.stringify(focus.resultId)} was delivered under a different Slice-lane authorization than the one this read presents — an expired or foreign authorization never retrieves the delivery`,
    };
  }
  let payloadDigest: string;
  try {
    payloadDigest = computeResultPayloadDigest(validateWorkerTaskResult(original.result));
  } catch {
    return {
      ok: false,
      code: 'INTAKE.UNREADABLE',
      reason: `the frozen original ${JSON.stringify(original.native_key)} no longer passes the Worker Result validator — its canonical content cannot be returned as a directly acceptable original`,
    };
  }
  if (payloadDigest !== original.payload_digest) {
    return {
      ok: false,
      code: 'INTAKE.UNREADABLE',
      reason: `the frozen original ${JSON.stringify(original.native_key)} declares payload digest ${original.payload_digest} but its own bytes derive ${payloadDigest} — a rewritten original never becomes a source`,
    };
  }
  return {
    ok: true,
    value: {
      delivery: {
        native_key: original.native_key,
        result_id: original.result_id,
        payload_digest: original.payload_digest,
        canonical_sha256: original.canonical_sha256,
      },
      original: original.result,
    },
  };
}

/** One named member of the interlock's byte comparison (never a generic "invalid"). */
export interface WorkerResultProvenanceMismatch {
  readonly member: 'resultId' | 'payload' | 'stageSlice' | 'taskId' | 'actionToken' | 'gitBasis';
  /**
   * S122-C-T01 boundary: the FIRST differing member PATH inside the closed
   * object (e.g. `payload.summary`, `payload.changedFiles[0]`), or the missing
   * member. It is a locator only — the refusal never echoes the delivered text.
   */
  readonly path?: string;
  readonly detail: string;
}

/**
 * The FIRST member path at which two closed JSON values differ (member locator
 * only; no delivered value is ever echoed by the refusal).
 */
function firstDifferingPath(original: unknown, submitted: unknown, prefix: string): string | undefined {
  const originalRecord = isRecordObject(original) ? original : undefined;
  const submittedRecord = isRecordObject(submitted) ? submitted : undefined;
  if (originalRecord !== undefined && submittedRecord !== undefined) {
    const keys = [...new Set([...Object.keys(originalRecord), ...Object.keys(submittedRecord)])].sort();
    for (const key of keys) {
      const next = `${prefix}.${key}`;
      if (!(key in originalRecord)) return `${next} (not in the delivered original)`;
      if (!(key in submittedRecord)) return `${next} (missing from the submitted Result)`;
      const nested = firstDifferingPath(originalRecord[key], submittedRecord[key], next);
      if (nested !== undefined) return nested;
    }
    return undefined;
  }
  if (Array.isArray(original) && Array.isArray(submitted)) {
    const length = Math.max(original.length, submitted.length);
    for (let index = 0; index < length; index += 1) {
      const next = `${prefix}[${index}]`;
      if (index >= original.length) return `${next} (not in the delivered original)`;
      if (index >= submitted.length) return `${next} (missing from the submitted Result)`;
      const nested = firstDifferingPath(original[index], submitted[index], next);
      if (nested !== undefined) return nested;
    }
    return undefined;
  }
  if (canonicalStringify(original) === canonicalStringify(submitted)) return undefined;
  return prefix.length > 0 ? prefix : '(root)';
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Compare the submitted Worker Result against the frozen original it claims:
 * canonical bytes first (digest equality is the pass), then the named binding
 * members so a refusal says WHICH member the acceptance would have rewritten.
 */
export function compareWorkerResultToFrozenOriginal(
  original: SourceIntakeWorkerResultOriginal,
  submitted: Readonly<Record<string, unknown>>,
  validated: ValidatedWorkerTaskResult,
): WorkerResultProvenanceMismatch | undefined {
  const submittedDigest = canonicalObjectDigest(submitted);
  if (submittedDigest === original.canonical_sha256) return undefined;
  // Named member order is binding-first: the payload digest covers the identity
  // members too, so it is reported only when no single member explains the gap.
  if (validated.resultId !== original.result_id) {
    return {
      member: 'resultId',
      detail: `submitted resultId ${JSON.stringify(validated.resultId)} is not the delivered ${JSON.stringify(original.result_id)}`,
    };
  }
  if (validated.stageId !== original.stage_id || validated.sliceId !== original.slice_id) {
    return {
      member: 'stageSlice',
      detail: `submitted ${validated.stageId}/${validated.sliceId} is not the delivered ${original.stage_id}/${original.slice_id}`,
    };
  }
  if (validated.taskId !== original.task_id) {
    return {
      member: 'taskId',
      detail: `submitted taskId ${JSON.stringify(validated.taskId)} is not the delivered ${JSON.stringify(original.task_id)}`,
    };
  }
  if (validated.actionToken !== original.action_token) {
    return { member: 'actionToken', detail: 'the submitted actionToken is not the delivered token' };
  }
  if (
    validated.gitBasis.head !== original.git_basis_head ||
    validated.gitBasis.branch !== original.git_basis_branch ||
    validated.gitBasis.worktree !== original.git_basis_worktree
  ) {
    return {
      member: 'gitBasis',
      detail: `submitted Git basis ${validated.gitBasis.head}/${validated.gitBasis.branch}/${validated.gitBasis.worktree} is not the delivered ${original.git_basis_head}/${original.git_basis_branch}/${original.git_basis_worktree}`,
    };
  }
  const payloadDigest = computeResultPayloadDigest(validated);
  const firstPath = firstDifferingPath(original.result, submitted, 'payload');
  if (payloadDigest !== original.payload_digest) {
    return {
      member: 'payload',
      ...(firstPath === undefined ? {} : { path: firstPath }),
      detail: `submitted payload digest ${payloadDigest} is not the delivered ${original.payload_digest}`,
    };
  }
  return {
    member: 'payload',
    ...(firstPath === undefined ? {} : { path: firstPath }),
    detail: `the submitted Worker Result bytes (${submittedDigest}) are not the delivered bytes (${original.canonical_sha256})`,
  };
}

/** The validated parent Host session original: identity, root and active branch. */
export interface ParentSessionSource {
  readonly session_id: string;
  readonly project_root: string;
  readonly session_root: string;
  readonly file: string;
  readonly branch: readonly Record<string, unknown>[];
}

export type ParentSessionSourceRead =
  | { readonly ok: true; readonly value: ParentSessionSource }
  | { readonly ok: false; readonly code: SourceIntakeErrorCode; readonly reason: string };

/**
 * Read the parent Pi session's own native branch with the SAME locator /
 * root-bound / identity / cwd judgments the source intake uses. Addressing
 * only: no source record is derived here. A missing locator keeps the intake
 * `INTAKE.NO_LOCATOR` shape so a caller can distinguish "no Host session
 * context" from a present but unreadable original.
 */
export function readParentSessionSource(projectRoot: string, env: SourceIntakeEnv): ParentSessionSourceRead {
  const resolvedRoot = path.resolve(projectRoot);
  const sessionFile = env[SOURCE_INTAKE_PARENT_SESSION_FILE_ENV];
  const sessionIdentity = env[SOURCE_INTAKE_PARENT_SESSION_ID_ENV];
  if (!isNonEmptyString(sessionFile) || !isNonEmptyString(sessionIdentity)) {
    return failure(
      'INTAKE.NO_LOCATOR',
      `no parent session context in the process/Host context (env ${SOURCE_INTAKE_PARENT_SESSION_FILE_ENV} / ${SOURCE_INTAKE_PARENT_SESSION_ID_ENV}) — the source never comes from a workspace "latest session"`,
    );
  }
  const resolvedFile = path.resolve(sessionFile);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(resolvedFile);
  } catch {
    return failure('INTAKE.UNREADABLE', `cannot stat the parent session source at ${JSON.stringify(resolvedFile)}`);
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    return failure('INTAKE.NOT_REGULAR', `the parent session source at ${JSON.stringify(resolvedFile)} is not a regular non-symlink file`);
  }
  // The session record must live inside its own Host session root (root-bound
  // addressing; a path that escapes it is never this call's source).
  const resolvedSessionRoot = path.dirname(resolvedFile);
  let realFile: string;
  let realRoot: string;
  try {
    realFile = fs.realpathSync(resolvedFile);
    realRoot = fs.realpathSync(resolvedSessionRoot);
  } catch {
    return failure('INTAKE.OUTSIDE_SESSION_ROOT', `cannot resolve realpaths of the parent session source / session root: ${resolvedFile}`);
  }
  if (!isInside(realFile, realRoot)) {
    return failure('INTAKE.OUTSIDE_SESSION_ROOT', `the parent session source ${JSON.stringify(resolvedFile)} is outside its session root ${JSON.stringify(resolvedSessionRoot)}`);
  }
  let raw: string;
  try {
    raw = fs.readFileSync(resolvedFile, 'utf8');
  } catch {
    return failure('INTAKE.UNREADABLE', `cannot read the parent session source at ${JSON.stringify(resolvedFile)}`);
  }
  const parsed = parseParentSession(raw, resolvedFile);
  if (!parsed.ok) return parsed;
  // Strict header identity equality: the expected parent identity is never
  // re-filled from the file.
  if (parsed.value.session_identity !== sessionIdentity) {
    return failure(
      'INTAKE.SESSION_IDENTITY_MISMATCH',
      `the parent session header identity ${JSON.stringify(parsed.value.session_identity)} does not equal the parent context identity ${JSON.stringify(sessionIdentity)}`,
    );
  }
  // A session recorded in another cwd is by construction another workspace's
  // session, so it is never this root's source.
  if (path.resolve(parsed.value.cwd) !== resolvedRoot) {
    return failure(
      'INTAKE.CWD_MISMATCH',
      `the parent session header cwd ${JSON.stringify(parsed.value.cwd)} does not equal the project root ${JSON.stringify(resolvedRoot)}`,
    );
  }
  return {
    ok: true,
    value: {
      session_id: parsed.value.session_identity,
      project_root: resolvedRoot,
      session_root: resolvedSessionRoot,
      file: resolvedFile,
      branch: parsed.value.branch,
    },
  };
}

// ---------------------------------------------------------------------------
// S131-A-T01 — native SPV / Stage Reviewer receipt receive projection.
//
// SPV and Stage Reviewer results arrive as native `herdr-link/1` deliveries in
// Brain's own active branch. This read-only projection binds each receipt to a
// SUCCESSFUL original dispatch on that same branch (family owner validate +
// exact family correspondence), then hands the VERIFIED result identity to the
// shared `deriveVerifiedResultTimeGuidance` projection. It writes nothing: a
// replay / side branch / failed send / wrapper / restatement never becomes a
// new arrival, and reopening the session re-derives the same output from the
// original dispatch + original receipt bytes.
// ---------------------------------------------------------------------------

export type NativeResultReceiveKind = 'spv_result' | 'review_result_envelope';

export interface NativeResultReceiveAccepted {
  readonly status: 'accepted';
  readonly envelope_id: string;
  readonly result_kind: NativeResultReceiveKind;
  readonly verdict: string;
  readonly scope: ResultTimeGuidanceScope;
  readonly guidance?: ResultTimeGuidance;
  readonly diagnostic?: ResultTimeGuidanceDiagnostic;
}

export interface NativeResultReceiveRejected {
  readonly status: 'rejected';
  readonly envelope_id: string;
  readonly code: string;
  readonly message: string;
  readonly result_kind?: NativeResultReceiveKind;
  readonly verdict?: string;
  readonly scope?: ResultTimeGuidanceScope;
  readonly mismatch_fields?: readonly string[];
}

export interface NativeResultReceiveReplay {
  readonly status: 'replay';
  readonly envelope_id: string;
  readonly result_kind?: NativeResultReceiveKind;
}

export interface NativeResultReceiveNotResult {
  readonly status: 'not_a_result';
}

export type NativeResultReceiveOutcome =
  | NativeResultReceiveAccepted
  | NativeResultReceiveRejected
  | NativeResultReceiveReplay
  | NativeResultReceiveNotResult;

export interface NativeResultReceiveRecord {
  readonly message_id?: string;
  readonly envelope_id: string;
  readonly outcome: NativeResultReceiveOutcome;
}

export type NativeResultReceivesRead =
  | { readonly ok: true; readonly session_id: string; readonly receives: readonly NativeResultReceiveRecord[] }
  | { readonly ok: false; readonly code: SourceIntakeErrorCode; readonly reason: string };

interface NativeOriginalDispatch {
  readonly native_key: string;
  readonly kind: 'spv_dispatch' | 'stage_reviewer_dispatch';
  readonly recipient: string;
  readonly packet?: EntryRecord;
  readonly facts?: SourceIntakeDispatchFacts;
  readonly invalid_reason?: string;
}

interface NativeReceiveContext {
  readonly projectRoot: string;
  readonly dispatches: readonly NativeOriginalDispatch[];
}

interface NativeReceiveState {
  readonly seenEnvelope: Map<string, { readonly body: string; readonly result_kind?: NativeResultReceiveKind }>;
  readonly closedDispatch: Map<
    string,
    { readonly result_kind: NativeResultReceiveKind; readonly canonical_result: string }
  >;
}

interface NativeSuccessfulSend {
  readonly tool_call_id: string;
  readonly recipient: string;
  readonly message: string;
}

function resultGuidanceModule(): typeof import('../mes/work-item-result-guidance') {
  // Lazy require breaks the semantic-event catalog → source-intake session →
  // work-item-result-guidance → semantic-event cycle during catalog init.
  return (module as { require: (id: string) => unknown }).require('../mes/work-item-result-guidance') as typeof import('../mes/work-item-result-guidance');
}

function reviewEnvelopeModule(): typeof import('../envelope/review-envelope') | undefined {
  try {
    // Lazy require avoids a static cycle through review-envelope.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return (module as { require: (id: string) => unknown }).require('../envelope/review-envelope') as typeof import('../envelope/review-envelope');
  } catch {
    return undefined;
  }
}

function stageReviewMaterialsModule(): typeof import('./stage-review-materials') | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return (module as { require: (id: string) => unknown }).require('./stage-review-materials') as typeof import('./stage-review-materials');
  } catch {
    return undefined;
  }
}

function sendCallArguments(args: unknown): { readonly to?: string; readonly message?: string } {
  const record = asRecord(args);
  if (record === undefined) return {};
  const nested = record.action === 'send' ? asRecord(record.arguments) : undefined;
  const to =
    typeof record.to === 'string'
      ? record.to
      : nested !== undefined && typeof nested.to === 'string'
        ? nested.to
        : undefined;
  const message =
    typeof record.message === 'string'
      ? record.message
      : nested !== undefined && typeof nested.message === 'string'
        ? nested.message
        : undefined;
  return {
    ...(to === undefined ? {} : { to }),
    ...(message === undefined ? {} : { message }),
  };
}

function nativeSuccessfulSends(branch: readonly EntryRecord[]): readonly NativeSuccessfulSend[] {
  const sentByToolCallId = new Map<string, unknown>();
  for (const entry of branch) {
    const message = entryRecordMessage(entry);
    if (message?.role !== 'toolResult' || !SEND_TOOL_NAMES.has(String(message.toolName))) continue;
    if (message.isError === true) continue;
    const toolCallId = message.toolCallId;
    if (!isNonEmptyString(toolCallId)) continue;
    if (!sentByToolCallId.has(toolCallId)) sentByToolCallId.set(toolCallId, message.content);
  }
  const sends: NativeSuccessfulSend[] = [];
  const seen = new Set<string>();
  for (const entry of branch) {
    const message = entryRecordMessage(entry);
    if (message === undefined || message.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      const call = asRecord(block);
      if (call === undefined || call.type !== 'toolCall' || !SEND_TOOL_NAMES.has(String(call.name))) continue;
      const toolCallId = call.id;
      if (!isNonEmptyString(toolCallId) || seen.has(toolCallId)) continue;
      const args = sendCallArguments(call.arguments);
      if (args.message === undefined || args.to === undefined) continue;
      const sent = sentResultRecipient(sentByToolCallId.get(toolCallId));
      if (sent === undefined || sent !== args.to) continue;
      seen.add(toolCallId);
      sends.push({ tool_call_id: toolCallId, recipient: args.to, message: args.message });
    }
  }
  return sends;
}

function nativeOriginalDispatches(
  branch: readonly EntryRecord[],
  projectRoot: string,
): readonly NativeOriginalDispatch[] {
  const byKey = new Map<string, NativeOriginalDispatch>();
  for (const entry of branch) {
    if (entry.type !== 'custom' || entry.customType !== SOURCE_INTAKE_CAPTURE_ENTRY_TYPE) continue;
    const data = entry.data;
    if (!isNativeFacts(data) || data.kind !== 'dispatch') continue;
    const kind = data.verdict === 'REVIEW' ? 'stage_reviewer_dispatch' : 'spv_dispatch';
    if (!byKey.has(data.native_key)) {
      byKey.set(data.native_key, {
        native_key: data.native_key,
        kind,
        recipient: data.recipient,
        facts: data,
      });
    }
  }
  const reviewModule = reviewEnvelopeModule();
  for (const send of nativeSuccessfulSends(branch)) {
    const key = `dispatch:${send.tool_call_id}`;
    const spvPackets: EntryRecord[] = [];
    for (const object of carriedObjects(send.message)) {
      try {
        const validated = asRecord(validateSpvDispatchEnvelope(object));
        if (validated !== undefined) spvPackets.push(validated);
      } catch {
        // not the SPV dispatch packet
      }
    }
    let packet: EntryRecord | undefined;
    let kind: 'spv_dispatch' | 'stage_reviewer_dispatch' | undefined;
    if (spvPackets.length === 1) {
      kind = 'spv_dispatch';
      packet = spvPackets[0];
    } else if (spvPackets.length === 0 && reviewModule !== undefined) {
      const reviewerPackets: EntryRecord[] = [];
      for (const object of carriedObjects(send.message)) {
        try {
          const validated = asRecord(reviewModule.validateStageReviewerDispatchEnvelope(object));
          if (validated !== undefined) reviewerPackets.push(validated);
        } catch {
          // not the Stage Reviewer dispatch packet
        }
      }
      if (reviewerPackets.length === 1) {
        kind = 'stage_reviewer_dispatch';
        packet = reviewerPackets[0];
      }
    }
    if (packet === undefined || kind === undefined) continue;

    let invalidReason: string | undefined;
    if (kind === 'spv_dispatch') {
      const stageId = packet.stage_id;
      const mapRef = packet.project_stage_map_ref;
      const gitBasis = asRecord(packet.git_basis);
      const scope = asRecord(packet.scope);
      const head = gitBasis?.head;
      const candidateRef = packet.candidate_plan_ref;
      if (!sameProjectRoot(projectRoot, packet.project_root)) {
        invalidReason = 'spv_dispatch.project_root does not equal the active project root';
      } else if (!isNonEmptyString(stageId) || scope?.stage !== stageId) {
        invalidReason = 'spv_dispatch scope.stage does not equal stage_id';
      } else if (mapRef !== `delivery/project-stage-map.md#${stageId}`) {
        invalidReason = 'spv_dispatch.project_stage_map_ref must be delivery/project-stage-map.md#<stage_id>';
      } else if (!isNonEmptyString(head) || !isNonEmptyString(packet.actionToken) || !isNonEmptyString(packet.expected_result)) {
        invalidReason = 'spv_dispatch misses actionToken / git_basis.head / expected_result';
      } else if (packet.expected_result === 'MAP_READY') {
        if (candidateRef !== null) invalidReason = 'Map-only spv_dispatch requires candidate_plan_ref null';
      } else if (packet.expected_result === 'PLAN_READY') {
        if (!isNonEmptyString(candidateRef)) invalidReason = 'Plan spv_dispatch requires a candidate Plan ref';
        else if (deriveExactBlobDigest(projectRoot, head, candidateRef) === undefined) {
          invalidReason = `candidate Plan ${JSON.stringify(candidateRef)} is unreadable at dispatched basis ${JSON.stringify(head)}`;
        }
      } else {
        invalidReason = `spv_dispatch expected_result ${JSON.stringify(packet.expected_result)} is not a declared branch`;
      }
    } else {
      const materials = asRecord(packet.review_materials);
      const plan = asRecord(materials?.plan);
      if (!isNonEmptyString(packet.stage_id) || !isNonEmptyString(packet.actionToken)) {
        invalidReason = 'stage_reviewer_dispatch misses stage_id / actionToken';
      } else if (
        !isNonEmptyString(packet.plan_ref) ||
        !isNonEmptyString(plan?.path) ||
        plan.path !== packet.plan_ref ||
        !isNonEmptyString(plan?.ref) ||
        !isNonEmptyString(plan?.sha256)
      ) {
        invalidReason = 'stage_reviewer_dispatch review_materials.plan is not bound to plan_ref';
      } else if (!isNonEmptyString(packet.review_snapshot_ref)) {
        invalidReason = 'stage_reviewer_dispatch misses review_snapshot_ref';
      } else {
        const digest = deriveExactBlobDigest(projectRoot, plan.ref, plan.path);
        if (digest === undefined || digest !== plan.sha256) {
          invalidReason = 'stage_reviewer_dispatch review_materials.plan does not match the exact Plan blob at its basis';
        }
      }
    }
    const record: NativeOriginalDispatch = {
      native_key: key,
      kind,
      recipient: send.recipient,
      packet,
      ...(invalidReason === undefined ? {} : { invalid_reason: invalidReason }),
    };
    const existing = byKey.get(key);
    if (existing === undefined || existing.packet === undefined) byKey.set(key, record);
  }
  return [...byKey.values()];
}

function resultKindOfObject(value: unknown): NativeResultReceiveKind | undefined {
  const record = asRecord(value);
  if (record === undefined || !('verdict' in record)) return undefined;
  const looksReview = [
    'review_scope',
    'reviewSnapshotRef',
    'outcome_verdict',
    'composition_verdict',
    'authority_verdict',
    'obligation_evidence',
    'maintenanceBinding',
  ].some((key) => key in record);
  if (looksReview) return 'review_result_envelope';
  const looksSpv =
    'project_stage_map_ref' in record ||
    'candidate_plan_ref' in record ||
    ('accepted_plan_ref' in record && 'verdict' in record);
  if (looksSpv) return 'spv_result';
  return undefined;
}

function envelopeErrorOf(error: unknown): { readonly code: string; readonly message: string } {
  const record = asRecord(error);
  const code = record !== undefined && isNonEmptyString(record.code) ? record.code : 'RESULT_INVALID';
  const message = error instanceof Error ? error.message : String(error);
  return { code, message };
}

function wrappedResultKind(inner: unknown, depth = 0): NativeResultReceiveKind | undefined {
  const kind = resultKindOfObject(inner);
  if (kind !== undefined) return kind;
  try {
    validateSpvResultEnvelope(inner);
    return 'spv_result';
  } catch {
    // not SPV
  }
  const reviewModule = reviewEnvelopeModule();
  if (reviewModule !== undefined) {
    try {
      reviewModule.validateReviewEnvelope(inner);
      return 'review_result_envelope';
    } catch {
      // not Review
    }
  }
  if (depth >= 4) return undefined;
  const record = asRecord(inner);
  if (record === undefined) return undefined;
  const nested = wrapperInnerPayload(record);
  if (nested === undefined) return undefined;
  return wrappedResultKind(nested.inner, depth + 1);
}

type InboundPresentation =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'rejected';
      readonly code: string;
      readonly message: string;
      readonly result_kind?: NativeResultReceiveKind;
      readonly verdict?: string;
    }
  | {
      readonly kind: 'result';
      readonly result_kind: NativeResultReceiveKind;
      readonly result: EntryRecord;
      readonly validated: EntryRecord;
    };

function inboundResultPresentation(body: string): InboundPresentation {
  const reviewModule = reviewEnvelopeModule();
  const attempts: {
    readonly result_kind: NativeResultReceiveKind;
    readonly value: EntryRecord;
    validated?: EntryRecord;
    error?: { readonly code: string; readonly message: string };
  }[] = [];
  let wrapperAttempt: { readonly wrapper: string; readonly result_kind: NativeResultReceiveKind } | undefined;
  let unreadable = false;
  for (const span of payloadSegments(body)) {
    if (!span.ok) {
      if (
        RESULT_VERDICT_MARKER_RE.test(span.text) &&
        /"(actionToken|stage_id|stage|reviewSnapshotRef|candidate_plan_ref|project_stage_map_ref)"\s*:/.test(span.text)
      ) {
        unreadable = true;
      }
      continue;
    }
    const record = asRecord(span.value);
    if (record === undefined) continue;
    const wrapped = wrapperInnerPayload(record);
    if (wrapped !== undefined) {
      const kind = wrappedResultKind(wrapped.inner);
      if (kind !== undefined) wrapperAttempt = { wrapper: wrapped.wrapper, result_kind: kind };
      continue;
    }
    const kind = resultKindOfObject(record);
    if (kind === undefined) continue;
    const attempt: {
      readonly result_kind: NativeResultReceiveKind;
      readonly value: EntryRecord;
      validated?: EntryRecord;
      error?: { readonly code: string; readonly message: string };
    } = { result_kind: kind, value: record };
    if (kind === 'spv_result') {
      try {
        attempt.validated = asRecord(validateSpvResultEnvelope(record)) ?? record;
      } catch (error) {
        attempt.error = envelopeErrorOf(error);
      }
    } else if (reviewModule === undefined) {
      attempt.error = { code: 'RESULT_INVALID', message: 'the review envelope validator is unavailable' };
    } else {
      try {
        attempt.validated = asRecord(reviewModule.validateReviewEnvelope(record)) ?? record;
      } catch (error) {
        attempt.error = envelopeErrorOf(error);
      }
    }
    attempts.push(attempt);
  }
  if (attempts.length > 1) {
    return {
      kind: 'rejected',
      code: 'INTAKE.RECORD_AMBIGUOUS',
      message: `the inbound delivery presents ${attempts.length} result envelopes — exactly one is required`,
    };
  }
  if (wrapperAttempt !== undefined && attempts.length === 1) {
    return {
      kind: 'rejected',
      code: 'INTAKE.RECORD_AMBIGUOUS',
      message: `the inbound delivery presents a result both at top level and hidden inside a ${wrapperAttempt.wrapper} wrapper — exactly one is required`,
      result_kind: wrapperAttempt.result_kind,
    };
  }
  if (attempts.length === 1) {
    const attempt = attempts[0];
    if (attempt.error !== undefined || attempt.validated === undefined) {
      return {
        kind: 'rejected',
        code: attempt.error?.code ?? 'RESULT_INVALID',
        message: attempt.error?.message ?? 'the presented result envelope is not closed',
        result_kind: attempt.result_kind,
        ...(typeof attempt.value.verdict === 'string' ? { verdict: attempt.value.verdict } : {}),
      };
    }
    return {
      kind: 'result',
      result_kind: attempt.result_kind,
      result: attempt.value,
      validated: attempt.validated,
    };
  }
  if (wrapperAttempt !== undefined) {
    return {
      kind: 'rejected',
      code: 'RESULT_INVALID',
      message: `the inbound delivery hid a closed ${wrapperAttempt.result_kind} inside a ${wrapperAttempt.wrapper} wrapper — the receive entry never unwraps a wrapper`,
      result_kind: wrapperAttempt.result_kind,
    };
  }
  if (unreadable) {
    return {
      kind: 'rejected',
      code: 'INTAKE.UNREADABLE',
      message: 'the inbound delivery presents an unreadable result body (truncated or non-JSON result presentation)',
    };
  }
  return { kind: 'none' };
}

function dispatchTokenOf(candidate: NativeOriginalDispatch): string | undefined {
  if (candidate.packet !== undefined && typeof candidate.packet.actionToken === 'string') {
    return candidate.packet.actionToken;
  }
  return candidate.facts?.dispatch_token;
}

function dispatchKindFor(resultKind: NativeResultReceiveKind): 'spv_dispatch' | 'stage_reviewer_dispatch' {
  return resultKind === 'spv_result' ? 'spv_dispatch' : 'stage_reviewer_dispatch';
}

function spvExpectedResultOf(candidate: NativeOriginalDispatch): string | undefined {
  if (candidate.packet !== undefined && typeof candidate.packet.expected_result === 'string') {
    return candidate.packet.expected_result;
  }
  return candidate.facts?.verdict;
}

function spvMismatchFields(
  candidate: NativeOriginalDispatch,
  envelope: SourceIntakeLinkEnvelope,
  result: EntryRecord,
): readonly string[] {
  const mismatches: string[] = [];
  if (candidate.recipient !== envelope.from) mismatches.push('sender');
  const resultHead = asRecord(result.git_basis)?.head;
  const stageId = typeof result.stage_id === 'string' ? result.stage_id : '';
  const mapRef = result.project_stage_map_ref;
  const candidateRef = result.candidate_plan_ref;
  const verdict = typeof result.verdict === 'string' ? result.verdict : '';
  const checkBranch = (expected: string | undefined): void => {
    if (expected === 'MAP_READY') {
      if (!(SPV_MAP_VERDICTS as readonly string[]).includes(verdict)) {
        mismatches.push('expected_result', 'verdict');
      }
      if (candidateRef !== null) mismatches.push('candidate_plan_ref');
      if (mapRef !== `delivery/project-stage-map.md#${stageId}`) mismatches.push('project_stage_map_ref');
    } else if (expected === 'PLAN_READY') {
      if (!(SPV_VERDICTS as readonly string[]).includes(verdict)) {
        mismatches.push('expected_result', 'verdict');
      }
      if (candidateRef === null) mismatches.push('candidate_plan_ref');
      if (mapRef !== `delivery/project-stage-map.md#${stageId}`) mismatches.push('project_stage_map_ref');
    } else {
      mismatches.push('expected_result');
    }
  };
  if (candidate.packet !== undefined) {
    const packet = candidate.packet;
    if (packet.stage_id !== result.stage_id) mismatches.push('stage_id');
    if (packet.project_stage_map_ref !== mapRef) mismatches.push('project_stage_map_ref');
    if (packet.candidate_plan_ref !== candidateRef) mismatches.push('candidate_plan_ref');
    if (asRecord(packet.git_basis)?.head !== resultHead) mismatches.push('git_basis.head');
    checkBranch(typeof packet.expected_result === 'string' ? packet.expected_result : undefined);
  } else if (candidate.facts !== undefined) {
    const facts = candidate.facts;
    if (facts.stage_id !== result.stage_id) mismatches.push('stage_id');
    if (facts.candidate_ref !== candidateRef) mismatches.push('candidate_plan_ref');
    if (facts.git_head !== resultHead) mismatches.push('git_basis.head');
    checkBranch(facts.verdict);
  }
  return [...new Set(mismatches)];
}

function reviewerMismatchFields(
  candidate: NativeOriginalDispatch,
  envelope: SourceIntakeLinkEnvelope,
  result: EntryRecord,
): readonly string[] {
  const mismatches: string[] = [];
  if (candidate.recipient !== envelope.from) mismatches.push('sender');
  const resultHead = asRecord(result.gitBasis)?.head;
  if (candidate.packet !== undefined) {
    const packet = candidate.packet;
    if (result.stage !== packet.stage_id) mismatches.push('stage');
    if (result.planRef !== packet.plan_ref) mismatches.push('planRef');
    if (result.review_scope !== packet.review_scope) mismatches.push('review_scope');
    if (result.execution_mode !== packet.execution_mode) mismatches.push('execution_mode');
    if (result.verification_type !== packet.verification_type) mismatches.push('verification_type');
    if (result.reviewSnapshotRef !== packet.review_snapshot_ref) mismatches.push('reviewSnapshotRef');
    if (result.execution_mode === 'NORMAL' && resultHead !== packet.review_snapshot_ref) {
      mismatches.push('gitBasis.head');
    }
  } else if (candidate.facts !== undefined) {
    const facts = candidate.facts;
    if (result.stage !== facts.stage_id) mismatches.push('stage');
    if (result.planRef !== facts.candidate_ref) mismatches.push('planRef');
    if (result.reviewSnapshotRef !== facts.git_head) mismatches.push('reviewSnapshotRef');
    if (result.execution_mode === 'NORMAL' && resultHead !== facts.git_head) mismatches.push('gitBasis.head');
  }
  return [...new Set(mismatches)];
}

function spvScopeFrom(
  candidate: NativeOriginalDispatch,
  result: EntryRecord,
): ResultTimeGuidanceScope {
  const expected = spvExpectedResultOf(candidate);
  return {
    stage_id: String(result.stage_id),
    project_stage_map_ref: String(result.project_stage_map_ref),
    candidate_plan_ref: result.candidate_plan_ref === null ? null : String(result.candidate_plan_ref),
    ...(expected === undefined ? {} : { expected_result: expected }),
    validation_scope: expected === 'MAP_READY' ? 'Map-only' : 'Plan',
  };
}

function reviewerScopeFrom(result: EntryRecord): ResultTimeGuidanceScope {
  return {
    stage_id: String(result.stage),
    plan_ref: String(result.planRef),
    review_scope: String(result.review_scope),
    review_snapshot_ref: String(result.reviewSnapshotRef),
    execution_mode: String(result.execution_mode),
    validation_scope: result.review_scope === 'maintenance' ? 'maintenance' : 'stage',
  };
}

function rejectedOutcome(
  envelopeId: string,
  code: string,
  message: string,
  extra: {
    readonly result_kind?: NativeResultReceiveKind;
    readonly verdict?: string;
    readonly scope?: ResultTimeGuidanceScope;
    readonly mismatch_fields?: readonly string[];
  } = {},
): NativeResultReceiveRejected {
  return {
    status: 'rejected',
    envelope_id: envelopeId,
    code,
    message,
    ...(extra.result_kind === undefined ? {} : { result_kind: extra.result_kind }),
    ...(extra.verdict === undefined ? {} : { verdict: extra.verdict }),
    ...(extra.scope === undefined ? {} : { scope: extra.scope }),
    ...(extra.mismatch_fields === undefined ? {} : { mismatch_fields: extra.mismatch_fields }),
  };
}

function malformedKnownDispatchOutcome(
  envelope: SourceIntakeLinkEnvelope,
  context: NativeReceiveContext,
  state: NativeReceiveState,
): NativeResultReceiveOutcome | undefined {
  const byToken = new Map<string, NativeOriginalDispatch>();
  for (const dispatch of context.dispatches) {
    const token = dispatchTokenOf(dispatch);
    if (token !== undefined && !byToken.has(token)) byToken.set(token, dispatch);
  }
  for (const span of payloadSegments(envelope.message)) {
    if (!span.ok) continue;
    const record = asRecord(span.value);
    if (record === undefined || wrapperInnerPayload(record) !== undefined) continue;
    const token = record.actionToken;
    const verdict = record.verdict;
    if (typeof token !== 'string' || typeof verdict !== 'string') continue;
    const dispatch = byToken.get(token);
    if (dispatch === undefined) continue;
    const kind: NativeResultReceiveKind =
      dispatch.kind === 'spv_dispatch' ? 'spv_result' : 'review_result_envelope';
    let error: { readonly code: string; readonly message: string } | undefined;
    if (kind === 'spv_result') {
      try {
        validateSpvResultEnvelope(record);
      } catch (caught) {
        error = envelopeErrorOf(caught);
      }
    } else {
      const reviewModule = reviewEnvelopeModule();
      if (reviewModule === undefined) {
        error = { code: 'RESULT_INVALID', message: 'the review envelope validator is unavailable' };
      } else {
        try {
          reviewModule.validateReviewEnvelope(record);
        } catch (caught) {
          error = envelopeErrorOf(caught);
        }
      }
    }
    if (error === undefined) continue;
    state.seenEnvelope.set(envelope.id, { body: envelope.message, result_kind: kind });
    return rejectedOutcome(envelope.id, error.code, error.message, { result_kind: kind, verdict });
  }
  return undefined;
}

function judgeInboundEnvelope(
  envelope: SourceIntakeLinkEnvelope,
  context: NativeReceiveContext,
  state: NativeReceiveState,
): NativeResultReceiveOutcome {
  const priorEnvelope = state.seenEnvelope.get(envelope.id);
  if (priorEnvelope !== undefined) {
    if (priorEnvelope.body === envelope.message) {
      return {
        status: 'replay',
        envelope_id: envelope.id,
        ...(priorEnvelope.result_kind === undefined ? {} : { result_kind: priorEnvelope.result_kind }),
      };
    }
    return rejectedOutcome(
      envelope.id,
      'INTAKE.RECORD_AMBIGUOUS',
      `envelope id ${JSON.stringify(envelope.id)} was delivered twice with different result bodies`,
      priorEnvelope.result_kind === undefined ? {} : { result_kind: priorEnvelope.result_kind },
    );
  }
  const presentation = inboundResultPresentation(envelope.message);
  if (presentation.kind === 'none') {
    const malformed = malformedKnownDispatchOutcome(envelope, context, state);
    return malformed ?? { status: 'not_a_result' };
  }
  if (presentation.kind === 'rejected') {
    state.seenEnvelope.set(envelope.id, {
      body: envelope.message,
      ...(presentation.result_kind === undefined ? {} : { result_kind: presentation.result_kind }),
    });
    return rejectedOutcome(envelope.id, presentation.code, presentation.message, {
      ...(presentation.result_kind === undefined ? {} : { result_kind: presentation.result_kind }),
      ...(presentation.verdict === undefined ? {} : { verdict: presentation.verdict }),
    });
  }
  const resultKind = presentation.result_kind;
  const result = presentation.validated;
  const verdict = typeof result.verdict === 'string' ? result.verdict : '';
  state.seenEnvelope.set(envelope.id, { body: envelope.message, result_kind: resultKind });

  const token = typeof result.actionToken === 'string' ? result.actionToken : '';
  const dispatchKind = dispatchKindFor(resultKind);
  const matching = context.dispatches.filter(
    (candidate) => candidate.kind === dispatchKind && dispatchTokenOf(candidate) === token,
  );
  if (matching.length === 0) {
    const other = context.dispatches.find((candidate) => dispatchTokenOf(candidate) === token);
    if (other !== undefined) {
      return rejectedOutcome(
        envelope.id,
        'INTAKE.DISPATCH_MISMATCH',
        `the ${resultKind} actionToken matches a ${other.kind} original dispatch, not a ${dispatchKind} — role/token swap rejected`,
        { result_kind: resultKind, verdict },
      );
    }
    return rejectedOutcome(
      envelope.id,
      'INTAKE.RECORD_MISSING',
      `no successful original ${dispatchKind} dispatch in the active branch carries actionToken ${JSON.stringify(token)}`,
      { result_kind: resultKind, verdict },
    );
  }
  if (matching.length > 1) {
    return rejectedOutcome(
      envelope.id,
      'INTAKE.RECORD_AMBIGUOUS',
      `${matching.length} successful ${dispatchKind} dispatches carry actionToken ${JSON.stringify(token)} — the original dispatch is ambiguous`,
      { result_kind: resultKind, verdict },
    );
  }
  const candidate = matching[0];
  const closedKey = candidate.native_key;
  const canonicalResult = canonicalStringify(result);
  const priorClosed = state.closedDispatch.get(closedKey);
  if (priorClosed !== undefined) {
    if (priorClosed.result_kind === resultKind && priorClosed.canonical_result === canonicalResult) {
      return { status: 'replay', envelope_id: envelope.id, result_kind: resultKind };
    }
    return rejectedOutcome(
      envelope.id,
      'INTAKE.RECORD_AMBIGUOUS',
      `a different ${resultKind} result already closed the original ${dispatchKind} dispatch ${JSON.stringify(closedKey)}`,
      { result_kind: resultKind, verdict },
    );
  }
  if (candidate.invalid_reason !== undefined) {
    return rejectedOutcome(
      envelope.id,
      'DISPATCH_INVALID',
      `the original ${dispatchKind} dispatch ${JSON.stringify(candidate.native_key)} is invalid: ${candidate.invalid_reason}`,
      { result_kind: resultKind, verdict },
    );
  }

  if (resultKind === 'spv_result') {
    const mismatches = spvMismatchFields(candidate, envelope, result);
    if (mismatches.length > 0) {
      return rejectedOutcome(
        envelope.id,
        'RESULT_BINDING_MISMATCH',
        `the spv_result does not correspond to its original spv_dispatch (${mismatches.join(', ')})`,
        { result_kind: resultKind, verdict, mismatch_fields: mismatches },
      );
    }
    const scope = spvScopeFrom(candidate, result);
    const projected = resultGuidanceModule().deriveVerifiedResultTimeGuidance({ kind: 'spv_result', result: verdict, scope });
    state.closedDispatch.set(closedKey, { result_kind: resultKind, canonical_result: canonicalResult });
    return projected.ok
      ? {
          status: 'accepted',
          envelope_id: envelope.id,
          result_kind: resultKind,
          verdict,
          scope,
          guidance: projected.guidance,
        }
      : {
          status: 'accepted',
          envelope_id: envelope.id,
          result_kind: resultKind,
          verdict,
          scope,
          diagnostic: projected.diagnostic,
        };
  }

  // Stage Reviewer: original dispatch correspondence + S130 current-state check.
  const mismatches = reviewerMismatchFields(candidate, envelope, result);
  if (mismatches.length > 0) {
    return rejectedOutcome(
      envelope.id,
      'RESULT_BINDING_MISMATCH',
      `the review_result_envelope does not correspond to its original stage_reviewer_dispatch (${mismatches.join(', ')})`,
      { result_kind: resultKind, verdict, mismatch_fields: mismatches },
    );
  }
  if (candidate.packet !== undefined) {
    const materialsModule = stageReviewMaterialsModule();
    if (materialsModule === undefined) {
      return rejectedOutcome(
        envelope.id,
        'RUNTIME.INPUT_INVALID',
        'the Stage Review current-state validator is unavailable',
        { result_kind: resultKind, verdict },
      );
    }
    const dispatchCheck = materialsModule.validateStageReviewerDispatchReviewMaterials(candidate.packet, {
      gitRoot: context.projectRoot,
    });
    if (!dispatchCheck.ok) {
      return rejectedOutcome(
        envelope.id,
        'DISPATCH_INVALID',
        `the original stage_reviewer_dispatch ${JSON.stringify(candidate.native_key)} fails its review_materials check: ${dispatchCheck.message ?? 'invalid review_materials'}`,
        { result_kind: resultKind, verdict },
      );
    }
  }
  const materialsModule = stageReviewMaterialsModule();
  if (materialsModule === undefined) {
    return rejectedOutcome(
      envelope.id,
      'RUNTIME.INPUT_INVALID',
      'the Stage Review current-state validator is unavailable',
      { result_kind: resultKind, verdict },
    );
  }
  const checked = materialsModule.validateReviewEnvelopeAgainstCurrentState({
    gitRoot: context.projectRoot,
    envelope: result,
  });
  if (!checked.ok) {
    return rejectedOutcome(
      envelope.id,
      checked.code ?? 'RESULT_INVALID',
      `REVIEW_INVALID: ${checked.message ?? 'the review envelope fails the current-state obligation check'}`,
      { result_kind: resultKind, verdict },
    );
  }
  const scope = reviewerScopeFrom(result);
  const projected = resultGuidanceModule().deriveVerifiedResultTimeGuidance({ kind: 'review_result_envelope', result: verdict, scope });
  state.closedDispatch.set(closedKey, { result_kind: resultKind, canonical_result: canonicalResult });
  return projected.ok
    ? {
        status: 'accepted',
        envelope_id: envelope.id,
        result_kind: resultKind,
        verdict,
        scope,
        guidance: projected.guidance,
      }
    : {
        status: 'accepted',
        envelope_id: envelope.id,
        result_kind: resultKind,
        verdict,
        scope,
        diagnostic: projected.diagnostic,
      };
}

function inboundMessageEnvelope(entry: EntryRecord): SourceIntakeLinkEnvelope | undefined {
  const message = entryRecordMessage(entry);
  if (message === undefined || message.role !== 'user') return undefined;
  const text = textOf(message);
  if (text === undefined) return undefined;
  return extractLinkEnvelope(text);
}

function emptyReceiveState(): NativeReceiveState {
  return { seenEnvelope: new Map(), closedDispatch: new Map() };
}

/**
 * Read-only receive projection of ONE active branch: every native `herdr-link/1`
 * delivery that presents an SPV / Stage Reviewer result becomes a deterministic
 * outcome keyed by its native envelope id. Replays / duplicates yield no new
 * guidance; nothing is written.
 */
export function deriveNativeResultReceives(
  entries: readonly unknown[],
  projectRoot: string,
): readonly NativeResultReceiveRecord[] {
  const branch = selectActiveSessionBranch(entries);
  const context: NativeReceiveContext = {
    projectRoot: path.resolve(projectRoot),
    dispatches: nativeOriginalDispatches(branch, projectRoot),
  };
  const state = emptyReceiveState();
  const records: NativeResultReceiveRecord[] = [];
  for (const entry of branch) {
    const envelope = inboundMessageEnvelope(entry);
    if (envelope === undefined) continue;
    const outcome = judgeInboundEnvelope(envelope, context, state);
    if (outcome.status === 'not_a_result') continue;
    records.push({
      ...(isNonEmptyString(entry.id) ? { message_id: entry.id } : {}),
      envelope_id: envelope.id,
      outcome,
    });
  }
  return records;
}

/**
 * Judge the CURRENT inbound message against the active branch history (all
 * earlier entries), then the current delivery. The current message is not
 * required to be in the branch yet.
 */
export function nativeResultReceiveForMessage(
  branchEntries: readonly unknown[],
  currentMessage: unknown,
  projectRoot: string,
): NativeResultReceiveOutcome {
  const branch = [...selectActiveSessionBranch(branchEntries)];
  const context: NativeReceiveContext = {
    projectRoot: path.resolve(projectRoot),
    dispatches: nativeOriginalDispatches(branch, projectRoot),
  };
  const state = emptyReceiveState();
  const current = asRecord(currentMessage);
  const currentEnvelope =
    current !== undefined && current.role === 'user'
      ? (() => {
          const text = textOf(current);
          return text === undefined ? undefined : extractLinkEnvelope(text);
        })()
      : undefined;
  const history = branch;
  for (const entry of history) {
    const envelope = inboundMessageEnvelope(entry);
    if (envelope === undefined) continue;
    judgeInboundEnvelope(envelope, context, state);
  }
  if (currentEnvelope === undefined) return { status: 'not_a_result' };
  return judgeInboundEnvelope(currentEnvelope, context, state);
}

/**
 * Reopen a parent Brain session (read-only) and re-derive its native SPV /
 * Reviewer receives from the original dispatch + original receipt bytes. Uses
 * the SAME locator / root-bound addressing as source intake; writes no view.
 */
export function readNativeResultReceives(
  projectRoot: string,
  env: SourceIntakeEnv,
): NativeResultReceivesRead {
  const source = readParentSessionSource(projectRoot, env);
  if (!source.ok) return { ok: false, code: source.code, reason: source.reason };
  return {
    ok: true,
    session_id: source.value.session_id,
    receives: deriveNativeResultReceives(source.value.branch, source.value.project_root),
  };
}

/**
 * Render ONE receive outcome as the non-durable Brain-facing attachment. A
 * replay / non-result yields no block (no new arrival); an accepted receipt
 * carries `result_time_guidance` or its typed pointer-gap; a rejection is a
 * named refusal with NO guidance.
 */
export function nativeResultReceivePayload(
  outcome: NativeResultReceiveOutcome,
): Record<string, unknown> | undefined {
  if (outcome.status === 'accepted') {
    const base: Record<string, unknown> = {
      envelope_id: outcome.envelope_id,
      result_kind: outcome.result_kind,
      verdict: outcome.verdict,
      scope: outcome.scope,
    };
    if (outcome.guidance !== undefined) {
      if (outcome.guidance.work_item !== undefined) base.work_item = outcome.guidance.work_item;
      base.result_time_guidance = outcome.guidance.sentence;
    } else if (outcome.diagnostic !== undefined) {
      base.result_time_guidance_diagnostic = outcome.diagnostic;
    }
    return base;
  }
  if (outcome.status === 'rejected') {
    const base: Record<string, unknown> = {
      envelope_id: outcome.envelope_id,
      rejected: {
        code: outcome.code,
        message: outcome.message,
        ...(outcome.mismatch_fields === undefined ? {} : { mismatch_fields: outcome.mismatch_fields }),
      },
    };
    if (outcome.result_kind !== undefined) base.result_kind = outcome.result_kind;
    if (outcome.verdict !== undefined) base.verdict = outcome.verdict;
    if (outcome.scope !== undefined) base.scope = outcome.scope;
    return base;
  }
  return undefined;
}

/**
 * Prepare THIS call's intake context from the parent Pi session's own native
 * branch + minimal capture entries (on demand, no persistence of the locator).
 */
export function prepareParentSessionSource(
  projectRoot: string,
  env: SourceIntakeEnv,
  focusToken?: string,
): SourceIntakePreparation {
  const source = readParentSessionSource(projectRoot, env);
  if (!source.ok) return source;
  const resolvedRoot = source.value.project_root;
  const resolvedSessionRoot = source.value.session_root;
  const sessionIdentity = source.value.session_id;
  const resolvedFile = source.value.file;
  const replay = replaySessionFacts(source.value.branch, resolvedRoot, focusToken);
  if (!replay.ok) return failure(replay.code, replay.reason);
  const records = projectSourceRecords(replay.facts);
  const viewFile = deriveSessionViewPath(resolvedSessionRoot, sessionIdentity);
  if (path.resolve(viewFile) === resolvedFile) {
    return failure('INTAKE.NOT_REGULAR', `the derived view path ${JSON.stringify(viewFile)} would alias the parent session record itself`);
  }
  if (!isInside(path.resolve(viewFile), path.resolve(resolvedSessionRoot))) {
    return failure('INTAKE.OUTSIDE_SESSION_ROOT', `the derived view path ${JSON.stringify(viewFile)} escapes the session root ${JSON.stringify(resolvedSessionRoot)}`);
  }
  const written = writeSessionView(viewFile, sessionIdentity, resolvedRoot, records);
  if (!written.ok) return written;
  return {
    ok: true,
    source: 'parent_session',
    view_file: viewFile,
    wrapper_presentations: replay.wrapper_presentations,
    dispatch_facts: replay.facts.filter(
      (facts): facts is SourceIntakeDispatchFacts => facts.kind === 'dispatch',
    ),
    intake: {
      env: { [SOURCE_INTAKE_TRANSCRIPT_ENV]: viewFile },
      host: { session_root: resolvedSessionRoot, session_identity: sessionIdentity, project_root: resolvedRoot },
    },
  };
}

/**
 * Resolve THIS call's intake context: the parent session source on demand, or the
 * pre-existing explicitly supplied locator when no parent context addresses this
 * root (the explicit seam keeps its own strict reader checks). The retired shared
 * view is never addressable through either path.
 */
export function prepareSourceIntakeContext(
  projectRoot: string,
  env: SourceIntakeEnv,
  explicit?: SourceIntakeExplicitLocator,
  focusToken?: string,
): SourceIntakePreparation {
  const prepared = prepareParentSessionSource(projectRoot, env, focusToken);
  if (prepared.ok) return prepared;
  // STRICT SESSION ISOLATION (PO-S41-A-02, review finding
  // SR-S41-INITIAL-01-03): there is NO explicit-locator fallback. A failed
  // parent-session derivation IS this call's typed failure, returned verbatim —
  // otherwise one process could select another session's view simply by naming
  // it (an inherited PROOFLOOP_* triple is exactly such a name). This runs
  // BEFORE any view write, so a refused call also never leaves a stale view
  // behind.
  if (explicit === undefined) return prepared;
  const resolvedTranscript = path.resolve(explicit.transcript);
  if (path.basename(resolvedTranscript) === SOURCE_INTAKE_RETIRED_SHARED_VIEW_FILE) {
    // The retired per-workspace shared view stays explicitly unaddressable: it
    // is never read, upgraded, overwritten or auto-cleaned. This is a refusal,
    // not a fallback.
    return failure(
      'INTAKE.UNREADABLE',
      `the retired shared source view ${JSON.stringify(resolvedTranscript)} is never this call's source (it is not read, upgraded, overwritten or auto-cleaned)`,
    );
  }
  if (explicitNamesParentSession(explicit, env)) {
    // A locator that merely RESTATES this call's own parent session record
    // grants nothing: the derivation's typed failure still stands, and it is
    // never promoted into a source.
    return prepared;
  }
  return failure(
    prepared.code,
    `${prepared.reason}; the supplied explicit locator ${JSON.stringify(resolvedTranscript)} (session identity ${JSON.stringify(explicit.session_identity)}) is not this call's parent session record and is never a substitute source — a locator can only ever restate the parent session this call already addresses`,
  );
}

/**
 * True only when the offered locator restates THIS call's parent session record
 * (same native file, same identity, same session root) — i.e. it can never add
 * a capability: the parent-session derivation is the one and only source.
 */
function explicitNamesParentSession(explicit: SourceIntakeExplicitLocator, env: SourceIntakeEnv): boolean {
  const sessionFile = env[SOURCE_INTAKE_PARENT_SESSION_FILE_ENV];
  const sessionIdentity = env[SOURCE_INTAKE_PARENT_SESSION_ID_ENV];
  if (!isNonEmptyString(sessionFile) || !isNonEmptyString(sessionIdentity)) return false;
  const resolvedSessionFile = path.resolve(sessionFile);
  if (path.resolve(explicit.transcript) !== resolvedSessionFile) return false;
  if (explicit.session_identity !== sessionIdentity) return false;
  return path.resolve(explicit.session_root) === path.dirname(resolvedSessionFile);
}
