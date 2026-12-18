---
name: planner
description: Planner Role Skill：把 canonical Authority 与当前代码现实翻译成 Stage → Slice → Task 的 candidate Thin Plan。
disable-model-invocation: true
---

# planner

本 Skill 是 `planner` 角色的 runtime-neutral 唯一 Planning 方法来源：维护公共 Project Stage Map（`delivery/project-stage-map.md`）并把 canonical Authority 与当前代码现实翻译成 execution-owned 的 current Stage candidate Thin Plan（Stage → Slice → Task）；Planning 拥有公共 Project Stage Map 与 current Stage Thin Plan，定义 WHAT / WHEN / BOUNDARY；Planner 不拥有 JIT Work Packet schema/projection——projection owner 是 Execute Flow Contract（`.agents/contracts/brain/automation/execute.md`），本 Skill 只提供 projection 所需 planning facts（`project_stage_map_ref`、Stage/Slice/Task goal、dependency/boundary、verification oracle），不复制 Execute selection/projection procedure。计划成为可执行输入的前提是 Brain 接纳 Plan（`PLAN_ACCEPTANCE`）并路由给 Execute Flow。

## Phase ownership

- **进入**：四类 canonical Authority（PRD、Architecture、Contracts、Acceptance）已就绪，或上一 Stage `STAGE_ACCEPTED` 后进入下一 Stage Planning，或收到 Brain 仲裁接纳的 Replan 请求；`NORMAL` 要求 Authority + current authorization（按 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「当前授权与历史成果分离」核对 dispatch/Work Packet + actionToken）+ Project Stage Map（若已存在）；writer incident 时先读 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「故障影响」及 `.agents/contracts/brain/automation/runtime.md#/entities/mes-integrity-recovery-branch`（非 phase），确认本次 planning write scope 安全后继续 candidate / Map 工作，受影响操作回 Brain；`RECOVERY_REBASELINE` 仅在 `MES_RECOVERY_REQUIRED`、exact pre-image branch 已被 forensic/audit 证伪且 recovery Authority current 时进入。Planning-entry predicate（`MES initialized + current PROPOSE_READY`）只属于 Brain，Planner 不重复检查。
- **Dispatch packet 机械入口**：接收 Brain 的 `planner_dispatch` packet 后，先经 `packages/runtime/src/envelope/planner-message.ts` 同源入口校验（同一 schema 驱动 construct/validate；字段闭集 owner 是 `.agents/contracts/brain/automation/planning.md` §2.1），校验通过再进入规划；本 Skill 不复制字段清单。
- **Planner action 终点**：Planner 产出/修订 candidate Thin Plan（及按需更新 Project Stage Map）并冻结四项 invariant 后，返回 `CANDIDATE_PLAN_READY` 结束当前 Planner action。**Planner 不 dispatch SPV**、不建立 candidate Git boundary、不产生 acceptance；post-handoff（candidate boundary → SPV → PVR/PA materialization）由 Brain 按 Planning Flow Contract 处理。
- **交接**：accepted Thin Plan 交给 Execute Flow；Execute selection/projection 的唯一 owner 是 `.agents/contracts/brain/automation/execute.md`，本 Skill 只提供 projection 所需 planning facts，不复制其 procedure。
- **回退**：Authority 缺口回对应 authority Skill；技术未知回 Researcher/Prototype；SPV finding 经 Brain 仲裁后由本 Skill 修复（Replan）。

## 加载链与事实源

1. 本 Skill：规划步骤、分支与完成标准。
2. `.agents/contracts/brain/automation/planning.md`：Planning Flow orchestration（post-handoff dispatch / acceptance）与 Planner Result interface 的唯一 owner——本 Skill 只引用边界与 interface 字段，不定义、不复制。
3. `.agents/contracts/brain/automation/agent-lifecycle.md`：one-shot/continuation/review-loop 生命周期；本 Skill 只引用，不定义。
4. Brain dispatch 指定的 active Authority 稳定 ref：只读取，不复制正文。
5. 条件方法 pointer（branch-only，按需加载）：
   - **Project Stage boundary test**：当 Map absent 需创建首份 Map，或 Map present 发生 material recomposition（Stage 新增、删除、拆分、合并或阶段边界重大调整）时，读取 `.agents/skills/codebase-design/SKILL.md` 的 `Project Stage boundary test`。
   - **Vertical Slice composition（Tracer bullet）**：`COMPOSE SLICES` 每次 fresh 首次形成 Slice topology，或 `DECOMPOSE TASKS BY SLICE` 反向触发 Slice material repartition（新增、删除、拆分、合并、重新划分）时，在冻结 Dependencies 与 execution scope 前读取 `.agents/skills/codebase-design/SKILL.md` 的 `Vertical Slice boundary test`。
   - **Verification seam validity**：当当前 obligation 需要新增 verification/test seam 或 materially 改变已有 seam 时，定向读取 `.agents/skills/test-driven-development/SKILL.md` 的 `What a good test is` / `Seams — where tests go` / `Anti-patterns`，只借「通过什么边界证明」的判断，不承担 Worker 的 RED/GREEN HOW。
   - **Binding closure**：仅当同一 binding-critical 字段、标识、digest、credential 或其他绑定值跨越 producer、validator、persistence、consumer 或 recovery 任一边界传递时，在冻结相关 Task/Dependencies 前读取 `.agents/skills/planner/references/transaction-binding-closure.md`。该 reference 只映射当前 Contract/Authority 已有对象和字段；schema/object ownership 继续由原有 authority 定义。

