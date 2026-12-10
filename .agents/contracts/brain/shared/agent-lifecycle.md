# ProofLoop Agent Lifecycle Contract

## 1. 目的、角色与生命周期归属

本 Contract 统一定义十个 Role Skill（含 `planner`）的
`one-shot`、`continuation`、`review-loop`、`recovery`、
`recall/reset` 语义。它定义生命周期分支的校验和迁移，不规定模型推理、tool
顺序或每轮读取节奏。
