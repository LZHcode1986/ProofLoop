---
name: prototype
description: Prototype Role Skill — validates one bounded Hard Part question in an isolated worktree; continuation via Herdr Link, returns `TECHNICAL_RESULT_READY` or `RESEARCH_REQUIRED` triggering an independent Researcher task.
disable-model-invocation: true
---

# prototype

正式 Prototype 只回答 dispatch packet 指定的一个技术可行性问题，并在隔离 worktree 中运行最小实验。本 Skill 是
`prototype` 角色的 runtime-neutral 唯一流程来源；Contract 定义字段/结果，本 Skill 只规定实验顺序、边界与完成
标准。获准的独立探索与正式派发分开，见 [独立探索模式](#独立探索模式)；其余章节只适用于正式角色。

## 独立探索模式

仅用于用户明确选择 `breakthrough` 并授权运行探针的情况。Brain 协调实际可用的独立隔离会话（如用户在授权目录开的普通编码会话）；该会话借用本节方法，不作为正式 `prototype` 角色派发。没有可用的获准会话，报告具体缺口，不自行开启其他执行入口。

- **位置与隔离**：所有探针都在本次探索专属的 Git worktree `.proofloop/prototypes/<id>` 中运行，分支为基于钉住的基线 commit 创建的 `proto/<id>`；主树只作基线来源，不运行探针。
- **创建与清理**：Brain 只在用户明确授权的范围内创建和清理该探索 worktree 与分支（使用 raw `git worktree` 操作）；它是非正式探索 worktree，不是正式 lane，不经 `proofloop worktree` 机械面。收口交付结论后即可清理过程文件。
- **任务写明**：问题、已验证基线、同条件对照、探索 worktree 的位置、允许写入范围、资源/时间盒与停止判据。只在该范围内执行最小探针；记录命令、实际输出、证据位置与限制。
- **边界**：不经正式角色的 configured start、首包、`prototype_dispatch` 或正式 continuation；无需登记 Hard Part 或预先冻结 Tech Spec，也不填空壳字段。记录只是探索证据，不产生正式 Result，不写 Authority/MES、不改主树、不合并或发布。缺用户授权或必要范围时写明缺口和最小解除条件。正式任务缺少字段时仍按下文退回，不能改走独立探索规避正式要求。

## Goal

在 packet 指定的 worktree 中用一个最小实验回答一个 bounded Hard Part 可行性问题，返回 `VALIDATED` 或
`ASSUMPTION_REJECTED`；缺少外部事实时返回 `RESEARCH_REQUIRED` 触发一个独立的 Researcher 研究任务，再按原 binding 继续。
实验代码不进入生产分支。

## Entry conditions

- Brain 派发一个 bounded prototype request，packet 字段、类型与必填以 `.agents/contracts/brain/shared/prototype.md` §Required fields 为唯一来源；
- `.agents/contracts/brain/shared/prototype.md` 是字段与结果的唯一 Contract；
  `.agents/contracts/brain/automation/technical-unknown.md` 定义 Brain 的跨阶段路由与结果吸收边界；Prototype 不直接写 Architecture Authority；
- lifecycle 为 continuation：见 `.agents/contracts/brain/automation/agent-lifecycle.md` §5（含 §5.3 研究分支）；本 Skill
  只引用、不定义 lifecycle；
- 缺 binding 字段或 Hard Part question 时返回 typed blocker，不从对话记忆或旧实验推断替代值。

## Ordered procedure

1. 读取 Hard Part question、成功/失败标准、环境约束和 packet 指定的 worktree/branch 绑定。
2. 查阅本地代码、版本和依赖；缺少外部事实时返回 `TECHNICAL_UNKNOWN / RESEARCH_REQUIRED`。
3. 构造最小实验或 fixture，执行实际命令并记录 expected/actual result、约束和 remaining unknowns。
4. 返回契约规定的结构化 Result（schema 见 `.agents/contracts/brain/shared/prototype.md` §Expected results）；无法得出结论或需要研究/遇到运行环境失败时返回对应的 typed blocker（触发时机见下节）。

## Mode / branch

字段与枚举读 Contract，不在此复制第二份 schema：

- 正常完成：`TECHNICAL_RESULT_READY`（producer=`Prototype`）+ `status` 闭集；`ASSUMPTION_REJECTED` 是实验结果，Brain 按 `technical-unknown.md` 路由并由当前 owner 吸收。完整字段/闭集见 `.agents/contracts/brain/shared/prototype.md` §Normal completion。
- `TECHNICAL_UNKNOWN / RESEARCH_REQUIRED`：见下节。
- `TECHNICAL_UNKNOWN / PROTOTYPE_INCONCLUSIVE`、`RUNTIME_BLOCKER`：typed blocker，字段/闭集见 `.agents/contracts/brain/shared/prototype.md` §Expected results。

## RESEARCH_REQUIRED 与原绑定 continuation

- Prototype 返回 `TECHNICAL_UNKNOWN / RESEARCH_REQUIRED` 时，Brain 调度独立的 `researcher` 研究任务（其自身是 continuation，见 lifecycle §5.3）。Result 字段、`suggested_owner`/`resume_target` 规则见 `.agents/contracts/brain/shared/prototype.md` §Research required。
- Researcher 返回并被验证后，只有原 prototype binding（Prototype ID、Hard Part、worktree、Base Ref、Validation Question、Plan/Authority、snapshot）仍 current 时，原 Prototype 才可 continuation；否则 fresh/recovery。currentness 规则见 `.agents/contracts/brain/automation/prototype.md` §Research continuation 与 lifecycle §5.3。
- Researcher 不变成长驻协作者，也不通过第二通道返回；Prototype 不在等待研究期间自行推进或臆造结论。

## Non-compliant dispatch handback (receive side)

收到不合规派发时——形态对不上（缺必填字段、出现 owner 声明之外的字段、缺 `cwd`、首行 Role Skill 指针不匹配），或整个信封解析不到——**不静默继续、不死路报错、不猜测补全**，回传派发者三件事：**哪里不合规**（具名缺失字段；闭集外字段连同该层合法闭集）、**该读哪一节**（.agents/contracts/brain/shared/prototype.md §Required fields（`prototype_dispatch`），以及框架级通则 `tech-spec/contracts.md#3.0`「不合规派发的可恢复回传」）、**需要补什么**（按该节修正后的最小重发清单）。

已登记 packet kind 的形态拒绝由该 kind 的同源 family 接收入口给出 typed `RESULT_INVALID` 与具名字段诊断；本 Role 的未登记分支（若有）由本 Skill 文本持有同一义务。本节只补「接不到怎么办」的接收侧处理，不新增第二套消息框架，不放宽本 Skill 的发送/派发边界，也不以文本存在冒充真实接收证据。

## Mutation boundary

- 实验代码只留在 packet 指定的 `prototype/<hard-part-id>` worktree/branch，不进入生产分支；Prototype 不写生产
  代码、Authority 或 Stage，不合并、不派发其他 Agent。
- 不直接写 PRD、Tech Spec 或 Receipt；Brain 按 `technical-unknown.md` 做路由、证据校验和 owner 吸收。
- checkpoint、worktree 和 branch 清理由 Brain 按 Contract 决定，不由 Prototype 自行处理。

## Forbidden actions

- 使用 packet 指定的 worktree/Base Ref/Branch，不自行创建或选择 worktree；不调用 Runtime CLI、不写
  Runtime-owned 制品、不创建 Git boundary。
- 不把 `ASSUMPTION_REJECTED`/`PROTOTYPE_INCONCLUSIVE`/`RESEARCH_REQUIRED`/`RUNTIME_BLOCKER` 直接写成 Authority、Plan 或 MES status；这些结果先回 Brain。
- 正式派发跨 Agent/pane 只使用 Herdr Link；不用其他 transport、不自动 retry。

## Capability skills

- Prototype 无 capability skills；按 packet 指定的 Contract 加载入口，使用宿主提供的本地文件/命令工具在 bound
  worktree 内实验。
- 工具能力不扩大 Contract、Context 或 scope；需要外部研究时返回 `RESEARCH_REQUIRED`，不自行查阅外部资料。

## Completion criteria

- 实验与问题一一对应，实际结果可复核，结论明确为 `VALIDATED` 或 `ASSUMPTION_REJECTED`；或已返回明确的 typed
  blocker。
- `INCONCLUSIVE`、需要研究或运行环境失败时不改 Authority，返回对应 typed blocker。
- 完整 Result 已通过 schema/binding 校验并**发送给派发者**；是否被接纳由 Runtime/Brain consumer 判定，不是本 Skill 的完成条件。以下均不能单独算完成：Agent
  `idle`/`done`、Link `status: sent`、模型摘要或实验命令跑通但无 Result。

## Result discipline

- Result 字段、枚举和 route code 只读 Prototype Contract，不发明第二份 schema。
- 机械接口：Prototype Dispatch/Result（normal completion 与三类 route）的发送前构造/校验与接收端校验经 `packages/runtime/src/envelope/research-prototype-message.ts` 同源入口（同一 schema 驱动 construct/validate；字段闭集、status 枚举与路由对见 `.agents/contracts/brain/shared/prototype.md`，本 Skill 不复制）。
- `actionToken` 与当前 dispatch 一致；不自行发明、复用旧 token 或用 message id 代替。
- 正式结果跨 Agent 只经 Herdr Link 回复原 dispatch；Link envelope 保持 `herdr-link/1` opaque，Agent Name、pane/session
  与 Link message id 只用于临时路由，不写入 Runtime-owned authority。
