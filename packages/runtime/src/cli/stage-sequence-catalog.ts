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
import { describeShape, type ShapeLayerId, type ShapeSurface } from './shape-visibility';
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
  return Object.freeze({
    ...step,
    shape: Object.freeze({ ...step.shape }) as StageSequenceShapePointer,
    after: Object.freeze([...step.after]),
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
    },
    {
      id: 'execute.lane.start',
      operation: 'proofloop mes materialize',
      shape: { pointer: 'shape-query', surface: 'mes-materialize', kind: 'execute.lane.start' },
      after: ['execute.lane-worktree'],
      constraint:
        '强制点：机械 lane basis 必须是 canonical lane 路径、同一 Git common repository、且工作树实际 HEAD 就是申报 head（owner: successor-barrier isLaneBasisActuallyCheckedOut，被 semantic-event-lane 调用）；失败 = binding-mismatch、不产生 Work。条件分支：A ≠ B 必须带显式 authorized_execution_basis。',
    },
    {
      id: 'execute.task.start',
      operation: 'proofloop mes materialize',
      shape: { pointer: 'shape-query', surface: 'mes-materialize', kind: 'execute.task.start' },
      after: ['execute.lane.start'],
      constraint:
        'Brain 按同一 Lane actionToken 逐 Task 投影 JIT Read Set 后启动 current Task；不含 future Task body（owner: .agents/contracts/brain/automation/execute.md §2.1 / §2.2）。',
    },
    {
      id: 'execute.task-result',
      operation: 'proofloop envelope construct',
      shape: { pointer: 'shape-query', surface: 'envelope', kind: 'worker_result' },
      after: ['execute.task.start'],
      constraint:
        'Worker 经 envelope family 同源入口构造并校验 Task Result（字段闭集 owner: worker/references/worker-template.md，经 worker-cv-family 机制入口；Herdr Link 投递）。',
    },
    {
      id: 'execute.task-result.accept',
      operation: 'proofloop mes materialize',
      shape: { pointer: 'shape-query', surface: 'mes-materialize', kind: 'execute.task_result.accept' },
      after: ['execute.task-result'],
      constraint:
        'Brain 校验 binding/schema/Git basis 后返回 closed TASK_RESULT_ACK；NORMAL 经 MES transaction layer 物化为 semantic event，MES_MAINTENANCE 只形成结构化 Link evidence（owner: execute.md §2.2；outcome-recording-and-reuse）。',
    },
    {
      id: 'execute.slice-candidate-ready',
      operation: 'proofloop envelope construct',
      shape: { pointer: 'shape-query', surface: 'envelope', kind: 'worker_result' },
      after: ['execute.task-result.accept'],
      constraint:
        '全部 Task Result 已被接纳且 self-check 通过后，Worker 以 taskless worker_result 返回 SLICE_CANDIDATE_READY；它不是 CV PASS 或 Slice Commit，唯一合法下一跳是独立 CV（owner: execute.md §2.3）。',
    },
    {
      id: 'execute.cv-result',
      operation: 'proofloop mes materialize',
      shape: { pointer: 'shape-query', surface: 'mes-materialize', kind: 'execute.cv_result' },
      after: ['execute.slice-candidate-ready'],
      constraint:
        'Slice-level CV 独立重证后产出 verdict；FINDINGS/BLOCKED 走 bounded repair / recheck，只有 final current CV PASS 才允许进入 candidate publication（owner: execute.md §2.4 / §2.5）。',
    },
    {
      id: 'execute.slice-output',
      operation: 'proofloop boundary close',
      shape: { pointer: 'shape-query', surface: 'boundary-close', kind: 'slice-output' },
      after: ['execute.cv-result'],
      constraint:
        'post-final-CV-PASS candidate freeze：把 CV 已通过且仍 current 的 Slice worktree 内容机械固定为 candidate commit，并建立/确认 durable attempt-scoped candidate ref；expected_worktree 必须等于同一 current lane identity（owner: commit-boundary.md）。',
    },
    {
      id: 'execute.git-candidate',
      operation: 'proofloop mes materialize',
      shape: { pointer: 'shape-query', surface: 'mes-materialize', kind: 'execute.git_candidate' },
      after: ['execute.slice-output'],
      constraint:
        '把 slice-output 的机械 Git 结果交给 execute.git_candidate semantic event；只有接受结果匹配 slice-output 后 candidateRefDurable 成立、进入 READY_TO_INTEGRATE（owner: execute.md §2.5；commit-boundary.md Git lifecycle handoff）。',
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
    },
    {
      id: 'execute.git-integration',
      operation: 'proofloop mes materialize',
      shape: { pointer: 'shape-query', surface: 'mes-materialize', kind: 'execute.git_integration' },
      after: ['execute.integration-apply'],
      constraint:
        '把成功的 Integration Git 事实交给 execute.git_integration semantic event；NORMAL 形成 INTEGRATED，MES_MAINTENANCE 只形成 Git evidence（owner: execute.md §2.6/§2.7）。',
    },
    {
      id: 'execute.lane-cleanup',
      operation: 'proofloop wol cleanup',
      shape: { pointer: 'shape-query', surface: 'wol', kind: 'cleanup' },
      after: ['execute.git-integration'],
      constraint:
        '一次 wol cleanup 完成该 lane 的 cleanup：Runtime 半边（worktree 移除 + postcondition，幂等 already-absent）成功后才执行 MES 半边（execute.git_cleanup 物化）；MES 拒绝不回滚已完成的移除，修复后按原请求重放（owner: execute.md §2.7；wol.ts）。',
    },
    {
      id: 'stage.review-envelope',
      operation: 'proofloop envelope validate',
      shape: { pointer: 'shape-query', surface: 'envelope', kind: 'review_result_envelope' },
      after: ['execute.lane-cleanup'],
      constraint:
        '对完整 planned Slice 集合取得 EXECUTION_READY_FOR_REVIEW 后，stage-reviewer 在 integrated snapshot 上独立重证并返回 review_result_envelope；条件分支：PASS 才继续，FINDINGS/BLOCKED 回 Brain 仲裁（owner: stage-review.md；execute.md §2.7）。就绪判定本身由同一收口处的唯一只读调用取得：`proofloop stage-readiness`（canonical 项目根一次调用，不传 Slice 集合 / Plan graph / basis / impact / 事实；返回 ready / not-ready + 各 planned Slice 原因或既有 typed 缺口，不返回下一步动作、不作为新 Gate；owner: execute.md §2.7、contracts §4.4）。',
    },
    {
      id: 'stage.review-findings',
      operation: 'proofloop mes materialize',
      shape: { pointer: 'shape-query', surface: 'mes-materialize', kind: 'execute.stage_review' },
      after: ['stage.review-envelope'],
      constraint:
        '条件分支（FINDINGS / BLOCKED）：只有非 PASS 的 operational Finding 进 MES，且同一写入必须带显式 evidence_binding 指明已发布的精确 Review unit（同一 Review identity 的 result + finding 配对）；Review result 与 accepted stage 仍不进 MES。PASS 或不可判定 outcome 经 execute.stage_review 是 typed no-write（owner: semantic-event-review.ts resolveStageReviewMesExit；review-result-contract）。',
    },
    {
      id: 'stage.review-publish',
      operation: 'proofloop evidence publish',
      shape: { pointer: 'shape-query', surface: 'evidence-publish', kind: 'review' },
      after: ['stage.review-envelope'],
      constraint:
        '条件分支（PASS）：STAGE_ACCEPTED 由 Review PASS Evidence unit 承载——该 unit 携带恰好一个 accepted stage fact 作为 accepted-stage support（review-result-support），B2 / B3 载体随同一个 controlled commit 落盘（review_report）；MES 不写 Stage fact，不产生 Gate/Receipt（owner: review-result-contract / family-review.ts / stage-review.md）。',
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
