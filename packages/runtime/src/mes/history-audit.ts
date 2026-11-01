/**
 * @proofloop/runtime — MES explicit offline history-audit read seam (S32-C-T01).
 *
 * Read-only, EXPLICIT, OFFLINE audit readback for retained historical
 * `finding` / `finding_disposition` facts (tech-spec/contracts.md §2.6
 * 历史工作集边界声明, acceptance E2E-50 / E2E-51 / E2E-52 / E2E-59):
 * the caller names a controlled original-byte audit carrier (an offline
 * extract holding the historical fact envelopes verbatim), the expected
 * original-byte SHA-256 and the EXACT fact refs to audit. The seam reuses
 * the ORIGINAL schema owner (`validateMesFactEnvelope`) and the ORIGINAL
 * history oracle (`classifyInvalidHistory` — consumed read-only, never
 * modified) and returns the ORIGINAL fields and the ORIGINAL per-fact
 * relation classification. A missing Work fact never launders a historical
 * carrier into an authorized/healthy result: the seam exposes no
 * authorization verdict at all — audit readback adds no authorization and
 * never writes.
 *
 * Fail-closed (PO-S32-C-01): a missing ref, a duplicate fact identity in the
 * carrier, a wrong scope (stage / delivery cycle), a wrong digest, a path
 * escape outside the trust root, a ref/kind mismatch or an ambiguous request
 * is a TYPED failure — never an empty array, never a partial healthy report.
 *
 * The seam is OFFLINE-ONLY: no normal status / writer / transaction path
 * imports it; the offline audit material never becomes a normal-read input
 * or a second daily fact source (contracts §2.6 读取边界).
 */
import { createHash } from 'node:crypto';
import { PathReadError, readRootBoundFile } from '../path-guard';
import { classifyInvalidHistory, type MesRelationValidity } from './history-oracle';
import { validateMesFactEnvelope } from './validate';
import type { MesFactEnvelope } from './types';

/** Closed typed failure codes of the explicit history-audit seam. */
export type HistoryAuditErrorCode =
  | 'REQUEST_INVALID'
  | 'PATH_ESCAPE'
  | 'READ_FAILED'
  | 'DIGEST_MISMATCH'
  | 'INVALID_CARRIER'
  | 'SCOPE_MISMATCH'
  | 'DUPLICATE_REF'
  | 'MISSING_REF'
  | 'REF_KIND_MISMATCH';

export class HistoryAuditError extends Error {
  public readonly code: HistoryAuditErrorCode;

  constructor(code: HistoryAuditErrorCode, message: string) {
    super(message);
    this.name = 'HistoryAuditError';
    this.code = code;
  }
}

function auditFail(code: HistoryAuditErrorCode, message: string): never {
  throw new HistoryAuditError(code, message);
}

/** The (stage, delivery cycle) the audited history belongs to. */
export interface HistoryAuditScope {
  readonly stage_id: string;
  readonly delivery_cycle_id: string;
}

/** Exact explicit audit request: carrier bytes + digest + refs, nothing derivable. */
export interface HistoryAuditRequest {
  /** Trust root the carrier path is bound to. */
  readonly root: string;
  /** Root-relative path of the offline original-byte audit carrier. */
  readonly carrier_path: string;
  /** Expected SHA-256 of the carrier's ORIGINAL bytes. */
  readonly expected_sha256: string;
  /** The expected (stage, delivery cycle) of every audited fact. */
  readonly scope: HistoryAuditScope;
  /** Exact `finding` fact_ids to audit. */
  readonly finding_refs: readonly string[];
  /** Exact `finding_disposition` fact_ids to audit. */
  readonly disposition_refs: readonly string[];
}

/** One audited fact: ORIGINAL envelope fields verbatim + the ORIGINAL oracle classification. */
export interface HistoryAuditEntry {
  readonly fact_id: string;
  readonly fact_kind: 'finding' | 'finding_disposition';
  /** The ORIGINAL relation classification from `classifyInvalidHistory` over the carrier set. */
  readonly status: MesRelationValidity;
  /** Non-empty fail-closed reason for non-valid classifications (oracle verbatim). */
  readonly reason?: string;
  /** The ORIGINAL validated fact envelope — never rewritten, never Work-patched. */
  readonly fact: MesFactEnvelope;
}

/**
 * The audit readback. It deliberately carries NO authorized/healthy/verified
 * verdict: an audit read back by exact reference is evidence, never
 * authorization (contracts §2.6 — historical audit carriers stay
 * non-authorizing and never become a second normal fact source).
 */
