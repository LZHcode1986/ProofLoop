<!-- dup:lc-s1-table -->
九个 Role Skill 与主 lifecycle 的固定映射：

| Role Skill | lifecycle | 典型行为 |
|---|---|---|
| `general` | `one-shot` | 一个 bounded direct request 返回一次 Result |
| `researcher` | `continuation` | 同一研究任务内（local code / external source / combined）持续调查，可就输入充分性向 Brain 请求补充，返回一个带 sources 的 Result |
| `prd` | `continuation` | Propose 第一段 HITL：pane 直连用户产出 PRD Context 与 `PRD.md`，向 Brain 只发三类信封；contribution 被接纳后 Propose 进入 `tech-spec` 段 |
| `tech-spec` | `continuation` | Propose 第二段 HITL：pane 直连用户产出 `tech-spec/` 三件套（frontend scope 时含条件性 `frontend.md` 后端交接部分）；发现 PRD 缺口时向 Brain 发信封触发 rollback |
| `worker` | `continuation` | 同一 Slice lane 内执行被投影的 current Task，必要时 bounded repair；`MES_MAINTENANCE` 下只交付 Git/Link evidence，不写 MES |
| `prototype` | `continuation` | 同一 Prototype/Hard Part 绑定下继续，必要时调用 Researcher |
| `code-verifier` | `review-loop` | Slice 独立初审、finding、repair 后有界复查；`MES_MAINTENANCE` 下 evidence-only CV |
| `stage-plan-verifier` | `review-loop` | candidate Plan 与 referenced Map entry 独立验证；Plan 或 Map 修订默认由同一 SPV 做 bounded recheck，仅 reset 三条才 fresh full initial |
| `stage-reviewer` | `review-loop` | normal Stage 三轴初审、repair 后复查或 reset；`MES_MAINTENANCE` 下 evidence-only maintenance Review |
<!-- /dup:lc-s1-table -->

<!-- dup:lc-s2-table -->
## 2. Branch-scoped validation

生命周期不设一个覆盖所有事件的全局 preflight。每个事务只验证自己的最小
currentness basis：

| 分支/事务 | 必须验证的最小 basis | owner |
|---|---|---|
| `NEW` / `FRESH` / `RECOVERY-new-agent` dispatch | 当前 Role/dispatch skill、binding、scope、Herdr/Link transport 与 dispatch packet（launch mechanics 遵循 workflow Contract 指引） | `workflow.md` |
| `MES_MAINTENANCE` dispatch | current integrity blocker, physical quarantine, exact frozen/forensic/audit tuple, recovery candidate + fresh SPV `PLAN_READY`, Brain bounded authorization, role/packet/scope/Herdr binding | workflow + Execute/Worker/CV/Stage Review Contracts |
| Result acceptance | role template schema、`actionToken`、Result identity、Stage/Slice/Task/Plan binding、mode-specific digest/binding、scope 与该 Result 的 Git/事实 basis；`NORMAL` durable materialization 由 MES transaction layer 完成，`MES_MAINTENANCE` 只由 Git/Plan/evidence 复核 | Brain + 对应 Result Contract + MES transaction owner |
| review `RECHECK` | reviewer identity、review target/basis、repair scope、repair diff、required criterion、mode/maintenance binding（如适用）与 read-only 条件 | lifecycle + 对应 Reviewer Skill |
| `RECOVERY` | 受影响的 canonical Authority/适用 Plan、可靠接纳成果与 Result/Finding、binding、scope、Git reality 与当前 peer 能力（可信 MES facts 参与追溯）；`MES_MAINTENANCE` 另须 frozen snapshot exact digest/count、forensic/audit refs 与 quarantine | Brain + 本 Contract |
| Worker continuation | 同一 Slice lane、mode-specific Plan/Authority/Git basis、scope 和上一个 Result/ACK 状态；Task JIT Read Set 由 Brain 按 Execute Flow Contract 每个 Step 投影、Worker 只消费；`MES_MAINTENANCE` 还须 maintenance binding 与 Brain bounded authorization current | Worker Skill + Execute Flow Contract |
| Planner continuation | 同一语义 Planning basis：Project Stage Map 路径（`delivery/project-stage-map.md`）及当前 Git basis 下的 current Stage entry、Stage / dependency-ready 选择、candidate Plan target / binding、Authority refs、相关 code reality、branch、trust root 和合法 planning write scope | Planning Skill + 本 Contract |
| Propose HITL continuation（`prd` / `tech-spec`） | 同一 Propose 内的 pane 会话与当前 packet 指派（`prd` 段或 `tech-spec` 段）、当前 Authority/Git basis、该段上一个被接纳的信封或 Brain 的 rollback route | `prd` / `tech-spec` Role Skill + 本 Contract |
| Researcher continuation | 同一 Researcher dispatch 与 `actionToken`、同一 Hard Part、同一研究范围与 business binding；每条 `research_input_request` / `research_input_response` 必须属同一研究任务。本地代码研究还须核对 code & Git basis：证据读取时的 basis 与继续时的 basis 不同时，旧代码结论不是当前实现事实，按 §3 `reset_when` 进入 fresh/recovery 而非续接 | Researcher Skill + 本 Contract |
<!-- /dup:lc-s2-table -->

