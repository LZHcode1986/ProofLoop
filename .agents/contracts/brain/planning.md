# Planning Flow Contract

- 位置：`.agents/contracts/brain/planning.md`
- 角色：Brain-owned **Planning Flow orchestration** 的唯一 canonical source。只描述 Brain 在 Planning Flow 内的 event → transition → dispatch / authorization；**不包含 Planner 的 Planning HOW**（MAP CHECK / BIND / TRACE / COMPOSE SLICES / VALIDATE SLICE TOPOLOGY / DECOMPOSE TASKS BY SLICE / RECONCILE / CLOSE / FREEZE 等属于 `planner` Role Skill）。
- 引用：Brain 按 `.agents/contracts/brain/workflow.md` §3.1 的 event-local pointer 进入本 Contract；本文件不复制 workflow body、Planner HOW 或 mechanical 事务正文。

## 1. 进入与退出

- **进入**：Routing Boundary 选择 Planning Flow（`PLANNING_ENTRY`）。前置 predicate = `MES initialized + current PROPOSE_READY`（该判定只属于 Brain，Planner 不重复检查；MES 可提前初始化，只建立 infrastructure metadata）。
- **退出**：`PLAN_ACCEPTANCE` 完成后 Planning 完成，accepted Plan 成为 execution instruction，Brain 按 workflow 进入 Execute Flow（`.agents/contracts/brain/execute.md`）。
- Planning 只有在 fresh SPV 返回 `PLAN_READY` 且 Brain 完成 Plan acceptance 后才允许进入 Execute；candidate Plan 不自动成为 accepted Plan。

## 2. Event → Transition

顶层只保留 event → branch pointer；只有当前 event 对应的 branch 进入 active context。

### 2.1 PLANNING_ENTRY

- Brain 确认 entry predicate（`MES initialized + current PROPOSE_READY`）与四个 canonical Authority path presence observation（present / missing / unreadable，read-only，不判断内容）。
- dispatch Planner：`start(name, config_agent="planner")`；只传 current target / binding / fact refs / mutation boundary（`project_root`、active Map target/path、canonical Authority refs、current MES/Git facts / Git basis、Planner write paths、actionToken），**不携带 Planning method**。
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
- `actionToken` 由 Brain/Host 在 dispatch/lane binding 时建立并匹配当前 packet；Agent 不生成、不裁剪、不从 transport id 派生；
- Result 只出现一次、完整且关联当前 packet；接纳/校验按 `.agents/contracts/brain/agent-lifecycle.md` §4。
- Brain 负责建立 candidate Git boundary（mechanical `stage-plan` boundary，语义按 `.agents/contracts/brain/commit-boundary.md`）。
- Brain dispatch 独立 `stage-plan-verifier`（SPV）：`start(name, config_agent="stage-plan-verifier", with=plannerName)`；SPV 验证的 exact tuple、dispatch packet 与 Result schema 的唯一事实源是 `.agents/skills/stage-plan-verifier/references/stage-plan-verifier-template.md`，本 Contract 只保留 dispatch 入口，不复制其 packet/basis 字段。
- 期待结果：SPV 返回 `PLAN_READY | FINDINGS | BLOCKED`。
- 边界：Planner 到 `CANDIDATE_PLAN_READY` 即结束；candidate Git boundary / SPV dispatch / acceptance 均不属于 Planner Role Skill。
- 机械接口：`CANDIDATE_PLAN_READY` 的发送前构造与接收端校验经 `packages/runtime/src/envelope/planner-message.ts` 同源入口（同一 schema 驱动 construct/validate，发送内容=通过校验的那一份）；本 §2.2 的 YAML 声明是该入口的唯一 schema owner，本 Contract 不复制第二份字段清单。
- 桥接字段：`delivery_cycle_id` / `plan_digest` 是 Brain 授权 planning Evidence publish（flow-evidence-owner）时的补充输入（`packages/runtime/src/mes/semantic-event-planning.ts` 事件 payload 字段，经 Evidence publish 路径消费），**不进入本 envelope**；把它们或任何未声明字段塞入 `CANDIDATE_PLAN_READY` 会在机械校验处 typed fail closed。

### 2.3 SPV_FINDINGS / SPV_BLOCKED

- SPV 结果一律先回 Brain；raw finding 只是 evidence，不是 Planner 指令。
- SPV 的 `FINDINGS` / `BLOCKED` 是 **evidence-only**：仅作为 verifier evidence 回 Brain，**只形成 Brain 的 Planning Flow route**（见下方 route 分支），**不产生 durable `finding`**，因此**不产生 durable `FINDING_DISPOSITION`**（不 materialize `finding` / `finding_disposition` fact）；raw finding 的 `claimed_route_code` 只是 verifier claim，route 由 Brain 决定。
- Brain 重读 Authority / Plan / scope / code reality 后形成 Planning Flow route（Plan-local / Stage-Map impact Replan 或 typed blocker route，语义按 `workflow.md` §2.1 Step 3 ARBITRATE 通用仲裁 + `mes.md`；仅当 Finding 跨 binding boundary 或同一 failure family 再现时另按 `.agents/contracts/brain/finding-convergence.md`）；SPV non-PASS 不产生 durable `finding`，故不产生 durable `FINDING_DISPOSITION`。durable `finding.disposition` 只消费 **exact-resolve 到 durable `finding` 的 `finding_ref`**（missing / non-finding / ambiguous 的 `finding_ref` 是 typed no-write，`packages/runtime/src/mes/semantic-event-finding.ts`）。
- 有效 Finding：按 impact 路由 Replan（Plan-local → 只修订 current Thin Plan；Stage-Map impact → Planner 修订 Map + 受影响 Plan），随后 Planner continuation / fresh Planning as current basis requires。
- `VERIFIER_OVERREACH`：`accepted_route_code` 为空，不触发 Replan。
- `BLOCKED`：结构化 blocker 回 Brain；按 blocker 分类 route（`AUTHORITY_GAP` → 当前 Propose Authority owner；`TECHNICAL_UNKNOWN` → Researcher/Prototype；其它 → 对应 typed route）。
- Plan 或 Map material revision 后，必须在新的 exact tuple 上建立 candidate boundary 并调度 **fresh full SPV initial verification**，不复用旧 verdict、不存在默认 bounded recheck。

