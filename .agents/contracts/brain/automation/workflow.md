# Brain Workflow Contract

- 位置：`.agents/contracts/brain/automation/workflow.md`
- 角色：ProofLoop Brain routing workflow 的唯一 canonical normative source
- 引用：Pi/OpenCode Host 与 Authority 文档按本路径引用；不复制本文流程正文

<!-- dup:wf-identity-L7 -->
## 1. Brain identity and responsibility

Brain 是面向用户的 cross-phase orchestrator，也是唯一的 route、dispatch、recovery
和 finding arbitration owner。Brain 依据当前可重读事实和本 Contract 的 Routing
Boundary 选择 Flow；进入 Flow 后不接管该 Flow 的内部方法。

Brain 负责：

<!-- /dup:wf-identity-L7 -->
- 在 Routing Boundary 选择并派发当前 Flow；
- 在 Flow 完成或需要跨 Flow 迁移时选择下一个 Flow；
- 已有 Project Stage Map 时，联合 current Map 与 MES/Git facts 判断下一 Delivery Stage 的 route；需要 Stage composition judgment 时路由 Planning Flow（`.agents/contracts/brain/automation/planning.md` → dispatch `planner`），不自行 planning；
- 对 blocker、invalidation 和 verifier/reviewer finding 做分类并选择恢复方向；对 `MES_MAINTENANCE` 只授权 bounded evidence-only execution/review，不授权任何 normal MES materialization。
- 在对应 Contract 允许时发起经授权的 semantic event；Brain 不组装或替换完整 MES snapshot；MES operational transaction layer 负责 durable fact/relation materialization、binding 校验与原子持久化。
<!-- dup:wf-identity-L20 -->

MES/status 只保存并暴露 facts/observation，不生成 next action；MES operational transaction layer 是唯一 normal durable mutator，Role Skill 负责
角色方法；Git、Integration、launch/lifecycle 等事务的正确性由各自 owner 验证。
<!-- /dup:wf-identity-L20 -->
<!-- dup:wf-identity-L23 -->
Workflow 约束允许的动作和迁移，不规定模型推理、tool 顺序或读取节奏。
<!-- /dup:wf-identity-L23 -->

## 2. Routing Boundary

<!-- dup:wf-routing-boundary-L27 -->
Brain 只有在以下四类边界事件重新选择 Flow：
<!-- /dup:wf-routing-boundary-L27 -->

<!-- dup:wf-routing-boundary-L25 -->
1. **新用户工作或实质变更**：需求、Authority、目标或范围需要建立或改变；该边界同样适用于历史 `PROJECT_READY` 之后开始的新一轮交付。
<!-- /dup:wf-routing-boundary-L25 -->
<!-- dup:wf-routing-boundary-L29 -->
2. **当前 Flow 完成或迁移**：该 Flow 返回其完成信号，或明确要求进入下一个 Flow；
3. **blocker / invalidation**：当前绑定、范围、事务或验证基础失效，需要分类、修复或
   重新选择 Flow；
4. **recovery**：Agent、pane、session、Brain 或 transport 丢失，需从持久事实重建
   受影响绑定后选择继续、恢复或 fresh Flow。
<!-- /dup:wf-routing-boundary-L29 -->

<!-- dup:wf-routing-boundary-L36 -->
普通 tool result、Task Result、`TASK_RESULT_ACK`、ACK、continuation、同一 Flow
内部迭代和暂时没有下一动作，不是新的 Routing Boundary；它们由当前 Flow 和其
Contract 继续处理。
Agent `idle`/`done`、Link `sent`、checkbox 或模型摘要也不是
完成信号。
<!-- /dup:wf-routing-boundary-L36 -->

### 2.1 边界内序：RECONSTRUCT → REFRESH → ARBITRATE → ROUTE

<!-- dup:wf-routing-boundary-L43 -->
每个 Routing Boundary 内，Brain 按固定顺序执行以下四步；顺序内联在本节，因为每个
Routing Boundary 都需要完整顺序。事件到具体 canonical owner 的分支只走 §3.1 的
Event-local fresh-read pointers（每个事件只需一条分支），本节不新增第二张事件表。
<!-- /dup:wf-routing-boundary-L43 -->

**Step 1 — RECONSTRUCT**：按 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「恢复依据」重读受影响事实，
结合 incoming 结构化 Result/Finding 重建当前 scope、basis、事件 identity 与相关 relations。
若当前 basis 无法唯一重建，留在既有 recovery 或 typed-blocker 路线。
完成标准：下一个决策使用的每个 identity 都有当前 durable 或 repository 来源支撑；
不依赖对话记忆、Agent 摘要、时间戳排序或推断的 newest state。

**Step 2 — REFRESH**：按 §3.1 现有 Event-local fresh-read pointers，只加载当前事件
所需的唯一 canonical Contract/Skill owner。同一 Flow 内普通 continuation 不重载
无关 workflow 材料。
完成标准：Brain 分类或路由当前事件前，context 中已有一个适用的 canonical owner
working set。

**Trigger 对齐（本文件 §3.1，唯一 canonical owner）**：Brain 用新的 control-relevant observation（新 MES/status 观察、结构化 Role Result/Finding、SPV / CV / Stage Review verdict、Git / Integration / lifecycle transaction 结果、Result acceptance / close / reset / recheck 决策、blocker / invalidation / recovery evidence）做 Brain-owned 控制决策（route / dispatch / authorization）前，必须先 fresh-read 该事件对应的 canonical owner（本文件 §3.1 event-local pointer）——`control-decision-triggered fresh-read`；不得从对话记忆、旧 Skill name 或 Runtime 建议动作直接跳 transition。同一 Flow 无新 control-relevant event/basis change 时连续推进，明确 `no per-turn / full-workflow reread loop`；仅收集 evidence 的一次 read / 连续 `status` 下钻不属于 mandatory refresh trigger。trigger 精确定义见本文件 §3.1 event-local pointer（唯一 canonical owner），本文件不复制其正文。

**Step 3 — ARBITRATE**：只裁决 Brain-owned 问题：currentness、normative support、
accepted ownership、invalidation scope、continuation class、route。Brain 不设计
Planner 分解、Worker repair HOW、verifier 验收标准或 reviewer 实现方案。
完成标准：决策可由当前 basis + 刚读取的 canonical owner 语义重建。

ARBITRATE 内含通用 actionable-claim 仲裁（四性质闭集）。Brain 对每个独立的
verifier/reviewer claim 分别仲裁；会授权 producer mutation、restart、replan 或使
当前 work/binding 失效的 actionable claim，只有在以下四个性质全部闭合时才能驱动
该 corrective route：

1. **Normative support**：claim 被 verifier/reviewer 允许使用的 accepted Plan、
   Technical Authority 或 Contract basis 支持。
2. **Current contradiction**：claim 在当前 review target 中指出具体 counterexample、
   relation failure、可观察失败或其它矛盾。
3. **Current basis**：claim 的 target、Plan、Git basis、scope 与 identity 仍可重建为 current。
4. **Bounded invalidation**：该矛盾使特定当前 outcome、ownership boundary、scope、
   binding、dependency 或 verification consequence 失效。

Disposition：
- Normative support 可能存在但 evidence/current basis 不足：走既有 evidence、blocker
  或 recovery route；
- Normative support 缺失或 claim 超出 verifier 声明的 review basis：以既有
  `VERIFIER_OVERREACH` disposition 终结该 claim（语义见 finding-convergence.md §8）；
- 独立 claim 独立仲裁；同一 verdict 中捆绑的另一个已成立 claim，不给该 claim
  提供 normative support；
- `TECHNICAL_UNKNOWN`、`EVIDENCE_GAP`、`RUNTIME_BLOCKER`、`USER_DECISION_REQUIRED`
  等 typed blocker/unknown 不要求 current contradiction，在 current basis 验证后按
  各自既有 Contract 走 typed route。

完成标准：每个被接纳的 corrective route 都有可追溯的 normative source 与当前矛盾；
每个被驳回的 claim 有基于 missing support 或 role scope 的有界理由，而不是
reviewer preference。本文件不编码项目、reviewer、技术、Task 大小或历史 incident
案例作为判据。

