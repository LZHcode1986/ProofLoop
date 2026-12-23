/**
 * Proofloop v2 Host FLOW CONTROL — ONE Host extension, ONE boundary (S98-D-T02).
 *
 * Why one file: `tech-spec/contracts.md#/entities/host-bounded-continuation-contract`
 * ("扩展合并", user ruling 2026-11-29) merges `proofloop-send-boundary.ts` +
 * `proofloop-source-intake.ts` + `proofloop-start-guard.ts` into this file;
 * `proofloop-mode.ts` stays independent (Brain Mode switch). The merge is a drift
 * guard, not a behaviour change: the three existing observable behaviours
 * (send-boundary validate, source-intake capture, lane start FORM guard) keep
 * their exact texts, and the shared layer is single-source — ONE Link
 * tool-capability declaration, ONE Runtime build load, ONE Brain Mode read (from
 * the mode extension's own session entry, never a copy of its state).
 *
 * The retired §3.5 `turn_end` successor reminder is NOT part of this file any
 * more: ADR-088 (U50) replaced its events, its work-item carrier and its
 * tri-state carriers with the ONE real workspace-idle observation below.
 *
 * Two new duties live here because this is the Host control boundary:
 *
 *   - §3.6 actual launch placement: after a real start receipt and BEFORE the first
 *     send to that agent, compare the receipt's own `cwd` / `foreground_cwd`
 *     (Herdr facts, start-time snapshot) with the trusted placement; missing,
 *     mismatched, ambiguous or deleted => named typed refusal, zero first packet.
 *     The receipt is Herdr Link's FLAT shape `{status, agent:<name>, kind, cwd,
 *     foreground_cwd}` and its own `agent` name must be THIS start's name: an
 *     unreadable receipt (missing / nested / unparsable) or a foreign one is not
 *     an attribution, so it refuses too. A declaration check never substitutes
 *     for it and no cwd is written into MES or Evidence.
 *     A start issued INSIDE CodeMode leaves the nested CALL record on the parent
 *     result (`nestedCalls.calls[]`) and no top-level start pair, so that attempt
 *     is read from the record plus the receipt the same result printed; a nested
 *     start with no readable receipt is still refused, never waved through.
 *     A send issued INSIDE CodeMode is read from the same nested records: a
 *     `status:"ok"` send record with readable arguments attributes its recipient
 *     (so that agent's later ACK-only message is NOT a "first packet"), while a
 *     record whose arguments the Host dropped (only `argumentsBytes` remains)
 *     is named in the refusal, never silently assumed sent or unsent — and, since
 *     ruling #52, only when that record cannot be shown to have ended before this
 *     start began (an earlier branch entry proves it; one script's in-script order
 *     proves nothing).
 *   - §3.5 Host workspace-idle self-check reminder (U50 / ADR-088): when Herdr
 *     reports THIS workspace as idle or `done`, wake Brain ONCE with a custom
 *     message that asks it to self-check `stop` (workflow §7) and the user's own
 *     `finish`. Not a Gate: no MES fact, no Evidence, no write precondition, no
 *     work-item judgement, no second workflow controller and no polling. The
 *     trigger is Herdr's own workspace `agent_status` (socket
 *     `pane.agent_status_changed` pushes + a live snapshot read-back); the dedupe
 *     state is this process's memory plus ONE session entry per delivered
 *     reminder. Only another pane still `working` / `blocked` ends the episode as
 *     busy (Herdr's `done` and `unknown` panes are not work in progress). A worker
 *     pane in the same workspace is dormant (its own `proofloop:brain_mode` entry
 *     decides).
 *
 * Scope discipline: it writes no MES fact, no Evidence and no business state; its
 * only file write is the §3.5 diagnostic scratch log under the project root's
 * `.proofloop/logs/`, and it reads no `process.env` outside the ONE
 * Herdr-environment read; it adds no
 * Link tool, no capability, no error code and no envelope field.
 */
import { Worker } from "node:worker_threads";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// ---------------------------------------------------------------------------
// §1 ONE Link tool-capability declaration (the closed tool-name set, once).
//
// The gateway tool carries every capability; a directly registered Tier-1 tool
// carries exactly one. Every consumer below derives its own view from this ONE
// table, so a second hand-written name list can never drift from it.
// ---------------------------------------------------------------------------
export interface LinkToolEntry {
  readonly capability: "start" | "send" | "reply";
  readonly shape: "gateway" | "direct";
  readonly toolNames: readonly string[];
}

export const LINK_TOOL_ENTRIES: readonly LinkToolEntry[] = [
{ capability: 'start', shape: 'gateway', toolNames: ['mcp__herdr_link__herdr_link'] },
  {
    capability: 'start',
    shape: "direct",
    toolNames: ['herdr_link_start', 'mcp__herdr_link__herdr_link_start'],
  },
{ capability: 'send', shape: 'gateway', toolNames: ['mcp__herdr_link__herdr_link'] },
  {
    capability: 'send',
    shape: "direct",
    toolNames: ['herdr_link_send', 'mcp__herdr_link__herdr_link_send'],
  },
  {
    capability: 'reply',
    shape: "direct",
    toolNames: ['herdr_link_reply', 'mcp__herdr_link__herdr_link_reply'],
  },
];

type LinkCapability = LinkToolEntry["capability"];

function entriesFor(capabilities: readonly LinkCapability[]): readonly LinkToolEntry[] {
  return LINK_TOOL_ENTRIES.filter((entry) => capabilities.includes(entry.capability));
}

function namesFor(capabilities: readonly LinkCapability[]): ReadonlySet<string> {
  return new Set(entriesFor(capabilities).flatMap((entry) => [...entry.toolNames]));
}

/** Start entries — the §5.1 launch-FORM guard. */
export const LINK_START_ENTRIES: readonly LinkToolEntry[] = entriesFor(['start']);
/** Send entries — the A1 dispatch-validate boundary judges send and reply alike. */
export const LINK_SEND_ENTRIES: readonly LinkToolEntry[] = entriesFor(['send', 'reply']);

const START_TOOL_NAMES = namesFor(['start']);
const SEND_TOOL_NAMES = namesFor(['send', 'reply']);
/** Capture is for real SENDS only: replies were never captured (unchanged). */
const CAPTURE_TOOL_NAMES = namesFor(['send']);
const LINK_TOOL_NAMES = new Set([...START_TOOL_NAMES, ...SEND_TOOL_NAMES]);

// The send-entry view is the §1 declaration filtered to send|reply.

const DIST_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'packages', 'runtime', 'dist');
const REGISTRY_MODULE = path.join(DIST_ROOT, 'envelope', 'registry.js');
const ENTRY_MODULE = path.join(DIST_ROOT, 'cli', 'proofloop-envelope.js');
// (S88-C-T01 / contracts §1.8 C1) The supply comes from the SAME Runtime build:
// the bare `work-item` query entry (the ONE read-only current-work-item read) and
// the §1.8 covered-dispatch declaration. Neither is re-declared here.
const WORK_ITEM_QUERY_MODULE = path.join(DIST_ROOT, 'cli', 'proofloop.js');
const WORK_ITEM_REFUSAL_MODULE = path.join(DIST_ROOT, 'mes', 'work-item-refusal.js');
// (S98-D-T02 merge) The ONE capture seam module of the SAME build.
const SOURCE_INTAKE_SESSION_MODULE = path.join(DIST_ROOT, 'evidence', 'source-intake-session.js');
// (S125-A-T01) The frontend handoff record/presentation module of the SAME build.
const FRONTEND_HANDOFF_MODULE = path.join(DIST_ROOT, 'evidence', 'frontend-handoff.js');
// (S130-A-T01) Stage Review review_materials semantic verification owner.
const STAGE_REVIEW_MATERIALS_MODULE = path.join(DIST_ROOT, 'evidence', 'stage-review-materials.js');

// (user rule 2026-12-07) The workspace-idle reminder's FLOW judge: the SAME
// `runStatusDomain` observer the `status` CLI prints, from the ONE Runtime build
// above (`WORK_ITEM_QUERY_MODULE`). No second MES read exists. It runs on a
// WORKER THREAD: the read is synchronous and spawns one `git` per cycle/Stage
// closure read (≈500 spawns, ~2 s on a mature project), so calling it on the
// Host's own loop froze the TUI for the length of the read.
export function isFlowIdleObservation(result: Record<string, unknown> | undefined): boolean {
  if (!isRecord(result)) return false;
  if (result.observation === 'idle') return true;
  const terminal = result.project_terminal;
  return isRecord(terminal) && terminal.project_ready === true;
}

/** The outcome of the ONE flow-idle read: the suppression judge's input. */
export interface FlowIdleObservation {
  readonly idle: boolean;
  /**
   * The TECHNICAL failure that kept the reminder (a missing build, an entry that
   * throws, a timeout, an unreadable answer). Absent means the read answered —
   * including a typed refusal, which is a legal "not observed idle", never a
   * technical failure.
   */
  readonly reason?: string;
}

/**
 * The flow-idle read's ONE injection point. The locator's failure legs drive it
 * (a throw / an absent answer); every other caller leaves it absent and gets the
 * real off-thread `status` read below.
 */
export interface FlowIdleReadSeams {
  readonly observe?: (root: string) => Promise<FlowIdleObservation>;
}

/** A bounded read: an observation that never answers is not a reason to hang. */
const FLOW_IDLE_READ_TIMEOUT_MS = 30_000;

/**
 * The read body, run on a WORKER thread: the same build's `runStatusDomain` (the
 * entry the `status` CLI prints), required and called there. It is synchronous by
 * nature — which is exactly why it may not run on the Host's own event loop.
 */
const FLOW_IDLE_WORKER_SOURCE = [
  "const { parentPort, workerData } = require('node:worker_threads');",
  '(async () => {',
  '  try {',
  '    const entry = require(workerData.cliPath);',
  '    const envelope = entry.runStatusDomain(workerData.root, { detail: false, jsonOutput: true });',
  "    parentPort.postMessage({ kind: 'answered', envelope });",
  '  } catch (error) {',
  "    parentPort.postMessage({ kind: 'failed', reason: String((error && error.message) || error) });",
  '  }',
  '})();',
].join('\n');

/**
 * The REAL flow-idle read: the SAME build's `status` observation, on a WORKER
 * thread.
 *
 * Why a thread: `runStatusDomain` re-derives the whole cycle closure with one
 * `git` spawn per Stage/Evidence read (≈500 spawns, ~2 s on a mature project). On
 * the Host's loop it froze the TUI before every reminder; the worker keeps that
 * work off the loop, and the mechanism still starts no process and polls nothing
 * — the read is made only for a push-driven reminder candidate.
 *
 * The answer is the same envelope the CLI prints, judged by the same
 * `isFlowIdleObservation`: no second MES read exists. Every technical failure
 * resolves `idle: false` (the reminder keeps its previous behaviour) with the
 * reason kept for the project scratch log.
 */
export function observeFlowIdleOffThread(
  root: string,
  options: { readonly cliPath?: string; readonly timeoutMs?: number } = {},
): Promise<FlowIdleObservation> {
  const cliPath = options.cliPath ?? WORK_ITEM_QUERY_MODULE;
  const timeoutMs = options.timeoutMs ?? FLOW_IDLE_READ_TIMEOUT_MS;
  return new Promise((resolve) => {
    let settled = false;
    let worker: Worker;
    try {
      worker = new Worker(FLOW_IDLE_WORKER_SOURCE, { eval: true, workerData: { cliPath, root } });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      resolve({ idle: false, reason: `the status observation could not start: ${reason}` });
      return;
    }
    const finish = (observation: FlowIdleObservation): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(observation);
    };
    const timer = setTimeout(
      () => finish({ idle: false, reason: `the status observation did not answer within ${timeoutMs}ms` }),
      timeoutMs,
    );
    // A Host observation never keeps the Pi process alive on its own.
    (timer as { unref?: () => void }).unref?.();
    worker.unref();
    worker.once('message', (message: unknown) => {
      if (!isRecord(message)) {
        finish({ idle: false, reason: 'the status observation answered in an unreadable shape' });
        return;
      }
      if (message.kind === 'failed') {
        finish({ idle: false, reason: `the status observation threw: ${String(message.reason)}` });
        return;
      }
      const envelope = isRecord(message.envelope) ? message.envelope : undefined;
      // A typed refusal is the read working: the flow is simply not observed
      // idle, so the reminder keeps its eligibility without a failure line.
      if (envelope?.ok !== true) {
        finish({ idle: false });
        return;
      }
      finish({ idle: isFlowIdleObservation(isRecord(envelope.result) ? envelope.result : undefined) });
    });
    worker.once('error', (error: Error) => {
      finish({ idle: false, reason: `the status observation could not start: ${error.message}` });
    });
    worker.once('exit', (code: number) => {
      finish({ idle: false, reason: `the status observation stopped without an answer (exit ${code})` });
    });
  });
}
export interface SendBoundarySeams {
  readonly isEnvelopeKind: (value: unknown) => boolean;
  readonly envelopeKinds: readonly string[];
  readonly envelopeEntry: (operation: unknown, kind: unknown, input: unknown) => unknown;
  /**
   * (§1.8 C1) Is this envelope kind a dispatch that CONSTITUTES Stage
   * progression? Read from the Runtime build's own declaration, never from a
   * second list in the Host.
   */
  readonly isProgressionDispatchKind?: (kind: string) => boolean;
  /**
   * (§1.8 C1) The covered dispatch kind a Role Skill pointer addresses. A real
   * dispatch carries NO `kind` field (the kind is the entry's own argument), so
   * this owner-declared role → kind binding is what makes the real send form
   * judgeable at all.
   */
  readonly progressionDispatchKindOfRole?: (role: string) => string | undefined;
  /**
   * (§1.8 C1) The bounded, same-source work-item supply of one trust root — the
   * SAME read-only projection the W1 / W2 refusals use. Absent build ⇒ absent
   * supply (the Host then stays exactly as before).
   */
  readonly workItemRefusalSupply?: (root: string) => string | undefined;
  /**
   * (S100-C-T03 / PO-S100-C-03) The registered kind whose OWN closed
   * declaration declares this payload discriminant (`kind` field with a single
   * enum literal). One registered kind names its wire form this way
   * (`task_result_ack` → `kind: TASK_RESULT_ACK`), so its construct output
   * carries a discriminant that is NOT the registered kind name. Derived from
   * the SAME `ENVELOPE_REGISTRY` declarations the family validate executes —
   * never a second list in the Host. Absent build ⇒ absent mapping.
   */
  readonly envelopeKindOfDeclaredDiscriminant?: (value: unknown) => string | undefined;
  /**
   * (S130-A-T01) Stage Review 组包材料的只读语义核验 owner：在闭合形状校验之后，
   * 对实际发送的 stage_reviewer_dispatch 从当前真实 Git/MES 状态重派生并逐项比对。
   * 缺项目根时 fail closed；其他 kind 不参与。
   */
  readonly stageReviewMaterialsViolation?: (
    kind: string,
    payload: Record<string, unknown>,
    context?: SendBoundaryContext,
  ) => string | undefined;
}

/** The trust root of one send: the host project context (never the packet). */
export interface SendBoundaryContext {
  readonly projectRoot?: string;
}

export interface SendBoundaryDecision {
  readonly block: true;
  readonly reason: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Import a CommonJS Runtime build module without assuming the Host loader
 * flavour. ONE cache: every consumer in this file resolves the SAME build once
 * (the "Runtime build 加载（一次）" half of the merge, mechanically).
 *
 * The cache key is the module path, so a build that failed to load ONCE (a
 * rebuild that had not finished, a half-written dist, an export the current
 * call site needs but that older build lacks) must not stay unusable for the
 * life of the process: the caller gets exactly ONE retry against the current
 * dist and the cache entry is replaced with that attempt. A cached module that
 * IS usable is reused as before — no call site re-imports a successful load.
 */
const runtimeModuleCache = new Map<string, Promise<Record<string, unknown> | undefined>>();

function importRuntimeModule(
  file: string,
  requiredExports: readonly string[] = [],
): Promise<Record<string, unknown> | undefined> {
  const load = (): Promise<Record<string, unknown> | undefined> =>
    (async () => {
      try {
        const namespace = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
        const fallback = namespace.default;
        return fallback !== null && typeof fallback === 'object' ? (fallback as Record<string, unknown>) : namespace;
      } catch {
        return undefined;
      }
    })();
  const usable = (module: Record<string, unknown> | undefined): module is Record<string, unknown> =>
    module !== undefined && requiredExports.every((name) => typeof module[name] === 'function');

  let pending = runtimeModuleCache.get(file);
  if (pending === undefined) {
    pending = load();
    runtimeModuleCache.set(file, pending);
    return pending;
  }
  return (async () => {
    const cached = await pending;
    if (usable(cached)) return cached;
    // This cached resolution is unusable at THIS call site: re-import once from
    // the current dist and let that attempt replace the cache.
    const retried = load();
    runtimeModuleCache.set(file, retried);
    return retried;
  })();
}

/** Resolve the seams from the SAME Runtime build the CLI uses (never re-declared). */
export async function resolveSendBoundarySeams(): Promise<SendBoundarySeams | undefined> {
  const registry = await importRuntimeModule(REGISTRY_MODULE);
  const entry = await importRuntimeModule(ENTRY_MODULE);
  if (registry === undefined || entry === undefined) return undefined;
  const kinds = registry.ENVELOPE_KINDS;
  const isKind = registry.isEnvelopeKind;
  const envelopeEntry = entry.envelopeEntry;
  if (!Array.isArray(kinds) || typeof isKind !== 'function' || typeof envelopeEntry !== 'function') return undefined;
  // (S100-C-T03 / PO-S100-C-03) The declared-discriminant map is derived from
  // the SAME registry declarations the family validate executes: a kind whose
  // own closed declaration declares a `kind` field with exactly one enum
  // literal names its wire form by that literal. Ambiguous literals (two kinds
  // claiming one literal) are never guessed into a kind.
  const registryEntries = registry.ENVELOPE_REGISTRY;
  const discriminantKinds = new Map<string, string>();
  const ambiguousDiscriminants = new Set<string>();
  if (isRecord(registryEntries)) {
    for (const [kind, declarationEntry] of Object.entries(registryEntries)) {
      if (!isRecord(declarationEntry) || !Array.isArray(declarationEntry.fields)) continue;
      for (const field of declarationEntry.fields) {
        if (!isRecord(field) || field.name !== 'kind' || !isRecord(field.kind)) continue;
        if (field.kind.kind !== 'enum' || !Array.isArray(field.kind.values) || field.kind.values.length !== 1) continue;
        const literal = field.kind.values[0];
        if (typeof literal !== 'string') continue;
        const previous = discriminantKinds.get(literal);
        if (previous !== undefined && previous !== kind) {
          // Two kinds claiming one wire literal is never guessed into a kind.
          ambiguousDiscriminants.add(literal);
          discriminantKinds.delete(literal);
          continue;
        }
        if (!ambiguousDiscriminants.has(literal)) discriminantKinds.set(literal, kind);
      }
    }
  }
  const kindOfDiscriminant = (value: unknown): string | undefined =>
    typeof value === 'string' ? discriminantKinds.get(value) : undefined;
  // (§1.8 C1) Optional amendments of the SAME build: a build without them keeps
  // the exact previous behaviour (dormant, never a guessed second schema).
  const query = await importRuntimeModule(WORK_ITEM_QUERY_MODULE);
  const refusal = await importRuntimeModule(WORK_ITEM_REFUSAL_MODULE);
  const supply = query?.readWorkItemRefusalSupply;
  const isProgression = refusal?.isProgressionDispatchKind;
  const kindOfRole = refusal?.progressionDispatchKindOfRole;
  const materialsModule = await importRuntimeModule(STAGE_REVIEW_MATERIALS_MODULE);
  const materialsViolation = materialsModule?.stageReviewMaterialsViolation;
  return {
    isEnvelopeKind: isKind as (value: unknown) => boolean,
    envelopeKinds: kinds as readonly string[],
    envelopeEntry: envelopeEntry as SendBoundarySeams['envelopeEntry'],
    ...(discriminantKinds.size > 0
      ? { envelopeKindOfDeclaredDiscriminant: kindOfDiscriminant }
      : {}),
    ...(typeof isProgression === 'function'
      ? { isProgressionDispatchKind: isProgression as (kind: string) => boolean }
      : {}),
    ...(typeof kindOfRole === 'function'
      ? { progressionDispatchKindOfRole: kindOfRole as (role: string) => string | undefined }
      : {}),
    ...(typeof supply === 'function'
      ? { workItemRefusalSupply: supply as (root: string) => string | undefined }
      : {}),
    ...(typeof materialsViolation === 'function'
      ? {
          stageReviewMaterialsViolation: materialsViolation as SendBoundarySeams['stageReviewMaterialsViolation'],
        }
      : {}),
  };
}

/**
 * Extract the balanced `{...}` spans of a message, in order. A Role Skill
 * pointer line and prose around them are ignored. Nested braces (objects in
 * arrays) are tracked so a candidate is never cut in half.
 */
export interface JsonObjectSpan {
  readonly text: string;
  /** 0-based character offset of the span's opening brace in the message. */
  readonly start: number;
}

/**
 * Extract the balanced `{...}` spans of a message WITH their offset, in order. A
 * Role Skill pointer line and prose around them are ignored. Nested braces
 * (objects in arrays) are tracked so a candidate is never cut in half.
 *
 * The offset is what makes a multi-object refusal NAME the ambiguity instead of
 * only counting it (`tech-spec/contracts.md#/entities/first-dispatch-attribution-diagnostics`).
 */
export function jsonObjectSpanRecords(message: string): JsonObjectSpan[] {
  const spans: JsonObjectSpan[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < message.length; i += 1) {
    const ch = message[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
      continue;
    }
    if (ch === '}') {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0 && start !== -1) {
        spans.push({ text: message.slice(start, i + 1), start });
        start = -1;
      }
    }
  }
  return spans;
}

