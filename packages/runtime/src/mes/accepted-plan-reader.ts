/**
 * @proofloop/runtime — bounded accepted-Plan execution-graph reader
 * (ADR-026 / E2E-33 / STATIC-41, tech-spec/contracts.md §2.1.3 / §2.2.2,
 * architecture #/entities/planning-acceptance-succession).
 *
 * R2-B lane-start machinery: the Runtime must NOT ask Brain to supply the
 * accepted-Plan task/dependency graph, a graph digest, or parse Plan Markdown.
 * Instead this module owns the ONE bounded reader that resolves the durable
 * accepted-Plan identity and reconstructs the execution-graph capability in
 * the SAME Node process as the materializer/transaction, so the module-private
 * WeakSet brand of `buildAcceptedPlanTaskGraph` stays valid.
 *
 * Contract (G6):
 *
 *   - the ENTRY is the durable `PLAN_ACCEPTANCE.plan_binding.accepted_plan_ref`
 *     resolved from current MES state — never a hard-coded `plan.md` /
 *     `thin-plan.md` filename;
 *   - the text is the EXACT accepted Plan blob at the accepted generation's
 *     canonical Git basis (`git show <git_basis.head>:<accepted_plan_ref>`),
 *     never the current worktree file when that Git basis differs;
 *   - SHA-256 over those exact blob bytes must equal the durable
 *     `plan_binding.plan_digest` (exact equality, fail closed, no recompute
 *     substitution);
 *   - EXACTLY ONE supported execution-graph grammar must match:
 *       1. framework `delivery/stages/Sxx/plan.md` — Markdown containing ONE
 *          canonical fenced-YAML execution graph
 *          (`stage/slices/tasks/dependencies`, supported optional
 *          `blocked_by`); or
 *       2. product legacy `delivery/stages/Sxx/thin-plan.md` — Markdown
 *          Slice/Task headings plus task-level `depends_on` fields.
 *     Both-match, neither-match, duplicate graph blocks, malformed
 *     task/dependency identity, dangling dependencies, non-dependency
 *     `blocked_by` and an execution-semantic field the selected grammar does
 *     not understand are all typed no-write errors;
 *   - normalization keeps ONLY Stage/Slice/Task identity, task order,
 *     dependencies and supported optional `blocked_by`, then delegates to
 *     `buildAcceptedPlanTaskGraph` (the single producer) which performs the
 *     canonical-id / duplicate / cycle / dangling-edge / blocked_by⊆dependencies
 *     closure and mints the opaque branded capability.
 *
 * This module performs NO route / next-action / reasoning decisions and reads
 * Git only through the existing read-only `git show` pattern used by other
 * Runtime seams.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { buildAcceptedPlanTaskGraph, isAcceptedPlanTaskGraph, type AcceptedPlanTaskGraph, type PlanTaskObligationState } from '../execute/plan-task-graph';
import { materializeFail } from './materialization-error';
import { isCanonicalRootRelativeRef } from './binding';
import { MES_SLICE_ID_RE, MES_TASK_ID_RE } from './types';

const GIT_MAX_BLOB_BYTES = 8 * 1024 * 1024;

/**
 * Provenance recorded by THIS bounded reader after it has read the EXACT
 * accepted Plan blob at the accepted generation's Git basis and verified
 * `SHA-256(blob bytes) == plan_digest`.
 *
 * The registry and the sealer are MODULE-PRIVATE: no other module can mint
 * reader provenance, and the public index re-exports neither. Only
 * `readAcceptedPlanExecutionGraph` (the actual accepted-reader seam) can seal a
 * capability. This is deliberately NOT part of the frozen graph shapes: the
 * public `buildAcceptedPlanTaskGraph` surface mints a pure task/dependency graph
 * and never proves the exact accepted Plan blob (contracts.md §4.1.1 / §4.3 /
 * §5.1, FM C3).
 */
interface AcceptedPlanReaderProvenance {
  readonly accepted_plan_ref: string;
  readonly accepted_plan_digest: string;
  /** Exact accepted-generation Git basis head the blob was read from. */
  readonly git_basis_head: string;
}

const readerGraphProvenance = new WeakMap<object, AcceptedPlanReaderProvenance>();

function sealAcceptedPlanReaderGraph(
  graph: AcceptedPlanTaskGraph,
  provenance: AcceptedPlanReaderProvenance,
): AcceptedPlanTaskGraph {
  if (!isAcceptedPlanTaskGraph(graph)) {
    materializeFail('invalid-derived-fact', 'accepted-Plan reader provenance can only be sealed on a builder-minted graph — no-write');
  }
  if (
    provenance.accepted_plan_ref !== graph.accepted_plan_ref ||
    provenance.accepted_plan_digest !== graph.accepted_plan_digest ||
    !/^[0-9a-f]{40}$/.test(provenance.git_basis_head)
  ) {
    materializeFail('invalid-derived-fact', 'accepted-Plan reader provenance does not match the sealed graph ref / digest / Git basis — no-write');
  }
  readerGraphProvenance.set(graph, Object.freeze({
    accepted_plan_ref: provenance.accepted_plan_ref,
    accepted_plan_digest: provenance.accepted_plan_digest,
    git_basis_head: provenance.git_basis_head,
  }));
  return graph;
}

