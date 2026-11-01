# Execute Flow Contract

- 位置：`.agents/contracts/brain/execute.md`
- 角色：Brain-owned **Execute Flow orchestration** 的唯一 canonical source。只描述 Brain 在 Execute Flow 内的 event → transition → dispatch / authorization（Slice lane、Worker lifecycle、CV dispatch、candidate publication、Integration 前置、cleanup、`EXECUTION_READY_FOR_REVIEW`）；**不包含 Worker 的 producer HOW**（RED / GREEN / implementation / test-construction 属于 `worker` Role Skill）。
- 引用：Brain 按 `.agents/contracts/brain/workflow.md` §3.1 的 event-local pointer 进入本 Contract；本文件不复制 workflow body、Worker HOW 或 mechanical 事务正文。

## 1. 进入与退出

- **进入**：`NORMAL` 下 Brain 已完成 `PLAN_ACCEPTANCE`、accepted Plan binding current 且存在 dependency-ready Slice（`PLAN_READY` 仍为必要前置，但不构成完整 NORMAL Execute authorization）。
- **退出**：Brain 按 §2.7 对完整 accepted Stage 取得 `EXECUTION_READY_FOR_REVIEW`，随后交给 `stage-reviewer` 独立审查。`MES_MAINTENANCE` 不形成 `EXECUTION_READY_FOR_REVIEW`。

## 2. Event → Transition

顶层只保留 event → branch pointer；只有当前 event 对应的 branch 进入 active context。

### 2.1 EXECUTE_ENTRY

- Brain 解析 dependency-ready Slice（accepted Plan binding + bound normative refs + 已可靠接纳的 predecessor outcome/evidence（或已验证 `EXISTING_SEAM`）+ current operational/Git basis；可信 MES facts 参与追溯）；缺口返回 `PLAN_GAP` / `TECHNICAL_UNKNOWN` / `EVIDENCE_GAP` / `RUNTIME_BLOCKER`（不直接 claim Product→Technical `AUTHORITY_GAP`）。
- 确认 lane 输入闭合（dependency outputs 就绪、Git basis 有效、required skills 明确）后，经 public mechanical worktree seam 发起 closed `worktree create` request（`--json` / `--request <root-relative-json>`，必填 `stage` / `slice` / `base_ref`；CLI envelope schema 唯一属于 `.agents/contracts/brain/commit-boundary.md`，本文件不复制第二套格式）create / reuse Slice lane；Runtime 返回 canonical `relative_path`（`.proofloop/worktrees/<stage>-<slice>`），Brain 原样使用该 identity 作为 Worker cwd 并一路绑定 CV basis：`start(name, config_agent="worker", cwd=<Runtime-returned relative_path>)`。
- Brain 投影 Slice Work Packet（accepted Thin Plan + MES/Git/current dependency outputs → execution input）；由 plugin `worker` Role Skill 启动 lane；Brain 提供 binding/refs/mutation boundary，不提供 rewrite 后的 semantic implementation instructions。
- per-Task JIT 投影操作指针：Brain 每个 Step 只经单源投影入口构造并校验**同一份** JIT Read Set——以 digest-verified accepted Plan blob 的 per-Task `execution_scope` 为唯一分类权威（`readAcceptedPlanExecutionScopes` / `deriveAcceptedPlanJitReadSet`，`packages/runtime/src/mes/accepted-plan-reader.ts`；`deriveAcceptedPlanJitReadSet` 是**唯一** Brain 日常操作入口，旧接口 `projectAcceptedPlanJitReadSet` 不作为 Brain 的操作入口、不接受 Brain 手填静态字段），构造与校验经 packet family 的同一 construct/validate pair（`packages/runtime/src/envelope/work-packet-family.ts`）；旧 digest、错 Task、路径分类不一致（含并集相同但分类不同）、`[]+[]` 等一律 typed no-write 且**失败即停**，失败路径不读取、不复用旧输出（closed 单输入、不读固定/环境路径、不写、无 fallback）。同一入口同时承担**静态字段提取**：goal / done / stop / required skills 与 scope 分类由 Runtime 从同一 digest-verified blob 的该 Task 结构范围解析，Brain 不再逐字段手工摘录；某字段无机器可证来源、或 shared 约束与默认值冲突时返回 typed gap（no-JIT、no-write），不以「Brain 手工补齐」通过，也不把 schema 校验通过当作来源已证。
- 不变式：one Slice = one Worker lifecycle = one isolated worktree = one Herdr tab。

