/**
 * Public `proofloop evidence publish|read` adapter (PO-S11-A-14..16).
 *
 * The controlled Flow Evidence mechanical entry — the ONLY public entry that
 * can select the controlled `evidence-publish` purpose; public `boundary
 * close` can never choose that purpose or a destination
 * (.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner).
 *
 * The request is a closed shape (PO-S11-A-15):
 *   - `evidence publish` — family + closed stage/delivery subject + exact
 *     source refs (`basis`) + the closed semantic event
 *     (event_kind/payload/binding) + expected git basis. There is NO
 *     destination path, NO durable facts array, NO snapshot and NO current
 *     chain pointer — the unit path / identity / relations are derived by the
 *     Runtime through the A-T05 publish transaction.
 *   - `evidence read` — the owner-declared closed `evidence_basis` exact-ref
 *     input (commit + root-relative path + sha256 + scope + trusted source
 *     refs, PO-S11-A-14). Missing basis leaves observation behavior
 *     unchanged; a malformed basis is typed no-write BEFORE any read.
 *
 * Every fail-closed condition maps onto the canonical typed failure envelope
 * (exit 2), never retries, never writes through a second Git implementation
 * and never runs inside a non-isolated lane of the canonical project root
 * (PO-S11-A-16); the canonical root's own exact identity is a legal target
 * (S28 ③) when every other guard holds.
 *
 * S11-B-T09/T10 wiring: `evidence publish` forwards the process/Host flow
 * admission context (S11-B-T07 canonical root + S11-B-T13 session delivery
 * transcript locators, env-class addressing only) to the publisher, whose
 * admission stays authoritative — absence of the canonical root locator fails
 * closed typed (ROOT_UNSAFE) and is never skipped. S68-B-T01 (§9.1 U16/O-S5):
 * a publish that carries its REAL Role Result (`role_result`) is admitted
 * without any source witness, so an absent/unreadable Host transcript is no
 * longer INTAKE_REJECTED for it; without that carrier the existing
 * parent-session cross-check still applies (INTAKE_REJECTED when unaddressable).
 */
import {
  errorEnvelope,
  evidenceReadFormFindings,
  evidenceRequestFailureCode,
  okEnvelope,
  publishRequestFromCli,
  validateWorkerResultOriginalShape,
  type CliCommand,
  type CliEnvelope,
  type CliRequestInput,
} from './proofloop-common';
import {
  publishEvidenceUnit,
  EvidencePublishError,
  type EvidencePublishContext,
  type EvidencePublishRequest,
} from '../evidence/flow-evidence-publish';

import { EvidenceError } from '../evidence/flow-evidence';
import { acquireTransactionLock, MesTransactionError } from '../mes/transaction';
import { readEvidenceUnit } from '../evidence/flow-evidence-read';
import { SourceAdmissionError, assertLegalTargetRoot } from '../evidence/source-admission';
import { SOURCE_INTAKE_TRANSCRIPT_ENV, type SourceIntakeEnv } from '../evidence/source-intake';
import {
  SOURCE_INTAKE_PARENT_SESSION_FILE_ENV,
  SOURCE_INTAKE_PARENT_SESSION_ID_ENV,
  corresponds,
  prepareSourceIntakeContext,
  readWorkerResultOriginal,
  type SourceIntakeExplicitLocator,
  type SourceIntakePreparation,
} from '../evidence/source-intake-session';

/** Process/Host locator env keys for the T09/T10 flow admission context
 * (addressing only, never authority): the S11-B-T07 canonical engineering
 * root, plus the inherited `PROOFLOOP_*` session transcript/root/identity
 * triple, which is kept ONLY so a stale inherited locator can be refused by
 * name — it is never a source of records (the parent Pi session addressed by
 * `PI_SESSION_FILE` / `PI_SESSION_ID` is the only one). Absent values keep the
 * accepted publisher admission failing closed typed — never a skipped guard. */
