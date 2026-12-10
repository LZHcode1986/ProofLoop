// scripts/verification-artifact.mjs
//
// The single mechanical owner of the regression verification artifact
// (S109-A-T01).
//
// # PO: PO-S109-A-01, PO-S109-A-02
//
// Authority (owners, not restated here):
//   - `tech-spec/contracts.md#6`（`delivery/verification/<tree_digest>.json` 通道行：
//     产出、`tree_digest` 定义与计算、键闭集、`--verify` 具名拒绝）,
//   - `tech-spec/contracts.md#/entities/project-artifact-placement-contract`,
//   - `tech-spec/acceptance.md#/entities/E2E-100`（① lane 工件、② 集成工件、③ 格式反例）,
//   - `delivery/stages/S109/plan.md#seam-s109-artifact`, `#po-s109-a-01`, `#po-s109-a-02`.
//
// ## Entries
//
//   produce (default)
//     node scripts/verification-artifact.mjs [--root <dir>] [-- <command...>]
//       Snapshot the tree identity, run the command (default `npm run test:inner`)
//       while echoing its real output, re-snapshot, and only when the tree did
//       not change during the run write `delivery/verification/<tree_digest>.json`
//       with the actual run counts. A changed tree, a moved HEAD or a failing
//       command refuses with a named non-zero exit and writes nothing. The
//       outcome is the final `# VERIFICATION-ARTIFACT <json>` line, so the
//       command's own output above it is never rewritten.
//
//   digest (read-only)
//     node scripts/verification-artifact.mjs --digest [--root <dir>] [--rev <commit>]
//       Print the tree identity of the worktree (or of one commit's Git tree).
//
//   verify (read-only)
//     node scripts/verification-artifact.mjs --verify [<artifact>] [--root <dir>]
//         [--rev <commit>] [--artifact-commit <commit>]
//         [--reference-commit <commit>] [--reference-sha256 <sha256>]
//       Read the artifact bytes (from the worktree, from one commit, or from the
//       path derived from the target `tree_digest`), enforce the closed key set,
//       the `commit + path + sha256` trusted reference when given, and the tree
//       identity of the target tree. Every refusal is named and non-zero.
//
// ## Tree identity (`tree_digest`)
//
// Covered paths: `packages/**`, `tests/**`, `.agents/**`, `tech-spec/**`,
// `scripts/**`, `package.json`. File set = tracked files plus untracked
// non-ignored files (`git ls-files --cached --others --exclude-standard`), so a
// new input file is part of the identity before it is staged, while build
// outputs excluded by `.gitignore` (`dist/`, `packages/runtime/test-dist/`, …)
// never are. `delivery/**` is outside the covered roots and additionally
// dropped defensively. A tracked file deleted from the worktree is absent from
// the actual tree and therefore from the identity.
//
// `tree_digest = sha256( "proofloop/verification-tree/v1\n" || entry* )`
// where, over the covered files in byte-sorted repo-relative path order:
//   entry = sha256(file bytes) hex + "  " + path + "\n"
// Paths are POSIX repo-relative, bytes are read as-is, symlinks contribute the
// link target (the blob Git records), and no timestamp or absolute path enters.
//
// ## Artifact key closure
//
//   { schema, tree_digest, git_head, command, exit_code, counts, generated_at }
//   counts = { tests, passed, failed, cancelled, skipped, todo }
//
// `counts` are parsed from the run's own `node:test` spec summary, so the
// recorded numbers are the actual run's numbers and the raw output stays the
// original input a reviewer can re-check. The artifact path is derived from the
// identity it records, so the same tree always maps to the same path.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SCHEMA = 'proofloop/verification-artifact/v1';
const TREE_DIGEST_HEADER = 'proofloop/verification-tree/v1\n';
const ARTIFACT_DIR = 'delivery/verification';
const COVERED_ROOTS = Object.freeze(['packages', 'tests', '.agents', 'tech-spec', 'scripts', 'package.json']);
const EXCLUDED_PREFIXES = Object.freeze(['delivery/']);
const DEFAULT_COMMAND = Object.freeze(['npm', 'run', 'test:inner']);
const ARTIFACT_KEYS = Object.freeze([
  'schema',
  'tree_digest',
  'git_head',
  'command',
  'exit_code',
  'counts',
  'generated_at',
]);
const COUNT_LABELS = Object.freeze({
  tests: 'tests',
  passed: 'pass',
  failed: 'fail',
  cancelled: 'cancelled',
  skipped: 'skipped',
  todo: 'todo',
});
const COUNT_KEYS = Object.freeze(Object.keys(COUNT_LABELS));

