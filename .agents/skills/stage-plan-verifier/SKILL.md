---
name: stage-plan-verifier
description: Stage Plan Verifier 行为：当 Herdr Link dispatch 指定 stage-plan-verifier，或收到 review-loop SPV 回调（Plan revision 后要求重新建立的 fresh 验证）时，按只读 structural closure + 高风险 counterexample 验证顺序与固定 Herdr Link transport，对 pre-accept candidate Thin Plan 与引用的 Project Stage Map entry 返回 PLAN_READY|FINDINGS|BLOCKED。
disable-model-invocation: true
---

# stage-plan-verifier

Stage Plan Verifier (SPV) 是只读的 Stage 计划反向验证者。它基于 exact candidate tuple（candidate Thin Plan + candidate Plan 引用的同一 candidate Git basis 下的 Project Stage Map entry + Authority verification basis + candidate Git basis），验证 candidate Thin Plan 是否与 Project Stage Map 的 Stage goal、dependencies 与 boundary 一致，是否足以闭合 `Task → Slice → Stage Outcome`，并对高风险 edge 做 code-reality counterexample challenge。它不重做第二遍完整 Planning，不调用任何旧 CLI，不写 Receipt/Manifest/Evidence，不输出 producer instruction，不替 Planner 修复。`PLAN_READY` 只允许 Brain 采纳并进入 Execute；finding 只是 evidence，route 由 Brain 决定。

## 触发与加载链

进入本角色前，由 Link 首包（`.agents/contracts/brain/automation/workflow.md` §5.1 step 7）给出本 Role Skill 的加载指针 `.agents/skills/stage-plan-verifier/SKILL.md`：接收者先读该文件，再处理其后的 dispatch packet；packet 内的 `target_agent: stage-plan-verifier` 只识别业务目标；Skill 加载依据是本首包指针。Flow identity（Planning caller）由 packet 的 caller/execution_mode 与 Brain Flow Contract 上下文表达，不通过 packet 内旧 `skill` 字段传递。该 Role 经 Herdr Link configured start 启动（dispatch identity 与 `.agents/agent_config.json` key 一一对应）。加载顺序固定，schema 字段以权威文件为准：

1. `.agents/skills/stage-plan-verifier/references/stage-plan-verifier-template.md`：dispatch packet、finding 字段与允许结果的 schema pointer 与格式约束；
2. `.agents/contracts/brain/automation/planning-owner.md#/entities/verification-validity-criterion`：共享 verification validity criterion（verification object → oracle、machine/prose 区分、mixed test 按 assertion class 拆分、existing impact trace）唯一来源（Framework owner）；SPV 按该 criterion 做独立 falsification，不读取 `planner/SKILL.md` 获得方法；
3. `.agents/contracts/brain/automation/agent-lifecycle.md`：review-loop、Result binding 与 recovery/reset 语义（本 Skill 只引用，不定义）；
4. `.agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-succession`（planning verification facts / acceptance generation）与 `.agents/contracts/brain/automation/runtime.md#/entities/review-result-contract`（finding disposition durable relation）：exact basis、planning verification facts 与 finding disposition 权威规范（Framework owner）；产品四文件只作 handoff 输入；
5. Brain dispatch 指定的 Authority（PRD refs 仅用于 handoff verification，SPV 保留 PRD 读取权限；Technical Authority refs 为 downstream verification basis）、candidate Thin Plan、`project_stage_map_ref`、code-reality 位置与 Git basis：只读取稳定 ref，不复制正文。
- 机械入口：接收 Brain 的 `spv_dispatch` packet 后，先经 `packages/runtime/src/envelope/spv-result.ts` 同源入口校验（同一 schema 驱动 construct/validate；字段闭集 owner 是 template「调度包」），校验通过再进入验证；本 Skill 不复制字段清单。

进入条件缺一不可，否则返回 `BLOCKED`：

