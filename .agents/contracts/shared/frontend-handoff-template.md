# Frontend Technical Handoff Template

Use this template to complete `tech-spec/frontend.md`.

For a new handoff, `tech-spec` writes only `# Frontend Technical Handoff` and `## 2. Backend handoff`; `frontend-tech` completes the remaining sections. For an existing handoff with its own structure, preserve every existing proofloop entity marker and upstream-referenced section (including its heading), and add missing template content without renumbering or deleting those existing parts. Template section numbers apply to new handoffs; in an existing handoff, identify sections by title and give added sections non-conflicting numbers.

Keep sections conditional: omit a section or row when the project has no live information for it. Prefer canonical references over copied Authority.

# Frontend Technical Handoff

## 1. Basis

### Product / Technical Authority

- Product: `PRD.md#...`
- Architecture: `tech-spec/architecture.md#...`
- Contracts: `tech-spec/contracts.md#...`
- Acceptance: `tech-spec/acceptance.md#...` when relevant

### Design prototype

Required when frontend scope exists. If no user-confirmed design prototype exists, confirm one with the user before completing the handoff.

- Reference: [user-confirmed demo/UI reference — path, link, screenshot, or equivalent]
- Aesthetic direction: [user-confirmed aesthetic requirements: the look/feel the implementation must express, and what to avoid]

This section constrains aesthetic direction only. Functionality is defined by the frontend scope/flows/state sections and their Authority sources; visible structure or flow requirements already established by Product/Technical Authority remain binding; other layout, component structure, interaction details, and implementation HOW remain the frontend executor's choice.

### Brownfield constraints

Include only when existing frontend/code reality materially constrains the handoff.

- [existing route/surface/design-system/runtime constraint] → [evidence]

## 2. Backend handoff

Owner: `tech-spec` (Propose). `frontend-tech` preserves this section unchanged; a missing or wrong backend handoff is an open gap returned to `tech-spec`/Brain.

Backend-provided interfaces and backend-decided effects that constrain frontend behavior. Reference canonical `tech-spec/contracts.md`; do not copy request/response schemas or invent routes.

| Backend capability / effect | Canonical contract ref | Frontend-visible meaning |
|---|---|---|
| [backend capability / effect] | `tech-spec/contracts.md#...` | [success / failure / permission / ordering / consistency, only when material] |

## 3. Frontend scope

| Surface | User job | Primary action / read | Source |
|---|---|---|---|
| [surface] | [what the user is trying to complete] | [action/read] | [PRD/Authority ref] |

A Surface is user-visible product structure, not a component tree.

## 4. User flows

Record only flows that constrain frontend behavior.

### [Flow name]

```text
[entry surface]
  → [user action]
  → [next surface/state]
  → [product outcome]
```

- Source: [Authority ref]
- Critical branch: [only when an alternate/error/permission branch changes the user outcome]

## 5. Backend bindings

| Surface / action / read | Canonical contract ref | Trigger | Success meaning | Failure / permission meaning |
|---|---|---|---|---|
| [item] | `tech-spec/contracts.md#...` | [trigger] | [frontend-visible result] | [frontend-visible result] |

Bind frontend items to the canonical contracts in `tech-spec/contracts.md` (and listed in the Backend handoff section).

Add ordering, pagination, filtering, search, retry, idempotency, realtime, or consistency notes only when they materially constrain the frontend consumer.

Do not copy request/response schemas from `tech-spec/contracts.md`.

## 6. UI-visible state contract

Model states from actual flows and contract outcomes.

| Surface / action | State | Trigger / evidence | Required user-visible behavior |
|---|---|---|---|
| [item] | [state] | [contract outcome or interaction] | [what the user sees/can do] |

Do not add generic loading/empty/error rows when those states do not exist for the surface.

## 7. Cross-boundary constraints

Include only constraints that the frontend must know and must not invent.

| Concern | Binding rule | Authority ref |
|---|---|---|
| [permissions / validation / pagination / time / retry / upload / consistency / etc.] | [rule] | [ref] |

## 8. Open handoff gaps

Omit this section when there are no material gaps.

| Gap | Why it blocks safe handoff | Owner / source needed |
|---|---|---|
| [unknown or contradiction] | [frontend behavior or boundary that cannot be determined] | [PRD / architecture / contracts / user / code evidence] |

Do not resolve a gap by inventing product behavior, backend capability, or mock semantics.
