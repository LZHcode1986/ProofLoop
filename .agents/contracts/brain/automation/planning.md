# Planning Flow Contract

- 位置：`.agents/contracts/brain/automation/planning.md`
- 角色：Brain-owned **Planning Flow orchestration** 的唯一 canonical source。只描述 Brain 在 Planning Flow 内的 event → transition → dispatch / authorization；**不包含 Planner 的 Planning HOW**（MAP CHECK / BIND / TRACE / COMPOSE SLICES / VALIDATE SLICE TOPOLOGY / DECOMPOSE TASKS BY SLICE / RECONCILE / CLOSE / FREEZE 等属于 `planner` Role Skill）。
- 引用：Brain 按 `.agents/contracts/brain/automation/workflow.md` §3.1 的 event-local pointer 进入本 Contract；本文件不复制 workflow body、Planner HOW 或 mechanical 事务正文。

## 1. 进入与退出

- **进入**：Routing Boundary 选择 Planning Flow（`PLANNING_ENTRY`）。前置 predicate = `MES initialized + current PROPOSE_READY`（该判定只属于 Brain，Planner 不重复检查；MES 可提前初始化，只建立 infrastructure metadata）。
- **退出**：`PLAN_ACCEPTANCE` 完成后 Planning 完成，accepted Plan 成为 execution instruction，Brain 按 workflow 进入 Execute Flow（`.agents/contracts/brain/automation/execute.md`）。
- Planning 只有在针对**当前 candidate tuple 新出具**的 SPV `PLAN_READY` 且 Brain 完成 Plan acceptance 后才允许进入 Execute；candidate Plan 不自动成为 accepted Plan。

## L2 — Planning 阶段工作项（入口里程碑 → 工作项 → 结果去向）

八字段（`id` / `prior` / `what` / `runtime_links` / `allowed_results` / `per_result` / `completion_criteria` / `milestone`）的字段集与定义唯一 owner 是 `tech-spec/contracts.md#1.5`；本节只填值，不自创字段、不复制任何 owner 正文。`milestone` 只取既有闭集成员（`MES_STATUS_PHASES` / `LANE_MILESTONES` / `PROJECT_READY`，词表 owner 同上）；结果码与枚举一律以指针指向既有常量，本节不手抄第二份。**紧后由紧前反图派生**：机械成功不是控制事件，成功即按 `packages/runtime/src/cli/stage-sequence-catalog.ts` 的 `after` 边反向进入后继工作项，本节不另列后继表。

### 入口里程碑

- 入口：`PLANNING_ENTRY`（§2.1）成立——`MES initialized + current PROPOSE_READY`；本节相位标签 `PLANNING`。
- 出口：`PLAN_ACCEPTANCE`（§2.4）完成后离开本阶段，下一阶段是 Execute Flow（`execute.md`）；首个 lane 的命名由 work-item cold-start 窗口结论供给（`tech-spec/contracts.md` §1.6 / `execute.md` §2.1）。
- 读完本节即可做完本阶段的推进决策：各列是字段值（既有 owner 指针），不是阅读引导。

### 工作项

| id | prior | what | runtime_links | allowed_results | completion_criteria | milestone |
|---|---|---|---|---|---|---|
| `planning.pa-publish` | `N/A` | 在 Brain 接纳当前候选的 SPV `PLAN_READY` 后一次发布 Planning Evidence unit，保存 PVR、PA 及其 support | `proofloop evidence publish`（family `planning`） | 成功发布 unit ｜ `EVIDENCE.*`（`EvidencePublishError`，`packages/runtime/src/evidence/flow-evidence-publish.ts`） | `planning-owner.md#/entities/planning-acceptance-succession` | `PLANNING` |

### 结果去向（`per_result`）

条目形如 `<结果>` → 读 `<同侧指针>`（承接方 = `workflow.md` §3.1 该行的 owner 列）。**typed 拒绝不是新结果分支**：它不使本工作项完成，按 `workflow.md`（§3 的「verifier/reviewer finding 或事务 blocker」行）回 Brain 仲裁。

- `planning.pa-publish`：`accepted` → 读 `workflow.md#3.1` 的 `accepted` 行（承接方 `status`）。

## 2. Event → Transition

顶层只保留 event → branch pointer；只有当前 event 对应的 branch 进入 active context。

### 2.1 PLANNING_ENTRY

