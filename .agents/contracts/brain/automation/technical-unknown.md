## Use when

<!-- dup:tu-routing-L5 -->
- Brain receives `TECHNICAL_UNKNOWN` from Planning, Execute, Review, General, Researcher, or Prototype.
- A bounded technical question needs evidence the current owner cannot produce — a systematic local-code investigation, an external source, or a real run — before it can proceed.
<!-- /dup:tu-routing-L5 -->

## Ownership and routing

<!-- dup:tu-routing-L12 -->
```text
Current role / verifier / owner
↓ emits
TECHNICAL_UNKNOWN
↓
Brain
├── General（有界直接任务）
├── Researcher（已有 Hard Part 绑定的技术研究）
├── Prototype（需要真实运行的行为验证）
└── 其它当前 owner（bounded repair / Replan / Authority owner）
↓
structured evidence / result
↓
Brain validates binding and evidence, then routes
↓
original owner continues
```
<!-- /dup:tu-routing-L12 -->

<!-- dup:tu-origin-L30 -->
| Origin | Result owner | Required next action |
|---|---|---|
| Propose | `tech-spec` (or `prd` when the product decision changes) | Absorb verified constraints into the relevant canonical owner; continue the same unified Propose; emit only `PROPOSE_READY` when all four core owners are current and consistent and the conditional `tech-spec/frontend.md` backend handoff part required for frontend scope is delivered. |
| Planning | `planner` | Brain routes the structural premise to Researcher (evidence: local code, external sources, or both) or Prototype (behaviour that needs a real run), returns the conclusion, then Planner continues TRACE and revises the candidate Thin Plan. If the conclusion changes Architecture/Contracts/Acceptance, return `AUTHORITY_GAP` to the corresponding Propose owner before replanning. |
| Execute | Brain → `worker`, `planner`, or the relevant Authority owner according to the verified impact | Keep the current work blocked or replan only the bounded affected scope; do not create a fifth phase. |
| Review | Brain → bounded repair, Replan, Researcher/Prototype, or the relevant Authority owner according to the finding | Preserve the finding and integrated facts; do not let technical research directly produce a review verdict. |
<!-- /dup:tu-origin-L30 -->

<!-- dup:tu-general-origin -->
| Origin | Result owner | Required next action |
|---|---|---|
| General | `general`（`GENERAL_TECHNICAL_UNKNOWN` 的 owner 是 `general.md`） | Brain 先判断这份取证是否需要绑定 Hard Part：需要（存在对应 `HP-<digits>`）→ 只能派 Researcher 或 Prototype，不得派 general（它们带同样的证据纪律，且 Result 要带 `hard_part_id`）；不需要 → 按 `.agents/contracts/brain/shared/technical-unknown.md` §Evidence-need routing 的二选一、以及 `.agents/contracts/brain/shared/research.md` / `.agents/contracts/brain/shared/prototype.md` §Use when 的证据路径派 Researcher/Prototype 或按本行其余分支处理；属现有阶段职责 → 交回该阶段 owner；属 Technical Authority 缺失或矛盾 → 走 Authority owner 路由；属产品决定 → 由 Brain 判定是否需要用户决定。General 的 blocker 不带 `hard_part_id`，Brain 不因它自动创建 Hard Part（登记权属 Architecture Authority），也不把有界任务升级为研究任务 |
<!-- /dup:tu-general-origin -->

<!-- dup:tu-evidence-routing -->
## Evidence-need routing

技术未决 → 先读 `.agents/contracts/brain/shared/technical-unknown.md` §Evidence-need routing 的**二选一**（真实运行 → `prototype`；其余技术未决 → `researcher`），再按 `.agents/contracts/brain/shared/research.md` / `.agents/contracts/brain/shared/prototype.md` / `.agents/contracts/brain/shared/general.md` 各自的 `## Use when` 判定证据路径与派发前置；判据正文只在那些文件，本侧只引用、不复制。

