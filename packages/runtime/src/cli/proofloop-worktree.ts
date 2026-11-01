/**
 * Public `proofloop worktree` mechanical seam adapter.
 *
 * This domain is a THIN adapter over the existing git-worktree primitives
 * (`createGitWorktree` / `listGitWorktrees` / `removeGitWorktree`). It owns
 * no lifecycle decision: Brain/Execute Flow decides WHEN/WHICH Slice lane,
 * the mechanical seam decides HOW/WHERE (canonical path computed by the
 * Runtime, never caller-supplied). No second lifecycle state, no raw
 * `git worktree` invocation by Brain, no `.pi/...` or custom worktree path.
 *
 * Closed request sets (proofloop-common.ts):
 *   worktree create  → { domain, operation, stage, slice, base_ref }      (Slice lane)
 *                    | { domain, operation, hard_part_id, base_ref }      (Prototype lane)
 *   worktree remove  → { domain, operation, stage, slice }                (Slice lane)
 *                    | { domain, operation, hard_part_id }                (Prototype lane)
 *   worktree list    → { domain, operation }  (no mutation body)
 *
 * `.agents/contracts/brain/commit-boundary.md` and
 * `.agents/contracts/framework/runtime.md#/entities/git-worktree-mechanical-ownership own the create/remove/cleanup semantics;
 * this file only maps the closed CLI input into the mechanical primitives
 * and emits the canonical envelope.
 */
import {
  createGitWorktree,
  listGitWorktrees,
  removeGitWorktree,
  GitWorktreeError,
  type GitWorktreeRequest,
} from '../git-worktree';
import {
  errorEnvelope,
  okEnvelope,
  type CliCommand,
  type CliEnvelope,
  type CliRequestInput,
} from './proofloop-common';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Map the closed CLI input onto the mechanical worktree request identity. */
function requestFromCli(request: CliRequestInput): GitWorktreeRequest {
  return {
    ...(request.stage !== undefined ? { stage: request.stage } : {}),
    ...(request.slice !== undefined ? { slice: request.slice } : {}),
    ...(request.hard_part_id !== undefined ? { hard_part_id: request.hard_part_id } : {}),
    ...(request.base_ref !== undefined ? { base_ref: request.base_ref } : {}),
  };
}

/** True when the closed request carries a Slice lane identity. */
function hasSliceIdentity(request: CliRequestInput): boolean {
  return request.stage !== undefined || request.slice !== undefined;
}

/** True when the closed request carries a Prototype lane identity. */
function hasPrototypeIdentity(request: CliRequestInput): boolean {
  return request.hard_part_id !== undefined;
}

/** Run one closed worktree operation and return the canonical CLI envelope. */
export function runWorktreeDomain(
  root: string,
  command: CliCommand,
  request: CliRequestInput,
): CliEnvelope {
  const operation = command.operation;
  if (operation === 'create') {
    if (hasSliceIdentity(request) && hasPrototypeIdentity(request)) {
      return errorEnvelope(
        command,
        'RUNTIME.INPUT_INVALID',
        'worktree create accepts either stage+slice (Slice lane) or hard_part_id (Prototype lane), never both',
      );
    }
    if (!hasSliceIdentity(request) && !hasPrototypeIdentity(request)) {
      return errorEnvelope(
        command,
        'USAGE',
        'worktree create requires a lane identity (stage+slice for a Slice lane, or hard_part_id for a Prototype lane) and base_ref (--json or --request)',
      );
    }
    if (request.base_ref === undefined) {
      return errorEnvelope(command, 'USAGE', 'worktree create requires base_ref (--json or --request)');
    }
    try {
      if (request.hard_part_id !== undefined) {
        return okEnvelope(
          command,
          createGitWorktree(root, { hard_part_id: request.hard_part_id, base_ref: request.base_ref as string }),
        );
      }
      return okEnvelope(command, createGitWorktree(root, requestFromCli(request)));
    } catch (error) {
      if (error instanceof GitWorktreeError) {
        return errorEnvelope(command, error.code, error.message);
      }
      return errorEnvelope(command, 'WORKTREE.CREATE_FAILED', errorMessage(error));
    }
  }
  if (operation === 'list') {
    try {
      return okEnvelope(command, listGitWorktrees(root));
    } catch (error) {
      if (error instanceof GitWorktreeError) {
        return errorEnvelope(command, error.code, error.message);
      }
      return errorEnvelope(command, 'WORKTREE.LIST_FAILED', errorMessage(error));
    }
  }
  if (operation === 'remove') {
    if (hasSliceIdentity(request) && hasPrototypeIdentity(request)) {
      return errorEnvelope(
        command,
        'RUNTIME.INPUT_INVALID',
        'worktree remove accepts either stage+slice (Slice lane) or hard_part_id (Prototype lane), never both',
      );
    }
    if (!hasSliceIdentity(request) && !hasPrototypeIdentity(request)) {
      return errorEnvelope(
        command,
        'USAGE',
        'worktree remove requires a lane identity (stage+slice for a Slice lane, or hard_part_id for a Prototype lane) (--json or --request)',
      );
    }
    try {
      if (request.hard_part_id !== undefined) {
        return okEnvelope(command, removeGitWorktree(root, { hard_part_id: request.hard_part_id }));
      }
      return okEnvelope(command, removeGitWorktree(root, requestFromCli(request)));
    } catch (error) {
      if (error instanceof GitWorktreeError) {
        return errorEnvelope(command, error.code, error.message);
      }
      return errorEnvelope(command, 'WORKTREE.REMOVE_FAILED', errorMessage(error));
    }
  }
  return errorEnvelope(
    command,
    'RUNTIME.SCHEMA_MISMATCH',
    `unknown worktree operation "${String(operation)}"`,
  );
}