- Brain 确认 entry predicate（`MES initialized + current PROPOSE_READY`）与四个 canonical Authority path presence observation（present / missing / unreadable，read-only，不判断内容）。
- **C4/U17 首次规划两步**：每轮**首次** Stage 计划前，Planner 先产出完整 Stage Map 并报 Brain；Brain 派 SPV 做 **Map 完整性审查**（evidence-only：只回 verdict 与 findings，不改 Map、不产 durable finding，也不替代候选 Plan 的 SPV 验证）；遗漏补齐后重新审查；通过才进入 §2.2 的 candidate Plan 编写。Brain 的覆盖性检查门（U11）与此审查**并存**，不互替、不互证。判据 `tech-spec/acceptance.md#/entities/E2E-83`。
- dispatch Planner：`start(name, config_agent="planner")`；只传 current target / binding / fact refs / mutation boundary（`project_root`、active Map target/path、canonical Authority refs、current MES/Git facts / Git basis、Planner write paths、actionToken），**不携带 Planning method**。Brain 重启后用新名重建 Planner，先独立取回完整 receipt（`agent-lifecycle.md` §7.1），旧名不作锚。
- **派发通行码可推导**：NORMAL `planner_dispatch` 的 `actionToken` 按 `tech-spec/contracts.md#/entities/derivable-action-token-contract` §2.1.7 由本次授权的 Git commit、canonical Map 路径、该 commit 中的 Map blob OID 派生（首次 Map 尚不存在、尚无 cycle / 目标 Stage 锚时对应成员为空串，为合法空锚）；Brain 构造前用 `packages/runtime/src/envelope/dispatch-token.ts` 的只读 `derivePlannerDispatchActionToken` 取得：同一授权绑定重送复用原值，新的已接纳前序 Result / disposition 令新派发可区分；Agent 不自造、不裁剪、不从 transport id 派生。
- 机械接口：`planner_dispatch` packet 的字段闭集与 binding 由本 §2.1 的 machine-consumed 声明唯一 owner（逐条派生自上方 dispatch 内容条目，不合并、不拆分、不新增 §2.1 未列出的内容，也不引入 `target_agent` / `caller` / `expected_result`）；Brain 发送前经 `packages/runtime/src/envelope/planner-message.ts` 同源入口构造，Planner 接收端经同一入口校验（同一 schema 驱动 construct/validate）。Envelope 完整显式 schema：

```yaml
PLANNER_DISPATCH:
  project_root: <canonical-trust-root>   # required; current target
  project_stage_map_ref: <delivery/project-stage-map.md#<stage-entry>>   # required; active Map target/path
  authority_refs: [<tech-spec-file>#<section/entity>, ...]   # required; canonical Authority refs（tech-spec-only）
  git_basis:
    head: <40-hex Git HEAD>   # required; current MES/Git facts / Git basis
    branch: <stage branch>    # required; 形同 §2.2 `git_basis`（同一 candidate basis）
  write_paths: [<root-relative path>, ...]   # required; Planner write paths（mutation boundary）
  actionToken: <current-dispatch-token>   # required; ephemeral dispatch/lane binding（匹配当前 packet）
```
- 期待结果：Planner 返回 `CANDIDATE_PLAN_READY` 或 typed blocker。

### 2.2 CANDIDATE_PLAN_READY

- Brain 消费 Planner 的 `CANDIDATE_PLAN_READY`。**本 §2.2 是 Planner Result envelope 字段闭集与 binding 的唯一 owner**：Planner Role Skill 与 Brain 都引用本 source，Planner Skill 不复制、Brain 不通过加载 Planner Skill 获得该 schema。Envelope 完整显式 schema：

```yaml
CANDIDATE_PLAN_READY:
  candidate_plan_ref: <root-relative candidate Thin Plan ref>   # required; pre-accept（尚未接纳）
  project_stage_map_ref: <delivery/project-stage-map.md#<stage-entry>>   # required; 与 candidate Plan 同一 Git basis; Map 正文不复制进 envelope
  stage_id: <canonical Stage ID>   # required
  authority_refs: [<tech-spec-file>#<section/entity>, ...]   # required; tech-spec-only（PRD 不进 authority_refs）
  git_basis:
    head: <40-hex Git HEAD>   # required; candidate Plan/Map 所在 basis
    branch: <stage branch>    # required; 形同 SPV template `git_basis`（同一 candidate basis）
  actionToken: <current-dispatch-token>   # required; ephemeral dispatch/lane binding（匹配当前 packet）
```

