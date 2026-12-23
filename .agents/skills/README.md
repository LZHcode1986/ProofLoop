# Skills Policy

`.agents/skills/` holds reusable procedures in three categories. This file is
the policy index for that directory: it says which category a skill belongs to
and where each kind of fact lives. It is not a process source — role procedure,
orchestration flow, agent lifecycle, and runtime/model/placement configuration each have
one authoritative home, pointed to below.

## Invocation policy

Set `disable-model-invocation: true` when invocation is already owned by Brain routing,
Herdr dispatch, a packet `required_skills` list, an explicit path pointer, or a human
command. These Skills are loaded explicitly and do not spend always-on description
context. Keep model invocation enabled only while autonomous Skill discovery is the
actual entry mechanism; once an explicit routing pointer exists, remove that duplicate
discovery path.

## Role Skill

- Path: `.agents/skills/<role-name>/SKILL.md`.
- Ten canonical roles: `general`, `worker`, `researcher`, `prototype`,
  `planner`, `code-verifier`, `stage-plan-verifier`, `stage-reviewer`, `prd`,
  `tech-spec`.
- One Role Skill is the single source for its role's goal, entry conditions,
  procedure, modes/branches, mutation boundary, forbidden actions, capability
  skills, and completion criteria. A single-role Role Skill is the norm: one per
  canonical role.
- Runtime-neutral: the same canonical Role Skill is shared by Pi and AGY; it is
  selected by Brain and consumed by the Herdr-created role instance.
- Role Agent instances are not defined under `.opencode/` or `.pi/`; the only
  OpenCode host primary is `.opencode/agents/brain.md`, while Pi uses its thin
  host entry (`.pi/extensions/proofloop-mode.ts`). Both host entries point at
  the canonical shared workflow Contract `.agents/contracts/brain/automation/workflow.md`.
- The Brain selects the Flow at the Routing Boundary per
  `.agents/contracts/brain/automation/workflow.md`, uses the active Flow Contract to prepare
  the bounded dispatch/JIT input, and initiates dispatch via Herdr Link configured start.
- Carries no model, runtime, or lifecycle definition — runtime and model configuration
  live in `.agents/agent_config.json` (where dispatch identity maps 1:1 to config key),
  mechanical dispatch order is owned by `.agents/contracts/brain/automation/workflow.md`, and
  ProofLoop lifecycle is owned by `.agents/contracts/brain/automation/agent-lifecycle.md` (see Pointers).

## Capability Skill

Reusable techniques any role may invoke on demand, plus user-selected independent
method tracks (e.g. `breakthrough`). A Capability Skill owns its own procedure and
completion criteria; roles reach for it, they do not copy it.

| Skill | Purpose |
|---|---|
| `test-driven-development` | RED/GREEN/REFACTOR loop and proof profiles |
| `diagnose` | Disciplined debugging loop for reproducible defects |
| `security-and-hardening` | Trust-boundary, input, and secrets review |
| `codebase-design` | Deep module principles and seam identification |
| `writing-for-agents` | Writing documents an agent consumes |
| `handoff` | Compact a conversation into a handoff document |
| `frontend-execute` | Frontend handoff → self-verified production UI implementation |
| `frontend-review` | Independent read-only frontend quality review against handoff and runtime evidence |
| `frontend-tech` | 用户加载的前端独立轨：补全 `tech-spec/frontend.md` 前端技术规范与用户确认的 Design prototype |
| `breakthrough` | 仅由用户明确选择：用小实验比较方向、迭代并交付结构化探索结论 |

## Brain phase capabilities

Brain-owned capability Skills for a process phase — product definition,
architecture, and large-effort wayfinding. The Brain loads them for the active
phase; they define that phase's capability steps and completion, not any single
role's method behavior. Role Skill methods (e.g. `planner`, `worker`) are loaded
only by the dispatched role instance, never by the Brain's own context.

| Skill | Phase |
|---|---|
| `prd-to-tech-design-prep` | Post-PRD technical clarification |
| `wayfinder` | Chart and work a shared map for an oversized effort |

## Brain Flow Contracts

Brain-owned orchestration Contracts for a process flow. Flow Contracts are not Skills:
Brain reads them directly as orchestration Contracts when it routes/dispatches the flow;
Role Agents never load them as Role methods. Role Skills never restate
these contracts.

| Contract | Flow |
|---|---|
| `.agents/contracts/brain/automation/planning.md` | Brain-owned Planning orchestration（candidate boundary / SPV dispatch / acceptance authorization） |
| `.agents/contracts/brain/automation/execute.md` | Stage/Slice lane orchestration、Worker/CV dispatch、candidate publication authorization |
`planner` is the eighth canonical Role Skill（Planning dispatch 的 runtime label）: PLANNING dispatch uses `dispatch_skill=planner`（runtime label `planner`）and loads
`.agents/skills/planner/SKILL.md`；Planning Flow orchestration（candidate boundary / SPV dispatch / acceptance）belongs to `.agents/contracts/brain/automation/planning.md`. All nine other canonical
Role Skills keep their fixed role bindings. The dispatch key for planning is `planner`,
matching its key in `.agents/agent_config.json` (`role_skill == config_agent`).
## Where each fact lives

| Layer | Owns |
|---|---|
| Contract | Semantics, fields, states, error codes |
| Skill | Steps, branches, completion criteria |
| Template | Dispatch packets and schemas |
| Runtime | Mechanical Git boundary close (`proofloop boundary close`) + MES operational facts; no Receipt/admission/Gate/status CLI |
| Brain host entries (`.opencode/agents/brain.md`; `.pi/extensions/proofloop-mode.ts`) | Thin harness loading/routing adaptation only; point at `.agents/contracts/brain/automation/workflow.md`; no Role Agent definitions |

## Pointers, not copies

- Agent lifecycle (`one-shot` / `continuation` / `review-loop` / `recovery` /
  `recall` / `reset`): `.agents/contracts/brain/automation/agent-lifecycle.md`.
- Brain routing workflow (Routing Boundary + Trigger → Flow → Exit) and mechanical dispatch order:
  `.agents/contracts/brain/automation/workflow.md`.
- Herdr Link configured-start configuration (dispatch identity maps 1:1 to config key):
  `.agents/agent_config.json`.

Brain may load Brain capability/phase Skills on demand; Role Skills are loaded only by
dispatched Role instances — never by the Brain's own context — and no `.opencode/` or
`.pi/` role file restates role procedure. Keep each meaning in one place: change a role's
its Role Skill, a runtime/model/placement configuration in `.agents/agent_config.json`, a dispatch rule in `.agents/contracts/brain/automation/workflow.md`, and a lifecycle rule in `.agents/contracts/brain/automation/agent-lifecycle.md`.

用户明确授权并点名的 `breakthrough` 独立探索会话不是角色实例：它只读取 `prototype/SKILL.md` 中明确标出的「独立探索模式」方法节，不成为 `prototype` 角色、不产生正式 Result；Brain 自身的上下文也不因此加载该 Role Skill。
