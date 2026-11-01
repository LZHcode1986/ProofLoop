# Framework Runtime Owner（`.agents/contracts/framework/runtime.md`）

Framework Owner 迁移方案 §3.3 产物。本文件是 **MES operational transaction / append-only / canonical identity / no newest-wins / Git-worktree-runtime mechanical ownership / public mechanical CLI / fail-closed / no second durable state** 的唯一 normative owner（Framework Owner 迁移引用清单 §3.7 迁移目标）。产品 `tech-spec/*` 只保留 requirement / traceability + pointer，不复制本文件机器语义正文。entity marker 语义按 `authority-entity-markers.md`。

---

<!-- proofloop:entity id="mes-operational-transaction-boundary" kind="seam" -->
## mes-operational-transaction-boundary：MES operational transaction boundary

- Brain/Host 是 semantic mutation initiator / authorization owner；它提交一个有界**高层 semantic event**：事件只表达已接纳的 structured outcome / Brain-owned disposition / transition authorization、目标 scope/subject，以及不能从 current durable relation 唯一推导的必要 evidence/basis。它不提交完整 snapshot、retention list、由 caller 组装的 `submitted ∪ retained` 状态，也不把 durable MES output envelope 当作 request schema。Role Agent、Worker、Verifier 不直接调用 durable MES writer。
- Brain-facing semantic event 不要求 caller 预先构造 `MesFactEnvelope[]` 或等价 durable fact delta；凡 `fact_id`、`result_ref`、current cycle/generation、predecessor、current Work lineage、`plan_binding` 或其它 identity/relation 能由 current durable state + 本次 accepted outcome 唯一解析，必须由 MES materializer 解析/生成。Authority 明确指定为 semantic source identity 的 caller input（例如新 Delivery cycle 的 opaque `delivery_cycle_id`、dispatch 的 `actionToken`）可随事件提供，但其 durable placement/inheritance 仍由 MES owner 物化/校验。
- MES operational transaction layer 是唯一 normal durable mutator。每次 transaction：读取并锁定当前 root-bound snapshot → 校验来源授权、对象、refs/digests、重复冲突与写入安全 → 从可信记录与本次已接纳成果/真实授权来源唯一解析必要 identity → 物化真实发生的 facts/relations → 默认保留 unrelated durable fact IDs → 校验完整 resulting set、relation closure、idempotency → 内部 `MesSnapshotStore` atomic persist。缺少非关键过程记录不构成成果拒绝条件；无法安全证明新写入 binding 时只拒绝受影响写入，不补造历史，不撤销已有可靠接纳。
- Brain 可在控制决策时读取 MES/status/durable facts，但 routine persistence 不得要求 Brain/Host 为了"把已决定的 transition 落盘"而读取 raw snapshot/container、计算 snapshot SHA/count、手工验证 retained set、直接 import/call `MesSnapshotStore`、binding/validation helper 或低层 fact-delta transaction API。任何 retained internal fact-delta API 不构成 NORMAL Brain-facing semantic event seam。
- transaction 的成功结果只报告本次 materialized fact/relation refs 与 Git/basis facts；它不输出 next action，不承担 route、dispatch、reasoning，不复制 Authority/Skill。
- normal transaction 只允许 append/update 当前语义定义的 projection；不得把 caller 未提交的旧 facts 当作删除指令。异常、validation、binding、权限或持久化失败均 no-write；不得自动 retry。
- **并发互斥与上一版状态保留**：同一 canonical root 的 read→materialize→validate→persist critical section 必须保持互斥；**持锁事务仍存活时，不得因它超过任何固定时长而把锁判定为 stale 并夺取**（stale 判定必须区分 owner 已死与 owner 存活但慢），否则两个 writer 可能同时进入 critical section 并覆盖 current/previous。持久化时先以**临时文件 + 文件 fsync + 原子 rename + 目录同步**把**写前 current 的原始字节**保存为 `.proofloop/mes/snapshot.previous.json`（只保留最近一版），随后以同等持久化纪律原子替换 current；保存 previous 失败则不替换 current；无变化不轮换；首次空库不创建。previous 是**附加只读核对材料**，不是第二 store、第二事实来源或第二恢复路径，也不参与正常业务读取。**no-write 的适用范围**：no-write 保证针对 **current 中的事实状态**；previous 是否已轮换须按崩溃窗口如实判定，不得笼统声称「两个文件都保持原样」。两个文件**不构成双文件原子事务**；崩溃、同步失败、并发或重启时如实报告实际结果（不得报告成功，也不得断言「确定没有写入」），不自动回滚、不自动重试。

<!-- proofloop:entity id="mes-stage-retirement-boundary" kind="seam" -->
## mes-stage-retirement-boundary：Stage 退场机械事务边界

- Stage 退场是唯一允许从 durable snapshot 移除已保全批次的机械路径（contracts §2.6：集合只可随真实退场缩小）。它不是 NORMAL semantic event，不改变普通 transaction 的 preserve-by-default，也不接受 caller 提交整表或删除列表——批次由 seam 在当前 durable relation 内按 (stage, delivery_cycle_id) 自行解析，且只随真实 Stage 退场缩小。
- 保全在先：退场前必须存在经受控 Git 边界（stage-close）提交的 Stage 目录内审计载体（原 snapshot/previous 字节、批次 envelope 载体、finding/disposition C-audit 载体与适用 forensic 原件），其 exact refs 在 D 归档 commit 树内核对，finding/disposition 部分经 history-audit seam（`readHistoryAuditFacts`）exact 回读成功；缺 fixture 明确执行授权 / 上游批次验收依据 / 三轴 PASS Review / 归档 commit / 可靠审计 refs / open HR 或跨 Stage 必要依赖 owner 任一，均 typed no-write。
- 保全来源须可证而非自报：退场请求携带保全入口自身的完整输出，其字段闭集必有 provenance（stage / cycle / 保全 commit 与 pre-commit head / audit root / carriers / 记录的批次身份 / 被验收 Review ref / 授权 ref）；每类 carrier 的 `kind` 由其规范路径唯一派生（snapshot、snapshot.previous、stage-batch、stage-findings、forensic/<basename>），重标即拒绝。
- carrier 必备类别由**保全 commit 树这一实际产出**派生，而非写死常量表：snapshot 与 stage-batch 为无条件类；previous 当且仅当该树实际承载 `snapshot.previous.json` 时必备（该文件是否产出取决于 store 上一版本 pre-image 是否存在，是制品事实）；stage-findings 当且仅当树中的 `stage-batch.json` 载体自身含 finding/finding_disposition envelope 时必备；树中存在的每个 `forensic/*` 亦必备；反向同样成立——报告了而树未承载的类别被拒绝。
- 保全 commit 须为真实 commit、其树在原（未归档）路径上逐字节承载每个 carrier、且是归档 commit 的祖先。C 审计所需 ref 集合不取自调用方清单：它由当前 durable 实际批次独立重建，故调用方缩窄记录的批次身份不能使任何应审计身份逃逸；同时保全后合法新增的批次事实仍可退场（不要求 recorded 与实际批次相等），其边界由「树中 stage-batch 载体已携带的可审计身份不得被报告遗漏」判别。记录身份不是当前批次的子集、或回读因载体解析不出 ref 而无法成立，均 typed no-write。
- 退场持久化复用原 MES 事务锁与 store 的原子持久化纪律（temp+fsync+rename+dir sync；写前 current 原字节先轮换为 previous）：Git/审计核对全部通过后才触碰 MES；persist 窗口失败按 actual current/previous 报告 typed partial-success，不自动 retry/rollback/reset、不夺锁；幂等重放按当前 durable 状态解析，批次已空即 already-retired。

- **执行授权制品的机械核对（owner 即本条；机器语义唯一来源）**：P5 归档与 P6 退场的**每个**底层入口（`stage-retirement.ts` 的 `preserve` / `plan` / `execute`、`stage-archive.ts` 的 `plan` / `execute` 及其请求校验顶端）在读取目标 Stage 批次、Review Evidence、MES snapshot、归档 inventory 等业务状态，以及做任何 Git/MES 变更之前，先完成目标根分类与该核对。允许的更早读取只有：canonical root 与目标根的身份元数据、exact ref 指向的制品字节、`commit` 的 Git 可达性与 blob 内容。缺失、时序颠倒或核对失败 ⇒ typed refusal，零 Git/MES 变更且不触碰目标业务状态。
- **制品正文与调用请求分离（避免自引用）**：制品正文闭集 `{stage, delivery_cycle_id, operation, root_class}`，`operation ∈ {preserve, p5-archive, p6-retire}`，`root_class ∈ {fixture, real-root}`；调用请求侧另持**外部** exact ref `{commit, path, sha256}`（`commit` 必填），制品字节按该 `commit` 的 `path` blob 读取、**不读工作树**。判定：`commit` 须是目标根当前 `HEAD` 的祖先或与之相同（复用既有祖先关系判定 —— `git-integration.ts` 的 `isAncestor` 与 `git-boundary.ts` 的 `isAncestorCommit` 所用的 `git merge-base --is-ancestor`，不另立 ref 集合、不扫对象库）、`path` 须在目标根内、`sha256` 须等于该 blob 字节摘要、制品字段须与本次调用逐项相等。缺 `commit` 的 `{path, sha256}`、只从工作树读取、祖先关系不成立、blob 与摘要不符、字段不符 ⇒ typed refusal、零 Git/MES 变更。禁止进入制品正文的语义：签发者身份解析、批准有效性、Brain 的语义授权决定、route / next action——携带即 typed refusal；机械条件满足与签发者是否有权是两件事（见下条真实性上限）。
- **目标根分类与隔离（构造性边界）**：`root_class` 只是授权范围声明；实际根身份由 Runtime 独立解析（canonical root realpath、目标根 realpath、Git common repository）并与声明交叉核对，不信任调用方自报。目标根与 canonical realpath 相同、或与 canonical 根共享同一 Git common repository ⇒ 属 real-root。real-root 在**任一**入口（plan / dry-run、preserve、execute）typed refusal、零 Git/MES 变更；只有该项目 Authority 显式开放真实根执行且已取得用户执行授权时才可接受，放宽须改 Authority 并单独验收——默认关闭。显式拒绝谓词即 `assertLegalTargetRoot` 的反向谓词。**真实性上限**：exact ref 与 digest 只证来源定位与字节完整性，不证签发者权限，也不等于「用户已授权」；该校验是 tripwire，不解释 credential、不判断授权是否应当被给出（与 `commit-boundary.md` 同义）。

<!-- proofloop:entity id="mes-binding-critical-identity" kind="oracle" -->
## mes-binding-critical-identity：Binding-critical identity ownership

- `verification_result_ref`、current `delivery_cycle_id`、accepted Plan identity、canonical Work/Task/Result relation 与 terminal predecessor/currentness 等 binding-critical identity，若能从 current durable relation 唯一解析，必须由 MES transaction layer 解析并 materialize；caller 不负责复制或拼接 canonical identity。新 cycle 的 opaque `delivery_cycle_id` 仍由 Brain 在 Propose completion 时生成，因为它是新的 semantic source identity，不是从既有 relation 派生的 current identity。
- current accepted Plan generation 与 Work lineage tip 用于识别当前新提交的授权来源；新写入的绑定必须精确校验。旧 generation / Work 的真实成果按 `outcome-recording-and-reuse`（.agents/contracts/framework/execution.md）复用，不因非 tip 身份归为 relation-invalid。
- submitted binding 与该新事件的 canonical 授权 relation 不一致，或来源/对象/ref 无法证明时 atomic fail-closed，snapshot bytes 与 fact identities 不变。合法历史 producer ref 在依赖/复用场景按自身 provenance 验证，不强制等于 consumer 的 current identity。
- relation resolution 不使用 insertion order、fact filename、ref spelling、timestamp、Git recency、status projection、newest-wins 或第二 pointer/store。

<!-- proofloop:entity id="mes-invalid-history-oracle" kind="oracle" -->
## mes-invalid-history-oracle：Invalid immutable history

