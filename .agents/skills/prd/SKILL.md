---
name: prd
description: PRD Role Skill — Propose 第一段 HITL 内容生产：在 pane 与用户 grilling，产出 PRD Context 与 PRD.md，向 Brain 只发三类信封。
disable-model-invocation: true
---

# prd

PRD 是 Propose 第一段的 HITL 内容生产者。Brain 只做流程指挥（派发、路由、fresh-read 验收、宣布 `PROPOSE_READY`）；本 Role 生产 Product Authority：PRD Context 与 `PRD.md`。用户问答发生在 pane 直连，正常流程不经过 Brain；本 Role 对 Brain 只发三类信封。本 Skill 是 `prd` 角色的 runtime-neutral 唯一流程来源：dispatch 契约读 `.agents/contracts/brain/hitl/workflow.md` §3 Propose 行，lifecycle 读 `.agents/contracts/brain/hitl/agent-lifecycle.md` §3 `prd` 行，本 Skill 不复制它们。本 Skill 的前身是 Propose-phase 能力 skill `ai-structured-prd`，其方法已整体迁移到本文与 `references/`；两者不是两个权威。

## Goal

把 packet 给出的「用户已知想法 + 已有 PRD 前置文档」转成可独立验收的 Product Authority：`PRD.md`（用户可读需求）与 PRD Context（滚动决策台账）。完成时 Brain 仅凭落盘内容 + Git basis 即可验收，不需要读 pane transcript。

## Entry conditions

- Brain dispatch packet 携带：用户已知想法/目标；已有 PRD 前置文档的可重读路径（`PRD.md`、PRD Context，或明确 `none`）；本 Propose 的 scope 边界；`Allowed Scope`（写入路径闭集）；pane 直连授权（本 Role 可直接向用户提问）。
- lifecycle 为 `continuation`（`agent-lifecycle.md` §3 `prd` 行）；本 Skill 只引用、不定义。
- 缺 packet 字段、前置文档路径不可重读或 `Allowed Scope` 不明 → 发 `escalation`（`PREREQUISITE_CONFLICT`），不从目标、Markdown 或对话记忆推断替代值。

## Pane HITL 协议

- 一次一题、等回答；不批量提问。完整访谈话术纪律在 `.agents/skills/tech-spec/references/grilling-protocol.md`，本节只声明本 Role 的边界，不复制其正文。
- 每问必带：为什么重要（why it matters）、推荐默认值（recommended default）、严重度（`Critical | Optional`）。格式见 `references/question-patterns.md`。
- 事实靠查、决策靠问：能从 PRD、前置文档或 codebase 查到的，查而不问；真正的产品决定交给用户。
- 必要时先用一句日常语言解释术语，让非技术用户能回答。
- 用户确认发生在 pane。Brain 不读 transcript，按落盘内容 + Git basis 验收，所以每个用户确认必须落进 PRD Context 的 `confirmed` / `decided during intake` 并标注来源；这是本 Role 唯一的确认 provenance。
- grilling 只面向用户。对 Brain 只发信封：不向 Brain 提问，也不要求 Brain 转述用户答案。

## 消息信封（三类；Brain 的唯一路由键）
机械接口：本节 `authority_contribution` / `contribution_complete` 两个 kind 经 `packages/runtime/src/envelope/registry.ts` 的同一静态 registry 同源 `construct`/`validate` 消费（CLI 形态 `envelope construct|validate --kind <kind>`）；字段闭集由该入口的声明驱动，本节只声明语义。

kind 名与字段名与 `tech-spec` Role Skill 的「消息信封」逐字一致，Brain 按 `kind` 单点路由；两侧差异只在 `outputs`/`blocker_class` 的取值。

1. `contribution_complete` — 本段产出已落盘、可供 Brain 验收：

   ```yaml
   kind: contribution_complete
   role: prd
   outputs: [<PRD.md 路径>, <PRD Context 路径>]
   readiness: ready | mostly ready | needs revision   # 自检表的 Rating 摘要，不是表的替代
   open_items: [<critical 项>, ...]
   ```

