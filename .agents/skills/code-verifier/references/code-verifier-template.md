# Code Verifier 派发模板

本模板供 Execute Flow Contract（`.agents/contracts/brain/automation/execute.md`）由 Brain 直接调度 Slice-level Code Verifier（CV）使用。CV 是只读的独立反驳者，验证 Worker 形成的 `SLICE_CANDIDATE_READY` 是否真实满足 Slice Goal。它不做 Task-level review，不调用任何旧 CLI，不写 Receipt/Manifest/Evidence/Context。本模型无 Context Evidence gate、无 admission、无 digest 链；finding 只是 evidence，route 由 Brain 决定。`MES_MAINTENANCE` 下 CV 仍只读验证 recovery candidate/Git evidence，不写 MES。

## 派发数据包
以下 fenced 块是 `cv_dispatch` packet 字段闭集、大小写、必填与条件的 **machine-consumed canonical 声明（唯一 owner）**；`maintenance_binding` 是 **`MES_MAINTENANCE` 条件闭集嵌套对象**（`NORMAL` 下必须省略），`git_basis` 为闭集嵌套对象，`forbidden_scope` 为字符串列表。Runtime 同源入口 `packages/runtime/src/envelope/worker-cv-family.ts` 的 `CV_DISPATCH_FIELDS` / `CV_DISPATCH_MAINTENANCE_BINDING_FIELDS` / `CV_DISPATCH_GIT_BASIS_FIELDS` 与该块逐项相等，且不新增块外字段。

```yaml
execution_mode: NORMAL | MES_MAINTENANCE
target_agent: code-verifier
caller: brain
verification_type: initial | recheck
stage_id: <stage-id>
slice_id: <slice-id>
project_root: <canonical-trust-root>
thin_plan_ref: <NORMAL=root-relative-accepted-thin-plan; MES_MAINTENANCE=root-relative-recovery-candidate-Thin-Plan-ref>
slice_goal_ref: <plan-ref>#<slice-id>   # 必须解析到 thin_plan_ref 所指 accepted Plan 中本 Slice（slice_id）的条目；裸 ref-id 不可解析即 fail closed
po_ids: []        # 证明义务指针：本 Slice 绑定的 PO po_id（canonical `PO-…`，非空、不重复、不搬运 statement / oracle）
authority_refs: []        # Technical Authority: Architecture / Contracts / Acceptance 稳定 ref（refs 闭集不含 PRD；PRD 不作判定 basis，机械读取区分见 SKILL「变更边界」/ STATIC-27）
acceptance_refs: []       # 必须非空：本次验证绑定的 acceptance ref
maintenance_binding:  # closed nested object {frozen_snapshot_ref, frozen_snapshot_sha256, frozen_fact_count, forensic_ref, forensic_sha256, audit_ref, audit_sha256} — MES_MAINTENANCE only; omitted for NORMAL
  frozen_snapshot_ref: <root-relative-frozen-MES-snapshot>
  frozen_snapshot_sha256: <exact-source-sha256>
  frozen_fact_count: <exact-source-fact-count>
  forensic_ref: <root-relative-immutable-incident-ref>
  forensic_sha256: <exact-incident-sha256>
  audit_ref: <root-relative-read-only-audit-ref>
  audit_sha256: <exact-audit-sha256>
actionToken: <current-dispatch-token>
git_basis:  # closed nested object {candidate_ref, diff_ref, head}
  candidate_ref: <NORMAL=live Slice worktree branch/ref — pre-CV 验证 basis，非 durable canonical proofloop-<stage>-<slice> ref; MES_MAINTENANCE=live maintenance Slice worktree branch/ref — pre-CV 验证 basis>
  diff_ref: <root-relative-diff-or-patch-ref — NORMAL/MES_MAINTENANCE=当前待验证 worktree diff>
  head: <NORMAL/MES_MAINTENANCE=live worktree 当前 HEAD>
tests_ref: <ref>
worker_result_refs: []    # NORMAL=Worker Result refs; MES_MAINTENANCE=Worker Link evidence refs; 仅 supporting evidence，不作为 primary
forbidden_scope:
  - source edits
  - test edits
  - plan edits
  - Evidence edits
  - Receipt writes
  - commits
expected_result: PASS | FINDINGS | BLOCKED
```