- 错误、伪造、misbound 或关联无法证明的事实保持 readable/auditable，但不能作为完成依据；restart/rehydrate 不得把它们静默变成有效记录。不得 delete、rewrite、silent-correct、backfill 或 newest-wins。
- 仅被 Work/generation succession 取代的合法事实不是 relation-invalid；它不授权旧 token 的新提交，但其成果有效性与复用按 `outcome-recording-and-reuse` 判断。currentness projection 不能反向否定成果。

<!-- proofloop:entity id="mes-maintenance-recovery-boundary" kind="seam" -->
## mes-maintenance-recovery-boundary：Maintenance/recovery implementation boundary

- 当共享 MES writer 可能破坏历史或关联而被冻结时，修复该 writer 使用独立、bounded、可审计的 maintenance/recovery seam；不依赖 unsafe NORMAL writer，不写该 frozen store 的 NORMAL PVR/PA，不 revival `PRE_MES_BOOTSTRAP`，不制造 fake facts，不建立第二 MES、shadow store、补账队列、后台重试或 controller。独立业务工作是否暂停另按 `outcome-recording-and-reuse` 判断。
- seam 的 entry basis：current canonical Technical Authority、exact Git branch/HEAD/worktree、root-bound forensic/audit refs、frozen snapshot SHA-256/fact count，以及 Brain 的 bounded recovery authorization。`MES_MAINTENANCE` 的 mode/packet/API/result/ACK/CV/Review/Git lifecycle 由本 owner 的 packet/task-acceptance 实体、`.agents/contracts/brain/integration.md` 与对应 Role Contracts 闭合，不由 status 或 stale recovery candidate 推导。
- implementation/CV/Review、exact incident regressions、fresh exact-bound recovery candidate 与独立 SPV 完成后，才允许一次 controlled recovery transaction；成功后立即恢复 quarantine，fresh rehydrate/relational audit/restart reconstruction 通过后由 Brain 决定 affected Stage/cycle `resume` / `replan` / `restart`。
- 任一 digest、binding、scope、verification、transaction 或 audit failure 都保持 quarantine、no-write、no retry；maintenance evidence 不是新的 operational state source。
- `MES_MAINTENANCE` 是已成立共享 snapshot integrity incident 的 branch-specific repair mode，不是所有记录故障的必经 lane。进入必须有 unsafe writer 的 quarantine、exact frozen SHA/count、root-bound forensic/audit、current Authority/Git、recovery candidate/fresh SPV 与 Brain bounded authorization；只用于修复冻结资源，受影响写入恢复经 fresh rehydrate/audit 后退出。独立安全工作不须等待该 mode 结束。
- `MES_MAINTENANCE` 的 Work Packet、Task Result/`TASK_RESULT_ACK`、CV 与 maintenance Review 都是 Git + canonical Authority/Plan + immutable forensic/audit/frozen-source 的结构化 Link evidence；不要求或产生 MES `work_id`、`result_ref`、PVR、PA、Task/Work/Finding/Git operational fact、`STAGE_ACCEPTED` 或 `PROJECT_READY`。Brain 只校验 binding 与 evidence，不为本 lane 组装 snapshot。
- `MES_MAINTENANCE` 复用现有 Worker、Slice-level CV、`slice-output`、Integration 与 Stage Reviewer 的机械能力，但每个 owner 必须走本 mode 的 evidence-only 分支；Git commit/ref 是 Git 事实，不回写 MES。Agent/Brain loss 只能从 current Authority、recovery Plan/Map、Git refs/commits、frozen digest/count、forensic/audit 重建，不能恢复 hidden session 或 Link narrative。

<!-- proofloop:entity id="mes-integrity-recovery-branch" kind="seam" -->
## mes-integrity-recovery-branch：MES integrity recovery branch（非 phase）

`MES_MAINTENANCE` 是 MES integrity hard-freeze 成立时的 branch-specific execution mode，不新增 MES Stage/Slice/Task 状态。它按 recovery candidate Plan + current Technical Authority/Git + frozen/forensic/audit binding 启动 Worker，经过 evidence-only Task ACK、Slice CV、`slice-output`、机械 Integration 与 maintenance Review；所有产出是 Git/结构化 Link evidence，不形成 MES Work/Task/Result/Finding/Git facts，且不能产生 `INTEGRATED`、`CLEANED`、`STAGE_ACCEPTED` 或 `PROJECT_READY`。全部 maintenance evidence 关闭后，Brain 才可进入单次 controlled recovery transaction。

<!-- proofloop:entity id="append-only-no-backfill" kind="oracle" -->
## append-only-no-backfill：MES disaster re-baseline（NORMAL recovery）

- MES history 是 append-only immutable；保留失败事实、保留故障现场、保留已接纳成果；backfill/silent-correct 一律禁止。
- 共享 MES writer integrity 故障（含 snapshot replacement/rehydrate 期间）按 `outcome-recording-and-reuse`「故障影响」判定；受影响 lane 保留 worktree 与 MES facts，返回 typed recovery/integrity blocker，public `status` projection 不授权 lane；writer 修复进入 `mes-maintenance-recovery-boundary`。
- 恢复重建 basis 是 current Authority、exact Git/status、可靠接纳成果、frozen/forensic/audit refs（维护场景）与 actual code reality；不先补齐非关键 MES 历史。

<!-- proofloop:entity id="mes-initialization-contract" kind="seam" -->
## mes-initialization-contract：MES initialization 与 Planning-entry contract

MES initialization 是独立基础设施动作，不新增 MES 阶段状态：

1. MES initialization 是 root-bound、幂等、可重读、fail-closed 的独立动作；只在 `.proofloop/mes/init.json` 写最小 closed initialization metadata（schema / initialization version），不产生 operational facts。
2. initialization metadata 与 MES operational facts 分离；初始化不写 accepted Plan / Git basis / status / Authority refs / delivery cycle / status tuple / operational fact payload。
3. 已有合法 `seed.json` 的 store 计为 initialized；由 authorized controlled recovery 建立 durable `recovery_baseline` epoch 的 post-recovery store 同样计为 initialized（其上保留的 legacy seed record 是 non-authorizing compatibility history，不使其 fail closed）：两种情况都不要求、不自动创建 `init.json`，不重写 seed/snapshot。
4. 新项目 initialization 后 `initialized = true`、snapshot facts 可为空；重复初始化 idempotent；present-but-corrupt init metadata fail closed。
5. canonical Authority path presence observation 只返回四个 canonical path（`PRD.md`、`tech-spec/architecture.md`、`tech-spec/contracts.md`、`tech-spec/acceptance.md`）的 present / missing / unreadable。
6. presence observation 是 read-only，不读取或判断正文语义，不产生 `PROPOSE_READY`，不决定 Propose 内补文档顺序。
7. `PROPOSE_READY` 只能由 Brain 按当前 Propose completion criterion 接纳 Propose 完成后成立。
8. Brain 只有在 MES initialized + current `PROPOSE_READY` 时 dispatch Planning（Planning-entry gate 属于 Brain，Planner 不重复检查）。

初始化完成后，业务流程由 Brain Workflow 推进；MES 按 `PROPOSE → PLANNING → EXECUTE → REVIEW → STAGE_ACCEPTED` 投影这些阶段的观察状态，不推进流程。MES initialization 本身不产生 MES Result 或状态迁移，首个 operational fact 由正常 Planning lifecycle 产生。该状态模型的枚举与派生规则由 `status-projection-contract` 拥有。

<!-- proofloop:entity id="current-terminal-public-status" kind="seam" -->
## current-terminal-public-status：Current terminal public status

- 在满足既有 accepted-stage support 且 current delivery cycle 无 open `HUMAN_REQUIRED` condition 时，Brain 授权该 cycle 的 `PROJECT_READY` semantic event；MES transaction layer materialize terminal fact。该条件是 terminal relation closure，不是新 Project Gate；open `HUMAN_REQUIRED` 期间 unrelated work 仍可继续，terminal write 在存在 open condition 时 fail closed / no-write。planned Stage 集合来自 active Project Stage Map，MES 不读取或生成 Map。
- **Cycle-terminal relation shape is closed for new writes:** 新 NORMAL `project_ready` terminal 顶层携带 `delivery_cycle_id` 与 `supersedes_project_ready_ref`；无 retained cycle-bearing terminal 时该字段为 `null`，否则指向唯一前序 chain tip（含 retained compatibility anchor）。字段 terminal-only；不是 `plan_binding`/`scope`/`result_ref`/新 fact kind。
- **Compatibility is explicit and read-only:** legacy terminal facts 缺 `delivery_cycle_id` 和 `supersedes_project_ready_ref` 保持 history-only；带 `delivery_cycle_id` 但缺 `supersedes_project_ready_ref` 的 retained terminal 是 `legacy_cycle_anchor`（自身 support closure 仍有效、可作新链根、永不 backfill/rewrite/新 emit）；新 cycle-bearing terminal 必须同时携带两键，新 half-new shape 是 invalid 而非 guess。
- 历史 `PROJECT_READY` terminal 按自身 planned Stage set 与 delivery/planning basis 验证；后续 cycle 的 accepted Stage 或 terminal 可以共存但不得使历史 relation 失配，current workflow state 不由历史 terminal 单独推导。
- terminal 缺失/冲突/snapshot 不匹配 → `RESULT_INVALID` no-write；保留既有 support facts。

<!-- proofloop:entity id="current-terminal-currentness-oracle" kind="oracle" -->
## current-terminal-currentness-oracle：Current terminal currentness

- current terminal = 该 delivery cycle cycle-bearing `project_ready` succession 链的唯一 tip；tip 不唯一、链损坏/循环/悬空/stale predecessor、cross-terminal target 或无法证明唯一 tip → status `AUTHORITY_GAP`、write `RESULT_INVALID` / `RESULT_BINDING_MISMATCH`，保留最后有效 snapshot；不得用 insertion order / Git recency / filename / Map guess 选 current。
- `PROJECT_READY` planned Stage set 缺失、重复、未排序或与该 terminal 自身 durable accepted-stage support 不等 → `RESULT_INVALID` / `RESULT_BINDING_MISMATCH` no-write；MES 不读取 Map、不丢失历史 terminal 支持事实；后续 cycle 不改写旧 terminal。
- **Terminal validation precedes selection:** validate every `project_ready` relation against its own cycle-scoped accepted-stage supports. New cycle-bearing terminals must contain both top-level `delivery_cycle_id` and `supersedes_project_ready_ref` (the latter is `null` or an exact ref); a retained pre-update `legacy_cycle_anchor` may omit only the predecessor field, while a no-cycle legacy terminal omits both. A malformed or half-new submitted terminal is not treated as history（fail closed，不按历史猜测读取）。
- **Succession relation:** each non-null `supersedes_project_ready_ref` resolves by exact `fact_id` to one legal cycle-bearing `project_ready` terminal (including a retained `legacy_cycle_anchor`) with a different `delivery_cycle_id`; self-reference, missing/non-terminal target, duplicate target (branch), repeated cycle ID, and directed cycle fail closed. All cycle-bearing terminals in the resulting durable set must form one acyclic chain. The unique current terminal is the sole chain tip (the terminal not referenced by any successor); zero or multiple tips are `AUTHORITY_GAP`. A retained anchor is a compatibility root; a newly written chain root has `supersedes_project_ready_ref: null`.
- **Active-cycle precedence:** `open_cycle_ids` is the distinct set of cycle IDs carried by stage-scoped PVR/PA facts for which no legal matching terminal exists. A cycle-bearing planning cohort with no terminal is open even when all its accepted-stage supports exist; that case projects `PRE_TERMINAL` / `STAGE_ACCEPTED`. More than one open cycle is ambiguous and fails closed. Exactly one open cycle is current and suppresses the older chain-tip terminal from current status. Public `project_terminal` adjunct 只在 human/JSON/detail 观察 `CURRENT_PROJECT_READY` / `HISTORICAL_PROJECT_READY` / `PRE_TERMINAL` 三态，adjuunct 是 projection-only，不新增 MES phase。
- **Planning generation currentness:** 对 current cycle 内每个 stage-scoped planning cohort，(stage, cycle) 的 cycle-bearing `plan_acceptance` chain 必须恰有一个 tip = current accepted generation；多 tip、branch、有向环、stale predecessor 或无法从 durable facts 唯一解析 → typed `AUTHORITY_GAP`。candidate `planning_verification_result` 只是 pre-accept evidence，不参与 currentness 选择，因此同一 (stage, cycle) 的多份 candidate revision 不再构成 ambiguity；无 cycle-bearing generation 时该 Stage 处于 pre-accept PLANNING，candidate-only facts 不得被当作 accepted。
- **Completed-cycle selection:** when `open_cycle_ids` is empty, the unique validated chain tip supplies current `PROJECT_READY`. If no cycle-bearing terminal exists, a valid legacy terminal is history-only; status must not fabricate a current cycle. Current selection never consults terminal insertion order, fact ID ordering, Git recency, filenames, Map lookup, timestamp, `actionToken`, transport metadata or a second pointer/state source.
- **Write/recovery closure:** Brain 授权新的 current-cycle terminal semantic event，不修改旧 fact，也不选择 predecessor；MES materializer 在 transaction 内从 current durable terminal relation 推导新 terminal 的 predecessor（无 retained cycle-bearing terminal → `null`；否则 → current unique chain tip），并验证 complete resulting terminal graph，包括 compatibility anchors、terminal/support cycle equality 与 exact closure。任何 missing target、duplicate/conflict、cross-cycle edge、branch、cycle、stale tip 或 unreadable relation 都 no-write。Snapshot replacement、restart 与 rehydrate 保持相同 edge values（包括 anchor omitted predecessor）并重建相同 tip。

