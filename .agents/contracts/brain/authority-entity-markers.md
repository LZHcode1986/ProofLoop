# Authority Entity Marker Contract

为会被下游 Authority ref / accepted Plan / Work Packet 引用的 PRD/Tech Spec 实体，以及会被 Brain / Role Skill / Runtime comment / static test 以稳定 ref 引用的 Framework Contract（`.agents/contracts/framework/**`）normative 实体，提供稳定、可解析的引用边界。Framework Contract 实体与 PRD/Tech Spec 实体使用**同一 marker grammar**，不建立第二套 anchor 语法（Framework Owner 迁移方案 §3.0）。

## Use when

产出或修改 PRD、Tech Spec，或建立/维护 `.agents/contracts/framework/**`，且其中的实体可能被下游 Authority ref / accepted Plan / Work Packet / Brain / Role Skill / Runtime comment / static test 引用时，产出方必须加载本 Contract。Framework entity `id` 在其 normative owner 文件内唯一；下游 Framework ref 使用稳定 root-relative entity ref（`.agents/contracts/framework/<owner>.md#/entities/<id>`）。

## Marker

每个将被引用的实体必须有一行显式 marker：

```text
<!-- proofloop:entity id="<id>" kind="<kind>" -->
```

- `id` 与 `kind` 顺序固定；
- `kind` 只能是 `goal | task | acceptance | seam | oracle | risk | proof_spec`；
- 同一权威文件内，实体 marker 的 `id` 必须唯一；
- marker 必须直接属于其声明实体，不用 heading、表格行或全文搜索替代。

## Reference boundary

- 下游只引用 `<root-relative-path>#/entities/<entity-id>`，不引用非 root-relative 的短路径别名或缩写；
- 产出方不得在 candidate Plan 中复制或伪造外部 Authority marker；
- 缺失、重复、非法或 kind/id 不一致的 marker 必须在稳定下游 Authority ref / accepted Plan / Work Packet 消费前 fail closed；
- marker 是上游产出义务，不是 Materializer 或 Runtime 补写 Authority 的修复机制；
- 以上规则对 PRD / Tech Spec / Framework Contract 的实体同等适用，不因 owner 文件位于 `.agents/contracts/framework/**` 而豁免。

## Completion criterion

产出 Skill 只有在每个声明会被下游引用的实体（PRD / Tech Spec / Framework Contract）都具备唯一、合法且可解析的 marker，并且引用使用 canonical root-relative entity ref 后，才可报告该 Authority artifact ready。

PRD 与 Tech Spec 的具体正文、确认节奏和 artifact ownership 仍由各自产出 Skill 负责；Framework Contract 的正文与 owner 划分由 `.agents/contracts/framework/**` 持有；本 Contract 只定义 marker 语义，不成为任何新 semantic owner。
