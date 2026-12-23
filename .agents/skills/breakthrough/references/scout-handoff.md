# ScoutBrief / CandidateCard 交接

只有当前已授权的探索需要外部候选时读取。Brain 使用既有 Researcher 派发；两个技能不互相调用，也不新增角色或信封字段。Researcher 按既有 Research Skill 边界只读取证。

## ScoutBrief

`breakthrough` 准备，Brain 把它放进既有研究任务正文：

- 要区分的问题、目标差距、主要竞争解释与想找的证据。
- 当前项目版本、已验证基线、可读引用、目标环境、指标、硬约束和资源。
- 搜索范围、偏好的来源、已知失败/排除方向、时间盒和停搜条件。
- 需要可落实的候选或有依据的否定边界，以及下一项最小区分实验建议。

## 回传与使用

候选卡按 [Researcher 的 CandidateCard 定义](../../researcher/references/external-source-research.md#candidatecard) 写进既有报告或 Result 的既有文本字段（不另造信封或字段）。没有适用候选也可交付已查范围、证据与否定/未知理由。

`breakthrough` 看到卡片后决定是否值得实跑；卡片不是实验结果。需要运行时，沿用 Researcher 的现有回传规则，由 Brain 按 [Prototype 的独立探索模式](../../prototype/SKILL.md#独立探索模式) 安排，不临时登记 Hard Part 来塞入正式流程。