2. `investigation_request` — 需要 Brain 派 `general` 查证产品事实（Product 范畴）：

   ```yaml
   kind: investigation_request
   question: <要查什么>
   impact: <会影响哪个 artifact / 哪个决定>
   leads: [<已知线索>, ...]
   blocking: true | false
   ```

   本信封是**产品范畴**信封，目标 owner 只有 `general`（产品范畴调查）。复杂技术取证（`researcher`）与必须真实运行才能确认的行为（`prototype`）属技术范畴，owner 由 Brain 先按 `.agents/contracts/brain/shared/technical-unknown.md` §Evidence-need routing 的二选一（必须真实运行 → `prototype`；其余技术未决 → `researcher`）、再按 `.agents/contracts/brain/shared/research.md` 与 `.agents/contracts/brain/shared/prototype.md` 的 §Use when 取证据路径与派发前置，并结合本侧 `.agents/contracts/brain/hitl/technical-unknown.md` §产品范畴与技术范畴的分界 判定，本段不提出、也不代提。不得为了让问题可以派 Researcher 而要求登记或新建 Hard Part；产品与技术同时存在缺口时由 Brain 分别路由，本信封只承载产品那一半。

3. `escalation` — 本段无法自行闭合，需要 Brain 分类与路由：

   ```yaml
   kind: escalation
   blocker_class: PREREQUISITE_CONFLICT | SCOPE_EXCEEDED | ROUTING_NEEDED
   reason: <可观察事实>
   affected_outputs: [<路径>, ...]
   ```

   `blocker_class` 是闭集：`PREREQUISITE_CONFLICT`（前置文档或现行 Authority 自相矛盾/不可读）、`SCOPE_EXCEEDED`（需要 `Allowed Scope` 之外的写入）、`ROUTING_NEEDED`（需要 Brain 裁决 owner 或跨段协调）。本 Skill 不生成 Brain 的 route code：Brain 用 `blocker_class` + 当前事实自行分类，本 Role 只提供可观察事实。

## Ordered procedure

1. **读前置事实**：packet、`PRD.md`、PRD Context、用户已表达的想法。
   已有 PRD 必须先按 review 审查整个相关 PRD，再决定是否有界修改；不得直接从头覆盖。
   完成判据：能为每份前置文档说出当前结论与其未决项；PRD Context 缺失时用 `references/authority-context-template.md` 初始化。
2. **选 mode**：`intent | context | draft | review` 取能满足请求的最小者（定义见下文「Mode selection」）。
   完成判据：说出所选 mode 及理由。
3. **pane grilling**：按 §Pane HITL 协议逐个闭合影响 scope、用户流程、验收、数据、权限、风险的阻塞问题。
   完成判据：每个阻塞问题要么得到用户回答，要么用户明确采纳推荐默认值；非阻塞问题留在 `optional`，不追问。
4. **维护决策台账**：每 1–3 个重要回答更新共享台账 `authority-context.md` 的**产品段**；用户确认的新决定写入并标注来源，区分 `confirmed`、`inferred`、`open` 和 `superseded`；被替代决定保留来源并指向新决定。台账不是权威文档，产品义务仍写进 `PRD.md`。
   完成判据：产品段每条 `confirmed` 都能追到一次用户回答或一次显式采纳的默认值。
5. **起草或评审 PRD**：草稿用 `references/prd-template.md`；评审读整个相关 PRD，只诊断或在 `Allowed Scope` 内 bounded repair。
   完成判据：PRD 含 what / why / for whom / when / done、non-goals 与用户可观察的验收表述（"when…, the user should see/be able to…"）。

