/**
 * S12-A-T02 Project terminal family adapter (PO-S12-A-03 / PO-S12-A-04).
 *
 * The ONE Project terminal family module, registered under the closed family
 * key `terminal` in family-registry.ts (`EVIDENCE_FAMILY_MODULES.terminal =
 * 'family-terminal'`). Its closed adapter surface is EXACTLY the registry's
 * declared member set `validate | serialize | rebuild` — the module loads
 * through the registry's closed mapping with no missing/extra surface member.
 *
 * Unit identity: family `terminal` + a DELIVERY-scoped subject (opaque
 * delivery cycle, no stage_id). The unit's closed `facts` declare exactly ONE
 * durable terminal output, its closed `relations` declare the family's typed
 * relation edges, and its `basis` carries ONE exact accepted Plan blob per
 * planned Stage (different Stages may legitimately carry different Git heads):
 *
 *   - `project_ready`   — the ONLY durable terminal output (one per cycle);
 *   - `terminal-stage-result` (stage → Review result ref) — the real support's
 *     `result_ref`;
 *   - `terminal-stage-verification` (stage → PVR ref) — the accepted
 *     generation's PLAN_READY verification ref the support binds;
 *   - `terminal-succession` (terminal → predecessor terminal fact id) — a
 *     newly written chain successor (absent → `null` new chain root);
 *   - `terminal-legacy-anchor` (terminal) — a retained pre-update
 *     `legacy_cycle_anchor`: the predecessor field stays OMITTED (read-only
 *     compatibility root), never backfilled to `null`.
 *
 * (S30-A-T02 / PO-S30-A-03..04) The planned Stage set is NOT a fact: it is the
 * EXACT Stage-ID key set of the two per-Stage relation kinds (each Stage
 * carries one result edge AND one verification edge, equal non-empty key sets).
 * A terminal never produces an accepted-stage support (`stage`) fact, and
 * `rebuild` returns exactly ONE terminal envelope whose `git_basis` is
 * terminal METADATA assembled deterministically from the canonical ordering of
 * the exact basis triples — never assigned to a Stage.
 *
 * REUSE, never re-implement:
 *   - the per-Stage accepted binding, the basis↔support mapping and the
 *     byte-exact Plan blob read-back belong to the publisher's real-support
 *     resolution over the merged carriers (published Evidence views ∪ durable
 *     MES facts), which then hands the deduced unit to this adapter;
 *   - the support closure, the duplicate cohort and the predecessor chain /
 *     unique-tip semantics are judged by the EXISTING terminal oracles
 *     (`verifyProjectReadySupportError` /
 *     `verifyProjectReadySuccessionGraphError`) over the MERGED real carriers,
 *     never by a self-authored view set and never by a second terminal
 *     algorithm.
 *
 * Family closure is enforced across ALL three adapter operations: `validate`,
 * `serialize` and `rebuild` all fail closed typed on out-of-closure family /
 * scope / field / fact / relation kind — never only at the validate gate.
 */
import {
  EvidenceError,
  serializeEvidenceUnit,
  validateEvidenceUnit,
  type EvidenceErrorCode,
  type EvidenceUnit,
} from './flow-evidence';
import type { MesFactEnvelope } from '../mes/types';
import { FRONTEND_OBSERVATION_FACT_KIND, parseFrontendObservationReference } from './frontend-handoff';
import { FULL_REGRESSION_FACT_KIND, parseFullRegressionReference } from './full-regression';

/** The one Project terminal family key (closed). */
const TERMINAL_FAMILY_KEY = 'terminal';

/** Closed supported relation-kind set of the terminal family. */
const SUPPORTED_TERMINAL_RELATION_KINDS = new Set([
  'terminal-stage-result',
  'terminal-stage-verification',
  'terminal-succession',
  'terminal-legacy-anchor',
]);

/** Closed supported durable fact-kind set of the terminal family. */
const SUPPORTED_TERMINAL_FACT_KINDS = new Set([
  'project_ready',
  FRONTEND_OBSERVATION_FACT_KIND,
  FULL_REGRESSION_FACT_KIND,
]);