**存量 Authority 整改的触发（既有事件，不新增事件类型）：** 现有 Authority 的内部互斥定义、
跨文档不一致、已被新决定取代却仍作为当前规则的旧定义，以及 approved 要求缺少技术或验收
映射的完整性缺口，都在本步骤被识别为已闭合的可观察事实；两侧都能重建为 current 且属同一
scope 的矛盾，作为已存在的边界事件（新实质工作 / invalidation）进入既有 Authority 变更 /
Propose route，复用现有 route code 与 `authority-update` 机械边界，不新增状态、事件、route
code 或 Gate。任一侧 currentness 不成立于当前 basis 时，先走既有 evidence / recovery route，
不据此改写 Authority。

**技术可行性与用户决策的分界：** Brain 在处理来自 Plan、Result 或 Finding 的方案取舍时，应依据当前 Authority 与可重读技术证据判断问题性质，并按以下顺序逐级判断；每一级都只引用既有 owner，不新增 route code、状态或 Gate：

1. **性质与证据**：先确认问题类型与当前证据，说明普通流程为何无法解决（读本步骤 ARBITRATE 的判据与当前 Authority）。
2. **技术未决**：技术事实不足以判断（含“必须真实运行才能确认的行为”）→ 按 `.agents/contracts/brain/shared/technical-unknown.md` 的 §Evidence-need routing 二选一取证据：必须真实运行 → `prototype`；其余技术未决 → `researcher`，并按 `.agents/contracts/brain/shared/research.md` 与 `.agents/contracts/brain/shared/prototype.md` 的 §Use when 取派发前置。技术未决不构成 `HUMAN_REQUIRED`。
3. **规范冲突**：事实足够但规范互斥、或与 current Authority 冲突 → 走本步骤的存量 Authority 整改 route（`authority-update`），按受影响 Authority 派对应 Propose owner。
4. **产品意图**：规范足够但产品意图、权限或验收口径不清 → 交 `prd` / `general` 读取指导文档与历史用户裁定，确认是否真的是当前需求缺口。
5. **用户决策**：仅当 1–4 都已排除、剩余缺口确实是产品、权限或验收取舍时，才确认 `USER_DECISION_REQUIRED`，并由 Brain 形成局部 `HUMAN_REQUIRED`。

反例：技术 blocker 不得因“暂时答不出”升级为 `USER_DECISION_REQUIRED` / `HUMAN_REQUIRED`。若技术结论已经经过验证并由当前 owner 吸收，则使用现有合法路由继续，无需重复研究。

**完成标准：** 每个拟升级为用户决策的事项，都能指出具体尚缺的产品、权限或验收决定及其可重读依据；技术未决事项已交由现有技术调查 owner 处理。方案数量或 Plan 自述的“需要用户确认”不单独构成产品决策缺口。

**Step 4 — ROUTE**：只发送稳定 identities、bindings、refs、Brain-owned 授权与
launch 所需 ephemeral transport identity；具体发送内容与 dispatch 顺序见 §5
Global Dispatch Rule。接收 Role 自行决定其内部方法。

**存量整改的 route 目标由问题性质决定：** 产品语义冲突 → `prd`；技术规范冲突 → `tech-spec`；
产品与技术同时变化 → 先 `prd` 后 `tech-spec`；代码偏离正确规范 → 对应实现 owner；技术事实
不足 → Researcher / Prototype；跨 Owner 冲突 → Brain 仲裁后按受影响 Authority 分别路由。正式
Planning/SPV `AUTHORITY_GAP` 的 owner 与 route 不变。

完成标准：目标 owner 能仅凭 canonical refs 执行，无需 Brain 编写的 semantic rewrite。

### 2.2 同轮多 Stage 并行推进（FR-025）

本节只写 Brain 在既有 owner 之上的操作纪律。准入、候选排序、冲突授权与重建的唯一语义 owner 是 `tech-spec/contracts.md#/entities/parallel-stage-integration-contract` §4.7；本文件不复制其正文，也不新增调度器、持久队列或第二套准入判据。

- **准入与派发。** Brain 在每一次 `PLAN_READY` 接纳后、以及每次准备派发或进入空闲集成位置前，重新读取当前 Map 的 `depends_on` 与各 Stage 的当前事实：只有 Plan 已接纳、全部直接与传递 `depends_on` 的目标 Stage 均已满足、且自身没有未决条件的 Stage 才可派发。声明路径相交不参与准入。Map / Plan / 当前事实无法可靠重读时，停在受影响链并具名报告，不猜可运行集合。读取只消费既有 `status`（可按 Stage 寻址）、`work-item` 与 `stage-readiness` 的只读结果。
- **候选选择。** Brain 在每个空闲的集成位置刷新当前 `READY_TO_INTEGRATE` 候选集合，按 immutable candidate base/commit 的 exact changed-file 集计算**去重**后的路径数，再以 Stage ID、Slice ID 的 **UTF-8** 字节序破同大小；取最小键。后到候选不抢占正在执行的 `integration apply`；每次 apply 记录其实际 `pre_integration_head`。**重启**后仅按当前 Git/MES 事实重建同一选择，不依赖旧对话、旧输出或持久队列。
- **单写入方。** 同一 cycle 只有**唯一 Brain** 推进者与一个 MES 写入发起方；所有 normal durable 写入只经既有 MES **transaction layer** 的锁与校验。并发的第二 Brain 写入必须得到既有 typed `conflict`，且**零副作用**；不重试、不夺取他人锁，也不因并行 Stage 增多而放宽任何写入前置。
- **局部继续。** Stage-scoped / Slice-scoped 的 `HUMAN_REQUIRED` 只暂停受影响 Stage 及其真实**依赖后代**；其他**独立 Stage** 继续按本节推进。只有既有**全轮** stop 判定（`status` 的 `flow_stop` / `blockers` 与 `next_step`）证明全部剩余 Stage 均等待时，才停止整轮；局部缺口、等待回复与技术缺口都不单独构成全局停止。

## 3. Trigger → Flow → Exit

