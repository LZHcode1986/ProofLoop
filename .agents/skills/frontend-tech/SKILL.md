---
name: frontend-tech
description: Complete the user-confirmed frontend technical handoff and design prototype in tech-spec/frontend.md.
disable-model-invocation: true
---

# frontend-tech

## Mission

Complete the frontend technical handoff between the `tech-spec` backend handoff, Product/Technical Authority, and frontend execution.

Own the frontend-owned sections of `tech-spec/frontend.md` and the user-confirmed design prototype.

Make the artifact sufficient for a downstream Frontend Role to understand frontend scope, user-visible flows, backend bindings, observable states, cross-boundary constraints, and the user-confirmed aesthetic direction without inventing product behavior or backend semantics.

Leave implementation HOW to the downstream Frontend Role.

## Independent user entry (ProofLoop frontend delivery)

This Skill is loaded and started by the USER as part of the independent frontend track. Brain never dispatches, reminds, or reviews it; this work creates no Role, Plan, JIT, Work Packet, lane, CV, Stage Review, or MES fact.

Inputs:

- current `PRD.md`, `tech-spec/architecture.md`, `tech-spec/contracts.md`, `tech-spec/acceptance.md`;
- the `tech-spec`-delivered `## 2. Backend handoff` part of `tech-spec/frontend.md`;
- current frontend/code reality and any existing design-prototype material;
- the user.

Write the frontend-owned sections directly into `tech-spec/frontend.md` and complete the Design prototype with the user. After the user explicitly confirms the completed frontend technical spec and Design prototype, commit under the Commit boundary and give the commit hash to the user for Brain.

### Commit boundary

Commit only `tech-spec/frontend.md` and any design-prototype artifact it references, as one ordinary user-authorized commit on the configured main branch from the main checkout. This ordinary commit is a user-authorized exception to Brain's controlled main-write window; no new lock, gate, or CLI is added.

Before committing, verify the main checkout is on the configured main branch, has no unrelated dirty or staged files, and no Brain-owned main write, merge, or publish is in flight; if you cannot verify clearance, ask the user to confirm the window is free before committing. A collision with a Brain-controlled boundary is caught by its existing fail-closed dirty-baseline and `expected_head` checks.

After committing, give the commit hash to the user. The user gives that commit and explicit confirmation to Brain, which mechanically records the handoff binding for the current `delivery_cycle_id` from the commit's exact blob through `proofloop_frontend_handoff`; Brain reviews no content.

If `git commit` fails (hook, index lock, empty commit, or another Git error), leave the changes in the worktree, report the actual Git state to the user, and do not bypass hooks or force-commit. If the commit succeeds but Brain's `proofloop_frontend_handoff` record is rejected, report the existing error as-is to the user; do not rewrite the binding or amend the commit yourself; wait for the user's decision on the repair window or retry.

**Completion criterion:** the user-confirmed handoff files are committed in one ordinary commit on the configured main branch, the main checkout is clean, and the commit hash is handed to the user for Brain.

## Ownership boundary

`tech-spec` owns the `## 2. Backend handoff` section written at Propose: backend-provided interfaces/contracts and backend-decided effects on the frontend. Preserve it unchanged.

If the `tech-spec` backend handoff part is missing, wrong, or contradicts Authority, record the gap in the Open handoff gaps section and return it to `tech-spec`/Brain.

Own the remaining sections of `tech-spec/frontend.md` and the Design prototype.

Use this decision test for every candidate detail:

> If postponing this decision would force the frontend implementer to invent product behavior, a frontend↔backend boundary, or the user-confirmed aesthetic direction, resolve or expose it here. Otherwise leave it downstream.

Keep these outside this Skill unless an upstream Authority already makes them binding constraints:

- component decomposition;
- React/Vue/Svelte implementation structure;
- client state library or hook choices;
- CSS/Tailwind implementation;
- production styling, typography, color, motion, or polish beyond the user-confirmed Design prototype aesthetic direction;
- task decomposition, sequencing, estimates, and execution planning;
- test implementation;
- new backend route/schema/error definitions.

`contracts.md` remains the canonical source for backend interfaces. `frontend.md` binds frontend behavior to those interfaces; it does not copy or redefine them.

## Authority model

