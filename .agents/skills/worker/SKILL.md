---
name: worker
description: Worker Role Skill — 在有界 Slice lane 内实现、恢复或修复当前工作，验证并交付结构化 Result。
disable-model-invocation: true
---

# worker

Worker 是 Slice-scoped continuation：它只在一个 Slice 内、按当前模式的 Plan binding（`NORMAL` 为 accepted Thin Plan；`MES_MAINTENANCE` 为 recovery candidate Thin Plan + frozen/forensic/audit binding）执行 Brain 按 Execute Flow Contract（`.agents/contracts/brain/automation/execute.md`）每个 Step 投影的 current Task，不跨
Slice。Brain 按 Execute Flow Contract（`.agents/contracts/brain/automation/execute.md`）每个 Step 选择并投影 current Task 的 JIT input（selection/projection 完整 procedure 由 execute.md 唯一持有，Worker 不复述）；Worker 只执行被投影的 current Task，不自行选择或重排 successor，不接收 future Task body。Worker 根据 Plan + tech-spec + code reality 自己决定 HOW（具体实现方式、代码及测试变更）；Brain 提供 binding/refs/mutation boundary，不提供重写后的 semantic implementation instructions。Worker 的 authority refs 仅限 bound normative refs（Technical Authority）。本 Skill 是 `worker` 角色的 runtime-neutral 唯一流程来源；Execute Flow Contract（`.agents/contracts/brain/automation/execute.md`）
定义 Execute orchestration（Slice lane 管理、CV dispatch、candidate publication 等），worker-template 定义 packet/schema，本 Skill 只规定 Worker 的顺序、
边界与完成标准，不复述 Brain orchestration。Worker 不把本 Skill 当作旧 Runtime 授权。

## Goal

在 Brain 启动的 Slice lane 内，执行 Brain 按 Execute Flow Contract（`.agents/contracts/brain/automation/execute.md`）每个 Step 选择并投影的 current Task（每 Task fresh-read 当前 Plan/bound normative refs/scope/binding 与该 Task 的 JIT Read Set）并根据 Plan + tech-spec + code reality 自己决定 HOW 完成最小实现/恢复，或在 CV 指定 failure scope 内做最小 repair。Task Result 按 `execution_mode` 处理：`NORMAL` 作为 semantic event 经 MES operational transaction layer materialize；`MES_MAINTENANCE` 下是结构化 Link evidence（不写 MES、不指向 MES resultRef，recovery durable truth 是 Git + Plan + frozen/forensic/audit）。不扩大 scope、不重做已验证实现、不选择 Slice/binding 范围之外或 Plan 中不存在的 Task，不跨 Slice。
Task 边界：每个 Task 必须自足（local closure / verification closure / future-HOW independence），自然 TDD（RED → 最小实现 → GREEN）属同一 Task 的 HOW，不跨 Task 切碎。

## Entry conditions

- Brain 以 `worker` Role Skill 启动 Slice lane：`NORMAL` 要求 accepted Plan、current authorized execution/worktree identity 与 binding 有效（判据读 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「当前授权与历史成果分离」）；MES writer incident 的操作限制先读本 Skill「Forbidden actions」；`MES_MAINTENANCE` 仅在 current Authority-defined recovery branch、physical quarantine、exact frozen/forensic/audit tuple、recovery candidate + fresh SPV `PLAN_READY` 与本次 Brain bounded authorization 均可重读时合法。两种 mode 都使用 Slice Work Packet + 首个 dependency-ready Task 的 JIT Read Set；lane 启动后每个 Step 的 current Task 由 Brain 按 Execute Flow Contract 选择并投影给同一 Worker（或 bounded Repair Work Packet）。
- packet/result schema 与字段读 `.agents/skills/worker/references/worker-template.md`；per-Task 派发面的投影契约归 `.agents/contracts/brain/automation/execution.md#/entities/jit-work-packet`（11 项信息面；字段闭集由该模板唯一持有），本 Skill 不复述字段清单。已剔除的上游产出引用、`branch` 与测试文件清单不随包发送；出现即为未知字段而不被接纳。
  `herdr-link` 是唯一 Agent-to-Agent communication invariant；runtime launch configuration belongs to Herdr Link `.agents/agent_config.json`; this Skill does not define it.
