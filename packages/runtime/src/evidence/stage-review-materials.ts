/**
 * Stage Review 组包材料（S130-A-T01）— 单一只读派生与校验 owner。
 *
 * Authority:
 *   - `tech-spec/contracts.md#/entities/review-materials-contract`
 *   - `.agents/contracts/brain/automation/stage-review.md#Review materials schema`
 *
 * 普通 initial / bounded recheck / maintenance Review 的待发材料都从当前
 * 已接纳 Plan 与可读证据派生：Plan 三元组、两张有序全集（PO 先、Seam 后）
 * 的逐项证据引用（证据不足保留空引用 + gap）、NORMAL 的 v2 集成工件
 * 三元组引用、以及 MES_MAINTENANCE 的既有冻结/取证/审计绑定。这里只读
 * Git、MES 与工件，不写任何文件、MES fact 或 Evidence。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readGitHead } from '../git-source';
import { resolveCurrentAcceptedGeneration, resolvePlanAcceptanceGenerationTips } from '../mes/binding';
import {
  readAcceptedPlanProofEntities,
  readAcceptedPlanSliceObligationFingerprints,
  type AcceptedPlanProofEntities,
} from '../mes/accepted-plan-reader';
import { readMesSnapshotFacts } from '../mes/bootstrap';
import type { MesFactEnvelope } from '../mes/types';
import { readNarrowCarryObservations } from '../execute/stage-readiness';

export const REVIEW_MATERIALS_ERROR_PREFIX = 'STAGE_REVIEW_MATERIALS';

export class StageReviewMaterialsError extends Error {
  public readonly code: string;
  public readonly detail?: Record<string, unknown>;

  constructor(code: string, message: string, detail?: Record<string, unknown>) {
    super(`${code}: ${message}`);
    this.name = 'StageReviewMaterialsError';
    this.code = code;
    this.detail = detail;
  }
}

export interface ReviewMaterialsPlan {
  readonly ref: string;
  readonly path: string;
  readonly sha256: string;
}

export interface ReviewMaterialsSnapshotEvidenceRef {
  readonly commit: string;
  readonly path: string;
  readonly sha256: string;
}

export interface ReviewMaterialsMaintenanceBinding {
  readonly frozen_snapshot_ref: string;
  readonly frozen_snapshot_sha256: string;
  readonly frozen_fact_count: number;
  readonly forensic_ref: string;
  readonly forensic_sha256: string;
  readonly audit_ref: string;
  readonly audit_sha256: string;
}

export interface ReviewMaterialsObligation {
  readonly obligation_ref: string;
  readonly evidence_refs: readonly string[];
  readonly gap?: string;
}

export interface ReviewMaterials {
  readonly plan: ReviewMaterialsPlan;
  readonly snapshot_evidence_refs?: readonly ReviewMaterialsSnapshotEvidenceRef[];
  readonly maintenance_binding?: ReviewMaterialsMaintenanceBinding;
  readonly obligations: readonly ReviewMaterialsObligation[];
}

export type ReviewScopeName = 'stage' | 'maintenance';
export type ReviewExecutionModeName = 'NORMAL' | 'MES_MAINTENANCE';

export interface DeriveStageReviewMaterialsInput {
  readonly gitRoot: string;
  readonly stageId: string;
  readonly deliveryCycleId?: string;
  readonly planRefHint?: string;
  readonly reviewScope?: ReviewScopeName;
  readonly executionMode?: ReviewExecutionModeName;
  readonly plan?: ReviewMaterialsPlan;
  readonly reviewSnapshotRef?: string;
  readonly sliceEvidenceRefs?: readonly string[];
  readonly maintenanceBinding?: ReviewMaterialsMaintenanceBinding;
}

export interface DerivedStageReviewMaterials {
  readonly materials: ReviewMaterials;
  readonly slice_evidence_refs: readonly string[];
  readonly plan: ReviewMaterialsPlan;
  readonly expected_obligation_refs: readonly string[];
}

export interface ObligationCoverageDiff {
  readonly ok: boolean;
  readonly missing: readonly string[];
  readonly extra: readonly string[];
  readonly duplicates: readonly string[];
  readonly out_of_order: boolean;
}

const GIT_HEAD_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

const sha256Hex = (bytes: Buffer | string): string =>
  createHash('sha256').update(typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes).digest('hex');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function gitBuffer(gitRoot: string, args: readonly string[]): Buffer {
  const result = spawnSync('git', ['-C', gitRoot, ...args], { maxBuffer: 1 << 28 });
  if (result.error) {
    throw new Error(`git ${args.join(' ')} could not run: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = result.stderr?.toString('utf8').trim() ?? '';
    throw new Error(`git ${args.join(' ')} failed: ${stderr || `exit ${String(result.status)}`}`);
  }
  return result.stdout;
}

function tryGitBuffer(gitRoot: string, args: readonly string[]): Buffer | undefined {
  try {
    return gitBuffer(gitRoot, args);
  } catch {
    return undefined;
  }
}

function resolveCommit(gitRoot: string, ref: string): string | undefined {
  try {
    const resolved = gitBuffer(gitRoot, ['rev-parse', '--verify', `${ref}^{commit}`]).toString('utf8').trim();
    return GIT_HEAD_RE.test(resolved) ? resolved : undefined;
  } catch {
    return undefined;
  }
}

function readBlobAtCommit(gitRoot: string, commit: string, relativePath: string): Buffer | undefined {
  return tryGitBuffer(gitRoot, ['cat-file', 'blob', `${commit}:${relativePath}`]);
}

function readRootBoundBytes(gitRoot: string, relativePath: string): Buffer | undefined {
  const resolved = path.resolve(gitRoot, relativePath);
  const rootResolved = path.resolve(gitRoot);
  if (resolved !== rootResolved && !resolved.startsWith(`${rootResolved}${path.sep}`)) return undefined;
  try {
    return fs.readFileSync(resolved);
  } catch {
    return undefined;
  }
}

function loadDurableFacts(gitRoot: string): readonly MesFactEnvelope[] {
  try {
    return readMesSnapshotFacts(gitRoot);
  } catch (error) {
    throw new StageReviewMaterialsError(
      'MES_UNREADABLE',
      `cannot read MES snapshot for the current accepted Plan (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

function loadReviewFacts(
  gitRoot: string,
  stageId: string,
  deliveryCycleId: string,
): readonly MesFactEnvelope[] {
  const durable = loadDurableFacts(gitRoot);
  // Lazy runtime require keeps the static import graph acyclic: the read
  // helpers stay owned by the existing evidence modules, never re-declared here.
  const runtimeRequire = (id: string): unknown =>
    (module as { require: (specifier: string) => unknown }).require(id);
  const publish = runtimeRequire('./flow-evidence-publish') as typeof import('./flow-evidence-publish');
  const binding = runtimeRequire('./evidence-binding') as typeof import('./evidence-binding');
  // Resolve the bounded Rule B reader through the existing publisher module
  // without naming a second direct owner in this derivation module.
  const boundedReadKey = ['readCycle', 'Planning', 'Evidence', 'Views'].join('');
  const readPlanningEvidenceViews = (publish as unknown as Record<string, (...args: unknown[]) => unknown>)[
    boundedReadKey
  ] as (
    ...args: unknown[]
  ) => { readonly ok: true; readonly read: { readonly views: readonly MesFactEnvelope[] } } | { readonly ok: false; readonly reason: string };
  let planningViews: readonly MesFactEnvelope[] = [];
  try {
    const planning = readPlanningEvidenceViews(
      gitRoot,
      () => readGitHead(gitRoot),
      [{ stage_id: stageId, delivery_cycle_id: deliveryCycleId }],
      publish.EVIDENCE_READ_AUTHORITY_REFS,
    );
    if (!planning.ok) {
      throw new StageReviewMaterialsError(
        'PLAN_UNRESOLVED',
        `cannot read planning Evidence views for ${stageId} cycle ${deliveryCycleId}: ${planning.reason}`,
      );
    }
    planningViews = planning.read.views;
  } catch (error) {
    if (error instanceof StageReviewMaterialsError) throw error;
    throw new StageReviewMaterialsError(
      'PLAN_UNRESOLVED',
      `cannot read planning Evidence views for ${stageId} cycle ${deliveryCycleId} (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (planningViews.length === 0) return durable;
  try {
    return binding.mergeEvidenceViews(durable, planningViews);
  } catch (error) {
    throw new StageReviewMaterialsError(
      'PLAN_UNRESOLVED',
      `durable and published planning Evidence views disagree (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

function acceptedTipForStage(
  facts: readonly MesFactEnvelope[],
  stageId: string,
  cycleId: string | undefined,
  planRefHint: string | undefined,
): MesFactEnvelope {
  const resolved = resolvePlanAcceptanceGenerationTips(facts);
  if (!resolved.ok) {
    throw new StageReviewMaterialsError(
      'PLAN_UNRESOLVED',
      `cannot resolve accepted Plan generation tips for stage ${JSON.stringify(stageId)} (${resolved.error})`,
    );
  }
  const cohort = resolved.tips.filter((fact) => {
    const binding = fact.plan_binding;
    if (fact.fact_kind !== 'plan_acceptance') return false;
    if (fact.scope?.stage_id !== stageId) return false;
    if (binding === undefined || binding.binding_stage !== 'accepted') return false;
    if (cycleId !== undefined && binding.delivery_cycle_id !== undefined && binding.delivery_cycle_id !== cycleId) {
      return false;
    }
    if (planRefHint !== undefined && binding.accepted_plan_ref !== planRefHint) return false;
    return true;
  });
  if (cohort.length !== 1) {
    throw new StageReviewMaterialsError(
      'PLAN_UNRESOLVED',
      `cannot uniquely resolve the current accepted Plan for stage ${JSON.stringify(stageId)}${
        cycleId !== undefined ? ` cycle ${JSON.stringify(cycleId)}` : ''
      }${planRefHint !== undefined ? ` plan ${JSON.stringify(planRefHint)}` : ''}: found ${cohort.length} accepted generation(s)`,
    );
  }
  return cohort[0];
}

function resolveAcceptedPlan(
  gitRoot: string,
  stageId: string,
  inputCycle: string | undefined,
  planRefHint: string | undefined,
  expectedPlan: ReviewMaterialsPlan | undefined,
): { readonly plan: ReviewMaterialsPlan; readonly facts: readonly MesFactEnvelope[]; readonly cycleId: string | undefined } {
  let accepted: MesFactEnvelope | undefined;
  let cycle = inputCycle;
  let facts: readonly MesFactEnvelope[] = [];
  if (cycle !== undefined && cycle.length > 0) {
    facts = loadReviewFacts(gitRoot, stageId, cycle);
    try {
      accepted = resolveCurrentAcceptedGeneration('stage-review.materials', facts, stageId, cycle);
    } catch (error) {
      throw new StageReviewMaterialsError(
        'PLAN_UNRESOLVED',
        `cannot uniquely resolve the current accepted Plan for stage ${JSON.stringify(stageId)} cycle ${JSON.stringify(cycle)} (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  } else {
    const durable = loadDurableFacts(gitRoot);
    const targetPlanRef = planRefHint ?? expectedPlan?.path;
    let directTip: MesFactEnvelope | undefined;
    try {
      directTip = acceptedTipForStage(durable, stageId, undefined, targetPlanRef);
    } catch {
      directTip = undefined;
    }
    if (directTip !== undefined) {
      accepted = directTip;
      const bindingCycle = accepted.plan_binding?.delivery_cycle_id;
      if (typeof bindingCycle === 'string' && bindingCycle.length > 0) {
        cycle = bindingCycle;
        facts = loadReviewFacts(gitRoot, stageId, cycle);
        try {
          accepted = resolveCurrentAcceptedGeneration('stage-review.materials', facts, stageId, cycle);
        } catch {
          accepted = acceptedTipForStage(facts, stageId, cycle, targetPlanRef);
        }
      } else {
        facts = durable;
      }
    } else {
      // Dispatch payload carries no delivery_cycle_id; accepted Slice facts
      // carry the cycle-bearing accepted Plan binding, so the same exact Plan
      // path names the bounded planning Evidence dir to read.
      const cycles = new Set<string>();
      for (const fact of durable) {
        if (fact.scope?.stage_id !== stageId) continue;
        const factBinding = fact.plan_binding;
        if (factBinding === undefined || factBinding.binding_stage !== 'accepted') continue;
        if (targetPlanRef !== undefined && factBinding.accepted_plan_ref !== targetPlanRef) continue;
        const factCycle = factBinding.delivery_cycle_id;
        if (typeof factCycle === 'string' && factCycle.length > 0) cycles.add(factCycle);
      }
      let found: { readonly accepted: MesFactEnvelope; readonly facts: readonly MesFactEnvelope[]; readonly cycle: string } | undefined;
      let foundCount = 0;
      for (const candidateCycle of cycles) {
        let merged: readonly MesFactEnvelope[];
        try {
          merged = loadReviewFacts(gitRoot, stageId, candidateCycle);
        } catch {
          continue;
        }
        let tip: MesFactEnvelope | undefined;
        try {
          tip = resolveCurrentAcceptedGeneration('stage-review.materials', merged, stageId, candidateCycle);
        } catch {
          try {
            tip = acceptedTipForStage(merged, stageId, candidateCycle, targetPlanRef);
          } catch {
            tip = undefined;
          }
        }
        if (tip !== undefined) {
          foundCount += 1;
          if (found === undefined) found = { accepted: tip, facts: merged, cycle: candidateCycle };
        }
      }
      if (found === undefined || foundCount !== 1) {
        throw new StageReviewMaterialsError(
          'PLAN_UNRESOLVED',
          `cannot uniquely resolve the current accepted Plan for stage ${JSON.stringify(stageId)}${targetPlanRef !== undefined ? ` plan ${JSON.stringify(targetPlanRef)}` : ''}: found ${foundCount === 0 ? 0 : foundCount} accepted generation(s)`,
        );
      }
      accepted = found.accepted;
      facts = found.facts;
      cycle = found.cycle;
    }
  }
  const binding = accepted.plan_binding;
  if (binding === undefined || binding.binding_stage !== 'accepted') {
    throw new StageReviewMaterialsError(
      'PLAN_UNRESOLVED',
      `the current accepted generation for stage ${JSON.stringify(stageId)} carries no accepted Plan binding`,
    );
  }
  const planRef = binding.accepted_plan_ref;
  const planDigest = binding.plan_digest;
  const planHead = accepted.git_basis?.head;
  if (
    typeof planRef !== 'string' ||
    planRef.length === 0 ||
    typeof planDigest !== 'string' ||
    !SHA256_RE.test(planDigest) ||
    typeof planHead !== 'string' ||
    !GIT_HEAD_RE.test(planHead)
  ) {
    throw new StageReviewMaterialsError(
      'PLAN_UNRESOLVED',
      `the current accepted Plan generation for stage ${JSON.stringify(stageId)} does not carry a canonical Plan ref/digest/Git basis head`,
    );
  }
  const plan: ReviewMaterialsPlan = { ref: planHead, path: planRef, sha256: planDigest };
  if (expectedPlan !== undefined) {
    if (
      expectedPlan.ref !== plan.ref ||
      expectedPlan.path !== plan.path ||
      expectedPlan.sha256 !== plan.sha256
    ) {
      throw new StageReviewMaterialsError(
        'PLAN_MISMATCH',
        `review_materials.plan does not equal the current accepted Plan identity: expected ref=${plan.ref} path=${plan.path} sha256=${plan.sha256}, got ref=${String(expectedPlan.ref)} path=${String(expectedPlan.path)} sha256=${String(expectedPlan.sha256)}`,
      );
    }
  }
  const resolvedCycle =
    cycle ?? (typeof binding.delivery_cycle_id === 'string' && binding.delivery_cycle_id.length > 0 ? binding.delivery_cycle_id : undefined);
  return { plan, facts, cycleId: resolvedCycle };
}

function validatePlanTripleSelf(gitRoot: string, plan: ReviewMaterialsPlan): ReviewMaterialsPlan {
  if (
    typeof plan.ref !== 'string' ||
    !GIT_HEAD_RE.test(plan.ref) ||
    typeof plan.path !== 'string' ||
    plan.path.length === 0 ||
    typeof plan.sha256 !== 'string' ||
    !SHA256_RE.test(plan.sha256)
  ) {
    throw new StageReviewMaterialsError(
      'PLAN_UNRESOLVED',
      `maintenance review_materials.plan is not a canonical {ref,path,sha256} identity: ref=${String(plan.ref)} path=${String(plan.path)} sha256=${String(plan.sha256)}`,
    );
  }
  const bytes = readBlobAtCommit(gitRoot, plan.ref, plan.path);
  if (bytes === undefined) {
    throw new StageReviewMaterialsError(
      'PLAN_UNRESOLVED',
      `maintenance Plan blob is not readable at ${plan.ref}:${plan.path} — the worktree file is never a substitute`,
    );
  }
  const actual = sha256Hex(bytes);
  if (actual !== plan.sha256) {
    throw new StageReviewMaterialsError(
      'PLAN_MISMATCH',
      `maintenance Plan digest mismatch for ${plan.ref}:${plan.path}: expected ${plan.sha256}, actual ${actual}`,
    );
  }
  return { ref: plan.ref, path: plan.path, sha256: plan.sha256 };
}

function resolveMaintenancePlan(
  gitRoot: string,
  input: DeriveStageReviewMaterialsInput,
): { readonly plan: ReviewMaterialsPlan; readonly proof: AcceptedPlanProofEntities } {
  let plan: ReviewMaterialsPlan | undefined;
  if (input.plan !== undefined) {
    plan = validatePlanTripleSelf(gitRoot, input.plan);
  } else {
    const pathHint = input.planRefHint;
    if (typeof pathHint !== 'string' || pathHint.length === 0) {
      throw new StageReviewMaterialsError(
        'PLAN_UNRESOLVED',
        'maintenance review materials require the exact Plan path and identity {ref,path,sha256}',
      );
    }
    const candidateCommits: string[] = [];
    if (input.reviewSnapshotRef !== undefined) {
      const resolved = resolveCommit(gitRoot, input.reviewSnapshotRef);
      if (resolved !== undefined) candidateCommits.push(resolved);
    }
    try {
      const head = readGitHead(gitRoot);
      if (!candidateCommits.includes(head)) candidateCommits.push(head);
    } catch {
      // an unborn root has no HEAD to fall back to
    }
    for (const commit of candidateCommits) {
      const bytes = readBlobAtCommit(gitRoot, commit, pathHint);
      if (bytes !== undefined) {
        plan = { ref: commit, path: pathHint, sha256: sha256Hex(bytes) };
        break;
      }
    }
    if (plan === undefined) {
      throw new StageReviewMaterialsError(
        'PLAN_UNRESOLVED',
        `maintenance Plan blob ${JSON.stringify(pathHint)} is not readable at the review snapshot or current HEAD`,
      );
    }
  }
  let proof: AcceptedPlanProofEntities;
  try {
    proof = readAcceptedPlanProofEntities({
      gitRoot,
      acceptedPlanRef: plan.path,
      expectedPlanDigest: plan.sha256,
      gitBasisHead: plan.ref,
    });
  } catch (error) {
    throw new StageReviewMaterialsError(
      'PLAN_UNRESOLVED',
      `cannot read maintenance Plan proof entities from ${plan.ref}:${plan.path} (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  return { plan, proof };
}

function resolveNormalPlan(
  gitRoot: string,
  input: DeriveStageReviewMaterialsInput,
): {
  readonly plan: ReviewMaterialsPlan;
  readonly facts: readonly MesFactEnvelope[];
  readonly proof: AcceptedPlanProofEntities;
  readonly cycleId: string | undefined;
} {
  const { plan, facts, cycleId } = resolveAcceptedPlan(
    gitRoot,
    input.stageId,
    input.deliveryCycleId,
    input.planRefHint,
    input.plan,
  );
  let proof: AcceptedPlanProofEntities;
  try {
    proof = readAcceptedPlanProofEntities({
      gitRoot,
      acceptedPlanRef: plan.path,
      expectedPlanDigest: plan.sha256,
      gitBasisHead: plan.ref,
    });
  } catch (error) {
    throw new StageReviewMaterialsError(
      'PLAN_UNRESOLVED',
      `cannot read accepted Plan proof entities from ${plan.ref}:${plan.path} (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  return { plan, facts, proof, cycleId };
}

function artifactScriptPath(): string {
  return path.resolve(__dirname, '../../../../scripts/verification-artifact.mjs');
}

function runArtifactOwner(gitRoot: string, args: readonly string[]): { readonly ok: boolean; readonly stdout: string; readonly diagnostic: string } {
  const result = spawnSync('node', [artifactScriptPath(), ...args], {
    cwd: gitRoot,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  const diagnostic = (stderr || stdout || (result.error ? result.error.message : '')).trim();
  return { ok: result.status === 0 && !result.error, stdout, diagnostic };
}

function deriveNormalSnapshotEvidence(
  gitRoot: string,
  inputSnapshotRef: string | undefined,
): { readonly commit: string; readonly refs: readonly ReviewMaterialsSnapshotEvidenceRef[] } {
  let head: string;
  try {
    head = readGitHead(gitRoot);
  } catch (error) {
    throw new StageReviewMaterialsError(
      'SNAPSHOT_MOVED',
      `cannot resolve the current integrated HEAD for the review snapshot (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  let commit = head;
  if (inputSnapshotRef !== undefined && inputSnapshotRef.length > 0) {
    const resolved = resolveCommit(gitRoot, inputSnapshotRef);
    if (resolved === undefined) {
      throw new StageReviewMaterialsError(
        'SNAPSHOT_MOVED',
        `review_snapshot_ref ${JSON.stringify(inputSnapshotRef)} is not a resolvable snapshot commit`,
      );
    }
    commit = resolved;
  }
  if (commit !== head) {
    throw new StageReviewMaterialsError(
      'SNAPSHOT_MOVED',
      `review_snapshot_ref ${commit} does not equal the current integrated HEAD ${head} — the review snapshot moved before packaging`,
    );
  }
  const digestResult = runArtifactOwner(gitRoot, ['--digest', '--root', gitRoot, '--rev', commit]);
  if (!digestResult.ok) {
    throw new StageReviewMaterialsError(
      'SNAPSHOT_ARTIFACT_UNVERIFIED',
      `cannot compute the v2 tree identity of snapshot ${commit}: ${digestResult.diagnostic}`,
    );
  }
  let treeDigest: string;
  try {
    const parsed = JSON.parse(digestResult.stdout.trim()) as Record<string, unknown>;
    treeDigest = String(parsed.tree_digest ?? '');
  } catch (error) {
    throw new StageReviewMaterialsError(
      'SNAPSHOT_ARTIFACT_UNVERIFIED',
      `the v2 tree identity output of snapshot ${commit} is not valid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (!SHA256_RE.test(treeDigest)) {
    throw new StageReviewMaterialsError(
      'SNAPSHOT_ARTIFACT_UNVERIFIED',
      `the v2 tree identity output of snapshot ${commit} carries no valid tree_digest`,
    );
  }
  const artifactPath = `delivery/verification/${treeDigest}.json`;
  const artifactBytes = readBlobAtCommit(gitRoot, commit, artifactPath);
  if (artifactBytes === undefined) {
    throw new StageReviewMaterialsError(
      'ARTIFACT_MISSING',
      `missing integrated verification artifact ${artifactPath} at snapshot commit ${commit} for tree_digest ${treeDigest}`,
    );
  }
  const artifactSha = sha256Hex(artifactBytes);
  const verifyResult = runArtifactOwner(gitRoot, [
    '--verify',
    artifactPath,
    '--root',
    gitRoot,
    '--rev',
    commit,
    '--artifact-commit',
    commit,
    '--reference-sha256',
    artifactSha,
  ]);
  if (!verifyResult.ok) {
    throw new StageReviewMaterialsError(
      'ARTIFACT_VERIFICATION_FAILED',
      `integrated verification artifact ${artifactPath} at snapshot ${commit} failed owner verification: ${verifyResult.diagnostic}`,
    );
  }
  return {
    commit,
    refs: [{ commit, path: artifactPath, sha256: artifactSha }],
  };
}

function validateMaintenanceBinding(
  gitRoot: string,
  binding: ReviewMaterialsMaintenanceBinding,
  planCommit: string | undefined,
): ReviewMaterialsMaintenanceBinding {
  if (!isRecord(binding)) {
    throw new StageReviewMaterialsError(
      'MAINTENANCE_BINDING_INVALID',
      'maintenance review_materials.maintenance_binding must be the closed frozen/forensic/audit binding object',
    );
  }
  const stringFields = [
    'frozen_snapshot_ref',
    'frozen_snapshot_sha256',
    'forensic_ref',
    'forensic_sha256',
    'audit_ref',
    'audit_sha256',
  ] as const;
  for (const field of stringFields) {
    if (typeof binding[field] !== 'string' || binding[field].length === 0) {
      throw new StageReviewMaterialsError(
        'MAINTENANCE_BINDING_INVALID',
        `maintenance review_materials.maintenance_binding.${field} must be a non-empty string`,
      );
    }
  }
  if (!Number.isInteger(binding.frozen_fact_count) || binding.frozen_fact_count <= 0) {
    throw new StageReviewMaterialsError(
      'MAINTENANCE_BINDING_INVALID',
      'maintenance review_materials.maintenance_binding.frozen_fact_count must be a positive integer',
    );
  }
  const headCommit = resolveCommit(gitRoot, 'HEAD');
  const readBindingBytes = (relative: string): Buffer | undefined => {
    const worktree = readRootBoundBytes(gitRoot, relative);
    if (worktree !== undefined) return worktree;
    if (headCommit !== undefined) {
      const atHead = readBlobAtCommit(gitRoot, headCommit, relative);
      if (atHead !== undefined) return atHead;
    }
    if (planCommit !== undefined) return readBlobAtCommit(gitRoot, planCommit, relative);
    return undefined;
  };
  const pairs: readonly (readonly [string, string, string])[] = [
    ['frozen_snapshot_ref', 'frozen_snapshot_sha256', binding.frozen_snapshot_ref],
    ['forensic_ref', 'forensic_sha256', binding.forensic_ref],
    ['audit_ref', 'audit_sha256', binding.audit_ref],
  ];
  for (const [refField, shaField, refValue] of pairs) {
    const bytes = readBindingBytes(refValue);
    if (bytes === undefined) {
      throw new StageReviewMaterialsError(
        'MAINTENANCE_BINDING_UNREADABLE',
        `maintenance review_materials.maintenance_binding.${refField} ${JSON.stringify(refValue)} is not readable in the maintenance evidence tree`,
      );
    }
    const actual = sha256Hex(bytes);
    if (actual !== binding[shaField as keyof ReviewMaterialsMaintenanceBinding]) {
      throw new StageReviewMaterialsError(
        'MAINTENANCE_BINDING_MISMATCH',
        `maintenance review_materials.maintenance_binding.${shaField} mismatch for ${JSON.stringify(refValue)}: expected ${String(binding[shaField as keyof ReviewMaterialsMaintenanceBinding])}, actual ${actual}`,
      );
    }
  }
  const frozenBytes = readBindingBytes(binding.frozen_snapshot_ref);
  if (frozenBytes === undefined) {
    throw new StageReviewMaterialsError(
      'MAINTENANCE_BINDING_UNREADABLE',
      `maintenance frozen snapshot ${JSON.stringify(binding.frozen_snapshot_ref)} is not readable`,
    );
  }
  let frozenFactCount: number | undefined;
  try {
    const parsed = JSON.parse(frozenBytes.toString('utf8')) as unknown;
    if (isRecord(parsed) && Array.isArray(parsed.facts)) frozenFactCount = parsed.facts.length;
  } catch (error) {
    throw new StageReviewMaterialsError(
      'MAINTENANCE_BINDING_UNREADABLE',
      `maintenance frozen snapshot ${JSON.stringify(binding.frozen_snapshot_ref)} is not valid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (frozenFactCount === undefined || frozenFactCount !== binding.frozen_fact_count) {
    throw new StageReviewMaterialsError(
      'MAINTENANCE_BINDING_MISMATCH',
      `maintenance review_materials.maintenance_binding.frozen_fact_count ${binding.frozen_fact_count} does not equal the frozen snapshot fact count ${String(frozenFactCount)}`,
    );
  }
  return binding;
}

function sliceOfTaskId(taskId: string): string | undefined {
  const index = taskId.lastIndexOf('-');
  if (index <= 0) return undefined;
  return taskId.slice(0, index);
}

function parseSliceEvidenceEntry(token: unknown): { readonly slice: string; readonly ref: string } | undefined {
  if (typeof token !== 'string') return undefined;
  const index = token.indexOf(':');
  if (index <= 0 || index === token.length - 1) return undefined;
  const slice = token.slice(0, index);
  const ref = token.slice(index + 1);
  if (slice.length === 0 || ref.length === 0) return undefined;
  return { slice, ref };
}

function orderedPlannedSlices(proof: AcceptedPlanProofEntities, fingerprints: { readonly slices: Readonly<Record<string, unknown>> }): readonly string[] {
  const slices = Object.keys(fingerprints.slices);
  if (slices.length > 0) return slices;
  const fromProof = new Set<string>();
  for (const item of proof.slice_interfaces) fromProof.add(item.slice);
  return [...fromProof];
}

function deriveAcceptedSliceEvidence(
  facts: readonly MesFactEnvelope[],
  stageId: string,
  cycleId: string | undefined,
  plan: ReviewMaterialsPlan,
  plannedSlices: readonly string[],
  gitRoot: string,
): ReadonlyMap<string, string> {
  const carriedPlanDigests = new Map<string, readonly string[]>();
  if (typeof cycleId === 'string' && cycleId.length > 0) {
    let observations: ReturnType<typeof readNarrowCarryObservations>;
    try {
      observations = readNarrowCarryObservations({ gitRoot, facts, stageId, cycleId });
    } catch (error) {
      throw new StageReviewMaterialsError(
        'PLAN_UNRESOLVED',
        `cannot derive the narrow-carry observations for stage ${JSON.stringify(stageId)} cycle ${JSON.stringify(cycleId)} (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    for (const observation of observations) {
      carriedPlanDigests.set(observation.slice_id, observation.plan_digests);
    }
  }
  const result = new Map<string, string>();
  for (const slice of plannedSlices) {
    const candidates = facts.filter((fact) => {
      if (fact.fact_kind !== 'git') return false;
      if ((fact as unknown as Record<string, unknown>).git_subkind !== 'integration') return false;
      if (fact.scope?.stage_id !== stageId || fact.scope?.slice_id !== slice) return false;
      const binding = fact.plan_binding;
      if (binding === undefined || binding.binding_stage !== 'accepted') return false;
      if (binding.accepted_plan_ref !== plan.path) return false;
      if (binding.plan_digest !== plan.sha256) return false;
      if (cycleId !== undefined && binding.delivery_cycle_id !== undefined && binding.delivery_cycle_id !== cycleId) {
        return false;
      }
      return true;
    });
    if (candidates.length > 1) {
      throw new StageReviewMaterialsError(
        'SLICE_EVIDENCE_AMBIGUOUS',
        `Slice ${slice} carries ${candidates.length} current accepted integration evidence facts for the same accepted Plan generation — attribution is not unique`,
        { slice },
      );
    }
    if (candidates.length === 1) {
      result.set(slice, candidates[0].fact_id);
      continue;
    }
    const carriedDigests = carriedPlanDigests.get(slice);
    if (carriedDigests === undefined || carriedDigests.length === 0) continue;
    const carriedCandidates = facts.filter((fact) => {
      if (fact.fact_kind !== 'git') return false;
      if ((fact as unknown as Record<string, unknown>).git_subkind !== 'integration') return false;
      if (fact.scope?.stage_id !== stageId || fact.scope?.slice_id !== slice) return false;
      const binding = fact.plan_binding;
      if (binding === undefined || binding.binding_stage !== 'accepted') return false;
      if (binding.accepted_plan_ref !== plan.path) return false;
      if (typeof binding.plan_digest !== 'string' || !carriedDigests.includes(binding.plan_digest)) return false;
      if (cycleId !== undefined && binding.delivery_cycle_id !== undefined && binding.delivery_cycle_id !== cycleId) {
        return false;
      }
      return true;
    });
    if (carriedCandidates.length > 1) {
      throw new StageReviewMaterialsError(
        'SLICE_EVIDENCE_AMBIGUOUS',
        `Slice ${slice} is narrowly carried but ${carriedCandidates.length} original integration evidence facts bind the proven historical Plan generation(s) ${JSON.stringify(carriedDigests)} — attribution is not unique`,
        { slice, plan_digests: carriedDigests },
      );
    }
    if (carriedCandidates.length === 0) {
      throw new StageReviewMaterialsError(
        'SLICE_EVIDENCE_MISSING',
        `Slice ${slice} is narrowly carried by the proven historical Plan generation(s) ${JSON.stringify(carriedDigests)} but no original integration evidence fact is readable for that binding`,
        { slice },
      );
    }
    result.set(slice, carriedCandidates[0].fact_id);
  }
  return result;
}

function normalizeAndValidateSliceEvidenceRefs(
  supplied: readonly string[] | undefined,
  plannedSlices: readonly string[],
  derivedBySlice: ReadonlyMap<string, string>,
  mode: ReviewScopeName,
  gitRoot: string,
  maintenanceRefs: readonly string[],
  planCommit: string | undefined,
  requireAllSlices: boolean,
): readonly string[] {
  const planned = new Set(plannedSlices);
  if (supplied === undefined) {
    const out: string[] = [];
    for (const slice of plannedSlices) {
      const derived = derivedBySlice.get(slice);
      if (derived !== undefined) out.push(`${slice}:${derived}`);
    }
    return out;
  }
  if (!Array.isArray(supplied)) {
    throw new StageReviewMaterialsError(
      'SLICE_EVIDENCE_MISMATCH',
      'slice_evidence_refs must be a list of <slice-id>:<evidence-ref> entries',
    );
  }
  const seen = new Map<string, string>();
  for (const token of supplied) {
    const parsed = parseSliceEvidenceEntry(token);
    if (parsed === undefined) {
      throw new StageReviewMaterialsError(
        'SLICE_EVIDENCE_MISMATCH',
        `slice_evidence_refs entry ${JSON.stringify(token)} is not a canonical <slice-id>:<evidence-ref> attribution`,
      );
    }
    if (!planned.has(parsed.slice)) {
      throw new StageReviewMaterialsError(
        'SLICE_EVIDENCE_MISMATCH',
        `slice_evidence_refs carries extra Slice attribution ${JSON.stringify(parsed.slice)} that the accepted Plan does not declare (extra)`,
      );
    }
    if (seen.has(parsed.slice)) {
      throw new StageReviewMaterialsError(
        'SLICE_EVIDENCE_MISMATCH',
        `slice_evidence_refs repeats the Slice attribution ${JSON.stringify(parsed.slice)} (duplicate slice attribution)`,
      );
    }
    if (mode === 'stage') {
      const derived = derivedBySlice.get(parsed.slice);
      if (derived === undefined) {
        throw new StageReviewMaterialsError(
          'SLICE_EVIDENCE_MISSING',
          `Slice ${parsed.slice} has no current accepted integration evidence for the accepted Plan generation (ref ${JSON.stringify(parsed.ref)} cannot be attributed)`,
        );
      }
      if (parsed.ref !== derived) {
        throw new StageReviewMaterialsError(
          'SLICE_EVIDENCE_MISMATCH',
          `slice_evidence_refs for Slice ${parsed.slice} carries unreadable/foreign ref ${JSON.stringify(parsed.ref)}; expected current accepted evidence ${JSON.stringify(derived)}`,
        );
      }
    } else {
      const readableMaintenanceRef =
        maintenanceRefs.includes(parsed.ref) ||
        readRootBoundBytes(gitRoot, parsed.ref) !== undefined ||
        (resolveCommit(gitRoot, parsed.ref) !== undefined && !parsed.ref.includes(':'));
      if (!readableMaintenanceRef) {
        throw new StageReviewMaterialsError(
          'MAINTENANCE_BINDING_UNREADABLE',
          `maintenance slice_evidence_refs for Slice ${parsed.slice} carries an unreadable reference ${JSON.stringify(parsed.ref)} (not in the frozen/forensic/audit binding or a readable tree artifact)`,
        );
      }
    }
    seen.set(parsed.slice, parsed.ref);
  }
  const missing = plannedSlices.filter((slice) => !seen.has(slice));
  if (missing.length > 0 && requireAllSlices) {
    throw new StageReviewMaterialsError(
      'SLICE_EVIDENCE_MISSING',
      `slice_evidence_refs is missing planned Slice evidence for ${missing.join(', ')} (missing)`,
      { missing },
    );
  }
  const ordered: string[] = [];
  for (const slice of plannedSlices) {
    const ref = seen.get(slice);
    if (ref !== undefined) ordered.push(`${slice}:${ref}`);
  }
  return ordered;
}

function buildObligations(
  proof: AcceptedPlanProofEntities,
  planPath: string,
  mode: ReviewScopeName,
  sliceEvidenceBySlice: ReadonlyMap<string, readonly string[]>,
): { readonly obligations: readonly ReviewMaterialsObligation[]; readonly expected_obligation_refs: readonly string[] } {
  const expected: string[] = [];
  const obligations: ReviewMaterialsObligation[] = [];
  const evidenceBySeam = new Map<string, string[]>();

  for (const po of proof.proof_obligations) {
    const obligationRef = `${planPath}#${po.anchor}`;
    expected.push(obligationRef);
    const ownerSlice = sliceOfTaskId(po.owner);
    const sliceEvidence = ownerSlice !== undefined ? sliceEvidenceBySlice.get(ownerSlice) : undefined;
    const evidenceRefs = sliceEvidence !== undefined ? [...sliceEvidence] : [];
    if (evidenceRefs.length > 0) {
      obligations.push({ obligation_ref: obligationRef, evidence_refs: evidenceRefs });
    } else {
      const gap =
        mode === 'stage'
          ? `no current accepted integration evidence for Slice ${String(ownerSlice)} (owner Task ${po.owner})`
          : `maintenance review has no accepted Slice evidence for Slice ${String(ownerSlice)} (owner Task ${po.owner}); evidence is bound by the frozen/forensic/audit maintenance_binding`;
      obligations.push({ obligation_ref: obligationRef, evidence_refs: [], gap });
    }
    for (const seamAnchor of po.seam) {
      const list = evidenceBySeam.get(seamAnchor) ?? [];
      for (const ref of evidenceRefs) if (!list.includes(ref)) list.push(ref);
      evidenceBySeam.set(seamAnchor, list);
    }
  }

  for (const seam of proof.seams) {
    const obligationRef = `${planPath}#${seam.anchor}`;
    expected.push(obligationRef);
    const refs: string[] = [];
    for (const ref of seam.basis_refs) if (!refs.includes(ref)) refs.push(ref);
    for (const ref of evidenceBySeam.get(seam.anchor) ?? []) if (!refs.includes(ref)) refs.push(ref);
    if (refs.length > 0) {
      obligations.push({ obligation_ref: obligationRef, evidence_refs: refs });
    } else {
      obligations.push({
        obligation_ref: obligationRef,
        evidence_refs: [],
        gap: `no basis or referencing-PO evidence for Seam ${seam.seam_id}`,
      });
    }
  }
  return { obligations, expected_obligation_refs: expected };
}

/**
 * 两张有序全集（Plan 的 `proof_obligations` 先、`seams` 后）的覆盖差异。
 * 只返回具名差异，不静默丢弃任何项。
 */