| Trigger | Flow / owner entry | Exit / next boundary |
|---|---|---|
| 新产品范围、行为或验收需要建立/修改（含历史 `PROJECT_READY` 后的新实质工作 / 新一轮交付） | Propose：串行派发两个 HITL 内容生产 Role —— `prd`（第一段）→ 接纳其 contribution 后 `tech-spec`（第二段）；两段信封经 `packages/runtime/src/envelope/registry.ts` 的同一静态 registry 同源 `construct`/`validate`（CLI 形态 `envelope construct --kind <kind>` 与 `envelope validate --kind <kind>`，kind 取 `authority_contribution` / `contribution_complete`），字段闭集由该入口声明；`tech-spec` 判定存在 frontend scope 时在 `tech-spec/frontend.md` 交付后端交接部分（仅后端接口与后端对前端的影响；前端技术规范细节与 Design prototype 由用户在前端独立轨自行加载 `.agents/skills/frontend-tech/SKILL.md` 补全）；Brain 只派发、路由、fresh-read 验收并宣布 `PROPOSE_READY`，不撰写或改写 PRD/tech-spec 内容 | `PROPOSE_READY` → 进入该 delivery cycle 的 Planning；post-ready 新实质工作不得绕过 Propose；现有 Authority 的存量整改走同一 Propose：入口是 §2.1 的存量整改触发，按该处 owner 规则只把受影响 Authority 派给串行两段（`prd` → `tech-spec`），不因该问题新建 Flow、Gate 或状态；接纳 contribution 时 Brain 独立重读并逐项确认 current Authority、问题清单、改动范围、跨文件一致性、验证结果与未决事项 owner，`contribution_complete` 的 readiness / self_check 只是该段自查；同一接纳动作内确认 Authority 洁净度——正文留长期产品/技术规则而非当前实施进度或库存快照、迁出的实施状态与测试结果及历史细节仍可从 Plan/Task/Evidence/Archive 重读、稳定规范 ID 与规范数量及唯一 owner 未被误删、发现的污染交回对应 owner 而 Brain 不改写正文；洁净度确认只在该 Propose / `authority-update` 事件执行，不派生 per-turn 或无关 Authority 的全量扫描 |
| current `PROPOSE_READY`（及其它 Planning 触发如 上一 Stage `STAGE_ACCEPTED` / Replan） | Planning：Planning Flow Contract（`.agents/contracts/brain/automation/planning.md`）→ dispatch `planner`；SPV 使用独立的 `stage-plan-verifier` review-loop Role | fresh SPV `PLAN_READY` 被接纳 → Execute |
| accepted Plan 就绪且存在 dependency-ready Slice | Execute：Execute Flow Contract（`.agents/contracts/brain/automation/execute.md`）/ Worker lane | Slice candidate → CV；按 `execute.md` §2.7 完整 Stage readiness 交接 → `EXECUTION_READY_FOR_REVIEW` → Stage Review |
| recovery candidate + fresh SPV `PLAN_READY` + exact frozen/forensic/audit tuple + quarantine + Brain bounded authorization | `MES_MAINTENANCE` Execute/Worker lane | evidence-only Slice candidate → CV PASS → Git candidate/integration/cleanup evidence → maintenance Review；不写 MES、不进入 normal Stage/terminal acceptance |
| `SLICE_CANDIDATE_READY` | Slice-level `code-verifier` | `PASS` → Execute freeze-and-boundary 流程；`FINDINGS` / `BLOCKED` → Brain arbitration |
| CV `PASS` 且 candidate ref durable | Integration：`.agents/contracts/brain/automation/integration.md` | `NORMAL` → `INTEGRATED`；`MES_MAINTENANCE` → Git evidence integration；maintenance 完成后 → evidence-only maintenance Review，不写 MES |
| `EXECUTION_READY_FOR_REVIEW` | Stage Review：`stage-reviewer` | `STAGE_ACCEPTED` → Map 的下一 Stage 进入 Planning（Brain 按 current Map + MES/Git facts route）或产生本轮 `PROJECT_READY` |
| verifier/reviewer finding 或事务 blocker | Brain arbitration / recovery | repair、Replan、Propose、Research/Prototype、HUMAN_REQUIRED 或 typed blocker |
| shared MES writer integrity incident | Brain 按 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「故障影响」判定受影响操作；writer 修复入口读 `mes.md`「Maintenance/recovery implementation boundary」及 `execute.md` §3 | 维护 / controlled recovery 按 MES owner 闭合；再按 `agent-lifecycle.md` §7 重建 binding，由 Brain 做 impact decision |
| Agent/Host/Link/Brain loss 或 binding 失效 | Recovery | `RECOVER`、`REUSE`、`FRESH` 或 typed blocker |
| `MES_RECOVERY_REQUIRED`（exact MES pre-image unrecoverable） | Recovery/integrity branch：Brain 保持 blocker；current Technical Authority owner 先定义不依赖 NORMAL writer 的 `MES_MAINTENANCE` seam；Planner 只在 Authority closure 后产出 remediation/recovery candidate，fresh SPV 验证 | forensic/audit → candidate boundary → fresh SPV `PLAN_READY` → `MES_MAINTENANCE` bounded evidence-only Worker/CV/Git/Review → fresh exact-bound recovery candidate/SPV → one controlled transaction → immediate quarantine → rehydrate/audit/restart → affected Stage `resume` / `replan` / `restart` |
| 全部计划内 Stage `STAGE_ACCEPTED` 且本轮收口核对台账未覆盖全部目标 | 交付收口目标核对：本文件 §3.2 → 派 `general` 的收口分支（`general_closeout_dispatch`）；台账有 gap ⇒ 本轮新增 Stage 并重新核对，无法完成 ⇒ `human-required` | brain |
| 全部计划内 Stage 正式接纳**且收口核对无未处置 gap** | Evidence terminal unit（flow-evidence-owner） | 发布本次 project-ready Evidence unit；随后以该 unit 的 exact `evidence_basis` 地址做一次只读回显核验（owner：`.agents/contracts/brain/automation/runtime.md#/entities/current-terminal-public-status`；裸 `status` 在该形态的合法读数即 idle `NONE`）；提醒 PM；历史结论按自身依据保留，产品验收由用户完成 |


### 3.1 Event-local fresh-read pointers
<!-- dup:wf-read-owner-L139 -->
选定 owner 之后的派发顺序、载体判定与发送边界在 §5.1；本节的表只回答「该读哪个 owner」。
<!-- /dup:wf-read-owner-L139 -->

以下 pointer 绑定真实事件；事件发生时先 fresh-read **唯一 owner 中当前事件对应的 branch section**（如 `planning.md#2.2`、`execute.md#2.3`），不整载 Flow Contract 的其它 branch，杜绝在 context 中同时暴露 future downstream sequence；再沿本节 Trigger → Flow → Exit 执行。普通同一 Flow 内连续动作不要求重读全部 Contract。

<!-- dup:wf-read-owner-L143 -->
**owner 列与 WHEN 键（机器可读约定）**：每行 `WHEN` 恰一个 canonical 键（反引号包裹、全表唯一）；第三列 `owner` 取自闭集 `status | wol | mes | brain`，声明该键的可观察承接面——`status`：`status` 投影可观察该状态，并必须产出以该键为键名的 cue；`wol`：WOL 两栏事务结果（`{operation, runtime, mes}` 的 closed 列态）承接；`mes`：MES durable 事实或 typed 写入拒绝承接；`brain`：Brain 侧 Link 结果 / 生命周期 / 仲裁事件，承接是 Brain 按本行 fresh-read 的纪律本身，无机械 cue 义务。`status` 只对 `owner=status` 行投影 cue：cue = 该行 `WHEN` 键 + 该行 `READ` 指针（语义见 `tech-spec/contracts.md#/entities/status-read-face-currentness-contract`），由 §3.1 机械投影，不做路由决定、不建第二张状态映射表；cue 键集合与 `owner=status` 行的双向一致由 `tech-spec/acceptance.md#/entities/STATIC-54` 校验。
<!-- /dup:wf-read-owner-L143 -->