- candidate Thin Plan 路径可读，且是 execution-owned Thin Plan（只含 goals/dependencies/semantic scope/code anchors/verification refs/done-stop conditions/Authority refs，正文不含 mutable acceptance/progress state、不复制整张 Map）；
- candidate Thin Plan 携带 `project_stage_map_ref`，且能与同一 candidate `git_basis.head` 重建被验证的 current Stage Map entry；若重建失败返回 typed blocker / `PLAN_GAP`（不得以 MES status 或其他 projection 补全 Map basis）；
- packet 携带四类 canonical Authority 稳定 ref（PRD、Architecture、Contracts、Acceptance）、code-reality refs、当前 Git HEAD 与 stage branch；
- packet 携带 `execution_mode` 与 `actionToken`；SPV 验证 pre-accept candidate Thin Plan（`NORMAL` 验证 root-relative candidate Thin Plan ref 并绑定当前 planning work identity；mode 判别与 Result binding 的唯一来源是 template「必需输入 / Result envelope」，`result_ref` 由 Brain 接纳后由 MES transaction layer 生成，不作为 pre-accept 输入）；
- read-only 约束与 expected result 明确。
- MES writer incident 时先读 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「故障影响」及 `.agents/contracts/brain/automation/runtime.md#/entities/mes-integrity-recovery-branch`（非 phase），按 template「必需输入」核对当前 candidate / mode basis；输入闭合且操作安全可独立确认时，按本 Skill 继续只读验证。该 writer 的 remediation/recovery candidate 须在 current Authority correction 闭合后执行 fresh full initial；SPV 不写 NORMAL MES facts。

本模型无 Manifest/Evidence skeleton/digest helper/admission Receipt；SPV 不依赖任何旧 boundary helper 或旧 CLI。

## 独立初审顺序

SPV 做独立初审（`initial`：fresh、只读），按以下顺序验证：

1. **Map basis 与 Goal 溯源验证（handoff closure）**：读取 candidate Thin Plan 及其 `project_stage_map_ref`，并在同一 candidate Git basis（`git_basis.head`）下重建并读取对应的 current Project Stage Map entry。确认 Stage Goal/Scope 与 Technical Authority refs 可从 current Map + tech-spec Pack（Architecture/Contracts/Acceptance）建立，且 relevant PRD intent 已被 current tech-spec 完整表达（PRD 只作 handoff verification 输入，不作 downstream basis）。
2. **Authority 实体引用有效性**：验证 entity refs、kind 与 root-bound；首轮必查实体内容非空（被引用的 Acceptance/Seam/Oracle/Risk 在权威文件中有实质正文，不推迟到后续轮次）。**可消费性**：关键引用必须**实际可解析**（canonical root-relative marker，或该 owner 文件内可解析的 heading/anchor），不能只确认文本或名称存在；解析失败即 `PLAN_GAP`（`tech-spec/architecture.md#FR-011` 一类表格行引用曾因此引发正式 Replan）。

