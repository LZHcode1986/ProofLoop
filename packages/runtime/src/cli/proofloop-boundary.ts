/** Public `proofloop boundary close` adapter (blueprint Part B §4.1). */
/**
 * Public `proofloop boundary close` adapter.
 *
 * Root-model closure (STATIC-40 / .agents/contracts/brain/automation/runtime.md#/entities/public-mechanical-cli / .agents/contracts/brain/automation/runtime.md#/entities/git-worktree-mechanical-ownership):
 *  - the caller's `root` is ALWAYS the canonical Project Root
 *    (Authority/MES/Plan/status/primary repository identity);
 *  - the mechanical transaction root is resolved from the closed request's
 *    `expected_worktree` (root-relative Git worktree identity; ordinary
 *    boundaries default to `.` = the canonical Project Root);
 *  - worktree-targeted boundaries (`slice-output` / `prototype-checkpoint`)
 *    REQUIRE an explicit `expected_worktree` and may target a linked
 *    worktree inside the same Git common repository;
 *  - any other boundary carrying a non-`.` `expected_worktree` fails closed
 *    (BOUNDARY.REQUEST_INVALID, before any Git write);
 *  - the target must resolve (canonical root-relative, symlink-safe) to the
 *    EXACT Git toplevel of the SAME Git common repository as the Project
 *    Root — foreign / escaped / non-toplevel targets fail closed.
 *
 * `closeGitBoundary()` core keeps receiving one mechanical transaction root;
 * its detached-worktree semantics are unchanged.
 */
import * as fs from 'node:fs';
import {
  BOUNDARY_EXPECTED_WORKTREE_TARGETS,
  BOUNDARY_TYPES,
  closeGitBoundary,
  GitBoundaryError,
  type BoundaryCloseRequest,
  type BoundaryType,
} from '../git-boundary';
import { observeGitCommonRepositoryRelationship, resolveExactGitToplevel } from '../git-source';
import { assertSliceOutputCvPassPrecheck, deriveSliceOutput } from '../execute/slice-output-derivation';
import { canonicalPathWithinRoot } from '../path-guard';
import type { MesFactEnvelope } from '../mes/types';
import {
  errorEnvelope,
  okEnvelope,
  type CliCommand,
  type CliEnvelope,
  type CliFinding,
  type CliRequestInput,
} from './proofloop-common';

/**
 * Boundary types whose mechanical transaction root may be a linked worktree —
 * DERIVED from the Git request owner's own `expected_worktree` target
 * declaration (`BOUNDARY_EXPECTED_WORKTREE_TARGETS`, total over the closed
 * boundary set), so this adapter keeps no second worktree-targeted list.
 */
const WORKTREE_TARGETED_BOUNDARY_TYPES: ReadonlySet<BoundaryType> = new Set(
  BOUNDARY_TYPES.filter((type) => BOUNDARY_EXPECTED_WORKTREE_TARGETS[type].ownership !== 'primary-project-root'),
);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function requestFromCli(request: CliRequestInput): BoundaryCloseRequest {
  return {
    boundary_type: request.boundary_type as BoundaryType,
    ...(request.expected_head !== undefined ? { expected_head: request.expected_head } : {}),
    ...(request.stage !== undefined ? { stage: request.stage } : {}),
    ...(request.slice !== undefined ? { slice: request.slice } : {}),
    ...(request.other_slice_declared_files !== undefined
      ? { other_slice_declared_files: request.other_slice_declared_files }
      : {}),
    ...(request.tolerated_paths !== undefined
      ? { tolerated_paths: request.tolerated_paths }
      : {}),
    ...(request.paths !== undefined ? { paths: request.paths } : {}),
    ...(request.description !== undefined ? { description: request.description } : {}),
    ...(request.expected_branch !== undefined ? { expected_branch: request.expected_branch } : {}),
    ...(request.archive_cycle_key !== undefined ? { archive_cycle_key: request.archive_cycle_key } : {}),
    ...(request.attempt_scope !== undefined
      ? { attempt_scope: request.attempt_scope }
      : {}),
    // (S125-B-T01 / PO-S125-B-01) the `frontend-merge` form / binding face is
    // forwarded verbatim; the ONE owner (`frontend-merge.ts`) judges it.
    ...(request.frontend_form !== undefined ? { frontend_form: request.frontend_form } : {}),
    ...(request.delivery_cycle_id !== undefined ? { delivery_cycle_id: request.delivery_cycle_id } : {}),
    ...(request.handoff_commit !== undefined ? { handoff_commit: request.handoff_commit } : {}),
    ...(request.handoff_blob_sha256 !== undefined
      ? { handoff_blob_sha256: request.handoff_blob_sha256 }
      : {}),
    ...(request.batch_id !== undefined ? { batch_id: request.batch_id } : {}),
    ...(request.batch_head !== undefined ? { batch_head: request.batch_head } : {}),
    ...(request.review_ref !== undefined ? { review_ref: request.review_ref } : {}),
    ...(request.finish_commit !== undefined ? { finish_commit: request.finish_commit } : {}),
    ...(request.confirmation_entry_id !== undefined
      ? { confirmation_entry_id: request.confirmation_entry_id }
      : {}),
  };
}

