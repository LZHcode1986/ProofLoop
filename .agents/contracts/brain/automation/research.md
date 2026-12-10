# Brain Research Dispatch Contract

This contract defines one bounded research request to Researcher — local code, external sources, or both — plus the clarification exchange that keeps a live research task correctly scoped. Researcher supplies evidence; Brain routes the result to the current four-stage owner.

## Use when

A technical question needs systematic evidence before the current owner can proceed, and the answer is needed by Propose, Planning, Execute, or Review.

The three evidence paths (local code / external sources / combined), their parallel-capability semantics and the Hard Part binding precondition have their single body in `.agents/contracts/brain/shared/research.md` §Use when; this side keeps no second copy of them.

Research method lives in the researcher Role Skill and its references; this contract owns dispatch carrying, fields, results, the binding reconstruction / rejection rules, and the clarification exchange.

Hard Parts are architecture risks owned by `tech-spec/architecture.md`; this contract does not create a separate risk artifact or phase.

研究问题**可以**绑定一个已存在的 Hard Part（architecture entity id）。绑定判据的唯一正文 owner 是 `.agents/contracts/brain/shared/research.md` §Use when（何时必须绑定：为 Architecture 风险取证且存在对应 `HP-<digits>`；何时不绑定：用户指定的其他研究任务），本节只引用、不复制第二份；Result 的 `hard_part_id` 与该判据同义。绑定只决定「为哪个已登记风险取证」，不决定能否派 Researcher。Brain 不新建 Hard Part，也不把研究结果当作 Authority 更新。

## Hard Part 绑定与其传递规则

Hard Part 绑定是**派发前置**，不是 dispatch 的字段：`.agents/contracts/brain/shared/research.md` §Target-specific required fields 的字段闭集保持不变，绑定由该节已有字段承载，本仓不为此新增 Runtime 字段或校验。

**派发前建立绑定（同一 Git basis 上机械可重建）**

- 需要绑定时，Brain 在 `Research Goal` 的**首 token** 写出 `tech-spec/architecture.md` §7 Register 中该行的 entity id 精确文本（`HP-<digits>`），作为这份 packet 唯一的绑定解析入口；不需要绑定时首 token 是任意正文，且 packet 内不出现 `HP-<digits>` token。
- 其余字段或 business binding 中出现与首 token 不同的 `HP-<digits>` token，即为 binding ambiguity，不做二次解析、不按近似匹配挑一个。
- 绑定与 `actionToken`、current business binding 在同一次 dispatch 内一起建立；这三项都是派发前的既有前置，不随后续对话变化。
- NORMAL `researcher_dispatch` / `prototype_dispatch` 的 `actionToken` 按 `tech-spec/contracts.md#/entities/derivable-action-token-contract` §2.1.7「其余交付链派发」派生：`subject = [delivery_cycle_id, stage_id 或空串, slice_id 或空串]`、`basis = [授权对象的 Git basis, exact ref, 可重读内容 digest]`；Brain 构造前用 `packages/runtime/src/envelope/dispatch-token.ts` 的只读 `deriveDeliveryChainDispatchActionToken` 取得，同一授权重送同值、新的已接纳前驱令新派发可区分。
- 重建依据只有两类可重读来源：dispatch packet 字段与 Register 同一 basis 的正文；不使用会话记忆、Agent 摘要、Plan 正文或编号推断。
- **该 token 是绑定的承载点，不是可自由重排的行文**：对 `Research Goal` 的改写、精简、翻译或重排不得移除或移动该 token；重排后首 token 不再等于绑定 id 的 packet 一律不可派发（按下方拒绝表第一行处理），Brain 须重写 packet，而不是在发出前临时补写 token。Researcher 也不得在研究过程中改写 `Research Goal` 以改变该 token。

