# MES Execution Facts Contract

`PROJECT_READY` 是绑定自身 planned Stage set 与 delivery/planning basis 的 durable delivery history；它关闭当前 cycle，但不把仓库置于永久终态。后续 cycle 的 facts 可以共存，current workflow state 由 Brain 按新 Routing Boundary 与当前 facts 判断。
MES（内部执行管理层）是 ProofLoop 唯一 operational execution state / record / traceability 事实源。**跨 owner 的阶段转换机械协调不在 MES 面**：它由 `wol cleanup` / `wol stage-rotation` 两个显式操作承担（机器语义 owner：`tech-spec/contracts.md#/entities/wol-coordination-contract` 与 `.agents/contracts/brain/automation/runtime.md#/entities/public-mechanical-cli`）；MES 只承接这两个操作转发到既有 owner 闭集后产生的事实。MES operational transaction layer 是 Execute family（Work/Task/Result）唯一 normal durable state mutator：它读取 current root-bound state、校验 semantic event、materialize facts/relations、保留无关历史、闭合 binding/relation、幂等并 atomic persist；`MesSnapshotStore` 只是内部 persistence primitive。Planning / Stage Review / HUMAN_REQUIRED / terminal 四 family 的正式结果不写 MES，由 Evidence publish 承载（目标语义；现行合法治理路径按 E2E-49 两分判据保留治理路径：未声明 `evidence_binding` 的 NORMAL 非 Execute 写入仍成功持久，分界见 `tech-spec/contracts.md` §2.6「现行 / 目标分界」；见下文「非 Execute 正式结果的 Evidence sink」）。MES 不做 Product/Technical reasoning，不复制 canonical Authority 或 Role Skill 正文，不生成 next action，不代替 Brain route/dispatch，也不充当新的 Gate / Receipt 系统。Project Stage Map（`delivery/project-stage-map.md`）是 Git-tracked execution-owned planning artifact，由 Planner 拥有；MES 只持有 Execute-family operational facts，不维护 Stage graph，不生成 next action 或 Stage selection 决策。Brain/Host 是 semantic event initiator / authorization owner，不组装完整 snapshot；Skill 决定方法；canonical sources / Result / Finding / Git 决定什么是真的。

- MES writer / snapshot integrity incident 时，Brain 先读取 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「故障影响」判定操作范围。被冻结 store 的 NORMAL operational writes 保持禁止，按本文件 `mes-maintenance-recovery-boundary` 闭合维护 / controlled recovery；public `status` 的 `EXECUTE` projection 仅 observation，不授权 dispatch。
## MES 事实类别

```text
Project
Stage
Slice
Task
Work（Agent dispatch / work identity）
Result（structured execution record）
Finding（quality / exception）
Plan binding（candidate → planning verification；accepted Plan → Work）
FINDING_DISPOSITION（Brain-owned arbitration）
Git candidate / integration ref
`Git candidate / integration ref` 在 NORMAL 可作为 MES operational fact；`MES_MAINTENANCE` 下同类 commit/ref 只保留为 Git + Git-tracked Plan evidence，不写入 MES。
Review outcome / terminal relation（Evidence 承载；复用既有 owners，非独立 MES fact kind；见下文「非 Execute 正式结果的 Evidence sink」）
Exception / recovery
recovery_baseline（仅经 maintenance/recovery seam 授权、由 MES transaction layer materialized 的 disaster re-baseline incident / epoch）
（注：`PLANNING_VERIFICATION_RESULT` / `PLAN_ACCEPTANCE` / Review accepted outcome / `HUMAN_REQUIRED` resolution / `PROJECT_READY` 的正式结果由 Evidence publish 承载，不写入 MES——目标语义；现行合法治理路径按 E2E-49 两分判据保留治理路径：未声明 `evidence_binding` 的 NORMAL 非 Execute 写入仍成功持久，分界见 `tech-spec/contracts.md` §2.6「现行 / 目标分界」——见下文「非 Execute 正式结果的 Evidence sink」。）
```