<!-- dup:lc-user-presence-L50 -->
User presence is not a lifecycle condition: a user who stops sending messages does not create `LOSS_DETECTED`, `HUMAN_REQUIRED`, or a new Routing Boundary. If the current binding, scope, Authority/Plan/Git basis, and transaction conditions remain valid, the current Flow continues.
Only a Brain-confirmed real `USER_DECISION_REQUIRED` creates a local human pause; ordinary Authority repair returns through the Propose owner and `authority-update` without an extra user checkpoint.
<!-- /dup:lc-user-presence-L50 -->

<!-- dup:lc-s3-matrix -->
## 3. Lifecycle policy matrix

| role_or_dispatch | retain_until | continuation_trigger | close_when | reset_when |
|---|---|---|---|---|
| `general` | legal Result 被 Brain 接纳 | —（one-shot） | legal Result 经 schema/binding 校验并被接纳 | binding、identity 或 Result 失败 |
| `researcher` | 当前研究任务被 Brain 接纳或终止 | 同一研究任务内的信息补充（`research_input_request` / `research_input_response`）、或该任务内已经授权的进一步研究要求；不重新派发、不换 token | legal Result 或 typed terminal route 经 schema/binding 校验并被接纳 | 研究目标、Hard Part、business binding 或必要 code basis 实质变化 |
| `prd` | 整个 Propose 第一段的 pane 会话：contribution 被接纳、或 rollback 期间 | 用户继续回答、PRD Context 更新，或 Brain 把 route 指回 PRD（`tech-spec` 发现 PRD 缺口、用户要求改 PRD）；同一 Propose 内继续 | Brain 接纳该段 contribution 且 `tech-spec` 段已接手，或显式 cancel/reset/binding invalidation | 产品 basis（用户方向、已有 `PRD.md`/PRD Context 依据）、identity/pane 或结果无法重读失效 |
| `tech-spec` | 整个 Propose 第二段的 pane 会话：四件套与条件性 `frontend.md` 后端交接部分产出到 Brain 接纳 `PROPOSE_READY` | PRD 被接纳后继续产出；bounded Authority update（`AUTHORITY_GAP`）；frontend 后端交接 gap 定向闭合 | Brain 接纳 current `PROPOSE_READY`，或显式 cancel/reset/binding invalidation | Technical Authority/Git basis、identity/pane 或结果无法重读失效 |
| `planner` | Brain 接纳 `PLAN_READY`/accepted Plan，或 Planning cancel/reset/binding 失效 | bounded Planning/revision；SPV `FINDINGS` 被归类且语义 basis 仍 current | 仅 retain 终点成立时关闭 | 语义 Planning basis、identity 或 snapshot 失效 |
| `worker` | 整个 Slice：Task loop、candidate ready、CV finding/repair/recheck 直到当前 mode 的 CV PASS 被接纳且 candidate ref durable | 每个 accepted Task Result/ACK，在同一 Slice lane 内继续至 `SLICE_CANDIDATE_READY`；CV dispatch、finding 和 bounded repair 不关闭 Worker lifecycle；`MES_MAINTENANCE` 的 ACK/Result 只接纳 evidence | Brain 接纳 CV PASS、candidate ref durable，达到对应 mode 的 `READY_TO_INTEGRATE`，且无 pending repair/recovery；maintenance 不写 MES；或显式 cancel/reset/binding invalidation | binding、identity、snapshot 或 maintenance tuple 失效 |
| Execute Flow Contract（`MES_MAINTENANCE`） | maintenance branch：全部 evidence-only Slice lifecycle 到 maintenance Review | dependency-ready Slice lane；Worker/CV/Integration/cleanup 均按 maintenance binding 继续 | Brain 接纳全部 maintenance Review evidence，且无 pending Slice/repair/recovery；随后进入 controlled-recovery decision，不写 MES | recovery tuple、Plan/Authority/Git basis、quarantine 或 Brain authorization 失效 |
| `prototype` | Prototype continuation 或 Researcher detour 期间 | technical result 后 Prototype basis 仍 current | legal terminal technical Result 被接纳 | binding、identity 或 snapshot 失效 |
| `code-verifier` | finding → repair/recheck 全程 | bounded repair 后，在同一 review basis 下继续；`MES_MAINTENANCE` 保持 frozen/forensic/audit + live Git basis | Brain 接纳 CV PASS 且 candidate ref durable，达到对应 mode 的 `READY_TO_INTEGRATE`，且无 pending repair/recheck；maintenance PASS 只形成 evidence，不写 MES；或显式 cancel/reset/binding invalidation | binding、identity、review basis 或 maintenance tuple 失效 |
| `stage-plan-verifier` | 当前 candidate verification cycle | Plan 或 Map 修订后由同一 SPV 在新 tuple（candidate Plan + referenced Map entry + Authority + exact candidate Git basis）上做 bounded recheck；仅 reset 三条才 fresh full initial | Brain 接纳 `PLAN_READY` 并建立 accepted Plan | binding、identity、referenced Map entry 或 candidate tuple 失效 |
| `stage-reviewer` | normal Stage 或 maintenance evidence review 的 finding → repair → recheck 全程 | repair 后的 bounded recheck；maintenance 绑定 Git evidence + frozen/forensic/audit | normal `STAGE_ACCEPTED` 被 Brain 接纳，或 maintenance Review evidence 被 Brain 接纳且不写 MES | binding、identity、review basis 或 maintenance tuple 失效 |
<!-- /dup:lc-s3-matrix -->