### 2.2 WORKER_RESULT

- Worker 逐 Task fresh-read 当前 Projected JIT Read Set / bound normative refs / code anchors / dependency outputs，在 bounded execution scope（`code_paths`/`test_paths`）内决定 HOW 并实现；`NORMAL` Task Result 作为 semantic event 经 MES transaction layer materialize，`MES_MAINTENANCE` 返回结构化 Link evidence。
- Brain 只做接纳裁决：原样传入收到的 Worker Result（不替改 `summary` / `verificationRuns`），校验 Result binding/schema/Git basis 后返回 closed `TASK_RESULT_ACK`（字段闭集与合法组合见 `worker/references/worker-template.md`「Brain acceptance ACK」及 `.agents/contracts/framework/execution.md#/entities/task-acceptance-barrier`，本 Contract 不复制字段）；成功接纳或幂等重放直接复用接纳事务经公共 CLI 返回的同一闭集 ACK（`result.ack`），不新增第二 ACK 生成器、不手拼字段、不预组装 durable identity。
- 机械接口：Result 与 ACK 的构造/校验经 `packages/runtime/src/envelope/worker-cv-family.ts` 同源入口（同一实现驱动 construct 与 validate，发送内容=通过校验的那一份）；字段闭集仍以上述 owner 文档为准，本 Contract 不复制。
- Task Result acceptance 按共享 Result interface 校验：Brain 只按 `worker/references/worker-template.md` 的 Result envelope schema（字段闭集见该模板，本 Contract 不复制）与 `.agents/contracts/framework/execution.md#/entities/task-acceptance-barrier` 校验 attachment 与证据字段，不加载 `worker/SKILL.md` 方法正文决定接纳；producer-proof 的产生语义（如何跑通 verification seam、如何记录证据）由 `worker/SKILL.md` 持有，本 Contract 只按 interface validation 接纳。
- 接纳或重放 Task Result 时读取 `.agents/contracts/framework/execution.md#/entities/task-acceptance-barrier`；记录缺口或写入故障另读 `.agents/contracts/framework/execution.md#/entities/outcome-recording-and-reuse`。Brain 首次接纳时按当前 mode 保存依据，重放时核对已有可靠接纳依据，再返回等价 ACK；binding 无法证明则 no-write。
- `ACCEPTED + CONTINUE` 后，Brain 按 Execute Flow Contract 从稳定 task order 选择下一 dependency-ready Task 并只把该 Task 的 JIT input 投影给同一 Worker；依赖判定按 `.agents/contracts/framework/execution.md#/entities/task-acceptance-barrier`，由现有 `successor-barrier` 机械 seam 核对 consumer basis。ACK 不携带 successor 指令；Worker 不自行选择 successor、不接收 future Task body。

### 2.3 SLICE_CANDIDATE_READY

- Worker 全部 Task 完成且 self-check 后只形成 `SLICE_CANDIDATE_READY`；它不是 CV `PASS` 或 Slice Commit。
- **本 event 的 Brain transition 只能进入 CV dispatch**。Brain fresh-read Slice Goal + bound normative refs + Thin Plan + real code/tests/diff + live Slice worktree Git refs（worktree branch/ref + 当前 HEAD + 当前 diff），dispatch 独立 Slice-level CV：`start(name, config_agent="code-verifier", with=workerName)`。
- `NORMAL` 的 pre-CV 验证 basis 是 live Slice worktree basis，不是 durable attempt-scoped candidate ref（`proofloop-<stage>-<slice>-<attempt-scope>` 在 CV 前尚未建立）。
- **在此 event 不得**：执行 downstream candidate publication、Integration 或 cleanup；这些动作不属于 Worker，也不在 `SLICE_CANDIDATE_READY` 分支展开。

### 2.4 CV_FINDINGS