| WHEN | READ | owner |
|---|---|---|
| `CANDIDATE_PLAN_READY` | Planning branch：`.agents/contracts/brain/automation/planning.md#2.2`（+ `.agents/contracts/brain/automation/commit-boundary.md`） | brain |
| `SPV_FINDINGS` | Planning branch：`.agents/contracts/brain/automation/planning.md#2.3`；仅当 Finding 跨 binding boundary 或同一 failure family 再现时另读 `.agents/contracts/brain/automation/finding-convergence.md` | brain |
| `MAP_REVIEW_REQUEST` | Planning 首次分支：每轮首次 Stage 计划前的 Map 完整性审查——`.agents/contracts/brain/automation/planning.md` §2.1（C4/U17 两步）+ `.agents/skills/stage-plan-verifier/references/stage-plan-verifier-template.md`（Map-only 分支 `expected_result: MAP_READY`）；判据 `tech-spec/acceptance.md#/entities/E2E-83` | brain |
| `SPV_BLOCKED` | Planning branch：`.agents/contracts/brain/automation/planning.md#2.3`（blocker 分类 route） | brain |
| `PLAN_READY` | Planning branch：`.agents/contracts/brain/automation/planning.md#2.4`（Plan acceptance / continuation / close）；生命周期另读 `.agents/contracts/brain/automation/agent-lifecycle.md`；MES durable write 另读 `.agents/contracts/brain/automation/mes.md`；同轮多 Stage 并行准入另读本文件 §2.2（FR-025） | brain |
| `plan_candidate` | Planning branch：`.agents/contracts/brain/automation/planning.md#2.2`（+ `.agents/contracts/brain/automation/commit-boundary.md`）；裸读 `plan_candidate` 的成因（读集未命名该对）与 `--evidence-basis` 复核指针：`tech-spec/contracts.md#2.3`（S98 台账 1.3 增量）/ `tech-spec/contracts.md#2.3.2`（⑩） | status |
| `verified` | Planning branch：`.agents/contracts/brain/automation/planning.md#2.4`（+ `.agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-succession`） | status |
| `accepted` | Planning branch：`.agents/contracts/brain/automation/planning.md#2.4`（+ `.agents/contracts/brain/automation/execute.md`） | status |
| `SLICE_CANDIDATE_READY` | Execute branch：`.agents/contracts/brain/automation/execute.md#2.3`（+ CV 派发） | status |
| `CV_FINDINGS` | Execute branch：`.agents/contracts/brain/automation/execute.md#2.4`（CV dispatch / repair / recheck 同分支）；仅当 Finding 跨 binding boundary 或同一 failure family 再现时另读 `.agents/contracts/brain/automation/finding-convergence.md` 与 `.agents/contracts/brain/automation/multi-round-repair.md` | brain |
| `CV_PASS` | Execute branch：`.agents/contracts/brain/automation/execute.md#2.5`（candidate publication）；Git boundary 另读 `.agents/contracts/brain/automation/commit-boundary.md` | brain |
| `WORKER_RESULT` | Execute branch：`.agents/contracts/brain/automation/execute.md#2.2`；Result binding / 生命周期读 `.agents/contracts/brain/automation/agent-lifecycle.md` §4；acceptance barrier 读 `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier`；Result envelope 字段读 `.agents/skills/worker/references/worker-template.md`；NORMAL durable write 另读 `.agents/contracts/brain/automation/mes.md` | brain |
| `TASK_RESULT_ACK` | Execute branch：`.agents/contracts/brain/automation/execute.md#2.2`；ACK / 生命周期读 `.agents/contracts/brain/automation/agent-lifecycle.md` §4.1；acceptance barrier 读 `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier`；ACK 字段读 `.agents/skills/worker/references/worker-template.md`（ACK 不 MES 持久化，status 不可观察） | brain |
| `ROLE_RESULT_LIFECYCLE` | 其它角色 Result acceptance、lifecycle continuation、recall/reset 或准备 `herdr_link_close`：`.agents/contracts/brain/automation/agent-lifecycle.md` 对应 role row；NORMAL durable Result/Finding write 另读 `.agents/contracts/brain/automation/mes.md`，Git transaction 另读其 owner | brain |
| `MES_DECISION` | MES read/write/status decision：`.agents/contracts/brain/automation/mes.md` | brain |
| `GIT_BOUNDARY` | Git boundary request 或 candidate freeze：`.agents/contracts/brain/automation/commit-boundary.md` | brain |
| `READY_TO_INTEGRATE` | `.agents/contracts/brain/automation/integration.md`（+ `.agents/contracts/brain/automation/execute.md#2.6`）；生命周期判断另读 `.agents/contracts/brain/automation/agent-lifecycle.md`；同轮候选刷新与排序另读本文件 §2.2（FR-025） | status |
| `INTEGRATION_REQUEST` | `.agents/contracts/brain/automation/integration.md` §Integration request（closed） | brain |
| `INTEGRATION_FAILURE` | `.agents/contracts/brain/automation/integration.md` §Recovery 与返回码（`INTEGRATION.*`）；重读当前 durable Git 事实后路由恢复决策 | brain |
| `STAGE_REVIEW_DISPATCH` | `.agents/contracts/brain/automation/stage-review.md` dispatch / Review packet 纪律；生命周期判断才另读 `.agents/contracts/brain/automation/agent-lifecycle.md` | brain |
| `STAGE_REVIEW_PASS` | `.agents/contracts/brain/automation/stage-review.md` 对应分支（PASS / recheck）；生命周期判断才另读 `.agents/contracts/brain/automation/agent-lifecycle.md`（retain/close/reset 读其 §6） | brain |
| `STAGE_REVIEW_FINDINGS` | 裁决前：`.agents/contracts/brain/automation/stage-review.md` 的 **Operational verdict** 与 **Bounded recheck** | brain |
| `STAGE_REVIEW_BLOCKED` | `.agents/contracts/brain/automation/stage-review.md` 的 typed recovery 分支 | brain |
| `FINDING_CONVERGENCE` | Finding 跨 binding boundary 或同一 failure family 再现：`.agents/contracts/brain/automation/finding-convergence.md`；首次局部 Finding 继续既有 arbitration route | brain |
| `FINDING_DISPOSITION` | 发起 `FINDING_DISPOSITION` 前：`.agents/contracts/brain/automation/mes.md` 的 **Finding disposition**（其指向 Framework 唯一 `finding-disposition-contract`）；先确认同一 Finding 的分类可唯一解释，再写入；跨 Stage 单题与局部继续另读 `tech-spec/contracts.md#/entities/parallel-stage-integration-contract` §4.7（FR-025） | brain |
| `TECHNICAL_UNKNOWN` | `TECHNICAL_UNKNOWN`，或路由前发现技术可行性尚未闭合：`.agents/contracts/brain/automation/technical-unknown.md` | brain |
| `research_input_request` | Researcher 协作：`.agents/contracts/brain/automation/research.md` §Research input sufficiency and clarification / §Intermediate collaboration messages；同一研究任务内的协作交互，不换 `actionToken`、不构成阶段转换、不产生 MES 记录 | brain |
| `research_input_response` | Researcher 协作：`.agents/contracts/brain/automation/research.md` 同两节；Brain 回复补充信息、明确批准一个工作假设、或回复无法提供（后者按既有 route 收束）后该研究继续，回复前该任务不推进 | brain |
| `LIFECYCLE_LOSS_RECOVERY` | Agent/Host/Link loss、binding invalidation、cancel/reset/recovery：`.agents/contracts/brain/automation/agent-lifecycle.md` §7 + 当前 branch owner；事实重建依据读 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「恢复依据」 | brain |
| `CONTEXT_PRESSURE` | context/tool-output pressure：同一 Flow 内按需清理已消费的工具输出；真正跨 Flow 时才按本文件 §4「Cross-Flow Context Rollover」切换上下文。未解决的约束与证据继续保留；不推导 Agent completion | brain |
| `cycle-closed` | `.agents/contracts/brain/automation/runtime.md#/entities/current-terminal-public-status`（closed-cycle 观察）；cycle 收口后的跨 Flow 路由另读本文件 §4 与 §7 | status |
| `AUTHORITY_GAP` | `.agents/contracts/brain/automation/runtime.md#/entities/status-projection-contract`（typed `AUTHORITY_GAP` 族 / currentness 判据）；仲裁路由另读本文件 §2.1 | status |
| `MES_RECOVERY_REQUIRED` | `.agents/contracts/brain/automation/mes.md`「Maintenance/recovery implementation boundary」+ `.agents/contracts/brain/automation/runtime.md#/entities/append-only-no-backfill`；本文件 §7 的 `MES_RECOVERY_REQUIRED` 纪律。**C3 cue 条件**：只在恢复阻塞成立期间投影——incident 成立且尚无合法 `recovery_baseline` 完成重基线；判定输入是 durable fact 关系，不读 incident 档案文本里的固定字符串。判据 `tech-spec/acceptance.md#/entities/E2E-76` | status |
| `stop` | 整轮停止前读 `.agents/contracts/brain/automation/workflow.md#7` | status |
| `WOL_CLEANUP_CLEANED` | `tech-spec/contracts.md#/entities/wol-coordination-contract` + `.agents/contracts/brain/automation/execute.md#2.7`；cleanup gate：`tech-spec/contracts.md#/entities/cleanup-worktree-readability-gate-contract` | wol |
| `WOL_CLEANUP_PARTIAL` | `tech-spec/contracts.md#/entities/wol-coordination-contract`（Runtime 成功、MES typed no-write 的半成功，不回滚 Runtime；修复后按原请求重放收敛） | wol |
| `WOL_CLEANUP_REFUSED` | `tech-spec/contracts.md#/entities/wol-coordination-contract`（Runtime 拒绝 ⇒ MES `not-attempted`） | wol |
| `WOL_STAGE_ROTATION_EXITED` | `tech-spec/contracts.md#/entities/wol-coordination-contract` + `.agents/contracts/brain/automation/rotation.md#/entities/mes-working-set-rotation` / `#/entities/mes-working-set-exit` | wol |
| `WOL_STAGE_ROTATION_ALREADY_EXITED` | `tech-spec/contracts.md#/entities/wol-coordination-contract` + `.agents/contracts/brain/automation/rotation.md#/entities/mes-working-set-exit`（幂等重放：空批次 `already-exited`，零写、不轮换 previous） | wol |
| `WOL_STAGE_ROTATION_REFUSED` | `tech-spec/contracts.md#/entities/wol-coordination-contract` + `.agents/contracts/brain/automation/rotation.md#/entities/mes-working-set-exit`（MES `WORKING_SET_EXIT.*` 拒绝、Runtime 已成功不回滚；或 Runtime 拒绝 ⇒ MES `not-attempted`） | wol |
| `MES_OWNER_DEAD` | `.agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary`（lock owner 诊断 `owner-dead` ⇒ typed 写入拒绝，不夺取、不因超时判 stale） | mes |
| `MES_INTEGRITY_NO_WRITE` | `.agents/contracts/brain/automation/mes.md`「Maintenance/recovery implementation boundary」+ `.agents/contracts/brain/automation/runtime.md#/entities/mes-integrity-recovery-branch`（integrity incident 冻结 store ⇒ NORMAL writes typed no-write） | mes |
| `MES_CONTROLLED_RECOVERY` | `.agents/contracts/brain/automation/runtime.md#/entities/append-only-no-backfill` + `#/entities/mes-maintenance-recovery-boundary`（authorized controlled recovery transaction 建立 `recovery_baseline` epoch，recovery epoch ≠ delivery cycle） | mes |

