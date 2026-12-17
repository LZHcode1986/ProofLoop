# Stage Plan Verifier Dispatch Template

本模板是 SPV dispatch packet、Result schema 与必要 binding 的唯一事实源，供 Planning flow 的
本模板是 SPV dispatch packet、Result schema 与必要 binding 的唯一事实源，供 Planning flow 的
Planning Flow Contract（`.agents/contracts/brain/automation/planning.md`）为 Brain 直接调度 `stage-plan-verifier`（SPV）使用。
SPV 是 review-loop Role，Brain 以 `role_skill/config_agent = stage-plan-verifier` 经 Herdr Link configured start 启动；
`planning` 仅表示 Planning caller（Planning Flow Contract）。独立审查 procedure（验证顺序、challenge 方法、结果纪律）唯一来源是
`.agents/skills/stage-plan-verifier/SKILL.md`；本模板统一以 Skill pointer 引用，不形成第二方法源，
也不教 Planner 如何修复或生成 producer instruction。
SPV 是只读的独立 falsifier，对按 `execution_mode` 绑定的 pre-accept candidate Thin Plan（三种 mode 均尚未被 Brain 接纳）做全量 structural closure 与高风险 edge counterexample challenge。
它不重做第二遍完整 Planning，不调用任何旧 CLI，不写 Receipt/Manifest/Evidence。

## 调度包

以下 fenced 块是 `spv_dispatch` packet 字段闭集、大小写、必填与条件的 **machine-consumed canonical 声明（唯一 owner）**；`git_basis` / `scope` 为闭集嵌套对象，`out_of_scope` 为字符串列表。Runtime 同源入口 `packages/runtime/src/envelope/spv-result.ts` 的 `SPV_DISPATCH_FIELDS` / `SPV_DISPATCH_GIT_BASIS_FIELDS` / `SPV_DISPATCH_SCOPE_FIELDS` 与该块逐项相等，且不新增块外字段。

```yaml
execution_mode: NORMAL | RECOVERY_REBASELINE
target_agent: stage-plan-verifier
caller: brain
stage_id: <stage-id>
project_root: <canonical-trust-root>
project_stage_map_ref: <delivery/project-stage-map.md#<stage-entry>>   # current Stage Map entry；candidate Plan 与 Map entry 处于同一 candidate Git basis；Map 正文不复制进 packet
candidate_plan_ref: <NORMAL/RECOVERY_REBASELINE=root-relative-candidate-Thin-Plan-ref（pre-accept、尚未接纳）>
prd_refs: [<PRD.md#section>]                         # handoff verification refs：SPV 只读 PRD，验证 relevant PRD intent 已被 current tech-spec 完整表达；PRD 不作 downstream basis
authority_refs: [<tech-spec-file>#<section/entity>]  # Technical Authority refs（tech-spec-only）：downstream verification basis
code_reality_refs: []
actionToken: <current-dispatch-token>
git_basis:  # closed nested object {head, branch}
  head: <NORMAL/RECOVERY_REBASELINE=current recovery-Git-HEAD>
  branch: <stage-branch>
scope:  # closed nested object {stage, candidate_only}
  stage: <stage-id>
  candidate_only: true
out_of_scope:
  - implementation
  - checkbox/status edits
  - Evidence edits
  - Receipt writes
  - 任何旧 CLI / 真实 Runtime admission
expected_result: PLAN_READY
```

Map-only 分支（`expected_result: MAP_READY`）：字段闭集同上，差异恰三处——`candidate_plan_ref` 必须为 `null`；`expected_result` 为 `MAP_READY`；`stage_id` 取 Planner 选定的首个 canonical Stage，`scope.stage` 同值，`scope.candidate_only: true` 只表示只读审查该候选 Map，**不把覆盖范围限制为单个 Stage**。Map 变更后重审用更新的真实 basis，不复用旧 verdict。

## 必需输入（binding）

packet 只携带稳定 ref；被验证的 Plan/Map/Authority/Git exact basis 由 SPV 按 ref 重读实体，
正文不复制进 packet：

- canonical trust root 与 candidate Thin Plan 路径；
- `project_stage_map_ref`（`delivery/project-stage-map.md#<stage-entry>`）：candidate Plan 引用的
  current Stage Map entry，与 candidate Plan 处于同一 candidate Git basis；Map 正文不复制进
  packet，SPV 按 ref + Git basis 重建 entry；