## 逐 PO 反驳

CV 的结论必须是**逐 PO** 的，不是整体印象：dispatch 的 `po_ids` 给出本 Slice 绑定的证明义务指针，CV 按 `.agents/contracts/brain/automation/planning-owner.md#/entities/accepted-plan-machine-read` 从 accepted Plan 读取每个 PO 的 `oracle` / `seam` / `assertion_class` 并逐条设计 concrete refutation（含「该 PO 引用的测试能否抓住缺陷」这一 red-capable 判据）。PO 与测试都不可证的取消平均，只按 PO 记账。

聚合到结果时使用下列 machine-consumed 声明（唯一 owner 为本节；Runtime 同源入口 `packages/runtime/src/envelope/worker-cv-family.ts` 的 `CV_PO_REFUTATION_FIELDS` / `CV_PO_REFUTATION_STATUSES` / `CV_PO_REFUTATION_INPUT_FIELDS` 与本块逐项相等）：

```text
cv_po_refutation_fields: po_id, status
cv_po_refutation_statuses: VERIFIED, FAILED
cv_po_refutation_inputs: po_ids, acceptance_refs_checked, failed_acceptance_refs
```

- `po_id` 取 dispatch `po_ids` 中的 canonical PO 编号，`status` 闭集为 `VERIFIED | FAILED`；每条绑定 PO 恰好一条记录，顺序同 dispatch。
- 输入只读上面三个列表（`po_ids` 来自 dispatch，另两个来自 §允许的结果）：每条 `po_id` 必须出现在 `acceptance_refs_checked`（未反驳的绑定 PO 不得读成 `VERIFIED`），`acceptance_refs_checked` / `failed_acceptance_refs` 中 PO 形状的条目必须属于绑定集合，`PASS` 不得携带失败义务，`FINDINGS` 至少一条。
- 同源入口 `deriveCvPoRefutations` 执行上述闭包，`validateCvPoRefutation` 校验单条记录；违反闭包按既有 `RESULT_INVALID` typed fail closed，不新增错误系统。
- 上表是**唯一声明**，三个读面共享同一来源：envelope 同源入口（`CV_PO_REFUTATION_SCHEMA` 的 `construct` / `validate`）、MES 请求投影（`execute.cv_result` 的 payload 字段 `po_refutations`，由 `deriveCvPoRefutations` 派生并与 `po_ids` / 结果义务列表对齐）、以及只读 shape 查询（`(mes-materialize, execute.cv_result)` 的 payload 层逐条渲染 `po_id` 与闭集 `VERIFIED | FAILED`）。删除或变异该声明时三处同源检验同时可判红。该字段的必填性由 Slice dispatch 的 PO 绑定在请求时决定（绑定 PO 时每条绑定 PO 恰好一条记录为必需；无绑定 PO 的旧形态禁止携带），查询面按 owner 判定呈现为 `conditional`，逐请求接纳判定仍归 MES 闭包。
- **「已反驳」的判据按 PO 的 oracle 与 assertion class 等比**：对一次性文档迁移类 Slice 中 `class: coverage` 的逐条对账 PO，「机械腿全量绿 + 入库逐条制品结构/计数复核 + 有记录的内容抽样且无未闭合反例」即构成该 PO 的独立反驳（判据唯一 owner：`tech-spec/acceptance.md#/entities/E2E-95`「CV 覆盖门槛」段）；此时把该 PO 写入 `acceptance_refs_checked` 并记 VERIFIED 是诚实结论，不是把抽样冒充全量——全量部分由机械腿与制品复核承担，抽样范围写进 summary。行为类 PO（regression / equivalence）与机械腿覆盖不到的失败形态仍须全量独立反驳。机器闭包不变：不新增 status 值、不新增 Result 字段。

## 必需输入