/**
 * Resolve the mechanical transaction root for one boundary request against
 * the canonical Project Root (`root`). Never infers the target from cwd or
 * from the directory name; every non-`.` target is validated mechanically.
 */
function resolveBoundaryTransactionRoot(
  root: string,
  expectedWorktree: string | undefined,
  boundaryType: BoundaryType,
  stage: string | undefined,
  slice: string | undefined,
): string {
  const worktreeTargeted = WORKTREE_TARGETED_BOUNDARY_TYPES.has(boundaryType);

  if (!worktreeTargeted) {
    // Ordinary boundaries default to the canonical Project Root; a non-`.`
    // target is reserved for the Authority-closed worktree-targeted set.
    if (expectedWorktree !== undefined && expectedWorktree !== '.') {
      throw new GitBoundaryError(
        'BOUNDARY.REQUEST_INVALID',
        `boundary type ${boundaryType} is not worktree-targeted: expected_worktree belongs to ${BOUNDARY_EXPECTED_WORKTREE_TARGETS[boundaryType].diagnostic_label} and must be "." — received ${JSON.stringify(expectedWorktree)}`,
      );
    }
    return root;
  }

  if (expectedWorktree === undefined || expectedWorktree.length === 0) {
    throw new GitBoundaryError(
      'BOUNDARY.REQUEST_INVALID',
        `${boundaryType} is a worktree-targeted boundary and requires an explicit root-relative expected_worktree`,
    );
  }
  // Lane identity binding (Authority .agents/contracts/brain/automation/runtime.md#/entities/git-worktree-mechanical-ownership / STATIC-40):
  // the worktree target must BE this boundary's own canonical lane, so a
  // request cannot freeze Slice A's content into Slice B's worktree.
  if (boundaryType === 'slice-output') {
    if (stage === undefined || slice === undefined) {
      throw new GitBoundaryError(
        'BOUNDARY.REQUEST_INVALID',
        'slice-output requires stage and slice for lane identity binding',
      );
    }
    const canonicalLane = `.proofloop/worktrees/${stage}-${slice}`;
    if (expectedWorktree !== canonicalLane) {
      throw new GitBoundaryError(
        'BOUNDARY.REQUEST_INVALID',
        `slice-output expected_worktree must equal the canonical Slice lane ${canonicalLane} (received ${expectedWorktree})`,
      );
    }
  } else if (boundaryType === 'prototype-checkpoint') {
    if (!expectedWorktree.startsWith('.proofloop/worktrees/prototype-')) {
      throw new GitBoundaryError(
        'BOUNDARY.REQUEST_INVALID',
        `prototype-checkpoint expected_worktree must be a Prototype lane under .proofloop/worktrees/prototype- (received ${expectedWorktree})`,
      );
    }
  }

  // 1. root-relative / no escape / symlink-safe canonical resolution.
  const canonical = canonicalPathWithinRoot(root, expectedWorktree);
  if (canonical === null) {
    throw new GitBoundaryError(
      'BOUNDARY.REQUEST_INVALID',
      `expected_worktree escapes the canonical project root: ${expectedWorktree}`,
    );
  }

  // 2. realpath readable directory.
  let stat: fs.Stats;
  try {
    stat = fs.statSync(canonical);
  } catch {
    throw new GitBoundaryError(
      'BOUNDARY.REQUEST_INVALID',
      `expected_worktree is not a readable directory: ${expectedWorktree}`,
    );
  }
  if (!stat.isDirectory()) {
    throw new GitBoundaryError(
      'BOUNDARY.REQUEST_INVALID',
      `expected_worktree is not a directory: ${expectedWorktree}`,
    );
  }

  // 3. exact Git toplevel (subdirectory / plain dir / fake marker fails).
  let toplevel: string;
  try {
    toplevel = resolveExactGitToplevel(canonical);
  } catch (error) {
    throw new GitBoundaryError(
      'BOUNDARY.REQUEST_INVALID',
      `expected_worktree is not an exact Git toplevel: ${expectedWorktree} (${errorMessage(error)})`,
    );
  }

  // 4. same Git common repository as the canonical Project Root — tri-state:
  // an UNOBSERVABLE relationship is never reported as a proven mismatch, and it
  // never proceeds (fail closed with its own truthful reason).
  const relationship = observeGitCommonRepositoryRelationship(root, toplevel);
  if (relationship === 'unknown') {
    throw new GitBoundaryError(
      'BOUNDARY.REQUEST_INVALID',
      `cannot confirm the Git common repository of expected_worktree ${expectedWorktree} (common-dir probe failed) — an unverifiable worktree relationship never proceeds`,
    );
  }
  if (relationship === 'different') {
    throw new GitBoundaryError(
      'BOUNDARY.REQUEST_INVALID',
      `expected_worktree belongs to a different Git common repository: ${expectedWorktree}`,
    );
  }
  return toplevel;
}

