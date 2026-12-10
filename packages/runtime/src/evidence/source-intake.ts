/**
 * Source intake (S11-B-T13 / PO-S11-B-20; S30-A-T01 / PO-S30-A-01..02): the
 * SOLE owner surface for record observation / selection / binding of the
 * flow-declared schema-v2 SOURCE tuple.
 *
 *  - closed input: the schema-v2 source four-tuple — the exact dispatch token +
 *    candidate ref + candidate digest + verdict (a `SourceIntakeRequest`).
 *    `delivery_cycle_id` is NOT part of the source identity: the cycle remains
 *    the Evidence subject / PVR-PA binding / unit-path value that Brain
 *    authorises at publish time, never a source field and never Host-derived.
 *    The request/event/unit closed sets
 *    carry NO session path, record content or record pointer field — those
 *    are never request content (unknown request field → typed no-write);
 *  - locator: the session transcript is addressed ONLY from the
 *    process/Host context (env-class addressing, `SOURCE_INTAKE_TRANSCRIPT_ENV`);
 *    the request can never provide or override it. No reading of
 *    peer/private sessions — the intake reads exactly the addressed
 *    transcript file;
 *  - record observation: in the receiver's OWN Host-written session
 *    transcript, locate EXACTLY ONE inbound delivery record for the declared
 *    dispatch token, and CROSS-CHECK its candidate tuple against the dispatch
 *    record of the SAME token in the SAME transcript. Missing / ambiguous /
 *    fact-mismatched / dispatch-inconsistent → typed no-write;
 *  - mechanical preconditions (all fail closed typed): transcript path
 *    within the Host session root, regular non-symlink file, header session
 *    identity == current process session context, header cwd == project
 *    root, record schema version known;
 *  - closed output: an in-memory typed admission judgment — no persistent
 *    output, no session/agent/Link id, no copy of raw private content, no
 *    new persistence.
 *
 * Honest limits (shared declaration ③): no same-UID/alias tamper-proofing
 * claim; no read-time re-verification; no proof that the peer executed its
 * Role Skill; never reads a peer/private session; transport/env is used for
 * addressing only, never as business permission.
 *
 * Two entries share ONE judgment core (`judgeSourceIntake`): the pure
 * projection of the judgment on an already-parsed transcript (fixture-local
 * in tests) and the Host entry (`observeSourceIntake`) that resolves the
 * locator from the process context, applies the file preconditions and then
 * judges. No second observation/selection/binding logic exists.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MES_PLAN_VERDICTS } from '../mes/types';
import { isNonEmptyString } from '../mes/semantic-event-common';

/** The ONLY locator source for the session transcript (process/Host context addressing). */
export const SOURCE_INTAKE_TRANSCRIPT_ENV = 'PROOFLOOP_SESSION_TRANSCRIPT';

/** Known record schema versions the intake can read (closed set). */
export const SOURCE_INTAKE_KNOWN_SCHEMA_VERSIONS = ['2'] as const;

/** Closed typed error-code set for source intake (machine-closure comparison set). */
export const SOURCE_INTAKE_ERROR_CODES = [
  'INTAKE.REQUEST_INVALID',
  'INTAKE.NO_LOCATOR',
  'INTAKE.OUTSIDE_SESSION_ROOT',
  'INTAKE.NOT_REGULAR',
  'INTAKE.UNREADABLE',
  'INTAKE.UNKNOWN_SCHEMA',
  'INTAKE.SESSION_IDENTITY_MISMATCH',
  'INTAKE.CWD_MISMATCH',
  'INTAKE.RECORD_MISSING',
  'INTAKE.RECORD_AMBIGUOUS',
  'INTAKE.RECORD_FACT_MISMATCH',
  'INTAKE.DISPATCH_MISMATCH',
] as const;
export type SourceIntakeErrorCode = (typeof SOURCE_INTAKE_ERROR_CODES)[number];