`PROJECT_READY` 的 terminal relation 是 fact-kind-specific（每个 terminal 绑定自己的 planned Stage set 与 delivery/planning basis，只对该集合验证其接纳证据（Stage Review PASS 受控 Evidence；历史 support 仅用于重建既有 terminal）；历史 terminal 不因后续 cycle 失效；新 terminal 可在新 basis 上独立产生）——完整机器语义唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/current-terminal-currentness-oracle` + `#/entities/current-terminal-public-status`，本文件只保留 Brain 观察侧约束。
`delivery_cycle_id` 是同一交付代次的内部 durable identity（不是产品概念，不对用户暴露）：Brain 在 NORMAL Propose 完成时生成，candidate/accepted Plan binding 及其 downstream facts 精确复用；相同 planned set 的不同代次不得由 status 合并。**它不参与项目完成判定**：`PROJECT_READY` 只由「planned Stages 全部具备正式接纳证据 + 项目范围内无未闭合用户决策」判定。scope-role 与 Review result binding 的 normative semantics 由 `.agents/contracts/brain/automation/planning-owner.md#/entities/delivery-generation-semantics` 与 `.agents/contracts/brain/automation/runtime.md#/entities/review-result-contract` 持有，本 Contract 只约束 Evidence publish 承载与 status 观察。
新 NORMAL PVR/PA Evidence units 必须携带 stage-only `scope.stage_id`；plan-bound facts 的 cycle ID 位于 `plan_binding`，`project_ready` 的 cycle ID 位于顶层 payload（terminal 仍拒绝 `scope`/`plan_binding`）。cycle/scope 位置与唯一 in-flight Stage 判定的 machine rules 唯一属于 `.agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-succession` + `#/entities/current-terminal-currentness-oracle`；本文件只保留 Evidence publish 承载侧约束。
Recovery / maintenance 的机器语义（`MES_RECOVERY_REQUIRED` blocker、`recovery_baseline` closed shape 与 frozen SHA/count、`preimage_status = UNRECOVERABLE`、recovery epoch ≠ delivery cycle、atomic controlled recovery transaction、resume–replan–restart 机械区分与 no-write 条件）唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/append-only-no-backfill` + `#/entities/mes-maintenance-recovery-boundary` + `#/entities/mes-integrity-recovery-branch`；本文件不再保存第二份 operational 正文。本 Flow 的 local consequence：MES recovery/integrity blocker 出现时 Brain 先保全 root-bound forensic/audit artifacts 并做只读 relational audit（缺失 fact 不伪造），保持 quarantine / no-write / no-retry；进入 controlled recovery 前必须经 maintenance/recovery implementation、exact regressions、independent CV/Review 与 fresh exact-bound candidate/SPV；恢复后 Brain 按影响选择 `resume` / `replan` / `restart`（planning tuple 变化时先 `replan`，Planning tuple 未变时 `restart` 换 fresh Work identity 重开 lane，`resume` 沿用 current generation 不写 planning fact），三者都不产生新 cycle ID、不改写或回填历史 facts，歧义 fail closed。