- `planner`、`worker`、`code-verifier`、`stage-reviewer` 在自身职责范围内正常读取代码，不因每次代码调查都派 Researcher；只有需要独立技术调查（超出当前 action scope 的系统性取证、跨实现对照、需要独立证据链）时才升级。
<!-- /dup:tu-evidence-routing -->
<!-- dup:tu-evidence-routing-tail -->
- 交接方向由研究进展决定而不是固定升级：Researcher 发现必须运行才能确认 → `TECHNICAL_UNKNOWN / RESEARCH_REQUIRES_PROTOTYPE`；Prototype 缺少外部技术事实 → `TECHNICAL_UNKNOWN / RESEARCH_REQUIRED`。两条都合法，都由 Brain 派发，Agent 之间不互相直接派发。
- General 的 `TECHNICAL_UNKNOWN / GENERAL_TECHNICAL_UNKNOWN` pair 由 `.agents/contracts/brain/shared/general.md` §Return codes 持有。本节只把它列为合法 origin 与路由入口，不复制该 pair，也不并入本节的路由 envelope 闭集（后者描述 Researcher / Prototype producer 的 envelope）。
<!-- /dup:tu-evidence-routing-tail -->

### 产品范畴与技术范畴的分界

<!-- dup:tu-scope-L60 -->
先判问题属于产品范畴还是技术范畴，再按 `.agents/contracts/brain/shared/technical-unknown.md` §Evidence-need routing 的二选一与三份 shared `## Use when` 选 owner；两段 Role 的研究请求信封（`.agents/skills/prd/SKILL.md` 与 `.agents/skills/tech-spec/SKILL.md` 的「消息信封」节）只按本节取目标 owner，且都只经 Brain 派发。四处分界各自可判定：

- **产品事实、用户需求** → `.agents/contracts/brain/shared/general.md` §Use when 的产品行（`general`）；属于用户本人的产品取舍走既有 `USER_DECISION_REQUIRED`，不派研究角色。
- **复杂技术取证** → `researcher`（本地代码、外部来源，或两者合并）。
- **必须真实运行才能确认的行为** → `prototype`。
- **产品与技术同时存在缺口** → Brain 分别路由：产品那一半走第一处，技术那一半走后两处；同一疑问不由一个角色覆盖两侧，也不并成一次派发。

两侧信封的目标 owner 只取 shared `## Use when` 与 technical-unknown 二选一所声明的名称；任一侧出现该列之外的 owner，或两侧对同一类疑问给出互斥 owner，即为无效路由。

**不得为了让研究看起来"有归属"而强行创建 Hard Part。** 存在对应 Hard Part 的取证必须派 Researcher/Prototype 并绑定该行；没有对应 Hard Part 时用户指定的研究任务照常派 Researcher（不绑定），单点查找与有界机械修改仍走 general。不得临时登记 Hard Part，也不得把产品范畴问题重新包装成技术研究。
<!-- /dup:tu-scope-L60 -->

## Planning handover

Planning hands a **structural premise** — one whose falsity would move a Slice boundary, a dependency, an owner, or a verification strategy — to Brain as `TECHNICAL_UNKNOWN`, carrying four items: the premise, what it would change if false, which evidence class closes it, and the suggested route. Brain then picks Researcher (evidence: local code, external sources, or both) or Prototype (behaviour that needs a real run), returns the structured result, and Planner absorbs it before resuming TRACE. The premise lives outside the Thin Plan until it is closed. A dispatch that carries such a premise marks it `must escalate` so the Planner hands it back instead of planning around it — that mark is prose in the dispatch note, not a field of the `planner_dispatch` packet, whose closed field set stays owned by `.agents/contracts/brain/automation/planning.md` §2.1.


## Persistence rules

- Researcher and Prototype never write PRD, Tech Spec, MES, Git boundary, or another Agent's result.
- Brain is the only route/authorization owner; MES operational transaction layer is the only durable operational fact mutator（`.agents/contracts/brain/automation/runtime.md#/entities/mes-operational-transaction-boundary`）. A verified result is evidence for the current owner; it does not directly mutate `tech-spec/architecture.md`, `tech-spec/contracts.md`, `tech-spec/acceptance.md`, a Thin Plan, or MES.
- If the verified conclusion changes a canonical decision, the appropriate Propose owner updates that one canonical owner and invalidates real downstream work as required.
- No separate Hard Part phase, status, extra Gate, or fifth lifecycle is created; technical results are absorbed by the current owner.

The producer-specific Contract may require additional fields (`sources`, `rejected_assumptions`, or experiment evidence). Brain must validate the complete role envelope, binding, `actionToken`, and re-readable evidence before routing or accepting the result.
