# Framework Execution Owner（`.agents/contracts/framework/execution.md`）

Framework Owner 迁移方案 §3.2 产物。本文件是 **current authorization 与 historical outcome 分离、reliable accepted outcome / reuse、current effective outcome、直接前驱 pairwise impact、Task acceptance / dependency satisfaction、Stage readiness 共享 currentness、stale/missing/ambiguous fail-closed、repair vs replan consequence** 的唯一 normative owner（Framework Owner 迁移引用清单 §3.7 迁移目标）。产品 `tech-spec/*` 只保留 requirement / traceability + pointer，不复制本文件机器语义正文。entity marker 语义按 `authority-entity-markers.md`。

---

<!-- proofloop:entity id="outcome-recording-and-reuse" kind="seam" -->
## outcome-recording-and-reuse：成果接纳、可靠记录与当前授权

- **接纳 owner**：负责接纳的角色依据当前要求、结构化 Result/Finding/Review evidence 与实际产物作业务判断，成果返回 Brain 接纳/仲裁；MES 只保存结论及依据，status 只展示已知进展。写入校验不再次判断业务要求，也不以过程状态完整性二次接纳。
- **可靠接纳依据**：必须能重读负责角色的真实接纳结论、对应结构化成果和原始证据；refs/digests、root/scope/Task、Plan/Authority 来源与实际 Git/worktree basis 必须可核对。聊天记忆、checkbox、status 缺项或未经接纳的 producer 自述不能替代。复用已有 Result/Finding/Review evidence 与 Git/Plan，不新增接纳 store、复用许可证、补账队列或后台重试。
- **当前授权与历史成果分离**：新提交必须证明 current authorized execution identity（真实 dispatch/Work Packet、accepted Plan、allowed scope、actionToken、canonical worktree 与授权 Git basis）；MES 可记录/校验该 identity，但并非授权或 protected-path 判断的唯一来源。来源不足则暂停相关操作；MES board/relation 不可用本身不撤销可从可靠来源证明的授权。
- **历史有效性**：旧 Work、token、Plan generation 或 Runtime 版本只表达 provenance；旧 token 不得提交新结果，旧事实不直接冒充当前执行事件，但真实成果可按 current accepted Plan/影响分析中的 `carry_forward / invalidated / new-or-changed` 与可重读证据复用。复用保留 producer 的 Work/Plan/Git/evidence 归属，不复制成 consumer Work 的 completion fact，不追加"复用许可"事实。
- **影响依据**：accepted Plan + current code/Git reality + 可靠接纳成果/证据；可用且可信的 MES records 可参与追溯，不能成为额外独立前置。需求、契约、实际产物或依赖发生实质变化才影响对应成果；无实质影响不重做 Worker/CV、不因 generation 变化重新接纳未变原 Plan。证据不足必须明确无法判定，不自动 carry_forward。
- **记录缺口**：真实当前授权、充分结果证据和可靠接纳依据齐全时，可直接正确记录完成，不要求已有 `PLANNED` / `IN_PROGRESS` / `TASK_RESULT_SUBMITTED`，不补造未发生的开始/中间状态。正常开始/进度事件仍可记录，枚举保留但不是业务准入链。
- **故障影响**：看板或非关键过程记录失败不回退已接纳成果；唯一关键接纳依据未可靠保存时不发成功 ACK、不让依赖该接纳的工作继续，保护现场并修复受影响路径。已知 unsafe writer 及依赖它的危险写操作必须冻结；授权、输入、证据、Git/scope 安全仍可独立确认的工作继续。技术故障不自动变成 `HUMAN_REQUIRED`。
- **恢复依据**：先从适用的 canonical Authority、candidate/accepted Plan、可靠接纳成果、结构化 Results/Findings/Review evidence 与实际 Git/worktree/code reality 重建 basis，再按 Flow/lifecycle 决定恢复；可信 MES records 参与追溯。安全条件满足时按需 reconcile MES projection/relation，不先补齐非关键历史，不伪造缺失事实。
- **写入失败与部分应用**：失败或部分应用后先重核——重新读取目标文件、Git status/diff 与持久化事实，确定实际状态；新操作从重核结果生成。中断、取消与超时同样走重核：其状态由重读判定。
- **可靠来源冲突**：可用 canonical/接纳/MES/Git 事实相互矛盾且无法证明当前授权或成果依据时，只暂停依赖该不确定性的操作；不得忽略已知可靠反证、从缺项猜 current identity 或以"MES 非许可"绕过安全校验。

