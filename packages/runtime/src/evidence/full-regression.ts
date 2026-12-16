/**
 * @proofloop/runtime — the ONE bounded read-side of the delivery-boundary full
 * regression record, used by the terminal publish (`S132-B-T01`,
 * PO-S132-B-01 .. PO-S132-B-06).
 *
 * Authority (owners, not restated here):
 *   - `tech-spec/contracts.md#/entities/full-regression-contract`
 *     (declaration / result / disposition / the single publish check),
 *   - `tech-spec/contracts.md#/entities/verification-artifact-contract`
 *     (v2 tree identity, command + count closure, artifact format closure),
 *   - `tech-spec/acceptance.md#/entities/E2E-109` terminal-publish read set ④
 *     (the ONLY registration of this read face: trigger, targets, per-read
 *     upper bounds, "a failed precondition never reads further"),
 *   - `tech-spec/acceptance.md#/entities/E2E-124`.
 *
 * What this module is, and is not:
 *
 *   - It is a READ-ONLY judgment. It never writes, never runs a test channel,
 *     never spawns `scripts/verification-artifact.mjs`, and never re-executes
 *     the full regression: the record was written once by the delivery-boundary
 *     entry and is judged here from its exact bytes.
 *   - It owns the bounded Git/fs read face registered as E2E-109 ④: for the
 *     locked commit `H` and (once it passes the ancestor check) the execution
 *     commit `E`, at most one `rev-parse --verify`, one `ls-tree -r -z
 *     --name-only` and one `cat-file --batch` each; exactly one
 *     `cat-file blob H:<record path>`; exactly one `merge-base --is-ancestor
 *     E H`; and — ONLY when the record reports failures — one bounded trusted
 *     Host-session read (`lstatSync` + the file's and the session root's
 *     `realpathSync` + one `readFileSync`) that resolves the user's own explicit
 *     per-failure answer.
 *   - It derives the ONE `full_regression` Evidence fact of the new terminal
 *     unit. The fact `ref` binds the record's `commit + path + sha256` and the
 *     per-item exemption register (empty when the run had no failure), and
 *     nothing else: no MES fact, no durable pointer, no second store, no public
 *     CLI face.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as path from 'node:path';

import { isNonEmptyString } from '../mes/semantic-event-common';
import {
  SOURCE_INTAKE_PARENT_SESSION_FILE_ENV,
  SOURCE_INTAKE_PARENT_SESSION_ID_ENV,
  readParentSessionSource,
} from './source-intake-session';
import type { SourceIntakeEnv } from './source-intake';

/** The ONE terminal durable fact kind this module derives (closed family set). */
export const FULL_REGRESSION_FACT_KIND = 'full_regression';

/** The fact `ref` prefix: `full-regression:v1:<json>`. */
export const FULL_REGRESSION_REF_PREFIX = 'full-regression:v1:';

/** The record's own closed schema / formula (owned by the artifact script). */
export const FULL_REGRESSION_SCHEMA = 'proofloop/full-regression/v1';
export const FULL_REGRESSION_FORMULA_VERSION = 'v2';

/** `delivery/verification/full/<delivery_cycle_id>/<tree_digest>.json`. */
export const FULL_REGRESSION_DIR = 'delivery/verification/full';

/** The root command declaration (Git-tracked, inside the covered file set). */
export const FULL_REGRESSION_DECLARATION_PATH = 'verification-commands.json';

/** The v2 tree-identity header of the ONLY formula this reader recomputes. */
const TREE_DIGEST_HEADER = 'proofloop/verification-tree/v2\n';
const COVERAGE_FILE_SET = 'git-enumerated';
const EXCLUDED_PREFIXES: readonly string[] = ['delivery/'];
const COUNT_KEYS: readonly string[] = ['tests', 'passed', 'failed', 'cancelled', 'skipped', 'todo'];
const FAILURE_KEYS: readonly string[] = ['command_index', 'path', 'name', 'kind'];
const FAILURE_KINDS: readonly string[] = ['test', 'suite'];
const FULL_ARTIFACT_KEYS: readonly string[] = [
  'schema',
  'formula_version',
  'coverage',
  'tree_digest',
  'git_head',
  'commands',
  'generated_at',
  'delivery_cycle_id',
  'failures',
];
const COVERAGE_KEYS: readonly string[] = ['file_set', 'excluded_prefixes', 'file_count'];
const COMMAND_KEYS: readonly string[] = ['command', 'count_profile', 'exit_code', 'counts'];
const DECLARATION_COMMAND_KEYS: readonly string[] = ['command', 'count_profile'];

const SHA1_RE = /^[0-9a-f]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const COMMIT_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** One failure identity of the recorded run (locates exactly one failure). */
export interface FullRegressionFailure {
  readonly command_index: number;
  readonly path: string;
  readonly name: string;
  readonly kind: 'test' | 'suite';
}

