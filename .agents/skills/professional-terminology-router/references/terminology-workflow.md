# Terminology Workflow Reference

Use this reference when producing a full terminology-routing package.

## Output schema

### Concept scaffold, optional

Use this only when the concept-map expansion pass was run. Keep every item candidate / unverified.

| concept | relationship | connected concept | why it matters | status | risk note |
|---|---|---|---|---|---|

### Domain map

| domain | subdomain | expert framing | why it fits | confidence | disambiguation needed |
|---|---|---|---|---|---|

### Terminology table

| term | type | plain-language meaning | professional use | verification source | evidence level | status | confidence | notes |
|---|---|---|---|---|---|---|---|---|

Term types:
- core concept
- method
- metric
- controlled vocabulary / subject heading
- database / repository
- regulator / authority
- standard / framework
- professional association
- opposing concept / limitation
- acronym
- adjacent-field candidate
- lay misconception candidate

Statuses:
- verified professional term
- valid but context-specific
- ambiguous
- deprecated / outdated
- marketing term
- suspected ai-invented term
- concept-map candidate only
- insufficient evidence

### Risky or rejected terms

| term | risk type | why risky | safer replacement | what source would verify it |
|---|---|---|---|---|

Risk types:
- possible ai invention
- concept-map candidate only
- unsupported relationship
- marketing term
- overbroad term
- wrong field
- jurisdiction-specific
- outdated
- acronym collision
- translation issue

### Source-routing table

| source route | source examples | what it can answer | terms to use | evidence level | caveats |
|---|---|---|---|---|---|

### Query package

| query type | query | intended source class | expected evidence | notes |
|---|---|---|---|---|

Query types:
- broad discovery
- concept discovery
- professional terminology
- controlled vocabulary
- database-specific
- regulator/standard
- primary evidence
- expert review
- counter-evidence
- hallucination/criticism

## Recommended sequence

1. Start with lay restatement.
2. If the topic is broad, unfamiliar, or cross-domain, create a compact concept scaffold and mark all items candidate / unverified.
3. Generate 2-5 possible domain mappings.
4. Generate candidate terminology, but label it unverified.
5. Verify the top 10-30 terms first.
6. Route verified terms to professional sources.
7. Build queries from verified terms and source routes.
8. Reject or quarantine risky terms, including concept-map items that remain unsupported.
9. Produce a formal research-start prompt.

## Professional restatement pattern

Use this structure:

> The user's lay question appears to map to [domain/subdomain]. In professional terms, the research question is likely: [professional phrasing]. The key uncertainty is whether the correct framing is [alternative A] or [alternative B]. Before formal research, verify the following terms and source routes.

When a concept scaffold was used, add:

> The following concept scaffold was used only to improve recall and disambiguation. It is not evidence and should not be treated as verified terminology.

## Formal research-start prompt template

```text
I am researching the following question:
[professional restatement]

User's original wording:
[lay question]

Use these verified professional terms:
[term list]

Prioritize these source routes:
[source routes]

Treat these as exploratory only, not verified terminology:
[concept-map candidates, if any]

Exclude or downgrade:
[generic blogs, marketing pages, unsourced summaries, or risky terms]

For every key claim, provide: source, evidence level, confidence, uncertainty, and strongest counterpoint. Do not use unverified terms as if authoritative. Check whether citations actually support the statements they are attached to.
```