/**
 * Whether a value is a graph the bounded reader minted from the EXACT accepted
 * Plan blob (reader provenance). Exported for the Execute-to-Review readiness
 * seam; the SEALER stays module-private, so no other module — and no public
 * builder graph — can manufacture this provenance.
 */
export function hasAcceptedPlanReaderProvenance(value: unknown): boolean {
  return typeof value === 'object' && value !== null && readerGraphProvenance.has(value);
}

/** Parseable execution-graph facts normalized from one accepted Plan blob. */
interface ExecGraphSlice {
  readonly slice: string;
  readonly tasks: readonly ExecGraphTask[];
}
interface ExecGraphTask {
  readonly task: string;
  readonly dependencies: readonly string[];
  readonly blocked_by?: readonly string[];
  readonly obligation_state: PlanTaskObligationState;
  readonly verification_refs: readonly string[];
}

/** The closed per-marker vocabulary is what the reader understands; see module doc. */
const EXECUTION_SEMANTIC_KEY_RE = /depend|block|order|parallel|sequen|successor|edge|graph|run/i;

/** Closed Task-level obligation state set (contracts.md §4.1 / §4.1.1). */
const PLAN_TASK_OBLIGATION_STATES: readonly PlanTaskObligationState[] = ['IMPLEMENTATION_MISSING', 'EXISTING_SEAM'];

/**
 * Close one Task-level obligation_state value: present values must be exactly one
 * of the two supported states; absent defaults to IMPLEMENTATION_MISSING.
 */
function validateObligationState(value: string, acceptedPlanRef: string): PlanTaskObligationState {
  if ((PLAN_TASK_OBLIGATION_STATES as readonly string[]).includes(value)) {
    return value as PlanTaskObligationState;
  }
  materializeFail(
    'invalid-derived-fact',
    `accepted Plan obligation_state ${JSON.stringify(value)} is not the closed IMPLEMENTATION_MISSING | EXISTING_SEAM value (${acceptedPlanRef}) — no-write`
  );
}

/**
 * Every retained seam ref must be a canonical root-bound ref (contracts.md
 * §4.1.1): root-relative path + optional section, never absolute / `..` / empty.
 */
function validateVerificationRefs(refs: readonly string[], acceptedPlanRef: string): void {
  for (const ref of refs) {
    if (!isCanonicalRootRelativeRef(ref)) {
      materializeFail(
        'invalid-derived-fact',
        `accepted Plan verification_refs entry ${JSON.stringify(ref)} is not a canonical root-bound ref (${acceptedPlanRef}) — no-write`
      );
    }
  }
}

/**
 * Strip ONE surrounding Markdown code-span pair (`` `X` `` → `X`) and trim. The
 * retained legacy grammar quotes a closed enum value (`- `obligation_state`：`EXISTING_SEAM``)
 * and seam refs as inline code; the machine value is the span content, never the
 * backticks (contracts.md §4.1.1). An unquoted value is returned trimmed as-is.
 */
function stripCodeSpan(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('`') && trimmed.endsWith('`')) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Collect the machine seam refs of ONE retained-legacy `verification_refs` block
 * item (contracts.md §4.1.1). A block entry carries its root-bound seam ref(s)
 * as Markdown code spans and its human-readable expected-result annotation as
 * parenthesised prose; only code spans OUTSIDE the parenthetical annotation are
 * seam refs, so an oracle / prose code span quoted inside the annotation is
 * never misread as a seam. A supplementary labelled entry
 * (`相关回归（只跑不写）：`a`、`b``) contributes every root-bound span it lists,
 * so a real supplemental seam is never silently dropped.
 */
function extractLegacyVerificationItemRefs(item: string, acceptedPlanRef: string): string[] {
  const refs: string[] = [];
  let parenDepth = 0;
  let cursor = 0;
  while (cursor < item.length) {
    const ch = item[cursor];
    if (ch === '（' || ch === '(') {
      parenDepth += 1;
      cursor += 1;
      continue;
    }
    if (ch === '）' || ch === ')') {
      if (parenDepth > 0) parenDepth -= 1;
      cursor += 1;
      continue;
    }
    if (ch === '`' && parenDepth === 0) {
      const end = item.indexOf('`', cursor + 1);
      if (end === -1) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan legacy verification_refs item carries an unterminated Markdown code span (${acceptedPlanRef}) — no-write`,
        );
      }
      refs.push(item.slice(cursor + 1, end).trim());
      cursor = end + 1;
      continue;
    }
    cursor += 1;
  }
  return refs;
}

/**
 * Close one parsed Task: unknown obligation state / non-root-bound refs / a
 * seamless EXISTING_SEAM are all typed no-write (never silently downgraded).
 */
function finalizeTask(
  task: { task: string; dependencies: string[]; blocked_by?: string[]; obligation_state?: string; verification_refs?: string[] },
  acceptedPlanRef: string,
): ExecGraphTask {
  const obligationState =
    task.obligation_state === undefined
      ? 'IMPLEMENTATION_MISSING'
      : validateObligationState(task.obligation_state, acceptedPlanRef);
  const refs = task.verification_refs ?? [];
  validateVerificationRefs(refs, acceptedPlanRef);
  if (obligationState === 'EXISTING_SEAM' && refs.length === 0) {
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan EXISTING_SEAM task ${JSON.stringify(task.task)} carries no machine-verifiable verification_refs seam (${acceptedPlanRef}) — no-write`
    );
  }
  return {
    task: task.task,
    dependencies: task.dependencies,
    ...(task.blocked_by !== undefined ? { blocked_by: task.blocked_by } : {}),
    obligation_state: obligationState,
    verification_refs: refs,
  };
}

