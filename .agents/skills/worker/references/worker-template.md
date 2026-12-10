# Worker Slice Work Packet / Result Template

本模板只定义 Worker 的 Slice Work Packet、per-Task JIT Read Set、bounded Repair Work Packet 与 Result
envelope 的字段约束。Worker 的执行顺序与完成标准以 `.agents/skills/worker/SKILL.md` 为唯一事实源。
`herdr-link` 是唯一 Agent-to-Agent communication invariant；runtime launch configuration belongs to Herdr Link `.agents/agent_config.json`; this Skill does not define it. 本模型无 Manifest/Context/Receipt/
admission；`NORMAL` Task Result 是交由 MES operational transaction layer materialize 的 MES execution record，`MES_MAINTENANCE` Task Result 是 Git-bound structured Link evidence，不是旧 Runtime credential；`MES_MAINTENANCE` 不写 MES、不指向 MES `resultRef`。

## Slice Work Packet schema

Task 开始时生成/投影；是 derived execution input，不是 Authority。`NORMAL` 使用 accepted Plan + Technical Authority refs + MES binding；`MES_MAINTENANCE` 使用 recovery candidate Plan + current Technical Authority/Git + frozen MES/forensic/audit binding，均不由 Worker 自行扩展。

```yaml
execution_mode: NORMAL | MES_MAINTENANCE
target_agent: worker
caller: brain
stage_id: <stage-id>
slice_id: <slice-id>
project_root: <canonical-trust-root>
thin_plan_ref: <NORMAL=root-relative-accepted-thin-plan; MES_MAINTENANCE=root-relative-recovery-candidate-Thin-Plan-ref>
authority_refs: []        # 当前 accepted / bound normative refs
maintenance_binding:  # MES_MAINTENANCE only; omitted for NORMAL
  frozen_snapshot_ref: <root-relative-frozen-MES-snapshot>
  frozen_snapshot_sha256: <exact-source-sha256>
  frozen_fact_count: <exact-source-fact-count>
  forensic_ref: <root-relative-immutable-incident-ref>
  forensic_sha256: <exact-incident-sha256>
  audit_ref: <root-relative-read-only-audit-ref>
  audit_sha256: <exact-audit-sha256>
actionToken: <current-dispatch-token>
code_anchors: []
git_basis:
  worktree: <isolated-slice-worktree>
  base_ref: <stage-branch-or-parent-snapshot>
scope:
  allowed_paths: []
  forbidden_paths: []
required_skills: []
slice_task_ids: []
stop_conditions: []
expected_result: SLICE_CANDIDATE_READY
```
- 每个 list 字段的 non-empty 语义（显式声明；Runtime 逐项一致）：non-empty（空数组被拒）= `authority_refs`、`code_anchors`、`scope.allowed_paths`、`required_skills`、`slice_task_ids`、`stop_conditions`；允许空（空数组被接受）= `scope.forbidden_paths`。

- `execution_mode` 是 packet 的顶层判别字段：`NORMAL` 按正常 MES path；`MES_MAINTENANCE` 仅在 `mes-maintenance-recovery-boundary` 已闭合的 unsafe shared MES writer incident branch 合法，使用 recovery candidate + frozen/forensic/audit binding，不读取或声称 normal MES work identity/resultRef。
- `MES_MAINTENANCE` binding = execution_mode + authority_refs + recovery candidate Plan ref + git_basis + maintenance_binding + actionToken；packet 不携带 MES identity。
- Worker 的 downstream authority 仅限 bound normative refs；Brain 提供 binding/refs/mutation boundary，不提供重写后的 semantic implementation instructions；Worker 根据 Plan + tech-spec + code reality 决定 HOW。
- 三种 mode 共享本模板的单一 packet/result/ACK schema；本模板不发明第二 durable result store、状态机或 maintenance result store。
- `NORMAL` packet/result 不要求、也不得携带 full snapshot、retention assembly 或 caller 拼接的 canonical binding；这些由 MES transaction layer 在 semantic event transaction 内解析/校验。MES writer incident 时先按 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「故障影响」核对该 packet 所需操作；lane 所需写入受阻即返回 blocker，不用 packet 绕过 writer 约束。
- `NORMAL` Result envelope 的 `resultRef` 不是首次输入前置：首次合法提交省略它，不预构不存在的 durable output；真正身份只由 MES materializer 从语义 replay tuple 生成，ACK 的 `acceptedResultRef` 指向真实可重读接纳记录。
- `slice_task_ids` 是当前 Slice 的 canonical Task ID 集合（仅 ID，不是 Task body）；Slice Work Packet 只携带 Slice 级输入，per-Task JIT Read Set 由 Brain 按 Execute Flow Contract 每个 Step 投影给同一 Worker 且恰含一个 current Task 的 `task_id`。

