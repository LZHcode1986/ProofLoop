# Brain Workflow Contract

- 位置：`.agents/contracts/brain/hitl/workflow.md`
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
- 已有 Project Stage Map 时，联合 current Map 与 MES/Git facts 判断下一 Delivery Stage 的 route；需要 Stage composition judgment 时路由 Planning Flow（dispatch `planner`），不自行 planning；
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

**Step 1 — RECONSTRUCT**：按本节「Step 1 的恢复依据（本地只读等价副本）」重读受影响事实，
结合 incoming 结构化 Result/Finding 重建当前 scope、basis、事件 identity 与相关 relations。
若当前 basis 无法唯一重建，留在既有 recovery 或 typed-blocker 路线。
完成标准：下一个决策使用的每个 identity 都有当前 durable 或 repository 来源支撑；
不依赖对话记忆、Agent 摘要、时间戳排序或推断的 newest state。

**Step 1 的「恢复依据」（本地只读等价副本；语义 owner 仍是 `outcome-recording-and-reuse` entity，由 Owner 审查）**

- **恢复依据**：先从适用的 canonical Authority、candidate/accepted Plan、可靠接纳成果、结构化 Results/Findings/Review evidence 与实际 Git/worktree/code reality 重建 basis，再按 Flow/lifecycle 决定恢复；可信 MES records 参与追溯。安全条件满足时按需 reconcile MES projection/relation，不先补齐非关键历史，不伪造缺失事实。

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
  `VERIFIER_OVERREACH` disposition 终结该 claim；
- 独立 claim 独立仲裁；同一 verdict 中捆绑的另一个已成立 claim，不给该 claim
  提供 normative support；
- `TECHNICAL_UNKNOWN`、`EVIDENCE_GAP`、`RUNTIME_BLOCKER`、`USER_DECISION_REQUIRED`
  等 typed blocker/unknown 不要求 current contradiction，在 current basis 验证后按
  各自既有 Contract 走 typed route。

完成标准：每个被接纳的 corrective route 都有可追溯的 normative source 与当前矛盾；
每个被驳回的 claim 有基于 missing support 或 role scope 的有界理由，而不是
reviewer preference。本文件不编码项目、reviewer、技术、Task 大小或历史 incident
案例作为判据。

**存量 Authority 整改的触发（既有事件，不新增事件类型）：** 现有 Authority 的内部互斥定义、跨文档不一致、已被新决定取代却仍作为当前规则的旧定义，以及 approved 要求缺少技术或验收映射的完整性缺口，都在本步骤被识别为已闭合的可观察事实；两侧都能重建为 current 且属同一 scope 的矛盾，作为已存在的边界事件（新实质工作 / invalidation）进入既有 Authority 变更 / Propose route，复用现有 route code 与 `authority-update` 机械边界，不新增状态、事件、route code 或 Gate。任一侧 currentness 不成立于当前 basis 时，先走既有 evidence / recovery route，不据此改写 Authority。

**技术可行性与用户决策的分界：** Brain 在处理来自 Plan、Result 或 Finding 的方案取舍时，应依据当前 Authority 与可重读技术证据判断问题性质，并按以下顺序逐级判断；每一级都只引用既有 owner，不新增 route code、状态或 Gate：

1. **性质与证据**：先确认问题类型与当前证据，说明普通流程为何无法解决（读本步骤 ARBITRATE 的判据与当前 Authority）。
2. **技术未决**：技术事实不足以判断（含“必须真实运行才能确认的行为”）→ 按 `.agents/contracts/brain/shared/technical-unknown.md` 的 §Evidence-need routing 二选一取证据：必须真实运行 → `prototype`；其余技术未决 → `researcher`，并按 `.agents/contracts/brain/shared/research.md` 与 `.agents/contracts/brain/shared/prototype.md` 的 §Use when 取派发前置。技术未决不构成 `HUMAN_REQUIRED`。
3. **规范冲突**：事实足够但规范互斥、或与 current Authority 冲突 → 走本步骤的存量 Authority 整改 route（`authority-update`），按受影响 Authority 派对应 Propose owner。
4. **产品意图**：规范足够但产品意图、权限或验收口径不清 → 交 `prd` / `general` 读取指导文档与历史用户裁定，确认是否真的是当前需求缺口。
5. **用户决策**：仅当 1–4 都已排除、剩余缺口确实是产品、权限或验收取舍时，才确认 `USER_DECISION_REQUIRED`，并由 Brain 形成局部 `HUMAN_REQUIRED`。