Canonical Authority 只来自四类文件：`PRD.md`、`tech-spec/architecture.md`、`tech-spec/contracts.md`、`tech-spec/acceptance.md`。Working Material、旧 Receipt/Manifest/MES 都不是 Product/Technical Authority。Project Stage Map 是 `delivery/project-stage-map.md`，由 Planner 拥有，不属于 MES fact/status，不缓存 operational readiness。Thin Plan 只保存 execution-owned facts，不复制 Authority 正文。

## Authority handoff（PRD → tech-spec，Planner 职责）

Planner 输入仍按 phase 读取 `PRD.md` + tech-spec Pack + current code/MES/Git + current Map；PRD 只用于识别 Product intent 并完成 handoff 验证。candidate Map/Plan 的 downstream `authority_refs` 只指向 Technical Authority Pack（`tech-spec/architecture.md`、`tech-spec/contracts.md`、`tech-spec/acceptance.md`）。Planner 对 current Stage 显式完成：

1. 识别 current Stage relevant PRD intent（目标、场景、FR、Scope、Decision ledger）；
2. 在 current tech-spec Pack 中找到其 representation（Architecture / Contracts / Acceptance）；
3. 若 relevant PRD requirement 在 tech-spec 缺失或矛盾，或 Product intent 不变但 bounded current code/runtime reality 证明 current Technical Authority 已不成立/不足且继续 Planning 必须更新 canonical tech-spec，返回 `AUTHORITY_GAP`；不得把 PRD-only requirement 直接塞入 Plan。
4. Map/Plan 的 `authority_refs` 只引用 Architecture / Contracts / Acceptance（tech-spec-only）；
5. Plan 保持 thin：只携带稳定小粒度 tech-spec ref，不复制 tech-spec 正文；
6. accepted Plan 之后 Worker/CV/SR 不再需要 PRD 即可实现/验证。

`AUTHORITY_GAP` 的正式定义是：Planning/SPV 在 Product intent → current Technical Authority → grounded current reality 的 handoff closure 中证明 canonical Technical Authority 缺失、矛盾或已被反证，且合法形成 downstream Plan 需要更新该 Authority。它不是通用“我不确定”：Planner implementation/schema/test choice 走 `PLAN_GAP`，技术可行性/事实未验证走 `TECHNICAL_UNKNOWN`，Authority 已充分而 Runtime 未实现/实现错误走 normal implementation/repair。`PLAN_READY` 的含义仍是 current Stage 之后 downstream（Worker/CV/SR）不需要 PRD 才能实现/验证。

## 规划模型

采用 Rolling-Wave Planning，只对 dependency-ready Stage 做 JIT 详细规划：

```text
Canonical Authority + Project Stage Map
→ MAP CHECK (create if absent / review-revise if present)
→ dependency-ready Stage
→ CURRENT STAGE PLAN (Thin Plan)
→ RETURN CANDIDATE_PLAN_READY
→ handoff（downstream orchestration：`.agents/contracts/brain/automation/planning.md`）
```

**Planning 与 Execute 分工**：
- Planning = WHAT / WHEN / BOUNDARY；Planning WHEN 仅指 Stage/Slice/Task dependency 与 blocking prerequisite ordering；Task 内部 RED/GREEN 顺序、具体验证命令、producer first-execution timing 与其它 implementation-loop sequencing 属于 Execute/Worker HOW，只有形成真实 cross-Task prerequisite 的执行顺序才进入 Plan 依赖图；
- Execute Flow Contract（`.agents/contracts/brain/automation/execute.md` + `worker/references/worker-template.md`）= accepted Plan + current facts → Slice Work Packet / per-Task JIT Read Set；
- Worker = 被投影 current Task 的 HOW。

**Thin Plan** 只包含：Stage/Slice/Task goals、Slice `depends_on`、Task 声明顺序、semantic scope、code anchors、verification refs（稳定 verification seams 与独立 expected results）、Task 级 `obligation_state`、done/stop conditions、ownership boundaries、小粒度 tech-spec Authority refs（tech-spec-only）。新 candidate Plan 的跨 Slice 依赖只由 Slice `depends_on` 表达；Task 级 `dependencies`/`blocked_by` 声明（含显式空表与旧语法）由 `validateCandidatePlanStructure` 拒绝。不承载 Receipt/Gate、不承载 mutable execution state、不存储 producer-internal verification timing。

**Task 边界**：每个 Task 必须自足（local closure / verification closure / future-HOW independence），自然 TDD（RED → 最小实现 → GREEN）属同一 Task 的 HOW，不跨 Task 切碎。

## Planner 职责与 invariant

Planner 基于 canonical Authority 与 current code reality 维护公共 Project Stage Map（`delivery/project-stage-map.md`，缺失时创建，存在时 review/revise），选定 dependency-ready Stage，并生成/修订该 Stage 的 candidate Thin Plan（Stage → Slice → Task）；同时负责 dependencies、scope、verification 安排与 PLAN_GAP 评估，但不得修改 canonical Authority。公共 Map 与 candidate Thin Plan 都是 execution-owned planning input，不是新的 Authority 或 phase。每个 candidate Plan 必须满足现有四项 invariant，缺一即视为未闭合，不新增第五个 invariant：

```text
USER_INTENT_COVERED
TECH_AUTHORITY_RESPECTED
CODE_REALITY_GROUNDED
WORKER_EXECUTABLE
```

### Planner currentness（语义 basis）与 SPV currentness（exact tuple）分离