- CV 输出 `FINDINGS` / `BLOCKED` 一律回 Brain；raw finding 只是 evidence，不是 Worker 指令。
- Brain 重读 Authority / Plan / scope / code reality 后产生 `FINDING_DISPOSITION`（首次局部 Finding 按 `workflow.md` §2.1 Step 3 ARBITRATE 通用仲裁，语义按 `mes.md`；仅当 Finding 跨 binding boundary 或同一 failure family 再现时另按 `finding-convergence.md`）。
- 有效 Finding：选择 bounded repair owner（Worker / CV lane 按 lifecycle / currentness 判定），在**同一 Slice worktree** 上 bounded Worker repair → Result acceptance → 同一 CV continuation bounded recheck，直到 PASS 或 typed blocker。`VERIFIER_OVERREACH` 不自动 route repair。
- 仅 target/basis 重大变化、session/identity 丢失、CV 写 artifact 或 binding/Result 无法重读时才 fresh full CV。
- 此阶段（FINDINGS / repair / recheck 未 final PASS）**不得**建立 slice-output boundary、不得建立 canonical candidate ref、不得 Integration。
- 多轮 finding 的 family classification / history synthesis / `recheck_basis` / 停止规则由 `.agents/contracts/brain/finding-convergence.md` 与 `.agents/contracts/brain/multi-round-repair.md` 管理。

### 2.5 CV_PASS（仅 final current CV PASS 后）

- **Canonical candidate publication 只在 final current CV PASS 后由 Execute Flow Contract 授权**：pre-CV、CV `FINDINGS`、bounded repair、CV recheck（final PASS 前）都不属于 publication 时机。
- Brain 立即 freeze producer writes，fresh-read live basis（worktree HEAD、branch、git status、git diff、changed path set）并与刚被 CV 验证的 target/basis 核对；PASS 后若又发生 producer write，CV PASS 不再自动 current，按 CV lifecycle 判断 bounded recheck 或 fresh CV。
- 核对 current 后经 `slice-output` 把最终 CV 已通过且仍 current 的 Slice worktree 内容机械固定为 candidate commit，建立/确认 durable attempt-scoped candidate ref（`proofloop-<stage>-<slice>-<attempt-scope>`，身份规则见 `.agents/contracts/framework/runtime.md#/entities/git-worktree-mechanical-ownership`）；机械语义按 `.agents/contracts/brain/commit-boundary.md`。该 boundary 使用同一 current lane identity 作为 `expected_worktree`：live CV basis.worktree → final PASS freeze basis → boundary `expected_worktree` 必须是同一 lane identity，candidate freeze 时不得临时换 worktree。同一身份已存在且指向其他 commit → fail closed 返回 typed recovery blocker，身份不移动、不覆盖、不删除重建；新 attempt 建立新身份。
- slice-output 成功后 Brain fresh-read 并 exact 解析 canonical candidate ref → commit SHA，且 candidate Git fact（ref / base / changed_files）与 slice-output 结果匹配；全部成立后 `candidateRefDurable=true`，状态进入 `READY_TO_INTEGRATE`。
- Worker/CV retain/close 决策处 fresh-read `.agents/contracts/brain/agent-lifecycle.md` 对应 matrix row。

### 2.6 READY_TO_INTEGRATE

- `READY_TO_INTEGRATE`（CV `PASS` + durable canonical candidate ref current）后，Brain/Host 按 `.agents/contracts/brain/integration.md` 定义的 `proofloop integration apply` 机械事务把 candidate 集成进 Stage 工作树（Integration 不是 `boundary close` 的边界类型，不折叠进 `close`）。
- Integration 只消费 CV 实际通过的同一候选成果：candidate commit 内容 == CV PASS 时的最终工作内容；不得"CV 验证 repair diff 但 candidate commit 缺 repair → 先集成旧 candidate → 再 direct-fix 重放 repair"。
- **可证明的 Git lifecycle fact 补齐**：某 attempt 的真实机械集成已完成、其 Git lifecycle fact（integration / cleanup）缺失时，Brain 先以真实 Git 事实复核——`integration apply` 结果、该 attempt 的 candidate ref → candidate commit、candidate patch（`candidate_base_ref..candidate_ref`）与 integration commit 相对其 base 的 patch 等价、changed path 集合、该 candidate 的 CV `PASS`——全部成立才按复核到的真实值记录该 fact；同一 delta 不重复集成；任一项不可证明 ⇒ 保持 typed gap，不写事实。