binding：
- `candidate_plan_ref` 是 pre-accept candidate（尚未接纳），不得误标为 accepted；
- `project_stage_map_ref` 与 candidate Plan 处于同一 Git basis；Planner 只携带稳定 ref，正文不复制进 envelope；
- `authority_refs` 只指向 Technical Authority Pack（tech-spec-only），不携带 PRD-only obligation；
- `actionToken` 回显该次 `planner_dispatch` 的派发值（按 §2.1「派发通行码可推导」由 §2.1.7 派生）并匹配当前 packet；Agent 不生成、不裁剪、不从 transport id 派生；
- Result 只出现一次、完整且关联当前 packet；接纳/校验按 `.agents/contracts/brain/automation/agent-lifecycle.md` §4。
- Brain 负责建立 candidate Git boundary（mechanical `stage-plan` boundary，语义按 `.agents/contracts/brain/automation/commit-boundary.md`）。
- Brain dispatch 独立 `stage-plan-verifier`（SPV）：`start(name, config_agent="stage-plan-verifier", with=plannerName)`；SPV 验证的 exact tuple、dispatch packet 与 Result schema 的唯一事实源是 `.agents/skills/stage-plan-verifier/references/stage-plan-verifier-template.md`，本 Contract 只保留 dispatch 入口，不复制其 packet/basis 字段。`with=plannerName` 只接受本会话已按其自身 receipt 核对的新 Planner；旧名按 `agent-lifecycle.md` §7.1 退役换名。
- **派发通行码可推导**：NORMAL `spv_dispatch` 的 `actionToken` 按 `tech-spec/contracts.md#/entities/derivable-action-token-contract` §2.1.7 由「验证范围」与「验证所用 Git commit + 受审 Map/Plan exact 路径 + 其内容 digest」派生；Map 审查用 Map 的既有分支身份，受审对象已有 cycle 锚时直接从该对象读取；Brain 构造前用 `packages/runtime/src/envelope/dispatch-token.ts` 的只读 `deriveSpvDispatchActionToken` 取得。`spv_result` 回显其派发值。
- 机械接口（发送侧）：`spv_dispatch` 的发送内容经 `packages/runtime/src/envelope/spv-result.ts` 同源入口产出并过同一 `validate`；Host 在发送边界对已登记 kind 重跑同一 `validate`，未过即 typed 拒绝、不发送（`.pi/extensions/proofloop-flow-control.ts`）；不承诺 provenance 证明（`tech-spec/contracts.md#/entities/dispatch-construction-receipt-contract` §3.2 A1）。字段闭集仍以本 §2.2 的 machine-consumed 声明为唯一 owner。
- 期待结果：SPV 返回 `PLAN_READY | FINDINGS | BLOCKED`。
- 边界：Planner 到 `CANDIDATE_PLAN_READY` 即结束；candidate Git boundary / SPV dispatch / acceptance 均不属于 Planner Role Skill。
- 机械接口：`CANDIDATE_PLAN_READY` 的发送前构造与接收端校验经 `packages/runtime/src/envelope/planner-message.ts` 同源入口（同一 schema 驱动 construct/validate，发送内容=通过校验的那一份）；本 §2.2 的 YAML 声明是该入口的唯一 schema owner，本 Contract 不复制第二份字段清单。
- 桥接字段：`delivery_cycle_id` / `plan_digest` 是 Brain 授权 planning Evidence publish（flow-evidence-owner）时的补充输入（`packages/runtime/src/mes/semantic-event-planning.ts` 事件 payload 字段，经 Evidence publish 路径消费），**不进入本 envelope**；把它们或任何未声明字段塞入 `CANDIDATE_PLAN_READY` 会在机械校验处 typed fail closed。

### 2.3 SPV_FINDINGS / SPV_BLOCKED