## 写入原则
成果有效性、故障影响、恢复依据与记录缺口先读取 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`；Task 接纳 / dependency satisfaction 读取 `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier`。MES 写入侧只保存负责角色已作出的接纳结论与依据，不二次判断业务要求；fact binding、relation、幂等与 atomic persist 按下列 transaction boundary 校验。

任何 MES durable fact 至少能回答：

```text
what happened?
to which scope?
under which fact-kind-appropriate candidate/accepted Plan / work identity?
against which Git basis when relevant?
what durable Result/Finding ref supports it?
```

写入只接受：Brain 授权的 semantic event、结构化 Result/Finding、Review verdict、Git 事实（HEAD/branch/worktree/diff）；所有正常 durable materialization 通过唯一 MES operational transaction layer。Agent narrative、Link `sent`/`idle`/`done`、pane/session 状态、checkbox 或 progress 文本不写入 MES。

Plan binding 经 accepted / candidate Plan 的 `project_stage_map_ref` + `git_basis.head` 间接闭合 current Stage Map entry；Map basis 可从 ref + candidate Git basis 重建，默认不新增独立 Map digest 或 MES fact kind。

### MES operational transaction boundary（Framework owner）

NORMAL durable mutation 的唯一 machine owner 是 `.agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary`（唯一 mutator、`submitted ∪ retained` 计算、preserve unrelated facts、atomic no-write、不自动 retry 的机械规则全部由 owner 持有）。本 Flow 的 local consequence：Brain 授权 Execute-family（Work/Task/Result）semantic event 时经共享适配器 `proofloop mes materialize`（`node packages/runtime/dist/cli/proofloop.js mes materialize --json <event>` 或 `--request <root-relative-json>`）调用该 owner，只提交有界 event 与必要 binding，不组装完整 snapshot；失败语义（unknown kind / unknown field / root mismatch / path escape → no-write）由 owner 判定，本 Flow 不实现。Planning / Stage Review / HUMAN_REQUIRED / terminal 四 family 的正式结果**不写 MES**（目标语义；现行合法治理路径按 E2E-49 两分判据保留治理路径：未声明 `evidence_binding` 的 NORMAL 非 Execute 写入仍成功持久，分界见 `tech-spec/contracts.md` §2.6「现行 / 目标分界」）：按下文「非 Execute 正式结果的 Evidence sink」经 Evidence publish 承载。
### Binding-critical identity（Framework owner）

binding-critical identity（`verification_result_ref`、`delivery_cycle_id`、accepted Plan generation、Work/Task/Result relation、terminal predecessor/currentness）的解析与 atomic fail-closed 语义唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/mes-binding-critical-identity`。本 Flow 的 local consequence：Brain 提交 binding 时只使用 exact canonical relation（typo、旧/近似 ref、跨 cycle、缺失或歧义 relation 均 atomic no-write）；解析算法（不使用 insertion order / filename / timestamp / Git recency / status projection / newest-wins / 第二 pointer/store）由 owner 持有，本文件不复制。
### Invalid immutable history（Framework owner）

relation-invalid facts 的保留、restart-stable classification 与 non-authorizing 语义唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/mes-invalid-history-oracle`：schema-readable、durable、immutable、readable、auditable 但 relation-invalid 的 facts 必须保留，不支持 Task/Slice completion、Integration/CLEANED、`STAGE_ACCEPTED`、`PROJECT_READY` 或 continuation；不得 delete、rewrite、silent-correct、backfill。
<!-- proofloop:entity id="mes-effective-outcome-derived-projection" kind="seam" -->
### Effective outcome 是 derived read-side projection
- MES history 保持 append-only；"保留旧成果 provenance"不等于"所有旧 Result 永久并列作为 current candidates"——superseded 历史 Result 只作 history/provenance，不参与普通 current decision。
- current effective outcome 是 read-side derived relation，由 Runtime 唯一 owner（`packages/runtime/src/execute/effective-outcome.ts`）从 Plan succession + Work lineage + reliable Result binding 解析；不新增 durable current pointer / `current_result_ref` / 第二状态机。
- 新写入仍只允许 current authorized execution identity；currentness 定义唯一属于 `.agents/contracts/brain/automation/execution.md#/entities/effective-outcome-currentness`，本文件不复制算法。

### Maintenance/recovery implementation boundary（Framework owner）

维护实现边界与 controlled recovery 语义唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/mes-maintenance-recovery-boundary` + `.agents/contracts/brain/automation/runtime.md#/entities/mes-integrity-recovery-branch`。本 Flow 的 local consequence：writer / snapshot integrity incident 先按 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「故障影响」判定；进入维护实现时不得使用 unsafe NORMAL writer、不写 NORMAL PVR/PA/recovery baseline、不造 fake facts、不建第二 MES/shadow store/controller；exit 需 isolated regressions、independent CV/Review、fresh exact-bound recovery candidate/SPV、one controlled recovery transaction、immediate re-quarantine、rehydrate/relational audit/restart，失败保持 quarantine/no-write/no-retry。

### Planning / finding durable facts（Framework owner）

