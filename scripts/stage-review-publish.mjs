#!/usr/bin/env node
// scripts/stage-review-publish.mjs
//
// # PO: PO-S91-A-01, PO-S91-A-02
//
// The ONE executable entry of the Stage Review PASS publish
// (`tech-spec/contracts.md#2.1.1`, `tech-spec/acceptance.md#/entities/STATIC-29`,
// `.agents/contracts/brain/automation/runtime.md#/entities/review-result-contract`).
//
// It is a TOOL-LAYER wrapper — NOT a business CLI domain or operation: it
// registers nothing in the public domain registry, writes no second report and
// carries no second Git transaction. Its job is the acceptance half Brain owes
// after the Stage Reviewer has written the artifact:
//
//   1. the Reviewer's `review-result-envelope` is validated by the SAME
//      validator the Reviewer sends through (`validateReviewEnvelope`), and its
//      three axes must all be PASS (a masked axis is refused by that validator
//      itself; a genuinely non-PASS verdict is refused here — a non-PASS Review
//      never travels through the PASS report);
//   2. the Review report artifact
//      (`delivery/stages/<stage>/evidence/<cycle>/review-report.json`) — the ONE
//      write point of the Stage Reviewer — is read from the worktree and
//      validated by the SAME validator the publish transaction uses
//      (`validateReviewReport`: unknown keys and a missing carrier array fail
//      closed);
//   3. the artifact is the envelope's B2 / B3 projection item by item
//      (`assertReviewReportMatchesEnvelope`) — the report is the source, the
//      envelope is what it must equal;
//   4. every canonical PO / Seam address of the EXACT accepted Plan blob has
//      exactly one `obligation_ref` in the report (missing / extra / duplicate
//      are each refused by name);
//   5. the reviewed integrated basis is still the current one
//      (`reviewSnapshotRef` resolves to HEAD) — otherwise the review has
//      expired, unless this exact artifact is ALREADY deployed at HEAD with the
//      same canonical bytes (the one legal replay);
//   6. the parsed report is handed to the EXISTING controlled publish
//      (`publishEvidenceUnit`) as `review_report`, so the Review Evidence unit
//      and its artifact land in ONE controlled commit — no second commit, no
//      second serializer;
//   7. the artifact is re-read from the EXACT publish commit: its bytes equal
//      the canonical serialization (`serializeReviewReport`) and its parsed
//      content equals the Reviewer's own object. The command prints the
//      canonical artifact SHA-256 of that read-back for the delivery report.
//
// Usage (ONE command):
//
//   node scripts/stage-review-publish.mjs \
//     (--json '<publish request>' | --request <root-relative-json>) \
//     (--envelope-json '<review envelope>' | --envelope <root-relative-json>) \
//     --canonical-root <canonical-project-root> \
//     [--root <project-root>]        # defaults to the current working directory
//
// The request is the EXISTING closed `evidence publish` request for the review
// family: `family` / `subject` / `basis` (the exact accepted Plan triple) /
// `event` (`execute.stage_review`) / `expected_git_basis`. It must NOT carry
// `review_report`: the artifact's single source is the Reviewer-written file,
// and a request-carried copy would be a second, forgeable source.
//
// Output is ONE line of JSON: `{ok:true,result}` (fd 1) or
// `{ok:false,findings:[{code,step,message}]}` (fd 2). Exit codes: 0 when the
// unit + artifact are published (a converged replay included) and re-read, 1
// for a typed refusal, 2 for a usage error. The wrapper never retries and never
// interprets an owner refusal.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const EXIT_OK = 0;
const EXIT_REFUSED = 1;
const EXIT_USAGE = 2;

const CODE = 'STAGE_REVIEW_PUBLISH';
const CANONICAL_ROOT_ENV = 'PROOFLOOP_EVIDENCE_CANONICAL_ROOT';

