# Integration 控制面 Contract

本 Contract 定义 Brain 向 Runtime `proofloop integration apply` CLI 发送的机械 Integration 事务请求，以及调用前后 Brain 必须重读的 Git 事实。Integration 是把一个 CV `PASS` 且 durable canonical candidate ref current 的 Slice candidate 集成进目标 Git evidence worktree 的**独立专用机械事务**：`NORMAL` 集成进当前 Stage 工作树并形成 normal `INTEGRATED`；`MES_MAINTENANCE` 集成只形成 Git + Git-tracked Plan/evidence，只能在 isolated maintenance evidence worktree 执行，不写 MES、不产生 normal `INTEGRATED`/`CLEANED` 或 Stage/terminal state。Integration 不复用/伪装成 `boundary close`，也不引入 Gate、Review、Manifest、Receipt、admission、next-action 或第二状态机语义。

Brain owns the judgment that a candidate is ready to integrate（CV `PASS` + durable canonical candidate ref current）and owns recovery decisions.
Runtime owns the deterministic Git transaction.
Brain and every Agent MUST NOT integrate by running `git merge`, `git cherry-pick`, `git apply`, `git add`, or `git commit` directly — the Integration transaction is executed only through the public CLI.

本 Contract 与 `.agents/contracts/brain/automation/commit-boundary.md` 是同级但独立的机械事务契约：`boundary close` 保持现有独立 Git 事务（含 `slice-output` 等全部既有边界类型）不变；Integration 是等价专用机械事务，但不属于 `boundary close` 的边界类型，不折叠进 `close` 操作。

## Use when

CV `PASS` + durable canonical candidate ref current（`READY_TO_INTEGRATE`）后，Brain 决定把该 candidate 集成：`NORMAL` 进入当前 Stage 工作树；`MES_MAINTENANCE` 进入对应 isolated Git evidence worktree，均由本 Contract 执行机械事务。完整上游顺序由 Execute Flow Contract（`.agents/contracts/brain/automation/execute.md`）定义，本 Contract 只消费其产物、不复制上游流程：

```text
CV basis：`NORMAL` = live Slice worktree basis；`MES_MAINTENANCE` = recovery candidate + live maintenance Git basis + frozen/forensic/audit binding
READY_TO_INTEGRATE = CV PASS + durable canonical candidate ref current
→ Brain 调用 proofloop integration apply（目标 worktree 由 mode-specific binding 固定）→ mode-specific Git result
→ `NORMAL`: INTEGRATED → cleanup（CLEANUP_PENDING → CLEANED）
→ `MES_MAINTENANCE`: Git evidence integration → evidence cleanup；maintenance 后进入 evidence-only maintenance Review，不形成 MES 状态
```

- durable attempt-scoped candidate ref（`proofloop-<stage>-<slice>-<attempt-scope>`，身份规则见 `.agents/contracts/brain/automation/runtime.md#/entities/git-worktree-mechanical-ownership`）由 post-CV-PASS `slice-output` 为**该 attempt** 建立；Integration 只消费**当前 attempt** 该 durable candidate 的补丁，应用进 mode-specific target worktree 并建立 integration commit；`NORMAL` 可形成 `INTEGRATED`，`MES_MAINTENANCE` 只形成 Git evidence，且只集成 CV 实际通过的同一候选成果。
- **CV PASS ≠ Integration completion**：CV `PASS` 只支持进入 Integration；`NORMAL` Integration 成功才形成 `INTEGRATED`，`MES_MAINTENANCE` 成功只形成对应 Git evidence。
- Integration 是独立步骤，不与 CV、boundary close 或 cleanup 合并。

## 与 boundary close 的关系

- `boundary close` 保持现有独立 Git 事务，覆盖其全部既有 boundary types（含 `slice-output`），语义不变更。
- Integration **不是** `boundary close` 的一个 boundary type：不新增 `boundary_type`，不折叠进 `close` 操作，不共享除机械 Git 事实之外的业务语义。
- 公共 CLI 入口独立：`node packages/runtime/dist/cli/proofloop.js integration apply --json '<closed request>'`。
- Phase A 只定义流程与机械契约；Runtime `integration apply` handler 由 Phase B 实现，本 Contract 不声称其已实现。

## Integration request（closed）

