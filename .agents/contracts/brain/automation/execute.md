# Execute Flow Contract

- 位置：`.agents/contracts/brain/automation/execute.md`
- 角色：Brain-owned **Execute Flow orchestration** 的唯一 canonical source。只描述 Brain 在 Execute Flow 内的 event → transition → dispatch / authorization（Slice lane、Worker lifecycle、CV dispatch、candidate publication、Integration 前置、cleanup、`EXECUTION_READY_FOR_REVIEW`）；**不包含 Worker 的 producer HOW**（RED / GREEN / implementation / test-construction 属于 `worker` Role Skill）。
- 引用：Brain 按 `.agents/contracts/brain/automation/workflow.md` §3.1 的 event-local pointer 进入本 Contract；本文件不复制 workflow body、Worker HOW 或 mechanical 事务正文。

## 1. 进入与退出

- **进入**：`NORMAL` 下 Brain 已完成 `PLAN_ACCEPTANCE`、accepted Plan binding current 且存在 dependency-ready Slice（`PLAN_READY` 仍为必要前置，但不构成完整 NORMAL Execute authorization）。
- **退出**：Brain 按 §2.7 对完整 accepted Stage 取得 `EXECUTION_READY_FOR_REVIEW`，随后交给 `stage-reviewer` 独立审查。`MES_MAINTENANCE` 不形成 `EXECUTION_READY_FOR_REVIEW`。

## L2 — Execute 阶段工作项（入口里程碑 → 工作项 → 结果去向）

八字段（`id` / `prior` / `what` / `runtime_links` / `allowed_results` / `per_result` / `completion_criteria` / `milestone`）的字段集与定义唯一 owner 是 `tech-spec/contracts.md#1.5`；本节只填值，不自创字段、不复制任何 owner 正文。`milestone` 只取既有闭集成员（`MES_STATUS_PHASES` / `LANE_MILESTONES` / `PROJECT_READY`，词表 owner 同上）；结果码与枚举一律以指针指向既有常量，本节不手抄第二份。**紧后由紧前反图派生**：机械成功不是控制事件，成功即按 `packages/runtime/src/cli/stage-sequence-catalog.ts` 的 `after` 边反向进入后继工作项，本节不另列后继表。每 Slice 的 lane 工作项（lane-worktree → lane-cleanup）对计划内每个 Slice 各走一遍。

### 入口里程碑

- 入口：`EXECUTE_ENTRY`（§2.1）成立——accepted Plan binding current 且存在 dependency-ready Slice；本节相位标签 `EXECUTE`。
- 出口：完整 planned Slice 全部 integrated + cleaned 后由既有 readiness owner 取得 `EXECUTION_READY_FOR_REVIEW`（`LANE_MILESTONES`），随后交给 Stage Review（`stage-review.md`）。
- 读完本节即可做完本阶段的推进决策：各列是字段值（既有 owner 指针），不是阅读引导。

### 工作项

| id | prior | what | runtime_links | allowed_results | completion_criteria | milestone |
|---|---|---|---|---|---|---|
| `execute.lane-worktree` | `planning.pa-publish` | create 或复用该 Slice 的 canonical lane worktree，返回 Brain 原样使用的 lane identity | `proofloop worktree create`（`--json` / `--request`） | 成功（canonical `relative_path`）｜ `WORKTREE.*`（`packages/runtime/src/git-worktree.ts`） | `runtime.md#/entities/git-worktree-mechanical-ownership` | `EXECUTE` |
| `execute.lane.start` | `execute.lane-worktree` | 用 accepted lane basis 物化 lane Work fact；闸门是工作树实际 HEAD = 申报 head | `proofloop mes materialize`（event_kind `execute.lane.start`） | 成功 ｜ `MES.*` typed no-write | `runtime.md#/entities/mes-operational-transaction-boundary` | `EXECUTE` |
| `execute.task.start` | `execute.lane.start` | 按同一 Lane actionToken 逐 Task 投影 JIT Read Set 并启动 current Task | `proofloop mes materialize`（`execute.task.start`） | 成功 ｜ `MES.*` typed no-write（含 JIT typed gap） | `execution.md#/entities/jit-work-packet` | `EXECUTE` |
| `execute.task-result` | `execute.task.start` | Worker 经同源信封入口交付该 Task 的结构化 Result | `proofloop envelope construct`（kind `worker_result`） | `TASK_RESULT_OUTCOMES`（`packages/runtime/src/execute/task-result.ts`） | `execution.md#/entities/task-acceptance-barrier` | `EXECUTE` |
| `execute.task-result.accept` | `execute.task-result` | 校验 binding / schema / Git basis 后返回 closed ACK，并物化该 Task 的接纳事实 | `proofloop mes materialize`（`execute.task_result.accept`）+ closed `TASK_RESULT_ACK` | `ACK_RESULT_DISPOSITIONS` × `ACK_CONTINUATION_DISPOSITIONS`（`packages/runtime/src/execute/task-result-ack.ts`；合法组合由 `execution.md#/entities/task-acceptance-barrier` 收窄）｜ `MES.*` typed no-write | `execution.md#/entities/task-acceptance-barrier` | `EXECUTE` |
| `execute.slice-candidate-ready` | `execute.task-result.accept` | 全部 Task 已接纳并 self-check 后，Worker 以 taskless Result 宣布 Slice 候选就绪 | `proofloop envelope construct`（kind `worker_result`，taskless） | `SLICE_CANDIDATE_READY`（唯一合法 Result）｜ `RESULT_INVALID` / `RESULT_BINDING_MISMATCH` | `execute.md#2.3` | `SLICE_CANDIDATE_READY` |
| `execute.cv-result` | `execute.slice-candidate-ready` | 独立 Slice CV 在 live lane basis 上重证该候选并给出 verdict | `proofloop mes materialize`（`execute.cv_result`） | `CV_VERDICTS`（`packages/runtime/src/execute/cv-result.ts`）｜ `MES.*` typed no-write | `execute.md#2.4` | `EXECUTE` |
| `execute.slice-output` | `execute.cv-result` | final current CV PASS 后把 lane 内容机械冻结为 candidate commit，并建立 durable candidate ref | `proofloop boundary close`（boundary_type `slice-output`） | 成功（candidate commit + durable ref）｜ `BOUNDARY.*`（`packages/runtime/src/git-boundary.ts`） | `commit-boundary.md` | `EXECUTE` |
| `execute.git-candidate` | `execute.slice-output` | 把 candidate Git 结果交给 `execute.git_candidate`，成立 `candidateRefDurable` | `proofloop mes materialize`（`execute.git_candidate`） | 成功 ｜ `MES.*` typed no-write | `commit-boundary.md` | `EXECUTE` |
| `execute.integration-apply` | `execute.git-candidate` | 把该 candidate 集成进 Stage 工作树（独立机械事务，不是 boundary close） | `proofloop integration apply` | 成功 ｜ `INTEGRATION.*`（`packages/runtime/src/git-integration.ts`） | `integration.md` | `EXECUTE` |
| `execute.lane-rebuild` | `N/A` | 真实冲突且 Brain 已接纳该 exact Finding 后，在原 canonical lane 以冲突时记录的 Stage HEAD 为固定新 base 重建原候选增量，并还原成待验证树（旧 ref / 旧 CV / 旧 Task 事实不动） | `proofloop worktree rebuild` | 成功（待验证树 + 记录的冲突 HEAD）｜ `WORKTREE.REBUILD_*`（`packages/runtime/src/git-worktree.ts`） | `tech-spec/contracts.md#/entities/parallel-stage-integration-contract` | `EXECUTE` |
| `execute.git-integration` | `execute.integration-apply` | 把成功的 Integration Git 事实交给 `execute.git_integration`，形成 `INTEGRATED` | `proofloop mes materialize`（`execute.git_integration`） | 成功 ｜ `MES.*` typed no-write | `execute.md#2.7` | `EXECUTE` |
| `execute.lane-cleanup` | `execute.git-integration` | 一次 `wol cleanup` 完成该 lane 的 Runtime 半边移除与 MES 半边 cleanup 事实 | `proofloop wol cleanup` | `WOL_CLEANUP_CLEANED` / `WOL_CLEANUP_PARTIAL` / `WOL_CLEANUP_REFUSED`（wol 两栏 closed 列态） | `execute.md#2.7` | `EXECUTE` |

