# Brain General Direct Task Dispatch Contract

This contract is self-contained.

Dispatch a bounded, non-authority task to General.

## Use when

A bounded local task that does not require specialist ownership and does not affect authority documents. Also serves as the bounded repair owner when explicitly routed by Brain for Active Stage implementation/composition defects.

## Packet branches and required fields

Dispatch packet 明确区分两个分支：普通直派任务与 pointer-first Finding repair。本小节是 General Dispatch packet 的唯一 canonical schema（字段名、类型、必填与条件以此为准，其他文档只引用本小节）。
机械接口：两分支 Dispatch packet 与 Result / typed blocker 的发送前构造/校验与接收端校验经 `packages/runtime/src/envelope/general-message.ts` 同源入口（同一 schema 驱动 construct/validate，发送内容=通过校验的那一份）；字段闭集与本小节的 machine-consumed 形式见 §Machine-parsable closed sets，本文件不复制 Runtime 实现。

### 1. Ordinary direct task（普通直派分支）— canonical packet schema

用于无 specialist owner 且不改动 Authority 的有界局部任务（如机械编辑、诊断）：

- `Basis`（optional，informational：上下文行，不参与绑定校验，缺失不构成 packet 缺陷）：当前 dispatch 的 branch @ HEAD commit，界定编辑基线。
- `Objective`（required）：任务目标描述。
- `Allowed Scope`（required）：允许修改的文件/范围列表（闭集）。
- `Forbidden Scope`（required）：禁止接触的文件/范围列表（闭集）。
- `Acceptance Criteria`（required）：可核对的完成条件列表。
- `Verification Method`（required）：验证方式列表（命令/检查）。
- `Expected result`（optional，informational：上下文行，不参与绑定校验，缺失不构成 packet 缺陷）：`Edit complete | Edit blocked | typed blocker`（Result 闭集见 §Expected results）。

本分支为无 lane 的 one-shot direct dispatch，字段闭集不含 `actionToken`；Result 绑定以当前 Link reply 与 dispatch message 关联为准，绑定/校验规则唯一来源为 `.agents/contracts/brain/agent-lifecycle.md` §4。

### 2. Pointer-first finding repair（Finding 修复分支）— canonical packet schema

用于 Brain 已判断并明确授权的 bounded repair（如 Active Stage 实现/组成缺陷修复，经 `direct-fix`）。该分支由 `execution_mode` 区分普通与 maintenance Review repair：

- `execution_mode`（required，enum）：`NORMAL | MES_MAINTENANCE`，决定条件字段与 binding。
- Mode `NORMAL`：实际 verifier Finding ref (`finding_ref`) 与 durable Brain `FINDING_DISPOSITION` ref (`disposition_ref`) 均为必需，保持既有 pointer-first 语义。
- Mode `MES_MAINTENANCE`：仅限 Maintenance Stage Review FINDINGS 后的 bounded-repair exception；使用 Reviewer 结构化 `finding_evidence_refs`、Brain 接纳的 `accepted_route_code`、精确 `maintenanceBinding`，并省略且禁止 durable `finding_ref` / `disposition_ref`。该分支是 evidence-only packet，不创建或要求 MES Finding/FINDING_DISPOSITION。
- Current basis refs `plan_ref`、`tech_spec_refs`、`git_basis`（required）；maintenance packet 另须携带 recovery Plan、Technical Authority、Git repair basis 与完整 frozen/forensic/audit binding。
- `Allowed Scope`（required）：bounded failure scope。
- `Forbidden Scope`（required）。
- `actionToken`（required）。
- `expected_result`（required）。

Pointer-first repair packet 不要求 Brain 提供 Objective、Acceptance Criteria 或 Verification Method；Brain 不构造 synthetic technical repair design 或替代事实。General 按 mode 读取实际 Finding/Review evidence 与 current basis，自主决定 bounded HOW，并在 explicit Allowed Scope 内完成修复。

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

## Return codes (unified route code format)

General Result 的 typed blocker 部分使用统一 route code 格式：`route_code` + `subtype` 成对出现。闭集仅以下四对（不得发明新 route_code/subtype）：

```yaml
route_code: OWNER_MISMATCH
subtype: GENERAL_SCOPE_EXCEEDED
```

```yaml
route_code: PLAN_GAP
subtype: GENERAL_PLAN_ISSUE
```

```yaml
route_code: IMPLEMENTATION_DEFECT
subtype: STAGE_OWNED_DEFECT
```

```yaml
route_code: TECHNICAL_UNKNOWN
subtype: GENERAL_TECHNICAL_UNKNOWN
```

本小节只定义格式与闭集；各 code 的触发条件由上文「Bounded repair rules」及 `.agents/skills/general/SKILL.md` 的触发时机持有，不在此重复第二份语义。

## Expected results

General Result 有两种形态（闭集）：normal completion 或 typed blocker。字段名、类型与必填以本小节为唯一 schema：

```yaml
result: "Edit complete" | "Edit blocked"
reason: <description, optional>
```

或 typed blocker：

```yaml
route_code: <闭集见 §Return codes>
subtype: <闭集见 §Return codes>
reason: <description, required>
affected_artifacts: <list, optional>
suggested_owner: <role, optional>
```

- 普通直派分支正常返回 `Edit complete`（或按任务语义返回 `Edit blocked`），并说明已完成/受阻事实。
- repair 分支或越界/缺口场景按 §Return codes 闭集返回 typed blocker。
## Machine-parsable closed sets（机械可解析闭集）

本小节是上文 canonical 声明的 machine-consumed 镜像：字段名（exact case，含空格）、枚举与闭集以本小节为机器可读的单一声明，Runtime 机械入口（`packages/runtime/src/envelope/general-message.ts`）与它逐项相等（PO-S15-D-01）；字段语义仍以上文各节及 `.agents/skills/general/SKILL.md` 为准，本小节不改变语义。

```text
general_dispatch_branches: ordinary-direct, pointer-first-repair
ordinary_direct_packet_fields: Basis, Objective, Allowed Scope, Forbidden Scope, Acceptance Criteria, Verification Method, Expected result
# 普通直派是 one-shot direct dispatch：字段闭集不含 actionToken，不生成也不校验 lane token
ordinary_branch_has_actionToken: false
pointer_repair_packet_fields: execution_mode, finding_ref, disposition_ref, finding_evidence_refs, accepted_route_code, maintenanceBinding, plan_ref, tech_spec_refs, git_basis, Allowed Scope, Forbidden Scope, actionToken, expected_result
general_execution_modes: NORMAL, MES_MAINTENANCE
general_result_fields: result, reason
general_result_values: Edit complete, Edit blocked
general_typed_blocker_fields: route_code, subtype, reason, affected_artifacts, suggested_owner
# 四对 route_code/subtype 恰为闭集；不得发明新 code/subtype
route_code_subtype_pairs: OWNER_MISMATCH/GENERAL_SCOPE_EXCEEDED, PLAN_GAP/GENERAL_PLAN_ISSUE, IMPLEMENTATION_DEFECT/STAGE_OWNED_DEFECT, TECHNICAL_UNKNOWN/GENERAL_TECHNICAL_UNKNOWN
git_basis_machine_fields: worktree, base_ref
maintenance_binding_machine_fields: frozenSnapshotRef, frozenSnapshotSha256, frozenFactCount, forensicRef, forensicSha256, auditRef, auditSha256
```
