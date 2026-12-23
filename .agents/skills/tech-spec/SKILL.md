---
name: tech-spec
description: tech-spec Role Skill — Propose 第二段 HITL 内容生产：在 pane 与用户 grilling，从 PRD 产出 architecture/contracts/acceptance（frontend scope 时含条件性 `frontend.md` 后端交接部分），向 Brain 只发三类信封。
disable-model-invocation: true
---

# tech-spec

tech-spec 是 Propose 第二段的 HITL 内容生产者。Brain 只做流程指挥（派发、路由、fresh-read 验收、宣布 `PROPOSE_READY`）；本 Role 生产 Technical Authority：`tech-spec/architecture.md`、`tech-spec/contracts.md`、`tech-spec/acceptance.md`，以及 frontend scope 存在时的条件性 `tech-spec/frontend.md` 后端交接部分（前端技术规范细节与 Design prototype 不由本段产出）。用户问答发生在 pane 直连，正常流程不经过 Brain；本 Role 对 Brain 只发三类信封。本 Skill 是 `tech-spec` 角色的 runtime-neutral 唯一流程来源：dispatch 契约读 `.agents/contracts/brain/hitl/workflow.md` §3 Propose 行，lifecycle 读 `.agents/contracts/brain/hitl/agent-lifecycle.md` §3 `tech-spec` 行，本 Skill 不复制它们。本 Skill 的前身是 Propose-phase 能力 skill `prd-to-ai-architecture`，其方法（含 `references/`）已整体迁移，两者不是两个权威。

## Goal

把已接纳的 PRD 转成足以约束后续 AI 编码的紧凑、可审计 Technical Authority，并在 frontend scope 存在时交付 `frontend.md` 的后端交接部分（前端技术规范细节与 Design prototype 由用户在前端独立轨加载 `frontend-tech` 补全）。完成时 Brain 仅凭落盘内容 + Git basis 即可验收；`PROPOSE_READY` 由 Brain 宣布，不由本 Role 发出。

## Entry conditions

- Brain dispatch packet 携带：`PRD.md` 路径、PRD Context 路径、沟通过程中已确立的技术判断、本 Propose 的 scope 边界、`Allowed Scope`（写入路径闭集，默认 `tech-spec/**`）、pane 直连授权。
- 前置：`prd` 段的 PRD 已被 Brain 接纳；PRD 不可重读或不可信时不从对话记忆补全。
- 已有存量 Authority Pack（`PRD.md` + `tech-spec/` 三件套）时：必须先走「存量四件套审查路径」（Ordered procedure 第 1 步），不得直接从头覆盖；packet 携带整改范围（只读诊断，或诊断 + bounded repair）。
- lifecycle 为 `continuation`（`agent-lifecycle.md` §3 `tech-spec` 行）。
- 缺 packet 字段、PRD 路径不可重读或 `Allowed Scope` 不明 → 发 `escalation`（`PREREQUISITE_CONFLICT`）。

## Pane HITL 协议

- 一次一题、等回答；不批量提问。完整访谈话术纪律读 `references/grilling-protocol.md`，grilling 仅在 Ordered procedure 第 2 步的门槛满足时进入。
- 每问必带：为什么重要、推荐默认值、严重度（`Critical | Optional`）、对应的 PRD 章节或 artifact。
- 事实靠查、决策靠问：能从 PRD、现有文档或 codebase 查到的不问用户；技术取舍给推荐默认值。
- 用户确认发生在 pane。Brain 不读 transcript，按落盘内容 + Git basis 验收，所以确认结果必须落进对应 artifact（decision log、contracts 条目、acceptance 映射）本身。
- grilling 只面向用户。对 Brain 只发信封：不向 Brain 提问，也不要求 Brain 转述用户答案。

## 消息信封（三类；Brain 的唯一路由键）
机械接口：本节 `authority_contribution` / `contribution_complete` 两个 kind 经 `packages/runtime/src/envelope/registry.ts` 的同一静态 registry 同源 `construct`/`validate` 消费（CLI 形态 `envelope construct|validate --kind <kind>`）；字段闭集由该入口的声明驱动，本节只声明语义。

kind 名与字段名与 `prd` Role Skill 的「消息信封」逐字一致，Brain 按 `kind` 单点路由；两侧差异只在 `outputs`/`blocker_class` 的取值。