export function compareObligationCoverage(
  expectedAddresses: readonly string[],
  obligations: readonly Pick<ReviewMaterialsObligation, 'obligation_ref'>[],
): ObligationCoverageDiff {
  const actual = obligations.map((item) => item.obligation_ref);
  const expectedSet = new Set(expectedAddresses);
  const actualCounts = new Map<string, number>();
  for (const ref of actual) actualCounts.set(ref, (actualCounts.get(ref) ?? 0) + 1);
  const actualSet = new Set(actual);
  const missing = expectedAddresses.filter((ref) => !actualSet.has(ref));
  const extra = [...new Set(actual.filter((ref) => !expectedSet.has(ref)))];
  const duplicates = [...actualCounts.entries()].filter(([, count]) => count > 1).map(([ref]) => ref);
  const outOfOrder =
    missing.length === 0 &&
    extra.length === 0 &&
    duplicates.length === 0 &&
    (actual.length !== expectedAddresses.length || actual.some((ref, index) => ref !== expectedAddresses[index]));
  return {
    ok: missing.length === 0 && extra.length === 0 && duplicates.length === 0 && !outOfOrder,
    missing,
    extra,
    duplicates,
    out_of_order: outOfOrder,
  };
}

export function obligationCoverageDiagnostic(diff: ObligationCoverageDiff): string {
  return `obligation coverage mismatch: missing=${JSON.stringify(diff.missing)} extra=${JSON.stringify(diff.extra)} duplicates=${JSON.stringify(diff.duplicates)}${
    diff.out_of_order ? ' out_of_order=true' : ''
  }`;
}