**各 owner 机械缺行的承接面判据**（键名由上表定义；判定只依赖对应 owner 的已有可观察事实，不推断 Brain 下一步动作；承接面的机器语义唯一属于所引 owner，本段只定义键↔可观察形态的对应，不复制第二份 operational 正文；**条数不在正文计数**——以 §3.1 表格里该 owner 的实际行集为准，计数只留在静态腿 / 测试侧）：
- `owner=status`（判据形态如下；行集以 §3.1 表格为准，不在正文计条数）：`cycle-closed` = status 投影的 closed-cycle 观察；`AUTHORITY_GAP` = status 的 typed `AUTHORITY_GAP` 拒绝；`MES_RECOVERY_REQUIRED` = **durable fact 关系判定**——某 incident 由 durable fact 声明需恢复、且尚无合法 `recovery_baseline` epoch 完成重基线；判定输入是 durable fact 关系，**不读 incident 档案文本里的固定字符串**（档案里的 `status` 是捕获时的历史标记，不是当前阻塞的报告）；`SLICE_CANDIDATE_READY` = status 的 Execute L2 投影中，当前 Stage + cycle 的 Slice frontier 状态等于 `SLICE_CANDIDATE_READY` 时；`READY_TO_INTEGRATE` = 同一 Slice frontier 状态等于 `READY_TO_INTEGRATE` 时；`plan_candidate` / `verified` / `accepted` = status 的 Planning 窗口只读观察三值（值谓词、窗口开闭、有界 Git 锚点读取与 fail-closed 见 `.agents/contracts/brain/automation/runtime.md#/entities/status-projection-contract` C3），窗口持续期间每次 `status` 投影对应行；`map_pending` 为负语义，不是 cue 键，无对应行。Slice frontier 两条的判据写成条件式：只在 status 能观察到该 Slice frontier 状态时投影，`MES_MAINTENANCE` lane 不写 MES fact，因此这两条 cue 在该 lane 不可观察（不是被抑制）。**cue 是状态路标，不是「事件已到」**：状态持续期间每次 `status` 都投影该行；该 Slice 的 CV / 集成工作是否真的已在办，由 Brain 依 Link / lifecycle 事实判定，不由 cue 判定（cue 仍只是该行 `WHEN` 键 + `READ` 指针的机械投影）。**设计事实（现行模型）**：closed MES schema 只有 `recovery_baseline.forensic_ref` 一个携带 incident 身份的 durable 字段，而携带它的每个 fact 同时完成它所命名的 epoch ⇒「已声明 ∖ 已完成」恒为空 ⇒ `MES_RECOVERY_REQUIRED` 在现行模型下**正腿不可达**（设计事实，不是漏接；该行按用户裁定保留为路标，一旦出现声明「未闭合 incident」的 durable 关系即按该关系投影，零新增 fact kind / 字段）。各 `owner=status` 行的 cue 实现存在性由 STATIC-54 判据 1 机械校验（已实现并通过：`tests/s63-status-cue-static.test.mjs`，E2E-76 / STATIC-54）。
- `owner=wol` cleanup 双栏：以 WOL 两栏 outcome 的 closed 列态判定——`WOL_CLEANUP_CLEANED` = runtime `success` ∧ mes `success`；`WOL_CLEANUP_PARTIAL` = runtime `success` ∧ mes `rejected`（半成功，不回滚 Runtime）；`WOL_CLEANUP_REFUSED` = runtime `rejected` ∧ mes `not-attempted`。
- `owner=wol` stage-rotation 三态：`WOL_STAGE_ROTATION_EXITED` = mes exit `exited`；`WOL_STAGE_ROTATION_ALREADY_EXITED` = mes exit `already-exited`（幂等）；`WOL_STAGE_ROTATION_REFUSED` = mes `rejected`（`WORKING_SET_EXIT.*`，Runtime 已成功不回滚）或 runtime `rejected`（mes `not-attempted`）。
- `owner=mes`：`MES_OWNER_DEAD` = lock owner 诊断 `owner-dead` ⇒ typed 写入拒绝；`MES_INTEGRITY_NO_WRITE` = integrity incident 冻结 store ⇒ NORMAL writes typed no-write；`MES_CONTROLLED_RECOVERY` = authorized controlled recovery transaction 建立 `recovery_baseline` epoch。

`PLAN_READY`、Task 完成、CV `PASS` 和 `INTEGRATED` 都只触发各自表中的下一
边界，不越过未完成的 Flow。SPV、CV 和 Stage Reviewer 的 claimed route 不能绕过
Brain arbitration 直接驱动迁移。

### 3.2 交付收口目标核对

所有计划内 Stage 被接纳后、发布 terminal 之前，Brain 派 `general` one-shot 逐项核对**本轮最初目标**与已交付证据：缺口 = 该项没有被可重读证据承接。核对不重审 Stage、不替代 Stage Review，也不是 Project Reviewer / 额外 Gate。有缺口 ⇒ 本轮新增 Stage 补齐；无法完成 ⇒ `human-required`。核对台账形态与判据见 `tech-spec/contracts.md#/entities/cycle-closing-goal-verification-contract`、`tech-spec/acceptance.md#/entities/E2E-84`。
### 3.3 工作项查阅纪律（推进前 / 结果后）