/**
 * Closed request: exactly the schema-v2 source four-tuple — the dispatch token
 * + candidate ref/digest + verdict. A `delivery_cycle_id` field is an unknown
 * request field (typed no-write): the cycle is never part of the source
 * identity.
 */
export interface SourceIntakeRequest {
  readonly dispatch_token: string;
  readonly candidate_ref: string;
  readonly candidate_digest: string;
  readonly verdict: string;
}

/** Process/Host context the intake addresses and validates against (never request content). */
export interface SourceIntakeHostContext {
  readonly session_root: string;
  readonly session_identity: string;
  readonly project_root: string;
}

/** One schema-v2 source record in the Host-written transcript view (dispatch or inbound delivery). */
export interface SourceIntakeTranscriptRecord {
  readonly kind: 'dispatch' | 'inbound';
  readonly dispatch_token: string;
  readonly candidate_ref: string;
  readonly candidate_digest: string;
  readonly verdict: string;
}

/** Closed parsed transcript: header (schema version / session identity / cwd) + records. */
export interface SourceIntakeTranscript {
  readonly schema_version: string;
  readonly session_identity: string;
  readonly cwd: string;
  readonly records: readonly SourceIntakeTranscriptRecord[];
}

/** Process/Host environment shape the locator is resolved from (addressing only). */
export type SourceIntakeEnv = Readonly<Record<string, string | undefined>>;

/** Closed in-memory judgment: admission pass, or typed no-write. */
export type SourceIntakeJudgment =
  | { readonly admitted: true }
  | { readonly admitted: false; readonly code: SourceIntakeErrorCode; readonly reason: string };

const SHA256_RE = /^[a-f0-9]{64}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const KNOWN_REQUEST_FIELDS = new Set(['dispatch_token', 'candidate_ref', 'candidate_digest', 'verdict']);
const KNOWN_RECORD_FIELDS = new Set(['kind', 'dispatch_token', 'candidate_ref', 'candidate_digest', 'verdict']);
const RECORD_KINDS = new Set(['dispatch', 'inbound']);

function fail(code: SourceIntakeErrorCode, reason: string): SourceIntakeJudgment {
  return { admitted: false, code, reason };
}

/** Closed request validation: unknown fields (session path / record content / record pointer) and malformed shapes fail typed. */
function assertRequestShape(request: unknown): { readonly ok: false; readonly judgment: SourceIntakeJudgment } | { readonly ok: true; readonly value: SourceIntakeRequest } {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) {
    return { ok: false, judgment: fail('INTAKE.REQUEST_INVALID', 'source intake request must be a closed object') };
  }
  const record = request as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!KNOWN_REQUEST_FIELDS.has(key)) {
      return { ok: false, judgment: fail('INTAKE.REQUEST_INVALID', `unknown request field ${JSON.stringify(key)} — session path / record content / record pointer fields are never request content`) };
    }
  }
  const dispatch_token = record.dispatch_token;
  if (!isNonEmptyString(dispatch_token) || CONTROL_CHARS_RE.test(dispatch_token)) {
    return { ok: false, judgment: fail('INTAKE.REQUEST_INVALID', 'dispatch_token must be a non-empty opaque token without control characters') };
  }
  const candidate_ref = record.candidate_ref;
  if (
    !isNonEmptyString(candidate_ref) ||
    CONTROL_CHARS_RE.test(candidate_ref) ||
    candidate_ref.startsWith('/') ||
    candidate_ref.includes('\\') ||
    candidate_ref.split('/').some((segment) => segment === '..' || segment === '.' || segment.length === 0)
  ) {
    return { ok: false, judgment: fail('INTAKE.REQUEST_INVALID', `candidate_ref must be a non-empty canonical root-relative ref without control characters: ${JSON.stringify(candidate_ref)}`) };
  }
  const candidate_digest = record.candidate_digest;
  if (typeof candidate_digest !== 'string' || !SHA256_RE.test(candidate_digest)) {
    return { ok: false, judgment: fail('INTAKE.REQUEST_INVALID', 'candidate_digest must be a 64-char lowercase hex SHA-256') };
  }
  const verdict = record.verdict;
  if (typeof verdict !== 'string' || !(MES_PLAN_VERDICTS as readonly string[]).includes(verdict)) {
    return { ok: false, judgment: fail('INTAKE.REQUEST_INVALID', `verdict must be one of ${MES_PLAN_VERDICTS.join('|')}, received ${JSON.stringify(verdict)}`) };
  }
  return { ok: true, value: { dispatch_token, candidate_ref, candidate_digest, verdict } };
}

