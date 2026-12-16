# MIGRATION.md — 迁移到新项目指南

本仓库是可复用的流程框架（不含权威文档与开发过程数据）：把框架复制到一个新业务
项目，再创建新项目自己的权威文档并初始化，按以下三步操作。

## 第一步：复制（直接复制，不改内容）

| 路径 | 说明 |
|---|---|
| `packages/kernel/`、`packages/runtime/` | 校验核心 + public CLI 源码；复制后执行 `npm run build` 生成 dist。机械 domain：`boundary close`、`integration apply`；另提供只读 `proofloop status [--detail]` / `status --json [--detail]` MES observation entry（不属于 business-control domain） |
| `package.json`、`package-lock.json`、`tsconfig.json` | 构建配置（workspaces 与 TypeScript 项目引用） |
| `.agents/contracts/brain/automation/` | Brain 角色契约（按目录中的当前文件复制；含 `mes.md` MES Contract） |
| `.agents/skills/` | Pi/AGY 共用的 Role、Capability 和 Phase/Orchestration Skills（按当前目录复制） |
| `.opencode/agents/brain.md`、`.opencode/agent-permissions.md` | OpenCode 唯一 Brain host primary（thin host）；只保留 Brain identity、必要权限与 canonical workflow pointer（`.agents/contracts/brain/automation/workflow.md`） |
| `.pi/extensions/proofloop-mode.ts`、`.pi/extensions/proofloop-flow-control.ts` | Pi Brain host entry（thin host）：`proofloop-mode.ts` 只保留 mode 切换、持久化与同一 canonical workflow pointer（`.agents/contracts/brain/automation/workflow.md`）；`proofloop-flow-control.ts` 是 Host 侧收信/信封校验/门禁扩展（`envelope validate` 与结果信封的 same-source 校验在此） |
| `scripts/`（7 个框架工具） | 框架流程直接调用的机械工具：`verification-artifact.mjs`（回归面工件的生成与 `--verify` 校验；v2 树身份枚举本仓实际 Git 文件集，仅排除 `delivery/`）、`stage-review-publish.mjs`（Stage Review PASS 单元的唯一发布入口）、`stage-archive.mjs`（Stage 归档）、`read-planning-binding.mjs`（只读规划绑定三元组）、`derive-request.mjs`（从既有闭集派生请求）、`static-active-surface.mjs`（静态活跃面扫描）、`executed-files-reporter.mjs`（执行文件报告）。**除这 7 个外的脚本属设计仓库测试工具，不复制**；根 `verification-commands.json` 与 `scripts/test-channels.mjs` 由项目自备（见下），也不从框架同步 |
| `.proofloop/runtime.lock` | 框架运行时锁；直接复制即可（内容见第三步「runtime.lock 初始化」） |
| `.github/` | **不要复制**：CI 只属于框架仓库（Windows 侧上传 GitHub 时使用），业务仓库不使用、也不带这套 workflow |
| `.gitattributes`、`.gitignore`、`README.md`、`AGENTS.md`、`opencode.json` | 工程骨架与项目规则：`README.md` 说明框架用法，`AGENTS.md` 是流程纪律与职责边界，`opencode.json` 是 harness 配置（按需；`tui.json` 保持停用，不得恢复旧 plugin dispatch） |

### 项目自备的验证声明与通道 owner（不由框架携带）

- **根 `verification-commands.json`**（Git-tracked）：`scripts/verification-artifact.mjs` 的唯一命令来源，没有默认命令，也不接受调用方传命令。采用 `proofloop/verification-commands/v2` 闭集 `{schema, commands, full_commands}`，每项 `{command, count_profile}`（`count_profile` 仅 `node-test-summary`）。每个命令项必须只产生**一份** `node:test` 摘要（多份会被 `RUN_COUNTS_AMBIGUOUS` 拒绝）。新项目按自己的实际测试入口创建；不复制设计仓库的声明，也不在根 `package.json` 引入设计仓库的 `test:inner` / `test:full`。
- **`scripts/test-channels.mjs`**（Git-tracked，交付边界 `--full` 需要）：项目自备的通道 owner，导出 `repoRoot`、`allTestFiles()`（仓库相对测试源文件）与 `executableFor(source)`（仓库相对可执行文件）。`--full` 还要求运行输出带 `scripts/executed-files-reporter.mjs` 产生的唯一 `# EXECUTED-FILES` / `# FAILED-TESTS` 集合，并与该 owner 的全集逐文件相等；普通集成工件（Stage Review 所需）不需要它。

## 第二步：创建自己的权威文档（从零创建，不复制）

框架不携带 `PRD.md`、`tech-spec/` 或上下文文件，新项目按下面清单从零创建：

| 文件 | 内容 |
|---|---|
| `PRD.md` | 新项目的产品权威（目标、用户场景、验收约束、FR、Scope、Decision ledger、Glossary） |
| `tech-spec/` | 新项目的架构/合同/难点/验收矩阵（四类 canonical Authority：Architecture / Contracts / Acceptance；按 `prd-to-ai-architecture` 技能生成） |
| 项目上下文 | 新项目自行维护 Working Memory（**不是 Authority**）。旧项目若仍有 root `CONTEXT.md`，完成 Authority/Glossary handoff 检查后直接删除；不迁移为新的 Working Memory artifact，新项目也不应创建该文件 |