// The ONE supported build command (`tech-spec/architecture.md#5`). Literal on
// purpose: this wrapper's refusal exists precisely because the compiled Runtime
// modules are missing, so it cannot read the command from the module it cannot
// load. Keep it in step with `package.json`'s `build` script.
const SUPPORTED_BUILD_COMMAND = 'npx tsc -b --force packages/kernel packages/runtime';

const argv = process.argv.slice(2);

const valueOf = (flag) => {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
};

const emit = (payload, code) => {
  // Synchronous write: a buffered write followed by process.exit truncates.
  fs.writeSync(code === EXIT_OK ? 1 : 2, `${JSON.stringify(payload)}\n`);
  process.exit(code);
};

const refuse = (findingCode, step, message, extra = {}) =>
  emit({ ok: false, findings: [{ code: `${CODE}.${findingCode}`, step, message, ...extra }] }, EXIT_REFUSED);

const failUsage = (message) => emit({ ok: false, findings: [{ code: `${CODE}.USAGE`, step: 'preflight', message }] }, EXIT_USAGE);

// ── flag parsing ───────────────────────────────────────────────────────────
const rootFlag = valueOf('--root');
const canonicalRootFlag = valueOf('--canonical-root');
const jsonFlag = valueOf('--json');
const requestFlag = valueOf('--request') ?? valueOf('--request-json');
const envelopeJsonFlag = valueOf('--envelope-json') ?? valueOf('--review-envelope-json');
const envelopeFlag = valueOf('--envelope') ?? valueOf('--review-envelope') ?? valueOf('--envelope-file');
const prepareFlag = argv.includes('--prepare');
const checkEnvelopeFlag = argv.includes('--check-envelope') || argv.includes('--self-check') || argv.includes('--check') || argv.includes('--validate-envelope') || argv.includes('--review-self-check');
const readonlyMode = prepareFlag || checkEnvelopeFlag;
const hasEnvelopeInput = envelopeJsonFlag !== undefined || envelopeFlag !== undefined;
const selfCheckMode = checkEnvelopeFlag || (prepareFlag && hasEnvelopeInput);

if (jsonFlag !== undefined && requestFlag !== undefined) failUsage('pass exactly ONE of --json / --request');
if (!readonlyMode) {
  if (jsonFlag === undefined && requestFlag === undefined) {
    failUsage("usage: node scripts/stage-review-publish.mjs (--json '<request>' | --request <json>) (--envelope-json '<envelope>' | --envelope <json>) --canonical-root <root> [--root <project-root>]");
  }
  if (envelopeJsonFlag !== undefined && envelopeFlag !== undefined) failUsage('pass exactly ONE of --envelope-json / --envelope');
  if (envelopeJsonFlag === undefined && envelopeFlag === undefined) {
    failUsage("the Stage Reviewer's review_result_envelope is required (--envelope-json '<json>' | --envelope <root-relative-json>)");
  }
}
if (checkEnvelopeFlag) {
  if (envelopeJsonFlag !== undefined && envelopeFlag !== undefined) failUsage('pass exactly ONE of --envelope-json / --envelope');
  if (!hasEnvelopeInput) failUsage("the Reviewer self-check requires the review_result_envelope (--envelope-json '<json>' | --envelope <root-relative-json>)");
}

const root = path.resolve(rootFlag === undefined ? process.cwd() : rootFlag);

