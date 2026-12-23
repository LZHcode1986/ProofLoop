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
`planner` 是第八个 Role Skill（Planning dispatch 的 runtime label），使用
`continuation`。Planning 的 candidate Plan 在接纳前不要求
accepted Plan；SPV 严格绑定 candidate Plan + referenced Map entry + Authority + exact candidate Git tuple。Plan 或 Map 修订，或 tuple 任一要素变化后，默认由同一 SPV 在新 tuple 上做 bounded recheck 并针对当前 tuple 新出具结论；仅 reset 三条（`.agents/contracts/brain/automation/planning.md` §2.3）才要求 fresh full initial 验证。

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

Planner lifecycle 只能由已经满足 Planning-entry predicate 的 Brain dispatch 启动（predicate = `MES initialized + current PROPOSE_READY`，判定只属于 Brain；Planner 不重复检查该 gate）。Planning-entry 的完整语义与 presence observation 由 `.agents/contracts/brain/automation/mes.md` 与 `.agents/contracts/brain/automation/workflow.md` 持有，本文件只保留该 dispatch prerequisite，不复制其正文。

上述 branch guard 不是模型循环。普通 continuation、普通 Task Result、ACK 和同一
Flow 内部迭代由当前 Flow/Contract 继续处理；不因 `idle`、`done`、暂时无 action
或 Link `sent` 自动关闭或重新派发。

<!-- dup:lc-user-presence-L50 -->
User presence is not a lifecycle condition: a user who stops sending messages does not create `LOSS_DETECTED`, `HUMAN_REQUIRED`, or a new Routing Boundary. If the current binding, scope, Authority/Plan/Git basis, and transaction conditions remain valid, the current Flow continues.
Only a Brain-confirmed real `USER_DECISION_REQUIRED` creates a local human pause; ordinary Authority repair returns through the Propose owner and `authority-update` without an extra user checkpoint.
<!-- /dup:lc-user-presence-L50 -->

以下事务型 freshness 仍然有效，但只在对应事件触发：

- `NEW`/`FRESH`/`RECOVERY-new-agent` 的 launch mechanics 遵循 workflow Contract 指引；运行中的
  Agent 保留启动配置，不热切换；
- finding disposition 验证当前 Authority、Plan、scope 和 code reality；
- Integration 验证当前 Git/current binding；
- recovery 重建受影响 canonical Authority/适用 Plan、可靠接纳成果与证据及 binding（可信 MES facts 参与追溯）；
- Plan 或 Map 修订，或 candidate Plan + referenced Map entry + Authority + exact candidate Git tuple 发生任何变化，默认由同一 SPV 在新 tuple 上做 bounded recheck，仅 reset 三条才 fresh full initial；
- Worker 每个 Task 的 JIT Read Set 由 Brain 按 Execute Flow Contract 每个 Step 投影，Worker 只消费。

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

`SLICE_CANDIDATE_READY`、CV dispatch、finding、单个 Task、`idle`、`done` 和暂时无
下一动作均不是 Worker/CV lifecycle 的 close predicate。Integration 与
`INTEGRATED` 是 Brain/Host 的下游事务，不是 Worker/CV close 的替代条件。

Planner 的 `CANDIDATE_PLAN_READY` 仅结束本次 action，不构成 `close_when`。在 map-absent 分支下，Planner 创建 `delivery/project-stage-map.md`
属于本 action 的合法 output，不因自身输出自动使 Planner 失效；候选 Map 与 candidate
Plan 在机械 Git boundary（如 `stage-plan` boundary）内容不变时不改变 Planner 语义绑定，也不触发关闭/重置。
外部 Authority、Map、Stage selection、相关 code reality、branch、trust root 或合法
scope 的真实变化使旧 Planner fail closed。没有新的 Planner instruction、`idle`、`done`
或 Link `sent` 不能单独关闭 Planning lifecycle。

## 4. Result binding 与接纳

Result 只能由当前 Link reply 加对应 role template 进入 lifecycle。Brain 在接纳或
继续 dispatch 前，按当前 branch 校验：

