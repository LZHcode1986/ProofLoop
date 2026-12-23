---
name: frontend-execute
description: Implement and self-verify authorized frontend behavior from the frontend handoff.
disable-model-invocation: true
---

# frontend-execute

## Mission

Implement the frontend behavior authorized by the current handoff and scope, then return a self-verified implementation for independent review.

For ProofLoop frontend delivery, treat `tech-spec/frontend.md` as the primary frontend handoff. Follow its pointers to canonical Technical Authority when the implementation needs exact contract semantics.

## Independent user entry (ProofLoop frontend delivery)

This Skill is started by the USER as an independent track. Brain never dispatches, reminds, or reviews it, and frontend work never becomes a Plan / JIT / Work Packet / lane / CV / Stage Review / MES fact.

The only entry fact is the handoff binding Brain recorded for the user-confirmed frontend handoff (`proofloop_frontend_handoff`):

- `delivery_cycle_id` and `tech-spec/frontend.md` at its exact acceptance commit with the blob sha256 Brain presented.
- If there is no such binding, the binding belongs to another cycle, or its digest / commit cannot be verified, stop and report the gap. A worktree-only `tech-spec/frontend.md` is not an authorized handoff.
- Work one independently reviewable outcome per batch branch `fe/<batch-id>` in its dedicated worktree (see below).
- Before delivery, bind the batch HEAD, the review baseline (the configured main branch commit), and the actual file set computed by `git diff <main>...fe/<batch-id>`. Never substitute a hand-written file list.

Use current code reality to decide HOW. Do not let implementation convenience change WHAT the handoff requires.

## Dedicated worktree before editing

Start every frontend batch in its own git worktree on branch `fe/<batch-id>`, created from the current main HEAD before the first edit:

- Put the worktree in a sibling directory named `<main-repo-dir>-fe-<batch-id>`, outside the main checkout and outside `.proofloop/worktrees/`.
- Run all edits, dependency installs, builds, and checks from that directory. Keep the main checkout on main and clean; treat it and the framework lane worktrees under `.proofloop/worktrees/` as read-only.
- If the main checkout is dirty, the target directory already exists for another batch, or the branch is already checked out in another worktree, stop and report the gap.
- Verify the handoff binding against the exact `acceptance_commit` + `blob_sha256`. Because the worktree sits outside the repository, its path needs no `.gitignore` entry; the repository's existing ignore rules apply to files inside it.

**Completion criterion:** before any edit, `git rev-parse --show-toplevel` resolves to the dedicated worktree on `fe/<batch-id>`, the main checkout is clean on main, and the handoff binding is verified.

## Authority and freedom

Read the smallest current basis needed for the authorized scope:

1. authorized task/scope from the host workflow;
2. `tech-spec/frontend.md` for frontend scope, flows, backend bindings, UI-visible states, cross-boundary constraints, user-confirmed design prototype (aesthetic direction), and open handoff gaps;
3. canonical refs named by `frontend.md` when exact backend or architecture semantics matter;
4. the user-confirmed design prototype referenced by `frontend.md` (aesthetic direction only);
5. current frontend code, routes, components, design system, tokens, dependencies, tests, and runtime conventions needed to decide implementation HOW.

Use this precedence:

- Product/Technical Authority owns required behavior and system boundaries.
- The user-confirmed design prototype owns the aesthetic direction only; it does not define functionality or layout.
- Current code reality owns project-native implementation conventions unless Authority explicitly requires a change.
- This Skill supplies execution method and quality defaults only where higher authority leaves freedom.

Layout, component structure, interaction details, and implementation HOW remain yours to choose, guided by the user-confirmed aesthetic direction and the incumbent design system. Existing visible structure or flow requirements already established by Product/Technical Authority remain binding; the Design prototype adds aesthetic direction only. If `frontend.md` lacks a user-confirmed design prototype (including a legacy handoff written before the current template or one still using the old `Role` / `Binding interpretation` fields), treat the whole handoff as an unresolved Authority gap and stop before editing rather than inventing an aesthetic direction.

## Core workflow: Ground → Translate → Build → Exercise → Refine → Deliver

### 1. Ground

Read the current handoff, its relevant canonical refs, the authorized mutation scope, and the existing frontend seams before editing.

Identify:

- in-scope surfaces, flows, actions, reads, and UI-visible states;
- backend bindings and cross-boundary constraints;
- the user-confirmed design prototype's aesthetic direction (not a functionality or layout spec);
- open handoff gaps that intersect the current scope;
- existing routes, components, primitives, tokens, data/state patterns, and dependencies that should be reused;
- existing tests and runnable checks that can prove the change.

Treat a material open handoff gap as unresolved Authority, not as implementation freedom. Continue past unrelated gaps, except a missing user-confirmed Design prototype: that makes the whole handoff incomplete for every scope.

**Completion criterion:** every in-scope user-visible behavior has a current Authority basis and an identifiable implementation seam, or the blocking gap is explicitly reported before mutation.

### 2. Translate

Choose the smallest project-native implementation model that realizes the handoff.

Map in-scope behavior to concrete HOW:

- route/surface ownership;
- component boundaries;
- data-fetch and mutation seams;
- local/URL/server/shared state ownership;
- user-visible state transitions;
- responsive behavior;
- accessibility semantics;
- design-system primitives and tokens.

Keep this translation local to the implementation. Do not turn it into a new planning artifact or a second frontend spec.

Read `references/implementation-quality.md` before the first UI edit.