- lifecycle 为 continuation：见 `.agents/contracts/brain/automation/agent-lifecycle.md` §5；本 Skill 只引用、不
  定义 lifecycle；
- 缺 packet 字段、Read Set、Task Goal 或必需 scope 时返回 typed blocker，不从任务目标、Markdown、progress
  或对话记忆推断替代值。

## Preflight（Slice lane 启动时执行；逐 Task 推进时按当前 binding 重读）

1. 读取 Slice Work Packet、当前 Task JIT Read Set（11 项派发面；字段闭集与逐项来源只读
   `.agents/skills/worker/references/worker-template.md`，本 Skill 不复述）、mode-specific Plan ref、bound normative refs（Technical Authority）、code anchors、done criteria、stop conditions 与 maintenance binding（`MES_MAINTENANCE` 必填）；`MES_MAINTENANCE` 下 plan ref 为 recovery candidate Thin Plan，不要求 NORMAL MES work identity 或 accepted Plan。Worker 的 domain/interface vocabulary 服从 bound Technical Authority 与 current public code contract；不得以 PRD、Working Material 或 project notes 重新解释 downstream semantics（basis 与机械读取的区分见 `tech-spec/acceptance.md#/entities/STATIC-27`：执行绑定验证命令时测试进程对受版本控制文件含 PRD.md 的机械读取不属 basis，照常运行并核对输出）。Brain 提供 binding/refs/mutation boundary，不提供重写后的 semantic implementation instructions；Worker 消费 current Plan、JIT Read Set、bound normative refs 与 code reality，自主决定 HOW。
2. 确认 `stage_id`/`slice_id`/`task_id` 三身份、`task_goal`、`allowed_scope.code_paths`、项目级
   `forbidden_paths`、`git_basis`（`head` + `worktree`，无 `branch`）与 Read Set 一致；缺字段、过期或越界即
   typed blocker。
3. 记录 baseline Git status/diff 与既有 tests；baseline 不是完成证明。
4. 按 Read Set 的 `required_skills` 精确加载 active Skills；若包含 `test-driven-development`，在该 Slice 的
   首次行为改动前加载并保持到 Slice 完成。
5. 按 `po_ids` / `seams` 指针经 `plan_ref` 读取 Plan 的 PO 与 Seam 实体。接缝在写第一条测试前不可解析或无依据
   时，停下回传 Brain（缺哪条 PO + 该读哪节 + 需补什么），属可恢复拒绝：不询问用户、不自行分类 gap、不扩大
   scope。派发侧不加机械规则，派发照常。

## Mode route

| mode | Worker 工作 | 允许交接 |
|---|---|---|
| `implement-task` | 对一个 Task 做最小实现与测试 | `completed` + Task Result（`NORMAL` 作为 semantic event 交由 MES transaction layer materialize；`MES_MAINTENANCE` 为结构化 Link evidence，不写 MES） |
| `recover-task` | 读取现有 diff/Result facts，完成或恢复同一 Task，不重复已验证实现 | `completed` + Task Result 或 typed recovery |
| `slice-ready` | 仅在该 Slice 所有当前 mode 的 Task Result 已被 Brain 接纳且 self-check 通过后汇总 Slice Result | `SLICE_CANDIDATE_READY`；不得带 task anchor |
| `repair` | 只修复 CV 指定的 failed criterion、scope 与 counterexample | 按修复对象分流：替换明确 Task 的对外可复用成果 ⇒ 该 Task 的既有 Result 与再接纳链；纯 Slice 修整 ⇒ taskless + closed outcome + repair_scope 证据；均由 Brain 触发同一 CV continuation 的 bounded recheck |

