<!-- proofloop:entity id="agent-scratch-surface" kind="seam" -->
## agent-scratch-surface：agent scratch 落点

**Placement 不变式唯一由 `tech-spec/contracts.md#/entities/project-artifact-placement-contract` §6.1 持有（项目根内创建、唯一例外、项目根外禁令），本 entity 不复制其正文。** 本 entity 只声明 agent 工作面在既有归属根内的子路径选择：agent 的临时文档、缓存、日志与工作目录落在 `.proofloop/` 既有归属之内——临时工作目录归 `.proofloop/tmp/`，其余沿用既有同名归属。理由是生命周期：scratch 随项目存活，而系统临时目录与家目录下的散落目录会被宿主重启或清理抹掉，留下悬空引用让原本成立的证据和验证无法重读。