<!-- proofloop:entity id="effective-outcome-currentness" kind="oracle" -->
## effective-outcome-currentness：current effective outcome（唯一全局 owner）

本 entity 是 "current effective outcome" 的**唯一全局语义 owner**（产品 PRD FR-013 Case 10 requirement 保留在 `PRD.md`，机器语义唯一在这里）。MES history 保持 append-only：任何历史事实不删除、不覆盖、不重写；普通 current decision 只消费按本定义机械推导的 effective outcome，不遍历全部历史 Result，也不把多份历史 Result 并列作为当前判定输入。

- **定义**：对每个稳定 Task，普通 Execute / dependency / readiness / successor 判定在任意时刻**最多消费一个** "current effective outcome"。该 outcome 由三个 canonical relations 共同决定——Plan succession（`supersedes_plan_acceptance_ref` 单链唯一 tip 及其 direct predecessor relation）、Work lineage（`supersedes_work_ref` / work-lineage key，同 generation 内从 tip 向 predecessor 回溯）、以及可靠 accepted Result binding。禁止用 timestamp、insertion order、fact filename、resultId 词法序、Git recency 或 newest-wins 选择/排序。
- **取代语义**：较新的可靠 Result 一旦形成即成为该 Task 的 current effective outcome；更早被取代的 Result（含跨 accepted Plan generation 与同 generation Work restart 的旧 attempt）只保留 producer provenance / audit / recovery / forensic 价值，不再参与普通 completion / successor / readiness 判定，不得把已确定的当前结果降级为 unknown，也不因自身存在阻塞 current execution。
- **决策规则**：current generation 已产生新的可靠 Result → 该 Result 即 effective outcome；未产出时，沿 Plan generation predecessor chain 从近到远取第一个可唯一证明的可靠 Result（找到即停止）；同 generation Work restart 后 tip 尚未重新执行该 Task 时，前一 attempt 的已完成 Result 可继续作为 effective evidence；多个无法由 lineage relations 唯一排序的候选 → typed fail-closed（不得使用数组顺序，不得猜 current）；没有 effective Result → Task incomplete。
- **Input 校验**：`replanImpact.previous` 必须精确绑定 current accepted generation 的 direct predecessor（即 current `PLAN_ACCEPTANCE.supersedes_plan_acceptance_ref` 对应的 accepted generation）；`accepted_outcomes[]` 中每个 Task 最多提交一份 outcome，且必须是本定义推导的 effective outcome（其 `accepted_result_ref`、`result_payload_digest`、producer binding 的 plan_ref / work_id / git_basis 与 durable MES facts 推导一致）；caller 手选更旧 Result、旧 Work attempt Result 或不存在 Result → typed no-write / `RESULT_BINDING_MISMATCH`；`evidence_refs` 不能替代 durable result identity / provenance 的 currentness 校验。
- **Impact 模型**：impact 永远是对 direct predecessor accepted generation → current accepted generation 的 pairwise 比较；不做 N-way generation aggregation，不新增 `replan_impacts` 数组。producer provenance 可以早于 direct predecessor generation（例如 Task A 的 effective Result 由更早的 generation 产生且在当前 generation 未被 invalidated）：evidence 的 producer generation 与 impact 比较的 generation 不必一致。
- **派生投影**：effective outcome 是 read-side derived relation，不新增 durable `current_result_ref` store、不新增 `supersedes_result_ref` schema、不新增 receipt / pointer / 第二状态机；旧 Result 失效后其 Git output 不能单独证明 dependency——published output 只能从 effective Result 出发，再选择与该 Result 的 Work / Plan provenance 一致的 Git output。
- **单 owner 约束**：currentness 解析必须是 Runtime 内唯一 canonical read-side owner（`effective-outcome-read-side-owner`）；successor barrier 与 Stage readiness 必须消费同一 owner 的输出，不得各写一套 currentness 算法或第二 accepted-outcome 索引。

<!-- proofloop:entity id="effective-outcome-read-side-owner" kind="seam" -->
## effective-outcome-read-side-owner：read-side currentness ownership