反例：技术 blocker 不得因“暂时答不出”升级为 `USER_DECISION_REQUIRED` / `HUMAN_REQUIRED`。若技术结论已经经过验证并由当前 owner 吸收，则使用现有合法路由继续，无需重复研究。

若本侧确实收到了 `investigation_request` / `escalation` 这类 Propose HITL 信封，则按本侧 §3.1 的对应行读取该信封的 owner；没有信封时走上述 shared 判据，有信封时走 §3.1 行。

**完成标准：** 每个拟升级为用户决策的事项，都能指出具体尚缺的产品、权限或验收决定及其可重读依据；技术未决事项已交由现有技术调查 owner 处理。方案数量或 Plan 自述的“需要用户确认”不单独构成产品决策缺口。

**Step 4 — ROUTE**：只发送稳定 identities、bindings、refs、Brain-owned 授权与
launch 所需 ephemeral transport identity；具体发送内容与 dispatch 顺序见 §5
Global Dispatch Rule。接收 Role 自行决定其内部方法。

**存量整改的 route 目标由问题性质决定：** 产品语义冲突 → `prd`；技术规范冲突 → `tech-spec`；
产品与技术同时变化 → 先 `prd` 后 `tech-spec`；代码偏离正确规范 → 对应实现 owner；技术事实
不足 → Researcher / Prototype；跨 Owner 冲突 → Brain 仲裁后按受影响 Authority 分别路由。正式
Planning/SPV `AUTHORITY_GAP` 的 owner 与 route 不变。

完成标准：目标 owner 能仅凭 canonical refs 执行，无需 Brain 编写的 semantic rewrite。

### 2.2 单题纪律与多 Stage 并行（FR-025）

本节只写 Brain 的 HITL 操作纪律；跨 Stage 语义 owner 是 `tech-spec/contracts.md#/entities/parallel-stage-integration-contract` §4.7，`HUMAN_REQUIRED` 条件的机器语义按其现有 owner 执行。

- **单题。** 同一时刻全局只保留一个未决提问。存在多个真实 `USER_DECISION_REQUIRED` 时，Brain 只送出一个问题；该题已答并记录后，才处理下一题。未答期间不重复提问，不把 `idle` / 未回复 / transport 状态当作回答或 stop。
- **局部继续。** `HUMAN_REQUIRED` 只在其声明的 Stage / Slice 范围和真实依赖后代内暂停；等待回答期间其他独立 Stage 按 `tech-spec/contracts.md#/entities/parallel-stage-integration-contract` §4.7 的并行准入与局部继续规则推进。技术缺口不得升级为提问，只有既有全轮 stop 判据成立才停止整轮。

## 3. Trigger → Flow → Exit