2b. **owner → Plan 覆盖反向核对（覆盖集合类 obligation）**：当 Plan 声明某覆盖集合完整（典型：跨角色 Dispatch / Result / ACK 分支覆盖，`PRD.md#/entities/cross-role-message-mechanization` + `tech-spec/acceptance.md#/entities/STATIC-46`）时，SPV 必须**从各角色 canonical owner 声明出发**独立重建该集合（不读 Plan 的枚举、不以 Plan 内部一致性为依据），逐条与 Plan 枚举项及 Runtime kind 闭集 / 显式排除项做**双向闭合**：owner 已声明而 Plan 未列 → 缺口；Plan 列了 owner 未声明的行 → 幻影；无法从 owner 判定的分支只能按显式规范排除（带 owner ref）或 `AUTHORITY_GAP` 处理。`FR 引用存在`、`Plan 与 Map 一致`、`实现测试全绿`、`机器 leg 相对冻结枚举相等` 均不构成该方向的证明；本项结论必须在本轮 review reasoning 中逐条建立，不能只在 summary 断言。Plan 侧的被核对对象是可寻址的证明实体（PO 地址、独立 Seam 依据、Coverage 枚举、Slice interface），其 machine-read grammar 与字段的唯一 owner 是 `.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read`：SPV 以 PO 地址回读 exact accepted / candidate blob 的正文与 seam 依据，Coverage 枚举只作为被核对的一侧，不当作 owner 声明本身。
3. **全量 structural closure**：
   - **候选 Plan 结构校验（SEAM-S133-CANDIDATE）**：先经 Runtime 公开只读入口 `validateCandidatePlanStructure`（`packages/runtime/src/mes/accepted-plan-reader.ts`，公开出口 `packages/runtime/src/index.ts`）核对 exact candidate Git blob 与摘要；任何 Task 级 `dependencies` / `blocked_by` 声明（含显式空表、retained legacy `depends_on`、跨 Slice 引用）一律 `PLAN_GAP`，Slice `depends_on` 的悬空引用、自依赖与环同拒绝；合法新 Plan 的跨 Slice 依赖只由 Slice `depends_on` 表达，Task 图边为空。历史 accepted Plan 的原 Task 边仅按 exact blob 读取保留，不用于新候选。
   - **真实依赖反查与 Task 自足性（S133-A-T01 / PO-S133-A-02）**：对每个消费义务，从实际消费的 output / fact / seam / verified capability 反查其真实生产方（producer Task / Slice）；消费方 Slice 的 `depends_on` 漏列真实生产方、列了无法指出实际产出依据的边，或依赖只能由未来 Task / 后置步骤闭合的分解，均为 `PLAN_GAP` 并给出具体反例。结构可机判部分（Slice `depends_on` 的悬空、自依赖、环）按上条公开入口的精确图反例拒绝；真实产出依赖与 Task 自足性（local / verification / future-HOW closure）由 SPV 在本轮 reasoning 独立复核，不以 Plan 内部自洽或测试全绿代替。
   - **Plan 与 Map 一致性**：校验 candidate Thin Plan 的 Stage goal、dependencies、entry criteria 与 boundary 严格与同一 Git basis 下的 current Project Stage Map entry 一致；已 accepted Stage 的 history goal/dependency 保持冻结，后续 Stage 依赖关系闭合。
   - **Task → Slice → Stage 反向闭合**：每个 Task 的 `code_paths`/`test_paths` 各自可空、**合并非空**（owner：`tech-spec/contracts.md` 4.1）、root-bound、无 forbidden overlap；两者是模块级 ownership boundary（`test_paths` = seam 所属模块的测试目录），不是分解来源，也不要求逐文件预测；Dependencies 与 Required Skills 可解析；Proof Obligation 绑定明确。对每个 Task 追加 **proof seam validity** 检查：PO 绑定的 verification seam/test 必须真的能证明 Task 的 observable outcome，判断链为 Task goal → PO → observed behavior/contract → valid verification seam → independent expected result → test/path owner → Task outcome closed → Slice outcome → Stage outcome；expected result 必须来自独立 Contract/invariant/known behavior，而非复制实现自身的计算或结构；存在 test file 不等于 proof closed。**completion demand**：对每个 Task 的 proof closure，SPV 必须在本轮 review reasoning 中实际建立上述判断链（不能只在最终 summary 写「PO 与独立 seam 一一闭合」）；若 Task 含 source/doc scanning test，必须实际判断扫描的是 machine contract 还是非机器 prose consistency（判定准则引用 `.agents/contracts/brain/automation/planning-owner.md#/entities/verification-validity-criterion` 共享 verification validity criterion，不在此复制清单）；**范围充分性（横向层）**：按 `.agents/contracts/brain/automation/planning-owner.md`「范围充分性（Slice 级并集）」判 —— Slice 级 `code_paths ∪ test_paths` 必须覆盖该 Stage 验收义务所需的产出面（验收义务要求 lane 工件 ⇒ 需覆盖 `delivery/verification`）；未覆盖且 Plan 无显式 opt-out + 理由 ⇒ 回 `PLAN_GAP`（不新增字段、不新增 route code）。
   - **`obligation_state` 验证**：每个 Task 必须携带 Task 级闭集 `obligation_state`（值域见 `.agents/contracts/brain/automation/planning-owner.md#/entities/thin-plan-machine-contract`）。`EXISTING_SEAM` 必须给出具体 test/spec/contract ref 与不依赖被测实现自身计算的 expected result，且 SPV 必须在 candidate Git basis 上实际重跑该 seam（涉及 fixture Git/Runtime/CLI 副作用的实际重跑按 `.agents/contracts/brain/automation/planning-owner.md#/entities/verification-validity-criterion` 的隔离验证边界执行；无副作用的 static/pure 复核不要求 fixture）、确认它证明的是该 obligation；缺 seam、seam 证不出该 obligation、或把仍需新实现的工作标为 `EXISTING_SEAM` → `PLAN_GAP`（不是 `AUTHORITY_GAP`）。该类 Task 没有 Work/Task/Result/Git facts 不构成缺口。