### 2.4 SPV_PLAN_READY → PLAN_ACCEPTANCE

- `NORMAL` 下 Brain 接纳 SPV reply 后授权 bounded planning Evidence publish（单一 owner `.agents/contracts/framework/runtime.md#/entities/flow-evidence-owner`），经共享 Evidence publish 路径依次发布：
  1. PVR-only verification unit（`candidate_plan_ref` 必填、`accepted_plan_ref` 为 null，pre-accept PVR 只是 verification evidence）；
  2. acceptance unit（accepted Plan binding；同一 (stage, cycle) 内 `supersedes_plan_acceptance_ref` 链由 unit 的 `plan-acceptance-succession` 关系承载，唯一 tip = current；语义按 `mes.md` 与 `.agents/contracts/framework/planning.md#/entities/planning-acceptance-succession`）。
- MES 不再 materialize 这两类非 Execute 事实；unsafe shared MES writer incident 下禁止依赖该 writer 的 NORMAL acceptance；`MES_MAINTENANCE` 的 recovery candidate `PLAN_READY` 只是 maintenance/recovery evidence，closure 前不写 PVR/PA、不进入 NORMAL Execute。
- 完成后 Planning 完成 → 进入 Execute Flow。

## 3. Replan 与 continuation

- `resume`：不写新 generation，继续使用 current accepted generation。
- `restart`：Planning tuple 未变时于同一 generation 下重开受影响 Slice lane（Work identity 换新），上一 attempt facts 只作历史；未受影响成果按 `.agents/contracts/framework/execution.md#/entities/outcome-recording-and-reuse` carry_forward，不重做、不伪造新 attempt completion。
- `replan`：同一 cycle 追加 accepted Plan generation（fresh Planner + candidate boundary + fresh full initial SPV）。三者都不生成新 `delivery_cycle_id`、不 backfill / 改写历史 facts（`.agents/contracts/framework/runtime.md#/entities/append-only-no-backfill`）。
- 路由：Execute/Worker/CV 遇到 `PLAN_GAP` 统一回退 Brain 路由 Planning Flow 进行 Replan；Execute downstream 不直接 claim Product→Technical `AUTHORITY_GAP`。

- `implementation repair`（Plan 不变，bounded repair）→ 不进入 replan，不产生新 generation（整改方案 Case A）。
- Replan 后的成果判定只消费 Runtime 解析的 per-Task effective outcome：carry_forward Task 不重派；invalidated Task 进入新 execution lifecycle，但基于 current code reality 继续修改；Brain 不管理 generation number、不枚举全部历史 Result、不做 newest-wins 选择。全局 current effective outcome 定义唯一属于 `.agents/contracts/framework/execution.md#/entities/effective-outcome-currentness`；本 Flow 只消费其 consequence，不复制 currentness 算法。

## 4. Context pointers（本 Flow 内事件所需的唯一 owner）

| WHEN | READ |
|---|---|
| `PLANNING_ENTRY` | 本文件 §2.1；`agent-lifecycle.md`（dispatch）；`mes.md`（initialization / presence observation） |
| `CANDIDATE_PLAN_READY` | 本文件 §2.2；`commit-boundary.md`（candidate Git boundary）；`agent-lifecycle.md`（SPV review-loop） |
| SPV `FINDINGS` / `BLOCKED` | 本文件 §2.3；`agent-lifecycle.md`；仅当 Finding 跨 binding boundary 或同一 failure family 再现时另读 `finding-convergence.md` |
| `SPV_PLAN_READY` / Plan acceptance | 本文件 §2.4；`mes.md`（PVR / PA materialization） |
| Replan / continuation 决策 | 本文件 §3；`agent-lifecycle.md`；`mes.md` |

Planner 的 Planning HOW 唯一 owner 是 `.agents/skills/planner/SKILL.md`；本 Contract 不复制 MAP / TRACE / COMPOSE / DECOMPOSE 等 Planner method，也不通过加载 Planner Role Skill 获得这些 method。

## 5. 硬边界

- 本 Contract 只拥有 Planning Flow orchestration（event → transition → dispatch / authorization）；不承担 Planner 分解职责，不复制 Planning method。
- 不修改 Authority / MES / Git 业务语义；MES operational transaction layer 是 Execute-family NORMAL durable fact 的唯一写入者，四 family 正式结果由 Evidence publish 承载（flow-evidence-owner）。
- 不调用旧 Runtime CLI、不写 Receipt/Manifest/Gate；planning 相关机械事务（Git boundary、Evidence publish）由对应 Contract 拥有。
