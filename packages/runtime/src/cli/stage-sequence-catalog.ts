/**
 * @proofloop/runtime — Stage 机械序列目录（单一只读聚合点）
 *
 * Authority owner of the obligation:
 * `tech-spec/contracts.md#/entities/stage-mechanical-sequence-catalog-contract`
 * (§1.3 A4) + `tech-spec/acceptance.md#/entities/STATIC-58`; Plan:
 * `delivery/stages/S74/plan.md` PO-S74-A-01 … PO-S74-A-05.
 *
 * What this module IS
 * -------------------
 * ONE read-only catalog that aggregates the MECHANICAL order of the Stage
 * lifecycle that already exists across its owners, and, for every step, a
 * pointer to the shape the operation really consumes. It adds no business
 * state machine, no route / next action, no completion permission, no new CLI
 * domain or operation, and no durable effect: Brain still decides WHETHER and
 * WHICH step runs, and every owner still performs its own typed validation and
 * its own operation semantics.
 *
 * Zero second field list (contracts §1.3 / §1.1 closed-set single source)
 * ----------------------------------------------------------------------
 * This module holds NO closed field-name set. A step's shape pointer is one of
 * exactly three kinds:
 *   - `shape-query`: the EXISTING read-only `(surface, kind)` query surface
 *     (`cli/shape-visibility.ts`, the five Authority surfaces). The pointer
 *     names the pair only; the query owner renders the closed field sets from
 *     the real owner constants at call time;
 *   - `owner-declaration`: an operation that has no shape-query surface but IS a
 *     public CLI form (`worktree create`, `integration apply`). The pointer names
 *     the OWNER declaration id + source/symbol + the owner's real validator, and
 *     resolution reads that owner constant at call time.
 *     `OWNER_DECLARATION_ACCESS` returns the owner's own `ReadonlySet` object
 *     itself — never a copy — so a drifted second list is impossible by
 *     construction.
 *   - `entry-declaration`: the TOOL-LAYER entry (`stage.rotation` — the Stage
 *     archive single command, contracts §2.6.4), which registers no CLI domain /
 *     operation at all. Its request closed set is the ENTRY owner's own exported
 *     array (`ENTRY_DECLARATION_ACCESS`), returned by identity, with the owner's
 *     real validator named beside it.
 *
 * Consequence (STATIC-58 drift criterion): an owner shape change is reflected
 * automatically; a catalog that instead embedded a snapshot of the fields would
 * be red in the static/verification legs
 * (`tests/s74-stage-sequence-catalog-static.test.mjs`,
 * `packages/runtime/test/s74-stage-sequence-catalog.test.ts`).
 *
 * Division of ownership
 * ---------------------
 *  - order constraints: `after` lists step ids that MUST have completed first.
 *    The edges are the ones the owners declare (contracts §1.3, Execute Flow
 *    Contract, Integration contract); the catalog only reports them.
 *  - step identity: `operation` names the EXISTING mechanical entry. It is
 *    normally the public CLI form (`proofloop <domain> <operation>`); the ONE
 *    exception is `stage.rotation`, whose Runtime half is the tool-layer Stage
 *    archive single command `node scripts/stage-archive.mjs`
 *    (`tech-spec/contracts.md` §2.6.4) — a wrapper that registers no CLI domain
 *    / operation, while its MES half stays the existing `wol stage-rotation`.
 *    The shape pointer names which event kind / boundary type / envelope kind /
 *    WOL operation that step addresses.
 *  - `constraint` is an operator-facing pointer note (preconditions and
 *    conditional branches). It is prose, deliberately NOT used as a machine
 *    criterion; the machine criteria are the `after` edges and the shape
 *    pointers.
 */
import {
  describeShape,
  type ShapeLayerDescription,
  type ShapeLayerId,
  type ShapeSurface,
} from './shape-visibility';
import {
  REQUEST_KNOWN_FIELDS_BY_DOMAIN,
  REQUEST_KNOWN_FIELDS_BY_OPERATION,
} from './proofloop-common';
import { STAGE_ARCHIVE_COMMAND_REQUEST_KEYS } from '../stage-archive-command';

/**
 * The closed owner-declaration ids of the mechanical operations that have no
 * shape-query surface. Each id maps to the owner's own declaration object (see
 * `OWNER_DECLARATION_ACCESS`); the id names the operation, never a field.
 */
export type StageSequenceOwnerDeclarationId =
  | 'worktree-create-request'
  // (S95-C-T01 / PO-S95-C-02, PO-S95-C-03) the SAME-ORIGIN declaration of the
  // same-lane controlled rebuild: its closed request set is the CLI owner's own
  // Set, and its validator is the mechanical Git seam that really runs it.
  | 'worktree-rebuild-request'
  | 'integration-apply-request';

/**
 * The closed ids of the TOOL-LAYER entries: operations whose Runtime half
 * registers no CLI `domain` / `operation`, so no `shape query` surface answers
 * their request. The id names the operation; the closed request set is the
 * entry owner's own exported declaration (see `ENTRY_DECLARATION_ACCESS`).
 */
export type StageSequenceEntryDeclarationId = 'stage-archive-command-request';

/** One step's shape pointer: the existing query pair, or the real owner declaration. */
export type StageSequenceShapePointer =
  | {
      readonly pointer: 'shape-query';
      readonly surface: ShapeSurface;
      readonly kind: string;
    }
  | {
      readonly pointer: 'owner-declaration';
      readonly declaration: StageSequenceOwnerDeclarationId;
      /** Root-relative source file that declares the owner request closed set. */
      readonly source: string;
      /** The owner declaration symbol inside `source` (a pointer, not a field list). */
      readonly symbol: string;
      /** The owner validator that really consumes that declaration. */
      readonly validator: { readonly source: string; readonly symbol: string };
    }
  /**
   * (S96-D-T01 / PO-S96-D-01; contracts §2.6.4) The TOOL-LAYER entry: a script
   * that registers no CLI domain / operation and therefore has no `shape query`
   * surface. Its request closed set is the entry owner's own exported array
   * (`ENTRY_DECLARATION_ACCESS` returns that array itself — the catalog keeps no
   * copy), and the pointer names that declaration + its validator.
   */
  | {
      readonly pointer: 'entry-declaration';
      readonly declaration: StageSequenceEntryDeclarationId;
      /** Root-relative source file that declares the entry's closed request set. */
      readonly source: string;
      /** The entry owner's exported declaration symbol inside `source`. */
      readonly symbol: string;
      /** The entry validator that really consumes that declaration. */
      readonly validator: { readonly source: string; readonly symbol: string };
    };

/**
 * (S123-B-T01 / PO-S123-B-01..B-10; contracts §1.10
 * `flow-request-shape-quick-reference`) ONE owner validation declaration a
 * step's request is really judged by. It is a POINTER (file + symbol + role),
 * never a field list: the quick reference reads the real owner declarations at
 * call time and the static leg proves the named symbol exists.
 */
export interface StageSequenceValidationSource {
  /** Root-relative source file that declares the validator. */
  readonly source: string;
  /** The validator / declaration symbol inside `source`. */
  readonly symbol: string;
  /** What this declaration validates (operator-facing scope label). */
  readonly role: string;
}

/**
 * ONE common rejection cause of a step (contracts §1.10: 常见拒绝原因 and
 * 修正形状 + owner 指针). `matches` are message tokens used to select the
 * relevant cause for an ACTUAL refusal; `trigger` / `correction` are prose and
 * never a second field table. The owner pointer names the real validator.
 */
export interface StageSequenceRejectionHint {
  readonly matches: readonly string[];
  readonly trigger: string;
  readonly correction: string;
  readonly owner: { readonly source: string; readonly symbol: string };
}

/**
 * ONE conditional branch of a step whose operation has distinct request
 * conditions/halves (integration apply NORMAL vs MES_MAINTENANCE; the Stage
 * archive tool entry vs its `artifact-archive` boundary half vs its
 * `wol stage-rotation` MES half). The branch is declared INSIDE the one step
 * (never a second operation table).
 */
export interface StageSequenceBranch {
  readonly id: string;
  readonly operation: string;
  readonly condition: string;
  readonly validation_sources: readonly StageSequenceValidationSource[];
  readonly common_rejections: readonly StageSequenceRejectionHint[];
}

/** One field of a rendered quick-reference layer (derived from the owner shape). */
export interface FlowShapeReferenceField {
  readonly name: string;
  readonly presence: string;
  readonly enum_values?: readonly string[];
  readonly nested_fields?: readonly FlowShapeReferenceField[];
  readonly element_fields?: readonly FlowShapeReferenceField[];
}