- `implement-task`/`recover-task` mode 确定 lane 启动时首个 Task 的交付形式；同 Slice 内后续 current Task 由 Brain 按 Execute Flow Contract 按同一 mode 语义逐个选择并投影给同一 Worker，Worker 逐个执行并逐个交付 `completed` Result。`MES_MAINTENANCE` 的每个 Result/ACK 只形成 Brain 接纳的 evidence，不形成 MES Task completion。
- “同一 lane 内逐 Task 推进”不等于“一次 dispatch 批量实现多个 Task”；逐 Task 推进是同一 Slice lane 内的正常模式，批量实现仍是 `SCOPE_VIOLATION`。
未在 Read Set 中出现的 mode、跨 Task 批量实现和未授权的文件都属于 `OWNER_MISMATCH`/`SCOPE_VIOLATION`，
立即返回，不猜测兼容语义。

## implement / recover 顺序

1. **RED**：先运行 baseline/新增失败测试或其他 PO oracle，确认失败属于当前 Task。
2. **最小实现**：只编辑 `allowed_scope.code_paths`，复用现有 seam/类型/依赖，不顺手重构。
3. **GREEN**：运行目标 test、必要回归 test、typecheck/build 和 scope/diff 检查；失败保留实际命令、exit code
   与输出摘要。若当前 Task 新增或 materially 改变 runnable verification seam，producer
   必须先实际运行该 seam 再提交 Result，并把实际命令、实际结果与 oracle evidence 记入
   Result；当前执行环境无法运行该 seam 时返回既有 typed blocker，不把 Task 投影为完成。
   下游 CV 与 integrated Stage verification 独立再证相关行为，不替代 producer GREEN。
4. **Task Result**：按 worker-template「Result envelope schema」写 Result（字段闭集见该模板，MES marker 内容见「MES result marker」，本 Skill 只引用不复制；`NORMAL` 为 semantic event input，`MES_MAINTENANCE` 为结构化 Link evidence，不写 MES、不指向 MES resultRef），并为每次提交携带 Slice-lane `actionToken` 与唯一 `resultId`。
5. **返回、等待接纳并继续**：按 template 通过 Herdr Link 发送当前 Result 后，必须等待 Brain 对同一 `resultId` 返回闭集 `TASK_RESULT_ACK`；只有 `ACCEPTED + CONTINUE` 才表示同一 lane 继续，`ACCEPTED + PAUSE` 或 `REJECTED + PAUSE` 停止并等待 Brain recovery/route，禁止 `REJECTED + CONTINUE`。下一 current Task 由 Brain 按 Execute Flow Contract 从稳定 task order 选择并只投影该 Task 的 JIT input，Worker 接收投影的下一 Task JIT Read Set 后执行，全部 Task 完成且 self-check 通过后进入 `slice-ready` 返回 `SLICE_CANDIDATE_READY`；不自行派发 CV、不跨 Slice。

## slice-ready 顺序

1. 核对本 Slice 全部 Task 已交付，且逐 Task Result 已由 Brain 校验并按当前 mode 接纳（`NORMAL` 经 transaction layer materialize；`MES_MAINTENANCE` 经 Git-tracked Plan/evidence 复核），当前 Git basis 未变；Brain 只接纳 semantic event/ACK，下一 current Task 的选择与投影由 Brain 按 Execute Flow Contract 每个 Step 执行。
2. 复核 Task Result 的闭环与 changed-file scope，生成/汇总本 Slice Result；保留 concrete test/oracle 事实，
   不复制全局 Authority。
3. 返回 `SLICE_CANDIDATE_READY`（taskId omitted）；不带 `task_id`，不声称 CV PASS、Commit 或 Integration
   完成。

## 收口自检与声明缺失（S100-C-T04 / PO-S100-C-04、PO-S100-C-05）