export const EVIDENCE_CANONICAL_ROOT_ENV = 'PROOFLOOP_EVIDENCE_CANONICAL_ROOT';
export const EVIDENCE_SESSION_ROOT_ENV = 'PROOFLOOP_EVIDENCE_SESSION_ROOT';
export const EVIDENCE_SESSION_IDENTITY_ENV = 'PROOFLOOP_EVIDENCE_SESSION_IDENTITY';
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The ONE dispatch token this publish closes (its event payload's own
 * `action_token`), used to scope the source-intake unreadable-presentation guard
 * to THIS call's Result carrier. An absent/unreadable value is forwarded as
 * absent (the whole-branch rule stays in force) — never guessed from history.
 */
function publishFocusToken(request: CliRequestInput): string | undefined {
  const payload = (request as { payload?: unknown }).payload;
  if (payload === null || typeof payload !== 'object') return undefined;
  const token = (payload as Record<string, unknown>).action_token;
  return typeof token === 'string' && token.length > 0 ? token : undefined;
}

/**
 * Resolve the flow/Host admission context for one evidence publish from the
 * process/Host context (addressing only — never authority): the S11-B-T07
 * canonical engineering root locator and the S41-A-T01 on-demand session source.
 *
 * The session source is prepared for THIS call only (`source-intake-session.ts`):
 *  - the parent Pi session context (`PI_SESSION_FILE` / `PI_SESSION_ID`, injected
 *    by pi into every tool subprocess) addresses the parent's own native branch +
 *    minimal capture entries, so `proofloop evidence publish` never needs a Host
 *    sidecar view or an inherited shared view;
 *  - a supplied locator triple (an INHERITED `PROOFLOOP_*` one included) is
 *    NEVER a fallback source: a failed parent-session derivation is returned as
 *    its own typed failure, and a locator can only ever restate the parent
 *    session this call already addresses. Because it is never consulted as a
 *    source, one process cannot select another session's view by naming it
 *    (strict session isolation, review finding SR-S41-INITIAL-01-03); the
 *    retired shared view name stays explicitly unaddressable;
 *  - no `process.env` value is ever written, so an unrelated later shell inherits
 *    nothing.
 *
 * Absent locator values are passed through as an absent context part so the
 * ACCEPTED publisher admission fails closed typed (ROOT_UNSAFE for the canonical
 * root; INTAKE_REJECTED only for a publish that carries no real Role Result
 * carrier either, S68-B-T01 §9.1 U16/O-S5) — never a skip, never a restored
 * bypass branch. A preparation
 * failure is never silently dropped: the caller keeps it so the public failure
 * reason still names the inner typed code and cause.
 */
interface EvidencePublishPreparation {
  readonly context: EvidencePublishContext;
  readonly intake: SourceIntakePreparation;
}

function resolveEvidencePublishContext(
  root: string,
  env: SourceIntakeEnv,
  canonicalRoot: string | undefined,
  focusToken: string | undefined,
): EvidencePublishPreparation {
  const transcript = env[SOURCE_INTAKE_TRANSCRIPT_ENV];
  const sessionRoot = env[EVIDENCE_SESSION_ROOT_ENV];
  const sessionIdentity = env[EVIDENCE_SESSION_IDENTITY_ENV];
  const explicit: SourceIntakeExplicitLocator | undefined =
    transcript !== undefined && sessionRoot !== undefined && sessionIdentity !== undefined
      ? { transcript, session_root: sessionRoot, session_identity: sessionIdentity }
      : undefined;
  const intake = prepareSourceIntakeContext(root, env, explicit, focusToken);
  return {
    context: {
      // S53-A-T01 / PO-S53-A-01: the locator's ABSENT state stays absent — the
      // context part is OMITTED (never collapsed into an empty string value),
      // which is the pre-existing missing-admission-input shape the publisher's
      // `canonicalRoot === undefined` branch judges. A PRESENT locator is passed
      // through unchanged (an empty string is a present-but-illegal VALUE).
      ...(canonicalRoot === undefined ? {} : { canonicalRoot }),
      ...(intake.ok ? { intake: intake.intake } : {}),
      // (S125-C) The parent Host session original addresses the accepted
      // frontend handoff / one-time question records. Addressing only; its
      // ABSENT state is preserved (never an empty-string stand-in) so library /
      // fixture publishes derive no frontend observation.
      ...(env[SOURCE_INTAKE_PARENT_SESSION_FILE_ENV] === undefined
        ? {}
        : {
            hostSession: {
              file: env[SOURCE_INTAKE_PARENT_SESSION_FILE_ENV] as string,
              ...(env[SOURCE_INTAKE_PARENT_SESSION_ID_ENV] === undefined
                ? {}
                : { sessionId: env[SOURCE_INTAKE_PARENT_SESSION_ID_ENV] as string }),
            },
          }),
    } as EvidencePublishContext,
    intake,
  };
}