**Runtime owns one bounded read-side currentness resolver**：从 append-only durable facts 解析 current accepted Plan generation 与其 direct predecessor、current Work lineage，并对每个 Task 确定至多一个 current effective outcome（无 effective Result → Task incomplete），只让该 outcome 参与普通 Execute / dependency / readiness 判定；不写入、不生成 durable current pointer，不按 timestamp / insertion order / filename / newest-wins 选择，不把多份历史 Result 并列输入当前判定。

语义细节与决策规则唯一属于 `effective-outcome-currentness`；本 entity 只规定 Runtime read-side ownership / responsibility / non-responsibility。

**Non-responsibility**：route / dispatch；Replan decision；impact classification 本身（分类仍由既有 pairwise classifier 负责，previous 必须来自 resolver 的 direct predecessor 解析）；durable MES write；为 readiness 建立第二 accepted-outcome 索引（readiness 与 successor barrier 共用同一 owner 输出）；把 Plan generation number 暴露为 Brain 或流程的主要概念。

<!-- proofloop:entity id="work-attempt-currentness" kind="oracle" -->
## work-attempt-currentness：Work attempt currentness（work succession）

- **目的**：`restart` 创建新 Work identity 后，从 durable facts 唯一确定"当前 Work attempt"，不依赖数组顺序 / 时间戳 / Git recency / opaque ID 命名 / 存活 Agent-session 状态。
- **Lineage key（由 durable scope/binding 派生，非命名约定）**：Execute lane = 同一 `(Stage + Slice + delivery cycle + accepted generation)`；Review lane = 同一 `(Stage-only Review scope + delivery cycle + accepted generation)`。
- **Evidence 唯一写 owner**：Stage Review / Project terminal / HUMAN_REQUIRED 的正式结果只经受控 Evidence 发布持久化（`.agents/contracts/framework/runtime.md#/entities/flow-evidence-owner`，唯一写 owner）；MES 公开 materialize 入口的 family 级 typed 拒绝与 `execute.stage_review` 的 family 内出口判据唯一属于该 owner（含 non-`PASS` operational Finding 的放行条件与 typed no-write 分支），本文不保存第二份；`project.ready` / `human_required.resolve` 在 durable write 前一律 typed 拒绝（bound 与 unbound 一律），MES 快照保持 execute-only。Execute 家族（lane/Task/Result/CV/Finding/disposition/candidate/integration）经 `evidence_binding` 精确消费 accepted generation 后照常写入，幂等重放 / 同身份冲突 / 锁与 fs 故障语义不变。
- **关系字段（NORMAL `work` fact 附属，append-only）**：`supersedes_work_ref: <prior Work fact_id | null>`。
  - 一个 lineage 的首个 attempt 用 `null`；`restart` 追加 fresh Work fact，其 `supersedes_work_ref` 精确指向该 lineage 当时的唯一 chain tip；
  - 任一不变量破坏（self-reference、missing/non-work target、cross-stage/slice/cycle/generation target、stale predecessor、branch、cycle、零/多 tip）→ typed fail 且 no-write；
  - 旧 Work attempts 保持真实、immutable、可读；不作为当前新提交的身份，成果可按 `outcome-recording-and-reuse` 复用，不要求重新执行或复制成新 attempt completion；
  - 不新增 Work fact kind 或第二 store。
- **与 observation 的关系**：status/detail 以唯一 current tip 展示当前执行尝试，旧 attempts 仍可追溯。binding/history oracle 必须区分"非当前新提交身份"与"关联错误/不可证明"；前者不使成果失效，复用按 `outcome-recording-and-reuse`。
- **有效性问题**：若代码调查在某子场景证明现有关系已能唯一确定 tip，则该子场景复用现有关系，不在 `supersedes_*` 上做双关系假设；`supersedes_work_ref` 只覆盖现有关系不充分的场景。

<!-- proofloop:entity id="task-acceptance-barrier" kind="seam" -->
## task-acceptance-barrier：Task Result acceptance barrier 与依赖满足

Worker 在一个 Slice lane 内逐 current Task 实现；successor 只能消费已可靠接纳且仍满足当前要求的 predecessor outcome/evidence，或 accepted Plan 已确认且经验证成立的 `EXISTING_SEAM`。MES durable Result 是正常新实现成果的一种可靠记录形式，不是唯一形式。每次 Task Result 传输后，Brain 返回一个非 durable、closed 的 ACK。