- PRD ref(s)（仅 handoff verification）：SPV 只读 PRD，验证 relevant PRD intent 已被 current tech-spec 完整表达；PRD 不作 downstream basis，不进入 candidate Plan/Map 的 `authority_refs`；
- Technical Authority refs（`tech-spec/architecture.md` / `tech-spec/contracts.md` / `tech-spec/acceptance.md` + section/entity）：downstream verification basis；candidate Plan/Map 的 `authority_refs` 只指向 tech-spec Pack；
- code-reality refs：被引用的模块/文件/数据流位置，用于 counterexample challenge；
- 当前 Git HEAD 与 stage branch 作为 verification basis；
- candidate-only scope 与 out-of-scope；
- expected result。

binding 按 `execution_mode` 判别，三种 mode 都验证 pre-accept candidate Thin Plan：

- `NORMAL`：使用 root-relative candidate Thin Plan ref（尚未接纳，不得误标为 accepted）；SPV reply 由 Brain 接纳并授权为 bounded planning Evidence publish（flow-evidence-owner），durable `result_ref` 由 Evidence publish 从 canonical relation 产生，不作为 pre-accept 输入。
- `RECOVERY_REBASELINE`：仅在 `MES_RECOVERY_REQUIRED`、exact pre-image branch 已被 forensic/audit 证伪且 Technical Authority recovery contract 已 current 时合法；使用 recovery-aware candidate Thin Plan + current Map/Authority/Git exact tuple，不读取或声称 current NORMAL MES scope/work/result，`PLAN_READY` 只是 recovery evidence，baseline 写入前不产生 `PLANNING_VERIFICATION_RESULT` / `PLAN_ACCEPTANCE`。
- Result binding 按 mode 显式：`NORMAL` 是 pre-accept `PLANNING_VERIFICATION_RESULT` Link reply，由 Brain 接纳 `PLAN_READY` 后按 Planning Flow Contract 授权受控合一发布；`RECOVERY_REBASELINE` 是结构化 Link evidence，`PLAN_READY` 在 maintenance/recovery closure 前不写 MES。各 mode 下 SPV 都全程 read-only。
- 本模型无 Manifest/Evidence skeleton/Receipt/admission；SPV 输入不需要任何 digest helper 或
  Runtime admission Receipt。缺任一输入、ref 无法解析或 scope 不闭合时返回 `BLOCKED`，不降级为猜测。
- MES writer incident 的 packet / mode entry 判据读 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「故障影响」及 `.agents/contracts/brain/automation/runtime.md#/entities/mes-integrity-recovery-branch`（非 phase）；public status 不能作为 authorization / binding 来源。Authority-defined remediation/recovery candidate 输入须具备 current maintenance/recovery exact tuple（current Authority + exact Git basis + frozen snapshot SHA-256/fact count + forensic/audit refs）；缺失、过期或 binding 不一致返回 `BLOCKED`。

## 验证（只读、独立）

SPV 独立初审顺序与 challenge 方法的唯一来源是 `.agents/skills/stage-plan-verifier/SKILL.md`；
本模板不承载第二套审查 procedure，只保留与 packet/Result 绑定的必要规则：

- SPV 的 exact tuple：candidate Plan + `project_stage_map_ref` 引用的 current Stage Map entry
  （同一 candidate Git basis）+ canonical Authority verification basis + exact candidate Git
  tuple。SPV 的 exact tuple 绑定不受 Planner 侧 semantic currentness 影响：Planner 绑定是否仍有效，不改变 SPV 对**当前完整 tuple 新出具结论**的要求（实例可复用）；不复用旧 verdict。
- 任何 Plan 或 Map 修订，或 Plan/Map/Authority/Git tuple 任一要素变化，都必须在新 tuple 上
  重新验证：**默认由同一 SPV 做 bounded recheck**（可重开任意检查面、不得只核差异、结论须
  新出具）；仅 reset 三条（`.agents/contracts/brain/automation/planning.md` §2.3）⇒ fresh full initial。
- future Thin Plan shape 下，Task 级只保留 task-specific facts，共享 protected/forbidden scope 与
  机械 metadata 提升为 Stage/Slice 级默认；SPV 仍逐 Task 验证 task-specific `code_paths`/`test_paths`
  各自可空、合并非空（owner：`tech-spec/contracts.md` 4.1）、root-bound、无 forbidden overlap，且 candidate Plan 正文不含 mutable acceptance/progress
  state。