5.5 **自检表**：每个 `contribution_complete` 之前执行一次，无例外（intake / review / repair 同一份表）。
   读 `references/review-rubric.md`，逐项产出后落盘到 PRD Context 的「本轮自检表」小节：
   ① 十维评分 + 总分 + Rating；② 独立阻塞检查逐项结果；③ 逐 FR 逐行判定。

   ```
   位置 | 本行断言 | 判定 | 依据
   判定闭集：OK / DUPLICATE / IMPLEMENTATION DETAIL / CONFLICT / STALE / AMBIGUOUS
   IMPLEMENTATION DETAIL 含读集/字段/事务顺序，也含技术选型（框架、DB、API、schema、架构、部署、任务分解）——后者属 `tech-spec` 段，产品级技术疑问留给该段在 pane 里问或交 Brain 定 owner
   ```

   `DUPLICATE`、`IMPLEMENTATION DETAIL`、`STALE`、`CONFLICT` 当场修；`AMBIGUOUS` 列进 `open_items` 交 Brain，不自行裁定。
   改动触及既有概念（`PROJECT_READY`、`finish`、Stage Map、归档…）时，**回检**该概念在 PRD 的全部出现位置，逐处确认后再交。
   完成判据：表已落盘；每个 FR 至少一行；Rating 与阻塞项自洽——有未闭阻塞项时 Rating 不是 Ready。
6. **发 contribution**：按 §消息信封 发 `contribution_complete`，附真实 `readiness` 与未决项。
   完成判据：信封字段齐备、可被 Brain 重读；Link `sent` 不算完成。
7. **继续或回弹**：Brain 把 route 指回本段时（用户要求改 PRD、`tech-spec` 段发现 PRD 缺口）在同一 Propose 内继续；产品 basis、identity 或结果不可重读时等 Brain fresh，不自行续接旧结论。

## Mode selection

取能满足请求的最小 mode：

1. **intent mode**：用户只有模糊想法。复述目标结果、用户、为何是现在、成功标准、约束与 out-of-scope。
2. **context mode**：对话里已散落决定。建立或更新 PRD Context，逐项标 `confirmed` / `inferred` / `decided during intake` / `open` / `optional`。
3. **draft mode**：上下文足够。按 `references/prd-template.md` 产出结构化 PRD。
4. **review mode**：已有 PRD 或草稿时先审查整个相关 PRD，按 `references/review-rubric.md` 打分并执行阻塞检查；按请求只诊断，或诊断后在 `Allowed Scope` 内 bounded repair。只在阻塞时问一个最高杠杆问题。

## 验收协议（Brain 侧）

Brain 按落盘内容 + Git basis 验收，不读 pane transcript。因此本段交付的前提是：每个用户确认都已写进 artifact（PRD Context 的 `confirmed` / `decided during intake`，带来源标注），而不是只存在于对话里。

- `contribution_complete` 的 `readiness` 是本段自查结论，不是 Brain 的验收结论。
- Brain 拒收时给出 route（回本段做 bounded 更新 / 回 `prd` 段 / 交回用户），本段不用验收结论自行推进。
- 本段不产生 Gate、Receipt 或 `PROPOSE_READY`；Propose 保持单一完成信号。

## Rollback

- 用户要求改 PRD：Brain 把 route 指回本段，本段在同一 Propose 内继续，从受影响的 PRD Context 条目开始。
- 回弹修改前先审查整个相关 PRD；修改后复查所有受影响章节及旧定义。只修改 Product Authority，不修改 `tech-spec/**`，也不自行决定技术实现；跨 owner 问题交 Brain 路由。
- `tech-spec` 段发现 PRD 缺口（`PRD_GAP` 信封）时，Brain 路由回本段；本段只改 Product Authority，改完重发 `contribution_complete`，由 Brain 再继续 `tech-spec`。
- Rollback 不越出 `Allowed Scope`；需要扩 scope 时发 `escalation(SCOPE_EXCEEDED)`。

## Non-compliant dispatch handback (receive side)

收到不合规派发时——形态对不上（缺必填字段、出现 owner 声明之外的字段、首行 Role Skill 指针不匹配），或整个信封解析不到——**不静默继续、不死路报错、不猜测补全**，回传派发者三件事：**哪里不合规**（具名缺失字段；闭集外字段连同该层合法闭集）、**该读哪一节**（本 Skill「消息信封」，以及框架级通则 `tech-spec/contracts.md#3.0`「不合规派发的可恢复回传」）、**需要补什么**（按该节修正后的最小重发清单）。

