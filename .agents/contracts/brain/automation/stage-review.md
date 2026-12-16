# Brain Stage Review Dispatch Contract

Dispatch a Stage review to Stage Reviewer.

## Use when

Brain dispatches a normal Stage review only after `.agents/contracts/brain/automation/execute.md` §2.7 obtains `EXECUTION_READY_FOR_REVIEW` for the complete accepted Stage. Reviewer independently challenges all planned obligations against accepted Plan + Technical Authority (tech-spec) + integrated snapshot. A maintenance review is dispatched only after the `MES_MAINTENANCE` evidence-only Slice/Git lifecycle is complete and needs the same three-axis independent challenge against the recovery candidate Plan + current Technical Authority + Git/forensic/audit evidence. Both are Stage-layer independent review; there is no project review mode and this Contract is not reused for Project-level acceptance (see `mes.md` `PROJECT_READY`). PRD is not part of either review basis (basis vs mechanical reads: `tech-spec/acceptance.md#/entities/STATIC-27` — a bound verification command's test-process reads of version-controlled files, including PRD.md, are not basis; the Reviewer runs the command and checks its output, never BLOCKED for that reason).

## L2 — Review 阶段工作项（入口里程碑 → 工作项 → 结果去向）

八字段（`id` / `prior` / `what` / `runtime_links` / `allowed_results` / `per_result` / `completion_criteria` / `milestone`）的字段集与定义唯一 owner 是 `tech-spec/contracts.md#1.5`；本节只填值，不自创字段、不复制任何 owner 正文。`milestone` 只取既有闭集成员（`MES_STATUS_PHASES` / `LANE_MILESTONES` / `PROJECT_READY`，词表 owner 同上）；结果码与枚举一律以指针指向既有常量，本节不手抄第二份。**紧后由紧前反图派生**：机械成功不是控制事件，成功即按 `packages/runtime/src/cli/stage-sequence-catalog.ts` 的 `after` 边反向进入后继工作项，本节不另列后继表。

### 入口里程碑

- 入口：`stage-reviewer` 在 integrated snapshot 上收到 dispatch——前置是 Execute 侧取得 `EXECUTION_READY_FOR_REVIEW`（`LANE_MILESTONES`）与 `STAGE_REVIEW_DISPATCH` 事件；本节相位标签 `REVIEW`。
- 出口：`PASS` 的 Review PASS Evidence unit 承载 `STAGE_ACCEPTED`（`MES_STATUS_PHASES`）；其后 `wol stage-rotation` 换代，下一 Stage 进入 `PLANNING`，全部计划内 Stage 已接纳则本轮产生 `PROJECT_READY`。
- 读完本节即可做完本阶段的推进决策：各列是字段值（既有 owner 指针），不是阅读引导。

### 工作项

| id | prior | what | runtime_links | allowed_results | completion_criteria | milestone |
|---|---|---|---|---|---|---|
| `stage.review-envelope` | `execute.lane-cleanup` | Reviewer 在 integrated snapshot 上三轴独立重证全部 planned obligations，返回 review envelope | `proofloop envelope validate`（kind `review_result_envelope`；发起前同 kind `construct`） | `REVIEW_VERDICTS`（`packages/runtime/src/envelope/review-envelope.ts`） | `runtime.md#/entities/review-result-contract` | `REVIEW` |
| `stage.review-findings` | `stage.review-envelope` | 把非 PASS 的 operational Finding 写入 MES，并带显式 evidence_binding 指向已发布的精确 Review unit | `proofloop mes materialize`（`execute.stage_review`） | 写入成功（durable Finding）｜ typed no-write（PASS 或不可判定 outcome 是 no-write） | `runtime.md#/entities/review-result-contract` | `REVIEW` |
| `stage.review-publish` | `stage.review-envelope` | 发布 Review PASS Evidence unit，由该 unit 承载 accepted-stage support 与 `STAGE_ACCEPTED` | `proofloop evidence publish`（family `review`） | 成功发布 unit ｜ `EVIDENCE.*`（`EvidencePublishError`，`packages/runtime/src/evidence/flow-evidence-publish.ts`） | `runtime.md#/entities/flow-evidence-owner` | `STAGE_ACCEPTED` |
| `stage.rotation` | `stage.review-publish` | `STAGE_ACCEPTED` 之后换代：先执行 controlled archive，成功后执行 MES 半边 working-set exit | `node scripts/stage-archive.mjs`（工具层单一入口，不注册 CLI domain / operation；请求闭集与必填字段的 owner 声明 = `packages/runtime/src/stage-archive-command.ts` 的 `STAGE_ARCHIVE_COMMAND_REQUEST_KEYS`；MES 半边仍是既有 `wol stage-rotation`） | `WOL_STAGE_ROTATION_EXITED` / `WOL_STAGE_ROTATION_ALREADY_EXITED` / `WOL_STAGE_ROTATION_REFUSED`（wol 三态） | `rotation.md#/entities/mes-working-set-exit` | `N/A`（换代不产出里程碑标签；由下一 Stage 的 `PLANNING` 或本轮 `PROJECT_READY` 标记） |

`stage.review-envelope` 的 `prior` 取目录 `after` 边的真实机械紧前（一条 lane 的 cleanup）；Stage 级还要求完整 planned Slice 集合都已 integrated + cleaned，该集合条件由 `execute.md` §2.7 拥有，本节不复制。

### 结果去向（`per_result`）

条目形如 `<结果>` → 读 `<同侧指针>`（承接方 = `workflow.md` §3.1 该行的 owner 列）。**typed 拒绝不是新结果分支**：它不使本工作项完成，按 `workflow.md`（§3 的「verifier/reviewer finding 或事务 blocker」行）回 Brain 仲裁。

- `stage.review-envelope`：`PASS` → 读 `workflow.md#3.1` 的 `STAGE_REVIEW_PASS` 行（承接方 `brain`）；`FINDINGS` → 读 `STAGE_REVIEW_FINDINGS` 行（承接方 `brain`）；`BLOCKED` → 读 `STAGE_REVIEW_BLOCKED` 行（承接方 `brain`）。发起本工作项前读同表 `STAGE_REVIEW_DISPATCH` 行。
- `stage.review-findings`：写入成功 → 读 `workflow.md#3.1` 的 `FINDING_DISPOSITION` 行（承接方 `brain`，发起 disposition 前读）；同一 failure family 再现或跨 binding boundary → 另读 `FINDING_CONVERGENCE` 行（承接方 `brain`）。
- `stage.review-publish`：发布成功 → 读 `workflow.md#3.1` 的 `STAGE_REVIEW_PASS` 行（承接方 `brain`；`STAGE_ACCEPTED` 由该 unit 承载）。
- `stage.rotation`：`WOL_STAGE_ROTATION_EXITED` / `WOL_STAGE_ROTATION_ALREADY_EXITED` / `WOL_STAGE_ROTATION_REFUSED` → 各读 `workflow.md#3.1` 的同行名条目（承接方 `wol`）。

## Review method

`independent-goal-challenge`，按 `review_scope` 做 Stage 三轴（Outcome → Composition → Authority）独立挑战：normal 使用 accepted Plan + Technical Authority（tech-spec）+ integrated snapshot；maintenance 使用 recovery candidate Plan + current Technical Authority（tech-spec）+ maintenance Git/forensic/audit evidence。

Reviewer 全程 read-only（`edit: deny`），不修改 code、Plan、Authority、Evidence 或被审查 artifact，也不自行 route repair/replan。Reviewer 的 suggested solution 仅作参考，不构成 implementation authorization，Reviewer 不拥有 implementation design authority。禁止：一个轴 PASS 掩盖另一个轴 finding；generic quality score averaging；Reviewer 修改代码/Plan/Authority。
## 并行 Stage Review 的发布与归档顺序

多个 Stage 并行进入 Review 时，Review 的**发布**与**归档**都是移动 integrated basis 的动作，而 `stage_reviewer_dispatch` 的 PASS 发布要求 envelope 的 `reviewSnapshotRef` 仍等于当前 HEAD（`scripts/stage-review-publish.mjs` 第 5 步；否则 `STALE_INTEGRATED_BASIS` typed no-write）。因此并行 Review 必须按下面的顺序收敛，Brain 不得用改绑 snapshot、绕过第 5 步或手写 basis 的方式规避：

1. **先收齐、再发布**：并行派发的 Review 全部回报后，按回报顺序**逐个**发布 PASS 结论；某个 Review 的 snapshot 已被前一次发布移动 ⇒ 该 Review 按 fresh dispatch 在**当前 basis** 上重做（机制 fail-closed，不是缺陷），不得沿用过期 envelope。
2. **PASS 先归档成批**：本次已 PASS 的 Stage 在发布完成后**成批归档**（`artifact-archive` 纯重命名 + 归档提交），不因另一个 Review 仍未回报而扣住已 PASS 的 Stage。
3. **FINDINGS 后修复、再迭代**：有 FINDINGS 的 Review 走既有 repair / replan 出口；其修复与重新评审**排在已 PASS 者归档之后**，并在新 basis 上重新派发该 Stage 的 Review。重复 1–3，直到本轮所有并行 Review 都为 PASS 且已归档。
4. **禁止**：在有 Review 在审时移动 HEAD 后仍沿用旧 envelope；把未 PASS 的 Stage 与已 PASS 的 Stage 混作一次归档；为迁就并发而降低第 5 步判据（该判据的收窄属框架变更，须按 `AGENTS.md` 另行取得用户确认）。

## 审计面：代码实现（用户裁定，2026-12-06）

**用户原话：**「记录下来以后 sr 不再审计过程问题，所有的审查必须以代码实现为主」。

- **Stage Review 的判定面只有代码实现**：`Outcome` / `Composition` / `Authority` 三轴都按「代码、测试与契约要求的可执行证据」判定；Reviewer 的 finding 必须是可由代码或测试判红的实现问题。
- **Brain 的过程/行为类观察不进判定**：例如 Brain 自己是否一次只提一个问题、是否复用了既有 owner、汇报措辞是否得体——这类观察写进 `non_blocking_observations` 或交 Brain 记台账，**不得**成为 `FINDINGS` 依据，也不得据此判 Stage 未达成。
- **若某条 PO 本质是过程义务（非代码可实现）**：Reviewer 判 `PLAN_GAP`（subtype 指明该 PO 不可由实现验收），由 Planner 把它改写成可实现的义务或移出交付面；**不得**为了满足它而要求 Brain 补行为证据，也**不得**把过程义务当作 Stage 阻断。
- **过程缺陷的承接方仍是 Brain**：过程类问题按既有台账 / Authority / 新 Stage 路由处理，不占用 Stage Review 的判定位。

## 三轴范围

### Outcome

验证：

- accepted Plan / Acceptance 在 integrated reality 是否成立
- real user-observable outcome
- counterexample / scenario
- 边界与关键错误路径验证

（PRD 不进入三轴 normal basis；绑定验证命令的机械读取区分见 `tech-spec/acceptance.md#/entities/STATIC-27`）

### Composition

验证：

- cross-slice flow
- producer → consumer
- state/data flow
- error / recovery
- cross-slice seams
- Stage-level risk / NFR

### Authority

验证：

- Architecture
- Contracts
- Acceptance
- Stage / cross-slice consequence
- 当本阶段涉及某项覆盖完整性声明（如跨角色消息覆盖）时，确认**集成后的结果仍满足该声明**——重点检查实施与集成带来的变化（kind 增删、owner 声明变更、排除项调整），复用已有证据与报告；不新增审查轴、单独报告或通用扫描器。

## Review packet 纪律

finding 的 current-contradiction 方法（具体矛盾 → 规范绑定 → 后果绑定）由
stage-reviewer/SKILL.md 持有，本 Contract 不复制。Review packet 在 Required fields
的 ref-first 基础上，只携带稳定 refs、identities、bindings 与 factual evidence
limitations；不包含 Brain 撰写的 evaluative diagnosis、preferred route、planning
critique 或预期 reviewer 独立推导的 acceptance criteria。
## Required fields

Packet 改为 ref-first；`review_scope: stage` 使用 accepted Plan + Technical Authority (tech-spec) + integrated snapshot，`review_scope: maintenance` 使用 `execution_mode: MES_MAINTENANCE`、recovery candidate Plan + current Technical Authority + maintenance Git/forensic/audit binding。两者均不包含 Brain 投影的产品层引用、目标摘要、解读或 Brain acceptance criteria（去 generic canonical Authority、去 raw Stage risk level、去 Brain acceptance criteria）。Reviewer 从 stable refs 独立自读并重建目标与验收标准：
- `review_scope: stage | maintenance`
- `execution_mode: NORMAL | MES_MAINTENANCE`（`stage` 只能 `NORMAL`；`maintenance` 只能 `MES_MAINTENANCE`）

- Stage ID
- mode-specific Plan ref（normal=accepted Plan；maintenance=recovery candidate Plan）
- Stage Map ref / entry ref (when needed)
- Technical Authority refs (Architecture / Contracts / Acceptance)
- Stage branch ref / maintenance evidence root
- 各 Slice evidence refs（每条 `<slice-id>:<evidence-ref>`，每个 planned Slice 恰一条，用于组合审查的 producer→consumer 对照） / MES fact context / maintenance Git evidence refs
- Integrated snapshot (commit or tree ref / Git basis) / maintenance evidence snapshot (Git candidate refs + frozen/forensic/audit tuple)
- actionToken
- verification_type (initial | recheck)
- Clean-room requirement (yes / no)
- 组包材料 `review_materials`（绑定本派发 Plan 的全地址两张有序全集、逐项证据/缺口、NORMAL 集成工件或 maintenance 冻结/取证/审计绑定；见下「Review materials schema」）

以下 ```text 块是本小节 13 个条目的 **machine-consumed 声明**：字段名（exact case，逐条恰一个字段，不合并 / 不拆分）与 `review_scope` ↔ `execution_mode` 条件以本小节上文条目为唯一来源；Runtime 同源入口 `packages/runtime/src/envelope/review-envelope.ts` 的 `STAGE_REVIEWER_DISPATCH_FIELDS` / `STAGE_REVIEWER_DISPATCH_SCOPE_MODE_PAIRS` 与该块逐项相等（PO-S15-F-05 / PO-S130-A-01），本小节不改变其余条目语义。

```text
stage_reviewer_dispatch_fields: review_scope, execution_mode, stage_id, plan_ref, project_stage_map_ref, authority_refs, branch_ref, slice_evidence_refs, review_materials, review_snapshot_ref, actionToken, verification_type, clean_room_requirement
stage_reviewer_dispatch_scope_mode_pairs: stage/NORMAL, maintenance/MES_MAINTENANCE
```

**派发通行码可推导**：NORMAL `stage_reviewer_dispatch` 的 `actionToken` 按 `tech-spec/contracts.md#/entities/derivable-action-token-contract` §2.1.7 由该 Stage 的已核验 readiness / accepted binding 派生——`subject = [delivery_cycle_id, stage_id]`、`basis = [verification_result_ref, integrated_head]`；Brain 构造前用 `packages/runtime/src/envelope/dispatch-token.ts` 的只读 `deriveStageReviewDispatchActionToken` 取得，`review_result_envelope` 回显该派发值。匹配通行码只证明身份关联：Review PASS 的发布仍按 `.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner` 核对真实现场记录与 ref / digest / verdict。


### Review materials schema

`review_materials` 是 `stage_reviewer_dispatch` 的必填闭集组包字段；字段名、条件与嵌套键只以本段及 Runtime 同源声明 `packages/runtime/src/envelope/review-envelope.ts` 的 `REVIEW_MATERIALS_SCHEMA` 为 owner（语义覆盖、快照与证据归属由 `packages/runtime/src/evidence/stage-review-materials.ts` 只读派生/校验）。材料必须绑定本次派发 `plan_ref` 的准确 Plan 三元组与两张有序全集（`proof_obligations` 先、`seams` 后，逐项 `<plan_ref>#<anchor>`）；证据不足时保留该项空 `evidence_refs` 并给出具名 `gap`，不得少项。

```yaml
review_materials:
  plan:
    ref: <Git commit id of the exact Plan basis>
    path: <root-relative Plan path; equals dispatch plan_ref>
    sha256: <exact Plan blob SHA-256>
  snapshot_evidence_refs:  # NORMAL only; required non-empty; forbidden for MES_MAINTENANCE
    - commit: <Git commit id of the integrated snapshot>
      path: <root-relative delivery/verification/<tree_digest>.json>
      sha256: <exact artifact blob SHA-256>
  maintenance_binding:  # MES_MAINTENANCE only; required; forbidden for NORMAL
    frozen_snapshot_ref: <root-relative frozen MES snapshot>
    frozen_snapshot_sha256: <exact-source-sha256>
    frozen_fact_count: <positive integer>
    forensic_ref: <root-relative immutable incident ref>
    forensic_sha256: <exact-incident-sha256>
    audit_ref: <root-relative read-only audit ref>
    audit_sha256: <exact-audit-sha256>
  obligations:  # required; one entry per Plan proof_obligation then per Plan Seam, in Plan order
    - obligation_ref: <plan_ref#anchor>
      evidence_refs: [<readable accepted/applicable evidence ref>, ...]
      gap: <required exactly when evidence_refs is empty; forbidden otherwise>
```

`review_materials` 的逐项语义：普通（initial / bounded recheck）材料绑定当前唯一已接纳 Plan 与当前集成快照的 v2 验证工件（缺件、错树、陈旧或变异工件具名拒绝）；维护材料只绑定准确恢复候选 Plan 与既有冻结/取证/审计绑定，不得用普通集成快照/工件或普通模式串用。

### Envelope schema
```yaml
review_result_envelope:
  actionToken: <ephemeral dispatch/lane token; not durable>
  verdict: PASS | FINDINGS | BLOCKED
  outcome_verdict: PASS | FINDINGS | BLOCKED
  composition_verdict: PASS | FINDINGS | BLOCKED
  authority_verdict: PASS | FINDINGS | BLOCKED
  verification_type: initial | recheck
  stage: <canonical Stage ID>
  review_scope: stage | maintenance
  execution_mode: NORMAL | MES_MAINTENANCE
  planRef: <stage=accepted Thin Plan ref; maintenance=recovery candidate Thin Plan ref>
  authorityRefs: [<canonical tech-spec ref>, ...]
  maintenanceBinding:  # maintenance only; omitted for stage
    frozenSnapshotRef: <root-relative-frozen-MES-snapshot>
    frozenSnapshotSha256: <exact-source-sha256>
    frozenFactCount: <exact-source-fact-count>
    forensicRef: <root-relative-immutable-incident-ref>
    forensicSha256: <exact-incident-sha256>
    auditRef: <root-relative-read-only-audit-ref>
    auditSha256: <exact-audit-sha256>
  gitBasis:
    head: <40-hex Git HEAD>
    branch: <stage branch>
    worktree: <root-relative worktree>
  reviewSnapshotRef: <stage=integrated Stage snapshot ref; maintenance=Git candidate/integration evidence snapshot>
  claimed_route_code: IMPLEMENTATION_DEFECT | PLAN_GAP | TECHNICAL_UNKNOWN | RUNTIME_BLOCKER | USER_DECISION_REQUIRED | EVIDENCE_GAP   # closed route enum; required for FINDINGS/BLOCKED
  # PASS 禁止携带 claimed_route_code（闭集与条件由 Runtime 校验器一致执行）
  subtype: <required for FINDINGS/BLOCKED>
  finding_id: <id | none>
  finding_evidence_refs: [<ordered durable ref>, ...]  # non-PASS non-empty; PASS []
  affected_stage: <stage ID>
  affected_outcomes: [<item>, ...]
  affected_artifacts: [<root-relative ref>, ...]
  evidence: <narrative description; not durable>
  obligation_evidence:  # required；当前 Stage 已接纳计划的全部 PO / Seam 一条（有序全地址；缺证以具名 gap 表达，缺证不能 PASS）
    - obligation_ref: <accepted Plan PO/Seam ref；tech-spec entity ref 不是合法取值>
      evidence_refs: [<non-empty accepted/re-readable evidence ref>, ...]  # non-empty OR gap, exactly one
      gap: <required exactly when evidence_refs is empty; forbidden otherwise>
  enforcement_points:  # required on PASS；当前 Stage 已接纳计划的全部 PO / Seam 一条（B2 载体）
    - obligation_ref: <accepted Plan PO/Seam ref；tech-spec entity ref 不是合法取值>
      enforcement_point: <代码校验入口 / 静态腿 / 行内断言；root-relative 路径 + 符号>
  non_blocking_observations:  # required（可为空）；本次 Stage Reviewer 自己报的非阻断观察（B3 载体）
    - observation: <文本>
      source_ref: <本 envelope 自身 ref；CV 无 observation 通道，不接受 cv result ref>
      binding: obligation | not_carried
      target_ref: <具体 Stage / Plan 义务的精确锚点 ref；not_carried 时省略>
      owner: <owner>
      stage: <承接 Stage>
      reason: <仅 not_carried 必填>
  suggested_solution: <optional reference only>
  reason: <required for BLOCKED>
  suggested_owner: <owner>
  invalidation_scope: [<root-relative ref>, ...]
  resume_target:
    owner: <MES_RESUME_TARGETS value>
    phase: <phase>
    stage: <stage-id | none>
```
此 envelope schema 由本 Contract 唯一拥有；`actionToken` 回显该次 Stage Review 派发的可推导值（见上文「派发通行码可推导」），仅作 transport/lifecycle binding。Reviewer envelope 是 Brain 接纳前的 structured Link input，不要求预先存在的 durable `resultRef`；Brain 发起 Review PASS Evidence publish 后由 flow-evidence-owner 从 canonical durable relation 产生/校验 accepted-stage support 所需的 `result_ref`；maintenance Review 只产生 Git/Link evidence，不 materialize MES Finding/Stage fact。Review 不新增专属 submission identity、payload hash 或第二个 envelope schema。
## 机械接口使用

- Reviewer 发送 review envelope 前，经 `packages/runtime/src/envelope/review-envelope.ts` 同源入口构造/校验（同一 schema 驱动 construct 与 validate；发送内容即通过校验的那一份）；Brain 接收端用同一 validate 检查。字段闭集与条件仅以本 Contract「Envelope schema」为来源，机械模块闭集与本文逐项相等（STATIC-29 / STATIC-11 / STATIC-37 精神），本 Contract 不复制第二份 schema。
- `basis_refs` ↔ `finding_evidence_refs` 映射：`execute.stage_review` 事件的 `basis_refs` 承载 review 目标 refs（恒非空，required caller field）；FINDINGS/BLOCKED 时 durable Finding 的 `finding_evidence_refs` = Reviewer 提交的有序 `basis_refs`（verbatim，Reviewer→Brain 唯一结构化 evidence handoff）；PASS 时本 envelope 的 `finding_evidence_refs` = `[]`（PASS 不携带非成功字段；事件 `basis_refs` 仍恒非空）。
## Operational verdict

Reviewer 返回结构化 verdict，闭集为 `PASS | FINDINGS | BLOCKED`：

- **PASS**：三轴全部通过且 binding 正确；`review_scope: stage` 由 Brain 发起 Review PASS Evidence publish（单一 owner `.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner`），accepted-stage support 与 Stage 正式接纳由 Evidence unit 承载（支持视图经单一 owner 重建），MES 不写 Stage fact；`review_scope: maintenance` 仅形成 evidence closure，不写任何 MES Stage/terminal fact；是否关闭 live lifecycle 由 `.agents/contracts/brain/automation/agent-lifecycle.md` 对应 matrix row 的 `close_when` 决定。
- **FINDINGS**：至少一个轴未通过 → Reviewer 提交结构化 `finding_evidence_refs` 与 `claimed_route_code`；`review_scope: stage` 下 Brain 可按现有 semantic Finding/MES disposition 处理；`review_scope: maintenance` 下 Brain 只接纳结构化 evidence、决定 bounded route，不写 MES Finding/Task/Work/Stage/terminal fact。Reviewer 若提供 suggested solution 仅作参考，不构成 implementation authorization。
  - 若缺乏 normative support 或超出审查边界，Brain 裁决为 `VERIFIER_OVERREACH`（`accepted_route_code = null`，无 producer repair，无 current-stage Replan，不触发 `HUMAN_REQUIRED`）；
  - 若 claim 成立，Brain 按对应 mode 决定 bounded repair/Replan/Propose/Research；maintenance 全轴 PASS 仍只形成 evidence closure，不写 `STAGE_ACCEPTED`。
- **BLOCKED**：外部阻塞、前置缺失或环境问题 → no-write；Reviewer 提交 `claimed_route_code`，Brain 重读 durable facts 后按 mode 走 typed recovery；`stage` 可按现有 `FINDING_DISPOSITION`，`maintenance` 只保留结构化 blocker/evidence，不写 MES，保留 `subtype`、`reason`、`invalidation_scope`、`resume_target`。

### 阻断边界（Finding 何时阻止 Stage 完成）

Reviewer 仍须完整报告观察与反例，但一个 Finding 是否**阻断 Stage 完成**，取决于它能否证明：**当前实现违反已授权的、有限的产品或技术验收义务，并影响相应结果的正确性、完整性或实际执行**。据此区分：

- **阻断**：真实消息字段/格式错误；漏掉 owner 已声明且适用的消息分支；错误接纳、错误 ACK、任务无法实际交接；已纳入当前验收范围的确定性 schema / registry / 行为 seam 失败；声明与真实运行证据不符（含把未闭合边界冒充为已闭合）。
- **不阻断**：仅为寻找通用源码分析器盲点而注入的、未进入实际产品执行路径的任意源码形态（例如未参与消息构造/校验/分派的独立数组、别名/包裹/死引用/不可达引用等构造），**除非**该形态同时构成上述任一阻断条件。此类观察仍须如实记录为 evidence 或代码质量观察，但不构成无限延长 Stage 的理由，也不得被声明为已证明。

**B2 / B3 的结构化载体（两个义务各有自己的 durable 归属，不共享一个事件）**：`enforcement_points` 与 `non_blocking_observations` 是本 Contract 拥有的 envelope 字段（形状见上「Envelope schema」），**不是叙述**。`PASS` 的 `enforcement_points` 必须覆盖**当前 Stage 已接纳计划的全部 PO / Seam**且每项 `enforcement_point` 可解析；`non_blocking_observations` 只收纳**本次 Stage Reviewer** 报出的不阻断观察，`source_ref` 必填，取值只能是本 Stage `review_result_envelope` 自身（obs.* 逐条指向发送该 envelope 的本次 review；CV `PASS` 观察**不在**该数组内——CV 侧无 observation 通道）。B2 / B3 的落盘去向唯一归 `.agents/contracts/brain/automation/runtime.md#/entities/review-result-contract`（本段不复述该 owner 的正文）：**PASS 路径**的 B2 / B3 载体、逐项核对、提交与回读判据一律以该 owner 为准；**non-PASS 路径**不因本条改变——Finding 身份仍由本 Contract 已有的有序 `finding_evidence_refs` 与 exact Review Evidence 承载（PASS 路径不产生 Finding，故不经 `finding_disposition` 承载，不得以 `result_ref` 冒充 `finding_ref`），不经 PASS 制品。Brain 接纳前逐条核对；缺字段、义务未覆盖、或任一条 ref 不可解析即不接纳（no-write）。

**稀疏 Finding 不是 disposition 来源（S98-C，指针）**：non-PASS Review publish 只产生 Git Evidence 侧（Review `result` 与稀疏 `finding`）；`finding.disposition` 的唯一可消费来源是 MES operational 载体。两侧的字段权威、配对判据、载体清单与缺载体诊断一律以 `.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner` 为准（本段不复述其正文）；本段只登记该 owner 的消费顺序：evidence publish → `execute.stage_review` → `finding.disposition`。

**验证基线时效（B4）**：Review 必须核查本次静态腿的 basis——**tracked 与新建 untracked 源文件都在扫描面内**；Authority 结构 / 文本改动与其静态腿同批，或已声明「主树基线预期红」并列出收口义务。把旧基线的绿腿当作新结构的验收，判为阻断。判据 `tech-spec/contracts.md#6.0`、`tech-spec/acceptance.md#/entities/STATIC-59`。

**B2 强制点列报**：Stage Review 报告必须对**当前 Stage 已接纳计划的全部 PO / Seam**逐条列出其**强制点**——该义务在代码 / 流程中被强制执行的位置（校验入口、静态腿、行内断言）。没有强制点的义务是"没人执行的规则"，Review 判为阻断。**边界**：旧 Stage 报告不回填、不扩成全仓历史义务重审；同一检查支持多个相关条目时，「分别列出」不等于「同一验证必须运行多遍」。判据 `tech-spec/acceptance.md#/entities/STATIC-29` supplement、`tech-spec/acceptance.md#/entities/E2E-05`。
该边界不改变本节的四性质仲裁与 `FINDING_DISPOSITION` 分类，也不限制 Reviewer 报告与反例的完整性；它只约束"是否阻断 Stage 完成"，且不得被用来把已授权义务的失败降级为 PASS。

**非阻断 observation 的归宿**：不属于上述四性质、因而不阻断 Stage 完成的 observation，不得只留在 Review 叙述里——Brain 必须核对 Reviewer 在结构化观察中绑定可重读的具体 Stage / Plan 义务（`obligation`，含精确 `target_ref`、owner 与承接 Stage），或在同一轮显式判定「不承接」（`not_carried`，在 `reason` 中给出理由与依据，省略 `target_ref`）。只写进叙述的 observation 等于丢弃：下一轮没人会重读 Review 正文。

`STAGE_ACCEPTED` 是 normal Stage 接受的唯一正式接纳语义；它由 Brain 校验结构化 verdict 并发起 Review PASS Evidence publish、经 flow-evidence-owner 发布为 Evidence unit，不产生 Gate、Receipt、admission 或 finalize 凭证。Maintenance Review 不产生任何 Stage/terminal operational fact。

### Return codes

Return codes 是 `review_result_envelope` 的闭集必填/条件字段子集，不构成第二份 schema：全部字段名、大小写、类型、必填与条件、闭集（含 `claimed_route_code` 的 closed route enum）与 binding 规则以上文「Envelope schema」为唯一来源，此处不重复字段清单。Brain 只按该 schema 校验并接纳 Reviewer 的 structured verdict。

`finding_evidence_refs` 是 Stage/maintenance Reviewer → Brain 的唯一结构化 evidence handoff：FINDINGS/BLOCKED 必须为有序、非空、稳定且可供 Brain 处理的 refs；normal Stage 下 Brain 可写入 durable Finding facts，maintenance 下 refs 只作为 evidence，不写 MES Finding。PASS 必须为空数组。Reviewer 不持久化 narrative；本 Contract 是 envelope/result 字段唯一 owner，Technical Authority 只规定 durable relation semantics。

## Bounded recheck

允许 same Reviewer recheck 的条件：

- Stage Goal 未变；
- Technical Authority (tech-spec) 未变；
- Plan/Slice partition 未发生 material change；
- repair scope bounded；
- Reviewer lifecycle still trustworthy。

bounded repair **只由 General 承担**（Worker 不承担：Stage Review 判 FINDINGS 时该 Stage 的 Task 已按既有语义终结，不存在可合法派发的 Worker execution lifecycle；把 review finding 修复伪装成 Task 交付会绕过 Task 级接纳）：Brain 已接纳 problem claim，并按 mode 通过 General Contract 提供 explicit allowed/forbidden scope 与 pointer-first repair packet（不要求 Brain 提供 acceptance criteria），repair owner 自主决定 bounded HOW，Brain 不替 repair owner 构造 technical repair design，Reviewer 也不拥有 repair design authorization。
对 `MES_MAINTENANCE`，General 仅作为本 Review Contract 定义的 post-Review bounded-repair exception：packet 绑定 Reviewer 的 `finding_evidence_refs`、Brain 的 `accepted_route_code` 与完整 maintenance evidence binding，不创建或要求 MES Finding/FINDING_DISPOSITION；它不改变前置 Worker/CV/Integration/Review execution lane。
General 作为 one-shot bounded repair owner 修复 bounded implementation/composition defect 时，经 `direct-fix` Git boundary 建立 Git 事实，不创建 Slice candidate、不产生 `READY_TO_INTEGRATE`、不运行 Slice CV，也不调用 Integration，General 不继承 Worker Slice lifecycle。

Review `FINDINGS` 的 route 顺序（Brain 在写 durable `FINDING_DISPOSITION` 前完成该判断；Reviewer 的 `claimed_route_code` 仅是证据，不构成授权）：
1. **先仲裁 Finding**：按 `workflow.md` §2.1 Step 3 的四性质和 Disposition 分支完成判断。仅有效、可授权纠正的 Finding 进入后续 bounded repair / Replan 判断；其他结果按该节现有对应 route 处理。

2. **再判 bounded repair**：当前 accepted Plan 已覆盖该缺陷，且 Stage Goal / Technical Authority (tech-spec) / Plan-Slice partition / material scope 未变、能够在现有授权内给出有界 allowed/forbidden scope → 按既有 bounded repair 继续（General 走其 one-shot `direct-fix`，不建 candidate、不产生 `READY_TO_INTEGRATE`、不跑 Slice CV、不调 Integration；Worker 不在本条 route 内），修复后按 Reviewer binding 决定 recheck 范围。**原 Execute Task 已完成或已 `TASK_COMPLETE` 不使 post-Review 修复授权失效**：该授权来自本 Review 分支的 Brain 判断与 packet 的 explicit allowed/forbidden scope，不来自 Task 级 `execution_scope`；不得仅因"当前执行图无该路径的 current writer"而升级为 Replan。
3. **仅当确实缺少 Plan 义务**（例如必须新增 Task/Slice 写路径才能合法修改）**或修复会改变 material Plan 范围**时，才走既有 Planning/Replan（或相应上游）route。

两条 route 都不新增 Gate/state/Schema；Plan material revision 之后按 reset 规则（`.agents/contracts/brain/automation/planning.md` §2.3）决定同一 SPV 的 bounded recheck 或 fresh full initial。

一旦 Goal / Technical Authority (tech-spec) / Plan/Slice partition / material scope 发生实质变化，退出 bounded Review repair，继续走既有 Replan / Propose / Research / fresh-review 路由；不新增 Review 专用 phase、state、Gate、Receipt 或 recovery 机制。
即使 repair 产生新 Git snapshot，也不自动要求 fresh Reviewer。

必须 fresh reset（`REVIEW_RESET_REQUIRED`，fresh Reviewer 完整独立初审）：

- Goal change；
- Technical Authority change；
- Replan materially changes Slice/dependency；
- repair scope materially expands；
- Reviewer continuity/trust lost。

Fresh Reviewer 不能以旧 Agent Name、旧 clarification 记录、旧 finding 摘要或旧 verdict 推断新结论。

## Receipt / admission

Stage Reviewer 不写任何 Receipt，也不触发 Gate/admission/finalize 业务。normal `STAGE_ACCEPTED` 只由 Brain 校验结构化 verdict、发起 Review PASS Evidence publish，并由 flow-evidence-owner 发布为 Evidence unit；maintenance Review 只产生 Git/Link evidence，状态迁移只来自允许的 normal MES 记录、Evidence unit 与 Git reality。

## Review-loop lifecycle pointer

Stage Review 是泛化 review-loop 的一个实例。发生 initial dispatch、FINDINGS/BLOCKED、repair 后 recheck、target/basis/identity/trust 变化、Agent/Host/Link loss，或准备 recall/close 时，fresh-read `.agents/contracts/brain/automation/agent-lifecycle.md` §§3、6–8。
本 Contract 只拥有 Stage Review 的三轴方法、envelope 与 verdict；lifecycle matrix 是 retain/continuation/close/reset 的唯一 owner。Reviewer 的 raw `PASS` 不是 close；只有 Brain 接纳 `STAGE_ACCEPTED` 且对应 matrix row 的 `close_when` 成立后才可关闭。

## Historical

旧 `review_scope: project` mode、Stage Gate、Review admission Receipt、`review finalize-stage`、`project finalize-review` 与 `PROJECT_ACCEPTANCE` 均为 Historical/legacy，不再构成 active 路由；本 Contract 不引用它们作为业务前置。