NORMAL planning verification / acceptance 的 durable shape、append-only generation chain 与唯一 current tip 唯一属于 `.agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-succession`；Brain-owned finding disposition 与 classification set semantics 唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/finding-disposition-contract`；`HUMAN_REQUIRED` operational pause（origin / currentness / resolution / locality）唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/human-required-condition`。本文件不再保存第二份 YAML / chain algorithm / counter predicates 正文。本 Flow 的 local consequence：

- **Planning verification / acceptance**：Brain 接纳 NORMAL SPV `PLAN_READY` 后经唯一 `flow-evidence-owner` 单次发布 PVR 与 PA 的共同 unit；世代关系见 `planning-acceptance-succession`。MES 不保存这两类事实的副本，历史 facts 与 Evidence 按原身份只读；世代 predecessor 字段 `supersedes_plan_acceptance_ref` 的取值与链校验仍唯一属于 `planning-acceptance-succession`。candidate revision / `FINDINGS` / `BLOCKED` 不得提前写 acceptance；`PLAN_ACCEPTANCE` 之后 downstream Work/Result 才绑定 accepted Plan。候选 Plan 的 `project_stage_map_ref` 与同一 candidate `git_basis.head` 构成被验证 current Stage Map entry 的重建 basis（重建失败 → typed blocker / `PLAN_GAP`），Plan 或 Map 修订后默认由同一 SPV 在新 tuple 上做 bounded recheck，仅 reset 三条（`.agents/contracts/brain/automation/planning.md` §2.3）才要求 fresh full initial SPV。
- **Finding disposition**：Verifier 的 `claimed_route_code` 不是 MES route authority；Brain 重读 Authority、Plan、scope 与 code reality 后授权 disposition semantic event，transaction layer materialize `FINDING_DISPOSITION`。`VERIFIER_OVERREACH` 只能由 Brain disposition 产生（`accepted_route_code` 为空，不自动触发 repair/Replan/HUMAN_REQUIRED）；retired `PRE_MES_BOOTSTRAP` 不是合法 disposition path（不写 durable facts、不创建 decision log / 第二 result store）；丢失后从 Git、Authority、Plan 与现有 Finding/evidence 重新分类。。**非阻断 finding 的承接**：存在 durable Finding 时，承接绑定（`obligation` + 可解析的具体 Stage / Plan 义务 + `owner` + 承接 `stage`，或 `not_carried` + 理由与依据）必须在**同一次 disposition 事务**写出，随事实立即生效、先于 Stage Review 可读；绑定缺失或目标不可解析不得判为已 disposition。没有 Finding 身份的观察（Review `PASS` 自报告）**不写 MES**，随 `review-report.json` 制品；`result_ref` 不得冒充 `finding_ref`。
### HUMAN_REQUIRED locality

`HUMAN_REQUIRED` 是 Brain 接纳真实用户决策缺口后的 operational pause（不是 route code、不是 resume target、不是全局阻塞）：origin / currentness / resolution / locality 的完整机器语义唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/human-required-condition`，本文件不复制其 predicate。本 Flow 的 local consequence：affected work 暂停并递增 `human_required`，只有真实 dependency descendants 设置 `blocked_by`，独立 Slice/Task 继续 runnable；counter 只作为 status sparse projection；只有当前 frontier 确实需要 Product/Authority 输入时才形成 PM decision request。人类输入必须先由 canonical owner 吸收，再按 Authority/Plan/goal/proof boundary impact 选择 Replan（Plan 改变时 fresh SPV）或纯 operational resume；不能直接清 counter 复用旧 Plan。User presence / ephemeral transport state 不是 continuation prerequisite，只有 Brain-confirmed real `USER_DECISION_REQUIRED` 创建此 pause。
## status 一级/二级视图（Framework owner）

status 的 L1 sparse projection、anomaly counters 的 durable opening/closing predicates、L2 detail、`semantic_owner`/`waiting_for` projection 与 current-cycle/phase selection 唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/status-projection-contract`；current `PROJECT_READY` public observation 唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/current-terminal-public-status` + `#/entities/current-terminal-currentness-oracle`。本文件不再保存第二份 status 算法 / counter predicates 正文。本 Flow 的 local consequence：