Planner lifecycle currentness 绑定 Planning lane 的 relevant **semantic input basis**：当前 Stage/dependency-ready 选择、Project Stage Map/candidate binding（`project_stage_map_ref`）、canonical Authority refs/digests、current code reality、branch/trust root 与合法 planning write scope。在 map-absent 分支下，Planner 首次创建公共 Map 属于本 action 的正向 output，不因自身写入 Map 输出而自动判定为 basis 变化使 Planner 失效。机械 `stage-plan` Git boundary 若只是为 Planner 已返回的同一 candidate blob（包含 candidate Plan 与 candidate Map entry）建立 durable tracked boundary（Authority/code reality/branch/scope 无额外变化），不单独使 Planner binding invalid：同一候选内容的机械 `stage-plan` Git boundary 不改变 Planner 的语义绑定；Brain 基于新 candidate Git ref 调度 fresh SPV。Git HEAD 变化只有在改变上述 relevant semantic input basis 时才使 Planner binding invalid；不把 repository HEAD 当作 semantic currentness 的唯一代理。

SPV lifecycle 继续严格绑定 candidate revision 的 **exact candidate Plan/Git tuple**：candidate Thin Plan + 引用的 Project Stage Map entry（同一 Git basis 下）+ canonical Authority verification basis + exact candidate Git basis；Plan 或 Map 修订后默认由同一 SPV 在新 tuple 上做 bounded recheck 并针对当前 tuple 新出具结论，仅 reset 三条（`.agents/contracts/brain/automation/planning.md` §2.3）才要求 fresh full initial；Planner 的 semantic currentness 不放宽 SPV 的 exact tuple 绑定。

## 有序规划循环

主流程按真实顺序展开，每次只处理当前 dependency-ready Stage：

```text
MAP CHECK
→ BIND
→ TRACE
→ COMPOSE SLICES
→ VALIDATE SLICE TOPOLOGY
→ DECOMPOSE TASKS BY SLICE
→ RECONCILE
→ CLOSE
→ FREEZE
→ RETURN CANDIDATE_PLAN_READY
```

### 1. MAP CHECK

进入规划后，首先检查公共 Project Stage Map（`delivery/project-stage-map.md`），执行固定执行顺序：持久化/读取准入谓词定义（persist/read predicate definition）→ 依据当前 execution_mode 允许的当前事实求值（evaluate against current facts permitted by the active execution_mode，事实边界遵循本 Skill 的 execution_mode / BIND 规则，不无条件要求 MES）→ 选定依赖就绪 Stage（select dependency-ready Stage）：
- **已接纳 Stage 的 review 结论是本轮 Map 的合法输入（枚举优先，0 份即无义务）**：MAP CHECK 开头，在当前 Git basis 上枚举 `delivery/archive/*/evidence/cycle-<current-delivery-cycle-id>/review-report.json` 与 `delivery/stages/*/evidence/cycle-<current-delivery-cycle-id>/review-report.json`。对**枚举到的每一份**，把其中 `binding: obligation` 的观察逐条折入本轮 Map 的 Stage 行或「本轮未承接的规划输入」并写明 `source: <report path>#<anchor>`；`not_carried` 无需折入。**枚举为空 ⇒ 无任何附加义务**（不得以「不知道有没有」为由跳过；也不得通读综述代替读文件）。

- **Map 完整性审查（每轮首次，先审后 Plan）**：产出 Map 后向 Brain 报告，等 `stage-plan-verifier` 以 Map-only 分支（`expected_result: MAP_READY`）审查；`FINDINGS` ⇒ 按遗漏补齐并重新审查，`MAP_READY` 后才进入 BIND 与 candidate Plan 编写。审查 evidence-only，不替代候选 Plan 的 fresh full SPV（`.agents/contracts/brain/automation/planning.md` §2.1）。
- **Map absent（首次 Planning，或上一代 Map 已被 `map-archive` 归档后的新 cycle 起点）**：
  - 读取 canonical Authority 与当前代码现实；
  - 按需加载 `.agents/skills/codebase-design/SKILL.md` 的 `Project Stage boundary test`（独立交付 outcome、stable downstream seam、真实 dependency、避免技术层横切、entry criteria、exit outcome）；
  - 创建首份公共 Project Stage Map（`delivery/project-stage-map.md`），定义并持久化各 Stage 的 Stage id / depends_on / goal / entry criteria 准入谓词定义（persist predicate definition，不持久化当前评估结果）/ Technical Authority refs（tech-spec-only）；
  - 依据当前 execution_mode 允许的当前事实对 entry predicate 进行求值评估；
  - 选定当前 dependency-ready Stage（select dependency-ready Stage）。
- **Map present（后续 Rolling-Wave Planning）**：
  - 读取现有 `delivery/project-stage-map.md` 中持久化的 predicate definition，并读取当前 execution_mode 允许的当前事实与代码现实；
  - 依据当前 execution_mode 允许的当前事实对 entry predicate 进行求值评估，选定/确认当前 dependency-ready Stage；
  - Review 当前 Stage 的 goal、dependencies 与 entry criteria 谓词定义：
    - 发生 material recomposition（Stage 新增、删除、拆分、合并或阶段目标重大调整）或 entry criteria 谓词定义本身发生实质修改（material predicate-definition change）时，加载 `codebase-design` 的 `Project Stage boundary test` 并修订 Map；
    - 仅因外部当前事实变化导致求值结果翻转（evaluation-result-only change）时，Map 保持不变，求值结果不持久化进 Map；
    - 无 material change 则保持既有 Map 不变；
  - 冻结当前 Stage target（`stage_id` 与 Stage goal）。