### 结果去向（`per_result`）

条目形如 `<结果>` → 读 `<同侧指针>`（承接方 = `workflow.md` §3.1 该行的 owner 列）。**typed 拒绝不是新结果分支**：它不使本工作项完成，按 `workflow.md`（§3 的「verifier/reviewer finding 或事务 blocker」行）回 Brain 仲裁。

- `execute.lane-worktree`：`N/A`（无控制相关结果；成功按紧前反图推进）。
- `execute.lane.start`：`N/A`（同上；typed 拒绝不物化 Work）。
- `execute.task.start`：`N/A`（同上；JIT typed gap 按事务 blocker 回 Brain）。
- `execute.task-result`：`TASK_RESULT_OUTCOMES` 四值（`completed` / `blocked` / `needs-decision` / `failed`）走同一接纳屏障——outcome 只影响 ACK 的 continuation，不改去向；一律读 `workflow.md#3.1` 的 `WORKER_RESULT` 行（承接方 `brain`）。
- `execute.task-result.accept`：`ACCEPTED + CONTINUE`、`ACCEPTED + PAUSE`、`REJECTED + PAUSE` 三组合法组合 → 各读 `workflow.md#3.1` 的 `TASK_RESULT_ACK` 行（承接方 `brain`）；`REJECTED` 不写完成，保留实际已有状态与成果（`execution.md#/entities/task-acceptance-barrier`）。
- `execute.slice-candidate-ready`：`SLICE_CANDIDATE_READY` → 读 `workflow.md#3.1` 的 `SLICE_CANDIDATE_READY` 行（承接方 `status`）；`RESULT_INVALID` / `RESULT_BINDING_MISMATCH` → 不接纳（no-write），按 `execution.md#/entities/task-acceptance-barrier` 的拒绝规则处理。
- `execute.cv-result`：`PASS` → 读 `workflow.md#3.1` 的 `CV_PASS` 行（承接方 `brain`）；`FINDINGS` / `BLOCKED` → 读 `CV_FINDINGS` 行（承接方 `brain`；具体 route code 由 Brain 按 `MES_ROUTE_CODES` 仲裁）。
- `execute.slice-output`：`N/A`（成功按紧前反图推进；`BOUNDARY.*` 拒绝按事务 blocker 回 Brain）。
- `execute.git-candidate`：`READY_TO_INTEGRATE` → 读 `workflow.md#3.1` 的 `READY_TO_INTEGRATE` 行（承接方 `status`）。
- `execute.integration-apply`：`INTEGRATION_FAILURE` → 读 `workflow.md#3.1` 的 `INTEGRATION_FAILURE` 行（承接方 `brain`）；成功无独立控制行。
- `execute.git-integration`：`N/A`（成功按紧前反图推进）。
- `execute.lane-rebuild`：`N/A`（无控制相关结果；冲突处只解决 Git 标出的路径后按紧前反图推进，typed 拒绝与 `WORKTREE.REBUILD_CONFLICT` 不使本工作项完成，按事务 blocker 回 Brain）。
- `execute.lane-cleanup`：`WOL_CLEANUP_CLEANED` / `WOL_CLEANUP_PARTIAL` / `WOL_CLEANUP_REFUSED` → 各读 `workflow.md#3.1` 的同行名条目（承接方 `wol`）。

## 2. Event → Transition

顶层只保留 event → branch pointer；只有当前 event 对应的 branch 进入 active context。

### 2.1 EXECUTE_ENTRY