/**
 * The read-set owner's hand-off into the boundary adapter (S100-D-T02 /
 * PO-S100-D-02): the pre-freeze CV precheck judges the current operational basis
 * over the SAME facts the status projection consumes. Only the ONE composition
 * owner (`cli/proofloop.ts#readStatusClosureInput`) supplies it — the boundary
 * never composes that read itself. Absent for callers that have no status read
 * set: a durable lane then fails closed instead of judging an MES-only slice of
 * the relation.
 */
export interface BoundaryDomainDeps {
  readonly currentStatusFacts?: () => readonly MesFactEnvelope[];
}

/** Run one closed boundary operation and return the canonical CLI envelope. */
export function runBoundaryDomain(
  root: string,
  command: CliCommand,
  request: CliRequestInput,
  deps: BoundaryDomainDeps = {},
): CliEnvelope {
  // PO-S11-A-14: public `boundary close` can NEVER be used as an Evidence
  // purpose — the closed request schema has no destination/purpose fields and
  // the boundary_type closed set (BOUNDARY_TYPES) is disjoint from the
  // controlled Evidence purposes. A request attempting to smuggle an
  // evidence-only field fails closed typed BEFORE any Git access.
  const EVIDENCE_ONLY_FIELDS = ['family', 'subject', 'basis', 'evidence_basis', 'expected_git_basis'] as const;
  for (const field of EVIDENCE_ONLY_FIELDS) {
    if ((request as unknown as Record<string, unknown>)[field] !== undefined) {
      return errorEnvelope(
        command,
        'BOUNDARY.REQUEST_INVALID',
        `boundary close cannot carry the evidence-only field "${field}" — evidence publish|read is the ONLY mechanical entry for the controlled evidence-publish purpose (destination is never caller-selectable)`,
      );
    }
  }
  if (command.operation !== 'close') {
    return errorEnvelope(
      command,
      'RUNTIME.SCHEMA_MISMATCH',
      `unknown boundary operation "${String(command.operation)}"`,
    );
  }
  if (request.boundary_type === undefined) {
    return errorEnvelope(command, 'USAGE', 'boundary close requires --json or --request with boundary_type');
  }
  try {
    const boundaryRequest = requestFromCli(request);
    const transactionRoot = resolveBoundaryTransactionRoot(root, request.expected_worktree, boundaryRequest.boundary_type, boundaryRequest.stage, boundaryRequest.slice);
    // (S62-D-T01 / PO-S62-D-02) `slice-output` identities are DERIVED by the
    // Runtime from the durable lane Work + accepted Plan facts, never taken
    // from the caller: the attempt-scoped candidate identity is reconciled
    // with the current lane Work BEFORE any Git write, and the Slice module
    // scope is derived from the accepted Plan's per-Task `execution_scope`.
    // Both refusals are typed no-writes; every other boundary type keeps its
    // original behavior verbatim.
    const derivation =
      boundaryRequest.boundary_type === 'slice-output'
        ? deriveSliceOutput({
            projectRoot: root,
            gitRoot: transactionRoot,
            stage: String(boundaryRequest.stage),
            slice: String(boundaryRequest.slice),
            lane_worktree: request.expected_worktree ?? '.',
            ...(boundaryRequest.attempt_scope !== undefined
              ? { attempt_scope: boundaryRequest.attempt_scope }
              : {}),
            ...(boundaryRequest.paths !== undefined ? { declared_paths: boundaryRequest.paths } : {}),
            // The accepted generation's TEXT basis A is resolved from the SAME
            // read set the status projection consumes (S100-D-T02). Basis B
            // (this lane's execution basis) stays the basis of the real lane
            // tree and of the CV read set below.
            ...(deps.currentStatusFacts !== undefined ? { current_facts: deps.currentStatusFacts } : {}),
          })
        : {};
    // (S100-D-T02 / PO-S100-D-02) A durably identifiable lane arms the
    // pre-freeze durable CV PASS precheck from THIS SAME derivation (one lane-Work
    // resolution, one controlled-basis owner); a lane with no durable Work leaves
    // it unarmed so the historical / pure-Git behavior is unchanged. The engine
    // invokes it after the committable face is resolved and before any Git write.
    const cvPassPrecheck =
      derivation.lane_work_id !== undefined && boundaryRequest.expected_head !== undefined
        ? () => {
            // The read set is the SAME one the status projection consumes, handed
            // in by the ONE composition owner; this adapter never re-composes it
            // (Rule B is a status-input-only read).
            if (deps.currentStatusFacts === undefined) {
              throw new GitBoundaryError(
                'BOUNDARY.CV_PASS_REQUIRED',
                `slice-output cannot establish the current CV round of stage ${JSON.stringify(
                  String(boundaryRequest.stage),
                )} slice ${JSON.stringify(
                  String(boundaryRequest.slice),
                )} — the current status read set was not supplied by the read-set owner, so no current durable CV record can be proven; only a durable PASS may freeze the candidate, no-write`,
              );
            }
            assertSliceOutputCvPassPrecheck({
              projectRoot: root,
              stage: String(boundaryRequest.stage),
              slice: String(boundaryRequest.slice),
              lane_worktree: request.expected_worktree ?? '.',
              // (保留义务) The SAME resolved committable face the engine will
              // commit: the caller-declared `paths` verbatim, or the accepted
              // Plan's module scope of this Slice when `paths` is omitted. A
              // working-tree deletion OUTSIDE this face is never part of the
              // tree about to be committed.
              retention_face: {
                declared_paths: boundaryRequest.paths ?? [],
                slice_roots: derivation.plan_scope?.slice_roots ?? [],
              },
              expected_head: String(boundaryRequest.expected_head),
              // An unreadable read set is a typed no-write of THIS precondition —
              // never a raw failure surfacing as a commit error.
              current_facts: () => {
                try {
                  return deps.currentStatusFacts!();
                } catch (error) {
                  throw new GitBoundaryError(
                    'BOUNDARY.CV_PASS_REQUIRED',
                    `slice-output cannot read the current status read set of stage ${JSON.stringify(
                      String(boundaryRequest.stage),
                    )} slice ${JSON.stringify(String(boundaryRequest.slice))}: ${
                      error instanceof Error ? error.message : String(error)
                    } — the current durable CV record is unprovable, no-write`,
                  );
                }
              },
            });
          }
        : undefined;
    const effectiveRequest: BoundaryCloseRequest =
      derivation.attempt_scope !== undefined
        ? { ...boundaryRequest, attempt_scope: derivation.attempt_scope }
        : boundaryRequest;
    return okEnvelope(
      command,
      closeGitBoundary(transactionRoot, effectiveRequest, {
        ...(derivation.plan_scope !== undefined
          ? {
              plan_scope: {
                slice_roots: derivation.plan_scope.slice_roots,
                task_scopes: derivation.plan_scope.task_scopes,
              },
            }
          : {}),
        ...(cvPassPrecheck !== undefined ? { cv_pass_precheck: cvPassPrecheck } : {}),
      }),
    );
  } catch (error) {
    if (error instanceof GitBoundaryError) {
      return errorEnvelope(command, error.code, error.message);
    }
    return errorEnvelope(command, 'BOUNDARY.COMMIT_FAILED', errorMessage(error));
  }
}

