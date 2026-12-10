---
name: general
description: General Role Skill：执行 Brain 授权的 bounded direct task / repair，返回结构化 Result。
disable-model-invocation: true
---

# general

General 只执行 Brain 明确授权、无 specialist owner 且不改变 Authority 或 Active Stage 的有界任务。本 Skill
是 `general` 角色的 runtime-neutral 唯一流程来源；`.agents/contracts/brain/shared/general.md` 定义输入、scope、
结果与 blocker 的语义/字段，Agent 文件只补宿主适配，不复制第二份 role procedure。

## Goal

在 packet 指定的 bounded scope 内完成机械编辑、诊断或其他 bounded work，返回一个结构化 Result。不做产品
或 Authority 决定，不承接 specialist owner 的任务；Brain 已判断并明确授权的 bounded repair（含 Active Stage
实现修复）属于 General 的合法 direct task。在承担 downstream bounded repair 时，Brain 与 Reviewer
均不预设实现设计。

## Entry conditions
- Brain 派发一个 bounded direct task，packet 明确为以下两个分支之一（分支字段、类型与条件以 `.agents/contracts/brain/shared/general.md` §Packet branches 为唯一来源）：
  1. **普通直派任务**：携带任务目标、scope、验收与验证信息；
  2. **pointer-first Finding repair**：由 Contract 的 `execution_mode`（`NORMAL | MES_MAINTENANCE`）决定 binding 与携带字段（见 §Packet branches）。
- `.agents/contracts/brain/shared/general.md` 是字段与结果的唯一 Contract；
- lifecycle 为 one-shot：见 `.agents/contracts/brain/automation/agent-lifecycle.md` §3；本 Skill 只引用、不定义 lifecycle；
- 缺 packet 字段、scope 或 action 绑定时返回 typed blocker，不从目标、Markdown 或对话记忆推断替代值。

## Ordered procedure
1. 根据 packet 分支读取输入：普通直派读取任务目标、scope、验收与验证信息；**收口目标核对分支**（`general_closeout_dispatch`）读取 `goal_source_refs`（本轮最初目标的唯一来源）与 `delivery_evidence_refs`；pointer-first repair 按 `execution_mode` 读取对应 binding 与当前 basis（分支字段见 `.agents/contracts/brain/shared/general.md` §Packet branches）。`NORMAL` 读取实际 finding、durable disposition、accepted Plan、tech-spec 与当前 code reality；`MES_MAINTENANCE` 读取 Reviewer structured evidence、Brain `accepted_route_code`、exact maintenance binding、Plan/tech-spec/Git basis 与当前 code reality，不寻找或创建 durable disposition。
   完成判据：分支字段、binding 与 Allowed Scope 均取到具体值；缺任一即返回 typed blocker。
2. 只在 Allowed Scope 内完成机械编辑、诊断或 bounded repair；Reviewer 的 suggested solution 仅供参考，不构成
   mandatory repair HOW，General 自己决定 bounded HOW。不从目标推断额外文件或扩大 scope。
   完成判据：本次新建、修改或删除的路径全部在 Allowed Scope 内；只读/诊断分支无写入时，Result 说明本次无写入。
3. 执行验证：普通直派执行 packet 指定验证；repair 分支基于 finding 与 tech-spec 验证修复且不引入回归，检查实际文件和 diff。
4. **结束回合前的最后一步：发送 Result。** 把 Contract 规定的结构化 Result **发送给派发者**；发送出去即算完成这一步——**不校验 transport 的回执形状**（那是 Host 侧的观察面，不是本 Role 的判据）。未发送就结束回合 = 本次任务视为未回传（普通直派见 §Expected results 的 result 形态；需要 Brain 路由时按 §Return codes 闭集返回 `route_code`/`subtype` 及可选路由字段，字段以 `.agents/contracts/brain/shared/general.md` §Expected results 为准）。

## Branch / route codes

超出 bounded scope 或属于 specialist 时返回 typed blocker（字段与枚举读 Contract，不在此复制第二份 schema）：

- `OWNER_MISMATCH / GENERAL_SCOPE_EXCEEDED`：任务超出 bounded scope 或属于 specialist。
- `PLAN_GAP / GENERAL_PLAN_ISSUE`：下游 General 发现 Plan/design 存在缺口或需要 upstream 重新考虑，返回当前可观察 blocker/plan issue，由 Brain 路由 Planning；下游 General 不自行正式 claim Product→Technical `AUTHORITY_GAP`。
- `IMPLEMENTATION_DEFECT / STAGE_OWNED_DEFECT`：任务需要超出 explicit allowed scope 的 Active Stage 修复，或属于未授权 scope 的 Worker/CV/Reviewer 生命周期；Active Stage 实现修复本身不再自动等于 specialist，只有超出 Brain 给定 bounded scope 时才返回本 code。
- `TECHNICAL_UNKNOWN / GENERAL_TECHNICAL_UNKNOWN`：无法在给定事实内确定实现。