/**
 * One legacy Markdown structural-heading classification shared by grammar
 * detection AND the legacy parser — the SAME judgement, no detector/parser
 * drift (R2-B / G6 remediation).
 *
 *   - structural Slice: `### Slice <canonical MES_SLICE_ID_RE id>`
 *   - structural Task : `#### <canonical MES_TASK_ID_RE id>`
 *   - malformed structural-looking: heading carries an id-shaped token that
 *     starts like a canonical structural id (`S<digits>…`, case-insensitive)
 *     but is NOT canonical → typed no-write (never silently prose)
 *   - ordinary heading: `#`/`##`/`###`/`####`/`#####`/`######` lines carry their
 *     heading level for the Markdown hierarchy scope transition (1–3 exit Task+Slice,
 *     4 exits Task keeps Slice, 5–6 keep both); `### Slice <non-canonical-non-S-d>…`
 *     and `#### <non-canonical-non-S-d>…` are ordinary headings of that level,
 *     never structural and never prose-without-level
 *   - prose: any non-heading line (bullets, paragraphs) is ordinary explanatory
 *     Markdown; interpreted only inside an owning structural scope
 */
type LegacyHeadingKind =
  | { readonly kind: 'slice'; readonly id: string }
  | { readonly kind: 'task'; readonly id: string }
  | { readonly kind: 'malformed-slice'; readonly id: string }
  | { readonly kind: 'malformed-task'; readonly id: string }
  | { readonly kind: 'heading'; readonly level: 1 | 2 | 3 | 4 | 5 | 6 }
  | { readonly kind: 'prose' };

/** A token that begins like a canonical structural id (`S<digits>…`, case-insensitive). */
const STRUCTURAL_LOOKING_RE = /^S\d/i;

