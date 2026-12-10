/**
 * Evidence binding → trusted relation reconstruction — the ONE relation
 * rebuild owner for both read and write paths (S11-A-T03 / PO-S11-A-10b).
 *
 * This module resolves the explicit closed `evidence_binding` of a NORMAL
 * semantic event into the trusted relation set the write path consumes: the
 * named exact Evidence refs are read ONLY through the T01 exact reader
 * (commit + root-relative path + content SHA-256, scope + trusted-source
 * check), and the read units are rebuilt into deterministic in-memory view
 * envelopes FAMILY-GENERICALLY through the registry's closed adapter surface
 * (`loadFamilyAdapter` → `validate` + `rebuild`) — the family identity and
 * relation semantics come from the family adapter module, never from this
 * owner. Views are NEVER persisted, NEVER written to MES or any new artifact,
 * no current selection, no second relation semantics, no second resolver.
 *
 * Hard constraints (owner: .agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner):
 *  - this module is the ONLY place that maps binding refs → relations/views;
 *  - binding absent → this module is never consulted and MES behavior is
 *    byte-identical (no implicit/default/auto-detect path);
 *  - evidence-bound writes persist ONLY Execute-family facts (execute-only
 *    persistence rule); derived relations stay in memory;
 *  - unknown family / unresolved closed family key / adapter shape mismatch /
 *    unsupported relation → typed no-write (never silent empty views, never
 *    capability inferred from family name / file existence / import inventory).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readEvidenceUnit, type EvidenceReadScope } from './flow-evidence-read';
import { parseEvidenceUnitPath, type EvidenceUnit } from './flow-evidence';
import { foldClosureInequality, resolveFindingFoldDecision, reviewFoldClosureInequality } from './family-review';
import { loadFamilyAdapter } from './family-registry';
import { PLANNING_FAMILY_KEY } from './family-planning';
import { isReviewReportArtifactPath } from './review-report';
import type { MesFactEnvelope } from '../mes/types';

/** Closed `evidence_binding` shape (owner: evidence_binding subfields). */
export const MES_EVIDENCE_BINDING_KEYS = ['evidence_refs', 'subject'] as const;
export const MES_EVIDENCE_REF_KEYS = ['commit', 'path', 'sha256'] as const;
export const MES_EVIDENCE_SUBJECT_KEYS = ['stage_id', 'delivery_cycle_id'] as const;

/** One exact Evidence ref a binding names (commit + root-relative path + content SHA-256). */
export interface MesEvidenceRef {
  readonly commit: string;
  readonly path: string;
  readonly sha256: string;
}

/** The closed explicit binding carried by a NORMAL semantic event (no implicit/default/env switch).
 *  The subject scope is the STAGE-or-delivery + cycle closure (owner:
 *  `evidence_binding_subject_kinds: stage, delivery`): stage-scope bindings
 *  carry `stage_id` + `delivery_cycle_id`, delivery-scope bindings carry only
 *  `delivery_cycle_id`. Both are legal; a cross-kind unit is outside the
 *  closure (typed no-write). */
export interface MesEvidenceBinding {
  readonly evidence_refs: readonly MesEvidenceRef[];
  readonly subject:
    | { readonly stage_id: string; readonly delivery_cycle_id: string }
    | { readonly delivery_cycle_id: string };
}

/** Typed fail-closed binding-shape error (mapped to a typed materialization failure by the caller). */
export class EvidenceBindingError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'EvidenceBindingError';
    this.code = code;
  }
}

/**
 * Closed non-Execute durable fact kinds (flow families that persist ONLY as
 * Git Evidence under an evidence bound): Planning, terminal, HUMAN_REQUIRED.
 * Review-family accepted-stage support facts are covered by the
 * `stage` + accepted-binding rule in `executionFamilyError`.
 */
export const EVIDENCE_NON_EXECUTE_FACT_KINDS: readonly string[] = [
  'planning_verification_result',
  'plan_acceptance',
  'project_ready',
  'human_required_resolution',
] as const;

/**
 * Closed non-Execute EVENT-kind set (owner rule ①, PO-S11-A-07 / §9.1; the
 * S30-B-T01 unique-write switch closes the unbound entry; S33-B-T01 aligns
 * `execute.stage_review` with the owner's outcome + output-fact criterion):
 * the flow families whose FORMAL results persist ONLY as Git Evidence —
 * Planning, Stage Review, Project terminal, HUMAN_REQUIRED. The set is per
 * EVENT, not per fact kind: the Review family's `result` / `finding` durable
 * outputs share fact kinds with the Execute/CV families, so only the event
 * discriminates them. Execute-family events
 * (lane/task-start/task-result/cv/git/finding) keep their writes.
 *
 * `execute.stage_review` is NOT closed by an event-level all-reject rule:
 * `.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner`
 * evidence_binding ③ makes its MES exit depend on outcome + output facts
 * (`PASS` ⇒ no MES write; non-`PASS` ⇒ `result` / `stage` still no MES write
 * and ONLY the operational `finding` may persist after the trusted-view
 * pairing proof). The other three families keep the event-level typed
 * no-write (`binding-mismatch`), before the occupancy predicate and handler.
 */
export const EVIDENCE_NON_EXECUTE_EVENT_KINDS: readonly string[] = [
  'planning.acceptance',
  'execute.stage_review',
  'project.ready',
  'human_required.resolve',
] as const;

/**
 * Fail-closed reason for a non-Execute event under an evidence bound
 * (undefined = Execute family). The materializer applies it event-level to
 * `planning.acceptance` / `project.ready` / `human_required.resolve`; the
 * `execute.stage_review` exit uses the owner's outcome + output-fact
 * discrimination instead (see `mes/semantic-event-review.ts`
 * `resolveStageReviewMesExit`), never this blanket sentence.
 */
export function evidenceBoundNonExecuteEventKindError(eventKind: string): string | undefined {
  if ((EVIDENCE_NON_EXECUTE_EVENT_KINDS as readonly string[]).includes(eventKind)) {
    return `semantic event ${JSON.stringify(eventKind)} is a non-Execute flow family (Planning / Stage Review / Project terminal / HUMAN_REQUIRED) whose formal results persist only as Git Evidence — an evidence-bound write never materializes it through MES`;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(code: string, message: string): never {
  throw new EvidenceBindingError(code, message);
}

const SHA1_RE = /^[a-f0-9]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const STAGE_RE = /^S\d+$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

function assertNoUnknownKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(value)) {
    if (!(allowed as readonly string[]).includes(key)) {
      fail('EVIDENCE.UNKNOWN_FIELD', `unknown ${label} field "${key}"`);
    }
  }
}

/** Canonical root-relative exact Evidence ref identity (deterministic, closed). */
export function evidenceRefIdentity(ref: MesEvidenceRef): string {
  return `${ref.path}@${ref.sha256}`;
}

/**
 * Trusted-source set of a write-path binding = the canonical root-relative
 * paths of the exact refs this binding names. The exact reader separately
 * enforces commit + content SHA-256 per named ref, so the provenance trust
 * check here means: "the read unit declares its sources among the exact refs
 * this binding names". Self-digest circularity is impossible by construction.
 */
export function evidenceBindingTrustedSourceSet(refs: readonly MesEvidenceRef[]): readonly string[] {
  return refs.map((ref) => ref.path);
}

/**
 * Closed `evidence_binding` validation: unknown subfield / malformed ref /
 * non-root-bound path / bad subject → typed no-write (EvidenceBindingError).
 */
export function parseEvidenceBinding(input: unknown): MesEvidenceBinding {
  if (!isRecord(input)) fail('EVIDENCE.INVALID_BINDING', 'evidence_binding must be a closed object');
  assertNoUnknownKeys(input, MES_EVIDENCE_BINDING_KEYS, 'evidence_binding');

  const refsValue = input.evidence_refs;
  if (!Array.isArray(refsValue) || refsValue.length === 0) {
    fail('EVIDENCE.INVALID_BINDING', 'evidence_binding.evidence_refs must be a non-empty array of exact refs');
  }
  const evidenceRefs: MesEvidenceRef[] = [];
  for (let index = 0; index < refsValue.length; index += 1) {
    const raw = refsValue[index];
    if (!isRecord(raw)) fail('EVIDENCE.INVALID_BINDING', `evidence_refs[${index}] must be a closed exact ref object`);
    assertNoUnknownKeys(raw, MES_EVIDENCE_REF_KEYS, `evidence_refs[${index}]`);
    const commit = raw.commit;
    const relPath = raw.path;
    const sha = raw.sha256;
    if (typeof commit !== 'string' || !SHA1_RE.test(commit)) {
      fail('EVIDENCE.INVALID_BINDING', `evidence_refs[${index}].commit must be a 40-char lowercase hex SHA, received ${JSON.stringify(commit)}`);
    }
    if (typeof relPath !== 'string' || relPath.length === 0 || relPath.startsWith('/') || relPath.includes('\\') || CONTROL_CHARS_RE.test(relPath)) {
      fail('EVIDENCE.INVALID_BINDING', `evidence_refs[${index}].path must be a non-empty root-relative path without control characters`);
    }
    const segments = relPath.split('/');
    if (segments.some((segment) => segment === '..' || segment === '.' || segment.length === 0)) {
      fail('EVIDENCE.INVALID_BINDING', `evidence_refs[${index}].path must be a canonical root-relative path`);
    }
    if (typeof sha !== 'string' || !SHA256_RE.test(sha)) {
      fail('EVIDENCE.INVALID_BINDING', `evidence_refs[${index}].sha256 must be a 64-char lowercase hex SHA-256, received ${JSON.stringify(sha)}`);
    }
    evidenceRefs.push({ commit, path: relPath, sha256: sha });
  }

  const subject = input.subject;
  if (!isRecord(subject)) fail('EVIDENCE.INVALID_BINDING', 'evidence_binding.subject must be a closed object');
  assertNoUnknownKeys(subject, MES_EVIDENCE_SUBJECT_KEYS, 'evidence_binding.subject');
  // The subject scope is the STAGE-or-delivery + cycle closure: a legal
  // binding is EITHER stage-scoped (stage_id + delivery_cycle_id) OR
  // delivery-scoped (delivery_cycle_id only). The cycle is always required;
  // a subject with neither shape fails closed typed.
  const cycle = subject.delivery_cycle_id;
  if (typeof cycle !== 'string' || cycle.length === 0 || CONTROL_CHARS_RE.test(cycle)) {
    fail('EVIDENCE.INVALID_BINDING', `evidence_binding.subject.delivery_cycle_id must be a non-empty string without control characters, received ${JSON.stringify(cycle)}`);
  }
  if (subject.stage_id === undefined) {
    return { evidence_refs: evidenceRefs, subject: { delivery_cycle_id: cycle } };
  }
  const stageId = subject.stage_id;
  if (typeof stageId !== 'string' || !STAGE_RE.test(stageId)) {
    fail('EVIDENCE.INVALID_BINDING', `evidence_binding.subject.stage_id must be a canonical stage id (S<digits>), received ${JSON.stringify(stageId)}`);
  }
  return { evidence_refs: evidenceRefs, subject: { stage_id: stageId, delivery_cycle_id: cycle } };
}

/**
 * Execute-only persistence rule (owner rule ①; S30-B-T01 closes the unbound
 * entry): a submitted durable fact must belong to the Execute family for EVERY
 * MES write (bound and unbound alike), not only under an explicit
 * `evidence_binding`. Returns a typed no-write reason for a non-Execute family
 * fact, `undefined` for Execute facts.
 */
export function executionFamilyError(fact: { readonly fact_kind: string; readonly plan_binding?: { readonly binding_stage?: string } }): string | undefined {
  if ((EVIDENCE_NON_EXECUTE_FACT_KINDS as readonly string[]).includes(fact.fact_kind)) {
    return `fact_kind ${fact.fact_kind} is a non-Execute flow family (Planning / terminal / HUMAN_REQUIRED) whose formal result persists only as Git Evidence — an evidence-bound write never persists it to MES`;
  }
  // Review-family accepted-stage support facts (accepted stage results) are
  // also non-Execute: they persist only as Evidence, never through MES.
  if (fact.fact_kind === 'stage' && fact.plan_binding?.binding_stage === 'accepted') {
    return 'fact_kind stage with an accepted binding is a Review-family accepted-stage support whose formal result persists only as Git Evidence — an evidence-bound write never persists it to MES';
  }
  return undefined;
}

/** Deterministic in-memory merge of durable MES facts + evidence-derived views (views sorted by fact_id).
 *  S18-G-T02 (PO-S18-E-01/02/03): identity-only fold over ONE declared closed set
 *  {schema_version, fact_kind, created_by, fact_id} (owner: derived family
 *  family-review.ts). It applies to BOTH carrier pairs that ask the same
 *  "is this the same durable fact?" question:
 *   - durable (MES) vs view: the SAME carrier folds to exactly ONE entry
 *     (Evidence view authoritative, MES copy dropped after the consistency check);
 *   - view vs view (S32-LANDING-F-001): two reconstructed views of the SAME
 *     identity (e.g. two published units differing only in out-of-closure
 *     `git_basis.head`) fold to exactly ONE entry, first-seen view
 *     authoritative — never two carriers of one fact_id, which would make exact
 *     identity resolution ambiguous downstream.
 *  Closure-set inequality (incl. a missing closure field) is a typed
 *  EVIDENCE.INVALID_RELATION fail via this owner's channel — never a silent choice
 *  of one side. Out-of-closure provenance fields (git_basis.* / authority_refs /
 *  plan_binding.* / relation ref fields / durable-only payload) never participate.
 *  S43-R-001: among identity-equal carriers of these Planning relations the
 *  survivor is the OWNER-QUALIFIED one whichever side arrived first — an
 *  unqualified copy may never displace the real source carrier. The closed-set
 *  check above is untouched, so a payload conflict of one identity stays a typed
 *  no-write instead of a silent choice of one side.
 *  views empty returns current unchanged (order and bytes) for a current set that
 *  carries each fact_id once; a repeated identity in current folds the same way.
 *
 *  S33-A-T01: the identity closure above is NOT widened, but for a Review
 *  operational FINDING the family also declares a FIELD layer
 *  (`resolveFindingFoldDecision`): the COMPLETE operational carrier (verifier
 *  verdict / claim / work identity + its original git_basis) survives every
 *  fold direction instead of being displaced by the sparse unit projection, a
 *  same-origin or overlapping-field difference is a typed no-write, and two
 *  sparse carriers never get fields fabricated or assembled. */

/**
 * S33-A-T01 FIELD layer over a pair that already passed the identity closure:
 * returns the carrier that must survive (`undefined` for every non-Finding
 * pair, which keeps the identity-only outcome byte-for-byte) and raises this
 * owner's existing typed no-write channel on a field-layer conflict.
 */
function findingFoldSurvivor(
  left: MesFactEnvelope,
  right: MesFactEnvelope,
  leftLabel: string,
  rightLabel: string,
): MesFactEnvelope | undefined {
  const decision = resolveFindingFoldDecision(left, right, leftLabel, rightLabel);
  if (decision.kind === 'not-finding') return undefined;
  if (decision.kind === 'conflict') {
    fail(
      'EVIDENCE.INVALID_RELATION',
      `fact identity ${JSON.stringify(right.fact_id)} is carried twice with a Review Finding field-layer conflict — ${decision.reason}`,
    );
  }
  return decision.survivor === 'left' ? left : right;
}

/**
 * S43-R-001 (PO-S43-A-03): the identity fold below is first-seen, but the SOURCE
 * PROOF of an owner-derived Planning carrier is an object-identity fact held in
 * this module instance's private `WeakSet` — it is not part of the closed
 * identity set and therefore never reaches a cloned / serialized / caller-built
 * copy of the same `fact_id`. Folding "first-seen wins" alone would let array
 * ORDER decide whether the real carrier survives: an unqualified copy arriving
 * first would take the slot and the genuine carrier would be dropped, silently
 * losing the source qualification that readiness / currentness consume.
 *
 * So when exactly ONE side of an identity-equal pair is owner-qualified, the
 * qualified side is the survivor regardless of order. This narrows NOTHING: the
 * closed-set check runs first and a payload conflict of the same identity is
 * still the original typed no-write (`EVIDENCE.INVALID_RELATION`), never a
 * silent choice of one side. Both sides unqualified (or both qualified) keeps the
 * original first-seen / FIELD-layer outcome byte-for-byte.
 */