## per-Task JIT Read Set

Brain 按 Execute Flow Contract（`.agents/contracts/brain/automation/execute.md`）每个 Step 选择并投影 current Task（完整 selection/projection procedure 由 execute.md 唯一持有，本模板不复述）；Worker 只执行被投影的 current Task，不自行选择或重排 successor，不接收 future Task body；每个 Task 必须自足（local closure / verification closure / future-HOW independence），自然 TDD（RED → 最小实现 → GREEN）属同一 Task 的 HOW，不跨 Task 切碎。每 Task 实现前必须 fresh-read 当前 Read Set、对应 canonical Technical Authority 与 Slice binding（Plan / scope / Git basis）：

派发面**恰为 11 项**（`tech-spec/contracts.md#4.1` / PRD Context U12）：字段表只收「Worker 需要知道的信息」，行为规则归能力/技能文档。

| # | 派发项 | 投影字段 | 形态 |
|---|---|---|---|
| 1 | stage / slice / task 三身份（不给上级目标正文） | `stage_id` / `slice_id` / `task_id` | 值 |
| 2 | 结果式目标（达成后世界是什么样，非动作） | `task_goal` | 值 |
| 3 | 完成判据 + 停止条件（可判定，不写测试文件路径） | `done_criteria` / `stop_conditions` | 值 |
| 4 | 起始提交 + 工作目录（**无 branch**） | `git_basis.head` / `git_basis.worktree` | 值 |
| 5 | 要加载的技能 | `required_skills` | 值 |
| 6 | 可改的**生产**代码（**模块级**） | `allowed_scope.code_paths` | 值 |
| 7 | 可写的**测试** | — | 规则：seam 所属模块的测试目录 |
| 8 | 绝对禁区（**项目级**、可空） | `allowed_scope.forbidden_paths` | 值 |
| 9 | 证明义务 | `po_ids` | 指针（PO 编号） |
| 10 | 接缝 | `seams.seam_id` / `seams.basis_kind` / `seams.basis_refs` | 指针（标识 + 依据） |
| 11 | 该读的规范与代码（模块级、必须可解析） | `plan_ref` / `authority_refs` / `code_anchors` | 指针 |

- 派发机械字段（**不属** 11 项信息）：`execution_mode`（模式判别）、`actionToken`（当前 lane binding，ACK 回传用）、`maintenance_binding`（仅 `MES_MAINTENANCE`）。
- **明确剔除**（出现即未知字段、typed `RESULT_INVALID` 且 no-write）：`dependency_outputs`（上游产出属集成/依赖判定，由 producer 接纳证据与 successor-barrier 的既有 owner 消费，Worker 不关心上游怎么做）、既有断言处置表（放宽交 Worker、CV 审查合理性）、受影响既有验证面清单（Worker 跑回归自得）、环境前提声明（自己试 + 走上报）、升级边界清单（行为规则属 worker SKILL）、`branch`、测试文件清单。