/** The span texts only — the shape every earlier consumer reads. */
export function jsonObjectSpans(message: string): string[] {
  return jsonObjectSpanRecords(message).map((span) => span.text);
}

/**
 * Every settable JSON object of a message, with the offset its brace starts at.
 * A span that does not parse (or is not an object) is prose, not a packet, and
 * is skipped — the same rule every earlier consumer applied.
 */
interface ParsedObjectSpan {
  readonly payload: Record<string, unknown>;
  readonly start: number;
}

function parsedObjectSpans(message: string): ParsedObjectSpan[] {
  const found: ParsedObjectSpan[] = [];
  for (const span of jsonObjectSpanRecords(message)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(span.text);
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    found.push({ payload: parsed, start: span.start });
  }
  return found;
}

/**
 * Does this payload name a constrained envelope? A registered `kind` OR the
 * kind's OWN declared wire discriminant (one registered kind declares its
 * discriminant as a payload field — `task_result_ack`). Both come from the SAME
 * Runtime registry declaration; the Host keeps no second rule.
 */
function isJudgedEnvelope(payload: Record<string, unknown>, seams: SendBoundarySeams): boolean {
  return seams.isEnvelopeKind(payload.kind) || seams.envelopeKindOfDeclaredDiscriminant?.(payload.kind) !== undefined;
}

/**
 * EVERY registered-kind JSON object in one message. A send carries exactly one
 * packet; two registered candidates mean the constrained envelope is NOT
 * uniquely determined, which the accepted Plan requires to fail closed (the
 * 2026-11-14 CV counterexample: a valid `spv_dispatch` followed by a malformed
 * second one was sent because only the FIRST candidate was judged).
 */
export function envelopeCandidates(message: string, seams: SendBoundarySeams): Record<string, unknown>[] {
  return parsedObjectSpans(message)
    .filter((span) => isJudgedEnvelope(span.payload, seams))
    .map((span) => span.payload);
}

/**
 * The machine-readable half of a dispatch-form refusal (`tech-spec/contracts.md#/entities/first-dispatch-attribution-diagnostics`):
 * the target kind, the JSON-object count and the character offset of every
 * object, so the ambiguity is NAMED and locatable, not only counted.
 *
 * `first_extra` is the offset of the first object beyond the one allowed packet
 * (`none` when the form carries zero or one object); `positions=none` is the
 * pointer-without-packet form.
 */
function dispatchFormClause(kind: string, positions: readonly number[]): string {
  const list = positions.length === 0 ? 'none' : positions.join(',');
  const firstExtra = positions.length > 1 ? String(positions[1]) : 'none';
  return `[dispatch_form kind=${kind} objects=${positions.length} positions=${list} first_extra=${firstExtra}]`;
}

/** What follows the Role Skill pointer line: the body of a first-dispatch form. */
function pointerLineBody(message: string): string {
  const newline = message.indexOf('\n');
  return newline === -1 ? '' : message.slice(newline + 1).trim();
}

/** The owner-declared Role Skill pointer shape (`workflow.md` §5.1 step 7), verbatim. */
const ROLE_SKILL_POINTER = /^Role Skill（执行角色任务前先读取）：\.agents\/skills\/([A-Za-z0-9._-]+)\/SKILL\.md$/u;

/**
 * The MESSAGE of any registered real send entry, whichever shape it arrives in.
 *
 * The gateway presents `{action: 'send' | 'reply', arguments: {message}}`; the
 * directly registered tools present `{to, message}` (no `action` at all). A
 * non-send gateway action, or any input without a non-empty message, is not a
 * send and yields `undefined` — the boundary then stays exactly as before.
 */
export function sendBoundaryMessage(input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  const action = input.action;
  if (action !== undefined && action !== 'send' && action !== 'reply') return undefined;
  const nested = isRecord(input.arguments) ? input.arguments.message : undefined;
  for (const value of [nested, input.message]) {
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

/**
 * The target role a message addresses, read from the OWNER-DECLARED Role Skill
 * pointer (`workflow.md` §5.1 step 7: the pointer owns the FIRST line and its
 * exact shape is `Role Skill（执行角色任务前先读取）：.agents/skills/<config_agent>/SKILL.md`).
 *
 * Returns `undefined` when the first line is not that pointer — a message that
 * names no role is never guessed into one.
 */
export function roleSkillRole(message: string): string | undefined {
  const newline = message.indexOf('\n');
  const firstLine = (newline === -1 ? message : message.slice(0, newline)).trim();
  const match = ROLE_SKILL_POINTER.exec(firstLine);
  return match === null ? undefined : match[1];
}

/** The FIRST registered candidate (kept for callers that only need the shape). */
export function envelopeCandidate(message: string, seams: SendBoundarySeams): Record<string, unknown> | undefined {
  return envelopeCandidates(message, seams)[0];
}

/**
 * (§1.8 C1 / PO-S88-08, PO-S88-09) Append the bounded, same-source work-item
 * supply to the refusal of a STAGE-PROGRESSION dispatch.
 *
 * The supply is the SAME projection the W1 / W2 refusals use (the Runtime
 * build's own read-only current-work-item query), read from the HOST project
 * context — never from the refused packet. A kind that is not a progression
 * dispatch, an undecidable project state and a missing build keep the reason
 * byte-identical: everything else the boundary already refused stays refused
 * with its own diagnostics (§1.8 收窄 + 停止条件).
 */
function withWorkItemSupply(
  reason: string,
  kind: unknown,
  seams: SendBoundarySeams,
  context: SendBoundaryContext | undefined,
): string {
  if (typeof kind !== 'string' || typeof seams.isProgressionDispatchKind !== 'function') return reason;
  if (!seams.isProgressionDispatchKind(kind)) return reason;
  const root = context?.projectRoot;
  if (typeof root !== 'string' || root.length === 0) return reason;
  if (typeof seams.workItemRefusalSupply !== 'function') return reason;
  let supply: string | undefined;
  try {
    supply = seams.workItemRefusalSupply(root);
  } catch {
    // The supply is a read-only amendment of an ALREADY-refused send: a failed
    // read never changes the refusal, it only means no supply.
    return reason;
  }
  if (supply === undefined) return reason;
  return `${reason}\n${supply}`;
}

/**
 * Decide whether ONE send call must be refused. Pure given the seams, so the
 * locator leg drives it with the real Runtime build (no live Host needed).
 */
export function sendBoundaryViolation(
  input: unknown,
  seams: SendBoundarySeams | undefined,
  context?: SendBoundaryContext,
): SendBoundaryDecision | undefined {
  if (seams === undefined) return undefined;
  if (!isRecord(input)) return undefined;
  const message = sendBoundaryMessage(input);
  if (message === undefined) return undefined;

  const objects = parsedObjectSpans(message);
  const candidates = objects.filter((entry) => isJudgedEnvelope(entry.payload, seams));
  const role = roleSkillRole(message);
  const roleKind = role === undefined ? undefined : seams.progressionDispatchKindOfRole?.(role);

  // (§5.1 step 7 / PO-S122-A-01, PO-S122-A-02) The FIRST DISPATCH form is the
  // pointer line and exactly ONE packet. Its two shape failures use the SAME
  // family and NAME the target kind, the object count and where the ambiguity
  // is: a briefing that carries the pointer but no packet (the order is pointer
  // line FIRST, then the packet), and a message that smuggles a second JSON
  // object next to the packet.
  if (roleKind !== undefined && objects.length > 1) {
    return {
      block: true,
      reason: withWorkItemSupply(
        `DISPATCH_INVALID: the ${roleKind} dispatch message carries ${objects.length} JSON objects — ` +
          `a canonical dispatch send carries exactly ONE packet after the Role Skill pointer of ${String(role)}; not sent. ` +
          `${dispatchFormClause(roleKind, objects.map((entry) => entry.start))} ` +
          `Turn the explanatory JSON example into plain text and resend the one dispatch packet that passes the same validate as its family entry.`,
        roleKind,
        seams,
        context,
      ),
    };
  }
  if (roleKind !== undefined && objects.length === 0 && pointerLineBody(message).length > 0) {
    return {
      block: true,
      reason: withWorkItemSupply(
        `DISPATCH_INVALID: the ${roleKind} first dispatch carries the Role Skill pointer of ${String(role)} but NO packet, and a briefing cannot be the first packet — ` +
          `the order is the pointer line FIRST, then exactly ONE ${roleKind} packet immediately after it; not sent. ` +
          `${dispatchFormClause(roleKind, [])} ` +
          `Send the pointer line followed by the construct output of the ${roleKind} packet; any further explanation may follow as its own later message.`,
        roleKind,
        seams,
        context,
      ),
    };
  }

  if (candidates.length > 1) {
    const kinds = candidates.map((entry) => String(entry.payload.kind));
    return {
      block: true,
      reason:
        `DISPATCH_INVALID: the message carries ${candidates.length} registered envelopes (${kinds.join(', ')}) — ` +
        `a send carries exactly ONE packet, so the constrained envelope is not uniquely determined; not sent. ` +
        `${dispatchFormClause(kinds.join(','), candidates.map((entry) => entry.start))} ` +
        `Send the one packet whose content you mean (turn any explanatory JSON example into plain text), ` +
        `after it passes the same validate as its family entry.`,
    };
  }
  if (candidates.length === 1 && objects.length > 1) {
    const candidate = candidates[0];
    const judgedKind = seams.isEnvelopeKind(candidate.payload.kind)
      ? String(candidate.payload.kind)
      : String(seams.envelopeKindOfDeclaredDiscriminant?.(candidate.payload.kind));
    return {
      block: true,
      reason: withWorkItemSupply(
        `DISPATCH_INVALID: the message carries ${objects.length} JSON objects and the ${judgedKind} packet is only one of them — ` +
          `a send carries exactly ONE packet; not sent. ` +
          `${dispatchFormClause(judgedKind, objects.map((entry) => entry.start))} ` +
          `Send the one packet whose content you mean (turn any explanatory JSON example into plain text), ` +
          `after it passes the same validate as its family entry.`,
        judgedKind,
        seams,
        context,
      ),
    };
  }

  // (§1.8 C1) TWO real send forms carry a constrained packet:
  //
  //  1. a JSON object that names a registered `kind` (the construct output);
  //  2. the CANONICAL DISPATCH form (`workflow.md` §5.1 step 7): the first line is
  //     the Role Skill pointer, the dispatch packet follows WITHOUT `kind` — a
  //     kind is the entry's own argument and never a payload field, so real
  //     dispatches have no discriminant field at all.
  //
  // Form 2 is identified from the OWNER-DECLARED pointer line and the covered
  // role → kind binding (Runtime declaration); every other role, prose-only
  // pointers and result/packet messages keep their exact previous behaviour.
  let kind: string;
  let payload: Record<string, unknown>;
  if (candidates.length === 1) {
    const candidate = candidates[0].payload;
    const registeredKind = seams.isEnvelopeKind(candidate.kind);
    if (registeredKind) {
      kind = String(candidate.kind);
      // The entry takes the kind as its own argument: the payload it validates is
      // the closed field set WITHOUT the discriminant (the registry rejects
      // `kind` as an unknown field, exactly like `proofloop envelope validate`).
      payload = { ...candidate };
      delete payload.kind;
    } else {
      // The kind declares its OWN wire discriminant as a payload field, so the
      // construct output carries it. The declaration requires it: the payload is
      // validated as-is (dropping it would fail a LEGAL ACK closed).
      const declaredKind = seams.envelopeKindOfDeclaredDiscriminant?.(candidate.kind);
      if (declaredKind === undefined) return undefined;
      kind = declaredKind;
      payload = { ...candidate };
    }
  } else {
    if (roleKind === undefined) return undefined;
    // A bare pointer line (no body, no packet) stays prose — the pointer's own
    // absence-of-packet case is the BRIEFING refusal above, not an invented one.
    if (objects.length === 0) return undefined;
    kind = roleKind;
    payload = objects[0].payload;
  }
  try {
    seams.envelopeEntry('validate', kind, payload);
    const materialsReason = seams.stageReviewMaterialsViolation?.(kind, payload, context);
    if (typeof materialsReason === 'string' && materialsReason.length > 0) {
      return { block: true, reason: withWorkItemSupply(materialsReason, kind, seams, context) };
    }
    return undefined;
  } catch (error) {
    const messageText = error instanceof Error ? error.message : String(error);
    const fields = (error as { fieldErrors?: readonly { path?: string; message?: string }[] }).fieldErrors;
    const detail = Array.isArray(fields)
      ? fields
          .slice(0, 4)
          .map((field) => `${field.path ?? '?'}: ${field.message ?? '?'}`)
          .join('; ')
      : '';
    const reason =
      `DISPATCH_INVALID: the ${JSON.stringify(kind)} envelope does not pass the same validate as its family entry — ` +
      `not sent. ${messageText}${detail.length > 0 ? ` [${detail}]` : ''} ` +
      `Fix the packet at its owner (a construct entry output is the only legal carrier for a registered kind).`;
    return { block: true, reason: withWorkItemSupply(reason, kind, seams, context) };
  }
}

/**
 * (S98-D-T01 / PO-S98-D-01) The registered Link START entries of this Host
 * surface, declared ONCE.
 *
 * Why a declaration and not a branch: the first version keyed the judgement on
 * the GATEWAY shape only (`{action:'start', arguments}`), so the directly
 * registered Tier-1 `herdr_link_start` tool — whose event input IS the start
 * arguments and carries no `action` — was never judged, and the very omission
 * this guard exists for stayed silent on that door. The judgement is now
 * entry-independent: every entry below yields the start arguments and the SAME
 * declaration rule decides. A new entry is a data edit here.
 */


/** Roles whose §5.1 start form REQUIRES a launch binding field. */
const REQUIRED_START_BINDING = new Map<string, { readonly field: string; readonly why: string }>([
  [
    'worker',
    {
      field: 'cwd',
      why: 'a worker without cwd starts in the canonical root, not the Slice worktree (one Slice = one isolated worktree)',
    },
  ],
  [
    'code-verifier',
    {
      field: 'with',
      why: 'CV inherits the producer launch binding (same Slice worktree / model config) via with=<workerName>',
    },
  ],
  [
    'stage-plan-verifier',
    {
      field: 'with',
      why: 'SPV inherits the planner launch binding via with=<plannerName>',
    },
  ],
]);

interface StartGuardDecision {
  readonly block: true;
  readonly reason: string;
}


function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * The START ARGUMENTS of any registered start entry, whichever shape it arrives
 * in. The gateway presents `{action: 'start', arguments: {...}}`; the directly
 * registered tools present the arguments as the input itself (no `action`), and
 * a nested direct call may wrap them once under `arguments`.
 *
 * A gateway action that is not a start, or a start call whose arguments are
 * simply absent, is not a start form this guard judges: it yields `undefined`
 * and keeps the previous behaviour.
 */
function startArguments(input: Record<string, unknown>): Record<string, unknown> | undefined {
  const action = input.action;
  if (action !== undefined) {
    return action === 'start' && isRecord(input.arguments) ? input.arguments : undefined;
  }
  return isRecord(input.arguments) ? input.arguments : input;
}

/**
 * Decide whether one tool call must be refused. Exported shape is deliberately
 * plain data so the locator leg can drive it without a live Host.
 */
export function startFormViolation(input: unknown): StartGuardDecision | undefined {
  if (!isRecord(input)) return undefined;
  const args = startArguments(input);
  if (args === undefined) return undefined;
  const agent = args.config_agent;
  if (!nonEmptyString(agent)) return undefined;
  const requirement = REQUIRED_START_BINDING.get(agent);
  if (requirement === undefined) return undefined;

  const value = args[requirement.field];
  if (nonEmptyString(value)) return undefined;

  return {
    block: true,
    reason:
      `START_INPUT_INVALID: start(config_agent="${agent}") requires ${requirement.field}= — ` +
      `${requirement.why}. Canonical start forms: .agents/contracts/brain/automation/workflow.md §5.1. ` +
      `Refusing instead of starting the pane in the wrong place.`,
  };
}

/**
 * The EXISTING durable session-entry type: ONE entry per real native event,
 * keyed by its native id. The Runtime reader owns the same value
 * (`SOURCE_INTAKE_CAPTURE_ENTRY_TYPE`); this is the same entry, not a copy of
 * the ledger.
 */
export const SOURCE_INTAKE_VIEW_ENTRY_TYPE = 'proofloop:source_intake_event';

/**
 * The ONE shared Runtime implementation of extraction / correspondence, next to
 * this extension in the same checkout. The resident capture never re-declares
 * the SPV schema; an absent build leaves it dormant (it never invents one).
 */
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
  /**
   * (contracts §9.1 `worker-result-provenance-interlock` / E2E-107) The inbound
   * counterpart: a real delivery body that carries exactly one closed NORMAL
   * per-task Worker Result freezes THAT object (bytes + canonical digest) under
   * the delivery's own native Link id. Same entry type, same Runtime owner,
   * never a second ledger.
   */
  readonly workerResultOriginalFrom: (text: string) => CapturedFacts | undefined;
  /**
   * (S131-A-T01 / contracts §1.7) The native SPV / Stage Reviewer receipt receive
   * face: a pure Runtime projection over the active branch. Absent on an older
   * build; the extension then stays dormant and invents no schema.
   */
  readonly nativeResultReceiveForMessage?: (
    branch: readonly unknown[],
    message: unknown,
    projectRoot: string,
  ) => { readonly status: string } & Record<string, unknown>;
  readonly nativeResultReceivePayload?: (
    outcome: { readonly status: string } & Record<string, unknown>,
  ) => Record<string, unknown> | undefined;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

async function resolveCaptureSeams(): Promise<CaptureSeams | undefined> {
  const runtime = await importRuntimeModule(SOURCE_INTAKE_SESSION_MODULE);
  if (runtime === undefined) return undefined;
  const entryType = runtime.SOURCE_INTAKE_CAPTURE_ENTRY_TYPE;
  const sentResultRecipient = runtime.sentResultRecipient;
  const dispatchFactsFrom = runtime.dispatchFactsFrom;
  const workerResultOriginalFrom = runtime.inboundDeliveryWorkerResultOriginal;
  if (!isNonEmptyString(entryType)) return undefined;
  if (typeof sentResultRecipient !== 'function' || typeof dispatchFactsFrom !== 'function') return undefined;
  if (typeof workerResultOriginalFrom !== 'function') return undefined;
  const nativeResultReceiveForMessage = runtime.nativeResultReceiveForMessage;
  const nativeResultReceivePayload = runtime.nativeResultReceivePayload;
  return {
    entryType,
    sentResultRecipient: sentResultRecipient as CaptureSeams['sentResultRecipient'],
    dispatchFactsFrom: dispatchFactsFrom as CaptureSeams['dispatchFactsFrom'],
    workerResultOriginalFrom: workerResultOriginalFrom as CaptureSeams['workerResultOriginalFrom'],
    ...(typeof nativeResultReceiveForMessage === 'function'
      ? { nativeResultReceiveForMessage: nativeResultReceiveForMessage as CaptureSeams['nativeResultReceiveForMessage'] }
      : {}),
    ...(typeof nativeResultReceivePayload === 'function'
      ? { nativeResultReceivePayload: nativeResultReceivePayload as CaptureSeams['nativeResultReceivePayload'] }
      : {}),
  };
}

let captureSeams: Promise<CaptureSeams | undefined> | undefined;

function loadCaptureSeams(): Promise<CaptureSeams | undefined> {
  captureSeams ??= resolveCaptureSeams();
  return captureSeams;
}

/**
 * Ephemeral receive history for this process only. Real Host branches already
 * persist delivered user messages; this closes replay/conflict detection when a
 * Host double fires `message_end` for the same delivery without appending it to
 * the branch first. Nothing is written anywhere.
 */
const NATIVE_RECEIVE_HISTORY_LIMIT = 64;

function nativeReceiveHistoryKey(ctx: ExtensionContext): string {
  try {
    const manager = ctx.sessionManager as unknown as {
      getSessionFile?: () => string | undefined;
      getSessionId?: () => string | undefined;
    };
    return `${manager.getSessionFile?.() ?? ''}\u0000${manager.getSessionId?.() ?? ''}\u0000${ctx.cwd ?? ''}`;
  } catch {
    return String(ctx.cwd ?? '');
  }
}

/** A successful send observed by the Host but not frozen into a capture entry
 * (for example a Map-only SPV dispatch), kept only in process memory. */
interface EphemeralNativeSend {
  readonly toolCallId: string;
  readonly recipient: string;
  readonly carried: string;
}

/** Continue the active branch's parent chain so synthetic observations (prior
 * deliveries / successful sends) are really part of the branch a pure Runtime
 * projection reads. Nothing is persisted. */
function branchWithNativeObservations(
  ctx: ExtensionContext,
  prior: readonly unknown[],
  sends: readonly EphemeralNativeSend[],
): readonly unknown[] {
  const base = ctx.sessionManager.getBranch();
  if (prior.length === 0 && sends.length === 0) return base;
  let parentId: string | null = null;
  for (let index = base.length - 1; index >= 0; index -= 1) {
    const entry = base[index];
    if (isRecord(entry) && isNonEmptyString(entry.id)) {
      parentId = entry.id;
      break;
    }
  }
  const synthetic: unknown[] = [];
  const append = (id: string, message: unknown): void => {
    const entry = { type: 'message', id, parentId, message };
    parentId = id;
    synthetic.push(entry);
  };
  const sendToolName =
    LINK_SEND_ENTRIES.find((entry) => entry.shape === 'direct')?.toolNames[0] ??
    LINK_SEND_ENTRIES[0]!.toolNames[0]!;
  sends.forEach((send, index) => {
    append(`__proofloop_native_send_${index}_call`, {
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: send.toolCallId,
          name: sendToolName,
          arguments: { to: send.recipient, message: send.carried },
        },
      ],
    });
    append(`__proofloop_native_send_${index}_sent`, {
      role: 'toolResult',
      toolName: sendToolName,
      toolCallId: send.toolCallId,
      isError: false,
      content: [{ type: 'text', text: JSON.stringify({ status: 'sent', to: send.recipient }) }],
    });
  });
  prior.forEach((priorMessage, index) => {
    append(`__proofloop_receive_prior_${index}`, priorMessage);
  });
  return [...base, ...synthetic];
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

// ---------------------------------------------------------------------------
// §2 ONE Brain Mode read (the mode extension stays independent; its OWN session
// entry is read back here — this is a read, never a copy of its state).
// ---------------------------------------------------------------------------
const MODE_ENTRY_TYPE = 'proofloop:brain_mode';

/** The latest `proofloop:brain_mode` entry of this branch, or `undefined`. */
export function readBrainModeEnabled(branch: readonly unknown[]): boolean | undefined {
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const entry = branch[i];
    if (!isRecord(entry)) continue;
    if (entry.type !== 'custom' || entry.customType !== MODE_ENTRY_TYPE) continue;
    const data = entry.data;
    if (!isRecord(data)) return undefined;
    return typeof data.enabled === 'boolean' ? data.enabled : undefined;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// §3 §3.6 actual launch placement — start receipt facts and the FIRST-SEND gate.
//
// The receipt is the start tool's OWN local result (start-time snapshot of the
// Herdr agent record). It is re-read from this session's branch, so a reload
// re-reads the same bytes; nothing is written anywhere and no cwd becomes a
// durable pointer. A declaration check never substitutes for this comparison.
// ---------------------------------------------------------------------------

/** The directory facts one start receipt carried (absent field = Herdr did not report it). */
export interface StartReceiptFacts {
  readonly agentName: string;
  readonly role: string;
  readonly anchor: string | undefined;
  readonly cwd: string | undefined;
  readonly foregroundCwd: string | undefined;
}

/** One start attempt observed in this session: its facts and its outcome. */
export interface StartAttempt extends StartReceiptFacts {
  readonly failed: boolean;
  /**
   * The agent name the start receipt ITSELF carried (`undefined` = no readable
   * receipt). Attribution of the receipt to this start request is judged on it,
   * never on the request's own `name` argument.
   */
  readonly receiptAgent: string | undefined;
  /**
   * (PO-S122-A-04) Why no receipt could be attributed — the observable sub-cause
   * of the four unattributable classes (§A-04): the result carried no receipt at
   * all (`missing`), a nested agent record (`nested`), a truncated print
   * (`truncated`), a receipt merged into a script array (`merged`), or a parent
   * result that errored after the start (`post_error`). `undefined` on a healthy
   * attempt and on a plain failed start (the latter is `failed`).
   */
  readonly receiptCause: StartReceiptCause | undefined;
  /**
   * (Ruling #52) The branch index of the entry this attempt was read from — the
   * start CALL's own entry for a direct start, the parenting CodeMode result for
   * a nested one. The branch is an append-ordered chain, so this is the only
   * re-readable "when did this start begin" fact there is; `undefined` means the
   * reader has no position for it, which proves no order at all.
   */
  readonly entryIndex?: number;
}

export const DELETED_SUFFIX = '(deleted)';

/** The start arguments of a start tool call (both shapes), or `undefined`. */
function startCallArguments(name: string, input: unknown): Record<string, unknown> | undefined {
  if (!START_TOOL_NAMES.has(name) || !isRecord(input)) return undefined;
  return startArguments(input);
}

/**
 * One start receipt, read in the shape Herdr Link really returns
 * (PROTOCOL.md §4.2 / `StartAgentReceipt`): a FLAT record
 * `{status, agent: <agent name>, kind, cwd?, foreground_cwd?}` — `agent` is the
 * started agent's own NAME, and `cwd` / `foreground_cwd` sit beside it.
 * A nested record (an `agent` object), a missing name or an unparsable payload
 * is not a re-readable receipt, so it yields nothing and the gate fails closed
 * instead of inventing facts.
 */
interface FlatStartReceipt {
  readonly agentName: string;
  readonly cwd: string | undefined;
  readonly foregroundCwd: string | undefined;
}

interface StartReceiptCandidate extends FlatStartReceipt {
  /** Carries its own `status` and/or directory facts — a receipt, not a bare `{agent}` mention. */
  readonly flat: boolean;
}

function receiptRecord(value: Record<string, unknown>): StartReceiptCandidate | undefined {
  const agentName = value.agent;
  if (!isNonEmptyString(agentName)) return undefined;
  const cwd = typeof value.cwd === 'string' && value.cwd.length > 0 ? value.cwd : undefined;
  const foregroundCwd =
    typeof value.foreground_cwd === 'string' && value.foreground_cwd.length > 0 ? value.foreground_cwd : undefined;
  return {
    agentName,
    cwd,
    foregroundCwd,
    flat: typeof value.status === 'string' || cwd !== undefined || foregroundCwd !== undefined,
  };
}

/** Bounded walk depth: a receipt may sit inside printed evidence, never arbitrarily deep. */
const RECEIPT_SCAN_DEPTH = 8;

function collectReceipts(value: unknown, depth: number, out: StartReceiptCandidate[]): void {
  if (depth > RECEIPT_SCAN_DEPTH) return;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'object' && item !== null) collectReceipts(item, depth + 1, out);
    }
    return;
  }
  if (!isRecord(value)) return;
  const receipt = receiptRecord(value);
  if (receipt !== undefined) {
    out.push(receipt);
    return;
  }
  for (const child of Object.values(value)) {
    if (typeof child === 'string') {
      const trimmed = child.trim();
      if (trimmed.length < 2 || (trimmed[0] !== '{' && trimmed[0] !== '[')) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      collectReceipts(parsed, depth + 1, out);
      continue;
    }
    if (typeof child === 'object' && child !== null) collectReceipts(child, depth + 1, out);
  }
}