- Brain 经唯一只读 `proofloop work-item` 消费 Runtime read-side 的 `runnable_slices[]` 结论（owner：`tech-spec/contracts.md#/entities/work-item-query-contract`「并行可运行集合」）：集合已由 Runtime 从 current accepted Plan 声明的 Slice 级 `depends_on`、每 Slice 的 readiness / effective-outcome 结论（含已可靠接纳的 predecessor outcome 与已验证 `EXISTING_SEAM`）以及当前 lane 事实派生，按声明顺序给出；恰好一个可运行 Slice 仍返回既有单项形状并命名该 Slice；非 EXECUTE 相位在 cold-start 窗口外仍返回既有单项形状，窗口内按 contracts §1.6 供给同一 runnable 结论。Brain 不自行解析 accepted Plan、不重建 planned Slice 集合、不做第二 readiness / impact 判定，也不手工挑选候选。
- 按各成员自带的 frontier 并行启动或恢复：当前代已有 authorizing active lane 走恢复（原 Work）；无当前代 authorizing current Work 的旧代 lane 按当前代未启动沿 worktree / lane 入口新建当前 binding Work（旧 Work 仅历史承接）；未启动 Slice 沿既有授权与 worktree / lane 入口新建；未满足依赖的后代不进入集合、不得提前启动；集成仍按 `.agents/contracts/brain/automation/integration.md` 串行排队。任务级 JIT、Result/ACK、CV、候选、cleanup 与 Stage Review 继续各用既有入口（§2.2–§2.7），该集合不改变它们的判定。
- 集合不可证明时 Runtime 返回既有 typed 族（accepted Plan 不可读 / digest 不符 / `depends_on` 引用不存在 Slice / Work 或 binding 无法唯一证明 ⇒ `PLAN_GAP` / binding 拒绝族；`BLOCKED_BY` / `REPLAN` 保持具名排除）。Brain 按该缺口停止相应推进，不猜集合、不自建依赖解析器（也不直接 claim Product→Technical `AUTHORITY_GAP`）。
- 确认 lane 输入闭合（dependency outputs 就绪、Git basis 有效、required skills 明确）后，经 public mechanical worktree seam 发起 closed `worktree create` request（`--json` / `--request <root-relative-json>`，必填 `stage` / `slice` / `base_ref`；CLI envelope schema 唯一属于 `.agents/contracts/brain/automation/commit-boundary.md`，本文件不复制第二套格式）create / reuse Slice lane；Runtime 返回 canonical `relative_path`（`.proofloop/worktrees/<stage>-<slice>`），Brain 原样使用该 identity 作为 Worker cwd 并一路绑定 CV basis：`start(name, config_agent="worker", cwd=<Runtime-returned relative_path>)`；恢复/重启时按 `.agents/contracts/brain/automation/agent-lifecycle.md` §7.1 用新名重建 Worker，先独立取回完整 receipt 并核对，旧名不作锚。
- **Evidence 绑定是 Execute 入口的必填输入**：Planning 正式结果只经 Flow Evidence 持久化，MES 快照不含 Planning PVR/PA；因此 `execute.lane.start` 与 `execute.task.start` 必须显式携带 `binding.evidence_binding`，依 `tech-spec/contracts.md` 2.2.2 指名 current accepted generation、全部前驱及各代 PVR support 的 exact 载体（commit + root-relative path + content sha256）及其 `subject`（`stage_id` + `delivery_cycle_id`）。缺源、digest 不符、subject 不符或存在多个 accepted tip 时为 typed no-write，不得回退到「MES 里没有 Planning 事实」的隐式猜测。字段形状与校验 owner 是 `.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner`，本 Contract 不复制第二套形状。
- **独立核对受控 Git 发布链（S133-D-T04 / contracts `execute-binding-currentness`）**：`execute.lane.start` / `task.start` / `task_result.accept` / `cv_result` / `finding.disposition` / candidate / integration 等依赖当前已接纳 Plan 授权的新写入，除上述显式 `evidence_binding` 校验外，还由 `mes/materialize.ts` 在受控 Git 当前 HEAD 对目标 `(stage, cycle)` 做一次独立只读核对：`readCyclePlanningEvidenceViews` 只读该范围已发布 Planning 单元，与 durable facts 合并（不并入请求列出的 Evidence），按既有 succession/support oracle 取唯一当前代，并与显式绑定/durable 一侧的唯一末端比对。显式绑定必须覆盖已发布当前代所需的完整 PA/PVR 支持链且唯一末端一致；旧代、漏代、只比摘要、旧 durable PA 遇发布后继、旧 commit 引用当前发布已消失、目标单元损坏、Git 读取失败、双根/断链/subject 错配均按既有绑定或读取错误 typed 零写；只有未接纳的新 PVR 不引起换代。独立核对只可拒绝，结果不并入 handler 授权事实、事务关系基线或持久记录；缺绑定/缺前驱/缺支持仍保留原拒绝与只读缺载体诊断，不自动补足引用。无关 Stage/cycle 与工作树未提交内容不入核对。字段与读集 owner 见 `.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner`。
- Brain 投影 Slice Work Packet（accepted Thin Plan + MES/Git/current dependency outputs → execution input）；由 plugin `worker` Role Skill 启动 lane；Brain 提供 binding/refs/mutation boundary，不提供 rewrite 后的 semantic implementation instructions。
- per-Task JIT 投影操作指针：Brain 每个 Step 只经单源投影入口构造并校验**同一份** JIT Read Set——以 digest-verified accepted Plan blob 的 per-Task `execution_scope` 为唯一分类权威（`readAcceptedPlanExecutionScopes` / `deriveAcceptedPlanJitReadSet`，`packages/runtime/src/mes/accepted-plan-reader.ts`；`deriveAcceptedPlanJitReadSet` 是**唯一** Brain 日常操作入口，旧接口 `projectAcceptedPlanJitReadSet` 不作为 Brain 的操作入口、不接受 Brain 手填静态字段），构造与校验经 packet family 的同一 construct/validate pair（`packages/runtime/src/envelope/work-packet-family.ts`）；旧 digest、错 Task、三身份不一致、路径分类不一致等一律 typed no-write 且**失败即停**，失败路径不读取、不复用旧输出（closed 单输入、不读固定/环境路径、不写、无 fallback）。派发面恰为 11 项信息（三身份 / 结果式 goal / done + stop / `head` + `worktree` 无 `branch` / 技能 / 模块级 `code_paths` / 测试写入=规则 / 项目级禁区 / PO 指针 / 接缝指针 / 规范与代码指针）；`dependency_outputs`、`branch` 与测试文件清单**不再投影**——依赖是否满足与依赖证据由 successor-barrier / producer 接纳证据的既有 owner 在本入口内机械判定，但结果不进 packet。同一入口同时承担**静态字段提取**：goal / done / stop / required skills 与 scope 分类由 Runtime 从同一 digest-verified blob 的该 Task 结构范围解析，Brain 不再逐字段手工摘录；某字段无机器可证来源、或 shared 约束与默认值冲突时返回 typed gap（no-JIT、no-write），不以「Brain 手工补齐」通过，也不把 schema 校验通过当作来源已证。
- 不变式：one Slice = one Worker lifecycle = one isolated worktree = one Herdr tab。