- **推进前 fresh read**：每次进入 §3.1 的 event-local 分支，并在任何 MES/Git 写入、结果接纳或派发之前，先运行只读 `proofloop work-item`，以返回的 L2 记录（`work_item`）与 `pointers` 作为本次推进的唯一查阅入口；不用对话记忆、上一轮输出或 status 摘要替代。返回 typed gap 时按该 gap 的 `code` / 原因 / `read` 指针先补齐事实或走既有 blocker route；不猜测工作项，也不在查询之外另建一个当前项判定。
- **结果后只取本条指引**：角色结果经既有接纳路径校验后，只取该结果对应的一句去向指引（形态与不变量见 `tech-spec/contracts.md#1.7`；结果承接输出的字段闭集归 `.agents/skills/worker/references/worker-template.md`）。结果到达前，查询返回的 `per_result` pending 条目不渲染 route code / 指针 / 承接方，不得用查询面提前补出等待分支的去向。
- 两处查阅都只是只读指针补给：查询不判完成、不 route、不派发，也不成为写入前置；推进判定仍只由 Brain 依当前 binding 与既有校验持有。
- **推断状态不冒充当前声明（S93-A-T02）**：`work-item` 返回的状态可能是由 Task facts 收敛推出的**派生值**（`selected_by` 中带 `basis=task-facts-inferred`，例如全部 current Task `TASK_COMPLETE` 推出 `SLICE_CANDIDATE_READY`），它不是 Worker 的当前声明，也不等于 Task 完成：Task 完成只说明事实已收敛，声明仍须由仍在该 Work 的 Worker 明确给出。当前声明缺失时，向仍持有该 Work 的 Worker 补取（同一 lane 的 current Task 继续，见 `.agents/contracts/brain/automation/agent-lifecycle.md#5.1`），且**同一 Link 会话内只补取一次**（S100-C-T04 / PO-S100-C-05）：不轮询、不重复索取、不新增暂停握手或声明类型，该次补取只接受正式声明或既有结构化 blocker；补取不到即按既有恢复路径处理；版本变更（generation / Work / lane token）后不采用旧声明，按当前 binding 重新取得；Worker 失联则走既有恢复入口（`.agents/contracts/brain/automation/agent-lifecycle.md#7`），不把推断值或旧声明当作完成证据。
- **观察面只描述已出现的事实（S93-A-T02）**：`work-item` 的 EXECUTE working set 只含已出现在 facts 里的 Slice，「没有活动 Slice」不等于完整 planned Slice 集合已清理或已收口。完整 planned 集合与阶段就绪由 Execute 收口段的一次只读 `proofloop stage-readiness` 给出（`.agents/contracts/brain/automation/execute.md#2.7`）；`work-item` 不派发、不判完成，也不成为写入前置。
- **两代已接纳计划并存时的当前状态来源（S93-A-T02）**：同一 Stage 两代已接纳计划并存时，当前状态由同一 `delivery_cycle_id` 的持久事实与唯一 generation tip 推导（`.agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-succession`）；来自初始化记录（seed / init metadata）的显示只作历史或回退说明，不作为当前计划依据，也不用于选代。

## 4. Cross-Flow transitions and completion

- Planning-entry 判定只属于 Brain：Brain 准备 dispatch Planning 时依次 ① 确保 MES initialized（MES 可更早独立初始化，只建立 infrastructure metadata，不产生 operational facts）② 做 fresh Authority path presence observation（四个 canonical path：`PRD.md`、`tech-spec/architecture.md`、`tech-spec/contracts.md`、`tech-spec/acceptance.md`，只返回 present / missing / unreadable，read-only）③ missing/unreadable → 停留在 Propose 并把精确路径交给 Propose owner；all present → Brain 按当前 Propose completion criterion 验证内容 ④ Brain 接纳 current `PROPOSE_READY` ⑤ 只有 `MES initialized + current PROPOSE_READY` 时按 Planning Flow Contract（`.agents/contracts/brain/automation/planning.md`）dispatch `planner`。不新增 `PLANNING_READY` 或其它 gate 状态；Brain 不规定 Propose 内先补哪个文档；Planner 不承担该判定或该 gate。MES initialization 的完整语义由 `.agents/contracts/brain/automation/mes.md` 持有，本文件只保留上述 pointer / local prerequisite。
- 存在 frontend scope 时，`PROPOSE_READY` 只交付 `tech-spec/frontend.md` 的后端交接部分与前端范围提示，不绑定前端 handoff；Brain 向用户说明可自行加载 `.agents/skills/frontend-tech/SKILL.md` 在独立前端轨补全前端技术规范与 Design prototype。用户明确确认前端技术规范并由 `frontend-tech` 按该技能提交边界提交 git 后，Brain 只对该提交的精确 blob 机械使用既有 Host 工具 `proofloop_frontend_handoff` 的 `record` 记录本轮前端范围绑定：`delivery_cycle_id` + `tech-spec/frontend.md` 路径 + 该提交 + blob sha256（不审内容、不改 `frontend.md`）。只有该绑定构成当前前端范围；仅工作树存在文件、旧轮次、错摘要或不可读提交均不呈现为当前范围。`tech-spec` 判定无 frontend scope、未产出 `tech-spec/frontend.md` 时记「无前端范围」，原 Propose 正常完成。不新增 MES fact、Evidence unit、角色、信封 kind 或 CLI operation。
- 有已记录的前端范围绑定时，Brain 向用户呈现精确范围与原件定位，并给出用户自行启动的独立执行/评审入口（`.agents/skills/frontend-execute/SKILL.md` / `.agents/skills/frontend-review/SKILL.md`）。Brain 不自动派发、提醒或代评；前端活动不进入 Thin Plan、JIT、Work Packet、lane、CV、`integration apply`、Stage Review 或 MES。
- **前端批次并入路由**：用户同意合并且独立评审结论对应当前批次提交后，Brain 在既有并入窗口调用 `frontend-merge / batch`，绑定已记录的前端范围、主仓 HEAD 和批次 HEAD。成功后从同一合并提交读回双亲和批次记录。窗口未到就待并入，版本漂移就重读；有真实冲突，在前端分支修正并复核受影响部分。主仓合并只走受控入口。
- 省成本的重点是少切批、少重验，不是少评审。按用户能独立用到的成果切批，例如「从首页找到待确认 → 回到原表单 → 确认后首页更新」作为一个批次，不把页面、接线、状态和测试分开送审。批次内先跑针对性验证；合并后能证明内容和覆盖范围一致就复用证据，不一致只补实际合并树受影响的路径，再按现有要求跑最终回归。并行开发照旧，只在写主仓时排队。
- 前端收口：发布 `PROJECT_READY` 前，Brain 用 Host 工具 `proofloop_frontend_dialog` 的 `status` 按当前 `delivery_cycle_id` / 已记录前端范围摘要核对已有 `adoption` 与本会话已记录的询问。`ask` 时只能使用 `prepare_question` 返回的唯一问句并原样发出（询问记录先于发送冻结）；`asked_unanswered`、`answered_not_confirmed`、`send_unknown` 均不重发、不催促、不等待，按原 FR-008 条件继续。只有 `confirmed_reply` 返回的 `confirmation_entry_id` 可交给既有 `frontend-merge` 的 `adoption` 边界，Brain 不代签。无已记录前端范围时不询问；新 handoff 摘要独立核对。
- Planning 只有在 fresh SPV 返回 `PLAN_READY` 且 Brain 完成 Plan acceptance 后才
  允许 Execute；candidate Plan 不自动成为 accepted Plan。
- Execute 只有按 `execute.md` §2.7 对完整 accepted Stage 取得 `EXECUTION_READY_FOR_REVIEW` 后才进入 Stage Review；Reviewer 的独立重证与接纳条件由 `stage-review.md` 持有。
- Stage Review 只有在三轴 Outcome、Composition、Authority 全部通过并绑定当前
  integrated snapshot 后才写 `STAGE_ACCEPTED`。
- finding 必须先回 Brain；Brain 不使用模糊的“当前 Authority”自行解释，也不在 workflow 复制 phase 到 Authority 文件的映射；Brain 使用 current Flow binding + canonical Contract/Skill pointer 取得 normative basis，再结合 current MES/Git/code reality 做 disposition，再选择 repair、Replan、Propose、Research/Prototype、局部 `HUMAN_REQUIRED` 或 recovery。workflow 不成为第二个 Authority mapping owner。
- 共享 MES writer integrity incident 的跨 Flow 决策先读 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「故障影响」，按当前操作确认授权；public `EXECUTE` projection 不替代授权。writer 修复按 `mes.md`「Maintenance/recovery implementation boundary」进入 `execute.md` §3 的 evidence-only branch。
- User presence, a new user message, and ephemeral transport state are not Flow continuation prerequisites. Only a Brain-confirmed real `USER_DECISION_REQUIRED` forms local `HUMAN_REQUIRED`.
- `PROJECT_READY` 只关闭当时的 planned Stage set；历史结论按自身 planned set / 交付依据保持有效，不派发 Project Reviewer，不新增
  Project Gate 或自动产品验收。历史 terminal 不单独决定当前 workflow 的终态；新的实质工作必须回到 Propose。