<!-- proofloop:entity id="status-projection-contract" kind="oracle" -->
## status-projection-contract：status 一级/二级投影（sparse / counters / phase / generation-filtered）

status 是**只读 derived projection**，不是 process state 或第二状态机：从 root-bound MES snapshot / seed 读取，不写 MES、不输出 route/next action/Stage graph。`semantic_owner` 与 `waiting_for` 完全从 Current Operational Basis 派生（例如 Slice candidate ready → `semantic_owner=code-verifier` / `waiting_for=verifier_result`；Slice 被依赖阻塞 → `waiting_for=<blocker>`），绝不代表某个 Herdr pane/Agent 正在运行，也不新增 `owner` durable fact、本地 token 或第二状态机；重启后同一 facts 投影出相同 owner/waiting-for。

**L1 sparse projection**：默认只显示 `scope` / `phase` / non-zero anomaly counters。`required_skill` 已从 status surface 退役（不再出现在 L1 输出、不引导 Skill 加载、不新增 `required_docs` / `required_contract` / `workflow_refresh` 替代字段）；legacy seed / 旧 status tuple 仍含该字段时只作历史 observation，不重新投影、不作为 routing/dispatch authority、不迁移为新字段。

**Sparse anomaly counters**（`0` 不显示，`>0` 才显示）：`replan / blocked / repair / recovery / human_required / finding / cleanup`。counters 是 derived projections，不是可变 counter state，也绝不读 seed tuple；每个实现的 counter 必须有 Authority 闭合的 durable opening/closing predicate：

- `blocked` — 当前被 dependency 阻塞的 Slice 数，从 current attempt Task 的 `blocked_by_task_id` / `depends_on_task_ids` projection 派生（依赖链上的 descendant Task 不重复计数，一个 Slice 只计一次）；blocker 在 current lineage 内 durably 消失即关闭。L1 是 operational summary，具体阻塞展开由 L2 `blocked_by` 提供。
- `cleanup` — 当前 integration git fact 已存在而 cleanup git fact 尚未存在的 Slice 数（同一 current attempt）；cleanup git fact 在 current attempt 出现即关闭。
- `finding` — 等待 Brain 仲裁的 Finding backlog：actionable `FINDINGS/BLOCKED` finding 里尚无 durable Brain disposition 的数量，**与 Finding 是否携带 `slice_id` 无关**（stage-only Review Finding 同样计入）。currentness 由共享 Current Operational Basis（`basis.isCurrentOperationalFact`）判定：Slice-level Finding 受 current Work attempt 约束，stage-only Review Finding 按 Stage / current accepted generation 判定；**不为 Stage Review 新建 attempt 状态、不新增 counter key**。出现 current/authorizing durable `finding_ref → finding_disposition` 边才关闭（历史/superseded generation 的 disposition 不能关闭当前 backlog）。这是 arbitration-pending 语义，不是"defect 是否修好"。
- `replan` — current accepted `PLAN_GAP` disposition 对应的独立 Finding 数；successor accepted generation / currentness 使该 finding/disposition 变为 non-current 后关闭。
- `human_required` — distinct OPEN Finding 数（**cycle-level**）：origin = historically-valid ACCEPTED `USER_DECISION_REQUIRED` disposition（own-generation historical-origin predicate 重启可重建；currentness-superseded history 仍可作为 origin，普通 relation-invalid history 不行）；condition-currentness 与 disposition currentness 分离（不依赖 current accepted Plan generation）；close = Finding-level resolution relation（REPLAN exact-bind 新 accepted PA / RESUME 自身即 closure evidence）。affected Work 可暂停而无关 Stage/Work 继续，因此从 full current-cycle facts 计算并合并进 stage-scoped / STAGE_ACCEPTED / between-stage 每种 public observation。L2 按 affected work（finding.work_id origin，不转绑）投影 `semantic_owner=brain` / `waiting_for=human_decision` + qualifying disposition refs；stage-only Finding 保持 Stage locality，不强制进 Slice。
- `repair`、`recovery` **当前不实现**（无可靠 durable closing predicate，FR-003 需求保留，不伪造、不静默删除）：`repair` open 可知但 bounded Worker repair → same CV recheck → PASS 未进入 MES durable closure relation，close 不可机械证明，不得用 later PASS / fact order / Git recency 猜测 close；`recovery` 的 `recovery_baseline` 是 disaster-recovery 预映象，不是 generic recovery-open 状态。

M2 partial counter projection ≠ FR-003 final completion：缺失的 counter key 意味着"该 counter 尚无可授权的 durable projection"，不等于 count 已证明为零。

**L2 detail projection**：按需下钻 Stage / Slice / Task / Work 明细，允许包含：current work、owner、waiting verifier、blocked_by、replan/repair/recovery、latest Result/Finding ref、candidate/integration Git ref、cleanup pending。Stage detail（如有）只来自 durable Stage facts；status 不读取 Map、生成 Stage graph 或输出 next action / route。MES 不输出"建议下一步"；Verifier 不需要默认读取全量 MES，其 target、Authority/Plan/Git basis 由 dispatch packet 提供；MES 状态本身不能成为 PASS/FINDING 证据。

**Phase / scope currentness**：status 的 phase/scope 只属于 current operational cycle；没有开始新 cycle 时可以附带历史 `PROJECT_READY` detail。历史 terminal 不单独产生 route/next action，进入新 cycle 只能由新用户工作或实质变更 Routing Boundary 触发。**Generation-filtered phase**：current phase 展示当前 cycle/授权 generation 的活动，不把旧 generation 的 Review/Work 误投影为当前执行；共享 oracle 区分 superseded provenance 与真正 relation-invalid；旧成果按 `outcome-recording-and-reuse` 复用，未受影响的完成不能仅因投影换代显示为需要重做。status 不做有效性裁决或另建 currentness classifier。

**Current-cycle predicate（与 `current-terminal-currentness-oracle` 共享）**：status 的 current-cycle predicate 先校验 terminal relation，再计算 cycle-bearing PVR/PA 中无合法 matching `PROJECT_READY` 的唯一 `open_cycle_ids`；恰有一个 open cycle 时以其 `delivery_cycle_id` 与 stage-only `scope.stage_id` 取得 current Stage，并按既有 scope 形状过滤 facts（stage-only Review `work`/`result`/`finding` → `REVIEW`；task 或 slice/task-scoped execution fact → `EXECUTE`；否则 `PLANNING`，所有 accepted-stage supports 则为可区分的 pre-terminal `STAGE_ACCEPTED`）。无 open cycle 时以 validated terminal succession chain 的唯一 tip 作为 current legal `PROJECT_READY`；无 chain 时 legacy terminal 仅为 history；无 open cycle 且 tip cycle 的 candidate Stage 集合大于 1 且全部已有 same-cycle accepted-stage support（无唯一 in-flight Stage）时，投影 project-level `cycle-closed` observation（ascending `accepted_stage_support_ids` + projection-only `project_terminal` adjunct = `CURRENT_PROJECT_READY`），不 fail closed，也不产生 per-Stage `scope/phase` tuple。缺失/重复/跨 cycle/无 stage provenance/多 open cycle/多 tip/链损坏均 fail closed typed `AUTHORITY_GAP`；`task` fact 不能从 current scope 候选中遗漏；status 不输出 route/next action/Stage graph。
- **phase 归属**：phase 是从 current-cycle facts（含显式 `evidence_basis` 取得的 Evidence-derived view）推导的观察词汇。派发、路由、Finding 仲裁与完成条件属于 Brain Workflow；phase 不是流程控制输入，也不构成 Review 完成或 Stage 接纳的证明。本 entity 拥有 phase 的枚举与派生规则；`execution.md#/entities/stage-readiness` 拥有 readiness 判定。

<!-- proofloop:entity id="finding-disposition-contract" kind="oracle" -->
## finding-disposition-contract：Brain-owned finding disposition（FINDING_DISPOSITION durable relation + classification set semantics）

Verifier 只提交 verdict、finding evidence 与 claim，不拥有最终 workflow classification（信封字段以 verifier Skill template 为准；本 entity 只规定 durable relation 与 set semantics）：

- **Route ownership**：`AUTHORITY_GAP` 是 Planning/SPV 在 Product intent → current Technical Authority → grounded current reality handoff closure 中的合法 claimed route（覆盖 PRD obligation 缺失/矛盾，以及 Product intent 不变但 bounded code/runtime reality 反证 current Technical Authority 的情况）。Execute/CV/Stage Reviewer/General repair 的 normal claimed route 不包含 `AUTHORITY_GAP`；实现选择走 `PLAN_GAP`，技术未知走 `TECHNICAL_UNKNOWN`，Authority 完整的 Runtime 问题走 normal repair/planning。
- **NORMAL materialization**：Brain 将仲裁作为 Brain-owned disposition semantic event 发起；MES materializer 生成 `FINDING_DISPOSITION` durable fact，并从 current relation 解析/校验 `finding_ref` 等可推导 durable identity；`accepted_route_code` 与 bounded reason/basis 仍来自 Brain 的实际仲裁。`ACCEPTED` 时真正驱动路由的只有 `accepted_route_code`；`VERIFIER_OVERREACH` 时 `accepted_route_code` 必须为空，不自动触发 producer repair、Replan 或 `HUMAN_REQUIRED`，而是修正 verifier packet/scope/basis 后回 verifier lane。disposition 不创建 disposition log 或第二 result store；若分类本身丢失，Brain 只从 Git、Authority、Plan 与当前 Finding 重新分类或重新运行 verifier。
- **CV currentness 排除**：被 `VERIFIER_OVERREACH` 驳回的 finding 所在 CV result 不参与 currentness 匹配——仅当该 result 的全部 bound finding 均被 `VERIFIER_OVERREACH` 驳回时排除；部分驳回的 result 仍按自身 verdict 参与，候选集全被排除仍 fail closed（`none`）。
- **CV currentness 排除（EVIDENCE_GAP）**：一轮 CV result 的全部 bound finding 均被 `ACCEPTED` 且 `accepted_route_code = EVIDENCE_GAP` 裁决时，该 result 同样不参与 currentness 匹配（裁决缺陷在 lane 树之外的 artifact/证据层，合法修复不改变 lane basis，verifier lane 对同一 basis 重答）；`ACCEPTED` 的其他 route code 不排除（lane 树是缺陷 owner，同 basis 后轮 PASS 仍被卡住），部分裁决或混合 route code 的 result 仍按自身 verdict 参与。
- **Finding classification set semantics（Authority Closure，同一 Finding 的 Brain classification 必须唯一可解释）**：对同一 Finding 的全部 historically-valid `ACCEPTED` dispositions 做 set 语义——distinct `accepted_route_code` 数 = 1 → classification 可用；同 route 的 duplicate disposition → 可 collapse，不重复产生 route/counter condition；distinct `accepted_route_code` 数 > 1 → classification ambiguity，fail closed（不得任选一个、不得 insertion-order / newest-wins）。该规则是 finding arbitration 的共享规则：`HUMAN_REQUIRED` origin（`human-required-condition`）、`replan` counter（`status-projection-contract`）与任何 accepted-route 驱动的投影都必须先通过本 set semantics 得到唯一 classification。同一 Finding 同时携带 `USER_DECISION_REQUIRED` 与 `PLAN_GAP` 两条 ACCEPTED dispositions 属于 ambiguity → 相关投影 fail closed，不产生 `human_required + replan` 并存的可解释矛盾。
- `finding_ref` 的解析/校验按 `mes-binding-critical-identity` 的 exact-fact_id 规则执行；disposition 本身走 `mes-operational-transaction-boundary`（no-write / no-retry / 唯一 mutator）。

