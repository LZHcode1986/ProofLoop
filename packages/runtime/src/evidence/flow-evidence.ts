/**
 * Flow Evidence core: closed unit schema, family closed set, controlled path
 * layout, typed errors and canonical serialization (S11-A-T01 / PO-S11-A-01).
 *
 * P1 non-Execute Flow formal results (Planning / Stage Review / Project
 * terminal / HUMAN_REQUIRED) are published as closed Git Evidence units under
 * a controlled mechanical purpose and read back by exact ref + digest. This
 * module owns ONLY the machine-consumed closed shapes and deterministic
 * serialization; the single-owner semantics, the `evidence_binding` shape and
 * the transport/persistence rules are declared by the Framework owner
 * (.agents/contracts/brain/automation/runtime.md#/entities/flow-evidence-owner).
 *
 * Every invalid input fails closed typed (EvidenceError) and no-write: an
 * unknown field (top-level or nested), an unknown family, a non-root-bound
 * path, a missing basis, an unknown producer role or a malformed unit is
 * rejected, never guessed, never silently extended.
 */
import { isNonEmptyString } from '../mes/semantic-event-common';
export const EVIDENCE_FAMILY_KEYS = ['planning', 'review', 'terminal', 'human-required'] as const;
export type EvidenceFamilyKey = (typeof EVIDENCE_FAMILY_KEYS)[number];

/** Closed legitimate producer-role set for formal non-Execute results (owner: evidence_producer_roles). */
export const EVIDENCE_PRODUCER_ROLES = ['brain', 'stage-plan-verifier', 'stage-reviewer'] as const;
export type EvidenceProducerRole = (typeof EVIDENCE_PRODUCER_ROLES)[number];

/** Closed top-level unit fields (owner: evidence_unit_fields). */
export const EVIDENCE_UNIT_FIELDS = ['family', 'subject', 'basis', 'facts', 'relations', 'provenance'] as const;

/**
 * Closed subject scope kinds (owner: `evidence_unit_subject_kinds` /
 * `evidence_binding_subject_kinds`). Unit and binding subjects share ONE
 * closure: stage scope (canonical stage id + opaque delivery_cycle_id) or
 * delivery scope (opaque delivery_cycle_id) — never a stage-only subset.
 */
export const EVIDENCE_SUBJECT_KINDS = ['stage', 'delivery'] as const;
export type EvidenceSubjectKind = (typeof EVIDENCE_SUBJECT_KINDS)[number];

/** Closed typed error-code set (owner: evidence_error_codes). */
export const EVIDENCE_ERROR_CODES = [
  'EVIDENCE.UNKNOWN_FIELD',
  'EVIDENCE.UNKNOWN_FAMILY',
  'EVIDENCE.INVALID_UNIT',
  'EVIDENCE.MISSING_BASIS',
  'EVIDENCE.INVALID_SUBJECT',
  'EVIDENCE.INVALID_BASIS',
  'EVIDENCE.INVALID_FACT',
  'EVIDENCE.INVALID_RELATION',
  'EVIDENCE.INVALID_PROVENANCE',
  'EVIDENCE.INVALID_UNIT_ID',
  'EVIDENCE.INVALID_PATH',
  'EVIDENCE.PATH_ESCAPE',
  'EVIDENCE.PATH_PROTECTED',
  'EVIDENCE.INVALID_REF',
  'EVIDENCE.INVALID_SCOPE',
  'EVIDENCE.READ_FAILED',
  'EVIDENCE.DIGEST_MISMATCH',
  'EVIDENCE.SCOPE_MISMATCH',
  'EVIDENCE.UNTRUSTED_SOURCE',
  'EVIDENCE.ADAPTER_MISSING',
  'EVIDENCE.ADAPTER_LOAD_FAILED',
  'EVIDENCE.ADAPTER_SHAPE',
] as const;
export type EvidenceErrorCode = (typeof EVIDENCE_ERROR_CODES)[number];

export class EvidenceError extends Error {
  public readonly code: EvidenceErrorCode;

  constructor(code: EvidenceErrorCode, message: string) {
    super(message);
    this.name = 'EvidenceError';
    this.code = code;
  }
}

/**
 * Exact Evidence ref: commit + root-relative path + content SHA-256. The
 * reader accepts ONLY a ref of this shape and never re-derives it from
 * filenames, timestamps, insertion order or Git history position.
 */
export interface EvidenceExactRef {
  readonly commit: string;
  readonly path: string;
  readonly sha256: string;
}