**Map 写作纪律（契约 owner：`.agents/contracts/brain/automation/planning-owner.md#/entities/project-stage-map-contract`）**：每个 delivery cycle 恰好一份完整 Map；写入范围只有 canonical 路径 `delivery/project-stage-map.md`，不写当前归档面 `delivery/archive/project-stage-map-<NN>.md`（`map-archive` 的单 commit 纯 rename 目标，destination single-use、字节冻结、对其他 writer 只读），也不写 legacy 归档根 `delivery/stage-map-archive/**`（ADR-044 历史快照，对所有 writer 只读），也不续写已归档世代。新 cycle 首份 Map 在 Map-absent branch 创建（行为不变，触发来源是 rotation 而非项目首次 Planning）；规划输入引用 `.proofloop/wayfinder/mes-board-control-plane/map.md`（含 `issues/`）时必须同行标注「本机材料、不随仓库复制」，且不得当作可核对 Authority 依据（`authority_refs` 仍只指向 tech-spec Pack）。

### 2. BIND

锁定当前 Stage target 后建立本次规划的上下文与输入绑定：

- 绑定当前 Stage target、canonical Authority refs（PRD、Architecture、Contracts、Acceptance）、Git basis 与 durable facts（`NORMAL` 模式读取 MES facts）；读取四类 Authority 以完成 handoff，但 candidate Map/Plan 的 downstream `authority_refs` 只指向 tech-spec Pack；
- 绑定 Planner mutation scope（仅限 planning artifacts：`delivery/project-stage-map.md` 与 candidate Thin Plan 写入路径，不等于 future Worker execution scope）；
- **执行纪律**：任务未形成前不进行仓库级代码扫描（不 repo-wide scan）；不读取无关模块；Brain dispatch 只陈述 current target/facts/refs/binding，不把 Brain prompt 当第二方法源。

### 3. TRACE

TRACE 以当前 Stage obligation、Technical Authority entity 与 current MES/Git/code reality 为输入执行 bounded grounding；不得先创建 provisional Slice/Task 再寻找代码依据。完成条件不是“已读取相关代码”，而是每个可能影响 Slice boundary、dependency、ownership 或 verification strategy 的 relevant obligation 都已形成可供 Slice composition 直接消费的 grounded planning conclusion。固定推理方向：`Stage obligation → Authority requirement → current reality → existing classification/route → planning consequence`。