/**
 * Every receipt one tool result's own text carries, in reading order. A CodeMode
 * nested start leaves the nested CALL record only (the Host never persists the
 * nested result payload), so the flat receipt is re-readable exactly where that
 * script printed it — the same bytes, in the same tool result.
 */
function receiptCandidates(content: unknown): readonly StartReceiptCandidate[] {
  const out: StartReceiptCandidate[] = [];
  for (const block of Array.isArray(content) ? content : []) {
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue;
    const text = block.text;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (parsed !== undefined) {
      collectReceipts(parsed, 0, out);
      continue;
    }
    for (const span of jsonObjectSpans(text)) {
      try {
        collectReceipts(JSON.parse(span), 0, out);
      } catch {
        continue;
      }
    }
  }
  return out;
}

/** Why a start result carries no ATTRIBUTABLE receipt — the four observable classes of §A-04. */
export type StartReceiptCause = 'missing' | 'nested' | 'truncated' | 'merged' | 'post_error';

/** The one reception shape the gate reads: attributable facts, or the named cause there are none. */
interface ReceiptScan {
  readonly facts: FlatStartReceipt | undefined;
  readonly cause: StartReceiptCause | undefined;
}

/**
 * A receipt-shaped record that NESTS the agent record
 * (`{status, kind, agent: {name, cwd, …}}`) — a shape Herdr Link never returns.
 * Its directory facts are not read out of it (§A-04's `nested` class).
 */
function hasNestedAgentRecord(value: unknown): boolean {
  if (!isRecord(value) || !isRecord(value.agent)) return false;
  if (!isNonEmptyString(value.agent.name)) return false;
  return typeof value.status === 'string' || typeof value.kind === 'string';
}

/**
 * Receipt-looking text that no span parses: the observable truncation signal
 * (`可观察到的截断信号应据实点名`). It fires only when no attributable receipt was
 * found at all, so a complete receipt printed next to other prose is untouched.
 */
function looksLikeTruncatedReceipt(text: string): boolean {
  return /"agent"\s*:/.test(text) && /"(status|cwd|foreground_cwd)"\s*:/.test(text);
}

/**
 * (PO-S122-A-03) The ONE provable "refused at parameter validation, no instance
 * started" signal: the start guard's own typed code (`START_INPUT_INVALID`). An
 * attempt carrying it does not occupy the agent name, so the corrected same-name
 * start can be attributed uniquely (`tech-spec/contracts.md#/entities/first-dispatch-attribution-diagnostics`).
 */
function provableParameterRefusal(content: unknown): boolean {
  for (const block of Array.isArray(content) ? content : []) {
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue;
    const text = block.text.trim();
    if (text.startsWith('START_INPUT_INVALID')) return true;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    for (const key of ['code', 'error', 'outcome'] as const) {
      const value = parsed[key];
      if (typeof value === 'string' && value.startsWith('START_INPUT_INVALID')) return true;
    }
  }
  return false;
}

/**
 * The ONE receipt reader: the attributable facts of a start result, or the NAMED
 * reason none can be attributed. It replaces the earlier "first receipt wins"
 * pair, so a refusal can name WHICH unattributable shape it read (§A-04): a start
 * result that merged the receipt into a script array (`merged`, observed with
 * close+start in one script), a nested agent record (`nested`), truncated output
 * (`truncated`), or no receipt bytes at all (`missing`).
 */
function receiptScan(content: unknown, agentName: string): ReceiptScan {
  const candidates: StartReceiptCandidate[] = [];
  const roots: unknown[] = [];
  const texts: string[] = [];
  let merged = false;
  for (const block of Array.isArray(content) ? content : []) {
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue;
    const text = block.text;
    texts.push(text);
    let parsed: unknown;
    let parsedOk = true;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
      parsedOk = false;
    }
    if (parsedOk) {
      const inside: StartReceiptCandidate[] = [];
      if (Array.isArray(parsed)) {
        collectReceipts(parsed, 0, inside);
        // A receipt RETURNED inside a script array (close+start merged) is not an
        // attributable receipt: the sender must print it alone (§A-04).
        if (inside.some((candidate) => candidate.flat)) merged = true;
      } else {
        collectReceipts(parsed, 0, inside);
      }
      roots.push(parsed);
      candidates.push(...inside);
      continue;
    }
    for (const span of jsonObjectSpans(text)) {
      try {
        const value: unknown = JSON.parse(span);
        roots.push(value);
        collectReceipts(value, 0, candidates);
      } catch {
        continue;
      }
    }
  }

  const flat = candidates.filter((candidate) => candidate.flat);
  if (merged) return { facts: undefined, cause: 'merged' };
  if (flat.length > 0) {
    const named = flat.filter((candidate) => candidate.agentName === agentName);
    const chosen =
      named.find((candidate) => candidate.cwd !== undefined && candidate.foregroundCwd !== undefined) ??
      named[0] ??
      flat[0];
    return {
      facts: { agentName: chosen.agentName, cwd: chosen.cwd, foregroundCwd: chosen.foregroundCwd },
      cause: undefined,
    };
  }
  if (roots.some(hasNestedAgentRecord)) return { facts: undefined, cause: 'nested' };
  if (texts.some(looksLikeTruncatedReceipt)) return { facts: undefined, cause: 'truncated' };
  return { facts: undefined, cause: 'missing' };
}
/** The tool calls and tool results of one branch, in order. */
function branchToolCalls(
  branch: readonly unknown[],
): Map<string, { readonly name: string; readonly input: unknown; readonly entryIndex: number }> {
  const calls = new Map<string, { readonly name: string; readonly input: unknown; readonly entryIndex: number }>();
  for (let index = 0; index < branch.length; index += 1) {
    const entry = branch[index];
    if (!isRecord(entry) || entry.type !== 'message') continue;
    const message = entry.message;
    if (!isRecord(message) || message.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (!isRecord(block) || block.type !== 'toolCall') continue;
      if (!isNonEmptyString(block.id) || !isNonEmptyString(block.name)) continue;
      calls.set(block.id, { name: block.name, input: block.arguments, entryIndex: index });
    }
  }
  return calls;
}

/** One `StartAttempt` from its request arguments, its outcome and its receipt (if any). */
function startAttempt(
  args: Record<string, unknown>,
  failed: boolean,
  scan: ReceiptScan | undefined,
  entryIndex: number | undefined,
): StartAttempt | undefined {
  const agentName = args.name;
  const role = args.config_agent;
  if (!isNonEmptyString(agentName) || !isNonEmptyString(role)) return undefined;
  const anchor = args.with;
  return {
    agentName,
    role,
    anchor: isNonEmptyString(anchor) ? anchor : undefined,
    cwd: scan?.facts?.cwd,
    foregroundCwd: scan?.facts?.foregroundCwd,
    receiptAgent: scan?.facts?.agentName,
    // A failed start is refused as `failed`; the receipt class only speaks for a
    // start the session saw SUCCEED with nothing attributable behind it.
    receiptCause: failed ? undefined : scan?.cause,
    failed,
    entryIndex,
  };
}

/**
 * Start attempts carried by ONE CodeMode result: the nested CALL records the Host
 * really stores on the parent result (`{id, name, status, arguments}`), each
 * attributed to the flat receipt that same result printed. `unfinished` is not a
 * decided start, and a record whose arguments were dropped (the record's byte
 * limit) attributes nothing — both are skipped, which leaves the gate holding no
 * receipt, and the gate refuses.
 */