/** One rendered layer of a step's request shape (owner declaration at call time). */
export interface FlowShapeReferenceLayer {
  readonly layer: ShapeLayerId;
  readonly fields: readonly FlowShapeReferenceField[];
  readonly unknown_fields_allowed: false;
  readonly closed_value_sets: readonly (readonly string[])[];
  readonly notes: readonly string[];
}

/** ONE step of the flow request-shape quick reference (catalog order preserved). */
export interface FlowShapeReferenceStep {
  readonly step_id: string;
  readonly operation: string;
  readonly after: readonly string[];
  readonly condition: string;
  readonly shape: StageSequenceShapePointer;
  readonly layers: readonly FlowShapeReferenceLayer[];
  /** `<layer>.<field>` paths, the same value-delivery keys as the active handoff. */
  readonly field_paths: readonly string[];
  readonly validation_sources: readonly StageSequenceValidationSource[];
  readonly common_rejections: readonly StageSequenceRejectionHint[];
  readonly branches: readonly StageSequenceBranch[];
}

/**
 * The terminal publish reference (contracts §1.10: 终态按独立的 terminal 发布
 * 条件关联). It is deliberately NOT a catalog step: a Stage rotation is not a
 * project-ready signal, so the terminal is associated here as its own condition.
 */
export interface FlowShapeReferenceTerminal {
  readonly operation: string;
  readonly family: string;
  readonly condition: string;
  readonly layers: readonly FlowShapeReferenceLayer[];
  readonly field_paths: readonly string[];
  readonly validation_sources: readonly StageSequenceValidationSource[];
  readonly common_rejections: readonly StageSequenceRejectionHint[];
}

/** The one-read flow request-shape quick reference (Execute → 收口). */
export interface FlowShapeReference {
  readonly steps: readonly FlowShapeReferenceStep[];
  readonly terminal: FlowShapeReferenceTerminal;
}

/** Typed refusal of the flow quick reference (existing CLI input family). */
export interface FlowShapeReferenceResolution {
  readonly ok: boolean;
  readonly reference?: FlowShapeReference;
  readonly code?: 'RUNTIME.INPUT_INVALID';
  readonly message?: string;
}

/** ONE operation-specific correction selected from a REAL refusal. */
export interface FlowShapeRefusalGuidance {
  readonly step_id: string;
  readonly branch_id?: string;
  readonly condition: string;
  readonly field_paths: readonly string[];
  readonly trigger: string;
  readonly correction: string;
  readonly owner: { readonly source: string; readonly symbol: string };
}
/** One step of the Stage mechanical sequence (closed descriptor key set). */
export interface StageSequenceStep {
  readonly id: string;
  /**
   * The EXISTING mechanical entry: normally the public CLI form
   * (`proofloop <domain> <operation>`). The ONE exception is `stage.rotation`,
   * which names the tool-layer Stage archive script
   * (`node scripts/stage-archive.mjs`, contracts §2.6.4) — a wrapper that
   * registers no CLI domain / operation; its MES half stays the existing
   * `wol stage-rotation`.
   */
  readonly operation: string;
  /** Pointer to the shape owner the operation consumes. */
  readonly shape: StageSequenceShapePointer;
  /** Step ids that must have completed before this step (real order constraints). */
  readonly after: readonly string[];
  /** Operator-facing pointer note (preconditions / conditional branches). Prose, not a criterion. */
  readonly constraint: string;
  /**
   * (S123-B-T01 / contracts §1.10) The real owner validator declarations this
   * step's request is judged by. Pointers only — no field list lives here.
   */
  readonly validation_sources?: readonly StageSequenceValidationSource[];
  /** (S123-B-T01 / contracts §1.10) Common rejection causes + correction + owner pointer. */
  readonly common_rejections?: readonly StageSequenceRejectionHint[];
  /** (S123-B-T01 / contracts §1.10) Conditional branches / halves of this ONE step. */
  readonly branches?: readonly StageSequenceBranch[];
}

/**
 * The successful resolution of one step's shape pointer.
 * `layers` is the owner-declared layer axis of a shape-query pointer; it is
 * empty for an owner declaration (that owner declares one flat closed set).
 */
export interface ResolvedStageSequenceShape {
  readonly ok: true;
  readonly pointer: 'shape-query' | 'owner-declaration' | 'entry-declaration';
  /**
   * The owner-declared LAYER axis, in the owner's own order. A `shape-query`
   * pointer carries the query renderer's layers; the declaration pointers are flat
   * closed sets, whose members ARE the request root, so their single layer is
   * `request-root`.
   */
  readonly layers: readonly ShapeLayerId[];
  /**
   * The owner-declared field PATHS of this shape — `<layer>.<field>` for the
   * layered shapes, so the SAME field name in two layers stays two entries (no
   * deduplicated bare names: `payload.stage_id` is not `binding.stage_id`).
   * A flat declaration's members are the request root's own members, so their
   * path IS the owner's field name.
   *
   * For an `entry-declaration` pointer this array IS the owner's own exported
   * array object (identity, never a copy).
   */
  readonly fields: readonly string[];
}

/** Typed refusal of a shape pointer that does not resolve (existing CLI input family). */
export interface UnresolvedStageSequenceShape {
  readonly ok: false;
  readonly code: 'RUNTIME.INPUT_INVALID';
  readonly message: string;
}

export type StageSequenceShapeResolution = ResolvedStageSequenceShape | UnresolvedStageSequenceShape;

/**
 * The closed owner-declaration accessors. Each one RETURNS THE OWNER'S OWN
 * DECLARATION OBJECT (identity, never a copy): `worktree create` consumes the
 * CLI closed request set `REQUEST_KNOWN_FIELDS_BY_OPERATION['worktree:create']`,
 * `integration apply` consumes `REQUEST_KNOWN_FIELDS_BY_DOMAIN.integration`.
 * The Sets are read at call time, so an owner change is reflected without any
 * second list to maintain here.
 */
export const OWNER_DECLARATION_ACCESS: Readonly<
  Record<StageSequenceOwnerDeclarationId, () => ReadonlySet<string>>
> = {
  'worktree-create-request': () => REQUEST_KNOWN_FIELDS_BY_OPERATION['worktree:create'],
  'worktree-rebuild-request': () => REQUEST_KNOWN_FIELDS_BY_OPERATION['worktree:rebuild'],
  'integration-apply-request': () => REQUEST_KNOWN_FIELDS_BY_DOMAIN.integration,
};

/**
 * The TOOL-LAYER entry declarations this catalog addresses, by closed id. Each
 * accessor returns the ENTRY OWNER'S OWN exported array — never a copy — so a
 * drifted second list is impossible by construction (STATIC-58 drift criterion).
 */
export const ENTRY_DECLARATION_ACCESS: Readonly<
  Record<StageSequenceEntryDeclarationId, () => readonly string[]>
> = {
  'stage-archive-command-request': () => STAGE_ARCHIVE_COMMAND_REQUEST_KEYS,
};

/** One frozen step descriptor (the catalog is a read-only constant). */
function defineStep(step: StageSequenceStep): StageSequenceStep {
  const frozenSources = step.validation_sources?.map((source) => Object.freeze({ ...source, role: source.role }));
  const frozenRejections = step.common_rejections?.map((hint) =>
    Object.freeze({
      ...hint,
      matches: Object.freeze([...hint.matches]),
      owner: Object.freeze({ ...hint.owner }),
    }),
  );
  const frozenBranches = step.branches?.map((branch) =>
    Object.freeze({
      ...branch,
      validation_sources: Object.freeze(branch.validation_sources.map((source) => Object.freeze({ ...source }))),
      common_rejections: Object.freeze(
        branch.common_rejections.map((hint) =>
          Object.freeze({
            ...hint,
            matches: Object.freeze([...hint.matches]),
            owner: Object.freeze({ ...hint.owner }),
          }),
        ),
      ),
    }),
  );
  return Object.freeze({
    ...step,
    shape: Object.freeze({ ...step.shape }) as StageSequenceShapePointer,
    after: Object.freeze([...step.after]),
    ...(frozenSources === undefined ? {} : { validation_sources: Object.freeze(frozenSources) }),
    ...(frozenRejections === undefined ? {} : { common_rejections: Object.freeze(frozenRejections) }),
    ...(frozenBranches === undefined ? {} : { branches: Object.freeze(frozenBranches) }),
  });
}