<!-- proofloop:entity id="human-required-condition" kind="oracle" -->
## human-required-condition：HUMAN_REQUIRED operational pause（condition origin / currentness / resolution / locality）

`HUMAN_REQUIRED` 是 Brain 接纳真实用户决策缺口后形成的 operational pause，不是 verifier 自行 route，也不是全局项目阻塞：

- **pause 语义**：affected work 进入 paused 状态，`human_required` counter 增加；只有真实 dependency descendants 记录 `blocked_by`，无关 Slice/Task 保持 runnable。counter 只进入 status sparse projection（`status-projection-contract`）；只有当前 runnable frontier 确实依赖该决定，或需要明确 Product/Authority 输入时，Brain 才形成具体 PM decision request。人类输入返回后，先由 canonical owner 吸收，再判断 Authority、accepted Plan、goal/acceptance、dependency graph 或 proof boundary 是否改变；改变时先走 impact-based Replan 和 fresh SPV（如 Plan 改变），仅解除 operational blocker 时才直接 resolve pause、重算依赖并 resume。等待 Replan 的工作不得通过直接清零 `human_required` 伪装成 runnable；应保留明确的 replan/blocked operational fact。
- **Condition origin（own-generation historical-origin predicate，重启可重建，Authority Closure）**：一个合法 `HUMAN_REQUIRED` condition origin = Finding F + 至少一条 qualifying disposition D。historically-valid 的判定不得依赖"写入时曾通过 store 校验"的会话记忆，restart 后必须对 F/D 自己绑定的 generation/relation 重新做完整验证：① `D.finding_disposition = ACCEPTED`；② `D.accepted_route_code = USER_DECISION_REQUIRED`；③ `D.finding_ref` exact-resolves 唯一 durable Finding F（exact fact_id resolution）；④ F/D 的 canonical binding identity 自洽（`accepted_plan_ref` / `source_candidate_plan_ref` / `verification_result_ref` / `plan_digest` / `delivery_cycle_id` 一致）；⑤ F/D 所 bound 的 accepted generation 在 durable set 中真实存在且其自身 PVR/PA closure 合法（`plan_acceptance` supersedes 链 + 其 `planning_verification_result` 支持可重建）；⑥ stage / cycle exact-match（F/D 与 bound generation 的 `scope.stage_id` 相同、`delivery_cycle_id` 相同）。
- **允许的唯一 currentness 差异**（origin 仍有效）：后来被合法 generation succession（`supersedes_plan_acceptance_ref`）supersede；或后来被合法 Work succession（`supersedes_work_ref`）supersede。**不构成 origin**：typo/misbound、ambiguous、relation-unverifiable、never-valid historical garbage。注意：不能简单把 generic `classifyInvalidHistory == superseded` 当作 origin-validity oracle——generic classifier 会先命中 superseded-generation，它不能天然证明该历史 fact 没有其他 relation defect；origin 合法性必须由上述 own-generation predicate 完整重建（条件 1-6 全通过，仅 currentness 差异可被 succession 解释）。
- **Condition-currentness（与 disposition currentness 分离）**：`Condition(F) OPEN iff` ① F 有至少一个 historically-valid ACCEPTED `USER_DECISION_REQUIRED` disposition；② origin 的 `delivery_cycle_id` == 当前 relevant cycle（不依赖 current accepted Plan generation）；③ 不存在 F 的合法 `HUMAN_REQUIRED` resolution。source disposition 保留自身 generation / Work 的历史来源，不冒充当前新提交；这不是成果自动失效判据。condition 使用独立投影谓词，既不因 Work/generation supersede 关闭等待，也不因等待存活否定已有成果。
- **Counter / locality**：`human_required` = distinct OPEN Finding 数（与 `replan` 同构；同一 Finding 的 duplicate qualifying dispositions 只计 1）。origin provenance = `finding.work_id`；locality = `finding.scope`（slice-scoped → 该 Slice；stage-only → Stage-level planning/review locality）。condition 跨 Work/generation 存活但不转绑新 Work ID、不变成全项目 blocker。
- **Condition resolution（A4 relation，字段级方向；具体 fact kind 名称由 MES Contract / Runtime owner 决定）**：`source_finding_ref` / `source_disposition_ref` / `resolution_kind = REPLAN | RESUME`。`REPLAN`：`resolution_plan_acceptance_ref` required，且 REPLAN resolution 与其 target fresh `PLAN_ACCEPTANCE` 必须由同一个 Evidence unit 原子承载（`family-human-required` 的 REPLAN 形状：resolution + fresh PVR + fresh PA + `plan-acceptance-support` + `plan-acceptance-succession` + `hr-plan-target`；原子 causal rule，不允许事后拿已有 PA 关闭 condition）；target PA 必须与 source condition same Stage / same delivery cycle、由 fresh PVR 支持、supersedes 该 unit 之外的前一 generation tip、成为 resulting set 的唯一 new/current generation tip、`resolution_plan_acceptance_ref == gN.fact_id`（exact-ref）——这样能机械证明"这次 generation 就是吸收该 human decision 后产生的 Replan"，pre-existing / unrelated PA 不能关闭。`RESUME`：无 Plan target；resolution record 自身即"human decision 已被 canonical owner 吸收且无需 boundary-changing Replan"的 durable evidence。`source_disposition_ref` 必须 exact-resolve 到 qualifying disposition（ACCEPTED + `USER_DECISION_REQUIRED` + `finding_ref == source_finding_ref`）；resolution 是 Finding-level closure。一个 Finding 至多一个有效 resolution outcome；冲突 resolution fail closed（不用 insertion order / newest-wins）。resolution 不改变 source Finding/disposition 的 generic currentness classification；不新增"resolution 后 disposition non-authorizing"规则。
- **Task / dependency 语义（v4 锁定）**：pause 不改写 Task status、不写 fake `blocked_by=HUMAN_REQUIRED`、不撤销已 accepted Task Result、不把已 COMPLETE Task 重新当未完成；dependency descendants 只用现有 dependency-ready 规则（predecessor output 未 accepted → barrier 阻塞；已 accepted → 满足，HUMAN_REQUIRED 不事后撤销该 evidence）。
- **Terminal interaction（v5 Authority Closure）**：当前 delivery cycle 存在 open HUMAN_REQUIRED condition 时，不允许合法 materialize `PROJECT_READY`（terminal relation closure 附加条件：no open HUMAN_REQUIRED condition in this cycle）。这不是 Project Gate，是 terminal write 的既有 relation closure 多一个条件。**闭合性判定与 condition 归属的先后（Authority Closure）**：判定顺序是先判 cycle 是否闭合、再判 condition 归属——闭合性沿用 `current-terminal-currentness-oracle` 的既有谓词（legal terminal + accepted-stage support closure），open condition 只作 terminal write 前置，**不进入闭合判据**（否则向已闭合 cycle 追加 condition 会让它自动重开）；未闭合时 condition 留在其 origin cycle；**已闭合 cycle 不再接受新的 HUMAN_REQUIRED condition**（写入 typed no-write，不得重开原 cycle，新的人类决策需求由新的 open cycle 承载）；recovery/畸形历史若出现“已闭合 cycle 携带 open condition”，status/terminal 判定必须按 typed anomaly 暴露，既不静默当作闭合、也不自动重开。历史 cycle 的 condition 在新 cycle 不计 current counter；但旧 cycle 也不靠换 cycle 伪装"决策已解决"。
<!-- proofloop:entity id="review-result-contract" kind="seam" -->
## review-result-contract：Review / terminal / finding durable relations

`.agents/contracts/brain/stage-review.md` 是 Stage Reviewer envelope 与通用 Return-code 的唯一 schema owner；本 entity 只规定 Review outcome、MES durable relation、finding evidence 与 terminal support semantics。

- Review 以 accepted Plan、Technical Authority（产品 tech-spec）与 integrated snapshot 为 basis；Outcome / Composition / Authority 三轴独立，overall verdict 遵守 no-masking：任一 `BLOCKED` → `BLOCKED`，否则任一 `FINDINGS` → `FINDINGS`，仅全 `PASS` → `PASS`。
- 非 `PASS` 的 Stage Reviewer Result 必须按 `stage-review.md` 携带有序、非空、稳定的 `finding_evidence_refs`；Brain 接纳/仲裁该 Review outcome 并授权对应 Evidence publish。正式 Review 结果（verdict 与 finding 身份）由 Review Evidence unit 持久化，且该 unit 是 verdict 的**唯一最终权威**；`PASS` 使用空数组。evidence narrative 只作传输说明，不是 durable evidence。
- **Review Finding 的身份权威**：Review Evidence 派生 finding 身份（`fact_id`）并是其唯一权威；其他来源持有的同一身份不得与该权威分歧。`FINDING_DISPOSITION.finding_ref` 与 `human_required_resolution.source_finding_ref` 必须指向同一 `fact_id`（见 `mes-operational-transaction-boundary`）。
- **Finding 事实的存续**：Brain 仲裁产生的 `finding_disposition` 是 MES durable fact，永不作为 flow-evidence unit；仲裁不使 Finding 事实消散，它继续承担修复依据、Replan 与 HUMAN_REQUIRED 来源关系。Finding 身份与历史关系在重评审后的 supersede 语义仍为 `open`（现行 identity 输入不含 integrated snapshot，无法保证重评审产生新身份）。
- **non-`PASS` Review 的 operational Finding 与双载体**：Review Evidence 是 Finding 身份的**唯一权威**，MES 中的 operational Finding 只承载执行所需的非身份字段（`verifier_verdict` / `claimed_route_code` / `work_id` 等），不构成第二权威，也不得成为「正式 Review 结果长期副本」的入口。**身份形态**：一次 Review 的 `result` 与 `finding` 是两个不同的 `fact_id`（`mes:fact:result:<stageId>:<reviewIdentity>` / `mes:fact:finding:<stageId>:<reviewIdentity>`），共享同一 Review identity；跨源比对以 Review identity 与该侧自身 `fact_id` 为键，不要求两者 `fact_id` 相等。读侧规则由 `flow-evidence-owner` 的 evidence_binding ③/④ 拥有：先验同源（同一 Review identity + 同 `scope` + 同 accepted `plan_binding` + `finding_evidence_refs` 有序序列逐项相等），再按字段层权威合并；同源不成立即 typed 拒绝，不盲选一边、不拼装。本 entity 只声明该关系语义，不规定实现。
- **引用可恢复性**：`FINDING_DISPOSITION.finding_ref` 与 `human_required_resolution.source_finding_ref` 的持久唯一解析在写入后、重启后与后续任意 MES 写入中都**不得依赖 Evidence 在线可读**；该保证由 MES 侧 operational 载体满足（`STATIC-29` 的「唯一且可重启」由此成立），权威仍属 Evidence。「Finding 只存在于 Git、每次写入都必须带 binding」不是本 Contract 的目标形态。
- 三轴全 `PASS` 且 integrated snapshot 仍匹配时，Brain 接纳 Review PASS 并授权 `STAGE_ACCEPTED`。accepted-stage support 与 Stage 正式接纳由 Review Evidence unit 承载，经本 owner 发布并经既有 readback 语义重读；MES 不写 Stage fact。不得为 Review 另造 `review_result_ref`、Review 专属 replay 字段或第二个 Stage schema。
- **Accepted-stage support 与当前要求闭合**：新 `STAGE_ACCEPTED` / terminal 写入必须有满足当前义务、snapshot 与 Review relation 的可靠支撑。旧 generation 的合法 support 保留自身 provenance；是否复用按 `outcome-recording-and-reuse` 的语义影响与证据判断，不因 generation 不同自动拒绝，不将真实历史与 relation-invalid history 混为一类。
- Review、Finding、accepted Stage 与 `PROJECT_READY` 的 durable support 在 snapshot replacement、重启与 rehydrate 后保持可重建；缺失、冲突、snapshot/binding 不匹配均 no-write。
- 现有 MES Result/Finding 的通用 identity、幂等与冲突规则继续适用；本 entity 不新增 Review-specific `result_id`、`result_payload_digest`、SPN/hash 算法、store options、helper signature 或 graph schema。
- Technical Authority 只锁定可观察行为、invariant 与 relation；具体 adapter、模块、参数和内部 producer/consumer 由 bounded TRACE 后的 execution-owned Plan 决定，不因实现选择缺少 Authority 正文而回写 Authority。