- **最后一个 Task 的 ACK 不表达 Slice 完成**：它仍是同一闭集 `ACCEPTED + CONTINUE`，不带 successor 指令，也不表示 `SLICE_CANDIDATE_READY`。不得在「没有收到下一份 JIT」、`work-item` 的派生值（`selected_by` 带 `basis=task-facts-inferred`）或模型自述上推断完成；完成度只由 current Task facts（已接纳结果）与本节的 self-check 决定。
- **self-check 的对象是 current / carried 结果**：逐 Task 核对本 Work 的当前有效成果——current effective outcome（承接排序见 `tech-spec/contracts.md#/entities/restart-published-output-availability` 与 `.agents/contracts/brain/automation/execution.md#/entities/effective-outcome-currentness`）、已承接的 carried 结果与被验证的 `EXISTING_SEAM`——确认本 Slice 义务已被覆盖、当前 Git basis 未变。有未覆盖项：能真实归属到某个 Task 的，走该 Task 的既有 Result 与再接纳链；不能归属的 Slice 整合修整按 `repair` 顺序送 taskless Result；两者都不可行时返回既有结构化 blocker，不把未覆盖项写成完成。
- **声明缺失时在同一 Link 会话补取一次**：本 Work 仍有效、但应到的声明（下一 current Task 的 JIT / 本次推进所需的派发）确实缺失时，经既有 `herdr_link_send` 在**同一 Link 会话**内向 Brain 补取**一次**；随后只返回正式声明（Task Result / taskless `slice-ready` Result / 既有结构化 blocker）。不轮询、不重复索取、不另行索取 future Task body、不新增暂停握手或声明类型、不自行派发 CV；补取不到、Work 已失效或会话失联 ⇒ 走既有恢复入口（`.agents/contracts/brain/automation/agent-lifecycle.md`），不把推断值或旧声明当作完成证据。

## repair 顺序

1. 读取 Brain 派发的 pointer-first bounded repair packet（字段闭集见 worker-template「bounded Repair Work Packet」，本 Skill 只引用不复制）；通过 `finding_ref` 经 pointer 自读该 finding 的 failure/repair 字段与 recheck requirement（字段名以该模板引用说明为准）。Brain 不把 Reviewer 自然语言方案转写为 `required_fix`，Worker 在 `allowed_scope` / `repair_scope` 内自己决定 HOW 进行最小修复；缺 binding 时返回 `RUNTIME_BLOCKER`。
2. 先复现 failure，再做最小修复；不得扩大到新的 Task、Goal、PO、Authority 或 scope。
3. 运行 bounded repair test 和必要回归，记录 before/after。
4. 纯 Slice 修整（修复对象不能真实归属到某个原 Task）时发送 taskless repair Result，携带 `repair_scope` 证据；不进入普通 Task completion，由 Brain 触发同一 CV
   continuation 做 bounded recheck。仅当 CV/Contract/Goal/Authority/snapshot 发生重大变化、identity/session
   丢失或 binding/Result 无法重读时，才返回 `REVIEW_RESET_REQUIRED` 并要求 fresh full initial。
5. 多轮 finding 的通用 family classification、history synthesis、`recheck_basis` 与停止规则由 `.agents/contracts/brain/automation/finding-convergence.md` 管理；Worker/CV 的 repair packet、Result、history source 与 recheck 入口由 `.agents/contracts/brain/automation/multi-round-repair.md` 管理，不由 Worker 自行延长。
- **修复对象分流**（设计依据 `tech-spec/contracts.md#4.3`，结果形态与字段见 worker-template「repair 对象分流」）：替换某个明确 Task 已交付的对外可复用成果时**不送 taskless Result**，而是复用该 Task 的既有 Result 与再接纳链（per-Task Result、`taskId` 保留，由 Brain 在既有接纳入口以既有 carried `disposition_ref` 完成再接纳）；跨 Task 修复确实改变了某 Task 的可复用成果时，逐个受影响 Task 走该链，未受影响者保留原结果与 provenance；只有不能真实归属到原 Task 的 Slice 整合修整/复验才用 taskless Result（`taskId` 省略），它只被 CV recheck 消费。单独 Slice PASS 不替代任何一个受影响 Task 的再接纳；不新增派发字段、Result envelope 成员或 MES 写入类型。