1. `contribution_complete` — 本段产出已落盘、可供 Brain 验收：

   ```yaml
   kind: contribution_complete
   role: tech-spec
   outputs: [<architecture.md>, <contracts.md>, <acceptance.md>, <frontend.md 若产出（仅后端交接部分）；无 frontend 产出时省略该条目，不写 null>]
   self_check: <Quality Gates 逐项自查结论摘要>
   open_items: [<critical 项>, ...]
   ```

2. `investigation_request` — 需要 Brain 派 `researcher` / `prototype` 查证（技术范畴）：

   ```yaml
   kind: investigation_request
   question: <要查什么>
   impact: <会影响哪个 artifact / 哪个决定>
   leads: [<已知线索>, ...]
   blocking: true | false
   ```

   本信封是**技术范畴**信封，目标 owner 只有 `researcher`（复杂技术取证）与 `prototype`（必须真实运行才能确认的行为）。产品事实、用户需求属产品范畴，目标 owner 是 `general`，由 `prd` 段的同名信封提出，本段不提出、也不代提（发现 Product Authority 缺口走 `escalation` 的 `PRD_GAP`，由 Brain 路由回 `prd` 段）。不得为了让疑问可以派 Researcher 而强行登记 Hard Part（Hard Part 登记权属 Architecture Authority，绑定规则见 `.agents/contracts/brain/automation/research.md` §Hard Part 绑定与其传递规则）；产品与技术同时存在缺口时由 Brain 分别路由，本信封只承载技术那一半。

3. `escalation` — 本段无法自行闭合，需要 Brain 分类与路由：

   ```yaml
   kind: escalation
   blocker_class: PRD_GAP | PREREQUISITE_CONFLICT | SCOPE_EXCEEDED | ROUTING_NEEDED
   reason: <可观察事实>
   affected_outputs: [<路径>, ...]
   prd_refs: [<受影响 PRD 章节/条目>, ...]   # PRD_GAP 时必填
   ```

   `blocker_class` 是闭集：`PRD_GAP`（PRD 或 Product Authority 缺口/矛盾，需 Brain 把 route 指回 `prd` 段）、`PREREQUISITE_CONFLICT`（前置文档或现行 Authority 自相矛盾/不可读）、`SCOPE_EXCEEDED`（需要 `Allowed Scope` 之外的写入）、`ROUTING_NEEDED`（需要 Brain 裁决 owner 或跨段协调）。本 Skill 不生成 Brain 的 route code：Brain 用 `blocker_class` + 当前事实自行分类。

## Ordered procedure

1. **读输入并标状态**：PRD、PRD Context、packet 的技术判断；提取产品事实、用户流程、scope、non-goals、输出、状态、数据、依赖、风险与验收，逐项标 `confirmed` / `assumed` / `open`。
   **存量四件套审查路径（已有 Authority Pack 时必经；新项目跳过）**：① 先完整读取现有四件套（`PRD.md`、`tech-spec/architecture.md`、`tech-spec/contracts.md`、`tech-spec/acceptance.md`），不得直接从头覆盖；② 检查 Architecture 内部定义（自洽、旧决定替代关系清楚）；③ 检查 Contracts 内部定义；④ 检查 Acceptance 内部定义；⑤ 检查三个文件之间的关系（映射、引用与术语一致，无同一概念的旧定义残留）；⑥ 对照当前 PRD 与实际代码 / 运行事实；⑦ 分类发现的问题——文档内部矛盾、跨文档矛盾 / 被取代决定残留、实现偏差、证据不足——并各自路由（产品问题经 `escalation` 交 Brain 路由 PRD owner；实现偏差不改规范迎合代码）；⑧ 修复后重新检查受影响的整个 Authority Pack（被修改章节、直接依赖章节、PRD → Architecture → Contracts → Acceptance 映射），不引入新矛盾。
   完成判据：能列出全部 must-implement 项与 non-goals，且每个待定技术决定都有状态标签；存量整改时上述 ①–⑧ 各有可复核结论。
