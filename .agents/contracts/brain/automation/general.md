# Brain General Direct Task Dispatch Contract

This contract is self-contained.

Dispatch a bounded, non-authority task to General.

## 机械接口与 Result 返回

机械接口：两分支 Dispatch packet 与 Result / typed blocker 的发送前构造/校验与接收端校验经 `packages/runtime/src/envelope/general-message.ts` 同源入口（同一 schema 驱动 construct/validate，发送内容=通过校验的那一份）；**线上载体 = 该入口的输出本身**（`proofloop envelope construct --kind general_ordinary_direct` 的单行 JSON 对象），散文附录另起、与 envelope 分离——手写散文包不是合法 carrier，结果也会退化成散文而非 `general_result`；字段闭集与本小节的 machine-consumed 形式见 §Machine-parsable closed sets，本文件不复制 Runtime 实现。

- 普通直派分支正常返回 `Edit complete`（或按任务语义返回 `Edit blocked`），并说明已完成/受阻事实。
- repair 分支或越界/缺口场景按 `.agents/contracts/brain/shared/general.md` §Return codes 闭集返回 typed blocker。

## Use when

A bounded local task that does not require specialist ownership and does not affect authority documents. Also serves as the bounded repair owner when explicitly routed by Brain for Active Stage implementation/composition defects.

用于无 specialist owner 且不改动 Authority 的有界局部任务（如机械编辑、诊断）：

用于 Brain 已判断并明确授权的 bounded repair（如 Active Stage 实现/组成缺陷修复，经 `direct-fix`）。该分支由 `execution_mode` 区分普通与 maintenance Review repair：

本分支为无 lane 的 one-shot direct dispatch，字段闭集不含 `actionToken`；Result 绑定以当前 Link reply 与 dispatch message 关联为准，绑定/校验规则唯一来源为 `.agents/contracts/brain/automation/agent-lifecycle.md` §4。

两个分支的字段 schema 与闭集见 `.agents/contracts/brain/shared/general.md` §Packet branches and required fields。

## Specialist research boundary

General 承担明确、有界、无需 specialist 的直接任务。需要独立技术调查的问题不属于 General 的 scope，即使它可以只读地读几个文件：跨模块实现分析、外部文档/外部实现对照、需要独立证据链的技术结论。

这类问题返回已定义的 `TECHNICAL_UNKNOWN / GENERAL_TECHNICAL_UNKNOWN`（见 `.agents/contracts/brain/shared/general.md` §Return codes），由 Brain 先按 `.agents/contracts/brain/shared/technical-unknown.md` §Evidence-need routing 二选一、再按 `.agents/contracts/brain/shared/research.md` §Use when 的 Hard Part 绑定前置判据决定去向（按条件绑定）：存在对应 Hard Part 的取证必须绑定该 Hard Part 并派 Researcher（local / external / combined）或 Prototype，不得派 general；没有对应 Hard Part 的用户指定研究任务照常派 Researcher（不绑定，Result 不带 `hard_part_id`）；无对应 Hard Part 且不属于用户指定研究的疑问交回对应阶段或 Authority owner，Brain 不因本 blocker 创建 Hard Part。General 不自行为研究任务扩范围，也不把局部读取的结论升级为技术结论。

## Repair packet 与收口核对（正文只在 A 侧；字段 schema 见 `.agents/contracts/brain/shared/general.md`）

Pointer-first repair packet 不要求 Brain 提供 Objective、Acceptance Criteria 或 Verification Method；Brain 不构造 synthetic technical repair design 或替代事实。General 按 mode 读取实际 Finding/Review evidence 与 current basis，自主决定 bounded HOW，并在 explicit Allowed Scope 内完成修复。

### Cycle-closeout goal verification 的接纳纪律

台账完整性不由形状证明：General 必须与 dispatch 指定的 `goal_source_refs` 逐项核对，**不得凭空生成目标或引用**；缺失、冲突、不可重读或不完整时拒绝接纳并回 Brain。该分支沿用 one-shot Link reply/dispatch 关联与 Git basis 匹配，不引入 lane token、也不要求独立来源见证。


用于全部计划内 Stage 正式接纳后、`PROJECT_READY` 宣告前的**只读逐项核对**（owner：`tech-spec/contracts.md#/entities/cycle-closing-goal-verification-contract`）。该分支只核对，不重审 Stage、不替代 Stage Review、不做项目级 Gate。


本小节只定义格式与闭集；各 code 的触发条件由上文「Bounded repair rules」及 `.agents/skills/general/SKILL.md` 的触发时机持有，不在此重复第二份语义。

## Bounded repair rules

When dispatched for pointer-first finding repair:
- Dispatch packet is pointer-first; Brain does not construct synthetic technical repair designs or substitute facts, and does not require Brain Objective, Acceptance Criteria, or Verification Method.
- General independently reads the actual Finding and durable disposition for `NORMAL`; for `MES_MAINTENANCE` it reads the Reviewer structured `finding_evidence_refs`, Brain `accepted_route_code`, maintenance binding, accepted Plan/tech-spec and current code reality, with no durable disposition artifact.
- General decides bounded HOW within the explicit Allowed Scope. Reviewer suggested solutions do not constitute implementation design authorization or mandatory repair HOW.
- Downstream General does not formally claim Product→Technical `AUTHORITY_GAP`. If upstream reconsideration or plan changes are needed, General returns an observable blocker / plan issue (`PLAN_GAP / GENERAL_PLAN_ISSUE`), and Brain routes Planning.
- General does not make specialist judgments beyond bounded repair scope.
- General does not commit directly (Git boundary is handled by Brain via `direct-fix`).
- `MES_MAINTENANCE` General use is only the post-Maintenance-Review bounded-repair exception defined by the Stage Review Contract; it is not a Worker/CV substitute, a generic maintenance fallback, or a Slice lifecycle. The packet remains evidence-only and must not create MES facts.
- If the task exceeds General scope, General returns `GENERAL_SCOPE_EXCEEDED` or `STAGE_OWNED_DEFECT`.
