## Use when

以下两类疑问归 `general`，且**不是技术取证**，不进 technical-unknown 的分流：

| 需求 | 派给 |
|---|---|
| 产品事实、用户需求本身（产品范畴，不含技术可行性） | `general`（产品范畴调查） |
| 单点文件 / 函数 / 局部代码查找、明确有界的机械修改 | `general`（超出 bounded scope 时返回 `TECHNICAL_UNKNOWN / GENERAL_TECHNICAL_UNKNOWN`） |

技术可行性本身尚未验证的疑问不在此列：它是技术未决，先按 `.agents/contracts/brain/shared/technical-unknown.md` §Evidence-need routing 的二选一分流。
## Packet branches and required fields

Dispatch packet 明确区分两个分支：普通直派任务与 pointer-first Finding repair。本小节是 General Dispatch packet 的唯一 canonical schema（字段名、类型、必填与条件以此为准，其他文档只引用本小节）。

### 1. Ordinary direct task（普通直派分支）— canonical packet schema


- `Basis`（optional，informational：上下文行，不参与绑定校验，缺失不构成 packet 缺陷）：当前 dispatch 的 branch @ HEAD commit，界定编辑基线。
- `Objective`（required）：任务目标描述。
- `Allowed Scope`（required）：允许修改的文件/范围列表（闭集）。
- `Forbidden Scope`（required）：禁止接触的文件/范围列表（闭集）。
- `Acceptance Criteria`（required）：可核对的完成条件列表。
- `Verification Method`（required）：验证方式列表（命令/检查）。
- `Expected result`（optional，informational：上下文行，不参与绑定校验，缺失不构成 packet 缺陷）：取值、形态与必填以 §Expected results 为唯一来源，本行不重复枚举。


### 2. Pointer-first finding repair（Finding 修复分支）— canonical packet schema


- `execution_mode`（required，enum）：`NORMAL | MES_MAINTENANCE`，决定条件字段与 binding。
- Mode `NORMAL`：实际 verifier Finding ref (`finding_ref`) 与 durable Brain `FINDING_DISPOSITION` ref (`disposition_ref`) 均为必需，保持既有 pointer-first 语义。
- Mode `MES_MAINTENANCE`：仅限 Maintenance Stage Review FINDINGS 后的 bounded-repair exception；使用 Reviewer 结构化 `finding_evidence_refs`、Brain 接纳的 `accepted_route_code`、精确 `maintenanceBinding`，并省略且禁止 durable `finding_ref` / `disposition_ref`。该分支是 evidence-only packet，不创建或要求 MES Finding/FINDING_DISPOSITION。
- Current basis refs `plan_ref`、`tech_spec_refs`、`git_basis`（required）；maintenance packet 另须携带 recovery Plan、Technical Authority、Git repair basis 与完整 frozen/forensic/audit binding。
- `Allowed Scope`（required）：bounded failure scope。
- `Forbidden Scope`（required）。
- `actionToken`（required）。
- `expected_result`（required）。


### 3. Cycle-closeout goal verification（收口目标核对分支）— canonical packet schema


Dispatch（`general_closeout_dispatch`）字段闭集：

- `goal_source_refs`（required，非空列表）：本轮**最初目标清单**的可重读 root-relative 来源（Propose 交接 / PRD 与 PRD Context 指针）。它是核对对象的唯一来源。
- `delivery_evidence_refs`（required，非空列表）：可重读的交付证据根（各 Stage Review PASS 受控单元、归档 refs）。
- `git_basis`（required）：`head`（40 位 commit）+ `branch`；核对在哪个 basis 上进行。

Result（`general_closeout_result`）字段闭集：

- `git_basis`（required）：与 dispatch 同一 basis 形状。
- `items`（required，非空列表）：每项恰为 `goal_ref`、`status`、`evidence_refs`、`gap_description`——`status: covered` ⇒ `evidence_refs` 非空且**禁止** `gap_description`；`status: gap` ⇒ `gap_description` 非空且**禁止** `evidence_refs`。`goal_ref` 在台账内唯一。


## Return codes (unified route code format)

General Result 的 typed blocker 部分使用统一 route code 格式：`route_code` + `subtype` 成对出现。闭集仅以下七对（不得发明新 route_code/subtype；前四对描述「工作已尝试后的结果侧」，末三对是 preflight 拒绝，扩展只经 Authority 增量）：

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


## Machine-parsable closed sets（机械可解析闭集）

本小节是上文 canonical 声明的 machine-consumed 镜像：字段名（exact case，含空格）、枚举与闭集以本小节为机器可读的单一声明，Runtime 机械入口（`packages/runtime/src/envelope/general-message.ts`）与它逐项相等（PO-S15-D-01）；字段语义仍以上文各节及该角色的 Role Skill 为准，本小节不改变语义。

```text
general_dispatch_branches: ordinary-direct, pointer-first-repair, cycle-closeout
ordinary_direct_packet_fields: Basis, Objective, Allowed Scope, Forbidden Scope, Acceptance Criteria, Verification Method, Expected result
# 普通直派是 one-shot direct dispatch：字段闭集不含 actionToken，不生成也不校验 lane token
ordinary_branch_has_actionToken: false
pointer_repair_packet_fields: execution_mode, finding_ref, disposition_ref, finding_evidence_refs, accepted_route_code, maintenanceBinding, plan_ref, tech_spec_refs, git_basis, Allowed Scope, Forbidden Scope, actionToken, expected_result
general_execution_modes: NORMAL, MES_MAINTENANCE
general_result_fields: result, reason
general_result_values: Edit complete, Edit blocked
general_typed_blocker_fields: route_code, subtype, reason, affected_artifacts, suggested_owner
# 七对 route_code/subtype 恰为闭集；不得发明新 code/subtype（前四对结果侧 + 末三对 preflight）
route_code_subtype_pairs: OWNER_MISMATCH/GENERAL_SCOPE_EXCEEDED, PLAN_GAP/GENERAL_PLAN_ISSUE, IMPLEMENTATION_DEFECT/STAGE_OWNED_DEFECT, TECHNICAL_UNKNOWN/GENERAL_TECHNICAL_UNKNOWN, DISPATCH_INCOMPLETE/MISSING_FIELD, DISPATCH_INCOMPLETE/AMBIGUOUS_FIELD, DISPATCH_INCOMPLETE/SCOPE_CONFLICT
pointer_repair_git_basis_fields: worktree, base_ref
closeout_packet_fields: goal_source_refs, delivery_evidence_refs, git_basis
closeout_git_basis_fields: head, branch
closeout_result_fields: git_basis, items
closeout_item_fields: goal_ref, status, evidence_refs, gap_description
closeout_item_statuses: covered, gap
maintenance_binding_machine_fields: frozenSnapshotRef, frozenSnapshotSha256, frozenFactCount, forensicRef, forensicSha256, auditRef, auditSha256
```