/** S53-A-T01 / PO-S53-A-01 — MISSING-class attribution. A publish that carried
 * NO canonical root locator fails closed ROOT_UNSAFE in the library (a missing
 * admission input, never a skipped guard). The locator is ADDRESSED by the
 * process env `PROOFLOOP_EVIDENCE_CANONICAL_ROOT` (never by `--project-root`), so
 * the public reason names that source and states it was not provided instead of
 * leaving a missing locator readable as a target-root identity failure. Message
 * layer only: no new code, field, env key or fallback path. */
function missingCanonicalRootNote(): string {
  return ` — this call supplied no canonical root locator: the canonical root is addressed by the process env ${EVIDENCE_CANONICAL_ROOT_ENV} (never by \`--project-root\`), and that env locator was not provided (missing admission input, not a target root identity failure)`;
}

/**
 * S43-B-T01 / PO-S43-B-02 — wrapper mis-send note.
 *
 * The note is derived ONLY from THIS call's own parent-session source (the same
 * deliveries the intake just read) and ONLY for the very `INTAKE.RECORD_MISSING`
 * rejection it explains: the sender delivered this dispatch token's closed
 * packet inside a CLI wrapper, and the intake never unbundles a wrapper. It
 * names the wrapper shape and the bare-packet remedy; it never unwraps, never
 * adds a record, never changes the exactly-one counting and never guesses when
 * the source carries no wrapper evidence.
 */
function wrapperMisSendNote(preparation: SourceIntakePreparation, message: string, dispatchToken: unknown): string {
  if (!preparation.ok) return '';
  if (typeof dispatchToken !== 'string' || dispatchToken.length === 0) return '';
  if (!message.includes('INTAKE.RECORD_MISSING')) return '';
  // S43-R-002: the token is NOT correspondence. A wrapper body that carries the
  // same actionToken but a different sender / candidate ref / head / stage is a
  // DIFFERENT delivery, so the bare-packet remedy would not apply to this call.
  // Only a wrapper that matches a dispatch THIS branch really sent on the full
  // declared correspondence (the SAME `corresponds` owner a bare inbound record
  // uses) is this call's mis-send.
  const matches = preparation.wrapper_presentations.filter(
    (presentation) =>
      presentation.dispatch_token === dispatchToken &&
      preparation.dispatch_facts.some(
        (dispatch) => dispatch.dispatch_token === dispatchToken && corresponds(dispatch, presentation),
      ),
  );
  if (matches.length === 0) return '';
  const deliveries = [...new Set(matches.map((presentation) => JSON.stringify(presentation.envelope_id)))].join(', ');
  // S122-B-T01 / PO-S122-B-01: a Result body that repeated `herdr-link/1` is
  // a named double-wrapper mis-send. The nested envelope is never a trusted
  // inbound record; the remedy is the SAME source-constructed bare single-line
  // object under the same authorization (E2E-118).
  const linkMatches = matches.filter((presentation) => presentation.wrapper === 'link_envelope');
  const linkDeliveries = [...new Set(linkMatches.map((presentation) => JSON.stringify(presentation.envelope_id)))].join(', ');
  if (linkMatches.length > 0) {
    return ` — this call's own parent-session source shows the sender delivered this dispatch token's closed ${linkMatches[0].packet_kind} packet inside a second herdr-link/1 envelope (delivery ${linkDeliveries}): Result 正文又套了 herdr-link/1 transport envelope, so it is NOT a trusted inbound record; the original role must resend the same source-constructed bare single-line JSON object under the same authorization (同一授权下重发同源裸单行对象), never an embedded herdr-link/1 envelope`;
  }
  const shapes = [
    ...new Set(
      matches.map((presentation) =>
        presentation.wrapper === 'kind_payload' ? 'a {kind, payload} request wrapper' : 'a CLI result envelope wrapper',
      ),
    ),
  ].join(' / ');
  return ` — this call's own parent-session source shows the sender delivered this dispatch token's closed ${matches[0].packet_kind} packet inside ${shapes} (delivery ${deliveries}); the intake never unbundles a wrapper, so a wrapped packet is NOT a source record: the sender must send the bare packet itself as the delivery message (for example the stdout of \`proofloop envelope construct --wire\`), never the {kind, payload} CLI body or a CLI result envelope`;
}

