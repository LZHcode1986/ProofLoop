# Brain Prototype Dispatch Contract

This contract defines one bounded local technical experiment for Prototype. Prototype validates a question in an isolated worktree; Brain routes the evidence to the current four-stage owner.

## Use when

A technical question requires local validation in an isolated worktree before the current Propose, Planning, Execute, or Review owner can proceed.

Hard Parts are architecture risks owned by `tech-spec/architecture.md`; this contract does not create a separate risk artifact or phase.

## Required fields

本小节是 Prototype Dispatch packet 的唯一 canonical schema（字段名/大小写/类型/必填与条件以此为准；其他文档只引用、不复制第二份 schema）。

- Hard Part ID (an architecture entity reference)
- Prototype ID: `<proto-xxx>`
- Base Ref: `<git ref to branch from>`
- Branch Name: `prototype/<hard-part-id>`
- Worktree Path: `.proofloop/worktrees/prototype-<hard-part-id>`
- Tech Spec Refs
- Current phase owner: `PROPOSE | PLANNING | EXECUTE | REVIEW`
- Validation Question
- Success Criteria
- Failure Criteria
- Environment
- Cleanup Continuation: `auto | manual`
- Checkpoint Commit: `on-success | always | never`
- External Research Status: `not-required | already-provided | return-research-required`
- `actionToken` and current business binding supplied by Brain

## Expected results

本小节是 Prototype Result 的唯一 canonical schema（Result 分类、route_code/subtype 闭集、`status` 枚举、字段与条件以此为准；其他文档只引用、不复制第二份 schema）。
机械接口：Prototype Dispatch/Result（normal completion 与三类 route）的发送前构造/校验与接收端校验经 `packages/runtime/src/envelope/research-prototype-message.ts` 同源入口（同一 schema 驱动 construct/validate，发送内容=通过校验的那一份）；字段闭集与本小节的 machine-consumed 形式见 §Machine-parsable closed sets，本文件不复制 Runtime 实现。

### Normal completion

```yaml
result: TECHNICAL_RESULT_READY
producer: Prototype
status: VALIDATED | ASSUMPTION_REJECTED
hard_part_id: <architecture entity id>
prototype_id: <proto-xxx>
conclusion: <bounded conclusion>
validated_constraints: <list>
rejected_assumptions: <list>
recommended_tech_spec_changes: <list>
remaining_unknowns: <list>
evidence: <re-readable experiment commands and results>
```

`TECHNICAL_RESULT_READY` is a structured Result classification, not a phase completion signal, Gate, Receipt, or Authority update. `ASSUMPTION_REJECTED` is an experiment result; Brain and the current owner decide how it affects the canonical Authority or execution plan.

### Inconclusive — needs cross-phase routing

```yaml
route_code: TECHNICAL_UNKNOWN
subtype: PROTOTYPE_INCONCLUSIVE
hard_part_id: <architecture entity id>
reason: <description>
evidence: <re-readable experiment evidence>
suggested_owner: Researcher | Prototype | User
invalidation_scope: []
resume_target:
  owner: <role or Skill owner>
  phase: PROPOSE | PLANNING | EXECUTE | REVIEW
  stage: <stage-id | none>
```

### Research required

```yaml
route_code: TECHNICAL_UNKNOWN
subtype: RESEARCH_REQUIRED
hard_part_id: <architecture entity id>
reason: <description>
research_question: <description>
suggested_owner: Researcher
invalidation_scope: []
resume_target:
  owner: Prototype
  phase: PROPOSE | PLANNING | EXECUTE | REVIEW
  stage: <stage-id | none>
```

### Runtime blocker

```yaml
route_code: RUNTIME_BLOCKER
subtype: <specific blocker>
hard_part_id: <architecture entity id>
reason: <description>
suggested_owner: Brain
invalidation_scope: []
resume_target:
  owner: Prototype
  phase: PROPOSE | PLANNING | EXECUTE | REVIEW
  stage: <stage-id | none>
```