Ground each statement in the strongest applicable source:

| Concern | Source of truth |
|---|---|
| Product scope, user goal, product behavior | `PRD.md` |
| System responsibilities and runtime boundaries | `tech-spec/architecture.md` |
| API/data/error/auth/state interfaces | `tech-spec/contracts.md` |
| Frontend-observable acceptance constraints | `tech-spec/acceptance.md` when relevant |
| Backend handoff content (interfaces, backend effects) | `tech-spec/frontend.md` `## 2. Backend handoff` (tech-spec-owned) |
| Aesthetic direction | user-confirmed Design prototype |
| Existing routes, components, design-system/runtime constraints | current frontend/code reality in brownfield work |

The Design prototype is required when frontend scope exists; complete it with the user per `### 5. Design prototype`.

When sources conflict, preserve their ownership: expose the contradiction or missing decision instead of silently rewriting upstream Authority.

## Core workflow: Ground → Map → Bind → Close → Design prototype → Handoff

### 1. Ground

Read the current Product/Technical Authority and the tech-spec-delivered `## 2. Backend handoff` part of `tech-spec/frontend.md` before drafting frontend structure.

Extract only frontend-relevant facts:

- must-implement user outcomes;
- roles, permissions, and ownership;
- domain objects visible to users;
- relevant runtime/system boundaries;
- backend contracts the frontend may consume;
- frontend-observable acceptance constraints;
- explicit non-goals and forbidden shortcuts.

For brownfield work, inspect only enough current frontend/code reality to establish durable existing constraints that affect handoff. Do not turn this into a repository-wide frontend redesign audit.

If a design prototype exists, use it only for its confirmed aesthetic direction. Do not derive functionality, surfaces, or layout from it.

**Completion criterion:** every fact intended for the frontend-owned sections is traceable to Product/Technical Authority, the tech-spec backend handoff part, the user-confirmed Design prototype (aesthetic direction only), or relevant current code reality; all material conflicts and unknowns are visible.

### 2. Map

Build the smallest user-visible frontend model that covers the product requirement.

Model four things:

- **Surface** — a user-visible page, panel, dialog, workspace, or equivalent surface;
- **Flow** — how a user moves through surfaces to complete a product outcome;
- **Action** — a meaningful user-triggered operation;
- **Read** — backend-derived information a surface must present.

For each surface, identify the user job and primary action when they materially constrain implementation.

Derive structure and flow only from the PRD and Technical Authority. Do not substitute component trees for surfaces or invent screens merely to make the template look complete.

**Completion criterion:** every frontend-facing must-implement outcome is covered by at least one Surface/Flow/Action/Read, and every mapped item is justified by an input source.

### 3. Bind

Bind every backend-dependent Read or Action to canonical Technical Authority.

For each binding, capture only the semantics the frontend consumer must know:

- canonical contract reference;
- user or lifecycle trigger;
- success meaning;
- failure meaning;
- auth/permission behavior;
- ordering, pagination, filtering, search, retry, idempotency, realtime, or consistency semantics only when material to frontend behavior.

Reference the canonical contract; do not duplicate request/response schemas or create a second API definition.

If required backend behavior has no valid contract, record a handoff gap. Do not invent a route, mock response, or schema inside `frontend.md`, and do not edit the tech-spec-owned `## 2. Backend handoff` section.

**Completion criterion:** every backend-dependent frontend behavior has either one canonical contract reference or one explicit unresolved gap; no copied contract becomes a second source of truth.

### 4. Close

Close the user-observable state model from actual flows and contract outcomes.

Derive states from real behavior rather than from a fixed checklist. Typical states may include loading, ready, empty, submitting, success, error, unauthenticated, forbidden, not-found, conflict, stale, or reconnecting only when the product actually has them.

For every material state or transition, define what the user must observe or be able to do. Close cross-boundary semantics that would otherwise force frontend invention, such as:

- which side is authoritative for validation or permissions;
- server-side versus client-side search/filter/order/pagination;
- retry and duplicate-submission safety;
- timestamps, locale, units, and display-relevant normalization;
- upload limits and failure semantics;
- optimistic versus confirmed updates when externally constrained;
- eventual consistency, polling, streaming, or realtime expectations.

