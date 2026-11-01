/**
 * @proofloop/runtime — mechanical catalog family: Execute CV Result
 * (R3-B / G6, ADR-026 / E2E-33 / STATIC-41, .agents/contracts/framework/runtime.md#/entities/mes-binding-critical-identity /
 * §2.2.3, .agents/contracts/framework/runtime.md#/entities/mes-operational-transaction-boundary).
 *
 * Brain owns whether a fresh verifier CV output is accepted and how the flow
 * proceeds; Runtime only verifies the requested acceptance is legally bindable
 * to the current durable relation and materializes the durable outcome:
 *
 * Caller-owned (semantic sources that cannot be derived from current durable
 * state):
 *   - the submitted CV result (`result` — the exact verifier envelope the
 *     Worker/Verifier produced; Runtime re-validates it with the existing
 *     `validateCvResult` seam and never trusts caller-shaped facts);
 *   - the current Slice-lane action token (`lane_action_token`, Brain-held
 *     opaque token; the submitted CV result's token must equal it, §4.3).
 *
 * Runtime derives (never caller-supplied):
 *   - the current open delivery cycle and the current accepted Plan
 *     generation of the same (stage, cycle) cohort;
 *   - the current Work lineage tip of that (stage, slice, cycle, generation)
 *     lane;
 *   - the durable `result` fact identity (`fact_id` / `result_ref`) from the
 *     semantic replay identity, and the `result_payload_digest` from the
 *     S03-A-T01 canonical digest over the validated CV semantic payload;
 *   - the submitted `resultRef` is an OPTIONAL non-identity claimant: the
 *     first legal NORMAL submission omits it (the CV never predicts/fakes a
 *     durable identity that does not exist yet); the durable `result_ref` is
 *     always derived from the replay tuple and the submitted ref is never
 *     consumed for it. The submitted ref does NOT enter the payload digest:
 *     the digest definition stays byte-identical to the pre-patch owner, so
 *     old accepted submissions (which legally carried resultRef) replay
 *     byte-identically against unmodified snapshots — no same-identity
 *     different-digest conflict — while different-semantic-payload conflicts
 *     keep holding unchanged;
 *   - (S21-D-T01) the basis-version proof `basis_diff_digest` of a NEW NORMAL
 *     Slice-level CV `result` fact (tech-spec/contracts.md §2.6 REQ-5 unique
 *     exception): the canonical sha256 of {recorded head, controlled snapshot
 *     tree of the lane worktree} — derived on an isolated temporary index
 *     (`GIT_INDEX_FILE` → `read-tree <head>` + `add -A` + `write-tree`), so an
 *     ADDED/untracked file, a MODIFICATION, a DELETION and a FILE MODE change
 *     are all covered and the real index / worktree / ref are never touched.
 *     It participates in the replay identity of NEW facts, and it is
 *     mechanically interlocked with the REQUIRED `gitBasis.diffRef` product by
 *     CONTENT (applied to the recorded head tree on a second isolated index it
 *     must reproduce the SAME tree; a missing / escaping / non-regular /
 *     stale / forged / incomplete product is a typed no-write). Facts written
 *     by the pre-patch owner carry no such field: their REPLAY is matched on
 *     the pre-patch identity first and stays byte-identical (never back-filled);
 *   - for `FINDINGS`/`BLOCKED`: the required `finding` fact(s) bound to that
 *     durable result (verifier verdict + the CV's non-null claim) — Brain
 *     arbitration is a SEPARATE later event (R3-C), never materialized here.
 *
 * Acceptances for R3 (fail-closed, no-write on any deviation): stale
 * Work/generation/token, ambiguous/missing cycle or accepted generation,
 * cross-stage slice smuggling, non-Slice (task) scope claims, PASS with a
 * non-null claim, FINDINGS/BLOCKED with a null claim, replay with a
 * different payload under the same durable identity (typed conflict), and
 * any attempt to route / choose next action from the verifier claim.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { canonicalStringify } from '../canonical';
import { canonicalPathWithinRoot, openNoFollowRead } from '../path-guard';
import {
  resolveCurrentAcceptedGeneration,
  resolveCurrentWorkTip,
} from './binding';
import {
  resolveCurrentOpenCycle,
} from './cycle';
import { materializeFail } from './materialization-error';
import { validateCvResult, CvResultEnvelope, CvVerdict } from '../execute/cv-result';
import type {
  MesSemanticEvent,
  MesSemanticEventCatalogEntry,
  MesSemanticEventHandler,
  MesSemanticEventMaterialization,
} from './semantic-event';
import type { MesFactEnvelope, MesGitBasis, MesPlanBinding } from './types';
import { sourceIdentityDigest, payloadString, isNonEmptyString } from '../mes/semantic-event-common';

/** The one CV Result event kind. */
export const CV_RESULT_EVENT_KIND = 'execute.cv_result';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * (S23-C-T01 / DEV-01) Cycle / accepted-generation / Work-tip resolution is the
 * ONE shared implementation in `./binding`. This family contributes only its own
 * wording — no private copy may decide currentness again.
 */
