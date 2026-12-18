/**
 * @proofloop/runtime — bounded accepted-Plan execution-graph reader
 * (ADR-026 / E2E-33 / STATIC-41, .agents/contracts/brain/automation/runtime.md#/entities/mes-binding-critical-identity / §2.2.2,
 * .agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-succession).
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
  buildSlicePrerequisitePlanProjection,
  planTaskObligationsOf,
  resolveDependencyEvidenceInConsumerBasis,
  resolveSlicePrerequisitesInConsumerBasis,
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
import {
  PLAN_PROOF_ENTITY_FIELDS,
  type PlanProofEntityField,
  type PlanProofEntityKind,
} from './plan-entity-fields';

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
 * and never proves the exact accepted Plan blob (.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read / §4.3 /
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
  /**
   * Slice-declared `goal` text, folded exactly as the grammar declares it
   * (S93-H-T01). Consumed by the narrow carry leg's obligation fingerprint; an
   * undeclared goal stays absent and is never synthesized.
   */
  readonly goal?: string;
  /**
   * Slice-declared `depends_on` entries in declaration order, duplicates kept
   * (S93-H-T01). Consumed by the narrow carry leg's obligation fingerprint; the
   * execution graph itself never derives Slice-level scheduling from it.
   */
  readonly depends_on?: readonly string[];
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
  /**
   * Declared `execution_scope.kind` (S93-H-T01), retained verbatim so the
   * narrow carry leg's obligation fingerprint covers it. Undeclared stays
   * absent — never back-filled with a guess.
   */
  readonly kind?: string;
  readonly code_paths: readonly string[];
  readonly test_paths: readonly string[];
  readonly forbidden_paths?: readonly string[];
}
interface ExecGraphTask {
  readonly task: string;
  readonly dependencies: readonly string[];
  readonly blocked_by?: readonly string[];
  /** (S133-A-T01) raw declaration presence before normalization: a declared empty list stays distinguishable from an absent field. */
  readonly dependencies_declared?: boolean;
  readonly blocked_by_declared?: boolean;
  readonly dependencies_field?: string;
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

/** Closed Task-level obligation state set (.agents/contracts/brain/automation/planning-owner.md#/entities/thin-plan-machine-contract / §4.1.1). */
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
 * backticks (.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read). An unquoted value is returned trimmed as-is.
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
 * item (.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read). A block entry carries its root-bound seam ref(s)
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
    dependencies_declared?: boolean;
    blocked_by_declared?: boolean;
    dependencies_field?: string;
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
      // The declared `kind` is retained VERBATIM (S93-H-T01) for the narrow
      // carry leg's obligation fingerprint; an absent declaration stays absent.
      ...(rawScope.kind !== undefined ? { kind: rawScope.kind } : {}),
      code_paths: rawScope.code_paths,
      test_paths: rawScope.test_paths,
      ...(rawScope.forbidden_paths !== undefined ? { forbidden_paths: rawScope.forbidden_paths } : {}),
    };
  }
  return {
    task: task.task,
    dependencies: task.dependencies,
    ...(task.blocked_by !== undefined ? { blocked_by: task.blocked_by } : {}),
    ...(task.dependencies_declared === true ? { dependencies_declared: true } : {}),
    ...(task.dependencies_field !== undefined ? { dependencies_field: task.dependencies_field } : {}),
    ...(task.blocked_by_declared === true ? { blocked_by_declared: true } : {}),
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
  let currentSlice: { slice: string; authority_refs?: string[]; goal?: string; depends_on?: string[] } | null = null;
  let sliceTasks: ExecGraphTask[] = [];
  let currentTask: {
    task: string;
    dependencies: string[];
    blocked_by?: string[];
    dependencies_declared?: boolean;
    blocked_by_declared?: boolean;
    dependencies_field?: string;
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
  // S91-D-T01 (PO-S91-D-01): the structural level of a line is decided by its
  // ACTUAL indent against the open Slice / Task declaration — never by "a Task
  // happens to be open". A Slice-level field written after `tasks:` (4-space
  // indent in the canonical grammar) is still Slice-level.
  let currentSliceIndent: number | null = null;
  let currentTaskIndent: number | null = null;
  // Open Slice-level `depends_on` block list (S93-H-T01: retained in
  // declaration order for the narrow carry leg's obligation fingerprint; the
  // reader still derives no Slice-level scheduling from it) and the open
  // Slice-level `goal` plain-scalar folding block.
  let sliceDependsOnIndent: number | null = null;
  let sliceGoalIndent: number | null = null;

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

  /** Declared indentation of the open Slice's own mapping keys (`- slice:` + 2). */
  const sliceFieldIndent = (): number | null => (currentSliceIndent === null ? null : currentSliceIndent + 2);
  /** Whether one line's indent places it in the open Slice's structural level. */
  const sliceOwnsLine = (lineIndent: number): boolean => {
    if (currentTask === null) return true;
    const fieldIndent = sliceFieldIndent();
    return fieldIndent !== null && lineIndent <= fieldIndent;
  };
  /**
   * S91-D-T01 (PO-S91-D-01 / contracts §4.1 + §4.1.1): the closed framework
   * grammar NEVER silently drops a structural line. An unconsumed field / list
   * item at (or shallower than) the open Task's own declaring indent is a typed
   * no-write naming the line, its indent and its Slice/Task range. Lines DEEPER
   * than the Task declaration stay tolerated: they belong to that Task's
   * structural range, which is also where retained accepted Plans carry
   * annotations this reader does not project (fields §4.1 already declares
   * dead / non-schema by name in its own owner text).
   */
  const rejectUnconsumedStructuralLine = (lineTrimmed: string, lineIndent: number): void => {
    const keyMatch = /^([A-Za-z0-9_]+):/.exec(lineTrimmed);
    const isListItem = /^-\s/.test(lineTrimmed);
    if (keyMatch === null && !isListItem) return;
    if (currentTask !== null && currentTaskIndent !== null && lineIndent > currentTaskIndent) return;
    const sliceForLine = currentSlice === null ? '(none)' : currentSlice.slice;
    const subject =
      keyMatch === null
        ? `structural list item ${JSON.stringify(lineTrimmed)}`
        : `structural field ${JSON.stringify(keyMatch[1])}`;
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan ${subject} at indent ${lineIndent} inside slice ${JSON.stringify(sliceForLine)}${currentTask !== null ? ` after task ${JSON.stringify(currentTask.task)}` : ''} is not consumed by any framework-grammar structural level (${acceptedPlanRef}) — a misindented / unconsumed semantic line is never dropped silently, no-write`
    );
  };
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
        ...(currentSlice.goal !== undefined ? { goal: currentSlice.goal } : {}),
        ...(currentSlice.depends_on !== undefined ? { depends_on: currentSlice.depends_on } : {}),
      });
    }
    sliceTasks = [];
    sliceAuthorityRefsIndent = null;
    currentSliceIndent = null;
    currentTaskIndent = null;
    sliceDependsOnIndent = null;
    sliceGoalIndent = null;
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
        currentSlice === null
          ? new Set<string>()
          : sliceOwnsLine(indent)
            ? SLICE_EXEC_KEYS
            : currentTask !== null
              ? TASK_EXEC_KEYS
              : new Set<string>();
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
      currentSliceIndent = indent;
      currentTask = null;
      currentTaskIndent = null;
      sliceDependsOnIndent = null;
      sliceGoalIndent = null;
      expectingTaskDepBlock = false;
      expectingTaskBlockedBlock = false;
      expectingTaskVerificationBlock = false;
      continue;
    }
    if (currentSlice === null) continue;

    // S91-D-T01 (PO-S91-D-01): decide this line's structural level from its
    // ACTUAL indent against the open Slice, not from whether a Task is open.
    const sliceOwned = sliceOwnsLine(indent);

    // The canonical Slice `goal` is a declared Slice key (S93-H-T01): its exact
    // text is retained for the narrow carry leg's obligation fingerprint, so a
    // closed grammar line is neither silently dropped nor misread by the
    // catch-all below. A plain scalar folds MORE-INDENTED continuation lines
    // into ONE value (YAML plain-scalar folding); a second declaration does not
    // open another folding block (the first declared value stays authoritative).
    const sliceGoalMatch = /^goal:\s*(.*)$/.exec(trimmed);
    if (sliceOwned && sliceGoalMatch !== null) {
      if (currentSlice.goal === undefined) {
        currentSlice.goal = sliceGoalMatch[1].trim();
        sliceGoalIndent = indent;
      } else {
        sliceGoalIndent = null;
      }
      continue;
    }
    if (sliceGoalIndent !== null) {
      if (
        indent > sliceGoalIndent &&
        !/^[A-Za-z0-9_]+:/.test(trimmed) &&
        !/^-\s/.test(trimmed) &&
        (currentTask === null || (currentTaskIndent !== null && indent <= currentTaskIndent))
      ) {
        currentSlice.goal = `${currentSlice.goal ?? ''} ${trimmed}`.trim();
        continue;
      }
      sliceGoalIndent = null;
    }
    // The canonical Slice `depends_on` is a declared Slice key this reader
    // retains in DECLARATION ORDER with duplicates kept (S93-H-T01 narrow carry
    // leg obligation fingerprint; the execution graph never derives Slice-level
    // scheduling from it). Consuming it at the Slice level regardless of
    // position is what converges the former position-dependent outcome
    // ("silently ignored before `tasks:` / hard rejected after it") onto ONE
    // predictable result. An empty value opens a block list.
    const sliceDependencyMatch = /^depends_on:\s*(.*)$/.exec(trimmed);
    if (sliceOwned && sliceDependencyMatch !== null) {
      const sliceDependencyRaw = stripTrailingYamlComment(sliceDependencyMatch[1].trim());
      if (sliceDependencyRaw.length === 0) {
        currentSlice.depends_on = currentSlice.depends_on ?? [];
        sliceDependsOnIndent = indent;
      } else {
        const sliceDependencyInline = parseInlineArray(sliceDependencyRaw);
        if (sliceDependencyInline === undefined) {
          materializeFail(
            'invalid-derived-fact',
            `candidate Plan ${acceptedPlanRef} Slice ${JSON.stringify(currentSlice.slice)} depends_on must be a block list or an inline array; non-array YAML scalar ${JSON.stringify(sliceDependencyRaw)} is refused (depends_on field) — no-write`,
          );
        }
        currentSlice.depends_on = currentSlice.depends_on ?? [];
        currentSlice.depends_on.push(...sliceDependencyInline);
        sliceDependsOnIndent = null;
      }
      continue;
    }
    if (sliceDependsOnIndent !== null) {
      if (
        indent > sliceDependsOnIndent &&
        /^-\s+/.test(trimmed) &&
        !/^-\s+(?:task|slice):/.test(trimmed) &&
        (currentTask === null || (currentTaskIndent !== null && indent <= currentTaskIndent))
      ) {
        const sliceDependencyItem = stripTrailingYamlComment(trimmed.replace(/^-\s+/, '')).trim();
        if (sliceDependencyItem.length > 0) {
          currentSlice.depends_on = currentSlice.depends_on ?? [];
          currentSlice.depends_on.push(sliceDependencyItem);
        }
        continue;
      }
      sliceDependsOnIndent = null;
    }
    // (S20-A-T01) Slice-level declared stable authority refs: declared ONCE per
    // Slice and inherited verbatim by every Task of that Slice (the Task-range
    // Authority source). A duplicate declaration / malformed value fails closed.
    const sliceAuthorityMatch = /^authority_refs:\s*(.*)$/.exec(trimmed);
    if (sliceOwned && sliceAuthorityMatch !== null) {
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
    if (sliceAuthorityRefsIndent !== null) {
      if (
        indent > sliceAuthorityRefsIndent &&
        /^-\s+/.test(trimmed) &&
        !/^-\s+(?:task|slice):/.test(trimmed) &&
        (currentTask === null || (currentTaskIndent !== null && indent <= currentTaskIndent))
      ) {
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
      currentTask = { task: match[1], dependencies: [], dependencies_declared: false, blocked_by_declared: false };
      currentTaskIndent = indent;
      expectingTaskDepBlock = false;
      expectingTaskBlockedBlock = false;
      expectingTaskVerificationBlock = false;
      continue;
    }
    if (currentTask === null) {
      rejectUnconsumedStructuralLine(trimmed, indent);
      continue;
    }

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
      currentTask.dependencies_declared = true;
      currentTask.dependencies_field = 'dependencies';
      continue;
    }
    if (/^blocked_by:\s*$/.test(trimmed) && indent >= 6) {
      expectingTaskBlockedBlock = true;
      expectingTaskDepBlock = false;
      expectingTaskVerificationBlock = false;
      currentTask.blocked_by = [];
      currentTask.blocked_by_declared = true;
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
        if (key === 'dependencies') {
          currentTask.dependencies = items;
          currentTask.dependencies_declared = true;
          currentTask.dependencies_field = 'dependencies';
        } else {
          currentTask.blocked_by = items;
          currentTask.blocked_by_declared = true;
        }
      }
      expectingTaskDepBlock = false;
      expectingTaskBlockedBlock = false;
      expectingTaskVerificationBlock = false;
      continue;
    }
    // S91-D-T01 (PO-S91-D-01): the Task-level catch-all. A structural line in an
    // open Task's range that no branch consumed and that sits at/above the Task
    // declaring indent is misplaced evidence — never a silent drop.
    rejectUnconsumedStructuralLine(trimmed, indent);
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
function parseLegacyGraph(text: string, acceptedPlanRef: string, deferTaskEdgeFields = false): readonly ExecGraphSlice[] {
  const slices: ExecGraphSlice[] = [];
  let currentSlice: string | null = null;
  let currentTask: {
    task: string;
    dependencies: string[];
    dependencies_declared?: boolean;
    dependencies_field?: string;
    blocked_by?: string[];
    blocked_by_declared?: boolean;
    obligation_state?: string;
    verification_refs?: string[];
  } | null = null;
  let pendingTasks: ExecGraphTask[] = [];

  // Indentation of the Task-level `verification_refs` field that opened an
  // indented bullet block, or null when no such block is open (.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read).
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
        // not silently dropped (.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read: typed no-write).
        materializeFail('invalid-derived-fact', `accepted Plan legacy grammar declares task ${JSON.stringify(heading.id)} outside an active Slice (${acceptedPlanRef}) — no-write`);
      }
      pushTask();
      currentTask = { task: heading.id, dependencies: [] };
      continue;
    }

    // Ordinary Markdown heading → Markdown hierarchy scope transition
    // (.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read): ordinary `#`/`##`/`###` exit the Task scope AND the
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
        currentTask.dependencies_declared = true;
        currentTask.dependencies_field = 'depends_on';
        continue;
      }
      const items = value.split(/[、，,;\s]+/).map((item) => item.trim()).filter((item) => item.length > 0);
      for (const item of items) {
        if (!MES_TASK_ID_RE.test(item)) {
          materializeFail('invalid-derived-fact', `accepted Plan legacy depends_on item ${JSON.stringify(item)} is not a canonical task id (${acceptedPlanRef})`);
        }
      }
      currentTask.dependencies = items;
      currentTask.dependencies_declared = true;
      currentTask.dependencies_field = 'depends_on';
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
        // Retained legacy indented bullet block (.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read): the field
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

    const execField = /^[-*]\s+`?([A-Za-z0-9_]+)`?\s*[：:]/.exec(line);
    if (deferTaskEdgeFields && execField && (execField[1] === 'dependencies' || execField[1] === 'blocked_by')) {
      if (execField[1] === 'dependencies') {
        currentTask.dependencies_declared = true;
        currentTask.dependencies_field = 'dependencies';
      }
      else currentTask.blocked_by_declared = true;
      continue;
    }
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

/**
 * (S133-A-T01 / tech-spec/contracts.md#/entities/slice-dependency-and-task-order)
 * A NEW candidate Plan (including a revision) expresses cross-Slice dependencies
 * ONLY through the Slice-level `depends_on`. Any Task-level `dependencies` /
 * `blocked_by` declaration — including an explicit empty list, the retained
 * legacy task `depends_on` field, or a cross-Slice reference — is refused by
 * naming the Task and the field, BEFORE any default normalization can hide it.
 * Prose that merely mentions the field name never creates an edge (the parse is
 * structural only).
 */
function rejectCandidateTaskEdgeDeclarations(slices: readonly ExecGraphSlice[], acceptedPlanRef: string): void {
  for (const slice of slices) {
    for (const task of slice.tasks) {
      if (task.dependencies_declared === true) {
        const field = task.dependencies_field ?? 'dependencies';
        materializeFail(
          'invalid-derived-fact',
          `candidate Plan ${acceptedPlanRef} Task ${JSON.stringify(task.task)} declares Task-level field ${JSON.stringify(field)} — a new Plan declares cross-Slice dependencies only through Slice depends_on (a Task-level dependencies / blocked_by declaration is refused, including an empty list, the legacy grammar and cross-Slice references), no-write`,
        );
      }
      if (task.blocked_by_declared === true) {
        materializeFail(
          'invalid-derived-fact',
          `candidate Plan ${acceptedPlanRef} Task ${JSON.stringify(task.task)} declares Task-level field "blocked_by" — a new Plan declares cross-Slice dependencies only through Slice depends_on (a Task-level dependencies / blocked_by declaration is refused, including an empty list, the legacy grammar and cross-Slice references), no-write`,
        );
      }
    }
  }
}
/** Detect exactly one supported grammar; both/neither/duplicate → fail closed. */
function normalizeExecGraph(text: string, acceptedPlanRef: string, candidateMode = false): { slices: readonly ExecGraphSlice[]; grammar: 'framework' | 'legacy' } {
  const finish = (slices: readonly ExecGraphSlice[], grammar: 'framework' | 'legacy'): { slices: readonly ExecGraphSlice[]; grammar: 'framework' | 'legacy' } => {
    if (candidateMode) rejectCandidateTaskEdgeDeclarations(slices, acceptedPlanRef);
    return { slices, grammar };
  };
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
    return finish(parseFrameworkGraph(graphBlocks[0], acceptedPlanRef), 'framework');
  }
  if (hasLegacy) {
    return finish(parseLegacyGraph(text, acceptedPlanRef, candidateMode), 'legacy');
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
function readVerifiedAcceptedPlan(input: AcceptedPlanGraphReadInput, candidateMode = false): VerifiedAcceptedPlanBlob {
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

  // ONE exact-blob read, ONE digest verification, ONE grammar parse: the graph,
  // the per-Task scope exposure AND the proof-entity read all consume this.
  const text = blob.toString('utf8');
const normalized = normalizeExecGraph(text, acceptedPlanRef, candidateMode);
  const slices = normalized.slices;
  // P10: the same exact-blob read also shape-validates a DECLARED `impact_trace`
  // block (absent ⇒ `undefined`, the existing grammar of older generations is
  // untouched; presence for the current generation is asserted by the static
  // leg on `delivery/stages/<stage>/plan.md`). Hit-path existence is checked
  // against THIS generation's Git basis, never the worktree.
  readPlanImpactTrace({
    planText: text,
    acceptedPlanRef,
    existingPaths: gitBasisPathsExist(gitRoot, gitBasisHead, acceptedPlanRef),
  });
  return { text, slices, grammar: normalized.grammar };
}

/** The exact digest-verified accepted Plan text plus its parsed execution graph. */
interface VerifiedAcceptedPlanBlob {
  readonly text: string;
  readonly slices: readonly ExecGraphSlice[];
  readonly grammar: 'framework' | 'legacy';
}

/** Digest-verified execution-graph slices of one accepted Plan (the graph / scope readers' input). */
function readVerifiedAcceptedPlanSlices(input: AcceptedPlanGraphReadInput): readonly ExecGraphSlice[] {
  return readVerifiedAcceptedPlan(input).slices;
}
// ---------------------------------------------------------------------------
// P10 — the machine-readable `impact_trace` block of a Thin Plan
// (`.agents/contracts/brain/automation/planning-owner.md#/entities/thin-plan-machine-contract`
// "existing verification impact trace 的机器形态"). This is NOT the execution
// graph: it is a DEDICATED fenced-yaml block OUTSIDE the graph, declared once.
//
// Scope of this reader seam, honest boundary:
//   - it validates the SHAPE + COUNTS + DECLARED-REFERENCE existence of the
//     block (commands non-empty, each command's declared_hits equals its hits,
//     every hit names a declared command + an existing root-relative path + a
//     disposition that is declared in `dispositions`, dispositions unique and
//     used);
//   - it does NOT rerun any command and makes NO claim that the recorded hit
//     set is TRUE — that recomputation stays the SPV's (`.agents/skills/
//     stage-plan-verifier`); the reader never invents a second judging surface;
//   - a Plan with NO such block keeps the existing grammar (retained / older
//     canonical generations are not retro-refused); PRESENCE for the current
//     generation is enforced by `tests/impact-trace-static.test.mjs` over the
//     ACTIVE Stage Plan face (`delivery/stages/<stage>/plan.md`), not by a new
//     cycle/generation flag.
// ---------------------------------------------------------------------------

/** One declared search command of the impact trace, with its declared hit count. */
export interface PlanImpactTraceCommand {
  readonly command: string;
  readonly declared_hits: number;
}

/** One recorded hit: the command that produced it, the path and its disposition. */
export interface PlanImpactTraceHit {
  readonly command: string;
  readonly path: string;
  readonly disposition: string;
}

/** The parsed, shape-validated `impact_trace` block (three closed keys). */
export interface PlanImpactTrace {
  readonly commands: readonly PlanImpactTraceCommand[];
  readonly hits: readonly PlanImpactTraceHit[];
  /** The Plan's declared disposition vocabulary (exactly the used set). */
  readonly dispositions: readonly string[];
}

export interface PlanImpactTraceReadInput {
  readonly planText: string;
  /** Root-relative accepted-Plan ref, used only in typed failure messages. */
  readonly acceptedPlanRef: string;
  /**
   * The root-relative paths that really exist in the basis this text is read
   * at. The reader passes the accepted generation's exact Git basis (one
   * `git cat-file --batch-check`); the static leg passes the worktree. The
   * function is called at most once, with every hit path.
   */
  readonly existingPaths: (rootRelativePaths: readonly string[]) => readonly string[];
}

const IMPACT_TRACE_KEY = 'impact_trace:';
const IMPACT_TRACE_SECTION_KEYS = Object.freeze(['commands', 'hits', 'dispositions']);
const IMPACT_TRACE_COMMAND_FIELDS = Object.freeze(['command', 'declared_hits']);
const IMPACT_TRACE_HIT_FIELDS = Object.freeze(['command', 'path', 'disposition']);

function impactTraceFail(acceptedPlanRef: string, detail: string): never {
  return materializeFail(
    'invalid-derived-fact',
    `accepted Plan ${acceptedPlanRef} impact_trace ${detail} — no-write`,
  );
}

/** Leading-space indent of one line (tabs are rejected by the closed grammar). */
function impactTraceIndent(line: string): number {
  return line.match(/^ */)?.[0].length ?? 0;
}

/** Every fenced-yaml block body of one Plan text (fence markers excluded). */
function fencedYamlBlocks(text: string): string[] {
  const blocks: string[] = [];
  let inBlock = false;
  let current = '';
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!inBlock) {
      if (isFencedYamlStart(line)) {
        inBlock = true;
        current = '';
      }
      continue;
    }
    if (isFenceEnd(line)) {
      inBlock = false;
      blocks.push(current);
      continue;
    }
    current += line + '\n';
  }
  return blocks;
}

/** Strip ONE wrapping quote pair and a trailing YAML comment; empty stays empty. */
function impactTraceScalar(raw: string): string {
  const value = stripTrailingYamlComment(raw.trim());
  const quoted = /^"([^"]*)"$/.exec(value) ?? /^'([^']*)'$/.exec(value);
  return (quoted === null ? value : quoted[1]).trim();
}