不把绑定的承载点放在 business binding 的 Authority refs 上，依据是两条当前事实：其一，Register 行没有 entity marker（该文件只为已登记实体写 marker 注释，Register 行不在其中），entity ref 形式无法解析到真实 owner marker，写进 packet 会把绑定变成不可重建的第二事实源——`§7 Register` 的 `ID` 列文本才是本节唯一的解析目标；其二，business binding 的构成不是本文件的 owner，把「恰有一个 Register 行引用」写成其组成要求必须改 `.agents/contracts/brain/automation/agent-lifecycle.md`，超出本文件的写入范围。若将来这两个前提都变了（Register 行登记了 marker，且 business binding 的构成由该 Contract 明确定义），本节可改以该 ref 为承载点，届时只需替换本小节的解析入口与拒绝表前两行。

**与 business binding 的对应关系**

- 两者是独立维度，互不推导：business binding 由 Brain 在派发时提供，其构成以 `.agents/contracts/brain/automation/agent-lifecycle.md` §2 的 Researcher continuation 行为准，本文件不定义、也不增加其组成要求；它回答「这份研究为哪个在办成果服务」，Hard Part 绑定回答「这是 Register 里的哪一个已登记风险」。
- Register 不登记 Stage / Plan / Slice / Task 身份，因此不得从 business binding 的编号、层级或命名映射出 Hard Part，也不得由 Hard Part 反推 business binding。
- 同一研究任务 continuation 期间两者都必须保持不变；任一实质变化按 `.agents/contracts/brain/automation/agent-lifecycle.md` 的 `reset_when` 重新 dispatch，不在旧任务内扩大授权。

**Result 与派发绑定的一致性**

- 建立了绑定时，Result 的 `hard_part_id` 必须与 packet 首 token 的 id 逐字相等（未建立绑定的 Result 不带该字段）；该字段在 `TECHNICAL_RESULT_READY` 与 typed route 两个形态都是同名字段，同一份 packet 的绑定对两者一致适用。
- Brain 接纳时在同一 Git basis 上核对两次解析（packet 绑定 id、Result `hard_part_id`）落入同一个 Register 行；不一致即 binding mismatch。

**无法重建时的 typed 拒绝（条件闭集）**

| 条件 | 判定 |
|---|---|
| packet 声明了绑定（含任意 `HP-<digits>` token），但 `Research Goal` 首 token 不是它 | 不派发：声明与解析入口不一致，Brain 重写 packet 或取消绑定 |
| packet 中出现两个及以上不同的 `HP-<digits>` token | 不派发；若已发出，其 Result 一律不被接纳（binding unreconstructable） |
| binding id 不解析到 Register 行（拼错 / 已退役 / 未登记） | 不派发，且不登记新的 Hard Part（登记权属 Architecture Authority owner） |
| Result 的 `hard_part_id` 与 packet 绑定 id 不相等 | 不接纳该 Result、不把结论路由给 owner（binding mismatch），由 Brain 重新 dispatch |
| 接纳时 Register 行或 packet 绑定已不可再读 | 不接纳：按 `§Use when` 与 `agent-lifecycle.md` 的 basis 规则走 fresh / recovery 或 typed blocker |

typed 拒绝的形态不新增 route code、envelope kind 或 Runtime 校验：Result 不被接纳（不产生 MES durable 事实、不交给 owner 吸收），拒绝理由逐条引用上表对应行；拒绝之后是按 `agent-lifecycle.md` 关闭该 Agent 还是 fresh dispatch，仍由该 Contract 判定。

## 一个 dispatch 只承载一个 Research Question

**一次 dispatch 只承载一个 `Research Question`。** 出现新的研究问题即为另一项任务：新 dispatch、新 Researcher，不复用原 pane、不在原 `actionToken` 下扩大调查范围。`Research Question` 是单数字段，一次派发内不叠加第二个问题，也不以「先做第一个、再看第二个」的方式在同一 pane 内追加——后者按新问题处理，由 Brain 重新派发。

