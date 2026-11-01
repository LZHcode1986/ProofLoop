/**
 * @proofloop/runtime — bounded accepted-Plan execution-graph reader
 * (ADR-026 / E2E-33 / STATIC-41, .agents/contracts/framework/runtime.md#/entities/mes-binding-critical-identity / §2.2.2,
 * .agents/contracts/framework/planning.md#/entities/planning-acceptance-succession).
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
import { materializeFail, MesMaterializationError } from './materialization-error';
import {
  isCanonicalRootRelativeRef,
  resolveCurrentAcceptedGeneration,
  resolveCurrentWorkTip,
} from './binding';
import {
  resolveCurrentOpenCycle,
} from './cycle';
import { MES_SLICE_ID_RE, MES_TASK_ID_RE } from './types';
import {
  resolveDependencyEvidenceInConsumerBasis,
  selectNextReadyTask,
  SuccessorBarrierError,
} from '../execute/successor-barrier';
import type { ClassifySliceProofImpactInput } from '../execute/slice-proof-binding';
import { canonicalStringify } from '../canonical';
import {
  constructJitReadSetEnvelope,
  validateJitReadSetEnvelope,
  type JitReadSet,
} from '../envelope/work-packet-family';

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
 * and never proves the exact accepted Plan blob (.agents/contracts/framework/planning.md#/entities/accepted-plan-machine-read / §4.3 /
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
  /**
   * Slice-declared stable authority refs (S20-A-T01). The canonical framework
   * grammar may declare `authority_refs` once per Slice; that exact declared set
   * is the Authority source of its Tasks' structural range. Present only when
   * the accepted Plan really declares it — never synthesized.
   */
  readonly authority_refs?: readonly string[];
}
/**
 * Canonical per-Task write-scope classification as DECLARED by the selected
 * accepted-Plan grammar (S17-A-T02 / PO-S17-A-03). The lists are exposed in the
 * accepted Plan's own order and classification; nothing is merged, moved or
 * back-filled.
 *
 * `forbidden_paths` (S20-A-T01) is retained exactly as the Task declares it: the
 * declared Task-level machine prohibition is part of the Task structural range
 * and is never silently dropped (it used to be discarded at finalize time). An
 * absent declaration stays absent — the runtime protected-path list is NOT
 * copied in here (the JIT validator owns that rule and is never relaxed).
 */
interface ExecGraphTaskExecutionScope {
  readonly code_paths: readonly string[];
  readonly test_paths: readonly string[];
  readonly forbidden_paths?: readonly string[];
}
interface ExecGraphTask {
  readonly task: string;
  readonly dependencies: readonly string[];
  readonly blocked_by?: readonly string[];
  readonly obligation_state: PlanTaskObligationState;
  readonly verification_refs: readonly string[];
  /** Task-declared `goal` text of this Task's structural range (S20-A-T01). */
  readonly goal?: string;
  /** Task-declared `done` text of this Task's structural range (S20-A-T01). */
  readonly done?: string;
  /** Task-declared `stop` text of this Task's structural range (S20-A-T01). */
  readonly stop?: string;
  /** Task-declared `required_skills` list (S20-A-T01). */
  readonly required_skills?: readonly string[];
  /** Task-declared `code_anchors` list (S20-A-T01). */
  readonly code_anchors?: readonly string[];
  /** Task-declared `authority_refs`; the Slice's declared set applies otherwise (S20-A-T01). */
  readonly authority_refs?: readonly string[];
  /**
   * Present ONLY when the selected grammar declares `execution_scope` (the
   * canonical fenced-YAML framework grammar). The retained legacy grammar
   * declares none, and the reader NEVER guesses / back-fills the missing
   * classification for a legacy Task.
   */
  readonly execution_scope?: ExecGraphTaskExecutionScope;
}

/** The closed per-marker vocabulary is what the reader understands; see module doc. */
const EXECUTION_SEMANTIC_KEY_RE = /depend|block|order|parallel|sequen|successor|edge|graph|run/i;