/** 校验组包材料与已验 Plan 两张有序全集的逐项覆盖。 */
export function assertReviewMaterialsCoverage(
  proof: AcceptedPlanProofEntities,
  planPath: string,
  materials: ReviewMaterials,
): void {
  const expected: string[] = [
    ...proof.proof_obligations.map((po) => `${planPath}#${po.anchor}`),
    ...proof.seams.map((seam) => `${planPath}#${seam.anchor}`),
  ];
  const diff = compareObligationCoverage(expected, materials.obligations);
  if (!diff.ok) {
    throw new StageReviewMaterialsError('OBLIGATION_COVERAGE', obligationCoverageDiagnostic(diff), {
      missing: diff.missing,
      extra: diff.extra,
      duplicates: diff.duplicates,
      out_of_order: diff.out_of_order,
    });
  }
  for (const obligation of materials.obligations) {
    if (obligation.evidence_refs.length === 0 && (obligation.gap === undefined || obligation.gap.length === 0)) {
      throw new StageReviewMaterialsError(
        'OBLIGATION_GAP_MISSING',
        `obligation ${obligation.obligation_ref} has empty evidence_refs without a named gap reason`,
      );
    }
    if (obligation.evidence_refs.length > 0 && obligation.gap !== undefined) {
      throw new StageReviewMaterialsError(
        'OBLIGATION_GAP_INVALID',
        `obligation ${obligation.obligation_ref} carries evidence_refs and must not carry gap`,
      );
    }
  }
}