- 被验证的 Plan 来源按 `execution_mode`（见上文必需输入）；SPV 对三种 mode 都全程 read-only：
  不修改 Plan、Map、Authority、Evidence 或 canonical/common repository 的 Git。

- `EXISTING_SEAM` candidate-basis actual seam 复核的隔离验证 fixture 边界（fixture 局部 Git、对 exact candidate code/basis 的 Runtime/MES 测试调用、当前公共机械 CLI 与子进程 readback 的允许及隔离前置）是单一权威规则，位于 `.agents/contracts/brain/automation/planning-owner.md#/entities/verification-validity-criterion`；本模板只引用、不重复定义。fixture 结果仅实验观察，不写 project 的 Work/Task/Result/Git/PVR/PA/Stage 事实或 admission authority。
- handoff closure：candidate Plan 的 Stage Goal/Scope 可从 current Map + tech-spec 建立；relevant PRD intent 已被 current tech-spec 完整表达，且 grounded current code/runtime 不反证该 Technical Authority（缺失/矛盾/反证 → `AUTHORITY_GAP`）；Plan/Map 只把 tech-spec refs 带入 downstream，不把 PRD-only obligation 偷渡成 execution requirement；SPV 不输出 producer implementation HOW。
- 候选结构：用公开只读 `validateCandidatePlanStructure` 核对 exact candidate blob；Task 级 `dependencies`/`blocked_by` 声明（含显式空表、旧语法）与 Slice `depends_on` 的悬空/自依赖/环均为 `PLAN_GAP`；新 Plan 的跨 Slice 依赖只写在消费方 Slice 的 `depends_on`。
- 真实依赖反查：从每个消费义务反查实际生产方（producer Task / Slice），遗漏真实 Slice 前置、无法指出实际产出的依赖边、以及必须等未来 Task 才能闭合的分解均为 `PLAN_GAP`；结构可机判的 Slice `depends_on` 悬空/自依赖/环由公开校验入口核对，真实产出依赖与 Task 自足性由 SPV 独立复核。
## Result envelope

```yaml
execution_mode: NORMAL | RECOVERY_REBASELINE
actionToken: <current-dispatch-token>
verdict: PLAN_READY | FINDINGS | BLOCKED
stage_id: <stage-id>
candidate_plan_ref: <NORMAL/RECOVERY_REBASELINE=root-relative-candidate-Thin-Plan-ref（pre-accept）>
project_stage_map_ref: <delivery/project-stage-map.md#<stage-entry>>   # 被验证的 current Stage Map entry（同一 candidate Git basis）；供 Brain 重建 Map basis
accepted_plan_ref: null
prd_refs: [<PRD.md#section>]                         # handoff verification refs（SPV 只读，不作 downstream basis）
authority_refs: [<tech-spec-file>#<section/entity>, ...]  # Technical Authority refs（tech-spec-only）
git_basis:
  head: <NORMAL/RECOVERY_REBASELINE=current recovery-Git-HEAD>
resultRef: <首次合法提交必须省略（不预构不存在的 durable 输出，避免循环依赖）；NORMAL=受控 Planning unit 发布后返回的 PVR 引用；RECOVERY_REBASELINE=在 baseline 前 omitted>
claimed_route_code: PLAN_GAP | AUTHORITY_GAP | TECHNICAL_UNKNOWN | RUNTIME_BLOCKER | null
summary: <non-empty-summary>
# --- FINDINGS/BLOCKED 必填条件字段（非成功扩展；PLAN_READY 不携带）---
subtype: <specific-subtype>
finding_id: <id | none>
affected_stage: <stage-id>
affected_outcomes: []
affected_artifacts: []
affected_plan_entities: []
evidence: <description>
reason: <description>
suggested_owner: Brain | planner | User
invalidation_scope: []
resume_target:
  owner: Brain | planner | User
  phase: STAGE_PLANNING | AUTHORITY_READINESS | RECOVERY_OR_EXCEPTION
  stage: <stage-id | none>
```