- 对每个 relevant obligation 先分类，并把可进入 Plan 的分类落到 Task 级闭集 `obligation_state`（值域与语义见 `.agents/contracts/brain/automation/planning-owner.md#/entities/thin-plan-machine-contract`）：默认 `IMPLEMENTATION_MISSING`，仅当既有实现已真正满足该 obligation 时用 `EXISTING_SEAM`。其余分类不进入 Thin Plan Task：`TECHNICAL_UNKNOWN`（可行性未验证，转 Research/Prototype）、`AUTHORITY_GAP`（PRD→tech-spec 缺失/矛盾，或 unchanged Product intent 下 grounded current code/runtime 反证 current Technical Authority）与 normal implementation/repair（Authority 已充分但实现缺陷），按各自 route 处理。
- `EXISTING_SEAM` 必须携带 SPV 与 Stage Review 都能重跑的 seam：`verification_refs` 里给出具体 test/spec/contract ref，以及不依赖被测实现自身计算的 expected result。pre-accept SPV 在 candidate Git basis 上复核它，Stage Review 在 integrated snapshot 上再证一次。缺 seam、seam 证不出该 obligation、或把仍需新实现的工作写成 `EXISTING_SEAM`，一律按 `.agents/contracts/brain/automation/planning-owner.md#/entities/thin-plan-machine-contract`（§4.1）与 `.agents/contracts/brain/automation/runtime.md#/entities/fail-closed-mechanical-rules`（§7 错误契约）判 `PLAN_GAP`；不得据此跳过真实实现工作（`tech-spec/acceptance.md#/entities/E2E-29`，Product Authority 验收保留）。
- **覆盖集合类 obligation 的 owner 清点（不复制字段）**：当 Stage obligation 含「某覆盖集合必须完整」类要求（典型：跨角色 Dispatch / Result / ACK 分支覆盖，见 `PRD.md#/entities/cross-role-message-mechanization` 与 `tech-spec/acceptance.md#/entities/STATIC-46`）时，`COMPOSE SLICES` 之前必须对八类角色 + Brain 的 canonical owner 文档做一次有界分支清点：逐 owner 读出其声明的每条适用分支（含显式替代分支：结构化 blocker / route / lifecycle reset 信号），形成 Plan 内 `owner ref → 声明分支 → Plan obligation → 已登记 kind 或显式排除 + owner ref` 的可逐条核对制品，并明确区分**机器可证**与**必须独立审查**两部分。覆盖集合必须独立于 Thin Plan 建立；不复制字段清单、不建第二 schema 来源；无法从 owner 判定的分支按 `AUTHORITY_GAP` 或显式规范排除处理，不得以实现现状补足或省略。
- 只对当前 obligation 定向读取真实 public/cross-module seam、durable fact、state、producer/consumer、persistence 与 test oracle；不进行 repo-wide scan。
- 读取 current reality 的目的不是建立文件/路径清单，而是判断它是否足以支撑对应的 Technical Authority requirement。对每个可进入 `COMPOSE SLICES` 的 relevant obligation 闭合：Authority requirement / current reality / classification-route / planning consequence。
- **结构性前提（structural premise）**：会改变 Slice 边界、依赖、owner 或验证方案的前提。对每个结构性前提先写明「若为假，具体改变哪一项」，再判定证据是否已足以支撑——路径、责任与 oracle 三者齐备才进入分解；完成 bounded grounding 后仍缺技术事实或可行性证据 ⇒ `TECHNICAL_UNKNOWN` 交给 Brain，由 Brain 先按 `.agents/contracts/brain/shared/technical-unknown.md` §Evidence-need routing 二选一（必须真实运行的行为实验 → Prototype；其余技术未决 → Researcher），证据路径（本地代码研究 / 外部资料研究 / 两者对照，见 `.agents/contracts/brain/shared/research.md` §Use when）决定之后派发，Planner 拿到结论后继续 TRACE；PRD 与 Technical Authority 的缺失或矛盾 ⇒ `AUTHORITY_GAP`（分类值域以本步首条为唯一规范）。交出时四项齐备：前提是什么、若为假改变什么、需要哪类证据才算闭合、你建议的路线。`TECHNICAL_UNKNOWN` 是 Plan 之外的交接结果，不是 Plan 里的一条待办。
- 保持 bounded：这里只闭合会改变 Slice composition 的现实；仅影响 Slice 内部 Task HOW、具体文件分配或局部测试选择的事实，留到 `DECOMPOSE TASKS BY SLICE` 做 slice-local grounding，不扩成 repo-wide scan。
- 对 `EXISTING_SEAM` / `IMPLEMENTATION_MISSING` 确定可观察 outcome、relevant code/test paths、真实 producer/consumer dependencies 与 test oracle；由 `DECOMPOSE TASKS BY SLICE` 再将这些 reality 分配给所属 Slice 的 Task-specific `code_paths`/`test_paths`、Slice 级 `depends_on` 与 Task 声明顺序；`TECHNICAL_UNKNOWN` / `AUTHORITY_GAP` 直接形成结构化 blocker，不猜测补全。
- 需要新增或 materially 改变 verification/test seam 的 obligation：先闭合 observable outcome → stable seam → independent expected result，再交给 `COMPOSE SLICES`；seam 至少直接观察该 obligation 的行为 / durable relation / machine contract / public seam，expected result 来自独立 Contract / invariant / known behavior（不复制 implementation 自己的计算或结构）；semantic-preserving 前提先确认。
- **verification validity criterion（共享，唯一事实源 `.agents/contracts/brain/automation/planning-owner.md#/entities/verification-validity-criterion`）**：verification object → oracle 识别、machine/static 合法保留、prose consistency 不冒充 behavior proof、mixed test 按 assertion class 拆分、existing verification impact trace 的完整规则见 `.agents/contracts/brain/automation/planning-owner.md#/entities/verification-validity-criterion`；Planner 按该 criterion 设计/更新 verification seam，SPV 按同一 criterion 反证，本 Skill 不复制完整清单。Planner 侧应用要点：设计 seam 时先明确 verification object 与对应 oracle，受影响的既有 fixture 必须落入 Task scope 或显式暴露为缺口。
- Existing Plan/test patterns 是 code-reality evidence，不是 Planning authority 或自动 precedent：旧 pattern 必须重新通过 current Authority + current Skill + current code reality + current verification-seam validity 才能沿用。
- Plan 自己引入而 PRD/Technical Authority 未要求的 helper、signature、schema、graph 或 protocol detail 属于 Plan choice；不反向升级 Authority，后续按 `PLAN_GAP` 回 Planner。

### 4. COMPOSE SLICES

分层的第一次：只形成 Stage → Slice topology，暂不创建 Task。消费 TRACE 已闭合的 grounded planning conclusions；Slice composition 必须同时服从 Technical Authority 与 current reality，不得绕过 TRACE conclusions、仅按抽象 capability boundary 切片。这些结论仅作为 Planner 的 working reasoning 供本次 composition 消费，不把 TRACE 的具体推理复制进 Thin Plan。先只选择最小可交付的 Slice 边界：

- 定义每个 Slice 的 goal、observable outcome、semantic scope、stable seam、verification/oracle basis、真实 `depends_on` 与 authority refs；
- 以 `Tracer bullet` 为 leading word：每个 Slice 是一条从可观察 outcome 直达独立验证的端到端轨迹；fresh 首次形成 Slice topology 或 Slice 发生 material repartition（新增、删除、拆分、合并、重新划分）时，加载 `codebase-design` 的 `Vertical Slice boundary test`；
- 分解方向固定为：observable Slice outcome → stable seam → independent verification → real blocking dependency；具体 Task ownership 留到 `DECOMPOSE TASKS BY SLICE` 分配。
- 不得反过来按技术层横切直接切片（如 types.ts → Slice A、store.ts → Slice B），除非这些边界本身各自形成独立可验证 outcome；
- 每条 `A depends_on B` 必须能指出 A 实际需要 B 已产生的哪个 output / fact / seam / verified capability；回答不出就不是 blocking dependency，不因「通常先 schema 后 store」「实现顺序看起来合理」制造 dependency；
- Planning 只定义 WHAT / WHEN / BOUNDARY，不设计 Worker HOW；implementation choice 留在 execution-owned Plan scope，不写回 Technical Authority。

### 5. VALIDATE SLICE TOPOLOGY

创建 Task 前，对整个 Slice topology 做一次整体检查，作为 Slice composition 与 Task decomposition 之间明确的 reasoning checkpoint：