/** Read a flag payload: inline JSON text or a file under the project root. */
const readFlagPayload = (inlineValue, fileValue, label) => {
  if (inlineValue !== undefined) return inlineValue;
  const absolute = path.resolve(root, fileValue);
  if (absolute !== root && !absolute.startsWith(`${root}${path.sep}`)) {
    failUsage(`${label} must stay inside the project root: ${JSON.stringify(fileValue)}`);
  }
  try {
    return fs.readFileSync(absolute, 'utf8');
  } catch (error) {
    failUsage(`${label} could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
};

const parseJson = (text, label) => {
  try {
    return JSON.parse(text);
  } catch (error) {
    failUsage(`${label} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
};

const request = parseJson(readonlyMode ? (jsonFlag === undefined && requestFlag === undefined ? '{}' : readFlagPayload(jsonFlag, requestFlag, 'the prepare/check request')) : readFlagPayload(jsonFlag, requestFlag, 'the publish request'), readonlyMode ? 'the prepare/check request' : 'the publish request');
const envelopeInput = readonlyMode && !selfCheckMode ? undefined : parseJson(readFlagPayload(envelopeJsonFlag, envelopeFlag, 'the Review envelope'), 'the Review envelope');

if (typeof request !== 'object' || request === null || Array.isArray(request)) {
  failUsage('the publish request must be the closed evidence publish object');
}
const subject = request.subject;
if (!readonlyMode) {
  if (Object.prototype.hasOwnProperty.call(request, 'review_report')) {
    refuse(
      'REQUEST_INVALID',
      'preflight',
      'the publish request must NOT carry review_report: the artifact has exactly ONE writer (the Stage Reviewer) and exactly ONE source (the controlled review-report.json file) — a request-carried copy would be a second, forgeable source',
    );
  }
  if (request.family !== 'review') {
    refuse('REQUEST_INVALID', 'preflight', `this entry publishes the review family only (received family ${JSON.stringify(request.family)})`);
  }

  if (typeof subject !== 'object' || subject === null || subject.kind !== 'stage') {
    refuse('REQUEST_INVALID', 'preflight', `the publish subject must be the closed stage subject (received ${JSON.stringify(subject)}) — the report artifact is addressed by stage + cycle`);
  }
}

// ── runtime modules (resolved from THIS script's own repository) ───────────
const scriptRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME_MODULES = {
  'evidence/review-report': path.join(scriptRoot, 'packages', 'runtime', 'dist', 'evidence', 'review-report.js'),
  'envelope/review-envelope': path.join(scriptRoot, 'packages', 'runtime', 'dist', 'envelope', 'review-envelope.js'),
  'mes/accepted-plan-reader': path.join(scriptRoot, 'packages', 'runtime', 'dist', 'mes', 'accepted-plan-reader.js'),
  'evidence/flow-evidence-publish': path.join(scriptRoot, 'packages', 'runtime', 'dist', 'evidence', 'flow-evidence-publish.js'),
  'evidence/stage-review-materials': path.join(scriptRoot, 'packages', 'runtime', 'dist', 'evidence', 'stage-review-materials.js'),
};
for (const [label, modulePath] of Object.entries(RUNTIME_MODULES)) {
  if (!fs.existsSync(modulePath)) {
    refuse(
      'RUNTIME_UNAVAILABLE',
      'preflight',
      `the compiled Runtime module ${label} is missing (${modulePath}); build it first (${SUPPORTED_BUILD_COMMAND})`,
    );
  }
}
const importModule = async (label) => import(`file://${RUNTIME_MODULES[label]}`);
const reviewReportModule = await importModule('evidence/review-report');
const reviewEnvelopeModule = await importModule('envelope/review-envelope');
const acceptedPlanReaderModule = await importModule('mes/accepted-plan-reader');
const publishModule = await importModule('evidence/flow-evidence-publish');
const stageReviewMaterialsModule = await importModule('evidence/stage-review-materials');

const { reviewReportPath, validateReviewReport, serializeReviewReport, assertReviewReportMatchesEnvelope, assertReviewReportAcceptable } =
  reviewReportModule;
const { validateReviewEnvelope } = reviewEnvelopeModule;
const { readAcceptedPlanProofEntities } = acceptedPlanReaderModule;
const { publishEvidenceUnit, EvidencePublishError } = publishModule;

// ── read-only Git plumbing (this wrapper never writes Git itself) ──────────
const gitRoot = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    refuse('REQUEST_INVALID', 'preflight', `the project root ${JSON.stringify(root)} is not inside a Git repository: ${error instanceof Error ? error.message : String(error)}`);
  }
})();
const gitText = (args) => execFileSync('git', args, { cwd: gitRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const tryGitBlob = (commit, rootRelativePath) => {
  try {
    return execFileSync('git', ['cat-file', '-p', `${commit}:${rootRelativePath}`], {
      cwd: gitRoot,
      encoding: 'buffer',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return undefined; // absent object: a typed refusal at the call site, never a crash
  }
};
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

// ── --prepare: readonly Stage Review materials derivation (never writes) ──
// ── Reviewer self-check (read-only, same Plan/evidence derivation) ──────
if (selfCheckMode) {
  let checkedEnvelope;
  try {
    checkedEnvelope = reviewEnvelopeModule.validateReviewEnvelope(envelopeInput);
  } catch (error) {
    refuse('ENVELOPE_INVALID', 'envelope', `the review_result_envelope is not closed (${error instanceof Error ? error.message : String(error)})`);
  }
  let planBasisInput;
  if (Array.isArray(request.basis)) {
    const matches = request.basis.filter(
      (entry) =>
        entry !== null && typeof entry === 'object' &&
        entry.path === checkedEnvelope.planRef &&
        typeof entry.ref === 'string' && typeof entry.sha256 === 'string',
    );
    if (matches.length === 1) {
      planBasisInput = { ref: matches[0].ref, path: matches[0].path, sha256: matches[0].sha256 };
    }
  }
  if (planBasisInput === undefined) {
    const candidatePlan = request.plan ?? request.plan_basis ?? request.planBasis ?? request.accepted_plan;
    if (candidatePlan !== null && typeof candidatePlan === 'object' && !Array.isArray(candidatePlan) &&
        candidatePlan.path === checkedEnvelope.planRef &&
        typeof candidatePlan.ref === 'string' && typeof candidatePlan.sha256 === 'string') {
      planBasisInput = { ref: candidatePlan.ref, path: candidatePlan.path, sha256: candidatePlan.sha256 };
    }
  }
  const requestSubject = request.subject !== null && typeof request.subject === 'object' && !Array.isArray(request.subject)
    ? request.subject
    : undefined;
  const deliveryCycleId =
    typeof request.delivery_cycle_id === 'string' ? request.delivery_cycle_id
      : typeof request.deliveryCycleId === 'string' ? request.deliveryCycleId
        : typeof request.cycle === 'string' ? request.cycle
          : typeof request.cycle_id === 'string' ? request.cycle_id
            : requestSubject && typeof requestSubject.delivery_cycle_id === 'string' ? requestSubject.delivery_cycle_id
              : requestSubject && typeof requestSubject.cycle_id === 'string' ? requestSubject.cycle_id
                : undefined;
  let checked;
  try {
    checked = stageReviewMaterialsModule.validateReviewEnvelopeAgainstCurrentState({
      gitRoot,
      deliveryCycleId,
      plan: planBasisInput,
      envelope: checkedEnvelope,
    });
  } catch (error) {
    refuse('OBLIGATION_COVERAGE', 'obligations', `Reviewer self-check failed closed (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!checked.ok) {
    refuse(checked.code ?? 'OBLIGATION_COVERAGE', 'obligations', checked.message ?? 'Reviewer self-check failed', checked.detail ?? {});
  }
  emit(
    {
      ok: true,
      result: {
        mode: 'self-check',
        envelope: checkedEnvelope,
        materials: checked.materials,
        obligation_evidence: checked.materials?.obligations ?? [],
      },
    },
    EXIT_OK,
  );
}

if (prepareFlag) {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) {
    failUsage('the prepare request must be a JSON object');
  }
  try {
    const derived = stageReviewMaterialsModule.prepareStageReviewMaterials(request, { gitRoot });
    emit(
      {
        ok: true,
        result: {
          materials: derived.materials,
          review_materials: derived.materials,
          slice_evidence_refs: derived.slice_evidence_refs,
          expected_obligation_refs: derived.expected_obligation_refs,
          plan: derived.plan,
        },
      },
      EXIT_OK,
    );
  } catch (error) {
    if (error && typeof error.code === 'string' && error.code.length > 0) {
      refuse(error.code, 'materials', error instanceof Error ? error.message : String(error), error.detail ?? {});
    }
    refuse('REVIEW_MATERIALS_REFUSED', 'materials', error instanceof Error ? error.message : String(error));
  }
}

// The canonical project root is an ADDRESSING input of the publish admission
// (never authority): the same env locator the public CLI reads, overridable by
// the flag for an explicit call.
const canonicalRoot = canonicalRootFlag ?? process.env[CANONICAL_ROOT_ENV];
if (typeof canonicalRoot !== 'string' || canonicalRoot.length === 0) {
  refuse(
    'REQUEST_INVALID',
    'preflight',
    `no canonical root locator was supplied (--canonical-root or ${CANONICAL_ROOT_ENV}): the publish admission refuses without it, and this entry never skips that guard`,
  );
}

// ── 1) the Reviewer envelope, through the Reviewer's SAME validator ────────
let envelope;
try {
  envelope = validateReviewEnvelope(envelopeInput);
} catch (error) {
  refuse('ENVELOPE_INVALID', 'envelope', `the review_result_envelope is not closed (${error instanceof Error ? error.message : String(error)})`);
}
const axes = [envelope.outcome_verdict, envelope.composition_verdict, envelope.authority_verdict];
if (envelope.verdict !== 'PASS' || axes.some((axis) => axis !== 'PASS')) {
  refuse(
    'NOT_PASS',
    'envelope',
    `the review envelope is not an all-PASS three-axis verdict (verdict ${JSON.stringify(envelope.verdict)}; axes ${JSON.stringify({
      outcome: envelope.outcome_verdict,
      composition: envelope.composition_verdict,
      authority: envelope.authority_verdict,
    })}) — a non-PASS Review hands its evidence off through ordered finding_evidence_refs, never through the PASS report`,
  );
}
if (envelope.review_scope !== 'stage' || envelope.execution_mode !== 'NORMAL') {
  refuse(
    'NOT_PASS',
    'envelope',
    `this entry publishes the NORMAL stage Review PASS (received review_scope ${JSON.stringify(envelope.review_scope)} / execution_mode ${JSON.stringify(envelope.execution_mode)}) — a maintenance review forms its own evidence closure and never travels through this entry`,
  );
}
if (envelope.stage !== subject.stage_id) {
  refuse(
    'REQUEST_INVALID',
    'envelope',
    `the review envelope's stage ${JSON.stringify(envelope.stage)} is not the publish subject's stage ${JSON.stringify(subject.stage_id)} — the artifact would be accepted for a Stage it never reviewed`,
  );
}

// ── 2) the Reviewer-written artifact, through the publish's SAME validator ──
let reportPath;
try {
  reportPath = reviewReportPath({ stage_id: subject.stage_id, delivery_cycle_id: subject.delivery_cycle_id });
} catch (error) {
  refuse('REQUEST_INVALID', 'report', `the report artifact address is not canonical: ${error instanceof Error ? error.message : String(error)}`);
}
const reportAbsolute = path.join(gitRoot, reportPath);
let reportText;
try {
  reportText = fs.readFileSync(reportAbsolute, 'utf8');
} catch (error) {
  refuse(
    'REPORT_MISSING',
    'report',
    `no Stage Review report at ${JSON.stringify(reportPath)} in the worktree (${error instanceof Error ? error.message : String(error)}) — the Stage Reviewer is the artifact's only writer, and this entry never reconstructs it from the envelope`,
  );
}
let parsedReport;
try {
  parsedReport = JSON.parse(reportText);
} catch (error) {
  refuse('REPORT_INVALID', 'report', `${reportPath} is not parseable JSON (${error instanceof Error ? error.message : String(error)}) — a truncated or hand-edited artifact is never accepted`);
}
let report;
try {
  report = validateReviewReport(parsedReport);
} catch (error) {
  refuse('REPORT_INVALID', 'report', `${reportPath} is not the closed Review report artifact (${error instanceof Error ? error.message : String(error)})`);
}

// ── 3) the report IS the envelope's B2 / B3 projection, item by item ───────
try {
  assertReviewReportMatchesEnvelope(report, envelope);
} catch (error) {
  refuse('REPORT_MISMATCH', 'report', `${reportPath} is not the envelope's B2 / B3 projection (${error instanceof Error ? error.message : String(error)})`);
}

// ── 4) every canonical PO / Seam address of the EXACT accepted Plan blob ───
const planBasisEntries = (request.basis ?? []).filter((entry) => entry !== null && typeof entry === 'object' && entry.path === envelope.planRef);
if (planBasisEntries.length !== 1) {
  refuse(
    'OBLIGATION_COVERAGE',
    'obligations',
    `the publish basis must carry the exact accepted Plan triple exactly once (${JSON.stringify(envelope.planRef)}), found ${planBasisEntries.length} matching basis entr${planBasisEntries.length === 1 ? 'y' : 'ies'} — the obligation coverage is enumerated from that exact blob only`,
  );
}
const planBasis = planBasisEntries[0];
let proofEntities;
try {
  proofEntities = readAcceptedPlanProofEntities({
    gitRoot,
    acceptedPlanRef: envelope.planRef,
    expectedPlanDigest: planBasis.sha256,
    gitBasisHead: planBasis.ref,
  });
} catch (error) {
  refuse(
    'OBLIGATION_COVERAGE',
    'obligations',
    `the accepted Plan proof entities could not be enumerated from ${JSON.stringify(`${planBasis.ref}:${envelope.planRef}`)} (${error instanceof Error ? error.message : String(error)}) — an unreadable Plan blob is never an empty obligation set`,
  );
}
const canonicalAddresses = [
  ...proofEntities.proof_obligations.map((po) => `${envelope.planRef}#${po.anchor}`),
  ...proofEntities.seams.map((seam) => `${envelope.planRef}#${seam.anchor}`),
];
const reportedAddresses = report.enforcement_points.map((entry) => entry.obligation_ref);
const reportedCounts = new Map();
for (const address of reportedAddresses) reportedCounts.set(address, (reportedCounts.get(address) ?? 0) + 1);
const duplicates = [...reportedCounts].filter(([, count]) => count > 1).map(([address]) => address);
const missing = canonicalAddresses.filter((address) => !reportedCounts.has(address));
const extra = reportedAddresses.filter((address) => !canonicalAddresses.includes(address));
if (duplicates.length > 0 || missing.length > 0 || extra.length > 0) {
  refuse(
    'OBLIGATION_COVERAGE',
    'obligations',
    [
      `the report's obligation table is not a one-to-one cover of the accepted Plan's ${canonicalAddresses.length} canonical PO / Seam addresses`,
      missing.length > 0 ? `missing: ${missing.join(', ')}` : '',
      extra.length > 0 ? `not an address of this Plan: ${extra.join(', ')}` : '',
      duplicates.length > 0 ? `repeated: ${duplicates.join(', ')}` : '',
    ]
      .filter((part) => part.length > 0)
      .join('; '),
    { missing, extra, duplicates },
  );
}

// (S130-A-T02) the envelope's per-obligation evidence table must ALSO cover
// the accepted Plan's full canonical PO / Seam set one-to-one (独立于 B2 强制点表).
const evidenceEntries = Array.isArray(envelope.obligation_evidence) ? envelope.obligation_evidence : [];
const evidenceAddresses = evidenceEntries
  .map((entry) => (entry !== null && typeof entry === 'object' ? entry.obligation_ref : undefined))
  .filter((value) => typeof value === 'string');
const evidenceCounts = new Map();
for (const address of evidenceAddresses) evidenceCounts.set(address, (evidenceCounts.get(address) ?? 0) + 1);
const evidenceDuplicates = [...evidenceCounts].filter(([, count]) => count > 1).map(([address]) => address);
const evidenceMissing = canonicalAddresses.filter((address) => !evidenceCounts.has(address));
const evidenceExtra = evidenceAddresses.filter((address) => !canonicalAddresses.includes(address));
if (evidenceAddresses.length !== canonicalAddresses.length || evidenceDuplicates.length > 0 || evidenceMissing.length > 0 || evidenceExtra.length > 0) {
  refuse(
    'OBLIGATION_COVERAGE',
    'obligations',
    [
      `the envelope obligation_evidence table is not a one-to-one cover of the accepted Plan's ${canonicalAddresses.length} canonical PO / Seam addresses`,
      evidenceMissing.length > 0 ? `missing: ${evidenceMissing.join(', ')}` : '',
      evidenceExtra.length > 0 ? `not an address of this Plan: ${evidenceExtra.join(', ')}` : '',
      evidenceDuplicates.length > 0 ? `repeated: ${evidenceDuplicates.join(', ')}` : '',
    ]
      .filter((part) => part.length > 0)
      .join('; '),
    { missing: evidenceMissing, extra: evidenceExtra, duplicates: evidenceDuplicates },
  );
}

// ── 5) the reviewed integrated basis must still be the current one ─────────
const head = gitText(['rev-parse', 'HEAD']).trim();
let snapshotCommit;
try {
  snapshotCommit = gitText(['rev-parse', '--verify', `${envelope.reviewSnapshotRef}^{commit}`]).trim();
} catch {
  refuse(
    'STALE_INTEGRATED_BASIS',
    'basis',
    `the review's reviewSnapshotRef ${JSON.stringify(envelope.reviewSnapshotRef)} does not resolve to a commit — the reviewed integrated basis is unreadable, so the PASS cannot be accepted`,
  );
}
if (snapshotCommit !== head) {
  // The ONE legal divergence: this exact artifact is already deployed at HEAD
  // with the same canonical bytes — then HEAD IS the publish commit of this
  // review, and the request is a replay of an accepted transaction.
  const canonicalBytes = serializeReviewReport(report);
  const deployed = tryGitBlob(head, reportPath);
  if (deployed === undefined || deployed.toString('utf8') !== canonicalBytes) {
    refuse(
      'STALE_INTEGRATED_BASIS',
      'basis',
      `the review bound integrated snapshot ${JSON.stringify(snapshotCommit)} but the current integrated basis is ${JSON.stringify(head)} and no matching artifact of this review is deployed there — the integrated basis moved after the review, so the PASS has expired (re-dispatch the Stage Review on the current snapshot)`,
    );
  }
}

// ── 5b) current accepted evidence attribution + gap/PASS closure ─────────
{
  const deriveSnapshotRef = envelope.execution_mode === 'NORMAL' ? head : envelope.reviewSnapshotRef;
  let checked;
  try {
    checked = stageReviewMaterialsModule.validateReviewEnvelopeAgainstCurrentState({
      gitRoot,
      deliveryCycleId: subject.delivery_cycle_id,
      plan: { ref: planBasis.ref, path: planBasis.path, sha256: planBasis.sha256 },
      envelope: { ...envelope, reviewSnapshotRef: deriveSnapshotRef },
    });
  } catch (error) {
    refuse(
      'OBLIGATION_COVERAGE',
      'obligations',
      `the review obligation_evidence could not be verified against the current accepted Plan and evidence (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (!checked.ok) {
    const code = checked.code === undefined ? 'OBLIGATION_COVERAGE' : checked.code;
    refuse(code, 'obligations', checked.message ?? 'the review obligation_evidence does not match the current accepted evidence', checked.detail ?? {});
  }
}

// ── 6) ONE controlled publish, through the EXISTING transaction ────────────
let published;
try {
  published = publishEvidenceUnit(
    gitRoot,
    { ...request, review_report: report },
    { canonicalRoot },
  );
} catch (error) {
  if (error !== null && typeof error === 'object' && error instanceof EvidencePublishError) {
    refuse('PUBLISH_REFUSED', 'publish', `${error.code}: ${error.message}`, error.report === undefined ? {} : { observed: error.report });
  }
  refuse('PUBLISH_REFUSED', 'publish', error instanceof Error ? (error.stack ?? error.message) : String(error));
}
if (published.no_write === true) {
  refuse('PUBLISH_REFUSED', 'publish', `the publish transaction refused without writing: ${published.no_write_reason ?? 'no reason reported'}`);
}

// ── 7) re-read the artifact of the EXACT commit ────────────────────────────
const commit = published.commit_sha;
const committedBytes = tryGitBlob(commit, reportPath);
if (committedBytes === undefined) {
  refuse(
    'READBACK_FAILED',
    'readback',
    `the publish returned commit ${JSON.stringify(commit)} but ${JSON.stringify(reportPath)} is absent from that exact tree — the artifact and the Review unit must share ONE commit (Brain must hold acceptance)`,
    { commit_sha: commit, artifact_path: reportPath },
  );
}
const canonicalBytes = serializeReviewReport(report);
const committedText = committedBytes.toString('utf8');
if (committedText !== canonicalBytes) {
  refuse(
    'READBACK_FAILED',
    'readback',
    `the committed artifact ${JSON.stringify(`${commit}:${reportPath}`)} is not the canonical serialization of the report (declared read-back coordinate: ${reportPath}) — the published bytes are not the Reviewer's object, so Brain must hold acceptance`,
    { commit_sha: commit, artifact_path: reportPath },
  );
}
let committedReport;
try {
  committedReport = JSON.parse(committedText);
} catch (error) {
  refuse(
    'READBACK_FAILED',
    'readback',
    `the committed artifact ${JSON.stringify(`${commit}:${reportPath}`)} does not parse (${error instanceof Error ? error.message : String(error)}) — Brain must hold acceptance`,
    { commit_sha: commit, artifact_path: reportPath },
  );
}
if (!isDeepStrictEqual(committedReport, report)) {
  refuse(
    'READBACK_FAILED',
    'readback',
    `the committed artifact ${JSON.stringify(`${commit}:${reportPath}`)} does not parse back to the Reviewer's own object (declared read-back coordinate: ${reportPath}) — Brain must hold acceptance`,
    { commit_sha: commit, artifact_path: reportPath },
  );
}
try {
  assertReviewReportAcceptable(gitRoot, commit, { stage_id: subject.stage_id, delivery_cycle_id: subject.delivery_cycle_id }, envelope);
} catch (error) {
  refuse(
    'READBACK_FAILED',
    'readback',
    `the committed review PASS does not pass the acceptance read at ${JSON.stringify(commit)} (${error instanceof Error ? error.message : String(error)}) — Brain must hold acceptance and report the actual commit`,
    { commit_sha: commit, artifact_path: reportPath },
  );
}
if (!published.changed_files.includes(reportPath) || !published.changed_files.includes(published.unit_path)) {
  refuse(
    'READBACK_FAILED',
    'readback',
    `the publish commit ${JSON.stringify(commit)} does not carry BOTH the Review Evidence unit and its artifact (changed: ${published.changed_files.join(', ')}) — a PASS without its B2 / B3 carrier is not accepted`,
    { commit_sha: commit, artifact_path: reportPath },
  );
}

emit(
  {
    ok: true,
    result: {
      unit_path: published.unit_path,
      commit_sha: commit,
      pre_commit_head: published.pre_commit_head,
      changed_files: [...published.changed_files],
      content_sha256: published.content_sha256,
      idempotent: published.idempotent,
      report: {
        path: reportPath,
        sha256: sha256(committedBytes),
        bytes: committedBytes.length,
      },
      review: {
        stage_id: subject.stage_id,
        delivery_cycle_id: subject.delivery_cycle_id,
        plan_ref: envelope.planRef,
        review_snapshot_ref: snapshotCommit,
        integrated_basis_head: head,
        obligation_count: canonicalAddresses.length,
      },
    },
  },
  EXIT_OK,
);
