# Brain Technical Unknown Routing Contract

This Contract defines how a bounded `TECHNICAL_UNKNOWN` result is routed and absorbed. It is not a phase, Gate, Receipt, status machine, or separate risk artifact. Hard Parts are architecture risks owned by `tech-spec/architecture.md`.

## Evidence-need routing

本节是技术未决「真实运行 vs 研究取证」二选一的唯一正文 owner；各侧只引用本节，不复制第二份。本节只写角色名，不写角色 Skill 路径，也不复制各角色 Result schema。二选一之外的判据各有其主：证据路径与 Hard Part 绑定前置在 `.agents/contracts/brain/shared/research.md` §Use when 与 `.agents/contracts/brain/shared/prototype.md` §Use when，产品范畴与有界查找在 `.agents/contracts/brain/shared/general.md` §Use when。

| 需求 | 派给 |
|---|---|
| 必须真实运行才能确认的行为（并发、性能、兼容性、命令实际输出） | `prototype` |
| 其余技术未决 | `researcher` |

- **结论仍不确定（inconclusive）时该项仍是技术未决**：继续按上表路由找方案，不记为已闭合。技术未决**不构成** `HUMAN_REQUIRED`，也**不构成**用户决策请求；「需要用户做需求、权限或验收判定」是各侧在本节之前的判断，不由本节产生。

## Result classification

A successful Researcher or Prototype response uses the result classification below. It is a structured Result, not a phase completion signal and not an Authority update by itself:

```yaml
result: TECHNICAL_RESULT_READY
producer: Researcher | Prototype
hard_part_id: <architecture entity id>
conclusion: <bounded conclusion>
validated_constraints: []
remaining_unknowns: []
recommended_actions: []
```

## Cross-phase route envelope

When the question remains unresolved or requires another owner, return:

```yaml
route_code: TECHNICAL_UNKNOWN
subtype: RESEARCH_INCONCLUSIVE | RESEARCH_REQUIRES_PROTOTYPE | PROTOTYPE_INCONCLUSIVE | RESEARCH_REQUIRED
finding_id: <id, when available>
hard_part_id: <architecture entity id>
evidence: <re-readable evidence reference or description>
reason: <description>
suggested_owner: Researcher | Prototype | User | Brain
invalidation_scope: []
resume_target:
  owner: <role or Skill owner>
  phase: PROPOSE | PLANNING | EXECUTE | REVIEW
  stage: <stage-id | none>
```

`phase` identifies the current four-stage owner only; no separate Hard Part phase is valid. Missing or inconsistent binding, evidence, or owner information is a typed blocker; Brain does not infer it from progress, checkbox, dialogue, or Agent state.

本 envelope 是 Researcher 与 Prototype 两个 producer 的合并视图，不是 schema owner：各 producer 的 `route_code`/`subtype` 闭集、`RUNTIME_BLOCKER` 的开放 subtype、`suggested_owner` 取值集与额外必填字段唯一由 `.agents/contracts/brain/shared/research.md` §Machine-parsable closed sets 与 `.agents/contracts/brain/shared/prototype.md` §Machine-parsable closed sets 各自持有；Brain 与 Runtime 不据本节构造或校验 envelope，本节也不构成第三份闭集。
