# AGENTS.md — ProofLoop 项目入口指针

本文件只提供**项目级职责原则与 canonical 规范入口**。具体流程、授权、安全、事实关系和恢复规则均由对应 Authority、Contract、Role Skill 与 Runtime 机制的唯一 owner 定义；本文件不建立第二套流程权威、状态机或 Gate。

## 项目级职责与执行原则

1. **Brain 保留流程决策权。** Brain 是项目执行流程中唯一的语义路由、任务派发、结果接纳、异常仲裁和恢复决策 owner。MES 服务于当前 Execute 工作批次，提供可靠执行事实、状态观察、前置条件校验和机械防错；MES 不自行选择 Task、不派发 Agent、不决定业务 Flow，也不以状态投影替代 Brain 的授权判断。

2. **Runtime 承担机械工作，而非业务决策。** Runtime 通过现有受控程序和事务机制完成事实读取、精确引用校验、当前 Task JIT 组装、依赖检查、结果持久化及 Git/worktree/integration 等机械操作，以减少 Brain 的重复性工作。Runtime 必须遵守既有 Authority、Contract、合法授权与安全边界，不额外创造业务许可或改变 Brain 已作出的语义决策。

3. **机械故障不得形成无依据的流程阻断。** 当 Brain 的决策与执行请求具有可重读的合法授权、可信事实和满足条件的依赖，而 Runtime/MES 因自身实现缺陷、非关键记录缺失或观察故障错误阻断时，应定位和修复对应机械边界，不将其归咎于 Brain，也不要求重做已经可靠接纳的成果。若关键授权、事实关系或安全依据缺失、冲突或不可验证，则必须按现有 Contract 保持 typed blocker / fail-closed，只暂停受影响的操作；其他可独立证明安全的工作继续执行。不得通过绕过事务校验、伪造事实或回填历史来消除阻断。

## Canonical 规范入口

**Brain Workflow：** `.agents/contracts/brain/workflow.md`。唯一跨 Flow 路由、派发、恢复与 Finding 仲裁规范。

**MES Execution Facts：** `.agents/contracts/brain/mes.md`。当前 Execute 事实、观察与持久化职责入口。

**Framework Execution：** `.agents/contracts/framework/execution.md`。可靠接纳、当前授权、故障影响、成果复用与恢复依据的唯一规范入口。

**Framework Runtime：** `.agents/contracts/framework/runtime.md`。Runtime 机械事务、Evidence 与 MES 事实关系的唯一规范入口。

**角色方法：** `.agents/skills/<role_skill>/SKILL.md`。Brain 在 `NEW / FRESH / RECOVERY-new-agent` 首包按 `workflow.md` §5.1 step 7 提供对应指针，接收者先读取 Role Skill 再处理 dispatch packet。

跨项目、跨任务的默认行为由运行环境的全局 agent 规则持有，本文件不重复。