/**
 * Unit subject: stage-scoped (stage-local families) or delivery-scoped
 * (Project terminal family), always bound to one opaque delivery cycle.
 */
export type EvidenceSubject =
  | { readonly kind: 'stage'; readonly stage_id: string; readonly delivery_cycle_id: string }
  | { readonly kind: 'delivery'; readonly delivery_cycle_id: string };

/** Closed basis entry: an exact authoritative basis (Plan `HEAD:path + sha256`, integrated snapshot, Map ref). */
export interface EvidenceBasisRef {
  readonly ref: string;
  readonly path: string;
  readonly sha256: string;
}

/** Closed fact shape: a durable fact identity with its kind. */
export interface EvidenceFact {
  readonly fact_kind: string;
  readonly ref: string;
}

/** Closed relation shape: a kind plus exact source/target refs. */
export interface EvidenceRelation {
  readonly kind: string;
  readonly source_ref: string;
  readonly target_ref?: string;
}

/**
 * Structured producer provenance: a closed legitimate producer role plus
 * non-empty source refs. A unit never carries narrative, transport metadata
 * or mutable execution state; source authenticity is verified by the exact
 * reader against the explicit trusted refs of the read request.
 */
export interface EvidenceProvenance {
  readonly producer_role: string;
  readonly source_refs: readonly string[];
}

/** Closed Evidence unit. Every field is closed; unknown fields fail closed. */
export interface EvidenceUnit {
  readonly family: EvidenceFamilyKey;
  readonly subject: EvidenceSubject;
  readonly basis: readonly EvidenceBasisRef[];
  readonly facts: readonly EvidenceFact[];
  readonly relations: readonly EvidenceRelation[];
  readonly provenance: EvidenceProvenance;
}

const SHA1_RE = /^[a-f0-9]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const STAGE_RE = /^S\d+$/;
const CYCLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const UNIT_ID_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