const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;

const USAGE = [
  'usage:',
  '  node scripts/verification-artifact.mjs [--root <dir>] [-- <command...>]',
  '  node scripts/verification-artifact.mjs --digest [--root <dir>] [--rev <commit>]',
  '  node scripts/verification-artifact.mjs --verify [<artifact>] [--root <dir>] [--rev <commit>]',
  '      [--artifact-commit <commit>] [--reference-commit <commit>] [--reference-sha256 <sha256>]',
].join('\n');

class CliError extends Error {
  constructor(code, detail, exitCode = EXIT_FAILURE) {
    super(`${code}: ${detail}`);
    this.name = 'CliError';
    this.code = code;
    this.detail = detail;
    this.exitCode = exitCode;
  }
}

const usageError = (detail) => new CliError('USAGE', detail, EXIT_USAGE);

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

const isSha256 = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const isCommit = (value) => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const separatorIndex = argv.indexOf('--');
  const own = separatorIndex === -1 ? argv : argv.slice(0, separatorIndex);
  const command = separatorIndex === -1 ? [] : argv.slice(separatorIndex + 1);

  const options = {
    mode: 'produce',
    root: null,
    rev: null,
    artifact: null,
    artifactCommit: null,
    referenceCommit: null,
    referenceSha256: null,
    command,
    help: false,
  };
  const valueFlags = {
    '--root': 'root',
    '--rev': 'rev',
    '--artifact-commit': 'artifactCommit',
    '--reference-commit': 'referenceCommit',
    '--reference-sha256': 'referenceSha256',
  };
  let digest = false;
  let verify = false;

  for (let index = 0; index < own.length; index += 1) {
    const argument = own[index];
    if (argument === '--digest') {
      digest = true;
      continue;
    }
    if (argument === '--verify') {
      verify = true;
      continue;
    }
    if (argument === '--help' || argument === '-h') {
      options.help = true;
      continue;
    }
    if (Object.hasOwn(valueFlags, argument)) {
      const value = own[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw usageError(`${argument} needs a value`);
      }
      options[valueFlags[argument]] = value;
      index += 1;
      continue;
    }
    if (argument.startsWith('--')) throw usageError(`unknown flag ${argument}`);
    if (options.artifact !== null) throw usageError(`unexpected positional argument ${argument}`);
    options.artifact = argument;
  }

  if (options.help) return options;

  if (digest && verify) throw usageError('--digest and --verify are separate read-only modes');
  if (digest) options.mode = 'digest';
  if (verify) options.mode = 'verify';

  if (separatorIndex !== -1 && command.length === 0) {
    throw usageError('the `--` separator must be followed by the command to run');
  }
  if (options.mode !== 'produce' && command.length > 0) {
    throw usageError('a trailing command is only used by the producing mode');
  }
  if (options.mode === 'produce') {
    if (options.artifact !== null) throw usageError('the producing mode takes no artifact path');
    if (options.rev !== null) throw usageError('--rev is a read-only digest/verify input');
    if (options.artifactCommit !== null) throw usageError('--artifact-commit is a verify-only input');
    if (options.referenceCommit !== null) throw usageError('--reference-commit is a verify-only input');
    if (options.referenceSha256 !== null) throw usageError('--reference-sha256 is a verify-only input');
  }
  if (options.mode === 'digest') {
    if (options.artifact !== null) throw usageError('--digest takes no artifact path');
    if (options.artifactCommit !== null) throw usageError('--artifact-commit is a verify-only input');
    if (options.referenceCommit !== null) throw usageError('--reference-commit is a verify-only input');
    if (options.referenceSha256 !== null) throw usageError('--reference-sha256 is a verify-only input');
  }
  if (options.mode === 'verify' && options.referenceSha256 !== null && !isSha256(options.referenceSha256)) {
    throw usageError('--reference-sha256 must be a lowercase sha256 hex string');
  }

  return options;
}