### current PROJECT_READY public observation

current `PROJECT_READY` public observation（human/JSON/detail 三投影、复用 current-cycle terminal relation、不新增 cache/second store/controller/Gate/phase）唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/current-terminal-public-status` + `#/entities/current-terminal-currentness-oracle`；本文件不复制 terminal 算法。本 Flow 的 local consequence：当前 cycle 存在一个合法 matching `PROJECT_READY` 时，public 只读 status 表面必须暴露 current ready truth；历史-only terminal、current terminal、pre-terminal `STAGE_ACCEPTED`、duplicate/conflicting/cross-cycle terminal 保持可区分，ambiguous currentness fail closed；精确 public JSON/detail shape 由 Runtime/Plan seam 持有，不由 status reasoning 决定。

Brain / Agent 默认只看到：

```text
scope
phase
non-zero anomaly counters
```

正常示例：

```text
S03 / EXECUTE
```

存在偏离时才追加非零计数：

```text
S03 / EXECUTE
replan=1
blocked=1
```

- status 是 MES 对 Brain / Agent / PM 的最小默认暴露面，只反映已发生的 operational 事实，不复制 Project Stage Map 的 entry criteria 作为 mutable readiness cache，不输出“建议下一步”，也不生成 Stage graph 或 next-stage 决策。phase/scope 只描述 current operational cycle；历史 terminal 不生成 route/next action，只有新用户工作或实质变更才触发 Propose。
- `required_skill` 已从 status surface 退役：不再出现在 status 输出、不引导 Brain 加载 Skill；旧 seed / 旧 status tuple 仍含该字段时只作历史 observation。
- 一级稀疏异常计数（`0` 不显示，`>0` 才显示）的 closed set 与各 counter 的 durable opening/closing predicates 唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/status-projection-contract`；Brain 观察侧只消费非零计数，不实现 counter 算法。一级只显示数量；具体对象/原因通过二级 detail 查看。
- 二级按需下钻 Stage / Slice / Task / Work 明细（current work、owner、waiting verifier、blocked_by、replan/repair/recovery、latest Result/Finding ref、candidate/integration Git ref、cleanup pending）字段集合同样由 `status-projection-contract` 持有；本文件只列观察侧字段名。示例：

```text
S03-A  INTEGRATED
S03-B  REPLAN
S03-C  WORKER_DONE / WAITING_CV
S03-D  BLOCKED_BY S03-C
```

- MES 不输出“建议下一步”。Verifier 不需要默认读取全量 MES；其 target、Authority/Plan/Git basis 由 dispatch packet 提供。若读取 status，也只读取最小 phase/skill reminder；MES 状态本身不能成为 PASS/FINDING 证据。status 不缓存 Stage Map 的 entry criteria 或 mutable readiness；Stage operational 状态（如 `STAGE_ACCEPTED`）由 MES durable facts 表达。

## 写入边界

- Brain/Host 是唯一 semantic event initiator / authorization owner；MES operational transaction layer 是唯一 normal durable write owner；Agent 通过结构化 Result/Finding 返回输入，不直接写 MES。
- MES 记录 operational 事实，不决定业务动作；route、dispatch、recovery 由 Brain 决定。
- Project Stage Map（`delivery/project-stage-map.md`）是 Git-tracked execution-owned planning artifact，由 Planner 拥有，不是 MES fact 或 status；MES 只持有 Stage operational facts，不维护 Stage graph，不增加 Stage selection 或 next action 逻辑。
- Brain 可联合 current Project Stage Map ref + MES facts 做 route 决策，但 route reasoning 与 next-stage selection 不写入 MES。
- accepted Plan 与 planning verification fact 经 Plan 的 `project_stage_map_ref` + Git basis 间接闭合 Map basis；recovery 与 verification 可据此重建 Map basis，不新增独立 Map fact kind。
- MES 不复制 Authority 正文或 Skill 步骤；这些仍从 canonical path 读取。
- normal semantic event 的 preserve-unrelated-facts / retention 计算 / atomic no-write / 不自动 retry 机械规则唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary`（见上）；本 Flow 的 local consequence 是 Brain 不提交、计算或覆盖完整 snapshot/retention set。
- `verification_result_ref`、`delivery_cycle_id`、accepted Plan 与 Work/Task/Result/terminal predecessor 等 canonical identity 的解析规则唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/mes-binding-critical-identity`（见上）；本 Flow 只约束 Brain 提交 exact binding，不复制解析算法。
- Recovery/maintenance 写入前，正常 continuation 的事实重建读 `agent-lifecycle.md` §7 及 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「恢复依据」；writer integrity maintenance 的 entry / exit 读本文件 `mes-maintenance-recovery-boundary`。不使用 public status route、stale recovery candidate 或 hidden session 作为写入依据；controlled recovery 仍须 fresh exact-bound candidate/SPV。

## MES initialization（Framework owner）

MES initialization 的机器语义（init.json 最小 closed metadata / seed 兼容 / 幂等 / corrupt fail-closed / `initialized = true` / 不产生 operational facts / 不 backfill）唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/mes-initialization-contract`；本文件不再保存第二份 operational 正文。本 Flow 的 local consequence：Planning dispatch 前 Brain 要求 MES initialized；初始化是独立基础设施动作，不产生 operational facts、不 backfill 项目历史。