export interface HistoryAuditResult {
  readonly carrier_path: string;
  /** The verified SHA-256 of the carrier's ORIGINAL bytes. */
  readonly carrier_sha256: string;
  /** One entry per requested ref, ascending by fact_id; NEVER empty. */
  readonly entries: readonly HistoryAuditEntry[];
}

const SHA256_RE = /^[a-f0-9]{64}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

const REQUEST_FIELDS = new Set(['root', 'carrier_path', 'expected_sha256', 'scope', 'finding_refs', 'disposition_refs']);
const SCOPE_FIELDS = new Set(['stage_id', 'delivery_cycle_id']);
/** The offline carrier container reuses the MES snapshot container shape (closed). */
const CARRIER_FIELDS = new Set(['schema_version', 'facts']);

function validateRefs(refs: readonly unknown[], field: string): string[] {
  const seen = new Set<string>();
  for (const ref of refs) {
    if (typeof ref !== 'string' || ref.length === 0 || CONTROL_CHARS_RE.test(ref)) {
      auditFail('REQUEST_INVALID', `${field} entries must be non-empty fact_id strings without control characters`);
    }
    if (seen.has(ref)) {
      auditFail('REQUEST_INVALID', `${field} names ${JSON.stringify(ref)} more than once — ambiguous input, never silently deduplicated`);
    }
    seen.add(ref);
  }
  return [...seen];
}

function validateRequest(request: HistoryAuditRequest): void {
  if (typeof request !== 'object' || request === null) {
    auditFail('REQUEST_INVALID', 'history audit request must be an object');
  }
  for (const key of Object.keys(request)) {
    if (!REQUEST_FIELDS.has(key)) {
      auditFail('REQUEST_INVALID', `unknown history audit request field ${JSON.stringify(key)} (closed request shape)`);
    }
  }
  if (typeof request.root !== 'string' || request.root.length === 0) {
    auditFail('REQUEST_INVALID', 'history audit request requires a non-empty root');
  }
  if (typeof request.carrier_path !== 'string' || request.carrier_path.length === 0) {
    auditFail('REQUEST_INVALID', 'history audit request requires a non-empty root-relative carrier_path');
  }
  if (typeof request.expected_sha256 !== 'string' || !SHA256_RE.test(request.expected_sha256)) {
    auditFail('REQUEST_INVALID', `expected_sha256 must be a 64-char lowercase hex SHA-256, received ${JSON.stringify(request.expected_sha256)}`);
  }
  const scope = request.scope;
  if (typeof scope !== 'object' || scope === null) {
    auditFail('REQUEST_INVALID', 'history audit request scope must be an object');
  }
  for (const key of Object.keys(scope)) {
    if (!SCOPE_FIELDS.has(key)) {
      auditFail('REQUEST_INVALID', `unknown history audit scope field ${JSON.stringify(key)} (closed scope shape)`);
    }
  }
  if (typeof scope.stage_id !== 'string' || !/^S\d+$/.test(scope.stage_id)) {
    auditFail('REQUEST_INVALID', `history audit scope requires a canonical stage id (S<digits>), received ${JSON.stringify(scope.stage_id)}`);
  }
  if (typeof scope.delivery_cycle_id !== 'string' || scope.delivery_cycle_id.length === 0) {
    auditFail('REQUEST_INVALID', 'history audit scope requires a non-empty delivery_cycle_id');
  }
  if (!Array.isArray(request.finding_refs) || !Array.isArray(request.disposition_refs)) {
    auditFail('REQUEST_INVALID', 'finding_refs and disposition_refs must be arrays of exact fact_ids');
  }
  // Union-non-empty: each column may be empty, but the request must name at
  // least one exact ref — an audit of NOTHING is never a healthy empty read.
  if (request.finding_refs.length === 0 && request.disposition_refs.length === 0) {
    auditFail('REQUEST_INVALID', 'history audit requires at least one exact finding_ref or disposition_ref (never an empty audit)');
  }
}

/**
 * Explicit offline exact audit readback. Read-only end to end: the carrier is
 * read through the root-bound TOCTOU-safe primitive and nothing is ever
 * written, rewritten, Work-patched or authorized.
 */