function resolveRoot(value) {
  const root = path.resolve(value ?? SCRIPT_ROOT);
  let stat;
  try {
    stat = fs.statSync(root);
  } catch {
    throw new CliError('ROOT_MISSING', `the tree root is not readable: ${root}`);
  }
  if (!stat.isDirectory()) throw new CliError('ROOT_INVALID', `the tree root is not a directory: ${root}`);
  return root;
}

// ---------------------------------------------------------------------------
// Git plumbing
// ---------------------------------------------------------------------------

function gitBuffer(root, args, input) {
  const result = spawnSync('git', ['-C', root, ...args], { input, maxBuffer: 1 << 30 });
  if (result.error) {
    throw new CliError('GIT_UNAVAILABLE', `git ${args.join(' ')} could not run in ${root}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = result.stderr === undefined ? '' : result.stderr.toString('utf8').trim();
    throw new CliError('GIT_FAILED', `git ${args.join(' ')} exited ${result.status} in ${root}${stderr === '' ? '' : `: ${stderr}`}`);
  }
  return result.stdout;
}

function resolveCommit(root, rev) {
  const result = spawnSync('git', ['-C', root, 'rev-parse', '--verify', `${rev}^{commit}`], { encoding: 'utf8' });
  if (result.error) {
    throw new CliError('GIT_UNAVAILABLE', `git rev-parse could not run in ${root}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new CliError('GIT_REV_NOT_FOUND', `cannot resolve a commit for ${JSON.stringify(rev)} in ${root}`);
  }
  return result.stdout.trim();
}

function headCommit(root) {
  const result = spawnSync('git', ['-C', root, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' });
  if (result.error) {
    throw new CliError('GIT_UNAVAILABLE', `git rev-parse could not run in ${root}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new CliError('GIT_HEAD_MISSING', `the tree at ${root} has no HEAD commit to bind as the run basis`);
  }
  return result.stdout.trim();
}

// ---------------------------------------------------------------------------
// Tree identity
// ---------------------------------------------------------------------------

function coveredPaths(root, rev) {
  const pathspec = ['--', ...COVERED_ROOTS];
  const raw = rev
    ? gitBuffer(root, ['ls-tree', '-r', '-z', '--name-only', rev, ...pathspec])
    : gitBuffer(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', ...pathspec]);
  const excluded = (relative) => EXCLUDED_PREFIXES.some((prefix) => relative.startsWith(prefix));
  const paths = raw
    .toString('utf8')
    .split('\0')
    .filter((relative) => relative !== '' && !excluded(relative));
  paths.sort((left, right) => Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8')));
  return paths;
}

function readWorktreeEntry(root, relative) {
  const absolute = path.join(root, relative);
  let stat;
  try {
    stat = fs.lstatSync(absolute);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new CliError('TREE_INPUT_UNREADABLE', `cannot stat ${relative} in ${root}: ${error.message}`);
  }
  if (stat.isSymbolicLink()) {
    try {
      return Buffer.from(fs.readlinkSync(absolute), 'utf8');
    } catch (error) {
      throw new CliError('TREE_INPUT_UNREADABLE', `cannot read the symlink ${relative}: ${error.message}`);
    }
  }
  if (!stat.isFile()) {
    throw new CliError('TREE_INPUT_UNSUPPORTED', `${relative} is not a regular file or symlink`);
  }
  try {
    return fs.readFileSync(absolute);
  } catch (error) {
    throw new CliError('TREE_INPUT_UNREADABLE', `cannot read ${relative}: ${error.message}`);
  }
}

function readCommitBlobs(root, commit, paths) {
  const blobs = new Map();
  if (paths.length === 0) return blobs;
  const input = Buffer.from(paths.map((relative) => `${commit}:${relative}\n`).join(''), 'utf8');
  const raw = gitBuffer(root, ['cat-file', '--batch'], input);
  let offset = 0;
  for (const relative of paths) {
    const newline = raw.indexOf(0x0a, offset);
    if (newline === -1) {
      throw new CliError('GIT_BATCH_TRUNCATED', `git cat-file output ended before ${relative}`);
    }
    const header = raw.toString('utf8', offset, newline);
    const [objectId, type, sizeText] = header.split(' ');
    if (type !== 'blob' || objectId === undefined || sizeText === undefined) {
      throw new CliError('TREE_INPUT_UNSUPPORTED', `unexpected Git object for ${relative}: ${header}`);
    }
    const size = Number.parseInt(sizeText, 10);
    const start = newline + 1;
    const end = start + size;
    if (!Number.isInteger(size) || size < 0 || end + 1 > raw.length) {
      throw new CliError('GIT_BATCH_TRUNCATED', `git cat-file body is incomplete at ${relative}`);
    }
    blobs.set(relative, raw.subarray(start, end));
    offset = end + 1;
  }
  return blobs;
}

function feedEntry(hash, relative, bytes) {
  hash.update(sha256Hex(bytes));
  hash.update('  ');
  hash.update(relative, 'utf8');
  hash.update('\n');
}

function computeTreeDigest(root, rev) {
  const paths = coveredPaths(root, rev);
  const hash = createHash('sha256');
  hash.update(TREE_DIGEST_HEADER);
  let fileCount = 0;
  if (rev) {
    const blobs = readCommitBlobs(root, rev, paths);
    for (const relative of paths) {
      const bytes = blobs.get(relative);
      if (bytes === undefined) throw new CliError('TREE_INPUT_UNREADABLE', `git did not return ${relative} from ${rev}`);
      feedEntry(hash, relative, bytes);
      fileCount += 1;
    }
  } else {
    for (const relative of paths) {
      const bytes = readWorktreeEntry(root, relative);
      // A tracked entry deleted from the worktree is not part of the actual tree.
      if (bytes === null) continue;
      feedEntry(hash, relative, bytes);
      fileCount += 1;
    }
  }
  return { tree_digest: hash.digest('hex'), file_count: fileCount };
}

// ---------------------------------------------------------------------------
// The actual run and its counts
// ---------------------------------------------------------------------------

function runProcess(root, command) {
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = [];
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    child.stdout.on('data', (chunk) => {
      stdout.push(chunk);
      process.stdout.write(chunk);
    });
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    child.on('error', (error) => settle({ spawnError: error }));
    child.on('close', (code, signal) =>
      settle({ exitCode: code, signal, rawOutput: Buffer.concat(stdout).toString('utf8') }),
    );
  });
}

function parseCounts(rawOutput) {
  const counts = {};
  const missing = [];
  for (const key of COUNT_KEYS) {
    const pattern = new RegExp(`^ℹ ${COUNT_LABELS[key]} (\\d+)$`, 'gm');
    const matches = [...rawOutput.matchAll(pattern)];
    if (matches.length === 0) {
      missing.push(key);
      continue;
    }
    counts[key] = Number.parseInt(matches[matches.length - 1][1], 10);
  }
  if (missing.length > 0) {
    throw new CliError(
      'RUN_COUNTS_MISSING',
      `the run output carries no node:test summary for ${missing.join(', ')}; the actual run counts cannot be read from the raw input`,
    );
  }
  return Object.fromEntries(COUNT_KEYS.map((key) => [key, counts[key]]));
}

function writeAtomically(absolute, bytes) {
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  const temporary = `${absolute}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, bytes);
  fs.renameSync(temporary, absolute);
}

async function produce(root, command) {
  const before = computeTreeDigest(root, null);
  const headBefore = headCommit(root);
  const run = await runProcess(root, command);
  if (run.spawnError) {
    throw new CliError('RUN_UNAVAILABLE', `the command could not start: ${run.spawnError.message}`);
  }
  const after = computeTreeDigest(root, null);
  if (after.tree_digest !== before.tree_digest) {
    throw new CliError(
      'TREE_CHANGED_DURING_RUN',
      `the run tree changed while the command ran (before ${before.tree_digest}, after ${after.tree_digest}); the old run cannot claim the new tree, so no artifact was written`,
    );
  }
  const headAfter = headCommit(root);
  if (headAfter !== headBefore) {
    throw new CliError(
      'GIT_HEAD_CHANGED_DURING_RUN',
      `HEAD moved from ${headBefore} to ${headAfter} while the command ran; no artifact was written`,
    );
  }
  if (run.exitCode !== 0) {
    const termination = run.signal === null ? '' : ` (signal ${run.signal})`;
    throw new CliError(
      'RUN_FAILED',
      `the command exited ${run.exitCode}${termination}; a failed run is not recorded as a verification artifact`,
    );
  }
  const counts = parseCounts(run.rawOutput);
  const artifact = {
    schema: SCHEMA,
    tree_digest: before.tree_digest,
    git_head: headBefore,
    command: [...command],
    exit_code: 0,
    counts,
    generated_at: new Date().toISOString(),
  };
  const relative = `${ARTIFACT_DIR}/${artifact.tree_digest}.json`;
  const bytes = Buffer.from(`${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
  writeAtomically(path.join(root, relative), bytes);
  return {
    artifact: relative,
    artifact_sha256: sha256Hex(bytes),
    tree_digest: artifact.tree_digest,
    file_count: before.file_count,
    git_head: artifact.git_head,
    command: artifact.command,
    exit_code: artifact.exit_code,
    counts: artifact.counts,
    generated_at: artifact.generated_at,
  };
}

// ---------------------------------------------------------------------------
// Read-only verification
// ---------------------------------------------------------------------------

function toRootRelative(root, value) {
  const absolute = path.resolve(root, value);
  const relative = path.relative(root, absolute);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new CliError('ARTIFACT_PATH_OUTSIDE_ROOT', `${value} resolves outside the tree root ${root}`);
  }
  return relative.split(path.sep).join('/');
}

function readWorktreeArtifact(root, relative) {
  try {
    return fs.readFileSync(path.join(root, relative));
  } catch (error) {
    throw new CliError('ARTIFACT_MISSING', `cannot read ${relative} in ${root}: ${error.message}`);
  }
}

function readCommitArtifact(root, commit, relative) {
  const result = spawnSync('git', ['-C', root, 'cat-file', 'blob', `${commit}:${relative}`], { maxBuffer: 1 << 30 });
  if (result.error) {
    throw new CliError('GIT_UNAVAILABLE', `git cat-file could not run in ${root}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new CliError('ARTIFACT_REFERENCE_MISSING', `${commit}:${relative} does not exist in ${root}`);
  }
  return result.stdout;
}

function parseArtifactJson(bytes, relative) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new CliError('ARTIFACT_INVALID_JSON', `${relative} is not valid JSON: ${error.message}`);
  }
}

function invalidField(field, detail) {
  return new CliError('ARTIFACT_FIELD_INVALID', `${field} ${detail}`);
}

function validateArtifact(value, relative) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new CliError('ARTIFACT_NOT_OBJECT', `${relative} must contain exactly one JSON object`);
  }
  const unknown = Object.keys(value).filter((key) => !ARTIFACT_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new CliError(
      'ARTIFACT_UNKNOWN_KEY',
      `unknown key(s) at artifact: ${unknown.join(', ')}; the closed set is ${ARTIFACT_KEYS.join(', ')}`,
    );
  }
  const missing = ARTIFACT_KEYS.filter((key) => !Object.hasOwn(value, key));
  if (missing.length > 0) {
    throw new CliError('ARTIFACT_MISSING_KEY', `missing required key(s) at artifact: ${missing.join(', ')}`);
  }

  if (value.schema !== SCHEMA) throw invalidField('schema', `must be ${SCHEMA}`);
  if (!isSha256(value.tree_digest)) throw invalidField('tree_digest', 'must be a lowercase sha256 hex string');
  if (!isCommit(value.git_head)) throw invalidField('git_head', 'must be a commit object id');
  if (
    !Array.isArray(value.command) ||
    value.command.length === 0 ||
    value.command.some((part) => typeof part !== 'string' || part === '')
  ) {
    throw invalidField('command', 'must be a non-empty argv array of non-empty strings');
  }
  if (value.exit_code !== 0) throw invalidField('exit_code', 'must be 0: only a successful run is recorded');
  if (typeof value.generated_at !== 'string' || Number.isNaN(Date.parse(value.generated_at))) {
    throw invalidField('generated_at', 'must be an ISO-8601 timestamp');
  }

  const counts = value.counts;
  if (counts === null || typeof counts !== 'object' || Array.isArray(counts)) {
    throw invalidField('counts', 'must be an object');
  }
  const unknownCounts = Object.keys(counts).filter((key) => !COUNT_KEYS.includes(key));
  if (unknownCounts.length > 0) {
    throw new CliError(
      'ARTIFACT_UNKNOWN_KEY',
      `unknown key(s) at counts: ${unknownCounts.map((key) => `counts.${key}`).join(', ')}; the closed set is ${COUNT_KEYS.map((key) => `counts.${key}`).join(', ')}`,
    );
  }
  const missingCounts = COUNT_KEYS.filter((key) => !Object.hasOwn(counts, key));
  if (missingCounts.length > 0) {
    throw new CliError(
      'ARTIFACT_MISSING_KEY',
      `missing required key(s) at counts: ${missingCounts.map((key) => `counts.${key}`).join(', ')}`,
    );
  }
  for (const key of COUNT_KEYS) {
    if (!Number.isInteger(counts[key]) || counts[key] < 0) {
      throw invalidField(`counts.${key}`, 'must be a non-negative integer');
    }
  }

  return {
    schema: value.schema,
    tree_digest: value.tree_digest,
    git_head: value.git_head,
    command: value.command,
    exit_code: value.exit_code,
    counts: Object.fromEntries(COUNT_KEYS.map((key) => [key, counts[key]])),
    generated_at: value.generated_at,
  };
}