- Slice Goal（`slice_goal_ref` 必须解析到 `thin_plan_ref` 所指 accepted Plan 中 `slice_id` 的条目）、逐 PO 指针（`po_ids` 非空、canonical、不重复）、Technical Authority/Acceptance 稳定 ref（tech-spec-only，refs 闭集不含 PRD；`acceptance_refs` 非空）、对应模式的 Plan binding、candidate Git ref/diff、real code/tests；`MES_MAINTENANCE` 另需完整 frozen/forensic/audit binding 与 physical quarantine 证据。
- `NORMAL` 使用 accepted Thin Plan 与 MES work identity，且首次合法 CV 提交**省略 resultRef**：durable `result_ref` 由 Runtime materializer 从 replay tuple 派生（CV 不能预测/伪造尚不存在的 durable identity），经 readback 返回后可在重放时回显；回显值与任意/foreign ref 一样不进入 payload digest、不参与 durable identity（digest 定义与 pre-patch 一致：旧带-ref 提交对未改写 snapshot 幂等 byte-stable 重放，不同语义 payload 仍为 typed conflict）；`MES_MAINTENANCE` 使用 recovery candidate Thin Plan + current Technical Authority + live maintenance Git basis + exact frozen/forensic/audit tuple + Brain bounded dispatch authorization，不要求或产生 MES identity/resultRef；CV packet 必须能支撑对应 Worker→CV→Integration 链路。
- Worker Result refs / Worker Link evidence 仅作 supporting evidence，不替代独立验证；
- 验证 basis 按 mode 显式：`NORMAL` 是 live Slice worktree basis（`candidate_ref` 指向当前 live worktree branch/ref，`head` 绑定该 worktree 当前 HEAD，`diff_ref` 绑定当前待验证 worktree diff）；这不是 durable canonical `proofloop-<stage>-<slice>` candidate ref（后者只在 post-PASS `slice-output` 建立，作为 Integration 输入）；`MES_MAINTENANCE` 使用 recovery candidate Plan ref + live maintenance worktree basis + frozen/forensic/audit binding；后者不在 PASS 前发明 durable MES result 或第二 candidate store。
- read-only 约束与 expected result；`MES_MAINTENANCE` 下 CV 可只读核对 frozen snapshot exact digest/count、forensic/audit refs、quarantine 与 isolated fixture 结果，但不得写真实 project MES。
- MES writer incident 的 packet 授权判据读 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「故障影响」；public `EXECUTE` observation 不能代替 dispatch authorization。`execution_mode: MES_MAINTENANCE` 要求上述 entry tuple fresh-valid；该 mode 输入不闭合则返回 `BLOCKED` 与 recovery evidence。
- Result binding 按 mode 显式：`NORMAL` 是正式 CV verdict input，由 Brain 接纳/授权后交 MES operational transaction layer materialize，materialize 时 `result_ref` 由 transaction layer 从 replay tuple 派生（caller 提交的 resultRef 是 optional non-identity claimant，不消费为 durable identity，也不进入 payload digest——digest 定义不变，旧提交可 byte-stable 重放）；`MES_MAINTENANCE` 是结构化 Link evidence（binding = execution_mode + authority_refs + recovery candidate Plan ref + git_basis + maintenance_binding + actionToken），不写 MES、不指向 MES resultRef。各 mode 下 CV 都全程 read-only、独立反驳。

本模型无 Manifest/Evidence skeleton/Receipt/admission/Context gate；CV 输入不需要任何 digest helper 或
Runtime admission。缺任一输入、ref 无法解析或 scope 不闭合时返回 `BLOCKED`，不降级为猜测。

## vNext 验证规则（只读、独立、Slice-level）

被验证的 Slice basis 按 `execution_mode`：`NORMAL` 使用 accepted Thin Plan + candidate Git ref/diff + MES work identity；`MES_MAINTENANCE` 使用 recovery candidate Plan + canonical Technical Authority refs + live maintenance Git basis + frozen/forensic/audit binding（不读取、不声称 normal MES status/work identity/resultRef）。各 mode 都在独立反驳完成前不读 Worker Evidence，且全程 read-only。
- 不使用旧 cv_level 或遗留验证分级机制；runtime launch configuration belongs to Herdr Link `.agents/agent_config.json`; this Skill does not define it.
- `verification_type: initial`：独立初审必须 fresh CV，完整执行独立反驳。
- `verification_type: recheck`：默认用同一 CV continuation 做 bounded incremental 复查（只覆盖前次 failed
  criterion、concrete counterexample、repair diff，以及回执提供时的 `required_recheck_scope`）；仅 target/basis 重大变化、
  session/identity 丢失、CV 写 artifact 或 binding/Result 无法重读时返回 `REVIEW_RESET_REQUIRED` 并
  fresh full initial。