- SPV 结果一律先回 Brain；raw finding 只是 evidence，不是 Planner 指令。
- SPV 的 `FINDINGS` / `BLOCKED` 是 **evidence-only**：仅作为 verifier evidence 回 Brain，**只形成 Brain 的 Planning Flow route**（见下方 route 分支），**不产生 durable `finding`**，因此**不产生 durable `FINDING_DISPOSITION`**（不 materialize `finding` / `finding_disposition` fact）；raw finding 的 `claimed_route_code` 只是 verifier claim，route 由 Brain 决定。
- Brain 重读 Authority / Plan / scope / code reality 后形成 Planning Flow route（Plan-local / Stage-Map impact Replan 或 typed blocker route，语义按 `workflow.md` §2.1 Step 3 ARBITRATE 通用仲裁 + `mes.md`；仅当 Finding 跨 binding boundary 或同一 failure family 再现时另按 `.agents/contracts/brain/automation/finding-convergence.md`）；SPV non-PASS 不产生 durable `finding`，故不产生 durable `FINDING_DISPOSITION`。durable `finding.disposition` 只消费 **exact-resolve 到 durable `finding` 的 `finding_ref`**（missing / non-finding / ambiguous 的 `finding_ref` 是 typed no-write，`packages/runtime/src/mes/semantic-event-finding.ts`）。
- 有效 Finding：按 impact 路由 Replan（Plan-local → 只修订 current Thin Plan；Stage-Map impact → Planner 修订 Map + 受影响 Plan），随后 Planner continuation / fresh Planning as current basis requires。
- `VERIFIER_OVERREACH`：`accepted_route_code` 为空，不触发 Replan。
- `BLOCKED`：结构化 blocker 回 Brain；按 blocker 分类 route（`AUTHORITY_GAP` → 当前 Propose Authority owner；`TECHNICAL_UNKNOWN` → Researcher/Prototype；其它 → 对应 typed route）。
- Plan 或 Map 修订后，必须在**新的 exact tuple** 上建立 candidate boundary。验证**优先由同一 SPV 做 bounded recheck**：它可以重开任意检查面、不得只核差异、不得跳过既有 finding 的闭合；结论必须是**针对当前 tuple 新出具的**（不复用旧 verdict）。仅当出现下列之一时派 **fresh full SPV initial verification** —— ① Stage 目标或 Authority 依据实质变化（Replan / 新 generation）；② 修订超出既有 `FINDINGS` 的范围；③ 该 SPV 上下文丢失或信任失效（`REVIEW_RESET_REQUIRED`）。

### 2.4 SPV_PLAN_READY → PLAN_ACCEPTANCE

- `NORMAL` 下 Brain 按 Tech Spec Contracts 9.1 接纳针对**当前 candidate tuple 新出具**的 SPV `PLAN_READY` 后，授权一次 `proofloop evidence publish`（family `planning`）。Runtime 发布同一 unit 的 PVR、PA 与唯一 `plan-acceptance-support`，已发布并读回的 PA 按 `planning-acceptance-succession` 解析唯一 current tip。
- **候选 Plan 结构校验（S133-A-T01）**：新 candidate Plan（含修订）的 Task 级 `dependencies` / `blocked_by`（含显式空表、retained legacy `depends_on` 与跨 Slice 引用）由只读结构校验拒绝，跨 Slice 依赖只由 Slice 级 `depends_on` 表达；SPV 在候选验证中按此反证，受控 Planning Evidence 接纳在 PVR/PA 写入前调用同一 `validateCandidatePlanStructure`（公开出口 `packages/runtime/src/index.ts`），拒绝为 typed `PLAN_BLOB_MISMATCH` 且零写。历史 accepted Plan 的原 Task 边与两载体形状仅按 exact blob 只读保留。SPV 还须从每个消费义务反查真实生产方并反证 Task 自足性：遗漏真实 Slice 前置、无实际产出依据的依赖边，或必须等未来 Task 才能闭合的分解，均为 `PLAN_GAP`；结构可机判的 Slice `depends_on` 悬空、自依赖与环仍由同一公开入口按精确图反例核对。
- MES 不再 materialize 这两类非 Execute 事实；unsafe shared MES writer incident 下禁止依赖该 writer 的 NORMAL acceptance；`MES_MAINTENANCE` 的 recovery candidate `PLAN_READY` 只是 maintenance/recovery evidence，closure 前不写 PVR/PA、不进入 NORMAL Execute。
- 读回该 Stage 的 current `PLAN_ACCEPTANCE` 后，Planning 完成，进入 Execute Flow。

## 3. Replan 与 continuation