**NORMAL Task 记录与接纳（枚举保留，过程状态不是独立许可链）**：

```text
Brain 确认 current authorized Task / scope / worktree / execution basis
    ↓
Worker 只实现当前 Task；实际开始/进度可经 lane.start / execute.task.start 记录
    ↓
Worker 提交结构化 Result + 可重读证据
    ↓
Brain 校验 / 仲裁
    ├─ REJECTED + PAUSE → 不写完成；保留实际已有状态与成果
    └─ ACCEPTED → execute.task_result.accept 安全保存真实接纳结论 + Result + TASK_COMPLETE
        ↓
        TASK_RESULT_ACK（ACCEPTED；acceptedResultRef 指向可靠接纳记录）
```

- `execute.task.start` 只校验真实当前授权、Task membership、稳定 ready order、dependency outputs、scope/worktree/token 与 execution basis，并记录实际 `IN_PROGRESS`；不选 next Task、不 route/dispatch、不要求先存在 `PLANNED`。
- `execute.task_result.accept` 校验当前新提交的来源、对象、refs/digests、重复冲突、scope 与实际 Work/dispatch basis，可靠保存接纳结论；不能要求已有中间枚举状态。只记录真实 submission/result/completion，不补造；已有可靠接纳则幂等返回相同 ACK。
- **successor 选择**：Brain 按 accepted Plan 稳定顺序选择第一个 incomplete、真实 dependencies 已满足、当前授权/scope/basis 可证明的 Task，并只投影该 Task 给同一 Worker。依赖要求是已适当接纳且满足当前要求的前序成果，或 accepted Plan 已确认的 `EXISTING_SEAM`，两者都须在 consumer 工作区实际可用；没有充分依据或代码不可用不得启动。
- 同 Slice 新成果用可靠接纳记录核对；跨 Slice dependency 按 producer 自己的 Work/Plan/Git/evidence 验证，不要求 current consumer `work_id` 相同，不复制为 consumer completion。ACK 丢失只重发等价 ACK，不重复写完成；Brain restart 先重读可靠依据，再按需恢复安全 MES projection，不要求补齐非关键历史，不建 ack-log 或第二 store。
- `EXISTING_SEAM` 使用 `thin-plan-machine-contract`（.agents/contracts/framework/planning.md）的 `obligation_state` 与 machine-verifiable seam：pure Slice 不开 implementation lane，不要求 Work/Task/Result/Git completion；mixed Slice 只授权 `IMPLEMENTATION_MISSING` Task。消费者仍需验证 seam 在其 execution basis/worktree 中实际可用，最终 Review 在 integrated snapshot 独立重证；缺 proof 返回 typed gap，不跳过真实实现。

**`TASK_RESULT_ACK` 闭集**：合法组合只有 `ACCEPTED + CONTINUE`、`ACCEPTED + PAUSE`、`REJECTED + PAUSE`。`NORMAL + ACCEPTED` 必须有真实、可重读的 `acceptedResultRef`；`MES_MAINTENANCE` 与所有 REJECTED 禁止该字段；`validatedGitBasis` 必须等于已校验的实际 Result basis；REJECTED/PAUSE 必须有 `reasonCode`，ACCEPTED+CONTINUE 不得有。unknown key/非法组合 no-write；ACK 不含 next-task instruction、Receipt、Gate 或 admission credential。

**`actionToken` / `resultId` 规则**：`actionToken` 是 Brain 为 Slice lane 分配的 opaque token；同一合法 lane 的多个 Task Result 复用它；每个 Slice-lane binding 的 `NEW`/`FRESH`/`RECOVERY-new-lane`（含 rebind 建立新 lane）都要求该 lane 的 actionToken 唯一，不得复用其他 lane 的 token；fresh/recovery/rebind 建立新 lane 后旧 token stale。Worker 为每次新 Result attempt 创建 `resultId`；同 payload 重放复用原 `resultId`，被拒后的修正 attempt 才创建新 id。相同 `resultId` + binding/payload 重放幂等返回原 disposition；同 id 不同 payload → `RESULT_INVALID`；stale token → `RESULT_BINDING_MISMATCH`。Agent 不生成、不裁剪、不从 Link message id、Agent Name、pane/session 或 transport id 派生/替代 token。Host/Brain 无法证明 token 对该 lane binding 唯一时 fail closed（typed `RUNTIME_BLOCKER` 或 `RESULT_BINDING_MISMATCH`）。