## Research continuation

When Prototype returns `TECHNICAL_UNKNOWN / RESEARCH_REQUIRED`, Brain dispatches Researcher as a separate one-shot lifecycle, validates its result, then continues the original Prototype only if Prototype ID, Hard Part, worktree, Base Ref, Validation Question, current Plan/Authority binding, and snapshot remain current. Otherwise Brain starts recovery/fresh and does not reuse the old dialogue.

## Mutation and transport boundary

- Experiment code stays in the packet-specified `prototype/<hard-part-id>` worktree/branch and does not enter the production branch.
- Prototype does not write PRD, Tech Spec, MES, Git boundary, or another Agent's result; Brain and the current owner absorb validated evidence.
- Prototype does not call Runtime CLI, merge, clean up outside the packet, or dispatch another Agent.
- Prototype checkpoint（`prototype-checkpoint`）使用 canonical Project Root + current prototype `expected_worktree`（`.proofloop/worktrees/prototype-<hard-part-id>`）经同一 mechanical worktree seam / `boundary close` 执行，语义按 `.agents/contracts/brain/commit-boundary.md`；本文件不复制 Slice lifecycle 规则。
- Cross-agent communication uses only Herdr Link. No fallback, retry, or second transport.

## Completion criteria

- The experiment answers the one packet question with actual commands and re-readable expected/actual evidence, and states `VALIDATED` or `ASSUMPTION_REJECTED`; unresolved or environment failures use the typed route above.
- The complete Result passes the role schema, binding, `actionToken`, and evidence checks and is returned once to Brain.
- `idle`, `done`, `sent`, a model summary, or a successful command without a structured Result is not completion.
## Machine-parsable closed sets（机械可解析闭集）

本小节是上文 canonical 声明的 machine-consumed 镜像：字段名（exact case，含空格）、枚举与闭集以本小节为机器可读的单一声明，Runtime 机械入口（`packages/runtime/src/envelope/research-prototype-message.ts`）与它逐项相等（PO-S15-D-02）；字段语义仍以上文各节及 `.agents/skills/prototype/SKILL.md` 为准，本小节不改变语义。prototype worktree / boundary 语义不变。

```text
prototype_dispatch_fields: Hard Part ID, Prototype ID, Base Ref, Branch Name, Worktree Path, Tech Spec Refs, Current phase owner, Validation Question, Success Criteria, Failure Criteria, Environment, Cleanup Continuation, Checkpoint Commit, External Research Status, actionToken
prototype_cleanup_continuation_values: auto, manual
prototype_checkpoint_commit_values: on-success, always, never
prototype_external_research_status_values: not-required, already-provided, return-research-required
prototype_normal_result_fields: result, producer, status, hard_part_id, prototype_id, conclusion, validated_constraints, rejected_assumptions, recommended_tech_spec_changes, remaining_unknowns, evidence
prototype_result_values: TECHNICAL_RESULT_READY
prototype_producer_value: Prototype
prototype_status_values: VALIDATED, ASSUMPTION_REJECTED
prototype_route_fields: route_code, subtype, hard_part_id, reason, evidence, research_question, suggested_owner, invalidation_scope, resume_target
# TECHNICAL_UNKNOWN 的两对 subtype 恰为闭集；RUNTIME_BLOCKER 的 subtype 是开放非空字符串（<specific blocker>）
prototype_closed_route_code_subtype_pairs: TECHNICAL_UNKNOWN/PROTOTYPE_INCONCLUSIVE, TECHNICAL_UNKNOWN/RESEARCH_REQUIRED
prototype_open_subtype_route_code: RUNTIME_BLOCKER
prototype_suggested_owners: Researcher, Prototype, User, Brain
resume_target_fields: owner, phase, stage
phase_owner_values: PROPOSE, PLANNING, EXECUTE, REVIEW
```