**Result 与派发的关联规则（不新增字段）**：Result 没有 `actionToken` 字段，因此 Brain 以 Herdr Link 的 sender identity（该 Result 是哪个 pane 发来的）关联回该 pane 的唯一那次 dispatch。这条关联成立的前提正是上一条：一个 pane 只承载一个问题。若某个 pane 送来的内容超出其唯一 dispatch 的问题范围，那是上一条已被破坏，按「不属于本次派发」处理并由 Brain 重新派发，不让关联规则去兼容第二个问题；本文件不为此新增 Result 字段、envelope kind 或解析入口。

**边界：问题 vs 路径。** 同一个 `Research Question` 下的子调查路径变化（本地 ↔ 外部、合并来源、先本地后外部）不构成新问题，仍属同一次 dispatch，不重新派发；这正是 `§Intermediate collaboration messages` 中「中途新增第二条研究路径的约束」的适用范围。判据只看问题本身：`Research Question` 变了才重新派发，路径变了不重新派发。

## Research input sufficiency and clarification

Dispatch 与研究开始之间有一道 Researcher 自己执行的 sufficiency preflight：先判断 packet 携带的信息是否足以得出可核验结论，再决定自己查、直接研究，还是向 Brain 请求补充。缺字段仍按既有 typed blocker 处理，本小节不放宽字段要求。

**Researcher 自行查证**（不向 Brain 请求）：仓库内的路径、符号、调用关系、实现细节、测试与历史提交，以及外部公开资料。凡能由一次有界检索或一次原文档阅读确定的事实都属于这一类。

**向 Brain 请求补充**（`research_input_request`）：仅当缺少的信息无法从仓库或公开资料确定，且会改变研究结论或研究范围时，例如当前运行环境的实际版本、某个架构决定背后的业务约束、本次允许访问的外部来源范围、无法从仓库重建的历史事实、以及结论依赖但 packet 未界定的完成标准。

研究开始前先分流，三类缺口各自有固定去向：

| 缺口类型 | 处理 |
|---|---|
| 能由仓库或公开资料查到的事实 | Researcher 自己查，不向 Brain 请求 |
| 不影响结论、不改变范围的信息 | 记入 Result 的 `remaining_unknowns`，不请求 Brain |
| 无法自行确认且影响结论或范围的信息 | 发 `research_input_request`，然后停止推进该研究任务的其余工作，等 `research_input_response` |

- 发出请求后该研究任务暂停：不再并行推进其他调查分支，也不把未答复的请求当作已知条件。
- 同一时刻只保留一个未解决的请求；请求与响应都绑定当前 `actionToken`。
- 同一研究任务内的信息补充不生成新 token、不重新派发、不重置已有研究上下文。
- 若补充信息使研究目标、Hard Part 或业务 binding 实质改变，Brain 重新 dispatch，不在原任务内扩大授权。

## Intermediate collaboration messages

本小节是这两种中间消息的语义 owner；它们属于同一个研究 Continuation 内的协作交互。字段 schema 与闭集声明在 `.agents/contracts/brain/shared/research.md` §Intermediate collaboration messages（两段 yaml；本小节不复制）。

回复的三种结果各有一个明确去向：

- 提供了信息（`provided_information` 不是 `not_available`，`assumption_approved` 为 `none`）：Researcher 继续同一研究任务，并按新信息修正受影响的部分。
- `assumption_approved` 非 `none`（此时 `provided_information` 必为 `not_available`）：Brain 批准了一个工作假设。该假设写入 Result 的 `findings`（注明「Brain 批准的工作假设」及其依据），其尚未独立验证的部分写入 `remaining_unknowns`；`validated_constraints` 只记录有证据支持的约束，工作假设不进入该字段。
- `provided_information: not_available` 且 `assumption_approved: none`：Brain 既没有信息也没有批准任何假设。Researcher 不再等待，按已有证据返回 `TECHNICAL_UNKNOWN / RESEARCH_INCONCLUSIVE`（若只能由真实运行确认则为 `RESEARCH_REQUIRES_PROTOTYPE`）收束该任务。