```yaml
execution_mode: NORMAL | MES_MAINTENANCE
stage_id: <task_id 所属 Stage>
slice_id: <task_id 所属 Slice>
task_id: <single-current-task-id>
task_goal: <结果式 goal：达成后世界是什么样>
plan_ref: <NORMAL=same-thin-plan-ref; MES_MAINTENANCE=recovery candidate Thin Plan ref（不等同 NORMAL accepted Thin Plan）>
git_basis:
  head: <40-hex 起始提交>
  worktree: <root-relative lane worktree>
required_skills: []
allowed_scope:
  code_paths: []
  forbidden_paths: []
po_ids: []
seams: []
authority_refs: [<只读稳定 ref：当前 bound normative refs>]
code_anchors: [<模块级位置>]
done_criteria: []
stop_conditions: []
maintenance_binding:  # MES_MAINTENANCE only; omitted for NORMAL
  frozen_snapshot_ref: <root-relative-frozen-MES-snapshot>
  frozen_snapshot_sha256: <exact-source-sha256>
  frozen_fact_count: <exact-source-fact-count>
  forensic_ref: <root-relative-immutable-incident-ref>
  forensic_sha256: <exact-incident-sha256>
  audit_ref: <root-relative-read-only-audit-ref>
  audit_sha256: <exact-audit-sha256>
actionToken: <current-dispatch-token>
```

- per-Task JIT Read Set 的每个 list 字段被 non-empty / empty-allowed / union-non-empty 三类声明**恰好一次**分类（显式声明；与 Runtime 单源声明逐项一致，machine-consumed）：
  - non-empty = 空数组被拒；empty-allowed = 空数组被接受；union-non-empty = 成员各自可空，但合并后必须至少一条（本派发面无此组：历史上 `code_paths`+测试清单的「至少一条」规则已由「测试写入 = 规则」承接）；
  - 逐字段归属见下块；`Source-of-truth` 是 Runtime 单源声明 `packages/runtime/src/execute/work-packet.ts` 的 `JIT_NON_EMPTY_LIST_FIELDS` / `JIT_EMPTY_ALLOWED_LIST_FIELDS` / `JIT_UNION_NON_EMPTY_LIST_FIELDS` / `JIT_MAINTENANCE_NON_EMPTY_LIST_FIELDS`，本块不新增第二实现或第二 schema 来源。
- `allowed_scope.code_paths` 必须 root-bound 且与 plan_ref 一致（`NORMAL` 为 accepted Thin Plan；`MES_MAINTENANCE` 为 recovery candidate Thin Plan）：`NORMAL` 下可为空（被测行为已存在、只补验证面的纯测试 Task：`obligation_state=IMPLEMENTATION_MISSING` + 空 `code_paths` + 非空 Plan `test_paths`），`MES_MAINTENANCE` 下必须有生产范围。
- **测试写入 = 规则**：测试写在 seam 所属模块的测试目录（仓库既有约定），开工即可写；它不是派发字段，也不由 Plan 预列文件。被测行为已存在的纯测试 Task 允许；「先写一批测试等以后实现」（横向切分）禁止。
- **两种载体的区别**：纯测试 Task（被测行为已存在、本次只补验证面）用 `obligation_state: IMPLEMENTATION_MISSING` + 空 `execution_scope.code_paths` + 非空 `test_paths`——新增验证面本身就是新工作，所以它会真实开 lane、真实 `task.start`；`EXISTING_SEAM` 表示该义务已由当前 snapshot 的既有实现满足、**无需新工作**，因此不能承载「新增测试」（pure `EXISTING_SEAM` Slice 不开 implementation lane，也不会派生 JIT）。
- **接缝 = 指针**：`seams` 给出接缝标识与依据（既有行为 ⇒ 引现有接口/现有测试；新行为 ⇒ 设计理由）。接缝本身是 Plan 的独立可寻址实体，不设「已同意 / 待确认」两态；PO 引用它。派发不加机械规则——Worker 在写第一条测试前撞上无依据的接缝时回传 Brain（缺哪条 PO + 该读哪节 + 需补什么），属可恢复拒绝，**绝不询问用户**。
- Worker 不从 goal、Markdown、模糊搜索或未来 Task 推断 scope；缺 Read Set 字段即 typed blocker。