function classifyLegacyHeading(line: string): LegacyHeadingKind {
  // Structural Slice namespace first: a heading that declares a canonical
  // structural identity is structural; a structural-looking-but-malformed
  // identity is typed no-write, never demoted to an ordinary heading level.
  const slice = /^###\s+Slice\s+(\S+)/.exec(line);
  if (slice !== null) {
    const id = slice[1];
    if (MES_SLICE_ID_RE.test(id)) return { kind: 'slice', id };
    if (STRUCTURAL_LOOKING_RE.test(id)) return { kind: 'malformed-slice', id };
    // `### Slice …` whose declared id is neither canonical nor structural-looking
    // is an ordinary level-3 Markdown heading (hierarchy transition, not prose).
    return { kind: 'heading', level: 3 };
  }
  // Structural Task namespace (same ordering).
  const task = /^####\s+(\S+)/.exec(line);
  if (task !== null) {
    const id = task[1];
    if (MES_TASK_ID_RE.test(id)) return { kind: 'task', id };
    if (STRUCTURAL_LOOKING_RE.test(id)) return { kind: 'malformed-task', id };
    // `#### …` whose declared id is neither canonical nor structural-looking
    // is an ordinary level-4 Markdown heading (hierarchy transition).
    return { kind: 'heading', level: 4 };
  }
  // Other Markdown ATX headings: carry their hierarchy level. This is what
  // drives the scope state machine — levels 1–3 exit Task+Slice, level 4 exits
  // Task only, levels 5–6 keep both. Non-heading lines are ordinary prose.
  const heading = /^(#{1,6})\s+/.exec(line);
  if (heading !== null) {
    return { kind: 'heading', level: heading[1].length as 1 | 2 | 3 | 4 | 5 | 6 };
  }
  return { kind: 'prose' };
}
function isFencedYamlStart(line: string): boolean {
  return /^```yaml\s*$/i.test(line);
}

function isFenceEnd(line: string): boolean {
  return /^```\s*$/.test(line);
}

/** Split one YAML inline array value (`[]`, `[A, B]`, `[ A , B ]`) into trimmed items. */
function parseInlineArray(rest: string): string[] | undefined {
  const trimmed = rest.trim();
  if (trimmed.startsWith('[')) {
    if (!trimmed.endsWith(']')) {
      materializeFail('invalid-derived-fact', 'accepted Plan execution graph: malformed inline array (missing closing bracket)');
    }
    const inner = trimmed.slice(1, -1).trim();
    if (inner.length === 0) return [];
    return inner.split(',').map((item) => item.trim()).filter((item) => item.length > 0);
  }
  return undefined;
}

/** Collect the executed-graph facts of ONE fenced-YAML block (`slices:` top-level). */
function parseFrameworkGraph(block: string, acceptedPlanRef: string): readonly ExecGraphSlice[] {
  const lines = block.split('\n');
  const slices: ExecGraphSlice[] = [];
  let currentSlice: ExecGraphSlice | null = null;
  let sliceTasks: ExecGraphTask[] = [];
  let currentTask: {
    task: string;
    dependencies: string[];
    blocked_by?: string[];
    obligation_state?: string;
    verification_refs?: string[];
  } | null = null;
  let expectingTaskDepBlock = false;
  let expectingTaskBlockedBlock = false;
  let expectingTaskVerificationBlock = false;
  let seenSlicesKey = false;

  // Task-owned vs Slice-owned execution-semantic keys: an execution-semantic
  // field at the wrong structural level is a typed no-write (never dropped).
  const TASK_EXEC_KEYS = new Set(['dependencies', 'blocked_by', 'obligation_state', 'verification_refs']);
  const SLICE_EXEC_KEYS = new Set(['depends_on']);

  const pushTask = (): void => {
    if (currentTask !== null) {
      sliceTasks.push(finalizeTask(currentTask, acceptedPlanRef));
      currentTask = null;
    }
  };
  const pushSlice = (): void => {
    pushTask();
    if (currentSlice !== null) {
      slices.push({ slice: currentSlice.slice, tasks: sliceTasks });
    }
    sliceTasks = [];
  };

  for (const raw of lines) {
    const line = raw.replace(/\r$/, '');
    const indent = line.match(/^\s*/)?.[0].length ?? 0;
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    const execKeyLine = /^([A-Za-z0-9_]+):/.exec(trimmed);
    const execKey = execKeyLine?.[1];
    if (
      execKey !== undefined &&
      (EXECUTION_SEMANTIC_KEY_RE.test(execKey) || TASK_EXEC_KEYS.has(execKey) || SLICE_EXEC_KEYS.has(execKey))
    ) {
      const knownExecKeys =
        currentTask !== null ? TASK_EXEC_KEYS : currentSlice !== null ? SLICE_EXEC_KEYS : new Set<string>();
      if (!knownExecKeys.has(execKey)) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan execution graph carries execution-semantic field ${JSON.stringify(execKey)} that the framework grammar does not understand at this level (${acceptedPlanRef}) — no-write`
        );
      }
    }

    // Top-level markers (execution graph structure only).
    if (indent === 0) {
      if (/^slices:\s*$/.test(trimmed)) {
        seenSlicesKey = true;
        pushSlice();
        currentSlice = null;
        continue;
      }
      continue;
    }

    if (/^- slice:\s+(\S+)/.test(trimmed)) {
      const match = /^- slice:\s+(\S+)/.exec(trimmed)!;
      if (!MES_SLICE_ID_RE.test(match[1])) {
        materializeFail('invalid-derived-fact', `accepted Plan execution graph carries a non-canonical slice id ${JSON.stringify(match[1])} (${acceptedPlanRef})`);
      }
      pushSlice();
      currentSlice = { slice: match[1], tasks: [] };
      currentTask = null;
      expectingTaskDepBlock = false;
      expectingTaskBlockedBlock = false;
      expectingTaskVerificationBlock = false;
      continue;
    }
    if (currentSlice === null) continue;

    if (/^tasks:\s*$/.test(trimmed) && indent >= 2) {
      pushTask();
      continue;
    }
    if (/^- task:\s+(\S+)/.test(trimmed) && indent >= 4) {
      const match = /^- task:\s+(\S+)/.exec(trimmed)!;
      if (!MES_TASK_ID_RE.test(match[1])) {
        materializeFail('invalid-derived-fact', `accepted Plan execution graph carries a non-canonical task id ${JSON.stringify(match[1])} (${acceptedPlanRef})`);
      }
      pushTask();
      currentTask = { task: match[1], dependencies: [], blocked_by: [] };
      expectingTaskDepBlock = false;
      expectingTaskBlockedBlock = false;
      expectingTaskVerificationBlock = false;
      continue;
    }
    if (currentTask === null) continue;

    // Task-level obligation classification (scalar; duplicate fails closed).
    const obligationMatch = /^obligation_state:\s*(.*)$/.exec(trimmed);
    if (obligationMatch && indent >= 6) {
      if (currentTask.obligation_state !== undefined) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan task ${JSON.stringify(currentTask.task)} declares obligation_state more than once (${acceptedPlanRef}) — no-write`
        );
      }
      currentTask.obligation_state = validateObligationState(obligationMatch[1].trim(), acceptedPlanRef);
      continue;
    }

    if (/^dependencies:\s*$/.test(trimmed) && indent >= 6) {
      expectingTaskDepBlock = true;
      expectingTaskBlockedBlock = false;
      expectingTaskVerificationBlock = false;
      currentTask.dependencies = [];
      continue;
    }
    if (/^blocked_by:\s*$/.test(trimmed) && indent >= 6) {
      expectingTaskBlockedBlock = true;
      expectingTaskDepBlock = false;
      expectingTaskVerificationBlock = false;
      currentTask.blocked_by = [];
      continue;
    }
    if (/^verification_refs:\s*$/.test(trimmed) && indent >= 6) {
      if (currentTask.verification_refs !== undefined) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan task ${JSON.stringify(currentTask.task)} declares verification_refs more than once (${acceptedPlanRef}) — no-write`
        );
      }
      expectingTaskVerificationBlock = true;
      expectingTaskDepBlock = false;
      expectingTaskBlockedBlock = false;
      currentTask.verification_refs = [];
      continue;
    }
    if (expectingTaskDepBlock || expectingTaskBlockedBlock || expectingTaskVerificationBlock) {
      if (/^- /.test(trimmed) && indent >= 8) {
        const item = trimmed.slice(2).trim();
        if (expectingTaskVerificationBlock) {
          currentTask.verification_refs!.push(item);
          continue;
        }
        if (!MES_TASK_ID_RE.test(item)) {
          materializeFail('invalid-derived-fact', `accepted Plan dependency/blocked_by item ${JSON.stringify(item)} is not a canonical task id (${acceptedPlanRef})`);
        }
        if (expectingTaskDepBlock) currentTask.dependencies.push(item);
        else currentTask.blocked_by!.push(item);
        continue;
      }
      expectingTaskDepBlock = false;
      expectingTaskBlockedBlock = false;
      expectingTaskVerificationBlock = false;
    }

    const inlineKey = /^(dependencies|blocked_by|verification_refs):\s*(.*)$/.exec(trimmed);
    if (inlineKey && indent >= 6) {
      const key = inlineKey[1];
      const items = parseInlineArray(inlineKey[2]);
      if (items === undefined) {
        materializeFail('invalid-derived-fact', `accepted Plan ${key} must be an inline array or a block list (${acceptedPlanRef})`);
      }
      if (key === 'verification_refs') {
        if (currentTask.verification_refs !== undefined) {
          materializeFail(
            'invalid-derived-fact',
            `accepted Plan task ${JSON.stringify(currentTask.task)} declares verification_refs more than once (${acceptedPlanRef}) — no-write`
          );
        }
        currentTask.verification_refs = items;
      } else {
        for (const item of items) {
          if (!MES_TASK_ID_RE.test(item)) {
            materializeFail('invalid-derived-fact', `accepted Plan ${key} item ${JSON.stringify(item)} is not a canonical task id (${acceptedPlanRef})`);
          }
        }
        if (key === 'dependencies') currentTask.dependencies = items;
        else currentTask.blocked_by = items;
      }
      expectingTaskDepBlock = false;
      expectingTaskBlockedBlock = false;
      expectingTaskVerificationBlock = false;
      continue;
    }
  }

  pushSlice();
  if (!seenSlicesKey) {
    materializeFail('invalid-derived-fact', `accepted Plan fenced-YAML block has no slices: execution graph (${acceptedPlanRef})`);
  }
  if (slices.length === 0) {
    materializeFail('invalid-derived-fact', `accepted Plan fenced-YAML block declares no slices (${acceptedPlanRef})`);
  }
  return slices;
}

/** Extract the executed-graph facts of the legacy Markdown Slice/Task grammar. */
function parseLegacyGraph(text: string, acceptedPlanRef: string): readonly ExecGraphSlice[] {
  const slices: ExecGraphSlice[] = [];
  let currentSlice: string | null = null;
  let currentTask: {
    task: string;
    dependencies: string[];
    obligation_state?: string;
    verification_refs?: string[];
  } | null = null;
  let pendingTasks: ExecGraphTask[] = [];

  // Indentation of the Task-level `verification_refs` field that opened an
  // indented bullet block, or null when no such block is open (contracts.md §4.1.1).
  let verificationBlockIndent: number | null = null;

  const pushTask = (): void => {
    if (currentTask !== null) {
      pendingTasks.push(finalizeTask(currentTask, acceptedPlanRef));
      currentTask = null;
    }
  };
  const pushSlice = (): void => {
    pushTask();
    if (currentSlice !== null) {
      slices.push({ slice: currentSlice, tasks: pendingTasks });
    }
    pendingTasks = [];
  };

  for (const raw of text.split('\n')) {
    const indent = raw.match(/^\s*/)?.[0].length ?? 0;
    const line = raw.trim();
    if (line.length === 0) continue;

    // Retained legacy `verification_refs` indented bullet block (contracts.md
    // §4.1.1): while one is open, every bullet indented deeper than the field
    // that opened it is a seam entry of THAT Task. The block closes at the first
    // line at/above the field indentation, so it can never leak across a Task or
    // Slice boundary; an execution-semantic field smuggled into the block is a
    // typed no-write rather than a seam.
    if (
      verificationBlockIndent !== null &&
      currentTask !== null &&
      indent > verificationBlockIndent &&
      /^[-*]\s+/.test(line)
    ) {
      const item = line.replace(/^[-*]\s+/, '').trim();
      const blockExec = /^`?([A-Za-z0-9_]+)`?\s*[：:]/.exec(item);
      if (
        blockExec &&
        (EXECUTION_SEMANTIC_KEY_RE.test(blockExec[1]) ||
          blockExec[1] === 'obligation_state' ||
          blockExec[1] === 'verification_refs')
      ) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan legacy verification_refs block carries execution-semantic field ${JSON.stringify(blockExec[1])} that would pollute the Task/Slice scope (${acceptedPlanRef}) — no-write`,
        );
      }
      currentTask.verification_refs!.push(...extractLegacyVerificationItemRefs(item, acceptedPlanRef));
      continue;
    }
    verificationBlockIndent = null;

    const heading = classifyLegacyHeading(line);
    //
    // Malformed structural identity is invalid input, never explanatory prose
    // and never an ordinary heading level — checked before any hierarchy
    // transition so `### Slice S0X` is never swallowed as a level-3 heading.
    if (heading.kind === 'malformed-slice') {
      materializeFail('invalid-derived-fact', `accepted Plan legacy grammar carries a non-canonical slice id ${JSON.stringify(heading.id)} (${acceptedPlanRef})`);
    }
    if (heading.kind === 'malformed-task') {
      materializeFail('invalid-derived-fact', `accepted Plan legacy grammar carries a non-canonical task id ${JSON.stringify(heading.id)} (${acceptedPlanRef})`);
    }

    if (heading.kind === 'slice') {
      pushSlice();
      currentSlice = heading.id;
      continue;
    }
    if (heading.kind === 'task') {
      if (currentSlice === null) {
        // A valid structural Task outside any active Slice is invalid input,
        // not silently dropped (contracts §4.1.1: typed no-write).
        materializeFail('invalid-derived-fact', `accepted Plan legacy grammar declares task ${JSON.stringify(heading.id)} outside an active Slice (${acceptedPlanRef}) — no-write`);
      }
      pushTask();
      currentTask = { task: heading.id, dependencies: [] };
      continue;
    }

    // Ordinary Markdown heading → Markdown hierarchy scope transition
    // (contracts §4.1.1): ordinary `#`/`##`/`###` exit the Task scope AND the
    // Slice scope; ordinary `####` exits the Task scope but keeps the Slice
    // scope; ordinary `#####`/`######` keep both.
    if (heading.kind === 'heading') {
      if (heading.level <= 3) {
        pushSlice();          // collects the current Slice/Task if any
        currentSlice = null;  // actual scope exit — not just collected
        currentTask = null;   // pushSlice→pushTask already nulls it; explicit
      } else if (heading.level === 4) {
        pushTask();           // close the Task scope, keep the Slice scope
      }
      // levels 5–6 keep the current Task/Slice scope
      continue;
    }

    // R2-B / G6 fail-closed: between a Slice heading and its first Task
    // heading, an execution-semantic field this legacy grammar does not
    // understand at the Slice level is a typed no-write — never silently
    // dropped. depends_on / obligation_state / verification_refs belong ONLY
    // to the task level in this grammar, so any execution-semantic bullet here
    // fails closed (Slice scope, currentTask === null).
    if (currentSlice !== null && currentTask === null) {
      const sliceExec = /^[-*]\s+`?([A-Za-z0-9_]+)`?\s*[：:]/.exec(line);
      if (
        sliceExec &&
        (EXECUTION_SEMANTIC_KEY_RE.test(sliceExec[1]) ||
          sliceExec[1] === 'obligation_state' ||
          sliceExec[1] === 'verification_refs')
      ) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan legacy grammar carries execution-semantic field ${JSON.stringify(sliceExec[1])} at the Slice level it does not understand (${acceptedPlanRef}) — no-write`,
        );
      }
    }
    if (currentTask === null || currentSlice === null) continue;

    // Task-level execution-semantic field: depends_on (closed grammar).
    const dependsOn = /^[-*]\s+`?depends_on`?\s*[：:]\s*(.*)$/.exec(line);
    if (dependsOn) {
      const value = dependsOn[1].trim();
      if (value.length === 0 || value === '—' || value === '-') {
        currentTask.dependencies = [];
        continue;
      }
      const items = value.split(/[、，,;\s]+/).map((item) => item.trim()).filter((item) => item.length > 0);
      for (const item of items) {
        if (!MES_TASK_ID_RE.test(item)) {
          materializeFail('invalid-derived-fact', `accepted Plan legacy depends_on item ${JSON.stringify(item)} is not a canonical task id (${acceptedPlanRef})`);
        }
      }
      currentTask.dependencies = items;
      continue;
    }

    // Task-level obligation classification (closed value; duplicate fails closed).
    const obligationField = /^[-*]\s+`?obligation_state`?\s*[：:]\s*(.*)$/.exec(line);
    if (obligationField) {
      if (currentTask.obligation_state !== undefined) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan legacy task ${JSON.stringify(currentTask.task)} declares obligation_state more than once (${acceptedPlanRef}) — no-write`,
        );
      }
      currentTask.obligation_state = validateObligationState(stripCodeSpan(obligationField[1]), acceptedPlanRef);
      continue;
    }

    // Task-level machine-verifiable seam refs (root-bound; validated at close).
    const verificationField = /^[-*]\s+`?verification_refs`?\s*[：:]\s*(.*)$/.exec(line);
    if (verificationField) {
      if (currentTask.verification_refs !== undefined) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan legacy task ${JSON.stringify(currentTask.task)} declares verification_refs more than once (${acceptedPlanRef}) — no-write`,
        );
      }
      const value = verificationField[1].trim();
      if (value.length === 0) {
        // Retained legacy indented bullet block (contracts.md §4.1.1): the field
        // owns a deeper-indented list of seam entries, collected below until the
        // indentation returns to the Task level.
        currentTask.verification_refs = [];
        verificationBlockIndent = indent;
        continue;
      }
      if (value === '—' || value === '-') {
        currentTask.verification_refs = [];
        continue;
      }
      currentTask.verification_refs = value
        .split(/[、，,;\s]+/)
        .map((item) => stripCodeSpan(item))
        .filter((item) => item.length > 0);
      continue;
    }

    // Any other bullet with an execution-semantic field name that this grammar
    // does not understand fails closed (never silently dropped).
    const execField = /^[-*]\s+`?([A-Za-z0-9_]+)`?\s*[：:]/.exec(line);
    if (execField && EXECUTION_SEMANTIC_KEY_RE.test(execField[1]) && execField[1].toLowerCase() !== 'depends_on') {
      materializeFail(
        'invalid-derived-fact',
        `accepted Plan legacy grammar carries execution-semantic field ${JSON.stringify(execField[1])} it does not understand (${acceptedPlanRef}) — no-write`,
      );
    }
  }

  pushSlice();
  if (slices.length === 0) {
    materializeFail('invalid-derived-fact', `accepted Plan legacy grammar declares no Slice/Task section (${acceptedPlanRef})`);
  }
  return slices;
}

/** Detect exactly one supported grammar; both/neither/duplicate → fail closed. */
function normalizeExecGraph(text: string, acceptedPlanRef: string): { slices: readonly ExecGraphSlice[] } {
  // Framework grammar: exactly ONE fenced-YAML block containing a `slices:` execution graph.
  const fencedBlocks: string[] = [];
  let inBlock = false;
  let currentBlock = '';
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!inBlock) {
      if (isFencedYamlStart(line)) {
        inBlock = true;
        currentBlock = '';
      }
      continue;
    }
    if (isFenceEnd(line)) {
      inBlock = false;
      fencedBlocks.push(currentBlock);
      continue;
    }
    currentBlock += line + '\n';
  }

  const isGraphBlock = (block: string): boolean =>
    block.split('\n').some((line) => /^\s*slices:\s*$/.test(line)) &&
    /(^|\n)\s*-\s+slice\s*:/m.test(block);
  const graphBlocks = fencedBlocks.filter(isGraphBlock);
  // Legacy signal detection uses the SAME structural-heading classifier as
  // parseLegacyGraph — no detector/parser drift: an explanatory prose heading
  // (`### Slice Proof Obligations`) is never a legacy slice signal.
  const legacySliceSignal = text
    .split('\n')
    .some((raw) => {
      const h = classifyLegacyHeading(raw.trim());
      return h.kind === 'slice' || h.kind === 'malformed-slice';
    });
  const legacyTaskSignal = text
    .split('\n')
    .some((raw) => {
      const h = classifyLegacyHeading(raw.trim());
      return h.kind === 'task' || h.kind === 'malformed-task';
    });
  const hasLegacy = legacySliceSignal && legacyTaskSignal;

  if (graphBlocks.length > 1) {
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan ${acceptedPlanRef} carries ${graphBlocks.length} execution-graph blocks — duplicate graph block, no-write`,
    );
  }
  if (graphBlocks.length === 1 && hasLegacy) {
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan ${acceptedPlanRef} matches BOTH the framework fenced-YAML graph and the legacy Slice/Task grammar — exactly one supported grammar required, no-write`,
    );
  }
  if (graphBlocks.length === 1) {
    return { slices: parseFrameworkGraph(graphBlocks[0], acceptedPlanRef) };
  }
  if (hasLegacy) {
    return { slices: parseLegacyGraph(text, acceptedPlanRef) };
  }
  materializeFail(
    'invalid-derived-fact',
    `accepted Plan ${acceptedPlanRef} matches NEITHER the framework fenced-YAML graph nor the legacy Slice/Task grammar — no-write`,
  );
}