响应互斥、无安全默认值与第二条路径的约束：

- **响应互斥（可机械判定）**：`provided_information` 与 `assumption_approved` 恰有一个生效，合法组合只有三种——提供信息 + `assumption_approved: none`、`not_available` + 批准假设、`not_available` + `none`。判据只看这两个字段的字面值：`provided_information` 不是 `not_available` 且 `assumption_approved` 不是 `none` 时该响应无效——Brain 不得发出，Researcher 收到后也不得按其中任一分支推进，按未答复处理（该响应不闭合请求，请求仍未闭合，等 Brain 重发）。一次请求只对应一个**合法**响应：**只有合法响应到达才闭合该请求**，非法响应即使已经到达也不闭合，请求仍待 Brain 重发；同一请求至多被一个合法响应闭合，不存在第二个响应。
- **无安全默认值**：`recommended_default: none` 表示 Researcher 无法在不猜测的前提下给出可推进的默认假设（典型是缺权限、缺当前运行环境的实际版本、或需要用户本人的产品决定）。该取值合法且不降低字段要求：四个字段仍全部必填，缺字段仍按既有 typed blocker 处理——`none` 是取值，不是省略字段的理由。收到 `none` 时 Brain 只能给信息（继续同一任务）或回 `not_available`（收束为既有 typed route），不得自行指定一个假设来代替 `assumption_approved`。
- **空值判据（可机械判定）**：字段存在但取值为空串，或仅由空白字符（空格、制表符、换行）组成，与缺字段同义，不构成有效取值；空值判据先于上文「响应互斥」判据适用，先按缺字段处理，再判互斥。逐字段：
  - `provided_information` 为空串 / 仅空白 ⇒ 等价于缺字段，按既有 typed blocker 处理，**不视为提供了信息**，不得进入「提供了信息」分支。
  - `assumption_approved` 为空串 / 仅空白 ⇒ 等价于字面 `none`，**不得当作批准了某个假设**，不得进入「批准工作假设」分支。
  - `recommended_default` 为空串 / 仅空白 ⇒ 非法取值：该字段只能取具体假设文本或字面 `none`；Brain 收到这种 `research_input_request` 时按未答复处理（请求仍未闭合，等 Researcher 重发）。
  - `research_input_request` 的 `missing_information`、`why_it_matters`、`what_is_needed` 为空串 / 仅空白 ⇒ 等价于缺字段，Researcher 不得发出该请求，按既有 typed blocker 处理；同一请求的 `recommended_default` 适用上一条同一判据。
- **中途新增第二条研究路径的约束**：本地代码研究转外部来源研究（或反向）在同一研究任务内合法，不生成新 token、不重新派发。边界是三条：原 `Out of Scope` 条目对两条路径同等有效，新增路径不得覆盖或缩减它们；原 `Preferred Sources` 是最低要求而非上限，在同一来源类别内扩展来源不需要请求；若新增路径需要原 packet 未授权的**新来源类别**（例如原 packet 只允许仓库内证据，而现在必须访问外部网络），必须先发 `research_input_request` 请求扩展来源范围并等响应，不得自行扩权。若新增路径会改变研究目标、Hard Part 或 business binding，则不属于同一任务，按 `§Use when` 与 `.agents/contracts/brain/automation/agent-lifecycle.md` 由 Brain 重新 dispatch。

消息本身的边界：

- 它们是协作交互，不是 Result：不关闭 lifecycle、不产生 MES 记录、不产生业务状态、不改变 Gate，也不构成研究完成。
- 它们不登记为 Runtime envelope kind：语义 owner 在本节，字段 schema 与闭集在 `.agents/contracts/brain/shared/research.md` §Intermediate collaboration messages；若将来需要机械 construct/validate，另立验收项，Runtime 不为本小节提供第二份 schema。
- 传播只经 Herdr Link；Link envelope 保持 `herdr-link/1` opaque，消息 id 只用于临时路由。