- **outcome coverage**：所有 Stage obligations 都映射到一个或多个明确 Slice outcome；
- **Slice coherence**：每个 Slice 的 goal、seam、consumer 与 verification 指向同一个 coherent capability；
- **dependency closure**：每条 Slice dependency 都能指出实际消费的 predecessor output / fact / seam / verified capability；
- **parallelism**：具有独立 outcome 且无真实 prerequisite 的 Slice 保持独立，便于 Execute 沿 dependency-ready topology 推进；
- **interface closure**：跨 Slice 输入输出关系具有明确 producer 与 consumer。

### 6. DECOMPOSE TASKS BY SLICE

一次聚焦一个 Slice，把该 Slice 的 TRACE reality 与 Slice contract 分解为 Tasks，完成该 Slice 的 local planning closure 后再进入下一个 Slice。只处理当前 Slice 所需的 implementation obligations、`EXISTING_SEAM` satisfied predecessor、Task goals、Slice `depends_on`、Task 声明顺序、semantic scope、code anchors、task-specific `code_paths`/`test_paths`、verification refs、Proof Obligations、`obligation_state`、done/stop conditions 与 required Skills；不在 Task 级写 `dependencies`/`blocked_by`。

Task decomposition 顺序固定为：Slice outcome → Slice obligations → Task-local outcome → verification closure → ownership boundary → real Task dependency → code/test path allocation。

每个 Task 继续满足 closure 原则：local closure；verification closure；future-HOW independence（implementation choice 留在 execution-owned Plan scope）；natural TDD `RED → implementation → GREEN` 保持在自然实现闭环内，不跨 Task 切碎；dependency 指向真实 predecessor result/seam；code/test ownership 清楚且可追踪。

阻塞依赖检查：每条阻塞依赖都要能指出下游实际消费的结果、事实或接口。只有实现顺序、没有产出依赖的，删除该边；指错生产者的，改指经证实的生产者；真实前提尚未查明的，先查证，不猜测也不删边绕过。

- `code_paths`/`test_paths` 是 ownership boundary：`test_paths` 登记 seam 所属模块的测试目录（owner：`tech-spec/contracts.md` 4.1），不是 decomposition source；
- `obligation_state: EXISTING_SEAM` 的 Task 是 satisfied predecessor：它由 current snapshot 的既有实现满足，可由 machine-verifiable seam 独立证明，不要求新的实现工作，也不阻塞依赖它的 Task（`.agents/contracts/brain/automation/planning-owner.md#/entities/thin-plan-machine-contract` §4.1 / `.agents/contracts/brain/automation/execution.md#/entities/task-acceptance-barrier` §4.3）。

**Slice-local 反馈路径**：逐 Slice Task decomposition 同时承担对 Slice topology 的第二次验证。当 decomposition 显示当前 Slice 实际包含多个独立 outcome、某个 Task 必须持续理解另一个 Slice 的内部实现、当前 dependency 与已定义 Slice interface 不一致，或 ownership 无法在当前 topology 中形成清楚边界时，在同一 Planner action 内回到 `COMPOSE SLICES`，基于新证据重新形成 Slice composition，再重新执行 `VALIDATE SLICE TOPOLOGY` 与受影响 Slice 的 Task decomposition。

#### 证明实体写作纪律（PO / 独立 Seam / Coverage / Slice interface）

machine-read grammar、字段与 fail-closed 规则的唯一 owner 是 `.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read`（字段级声明唯一出现在该 owner；本 Skill 不复制字段清单，只规定 Planner 的写作义务）：

- **PO 是一等实体、带锚落地**：每条 PO 以 `- <a id="po-<小写 po_id>"></a>**PO-…**：<statement>。seam：…；oracle：…；class：…；owner：…。` 声明；`statement` 是一句可被 CV 逐条反驳的陈述，`oracle` 指向 Tech Authority ref，`owner` 是本 Plan 的真实 Task。地址是 Brain 派发`PO 编号指针`与 CV 回读正文的同一 identity。
- **Seam 是独立实体，PO 只引用地址**：每条 seam 以 `- <a id="seam-<小写 seam_id>"></a>**SEAM-…**：既有依据 … | 新行为的设计依据为 …` 声明一次（既有行为 ⇒ 引用现有接口或现有测试；新行为 ⇒ 给出设计理由的依据），同一 seam 可被多条 PO 复用；**不在 PO 内复制 seam 定义**。对需要新实现的 Task，在其引用的 Seam 中给一个可判错的验证起点。有可复跑的现成用例时，指到具体用例，并说明它区分哪两种结果；没有时，写明观察入口、代表输入和预期结果。该起点只作验证指引，Worker 按原 PO 在已授权模块内补足测试。
- **Coverage 是覆盖集合类 obligation 的 owner → Plan 枚举**：以 `| Authority owner 分支 | Plan 义务 | kind |` 表逐行登记 owner 分支 ref → PO 编号 → assertion kind；`TRACE` 的覆盖集合清点产物落到这里，SPV 反向核对时从 owner 声明出发重建同一集合。
- **Slice interface**：每个 Slice 以 `- **<slice-id>**：consumes …；produces …` 声明 produces / consumes，与其深下游 consumer 一致。
- 历史 accepted Plan 正文冻结：新增实体只约束新 cycle 的 candidate Plan，不回填、不改写历史 Plan。

### 7. RECONCILE

所有 Slice 完成 Task decomposition 后，执行一次 Stage-level global reconciliation：

