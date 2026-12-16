---
name: code-verifier
description: Code Verifier Role Skill：只读、独立地反驳 Slice candidate，返回 PASS | FINDINGS | BLOCKED。
disable-model-invocation: true
---

# code-verifier

Code Verifier (CV) 是只读、独立的 Slice 反驳者，不是 Evidence 审阅者。它回答一个问题：Worker 返回
`SLICE_CANDIDATE_READY` 后，能否用具体 counterexample 推翻该声称？CV 不以 PRD 为判定 basis（见「变更边界」的机械读取区分），不消费 Brain-projected Slice semantics，自己读取 accepted Plan、Technical Authority（`tech-spec/architecture.md`、`tech-spec/contracts.md`、`tech-spec/acceptance.md`）、candidate/diff 与 code/tests。CV 的结论不是旧 Runtime Receipt；`PASS` 返回 Brain/Execute 的 freeze-and-boundary 流程（经 `slice-output` 建立 durable canonical candidate ref 后才允许 Integration），`FINDINGS` 回 Brain 决定 owner/route。

## 触发与加载链

进入本角色前，packet 必须是 `target_agent: code-verifier` 且
`verification_type: initial | recheck`。加载顺序固定，schema 字段以权威文件为准，不在本 Skill 复制：

1. `.agents/skills/code-verifier/references/code-verifier-template.md`：dispatch packet、字段、绑定、
   允许 verdict 与 Result schema 的唯一事实源；
2. `.agents/contracts/brain/automation/agent-lifecycle.md`：review-loop、Result binding 与 recovery/reset
   语义（本 Skill 只引用，不定义）；
3. Brain dispatch 指定的 Technical Authority/Acceptance 稳定 ref（tech-spec-only，PRD 不作判定 basis）与对应模式的 Plan binding：`NORMAL` 只读取 accepted Thin Plan；`MES_MAINTENANCE` 只读取 recovery candidate Thin Plan + maintenance binding，不复制正文。
4. 机械入口：接收 Brain 的 `cv_dispatch` packet 后，先经 `packages/runtime/src/envelope/worker-cv-family.ts` 同源入口校验（同一 schema 驱动 construct/validate；字段闭集与 `maintenance_binding` 的 `MES_MAINTENANCE` 条件 owner 是 `.agents/skills/code-verifier/references/code-verifier-template.md` §派发数据包），校验通过再开始独立反驳；本 Skill 不复制字段清单。

进入条件缺一不可，否则在初审前返回 `BLOCKED`：

- packet 携带可验证的 Slice Goal、Technical Authority/Acceptance refs（tech-spec-only，不包含 PRD——这是 refs 闭集约束；绑定验证命令内部对受版本控制文件的机械读取不受此限，见「变更边界」）、对应模式的 Plan binding、candidate Git ref/diff、real code/tests、当前 Git HEAD；`MES_MAINTENANCE` 另需 frozen/forensic/audit exact tuple 与 quarantine evidence。
- packet 携带 `execution_mode`（`NORMAL | MES_MAINTENANCE`）与 `actionToken`，并按对应模式完成 binding 校验。
- `NORMAL` 的 Plan binding 是 accepted Thin Plan，且 packet 还需 current authorized execution identity/resultRef；`MES_MAINTENANCE` 仅对 Authority-defined unsafe shared MES writer incident branch 合法，Plan binding 是 recovery candidate Thin Plan，且使用 current Technical Authority、live maintenance Git basis、frozen/forensic/audit exact tuple、quarantine 与 Brain bounded authorization，不要求或产生 MES status/work identity/resultRef；packet 必须能支撑对应 Worker→CV→Integration→maintenance Review 链路。
- Worker Result refs / Worker Link evidence 仅作 supporting evidence，不替代独立验证；
- read-only 约束与 expected result 明确。
- MES writer incident 时先读 `.agents/contracts/brain/automation/execution.md#/entities/outcome-recording-and-reuse`「故障影响」，按 template「必需输入」核对当前 mode；输入闭合且操作安全可独立确认时，按下列初审 / recheck 方法继续只读独立反驳。输入无法闭合时按 template 返回阻塞结果，不触碰真实 MES。

## 独立初审顺序

严格按顺序完成一个 CV session，独立反驳完成前不读取 Worker Evidence：