function nestedStartAttempts(message: Record<string, unknown>, entryIndex: number): StartAttempt[] {
  const nested = isRecord(message.nestedCalls) ? message.nestedCalls.calls : undefined;
  if (!Array.isArray(nested)) return [];
  // (PO-S122-A-04) The parent result can ERROR AFTER the nested start (the
  // observed "同脚本后半段抛错" shape): the nested record still says `ok`, but the
  // printed receipt's completeness cannot be attributed — the named `post_error`
  // class, never a silent acceptance.
  const parentErrored = message.isError === true;
  const attempts: StartAttempt[] = [];
  for (const record of nested) {
    if (!isRecord(record) || !isNonEmptyString(record.id) || !isNonEmptyString(record.name)) continue;
    const status = record.status;
    if (status !== 'ok' && status !== 'error') continue;
    const args = startCallArguments(String(record.name), record.arguments);
    if (args === undefined) continue;
    const failed = status === 'error';
    // (PO-S122-A-03) A nested start refused at PARAMETER validation never created
    // an instance either: the same provable typed code keeps the name unoccupied.
    if (failed && provableParameterRefusal(message.content)) continue;
    const agentName = args.name;
    const scan =
      failed || !isNonEmptyString(agentName)
        ? undefined
        : parentErrored
          ? { facts: undefined, cause: 'post_error' as const }
          : receiptScan(message.content, agentName);
    const attempt = startAttempt(args, failed, scan, entryIndex);
    if (attempt !== undefined) attempts.push(attempt);
  }
  return attempts;
}

/**
 * Every start attempt this session observed, keyed by the started agent name.
 * More than one attempt for one name is an ambiguity the gate refuses.
 *
 * A DIRECT start is a top-level start call paired with its own result. A CodeMode
 * nested start has no such pair — the Host persists the nested CALL on the parent
 * result, never the nested result payload — so the same attempt is read from that
 * record plus the receipt that result printed. Both doors feed the SAME
 * `StartAttempt`, and a nested start with no readable receipt still fails closed.
 */
export function startAttemptsFrom(branch: readonly unknown[]): ReadonlyMap<string, readonly StartAttempt[]> {
  const calls = branchToolCalls(branch);
  const attempts = new Map<string, StartAttempt[]>();
  const record = (attempt: StartAttempt): void => {
    const list = attempts.get(attempt.agentName);
    if (list === undefined) attempts.set(attempt.agentName, [attempt]);
    else list.push(attempt);
  };
  for (let index = 0; index < branch.length; index += 1) {
    const entry = branch[index];
    if (!isRecord(entry) || entry.type !== 'message') continue;
    const message = entry.message;
    if (!isRecord(message) || message.role !== 'toolResult') continue;
    if (!isNonEmptyString(message.toolCallId) || !isNonEmptyString(message.toolName)) continue;
    const call = calls.get(message.toolCallId);
    if (call !== undefined) {
      const args = startCallArguments(String(call.name), call.input);
      if (args !== undefined) {
        // (PO-S122-A-03) A refusal PROVABLY at parameter validation never created
        // an instance, so it does not occupy the agent name: the corrected
        // same-name start is then attributed uniquely instead of reading
        // "attempted N times". The typed code IS the proof (the guard refuses
        // before the tool runs), so it is skipped whether or not the Host flagged
        // the blocked call as an error. Any other error may have created an
        // instance, so it still occupies the name and still fails closed.
        if (provableParameterRefusal(message.content)) continue;
        const direct = startAttempt(args, message.isError === true, receiptScan(message.content, String(args.name)), call.entryIndex);
        if (direct !== undefined) {
          record(direct);
          continue;
        }
      }
    }
    for (const attempt of nestedStartAttempts(message, index)) record(attempt);
  }
  return attempts;
}

/** The recipient a Link send input names (direct `{to}` or gateway `{arguments:{to}}`), or `undefined`. */
function sendRecipient(input: Record<string, unknown>): string | undefined {
  const nested = isRecord(input.arguments) ? input.arguments : {};
  const to = typeof input.to === 'string' ? input.to : nested.to;
  return isNonEmptyString(to) ? to : undefined;
}

/** A nested send record whose `arguments` the Host dropped (record byte limit). */
export interface NestedSendGap {
  /** The Link send tool the nested call named (a member of the closed send set). */
  readonly toolName: string;
  /** The record's own byte count — the only size fact the Host kept. */
  readonly argumentsBytes: number;
  /**
   * (Ruling #52) The branch index of the tool result that carries this record —
   * i.e. where the record provably ENDED, since the branch is an append-ordered
   * chain. `undefined` means the reader holds no position for it, which proves no
   * order, so the record keeps blocking.
   */
  readonly entryIndex?: number;
}

/**
 * ONE nested send CALL record, in the shape the Host really persists on a CodeMode
 * parent result (`nestedCalls.calls[]`): `{id, name, status, arguments}`. A record
 * the send did not reach (`status` other than `ok`) registers nothing. `arguments`
 * is the CALL's own input, so the recipient sits at `to` or `arguments.to`; when
 * the Host dropped it for size, only `argumentsBytes` remains and the recipient is
 * unknown — a gap, never a guessed agent.
 */
type NestedSendRecord =
  | { readonly toolName: string; readonly to: string; readonly gap: undefined }
  | { readonly toolName: string; readonly to: undefined; readonly gap: NestedSendGap };

function nestedSendRecord(record: Record<string, unknown>): NestedSendRecord | undefined {
  if (!isNonEmptyString(record.id) || !isNonEmptyString(record.name)) return undefined;
  if (record.status !== 'ok') return undefined;
  const toolName = String(record.name);
  if (!SEND_TOOL_NAMES.has(toolName)) return undefined;
  const args = isRecord(record.arguments) ? record.arguments : undefined;
  if (args === undefined) {
    const bytes = record.argumentsBytes;
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return undefined;
    return { toolName, to: undefined, gap: { toolName, argumentsBytes: Math.round(bytes) } };
  }
  const to = sendRecipient(args);
  return to === undefined ? undefined : { toolName, to, gap: undefined };
}

/** Every nested send CALL record one CodeMode result carries, in record order. */
function nestedSendRecords(message: Record<string, unknown>): NestedSendRecord[] {
  const nested = isRecord(message.nestedCalls) ? message.nestedCalls.calls : undefined;
  if (!Array.isArray(nested)) return [];
  const records: NestedSendRecord[] = [];
  for (const record of nested) {
    if (!isRecord(record)) continue;
    const parsed = nestedSendRecord(record);
    if (parsed !== undefined) records.push(parsed);
  }
  return records;
}

/**
 * Send/reply tool calls that already reached one agent, in branch order.
 *
 * A send issued INSIDE CodeMode has no top-level call/result pair: the Host keeps
 * the nested CALL record on the parent result instead. A successful nested send
 * with readable arguments therefore counts as a send to its own recipient — the
 * same fact the direct pair carries — so the agent's later ACK-only message is not
 * mistaken for the first packet.
 */
function sentAgentsFrom(branch: readonly unknown[]): ReadonlySet<string> {
  const calls = branchToolCalls(branch);
  const agents = new Set<string>();
  for (const entry of branch) {
    if (!isRecord(entry) || entry.type !== 'message') continue;
    const message = entry.message;
    if (!isRecord(message) || message.role !== 'toolResult') continue;
    if (message.isError !== true && isNonEmptyString(message.toolCallId)) {
      const call = calls.get(message.toolCallId);
      if (call !== undefined && SEND_TOOL_NAMES.has(String(call.name))) {
        const to = sendRecipient(isRecord(call.input) ? call.input : {});
        if (to !== undefined) agents.add(to);
      }
    }
    // A parent result's own error flag says nothing about ONE nested call: the
    // record's `status` is the nested send's own outcome.
    for (const record of nestedSendRecords(message)) {
      if (record.to !== undefined) agents.add(record.to);
    }
  }
  return agents;
}

/**
 * Nested send records whose `arguments` the Host dropped: their recipient cannot
 * be attributed, so no "already sent" fact can be derived from them. They are
 * reported (never silently assumed sent or unsent) at the first-send gate, each
 * with the branch index of the entry that carries it, so the gate can tell a
 * record that provably ended before this start from one inside the window.
 */
function nestedSendGapsFrom(branch: readonly unknown[]): readonly NestedSendGap[] {
  const gaps: NestedSendGap[] = [];
  for (let index = 0; index < branch.length; index += 1) {
    const entry = branch[index];
    if (!isRecord(entry) || entry.type !== 'message') continue;
    const message = entry.message;
    if (!isRecord(message) || message.role !== 'toolResult') continue;
    for (const record of nestedSendRecords(message)) {
      if (record.gap !== undefined) gaps.push({ ...record.gap, entryIndex: index });
    }
  }
  return gaps;
}

/**
 * (Ruling #52) Has this unattributable record PROVABLY ended before this agent's
 * start began? The session branch is an append-ordered chain, so a record in an
 * EARLIER entry finished before the start's own entry was appended — and a send
 * to a name that did not exist yet cannot have happened. That is the ONLY order
 * fact used: the order of records INSIDE one CodeMode parent call proves nothing
 * about actual time, so a record sharing the start's parent stays unattributable
 * (`false`), as does any record or start with no position fact at all.
 *
 * Proving this says only "this record cannot be a send to the agent starting
 * now"; it never reads a dropped record as sent or unsent, so the rest of the
 * gate (receipt, identity, directory) still decides the first packet.
 */
function endedBeforeStart(gap: NestedSendGap, attempts: readonly StartAttempt[]): boolean {
  if (gap.entryIndex === undefined) return false;
  let earliest: number | undefined;
  for (const attempt of attempts) {
    if (attempt.entryIndex === undefined) return false;
    if (earliest === undefined || attempt.entryIndex < earliest) earliest = attempt.entryIndex;
  }
  return earliest !== undefined && gap.entryIndex < earliest;
}

/** The (stage, slice) a send message names in its own JIT packet, or `undefined`. */
export function messageSliceIdentity(message: string): { readonly stageId: string; readonly sliceId: string } | undefined {
  for (const span of jsonObjectSpans(message)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(span);
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    const stageId = parsed.stage_id;
    const sliceId = parsed.slice_id;
    if (isNonEmptyString(stageId) && isNonEmptyString(sliceId)) return { stageId, sliceId };
  }
  return undefined;
}

/** `realpath` of one directory, or `undefined` when it cannot be resolved (incl. ENOENT). */
export function realDirectory(value: string): string | undefined {
  if (value.endsWith(DELETED_SUFFIX)) return undefined;
  try {
    const resolved = fs.realpathSync(value);
    return resolved.length > 0 ? resolved : undefined;
  } catch {
    return undefined;
  }
}

/** The Runtime-derived trusted worktree of one Slice, when the build exposes it. */
export interface PlacementSeams {
  readonly canonicalWorktreePath: (root: string, stage: string, slice: string) => string;
}

/** The outcome of judging one first send: `undefined` means "verified, send it". */
export interface PlacementDecision {
  readonly block: true;
  readonly reason: string;
}

export interface PlacementQuery {
  /** The agent the outgoing send addresses. */
  readonly agent: string;
  /** The exact bytes being sent (its own JIT packet may name the Slice). */
  readonly message: string;
  /** The Host project root (canonical trust root), never the packet. */
  readonly projectRoot: string;
  readonly attempts: ReadonlyMap<string, readonly StartAttempt[]>;
  readonly alreadySent: ReadonlySet<string>;
  /**
   * Nested Link send records this session holds whose `arguments` the Host
   * dropped (record byte limit). Their recipient is unknowable, so the first
   * send to ANY agent cannot be attributed; the gate names them instead of
   * silently assuming the agent was or was not already sent to.
   */
  readonly unattributableSends?: readonly NestedSendGap[];
  readonly seams: PlacementSeams | undefined;
}

/**
 * The recovery path §A-04 requires every unattributable start receipt to name:
 * retire what may exist, then ONE new name, ONE call, the complete flat receipt.
 */
const START_RECOVERY_PATH =
  'Recovery: check the lifecycle of any instance that may exist and retire it per .agents/contracts/brain/automation/agent-lifecycle.md, then start ONE new agent name in a single call whose only output is the complete flat receipt (no array, no later throw, no truncation), re-read that receipt, and resend the first packet.';

function placementRefusal(reason: string, cause: string): PlacementDecision {
  return {
    block: true,
    reason: `START_PLACEMENT_INVALID: ${reason} [start_placement cause=${cause}] Not sent: the first packet to a freshly started agent requires a verifiable placement.`,
  };
}

/** The lane roles §3.6 covers: exactly the roles Brain launches with a launch binding. */
const PLACEMENT_ROLES: ReadonlySet<string> = new Set(['worker', 'code-verifier', 'stage-plan-verifier']);

/**
 * Is this outgoing message a LANE LAUNCH packet — the kind §3.6 governs? It carries
 * either the role-skill pointer of a lane role or the JIT packet's own Slice
 * identity. Everything else (ordinary prose, replies, non-lane roles) is untouched,
 * so this can never turn a normal send into a placement question.
 */
export function isLaneLaunch(message: string): boolean {
  const role = roleSkillRole(message);
  if (role !== undefined && PLACEMENT_ROLES.has(role)) return true;
  for (const span of jsonObjectSpans(message)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(span);
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    const stageId = parsed.stage_id;
    const sliceId = parsed.slice_id;
    if (!isNonEmptyString(stageId) || !isNonEmptyString(sliceId)) continue;
    if (
      parsed.verdict !== undefined ||
      parsed.outcome !== undefined ||
      parsed.resultId !== undefined ||
      parsed.result_id !== undefined ||
      parsed.resultRef !== undefined ||
      parsed.result_ref !== undefined ||
      parsed.candidate_plan_ref !== undefined ||
      parsed.acceptance_refs_checked !== undefined ||
      parsed.failed_criterion !== undefined ||
      parsed.failure_signature !== undefined
    ) continue;
    return true;
  }
  return false;
}

const ANCHOR_RECOVERY_PATH =
  'Recovery: retire the old instance per .agents/contracts/brain/automation/agent-lifecycle.md and start a NEW producer with a new name in ONE call whose only output is the complete flat receipt; verify that receipt, then send the verifier first packet with with=<the new producer>.';

/** The per-cause sentence of an unattributable receipt (§A-04): each NAMES its observable shape. */
function receiptCauseSentence(cause: StartReceiptCause, agent: string): string {
  const named = JSON.stringify(agent);
  if (cause === 'merged') {
    return `the start result of ${named} carries no readable start receipt: the receipt came back inside a script array together with another result (merged) — close and start must run in separate calls, each returning its own complete receipt.`;
  }
  if (cause === 'post_error') {
    return `the CodeMode result of ${named} errored AFTER the start (post_error), so the receipt it printed cannot be attributed.`;
  }
  if (cause === 'nested') {
    return `the start result of ${named} carries no readable start receipt: the receipt-shaped record nests the agent record (nested), a shape Herdr Link never returns.`;
  }
  if (cause === 'truncated') {
    return `the start result of ${named} carries no readable start receipt: the printed receipt is truncated (unparsable after the visible receipt fields), so no directory fact is attributed.`;
  }
  return `the start result of ${named} carries no readable start receipt (missing): the result text carries no start receipt at all.`;
}

/**
 * §3.6 first-send judgement. The gate covers every send to a LANE ROLE (the roles
 * Brain launches with a launch binding) that this session has not yet sent to:
 *
 *   - this session holds exactly one re-readable start receipt for the agent
 *     => compare the receipt's own directory facts with the trusted placement;
 *   - this session holds NO re-readable receipt for a lane-role launch packet
 *     => fail-closed (§3.6 / E2E-108: 「receipt 不可重读 ⇒ fail-closed，不发首包」),
 *        because placement cannot be verified at all;
 *   - an ordinary send (no lane launch packet) to an agent started elsewhere is
 *     not a first launch and is not gated;
 *   - this session holds a nested Link send record whose `arguments` were dropped
 *     by the Host => whether this agent was already sent to is unknowable, so the
 *     named cause is refused (never silently read as sent or unsent). Ruling #52
 *     scopes that refusal: a record that provably ENDED before this start began
 *     (an earlier branch entry) cannot be a send to this agent, so it does not
 *     block — its missing arguments are still never read as sent or unsent.
 *
 * Every branch names a machine-readable `[start_placement cause=…]`, so the
 * recoverable sub-cause of §A-04/A-05 is locatable instead of being prose.
 * Nothing here is ever "verified by declaration": a missing receipt refuses.
 */
