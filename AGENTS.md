# AGENTS.md — ProofLoop 项目入口指针

本文件只提供**项目级职责原则与 canonical 规范入口**。具体流程、授权、安全、事实关系和恢复规则均由对应 Authority、Contract、Role Skill 与 Runtime 机制的唯一 owner 定义；本文件不建立第二套流程权威、状态机或 Gate。

## 项目级职责与执行原则

**本仓库是流程框架的设计仓库（仅本仓库适用）。** Brain 与用户共同优化流程框架，**默认可以、也应当提出流程框架的优化建议**。但**不得在遇到流程框架问题时自行修改框架文本以自解问题**：必须把「问题 + 可重读证据 + 建议改动」报给用户，待用户确认后再改。本条只适用于本仓库，不写进随框架分发的契约文本，也不影响业务仓库。

## 测试执行范围（工程执行纪律）

通道定义只存在于既有 owner：`package.json` 的 `test:inner` / `test:full`，实现见 `scripts/test-channels.mjs`（`inner` = 日常反馈面：全部 `tests/*.test.mjs` 静态/E2E 腿 + curated runtime 子集；`full` = 交付时全量回归）。本节不复制通道清单，只约束**什么时候跑哪一面**。

- **按改动取最小验证面**：只改一个测试文件 → 只跑该文件；改生产代码 → 跑受影响文件或 `npm run test:inner`；改共享面、静态腿或闭集声明（如 `tests/static-*.test.mjs`、`tests/s*-static.test.mjs`、catalog / shape 声明）→ 跑相关静态腿集合。**跨 Slice 集成按共享面取最小面**：`npm run test:inner`，并在该棵树产出验证工件（owner `scripts/verification-artifact.mjs`；工件缺席或树身份不符时走既有具名缺口停下）。
- **`npm run test:full` 只在交付边界前跑，且一个批次一次**：不由每个执行者各跑一次；并行派发时由 Brain 在提交前统一跑。
- **报告必须是真实运行结果**（真实 pass / fail / skip 数字），不得用"应该通过""之前跑过"替代。**评审的广谱回归核对工件即可，另四项评审亲自跑**：新腿的红能力（改坏只红那条）、反证变异与反例、夹具真实性、对产出的独立反驳。
- **环境先于结论**：本机 `/tmp` 是 4.9G tmpfs，写满时会出现 `Out of diskspace` 并让大批无关套件集体假红；先排除环境，再把红当作回归。
- **不得为取绿而删除或跳过断言以降低验收义务**：需要降低验收面时，走既有裁定（如 `tech-spec/acceptance.md` 的静态腿登记表）或 Propose，不在执行中自行放宽。

# 询问用户规范

问用户问题，应该遵守 `.agents/skills/tech-spec/references/grilling-protocol.md`。