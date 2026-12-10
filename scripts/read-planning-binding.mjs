// scripts/read-planning-binding.mjs
//
// The single read-only entry that returns the EXACT `commit + path + sha256`
// carrier set of the current accepted Planning generation's COMPLETE
// predecessor chain for one explicitly named (Git snapshot, Stage, cycle).
//
// # PO: PO-S111-A-07, PO-S111-A-08
//
// Authority (owners, not restated here):
//   - `tech-spec/acceptance.md#/entities/E2E-111`,
//   - `tech-spec/contracts.md#/entities/project-artifact-placement-contract`,
//   - `delivery/stages/S111/plan.md#po-s111-a-07`, `#po-s111-a-08`, `#po-s111-a-09`.
//
// ## Entries
//
//   node scripts/read-planning-binding.mjs \
//     --root <dir> --commit <sha> --stage <id> --cycle <id> \
//     [--carrier <commit>:<path>:<sha256>]... [--authority <ref>]...
//
//   The script enumerates the planning units of `delivery/stages/<stage>/
//   evidence/<cycle>/planning` AT the named commit through `git ls-tree`, reads
//   every blob with `git cat-file` and hashes the RAW BYTES with SHA-256. Each
//   unit is then handed to the EXISTING exact reader
//   (`evidence-binding.ts#resolveEvidenceBindingViews`) and the whole set to the
//   EXISTING succession owner (`mes/binding.ts#resolvePlanAcceptanceGenerationTips`);
//   no tip / chain / support algorithm is re-implemented here. A historical
//   carrier that an archive read entry addresses OUTSIDE the snapshot layout is
//   supplied with an explicit `--carrier` triple and re-read at exactly that
//   commit/path/sha256 (the caller addresses it with the existing entry; this
//   script never discovers archives on its own).
//
//   Output (stdout, exactly one JSON line, exit 0):
//     { ok, schema, commit, stage_id, delivery_cycle_id,
//       tip: { pa_fact_id, pvr_fact_id },
//       generations: [{ pa_fact_id, pvr_fact_id, carriers: [{commit,path,sha256}] }],
//       binding: { evidence_refs: [...], subject, authority_refs } }
//   `generations` runs tip → root. A single-unit generation carries ONE carrier
//   (the same unit carries the PVR and the PA); a historical two-carrier
//   generation carries TWO (its PVR unit and its PA unit). Unrelated candidate
//   PVRs of the same scope, other scopes and uncommitted files never enter the
//   output set.
//
//   Every failure is a named non-zero exit with NOTHING on stdout and one JSON
//   line on stderr:
//     BAD_INPUT | EXACT_READ_FAILED | NO_ACCEPTED_GENERATION | AMBIGUOUS_TIP |
//     BROKEN_PREDECESSOR | MISSING_CARRIER | MISSING_SUPPORT | BASIS_MISMATCH
//
// ## Read-only
//
// The only Git invocations are `rev-parse`, `cat-file` and `ls-tree`; the only
// Runtime calls are read surfaces. The script never writes a file, a fact, an
// index entry or a ref, and never becomes an execution authorization: its
// output is the caller's read-side exact reference set.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const DIST = path.join(SCRIPT_ROOT, 'packages', 'runtime', 'dist');
const { resolveEvidenceBindingViews } = require(path.join(DIST, 'evidence', 'evidence-binding.js'));
const { parseEvidenceUnitPath } = require(path.join(DIST, 'evidence', 'flow-evidence.js'));
const { resolvePlanAcceptanceGenerationTips } = require(path.join(DIST, 'mes', 'binding.js'));

const SCHEMA = 'proofloop/planning-binding-read/v1';
const DEFAULT_AUTHORITY_REFS = ['tech-spec/contracts.md#2.2.2'];
const COMMIT_RE = /^[a-f0-9]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const HELP = `usage: node scripts/read-planning-binding.mjs --root <dir> --commit <sha> --stage <id> --cycle <id> [--carrier <commit>:<path>:<sha256>]... [--authority <ref>]...`;

/** Named non-zero exit: nothing on stdout, one JSON line on stderr. */
function fail(code, reason) {
  process.stderr.write(`${JSON.stringify({ ok: false, code, reason })}\n`);
  process.exit(1);
}