export function placementViolation(query: PlacementQuery): PlacementDecision | undefined {
  const attempts = query.attempts.get(query.agent);
  if (query.alreadySent.has(query.agent)) return undefined;
  if (attempts === undefined || attempts.length === 0) {
    if (!isLaneLaunch(query.message)) return undefined;
    return placementRefusal(
      `this session holds no re-readable start receipt for ${JSON.stringify(query.agent)}, so its actual placement cannot be verified; re-read the start receipt of that agent (or start it again here) before the first packet.`,
      'no_receipt',
    );
  }
  // A nested send record whose arguments were dropped by the Host is NOT "already
  // sent" (its recipient is unknown) and NOT "not sent" either: the first-send
  // question itself cannot be answered, so the gate names the real cause and
  // refuses instead of silently choosing one reading.
  //
  // (Ruling #52) That refusal is scoped to the records that could still be a send
  // to THIS agent: one that provably ended before this start began is excluded,
  // because the name did not exist yet. Everything else — same-entry records whose
  // in-script order proves nothing, later records, and any record or start with no
  // position — keeps the original named refusal.
  const gaps = (query.unattributableSends ?? []).filter((gap) => !endedBeforeStart(gap, attempts));
  if (gaps.length > 0) {
    const named = gaps
      .map((gap) => `${gap.toolName} with argumentsBytes=${gap.argumentsBytes}`)
      .join(', ');
    return placementRefusal(
      `the nested Link send record ${named} in this session carries no readable arguments — the Host omitted them because the record is too large, so its recipient cannot be attributed and the first packet to ${JSON.stringify(query.agent)} cannot be told apart from a send that already happened. Keep each nested Link send payload under the Host record limit so the record stays attributable.`,
      'unattributable_send',
    );
  }
  if (query.alreadySent.has(query.agent)) return undefined;
  if (attempts.length > 1) {
    return placementRefusal(
      `start(${JSON.stringify(query.agent)}) was attempted ${attempts.length} times in this session — the receipt-to-agent attribution is not unique. ${START_RECOVERY_PATH}`,
      'not_unique',
    );
  }
  const attempt = attempts[0];
  if (attempt.failed) {
    return placementRefusal(
      `the start of ${JSON.stringify(query.agent)} did not succeed in this session. ${START_RECOVERY_PATH}`,
      'failed',
    );
  }
  // (PO-S122-A-03 / PO-S122-A-04) A start the session saw succeed whose result
  // carries no ATTRIBUTABLE receipt is refused with the observable sub-cause
  // (missing / nested / truncated / merged / post_error) and the recovery path.
  // A parameter-validation refusal never reaches here: it does not occupy the name.
  if (attempt.receiptCause !== undefined) {
    return placementRefusal(
      `${receiptCauseSentence(attempt.receiptCause, query.agent)} ${START_RECOVERY_PATH}`,
      attempt.receiptCause,
    );
  }
  // The receipt's OWN identity is what attributes these directory facts to this
  // start request; an unreadable receipt (missing / nested / unparsable) or a
  // receipt naming another agent is not an attribution, so both fail closed.
  if (attempt.receiptAgent === undefined) {
    return placementRefusal(
      `the start result of ${JSON.stringify(query.agent)} carries no readable start receipt (missing), so its actual placement cannot be attributed. ${START_RECOVERY_PATH}`,
      'missing',
    );
  }
  if (attempt.receiptAgent !== query.agent) {
    return placementRefusal(
      `the start receipt of ${JSON.stringify(query.agent)} names ${JSON.stringify(attempt.receiptAgent)} — the receipt identity does not match this start request, so its placement cannot be attributed.`,
      'receipt_identity_mismatch',
    );
  }
  if (attempt.cwd === undefined) {
    return placementRefusal(
      `the start receipt of ${JSON.stringify(query.agent)} carries no cwd (Herdr reported none). ${START_RECOVERY_PATH}`,
      'missing_cwd',
    );
  }
  if (attempt.foregroundCwd === undefined) {
    return placementRefusal(
      `the start receipt of ${JSON.stringify(query.agent)} carries no foreground_cwd — the process-level guarantee is required and missing. ${START_RECOVERY_PATH}`,
      'missing_foreground_cwd',
    );
  }
  const actual = realDirectory(attempt.cwd);
  const actualProcess = realDirectory(attempt.foregroundCwd);
  if (actual === undefined || actualProcess === undefined) {
    return placementRefusal(
      `the start receipt of ${JSON.stringify(query.agent)} names ${JSON.stringify(attempt.cwd)} / ${JSON.stringify(attempt.foregroundCwd)}, which cannot be resolved (deleted worktree or unreadable path).`,
      'unresolvable',
    );
  }
  if (actual !== actualProcess) {
    return placementRefusal(
      `placement and process directories disagree for ${JSON.stringify(query.agent)}: cwd=${JSON.stringify(actual)} foreground_cwd=${JSON.stringify(actualProcess)}.`,
      'foreground_mismatch',
    );
  }

  const root = realDirectory(query.projectRoot);
  if (root === undefined) {
    return placementRefusal(
      `the Host project root ${JSON.stringify(query.projectRoot)} cannot be resolved.`,
      'project_root_unresolvable',
    );
  }

  // `with=anchor` roles inherit the producer's launch binding: the anchor's OWN
  // verified actual directory is the trusted value. After a Brain restart the old
  // anchor receipt is unreachable, so a NEW producer (new name) must be started in
  // THIS session and ITS receipt verified first (§A-05 recovery).
  if (attempt.anchor !== undefined) {
    const anchorAttempts = query.attempts.get(attempt.anchor);
    if (anchorAttempts === undefined || anchorAttempts.length !== 1) {
      return placementRefusal(
        `start(config_agent=${JSON.stringify(attempt.role)}) inherits ${JSON.stringify(attempt.anchor)}, but this session holds no unique start receipt for that anchor. ${ANCHOR_RECOVERY_PATH}`,
        'anchor_unverified',
      );
    }
    const anchor = anchorAttempts[0];
    const anchorActual = anchor.cwd === undefined ? undefined : realDirectory(anchor.cwd);
    if (anchorActual === undefined || realDirectory(anchor.foregroundCwd ?? '') !== anchorActual) {
      return placementRefusal(
        `the anchor ${JSON.stringify(attempt.anchor)} itself has no verified placement, so the inherited directory of ${JSON.stringify(query.agent)} cannot be trusted. ${ANCHOR_RECOVERY_PATH}`,
        'anchor_misplaced',
      );
    }
    if (actual !== anchorActual) {
      return placementRefusal(
        `actual cwd ${JSON.stringify(actual)} does not equal the trusted inherited directory ${JSON.stringify(anchorActual)}.`,
        'anchor_drift',
      );
    }
    return undefined;
  }

  if (attempt.role !== 'worker') return undefined;

  const identity = messageSliceIdentity(query.message);
  if (identity === undefined) {
    return placementRefusal(
      `the first send to worker ${JSON.stringify(query.agent)} names no stage_id/slice_id, so the trusted Slice worktree cannot be derived; send the JIT packet with the pointer so the Slice identity is re-readable.`,
      'no_slice_identity',
    );
  }
  if (query.seams === undefined) {
    return placementRefusal(
      'the Runtime build that owns the canonical worktree path is unavailable, so the trusted Slice worktree cannot be derived.',
      'no_worktree_rule',
    );
  }
  let trusted: string | undefined;
  try {
    trusted = realDirectory(query.seams.canonicalWorktreePath(root, identity.stageId, identity.sliceId));
  } catch {
    trusted = undefined;
  }
  if (trusted === undefined) {
    return placementRefusal(
      `the canonical worktree of ${identity.stageId}/${identity.sliceId} cannot be resolved under ${JSON.stringify(root)}.`,
      'trusted_unresolvable',
    );
  }
  if (actual !== trusted) {
    return placementRefusal(
      `actual cwd ${JSON.stringify(actual)} does not equal the trusted Slice worktree ${JSON.stringify(trusted)}.`,
      'wrong_worktree',
    );
  }
  return undefined;
}

/** The ONE Runtime module that owns the canonical Slice-worktree path rule. */
const GIT_WORKTREE_MODULE = path.join(DIST_ROOT, 'git-worktree.js');

let placementSeamsPromise: Promise<PlacementSeams | undefined> | undefined;

/** The Runtime's own `canonicalWorktreePath` (never a second copy of the layout). */
export function loadPlacementSeams(): Promise<PlacementSeams | undefined> {
  placementSeamsPromise ??= (async () => {
    const gitWorktree = await importRuntimeModule(GIT_WORKTREE_MODULE);
    const derive = gitWorktree?.canonicalWorktreePath;
    if (typeof derive !== 'function') return undefined;
    return { canonicalWorktreePath: derive as PlacementSeams['canonicalWorktreePath'] };
  })();
  return placementSeamsPromise;
}

// ---------------------------------------------------------------------------
// §4 §3.5 Host workspace-idle self-check reminder (U50 / ADR-088).
//
// ONE reminder per idle episode of the Brain's OWN Herdr workspace. Not a Gate:
// no MES/Evidence fact, no write precondition, no work-item judgement, no
// route/dispatch/successor decision and no second controller.
//
// The ONLY trigger source is Herdr's OWN report of the target workspace's
// `agent_status` (`tech-spec/contracts.md#/entities/host-bounded-continuation-contract`
// §3.5): `pane.agent_status_changed` pushes over the Herdr socket API plus a
// live `session.snapshot` read-back of that same workspace. Session-branch
// inference, shell/screen parsing and Pi's own turn events are NOT sources.
//
//   idle                          => exactly ONE reminder for this episode
//   working / blocked / done      => silent (fail-open to silence)
//   unknown / unreadable          => silent (fail-open to silence)
//   left idle, entered idle again => a NEW episode, one more reminder
//
// U50 retired the work-item carrier (ended / waiting / reminded) together with
// the turn_end trigger: the episode state is this process's own memory plus ONE
// session entry per delivered reminder. The only file this mechanism writes is
// the §3.5 project-internal scratch log (`.proofloop/logs/`); nothing else writes
// MES or Evidence, and nothing polls — a Herdr status push is what makes it read.
// ---------------------------------------------------------------------------

/** The reminder's custom_message / session-entry name (E2E-104). */
export const WORKSPACE_IDLE_ENTRY_TYPE = 'proofloop-workspace-idle-reminder';

/**
 * The CURRENT reminder copy (§3.5「提醒内容语义」), which supersedes the S100 plan
 * copy (`delivery/stages/S100/plan.md#s100-a-idle-reminder-copy`): the TWO
 * self-check items only — the stop discipline and the user's own `finish` —
 * followed by the process hint (keep going on an already-authorized basis; when
 * waiting on a role, read peers state, and if it is idle/done with no formal
 * Result ask it ONCE by name why it stopped and require a Result or a structured
 * blocker — never polling, never repeating, never keeping a pending ledger; an
 * unreachable role goes through the existing agent-lifecycle recovery entry;
 * handle a blocker by the existing rules; never end the turn merely because it is
 * waiting). Still no workflow body, no action instruction and no claim that
 * idle/done means a completed delivery.
 */
export const WORKSPACE_IDLE_REMINDER_TEXT =
  '工作区已进入空闲。请自检：① 是否已经按 Workflow §7 合法 stop；② 本轮交付是否已获得用户 finish 确认。\n\n' +
  '如未满足停止或完成条件，依据当前有效的操作结果、Workflow §7 和 FR-004，继续执行下一项已有明确 owner 和合法依据的动作；如缺少可靠依据，按现有规则处理 blocker。不得仅汇报自检结论而无故结束。\n\n' +
  '如确实在等待某个角色的回报：先读 peers 状态，确认它是否已经 idle/done；若它已空闲却没有正式 Result，就向它发一次具名询问，问清它为什么停下，并要求它给出 Result 或结构化 blocker；只问一次，不轮询、不重复询问、不另建 pending 台账；若它已不可达，按 agent-lifecycle §7 的既有 recovery 入口处理。不得仅以“在等待”为由结束回合。\n\n' +
  '此提醒不替代 Brain 选择具体动作，也不依据 idle 推断完成。';

/**
 * The §3.5 diagnostic sink: the project-internal scratch log only
 * (host-bounded-continuation-contract §3.5 ④; project artifact placement §6.1
 * `logs/`). ONE root-relative constant joined to the Host project root — never a
 * second root, store or target path.
 */
export const WORKSPACE_IDLE_LOG_REL = '.proofloop/logs/proofloop-flow-control.log';

export function workspaceIdleLogPath(projectRoot: string): string {
  return path.join(projectRoot, WORKSPACE_IDLE_LOG_REL);
}

/**
 * Append one diagnostic line to the project scratch log. The directory is
 * created recursively on the first line, and only `appendFileSync` touches the
 * file (append-only). A sink failure is fail-open: it never throws into the
 * mechanism, never blocks a reminder and never falls back to console / TTY.
 */