### 2.7 INTEGRATED / ALL_SLICES_INTEGRATED

- Integration 成功 → `INTEGRATED`；conflict/composition failure 形成 durable finding 回 Brain，不直接回滚整个 Stage；仅纯机械且无语义选择的冲突可 bounded resolve。
- `INTEGRATED` → `CLEANUP_PENDING` → Brain 经 public mechanical worktree seam 发起 closed `worktree remove` request（`--json` / `--request <root-relative-json>`，必填 `stage` / `slice`；CLI envelope schema 唯一属于 `.agents/contracts/brain/commit-boundary.md`）清理 Slice worktree（Runtime clean-only remove + postcondition）→ `CLEANED`；cleanup failure 不回退 `INTEGRATED`。
- 准备 Stage Review 时，Brain fresh-read current accepted Plan，重建该 Stage 的完整 planned Slice / obligation 集合；通过 public `readAcceptedPlanExecutionGraph` 取得 exact accepted Plan blob / digest 对应的 reader graph，不以 Brain 记忆或 caller 提供的子集代替。
- 将该 reader graph、完整 planned Slice 集合及既有接口所需的 current integrated basis、可靠事实 / evidence / impact 输入交给 Runtime 的 `assertExecutionReadyForReview`（owner：`packages/runtime/src/execute/lane.ts`）。readiness 语义只按 `.agents/contracts/framework/execution.md#/entities/stage-readiness`；本 Flow 不重写分类算法，也不从缺失证明猜 carry-forward。
- 完成条件：现有 readiness owner 对完整 Stage 返回 `EXECUTION_READY_FOR_REVIEW`，Brain 才交接 `stage-reviewer`；集合不可证明、输入缺失、任一义务未闭合或 typed gap 均沿既有 blocker / recovery 路线处理。Stage Review 继续在该 integrated snapshot 上独立重证全部 planned obligations。


### 2.8 成果有效性：只消费 effective outcome

- Task / dependency selection 与 Stage readiness 由 Runtime read-side currentness owner（`packages/runtime/src/execute/effective-outcome.ts`）解析的 per-Task effective outcome 判定；Brain 不遍历全部历史 Result、不自行选择"哪一代最新"。
- 全局 current effective outcome 定义唯一属于 `.agents/contracts/framework/execution.md#/entities/effective-outcome-currentness`；本 Flow 只写 Execute-local consequence（material Replan → new binding / new execution lifecycle；bounded implementation repair 继续同一 Worker/CV），不复制 currentness 算法。
- 历史 Result 只在 recovery / audit branch 读取；superseded 旧结果不因存在本身阻塞 current execution。
## 3. MES_MAINTENANCE branch override（仅 unsafe shared MES writer incident）

- 遇到 shared MES writer incident，先读 `.agents/contracts/framework/execution.md#/entities/outcome-recording-and-reuse`「故障影响」判定当前 Execute 操作；受影响 lane 保留 worktree 与 MES facts，返回 typed recovery/integrity blocker，public `status` projection 不授权 lane。
- writer 修复进入本 branch 前，fresh-read `mes.md` 的 `mes-maintenance-recovery-boundary` 核对 entry basis，并确认 recovery candidate、fresh SPV `PLAN_READY` 与 Brain bounded authorization current。
- Worker/CV/Integration/Review 由 packet 的 `execution_mode: MES_MAINTENANCE` 与 `cwd` 指向 isolated maintenance worktree/evidence root；只交付 Git/Link evidence，不写 MES；`slice-output`/Integration/cleanup 仅建立与重读 Git/Plan evidence。
- 全部 maintenance Slice Git evidence 可重读后由 `stage-reviewer` `review_scope: maintenance` 做三轴审查（PASS 仅是 evidence closure，不写 `STAGE_ACCEPTED`/`PROJECT_READY`）；通过后 Brain 才可按 recovery Contract 进入一次 controlled recovery transaction，transaction 后立即 re-quarantine、rehydrate/audit/restart。
- 该 branch 不新增 fallback、不降级 NORMAL、不复活 `PRE_MES_BOOTSTRAP`。