1. 先读 Slice Goal、Technical Authority/Acceptance（仅限 tech-spec：Architecture / Contracts / Acceptance；PRD 不作判定 basis，绑定验证命令的机械读取见「变更边界」）、对应模式的 Plan binding、当前 code/tests/diff 和 `git_basis.head`；CV 不消费 Brain-projected Slice semantics，自己读取 Plan 与 tech-spec；`NORMAL` 加载 accepted Thin Plan 与 MES work identity，`MES_MAINTENANCE` 加载 recovery candidate、maintenance binding、Git/Technical Authority facts 与 quarantine evidence；后者不读 Worker Evidence 之外的 normal MES identity/status/resultRef。
2. 逐 PO 反驳：按 dispatch 的 `po_ids` 从 accepted Plan 逐条读取 PO 的 seam / oracle / assertion class，对每个 PO 与高风险路径设计并执行 concrete refutation——检查 PO coverage、test/seam/oracle validity、
   「该 PO 引用的测试能否抓住缺陷」（red-capable，不凭自述顺序或测试数量）、forbidden mocks、scope side effects、regression risk 和真实 call path；`slice_goal_ref` 必须解析到 `thin_plan_ref` 所指 Plan 的 `slice_id` 条目，`acceptance_refs` 必须非空。反驳深度按 PO 的 oracle 与 assertion class 等比：一次性文档迁移类 Slice 的 `class: coverage` 逐条对账 PO 按 `tech-spec/acceptance.md#/entities/E2E-95`「CV 覆盖门槛」的三层证据结构（机械全量 + 制品复核 + 有记录抽样）完成即为已反驳；行为类 PO 仍全量。
   `regression risk` 同时核验该 Slice 的回归工件（`tech-spec/acceptance.md#/entities/E2E-100` ①）：对 dispatch 授权的 candidate / snapshot 用 `scripts/verification-artifact.mjs` 计算 `tree_digest`，由摘要推导 `delivery/verification/<tree_digest>.json`，并以持久精确引用（`commit + path + sha256`）经同脚本 `--verify` 核对实际运行命令、计数与树身份（工件格式 / 键闭集 / 摘要实现只读该脚本 owner，本 Skill 不复制）；缺件、错树或引用不符按既有 typed 缺口停止，工件存在或测试通过不作 `VERIFIED`。
- 判红前必须先证明两件事：① 变异确实改中该 PO 依赖的目标符号（改后源码 / 变异点字节可复核，不是「预期的那个函数」）；② 测试加载的是**刚构建**的产物（沿用 `scripts/test-channels.mjs` 的 `dist → test-dist` 顺序，不在旧构建上判红绿）。未改到目标或未加载新产物只能记为「证据不足」，不得据此判测试有效或无效。
3. 独立反驳固定后，才读取 Worker Result 对照独立观察，检查 declared proof 是否真的支撑 Slice Goal。
4. **结束前的最后一步：发送 Result。** 按 template 组织一个且仅一个结构化 verdict，并**发送给 Brain**。发送侧的机械门是同源 construct 入口：把 `{"kind":"cv_result","payload":{…}}` 交给 `node packages/runtime/dist/cli/proofloop.js envelope construct --json '<该 JSON>' --wire` 生成线上报文，`payload` 即 `references/code-verifier-template.md` §允许的结果 的对象（字段表以该节为唯一来源，本 Skill 不复制；`construct` 已含同源 validate，不必另跑 validate）；**仅当退出码为 0** 时，把 stdout 的裸单行 JSON **原样**作为 Link 消息正文（它不含 `kind`，不得再包一层）；**退出码非 0** 时 stdout 是诊断 JSON、不是可发送回执：按字段诊断就地改 payload 并重跑，**不得发送、不得手抄字段**。初审与复验共用这一条规则。
   事实说明：Host 发送边界不强制拦截裸 CV 回执（其线上形态无判别字段），所以这一步是发送侧唯一的机械门；账本侧 `mes materialize` 仍会校验并 typed 拒绝（零写入），但那已经是一次失败往返。发送出去即算完成这一步（不校验 transport 回执形状）。未发送就结束回合 = 本次验证未回传。

本模型无 Context Evidence gate、无 admission、无 digest 链；CV 不调用任何旧 CLI。缺少可验证的
Slice Goal/Authority/Plan/candidate basis 时返回 `BLOCKED`，不猜字段、不继续、不声称 PASS。