- 独立反驳完成前不读 Worker Evidence；先读 Slice Goal、Technical Authority/Acceptance（Architecture / Contracts / Acceptance；PRD 不作判定 basis——绑定验证命令内部对受版本控制文件含 PRD.md 的机械读取不属 basis，见 SKILL「变更边界」/ STATIC-27）、Plan、code/tests/diff/snapshot；CV 不消费 Brain-projected Slice semantics，自读 Plan 与 tech-spec。
- 对每个 PO 与高风险路径设计并执行 concrete refutation：PO coverage、test/seam/oracle validity、forbidden
  mocks、scope side effects、regression risk 与真实 call path。
- 反驳固定后才允许读取 Worker Evidence，对照独立观察检查 declared proof 是否真的支撑 Slice Goal。
- CV 是只读的，不修改任何项目文件，不派发 Worker，不直接 route Repair/Replan。

## 允许的结果

```yaml
execution_mode: NORMAL | MES_MAINTENANCE
actionToken: <current-dispatch-token>
verdict: PASS | FINDINGS | BLOCKED
stage_id: <stage-id>
slice_id: <slice-id>
verification_type: initial | recheck
planRef: <NORMAL=accepted Thin Plan; MES_MAINTENANCE=recovery candidate Thin Plan ref>
authorityRefs: [<canonical-tech-spec-ref>, ...]
maintenanceBinding:  # MES_MAINTENANCE only; omitted for NORMAL
  frozenSnapshotRef: <root-relative-frozen-MES-snapshot>
  frozenSnapshotSha256: <exact-source-sha256>
  frozenFactCount: <exact-source-fact-count>
  forensicRef: <root-relative-immutable-incident-ref>
  forensicSha256: <exact-incident-sha256>
  auditRef: <root-relative-read-only-audit-ref>
  auditSha256: <exact-audit-sha256>
gitBasis:
  head: <NORMAL/MES_MAINTENANCE=current live-Git-HEAD>
  candidateRef: <candidate Git ref>
  diffRef: <root-relative-diff-or-patch-ref>
resultRef: <NORMAL=首次合法提交省略（durable result_ref 由 Runtime materializer 从 replay tuple 派生，CV 不预测/不伪造）；回显时=可选的 non-identity claimant（canonical root-relative，不进入 payload digest、不参与 durable identity——digest 定义与 pre-patch 一致，旧提交可 byte-stable 幂等重放）；MES_MAINTENANCE=omitted>
summary: <non-empty-summary>
acceptance_refs_checked: [<每条绑定 PO 的 po_id>, <all-bound-acceptance-ref-ids>]   # 逐 PO 反驳的已核义务（PO 编号 + acceptance ref）
failed_acceptance_refs: []  # 必须是 acceptance_refs_checked 的子集（referential closure）；失败 PO 记 po_id，失败 acceptance 记 ref
invalid_tests: []
counterexamples: []
scope_violations: []
forbidden_substitutions: []
regression_failures: []
claimed_route_code: IMPLEMENTATION_DEFECT | PLAN_GAP | TECHNICAL_UNKNOWN | RUNTIME_BLOCKER | USER_DECISION_REQUIRED | EVIDENCE_GAP | null
# FINDINGS only（仅 verdict=FINDINGS 可携带；其它 verdict 禁带）：
failed_criterion: <required>
failure_signature: <optional>   # 可独立省略；提供时 non-empty、无控制字符
required_recheck_scope: [<bounded recheck refs>]   # 可独立省略；提供时 non-empty ref 列表
# 已移除的旧 recheck 字段（previous_failure_signature / repair_diff_basis）不属于现行闭集：
# 现行 shape / construct / validate 一律按闭集拒绝；它们只由接收侧对已接纳旧回执的冻结重放规则处理，
# 任何新回执都不得携带（携带即构造/校验失败，不得发送）。
# NON-SUCCESS only（required 当且仅当 verdict=FINDINGS/BLOCKED）：
subtype: <required>
reason: <required>
invalidation_scope: [<canonical-root-relative-refs>]   # required
resume_target: producer | planner | authority-owner | research | recovery | verifier-lane   # required
```