function ownerDerivedFoldSurvivor(left: MesFactEnvelope, right: MesFactEnvelope): MesFactEnvelope | undefined {
  const leftQualified = isOwnerDerivedPlanningRelationView(left);
  if (leftQualified === isOwnerDerivedPlanningRelationView(right)) return undefined;
  return leftQualified ? left : right;
}
export function mergeEvidenceViews(current: readonly MesFactEnvelope[], views: readonly MesFactEnvelope[]): readonly MesFactEnvelope[] {
  // Identity fold over the incoming set itself. Consumers that pass an already
  // rebuilt Evidence view set as `current` (the CLI observation path calls
  // `mergeEvidenceViews(views, [])`) rely on the SAME identity rule: two
  // carriers of one fact_id may never survive side by side, so a repeated
  // identity is folded to ONE entry (first-seen carrier authoritative) exactly
  // like the view-vs-view case below.
  const currentById = new Map<string, MesFactEnvelope>();
  const keptCurrent: MesFactEnvelope[] = [];
  for (const fact of current) {
    const prior = currentById.get(fact.fact_id);
    if (prior === undefined) {
      currentById.set(fact.fact_id, fact);
      keptCurrent.push(fact);
      continue;
    }
    const currentInequality = foldClosureInequality(
      prior,
      fact,
      'an earlier carrier of this fact identity',
      'a later carrier of the same fact identity',
    );
    if (currentInequality !== undefined) {
      fail(
        'EVIDENCE.INVALID_RELATION',
        `fact identity ${JSON.stringify(fact.fact_id)} is carried twice by the incoming set with a closed-set difference — ${currentInequality} — same fact_id but different identity bytes, typed no-write`,
      );
    }
    // S33-A-T01 FIELD layer (Review Finding only): the later carrier wins the
    // fold when it is the COMPLETE operational carrier — the sparse projection
    // may never displace it. A same-origin / overlapping-field difference is a
    // typed no-write here instead of a silent choice of one side.
    const currentSurvivor =
      findingFoldSurvivor(
        prior,
        fact,
        'an earlier carrier of this fact identity',
        'a later carrier of the same fact identity',
      ) ?? ownerDerivedFoldSurvivor(prior, fact);
    if (currentSurvivor === fact) {
      currentById.set(fact.fact_id, fact);
      keptCurrent[keptCurrent.indexOf(prior)] = fact;
    }
  }
  if (views.length === 0) return keptCurrent;

  const folded: MesFactEnvelope[] = [];
  const foldedIds = new Set<string>();
  const viewById = new Map<string, MesFactEnvelope>();
  for (const view of views) {
    const durable = currentById.get(view.fact_id);
    if (durable === undefined) {
      // S32-LANDING-F-001: view-vs-view answers the SAME identity question as
      // durable-vs-view — the declared closed set governs both paths, exactly as
      // `appendUnitViews` already does for two published units of one identity.
      // Equal closed set => fold to ONE entry (first-seen view authoritative);
      // closed-set inequality => typed no-write (never a silent choice of one side).
      const prior = viewById.get(view.fact_id);
      if (prior === undefined) {
        folded.push(view);
        viewById.set(view.fact_id, view);
        continue;
      }
      const viewInequality = foldClosureInequality(
        prior,
        view,
        'an earlier Evidence view reconstruction',
        'a later Evidence view reconstruction',
      );
      if (viewInequality !== undefined) {
        fail(
          'EVIDENCE.INVALID_RELATION',
          `two Evidence views reconstruct the SAME fact identity ${JSON.stringify(view.fact_id)} with a closed-set difference — ${viewInequality} — view vs view, same fact_id but different identity bytes, typed no-write`,
        );
      }
      // S33-A-T01 FIELD layer: view vs view answers the SAME field question as
      // durable vs view — a complete operational carrier arriving later must
      // replace the sparse first-seen carrier, never be dropped by it.
      const viewSurvivor =
        findingFoldSurvivor(prior, view, 'an earlier Evidence view reconstruction', 'a later Evidence view reconstruction') ??
        ownerDerivedFoldSurvivor(prior, view);
      if (viewSurvivor === view) {
        viewById.set(view.fact_id, view);
        const priorIndex = folded.indexOf(prior);
        if (priorIndex !== -1) folded[priorIndex] = view;
      }
      continue;
    }
    // Same fact_id across sources: identity-only fold via the derived owner's
    // closed-set declaration (equal => fold; inequality => typed fail).
    const inequality = reviewFoldClosureInequality(durable, view);
    if (inequality !== undefined) {
      fail(
        'EVIDENCE.INVALID_RELATION',
        `fact identity ${JSON.stringify(view.fact_id)} meets across sources with a closed-set difference — ${inequality} — durable MES fact vs Evidence view, same fact_id but different identity bytes, typed no-write`,
      );
    }
    // S33-A-T01 FIELD layer on the durable-vs-view meeting: when the durable
    // fact is the COMPLETE operational Review Finding it survives verbatim (its
    // own git_basis included) instead of being replaced by the sparse view.
    // A repeated identity inside `views` is then folded against the already
    // selected standing carrier, so a later complete carrier still wins.
    const existingIndex = folded.findIndex((fact) => fact.fact_id === view.fact_id);
    const base: MesFactEnvelope = existingIndex === -1 ? durable : folded[existingIndex];
    const survivor =
      findingFoldSurvivor(
        base,
        view,
        existingIndex === -1 ? 'durable MES fact' : 'an earlier merged carrier',
        'Evidence view',
      ) ?? ownerDerivedFoldSurvivor(base, view);
    if (existingIndex === -1) {
      folded.push(survivor === undefined ? view : survivor);
      foldedIds.add(view.fact_id);
    } else if (survivor === view) {
      folded[existingIndex] = view;
    }
  }
  const kept = keptCurrent.filter((fact) => !foldedIds.has(fact.fact_id));
  const merged = [...kept, ...folded];
  merged.sort((a, b) => (a.fact_id < b.fact_id ? -1 : a.fact_id > b.fact_id ? 1 : 0));
  return merged;
}

/**
 * THE ONLY relation/acceptance reconstruction, exposed on TWO entry surfaces
 * that share ONE rebuild core (S11-B-T08 / PO-S11-B-19, PO-S11-B-12b):
 *
 *  - `resolveEvidenceBindingViews(root, binding, authorityRefs)` — the
 *    Git-backed entry: reads each named exact Evidence ref through the exact
 *    reader (commit + root-relative path + content SHA-256 + scope +
 *    trusted-source), then consumes the read units through the shared core;
 *  - `rebuildEvidenceBindingViews(units, binding, authorityRefs)` — the PURE
 *    PROJECTION SURFACE, separated from the Git boundary: consumes ALREADY-READ
 *    unit inputs + the explicit binding alone, so the owner's in-memory view
 *    rebuild is verifiable with unit inputs (no Git, no filesystem).
 *
 * Both entries apply the SAME per-unit core, so this owner contains no second
 * admission/rebuild logic:
 *  - consumption closure (PO-S11-B-19): a unit is consumed ONLY when it is
 *    bound by the binding's explicit exact refs — every
 *    `provenance.source_refs` entry must be within the trusted set the binding
 *    names (`evidenceBindingTrustedSourceSet`). An unbound unit or a malformed
 *    unit is typed no-write BEFORE any relation rebuild or projection; it is
 *    never normalized into an authoritative PVR/PA or accepted generation
 *    (PO-S11-B-12b). The owner never discovers units by directory
 *    enumeration / filename / recency — it consumes exactly what the binding
 *    names (Git entry) or what the caller hands in (pure projection);
 *  - unit/binding subject closure: the unit subject must share the binding
 *    subject's stage-or-delivery + cycle closure (other stage / other cycle →
 *    typed no-write);
 *  - the family adapter is resolved through the registry's closed mapping
 *    (`loadFamilyAdapter`): unknown family, unresolved closed family key or
 *    adapter shape mismatch fail closed typed here — NEVER an inference by
 *    family name / file existence / import inventory and NEVER a silent empty
 *    view set;
 *  - the adapter's `validate` + `rebuild` produce the views: family identity
 *    and relation semantics (including unsupported-relation fail-closed) live
 *    in the adapter module, not in this owner.
 *
 * Views are in-memory only: never persisted, never written back, never selected
 * by recency/insertion order (exact refs only). `authorityRefs` is retained in
 * the signature for write-path call-site compatibility; the adapter owns the
 * envelope shape and provenance.
 */

/** One unit's owner closure + family rebuild (the single shared core). */
function rebuildUnitViews(unit: EvidenceUnit, binding: MesEvidenceBinding): readonly MesFactEnvelope[] {
  // (0) Closed unit input shape: a malformed unit is typed no-write (the pure
  // projection surface receives raw inputs; the Git entry's reader already
  // validated the same closed shape).
  if (!isRecord(unit) || !isRecord((unit as unknown as { provenance?: unknown }).provenance)) {
    fail('EVIDENCE.INVALID_UNIT', 'evidence unit must be a closed object with a provenance record');
  }
  const sourceRefs = ((unit as unknown as { provenance: { source_refs?: unknown } }).provenance).source_refs;
  if (!Array.isArray(sourceRefs)) {
    fail('EVIDENCE.INVALID_PROVENANCE', 'evidence unit provenance.source_refs must be an array (closed provenance shape)');
  }
  // (1) Consumption closure (PO-S11-B-19): only a unit bound by the binding's
  // explicit exact refs is consumed — every declared provenance source must be
  // within the trusted set the binding names. An unbound unit is typed
  // no-write BEFORE any relation rebuild or projection (PO-S11-B-12b).
  const trustedSet = evidenceBindingTrustedSourceSet(binding.evidence_refs);
  for (const sourceRef of sourceRefs) {
    if (typeof sourceRef !== 'string' || !trustedSet.includes(sourceRef)) {
      fail(
        'EVIDENCE.UNTRUSTED_SOURCE',
        `evidence unit provenance source ${JSON.stringify(sourceRef)} is not among the explicit exact refs of this binding — unbound unit, typed no-write before any rebuild/projection`,
      );
    }
  }
  // (2) Unit/binding subject closure: one stage-or-delivery + cycle closure.
  // Membership requires the SAME scope kind: a stage-scope binding contains
  // only stage units of the SAME stage + cycle; a delivery-scope binding
  // contains only delivery units of the SAME cycle. Cross-kind units (stage
  // binding + delivery unit or the reverse) are OUTSIDE the closure — no
  // invented cross-kind containment — typed no-write.
  const subject = (unit as unknown as { subject?: unknown }).subject;
  if (!isRecord(subject) || subject.kind === undefined) {
    fail('EVIDENCE.INVALID_SUBJECT', 'evidence unit must carry a closed subject record');
  }
  const unitSubject = subject as { kind?: unknown; stage_id?: unknown; delivery_cycle_id?: unknown };
  const bindingSubject = binding.subject;
  if (unitSubject.delivery_cycle_id !== bindingSubject.delivery_cycle_id) {
    fail(
      'EVIDENCE.INVALID_BINDING',
      `evidence unit belongs to delivery cycle ${JSON.stringify(unitSubject.delivery_cycle_id)}, outside the binding subject closure cycle ${JSON.stringify(bindingSubject.delivery_cycle_id)}`,
    );
  }
  if ('stage_id' in bindingSubject) {
    if (unitSubject.kind !== 'stage' || unitSubject.stage_id !== bindingSubject.stage_id) {
      fail(
        'EVIDENCE.INVALID_BINDING',
        `evidence unit has subject kind ${unitSubject.kind === 'stage' ? `stage ${JSON.stringify(unitSubject.stage_id)}` : 'delivery'}, outside the stage-scope binding subject closure {stage_id: ${JSON.stringify(bindingSubject.stage_id)}, delivery_cycle_id: ${JSON.stringify(bindingSubject.delivery_cycle_id)}}`,
      );
    }
  } else if (unitSubject.kind !== 'delivery') {
    fail(
      'EVIDENCE.INVALID_BINDING',
      `evidence unit is stage-scoped, outside the delivery-scope binding subject closure {delivery_cycle_id: ${JSON.stringify(bindingSubject.delivery_cycle_id)}}`,
    );
  }
  // (3) Family-generic reconstruction through the registry's closed adapter
  // surface ONLY. loadFamilyAdapter fails closed typed for unknown family /
  // unresolved closed family key / adapter shape mismatch; the adapter's
  // rebuild enforces the family's relation semantics (unsupported relation →
  // typed no-write). No second reconstruction/resolver here.
  const adapter = loadFamilyAdapter((unit as EvidenceUnit).family);
  const rebuilt = adapter.rebuild(adapter.validate(unit));
  // (4) Non-degradation closure (PO-S12-C-01): a bound, adapter-validated unit
  // MUST rebuild a non-empty view set. An adapter that validates a unit and
  // then yields no views (or a non-array) is a silent-degradation attempt and
  // fails closed typed here — the owner never substitutes an empty/partial
  // view set for a unit the family adapter accepted.
  if (!Array.isArray(rebuilt) || rebuilt.length === 0) {
    fail(
      'EVIDENCE.INVALID_RELATION',
      `family adapter for ${JSON.stringify((unit as EvidenceUnit).family)} validated the bound unit but rebuilt no views — the owner never silently degrades to an empty view set`,
    );
  }
  return rebuilt as readonly MesFactEnvelope[];
}

/**
 * S34-A-T01 (PO-S34-A-01) — the PVR source-relationship state of ONE rebuild.
 *
 * A PLANNING acceptance unit rebuilds the PVR envelope it declares from the
 * unit's OWN accepted Plan basis (`family-planning.ts#buildPlanningEnvelopes`),
 * so that envelope is a PA-LOCAL copy: it is derived from the acceptance's own
 * basis and therefore can never stand in for the real, independent verification
 * source. Only a planning unit that rebuilds NO `plan_acceptance` (the published
 * verification / candidate unit) is an INDEPENDENT carrier of the PVR identity
 * it declares.
 *
 * When one rebuild reads BOTH carriers of the SAME PVR identity, the
 * independent carrier governs that identity's verified Git basis: the PA-local
 * copy is folded into it instead of displacing it by input order. The relation
 * verdict therefore never depends on carrier order, and a PA-local pairing can
 * never prove a verified basis the real source did not verify.
 */
interface EvidenceViewRebuild {
  readonly views: MesFactEnvelope[];
  /** PVR fact identities whose authoritative carrier is an independent verification unit. */
  readonly independentVerificationIds: Set<string>;
}

/**
 * (S34 Stage Review FINDINGS repair, F1 residual) The verified candidate basis a
 * `plan_acceptance` actually closes on
 * (`mes/binding.ts#verifyPlanAcceptanceSupport`): the declared result ref (the
 * PVR identity), the verified `git_basis.head`, the binding stage + verdict, the
 * candidate Plan ref, the Plan digest and the delivery cycle.
 *
 * Two independent carriers of ONE PVR identity that disagree on ANY of these
 * dimensions verified two DIFFERENT candidates under the same fact identity, so
 * the identity fold must never elect one of them by input order.
 */
interface VerifiedCandidateIdentity {
  readonly result_ref: string | null;
  readonly head: string | null;
  readonly binding_stage: string | null;
  readonly verdict: string | null;
  readonly candidate_plan_ref: string | null;
  readonly plan_digest: string | null;
  readonly delivery_cycle_id: string | null;
}

const VERIFIED_CANDIDATE_IDENTITY_DIMENSIONS = [
  'result_ref',
  'head',
  'binding_stage',
  'verdict',
  'candidate_plan_ref',
  'plan_digest',
  'delivery_cycle_id',
] as const satisfies readonly (keyof VerifiedCandidateIdentity)[];

function verifiedCandidateIdentity(fact: MesFactEnvelope): VerifiedCandidateIdentity {
  const binding = fact.plan_binding;
  const candidate = binding !== undefined && binding.binding_stage === 'candidate' ? binding : undefined;
  return {
    result_ref: fact.result_ref ?? null,
    head: fact.git_basis?.head ?? null,
    binding_stage: binding?.binding_stage ?? null,
    verdict: candidate?.verdict ?? null,
    candidate_plan_ref: candidate?.candidate_plan_ref ?? null,
    plan_digest: binding?.plan_digest ?? null,
    delivery_cycle_id: binding?.delivery_cycle_id ?? null,
  };
}

