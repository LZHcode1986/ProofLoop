# Brain Research Dispatch Contract

This contract defines one bounded external research request to Researcher. Researcher supplies evidence; Brain routes the result to the current four-stage owner.

## Use when

A technical question requires external facts from official documentation, standards, GitHub, or other public sources, and the answer is needed by Propose, Planning, Execute, or Review.

Hard Parts are architecture risks owned by `tech-spec/architecture.md`; this contract does not create a separate risk artifact or phase.

## Target-specific required fields

本小节是 Researcher Dispatch packet 的唯一 canonical schema（字段名/大小写/类型/必填与条件以此为准，其他文档只引用本小节）：

- `Research Goal`（required）
- `Research Question`（required）
- `Why It Matters`（required）
- `Preferred Sources`（required）
- `Out of Scope`（required）
- `Current phase owner`（required，enum）：`PROPOSE | PLANNING | EXECUTE | REVIEW`
- `actionToken`（required）与 current business binding（required）：由 Brain 提供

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

`TECHNICAL_RESULT_READY` is a structured Result classification, not a phase completion signal, Gate, Receipt, or Authority update. Brain validates its binding and evidence, then the current owner absorbs the conclusion.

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

## Mutation and transport boundary

- Researcher is read-only with respect to the repository: it does not modify PRD, Tech Spec, MES, Git, or code.
- Researcher does not write a Hard Part, update an Authority, decide invalidation, or dispatch another Agent; Brain and the current owner do that after validating the result.
- Researcher does not call Runtime CLI or create a Git boundary.
- Cross-agent communication uses only Herdr Link. No fallback, retry, or second transport.

## Completion criteria

- Every material claim has a source, version/compatibility condition, and limitation; unresolved questions are explicit.
- The complete Result passes the role schema, binding, `actionToken`, and evidence checks and is returned once to Brain.
- Missing fields, unavailable external access, or unresolved conclusions return the typed route above; `idle`, `done`, `sent`, or a model summary is not completion.
## Machine-parsable closed sets（机械可解析闭集）

本小节是上文 canonical 声明的 machine-consumed 镜像：字段名（exact case）、枚举与闭集以本小节为机器可读的单一声明，Runtime 机械入口（`packages/runtime/src/envelope/research-prototype-message.ts`）与它逐项相等（PO-S15-D-02）；字段语义仍以上文各节及 `.agents/skills/researcher/SKILL.md` 为准，本小节不改变语义。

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