/** Closed Task-level obligation state set (.agents/contracts/framework/planning.md#/entities/thin-plan-machine-contract / §4.1.1). */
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
 * backticks (.agents/contracts/framework/planning.md#/entities/accepted-plan-machine-read). An unquoted value is returned trimmed as-is.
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
 * item (.agents/contracts/framework/planning.md#/entities/accepted-plan-machine-read). A block entry carries its root-bound seam ref(s)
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
  task: {
    task: string;
    dependencies: string[];
    blocked_by?: string[];
    obligation_state?: string;
    verification_refs?: string[];
    goal?: string;
    done?: string;
    stop?: string;
    required_skills?: string[];
    code_anchors?: string[];
    authority_refs?: string[];
    execution_scope?: { kind?: string; code_paths?: string[]; test_paths?: string[]; forbidden_paths?: string[] };
  },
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
  const rawScope = task.execution_scope;
  let executionScope: ExecGraphTaskExecutionScope | undefined;
  if (rawScope !== undefined) {
    // A declared scope must carry BOTH lists: a half-declared classification is
    // never completed by guessing (S17-A-T02).
    if (rawScope.code_paths === undefined || rawScope.test_paths === undefined) {
      materializeFail(
        'invalid-derived-fact',
        `accepted Plan task ${JSON.stringify(task.task)} declares an execution_scope without BOTH code_paths and test_paths (${acceptedPlanRef}) — no-write`,
      );
    }
    // The declared Task-level `forbidden_paths` is retained VERBATIM (S20-A-T01):
    // dropping it would silently lose a declared machine prohibition. Absent
    // stays absent — the runtime protected-path rule is never copied in.
    executionScope = {
      code_paths: rawScope.code_paths,
      test_paths: rawScope.test_paths,
      ...(rawScope.forbidden_paths !== undefined ? { forbidden_paths: rawScope.forbidden_paths } : {}),
    };
  }
  return {
    task: task.task,
    dependencies: task.dependencies,
    ...(task.blocked_by !== undefined ? { blocked_by: task.blocked_by } : {}),
    obligation_state: obligationState,
    verification_refs: refs,
    ...(task.goal !== undefined ? { goal: task.goal } : {}),
    ...(task.done !== undefined ? { done: task.done } : {}),
    ...(task.stop !== undefined ? { stop: task.stop } : {}),
    ...(task.required_skills !== undefined ? { required_skills: task.required_skills } : {}),
    ...(task.code_anchors !== undefined ? { code_anchors: task.code_anchors } : {}),
    ...(task.authority_refs !== undefined ? { authority_refs: task.authority_refs } : {}),
    ...(executionScope !== undefined ? { execution_scope: executionScope } : {}),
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

/**
 * Drop a trailing YAML ` # comment` (a `#` preceded by whitespace) from one
 * scalar / item value. Real accepted plans annotate list entries and empty
 * inline arrays with `# …` prose, which is never part of a machine path.
 */
function stripTrailingYamlComment(value: string): string {
  const index = value.search(/\s#/);
  return index === -1 ? value : value.slice(0, index).trimEnd();
}

/** Collect the executed-graph facts of ONE fenced-YAML block (`slices:` top-level). */
function parseFrameworkGraph(block: string, acceptedPlanRef: string): readonly ExecGraphSlice[] {
  const lines = block.split('\n');
  const slices: ExecGraphSlice[] = [];
  let currentSlice: { slice: string; authority_refs?: string[] } | null = null;
  let sliceTasks: ExecGraphTask[] = [];
  let currentTask: {
    task: string;
    dependencies: string[];
    blocked_by?: string[];
    obligation_state?: string;
    verification_refs?: string[];
    goal?: string;
    done?: string;
    stop?: string;
    required_skills?: string[];
    code_anchors?: string[];
    authority_refs?: string[];
    execution_scope?: { kind?: string; code_paths?: string[]; test_paths?: string[]; forbidden_paths?: string[] };
  } | null = null;
  let expectingTaskDepBlock = false;
  let expectingTaskBlockedBlock = false;
  let expectingTaskVerificationBlock = false;
  let seenSlicesKey = false;


  // Closed children of a Task-level `execution_scope` block.
  const EXEC_SCOPE_CHILD_KEYS = new Set(['kind', 'code_paths', 'test_paths', 'forbidden_paths']);

  // Open `execution_scope` block state (S17-A-T02 / PO-S17-A-03): the indent of
  // the declaring field plus the list field currently collecting `- ` items.
  let execScopeIndent: number | null = null;
  let execScopeListKey: 'code_paths' | 'test_paths' | 'forbidden_paths' | null = null;

  // (S20-A-T01) Task structural-range static fields: the canonical grammar
  // declares `goal` / `done` / `stop` as plain scalars whose MORE-INDENTED
  // continuation lines fold into ONE value, and `required_skills` /
  // `code_anchors` / `authority_refs` as block or inline lists. These are the
  // single source of the derived JIT's static fields — never merged, never
  // back-filled, duplicates fail closed.
  const TASK_STATIC_SCALAR_KEYS = new Set(['goal', 'done', 'stop']);
  const TASK_STATIC_LIST_KEYS = new Set(['required_skills', 'code_anchors', 'authority_refs']);
  let taskStaticIndent: number | null = null;
  let taskStaticScalarKey: 'goal' | 'done' | 'stop' | null = null;
  let taskStaticListKey: 'required_skills' | 'code_anchors' | 'authority_refs' | null = null;
  // Slice-level declared authority refs (declared once per Slice, inherited by
  // that Slice's Tasks).
  let sliceAuthorityRefsIndent: number | null = null;
  // Task-owned vs Slice-owned execution-semantic keys: an execution-semantic
  // field at the wrong structural level is a typed no-write (never dropped).
  const TASK_EXEC_KEYS = new Set(['dependencies', 'blocked_by', 'obligation_state', 'verification_refs', 'execution_scope']);
  const SLICE_EXEC_KEYS = new Set(['depends_on']);

  const resetTaskStaticState = (): void => {
    taskStaticIndent = null;
    taskStaticScalarKey = null;
    taskStaticListKey = null;
  };

  const pushTask = (): void => {
    if (currentTask !== null) {
      sliceTasks.push(finalizeTask(currentTask, acceptedPlanRef));
      currentTask = null;
      execScopeIndent = null;
      execScopeListKey = null;
      resetTaskStaticState();
    }
  };
  const pushSlice = (): void => {
    pushTask();
    if (currentSlice !== null) {
      slices.push({
        slice: currentSlice.slice,
        tasks: sliceTasks,
        ...(currentSlice.authority_refs !== undefined ? { authority_refs: currentSlice.authority_refs } : {}),
      });
    }
    sliceTasks = [];
    sliceAuthorityRefsIndent = null;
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
      currentSlice = { slice: match[1] };
      currentTask = null;
      expectingTaskDepBlock = false;
      expectingTaskBlockedBlock = false;
      expectingTaskVerificationBlock = false;
      continue;
    }
    if (currentSlice === null) continue;

    // (S20-A-T01) Slice-level declared stable authority refs: declared ONCE per
    // Slice and inherited verbatim by every Task of that Slice (the Task-range
    // Authority source). A duplicate declaration / malformed value fails closed.
    const sliceAuthorityMatch = /^authority_refs:\s*(.*)$/.exec(trimmed);
    if (currentTask === null && sliceAuthorityMatch !== null) {
      if (currentSlice.authority_refs !== undefined) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan slice ${JSON.stringify(currentSlice.slice)} declares authority_refs more than once (${acceptedPlanRef}) — no-write`,
        );
      }
      const sliceRawValue = stripTrailingYamlComment(sliceAuthorityMatch[1].trim());
      if (sliceRawValue.length === 0) {
        currentSlice.authority_refs = [];
        sliceAuthorityRefsIndent = indent;
      } else {
        const sliceInline = parseInlineArray(sliceRawValue);
        if (sliceInline === undefined) {
          materializeFail(
            'invalid-derived-fact',
            `accepted Plan slice ${JSON.stringify(currentSlice.slice)} authority_refs must be a block list or an inline array (${acceptedPlanRef}) — no-write`,
          );
        }
        currentSlice.authority_refs = sliceInline;
        sliceAuthorityRefsIndent = null;
      }
      continue;
    }
    if (currentTask === null && sliceAuthorityRefsIndent !== null) {
      if (indent > sliceAuthorityRefsIndent && /^-\s+/.test(trimmed)) {
        const sliceItem = stripTrailingYamlComment(trimmed.replace(/^-\s+/, '')).trim();
        if (sliceItem.length === 0) {
          materializeFail(
            'invalid-derived-fact',
            `accepted Plan slice ${JSON.stringify(currentSlice.slice)} authority_refs carries an empty entry (${acceptedPlanRef}) — no-write`,
          );
        }
        currentSlice.authority_refs!.push(sliceItem);
        continue;
      }
      sliceAuthorityRefsIndent = null;
    }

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

    // (S20-A-T01) Continue an open Task structural-range static block: a plain
    // scalar folds MORE-INDENTED continuation lines into ONE value (YAML plain
    // scalar folding), a list field collects its `- ` items. A line at the
    // declaring indent or above closes the block and is interpreted normally.
    if (taskStaticIndent !== null) {
      if (indent > taskStaticIndent) {
        if (taskStaticScalarKey !== null && !/^[A-Za-z0-9_]+:/.test(trimmed)) {
          const continuation = stripTrailingYamlComment(trimmed);
          if (continuation.length > 0) {
            const scalarTarget = currentTask as unknown as Record<string, unknown>;
            const previous = scalarTarget[taskStaticScalarKey];
            scalarTarget[taskStaticScalarKey] = `${typeof previous === 'string' ? previous : ''} ${continuation}`.trim();
          }
          continue;
        }
        if (taskStaticListKey !== null && /^-\s+/.test(trimmed)) {
          const staticItem = stripTrailingYamlComment(trimmed.replace(/^-\s+/, '')).trim();
          if (staticItem.length === 0) {
            materializeFail(
              'invalid-derived-fact',
              `accepted Plan task ${JSON.stringify(currentTask.task)} ${JSON.stringify(taskStaticListKey)} carries an empty entry (${acceptedPlanRef}) — no-write`,
            );
          }
          (currentTask as unknown as Record<string, string[]>)[taskStaticListKey].push(staticItem);
          continue;
        }
      }
      resetTaskStaticState();
    }

    // (S20-A-T01) Task structural-range static fields — the SINGLE source of the
    // derived JIT's task_goal / done_criteria / stop_conditions / required_skills
    // / code_anchors / authority_refs. Declared at most once per Task; a second
    // declaration is a duplicate-source typed no-write (never merged / preferred).
    const taskStaticMatch = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(trimmed);
    if (
      taskStaticMatch !== null &&
      indent >= 6 &&
      (TASK_STATIC_SCALAR_KEYS.has(taskStaticMatch[1]) || TASK_STATIC_LIST_KEYS.has(taskStaticMatch[1]))
    ) {
      const staticKey = taskStaticMatch[1];
      if (Object.prototype.hasOwnProperty.call(currentTask, staticKey)) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan task ${JSON.stringify(currentTask.task)} declares ${JSON.stringify(staticKey)} more than once (${acceptedPlanRef}) — no-write`,
        );
      }
      const staticRawValue = stripTrailingYamlComment(taskStaticMatch[2].trim());
      const staticTarget = currentTask as unknown as Record<string, unknown>;
      if (TASK_STATIC_SCALAR_KEYS.has(staticKey)) {
        const scalarKey = staticKey as 'goal' | 'done' | 'stop';
        staticTarget[scalarKey] = staticRawValue;
        taskStaticIndent = indent;
        taskStaticScalarKey = scalarKey;
        taskStaticListKey = null;
        continue;
      }
      const listKey = staticKey as 'required_skills' | 'code_anchors' | 'authority_refs';
      if (staticRawValue.length === 0) {
        staticTarget[listKey] = [];
        taskStaticIndent = indent;
        taskStaticScalarKey = null;
        taskStaticListKey = listKey;
        continue;
      }
      const staticInline = parseInlineArray(staticRawValue);
      if (staticInline === undefined) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan task ${JSON.stringify(currentTask.task)} ${JSON.stringify(listKey)} must be a block list or an inline array (${acceptedPlanRef}) — no-write`,
        );
      }
      staticTarget[listKey] = staticInline;
      resetTaskStaticState();
      continue;
    }

    // Task-level `execution_scope` block (S17-A-T02 / PO-S17-A-03): the
    // canonical grammar's per-Task write-scope classification. The block is
    // CLOSED — an unknown child, a duplicate child, a malformed value, a stray
    // list item or unrecognized content is a typed no-write, never a silently
    // dropped field.
    if (execScopeIndent !== null) {
      if (indent > execScopeIndent) {
        const childMatch = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(trimmed);
        if (childMatch !== null) {
          const childKey = childMatch[1];
          if (!EXEC_SCOPE_CHILD_KEYS.has(childKey)) {
            materializeFail(
              'invalid-derived-fact',
              `accepted Plan task ${JSON.stringify(currentTask.task)} execution_scope carries unknown field ${JSON.stringify(childKey)} (${acceptedPlanRef}) — no-write`,
            );
          }
          const rawValue = stripTrailingYamlComment(childMatch[2].trim());
          if (childKey === 'kind') {
            if (rawValue.length === 0 || parseInlineArray(rawValue) !== undefined) {
              materializeFail(
                'invalid-derived-fact',
                `accepted Plan task ${JSON.stringify(currentTask.task)} execution_scope.kind must be a scalar value (${acceptedPlanRef}) — no-write`,
              );
            }
            currentTask.execution_scope!.kind = rawValue;
            execScopeListKey = null;
            continue;
          }
          const listKey = childKey as 'code_paths' | 'test_paths' | 'forbidden_paths';
          if (currentTask.execution_scope![listKey] !== undefined) {
            materializeFail(
              'invalid-derived-fact',
              `accepted Plan task ${JSON.stringify(currentTask.task)} declares execution_scope.${listKey} more than once (${acceptedPlanRef}) — no-write`,
            );
          }
          if (rawValue.length === 0) {
            currentTask.execution_scope![listKey] = [];
            execScopeListKey = listKey;
            continue;
          }
          const inlineItems = parseInlineArray(rawValue);
          if (inlineItems === undefined) {
            materializeFail(
              'invalid-derived-fact',
              `accepted Plan task ${JSON.stringify(currentTask.task)} execution_scope.${listKey} must be a block list or an inline array (${acceptedPlanRef}) — no-write`,
            );
          }
          currentTask.execution_scope![listKey] = inlineItems;
          execScopeListKey = null;
          continue;
        }
        if (/^-\s/.test(trimmed)) {
          if (execScopeListKey === null) {
            materializeFail(
              'invalid-derived-fact',
              `accepted Plan task ${JSON.stringify(currentTask.task)} execution_scope carries a list item outside a declared list field (${acceptedPlanRef}) — no-write`,
            );
          }
          const item = stripTrailingYamlComment(trimmed.replace(/^-\s+/, '')).trim();
          if (item.length === 0) {
            materializeFail(
              'invalid-derived-fact',
              `accepted Plan task ${JSON.stringify(currentTask.task)} execution_scope.${execScopeListKey} carries an empty entry (${acceptedPlanRef}) — no-write`,
            );
          }
          currentTask.execution_scope![execScopeListKey]!.push(item);
          continue;
        }
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan task ${JSON.stringify(currentTask.task)} execution_scope carries unrecognized content ${JSON.stringify(trimmed)} (${acceptedPlanRef}) — no-write`,
        );
      }
      execScopeIndent = null;
      execScopeListKey = null;
    }

    // Open the Task-level `execution_scope` block.
    const execScopeOpen = /^execution_scope:\s*(.*)$/.exec(trimmed);
    if (execScopeOpen !== null && indent >= 6) {
      if (currentTask.execution_scope !== undefined) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan task ${JSON.stringify(currentTask.task)} declares execution_scope more than once (${acceptedPlanRef}) — no-write`,
        );
      }
      if (stripTrailingYamlComment(execScopeOpen[1].trim()).length !== 0) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan task ${JSON.stringify(currentTask.task)} execution_scope must be a block (${acceptedPlanRef}) — no-write`,
        );
      }
      currentTask.execution_scope = {};
      execScopeIndent = indent;
      execScopeListKey = null;
      expectingTaskDepBlock = false;
      expectingTaskBlockedBlock = false;
      expectingTaskVerificationBlock = false;
      continue;
    }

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
  // indented bullet block, or null when no such block is open (.agents/contracts/framework/planning.md#/entities/accepted-plan-machine-read).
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
        // not silently dropped (.agents/contracts/framework/planning.md#/entities/accepted-plan-machine-read: typed no-write).
        materializeFail('invalid-derived-fact', `accepted Plan legacy grammar declares task ${JSON.stringify(heading.id)} outside an active Slice (${acceptedPlanRef}) — no-write`);
      }
      pushTask();
      currentTask = { task: heading.id, dependencies: [] };
      continue;
    }

    // Ordinary Markdown heading → Markdown hierarchy scope transition
    // (.agents/contracts/framework/planning.md#/entities/accepted-plan-machine-read): ordinary `#`/`##`/`###` exit the Task scope AND the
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
        // Retained legacy indented bullet block (.agents/contracts/framework/planning.md#/entities/accepted-plan-machine-read): the field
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