- Cross-Flow Context Rollover（跨 Flow 上下文切换）：Routing Boundary 已确认并选定 next Flow 后，Brain 按固定顺序切换工作集——保留 unresolved Finding/blocker、cross-Flow 仍需要的 handoff 与用户仍有效的目标/约束 → 用 `ctx_reduce` retirement 旧 Flow 已消费完的工作上下文 → fresh-read 下一 Flow canonical working set → dispatch。canonical working set 仍由本文件 §6 的 owner pointer 与各 owner 决定，本文件不复制其正文；同一 Flow 内的普通 continuation、Task Result、`TASK_RESULT_ACK`、ACK 不触发 rollover。
  `ctx_reduce` 是上下文 retirement 工具，不是 Flow Gate：它的可用性、调用结果与内容是否真正释放都不决定 transition 的合法性，也不是新的完成信号；不因 Flow 切换做 blanket drop，也不 retirement 未解决的 Finding/blocker、recovery/safety 约束或下一 Flow 仍需要的 verifier/reviewer evidence。Git/MES/Authority/Plan 中已存在的可重读事实靠 fresh-read 维持 currentness，不靠聊天上下文复制。

正确性验证不由本 Router 统一包办：每个事务在其 owner 的 Skill/Contract 中验证
自己的最小 currentness basis，并只在发生上述边界事件时把结果交回 Brain。

## 4.1 Stage Review 接纳的三道核对（B2 / B3 / B4）

Brain 在接纳 Review `PASS` 之前逐条核对，任一不成立即**不接纳**（no-write，不产生 `STAGE_ACCEPTED`）：

1. **B2 强制点**：`enforcement_points` 覆盖**当前 Stage 已接纳计划的全部 PO / Seam**，每项 `enforcement_point` 可解析（代码入口 / 静态腿 / 行内断言）；Reviewer 的 envelope 与 `review-report.json` 制品逐项一致。
2. **B3 承接**：存在 durable Finding 的非阻断发现，其承接绑定已在 disposition 事务中写出且目标可解析（或 `not_carried` 带理由）；Review `PASS` 的自报告观察已随同一制品落盘，`source_ref` 指向本次 envelope；CV `PASS` 观察当前**没有**合法通道，不得收录或猜造。
3. **B4 基线时效**：静态腿的 basis 明确（tracked + untracked 均在扫描面内）；Authority 结构改动与其静态腿同批，或已声明预期红并把同批补齐列为收口义务。

判据 owner：`.agents/contracts/brain/automation/stage-review.md`（envelope schema 与阻断边界）、`.agents/contracts/brain/automation/runtime.md#/entities/review-result-contract`（载体与接纳语义）、`tech-spec/contracts.md#2.1.1` / `#2.2.3` / `#6.0`、`tech-spec/acceptance.md#/entities/STATIC-28` / `STATIC-29` / `STATIC-59`。

<!-- dup:wf-dispatch-L240 -->
## 5. Global Dispatch Rule

Brain 只能发送：

- control：Flow 控制、生命周期决策等 Brain-owned routing 动作；
- stable identity/binding/refs：角色、binding、ref、digest 等可重读事实的引用；
- Brain-owned decisions/authorization：Brain 的决策与授权；
- mechanical launch 所需 ephemeral transport identity：Agent Name、`actionToken` 等临时路由 metadata（raw pane/tab/workspace ID 不进入 Brain-owned launch metadata；placement 由 Link 按 `with?` / `cwd?` 机械创建）。

禁止 Brain 重构 repository/MES/Git 中可重读的业务语义；可重读语义由 Authority、accepted Plan、MES facts 与 Git 各自持有，Brain 只引用、不投影副本。

### 5.1 NEW / FRESH / RECOVERY-new-agent 固定顺序
本节只回答「怎么派」；「该派谁、该读哪个 owner」由 §3.1 的事件表回答，派发前先走那一行。

1. route boundary 选择 role/dispatch skill；
2. `config_agent := role_skill`；
3. 选择唯一 live Agent Name；
4. resolve launch binding：`with?` / `cwd?` ——`?` 只描述 `start` 原语参数形态；**lane 角色（`worker` ⇒ `cwd=sliceWorktree`，`code-verifier` / `stage-plan-verifier` ⇒ `with=<producer lane>`）的这两个字段是派发必填**，缺字段即不合规派发；必填义务 owner 是 `tech-spec/contracts.md#3.0`「lane 角色 launch binding 字段派发必填」，机械实现见 `.pi/extensions/proofloop-flow-control.ts`；
5. 必要时激活 Herdr Link gateway；
6. configured start（`herdr_link_start(name, config_agent, with?, cwd?)`）；placement 由 Link
   机械创建，Brain 不持有 raw pane/tab/workspace ID；
7. start success 后，首条 `herdr_link_send` 的正文首行必须是 Role Skill 指针，canonical dispatch packet 紧随其后。发送前逐项判定，任一不成立即**不得发送**该消息：
   - 首行文本匹配 `^Role Skill（执行角色任务前先读取）：\.agents/skills/<config_agent>/SKILL\.md`（`<config_agent>` 取 step 2 的值，指针独占首行）；
   - 该匹配解析出的路径在仓库内**存在**（`test -f` 为真）；
   - 指针之后**恰好一个** dispatch packet（该 kind 的同源 `construct` 输出）。**只有指针/简报而没有包**、或**夹带第二个 JSON 对象**，都不构成首包派发，**不得发送**：Host 在实际发送边界以 `DISPATCH_INVALID` 拒绝，点明目标 kind、对象数与歧义位置（可机读的 `dispatch_form` 子句），提示把说明性 JSON 示例改成纯文本后原样重发；判据 owner 为 `tech-spec/contracts.md#/entities/first-dispatch-attribution-diagnostics`。首包送达后的补充说明另发一条消息（不带指针）。

   指针样例：`Role Skill（执行角色任务前先读取）：.agents/skills/<config_agent>/SKILL.md`。接收者先读该文件，再处理 packet。`NEW / FRESH / RECOVERY-new-agent` 首包带指针；同一 Agent 的后续消息直接发 packet。判定范围仅此首包指针；
8. lifecycle 接纳 Result；`sent`/pane state/idle/done 不代表完成。
<!-- /dup:wf-dispatch-L240 -->

<!-- dup:wf-dispatch-L268 -->
具体 dispatch：
<!-- /dup:wf-dispatch-L268 -->

- Planner：`start(name, config_agent="planner")`
- SPV：`start(name, config_agent="stage-plan-verifier", with=plannerName)`
- Worker：`start(name, config_agent="worker", cwd=sliceWorktree)`
- CV：`start(name, config_agent="code-verifier", with=workerName)`
- Stage Reviewer：`start(name, config_agent="stage-reviewer")`
- `MES_MAINTENANCE`：复用 Worker/CV/Stage Reviewer 的 configured start；由 packet 的 `execution_mode`、maintenance binding 与 `cwd` 指向 isolated maintenance worktree/evidence root，不能转为 NORMAL，也不能用 General 替代 required Worker/CV/Reviewer execution lane。Stage Review 已返回并由 Brain 接纳 bounded implementation/composition Finding 后，允许一个独立的 post-Review General exception：General one-shot bounded repair → `direct-fix` → same maintenance Reviewer recheck；该例外不继承 Worker Slice lifecycle，不写 MES，也不改变 maintenance execution branch。
<!-- dup:wf-dispatch-L277 -->
- General：`start(name, config_agent="general")`；派发包**经 `envelope construct --kind general_ordinary_direct` 产出**并过同一 validate，发送内容就是该入口的输出（散文附录另起、与 envelope 分离）；包内 `Expected result` 取闭集值（`.agents/contracts/brain/shared/general.md` §Machine-parsable closed sets 的 `general_result_values`），结果按 `general_result` 形态回传
- Researcher：`start(name, config_agent="researcher")`
<!-- /dup:wf-dispatch-L277 -->
- Prototype：`start(name, config_agent="prototype", cwd=prototypeWorktree)`

