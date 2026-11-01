/**
 * Proofloop v2 Source-Intake Host CAPTURE — S41 "minimal capture + on-demand
 * derivation" source branch (plan.md §"Source production branches"), B-oracle.
 *
 * What this file is: the receiver Host's MINIMAL, mechanical successful-send
 * capture. A real `herdr_link_send` tool result (`{status:'sent'}`, direct OR
 * codemode-nested) whose carried message contains EXACTLY ONE object accepted
 * by the EXISTING closed SPV dispatch validator is frozen into the receiver's
 * OWN session branch as the EXISTING `proofloop:source_intake_event` custom
 * entry (same entry type, same fact shape). The on-demand CLI path
 * (`proofloop evidence publish` → `packages/runtime/src/evidence/
 * source-intake-session.ts`) replays those entries (and the native events)
 * through the same Runtime implementation when it is actually asked for a
 * source.
 *
 * What this file deliberately does NOT do (S41 controlled boundary):
 *  - it never writes `process.env` (no publish, no write-then-restore) — the
 *    derived locator belongs to the on-demand call only;
 *  - it never derives or writes a source view: no
 *    `<sessionRoot>/proofloop-source-view.json`, no other session-root
 *    artifact — derivation lives only on the on-demand CLI path;
 *  - it does no peer discovery, and it adds no second validation layer: the
 *    dispatch/Result closed validators, the exact `(git_basis.head,
 *    candidate_plan_ref)` blob digest, identity/root/exactly-one-inbound and
 *    tuple correspondence all stay owned by the Runtime reader. This capture
 *    only asks the SAME Runtime functions (`sentResultRecipient` /
 *    `dispatchFactsFrom`) whether a send is a real dispatch, then appends the
 *    frozen facts once per native id.
 *
 * Honest limits (shared declaration ③): the resident capture is a bounded
 * preservation of real native events, not a second source ledger; a nested
 * send never appears in the transcript, so what is not captured here is simply
 * unaddressable on the on-demand path (a typed blocker there, never a
 * synthesized success). No same-UID/alias tamper-proofing claim. A Host process
 * that still has the OLD full-feature extension loaded is NOT replaced by this
 * file — that switch is a Host lifecycle action.
 */
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';

/**
 * The EXISTING durable session-entry type: ONE entry per real native event,
 * keyed by its native id. The Runtime reader owns the same value
 * (`SOURCE_INTAKE_CAPTURE_ENTRY_TYPE`); this is the same entry, not a copy of
 * the ledger.
 */
export const SOURCE_INTAKE_VIEW_ENTRY_TYPE = 'proofloop:source_intake_event';

/** The Link send tool (transport shape, not a ProofLoop schema). */
const SEND_TOOL_NAME = 'herdr_link_send';

/**
 * The ONE shared Runtime implementation of extraction / correspondence, next to
 * this extension in the same checkout. The resident capture never re-declares
 * the SPV schema; an absent build leaves it dormant (it never invents one).
 */
const RUNTIME_CAPTURE_MODULE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'packages',
  'runtime',
  'dist',
  'evidence',
  'source-intake-session.js',
);

/** Frozen dispatch facts: the Runtime-owned shape, passed through verbatim. */
type CapturedFacts = { readonly native_key: string } & Record<string, unknown>;

interface CaptureSeams {
  readonly entryType: string;
  readonly sentResultRecipient: (content: unknown) => string | undefined;
  readonly dispatchFactsFrom: (
    message: string,
    toolCallId: string,
    recipient: string,
    projectRoot: string,
  ) => CapturedFacts | undefined;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** Import a CommonJS Runtime build module without assuming the Host loader flavour. */
async function importRuntimeModule(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const namespace = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    const fallback = namespace.default;
    return fallback !== null && typeof fallback === 'object' ? (fallback as Record<string, unknown>) : namespace;
  } catch {
    return undefined;
  }
}

async function resolveCaptureSeams(): Promise<CaptureSeams | undefined> {
  const runtime = await importRuntimeModule(RUNTIME_CAPTURE_MODULE);
  if (runtime === undefined) return undefined;
  const entryType = runtime.SOURCE_INTAKE_CAPTURE_ENTRY_TYPE;
  const sentResultRecipient = runtime.sentResultRecipient;
  const dispatchFactsFrom = runtime.dispatchFactsFrom;
  if (!isNonEmptyString(entryType)) return undefined;
  if (typeof sentResultRecipient !== 'function' || typeof dispatchFactsFrom !== 'function') return undefined;
  return {
    entryType,
    sentResultRecipient: sentResultRecipient as CaptureSeams['sentResultRecipient'],
    dispatchFactsFrom: dispatchFactsFrom as CaptureSeams['dispatchFactsFrom'],
  };
}

let captureSeams: Promise<CaptureSeams | undefined> | undefined;

function loadCaptureSeams(): Promise<CaptureSeams | undefined> {
  captureSeams ??= resolveCaptureSeams();
  return captureSeams;
}

/** Native ids already frozen in the receiver's OWN branch (the dedupe key). */
function recordedNativeKeys(ctx: ExtensionContext, entryType: string): Set<string> {
  const keys = new Set<string>();
  for (const entry of ctx.sessionManager.getBranch()) {
    if (entry === null || typeof entry !== 'object') continue;
    const candidate = entry as { type?: unknown; customType?: unknown; data?: unknown };
    if (candidate.type !== 'custom' || candidate.customType !== entryType) continue;
    const data = candidate.data;
    if (data === null || typeof data !== 'object') continue;
    const nativeKey = (data as { native_key?: unknown }).native_key;
    if (isNonEmptyString(nativeKey)) keys.add(nativeKey);
  }
  return keys;
}

/** The successful-send result shape the Host recorded (`{status:'sent', to}`); anything else is not a dispatch. */
function sentResultRecipient(seams: CaptureSeams, content: unknown): string | undefined {
  return seams.sentResultRecipient(content);
}

export default function registerSourceIntakeCapture(pi: ExtensionAPI): void {
  // The ONLY registered hook: the receiver's OWN real successful Link send
  // (direct or codemode-nested — nested calls pass through the same
  // `tool_result` seam with a `<parent>/<n>` id and `parentToolCallId`).
  // Nothing here derives, publishes or discovers.
  pi.on('tool_result', async (event, ctx) => {
    if (event.toolName !== SEND_TOOL_NAME) return;
    if ((event as { isError?: unknown }).isError === true) return;
    const toolCallId = (event as { toolCallId?: unknown }).toolCallId;
    if (!isNonEmptyString(toolCallId)) return;
    const input = (event as { input?: Record<string, unknown> }).input;
    const carried = input?.message;
    const recipient = input?.to;
    if (typeof carried !== 'string' || !isNonEmptyString(recipient)) return;

    const seams = await loadCaptureSeams();
    if (seams === undefined) return;
    const sentTo = sentResultRecipient(seams, (event as { content?: unknown }).content);
    if (sentTo === undefined || sentTo !== recipient) return;

    // Same-shape facts from the SAME Runtime extractor (closed SPV validator +
    // exact dispatch-own `(head, ref)` blob digest). A send that is not exactly
    // one closed dispatch packet yields nothing: no second ledger, no synthesis.
    const facts = seams.dispatchFactsFrom(carried, toolCallId, recipient, ctx.cwd);
    if (facts === undefined) return;
    if (recordedNativeKeys(ctx, seams.entryType).has(facts.native_key)) return;

    pi.appendEntry(seams.entryType, facts);
  });
}