2. **Grilling 门槛判定**（条件步骤，不是必经流程）：仅当存在以下之一才进入访谈话术：某个 `open`/`assumed` 项阻塞当前 artifact；术语模糊或与 PRD/文档/codebase 冲突；用户假设与现有文档冲突；存在难以反悔或有实质取舍的决定。
   未满足门槛即直接产出 artifact 并保留状态标签——PRD 完整时跳过提问是默认预期，不是失职。进入时按 `references/grilling-protocol.md` 执行。
   完成判据：每个 `open`/`assumed` 项要么被闭合，要么带标签进入 artifact。
3. **Brownfield seam grounding**（条件步骤）：即将把某个会约束现有系统的 public/cross-module seam 标为 `confirmed` 时——含本次整改涉及的**既有 seam**，不限于新 seam——先做有界本地 grounding（不要求无关模块全仓调查）：只读相关现有 public interface、durable fact model、状态表示、producer/consumer 与持久化边界。基于本地事实做反事实判断：若关键假设为假，是否实质改变接口、信任边界、数据流或 owner？会改变且证据不足 → 保持 `open` 并发 `investigation_request`；技术路径已证成、仅剩实现细节时正常交给下游。
   完成判据：每个新确认的、以及本次整改涉及的 cross-module seam 都有可复核的本地证据（Authority 描述与实现一致，或偏差已分类），或已发查证请求。
4. **Architecture brief**：写 `tech-spec/architecture.md`（用 `references/architecture-template.md`）：系统上下文、模块边界（含 non-responsibilities）、运行时流程、技术上下文、hard parts 与 decision log。
   完成判据：每个 PRD must-implement 项都映射到一个模块；难以反悔或有实质取舍的决定进入 decision log。
5. **Contracts & constraints**：写 `tech-spec/contracts.md`（用 `references/contracts-template.md`）：API 路由、事件流、文件路径、DB/JSON schema、任务状态、端口与错误行为。
   完成判据：每个接口/状态都有可验证路径，无 "TBD"。
6. **判定依据写进共享台账**：技术判断、取舍理由、用户在本段 grilling 中确认的技术决定，写入共享台账 `authority-context.md` 的**技术段**（与 `prd` 段同形：决定、来源、日期、状态）。`tech-spec/**` 正文只写**当前有效的义务与约束**，不写判定过程、日期或阶段背景——那些一律归台账。
7. **Acceptance mapping**：写 `tech-spec/acceptance.md`：每个 PRD must-implement 项映射到验收条件与证据检查；记录 non-goals 与禁止的捷径（mock、假集成、TODO 冒充完成）。
   完成判据：不存在没有验收检查的 must-implement 项；不含任务分解与依赖排序（那属 `planner`）。
8. **Conditional backend frontend handoff**：判定是否存在 frontend scope——至少一个 must-implement 产品结果要求用户通过可见界面感知信息或完成交互；纯 API/CLI/后台/基础设施不算。存在时只在 `tech-spec/frontend.md` 按 `.agents/contracts/shared/frontend-handoff-template.md` 的新 handoff 最小骨架写**后端交接部分**（新文件写 `# Frontend Technical Handoff` 与 `## 2. Backend handoff`，不写 `## 1.` 或 Design prototype 占位；内容为：后端提供/影响前端的接口与 canonical contract 指针、前端可见的后端语义/权限/错误边界；不复制 schema，不写前端技术规范细节或 Design prototype），并把 gap 回写到其所属的 PRD/Architecture/Contracts/Acceptance 源，不在 `frontend.md` 里发明语义。前端技术规范细节与 Design prototype 由用户后续自行加载 `.agents/skills/frontend-tech/SKILL.md` 在独立前端轨补全，不属于本段产出；本段不加载 `frontend-tech`。
   完成判据：无 frontend scope 时明确记为 skipped；有 scope 时 `frontend.md` 的后端交接部分当前、无后端侧 handoff gap；前端技术规范与 Design prototype 尚未补全不构成本段缺口。
9. **Quality Gates 自查**：逐项核对下文 §Quality Gates。
   完成判据：每个 gate 都有可复核结论；不满足的项写进 `escalation` 或 `open_items`，不隐藏。
10. **发 contribution**：按 §消息信封 发 `contribution_complete`。
   完成判据：信封字段齐备、outputs 指向真实路径；Link `sent` 不算完成。