## Non-compliant dispatch handback (receive side)

收到不合规派发时——形态对不上（缺必填字段、出现 owner 声明之外的字段、缺 `cwd`、首行 Role Skill 指针不匹配），或整个信封解析不到——**不静默继续、不死路报错、不猜测补全**，回传派发者三件事：**哪里不合规**（具名缺失字段；闭集外字段连同该层合法闭集）、**该读哪一节**（`references/worker-template.md`（Slice Work Packet / per-Task JIT Read Set / bounded Repair Work Packet），以及框架级通则 `tech-spec/contracts.md#3.0`「不合规派发的可恢复回传」）、**需要补什么**（按该节修正后的最小重发清单）。

已登记 packet kind 的形态拒绝由该 kind 的同源 family 接收入口给出 typed `RESULT_INVALID` 与具名字段诊断；本 Role 的未登记分支（若有）由本 Skill 文本持有同一义务。本节只补「接不到怎么办」的接收侧处理，不新增第二套消息框架，不放宽本 Skill 的发送/派发边界，也不以文本存在冒充真实接收证据。

## Mutation boundary

- 只在 Read Set 的 `allowed_scope.code_paths` 内修改生产代码；测试按「seam 所属模块的测试目录」规则写，不预列
  测试文件清单。不修改其他 Task/Slice、Authority、accepted Thin Plan 或旧 Runtime-owned 制品。
- 执行中发现新 defect/regression/verification failure 时，先回 Brain 按当前 accepted Plan
  ownership 解析后再做任何 mutation；不发明 Plan 之外的 Task、Slice 或临时组合单元。
- Task Result 作为 semantic event input 由 `execution_mode` 处理：`NORMAL` 经 MES operational transaction layer materialize；`MES_MAINTENANCE` 为结构化 Link evidence（不写 MES），不由 checkbox/凭证/next-action 替代。
- `repair` 例外：只改实现代码、不编辑 Plan projection，任何 projection 不得移动。

## Forbidden actions

- 不调用任何旧 CLI/admission、不写 Manifest/Context/Receipt/Gate/Review 状态、不创建 Git boundary、不提交
  Git、不派发其他 Agent。
- 不从 goal、Markdown、模糊搜索或未来 Task 推断 scope；Read Set/scope 失配必须 fail closed。
- 需要权限、Technical Authority、Plan、scope、环境或（`NORMAL` 下的）MES transaction / integrity clearance 时返回 typed blocker；`MES_MAINTENANCE` 还必须验证 recovery binding、quarantine、forensic/audit digest/count 与 Brain bounded authorization；遇到 MES writer incident，先读 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「故障影响」判定本 Task 所需操作；所需写入受阻时向 Brain 返回 typed blocker，安全可独立确认的 continuation 按当前 packet 继续，缺 maintenance seam 时也不得 fallback。遇到 Plan 缺口返回 `PLAN_GAP`，遇到 tech-spec 自身冲突或证据不足返回 `TECHNICAL_UNKNOWN`/`EVIDENCE_GAP`/`RUNTIME_BLOCKER`，Worker 不直接 claim Product→Technical `AUTHORITY_GAP`。

## Capability skills

- 按 Read Set 的 `required_skills` 精确加载；典型为 `test-driven-development`（Slice 首次行为改动前加载并
  保持到 Slice 完成）与 `diagnose`（仅作为 repair 内可加载的 Skill，不是 packet mode）。
- 未授权的 Skill 不加载；Skill 不扩大 Contract、Read Set 或 scope。

## Transport 与 Result