Read `references/visual-quality.md` only when the scope creates or materially reshapes a visual surface, or when meaningful visual direction remains open after reading the user-confirmed design prototype and incumbent design system. A narrow behavior-only patch inside an established surface does not need that reference.

**Completion criterion:** every in-scope requirement has an implementation path that fits the current stack and does not require new product behavior, backend semantics, or unrelated architecture.

### 3. Build

Implement a coherent vertical slice of the authorized frontend behavior.

Preserve existing framework, routing, styling, design-system, data, and test conventions unless a concrete requirement makes them inadequate.

Implement the real contract and real visible states named by the handoff. Keep backend authority on the backend side; client convenience state must not become a competing source of truth.

Build for real content and interaction rather than a static success screenshot.

Prefer reuse and composition over new abstraction. Add a dependency only when the current project cannot satisfy the requirement cleanly with existing capabilities.

**Completion criterion:** all in-scope surfaces/actions/reads and required UI-visible states are implemented against the authorized contracts, with no placeholder behavior standing in for required functionality.

### 4. Exercise

Run the implementation through the user-visible conditions that matter for this scope.

Exercise:

- primary flow and critical branches;
- loading/submitting/empty/error/auth/permission/conflict states that the handoff actually defines;
- realistic short, long, empty, and repeated content where it can change layout or behavior;
- keyboard/focus behavior for interactive surfaces;
- narrow and wide layouts when responsiveness is in scope;
- relevant automated tests, type/build checks, and existing project checks.

Use live browser/runtime evidence when the environment provides it and it materially improves confidence. Tool absence does not authorize inventing runtime results; record the evidence actually available.

Classify failures before editing further:

- implementation defect → repair locally;
- stale or contradictory handoff/contract → report Authority gap;
- unrelated pre-existing failure → preserve evidence and avoid widening scope.

**Completion criterion:** every material in-scope state has been exercised by an available oracle, and every observed failure is either fixed or explicitly classified with evidence.

### 5. Refine

Make one bounded quality pass over the implemented surface.

Refine only observable issues that affect the user's job or the established visual language:

- hierarchy and scanability;
- spacing and alignment;
- content clarity;
- interaction feedback;
- responsive preservation of the primary job;
- visual consistency with the user-confirmed aesthetic direction or incumbent system;
- obvious generated/default-looking choices where Authority left visual freedom.

Keep product-specific simplicity when it already works. Refinement must not become redesign by momentum.

If `references/visual-quality.md` was loaded, apply its rules against the actual implemented surface, not as a preselected aesthetic.

When adding or rearranging a primary work surface, walk the batch's most important user task from the real entry point. At the product-default and minimum supported window sizes, verify the first screen makes clear where the user is, what state they are in, and what to do next. After a triggered navigation or transition, check the landing state without manual pre-scrolling: the first meaningful control is visible, keyboard operation can continue from there, and the user can return directly. If secondary information crowds the first screen, collapse or defer it while keeping the existing color and component system.
**Completion criterion:** no known material usability, consistency, responsiveness, or visual-intent defect remains from the bounded pass; any optional polish is left out of the completion claim.

### 6. Deliver

Run the final scope-appropriate checks and prepare execution evidence for the host workflow or downstream reviewer.

Report:

- changed frontend files;
- implemented surfaces/actions/states;
- canonical contract refs actually exercised;
- commands/tests/runtime checks and actual outcomes;
- user-confirmed design-prototype/design-system fidelity notes when relevant;
- remaining unknowns or blocked gaps;
- known pre-existing failures kept outside scope.

Return implementation evidence, not a review verdict. Independent review owns PASS/FINDINGS or equivalent judgment.

**Completion criterion:** the authorized frontend scope is implemented, the final checks are evidenced, the diff stays inside authorized scope, and no unresolved implementation failure is hidden behind a completion claim.

## Gap discipline

Stop implementation when safe execution would require inventing any of these:

- a missing backend capability or contract;
- product behavior absent from the handoff;
- permission/error semantics that change user outcomes;
- a required surface/flow decision;
- a missing user-confirmed Design prototype (including a legacy handoff with the old `Role` / `Binding interpretation` fields) — blocks the whole handoff before editing.

Use the host workflow's existing blocker/Authority-gap mechanism. This Skill defines no new workflow status or error enum.

Implementation choices such as component structure, state organization, styling technique, or animation library are HOW and remain local unless Authority already constrains them.

## Mutation discipline

Modify only the authorized frontend implementation/test scope.

Treat `tech-spec/frontend.md`, its upstream Technical Authority, accepted plans, and reviewer artifacts as read-only execution inputs unless the host workflow explicitly authorizes an Authority update.

Keep backend contract changes out of this Skill. A required backend change is a handoff gap, not a frontend workaround.

## Progressive references

- Always load `references/implementation-quality.md` before the first frontend edit.
- Load `references/visual-quality.md` only for material visual creation/reshaping or meaningful open visual direction.
- Do not load either reference merely to restate rules already fixed by the user-confirmed design prototype or incumbent design system.

## Completion criteria

`frontend-execute` is complete only when:

- the implementation is grounded in the current frontend handoff and relevant canonical refs;
- project-native stack and code reality determine HOW unless Authority requires otherwise;
- all in-scope frontend behaviors and required UI-visible states are implemented without mocks or invented backend semantics;
- accessibility and responsive behavior are addressed where the surface requires them;
- material flows/states are exercised with real available evidence;
- visual refinement is bounded and product-specific rather than a generic redesign;
- final checks and remaining unknowns are reported;
- the Skill returns execution evidence and does not self-issue the independent review verdict.