```json
{
  "domain": "integration",
  "operation": "apply",
  "expected_head": "<40-char sha>",
  "expected_branch": "<branch>",
  "expected_worktree": "<root-relative-target-worktree>",
  "stage": "S<digits>",
  "execution_mode": "NORMAL | MES_MAINTENANCE",
  "slice": "<slice-id>",
  "candidate_ref": "<candidate Git ref>",
  "candidate_base_ref": "<candidate base Git ref>",
  "paths": ["<declared exact root-relative changed paths>"],
  "maintenance_binding": {
    "frozen_snapshot_ref": "<root-relative-frozen-MES-snapshot>",
    "frozen_snapshot_sha256": "<exact-source-sha256>",
    "frozen_fact_count": "<exact-source-fact-count>",
    "forensic_ref": "<root-relative-immutable-incident-ref>",
    "forensic_sha256": "<exact-incident-sha256>",
    "audit_ref": "<root-relative-read-only-audit-ref>",
    "audit_sha256": "<exact-audit-sha256>"
  }
}
```

- 闭合 schema：unknown field、path escape、protected path 与意外 HEAD/branch 一律拒绝（`RUNTIME.INPUT_INVALID` / `INTEGRATION.*`）。
- `execution_mode`、`expected_worktree` 与 conditional `maintenance_binding` 是闭集字段；除 `maintenance_binding` 在非 maintenance mode 被省略外，不存在其他可选字段。
- `execution_mode` 必须与上游 CV/Plan binding 一致；`NORMAL` 目标为当前 Stage worktree，`MES_MAINTENANCE` 仅已成立共享 snapshot integrity incident 的 isolated maintenance evidence worktree。
- `expected_worktree` 必须等于当前 target worktree 的 root-relative identity；maintenance 只指向已授权的 isolated evidence worktree，不得指向承载 frozen source 的原工作区，也不得触碰 `maintenance_binding.frozen_snapshot_ref` 指向的冻结 MES snapshot/store。
- `maintenance_binding` 仅在 `MES_MAINTENANCE` 出现，且 frozen snapshot/forensic/audit refs 与 digest/count 必须 exact-match；其他 mode 发送该字段一律拒绝。
- `expected_head` 是当前 mode-specific target worktree 的 pinned HEAD：mismatch 在任何 Git 写之前失败。
- `paths` 必须与 candidate 补丁（`candidate_base_ref..candidate_ref`）的精确变更路径集合一致：既不能声明补丁外的路径（scope widening），也不能遗漏补丁内的路径。
- `candidate_ref` 与 `candidate_base_ref` 都是 Git ref（Phase B 按 Runtime 的 ref 解析规则解析；durable attempt-scoped candidate ref 形如 `proofloop-<stage>-<slice>-<attempt-scope>`，由 post-CV-PASS `slice-output` 为当前 attempt 建立）；Integration 记录它实际消费的那个 candidate ref，并以 Git 可证明性校验（该 ref 解析到记录的 candidate commit，其相对 `candidate_base_ref` 的补丁等于 `paths`），不以名字等于某个固定 canonical 名为条件。

## Preconditions

Brain 在调用 CLI 前必须重读并确认：