- `actionToken` 由 Brain/Host 在 dispatch/lane binding 时建立并匹配当前 packet，值按 `tech-spec/contracts.md#/entities/derivable-action-token-contract` §2.1.7 从当前绑定派生：Slice lane 的 `at-lane-v1-` 值在 `NEW`、`FRESH` 或 `RECOVERY-new-lane` 时按当前 accepted binding + 唯一 Work tip 新算，同一合法 lane 复用、旧 lane token 在 fresh/recovery/rebind 后失效；NORMAL 交付链的独立派发（Planner / SPV / Stage Review / 其余交付链派发）按其自身可读授权算 `at-dispatch-v1-` 值（只读入口见 `packages/runtime/src/envelope/dispatch-token.ts`），同一授权重送同值、新的已接纳前驱令新派发可区分；
- Agent 不生成、不裁剪、不从 Agent Name、pane/session、Link message id 或其他
  transport id 派生 token；不能证明新 token 对当前 lane 唯一时 fail closed，返回
  已有 typed `RUNTIME_BLOCKER` 或 `RESULT_BINDING_MISMATCH`；
- 不定义 `actionToken` 的 one-shot packet/Result（如 General 普通直派分支）不生成、也不校验 lane token；token 生成/校验仅适用于 schema 定义该字段的 packet/Result（lane 规则见 `brain/automation/execution.md#/entities/task-acceptance-barrier`）；
- Result 的 role schema、闭集字段、scope、Stage/Slice/Task、mode-specific Plan/Authority、Git basis 与当前 transaction/recovery basis 必须一致；Result id/digest 仅在对应 role template 或 MES fact kind 明确定义时校验。对 `fact_kind: result`，仍执行 MES Contract/Runtime 现有 identity/digest 规则；通用 lifecycle 不为没有这些字段的 Reviewer envelope 发明 identity/hash；SPV Result 必须严格绑定 candidate Plan、referenced Project Stage Map entry 与 exact Git basis；`MES_MAINTENANCE` Worker/CV/Review Result 必须额外绑定 frozen/forensic/audit tuple 与 quarantine/Brain authorization。
- 缺失、截断、重复、unknown key 或 schema 错误返回 `RESULT_INVALID`；binding、snapshot、token 以及对应 schema 已定义的 digest 错误返回 `RESULT_BINDING_MISMATCH`；两者均 no-write；
- reply 只出现一次且关联当前 packet；`sent`、pane 状态、Agent state、claim clarification 和
  Git diff 不代替 Result。

`NORMAL` 下 formal Result 由 Brain 校验并转化为经授权的 semantic event，由 MES operational transaction layer materialize；Brain 不组装 full snapshot、retention 或 canonical relation identity。
`RECOVERY_REBASELINE` 下 Planner/SPV Result 与 `MES_MAINTENANCE` 下 Worker/CV/Review Result 都是结构化 Link evidence：前者绑定 recovery-aware candidate Plan、Map/Authority/Git exact tuple，后者绑定 recovery candidate、current Authority/Git、frozen/forensic/audit exact tuple 与 bounded authorization；两者都不要求或声称 current NORMAL MES work identity/resultRef。`PLAN_READY` 在 maintenance/recovery Authority closure、isolated implementation/CV/Review、fresh exact-bound recovery candidate/SPV 与 controlled recovery transaction 之前不 materialize 为 MES PVR/PA 或 `recovery_baseline`。
Stage Reviewer envelope 按 `.agents/contracts/brain/automation/stage-review.md` 作为 Brain 接纳前的 role-specific structured input，不要求预先存在 durable `resultRef`；只有 normal Stage Review 且 Brain 发起 Review PASS Evidence publish 时，accepted Stage 的正式接纳才经 flow-evidence-owner 发布为 Evidence unit（accepted-stage support 视图由单一 owner 重建），MES 只为 Execute family materialize。Maintenance Review 只接纳 Git/Link evidence，不 materialize MES Finding/Stage/terminal fact。accepted Stage/Finding 支持事实所需的 `result_ref` 由 Evidence publish 的单一 owner 从 canonical durable relation 产生或 exact-validate。

### 4.1 Worker Task Result ACK

Worker 在 Slice lane 内执行被投影的 current Task。每个 Step 由 Brain 按 Execute Flow Contract（`.agents/contracts/brain/automation/execute.md`）选择并投影 current Task（完整 selection/projection 由 execute.md 唯一持有）；Worker 只执行被投影的 current Task，不自行选择或重排 successor，不接收 future Task body。Brain 只接纳 Result 并返回非 durable、
closed `TASK_RESULT_ACK`：