**Completion criterion:** every backend outcome that materially changes user-visible behavior has frontend semantics or an explicit gap, and no state exists solely because a template listed it.

### 5. Design prototype

This is a user-confirmed aesthetic stage, not a specification of functionality or layout.

If no user-confirmed design prototype exists, produce a demo and confirm it with the user before completing the handoff. Use whatever tool, format, and process the agent judges best; no specific method, step sequence, or visual style is prescribed. Let the agent produce its strongest aesthetic work and let the user confirm it.

A pre-existing `tech-spec/frontend.md` without a user-confirmed Design prototype (including one that still uses the old `Role` / `Binding interpretation` fields) is incomplete: complete it here and commit a new handoff before `frontend-execute` or `frontend-review` uses it.

The Design prototype carries aesthetic direction only:

- it may express the look, feel, tone, visual character, and what to avoid;
- it does not require specific functionality or a specific layout;
- functionality stays defined by Product/Technical Authority and the frontend scope/flows/state sections;
- visible structure or flow requirements already established by Product/Technical Authority remain binding; other layout, component structure, interaction details, and implementation HOW remain the downstream Frontend Role's choice.

After the user confirms the demo, record the Design prototype section in `tech-spec/frontend.md` using `.agents/contracts/shared/frontend-handoff-template.md`; keep it to the template's minimal fields.

**Completion criterion:** a user-confirmed design prototype exists; its template fields are recorded; the prototype is not treated as a functionality or layout specification.

### 6. Handoff

Read `.agents/contracts/shared/frontend-handoff-template.md` and complete the frontend-owned sections of `tech-spec/frontend.md`; preserve the `## 2. Backend handoff` section unchanged.

Prefer pointers to upstream Authority over copied prose. Include only sections that carry live information for this product.

Keep the artifact at the handoff level:

- frontend scope and user-visible model;
- frontend↔backend bindings;
- observable state semantics;
- cross-boundary constraints;
- user-confirmed Design prototype;
- unresolved gaps.

Stop before task planning, code structure, component architecture, styling, or implementation instructions.

After the user confirms the completed frontend technical spec and Design prototype, commit under the Commit boundary and give the commit hash to the user for Brain.

**Completion criterion:** a downstream Frontend Role can identify what must exist, how user-visible behavior maps to backend Authority, which states matter, which aesthetic direction is confirmed, and which constraints are binding without guessing; all remaining freedom is implementation HOW; the user-confirmed handoff is committed under the Commit boundary and its hash is handed to the user.

## Gap discipline

Ask for clarification only when one unresolved decision blocks a safe handoff and cannot be recovered from current Authority, the tech-spec backend handoff part, design-prototype evidence, or code reality. Ask the smallest question that can close that decision.

If clarification is unavailable, keep the gap explicit. Do not make the document look complete by converting unknowns into assumptions.

A gap is material when the Frontend Role would otherwise need to invent:

- product behavior;
- required surface or flow;
- backend capability;
- permission/error semantics;
- a cross-boundary state transition.

Code-organization choices are not handoff gaps. A missing user-confirmed Design prototype is not left as a guess: complete it with the user before finishing the handoff.

## Output discipline

The artifact template is the single source for `frontend.md` structure:

`.agents/contracts/shared/frontend-handoff-template.md`

Do not duplicate that template in this file.

Write concise, reference-led prose. Omit empty optional sections instead of filling them with generic guidance. The Design prototype section is required when frontend scope exists.

## Completion criteria

`frontend-tech` is complete only when:

- frontend scope is grounded in current Product/Technical Authority and the tech-spec backend handoff part;
- a user-confirmed Design prototype exists with its template fields recorded, constraining aesthetic direction only;
- every backend-dependent frontend behavior is bound to a canonical contract or an explicit gap;
- user-observable async/error/permission states are closed where material;
- cross-boundary constraints are explicit where the frontend must not invent them;
- `tech-spec/frontend.md` contains no duplicate backend contract schema;
- the tech-spec-owned `## 2. Backend handoff` section is unmodified;
- the artifact does not prescribe frontend implementation HOW;
- any unresolved material gap is visible rather than guessed away;
- the user-confirmed completed handoff is committed under the Commit boundary and its hash is handed to the user.