- canonical Trust Root、expected branch、expected target worktree 与 mode-specific target；
- 当前 HEAD == `expected_head`，且 index 为空、target worktree 干净（`NORMAL` 目标 = 当前 Stage 工作树；`MES_MAINTENANCE` 目标 = 对应已授权 isolated evidence worktree；maintenance 不触碰承载 frozen source 的原工作区或冻结 MES snapshot/store）；
- stage/slice 与 candidate binding 明确（来自 `READY_TO_INTEGRATE` 的 CV `PASS` + durable canonical candidate ref）；
- 无未决 scope decision。
- `NORMAL` 的目标 Git 写必须在首次 Git 写入前证明目标范围的**当前接纳代**并把该代唯一 Work、候选与 CV PASS 对账（ADR-110）：先从目标 Stage/Slice 的 durable Work 定位唯一目标 `(stage_id, delivery_cycle_id)`（无法唯一定位即拒绝；禁止从文件名、候选引用或调用方自报的代次推断），按既有 open-cycle 判定核对；CLI 在操作所用的受控 Git 基线上仅对该已证明 `(stage_id, delivery_cycle_id)` 调用 `readCyclePlanningEvidenceViews`，通过 `mergeEvidenceViews` 把已发布的 Planning 视图与同次快照在内存合并（只读该对的受控 Planning 范围，沿用 exact reader、来源冲突与归档规则；禁止跨 Stage/cycle 枚举、工作树发现或回填 MES）。按 `tech-spec/contracts.md#/entities/accepted-generation-consumption` 解析唯一当前 PA，再取本 Slice 在该代的唯一 Work tip（精确 generation binding + lineage），并将请求的 `candidate_ref` / `candidate_base_ref`、immutable candidate commit 与变更集，以及同一候选树 basis 上的唯一可信 durable CV PASS 全部追到该 Work。缺 PA、读取/证据失败、地址/当前代/支持链/Work 不可证明、被取代、跨 attempt、多义、冲突或 basis 不同一 ⇒ 在目标 Git 写前 typed no-write（`INTEGRATION.PRECONDITION_UNPROVEN`）。无 PA 不得跳过核验；预检不替代后续 MES 事务校验，也不为写请求补齐绑定。
- 该前置只适用于 `NORMAL`：仅当确认该 lane **完全没有 durable Work 事实**（historical Slice lane / pure-Git fixture）时保留纯 Git 兼容，机械事务保持既有行为；MES 关系不可读、Planning 证据读取失败或仅有旧代 Work 一律 fail-closed（绝不当作「无 Work」）。`MES_MAINTENANCE` 沿用自身 isolated binding / physical quarantine 前置、不走该步；写后的 `execute.git_integration` 仍按自身事务校验（核对该事件绑定的当前代与 Git/MES 事实），写前预检与写后事务校验职责各自独立、不互相替代。

## 机械校验与事务顺序

CLI 按确定顺序执行；任何校验失败都在 Git 写之前 fail closed（零写）：

0. **`NORMAL` 当前代前置（目标 Git 写前）**：public `integration apply` 入口在任何 Git 写之前完成 Preconditions 末两条的只读核验——从目标 Stage/Slice 的 durable Work 定位 cycle，仅对该已证明 `(stage, delivery_cycle_id)` 在受控 Git 基线上读取已发布 Planning 视图并与同次快照合并，解析唯一当前 PA 与当前代唯一 Work tip，再核对该 Work 的唯一 durable candidate（ref/base/immutable base-commit 对与真实补丁路径集）及同一候选树上的唯一 durable CV PASS；任一不可证明、被取代、跨代、多义、缺 PA/断链/缺支持/损坏/冲突或 basis 不同一 → typed no-write（`INTEGRATION.PRECONDITION_UNPROVEN`，`candidate_base_ref` 不可解析时 `INTEGRATION.CANDIDATE_BASE_INVALID`）。仅确认该 lane 无任何 durable Work 的 historical / pure-Git 入口不适用该步；`MES_MAINTENANCE` 不走该步。
1. **前置检查**：canonical root、expected branch、`expected_worktree`、HEAD（== `expected_head`）、空 index、target worktree clean。
2. **candidate 形态**：`candidate_ref` 存在并解析为恰好一个 commit；`candidate_base_ref` 存在、解析为 commit，且是 `candidate_ref` 的祖先（补丁良构）。
3. **base 关系（stale-base）**：`candidate_base_ref` 必须是当前 mode-specific target worktree HEAD 的祖先（含相等）。允许 stale-base：base 是 target HEAD 祖先且 candidate 补丁可无冲突应用时，**不要求 fast-forward-only**；若 base 不是 target HEAD 祖先 → fail closed（`INTEGRATION.BASE_NOT_ANCESTOR`）。
4. **scope 与 protected path**：补丁变更路径集合 == 声明 `paths`；全部 root-bound、duplicate-free；无 `.git/**` / `.proofloop/**` / control path（最低保护集与 commit-boundary 相同；Phase B 可扩展系统保护集，但不能缩小）；无 scope widening。
5. **diff 检查**：`git diff --check` 通过。
6. **冲突预检**：candidate 补丁（`candidate_base_ref..candidate_ref`）对当前 HEAD 树的 three-way 应用检查必须无冲突。只有 Git 自己的 CONFLICT 退出码（`merge-tree --write-tree` 的 exit 1）才产生 `INTEGRATION.CONFLICT`，此时**没有任何 Git 写发生**，HEAD/index/worktree 保持调用前状态，且拒绝结果携带该次调用**已核对**的冲突三元组（见「冲突回传」）。其他非零退出（例如对象/树不可读）是 Git 读取失败（`INTEGRATION.GIT_UNAVAILABLE`），**不能**被当作真实冲突或恢复授权。CLI 从不部分提交、从不静默跳过。
7. **应用与提交**：全部检查通过后，把补丁应用到 index + worktree（确定性单次 staged apply），复核 staged 集合 == 声明 `paths` 且 `diff --check` 通过，然后创建 canonical integration commit：

   `integration: <stage-id>-<slice-id>`

   （Phase B 在 Runtime canonical commit-message types 中注册 `integration`，与 `slice-output` 同级；消息格式不得重新设计。）
