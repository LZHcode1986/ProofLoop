# Framework Planning Owner（`.agents/contracts/framework/planning.md`）

Framework Owner 迁移方案 §3.1 产物。本文件是 **Thin Plan / Slice-Task execution graph / obligation / accepted-Plan machine-read / Plan generation succession** 的唯一 normative owner（Framework Owner 迁移引用清单 §3.7 迁移目标）。产品 `tech-spec/*` 只保留 requirement / traceability + pointer，不复制本文件机器语义正文。entity marker 语义按 `authority-entity-markers.md`（scope 已含 framework/**）。

---

<!-- proofloop:entity id="thin-plan-machine-contract" kind="seam" -->
## thin-plan-machine-contract：Thin Plan 机器契约

Thin Plan 只保存 current Stage 的 planning/execution facts，并引用 Project Stage Map current entry（不复制 Map 正文）；candidate Thin Plan 在 Brain 接纳 `PLAN_ACCEPTANCE` 前是 candidate（创建前可 nullable）。`PLAN_READY` 后 Brain 经 MES operational transaction layer materialize `PLANNING_VERIFICATION_RESULT(candidate_plan_ref, accepted_plan_ref: null)` 与 `PLAN_ACCEPTANCE`，accepted Thin Plan 才成为 execution instruction。

```yaml
stage: <stage-id>
project_stage_map_ref: <delivery/project-stage-map.md#<stage-entry>>
slices:
  - slice: <slice-id>
    goal: <slice-goal>
    depends_on: [<slice-id>, ...]
    tasks:
      - task: <task-id>
        goal: <task-goal>
        semantic_scope: <bounded description>
        code_anchors: [<root-relative-ref>, ...]
        verification_refs: [<root-relative-ref>, ...]
        done: <done condition>
        stop: <stop condition>
        obligation_state: IMPLEMENTATION_MISSING | EXISTING_SEAM   # closed; default IMPLEMENTATION_MISSING
        # task 级 execution-graph fields（本 owner 唯一规范）：
        # dependencies = 前置 Task identity 闭集（canonical task-id、无重复、可空 []）；
        # blocked_by = optional ⊆ dependencies；blocked_by 只允许指向本 task 的真实 dependency，
        # 非依赖 blocked_by 属 malformed execution-graph input → fail closed
        dependencies: [<task-id>, ...]
        blocked_by: [<task-id>, ...]   # optional; ⊆ dependencies; default []
    authority_refs: [<tech-spec-file>#<section/entity>, ...]
```

规则：
- 不复制 canonical Authority 正文；不承载 Receipt/Gate 或 mutable execution state。
- `obligation_state` 是 Task 级闭集：`IMPLEMENTATION_MISSING`（默认；需要新的实现/验证工作）或 `EXISTING_SEAM`（该 obligation 由 current snapshot 的既有实现满足）。`EXISTING_SEAM` 必须同时给出可机器复核的 seam（`verification_refs` 的 test/spec/contract ref 与独立 expected result），并在 candidate Git basis 上由 fresh SPV 复核、在 final Stage Review 的 Outcome 轴对 integrated snapshot 重新证明。把需要新实现的工作标为 `EXISTING_SEAM`、或缺少可复核 seam，属伪造 → `PLAN_GAP`（不是 `AUTHORITY_GAP`）。
- Task 级 closure 是 Planning 的语义义务（不新增 Plan schema 字段）：每个 Task 必须自足——local closure（goal / semantic scope / code anchors / done & stop）、verification closure（可独立复核的 verification refs 与 oracle）与 future-HOW independence（只凭 Slice goal + 共享 context + 当前 Task + 已接纳 predecessor outputs + bound Authority + code reality 即可正确实现并验证）；SPV 必须显式反证 future-HOW independence，不成立即 `PLAN_GAP`。Task 边界不得机械切碎自然 TDD（RED → implementation → GREEN 属同一个 Task 的 HOW），也不得把需要 future Task body 才能正确实现的 obligation 留在当前 Task。
- **candidate Plan 的写作纪律**：candidate Thin Plan 不写易过期的运行观察（「当前全绿」「未发生变化」「第几代」「已在 X 提交」），需要结论时引用准确 basis 或计算来源；不以占位符、TODO、「见代码」充当实现内容；已 accepted 的历史 Plan 正文冻结，不借后续批次批量清理。
- **shared defaults 的单一 owner**：shared 约束与默认值的声明位置、适用范围与继承规则由 `.agents/skills/worker/references/worker-template.md` 持有一次，Plan 只引用不复制；未声明默认值不得由 Brain/Planner 临时补写，冲突时不 silent prefer。
- **来源可复核**：Plan 里被下游消费的每条静态义务（goal / scope / verification 与 oracle / done 与 stop / skills）都必须能在 Plan 结构范围或绑定的 Stage Map 条目中被精确定位；无法定位即 Planning 缺口，不以 schema 通过或文字一致替代。
- `project_stage_map_ref` 是 current Stage 对 `delivery/project-stage-map.md` 对应 entry 的稳定 ref（canonical file + stage entry）。Map 内容版本由同一 candidate `git_basis.head` 绑定，Thin Plan 不复制 Map 正文，默认不新增独立 Map digest / MES fact。SPV / Brain 以 ref + candidate Git basis 重建被验证的 Map entry（重建失败见 runtime owner 的 fail-closed 规则）。

<!-- proofloop:entity id="project-stage-map-contract" kind="seam" -->
## project-stage-map-contract：Project Stage Map 契约

Project Stage Map 是 project-level Rolling-Wave Planning 的唯一 active map：

```text
canonical path: delivery/project-stage-map.md
writer: Planner only（`planner` Role Skill MAP CHECK）
readers: Brain / Planner / SPV；Execute 仅在需要 project-level ref 时只读
content: Stage id / depends_on / goal / entry criteria / Technical Authority refs（tech-spec-only）
persistence: Git-tracked execution-owned planning artifact
operational state: MES owns it（Map 不缓存 operational readiness，不承担
                    Stage composition / next-stage decision）
```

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
- **existing verification impact trace**：Planner 不能只找新的目标测试文件，还必须定向检查本次 behavior change 必然影响的 existing regression fixtures / verification seams；沿当前行为影响链 bounded trace，不变成 repo-wide test scan；受影响的已有 fixture 必须落入某个 Task scope 或显式暴露为缺口。
- **Existing Plan/test patterns 是 code-reality evidence，不是 Planning authority 或自动 precedent**：旧 pattern 必须重新通过 current Authority + current Skill + current code reality + current verification-seam validity 才能沿用。

- **candidate-basis 实际 seam 复核的隔离验证边界（单一权威）**：`EXISTING_SEAM` 的 candidate-basis 实际复核允许 SPV 在独立的一次性验证 fixture/sandbox 内，对 exact candidate code/basis 真实执行已声明 seam：fixture 自身的 Git 状态与内部 worktree/common metadata（fixture 可含独立 Git repo/worktree，并可在其内经当前公共机械 CLI/seam 模拟 fixture-local `boundary close`/commit/ref——这些只是隔离 policy 下的 fixture-local 模拟操作，绝不建立实际被验证 project 的 candidate 或 operational boundary）、对候选代码的 Runtime/MES 测试调用、当前公共机械 CLI 调用，以及读取 fixture 局部结果的子进程 readback；不得从 candidate prose 或 legacy CLI 推断命令。无副作用的 static/pure 与只读 candidate/dependency/env 访问不要求 fixture，也不受本边界限制。隔离前置：执行前检查目标 test/helper/entry 的实际副作用；任何写都不能经 alias/env/subprocess 逃出已建立的 disposable 验证范围；fixture 不得与真实 project/lane repository 共享 common Git metadata；真实 project/lane repository、真实 MES/delivery、Authority/Plan/Map/Evidence/config/permission 与真实外部资源的一切直接/间接写一律禁止——临时路径或事后字节恢复本身不构成安全证明；普通只读 candidate/dependency/env 访问允许。fixture 身份无法先证或必要真实 root 副作用不可避免时，验证者在任何 mutation 前返回 typed blocker（不 quiet skip/PASS、不跑 blanket test glob、不生成 canonical build/test artifacts）。fixture 模拟 facts/refs/acceptance 不得冒充或复制为真实 project 的 operational/source identity、Work/Task/Result/Git/PVR/PA/Stage 事实或 Receipt/admission authority；合法 test observation 可支持独立 Role 自己的 Result（如 SPV verdict/evidence），正式 project materialization 仍仅由 canonical owner（project Git 写边界唯一 Runtime owner、`artifact-archive` 唯一例外等）执行。本边界仅授权 SPV 这一有界 fixture 例外，不授予其他 Role 任何新权限，也不授权生产修复；不改变 `EXISTING_SEAM` 的 actual rerun / 独立 oracle 与 fresh full initial 要求。Skill/template/机械 Git Contract 只引用本规则，不重复定义分歧政策。

<!-- proofloop:entity id="accepted-plan-machine-read" kind="seam" -->
## accepted-plan-machine-read：accepted Plan machine-read 与 retained legacy 兼容（唯一 owner）

本 entity 是 accepted Plan machine-readable format 与 retained legacy read compatibility 的**唯一规范 owner**。

**A. 当前/新 Plan authoring contract（不因此变化）**：Planner 新产出的 Thin Plan 仍遵循 `thin-plan-machine-contract` canonical schema。retained legacy compatibility **不建立第二套当前 Plan authoring schema**，不授权创建新的 legacy-form Plan。

**B. retained accepted legacy Plan read compatibility（只读）**：对已经合法 `PLAN_ACCEPTANCE` 的历史/存量 accepted Plan，Runtime 允许在不修改 Plan、不重新 SPV、不重新 acceptance 的情况下，从该 accepted generation 的 exact Git-basis blob 机械重建 execution graph，只要它匹配本 entity 明确支持的 retained legacy grammar。只服务"已 accepted Plan 在 Runtime upgrade 后仍可机械读取"。

**Reader 输入边界（闭集）**：输入是可从可靠接纳依据证明的 current accepted Plan identity，其 `accepted_plan_ref`、exact Plan-text `git_basis.head` 与 `plan_digest` 必须唯一、可重读且匹配；读取 exact accepted Git blob，校验 `SHA-256(blob bytes) == plan_digest`。可信 MES records 参与来源/冲突核对，但非关键 relation/projection 未补齐不是独立许可条件。关键接纳来源或 current authorization 不可证明、可靠来源冲突/真实 generation 歧义均暂停相关输入；不得读取 current worktree 文件替代、接受预解析 graph/trusted graph digest、按 filename/newest commit/order 猜 Plan，或把 candidate/narrative 当 accepted。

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

**Compatibility 的边界（non-goals）**：不 rewrite accepted Plan、不创建新 `PLAN_ACCEPTANCE`、不因 Runtime upgrade 要求 Replan、不 migrate MES、不解释任意 historical Markdown、不引入另一套供新 Plan production 使用的 Planning grammar、不把 Runtime 变成 Planning parser。只有明确属于 retained legacy grammar 支持范围的 accepted Plan 适用；其他格式 → unsupported → fail closed。

<!-- proofloop:entity id="planning-acceptance-succession" kind="seam" -->
## planning-acceptance-succession：Plan acceptance 世代 succession

- **Planning generations are append-only and superseding:** 同一 (Stage, delivery cycle) 的 accepted Plan generations 经 `supersedes_plan_acceptance_ref` 形成链，唯一 tip 为 current generation。`resume` 不写新 generation；`replan` 在同一 cycle 追加 generation；`restart` 在同一 generation 下以 fresh Work identity 重建执行事实（Planning tuple 变化时先 `replan`）。历史 generation、support 与 downstream facts 都不被改写。
- **Current generation 判定**：current accepted generation = 该 (stage, cycle) cycle-bearing `plan_acceptance` chain 的唯一 tip；tip 不唯一、链损坏、predecessor 非当前 tip，或 downstream fact 绑到已有后继的那一代时，整个事务 atomic fail-closed（typed `AUTHORITY_GAP`，不授权执行），不使用 ref spelling、filename、timestamp、Git recency、插入顺序或 newest-wins 猜 current。
- **New NORMAL `PLANNING_VERIFICATION_RESULT` and `PLAN_ACCEPTANCE` facts 必须携带 stage-only `scope: { stage_id }`**；retained legacy planning fact 无该 scope 或 cycle ID 是 read-only history，不能选为 current。唯一 in-flight Stage 是唯一同 cycle stage-scoped planning/downstream candidate；零/多 candidate → `AUTHORITY_GAP`。
- **Field placement closed**：plan-bound NORMAL facts 把 `delivery_cycle_id` 放在 `plan_binding`；`project_ready` 顶层携带 `delivery_cycle_id` 并拒绝 `scope`/`work_id`/`result_ref`/`plan_binding`。
- **PVR/PA durable fact shape（NORMAL；受控持久化输出 shape，不是 Brain-facing request schema）**：pre-accept SPV 不要求 candidate 已 accepted；Brain 接纳 SPV reply 后只授权一个 bounded semantic planning event。唯一写权切换后，该 event 的正式物化唯一走受控 Evidence publish（`flow-evidence-owner`），MES `planning.acceptance` 公开 materialize 入口（bound 与 unbound 一律）在 durable write 前 typed 拒绝；下方 envelope 是 Evidence 发布/rebuild 派生的持久 shape，新 PVR/PA 不再作为 MES durable fact 落盘（retained 旧 facts 只读兼容）：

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
git_basis:   # present iff the sanctioned event binding carries a Git basis (closed MesGitBasis shape)
  head: <candidate verification HEAD/ref>
  branch: <stage branch>
  worktree: <root-relative worktree>
```

约束：durable PVR 的 `candidate_plan_ref` 必填；`accepted_plan_ref` 必须存在且为 `null`，不得省略或提前填入 accepted ref；`result_ref` 由 MES materializer 在 Brain 接纳 SPV reply 后生成，不是 SPV launch prerequisite 或 Brain 预组装字段。候选 Plan 的 `project_stage_map_ref` 与同一 candidate `git_basis.head` 构成被验证 current Stage Map entry 的重建 basis（重建失败 → typed blocker / `PLAN_GAP`，不得以 MES status 补全 Map basis）；Plan 或 Map material revision 都要求新 tuple 上 fresh full initial SPV。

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
git_basis:   # present iff the sanctioned event binding carries a Git basis (closed MesGitBasis shape)
  head: <verified candidate basis>
  branch: <stage branch>
  worktree: <root-relative worktree>
```

只有上一条 `PLANNING_VERIFICATION_RESULT.verdict = PLAN_READY` 时 Brain 才能发布 `PLAN_ACCEPTANCE`（经唯一 Evidence owner）；`FINDINGS`、`BLOCKED` 或 candidate revision 均不能提前创建 acceptance。accepted Plan binding 对 Execute / CV / Review 生效后，Execute 家族经 evidence_binding 精确消费同一 generation（MES 无 PA 拷贝）。
- **`FINDINGS` / `BLOCKED` 不产生 durable PVR/PA**：`planning.acceptance` semantic event 以 `verdict: PLAN_READY` 为前提，非 `PLAN_READY` 直接 typed no-write（不 materialize 任何 planning fact）；SPV 的 FINDINGS/BLOCKED 只是 evidence，durable disposition 只由 Brain 发起 `FINDING_DISPOSITION` 产生（`.agents/contracts/brain/planning.md` §2.3）。
- durable PVR/PA 的字段名与条件以上方两段 YAML 为准；Machine equality seam（`envelope-planning-durable-shape.test.ts`）逐项断言真实 durable fact 字段集合与声明一致，legacy 字段不再出现在声明中。

- **PVR 是 verification evidence，不参与 current generation 选择**：它记录某个 candidate Plan ref + digest 在某个 Git/Authority basis 上的一次独立验证；同一 (stage, cycle, plan ref, digest) 允许存在多份 distinct PVR（例如 basis 变化后的 fresh re-verification）；只要每个 generation 的 `verification_result_ref` 精确解析到其 own `PLAN_READY` PVR 且 promotion equality（ref/digest/cycle）成立即可。
- **新 generation 绑定 fresh `PLAN_READY` PVR**：允许其 `accepted_plan_ref` 乃至 `plan_digest` 与前一 generation 相同（应由 fresh Authority/Git basis 上的独立验证支持）；generation 身份由链结构决定，不由 (ref, digest)、fingerprint、时间戳、插入顺序、Git recency 或 newest-wins 决定。retained pre-update 形态（携带 `delivery_cycle_id` 但不携带 predecessor 字段）是只读兼容 root：其自身 acceptance 保持有效并可作为其 own (stage, cycle) 链的 root，但不被 backfill / 改写 / 重新 emit；新写入的 cycle-bearing generation 必须携带该字段，half-new shape 无效而非猜测。无 cycle 的 legacy PVR/PA 保持 history-only，不进入任何 chain。
- **下游 plan-bound facts 保留其 own generation 的 `verification_result_ref` 与证据来源**：新提交必须属于当前授权 generation；旧 generation 的成果按 `outcome-recording-and-reuse` impact-based carry_forward，不改写、复制或自动失效。新 generation 的追加本身不要求重做未受影响成果；已由 legal terminal 关闭的 cycle 不接受新 generation，其它 Stage 不受影响。

<!-- proofloop:entity id="delivery-cycle-semantics" kind="seam" -->
## delivery-cycle-semantics：delivery cycle 语义

- `delivery_cycle_id` 是 Brain 在每次 NORMAL Propose 完成时生成的 opaque、稳定且同一 snapshot 内唯一的 cycle identity；candidate/accepted Plan binding、其 downstream Work/Task/Result/Finding/Git/Stage facts 与 `PROJECT_READY` 必须携带或继承同一 ID。ID 不由 pane、`actionToken`、时间戳、Git HEAD 或 fact insertion order 派生；相同 `planned_stage_ids` 的不同 ID 仍是不同 terminal。
- 换 cycle 不伪装决策已解决；历史 cycle 的 condition 不计入新 cycle current counter。同 cycle `resume / replan / restart` 改变当前执行安排或 planning generation，不改变真实历史；未受影响成果按 execution owner 的复用规则处理。

<!-- proofloop:entity id="accepted-plan-execution-graph-reader" kind="seam" -->
## accepted-plan-execution-graph-reader：accepted Plan execution-graph reader ownership

- Runtime 拥有一个 accepted-Plan reader：从 accepted generation 的 exact Git-basis blob 机械重建 execution graph（canonical 或 retained legacy grammar，见 `accepted-plan-machine-read`），保持结构身份、顺序、依赖、`blocked_by` 与 obligation 分类。
- **Non-responsibility**：不执行业务验收、不解释 Planning reasoning prose、不自行决定出手/重试、不读取 current worktree 文件替代 accepted blob、不把 candidate 当 accepted。
- Brain 准备 Stage Review 时 fresh-read current accepted Plan，经本 reader 取 exact accepted Plan blob / digest 对应的 graph；不以 Brain 记忆或 caller 提供的子集代替。

<!-- proofloop:entity id="flow-evidence-planning-pointer" kind="seam" -->
## flow-evidence-planning-pointer：Planning 正式结果的 Evidence 来源

Planning 的正式结果（PVR/PA 发布、acceptance generation 的正式支持与 HR A4 target）以非 Execute Flow Evidence unit 发布/读取，唯一 owner 是 `.agents/contracts/framework/runtime.md#/entities/flow-evidence-owner`；本文件的 `planning-acceptance-succession`、`accepted-plan-machine-read` 与 `accepted-plan-execution-graph-reader` 继续唯一持有 succession/currentness/machine-read 判定规则，Evidence units 只是受控持久介质——不改变 MES planning facts、不引入第二 generation/currentness 算法、不把 Evidence 派生关系写回 MES。