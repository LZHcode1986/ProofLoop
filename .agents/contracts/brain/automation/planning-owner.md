# Framework Planning Owner（`.agents/contracts/brain/automation/planning-owner.md`）

Framework Owner 迁移方案 §3.1 产物。本文件是 **Thin Plan / Slice-Task execution graph / obligation / accepted-Plan machine-read / Plan generation succession** 的唯一 normative owner（Framework Owner 迁移引用清单 §3.7 迁移目标）。产品 `tech-spec/*` 只保留 requirement / traceability + pointer，不复制本文件机器语义正文。entity marker 语义按 `authority-entity-markers.md`（scope 已含 brain/**）。

---

<!-- proofloop:entity id="thin-plan-machine-contract" kind="seam" -->
## thin-plan-machine-contract：Thin Plan 机器契约

Thin Plan 只保存 current Stage 的 planning/execution facts，并引用 Project Stage Map current entry（不复制 Map 正文）；candidate Thin Plan 在 Brain 接纳 `PLAN_ACCEPTANCE` 前是 candidate（创建前可 nullable）。`PLAN_READY` 后 Brain 接纳该结构化结果，经唯一 Flow Evidence 受控发布（`flow-evidence-owner`）把 `PLANNING_VERIFICATION_RESULT(candidate_plan_ref, accepted_plan_ref: null)`、`PLAN_ACCEPTANCE` 与唯一 support 关系原子物化在同一 unit，accepted Thin Plan 才成为 execution instruction。

```yaml
stage: <stage-id>
project_stage_map_ref: <delivery/project-stage-map.md#<stage-entry>>
# 可选 Stage 级声明（S97 / contracts §4.6 H-6）。未声明 ⇒ 空数组（absent=[]）；
# Planner 定、SPV 复核、机器只搬运，不从 worker-template / Runtime 保护面 / 记忆合成。
shared_forbidden_paths: [<root-relative-ref>, ...]        # optional
default_required_skills: [<root-relative-skill-ref>, ...] # optional
slices:
  - slice: <slice-id>
    goal: <slice-goal>
    depends_on: [<slice-id>, ...]
    tasks:
      - task: <task-id>
        goal: <task-goal>
        # task 级 execution_scope（闭集 {kind, code_paths, test_paths, forbidden_paths}；code_paths / test_paths
        # 各自可空但合并非空；粒度 = 模块级（code_paths 默认模块目录、必要时可对单 Task 收窄到文件；
        # test_paths 为 seam 所属模块的测试目录，不逐文件预测）；
        # declared forbidden_paths 原样保留，不并入 runtime 保护面）
        execution_scope:
          kind: <implementation | evidence-only>
          code_paths: [<root-relative-ref>, ...]
          test_paths: [<root-relative-ref>, ...]
          forbidden_paths: [<root-relative-ref>, ...]   # optional
        # Planner 定、SPV 复核、机器只搬运；不设结构性派生规则
        required_skills: [<root-relative-skill-ref>, ...]
        code_anchors: [<root-relative-ref>, ...]
        verification_refs: [<root-relative-ref>, ...]
        done: <done condition>
        stop: <stop condition>
        obligation_state: IMPLEMENTATION_MISSING | EXISTING_SEAM   # closed; default IMPLEMENTATION_MISSING
        # (S133-A-T01 / slice-dependency-and-task-order) 新 Plan 的 Task 不声明
        # dependencies / blocked_by（含显式空表与旧语法）；跨 Slice 依赖只写 Slice 级 depends_on。
    authority_refs: [<tech-spec-file>#<section/entity>, ...]
```

规则：
- 不复制 canonical Authority 正文；不承载 Receipt/Gate 或 mutable execution state。
- **新 Plan 的 Task 级依赖字段（S133-A-T01）**：新 candidate Plan（含修订）不得在 Task 级声明 `dependencies` / `blocked_by`（包括显式空列表、retained legacy `depends_on` 与跨 Slice 引用）；跨 Slice 依赖只用 Slice 级 `depends_on`。候选结构检查 `validateCandidatePlanStructure` 逐项拒绝并指名 Task 与字段；受控 Planning Evidence 接纳在 PVR/PA 写入前复用同一检查（typed `PLAN_BLOB_MISMATCH`，零写）。未变历史 accepted Plan 的旧 Task 边仅按 exact blob 历史读取保留。
- **证明实体是带锚 Markdown 实体**：PO / 独立 Seam / Coverage / Slice `interface` 以带锚 Markdown 实体声明在执行图之外，其渲染 grammar、字段与 fail-closed 规则唯一 owner 是 `#/entities/accepted-plan-machine-read`（本节不复制）；本 schema 不新增 YAML 键（`execution_scope` 闭集不变），Task 内不复制 seam 定义。
- `obligation_state` 是 Task 级闭集：`IMPLEMENTATION_MISSING`（默认；需要新的实现/验证工作）或 `EXISTING_SEAM`（该 obligation 由 current snapshot 的既有实现满足）。`EXISTING_SEAM` 必须同时给出可机器复核的 seam（`verification_refs` 的 test/spec/contract ref 与独立 expected result），并在 candidate Git basis 上由 fresh SPV 复核、在 final Stage Review 的 Outcome 轴对 integrated snapshot 重新证明。把需要新实现的工作标为 `EXISTING_SEAM`、或缺少可复核 seam，属伪造 → `PLAN_GAP`（不是 `AUTHORITY_GAP`）。
- **机器消费投影 ref 用 entity form（S100 / `tech-spec/contracts.md#/entities/slice-proof-projection-input-contract` H-7 consumed set）**：`authority_refs` / `verification_refs` 的语法与值域不变（仍是 `<tech-spec-file>#<section/entity>`）；意图把 Authority 义务绑入 impact proof boundary 的机器消费项写 marker entity ref（`<Authority-file>#/entities/<id>`，`authority-entity-markers.md` 的下游消费形式 / §6.2 form A）。section anchor 是合法一般 canonical ref 与 prose / authority-hygiene 指针，但非 entity ref：全量投影的解析索引与 reference-binding 分类面按显式闭集排除它（不产生 descriptor、不报 `PLAN_GAP`，非静默降级），其内容变化仍可由同文件其它被引 entity ref 的 file 级 `file_digest` 捕获。两种 anchor 都按既有 `isCitableCanonicalRef` 形状参与合同 digest 列表（Slice `authority_refs`、Task `verification_refs` / `code_anchors`），增删改名仍移动 digest；本纪律不新增 Plan 语法、字段、解析面或 digest 公式。
- **纯测试 Task 的载体**：被测行为已存在、本次只补验证面的 Task 写 `obligation_state: IMPLEMENTATION_MISSING` + `execution_scope.code_paths: []` + 非空 `test_paths`（新增验证面本身就是新的验证工作，因此会真实开 implementation lane 并派生 JIT）；`EXISTING_SEAM` 表示该义务已由 current snapshot 的既有实现满足、**无需新工作**，不是这种载体——pure `EXISTING_SEAM` Slice 不开 implementation lane。
- **范围充分性（Slice 级并集，Plan 写作义务）**：`slice-output` 的可提交面 = 该 Slice **全部 Task** 的 `code_paths ∪ test_paths` **并集**（机器 owner：`packages/runtime/src/execute/slice-output-derivation.ts` 的 `slice_roots`）。因此，若该 Stage 的验收义务要求产出 lane 验证工件（`tech-spec/acceptance.md` E2E-100 ①、`tech-spec/contracts.md` §6 `delivery/verification/<tree_digest>.json` 行），则**至少一个** `kind: implementation` 且 `obligation_state: IMPLEMENTATION_MISSING` 的 Task 必须在其 `code_paths` 声明 `delivery/verification` —— **不要求每个 Task 各自声明**（S109/S111 单 Task 声明即合规）。**opt-out**：本 Stage 确实不产 lane 工件时，Plan 必须显式写明「本 Stage 不产 lane 工件」并给出理由。前件与 Plan 是否引用 E2E-100 **无关**（S110 反例：Plan 全文零 E2E-100 引用，仍受该义务约束）。未覆盖且无 opt-out ⇒ SPV 判 `PLAN_GAP`。

> 为什么不是「每个 IMPLEMENTATION_MISSING Task 都声明」：`slice-output` 判的是 Slice 级并集（`slice-output-derivation.ts:84-87` 注释 + `:603` 的 `SCOPE_VIOLATION` 判定），逐 Task 强制会误报 S109（仅 T02 声明，`delivery/archive/S109/plan.md:30`）与 S111（仅 T03 声明，`delivery/archive/S111/plan.md:43`）。
- Task 级 closure 是 Planning 的语义义务（不新增 Plan schema 字段）：每个 Task 必须自足——local closure（goal / semantic scope / code anchors / done & stop）、verification closure（可独立复核的 verification refs 与 oracle）与 future-HOW independence（只凭 Slice goal + 共享 context + 当前 Task + 已接纳 predecessor outputs + bound Authority + code reality 即可正确实现并验证）；SPV 必须显式反证 future-HOW independence，不成立即 `PLAN_GAP`。Task 边界不得机械切碎自然 TDD（RED → implementation → GREEN 属同一个 Task 的 HOW），也不得把需要 future Task body 才能正确实现的 obligation 留在当前 Task。
- **candidate Plan 的写作纪律**：candidate Thin Plan 不写易过期的运行观察（「当前全绿」「未发生变化」「第几代」「已在 X 提交」），需要结论时引用准确 basis 或计算来源；不以占位符、TODO、「见代码」充当实现内容；已 accepted 的历史 Plan 正文冻结，不借后续批次批量清理。
- **shared defaults 的单一 owner**：shared 约束与默认值的声明位置、适用范围与继承规则由 `.agents/skills/worker/references/worker-template.md` 持有一次，Plan 只引用不复制；未声明默认值不得由 Brain/Planner 临时补写，冲突时不 silent prefer。Thin Plan 的 fenced 执行图 Stage 级可选声明 `shared_forbidden_paths` / `default_required_skills` 是这两个值进入全量 impact 投影输入的 Plan 侧载体（S97 H-6，`tech-spec/contracts.md#/entities/slice-proof-projection-input-contract` 第 6 条）：唯一可重读来源是本 Plan 的 exact blob，未声明为空数组，读取只搬运不合成；与 worker-template 冲突时不 silent prefer，返回 typed gap。
- **来源可复核**：Plan 里被下游消费的每条静态义务（goal / scope / verification 与 oracle / done 与 stop / skills）都必须能在 Plan 结构范围或绑定的 Stage Map 条目中被精确定位；无法定位即 Planning 缺口，不以 schema 通过或文字一致替代。
- `project_stage_map_ref` 是 current Stage 对 `delivery/project-stage-map.md` 对应 entry 的稳定 ref（canonical file + stage entry）。Map 内容版本由同一 candidate `git_basis.head` 绑定，Thin Plan 不复制 Map 正文，默认不新增独立 Map digest / MES fact。SPV / Brain 以 ref + candidate Git basis 重建被验证的 Map entry（重建失败见 runtime owner 的 fail-closed 规则）。frozen Plan 中的该 ref 始终是 canonical 路径字符串 + Stage entry（当时 basis 为真的事实），世代轮换后不回填、不改写。历史 `project_stage_map_ref` 是否仍可从当前世代集解析**不作现行判据**（Map 无审计意义、历史由 Git 承接）；现行 ref 检查只保留 canonical 路径与 ref 形状，静态腿不登记任何跨 generation 解析断言。
- **existing verification impact trace 的机器形态（2026-12-07 P10；新交付轮次必填）**：新交付轮次的 candidate Thin Plan 必须在 fenced-YAML 执行图之外提供**恰一个专用** fenced-yaml 块：块内唯一 top-level key 为 `impact_trace:`，其闭集三键为 `commands` / `hits` / `dispositions`（不得有第四键）：
  - `commands`：非空块列表；每项恰 `command`（单行、全表唯一）与 `declared_hits`（非负整数，十进制无前导零）；
  - `hits`：块列表；每项恰 `command`（必须命中已声明命令）、`path`（root-relative、不得越界，且在读取 basis 中真实存在）、`disposition`（非空 token）；同一命令不得重复登记同一路径；
  - `dispositions`：块列表；无重复；`hits` 非空时非空；每个 hit 的处置必须在其中声明，且每个声明的处置至少被一个 hit 使用（声明集 == 实际使用集）。
  形状 / 计数 / 声明引用由 Runtime Plan reader（`packages/runtime/src/mes/accepted-plan-reader.ts` 的 `readPlanImpactTrace`）机械校验：任一条命令的 `declared_hits` 必须等于该命令在 `hits` 中的条目数；重复块、第二 top-level key、非 root-relative / 不存在的路径、未声明或未使用的处置均 fail closed。**代次边界**：未声明该块的既有 accepted 代保持既有 grammar（不回填、不改写 S105–S108 等历史 Plan）；存在性只对**当前 active Stage Plan**（`delivery/stages/<stage>/plan.md`）由 `tests/impact-trace-static.test.mjs` 断言，归档面（`delivery/archive/**`）不在断言面内——本必填因此以既有 active/archive 分区为代次锚点，**不新增 cycle/generation 开关或 flag**。命中集合的**真伪**仍归 fresh SPV 复跑同一命令核对：reader 只判形状与声明一致、不复跑任何命令、不冒充第二判定面；读取只使用 exact accepted blob 与其 Git basis（hit 路径存在性也按该 basis 判定，不用工作树替代）。

### Thin Plan 防返工必填清单

新交付轮次的 candidate Thin Plan 必须在 fenced YAML 执行图之外写明以下内容。共通约束集中声明，各 Slice 或 Task 引用适用条目；确无适用项时写明「无适用项」及理由，不得留空。Planner 在冻结前自查，SPV 在既有验证中反证清单的完整性、依据与边界；缺失或无法核对的规划内容按既有 `PLAN_GAP` 处理。该清单是 Plan 的语义审查要求，不新增 invariant、parser、派发字段或 Gate，不回填历史 Plan。

- **执行期证据义务**：逐项关联执行动作与待证明的义务，声明必须在动作发生时生成并留存的证据（形态、位置、责任人）；事后无法等价重建的证据须在执行前声明。证据的三态区分（留存/可重建/unavailable）、provenance 与重建锚定判据唯一属于 `tech-spec/acceptance.md#/entities/E2E-95`「≤300 硬上限」条与 `tech-spec/contracts.md` §6.2「执行时计数证据与超限偏差处置」条，Plan 引用并说明如何满足，不复制判据。
- **允许的机械腿变更闭集**：适用条件、授权边界和退役判据以 `tech-spec/contracts.md` §4.1「提交清单 = 实际改动」中的窄例外为准；该处只登记产品义务，本节定义清单形态和审查规则。逐文件登记仓库相对路径、`新增` / `修改` / `退役` 及可重读依据；Planner 与 SPV 据此核对每项计划内机械腿变更都有对应条目，且条目未超出该窄例外。此清单每条必须落在本 Stage 某个 Task 的模块 scope 内，或显式登记为缺口并写明去向；越界条目由 SPV 按 `PLAN_GAP` 判红。此清单不替代模块级范围或由实际 diff 派生的提交清单。
- **范围外既存缺陷**：逐项列明已知的范围外既存缺陷（问题、既存基线、范围依据），注明「登记不修」或「授权一并修」（后者引用有效授权）。承重性判定、举证责任与登记形态唯一属于 `tech-spec/contracts.md` §6.2「承重 / 非承重引用判据与既存问题范围」条，Plan 引用并说明如何满足；未登记的缺陷默认按本次义务处理，不取得越界写权限。
- **Authority 依赖清单与同步前置**：在既有 `authority_refs` 列出本 Plan 所依赖的已落盘 Technical Authority ref；另列所依赖的 `.agents/**` 规范 ref，不扩展 `authority_refs` 值域。Brain 在任何验证或执行角色派发前，按绑定的基线核对主仓与目标 candidate 的 `tech-spec/**`、`.agents/**` 对应依赖文件是否一致，不一致先经既有授权边界同步再派发。若 Slice 本身获准迁移或修改依赖文件，按阶段绑定已获批准且适用的 Authority 基线并核对对应版本，不把获准产物差异错认成过期副本。此处核对同一规范来源的版本，不比较不同文档的措辞。SPV 的 exact tuple 变更后，按既有 Planning 流程在**新 tuple** 上重新验证：默认由**同一 SPV** 做 bounded recheck 并**新出具结论**（不复用旧 verdict），仅 reset 三条（`.agents/contracts/brain/automation/planning.md` §2.3）才重新派发 fresh full SPV；不得复用旧结果或任何绑定旧 tuple 的信封。
- **Slice 类型与验证配比**：逐 Slice 声明迁移类或实现类，并按 PO 声明验证覆盖方式。适用条件、三层证据结构与全量边界唯一属于 `tech-spec/acceptance.md#/entities/E2E-95`「CV 覆盖门槛」条，Plan 引用并说明各 PO 落在哪一侧，不另设阈值、不复制判据。

<!-- proofloop:entity id="project-stage-map-contract" kind="seam" -->
## project-stage-map-contract：Project Stage Map 契约

Project Stage Map 是 project-level Rolling-Wave Planning 的唯一 active map：

```text
canonical path: delivery/project-stage-map.md（唯一 active generation）
archive face:  delivery/archive/project-stage-map-<NN>.md（只读；<NN> 从 01 起两位零填充、single-use；每 cycle 一份完整 Map 快照）
legacy root:   delivery/stage-map-archive/<cycle-key>/project-stage-map.md（ADR-044 历史归档快照，只读、不属于现行世代集、不再产生新文件）
writer: Planner only（`planner` Role Skill MAP CHECK）
readers: Brain / Planner / SPV；Execute 仅在需要 project-level ref 时只读
content: 一段规划输入 + 一张 7 字段表 stage_id / outcome / boundary rationale / depends_on / entry criteria / exit outcome / seam downstream（无 `### SNN` 自由格式段）
persistence: Git-tracked execution-owned planning artifact（现行世代集 = canonical active + 全部 delivery/archive/project-stage-map-<NN>.md，均须 tracked；legacy 根不参与世代判据）
operational state: MES owns it（Map 不缓存 operational readiness，不承担
                    Stage composition / next-stage decision）
```

- **per-cycle 世代**：Map 按内部交付代次（`delivery_cycle_id`，语义见 `.agents/contracts/brain/automation/planning-owner.md#/entities/delivery-generation-semantics`）换代，每个 cycle 恰好一份完整 Map 文件。新 cycle 开始时上一代 canonical Map 经边界类型 `map-archive` 归档为 `delivery/archive/project-stage-map-<NN>.md`（单 commit 原子纯 rename：源删 + 目的增、destination single-use、`<NN>` 从 01 起两位零填充递增、blob/mode 逐字节保留）；归档后旧 Map 字节冻结、不保留机器 pointer。`delivery/stage-map-archive/<cycle-key>/project-stage-map.md` 是 ADR-044 历史形态，只读、不属于现行世代集、不迁移、不重新编号。该类型的请求字段与机械校验由 `.agents/contracts/brain/automation/commit-boundary.md` 唯一持有，本 entity 只持有 Map 世代的不变式。
- **Map 头部 cycle 标识行（写作纪律；用户 2026-11-18 裁定的可读锚）**：Planner 创建首份 Map（MAP CHECK 的 Map-absent branch）时，在 Map 头部规划输入节记一行 `delivery_cycle_id: cycle-…`，值 = Brain 在 dispatch 交接中提供的当前 cycle identity；同一 Map generation 的后续 revise 不改写该行（一 map 一 cycle，见 `.agents/contracts/brain/automation/planning.md` §3「cycle 粒度」）。该行是 Planner 内容面既有写权内的规划输入行：**非 MES fact、非 status 投影维度**（公开 status 仍不输出内部代次标识）；归档时随 Map 原字节冻结，不回填、不改写。7 字段闭表形状判据不变（该行在表外头部，不新增表列）；不为该行新增静态腿或 planning publish 的 map 校验硬拒绝（用户裁定）。产品义务：`tech-spec/contracts.md` §2.2.2「cycle 身份规则」增量。
  - **同轮 cycle 等值只在一个位置核对**（S100-B / contracts §2.6.5）：受控**新终态发布**（`evidence publish` 的 terminal family，非 byte-identical 精确重放）在写前置里读 pinned basis 上 canonical Map 的 Stage 闭集，并要求该 Map 自身的 `delivery_cycle_id` 等于本次发布的 subject cycle；Map 缺失、错轮或不可解析一律 typed no-write。除此之外该行**不参与任何其它机械判定**——普通 Planning 单段发布（PVR 与 PA 同一 unit）不做 map 校验，`map-archive` 的边界校验与「最小 cycle 锚」判据不变，status 投影与 route 推导仍不读取它。这样「一 map 一 cycle」的可读锚只在一个受控写点被机械核对，规划与归档边界保持原样。
- **Map 无审计意义（ADR-045）**：归档是一次机械 rename，不新增审批 / 对账 / Review / Gate；归档 generation 不要求可解析（历史 `project_stage_map_ref` 因归档悬空按无审计意义接受，历史由 Git 承接），归档快照不做形状 / readiness 断言。现行判据只有：active generation 的 7 字段闭表形状、归档面非空、归档字节 frozen、Wayfinder 同行标注。
- **同一时刻唯一 canonical active Map**：canonical 路径唯一 + 归档是单 commit 原子纯 rename + destination single-use + 归档根对其它 writer 只读 ⇒ active generation 至多一份；不靠时间戳、commit 顺序、filename 或 newest-wins 猜 current。
- **归档触发（Brain 独立机械事务）**：Brain 在本轮 `PROJECT_READY` 发布后立即执行 `map-archive`（单 commit 原子纯 rename），**不等用户验收**——`finish` 既不触发也不阻塞归档。兜底：新 cycle 的 `delivery_cycle_id` 已生成时，归档必须在该 cycle 首个 candidate `stage-plan` 之前完成；两条路径都让 Planner 的 MAP CHECK 落在 Map-absent branch。产品要求见 `tech-spec/contracts.md` §4.0「归档触发目标（U20）」；ADR-045 不变。
- **一次性 legacy 迁移例外（封闭、不构成通用能力）**：唯一允许的 legacy 快照 `delivery/stage-map-archive/cycle-2d03eb49aa38eb8a04a6a2e541244261/project-stage-map.md` 允许**恰好一次**迁移到 `delivery/archive/project-stage-map-01.md`（编号口径：`01` = 该 legacy 世代，`02` = 其后 `cycle-dee83bda…` 世代由 `map-archive` 正常创建）。执行者 = Brain，在用户明确授权下执行；本次迁移不进入任何边界类型（`direct-fix` / `artifact-archive` / `map-archive` 在 Map 面均无写权），因此以**一次性人工 Git rename** 落盘并在此条记录；迁移完成后 legacy 根与 `project-stage-map-01.md` 均对**所有** writer 永久只读，`01` 一旦进入 Git 历史即不可再被创建或覆盖。本例外不改变下条不变式的任何其它部分。
- **归档面只读（不变式）**：`delivery/archive/project-stage-map-<NN>.md` 只有 `map-archive` 能创建新 destination，其它任何 writer（普通边界类型、Evidence purpose writer、integration、Work Packet allowed scope）都不得创建、修改或覆盖；legacy `delivery/stage-map-archive/**` 对**所有** writer 只读（历史快照，含 `map-archive` 自身）；canonical 路径除 `stage-plan`（Planner 内容面）与 `map-archive`（rename source）外不可被任何边界类型写，`direct-fix` 因此不存在第二 writer 面。具体类型守卫与 typed 拒绝由 `.agents/contracts/brain/automation/commit-boundary.md` 持有。
- **规划输入引用纪律（Wayfinder）**：Map 与 Thin Plan 的规划输入节引用 `.proofloop/wayfinder/<feature-slug>/**`（任一本机工作看板，含 `issues/`）时，必须同行标注「本机材料、不随仓库复制」；该目录是临时工作材料，可随工作结束整体归档或删除——因此**tracked Authority 正文不得以它为决策依据**，决策须自足地写在其 owner 文档里。Wayfinder 是单实例、持续变更的本机工作看板（`.proofloop/` 整体不随仓库复制）：其快照既不是各 Stage 的历史依据、也不是新 cycle 的完整状态，track 进 `delivery` 只会制造与活看板并存的第二副本。`plan.md` 不得把它当作可核对 Authority 依据，只作追溯线索；`authority_refs` 仍只指向 tech-spec Pack。
- Map-absent branch：active Map 不存在时，Planner 在本次 Planning action 内创建首份 Map 并选定 current dependency-ready Stage（MAP CHECK）；Brain / Mes 不代写 Map。Map 存在时，Planner 对 current / future Stage 做 rolling-wave review / revise；past `STAGE_ACCEPTED` Stage 的历史 identity / goal / dependency 冻结，真实 proof-boundary 失效走现有 impact / Replan / Authority 路径。
- entry criteria 是 stable / replayable 的 predicate definition（准入谓词定义）；Map 只持久化该谓词定义，不持久化当前评估结果。只有对 predicate definition 本身发生实质修改才修订 Map；外部当前事实演变导致求值结果翻转时 Map 保持不变、不触发 revision。
- Map 不是 MES fact/status：planned-Stage 集合（计划事实）在 Map，operational readiness / 完成状态在 MES / Git facts；两处不双写。

<!-- proofloop:entity id="verification-validity-criterion" kind="oracle" -->
## verification-validity-criterion：共享 verification validity 判定规则

`verification_refs` 有效性的跨 Role 判定规则；`planner` 设计 verification seam 与 `stage-plan-verifier` 反证它都引用本 owner，不属任何单个 Role Skill 私有方法：

- **先识别验证对象（verification object → oracle）**：先回答「这个 verification 实际在观察什么」，再决定对应 oracle——program observable behavior / durable relation / recovery behavior、machine-consumed contract / parser / public surface、repository structure 本身作为明确 machine rule、或非机器消费的说明性 prose。
- **合法 machine/static verification 保留**：parser 拒绝 unknown field、closed enum 含规定 value、public export surface exact、repository structure 本身就是 contract、machine-consumed config / Markdown format、durable relation restart 后仍闭合等仍完全合法。
- **prose consistency 不冒充 behavior proof**：只读取多份非机器消费 Markdown / Plan / Contract、复制字段 vocabulary、要求几份解释性文字使用同样措辞，并把文字一致当成 Runtime behavior closure，不能单独作为 implementation behavior proof。
- **mixed test 必须按 assertion class 分析**：同一测试文件可能同时含合法 machine/repository invariants 与可疑 cross-document prose consistency；按实际 assertion class 分别判断，不能看到 static test 就全部接受、也不能看到 Markdown 就整体拒绝。
- **existing verification impact trace**：Planner 不能只找新的目标测试文件，还必须定向检查本次 behavior change 必然影响的 existing regression fixtures / verification seams；沿当前行为影响链 bounded trace，不变成 repo-wide test scan；受影响的已有 fixture 必须落入某个 Task 模块 scope 或显式暴露为缺口。
  该 trace 必须留下可重读痕迹：被改语义的 token / 符号、实际执行的检索命令、命中结果集合；SPV 可复跑同一条命令核对命中集合与本条声明是否一致——自述式「已检查」不构成 trace。该 trace 的机器形态（`impact_trace` 三键闭集、`declared_hits` 计数一致、路径存在性与 reader fail-closed 规则）唯一 owner 是 `#/entities/thin-plan-machine-contract` 的同名条目；本节只保留语义义务，不复制 grammar。
- **Existing Plan/test patterns 是 code-reality evidence，不是 Planning authority 或自动 precedent**：旧 pattern 必须重新通过 current Authority + current Skill + current code reality + current verification-seam validity 才能沿用。

- **candidate-basis 实际 seam 复核的隔离验证边界（单一权威）**：`EXISTING_SEAM` 的 candidate-basis 实际复核允许 SPV 在独立的一次性验证 fixture/sandbox 内，对 exact candidate code/basis 真实执行已声明 seam：fixture 自身的 Git 状态与内部 worktree/common metadata（fixture 可含独立 Git repo/worktree，并可在其内经当前公共机械 CLI/seam 模拟 fixture-local `boundary close`/commit/ref——这些只是隔离 policy 下的 fixture-local 模拟操作，绝不建立实际被验证 project 的 candidate 或 operational boundary）、对候选代码的 Runtime/MES 测试调用、当前公共机械 CLI 调用，以及读取 fixture 局部结果的子进程 readback；不得从 candidate prose 或 legacy CLI 推断命令。无副作用的 static/pure 与只读 candidate/dependency/env 访问不要求 fixture，也不受本边界限制。隔离前置：执行前检查目标 test/helper/entry 的实际副作用；任何写都不能经 alias/env/subprocess 逃出已建立的 disposable 验证范围；fixture 不得与真实 project/lane repository 共享 common Git metadata；真实 project/lane repository、真实 MES/delivery、Authority/Plan/Map/Evidence/config/permission 与真实外部资源的一切直接/间接写一律禁止——临时路径或事后字节恢复本身不构成安全证明；普通只读 candidate/dependency/env 访问允许。fixture 身份无法先证或必要真实 root 副作用不可避免时，验证者在任何 mutation 前返回 typed blocker（不 quiet skip/PASS、不跑 blanket test glob、不生成 canonical build/test artifacts）。fixture 模拟 facts/refs/acceptance 不得冒充或复制为真实 project 的 operational/source identity、Work/Task/Result/Git/PVR/PA/Stage 事实或 Receipt/admission authority；合法 test observation 可支持独立 Role 自己的 Result（如 SPV verdict/evidence），正式 project materialization 仍仅由 canonical owner（project Git 写边界唯一 Runtime owner、`artifact-archive` 唯一例外等）执行。本边界仅授权 SPV 这一有界 fixture 例外，不授予其他 Role 任何新权限，也不授权生产修复；不改变 `EXISTING_SEAM` 的 actual rerun / 独立 oracle 与 fresh full initial 要求。Skill/template/机械 Git Contract 只引用本规则，不重复定义分歧政策。

<!-- proofloop:entity id="accepted-plan-machine-read" kind="seam" -->
## accepted-plan-machine-read：accepted Plan machine-read 与 retained legacy 兼容（唯一 owner）

本 entity 是 accepted Plan machine-readable format 与 retained legacy read compatibility 的**唯一规范 owner**。

**A. 当前/新 Plan authoring contract（不因此变化）**：Planner 新产出的 Thin Plan 仍遵循 `thin-plan-machine-contract` canonical schema。retained legacy compatibility **不建立第二套当前 Plan authoring schema**，不授权创建新的 legacy-form Plan。

**B. retained accepted legacy Plan read compatibility（只读）**：对已经合法 `PLAN_ACCEPTANCE` 的历史/存量 accepted Plan，Runtime 允许在不修改 Plan、不重新 SPV、不重新 acceptance 的情况下，从该 accepted generation 的 exact Git-basis blob 机械重建 execution graph，只要它匹配本 entity 明确支持的 retained legacy grammar。只服务"已 accepted Plan 在 Runtime upgrade 后仍可机械读取"。

**Reader 输入边界（闭集）**：输入是可从可靠接纳依据证明的 current accepted Plan identity，其 `accepted_plan_ref`、exact Plan-text `git_basis.head` 与 `plan_digest` 必须唯一、可重读且匹配；读取 exact accepted Git blob，校验 `SHA-256(blob bytes) == plan_digest`。可信 MES records 参与来源/冲突核对，但非关键 relation/projection 未补齐不是独立许可条件。关键接纳来源或 current authorization 不可证明、可靠来源冲突/真实 generation 歧义均暂停相关输入；不得读取 current worktree 文件替代、接受预解析 graph/trusted graph digest、按 filename/newest commit/order 猜 Plan，或把 candidate/narrative 当 accepted。

**Candidate structural check（SEAM-S133-CANDIDATE）**：`validateCandidatePlanStructure`（`packages/runtime/src/mes/accepted-plan-reader.ts`，公开出口 `packages/runtime/src/index.ts`）对 exact candidate Git blob 执行同一只读结构校验：拒绝 Task 级 `dependencies` / `blocked_by` 声明（含显式空表、retained legacy `depends_on`、跨 Slice 引用）并指名 Task 与字段，同时拒绝 Slice `depends_on` 的悬空引用、自依赖与环。SPV 候选验证与受控 Planning Evidence 接纳写前复用此入口；历史 accepted generation 的 exact blob 读取保持原图与 `blocked_by` 子集不变。SPV 独立初审还须从每个消费义务反查真实生产方（producer Task / Slice）并反证 Task 自足性：遗漏真实 Slice 前置、无实际产出依据的依赖边，或必须等未来 Task 才能闭合的分解，均为 `PLAN_GAP`；机器结构反例只覆盖可机判的 Slice `depends_on` 悬空、自依赖与环。

**两个受支持 reader grammar（exactly one，以下均 typed no-write）**：
1. **Canonical grammar**：当前 canonical Thin Plan machine format（`thin-plan-machine-contract` schema；fenced-YAML 执行图）。
2. **Retained legacy grammar**：Slice declaration（`### Slice <canonical Slice ID>`）、Task declaration（`#### <canonical Task ID>`）、task-level `depends_on`，以及 Task scope 内明确出现的 `obligation_state` / `verification_refs`（语义同 canonical，缺省 IMPLEMENTATION_MISSING）。共同规范化 Stage/Slice/Task identity、order、dependencies、`blocked_by` 与 obligation classification/seam refs；不理解 goal/closure/ownership/verification narrative 或任何 Planning reasoning prose。

**Obligation machine closure**：两种 grammar 都不得忽略显式 `obligation_state`：只允许 `IMPLEMENTATION_MISSING | EXISTING_SEAM`，缺省前者；unknown/重复/冲突值 fail closed。`EXISTING_SEAM` 必须有非空 root-bound `verification_refs`，引用的 oracle 必须给出独立、可重读的 expected result；reader 保留 classification 与 refs，不自行执行业务验收。

**Markdown structural scope 语义（heading hierarchy，可观察 grammar semantics）**：
- Structural Slice：`### Slice <valid canonical Slice ID>` 开始一个 Slice structural scope。
- Structural Task：`#### <valid canonical Task ID>` 只能在该 Task 所属 active Slice 内开始 Task structural scope；valid Task declaration 在无 active Slice 时 → typed no-write。
- ordinary heading level 1–3 → exits current Task scope 与 current Slice scope；level 4 → exits current Task scope 但 preserves current Slice scope；level 5–6 → 不退出当前 structural scope。

**Malformed structural identity 必须 fail closed**：heading 明显声明 canonical structural identity 但 identity 不符合 canonical ID grammar → typed `invalid-derived-fact` / no-write，不得当作 explanatory prose 忽略。

**ordinary prose 与 execution semantics 的边界**：execution-semantic fields 只在 parser 位于拥有它们的 structural scope 内才被解释；Task/Slice scope 内 unsupported execution-semantic field → fail closed；structural scope 之外的解释性 Markdown prose 不是 execution-graph input。

**grammar detection 必须闭合**：exactly one supported execution-graph grammar must match；both/neither/duplicate graph/malformed structural identity/dangling dependency/dependency cycle/unsupported in-scope execution semantic/non-dependency `blocked_by` 均 typed no-write。retained legacy compatibility 不"尽量猜"。

**Plan 证明实体（PO / 独立 Seam / Coverage / Slice interface，canonical grammar 的 Markdown 实体面）**：证明实体以**带锚 Markdown 行**声明在 fenced 执行图之外；Markdown 地址（如 `po-s62-b-01` / `seam-s62-plan`）是实体可寻址 identity（实体 identity 的小写形式），Brain 派发只给 PO 编号指针，C / D / E 与 CV / SPV 以地址回读被接纳的 exact blob 取正文。

渲染（canonical grammar；`statement` / `consumes` / `produces` 为正文，其余为声明字段）：

```text
- <a id="po-…"></a>**PO-…**：<statement>。seam：`#seam-…`[ 与 `#seam-…`]；oracle：`<root-relative-ref>`[、…]；class：<assertion class>；owner：<task-id>。
- <a id="seam-…"></a>**SEAM-…**：既有依据 `<ref>`[…] <说明>。  |  新行为的设计依据为 `<ref>`[…] <说明>。
| Authority owner 分支 | Plan 义务 | kind |
|---|---|---|
| `<authority-owner-ref>`[、…]：<owner 分支说明> | PO-…[、PO-…] | <assertion kind> |
- **<slice-id>**：consumes <本 Slice 成立前提>；produces <对下游可见的可验证产出>[；消费者为 <…>]
```

规则：

- **Seam 是独立实体**：它有唯一地址与依据（既有行为 ⇒ 引用现有接口或现有测试 ref；新行为 ⇒ 设计理由的依据 ref），可被多条 PO 复用；PO 内复制 seam 定义不是合法实体（同一 seam 只有一个定义）。
- **PO 是一等实体**：`po_id` / `statement` / `seam`（地址指针，可多条）/ `oracle`（root-bound ref）/ `assertion_class` / `owner`（本 Plan 的真实 Task）；CV 逐条反驳、TDD 引用与 SPV 覆盖枚举共用这一基座。
- **Coverage 是 owner → Plan 的覆盖枚举**：owner 分支 ref → Plan 义务（PO 编号）→ assertion kind；SPV 用它做反向核对，非机器消费的 Plan 内部一致性不替代该方向。
- **Slice interface** 声明 `consumes` / `produces`；其后的 `消费者为 …` 是普通说明，不是声明字段。
- **Fail closed（以下均 typed `invalid-derived-fact` / no-write）**：地址与实体 identity 不一致、重复 identity、缺失声明字段、带地址的行不符合本 grammar、PO 引用未声明的 seam、Coverage 引用未声明的 PO、Slice interface 指向执行图未声明的 Slice、`owner` 不是同一 Plan 的 Task。
- **缺失即 absent（兼容）**：未声明这些实体的 accepted Plan（含 retained legacy grammar 与字段补齐前的历史 Plan）实体集为空、按原基线可读；新增实体不要求改写历史 Plan，也不回填、不猜测。

机器可解析字段声明（字段级定义唯一 owner 为本节；实现只 import / 派生，不保留第二份字段清单；`name=label` 表示该字段在 Plan 中的渲染标签与机器名不同）：

```text
plan_proof_entity_fields:
  proof_obligation: po_id, statement, seam, oracle, assertion_class=class, owner, anchor
  seam: seam_id, basis_kind, basis_refs, anchor
  coverage: authority_owner_refs, po_ids, kind
  slice_interface: slice, consumes, produces
```

**Compatibility 的边界（non-goals）**：不 rewrite accepted Plan、不创建新 `PLAN_ACCEPTANCE`、不因 Runtime upgrade 要求 Replan、不 migrate MES、不解释任意 historical Markdown、不引入另一套供新 Plan production 使用的 Planning grammar、不把 Runtime 变成 Planning parser。只有明确属于 retained legacy grammar 支持范围的 accepted Plan 适用；其他格式 → unsupported → fail closed。

<!-- proofloop:entity id="planning-acceptance-succession" kind="seam" -->
## planning-acceptance-succession：Plan acceptance 世代 succession

- **Planning generations are append-only and superseding:** 同一 (Stage, delivery cycle) 的 accepted Plan generations 经 `supersedes_plan_acceptance_ref` 形成链，唯一 tip 为 current generation。`resume` 不写新 generation；`replan` 在同一 cycle 追加 generation；`restart` 在同一 generation 下以 fresh Work identity 重建执行事实（Planning tuple 变化时先 `replan`）。历史 generation、support 与 downstream facts 都不被改写。
- **Current generation 判定**：current accepted generation = 该 (stage, cycle) cycle-bearing `plan_acceptance` chain 的唯一 tip；tip 不唯一、链损坏、predecessor 非当前 tip，或 downstream fact 绑到已有后继的那一代时，整个事务 atomic fail-closed（typed `AUTHORITY_GAP`，不授权执行），不使用 ref spelling、filename、timestamp、Git recency、插入顺序或 newest-wins 猜 current。单段 unit 与历史双载体经同一 exact reader 重建 PVR/PA 及关系；各代 support 完整且 succession 链合法时，同一 resolver 按 (stage, cycle) 选择唯一 PA tip。缺前驱、跨 scope、分支、循环、多 tip 或缺合法 support 一律按既有 typed 拒绝。载体形态见 `tech-spec/contracts.md` 2.2.2 与 9.1。
- **New NORMAL `PLANNING_VERIFICATION_RESULT` and `PLAN_ACCEPTANCE` facts 必须携带 stage-only `scope: { stage_id }`**；retained legacy planning fact 无该 scope 或 cycle ID 是 read-only history，不能选为 current。唯一 in-flight Stage 是唯一同 cycle stage-scoped planning/downstream candidate；零/多 candidate → `AUTHORITY_GAP`。
- **Field placement closed**：plan-bound NORMAL facts 把 `delivery_cycle_id` 放在 `plan_binding`；`project_ready` 顶层携带 `delivery_cycle_id` 并拒绝 `scope`/`work_id`/`result_ref`/`plan_binding`。
- **PVR/PA durable fact shape（NORMAL；受控持久化输出 shape，不是 Brain-facing request schema）**：pre-accept SPV 不要求 candidate 已 accepted；Brain 接纳新鲜 `PLAN_READY` 后授权一次 NORMAL Planning Evidence publish，以一个 unit 原子承载下列两个 durable fact 和唯一 support 边。唯一写权切换后，该 event 的正式物化唯一走受控 Evidence publish（`flow-evidence-owner`），MES `planning.acceptance` 公开 materialize 入口（bound 与 unbound 一律）在 durable write 前 typed 拒绝；下方 envelope 是 Evidence 发布/rebuild 派生的持久 shape，新 PVR/PA 不再作为 MES durable fact 落盘（retained 旧 facts 只读兼容）：

```yaml
fact_kind: planning_verification_result
fact_id: mes:fact:planning_verification_result:<identity>   # MES-derived replay-stable identity
schema_version: 2
created_by: brain
authority_refs: [<tech-spec-file>#<section/entity>, ...]   # from the sanctioned event binding
scope: { stage_id: <current Stage> }
work_id: mes:work:planning:<identity>   # MES-derived planning work identity
result_ref: mes:result:planning:<identity>   # MES-generated durable ref
verifier_role: stage-plan-verifier
action_token: <SPV dispatch token>
plan_binding:
  binding_stage: candidate
  candidate_plan_ref: <required pre-accept candidate Thin Plan ref>
  accepted_plan_ref: null
  verdict: PLAN_READY
  plan_digest: <64-hex candidate digest>
  delivery_cycle_id: <current delivery-cycle identity>
git_basis:   # present iff the sanctioned event binding carries a Git basis; durable shape is head-only
  head: <candidate verification HEAD/ref>
# branch / worktree 不属于 durable 形状：唯一持久载体（Evidence unit 闭集 family/subject/basis/
# facts/relations/provenance，basis 条目 ref/path/sha256 且 ref 为 40-hex commit）不承载二者，
# rebuild(unit) 也拿不到——不得在重建时注入占位值充数。规划验证的依据是 commit head。
```

约束：durable PVR 的 `candidate_plan_ref` 必填；`accepted_plan_ref` 必须存在且为 `null`，不得省略或提前填入 accepted ref；`result_ref` 由 Runtime 经受控发布及重建生成，首次 SPV reply 无需提供该持久引用。候选 Plan 的 `project_stage_map_ref` 与同一 candidate `git_basis.head` 构成被验证 current Stage Map entry 的重建 basis（重建失败 → typed blocker / `PLAN_GAP`，不得以 MES status 补全 Map basis）；Plan 或 Map 修订后默认由同一 SPV 在新 tuple 上做 bounded recheck，仅 reset 三条（`.agents/contracts/brain/automation/planning.md` §2.3）才要求 fresh full initial SPV。

```yaml
fact_kind: plan_acceptance
fact_id: mes:fact:plan_acceptance:<identity>   # MES-derived replay-stable identity
schema_version: 2
created_by: brain
authority_refs: [<tech-spec-file>#<section/entity>, ...]   # from the sanctioned event binding
scope: { stage_id: <current Stage> }
supersedes_plan_acceptance_ref: <predecessor generation fact id | null>   # fresh chain root = null
plan_binding:
  binding_stage: accepted
  accepted_plan_ref: <candidate_plan_ref promoted to accepted>
  source_candidate_plan_ref: <same candidate ref>
  verification_result_ref: <PLAN_READY planning verification result ref>
  plan_digest: <64-hex candidate digest>
  delivery_cycle_id: <same current delivery-cycle identity>
git_basis:   # present iff the sanctioned event binding carries a Git basis; durable shape is head-only
  head: <verified candidate basis>
# 同 PVR：branch / worktree 不在 durable 形状内，重建时不得注入占位值。
```

仅在 Brain 接纳当前候选的 fresh `PLAN_READY`，且结构化结果与已授权派发绑定一致后，唯一 Evidence owner 才能在同一 unit 物化 PVR 与 PA。`verification_result_ref` 由 Runtime 解析至该 unit 的 PVR，历史双载体仍依原独立 PVR 支撑。`FINDINGS`、`BLOCKED` 或 candidate revision 均不能提前创建 acceptance。accepted Plan binding 对 Execute / CV / Review 生效后，Execute 家族经 evidence_binding 精确消费同一 generation（MES 无 PA 拷贝）。
- **`FINDINGS` / `BLOCKED` 不产生 durable PVR/PA**：`planning.acceptance` semantic event 以 `verdict: PLAN_READY` 为前提，非 `PLAN_READY` 直接 typed no-write（不 materialize 任何 planning fact）；SPV 的 FINDINGS/BLOCKED 只是 evidence，durable disposition 只由 Brain 发起 `FINDING_DISPOSITION` 产生（`.agents/contracts/brain/automation/planning.md` §2.3）。
- durable PVR/PA 的字段名与条件以上方两段 YAML 为准；Machine equality seam（`envelope-planning-durable-shape.test.ts`）逐项断言真实 durable fact 字段集合与声明一致，legacy 字段不再出现在声明中。

- **PVR 是 verification evidence，不参与 current generation 选择**：它记录某个 candidate Plan ref + digest 在某个 Git/Authority basis 上的一次独立验证；同一 (stage, cycle, plan ref, digest) 允许存在多份 distinct PVR（例如 basis 变化后的 fresh re-verification）；只要每个 generation 的 `verification_result_ref` 精确解析到其 own `PLAN_READY` PVR 且 promotion equality（ref/digest/cycle）成立即可。
- **新 generation 绑定 fresh `PLAN_READY` PVR**：允许其 `accepted_plan_ref` 乃至 `plan_digest` 与前一 generation 相同（应由 fresh Authority/Git basis 上的独立验证支持）；generation 身份由链结构决定，不由 (ref, digest)、fingerprint、时间戳、插入顺序、Git recency 或 newest-wins 决定。retained pre-update 形态（携带 `delivery_cycle_id` 但不携带 predecessor 字段）是只读兼容 root：其自身 acceptance 保持有效并可作为其 own (stage, cycle) 链的 root，但不被 backfill / 改写 / 重新 emit；新写入的 cycle-bearing generation 必须携带该字段，half-new shape 无效而非猜测。无 cycle 的 legacy PVR/PA 保持 history-only，不进入任何 chain。
- **下游 plan-bound facts 保留其 own generation 的 `verification_result_ref` 与证据来源**：新提交必须属于当前授权 generation；旧 generation 的成果按 `outcome-recording-and-reuse` impact-based carry_forward，不改写、复制或自动失效。新 generation 的追加本身不要求重做未受影响成果；已由 legal terminal 关闭的 cycle 不接受新 generation，其它 Stage 不受影响。

<!-- proofloop:entity id="delivery-generation-semantics" kind="seam" -->
## delivery-generation-semantics：内部交付代次标识（非产品概念）

- **定位**：交付轮次不是产品概念，产品只认 Stage 与 `PROJECT_READY`。Runtime 需要一个稳定的内部标识来区分「已有 `PROJECT_READY` 对应的工作」与「其后的新变更」；该标识是内部交付代次（durable 字段名保持 `delivery_cycle_id` 以维持既有数据可读）。**该字段的退役属于独立的 Schema / Validator / Reader / Writer 与历史数据迁移，不属于 Stage 活跃工作集换代；两者不得合并实施**（Stage 归档也不得修改历史事实中的该字段）。它**不是**新的业务状态、阶段或流程概念，**不得**进入 PRD 叙述、用户可见的 status 输出、route 推导或 Gate 判定。
- 相关持久字段与绑定关系：

- `delivery_cycle_id` 是 Brain 在每次 NORMAL Propose 完成时生成的 opaque、稳定且同一 snapshot 内唯一的内部代次 identity（不对用户暴露）；candidate/accepted Plan binding、其 downstream Work/Task/Result/Finding/Git/Stage facts 与 `PROJECT_READY` 必须携带或继承同一 ID。ID 不由 pane、`actionToken`、时间戳、Git HEAD 或 fact insertion order 派生；相同 `planned_stage_ids` 的不同 ID 仍是不同 terminal。
- 换代次不伪装决策已解决（未解决的用户决策**不因代次切换而从项目完成判定中消失**）；历史代次的 condition 不计入新代次的 current 计数，但仍是项目范围内未闭合的用户决策。同代次 `resume / replan / restart` 改变当前执行安排或 planning generation，不改变真实历史；未受影响成果按 execution owner 的复用规则处理。

<!-- proofloop:entity id="accepted-plan-execution-graph-reader" kind="seam" -->
## accepted-plan-execution-graph-reader：accepted Plan execution-graph reader ownership

- Runtime 拥有一个 accepted-Plan reader：从 accepted generation 的 exact Git-basis blob 机械重建 execution graph（canonical 或 retained legacy grammar，见 `accepted-plan-machine-read`），保持结构身份、顺序、依赖、`blocked_by` 与 obligation 分类。
- **Non-responsibility**：不执行业务验收、不解释 Planning reasoning prose、不自行决定出手/重试、不读取 current worktree 文件替代 accepted blob、不把 candidate 当 accepted。
- Brain 准备 Stage Review 时 fresh-read current accepted Plan，经本 reader 取 exact accepted Plan blob / digest 对应的 graph；不以 Brain 记忆或 caller 提供的子集代替。

<!-- proofloop:entity id="flow-evidence-planning-pointer" kind="seam" -->
## flow-evidence-planning-pointer：Planning 正式结果的 Evidence 来源

Planning 的正式结果（PVR/PA 发布、acceptance generation 的正式支持与 HR A4 target）以非 Execute Flow Evidence unit 发布/读取，唯一 owner 是 `.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner`；本文件的 `planning-acceptance-succession`、`accepted-plan-machine-read` 与 `accepted-plan-execution-graph-reader` 继续唯一持有 succession/currentness/machine-read 判定规则，Evidence units 只是受控持久介质——不改变 MES planning facts、不引入第二 generation/currentness 算法、不把 Evidence 派生关系写回 MES。