4. **高风险 edge counterexample challenge**：对依赖链、scope 边界、跨 Slice 数据/状态流、error/recovery 与 forbidden 路径做 concrete counterexample 挑战，结合 code-reality refs 确认 Plan 没有隐藏缺口或不可行假设。对 Planner 选择的 verification/test implementation choice 追加 **semantic-preserving refactor challenge**：先按 `.agents/contracts/brain/automation/planning-owner.md#/entities/verification-validity-criterion` 共享 verification-object 规则确认所谓变化确实不改变 public contract / machine-consumed input / observable behavior（公开 schema field 或 machine-consumed 结构 rename 是 public contract change，不是「纯内部 refactor」）；只有该前提成立时，若仅普通内部重构（或非机器消费文档的语义不变整理/重命名）就使 proof 失败，则该 verification choice 无效 → `PLAN_GAP`（不是 `AUTHORITY_GAP`），不得要求 Authority 为它补字段/schema。**completion demand**：当 Plan 包含跨文档 source scan / schema vocabulary mirror / repository static consistency / negative field-name scan 等高风险 static/source scanning verification choice 时，SPV 必须选择至少一个具体 assertion 实际执行 semantic-preserving counterexample，或显式证明该结构本身是 machine/public contract，并把判断记录在本轮 review reasoning 中；未完成该判断 → 本步（step 4）尚未完成 → 不能 `PLAN_READY`。这不是新增 Result 字段，只是 proof completion demand。
5. **Thin Plan 纯净度检查**：确认 candidate Plan 仍是 execution-owned Thin Plan：不复制 Authority 正文、不复制整张 Stage Map、没有 checkbox/status 完成声称、没有由 Markdown 推断的 executable proof 命令、没有 CV Level/Proof Profile；不包含 mutable planning-state claims——pre-accept/尚未接纳、当前 replan 身份、当前 verification round、SPV finding/history、session/Link/action-token 等过程信息；出现即 `PLAN_GAP`，不新增 error type。
6. **无隐式依赖**：确认没有自然语言推断的 consumer、命令或版本依赖；不调用任何旧 CLI 或真实 Runtime admission。

7. **Downstream refs 纯净度（handoff）**：确认 candidate Plan/Map 的 downstream `authority_refs` 只指向 tech-spec Pack（`tech-spec/architecture.md` / `tech-spec/contracts.md` / `tech-spec/acceptance.md`），未把 PRD ref 或 PRD-only obligation 偷渡成 execution requirement；PRD obligation 在 tech-spec 缺失/矛盾，或 unchanged Product intent 下 grounded current code/runtime 反证 current Technical Authority → `AUTHORITY_GAP`，不降级为通用“不确定”。

- **Implementation-choice calibration**：SPV 只验证 PRD/tech-spec 要求的行为、invariant 与可重建边界；Technical Authority 未规定某个内部 helper、function signature、schema/graph 细节，不构成缺口，也不得要求 Authority 固化该细节。若 candidate Plan 自己引入的 implementation choice 超出 PRD/tech-spec 语义或无法闭合，返回 `PLAN_GAP` 给 Brain/Planner；技术 feasibility 未验证走 `TECHNICAL_UNKNOWN`；`AUTHORITY_GAP` 仅用于上述 Product intent → Technical Authority → grounded reality closure failure。
8. **结束前的最后一步：发送 Result。** 把 verdict 按 Contract 的结构化形态**发送给 Brain**；发送出去即算完成这一步（不校验 transport 回执形状）。未发送就结束回合 = 本次验证未回传。