- `PASS`：无 concrete counterexample 且反驳完成；`NORMAL` 返回 Brain/MES transaction flow，`MES_MAINTENANCE` 返回 evidence-only freeze-and-boundary flow。各 mode 下只有 PASS 且 durable canonical candidate ref 已建立才允许进入对应 Integration；`MES_MAINTENANCE` 的 Integration 只形成 Git evidence，不形成 MES `INTEGRATED`。
- `FINDINGS`：必须带 failed criterion；failure signature 与 bounded recheck scope 可独立省略（提供时按上方值规则校验）；由 Brain 决定 owner/route
  （典型为 bounded Worker repair 后同一 CV recheck）。
- `BLOCKED`：无法验证或超出 CV 权限，带结构化 blocker 回 Brain。
- `REVIEW_RESET_REQUIRED`：只用于要求 fresh full initial 的 lifecycle 信号，不是可替代 `PASS` 的结果。

非成功结果必须包含 `claimed_route_code`、`subtype`、`reason`、`invalidation_scope` 与 `resume_target`；`claimed_route_code` 仅为 CV evidence。CV 不以 PRD 为判定 basis（机械读取区分见 SKILL「变更边界」/ STATIC-27），不判断 Product→Technical 权责，claimed_route_code 不包含 `AUTHORITY_GAP`（下游合法问题分类仅限 `IMPLEMENTATION_DEFECT`、`PLAN_GAP`、`TECHNICAL_UNKNOWN`、`RUNTIME_BLOCKER`、`USER_DECISION_REQUIRED`、`EVIDENCE_GAP`）。Finding 仅回 Brain；`NORMAL` 下如适用由 Brain 发起 `FINDING_DISPOSITION` semantic event，经 MES transaction layer materialize，`MES_MAINTENANCE` 下只保留结构化 evidence，不写 MES，不能直接 repair/replan。
Brain 只能把 `PASS` 且 durable canonical candidate ref 已建立的 candidate 交给对应 Integration；`FINDINGS`/`BLOCKED` 先由 Brain 重读 Authority/Plan/scope/code reality；`NORMAL` 按现有 MES disposition，`MES_MAINTENANCE` 保持 evidence-only，不得把 `claimed_route_code` 直接当作 route 或把 finding 改写成通过。

Result binding 按 `execution_mode` 显式：`NORMAL` 是正式 CV verdict input，由 Brain 接纳/授权后经 MES transaction layer materialize（绑定 MES work identity；`result_ref` 由 transaction layer 从 replay tuple 派生，首次合法提交省略、CV 不预测/不伪造，回显/foreign ref 均不进入 payload digest、不可改变 durable identity（durable result_ref 恒为 replay tuple 派生值，不同语义 payload 仍为 typed conflict））；`MES_MAINTENANCE` 是结构化 Link evidence（binding = execution_mode + authority_refs + recovery candidate Plan ref + git_basis + maintenance_binding + actionToken），不写 MES、不指向 MES resultRef；各 mode 下 reply 只出现一次、完整且关联当前 packet。
- 发送机械门（本节对象即 `payload`，字段以本节为唯一来源）：用 `node packages/runtime/dist/cli/proofloop.js envelope construct --json '{"kind":"cv_result","payload":{…}}' --wire` 生成线上报文；**仅当退出码为 0** 才把 stdout 的裸单行 JSON 原样发送，退出码非 0 时 stdout 是诊断 JSON——按字段改正后重跑，不得发送、不得手抄字段（`construct` 已含同源 validate）。