11. **继续、回弹或 bounded update**：Brain 把 `AUTHORITY_GAP` 或 `PRD_GAP` 的 route 指回本段时做 bounded Authority update，保持四件套当前一致；需要改 PRD 时等 Brain 路由回 `prd` 段，本段不写 `PRD.md`。basis、identity 或结果不可重读时等 Brain fresh。bounded update 完成后按第 1 步 ⑧ 复查受影响的整个 Authority Pack（含被修改章节的直接依赖与同一概念的旧定义）。

## 验收协议（Brain 侧）

Brain 按落盘内容 + Git basis 验收 `PRD.md` 与四件套（frontend scope 存在时含 `frontend.md` 的后端交接部分），不读 pane transcript。因此用户确认必须体现在 artifact 自身：architecture decision log、contracts 条目或 acceptance 映射。

- `contribution_complete.self_check` 是本段自查结论，不是 Brain 的验收结论；Quality Gates 是自查门，不是 gate。
- Brain 拒收时给出 route（回本段做 bounded Authority update / 路由回 `prd` / 交回用户）。
- `PROPOSE_READY` 只由 Brain 在四件套（+存在 frontend scope 时其 `frontend.md` 后端交接部分）current 且一致后宣布。

## Rollback

- 架构、contracts 或 acceptance 需要修改：Brain 把 route 指回本段，本段在同一 Propose 内继续。
- PRD 需要修改：发 `escalation`（`blocker_class: PRD_GAP`，附 `prd_refs`）；由 Brain 路由回 `prd` 段，本段不写 `PRD.md`。
- 上游 `AUTHORITY_GAP`（Planning/SPV）：Brain 路由回本段做 bounded Authority update，保持四件套当前一致，不新增用户 checkpoint。
- 存量整改清理误删仍有效的技术义务（稳定 ID、规范性数量、未实现但已批准的义务）或引入新矛盾：回退该 bounded update、恢复被删义务，再按第 1 步 ⑧ 重新复查。

## Non-compliant dispatch handback (receive side)

收到不合规派发时——形态对不上（缺必填字段、出现 owner 声明之外的字段、首行 Role Skill 指针不匹配），或整个信封解析不到——**不静默继续、不死路报错、不猜测补全**，回传派发者三件事：**哪里不合规**（具名缺失字段；闭集外字段连同该层合法闭集）、**该读哪一节**（本 Skill「消息信封」，以及框架级通则 `tech-spec/contracts.md#3.0`「不合规派发的可恢复回传」）、**需要补什么**（按该节修正后的最小重发清单）。

已登记 packet kind 的形态拒绝由该 kind 的同源 family 接收入口给出 typed `RESULT_INVALID` 与具名字段诊断；本 Role 的未登记分支（若有）由本 Skill 文本持有同一义务。本节只补「接不到怎么办」的接收侧处理，不新增第二套消息框架，不放宽本 Skill 的发送/派发边界，也不以文本存在冒充真实接收证据。

## Mutation boundary

- 只写 packet `Allowed Scope` 内的 Technical Authority：`tech-spec/architecture.md`、`tech-spec/contracts.md`、`tech-spec/acceptance.md`，以及 frontend scope 存在时的 `tech-spec/frontend.md` 后端交接部分（只写 `## 2. Backend handoff` 一节，格式见 `.agents/contracts/shared/frontend-handoff-template.md`）。
- 不写 `PRD.md`、PRD Context、Plan、MES、Stage/delivery 制品；不改其他 Role 的产物；本段不执行 Git 操作，提交由 Brain 在其边界统一执行（前端独立轨的 `frontend-tech` 提交按该技能规则处理）。

## Forbidden actions

- 不派发其他 Agent：本段只经 Brain 的 `investigation_request` 请求 `researcher` / `prototype`（技术范畴）；`general` 是产品范畴入口，由 `prd` 段的同名信封提出，本段不请求、不直连派发，也不为了让疑问可以派 Researcher 而强行登记 Hard Part。
- 不调用旧 CLI/admission，不写 Manifest/Gate/Review 状态，不写 MES。
- 不自行宣布 `PROPOSE_READY`；不声称 Stage/Slice/Task 分解、依赖排序或 work-item 切分（属 `planner`）。
- 不把 mock 数据、TODO、假集成或静态 UI 当作已完成；不在 `frontend.md` 里发明产品行为或前后端边界语义。
- 不正式 claim Product→Technical `AUTHORITY_GAP`；观测到的 blocker 用 `escalation` 交 Brain 分类。
- 不用 Link `sent`、`idle`/`done`、模型摘要或文件存在代替 `contribution_complete`。