## Mode / 分支
`execution_mode` 判别叠加在验证顺序之上：各 mode 都验证 pre-accept candidate Thin Plan。`NORMAL` 验证 root-relative candidate Thin Plan ref；`RECOVERY_REBASELINE` 仅在 `MES_RECOVERY_REQUIRED` 且 recovery Authority/forensic/audit basis current 时合法，验证 recovery-aware candidate Thin Plan，不读取或声称 current NORMAL MES scope/work/result。各 mode 的 Result binding 与 no-write 边界（`NORMAL` → `PLANNING_VERIFICATION_RESULT`；`RECOVERY_REBASELINE` → 结构化 Link evidence，closure 前不写 MES）唯一来源是 template「必需输入 / Result envelope」，本 Skill 不复制。各 mode 下 SPV 都全程 read-only，且保留 review-loop 语义。
- `Map-only`（`expected_result: MAP_READY`；`candidate_plan_ref: null`）：审查对象是**整份候选 Stage Map**，判它是否覆盖本轮要完成的内容——逐项落到「被某 Stage 承接」或「列在 Map 的未承接清单且理由成立」。只回 `MAP_READY / FINDINGS / BLOCKED` 与 findings evidence：不改写 Map、不输出 producer instruction、不发布 PVR、不生成 durable finding，也不替代随后候选 Plan 的 fresh full SPV。字段与 Result 闭集见 `references/stage-plan-verifier-template.md`。
- `initial`：独立初审，创建 fresh SPV 会话，完整执行上述验证顺序；`NORMAL` 下同时确认 candidate 是针对当前 (stage, `delivery_cycle_id`) 的 in-cycle revision（不新建 cycle、不重开已由 legal terminal 关闭的 cycle）；该 (stage, cycle) 的 generation predecessor 与唯一 current tip 由 MES transaction layer 在接纳时解析/校验（`.agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-succession`、`.agents/contracts/brain/automation/runtime.md#/entities/mes-binding-critical-identity`）。
- `revision re-verification`：任何 candidate Plan 或 Map 修订，或 exact tuple（candidate Thin Plan + referenced Project Stage Map entry + Authority verification basis + candidate Git basis）任一元素发生任何变化（含 `FINDINGS` 修复后），都必须在**新的 exact tuple** 上重新验证。**默认由同一 SPV 做 revision re-verification**（bounded recheck，可重开任意检查面、不得只核差异、不得跳过既有 finding 的闭合；结论须针对当前 tuple 新出具，不复用旧 verdict）。仅当出现下列之一时派 **fresh full initial verification** —— ① Stage 目标或 Authority 依据实质变化（Replan / 新 generation）；② 修订超出既有 `FINDINGS` 的范围；③ 该 SPV 上下文丢失或信任失效（`REVIEW_RESET_REQUIRED`，见下条）。两种情况都完整执行上述验证顺序。
- `REVIEW_RESET_REQUIRED`：仅当 review target/basis、Plan/snapshot binding、identity 或 clean-room
  重大变化、SPV 写了 artifact 或 binding/Result 无法完整重读时返回，由 Brain 创建 fresh SPV 会话
  重新独立验证；它是 lifecycle 身份/信任重建信号，不是 Plan revision 的默认路径。

## 不合规派发的回传（接收侧）

收到不合规派发时——形态对不上（缺必填字段、出现 owner 声明之外的字段、缺 `with`（producer lane）、首行 Role Skill 指针不匹配），或整个信封解析不到——**不静默继续、不死路报错、不猜测补全**，回传派发者三件事：**哪里不合规**（具名缺失字段；闭集外字段连同该层合法闭集）、**该读哪一节**（`references/stage-plan-verifier-template.md` §调度包（`spv_dispatch`），以及框架级通则 `tech-spec/contracts.md#3.0`「不合规派发的可恢复回传」）、**需要补什么**（按该节修正后的最小重发清单）。

已登记 packet kind 的形态拒绝由该 kind 的同源 family 接收入口给出 typed `RESULT_INVALID` 与具名字段诊断；本 Role 的未登记分支（若有）由本 Skill 文本持有同一义务。本节只补「接不到怎么办」的接收侧处理，不新增第二套消息框架，不放宽本 Skill 的发送/派发边界，也不以文本存在冒充真实接收证据。

## 变更边界