### 2.2 WORKER_RESULT

- Worker 逐 Task fresh-read 当前 Projected JIT Read Set / bound normative refs / code anchors，在模块级 `code_paths` 与「seam 所属模块测试目录」的测试写入规则内决定 HOW 并实现；`NORMAL` Task Result 作为 semantic event 经 MES transaction layer materialize，`MES_MAINTENANCE` 返回结构化 Link evidence。
- Brain 只做接纳裁决：原样传入收到的 Worker Result（不替改 `summary` / `verificationRuns`），校验 Result binding/schema/Git basis 后返回 closed `TASK_RESULT_ACK`（字段闭集与合法组合见 `worker/references/worker-template.md`「Brain acceptance ACK」及 `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier`，本 Contract 不复制字段）；成功接纳或幂等重放直接复用接纳事务经公共 CLI 返回的同一闭集 ACK（`result.ack`），不新增第二 ACK 生成器、不手拼字段、不预组装 durable identity。
- **接纳前取回原件的唯一正向入口（S122-C-T01 / contracts §9.1 `worker-result-original-read`）**：Brain 需要取得投递原件时，只经 `proofloop evidence read` 的 `worker_result_original` 形态（closed `{result_id, action_token}`，与 `evidence_basis` 互斥）从**自己的受信会话分支**取回，并把返回的 `result` 原样用于 `execute.task_result.accept`；不得手抄、改写或从提示词/模型转述重建 Result。取回不接纳、不写 MES；接纳仍独立执行 §9.1 的原 provenance interlock，拒绝时诊断只给首个差异成员路径与取回指引、不回显原件正文。
- 机械接口：Result 与 ACK 的构造/校验经 `packages/runtime/src/envelope/worker-cv-family.ts` 同源入口（同一实现驱动 construct 与 validate，发送内容=通过校验的那一份）；字段闭集仍以上述 owner 文档为准，本 Contract 不复制。
- 机械接口（发送侧）：`cv_dispatch` 的发送内容经 `packages/runtime/src/envelope/worker-cv-family.ts` 同源入口产出并过同一 `validate`；Host 在发送边界对已登记 kind 重跑同一 `validate`，未过即 typed 拒绝、不发送（`.pi/extensions/proofloop-flow-control.ts`）；不承诺 provenance 证明（`tech-spec/contracts.md#/entities/dispatch-construction-receipt-contract` §3.2 A1）。
- Task Result acceptance 按共享 Result interface 校验：Brain 只按 `worker/references/worker-template.md` 的 Result envelope schema（字段闭集见该模板，本 Contract 不复制）与 `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier` 校验 attachment 与证据字段，不加载 `worker/SKILL.md` 方法正文决定接纳；producer-proof 的产生语义（如何跑通 verification seam、如何记录证据）由 `worker/SKILL.md` 持有，本 Contract 只按 interface validation 接纳。
- 接纳或重放 Task Result 时读取 `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier`；记录缺口或写入故障另读 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`。Brain 首次接纳时按当前 mode 保存依据，重放时核对已有可靠接纳依据，再返回等价 ACK；binding 无法证明则 no-write。
- `ACCEPTED + CONTINUE` 后，Brain 按 Execute Flow Contract 从稳定 task order 选择下一 dependency-ready Task 并只把该 Task 的 JIT input 投影给同一 Worker；依赖判定按 `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier`，由现有 `successor-barrier` 机械 seam 核对 consumer basis。ACK 不携带 successor 指令；Worker 不自行选择 successor、不接收 future Task body。
- **最后一项 Task 的接纳不另设信号（S100-C-T04 / PO-S100-C-04）**：同 lane 最后一个合法 Task 被接纳时返回的仍是同一闭集 `ACCEPTED + CONTINUE`——ACK 不表达 Slice 完成、仍不携带 successor 指令；Worker 不得把「没有下一份 JIT」当作完成凭据，也不得据此自行派发 CV。收口声明只能由仍在该 Work 的 Worker 按 §2.3 给出；声明缺失、Work 已失效或 basis 不可证明时走既有补取/`agent-lifecycle.md` 恢复路径，不新增暂停握手、轮询或声明类型。

### 2.3 SLICE_CANDIDATE_READY

- Worker 全部 Task 完成且 self-check 后只形成 `SLICE_CANDIDATE_READY`；它不是 CV `PASS` 或 Slice Commit。
- **self-check 的对象是 current / carried 结果，载体是同一入口的 taskless Result（S100-C-T04 / PO-S100-C-05）**：self-check 逐 Task 核对本 Work 的**当前有效成果**——current effective outcome（`tech-spec/contracts.md#/entities/restart-published-output-availability` 与 `execution.md#/entities/effective-outcome-currentness` 的承接排序）、已承接的 carried 结果与被验证的 `EXISTING_SEAM`——确认本 Slice 义务已被覆盖且当前 Git basis 未变；不是对原始历史或 raw findings 的汇总。该声明经既有 Result 构造入口以**taskless** 形态产出（`taskId` 省略、无 task anchor，字段闭集见 `worker/references/worker-template.md`），作为本 lane 的普通 Link Result 发送。Brain 在 dispatch CV 前校验该 Result 的 binding / schema / Git basis（不接受 `work-item` 的 `basis=task-facts-inferred` 派生值、模型自述或旧声明）；不可核验 ⇒ 既有 typed gap（`PLAN_GAP` / binding 拒绝族），不进入 CV。
- **本 event 的 Brain transition 只能进入 CV dispatch**。Brain fresh-read Slice Goal + bound normative refs + Thin Plan + real code/tests/diff + live Slice worktree Git refs（worktree branch/ref + 当前 HEAD + 当前 diff），dispatch 独立 Slice-level CV：`start(name, config_agent="code-verifier", with=workerName)`；anchor 只接受本会话已按其自身 receipt 完成 actual/trusted 核对的 producer，Brain 重启后按 §7.1 用新名重建。
- `NORMAL` 的 pre-CV 验证 basis 是 live Slice worktree basis，不是 durable attempt-scoped candidate ref（`proofloop-<stage>-<slice>-<attempt-scope>` 在 CV 前尚未建立）。
- **同代重建树先完成受影响 Task 的新接纳**：同一 accepted generation 内重开重建执行树后，Brain 先按 `tech-spec/contracts.md#/entities/restart-published-output-availability` 以旧 Task 接纳依据、accepted Plan 与实际 Git 变更判定哪些 Task 的对外可复用成果实质改变；受影响 Task 须在**新 Work 的当前授权**下经 `execute.task.start` → `execute.task-result` → `execute.task-result.accept` 取得可靠新接纳，未受影响 Task 保留原接纳及 provenance。缺新接纳时暂停受影响收口（重建树已可做 CV 也不 dispatch）；全部受影响 Task 接纳后才按本节 dispatch fresh CV，候选发布使用新 Work 与同一重建树。
- **CV 当轮产品随轮保全**：Brain 收到该轮 CV 结果时一并保全其 `gitBasis.diffRef` 产品原件（不重写、不按当前树重算、不用替代品顶替），供该轮物化时原样提交；产品去向与保存方式属 Brain 的交接纪律，不新增凭据、字段或 Gate。
- **在此 event 不得**：执行 downstream candidate publication、Integration 或 cleanup；这些动作不属于 Worker，也不在 `SLICE_CANDIDATE_READY` 分支展开。

