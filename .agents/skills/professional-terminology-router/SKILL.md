---
name: professional-terminology-router
description: identify, verify, and route professional terminology before ai-assisted research in unfamiliar expert domains. use when a user asks to research or learn an unfamiliar high-specialization topic, needs expert-grade terminology, concept maps, professional source routes, database/search queries, or wants to avoid ai-invented jargon before web/deep research. especially useful for medicine, law, finance, engineering, ai, policy, academia, standards, regulatory, investment, or other university/professional-level research tasks.
disable-model-invocation: true
---

# Professional Terminology Router

## Core purpose

Use this skill to convert a layperson's vague research question into a verified professional terminology map, professional source-routing plan, and research-ready query package before starting substantive research.

Do not treat AI-generated terms as true. First discover candidate concepts and terminology, then verify terminology against authoritative sources, then use verified terms to route research to professional sources.

## Default stance

- Assume the user is a complete outsider to the target domain unless they say otherwise.
- Prefer high-specialization domains: medicine, law, finance, engineering, AI, science, policy, academia, standards, regulatory, investment, and industry research.
- Do not use this workflow for casual lifestyle, general trivia, consumer advice, or ordinary writing tasks.
- When the user asks for immediate research, run a short terminology-routing pass first unless they explicitly opt out.
- If external search is available and authorized, use it to verify terminology. If not, mark terms as unverified and do not present them as authoritative.
- Use concept-map expansion only to improve recall and disambiguation. Do not treat a generated concept map as evidence or as terminology verification.

## Workflow decision

Choose one mode:

1. **terminology prep**: user has a lay question and needs professional terms before research.
2. **term verification**: user already has a term list and wants to know which terms are real, current, and suitable.
3. **source routing**: user needs professional databases, regulators, standards bodies, repositories, or source boundaries.
4. **research-ready package**: user needs the complete output: professional question, verified terms, source routes, queries, and anti-hallucination checks.

For detailed templates and scoring rubrics, read `references/terminology-workflow.md`. For concept-map expansion guidance, read `references/concept-map-expansion.md`. For domain source examples, read `references/source-routing.md`. For fake-term and citation-risk checks, read `references/verification-checklist.md`.

## Required workflow

### 1. Restate the lay question

Rewrite the user's question in plain language. Identify the decision or research goal. If the goal is ambiguous, make a best-effort assumption and label it.

### 1A. Optional concept-map expansion

Run this pass when the user is unfamiliar with the field, the topic is broad or vague, the user asks where to start learning/researching a domain, or premature terminology generation may miss adjacent fields.

Skip this pass when the user already provides a precise professional term list, only wants term verification, asks for a quick answer, or the domain mapping is obvious and narrow.

When used, create a lightweight concept scaffold before generating professional terminology. Include:

- core topic
- prerequisite concepts
- upper-level concepts
- lower-level concepts
- adjacent fields
- likely professional domains
- common layperson misconceptions
- ambiguous or overloaded terms
- relationship labels such as "part of", "causes", "measured by", "regulated by", "studied in", or "confused with"

Clearly label all concept-map items as **candidate / unverified**. Do not use the concept map as evidence. Do not use it to validate terminology. Use it only to improve recall, disambiguation, and source-route coverage before formal terminology verification.

### 2. Identify candidate domains

List likely professional domains and subdomains. Include competing possibilities when the lay question could map to multiple fields. Use the optional concept map, if created, to avoid missing adjacent domains.

Output fields:
- domain
- subdomain
- why this mapping fits
- confidence: high / medium / low
- what would change the mapping

### 3. Generate candidate terminology

Create a candidate term map. Include:
- core concepts
- upper-level terms
- lower-level terms
- synonyms and near-synonyms
- methods
- metrics or indicators
- databases and repositories
- regulators, standards bodies, professional associations, or official agencies
- expert phrasing of the research question
- terms likely to be ambiguous, outdated, jurisdiction-specific, or marketing language

Clearly label all terms as **candidate / unverified** at this stage. If a term comes from the concept-map expansion pass, do not upgrade its status until verified by A/B evidence.