/**
 * (S111-A-T01) The PVR identity digest embedded in a Planning fact ref
 * (`mes:fact:planning_verification_result:<sha256>`). `undefined` for any
 * other ref shape — never a guessed digest.
 */
function planningPvrIdentityDigest(ref: string): string | undefined {
  const match = /^mes:fact:planning_verification_result:([a-f0-9]{64})$/.exec(ref);
  return match === null ? undefined : match[1];
}

/**
 * (S111-A-T01) The controlled carrier identity of one PURE-projection unit
 * input (`rebuildEvidenceBindingViews`): the caller supplies already-read units
 * and their binding, so the unit's own published ref is the binding path its
 * provenance names. A unit whose provenance names no binding path keeps
 * `undefined` (the historical PA-local classification — the pure surface never
 * invents a carrier identity).
 */
function projectedCarrierUnitId(unit: EvidenceUnit, binding: MesEvidenceBinding): string | undefined {
  // Malformed units (an unvalidated input on the pure projection surface) never
  // carry a carrier identity here; the family adapter still fails them closed.
  const sourceRefs = (unit as { provenance?: { source_refs?: unknown } }).provenance?.source_refs;
  if (!Array.isArray(sourceRefs)) return undefined;
  const named = new Set(binding.evidence_refs.map((ref) => ref.path));
  for (const source of sourceRefs) {
    if (typeof source !== 'string' || !named.has(source)) continue;
    let parsed;
    try {
      parsed = parseEvidenceUnitPath(source);
    } catch {
      continue;
    }
    if (parsed.family !== unit.family) continue;
    if (JSON.stringify(parsed.subject) !== JSON.stringify(unit.subject)) continue;
    return parsed.unitId;
  }
  return undefined;
}

/**
 * S34-A-T01: the SAME identity question for the PVR source relationship. A
 * derived (PA-local) carrier never displaces the independent source, and an
 * independent source governs the identity wherever it appears in the rebuild.
 * Everything else keeps the existing identity-only fold + FIELD layer.
 *
 * (S34 Stage Review FINDINGS repair, F1) TWO INDEPENDENT carriers — neither a
 * PA-local copy — that declare a DIFFERENT verified CANDIDATE BASIS for ONE PVR
 * identity are genuine multi-source ambiguity, not idempotent provenance: the
 * owner fails closed typed on BOTH entries (the pure projection surface and the
 * Git-backed exact read with its path@sha256 ordering). No sort, insertion
 * order or first-seen carrier may elect the authorizing basis.
 *
 * (F1 residual) The compared candidate identity is exactly the one the support
 * oracle closes a `plan_acceptance` on
 * (`mes/binding.ts#verifyPlanAcceptanceSupport`): the declared result ref, the
 * verified `git_basis.head`, the binding stage + verdict, the candidate Plan
 * ref, the Plan digest and the delivery cycle. A head-only comparison cannot
 * see two carriers that verify the SAME commit but rebuild DIFFERENT candidate
 * Plan refs/digests from their own `basis[0]` — for those the first-seen fold
 * silently decided whether the acceptance was authorizing. Carriers whose
 * candidate identity is COMPLETELY identical stay one idempotent carrier.
 */
function appendUnitViews(
  state: EvidenceViewRebuild,
  unit: EvidenceUnit,
  binding: MesEvidenceBinding,
  carrierUnitId?: string,
): void {
  const rebuilt = rebuildUnitViews(unit, binding);
  // Two PLANNING acceptance carrier shapes exist and are told apart by the
  // unit's own RE-READABLE carrier identity, never by co-location:
  //
  //   - the historical two-carrier generation: the acceptance unit's carrier
  //     identity is the `plan_acceptance`-qualified historical digest, which is
  //     NOT the PVR identity; its declared PVR is a reference to an independent
  //     verification unit and its PA-local copy is never an independent source;
  //   - the NORMAL single-segment unit (S111-A-T01 / contracts §9.1): the unit's
  //     carrier identity IS the PVR identity digest, and the unit itself is the
  //     formal verification carrier — its PVR is authorizing.
  //
  // "The unit contains a PVR + a PA + a support edge" is explicitly NOT the
  // discriminator: a historical PA unit carries exactly that shape too, and its
  // embedded PVR declaration still needs the original independent PVR.
  const acceptanceUnit =
    unit.family === PLANNING_FAMILY_KEY && rebuilt.some((view) => view.fact_kind === 'plan_acceptance');
  for (const view of rebuilt) {
    const verificationCarrier = view.fact_kind === 'planning_verification_result';
    const selfCarried =
      verificationCarrier &&
      acceptanceUnit &&
      carrierUnitId !== undefined &&
      planningPvrIdentityDigest(view.fact_id) === carrierUnitId;
    const independentSource = verificationCarrier && (!acceptanceUnit || selfCarried);
    const prior = state.views.find((existing) => existing.fact_id === view.fact_id);
    if (prior === undefined) {
      state.views.push(view);
      if (independentSource) state.independentVerificationIds.add(view.fact_id);
      continue;
    }
    if (verificationCarrier) {
      const priorIsIndependentSource = state.independentVerificationIds.has(view.fact_id);
      // The PA-local copy never displaces the real independent source.
      if (priorIsIndependentSource && !independentSource) continue;
      // The real independent source governs the identity wherever it appears.
      if (independentSource && !priorIsIndependentSource) {
        state.views[state.views.indexOf(prior)] = view;
        state.independentVerificationIds.add(view.fact_id);
        continue;
      }
      // (S34 Stage Review FINDINGS repair, F1) TWO INDEPENDENT carriers of ONE
      // PVR identity — neither a PA-local copy — that declare DIFFERENT
      // verified Git bases are a REAL multi-source ambiguity: the same fact
      // identity was independently verified at two bases. Folding them would
      // silently authorize whichever basis an input order / path@sha256 sort
      // happened to visit first, so this is a typed no-write instead. Two
      // independent carriers of the SAME verified basis stay one carrier
      // (identity idempotence), which is the pre-existing fold below.
      if (independentSource && priorIsIndependentSource) {
        const priorIdentity = verifiedCandidateIdentity(prior);
        const identity = verifiedCandidateIdentity(view);
        const differences = VERIFIED_CANDIDATE_IDENTITY_DIMENSIONS.filter(
          (dimension) => priorIdentity[dimension] !== identity[dimension],
        );
        if (differences.length > 0) {
          const difference = differences
            .map((dimension) => `${dimension} ${JSON.stringify(priorIdentity[dimension])} vs ${JSON.stringify(identity[dimension])}`)
            .join('; ');
          fail(
            'EVIDENCE.INVALID_RELATION',
            `two INDEPENDENT evidence carriers reconstruct the SAME planning_verification_result identity ${JSON.stringify(view.fact_id)} with a DIFFERENT verified candidate basis (${difference}) — genuine multi-source ambiguity: the authorizing source is never elected by input order / path@sha256 sort / first-seen, typed no-write`,
          );
        }
      }
    }
    const inequality = foldClosureInequality(
      prior,
      view,
      'an earlier named evidence unit reconstruction',
      'a later named evidence unit reconstruction',
    );
    if (inequality !== undefined) {
      fail(
        'EVIDENCE.INVALID_RELATION',
        `two named evidence units reconstruct the SAME fact identity ${JSON.stringify(view.fact_id)} with a closed-set difference — ${inequality} — ambiguous exact resolution (identity-only fold: an out-of-closure provenance difference is idempotent, a closed-set difference is typed no-write)`,
      );
    }
    // S33-A-T01 FIELD layer: a later named unit that rebuilds the COMPLETE
    // operational Review Finding replaces the sparse first-seen carrier.
    const survivor = findingFoldSurvivor(prior, view, 'an earlier named evidence unit reconstruction', 'a later named evidence unit reconstruction');
    if (survivor === view) state.views[state.views.indexOf(prior)] = view;
  }
}

/** Binding-aware provenance decoration + deterministic merge (views sorted by fact_id). */
function finishViews(state: EvidenceViewRebuild, authorityRefs: readonly string[]): MesFactEnvelope[] {
  // (S34-A-T01 / PO-S34-A-01 ①, PO-S34-A-05) A PVR identity carried ONLY by a
  // PA-local copy is NOT an authorizing support: the copy is derived from the
  // acceptance's own accepted Plan basis, so it can never prove that an
  // independent verification source verified that basis. The derived copy is
  // therefore never emitted as the rebuild's authorizing view — the acceptance
  // it belongs to keeps its declared `verification_result_ref`, which no longer
  // resolves inside this trusted set, so the original relation owner classifies
  // it typed non-authorizing (missing source) instead of `relation-valid`.
  //
  // This does NOT delete a real source: a unit that rebuilds no plan_acceptance
  // (the published verification / candidate unit) stays an independent carrier
  // and is emitted verbatim. Callers that legitimately need the PVR submit that
  // real unit alongside the acceptance (PO-S34-A-05 fixture migration); the
  // retained durable PVR/PA pair a consumer already holds is untouched.
  const authorizing = state.views.filter(
    (view) => view.fact_kind !== 'planning_verification_result' || state.independentVerificationIds.has(view.fact_id),
  );
  const decorated = authorizing.map((view) => ({ ...view, authority_refs: [...authorityRefs] }) as MesFactEnvelope);
  return mergeEvidenceViews([], decorated).slice(0) as MesFactEnvelope[];
}
// ============================================================================
// (S43-A-T01 / PO-S43-A-01..08) Owner-derived PLANNING relation read
// qualification — the ONLY unforgeable proof that a Planning relation view came
// out of the Runtime Evidence owner's exact Git-backed read (`{commit,path,sha256}`
// → exact reader → digest / root / scope / trusted-source / family / rebuild).
//
// The marker is deliberately NOT a field: qualification is object identity, and
// The marker is deliberately NOT a field: the guard of the DERIVED relation
// route is object identity — a copy is a different object this owner never
// qualified — never a shape difference. A derived Planning view is never
// persisted: the PVR view stays sparse (no fabricated `work_id` /
// `action_token`), and the PA view only became shape-complete when the durable
// Planning basis narrowed to head-only (S79-A-T01), so shape is not a guard on
// either side.
//
// The durable route's input contract is durable facts — the facts read from the
// MES snapshot — and Planning facts are NOT persistable: planning-owner.md
// planning-acceptance-succession says new PVR/PA are never written as MES
// durable facts, so there is no production writer of a head-only durable
// planning fact. A rebuilt view re-declared as a durable input is therefore
// indistinguishable from a durable fact by shape and is not refused here by
// identity; the owner only judges relation SOURCE (see
// `execute/effective-outcome.ts#assertPlanningRelationSource`).
//
// Retained legacy PVR/PA facts (complete head/branch/worktree basis) stay
// read-only compatible and are accepted under exactly the pre-narrowing rules.
//
// No JSON clone, spread, `structuredClone`, JSON round-trip, non-enumerable copy
// or Symbol copy carries the qualification either way.
// Qualification is:
//   - produced ONLY here, after the Git-backed read + rebuild completed;
//   - bound to the FINAL relation content (deeply frozen), so a consumer can
//     never keep the qualification while changing what it actually reads;
//   - never persisted, never a schema field, never a caller declaration, and
//     never extended to Task / Result / Work / Git / Review carriers;
//   - non-transferable by DATA: an exact re-read reproduces it, while a
//     serialized / cloned / caller-built carrier never does (identity only);
//   - OWNED BY THIS MODULE INSTANCE ONLY: the qualified set is a module-private
//     WeakSet with no `globalThis` slot, no `Symbol.for` sharing and no exported
//     register / mint / write capability. A pre-existing or pre-planted
//     same-name global verifier is never read, never called and never rewritten,
//     so it can neither grant nor withhold qualification here. Another Runtime
//     copy must re-read the same exact refs through its own owner instance to
//     qualify anything in that instance.
// `rebuildEvidenceBindingViews` (pure projection over caller-supplied units) and
// the family adapters keep rebuilding the SAME relations for projection and
// verification, but their output is NOT source-qualified — pure projection
// proves a relation shape, never where the bytes were read from.
// ============================================================================
const OWNER_DERIVED_PLANNING_RELATION_KINDS: readonly string[] = [
  'planning_verification_result',
  'plan_acceptance',
];

/**
 * (S43-A-T01 / Binding-closure "owner-derived 内存载体的来源资格") The qualified
 * Planning carriers of THIS module instance.
 *
 * A `WeakSet` is exactly the required shape: qualification is an object-identity
 * fact (the read returns the very objects it froze and every clone is a different
 * object), so a membership test is the whole proof. It is module-private on
 * purpose — no `globalThis` slot, no `Symbol.for` key and no exported handle —
 * so no caller, no second module instance and no pre-planted same-name global
 * can mint, extend, read or clear it. Nothing survives the process: a restart
 * must re-read the exact `{commit,path,sha256}` sources instead of resurrecting a
 * stale success.
 */
const ownerDerivedPlanningRelations = new WeakSet<object>();

/** Is `factKind` one of the Planning relation kinds this boundary covers? */
export function isPlanningRelationFactKind(factKind: unknown): boolean {
  return typeof factKind === 'string' && OWNER_DERIVED_PLANNING_RELATION_KINDS.includes(factKind);
}

/** Deep-freeze the relation content in place (cycle-safe; arrays included). */
function freezeRelationContent<T>(value: T, seen: WeakSet<object> = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const asObject = value as unknown as object;
  if (seen.has(asObject)) return value;
  seen.add(asObject);
  const asRecord = value as unknown as Record<string, unknown>;
  for (const key of Object.keys(asRecord)) freezeRelationContent(asRecord[key], seen);
  return Object.freeze(value) as T;
}

/**
 * The SINGLE write point: register + freeze the Planning relations the Git-backed
 * read just produced. Only `resolveEvidenceBindingViews` calls this, after the
 * exact reader, the digest / root / scope / trusted-source / family checks and
 * the shared rebuild core all completed.
 */
function qualifyOwnerDerivedPlanningRelations(views: MesFactEnvelope[]): MesFactEnvelope[] {
  for (const view of views) {
    if (!isPlanningRelationFactKind(view.fact_kind)) continue;
    ownerDerivedPlanningRelations.add(freezeRelationContent(view));
  }
  return views;
}

/**
 * The closed read-only question every consumer of a Planning relation must ask:
 * is THIS exact object one the owner qualified after its Git-backed read?
 *
 * Identity in this module instance's private set only — never field equality,
 * never a boolean / Symbol / `derivedRelations` self-declaration, never a global
 * slot, and there is no mint / register entry a caller could reach.
 */
export function isOwnerDerivedPlanningRelationView(fact: unknown): boolean {
  if (fact === null || typeof fact !== 'object') return false;
  if (!ownerDerivedPlanningRelations.has(fact)) return false;
  return isPlanningRelationFactKind((fact as { readonly fact_kind?: unknown }).fact_kind);
}


/** Git-backed entry: read each named exact Evidence ref through the exact reader, then the shared core. */
export function resolveEvidenceBindingViews(
  root: string,
  binding: MesEvidenceBinding,
  authorityRefs: readonly string[],
): MesFactEnvelope[] {
  // Deterministic processing order over the named exact refs. The SAME exact
  // ref (commit + path + sha256) named twice is ONE source, never two carriers:
  // after the S111 single-unit cutover one unit is the PVR AND the PA carrier,
  // so a caller listing it under both roles must not manufacture an identity
  // duplicate that the succession resolver would read as two tips.
  const uniqueRefs = new Map<string, MesEvidenceRef>();
  for (const ref of binding.evidence_refs) uniqueRefs.set(`${ref.commit}@${evidenceRefIdentity(ref)}`, ref);
  const refs = [...uniqueRefs.values()].sort((a, b) => (evidenceRefIdentity(a) < evidenceRefIdentity(b) ? -1 : 1));
  const rebuild: EvidenceViewRebuild = { views: [], independentVerificationIds: new Set<string>() };

  for (const ref of refs) {
    const parsedPath = parseEvidenceUnitPath(ref.path);
    const readScope: EvidenceReadScope =
      parsedPath.subject.kind === 'delivery'
        ? { kind: 'delivery', delivery_cycle_id: parsedPath.subject.delivery_cycle_id }
        : { kind: 'stage', stage_id: parsedPath.subject.stage_id, delivery_cycle_id: parsedPath.subject.delivery_cycle_id };
    const unit: EvidenceUnit = readEvidenceUnit(root, {
      commit: ref.commit,
      path: ref.path,
      sha256: ref.sha256,
      scope: readScope,
      trusted_source_refs: evidenceBindingTrustedSourceSet(refs),
    });
    appendUnitViews(rebuild, unit, binding, parsedPath.unitId);
  }

  // (S43-A-T01) The exact read + rebuild completed: the returned Planning
  // relations are the ONLY source-qualified carriers in this process.
  return qualifyOwnerDerivedPlanningRelations(finishViews(rebuild, authorityRefs));
}

