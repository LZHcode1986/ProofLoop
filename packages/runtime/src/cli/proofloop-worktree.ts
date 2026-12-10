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
 *   worktree rebuild → { domain, operation, stage, slice, conflict_finding_ref }
 *                      (same-lane controlled rebuild; the conflict tuple is
 *                       re-read from that durable Finding, never a request field)
 *
 * `.agents/contracts/brain/automation/commit-boundary.md` and
 * `.agents/contracts/brain/automation/runtime.md#/entities/git-worktree-mechanical-ownership own the create/remove/cleanup semantics;
 * this file only maps the closed CLI input into the mechanical primitives
 * and emits the canonical envelope.
 */
import {
  createGitWorktree,
  listGitWorktrees,
  rebuildGitWorktreeLane,
  removeGitWorktree,
  GitWorktreeError,
  type GitWorktreeRequest,
} from '../git-worktree';
// (S95-C-T01 / PO-S95-C-01, PO-S95-C-02) The durable half of the same-lane
// rebuild precondition: the ACCEPTED exact conflict Finding is the ONE source of
// the conflict tuple. The entry never accepts a caller-supplied target.
import { assertLaneRebuildPrecondition } from '../mes/semantic-event-git';
import {
  errorEnvelope,
  okEnvelope,
  outcomeEnvelope,
  type CliCommand,
  type CliEnvelope,
  type CliFinding,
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

/**
 * (S94-E-T01 / PO-S94-E-01; contracts §1.1「同一对象报全」) The `worktree`
 * entry's OWN request-shape layers, in the adapter's pre-existing judgement
 * order: the exclusive lane identity and the `create` base_ref requirement are
 * pure request judgements (no Git access), so they join the common assembly.
 * Every later refusal of this domain belongs to the Git owner.
 */
export function collectWorktreeRequestShapeFindings(
  command: CliCommand,
  request: CliRequestInput,
  rootRejectedFields: ReadonlySet<string> = new Set(),
): readonly CliFinding[] {
  const operation = command.operation;
  // (S95-C-T01 / PO-S95-C-02) `rebuild` is a lane-scoped recovery operation: it
  // addresses EXACTLY one existing Slice lane plus the durable conflict Finding
  // it continues. It is never a Prototype operation and never a create.
  if (operation === 'rebuild') {
    const findings: CliFinding[] = [];
    const present = (field: string): boolean =>
      (request as unknown as Record<string, unknown>)[field] !== undefined && !rootRejectedFields.has(field);
    if (present('hard_part_id')) {
      findings.push({
        code: 'RUNTIME.INPUT_INVALID',
        message: 'worktree rebuild addresses an existing Slice lane (stage + slice); a Prototype lane has no candidate lineage',
      });
    }
    const identityFieldRejected = rootRejectedFields.has('stage')
      || rootRejectedFields.has('slice')
      || rootRejectedFields.has('conflict_finding_ref');
    if ((!present('stage') || !present('slice') || !present('conflict_finding_ref')) && !identityFieldRejected) {
      findings.push({
        code: 'USAGE',
        message:
          'worktree rebuild requires the lane identity (stage+slice) and the durable conflict Finding it continues (conflict_finding_ref) (--json or --request)',
      });
    }
    return findings;
  }
  if (operation !== 'create' && operation !== 'remove') return [];
  const findings: CliFinding[] = [];
  // (S94-E-T01 / PO-S94-E-01, round-3 CV) ONE owner per request field: a field
  // the request-root layer already refused is NOT lane-identity material (a
  // non-string `stage` is not a Slice selector, a non-string `hard_part_id` is
  // not a Prototype selector), so it is treated as absent here and the lanes are
  // never re-judged against a value the caller did not send.
  const present = (field: string): boolean =>
    (request as unknown as Record<string, unknown>)[field] !== undefined && !rootRejectedFields.has(field);
  const sliceIdentity = present('stage') || present('slice');
  const prototypeIdentity = present('hard_part_id');
  if (sliceIdentity && prototypeIdentity) {
    findings.push({
      code: 'RUNTIME.INPUT_INVALID',
      message: `worktree ${operation} accepts either stage+slice (Slice lane) or hard_part_id (Prototype lane), never both`,
    });
  }
  const identityFieldRejected = rootRejectedFields.has('stage')
    || rootRejectedFields.has('slice')
    || rootRejectedFields.has('hard_part_id');
  if (!sliceIdentity && !prototypeIdentity && !identityFieldRejected) {
    findings.push({
      code: 'USAGE',
      message:
        operation === 'create'
          ? 'worktree create requires a lane identity (stage+slice for a Slice lane, or hard_part_id for a Prototype lane) and base_ref (--json or --request)'
          : 'worktree remove requires a lane identity (stage+slice for a Slice lane, or hard_part_id for a Prototype lane) (--json or --request)',
    });
  }
  if (operation === 'create' && request.base_ref === undefined) {
    findings.push({ code: 'USAGE', message: 'worktree create requires base_ref (--json or --request)' });
  }
  return findings;
}

/** Run one closed worktree operation and return the canonical CLI envelope. */
export function runWorktreeDomain(
  root: string,
  command: CliCommand,
  request: CliRequestInput,
): CliEnvelope {
  const operation = command.operation;
  // (S94-E-T01 / PO-S94-E-01) The entry's OWN pre-Git shape layers come from the
  // ONE collector below (the same source the common rejection assembly reads);
  // the first finding is the pre-patch refusal, byte for byte.
  const [shapeRefusal] = collectWorktreeRequestShapeFindings(command, request);
  if (shapeRefusal !== undefined) {
    return errorEnvelope(command, shapeRefusal.code, shapeRefusal.message);
  }
  if (operation === 'create') {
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
  // (S95-C-T01 / PO-S95-C-02, PO-S95-C-03; contracts §4.7「同 lane 重建」) The
  // SAME-LANE controlled rebuild. The durable conflict Finding (already accepted
  // by the Brain) is the ONE source of the conflict tuple; the mechanical Git
  // seam then continues Git's real state — it never takes a caller-supplied base,
  // candidate or tree, and it never creates a second lane.
  if (operation === 'rebuild') {
    const stage = request.stage as string;
    const slice = request.slice as string;
    const conflictFindingRef = request.conflict_finding_ref as string;
    let basis: ReturnType<typeof assertLaneRebuildPrecondition>;
    try {
      basis = assertLaneRebuildPrecondition({
        project_root: root,
        stage,
        slice,
        conflict_finding_ref: conflictFindingRef,
      });
    } catch (error) {
      if (error instanceof GitWorktreeError) {
        return errorEnvelope(command, error.code, error.message);
      }
      return errorEnvelope(command, 'WORKTREE.REBUILD_INVALID', errorMessage(error));
    }
    try {
      return okEnvelope(
        command,
        rebuildGitWorktreeLane(root, {
          stage,
          slice,
          conflict_head: basis.conflict_head,
          candidate_ref: basis.candidate_ref,
          candidate_sha: basis.candidate_sha,
          base_sha: basis.base_sha,
        }),
      );
    } catch (error) {
      if (error instanceof GitWorktreeError) {
        if (error.code === 'WORKTREE.REBUILD_CONFLICT') {
          // Git's own conflicts are a real, re-readable intermediate state: the
          // typed refusal carries the exact paths the caller must resolve, and
          // the lane is preserved in that state for the next identical request.
          return outcomeEnvelope(
            command,
            {
              rebuild_conflict: {
                stage,
                slice,
                conflict_finding_ref: basis.conflict_finding_ref,
                conflict_head: basis.conflict_head,
                candidate_ref: basis.candidate_ref,
                candidate_sha: basis.candidate_sha,
                base_sha: basis.base_sha,
                conflicted_paths: [...(error.conflicted_paths ?? [])],
              },
            },
            error.code,
            error.message,
          );
        }
        return errorEnvelope(command, error.code, error.message);
      }
      return errorEnvelope(command, 'WORKTREE.REBUILD_FAILED', errorMessage(error));
    }
  }
  if (operation === 'remove') {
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