8. **post-commit 验证**：复核 target worktree 的 HEAD、branch、index、worktree、changed-files 与 `diff --check`；candidate ref 不被删除（保持可追溯）。
## Result handoff

成功结果是 Git 事实，不是业务 admission。CLI 返回结构化结果：

```json
{
  "execution_mode": "NORMAL | MES_MAINTENANCE",
  "expected_worktree": "<root-relative-target-worktree>",
  "pre_integration_head": "<40-char sha>",
  "commit_sha": "<40-char sha>",
  "commit_message": "integration: <stage-id>-<slice-id>",
  "changed_files": [],
  "candidate_ref": "<candidate Git ref>",
  "candidate_base_ref": "<candidate base Git ref>",
  "dirty_after": []
}
```

**冲突回传（`INTEGRATION.CONFLICT`）**：真实 three-way 冲突的 typed no-write 结果在 `ok:false` 的同时，`result.integration_conflict` 携带该次调用**实际核对过**的元组——`stage` / `slice` / `execution_mode` / `expected_worktree`、冲突时所核对的 `expected_head`、`candidate_ref`、`candidate_sha`、`candidate_base_ref`、`base_sha`（three-way 的 merge base）与 `changed_files`。该元组原样来自本事务的读取，不接受 caller 拼装；漂移（`HEAD_MISMATCH`）、非祖先、candidate 不可解析与 Git 读取失败都不产生该元组，因此无法授权原 lane 恢复。Brain 用既有 failure Finding 入口把该元组与候选 Git fact 绑定为 durable 证据（证据中记录 `expected_head` 与 `base_sha`）；元组与候选 fact 不一致（同键异对象 / 伪造）时该写入 typed no-write，只能凭同次真实结果补齐或在真实集成入口重取。
对 `MES_MAINTENANCE`，CLI result 的 `execution_mode`/`expected_worktree` 只标识机械目标；Brain 必须把它与原 maintenance binding、CV PASS、candidate ref 和 fresh Git facts exact-match 后，才接纳为 evidence。

**同 lane 重建前置与责任（`proofloop worktree rebuild` / `WORKTREE.REBUILD_INVALID`）**：冲突 Finding 与 Brain 的 `ACCEPTED` 处置必须绑定原 Work attempt 与当前接纳代。`assertLaneRebuildPrecondition` 在**任何原 lane Git 写入前**复用与 `NORMAL` 集成相同的目标范围只读 Planning 装配（从本 lane 的 durable Work 定位唯一 `(stage_id, delivery_cycle_id)`，仅对该对读取已发布 Planning 视图并与同次 durable 快照合并，不跨范围枚举、不回填 MES），经既有 open-cycle 与当前接纳代判定证明目标范围当前代，再核对：Finding 是该 Stage/Slice 的真实 `INTEGRATION.CONFLICT`，其 `work_id` 与 `plan_binding` 属于当前代且该 Work 是该代唯一当前 lineage tip，针对同一 Finding 存在 `ACCEPTED` 的 `finding_disposition`（接纳处置），且 Finding 证据携带自洽且完整的 exact 冲突元组（`expected_head`、`base_sha`、`candidate_ref`、`candidate_base_ref`、`commit_sha`、`changed_file` 集合；与候选 Git fact 不一致即拒绝）。旧代、被取代、非当前 tip、跨 Stage/Slice、缺 PA/断链/损坏或 tuple 不可证 ⇒ `WORKTREE.REBUILD_INVALID`，原 lane 与 candidate ref 零写。通过后，仅由既有 `worktree rebuild` 入口在原 lane 按该 tuple 执行 Git 重建：真实冲突保持可续跑中断态，调用方只解决 Git 报出的冲突路径后以同一请求继续；再次请求或中断重放从已持久化状态复用同一重建树，不开启第二 lane、不移动冻结 candidate ref、不改写旧 CV/Task 字节。**Git 重建与同代 Work 后继是两个独立责任**：重建本身不创建新 Work；重建树上的同代后续 `Work` 由既有 `execute.lane.start` 以 `supersedes_work_ref` 指向原 tip 另案建立，中断重放不重复追加 successor。`MES_MAINTENANCE` 重建沿用自身隔离前置，不走该 `NORMAL` 当前代前置。