```text
jit_non_empty_list_fields: authority_refs, code_anchors, done_criteria, stop_conditions, required_skills
jit_empty_allowed_list_fields: allowed_scope.code_paths, allowed_scope.forbidden_paths, po_ids, seams
jit_union_non_empty_list_fields:
```
- 第三类（union-non-empty）必须声明但为空集：本派发面没有 union 组，写成非空成员即与 Runtime 声明不一致。

### 逐字段来源（每组只有一个可重读来源）

构造 packet 时，每个可推导字段都必须解析到下表**一个**来源；解析失败即不构造（typed no-write），不猜默认、不用旧输出顶替、不以 schema 通过冒充来源已证。

```text
stage_id, slice_id, task_id                                    -> canonical Task ID 的机械拆分（同一规则、同一来源）
task_goal, done_criteria, stop_conditions, required_skills     -> accepted Plan 的 exact 文本基线 A 的该 Task 结构范围
plan_ref                                                       -> accepted Plan ref（同一执行关系；MES_MAINTENANCE 为 recovery candidate）
git_basis.head / git_basis.worktree                            -> 当前执行关系（production basis B：当前 Work attempt 的 lane Git basis）
allowed_scope.code_paths                                       -> 同一 Plan 的 Task 执行范围（模块级生产路径）
allowed_scope.forbidden_paths                                  -> 项目 Authority 声明的项目级禁区（派发注入，可空；本项目级禁区已由
                                                                  tech-spec/contracts.md#/entities/project-artifact-placement-contract §6.1 覆盖，
                                                                  无额外声明）与该 Task 的 execution_scope.forbidden_paths 求并集
po_ids                                                         -> accepted Plan 的 PO 实体中 owner = 本 Task 的编号（指针，不搬运 statement / oracle）
seams                                                          -> 这些 PO 引用的 Seam 实体：标识 + 依据类型 + 依据引用（指针，不搬运 entity 正文）
authority_refs                                                 -> Plan 声明的 Authority refs（同一 Plan 范围）
code_anchors                                                   -> 同一 Plan 的 Task 级模块锚点（或 Plan 未声明时的 Slice 锚点继承）
actionToken                                                    -> 当前 lane binding（Brain 授权 token）
```

- `plan_ref` 指向的 Plan 文本必须以其 exact Git blob + digest 核对；执行 worktree 里的同名文件、候选 Plan、最新提交都不能替代 A。
- `shared` 约束与默认值只在本模板声明；Plan 引用不复制；两者冲突时不 silent prefer，返回 typed gap。


## bounded Repair Work Packet

CV `FINDINGS` 后由 Brain 给出 pointer-first bounded repair 输入；Worker 只消费该 packet，不自行扩大 scope：

```yaml
task_id: <omitted — 派发包形态；结果形态见下文「repair 对象分流」>
finding_ref: <root-relative-CV-finding-ref>
disposition_ref: <root-relative-Brain-disposition-ref>
current_basis_refs: [<Git/Plan/tech-spec refs>]
allowed_scope: [<CV 指定并经 Brain 判定的 bounded failure 路径>]
forbidden_scope: []
actionToken: <current Slice-lane dispatch token>
expected_result: <recheck-ready repair Result>
```
- 每个 list 字段的 non-empty 语义（显式声明；Runtime 逐项一致）：non-empty（空数组被拒）= `current_basis_refs`、`allowed_scope`；允许空（空数组被接受）= `forbidden_scope`。
- pointer-first 闭集：repair packet 只携带上述 7 个契约字段（`finding_ref`/`disposition_ref`/`current_basis_refs`/`allowed_scope`/`forbidden_scope`/`actionToken`/`expected_result`）；旧 5 字段形状（`repair_scope`/`failed_criterion`/`concrete_counterexample`/`required_recheck_scope`/`repair_diff_basis`）不再属于 repair 闭集，进入校验即被拒；`task_id` 省略只是**派发包**形态，不决定结果形态（结果形态见下文「repair 对象分流」，owner `tech-spec/contracts.md#4.3`）。

