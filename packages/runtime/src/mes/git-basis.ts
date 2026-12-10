/**
 * mes/git-basis.ts — the pure closed-basis shape predicates (S23-D-T01 / B3).
 *
 * Moved verbatim out of `binding.ts` and `terminal.ts` so the closed per-fact
 * Git basis rule is a LEAF predicate that `binding`, `cycle` and `terminal` can
 * all share without any of them depending on another. This module has no I/O,
 * no top-level side effects and no upward Runtime import: it may only depend on
 * the canonical/path-guard leaves (`isCanonicalWorktreeIdentity`).
 *
 * The values keep their public API: `binding.ts` re-exports both of them, so
 * every existing consumer of `projectReadyClosedGitBasisError` keeps working.
 */
import { isCanonicalWorktreeIdentity } from '../git-worktree';
import type { MesFactKind, MesGitBasis, MesPlanningGitBasis } from './types';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Machine-closed per-fact Git basis shape for the `project_ready` terminal
 * fact (S04-A-T01 / closure item 4): head/branch/worktree full set, head
 * 40-char lowercase hex, branch non-empty, worktree canonical root-relative.
 * Each terminal fact carries its OWN verified basis — no cross-fact
 * equality is required (accepted-stage supports may carry different heads).
 *
 * @returns `undefined` when the basis closes, or a fail-closed message.
 */
/**
 * Shared closed per-fact Git basis shape (closure item 4): head/branch/
 * worktree full set, head 40-char lowercase hex, branch non-empty without
 * control characters, worktree canonical root-relative (the trust-root `.`
 * used by the durable S01/S02/S03 accepted stage facts is legal; traversal
 * / absolute / backslash / control-char forms fail closed). Every durable
 * fact carries its OWN verified basis — no cross-fact equality required.
 *
 * @returns `undefined` when the basis closes, or a fail-closed message.
 */
export function closedGitBasisShapeError(basis: unknown, label: string): string | undefined {
  if (!isObject(basis)) {
    return `${label} requires a git_basis (head/branch/worktree full set)`;
  }
  if (typeof basis.head !== 'string' || !/^[0-9a-f]{40}$/.test(basis.head)) {
    return `${label} git_basis.head must be a 40-char lowercase hex commit SHA`;
  }
  // Control characters (C0, DEL, U+2028/U+2029) fail closed: the closed
  // per-fact basis must never smuggle injection into a durable fact.
  if (typeof basis.branch !== 'string' || basis.branch.length === 0 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(basis.branch)) {
    return `${label} git_basis.branch must be a non-empty string without control characters`;
  }
  if (typeof basis.worktree !== 'string' || /[\u0000-\u001f\u007f\u2028\u2029]/.test(basis.worktree)) {
    return `${label} git_basis.worktree must be a canonical root-relative path without control characters`;
  }
  if (!isCanonicalWorktreeIdentity(basis.worktree)) {
    return `${label} git_basis.worktree must be a canonical root-relative worktree path ("." or a root-relative path that is not .git / .proofloop itself)`;
  }
  return undefined;
}

export function projectReadyClosedGitBasisError(basis: unknown): string | undefined {
  return closedGitBasisShapeError(basis, 'project_ready');
}

// ---------------------------------------------------------------------------
// (S79-A-T01 / PO-S79-A-01) Planning durable Git basis = head-only.
// ---------------------------------------------------------------------------

/**
 * The fact kinds whose durable Git basis is the head-only Planning shape
 * (.agents/contracts/brain/automation/planning-owner.md#/entities/planning-acceptance-
 * succession). ONE declaration consumed by both validation entrances
 * (`mes/binding.ts` fact binding + `mes/validate.ts` envelope) — never a
 * second, per-entrance shape.
 */
export const PLANNING_GIT_BASIS_FACT_KINDS: readonly MesFactKind[] = [
  'planning_verification_result',
  'plan_acceptance',
];

/**
 * Closed NORMAL Planning Git basis shape: HEAD-ONLY. `head` is required (the
 * verified candidate commit/ref). A retained legacy complete triple
 * (`head`, `branch`, `worktree`) stays readable — persisted history is never
 * rewritten — under the ORIGINAL closed-basis rules. Any other key set (a lone
 * branch/worktree, a partial triple, an unknown nested field) fails closed, so
 * the retired branch/worktree placeholders can never be smuggled back in.
 *
 * Leaf predicate: it carries no fact-kind decision; the validators choose it
 * via `PLANNING_GIT_BASIS_FACT_KINDS`.
 */
export function planningGitBasisShapeError(basis: unknown, label: string): string | undefined {
  if (!isObject(basis)) {
    return `${label} requires a git_basis object with a head`;
  }
  for (const key of Object.keys(basis)) {
    if (key !== 'head' && key !== 'branch' && key !== 'worktree') {
      return `${label} git_basis has unknown field ${JSON.stringify(key)} (the durable Planning shape is head-only)`;
    }
  }
  // (CV-R3 / S79-A-CV-R3:LEGACY_VALID_UNICODE_GIT_REF_REJECTED) SHAPE FIRST,
  // character rules SECOND: the head-only character restriction belongs to the
  // NEW shape and must never be applied to the retained legacy triple. Git
  // itself accepts `refs/heads/cv<U+2028>legacy` / `<U+2029>` (check-ref-format,
  // update-ref, rev-parse --verify all succeed) and the pre-narrowing rules
  // required only NON-EMPTY head / branch strings, so those are legal history.
  const hasBranch = basis.branch !== undefined;
  const hasWorktree = basis.worktree !== undefined;
  if (hasBranch && hasWorktree) {
    // Retained legacy complete triple: EXACTLY the pre-narrowing rules, never a
    // narrower read of the retained history and no added character filtering.
    if (typeof basis.head !== 'string' || basis.head.length === 0) {
      return `${label} git_basis.head must be a non-empty string`;
    }
    if (typeof basis.branch !== 'string' || basis.branch.length === 0) {
      return `${label} git_basis.branch must be a non-empty string`;
    }
    if (typeof basis.worktree !== 'string' || !isCanonicalWorktreeIdentity(basis.worktree)) {
      return `${label} git_basis.worktree must be a canonical root-relative worktree path`;
    }
    return undefined;
  }
  if (hasBranch || hasWorktree) {
    return `${label} git_basis must be head-only (branch/worktree are not part of the durable Planning shape) — a partial legacy triple is not readable`;
  }
  // NEW head-only shape: its own (stricter) rules, including the control-character
  // restriction this shape introduced.
  if (
    typeof basis.head !== 'string' ||
    basis.head.length === 0 ||
    /[\u0000-\u001f\u007f\u2028\u2029]/.test(basis.head)
  ) {
    return `${label} git_basis.head must be a non-empty string without control characters`;
  }
  return undefined;
}

/**
 * The ONE construction point of a durable NORMAL Planning Git basis VALUE:
 * `{ head }` only. Every Planning producer (MES handler + both family
 * rebuilds) goes through this function, so the retired `branch` / `worktree`
 * placeholders can never be reintroduced at a construction site.
 *
 * The shared `MesFactEnvelope.git_basis` view stays `MesGitBasis` so every
 * non-Planning consumer is unchanged; the runtime shape written here is the
 * head-only `MesPlanningGitBasis` and `planningGitBasisShapeError` enforces it
 * on every validation entrance.
 */
export function planningDurableGitBasis(head: string): MesGitBasis {
  const basis: MesPlanningGitBasis = { head };
  return basis as unknown as MesGitBasis;
}