/** One per-item disposition of a recorded failure (the exemption register). */
export interface FullRegressionExemption extends FullRegressionFailure {
  /** Short digest of the ordered execution commit on the response side. */
  readonly tree_digest: string;
  /** The recorded result bytes the question and the answer are bound to. */
  readonly result_sha256: string;
  /** The assistant entry that carried the exact per-item question. */
  readonly request_entry_id: string;
  /** The user entry that carried the user's own explicit answer. */
  readonly answer_entry_id: string;
  /** Digest of the user's own answer text (never the text itself). */
  readonly answer_sha256: string;
}

/** The ONE terminal `full_regression` evidence reference (closed). */
export interface FullRegressionReference {
  readonly delivery_cycle_id: string;
  /** The publish's locked commit `H` the record is addressed and read at. */
  readonly commit: string;
  /** `delivery/verification/full/<cycle>/<tree_digest>.json`. */
  readonly path: string;
  /** The record's exact bytes at `commit:path`. */
  readonly sha256: string;
  /** The independently recomputed v2 tree identity of `commit`. */
  readonly tree_digest: string;
  /** The record's own execution commit `E` (an ancestor of `commit`). */
  readonly git_head: string;
  /** One entry per recorded failure; EMPTY when the run had none. */
  readonly exemptions: readonly FullRegressionExemption[];
}

export type FullRegressionResolution =
  | { readonly ok: true; readonly reference: FullRegressionReference }
  | { readonly ok: false; readonly reason: string };

const sha256Of = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function closedKeys(value: Record<string, unknown>, keys: readonly string[], label: string): string | undefined {
  const unknown = Object.keys(value).filter((key) => !keys.includes(key));
  if (unknown.length > 0) return `${label} carries key(s) outside the closed set ${keys.join(', ')}: ${unknown.join(', ')}`;
  const missing = keys.filter((key) => !Object.hasOwn(value, key));
  if (missing.length > 0) return `${label} misses required key(s) of the closed set ${keys.join(', ')}: ${missing.join(', ')}`;
  return undefined;
}

/** One repository-relative path (never absolute, never traversing). */
function isRunRelativePath(value: unknown): value is string {
  if (!isNonEmptyString(value) || path.isAbsolute(value)) return false;
  return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

// ---------------------------------------------------------------------------
// The bounded Git reads (E2E-109 ④)
// ---------------------------------------------------------------------------

function gitText(gitRoot: string, args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd: gitRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 1 << 28,
  }).trim();
}

function gitBuffer(gitRoot: string, args: readonly string[], input?: Buffer): Buffer {
  return execFileSync('git', args, {
    cwd: gitRoot,
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 1 << 30,
  }) as Buffer;
}

/** One `rev-parse --verify <commit>^{commit}` (at most one per commit). */
function resolveCommit(gitRoot: string, commit: string): string | undefined {
  try {
    const resolved = gitText(gitRoot, ['rev-parse', '--verify', `${commit}^{commit}`]);
    return COMMIT_RE.test(resolved) ? resolved : undefined;
  } catch {
    return undefined;
  }
}

