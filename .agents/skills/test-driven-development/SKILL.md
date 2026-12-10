---
name: test-driven-development
description: Test-driven development. Use when the user wants to build features or fix bugs test-first, mentions "red-green-refactor", or wants integration tests.
disable-model-invocation: true
---

# Test-Driven Development

TDD is the red → green loop. This skill is the reference that makes that loop produce tests worth keeping: what a good test is, where tests go, the anti-patterns, and the rules of the loop. Every section applies on every cycle — consult them before and during the loop, not after.

When exploring the codebase, test names, interface vocabulary, domain terminology, and naming consistency must align with the current task's bound normative refs, the existing public code contract, and established project naming — do not re-read PRD or legacy working material as an extra domain source. In a ProofLoop Worker lane, the execution context is the JIT Read Set + bound Technical Authority + current code contract.

## What a good test is

Tests verify behavior through public interfaces, not implementation details. Code can change entirely; tests shouldn't. A good test reads like a specification — "user can checkout with valid cart" tells you exactly what capability exists — and survives refactors because it doesn't care about internal structure.

See [tests.md](tests.md) for examples and [mocking.md](mocking.md) for mocking guidelines.

## PO Binding

Every behavior test must cite one or more PO IDs from the Slice's Proof Obligations.

A passing test without a valid PO mapping does not close Slice proof.

```text
# Example: test file header or docstring
# PO: PO-S01-A-01, PO-S01-A-02
```

The PO a test cites is what the Code Verifier walks when it asks whether this test can catch the defect.

## Seams — which interface to test（测哪个接口）

A **seam** is the public boundary you test at: the interface where you observe behavior without reaching inside. Tests live at seams, never against internals. WHICH interface to test is the Plan's answer; WHERE the file physically lives is the repository's convention.

```text
seam_pointer: Plan 的 Seam 实体（PO 指向它）：标识 + 依据——既有行为 ⇒ 引现有接口或现有测试；新行为 ⇒ 设计理由。不设「已同意 / 待确认」两态，Plan 写了即视为已定。
seam_missing: 写第一条测试前撞上无依据的接缝 ⇒ 停下回传 Brain（缺哪条 PO + 该读哪节 + 需补什么），属可恢复拒绝；不询问用户、不自行分类 ProofLoop gap、不扩大 scope 或 binding。
test_location: 规则——seam 所属模块的测试目录（仓库约定），开工即可写，不由 Plan 预列测试文件。
task_carrier: 纯测试 Task（被测行为已存在、只补验证面）= `obligation_state: IMPLEMENTATION_MISSING` + 空 `execution_scope.code_paths` + 非空 `test_paths`（补验证面是新工作，会真实开 lane 并拿到 JIT）；`EXISTING_SEAM` = 义务已被既有实现满足、无需新工作，不能用来承载新增测试。
```

### ProofLoop Flow (with upstream Contract)

When used within the ProofLoop pipeline, the Worker Packet carries a **Seam pointer** (identity + basis) instead of a seam status:

- Test at the interface the pointer names. The Seam was falsified (反证) by the Stage Plan Verifier before the Plan was accepted, so the Worker does **not** re-negotiate it and never asks the user for confirmation.
- If the pointer is missing, or no Seam matches the behavior you must test, do **not** invent one and do **not** ask the user: stop before writing the first test and return the gap to Brain (which PO, which section to read, what is missing). Do not classify ProofLoop routing taxonomies (such as `PLAN_GAP` or `AUTHORITY_GAP`) and do not expand Worker scope or binding — routing and gap classification belong to the Worker and Execute contracts.

### Independent Use (no upstream Contract)

When using the TDD Skill independently — without a ProofLoop Worker Packet or upstream Planner/SPV Contract — the current Agent determines the seams and confirms them with the user before writing tests.

Ask: "What's the public interface, and which seams should we test?"

## Red before green

RED → minimal implementation → GREEN happens inside the SAME Task; it is one vertical slice, not three sub-tasks and not a batch of tests written ahead of the implementation.

- Write the failing test first and watch it fail for the reason you expect (the behavior is absent, not a typo or a missing import).
- No self-reported evidence record: ordering inside one Task is not observable, so a written-down RED/GREEN transcript proves nothing and is not part of this skill.
- The acceptance point is **red-capable**: a Code Verifier asks whether this test can catch the defect (mutation / negative leg), not whether an evidence block was pasted.

## Anti-patterns

- **Implementation-coupled** — mocks internal collaborators, tests private methods, or verifies through a side channel (querying the database instead of using the interface). The tell: the test breaks when you refactor but behavior hasn't changed.
- **Tautological** — the assertion recomputes the expected value the way the code does (`expect(add(a, b)).toBe(a + b)`, a snapshot derived by hand the same way, a constant asserted equal to itself), so it passes by construction and can never disagree with the code. Expected values must come from an independent source of truth — a known-good literal, a worked example, the spec.
- **Horizontal slicing** — writing all tests first, then all implementation. Bulk tests verify _imagined_ behavior: you test the _shape_ of things rather than user-facing behavior, the tests go insensitive to real changes, and you commit to test structure before understanding the implementation. Work in **vertical slices** instead — one test → one implementation → repeat, each test a **tracer bullet** that responds to what the last cycle taught you.

## Rules of the loop

- **Red before green.** Write the failing test first, then only enough code to pass it. Don't anticipate future tests or add speculative features.
- **One slice at a time.** One seam, one test, one minimal implementation per cycle.
- **PO binding.** Every test must be traceable to at least one PO ID.

## Refactoring

- **Minor internal cleanup** (rename local variable, extract small helper, inline dead code) may be performed during the loop as long as behavior does not change and all existing tests stay green.
- **Structural refactoring** (rename public API, extract module, change type signatures, migrate callers) is **not** part of the TDD loop. It belongs to a separate explicit Task/Slice dedicated to the refactor — or to an explicit plan that Planner/Architecture forms after loading `codebase-design` on demand. There is no dedicated review-skill route for it.