export function readHistoryAuditFacts(request: HistoryAuditRequest): HistoryAuditResult {
  validateRequest(request);
  let content: string;
  try {
    content = readRootBoundFile(request.root, request.carrier_path).content;
  } catch (error) {
    if (error instanceof PathReadError && error.code === 'escape') {
      auditFail('PATH_ESCAPE', `history audit carrier path escapes the project root: ${JSON.stringify(request.carrier_path)}`);
    }
    auditFail('READ_FAILED', `history audit carrier is not readable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const carrierBytes = Buffer.from(content, 'utf8');
  const digest = createHash('sha256').update(carrierBytes).digest('hex');
  if (digest !== request.expected_sha256) {
    auditFail('DIGEST_MISMATCH', `history audit carrier ${JSON.stringify(request.carrier_path)} original-byte SHA-256 does not match the expected digest`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    auditFail('INVALID_CARRIER', `history audit carrier is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    auditFail('INVALID_CARRIER', 'history audit carrier must be an object with a facts array');
  }
  const container = parsed as Record<string, unknown>;
  for (const key of Object.keys(container)) {
    if (!CARRIER_FIELDS.has(key)) {
      auditFail('INVALID_CARRIER', `unknown history audit carrier field ${JSON.stringify(key)} (closed carrier shape)`);
    }
  }
  if (container.schema_version !== 2) {
    auditFail('INVALID_CARRIER', `history audit carrier schema_version must be 2, received ${JSON.stringify(container.schema_version)}`);
  }
  if (!Array.isArray(container.facts) || container.facts.length === 0) {
    auditFail('INVALID_CARRIER', 'history audit carrier must carry a non-empty facts array');
  }
  const facts: MesFactEnvelope[] = container.facts.map((raw, index) => {
    try {
      return validateMesFactEnvelope(raw);
    } catch (error) {
      auditFail('INVALID_CARRIER', `history audit carrier fact[${index}] is not a valid MES fact envelope: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  const factIds = new Set<string>();
  for (const fact of facts) {
    if (factIds.has(fact.fact_id)) {
      auditFail('DUPLICATE_REF', `history audit carrier carries fact identity ${JSON.stringify(fact.fact_id)} more than once — duplicate history identity is a typed failure, never silently deduplicated`);
    }
    factIds.add(fact.fact_id);
    if (fact.scope?.stage_id !== request.scope.stage_id) {
      auditFail('SCOPE_MISMATCH', `history audit fact ${JSON.stringify(fact.fact_id)} belongs to stage ${JSON.stringify(fact.scope?.stage_id ?? null)} outside the audited scope ${JSON.stringify(request.scope.stage_id)}`);
    }
    if (fact.plan_binding?.delivery_cycle_id !== request.scope.delivery_cycle_id) {
      auditFail('SCOPE_MISMATCH', `history audit fact ${JSON.stringify(fact.fact_id)} belongs to delivery cycle ${JSON.stringify(fact.plan_binding?.delivery_cycle_id ?? null)} outside the audited scope ${JSON.stringify(request.scope.delivery_cycle_id)}`);
    }
  }
  // The ORIGINAL history oracle over the carrier's own fact set — consumed
  // read-only; the audit never re-derives, relaxes or re-classifies history.
  const classification = classifyInvalidHistory(facts);
  const statusByFactId = new Map(classification.facts.map((entry) => [entry.fact_id, entry]));
  const byFactId = new Map(facts.map((fact) => [fact.fact_id, fact]));
  const requestedRefs = validateRefs([...request.finding_refs, ...request.disposition_refs], 'history audit refs');
  const entries: HistoryAuditEntry[] = [];
  for (const ref of requestedRefs) {
    const fact = byFactId.get(ref);
    if (fact === undefined) {
      auditFail('MISSING_REF', `history audit ref ${JSON.stringify(ref)} is absent from the carrier — a missing ref is a typed failure, never an empty healthy entry`);
    }
    const isFindingRef = request.finding_refs.includes(ref);
    if (isFindingRef && fact.fact_kind !== 'finding') {
      auditFail('REF_KIND_MISMATCH', `history audit finding ref ${JSON.stringify(ref)} names a ${JSON.stringify(fact.fact_kind)} fact`);
    }
    if (!isFindingRef && fact.fact_kind !== 'finding_disposition') {
      auditFail('REF_KIND_MISMATCH', `history audit disposition ref ${JSON.stringify(ref)} names a ${JSON.stringify(fact.fact_kind)} fact`);
    }
    const classified = statusByFactId.get(ref);
    if (classified === undefined) {
      auditFail('INVALID_CARRIER', `history audit fact ${JSON.stringify(ref)} was not classified by the original history oracle`);
    }
    entries.push({
      fact_id: fact.fact_id,
      fact_kind: fact.fact_kind as 'finding' | 'finding_disposition',
      status: classified.status,
      ...(classified.reason !== undefined ? { reason: classified.reason } : {}),
      fact,
    });
  }
  entries.sort((a, b) => (a.fact_id < b.fact_id ? -1 : a.fact_id > b.fact_id ? 1 : 0));
  return {
    carrier_path: request.carrier_path,
    carrier_sha256: digest,
    entries,
  };
}