/** Keep the inner typed intake code/cause of a failed source preparation visible
 * in the public failure reason (never a generic "unaddressable" only). */
function intakeDiagnosis(preparation: SourceIntakePreparation, message: string, dispatchToken: unknown): string {
  const note = wrapperMisSendNote(preparation, message, dispatchToken);
  if (preparation.ok) return `${message}${note}`;
  return `source intake preparation rejected this call's parent-session source before any intake read (${preparation.code}: ${preparation.reason}); ${message}${note}`;
}
/** Run one closed `evidence` operation and return the canonical CLI envelope. */
export function runEvidenceDomain(root: string, command: CliCommand, request: CliRequestInput): CliEnvelope {
  if (command.operation !== 'publish' && command.operation !== 'read') {
    return errorEnvelope(
      command,
      'RUNTIME.SCHEMA_MISMATCH',
      `unknown evidence operation "${String(command.operation)}" (closed set: publish|read)`,
    );
  }
  if (command.operation === 'publish') {
    if (request.family === undefined || request.event_kind === undefined || request.subject === undefined || request.basis === undefined) {
      return errorEnvelope(command, 'USAGE', 'evidence publish requires --json or --request with family, subject, basis and the closed event');
    }
    // S41-A-T01: the source for THIS publish is prepared on demand from the
    // parent Pi session's own events (+ the existing minimal capture entries)
    // into a call-scoped, session-isolated view. `process.env` is only READ;
    // nothing derived is ever exported back to it.
    // S53-A-T01 / PO-S53-A-01: the raw locator value is read ONCE here so the
    // absent state can be forwarded as absent AND named (env source) on the
    // public refusal without a second judgment.
    const canonicalLocator = process.env[EVIDENCE_CANONICAL_ROOT_ENV];
    const prepared = resolveEvidencePublishContext(root, process.env, canonicalLocator, publishFocusToken(request));
    try {
      const publishRequest = publishRequestFromCli(request);
      let releaseWritePhase: () => void;
      try {
        releaseWritePhase = acquireTransactionLock(root);
      } catch (error) {
        if (error instanceof MesTransactionError) {
          return errorEnvelope(command, 'EVIDENCE.NO_WRITE', `evidence-publish write phase refused before any write: ${error.message}`);
        }
        throw error;
      }
      try {
        const result = publishEvidenceUnit(root, publishRequest, {
          ...prepared.context,
          writePhaseLock: { release: releaseWritePhase },
        });
        if (result.no_write === true) {
          return errorEnvelope(command, 'EVIDENCE.NO_WRITE', result.no_write_reason ?? 'evidence publish refused (typed no-write)');
        }
        // (S131-A-T01 / contracts §1.7) The publish request carries a verdict
        // only for the Evidence family's own acceptance; it is never an inbound
        // receipt by itself and must not mint a new arrival guidance. Receipt
        // guidance is emitted by the verified receive entries (CV materialize /
        // native SPV & Reviewer receive), while publish keeps its own PVR/PA /
        // Review report / next_step responsibilities unchanged.
        return okEnvelope(command, result);
      } finally {
        releaseWritePhase?.();
      }
    } catch (error) {
      if (error instanceof EvidencePublishError) {
        // claim-3 (public failure state): the library's ACTUAL
        // head/index/worktree/published report is carried onto the public
        // typed persistence outcome — never dropped at the CLI boundary.
        const code = evidenceRequestFailureCode(error.code);
        // S41-A-T01 / PO-S41-A-03: when this call's own on-demand preparation
        // already failed typed, the public reason keeps that distinguishable
        // inner code + cause (a parse failure is never presented as a merely
        // missing record, and never as a skipped intake).
        // S43-B-T01 / PO-S43-B-02: the wrapper mis-send note is added to the
        // same typed rejection (never a new code, never a new record) and is
        // matched to THIS publish's dispatch token.
        const dispatchToken = request.payload?.action_token;
        const message =
          code === 'EVIDENCE.INTAKE_REJECTED'
            ? intakeDiagnosis(prepared.intake, error.message, dispatchToken)
            : // S53-A-T01 / PO-S53-A-01: a ROOT_UNSAFE refusal of a publish that
              // carried NO locator keeps its missing-class attribution (the env
              // locator source), never a target-root identity framing. A PRESENT
              // locator's refusal already carries its own value attribution.
              canonicalLocator === undefined && code === 'EVIDENCE.ROOT_UNSAFE'
              ? `${error.message}${missingCanonicalRootNote()}`
              : error.message;
        return errorEnvelope(command, code, message, error.report);
      }
      return errorEnvelope(command, 'EVIDENCE.RUNTIME_FAILURE', errorMessage(error));
    }
  }
// read: TWO mutually exclusive closed request forms (S122-C-T01). Exactly one
  // of the owner-declared `evidence_basis` exact-ref input and the frozen
  // Worker Result original form (`{result_id, action_token}`) is legal; mixing
  // them or sending neither is a named refusal owned by
  // `evidenceReadFormFindings` (the SAME finding the common shape assembly
  // prints) — never "any field is optional" and never a silent fallback.
  const formFindings = evidenceReadFormFindings(request);
  if (formFindings.length > 0) {
    const finding = formFindings[0];
    return errorEnvelope(command, finding.code, finding.message);
  }
  // PO-S11-B-14a target-root admission BEFORE any read: public read consumes
  // the SAME T07 legal-target-root ingress as publish. The canonical root's
  // OWN exact identity is legal (S28 ③); a DIFFERENT realpath worktree/lane
  // of the canonical common repository, an uninitialized/unsafe root or an
  // identity-unestablishable root is typed no-write before the exact reader
  // runs — the read-only nature of the operation never waives the accepted
  // admission obligation. The canonical-root locator comes from the
  // process/Host context (addressing only); absent → typed no-write
  // (ROOT_UNSAFE), never a skipped guard.
  // S53-A-T01 / PO-S53-A-01: the locator keeps its ABSENT state. An unset env
  // locator is a MISSING admission input — named as such (the env source that
  // addresses the canonical root, never `--project-root`), never collapsed into
  // an empty string value that would be judged as a broken target root.
  const canonicalRoot = process.env[EVIDENCE_CANONICAL_ROOT_ENV];
  if (canonicalRoot === undefined) {
    return errorEnvelope(command, 'EVIDENCE.ROOT_UNSAFE', `evidence read was given no canonical root locator: the canonical root is addressed by the process env ${EVIDENCE_CANONICAL_ROOT_ENV} (never by \`--project-root\`), and that env locator was not provided (missing admission input, not a target root identity failure), so the S11-B-T07 legal target root judgment on ${JSON.stringify(root)} cannot run — typed no-write before any read (PO-S11-B-14a)`);
  }
  try {
    assertLegalTargetRoot(root, canonicalRoot);
  } catch (error) {
    if (error instanceof SourceAdmissionError) {
      if (error.code === 'ADMISSION.ROOT_CANONICAL') {
        return errorEnvelope(command, 'EVIDENCE.CANONICAL_ROOT', `target root ${JSON.stringify(root)} is a worktree/lane of the canonical root's Git common repository, not the canonical root itself (S11-B-T07 legal target root admission ${error.code}: ${error.message}) — evidence read never runs on a non-isolated lane of the canonical engineering root — typed no-write before any read (PO-S11-B-14a)`);
      }
      if (error.code === 'ADMISSION.ROOT_UNINITIALIZED') {
        return errorEnvelope(command, 'EVIDENCE.ROOT_UNINITIALIZED', `target root ${JSON.stringify(root)} does not satisfy the mechanism initialization/safe-write precondition (S11-B-T07 legal target root admission ${error.code}: ${error.message}) — typed no-write before any read (PO-S11-B-14a)`);
      }
      if (error.code === 'ADMISSION.REQUEST_INVALID') {
        // S53-A-T01 / PO-S53-A-01: the judgment refused the locator VALUE itself
        // (empty / not an exact Git toplevel / an unresolvable path) — the public
        // reason is attributed to the canonical root locator value, never to the
        // target root's identity.
        return errorEnvelope(command, 'EVIDENCE.ROOT_UNSAFE', `the canonical root locator ${EVIDENCE_CANONICAL_ROOT_ENV} value ${JSON.stringify(canonicalRoot)} is not a legal canonical root (S11-B-T07 legal target root admission ${error.code}: ${error.message}) — the refusal is attributed to the canonical root locator's VALUE, not to the target root's identity, typed no-write before any read (PO-S11-B-14a)`);
      }
      return errorEnvelope(command, 'EVIDENCE.ROOT_UNSAFE', `target root ${JSON.stringify(root)} cannot establish a legal safe-write identity (S11-B-T07 admission ${error.code}: ${error.message}) — typed no-write before any read (PO-S11-B-14a)`);
    }
    throw error;
  }
  // S122-C-T01: the frozen Worker Result original form. The SAME target-root
  // admission above applies (one read ingress), and the retrieval itself is the
  // shared provenance resolver — no session view is derived, no MES fact and no
  // Git object is written, so the read stays a true zero-write.
  if (request.worker_result_original !== undefined) {
    const shapeError = validateWorkerResultOriginalShape(request.worker_result_original);
    if (shapeError !== undefined) {
      return errorEnvelope(
        command,
        'EVIDENCE.REQUEST_INVALID',
        `the "worker_result_original" request shape is not the closed {result_id, action_token} form: ${shapeError}`,
      );
    }
    const readRequest = request.worker_result_original as { result_id: string; action_token: string };
    const read = readWorkerResultOriginal(
      root,
      { resultId: readRequest.result_id, actionToken: readRequest.action_token },
      process.env,
    );
    if (!read.ok) {
      return errorEnvelope(
        command,
        'EVIDENCE.INTAKE_REJECTED',
        `evidence read could not retrieve the frozen Worker Result original for resultId ${JSON.stringify(readRequest.result_id)} (${read.code}): ${read.reason} — typed no-write; the result is never supplied by another session, a prompt or a model restatement`,
      );
    }
    return okEnvelope(command, {
      kind: 'worker_result',
      native_key: read.value.delivery.native_key,
      result_id: read.value.delivery.result_id,
      payload_digest: read.value.delivery.payload_digest,
      canonical_sha256: read.value.delivery.canonical_sha256,
      result: read.value.original,
    });
  }
  try {
    const basis = request.evidence_basis as {
      commit: string;
      path: string;
      sha256: string;
      scope: { kind: 'stage' | 'delivery'; stage_id?: string; delivery_cycle_id: string };
      trusted_source_refs: string[];
    };
    const unit = readEvidenceUnit(root, basis);
    return okEnvelope(command, unit);
  } catch (error) {
    if (error instanceof EvidenceError) {
      return errorEnvelope(command, evidenceRequestFailureCode(error.code), error.message);
    }
    return errorEnvelope(command, 'EVIDENCE.RUNTIME_FAILURE', errorMessage(error));
  }
}