| Trigger | Flow / owner entry | Exit / next boundary |
|---|---|---|
| 新产品范围、行为或验收需要建立/修改（含历史 `PROJECT_READY` 后的新实质工作 / 新一轮交付） | Propose：串行派发两个 HITL 内容生产 Role —— `prd`（第一段）→ 接纳其 contribution 后 `tech-spec`（第二段）；两段信封经 `packages/runtime/src/envelope/registry.ts` 的同一静态 registry 同源 `construct`/`validate`（CLI 形态 `envelope construct --kind <kind>` 与 `envelope validate --kind <kind>`，kind 取 `authority_contribution` / `contribution_complete`），字段闭集由该入口声明；`tech-spec` 判定存在 frontend scope 时在 `tech-spec/frontend.md` 交付后端交接部分（仅后端接口与后端对前端的影响；前端技术规范细节与 Design prototype 由用户在前端独立轨自行加载 `.agents/skills/frontend-tech/SKILL.md` 补全）；Brain 只派发、路由、fresh-read 验收并宣布 `PROPOSE_READY`，不撰写或改写 PRD/tech-spec 内容 | `PROPOSE_READY` → 进入该 delivery cycle 的 Planning；post-ready 新实质工作不得绕过 Propose；现有 Authority 的存量整改走同一 Propose：该整改的触发判定不在本侧承载；本侧只承接由此进入 Propose 的 HITL 内容生产，按受影响 Authority 把内容生产派给串行两段（`prd` → `tech-spec`），不因该问题新建 Flow、Gate 或状态；接纳 contribution 时 Brain 独立重读并逐项确认 current Authority、问题清单、改动范围、跨文件一致性、验证结果与未决事项 owner，`contribution_complete` 的 readiness / self_check 只是该段自查；同一接纳动作内确认 Authority 洁净度——正文留长期产品/技术规则而非当前实施进度或库存快照、迁出的实施状态与测试结果及历史细节仍可从 Plan/Task/Evidence/Archive 重读、稳定规范 ID 与规范数量及唯一 owner 未被误删、发现的污染交回对应 owner 而 Brain 不改写正文；洁净度确认只在该 Propose / `authority-update` 事件执行，不派生 per-turn 或无关 Authority 的全量扫描 |
| Planning/SPV formal `AUTHORITY_GAP` | Propose：按受影响 Authority 派回对应 Propose owner —— Product/PRD 决定 → `prd`，Technical Authority → `tech-spec` | bounded Authority update → Brain acceptance → `authority-update` → `PROPOSE_READY` → fresh Planning/SPV；普通 repair不新增用户 checkpoint |


### 3.1 Event-local fresh-read pointers
<!-- dup:wf-read-owner-L139 -->
选定 owner 之后的派发顺序、载体判定与发送边界在 §5.1；本节的表只回答「该读哪个 owner」。
<!-- /dup:wf-read-owner-L139 -->

<!-- dup:wf-read-owner-L143 -->
**owner 列与 WHEN 键（机器可读约定）**：每行 `WHEN` 恰一个 canonical 键（反引号包裹、全表唯一）；第三列 `owner` 取自闭集 `status | wol | mes | brain`，声明该键的可观察承接面——`status`：`status` 投影可观察该状态，并必须产出以该键为键名的 cue；`wol`：WOL 两栏事务结果（`{operation, runtime, mes}` 的 closed 列态）承接；`mes`：MES durable 事实或 typed 写入拒绝承接；`brain`：Brain 侧 Link 结果 / 生命周期 / 仲裁事件，承接是 Brain 按本行 fresh-read 的纪律本身，无机械 cue 义务。`status` 只对 `owner=status` 行投影 cue：cue = 该行 `WHEN` 键 + 该行 `READ` 指针（语义见 `tech-spec/contracts.md#/entities/status-read-face-currentness-contract`），由 §3.1 机械投影，不做路由决定、不建第二张状态映射表；cue 键集合与 `owner=status` 行的双向一致由 `tech-spec/acceptance.md#/entities/STATIC-54` 校验。
<!-- /dup:wf-read-owner-L143 -->

| WHEN | READ | owner |
|---|---|---|
| `contribution_complete` | Propose HITL 信封：对应 Role Skill 的「消息信封」节（`.agents/skills/prd/SKILL.md` Product 范畴 / `.agents/skills/tech-spec/SKILL.md` 技术范畴）；两 kind 经 `packages/runtime/src/envelope/registry.ts` 的同一静态 registry 同源 `construct`/`validate`（CLI 形态 `envelope construct --kind <kind>` 与 `envelope validate --kind <kind>`），字段闭集由该入口声明；信封 kind 是 Brain 的唯一路由键，Brain 只读该节，不读 Role 方法正文 | brain |
| `investigation_request` | Propose HITL 信封：对应 Role Skill 的「消息信封」节（同上）；技术范畴目标 owner 仅 `researcher` / `prototype` | brain |
| `escalation` | Propose HITL 信封：对应 Role Skill 的「消息信封」节（同上）；`blocker_class` 闭集由 Brain 分类路由 | brain |
| `PROPOSE_CONTRIBUTION_DECISION` | Propose contribution acceptance / rollback（`tech-spec` 发现 PRD 缺口、用户要求改 PRD、现有 Authority 的存量整改贡献）：对应 Role Skill 的「Rollback」与「验收协议」节 + 本文件 §3 Propose 行；Brain 只判 route（回 `prd` / 继续 `tech-spec` / 进入 Planning）与本文件 §3 的独立接纳确认项，不写 Authority 内容 | brain |