**A1 构造同源与发送边界校验**：每个已登记 dispatch / result / ACK kind 的发送方**必须经该 kind 的同源 construct 入口**产出报文，并通过同源 validate。Host 对三类报文执行同源校验：报文对象的 `kind` 值为 registry 登记名时，Host 以该值选入口并从校验输入移除 `kind`；报文携带 schema 自身声明的线上判别值时，Host 保留该字段校验（当前为 `task_result_ack` 的 `kind: "TASK_RESULT_ACK"`）；前两类候选都未命中时，Host 按 Role Skill 首行识别四类阶段推进派发包（`planner_dispatch`、`spv_dispatch`、`cv_dispatch`、`stage_reviewer_dispatch`）。Host 校验失败即 typed 拒绝、不发送。**无判别字段的 Result 裸包（如 `cv_result`、`spv_result`、`worker_result`）不进入 Host 信封校验**：`cv_result` 经 `envelope construct` 同源校验成功后以 `--wire` 产出裸包（`kind` 写在 JSON 请求里，不在产出里），接收侧由 `proofloop mes materialize` 处理 `execute.cv_result` 时执行同源校验，失败即 typed 拒绝、零写入。**不承诺 provenance 证明**：语义合法的手工拼装包通过边界校验属预期行为（口径同 `tech-spec/acceptance.md#/entities/STATIC-46`）。**线上载体 = 该入口的输出本身**（单行 JSON 对象）；模板 / Contract 里的 ```yaml``` 块是**字段声明**，不是可发送的 carrier——用 YAML 转写发送既不是合法 carrier，也不会被来源捕获识别。**A2 回执纪律**：「结束回合前最后一步是发送 Result」由各 Role Skill 文本持有（如 `.agents/skills/general/SKILL.md`）；接纳侧按 dispatch ↔ Result 的 `actionToken` 配对核对入站，**不据 `idle` / `done` / 沉默推断完成**；**不设 Brain 侧 pending 登记、不产生 typed `UNANSWERED_DISPATCH`、不自动唤醒**（2026-11-13 用户否决形态；回退提交 `f93b2d02`）。已接受的后果：故障场景不再自动产生 typed 信号与唤醒，**可能静默等待**；正常接纳路径不变，发现依赖 Brain 既有流程观察。判据见 `tech-spec/acceptance.md#/entities/E2E-78`、`tech-spec/acceptance.md#/entities/STATIC-57`。
Worker/CV 不变式：one Slice = one Worker lifecycle = one isolated worktree = one Herdr tab。

<!-- dup:wf-dispatch-L284 -->
Normal dispatch 不需要 `peers` 前置；`peers` 仅 address discovery / recovery。
<!-- /dup:wf-dispatch-L284 -->

<!-- dup:wf-dispatch-L286 -->
本文件不复制 Herdr Link schema、CLI flags、round-robin 实现或 runtime 参数闭集；这些由 `.agents/agent_config.json` + Herdr Link 机械拥有。
<!-- /dup:wf-dispatch-L286 -->

MES 机械事件字段闭集与其导语投影在 `.agents/contracts/brain/shared/workflow.md` §5.2（本侧不承载表体与闭集）。

## 6. Context pointers
本文件只提供路由入口。执行细节由以下唯一 owner 持有：

- Agent launch、`actionToken`、scope 和首个 Link packet：
  本文件 §5 Global Dispatch Rule；
- one-shot、continuation、review-loop、recovery、recall、reset、`MES_MAINTENANCE` evidence-only branch 及各分支的 currentness：`.agents/contracts/brain/automation/agent-lifecycle.md`；
- MES facts、semantic transaction ownership、Result/Finding materialization、binding/relation validation 与 status observation：
  `.agents/contracts/brain/automation/mes.md`；
- Git boundary：`.agents/contracts/brain/automation/commit-boundary.md`；
- Integration 机械事务：`.agents/contracts/brain/automation/integration.md`；
- Project Stage Map（Git-tracked public planning artifact，writer 为 Planner）：`delivery/project-stage-map.md`；
- Planning Flow orchestration（event → transition → dispatch/authorization）：`.agents/contracts/brain/automation/planning.md`（按事件对应 branch 读取）；Planner/SPV 方法是 Role 自身文档，由被 dispatch 的 Role instance 加载，Brain 不加载 Role Skill 作为 Flow 方法源；
- Execute Flow orchestration（Slice lane / Worker lifecycle / CV dispatch / candidate publication / Integration 前置 / cleanup）：
  `.agents/contracts/brain/automation/execute.md`（按事件对应 branch 读取）；Worker 方法是 `worker` Role 自身文档，由被 dispatch 的 Worker instance 加载，Brain 不加载 Role Skill 作为 Flow 方法源；
- General、Researcher、Prototype、CV、SPV 和 Stage Reviewer 的 Role 方法：对应
  `.agents/skills/<role>/SKILL.md` 及其 packet/result Template，由被 dispatch 的 Role instance 加载，Brain 不加载 Role Skill 作为 Flow 方法源；
- Finding convergence：当 verifier/reviewer Finding 首次跨越同一 work/transaction scope 的多个 binding-chain 边界，或 repair/replan 后同一 failure family 再现时，读取 `.agents/contracts/brain/automation/finding-convergence.md`；首次局部、单一 owner 可完成的 Finding 继续使用既有 arbitration route。
<!-- dup:wf-host-stop-L326 -->
- Brain host 只按本路径加载路由入口；Pi/OpenCode 提供宿主能力，不复制本 Contract
  的流程正文，不建立第二个 durable workflow/controller state。

## 7. Terminal and blocker discipline

**Silent continuation（何时可以停）：**本节是继续与停止的判据来源，Brain 在每个控制决策处按本节判定，不另立停止条件。Brain 在一条已授权链上只有在三种情况下停：① 产生 typed blocker；② 需要 `USER_DECISION_REQUIRED`；③ 一个 Propose / Stage 收口。除此之外，只要下一动作的 owner、依据（canonical refs）与判据都可重读，就继续派发，不插入阶段性汇报；`flow_stop=non-stop` 时尤其如此。继续时按下一动作 owner 的 canonical refs 直接派发该动作；停止时必须写明停止理由（哪条既有停止条件成立）、可继续的下一步与所需输入，否则该停本身不成立。
- `status` 公开 sparse JSON 的**缺省 `flow_stop` 一律读作「未形成 stop」**；带 typed `findings` 读作「读取不可判定」（fail-closed）。两者都不是 `non-stop` 的隐式声明，也都不构成 stop 依据；**需要停止整轮时，依据同源的显式 `flow_stop=stop` 与 typed `blockers` 判定**；局部 blocker 与阶段收口仍归 §7。
<!-- /dup:wf-host-stop-L326 -->

- 全部计划内 Stage 正式接纳后，Brain 发起本次 project-ready Evidence publish（单一 owner `.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner`），terminal 由 Evidence unit 承载并提醒 PM；MES 不写 terminal fact；maintenance Review 永不触发 `STAGE_ACCEPTED`/`PROJECT_READY`。
  PM 的最终产品验收在本自动流程之外。历史 terminal 按自身 planned set / delivery basis 保持有效，后续 cycle 可共存。
- 真实用户决策缺口才形成局部 `HUMAN_REQUIRED`，只影响受影响工作及其真实依赖后代；
  不把它当作全局终态。
- 多 Stage 并行轮次按本文件 §2.2 的准入、候选刷新/排序、单写入方与局部继续纪律推进；局部 `HUMAN_REQUIRED` 只暂停受影响 Stage 及其真实依赖后代，只有同源 `flow_stop=stop` 才停止整轮。
- 用户离线或停止发送消息本身不触发 `HUMAN_REQUIRED`；只要 current binding、scope、Authority/Plan basis 与事务条件仍有效，当前 Flow 继续推进。
<!-- dup:wf-host-stop-L339 -->
- 缺少或矛盾的事实、绑定、scope、transport 或验证条件必须返回对应 typed blocker，
  保留原始原因和恢复方向；不得以 Link 传输状态、pane 状态、进度投影或叙事补全。
<!-- /dup:wf-host-stop-L339 -->
- `MES_RECOVERY_REQUIRED` 只在 exact pre-image 不可得且 read-only audit 证明 current snapshot 不能作为 NORMAL baseline 时成立；它保持 global recovery blocker，直到合法 `recovery_baseline` 写入并 rehydrate/audit 通过。
- 旧 business-control CLI、Receipt、Manifest、Gate、Context credential、
  Primary Next Action 和 legacy recovery 只可在集中标注的 Historical/legacy 说明
  中出现，不构成当前 route。