/**
 * The ordered step list. It is frozen into the ONE exported catalog constant
 * below; every step's `after` edges are the owners' declared precedence.
 *
 * Ordering follows the owners' declared precedence (contracts §1.3 A4): planning
 * single-unit acceptance, canonical lane worktree create/reuse → `execute.lane.start` →
 * `execute.task.start`, Task Result acceptance, Slice CV, post-final-CV-PASS
 * `slice-output` (candidate freeze) → `integration apply` → cleanup, Stage
 * Review (PASS → the Review Evidence unit carries the accepted-stage support /
 * `STAGE_ACCEPTED`; FINDINGS/BLOCKED → only the MES operational Finding) →
 * `wol stage-rotation`. The per-Slice steps
 * (worktree … cleanup) repeat for every planned Slice of the Stage before the
 * stage-level Review steps; the `after` edges express the direct mechanical
 * prerequisite of ONE lane, and the stage-level steps additionally require the
 * whole planned Slice set to be integrated / cleaned (owner: Execute Flow
 * Contract §2.7).
 */
const stageSequenceStepList: StageSequenceStep[] = [
    // (S111-A-T02 / PO-S111-A-05; contracts §1.3 / §9.1) NORMAL Planning
    // acceptance is ONE mechanical publish step: the same controlled publish
    // derives the PVR, the PA and their unique `plan-acceptance-support`
    // edge. The historical two-carrier PVR phase is retired from the
    // mechanical sequence (history stays read-only compatible; a
    // `publish_mode: verification` write is not a normal sequence step).
    {
      id: 'planning.pa-publish',
      operation: 'proofloop evidence publish',
      shape: { pointer: 'shape-query', surface: 'evidence-publish', kind: 'planning' },
      after: [],
      constraint:
        'NORMAL 单段接纳发布：Brain 接纳当前候选的 SPV `PLAN_READY` 后一次发布 Planning Evidence unit，由同一受控发布派生 PVR、PA 与唯一 plan-acceptance-support（PA → 该 PVR）；同一 (stage, delivery_cycle) 内唯一 current accepted tip（owner: .agents/contracts/brain/automation/planning.md §2.4 / planning-acceptance-succession）。PVR 与 PA 都由 Evidence publish 承载，MES 不再物化这两类非 Execute 事实；历史双载体只读兼容，不经本步骤新建。',
      validation_sources: [
        { source: 'packages/runtime/src/evidence/flow-evidence-publish.ts', symbol: 'validateRequest', role: 'publish request / subject / basis / event 与 NORMAL Planning 单段发布校验' },
        { source: 'packages/runtime/src/cli/proofloop-common.ts', symbol: 'REQUEST_KNOWN_FIELDS_BY_OPERATION', role: 'evidence publish 请求根闭集' },
      ],
    },
    {
      id: 'execute.lane-worktree',
      operation: 'proofloop worktree create',
      shape: {
        pointer: 'owner-declaration',
        declaration: 'worktree-create-request',
        source: 'packages/runtime/src/cli/proofloop-common.ts',
        symbol: "REQUEST_KNOWN_FIELDS_BY_OPERATION['worktree:create']",
        validator: { source: 'packages/runtime/src/git-worktree.ts', symbol: 'createGitWorktree' },
      },
      after: ['planning.pa-publish'],
      constraint:
        'create 或复用真实 canonical lane worktree；Runtime 返回 canonical relative path `.proofloop/worktrees/<stage>-<slice>`，Brain 原样用作 Worker cwd 与后续 lane identity（owner: .agents/contracts/brain/automation/execute.md §2.1；worktree mechanical ownership: .agents/contracts/brain/automation/runtime.md）。',
      validation_sources: [
        { source: 'packages/runtime/src/cli/proofloop-common.ts', symbol: 'REQUEST_KNOWN_FIELDS_BY_OPERATION', role: 'worktree create 请求根闭集' },
        { source: 'packages/runtime/src/git-worktree.ts', symbol: 'createGitWorktree', role: 'lane worktree 创建 / 复用校验' },
      ],
    },
    {
      id: 'execute.lane.start',
      operation: 'proofloop mes materialize',
      shape: { pointer: 'shape-query', surface: 'mes-materialize', kind: 'execute.lane.start' },
      after: ['execute.lane-worktree'],
      constraint:
        '强制点：机械 lane basis 必须是 canonical lane 路径、同一 Git common repository、且工作树实际 HEAD 就是申报 head（owner: successor-barrier isLaneBasisActuallyCheckedOut，被 semantic-event-lane 调用）；失败 = binding-mismatch、不产生 Work。条件分支：A ≠ B 必须带显式 authorized_execution_basis。',
      validation_sources: [
        { source: 'packages/runtime/src/mes/semantic-event-lane.ts', symbol: 'laneStartHandler', role: 'execute.lane.start 的 lane basis / Work 身份校验' },
        { source: 'packages/runtime/src/mes/materialize.ts', symbol: 'collectMesBindingShapeFindings', role: 'semantic-event binding 闭集校验' },
      ],
    },
    {
      id: 'execute.task.start',
      operation: 'proofloop mes materialize',
      shape: { pointer: 'shape-query', surface: 'mes-materialize', kind: 'execute.task.start' },
      after: ['execute.lane.start'],
      constraint:
        'Brain 按同一 Lane actionToken 逐 Task 投影 JIT Read Set 后启动 current Task；不含 future Task body（owner: .agents/contracts/brain/automation/execute.md §2.1 / §2.2）。',
      validation_sources: [
        { source: 'packages/runtime/src/mes/semantic-event-task-start.ts', symbol: 'taskStartHandler', role: 'execute.task.start 的 current Task / JIT 投影校验' },
      ],
    },
    {
      id: 'execute.task-result',
      operation: 'proofloop envelope construct',
      shape: { pointer: 'shape-query', surface: 'envelope', kind: 'worker_result' },
      after: ['execute.task.start'],
      constraint:
        'Worker 经 envelope family 同源入口构造并校验 Task Result（字段闭集 owner: worker/references/worker-template.md，经 worker-cv-family 机制入口；Herdr Link 投递）。',
      validation_sources: [
        { source: 'packages/runtime/src/envelope/worker-cv-family.ts', symbol: 'validateWorkerResultEnvelope', role: 'worker_result 信封闭集校验' },
      ],
    },
    {
      id: 'execute.task-result.accept',
      operation: 'proofloop mes materialize',
      shape: { pointer: 'shape-query', surface: 'mes-materialize', kind: 'execute.task_result.accept' },
      after: ['execute.task-result'],
      constraint:
        'Brain 校验 binding/schema/Git basis 后返回 closed TASK_RESULT_ACK；NORMAL 经 MES transaction layer 物化为 semantic event，MES_MAINTENANCE 只形成结构化 Link evidence（owner: execute.md §2.2；outcome-recording-and-reuse）。',
      validation_sources: [
        { source: 'packages/runtime/src/mes/semantic-event-task-result.ts', symbol: 'taskResultAcceptHandler', role: 'execute.task_result.accept 的 binding / result 校验' },
      ],
    },
    {
      id: 'execute.slice-candidate-ready',
      operation: 'proofloop envelope construct',
      shape: { pointer: 'shape-query', surface: 'envelope', kind: 'worker_result' },
      after: ['execute.task-result.accept'],
      constraint:
        '全部 Task Result 已被接纳且 self-check 通过后，Worker 以 taskless worker_result 返回 SLICE_CANDIDATE_READY；它不是 CV PASS 或 Slice Commit，唯一合法下一跳是独立 CV（owner: execute.md §2.3）。',
      validation_sources: [
        { source: 'packages/runtime/src/envelope/worker-cv-family.ts', symbol: 'validateWorkerResultEnvelope', role: 'taskless worker_result 信封闭集校验' },
      ],
    },
    {
      id: 'execute.cv-result',
      operation: 'proofloop mes materialize',
      shape: { pointer: 'shape-query', surface: 'mes-materialize', kind: 'execute.cv_result' },
      after: ['execute.slice-candidate-ready'],
      constraint:
        'Slice-level CV 独立重证后产出 verdict；FINDINGS/BLOCKED 走 bounded repair / recheck，只有 final current CV PASS 才允许进入 candidate publication（owner: execute.md §2.4 / §2.5）。',
      validation_sources: [
        { source: 'packages/runtime/src/mes/semantic-event-cv.ts', symbol: 'assertCvPoRefutationClosure', role: 'execute.cv_result 的逐 PO 反驳闭包与判决一致性校验' },
        { source: 'packages/runtime/src/mes/semantic-event-cv.ts', symbol: 'cvResultHandler', role: 'CV result payload / lane token 校验' },
      ],
      common_rejections: [
        {
          matches: ['unknown payload field', 'requires caller-owned field', 'requires a CV result object'],
          trigger: '`payload` 提交了 `cv_result`，而 family 的 caller field 是 `result`。',
          correction: '`execute.cv_result` 的 payload 只接受 owner 声明的 `result` / `lane_action_token` / `po_refutations`；CV 判决内容放在 `payload.result`。',
          owner: { source: 'packages/runtime/src/mes/semantic-event-cv.ts', symbol: 'cvResultHandler' },
        },
        {
          matches: [`po_refutations`],
          trigger: '有绑定 PO 的 Slice 漏交、重复、乱序或状态与判决矛盾的逐项反驳，或没有绑定 PO 却多报 `po_refutations`。',
          correction: '当前 accepted Plan 为该 Slice 绑定的每个 PO 恰交一条 `VERIFIED | FAILED`，按 dispatch PO 顺序且与 `result` 的 obligation 列表一致；无绑定 PO 时省略该字段。',
          owner: { source: 'packages/runtime/src/mes/semantic-event-cv.ts', symbol: 'assertCvPoRefutationClosure' },
        },
      ],
    },
    {
      id: 'execute.slice-output',
      operation: 'proofloop boundary close',
      shape: { pointer: 'shape-query', surface: 'boundary-close', kind: 'slice-output' },
      after: ['execute.cv-result'],
      constraint:
        'post-final-CV-PASS candidate freeze：把 CV 已通过且仍 current 的 Slice worktree 内容机械固定为 candidate commit，并建立/确认 durable attempt-scoped candidate ref；expected_worktree 必须等于同一 current lane identity（owner: commit-boundary.md）。',
      validation_sources: [
        { source: 'packages/runtime/src/git-boundary.ts', symbol: 'closeGitBoundary', role: 'slice-output 的 index / worktree / scope / Git 冻结校验' },
        { source: 'packages/runtime/src/execute/slice-output-derivation.ts', symbol: 'deriveSliceOutput', role: 'current lane Work 与 attempt scope 派生校验' },
      ],
      common_rejections: [
        {
          matches: ['INDEX_NOT_EMPTY', 'index'],
          trigger: 'Git index 非空（临时暂存未撤）。',
          correction: '只撤除临时暂存（例如 `git restore --staged <path>`），保留工作树改动；核验冻结所需声明在实际跟踪基线（当前 HEAD）可读后，以空 index 重试。',
          owner: { source: 'packages/runtime/src/git-boundary.ts', symbol: 'closeGitBoundary' },
        },
        {
          matches: [`attempt_scope`],
          trigger: '`attempt_scope` 与当前 lane Work 派生的 attempt scope 不一致，或从无 attempt tag 的 Work 手工填写。',
          correction: '省略 `attempt_scope`，或只用当前 lane Work 派生的值；该 identity 由 Runtime 派生，不能手工组装。',
          owner: { source: 'packages/runtime/src/execute/slice-output-derivation.ts', symbol: 'deriveSliceOutput' },
        },
      ],
    },
    {
      id: 'execute.git-candidate',
      operation: 'proofloop mes materialize',
      shape: { pointer: 'shape-query', surface: 'mes-materialize', kind: 'execute.git_candidate' },
      after: ['execute.slice-output'],
      constraint:
        '把 slice-output 的机械 Git 结果交给 execute.git_candidate semantic event；只有接受结果匹配 slice-output 后 candidateRefDurable 成立、进入 READY_TO_INTEGRATE（owner: execute.md §2.5；commit-boundary.md Git lifecycle handoff）。',
      validation_sources: [
        { source: 'packages/runtime/src/mes/semantic-event-git.ts', symbol: 'GIT_CANDIDATE_ENTRY', role: 'execute.git_candidate 的 caller 字段与派生 candidate_ref 声明' },
        { source: 'packages/runtime/src/mes/semantic-event-git.ts', symbol: 'gitCandidateHandler', role: '冻结提交 / 父基线 / 变更集合一致性校验' },
      ],
      common_rejections: [
        {
          matches: [`candidate_ref`],
          trigger: '把派生的 `candidate_ref` 当作调用字段提交。',
          correction: '调用方提交 `stage_id` / `slice_id` / `candidate_base_ref` / `commit_sha` / `changed_files`；`candidate_ref` 由 `slice-output` 结果派生，不是请求字段。',
          owner: { source: 'packages/runtime/src/mes/semantic-event-git.ts', symbol: 'GIT_CANDIDATE_ENTRY' },
        },
        {
          matches: [`candidate_base_ref`, `commit_sha`, `changed_files`],
          trigger: '提交的冻结提交、父基线或变更集合与 slice-output 结果不匹配。',
          correction: '使用 `slice-output` 结果中的 `commit_sha` / `candidate_base_ref` / `changed_files` 原值。',
          owner: { source: 'packages/runtime/src/mes/semantic-event-git.ts', symbol: 'gitCandidateHandler' },
        },
      ],
    },
    {
      id: 'execute.integration-apply',
      operation: 'proofloop integration apply',
      shape: {
        pointer: 'owner-declaration',
        declaration: 'integration-apply-request',
        source: 'packages/runtime/src/cli/proofloop-common.ts',
        symbol: 'REQUEST_KNOWN_FIELDS_BY_DOMAIN.integration',
        validator: { source: 'packages/runtime/src/git-integration.ts', symbol: 'applyIntegration' },
      },
      after: ['execute.git-candidate'],
      constraint:
        '独立机械 Integration 事务（不是 boundary close）。前置条件：目标工作树干净（含未忽略的未跟踪文件）+ index 为空，由 applyIntegration 的 prechecks 判定（owner: git-integration.ts / .agents/contracts/brain/automation/integration.md）；MES_MAINTENANCE 分支先在 isolated maintenance evidence worktree 校验 quarantine。expected_worktree 的目标归属由 git-integration 的 owner 声明（INTEGRATION_EXPECTED_WORKTREE_TARGETS）给出：NORMAL = canonical Project Root（主仓，必须 "."）；MES_MAINTENANCE = 已授权维护例外，只在中立的 isolated maintenance evidence worktree（非 "."）执行。',
      validation_sources: [
        { source: 'packages/runtime/src/git-integration.ts', symbol: 'collectIntegrationRequestShapeFindings', role: 'integration apply 的字段 / 分支 / 绑定一致性校验' },
        { source: 'packages/runtime/src/git-integration.ts', symbol: 'applyIntegration', role: 'Integration Git 事务（prechecks / apply / commit）' },
      ],
      branches: [
        {
          id: 'normal',
          operation: 'proofloop integration apply',
          condition: 'NORMAL：`expected_worktree` 必须是 canonical Project Root（"."），不得携带 `maintenance_binding`；候选 ref / 父基线 / paths 来自 CV PASS 候选。',
          validation_sources: [
            { source: 'packages/runtime/src/git-integration.ts', symbol: 'collectIntegrationRequestShapeFindings', role: 'NORMAL 分支字段与目标一致性校验' },
          ],
          common_rejections: [
            {
              matches: [`expected_branch`],
              trigger: '`expected_branch` 不是目标工作树当前分支。',
              correction: '读取目标工作树当前分支名并原样提交 `expected_branch`。',
              owner: { source: 'packages/runtime/src/git-integration.ts', symbol: 'collectIntegrationRequestShapeFindings' },
            },
            {
              matches: [`maintenance_binding`],
              trigger: 'NORMAL 请求携带 `maintenance_binding`。',
              correction: 'NORMAL 不携带维护绑定；只有 MES_MAINTENANCE 才要求 `maintenance_binding`。',
              owner: { source: 'packages/runtime/src/git-integration.ts', symbol: 'collectIntegrationRequestShapeFindings' },
            },
            {
              matches: [`expected_worktree`],
              trigger: '`expected_worktree` 与 NORMAL 目标不符。',
              correction: 'NORMAL 的 `expected_worktree` 必须是 "."（canonical Project Root）；MES_MAINTENANCE 才使用已授权的 isolated maintenance evidence worktree。',
              owner: { source: 'packages/runtime/src/git-integration.ts', symbol: 'collectIntegrationRequestShapeFindings' },
            },
          ],
        },
        {
          id: 'maintenance',
          operation: 'proofloop integration apply',
          condition: 'MES_MAINTENANCE：必须携带 frozen / forensic / audit 的 exact `maintenance_binding`，且 `expected_worktree` 为已授权 isolated maintenance evidence worktree（非 "."）。',
          validation_sources: [
            { source: 'packages/runtime/src/git-integration.ts', symbol: 'collectIntegrationRequestShapeFindings', role: 'MES_MAINTENANCE 分支绑定与目标一致性校验' },
          ],
          common_rejections: [
            {
              matches: [`maintenance_binding`],
              trigger: 'MES_MAINTENANCE 漏交 `maintenance_binding`，或绑定不是 frozen / forensic / audit 的 exact tuple。',
              correction: '提交完整 `maintenance_binding`（`frozen_snapshot_ref` / `frozen_snapshot_sha256` / `frozen_fact_count` / `forensic_ref` / `forensic_sha256` / `audit_ref` / `audit_sha256`）。',
              owner: { source: 'packages/runtime/src/git-integration.ts', symbol: 'collectIntegrationRequestShapeFindings' },
            },
            {
              matches: [`expected_worktree`],
              trigger: 'MES_MAINTENANCE 的 `expected_worktree` 指向 "." 或不属于已授权维护工作树。',
              correction: '使用维护例外授权的 isolated maintenance evidence worktree 路径（非 "."）。',
              owner: { source: 'packages/runtime/src/git-integration.ts', symbol: 'collectIntegrationRequestShapeFindings' },
            },
          ],
        },
      ],
    },
    // (S95-C-T01 / PO-S95-C-02, PO-S95-C-03; contracts §4.7「同 lane 重建」)
    // The CONFLICT branch of `execute.integration-apply`: the same origin itself
    // declares the two successors, so the successful apply lands on
    // `execute.git-integration` and the REAL three-way conflict lands here — one
    // `after` graph, no second step table. The step addresses the sealed CLI
    // operation whose closed request set and validator are the worktree owner's
    // own declarations, so no raw `git rebase` / `git reset` is reachable.
    {
      id: 'execute.lane-rebuild',
      operation: 'proofloop worktree rebuild',
      shape: {
        pointer: 'owner-declaration',
        declaration: 'worktree-rebuild-request',
        source: 'packages/runtime/src/cli/proofloop-common.ts',
        symbol: "REQUEST_KNOWN_FIELDS_BY_OPERATION['worktree:rebuild']",
        validator: { source: 'packages/runtime/src/git-worktree.ts', symbol: 'rebuildGitWorktreeLane' },
      },
      // (S95-C-T02 C-i refactor) The precondition is a RESULT CONDITION, not an
      // `after` edge: the step is reachable ONLY from `execute.integration-apply`'s
      // typed non-success result `INTEGRATION.CONFLICT` (already accepted by the
      // Brain) — `tech-spec/contracts.md#/entities/parallel-stage-integration-contract`
      // 「冲突授权」. Owner-declared REQUIRED precedence is a different thing, so no
      // edge is declared here; the SUCCESS result therefore keeps its ONE
      // determined successor `execute.git-integration` and a successful apply can
      // never read a branch instead of handing that successor off.
      after: [],
      constraint:
        '结果条件分支（前置 = `execute.integration-apply` 的 typed `INTEGRATION.CONFLICT` 且 Brain 已接纳该 exact Finding；不是 owner 声明的必需 precedence，故不声明 after 边）：Runtime 在原 canonical lane、以冲突时记录的 Stage HEAD 为固定新 base，用 Git 自身 rebase 原候选增量并把 lane 还原成待验证树；冻结的旧 candidate ref / 旧 CV / 旧 Task 事实不动，冲突处只解决 Git 标出的路径。请求只带 lane 身份与 durable Finding ref，冲突三元组由 Runtime 从该 Finding 重读；重启按 Git rebase 状态、重建单提交或自身 reflog 与同一树核对（owner: .agents/contracts/brain/automation/execute.md；git-worktree.ts rebuildGitWorktreeLane）。',
      validation_sources: [
        { source: 'packages/runtime/src/git-worktree.ts', symbol: 'rebuildGitWorktreeLane', role: '同 lane 冲突重建的 lane / Finding / Git 状态校验' },
      ],
    },
    {
      id: 'execute.git-integration',
      operation: 'proofloop mes materialize',
      shape: { pointer: 'shape-query', surface: 'mes-materialize', kind: 'execute.git_integration' },
      after: ['execute.integration-apply'],
      constraint:
        '把成功的 Integration Git 事实交给 execute.git_integration semantic event；NORMAL 形成 INTEGRATED，MES_MAINTENANCE 只形成 Git evidence（owner: execute.md §2.6/§2.7）。',
      validation_sources: [
        { source: 'packages/runtime/src/mes/semantic-event-git.ts', symbol: 'GIT_INTEGRATION_ENTRY', role: 'execute.git_integration 的 caller 字段与 integration_result 声明' },
        { source: 'packages/runtime/src/mes/semantic-event-git.ts', symbol: 'gitIntegrationHandler', role: 'integration_result 与真实 apply 结果 / 当前 Work 绑定的一致性校验' },
      ],
      common_rejections: [
        {
          matches: [`integration_result`],
          trigger: '`integration_result` 与真实 `proofloop integration apply` 成功结果不一致（被篡改或来自别的分支）。',
          correction: '原样使用该次 `integration apply` 的成功结果；嵌套五字段必须逐项相等、`dirty_after` 必须为空。',
          owner: { source: 'packages/runtime/src/mes/semantic-event-git.ts', symbol: 'gitIntegrationHandler' },
        },
        {
          matches: [`evidence_binding`, `binding`, 'finds no current accepted Plan generation'],
          trigger: 'binding 不是当前 Work / Git 基线，或把 apply 入参当作集成事实。',
          correction: '使用当前 Work 事实的 binding（可省略版本字段让 Runtime 从 Work 解析）；物化请求的 `integration_result` 必须来自真实 apply 结果，不能用 apply 入参或维护模式结果替代。',
          owner: { source: 'packages/runtime/src/mes/semantic-event-git.ts', symbol: 'GIT_INTEGRATION_ENTRY' },
        },
      ],
    },
    {
      id: 'execute.lane-cleanup',
      operation: 'proofloop wol cleanup',
      shape: { pointer: 'shape-query', surface: 'wol', kind: 'cleanup' },
      after: ['execute.git-integration'],
      constraint:
        '一次 wol cleanup 完成该 lane 的 cleanup：Runtime 半边（worktree 移除 + postcondition，幂等 already-absent）成功后才执行 MES 半边（execute.git_cleanup 物化）；MES 拒绝不回滚已完成的移除，修复后按原请求重放（owner: execute.md §2.7；wol.ts）。',
      validation_sources: [
        { source: 'packages/runtime/src/wol.ts', symbol: 'runWol', role: 'wol cleanup 的 Runtime 半边与 MES 半边校验' },
      ],
    },
    {
      id: 'stage.review-envelope',
      operation: 'proofloop envelope validate',
      shape: { pointer: 'shape-query', surface: 'envelope', kind: 'review_result_envelope' },
      after: ['execute.lane-cleanup'],
      constraint:
        '对完整 planned Slice 集合取得 EXECUTION_READY_FOR_REVIEW 后，stage-reviewer 在 integrated snapshot 上独立重证并返回 review_result_envelope；条件分支：PASS 才继续，FINDINGS/BLOCKED 回 Brain 仲裁（owner: stage-review.md；execute.md §2.7）。就绪判定本身由同一收口处的唯一只读调用取得：`proofloop stage-readiness`（canonical 项目根一次调用，不传 Slice 集合 / Plan graph / basis / impact / 事实；返回 ready / not-ready + 各 planned Slice 原因或既有 typed 缺口，不返回下一步动作、不作为新 Gate；owner: execute.md §2.7、contracts §4.4）。',
      validation_sources: [
        { source: 'packages/runtime/src/envelope/review-envelope.ts', symbol: 'REVIEW_SCHEMA', role: 'review_result_envelope 的字段闭集与枚举声明' },
      ],
    },
    {
      id: 'stage.review-findings',
      operation: 'proofloop mes materialize',
      shape: { pointer: 'shape-query', surface: 'mes-materialize', kind: 'execute.stage_review' },
      after: ['stage.review-envelope'],
      constraint:
        '条件分支（FINDINGS / BLOCKED）：只有非 PASS 的 operational Finding 进 MES，且同一写入必须带显式 evidence_binding 指明已发布的精确 Review unit（同一 Review identity 的 result + finding 配对）；Review result 与 accepted stage 仍不进 MES。PASS 或不可判定 outcome 经 execute.stage_review 是 typed no-write（owner: semantic-event-review.ts resolveStageReviewMesExit；review-result-contract）。',
      validation_sources: [
        { source: 'packages/runtime/src/mes/semantic-event-review.ts', symbol: 'stageReviewHandler', role: 'execute.stage_review 的 FINDINGS / BLOCKED 分支与 evidence_binding 校验' },
      ],
    },
    {
      id: 'stage.review-publish',
      operation: 'proofloop evidence publish',
      shape: { pointer: 'shape-query', surface: 'evidence-publish', kind: 'review' },
      after: ['stage.review-envelope'],
      constraint:
        '条件分支（PASS）：STAGE_ACCEPTED 由 Review PASS Evidence unit 承载——该 unit 携带恰好一个 accepted stage fact 作为 accepted-stage support（review-result-support），B2 / B3 载体随同一个 controlled commit 落盘（review_report）；MES 不写 Stage fact，不产生 Gate/Receipt（owner: review-result-contract / family-review.ts / stage-review.md）。',
      validation_sources: [
        { source: 'packages/runtime/src/evidence/flow-evidence-publish.ts', symbol: 'deriveNonPlanningUnit', role: 'review family 的 Review PASS 单元派生与 owner 接纳校验' },
      ],
    },
    {
      id: 'stage.rotation',
      operation: 'node scripts/stage-archive.mjs',
      shape: {
        pointer: 'entry-declaration',
        declaration: 'stage-archive-command-request',
        source: 'packages/runtime/src/stage-archive-command.ts',
        symbol: 'STAGE_ARCHIVE_COMMAND_REQUEST_KEYS',
        validator: {
          source: 'packages/runtime/src/stage-archive-command.ts',
          symbol: 'validateStageArchiveCommandRequest',
        },
      },
      after: ['stage.review-publish'],
      constraint:
        'STAGE_ACCEPTED 之后换代：Runtime 半边是工具层的单一归档入口 node scripts/stage-archive.mjs（不注册 CLI domain / operation；请求闭集与必填字段的 owner 声明 = stage-archive-command.ts 的 STAGE_ARCHIVE_COMMAND_REQUEST_KEYS，四字段请求），该入口执行既有 controlled archive 成功后才执行 MES 半边 working-set exit（既有 wol stage-rotation）；两栏独立 typed，已退出返回幂等三态（owner: workflow.md / wol.ts / stage-archive-command.ts）。',
      validation_sources: [
        { source: 'packages/runtime/src/stage-archive-command.ts', symbol: 'validateStageArchiveCommandRequest', role: 'Stage 归档单命令的请求闭集与必填校验' },
        { source: 'packages/runtime/src/stage-archive-command.ts', symbol: 'declaredTrustedSources', role: '从 Review PASS 原件声明派生 trusted source refs' },
        { source: 'packages/runtime/src/stage-archive.ts', symbol: 'planStageArchive', role: 'working-set exit 归档请求 / 来源 / 授权校验' },
      ],
      branches: [
        {
          id: 'stage-archive-command',
          operation: 'node scripts/stage-archive.mjs',
          condition: '工具层入口自动装配 `accepted_review_refs` / `trusted_source_refs` / `acceptance_basis`（path 用归档前路径、commit 用归档提交的父提交）；`paths` 省略时由 owner dry-run 派生，声明时须逐字等于 rename 集合。',
          validation_sources: [
            { source: 'packages/runtime/src/stage-archive-command.ts', symbol: 'validateStageArchiveCommandRequest', role: '入口请求闭集 / 必填校验' },
            { source: 'packages/runtime/src/stage-archive-command.ts', symbol: 'declaredTrustedSources', role: 'Review PASS 原件的 trusted source 声明读取' },
          ],
          common_rejections: [
            {
              matches: [`paths`],
              trigger: '`paths` 与 owner 派生的完整重命名集合不一致（漏旧路径或多新路径），或把工具自动装配能力误当成底层 boundary 的 paths 要求。',
              correction: '优先让 `node scripts/stage-archive.mjs` 自动装配；确需声明 `paths` 时，逐字等于 owner dry-run 的完整纯 rename 集合，不要手工造集合。',
              owner: { source: 'packages/runtime/src/stage-archive-command.ts', symbol: 'validateStageArchiveCommandRequest' },
            },
          ],
        },
        {
          id: 'artifact-archive',
          operation: 'proofloop boundary close',
          condition: '底层 `artifact-archive` 边界：`paths` 声明必须等于完整 staged 纯 rename 集合；worktree / index / 来源必须满足 commit-boundary owner。',
          validation_sources: [
            { source: 'packages/runtime/src/git-boundary.ts', symbol: 'closeGitBoundary', role: 'artifact-archive 的 rename / scope / index 校验' },
            { source: 'packages/runtime/src/stage-archive.ts', symbol: 'planStageArchive', role: '归档请求 / 来源 / 授权校验' },
          ],
          common_rejections: [
            {
              matches: [`paths`, `SCOPE_VIOLATION`, `RENAME_INVALID`, 'artifact-archive'],
              trigger: '`paths` 与实际暂存纯 rename 集合不一致（漏旧路径或新路径），或来源不在 closed archive set。',
              correction: '`paths` 必须逐字等于完整 staged 纯 rename 集合；工具层的自动装配由 `node scripts/stage-archive.mjs` 承担，底层 boundary 不代猜集合。',
              owner: { source: 'packages/runtime/src/git-boundary.ts', symbol: 'closeGitBoundary' },
            },
          ],
        },
        {
          id: 'wol-stage-rotation',
          operation: 'proofloop wol stage-rotation',
          condition: 'MES 半边 working-set exit：`trusted_source_refs` 必须与归档前 Review PASS 原件匹配，`accepted_review_refs` / `acceptance_basis` 指向归档前原件。',
          validation_sources: [
            { source: 'packages/runtime/src/wol.ts', symbol: 'runWol', role: 'wol stage-rotation 两栏校验' },
            { source: 'packages/runtime/src/stage-archive.ts', symbol: 'planStageArchive', role: 'working-set exit 来源与授权校验' },
          ],
          common_rejections: [
            {
              matches: [`trusted_source_refs`, `TRUSTED_SOURCE_REFS_EMPTY`, `REVIEW_REF_AMBIGUOUS`, 'stage-rotation'],
              trigger: '`trusted_source_refs` 与归档前 Review PASS 原件声明不一致，或来源为空 / 非 PASS。',
              correction: '从 Review PASS 原件的 `provenance.source_refs` 取 `trusted_source_refs`，并让 `accepted_review_refs` / `acceptance_basis` 指向同一归档前原件；不要在工具层额外塞派生字段。',
              owner: { source: 'packages/runtime/src/stage-archive-command.ts', symbol: 'declaredTrustedSources' },
            },
          ],
        },
      ],
    },
];

