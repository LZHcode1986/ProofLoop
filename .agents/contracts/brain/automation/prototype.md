# Brain Prototype Dispatch Contract

This contract defines one bounded local technical experiment for Prototype. Prototype validates a question in an isolated worktree; Brain routes the evidence to the current four-stage owner.

## Use when

A technical question requires local validation in an isolated worktree before the current Propose, Planning, Execute, or Review owner can proceed.

Hard Parts are architecture risks owned by `tech-spec/architecture.md`; this contract does not create a separate risk artifact or phase.

## Research continuation

When Prototype returns `TECHNICAL_UNKNOWN / RESEARCH_REQUIRED`, Brain dispatches Researcher as an independent research task (its own `continuation` lifecycle, `.agents/contracts/brain/automation/agent-lifecycle.md` §5.3), validates its result, then continues the original Prototype only if Prototype ID, Hard Part, worktree, Base Ref, Validation Question, current Plan/Authority binding, and snapshot remain current. Otherwise Brain starts recovery/fresh and does not reuse the old dialogue.

## Mutation and transport boundary

- Experiment code stays in the packet-specified `prototype/<hard-part-id>` worktree/branch and does not enter the production branch.
- Prototype does not write PRD, Tech Spec, MES, Git boundary, or another Agent's result; Brain and the current owner absorb validated evidence.
- Prototype does not call Runtime CLI, merge, clean up outside the packet, or dispatch another Agent.
- Prototype checkpoint（`prototype-checkpoint`）使用 canonical Project Root + current prototype `expected_worktree`（`.proofloop/worktrees/prototype-<hard-part-id>`）经同一 mechanical worktree seam / `boundary close` 执行，语义按 `.agents/contracts/brain/automation/commit-boundary.md`；本文件不复制 Slice lifecycle 规则。
- Cross-agent communication uses only Herdr Link. No fallback, retry, or second transport.

## Dispatch token

`prototype_dispatch` 的 `actionToken` 按 `tech-spec/contracts.md#/entities/derivable-action-token-contract` §2.1.7「其余交付链派发」由本次派发自身的可读授权派生（`subject = [delivery_cycle_id, stage_id 或空串, slice_id 或空串]`、`basis = [授权对象的 Git basis, exact ref, 可重读内容 digest]`）；Brain 构造前用 `packages/runtime/src/envelope/dispatch-token.ts` 的只读 `deriveDeliveryChainDispatchActionToken` 取得，同一授权重送得同值。

## Completion criteria

- The experiment answers the one packet question with actual commands and re-readable expected/actual evidence, and states `VALIDATED` or `ASSUMPTION_REJECTED`; unresolved or environment failures use the typed route in `.agents/contracts/brain/shared/prototype.md` §Expected results.
- The complete Result passes the role schema, binding, `actionToken`, and evidence checks and is returned once to Brain.
- `idle`, `done`, `sent`, a model summary, or a successful command without a structured Result is not completion.