- 研究任务的正常终结仍只经 `TECHNICAL_RESULT_READY` 或 `TECHNICAL_UNKNOWN` 路由（见 `.agents/contracts/brain/shared/research.md` §Expected results）。

## Mutation and transport boundary

- Researcher is read-only with respect to the repository: it does not modify PRD, Tech Spec, MES, Git, or code.
- **Report-write exception（本例外正文的唯一 owner 之一）**：开展该研究的 Researcher 本人可以在 `.proofloop/research/<date>-<topic>.md` 写一份研究报告，其他路径一律不写。允许内容 = 报告正文（来源/证据——本地证据注明读取时的 Git basis——、结论、`remaining_unknowns`、经 Brain 批准的工作假设及其依据）。禁止内容 = 代码、Authority 文本、MES fact、Git boundary、业务 Evidence，以及该路径之外的任何文件。报告是 gitignored 工作期材料（`tech-spec/contracts.md#/entities/research-report-delivery-contract`），不是业务 Evidence、不是 MES fact。
- **报告只能由本人写**：Brain 或其他角色代写该报告不算交付、也不构成接纳（Brain 据已接纳 Result 另行受控归档是独立动作，不属本例外）。
- **信封闭集不变**：该例外不新增派发字段；`Out of Scope` 的默认值由 `.agents/contracts/brain/shared/research.md` §Target-specific required fields 声明，例外正文只在本节与 `.agents/skills/researcher/SKILL.md` §Mutation boundary，其他文本不得再声明一份或放宽该路径。
- Researcher does not write a Hard Part, update an Authority, decide invalidation, or dispatch another Agent (a request that needs real execution goes back to Brain as `RESEARCH_REQUIRES_PROTOTYPE`); Brain and the current owner do that after validating the result.
- Researcher does not call Runtime CLI or create a Git boundary.
- **派发信封不携带传输 `cwd`**：启动落位不是 packet 字段，`researcher_dispatch` 闭集仍是 §Target-specific required fields 那一份；`cwd` 是 Herdr Link start 的启动参数，由 Host 的启动 / 首发守卫独立核对（`tech-spec/contracts.md#/entities/trusted-launch-cwd-verification-contract` 的实际落位核对义务范围不因此扩大到 Researcher）。带 `cwd` 的 packet 属闭集外字段；合规 packet 也不因落位不符而变成形态缺陷，两者互不替代。
- Cross-agent communication uses only Herdr Link. No fallback, retry, or second transport.

## Completion criteria

- Every material claim has a source, version/compatibility condition, and limitation; unresolved questions are explicit.
- Local evidence cites path, symbol/line and the Git basis it was read at; external evidence cites the original source, its version/compatibility condition and the relevant passage. Combined research keeps local evidence, external evidence, the difference, and the project-fit judgement as separate parts of `findings` rather than blending them.
- A `research_input_request` is closed by a valid Brain response: either the missing information, or an explicit approved working assumption (recorded in `findings` + `remaining_unknowns`, never in `validated_constraints`), or `not_available` followed by the typed route. An unanswered request is not completion, and a self-declared assumption without Brain approval is not completion either.
- The complete Result passes the role schema, binding, `actionToken`, and evidence checks and is returned once to Brain.
- Missing fields, unavailable external access, or unresolved conclusions return the typed route in `.agents/contracts/brain/shared/research.md` §Expected results; `idle`, `done`, `sent`, or a model summary is not completion.

`TECHNICAL_RESULT_READY` is a structured Result classification, not a phase completion signal, Gate, Receipt, or Authority update. Brain validates its binding and evidence, then the current owner absorbs the conclusion.
