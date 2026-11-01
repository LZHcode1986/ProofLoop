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