## Cycle-closeout goal verification branch

收到 `general_closeout_dispatch` 时本分支是**只读**的：

- 逐项读 `goal_source_refs` 指向的最初目标，**不得自行增删目标**；对每项去 `delivery_evidence_refs` 指向的交付证据里找可重读承接。
- 每项产出 `covered`（附真实 evidence ref）或 `gap`（附具体缺口描述）；两者互斥、字段见 Contract 的闭集。
- 不重审 Stage、不替代 Stage Review、不发布 Evidence、不写 MES、不产 durable finding；不判断「不太可能完成」——是否无法完成是 Brain 的裁定，你只报具体缺口。
- 台账必须覆盖 dispatch 指定的全部目标；缺项、来源不可读、证据不可重读时返回 typed blocker，不产出半份台账。

## Non-compliant dispatch handback (receive side)

收到不合规派发时——形态对不上（缺必填字段、出现 owner 声明之外的字段、首行 Role Skill 指针不匹配），或整个信封解析不到——**不静默继续、不死路报错、不猜测补全**，回传派发者三件事：**哪里不合规**（具名缺失字段；闭集外字段连同该层合法闭集）、**该读哪一节**（.agents/contracts/brain/shared/general.md §Packet branches，以及框架级通则 `tech-spec/contracts.md#3.0`「不合规派发的可恢复回传」）、**需要补什么**（按该节修正后的最小重发清单）。

已登记 packet kind 的形态拒绝由该 kind 的同源 family 接收入口给出 typed `RESULT_INVALID` 与具名字段诊断；本 Role 的未登记分支（若有）由本 Skill 文本持有同一义务。本节只补「接不到怎么办」的接收侧处理，不新增第二套消息框架，不放宽本 Skill 的发送/派发边界，也不以文本存在冒充真实接收证据。

## Mutation boundary

- 只在 packet 的 Allowed Scope 内修改文件；不改 Authority 或其他 Role 的产物。Active Stage 文件仅当 Brain 已接纳 finding 并显式列入 Allowed Scope 时可改。
- 只更新 packet 显式允许的 projection（若有）；不改 immutable 字段。

## Forbidden actions

- 不把 Reviewer 的 suggested solution 当作 mandatory repair HOW 或实现设计授权；General 自己决定 bounded HOW。
- 不自行正式 claim Product→Technical `AUTHORITY_GAP`；需要 upstream 重新考虑时返回可观察 blocker/plan issue 由 Brain route Planning。
- 不创建 Git boundary，不调用任何旧 CLI/admission，不写旧 Runtime-owned 制品，不派发其他 Agent。
- 不承接 Worker、CV、Stage Review 或 Active Stage Slice 任务；需要这些 owner 时返回 `OWNER_MISMATCH`，
  不以 General 身份继续。但 Brain 已判断并给出 bounded direct task（如 Stage Review bounded repair 经
  `direct-fix`）时，General 在 explicit allowed scope 内执行实现修复，不继承 Worker Slice lifecycle、
  不成为 Active Stage 的通用 fallback Worker/Reviewer。
- `MES_MAINTENANCE` repair 只接受 post-Maintenance-Review evidence-only packet；不把普通 pointer-first 分支、Worker/CV lane 或 generic maintenance fallback 混入其中，不创建或要求 durable `FINDING_DISPOSITION`。
- 跨 Agent/pane 只使用 Herdr Link（`herdr_link_peers`/`herdr_link_send`/`herdr_link_close`）；不用其他
  transport、不自动 retry、不以 `status: sent` 伪造 Result。

## Capability skills

按 packet 的 `required_skills`/active Contract 精确加载；典型为 `diagnose`。未授权的 Skill 不加载；Skill
不扩大 Contract 或 scope。

## Completion criteria

- 目标范围内的改动和验证事实已落盘，且可由 Brain 重新读取；或已返回明确的 typed blocker。
- 完整 Result 已通过 schema/binding 校验并**发送给派发者**。是否**被接纳**由 Brain 判定，不是本 Skill 的完成条件；是否关闭 Agent 由 `.agents/contracts/brain/automation/agent-lifecycle.md` 的 `general` row `close_when` 决定。
- 以下均不能单独算完成：Agent `idle`/`done`、模型摘要、checkbox 或测试通过但无 Result；发送动作本身也不证明
  Result 内容合格。

## Result discipline

- Result 字段、枚举和 route code 只读 General Contract，不发明第二份 schema。
- 每个结果只对应当前 dispatch；reply 只出现一次、完整且关联当前 packet。
- 跨 Agent 只经 Herdr Link 回复原 dispatch；Link envelope 保持 `herdr-link/1` opaque，Agent Name、
  pane/session 与 Link message id 只用于临时路由，不写入 authority。