function fail(code: EvidenceErrorCode, message: string): never {
  throw new EvidenceError(code, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reject any key outside the closed per-shape field set (typed no-write). */
function assertClosedFields(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(value)) {
    if (!(allowed as readonly string[]).includes(key)) {
      fail('EVIDENCE.UNKNOWN_FIELD', `unknown ${label} field "${key}"`);
    }
  }
}

/** Root-relative path shape (no absolute, no escape segments, no control chars). */
function assertRelativeShape(value: unknown, code: EvidenceErrorCode, label: string): string {
  if (!isNonEmptyString(value) || CONTROL_CHARS_RE.test(value)) {
    fail(code, `${label} must be a non-empty root-relative path without control characters`);
  }
  if (value.startsWith('/') || value.includes('\\')) {
    fail(code, `${label} must be a root-relative path: ${JSON.stringify(value)}`);
  }
  const segments = value.split('/');
  if (segments.some((segment) => segment === '..' || segment === '.' || segment.length === 0)) {
    fail(code, `${label} must be a canonical root-relative path: ${JSON.stringify(value)}`);
  }
  return value;
}

export function isEvidenceFamilyKey(value: unknown): value is EvidenceFamilyKey {
  return typeof value === 'string' && (EVIDENCE_FAMILY_KEYS as readonly string[]).includes(value);
}

function validateSubject(value: unknown): EvidenceSubject {
  if (!isRecord(value)) fail('EVIDENCE.INVALID_SUBJECT', 'subject must be an object');
  assertClosedFields(value, ['kind', 'stage_id', 'delivery_cycle_id'], 'subject');
  if (value.kind === 'stage') {
    const stageId = value.stage_id;
    const cycle = value.delivery_cycle_id;
    if (!isNonEmptyString(stageId) || !STAGE_RE.test(stageId)) {
      fail('EVIDENCE.INVALID_SUBJECT', `stage subject requires a canonical stage id (S<digits>), received ${JSON.stringify(stageId)}`);
    }
    if (!isNonEmptyString(cycle) || !CYCLE_RE.test(cycle)) {
      fail('EVIDENCE.INVALID_SUBJECT', `stage subject requires a non-empty opaque delivery_cycle_id, received ${JSON.stringify(cycle)}`);
    }
    return { kind: 'stage', stage_id: stageId, delivery_cycle_id: cycle };
  }
  if (value.kind === 'delivery') {
    const cycle = value.delivery_cycle_id;
    if (!isNonEmptyString(cycle) || !CYCLE_RE.test(cycle)) {
      fail('EVIDENCE.INVALID_SUBJECT', `delivery subject requires a non-empty opaque delivery_cycle_id, received ${JSON.stringify(cycle)}`);
    }
    if (value.stage_id !== undefined) {
      fail('EVIDENCE.INVALID_SUBJECT', 'delivery subject must not carry stage_id');
    }
    return { kind: 'delivery', delivery_cycle_id: cycle };
  }
  fail('EVIDENCE.INVALID_SUBJECT', `subject.kind must be one of ${EVIDENCE_SUBJECT_KINDS.join('|')}, received ${JSON.stringify(value.kind)}`);
}

function validateBasisRef(value: unknown): EvidenceBasisRef {
  if (!isRecord(value)) fail('EVIDENCE.INVALID_BASIS', 'basis entries must be objects');
  assertClosedFields(value, ['ref', 'path', 'sha256'], 'basis');
  const ref = value.ref;
  const pathValue = value.path;
  const sha256 = value.sha256;
  if (!isNonEmptyString(ref) || !SHA1_RE.test(ref)) {
    fail('EVIDENCE.INVALID_BASIS', `basis.ref must be a 40-char lowercase hex commit SHA, received ${JSON.stringify(ref)}`);
  }
  const relativePath = assertRelativeShape(pathValue, 'EVIDENCE.INVALID_BASIS', 'basis.path');
  if (!isNonEmptyString(sha256) || !SHA256_RE.test(sha256)) {
    fail('EVIDENCE.INVALID_BASIS', `basis.sha256 must be a 64-char lowercase hex SHA-256, received ${JSON.stringify(sha256)}`);
  }
  return { ref, path: relativePath, sha256 };
}

function validateFact(value: unknown): EvidenceFact {
  if (!isRecord(value)) fail('EVIDENCE.INVALID_FACT', 'facts entries must be objects');
  assertClosedFields(value, ['fact_kind', 'ref'], 'fact');
  const factKind = value.fact_kind;
  const ref = value.ref;
  if (!isNonEmptyString(factKind) || CONTROL_CHARS_RE.test(factKind)) {
    fail('EVIDENCE.INVALID_FACT', `fact.fact_kind must be a non-empty string without control characters, received ${JSON.stringify(factKind)}`);
  }
  if (!isNonEmptyString(ref) || CONTROL_CHARS_RE.test(ref)) {
    fail('EVIDENCE.INVALID_FACT', `fact.ref must be a non-empty string without control characters, received ${JSON.stringify(ref)}`);
  }
  return { fact_kind: factKind, ref };
}

function validateRelation(value: unknown): EvidenceRelation {
  if (!isRecord(value)) fail('EVIDENCE.INVALID_RELATION', 'relations entries must be objects');
  assertClosedFields(value, ['kind', 'source_ref', 'target_ref'], 'relation');
  const kind = value.kind;
  const sourceRef = value.source_ref;
  const targetRef = value.target_ref;
  if (!isNonEmptyString(kind) || CONTROL_CHARS_RE.test(kind)) {
    fail('EVIDENCE.INVALID_RELATION', `relation.kind must be a non-empty string without control characters, received ${JSON.stringify(kind)}`);
  }
  if (!isNonEmptyString(sourceRef) || CONTROL_CHARS_RE.test(sourceRef)) {
    fail('EVIDENCE.INVALID_RELATION', `relation.source_ref must be a non-empty string without control characters, received ${JSON.stringify(sourceRef)}`);
  }
  if (targetRef !== undefined && (!isNonEmptyString(targetRef) || CONTROL_CHARS_RE.test(targetRef))) {
    fail('EVIDENCE.INVALID_RELATION', `relation.target_ref must be a non-empty string without control characters, received ${JSON.stringify(targetRef)}`);
  }
  return targetRef === undefined ? { kind, source_ref: sourceRef } : { kind, source_ref: sourceRef, target_ref: targetRef };
}

function validateProvenance(value: unknown): EvidenceProvenance {
  if (!isRecord(value)) fail('EVIDENCE.INVALID_PROVENANCE', 'provenance must be an object');
  assertClosedFields(value, ['producer_role', 'source_refs'], 'provenance');
  const producerRole = value.producer_role;
  const sourceRefs = value.source_refs;
  if (!isNonEmptyString(producerRole) || !(EVIDENCE_PRODUCER_ROLES as readonly string[]).includes(producerRole)) {
    fail('EVIDENCE.INVALID_PROVENANCE', `provenance.producer_role must be one of ${EVIDENCE_PRODUCER_ROLES.join('|')}, received ${JSON.stringify(producerRole)}`);
  }
  if (!Array.isArray(sourceRefs) || sourceRefs.length === 0) {
    fail('EVIDENCE.INVALID_PROVENANCE', 'provenance.source_refs must be a non-empty array of trusted source refs');
  }
  for (let index = 0; index < sourceRefs.length; index += 1) {
    const sourceRef = sourceRefs[index];
    if (!isNonEmptyString(sourceRef) || CONTROL_CHARS_RE.test(sourceRef)) {
      fail('EVIDENCE.INVALID_PROVENANCE', `provenance.source_refs[${index}] must be a non-empty string without control characters`);
    }
  }
  return { producer_role: producerRole, source_refs: [...sourceRefs] };
}

/** Family/scope compatibility: terminal units are delivery-level; the rest are stage-local. */
function assertFamilySubjectCompatibility(family: EvidenceFamilyKey, subject: EvidenceSubject): void {
  if (family === 'terminal') {
    if (subject.kind !== 'delivery') {
      fail('EVIDENCE.INVALID_SUBJECT', 'terminal family units must carry a delivery subject');
    }
    return;
  }
  if (subject.kind !== 'stage') {
    fail('EVIDENCE.INVALID_SUBJECT', `${family} family units must carry a stage subject`);
  }
}

/**
 * Closed unit validator. Any unknown top-level or nested field, unknown
 * family, unknown producer role, missing or malformed basis/facts/relations/
 * provenance or incompatible family/subject pair fails closed typed and
 * no-write.
 */
export function validateEvidenceUnit(input: unknown): EvidenceUnit {
  if (!isRecord(input)) fail('EVIDENCE.INVALID_UNIT', 'an evidence unit must be a JSON object');
  assertClosedFields(input, EVIDENCE_UNIT_FIELDS, 'evidence unit');
  const family = input.family;
  if (!isEvidenceFamilyKey(family)) {
    fail('EVIDENCE.UNKNOWN_FAMILY', `family must be one of ${EVIDENCE_FAMILY_KEYS.join('|')}, received ${JSON.stringify(family)}`);
  }
  const subject = validateSubject(input.subject);
  assertFamilySubjectCompatibility(family, subject);

  const basisValue = input.basis;
  if (!Array.isArray(basisValue)) fail('EVIDENCE.INVALID_BASIS', 'basis must be an array');
  if (basisValue.length === 0) fail('EVIDENCE.MISSING_BASIS', 'evidence unit requires at least one exact basis (no unit without a basis)');
  const basis = basisValue.map((value, index) => {
    try {
      return validateBasisRef(value);
    } catch (error) {
      if (error instanceof EvidenceError) throw error;
      fail('EVIDENCE.INVALID_BASIS', `basis[${index}] is invalid`);
    }
  });

  const factsValue = input.facts;
  if (!Array.isArray(factsValue)) fail('EVIDENCE.INVALID_FACT', 'facts must be an array');
  const facts = factsValue.map((value) => validateFact(value));

  const relationsValue = input.relations;
  if (!Array.isArray(relationsValue)) fail('EVIDENCE.INVALID_RELATION', 'relations must be an array');
  const relations = relationsValue.map((value) => validateRelation(value));

  const provenance = validateProvenance(input.provenance);

  return { family, subject, basis, facts, relations, provenance };
}

/** Closed deterministic serialization: fixed top-level field order, no whitespace. */
export function serializeEvidenceUnit(unit: EvidenceUnit): string {
  const canonicalBasis = unit.basis.map((entry) => ({ ref: entry.ref, path: entry.path, sha256: entry.sha256 }));
  const canonicalFacts = unit.facts.map((fact) => ({ fact_kind: fact.fact_kind, ref: fact.ref }));
  const canonicalRelations = unit.relations.map((relation) =>
    relation.target_ref === undefined
      ? { kind: relation.kind, source_ref: relation.source_ref }
      : { kind: relation.kind, source_ref: relation.source_ref, target_ref: relation.target_ref },
  );
  const canonicalSubject: Record<string, unknown> =
    unit.subject.kind === 'stage'
      ? { kind: 'stage', stage_id: unit.subject.stage_id, delivery_cycle_id: unit.subject.delivery_cycle_id }
      : { kind: 'delivery', delivery_cycle_id: unit.subject.delivery_cycle_id };
  const canonical: Record<string, unknown> = {
    family: unit.family,
    subject: canonicalSubject,
    basis: canonicalBasis,
    facts: canonicalFacts,
    relations: canonicalRelations,
    provenance: { producer_role: unit.provenance.producer_role, source_refs: [...unit.provenance.source_refs] },
  };
  return JSON.stringify(canonical);
}

/**
 * Controlled path layout (owner: evidence_path_layout):
 *  - stage-local:  `delivery/stages/<stage-id>/evidence/<delivery_cycle_id>/<family>/<unit-id>.json`
 *  - delivery-level: `delivery/evidence/<delivery_cycle_id>/project-ready/<unit-id>.json` (terminal family only)
 * The destination is DERIVED from the unit identity by the Runtime; callers
 * never choose a destination.
 */
export function deriveEvidenceUnitPath(subject: EvidenceSubject, family: EvidenceFamilyKey, unitId: string): string {
  if (!isEvidenceFamilyKey(family)) {
    fail('EVIDENCE.UNKNOWN_FAMILY', `family must be one of ${EVIDENCE_FAMILY_KEYS.join('|')}, received ${JSON.stringify(family)}`);
  }
  const validatedSubject = validateSubject(subject);
  assertFamilySubjectCompatibility(family, validatedSubject);
  if (!isNonEmptyString(unitId) || !UNIT_ID_RE.test(unitId)) {
    fail('EVIDENCE.INVALID_UNIT_ID', `unit id must match /^[a-z0-9][a-z0-9-]{0,127}$/ (root-relative, no separators), received ${JSON.stringify(unitId)}`);
  }
  if (family === 'terminal') {
    return `delivery/evidence/${validatedSubject.delivery_cycle_id}/project-ready/${unitId}.json`;
  }
  if (validatedSubject.kind !== 'stage') {
    fail('EVIDENCE.INVALID_SUBJECT', `${family} family requires a stage subject`);
  }
  return `delivery/stages/${validatedSubject.stage_id}/evidence/${validatedSubject.delivery_cycle_id}/${family}/${unitId}.json`;
}

const STAGE_LOCAL_UNIT_RE = /^delivery\/stages\/(S\d+)\/evidence\/([A-Za-z0-9._-]+)\/([a-z0-9-]+)\/([a-z0-9-]+)\.json$/;
const DELIVERY_UNIT_RE = /^delivery\/evidence\/([A-Za-z0-9._-]+)\/project-ready\/([a-z0-9-]+)\.json$/;

export interface ParsedEvidencePath {
  readonly subject: EvidenceSubject;
  readonly family: EvidenceFamilyKey;
  readonly unitId: string;
}

/**
 * Inverse of `deriveEvidenceUnitPath`: parse a controlled Evidence path into
 * its subject / family / unit id, or fail closed typed. A path whose layout
 * segments are outside the controlled layout never matches.
 */
export function parseEvidenceUnitPath(relative: string): ParsedEvidencePath {
  if (!isNonEmptyString(relative) || CONTROL_CHARS_RE.test(relative) || relative.startsWith('/') || relative.includes('\\')) {
    fail('EVIDENCE.INVALID_PATH', `not a controlled evidence path: ${JSON.stringify(relative)}`);
  }
  const stageLocal = STAGE_LOCAL_UNIT_RE.exec(relative);
  if (stageLocal !== null) {
    const stageId = stageLocal[1];
    const cycle = stageLocal[2];
    const family = stageLocal[3];
    const unitId = stageLocal[4];
    if (!CYCLE_RE.test(cycle) || !UNIT_ID_RE.test(unitId)) {
      fail('EVIDENCE.INVALID_PATH', `invalid evidence path segments: ${JSON.stringify(relative)}`);
    }
    if (family === 'terminal' || !isEvidenceFamilyKey(family)) {
      fail('EVIDENCE.INVALID_PATH', `stage-local evidence family must be one of ${EVIDENCE_FAMILY_KEYS.filter((key) => key !== 'terminal').join('|')}, received ${JSON.stringify(family)}`);
    }
    return { subject: { kind: 'stage', stage_id: stageId, delivery_cycle_id: cycle }, family, unitId };
  }
  const deliveryMatch = DELIVERY_UNIT_RE.exec(relative);
  if (deliveryMatch !== null) {
    const cycle = deliveryMatch[1];
    const unitId = deliveryMatch[2];
    if (!CYCLE_RE.test(cycle) || !UNIT_ID_RE.test(unitId)) {
      fail('EVIDENCE.INVALID_PATH', `invalid evidence path segments: ${JSON.stringify(relative)}`);
    }
    return { subject: { kind: 'delivery', delivery_cycle_id: cycle }, family: 'terminal', unitId };
  }
  fail('EVIDENCE.INVALID_PATH', `not a controlled evidence path: ${JSON.stringify(relative)}`);
}