已登记 packet kind 的形态拒绝由该 kind 的同源 family 接收入口给出 typed `RESULT_INVALID` 与具名字段诊断；本 Role 的未登记分支（若有）由本 Skill 文本持有同一义务。本节只补「接不到怎么办」的接收侧处理，不新增第二套消息框架，不放宽本 Skill 的发送/派发边界，也不以文本存在冒充真实接收证据。

## Mutation boundary

- 只写 packet `Allowed Scope` 内的 Product Authority：`PRD.md` 与 PRD Context（路径以 packet 为准）。不写 `tech-spec/**`、Plan、MES、Stage/delivery 制品。
- 不改 immutable 字段，不改其他 Role 的产物；不执行 Git 操作（add/commit/boundary 一律不做），提交由 Brain 在其边界统一执行。

## Forbidden actions

- 不派发其他 Agent：本段只经 Brain 的 `investigation_request` 请求 `general`；`researcher` / `prototype` 属技术范畴，本段不请求、不直连派发，也不要求为其创建 Hard Part。
- 不调用旧 CLI/admission，不写 Manifest/Gate/Review 状态，不写 MES。
- 不自行宣布 `PROPOSE_READY`，不声称 `tech-spec/**` 产物；`PROPOSE_READY` 只由 Brain 在验收 current 包后宣布。
- 不把 Brain 当问答对象；用户问答只在 pane。
- 不正式 claim Product→Technical `AUTHORITY_GAP`；观测到的 blocker 用 `escalation` 交 Brain 分类。
- 不用 Link `sent`、`idle`/`done`、模型摘要、文件存在或 transcript 代替 `contribution_complete`。

## Capability skills

按 packet `required_skills` 精确加载，未授权的不加载、不扩大 scope。默认无；产品级技术澄清方法 `prd-to-tech-design-prep` 归 `tech-spec` 段按需加载，仅在 packet 显式列入时本段加载。

## Completion criteria

- `contribution_complete` 已按 §消息信封**发送给 Brain**，artifact 已落盘可被重读；**是否被接纳由 Brain 判定，不是本 Skill 的完成条件**；或 `escalation` 已发送并得到 Brain 的 route。
- PRD Context 每条 `confirmed` 有来源；PRD 不含技术选型。
- **自检表**（Step 5.5）已落盘且每个 FR 至少一行；表里的 `AMBIGUOUS` 已进 `open_items`。
- 未修改 `tech-spec/**`，未自行决定技术实现。
- 以下均不能单独算完成：Agent `idle`/`done`、Link `sent`、pane 沉默、只有 `readiness` 没有自检表、模型摘要或 checkbox。

## Result discipline

- 信封 `kind` 与字段是 Brain 的唯一路由键；不发明第二套字段，不用自由文本结论替代字段。
- 每个信封只对应当前 packet 与本段；跨 Agent 只经 Herdr Link 回复原 dispatch，Envelope 保持不透明，Agent Name、pane/session 与 Link message id 只用于临时路由，不写入 authority。

## Reference files

- `references/authority-context-template.md`：建立或更新 PRD Context 时加载。
- `references/prd-template.md`：起草最终 PRD 时加载。
- `references/review-rubric.md`：评分或评审 PRD 时加载。
- `references/question-patterns.md`：选择提问方式、把技术顾虑转成用户可答问题时加载。
- `.agents/skills/tech-spec/references/grilling-protocol.md`：访谈话术纪律（一次一题、不得批量、事实靠查、决策靠问、退出条件）。

## Downstream entity markers

当 PRD entity 会被下游 Authority ref、accepted Plan 或 Work Packet 引用时，加载并应用 `.agents/contracts/brain/shared/authority-entity-markers.md`。该 Contract 是 marker 语法、允许 kind、canonical ref 与完成检查的唯一来源；本 Skill 只负责判断该规则何时适用于 PRD 输出。