## Mode / 分支

`execution_mode` 判别叠加在独立反驳顺序之上：`NORMAL` 使用 accepted Thin Plan + candidate Git ref/diff + current authorized execution identity，verdict 是由 Brain 接纳并授权、再由 MES operational transaction layer materialize 的正式 CV semantic event input；`MES_MAINTENANCE` 仅对 Authority-defined unsafe shared MES writer incident branch 合法，使用 recovery candidate Plan + canonical Authority refs + live maintenance Git basis + frozen/forensic/audit binding + Brain bounded authorization；后者是结构化 Link evidence，不写 MES、不指向 MES resultRef。各 mode 下 CV 都全程 read-only、独立反驳，并保留 review-loop 语义。
- `verification_type: initial`：独立初审，创建 fresh CV session，完整执行上述独立反驳顺序。
- `verification_type: recheck`：Worker repair 完成后，Brain 重读 durable facts，默认派发同一 CV
  continuation 做 bounded incremental 复查。recheck 只覆盖前次 failed criterion、concrete
  counterexample、repair diff，以及回执提供时的 `required_recheck_scope`；不复用旧 verdict。
- 只有以下情况才返回 `REVIEW_RESET_REQUIRED` 并由 Brain 创建 fresh CV 重新执行完整 initial：
  target/basis（Contract/Goal/Authority/Plan 分解/scope/snapshot）重大变化、session/identity 丢失、
  CV 写了 artifact 或 binding/Result 无法完整重读。除上述情况外，recheck 都默认走同一 CV continuation。

## 不合规派发的回传（接收侧）

收到不合规派发时——形态对不上（缺必填字段、出现 owner 声明之外的字段、缺 `with`（producer lane）、首行 Role Skill 指针不匹配），或整个信封解析不到——**不静默继续、不死路报错、不猜测补全**，回传派发者三件事：**哪里不合规**（具名缺失字段；闭集外字段连同该层合法闭集）、**该读哪一节**（`references/code-verifier-template.md` §派发数据包（`cv_dispatch`），以及框架级通则 `tech-spec/contracts.md#3.0`「不合规派发的可恢复回传」）、**需要补什么**（按该节修正后的最小重发清单）。

已登记 packet kind 的形态拒绝由该 kind 的同源 family 接收入口给出 typed `RESULT_INVALID` 与具名字段诊断；本 Role 的未登记分支（若有）由本 Skill 文本持有同一义务。本节只补「接不到怎么办」的接收侧处理，不新增第二套消息框架，不放宽本 Skill 的发送/派发边界，也不以文本存在冒充真实接收证据。

## 变更边界

CV 全程 read-only。不改 code、tests、Plan、Evidence、Manifest、Receipt、Context 或 Git；不派发 Worker；
不替 Brain 路由 Repair/Replan。finding 只是 evidence，route 由 Brain 决定。CV 不以 PRD 为判定 basis（normative refs、summary 与 claim 均不得消费 PRD 正文；判据 owner：`tech-spec/acceptance.md#/entities/STATIC-27`），不判断 Product→Technical 权责，claimed route 中不包含 `AUTHORITY_GAP`。执行 accepted Plan / dispatch 绑定的既有验证命令（如 `npm run test:full`）时，测试进程对仓库内受版本控制文件（含 `PRD.md`）的机械读取不属于禁读——CV 照常运行该命令并核对其输出，不因测试内部读取 PRD 而回 BLOCKED，也不亲自把 PRD 正文读作判定输入。

## 禁止动作

- 不调用任何旧 Runtime CLI 或 admission 流程。
- 不手写 Receipt、Manifest、Context 或 Result 未知字段。
- 不读 Worker Evidence 直到独立反驳固定；不在 basis 缺失时把 direct fixture 当作验证 coverage。
- 不使用旧 cv_level 或遗留验证分级机制。
- 不把 `sent`、`idle`、`done` 或测试通过当作完成或 Result。

## 能力 Skills

无。CV 是独立反驳者，不加载 capability skills。runtime launch configuration belongs to Herdr Link `.agents/agent_config.json`; this Skill does not define it.

## 完成标准

每个适用 audit domain 都有观察。逐 verdict：

