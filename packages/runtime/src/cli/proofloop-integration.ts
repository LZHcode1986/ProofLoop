/** Public `proofloop integration apply` adapter (.agents/contracts/brain/automation/integration.md). */
/**
 * Public `proofloop integration apply` adapter (Integration contract,
 * .agents/contracts/brain/automation/integration.md): maps the closed CLI request into
 * the mechanical Integration transaction and emits the canonical envelope.
 * Integration is a dedicated mechanical transaction, deliberately NOT a
 * `boundary close` boundary type — no boundary_type is consumed here and
 * `close` semantics are unchanged.
 */

import {
  applyIntegration,
  collectIntegrationRequestShapeFindings,
  IntegrationError,
  type IntegrationRequest,
} from '../git-integration';
import {
  errorEnvelope,
  okEnvelope,
  outcomeEnvelope,
  type CliCommand,
  type CliEnvelope,
  type CliFinding,
  type CliRequestInput,
} from './proofloop-common';
// (S95-B-T01 / PO-S95-B-01) The NORMAL pre-write durable precondition: the SAME
// Work / candidate / CV criterion `execute.git_integration` re-judges after the
// write, read from the durable MES relation before the transaction may write.
import {
  assertNormalIntegrationPrecondition,
  type NormalIntegrationPreconditionInput,
} from '../mes/semantic-event-git';

/**
 * (S133-D-T01 / PO-S133-D-01; contracts §4.7「Git 写前当前代核验（ADR-110）」)
 * CLI-supplied collaboration seam of the NORMAL pre-write precondition: only
 * `cli/proofloop.ts` may read the published Planning Evidence (STATIC-50 S4),
 * so the Integration adapter forwards the bounded target-scope merge as an
 * opaque pass-through instead of importing the Evidence publisher itself.
 */
export interface IntegrationEntryDeps {
  readonly readCurrentFacts?: NonNullable<NormalIntegrationPreconditionInput['readCurrentFacts']>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function requestFromCli(request: CliRequestInput): IntegrationRequest {
  return {
    expected_head: request.expected_head as string,
    expected_branch: request.expected_branch as string,
    stage: request.stage as string,
    slice: request.slice as string,
    candidate_ref: request.candidate_ref as string,
    candidate_base_ref: request.candidate_base_ref as string,
    paths: (request.paths ?? []) as string[],
    execution_mode: request.execution_mode,
    expected_worktree: request.expected_worktree,
    maintenance_binding: request.maintenance_binding,
  };
}

/** Run one closed integration operation and return the canonical CLI envelope. */
export function runIntegrationDomain(
  root: string,
  command: CliCommand,
  request: CliRequestInput,
  deps: IntegrationEntryDeps = {},
): CliEnvelope {
  if (command.operation !== 'apply') {
    return errorEnvelope(
      command,
      'RUNTIME.SCHEMA_MISMATCH',
      `unknown integration operation "${String(command.operation)}"`,
    );
  }
  const mapped = requestFromCli(request);
  try {
    // (S95-B-T01 / PO-S95-B-01; contracts §4.7「机械强制」) NORMAL integration
    // consumes the durable current Work / candidate / CV criterion BEFORE the
    // mechanical transaction may create the integration commit — never only
    // after the Git facts already changed. A lane with no durable Work
    // (historical Slice lane / pure-Git fixture) keeps the original behavior;
    // `MES_MAINTENANCE` keeps its own isolated binding/quarantine preconditions
    // and is not a durable-lane candidate apply.
    if ((mapped.execution_mode ?? 'NORMAL') === 'NORMAL') {
      assertNormalIntegrationPrecondition({
        project_root: root,
        stage: mapped.stage,
        slice: mapped.slice,
        candidate_ref: mapped.candidate_ref,
        candidate_base_ref: mapped.candidate_base_ref,
        ...(deps.readCurrentFacts === undefined ? {} : { readCurrentFacts: deps.readCurrentFacts }),
      });
    }
    return okEnvelope(command, applyIntegration(root, mapped));
  } catch (error) {
    if (error instanceof IntegrationError) {
      // (S95-B-T01 / PO-S95-B-02) A REAL three-way conflict hands back the tuple
      // this transaction verified through the typed outcome face
      // (`ok:false` + a faithful result) so the Stage/Slice, the conflict-time
      // HEAD, the candidate ref/SHA and the base SHA stay re-readable from the
      // operation output; every other typed failure keeps the bare error face.
      if (error.conflict !== undefined) {
        return outcomeEnvelope(command, { integration_conflict: error.conflict }, error.code, error.message);
      }
      return errorEnvelope(command, error.code, error.message);
    }
    return errorEnvelope(command, 'INTEGRATION.COMMIT_FAILED', errorMessage(error));
  }
}

/**
 * (S94-E-T01 / PO-S94-E-01; contracts §1.1「同一对象报全」) The `integration`
 * entry's OWN pre-read shape layer for the common rejection assembly: the SAME
 * owner collector `applyIntegration` consumes, over the SAME mapped request
 * object, with the owner's typed codes preserved. Every judgement that needs the
 * repository (branch / head / candidate resolution, maintenance tuple and its
 * quarantine) stays inside the transaction.
 */
export function collectIntegrationEntryShapeFindings(
  root: string,
  command: CliCommand,
  request: CliRequestInput,
  rootRejectedFields: ReadonlySet<string> = new Set(),
): readonly CliFinding[] {
  if (command.operation !== 'apply') return [];
  return collectIntegrationRequestShapeFindings(root, requestFromCli(request), {
    // The request-root layer already refused these fields (its own type / enum /
    // requiredness finding): the owner's collector must not judge them again.
    skipFields: rootRejectedFields,
  }).map((finding) => ({
    code: finding.code,
    message: finding.message,
  }));
}