const CV_TEXTS = {
  noOpenCycle: 'no CV materialization before an accepted Plan generation exists',
  noAcceptedGeneration: 'no CV materialization',
  noWorkAttempt: 'CV result',
};

/** The S03-A-T01 canonical digest over the validated CV semantic payload. */
function cvPayloadDigest(result: CvResultEnvelope): string {
  const payload: Record<string, unknown> = {
    execution_mode: result.execution_mode,
    verdict: result.verdict,
    verification_type: result.verification_type,
    stage_id: result.stage_id,
    slice_id: result.slice_id,
    planRef: result.planRef,
    authorityRefs: result.authorityRefs,
    gitBasis: result.gitBasis,
    summary: result.summary,
    acceptance_refs_checked: result.acceptance_refs_checked,
    failed_acceptance_refs: result.failed_acceptance_refs,
    invalid_tests: result.invalid_tests,
    counterexamples: result.counterexamples,
    scope_violations: result.scope_violations,
    forbidden_substitutions: result.forbidden_substitutions,
    regression_failures: result.regression_failures,
    claimed_route_code: result.claimed_route_code,
  };
  if (result.failed_criterion !== undefined) payload.failed_criterion = result.failed_criterion;
  if (result.failure_signature !== undefined) payload.failure_signature = result.failure_signature;
  if (result.required_recheck_scope !== undefined) payload.required_recheck_scope = result.required_recheck_scope;
  if (result.previous_failure_signature !== undefined) payload.previous_failure_signature = result.previous_failure_signature;
  if (result.repair_diff_basis !== undefined) payload.repair_diff_basis = result.repair_diff_basis;
  if (result.subtype !== undefined) payload.subtype = result.subtype;
  if (result.reason !== undefined) payload.reason = result.reason;
  if (result.invalidation_scope !== undefined) payload.invalidation_scope = result.invalidation_scope;
  if (result.resume_target !== undefined) payload.resume_target = result.resume_target;
  return createHash('sha256').update(canonicalStringify(payload), 'utf8').digest('hex');
}


/**
 * Run one Git plumbing call against either a temporary index
 * (`GIT_INDEX_FILE` → `indexFile`) or the plain environment (the caller's own
 * `GIT_INDEX_FILE` is never inherited: a stale value must not redirect an
 * operation onto the real index). Every failure is a typed no-write.
 */