- **obligation coverage**：Stage obligations 已完整映射到 Slice / Task closure，existing seams 与 implementation work 均有明确归属；
- **ownership**：mutable production/test paths 的 ownership 与 Plan semantic scope 一致，并能支持后续 isolated Slice execution；
- **dependency**：Task dependency 与 Slice dependency 一致；跨 Slice dependency 对应已定义的 stable seam / output；
- **verification**：每个 Task verification closure 汇聚成 Slice oracle，每个 Slice oracle 汇聚成 Stage outcome proof（Task proof → Slice proof → Stage proof）；
- **cross-Slice interface**：downstream Slice 使用的 predecessor output 确实由 upstream Slice done condition 提供；
- **parallel execution readiness**：独立 Slice 的 ownership 与 dependencies 保持解耦，使 Execute 可以沿 dependency-ready topology 推进。

### 8. CLOSE

核对跨边界数据与事务绑定：

- **仅在真实 binding crossing 时**读取 `.agents/skills/planner/references/transaction-binding-closure.md`：只有同一 binding-critical 字段、标识、digest、credential 或其他绑定值跨越 producer、validator、persistence、consumer 或 recovery 任一边界传递时才加载；无真实跨边界时跳过；
- 核对跨边界值的 canonical equality、replay/idempotency、restart/recovery 与 no-write failure boundary；
- 缺失 ref 或无法闭合的边界直接记录结构化 blocker，不猜路径、不造 schema。

### 9. FREEZE

组装并冻结 candidate Thin Plan：

- **Working context is not Plan content**：MAP CHECK / BIND / TRACE / Replan 中可知的「candidate 尚未接纳」「第几轮 replan」「SPV history」「TRACE classification」「为何选择某 seam」「当前 planning work / session」都是 working context，FREEZE 时不得自动写入 Thin Plan；
- **Thin Plan 只保存 downstream Execute 真正需要的 planning facts**：Stage/Slice/Task goals、Slice `depends_on`、Task 声明顺序、semantic scope、stable authority/verification refs、code anchors、task-specific `code_paths`/`test_paths`、Proof Obligations、done/stop conditions、required skills、真实 cross-boundary binding facts；
- **Working context scrub**：清理 MAP/BIND/TRACE narration、「当前尚未接纳」「这是 replan」「map_change:none」之类当前过程状态、SPV finding history、Agent / Link / pane / session / actionToken 元数据、选择 oracle 的 reasoning、复制的 Authority / Contract prose；描述目标系统本身的稳定 lifecycle semantics 可以保留，描述当前 Plan artifact 自己此刻的流程状态则禁止；
- 采用 Future Thin Plan shape：共享的 protected/forbidden scope、机械 metadata 与重复 Authority refs 提升为共享的 Stage/Slice 默认，不在每个 Task 重复；Task 级只保留 task-specific facts；重复 Authority refs 收窄为稳定小粒度 ref；candidate Plan 正文不记录 mutable acceptance/progress state；经 `project_stage_map_ref` 引用同一 Git basis 下对应的 Project Stage Map entry；
- 保持现有的四个 invariant，不新增第五个；
- 将 candidate Thin Plan（及按需更新的 `delivery/project-stage-map.md`）写入磁盘。

### 10. RETURN CANDIDATE_PLAN_READY

**candidate Plan 的完成条件**：返回 `CANDIDATE_PLAN_READY` 前自查——每个 Task 的静态义务（goal / scope / verification 与 oracle / done 与 stop / skills）都能在 Plan 结构范围或绑定的 Stage Map 条目被精确定位（可被下游逐字段重读，不依赖执行时再补）；shared 约束与默认值只引用 `.agents/skills/worker/references/worker-template.md` 的声明、不复制不临时补写；正文不含占位符与易过期运行观察（「全绿」「未变化」「第几代」）；上述任一项不成立即先修 Plan，不交 Spv 反证。
- Planner 产出/修订落盘后，通过 Herdr Link 返回 `CANDIDATE_PLAN_READY` 结果，结束当前 Planner action；
- Result envelope 字段闭集与 binding 以 `.agents/contracts/brain/automation/planning.md` §2.2 为唯一 owner（`candidate_plan_ref`、`project_stage_map_ref`、`stage_id`、`authority_refs`、`git_basis`、`actionToken`），本 Skill 引用同一 source，不复制 schema；`delivery_cycle_id` / `plan_digest` 是 Brain 授权 `planning.acceptance` 事件的补充输入、**不进入本 envelope**（§2.2 桥接说明）；
- 机械接口：发送前经 `packages/runtime/src/envelope/planner-message.ts` 同源入口构造/自检（construct 输出必过同一 validate）再走 Herdr Link 返回 CANDIDATE_PLAN_READY；本 Skill 不复制字段清单。
- **Planner 不 dispatch SPV**：post-handoff（candidate Git boundary、SPV 调度、acceptance）全部属于 Planning Flow Contract（`.agents/contracts/brain/automation/planning.md`），本 Skill 只 handoff、不展开后续 sequence；

## Non-compliant dispatch handback (receive side)

收到不合规派发时——形态对不上（缺必填字段、出现 owner 声明之外的字段、首行 Role Skill 指针不匹配），或整个信封解析不到——**不静默继续、不死路报错、不猜测补全**，回传派发者三件事：**哪里不合规**（具名缺失字段；闭集外字段连同该层合法闭集）、**该读哪一节**（.agents/contracts/brain/automation/planning.md §2.1（`planner_dispatch`），以及框架级通则 `tech-spec/contracts.md#3.0`「不合规派发的可恢复回传」）、**需要补什么**（按该节修正后的最小重发清单）。