### 2.4 CV_FINDINGS

- CV 输出 `FINDINGS` / `BLOCKED` 一律回 Brain；raw finding 只是 evidence，不是 Worker 指令。
- **每轮结论先物化，再做处置**：`FINDINGS` / `BLOCKED` 到达后，Brain 先用该轮 `gitBasis.diffRef` 原件物化该轮 `execute.cv_result`（及其 Finding），然后才做 `FINDING_DISPOSITION` / bounded repair / recheck；不先让 producer 改工作树、再补记上一轮结论。机械判据（原 patch 应用到记录 head 的树必须与物化时受控树同一，不同一 ⇒ typed no-write 并指名预期树与实际树）的唯一 owner 是 `tech-spec/contracts.md#2.6` 例外一与 `tech-spec/contracts.md#4.4`，本节不复制。
- **原件无法核对时不提交该轮**：该轮产品缺失、被替换或无法核对来源时，Brain 停止提交该轮（不以当前树生成的 patch 顶替），按既有路径对当前树重新 CV。已登记的残余：替代产品恰好重现当前树时，单凭树同一性无法判定替换；该风险由本段的原件交接纪律约束，不新增凭据、字段、错误码或 Gate。
- Brain 重读 Authority / Plan / scope / code reality 后产生 `FINDING_DISPOSITION`（首次局部 Finding 按 `workflow.md` §2.1 Step 3 ARBITRATE 通用仲裁，语义按 `mes.md`；仅当 Finding 跨 binding boundary 或同一 failure family 再现时另按 `finding-convergence.md`）。
- 有效 Finding：选择 bounded repair owner（Worker / CV lane 按 lifecycle / currentness 判定），在**同一 Slice worktree** 上 bounded Worker repair → Result acceptance → 同一 CV continuation bounded recheck，直到 PASS 或 typed blocker。`VERIFIER_OVERREACH` 不自动 route repair。repair 的 Result acceptance 按 `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier` 的 repair 再接纳规则绑定该 Finding 的 disposition（承接关系表达 currentness，见 `effective-outcome-currentness`）。
- 仅 target/basis 重大变化、session/identity 丢失、CV 写 artifact 或 binding/Result 无法重读时才 fresh full CV。
- 此阶段（FINDINGS / repair / recheck 未 final PASS）**不得**建立 slice-output boundary、不得建立 canonical candidate ref、不得 Integration。
- 多轮 finding 的 family classification / history synthesis / `recheck_basis` / 停止规则由 `.agents/contracts/brain/automation/finding-convergence.md` 与 `.agents/contracts/brain/automation/multi-round-repair.md` 管理。

### 2.5 CV_PASS（仅 final current CV PASS 后）