/** Pure projection surface (S11-B-T08 / PO-S11-B-19): the SAME shared rebuild core on ALREADY-READ unit inputs — separated from the Git boundary. */
export function rebuildEvidenceBindingViews(
  units: readonly EvidenceUnit[],
  binding: MesEvidenceBinding,
  authorityRefs: readonly string[],
): MesFactEnvelope[] {
  // Non-degradation closure (PO-S12-C-01): a binding always names at least one
  // exact ref (`parseEvidenceBinding` rejects an empty `evidence_refs`), so an
  // empty unit input can never legitimately reconstruct that binding — it is a
  // silent-empty request and fails closed typed instead of returning `[]`.
  if (units.length === 0) {
    fail(
      'EVIDENCE.INVALID_BINDING',
      `evidence binding names ${binding.evidence_refs.length} exact ref(s) but no unit inputs were supplied — the owner never returns a silently empty view set`,
    );
  }
  const rebuild: EvidenceViewRebuild = { views: [], independentVerificationIds: new Set<string>() };
  for (const unit of units) {
    appendUnitViews(rebuild, unit, binding, projectedCarrierUnitId(unit, binding));
  }
  // (S43-A-T01 / PO-S43-A-03) Projection only: the SAME relations, but NOT
  // source-qualified — caller-supplied unit inputs prove a relation shape, never
  // that the exact `{commit,path,sha256}` bytes were read by the owner above.
  return finishViews(rebuild, authorityRefs);
}

// ============================================================================
// (S29-A-T02 / PO-S29-A-03..06) Cross-source existing-occupancy admission.
//
// ONE shared occupancy predicate consumed by BOTH durable write entries:
//   - mes/materialize.ts (MES side): checks the OTHER side — the controlled
//     Evidence layout of the write's stage/cycle — for a published unit whose
//     rebuilt durable fact identities intersect the to-be-written facts;
//   - evidence/flow-evidence-publish.ts#writeCommitVerifyUnit (Evidence side):
//     checks the OTHER side — the MES durable snapshot facts PRE-READ by the
//     caller through the existing readMesSnapshotFacts seam (never imported
//     here) — for the same fact identities.
//
// The comparison is by OUTPUT FACT IDENTITY (fact_id), never by family name,
// layout path or result kind: the identity bytes are the same replay-identity
// the original producers derive (e.g. `mes:fact:planning_verification_result:<digest>`),
// so a same-identity fact on the other side is the SAME formal result being
// written a second time through a second store — typed no-write.
//
// Three situations per side (PO-S29-A-05):
//   A. the other side's storage genuinely does not exist → pass (the canonical
//      root has no Evidence store; the isolated root has no MES store — those
//      governance positives stay unchanged);
//   B. the other side exists and the identity hits → conflict (typed);
//   C. the other side exists but is unreadable / corrupt → fail-closed
//      unreadable (NEVER fail-open, NEVER `catch → []`: absence and
//      unreadability are kept distinct — the publisher's private
//      `listPublishedUnitPaths` catch→[] must NOT be copied here).
//
// KNOWN EDGE (HR, must be kept as a named note, not written as a universal
// (b) proof): the human_required_resolution identity does NOT embed the
// delivery cycle — it is digest(sourceFindingRef, sourceDispositionRef,
// resolutionKind[, fresh PA]). If the same source-ref tuple recurs across
// cycles, this guard can hit while the S27 same-request-scope gate does not
// (guard hit, S27 miss). No legal producer constructs that today (a source
// disposition is single-cycle bound); do not generalize this edge into a
// universal matrix claim.
//
// NON-ATOMICITY (stated next to the guard, PO-S29-A-03):
// 本检查跨存储非原子，原子性由 ⑤ 的单写 owner 闭合
// (this check is a cross-store SEQUENTIAL admission, NOT a cross-store atomic
// uniqueness guarantee. MES lock and Git transaction are independent: both
// stores can be empty and each side can pass its own check before the other
// commits (TOCTOU). Atomicity is closed ONLY by the ⑤ single-write-owner
// handover; this guard never replaces it and never pretends to.)
//
// Scope note (also fixed verbatim in the T02 tests):
// 真实 Flow 仍走 MES writer；本 Stage 只建 Evidence 路由与双写准入，未切换写 owner
// (the REAL Flow still writes through the MES writer today; this Stage only
// builds the Evidence route and the bidirectional existing-occupancy
// admission — the write owner is NOT switched: ④ done ≠ ⑤). Do not read §④ as
// an already-switched write owner.
// ============================================================================

/**
 * (S33-B-T01 / PO-S33-B-01, PO-S33-B-06) The NARROW occupancy authorization
 * context the ONE materializer hands to the shared predicate for a legal
 * `execute.stage_review` non-`PASS` operational Finding.
 *
 * The owner rule (.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner
 * evidence_binding ④「跨源占用的适用边界」) exempts exactly that Finding from the
 * cross-source occupancy hit its own declared (already published) Review unit
 * necessarily produces: the unit is the SAME Review identity's second carrier
 * (formal result) with ONE persistence owner, not a second writer of a formal
 * result. The exemption is IN-MEMORY ONLY — never persisted, never a second
 * durable declaration — and it is produced by the Review exit discrimination
 * (the pairing proof over the reconstructed trusted views), not by this
 * predicate.
 *
 * The predicate still scans the other side; only the declared operational
 * Finding identity of THIS Review is skipped. `result` / `stage`, other
 * families and other stage/cycle scopes stay fully guarded.
 */
export interface CrossSourceOccupancyExemption {
  readonly family: 'execute.stage_review';
  readonly outcome: 'FINDINGS' | 'BLOCKED';
  readonly reviewIdentity: string;
  readonly findingFactId: string;
}

/** Which other side the predicate checks (caller supplies the direction). */
export type CrossSourceOccupancyOtherSide =
  | { readonly side: 'evidence'; readonly exemption?: CrossSourceOccupancyExemption }
  | { readonly side: 'mes'; readonly facts: readonly MesFactEnvelope[] };

/** Typed verdict of the shared occupancy predicate. */
export type CrossSourceOccupancyVerdict =
  | { readonly kind: 'pass' }
  | { readonly kind: 'conflict'; readonly factId: string }
  | { readonly kind: 'unreadable'; readonly reason: string };

/** One controlled Evidence layout scope derived from the to-be-written facts. */
interface OccupancyScope {
  readonly dirPrefix: string;
  readonly scope: EvidenceReadScope;
}

const OCCUPANCY_STAGE_RE = /^S\d+$/;
const OCCUPANCY_CYCLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

/**
 * Derive the constrained scan scopes from the to-be-written durable facts:
 * stage-scoped facts (planning / review / HR) scan their stage evidence dir,
 * `project_ready` scans the delivery terminal layout. The scan is bounded by
 * THIS event's stage/cycle/output relations — never a whole-history cold scan,
 * never a current pointer. Facts without a canonical stage/cycle contribute no
 * scope (Execute facts are not scanned by the guarded entries anyway).
 */
function occupancyScopesOf(facts: readonly MesFactEnvelope[]): OccupancyScope[] {
  const seen = new Set<string>();
  const scopes: OccupancyScope[] = [];
  const add = (dirPrefix: string, scope: EvidenceReadScope): void => {
    if (seen.has(dirPrefix)) return;
    seen.add(dirPrefix);
    scopes.push({ dirPrefix, scope });
  };
  for (const fact of facts) {
    if (fact.fact_kind === 'project_ready') {
      const cycle = typeof fact.delivery_cycle_id === 'string' ? fact.delivery_cycle_id : '';
      if (OCCUPANCY_CYCLE_RE.test(cycle)) {
        add(`delivery/evidence/${cycle}/project-ready`, { kind: 'delivery', delivery_cycle_id: cycle });
      }
      continue;
    }
    const binding = fact.plan_binding as { delivery_cycle_id?: unknown } | undefined;
    const cycle = typeof binding?.delivery_cycle_id === 'string' ? binding.delivery_cycle_id : '';
    const scope = fact.scope as { stage_id?: unknown } | undefined;
    const stage = typeof scope?.stage_id === 'string' ? scope.stage_id : '';
    if (!OCCUPANCY_STAGE_RE.test(stage) || !OCCUPANCY_CYCLE_RE.test(cycle)) continue;
    add(`delivery/stages/${stage}/evidence/${cycle}`, { kind: 'stage', stage_id: stage, delivery_cycle_id: cycle });
  }
  return scopes;
}