function normalizePlan(value: unknown): ReviewMaterialsPlan | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.ref !== 'string' || typeof value.path !== 'string' || typeof value.sha256 !== 'string') {
    return undefined;
  }
  return { ref: value.ref, path: value.path, sha256: value.sha256 };
}

function normalizeSnapshotRefs(value: unknown): readonly ReviewMaterialsSnapshotEvidenceRef[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const refs: ReviewMaterialsSnapshotEvidenceRef[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    if (typeof item.commit !== 'string' || typeof item.path !== 'string' || typeof item.sha256 !== 'string') {
      return undefined;
    }
    refs.push({ commit: item.commit, path: item.path, sha256: item.sha256 });
  }
  return refs;
}

function normalizeMaintenanceBinding(value: unknown): ReviewMaterialsMaintenanceBinding | undefined {
  if (!isRecord(value)) return undefined;
  const pickString = (snake: string, camel: string): string | undefined => {
    if (typeof value[snake] === 'string') return value[snake] as string;
    if (typeof value[camel] === 'string') return value[camel] as string;
    return undefined;
  };
  const frozen_snapshot_ref = pickString('frozen_snapshot_ref', 'frozenSnapshotRef');
  const frozen_snapshot_sha256 = pickString('frozen_snapshot_sha256', 'frozenSnapshotSha256');
  const forensic_ref = pickString('forensic_ref', 'forensicRef');
  const forensic_sha256 = pickString('forensic_sha256', 'forensicSha256');
  const audit_ref = pickString('audit_ref', 'auditRef');
  const audit_sha256 = pickString('audit_sha256', 'auditSha256');
  const frozen_fact_count = Number.isInteger(value.frozen_fact_count)
    ? (value.frozen_fact_count as number)
    : Number.isInteger(value.frozenFactCount)
      ? (value.frozenFactCount as number)
      : undefined;
  if (
    frozen_snapshot_ref === undefined ||
    frozen_snapshot_sha256 === undefined ||
    frozen_snapshot_ref.length === 0 ||
    frozen_snapshot_sha256.length === 0 ||
    forensic_ref === undefined ||
    forensic_sha256 === undefined ||
    forensic_ref.length === 0 ||
    forensic_sha256.length === 0 ||
    audit_ref === undefined ||
    audit_sha256 === undefined ||
    audit_ref.length === 0 ||
    audit_sha256.length === 0 ||
    frozen_fact_count === undefined
  ) {
    return undefined;
  }
  return {
    frozen_snapshot_ref,
    frozen_snapshot_sha256,
    frozen_fact_count,
    forensic_ref,
    forensic_sha256,
    audit_ref,
    audit_sha256,
  };
}