/**
 * (S94-E-T01 / PO-S94-E-01; contracts §1.1「同一对象报全」) The `boundary`
 * entry's OWN request layer that is judgeable BEFORE any Git access.
 *
 * Two pre-Git layers exist and both are accounted for:
 *   - the evidence-only field refusal below is reachable only for a field the
 *     boundary root closed set actually accepts — the request-root layer
 *     (`REQUEST_KNOWN_FIELDS_BY_DOMAIN.boundary`) does not, so the SAME field
 *     arrives here already refused as an unknown root field (reported once, by
 *     that owner). The check stays for direct callers;
 *   - the per-type static validation of `closeGitBoundary` (required /
 *     forbidden fields per boundary type) is judged only AFTER
 *     `resolveBoundaryTransactionRoot` has read the target's Git identity, so
 *     it is NOT a pre-read layer: hoisting it here would change the existing
 *     order (a Git-identity refusal currently wins) and would make the
 *     refusal read state. It therefore keeps its original first-fail position
 *     (reported to Brain as the concrete entry + condition of this repair).
 */
export function collectBoundaryEntryShapeFindings(
  command: CliCommand,
  request: CliRequestInput,
): readonly CliFinding[] {
  if (command.operation !== 'close') return [];
  if (request.boundary_type === undefined) {
    return [{ code: 'USAGE', message: 'boundary close requires --json or --request with boundary_type' }];
  }
  return [];
}