/** Exact blob read at HEAD:path (a git read failure is a fail-closed C). */
function gitReadBlob(root: string, head: string, relative: string): Buffer {
  return execFileSync('git', ['cat-file', '-p', `${head}:${relative}`], {
    cwd: root,
    encoding: 'buffer',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * Scan the controlled Evidence layout of one scope and collect every rebuilt
 * durable fact identity. Each published unit is read through the EXISTING
 * exact reader (digest + closed unit + path/content consistency + scope) and
 * owner. An unreadable / out-of-layout / owner-rejected unit is a fail-closed C
 * (never a silently skipped unit). The `trusted_source_refs` passed to the
 * exact reader are the unit's OWN declared provenance refs (union its own
 * controlled path, see `declaredSourceRefs` below): the occupancy scan only
 * asks CONTENT — "can the family owner rebuild identities from this unit?" —
 * source authenticity is the CONSUMER read's job, held by the
 * flow-evidence-read.ts exact reader at its own call sites. Passing the
 * declared refs here is to keep that trust gate OUT of occupancy
 * adjudication, NOT to claim those refs are trusted.
 * adjudication, NOT to claim those refs are trusted.
 */

/**
 * The unit's OWN declared provenance refs (union its own controlled path).
 * Occupancy needs the unit to be readable as a legal unit so its identities
 * can be rebuilt; the provenance shape (closed producer_role, non-empty
 * string refs) is still validated by the existing validators. A blob that is
 * not JSON, or whose provenance does not declare a string-array, falls back
 * to the controlled path alone — the unit then either still reads (real
 * producers always declare their own path) or fails closed in the exact
 * reader. This NEVER grants trust: the consumer read's trust gate is held by
 * flow-evidence-read.ts at its own call sites.
 */
function declaredSourceRefs(blob: Buffer, relative: string): string[] {
  try {
    const parsed = JSON.parse(blob.toString('utf8')) as { provenance?: { source_refs?: unknown } };
    const refs = parsed.provenance?.source_refs;
    if (Array.isArray(refs)) {
      const cleaned = refs.filter((ref): ref is string => typeof ref === 'string' && ref.length > 0);
      return [...new Set([relative, ...cleaned])];
    }
  } catch {
    // A blob that is not even JSON stays on the fail-closed path in the exact reader.
  }
  return [relative];
}

// ---------------------------------------------------------------------------
// Controlled archive location of published units (S39-A-T01 / PO-S39-A-01/06/07)
// ---------------------------------------------------------------------------

/**
 * The controlled archive root (`delivery/archive/`, WITH its trailing slash).
 * ONE declaration: the archive resolver and the cycle-scoped provenance discovery
 * read (S100-A-T02) read exactly the same prefix.
 */
export const ARCHIVE_LAYOUT_PREFIX = 'delivery/archive/';
const STAGE_LAYOUT_PREFIX = 'delivery/stages/';
/** EXACTLY the artifact-archive boundary's closed cycle-key path segment rule. */
const ARCHIVE_CYCLE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ARCHIVE_STAGE_DIR_RE = /^S\d+$/;

/**
 * One published unit found at its controlled ARCHIVE position, together with the
 * ORIGINAL exact ref the exact reader owns.
 *
 * The P5 archive is a pure rename of the COMPLETE Stage directory:
 * `delivery/stages/<stage>/<relative>` becomes
 * `delivery/archive/<trusted-cycle-key>/<stage>/<relative>` in ONE
 * `artifact-archive` commit, blob and mode preserved. A consumer therefore
 * never reads "the archive layout" as an evidence layout of its own: the
 * archived position is only used to LOCATE the unit and to prove the pure-rename
 * handoff (same relative suffix, same blob, same mode, reachable pre-image). The
 * unit itself is then read at its ORIGINAL stage-local path at the archive's
 * parent commit — an exact ref the original reader/relation owner already owns,
 * so no reader learns a second layout and no path is string-rewritten into a
 * shape the owners do not validate.
 *
 * The `archive cycle-key` segment is validated as a closed canonical path
 * segment but is NEVER equated with the unit's `delivery_cycle_id`: the unit's
 * own subject is read out of the unit content/path by the original reader.
 */
export interface ArchivedUnitLocation {
  /** Root-relative ARCHIVED path whose blob is present at the read head. */
  readonly archivedPath: string;
  /** Root-relative ORIGINAL stage-local path the exact reader owns. */
  readonly originalPath: string;
  /** Commit reachable from the read head at which `originalPath` carried the SAME blob + mode. */
  readonly originalCommit: string;
  /** Blob object id the archived tree carries at the read head. */
  readonly blob: string;
  /** File mode the archived tree carries at the read head. */
  readonly mode: string;
}

export type ArchivedUnitLocationResult =
  | { readonly ok: true; readonly locations: readonly ArchivedUnitLocation[] }
  | {
      readonly ok: false;
      readonly reason: string;
      /**
       * `true` only when the CONTROLLED ARCHIVE LAYOUT ITSELF is not enumerable
       * at the read head (a broken Git read, not a damaged archive entry). A
       * non-strict first-generation caller may keep its historical empty answer
       * for that case only; every archive-integrity refusal is always surfaced.
       */
      readonly unreadable?: true;
    };

function archiveLocationFail(reason: string): ArchivedUnitLocationResult {
  return { ok: false, reason };
}

/** The archive layout itself is unreadable at the read head (never damage). */
function archiveLayoutUnreadable(reason: string): ArchivedUnitLocationResult {
  return { ok: false, reason, unreadable: true };
}

/**
 * Locate the archived positions of the published units one read scope needs.
 *
 * `dirPrefix` is the RETENTION layout prefix the caller already enumerated
 * (`delivery/stages/<stage>/...`); `retainedPaths` is what that enumeration
 * found at the read head. Both the retained and the archived position of one
 * unit are the SAME controlled source at two physical locations — never two
 * alternative sources — so a unit carried at both (or at two archive positions)
 * is a typed no-write, never a silent choice.
 *
 * Only entries whose ORIGINAL path falls inside `dirPrefix` participate: an
 * unrelated archived Stage / cycle / family is never read, rebuilt or entered
 * into the relation set (bounded selection, PO-S39-A-07).
 */
/** One `git ls-tree -z <rev> -- <pathspec>` read, as raw `<mode> <type> <oid>\t<path>` entries. */
function lsTreeEntries(root: string, rev: string, pathspec: string): string[] {
  return execFileSync('git', ['ls-tree', '-z', rev, '--', pathspec], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
    .toString()
    .split('\u0000')
    .filter((entry) => entry.length > 0);
}

/** One recursive `git ls-tree -r -z <rev> -- <pathspec>` read as a path → `<mode> <blob>` map. */
function tryLsTreeMap(
  root: string,
  rev: string,
  pathspec: string,
): { readonly ok: true; readonly map: Map<string, { readonly mode: string; readonly blob: string }> } | { readonly ok: false; readonly reason: string } {
  let raw: string[];
  try {
    raw = execFileSync('git', ['ls-tree', '-r', '-z', rev, '--', pathspec], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
      .toString()
      .split('\u0000')
      .filter((entry) => entry.length > 0);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  const map = new Map<string, { readonly mode: string; readonly blob: string }>();
  for (const entry of raw) {
    const tab = entry.indexOf('\t');
    const meta = tab > 0 ? entry.slice(0, tab).split(' ') : [];
    if (meta.length !== 3) {
      return { ok: false, reason: `the Git tree entry ${JSON.stringify(entry)} of ${rev} is not a closed tree entry` };
    }
    map.set(entry.slice(tab + 1), { mode: meta[0], blob: meta[2] });
  }
  return { ok: true, map };
}

/**
 * (S49-A-T01 / PO-S49-A-04/07) THE archive-position mapping — the single owner the
 * three consumers share (reader, publish guard, Review-path predicate): one
 * archive-relative path is read under EXACTLY TWO closed prefixes of its Stage,
 *
 *  · retained `<cycle-key>/<stage>/<stage-relative>` — readable history, and the
 *    reading a cycle key literally equal to the Stage id resolves to;
 *  · current  `<stage>/<stage-relative>`            — the controlled archive target.
 *
 * The retained prefix wins for `<stage>/<stage>/<relative>` (the collision leg),
 * so a segment's SHAPE is never the discriminator and no layout is silently
 * preferred. Uniqueness over the whole candidate set is `resolveArchivedUnitLocations`'
 * job; this function only maps ONE path.
 */
export function mapArchivedStagePath(
  archiveRelativePath: string,
  stage: string,
): { readonly prefix: string; readonly stageRelative: string } | undefined {
  const segments = archiveRelativePath.split('/');
  if (segments.length >= 3 && segments[1] === stage) {
    return { prefix: `${segments[0]}/${stage}`, stageRelative: segments.slice(2).join('/') };
  }
  if (segments.length >= 2 && segments[0] === stage) {
    return { prefix: stage, stageRelative: segments.slice(1).join('/') };
  }
  return undefined;
}

/**
 * (S49-A-T01 / PO-S49-A-04) Does ONE candidate archive prefix carry EXACTLY the
 * pre-image of the archive event — same suffix set, same blob, same mode? This is
 * the uniqueness oracle the layout discrimination closes over; nothing about a
 * path segment's shape participates.
 */
function archiveLayoutMatchesPreImage(
  moved: ReadonlyMap<string, { readonly mode: string; readonly blob: string }>,
  retained: ReadonlyMap<string, { readonly mode: string; readonly blob: string }>,
): boolean {
  if (moved.size !== retained.size) return false;
  for (const [suffix, retainedEntry] of retained) {
    const movedEntry = moved.get(suffix);
    if (movedEntry === undefined) return false;
    if (movedEntry.mode !== retainedEntry.mode || movedEntry.blob !== retainedEntry.blob) return false;
  }
  return true;
}

export function resolveArchivedUnitLocations(
  root: string,
  head: string,
  dirPrefix: string,
  retainedPaths: readonly string[],
  options?: { readonly scope?: 'read' | 'cycle-bucket' },
): ArchivedUnitLocationResult {
  // A delivery-level layout (`delivery/evidence/<cycle>/project-ready`) is
  // never part of a Stage archive; the artifact-archive boundary only moves
  // `delivery/stages/<stage>/**`.
  if (!dirPrefix.startsWith(STAGE_LAYOUT_PREFIX)) return { ok: true, locations: [] };


  const retained = new Set(retainedPaths);
  const candidates = new Map<
    string,
    { readonly archivedPath: string; readonly blob: string; readonly mode: string; readonly prefix: string }
  >();
  const stageSegment = dirPrefix.slice(STAGE_LAYOUT_PREFIX.length).split('/')[0];
  // A stage segment that is not a canonical Stage id names no controlled archive
  // position at all (a P5 archive always keys its Stage dir by `S<digits>`).
  if (!ARCHIVE_STAGE_DIR_RE.test(stageSegment)) return { ok: true, locations: [] };
  const stagePrefix = `${STAGE_LAYOUT_PREFIX}${stageSegment}`;
  // (S39-A-T01 F10) The read scope is stage-local by construction
  // (`delivery/stages/<stage>/evidence/<cycle>[/<family>]`); the cycle it names is
  // the (Stage, cycle) archive bucket this read owns and nothing else.
  const scopeSegments = dirPrefix.slice(STAGE_LAYOUT_PREFIX.length).split('/');
  const readCycle = scopeSegments[1] === 'evidence' && scopeSegments.length >= 3 ? scopeSegments[2] : undefined;
  const inCycleBucketOf = (stageRelative: string): boolean => {
    if (readCycle === undefined) return false;
    const cyclePrefix = `evidence/${readCycle}`;
    return stageRelative === cyclePrefix || stageRelative.startsWith(`${cyclePrefix}/`);
  };
  /**
   * (S49-A-T01 / PO-S49-A-04) The TWO closed archive prefixes of this Stage, as
   * archive-relative path prefixes: the retained `<cycle-key>/<stage>` history and
   * the current `<stage>` target. `<key>` is NEVER guessed from a segment's SHAPE
   * — a canonical cycle key may literally equal the Stage id — so both prefixes
   * are enumerated as candidates and the verification below decides which one a
   * tree really is.
   */
  const layoutPrefixesOf = (keyName: string): string[] => {
    const prefixes = [`${keyName}/${stageSegment}`];
    if (keyName === stageSegment) prefixes.push(stageSegment);
    return prefixes;
  };
  // (SR-S39-05) RELATION-BOUNDED METADATA READ: the archive provenance log is the
  // only Stage-bounded way to learn which archive COMMITS touch this read's
  // relation (an archive KEY is when the archive happened, never the identity of
  // the units it carries — see S39-SR-01 below). It is read FIRST and it decides
  // which archive keys this read may enumerate at all: enumerating the HEAD tree
  // of every key would read the metadata of every archived cycle of this Stage,
  // and a malformed Stage-level entry of an UNRELATED cycle would then block this
  // one (PO-S39-A-07 bounded read, E2E-52 pause only the necessary source).
  let archiveLog: { readonly commit: string; readonly paths: string[] }[];
  try {
    const rawLog = execFileSync(
      'git',
      [
        // `-c core.quotePath=false` is load-bearing: git quotes NON-ASCII paths by
        // default (`"delivery/archive/<key>/<stage>/slices/\350\256\276..."`), and a
        // quoted line is not an attributable log entry of the controlled archive
        // layout — a legal archive of a Stage carrying a non-ASCII filename would
        // then refuse every read of that Stage. Paths are still treated as opaque
        // bytes and every structural check below stays exactly as strict.
        '-c',
        'core.quotePath=false',
        'log',
        '--diff-filter=A',
        '--format=@@%H',
        '--name-only',
        head,
        '--',
        // (S49-A-T01) BOTH closed archive prefixes are stage-bounded here: the
        // retained `<cycle-key>/<stage>/…` history and the current `<stage>/…`
        // target. Neither is a wildcard over `delivery/archive`.
        `${ARCHIVE_LAYOUT_PREFIX}*/${stageSegment}/*`,
        `${ARCHIVE_LAYOUT_PREFIX}${stageSegment}`,
      ],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).toString();
    archiveLog = [];
    for (const line of rawLog.split('\n')) {
      if (line.length === 0) continue;
      if (line.startsWith('@@')) {
        archiveLog.push({ commit: line.slice(2).trim(), paths: [] });
        continue;
      }
      const current = archiveLog[archiveLog.length - 1];
      if (current === undefined || !line.startsWith(ARCHIVE_LAYOUT_PREFIX)) {
        return archiveLocationFail(
          `the archive provenance log of Stage ${JSON.stringify(stageSegment)} at ${head} is not parseable (unattributed entry ${JSON.stringify(line)}) — fail-closed, never treated as absent`,
        );
      }
      current.paths.push(line);
    }
  } catch (error) {
    return archiveLayoutUnreadable(
      `the archive provenance of Stage ${JSON.stringify(stageSegment)} at ${head} is not readable (git log failed: ${error instanceof Error ? error.message : String(error)}) — fail-closed, never treated as absent`,
    );
  }
  const commitsByKey = new Map<string, string[]>();
  const multiKeyCommits: { readonly commit: string; readonly keys: string[] }[] = [];
  /**
   * (S49-A-T01) The stage-relative suffixes one commit introduced, under EVERY
   * closed prefix reading. A path is read under `<key>/<stage>/…` (retained
   * history) AND under `<stage>/…` (current target); `<stage>/<stage>/…` is
   * genuinely ambiguous — a lawful cycle key may equal the Stage id — so it is
   * kept under both readings until the candidate/uniqueness verification below
   * decides which layout a tree really is.
   */
  const stageLocalsByCommit = new Map<string, string[]>();
  /**
   * (S49-A-T01) Commits that moved a Stage-level carrier into the CURRENT
   * `<stage>` target. `plan.md` is a necessary carrier of EVERY cycle read of that
   * Stage, so such a commit is reconciled by every cycle read — including one
   * whose own bucket the commit DELETED instead of archiving (a discovery-driven
   * add-only view would read that as "never archived").
   */
  const commitsTouchingStageLevelTarget = new Set<string>();
  for (const logged of archiveLog) {
    const keys = new Set<string>();
    const stageLocals: string[] = [];
    for (const addedPath of logged.paths) {
      const archiveRelative = addedPath.slice(ARCHIVE_LAYOUT_PREFIX.length);
      const mapped = mapArchivedStagePath(archiveRelative, stageSegment);
      if (mapped === undefined) continue;
      keys.add(mapped.prefix.split('/')[0]);
      stageLocals.push(mapped.stageRelative);
      // A Stage-level carrier of the CURRENT `<stage>` target is a necessary
      // carrier of every cycle read of that Stage (see below).
      if (mapped.prefix === stageSegment && !mapped.stageRelative.startsWith('evidence/')) {
        commitsTouchingStageLevelTarget.add(logged.commit);
      }
    }
    if (keys.size === 0) continue;
    stageLocalsByCommit.set(logged.commit, [...(stageLocalsByCommit.get(logged.commit) ?? []), ...stageLocals]);
    if (keys.size > 1) {
      // Reported AFTER the bounded entry checks (see below) so a damaged in-scope
      // carrier is diagnosed as what it is instead of as a generic split.
      multiKeyCommits.push({ commit: logged.commit, keys: [...keys].sort() });
      // (SR-S39-05) The commit still maps to every key it introduced, so this read
      // decides relevance even for a split commit; the split itself is reported
      // after the bounded entry checks.
      for (const key of keys) {
        const known = commitsByKey.get(key);
        if (known === undefined) commitsByKey.set(key, [logged.commit]);
        else known.push(logged.commit);
      }
      continue;
    }
    const key = [...keys][0];
    const known = commitsByKey.get(key);
    if (known === undefined) commitsByKey.set(key, [logged.commit]);
    else known.push(logged.commit);
  }
  // (S39-SR-01) The archive KEY is the cycle at which the archive happened; it is
  // NOT the identity of the units the commit carries. One controlled P5 archive
  // moves the Stage's whole retained dir in ONE commit, so Evidence published in
  // an EARLIER cycle is physically carried under the LATER cycle's key. Each
  // unit's `delivery_cycle_id` is therefore verified separately and never equated
  // with the archive key; selecting the commits to reconcile by key equality
  // alone would let a damaged cross-cycle archive read as healthy (a whole bucket
  // disappears from the checked set).
  const commitsArchivingReadCycle = new Set<string>();
  if (readCycle !== undefined) {
    const cyclePrefix = `${stagePrefix}/evidence/${readCycle}`;
    for (const logged of archiveLog) {
      const carries = (stageLocalsByCommit.get(logged.commit) ?? []).some((stageLocal) => {
        const stageLocalPath = `${stagePrefix}/${stageLocal}`;
        return stageLocalPath === cyclePrefix || stageLocalPath.startsWith(`${cyclePrefix}/`);
      });
      if (carries || commitsTouchingStageLevelTarget.has(logged.commit)) commitsArchivingReadCycle.add(logged.commit);
    }
  }
  // (SR-S39-05) Only the keys this relation actually reaches are enumerated: a key
  // equal to the read cycle (the A05s arm, whose archive commit carries only the
  // Stage-level layout) or a key whose archive commit carried this cycle's own
  // Evidence. Every other archived cycle of this Stage stays untouched.
  const relevantKeys =
    readCycle === undefined
      ? [...commitsByKey.keys()].sort()
      : [...commitsByKey.keys()]
          .sort()
          .filter(
            (key) =>
              key === readCycle ||
              (commitsByKey.get(key) as string[]).some((commit) => commitsArchivingReadCycle.has(commit)),
          );
  const relevantKeySet = new Set(relevantKeys);
  // (SR-S39-04 F2) BOUNDED enumeration: a consumer locates only the controlled
  // positions of the Stages its own relation names
  // (`Plan#Semantic-and-storage-boundary`: 只定位这些 Stages 的受控位置，不扫描并重建
  // 全部 archived units). Enumerating the whole `delivery/archive` tree would read
  // (metadata of) every unrelated Stage/cycle archive, so the keys are listed
  // shallowly first and each key then becomes a LITERAL, Stage-bounded pathspec —
  // `git ls-tree` matches its pathspec literally (no wildmatch across `/`), so the
  // compact `delivery/archive/*/<stage>` form is not available here.
  let rawKeys: string;
  try {
    rawKeys = execFileSync('git', ['ls-tree', '-z', '--full-tree', head, '--', ARCHIVE_LAYOUT_PREFIX], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).toString();
  } catch (error) {
    return archiveLayoutUnreadable(
      `the controlled archive layout ${JSON.stringify('delivery/archive')} at ${head} is not enumerable (git ls-tree failed: ${error instanceof Error ? error.message : String(error)}) — fail-closed, never treated as absent`,
    );
  }
  const archiveKeys: string[] = [];
  for (const keyEntry of rawKeys.split('\u0000')) {
    if (keyEntry.length === 0) continue;
    const keyTab = keyEntry.indexOf('\t');
    if (keyTab <= 0) {
      return archiveLocationFail(`the archived tree entry ${JSON.stringify(keyEntry)} is not a closed Git tree entry`);
    }
    const keyMeta = keyEntry.slice(0, keyTab).split(' ');
    if (keyMeta.length !== 3) {
      return archiveLocationFail(`the archived tree entry ${JSON.stringify(keyEntry)} is not a closed Git tree entry`);
    }
    const keyPath = keyEntry.slice(keyTab + 1);
    // `ls-tree` without `-r` reports the requested directory itself first.
    if (keyPath === 'delivery/archive') continue;
    if (!keyPath.startsWith(ARCHIVE_LAYOUT_PREFIX)) {
      return archiveLocationFail(`the enumerable archive entry ${JSON.stringify(keyPath)} is outside ${JSON.stringify(ARCHIVE_LAYOUT_PREFIX)}`);
    }
    const keyName = keyPath.slice(ARCHIVE_LAYOUT_PREFIX.length);
    // A stray file directly under `delivery/archive` names no archive key at all.
    if (keyName.length === 0 || keyName.includes('/') || keyMeta[1] !== 'tree') continue;
    archiveKeys.push(keyName);
  }
  /**
   * (S49-A-T01) Every HEAD entry of a candidate archive prefix, tagged with the
   * prefix it was read through. The tag travels with the entry instead of being
   * re-derived from segment counts, which cannot tell a `<stage>/<stage>/…`
   * legacy collision from `<key>/<stage>/…`.
   */
  const rawArchiveEntries: { readonly prefix: string; readonly entry: string }[] = [];
  const pushEntries = (prefix: string, output: string): void => {
    for (const entry of output.split('\u0000')) {
      if (entry.length > 0) rawArchiveEntries.push({ prefix, entry });
    }
  };
  // (SR-S39-05) A key is READ only when this read's relation reaches it: it is the
  // requested cycle's own key, a key whose commit carried this cycle's Evidence, or a
  // key that no `--diff-filter=A` event introduced (a rename-built key is damage this
  // read must still judge). Every other key belongs to an unrelated archive event and is
  // neither read nor judged (PO-S39-A-07 bounded read, E2E-52 pause only the necessary
  // source).
  // (S49-A-T01 / PO-S49-A-04+07 repair) A top-level key is a candidate ONLY when
  // (i) it IS this Stage's own current target tree, or (ii) the Stage-bounded
  // provenance log attests it (some commit introduced `<key>/<stage>/…`).
  // A key's SHAPE is never the discriminator: a lawful cycle key may be a
  // canonical Stage id of ANOTHER Stage (`delivery/archive/S02/S01/…` is S01's
  // retained-layout archive, not S02's target tree), so excluding Stage-id-shaped
  // keys loses real archives and makes the three consumers disagree. Probing
  // arbitrary keys (`delivery/archive/<k>/<stage>`) is equally wrong: in the
  // current layout that reads an unrelated Stage's target tree (PO-S49-A-07(b)).
  // The provenance log is read with LITERAL, Stage-bounded pathspecs, so the
  // enumeration stays bounded by this Stage's own positions.
  const attestedKeys = new Set<string>([stageSegment, ...commitsByKey.keys()]);
  // A key with NO add event is damage this read must still judge (a rename-built
  // key) — judged only when reading it cannot name another Stage's target tree:
  // a Stage-id-shaped key that the log does not attest is exactly that other
  // Stage's own `<stage>` tree, and probing it (`delivery/archive/<k>/<stage>`)
  // would read an unrelated Stage's metadata (PO-S49-A-07(b), A05aa).
  const judgedUnattestedKeys = archiveKeys.filter(
    (keyName) => !attestedKeys.has(keyName) && !(ARCHIVE_STAGE_DIR_RE.test(keyName) && keyName !== stageSegment),
  );
  const candidateKeys = new Set<string>([...attestedKeys, ...judgedUnattestedKeys]);
  const enumerableKeys = archiveKeys.filter(
    (keyName) =>
      candidateKeys.has(keyName) &&
      (readCycle === undefined || relevantKeySet.has(keyName) || !commitsByKey.has(keyName)),
  );
  for (const keyName of enumerableKeys.sort()) {
    for (const layoutPrefix of layoutPrefixesOf(keyName)) {
      // (SR-S39-05) BOUNDED per-key read: only THIS cycle's Evidence subtree and the
      // Stage-level layout are read. Another archived cycle of the same Stage is not
      // this read's source, so its Evidence metadata is never enumerated (PO-S39-A-07
      // bounded read). The Stage-level layout has no closed path set of its own, so
      // its top level is listed and only non-`evidence` trees are recursed into —
      // never into `evidence/`, which is another cycle's bucket.
      const keyStagePrefix = `${ARCHIVE_LAYOUT_PREFIX}${layoutPrefix}`;
      try {
        if (readCycle === undefined) {
          pushEntries(
            layoutPrefix,
            execFileSync('git', ['ls-tree', '-r', '-z', '--full-tree', head, '--', keyStagePrefix], {
              cwd: root,
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'pipe'],
            }).toString(),
          );
        } else {
          pushEntries(
            layoutPrefix,
            execFileSync('git', ['ls-tree', '-r', '-z', '--full-tree', head, '--', `${keyStagePrefix}/evidence/${readCycle}`], {
              cwd: root,
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'pipe'],
            }).toString(),
          );
          const topLevel = execFileSync('git', ['ls-tree', '-z', '--full-tree', head, '--', `${keyStagePrefix}/`], {
            cwd: root,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          }).toString();
          for (const topEntry of topLevel.split('\u0000')) {
            if (topEntry.length === 0) continue;
            const topTab = topEntry.indexOf('\t');
            if (topTab <= 0) {
              return archiveLocationFail(`the archived tree entry ${JSON.stringify(topEntry)} is not a closed Git tree entry`);
            }
            const topMeta = topEntry.slice(0, topTab).split(' ');
            if (topMeta.length !== 3) {
              return archiveLocationFail(`the archived tree entry ${JSON.stringify(topEntry)} is not a closed Git tree entry`);
            }
            const topPath = topEntry.slice(topTab + 1);
            const topName = topPath.slice(keyStagePrefix.length + 1);
            if (topMeta[1] !== 'tree') {
              pushEntries(layoutPrefix, `${topEntry}\u0000`);
              continue;
            }
            if (topName === 'evidence') continue;
            pushEntries(
              layoutPrefix,
              execFileSync('git', ['ls-tree', '-r', '-z', '--full-tree', head, '--', topPath], {
                cwd: root,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
              }).toString(),
            );
          }
        }
      } catch (error) {
        return archiveLayoutUnreadable(
          `the controlled archive layout ${JSON.stringify('delivery/archive')} at ${head} is not enumerable (git ls-tree failed: ${error instanceof Error ? error.message : String(error)}) — fail-closed, never treated as absent`,
        );
      }
    }
  }
  for (const { prefix, entry } of rawArchiveEntries) {
    if (entry.length === 0) continue;
    const tab = entry.indexOf('\t');
    if (tab <= 0) return archiveLocationFail(`the archived tree entry ${JSON.stringify(entry)} is not a closed Git tree entry`);
    const meta = entry.slice(0, tab).split(' ');
    const archivedPath = entry.slice(tab + 1);
    if (meta.length !== 3) return archiveLocationFail(`the archived tree entry ${JSON.stringify(entry)} is not a closed Git tree entry`);
    const [mode, type, blob] = meta;
    const layoutMarker = `${ARCHIVE_LAYOUT_PREFIX}${prefix}/`;
    if (!archivedPath.startsWith(layoutMarker)) {
      return archiveLocationFail(`the enumerable archive entry ${JSON.stringify(archivedPath)} is outside ${JSON.stringify(layoutMarker)}`);
    }
    // `<stage>/<relative…>` and `<cycle-key>/<stage>/<relative…>` are the only two
    // closed shapes; anything shallower is not a Stage archive position at all (a
    // stray file directly under delivery/archive).
    const stageRelative = archivedPath.slice(layoutMarker.length);
    if (stageRelative.length === 0) continue;
    const cycleKey = prefix === stageSegment ? stageSegment : prefix.slice(0, prefix.indexOf('/'));
    const originalPath = `${stagePrefix}/${stageRelative}`;
    const inCycleBucket = inCycleBucketOf(stageRelative);
    // The Stage-level (non-Evidence) layout — `plan.md`, `evidence.md`, `slices/…`
    // — belongs to this Stage and is therefore part of this read's scope too.
    const inStageLayout = !stageRelative.startsWith('evidence/');
    // (S39-A-T01 F11) This read's scope is this cycle's Evidence bucket PLUS the
    // Stage-level layout, and an entry of EITHER is a necessary carrier of this
    // Stage. Its archive key must therefore be closed and canonical REGARDLESS of
    // the file kind: a non-unit carrier smuggled under an illegal key is a
    // damaged source, never a silently skipped file. Entries of ANOTHER cycle of
    // the same Stage stay out of scope (a later archive of the same Stage is a
    // different bucket) and are still ignored.
    if (!inCycleBucket && !inStageLayout) continue;
    // (SR-S39-05) A Stage-level carrier belonging to an archived cycle this
    // relation does not reach is NOT a necessary source of this read: a malformed
    // entry left behind by an UNRELATED old archive must never block this cycle
    // (PO-S39-A-07 bounded read, E2E-52 pause only the necessary source). A
    // Stage-level carrier of a relevant archive commit (or of the read cycle's own
    // key) is still judged.
    if (!inCycleBucket && !relevantKeySet.has(cycleKey)) continue;
    // (SR-S39-02) An entry of a Stage or cycle this read does not ask about is
    // NOT judged here, not even structurally: an unrelated gitlink / non-blob
    // archive entry must never pause this Stage's closure, handler or occupancy
    // read (PO-S39-A-07 bounded read, E2E-52 pause only the necessary source).
    // Only a non-blob entry INSIDE this read's scope is a damaged necessary
    // source — and that stays a typed no-write, never a silently skipped file.
    if (type !== 'blob') {
      return archiveLocationFail(
        `the controlled archive tree at ${head} carries a non-blob entry ${JSON.stringify(archivedPath)} (${type}) — fail-closed, never skipped`,
      );
    }
    if (!ARCHIVE_CYCLE_KEY_RE.test(cycleKey) || !ARCHIVE_STAGE_DIR_RE.test(stageSegment)) {
      return archiveLocationFail(
        `the archived position ${JSON.stringify(archivedPath)} carries a unit of this read scope but its archive key ${JSON.stringify(prefix)} is not a closed canonical artifact-archive key (<canonical cycle key>/<S\\d+> or <S\\d+>) — a damaged archive location is a typed no-write, never a silently skipped source`,
      );
    }
    // Only this cycle's `.json` units are published Evidence carriers a read can
    // hand to the exact reader; Stage-level files are never Evidence units.
    if (!inCycleBucket) continue;
    if (!originalPath.endsWith('.json')) continue;
    // (S73-A-T01 / PO-S73-A-03) The Review report ARTIFACT shares the stage/cycle
    // evidence dir with the units but is not one: its basename can never be a
    // unit identity, so an archive enumeration must skip it by name instead of
    // failing closed on the artifact's own file name.
    if (isReviewReportArtifactPath(originalPath)) continue;
    if (!(originalPath === dirPrefix || originalPath.startsWith(`${dirPrefix}/`))) continue;
    const prior = candidates.get(originalPath);
    if (prior !== undefined && prior.archivedPath !== archivedPath) {
      // (S49-A-T01 / PO-S49-A-04) Two archive LAYOUTS carrying the same unit is
      // the dual-prefix copy tree: candidate enumeration finds more than one
      // satisfying prefix, which is a typed ambiguity — never a silent choice.
      const ambiguity =
        prior.prefix !== prefix
          ? ` the two positions belong to DIFFERENT archive layouts (${JSON.stringify(prior.prefix)} and ${JSON.stringify(prefix)}) — a duplicated archive tree is a typed ambiguity, never a silent choice;`
          : '';
      return archiveLocationFail(
        `the same original published unit ${JSON.stringify(originalPath)} is carried by MORE THAN ONE archive position (${JSON.stringify(prior.archivedPath)} and ${JSON.stringify(archivedPath)});${ambiguity} a duplicate/conflicting archive location is a typed no-write`,
      );
    }
    if (retained.has(originalPath)) {
      return archiveLocationFail(
        `the published unit ${JSON.stringify(originalPath)} is carried BOTH at its retained layout and at ${JSON.stringify(archivedPath)} at ${head} — a retained/archived ambiguity is a typed no-write, never a silent choice`,
      );
    }
    candidates.set(originalPath, { archivedPath, blob, mode, prefix });
  }
  // (SR-S39-05 order) The multi-key failure is reported AFTER the bounded entry
  // checks, so a damaged in-scope carrier is diagnosed as what it is (an illegal
  // archive key / a non-blob necessary source) instead of as a generic split.
  // (SR-S39-06) A split commit is judged only when THIS relation reaches it: an
  // unrelated archive event of the same Stage must never block this cycle read
  // (PO-S39-A-07 bounded read, E2E-52 pause only the necessary source).
  const relevantCommits = new Set<string>();
  for (const key of relevantKeys) {
    for (const commit of commitsByKey.get(key) as string[]) relevantCommits.add(commit);
  }
  const relevantSplit = multiKeyCommits.find((entry) => relevantCommits.has(entry.commit));
  if (relevantSplit !== undefined) {
    return archiveLocationFail(
      `the archive commit ${relevantSplit.commit} introduces ${relevantSplit.keys.length} different archive keys (${relevantSplit.keys.map((key) => JSON.stringify(key)).join(', ')}) for Stage ${JSON.stringify(stageSegment)} at ${head}; one controlled archive commit carries ONE trusted cycle key — a split archive is a typed no-write`,
    );
  }

  const locations: ArchivedUnitLocation[] = [];
  // (S39-A-T01 F2) The controlled archive is ONE full-Stage pure rename carried
  // by ONE `artifact-archive` boundary commit. Units of the same read scope that
  // arrived in DIFFERENT commits are per-file renames, not a complete Stage
  // archive.
  const archiveCommits = new Set<string>();
  for (const originalPath of [...candidates.keys()].sort()) {
    const candidate = candidates.get(originalPath) as { readonly archivedPath: string; readonly blob: string; readonly mode: string };
    let addCommits: string[];
    try {
      addCommits = execFileSync('git', ['log', head, '--diff-filter=A', '--format=%H', '--', candidate.archivedPath], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
        .toString()
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    } catch (error) {
      return archiveLocationFail(
        `the archive provenance of ${JSON.stringify(candidate.archivedPath)} is not readable at ${head} (git log failed: ${error instanceof Error ? error.message : String(error)}) — fail-closed`,
      );
    }
    if (addCommits.length === 0) {
      return archiveLocationFail(
        `the archived unit ${JSON.stringify(candidate.archivedPath)} has no add commit reachable from ${head}; an archive event must carry it — provenance is a typed no-write, never a silent default`,
      );
    }
    // `git log` is reverse-chronological, so the FIRST entry is the add event
    // that created the blob the read head carries. The structural pure-rename
    // checks below are evaluated against THAT event; the ambiguity rule (more
    // than one add event) is applied after them so a broken archive position is
    // diagnosed precisely instead of as a generic ambiguity.
    const archiveCommit = addCommits[0];
    let archiveParent: string;
    let preImageEntries: string[];
    let preArchivedEntries: string[];
    let postOriginalEntries: string[];
    try {
      archiveParent = execFileSync('git', ['rev-parse', `${archiveCommit}^1`], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
        .toString()
        .trim();
      preImageEntries = lsTreeEntries(root, archiveParent, originalPath);
      // The archive position must be a NEW add in the archive commit: a parent
      // that ALREADY carries it means the "archive" wrote onto an existing
      // location (an overwrite / a pre-existing coexistence) rather than moving
      // the Stage there, so the handoff is not proven.
      preArchivedEntries = lsTreeEntries(root, archiveParent, candidate.archivedPath);
      // …and the ORIGINAL path must be GONE in the archive commit itself: a
      // copy now + delete at some later commit leaves the source retained at the
      // archive commit and is NOT the controlled pure rename.
      postOriginalEntries = lsTreeEntries(root, archiveCommit, originalPath);
    } catch (error) {
      return archiveLocationFail(
        `the pre-archive pre-image of ${JSON.stringify(candidate.archivedPath)} (${archiveCommit}^1:${originalPath}) is not readable (${error instanceof Error ? error.message : String(error)}) — fail-closed, never treated as absent`,
      );
    }
    // Reachability: the archive event must be traceable from the read head the
    // consumer asked about (a non-ancestor "archive" is never a legal handoff).
    let reachable = true;
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', archiveCommit, head], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      reachable = false;
    }
    if (!reachable) {
      return archiveLocationFail(
        `the archive commit ${archiveCommit} carrying ${JSON.stringify(candidate.archivedPath)} is not an ancestor of the read head ${head} — a non-ancestor archive source is a typed no-write`,
      );
    }
    if (preArchivedEntries.length !== 0) {
      return archiveLocationFail(
        `the archive parent ${archiveParent} ALREADY carries ${preArchivedEntries.length} entries at ${JSON.stringify(candidate.archivedPath)}; the archive position must be a NEW add of that commit — a pre-existing/overwritten archive location is a typed no-write, never a pure rename`,
      );
    }
    if (postOriginalEntries.length !== 0) {
      return archiveLocationFail(
        `the archive commit ${archiveCommit} still carries ${postOriginalEntries.length} entries at ${JSON.stringify(originalPath)}; the original unit must be GONE in the archive commit itself — a copy-then-delete-at-a-later-commit is a typed no-write, never a pure rename`,
      );
    }
    if (preImageEntries.length !== 1) {
      return archiveLocationFail(
        `the pre-archive commit ${archiveParent} carries ${preImageEntries.length} entries at ${JSON.stringify(originalPath)}; EXACTLY ONE pre-image is required to prove the pure-rename handoff of ${JSON.stringify(candidate.archivedPath)}`,
      );
    }
    const preImage = preImageEntries[0];
    const preTab = preImage.indexOf('\t');
    const preMeta = preTab > 0 ? preImage.slice(0, preTab).split(' ') : [];
    if (preMeta.length !== 3) {
      return archiveLocationFail(`the pre-archive pre-image entry of ${JSON.stringify(originalPath)} is not a closed Git tree entry`);
    }
    const [preMode, preType, preBlob] = preMeta;
    if (preType !== 'blob' || preBlob !== candidate.blob || preMode !== candidate.mode) {
      return archiveLocationFail(
        `the pre-archive pre-image ${archiveParent}:${originalPath} (${preMode} ${preBlob}) does not equal the archived ${head}:${candidate.archivedPath} (${candidate.mode} ${candidate.blob}) — a same-suffix blob/mode difference is a typed no-write, never a rewritten identity`,
      );
    }
    if (addCommits.length !== 1) {
      return archiveLocationFail(
        `the archived unit ${JSON.stringify(candidate.archivedPath)} has ${addCommits.length} add commits reachable from ${head}; EXACTLY ONE archive event must carry it — ambiguous archive provenance is a typed no-write`,
      );
    }
    archiveCommits.add(archiveCommit);
    locations.push({
      archivedPath: candidate.archivedPath,
      originalPath,
      originalCommit: archiveParent,
      blob: candidate.blob,
      mode: candidate.mode,
    });
  }
  if (archiveCommits.size > 1) {
    return archiveLocationFail(
      `the archived units of ${JSON.stringify(dirPrefix)} at ${head} are carried by ${archiveCommits.size} different commits (${[...archiveCommits].sort().join(', ')}); a controlled full-Stage archive must be carried by ONE artifact-archive commit — split per-file renames are a typed no-write, never a complete Stage archive`,
    );
  }
  // (S39-A-T01 F10) ANCHORED reconciliation. The expected move list of an
  // archive commit `A` comes from its PARENT `A^1` (the pre-archive bucket),
  // NEVER from the entries the read head still happens to carry: a bucket that
  // was deleted instead of archived leaves no record at all, and "no record" must
  // never be folded into "never published". The bucket set is derived from the
  // archive commits carrying THIS cycle's trusted key, so another cycle of the
  // same Stage is never judged by this read (bounded read set, PO-S39-A-07).
  // (SR-S39-05) The relevance set above already decided which archive commits and
  // keys this read owns; the reconciliation below only consumes that decision.

  // (S39-A-T01 F3) Provenance SHAPE tripwire: a controlled archive is an
  // `artifact-archive: <stage>` boundary commit (git-boundary.ts). A hand-rolled
  // rename that bypasses the P5 write-side checks is not a controlled archive
  // source. This proves the commit's SHAPE only — it says nothing about the
  // authority of whoever produced it.
  //
  // (S49-A-T01 / PO-S49-A-04) LAYOUT DISCRIMINATION = CANDIDATE ENUMERATION +
  // UNIQUENESS. For every archive commit of this Stage both closed prefixes
  // (`<cycle-key>/<stage>` and `<stage>`) are enumerated and each one is compared
  // to the commit's OWN pre-image (the parent's Stage layout): exact suffix set,
  // blob and mode. Exactly one matching prefix ⇒ that is the layout; two ⇒ typed
  // ambiguity; none ⇒ the commit is not an archive of this Stage layout (a
  // segment's SHAPE is never used as the discriminator, because a lawful cycle
  // key may literally equal the Stage id).
  interface ArchiveLayoutEvent {
    readonly commit: string;
    readonly parent: string;
    readonly prefix: string;
    readonly retainedBySuffix: ReadonlyMap<string, { readonly path: string; readonly mode: string; readonly blob: string }>;
    readonly movedBySuffix: ReadonlyMap<string, { readonly path: string; readonly mode: string; readonly blob: string }>;
  }
  const archiveLayoutEvents: ArchiveLayoutEvent[] = [];
  const commitsByLayoutPrefix = new Map<string, Set<string>>();
  for (const key of relevantKeys) {
    for (const commit of [...(commitsByKey.get(key) as string[])].sort()) {
      let subject: string;
      try {
        subject = execFileSync('git', ['log', '-1', '--format=%s', commit], {
          cwd: root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
          .toString()
          .trim();
      } catch (error) {
        return archiveLocationFail(
          `the commit message of the archive commit ${commit} carrying Stage ${JSON.stringify(stageSegment)} is not readable (${error instanceof Error ? error.message : String(error)}) — fail-closed, never treated as absent`,
        );
      }
      const expected = `artifact-archive: ${stageSegment}`;
      if (subject !== expected) {
        return archiveLocationFail(
          `the archive commit ${commit} carrying the archived entries of Stage ${JSON.stringify(stageSegment)} at ${head} has the commit message ${JSON.stringify(subject)}, but a controlled archive boundary commit uses exactly ${JSON.stringify(expected)}; a hand-rolled rename is not a controlled artifact-archive source (commit-shape tripwire only, not an authority check) — typed no-write`,
        );
      }
      let parent: string;
      try {
        parent = execFileSync('git', ['rev-parse', `${commit}^1`], {
          cwd: root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
          .toString()
          .trim();
      } catch (error) {
        return archiveLocationFail(
          `the parent of the archive commit ${commit} carrying Stage ${JSON.stringify(stageSegment)} is not readable (${error instanceof Error ? error.message : String(error)}) — fail-closed, never treated as absent`,
        );
      }
      // Per candidate prefix: what THIS commit ADDED under it (the pre-image of the
      // same prefix at the parent is subtracted, so an INCREMENTAL archive of the
      // same Stage — a later move of newly retained content into the same
      // `<stage>` tree — is read as its own move instead of as a rewrite).
      const candidateMoves: { prefix: string; movedBySuffix: Map<string, { readonly path: string; readonly mode: string; readonly blob: string }> }[] = [];
      for (const layoutPrefix of layoutPrefixesOf(key)) {
        const marker = `${ARCHIVE_LAYOUT_PREFIX}${layoutPrefix}/`;
        const prefixAtCommit = tryLsTreeMap(root, commit, `${ARCHIVE_LAYOUT_PREFIX}${layoutPrefix}`);
        if (!prefixAtCommit.ok) {
          return archiveLocationFail(
            `the controlled archive layout of the archive commit ${commit} is not readable (${prefixAtCommit.reason}) — fail-closed, never treated as absent`,
          );
        }
        const prefixAtParent = tryLsTreeMap(root, parent, `${ARCHIVE_LAYOUT_PREFIX}${layoutPrefix}`);
        if (!prefixAtParent.ok) {
          return archiveLocationFail(
            `the pre-archive archive layout of ${commit}^1 is not readable (${prefixAtParent.reason}) — fail-closed, never treated as absent`,
          );
        }
        const movedBySuffix = new Map<string, { readonly path: string; readonly mode: string; readonly blob: string }>();
        for (const [archivedPath, meta] of prefixAtCommit.map) {
          if (!archivedPath.startsWith(marker)) continue;
          const suffix = archivedPath.slice(marker.length);
          if (suffix.length === 0) continue;
          if (prefixAtParent.map.has(archivedPath)) continue;
          movedBySuffix.set(suffix, { path: archivedPath, mode: meta.mode, blob: meta.blob });
        }
        if (movedBySuffix.size === 0) continue;
        candidateMoves.push({ prefix: layoutPrefix, movedBySuffix });
      }
      if (candidateMoves.length === 0) continue;
      const retainedTree = tryLsTreeMap(root, parent, stagePrefix);
      if (!retainedTree.ok) {
        return archiveLocationFail(
          `the pre-archive Stage layout ${JSON.stringify(stagePrefix)} at ${parent} is not readable (${retainedTree.reason}) — fail-closed, never treated as absent`,
        );
      }
      const retainedBySuffix = new Map<string, { readonly path: string; readonly mode: string; readonly blob: string }>();
      for (const [entryPath, meta] of retainedTree.map) {
        if (!entryPath.startsWith(`${stagePrefix}/`)) continue;
        retainedBySuffix.set(entryPath.slice(stagePrefix.length + 1), { path: entryPath, mode: meta.mode, blob: meta.blob });
      }
      // (S49-A-T01) A candidate prefix participates only when it reproduces at
      // least one entry of its own pre-image; a prefix whose entries are all
      // foreign to this Stage layout is a different layout, not damage (this is
      // what keeps the `<stage>/<stage>/…` collision leg on the legacy prefix).
      const overlapping = candidateMoves.filter((candidateMove) =>
        [...candidateMove.movedBySuffix.keys()].some((suffix) => retainedBySuffix.has(suffix)),
      );
      if (overlapping.length === 0) continue;
      const fullMatches = overlapping.filter((candidateMove) =>
        archiveLayoutMatchesPreImage(candidateMove.movedBySuffix, retainedBySuffix),
      );
      if (fullMatches.length > 1) {
        return archiveLocationFail(
          `the archive commit ${commit} of Stage ${JSON.stringify(stageSegment)} at ${head} is carried by BOTH archive layouts (${fullMatches
            .map((match) => JSON.stringify(match.prefix))
            .sort()
            .join(' and ')}); a duplicated archive tree satisfies more than one closed prefix, which is a typed ambiguity — never a silent choice`,
        );
      }
      // Exactly one exact match ⇒ the layout. Zero ⇒ the commit moved entries of
      // this pre-image without reproducing it (a partial / smuggled / rewritten
      // archive) and the structural checks below diagnose it precisely.
      const chosen =
        fullMatches[0] ??
        [...overlapping].sort((left, right) => {
          const leftOverlap = [...left.movedBySuffix.keys()].filter((suffix) => retainedBySuffix.has(suffix)).length;
          const rightOverlap = [...right.movedBySuffix.keys()].filter((suffix) => retainedBySuffix.has(suffix)).length;
          return rightOverlap - leftOverlap || (left.prefix < right.prefix ? -1 : left.prefix > right.prefix ? 1 : 0);
        })[0];
      const knownCommits = commitsByLayoutPrefix.get(chosen.prefix) ?? new Set<string>();
      knownCommits.add(commit);
      commitsByLayoutPrefix.set(chosen.prefix, knownCommits);
      archiveLayoutEvents.push({
        commit,
        parent,
        prefix: chosen.prefix,
        retainedBySuffix,
        movedBySuffix: chosen.movedBySuffix,
      });
    }
  }

  // (S39-A-T01 F5 / S49-A-T01) BUCKET-scoped single-commit identity. A RETAINED
  // `<cycle-key>/<stage>` prefix names exactly ONE archive event, so all of its
  // entries must come from ONE commit. The `<stage>` target is one Stage-directory
  // move per commit (its carriers are bounded by the per-unit add-commit check and
  // by the exact pre-image comparison above), so incremental archives of the same
  // Stage are separate moves, never a split of one bucket.
  for (const [prefix, commits] of [...commitsByLayoutPrefix.entries()].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  )) {
    if (!prefix.includes('/')) continue;
    if (commits.size <= 1) continue;
    const examples = [...commits].slice(0, 2).map((commit) => {
      const logged = archiveLog.find((candidate) => candidate.commit === commit) as { paths: string[] };
      return `${JSON.stringify(logged.paths[0])} (${commit})`;
    });
    return archiveLocationFail(
      `the archived entries of Stage ${JSON.stringify(stageSegment)} for the retained archive key ${JSON.stringify(prefix)} at ${head} are carried by ${commits.size} different commits (${[...commits].sort().join(', ')}), e.g. ${examples.join(' and ')}; a controlled full-Stage archive must be carried by ONE artifact-archive commit — a per-file/per-family split archive is a typed no-write, never a complete Stage archive`,
    );
  }

  const headArchiveTrees = new Map<string, Map<string, { readonly mode: string; readonly blob: string }>>();
  for (const event of archiveLayoutEvents) {
    const { commit, parent, prefix, retainedBySuffix, movedBySuffix } = event;
    const stillRetainedTree = tryLsTreeMap(root, commit, stagePrefix);
    if (!stillRetainedTree.ok) {
      return archiveLocationFail(
        `the Stage layout of the archive commit ${commit} is not readable (${stillRetainedTree.reason}) — fail-closed, never treated as absent`,
      );
    }
    const stillRetained = [...stillRetainedTree.map.keys()].filter((entryPath) => entryPath.startsWith(`${stagePrefix}/`)).sort();
    // (SR-S39-06) Completeness is a property of the WHOLE Stage archive event,
    // not of the slice this read happens to consume: a commit that carries this
    // cycle's Evidence while DELETING another cycle's retained bucket is not a
    // controlled full-Stage pure rename, and accepting it would let damaged
    // archive Evidence read as a healthy source (PO-S39-A-01/06). The retained
    // side is the parent's own Stage layout (already Stage-bounded), so this
    // judges no unrelated archive.
    const bucketLabel = 'the Stage layout';
    // (F10) A bucket that is NOT EMPTY before the archive and carries NOTHING
    // in it was DELETED, not archived.
    if (retainedBySuffix.size > 0 && movedBySuffix.size === 0) {
      return archiveLocationFail(
        `the archive commit ${commit} of Stage ${JSON.stringify(stageSegment)} under the archive layout ${JSON.stringify(prefix)} moves NOTHING of ${bucketLabel} while its parent ${parent} carries ${retainedBySuffix.size} entries; a bucket that was DELETED instead of archived is a typed no-write, never a complete Stage archive — an entry that was never moved is a PARTIAL archive`,
      );
    }
    for (const [suffix, moved] of movedBySuffix) {
      if (!retainedBySuffix.has(suffix)) {
        return archiveLocationFail(
          `the archive commit ${commit} carries the archived entry ${JSON.stringify(moved.path)} whose stage-local path ${JSON.stringify(`${stagePrefix}/${suffix}`)} does not exist in its parent ${parent} for ${bucketLabel}; an EXTRA (smuggled) archived entry is a typed no-write, never a complete archive of that layout`,
        );
      }
    }
    const stillRetainedSuffixes = new Set(stillRetained.map((entryPath) => entryPath.slice(stagePrefix.length + 1)));
    const leftovers = [...retainedBySuffix.keys()].filter((suffix) => stillRetainedSuffixes.has(suffix));
    if (leftovers.length > 0) {
      return archiveLocationFail(
        `the archive commit ${commit} still carries the retained entry ${JSON.stringify(`${stagePrefix}/${leftovers[0]}`)}${leftovers.length > 1 ? ` (and ${leftovers.length - 1} more)` : ''} of ${bucketLabel}; the whole bucket must be GONE in the archive commit itself — a copy-then-archive is a typed no-write, never a pure rename`,
      );
    }
    for (const [suffix, meta] of retainedBySuffix) {
      const moved = movedBySuffix.get(suffix);
      if (moved === undefined) {
        return archiveLocationFail(
          `the retained entry ${JSON.stringify(meta.path)} of ${bucketLabel} is not carried by the archive commit ${commit} — an entry that was never moved is a PARTIAL archive, a typed no-write, never a complete Stage archive`,
        );
      }
      if (moved.mode !== meta.mode || moved.blob !== meta.blob) {
        return archiveLocationFail(
          `the archived entry ${JSON.stringify(moved.path)} of the archive commit ${commit} is ${moved.mode} ${moved.blob} but its retained pre-image ${parent}:${meta.path} is ${meta.mode} ${meta.blob} — a blob/mode difference inside the archive commit is a typed no-write, never a rewritten identity`,
        );
      }
    }
    let headArchiveTree = headArchiveTrees.get(prefix);
    if (headArchiveTree === undefined) {
      const headTree = tryLsTreeMap(root, head, `${ARCHIVE_LAYOUT_PREFIX}${prefix}`);
      if (!headTree.ok) {
        return archiveLocationFail(
          `the controlled archive layout ${JSON.stringify(ARCHIVE_LAYOUT_PREFIX)} at ${head} is not readable (${headTree.reason}) — fail-closed, never treated as absent`,
        );
      }
      headArchiveTree = headTree.map;
      headArchiveTrees.set(prefix, headArchiveTree);
    }
    // (S39-A-T01 F4b) Every carrier the archive commit introduced must still
    // be AT the read head, byte- and mode-identical: a carrier removed or
    // rewritten after the archive is damaged archive Evidence, never "absent".
    for (const [suffix, moved] of movedBySuffix) {
      // (S49-A-T01 / PO-S39-A-07 bounded read) A cycle-scoped read owns its own
      // Evidence bucket: one controlled Stage-directory move can carry several
      // cycles, and damage inside one cycle's bucket refuses THAT cycle's read
      // only, never its neighbours'. Stage-level carriers (`plan.md`, …) belong to
      // EVERY cycle of the Stage — a later cycle legitimately re-creates them, and
      // their move was already judged by the archive COMMIT's own completeness and
      // pre-image checks above — so they are not this read's head-level question.
      // … but when the SAME archive event carried THIS cycle's Evidence, its
      // Stage-level carriers are that cycle's own support source, so damage there
      // is this read's damage (A05x) — the bound is the read's own cycle, not the
      // directory name.
      const carriedReadCycle =
        readCycle !== undefined &&
        (stageLocalsByCommit.get(commit) ?? []).some((stageLocal) =>
          stageLocal === `evidence/${readCycle}` || stageLocal.startsWith(`evidence/${readCycle}/`),
        );
      // (rule 1) ANOTHER cycle's Evidence carriers are never this read's source.
      if (readCycle !== undefined && suffix.startsWith('evidence/') && !inCycleBucketOf(suffix)) continue;
      // (rule 2) Stage-level carriers are judged only when this event carried this
      // cycle's own Evidence (see above).
      if (readCycle !== undefined && !suffix.startsWith('evidence/') && !carriedReadCycle) continue;
      // `scope: 'cycle-bucket'` asks ONLY about this cycle's Evidence bucket (the
      // write-side guard's question: "is this (Stage, cycle) already archived?").
      // The Stage-level layout (`plan.md`, an evidence-external carrier) is a
      // carrier of EVERY cycle of the Stage, so a later cycle legitimately
      // re-creates it; it must therefore not decide a cycle-scoped question.
      if (options?.scope === 'cycle-bucket' && !inCycleBucketOf(suffix)) continue;
      const atHead = headArchiveTree.get(moved.path);
      if (atHead === undefined) {
        return archiveLocationFail(
          `the archived carrier ${JSON.stringify(moved.path)} of the archive commit ${commit} is MISSING at the read head ${head}; an archived entry removed after the archive commit is damaged archive Evidence (its accepted-stage support/closure source is not readable) — a typed no-write, never treated as absent`,
        );
      }
      if (atHead.mode !== moved.mode || atHead.blob !== moved.blob) {
        return archiveLocationFail(
          `the archived carrier ${JSON.stringify(moved.path)} is ${atHead.mode} ${atHead.blob} at ${head} but ${moved.mode} ${moved.blob} at its archive commit ${commit}; an archived entry rewritten after the archive commit is damaged archive Evidence — a typed no-write, never the same source`,
        );
      }
    }
  }
  return { ok: true, locations };
}

function scanScopeFacts(root: string, head: string, scopeEntry: OccupancyScope): { readonly ok: true; readonly factIds: string[] } | { readonly ok: false; readonly reason: string } {
  let rawPaths: string;
  try {
    rawPaths = execFileSync('git', ['ls-tree', '-r', '--name-only', head, '--', scopeEntry.dirPrefix], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).toString();
  } catch (error) {
    return {
      ok: false,
      reason: `the controlled Evidence layout ${JSON.stringify(scopeEntry.dirPrefix)} at ${head} is not enumerable (git ls-tree failed: ${error instanceof Error ? error.message : String(error)}) — fail-closed, never treated as an empty store`,
    };
  }
  // The Review PASS report artifact shares the stage/cycle Evidence dir with the
  // units (runtime.md review-result-contract) but is not a unit: the occupancy
  // scan reads units only.
  const paths = rawPaths
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line.endsWith('.json') && !isReviewReportArtifactPath(line));
  // (S39-A-T01) A controlled Stage archive moves the retained layout away; the
  // archived position of a unit is the SAME source and is read through the
  // original stage-local ref, so an archived carrier can never be mistaken for
  // "no occupancy" (a missing conflict is just as wrong as a fabricated one).
  const archived = resolveArchivedUnitLocations(root, head, scopeEntry.dirPrefix, paths);
  if (!archived.ok) return { ok: false, reason: archived.reason };
  const factIds: string[] = [];
  const collect = (unitPath: string, readPath: string, commit: string): { readonly ok: true } | { readonly ok: false; readonly reason: string } => {
    let blob: Buffer;
    try {
      blob = gitReadBlob(root, head, readPath);
    } catch (error) {
      return {
        ok: false,
        reason: `published Evidence unit ${head}:${readPath} is not readable from its actual storage (${error instanceof Error ? error.message : String(error)}) — fail-closed, never treated as absent`,
      };
    }
    let unit: EvidenceUnit;
    try {
      unit = readEvidenceUnit(root, {
        commit,
        path: unitPath,
        sha256: createHash('sha256').update(blob).digest('hex'),
        scope: scopeEntry.scope,
        trusted_source_refs: declaredSourceRefs(blob, unitPath),
      });
    } catch (error) {
      return {
        ok: false,
        reason: `published Evidence unit ${head}:${readPath} is not exact-readable (${error instanceof Error ? error.message : String(error)}) — fail-closed, never treated as absent`,
      };
    }
    let views: readonly unknown[];
    try {
      const adapter = loadFamilyAdapter(unit.family);
      views = adapter.rebuild(adapter.validate(unit));
    } catch (error) {
      return {
        ok: false,
        reason: `published Evidence unit ${head}:${readPath} is rejected by the family owner (${error instanceof Error ? error.message : String(error)}) — fail-closed, never treated as absent`,
      };
    }
    for (const view of views as readonly MesFactEnvelope[]) {
      if (typeof view.fact_id === 'string') factIds.push(view.fact_id);
    }
    return { ok: true };
  };
  for (const relative of paths) {
    const collected = collect(relative, relative, head);
    if (!collected.ok) return collected;
  }
  for (const location of archived.locations) {
    const collected = collect(location.originalPath, location.archivedPath, location.originalCommit);
    if (!collected.ok) return collected;
  }
  return { ok: true, factIds };
}
/** Resolved root-own repository storage state of the OTHER side. */
type WholeStoreHead =
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable'; readonly reason: string }
  | { readonly kind: 'head'; readonly head: string };

/** One read-only git introspection; `null` on any failure (never throws). */
function gitProbe(root: string, args: readonly string[]): string | null {
  try {
    const out = execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).toString().trim();
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

/**
 * One read-only probe of the object database: does it contain ANY commit
 * object (loose or packed, reachable or not)? An unborn repository with
 * staged content has blobs/trees but no commit; a repository whose current
 * branch ref was deleted still holds its commit objects. `null` means the
 * object DB itself cannot be enumerated (fail-closed unreadable).
 */
function repoHasAnyCommit(root: string): boolean | null {
  try {
    const out = execFileSync('git', ['cat-file', '--batch-all-objects', '--batch-check=%(objecttype)'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).toString();
    return out.split('\n').some((line) => line.trim() === 'commit');
  } catch {
    return null;
  }
}

/**
 * Resolve the state of the root's OWN repository storage with ONE explainable
 * criterion, so that "no storage", "damaged storage" and "legal unborn repo"
 * are never conflated (PO-S29-A-05 case C):
 *
 *   1. no `<root>/.git` entry at all → absent (pass). The root has no
 *      repository storage, so no published unit can exist under it. This is a
 *      POSITIVE finding, not a skipped check: the guard is root-bound (the same
 *      root the publisher commits into), so a parent/sibling repository is
 *      never this root's Evidence store.
 *   2. `.git` exists but `git rev-parse --git-dir` fails → unreadable
 *      (fail-closed). The storage entry claims to exist yet the repository
 *      metadata cannot be resolved (dangling gitfile, unreadable gitdir).
 *      This is the state a broad `rev-parse --verify HEAD` catch used to
 *      swallow as "absent".
 *   3. gitdir resolves and HEAD names a COMMIT object → that HEAD. The
 *      resolved HEAD's OBJECT TYPE is part of the determination: a HEAD that
 *      `rev-parse --verify HEAD` accepts but whose object is NOT a commit
 *      (e.g. a branch ref overwritten with an existing tree object —
 *      `git cat-file -t HEAD` reports `tree`, `HEAD^{commit}` fails, and
 *      `git ls-tree -r <tree> -- <scope>` yields an EMPTY set) is DAMAGED
 *      storage, never an empty store (S29-RECHECK-F-001, PO-S29-A-05 case C).
 *   4. gitdir resolves, HEAD has no commit, and `symbolic-ref -q HEAD` names a
 *      branch → the object database is probed for ANY commit object (loose or
 *      packed, reachable or not):
 *        - none → absent (pass): a legal unborn repository (with or without
 *          staged content) has never had a commit, so no published unit can
 *          exist under it;
 *        - some → unreadable (fail-closed): HEAD names a branch with no
 *          reachable commit while the repository HAS history — a dangling
 *          HEAD (e.g. the named branch ref was deleted: `rev-parse --verify
 *          HEAD` fails yet `symbolic-ref -q HEAD` succeeds). The published
 *          units' objects may still exist unreachable, so "no unit can
 *          exist" is NOT provable — never read the store as absent;
 *        - unenumerable → unreadable (fail-closed): the object DB itself
 *          cannot be read.
 *   5. gitdir resolves but HEAD is neither a commit nor an attached branch →
 *      unreadable (fail-closed): damaged HEAD metadata.
 *
 * Steps 2/4/5 (and the non-commit HEAD branch of step 3) are the same
 * judgement applied in order, not near-copies: "does the storage entry
 * resolve?" then "does HEAD name a commit, a provably unborn branch, or
 * damage?".
 */
function resolveWholeStoreHead(root: string): WholeStoreHead {
  if (!existsSync(join(root, '.git'))) return { kind: 'absent' };
  if (gitProbe(root, ['rev-parse', '--git-dir']) === null) {
    return {
      kind: 'unreadable',
      reason: `the other-side store's repository metadata exists but its gitdir cannot be resolved (git rev-parse --git-dir failed at ${root}) — damaged storage, never an empty store`,
    };
  }
  const head = gitProbe(root, ['rev-parse', '--verify', 'HEAD']);
  if (head !== null) {
    // (S29-RECHECK-F-001 / PO-S29-A-05 case C) The resolved HEAD's OBJECT
    // TYPE is part of the storage-state determination: only a HEAD that names
    // a COMMIT object is a readable store. A HEAD that `rev-parse --verify
    // HEAD` accepts but whose object is NOT a commit — e.g. refs/heads/<b>
    // overwritten with an existing tree object, so `git cat-file -t HEAD`
    // reports `tree`, `HEAD^{commit}` fails and `git ls-tree -r <tree> --
    // <scope>` yields an EMPTY set — is DAMAGED storage, never an empty store.
    const objectType = gitProbe(root, ['cat-file', '-t', 'HEAD']);
    if (objectType !== 'commit') {
      return {
        kind: 'unreadable',
        reason: `the other-side store's gitdir resolves at ${root} but its HEAD does not name a commit object (git cat-file -t HEAD reports ${objectType === null ? 'an unreadable/non-existent object' : JSON.stringify(objectType)} — e.g. a branch ref overwritten with an existing tree object, where rev-parse --verify HEAD succeeds but HEAD^{commit} fails) — damaged storage, never an empty store`,
      };
    }
    return { kind: 'head', head };
  }
  if (gitProbe(root, ['symbolic-ref', '-q', 'HEAD']) !== null) {
    // HEAD names a branch, but no commit is reachable through it. "Unborn"
    // (absent → pass) is ONLY provable when the object database holds NO
    // commit object at all. A repository that HAS history while its HEAD's
    // branch is dangling — e.g. the named branch ref was deleted, so
    // `git rev-parse --verify HEAD` fails yet `git symbolic-ref -q HEAD`
    // still succeeds — is a DAMAGED store: the published units' objects may
    // still exist unreachable, so "no unit can exist" is NOT provable.
    // Fail-closed unreadable (PO-S29-A-05 case C).
    const hasCommit = repoHasAnyCommit(root);
    if (hasCommit === false) return { kind: 'absent' };
    if (hasCommit === true) {
      return {
        kind: 'unreadable',
        reason: `the other-side store's gitdir resolves at ${root} but its HEAD names a branch with no reachable commit while the object database still contains commit objects (dangling HEAD: the named branch ref is missing/deleted) — damaged storage, never an empty store`,
      };
    }
    return {
      kind: 'unreadable',
      reason: `the other-side store's gitdir resolves at ${root} but its object database cannot be enumerated (git cat-file --batch-all-objects failed) — damaged storage, never an empty store`,
    };
  }
  return {
    kind: 'unreadable',
    reason: `the other-side store's gitdir resolves at ${root} but its HEAD metadata is neither a commit nor an attached branch — damaged storage, never an empty store`,
  };
}

/** The ONE operational Review Finding fact-id prefix (the SAME handler-derived identity). */
const REVIEW_FINDING_FACT_PREFIX = 'mes:fact:finding:';

/**
 * (S33-B-T01) Is this occupancy HIT covered by the NARROW Review exemption?
 *
 * Every condition is mechanical and closed; a mismatch is NOT exempt (the hit
 * stays a typed conflict):
 *   - the family is exactly `execute.stage_review` and the outcome non-`PASS`;
 *   - the written delta is EXACTLY the one operational `finding` whose fact_id
 *     is the declared exempt identity (never `result` / `stage`, never a
 *     multi-fact delta, never a foreign fact kind);
 *   - the hit IS that declared finding identity, and its Review identity suffix
 *     (the part after `mes:fact:finding:<stageId>:`) equals the declared one.
 *
 * The "exact unit carries BOTH the result and the finding side of the SAME
 * Review identity" half of the owner rule is proven by the caller (the Review
 * exit discrimination over the reconstructed trusted views) and handed in as
 * this in-memory context — the predicate never becomes a second pairing
 * discriminator and never skips the scan itself.
 */
function isExemptReviewFinding(
  facts: readonly MesFactEnvelope[],
  exemption: CrossSourceOccupancyExemption | undefined,
  hit: string,
): boolean {
  if (exemption === undefined) return false;
  if (exemption.family !== 'execute.stage_review') return false;
  if (exemption.outcome !== 'FINDINGS' && exemption.outcome !== 'BLOCKED') return false;
  if (typeof exemption.reviewIdentity !== 'string' || exemption.reviewIdentity.length === 0) return false;
  if (exemption.findingFactId !== hit) return false;
  if (facts.length !== 1) return false;
  const only = facts[0];
  if (only.fact_kind !== 'finding' || only.fact_id !== hit) return false;
  if (!hit.startsWith(REVIEW_FINDING_FACT_PREFIX)) return false;
  const stageAndIdentity = hit.slice(REVIEW_FINDING_FACT_PREFIX.length);
  const separator = stageAndIdentity.indexOf(':');
  if (separator <= 0 || separator === stageAndIdentity.length - 1) return false;
  return stageAndIdentity.slice(separator + 1) === exemption.reviewIdentity;
}

/** Check the OTHER side (the controlled Evidence layout) for the written identities. */
function checkEvidenceOtherSide(
  root: string,
  facts: readonly MesFactEnvelope[],
  exemption: CrossSourceOccupancyExemption | undefined,
): CrossSourceOccupancyVerdict {
  const written = new Set(facts.map((fact) => fact.fact_id));
  if (written.size === 0) return { kind: 'pass' };
  const scopes = occupancyScopesOf(facts);
  if (scopes.length === 0) return { kind: 'pass' };
  const store = resolveWholeStoreHead(root);
  if (store.kind === 'unreadable') return { kind: 'unreadable', reason: store.reason };
  if (store.kind === 'absent') return { kind: 'pass' };
  const head = store.head;
  for (const scopeEntry of scopes) {
    const scanned = scanScopeFacts(root, head, scopeEntry);
    if (!scanned.ok) {
      return { kind: 'unreadable', reason: scanned.reason };
    }
    for (const id of scanned.factIds) {
      if (!written.has(id)) continue;
      // The scan still runs; only the declared operational Review Finding
      // identity of THIS Review is exempt (see isExemptReviewFinding).
      if (isExemptReviewFinding(facts, exemption, id)) continue;
      return { kind: 'conflict', factId: id };
    }
  }
  return { kind: 'pass' };
}

/**
 * THE ONE shared cross-source occupancy predicate (PO-S29-A-06): both durable
 * write entries call THIS export, so a constant-no-occupancy mutation fails
 * open on BOTH directions' (a) hit legs — a guard wired into only one entry
 * would leave the other leg green under the same mutation.
 */
export function resolveCrossSourceOccupancy(
  root: string,
  facts: readonly MesFactEnvelope[],
  otherSide: CrossSourceOccupancyOtherSide,
): CrossSourceOccupancyVerdict {
  if (otherSide.side === 'mes') {
    const written = new Set(facts.map((fact) => fact.fact_id));
    if (written.size === 0) return { kind: 'pass' };
    const hit = otherSide.facts.find((fact) => written.has(fact.fact_id));
    return hit === undefined ? { kind: 'pass' } : { kind: 'conflict', factId: hit.fact_id };
  }
  return checkEvidenceOtherSide(root, facts, otherSide.exemption);
}