/** The covered file set of one commit: one `ls-tree -r -z --name-only`. */
function coveredPaths(gitRoot: string, commit: string): string[] | undefined {
  try {
    const raw = gitBuffer(gitRoot, ['ls-tree', '-r', '-z', '--name-only', commit]);
    return raw
      .toString('utf8')
      .split('\0')
      .filter((relative) => relative !== '' && !EXCLUDED_PREFIXES.some((prefix) => relative.startsWith(prefix)))
      .sort((left, right) => Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8')));
  } catch {
    return undefined;
  }
}

/** ONE `cat-file --batch` covering every requested `<commit>:<path>`. */
function readCommitBlobs(gitRoot: string, commit: string, paths: readonly string[]): Map<string, Buffer> | undefined {
  const blobs = new Map<string, Buffer>();
  if (paths.length === 0) return blobs;
  let raw: Buffer;
  try {
    const input = Buffer.from(paths.map((relative) => `${commit}:${relative}\n`).join(''), 'utf8');
    raw = gitBuffer(gitRoot, ['cat-file', '--batch'], input);
  } catch {
    return undefined;
  }
  let offset = 0;
  for (const relative of paths) {
    const newline = raw.indexOf(0x0a, offset);
    if (newline === -1) return undefined;
    const header = raw.toString('utf8', offset, newline);
    const [objectId, type, sizeText] = header.split(' ');
    const size = Number.parseInt(sizeText ?? '', 10);
    if (!COMMIT_RE.test(objectId ?? '') || type !== 'blob' || !Number.isInteger(size) || size < 0) return undefined;
    const start = newline + 1;
    const end = start + size;
    if (end + 1 > raw.length) return undefined;
    blobs.set(relative, raw.subarray(start, end));
    offset = end + 1;
  }
  return blobs;
}

function feedEntry(hash: ReturnType<typeof createHash>, relative: string, bytes: Buffer): void {
  hash.update(sha256Of(bytes));
  hash.update('  ');
  hash.update(relative, 'utf8');
  hash.update('\n');
}

interface TreeIdentity {
  readonly tree_digest: string;
  readonly file_count: number;
  /** The SAME single batch's blob bytes, keyed by covered path. */
  readonly blobs: ReadonlyMap<string, Buffer>;
}

/**
 * The v2 tree identity of one commit, recomputed INDEPENDENTLY from the commit's
 * own `ls-tree` and one `cat-file --batch` — never from the recorded JSON.
 */
function treeIdentity(gitRoot: string, commit: string): TreeIdentity | undefined {
  const paths = coveredPaths(gitRoot, commit);
  if (paths === undefined) return undefined;
  const blobs = readCommitBlobs(gitRoot, commit, paths);
  if (blobs === undefined) return undefined;
  const hash = createHash('sha256');
  hash.update(TREE_DIGEST_HEADER);
  for (const relative of paths) {
    const bytes = blobs.get(relative);
    if (bytes === undefined) return undefined;
    feedEntry(hash, relative, bytes);
  }
  return { tree_digest: hash.digest('hex'), file_count: paths.length, blobs };
}

/** ONE `cat-file blob <commit>:<path>` (the record read at its exact address). */
function readBlob(gitRoot: string, commit: string, relative: string): Buffer | undefined {
  try {
    const bytes = gitBuffer(gitRoot, ['cat-file', 'blob', `${commit}:${relative}`]);
    return bytes.length === 0 ? undefined : bytes;
  } catch {
    return undefined;
  }
}

/** ONE `merge-base --is-ancestor <ancestor> <descendant>`. */
function isAncestor(gitRoot: string, ancestor: string, descendant: string): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], {
      cwd: gitRoot,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// The declaration and the recorded result (both closed)
// ---------------------------------------------------------------------------

interface DeclaredCommand {
  readonly command: readonly string[];
  readonly count_profile: string;
}

/**
 * ONE declared command group of the v2 declaration (`commands` = lane/quick,
 * `full_commands` = delivery boundary). The contract states BOTH groups are
 * ordered, non-empty and per-item declared (`command` + `count_profile`), so a
 * malformed `commands` group is as much a declaration defect as a malformed
 * `full_commands` one — even though only the full group is what this check runs
 * against.
 */
function parseDeclarationGroup(
  value: unknown,
  groupName: 'commands' | 'full_commands',
): { readonly ok: true; readonly items: readonly DeclaredCommand[] } | { readonly ok: false; readonly reason: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { ok: false, reason: `${FULL_REGRESSION_DECLARATION_PATH}.${groupName} must state at least one declared command` };
  }
  const items: DeclaredCommand[] = [];
  for (const [index, item] of value.entries()) {
    if (!isRecord(item)) return { ok: false, reason: `${groupName}[${index}] is not an object` };
    const itemClosure = closedKeys(item, DECLARATION_COMMAND_KEYS, `${groupName}[${index}]`);
    if (itemClosure !== undefined) return { ok: false, reason: itemClosure };
    const argv = item.command;
    if (!Array.isArray(argv) || argv.length === 0 || argv.some((part) => !isNonEmptyString(part))) {
      return { ok: false, reason: `${groupName}[${index}].command is not a non-empty argv array` };
    }
    const profile = item.count_profile;
    if (profile !== 'node-test-summary') {
      return { ok: false, reason: `${groupName}[${index}].count_profile ${JSON.stringify(profile)} is not the closed \`node-test-summary\` profile` };
    }
    items.push({ command: argv as string[], count_profile: profile });
  }
  return { ok: true, items };
}

function parseDeclaration(bytes: Buffer): { readonly ok: true; readonly full: readonly DeclaredCommand[] } | { readonly ok: false; readonly reason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { ok: false, reason: `${FULL_REGRESSION_DECLARATION_PATH} is not valid JSON` };
  }
  if (!isRecord(parsed)) return { ok: false, reason: `${FULL_REGRESSION_DECLARATION_PATH} does not contain one JSON object` };
  if (parsed.schema !== 'proofloop/verification-commands/v2') {
    return {
      ok: false,
      reason: `${FULL_REGRESSION_DECLARATION_PATH} is ${JSON.stringify(parsed.schema)}, which proves no full regression: only the closed \`proofloop/verification-commands/v2\` declaration states a full command group`,
    };
  }
  const closure = closedKeys(parsed, ['schema', 'commands', 'full_commands'], FULL_REGRESSION_DECLARATION_PATH);
  if (closure !== undefined) return { ok: false, reason: closure };
  // BOTH declared groups are part of the closed declaration: a `commands` group
  // that is missing, empty or malformed is a declaration defect, never ignored.
  const quick = parseDeclarationGroup(parsed.commands, 'commands');
  if (!quick.ok) return { ok: false, reason: quick.reason };
  const full = parseDeclarationGroup(parsed.full_commands, 'full_commands');
  if (!full.ok) return { ok: false, reason: full.reason };
  return { ok: true, full: full.items };
}