/** A root-relative, non-escaping, dot-segment-free path (never absolute / `../`). */
function isImpactTraceRootRelativePath(value: string): boolean {
  if (value.length === 0) return false;
  if (value.startsWith('/') || value.startsWith('~') || value.startsWith('\\')) return false;
  if (/^[A-Za-z]:[\\/]/.test(value)) return false;
  if (value.includes('\\')) return false;
  return value.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

function traceFieldAssigned(
  item: Record<string, string>,
  field: string,
  value: string,
  acceptedPlanRef: string,
  subject: string,
): void {
  if (item[field] !== undefined) {
    impactTraceFail(acceptedPlanRef, `${subject} repeats the field ${JSON.stringify(field)}`);
  }
  if (value.length === 0) {
    impactTraceFail(acceptedPlanRef, `${subject} declares an empty ${JSON.stringify(field)}`);
  }
  item[field] = value;
}

/**
 * Parse + shape-validate the ONE dedicated `impact_trace` block of a Plan text.
 *
 * @returns `undefined` when the text declares no such block (the existing
 *   grammar for older accepted generations), otherwise the closed structure.
 * @throws {MesMaterializationError} `invalid-derived-fact` on a duplicate block
 *   or any shape / count / declared-reference violation.
 */
export function readPlanImpactTrace(input: PlanImpactTraceReadInput): PlanImpactTrace | undefined {
  const { acceptedPlanRef } = input;
  const blocks = fencedYamlBlocks(input.planText).filter((block) =>
    block
      .split('\n')
      .some((line) => line.trim() === IMPACT_TRACE_KEY && impactTraceIndent(line) === 0),
  );
  if (blocks.length === 0) return undefined;
  if (blocks.length > 1) {
    impactTraceFail(acceptedPlanRef, `is declared in ${blocks.length} fenced-yaml blocks — exactly one dedicated block is required`);
  }
  const lines = blocks[0]
    .split('\n')
    .filter((line) => line.trim().length > 0 && !line.trim().startsWith('#'));
  if (lines.length === 0 || lines[0].trim() !== IMPACT_TRACE_KEY || impactTraceIndent(lines[0]) !== 0) {
    impactTraceFail(acceptedPlanRef, 'must be the first line of its dedicated fenced-yaml block at indent 0');
  }

  const commandItems: Record<string, string>[] = [];
  const hitItems: Record<string, string>[] = [];
  const dispositions: string[] = [];
  const seenSections = new Set<string>();
  let section: 'commands' | 'hits' | 'dispositions' | null = null;


  for (const raw of lines.slice(1)) {
    const indent = impactTraceIndent(raw);
    const trimmed = raw.trim();
    if (raw.includes('\t')) {
      impactTraceFail(acceptedPlanRef, 'must be indented with spaces only');
    }
    if (indent === 0) {
      impactTraceFail(acceptedPlanRef, `carries a second top-level key (${JSON.stringify(trimmed)}) — the block is dedicated to impact_trace`);
    }
    if (indent === 2) {
      const at = trimmed.indexOf(':');
      if (at < 0) impactTraceFail(acceptedPlanRef, `carries a non-mapping structural line ${JSON.stringify(trimmed)}`);
      const key = trimmed.slice(0, at).trim();
      const rest = trimmed.slice(at + 1).trim();
      if (!IMPACT_TRACE_SECTION_KEYS.includes(key)) {
        impactTraceFail(acceptedPlanRef, `carries unknown key ${JSON.stringify(key)} (closed set: ${IMPACT_TRACE_SECTION_KEYS.join(', ')})`);
      }
      if (seenSections.has(key)) impactTraceFail(acceptedPlanRef, `repeats the ${key} section`);
      if (rest.length > 0) impactTraceFail(acceptedPlanRef, `opens the ${key} section with an inline value — a block list is required`);
      seenSections.add(key);
      section = key as 'commands' | 'hits' | 'dispositions';
      continue;
    }
    if (indent === 4) {
      if (section === null) impactTraceFail(acceptedPlanRef, 'declares a list item before any section');
      if (!trimmed.startsWith('- ')) {
        impactTraceFail(acceptedPlanRef, `carries an unrecognized line ${JSON.stringify(trimmed)} at indent 4 (list item expected)`);
      }
      const itemText = trimmed.slice(2);
      if (section === 'dispositions') {
        const token = impactTraceScalar(itemText);
        if (token.length === 0) impactTraceFail(acceptedPlanRef, 'declares an empty dispositions entry');
        if (/\s|\|/.test(token)) impactTraceFail(acceptedPlanRef, `declares a malformed disposition token ${JSON.stringify(token)}`);
        dispositions.push(token);
        continue;
      }
      const at = itemText.indexOf(':');
      if (at < 0) impactTraceFail(acceptedPlanRef, `carries a list item without a mapping field: ${JSON.stringify(itemText)}`);
      const field = itemText.slice(0, at).trim();
      const value = itemText.slice(at + 1).trim();
      const record: Record<string, string> = {};
      if (section === 'commands') {
        if (!IMPACT_TRACE_COMMAND_FIELDS.includes(field)) {
          impactTraceFail(acceptedPlanRef, `command entry carries unknown field ${JSON.stringify(field)} (closed set: ${IMPACT_TRACE_COMMAND_FIELDS.join(', ')})`);
        }
        commandItems.push(record);
      } else {
        if (!IMPACT_TRACE_HIT_FIELDS.includes(field)) {
          impactTraceFail(acceptedPlanRef, `hit entry carries unknown field ${JSON.stringify(field)} (closed set: ${IMPACT_TRACE_HIT_FIELDS.join(', ')})`);
        }
        hitItems.push(record);
      }
      traceFieldAssigned(record, field, impactTraceScalar(value), acceptedPlanRef, section === 'commands' ? 'a command entry' : 'a hit entry');
      continue;
    }
    if (indent === 6) {
      if (section === 'dispositions' || section === null) {
        impactTraceFail(acceptedPlanRef, `carries an unrecognized field line ${JSON.stringify(trimmed)} at indent 6`);
      }
      const at = trimmed.indexOf(':');
      if (at < 0) impactTraceFail(acceptedPlanRef, `carries a non-mapping line ${JSON.stringify(trimmed)} at indent 6`);
      const field = trimmed.slice(0, at).trim();
      const value = trimmed.slice(at + 1).trim();
      if (section === 'commands') {
        const record = commandItems[commandItems.length - 1];
        if (record === undefined) impactTraceFail(acceptedPlanRef, 'declares a command field before any `- command:` item');
        if (!IMPACT_TRACE_COMMAND_FIELDS.includes(field)) {
          impactTraceFail(acceptedPlanRef, `command entry carries unknown field ${JSON.stringify(field)} (closed set: ${IMPACT_TRACE_COMMAND_FIELDS.join(', ')})`);
        }
        traceFieldAssigned(record, field, impactTraceScalar(value), acceptedPlanRef, 'a command entry');
      } else {
        const record = hitItems[hitItems.length - 1];
        if (record === undefined) impactTraceFail(acceptedPlanRef, 'declares a hit field before any `- command:` item');
        if (!IMPACT_TRACE_HIT_FIELDS.includes(field)) {
          impactTraceFail(acceptedPlanRef, `hit entry carries unknown field ${JSON.stringify(field)} (closed set: ${IMPACT_TRACE_HIT_FIELDS.join(', ')})`);
        }
        traceFieldAssigned(record, field, impactTraceScalar(value), acceptedPlanRef, 'a hit entry');
      }
      continue;
    }
    impactTraceFail(acceptedPlanRef, `carries a line at indent ${indent}, outside the closed impact_trace grammar`);
  }
  // (No open-item flush: every field line already filled the record started by
  // its `- ` item; a section change cannot leave a pending field behind.)

  for (const key of IMPACT_TRACE_SECTION_KEYS) {
    if (!seenSections.has(key)) impactTraceFail(acceptedPlanRef, `does not declare the ${key} section (all three keys are required)`);
  }
  if (commandItems.length === 0) impactTraceFail(acceptedPlanRef, 'declares no command (commands must be non-empty)');

  const commands: PlanImpactTraceCommand[] = [];
  const declared = new Set<string>();
  for (const item of commandItems) {
    for (const field of IMPACT_TRACE_COMMAND_FIELDS) {
      if (item[field] === undefined) impactTraceFail(acceptedPlanRef, `a command entry does not declare ${JSON.stringify(field)}`);
    }
    const command = item.command as string;
    if (declared.has(command)) impactTraceFail(acceptedPlanRef, `declares the command ${JSON.stringify(command)} twice`);
    declared.add(command);
    const countText = item.declared_hits as string;
    if (!/^(0|[1-9][0-9]*)$/.test(countText)) {
      impactTraceFail(acceptedPlanRef, `declares a malformed declared_hits ${JSON.stringify(countText)} for command ${JSON.stringify(command)} (a non-negative integer is required)`);
    }
    commands.push({ command, declared_hits: Number(countText) });
  }

  const hits: PlanImpactTraceHit[] = [];
  const seenHitPaths = new Set<string>();
  for (const item of hitItems) {
    for (const field of IMPACT_TRACE_HIT_FIELDS) {
      if (item[field] === undefined) impactTraceFail(acceptedPlanRef, `a hit entry does not declare ${JSON.stringify(field)}`);
    }
    const command = item.command as string;
    const hitPath = item.path as string;
    const disposition = item.disposition as string;
    if (!declared.has(command)) {
      impactTraceFail(acceptedPlanRef, `records a hit of the undeclared command ${JSON.stringify(command)}`);
    }
    if (!isImpactTraceRootRelativePath(hitPath)) {
      impactTraceFail(acceptedPlanRef, `records a non-root-relative / escaping hit path ${JSON.stringify(hitPath)}`);
    }
    if (/\s|\|/.test(disposition)) {
      impactTraceFail(acceptedPlanRef, `records a malformed disposition ${JSON.stringify(disposition)} for hit ${JSON.stringify(hitPath)}`);
    }
    const hitKey = JSON.stringify([command, hitPath]);
    if (seenHitPaths.has(hitKey)) {
      impactTraceFail(acceptedPlanRef, `records the hit ${JSON.stringify(hitPath)} twice for command ${JSON.stringify(command)}`);
    }
    seenHitPaths.add(hitKey);
    hits.push({ command, path: hitPath, disposition });
  }

  for (const entry of commands) {
    const recorded = hits.filter((hit) => hit.command === entry.command).length;
    if (recorded !== entry.declared_hits) {
      impactTraceFail(
        acceptedPlanRef,
        `declares declared_hits=${entry.declared_hits} for command ${JSON.stringify(entry.command)} but records ${recorded} hits — the declared count must equal the hits length`,
      );
    }
  }

  if (new Set(dispositions).size !== dispositions.length) {
    impactTraceFail(acceptedPlanRef, 'repeats a dispositions entry');
  }
  const declaredDispositions = new Set(dispositions);
  for (const hit of hits) {
    if (!declaredDispositions.has(hit.disposition)) {
      impactTraceFail(acceptedPlanRef, `records the disposition ${JSON.stringify(hit.disposition)} that dispositions does not declare`);
    }
  }
  for (const disposition of dispositions) {
    if (!hits.some((hit) => hit.disposition === disposition)) {
      impactTraceFail(acceptedPlanRef, `declares the unused disposition ${JSON.stringify(disposition)}`);
    }
  }
  if (hits.length === 0 && dispositions.length > 0) {
    impactTraceFail(acceptedPlanRef, 'declares dispositions while recording no hit');
  }
  if (hits.length > 0 && dispositions.length === 0) {
    impactTraceFail(acceptedPlanRef, 'records hits without declaring any disposition');
  }

  if (hits.length > 0) {
    const existing = new Set(input.existingPaths(hits.map((hit) => hit.path)));
    for (const hit of hits) {
      if (!existing.has(hit.path)) {
        impactTraceFail(acceptedPlanRef, `records the hit path ${JSON.stringify(hit.path)} that does not exist in the read basis`);
      }
    }
  }

  return { commands, hits, dispositions };
}

/**
 * The ONE batched existence oracle of an accepted generation's Git basis: any
 * object (blob / tree) present at `<git_basis_head>:<path>` exists; a missing
 * path is simply absent (the shape gate above turns it into the typed failure).
 * One `git cat-file --batch-check` process for every hit path, read-only.
 */
function gitBasisPathsExist(
  gitRoot: string,
  gitBasisHead: string,
  acceptedPlanRef: string,
): (rootRelativePaths: readonly string[]) => readonly string[] {
  return (rootRelativePaths) => {
    const unique = [...new Set(rootRelativePaths)];
    if (unique.length === 0) return [];
    let output: string;
    try {
      output = String(
        execFileSync('git', ['cat-file', '--batch-check'], {
          cwd: gitRoot,
          input: `${unique.map((ref) => `${gitBasisHead}:${ref}`).join('\n')}\n`,
          encoding: 'utf8',
          maxBuffer: GIT_MAX_BLOB_BYTES,
          stdio: ['pipe', 'pipe', 'pipe'],
        }),
      );
    } catch {
      return materializeFail(
        'invalid-derived-fact',
        `accepted Plan ${acceptedPlanRef} impact_trace hit paths are not readable at Git basis ${JSON.stringify(gitBasisHead)} — no-write`,
      );
    }
    const lines = output.split('\n').filter((line) => line.length > 0);
    if (lines.length !== unique.length) {
      return materializeFail(
        'invalid-derived-fact',
        `accepted Plan ${acceptedPlanRef} impact_trace existence read returned ${lines.length} records for ${unique.length} hit paths — no-write`,
      );
    }
    return unique.filter((ref, index) => !/\smissing$/.test(lines[index]));
  };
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
/** One Slice-level dependency edge of a validated candidate Plan. */
export interface CandidatePlanSliceDependency {
  readonly slice_id: string;
  readonly depends_on: readonly string[];
}

/** The typed result of the read-only candidate structural check (SEAM-S133-CANDIDATE). */
export interface CandidatePlanStructureValidation {
  readonly accepted_plan_ref: string;
  readonly accepted_plan_digest: string;
  readonly git_basis_head: string;
  readonly grammar: 'framework' | 'legacy';
  /** Canonical Task ids in declaration order (the candidate graph's empty-edge Task set). */
  readonly task_ids: readonly string[];
  /** Per-Slice declared depends_on (declaration order, duplicates kept). */
  readonly slice_dependencies: readonly CandidatePlanSliceDependency[];
}

/**
 * (S133-A-T01 / `tech-spec/contracts.md#/entities/slice-dependency-and-task-order`)
 * THE shared read-only candidate Plan structural check used by BOTH the SPV
 * candidate validation and the controlled Evidence acceptance write path.
 *
 * It reads the EXACT candidate blob at the given Git basis through the module's
 * SINGLE blob-read + digest-verification + grammar-parse entry (the worktree
 * file is never substituted, a wrong digest / wrong blob fails closed), then:
 *   - refuses any Task-level `dependencies` / `blocked_by` declaration —
 *     including an explicit empty list, the retained legacy Task `depends_on`
 *     field and a cross-Slice reference — naming the Task and the field
 *     (before any default normalization can hide the declaration);
 *   - checks the candidate Slice-level `depends_on` graph: every target must be
 *     a Slice of the SAME candidate Plan (no dangling reference), no Slice may
 *     depend on itself, and the graph must be acyclic.
 * Prose that merely mentions a field name never creates an edge (the parse is
 * structural only). The returned graph keeps the historical Task edges empty
 * for a valid candidate (a new Plan declares cross-Slice dependencies only via
 * Slice `depends_on`).
 *
 * @throws {MesMaterializationError} the reader's existing typed no-write.
 */
export function validateCandidatePlanStructure(
  input: AcceptedPlanGraphReadInput,
): CandidatePlanStructureValidation {
  const { acceptedPlanRef, expectedPlanDigest, gitBasisHead } = input;
  const verified = readVerifiedAcceptedPlan(input, true);
  const sliceIds = new Set(verified.slices.map((slice) => slice.slice));
  const sliceDependencies: CandidatePlanSliceDependency[] = [];
  const adjacency = new Map<string, string[]>();
  for (const slice of verified.slices) {
    const dependsOn = [...(slice.depends_on ?? [])];
    for (const dep of dependsOn) {
      if (dep === slice.slice) {
        materializeFail(
          'invalid-derived-fact',
          `candidate Plan ${acceptedPlanRef} Slice ${JSON.stringify(slice.slice)} depends_on itself — a candidate Plan Slice dependency graph must be acyclic and non-reflexive, no-write`,
        );
      }
      if (!sliceIds.has(dep)) {
        materializeFail(
          'invalid-derived-fact',
          `candidate Plan ${acceptedPlanRef} Slice ${JSON.stringify(slice.slice)} depends_on ${JSON.stringify(dep)} which is not a Slice of the same candidate Plan — dangling Slice dependency, no-write`,
        );
      }
    }
    adjacency.set(slice.slice, dependsOn);
    sliceDependencies.push({ slice_id: slice.slice, depends_on: dependsOn });
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (node: string): void => {
    if (visiting.has(node)) {
      materializeFail(
        'invalid-derived-fact',
        `candidate Plan ${acceptedPlanRef} Slice depends_on graph carries a cycle involving ${JSON.stringify(node)} — a candidate Plan Slice dependency graph must be acyclic, no-write`,
      );
    }
    if (visited.has(node)) return;
    visiting.add(node);
    for (const next of adjacency.get(node) ?? []) visit(next);
    visiting.delete(node);
    visited.add(node);
  };
  for (const sliceId of adjacency.keys()) visit(sliceId);
  const taskIds: string[] = [];
  for (const slice of verified.slices) {
    for (const task of slice.tasks) taskIds.push(task.task);
  }
  return {
    accepted_plan_ref: acceptedPlanRef,
    accepted_plan_digest: expectedPlanDigest,
    git_basis_head: gitBasisHead,
    grammar: verified.grammar,
    task_ids: taskIds,
    slice_dependencies: sliceDependencies,
  };
}

/** The EXACT digest-verified accepted Plan text plus its durable identity (S97 H-1). */
export interface AcceptedPlanExactText {
  readonly accepted_plan_ref: string;
  readonly accepted_plan_digest: string;
  readonly git_basis_head: string;
  /** The verified blob text (UTF-8); never the worktree file. */
  readonly text: string;
}

/**
 * `tech-spec/contracts.md#/entities/slice-proof-projection-input-contract` 第 1 条 (H-1):
 * expose the EXACT digest-verified accepted Plan text of one generation, read
 * at that generation's own `plan_acceptance` Git basis through the module's
 * SINGLE blob read + digest verification. The worktree file is never a
 * substitute, and no second reader/parser is introduced.
 *
 * @throws {MesMaterializationError} unreadable blob / digest mismatch / malformed
 *   canonical plan ref (the reader's existing typed no-write).
 */
export function readAcceptedPlanExactText(input: AcceptedPlanGraphReadInput): AcceptedPlanExactText {
  const { acceptedPlanRef, expectedPlanDigest, gitBasisHead } = input;
  const verified = readVerifiedAcceptedPlan(input);
  return {
    accepted_plan_ref: acceptedPlanRef,
    accepted_plan_digest: expectedPlanDigest,
    git_basis_head: gitBasisHead,
    text: verified.text,
  };
}

/** Stage-level optional declarations of one accepted Plan (S97 H-6). */
export interface AcceptedPlanStageDeclarations {
  readonly accepted_plan_ref: string;
  readonly accepted_plan_digest: string;
  readonly git_basis_head: string;
  readonly stage_id: string;
  readonly project_stage_map_ref: string;
  /** Declared Stage-global forbidden paths, in declaration order (absent ⇒ []). */
  readonly shared_forbidden_paths: readonly string[];
  /** Declared Stage-global default required skills, in declaration order (absent ⇒ []). */
  readonly default_required_skills: readonly string[];
}

/** The one fenced-YAML execution-graph block of a canonical Plan text. */
function canonicalGraphBlock(text: string, acceptedPlanRef: string): string {
  const blocks: string[] = [];
  let inBlock = false;
  let current = '';
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!inBlock) {
      if (isFencedYamlStart(line)) {
        inBlock = true;
        current = '';
      }
      continue;
    }
    if (isFenceEnd(line)) {
      inBlock = false;
      blocks.push(current);
      continue;
    }
    current += line + '\n';
  }
  const graphBlocks = blocks.filter(
    (block) => block.split('\n').some((line) => /^\s*slices:\s*$/.test(line)) && /(^|\n)\s*-\s+slice\s*:/m.test(block),
  );
  if (graphBlocks.length !== 1) {
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan ${acceptedPlanRef} carries ${graphBlocks.length} canonical fenced-YAML execution-graph blocks — exactly one is required to read the Stage-level declarations (retained legacy Markdown Plans carry none), no-write`,
    );
  }
  return graphBlocks[0];
}

/**
 * (S97 H-6 / `tech-spec/contracts.md#/entities/slice-proof-projection-input-contract` 第 6 条)
 * Read the canonical Plan's Stage-level optional declarations
 * (`shared_forbidden_paths` / `default_required_skills`) from the SAME
 * digest-verified exact blob as the execution graph. The declaration is the ONE
 * re-readable Plan-side source; an undeclared field is the EMPTY array (absent
 * ⇒ []), never synthesized from the worker-template / Runtime protected paths /
 * remembered output. A duplicate declaration, a malformed value or an empty
 * entry fails closed instead of being silently preferred.
 */
export function readAcceptedPlanStageDeclarations(
  input: AcceptedPlanGraphReadInput,
): AcceptedPlanStageDeclarations {
  const { acceptedPlanRef, expectedPlanDigest, gitBasisHead } = input;
  const text = readAcceptedPlanExactText(input).text;
  const block = canonicalGraphBlock(text, acceptedPlanRef);
  const lines = block.split('\n');
  const scalars = new Map<string, string>();
  const lists = new Map<string, string[]>();
  const openList = new Map<string, number>();
  for (const raw of lines) {
    const line = raw.replace(/\r$/, '');
    if (line.trim().length === 0) continue;
    const indent = line.match(/^\s*/)?.[0].length ?? 0;
    const trimmed = line.trim();
    // Continue an open block list (indent > the declaring key).
    for (const [key, keyIndent] of [...openList.entries()]) {
      if (indent > keyIndent && /^-\s+/.test(trimmed)) {
        const item = stripTrailingYamlComment(trimmed.replace(/^-\s+/, '')).trim();
        if (item.length === 0) {
          materializeFail('invalid-derived-fact', `accepted Plan Stage-level ${key} carries an empty entry (${acceptedPlanRef}) — no-write`);
        }
        lists.get(key)!.push(item);
        break;
      }
      if (indent <= keyIndent) openList.delete(key);
    }
    if (indent !== 0) continue;
    const match = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(trimmed);
    if (match === null) continue;
    const key = match[1];
    if (key !== 'stage' && key !== 'project_stage_map_ref' && key !== 'shared_forbidden_paths' && key !== 'default_required_skills') {
      continue;
    }
    const rawValue = stripTrailingYamlComment(match[2].trim());
    if (key === 'stage' || key === 'project_stage_map_ref') {
      if (scalars.has(key)) {
        materializeFail('invalid-derived-fact', `accepted Plan Stage-level ${key} is declared more than once (${acceptedPlanRef}) — no-write`);
      }
      if (rawValue.length === 0) {
        materializeFail('invalid-derived-fact', `accepted Plan Stage-level ${key} must be a scalar value (${acceptedPlanRef}) — no-write`);
      }
      scalars.set(key, rawValue);
      continue;
    }
    if (lists.has(key)) {
      materializeFail('invalid-derived-fact', `accepted Plan Stage-level ${key} is declared more than once (${acceptedPlanRef}) — no-write`);
    }
    if (rawValue.length === 0) {
      lists.set(key, []);
      openList.set(key, indent);
      continue;
    }
    const inline = parseInlineArray(rawValue);
    if (inline === undefined) {
      materializeFail('invalid-derived-fact', `accepted Plan Stage-level ${key} must be a block list or an inline array (${acceptedPlanRef}) — no-write`);
    }
    lists.set(key, inline);
  }
  const stageId = scalars.get('stage');
  const mapRef = scalars.get('project_stage_map_ref');
  if (stageId === undefined || !/^S\d+$/.test(stageId)) {
    materializeFail('invalid-derived-fact', `accepted Plan carries no canonical Stage-level stage: <S<digits>> declaration (${acceptedPlanRef}) — no-write`);
  }
  if (mapRef === undefined || mapRef.indexOf('#') <= 0) {
    materializeFail('invalid-derived-fact', `accepted Plan carries no canonical Stage-level project_stage_map_ref: declaration (${acceptedPlanRef}) — no-write`);
  }
  return {
    accepted_plan_ref: acceptedPlanRef,
    accepted_plan_digest: expectedPlanDigest,
    git_basis_head: gitBasisHead,
    stage_id: stageId,
    project_stage_map_ref: mapRef,
    shared_forbidden_paths: [...(lists.get('shared_forbidden_paths') ?? [])],
    default_required_skills: [...(lists.get('default_required_skills') ?? [])],
  };
}

/**
 * (S93-H-T01) The EXACT accepted-generation Git basis a reader-minted graph was
 * read from — the same sealed provenance the readiness seam already trusts. An
 * arbitrary / builder-minted / cloned graph carries none, so a caller can never
 * name the basis a Plan blob is compared at.
 */
export function readAcceptedPlanReaderProvenance(value: unknown): AcceptedPlanReaderProvenance | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  return readerGraphProvenance.get(value);
}

/**
 * (S93-H-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 2 条) The
 * closed per-Task obligation fingerprint of ONE accepted-Plan Slice, projected
 * from the SAME digest-verified exact-blob parse the execution graph uses.
 *
 * Closed set only: Slice `slice_id` / `goal` / `depends_on` / `authority_refs` /
 * Task ids in declaration order, and per Task `task_id` / `goal` / `done` /
 * `stop` / `dependencies` / `blocked_by` / `obligation_state` /
 * `verification_refs` / `required_skills` / `code_anchors` / `authority_refs` /
 * `execution_scope` (`kind` / `code_paths` / `test_paths` / `forbidden_paths`).
 * Fields outside this set (the Plan fields whose machine shape is not closed
 * yet included) are never projected, so this comparison can never widen into a
 * second impact classification.
 *
* Normalization follows the reader's own rules on BOTH sides: `obligation_state`
 * defaults to `IMPLEMENTATION_MISSING`, a Task that declares no `authority_refs`
 * inherits its Slice's declared set, and every list keeps its declared order
 * and duplicates (never re-sorted, never deduped).
 *
 * Declaration presence stays inside the two closed fingerprint fields: an
 * absent `dependencies` / `blocked_by` declaration is `null`, while an explicit
 * declaration (including an explicit empty table) is its declared string list.
 * No out-of-closed-set key and no hidden serialization marker is introduced.
 */
export interface AcceptedPlanTaskObligationFingerprint {
  readonly task_id: string;
  readonly goal: string | null;
  readonly done: string | null;
  readonly stop: string | null;
  readonly dependencies: readonly string[] | null;
  readonly blocked_by: readonly string[] | null;
  readonly obligation_state: PlanTaskObligationState;
  readonly verification_refs: readonly string[];
  readonly required_skills: readonly string[];
  readonly code_anchors: readonly string[];
  readonly authority_refs: readonly string[];
  readonly execution_scope: {
    readonly kind: string | null;
    readonly code_paths: readonly string[];
    readonly test_paths: readonly string[];
    readonly forbidden_paths: readonly string[];
  } | null;
}

/** Closed per-Slice obligation fingerprint (narrow carry leg). */
export interface AcceptedPlanSliceObligationFingerprint {
  readonly slice_id: string;
  readonly goal: string | null;
  readonly depends_on: readonly string[];
  readonly authority_refs: readonly string[];
  /** Task ids in the accepted Plan's OWN declaration order. */
  readonly task_ids: readonly string[];
  readonly tasks: readonly AcceptedPlanTaskObligationFingerprint[];
}

/** Per-Slice obligation fingerprints of ONE digest-verified accepted Plan. */
export interface AcceptedPlanObligationFingerprints {
  readonly accepted_plan_ref: string;
  readonly accepted_plan_digest: string;
  readonly git_basis_head: string;
  readonly slices: Readonly<Record<string, AcceptedPlanSliceObligationFingerprint>>;
}

/**
 * Project the closed obligation fingerprint of every Slice of ONE digest-
 * verified accepted Plan blob (S93-H-T01).
 *
 * @throws {MesMaterializationError} the reader's own typed failures: the blob is
 *   not readable at the given Git basis (the worktree file is NEVER a
 *   substitute) or `SHA-256(blob)` does not equal `expectedPlanDigest`.
 */
export function readAcceptedPlanSliceObligationFingerprints(
  input: AcceptedPlanGraphReadInput,
): AcceptedPlanObligationFingerprints {

  const { acceptedPlanRef, expectedPlanDigest, gitBasisHead } = input;
  const slices = readVerifiedAcceptedPlanSlices(input);
  const bySlice: Record<string, AcceptedPlanSliceObligationFingerprint> = {};
  for (const slice of slices) {
    const sliceAuthorityRefs = [...(slice.authority_refs ?? [])];
    bySlice[slice.slice] = {
      slice_id: slice.slice,
      goal: slice.goal ?? null,
      depends_on: [...(slice.depends_on ?? [])],
      authority_refs: sliceAuthorityRefs,
      task_ids: slice.tasks.map((task) => task.task),
      tasks: slice.tasks.map((task) => {
        const scope = task.execution_scope;
        return {
          task_id: task.task,
          goal: task.goal ?? null,
          done: task.done ?? null,
          stop: task.stop ?? null,
          dependencies: task.dependencies_declared === true ? [...task.dependencies] : null,
          blocked_by: task.blocked_by_declared === true ? [...(task.blocked_by ?? [])] : null,
          obligation_state: task.obligation_state,
          verification_refs: [...task.verification_refs],
          required_skills: [...(task.required_skills ?? [])],
          code_anchors: [...(task.code_anchors ?? [])],
          // Task-declared refs, else the Slice's declared set (the reader's ONE
          // inheritance rule) — never a runtime / JIT back-fill.
          authority_refs: [...(task.authority_refs ?? sliceAuthorityRefs)],
          execution_scope:
            scope === undefined
              ? null
              : {
                  kind: scope.kind ?? null,
                  code_paths: [...scope.code_paths],
                  test_paths: [...scope.test_paths],
                  forbidden_paths: [...(scope.forbidden_paths ?? [])],
                },
        };
      }),
    };
  }
  return {
    accepted_plan_ref: acceptedPlanRef,
    accepted_plan_digest: expectedPlanDigest,
    git_basis_head: gitBasisHead,
    slices: Object.freeze(bySlice),
  };
}

/** One addressable proof obligation (PO) of the accepted Plan (S62-B-T01 / PO-S62-B-01). */
export interface AcceptedPlanProofObligation {
  readonly po_id: string;
  readonly statement: string;
  /** The independent Seam entities this PO points at (seam ids, without the leading `#`). */
  readonly seam: readonly string[];
  /** Root-bound oracle refs of this PO. */
  readonly oracle: readonly string[];
  readonly assertion_class: string;
  /** The owning Task identity of the accepted Plan. */
  readonly owner: string;
  /** The Markdown address (`<a id="…">`) that makes the entity addressable. */
  readonly anchor: string;
}

/** One independently declared Seam entity of the accepted Plan (S62-B-T01). */
export interface AcceptedPlanSeamEntity {
  readonly seam_id: string;
  /** `existing` = an existing interface / test seam; `new` = a new-behaviour design basis. */
  readonly basis_kind: 'existing' | 'new';
  readonly basis_refs: readonly string[];
  readonly anchor: string;
}

/** One owner-branch → Plan obligations → assertion kind coverage row (S62-B-T01). */
export interface AcceptedPlanCoverageRow {
  readonly authority_owner_refs: readonly string[];
  readonly po_ids: readonly string[];
  readonly kind: string;
}

/** One Slice interface (consumes / produces) of the accepted Plan (S62-B-T01). */
export interface AcceptedPlanSliceInterface {
  readonly slice: string;
  readonly consumes: string;
  readonly produces: string;
}

/** The addressable proof entities of one digest-verified accepted Plan (S62-B-T01). */
export interface AcceptedPlanProofEntities {
  readonly accepted_plan_ref: string;
  readonly accepted_plan_digest: string;
  readonly git_basis_head: string;
  readonly proof_obligations: readonly AcceptedPlanProofObligation[];
  readonly seams: readonly AcceptedPlanSeamEntity[];
  readonly coverage: readonly AcceptedPlanCoverageRow[];
  readonly slice_interfaces: readonly AcceptedPlanSliceInterface[];
}

/** Closed input of the proof-entity read (the SAME exact-blob identity as the graph read). */
export interface AcceptedPlanProofEntitiesReadInput {
  readonly gitRoot: string;
  readonly acceptedPlanRef: string;
  readonly expectedPlanDigest: string;
  readonly gitBasisHead: string;
}

/** Coverage table header, as the accepted Plan renders it (owner branch / Plan obligation / kind). */
const PLAN_COVERAGE_HEADER: readonly string[] = ['Authority owner 分支', 'Plan 义务', 'kind'];
/** Closed Seam basis-kind renderings: existing evidence vs new-behaviour design basis. */
const SEAM_EXISTING_BASIS_PREFIXES: readonly string[] = ['既有依据'];
const SEAM_NEW_BASIS_PREFIXES: readonly string[] = ['新行为的依据', '新行为的设计依据为'];
/** Canonical Seam / PO entity identities (`.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read`). */
const PLAN_SEAM_ID_RE = /^SEAM-[A-Z0-9-]+$/;
const PLAN_PO_ID_RE = /^PO-[A-Z0-9-]+$/;
/** A PO seam pointer: `#seam-…` (the Seam entity's Markdown address). */
const PLAN_SEAM_REF_RE = /^#(seam-[a-z0-9-]+)$/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Every Markdown code-span content of one value, in order. */
function planCodeSpanContents(value: string): string[] {
  const spans: string[] = [];
  let cursor = 0;
  while (cursor < value.length) {
    const open = value.indexOf('`', cursor);
    if (open === -1) break;
    const close = value.indexOf('`', open + 1);
    if (close === -1) break;
    spans.push(value.slice(open + 1, close).trim());
    cursor = close + 1;
  }
  return spans;
}

/** One Markdown table line → trimmed cells (a non-table line yields no cells). */
function splitPlanTableRow(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return [];
  const cells = trimmed.split('|');
  cells.shift();
  cells.pop();
  return cells.map((cell) => cell.trim());
}

/** A Markdown table separator row (`|---|---|---|`, optional alignment colons). */
function isPlanTableSeparator(cells: readonly string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

/** Closed Seam basis kind of one Seam entity body, or `undefined` when it declares none. */
function seamBasisKind(body: string): 'existing' | 'new' | undefined {
  if (SEAM_EXISTING_BASIS_PREFIXES.some((prefix) => body.startsWith(prefix))) return 'existing';
  if (SEAM_NEW_BASIS_PREFIXES.some((prefix) => body.startsWith(prefix))) return 'new';
  return undefined;
}

/**
 * The declared rendered tail of the PO entity: every field rendered AFTER the
 * statement and BEFORE the Markdown address. Read from the GENERATED declaration
 * (`./plan-entity-fields`, generated from the framework owner), so a field
 * added / removed / relabelled in the owner changes what the reader parses.
 */
function planProofObligationRenderedTail(): readonly PlanProofEntityField[] {
  const fields = PLAN_PROOF_ENTITY_FIELDS.proof_obligation;
  const statementIndex = fields.findIndex((field) => field.name === 'statement');
  const anchorIndex = fields.findIndex((field) => field.name === 'anchor');
  if (statementIndex < 0 || anchorIndex <= statementIndex) {
    materializeFail(
      'invalid-derived-fact',
      'the Plan proof-entity field declaration lost its statement … anchor range — regenerate it from the framework owner, no-write',
    );
  }
  return fields.slice(statementIndex + 1, anchorIndex);
}

/** The accepted-Plan label of one declared field (the declaration is the only source). */
function planProofEntityFieldLabel(kind: PlanProofEntityKind, name: string): string {
  const field = PLAN_PROOF_ENTITY_FIELDS[kind].find((entry) => entry.name === name);
  if (field === undefined) {
    materializeFail(
      'invalid-derived-fact',
      `the Plan proof-entity field declaration for ${kind} declares no field ${JSON.stringify(name)} — regenerate it from the framework owner, no-write`,
    );
  }
  return field.label;
}

/**
 * The closed PO entity line: Markdown address + bold identity + statement + the
 * DECLARED rendered tail. The tail labels come from the single field
 * declaration (`./plan-entity-fields`), so the grammar cannot drift from it.
 */
function proofObligationLinePattern(): RegExp {
  const tail = planProofObligationRenderedTail()
    .map((field) => `${escapeRegExp(field.label)}：(.*?)`)
    .join('；');
  return new RegExp(`^\\s*- <a id="(po-[a-z0-9-]+)"></a>\\*\\*([A-Z0-9-]+)\\*\\*：(.*?)[。；]${tail}。\\s*$`);
}

/** The closed Seam entity line: Markdown address + bold identity + basis statement. */
function seamEntityLinePattern(): RegExp {
  return /^\s*- <a id="(seam-[a-z0-9-]+)"><\/a>\*\*([A-Z0-9-]+)\*\*：(.*)$/;
}

/** One Slice interface bullet header: `- **<slice id>**：…`. */
const SLICE_INTERFACE_BULLET_RE = /^\s*-\s+\*\*([^*]+)\*\*：(.*)$/;

/**
 * Expose the accepted Plan's addressable proof entities — PO / independent Seam
 * / Coverage / Slice interface — read from the EXACT digest-verified blob
 * (S62-B-T01 / PO-S62-B-01 / PO-S62-B-02).
 *
 * The entity surface is ADDITIVE: a retained-legacy Plan, or any accepted Plan
 * that declares no anchored entity, simply has an ABSENT entity set (empty
 * lists) and stays readable exactly as before — nothing is guessed, back-filled
 * or rewritten. A declared entity that does not close (malformed line, identity
 * that its own Markdown address does not reach, duplicate identity, missing
 * declared field, an unresolvable Seam / PO / Slice / owner reference) is a
 * typed no-write: an ambiguous reference is never silently dropped.
 */
export function readAcceptedPlanProofEntities(input: AcceptedPlanProofEntitiesReadInput): AcceptedPlanProofEntities {
  const { acceptedPlanRef, expectedPlanDigest, gitBasisHead } = input;
  const { text, slices } = readVerifiedAcceptedPlan(input);

  const planTasks = new Set<string>();
  const planSlices = new Set<string>();
  for (const slice of slices) {
    planSlices.add(slice.slice);
    for (const task of slice.tasks) planTasks.add(task.task);
  }

  const poLinePattern = proofObligationLinePattern();
  const seamLinePattern = seamEntityLinePattern();
  const poTail = planProofObligationRenderedTail();
  const consumesLabel = planProofEntityFieldLabel('slice_interface', 'consumes');
  const producesLabel = planProofEntityFieldLabel('slice_interface', 'produces');

  function fail(detail: string): never {
    materializeFail('invalid-derived-fact', `accepted Plan proof entity ${detail} (${acceptedPlanRef}) — no-write`);
  }

  const proofObligations: AcceptedPlanProofObligation[] = [];
  const seamEntities: AcceptedPlanSeamEntity[] = [];
  const coverage: AcceptedPlanCoverageRow[] = [];
  const sliceInterfaces: AcceptedPlanSliceInterface[] = [];
  const poAnchors = new Set<string>();
  const seamAnchors = new Set<string>();
  const declaredSlices = new Set<string>();

  const parseCoverageRow = (cells: readonly string[]): AcceptedPlanCoverageRow => {
    if (cells.length !== PLAN_COVERAGE_HEADER.length) {
      fail(`Coverage row ${JSON.stringify(cells.join(' | '))} does not carry the ${PLAN_COVERAGE_HEADER.length} declared columns`);
    }
    const ownerRefs = planCodeSpanContents(cells[0]);
    if (ownerRefs.length === 0) fail(`Coverage row ${JSON.stringify(cells[0])} names no Authority owner branch ref`);
    for (const ref of ownerRefs) {
      if (!isCanonicalRootRelativeRef(ref)) {
        fail(`Coverage owner branch ref ${JSON.stringify(ref)} is not a canonical root-bound ref`);
      }
    }
    const poIds = cells[1].split('、').map((poId) => poId.trim()).filter((poId) => poId.length > 0);
    if (poIds.length === 0) fail(`Coverage row ${JSON.stringify(cells[0])} enumerates no Plan obligation`);
    const kind = cells[2].trim();
    if (kind.length === 0) fail(`Coverage row ${JSON.stringify(cells[0])} declares no assertion kind`);
    return { authority_owner_refs: ownerRefs, po_ids: poIds, kind };
  };

  const parseProofObligation = (match: RegExpExecArray): AcceptedPlanProofObligation => {
    const [, anchor, poId, statement, ...tailValues] = match;
    if (!PLAN_PO_ID_RE.test(poId)) fail(`PO identity ${JSON.stringify(poId)} is not a canonical PO-… identity`);
    if (anchor !== poId.toLowerCase()) {
      fail(`PO ${poId} anchor ${JSON.stringify(anchor)} does not address its own identity`);
    }
    if (poAnchors.has(anchor)) fail(`duplicate PO anchor ${JSON.stringify(anchor)}`);
    poAnchors.add(anchor);
    const statementText = statement.trim();
    if (statementText.length === 0) fail(`PO ${poId} carries no statement`);
    const values = new Map<string, string>();
    poTail.forEach((field, index) => values.set(field.name, tailValues[index] ?? ''));
    const seamRefs = planCodeSpanContents(values.get('seam') ?? '');
    if (seamRefs.length === 0) fail(`PO ${poId} declares no seam reference`);
    const seams = seamRefs.map((ref) => {
      const parsed = PLAN_SEAM_REF_RE.exec(ref);
      if (parsed === null) fail(`PO ${poId} seam reference ${JSON.stringify(ref)} is not a #seam-… pointer`);
      return parsed[1];
    });
    const oracleRefs = planCodeSpanContents(values.get('oracle') ?? '');
    if (oracleRefs.length === 0) fail(`PO ${poId} declares no oracle reference`);
    for (const ref of oracleRefs) {
      if (!isCanonicalRootRelativeRef(ref)) {
        fail(`PO ${poId} oracle reference ${JSON.stringify(ref)} is not a canonical root-bound ref`);
      }
    }
    const assertionClass = (values.get('assertion_class') ?? '').trim();
    if (assertionClass.length === 0) fail(`PO ${poId} declares no assertion class`);
    const owner = (values.get('owner') ?? '').trim();
    if (!MES_TASK_ID_RE.test(owner)) fail(`PO ${poId} owner ${JSON.stringify(owner)} is not a canonical Task identity`);
    if (!planTasks.has(owner)) fail(`PO ${poId} owner ${owner} is not a Task of the same accepted Plan`);
    return {
      po_id: poId,
      statement: statementText,
      seam: seams,
      oracle: oracleRefs,
      assertion_class: assertionClass,
      owner,
      anchor,
    };
  };

  const parseSeamEntity = (match: RegExpExecArray): AcceptedPlanSeamEntity => {
    const [, anchor, seamId, body] = match;
    if (!PLAN_SEAM_ID_RE.test(seamId)) fail(`Seam identity ${JSON.stringify(seamId)} is not a canonical SEAM-… identity`);
    if (anchor !== seamId.toLowerCase()) {
      fail(`Seam ${seamId} anchor ${JSON.stringify(anchor)} does not address its own identity`);
    }
    if (seamAnchors.has(anchor)) fail(`duplicate Seam anchor ${JSON.stringify(anchor)}`);
    seamAnchors.add(anchor);
    const basisKind = seamBasisKind(body);
    if (basisKind === undefined) {
      fail(
        `Seam ${seamId} declares no closed basis kind (${SEAM_EXISTING_BASIS_PREFIXES.join(' / ')} … | ${SEAM_NEW_BASIS_PREFIXES.join(' / ')} …)`,
      );
    }
    const basisRefs = planCodeSpanContents(body);
    if (basisRefs.length === 0) fail(`Seam ${seamId} carries no basis reference`);
    return { seam_id: seamId, basis_kind: basisKind, basis_refs: basisRefs, anchor };
  };

  const parseSliceInterface = (line: string): AcceptedPlanSliceInterface | undefined => {
    const match = SLICE_INTERFACE_BULLET_RE.exec(line);
    if (match === null) return undefined;
    const [, slice, body] = match;
    if (!MES_SLICE_ID_RE.test(slice)) return undefined;
    if (!planSlices.has(slice)) fail(`Slice interface ${slice} is not a Slice of the same accepted Plan`);
    if (declaredSlices.has(slice)) fail(`Slice ${slice} declares its interface more than once`);
    declaredSlices.add(slice);
    const segments = body
      .split('；')
      .map((segment) => segment.trim())
      .filter((segment) => segment.length > 0);
    if (segments[0] === undefined || !segments[0].startsWith(`${consumesLabel} `)) {
      fail(`Slice interface ${slice} does not open with its ${consumesLabel} statement`);
    }
    if (segments[1] === undefined || !segments[1].startsWith(`${producesLabel} `)) {
      fail(`Slice interface ${slice} does not carry its ${producesLabel} statement`);
    }
    const consumes = segments[0].slice(consumesLabel.length).trim().replace(/。$/, '').trim();
    const produces = segments[1].slice(producesLabel.length).trim().replace(/。$/, '').trim();
    if (consumes.length === 0) fail(`Slice interface ${slice} carries an empty ${consumesLabel} statement`);
    if (produces.length === 0) fail(`Slice interface ${slice} carries an empty ${producesLabel} statement`);
    return { slice, consumes, produces };
  };

  let coverageHeaderSeen = false;
  let coverageSeparatorSeen = false;

  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      coverageHeaderSeen = false;
      continue;
    }

    // Coverage table: owner branch → Plan obligations → assertion kind.
    if (trimmed.startsWith('|')) {
      const cells = splitPlanTableRow(trimmed);
      if (!coverageHeaderSeen) {
        if (
          cells.length === PLAN_COVERAGE_HEADER.length &&
          cells.every((cell, index) => cell === PLAN_COVERAGE_HEADER[index])
        ) {
          coverageHeaderSeen = true;
          coverageSeparatorSeen = false;
        }
        continue;
      }
      if (!coverageSeparatorSeen) {
        if (!isPlanTableSeparator(cells)) {
          fail(`Coverage table carries no separator row after ${JSON.stringify(PLAN_COVERAGE_HEADER.join(' | '))}`);
        }
        coverageSeparatorSeen = true;
        continue;
      }
      coverage.push(parseCoverageRow(cells));
      continue;
    }
    coverageHeaderSeen = false;

    const seamMatch = seamLinePattern.exec(line);
    if (seamMatch !== null) {
      seamEntities.push(parseSeamEntity(seamMatch));
      continue;
    }
    if (trimmed.includes('<a id="seam-')) {
      fail(`line ${JSON.stringify(trimmed)} carries a Seam address outside the closed Seam entity grammar`);
    }

    const poMatch = poLinePattern.exec(line);
    if (poMatch !== null) {
      proofObligations.push(parseProofObligation(poMatch));
      continue;
    }
    if (trimmed.includes('<a id="po-')) {
      fail(`PO entity line ${JSON.stringify(trimmed)} is not the closed PO entity grammar`);
    }

    const sliceInterface = parseSliceInterface(line);
    if (sliceInterface !== undefined) sliceInterfaces.push(sliceInterface);
  }

  // Cross-Plan references: a PO seam pointer, a Coverage PO enumeration and a
  // Slice interface must resolve inside the SAME accepted Plan. A dangling or
  // ambiguous reference is refused here, never silently dropped.
  const declaredSeamIds = new Set(seamEntities.map((seam) => seam.anchor));
  const declaredPoIds = new Set(proofObligations.map((po) => po.po_id));
  for (const po of proofObligations) {
    for (const seam of po.seam) {
      if (!declaredSeamIds.has(seam)) {
        fail(`PO ${po.po_id} references undeclared Plan seam ${JSON.stringify(`#${seam}`)}`);
      }
    }
  }
  for (const row of coverage) {
    for (const poId of row.po_ids) {
      if (!declaredPoIds.has(poId)) {
        fail(
          `Coverage row ${JSON.stringify(row.authority_owner_refs.join('、'))} names PO ${poId} that the accepted Plan does not declare`,
        );
      }
    }
  }

  return {
    accepted_plan_ref: acceptedPlanRef,
    accepted_plan_digest: expectedPlanDigest,
    git_basis_head: gitBasisHead,
    proof_obligations: proofObligations,
    seams: seamEntities,
    coverage,
    slice_interfaces: sliceInterfaces,
  };
}

/** Closed single-input field set of `projectTaskProofPointers`. */
const TASK_PROOF_POINTER_FIELDS: readonly string[] = ['entities', 'taskId'];

/**
 * One dispatch-face PO / Seam pointer pair of a single Task.
 *
 * The Plan OWNS the PO / Seam entities; the dispatch face carries POINT­ERS only
 * (`.agents/contracts/brain/automation/execution.md#/entities/jit-work-packet`): the PO
 * identities owned by this Task, and the Seam pointers (identity + basis) those
 * POs point at. Nothing is copied, guessed or back-filled — an accepted Plan of
 * an older generation that declares no entity yields an EMPTY pointer pair, and
 * a PO seam pointer that does not resolve inside the same accepted Plan is a
 * typed no-write (never a silent drop).
 */
export interface TaskProofPointers {
  readonly po_ids: readonly string[];
  readonly seams: readonly { readonly seam_id: string; readonly basis_kind: 'existing' | 'new'; readonly basis_refs: readonly string[] }[];
}

/** Closed input of the per-Task PO / Seam pointer projection. */
export interface TaskProofPointerInput {
  readonly entities: AcceptedPlanProofEntities;
  readonly taskId: string;
}

/**
 * Project the accepted Plan's proof entities into the dispatch face's PO / Seam
 * pointers for ONE Task (S62-C-T01 / PO-S62-C-01).
 *
 * Pure: no Git read, no MES read, no write. Order is the Plan's own order (PO
 * order; first-seen Seam order), and a Seam referenced by two of this Task's POs
 * is ONE pointer.
 */
export function projectTaskProofPointers(input: TaskProofPointerInput): TaskProofPointers {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    materializeFail('invalid-field', 'Task PO / Seam pointer projection requires the closed single input object — no-write');
  }
  const record = input as unknown as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!TASK_PROOF_POINTER_FIELDS.includes(key)) {
      materializeFail('invalid-field', `Task PO / Seam pointer projection input carries unknown field ${JSON.stringify(key)} — no-write`);
    }
  }
  const entities = record.entities;
  if (typeof entities !== 'object' || entities === null || Array.isArray(entities)) {
    materializeFail('invalid-field', 'Task PO / Seam pointer projection requires the accepted Plan proof entities — no-write');
  }
  const taskId = record.taskId;
  if (typeof taskId !== 'string' || !MES_TASK_ID_RE.test(taskId)) {
    materializeFail('invalid-field', `Task PO / Seam pointer projection taskId ${JSON.stringify(taskId)} is not a canonical Task id — no-write`);
  }
  const proofEntities = entities as AcceptedPlanProofEntities;
  const poIds: string[] = [];
  const seams: { seam_id: string; basis_kind: 'existing' | 'new'; basis_refs: readonly string[] }[] = [];
  const seenSeams = new Set<string>();
  for (const po of proofEntities.proof_obligations) {
    if (po.owner !== taskId) continue;
    poIds.push(po.po_id);
    for (const seamRef of po.seam) {
      if (seenSeams.has(seamRef)) continue;
      const entity = proofEntities.seams.find((seam) => seam.anchor === seamRef);
      if (entity === undefined) {
        materializeFail(
          'invalid-derived-fact',
          `PO ${po.po_id} of Task ${JSON.stringify(taskId)} points at Seam ${JSON.stringify(`#${seamRef}`)} that the same accepted Plan does not declare — no JIT, no-write`,
        );
      }
      seenSeams.add(seamRef);
      seams.push({ seam_id: entity.seam_id, basis_kind: entity.basis_kind, basis_refs: [...entity.basis_refs] });
    }
  }
  return { po_ids: poIds, seams };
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
  // (S100-K-T01 / `tech-spec/contracts.md#/entities/narrow-carry-leg` 第 8 条)
  // The transaction-derived narrow-carry conclusion, exactly like `replanImpact`:
  // it is derived ABOVE this reader by the caller that already resolved the
  // accepted generation (never a caller-supplied carry list at the CLI boundary).
  'narrowCarriedSlices',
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
  /**
   * (S100-K-T01 / narrow-carry-leg 第 8 条) The transaction-derived narrow-carry
   * conclusion (canonical Slice ids), forwarded to the ONE ready-selection and
   * dependency-availability owner so a narrow-carried Slice's older-generation
   * accepted outcome is not blocked by an independently invalidated projection.
   *
   * (S100-K-T01 bounded repair / CV d5c63b62) A PROVIDED value is forwarded
   * VERBATIM — only `undefined` is omitted — so the shared successor-barrier
   * owner applies its one typed validation to it. Silently dropping a malformed
   * value would make it behave exactly like "no conclusion" and still produce
   * JIT, which is precisely the fail-open asymmetry this repair closes.
   */
  readonly narrowCarriedSlices?: readonly string[];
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
  const rawNarrowCarriedSlices = record.narrowCarriedSlices;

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
  // (S51-B-T04) The derive path asks the ONE owner with the durable identities
  // of its OWN durable read (`record.durableFacts`), exactly as the materializer
  // does for every handler: the exemption must be reachable on the production
  // JIT path, or a post-eviction cycle would be misread as still open.
  const cycle = resolveCurrentOpenCycle(DERIVE_EVENT_KIND, durableFacts, {
    durableFactIds: new Set(durableFacts.map((fact) => fact.fact_id)),
  });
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

  // (S133-B-T01) The SAME shared Slice-prerequisite construction / evaluator
  // the readiness, work-item, lane.start and task.start entries consume.
  const planFingerprints = readAcceptedPlanSliceObligationFingerprints({
    gitRoot,
    acceptedPlanRef,
    expectedPlanDigest: planDigest,
    gitBasisHead,
  });
  const planProjection = buildSlicePrerequisitePlanProjection(planFingerprints);
  const planObligations = planTaskObligationsOf(planProjection);
  if (!planProjection.has_legacy_task_edges) {
    const prerequisite = resolveSlicePrerequisitesInConsumerBasis({
      sliceId,
      plan: planProjection,
      durableFacts,
      acceptedPlanRef,
      planDigest,
      consumerBasis: { head: workBasis.head, worktree: workBasis.worktree },
      obligations: planObligations,
      gitRoot,
      replanImpact: replanImpact as ClassifySliceProofImpactInput | undefined,
      projectedReplanImpact: replanImpact as ClassifySliceProofImpactInput | undefined,
      ...(rawNarrowCarriedSlices === undefined
        ? {}
        : { narrowCarriedSlices: rawNarrowCarriedSlices as readonly string[] }),
    });
    if (!prerequisite.satisfied) {
      materializeFail(
        'binding-mismatch',
        `accepted Plan → JIT derivation Task ${JSON.stringify(taskId)} Slice prerequisite refused: ${prerequisite.detail ?? `Slice ${sliceId} prerequisites are not satisfied`} — no JIT, no-write`,
      );
    }
    const declaredPredecessors = [...new Set(planProjection.slices[sliceId]?.depends_on ?? [])];
    if (declaredPredecessors.length > 0 && prerequisite.evidence_refs.length === 0) {
      materializeFail(
        'invalid-derived-fact',
        `accepted Plan → JIT derivation Task ${JSON.stringify(taskId)} Slice ${JSON.stringify(sliceId)} declares predecessors ${JSON.stringify(declaredPredecessors)} but yields no re-readable prerequisite evidence ref — no JIT, no-write`,
      );
    }
    for (const ref of prerequisite.evidence_refs) {
      if (typeof ref !== 'string' || ref.length === 0) {
        materializeFail(
          'invalid-derived-fact',
          `accepted Plan → JIT derivation Task ${JSON.stringify(taskId)} yielded a non-string Slice prerequisite evidence ref — no JIT, no-write`,
        );
      }
    }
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
  // machine source of the dependency relation: an empty edge set is a decided
  // "no declared dependency", never a failure to resolve anything.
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
      taskObligations: planObligations,
      gitRoot,
      replanImpact,
      ...(rawNarrowCarriedSlices === undefined ? {} : { narrowCarriedSlices: rawNarrowCarriedSlices as readonly string[] }),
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

  // (6b) DEPENDENCY SATISFACTION is still proven here — and its re-readable
  // evidence is still resolved — but it is NO LONGER a dispatch field (PRD
  // Context U12): the Worker does not consume upstream outputs. Dependency
  // availability and its evidence belong to the successor-barrier /
  // producer-acceptance owners (`selectNextReadyTask` above and
  // `resolveDependencyEvidenceInConsumerBasis` here). Each DECLARED dependency
  // of this Task must still independently prove a non-empty re-readable evidence
  // set in this consumer basis:
  //
  //   - a durably accepted new-implementation predecessor ⇒ its effective
  //     outcome's re-readable acceptance evidence ref (the durable Result ref);
  //   - an accepted-Plan `EXISTING_SEAM` ⇒ that obligation's own
  //     `verification_refs` (no Work/Task/Result completion history is ever
  //     fabricated for reuse).
  //
  // Any declared dependency without one is a typed gap with zero JIT and no
  // write. The refs themselves are NOT assembled into the packet, so the retired
  // set-vs-multiset collapse has no consumer and is gone with the projection.
  for (const dependencyTaskId of declaredDependencyTaskIds) {
    let evidenceRefs: readonly string[];
    try {
      const evidence = resolveDependencyEvidenceInConsumerBasis({
        dependencyTaskId,
        durableFacts,
        acceptedPlanRef,
        planDigest,
        consumerBasis: { head: workBasis.head, worktree: workBasis.worktree },
        obligations: planObligations,
        gitRoot,
        replanImpact,
        taskOrder: taskOrder.map((entry) => entry.taskId),
        ...(rawNarrowCarriedSlices === undefined ? {} : { narrowCarriedSlices: rawNarrowCarriedSlices as readonly string[] }),
      }, { sliceId });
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
  // A declared execution_scope must authorize at least ONE write surface. The
  // dispatch face projects only the production list (test writes are a RULE), so
  // an entirely empty Plan classification would dispatch a packet with no write
  // surface at all — that is a typed gap, never a legal dispatch. A pure-test
  // Task is legal precisely because its Plan declares a test path.
  if (derivedScope.code_paths.length === 0 && derivedScope.test_paths.length === 0) {
    materializeFail(
      'invalid-derived-fact',
      `accepted Plan task ${JSON.stringify(taskId)} declares an execution_scope with neither a production nor a test path (${acceptedPlanRef}) — a scope authorising no write surface yields no JIT, no-write`,
    );
  }

  // (7b) PO / Seam are POINTERS on the dispatch face: the accepted Plan owns the
  // entities, the packet carries the Task's PO identities plus the identity and
  // basis of the Seams they point at. An older-generation accepted Plan declares
  // no entity at all ⇒ empty pointers (never a guess); the Worker then returns to
  // Brain when it hits an unbacked seam (no mechanical rule at dispatch).
  const proofEntities = readAcceptedPlanProofEntities({
    gitRoot,
    acceptedPlanRef,
    expectedPlanDigest: planDigest,
    gitBasisHead,
  });
  const proofPointers = projectTaskProofPointers({ entities: proofEntities, taskId });
  // (8) The send content IS the construct/validate pair's object. The derived
  // content is built in exactly the canonical JIT field set; the runtime
  // protected-path / list / disjointness rules stay with the validator (never
  // copied here and never relaxed).
  const jitContent: Record<string, unknown> = {
    execution_mode: 'NORMAL',
    stage_id: stageId,
    slice_id: sliceId,
    task_id: taskId,
    task_goal: staticFields.task_goal,
    plan_ref: acceptedPlanRef,
    // (PO-S96-F-01 / contracts §4.2) The JIT's `git_basis` is the EXECUTION
    // relation B — the current Work attempt's validated basis, which is also the
    // basis the Task Result acceptance compares against. The accepted Plan text
    // basis A (`gitBasisHead`) is used ONLY to read/verify the exact Plan blob
    // above (and to read the PO/Seam entities): it never binds the Worker's own
    // dispatch, so a JIT carrying A would send every Worker Result to a
    // `binding-mismatch` when A ≠ B.
    git_basis: { head: workBasis.head, worktree: workBasis.worktree },
    required_skills: [...staticFields.required_skills],
    allowed_scope: {
      code_paths: derivedScope.code_paths,
      forbidden_paths: derivedScope.forbidden_paths,
    },
    po_ids: [...proofPointers.po_ids],
    seams: proofPointers.seams.map((seam) => ({
      seam_id: seam.seam_id,
      basis_kind: seam.basis_kind,
      basis_refs: [...seam.basis_refs],
    })),
    authority_refs: [...staticFields.authority_refs],
    code_anchors: [...staticFields.code_anchors],
    done_criteria: [...staticFields.done_criteria],
    stop_conditions: [...staticFields.stop_conditions],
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