- pointer-first bounded repair packet：Brain 提供 `finding_ref`、`disposition_ref`、`current_basis_refs` 与 `allowed_scope`，不把 Reviewer 的 natural-language solution 转写成 `required_fix`；旧 5 字段 repair packet 形状（含 `repair_diff_basis`）仍按闭集拒绝，不得作为派发或结果形态复活。Worker 经 `finding_ref` 读回实际 Finding（其 `verifier_verdict` / `claimed_route_code` 与记录的证据指针），并沿该 Finding 的 `finding_evidence_refs` 追溯到记录的证据入口（例如绑定该轮 CV 的 result 事实）读回失败判据、反例与 recheck 范围；证据引用只能证明其实际指向的内容，不能外推。修复授权与 allowlist 仍只来自 `disposition_ref`、`current_basis_refs` 与 Brain 给定的 `allowed_scope`，修复方式由 Worker 自己决定。

### repair 对象分流：Task 再接纳 vs Slice 修整

repair 的结果形态由**修复对象**决定，不由 packet 决定；承接与当前性由既有 owner 负责（requirement `tech-spec/contracts.md#4.3`，机器语义 `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier` 与 `#/entities/effective-outcome-currentness`，验收 `tech-spec/acceptance.md#/entities/E2E-89`、`tech-spec/acceptance.md#/entities/E2E-102`）。本块只登记 Worker 该送哪一种，不复制接纳算法。

**判据（唯一一句）**：修复替换了**某个明确 Task 已交付的对外可复用成果** ⇒ 该 Task 逐 Task 送 per-Task Result 并走其再接纳链；**不能真实归属到任何原 Task 的 Slice 整合修整 / 复验** ⇒ taskless。
注记（owner）：`tech-spec/contracts.md#4.3`（修复对象分流）与 `tech-spec/contracts.md#4.4`（记录与当前性），机器语义 `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier`；下文两种形态都只是这一句判据的实例，本模板不复制接纳算法，也不设与修复对象无关的单一结果形态。

- **替换某个明确 Task 已交付的对外可复用成果** ⇒ 复用该 Task 的既有 Result 与再接纳链：仍按「Result envelope schema」送 per-task `worker_result`（`taskId` 保留），由 Brain 在既有接纳入口以既有 carried `disposition_ref`（`basis_refs` 指名被取代的同 Task Result）完成再接纳。新 Result 成为该 Task 的唯一当前有效结果，旧的退为历史（保留、不改写、不删除）；Worker 不新建结果类型，也不在 Result envelope 上加 supersede / current 字段。
- **不能真实归属到某个原 Task 的 Slice 整合修整 / 复验** ⇒ 送 taskless repair Result（`taskId` 省略），携带 `repair_scope` 证据；它只被 CV recheck 消费，不形成 Task completion，也不得随手塞给某个 Task。
- **跨 Task 修复确实改变了某 Task 的对外可复用成果** ⇒ 不能仅靠 Slice 复验声称该 Task 成果已更新（单独 Slice PASS 不替代）；这些 Task 逐个回到第一种情形走各自的再接纳链，未受影响的 Task 保留原 Result 与 provenance。
- **边界**：`repair_work_packet` 闭集仍是 7 个字段、**不含 `task_id`**（误带即 typed `RESULT_INVALID`、零派发）；`taskId` 在 Result envelope 里本就是 optional，单 Task 修复不必新建结果类型；本分流不新增 envelope 成员、fact kind 或 MES 写入类型。

## Result envelope schema

`herdr-link` transport 必须产出同一闭集 envelope；camelCase 字段如下：