interface RecordedCommand {
  readonly command: readonly string[];
  readonly count_profile: string;
  readonly exit_code: number;
  readonly counts: Readonly<Record<string, number>>;
}

interface RecordedFullRegression {
  readonly tree_digest: string;
  readonly git_head: string;
  readonly delivery_cycle_id: string;
  readonly file_count: number;
  readonly commands: readonly RecordedCommand[];
  readonly failures: readonly FullRegressionFailure[];
}

function parseCounts(value: unknown, label: string): { readonly ok: true; readonly counts: Readonly<Record<string, number>> } | { readonly ok: false; readonly reason: string } {
  if (!isRecord(value)) return { ok: false, reason: `${label} is not an object` };
  const closure = closedKeys(value, COUNT_KEYS, label);
  if (closure !== undefined) return { ok: false, reason: closure };
  const counts: Record<string, number> = {};
  for (const key of COUNT_KEYS) {
    const item = value[key];
    if (!Number.isInteger(item) || (item as number) < 0) return { ok: false, reason: `${label}.${key} is not a non-negative integer` };
    counts[key] = item as number;
  }
  return { ok: true, counts };
}

function parseRecord(bytes: Buffer, relative: string, cycle: string): { readonly ok: true; readonly record: RecordedFullRegression } | { readonly ok: false; readonly reason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { ok: false, reason: `${relative} is not valid JSON` };
  }
  if (!isRecord(parsed)) return { ok: false, reason: `${relative} does not contain one JSON object` };
  const closure = closedKeys(parsed, FULL_ARTIFACT_KEYS, relative);
  if (closure !== undefined) return { ok: false, reason: closure };
  if (parsed.schema !== FULL_REGRESSION_SCHEMA) {
    return { ok: false, reason: `${relative} carries schema ${JSON.stringify(parsed.schema)}; the closed record schema is ${FULL_REGRESSION_SCHEMA}` };
  }
  if (parsed.formula_version !== FULL_REGRESSION_FORMULA_VERSION) {
    return { ok: false, reason: `${relative} carries formula_version ${JSON.stringify(parsed.formula_version)}; only the recomputable ${FULL_REGRESSION_FORMULA_VERSION} formula is a full regression record` };
  }
  if (!isNonEmptyString(parsed.tree_digest) || !SHA256_RE.test(parsed.tree_digest)) {
    return { ok: false, reason: `${relative}.tree_digest is not a lowercase sha256` };
  }
  if (!isNonEmptyString(parsed.git_head) || !COMMIT_RE.test(parsed.git_head)) {
    return { ok: false, reason: `${relative}.git_head is not a commit object id` };
  }
  if (parsed.delivery_cycle_id !== cycle) {
    return { ok: false, reason: `${relative} belongs to delivery cycle ${JSON.stringify(parsed.delivery_cycle_id)}, not this publish's cycle ${JSON.stringify(cycle)}` };
  }
  if (!isRecord(parsed.coverage)) return { ok: false, reason: `${relative}.coverage is not an object` };
  const coverageClosure = closedKeys(parsed.coverage, COVERAGE_KEYS, `${relative}.coverage`);
  if (coverageClosure !== undefined) return { ok: false, reason: coverageClosure };
  if (parsed.coverage.file_set !== COVERAGE_FILE_SET) {
    return { ok: false, reason: `${relative}.coverage.file_set ${JSON.stringify(parsed.coverage.file_set)} is not ${COVERAGE_FILE_SET}` };
  }
  const excluded = parsed.coverage.excluded_prefixes;
  if (!Array.isArray(excluded) || excluded.length !== EXCLUDED_PREFIXES.length || excluded.some((prefix, index) => prefix !== EXCLUDED_PREFIXES[index])) {
    return { ok: false, reason: `${relative}.coverage.excluded_prefixes ${JSON.stringify(excluded)} is not the closed ${JSON.stringify(EXCLUDED_PREFIXES)}` };
  }
  if (!Number.isInteger(parsed.coverage.file_count) || (parsed.coverage.file_count as number) < 0) {
    return { ok: false, reason: `${relative}.coverage.file_count is not a non-negative integer` };
  }
  if (!Array.isArray(parsed.commands) || parsed.commands.length === 0) {
    return { ok: false, reason: `${relative}.commands must record at least one command item` };
  }
  const commands: RecordedCommand[] = [];
  for (const [index, item] of parsed.commands.entries()) {
    if (!isRecord(item)) return { ok: false, reason: `${relative}.commands[${index}] is not an object` };
    const itemClosure = closedKeys(item, COMMAND_KEYS, `${relative}.commands[${index}]`);
    if (itemClosure !== undefined) return { ok: false, reason: itemClosure };
    const argv = item.command;
    if (!Array.isArray(argv) || argv.length === 0 || argv.some((part) => !isNonEmptyString(part))) {
      return { ok: false, reason: `${relative}.commands[${index}].command is not a non-empty argv array` };
    }
    if (!Number.isInteger(item.exit_code) || (item.exit_code as number) < 0) {
      return { ok: false, reason: `${relative}.commands[${index}].exit_code is not a non-negative integer` };
    }
    const counts = parseCounts(item.counts, `${relative}.commands[${index}].counts`);
    if (!counts.ok) return counts;
    commands.push({
      command: argv as string[],
      count_profile: String(item.count_profile),
      exit_code: item.exit_code as number,
      counts: counts.counts,
    });
  }
  if (!Array.isArray(parsed.failures)) {
    return { ok: false, reason: `${relative}.failures is not an array of failure identities (empty when the run had none)` };
  }
  const failures: FullRegressionFailure[] = [];
  const seen = new Set<string>();
  for (const [index, item] of parsed.failures.entries()) {
    const at = `${relative}.failures[${index}]`;
    if (!isRecord(item)) return { ok: false, reason: `${at} is not an object` };
    const itemClosure = closedKeys(item, FAILURE_KEYS, at);
    if (itemClosure !== undefined) return { ok: false, reason: itemClosure };
    const commandIndex = item.command_index;
    if (!Number.isInteger(commandIndex) || (commandIndex as number) < 0 || (commandIndex as number) >= commands.length) {
      return { ok: false, reason: `${at}.command_index is not one of the recorded command items` };
    }
    if (!isRunRelativePath(item.path)) return { ok: false, reason: `${at}.path is not a repository-relative test path` };
    if (!isNonEmptyString(item.name)) return { ok: false, reason: `${at}.name is not a complete case identity` };
    if (!FAILURE_KINDS.includes(String(item.kind))) {
      return { ok: false, reason: `${at}.kind ${JSON.stringify(item.kind)} is not one of ${FAILURE_KINDS.join(', ')}` };
    }
    const identity = `${commandIndex}\u0000${item.path}\u0000${item.name}`;
    if (seen.has(identity)) return { ok: false, reason: `${at} repeats the identity ${item.path} @ ${item.name} of item ${commandIndex}` };
    seen.add(identity);
    failures.push({
      command_index: commandIndex as number,
      path: item.path,
      name: item.name,
      kind: item.kind as 'test' | 'suite',
    });
  }
  return {
    ok: true,
    record: {
      tree_digest: parsed.tree_digest,
      git_head: parsed.git_head,
      delivery_cycle_id: parsed.delivery_cycle_id as string,
      file_count: parsed.coverage.file_count as number,
      commands,
      failures,
    },
  };
}