## 4. Cross-Flow transitions and completion

- Propose 的 core canonical Authority 始终是四类（`PRD.md`、Architecture、Contracts、Acceptance）；存在 frontend scope 时，同一 Propose 还必须由 `tech-spec` 在 `tech-spec/frontend.md` 交付后端交接部分（后端提供的接口与后端对前端的影响）后才能返回统一的 `PROPOSE_READY`；前端技术规范细节与 Design prototype 由用户随后自行加载 `.agents/skills/frontend-tech/SKILL.md` 在独立前端轨补全，不属于 Propose 的完成条件，也不增加 Propose 内部 Gate 或新的完成状态。
- Propose 的内容生产由两个 HITL Role 串行承担：`prd` 产出 `PRD.md` 与 PRD Context，`tech-spec` 产出 Architecture / Contracts / Acceptance（frontend scope 存在时条件性产出 `tech-spec/frontend.md` 的后端交接部分）。Brain 不撰写或改写这些 Authority 内容，只做派发、路由、fresh-read 验收与 `PROPOSE_READY` 宣布。
- Formal `AUTHORITY_GAP` remains a Planning/SPV route: it covers PRD→tech-spec omission/contradiction or unchanged Product intent whose bounded current code/runtime reality invalidates or proves insufficient the current Technical Authority. Brain routes it to the current Propose owner; implementation choice, feasibility uncertainty, and Runtime defect remain `PLAN_GAP`, `TECHNICAL_UNKNOWN`, or normal repair routes.
- After an authorized Authority owner completes a bounded update, Brain fresh-reads the canonical package, accepts the exact update, and uses `authority-update` as the mechanical Git boundary. This is not a new phase or approval Gate.
- 存在 frontend scope 时，`PROPOSE_READY` 只交付 `tech-spec/frontend.md` 的后端交接部分与前端范围提示，不绑定前端 handoff；Brain 向用户说明可自行加载 `.agents/skills/frontend-tech/SKILL.md` 在独立前端轨补全前端技术规范与 Design prototype。用户明确确认前端技术规范并由 `frontend-tech` 按该技能提交边界提交 git 后，Brain 只对该提交的精确 blob 机械使用既有 Host 工具 `proofloop_frontend_handoff` 的 `record` 记录本轮前端范围绑定：`delivery_cycle_id` + `tech-spec/frontend.md` 路径 + 该提交 + blob sha256（不审内容、不改 `frontend.md`）。只有该绑定构成当前前端范围；仅工作树存在文件、旧轮次、错摘要或不可读提交均不呈现为当前范围。`tech-spec` 判定无 frontend scope、未产出 `tech-spec/frontend.md` 时记「无前端范围」，原 Propose 正常完成。不新增 MES fact、Evidence unit、角色、信封 kind 或 CLI operation。
- 有已记录的前端范围绑定时，Brain 向用户呈现精确范围与原件定位，并给出用户自行启动的独立执行/评审入口（`.agents/skills/frontend-execute/SKILL.md` / `.agents/skills/frontend-review/SKILL.md`）。Brain 不自动派发、提醒或代评；前端活动不进入 Thin Plan、JIT、Work Packet、lane、CV、`integration apply`、Stage Review 或 MES。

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
   - 该匹配解析出的路径在仓库内**存在**（`test -f` 为真）。

   指针样例：`Role Skill（执行角色任务前先读取）：.agents/skills/<config_agent>/SKILL.md`。接收者先读该文件，再处理 packet。`NEW / FRESH / RECOVERY-new-agent` 首包带指针；同一 Agent 的后续消息直接发 packet。判定范围仅此首包指针；