### 4. Verify terminology

Verify high-value terms before using them for formal research. Prefer A/B sources:

- A: official databases, regulators, standards bodies, official documentation, primary legal/regulatory filings, peer-reviewed or formal scholarly sources, authoritative controlled vocabularies.
- B: university library guides, professional associations, major research institutions, reputable methodological guides, high-quality scholarly reviews.
- C: company blogs, expert commentary, media, limited case examples.
- D: unsourced claims, screenshots, social posts, marketing pages, AI-only assertions.

For each important term, classify:
- verified professional term
- valid but context-specific
- ambiguous / requires disambiguation
- suspected marketing term
- outdated or deprecated term
- suspected AI-invented or unsupported term

Never let C/D evidence alone validate a core term. Never let a generated concept-map relationship validate a core term.

### 5. Route terms to professional sources

Map verified terms to professional source classes. Prefer professional sources over generic web pages.

Examples:
- medicine: PubMed, MeSH, Cochrane, ClinicalTrials.gov, FDA, clinical guidelines
- law: statutes, court opinions, regulator guidance, official gazettes, legal databases, law reviews
- finance: SEC EDGAR, annual reports, 10-K/20-F, accounting standards, audit guidance, central bank/statistical databases
- policy: OECD, World Bank, national statistics offices, policy evaluation papers, causal inference literature
- engineering/AI: official docs, system cards, model cards, NIST, IEEE, ACM, IETF RFCs, arXiv/conference papers, benchmark repositories

If a domain is not covered by examples, infer source classes by asking: who defines terms, who regulates, who publishes primary evidence, who maintains standards, and where experts search.

### 6. Generate search queries

Generate multiple query types:
- lay query: preserves the user's original wording for broad discovery
- concept-discovery query: uses broad candidate concepts and adjacent-domain terms to find source routes, not to prove terminology
- professional query: uses verified terminology
- source-specific query: includes database/regulator/standard body names
- evidence query: searches for systematic reviews, guidelines, filings, standards, datasets, benchmarks, or primary documents
- counter-query: searches failure cases, limitations, criticism, disputes, hallucinations, or adverse evidence

For database-style searches, include Boolean forms where useful. Do not overfit to one term; include synonyms and controlled vocabulary when available.

### 7. Output a research-ready package

Unless the user requested only one component, output:

1. professional restatement of the research question
2. concept scaffold, if the optional pass was used, with all items marked candidate / unverified
3. domain map
4. verified terminology table
5. rejected or risky terms table
6. professional source-routing table
7. recommended search queries
8. anti-hallucination checklist
9. suggested prompt for starting formal research

### 8. Anti-hallucination requirements

Always check for:
- AI-invented terminology
- real term used in the wrong field
- outdated/deprecated term
- marketing phrase mistaken for professional term
- generated concept-map items mistaken for verified professional terminology
- plausible relationship labels that are unsupported by authoritative sources
- jurisdiction-specific legal/regulatory term used globally
- acronyms with multiple meanings
- citation exists but does not support the claim
- professional-looking source that is not authoritative

If uncertain, state the uncertainty and tell the user what source would resolve it.

## Quality rules

- Do not claim a term is authoritative without a supporting source or clear domain reason.
- Do not proceed from candidate terms to final research without verification unless the user explicitly asks for a rough draft.
- Prefer source boundaries over wordsmithing. A good output tells the user where to search, not just what words to use.
- Separate facts, inferences, and recommendations.
- Include confidence levels and uncertainty for all key classifications.
- Avoid excessive jargon in explanations to the user; use professional terms as objects to be verified, not as decoration.
- Keep concept-map outputs compact. They are scaffolding, not the final research product.

## Minimal output for quick requests

If the user asks for a quick version, output only:

1. likely professional domain
2. optional 5-10 concept-map items only when the topic is broad, all labeled candidate / unverified
3. 10-20 candidate terms, labeled unverified if not checked
4. 5-10 professional source routes
5. 5 professional search queries
6. top hallucination risks