Map-only Result：以 `candidate_plan_ref: null` 判别。必填 `execution_mode / actionToken / verdict / stage_id / candidate_plan_ref / project_stage_map_ref / accepted_plan_ref / prd_refs / authority_refs / git_basis{head} / claimed_route_code / summary`；`verdict` 闭集 `MAP_READY | FINDINGS | BLOCKED`（不得用 `PLAN_READY`）；`MAP_READY` ⇒ `claimed_route_code: null` 且不带非成功条件字段；`FINDINGS` / `BLOCKED` 的条件字段与 `claimed_route_code` 闭集沿用 Plan 分支；`resultRef` 禁止出现。Map Result 是 evidence-only：不改写 Map、不输出 producer instruction、不发布 PVR、不生成 durable finding，也不替代候选 Plan 的 fresh full SPV。

- 机械接口：SPV Result 的发送前构造与接收端校验经 `packages/runtime/src/envelope/spv-result.ts` 同源入口（同一 schema 驱动 construct/validate）；**发送内容 = 该同源 construct 通过同一 validate 的那一份裸单行 JSON 对象本身**，不含 `kind`，不得再用 `{kind, payload}`、CLI result envelope 或 `herdr-link/1` 传输信封包裹（传输信封由 Herdr Link 自行添加）；`summary` 等单行字段沿用既有校验。上方「Result envelope」canonical 声明是该入口的唯一 schema owner，本模板不复制第二份字段清单，字段语义不变。SPV FINDINGS/BLOCKED 路径：raw finding 只是 evidence、由 Brain 裁决/Replan，SPV 不产生 durable finding（见 Planning Flow Contract `.agents/contracts/brain/automation/planning.md` §2.3）。
## claimed_route_code 语义

- `PLAN_GAP`：Plan 自身缺口（Plan 与 Map 不一致、缺必填字段、路径冲突或不可行假设）。
- `AUTHORITY_GAP`：Product intent → Technical Authority → grounded reality handoff failure（PRD requirement 在 tech-spec 缺失/矛盾，或 unchanged Product intent 下 current code/runtime 反证/证明 Authority 不足且需要 canonical update），不是通用“不确定”错误。
- candidate Plan 自己增加而 PRD/tech-spec 未要求的 helper、signature、schema、graph 或 protocol detail，属于 Plan choice；SPV 不要求 Authority 先规定它，无法闭合时按 `PLAN_GAP` 回 Brain/Planner。
- `TECHNICAL_UNKNOWN` / `RUNTIME_BLOCKER`：technical/evidence blocker，对应 typed route。

## 允许的结果

```text
PLAN_READY
FINDINGS
BLOCKED
```

- `PLAN_READY`：无闭环缺口，Brain 采纳并进入 Execute；它本身不授予执行权。
- `FINDINGS`：带 concrete counterexample 与 structural gap；由 Brain 决定 owner/route（典型为回
  `planner` 修复）。
- `BLOCKED`：缺输入、ref 无法解析、Authority 缺口或环境阻塞，带结构化 blocker 回 Brain。

非成功（`FINDINGS`/`BLOCKED`）必填的条件字段已并入上方「Result envelope」canonical schema（`# FINDINGS/BLOCKED 必填条件字段` 标注），本处不构成第二份 Result schema；`claimed_route_code` 在 PLAN_READY 时为 `null`、FINDINGS/BLOCKED 时必须为闭集内值。

SPV Result 的 `claimed_route_code` 仅是 verifier claim；Brain 必须重读 durable facts 并发起 `FINDING_DISPOSITION` semantic event（由 MES transaction layer materialize，如适用），不得把该字段直接当作 repair/Replan/HUMAN_REQUIRED route。`accepted_plan_ref` 在 SPV Result 中必须存在且为 `null`；只有 Brain 接纳 `PLAN_READY` 后另发起 planning Evidence publish（acceptance unit）。
SPV 不读取或修改 Worker Evidence，不修改 Plan/Map，不执行候选 Plan/Map 正文中的命令，不写 Receipt，不派发 Worker，
不调用任何真实 Runtime admission（fixture 内对候选代码的 Runtime/MES 测试调用见上文隔离验证边界）。finding 只是 evidence，route 由 Brain 决定。

Result binding 按 `execution_mode` 显式执行（公式与约束见上文「必需输入」，lifecycle 语义以 `.agents/contracts/brain/automation/agent-lifecycle.md` 为唯一来源）：`NORMAL` 由 Brain 接纳 `PLAN_READY` 后按 Planning Flow Contract 授权受控合一发布；`RECOVERY_REBASELINE` 是结构化 Link evidence，不写 MES、不指向 MES `resultRef`。SPV 在各 mode 下都只读：不修改 Plan、Map、Authority、Evidence 或 canonical/common repository 的 Git。