8. lifecycle 接纳 Result；`sent`/pane state/idle/done 不代表完成。
<!-- /dup:wf-dispatch-L240 -->

<!-- dup:wf-dispatch-L268 -->
具体 dispatch：
<!-- /dup:wf-dispatch-L268 -->

- PRD / tech-spec：`start(name, config_agent="prd")`、`start(name, config_agent="tech-spec")`（Propose 串行两段；同一 Propose 内 `prd` 接纳后派 `tech-spec`，两者各自 pane 直连用户）
<!-- dup:wf-dispatch-L277 -->
- General：`start(name, config_agent="general")`；派发包**经 `envelope construct --kind general_ordinary_direct` 产出**并过同一 validate，发送内容就是该入口的输出（散文附录另起、与 envelope 分离）；包内 `Expected result` 取闭集值（`.agents/contracts/brain/shared/general.md` §Machine-parsable closed sets 的 `general_result_values`），结果按 `general_result` 形态回传
- Researcher：`start(name, config_agent="researcher")`
<!-- /dup:wf-dispatch-L277 -->
<!-- dup:wf-dispatch-L284 -->
Normal dispatch 不需要 `peers` 前置；`peers` 仅 address discovery / recovery。
<!-- /dup:wf-dispatch-L284 -->

<!-- dup:wf-dispatch-L286 -->
本文件不复制 Herdr Link schema、CLI flags、round-robin 实现或 runtime 参数闭集；这些由 `.agents/agent_config.json` + Herdr Link 机械拥有。
<!-- /dup:wf-dispatch-L286 -->

## 6. Context pointers
本文件只提供路由入口。执行细节由以下唯一 owner 持有：

- Propose HITL 内容生产 Role 方法：`.agents/skills/prd/SKILL.md` 与 `.agents/skills/tech-spec/SKILL.md`（含其 packet/消息信封与 references），由被 dispatch 的 Propose HITL instance 加载；Brain 只按 §3 Propose 行派发与验收，不加载 Role Skill 作为 Flow 方法源。
<!-- dup:wf-host-stop-L326 -->
- Brain host 只按本路径加载路由入口；Pi/OpenCode 提供宿主能力，不复制本 Contract
  的流程正文，不建立第二个 durable workflow/controller state。

## 7. Terminal and blocker discipline

**Silent continuation（何时可以停）：**本节是继续与停止的判据来源，Brain 在每个控制决策处按本节判定，不另立停止条件。Brain 在一条已授权链上只有在三种情况下停：① 产生 typed blocker；② 需要 `USER_DECISION_REQUIRED`；③ 一个 Propose / Stage 收口。除此之外，只要下一动作的 owner、依据（canonical refs）与判据都可重读，就继续派发，不插入阶段性汇报；`flow_stop=non-stop` 时尤其如此。继续时按下一动作 owner 的 canonical refs 直接派发该动作；停止时必须写明停止理由（哪条既有停止条件成立）、可继续的下一步与所需输入，否则该停本身不成立。
<!-- /dup:wf-host-stop-L326 -->

- `PROJECT_READY` 历史事实不单独构成当前 workflow 终态；新的实质工作、scope 增量或产品 intent 变化是新的 Routing Boundary，必须进入 Propose。
- `status` 公开 sparse JSON 的**缺省 `flow_stop` 一律读作「未形成 stop」**；带 typed `findings` 读作「读取不可判定」（fail-closed）。两者都不是 `non-stop` 的隐式声明，也都不构成 stop 依据；只有显式 `flow_stop=stop` 与同源 typed `blockers` 才按 §7 停止。
<!-- dup:wf-host-stop-L339 -->
- 缺少或矛盾的事实、绑定、scope、transport 或验证条件必须返回对应 typed blocker，
  保留原始原因和恢复方向；不得以 Link 传输状态、pane 状态、进度投影或叙事补全。
<!-- /dup:wf-host-stop-L339 -->
- HITL 单题与多 Stage 并行边界按本文件 §2.2 执行；等待回答不单独构成 stop，其他独立 Stage 可继续。