```yaml
executionMode: NORMAL | MES_MAINTENANCE
stageId: <stage-id>
sliceId: <slice-id>
taskId: <task-id | omitted for slice-ready / Slice 修整型 repair；per-Task repair 保留，见下文「repair 对象分流」>
outcome: completed | blocked | needs-decision | failed
resultRef: <NORMAL=可选；首次合法提交省略——durable ref 由 MES operational transaction layer 从语义 replay tuple 派生并经 ACK acceptedResultRef 返回，Worker 不得伪造/预测 MES 身份；如填写必须是该同一接纳真实可重读的 durable ref（如精确 replay 回显），非身份输入；MES_MAINTENANCE=omitted — 结构化 Link evidence，不指向 MES Result>
changedFiles: []
verificationRuns: []
summary: <non-empty result summary>
planRef: <NORMAL=root-relative-thin-plan-ref; MES_MAINTENANCE=recovery candidate Thin Plan ref>
authorityRefs: [<current-bound-normative-ref>, ...]
maintenanceBinding:  # MES_MAINTENANCE only; omitted for NORMAL
  frozenSnapshotRef: <root-relative-frozen-MES-snapshot>
  frozenSnapshotSha256: <exact-source-sha256>
  frozenFactCount: <exact-source-fact-count>
  forensicRef: <root-relative-immutable-incident-ref>
  forensicSha256: <exact-incident-sha256>
  auditRef: <root-relative-read-only-audit-ref>
  auditSha256: <exact-audit-sha256>
gitBasis:
  head: <40-hex Git HEAD>
  branch: <git-branch>
  worktree: <root-relative-worktree>
actionToken: <current-dispatch-token>
resultId: <opaque per-submission id>
```
### Brain acceptance ACK（transport/control，非 Result）

Brain 对每个已提交的 Task Result 返回一个 closed `TASK_RESULT_ACK`；ACK 不替代 Result，不写成新的 MES object：

```yaml
kind: TASK_RESULT_ACK
executionMode: NORMAL | MES_MAINTENANCE
stageId: <stage-id>
sliceId: <slice-id>
taskId: <task-id>
actionToken: <same Slice-lane token>
resultId: <same submitted Result id>
resultDisposition: ACCEPTED | REJECTED
continuationDisposition: CONTINUE | PAUSE
acceptedResultRef: <NORMAL: real re-readable reliable acceptance record ref when ACCEPTED; MES_MAINTENANCE: omitted>
validatedGitBasis: <validated Result/evidence basis>
reasonCode: <required when REJECTED or PAUSE; otherwise omitted>
```

只允许 `ACCEPTED + CONTINUE`、`ACCEPTED + PAUSE`、`REJECTED + PAUSE`；`REJECTED + CONTINUE` 无效。`acceptedResultRef`、`validatedGitBasis` 与 `reasonCode` 的闭集规则、unknown-key rejection、actionToken lane 生命周期、resultId 幂等重放/修正 retry、lost-ACK recovery 与 successor barrier 以 `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier` 和 lifecycle Contract 为准。对 `MES_MAINTENANCE`，ACK 只表示 Brain 接纳 evidence，不表示 MES Task completion。ACK 不得携带 `next_task_id`、`next_action` 或 producer instruction；`ACCEPTED + CONTINUE` 后下一 current Task 由 Brain 按 Execute Flow Contract 选择并投影（完整 selection/projection 见 execute.md），Worker 不自行选择 successor。

- Result 生产者负责修订提交：Task Result 的 payload（`summary` / `verificationRuns` 等）需要修正时由 Worker 重新构造并提交；Brain 只做接纳裁决、原样传入收到的 Result，不替改这些 payload 字段；成功接纳或幂等重放直接复用接纳事务经公共 CLI 返回的同一闭集 ACK（`result.ack`），不新增第二 ACK 生成器、不手拼字段、不预组装 durable identity。