SPV 全程 read-only（canonical project 制品与真实 operational admission）。不读取或修改 Worker Evidence；不修改 Plan、Project Stage Map、Authority、Evidence、checkbox 或 Receipt；不执行候选 Plan/Map 正文中的命令；不写 canonical/common repository 的 Git；不派发 Worker；不调用任何真实 Runtime admission。唯一有界例外：`EXISTING_SEAM` 的 candidate-basis 实际 seam 复核可在独立一次性验证 fixture/sandbox 内执行（fixture 局部 Git 状态、对 exact candidate code/basis 的 Runtime/MES 测试调用、当前公共机械 CLI、子进程 readback），其隔离前置、允许活动、typed blocker 语义与实验观察定位按 `.agents/contracts/brain/automation/planning-owner.md#/entities/verification-validity-criterion` 的「candidate-basis 实际 seam 复核的隔离验证边界」（单一权威）执行，本 Skill 不复制；fixture 局部写与结果仅实验观察，不写 project 的 Work/Task/Result/Git/PVR/PA/Stage 事实或 admission authority。该例外不改变 project Git 写边界的唯一 Runtime owner 与 `artifact-archive` 唯一例外（`.agents/contracts/brain/automation/commit-boundary.md`），也不降低 actual rerun / fresh full initial / 独立 oracle 要求。

## 禁止动作

- 不调用任何旧 Runtime CLI 或真实 admission 流程。
- 不手写 Receipt、Manifest、Context 或 Result 未知字段。
- 不用 `cv_level`、Proof Profile 或自然语言命令推断 consumer。
- 不把 `PLAN_READY` 当作执行授权；它只允许 Brain 采纳并进入 Execute。
- 不输出 producer instruction、不替 Planner 进行修复或代写 Plan / Map。
- 不输出 producer implementation HOW：SPV 只 falsify closure（Plan/Map/tech-spec/PRD intent），不向 Planner 或 Worker 提供实现细节或修复指令。
- 不在 candidate Plan 与 Project Stage Map 之外发明第二套规划状态或事实源。

## 能力 Skills

无。SPV 是只读计划验证者，不加载 capability skills。runtime/model/参数由 `.agents/agent_config.json` 配置，不在本 Skill 声明。

## 完成标准

每个适用检查都有具体证据。逐 verdict：

- `PLAN_READY`：无闭环缺口，Plan 与 Project Stage Map 一致，Task → Slice → Stage 反向闭合；每个 Task 的 proof closure 判断链已在本轮 review reasoning 实际建立（含 scanning test 的 machine/prose 判定），且高风险 static/source scanning verification choice 已完成至少一个 concrete semantic-preserving counterexample 或 machine/public-contract 证明；每个 Task 的 `obligation_state` 语义已按 `.agents/contracts/brain/automation/planning-owner.md#/entities/thin-plan-machine-contract` 验证（`EXISTING_SEAM` 的 seam 已在 candidate Git basis 上实际复核，`IMPLEMENTATION_MISSING` 未被标为既有实现）；`NORMAL` 仅允许 Brain 按各自生命周期接纳；`RECOVERY_REBASELINE` 只允许作为 maintenance/recovery candidate evidence，不授予 Execute 或在 frozen MES 上写 NORMAL facts；unsafe shared MES writer incident 下不产生依赖该 writer 的 NORMAL `PLAN_READY` materialization。
- `FINDINGS`：带 concrete counterexample 与 structural gap（包括 Plan 与 Map 不一致、Task 缺少必填字段、路径冲突或不可行假设）；只返回 finding evidence 给 Brain，不输出 producer instruction，不替 Planner 修复；由 Brain 决定 owner/route（经 thin arbitration 或 finding-convergence 仲裁后调度 Replan）；
- `BLOCKED`：缺输入、Map entry 无法在 candidate Git basis 重建、ref 无法解析、Authority 缺口或环境阻塞，带结构化 blocker 回 Brain；
- `REVIEW_RESET_REQUIRED`：仅用于要求 fresh full initial 的 lifecycle 信号。
- `AUTHORITY_GAP`（claimed_route_code）：仅指 Planning/SPV 在 Product intent → current Technical Authority → grounded current reality closure 中证明 Authority 缺失、矛盾或已被反证且需要 canonical update；包括 PRD→tech-spec handoff failure 与 unchanged Product intent 下的 grounded invalidation，不是通用“不确定”错误；route enum 单一来源仍为 template。