envelope 的完整字段闭集（字段名/大小写/类型/必填与条件/enums/闭集组合）唯一由 `.agents/skills/worker/references/worker-template.md`「Brain acceptance ACK（transport/control，非 Result）」持有，本 lifecycle 不复制字段清单；闭集组合与 `actionToken`/`resultId` 幂等规则另见 `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier`。
机械入口：ACK 与 Result 的构造/接收端校验经 `packages/runtime/src/envelope/worker-cv-family.ts` 同源入口（同一实现提供 construct 与 validate）；字段闭集由 worker-template / task-acceptance-barrier 持有，本 lifecycle 不复制。

只允许 `ACCEPTED + CONTINUE`、`ACCEPTED + PAUSE`、`REJECTED + PAUSE`。ACK 不得包含 `next_task_id`、`next_action`、`recommended_action`、producer instruction、Receipt、Gate 或 admission credential。`NORMAL + ACCEPTED` 必须有 `acceptedResultRef`；`MES_MAINTENANCE` 或 REJECTED 禁止该字段；`validatedGitBasis` 必填；`MES_MAINTENANCE` 的 ACK 只表示 Brain 接纳 Git/Link evidence，不表示 MES Task completion；`ACCEPTED + CONTINUE` 不得有 `reasonCode`。

每个新 Result attempt 使用新的 `resultId`；同 payload 重放复用原 id，修正后的 retry
使用新 id。同一 id + 相同 binding/payload 必须幂等返回原 disposition；同一 id +
不同 payload 返回 `RESULT_INVALID`；stale token 返回 `RESULT_BINDING_MISMATCH`。
ACK 丢失或 Brain 重启时，`NORMAL` 先从可靠接纳依据（MES 记录或其他可重读可靠来源）重建等价 ACK，再按需恢复安全 MES projection；`MES_MAINTENANCE` 从 recovery Plan、Git refs/commits、frozen digest/count 与 forensic/audit 重建，不创建 ack-log、maintenance result store 或第二 result store。