<!-- proofloop:entity id="stage-readiness" kind="seam" -->
## stage-readiness：EXECUTION_READY_FOR_REVIEW（共享 currentness）

- Stage readiness 与 successor barrier 消费同一 effective-outcome currentness owner（`effective-outcome-read-side-owner`），不建立第二 accepted-outcome 索引。
- `EXECUTION_READY_FOR_REVIEW`：需要新实现的 planned Slices 均已真实 `INTEGRATED`，pure EXISTING_SEAM Slices 的义务在当前集成代码现实中已可重读证明；mixed Slice 的 missing implementation 经 CV/Integration，既有 seam 同样核对。pure Slice 不要求或补造 candidate/integration/completion 历史，不开 implementation lane；Stage Review 仍独立在 integrated snapshot 上重证所有义务。
- readiness 判定输入：readers 完整 planned Slice 集合（来自 active Project Stage Map）+ current integrated basis + 可靠事实 / evidence / impact；语义只按本 executor owner；从缺失证明猜 carry-forward 是 forbidden。
- 历史集成保留：旧 generation integration fact 的 carry-forward 必须由 reliable accepted-outcome evidence + pairwise impact 证明；insufficient evidence → typed gap（`PLAN_GAP` 或等价的"该 seam 缺可重读证据"），不自动 carry。

<!-- proofloop:entity id="repair-vs-replan-consequence" kind="seam" -->
## repair-vs-replan-consequence：implementation repair 与 material Replan 的执行后果

- `implementation repair`（Plan 不变，bounded repair）→ 不进入 replan、不产生新 generation；同一 Worker + 同一 CV 在 bounded fix scope 内 recheck（multi-round-repair 由 Brain Contract 持有编排）。
- `material Replan`（真实 succeeded generation change）→ invalidated Task 进入新 execution lifecycle（new binding / new execution facts），但基于 current code reality 继续修改；carry_forward Task 不重派。
- `resume` → 不写新 generation，继续使用 current accepted generation。
- `restart` → Planning tuple 未变时于同一 generation 下重开受影响 Slice lane（Work identity 换新），上一 attempt facts 只作历史；未受影响成果按 `outcome-recording-and-reuse` carry_forward，不重做、不伪造新 attempt completion。
- Brain 不管理 generation number、不枚举全部历史 Result、不做 newest-wins 选择；只消费 `effective-outcome-read-side-owner` 的 per-Task 输出。

<!-- proofloop:entity id="authority-gap-and-update" kind="seam" -->
## authority-gap-and-update：Authority gap 与 authority-update 接纳

- Formal `AUTHORITY_GAP` 是 Planning/SPV 在 Product intent → current Technical Authority → grounded current reality handoff closure 中的合法 claimed route（覆盖 PRD obligation 缺失/矛盾，以及 Product intent 不变但 bounded code/runtime reality 反证 current Technical Authority 的情况）。它不是 generic uncertainty code，不授权 Execute/CV/Review/General 编辑 Authority。
- Execute/CV/Stage Reviewer/General repair 的 normal claimed route 不包含 `AUTHORITY_GAP`；实现选择走 `PLAN_GAP`，技术未知走 `TECHNICAL_UNKNOWN`，Authority 完整的 Runtime 问题走 normal repair/planning。
- Authority owner 在 current Propose binding 与 bounded product-intent scope 下工作。Brain 必须 fresh-read 该 owner 输出与 canonical 四文件包（PRD / tech-spec architecture / contracts / acceptance），确认包 current/consistent、exact path set 与 Git reality 匹配后，才接纳更新并调用 `authority-update`。该 boundary 是机械 Git transaction only；不创建新 phase、fact kind、Gate 或 approval receipt。
- Ordinary Technical Authority repair 不需要另一个用户 checkpoint。缺失 product/permission/acceptance decision 保持 `USER_DECISION_REQUIRED`；只有 Brain 确认该 gap 才产生 local `HUMAN_REQUIRED`。用户在场或新消息缺失永不是 continuation 前置。
<!-- proofloop:entity id="jit-work-packet" kind="seam" -->
## jit-work-packet：JIT Work Packet 投影契约