Brain 必须：

1. 把结果与 fresh-re-read 的 Git 事实核对（`git status`、`git diff`、`git diff --cached`、HEAD、changed-files）；
2. 对 `NORMAL` 把 `commit_sha`、`changed_files`、`candidate_ref` / `candidate_base_ref` 交给 MES transaction layer materialize 对应 normal Integration facts；对 `MES_MAINTENANCE` 仅写入 Git + Git-tracked Plan/evidence，maintenance 不写 MES、不产生 `INTEGRATED`/`CLEANED` 或任何 Stage/terminal fact；
3. `NORMAL` 从当前 MES/Git facts + current canonical Flow/Contract continuation 继续（MES status 只作 observation，不选择 Skill 或 route）；`MES_MAINTENANCE` 从 Git + Plan/evidence（maintenance 另含 frozen/forensic/audit tuple）继续，不从 Receipt 链或 derived next action 继续。

## Recovery 与返回码

Integration 错误 fail closed，携带 `INTEGRATION.*` 代码；Brain 处理任何 `INTEGRATION.*` 都必须重读当前 durable Git 事实后路由恢复决策，不猜测回滚：

| 代码 | 触发 | 状态影响 |
|---|---|---|
| `HEAD_MISMATCH` | 当前 HEAD != `expected_head` | 零写 |
| `BRANCH_MISMATCH` | 当前 branch != `expected_branch` | 零写 |
| `INDEX_NOT_EMPTY` | index 非空 | 零写 |
| `DIRTY_WORKTREE` | worktree 不干净 | 零写 |
| `CANDIDATE_REF_INVALID` | candidate ref 缺失 / 不是 commit | 零写 |
| `CANDIDATE_BASE_INVALID` | base 缺失 / 不是 commit / 不是 candidate 祖先 | 零写 |
| `BASE_NOT_ANCESTOR` | base 不是当前 mode-specific target worktree HEAD 祖先 | 零写 |
| `SCOPE_VIOLATION` | 声明路径与补丁不一致 / 非 root-bound / protected path / scope widening | 零写 |
| `DIFF_INVALID` | `git diff --check` 失败 | 零写 |
| `CONFLICT` | genuine conflict（three-way 预检的真冲突退出码；其他非零退出是 `GIT_UNAVAILABLE`） | 零写；HEAD/index/worktree 保持调用前；结果携带核对过的冲突元组 |
| `PRECONDITION_UNPROVEN` | `NORMAL` 写前当前代前置不可证明（目标范围/cycle 无法唯一定位或 open-cycle 核对失败 / 缺 PA、断链、缺支持、损坏、错 cycle、双根或多 open cycle / 当前代无 Work 或 Work 多义 / 非当前代的 Work 或候选 / 候选不可变 base-commit 对、变更集或 CV PASS 缺失、非 PASS、多义、basis 不同一或不一致 / 冲突关闭） | 零写；拒绝文本点名缺失或被取代的输入 |
| `COMMIT_FAILED` | staging 后 hook/commit 失败 | 不自动 reset/unstage；部分 staged index 是要 inspect 的事实，不是 reset 指令 |
| `POST_COMMIT_INVALID` | post-commit 复核失败 | 保持已写事实供 Brain 复核 |

- 纯 Runtime 中断后，只有 HEAD、index、worktree 与 changed-file set 字节不变时才可原样 retry；其他变化需要 fresh request + fresh Runtime facts。
- candidate ref 的生命周期（保留/清理）是独立 Brain 决定，不属于本事务；本事务不删除 candidate ref。

## Prohibited actions

- Brain/Agent 直接运行 `git merge` / `git cherry-pick` / `git apply` / `git add` / `git commit` 来集成；
- 把 Integration 折叠进 `boundary close`（不新增 boundary type，不改 `close` 语义）；
- 引入 Gate / Review / Manifest / Receipt / admission / next-action / 第二状态机语义；
- 把 `dirty_after`、checkbox、progress 或 agent narrative 当作 `INTEGRATED` / admission 事实；
- 声称 Phase B / Runtime `integration apply` 已实现（本 Contract 只定义流程与机械契约）。