/** Closed transcript-record shape validation (a malformed record fails closed typed). */
function assertRecordShape(record: unknown): { readonly ok: false; readonly judgment: SourceIntakeJudgment } | { readonly ok: true; readonly value: SourceIntakeTranscriptRecord } {
  if (typeof record !== 'object' || record === null || Array.isArray(record)) {
    return { ok: false, judgment: fail('INTAKE.UNREADABLE', 'transcript record must be a closed object') };
  }
  const rec = record as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!KNOWN_RECORD_FIELDS.has(key)) {
      return { ok: false, judgment: fail('INTAKE.UNREADABLE', `transcript record carries unknown field ${JSON.stringify(key)}`) };
    }
  }
  const kind = rec.kind;
  if (typeof kind !== 'string' || !RECORD_KINDS.has(kind)) {
    return { ok: false, judgment: fail('INTAKE.UNREADABLE', `transcript record kind must be one of dispatch|inbound, received ${JSON.stringify(kind)}`) };
  }
  for (const field of ['dispatch_token', 'candidate_ref', 'candidate_digest', 'verdict'] as const) {
    const value = rec[field];
    if (!isNonEmptyString(value) || CONTROL_CHARS_RE.test(value)) {
      return { ok: false, judgment: fail('INTAKE.UNREADABLE', `transcript record field ${JSON.stringify(field)} must be a non-empty string without control characters`) };
    }
  }
  if (!SHA256_RE.test(rec.candidate_digest as string)) {
    return { ok: false, judgment: fail('INTAKE.UNREADABLE', 'transcript record candidate_digest must be a 64-char lowercase hex SHA-256') };
  }
  if (
    (rec.candidate_ref as string).startsWith('/') ||
    (rec.candidate_ref as string).includes('\\') ||
    (rec.candidate_ref as string).split('/').some((segment) => segment === '..' || segment === '.' || segment.length === 0)
  ) {
    return { ok: false, judgment: fail('INTAKE.UNREADABLE', `transcript record candidate_ref must be root-relative: ${JSON.stringify(rec.candidate_ref)}`) };
  }
  return {
    ok: true,
    value: {
      kind: kind as 'dispatch' | 'inbound',
      dispatch_token: rec.dispatch_token as string,
      candidate_ref: rec.candidate_ref as string,
      candidate_digest: rec.candidate_digest as string,
      verdict: rec.verdict as string,
    },
  };
}

/** Closed transcript shape validation (header + every record). */
function assertTranscriptShape(value: unknown): { readonly ok: false; readonly judgment: SourceIntakeJudgment } | { readonly ok: true; readonly value: SourceIntakeTranscript } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, judgment: fail('INTAKE.UNREADABLE', 'session transcript must be a closed object') };
  }
  const transcript = value as Record<string, unknown>;
  if (!isNonEmptyString(transcript.schema_version) || CONTROL_CHARS_RE.test(transcript.schema_version)) {
    return { ok: false, judgment: fail('INTAKE.UNREADABLE', 'transcript schema_version must be a non-empty string without control characters') };
  }
  if (!isNonEmptyString(transcript.session_identity) || CONTROL_CHARS_RE.test(transcript.session_identity)) {
    return { ok: false, judgment: fail('INTAKE.UNREADABLE', 'transcript header session_identity must be a non-empty string without control characters') };
  }
  if (!isNonEmptyString(transcript.cwd) || CONTROL_CHARS_RE.test(transcript.cwd)) {
    return { ok: false, judgment: fail('INTAKE.UNREADABLE', 'transcript header cwd must be a non-empty string without control characters') };
  }
  if (!Array.isArray(transcript.records)) {
    return { ok: false, judgment: fail('INTAKE.UNREADABLE', 'transcript records must be an array') };
  }
  const records: SourceIntakeTranscriptRecord[] = [];
  for (const raw of transcript.records) {
    const shaped = assertRecordShape(raw);
    if (!shaped.ok) return shaped;
    records.push(shaped.value);
  }
  return { ok: true, value: { schema_version: transcript.schema_version, session_identity: transcript.session_identity, cwd: transcript.cwd, records } };
}