Task 开始时由 Brain 按 Execute Flow Contract 投影当前一个 dependency-ready Task，future Task body 不披露，Worker 不自行选择 successor。Packet 是 derived input，不是 Authority。`NORMAL` 使用 accepted Plan + Technical Authority refs + 可靠授权 execution/worktree binding；`MES_MAINTENANCE` 使用 recovery candidate + current Authority/Git + frozen/forensic/audit binding。MES 可记录 identity，但其 Work/Task projection 不是 packet 授权唯一来源。

本 entity 不复制字段清单：per-Task JIT Read Set 的完整字段闭集（字段名/大小写/类型/必填与条件/mode 规则）唯一由 `.agents/skills/worker/references/worker-template.md`「per-Task JIT Read Set」持有，机械校验由 `packages/runtime/src/execute/work-packet.ts` 执行，构造/校验同源入口见 `packages/runtime/src/envelope/work-packet-family.ts`（同一 schema 驱动 construct/validate，三 shapes 接线为各自 kind 的唯一 live schema）；本 entity 只保留投影契约语义。

- `MES_MAINTENANCE` packet 的 `maintenance_binding` 字段必填且只允许本 mode；frozen snapshot/forensic/audit refs 必须 root-bound、可重读并与 exact digests/count 匹配。`plan_ref` 在本 mode 中指 recovery candidate，不得指向被冻结的 accepted Plan。
- bounded Repair Work Packet 只包含 Brain 给出的 bounded repair scope，且为 pointer-first 闭集（`finding_ref`/`disposition_ref`/`current_basis_refs`/`allowed_scope`/`forbidden_scope`/`actionToken`/`expected_result`；旧 5 字段形状被拒），list 字段 non-empty 显式声明见 worker-template。
- **来源与投影**：packet 的可推导静态字段（goal / semantic scope / verification 与 oracle / done 与 stop / required skills）只有在每项都解析到**一个可重读来源**时才构造：Plan 结构范围（accepted text basis A 的 exact blob 与 digest）、目标 Stage Map 条目、或当前执行关系（current Work / Git basis B / 已接纳依赖证明）。Plan 文本基线 A 与执行基线 B 分别核对，不用 B 的工作树 Plan、候选 Plan、最新提交或模型记忆替代 A。共享约束与默认值由同一 machine owner 声明一次（`.agents/skills/worker/references/worker-template.md`），machine 路径禁区与 Runtime protected paths 继承，语义性共享禁令以原文受控引用交付、不冒充 `forbidden_paths`。
- **失败即不构造**：任一必需字段缺机器可证来源、出现重复/错层级/冲突字段、或 current identity 歧义/来源冲突/错 scope 时，返回准确 gap 与缺失位置（typed，no-write），不产出部分 packet、不猜默认值、不用旧输出顶替、不把"通过 schema 校验"当作来源已证。
- **同源输出**：通过校验的那份对象即实际发送内容；不再由 Brain 另写等价副本，也不由 Brain 手工补静态字段。

<!-- proofloop:entity id="flow-evidence-execution-relation-source" kind="seam" -->
## flow-evidence-execution-relation-source：Execute 侧 non-Execute 关系的单一来源

公开 Execute 路径只在显式 `evidence_binding`（闭集形状见 `.agents/contracts/framework/runtime.md#/entities/flow-evidence-owner`）下把 non-Execute 关系取自该 binding 指名的 exact Evidence refs：由同一 relation 重建 owner（`packages/runtime/src/evidence/evidence-binding.ts`）在内存中派生、绝不写入 MES 或任何新制品；无 binding 时执行行为与今日逐字节一致，不存在 implicit/default/自动检测路径（无 env/config 开关）。既有 currentness/readiness owner（`effective-outcome-currentness` / `effective-outcome-read-side-owner` / `task-acceptance-barrier`）判定规则不变，只消费该单一来源解析出的 derived relations。

<!-- proofloop:entity id="normal-operation-chain" kind="seam" -->
## normal-operation-chain：正常操作链（原始结果、原文确认与有限机械接续）

Execute 的正常操作沿原接纳链闭合，本 entity 只声明来源与边界，不复制任何字段闭集：Result envelope 字段唯一由 `.agents/contracts/brain/result-envelope.md`（Worker/CV/Review 各自的 canonical owner）持有，ACK 构造唯一由 `packages/runtime/src/execute/task-result-ack.ts` 与 `mes/semantic-event-task-result.ts` 的既有 seam 产生。