四阶段主流程（Propose → Planning → Execute → Review → PROJECT_READY）、MES/status、
Brain Routing Boundary / 单一 workflow（`.agents/contracts/brain/automation/workflow.md`）、Thin Plan / JIT Work Packet、Slice lane / CV / Integration、
三轴 Stage Review、PROJECT_READY 的语义按 `.agents/**` 模板保留。

## 第三步：初始化（新项目从零生成，不要复制）

| 项 | 做法 |
|---|---|
| `.proofloop/` | 新项目首次运行自动/手工创建；`runtime.lock` 见下 |
| `delivery/stages/` | 从第一个 Stage 的 Planning 开始生成（Planner 产出 Thin Plan 后按 Work Packet 执行） |
| `progress.md` | 新项目自己的进度快照（不是 authority） |
| MES operational facts | 按 `.agents/contracts/brain/automation/mes.md` 定义写入；Brain 是唯一写回 MES 的角色 |

### runtime.lock 初始化

新项目需创建 `.proofloop/runtime.lock`（或直接复制框架仓库的这一份；`host_adapter` 填调用 harness/CLI 标识，不代表 Plugin）：

```json
{
  "runtime_version": "0.1.0",
  "domain_schema_version": 1,
  "risk_policy_version": 1,
  "capability_policy_version": 1,
  "host_adapter": "opencode",
  "extension_package": "@proofloop/runtime",
  "extension_version": "0.1.0"
}
```

## 环境依赖

- **Node.js + npm**：构建并运行 public CLI（见下）。
- **Herdr**（https://herdr.dev/）：Agent runtime，必要环境之一。Brain 经 Herdr Link 启动并调度各 Role Agent
  （`herdr_link_start` / `herdr_link_send` / `herdr_link_close`），Agent 常驻独立 tab / isolated worktree 中运行。
- **Herdr Link** 插件：可替代旧 herdr skill 的跨 Agent dispatch / transport 插件；用户可选 herdr skill 或
  Herdr Link（不做强制要求），**推荐优先使用 Herdr Link**。dispatch 机械细节见
  `.agents/contracts/brain/automation/workflow.md` §5 与 `.agents/contracts/brain/automation/agent-lifecycle.md`。

## 验证模板可用

```bash
npm ci          # 有 package-lock.json 时；否则 npm install
npm run build
node packages/runtime/dist/cli/proofloop.js boundary close --json    # 机械 Git boundary adapter
node packages/runtime/dist/cli/proofloop.js integration apply --json # 机械 Integration adapter
node packages/runtime/dist/cli/proofloop.js status --json            # 只读 MES observation
```

> Runtime 已交付 root-bound MES snapshot/seed、fact/binding validation、MES operational transaction layer
> （`packages/runtime/src/mes/transaction.ts`，唯一 normal durable mutator）与只读 `proofloop status`
> observation seam；Brain host 接线（经 transaction layer 的 operational write-back）、rich aggregation /
> 完整 cross-runtime E2E 仍为 follow-up。MES/status 语义见 `.agents/contracts/brain/automation/mes.md`。

## 注意

- **不要复制历史 Stage 数据**（`delivery/`、旧 `.proofloop/receipts|manifests|context`）——
  旧 Receipt / Manifest / Context credential 语义已整体退役，它们绑定本项目的旧流程事实。
- 不复制 `.pi/agents/` 或 `.opencode/agents/` 的 role Agent 定义；OpenCode 只保留
  `.opencode/agents/brain.md` 这个 host primary（thin host），Pi 只保留 Brain host
  entry（thin host）。唯一 canonical Brain routing workflow 是
  `.agents/contracts/brain/automation/workflow.md`：OpenCode 与 Pi 仅按该路径加载路由入口，
  不复制其流程正文，也不建立第二个 durable workflow/controller state；角色实例由
  Brain 根据 MES status + Skill 经 Herdr 启动（`.agents/contracts/brain/automation/workflow.md` 拥有机械 dispatch 顺序，
  `.agents/contracts/brain/automation/agent-lifecycle.md` 拥有 ProofLoop lifecycle）。跨 runtime 共用 Role Skill、
  Contract 和 Template 语义。
- 流程入口：`ai-structured-prd`（Propose）→ `prd-to-ai-architecture`（Authority）→
  `planner`（Planning）→ `worker`（Execute，CV 由 `code-verifier` 承担）→ `stage-reviewer`（Review）。
- **不复制 `.github/`**：CI（`npm ci` → `npm run build` → CLI smoke）只服务**框架仓库**的 GitHub 上传流程；
  业务仓库不带这套 workflow（`MIGRATION` 第一步的复制表也标注了「不要复制」）。

## Historical / legacy（单一简短说明，不作为可执行路径）

旧 ProofLoop CLI 的流程控制命令（`stage next`、`context prepare/show/admit-*`、
`stage admit-*`、`run-gate`、`review finalize-stage`、`project finalize-review`、
`stage close`、Manifest / Receipt / Admission / Gate 相关 domain）已随旧控制模型整体退役，
对应 domain 已从当前 CLI 移除；本文档与模板不再提供这些命令的迁移路径，也不引用已删除
文件。需要历史背景时见 `.docs/` 规划与归档材料（仅作历史说明，不形成 route）。