const CANONICAL_STAGE_ID_RE = /^S\d+$/;

function fail(code: EvidenceErrorCode, message: string): never {
  throw new EvidenceError(code, message);
}

/** Closed FamilyAdapterShape surface member #1: canonical closed unit validation. */
export function validate(input: unknown): EvidenceUnit {
  const unit = validateEvidenceUnit(input);
  if (unit.family !== TERMINAL_FAMILY_KEY) {
    fail('EVIDENCE.INVALID_UNIT', `family must be ${TERMINAL_FAMILY_KEY}, received ${JSON.stringify(unit.family)}`);
  }
  if (unit.subject.kind !== 'delivery') {
    fail('EVIDENCE.INVALID_SUBJECT', 'terminal units require a delivery-scoped subject (canonical delivery-scope unit identity)');
  }
  // The family owns its closed relation vocabulary: an out-of-closure relation
  // kind is typed no-write at validate (and therefore at serialize and rebuild,
  // which both enter through validate).
  for (const relation of unit.relations) {
    if (!SUPPORTED_TERMINAL_RELATION_KINDS.has(relation.kind)) {
      fail(
        'EVIDENCE.INVALID_RELATION',
        `terminal family does not support relation kind ${JSON.stringify(relation.kind)} — supported set is terminal-stage-result | terminal-stage-verification | terminal-succession | terminal-legacy-anchor (an out-of-closure relation kind is typed no-write)`,
      );
    }
  }
  // Closed fact multiset: exactly ONE project_ready terminal + at least one
  // canonical Stage-ID accepted-stage support.
  const foreignFacts = unit.facts.filter((fact) => !SUPPORTED_TERMINAL_FACT_KINDS.has(fact.fact_kind));
  if (foreignFacts.length > 0) {
    fail(
      'EVIDENCE.INVALID_FACT',
      `terminal family does not support fact kind ${JSON.stringify(foreignFacts[0].fact_kind)} — the terminal output set is exactly ONE project_ready terminal: an accepted-stage support (stage) is never a terminal OUTPUT (the planned set is carried by the family's own terminal-stage-result / terminal-stage-verification relation keys, and the real support stays with its own accepted binding)`,
    );
  }
  const terminalFacts = unit.facts.filter((fact) => fact.fact_kind === 'project_ready');
  if (terminalFacts.length !== 1) {
    fail('EVIDENCE.INVALID_FACT', `terminal unit must declare exactly ONE project_ready terminal fact (found ${terminalFacts.length})`);
  }
  const terminalRef = terminalFacts[0].ref;
  // (S125-C) At most ONE source-traceable frontend observation may accompany
  // the terminal output. It is an observation only: `rebuild` ignores it, so
  // MES / support closure / currentness are never affected. A malformed
  // observation locator is typed no-write.
  const frontendFacts = unit.facts.filter((fact) => fact.fact_kind === FRONTEND_OBSERVATION_FACT_KIND);
  if (frontendFacts.length > 1) {
    fail('EVIDENCE.INVALID_FACT', `terminal unit may declare at most ONE ${FRONTEND_OBSERVATION_FACT_KIND} fact (found ${frontendFacts.length})`);
  }
  if (frontendFacts.length === 1 && parseFrontendObservationReference(frontendFacts[0].ref) === undefined) {
    fail('EVIDENCE.INVALID_FACT', `terminal unit ${FRONTEND_OBSERVATION_FACT_KIND} fact carries no canonical observation locator`);
  }
  // (S132-B-T01) At most ONE derived `full_regression` evidence reference may
  // accompany the terminal output. It binds the delivery-boundary record's
  // `commit + path + sha256` plus the per-item disposition register (empty when
  // the run had no failure). A malformed reference is typed no-write, and
  // `rebuild` ignores it: MES / support closure / currentness are unchanged.
  const fullRegressionFacts = unit.facts.filter((fact) => fact.fact_kind === FULL_REGRESSION_FACT_KIND);
  if (fullRegressionFacts.length > 1) {
    fail('EVIDENCE.INVALID_FACT', `terminal unit may declare at most ONE ${FULL_REGRESSION_FACT_KIND} fact (found ${fullRegressionFacts.length})`);
  }
  if (fullRegressionFacts.length === 1 && parseFullRegressionReference(fullRegressionFacts[0].ref) === undefined) {
    fail('EVIDENCE.INVALID_FACT', `terminal unit ${FULL_REGRESSION_FACT_KIND} fact carries no canonical record reference (commit + path + sha256 + per-item disposition)`);
  }
  // (S30-A-T02 / PO-S30-A-03) The planned set is the EXACT Stage-ID key set of
  // the two per-Stage relation kinds: every Stage carries exactly one result
  // edge AND one verification edge, the two key sets are equal and non-empty.
  // A Stage appearing on only one side (missing edge), a duplicate edge, a
  // non-canonical key or a dangling/absent target is typed no-write.
  const resultKeys = new Set<string>();
  const verificationKeys = new Set<string>();
  for (const relation of unit.relations) {
    if (relation.kind !== 'terminal-stage-result' && relation.kind !== 'terminal-stage-verification') continue;
    if (!CANONICAL_STAGE_ID_RE.test(relation.source_ref)) {
      fail(
        'EVIDENCE.INVALID_RELATION',
        `${relation.kind} must originate at a canonical Stage ID (/^S\\d+$/), received ${JSON.stringify(relation.source_ref)} — dangling support is typed no-write`,
      );
    }
    if (relation.target_ref === undefined) {
      fail('EVIDENCE.INVALID_RELATION', `${relation.kind} for Stage ${JSON.stringify(relation.source_ref)} must name its exact target ref (a missing target is typed no-write)`);
    }
    const keys = relation.kind === 'terminal-stage-result' ? resultKeys : verificationKeys;
    if (keys.has(relation.source_ref)) {
      fail('EVIDENCE.INVALID_RELATION', `terminal unit declares a duplicate ${relation.kind} for Stage ${JSON.stringify(relation.source_ref)} — exactly one edge per Stage`);
    }
    keys.add(relation.source_ref);
  }
  if (resultKeys.size === 0 || verificationKeys.size === 0) {
    fail('EVIDENCE.INVALID_RELATION', 'terminal unit must declare at least one planned Stage through BOTH terminal-stage-result and terminal-stage-verification relations (the planned set is non-empty)');
  }
  for (const stageId of resultKeys) {
    if (!verificationKeys.has(stageId)) {
      fail(
        'EVIDENCE.INVALID_RELATION',
        `Stage ${JSON.stringify(stageId)} carries a terminal-stage-result edge but no terminal-stage-verification edge — every planned Stage needs BOTH exact refs`,
      );
    }
  }
  for (const stageId of verificationKeys) {
    if (!resultKeys.has(stageId)) {
      fail(
        'EVIDENCE.INVALID_RELATION',
        `Stage ${JSON.stringify(stageId)} carries a terminal-stage-verification edge but no terminal-stage-result edge — every planned Stage needs BOTH exact refs`,
      );
    }
  }
  // The chain predecessor edge is at most one, sourced at the declared
  // terminal; a retained legacy anchor is a distinct, mutually exclusive shape.
  const successions = unit.relations.filter((relation) => relation.kind === 'terminal-succession');
  const anchors = unit.relations.filter((relation) => relation.kind === 'terminal-legacy-anchor');
  if (successions.length > 1 || anchors.length > 1) {
    fail('EVIDENCE.INVALID_RELATION', 'terminal unit may carry at most ONE terminal-succession and at most ONE terminal-legacy-anchor relation');
  }
  if (successions.length > 0 && anchors.length > 0) {
    fail('EVIDENCE.INVALID_RELATION', 'terminal unit must not carry both a terminal-succession and a terminal-legacy-anchor relation');
  }
  if (successions.length === 1) {
    if (successions[0].source_ref !== terminalRef || successions[0].target_ref === undefined) {
      fail('EVIDENCE.INVALID_RELATION', 'terminal-succession must originate at the declared project_ready terminal and name its exact predecessor fact id');
    }
  }
  if (anchors.length === 1) {
    if (anchors[0].source_ref !== terminalRef || anchors[0].target_ref !== undefined) {
      fail('EVIDENCE.INVALID_RELATION', 'terminal-legacy-anchor must originate at the declared project_ready terminal and carry no predecessor target (the field stays omitted)');
    }
  }
  return unit;
}