/** Parse the closed argument set; any unknown/duplicated value is BAD_INPUT. */
function parseArgs(argv) {
  const args = { root: process.cwd(), carrier: [], authority: [] };
  for (let at = 0; at < argv.length; at += 1) {
    const name = argv[at];
    const value = argv[at + 1];
    if (name === '--help' || name === '-h') {
      process.stdout.write(`${HELP}\n`);
      process.exit(0);
    }
    if (value === undefined) fail('BAD_INPUT', `argument ${JSON.stringify(name)} requires a value`);
    if (name === '--root' || name === '--commit' || name === '--stage' || name === '--cycle') {
      args[name.slice(2)] = value;
    } else if (name === '--carrier') {
      args.carrier.push(value);
    } else if (name === '--authority') {
      args.authority.push(value);
    } else {
      fail('BAD_INPUT', `unknown argument ${JSON.stringify(name)}`);
    }
    at += 1;
  }
  for (const required of ['commit', 'stage', 'cycle']) {
    if (typeof args[required] !== 'string' || args[required].length === 0) {
      fail('BAD_INPUT', `--${required} is required: the snapshot, Stage and cycle are explicit inputs`);
    }
  }
  if (!COMMIT_RE.test(args.commit)) fail('BAD_INPUT', `--commit must be a full 40-hex commit, got ${JSON.stringify(args.commit)}`);
  if (args.authority.length === 0) args.authority.push(...DEFAULT_AUTHORITY_REFS);
  return args;
}

