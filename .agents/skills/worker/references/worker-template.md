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
- `NORMAL` packet/result 不要求、也不得携带 full snapshot、retention assembly 或 caller 拼接的 canonical binding；这些由 MES transaction layer 在 semantic event transaction 内解析/校验。MES writer incident 时先按 `.agents/contracts/framework/execution.md#/entities/outcome-recording-and-reuse`「故障影响」核对该 packet 所需操作；lane 所需写入受阻即返回 blocker，不用 packet 绕过 writer 约束。
- `NORMAL` Result envelope 的 `resultRef` 不是首次输入前置：首次合法提交省略它，不预构不存在的 durable output；真正身份只由 MES materializer 从语义 replay tuple 生成，ACK 的 `acceptedResultRef` 指向真实可重读接纳记录。
- `slice_task_ids` 是当前 Slice 的 canonical Task ID 集合（仅 ID，不是 Task body）；Slice Work Packet 只携带 Slice 级输入，per-Task JIT Read Set 由 Brain 按 Execute Flow Contract 每个 Step 投影给同一 Worker 且恰含一个 current Task 的 `task_id`。

## per-Task JIT Read Set

Brain 按 Execute Flow Contract（`.agents/contracts/brain/execute.md`）每个 Step 选择并投影 current Task（完整 selection/projection procedure 由 execute.md 唯一持有，本模板不复述）；Worker 只执行被投影的 current Task，不自行选择或重排 successor，不接收 future Task body；每个 Task 必须自足（local closure / verification closure / future-HOW independence），自然 TDD（RED → 最小实现 → GREEN）属同一 Task 的 HOW，不跨 Task 切碎。每 Task 实现前必须 fresh-read 当前 Read Set、对应 canonical Technical Authority 与 Slice binding（Plan/scope/Git basis/dependency outputs）：

```yaml
execution_mode: NORMAL | MES_MAINTENANCE
task_id: <single-current-task-id>
task_goal: <required>
plan_ref: <NORMAL=same-thin-plan-ref; MES_MAINTENANCE=recovery candidate Thin Plan ref（不等同 NORMAL accepted Thin Plan）>
maintenance_binding:  # MES_MAINTENANCE only; omitted for NORMAL
  frozen_snapshot_ref: <root-relative-frozen-MES-snapshot>
  frozen_snapshot_sha256: <exact-source-sha256>
  frozen_fact_count: <exact-source-fact-count>
  forensic_ref: <root-relative-immutable-incident-ref>
  forensic_sha256: <exact-incident-sha256>
  audit_ref: <root-relative-read-only-audit-ref>
  audit_sha256: <exact-audit-sha256>
authority_refs: [<只读稳定 ref：当前 bound normative refs>]
code_anchors: [<模块/文件/数据流位置>]
allowed_scope:
  code_paths: []
  test_paths: []
  forbidden_paths: []
dependency_outputs: [<前序 Task/Slice 产出 ref>]
done_criteria: []
stop_conditions: []
required_skills: []
actionToken: <current-dispatch-token>
```
- per-Task JIT Read Set 的每个 list 字段被 non-empty / empty-allowed / union-non-empty 三类声明**恰好一次**分类（显式声明；与 Runtime 单源声明逐项一致，machine-consumed）：
  - non-empty = 空数组被拒；empty-allowed = 空数组被接受；union-non-empty = 成员各自可空，但合并后必须至少一条（`[]+[]` typed `RESULT_INVALID` 且 no-write；`MES_MAINTENANCE` 下每成员仍各自非空）；
  - 逐字段归属见下块；`Source-of-truth` 是 Runtime 单源声明 `packages/runtime/src/execute/work-packet.ts` 的 `JIT_NON_EMPTY_LIST_FIELDS` / `JIT_EMPTY_ALLOWED_LIST_FIELDS` / `JIT_UNION_NON_EMPTY_LIST_FIELDS`，本块不新增第二实现或第二 schema 来源。

```text
jit_non_empty_list_fields: authority_refs, code_anchors, done_criteria, stop_conditions, required_skills
jit_empty_allowed_list_fields: allowed_scope.forbidden_paths, dependency_outputs
jit_union_non_empty_list_fields: allowed_scope.code_paths, allowed_scope.test_paths
```