## 5. Continuation branches

### 5.4 Propose HITL（`prd` 与 `tech-spec`）

两个 Propose HITL Role 走串行 continuation：Brain 先 dispatch `prd`，接纳其 contribution 信封后在同一 Propose 内 dispatch `tech-spec`。两段各自在 pane 与用户直连问答，正常流程不经过 Brain；每个 pane 会话只属于当前段。

每段 continuation 的最小 currentness basis：同一 Propose 的当前 packet 指派、当前 Authority/Git basis（`prd` 段为 `PRD.md` 与 PRD Context；`tech-spec` 段为已接纳的 PRD 与 tech-spec 现状）、该段上一个被接纳的信封或 Brain 的 rollback route。basis 任一项失效即 fail closed 进入 fresh/recovery，不沿用旧 pane 结论。

用户确认（如 PRD Context confirm）的 provenance 是 pane transcript；Brain 不读 transcript，验收按落盘内容 + Git basis 判定，因此确认结果必须体现在 artifact 自身（PRD Context 的 confirmed 条目及其来源标注），不产生额外的确认制品，也不增加 Propose 内部 checkpoint。

Rollback 由 Brain 路由：`tech-spec` 段发现 PRD 缺口时发信封回 Brain，Brain 把 route 指回 `prd`；同一 Agent 的 pane 上下文仍属当前 basis 时复用同一 lifecycle，产品 basis、identity 或结果不可重读时 fresh。`PROPOSE_READY` 被 Brain 接纳后两段都到达 close 终点；`idle`、`done`、Link `sent` 或用户暂停回答都不关闭 lifecycle。

## 8. Recall 与 reset

<!-- dup:lc-recall-L245 -->
在任何 `herdr_link_close` 或 Agent recall 决策前，Brain 必须按以下顺序执行：
1. resolve current role/dispatch 与 lifecycle branch；
2. fresh-read 本文件 §3 `Lifecycle policy matrix` 的对应 row；
3. 验证该 row 的 `close_when`，或验证显式 cancel/reset/binding invalidation/recovery termination branch；
4. 只有 close 条件成立且没有 pending action/reply 时才调用 `herdr_link_close`；否则 retain/continue。

§3 matrix 是 retain/continuation/close/reset 的唯一 normative owner；本节不重复 role-specific close predicate。
<!-- /dup:lc-recall-L245 -->

<!-- dup:lc-recall-L253 -->
单个 Task 完成、`idle`、`done`、暂时没有下一个动作或 Link `sent` 都不能触发 recall。关闭使用稳定 Agent Name；Link 只传消息，不负责业务完成判断。
<!-- /dup:lc-recall-L253 -->