/** Read the EXACT accepted Plan blob bytes at the accepted generation's Git basis. */
function readAcceptedPlanBlob(gitRoot: string, gitBasisHead: string, acceptedPlanRef: string): Buffer {
  if (!/^[0-9a-f]{40}$/.test(gitBasisHead)) {
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan ${JSON.stringify(acceptedPlanRef)} has no valid canonical Git basis head ${JSON.stringify(gitBasisHead)} — no-write`,
    );
  }
  try {
    return execFileSync('git', ['show', `${gitBasisHead}:${acceptedPlanRef}`], {
      cwd: gitRoot,
      encoding: 'buffer',
      maxBuffer: GIT_MAX_BLOB_BYTES,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan blob ${JSON.stringify(acceptedPlanRef)} is not readable at Git basis ${JSON.stringify(gitBasisHead)} under ${gitRoot} — the current worktree file is never substituted, no-write`,
    );
  }
}

export interface AcceptedPlanGraphReadInput {
  readonly gitRoot: string;
  readonly acceptedPlanRef: string;
  readonly expectedPlanDigest: string;
  readonly gitBasisHead: string;
}

/**
 * Reconstruct the branded accepted-Plan execution-graph capability from the
 * durable accepted-Plan identity + its canonical Git basis (R2-B / G6).
 *
 * @returns the brittle-branded `AcceptedPlanTaskGraph` minted in THIS process.
 *   The exact blob bytes are hash-verified against the durable
 *   `plan_digest` BEFORE grammar detection; every fail is a typed no-write.
 */