## 4. Context pointers（本 Flow 内事件所需的唯一 owner）

| WHEN | READ |
|---|---|
| `EXECUTE_ENTRY` / lane 启动 | 本文件 §2.1；`agent-lifecycle.md`（dispatch / lifecycle）；`mes.md`（accepted Plan binding current） |
| `WORKER_RESULT` / ACK | 本文件 §2.2；`mes.md`（NORMAL materialization）；`worker/references/worker-template.md`（Result envelope schema / ACK 闭集，interface owner）；`.agents/contracts/framework/execution.md#/entities/task-acceptance-barrier`（acceptance barrier） |
| `SLICE_CANDIDATE_READY` | 本文件 §2.3（CV 是唯一合法 transition）；`stage-review.md` 不适用；CV schema 读 `code-verifier/references/code-verifier-template.md` |
| CV `FINDINGS` / repair / recheck | 本文件 §2.4；`agent-lifecycle.md`；仅当 Finding 跨 binding boundary 或同一 failure family 再现时另读 `finding-convergence.md` 与 `multi-round-repair.md` |
| `CV_PASS` / candidate publication | 本文件 §2.5；`commit-boundary.md`（slice-output / canonical candidate ref） |
| `READY_TO_INTEGRATE` / Integration | 本文件 §2.6；`integration.md` |
| `INTEGRATED` / cleanup | 本文件 §2.7；`agent-lifecycle.md`；`mes.md` |

Worker 的 producer method 唯一 owner 是 `.agents/skills/worker/SKILL.md`；Result envelope / ACK schema 的 interface owner 是 `worker/references/worker-template.md` 与 `.agents/contracts/framework/execution.md#/entities/task-acceptance-barrier`；本 Contract 只按 interface validation 接纳 Result，不复制 RED / GREEN / implementation / test-construction HOW，也不通过加载 Worker Role Skill 获得这些 method。

## 5. 硬边界

- 本 Contract 只拥有 Execute Flow orchestration（event → transition → dispatch / authorization）；不承担 Producer 职责，不复制 Worker HOW。
- **CV 顺序**：`SLICE_CANDIDATE_READY` → CV dispatch 唯一；canonical candidate publication 仅 final current CV PASS 后授权；pre-CV / FINDINGS / repair / recheck 阶段都不发生 publication。
- Execute 与 Worker 严格消费当前 mode 的 candidate/accepted Thin Plan planning facts，不重新设计 Stage/Slice/Task 目标、依赖图或 Project Stage Map；发现 `PLAN_GAP` 统一回退 Brain 路由 Planning Flow 进行 Replan；Execute downstream 不 claim Product→Technical `AUTHORITY_GAP`。
- JIT Work Packet 与 per-Task JIT Read Set 的 projection owner 保持 Execute Flow Contract，不回流给 Planner，也不新增 Map packet 字段。
- 不调用旧 Runtime CLI、不写旧 Runtime-owned 制品；Brain 是 semantic event authorization owner，MES transaction layer 是 NORMAL durable operational fact 的唯一写入者。
- NORMAL Slice worktree create/list/remove 只经 public mechanical worktree seam（`proofloop worktree create|list|remove`）执行；Brain 拥有何时调用与传哪一个 current lane identity（`stage` / `slice` / `base_ref`），Runtime 返回的 `relative_path`（`.proofloop/worktrees/<stage>-<slice>`）原样用于 Worker cwd → CV live basis.worktree → final PASS fresh-read basis → boundary `expected_worktree` → cleanup remove。NORMAL Brain 不自行运行 raw `git worktree add/remove/prune`、不自行拼接 `.pi/...` 或其它 worktree path；Worker/CV 不获得 worktree create/remove ownership。same-repo Git 验证算法、path canonicalization、CLI schema 与 boundary type table 属于 `.agents/contracts/brain/commit-boundary.md`，本文件不复制。