- **原始结果**：Brain 接纳的是 producer 送来的**原始结构化 Result**；修正版本由 producer 重新提交，Brain 不改写 summary / verificationRuns / 身份字段。接纳事务成功并核对可重读依据（result fact + 既有 relation）之后，才取该事务返回的 `result.ack` 作为原文确认交回；仅"已生成 ACK"不构成持久事务成功。
- **接续**：`CONTINUE` 允许在同一 Brain 授权内、把已可靠落盘的接纳结果之后的机械接续做完（当前 Slice 的下一个合法当前 Task），但不得跨出该授权 scope 开启新 Slice、CV、Integration 或下一 Stage；JIT 组包与 `execute.task.start` 都重新消费同一 `task-acceptance-barrier` / `effective-outcome-currentness` owner。`ACCEPTED+PAUSE` / `REJECTED+PAUSE` 不产出下一条 JIT。
- **失败与重启**：返回已持久化的 exact refs、实际未完成的动作与 typed blocker；事实已落盘而 ACK/JIT 交付失败时**不二次接纳**、不删除或回滚真实 Git/MES 结果、不假称已发送或已开始。ACK 丢失只在核对原接纳记录后恢复等价 ACK；不新增 ack-log、持久 packet queue 或自动 retry daemon。重启后按当前可靠 basis 重建，不用 ACK 文本或传输状态冒充 durable fact。
- **来源生产端（Host 最小捕获 + 按需派生）**：来源不在常驻进程里生成，分两段且只有一套校验 owner。**① Host 最小捕获**：`.pi/extensions/proofloop-source-intake.ts` 只把接收方自身真实已发生的**成功 Link send**（`herdr_link_send` 的 tool_result 成功结果，含 codemode nested 形式）机械冻结进**自身 branch** 的既有 custom entry；不写 `process.env`、不生成任何 source view 文件、不做 peer discovery、不内嵌来源校验、不建第二来源账本。**② 按需派生**：`proofloop evidence publish` 在**每次调用**内定位父会话（只用 shell tool 注入的 `PI_SESSION_FILE` / `PI_SESSION_ID` 加 canonical root 匹配，禁止"最新会话"/peer 目录扫描/从待读文件反填 identity），重放自身 branch 的真实成功 send、真实 inbound 投递与上述冻结条目，用既有闭集 SPV dispatch/Result 校验器识别包体，以 dispatch 自己的 `(git_basis.head, candidate_plan_ref)` 上的 exact Git blob 原始字节（含末尾换行）派生 digest，并写出**按 session identity 隔离**的派生视图（不覆盖他会话、不越出自身 session root、原子写、写失败不复用旧成功结果）；旧 per-workspace 共享视图**不得**被读作任何会话的记录。既有 reader owner 仍独占 self-session / root / regular / no-follow / cwd / 同 token / closed-shape / exactly-one 判定，`delivery_cycle_id` 不在来源身份内（cycle 仍由 Brain 在 Propose/publish 授权，来源 admitted 不授权 cycle）。**失败语义**：缺父上下文（无 `PI_SESSION_FILE`/`PI_SESSION_ID`、或 cwd/root 不匹配）即 typed 拒绝，**不得回落到继承的 `PROOFLOOP_*` locator** 去读他会话视图；承载对象解析或闭集校验失败必须是 `INTAKE.UNREADABLE`，"无匹配记录"必须是 `INTAKE.RECORD_MISSING`，二者不得混淆。不读 peer/private session、不把 record 内容或路径偷塞进原 closed request、不读 MES、不选 cycle、不从自述/shell JSON/publish 请求生产来源。恢复只从自身 branch 的真实 native 事件及其冻结的 exact basis 重建：同一原生事件不重复计数，真实重复发送/投递仍歧义；旧 v1 视图不剥字段升级。派生视图是自身 transcript 的显示层，不是业务接纳记录或第二事实源。诚实边界：不宣称同一 UID/别名防篡改，不证明 peer 执行了其 Role Skill，也不证明 inbound `to` 的自身名字（被证明的是 dispatch 收件方 == inbound `from`）；需要改 Link/Role 字段或无法观察真实事件时返回 `TECHNICAL_UNKNOWN` / 对应 typed blocker，不新增第二来源或 Host/Link 改造。