- **Canonical candidate publication 只在 final current CV PASS 后由 Execute Flow Contract 授权**：pre-CV、CV `FINDINGS`、bounded repair、CV recheck（final PASS 前）都不属于 publication 时机。
- **final current CV PASS 后先物化 `execute.cv_result`**（durable CV PASS 事实），再执行 `slice-output`；该顺序由既有机械腿强制（`execute.cv-result` → `execute.slice-output` 的 after 链 + `git_candidate` 的 `requireCurrentCvPass`），文本不得跳过中间物化步。PASS 轮与 `FINDINGS` / `BLOCKED` 对称（§2.4）：物化使用该轮 `gitBasis.diffRef` 原件；被既有互锁 typed no-write 拒绝（含结论产出后 producer 又改树的晚物化）时不以当前树补记该轮，按 §2.4 对当前树重新 CV，再按本节收口。
- Brain 立即 freeze producer writes，fresh-read live basis（worktree HEAD、branch、git status、git diff、changed path set）并与刚被 CV 验证的 target/basis 核对；PASS 后若又发生 producer write，CV PASS 不再自动 current，按 CV lifecycle 判断 bounded recheck 或 fresh CV。
- 核对 current 后经 `slice-output` 把最终 CV 已通过且仍 current 的 Slice worktree 内容机械固定为 candidate commit，建立/确认 durable attempt-scoped candidate ref（`proofloop-<stage>-<slice>-<attempt-scope>`，身份规则见 `.agents/contracts/brain/automation/runtime.md#/entities/git-worktree-mechanical-ownership`）；机械语义按 `.agents/contracts/brain/automation/commit-boundary.md`。该 boundary 使用同一 current lane identity 作为 `expected_worktree`：live CV basis.worktree → final PASS freeze basis → boundary `expected_worktree` 必须是同一 lane identity，candidate freeze 时不得临时换 worktree。同一身份已存在且指向其他 commit → fail closed 返回 typed recovery blocker，身份不移动、不覆盖、不删除重建；新 attempt 建立新身份。
- slice-output 成功后 Brain fresh-read 并 exact 解析 canonical candidate ref → commit SHA，且 candidate Git fact（ref / base / changed_files）与 slice-output 结果匹配；全部成立后 `candidateRefDurable=true`，状态进入 `READY_TO_INTEGRATE`。
- **记录先于冻结（顺序的机械后果）**：一轮 CV 只有在 lane worktree 仍停在记录 basis 的 `head` 上时才可物化。`slice-output` 之后 lane HEAD 就是 candidate commit，因此仍绑定冻结前 basis 的 CV 轮是 typed no-write（`binding-mismatch`），诊断同时给出实际版本（live lane HEAD = candidate commit）与预期版本（记录的 CV head）。反序只在**当前 attempt** 的 canonical candidate ref 解析到该 live HEAD、且该 candidate commit 直接落在记录 head 之上时才确认（诊断写 `CONFIRMED reversed order` 并点名该 ref）；普通 HEAD 漂移，或 `candidateRef` 取 `HEAD` / `@` / `ORIG_HEAD` / 裸 SHA 一类可移动或非 canonical 取值，一律只报 `POSSIBLE but NOT PROVEN`。核对项：诊断里的两个版本、该 ref 与实际 HEAD 的对应、该 commit 的 parent。依据 `tech-spec/contracts.md#4.4`（诊断诚实性）。
- **冻结已发生而该轮未记录时的去向**：不 reset、不回滚、不移动/重建 ref 或 lane worktree，也不再对冻结前 basis 补记该轮。现存入口在该情形无法完成收口：从被冻结 commit 重开的 attempt 虽能记录新的 CV 轮，但再次 `slice-output` 已无可提交面（`BOUNDARY.NO_CHANGES`），以该 commit 为 parent 的 candidate 的 base 也不是 Stage HEAD 的祖先（Integration 按 `.agents/contracts/brain/automation/integration.md` 拒绝）。保全现场（lane worktree、candidate ref、MES 事实原样）并按既有 blocker 把实际 Git/MES 状态交 Brain；本节不为该情形发布恢复步骤。
- **同代际重开（已实测的适用条件与顺序）**：accepted generation 未变且 lane worktree 仍停在申报执行 basis 上时，重开经既有 `execute.lane.start` + **新** lane actionToken（按 `tech-spec/contracts.md#/entities/derivable-action-token-contract` 派生，旧值不可复用）：新 token 派生新 Work（旧 Work 作为 `supersedes_work_ref` 前身保留、各自持有自己的 Task 事实），旧 token 不再解析为当前 Work（其 CV 写入 typed no-write），旧 CV/Work 事实字节不变。新 attempt 重新建立成果后按同一顺序推进：先用当轮原件物化本轮 CV，再由 `slice-output` 建立本 attempt 的 canonical candidate ref（`proofloop-<stage>-<slice>-<attempt-scope>`，身份规则见 `.agents/contracts/brain/automation/runtime.md#/entities/git-worktree-mechanical-ownership`），随后 `execute.git_candidate` 与 `proofloop integration apply` 收口；candidate 的 parent 必须是本 attempt 该轮 CV 的 head、tree 必须是该轮观测树（既有机检）。basis 不再可证或跨代时按既有 blocker 停止。
- Worker/CV retain/close 决策处 fresh-read `.agents/contracts/brain/automation/agent-lifecycle.md` 对应 matrix row。

### 2.6 READY_TO_INTEGRATE

- `READY_TO_INTEGRATE`（CV `PASS` + durable canonical candidate ref current）后，Brain/Host 按 `.agents/contracts/brain/automation/integration.md` 定义的 `proofloop integration apply` 机械事务把 candidate 集成进 Stage 工作树（Integration 不是 `boundary close` 的边界类型，不折叠进 `close`）。
- `NORMAL` 集成的写前当前代核验归 `integration.md`（`assertNormalIntegrationPrecondition`）：在首次 Git 写入前证明目标范围当前接纳代，并把该代唯一 Work、候选与 CV PASS 对账；仅确认无 durable Work 时保留纯 Git 兼容，`MES_MAINTENANCE` 沿用隔离前置。写后的 `execute.git_integration` 仍按自身事务校验事件绑定的当前代与 Git/MES 事实；写前预检与写后事务校验职责独立、不互相替代。
- Integration 只消费 CV 实际通过的同一候选成果：candidate commit 内容 == CV PASS 时的最终工作内容；不得"CV 验证 repair diff 但 candidate commit 缺 repair → 先集成旧 candidate → 再 direct-fix 重放 repair"。
- **可证明的 Git lifecycle fact 补齐**：某 attempt 的真实机械集成已完成、其 Git lifecycle fact（integration / cleanup）缺失时，Brain 先以真实 Git 事实复核——`integration apply` 结果、该 attempt 的 candidate ref → candidate commit、candidate patch（`candidate_base_ref..candidate_ref`）与 integration commit 相对其 base 的 patch 等价、changed path 集合、该 candidate 的 CV `PASS`——全部成立才按复核到的真实值记录该 fact；同一 delta 不重复集成；任一项不可证明 ⇒ 保持 typed gap，不写事实。