- Task 完成：`outcome: completed` + `taskId` + 当前 Task 的 `changedFiles`/`verificationRuns`；Task Result 按 `executionMode` 处理：`NORMAL` 是 semantic event input，由 MES operational transaction layer materialize execution record；`MES_MAINTENANCE` 为结构化 Link evidence（binding = executionMode + authorityRefs + recovery candidate Plan ref + gitBasis + maintenanceBinding + stage/slice/task + actionToken），不写 MES、不指向 MES resultRef。
- Slice 全部 Task 完成且 self-check 通过：返回 `SLICE_CANDIDATE_READY`（taskId omitted），表示候选 Slice
  可交给 CV；它不表示 CV PASS、Slice Commit 或 Integration。
- `repair`：结果形态按上文「repair 对象分流」的**同一句判据**二选一——替换明确 Task 的对外可复用成果 ⇒ per-Task
  `worker_result`（`taskId` 保留，走该 Task 的既有再接纳链）；纯 Slice 整合修整 / 复验（不能真实归属到任何原 Task）
  ⇒ taskless Result。两者都是 `outcome: completed` 且携带 `repair_scope` 对应证据；taskless 形态只被 CV recheck
  消费、不形成 Task completion。（owner：`tech-spec/contracts.md#4.3` / `#4.4`，`.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier`）
- `outcome: completed` 是 Worker envelope 值；Brain `NORMAL` 重读当前 basis、校验后发起 semantic event，由 MES operational transaction layer materialize；`MES_MAINTENANCE` 重读 Git + Git-tracked Plan/evidence 与对应 binding，仅确认接纳、不选择下一 Task；Worker 返回 `SLICE_CANDIDATE_READY` 后 Brain 才路由 CV。`sent`、`idle`、`done`、模型摘要或 Git diff 不替代 Result。

## 允许结果

```text
per-Task         → completed + taskId + Task Result（`NORMAL` 作为 semantic event 经 MES transaction layer materialize；`MES_MAINTENANCE` 为结构化 Link evidence，不写 MES）或结构化 blocker
slice-ready      → SLICE_CANDIDATE_READY（taskId omitted）或结构化 blocker
repair(Task 成果) → completed + taskId + per-Task Result（走该 Task 的再接纳链，见「repair 对象分流」）或结构化 blocker
repair(Slice 修整) → taskless + closed outcome + repair_scope 证据（只被 CV recheck 消费）或结构化 blocker
```

结构化 blocker 必须包含 `route_code`、`subtype`、`reason`、`invalidation_scope` 与 `resume_target`。
Worker 不能把自身结果写成 CV `PASS`、Slice `COMPLETE` 或 Stage `COMPLETE`。

### worker_blocker machine declaration

`worker_blocker`（结构化 blocker）的 machine-consumable 字段闭集：字段名 exact case，与 Runtime 单源入口 `packages/runtime/src/envelope/worker-cv-family.ts` 的 `WORKER_BLOCKER_FIELDS` 逐项相等。闭集来源为既有 owner，本块不复制闭集正文：`route_code` = `MES_ROUTE_CODES` 减 owner 声明的 `AUTHORITY_GAP`；`resume_target` = `MES_RESUME_TARGETS`；`subtype` / `reason` = 开放非空字符串；`invalidation_scope` = canonical root-relative refs。

```text
worker_blocker_fields: route_code, subtype, reason, invalidation_scope, resume_target
```

## MES result marker

`NORMAL` 下每 Task 的 MES Result 必须可追溯：stage/slice/task、accepted Plan ref、code anchors、dependency outputs、
done criteria、actual result、commands/exit codes、changed files、test/seam validity、risk/regression 与
remaining unknowns。具体写盘布局与命名以 MES Contract 为准，本模板不复制第二份 schema。

`MES_MAINTENANCE` 下没有 MES Result：Task Result 是携带同源字段的结构化 Link evidence（stage/slice/task 如适用、recovery candidate Git Plan ref、authorityRefs、git basis、maintenanceBinding 与 actionToken），不写 MES、不指向 MES resultRef。
