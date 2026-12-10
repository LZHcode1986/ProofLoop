# PRD review rubric

Score out of 100. Do not reward technical detail if product intent is unclear.

| Dimension | Points | What to check |
|---|---:|---|
| Users and scenarios | 10 | Target users, roles, and usage scenarios are clear. |
| Problem and goals | 10 | Problem is concrete; goals are not vague slogans. |
| User flow | 10 | Primary flow, branches, and failure cases are understandable. |
| Functional requirements | 15 | Core features are numbered, described, and tied to user value. |
| Acceptance criteria | 15 | Key features have user-observable completion conditions. |
| Scope boundaries | 10 | Must-have, simplified, out-of-scope, and later-version items are explicit. |
| Decision ledger | 10 | Confirmed, inferred, open, optional, and intake decisions are separated. |
| Constraints and risks | 10 | Login, data saving, roles, uploads, imports, mobile, privacy/payment/safety are handled or marked open. |
| Glossary | 5 | Business and necessary technical terms are explained simply. |
| AI handoff readiness | 5 | AI can generate technical clarification questions without guessing product intent. |

## 独立阻塞检查

以下检查独立于 100 分评分；发现硬性矛盾或其他阻塞缺口时，即使总分很高也不能判为 Ready，须修复或交 Brain 路由。

- PRD 内部是否存在冲突；用户流程、范围和 Non-goals 是否一致。
- 决定是否有可追溯来源，旧决定是否已被新决定取代并明确替代关系。
- 每项 Must-have 是否有可观察的验收条件；修改后是否残留旧定义。
- 产品要求是否混入当前实现库存、文件 / 测试 / 断言数量、实施阶段或历史 backlog。
- 稳定产品要求是否与一次性实施安排混为一谈；保留真正的产品约束与规范性数量。
- 对每个 requirements、验收、范围、流程摘要、Glossary 和决策台账逐条检查：P1 / S56 / O-2 等批次或 backlog 标签、通过状态、具体故障复现与“本轮/后续任务”是否被写成长期产品要求；即使它们埋在 FR 验收句中也要标出。提炼并保留可独立理解的产品义务与验收；无法证明等价时保留原文并列 open item，不凭清洁目的删除用户决定或来源。
- 对每一处重复的 owner、记录范围与状态描述核对适用时态：现行治理、目标语义和切换授权须明确；标题或单处脚注不能替代其他可独立阅读摘要的标注。对“只、全部、唯一、始终、所有读法”等绝对词核对作用范围与例外，尤其将 Glossary 与 FR 验收逐句比较。
- 回测时记录扫描范围、逐维评分、每项问题位置、影响、保留义务、修复或路由及复查结果；来源不可重读或替代关系无法证明时，不推定 confirmed 或已闭合。

## Ratings

- 90-100: Ready. Can proceed to technical clarification.
- 75-89: Mostly ready. Fix a few important gaps.
- 60-74: Needs revision. Flow, acceptance, scope, or constraints need work.
- Below 60: Blocked. Do not proceed to development.

## Common blocking gaps

- No target user.
- No clear problem.
- Feature list without user flow.
- Acceptance criteria are missing or only technical.
- Non-goals are missing.
- Inferred assumptions are presented as confirmed.
- Terms such as user, customer, account, admin, project, workspace, or owner are used inconsistently.
- Product facts that affect implementation are missing, such as login, data persistence, roles, uploads, privacy, or mobile usage.