`ACCEPTED + CONTINUE` 后，下一 Task 的选择 / projection 只按 `execute.md` §2.2；准备消费 predecessor 或复用旧成果时读取 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`、`.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier`。本 lifecycle 只处理 ACK 后的 continuation，不在 ACK 中携带 successor 指令。

## 5. Continuation branches

### 5.1 Worker

Brain 只启动一次 Slice lane，按当前 mode 投影 Slice-level Work Packet 和首个 dependency-ready Task 的 JIT Read Set；lane 启动后每个 Step 的 current Task 由 Brain 按 Execute Flow Contract（`.agents/contracts/brain/automation/execute.md`）选择并投影（完整 procedure 由 execute.md 唯一持有）。Worker 只执行被投影的 current Task，不自行选择或重排 successor，不接收 future Task body；每个 Task 开始时读取 Execute 投影的 JIT Read Set、Plan/Authority/Git basis 与依赖输出，提交 Result 并等待 Brain 的 closed ACK。`NORMAL` 的 ACK/Result 由 MES transaction layer materialize；`MES_MAINTENANCE` 的 ACK/Result 只接纳 Git/Link evidence。ACK 接纳后 Worker 继续，直到 self-check 通过返回 `SLICE_CANDIDATE_READY`；Brain 随后按 mode 路由 CV。Task 边界：每个 Task 必须自足（local closure / verification closure / future-HOW independence），自然 TDD（RED → 最小实现 → GREEN）属同一 Task 的 HOW，不跨 Task 切碎。

Worker 有 durable code、Evidence 或 projection 而 Agent 丢失时，Brain 使用当前 mode 的 `recover-task`，保留已有成果，重新校验 root-bound scope/binding，不重新实现已有工作；`MES_MAINTENANCE` 还必须重建 frozen/forensic/audit tuple 与 maintenance authorization。Result 缺失或未接纳时 lane 暂停，不得自主越过 barrier。

### 5.2 Planner 与 SPV

Planner continuation 绑定同一语义 Planning basis：
- Project Stage Map 路径（`delivery/project-stage-map.md`）及当前 Git basis 下的 current Stage entry（`project_stage_map_ref`）；
- Stage 与 dependency-ready 选择；
- candidate Plan write target 与 binding；
- canonical Authority refs 与 digests；
- 当前相关 code reality；
- 当前 branch、trust root 与合法 planning write scope。

在 map-absent 分支下（active `delivery/project-stage-map.md` 缺失），Planner 首次创建公共 Map 属于本 action 的正向 output，不因自身写入 Map 输出而自动判定为 basis 变化使 Planner 失效。

`stage-plan` mechanical Git boundary 只记录相同 candidate blob（包含 candidate Plan 与 candidate Map entry）推进 HEAD 时，内容未发生实质变更，不单独使 Planner continuation 失效；候选 Map 与 candidate Plan 在机械 Git boundary 前后不改变 Planner 语义绑定，也不触发关闭/重置。

外部 Authority、既有 Map、Stage selection、相关 code reality、branch、trust root 或合法 planning write scope 发生真实变化时，旧 Planner 必须 fail closed，进入 fresh/recovery，不沿用旧结论，也不依赖 hidden session 恢复。accepted Plan binding 建立后，当前 Stage Planning 正常关闭。

SPV 与 Planner continuation 严格解耦，不享有语义宽容度。SPV 严格绑定四元组：
`candidate Thin Plan + referenced Project Stage Map entry (at same Git basis) + canonical Authority verification basis + exact candidate Git basis`。
Plan 或 Map 修订，以及上述 tuple 中任一要素的变化，默认由同一 SPV 在新 tuple 上做 bounded recheck（可重开任意检查面、不得只核差异、结论须针对当前 tuple 新出具），仅 reset 三条才执行 fresh full initial 验证；不得复用旧 verdict。若 candidate Plan 缺失 `project_stage_map_ref`、在同一 Git basis 下无法重建 referenced Map entry，或 Map entry 与 candidate Plan 语义矛盾，SPV 必须判为 fail closed / BLOCKED。

### 5.3 Prototype 与 Researcher

Prototype 返回 `RESEARCH_REQUIRED` 时，Brain 先验证原 Prototype binding，再派发
`researcher`。Researcher 这一侧是独立的研究任务（`continuation`）：任务内的信息补充经
`research_input_request` / `research_input_response` 继续，不重新派发、不换 `actionToken`
（见 `.agents/contracts/brain/automation/research.md` §Research input sufficiency and clarification）；
研究目标、Hard Part 或 business binding 实质变化时 fresh dispatch。Researcher Result 或
typed terminal route 接纳后该研究 lifecycle 关闭，只有 Prototype ID、Hard Part、worktree、
Base Ref、Validation Question、Plan 和 snapshot 仍 current，原 Prototype 才可继续；
否则 fresh/recovery。Researcher 仍是独立任务，不成为 Prototype 的常驻协作者。

## 6. Review-loop branches

`code-verifier`、`stage-plan-verifier` 和 `stage-reviewer` 的共同形状是：

```text
INITIAL_REVIEW → FINDING → BRAIN_ARBITRATION → optional claim clarification → disposition → repair/replan/overreach/block → RECHECK when valid
```

（`BRAIN_ARBITRATION` 是 contract sequencing 语义，不增加新的 durable MES 状态机。）

Reviewer 在 `INITIAL_REVIEW` 先独立读取目标、对应 Plan、Technical Authority、Git basis 和真实 artifact，全程 read-only。
Reviewer 提出 finding 后，finding 统一返回 Brain 进行 normative arbitration。Brain 依据 accepted Plan、Technical Authority（tech-spec）和真实代码进行规范仲裁（normative arbitration：Reproducibility alone is not normative support）。
Brain 可按需向 Reviewer 发起 optional claim clarification（Reviewer 提出 finding 之后，或 Brain 对 Reviewer 的 `PASS` 有规范性质疑时）：
- claim clarification 只允许说明 problem claim、concrete evidence 和 normative basis；
- 禁止把 clarification 变成 Reviewer ↔ repair owner 的实现设计对话；
- Reviewer 的 suggested solution 仅作参考，不构成 implementation design authorization，Reviewer 不拥有 mandatory repair HOW；
- clarification 绝不产生 PASS、PLAN_READY、STAGE_ACCEPTED、MES 记录或业务状态。

Brain 与 Reviewer 的分歧按证据阶梯收敛，先查证再升级：

- **机械可判**（义务覆盖、basis 绑定、引用可解析）：Brain 直接给出结论与可重读坐标，交回同一 Reviewer 改制品或改判；
- **技术可查证**（某强制点是否真实存在、某条义务在何处被强制）：`TECHNICAL_UNKNOWN` → 独立 Researcher 只读查证，结论须带反例或可重读坐标；
- **查无可查且属需求层不一致** ⇒ `HUMAN_REQUIRED`，并按 `human-required-condition` 登记恢复条件；同一缺口须作为上游缺口登记（该不一致本应在 Propose 或 Plan 阶段被拦下）。

Brain 形成 FINDING_DISPOSITION：
- 若缺乏规范依据判定为 `VERIFIER_OVERREACH`，作为有效终止 disposition 驳回该 finding（`accepted_route_code = null`，无 producer repair，无 current-stage Replan，不触发 `HUMAN_REQUIRED`）；
- 若接纳 problem claim，Brain 确定 route 并指派 repair owner（如 General 或 Worker）或 route Planning / Research；
- repair owner 自主决定 bounded HOW，Brain 与 Reviewer 均不替代 repair owner 构造 technical repair design。

Brain 仲裁 Reviewer Finding 并指派 repair owner 后，若当前没有新的有效 Review action，Reviewer 的既有 lifecycle binding 按 §3 保持有效，Brain 直接推进 repair owner 的工作；该保留不产生 Herdr Link 消息或 ACK。需要 claim clarification 时按本节既有条件处理；修复完成后，依据当前 Git、Plan、Authority 与 Reviewer binding 选择 recheck 或 fresh/reset。

Repair owner 完成修复后，Brain 只重读本次 recheck 所需的 Git、Result/Finding、Plan、Authority 和 basis，并按以下条件选择 continuation 或 fresh：

- `code-verifier` / `stage-reviewer`：target/basis、Stage/Slice/Plan/snapshot、identity
  和 clean-room 条件均未改变，且 Reviewer 仍 read-only → 同一 Reviewer 做 bounded
  incremental recheck，只覆盖既有 finding、失败 criterion、repair diff 和 required
  scope；
- `stage-plan-verifier`：Plan 或 Map 修订后，默认由同一 SPV 在新 tuple 上做 bounded recheck（可重开任意检查面、不得只核差异、结论须针对当前 tuple 新出具）；仅 reset 三条（见 `.agents/contracts/brain/automation/planning.md` §2.3）才创建 fresh full initial 验证；
- Reviewer、pane/session/Link trust 丢失，target/basis/Goal/Authority/Plan 重大变化，
  Reviewer 修改受审对象 / Plan / Authority（按契约写自己的评审报告 `review-report.json` 不属此列），`clean_room = yes` 或 Result/binding 无法完整重读 →
  `REVIEW_RESET_REQUIRED`，建立 fresh Reviewer 并重新独立初审。

Review Result 只有在 schema/binding、currentness 和对应持久化/证据步骤完成后，才产生对应的 `PASS`、`PLAN_READY` 或 normal `STAGE_ACCEPTED` 业务事实；`MES_MAINTENANCE` 的 `PASS` 是 evidence-only，不产生 MES 业务事实。`FINDINGS`、`BLOCKED`、bare `PASS`、claim clarification、`idle`、`done` 均不单独关闭 review lifecycle。

## 7. Recovery

统一恢复路径为：

```text
LOSS_DETECTED → REHYDRATE → BINDING_CHECK → RECOVER | REUSE | FRESH
             → RESULT_REVALIDATE → NORMAL: MES | RECOVERY_REBASELINE: Forensic + Audit + Plan/Git | MES_MAINTENANCE: Recovery Plan + Git + frozen/forensic/audit