/**
 * Read + digest-verify the EXACT accepted Plan blob and parse EXACTLY ONE
 * supported execution-graph grammar — the SINGLE blob / digest / parser entry
 * shared by the graph capability and the per-Task execution-scope exposure
 * (S17-A-T02 / PO-S17-A-03): no second parser, no second digest verification.
 */
function readVerifiedAcceptedPlanSlices(input: AcceptedPlanGraphReadInput): readonly ExecGraphSlice[] {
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

  return normalizeExecGraph(blob.toString('utf8'), acceptedPlanRef).slices;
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
  const { acceptedPlanRef, expectedPlanDigest, gitBasisHead } = input;
  const slices = readVerifiedAcceptedPlanSlices(input);
  return mintAcceptedPlanGraph(slices, acceptedPlanRef, expectedPlanDigest, gitBasisHead);
}

/**
 * Mint the branded execution graph from slices that were ALREADY read and
 * digest-verified through `readVerifiedAcceptedPlanSlices` (the module's single
 * exact-blob reader). Both `readAcceptedPlanExecutionGraph` and the JIT
 * derivation entry (S20-A-T01) go through THIS function, so the module keeps
 * exactly one blob read, one digest verification, one parser and one graph
 * producer.
 */
function mintAcceptedPlanGraph(
  slices: readonly ExecGraphSlice[],
  acceptedPlanRef: string,
  expectedPlanDigest: string,
  gitBasisHead: string,
): AcceptedPlanTaskGraph {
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

/** Canonical per-Task write-scope classification exposed by the bounded reader (S17-A-T02 / PO-S17-A-03). */
export interface AcceptedPlanTaskExecutionScope {
  readonly code_paths: readonly string[];
  readonly test_paths: readonly string[];
}

/** Closed input of the per-Task execution-scope exposure. */
export interface AcceptedPlanExecutionScopesReadInput {
  readonly gitRoot: string;
  readonly acceptedPlanRef: string;
  readonly expectedPlanDigest: string;
  readonly gitBasisHead: string;
}

/** Per-Task `execution_scope` classification of one digest-verified accepted Plan. */
export interface AcceptedPlanExecutionScopes {
  readonly accepted_plan_ref: string;
  readonly accepted_plan_digest: string;
  readonly git_basis_head: string;
  readonly task_execution_scopes: Readonly<Record<string, AcceptedPlanTaskExecutionScope>>;
}

/**
 * Expose the accepted Plan's per-Task `execution_scope` classification from the
 * EXACT digest-verified blob (S17-A-T02 / PO-S17-A-03).
 *
 * Only the canonical fenced-YAML grammar declares it: a retained-legacy Task —
 * or a canonical Task that declares no scope — is simply ABSENT from
 * `task_execution_scopes`. The reader never guesses and never back-fills a
 * missing classification, and a non-canonical scope ref fails closed.
 */
export function readAcceptedPlanExecutionScopes(input: AcceptedPlanExecutionScopesReadInput): AcceptedPlanExecutionScopes {
  const { acceptedPlanRef, expectedPlanDigest, gitBasisHead } = input;
  const slices = readVerifiedAcceptedPlanSlices(input);
  const task_execution_scopes: Record<string, AcceptedPlanTaskExecutionScope> = {};
  for (const slice of slices) {
    for (const task of slice.tasks) {
      const scope = task.execution_scope;
      if (scope === undefined) continue;
      for (const ref of [...scope.code_paths, ...scope.test_paths]) {
        if (!isCanonicalRootRelativeRef(ref)) {
          materializeFail(
            'invalid-derived-fact',
            `accepted Plan task ${JSON.stringify(task.task)} execution_scope entry ${JSON.stringify(ref)} is not a canonical root-bound ref (${acceptedPlanRef}) — no-write`,
          );
        }
      }
      task_execution_scopes[task.task] = {
        code_paths: [...scope.code_paths],
        test_paths: [...scope.test_paths],
      };
    }
  }
  return {
    accepted_plan_ref: acceptedPlanRef,
    accepted_plan_digest: expectedPlanDigest,
    git_basis_head: gitBasisHead,
    task_execution_scopes,
  };
}

/** Element-wise list equality: the accepted Plan order + classification is the authority. */
function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

/** Closed single-input field set of `projectAcceptedPlanJitReadSet`. */
const ACCEPTED_PLAN_JIT_PROJECTION_FIELDS: readonly string[] = [
  'gitRoot',
  'acceptedPlanRef',
  'expectedPlanDigest',
  'gitBasisHead',
  'taskId',
  'candidateJitReadSet',
];

/** Closed input of the accepted-Plan → JIT exact scope projection. */
export interface AcceptedPlanJitProjectionInput {
  readonly gitRoot: string;
  readonly acceptedPlanRef: string;
  readonly expectedPlanDigest: string;
  readonly gitBasisHead: string;
  readonly taskId: string;
  readonly candidateJitReadSet: unknown;
}

/** Exact-scope projection: the accepted classification plus the SAME validated JIT Read Set. */
export interface AcceptedPlanJitProjection {
  readonly accepted_plan_ref: string;
  readonly accepted_plan_digest: string;
  readonly git_basis_head: string;
  readonly task_id: string;
  readonly execution_scope: AcceptedPlanTaskExecutionScope;
  readonly jit_read_set: JitReadSet;
  readonly jit_send_content: Record<string, unknown>;
}

/**
 * Project the accepted Plan's per-Task execution scope into the JIT Read Set
 * (S17-A-T02 / PO-S17-A-04).
 *
 * The entry is the ONLY scope authority the dispatch path needs: it takes the
 * closed single input, resolves the digest-verified accepted Plan blob, takes
 * that Task's declared classification, and constructs + validates the SAME JIT
 * Read Set through the packet family's single-source construct/validate pair
 * (no second parser, no second digest check, no second schema, no general
 * dispatcher). Every mismatch — stale digest, unknown / absent Task scope,
 * another Task's identity, another accepted Plan, or a path list whose
 * classification differs from the accepted Plan (including a candidate that
 * only preserves the UNION) — is a typed no-write raised BEFORE any output, and
 * the failed path never falls back to a stale input (it reads no ambient /
 * fixed path and writes nothing).
 *
 * The caller supplies only the candidate packet; the accepted classification is
 * never an input, so it can never be dictated by the caller.
 */
export function projectAcceptedPlanJitReadSet(input: AcceptedPlanJitProjectionInput): AcceptedPlanJitProjection {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    materializeFail('invalid-field', 'accepted Plan → JIT scope projection requires the closed single input object — no-write');
  }
  const record = input as unknown as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ACCEPTED_PLAN_JIT_PROJECTION_FIELDS.includes(key)) {
      materializeFail('invalid-field', `accepted Plan → JIT scope projection input carries unknown field ${JSON.stringify(key)} — no-write`);
    }
  }
  for (const field of ACCEPTED_PLAN_JIT_PROJECTION_FIELDS) {
    if (record[field] === undefined) {
      materializeFail('invalid-field', `accepted Plan → JIT scope projection input is missing ${JSON.stringify(field)} — no-write`);
    }
  }
  const gitRoot = record.gitRoot;
  if (typeof gitRoot !== 'string' || gitRoot.length === 0) {
    materializeFail('invalid-field', 'accepted Plan → JIT scope projection requires a non-empty canonical project root — no-write');
  }
  const taskId = record.taskId;
  if (typeof taskId !== 'string' || !MES_TASK_ID_RE.test(taskId)) {
    materializeFail('invalid-field', `accepted Plan → JIT scope projection taskId ${JSON.stringify(taskId)} is not a canonical Task id — no-write`);
  }

  // The ONE classification authority: the digest-verified accepted Plan blob.
  const scopes = readAcceptedPlanExecutionScopes({
    gitRoot,
    acceptedPlanRef: record.acceptedPlanRef as string,
    expectedPlanDigest: record.expectedPlanDigest as string,
    gitBasisHead: record.gitBasisHead as string,
  });
  const scope = Object.prototype.hasOwnProperty.call(scopes.task_execution_scopes, taskId)
    ? scopes.task_execution_scopes[taskId]
    : undefined;
  if (scope === undefined) {
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan ${scopes.accepted_plan_ref} exposes no canonical execution_scope for Task ${JSON.stringify(taskId)} — an absent / legacy scope is never guessed or back-filled, no-write`,
    );
  }

  // Construct + validate through the packet family's SINGLE construct/validate
  // pair. A rejection keeps the validator's own typed code in the message.
  let jitSendContent: Record<string, unknown>;
  let jitReadSet: JitReadSet;
  try {
    jitSendContent = constructJitReadSetEnvelope(record.candidateJitReadSet);
    jitReadSet = validateJitReadSetEnvelope(jitSendContent);
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code;
    materializeFail(
      'invalid-field',
      `candidate JIT Read Set failed the single-source packet validation (${typeof code === 'string' ? code : 'unknown'}): ${error instanceof Error ? error.message : String(error)} — no-write`,
    );
  }

  if (jitReadSet.task_id !== taskId) {
    materializeFail(
      'invalid-derived-fact',
      `candidate JIT Read Set task_id ${JSON.stringify(jitReadSet.task_id)} is not the projected Task ${JSON.stringify(taskId)} — no-write`,
    );
  }
  if (jitReadSet.plan_ref !== scopes.accepted_plan_ref) {
    materializeFail(
      'invalid-derived-fact',
      `candidate JIT Read Set plan_ref ${JSON.stringify(jitReadSet.plan_ref)} is not the accepted Plan ${JSON.stringify(scopes.accepted_plan_ref)} — no-write`,
    );
  }
  if (!sameStringList(jitReadSet.allowed_scope.code_paths, scope.code_paths)) {
    materializeFail(
      'invalid-derived-fact',
      `candidate JIT Read Set code_paths ${JSON.stringify([...jitReadSet.allowed_scope.code_paths])} is not the accepted Plan classification ${JSON.stringify([...scope.code_paths])} — a same-union / different-classification path set fails closed, no-write`,
    );
  }
  if (!sameStringList(jitReadSet.allowed_scope.test_paths, scope.test_paths)) {
    materializeFail(
      'invalid-derived-fact',
      `candidate JIT Read Set test_paths ${JSON.stringify([...jitReadSet.allowed_scope.test_paths])} is not the accepted Plan classification ${JSON.stringify([...scope.test_paths])} — a same-union / different-classification path set fails closed, no-write`,
    );
  }

  return {
    accepted_plan_ref: scopes.accepted_plan_ref,
    accepted_plan_digest: scopes.accepted_plan_digest,
    git_basis_head: scopes.git_basis_head,
    task_id: taskId,
    execution_scope: scope,
    jit_read_set: jitReadSet,
    jit_send_content: jitSendContent,
  };
}


// ──────────────────────────────────────────────────────────────────────────
// JIT derivation input mode (S20-A-T01 / PO-S20-A-01 · PO-S20-A-02 · PO-S20-A-03)
//
// The dispatch path no longer asks Brain to transcribe the per-Task static
// fields. This entry (the SAME module, the SAME exact-blob reader, the SAME
// construct/validate pair) derives them from the Task structural range of the
// digest-verified accepted Plan text baseline A, and produces EXACTLY the object
// that passes `validateJitReadSetEnvelope` as the send content.
//
//   - A = the accepted generation's exact Plan blob at its canonical Git basis;
//     B = the lane execution relation (current Work attempt + its Git basis,
//     and the lane worktree the caller will work in). A ≠ B is legal and the
//     two are cross-checked SEPARATELY — B never supplies a static field and the
//     worktree file at the accepted ref is never substituted for A.
//   - Currentness / availability are NOT re-invented here: the entry consumes
//     the existing owners only — `resolvePlanAcceptanceGenerationTips` /
//     `resolveWorkLineageTips` (current accepted generation + current Work
//     attempt), the deterministic token→Work identity rule of
//     `execute.task.start`, and `selectNextReadyTask` (first-ready order +
//     dependency availability + effective outcome).
//   - Any missing single source, duplicate / conflicting field, two-generation
//     ambiguity, stale token or non-first-ready Task yields a typed gap, ZERO
//     JIT and no write: never a partial packet, never a guessed default, never a
//     stale output.
// ──────────────────────────────────────────────────────────────────────────

/** Closed input field set of the accepted-Plan → JIT derivation entry. */
const ACCEPTED_PLAN_JIT_DERIVATION_FIELDS: readonly string[] = [
  'gitRoot',
  'durableFacts',
  'taskId',
  'laneActionToken',
  'gitBasis',
  'replanImpact',
  'callerStaticFields',
];

/**
 * The caller-static fields a legacy dispatch path used to hand-fill. They are
 * still ACCEPTED (a legal closed input key) and never read: the derived content
 * comes exclusively from A, so an inconsistent or absent caller value can never
 * reach the send content.
 */
const ACCEPTED_PLAN_JIT_DERIVATION_REQUIRED_FIELDS: readonly string[] = [
  'gitRoot',
  'durableFacts',
  'taskId',
  'laneActionToken',
  'gitBasis',
];

/** Canonical per-Task write-scope classification of the DERIVED JIT Read Set. */
export interface AcceptedPlanJitDerivedScope {
  readonly code_paths: readonly string[];
  readonly test_paths: readonly string[];
  readonly forbidden_paths: readonly string[];
}

/** Per-Task static fields as parsed from the accepted Plan's Task structural range. */
export interface AcceptedPlanJitDerivedStaticFields {
  readonly task_goal: string;
  readonly done_criteria: readonly string[];
  readonly stop_conditions: readonly string[];
  readonly required_skills: readonly string[];
  readonly code_anchors: readonly string[];
  readonly authority_refs: readonly string[];
}

/**
 * Durable MES fact set the derivation reads. Typed through the EXISTING owner's
 * own parameter so this module names no second durable-shape alias.
 */
export type AcceptedPlanJitDerivationDurableFacts = Parameters<typeof resolveCurrentOpenCycle>[1];

/**
 * Accepted-generation binding the Work-tip owner requires — derived from that
 * owner's own signature (no second binding shape is named here).
 */
type AcceptedGenerationBinding = Parameters<typeof resolveCurrentWorkTip>[4];

/**
 * The derivation's own event-kind tag. The three shared owners
 * (`resolveCurrentOpenCycle` / `resolveCurrentAcceptedGeneration` /
 * `resolveCurrentWorkTip`) compose their typed failure message from it; it never
 * changes a decision, and `execute.task.start` passes its own tag through the
 * SAME owners.
 */
const DERIVE_EVENT_KIND = 'accepted-plan.jit-derive';

/** Closed input of the accepted-Plan → JIT derivation entry (S20-A-T01). */
export interface AcceptedPlanJitDerivationInput {
  /** Canonical project root (READ basis for the exact accepted blob). */
  readonly gitRoot: string;
  /** Durable MES facts of the current relation (read-only). */
  readonly durableFacts: AcceptedPlanJitDerivationDurableFacts;
  /** Canonical Task id the dispatch intends to start. */
  readonly taskId: string;
  /** Lane action token of the current Work attempt (never durable). */
  readonly laneActionToken: string;
  /** Execution basis B: the lane Git basis the Work attempt was started on. */
  readonly gitBasis: { readonly head: string; readonly branch: string; readonly worktree: string };
  /** RAW reliable-impact input for an older accepted generation (passed through). */
  readonly replanImpact?: unknown;
  /** Legacy caller-filled static fields: accepted, never used. */
  readonly callerStaticFields?: unknown;
}

/** Derived JIT: the accepted Plan identity, the derivation, and the send content. */
export interface AcceptedPlanJitDerivation {
  readonly accepted_plan_ref: string;
  readonly accepted_plan_digest: string;
  readonly git_basis_head: string;
  readonly task_id: string;
  readonly work_id: string;
  readonly execution_scope: AcceptedPlanJitDerivedScope;
  readonly static_fields: AcceptedPlanJitDerivedStaticFields;
  readonly jit_read_set: JitReadSet;
  readonly jit_send_content: Record<string, unknown>;
}

function requireDerivedText(taskId: string, field: string, value: string | undefined, acceptedPlanRef: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan task ${JSON.stringify(taskId)} declares no ${field} in its structural range (${acceptedPlanRef}) — a missing single source yields NO JIT, no-write`,
    );
  }
  return value.trim();
}