/** Closed FamilyAdapterShape surface member #2: canonical closed serialization. */
export function serialize(unit: EvidenceUnit): string {
  // Family closure applies to serialize too: an out-of-closure unit never
  // reaches the canonical serializer (typed no-write).
  return serializeEvidenceUnit(validate(unit));
}

/** Closed FamilyAdapterShape surface member #3: the family relation rebuild entry. */
export function rebuild(unit: EvidenceUnit): readonly unknown[] {
  return buildTerminalEnvelopes(validate(unit));
}

function buildTerminalEnvelopes(unit: EvidenceUnit): readonly MesFactEnvelope[] {
  const cycle = unit.subject.kind === 'delivery' ? unit.subject.delivery_cycle_id : undefined;
  if (cycle === undefined) {
    fail('EVIDENCE.INVALID_SUBJECT', 'terminal units require a delivery subject');
  }
  // (S30-A-T02 / PO-S30-A-03/04) The unit's basis carries ONE exact accepted
  // Plan blob per planned Stage (`ref` = the Stage support's own git head,
  // `path` = accepted_plan_ref, `sha256` = plan_digest). Different Stages may
  // legitimately carry different Git heads and their own settlement order, so
  // no single head is privileged: the terminal's own `git_basis` is assembled
  // DETERMINISTICALLY from the canonical ordering of the exact basis triples
  // (never from insertion order) and is terminal METADATA only — it is never
  // assigned to, or read back as, any Stage's basis. The per-Stage
  // basis↔support mapping and the byte-exact Plan blob read-back belong to the
  // publisher's real-support resolution; this adapter never invents Stage
  // support facts.
  const exactBasis = [...unit.basis]
    .map((entry) => `${entry.ref}@${entry.path}@${entry.sha256}`)
    .sort();
  const canonicalHead = exactBasis[0].split('@')[0];
  const gitBasis = { head: canonicalHead, branch: 'HEAD', worktree: '.' } as const;

  const planned = [...resultKeysOf(unit)].sort();
  const terminalFact = unit.facts.find((fact) => fact.fact_kind === 'project_ready')!;
  const succession = unit.relations.find((relation) => relation.kind === 'terminal-succession');
  const legacyAnchor = unit.relations.find((relation) => relation.kind === 'terminal-legacy-anchor');
  const terminalEnvelope: MesFactEnvelope = {
    schema_version: 2,
    fact_id: terminalFact.ref,
    fact_kind: 'project_ready',
    created_by: 'brain',
    authority_refs: [],
    planned_stage_ids: planned,
    delivery_cycle_id: cycle,
    git_basis: gitBasis,
    // A newly written chain root carries an explicit `null`; a chain successor
    // carries its exact predecessor; a retained legacy anchor OMITS the field.
    ...(succession !== undefined
      ? { supersedes_project_ready_ref: succession.target_ref as string }
      : legacyAnchor !== undefined
        ? {}
        : { supersedes_project_ready_ref: null }),
  } as MesFactEnvelope;

  // (S30-A-T02 / PO-S30-A-04) The terminal rebuild returns exactly ONE
  // envelope: it produces no accepted-stage support, and it can never certify
  // its own closure from a self-authored view set. The full support closure,
  // duplicate cohort and predecessor chain are judged by the existing owners
  // over the MERGED real carriers (published Evidence views ∪ durable MES
  // facts) at the publisher / read projection.
  return [terminalEnvelope];
}

/** The planned Stage-ID key set of the family's own per-Stage relation pair. */
function resultKeysOf(unit: EvidenceUnit): ReadonlySet<string> {
  return new Set(
    unit.relations
      .filter((relation) => relation.kind === 'terminal-stage-result')
      .map((relation) => relation.source_ref),
  );
}