/** The schema-v2 source tuple equality: ref + digest + verdict (never a cycle). */
function tupleEquals(record: SourceIntakeTranscriptRecord, request: SourceIntakeRequest): boolean {
  return (
    record.candidate_ref === request.candidate_ref &&
    record.candidate_digest === request.candidate_digest &&
    record.verdict === request.verdict
  );
}

/**
 * THE shared judgment core: closed request + parsed transcript + host
 * context → in-memory typed admission judgment. Pure: no filesystem, no
 * env, no persistence. Mechanical header preconditions + exactly-one
 * inbound record observation + dispatch cross-check all close here.
 */
export function judgeSourceIntake(
  request: unknown,
  transcript: SourceIntakeTranscript,
  hostContext: SourceIntakeHostContext,
): SourceIntakeJudgment {
  const shapedRequest = assertRequestShape(request);
  if (!shapedRequest.ok) return shapedRequest.judgment;
  const shapedTranscript = assertTranscriptShape(transcript);
  if (!shapedTranscript.ok) return shapedTranscript.judgment;

  // Mechanical header preconditions (all typed no-write).
  if (!(SOURCE_INTAKE_KNOWN_SCHEMA_VERSIONS as readonly string[]).includes(shapedTranscript.value.schema_version)) {
    return fail('INTAKE.UNKNOWN_SCHEMA', `record schema version ${JSON.stringify(shapedTranscript.value.schema_version)} is not a known schema version (${SOURCE_INTAKE_KNOWN_SCHEMA_VERSIONS.join('|')})`);
  }
  if (shapedTranscript.value.session_identity !== hostContext.session_identity) {
    return fail('INTAKE.SESSION_IDENTITY_MISMATCH', 'transcript header session identity does not match the current process session context');
  }
  if (shapedTranscript.value.cwd !== hostContext.project_root) {
    return fail('INTAKE.CWD_MISMATCH', `transcript header cwd ${JSON.stringify(shapedTranscript.value.cwd)} does not equal the project root ${JSON.stringify(hostContext.project_root)}`);
  }

  // Record observation: EXACTLY ONE inbound delivery record for the token, plus
  // its dispatch cross-check partner of the SAME token — both are OBSERVED here
  // so a missing record names the side that is actually absent (the own
  // successful send capture is a different mechanical failure from an absent
  // peer delivery, and one side missing silently suppresses the other).
  const inbound = shapedTranscript.value.records.filter(
    (record) => record.kind === 'inbound' && record.dispatch_token === shapedRequest.value.dispatch_token,
  );
  const dispatch = shapedTranscript.value.records.filter(
    (record) => record.kind === 'dispatch' && record.dispatch_token === shapedRequest.value.dispatch_token,
  );
  if (inbound.length === 0) {
    const absent =
      dispatch.length === 0
        ? 'no dispatch record (this branch froze no own successful send carrying the token) and no inbound delivery record'
        : `no inbound delivery record (${dispatch.length} dispatch record(s) carry the token)`;
    return fail('INTAKE.RECORD_MISSING', `${absent} for dispatch token ${JSON.stringify(shapedRequest.value.dispatch_token)}`);
  }
  if (inbound.length > 1) {
    return fail('INTAKE.RECORD_AMBIGUOUS', `multiple inbound delivery records for dispatch token ${JSON.stringify(shapedRequest.value.dispatch_token)} — exactly one is required`);
  }
  if (!tupleEquals(inbound[0], shapedRequest.value)) {
    return fail('INTAKE.RECORD_FACT_MISMATCH', 'the inbound delivery record schema-v2 source tuple (ref/digest/verdict) does not match the flow-declared tuple');
  }

  // Cross-check with the dispatch record of the SAME token in the SAME transcript.
  if (dispatch.length !== 1) {
    return fail('INTAKE.DISPATCH_MISMATCH', `expected exactly one dispatch record for token ${JSON.stringify(shapedRequest.value.dispatch_token)} — the dispatch cross-check cannot close`);
  }
  if (!tupleEquals(dispatch[0], shapedRequest.value)) {
    return fail('INTAKE.DISPATCH_MISMATCH', 'the dispatch record candidate tuple does not match the inbound delivery record / declared tuple');
  }

  // Closed in-memory admission pass — no session/agent/Link id, no raw content, nothing persisted.
  return { admitted: true };
}