function requireDerivedList(
  taskId: string,
  field: string,
  value: readonly string[] | undefined,
  acceptedPlanRef: string,
): readonly string[] {
  if (value === undefined || value.length === 0) {
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan task ${JSON.stringify(taskId)} declares no ${field} in its structural range (${acceptedPlanRef}) — a missing single source yields NO JIT, no-write`,
    );
  }
  return [...value];
}

/** Deterministic token → Work identity rule of `execute.task.start` (same formula, same inputs). */
function laneWorkTag(parts: readonly string[]): string {
  return createHash('sha256').update(Buffer.from(canonicalStringify(parts), 'utf8')).digest('hex');
}

/**
 * Derive the complete per-Task JIT Read Set from the accepted Plan text
 * baseline A (S20-A-T01).
 *
 * @returns the derived static fields, the canonical execution scope, and the
 *   construct/validate pair's output: `jit_send_content` IS the object that
 *   passed `validateJitReadSetEnvelope` (canonical byte-equal to `jit_read_set`).
 * @throws {MesMaterializationError} typed no-write on any fail-closed condition;
 *   the failed path produces no packet and writes nothing.
 */
export function deriveAcceptedPlanJitReadSet(input: AcceptedPlanJitDerivationInput): AcceptedPlanJitDerivation {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    materializeFail('invalid-field', 'accepted Plan → JIT derivation requires the closed single input object — no-write');
  }
  const record = input as unknown as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ACCEPTED_PLAN_JIT_DERIVATION_FIELDS.includes(key)) {
      materializeFail('invalid-field', `accepted Plan → JIT derivation input carries unknown field ${JSON.stringify(key)} — no-write`);
    }
  }
  for (const field of ACCEPTED_PLAN_JIT_DERIVATION_REQUIRED_FIELDS) {
    if (record[field] === undefined) {
      materializeFail('invalid-field', `accepted Plan → JIT derivation input is missing ${JSON.stringify(field)} — no-write`);
    }
  }

  const gitRoot = record.gitRoot;
  if (typeof gitRoot !== 'string' || gitRoot.length === 0) {
    materializeFail('invalid-field', 'accepted Plan → JIT derivation requires a non-empty canonical project root — no-write');
  }
  const durableFacts = record.durableFacts;
  if (!Array.isArray(durableFacts)) {
    materializeFail('invalid-field', 'accepted Plan → JIT derivation requires the durable MES fact array — no-write');
  }
  const taskId = record.taskId;
  if (typeof taskId !== 'string' || !MES_TASK_ID_RE.test(taskId)) {
    materializeFail('invalid-field', `accepted Plan → JIT derivation taskId ${JSON.stringify(taskId)} is not a canonical Task id — no-write`);
  }
  const laneActionToken = record.laneActionToken;
  if (typeof laneActionToken !== 'string' || laneActionToken.length === 0) {
    materializeFail('invalid-field', 'accepted Plan → JIT derivation requires the lane action token — no-write');
  }
  const basisRecord = record.gitBasis;
  if (typeof basisRecord !== 'object' || basisRecord === null || Array.isArray(basisRecord)) {
    materializeFail('invalid-field', 'accepted Plan → JIT derivation gitBasis must be a closed { head, branch, worktree } object — no-write');
  }
  const basis = basisRecord as unknown as Record<string, unknown>;
  if (
    typeof basis.head !== 'string' ||
    !/^[0-9a-f]{40}$/.test(basis.head) ||
    typeof basis.branch !== 'string' ||
    basis.branch.length === 0 ||
    typeof basis.worktree !== 'string' ||
    basis.worktree.length === 0
  ) {
    materializeFail('invalid-field', 'accepted Plan → JIT derivation gitBasis must carry a 40-hex head, a branch and a worktree — no-write');
  }
  const laneBasis = { head: basis.head, branch: basis.branch, worktree: basis.worktree };

  // `callerStaticFields` / `replanImpact` are the only remaining input fields and
  // are handled below: the former is NEVER read (A is the only static source).
  const replanImpact = record.replanImpact === undefined ? undefined : (record.replanImpact as ClassifySliceProofImpactInput);

  // Stage / Slice derive from the canonical task id (same rule as task.start).
  const sliceId = taskId.slice(0, taskId.lastIndexOf('-'));
  const stageId = sliceId.slice(0, sliceId.indexOf('-'));

  // (1)–(3) Currentness / availability are NOT re-invented here. The SAME three
  // shared owners `execute.task.start` calls resolve, in the same order and from
  // the same durable facts: the current open cycle, the current accepted
  // generation of (stage, cycle), and — after the Task is admitted by the
  // accepted Plan — the current Work attempt of that lane. A closed / multiple /
  // absent cycle, a cohort with no accepted generation, and a missing Work
  // attempt therefore fail from the SHARED owner (same class, same cause), never
  // from a second selection rule, pointer or newest-wins computation. A closed
  // cycle never falls back to the accepted generation or Work tip that belonged
  // to it.
  const cycle = resolveCurrentOpenCycle(DERIVE_EVENT_KIND, durableFacts);
  const generation = resolveCurrentAcceptedGeneration(DERIVE_EVENT_KIND, durableFacts, stageId, cycle);
  const acceptedBindingOrUndefined = generation.plan_binding;
  if (acceptedBindingOrUndefined === undefined || acceptedBindingOrUndefined.binding_stage !== 'accepted') {
    materializeFail(
      'binding-mismatch',
      `accepted Plan → JIT derivation accepted generation ${JSON.stringify(generation.fact_id)} carries no accepted Plan binding — no JIT, no-write`,
    );
  }
  const acceptedBinding = acceptedBindingOrUndefined;
  const acceptedPlanRef = acceptedBinding.accepted_plan_ref;
  const planDigest = acceptedBinding.plan_digest;
  const verificationResultRef = acceptedBinding.verification_result_ref;
  if (typeof acceptedPlanRef !== 'string' || typeof planDigest !== 'string' || !/^[0-9a-f]{64}$/.test(planDigest)) {
    materializeFail(
      'binding-mismatch',
      `accepted generation ${JSON.stringify(generation.fact_id)} carries no accepted_plan_ref / 64-hex plan_digest — no JIT, no-write`,
    );
  }
  const gitBasisHead = generation.git_basis?.head;
  if (typeof gitBasisHead !== 'string' || !/^[0-9a-f]{40}$/.test(gitBasisHead)) {
    materializeFail(
      'binding-mismatch',
      `accepted generation ${JSON.stringify(generation.fact_id)} carries no canonical Git basis — no JIT, no-write`,
    );
  }

  // A: the digest-verified exact accepted Plan blob at its canonical Git basis,
  // parsed by the ONE bounded reader (never the lane worktree, a candidate copy
  // or the working tree at the same ref).
  const slices = readVerifiedAcceptedPlanSlices({
    gitRoot,
    acceptedPlanRef,
    expectedPlanDigest: planDigest,
    gitBasisHead,
  });
  const graph = mintAcceptedPlanGraph(slices, acceptedPlanRef, planDigest, gitBasisHead);

  if (!graph.task_ids.includes(taskId)) {
    materializeFail(
      'binding-mismatch',
      `accepted Plan → JIT derivation Task ${JSON.stringify(taskId)} is not in the current accepted Plan graph — no JIT, no-write`,
    );
  }
  if (graph.task_obligations[taskId]?.obligation_state === 'EXISTING_SEAM') {
    materializeFail(
      'binding-mismatch',
      `accepted Plan → JIT derivation Task ${JSON.stringify(taskId)} is an EXISTING_SEAM obligation proven on the current code reality — no implementation lane, no JIT, no-write`,
    );
  }

  // (4) The current Work attempt of THIS lane — the SAME shared owner
  // `execute.task.start` calls, with the same arguments (stage, slice and the
  // accepted binding of the current generation).
  const workTip = resolveCurrentWorkTip(
    DERIVE_EVENT_KIND,
    durableFacts,
    stageId,
    sliceId,
    acceptedBinding as unknown as AcceptedGenerationBinding,
  );
  const workId = workTip.work_id;
  if (typeof workId !== 'string' || workId.length === 0) {
    materializeFail(
      'binding-mismatch',
      `accepted Plan → JIT derivation current Work attempt ${JSON.stringify(workTip.fact_id)} carries no work identity — no JIT, no-write`,
    );
  }

  // Lane action token currency: the token is NOT durable, the Work identity
  // embeds it deterministically (the SAME rule and the SAME inputs as
  // `execute.task.start`, including the current open cycle).
  const expectedWorkId = `mes:work:${stageId}:${sliceId}:${laneWorkTag([
    stageId,
    sliceId,
    cycle,
    verificationResultRef,
    laneActionToken,
  ])}`;
  if (workId !== expectedWorkId) {
    materializeFail(
      'binding-mismatch',
      `accepted Plan → JIT derivation lane action token does not resolve to the current Work attempt (stale token / non-current lane) — no JIT, no-write`,
    );
  }

  // B (execution relation) is checked SEPARATELY from A: the submitted lane Git
  // basis must be exactly the current Work attempt's basis. The lane worktree
  // never substitutes for the accepted Plan.
  const workBasis = workTip.git_basis;
  if (
    workBasis === undefined ||
    workBasis.head !== laneBasis.head ||
    workBasis.branch !== laneBasis.branch ||
    workBasis.worktree !== laneBasis.worktree
  ) {
    materializeFail(
      'binding-mismatch',
      'accepted Plan → JIT derivation execution basis does not equal the current Work lane basis — the lane worktree never substitutes for the accepted Plan, no JIT, no-write',
    );
  }

  // (6) first-ready order + dependency availability: the ONE successor-barrier
  // owner (`execute.task.start` uses the same call).
  const sliceTasks = graph.task_ids.filter((id) => id.slice(0, id.lastIndexOf('-')) === sliceId);
  if (!sliceTasks.includes(taskId)) {
    materializeFail(
      'binding-mismatch',
      `accepted Plan → JIT derivation Task ${JSON.stringify(taskId)} does not belong to slice ${JSON.stringify(sliceId)} of the accepted Plan graph — no JIT, no-write`,
    );
  }
  // The accepted Plan graph's OWN dependency edge set of THIS Task is the single
  // machine source of `dependency_outputs`: an empty edge set is a decided
  // "no declared dependency" ([]), never a failure to resolve anything.
  const declaredDependenciesOf = (id: string): readonly string[] =>
    graph.edges.filter((edge) => edge.kind === 'dependency' && edge.from === id).map((edge) => edge.to);
  const declaredDependencyTaskIds = declaredDependenciesOf(taskId);
  const taskOrder = sliceTasks.map((id) => ({ taskId: id, dependsOnTaskIds: declaredDependenciesOf(id) }));
  let firstReady: string[] = [];
  try {
    firstReady = selectNextReadyTask({
      sliceId,
      taskOrder,
      durableFacts,
      binding: {
        accepted_plan_ref: acceptedPlanRef,
        plan_digest: planDigest,
        work_id: workId,
        git_basis: workBasis,
      },
      taskObligations: graph.task_obligations,
      gitRoot,
      replanImpact,
    });
  } catch (error) {
    if (error instanceof SuccessorBarrierError && error.code === 'RESULT_BINDING_MISMATCH') {
      materializeFail(
        'binding-mismatch',
        `accepted Plan → JIT derivation ready-task oracle rejected a stale / misbound accepted outcome: ${error.message} — no JIT, no-write`,
      );
    }
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan → JIT derivation ready-task oracle failed: ${error instanceof Error ? error.message : String(error)} — no JIT, no-write`,
    );
  }
  if (firstReady.length === 0 || firstReady[0] !== taskId) {
    materializeFail(
      'binding-mismatch',
      `accepted Plan → JIT derivation Task ${JSON.stringify(taskId)} is not the first dependency-ready Task of the accepted-Plan stable order (first-ready: ${JSON.stringify(firstReady[0] ?? '(none)')}) — no JIT, no-write`,
    );
  }

  // (6b) `dependency_outputs` is DERIVED from the current execution relation,
  // never transcribed and never defaulted. Each DECLARED dependency of this
  // Task (the accepted Plan graph's own dependency edge set, resolved above)
  // contributes exactly the evidence refs the ONE dependency-satisfaction
  // implementation actually re-read for it — the SAME call the first-ready
  // oracle above just made, so "is the dependency satisfied" and "which
  // evidence proves it" can never be two computations:
  //
  //   - a durably accepted new-implementation predecessor ⇒ its effective
  //     outcome's re-readable acceptance evidence ref (the durable Result ref);
  //   - an accepted-Plan `EXISTING_SEAM` ⇒ that obligation's own
  //     `verification_refs` (no Work/Task/Result completion history is ever
  //     fabricated for reuse).
  //
  // Any declared dependency without a proven, re-readable ref is a typed gap
  // with zero JIT and no write — an unresolved dependency is NEVER written as
  // `[]` (that value only ever comes from an EMPTY declared edge set).
  const dependencyOutputs: string[] = [];
  for (const dependencyTaskId of declaredDependencyTaskIds) {
    let evidenceRefs: readonly string[];
    try {
      const evidence = resolveDependencyEvidenceInConsumerBasis({
        dependencyTaskId,
        durableFacts,
        acceptedPlanRef,
        planDigest,
        consumerBasis: { head: workBasis.head, worktree: workBasis.worktree },
        obligations: graph.task_obligations,
        gitRoot,
        replanImpact,
      });
      if (!evidence.satisfied || evidence.evidence_refs.length === 0) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan → JIT derivation declared dependency ${JSON.stringify(dependencyTaskId)} of Task ${JSON.stringify(taskId)} yields no re-readable acceptance evidence in this consumer basis — no JIT, no-write`,
        );
      }
      evidenceRefs = evidence.evidence_refs;
    } catch (error) {
      if (error instanceof MesMaterializationError) throw error;
      materializeFail(
        'invalid-derived-fact',
        `accepted Plan → JIT derivation dependency evidence for ${JSON.stringify(dependencyTaskId)} failed: ${error instanceof Error ? error.message : String(error)} — no JIT, no-write`,
      );
    }
    for (const ref of evidenceRefs) {
      if (typeof ref !== 'string' || ref.length === 0) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan → JIT derivation dependency ${JSON.stringify(dependencyTaskId)} yielded a non-string evidence ref — no JIT, no-write`,
        );
      }
      dependencyOutputs.push(ref);
    }
  }
  // (7) The Task structural range of A is the ONLY source of the static fields.
  const owningSlice = slices.find((slice) => slice.tasks.some((task) => task.task === taskId));
  if (owningSlice === undefined) {
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan ${acceptedPlanRef} exposes no Task structural range for ${JSON.stringify(taskId)} — no JIT, no-write`,
    );
  }
  const task = owningSlice.tasks.find((entry) => entry.task === taskId)!;
  const scope = task.execution_scope;
  if (scope === undefined) {
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan task ${JSON.stringify(taskId)} declares no canonical execution_scope (${acceptedPlanRef}) — an absent / legacy scope is never guessed or back-filled, no JIT, no-write`,
    );
  }
  const staticFields: AcceptedPlanJitDerivedStaticFields = {
    task_goal: requireDerivedText(taskId, 'goal', task.goal, acceptedPlanRef),
    done_criteria: [requireDerivedText(taskId, 'done', task.done, acceptedPlanRef)],
    stop_conditions: [requireDerivedText(taskId, 'stop', task.stop, acceptedPlanRef)],
    required_skills: requireDerivedList(taskId, 'required_skills', task.required_skills, acceptedPlanRef),
    code_anchors: requireDerivedList(taskId, 'code_anchors', task.code_anchors, acceptedPlanRef),
    authority_refs: requireDerivedList(
      taskId,
      'authority_refs',
      task.authority_refs ?? owningSlice.authority_refs,
      acceptedPlanRef,
    ),
  };
  const derivedScope: AcceptedPlanJitDerivedScope = {
    code_paths: [...scope.code_paths],
    test_paths: [...scope.test_paths],
    forbidden_paths: [...(scope.forbidden_paths ?? [])],
  };

  // (8) The send content IS the construct/validate pair's object. The derived
  // content is built in exactly the canonical JIT field set; the runtime
  // protected-path / list / disjointness rules stay with the validator (never
  // copied here and never relaxed).
  const jitContent: Record<string, unknown> = {
    execution_mode: 'NORMAL',
    task_id: taskId,
    task_goal: staticFields.task_goal,
    plan_ref: acceptedPlanRef,
    authority_refs: [...staticFields.authority_refs],
    code_anchors: [...staticFields.code_anchors],
    allowed_scope: {
      code_paths: derivedScope.code_paths,
      test_paths: derivedScope.test_paths,
      forbidden_paths: derivedScope.forbidden_paths,
    },
    dependency_outputs: dependencyOutputs,
    done_criteria: [...staticFields.done_criteria],
    stop_conditions: [...staticFields.stop_conditions],
    required_skills: [...staticFields.required_skills],
    actionToken: laneActionToken,
  };

  let jitSendContent: Record<string, unknown>;
  let jitReadSet: JitReadSet;
  try {
    jitSendContent = constructJitReadSetEnvelope(jitContent);
    jitReadSet = validateJitReadSetEnvelope(jitSendContent);
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code;
    materializeFail(
      'invalid-field',
      `derived JIT Read Set failed the single-source packet validation (${typeof code === 'string' ? code : 'unknown'}): ${error instanceof Error ? error.message : String(error)} — no JIT, no-write`,
    );
  }
  // Same-source invariant: the send content and the validated object are ONE
  // object (canonical string byte equality), never two projections.
  if (canonicalStringify(jitSendContent) !== canonicalStringify(jitReadSet)) {
    materializeFail('invalid-derived-fact', 'derived JIT send content is not the validated JIT Read Set object — no JIT, no-write');
  }

  return {
    accepted_plan_ref: acceptedPlanRef,
    accepted_plan_digest: planDigest,
    git_basis_head: gitBasisHead,
    task_id: taskId,
    work_id: workId,
    execution_scope: derivedScope,
    static_fields: staticFields,
    jit_read_set: jitReadSet,
    jit_send_content: jitSendContent,
  };
}
/** Convenience guard: human-readable git root for the reader. */
export function assertGitRootPresent(root: string): string {
  if (typeof root !== 'string' || root.length === 0) {
    materializeFail('unreadable', 'accepted-Plan graph reader requires a non-empty canonical project root — no-write');
  }
  return path.resolve(root);
}