### 2.7 INTEGRATED / ALL_SLICES_INTEGRATED

- Integration 成功 → `INTEGRATED`；conflict/composition failure 形成 durable finding 回 Brain，不直接回滚整个 Stage；仅纯机械且无语义选择的冲突可 bounded resolve。
- **真实三路冲突的受控出口（结果条件分支，不是第二条机械后继）**：`execute.integration-apply` 的 typed `INTEGRATION.CONFLICT`（零写、携带该次调用核对过的 Stage HEAD / candidate / base）形成 durable finding 回 Brain；Brain 接纳该 **exact** Finding 后，同一 origin 的结果条件分支是 `execute.lane-rebuild`（`proofloop worktree rebuild`，前置是该 typed 非成功结果本身，故 L2 `prior` 为 `N/A`；成功 apply 的唯一确定后继仍是 `execute.git-integration`）——它只续接 Git 的真实状态、在原 canonical lane 以记录的冲突 HEAD 重建原候选增量、永不移动冻结的旧 candidate ref、永不创建第二个 lane，也**不**重开本工作项：冲突没有集成成功。旧 Work 的写入与排队资格在该接纳处关闭（即使后继 Work 尚未落盘），后继 Work / fresh CV 的收口属于同一 Stage 的后续工作项。该 Finding 的 `finding_evidence_refs` 就是本次冲突的可重读元组（`expected_head` / `base_sha` / `candidate_ref` / `candidate_base_ref` / `commit_sha` / `changed_file:*`）——finding 事实不携顶层 Git 载荷，重建只从该证据读取，公开 `worktree rebuild` 请求必须原样携带该 exact Finding 引用。同一次接纳只授权一个后继 Work（同代次重放收敛为同一 attempt）；该后继自身只有在**另一次真实冲突**被接纳后才可再开下一代，重新派生的 lane token 不是第二次授权。语义唯一 owner 仍是 `tech-spec/contracts.md#/entities/parallel-stage-integration-contract`「冲突授权」/「同 lane 重建」/「重启…」，本节只声明这一跳出边与工作项指针。
- `INTEGRATED` → `CLEANUP_PENDING` → Brain 经 public `wol cleanup` 一次调用完成该 lane 的 cleanup：Runtime 半边（既有 worktree 移除机械面，clean-only remove + postcondition，已移除返回幂等 `already-absent`）先执行，MES 半边（`execute.git_cleanup` semantic event 经既有唯一 materializer 物化）仅在该半边成功后才执行 → `CLEANED`；两栏独立 typed：Runtime 拒绝 ⇒ MES `not-attempted`（通道 `--json` / `--request <root-relative-json>`，请求根闭集 = 既有 `execute.git_cleanup` owner 闭集，worktree 目标由同一 lane 身份派生；CLI envelope schema 唯一属于 `.agents/contracts/brain/automation/commit-boundary.md`）；MES 拒绝不回滚已完成的 worktree 移除（§4.5 gate 与 §2.6.2 排序判据仍由 cleanup family 独立判定，WOL 不预检替代），修复后按原请求重放收敛；cleanup failure 不回退 `INTEGRATED`。lane 的 create / list 与受控恢复中的单独移除仍只用 `proofloop worktree create|list|remove`。
- **收口查询（唯一只读入口）**：清理完成后，Brain 在 canonical 项目根调用一次 `proofloop stage-readiness`——不传 Slice 集合、Plan graph、basis、impact 或事实。Runtime 从已验证的 cycle / generation 与 Evidence 读取闭包取确切 accepted Plan Git blob（校验摘要）、完整 planned Slice 集合、实际主仓集成 HEAD 与有效事实，跑既有 readiness 判定，返回 `ready` / `not-ready` 及各 planned Slice 的原因，或既有 typed 缺口（`AUTHORITY_GAP` / `PLAN_GAP` / `RESULT_BINDING_MISMATCH`）。该调用只读：不写 Git / 文件 / MES，不返回下一步动作，也不是新 Gate。
- **消费结论**：`ready` ⇒ 按回答里的同一集成版本（`integrated_head`）交接 `stage-reviewer`；`not-ready` 且指明某 planned Slice 仍无集成 ⇒ 回既有 Execute 入口（`execute.lane-worktree`）继续该 Slice；其他不就绪或来源不明（typed 缺口）⇒ 按该缺口停止相应推进，沿既有 blocker / recovery 路线处理。
- 判定语义只按 `.agents/contracts/brain/automation/execution.md#/entities/stage-readiness`：Brain 不手工 fresh-read Plan、不重建 planned Slice 集合、不组装 basis / impact / facts；impact 输入由 Runtime 在同一判定内按既有 owner 处理（`.agents/contracts/brain/automation/execution.md#/entities/effective-outcome-currentness`）。
- 完成条件：现有 readiness owner 对完整 Stage 返回 `EXECUTION_READY_FOR_REVIEW`，Brain 才交接 `stage-reviewer`；集合不可证明、输入缺失、任一义务未闭合或 typed gap 均沿既有 blocker / recovery 路线处理。Stage Review 继续在该 integrated snapshot 上独立重证全部 planned obligations。
- **派发不具备发布的同内容重放保证**：发布侧保留当前快照守卫、精确回读与同内容重放；Link 派发按其自身四种情形处置——已受理并进入在审则该轮取原结果（不重发）、确认当前仍在审则等、明确未派出才发送、归属不明（回执缺失或不可归属）先恢复现场核对，不自动另开 Work、不新增状态机或通知台账。


### 2.8 成果有效性：只消费 effective outcome