- `allowed_scope.code_paths`/`test_paths` 必须 root-bound 且与 plan_ref 一致（`NORMAL` 为 accepted Thin Plan；`MES_MAINTENANCE` 为 recovery candidate Thin Plan）：`NORMAL` 下两栏各自可空但合并至少一条，`MES_MAINTENANCE` 下两栏各自非空；
  `forbidden_paths` 保留系统/Stage 禁止范围。
- Worker 不从 goal、Markdown、模糊搜索或未来 Task 推断 scope；缺 Read Set 字段即 typed blocker。

### 逐字段来源（每组只有一个可重读来源）

构造 packet 时，每个可推导字段都必须解析到下表**一个**来源；解析失败即不构造（typed no-write），不猜默认、不用旧输出顶替、不以 schema 通过冒充来源已证。

```text
task_goal, done_criteria, stop_conditions, required_skills   -> accepted Plan 的 exact 文本基线 A 的该 Task 结构范围
allowed_scope（code_paths / test_paths）                      -> 同一 Plan 的 Task 执行范围
forbidden_paths                                              -> 该 Task 的 execution_scope.forbidden_paths 与 Runtime protected paths 求并集
                                                               （Stage/Slice 级共享禁令不是 canonical Plan grammar 的机器结构：
                                                                 以受控原文 ref 交付，不冒充 forbidden_paths、不机器继承）
authority_refs                                               -> Plan 声明的 Authority refs（同一 Plan 范围）
code_anchors                                                 -> 同一 Plan 的 Task 级锚点（或 Plan 未声明时的 Slice 锚点继承）
dependency_outputs                                           -> 字符串引用数组（既有机器形态，不新增字段结构）。两类合法依据，均须在 consumer 环境实际可用：
                                                                ① 新实现前序成果 ⇒ 当前有效、可重读的接纳证据引用；
                                                                ② accepted Plan 已确认且经验证成立的 `EXISTING_SEAM` ⇒ 其既有机器可验证依据
                                                                   （不要求、也不允许为复用补造 Work/Task/Result 完成历史）；
                                                                不是 Plan prose；两类依据都不可得 ⇒ typed gap（不得以 `[]` 冒充"无依赖"）；
                                                                "依赖是否满足"与"依据引用"取自同一 effective-outcome owner，不新增第二 currentness
actionToken                                                  -> 当前 lane binding（Brain 授权 token）
git_basis / project_root / plan_ref                          -> 当前执行关系（canonical trust root + Work 的 git_basis + accepted Plan ref）
```

- `plan_ref` 指向的 Plan 文本必须以其 exact Git blob + digest 核对；执行 worktree 里的同名文件、候选 Plan、最新提交都不能替代 A。
- `shared` 约束与默认值只在本模板声明；Plan 引用不复制；两者冲突时不 silent prefer，返回 typed gap。


## bounded Repair Work Packet

CV `FINDINGS` 后由 Brain 给出 pointer-first bounded repair 输入；Worker 只消费该 packet，不自行扩大 scope：

```yaml
task_id: <omitted — repair 是 taskless>
finding_ref: <root-relative-CV-finding-ref>
disposition_ref: <root-relative-Brain-disposition-ref>
current_basis_refs: [<Git/Plan/tech-spec refs>]
allowed_scope: [<CV 指定并经 Brain 判定的 bounded failure 路径>]
forbidden_scope: []
actionToken: <current Slice-lane dispatch token>
expected_result: <recheck-ready repair Result>
```
- 每个 list 字段的 non-empty 语义（显式声明；Runtime 逐项一致）：non-empty（空数组被拒）= `current_basis_refs`、`allowed_scope`；允许空（空数组被接受）= `forbidden_scope`。
- pointer-first 闭集：repair packet 只携带上述 7 个契约字段（`finding_ref`/`disposition_ref`/`current_basis_refs`/`allowed_scope`/`forbidden_scope`/`actionToken`/`expected_result`）；旧 5 字段形状（`repair_scope`/`failed_criterion`/`concrete_counterexample`/`required_recheck_scope`/`repair_diff_basis`）不再属于 repair 闭集，进入校验即被拒；`task_id` 省略（repair 是 taskless）。