## Authority path presence observation（Framework owner）

Authority path presence observation 的机器语义（canonical path closed set / present–missing–unreadable / symlink fail-closed / 不读取正文语义）唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/mes-initialization-contract`（presence observation）；本文件不再保存第二份机械正文。本 Flow 的 local consequence：Brain 需要 Authority presence observation 时调用该 owner 并只消费 observation，不把 presence 当 `PROPOSE_READY`，也不据此自行判断 Authority 正文；MES 只把观察结果交给 Brain，不决定 Propose 内补文档顺序、不 route Skill、不输出 `PROPOSE_READY` 或 route 建议。

## Normal operational lifecycle

初始化完成后，Execute family（Work/Task/Result）的正常 durable facts 继续经现有 MES operational transaction layer 写入（见上文“MES 事实类别”与“写入原则”）；Planning / Stage Review / HUMAN_REQUIRED / terminal 四 family 的正式结果经 Evidence publish 承载（目标语义；现行合法治理路径按 E2E-49 两分判据保留治理路径：未声明 `evidence_binding` 的 NORMAL 非 Execute 写入仍成功持久，分界见 `tech-spec/contracts.md` §2.6「现行 / 目标分界」；见下文「非 Execute 正式结果的 Evidence sink」），MES 在 evidence-bound 写路径下只持久化 Execute family。MES initialization 与 Authority presence observation 不改变正常 operational lifecycle。
- 本 Contract 描述 MES 语义，不代表 MES 已实现；实现状态以 Runtime 与 Git 事实为准。
## 终态

当前 planned Stage 集合由 Brain 读取 active Project Stage Map（`delivery/project-stage-map.md`）确定，并与正式接纳的 Stage facts（Evidence 承载，见下文「非 Execute 正式结果的 Evidence sink」）进行核对；MES 本身不生成 Stage graph，也不维护计划集合。
当 Brain 核对确认该 cycle 的所有 planned Stages 均达到正式接纳时，Brain 发起绑定该 cycle planned set / delivery/planning basis 的 project-ready Evidence publish（单一 owner `.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner`），terminal 由 Evidence unit 承载并提醒 PM：Project ready；MES 不写 terminal fact。terminal 的 `delivery_cycle_id` 携带、legacy anchor 兼容与 current terminal 选择的 machine rule 唯一属于 `.agents/contracts/brain/automation/runtime.md#/entities/current-terminal-currentness-oracle` + `#/entities/current-terminal-public-status`；本文件不再保存第二份选择算法。
历史 `PROJECT_READY` 是 durable delivery history：后续 cycle 的 Stage 或 terminal 不覆盖、不否定其自身 relation；current workflow state 由 Brain 按新用户工作 Routing Boundary 与当前 facts 判断。
不 dispatch Project Reviewer，不设置 Human Required；PM 未验收不会把当前 cycle 标记 BLOCKED。

