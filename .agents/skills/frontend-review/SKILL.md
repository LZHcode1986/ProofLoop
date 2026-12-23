---
name: frontend-review
description: Independently review implemented frontend behavior against the frontend handoff and runtime evidence.
disable-model-invocation: true
---

# frontend-review

## Mission

Independently challenge an implemented frontend against its current handoff and observable reality.

Produce evidence-backed findings or a supported pass condition without modifying the implementation.

For ProofLoop frontend review, treat `tech-spec/frontend.md` as the frontend review basis. Follow its canonical refs when exact contract, architecture, acceptance, or cross-boundary semantics matter.

## Independent user entry (ProofLoop frontend review)

This review is started by the USER as an independent read-only track. Brain never dispatches, reminds, or performs the review, and the review creates no Plan / JIT / Work Packet / lane / CV / Stage Review / MES fact.

Bind the exact review basis from the frontend handoff binding Brain presented:

- `delivery_cycle_id` and `tech-spec/frontend.md` at its exact acceptance commit with its blob sha256.
- The review baseline (the configured main branch commit) and the batch HEAD.
- The actual file set recomputed from `git diff <main>...fe/<batch-id>`, not from a hand-written list.

If the handoff binding is absent, stale for another cycle, or its commit / digest cannot be verified, report the review as blocked rather than reviewing unaccepted work. Keep the entire review read-only and return the host's existing verdict form; do not modify code, tests, Authority, plans, or review artifacts.

## Review independence

Build the review lens from Authority and the review snapshot before reading executor conclusions.

Use these sources in this order:

1. authorized review scope and exact implementation snapshot;
2. `tech-spec/frontend.md`;
3. canonical refs named by `frontend.md` when needed;
4. the user-confirmed design prototype referenced by `frontend.md` (aesthetic direction only);
5. incumbent design-system/code reality needed to judge consistency;
6. actual rendered/runtime/code/test evidence;
7. execution-stage evidence only as supporting evidence after independent observation.

Treat implementation evidence as evidence, not Authority.

The user-confirmed design prototype is binding only for the aesthetic direction. It is not a functionality or layout specification; review functionality and flows against Authority and `frontend.md`, and keep any visible structure or flow obligation already established by Authority or `frontend.md` binding. If `frontend.md` lacks a user-confirmed design prototype (including a legacy handoff written before the current template or one still using the old `Role` / `Binding interpretation` fields), return BLOCKED for the handoff; do not review a partial scope or invent a visual brief.

## Core workflow: Ground → Observe → Challenge → Verify → Verdict

### 1. Ground

Reconstruct the intended frontend behavior from current Authority.

Identify for the review scope:

- user job and primary outcome;
- first-read object or information priority when material;
- surfaces, flows, actions, and reads;
- backend bindings and cross-boundary constraints;
- required UI-visible states;
- responsive or accessibility constraints already made explicit;
- user-confirmed design prototype aesthetic direction;
- open handoff gaps that could limit reviewability;
- exact implementation snapshot being reviewed.

Do not use the executor's summary to fill missing Authority.

**Completion criterion:** the reviewer can state what the user must be able to perceive/do, which Authority establishes it, and exactly which implementation snapshot is under review.

### 2. Observe

Inspect the implementation before forming findings.

Prefer direct runtime/rendered evidence when available. Inspect enough states and widths to observe the actual experience, not only the happy-path source code.

Load `references/runtime-evidence.md` when live browser/runtime, screenshots, rendered fixtures, or performance evidence are available or materially required.

Record observable facts before interpretation:

- what appears;
- what can be interacted with;
- what changes after interaction;
- what the runtime/network reports when relevant;
- what happens at representative widths;
- what happens in required non-happy states.

When runtime evidence is unavailable, use the strongest available code/test/render evidence and narrow claims to what that evidence can support.
When the primary path, navigation, or hierarchy changes, independently walk it again from the real entry point. Record `what was clicked → what appears on the next screen → whether the user can act immediately` in the existing review record. An element existing in the DOM/page, a CSS highlight, or the absence of horizontal overflow does not establish where the user lands. If live execution is unavailable, record the item as unverified; passing tests do not substitute for an experience PASS.

**Completion criterion:** the evidence set covers the primary flow plus every material state/viewport needed for the review, or the missing evidence is explicit enough to block the affected conclusion.

### 3. Challenge

Read `references/review-dimensions.md` and challenge every applicable dimension independently.

Design counterexamples rather than checking only declared success paths.

Challenge at least:

- Authority fidelity;
- product legibility and flow;
- state and interaction completeness;
- accessibility and responsive robustness;
- visual coherence and product specificity;
- material runtime/performance quality when the requirement or evidence makes it relevant.