```

`LOSS_DETECTED` 包括 Agent/pane/session 丢失、Brain 重启、Link reply 丢失和 Host
退出。Brain 先读取 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「恢复依据」，仅对受影响 role 按下列 mode-specific 输入重建 basis，再执行 binding check 与 Result revalidation：

- `NORMAL`：canonical Authority、`delivery/project-stage-map.md`（active Map entry）、Planner candidate Plan（含 `project_stage_map_ref`）或 Execute/CV/Review accepted Plan、可靠接纳成果与结构化 Result/Finding、Git/worktree reality，可信 MES facts 参与追溯；`MES_MAINTENANCE` 不读取 normal work/result facts。
- `RECOVERY_REBASELINE`：root-bound forensic incident + read-only audit + current recovery Authority + candidate Plan/Map/Git tuple；`MES_MAINTENANCE`：recovery candidate Plan + current Technical Authority + Git candidate/integration evidence + frozen snapshot exact digest/count + forensic/audit refs + Brain bounded authorization；两者不读取或声称 current NORMAL MES work/result，`PLAN_READY` 在 baseline/maintenance evidence closure 前不写 MES。

| 场景 | 合法动作 | 关键条件 |
|---|---|---|
| Worker 有 durable code/Evidence，Agent 丢失 | `recover-task` | 保留现有成果；重新验证 root-bound scope/binding |
| Worker/Prototype Agent 仍 live 且 binding/identity current | `reuse` continuation | 重新发现 peer；无 in-flight/pending Result |
| Reviewer session/Agent 丢失或 trust 不可证明 | fresh Reviewer | 完整独立初审；不恢复历史未接纳推论 |
| One-shot 缺少有效 Result | fresh one-shot 或 typed blocker | 不把旧状态当完成 |
| binding/scope/snapshot/target/basis（含 Map basis）改变或缺失 | `fresh` 或对应 recovery | 返回 `LIFECYCLE_CONTINUATION_BLOCKED` 或 `REVIEW_RESET_REQUIRED`；不依赖 hidden session |
| unsafe shared MES writer integrity incident | 先读 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「故障影响」判定当前 lifecycle 动作；writer 修复入口读 `mes.md`「Maintenance/recovery implementation boundary」节（机器语义 owner：`.agents/contracts/brain/automation/runtime.md#/entities/mes-maintenance-recovery-boundary`） | public status is observation only；按该 boundary 复核 maintenance binding / quarantine / authorization，保留现场，不自动 retry/history surgery |