export function appendWorkspaceIdleLog(projectRoot: string, message: string): void {
  try {
    const file = workspaceIdleLogPath(projectRoot);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${message}\n`, 'utf8');
  } catch {
    // A diagnostic line never blocks the mechanism; no TTY fallback.
  }
}

/** Herdr's closed agent-status set (`AgentStatus` in the socket API schema). */
export type HerdrAgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown';

const HERDR_AGENT_STATUSES: ReadonlySet<string> = new Set(['idle', 'working', 'blocked', 'done', 'unknown']);

export function herdrAgentStatusOf(value: unknown): HerdrAgentStatus | undefined {
  if (typeof value !== 'string' || !HERDR_AGENT_STATUSES.has(value)) return undefined;
  return value as HerdrAgentStatus;
}

/**
 * The Herdr-injected identity of THIS pane. ONE read of the injected environment
 * (Herdr's documented caller context of a managed pane); every other consumer in
 * this file takes the values from here and never reads `process.env` again. An
 * absent Herdr environment means "not a Herdr pane", and the observer stays
 * dormant — never a guessed socket or workspace.
 */
export interface HerdrEnvironment {
  readonly socketPath: string;
  readonly workspaceId: string;
  readonly paneId?: string;
}

export function herdrEnvironment(env: NodeJS.ProcessEnv = process.env): HerdrEnvironment | undefined {
  if (env.HERDR_ENV !== '1') return undefined;
  const socketPath = env.HERDR_SOCKET_PATH;
  const workspaceId = env.HERDR_WORKSPACE_ID;
  if (!isNonEmptyString(socketPath) || !isNonEmptyString(workspaceId)) return undefined;
  const paneId = env.HERDR_PANE_ID;
  return { socketPath, workspaceId, ...(isNonEmptyString(paneId) ? { paneId } : {}) };
}

/**
 * The Herdr pane statuses that mean "this pane is still doing work" — the closed
 * set's `working` / `blocked` members. Herdr's `done` is a finished turn the user
 * has not seen yet, and `unknown` is Herdr unable to classify the pane (a bare
 * shell pane included); neither is work in progress, so neither may stand in for
 * "another agent is busy".
 */
const HERDR_WORKING_PANE_STATUSES: ReadonlySet<HerdrAgentStatus> = new Set<HerdrAgentStatus>(['working', 'blocked']);

/** ONE live reading of the target workspace, taken from Herdr's own snapshot. */
export interface WorkspaceLiveStatus {
  readonly workspaceId: string;
  /** Herdr's workspace-level `agent_status` — the ONLY trigger input. */
  readonly status: HerdrAgentStatus;
  /** The workspace's panes (the push-subscription set). */
  readonly paneIds: readonly string[];
  /** Panes of this workspace whose own `agent_status` is not `idle`. */
  readonly busyPaneIds: readonly string[];
  /**
   * Panes of this workspace still doing work (`working` / `blocked`, the closed
   * set's own members). A resting workspace is only suppressed by THESE — an
   * unseen `done` worker or a bare shell pane must not silence Brain's reminder
   * for good.
   */
  readonly workingPaneIds: readonly string[];
}

/**
 * The target workspace's live status out of one `session.snapshot` result.
 * `undefined` = the workspace (or its status) is not readable ⇒ silence; a
 * missing workspace is never guessed from its panes.
 */
export function workspaceLiveStatusFrom(snapshot: unknown, workspaceId: string): WorkspaceLiveStatus | undefined {
  if (!isRecord(snapshot) || !Array.isArray(snapshot.workspaces)) return undefined;
  let status: HerdrAgentStatus | undefined;
  for (const workspace of snapshot.workspaces) {
    if (!isRecord(workspace) || workspace.workspace_id !== workspaceId) continue;
    status = herdrAgentStatusOf(workspace.agent_status);
    break;
  }
  if (status === undefined) return undefined;
  const paneIds: string[] = [];
  const busyPaneIds: string[] = [];
  const workingPaneIds: string[] = [];
  if (Array.isArray(snapshot.panes)) {
    for (const pane of snapshot.panes) {
      if (!isRecord(pane) || pane.workspace_id !== workspaceId) continue;
      const paneId = pane.pane_id;
      if (!isNonEmptyString(paneId)) continue;
      paneIds.push(paneId);
      const paneStatus = herdrAgentStatusOf(pane.agent_status);
      if (paneStatus !== 'idle') busyPaneIds.push(paneId);
      if (paneStatus !== undefined && HERDR_WORKING_PANE_STATUSES.has(paneStatus)) workingPaneIds.push(paneId);
    }
  }
  return { workspaceId, status, paneIds, busyPaneIds, workingPaneIds };
}

/**
 * ONE pane's session reference, exactly as Herdr's protocol-22 `agents[]` reports
 * it (§3.5「Herdr 会话引用」): `{source, agent, kind, value}`. The real chain
 * reports `kind:"path"` with the pane's own session FILE as `value`; the reference
 * is BOTH the pane's session identity inside the idle segment and the ONE path
 * this Host may read a delivered entry back from.
 */
export interface WorkspaceIdleSessionRef {
  readonly source: string;
  readonly agent: string;
  readonly kind: string;
  readonly value: string;
}

/**
 * ONE agent pane's idle-segment continuity evidence, exactly as Herdr's
 * protocol-22 `agents[]` reports it. `agent_session` is the OBJECT reference
 * above, or `null` when Herdr names no session for the pane.
 */
export interface WorkspaceIdleSegmentPane {
  readonly pane_id: string;
  readonly state_change_seq: number;
  readonly agent_session: WorkspaceIdleSessionRef | null;
}

function compareSegmentPanes(left: WorkspaceIdleSegmentPane, right: WorkspaceIdleSegmentPane): number {
  if (left.pane_id < right.pane_id) return -1;
  if (left.pane_id > right.pane_id) return 1;
  return 0;
}

/** Herdr's reference kind for "this pane's session is this file". */
const HERDR_SESSION_FILE_KIND = 'path';

/**
 * ONE `agent_session` value read into evidence. `null` = Herdr names no session
 * for the pane; `undefined` = the value is NOT the object shape this chain
 * consumes, so it is unreadable evidence and the caller fails open to a NEW
 * segment (§3.5: 缺失 / 未知引用不得被当作已投递证明).
 */
function sessionReferenceFrom(value: unknown): WorkspaceIdleSessionRef | null | undefined {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return undefined;
  const source = value.source;
  const agent = value.agent;
  const kind = value.kind;
  const target = value.value;
  if (!isNonEmptyString(source) || !isNonEmptyString(agent) || !isNonEmptyString(kind) || !isNonEmptyString(target)) {
    return undefined;
  }
  return { source, agent, kind, value: target };
}

/** Same session identity: a `null` side matches only a `null` side. */
function sameSessionReference(
  left: WorkspaceIdleSessionRef | null,
  right: WorkspaceIdleSessionRef | null,
): boolean {
  if (left === null || right === null) return left === right;
  return left.source === right.source && left.agent === right.agent && left.kind === right.kind && left.value === right.value;
}

/**
 * The session FILE a reference names, or `undefined` when it names none this Host
 * may read: an unknown reference kind and a missing session are never delivered
 * proof (§3.5「Herdr 会话引用」).
 */
function sessionFileOf(reference: WorkspaceIdleSessionRef | null): string | undefined {
  return reference !== null && reference.kind === HERDR_SESSION_FILE_KIND ? reference.value : undefined;
}

/**
 * THIS workspace's idle-segment evidence out of ONE `session.snapshot`,
 * byte-sorted by `pane_id` so a comparison never depends on Herdr's array
 * order. `undefined` = the snapshot carries no readable `agents[]` evidence —
 * then no stored marker can prove continuity and the caller treats the current
 * rest as a NEW idle segment (fail open to the reminder).
 */
export function workspaceIdleSegmentFrom(
  snapshot: unknown,
  workspaceId: string,
): readonly WorkspaceIdleSegmentPane[] | undefined {
  if (!isRecord(snapshot) || !Array.isArray(snapshot.agents)) return undefined;
  const panes: WorkspaceIdleSegmentPane[] = [];
  for (const agent of snapshot.agents) {
    if (!isRecord(agent) || agent.workspace_id !== workspaceId) continue;
    const paneId = agent.pane_id;
    const sequence = agent.state_change_seq;
    if (!isNonEmptyString(paneId)) return undefined;
    if (typeof sequence !== 'number' || !Number.isInteger(sequence)) return undefined;
    const session = sessionReferenceFrom(agent.agent_session);
    // A value that is not the OBJECT `agent_session` this chain consumes is
    // unreadable evidence: no continuity proof, so the caller treats the current
    // rest as a NEW idle segment (fail open to the reminder).
    if (session === undefined) return undefined;
    panes.push({
      pane_id: paneId,
      state_change_seq: sequence,
      agent_session: session,
    });
  }
  return panes.sort(compareSegmentPanes);
}

/** A stored marker's `data.segment`, or `undefined` when it is not readable evidence. */
function parseStoredSegment(value: unknown): readonly WorkspaceIdleSegmentPane[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const panes: WorkspaceIdleSegmentPane[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const paneId = item.pane_id;
    const sequence = item.state_change_seq;
    if (!isNonEmptyString(paneId)) return undefined;
    if (typeof sequence !== 'number' || !Number.isInteger(sequence)) return undefined;
    const session = sessionReferenceFrom(item.agent_session);
    // A legacy STRING reference (or any other non-object value) is NOT an entry
    // this chain can read: it proves nothing and is never back-filled.
    if (session === undefined) return undefined;
    panes.push({
      pane_id: paneId,
      state_change_seq: sequence,
      agent_session: session,
    });
  }
  return panes.sort(compareSegmentPanes);
}

/**
 * §3.5「跨观察复用已提醒证据」: same idle segment ⇔ every agent pane's
 * `pane_id` + `state_change_seq` + `agent_session` matches pairwise. THIS
 * observer's own pane is exempt on BOTH sides: its own turn never ends the
 * idle segment, so its presentation changes must not break the continuity.
 * An empty remaining set is still the same segment (a single-agent workspace
 * never left idle through another agent).
 */
export function sameWorkspaceIdleSegment(
  stored: readonly WorkspaceIdleSegmentPane[],
  current: readonly WorkspaceIdleSegmentPane[],
  ownPaneId: string | undefined,
): boolean {
  const withoutOwn = (panes: readonly WorkspaceIdleSegmentPane[]): readonly WorkspaceIdleSegmentPane[] =>
    ownPaneId === undefined ? panes : panes.filter((pane) => pane.pane_id !== ownPaneId);
  const left = withoutOwn(stored);
  const right = withoutOwn(current);
  if (left.length !== right.length) return false;
  return left.every(
    (pane, index) =>
      pane.pane_id === right[index].pane_id &&
      pane.state_change_seq === right[index].state_change_seq &&
      sameSessionReference(pane.agent_session, right[index].agent_session),
  );
}

/**
 * Episode state. `armed` = a reminder is available, `spent` = this idle episode
 * already used it, `busy` = the workspace left idle through ANOTHER agent's work
 * and the next idle point is a NEW episode.
 *
 * This pane's OWN activity never ends the episode. That is not a convenience:
 * the reminder wakes Brain, Brain answers, its own status goes working → idle
 * again, and treating that round trip as a new idle episode would re-remind
 * forever (E2E-104: 「同一 idle episode 内 Brain 回合结束、重复汇报 ⇒ 只提醒一次」).
 */
export type WorkspaceIdlePhase = 'armed' | 'spent' | 'busy';

export interface WorkspaceIdleEpisode {
  readonly phase: WorkspaceIdlePhase;
}

export const INITIAL_WORKSPACE_IDLE_EPISODE: WorkspaceIdleEpisode = { phase: 'armed' };

export type WorkspaceIdleOutcome =
  | { readonly kind: 'remind'; readonly episode: WorkspaceIdleEpisode }
  | { readonly kind: 'silent'; readonly reason: string; readonly episode: WorkspaceIdleEpisode };

function idleSilent(episode: WorkspaceIdleEpisode, reason: string): WorkspaceIdleOutcome {
  return { kind: 'silent', reason, episode };
}

/**
 * §3.5 episode judgement — a value, not a side effect. Every undecidable input
 * fails OPEN to silence (a missed reminder is never a false one), and the only
 * non-idle stretch that does not end the episode is this Brain pane's own work.
 */
export function workspaceIdleOutcome(
  episode: WorkspaceIdleEpisode,
  live: WorkspaceLiveStatus,
  brainPaneId: string | undefined,
): WorkspaceIdleOutcome {
  if (live.status === 'unknown') {
    return idleSilent(episode, 'Herdr reports an unclassifiable workspace status — fail open to silence');
  }
  const otherPaneBusy = live.busyPaneIds.some((paneId) => brainPaneId === undefined || paneId !== brainPaneId);
  const otherPaneWorking = live.workingPaneIds.some((paneId) => brainPaneId === undefined || paneId !== brainPaneId);
  // (Herdr semantics) `done` = this turn finished but the user has not seen it yet;
  // it turns `idle` only after an explicit focus. So `done` and `idle` are the SAME
  // resting point: both are reminder-eligible under the same one-per-episode bound.
  // The bound's other half is narrower than `busyPaneIds`: only a pane still DOING
  // work (`working` / `blocked`) ends the episode, because a `done` worker (unseen
  // completion) or an `unknown` shell pane would otherwise suppress the reminder
  // for the rest of the workspace's time in this resting point.
  if (live.status === 'idle' || live.status === 'done') {
    if (otherPaneWorking) {
      return idleSilent(
        { phase: 'busy' },
        `the workspace reports ${live.status} — another agent is still working, so this idle episode ended`,
      );
    }
    if (episode.phase === 'spent') return idleSilent(episode, 'this idle episode already got its one reminder');
    return { kind: 'remind', episode: { phase: 'spent' } };
  }
  if (!otherPaneBusy) {
    // Only this Brain pane is busy: its own turn never opens a new episode.
    return idleSilent(episode, `the workspace is not idle (${live.status}) but only this Brain pane is busy`);
  }
  return idleSilent({ phase: 'busy' }, `the workspace is not idle (${live.status}) — another agent is working, so this idle episode ended`);
}

/** One push line of the Herdr subscription stream (`{event, data}`). */
export interface HerdrSubscriptionPush {
  readonly event: string;
  readonly data: Record<string, unknown>;
}

/**
 * The Herdr socket API surface this mechanism needs. ONE long-lived subscription
 * connection (Herdr resets a connection that sends a request after subscribing)
 * plus one short request connection per read. Both are plain newline-delimited
 * JSON, exactly as Herdr documents its socket API.
 */
export interface HerdrChannel {
  request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown> | undefined>;
  subscribe(
    subscriptions: readonly Record<string, unknown>[],
    onPush: (push: HerdrSubscriptionPush) => void,
    onClose: (reason: string) => void,
    onRejected?: (reason: string) => void,
  ): Promise<boolean>;
  close(): void;
}

const HERDR_REQUEST_TIMEOUT_MS = 5_000;

function parseJsonObject(line: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The readable reason Herdr gave when `events.subscribe` was rejected. */
function subscriptionRejectionReason(parsed: Record<string, unknown>): string {
  const error = isRecord(parsed.error) ? parsed.error : undefined;
  if (error !== undefined) {
    const code = typeof error.code === 'string' && error.code !== '' ? error.code : 'unknown_error';
    const message = typeof error.message === 'string' && error.message !== '' ? error.message : 'no error message';
    return `${code}: ${message}`;
  }
  const result = isRecord(parsed.result) ? parsed.result : undefined;
  const resultType = result !== undefined && typeof result.type === 'string' ? result.type : 'no result type';
  return `unexpected subscription response (${resultType})`;
}

/** The REAL transport: one socket per request, one socket for the subscription. */
export function openHerdrSocketChannel(socketPath: string): HerdrChannel {
  let sequence = 0;
  const sockets = new Set<net.Socket>();
  /**
   * The ONE live subscription socket. A later `subscribe()` is an intentional
   * replacement, so it retires this socket silently — only a server/transport
   * close is a lost subscription.
   */
  let retireLiveSubscription: (() => void) | undefined;

  const open = (): net.Socket => {
    const socket = net.createConnection(socketPath);
    // A Host observation socket never keeps the Pi process alive on its own.
    socket.unref();
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => sockets.delete(socket));
    return socket;
  };

  const request = (method: string, params: Record<string, unknown>): Promise<Record<string, unknown> | undefined> =>
    new Promise((resolve) => {
      const socket = open();
      const id = `proofloop:host:${(sequence += 1)}`;
      let buffer = '';
      let settled = false;
      const finish = (value: Record<string, unknown> | undefined): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sockets.delete(socket);
        socket.destroy();
        resolve(value);
      };
      const timer = setTimeout(() => finish(undefined), HERDR_REQUEST_TIMEOUT_MS);
      (timer as { unref?: () => void }).unref?.();
      socket.on('data', (chunk: Buffer) => {
        if (settled) return;
        buffer += String(chunk);
        for (;;) {
          const index = buffer.indexOf('\n');
          if (index < 0) return;
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          const parsed = parseJsonObject(line);
          if (parsed === undefined || parsed.id !== id) continue;
          finish(isRecord(parsed.result) ? parsed.result : {});
          return;
        }
      });
      socket.on('error', () => finish(undefined));
      socket.on('close', () => finish(undefined));
      socket.on('connect', () => {
        try {
          socket.write(`${JSON.stringify({ id, method, params })}\n`);
        } catch {
          finish(undefined);
        }
      });
    });

  const subscribe = (
    subscriptions: readonly Record<string, unknown>[],
    onPush: (push: HerdrSubscriptionPush) => void,
    onClose: (reason: string) => void,
    onRejected?: (reason: string) => void,
  ): Promise<boolean> => {
    // Herdr resets a connection that keeps asking after subscribing, so ONE
    // subscription connection stays live per client: replace it deliberately.
    const retire = retireLiveSubscription;
    retireLiveSubscription = undefined;
    retire?.();
    return new Promise((resolve) => {
      const socket = open();
      const id = `proofloop:host:${(sequence += 1)}`;
      let buffer = '';
      let acked = false;
      let settled = false;
      let closed = false;
      let replaced = false;
      const rejectOnce = (reason: string): void => {
        try {
          onRejected?.(reason);
        } catch {
          // A rejection log never blocks the background retry.
        }
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        sockets.delete(socket);
        socket.destroy();
        rejectOnce(`no subscription_started response within ${HERDR_REQUEST_TIMEOUT_MS} ms`);
        resolve(false);
      }, HERDR_REQUEST_TIMEOUT_MS);
      (timer as { unref?: () => void }).unref?.();
      socket.on('data', (chunk: Buffer) => {
        buffer += String(chunk);
        for (;;) {
          const index = buffer.indexOf('\n');
          if (index < 0) return;
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          const parsed = parseJsonObject(line);
          if (parsed === undefined) continue;
          if (!acked) {
            if (parsed.id !== id) continue;
            const result = isRecord(parsed.result) ? parsed.result : undefined;
            acked = result !== undefined && result.type === 'subscription_started';
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (!acked) {
              rejectOnce(subscriptionRejectionReason(parsed));
              sockets.delete(socket);
              socket.destroy();
            }
            if (acked) {
              retireLiveSubscription = () => {
                replaced = true;
                sockets.delete(socket);
                socket.destroy();
              };
            }
            resolve(acked);
            continue;
          }
          const event = parsed.event;
          if (typeof event !== 'string' || !isRecord(parsed.data)) continue;
          onPush({ event, data: parsed.data });
        }
      });
      socket.on('error', (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sockets.delete(socket);
        rejectOnce(`the Herdr subscription socket failed: ${error.message}`);
        resolve(false);
      });
      socket.on('close', () => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        if (replaced) return;
        if (!settled) {
          settled = true;
          rejectOnce('the Herdr subscription connection closed before subscription_started');
          resolve(false);
          return;
        }
        if (acked) onClose('the Herdr subscription connection closed');
      });
      socket.on('connect', () => {
        try {
          socket.write(`${JSON.stringify({ id, method: 'events.subscribe', params: { subscriptions } })}\n`);
        } catch {
          sockets.delete(socket);
          socket.destroy();
        }
      });
    });
  };

  const close = (): void => {
    retireLiveSubscription = undefined;
    for (const socket of [...sockets]) socket.destroy();
    sockets.clear();
  };

  return { request, subscribe, close };
}

/**
 * The observation seam of the §3.5 mechanism: the same entry a controllable
 * Herdr status fixture drives and the real socket drives (`openChannel`). It
 * never reads the session, never writes anything but the episode marker entry,
 * and never polls: a Herdr push is the only thing that makes it read back.
 */
export interface WorkspaceIdleObserverSeams {
  readonly openChannel: (socketPath: string) => HerdrChannel;
  /**
   * The Brain-pane gate: this pane's OWN `proofloop:brain_mode` entry, read back
   * from its session. `false` ⇒ this pane neither reads Herdr nor reminds, so a
   * worker pane in the same workspace stays dormant.
   */
  readonly allowed: () => boolean;
  /** Deliver the ONE reminder (`pi.sendMessage` + `triggerTurn`). */
  readonly sendReminder: (content: string) => void;
  /**
   * (U59) Pi is running right now — Pi's own live control helper
   * (`ctx.isIdle()`). A qualifying reminder never enters the Pi queue while
   * this is true: it waits in Host memory for the final idle boundary.
   * Absent ⇒ treat Pi as idle (the previous immediate-delivery behaviour;
   * direct observer fixtures keep their shape).
   */
  readonly piBusy?: () => boolean;
  /**
   * (user rule 2026-12-07) `true` ⇒ the FLOW carries nothing to advance: the
   * `status` observation is `idle`, or the project terminal is already
   * `project_ready`. The reminder is then suppressed — a conversation is not a
   * flow step. Absent ⇒ the previous behaviour (always remind).
   */
  readonly flowIdle?: () => boolean | Promise<boolean>;
  /** The episode marker of a delivered reminder (dedupe evidence only). */
  readonly recordEpisode: (data: Record<string, unknown>) => void;
  readonly log: (message: string) => void;
}

export interface WorkspaceIdleObserver {
  start(): Promise<void>;
  stop(): void;
  /**
   * Pi's FINAL idle boundary (the `agent_settled` event). It only releases an
   * already-eligible candidate through the observation's own recheck; with no
   * candidate it performs no Herdr read and no delivery, so a Pi turn event is
   * never a reminder trigger.
   */
  onIdle(): void;
}

const HERDR_RECONNECT_BASE_MS = 250;
const HERDR_RECONNECT_MAX_MS = 30_000;

/** Diagnostic identity of ONE observation: a fresh open gets a fresh number. */
let workspaceIdleObservationSequence = 0;

/**
 * ONE in-flight reminder candidate. Host memory only: it binds the snapshot that
 * produced it — the idle-segment evidence (`agents[]`) AND the workspace's pane
 * set (`panes[]`, so a pane that never enters `agents[]` is still seen).
 */
export interface WorkspaceIdleCandidate {
  readonly observation: number;
  readonly status: HerdrAgentStatus;
  readonly segment: readonly WorkspaceIdleSegmentPane[] | undefined;
  readonly paneIds: readonly string[];
}

/**
 * The §3.5 observer: subscribe to the target workspace's pushes, read the
 * workspace's own status back on every relevant push, judge the episode and
 * deliver at most ONE reminder per idle episode.
 */
export function createWorkspaceIdleObserver(
  environment: HerdrEnvironment,
  seams: WorkspaceIdleObserverSeams,
): WorkspaceIdleObserver {
  let channel: HerdrChannel | undefined;
  let episode: WorkspaceIdleEpisode = INITIAL_WORKSPACE_IDLE_EPISODE;
  let paneIds: readonly string[] = [];
  let stopped = false;
  // (U59) This observation's own identity. Every async callback below is a
  // closure of THIS call, so a later observation can never inherit an older
  // read's result; the number only makes that identity readable in diagnostics.
  const observation = (workspaceIdleObservationSequence += 1);
  // The ONE cancellable in-flight reminder of THIS observation. Host memory
  // only: no session entry, no file, no second controller.
  let candidate: WorkspaceIdleCandidate | undefined;
  /**
   * The ONE candidate currently released through the delivery-boundary re-read.
   * A second concurrent release never starts a second read; an invalidation
   * during the read clears it, so the read's result can never deliver.
   */
  let releasing: WorkspaceIdleCandidate | undefined;
  let attempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshing = false;
  let refreshAgain = false;

  /**
   * Every PROVEN delivered idle segment visible in the current agents' session
   * files. §3.5: the evidence source is `agents[].agent_session` — the OBJECT
   * `{source, agent, kind, value}` the real chain reports — naming a session FILE
   * (`kind:"path"`); only its `type:"custom"` `proofloop-workspace-idle-reminder`
   * entry's `data.segment` is read. Message content is never consumed, no other
   * session file is written, and every unreadable / non-file / non-absolute
   * source simply contributes nothing (fail open to a new segment).
   */
  const deliveredSegmentsFrom = (
    current: readonly WorkspaceIdleSegmentPane[],
  ): readonly (readonly WorkspaceIdleSegmentPane[])[] => {
    const delivered: (readonly WorkspaceIdleSegmentPane[])[] = [];
    for (const pane of current) {
      // §3.5「Herdr 会话引用」: only a session FILE reference (`kind:"path"`) with a
      // verifiable LOCAL path re-reads existing entries. An unknown reference kind,
      // a missing session or a relative / non-file value contributes NO delivered
      // proof (fail open to a new segment).
      const sessionFile = sessionFileOf(pane.agent_session);
      if (sessionFile === undefined || !path.isAbsolute(sessionFile)) continue;
      let text: string;
      try {
        if (!fs.statSync(sessionFile).isFile()) continue;
        text = fs.readFileSync(sessionFile, 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '') continue;
        let entry: unknown;
        try {
          entry = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (!isRecord(entry) || entry.type !== 'custom' || entry.customType !== WORKSPACE_IDLE_ENTRY_TYPE) continue;
        const data = isRecord(entry.data) ? entry.data : undefined;
        if (data === undefined || data.workspace_id !== environment.workspaceId) continue;
        const segment = parseStoredSegment(data.segment);
        if (segment !== undefined) delivered.push(segment);
      }
    }
    return delivered;
  };

  /** §3.5: can the CURRENT evidence prove this exact idle segment already delivered? */
  const segmentAlreadyDelivered = (current: readonly WorkspaceIdleSegmentPane[]): boolean =>
    deliveredSegmentsFrom(current).some((stored) =>
      sameWorkspaceIdleSegment(stored, current, environment.paneId),
    );

  /**
   * §3.5「空闲段复核」: does ONE snapshot still show this candidate's own rest?
   * Same `workspace_id` pane set (from `panes[]`) and, when the candidate itself
   * carried evidence, the same `agents[]` idle segment (own pane exempt). Both
   * sides missing the agents evidence is "no evidence change", not a new segment.
   */
  const sameCandidateSnapshot = (
    pending: WorkspaceIdleCandidate,
    live: WorkspaceLiveStatus,
    segment: readonly WorkspaceIdleSegmentPane[] | undefined,
  ): boolean => {
    const segmentMatches =
      pending.segment === undefined || segment === undefined
        ? pending.segment === segment
        : sameWorkspaceIdleSegment(pending.segment, segment, environment.paneId);
    if (!segmentMatches) return false;
    if (pending.paneIds.length !== live.paneIds.length) return false;
    const left = [...pending.paneIds].sort();
    const right = [...live.paneIds].sort();
    return left.every((paneId, index) => paneId === right[index]);
  };

  const log = (message: string): void => {
    try {
      seams.log(message);
    } catch {
      // A log line never blocks the mechanism.
    }
  };

  /** The FIRST rejected subscription leaves ONE re-readable reason; retries stay as before. */
  let subscriptionRejectionLogged = false;
  const onSubscriptionRejected = (reason: string): void => {
    if (subscriptionRejectionLogged) return;
    subscriptionRejectionLogged = true;
    log(`proofloop workspace idle observer subscription rejected: ${reason}; retrying in the background.`);
  };

  /**
   * §3.5「在途提醒作废」: a DELIVERED push (or the refresh it caused) proved the
   * candidate's idle segment ended. Cancellation is immediate and leaves zero
   * delivery / wake-up / entry behind — the later Pi idle boundary then performs
   * NO extra Herdr read for this candidate.
   */
  const invalidateCandidate = (reason: string): void => {
    const pending = candidate ?? releasing;
    if (pending === undefined) return;
    candidate = undefined;
    // An in-flight delivery-boundary re-read sees its own candidate disappear.
    releasing = undefined;
    log(`proofloop workspace idle reminder candidate cancelled: ${reason}`);
  };

  const subscriptionsFor = (panes: readonly string[]): readonly Record<string, unknown>[] => [
    ...panes.map((paneId) => ({ type: 'pane.agent_status_changed', pane_id: paneId })),
    // Herdr accepts the DOTTED `pane.created` / `pane.closed` names as subscription
    // REQUESTS; the lifecycle PUSH events it delivers keep the snake_case
    // `pane_created` / `pane_closed` names (matched in `onPush` below). The status
    // push keeps its dotted name.
    { type: 'pane.created' },
    { type: 'pane.closed' },
  ];

  const readLive = async (): Promise<
    { readonly live: WorkspaceLiveStatus; readonly segment: readonly WorkspaceIdleSegmentPane[] | undefined } | undefined
  > => {
    const active = channel;
    if (active === undefined) return undefined;
    const result = await active.request('session.snapshot', {});
    if (result === undefined) return undefined;
    const live = workspaceLiveStatusFrom(result.snapshot, environment.workspaceId);
    if (live === undefined) return undefined;
    return { live, segment: workspaceIdleSegmentFrom(result.snapshot, environment.workspaceId) };
  };

  const deliver = (pending: {
    readonly status: HerdrAgentStatus;
    readonly segment: readonly WorkspaceIdleSegmentPane[] | undefined;
  }): void => {
    try {
      seams.sendReminder(WORKSPACE_IDLE_REMINDER_TEXT);
      seams.recordEpisode({
        workspace_id: environment.workspaceId,
        agent_status: pending.status,
        ...(environment.paneId === undefined ? {} : { pane_id: environment.paneId }),
        // §3.5「跨观察复用已提醒证据」: the SAME entry carries the idle-segment
        // evidence future observations re-read. No evidence ⇒ no field (an old
        // entry without it can never prove continuity).
        ...(pending.segment === undefined ? {} : { segment: pending.segment }),
      });
      log('proofloop workspace idle reminder delivered: the whole workspace is idle (stop / finish self-check).');
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log(`proofloop workspace idle reminder delivery failed: ${reason}`);
    }
  };

  /**
   * (U59) Release the ONE candidate at the final Pi idle boundary. The two
   * rechecks are deliberate: the async status read already returned once before
   * the candidate existed, and the actual send happens only after this
   * observation is still alive and this pane still reads back Brain mode.
   * Any rejection leaves zero delivery and zero entry behind.
   */
  const releaseCandidate = (): void => {
    const pending = candidate;
    if (pending === undefined || stopped || releasing !== undefined) return;
    if (seams.piBusy?.() === true) {
      log('proofloop workspace idle reminder candidate retained: Pi is running; waiting for the final idle boundary.');
      return;
    }
    // The candidate is consumed exactly once BEFORE the read: a concurrent release
    // never issues a second read, and a failed recheck is never recorded as
    // delivered.
    candidate = undefined;
    releasing = pending;
    void (async () => {
      try {
        const read = await readLive();
        // §3.5「投递前重读」: the return of the re-read is followed by the closed set
        // of rechecks — original session / observation, candidate validity, Brain
        // mode, the Herdr trigger condition, the candidate's OWN idle segment, Pi
        // idle and the already-delivered marker. Every rejection is silence.
        if (stopped) {
          log('proofloop workspace idle reminder candidate cancelled: this observation stopped during the delivery-boundary re-read.');
          return;
        }
        if (releasing !== pending) {
          log('proofloop workspace idle reminder candidate cancelled: the candidate was invalidated during the delivery-boundary re-read.');
          return;
        }
        if (!seams.allowed()) {
          log('proofloop workspace idle reminder candidate cancelled: this pane no longer reads back Brain mode.');
          return;
        }
        if (read === undefined) {
          log('proofloop workspace idle reminder candidate cancelled: the delivery-boundary re-read could not read the workspace (Herdr snapshot failed or the workspace disappeared).');
          return;
        }
        if (read.segment === undefined || pending.segment === undefined) {
          log('proofloop workspace idle reminder candidate cancelled: the delivery-boundary re-read found no idle-segment evidence.');
          return;
        }
        if (workspaceIdleOutcome(INITIAL_WORKSPACE_IDLE_EPISODE, read.live, environment.paneId).kind !== 'remind') {
          log('proofloop workspace idle reminder candidate cancelled: the delivery-boundary re-read no longer satisfies the reminder condition (workspace not idle / another pane working).');
          return;
        }
        if (!sameCandidateSnapshot(pending, read.live, read.segment)) {
          log('proofloop workspace idle reminder candidate cancelled: the delivery-boundary re-read shows a DIFFERENT idle segment (member pane, session identity or pane topology changed).');
          return;
        }
        if (seams.piBusy?.() === true) {
          // The reminder never enters an unrecoverable Pi queue: a run that started
          // during the read keeps the candidate in Host memory for the next boundary.
          if (candidate === undefined && releasing === pending) candidate = pending;
          log('proofloop workspace idle reminder candidate retained: Pi started again during the delivery-boundary re-read; waiting for the next final idle boundary.');
          return;
        }
        if (segmentAlreadyDelivered(pending.segment)) {
          log('proofloop workspace idle reminder candidate cancelled: this idle segment was already delivered (Herdr continuity evidence).');
          return;
        }
        log(`proofloop workspace idle reminder candidate released at the final idle boundary after the delivery-boundary re-read (observation ${pending.observation}).`);
        deliver(pending);
      } finally {
        if (releasing === pending) releasing = undefined;
      }
    })();
  };

  /**
   * (user rule 2026-12-07) No self-check while the FLOW itself carries nothing to
   * advance: a `status` observation of `idle`, or a project terminal that is
   * already `project_ready`, means the remaining work is a conversation, not a
   * flow step — reminding there only interrupts the discussion. The judge is the
   * EXISTING status observer (never a second reading of MES): a build without it
   * (or a seam that throws) keeps the previous reminder behaviour.
   */
  const flowCarriesNothing = async (): Promise<boolean> => {
    const judge = seams.flowIdle;
    if (judge === undefined) return false;
    try {
      return await judge();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log(`proofloop workspace idle reminder suppression read failed (reminder kept): ${reason}`);
      return false;
    }
  };
  const apply = (
    live: WorkspaceLiveStatus,
    segment: readonly WorkspaceIdleSegmentPane[] | undefined,
  ): void => {
    if (stopped || !seams.allowed()) return;
    const outcome = workspaceIdleOutcome(episode, live, environment.paneId);
    episode = outcome.episode;
    if (outcome.kind !== 'remind') return;
    // (user rule 2026-12-07) Judge the FLOW before reminding: an idle / project-ready
    // flow has nothing to advance, so the reminder would only interrupt discussion.
    void (async () => {
      if (await flowCarriesNothing()) {
        log('proofloop workspace idle reminder suppressed: the flow is idle or project-ready (nothing to advance).');
        return;
      }
      // (U59) The async status read has returned: the observation must still be
      // alive and this pane must still read back Brain mode, or the would-be
      // reminder is withdrawn with zero delivery and zero entry.
      if (stopped || !seams.allowed()) {
        log('proofloop workspace idle reminder candidate cancelled: the observation stopped while the status read was in flight.');
        return;
      }
      if (segment !== undefined && segmentAlreadyDelivered(segment)) {
        log('proofloop workspace idle reminder suppressed: this idle segment was already delivered (Herdr continuity evidence).');
        return;
      }
      if (candidate !== undefined) {
        log('proofloop workspace idle reminder candidate already pending: waiting for the final idle boundary.');
        return;
      }
      candidate = { observation, status: live.status, segment, paneIds: [...live.paneIds] };
      // Pi running ⇒ the candidate stays here until the final idle boundary;
      // idle ⇒ this first release is the actual delivery.
      releaseCandidate();
    })();
  };

  const subscribeAgain = async (): Promise<boolean> => {
    const active = channel;
    if (active === undefined) return false;
    return active.subscribe(subscriptionsFor(paneIds), onPush, onClose, onSubscriptionRejected);
  };

  const refresh = async (): Promise<void> => {
    if (stopped || !seams.allowed()) return;
    if (refreshing) {
      refreshAgain = true;
      return;
    }
    refreshing = true;
    try {
      const read = await readLive();
      if (read === undefined || stopped) return;
      const live = read.live;
      // §3.5「在途提醒作废」: a refreshed snapshot that no longer shows the
      // candidate's own rest cancels it at once (a member pane moved or changed
      // its sequence / session identity, or the pane topology changed). This is
      // the "known at once" half; the delivery-boundary re-read is the other.
      const bound = candidate ?? releasing;
      if (bound !== undefined && !sameCandidateSnapshot(bound, live, read.segment)) {
        invalidateCandidate('the refreshed workspace snapshot no longer matches this candidate\'s idle segment.');
      }
      const changed = live.paneIds.length !== paneIds.length || live.paneIds.some((paneId, index) => paneId !== paneIds[index]);
      if (changed) {
        paneIds = live.paneIds;
        const subscribed = await subscribeAgain();
        if (!subscribed) {
          scheduleReconnect();
          return;
        }
      }
      apply(live, read.segment);
    } finally {
      refreshing = false;
      if (refreshAgain) {
        refreshAgain = false;
        void refresh();
      }
    }
  };

  const onPush = (push: HerdrSubscriptionPush): void => {
    if (stopped) return;
    if (push.event === 'pane.agent_status_changed') {
      // Ownership isolation: another workspace's push never reaches this pane.
      if (push.data.workspace_id !== environment.workspaceId) return;
      // §3.5「在途提醒作废」: a member pane reporting work in progress ends this
      // idle segment — known at once, before Pi reaches its idle boundary.
      const paneId = push.data.pane_id;
      const status = push.data.agent_status;
      if (
        (candidate !== undefined || releasing !== undefined) &&
        paneId !== environment.paneId &&
        (status === 'working' || status === 'blocked')
      ) {
        invalidateCandidate(`another pane reported ${String(status)} in the same workspace — this idle segment ended.`);
      }
      void refresh();
      return;
    }
    if (push.event === 'pane_created' || push.event === 'pane_closed') {
      // (HP-022 assertions 2/3) the REAL lifecycle names are the snake_case ones;
      // this branch is what makes a pane that never entered `agents[]` visible.
      const pane = isRecord(push.data.pane) ? push.data.pane : push.data;
      const workspaceId = pane.workspace_id ?? push.data.workspace_id;
      if (workspaceId !== environment.workspaceId) return;
      const paneId = isNonEmptyString(pane.pane_id) ? pane.pane_id : undefined;
      const bound = candidate ?? releasing;
      if (bound !== undefined && paneId !== environment.paneId) {
        const known = paneId !== undefined && bound.paneIds.includes(paneId);
        if (push.event === 'pane_created' && !known) {
          invalidateCandidate(
            `a new pane appeared in the same workspace${paneId === undefined ? '' : ` (${paneId})`} — this idle segment ended.`,
          );
        }
        if (push.event === 'pane_closed' && known) {
          invalidateCandidate(
            `a member pane closed in the same workspace${paneId === undefined ? '' : ` (${paneId})`} — this idle segment ended.`,
          );
        }
      }
      void refresh();
    }
  };

  const onClose = (reason: string): void => {
    if (stopped) return;
    log(`proofloop workspace idle observer lost the Herdr subscription (${reason}); reconnecting.`);
    scheduleReconnect();
  };

  const scheduleReconnect = (): void => {
    if (stopped || reconnectTimer !== undefined) return;
    const delay = Math.min(HERDR_RECONNECT_MAX_MS, HERDR_RECONNECT_BASE_MS * 2 ** Math.min(attempt, 7));
    attempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      if (stopped) return;
      channel?.close();
      channel = seams.openChannel(environment.socketPath);
      void connect();
    }, delay);
    (reconnectTimer as { unref?: () => void }).unref?.();
  };

  const connect = async (): Promise<void> => {
    const active = channel;
    if (active === undefined || stopped) return;
    const subscribed = await active.subscribe(subscriptionsFor(paneIds), onPush, onClose, onSubscriptionRejected);
    if (!subscribed) {
      scheduleReconnect();
      return;
    }
    attempt = 0;
    await refresh();
  };

  const start = async (): Promise<void> => {
    if (stopped || channel !== undefined) return;
    channel = seams.openChannel(environment.socketPath);
    await connect();
  };

  const stop = (): void => {
    stopped = true;
    if (candidate !== undefined || releasing !== undefined) {
      const pending = (candidate ?? releasing) as WorkspaceIdleCandidate;
      candidate = undefined;
      releasing = undefined;
      log(`proofloop workspace idle reminder candidate cancelled: the observation ${pending.observation} stopped before the final Pi idle boundary.`);
    }
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
    channel?.close();
    channel = undefined;
  };

  /**
   * Pi's final idle boundary. No candidate ⇒ no Herdr read, no delivery: a Pi
   * turn event never becomes a reminder trigger. With one ⇒ the ONE recheck +
   * release of this observation.
   */
  const onIdle = (): void => {
    if (stopped || candidate === undefined) return;
    releaseCandidate();
  };

  return { start, stop, onIdle };
}

/**
 * S125-A-T01 — the ONE Host entry for the frontend handoff.
 *
 * `record` freezes the accepted handoff binding into the SAME existing
 * `proofloop:source_intake_event` custom entry; `read` re-reads it after a
 * process restart. Both delegate every Git fact to the Runtime owner. The tool
 * never starts an agent, sends a message, reminds, reviews or writes MES: the
 * frontend track stays user-controlled.
 */
function registerFrontendHandoffTool(
  pi: ExtensionAPI,
  captureSeams: () => Promise<CaptureSeams | undefined>,
): void {
  const register = (pi as unknown as { registerTool?: (tool: unknown) => void }).registerTool;
  if (typeof register !== 'function') return;

  const execute = async (
    params: Record<string, unknown>,
    ctx: ExtensionContext,
  ): Promise<{ status: string; [key: string]: unknown }> => {
    const module = await importRuntimeModule(FRONTEND_HANDOFF_MODULE);
    if (module === undefined) {
      return { status: 'refused', code: 'RUNTIME.STALE_DIST', reason: 'the Runtime frontend-handoff build is unavailable' };
    }
    const action = params.action;
    const deliveryCycleId = params.delivery_cycle_id;
    if (typeof deliveryCycleId !== 'string' || deliveryCycleId.length === 0) {
      return { status: 'refused', code: 'FRONTEND_HANDOFF.INVALID_INPUT', reason: 'delivery_cycle_id must be a non-empty string' };
    }
    if (action === 'record') {
      const record = module.recordFrontendHandoff as
        | ((input: { projectRoot: string; deliveryCycleId: string; acceptanceCommit?: string }) => Record<string, unknown>)
        | undefined;
      if (typeof record !== 'function') {
        return { status: 'refused', code: 'RUNTIME.STALE_DIST', reason: 'the Runtime frontend-handoff record entry is unavailable' };
      }
      const result = record({
        projectRoot: ctx.cwd,
        deliveryCycleId,
        ...(typeof params.acceptance_commit === 'string' ? { acceptanceCommit: params.acceptance_commit } : {}),
      });
      if (result.status === 'accepted' && isRecord(result.record)) {
        const seams = await captureSeams();
        if (seams !== undefined) {
          const nativeKey = result.record.native_key;
          if (typeof nativeKey === 'string' && !recordedNativeKeys(ctx, seams.entryType).has(nativeKey)) {
            pi.appendEntry(seams.entryType, result.record);
          }
        }
      }
      return result;
    }
    if (action === 'read') {
      // An independent frontend session has no copied record on its own branch:
      // when it presents the accepted frontend handoff binding (exact 40-hex
      // acceptance commit, optionally the presented blob sha256), verify it
      // directly from read-only Git facts. Nothing is frozen or written.
      if (params.acceptance_commit !== undefined || params.blob_sha256 !== undefined) {
        const verify = module.verifyFrontendHandoffBinding as
          | ((input: {
              projectRoot: string;
              deliveryCycleId: string;
              acceptanceCommit?: string;
              blobSha256?: string;
            }) => Record<string, unknown>)
          | undefined;
        if (typeof verify !== 'function') {
          return { status: 'refused', code: 'RUNTIME.STALE_DIST', reason: 'the Runtime frontend-handoff binding verification entry is unavailable' };
        }
        if (params.acceptance_commit !== undefined && typeof params.acceptance_commit !== 'string') {
          return {
            status: 'refused',
            code: 'FRONTEND_HANDOFF.INVALID_INPUT',
            reason: 'acceptance_commit must be the exact 40-hex commit of the presented frontend handoff binding',
          };
        }
        if (params.blob_sha256 !== undefined && typeof params.blob_sha256 !== 'string') {
          return {
            status: 'refused',
            code: 'FRONTEND_HANDOFF.INVALID_INPUT',
            reason: 'blob_sha256 must be the exact 64-hex blob sha256 of the presented frontend handoff binding',
          };
        }
        return verify({
          projectRoot: ctx.cwd,
          deliveryCycleId,
          ...(typeof params.acceptance_commit === 'string' ? { acceptanceCommit: params.acceptance_commit } : {}),
          ...(typeof params.blob_sha256 === 'string' ? { blobSha256: params.blob_sha256 } : {}),
        });
      }
      const fromBranch = module.frontendHandoffRecordsFromBranch as
        | ((entries: readonly unknown[]) => readonly unknown[])
        | undefined;
      const resolve = module.resolveFrontendHandoff as
        | ((input: { projectRoot: string; deliveryCycleId: string; records: readonly unknown[] }) => Record<string, unknown>)
        | undefined;
      if (typeof fromBranch !== 'function' || typeof resolve !== 'function') {
        return { status: 'refused', code: 'RUNTIME.STALE_DIST', reason: 'the Runtime frontend-handoff read entry is unavailable' };
      }
      let branch: readonly unknown[] = [];
      try {
        branch = ctx.sessionManager.getBranch();
      } catch {
        branch = [];
      }
      return resolve({
        projectRoot: ctx.cwd,
        deliveryCycleId,
        records: fromBranch(branch),
      });
    }
    return {
      status: 'refused',
      code: 'FRONTEND_HANDOFF.INVALID_INPUT',
      reason: 'action must be one of "record" | "read"',
    };
  };

  register.call(pi, {
    name: 'proofloop_frontend_handoff',
    label: 'ProofLoop Frontend Handoff',
    description:
      'Record or read the accepted frontend handoff for the current delivery cycle. Read-only Git facts; an independent session can verify the presented acceptance commit (and blob sha256) without copying the Brain session record; the frontend track is never dispatched, reminded or reviewed automatically.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['record', 'read'] },
        delivery_cycle_id: { type: 'string' },
        acceptance_commit: { type: 'string' },
        blob_sha256: { type: 'string' },
      },
      required: ['action', 'delivery_cycle_id'],
      additionalProperties: false,
    },
    async execute(
      _toolCallId: string,
      params: Record<string, unknown>,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ) {
      const result = await execute(params, ctx);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], details: result };
    },
  });
}

/**
 * S125-C — the ONE Host entry for the close-out frontend dialog.
 *
 * `status` re-reads the accepted handoff scope, the existing adoption records
 * and this session's own question records; `prepare_question` freezes the ONE
 * question for that exact scope into the SAME `proofloop:source_intake_event`
 * entry BEFORE the Brain sends it. Recovery therefore never re-asks a question
 * whose send is unknown, and only an exact `frontend finish` user reply yields
 * the adoption request of the EXISTING `frontend-merge` boundary. This tool
 * writes no MES / Evidence / Git record and never dispatches, reminds or
 * reviews.
 */
function registerFrontendDialogTool(
  pi: ExtensionAPI,
  captureSeams: () => Promise<CaptureSeams | undefined>,
): void {
  const register = (pi as unknown as { registerTool?: (tool: unknown) => void }).registerTool;
  if (typeof register !== 'function') return;

  const execute = async (
    params: Record<string, unknown>,
    ctx: ExtensionContext,
  ): Promise<{ status: string; [key: string]: unknown }> => {
    const module = await importRuntimeModule(FRONTEND_HANDOFF_MODULE, ['readFrontendDialogHead', 'resolveFrontendDialog']);
    if (module === undefined) {
      return { status: 'refused', code: 'RUNTIME.STALE_DIST', reason: 'the Runtime frontend-handoff build is unavailable' };
    }
    const action = params.action;
    const deliveryCycleId = params.delivery_cycle_id;
    if (typeof deliveryCycleId !== 'string' || deliveryCycleId.length === 0) {
      return { status: 'refused', code: 'FRONTEND_HANDOFF.INVALID_INPUT', reason: 'delivery_cycle_id must be a non-empty string' };
    }
    const readHead = module.readFrontendDialogHead as ((root: string) => string) | undefined;
    const resolve = module.resolveFrontendDialog as
      | ((input: {
          projectRoot: string;
          head: string;
          deliveryCycleId: string;
          entries: readonly unknown[];
        }) => Record<string, unknown>)
      | undefined;
    if (typeof readHead !== 'function' || typeof resolve !== 'function') {
      return { status: 'refused', code: 'RUNTIME.STALE_DIST', reason: 'the Runtime frontend-dialog build is unavailable' };
    }
    let head: string;
    try {
      head = readHead(ctx.cwd);
    } catch (error) {
      return {
        status: 'refused',
        code: 'FRONTEND_HANDOFF.UNREADABLE',
        reason: `cannot read the current Git head: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    let branch: readonly unknown[] = [];
    try {
      branch = ctx.sessionManager.getBranch();
    } catch {
      branch = [];
    }
    let result: Record<string, unknown>;
    try {
      result = resolve({ projectRoot: ctx.cwd, head, deliveryCycleId, entries: branch });
    } catch (error) {
      return {
        status: 'refused',
        code: 'FRONTEND_HANDOFF.UNREADABLE',
        reason: `cannot resolve the frontend dialog: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (action === 'status') return result;
    if (action === 'prepare_question') {
      if (result.status !== 'ask') return result;
      const seams = await captureSeams();
      if (seams === undefined) {
        return { status: 'refused', code: 'RUNTIME.STALE_DIST', reason: 'the Runtime capture entry is unavailable' };
      }
      const record = result.record;
      if (!isRecord(record) || typeof record.native_key !== 'string') {
        return { status: 'refused', code: 'RUNTIME.STALE_DIST', reason: 'the Runtime dialog record is unavailable' };
      }
      if (!recordedNativeKeys(ctx, seams.entryType).has(record.native_key)) {
        pi.appendEntry(seams.entryType, record);
      }
      return {
        status: 'asked',
        question: result.question,
        record,
        observation: result.observation,
      };
    }
    return {
      status: 'refused',
      code: 'FRONTEND_HANDOFF.INVALID_INPUT',
      reason: 'action must be one of "status" | "prepare_question"',
    };
  };

  register.call(pi, {
    name: 'proofloop_frontend_dialog',
    label: 'ProofLoop Frontend Dialog',
    description:
      'Resolve the one-time frontend finish question for the current delivery cycle: ask once, recover the recorded question after restart, and return the existing frontend-merge adoption request only for an exact user confirmation. Read-only Git facts; no automatic dispatch, reminder or review.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'prepare_question'] },
        delivery_cycle_id: { type: 'string' },
      },
      required: ['action', 'delivery_cycle_id'],
      additionalProperties: false,
    },
    async execute(
      _toolCallId: string,
      params: Record<string, unknown>,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ) {
      const result = await execute(params, ctx);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], details: result };
    },
  });
}

// ---------------------------------------------------------------------------
// §5 The ONE Host registration.
// ---------------------------------------------------------------------------

export default function registerFlowControl(pi: ExtensionAPI, flowIdleSeams?: FlowIdleReadSeams): void {
  let sendSeamsPromise: Promise<SendBoundarySeams | undefined> | undefined;
  const sendSeams = (): Promise<SendBoundarySeams | undefined> => {
    sendSeamsPromise ??= resolveSendBoundarySeams();
    return sendSeamsPromise;
  };

  let captureSeamsPromise: Promise<CaptureSeams | undefined> | undefined;
  const captureSeams = (): Promise<CaptureSeams | undefined> => {
    captureSeamsPromise ??= resolveCaptureSeams();
    return captureSeamsPromise;
  };
  // Per-registration ephemeral receive observations (no write anywhere); see
  // the helpers above. A fresh Host registration starts with fresh maps.
  const nativeReceivePriorMessages = new Map<string, unknown[]>();
  const nativeEphemeralSends = new Map<string, EphemeralNativeSend[]>();
  registerFrontendHandoffTool(pi, captureSeams);
  registerFrontendDialogTool(pi, captureSeams);

  // ONE branch scan per branch identity: a session whose entries did not change
  // answers identically, so a send never re-walks the whole transcript. The key is
  // the branch's own length AND its last entry id (two different branches can hold
  // the same number of entries). A Host context with no session manager has no
  // observed start — that is not a first send.
  let branchCache: {
    readonly key: string;
    readonly attempts: ReturnType<typeof startAttemptsFrom>;
    readonly sent: ReadonlySet<string>;
    readonly sendGaps: readonly NestedSendGap[];
  } | undefined;
  const branchFacts = (ctx: ExtensionContext) => {
    let branch: readonly unknown[];
    try {
      branch = ctx.sessionManager.getBranch();
    } catch {
      branch = [];
    }
    const last = branch[branch.length - 1];
    const lastId = isRecord(last) && isNonEmptyString(last.id) ? String(last.id) : '';
    const key = `${branch.length}:${lastId}`;
    if (branchCache === undefined || branchCache.key !== key) {
      branchCache = {
        key,
        attempts: startAttemptsFrom(branch),
        sent: sentAgentsFrom(branch),
        sendGaps: nestedSendGapsFrom(branch),
      };
    }
    return branchCache;
  };

  pi.on('tool_call', async (event, ctx) => {
    const toolName = String(event.toolName);
    if (!LINK_TOOL_NAMES.has(toolName)) return undefined;

    // §5.1 — the launch-FORM guard, unchanged, now on BOTH registered start entries.
    if (START_TOOL_NAMES.has(toolName)) {
      const decision = startFormViolation(event.input);
      if (decision !== undefined) return { block: true, reason: decision.reason };
    }

    // A1 — the SAME registry validate as the kind's family entry. A packet's own
    // shape error is reported as such FIRST: a malformed dispatch is never
    // re-labelled as a placement question.
    const resolved = await sendSeams();
    const shape = sendBoundaryViolation(event.input, resolved, { projectRoot: ctx.cwd });
    if (shape !== undefined) return { block: true, reason: shape.reason };

    // §3.6 — the FIRST packet to a freshly started agent is gated on the start
    // receipt's own directory facts. `undefined` (not a first send) falls through.
    if (SEND_TOOL_NAMES.has(toolName)) {
      const input = isRecord(event.input) ? event.input : {};
      const nested = isRecord(input.arguments) ? input.arguments : {};
      const to = isNonEmptyString(input.to) ? input.to : isNonEmptyString(nested.to) ? nested.to : undefined;
      const message = sendBoundaryMessage(event.input);
      if (to !== undefined && message !== undefined) {
        const facts = branchFacts(ctx);
        // The gate judges every first send this session can attribute: one whose
        // start it observed here, OR a lane-launch packet with NO re-readable
        // receipt (§3.6 / E2E-108「receipt 不可重读 ⇒ fail-closed，不发首包」).
        // Gating only on an observed attempt is what let an unverifiable first
        // packet through the real entry.
        if (facts.attempts.has(to) || isLaneLaunch(message)) {
          const placement = placementViolation({
            agent: to,
            message,
            projectRoot: ctx.cwd,
            attempts: facts.attempts,
            alreadySent: facts.sent,
            unattributableSends: facts.sendGaps,
            seams: await loadPlacementSeams(),
          });
          if (placement !== undefined) return { block: true, reason: placement.reason };
        }
      }
    }
    return undefined;
  });

  // The receiver's OWN real successful Link send is frozen into its own branch as
  // the EXISTING `proofloop:source_intake_event` entry (unchanged behaviour).
  pi.on('tool_result', async (event, ctx) => {
    if (!CAPTURE_TOOL_NAMES.has(String(event.toolName))) return;
    if ((event as { isError?: unknown }).isError === true) return;
    const toolCallId = (event as { toolCallId?: unknown }).toolCallId;
    if (!isNonEmptyString(toolCallId)) return;
    const input = (event as { input?: Record<string, unknown> }).input;
    const gatewayArgs =
      input?.action === 'send' && typeof input?.arguments === 'object' && input?.arguments !== null
        ? (input.arguments as Record<string, unknown>)
        : undefined;
    const carried = input?.message ?? gatewayArgs?.message;
    const recipient = input?.to ?? gatewayArgs?.to;
    if (typeof carried !== 'string' || !isNonEmptyString(recipient)) return;

    const seams = await captureSeams();
    if (seams === undefined) return;
    const sentTo = sentResultRecipient(seams, (event as { content?: unknown }).content);
    if (sentTo === undefined || sentTo !== recipient) return;

    const facts = seams.dispatchFactsFrom(carried, toolCallId, recipient, ctx.cwd);
    if (facts === undefined) {
      const key = nativeReceiveHistoryKey(ctx);
      const sendList = nativeEphemeralSends.get(key) ?? [];
      if (!sendList.some((send) => send.toolCallId === toolCallId)) {
        sendList.push({ toolCallId, recipient, carried });
      }
      nativeEphemeralSends.set(key, sendList.slice(-NATIVE_RECEIVE_HISTORY_LIMIT));
      return;
    }
    if (recordedNativeKeys(ctx, seams.entryType).has(facts.native_key)) return;

    pi.appendEntry(seams.entryType, facts);
  });

  // (contracts §9.1 `worker-result-provenance-interlock` / E2E-107 / ADR-077) The
  // INBOUND half of the same capture: a REAL native Link delivery that carries
  // exactly one closed NORMAL per-task Worker Result freezes that object into this
  // branch's existing `proofloop:source_intake_event` entry, keyed by the delivery's
  // own envelope id. `execute.task_result.accept` later re-reads it from this call's
  // own parent session branch and refuses to accept a diverging object.
  //
  // Only a real delivery is frozen: the body must be a `herdr-link/1` envelope (never
  // a custom copy, a side branch, a compaction summary or a model rewrite), and a
  // delivery carrying no legal Worker Result — or several — freezes nothing (an
  // ambiguity stays a real ambiguity on the accept path, never a silently chosen one).
  pi.on('message_end', async (event, ctx) => {
    const message = (event as { message?: unknown }).message;
    if (!isRecord(message) || message.role !== 'user') return;
    const content = message.content;
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .map((block) => (isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
            .filter((part) => part.length > 0)
            .join('\n')
        : '';
    if (!text.includes('[herdr-link/1]')) return;
    const seams = await captureSeams();
    if (seams === undefined) return;
    const facts = seams.workerResultOriginalFrom(text);
    if (facts !== undefined) {
      if (recordedNativeKeys(ctx, seams.entryType).has(facts.native_key)) return;
      pi.appendEntry(seams.entryType, facts);
      return;
    }
    // S131-A-T01: native SPV / Stage Reviewer receipts are projected onto the
    // ONE result-time guidance contract at the receive exit. The attachment is
    // non-durable receive output appended to the message itself (no custom entry
    // / no MES / no Git / no dispatch); replay or a non-result yields no block.
    if (seams.nativeResultReceiveForMessage === undefined || seams.nativeResultReceivePayload === undefined) return;
    const historyKey = nativeReceiveHistoryKey(ctx);
    const prior = nativeReceivePriorMessages.get(historyKey) ?? [];
    const sends = nativeEphemeralSends.get(historyKey) ?? [];
    const branch = branchWithNativeObservations(ctx, prior, sends);
    const outcome = seams.nativeResultReceiveForMessage(branch, message, ctx.cwd);
    if (outcome.status === 'not_a_result' || outcome.status === 'replay') return;
    const payload = seams.nativeResultReceivePayload(outcome);
    if (payload === undefined) return;
    const recorded = [...prior, message].slice(-NATIVE_RECEIVE_HISTORY_LIMIT);
    nativeReceivePriorMessages.set(historyKey, recorded);
    const receiveLine = `[proofloop receive] ${JSON.stringify(payload)}`;
    const nextContent =
      typeof content === 'string'
        ? `${content}\n\n${receiveLine}`
        : Array.isArray(content)
          ? [...content, { type: 'text', text: receiveLine }]
          : undefined;
    if (nextContent === undefined) return;
    return { message: { ...message, content: nextContent } };
  });

  // §4 — the §3.5 workspace-idle observer. Its trigger is Herdr's OWN report of
  // this workspace's agent_status; the session branch only says WHICH pane may
  // act (this pane's own `proofloop:brain_mode` entry, read back, never copied),
  // so a worker pane in the same workspace neither reads Herdr nor reminds.
  let latestContext: ExtensionContext | undefined;
  let observer: WorkspaceIdleObserver | undefined;
  let modeCache: { readonly key: string; readonly enabled: boolean } | undefined;
  let unsubscribeModeChange: (() => void) | undefined;

  // The mode switch lives in the OTHER extension module (`proofloop-mode.ts`),
  // which holds its own module scope. The ONE shared surface carries the FACT
  // that the mode entry just changed — never the state: every signal re-reads
  // THIS session's own `proofloop:brain_mode` entry, so the mode entry stays the
  // single state authority and another session's switch never decides here.
  const MODE_CHANGE_SIGNAL = Symbol.for('proofloop:brain-mode-signal');

  const subscribeModeChange = (listener: () => void): (() => void) => {
    const host = globalThis as unknown as { [key: symbol]: unknown };
    const existing = host[MODE_CHANGE_SIGNAL];
    const listeners = existing instanceof Set ? (existing as Set<() => void>) : new Set<() => void>();
    host[MODE_CHANGE_SIGNAL] = listeners;
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const branchOf = (): readonly unknown[] | undefined => {
    const ctx = latestContext;
    if (ctx === undefined) return undefined;
    try {
      return ctx.sessionManager.getBranch();
    } catch {
      return undefined;
    }
  };

  /** The Brain-pane gate: the latest `proofloop:brain_mode` entry of this session. */
  const brainPane = (): boolean => {
    const branch = branchOf();
    if (branch === undefined) return false;
    const last = branch[branch.length - 1];
    const lastId = isRecord(last) && isNonEmptyString(last.id) ? last.id : '';
    const key = `${branch.length}:${lastId}`;
    if (modeCache !== undefined && modeCache.key === key) return modeCache.enabled;
    const enabled = readBrainModeEnabled(branch) === true;
    modeCache = { key, enabled };
    return enabled;
  };

  const startObserver = (ctx: ExtensionContext): void => {
    latestContext = ctx;
    if (observer !== undefined) return;
    // Only the Brain pane observes. A worker / CV pane in the same workspace
    // opens no socket at all (`allowed()` would stay false anyway) — and the
    // branch only decides WHICH pane acts, never whether to remind.
    if (!brainPane()) return;
    const environment = herdrEnvironment();
    // Not a Herdr pane: no socket, no guess — the mechanism stays dormant.
    if (environment === undefined) return;
    observer = createWorkspaceIdleObserver(environment, {
      openChannel: openHerdrSocketChannel,
      allowed: brainPane,
      // The ONE delivery: an extension-authored custom message that wakes the
      // idle Brain. It is only called after the final idle boundary recheck, so
      // a running Pi never receives it into its unrecoverable queue.
      sendReminder: (content) =>
        pi.sendMessage({ customType: WORKSPACE_IDLE_ENTRY_TYPE, content, display: false }, { triggerTurn: true }),
      // (U59) Pi's own live control helper is the busy/idle boundary: while a
      // run (or its retry / queued continuation) is in progress the candidate
      // never enters the Pi queue. An absent helper falls back to idle, which
      // preserves the previous immediate-delivery behaviour for direct fixtures.
      piBusy: () => latestContext?.isIdle?.() === false,
      recordEpisode: (data) => pi.appendEntry(WORKSPACE_IDLE_ENTRY_TYPE, data),
      // (user rule 2026-12-07) The FLOW judge is the EXISTING status observer from
      // the SAME Runtime build — never a second reading of MES — run OFF the Host's
      // event loop so its synchronous, git-heavy read never blocks the TUI. A build
      // without the entry (or any technical failure) keeps the reminder.
      flowIdle: async () => {
        const observe = flowIdleSeams?.observe ?? ((root: string) => observeFlowIdleOffThread(root));
        const observation = await observe(ctx.cwd);
        if (observation.reason !== undefined) {
          appendWorkspaceIdleLog(
            ctx.cwd,
            `proofloop workspace idle reminder suppression read failed (reminder kept): ${observation.reason}`,
          );
        }
        return observation.idle;
      },
      log: (message) => appendWorkspaceIdleLog(ctx.cwd, message),
    });
    void observer.start();
  };

  const stopObserver = (): void => {
    observer?.stop();
    observer = undefined;
  };

  /**
   * A mode change is only a NOTIFICATION: this pane re-reads its OWN latest
   * `proofloop:brain_mode` entry and decides. A repeated `/brain` therefore
   * finds the live observer and leaves its idle episode untouched, while
   * `/standard` stops it immediately (subscription, reconnect timer and any
   * in-flight candidate all end with the observation).
   */
  const applyModeChange = (): void => {
    const ctx = latestContext;
    if (ctx === undefined) return;
    if (brainPane()) startObserver(ctx);
    else stopObserver();
  };

  // (U59) Pi's FINAL idle boundary only releases an already-eligible candidate
  // through the observation's own recheck. It is NEVER a trigger: with no
  // candidate nothing is read from Herdr and nothing is delivered.
  pi.on('agent_settled', async () => {
    observer?.onIdle();
  });

  // The session is the first point at which this pane's own mode entry and the
  // Herdr environment are both readable. Starting here is NOT a trigger: only a
  // Herdr workspace-status push can produce a reminder. The process-level
  // subscription is session-scoped too, so a reloaded extension instance never
  // leaves a stale listener behind.
  pi.on('session_start', async (_event, ctx) => {
    unsubscribeModeChange ??= subscribeModeChange(applyModeChange);
    startObserver(ctx);
  });

  // Session-scoped resource: the subscription socket never outlives its session.
  pi.on('session_shutdown', async () => {
    unsubscribeModeChange?.();
    unsubscribeModeChange = undefined;
    stopObserver();
  });
}