function gitBasisCall(
  eventKind: string,
  cwd: string,
  args: readonly string[],
  indexFile?: string,
  failureCode: 'unreadable' | 'binding-mismatch' = 'unreadable',
): string {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.GIT_INDEX_FILE;
  if (indexFile !== undefined) env.GIT_INDEX_FILE = indexFile;
  try {
    return execFileSync('git', [...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? '').trim();
    materializeFail(
      failureCode,
      `semantic event ${eventKind} could not derive the controlled CV basis snapshot (git ${args[0]} failed${stderr === '' ? '' : `: ${stderr}`}) — no-write`,
      eventKind,
    );
  }
}

/** Read the REQUIRED `gitBasis.diffRef` product as a root-bound regular file. */
function readDiffRefProduct(eventKind: string, root: string, diffRef: string): Buffer {
  const opened = openNoFollowRead(root, diffRef);
  if (!opened.ok) {
    materializeFail(
      'unreadable',
      `semantic event ${eventKind} requires a readable root-bound regular-file gitBasis.diffRef product ${JSON.stringify(diffRef)} (${opened.reason}) — no-write`,
      eventKind,
    );
  }
  try {
    return fs.readFileSync(opened.fd);
  } catch {
    materializeFail(
      'unreadable',
      `semantic event ${eventKind} could not read the gitBasis.diffRef product ${JSON.stringify(diffRef)} — no-write`,
      eventKind,
    );
  } finally {
    fs.closeSync(opened.fd);
  }
}

/**
 * The ONE basis-version derivation of this module (PO-S21-D-01 / PO-S21-D-03):
 *
 *   digest = sha256(canonicalStringify({head, tree}))
 *
 * where `tree` is the CONTROLLED SNAPSHOT TREE of the current lane worktree
 * (`read-tree <head>` + `add -A` + `write-tree` on an isolated temporary
 * index — untracked files, modifications, deletions and mode changes are all
 * covered, `.gitignore` is respected, and the real index / worktree / ref are
 * never written), and the REQUIRED `diffRef` product is interlocked by CONTENT:
 * applied to the recorded `head` tree on a SECOND isolated temporary index it
 * must reproduce the very same tree. Any deviation (missing / escaping /
 * non-regular / unreadable product, a product that is stale, forged or
 * incomplete — e.g. it omits an untracked file) is a typed no-write.
 *
 * The value is never caller-supplied and never read from the environment.
 */
function deriveBasisDiffDigest(
  eventKind: string,
  root: string | undefined,
  worktreeRef: string,
  head: string,
  diffRef: string,
): string {
  if (!isNonEmptyString(root)) {
    materializeFail(
      'unreadable',
      `semantic event ${eventKind} requires the canonical project root to derive the CV basis version — no-write`,
      eventKind,
    );
  }
  const worktreeAbs = canonicalPathWithinRoot(root as string, worktreeRef);
  if (worktreeAbs === null) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} lane worktree ${JSON.stringify(worktreeRef)} does not resolve inside the project root — no-write`,
      eventKind,
    );
  }
  const patchBytes = readDiffRefProduct(eventKind, root as string, diffRef);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-cv-basis-'));
  try {
    const snapshotIndex = path.join(tempDir, 'snapshot.index');
    const patchIndex = path.join(tempDir, 'patch.index');
    const patchFile = path.join(tempDir, 'basis.patch');

    const observedHead = gitBasisCall(eventKind, worktreeAbs as string, ['rev-parse', 'HEAD']).trim();
    if (observedHead !== head) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} lane worktree HEAD ${observedHead} does not equal the recorded CV head ${head} — no-write`,
        eventKind,
      );
    }

    gitBasisCall(eventKind, worktreeAbs as string, ['read-tree', head], snapshotIndex);
    gitBasisCall(eventKind, worktreeAbs as string, ['add', '-A'], snapshotIndex);
    const tree = gitBasisCall(eventKind, worktreeAbs as string, ['write-tree'], snapshotIndex).trim();
    if (!/^[0-9a-f]{40,64}$/.test(tree)) {
      materializeFail(
        'invalid-derived-fact',
        `semantic event ${eventKind} derived a non-tree object for the controlled CV snapshot — no-write`,
        eventKind,
      );
    }
    const digest = createHash('sha256')
      .update(Buffer.from(canonicalStringify({ head, tree }), 'utf8'))
      .digest('hex');

    // Content interlock: the recorded diff product must reproduce THIS tree.
    fs.writeFileSync(patchFile, patchBytes);
    gitBasisCall(eventKind, worktreeAbs as string, ['read-tree', head], patchIndex);
    // `--allow-empty` only admits a product with NO hunks at all (a legally
    // unchanged controlled snapshot); it never loosens the tree comparison
    // below, so an empty product recorded against a CHANGED worktree still
    // fails closed (patch tree = head tree != derived tree).
    gitBasisCall(eventKind, worktreeAbs as string, ['apply', '--cached', '--allow-empty', patchFile], patchIndex, 'binding-mismatch');
    const patchTree = gitBasisCall(eventKind, worktreeAbs as string, ['write-tree'], patchIndex).trim();
    if (patchTree !== tree) {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} gitBasis.diffRef product ${JSON.stringify(diffRef)} does not reproduce the derived controlled CV snapshot tree — the verification basis is not bound by content, no-write`,
        eventKind,
      );
    }
    return digest;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * The ONE mechanical Execute CV Result family handler.
 */
export const cvResultHandler: MesSemanticEventHandler = (event, context): MesSemanticEventMaterialization => {
  const eventKind = event.event_kind;
  const resultRaw = event.payload.result;
  const laneActionToken = payloadString(event, 'lane_action_token', eventKind);

  // Fail-fast closed-field rejections BEFORE full validation.
  const raw = isRecord(resultRaw) ? resultRaw : undefined;
  if (raw === undefined) {
    materializeFail('invalid-field', `semantic event ${eventKind} requires a CV result object — no-write`, eventKind);
  }
  if (raw.execution_mode !== 'NORMAL') {
    materializeFail(
      'invalid-field',
      `semantic event ${eventKind} only materializes NORMAL CV Results (got ${JSON.stringify(raw.execution_mode)}) — MES_MAINTENANCE never writes MES, no-write`,
      eventKind,
    );
  }

  // Re-validate the submitted CV result through the existing seam.
  const validated = validateCvResult(resultRaw);
  if (validated.actionToken !== laneActionToken) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} submitted actionToken does not equal the current lane token — stale token, no-write（§4.3）`,
      eventKind,
    );
  }

  const stageId = validated.stage_id;
  const sliceId = validated.slice_id;
  const verdict = validated.verdict as CvVerdict;

  const cycle = context.replayCycle ?? resolveCurrentOpenCycle(eventKind, context.current, CV_TEXTS);
  const generation = resolveCurrentAcceptedGeneration(eventKind, context.current, stageId, cycle, CV_TEXTS);
  const acceptedBinding = generation.plan_binding;
  if (acceptedBinding === undefined || acceptedBinding.binding_stage !== 'accepted') {
    materializeFail('binding-mismatch', `semantic event ${eventKind} accepted generation ${JSON.stringify(generation.fact_id)} carries no accepted binding — no-write`, eventKind);
  }
  if (acceptedBinding.accepted_plan_ref !== validated.planRef) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} submitted planRef ${JSON.stringify(validated.planRef)} does not equal the current accepted Plan ${JSON.stringify(acceptedBinding.accepted_plan_ref)} — stale generation, no-write`,
      eventKind,
    );
  }
  // CV results are Slice-level verifications; a task-scoped CV claim fails closed.
  if (validated.verification_type !== 'initial' && validated.verification_type !== 'recheck') {
    materializeFail('invalid-field', `semantic event ${eventKind} CV result requires a closed verification_type — no-write`, eventKind);
  }

  // Authority: the accepted generation Git basis is the Plan TEXT provenance
  // basis only.  The live CV verifies the current Slice Work execution basis,
  // which may legally differ from the Plan text basis (PRD FR-006/FR-014,
  // Contracts §5.3, E2E-19).  Resolve the current Work first, then bind BOTH
  // caller surfaces to that durable execution identity instead of forcing A==B.
  const workTip = resolveCurrentWorkTip(
    eventKind,
    context.current,
    stageId,
    sliceId,
    acceptedBinding as unknown as MesPlanBinding & { accepted_plan_ref: string; plan_digest: string },
    CV_TEXTS,
  );
  const workId = workTip.work_id as string;

  // The lane token is caller-held/opaque, but lane.start embeds it in the
  // deterministic Work identity.  Comparing the two caller copies is not
  // enough: a stale token submitted consistently in both fields must still
  // fail against the CURRENT Work attempt.
  const expectedWorkTag = sourceIdentityDigest([
    stageId,
    sliceId,
    cycle,
    acceptedBinding.verification_result_ref,
    laneActionToken,
  ]);
  const expectedWorkId = `mes:work:${stageId}:${sliceId}:${expectedWorkTag}`;
  if (workId !== expectedWorkId) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} lane action token does not resolve to the current Work attempt (stale token / non-current lane, no-write; §5.3)`,
      eventKind,
    );
  }

  // Live CV basis relation owner: CV/event -> current Work.  The CV envelope
  // owns live HEAD + candidate/diff evidence; the semantic-event binding owns
  // the full mechanical execution tuple.  HEAD must agree with current Work,
  // and the event tuple must agree on head+branch+worktree.  Neither is
  // rewritten to the accepted Plan text basis.
  const workBasis = workTip.git_basis;
  const eventBasis = event.binding.git_basis;
  if (workBasis === undefined || eventBasis === undefined || typeof eventBasis !== 'object' || eventBasis === null) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} requires a live execution Git basis on the CV result, event binding and current Work — no-write (§5.3)`,
      eventKind,
    );
  }
  const eventBasisRec = eventBasis as unknown as Record<string, unknown>;
  if (
    validated.gitBasis.head !== workBasis.head ||
    eventBasisRec.head !== workBasis.head ||
    eventBasisRec.branch !== workBasis.branch ||
    eventBasisRec.worktree !== workBasis.worktree
  ) {
    materializeFail(
      'binding-mismatch',
      `semantic event ${eventKind} live CV Git basis mismatch: CV result head and event binding.git_basis must match the current Work execution basis (Plan text basis is separate; no-write; §5.3)`,
      eventKind,
    );
  }

  // Deterministic, replay-stable durable identities from the semantic source:
  // the closed semantic tuple (pre-patch identity input) plus — for NEW facts —
  // the mechanically derived basis version, so the SAME HEAD with a different
  // controlled diff can never collide with an older fact.
  const semanticIdentityParts: readonly string[] = [
    stageId,
    sliceId,
    cycle,
    acceptedBinding.verification_result_ref,
    validated.actionToken,
    verdict,
    validated.verification_type,
  ];

  /** Replay (byte-stable) / typed conflict of ONE already-durable CV acceptance. */
  const replayOrConflict = (existingResult: MesFactEnvelope, identity: string): MesSemanticEventMaterialization => {
    const durableFactId = existingResult.fact_id;
    if (existingResult.result_payload_digest !== cvPayloadDigest(validated)) {
      materializeFail(
        'conflict',
        `semantic event ${eventKind} durable result ${JSON.stringify(durableFactId)} already exists with a different payload digest — same CV identity, different payload, no-write`,
        eventKind,
      );
    }
    const findingId = `mes:fact:finding:${stageId}:${sliceId}:${identity}`;
    const existingFindings = context.current.filter(
      (fact) => fact.fact_kind === 'finding' && fact.fact_id === findingId,
    );
    // Replay: re-materialize the identical facts (transaction dedups).
    const facts: MesFactEnvelope[] = [existingResult, ...existingFindings];
    if (existingFindings.length === 0 && verdict !== 'PASS') {
      materializeFail(
        'binding-mismatch',
        `semantic event ${eventKind} durable result ${JSON.stringify(durableFactId)} exists but its required Finding is missing — inconsistent prior acceptance, no-write`,
        eventKind,
      );
    }
    return { facts };
  };

  // Resolution order is FIXED (PO-S21-D-02 / PO-S21-D-04, rev11e): derive THIS
  // basis FIRST, then look for a digest-bearing identity.
  //
  // A durable CV fact written by the pre-patch owner carries no basis field and
  // its identity is the bare semantic tuple; it holds NO reviewable basis
  // evidence (the durable `git_basis` closure is only head/branch/worktree, and
  // `gitBasis.diffRef` lives on the event side), so re-deriving today's tree can
  // never prove "the same historical basis". The historical tuple and a
  // basis-bound write are therefore DIFFERENT identities: the first basis-bound
  // write on that tuple appends EXACTLY ONE fact (the historical one stays
  // readable, byte-identical, never back-filled), and every later replay of the
  // same basis hits its digest-bearing identity and is idempotent. There is no
  // second write branch, so the append cannot repeat.
  // NEW facts carry the Runtime-derived basis version of the controlled change
  // snapshot; it enters the replay identity (never caller-supplied).
  const basisDiffDigest = deriveBasisDiffDigest(
    eventKind,
    context.root,
    workBasis.worktree,
    workBasis.head,
    validated.gitBasis.diffRef,
  );
  const identity = sourceIdentityDigest([...semanticIdentityParts, basisDiffDigest]);
  const resultFactId = `mes:fact:result:${stageId}:${sliceId}:${identity}`;

  // Same durable identity already materialized → idempotent replay (byte
  // stability) or typed conflict (different payload under the same identity).
  const existingResult = context.current.find(
    (fact) => fact.fact_kind === 'result' && fact.fact_id === resultFactId,
  );
  if (existingResult !== undefined) return replayOrConflict(existingResult, identity);
  const resultRef = `mes:result:${stageId}:${sliceId}:${identity}`;

  const gitBasis = workBasis;
  const planBinding = acceptedBinding as unknown as MesPlanBinding;
  const payloadDigest = cvPayloadDigest(validated);

  const resultFact: MesFactEnvelope = {
    schema_version: 2,
    fact_id: resultFactId,
    fact_kind: 'result',
    created_by: 'brain',
    authority_refs: [...event.binding.authority_refs],
    scope: { stage_id: stageId, slice_id: sliceId },
    work_id: workId,
    result_ref: resultRef,
    plan_binding: planBinding,
    git_basis: gitBasis,
    result_id: `cv-${identity}`,
    result_payload_digest: payloadDigest,
    basis_diff_digest: basisDiffDigest,
  } as MesFactEnvelope;

  const facts: MesFactEnvelope[] = [resultFact];

  // FINDINGS / BLOCKED → required Finding fact(s) bound to this result
  // (Brain arbitration is a SEPARATE later event, never here).
  if (verdict !== 'PASS') {
    if (validated.claimed_route_code === null || typeof validated.claimed_route_code !== 'string') {
      materializeFail(
        'invalid-field',
        `semantic event ${eventKind} CV verdict ${JSON.stringify(verdict)} requires a non-null claimed_route_code (verifier evidence only) — no-write`,
        eventKind,
      );
    }
    const findingFact: MesFactEnvelope = {
      schema_version: 2,
      fact_id: `mes:fact:finding:${stageId}:${sliceId}:${identity}`,
      fact_kind: 'finding',
      created_by: 'brain',
      authority_refs: [...event.binding.authority_refs],
      scope: { stage_id: stageId, slice_id: sliceId },
      work_id: workId,
      plan_binding: planBinding,
      git_basis: gitBasis,
      verifier_verdict: verdict,
      claimed_route_code: validated.claimed_route_code,
      finding_evidence_refs: [resultRef],
    } as MesFactEnvelope;
    facts.push(findingFact);
  }

  return { facts };
};

/**
 * The ONE mechanical catalog entry of the Execute CV Result family.
 */
export const CV_RESULT_ENTRY: MesSemanticEventCatalogEntry = {
  event_kind: CV_RESULT_EVENT_KIND,
  caller_fields: ['result', 'lane_action_token'],
  required_caller_fields: ['result', 'lane_action_token'],
  runtime_derived_fields: [
    'fact_id',
    'result_ref',
    'result_payload_digest',
    'basis_diff_digest',
    'result_id',
    'work_id',
    'plan_binding',
    'finding_fact',
    'finding_refs',
    'delivery_cycle_id',
    'generation',
    'work_tip',
  ],
  durable_outputs: [
    { fact_kind: 'result', mutability: 'immutable' },
    { fact_kind: 'finding', mutability: 'immutable' },
  ],
  reused_oracles: [
    'validateCvResult',
    'resolvePlanAcceptanceGenerationTips',
    'isCycleBearingPlanAcceptanceGeneration',
    'resolveWorkLineageTips',
    'workLineageKeyOf',
  ],
  forbidden_caller_fields: [
    'fact_id',
    'result_ref',
    'result_payload_digest',
    'basis_diff_digest',
    'result_id',
    'work_id',
    'finding_fact',
    'plan_binding',
    'delivery_cycle_id',
    'generation',
    'work_tip',
    'verifier_role',
    'accepted_plan_ref',
    'accepted_plan_digest',
    'graph_digest',
    'thin_plan_ref',
  ],
  failure_codes: ['invalid-field', 'binding-mismatch', 'conflict', 'invalid-derived-fact', 'unreadable'],
  replay_identity: ['stage_id', 'slice_id', 'delivery_cycle_id', 'verification_result_ref', 'action_token', 'verdict', 'verification_type', 'basis_diff_digest'],
  canonicalization: [
    'result_ref / result fact_id / finding fact_id = sha256(canonicalStringify(replay_identity)) prefixes (no timestamps, no snapshot digest, no insertion order)',
    'submitted resultRef is never consumed for the durable identity nor the payload digest — the envelope field is an OPTIONAL claimant omitted on the first legal NORMAL submission (durable result_ref is derived from the replay tuple; the digest definition is unchanged from the pre-patch owner, so old submissions carrying resultRef replay byte-identically against unmodified snapshots; different-semantic-payload conflict rule unchanged)',
    'result_payload_digest = S03-A-T01 canonical digest over the validated CV semantic payload',
    'basis_diff_digest (NEW facts only) = sha256(canonicalStringify({head, tree})) where tree = the controlled snapshot of the lane worktree on an isolated temporary index (GIT_INDEX_FILE: read-tree <head> + add -A + write-tree — untracked/added, modified, deleted and mode-changed paths all covered, .gitignore respected, real index/worktree/ref untouched); it enters the replay identity, and the REQUIRED gitBasis.diffRef product is interlocked by CONTENT (applied to the recorded head tree on a SECOND isolated index it must reproduce the same tree; missing / escaping / non-regular / stale / forged / incomplete ⇒ typed no-write). Caller-supplied values are never adopted',
    'resolution order is fixed: derive THIS basis first, then match the digest-bearing identity (idempotent replay / typed conflict); a durable fact lacking basis_diff_digest holds no reviewable basis evidence (durable git_basis closure = head/branch/worktree; diffRef is event-side), so its bare tuple is NOT the same identity as a basis-bound write — the FIRST basis-bound write on that tuple appends EXACTLY ONE fact (the historical fact keeps its bytes and identity, never back-filled, never re-derived), and later replays of that basis are idempotent on the digest identity (there is no second write branch, so the append cannot repeat); derivation failure (product missing/escaping/unreadable/tree mismatch, worktree unavailable, HEAD mismatch) is a typed no-write and mints no identity',
    'result_id = cv-<identity> (durable replay key, never caller-supplied)',
    'accepted Plan binding verified against the current accepted generation; live CV/result Git basis verified against the current Work execution basis (Plan text basis may differ)',
    'FINDINGS/BLOCKED require a non-null verifier claim; Brain arbitration is a separate later event (never here)',
  ],
};
