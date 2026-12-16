# ProofLoop v2 — 流程框架仓库

本仓库是 **ProofLoop v2 新流程模型**（Propose → Planning → Execute → Review →
PROJECT_READY）的可复用干净框架：包含迁移到新项目所需的流程文件、Role Skill / Contract /
Brain host 入口、Runtime 源码与 7 个框架脚本。**不含**权威文档模板（`PRD.md`、`tech-spec/`）、
测试组件/用例、历史 Stage 数据、`.proofloop/` 机器事实，以及由项目自备的
`verification-commands.json` 与 `scripts/test-channels.mjs`。

**用途**：把本仓库复制到新项目，按 `MIGRATION.md` 创建自己的权威文档、验证声明并初始化。

## 主流程

```text
Propose / 规划 (HITL)   → PROPOSE_READY
→ Planning (Automated)  → PLAN_READY
→ Execute (Automated)   → all planned Slices INTEGRATED
→ Review (Automated)    → STAGE_ACCEPTED
→ all Stages accepted   → PROJECT_READY（PM 自行最终验收）
```

- **MES** 是唯一 operational execution state / record / traceability 事实源；
  **status** 是 MES 对 Brain / Agent / PM 的最小默认暴露面（scope / phase / 非零异常计数）。
- **Brain** 是唯一 cross-phase route / dispatch / recovery owner；Skill 决定方法。
- 当前 public CLI 提供两个机械 Git adapter：`proofloop boundary close` 与 `proofloop integration apply`；
  另提供顶层只读 MES observation entry `proofloop status [--detail]` / `status --json [--detail]`
  （不属于 business-control domain）。

## 结构

| 路径 | 内容 | 迁移方式 |
|---|---|---|
| `packages/kernel` / `packages/runtime` | 校验核心 + public CLI 源码（机械 domain：`boundary close`、`integration apply`；只读 `status` observation entry） | 直接复制 |
| `.agents/skills/` | Pi/AGY 共用的 Role、Capability Skills（`planner` / `worker` / `stage-reviewer` 等）；Execute Flow orchestration 由 `.agents/contracts/brain/automation/execute.md` 持有 | 直接复制 |
| `.agents/contracts/` | Brain/Role Contracts（字段、边界和状态语义；含 `brain/automation/mes.md` MES Contract） | 直接复制 |
| `.opencode/agents/brain.md`、`.opencode/agent-permissions.md` | OpenCode 唯一 Brain host primary（thin host）；只保留 Brain identity、必要权限与 canonical workflow pointer（按事件选侧：`.agents/contracts/brain/hitl/workflow.md` 或 `.agents/contracts/brain/automation/workflow.md`） | 按 host 复制并核对 |
| `.pi/extensions/proofloop-mode.ts`、`.pi/extensions/proofloop-flow-control.ts` | Pi Brain host entry（thin host）；只保留 mode 切换、持久化与同一 canonical workflow pointer（按事件选侧：`.agents/contracts/brain/hitl/workflow.md` 或 `.agents/contracts/brain/automation/workflow.md`） | 按 host 复制并核对 |
| `scripts/`（7 个框架工具） | 框架流程直接调用的机械工具 | 直接复制 |
| `AGENTS.md`、`MIGRATION.md`、`README.md` | 项目规则、迁移指南与框架说明 | 直接复制（项目可补充自身条目） |
| `package.json`、`package-lock.json`、`tsconfig.json`、`opencode.json`、`.gitattributes`、`.gitignore` | 工程骨架 | 直接复制 |
| `.agents/agent_config.json`、`verification-commands.json`、`scripts/test-channels.mjs` | 项目自备：Herdr Link 本地配置、根验证命令声明、通道 owner（`--full` 需要） | 不复制，按 `MIGRATION.md` 自行创建 |

## 快速开始

```bash
npm install
npm run build
node packages/runtime/dist/cli/proofloop.js boundary close --json    # 机械 Git boundary adapter
node packages/runtime/dist/cli/proofloop.js integration apply --json # 机械 Integration adapter
node packages/runtime/dist/cli/proofloop.js status --json            # 只读 MES observation
```

> Runtime 已交付 root-bound MES snapshot/seed、fact/binding validation、MES operational transaction layer
> （`packages/runtime/src/mes/transaction.ts`，唯一 normal durable mutator）与只读 `proofloop status`
> observation seam；Brain host 接线（经 transaction layer 的 operational write-back）、rich aggregation /
> 完整 cross-runtime E2E 仍为 follow-up。MES/status 语义见 `.agents/contracts/brain/automation/mes.md`。

详细迁移步骤见 **[MIGRATION.md](MIGRATION.md)**。

## Historical / legacy

旧流程控制语义（Admission / Receipt Chain / Manifest credential / Context Gate /
`stage next` / Primary Next Action / Stage Gate / finalize-close / project acceptance /
legacy currentness-recovery）已整体退役。旧 CLI 对应 domain 已从当前 CLI 移除；
上述名称在仓库中仅作为历史说明出现，不作为可执行命令或业务 authority。
