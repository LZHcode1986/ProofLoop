# Concept Map Expansion Reference

Use this reference only when a user is new to a field, the question is broad, or the correct professional domain is uncertain.

## Purpose

Create a compact concept scaffold before terminology verification. The scaffold improves recall, disambiguates adjacent fields, and prevents premature narrowing. It does not validate terminology.

## When to use

Use when:
- the user says they want to learn or research an unfamiliar topic
- the user's wording is casual, broad, or underspecified
- the topic may span multiple domains
- the likely expert vocabulary is unclear
- missing adjacent fields would create research blind spots

Skip when:
- the user supplies a precise professional term list
- the task is only verification of known terms
- the user asks for a quick answer
- the domain and source route are already narrow and obvious

## Output schema

### Concept scaffold

| concept | relationship | connected concept | why it matters | status | risk note |
|---|---|---|---|---|---|

Relationship labels:
- part of
- prerequisite for
- causes
- caused by
- measured by
- regulated by
- studied in
- implemented through
- evaluated by
- confused with
- synonym candidate
- broader than
- narrower than

Status must be one of:
- candidate / unverified
- candidate / ambiguous
- candidate / likely adjacent-field only
- candidate / possible lay misconception

## Required fields

Include only fields useful for the current task:

- core topic
- prerequisite concepts
- upper-level concepts
- lower-level concepts
- adjacent fields
- likely professional domains
- common layperson misconceptions
- ambiguous or overloaded terms
- candidate controlled vocabularies
- candidate source classes

## Guardrails

- Do not present concept-map items as verified professional terms.
- Do not treat relationship labels as causal claims unless verified later.
- Do not use the concept scaffold as a citation source.
- Do not include more than 15-25 items unless the user asks for depth.
- Move only high-value candidate terms into the verification queue.
- Mark low-confidence adjacent fields as exploratory, not recommended.

## Example compact output

```text
Concept scaffold, all candidate / unverified:
- Core topic: [topic]
- Upper-level concepts: [concepts]
- Lower-level concepts: [concepts]
- Adjacent fields: [fields]
- Common confusions: [confusions]
- Candidate source classes: [sources]
```

## Transition to terminology verification

After the scaffold, select candidate terms for verification based on:

1. centrality to the user's research goal
2. likelihood of being a real professional term
3. usefulness for professional databases or source routes
4. risk of ambiguity, outdated usage, or marketing usage
5. potential to change the domain mapping

Only verified or context-qualified terms should be used in formal research queries.