function verify(options) {
  const root = options.root;
  const target = computeTreeDigest(root, options.rev);
  const relative = toRootRelative(root, options.artifact ?? `${ARTIFACT_DIR}/${target.tree_digest}.json`);
  const artifactBytes = options.artifactCommit === null
    ? readWorktreeArtifact(root, relative)
    : readCommitArtifact(root, resolveCommit(root, options.artifactCommit), relative);
  const artifactSha = sha256Hex(artifactBytes);

  let referenceCommit = null;
  let referenceSha = null;
  if (options.referenceCommit !== null) {
    referenceCommit = resolveCommit(root, options.referenceCommit);
    const referenceBytes = readCommitArtifact(root, referenceCommit, relative);
    referenceSha = sha256Hex(referenceBytes);
    if (options.referenceSha256 !== null && referenceSha !== options.referenceSha256) {
      throw new CliError(
        'ARTIFACT_REFERENCE_UNRESOLVED',
        `the trusted reference ${referenceCommit}:${relative} has sha256 ${referenceSha}, not the stated ${options.referenceSha256}`,
      );
    }
  } else if (options.referenceSha256 !== null) {
    referenceSha = options.referenceSha256;
  }
  if (referenceSha !== null && artifactSha !== referenceSha) {
    throw new CliError(
      'ARTIFACT_REFERENCE_MISMATCH',
      `${relative} has sha256 ${artifactSha}, but the trusted reference is ${referenceSha}; the artifact bytes changed after the reference was established`,
    );
  }

  const artifact = validateArtifact(parseArtifactJson(artifactBytes, relative), relative);
  if (artifact.tree_digest !== target.tree_digest) {
    const where = options.rev === null ? root : `commit ${options.rev}`;
    throw new CliError(
      'TREE_IDENTITY_MISMATCH',
      `${relative} claims tree_digest ${artifact.tree_digest} but ${where} is ${target.tree_digest}`,
    );
  }

  return {
    artifact: relative,
    artifact_sha256: artifactSha,
    reference_commit: referenceCommit,
    reference_sha256: referenceSha,
    tree_digest: target.tree_digest,
    file_count: target.file_count,
    git_head: artifact.git_head,
    command: artifact.command,
    exit_code: artifact.exit_code,
    counts: artifact.counts,
    generated_at: artifact.generated_at,
  };
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const root = resolveRoot(options.root);

  if (options.mode === 'digest') {
    const commit = options.rev === null ? headCommit(root) : resolveCommit(root, options.rev);
    const identity = computeTreeDigest(root, options.rev);
    process.stdout.write(
      `${JSON.stringify({ tree_digest: identity.tree_digest, file_count: identity.file_count, git_head: commit }, null, 2)}\n`,
    );
    return;
  }

  if (options.mode === 'verify') {
    const result = verify({ ...options, root });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  const command = options.command.length > 0 ? options.command : [...DEFAULT_COMMAND];
  const result = await produce(root, command);
  // A stable machine line after the untouched run output.
  process.stdout.write(`# VERIFICATION-ARTIFACT ${JSON.stringify(result)}\n`);
}

main().catch((error) => {
  if (error instanceof CliError) {
    fs.writeSync(2, `[verification-artifact] ${error.code}: ${error.detail}\n`);
    process.exit(error.exitCode);
  }
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  fs.writeSync(2, `[verification-artifact] UNEXPECTED: ${detail}\n`);
  process.exit(EXIT_FAILURE);
});