<!-- proofloop:entity id="git-worktree-mechanical-ownership" kind="seam" -->
## git-worktree-mechanical-ownership：Git worktree lifecycle 与机械边界（per Slice / per Prototype lane）

```text
create isolated worktree
→ Worker implementation
→ live CV basis（Slice worktree branch/ref + current HEAD + current diff；非 durable candidate ref）
→ CV（initial；FINDINGS 则在同一 live CV basis bounded repair/recheck）
→ CV PASS
→ Brain freeze producer writes + fresh-read live CV basis
→ slice-output（post-CV-PASS，为 current attempt 建立 candidate commit）
→ durable attempt-scoped candidate ref（proofloop-<stage>-<slice>-<attempt-scope>）
→ READY_TO_INTEGRATE → close live Worker/CV lifecycle
→ Brain/Host integration
→ INTEGRATED
→ CLEANUP_PENDING → CLEANED
```

- CV PASS ≠ INTEGRATED；Integration 由 Brain/Host 管理。
- `live CV basis` 由 Slice worktree branch/ref、当前 HEAD 与当前 diff 组成；不等同于 durable attempt-scoped candidate ref。
- canonical candidate ref 是 Slice 的 **attempt-scoped** 身份，由最终 CV PASS 后的 `slice-output` 为**该 attempt** 建立：`proofloop-<stage>-<slice>-<attempt-scope>`；`<attempt-scope>` 取该 attempt 既有 **Work identity** 的确定性 digest（`workTag`：stage / slice / delivery cycle / accepted generation / lane `actionToken` 的 canonical digest），同一 Work attempt 恒得同一身份、不同 attempt 由 scope 区分，且不新增 pointer / store / fact kind / Gate。`proofloop-<stage>-<slice>` 是既有 durable candidate 的 **legacy 身份**：保持原样、继续可审计。同一身份已存在且指向其他 commit ⇒ fail closed（typed recovery blocker）：身份不移动、不覆盖、不删除重建；新 attempt 建立新身份。Git lifecycle fact（candidate / integration / cleanup）沿用同一 attempt scope 的确定性身份（`mes:fact:git:<stage>:<slice>:<subkind>:<attempt-scope>`），因此不同 attempt 不共享 identity、同一身份 replay 仍幂等、同身份不同内容仍 typed conflict。
- `Brain freeze producer writes` 是进入 `slice-output` 前的操作前置，不新增生命周期状态；Worker/CV 仅在 candidate ref durable 且达到 `READY_TO_INTEGRATE` 后关闭。
- Git 写操作只经机械 `boundary close`、`integration apply` CLI 或等价机械事务；Brain/Agent 不直接 `git add`/`git commit`。
- 机械安全（dirty gate、allowed-path staging、protected `.git`/internal path、pre/post 一致性检查）保留；Gate/Review/Receipt/Manifest 不构成 business precondition。
- **Canonical Project Root 与 Worktree Target 分离**：canonical Project Root 仍为 primary project root；Worktree Target 是 current Slice lane 的 root-relative worktree identity。`slice-output` 必须在 current Slice lane 的 worktree Git toplevel 执行；candidate ref 建在同一 Git common repository 中；primary worktree 的 HEAD/index/worktree 在 candidate freeze 期间不得被误写。
- **live lane identity 贯穿**：live CV basis.worktree → final CV PASS freeze basis → boundary `expected_worktree` 必须是同一 current lane identity；candidate freeze 时不得临时换 worktree。
- **Worktree create / cleanup ownership**：Brain / Execute Flow 是 worktree lifecycle decision owner（决定 create / reuse Slice lane；把 Runtime 返回的 worktree identity 作为 Worker cwd / CV basis / boundary target；Integration 后决定 cleanup）；Runtime git-worktree seam 是 mechanical create / list / remove owner（计算 canonical path、执行 Git worktree transaction、验证 detached/base/path/cleanliness/postcondition）；Worker / CV 是 worktree consumer only。
- NORMAL create request 只允许 `stage`、`slice`、`base_ref`（全部必填），不允许 caller-defined target path；canonical `.proofloop/worktrees/<stage>-<slice>` 与 root/common-repository/dirty/allowed-path 校验不变。Brain 明确确认并提供 execution code basis，Runtime 不静默取最新 HEAD。
- **Prototype lane 公式（per Hard Part）**：Prototype create/remove 复用同一机械 seam，不新增 domain/Gate/phase/store。Runtime 从 canonical Hard Part identity（`HP-<digits>`）与 pinned `base_ref` 计算固定 lane：worktree `.proofloop/worktrees/prototype-<hard-part-id>`、branch `prototype/<hard-part-id>`；caller 不得提供 path 或 branch。Prototype create 的 closed 请求 = `hard_part_id` + `base_ref`（均必填，base_ref 必须显式 pinned，无 fallback、不静默取 HEAD）；Slice 请求形状不变（`stage` + `slice` + `base_ref`，全部必填）。`hard_part_id` 与 `stage`/`slice` 混用或两者皆缺 → fail closed（`RUNTIME.INPUT_INVALID` / `WORKTREE.REQUEST_INVALID`）。
- Prototype create 在 Git 写前校验 branch `prototype/<hard-part-id>` 与 target/path 占用（`WORKTREE.BRANCH_OCCUPIED` / `WORKTREE.PATH_OCCUPIED`），绝不覆盖既有 branch/ref；Prototype remove 只移除 worktree（`git worktree remove` + prune 验证），不删除 `prototype/<hard-part-id>` branch ref、不删除任何 protected evidence/branch refs，不表达业务完成或 stage 接受。
- 机械 closed 输出区分创建与移除、并按 lane 分离：Slice create 保留旧闭集输出形状（`stage`/`slice`/`base_ref` 与 GitWorktreeEntry 的 `path`/`relative_path`/`head`/`branch`/`detached`/`locked`/`prunable`，无新增必填 `kind` 字段，旧 caller 无需 discriminator 检查）；Prototype create 是新独立 surface（`kind: 'prototype'`、`hard_part_id`、branch `prototype/<hard-part-id>`，共享 GitWorktreeEntry 字段）。移除结果不冒充创建 entry：Slice remove 携带 `stage`/`slice`/`path`/`relative_path`/`removed`/剩余 `worktrees`；Prototype remove 携带 `kind: 'prototype'`/`hard_part_id`/branch/`path`/`relative_path`/`removed`/剩余 `worktrees`；移除结果都不含 head/detached/locked/prunable，且永不删除 branch ref。该 seam 不保存第二份 Prototype lifecycle 或全局 public domain registry。
- Runtime 返回的 `relative_path` 是该 lane 唯一 mechanical worktree identity，Brain 原样用于 Worker cwd → CV live basis.worktree → final PASS fresh-read basis → boundary expected_worktree → cleanup remove，不以 Plan text basis 的工作区替换实际 execution identity。
- **Plan text basis 与 execution code basis 分离**：accepted generation `git_basis.head` 仅用于 exact Plan blob 与 `plan_digest` 验证；`base_ref` 是 Brain 已确认包含所需已接纳依赖的代码基线，允许与 Plan text basis 不同。必须有可重读的授权/依赖接纳依据，并核对 required outputs 在创建的 lane 中实际可用；仅"HEAD 更新"不能证明基线合法。
- `execute.lane.start` 的 actual basis 必须等于 canonical worktree create 的 `resolved base_ref` 与返回 worktree identity，不强制等于 planning generation HEAD。Work/dispatch binding 记录实际授权环境，Worker Result 绑定真实 execution basis；拒绝 foreign root、错误工作区、未经确认的基线或缺少依赖代码。
- `execute.task_result.accept` 校验 Result.gitBasis 与本次已验证的 dispatch/Work execution basis，不能将实际 evidence basis 伪装成 Plan text basis，也不以二者 HEAD 不等独立拒绝。旧 producer 成果保留原 basis，依赖消费另外证明其产物在 consumer 环境可用（`task-acceptance-barrier`）。
- NORMAL Execute 不得通过 raw `git worktree add/remove/prune`、`.pi/git/worktrees/...` 或 caller-defined path 建立旁路。restart/recovery 的多 attempt worktree identity 不在 NORMAL 规则中通过 suffix 猜测；若 current Work attempt 不能映射到既有 canonical lane，进入独立 Authority closure / typed recovery，不退回 raw Git。
- **Lane identity binding（worktree-targeted boundary）**：`slice-output`（NORMAL 与 MES_MAINTENANCE 共用同一机械 predicate）：`expected_worktree` 必须精确等于该 Slice 的 canonical Runtime-owned lane identity `.proofloop/worktrees/<stage>-<slice>`；否则 fail closed、zero Git write。`prototype-checkpoint`：`expected_worktree` 必须是 Prototype lane（root-relative 且位于 `.proofloop/worktrees/` 下、basename 以 `prototype-` 开头）。restart/recovery 多 attempt lane 的 `expected_worktree` identity 由独立 Authority closure / typed recovery 的 relation 定义，本 owner 不猜测。

<!-- proofloop:entity id="public-mechanical-cli" kind="seam" -->
## public-mechanical-cli：Public mechanical CLI 契约

- 机械 CLI 采用 closed domain registry：`boundary close`、`integration apply`、`worktree create|list|remove`、`mes materialize`、`status` 及各 closed route 是唯一 public mechanical seam；unknown domain/op no-write。
- canonical CLI result envelope 闭集：`status` emits canonical envelope/exit；`--request <root-relative-json>` / `--json` 与 `proofloop <op> --json` 的标准错误形状由 CLI owner 持有（`packages/runtime/src/cli/proofloop.ts` + public built CLI）。
- worktree seam：closed 请求按 lane kind 分离 — Slice `stage`/`slice`/`base_ref`（全部必填），Prototype `hard_part_id`/`base_ref`（prototype lane 公式，branch `prototype/<hard-part-id>`）；两者都返回 root-relative `relative_path` 作为唯一 mechanical worktree identity，不允许 caller-defined path/branch。
- `tests/*.test.mjs` 的 static checks 验证 closed set / envelope / no-write；分层见 `mes-initialization-contract` 与 `current-terminal-public-status`。
- Flow Evidence 是受控机械入口：`evidence publish|read` 加入 closed domain registry（`publish` 是唯一可使用受控 Evidence purpose `evidence-publish` 的入口；public `boundary close` 不能选择该目的或 destination）；观察面接受 closed、optional 的 `evidence_basis` 输入（与 `evidence_binding` 同源的 exact ref 形状；缺失时 status 行为不变，畸形输入在读取前 typed no-write），不引入 durable current pointer，也不按 filename/时间/Git 提交新旧选 current。
- agent-facing envelope 机械入口（`packages/runtime/src/envelope/registry.ts` + `packages/runtime/src/cli/proofloop-envelope.ts`）：closed kind → family schema 模块导出的唯一静态 registry；入口只做 `construct`/`validate`（`envelope_entry_operations`），unknown kind / unknown field typed fail closed（§7 `RESULT_INVALID`）、no-write / no-route / no-dispatch（E2E-33）；`envelope_entry_kinds` 闭集 == `ENVELOPE_KINDS` == registry keys == CLI static seam，逐项相等（PO-S15-E-01/02）。
```text
mechanical_cli_domains: boundary, integration, worktree, mes, evidence, envelope
envelope_domain: envelope
envelope_operations: construct, validate
evidence_domain: evidence
evidence_operations: publish, read
boundary_cli_operations: close
evidence_observation_input: evidence_basis
boundary_purpose_exclusion: evidence-publish
boundary_request_excluded_fields: family, subject, basis, evidence_basis, expected_git_basis
envelope_entry_kinds: worker_result, task_result_ack, cv_result, finding_disposition, slice_work_packet, jit_read_set, repair_work_packet, candidate_plan_ready, spv_result, review_result_envelope, general_ordinary_direct, general_pointer_repair, general_result, general_typed_blocker, researcher_result_normal, researcher_route, prototype_dispatch, prototype_result_normal, prototype_route, planner_dispatch, spv_dispatch, researcher_dispatch, cv_dispatch, stage_reviewer_dispatch, worker_blocker
envelope_entry_operations: construct, validate
```