function git(root, args, encoding) {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const detail = error && error.stderr ? String(error.stderr).trim() : String(error);
    fail('EXACT_READ_FAILED', `git ${args.join(' ')} failed: ${detail}`);
  }
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/** One evidence unit JSON from already-read bytes; malformed bytes are named. */
function unitJsonOf(loaded) {
  try {
    return JSON.parse(loaded.bytes.toString('utf8'));
  } catch (error) {
    fail('EXACT_READ_FAILED', `carrier ${JSON.stringify(loaded.ref.path)}@${loaded.ref.commit} is not a JSON evidence unit: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** One exact ref: the blob is re-read at the named commit and hashed as-is. */
function loadRef(root, commit, unitPath, declaredSha) {
  const bytes = git(root, ['cat-file', 'blob', `${commit}:${unitPath}`]);
  const actual = sha256(bytes);
  if (declaredSha !== undefined && declaredSha !== actual) {
    fail('EXACT_READ_FAILED', `carrier ${JSON.stringify(unitPath)}@${commit} blob sha256 ${actual} does not equal the declared ${declaredSha}`);
  }
  return { ref: { commit, path: unitPath, sha256: actual }, bytes };
}

/** The planning unit paths of this (stage, cycle) AT the named commit. */
function enumerateUnits(root, commit, stage, cycle) {
  const dir = `delivery/stages/${stage}/evidence/${cycle}/planning`;
  const listing = git(root, ['ls-tree', '-r', '-z', '--name-only', commit, '--', dir], 'utf8');
  return listing
    .split('\0')
    .filter((entry) => entry.endsWith('.json'))
    .sort();
}

function parseCarrier(value) {
  const parts = value.split(':');
  if (parts.length !== 3) fail('BAD_INPUT', `--carrier must be <commit>:<path>:<sha256>, got ${JSON.stringify(value)}`);
  const [commit, unitPath, declaredSha] = parts;
  if (!COMMIT_RE.test(commit)) fail('BAD_INPUT', `--carrier commit must be 40-hex, got ${JSON.stringify(commit)}`);
  if (unitPath.length === 0 || unitPath.startsWith('/') || unitPath.includes('..')) {
    fail('BAD_INPUT', `--carrier path must be a repo-relative path, got ${JSON.stringify(unitPath)}`);
  }
  if (!SHA256_RE.test(declaredSha)) fail('BAD_INPUT', `--carrier sha256 must be 64-hex, got ${JSON.stringify(declaredSha)}`);
  return { commit, path: unitPath, sha256: declaredSha };
}

/** Classify a succession-graph error into the named gap PO-S111-A-08 expects. */
function chainGap(error) {
  if (/missing target|does not resolve to a durable fact|non-generation target/i.test(error)) return 'BROKEN_PREDECESSOR';
  return 'AMBIGUOUS_TIP';
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = String(git(args.root, ['rev-parse', '--show-toplevel'], 'utf8')).trim();
  if (root.length === 0) fail('BAD_INPUT', `--root ${JSON.stringify(args.root)} is not inside a Git worktree`);
  git(root, ['cat-file', '-e', `${args.commit}^{commit}`], 'utf8');
  const subject = { stage_id: args.stage, delivery_cycle_id: args.cycle };
  const authorityRefs = [...args.authority];

  // ONE exact read input: the in-snapshot layout plus caller-addressed
  // historical carriers (archive entry output). Dedupe by commit@path@sha256.
  const entries = new Map();
  for (const unitPath of enumerateUnits(root, args.commit, args.stage, args.cycle)) {
    const loaded = loadRef(root, args.commit, unitPath, undefined);
    entries.set(`${loaded.ref.commit}@${unitPath}@${loaded.ref.sha256}`, { ...loaded, unitJson: unitJsonOf(loaded) });
  }
  for (const value of args.carrier) {
    const declared = parseCarrier(value);
    const loaded = loadRef(root, declared.commit, declared.path, declared.sha256);
    entries.set(`${loaded.ref.commit}@${declared.path}@${loaded.ref.sha256}`, { ...loaded, unitJson: unitJsonOf(loaded) });
  }
  const units = [...entries.values()];

  // Petite exact read per unit: the EXISTING owner decides which facts that
  // unit legally carries (a historical PA's embedded PVR is not independent).
  const unitReads = units.map((unit) => {
    let parsed;
    try {
      parsed = parseEvidenceUnitPath(unit.ref.path);
    } catch (error) {
      fail('EXACT_READ_FAILED', `carrier ${JSON.stringify(unit.ref.path)} is not a controlled evidence unit path: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (parsed.family !== 'planning' || parsed.subject.kind !== 'stage' || parsed.subject.stage_id !== args.stage || parsed.subject.delivery_cycle_id !== args.cycle) {
      fail('EXACT_READ_FAILED', `carrier ${JSON.stringify(unit.ref.path)} is not a planning unit of this (Stage, cycle)`);
    }
    let views;
    try {
      views = resolveEvidenceBindingViews(root, { evidence_refs: [unit.ref], subject }, authorityRefs);
    } catch (error) {
      fail('EXACT_READ_FAILED', `carrier ${JSON.stringify(unit.ref.path)}@${unit.ref.commit}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { ...unit, views };
  });

  // The WHOLE named set through the same owner: this is the authoritative view
  // set (cross-unit closure, PA-local PVR filtering, identity folding).
  let mergedViews;
  try {
    mergedViews = resolveEvidenceBindingViews(root, { evidence_refs: units.map((unit) => unit.ref), subject }, authorityRefs);
  } catch (error) {
    fail('EXACT_READ_FAILED', `the named carrier set does not close in the existing exact reader: ${error instanceof Error ? error.message : String(error)}`);
  }
  const factsById = new Map(mergedViews.map((fact) => [fact.fact_id, fact]));
  const paFacts = mergedViews.filter(
    (fact) =>
      fact.fact_kind === 'plan_acceptance' &&
      fact.scope?.stage_id === args.stage &&
      fact.plan_binding?.binding_stage === 'accepted' &&
      fact.plan_binding.delivery_cycle_id === args.cycle,
  );
  if (paFacts.length === 0) {
    fail('NO_ACCEPTED_GENERATION', `snapshot ${args.commit} carries no accepted Planning generation for stage ${JSON.stringify(args.stage)} cycle ${JSON.stringify(args.cycle)}`);
  }

  const resolved = resolvePlanAcceptanceGenerationTips(mergedViews);
  if (!resolved.ok) fail(chainGap(resolved.error), `the existing succession owner rejects the chain: ${resolved.error}`);
  const tips = resolved.tips.filter(
    (fact) =>
      fact.scope?.stage_id === args.stage &&
      fact.plan_binding?.binding_stage === 'accepted' &&
      fact.plan_binding.delivery_cycle_id === args.cycle,
  );
  if (tips.length === 0) {
    fail('NO_ACCEPTED_GENERATION', `the succession owner resolved no current accepted tip for stage ${JSON.stringify(args.stage)} cycle ${JSON.stringify(args.cycle)}`);
  }
  if (tips.length > 1) {
    fail('AMBIGUOUS_TIP', `${tips.length} current accepted tips exist for stage ${JSON.stringify(args.stage)} cycle ${JSON.stringify(args.cycle)} — a caller never elects one`);
  }

  // Tip → root over the durable succession field. A predecessor that the named
  // set does not contain is a named gap, never a partial chain.
  const chain = [];
  const seen = new Set();
  let cursor = tips[0];
  while (cursor !== undefined) {
    if (seen.has(cursor.fact_id)) fail('BROKEN_PREDECESSOR', `succession cycle detected at ${JSON.stringify(cursor.fact_id)}`);
    seen.add(cursor.fact_id);
    chain.push(cursor);
    const predecessor = cursor.supersedes_plan_acceptance_ref;
    if (predecessor === undefined || predecessor === null) break;
    if (typeof predecessor !== 'string' || !factsById.has(predecessor)) {
      fail('BROKEN_PREDECESSOR', `plan_acceptance ${JSON.stringify(cursor.fact_id)} supersedes ${JSON.stringify(predecessor)} which the named snapshot set does not carry`);
    }
    const next = factsById.get(predecessor);
    if (next.fact_kind !== 'plan_acceptance') {
      fail('BROKEN_PREDECESSOR', `plan_acceptance ${JSON.stringify(cursor.fact_id)} supersedes ${JSON.stringify(predecessor)} which is not a plan_acceptance`);
    }
    cursor = next;
  }

  const generations = [];
  const bindingRefs = new Map();
  for (const pa of chain) {
    const paUnits = unitReads.filter((unit) => unit.views.some((view) => view.fact_id === pa.fact_id));
    if (paUnits.length === 0) fail('MISSING_CARRIER', `plan_acceptance ${JSON.stringify(pa.fact_id)} is not carried by any named exact unit`);
    const supportTargets = new Set();
    for (const unit of paUnits) {
      for (const relation of unit.unitJson.relations ?? []) {
        if (relation.kind === 'plan-acceptance-support' && relation.source_ref === pa.fact_id) supportTargets.add(relation.target_ref);
      }
    }
    if (supportTargets.size !== 1) {
      fail('MISSING_SUPPORT', `plan_acceptance ${JSON.stringify(pa.fact_id)} must declare exactly ONE plan-acceptance-support target (found ${supportTargets.size})`);
    }
    const pvrRef = [...supportTargets][0];
    const pvr = factsById.get(pvrRef);
    if (pvr === undefined || pvr.fact_kind !== 'planning_verification_result') {
      fail('MISSING_SUPPORT', `plan_acceptance ${JSON.stringify(pa.fact_id)} support target ${JSON.stringify(pvrRef)} is not an independent planning_verification_result carrier in the named set`);
    }
    if ((pa.git_basis?.head ?? undefined) !== (pvr.git_basis?.head ?? undefined)) {
      fail(
        'BASIS_MISMATCH',
        `plan_acceptance ${JSON.stringify(pa.fact_id)} git_basis.head ${JSON.stringify(pa.git_basis?.head ?? null)} does not equal its PVR ${JSON.stringify(pvr.fact_id)} git_basis.head ${JSON.stringify(pvr.git_basis?.head ?? null)}`,
      );
    }
    const carriers = unitReads
      .filter((unit) => unit.views.some((view) => view.fact_id === pa.fact_id || view.fact_id === pvr.fact_id))
      .map((unit) => unit.ref)
      .sort((left, right) => (left.path < right.path ? -1 : 1));
    if (carriers.length === 0) fail('MISSING_CARRIER', `generation ${JSON.stringify(pa.fact_id)} has no exact carrier in the named set`);
    for (const ref of carriers) bindingRefs.set(`${ref.commit}@${ref.path}@${ref.sha256}`, ref);
    generations.push({ pa_fact_id: pa.fact_id, pvr_fact_id: pvr.fact_id, carriers });
  }

  // The delivered binding must resolve to the VERY SAME unique tip through the
  // EXISTING owner: a set that only carries the tip (or drops an unrelated
  // required carrier) fails here rather than leaving the caller a partial set.
  const finalRefs = [...bindingRefs.values()].sort((left, right) => (left.path < right.path ? -1 : 1));
  let finalViews;
  try {
    finalViews = resolveEvidenceBindingViews(root, { evidence_refs: finalRefs, subject }, authorityRefs);
  } catch (error) {
    fail('EXACT_READ_FAILED', `the delivered binding does not close in the existing exact reader: ${error instanceof Error ? error.message : String(error)}`);
  }
  const finalResolved = resolvePlanAcceptanceGenerationTips(finalViews);
  if (!finalResolved.ok) fail(chainGap(finalResolved.error), `the delivered binding does not close: ${finalResolved.error}`);
  const finalTips = finalResolved.tips.filter(
    (fact) =>
      fact.scope?.stage_id === args.stage &&
      fact.plan_binding?.binding_stage === 'accepted' &&
      fact.plan_binding.delivery_cycle_id === args.cycle,
  );
  if (finalTips.length !== 1 || finalTips[0].fact_id !== tips[0].fact_id) {
    fail(
      'BASIS_MISMATCH',
      `the delivered binding (${finalRefs.length} carriers) resolves ${finalTips.length} tip(s) for stage ${JSON.stringify(args.stage)} cycle ${JSON.stringify(args.cycle)}, not the snapshot's unique tip ${JSON.stringify(tips[0].fact_id)}`,
    );
  }

  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      schema: SCHEMA,
      commit: args.commit,
      stage_id: args.stage,
      delivery_cycle_id: args.cycle,
      tip: { pa_fact_id: generations[0].pa_fact_id, pvr_fact_id: generations[0].pvr_fact_id },
      generations,
      binding: { evidence_refs: finalRefs, subject, authority_refs: authorityRefs },
    })}\n`,
  );
}

main();