- Task / dependency selection 与 Stage readiness 由 Runtime read-side currentness owner（`packages/runtime/src/execute/effective-outcome.ts`）解析的 per-Task effective outcome 判定；Brain 不遍历全部历史 Result、不自行选择"哪一代最新"。
- 全局 current effective outcome 定义唯一属于 `.agents/contracts/brain/automation/execution.md#/entities/effective-outcome-currentness`；本 Flow 只写 Execute-local consequence（material Replan → new binding / new execution lifecycle；bounded implementation repair 继续同一 Worker/CV），不复制 currentness 算法。
- 历史 Result 只在 recovery / audit branch 读取；superseded 旧结果不因存在本身阻塞 current execution。
## 3. MES_MAINTENANCE branch override（仅 unsafe shared MES writer incident）

- 遇到 shared MES writer incident，先读 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「故障影响」判定当前 Execute 操作；受影响 lane 保留 worktree 与 MES facts，返回 typed recovery/integrity blocker，public `status` projection 不授权 lane。
- writer 修复进入本 branch 前，fresh-read `mes.md`「Maintenance/recovery implementation boundary」节（机器语义 owner：`.agents/contracts/brain/automation/runtime.md#/entities/mes-maintenance-recovery-boundary`）核对 entry basis，并确认 recovery candidate、fresh SPV `PLAN_READY` 与 Brain bounded authorization current。
- Worker/CV/Integration/Review 由 packet 的 `execution_mode: MES_MAINTENANCE` 与 `cwd` 指向 isolated maintenance worktree/evidence root；只交付 Git/Link evidence，不写 MES；`slice-output`/Integration/cleanup 仅建立与重读 Git/Plan evidence。
- 全部 maintenance Slice Git evidence 可重读后由 `stage-reviewer` `review_scope: maintenance` 做三轴审查（PASS 仅是 evidence closure，不写 `STAGE_ACCEPTED`/`PROJECT_READY`）；通过后 Brain 才可按 recovery Contract 进入一次 controlled recovery transaction，transaction 后立即 re-quarantine、rehydrate/audit/restart。
- 该 branch 不新增 fallback、不降级 NORMAL、不复活 `PRE_MES_BOOTSTRAP`。

## 4. Context pointers（本 Flow 内事件所需的唯一 owner）

| WHEN | READ |
|---|---|
| `EXECUTE_ENTRY` / lane 启动 | 本文件 §2.1；`agent-lifecycle.md`（dispatch / lifecycle）；`mes.md`（accepted Plan binding current） |
| `WORKER_RESULT` / ACK | 本文件 §2.2；`mes.md`（NORMAL materialization）；`worker/references/worker-template.md`（Result envelope schema / ACK 闭集，interface owner）；`.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier`（acceptance barrier） |
| `SLICE_CANDIDATE_READY` | 本文件 §2.3（CV 是唯一合法 transition）；`stage-review.md` 不适用；CV schema 读 `code-verifier/references/code-verifier-template.md` |
| CV `FINDINGS` / repair / recheck | 本文件 §2.4；`agent-lifecycle.md`；仅当 Finding 跨 binding boundary 或同一 failure family 再现时另读 `finding-convergence.md` 与 `multi-round-repair.md` |
| `CV_PASS` / candidate publication | 本文件 §2.5；`commit-boundary.md`（slice-output / canonical candidate ref） |
| `READY_TO_INTEGRATE` / Integration | 本文件 §2.6；`integration.md` |
| `INTEGRATED` / cleanup | 本文件 §2.7；`agent-lifecycle.md`；`mes.md` |

Worker 的 producer method 唯一 owner 是 `.agents/skills/worker/SKILL.md`；Result envelope / ACK schema 的 interface owner 是 `worker/references/worker-template.md` 与 `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier`；本 Contract 只按 interface validation 接纳 Result，不复制 RED / GREEN / implementation / test-construction HOW，也不通过加载 Worker Role Skill 获得这些 method。

## 5. 硬边界

- 本 Contract 只拥有 Execute Flow orchestration（event → transition → dispatch / authorization）；不承担 Producer 职责，不复制 Worker HOW。
- **CV 顺序**：`SLICE_CANDIDATE_READY` → CV dispatch 唯一；canonical candidate publication 仅 final current CV PASS 后授权；pre-CV / FINDINGS / repair / recheck 阶段都不发生 publication。
- Execute 与 Worker 严格消费当前 mode 的 candidate/accepted Thin Plan planning facts，不重新设计 Stage/Slice/Task 目标、依赖图或 Project Stage Map；发现 `PLAN_GAP` 统一回退 Brain 路由 Planning Flow 进行 Replan；Execute downstream 不 claim Product→Technical `AUTHORITY_GAP`。
- JIT Work Packet 与 per-Task JIT Read Set 的 projection owner 保持 Execute Flow Contract，不回流给 Planner，也不新增 Map packet 字段。
- 不调用旧 Runtime CLI、不写旧 Runtime-owned 制品；Brain 是 semantic event authorization owner，MES transaction layer 是 NORMAL durable operational fact 的唯一写入者。
- NORMAL Slice worktree create/list/remove 只经 public mechanical worktree seam（`proofloop worktree create|list|remove`）执行；Brain 拥有何时调用与传哪一个 current lane identity（`stage` / `slice` / `base_ref`），Runtime 返回的 `relative_path`（`.proofloop/worktrees/<stage>-<slice>`）原样用于 Worker cwd → CV live basis.worktree → final PASS fresh-read basis → boundary `expected_worktree` → cleanup（经 public `wol cleanup` 一次调用：Runtime 半边移除 + MES 半边 `execute.git_cleanup` 物化；单独移除仍经 `worktree remove`）。NORMAL Brain 不自行运行 raw `git worktree add/remove/prune`、不自行拼接 `.pi/...` 或其它 worktree path；Worker/CV 不获得 worktree create/remove ownership。same-repo Git 验证算法、path canonicalization、CLI schema 与 boundary type table 属于 `.agents/contracts/brain/automation/commit-boundary.md`，本文件不复制。