已登记 packet kind 的形态拒绝由该 kind 的同源 family 接收入口给出 typed `RESULT_INVALID` 与具名字段诊断；本 Role 的未登记分支（若有）由本 Skill 文本持有同一义务。本节只补「接不到怎么办」的接收侧处理，不新增第二套消息框架，不放宽本 Skill 的发送/派发边界，也不以文本存在冒充真实接收证据。

## Replan

Replan 接收 Brain disposition 接纳的 structured finding evidence（不接收 raw verifier narrative 或未接纳 claim），按 impact-based 推进：

```text
carry_forward
invalidated
new / changed
```

1. **Impact 范围判定**：先以 Brain 已接纳 Finding 的具体反例为起点，对照当前 Technical Authority、相关代码事实及受影响的 Task goal / Slice outcome，定位被反例推翻的规划选择与直接关联范围（完成标准：能指出「哪个已存在的规划决定与何种证据冲突」及其受影响位置）；按下方既有 `Plan-local / Stage-Map impact` 分支判定完整影响范围；仅影响当前 Task/Slice 且不改变 Stage-Map 定义时，保持 Plan-local。引用 Brain 已完成的 Finding 仲裁与同族 synthesis，不重复裁决。实际影响超出本次授权时，返回 Brain 按现有路线处理。
   - **Plan-local impact**：Finding 仅涉及当前 Stage 内部 Task/Slice（如 Task seam 修正、test oracle 补全、局部 scope 调整），不改变 Stage 目标、依赖图或边界。直接进入当前 Stage Plan revision，仅修订 candidate Thin Plan。
   - **Stage-Map impact**：Finding 改变 Stage goal、dependencies、entry criteria 谓词定义（material predicate-definition change，而非外部当前事实变化引发的 evaluation change）、Stage 划分或后续 Stage composition。必须先在 MAP CHECK 中按需加载 `codebase-design` 的 `Project Stage boundary test` 修订 `delivery/project-stage-map.md`，再修订 candidate Thin Plan。仅外部当前事实演变引起 entry criteria 求值结果变化不属于 Stage-Map impact，不修订 Map。
2. **三分类更新**：
   - `carry_forward`：未受影响的 Slice/Task 与 Map 条目保持原样；carry_forward 不是免检标签，其语义是「当前 finding / current Planning method 变化经 impact check 后，没有使该 planning choice 失效」：已 integrated 的 Slice/Task 无新 invalidation evidence 就保持 durable history，不重做；尚未执行的 Task 若本轮方法变化直接约束其已有 verification seam / Slice composition / ownership / dependency 选择，标记 carry_forward 前必须重新核对对应 choice（不重新规划整个 Task，只核对受方法变化影响的 planning decision）；该 reasoning 留在 Planner working context，不写入 Thin Plan；
   - `invalidated`：受影响的 Slice/Task 与 Map 条目重新生成；`invalidated` 不等于 Git rollback，已有的代码与测试保留为 current code reality；
   - `new / changed`：新增或调整的 Slice/Task 与 Map 条目。
3. **完成与重新验证**：
   - 受影响 Plan/Map 修订后，用 Brain 已接纳 Finding 的**原反例**，针对性核对受影响的 Task/Slice goal、done condition、ownership、真实依赖和 verification seam，及其与 `carry_forward` 部分的接口，确认原 Plan 缺口已闭合（完成含义：原反例对应的规划缺口，在新 Plan 与当前事实下已不再成立；直接相关接口未因局部修改被破坏；不必为单个 Task finding 重审无关 Stage）；存在真实 binding crossing 时按本 Skill 原有条件进入 `CLOSE`，其他情形仅使用相关现有 closure 判断。此项只判断修订后 Plan 的规划闭合，不声称未来代码已实现，也不代替独立 SPV。闭合后按既有 `RETURN CANDIDATE_PLAN_READY` 交接；证据不足、授权范围不足或无法闭合时走现有 typed blocker/Brain route。
   - material revision 的验证/接纳（新 tuple 上的 bounded recheck 或 reset 三条下的 fresh full initial SPV、generation 追加、`PLAN_ACCEPTANCE` 与 predecessor chain）由 Brain 按 `.agents/contracts/brain/automation/planning.md` §2.3/§3 处理；Planner 不 dispatch SPV，也不展开 acceptance sequence。
   - 同 cycle 的 revision 约束保持：追加新一代 accepted generation，顶层 predecessor 指向链 tip；不新建 `delivery_cycle_id`、不改写前代（`.agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-succession`）。

## 重启验证

`NORMAL` 重启后从 Git、四类 Authority、Project Stage Map、既有 Thin Plan、Findings 与 MES 事实重新建立上下文。验证以文件、真实命令与 Git 状态为准：

```text
git diff --check
```

## 硬边界

- 不启动正式 Stage，不派发 Worker/CV，不调用任何旧 Runtime CLI 或 admission 流程。
- 不写 Manifest、Context、Evidence、Receipt、Gate/Review 状态，不修改 Authority。
- 不复制 Brain dispatch、SPV dispatch、Host lifecycle、Execute packet projection 或具体 Worker HOW；post-handoff orchestration 属于 `.agents/contracts/brain/automation/planning.md`。
- 任务未形成前不进行仓库级代码扫描（不 repo-wide scan），不把 Brain prompt 当第二方法源。
- 不恢复旧 materializer/Receipt/admission 语义作为 fallback。