- pointer-first bounded repair packet：Brain 提供 `finding_ref`、`disposition_ref`、`current_basis_refs` 与 `allowed_scope`，不把 Reviewer 的 natural-language solution 转写成 `required_fix`。Worker 经 `finding_ref` 自读 CV finding 的 `failed_criterion`、`concrete_counterexample`、`repair_scope` 与 `repair_diff_basis`，由 Worker 自己决定 HOW 在 `allowed_scope` 内完成修复。

## Result envelope schema

`herdr-link` transport 必须产出同一闭集 envelope；camelCase 字段如下：

```yaml
executionMode: NORMAL | MES_MAINTENANCE
stageId: <stage-id>
sliceId: <slice-id>
taskId: <task-id | omitted for slice-ready / repair>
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

只允许 `ACCEPTED + CONTINUE`、`ACCEPTED + PAUSE`、`REJECTED + PAUSE`；`REJECTED + CONTINUE` 无效。`acceptedResultRef`、`validatedGitBasis` 与 `reasonCode` 的闭集规则、unknown-key rejection、actionToken lane 生命周期、resultId 幂等重放/修正 retry、lost-ACK recovery 与 successor barrier 以 `.agents/contracts/framework/execution.md#/entities/task-acceptance-barrier` 和 lifecycle Contract 为准。对 `MES_MAINTENANCE`，ACK 只表示 Brain 接纳 evidence，不表示 MES Task completion。ACK 不得携带 `next_task_id`、`next_action` 或 producer instruction；`ACCEPTED + CONTINUE` 后下一 current Task 由 Brain 按 Execute Flow Contract 选择并投影（完整 selection/projection 见 execute.md），Worker 不自行选择 successor。

- Result 生产者负责修订提交：Task Result 的 payload（`summary` / `verificationRuns` 等）需要修正时由 Worker 重新构造并提交；Brain 只做接纳裁决、原样传入收到的 Result，不替改这些 payload 字段；成功接纳或幂等重放直接复用接纳事务经公共 CLI 返回的同一闭集 ACK（`result.ack`），不新增第二 ACK 生成器、不手拼字段、不预组装 durable identity。

- Task 完成：`outcome: completed` + `taskId` + 当前 Task 的 `changedFiles`/`verificationRuns`；Task Result 按 `executionMode` 处理：`NORMAL` 是 semantic event input，由 MES operational transaction layer materialize execution record；`MES_MAINTENANCE` 为结构化 Link evidence（binding = executionMode + authorityRefs + recovery candidate Plan ref + gitBasis + maintenanceBinding + stage/slice/task + actionToken），不写 MES、不指向 MES resultRef。
- Slice 全部 Task 完成且 self-check 通过：返回 `SLICE_CANDIDATE_READY`（taskId omitted），表示候选 Slice
  可交给 CV；它不表示 CV PASS、Slice Commit 或 Integration。
- `repair`：taskless、`outcome: completed`、携带 `repair_scope` 对应证据；只被 CV recheck 消费，不形成
  Task completion。
- `outcome: completed` 是 Worker envelope 值；Brain `NORMAL` 重读当前 basis、校验后发起 semantic event，由 MES operational transaction layer materialize；`MES_MAINTENANCE` 重读 Git + Git-tracked Plan/evidence 与对应 binding，仅确认接纳、不选择下一 Task；Worker 返回 `SLICE_CANDIDATE_READY` 后 Brain 才路由 CV。`sent`、`idle`、`done`、模型摘要或 Git diff 不替代 Result。

## 允许结果

```text
per-Task         → completed + taskId + Task Result（`NORMAL` 作为 semantic event 经 MES transaction layer materialize；`MES_MAINTENANCE` 为结构化 Link evidence，不写 MES）或结构化 blocker
slice-ready      → SLICE_CANDIDATE_READY（taskId omitted）或结构化 blocker
repair           → taskless + closed outcome + repair_scope 证据（只被 CV recheck 消费）或结构化 blocker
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