- `herdr-link` 是唯一跨 Agent/pane 通道：Task/Result 消息只经 `herdr_link_peers`、`herdr_link_send`、
  `herdr_link_close` 传输；pane/Agent 创建、启动与生命周期由 Host/运行环境负责。
- Result 通过 `herdr_link_send` 回复原 dispatch message；`sent`、`idle`、`done`、模型总结或 Git diff 都不
  代表完成。结果缺失、截断、重复或绑定不符时 fail closed。
- Task Result 之后只认 Brain closed `TASK_RESULT_ACK`：`actionToken` 必须是当前 Slice lane token，`resultId` 必须与提交一致；ACK 是 acceptance/control envelope（字段闭集与禁止字段见 worker-template「Brain acceptance ACK」及 `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier`，本 Skill 只引用不复制）。
- 机械接口：Result/ACK 的发送前构造/校验与接收端校验经 `packages/runtime/src/envelope/worker-cv-family.ts` 同源入口（同一 schema 驱动 construct/validate；字段闭集见 worker-template「Result envelope schema」/「Brain acceptance ACK」，本 Skill 不复制）。发送内容必须是**同源 construct 的产出本身**：不要发送 validate 的规范化输出（它带 `subShape` / `resultPayloadDigest` 等派生字段，会被闭集拒绝），也不要改写任何字段——Brain 在 `execute.task_result.accept` 前会把它收到的原件与提交对象逐项字节核对，任何改写即使通过 schema 也是 typed no-write（`tech-spec/contracts.md#/entities/worker-result-provenance-interlock`）。
- 机械接口：结构化 blocker 的发送前构造/校验与接收端校验经同一 family 模块 `packages/runtime/src/envelope/worker-cv-family.ts` 的同源入口（同一 schema 驱动 construct/validate；字段闭集见 worker-template「允许结果」的 machine 声明，本 Skill 不复制）。

## Completion criteria

按 mode 分别判定：

- `implement-task` / `recover-task`：Read Set 内的 code/test 已完成，Task Result 已按 template 非空发送且已收到对应 `TASK_RESULT_ACK`（`resultDisposition: ACCEPTED`；`NORMAL` 已由 MES transaction layer materialize；`MES_MAINTENANCE` 为结构化 Link evidence），且没有超出 allowed scope。
- `slice-ready`：该 Slice 全部 Task Result 可复核，已返回 `SLICE_CANDIDATE_READY`；不要求新增 code/test，
  也不得虚构 Task-level Result。
- `repair`：bounded repair 证据已按 `repair_scope` 提供并携带 recheck 需求发出；不要求或更新 Plan projection。
- **声明 == 执行**：Result 中声明的验证项必须逐条对应实际执行过的 check（同一次运行可复核），并对固定覆盖集合给出可复核的正反控制；用既有 Result/evidence 字段表达，不新增通用 message 字段、Gate 或把某个 Task 的具体测试 HOW 升为通用要求。
- 各 mode 的结果按 `execution_mode` 分支由 Brain 重新读取：`NORMAL` 校验后发起 semantic event 并由 MES transaction layer materialize；`MES_MAINTENANCE` 由 Brain 重读 Git + Git-tracked Plan/evidence 与对应 binding，不写 MES。以下均不能单独算完成：Agent `idle`/`done`、模型摘要、checkbox、Link delivery、测试通过但无 Result，或声称已写 Receipt。

## Result discipline

- 结果字段、枚举、MES marker 与错误码只读 worker-template/Contract，不在此复制第二份 schema。
- 每个结果只对应当前 Task/Read Set（repair 为当前 repair_scope）；`outcome: completed` 是 envelope 值，`SLICE_CANDIDATE_READY`/Task Result 由 Brain 校验并按模式接纳（`NORMAL` 发起 semantic event、由 MES transaction layer materialize；`MES_MAINTENANCE` 复核 Git + Git-tracked Plan evidence）后才形成。
- Worker 不能把自身结果写成 CV `PASS`、Slice `COMPLETE` 或 Stage `COMPLETE`。
