/**
 * Closed family registry (S11-A-T01 / PO-S11-A-01 / PO-S11-A-05).
 *
 * Maps each closed Evidence family key to its canonical family module
 * basename. Key validity ALWAYS precedes any loading; an unknown key, a
 * missing module or an adapter whose shape does not match the closed contract
 * fails closed typed and no-write. This registry is the single closed mapping
 * for family adapters; it never invents a fallback or an implicit family.
 */
import {
  EVIDENCE_FAMILY_KEYS,
  EvidenceError,
  type EvidenceFamilyKey,
  type EvidenceUnit,
} from './flow-evidence';

/**
 * Closed family key → canonical module basename mapping. The adapter modules
 * themselves are produced by the family Tasks (Planning / Review / terminal /
 * HUMAN_REQUIRED) and loaded exclusively through this registry.
 */
export const EVIDENCE_FAMILY_MODULES: Readonly<Record<EvidenceFamilyKey, string>> = {
  planning: 'family-planning',
  review: 'family-review',
  terminal: 'family-terminal',
  'human-required': 'family-human-required',
};

/**
 * Closed family adapter surface member set (owner: `evidence_adapter_surface`
 * in the flow-evidence-owner machine block). A family adapter module must
 * export every member: `validate`, `serialize` and the family relation rebuild
 * entry (`rebuild`). The member set is closed — an adapter with any missing or
 * extra member fails closed typed.
 */
export const EVIDENCE_ADAPTER_SURFACE = ['validate', 'serialize', 'rebuild'] as const;
export type EvidenceAdapterSurfaceMember = (typeof EVIDENCE_ADAPTER_SURFACE)[number];

/** Family adapter contract: the closed surface (validate + serialize + rebuild entry). */
export interface FamilyAdapterShape {
  readonly validate: (input: unknown) => EvidenceUnit;
  readonly serialize: (unit: EvidenceUnit) => string;
  /** Family relation rebuild entry: rebuilds the family's durable in-memory view envelopes from a validated unit. */
  readonly rebuild: (unit: EvidenceUnit) => readonly unknown[];
}

/** Key validity gate: runs before ANY family loading; unknown → typed no-write. */
export function assertFamilyKey(value: unknown): EvidenceFamilyKey {
  if (typeof value !== 'string' || !(EVIDENCE_FAMILY_KEYS as readonly string[]).includes(value)) {
    throw new EvidenceError(
      'EVIDENCE.UNKNOWN_FAMILY',
      `family must be one of ${EVIDENCE_FAMILY_KEYS.join('|')}, received ${JSON.stringify(value)}`,
    );
  }
  return value as EvidenceFamilyKey;
}

/** Canonical module specifier for a validated family (no implicit guessing). */
export function resolveFamilyModulePath(family: unknown): string {
  const key = assertFamilyKey(family);
  return `./${EVIDENCE_FAMILY_MODULES[key]}`;
}

/** Closed adapter shape validation: any malformed adapter fails closed typed. */
export function assertFamilyAdapterShape(adapter: unknown): FamilyAdapterShape {
  if (typeof adapter !== 'object' || adapter === null || Array.isArray(adapter)) {
    throw new EvidenceError('EVIDENCE.ADAPTER_SHAPE', 'family adapter must be a plain object');
  }
  const record = adapter as Record<string, unknown>;
  const extra = Object.keys(record).filter((key) => !(EVIDENCE_ADAPTER_SURFACE as readonly string[]).includes(key));
  if (extra.length > 0) {
    throw new EvidenceError(
      'EVIDENCE.ADAPTER_SHAPE',
      `family adapter must expose ONLY the closed surface members ${EVIDENCE_ADAPTER_SURFACE.join('|')}, extra member(s): ${extra.join(', ')}`,
    );
  }
  const missing = EVIDENCE_ADAPTER_SURFACE.filter((member) => typeof record[member] !== 'function');
  if (missing.length > 0) {
    throw new EvidenceError(
      'EVIDENCE.ADAPTER_SHAPE',
      `family adapter must export callable members of the closed surface ${EVIDENCE_ADAPTER_SURFACE.join('|')}, missing: ${missing.join(', ')}`,
    );
  }
  return {
    validate: record.validate as (input: unknown) => EvidenceUnit,
    serialize: record.serialize as (unit: EvidenceUnit) => string,
    rebuild: record.rebuild as (unit: EvidenceUnit) => readonly unknown[],
  };
}

/**
 * Load a family adapter through the closed mapping. Unknown family, missing
 * module, load failure or adapter shape mismatch → typed no-write. Never
 * falls back to another module or a synthetic adapter.
 */
export function loadFamilyAdapter(family: unknown): FamilyAdapterShape {
  const key = assertFamilyKey(family);
  const modulePath = resolveFamilyModulePath(key);
  let loaded: unknown;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    loaded = require(modulePath);
  } catch (error) {
    const cause = error as { code?: unknown; message?: unknown };
    if (cause.code === 'MODULE_NOT_FOUND') {
      throw new EvidenceError('EVIDENCE.ADAPTER_MISSING', `family adapter module ${modulePath} is not available`);
    }
    throw new EvidenceError('EVIDENCE.ADAPTER_LOAD_FAILED', `family adapter module ${modulePath} failed to load: ${String(cause.message)}`);
  }
  if (typeof loaded !== 'object' || loaded === null) {
    throw new EvidenceError('EVIDENCE.ADAPTER_LOAD_FAILED', `family adapter module ${modulePath} did not export an object`);
  }
  return assertFamilyAdapterShape(loaded);
}