One strong dimension must not mask a failure in another. Do not average quality into a generic score.

Use the user-confirmed design prototype only for aesthetic-direction challenges; do not require layout or functionality conformance to it.

**Completion criterion:** every applicable dimension has been actively challenged with at least one concrete observation, scenario, or counterexample rather than inferred from implementation intent.

### 4. Verify

Turn only supported defects into findings.

Every material finding must contain:

- affected surface/state/viewport;
- observed behavior;
- Authority or quality-floor basis;
- reproducible evidence or stable evidence pointer;
- user-visible consequence;
- a verification condition that would prove the defect resolved.

A finding that rests only on taste, trend, or "make it more modern/premium" language is unsupported.

Separate three cases:

- implementation defect → supported finding;
- missing/contradictory Authority → blocked review or Authority gap, not a design guess;
- optional refinement → note only when the host review format allows non-blocking observations; never elevate it into a material finding.

Read executor evidence at this stage, if provided, to corroborate observations or expose untested areas. It cannot convert an unverified claim into PASS.

Suggested repair direction may describe the observable outcome that needs to change. Do not prescribe mandatory component/CSS/state-management HOW.

**Completion criterion:** every retained finding is reproducible, Authority-grounded or quality-floor-grounded, and has a clear resolution oracle; unsupported taste comments have been removed.

### 5. Verdict

Return the review through the host workflow's review/result schema.

If no host schema exists, use these semantic outcomes:

- **PASS** — all applicable dimensions were independently challenged, evidence was sufficient, and no material finding remains;
- **FINDINGS** — at least one material implementation defect is supported;
- **BLOCKED** — required Authority, runtime evidence, or review snapshot is missing/contradictory enough that a material conclusion cannot be made; a legacy handoff without a user-confirmed design prototype blocks the whole review regardless of scope.

Do not create a new lifecycle, persistence mechanism, route code, or acceptance fact. The host review workflow owns those semantics.

A PASS must bind to the exact reviewed implementation snapshot and evidence basis. Passing tests or executor self-check alone is insufficient.

**Completion criterion:** the returned verdict is supported by the completed dimension challenges and exact snapshot; every non-PASS conclusion includes concrete evidence and affected scope.

## Finding discipline

Prefer a small set of material findings over a long list of taste edits.

A material finding changes at least one of:

- required user outcome;
- contract/state fidelity;
- ability to understand or complete the primary job;
- accessibility of an in-scope interaction;
- responsive preservation of the job;
- fidelity to the user-confirmed aesthetic direction or the incumbent design system;
- a measured performance requirement;
- a quality-floor defect severe enough to make the interface misleading, unusable, or visibly incoherent.

Visual distinctiveness is not an end in itself. Treat generic-looking UI as a finding only when the unsupported default obscures hierarchy, weakens product-specific meaning, contradicts established visual authority, or creates a material usability/consistency defect.

## Read-only boundary

Keep the entire review read-only.

Do not edit code, tests, `tech-spec/frontend.md`, canonical Authority, design artifacts, or accepted plans.

Do not dispatch repair work from this Skill. Return evidence to the host workflow; repair ownership and lifecycle remain external.

## Recheck method

Use bounded recheck only when Authority, review scope, and the meaning of the affected surfaces remain current.

On recheck:

1. reread the finding and current snapshot;
2. inspect the repair diff/effect;
3. rerun the finding's resolution oracle;
4. inspect directly affected neighboring behavior;
5. return the host verdict for that bounded scope.

Require a fresh full review when material Authority, the user-confirmed design prototype, review scope, or reviewed surface intent changes. This is review methodology only; the host lifecycle decides how a fresh reviewer is created.

## Progressive references

- Load `references/review-dimensions.md` for every review.
- Load `references/runtime-evidence.md` when rendered/runtime evidence is available or necessary for the claim.
- Keep source-specific aesthetic rules outside this Skill unless they are actually part of the project's Authority or design system.

## Completion criteria

`frontend-review` is complete only when:

- the review lens was reconstructed independently from frontend Authority;
- the exact implementation snapshot is bound;
- all applicable quality dimensions were challenged without score averaging;
- runtime/rendered claims use evidence appropriate to those claims;
- design-prototype fidelity is limited to the user-confirmed aesthetic direction;
- every material finding is observable, grounded, and verifiable;
- executor evidence remains supporting rather than authoritative;
- the reviewer stayed read-only and returned no mandatory implementation HOW;
- the host workflow, not this Skill, owns lifecycle and durable verdict semantics.