归档/退场能力不新增 CLI domain，也不扩张任何 domain 的 operation 闭集：`mechanical_cli_domains` 保持不变，且不进入 `boundary close`（该边界不解释 credential）。底层校验位置、制品形态与目标根隔离的唯一 owner 为 `#/entities/mes-stage-retirement-boundary`。若某项目确实需要公开入口，须先由该项目 owner 在其 Authority 中接纳 `tech-spec/contracts.md` §1 的 P3 例外并同步扩展本机器块；Runtime 不得自行扩大公开面。

<!-- proofloop:entity id="fail-closed-mechanical-rules" kind="oracle" -->
## fail-closed-mechanical-rules：错误契约（typed outcome / no-write / recovery）

| Error source | Typed outcome | No-write / recovery rule |
|---|---|---|
| Dispatch identity / configured start invalid | `RUNTIME_BLOCKER` | 不启动 Agent；不写 MES；修正 config/transport 后重新 dispatch |
| Herdr start/pane 能力不可用 | `RUNTIME_BLOCKER` | 不写 MES authority；按 recovery 处理 |
| Link `peers`/`send`/`reply` 失败 | `RUNTIME_BLOCKER`（detail: link operation） | 不 fallback、不 retry、不换 transport |
| Result 缺失/截断/重复 | `RESULT_INVALID` | 不写入 MES；重读 durable facts |
| Result binding 不符 | `RESULT_BINDING_MISMATCH` | no-write；重新生成 Work Packet/dispatch |
| `MES_MAINTENANCE` packet 缺 frozen/forensic/audit digest、recovery candidate、current Authority/Git basis，或 quarantine/Brain bounded authorization 不可证明 | `RESULT_BINDING_MISMATCH` / `RUNTIME_BLOCKER` | no-write；不得降级 NORMAL、复活 `PRE_MES_BOOTSTRAP` 或使用 public status route |
| `MES_MAINTENANCE` Result/ACK/CV/Review 携带 MES `work_id`/`resultRef` 或试图 materialize normal operational state | `RESULT_INVALID` | 保留 Git/Link evidence；不写 MES |
| controlled recovery / rehydrate/audit/restart 完成后仍请求 `MES_MAINTENANCE` | `LIFECYCLE_CONTINUATION_BLOCKED` | 重新按 NORMAL lifecycle 判断，不使用旧 maintenance token/session |
| NORMAL pre-accept SPV 缺少 candidate 或提前要求 accepted Plan | `RESULT_BINDING_MISMATCH` / `PLAN_GAP` | no-write；重新建立 candidate verification |
| SPV / Brain 无法从 candidate Plan + `project_stage_map_ref` + candidate Git basis 重建被验证的 Map entry | `PLAN_GAP` | no-write；Planner 修正 ref 或提供同 basis Map entry |
| `TASK_RESULT_ACK` 字段/组合非法、unknown key 或 predecessor 未接纳 | `RESULT_INVALID` / `RESULT_BINDING_MISMATCH` | 不写 `TASK_COMPLETE`；按 resultId/actionToken 恢复 |
| verifier finding 的 route claim 未被 Authority/Plan/scope 支持 | `VERIFIER_OVERREACH`（Brain disposition） | 保留原 Finding，修正 verifier lane |
| Brain 接纳真实用户决策缺口 | `HUMAN_REQUIRED`（operational pause） | 仅影响 work 与真实 dependency descendants；resolution 后按 impact 选择 Replan 或 operational resume |
| continuation 条件不满足 | `LIFECYCLE_CONTINUATION_BLOCKED` | 进入 recover/fresh，而不是新造旧事实 |
| review trust/target 失效 | `REVIEW_RESET_REQUIRED` | fresh Reviewer 独立初审 |
| Plan seam 不明确 | `PLAN_GAP` /（仅 Planning/SPV handoff closure 或 grounded Technical Authority invalidation 时）`AUTHORITY_GAP` | downstream 不直接 claim `AUTHORITY_GAP` 或问 PM；Planning/SPV 重读 PRD、tech-spec 与 bounded current reality，Brain 路由 Propose owner |
| Review relation / axis binding 非法 | `RESULT_INVALID` / `RESULT_BINDING_MISMATCH` | no-write；重读当前 Contract 与 binding |
| `STAGE_ACCEPTED` / `PROJECT_READY` 缺 durable 支撑或 snapshot replacement 丢 support fact | `RESULT_INVALID` | no-write；保留既有 support facts，restart 后重新校验 |
| MES 写入非法输入 | reject（no-write） | Agent narrative / Link status / pane 状态不入 MES |
| 旧 `subagent`/relay 被调用 | `HOST.PATH_RETIRED` | 不执行 fallback；静态检查记录残留 |
| `PROJECT_READY` planned Stage set 缺失/重复/未排序或不闭合 | `RESULT_INVALID` / `RESULT_BINDING_MISMATCH` | no-write；MES 不读取 Map，后续 cycle 不改写旧 terminal |
| `PROJECT_READY` terminal succession/currentness 不可证明唯一 tip | status `AUTHORITY_GAP`；write `RESULT_INVALID` / `RESULT_BINDING_MISMATCH` | status 不返回 stale terminal；write no-write，保留最后有效 snapshot |
| `PLAN_ACCEPTANCE` generation succession 缺失/重复/分支/循环/悬空/stale predecessor/跨 scope 或不可证明唯一 tip | status `AUTHORITY_GAP`；write `RESULT_INVALID` / `RESULT_BINDING_MISMATCH` | status 不返回任一 generation 为 current；write no-write；不得用 (ref, digest)、fingerprint、插入顺序或 newest-wins 猜测 |
| 新提交 plan-bound fact 使用旧 generation，或 closed cycle 追加 generation | `RESULT_INVALID` / `RESULT_BINDING_MISMATCH` | atomic no-write；旧合法成果仍按 `outcome-recording-and-reuse` 保留 provenance/impact-based 使用 |
| `obligation_state: EXISTING_SEAM` 缺可复核 seam 或 seam 无法证明该 obligation | `PLAN_GAP`（pre-accept SPV）或 `RESULT_INVALID`（Review） | no-write；不得以历史 Work/Task/Result/Git 事实或 narrative 替代 seam |
| Review→finding 稳定映射缺失或同一 key 内容冲突 | `RESULT_INVALID` | no-write；不写 disposition 或替代 finding |
| Evidence unit / ref / digest / scope 非法 | `EVIDENCE.*`（typed `EvidenceError`） | no-write；exact reader 只按 exact ref+digest 读取，不落盘、不按 filename/时间/提交新旧选择 current |
| Evidence purpose 非法 / 越界 / 保护路径 / dirty gate 违规 | `BOUNDARY.*`（复用既有 boundary 引擎） | 写前 typed no-write，HEAD/index/worktree 不变 |

Implementation closed codes 必须在对应 launch/lifecycle Contract 和 task acceptance matrix 中固定；在固定前不得让调用方依赖自然语言或 Agent 摘要。

<!-- proofloop:entity id="no-second-durable-state" kind="oracle" -->
## no-second-durable-state：no second durable state / store / pointer

- 不新增第二 MES / shadow store / controller / 补账队列 / 后台重试 / ack-log / receipt / manifest / gate 或兼容性 state machine。
- Flow Evidence 读写同样不新增 durable current pointer / `current_result_ref` / 第二 store / 第二 resolver / live cold store / fallback writer；exact reader 只在内存重建关系、绝不下盘（见 `flow-evidence-owner`）。
- currentness / terminal / impact 一律走 derived read-side projection（`effective-outcome-read-side-owner`、`current-terminal-currentness-oracle`），不新增 durable current pointer、`current_result_ref`、`supersedes_result_ref` schema、`replan_impacts` 数组或第二状态机。
- `seed.json` 是既有 seed-backed store 记录，不回写、不迁移；`.proofloop/mes/init.json` 只写最小 closed initialization metadata（`mes-initialization-contract`）。
- 旧 `.proofloop/manifests/**`、`.proofloop/context/**`、`.proofloop/receipts/**` credential 语义已整体退役，不作为新流程 correctness authority；普通测试结果 / Reviewer evidence / RED-GREEN Evidence 等证据数据不受影响。

<!-- proofloop:entity id="runtime-validation-matrix" kind="seam" -->
## runtime-validation-matrix：验证矩阵（框架 owner 视图）

| Contract area | Verification path | Minimum evidence |
|---|---|---|
| Mechanical CLI closed set | `packages/runtime/src/cli/proofloop.ts` + public built CLI | `boundary close` / `integration apply` closed routes；top-level `status` emits canonical envelope/exit；unknown domain/op no-write |
| `boundary close` | boundary fixtures（temp Git fixture） | allowed-path staging、dirty gate 先于 commit、no-write on scope violation |
| `integration apply` | `packages/runtime/src/cli/proofloop-integration.ts` + temp Git integration fixtures | candidate/base/HEAD/scope/conflict validation；exact changed_files；typed failure/no-write；candidate ref preserved；`diff --check` |
| MES facts / status / transaction | `.agents/contracts/brain/mes.md` + `packages/runtime/src/mes/*` + public status fixtures | root-bound snapshot/seed、strict fact/binding/relation validation、single transaction ownership、preserve-by-default、atomic/no-write、sparse/detail read-only projection、durable Review/Finding/terminal support 与 no-routing fields；isolated incident regressions；real project MES quarantine unchanged |
| Thin Plan / Work Packet | Planning fixtures + isolated maintenance packet fixtures | 不复制 Authority 正文；`project_stage_map_ref`（不复制 Map 正文）；Work Packet 由 Execute Flow Contract 投影；`MES_MAINTENANCE` packet 绑定 recovery candidate 与 frozen/forensic/audit exact tuple |
| Project Stage Map | static checks + fresh Planning fixtures | `delivery/project-stage-map.md` writer=Planner、readers=Brain / Planner / SPV；Map 不缓存 readiness；Map basis 可由 ref + Git basis 重建 |
| Configured dispatch identity | Brain/Host + Herdr Link configured-start contract | `role_skill == config_agent`；actual pane ID；config/entry/variant validation belongs to Herdr Link |
| Brain workflow canonical | static architecture checks + Host adapter fixtures | `.agents/contracts/brain/workflow.md` 唯一 canonical；Host 只引用、不复制 |
| Review outcome / terminal relations | `review-result-contract` + `current-terminal-currentness-oracle` + `stage-review.md` | envelope schema only in `stage-review.md`；三轴 no-masking；ordered `finding_evidence_refs` durable；Review→Finding 唯一可重建；accepted Stage / PROJECT_READY support 与 append-only terminal succession chain 可恢复；无 Review-specific replay/hash、第二 store 或 terminal pointer |
| Durable recovery / maintenance | `outcome-recording-and-reuse` + `mes-invalid-history-oracle` + `mes-maintenance-recovery-boundary` + E2E-14/24/25/26/36/38 | 恢复基于 canonical/reliable evidence/actual code，不先补非关键 MES 历史；unsafe writer 暂停且独立安全工作继续；shared snapshot incident 专属 forensic/exact maintenance/controlled recovery/audit no-write；无 session/第二 store |
| Planning acceptance succession | `planning-acceptance-succession` + `current-terminal-currentness-oracle` + isolated fixtures | append-only chain/唯一 tip、fresh PVR、branch/stale/closed-cycle no-write；旧 generation 新提交拒绝，旧合法成果继续 impact-based 使用；restart 不改历史 |
| Recovery continuation（resume / replan / restart） | post-recovery continuation fixtures + `append-only-no-backfill` | 三者机械可区分且可写，复用同一 `delivery_cycle_id`；不生成新 cycle；不 backfill 历史 facts；`EXISTING_SEAM` obligation 无需伪造 Work/Task/Result/Git facts |
| 成果/记录/依赖/基线分离 | `outcome-recording-and-reuse` + `accepted-plan-machine-read` + `task-acceptance-barrier` + `git-worktree-mechanical-ownership` + E2E-19/29/35–38 | 缺中间记录正确接纳且无 fake history；关键证据未保存不 ACK；新身份不重做旧成果；producer provenance/consumer availability；pure/mixed EXISTING_SEAM reader；Plan A 与 authorized execution B；guard/impact 的 MES degraded 正反路径 |
| Flow Evidence 受控发布/读取 | `flow-evidence-owner` + `packages/runtime/src/evidence/*` + `tests/flow-evidence-contract.test.mjs` | unit/family/错误码闭集与 owner 逐项相等；exact reader 只按 exact ref+digest 读取；受控 purpose 越界/保护路径/dirty gate → 写前 no-write；不新增 durable current pointer / 第二 store / 第二 resolver |
| Legacy removal | static architecture checks | 无 active 旧 business-control 引用（历史段显式标记 legacy） |
<!-- proofloop:entity id="flow-evidence-owner" kind="seam" -->
## flow-evidence-owner：非 Execute Flow 正式结果的受控 Git Evidence（唯一 owner）