- `resume`：不写新 generation，继续使用 current accepted generation。
- `restart`：Planning tuple 未变时于同一 generation 下重开受影响 Slice lane（Work identity 换新），上一 attempt facts 只作历史；未受影响成果按 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse` carry_forward，不重做、不伪造新 attempt completion。
- `replan`：同一 cycle 追加 accepted Plan generation（fresh Planner + candidate boundary + fresh full initial SPV）。三者都不生成新 `delivery_cycle_id`、不 backfill / 改写历史 facts（`.agents/contracts/brain/automation/runtime.md#/entities/append-only-no-backfill`）。
- **cycle 粒度（一 map 一 cycle；用户 2026-11-18 已定）**：一个 Project Stage Map generation 对应一个 `delivery_cycle_id`，map 全部 Stage 共用。`delivery_cycle_id` 的 minting 时点不变——仍由 Brain 在每次 NORMAL Propose 完成时生成（`.agents/contracts/brain/automation/planning-owner.md#/entities/delivery-generation-semantics`）；该 map 的首次 planning Evidence publish 只是该 ID 的首个持久锚点，不是第二个生成时点。执行中 map 增加 Stage、或用户在同一需求内追加范围（含同一需求批次的 bounded Authority update / continuation），一律不新开 cycle；只有「新 map（用户新需求批次）」或「当前 map 的 terminal 已关闭该 cycle」才开新 cycle。Stage 级 rotation（`.agents/contracts/brain/automation/rotation.md#/entities/mes-working-set-rotation`）只退出该 Stage 的 Execute 工作集，不结束 cycle。本条是上一条「三者都不生成新 `delivery_cycle_id`」向 map 生命周期的推广，不改变 resume / restart / replan 的任何既有语义。产品义务与判据：`tech-spec/contracts.md` §2.2.2「cycle 身份规则」增量、`tech-spec/acceptance.md#/entities/E2E-90`。
- 路由：Execute/Worker/CV 遇到 `PLAN_GAP` 统一回退 Brain 路由 Planning Flow 进行 Replan；Execute downstream 不直接 claim Product→Technical `AUTHORITY_GAP`。

- `implementation repair`（Plan 不变，bounded repair）→ 不进入 replan，不产生新 generation（整改方案 Case A）。
- Replan 后的成果判定只消费 Runtime 解析的 per-Task effective outcome：carry_forward Task 不重派；invalidated Task 进入新 execution lifecycle，但基于 current code reality 继续修改；Brain 不管理 generation number、不枚举全部历史 Result、不做 newest-wins 选择。全局 current effective outcome 定义唯一属于 `.agents/contracts/brain/automation/execution.md#/entities/effective-outcome-currentness`；本 Flow 只消费其 consequence，不复制 currentness 算法。

## 4. Context pointers（本 Flow 内事件所需的唯一 owner）

| WHEN | READ |
|---|---|
| `PLANNING_ENTRY` | 本文件 §2.1；`agent-lifecycle.md`（dispatch）；`mes.md`（initialization / presence observation） |
| `CANDIDATE_PLAN_READY` | 本文件 §2.2；`commit-boundary.md`（candidate Git boundary）；`agent-lifecycle.md`（SPV review-loop） |
| SPV `FINDINGS` / `BLOCKED` | 本文件 §2.3；`agent-lifecycle.md`；仅当 Finding 跨 binding boundary 或同一 failure family 再现时另读 `finding-convergence.md` |
| `SPV_PLAN_READY` / Plan acceptance | 本文件 §2.4；`mes.md`（PVR 与 PA 同 unit 受控发布，MES 不存副本） |
| Replan / continuation 决策 | 本文件 §3；`agent-lifecycle.md`；`mes.md` |

Planner 的 Planning HOW 唯一 owner 是 `.agents/skills/planner/SKILL.md`；本 Contract 不复制 MAP / TRACE / COMPOSE / DECOMPOSE 等 Planner method，也不通过加载 Planner Role Skill 获得这些 method。

## 5. 硬边界

- 本 Contract 只拥有 Planning Flow orchestration（event → transition → dispatch / authorization）；不承担 Planner 分解职责，不复制 Planning method。
- 不修改 Authority / MES / Git 业务语义；MES operational transaction layer 是 Execute-family NORMAL durable fact 的唯一写入者，四 family 正式结果由 Evidence publish 承载（flow-evidence-owner）。
- 不调用旧 Runtime CLI、不写 Receipt/Manifest/Gate；planning 相关机械事务（Git boundary、Evidence publish）由对应 Contract 拥有。