## 非 Execute 正式结果的 Evidence sink（Framework owner）

Planning / Stage Review / Project terminal / HUMAN_REQUIRED 的正式结果只经受控 Git Evidence owner 发布持久化（唯一 owner：`.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner`）：不先写 MES PVR/PA/Review/terminal 再搬运，不把 Evidence 派生关系写入 MES 或任何新制品。MES 快照保持 execute-only：不保存这些 family 的**正式结果**——PVR/PA、result、stage、project_ready 或 HR resolution 拷贝一律禁止（ADR-059 收窄措辞：禁令对象是四个非 Execute family 的正式结果，不含 cycle 级记账锚）。**唯一记账例外（ADR-059）**：`cycle_anchor` durable fact kind（`tech-spec/contracts.md` §2.6「零新增」例外二）——无 scope、仅携 cycle 身份的最小锚，由首个 planning Evidence publish 的受控事务 Runtime 派生物化，供 open-cycle 守卫 / cleanup / terminal 参与判定在 Stage 换代后仍能解析未闭合 cycle；它不是任何 family 正式结果的拷贝或替代，与 `recovery_baseline`（基础设施记账）同类，不进入公开 status 输出、不是 Execute carrier。事件判别按 event family（`planning.acceptance` / `execute.stage_review` / `project.ready` / `human_required.resolve`），不按 `result` / `finding` fact kind 一刀切——合法 CV / Task / Finding 写入不受影响；Execute 家族的写入、初始化、seed、事务与锁语义全部保留。

**`execute.stage_review` 的 MES 出口判据（按 outcome + 输出事实，唯一 owner 为上游）**：该 family **不适用 event 级全拒**。`PASS` ⇒ 该 family 不写 MES。non-`PASS` ⇒ `result` / `stage` 仍不写 MES，该 Review 的 operational Finding 允许持久化（当前执行、bounded repair 与 `HUMAN_REQUIRED` origin 需要它在不依赖 Evidence 在线可读的前提下持久可解析）；进入条件是同一写入声明了指向该 Review 的 exact Evidence unit，该 unit 同时承载同一 **Review identity** 的 result 与 finding 两侧——注意这是两个不同的 `fact_id`（`mes:fact:result:<stageId>:<reviewIdentity>` / `mes:fact:finding:<stageId>:<reviewIdentity>`），不共享 `fact_id`。其余情况（缺 binding、unit 无同 Review identity 配对、outcome 无法判定）⇒ `binding-mismatch` typed no-write。MES 持有的是该身份的 **operational 载体**（`verifier_verdict` / `claimed_route_code` / `work_id` 等非身份字段），身份与 verdict 的最终权威仍是 Review Evidence；`verifier_verdict` / `claimed_route_code` 的取值必须来自 Brain 已核实并授权的结构化 Reviewer 结果，现有 Review unit 不承载这些字段。**reviewed snapshot 不是 MES Finding 字段**：它属于 Reviewer→Brain 结构化结果中用于判定「本次 Review 对象」的字段，Brain 据此核对授权，但不进入 MES、不参与双载体折叠与冲突判定，也不为它新增 schema 字段。**跨源占用的豁免唯一属于上游 owner**：non-`PASS` 写入声明已发布 exact unit 后，该 unit 重建出的 result/finding 身份会被共享占用谓词扫到并与待写 operational finding 同身份命中，该命中不构成 typed conflict（同一 Review 身份的双载体只有一个持久化 owner）；豁免条件、范围与「不放宽 `PO-S29-A-06` 判别力」的边界见 `.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner` 的 ④，本文件不保存第二份。两载体的同源校验（含 `finding_evidence_refs` 有序序列逐项相等）、合并与冲突拒绝规则同属 `.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner` 的 evidence_binding ③/④，本文件不保存第二份。其余三个 family 维持 event 级 typed 拒绝（`binding-mismatch`，bound 与 unbound 一律）。