Planning（PVR/PA generation 与 succession）、Stage Review、Project terminal 与 HUMAN_REQUIRED 正式结果以 closed Git Evidence unit 原子发布并 exact 读回（Authority：`tech-spec/architecture.md#/entities/flow-outcome-evidence-architecture` + HP-014 + ADR-030；产品边界与 Framework traceability：`tech-spec/contracts.md#9`）。本文本只保存 machine-consumed 闭集声明与 transport/persistence 三条规则；各 family 的 success/currentness 判定仍由既有 relation owner 唯一持有，不复制第二套算法。

```text
evidence_unit_fields: family, subject, basis, facts, relations, provenance
evidence_family_keys: planning, review, terminal, human-required
evidence_error_codes: EVIDENCE.UNKNOWN_FIELD, EVIDENCE.UNKNOWN_FAMILY, EVIDENCE.INVALID_UNIT, EVIDENCE.MISSING_BASIS, EVIDENCE.INVALID_SUBJECT, EVIDENCE.INVALID_BASIS, EVIDENCE.INVALID_FACT, EVIDENCE.INVALID_RELATION, EVIDENCE.INVALID_PROVENANCE, EVIDENCE.INVALID_UNIT_ID, EVIDENCE.INVALID_PATH, EVIDENCE.PATH_ESCAPE, EVIDENCE.PATH_PROTECTED, EVIDENCE.INVALID_REF, EVIDENCE.INVALID_SCOPE, EVIDENCE.READ_FAILED, EVIDENCE.DIGEST_MISMATCH, EVIDENCE.SCOPE_MISMATCH, EVIDENCE.UNTRUSTED_SOURCE, EVIDENCE.ADAPTER_MISSING, EVIDENCE.ADAPTER_LOAD_FAILED, EVIDENCE.ADAPTER_SHAPE
evidence_purposes: evidence-publish
evidence_producer_roles: brain, stage-plan-verifier, stage-reviewer
evidence_adapter_surface: validate, serialize, rebuild
evidence_unit_subject_kinds: stage, delivery
evidence_unit_subject_fields: stage_id, delivery_cycle_id
evidence_binding_shape: evidence_binding
evidence_binding_refs_fields: commit, path, sha256
evidence_binding_subject_fields: stage_id, delivery_cycle_id
evidence_binding_subject_kinds: stage, delivery
evidence_binding_activation: explicit-only, no-implicit, no-default, no-env
persistence_rule: execute-only, evidence-refs-only, cycle-anchor-evidence-acceptance, in-memory, never-persisted
relation_source_rule: single-relation-source
authority_ref: tech-spec/contracts.md#9
authority_boundaries: contracts.md#9.1, contracts.md#9.2
evidence_core_exports: EVIDENCE_ERROR_CODES, EVIDENCE_FAMILY_KEYS, EVIDENCE_PRODUCER_ROLES, EVIDENCE_SUBJECT_KINDS, EVIDENCE_UNIT_FIELDS, EvidenceError, deriveEvidenceUnitPath, isEvidenceFamilyKey, parseEvidenceUnitPath, serializeEvidenceUnit, validateEvidenceUnit
evidence_reader_exports: readEvidenceUnit, rebuildRelations
evidence_registry_exports: EVIDENCE_ADAPTER_SURFACE, EVIDENCE_FAMILY_MODULES, assertFamilyAdapterShape, assertFamilyKey, loadFamilyAdapter, resolveFamilyModulePath
evidence_ingress_surface: publishEvidenceUnit, readEvidenceUnit
evidence_publish_error_codes: REQUEST_INVALID, HEAD_MISMATCH, PLAN_BLOB_MISMATCH, NO_WRITE, CONFLICT_IDENTITY, SCOPE_VIOLATION, POST_COMMIT_INVALID, CANONICAL_ROOT, SOURCE_UNRESOLVED, SOURCE_MISMATCH, FS_WRITE_FAILED, ROOT_UNSAFE, ROOT_UNINITIALIZED, BASIS_MISMATCH, INTAKE_REJECTED
evidence_ingress_error_codes: ROOT_UNSAFE, ROOT_UNINITIALIZED, CANONICAL_ROOT, INTAKE_REJECTED, BASIS_MISMATCH
source_intake_env: PROOFLOOP_SESSION_TRANSCRIPT
source_intake_schema_versions: 2
source_intake_request_fields: dispatch_token, candidate_ref, candidate_digest, verdict
source_intake_host_fields: session_root, session_identity, project_root
source_intake_record_fields: kind, dispatch_token, candidate_ref, candidate_digest, verdict
source_intake_record_kinds: dispatch, inbound
source_intake_selection_rules: exactly-one-inbound, same-token-dispatch-cross-check, closed-tuple-match, no-session-pointer, no-record-content
source_intake_error_codes: INTAKE.REQUEST_INVALID, INTAKE.NO_LOCATOR, INTAKE.OUTSIDE_SESSION_ROOT, INTAKE.NOT_REGULAR, INTAKE.UNREADABLE, INTAKE.UNKNOWN_SCHEMA, INTAKE.SESSION_IDENTITY_MISMATCH, INTAKE.CWD_MISMATCH, INTAKE.RECORD_MISSING, INTAKE.RECORD_AMBIGUOUS, INTAKE.RECORD_FACT_MISMATCH, INTAKE.DISPATCH_MISMATCH
source_intake_exports: SOURCE_INTAKE_ERROR_CODES, SOURCE_INTAKE_KNOWN_SCHEMA_VERSIONS, SOURCE_INTAKE_TRANSCRIPT_ENV, judgeSourceIntake, observeSourceIntake, resolveSourceIntakeLocator
source_admission_purposes: evidence-publish
source_admission_error_codes: ADMISSION.REQUEST_INVALID, ADMISSION.ROOT_UNIDENTIFIABLE, ADMISSION.ROOT_CANONICAL, ADMISSION.ROOT_UNINITIALIZED, ADMISSION.PROVENANCE_MISSING, ADMISSION.PROVENANCE_MISMATCH
source_admission_exports: SOURCE_ADMISSION_ERROR_CODES, SOURCE_ADMISSION_PURPOSES, SourceAdmissionError, assertAdmittedPublicationProvenance, assertLegalTargetRoot, deriveEnginePublicationProvenance
evidence_path_layout:
  stage-local: delivery/stages/<stage-id>/evidence/<delivery_cycle_id>/<family>/<unit-id>.json
  delivery-level: delivery/evidence/<delivery_cycle_id>/project-ready/<unit-id>.json
```