export function readAcceptedPlanExecutionGraph(input: AcceptedPlanGraphReadInput): AcceptedPlanTaskGraph {
  const { gitRoot, acceptedPlanRef, expectedPlanDigest, gitBasisHead } = input;
  if (typeof acceptedPlanRef !== 'string' || !isCanonicalRootRelativeRef(acceptedPlanRef)) {
    materializeFail('invalid-derived-fact', `accepted_plan_ref ${JSON.stringify(acceptedPlanRef)} is not a canonical root-relative ref — no-write`);
  }
  if (typeof expectedPlanDigest !== 'string' || !/^[0-9a-f]{64}$/.test(expectedPlanDigest)) {
    materializeFail('invalid-derived-fact', `accepted Plan plan_digest ${JSON.stringify(expectedPlanDigest)} is not a 64-hex SHA-256 — no-write`);
  }

  const blob = readAcceptedPlanBlob(gitRoot, gitBasisHead, acceptedPlanRef);
  const observed = createHash('sha256').update(blob).digest('hex');
  if (observed !== expectedPlanDigest) {
    materializeFail(
      'binding-mismatch',
      `accepted Plan blob SHA-256 ${observed} does not equal the durable plan_binding.plan_digest ${expectedPlanDigest} (${acceptedPlanRef} at ${gitBasisHead}) — no-write`,
    );
  }

  const { slices } = normalizeExecGraph(blob.toString('utf8'), acceptedPlanRef);
  const planObject: Record<string, unknown> = {
    slices: slices.map((slice) => ({
      slice: slice.slice,
      tasks: slice.tasks.map((task) => {
        const obj: Record<string, unknown> = {
          task: task.task,
          dependencies: [...task.dependencies],
          obligation_state: task.obligation_state,
          verification_refs: [...task.verification_refs],
        };
        if (task.blocked_by !== undefined) obj.blocked_by = [...task.blocked_by];
        return obj;
      }),
    })),
  };

  try {
    // Same-process mint: the WeakSet brand stays valid for the transaction.
    // Seal the reader's EXACT-blob provenance: only this bounded reader has read
    // the accepted generation's blob and verified SHA-256(blob) == plan_digest,
    // so only a graph sealed here (never a public-builder graph) proves the
    // accepted-reader provenance the Execute-to-Review seam consumes (FM C3).
    const graph = buildAcceptedPlanTaskGraph(planObject, acceptedPlanRef, expectedPlanDigest);
    return sealAcceptedPlanReaderGraph(graph, {
      accepted_plan_ref: acceptedPlanRef,
      accepted_plan_digest: expectedPlanDigest,
      git_basis_head: gitBasisHead,
    });
  } catch (error) {
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan execution graph construction failed: ${error instanceof Error ? error.message : String(error)} (${acceptedPlanRef}) — no-write`,
    );
  }
}

/** Convenience guard: human-readable git root for the reader. */
export function assertGitRootPresent(root: string): string {
  if (typeof root !== 'string' || root.length === 0) {
    materializeFail('unreadable', 'accepted-Plan graph reader requires a non-empty canonical project root — no-write');
  }
  return path.resolve(root);
}