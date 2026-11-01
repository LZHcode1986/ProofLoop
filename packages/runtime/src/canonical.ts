/**
 * canonical.ts — the single low-level canonical JSON serialization seam.
 *
 * S23-A-T01 (B1): `canonicalStringify` / `sortKeys` were moved here verbatim
 * from `cli/proofloop-common.ts`; that CLI module keeps the old public value API
 * as a re-export. The bodies are frozen: every durable Runtime identity
 * (`fact_id`, `payload_digest`, snapshot bytes, replay arbitration) is a hash
 * over these exact bytes, so a "logically equal" rewrite is a data change.
 *
 * This module must stay a dependency-free leaf (no Runtime imports), which is
 * what makes the Runtime dependency graph a real DAG.
 *
 * Do NOT replace this with the Kernel canonical serializer: the two are byte
 * incompatible (`undefined` keys: dropped here / written as `null` there;
 * `NaN`/`Infinity`: `null` here / TypeError there; sparse arrays: valid JSON
 * here / invalid JSON there).
 */

/**
 * Canonical JSON serialization: recursively sorts object keys so that
 * logically equal envelopes produce byte-identical stdout regardless of
 * property insertion order; arrays keep element order; `undefined` values are
 * dropped (JSON semantics).  Output is a single line of canonical JSON.
 */
export function canonicalStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (typeof value === 'object' && value !== null) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) sorted[key] = sortKeys(entry);
    }
    return sorted;
  }
  return value;
}

/**
 * (S23-D-T01 / B3) Canonical root-relative ref predicate — moved here verbatim
 * from `mes/binding.ts` so `git-worktree` can validate a ref without importing
 * the MES binding layer (that import was one half of the git-worktree ↔ binding
 * runtime ring). `binding.ts` re-exports it, so the public API is unchanged.
 *
 * Canonical root-relative Plan ref check (e.g. `delivery/stages/S01/plan.md`).
 * Rejects absolute paths, backslashes, NUL, Windows drive prefixes, empty
 * segments, `.` and `..` traversal segments (CV-S01-B-02).
 */
export function isCanonicalRootRelativeRef(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.includes('\\') ||
    value.includes('\u0000') ||
    value.startsWith('/') ||
    value.startsWith('//') ||
    /^[A-Za-z]:/.test(value)
  ) {
    return false;
  }
  const parts = value.split('/');
  return parts.every((part) => part.length > 0 && part !== '.' && part !== '..');
}