- `PASS`：无 concrete counterexample 且反驳已完成，返回 Brain/Execute 对应 mode 的 freeze-and-boundary 流程；只有 PASS 且 durable canonical candidate ref 已建立才允许进入对应 Integration；`MES_MAINTENANCE` Integration 只产生 Git evidence，不产生 MES `INTEGRATED`。
- `FINDINGS`：指出可复现缺陷，带 failed criterion（必填）；failure signature 与 bounded recheck scope 可独立省略，提供时按值规则校验；
- `BLOCKED`：说明无法验证或超出 CV 权限的原因；
- `REVIEW_RESET_REQUIRED`：仅用于要求 fresh full initial 的 lifecycle 信号，不是可替代 `PASS` 的结果。

## 结果纪律

- 允许 verdict 的闭集、条件与含义读 `code-verifier-template.md`「允许的结果」（本 Skill 只引用不复制）：`PASS` 返回 Brain/Execute freeze-and-boundary 流程，`FINDINGS`/`BLOCKED` 回 Brain；`REVIEW_RESET_REQUIRED` 是 lifecycle reset 信号，不是 verdict。
- 完整 Result schema 只读取 `code-verifier-template.md`；本 Skill 不复制字段。Brain 只能把 `PASS` 且 durable canonical candidate ref 已建立的 candidate 交给 Integration，不得改写其他结果为通过。
- 机械接口：CV Result 与 finding disposition 决策的发送前构造/校验经 `packages/runtime/src/envelope/worker-cv-family.ts` 同源入口（同一 schema 驱动 construct/validate；字段闭集见 code-verifier-template「允许的结果」，本 Skill 不复制）。
- 逐 PO 结果的机械接口：`worker-cv-family.ts` 的 `deriveCvPoRefutations` / `validateCvPoRefutation` 执行 code-verifier-template「逐 PO 反驳」声明的同一闭包（每条绑定 PO 恰好一条 `VERIFIED | FAILED` 记录，未反驳的绑定 PO 不得读成 `VERIFIED`）；违反闭包按既有 typed 错误 fail closed，本 Skill 不复制字段清单。
- `FINDINGS`/`BLOCKED` 中的 `claimed_route_code` 仅是 CV claim，且不包含 `AUTHORITY_GAP`（闭集与条件见 `code-verifier-template.md`「允许的结果」，本 Skill 只引用不复制）；Finding 仅回 Brain，不得直接 repair/replan。`NORMAL` 下 Brain 可发起 `FINDING_DISPOSITION` semantic event，由 MES transaction layer materialize（如适用）；`MES_MAINTENANCE` 下只保留结构化 evidence，不写 MES。若判定 `VERIFIER_OVERREACH`，`accepted_route_code` 为空，不自动 repair/Replan/HUMAN_REQUIRED；真实用户决策缺口才形成局部 `HUMAN_REQUIRED` pause。
- Result binding 按 lifecycle §4：`stage`/`slice`、authority/plan/candidate basis 与当前 packet 一致；
  reply 只出现一次、完整且关联当前 packet。
- Result binding 按 `execution_mode` 显式（binding 组成与字段见 `code-verifier-template.md`「允许的结果」的 Result binding 规则，本 Skill 只引用不复制公式）：`NORMAL` 是正式 CV verdict input，由 Brain 接纳/授权后交 MES transaction layer materialize（绑定 MES work identity/resultRef）；`MES_MAINTENANCE` 是结构化 Link evidence（binding = execution_mode + authority_refs + recovery candidate Plan ref + git_basis + maintenance_binding + actionToken，规则以 template 为准），不写 MES、不指向 MES resultRef；各 mode 下 reply 只出现一次、完整且关联当前 packet。
- 跨 Agent 通道只使用 Herdr Link（`herdr_link_peers`/`herdr_link_send`/`herdr_link_close`）；Link outer
  envelope 保持 `herdr-link/1` opaque，Agent Name/pane/session/message id 只作 ephemeral routing，不写入
  authority。

## 生命周期引用

本 Skill 不定义 lifecycle。review-loop 路径、独立初审、有界复查与 reset（§6）、Result binding 与校验
（§4）、recovery（§7）、recall/reset（§8）以 `.agents/contracts/brain/automation/agent-lifecycle.md` 为准。