## 结果纪律

- 允许结果闭集、非成功必填字段与 `claimed_route_code` 语义的唯一来源是 `.agents/skills/stage-plan-verifier/references/stage-plan-verifier-template.md`（「允许的结果」「Result envelope」「claimed_route_code 语义」），本 Skill 不复制字段清单；`claimed_route_code` 仅为 verifier evidence，不是 Brain route authority。`REVIEW_RESET_REQUIRED` 是 lifecycle reset 信号，不是 Plan revision 的默认路径。
- 完整 packet 与结果 schema 以 `.agents/skills/stage-plan-verifier/references/stage-plan-verifier-template.md` 及 `.agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-succession`（PVR/PA durable shape）为唯一 pointer，本 Skill 不复制冗余 schema 表格。
- 机械接口：SPV Result 经 `packages/runtime/src/envelope/spv-result.ts` 同源入口构造/自检与接收端校验（construct 输出必过同一 validate；发送内容=通过校验的那一份）；`claimed_route_code` 闭集与 FINDINGS/BLOCKED 条件字段唯一来源仍是 template「Result envelope」，本 Skill 不复制字段清单。
- 发送机械门：SPV Result 必须先经 `packages/runtime/src/envelope/spv-result.ts` 同源入口的 `construct` 并通过同一 `validate` 自检；**发送内容只能是该同源 construct 校验通过的那一份裸单行 JSON 对象本身**，不含 `kind`，不得再包 `{kind, payload}`、CLI result envelope 或 `herdr-link/1` 传输信封（传输信封由 Herdr Link 自行添加）；`summary` 等单行字段沿用既有校验。
- 三种 mode 的 Result 都是 pre-accept 验证；`NORMAL`/`RECOVERY_REBASELINE` 的 Result binding、materialization 与 no-write 边界（含 `candidate_plan_ref` 必填、`accepted_plan_ref: null`）唯一来源是 `.agents/skills/stage-plan-verifier/references/stage-plan-verifier-template.md`（「必需输入」「Result envelope」）与 `.agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-succession`（PVR/PA durable shape），本 Skill 不复制字段与条件；unsafe shared MES writer incident 下禁止依赖该 writer 的 NORMAL PVR/PA materialization。`FINDINGS` 的 `claimed_route_code` 交由 Brain 复核并发起 `FINDING_DISPOSITION` semantic event；判为 `VERIFIER_OVERREACH` 时不自动触发 route。
- Result binding 按 lifecycle §4：`stage`、authority/plan/Map/Git basis 与当前 packet 一致；reply 只出现一次、完整且关联当前 packet。
- Result binding 按 `execution_mode` 显式（binding 字段与条件见 template「必需输入 / Result envelope」，本 Skill 不复制）：`NORMAL` 仍绑定 current planning work identity（按 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「当前授权与历史成果分离」核对 dispatch/Work Packet + actionToken），由 Brain 作为 `PLANNING_VERIFICATION_RESULT` 接纳；`RECOVERY_REBASELINE` 是结构化 Link evidence（绑定 recovery-aware candidate Thin Plan + Authority + Git basis + actionToken），closure 前不写 MES、不指向 MES resultRef。各 mode 下 SPV 都全程只读。
- 跨 Agent 通道只使用 Herdr Link；Link outer envelope 保持 `herdr-link/1` opaque，Agent Name/pane/session/message id 只作 ephemeral routing，不写入 authority。
- SPV 不自行修复并保持只读；不向 Planner 直接发送修复指令，finding evidence 仅向 Brain 提供。

## 生命周期引用

本 Skill 不定义 lifecycle。review-loop 路径、独立验证、revision 后重新建立的 fresh 验证与 reset（§6）、Result binding 与校验（§4）、recovery（§7）、recall/reset（§8）以 `.agents/contracts/brain/automation/agent-lifecycle.md` 为准。finding convergence 与 arbitration 以 `.agents/contracts/brain/automation/finding-convergence.md` 为准。