- **closed 形状**：unit 顶层闭集字段恰为 `evidence_unit_fields`；family 闭集恰为 `evidence_family_keys`；错误码闭集恰为 `evidence_error_codes`；受控路径布局恰为 `evidence_path_layout`。unknown field / unknown family / 非法路径 / 非 root-bound 输入 / 缺 basis → typed no-write，不猜、不 fallback、不静默扩展（Framework owner 文本与 Runtime 闭集 validator 的逐项相等由 PO-S11-A-01 验证）。
- **exact reader**：读取只按 exact ref（commit + root-relative path）+ 内容 SHA-256；校验 root/scope/受信来源/闭集——`provenance.source_refs` 必须非空且全部属于读取请求显式声明的 `trusted_source_refs`（受信来源集），`producer_role` 必须属于 closed `evidence_producer_roles` 闭集；关系重建只在内存中、never persisted；禁止按 filename / timestamp / insertion order / Git 提交新旧 / newest-wins 选择 current；unknown / ambiguous → typed fail closed。
- **publish replay 是幂等重放，不是新 generation**：对同一 family / subject / 来源身份、且与已发布 unit **identity 与内容 SHA-256 完全一致**的重复提交，在任何 cycle 闭合状态下都返回既有幂等结果（不写 Git、不推进 HEAD、unit 字节与 MES current/previous 均不变）。幂等结论只能来自已部署 unit 的 exact identity + 内容 SHA-256 相等，不得由「同名文件存在」、调用方自述或 handler 输出反推。与之相对：**新 identity** 仍按闭合判定处理 —— 已由 legal terminal 关闭的 cycle 拒绝新 Plan generation（PVR/PA）与新 Stage Review / Project terminal formal 结果，因为三者都会改动该 cycle 的 accepted outcome 链；**condition 关闭记录不在拒绝集内**：`human_required.resolve` 的 RESUME 允许在已闭合 cycle 上首次发布（它只关闭既有 condition、不产生 generation、不改动 accepted outcome 链，是该异常的合法出口），而同一 family 的 REPLAN resolution 因强制 fresh PVR/PA 属新 generation，仍 typed no-write；已部署但**内容不同**的同一 identity → typed conflict；单 owner 拒绝的 unit 仍在持久化前被拒。幂等判定不得为闭合判定注入结论、不得形成第二 resolver，也不得为绕过闭合判定而对新 identity 放行。
- **受控 Git purpose**：`evidence_purposes` 是唯一受控 Evidence 写入目的闭集，只由 `evidence publish` 受控机械入口使用；public `boundary close` 不能选择该目的或 destination（destination 由 Runtime 从 unit 身份推导）；写入复用既有 dirty gate/index/scope/commit/post-commit 引擎与 `BOUNDARY.*` typed codes，不新建第二 Git 提交实现。
- **evidence_binding（closed、optional；public 写路径 transport/persistence 交界）**：闭集形状 = 字段名 `evidence_binding`，子字段 `evidence_refs`（非空 exact ref 列表：commit + root-relative path + content sha256）与 `subject` scope 闭集（stage scope：`stage_id` + `delivery_cycle_id`；delivery scope：`delivery_cycle_id`；与 unit subject 共用同一闭包，见 machine 块 `evidence_unit_subject_kinds` / `evidence_binding_subject_kinds`）；只显式提供，无 implicit/default/env 开关。两条规则：
  ① **execute-only persistence**：显式提供该 binding 时，公开写路径的 non-Execute 关系只来自该 binding 指名的 exact Evidence refs（in memory；绝不写入 MES、never persisted），MES 持久化只允许 Execute family；
  ② **single relation source**：binding 缺失时行为与今日一致，无 implicit/default/自动检测路径（无 env/config 开关）；读写两侧共用同一 relation 来源（唯一重建 owner 的证明属 PO-S11-A-10，不依赖本 Task 实现输出）。
  ③ **`execute.stage_review` 的 MES 出口判据（按 outcome 与输出事实，取代任何 event 级全拒）**：该 family 的正确判据是三层，不存在「整个 event 一律拒绝」这条规则：
  - **outcome 为 `PASS`** ⇒ 该 family 不写 MES：`result` 与 `stage` 由 Evidence 承载，MES 不写任何一条。
  - **outcome 为 non-`PASS`（`FINDINGS` / `BLOCKED`）** ⇒ 再次按输出事实分解：`result` 与 `stage` 仍不写 MES；该 Review 的 operational `finding` 允许持久化，条件是同一写入声明了指向该 Review 的 exact Evidence unit（该 unit 承载同一 Review identity 的 result + finding 两侧及其关系），且该 unit 与写入一致。
  - **任何其他情况** ⇒ typed no-write：缺少 `evidence_binding`、`evidence_binding` 指向的 unit 内没有同一 Review identity 的 result + finding 配对、写入试图携带 `stage`、或 outcome 无法判定。失败语义统一为 `binding-mismatch`，no-write、不静默降级。
  - **配对判别的机械判据（唯一 owner 为本项）**：「该 unit 承载同一 Review identity 的 result + finding 两侧」不是由 payload 自述或 `finding_evidence_refs` 的取值证明的，而由**重建出的受信 Evidence views 的构成**证明：写入经 `evidence_binding` 重建的 views 中必须**同时存在且各恰好一条**该 Review identity 的 `result` 与 `finding`；二者与写入事实同 Review identity、同 `scope`、同 accepted `plan_binding`、`finding_evidence_refs` 有序逐项相等。只有 `finding` 侧而无配对 `result` 侧 ⇒ typed no-write；反之亦然。**`finding` 自身的 `finding_evidence_refs` 不构成配对证据**——它由事件 payload 派生，不证明该 unit 已被发布的正式 Review 两侧存在，因此以它替代配对校验必然放行伪造来源的写入，属于本项禁止的降级。该判据在**任何** MES 出口实现方式下都必须成立（含「先由共享 handler 产出、再在出口只保留 finding」的路径）：过滤掉 `result` 输出**不得**同时抹掉这个配对判别。
  **粒度**：判别单位是「outcome + 输出事实」，不是 event kind 整体（会把 non-`PASS` 的 finding 一起拒掉），也不是 `result`/`finding` fact kind（会把合法的 CV / Task Finding 一起拒掉）。本项与 ② 不冲突：② 管 binding 缺失时的既有行为，本项管该 family 的 binding 要求。
  ④ **同身份双载体的字段层权威**（与 `.agents/contracts/brain/mes.md` 的 MES 侧消费规则同一语义）：同一 Finding 身份允许两个合法载体 —— 本 owner 的 Review Evidence 是身份的**唯一权威**，MES 侧持有该身份的 operational 载体（`verifier_verdict` / `claimed_route_code` / `work_id` 等非身份字段）。**身份键**：同一 Review 的 `result` 与 `finding` 是**两个不同的 `fact_id`**（`mes:fact:result:<stageId>:<reviewIdentity>` / `mes:fact:finding:<stageId>:<reviewIdentity>`），共享同一 **Review identity**；跨源比对以 Review identity 与该侧自身的 `fact_id` 为键，任何实现都不得要求两者的 `fact_id` 相等。**同源前置**：同一 Review identity + 同 `scope` + 同 accepted `plan_binding` + 两侧 `finding_evidence_refs` **作为有序引用序列逐项相等**（该字段有序、非空、稳定，Review identity 派生亦依赖其排列；顺序不同即不同源）。**合并语义**：同源成立后保留**完整 MES operational 载体**，不根据稀疏 Evidence 投影覆盖其业务字段，也不把不同 generation 的字段拼接成新事实；同源不成立即 typed 拒绝，不盲选一边。**重叠字段冲突（独立于 complete 判定）**：若两个受信载体**同时**提供 `verifier_verdict` / `claimed_route_code` / `work_id` 中任一**同名字段**，必须逐项检查取值一致；任一冲突即 typed 拒绝，**不以任一载体是否 complete 为前提**（「Evidence 侧只是稀疏投影、所以跳过冲突检查」不成立）。检查通过且 MES operational 载体完整时保留该完整载体；**不得**从稀疏 Evidence view 补造任何缺失字段。不同用途的 Git basis 分别按其来源语义验证 —— 不因字段同名就要求 Plan blob 与 reviewed snapshot 相等。**折叠判据**：仍是身份闭集（`schema_version`/`fact_kind`/`created_by`/`fact_id`），闭集外字段不参与「是不是同一事实」的判定 —— 但该判据**不放行**闭集外的来源冲突。只保留一侧即丢弃另一侧字段的折叠（无论丢弃的是稀疏投影还是完整 operational 载体）不满足本条。**来源边界**：`verifier_verdict` / `claimed_route_code` 的取值必须来自 Brain 已核实并授权的结构化 Reviewer 结果；Review Evidence unit 精确承载 Review identity、accepted Plan 绑定与 `finding_evidence_refs`，**不承载**上述字段，因此本条不声称「仅凭 Git unit 即可独立恢复全部 Reviewer 字段」；原始来源无法验证时保持 typed blocker。**reviewed snapshot 不是 MES Finding 字段**：`MES_PER_KIND_PAYLOAD_FIELDS.finding` 闭集只有 `verifier_verdict` / `finding_evidence_refs` / `claimed_route_code`；它是 Reviewer→Brain 结构化结果中用于判定「本次 Review 对象」的字段，Brain 据此核对授权，但**不进入 MES、不参与折叠与冲突判定**，本条不为它新增 schema 字段。**跨源占用的适用边界（唯一 owner 在此）**：`execute.stage_review` 的 non-`PASS` 写入要求声明**已发布**的 exact Evidence unit，因此该 unit 重建出的 result/finding `fact_id` 必然被共享占用谓词扫到并与待写 operational `finding` 同身份命中；该命中**不构成 typed conflict**——谓词防的是两个独立 owner 各自持久化同一正式结果，而此处是同一 Review 身份被本条声明为双载体、只有一个持久化 owner。豁免**仅在**以下全部成立时适用：family = `execute.stage_review`、outcome 非 `PASS`、exact unit 与写入事实同 Review identity、且被豁免的只有那条 operational `finding`。`result` / `stage` 仍受占用谓词与输出事实判别的双重拦截；其余三个 family 与 CV / Task 占用判别不受影响；MES 侧不得保存本豁免的第二份声明。该豁免**不放宽单写权**：`PO-S29-A-06` 判别力保持——把共享谓词变异成恒无占用时 PVR 的 MES→Evidence 与 Evidence→MES 两条 (a) 命中腿仍必须红。
- **source intake（schema-v2 四元来源身份；捕获在 Host，派生按需、按会话隔离）**：来源身份固定为 `dispatch_token / candidate_ref / candidate_digest / verdict`（machine 块 `source_intake_request_fields` / `source_intake_record_fields` / `source_intake_schema_versions`）。`delivery_cycle_id` **不是**来源字段：它仍是 Evidence subject / PVR-PA binding / unit path / Planning 业务事件的必要值，由 Brain 在 Propose 完成时生成、在 publish 时授权；来源 admitted 不授权请求中的 cycle，也不由 Host 派生。**生产端分两段**：① 常驻 Host 适配 `.pi/extensions/proofloop-source-intake.ts` 只做**最小成功 send 捕获**——把接收方自身真实已发生的成功 Link send（含 codemode nested 形式）机械冻结进自身 branch 的既有 custom entry，**不写 `process.env`、不生成 source view、不做 peer discovery、不内嵌来源校验**；② `proofloop evidence publish` 在**每次调用**内按需派生：只用 shell tool 注入的 `PI_SESSION_FILE` / `PI_SESSION_ID` 加 canonical root 匹配定位父会话（禁止"最新会话"/peer 目录扫描/从待读文件反填 identity），重放自身 branch 的真实成功 send、真实 inbound 投递与上述冻结条目，用既有闭集 SPV dispatch/Result 校验器识别包体，并以 dispatch 自己的 `(git_basis.head, candidate_plan_ref)` 上的 exact Git blob 原始字节（含末尾换行）派生 digest——不读 worktree、不用最新 HEAD 重算旧 token、不读 MES、不选 cycle、不从自述/shell JSON/publish 请求生产来源。派生视图按 `session_identity` 隔离写出（不覆盖他会话、不越出自身 session root、原子写、写失败不复用旧成功结果），**旧 per-workspace 共享视图不得被读作任何会话的记录**。既有 locator（`source_intake_env` + host 上下文）与恢复规则保持：视图是自身 Host transcript 的 schema-v2 显示层（header 的 session identity / cwd / schema version 仍由原 owner 校验），持久 native-event 事实只在自身 session branch 内按 native id 去重重建，同一原生事件恢复不重复计数、真实重复发送/投递仍歧义；旧 v1 视图不自动剥字段升级，按原 `INTAKE.*` 族拒绝。**失败可辨性**：缺父上下文（无 `PI_SESSION_FILE`/`PI_SESSION_ID` 或 cwd/root 不匹配）即 typed 拒绝且**不得回落到继承的 `PROOFLOOP_*` locator** 去读他会话视图；承载对象解析或闭集校验失败必须落 `INTAKE.UNREADABLE`，"无匹配记录"必须落 `INTAKE.RECORD_MISSING`，两者不得互相退化。诚实边界：不宣称 same-UID/篡改防护、不证明 peer 执行了其 Role Skill、不读 peer/private session、不证明 inbound `to` 的自身名字（被证明的对应关系是 dispatch 收件方 == inbound `from`）；exact Git 对象或自身上下文缺失即 unaddressable typed no-write。
- **Evidence 唯一写 owner**：非 Execute 的正式结果只经本 Evidence owner 发布持久化。MES 快照保持 execute-only——不保存 Planning PVR/PA、Stage Review 的 result / stage、`project_ready`、HR resolution 拷贝。**`execute.stage_review` 不适用「event 级全拒」**：它的 MES 出口按 **outcome + 输出事实** 判别（唯一判据见上文 evidence_binding ③）——`PASS` ⇒ 该 family 不写 MES；non-`PASS` ⇒ `result` / `stage` 仍不写 MES、该 Review 的 operational `finding` 在声明了指向该 Review 的 exact Evidence unit（同时承载同一 Review identity 的 result + finding）后允许持久化；其余情况 `binding-mismatch` typed no-write。MES 只持有该身份的 operational 载体，不持有身份权威；`result` 与 `finding` 有不同的 `fact_id`、共享 Review identity（见 ④）。其余三个 family（`planning.acceptance` / `project.ready` / `human_required.resolve`）维持 event 级 typed 拒绝（`binding-mismatch`，bound 与 unbound 一律，先于 occupancy predicate 与 handler）。判别自始至终不按 `result` / `finding` fact kind 一刀切（合法 CV / Task Finding 写入不受影响）；Execute 家族的写入、初始化/seed/recovery、事务/锁语义全部保留。反向判别：恢复旧 unbound 放行（event gate 或 persisted-fact 扫描任一）会使双写判别腿红；按 result/finding 全拒会使合法 Execute 腿红；对 `execute.stage_review` 整体放行会让 Review Result / accepted Stage 重新进 MES 并变红；对该 family 维持 event 级全拒会让合法 non-`PASS` operational Finding 写不进去并变红。
- **no second durable state**：本能力不新增 durable current pointer、`current_result_ref`、第二 store、第二 resolver、live cold store 或 fallback writer（静态负向由 PO-S11-A-05 验证）。
- **family-registry 闭集映射**：family key → canonical family 模块 basename 的闭集映射使用 accepted Plan 注册的交付布局（`family-planning.ts` / `family-review.ts` / `family-terminal.ts` / `family-human-required.ts`，同属 `evidence/`）；key 合法性先于任何加载，unknown / 加载失败 / adapter shape 不符 → typed no-write，不新增第二加载路径或 fallback。