/**
 * THE single Stage mechanical-sequence catalog (frozen read-only constant).
 */
export const STAGE_SEQUENCE_STEPS: readonly StageSequenceStep[] = Object.freeze(
  stageSequenceStepList.map(defineStep),
);

/**
 * Resolve ONE step's shape pointer against the real owner — read-only and pure.
 *
 * A `shape-query` pointer delegates to the ONE existing query renderer (which
 * reads the surface owner constants); an `owner-declaration` pointer reads the
 * owner's own declaration Set. An unknown surface / kind / declaration is a
 * typed refusal in the existing CLI input family, never a silently empty shape.
 */
export function resolveStepShape(step: StageSequenceStep): StageSequenceShapeResolution {
  const shape = step.shape;
  if (shape.pointer === 'shape-query') {
    const queried = describeShape(shape.surface, shape.kind);
    if (!queried.ok) {
      return { ok: false, code: queried.code, message: queried.message };
    }
    const layers: ShapeLayerId[] = [];
    const fields: string[] = [];
    for (const layer of queried.description.layers) {
      layers.push(layer.layer);
      // (contracts §1.9 值交付: 以目标 owner 的字段路径为键) The path keeps the
      // owner's layer: the same member name in two layers stays TWO fields.
      for (const field of layer.fields) fields.push(`${layer.layer}.${field.name}`);
    }
    return { ok: true, pointer: 'shape-query', layers, fields };
  }
  const declaration = shape.declaration as string;
  if (shape.pointer === 'entry-declaration') {
    // The TOOL-LAYER entry's own closed request array, by identity: the members
    // are the request root's own members, so each one IS its own field path.
    const entryAccessors: Readonly<Record<string, (() => readonly string[]) | undefined>> =
      ENTRY_DECLARATION_ACCESS as unknown as Readonly<Record<string, (() => readonly string[]) | undefined>>;
    const entryAccessor = entryAccessors[declaration];
    if (typeof entryAccessor !== 'function') {
      return {
        ok: false,
        code: 'RUNTIME.INPUT_INVALID',
        message: `unknown entry declaration ${JSON.stringify(declaration)} addressed by step ${JSON.stringify(step.id)}`,
      };
    }
    return { ok: true, pointer: 'entry-declaration', layers: ['request-root'], fields: entryAccessor() };
  }
  const accessors: Readonly<Record<string, (() => ReadonlySet<string>) | undefined>> =
    OWNER_DECLARATION_ACCESS as unknown as Readonly<Record<string, (() => ReadonlySet<string>) | undefined>>;
  const accessor = accessors[declaration];
  if (typeof accessor !== 'function') {
    return {
      ok: false,
      code: 'RUNTIME.INPUT_INVALID',
      message: `unknown owner declaration ${JSON.stringify(declaration)} addressed by step ${JSON.stringify(step.id)}`,
    };
  }
  // A flat owner declaration: its members ARE the request root, so each one is
  // its own field path (the owner declares no second layer).
  return { ok: true, pointer: 'owner-declaration', layers: ['request-root'], fields: [...accessor()] };
}