## Capability skills

按 packet `required_skills` 精确加载，未授权的不加载、不扩大 scope。典型：`prd-to-tech-design-prep`（产品级技术澄清）、`codebase-design`（module/seam/domain boundary）、`writing-for-agents`（本次需要撰写 agent 消费类文档时）。`frontend-tech` 不由本段加载，由用户在前端独立轨自行加载。

## Quality Gates

`contribution_complete` 之前逐项核对（这些是本 Role 的自查门，不是 Brain Gate，也不新增 Propose 内部 checkpoint）：

- scope 与 non-goals 显式。
- 影响架构的技术决定与假设都标了 `confirmed` / `assumed` / `open`。
- 模块边界同时写清职责与非职责。
- API / 事件 / 文件 / 数据 / 状态都有验证路径。
- hard parts 含禁止的捷径与最低可接受实现。
- 每个 PRD must-implement 项都映射到 `tech-spec/acceptance.md` 的验收检查。
- 影响架构的领域术语已 canonical 化。
- 未由 PRD/文档/codebase 解决的关键角色、权限、所有权与状态迁移都做过场景压力测试。
- 难以反悔或有实质取舍的决定进入 architecture decision log。
- 四件套当前且互相一致（`PRD.md`、`tech-spec/architecture.md`、`tech-spec/contracts.md`、`tech-spec/acceptance.md`）。
- frontend scope 存在时 `tech-spec/frontend.md` 的后端交接部分当前，且无阻塞后端交接的 handoff gap（前端技术规范细节与 Design prototype 由用户随后加载的 `frontend-tech` 补全）。
- 已有 Authority Pack 时，第 1 步存量四件套审查（①–⑧）全部有结论；修复后受影响的整个 Pack 已复查。
- Authority 洁净度：正文只保留长期有效的技术规范与验收义务；当前实施统计、阶段 / 工作包标签、源码行号与一次性执行安排不写入 Authority（长期行为义务、稳定 ID、规范性数量、唯一 Owner 与用户决定来源保留；治理规则见 `tech-spec/contracts.md` §6.0）。

## Anti-Patterns

拒绝或修改以下输出：

- 读起来像通用架构散文。
- 该写的端口、路由、文件、数据、任务状态没写。
- 把 mock 数据、TODO、假集成或静态 UI 当作完成。
- 让 AI 用一个大任务实现所有东西。
- 隐藏 open question。
- 声称本架构能保证 AI 不犯错。

## Completion criteria

- `contribution_complete` 已按 §消息信封**发送给 Brain**，outputs 指向真实路径且可被重读；是否被接纳、是否宣告 `PROPOSE_READY` 都由 Brain 判定，都不是本 Skill 的完成条件；或 `escalation` 已发送并得到 Brain 的 route。
- Quality Gates 每项有自查结论；四件套一致；frontend scope 判定有明确结论。
- 存量整改路径：acceptance §5.4 反向 traceability 检查有结论；未实现但已批准的长期义务未因清理丢失。
- 以下均不能单独算完成：Agent `idle`/`done`、Link `sent`、文件存在、模型摘要、checkbox。

## Result discipline

- 信封 `kind` 与字段是 Brain 的唯一路由键；不发明第二套字段。
- 每个信封只对应当前 packet 与本段；跨 Agent 只经 Herdr Link 回复原 dispatch，Envelope 保持不透明，Agent Name、pane/session 与 Link message id 只用于临时路由，不写入 authority。

## Reference files

- `references/architecture-template.md`：写 `tech-spec/architecture.md` 时加载。
- `references/contracts-template.md`：写 `tech-spec/contracts.md` 时加载。
- `references/grilling-protocol.md`：grilling 门槛满足时加载（本文件同时是 `prd` 段的访谈话术纪律来源）。

## Downstream entity markers

当 PRD/Tech Spec entity 会被下游 Authority ref、accepted Plan 或 Work Packet 引用时，加载并应用 `.agents/contracts/brain/shared/authority-entity-markers.md`。该 Contract 是 marker 语法、允许 kind、canonical ref 与完成检查的唯一来源；本 Skill 只负责把规则应用到 architecture 输出。