Recovery 不覆盖用户已有 code、Evidence、projection 或其他 durable artifact；不使用
checkout、重写、stash 或隐藏 session 清理未知状态。若 Map basis 丢失或无法从 candidate Plan
与 Git basis 重建，直接进入 recovery/fresh，不依赖 hidden session。不恢复旧 Agent Name、
pane id、transcript、claim clarification、next-action 或 credential 链。
### 7.1 恢复启动的 start 回执归属

（语义 owner：`tech-spec/contracts.md#/entities/first-dispatch-attribution-diagnostics`、`tech-spec/contracts.md#/entities/recovery-anchor-reconstruction`；本节只写 Brain 的操作顺序。）

1. **先校验参数，再统计名字占用**：Host 在 start 参数校验处拒绝（typed `START_INPUT_INVALID`，工具未运行、未创建实例）的尝试不占用 Agent Name；Brain 补正后可用**同名**做首次有效 start 并单独归属。任何可能已创建实例、但回执不可证的尝试仍占用该名字，不得猜测归属。
2. **start 必须单独返回完整原始回执**：close、start、send 分开执行；start 的输出只含本次 flat receipt（Herdr `StartAgentReceipt`），不裁剪、不包进数组，也不在同一脚本 start 之后继续执行可能抛错的步骤。回执缺失、后段抛错、输出截断或 close+start 合并时，Host 以 `START_PLACEMENT_INVALID` 指名可观察子因（`[start_placement cause=…]`）并给出恢复路径。
3. **恢复顺序**：按 lifecycle 核对并退役可能存在的旧实例（不凭旧名、声明路径或他人报告信任其落位）→ 用**新名**启动本会话的生产者 → 独立取回其完整 receipt 并完成 actual/trusted 核对 → 只有通过核对的新 producer 才可作为 verifier 的 `with=anchor`，verifier 自己的 receipt 仍单独核对 → 再发首包。没有可重证授权、可信目录或完整新 receipt 时停止首发并指明缺失项。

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

Reset 是旧 lifecycle 失效后的 fresh boundary，不是静默续接。Brain 先保留并重读已存在
的 durable work（含已落盘的 Map 与 Plan 草稿），再按 workflow §5.1 固定 dispatch 顺序
启动新 Agent（placement 由 Link 机械创建，Brain 不持有 raw pane/tab/workspace ID）；旧 Agent Name、
pane/session、claim clarification 和旧 Result 不作为新 cycle 的 authority。

## 9. Lifecycle completion

每个 lifecycle decision 完成前，必须证明：

- 当前 branch 的最小 binding、Role Skill、Plan/Authority（SPV 包含 referenced Map entry）、Git basis 和
  scope 已由对应 owner 核对；
- branch 与当前 role、identity、snapshot、review basis 相符；
- Result 已完成 schema、digest、scope、唯一性和 `actionToken` 校验；
- formal 业务结论已经由 Evidence publish（flow-evidence-owner）按模式发布，或 maintenance/recovery evidence 已满足其独立 seam 的 no-write/审计规则，或 typed blocker/no-write 已保留并给出恢复方向；
- 没有用 Agent narrative、Link delivery、pane/session、claim clarification、checkbox 或 progress
  投影替代 MES/Git authority。