/**
 * Resolve the ONE catalog step whose declared `shape-query` pointer addresses
 * this `(surface, kind)` pair.
 *
 * The pointer is the catalog's own declaration, so an adapter that knows the
 * REAL operation it just ran (an event kind, an evidence family) reads the
 * arriving step from the catalog instead of keeping a second step table. A pair
 * declared by more than one step (the two Planning Evidence publishes share one
 * kind) is NOT unique and yields `undefined`: the caller must address the step
 * it really ran, never a guess.
 */
export function resolveStageSequenceStepByShape(
  surface: ShapeSurface,
  kind: string,
): StageSequenceStep | undefined {
  const matches = STAGE_SEQUENCE_STEPS.filter(
    (step) => step.shape.pointer === 'shape-query' && step.shape.surface === surface && step.shape.kind === kind,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * Resolve the shape of the catalog step with the given id. An unknown step id is
 * a typed refusal (never an empty answer): the catalog is the single readable
 * location, so an id outside it has no shape to report.
 */
export function resolveStageSequenceStep(id: string): StageSequenceShapeResolution {
  for (const step of STAGE_SEQUENCE_STEPS) {
    if (step.id === id) return resolveStepShape(step);
  }
  return {
    ok: false,
    code: 'RUNTIME.INPUT_INVALID',
    message: `unknown stage mechanical sequence step ${JSON.stringify(id)}`,
  };
}

/**
 * (S123-B-T01 / contracts §1.10) The independent terminal publish condition.
 * It is NOT a catalog step: `stage.rotation` happens per Stage, while
 * `project.ready` is a project-level conclusion, so associating the terminal
 * with every rotation would turn each rotation into a readiness claim.
 */
export const FLOW_TERMINAL_CONDITION =
  'A（pinned basis 的 Map 计划 Stage 集）= B（同轮正式接纳 Stage 集）= C（拟发布 `planned_stage_ids` 声明集）；每个计划 Stage 的 exact Plan basis 必须唯一可读且摘要匹配，不能用工作树内容补足；project.ready 的 MES 物化面保持 event 级恒拒，正式发布只走 terminal family controlled Evidence publish。';

/** Owner declarations the terminal publish is really judged by (pointers only). */
export const FLOW_TERMINAL_VALIDATION_SOURCES: readonly StageSequenceValidationSource[] = Object.freeze([
  { source: 'packages/runtime/src/evidence/flow-evidence-publish.ts', symbol: 'terminalPublishScopeRefusal', role: 'A/B/C 三集合逐项核对与 exact Plan basis 读取前置' },
  { source: 'packages/runtime/src/evidence/flow-evidence-publish.ts', symbol: 'deriveNonPlanningUnit', role: 'terminal family 的 project.ready 单元派生与 owner 接纳校验' },
  { source: 'packages/runtime/src/mes/semantic-event-terminal.ts', symbol: 'projectReadyHandler', role: 'project.ready MES 物化面的 event 级拒绝与 support 预校验' },
]);

/** Common terminal rejection causes + correction + owner pointer (contracts §1.10). */
export const FLOW_TERMINAL_COMMON_REJECTIONS: readonly StageSequenceRejectionHint[] = Object.freeze([
  {
    matches: ['缺少正式接纳证据', 'missingAcceptance', '没有可读'],
    trigger: 'pinned basis 的 Map 计划内 Stage 缺少同轮正式接纳证据（B 集）。',
    correction: '先按现有 Stage Review 受控 Evidence 发布完成该 Stage 的正式接纳；不得用工作树内容补足，也不得把声明集合补进 B。',
    owner: { source: 'packages/runtime/src/evidence/flow-evidence-publish.ts', symbol: 'terminalPublishScopeRefusal' },
  },
  {
    matches: ['从拟发布范围遗漏', 'omitted'],
    trigger: '`planned_stage_ids` 漏列 pinned basis 的 Map 内 Stage。',
    correction: '声明集合逐字等于 pinned basis 的 Map `stage_id` 闭集；已接纳但遗漏的 Stage 也要补回声明。',
    owner: { source: 'packages/runtime/src/evidence/flow-evidence-publish.ts', symbol: 'terminalPublishScopeRefusal' },
  },
  {
    matches: ['多列', 'extra'],
    trigger: '`planned_stage_ids` 多列 Map 计划外的 Stage。',
    correction: '只声明本轮 Map 计划内的 Stage；Map 与接纳范围不一致时按既有 Planning route 处理，不改写 Map。',
    owner: { source: 'packages/runtime/src/evidence/flow-evidence-publish.ts', symbol: 'terminalPublishScopeRefusal' },
  },
  {
    matches: ['Map', '不可读', '不可解析', 'cycle', `basis`, `sha256`, 'HEAD', 'deferred the publish'],
    trigger: 'exact Plan basis 不可读 / 摘要不符 / Map cycle 不符，或试图用工作树内容充当 basis。',
    correction: '对每个计划 Stage 使用唯一可读的 exact accepted Plan basis（commit / path / sha256），并以发布时的当前 HEAD 复核；不得用工作树内容补足。',
    owner: { source: 'packages/runtime/src/evidence/flow-evidence-publish.ts', symbol: 'deriveNonPlanningUnit' },
  },
]);

/** Map one owner `ShapeFieldDescription` into the quick-reference field view. */
function toFlowShapeField(field: {
  readonly name: string;
  readonly presence: string;
  readonly enum_values?: readonly string[];
  readonly nested_fields?: readonly unknown[];
  readonly element_fields?: readonly unknown[];
}): FlowShapeReferenceField {
  const nested = field.nested_fields?.map((entry) => toFlowShapeField(entry as never));
  const element = field.element_fields?.map((entry) => toFlowShapeField(entry as never));
  return {
    name: field.name,
    presence: field.presence,
    ...(field.enum_values === undefined ? {} : { enum_values: [...field.enum_values] }),
    ...(nested === undefined ? {} : { nested_fields: nested }),
    ...(element === undefined ? {} : { element_fields: element }),
  };
}

/** Render one owner layer (or synthesize the flat request-root of a declaration). */
function toFlowShapeLayer(layer: ShapeLayerDescription): FlowShapeReferenceLayer {
  return {
    layer: layer.layer,
    fields: layer.fields.map((field) => toFlowShapeField(field)),
    unknown_fields_allowed: false,
    closed_value_sets: layer.closed_value_sets.map((set) => [...set]),
    notes: [...layer.notes],
  };
}

/**
 * (S123-B-T01 / PO-S123-B-01, PO-S123-B-02; contracts §1.10) The ONE read-only
 * flow request-shape quick reference. It walks the EXISTING Stage mechanical
 * sequence catalog in order and resolves every step's shape pointer at call
 * time (the same `describeShape` renderer / owner declaration accessors the
 * single-step query uses). It owns no second step table and no field list.
 *
 * The optional `steps` parameter exists only for the drift counter-examples:
 * production callers use the ONE exported catalog constant.
 */
export function describeFlowRequestShapes(
  steps: readonly StageSequenceStep[] = STAGE_SEQUENCE_STEPS,
): FlowShapeReferenceResolution {
  const rendered: FlowShapeReferenceStep[] = [];
  for (const step of steps) {
    const resolved = resolveStepShape(step);
    if (!resolved.ok) {
      return {
        ok: false,
        code: 'RUNTIME.INPUT_INVALID',
        message: `flow request shape reference cannot resolve step ${JSON.stringify(step.id)}: ${resolved.message}`,
      };
    }
    let layers: FlowShapeReferenceLayer[];
    if (step.shape.pointer === 'shape-query') {
      const described = describeShape(step.shape.surface, step.shape.kind);
      if (!described.ok) {
        return {
          ok: false,
          code: 'RUNTIME.INPUT_INVALID',
          message: `flow request shape reference cannot resolve step ${JSON.stringify(step.id)} (${step.shape.surface}/${step.shape.kind}): ${described.message}`,
        };
      }
      layers = described.description.layers.map(toFlowShapeLayer);
    } else {
      layers = [
        {
          layer: 'request-root',
          fields: resolved.fields.map((name) => ({ name, presence: 'conditional' })),
          unknown_fields_allowed: false,
          closed_value_sets: [],
          notes: [
            '该层 owner 只声明合法字段闭集；逐字段必填性由 owner 校验器按本次请求判定（presence: conditional，速查不自建第二份必填性清单）',
          ],
        },
      ];
    }
    rendered.push({
      step_id: step.id,
      operation: step.operation,
      after: [...step.after],
      condition: step.constraint,
      shape: step.shape,
      layers,
      field_paths: [...resolved.fields],
      validation_sources: step.validation_sources ?? [],
      common_rejections: step.common_rejections ?? [],
      branches: step.branches ?? [],
    });
  }

  const terminalShape = describeShape('evidence-publish', 'terminal');
  if (!terminalShape.ok) {
    return {
      ok: false,
      code: 'RUNTIME.INPUT_INVALID',
      message: `flow request shape reference cannot resolve the terminal publish shape: ${terminalShape.message}`,
    };
  }
  const terminalLayers = terminalShape.description.layers.map(toFlowShapeLayer);
  const terminal: FlowShapeReferenceTerminal = {
    operation: 'proofloop evidence publish',
    family: 'terminal',
    condition: FLOW_TERMINAL_CONDITION,
    layers: terminalLayers,
    field_paths: terminalLayers.flatMap((layer) => layer.fields.map((field) => `${layer.layer}.${field.name}`)),
    validation_sources: FLOW_TERMINAL_VALIDATION_SOURCES,
    common_rejections: FLOW_TERMINAL_COMMON_REJECTIONS,
  };
  return { ok: true, reference: { steps: rendered, terminal } };
}

/** One resolved rejection target: a catalog step, a branch of it, or the terminal. */
interface FlowShapeRefusalTarget {
  readonly step_id: string;
  readonly branch_id?: string;
  readonly condition: string;
  readonly field_paths: readonly string[];
  readonly hints: readonly StageSequenceRejectionHint[];
}

function stepByIdFrom(steps: readonly StageSequenceStep[], id: string): StageSequenceStep | undefined {
  return steps.find((step) => step.id === id);
}

/** Resolve the catalog step a REAL CLI operation addresses (identity, no second table). */
function flowShapeRefusalTarget(
  steps: readonly StageSequenceStep[],
  domain: string | null,
  operation: string | null,
  request: Record<string, unknown> | undefined,
): FlowShapeRefusalTarget | undefined {
  if (domain === null || operation === null) return undefined;
  const byShape = (surface: ShapeSurface, kind: string): FlowShapeRefusalTarget | undefined => {
    const matches = steps.filter(
      (step) => step.shape.pointer === 'shape-query' && step.shape.surface === surface && step.shape.kind === kind,
    );
    if (matches.length !== 1) return undefined;
    const step = matches[0];
    const resolved = resolveStepShape(step);
    if (!resolved.ok) return undefined;
    return {
      step_id: step.id,
      condition: step.constraint,
      field_paths: resolved.fields,
      hints: step.common_rejections ?? [],
    };
  };
  const withBranch = (stepId: string, branchId: string): FlowShapeRefusalTarget | undefined => {
    const step = stepByIdFrom(steps, stepId);
    if (step === undefined) return undefined;
    const branch = step.branches?.find((candidate) => candidate.id === branchId);
    const resolved = resolveStepShape(step);
    if (!resolved.ok) return undefined;
    return {
      step_id: step.id,
      ...(branch === undefined ? {} : { branch_id: branch.id }),
      condition: branch?.condition ?? step.constraint,
      field_paths: resolved.fields,
      hints: [...(step.common_rejections ?? []), ...(branch?.common_rejections ?? [])],
    };
  };
  if (domain === 'mes' && operation === 'materialize') {
    const kind = typeof request?.event_kind === 'string' ? request.event_kind : undefined;
    if (kind === undefined) return undefined;
    if (kind === 'project.ready') return terminalRefusalTarget();
    return byShape('mes-materialize', kind);
  }
  if (domain === `evidence` && operation === 'publish') {
    const family = typeof request?.family === 'string' ? request.family : undefined;
    if (family === undefined) return undefined;
    if (family === 'terminal') return terminalRefusalTarget();
    return byShape('evidence-publish', family);
  }
  if (domain === 'boundary' && operation === 'close') {
    const boundaryType = typeof request?.boundary_type === 'string' ? request.boundary_type : undefined;
    if (boundaryType === undefined) return undefined;
    if (boundaryType === 'artifact-archive') return withBranch('stage.rotation', 'artifact-archive');
    return byShape('boundary-close', boundaryType);
  }
  if (domain === 'wol' && operation === 'stage-rotation') return withBranch('stage.rotation', 'wol-stage-rotation');
  if (domain === 'wol' && operation === 'cleanup') return withBranch('execute.lane-cleanup', '');
  if (domain === 'integration' && operation === 'apply') {
    const mode = request?.execution_mode === 'MES_MAINTENANCE' ? 'maintenance' : 'normal';
    return withBranch('execute.integration-apply', mode);
  }
  if (domain === `worktree` && operation === 'create') return withBranch('execute.lane-worktree', '');
  if (domain === `worktree` && operation === 'rebuild') return withBranch('execute.lane-rebuild', '');
  return undefined;
}

/** The terminal target view (not a catalog step; the same owner declarations). */
function terminalRefusalTarget(): FlowShapeRefusalTarget {
  const terminalShape = describeShape('evidence-publish', 'terminal');
  const fields = terminalShape.ok
    ? terminalShape.description.layers.flatMap((layer) => layer.fields.map((field) => `${layer.layer}.${field.name}`))
    : [];
  return {
    step_id: 'project.ready',
    condition: FLOW_TERMINAL_CONDITION,
    field_paths: fields,
    hints: FLOW_TERMINAL_COMMON_REJECTIONS,
  };
}

/**
 * (S123-B-T01 / PO-S123-B-01/03..10; contracts §1.10) Select the ONE
 * operation-specific correction for an ALREADY-REFUSED real request. The
 * operation is addressed by its OWN catalog identity (shape pointer / operation
 * / branch), and the hint is selected by the refusal text — no unrelated
 * operation's guidance is ever attached.
 */
export function resolveFlowShapeRefusalGuidance(
  domain: string | null,
  operation: string | null,
  request: Record<string, unknown> | undefined,
  messages: readonly string[],
): FlowShapeRefusalGuidance | undefined {
  const target = flowShapeRefusalTarget(STAGE_SEQUENCE_STEPS, domain, operation, request);
  if (target === undefined || target.hints.length === 0) return undefined;
  const haystack = messages.join('\n').toLowerCase();
  const hint =
    target.hints.find((candidate) =>
      candidate.matches.some((token) => token.length > 0 && haystack.includes(token.toLowerCase())),
    ) ?? undefined;
  if (hint === undefined) return undefined;
  return {
    step_id: target.step_id,
    ...(target.branch_id === undefined ? {} : { branch_id: target.branch_id }),
    condition: target.condition,
    field_paths: target.field_paths,
    trigger: hint.trigger,
    correction: hint.correction,
    owner: hint.owner,
  };
}

/** Format ONE refusal guidance as a bounded, read-only suffix (never a repair). */
export function formatFlowShapeRefusalGuidance(guidance: FlowShapeRefusalGuidance): string {
  const branch = guidance.branch_id === undefined ? '' : `/${guidance.branch_id}`;
  return `flow shape correction (read-only; no repair performed): step ${guidance.step_id}${branch}; condition: ${guidance.condition}; caller-owned fields: ${guidance.field_paths.join(', ')}; common cause: ${guidance.trigger}; correction: ${guidance.correction}; owner: ${guidance.owner.source}#${guidance.owner.symbol}; full reference: proofloop shape query --catalog`;
}