/** Resolve the session-transcript locator from the process/Host context (addressing only). */
export function resolveSourceIntakeLocator(env: SourceIntakeEnv): string | undefined {
  const locator = env[SOURCE_INTAKE_TRANSCRIPT_ENV];
  return isNonEmptyString(locator) ? locator : undefined;
}

/**
 * Host entry: resolve the locator from the process/Host context, apply the
 * file preconditions (within session root, regular non-symlink, readable),
 * parse the transcript and judge through the shared core.
 */
export function observeSourceIntake(
  request: unknown,
  env: SourceIntakeEnv,
  hostContext: SourceIntakeHostContext,
): SourceIntakeJudgment {
  const shapedRequest = assertRequestShape(request);
  if (!shapedRequest.ok) return shapedRequest.judgment;

  const locator = resolveSourceIntakeLocator(env);
  if (locator === undefined) {
    return fail('INTAKE.NO_LOCATOR', `no session transcript locator in the process/Host context (env ${SOURCE_INTAKE_TRANSCRIPT_ENV}) — unaddressable`);
  }

  // Mechanical path preconditions: (a) the transcript must be a regular
  // non-symlink file (existence + file-ness FIRST — a missing path is
  // unreadable, a symlink is rejected regardless of its target); (b) its
  // realpath must lie within the Host session root.
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(locator);
  } catch {
    return fail('INTAKE.UNREADABLE', `cannot stat the transcript at ${JSON.stringify(locator)}`);
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    return fail('INTAKE.NOT_REGULAR', `transcript at ${JSON.stringify(locator)} is not a regular non-symlink file`);
  }
  let realLocator: string;
  let realSessionRoot: string;
  try {
    realLocator = fs.realpathSync(locator);
    realSessionRoot = fs.realpathSync(hostContext.session_root);
  } catch {
    return fail('INTAKE.OUTSIDE_SESSION_ROOT', `cannot resolve realpaths of the transcript locator / session root: ${locator}`);
  }
  if (realLocator === realSessionRoot || !realLocator.startsWith(realSessionRoot + path.sep)) {
    return fail('INTAKE.OUTSIDE_SESSION_ROOT', `transcript path ${JSON.stringify(locator)} is outside the Host session root ${JSON.stringify(hostContext.session_root)}`);
  }

  let raw: string;
  try {
    raw = fs.readFileSync(locator, 'utf8');
  } catch {
    return fail('INTAKE.UNREADABLE', `cannot read the transcript at ${JSON.stringify(locator)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail('INTAKE.UNREADABLE', `cannot parse the transcript JSON at ${JSON.stringify(locator)}`);
  }
  const shapedTranscript = assertTranscriptShape(parsed);
  if (!shapedTranscript.ok) return shapedTranscript.judgment;

  return judgeSourceIntake(request, shapedTranscript.value, hostContext);
}