// ---------------------------------------------------------------------------
// The trusted per-item disposition (E2E-109 ④ "豁免")
// ---------------------------------------------------------------------------

/** The exact per-item question/answer token of one recorded failure. */
export function fullRegressionExemptionToken(input: {
  readonly delivery_cycle_id: string;
  readonly tree_digest: string;
  readonly result_sha256: string;
  readonly failure: FullRegressionFailure;
}): string {
  return `FULL-REGRESSION EXEMPTION v1 ${JSON.stringify({
    delivery_cycle_id: input.delivery_cycle_id,
    tree_digest: input.tree_digest,
    result_sha256: input.result_sha256,
    command_index: input.failure.command_index,
    path: input.failure.path,
    name: input.failure.name,
    kind: input.failure.kind,
  })}`;
}

function messageOf(entry: Record<string, unknown>): Record<string, unknown> | undefined {
  const message = entry.message;
  return isRecord(message) ? message : entry;
}

function roleOf(entry: Record<string, unknown>): string | undefined {
  const message = messageOf(entry);
  const role = message?.role;
  return typeof role === 'string' ? role : undefined;
}

function textOf(entry: Record<string, unknown>): string | undefined {
  const message = messageOf(entry);
  if (message === undefined) return undefined;
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

/**
 * Resolve the user's OWN per-item answer for one recorded failure from the
 * active branch of the ONE trusted Host session original. The question entry
 * must precede the answer entry and carry the SAME exact token; a relayed Link
 * delivery, a generic approval, an agent summary or another cycle/tree/result's
 * answer never matches.
 */
function resolveExemption(
  branch: readonly Record<string, unknown>[],
  token: string,
): { readonly request_entry_id: string; readonly answer_entry_id: string; readonly answer_sha256: string } | undefined {
  let requestEntryId: string | undefined;
  let requestIndex = -1;
  for (let index = 0; index < branch.length; index += 1) {
    const entry = branch[index];
    if (roleOf(entry) !== 'assistant') continue;
    const text = textOf(entry);
    if (text === undefined || !text.includes(token)) continue;
    if (isNonEmptyString(entry.id)) {
      requestEntryId = entry.id;
      requestIndex = index;
    }
  }
  if (requestEntryId === undefined) return undefined;
  let answer: { request_entry_id: string; answer_entry_id: string; answer_sha256: string } | undefined;
  for (let index = requestIndex + 1; index < branch.length; index += 1) {
    const entry = branch[index];
    if (roleOf(entry) !== 'user') continue;
    const text = textOf(entry);
    if (text === undefined || text.trim().length === 0) continue;
    // A relayed Herdr Link delivery is never the user's own answer.
    if (text.includes('[herdr-link/1]')) continue;
    if (!text.includes(token)) continue;
    if (!isNonEmptyString(entry.id)) return undefined;
    answer = {
      request_entry_id: requestEntryId,
      answer_entry_id: entry.id,
      answer_sha256: sha256Of(Buffer.from(text, 'utf8')),
    };
  }
  return answer;
}

function exemptionsFor(
  branch: readonly Record<string, unknown>[] | undefined,
  input: {
    readonly delivery_cycle_id: string;
    readonly tree_digest: string;
    readonly result_sha256: string;
  },
  failures: readonly FullRegressionFailure[],
): { readonly exemptions: readonly FullRegressionExemption[]; readonly unresolved: readonly FullRegressionFailure[] } {
  const exemptions: FullRegressionExemption[] = [];
  const unresolved: FullRegressionFailure[] = [];
  for (const failure of failures) {
    const token = fullRegressionExemptionToken({ ...input, failure });
    const resolved = branch === undefined ? undefined : resolveExemption(branch, token);
    if (resolved === undefined) {
      unresolved.push(failure);
      continue;
    }
    exemptions.push({
      command_index: failure.command_index,
      path: failure.path,
      name: failure.name,
      kind: failure.kind,
      tree_digest: input.tree_digest,
      result_sha256: input.result_sha256,
      request_entry_id: resolved.request_entry_id,
      answer_entry_id: resolved.answer_entry_id,
      answer_sha256: resolved.answer_sha256,
    });
  }
  return { exemptions, unresolved };
}

// ---------------------------------------------------------------------------
// The single publish-side judgment
// ---------------------------------------------------------------------------

/**
 * Judge the ONE complete full-regression record of this publish's cycle at the
 * locked commit, and derive the single `full_regression` Evidence fact `ref`.
 *
 * Order of the bounded reads (a failed precondition never reads further):
 *   H → covered set + batch (declaration + every covered path) → the record at
 *   the exact address → (when E ≠ H) E → ancestor check → per-item disposition
 *   (only when the record reports failures and a trusted Host session exists).
 */
export function resolveFullRegressionReference(input: {
  readonly gitRoot: string;
  /** The publish's locked commit `H` (never the live HEAD of a later call). */
  readonly head: string;
  readonly deliveryCycleId: string;
  readonly hostSession?: { readonly file: string; readonly sessionId?: string };
}): FullRegressionResolution {
  const { gitRoot, head, deliveryCycleId } = input;
  const refused = (reason: string): FullRegressionResolution => ({
    ok: false,
    reason: `no complete full-regression record supports this PROJECT_READY publish (typed no-write, zero Git/MES write, no map-archive): ${reason}`,
  });

  if (!isRunRelativePath(deliveryCycleId)) return refused(`delivery cycle ${JSON.stringify(deliveryCycleId)} is not a single path segment`);
  const resolvedHead = resolveCommit(gitRoot, head);
  if (resolvedHead === undefined) return refused(`the locked commit ${JSON.stringify(head)} is not resolvable`);
  const headIdentity = treeIdentity(gitRoot, resolvedHead);
  if (headIdentity === undefined) return refused(`the v2 tree identity of the locked commit ${JSON.stringify(resolvedHead)} cannot be recomputed from its own Git objects`);

  const declarationBytes = headIdentity.blobs.get(FULL_REGRESSION_DECLARATION_PATH);
  if (declarationBytes === undefined) {
    return refused(`the locked commit ${JSON.stringify(resolvedHead)} carries no ${FULL_REGRESSION_DECLARATION_PATH}: the command closure of the full run cannot be established`);
  }
  const declaration = parseDeclaration(declarationBytes);
  if (!declaration.ok) return refused(declaration.reason);

  const relative = `${FULL_REGRESSION_DIR}/${deliveryCycleId}/${headIdentity.tree_digest}.json`;
  const recordBytes = readBlob(gitRoot, resolvedHead, relative);
  if (recordBytes === undefined) {
    return refused(`the exact address ${JSON.stringify(relative)} carries no record at ${JSON.stringify(resolvedHead)} — a missing record is refused at its exact address, never skipped because the caller supplied no reference`);
  }
  const recordSha = sha256Of(recordBytes);
  const parsedRecord = parseRecord(recordBytes, relative, deliveryCycleId);
  if (!parsedRecord.ok) return refused(parsedRecord.reason);
  const record = parsedRecord.record;
  if (record.tree_digest !== headIdentity.tree_digest) {
    return refused(`${relative} claims tree_digest ${JSON.stringify(record.tree_digest)} but ${JSON.stringify(resolvedHead)} is ${JSON.stringify(headIdentity.tree_digest)}`);
  }
  if (record.file_count !== headIdentity.file_count) {
    return refused(`${relative} declares ${record.file_count} covered file(s) but ${JSON.stringify(resolvedHead)} carries ${headIdentity.file_count}`);
  }
  if (record.commands.length !== declaration.full.length) {
    return refused(`${relative} records ${record.commands.length} command item(s) but ${FULL_REGRESSION_DECLARATION_PATH} declares ${declaration.full.length} full command(s)`);
  }
  for (const [index, item] of record.commands.entries()) {
    const declared = declaration.full[index];
    if (JSON.stringify(item.command) !== JSON.stringify(declared.command)) {
      return refused(`${relative}.commands[${index}].command ${JSON.stringify(item.command)} is not the declared full argv ${JSON.stringify(declared.command)}`);
    }
    if (item.count_profile !== declared.count_profile) {
      return refused(`${relative}.commands[${index}].count_profile ${JSON.stringify(item.count_profile)} is not the declared ${JSON.stringify(declared.count_profile)}`);
    }
  }
  for (const [index, item] of record.commands.entries()) {
    const failures = record.failures.filter((failure) => failure.command_index === index);
    const expected = item.counts.failed + item.counts.cancelled;
    const reported = failures.filter((failure) => failure.kind === 'test').length;
    if (reported !== expected) {
      return refused(`${relative}.commands[${index}] records ${reported} failing case identity(ies) but its own counts say failed ${item.counts.failed} + cancelled ${item.counts.cancelled}`);
    }
    const explained = expected + (failures.length - reported);
    if (item.exit_code === 0 && explained > 0) {
      return refused(`${relative}.commands[${index}] records exit 0 while ${explained} failure identity(ies) are recorded`);
    }
    if (item.exit_code !== 0 && explained === 0) {
      return refused(`${relative}.commands[${index}] records exit ${item.exit_code} without any failure identity`);
    }
  }
  if (!SHA1_RE.test(record.git_head) && !COMMIT_RE.test(record.git_head)) {
    return refused(`${relative}.git_head is not a commit object id`);
  }

  // The execution commit `E` the record names must be on THIS history and its
  // independently recomputed tree must be the recorded (and the locked) one.
  if (record.git_head !== resolvedHead) {
    const resolvedExec = resolveCommit(gitRoot, record.git_head);
    if (resolvedExec === undefined) return refused(`the recorded execution commit ${JSON.stringify(record.git_head)} is not resolvable`);
    if (!isAncestor(gitRoot, resolvedExec, resolvedHead)) {
      return refused(`the recorded execution commit ${JSON.stringify(resolvedExec)} is not an ancestor of the locked commit ${JSON.stringify(resolvedHead)}: a result of another history never describes this tree`);
    }
    const execIdentity = treeIdentity(gitRoot, resolvedExec);
    if (execIdentity === undefined) return refused(`the v2 tree identity of the recorded execution commit ${JSON.stringify(resolvedExec)} cannot be recomputed`);
    if (execIdentity.tree_digest !== record.tree_digest) {
      return refused(`the recorded execution commit ${JSON.stringify(resolvedExec)} is ${JSON.stringify(execIdentity.tree_digest)}, not the recorded ${JSON.stringify(record.tree_digest)}`);
    }
    const execDeclaration = execIdentity.blobs.get(FULL_REGRESSION_DECLARATION_PATH);
    if (execDeclaration === undefined || !execDeclaration.equals(declarationBytes)) {
      return refused(`the recorded execution commit ${JSON.stringify(resolvedExec)} declares different commands than the locked commit — the executed closure does not describe this tree`);
    }
  }

  // Per-item disposition: ONE bounded trusted-session read, only when the run
  // reported failures (a green run needs no session input at all).
  let branch: readonly Record<string, unknown>[] | undefined;
  if (record.failures.length > 0 && input.hostSession !== undefined) {
    const env: SourceIntakeEnv = {
      [SOURCE_INTAKE_PARENT_SESSION_FILE_ENV]: input.hostSession.file,
      ...(input.hostSession.sessionId === undefined
        ? {}
        : { [SOURCE_INTAKE_PARENT_SESSION_ID_ENV]: input.hostSession.sessionId }),
    };
    const source = readParentSessionSource(gitRoot, env);
    if (source.ok) branch = source.value.branch;
  }
  const disposition = exemptionsFor(
    branch,
    { delivery_cycle_id: deliveryCycleId, tree_digest: record.tree_digest, result_sha256: recordSha },
    record.failures,
  );
  if (disposition.unresolved.length > 0) {
    const named = disposition.unresolved
      .map((failure) => `item ${failure.command_index} ${failure.path} @ ${JSON.stringify(failure.name)} (${failure.kind})`)
      .join('; ');
    return refused(
      `${relative} reports ${record.failures.length} unhandled failure(s) and ${disposition.unresolved.length} of them carry no trustworthy per-item disposition from the user who owns this round: ${named} — only the exact per-failure answer of the trusted original session for THIS cycle, tree (${record.tree_digest}) and result (sha256 ${recordSha}) dispenses an item, and a fabricated / generalised / relayed / hand-filled / other-cycle / other-tree / other-result answer never does`,
    );
  }

  return {
    ok: true,
    reference: {
      delivery_cycle_id: deliveryCycleId,
      commit: resolvedHead,
      path: relative,
      sha256: recordSha,
      tree_digest: record.tree_digest,
      git_head: record.git_head,
      exemptions: disposition.exemptions,
    },
  };
}

/** The closed serialization of the ONE derived `full_regression` fact `ref`. */
export function serializeFullRegressionReference(reference: FullRegressionReference): string {
  const body = {
    delivery_cycle_id: reference.delivery_cycle_id,
    commit: reference.commit,
    path: reference.path,
    sha256: reference.sha256,
    tree_digest: reference.tree_digest,
    git_head: reference.git_head,
    exemptions: reference.exemptions.map((item) => ({
      command_index: item.command_index,
      path: item.path,
      name: item.name,
      kind: item.kind,
      tree_digest: item.tree_digest,
      result_sha256: item.result_sha256,
      request_entry_id: item.request_entry_id,
      answer_entry_id: item.answer_entry_id,
      answer_sha256: item.answer_sha256,
    })),
  };
  return `${FULL_REGRESSION_REF_PREFIX}${JSON.stringify(body)}`;
}

/** The closed parse of the ONE derived `full_regression` fact `ref`. */
export function parseFullRegressionReference(ref: string): FullRegressionReference | undefined {
  if (!ref.startsWith(FULL_REGRESSION_REF_PREFIX)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(ref.slice(FULL_REGRESSION_REF_PREFIX.length));
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const closure = closedKeys(
    parsed,
    ['delivery_cycle_id', 'commit', 'path', 'sha256', 'tree_digest', 'git_head', 'exemptions'],
    'full_regression reference',
  );
  if (closure !== undefined) return undefined;
  if (!isRunRelativePath(parsed.delivery_cycle_id)) return undefined;
  if (!isNonEmptyString(parsed.commit) || !COMMIT_RE.test(parsed.commit)) return undefined;
  if (!isNonEmptyString(parsed.path) || !isRunRelativePath(parsed.path)) return undefined;
  if (!isNonEmptyString(parsed.sha256) || !SHA256_RE.test(parsed.sha256)) return undefined;
  if (!isNonEmptyString(parsed.tree_digest) || !SHA256_RE.test(parsed.tree_digest)) return undefined;
  if (!isNonEmptyString(parsed.git_head) || !COMMIT_RE.test(parsed.git_head)) return undefined;
  if (parsed.path !== `${FULL_REGRESSION_DIR}/${parsed.delivery_cycle_id}/${parsed.tree_digest}.json`) return undefined;
  if (!Array.isArray(parsed.exemptions)) return undefined;
  const exemptions: FullRegressionExemption[] = [];
  const seen = new Set<string>();
  for (const item of parsed.exemptions) {
    if (!isRecord(item)) return undefined;
    const itemClosure = closedKeys(
      item,
      ['command_index', 'path', 'name', 'kind', 'tree_digest', 'result_sha256', 'request_entry_id', 'answer_entry_id', 'answer_sha256'],
      'full_regression exemption',
    );
    if (itemClosure !== undefined) return undefined;
    if (!Number.isInteger(item.command_index) || (item.command_index as number) < 0) return undefined;
    if (!isRunRelativePath(item.path)) return undefined;
    if (!isNonEmptyString(item.name)) return undefined;
    if (!FAILURE_KINDS.includes(String(item.kind))) return undefined;
    if (item.tree_digest !== parsed.tree_digest) return undefined;
    if (item.result_sha256 !== parsed.sha256) return undefined;
    if (!isNonEmptyString(item.request_entry_id)) return undefined;
    if (!isNonEmptyString(item.answer_entry_id)) return undefined;
    if (!isNonEmptyString(item.answer_sha256) || !SHA256_RE.test(item.answer_sha256)) return undefined;
    const identity = `${item.command_index}\u0000${item.path}\u0000${item.name}`;
    if (seen.has(identity)) return undefined;
    seen.add(identity);
    exemptions.push({
      command_index: item.command_index as number,
      path: item.path,
      name: item.name,
      kind: item.kind as 'test' | 'suite',
      tree_digest: item.tree_digest as string,
      result_sha256: item.result_sha256 as string,
      request_entry_id: item.request_entry_id,
      answer_entry_id: item.answer_entry_id,
      answer_sha256: item.answer_sha256,
    });
  }
  return {
    delivery_cycle_id: parsed.delivery_cycle_id,
    commit: parsed.commit,
    path: parsed.path,
    sha256: parsed.sha256,
    tree_digest: parsed.tree_digest,
    git_head: parsed.git_head,
    exemptions,
  };
}