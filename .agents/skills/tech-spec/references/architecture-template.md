# AI Coding Architecture Template

Use this file when creating `tech-spec/architecture.md`.

## 1. Metadata

- Project:
- PRD source:
- Architecture version:
- Date:
- Owner:
- Target implementation scope:
- Status labels used: `confirmed`, `assumed`, `open`, `superseded`

## 2. Product Scope

### Must Implement

- [confirmed] ...

### Explicit Non-Goals

- [confirmed] ...

### Future / Out of Scope

- [confirmed/open] ...

## 3. PRD to Architecture Mapping

| PRD item | Technical implication | Architecture decision needed | Status | Notes |
|---|---|---|---|---|
|  |  |  | confirmed/assumed/open |  |

## 4. Architecture Views

### System Context

- User:
- System:
- External systems:
- Local or cloud boundary:

### Containers

| Container | Responsibility | Technology | Port/path | Persistent state | Notes |
|---|---|---|---|---|---|

### Components

| Component | Responsibility | Does not own | Inputs | Outputs | Dependencies |
|---|---|---|---|---|---|

## 5. Technical Context

- Language/runtime:
- Frameworks:
- Package manager:
- Target platform:
- Dev server ports:
- Backend ports:
- Storage:
- Test runner:
- Build command:
- Start command:
- External dependencies:
- Security/privacy constraints:

## 6. Runtime Flows

For each key flow:

### Flow: [name]

- Trigger:
- Pre-conditions:
- Steps:
- State changes:
- Success result:
- Failure handling:
- Cancel/retry behavior:
- Logs or observability:
- Acceptance evidence:

## 7. Decision Log

| ID | Context | Decision | Consequences | Status |
|---|---|---|---|---|
| ADR-001 |  |  |  | confirmed/assumed/open/superseded |

决定替代关系：被取代的决定保留原始行并标 `superseded`，且必须在该行的 Decision 或 Consequences 中指向取代它的新决定（ADR ID）；原始历史不删除，旧决定不得继续被误认为当前有效设计。

## 8. Open Questions

| Question | Why it matters | Blocking? | Proposed default |
|---|---|---|---|

## 9. Pre-Code Readiness

- [ ] Scope and non-goals are explicit.
- [ ] Critical architecture decisions are labeled.
- [ ] Components have clear owners and boundaries.
- [ ] APIs/events/files/data/state are represented in the contract matrix.
- [ ] Hard parts are registered.
- [ ] Every PRD must-implement item maps to an acceptance check.