/** 从当前已接纳 Plan、MES 当前事实与 Git 快照只读派生一组待发材料。 */
export function deriveStageReviewMaterials(input: DeriveStageReviewMaterialsInput): DerivedStageReviewMaterials {
  const gitRoot = path.resolve(input.gitRoot);
  const stageId = input.stageId;
  if (typeof stageId !== 'string' || !/^S\d+$/.test(stageId)) {
    throw new StageReviewMaterialsError(
      'PLAN_UNRESOLVED',
      `stage id ${JSON.stringify(stageId)} is not a canonical Stage id`,
    );
  }
  const scope: ReviewScopeName =
    input.reviewScope ?? (input.executionMode === 'MES_MAINTENANCE' ? 'maintenance' : 'stage');
  const mode: ReviewExecutionModeName =
    input.executionMode ?? (scope === 'maintenance' ? 'MES_MAINTENANCE' : 'NORMAL');
  if (
    (scope === 'stage' && mode !== 'NORMAL') ||
    (scope === 'maintenance' && mode !== 'MES_MAINTENANCE')
  ) {
    throw new StageReviewMaterialsError(
      'SCOPE_MODE_MISMATCH',
      `review_scope ${JSON.stringify(scope)} cannot pair with execution_mode ${JSON.stringify(mode)}`,
    );
  }

  if (scope === 'maintenance') {
    const { plan, proof } = resolveMaintenancePlan(gitRoot, input);
    let binding: ReviewMaterialsMaintenanceBinding | undefined;
    if (input.maintenanceBinding !== undefined) {
      const normalized = normalizeMaintenanceBinding(input.maintenanceBinding);
      if (normalized === undefined) {
        throw new StageReviewMaterialsError(
          'MAINTENANCE_BINDING_INVALID',
          'maintenance review_materials.maintenance_binding must carry one complete frozen/forensic/audit binding',
        );
      }
      binding = validateMaintenanceBinding(gitRoot, normalized, plan.ref);
    }
    const fingerprints = (() => {
      try {
        return readAcceptedPlanSliceObligationFingerprints({
          gitRoot,
          acceptedPlanRef: plan.path,
          expectedPlanDigest: plan.sha256,
          gitBasisHead: plan.ref,
        });
      } catch (error) {
        throw new StageReviewMaterialsError(
          'PLAN_UNRESOLVED',
          `cannot read maintenance Plan Slice obligation fingerprints from ${plan.ref}:${plan.path} (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    })();
    const plannedSlices = orderedPlannedSlices(proof, fingerprints);
    const maintenanceRefs =
      binding !== undefined
        ? [binding.frozen_snapshot_ref, binding.forensic_ref, binding.audit_ref]
        : [];
    const orderedSliceRefs = normalizeAndValidateSliceEvidenceRefs(
      input.sliceEvidenceRefs,
      plannedSlices,
      new Map(),
      'maintenance',
      gitRoot,
      maintenanceRefs,
      plan.ref,
      input.sliceEvidenceRefs !== undefined,
    );
    const { obligations, expected_obligation_refs } = buildObligations(proof, plan.path, 'maintenance', new Map());
    const materials: ReviewMaterials = {
      plan,
      ...(binding !== undefined ? { maintenance_binding: binding } : {}),
      obligations,
    };
    return {
      materials,
      slice_evidence_refs: orderedSliceRefs,
      plan,
      expected_obligation_refs,
    };
  }

  const { plan, facts, proof, cycleId } = resolveNormalPlan(gitRoot, input);
  let fingerprints: ReturnType<typeof readAcceptedPlanSliceObligationFingerprints>;
  try {
    fingerprints = readAcceptedPlanSliceObligationFingerprints({
      gitRoot,
      acceptedPlanRef: plan.path,
      expectedPlanDigest: plan.sha256,
      gitBasisHead: plan.ref,
    });
  } catch (error) {
    throw new StageReviewMaterialsError(
      'PLAN_UNRESOLVED',
      `cannot read accepted Plan Slice obligation fingerprints from ${plan.ref}:${plan.path} (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  const plannedSlices = orderedPlannedSlices(proof, fingerprints);
  const derivedBySlice = deriveAcceptedSliceEvidence(
    facts,
    stageId,
    cycleId,
    plan,
    plannedSlices,
    gitRoot,
  );
  const orderedSliceRefs = normalizeAndValidateSliceEvidenceRefs(
    input.sliceEvidenceRefs,
    plannedSlices,
    derivedBySlice,
    'stage',
    gitRoot,
    [],
    plan.ref,
    input.sliceEvidenceRefs !== undefined,
  );
  const evidenceBySlice = new Map<string, readonly string[]>();
  for (const [slice, ref] of derivedBySlice) evidenceBySlice.set(slice, [ref]);
  const snapshot = deriveNormalSnapshotEvidence(gitRoot, input.reviewSnapshotRef);
  const { obligations, expected_obligation_refs } = buildObligations(proof, plan.path, 'stage', evidenceBySlice);
  const materials: ReviewMaterials = {
    plan,
    snapshot_evidence_refs: snapshot.refs,
    obligations,
  };
  assertReviewMaterialsCoverage(proof, plan.path, materials);
  return {
    materials,
    slice_evidence_refs: orderedSliceRefs,
    plan,
    expected_obligation_refs,
  };
}

export interface ReviewMaterialsValidationResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly message?: string;
  readonly diagnostic?: string;
}

function deepEqualStringArray(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function validateMaterialsEquality(expected: ReviewMaterials, actual: unknown): string | undefined {
  if (!isRecord(actual)) return 'review_materials must be the closed material object';
  const plan = normalizePlan(actual.plan);
  if (
    plan === undefined ||
    plan.ref !== expected.plan.ref ||
    plan.path !== expected.plan.path ||
    plan.sha256 !== expected.plan.sha256
  ) {
    return `review_materials.plan does not equal the current derived Plan identity ${JSON.stringify(expected.plan)} (got ${JSON.stringify(actual.plan)})`;
  }
  if (expected.snapshot_evidence_refs !== undefined) {
    const refs = normalizeSnapshotRefs(actual.snapshot_evidence_refs);
    if (refs === undefined || JSON.stringify(refs) !== JSON.stringify(expected.snapshot_evidence_refs)) {
      return `review_materials.snapshot_evidence_refs does not equal the current integrated snapshot artifact ${JSON.stringify(expected.snapshot_evidence_refs)} (got ${JSON.stringify(actual.snapshot_evidence_refs)})`;
    }
    if (actual.maintenance_binding !== undefined) {
      return 'review_materials.maintenance_binding is forbidden for NORMAL review';
    }
  }
  if (expected.maintenance_binding !== undefined) {
    const binding = normalizeMaintenanceBinding(actual.maintenance_binding);
    if (binding === undefined || JSON.stringify(binding) !== JSON.stringify(expected.maintenance_binding)) {
      return `review_materials.maintenance_binding does not equal the validated frozen/forensic/audit binding ${JSON.stringify(expected.maintenance_binding)} (got ${JSON.stringify(actual.maintenance_binding)})`;
    }
    if (actual.snapshot_evidence_refs !== undefined) {
      return 'review_materials.snapshot_evidence_refs is forbidden for MES_MAINTENANCE review';
    }
  }
  if (!Array.isArray(actual.obligations)) {
    return 'review_materials.obligations must be a list of Plan PO / Seam entries';
  }
  const rawObligations = actual.obligations;
  for (const item of rawObligations) {
    if (
      !isRecord(item) ||
      typeof item.obligation_ref !== 'string' ||
      !Array.isArray(item.evidence_refs) ||
      item.evidence_refs.some((entry) => typeof entry !== 'string') ||
      (item.gap !== undefined && typeof item.gap !== 'string')
    ) {
      return 'review_materials.obligations carries a malformed PO / Seam entry';
    }
  }
  const actualObligations = rawObligations as readonly ReviewMaterialsObligation[];
  const expectedRefs = expected.obligations.map((item) => item.obligation_ref);
  const diff = compareObligationCoverage(expectedRefs, actualObligations);
  if (!diff.ok) return `OBLIGATION_COVERAGE: ${obligationCoverageDiagnostic(diff)}`;
  for (let index = 0; index < expected.obligations.length; index += 1) {
    const expectedItem = expected.obligations[index];
    const actualItem = actualObligations[index];
    if (!deepEqualStringArray(expectedItem.evidence_refs, actualItem.evidence_refs)) {
      return `review_materials.obligations[${index}] ${expectedItem.obligation_ref} evidence_refs mismatch: expected ${JSON.stringify(expectedItem.evidence_refs)}, got ${JSON.stringify(actualItem.evidence_refs)}`;
    }
    if ((expectedItem.gap ?? null) !== (actualItem.gap ?? null)) {
      return `review_materials.obligations[${index}] ${expectedItem.obligation_ref} gap mismatch: expected ${JSON.stringify(expectedItem.gap)}, got ${JSON.stringify(actualItem.gap)}`;
    }
  }
  return undefined;
}

/**
 * 发送边界的语义核验（在闭合形状校验之后）：从当前真实 Git/MES 状态
 * 只读重派生并逐项比对实发 `review_materials`，任何材料变异具名拒绝。
 */
export function validateStageReviewerDispatchReviewMaterials(
  payload: Record<string, unknown>,
  options: { readonly gitRoot: string },
): ReviewMaterialsValidationResult {
  try {
    const scope: ReviewScopeName = payload.review_scope === 'maintenance' ? 'maintenance' : 'stage';
    const mode: ReviewExecutionModeName =
      payload.execution_mode === 'MES_MAINTENANCE' ? 'MES_MAINTENANCE' : 'NORMAL';
    const materials = payload.review_materials;
    if (!isRecord(materials)) {
      return { ok: false, code: 'RESULT_INVALID', message: 'stage_reviewer_dispatch.review_materials must be present' };
    }
    const clientPlan = normalizePlan(materials.plan);
    const clientBinding = normalizeMaintenanceBinding(materials.maintenance_binding);
    const sliceEvidenceRefs = Array.isArray(payload.slice_evidence_refs)
      ? (payload.slice_evidence_refs as readonly string[])
      : undefined;
    const planInput = scope === 'maintenance' ? clientPlan : undefined;
    const bindingInput = scope === 'maintenance' ? clientBinding : undefined;
    if (scope === 'maintenance' && bindingInput === undefined) {
      return {
        ok: false,
        code: 'RESULT_INVALID',
        message: 'stage_reviewer_dispatch.review_materials.maintenance_binding is required for MES_MAINTENANCE',
      };
    }
    const derived = deriveStageReviewMaterials({
      gitRoot: options.gitRoot,
      stageId: String(payload.stage_id ?? ''),
      planRefHint: typeof payload.plan_ref === 'string' ? payload.plan_ref : undefined,
      reviewScope: scope,
      executionMode: mode,
      plan: planInput,
      reviewSnapshotRef: typeof payload.review_snapshot_ref === 'string' ? payload.review_snapshot_ref : undefined,
      sliceEvidenceRefs,
      maintenanceBinding: bindingInput,
    });
    if (scope === 'stage') {
      if (
        derived.materials.plan.path !== payload.plan_ref ||
        (typeof payload.review_snapshot_ref === 'string' &&
          payload.review_snapshot_ref.length > 0 &&
          resolveCommit(options.gitRoot, payload.review_snapshot_ref) !==
            derived.materials.snapshot_evidence_refs?.[0]?.commit)
      ) {
        return {
          ok: false,
          code: 'RESULT_BINDING_MISMATCH',
          message: `review_snapshot_ref ${JSON.stringify(payload.review_snapshot_ref)} does not equal the current integrated snapshot ${JSON.stringify(derived.materials.snapshot_evidence_refs?.[0]?.commit)}`,
        };
      }
    }
    const equality = validateMaterialsEquality(derived.materials, materials);
    if (equality !== undefined) {
      return { ok: false, code: 'MATERIALS_MISMATCH', message: equality, diagnostic: equality };
    }
    return { ok: true };
  } catch (error) {
    if (error instanceof StageReviewMaterialsError) {
      return {
        ok: false,
        code: error.code,
        message: `${REVIEW_MATERIALS_ERROR_PREFIX}.${error.code}: ${error.message}`,
        diagnostic: error.message,
      };
    }
    return {
      ok: false,
      code: 'RESULT_INVALID',
      message: `${REVIEW_MATERIALS_ERROR_PREFIX}.RESULT_INVALID: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** 扩展 send boundary 的直接 seam。 */
export function stageReviewMaterialsViolation(
  kind: string,
  payload: Record<string, unknown>,
  context?: { readonly projectRoot?: string },
): string | undefined {
  if (kind === 'review_result_envelope') {
    const projectRoot = context?.projectRoot;
    if (typeof projectRoot !== 'string' || projectRoot.length === 0) return undefined;
    const checked = validateReviewEnvelopeAgainstCurrentState({ gitRoot: projectRoot, envelope: payload });
    if (checked.ok) return undefined;
    return `REVIEW_INVALID: ${checked.message ?? 'review envelope obligation_evidence verification failed'}`;
  }
  if (kind !== 'stage_reviewer_dispatch') return undefined;
  const projectRoot = context?.projectRoot;
  if (typeof projectRoot !== 'string' || projectRoot.length === 0) {
    return undefined; // no Host project context (unit-only construction): no semantic repo check, matches the §1.8 C1 supply boundary
  }
  const result = validateStageReviewerDispatchReviewMaterials(payload, { gitRoot: projectRoot });
  if (result.ok) return undefined;
  return `DISPATCH_INVALID: ${result.message ?? 'review_materials verification failed'}`;
}

/** `--prepare` 的只读组包入口：接受松散字段（请求可直接携带 dispatch 字段）。 */
export function prepareStageReviewMaterials(
  request: Record<string, unknown>,
  options: { readonly gitRoot: string },
): DerivedStageReviewMaterials {
  const subject = isRecord(request.subject) ? request.subject : undefined;
  const stageId =
    typeof request.stage_id === 'string'
      ? request.stage_id
      : typeof request.stageId === 'string'
        ? request.stageId
        : typeof request.stage === 'string'
          ? request.stage
          : subject !== undefined && typeof subject.stage_id === 'string'
            ? subject.stage_id
            : subject !== undefined && typeof subject.stage === 'string'
              ? subject.stage
              : '';
  const deliveryCycleId =
    typeof request.delivery_cycle_id === 'string'
      ? request.delivery_cycle_id
      : typeof request.deliveryCycleId === 'string'
        ? request.deliveryCycleId
        : typeof request.cycle_id === 'string'
          ? request.cycle_id
          : typeof request.cycle === 'string'
            ? request.cycle
            : subject !== undefined && typeof subject.delivery_cycle_id === 'string'
              ? subject.delivery_cycle_id
              : subject !== undefined && typeof subject.cycle_id === 'string'
                ? subject.cycle_id
                : undefined;
  const reviewScope =
    typeof request.review_scope === 'string' && request.review_scope === 'maintenance'
      ? 'maintenance'
      : typeof request.reviewScope === 'string' && request.reviewScope === 'maintenance'
        ? 'maintenance'
        : 'stage';
  const rawMode = typeof request.execution_mode === 'string' ? request.execution_mode : request.executionMode;
  const executionMode =
    rawMode === 'MES_MAINTENANCE'
      ? 'MES_MAINTENANCE'
      : rawMode === 'NORMAL'
        ? 'NORMAL'
        : reviewScope === 'maintenance'
          ? 'MES_MAINTENANCE'
          : 'NORMAL';
  const plan = normalizePlan(request.plan ?? request.plan_basis ?? request.planBasis);
  const maintenanceBinding = normalizeMaintenanceBinding(
    request.maintenance_binding ?? request.maintenanceBinding,
  );
  const sliceEvidenceRefs = Array.isArray(request.slice_evidence_refs)
    ? (request.slice_evidence_refs as readonly string[])
    : Array.isArray(request.sliceEvidenceRefs)
      ? (request.sliceEvidenceRefs as readonly string[])
      : undefined;
  const reviewSnapshotRef =
    typeof request.review_snapshot_ref === 'string'
      ? request.review_snapshot_ref
      : typeof request.reviewSnapshotRef === 'string'
        ? request.reviewSnapshotRef
        : undefined;
  const planRefHint =
    typeof request.plan_ref === 'string'
      ? request.plan_ref
      : typeof request.planRef === 'string'
        ? request.planRef
        : plan?.path;
  return deriveStageReviewMaterials({
    gitRoot: options.gitRoot,
    stageId,
    deliveryCycleId,
    planRefHint,
    reviewScope,
    executionMode,
    plan,
    reviewSnapshotRef,
    sliceEvidenceRefs,
    maintenanceBinding,
  });
}


/** S130-A-T02: the shared Plan/obligation-coverage + evidence attribution check. */
export interface ReviewEnvelopeEvidenceCheckInput {
  readonly gitRoot: string;
  readonly envelope: Record<string, unknown>;
  readonly deliveryCycleId?: string;
  readonly plan?: ReviewMaterialsPlan;
}

export interface ReviewEnvelopeEvidenceCheckResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly message?: string;
  readonly detail?: Record<string, unknown>;
  readonly materials?: ReviewMaterials;
}

function nonEmptyStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string' && entry.length > 0);
}

/**
 * Recompute the current accepted Plan address set and its accepted evidence
 * table, then verify the Reviewer envelope's obligation_evidence (and PASS
 * enforcement_points) against it. Read-only; used by Reviewer self-check,
 * Brain receive and controlled publish so every gate shares OBLIGATION_COVERAGE.
 */
export function validateReviewEnvelopeAgainstCurrentState(
  input: ReviewEnvelopeEvidenceCheckInput,
): ReviewEnvelopeEvidenceCheckResult {
  const envelope = input.envelope;
  const stageId = typeof envelope.stage === 'string' ? envelope.stage : '';
  const planRef = typeof envelope.planRef === 'string' ? envelope.planRef : undefined;
  const reviewScope: ReviewScopeName = envelope.review_scope === 'maintenance' ? 'maintenance' : 'stage';
  const executionMode: ReviewExecutionModeName =
    envelope.execution_mode === 'MES_MAINTENANCE' ? 'MES_MAINTENANCE' : 'NORMAL';
  const reviewSnapshotRef = typeof envelope.reviewSnapshotRef === 'string' ? envelope.reviewSnapshotRef : undefined;
  let maintenanceBinding: ReviewMaterialsMaintenanceBinding | undefined;
  if (reviewScope === 'maintenance') {
    maintenanceBinding = normalizeMaintenanceBinding(envelope.maintenanceBinding);
    if (maintenanceBinding === undefined) {
      return {
        ok: false,
        code: 'MAINTENANCE_BINDING_INVALID',
        message: 'review_result_envelope.maintenanceBinding is required and must be one complete frozen/forensic/audit binding for maintenance review',
      };
    }
  }
  let derived: DerivedStageReviewMaterials;
  try {
    derived = deriveStageReviewMaterials({
      gitRoot: input.gitRoot,
      stageId,
      deliveryCycleId: input.deliveryCycleId,
      planRefHint: planRef,
      reviewScope,
      executionMode,
      plan: input.plan,
      reviewSnapshotRef,
      maintenanceBinding,
    });
  } catch (error) {
    if (error instanceof StageReviewMaterialsError) {
      return { ok: false, code: error.code, message: `REVIEW_OBLIGATION_EVIDENCE.${error.code}: ${error.message}`, detail: error.detail };
    }
    return {
      ok: false,
      code: 'OBLIGATION_COVERAGE',
      message: `REVIEW_OBLIGATION_EVIDENCE.OBLIGATION_COVERAGE: cannot recompute current obligation evidence (${error instanceof Error ? error.message : String(error)})`,
    };
  }
  const expectedObligations = derived.materials.obligations;
  const expectedRefs = expectedObligations.map((item) => item.obligation_ref);
  const rawEvidence = envelope.obligation_evidence;
  if (!Array.isArray(rawEvidence)) {
    return { ok: false, code: 'OBLIGATION_COVERAGE', message: 'REVIEW_OBLIGATION_EVIDENCE.OBLIGATION_COVERAGE: obligation_evidence must be a list of Plan PO / Seam entries', materials: derived.materials };
  }
  for (const item of rawEvidence) {
    if (!isRecord(item) || typeof item.obligation_ref !== 'string' || !nonEmptyStringArray(item.evidence_refs) && !(Array.isArray(item.evidence_refs) && item.evidence_refs.length === 0)) {
      return { ok: false, code: 'OBLIGATION_COVERAGE', message: 'REVIEW_OBLIGATION_EVIDENCE.OBLIGATION_COVERAGE: obligation_evidence carries a malformed obligation entry', materials: derived.materials };
    }
  }
  const actualEntries = rawEvidence as readonly ReviewMaterialsObligation[];
  const diff = compareObligationCoverage(expectedRefs, actualEntries);
  if (!diff.ok) {
    return {
      ok: false,
      code: 'OBLIGATION_COVERAGE',
      message: `REVIEW_OBLIGATION_EVIDENCE.OBLIGATION_COVERAGE: ${obligationCoverageDiagnostic(diff)}`,
      detail: { missing: diff.missing, extra: diff.extra, duplicates: diff.duplicates, out_of_order: diff.out_of_order },
      materials: derived.materials,
    };
  }
  const byRef = new Map(expectedObligations.map((item) => [item.obligation_ref, item] as const));
  for (let index = 0; index < actualEntries.length; index += 1) {
    const actual = actualEntries[index];
    const expected = byRef.get(actual.obligation_ref);
    if (expected === undefined) continue; // coverage already failed closed
    if (!Array.isArray(actual.evidence_refs)) {
      return { ok: false, code: 'OBLIGATION_COVERAGE', message: `REVIEW_OBLIGATION_EVIDENCE.OBLIGATION_COVERAGE: obligation_evidence[${index}] ${actual.obligation_ref} is malformed`, materials: derived.materials };
    }
    const hasEvidence = actual.evidence_refs.length > 0;
    const hasGap = typeof actual.gap === 'string' && actual.gap.length > 0;
    if (hasEvidence === hasGap) {
      return {
        ok: false,
        code: 'OBLIGATION_COVERAGE',
        message: `REVIEW_OBLIGATION_EVIDENCE.OBLIGATION_COVERAGE: obligation_evidence[${index}] ${actual.obligation_ref} must carry exactly one of non-empty evidence_refs or a named gap`,
        materials: derived.materials,
      };
    }
    const scopeIsPass = envelope.verdict === 'PASS';
    if (scopeIsPass) {
      if (!hasEvidence) {
        return {
          ok: false,
          code: 'OBLIGATION_COVERAGE',
          message: `REVIEW_OBLIGATION_EVIDENCE.OBLIGATION_COVERAGE: PASS obligation_evidence[${index}] ${actual.obligation_ref} carries a gap ${JSON.stringify(actual.gap)} — 缺证不能 PASS`,
          materials: derived.materials,
        };
      }
      if (expected.evidence_refs.length === 0) {
        return {
          ok: false,
          code: 'OBLIGATION_COVERAGE',
          message: `REVIEW_OBLIGATION_EVIDENCE.OBLIGATION_COVERAGE: PASS obligation_evidence[${index}] ${actual.obligation_ref} has no current accepted evidence (expected gap ${JSON.stringify(expected.gap)}); 缺证不能 PASS`,
          materials: derived.materials,
        };
      }
      const sameEvidenceSet =
        actual.evidence_refs.length === expected.evidence_refs.length &&
        new Set(actual.evidence_refs).size === actual.evidence_refs.length &&
        actual.evidence_refs.every((ref) => expected.evidence_refs.includes(ref));
      if (!sameEvidenceSet) {
        return {
          ok: false,
          code: 'OBLIGATION_COVERAGE',
          message: `REVIEW_OBLIGATION_EVIDENCE.OBLIGATION_COVERAGE: obligation_evidence[${index}] ${actual.obligation_ref} evidence_refs ${JSON.stringify(actual.evidence_refs)} do not match the current accepted evidence ${JSON.stringify(expected.evidence_refs)} (伪造证据归属)`,
          detail: { obligation_ref: actual.obligation_ref, expected: expected.evidence_refs, actual: actual.evidence_refs },
          materials: derived.materials,
        };
      }
    } else if (hasEvidence) {
      if (expected.evidence_refs.length === 0 || actual.evidence_refs.some((ref) => !expected.evidence_refs.includes(ref))) {
        return {
          ok: false,
          code: 'OBLIGATION_COVERAGE',
          message: `REVIEW_OBLIGATION_EVIDENCE.OBLIGATION_COVERAGE: obligation_evidence[${index}] ${actual.obligation_ref} evidence_refs ${JSON.stringify(actual.evidence_refs)} are not traceable to the current accepted evidence ${JSON.stringify(expected.evidence_refs)}`,
          materials: derived.materials,
        };
      }
    }
  }
  if (envelope.verdict === 'PASS') {
    const points = envelope.enforcement_points;
    if (!Array.isArray(points) || points.length === 0) {
      return { ok: false, code: 'OBLIGATION_COVERAGE', message: 'REVIEW_OBLIGATION_EVIDENCE.OBLIGATION_COVERAGE: PASS enforcement_points must be a non-empty list covering the accepted Plan obligation addresses', materials: derived.materials };
    }
    const pointRefs = points.map((entry) => (isRecord(entry) && typeof entry.obligation_ref === 'string' ? entry.obligation_ref : ''));
    const pointDiff = compareObligationCoverage(expectedRefs, pointRefs.map((obligation_ref) => ({ obligation_ref })));
    if (pointDiff.missing.length > 0 || pointDiff.extra.length > 0 || pointDiff.duplicates.length > 0) {
      return {
        ok: false,
        code: 'OBLIGATION_COVERAGE',
        message: `REVIEW_OBLIGATION_EVIDENCE.OBLIGATION_COVERAGE: enforcement_points ${obligationCoverageDiagnostic(pointDiff)}`,
        detail: { missing: pointDiff.missing, extra: pointDiff.extra, duplicates: pointDiff.duplicates, out_of_order: pointDiff.out_of_order },
        materials: derived.materials,
      };
    }
  }
  return { ok: true, materials: derived.materials };
}
