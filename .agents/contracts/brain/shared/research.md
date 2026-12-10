## Use when

技术问题需要系统性证据才能让当前 owner 继续，且问题不是「必须真实运行才能确认的行为」（那条属 `prototype`，见 `.agents/contracts/brain/shared/prototype.md` §Use when）。三条证据路径都合法：

- **本地代码研究** —— 本仓库实际怎么实现：跨模块调用链、数据流、状态与持久化、测试与实现差距、相关历史实现。
- **外部来源研究** —— 官方文档、标准、外部开源实现、issue/PR/commit、社区故障案例、候选方案比较。
- **综合研究** —— 同一问题两侧都问，明确写出差异与本项目架构的适配判断。

三条是同一个角色的并行能力，不是升级阶梯：同一研究任务内可以追加第二条路径，不需要新 dispatch。

**Hard Part 绑定前置判据**：存在对应 `HP-<digits>` 的取证必须绑定该 Hard Part，Result 带同值 `hard_part_id`；没有对应 Hard Part 的用户指定研究任务不绑定。**存在对应 Hard Part 的取证不得派 `general`**——同一份证据纪律与 `hard_part_id` 归属只由 researcher / prototype 承载。Brain 不因缺少可绑定对象就强行登记 Hard Part，登记与修改仍属 Architecture Authority owner。绑定的承载点（`Research Goal` 首 token）、重建与 typed 拒绝规则由 research 派发侧 Contract 持有，本节不复制其正文。
## Target-specific required fields

本小节是 Researcher Dispatch packet 的唯一 canonical schema（字段名/大小写/类型/必填与条件以此为准，其他文档只引用本小节）：

- `Research Goal`（required）
- `Research Question`（required）
- `Why It Matters`（required）
- `Preferred Sources`（required）
- `Out of Scope`（required）：默认允许且仅允许本 Researcher 在 `.proofloop/research/<date>-<topic>.md` 写本人研究报告，其余一切写入禁止。本小节只声明这个默认值；报告写入例外的正文不在此声明（同一份例外不得有第二份正文）。
- `Current phase owner`（required，enum）：`PROPOSE | PLANNING | EXECUTE | REVIEW`
- `actionToken`（required）与 current business binding（required）：由 Brain 提供

## Intermediate collaboration messages

```yaml
kind: research_input_request
actionToken: <current research action token>
missing_information: <what is missing>
why_it_matters: <why the conclusion depends on it>
what_is_needed: <what Brain should provide>
recommended_default: <assumption Researcher could proceed on> | none   # none = 无安全默认值；字段仍必填
```

```yaml
kind: research_input_response
actionToken: <same research action token>
provided_information: <facts, refs, or pointers supplied by Brain> | not_available   # 与 assumption_approved 恰有一个生效
assumption_approved: <the approved default assumption> | none   # 仅当 provided_information 为 not_available
```

## Expected results

本小节是 Researcher Result 的唯一 canonical schema（Result 分类、字段、闭集以此为准；其他文档只引用、不复制第二份 schema）。
机械接口：Researcher Result（normal completion 与 TECHNICAL_UNKNOWN 路由）的发送前构造/校验与接收端校验经 `packages/runtime/src/envelope/research-prototype-message.ts` 同源入口（同一 schema 驱动 construct/validate，发送内容=通过校验的那一份）；字段闭集与本小节的 machine-consumed 形式见 §Machine-parsable closed sets，本文件不复制 Runtime 实现。

### Normal completion — bounded technical result

```yaml
result: TECHNICAL_RESULT_READY
producer: Researcher
hard_part_id: <architecture entity id>
findings: <description>
sources: <list of source refs and exact relevant passages>
conclusion: <bounded conclusion>
affected_hard_parts: <list>
validated_constraints: <list>
remaining_unknowns: <list>
recommended_actions: <list>
```


### Cross-phase routing

When the research is inconclusive or requires a local prototype, return:

```yaml
route_code: TECHNICAL_UNKNOWN
subtype: RESEARCH_INCONCLUSIVE | RESEARCH_REQUIRES_PROTOTYPE
finding_id: <id, when available>
hard_part_id: <architecture entity id>
evidence: <re-readable evidence reference or description>
reason: <description>
suggested_owner: Researcher | Prototype | User
invalidation_scope: []
resume_target:
  owner: <role or Skill owner>
  phase: PROPOSE | PLANNING | EXECUTE | REVIEW
  stage: <stage-id | none>
```

## Machine-parsable closed sets（机械可解析闭集）

本小节是上文 canonical 声明的 machine-consumed 镜像：字段名（exact case）、枚举与闭集以本小节为机器可读的单一声明，Runtime 机械入口（`packages/runtime/src/envelope/research-prototype-message.ts`）与它逐项相等（PO-S15-D-02）；字段语义仍以上文各节及该角色的 Role Skill 为准，本小节不改变语义。

```text
researcher_normal_result_fields: result, producer, hard_part_id, findings, sources, conclusion, affected_hard_parts, validated_constraints, remaining_unknowns, recommended_actions
researcher_dispatch_fields: Research Goal, Research Question, Why It Matters, Preferred Sources, Out of Scope, Current phase owner, actionToken
researcher_route_fields: route_code, subtype, finding_id, hard_part_id, evidence, reason, suggested_owner, invalidation_scope, resume_target
researcher_result_values: TECHNICAL_RESULT_READY
researcher_producer_value: Researcher
# TECHNICAL_UNKNOWN 路由的两对 subtype 恰为闭集；不得发明新 subtype
researcher_route_code_subtype_pairs: TECHNICAL_UNKNOWN/RESEARCH_INCONCLUSIVE, TECHNICAL_UNKNOWN/RESEARCH_REQUIRES_PROTOTYPE
researcher_suggested_owners: Researcher, Prototype, User
resume_target_fields: owner, phase, stage
phase_owner_values: PROPOSE, PLANNING, EXECUTE, REVIEW
```
