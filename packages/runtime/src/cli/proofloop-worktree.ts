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
  canonicalWorktreePath,
  type GitWorktreeRequest,
} from '../git-worktree';
// (S95-C-T01 / PO-S95-C-01, PO-S95-C-02) The durable half of the same-lane
// rebuild precondition: the ACCEPTED exact conflict Finding is the ONE source of
// the conflict tuple. The entry never accepts a caller-supplied target.
import {
  assertLaneRebuildPrecondition,
  type LaneRebuildPreconditionInput,
} from '../mes/semantic-event-git';
// (F7) The durable-side currentness owner of a lane removal: the ONE MES
// snapshot read every precondition already uses, and the ONE existing history
// classification (no second currentness resolver, no Evidence reader, no new
// durable field).
import { createMesSnapshotStore } from '../mes/store';
import { classifyInvalidHistory } from '../mes/history-oracle';
import type { MesFactEnvelope } from '../mes/types';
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
 * (F7) The durable-side precondition of ONE Slice-lane `worktree remove`.
 *
 * The canonical lane path (`.proofloop/worktrees/<stage>-<slice>`) is REUSED
 * across accepted-Plan generations, so "remove the lane worktree" cannot name a
 * generation by itself: whoever replays an OLD generation's cleanup calls
 * exactly the same mechanical request as the current generation's own cleanup.
 * The durable MES relation is therefore the only place that can tell the two
 * apart, and this entry refuses the removal unless the lane IS provably the
 * current one:
 *
 *   - the lane carries NO `work` fact at all → nothing about a generation can be
 *     proven OR contradicted (the historical no-store / pre-lineage shape, and
 *     the Prototype lane's shape) → the mechanical removal keeps its
 *     pre-existing behaviour;
 *   - the lane's ONLY Work attempts are non-authorizing under the existing
 *     history classification (`relation-superseded` = a provably old
 *     generation, `relation-invalid` = a misbound identity,
 *     `relation-unverifiable` = a durable-only read set that cannot prove the
 *     generation) → the semantic owner of this removal claim does not exist, so
 *     the removal is a typed refusal and ZERO Git mutation happens (the lane
 *     worktree of the current generation stays);
 *   - more than one Work attempt of the lane is still authorizing → the lane's
 *     current attempt is ambiguous, which never authorizes a removal.
 *
 * Only an EXACTLY ONE authorizing Work attempt passes. That is the same
 * `classifyInvalidHistory` currentness the read side, the write gates and the
 * other worktree preconditions consume — no second resolver, no Evidence read
 * (so no Rule B / read-set-closure widening), no new durable field, and no new
 * CLI parameter. An unreadable / unclassifiable relation is a typed refusal:
 * a state that cannot be determined never authorizes a deletion.
 */
function assertSliceLaneRemovalAuthorized(
  root: string,
  stage: string,
  slice: string,
  canonicalPath: string,
): void {
  const laneLabel = `stage ${JSON.stringify(stage)} slice ${JSON.stringify(slice)} (${JSON.stringify(canonicalPath)})`;
  let facts: readonly MesFactEnvelope[];
  try {
    facts = createMesSnapshotStore(root).read();
  } catch (error) {
    throw new GitWorktreeError(
      'WORKTREE.REMOVE_INVALID',
      `worktree remove of ${laneLabel} cannot read the durable MES relation at ${JSON.stringify(root)} (${errorMessage(
        error,
      )}) — an unreadable relation never authorizes a lane removal`,
    );
  }
  const laneWorkFacts = facts.filter(
    (fact) =>
      fact.fact_kind === 'work' &&
      fact.scope?.stage_id === stage &&
      fact.scope?.slice_id === slice,
  );
  if (laneWorkFacts.length === 0) return;
  let classification: ReturnType<typeof classifyInvalidHistory>;
  try {
    classification = classifyInvalidHistory(facts);
  } catch (error) {
    throw new GitWorktreeError(
      'WORKTREE.REMOVE_INVALID',
      `worktree remove of ${laneLabel} cannot classify the durable MES relation (${errorMessage(
        error,
      )}) — a lane whose currentness cannot be determined is never removed`,
    );
  }
  const nonAuthorizing = new Set<string>([
    ...classification.invalidFactIds,
    ...classification.unverifiableFactIds,
  ]);
  const currentLaneWork = laneWorkFacts.filter((fact) => !nonAuthorizing.has(fact.fact_id));
  if (currentLaneWork.length === 1) return;
  if (currentLaneWork.length > 1) {
    throw new GitWorktreeError(
      'WORKTREE.REMOVE_INVALID',
      `worktree remove of ${laneLabel} is ambiguous: ${currentLaneWork.length} authorizing Work attempts claim this lane (${currentLaneWork
        .map((fact) => JSON.stringify(fact.fact_id))
        .join(', ')}) — a lane with no unique current Work attempt never authorizes a removal`,
    );
  }
  const reasonOf = (fact: MesFactEnvelope): string => {
    if (classification.supersededFactIds.includes(fact.fact_id)) return 'relation-superseded';
    if (classification.unverifiableFactIds.includes(fact.fact_id)) return 'relation-unverifiable';
    if (classification.misboundFactIds.includes(fact.fact_id)) return 'relation-invalid';
    return 'not-binding-critical';
  };
  throw new GitWorktreeError(
    'WORKTREE.REMOVE_INVALID',
    `worktree remove of ${laneLabel} is refused: the lane's Work attempt(s) ${laneWorkFacts
      .map((fact) => `${JSON.stringify(fact.fact_id)} (${reasonOf(fact)})`)
      .join(', ')} are not a CURRENT accepted-generation attempt, so no current semantic owner authorizes this removal — an OLD-generation / unprovable lane cleanup never removes the canonical lane worktree the current generation uses (zero Git mutation)`,
  );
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

/**
 * (S133-D-T02 / PO-S133-D-02; contracts §4.7「Git 写前当前代核验（ADR-110）」)
 * CLI-supplied read-only Planning assembly passed through as an opaque
 * callback: only `cli/proofloop.ts` performs the bounded Rule-B read
 * (STATIC-50 S4). Absent ⇒ the current accepted generation cannot be proven and
 * `worktree rebuild` fails closed (WORKTREE.REBUILD_INVALID, zero Git write).
 */
export interface WorktreeEntryDeps {
  readonly readCurrentFacts?: NonNullable<LaneRebuildPreconditionInput['readCurrentFacts']>;
}

/** Run one closed worktree operation and return the canonical CLI envelope. */
export function runWorktreeDomain(
  root: string,
  command: CliCommand,
  request: CliRequestInput,
  deps: WorktreeEntryDeps = {},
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
        ...(deps.readCurrentFacts === undefined ? {} : { readCurrentFacts: deps.readCurrentFacts }),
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
      const laneRequest = requestFromCli(request);
      // (F7) The durable-side currentness precondition runs BEFORE any Git
      // mutation: the canonical lane path is reused across accepted-Plan
      // generations, so an old-generation / unprovable lane cleanup must never
      // delete the worktree the CURRENT generation uses. The lane identity is
      // validated first through the ONE canonical-path owner (same grammar and
      // same typed code as the removal itself), so a malformed request keeps its
      // pre-existing refusal.
      const canonicalPath = canonicalWorktreePath(root, laneRequest);
      assertSliceLaneRemovalAuthorized(
        root,
        laneRequest.stage as string,
        laneRequest.slice as string,
        canonicalPath,
      );
      return okEnvelope(command, removeGitWorktree(root, laneRequest));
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
