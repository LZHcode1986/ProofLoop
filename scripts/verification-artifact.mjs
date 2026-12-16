// scripts/verification-artifact.mjs
//
// The single mechanical owner of the regression verification artifact
// (S109-A-T01).
//
// # PO: PO-S109-A-01, PO-S109-A-02, PO-S120-A-01 … PO-S120-A-04
//
// Authority (owners, not restated here):
//   - `tech-spec/contracts.md#6`（`delivery/verification/<tree_digest>.json` 通道行：
//     产出、`tree_digest` 定义与计算、键闭集、`--verify` 具名拒绝）,
//   - `tech-spec/contracts.md#/entities/project-artifact-placement-contract`,
//   - `tech-spec/contracts.md#/entities/verification-artifact-contract`（v2 树身份、
//     仓库命令声明、命令与计数、格式闭集）,
//   - `tech-spec/acceptance.md#/entities/E2E-100`（① lane 工件、② 集成工件、③ 格式反例、
//     ④ 篡改数字、⑤ 仓库命令与计数）,
//   - `delivery/stages/S109/plan.md#seam-s109-artifact`,
//   - `delivery/stages/S120/plan.md#seam-s120-identity`, `#seam-s120-declaration`,
//     `#seam-s120-run`.
//
// ## Entries
//
//   produce (default)
//     node scripts/verification-artifact.mjs [--root <dir>]
//       Read the repository command declaration (`verification-commands.json` at
//       the validated tree's root), snapshot the tree identity, then run every
//       declared command separately while echoing its real output. Re-snapshot
//       after each item and only when the tree and HEAD did not move write
//       `delivery/verification/<tree_digest>.json` with one `commands[]` entry
//       per declaration item: its actual argv, count profile, exit code and the
//       counts parsed from that item's own output. There is no caller-supplied
//       command and no default: a missing or invalid declaration, a failing
//       command, an unreadable or ambiguous summary, a changed tree or a moved
//       HEAD refuses with a named non-zero exit and writes nothing. The outcome
//       is the final `# VERIFICATION-ARTIFACT <json>` line, so the commands'
//       own output above it is never rewritten.
//
//   produce full (delivery boundary, once per cycle and tree)
//     node scripts/verification-artifact.mjs --full --delivery-cycle-id <id> [--root <dir>]
//       Run every ordered `full_commands` item of the `proofloop/
//       verification-commands/v2` declaration separately, echoing its real
//       output, and write the complete `proofloop/full-regression/v1` record at
//       `delivery/verification/full/<delivery_cycle_id>/<tree_digest>.json`.
//       A run that completes with failures still records the true non-zero exit
//       codes, counts and per-failure identities and then exits non-zero; it is
//       never rewritten as a passing quick artifact and no exemption is applied
//       here. The same cycle and tree is executed once: an already recorded
//       address is read back instead of re-run and a held lock refuses a
//       concurrent request (`FULL_RUN_BUSY`). An interrupted, environment-
//       failing, unreadable or tree-drifting run names its reason and writes
//       nothing. The tested worktree must be the tree of the recorded HEAD
//       (`WORKTREE_NOT_AT_HEAD` otherwise): the record has to describe the
//       commit it names, or no publish-time recomputation can locate it.
//
//   verify full (read-only)
//     node scripts/verification-artifact.mjs --full --verify --delivery-cycle-id <id>
//         [--root <dir>] [--rev <commit>] [--artifact-commit <commit>]
//         [--reference-commit <commit>] [--reference-sha256 <sha256>]
//       Read the record at the exact address derived from the cycle and the
//       target tree identity, enforce the closed key set, the trusted reference,
//       the coverage, the bound declaration's `full_commands`, the per-command
//       exit codes and the failure identities. It never executes a command.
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
// File set (v2): every tracked file plus every untracked non-ignored file of
// the validated tree (`git ls-files --cached --others --exclude-standard`), so
// a new input file is part of the identity before it is staged while build
// outputs excluded by `.gitignore` (`dist/`, `packages/runtime/test-dist/`, …)
// are not. The repository-root `delivery/` directory and its descendants are
// the only excluded subtree, so the artifacts this owner writes never move the
// identity they record. For a commit snapshot the paths and bytes come from
// that commit's Git tree. A tracked file deleted from the worktree is absent
// from the actual tree and therefore from the identity.
//
// `tree_digest = sha256( "proofloop/verification-tree/v2\n" || entry* )`
// where, over the files in byte-sorted repo-relative path order:
//   entry = sha256(file bytes) hex + "  " + path + "\n"
// Paths are POSIX repo-relative, bytes are read as-is, symlinks contribute the
// link target (the blob Git records), and no timestamp or absolute path enters.
//
// ## Artifact key closure
//
//   { schema, formula_version, coverage, tree_digest, git_head, commands, generated_at }
//   coverage = { file_set, excluded_prefixes, file_count }
//   commands[i] = { command, count_profile, exit_code, counts }
//   counts = { tests, passed, failed, cancelled, skipped, todo }
//
// The full regression record reuses the same tree formula, coverage
// declaration, top-level fields and per-command items, and adds two keys:
//
//   { ..., delivery_cycle_id, failures }
//   failures[i] = { command_index, path, name, kind }
//
// `failures[i]` locates one reported failure by its declaration item, its
// repository-relative test path and its complete case identity (the suite path
// joined with " > "); `kind` is the reported case kind (`test` / `suite`), so a
// suite whose own hook failed stays distinct from its members. Identities that
// would repeat inside one item carry an explicit occurrence suffix (` [#1]`,
// ` [#2]`, …), so two same-named cases stay distinguishable. The recorded
// identities must reconcile with that item's own counts: its `test` records
// equal `failed + cancelled`, while a recorded `suite` failure (a suite whose
// own hook threw) is its own failure and is counted in no member. A recorded
// non-zero exit must be explained by those records together, and a zero exit is
// refused when any of them exists. The producing entry's `failed_count` counts
// every recorded failure identity, the suite one included, so a complete failing
// run is never reported or exited as a pass.
//
// `schema` and `formula_version` must agree (`.../v2` + `v2`). `commands[i].counts`
// are parsed from that item's own `node:test` spec summary, so the recorded
// numbers are the actual run's numbers and the raw output stays the original
// input a reviewer can re-check; one item's output must carry exactly one
// summary. The artifact path is derived from the identity it records, so the
// same tree always maps to the same path.
//
// ## Executed file set and failure identities
//
// Both entries read two machine lines that `scripts/executed-files-reporter.mjs`
// prints into the run output (the channel chains it for every run):
//
//   # EXECUTED-FILES count=<n> / # EXECUTED-FILE <path>
//   # FAILED-TESTS count=<n>   / # FAILED-TEST {"path","name","kind"}
//
// They are derived from the runner's own events, never from a declared
// membership list, so the recorded failure identities are the actual reported
// ones. A full run must emit exactly one of each header per item: two headers
// mean two runs compressed into one item and are refused, not summed.
//
// When the validated tree carries the channel owner (`scripts/test-channels.mjs`,
// the single owner of the channel membership) the union of the full run's
// executed files must equal that owner's full set (`allTestFiles()` mapped
// through `executableFor`): that is STATIC-56's set relation applied at the
// artifact. A tree whose channel owner cannot describe it, or whose run covers
// fewer or other files, is refused by name.
//
// ## Repository command declaration
//
//   verification-commands.json (repository root, Git-tracked, in the covered set)
//   v2: { schema: "proofloop/verification-commands/v2",
//         commands: [ { command, count_profile } ],
//         full_commands: [ { command, count_profile } ] }
//   v1: { schema: "proofloop/verification-commands/v1", commands: [ { command, count_profile } ] }
//
// The declaration is the only source of commands: there is no default command,
// no silent fallback and no caller-supplied command. Both groups are ordered,
// non-empty and carry the closed `node-test-summary` profile. `commands` is the
// daily/quick group that `--verify` of a quick artifact is compared against;
// `full_commands` is the delivery-boundary group and only a v2 declaration
// carries it, so a historical v1 declaration proves its quick commands and
// never a full regression.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SCHEMA = 'proofloop/verification-artifact/v2';
const FORMULA_VERSION = 'v2';
const LEGACY_SCHEMA = 'proofloop/verification-artifact/v1';
const TREE_DIGEST_HEADERS = Object.freeze({
  v1: 'proofloop/verification-tree/v1\n',
  v2: 'proofloop/verification-tree/v2\n',
});
const V1_COVERED_ROOTS = Object.freeze(['packages', 'tests', '.agents', 'tech-spec', 'scripts', 'package.json']);
const ARTIFACT_DIR = 'delivery/verification';
const DECLARATION_PATH = 'verification-commands.json';
const DECLARATION_SCHEMA_V1 = 'proofloop/verification-commands/v1';
const DECLARATION_SCHEMA_V2 = 'proofloop/verification-commands/v2';
const DECLARATION_SCHEMAS = Object.freeze([DECLARATION_SCHEMA_V1, DECLARATION_SCHEMA_V2]);
const DECLARATION_KEYS_V1 = Object.freeze(['schema', 'commands']);
const DECLARATION_KEYS_V2 = Object.freeze(['schema', 'commands', 'full_commands']);
const COVERAGE_FILE_SET = 'git-enumerated';
const EXCLUDED_PREFIXES = Object.freeze(['delivery/']);
const COUNT_PROFILES = Object.freeze(['node-test-summary']);
const DECLARATION_COMMAND_KEYS = Object.freeze(['command', 'count_profile']);
const FULL_SCHEMA = 'proofloop/full-regression/v1';
const FULL_ARTIFACT_DIR = 'delivery/verification/full';
const CHANNEL_OWNER_PATH = 'scripts/test-channels.mjs';
const FAILURE_HEADER = '# FAILED-TESTS count=';
const FAILURE_LINE = '# FAILED-TEST ';
const EXECUTED_HEADER = '# EXECUTED-FILES count=';
const EXECUTED_LINE = '# EXECUTED-FILE ';
const COMMAND_KEYS = Object.freeze(['command', 'count_profile', 'exit_code', 'counts']);
const COVERAGE_KEYS = Object.freeze(['file_set', 'excluded_prefixes', 'file_count']);
const ARTIFACT_KEYS = Object.freeze([
  'schema',
  'formula_version',
  'coverage',
  'tree_digest',
  'git_head',
  'commands',
  'generated_at',
]);
const FULL_ARTIFACT_KEYS = Object.freeze([...ARTIFACT_KEYS, 'delivery_cycle_id', 'failures']);
const FAILURE_KEYS = Object.freeze(['command_index', 'path', 'name', 'kind']);
const FAILURE_KINDS = Object.freeze(['test', 'suite']);
const LEGACY_ARTIFACT_KEYS = Object.freeze([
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
  '  node scripts/verification-artifact.mjs [--root <dir>]',
  '  node scripts/verification-artifact.mjs --digest [--root <dir>] [--rev <commit>]',
  '  node scripts/verification-artifact.mjs --verify [<artifact>] [--root <dir>] [--rev <commit>]',
'      [--artifact-commit <commit>] [--reference-commit <commit>] [--reference-sha256 <sha256>]',
  '  node scripts/verification-artifact.mjs --full --delivery-cycle-id <id> [--root <dir>]',
  '  node scripts/verification-artifact.mjs --full --verify --delivery-cycle-id <id> [--root <dir>]',
  '      [--rev <commit>] [--artifact-commit <commit>]',
  '      [--reference-commit <commit>] [--reference-sha256 <sha256>]',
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
  // Commands are never supplied by the caller: the declaration inside the
  // validated tree is the only source. A `--` separator is a usage error, not
  // an override.
  if (argv.includes('--')) {
    throw usageError(
      `the producing entry takes no command; commands come from ${DECLARATION_PATH} in the validated tree`,
    );
  }
  const own = argv;
  const options = {
    mode: 'produce',
    root: null,
    rev: null,
    artifact: null,
    artifactCommit: null,
    referenceCommit: null,
    referenceSha256: null,
    full: false,
    deliveryCycleId: null,
    help: false,
  };
  const valueFlags = {
    '--root': 'root',
    '--rev': 'rev',
    '--artifact-commit': 'artifactCommit',
    '--reference-commit': 'referenceCommit',
    '--reference-sha256': 'referenceSha256',
    '--delivery-cycle-id': 'deliveryCycleId',
  };
  let digest = false;
  let verify = false;
  let full = false;
  for (let index = 0; index < own.length; index += 1) {
    const argument = own[index];
    if (argument === '--digest') {
      digest = true;
      continue;
    }
    if (argument === '--full') {
      full = true;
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
  if (digest && full) {
    throw usageError('--full applies to the producing and verifying modes, not to --digest');
  }
  options.full = full;
  if (full) {
    options.deliveryCycleId = assertCycleId(options.deliveryCycleId);
    if (options.artifact !== null) {
      throw usageError('the full mode addresses its record by delivery cycle and tree identity, not by artifact path');
    }
  } else if (options.deliveryCycleId !== null) {
    throw usageError('--delivery-cycle-id is a --full input');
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

function coveredPaths(root, rev, formulaVersion) {
  // v1 is the historical six-root file set; v2 is the whole Git-enumerated
  // tree (tracked files plus untracked non-ignored files, or one commit's Git
  // tree) minus the repository-root `delivery/` subtree.
  const pathspec = formulaVersion === 'v1' ? ['--', ...V1_COVERED_ROOTS] : [];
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

function computeTreeDigest(root, rev, formulaVersion = FORMULA_VERSION) {
  const header = TREE_DIGEST_HEADERS[formulaVersion];
  if (header === undefined) {
    throw new CliError('TREE_FORMULA_UNKNOWN', `unknown tree identity formula ${JSON.stringify(formulaVersion)}`);
  }
  const paths = coveredPaths(root, rev, formulaVersion);
  const hash = createHash('sha256');
  hash.update(header);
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
  const repeated = [];
  for (const key of COUNT_KEYS) {
    const pattern = new RegExp(`^ℹ ${COUNT_LABELS[key]} (\\d+)$`, 'gm');
    const matches = [...rawOutput.matchAll(pattern)];
    if (matches.length === 0) {
      missing.push(key);
      continue;
    }
    if (matches.length > 1) {
      repeated.push(key);
      continue;
    }
    counts[key] = Number.parseInt(matches[0][1], 10);
  }
  if (repeated.length > 0) {
    throw new CliError(
      'RUN_COUNTS_AMBIGUOUS',
      `the run output carries more than one node:test summary (${repeated.join(', ')} repeated); one item must have exactly one summary and a multi-run output is never compressed into one item`,
    );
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

function coverageOf(identity) {
  return {
    file_set: COVERAGE_FILE_SET,
    excluded_prefixes: [...EXCLUDED_PREFIXES],
    file_count: identity.file_count,
  };
}

// ---------------------------------------------------------------------------
// The repository command declaration
// ---------------------------------------------------------------------------

function declarationClosure(schema) {
  if (schema === DECLARATION_SCHEMA_V1) return DECLARATION_KEYS_V1;
  if (schema === DECLARATION_SCHEMA_V2) return DECLARATION_KEYS_V2;
  return null;
}

function validateCommandGroup(value, at) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new CliError(
      'DECLARATION_COMMANDS_EMPTY',
      `${at} must list at least one command: the producing entry has no default command and no silent fallback`,
    );
  }
  const seen = new Set();
  return value.map((item, index) => {
    const where = `${at}[${index}]`;
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new CliError('DECLARATION_COMMAND_INVALID', `${where} must be an object {command, count_profile}`);
    }
    const extra = Object.keys(item).filter((key) => !DECLARATION_COMMAND_KEYS.includes(key));
    if (extra.length > 0) {
      throw new CliError(
        'DECLARATION_UNKNOWN_KEY',
        `unknown key(s) at ${where}: ${extra.map((key) => `${where}.${key}`).join(', ')}; the closed set is ${DECLARATION_COMMAND_KEYS.join(', ')}`,
      );
    }
    const absent = DECLARATION_COMMAND_KEYS.filter((key) => !Object.hasOwn(item, key));
    if (absent.length > 0) {
      throw new CliError('DECLARATION_MISSING_KEY', `missing required key(s) at ${where}: ${absent.join(', ')}`);
    }
    if (
      !Array.isArray(item.command) ||
      item.command.length === 0 ||
      item.command.some((part) => typeof part !== 'string' || part === '')
    ) {
      throw new CliError(
        'DECLARATION_COMMAND_INVALID',
        `${where}.command must be a non-empty argv array of non-empty strings`,
      );
    }
    if (!COUNT_PROFILES.includes(item.count_profile)) {
      throw new CliError(
        'DECLARATION_COUNT_PROFILE_INVALID',
        `${where}.count_profile must be one of ${COUNT_PROFILES.join(', ')}`,
      );
    }
    const key = JSON.stringify(item.command);
    if (seen.has(key)) {
      throw new CliError('DECLARATION_DUPLICATE_COMMAND', `${where}.command repeats an earlier declaration item`);
    }
    seen.add(key);
    return { command: [...item.command], count_profile: item.count_profile };
  });
}

function validateDeclaration(value, relative) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new CliError('DECLARATION_NOT_OBJECT', `${relative} must contain exactly one JSON object`);
  }
  // The schema is the discriminant of the key closure: a v1 declaration states
  // only the quick group, a v2 declaration states the quick and the full group.
  const schema = value.schema;
  const closure = declarationClosure(schema);
  if (closure === null) {
    throw new CliError(
      'DECLARATION_SCHEMA_INVALID',
      `declaration schema ${JSON.stringify(schema)} is not supported; the closed set is ${DECLARATION_SCHEMAS.join(', ')}`,
    );
  }
  const unknown = Object.keys(value).filter((key) => !closure.includes(key));
  if (unknown.length > 0) {
    throw new CliError(
      'DECLARATION_UNKNOWN_KEY',
      `unknown key(s) at declaration: ${unknown.join(', ')}; the closed set is ${closure.join(', ')}`,
    );
  }
  const missing = closure.filter((key) => !Object.hasOwn(value, key));
  if (missing.length > 0) {
    throw new CliError('DECLARATION_MISSING_KEY', `missing required key(s) at declaration: ${missing.join(', ')}`);
  }
  const commands = validateCommandGroup(value.commands, 'commands');
  if (schema === DECLARATION_SCHEMA_V1) return { schema, commands, full_commands: null };
  return {
    schema,
    commands,
    full_commands: validateCommandGroup(value.full_commands, 'full_commands'),
  };
}

function readDeclaration(root) {
  const relative = DECLARATION_PATH;
  let bytes;
  try {
    bytes = fs.readFileSync(path.join(root, relative));
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new CliError(
        'DECLARATION_MISSING',
        `no command declaration at ${relative} in ${root}; the producing entry has no default command and no silent fallback`,
      );
    }
    throw new CliError('DECLARATION_UNREADABLE', `cannot read ${relative} in ${root}: ${error.message}`);
  }
  // The declaration must be a Git-tracked file: a copy on disk that the index
  // does not know is not a legal declaration (its bytes still enter the tree
  // identity, but the contract requires tracking, not mere presence).
  assertDeclarationTracked(root, relative);
  return validateDeclaration(parseDeclarationJson(bytes, relative), relative);
}

function assertDeclarationTracked(root, relative) {
  const result = spawnSync('git', ['-C', root, 'ls-files', '--error-unmatch', '--', relative], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) {
    throw new CliError('GIT_UNAVAILABLE', `git ls-files could not run in ${root}: ${result.error.message}`);
  }
  if (result.status === 1) {
    throw new CliError(
      'DECLARATION_UNTRACKED',
      `${relative} in ${root} is not a Git-tracked file; the repository command declaration must be tracked, so an untracked copy is not a legal declaration`,
    );
  }
  if (result.status !== 0) {
    const stderr = (result.stderr ?? '').trim();
    throw new CliError(
      'GIT_FAILED',
      `git ls-files exited ${result.status} in ${root}${stderr === '' ? '' : `: ${stderr}`}`,
    );
  }
}

function parseDeclarationJson(bytes, where) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new CliError('DECLARATION_INVALID_JSON', `${where} is not valid JSON: ${error.message}`);
  }
}

// A v2 artifact must equal the declaration of the snapshot it answers for;
// historical v1 snapshots need no declaration at all.
function readBoundDeclaration(root, rev) {
  if (rev === null) return readDeclaration(root);
  const commit = resolveCommit(root, rev);
  let bytes;
  try {
    bytes = readCommitArtifact(root, commit, DECLARATION_PATH);
  } catch (error) {
    if (error instanceof CliError && error.code === 'ARTIFACT_REFERENCE_MISSING') {
      throw new CliError(
        'DECLARATION_MISSING',
        `the bound snapshot ${rev} carries no ${DECLARATION_PATH}; a v2 artifact must equal the declaration it was produced from`,
      );
    }
    throw error;
  }
  return validateDeclaration(parseDeclarationJson(bytes, `${commit}:${DECLARATION_PATH}`), `${commit}:${DECLARATION_PATH}`);
}

async function produce(root) {
  // The declaration is read (and refused) before any command runs or any
  // snapshot is written: a missing or invalid declaration never leaves bytes.
  const declaration = readDeclaration(root);
  const before = computeTreeDigest(root, null);
  const headBefore = headCommit(root);
  const commands = [];
  for (const item of declaration.commands) {
    const run = await runProcess(root, item.command);
    if (run.spawnError) {
      throw new CliError('RUN_UNAVAILABLE', `the command could not start: ${run.spawnError.message}`);
    }
    const after = computeTreeDigest(root, null);
    if (after.tree_digest !== before.tree_digest) {
      throw new CliError(
        'TREE_CHANGED_DURING_RUN',
        `the run tree changed while ${JSON.stringify(item.command)} ran (before ${before.tree_digest}, after ${after.tree_digest}); the old run cannot claim the new tree, so no artifact was written`,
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
    commands.push({
      command: [...item.command],
      count_profile: item.count_profile,
      exit_code: 0,
      counts: parseCounts(run.rawOutput),
    });
  }
  const artifact = {
    schema: SCHEMA,
    formula_version: FORMULA_VERSION,
    coverage: coverageOf(before),
    tree_digest: before.tree_digest,
    git_head: headBefore,
    commands,
    generated_at: new Date().toISOString(),
  };
  const relative = `${ARTIFACT_DIR}/${artifact.tree_digest}.json`;
  const bytes = Buffer.from(`${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
  writeAtomically(path.join(root, relative), bytes);
  return {
    artifact: relative,
    artifact_sha256: sha256Hex(bytes),
    formula_version: artifact.formula_version,
    coverage: artifact.coverage,
    tree_digest: artifact.tree_digest,
    file_count: before.file_count,
    git_head: artifact.git_head,
    commands,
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

function validateCounts(value, at) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidField(at, 'must be an object');
  }
  const unknown = Object.keys(value).filter((key) => !COUNT_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new CliError(
      'ARTIFACT_UNKNOWN_KEY',
      `unknown key(s) at ${at}: ${unknown.map((key) => `${at}.${key}`).join(', ')}; the closed set is ${COUNT_KEYS.map((key) => `${at}.${key}`).join(', ')}`,
    );
  }
  const missing = COUNT_KEYS.filter((key) => !Object.hasOwn(value, key));
  if (missing.length > 0) {
    throw new CliError(
      'ARTIFACT_MISSING_KEY',
      `missing required key(s) at ${at}: ${missing.map((key) => `${at}.${key}`).join(', ')}`,
    );
  }
  for (const key of COUNT_KEYS) {
    if (!Number.isInteger(value[key]) || value[key] < 0) {
      throw invalidField(`${at}.${key}`, 'must be a non-negative integer');
    }
  }
  return Object.fromEntries(COUNT_KEYS.map((key) => [key, value[key]]));
}

function normalizeCoverage(value) {
  const coverage = value;
  if (coverage === null || typeof coverage !== 'object' || Array.isArray(coverage)) {
    throw invalidField('coverage', 'must be an object');
  }
  const unknownCoverage = Object.keys(coverage).filter((key) => !COVERAGE_KEYS.includes(key));
  if (unknownCoverage.length > 0) {
    throw new CliError(
      'ARTIFACT_UNKNOWN_KEY',
      `unknown key(s) at coverage: ${unknownCoverage.map((key) => `coverage.${key}`).join(', ')}; the closed set is ${COVERAGE_KEYS.join(', ')}`,
    );
  }
  const missingCoverage = COVERAGE_KEYS.filter((key) => !Object.hasOwn(coverage, key));
  if (missingCoverage.length > 0) {
    throw new CliError(
      'ARTIFACT_MISSING_KEY',
      `missing required key(s) at coverage: ${missingCoverage.map((key) => `coverage.${key}`).join(', ')}`,
    );
  }
  if (typeof coverage.file_set !== 'string' || coverage.file_set === '') {
    throw invalidField('coverage.file_set', 'must be a non-empty rule identifier');
  }
  if (
    !Array.isArray(coverage.excluded_prefixes) ||
    coverage.excluded_prefixes.length === 0 ||
    coverage.excluded_prefixes.some((prefix) => typeof prefix !== 'string' || prefix === '')
  ) {
    throw invalidField('coverage.excluded_prefixes', 'must be a non-empty array of non-empty strings');
  }
  if (!Number.isInteger(coverage.file_count) || coverage.file_count < 0) {
    throw invalidField('coverage.file_count', 'must be a non-negative integer');
  }
  return {
    file_set: coverage.file_set,
    excluded_prefixes: [...coverage.excluded_prefixes],
    file_count: coverage.file_count,
  };
}

/** One recorded command item; a full-regression item may carry a real non-zero exit. */
function normalizeCommandItem(item, at, allowNonZeroExit) {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) {
    throw invalidField(at, 'must be an object {command, count_profile, exit_code, counts}');
  }
  const extra = Object.keys(item).filter((key) => !COMMAND_KEYS.includes(key));
  if (extra.length > 0) {
    throw new CliError(
      'ARTIFACT_UNKNOWN_KEY',
      `unknown key(s) at ${at}: ${extra.map((key) => `${at}.${key}`).join(', ')}; the closed set is ${COMMAND_KEYS.join(', ')}`,
    );
  }
  const absent = COMMAND_KEYS.filter((key) => !Object.hasOwn(item, key));
  if (absent.length > 0) {
    throw new CliError(
      'ARTIFACT_MISSING_KEY',
      `missing required key(s) at ${at}: ${absent.map((key) => `${at}.${key}`).join(', ')}`,
    );
  }
  if (
    !Array.isArray(item.command) ||
    item.command.length === 0 ||
    item.command.some((part) => typeof part !== 'string' || part === '')
  ) {
    throw invalidField(`${at}.command`, 'must be a non-empty argv array of non-empty strings');
  }
  if (!COUNT_PROFILES.includes(item.count_profile)) {
    throw invalidField(`${at}.count_profile`, `must be one of ${COUNT_PROFILES.join(', ')}`);
  }
  if (!Number.isInteger(item.exit_code) || item.exit_code < 0) {
    throw invalidField(`${at}.exit_code`, 'must be a non-negative integer exit code');
  }
  if (!allowNonZeroExit && item.exit_code !== 0) {
    throw invalidField(`${at}.exit_code`, 'must be 0: only a successful run is recorded');
  }
  return {
    command: [...item.command],
    count_profile: item.count_profile,
    exit_code: item.exit_code,
    counts: validateCounts(item.counts, `${at}.counts`),
  };
}

function validateV2Artifact(value) {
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
  if (value.formula_version !== FORMULA_VERSION) {
    throw new CliError(
      'ARTIFACT_VERSION_UNKNOWN',
      `formula_version ${JSON.stringify(value.formula_version)} is not a version this owner can recompute`,
    );
  }
  if (value.schema !== SCHEMA) throw invalidField('schema', `must be ${SCHEMA}`);
  if (!isSha256(value.tree_digest)) throw invalidField('tree_digest', 'must be a lowercase sha256 hex string');
  if (!isCommit(value.git_head)) throw invalidField('git_head', 'must be a commit object id');
  if (typeof value.generated_at !== 'string' || Number.isNaN(Date.parse(value.generated_at))) {
    throw invalidField('generated_at', 'must be an ISO-8601 timestamp');
  }

  const coverage = normalizeCoverage(value.coverage);

  if (!Array.isArray(value.commands) || value.commands.length === 0) {
    throw invalidField('commands', 'must be a non-empty array of recorded items');
  }
  const commands = value.commands.map((item, index) =>
    normalizeCommandItem(item, `commands[${index}]`, false),
  );

  return {
    formula_version: FORMULA_VERSION,
    schema: value.schema,
    coverage,
    tree_digest: value.tree_digest,
    git_head: value.git_head,
    commands,
    generated_at: value.generated_at,
  };
}

function validateLegacyArtifact(value) {
  const unknown = Object.keys(value).filter((key) => !LEGACY_ARTIFACT_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new CliError(
      'ARTIFACT_UNKNOWN_KEY',
      `unknown key(s) at artifact: ${unknown.join(', ')}; the closed set is ${LEGACY_ARTIFACT_KEYS.join(', ')}`,
    );
  }
  const missing = LEGACY_ARTIFACT_KEYS.filter((key) => !Object.hasOwn(value, key));
  if (missing.length > 0) {
    throw new CliError('ARTIFACT_MISSING_KEY', `missing required key(s) at artifact: ${missing.join(', ')}`);
  }
  if (value.schema !== LEGACY_SCHEMA) throw invalidField('schema', `must be ${LEGACY_SCHEMA}`);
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
  return {
    formula_version: 'v1',
    schema: value.schema,
    tree_digest: value.tree_digest,
    git_head: value.git_head,
    command: value.command,
    exit_code: value.exit_code,
    counts: validateCounts(value.counts, 'counts'),
    generated_at: value.generated_at,
  };
}

function validateArtifact(value, relative) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new CliError('ARTIFACT_NOT_OBJECT', `${relative} must contain exactly one JSON object`);
  }
  // `formula_version` is the discriminant: its absence is the v1 seven-key
  // form, its presence must be the v2 form with the matching schema.
  if (!Object.hasOwn(value, 'formula_version')) return validateLegacyArtifact(value);
  return validateV2Artifact(value);
}

function assertCoverage(artifact, target, relative) {
  const expected = coverageOf(target);
  const actual = artifact.coverage;
  const differences = [];
  if (actual.file_set !== expected.file_set) {
    differences.push(`file_set ${JSON.stringify(actual.file_set)} != ${JSON.stringify(expected.file_set)}`);
  }
  if (JSON.stringify(actual.excluded_prefixes) !== JSON.stringify(expected.excluded_prefixes)) {
    differences.push(
      `excluded_prefixes ${JSON.stringify(actual.excluded_prefixes)} != ${JSON.stringify(expected.excluded_prefixes)}`,
    );
  }
  if (actual.file_count !== expected.file_count) {
    differences.push(`file_count ${actual.file_count} != ${expected.file_count}`);
  }
  if (differences.length > 0) {
    throw new CliError(
      'COVERAGE_MISMATCH',
      `${relative} declares coverage that does not match the independently recomputed file set: ${differences.join('; ')}`,
    );
  }
}

function assertRecordedCommands(artifact, declaration, relative, rev) {
  const where = rev === null ? 'the validated tree' : `the bound snapshot ${rev}`;
  if (artifact.commands.length !== declaration.commands.length) {
    throw new CliError(
      'COMMANDS_MISMATCH',
      `${relative} records ${artifact.commands.length} command item(s) but ${where} declares ${declaration.commands.length}`,
    );
  }
  artifact.commands.forEach((item, index) => {
    const declared = declaration.commands[index];
    if (JSON.stringify(item.command) !== JSON.stringify(declared.command)) {
      throw new CliError(
        'COMMANDS_MISMATCH',
        `commands[${index}].command ${JSON.stringify(item.command)} is not the declared argv ${JSON.stringify(declared.command)} of ${where}`,
      );
    }
    if (item.count_profile !== declared.count_profile) {
      throw new CliError(
        'COMMANDS_MISMATCH',
        `commands[${index}].count_profile ${JSON.stringify(item.count_profile)} is not the declared count profile ${JSON.stringify(declared.count_profile)} of ${where}`,
      );
    }
  });
}

function verify(options) {
  const root = options.root;
  // The default artifact path is derived from the current (v2) identity; a
  // historical v1 artifact is addressed by its explicit path.
  const currentTarget =
    options.artifact === null ? computeTreeDigest(root, options.rev, FORMULA_VERSION) : null;
  const relative = toRootRelative(
    root,
    options.artifact ?? `${ARTIFACT_DIR}/${currentTarget.tree_digest}.json`,
  );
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
  // Recompute the bound snapshot with the artifact's OWN formula: v1 is the
  // historical six-root formula, v2 the current file set.
  const target =
    artifact.formula_version === FORMULA_VERSION
      ? currentTarget ?? computeTreeDigest(root, options.rev, FORMULA_VERSION)
      : computeTreeDigest(root, options.rev, 'v1');
  if (artifact.tree_digest !== target.tree_digest) {
    const where = options.rev === null ? root : `commit ${options.rev}`;
    throw new CliError(
      'TREE_IDENTITY_MISMATCH',
      `${relative} claims tree_digest ${artifact.tree_digest} but ${where} is ${target.tree_digest}`,
    );
  }
  if (artifact.formula_version === FORMULA_VERSION) {
    assertCoverage(artifact, target, relative);
    assertRecordedCommands(artifact, readBoundDeclaration(root, options.rev), relative, options.rev);
  }

  const common = {
    artifact: relative,
    artifact_sha256: artifactSha,
    reference_commit: referenceCommit,
    reference_sha256: referenceSha,
    formula_version: artifact.formula_version,
    tree_digest: target.tree_digest,
    file_count: target.file_count,
    git_head: artifact.git_head,
    generated_at: artifact.generated_at,
  };
  if (artifact.formula_version === FORMULA_VERSION) {
    return { ...common, coverage: artifact.coverage, commands: artifact.commands };
  }
  return { ...common, command: artifact.command, exit_code: artifact.exit_code, counts: artifact.counts };
}

// ---------------------------------------------------------------------------
// Full regression record (delivery boundary)
// ---------------------------------------------------------------------------

function assertCycleId(value) {
  if (typeof value !== 'string' || value === '') {
    throw usageError('--delivery-cycle-id needs a non-empty value');
  }
  const segments = value.split(/[\\/]/);
  if (value === '.' || value === '..' || segments.length !== 1 || value.includes('\u0000')) {
    throw usageError(`--delivery-cycle-id ${JSON.stringify(value)} is not a single path segment`);
  }
  return value;
}

const fullArtifactRelative = (cycleId, treeDigest) => `${FULL_ARTIFACT_DIR}/${cycleId}/${treeDigest}.json`;

const fullDeclarationWhere = (rev) => (rev === null ? DECLARATION_PATH : `${rev}:${DECLARATION_PATH}`);

function fullDeclaration(root, rev) {
  const declaration = readBoundDeclaration(root, rev);
  if (declaration.full_commands === null) {
    throw new CliError(
      'DECLARATION_FULL_COMMANDS_MISSING',
      `${fullDeclarationWhere(rev)} is a ${declaration.schema} declaration: it proves its quick commands only and never a full regression`,
    );
  }
  return declaration;
}

function assertRunRelativePath(value, code, where) {
  if (
    typeof value !== 'string' ||
    value === '' ||
    path.isAbsolute(value) ||
    value.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new CliError(code, `${where}: ${JSON.stringify(value)} is not a repository-relative path`);
  }
  return value;
}

/** The executed file set the run itself printed (one set per item). */
function parseExecutedFileSet(rawOutput, command) {
  const lines = rawOutput.split('\n');
  const headers = lines.filter((line) => line.startsWith(EXECUTED_HEADER));
  const where = JSON.stringify(command);
  if (headers.length === 0) {
    throw new CliError(
      'RUN_FILE_SET_MISSING',
      `the output of ${where} carries no "${EXECUTED_HEADER}<n>" line; the actual executed file set cannot be read from the raw input`,
    );
  }
  if (headers.length > 1) {
    throw new CliError(
      'RUN_FILE_SET_AMBIGUOUS',
      `the output of ${where} carries ${headers.length} executed-file sets; one item is one run and two runs are never compressed into it`,
    );
  }
  const files = lines
    .filter((line) => line.startsWith(EXECUTED_LINE))
    .map((line) => assertRunRelativePath(line.slice(EXECUTED_LINE.length).trim(), 'RUN_FILE_SET_INVALID', where));
  const declared = Number.parseInt(headers[0].slice(EXECUTED_HEADER.length), 10);
  if (!Number.isInteger(declared) || declared !== files.length) {
    throw new CliError(
      'RUN_FILE_SET_AMBIGUOUS',
      `the output of ${where} states ${headers[0].slice(EXECUTED_HEADER.length)} executed file(s) but lists ${files.length}`,
    );
  }
  return files;
}

/** The failure identities the run itself reported (one set per item). */
function parseFailureIdentities(rawOutput, command) {
  const lines = rawOutput.split('\n');
  const headers = lines.filter((line) => line.startsWith(FAILURE_HEADER));
  const where = JSON.stringify(command);
  if (headers.length === 0) {
    throw new CliError(
      'RUN_FAILURES_UNREADABLE',
      `the output of ${where} carries no "${FAILURE_HEADER}<n>" line; the failure identities cannot be read from the raw input`,
    );
  }
  if (headers.length > 1) {
    throw new CliError(
      'RUN_FAILURES_UNREADABLE',
      `the output of ${where} carries ${headers.length} failure sets; one item is one run and two runs are never compressed into it`,
    );
  }
  const records = lines
    .filter((line) => line.startsWith(FAILURE_LINE))
    .map((line) => {
      let record;
      try {
        record = JSON.parse(line.slice(FAILURE_LINE.length));
      } catch (error) {
        throw new CliError('RUN_FAILURES_UNREADABLE', `the output of ${where} carries an unreadable failure line: ${error.message}`);
      }
      if (record === null || typeof record !== 'object' || Array.isArray(record)) {
        throw new CliError('RUN_FAILURES_UNREADABLE', `the output of ${where} carries a failure line that is not an object`);
      }
      const keys = Object.keys(record).sort();
      if (JSON.stringify(keys) !== JSON.stringify(['kind', 'name', 'path'])) {
        throw new CliError('RUN_FAILURES_UNREADABLE', `the output of ${where} carries a failure line with keys ${keys.join(', ')}`);
      }
      assertRunRelativePath(record.path, 'RUN_FAILURES_UNREADABLE', where);
      if (typeof record.name !== 'string' || record.name === '') {
        throw new CliError('RUN_FAILURES_UNREADABLE', `the output of ${where} carries a failure without a case identity`);
      }
      if (!FAILURE_KINDS.includes(record.kind)) {
        throw new CliError(
          'RUN_FAILURES_UNREADABLE',
          `the output of ${where} carries a failure of kind ${JSON.stringify(record.kind)}; the closed set is ${FAILURE_KINDS.join(', ')}`,
        );
      }
      return { path: record.path, name: record.name, kind: record.kind };
    });
  const declared = Number.parseInt(headers[0].slice(FAILURE_HEADER.length), 10);
  if (!Number.isInteger(declared) || declared !== records.length) {
    throw new CliError(
      'RUN_FAILURES_UNREADABLE',
      `the output of ${where} states ${headers[0].slice(FAILURE_HEADER.length)} failure(s) but lists ${records.length}`,
    );
  }
  return records;
}

/**
 * Reported identities that would repeat inside one item get an explicit
 * occurrence suffix so every recorded failure stays locatable on its own.
 */
function disambiguateFailures(failures) {
  const groups = new Map();
  failures.forEach((failure, position) => {
    const key = `${failure.command_index}\u0000${failure.path}\u0000${failure.name}`;
    const group = groups.get(key) ?? [];
    group.push({ position, failure });
    groups.set(key, group);
  });
  const renamed = new Map();
  for (const group of groups.values()) {
    if (group.length === 1) continue;
    group.forEach((entry, index) => renamed.set(entry.position, `${entry.failure.name} [#${index + 1}]`));
  }
  return failures.map((failure, position) => ({
    command_index: failure.command_index,
    path: failure.path,
    name: renamed.get(position) ?? failure.name,
    kind: failure.kind,
  }));
}

function assertFailureReconciliation(commandItem, failures, where) {
  const expected = commandItem.counts.failed + commandItem.counts.cancelled;
  const reported = failures.filter((failure) => failure.kind === 'test').length;
  if (reported !== expected) {
    throw new CliError(
      'RUN_FAILURES_MISMATCH',
      `${where} reports ${reported} failing case identity(ies) but its own summary counts say failed ${commandItem.counts.failed} + cancelled ${commandItem.counts.cancelled}; the failure list cannot be matched to the actual run`,
    );
  }
}

function assertExitExplained(commandItem, failures, where) {
  const nonPassing = commandItem.counts.failed + commandItem.counts.cancelled;
  // A failing suite is its own reported failure: node keeps its members in
  // passed/cancelled and reports the suite level failure separately, so the
  // exit code is explained by the test level counts AND the recorded suites.
  const suites = failures.filter((failure) => failure.kind === 'suite').length;
  const explained = nonPassing + suites;
  if (commandItem.exit_code === 0 && explained > 0) {
    throw new CliError(
      'RUN_EXIT_UNEXPLAINED',
      `${where} exited 0 while ${explained} failure(s) are recorded (failed ${commandItem.counts.failed} + cancelled ${commandItem.counts.cancelled} + ${suites} suite)`,
    );
  }
  if (commandItem.exit_code !== 0 && explained === 0) {
    throw new CliError(
      'RUN_EXIT_UNEXPLAINED',
      `${where} exited ${commandItem.exit_code} without any reported test failure; a failure whose identity cannot be read is not a complete result`,
    );
  }
}

async function runFullItem(root, item, index, before, headBefore) {
  const where = `full_commands[${index}]`;
  const run = await runProcess(root, item.command);
  if (run.spawnError) {
    throw new CliError('RUN_UNAVAILABLE', `${where} could not start: ${run.spawnError.message}`);
  }
  const after = computeTreeDigest(root, null);
  if (after.tree_digest !== before.tree_digest) {
    throw new CliError(
      'TREE_CHANGED_DURING_RUN',
      `${where} ran while the tree moved (before ${before.tree_digest}, after ${after.tree_digest}); the old run cannot claim the new tree, so no record was written`,
    );
  }
  const headAfter = headCommit(root);
  if (headAfter !== headBefore) {
    throw new CliError(
      'GIT_HEAD_CHANGED_DURING_RUN',
      `HEAD moved from ${headBefore} to ${headAfter} while ${where} ran; no record was written`,
    );
  }
  if (run.exitCode === null || run.signal !== null) {
    throw new CliError(
      'RUN_INTERRUPTED',
      `${where} did not finish${run.signal === null ? '' : ` (terminated by ${run.signal})`}; an interrupted run is not a complete full regression`,
    );
  }
  if (run.exitCode === 3) {
    throw new CliError(
      'RUN_ENVIRONMENT_FAILED',
      `${where} reported an execution-environment failure (exit 3); the channel could not execute and this is not a full regression result`,
    );
  }
  const counts = parseCounts(run.rawOutput);
  const executed = parseExecutedFileSet(run.rawOutput, item.command);
  const records = parseFailureIdentities(run.rawOutput, item.command);
  const commandItem = {
    command: [...item.command],
    count_profile: item.count_profile,
    exit_code: run.exitCode,
    counts,
  };
  const failures = records.map((record) => ({
    command_index: index,
    path: record.path,
    name: record.name,
    kind: record.kind,
  }));
  assertFailureReconciliation(commandItem, failures, where);
  assertExitExplained(commandItem, failures, where);
  return { command: commandItem, failures, executed };
}

/**
 * STATIC-56 at the artifact: the run must execute exactly the full file set the
 * validated tree's own channel owner declares.
 */
async function assertChannelCoverage(root, executed) {
  const ownerAbsolute = path.join(root, CHANNEL_OWNER_PATH);
  if (!fs.existsSync(ownerAbsolute)) {
    throw new CliError(
      'FULL_COVERAGE_UNRESOLVED',
      `the validated tree carries no ${CHANNEL_OWNER_PATH}: the channel membership of its full run cannot be reconciled`,
    );
  }
  let owner;
  try {
    owner = await import(pathToFileURL(ownerAbsolute).href);
  } catch (error) {
    throw new CliError('FULL_COVERAGE_UNRESOLVED', `cannot load ${CHANNEL_OWNER_PATH} from ${root}: ${error.message}`);
  }
  let ownerRoot;
  try {
    ownerRoot = fs.realpathSync(path.resolve(owner.repoRoot));
  } catch (error) {
    throw new CliError(
      'FULL_COVERAGE_UNRESOLVED',
      `${CHANNEL_OWNER_PATH} of ${root} does not state a readable repository root: ${error.message}`,
    );
  }
  if (ownerRoot !== fs.realpathSync(root)) {
    throw new CliError(
      'FULL_COVERAGE_UNRESOLVED',
      `${CHANNEL_OWNER_PATH} at ${root} describes ${ownerRoot}, not the validated tree`,
    );
  }
  let expected;
  try {
    expected = owner.allTestFiles().map((source) => owner.executableFor(source));
  } catch (error) {
    throw new CliError('FULL_COVERAGE_UNRESOLVED', `${CHANNEL_OWNER_PATH} cannot map its full set: ${error.message}`);
  }
  const expectedSet = new Set(
    expected.map((file) => assertRunRelativePath(file, 'FULL_COVERAGE_UNRESOLVED', CHANNEL_OWNER_PATH)),
  );
  const executedSet = new Set(executed);
  const missing = [...expectedSet].filter((file) => !executedSet.has(file)).sort();
  const unexpected = [...executedSet].filter((file) => !expectedSet.has(file)).sort();
  if (missing.length > 0) {
    throw new CliError(
      'FULL_COVERAGE_INCOMPLETE',
      `the full run executed ${executedSet.size} file(s) and left ${missing.length} declared file(s) unexecuted: ${missing.join(', ')}`,
    );
  }
  if (unexpected.length > 0) {
    throw new CliError(
      'FULL_COVERAGE_UNEXPECTED',
      `the full run executed ${unexpected.length} file(s) outside the channel owner's set: ${unexpected.join(', ')}`,
    );
  }
}

function validateFailureIdentities(value, commandCount, relative) {
  if (!Array.isArray(value)) {
    throw invalidField('failures', 'must be an array of failure identities (empty when the run had none)');
  }
  const seen = new Set();
  return value.map((item, index) => {
    const at = `failures[${index}]`;
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw invalidField(at, 'must be an object {command_index, path, name, kind}');
    }
    const extra = Object.keys(item).filter((key) => !FAILURE_KEYS.includes(key));
    if (extra.length > 0) {
      throw new CliError(
        'FULL_ARTIFACT_UNKNOWN_KEY',
        `unknown key(s) at ${at}: ${extra.map((key) => `${at}.${key}`).join(', ')}; the closed set is ${FAILURE_KEYS.join(', ')}`,
      );
    }
    const absent = FAILURE_KEYS.filter((key) => !Object.hasOwn(item, key));
    if (absent.length > 0) {
      throw new CliError(
        'FULL_ARTIFACT_MISSING_KEY',
        `missing required key(s) at ${at}: ${absent.map((key) => `${at}.${key}`).join(', ')}`,
      );
    }
    if (!Number.isInteger(item.command_index) || item.command_index < 0 || item.command_index >= commandCount) {
      throw invalidField(`${at}.command_index`, `must be one of the recorded items (0 … ${commandCount - 1})`);
    }
    if (
      typeof item.path !== 'string' ||
      item.path === '' ||
      path.isAbsolute(item.path) ||
      item.path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
    ) {
      throw invalidField(`${at}.path`, 'must be a repository-relative test path');
    }
    if (typeof item.name !== 'string' || item.name === '') {
      throw invalidField(`${at}.name`, 'must be the complete case identity of the reported failure');
    }
    if (!FAILURE_KINDS.includes(item.kind)) {
      throw invalidField(`${at}.kind`, `must be one of ${FAILURE_KINDS.join(', ')}`);
    }
    const key = `${item.command_index}\u0000${item.path}\u0000${item.name}`;
    if (seen.has(key)) {
      throw new CliError(
        'FULL_FAILURE_IDENTITY_DUPLICATE',
        `${relative}: ${at} repeats the identity ${item.path} @ ${item.name} of item ${item.command_index}; a failure identity must locate one reported failure`,
      );
    }
    seen.add(key);
    return { command_index: item.command_index, path: item.path, name: item.name, kind: item.kind };
  });
}

function validateFullArtifact(value, relative) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new CliError('ARTIFACT_NOT_OBJECT', `${relative} must contain exactly one JSON object`);
  }
  const unknown = Object.keys(value).filter((key) => !FULL_ARTIFACT_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new CliError(
      'FULL_ARTIFACT_UNKNOWN_KEY',
      `unknown key(s) at ${relative}: ${unknown.join(', ')}; the closed set is ${FULL_ARTIFACT_KEYS.join(', ')}`,
    );
  }
  const missing = FULL_ARTIFACT_KEYS.filter((key) => !Object.hasOwn(value, key));
  if (missing.length > 0) {
    throw new CliError('FULL_ARTIFACT_MISSING_KEY', `missing required key(s) at ${relative}: ${missing.join(', ')}`);
  }
  if (value.schema !== FULL_SCHEMA) throw invalidField('schema', `must be ${FULL_SCHEMA}`);
  if (value.formula_version !== FORMULA_VERSION) {
    throw new CliError(
      'FULL_ARTIFACT_VERSION_UNKNOWN',
      `formula_version ${JSON.stringify(value.formula_version)} is not a version this owner can recompute`,
    );
  }
  if (!isSha256(value.tree_digest)) throw invalidField('tree_digest', 'must be a lowercase sha256 hex string');
  if (!isCommit(value.git_head)) throw invalidField('git_head', 'must be a commit object id');
  if (typeof value.delivery_cycle_id !== 'string' || value.delivery_cycle_id === '') {
    throw invalidField('delivery_cycle_id', 'must be the delivery cycle the record belongs to');
  }
  try {
    assertCycleId(value.delivery_cycle_id);
  } catch (error) {
    throw invalidField('delivery_cycle_id', 'must be a single path segment');
  }
  if (typeof value.generated_at !== 'string' || Number.isNaN(Date.parse(value.generated_at))) {
    throw invalidField('generated_at', 'must be an ISO-8601 timestamp');
  }
  const coverage = normalizeCoverage(value.coverage);
  if (!Array.isArray(value.commands) || value.commands.length === 0) {
    throw invalidField('commands', 'must be a non-empty array of recorded items');
  }
  const commands = value.commands.map((item, index) =>
    normalizeCommandItem(item, `commands[${index}]`, true),
  );
  const failures = validateFailureIdentities(value.failures, commands.length, relative);
  return {
    schema: value.schema,
    formula_version: FORMULA_VERSION,
    coverage,
    tree_digest: value.tree_digest,
    git_head: value.git_head,
    delivery_cycle_id: value.delivery_cycle_id,
    commands,
    failures,
    generated_at: value.generated_at,
  };
}

function assertFullCommands(artifact, declaration, relative, rev) {
  const where = rev === null ? 'the validated tree' : `the bound snapshot ${rev}`;
  if (declaration.full_commands === null) {
    throw new CliError(
      'DECLARATION_FULL_COMMANDS_MISSING',
      `${fullDeclarationWhere(rev)} is a ${declaration.schema} declaration and cannot support a full regression`,
    );
  }
  if (artifact.commands.length !== declaration.full_commands.length) {
    throw new CliError(
      'COMMANDS_MISMATCH',
      `${relative} records ${artifact.commands.length} command item(s) but ${where} declares ${declaration.full_commands.length} full command(s)`,
    );
  }
  artifact.commands.forEach((item, index) => {
    const declared = declaration.full_commands[index];
    if (JSON.stringify(item.command) !== JSON.stringify(declared.command)) {
      throw new CliError(
        'COMMANDS_MISMATCH',
        `commands[${index}].command ${JSON.stringify(item.command)} is not the declared full argv ${JSON.stringify(declared.command)} of ${where}`,
      );
    }
    if (item.count_profile !== declared.count_profile) {
      throw new CliError(
        'COMMANDS_MISMATCH',
        `commands[${index}].count_profile ${JSON.stringify(item.count_profile)} is not the declared count profile ${JSON.stringify(declared.count_profile)} of ${where}`,
      );
    }
  });
}

/** The record's identities and exit codes must stay explained by its own counts. */
function assertFullResult(artifact, relative) {
  artifact.commands.forEach((item, index) => {
    const failures = artifact.failures.filter((failure) => failure.command_index === index);
    const expected = item.counts.failed + item.counts.cancelled;
    const reported = failures.filter((failure) => failure.kind === 'test').length;
    if (reported !== expected) {
      throw new CliError(
        'FULL_FAILURES_MISMATCH',
        `${relative}: commands[${index}] records ${reported} failing case identity(ies) but its counts say failed ${item.counts.failed} + cancelled ${item.counts.cancelled}`,
      );
    }
    const suites = failures.length - reported;
    const explained = expected + suites;
    if (item.exit_code === 0 && explained > 0) {
      throw new CliError(
        'FULL_EXIT_UNEXPLAINED',
        `${relative}: commands[${index}] records exit 0 while ${explained} failure identity(ies) are recorded (failed ${item.counts.failed} + cancelled ${item.counts.cancelled} + ${suites} suite)`,
      );
    }
    if (item.exit_code !== 0 && explained === 0) {
      throw new CliError(
        'FULL_EXIT_UNEXPLAINED',
        `${relative}: commands[${index}] records exit ${item.exit_code} without any failure identity`,
      );
    }
  });
}

function fullOutcome(relative, artifactSha, artifact, alreadyRecorded) {
  return {
    artifact: relative,
    artifact_sha256: artifactSha,
    schema: artifact.schema,
    formula_version: artifact.formula_version,
    delivery_cycle_id: artifact.delivery_cycle_id,
    coverage: artifact.coverage,
    tree_digest: artifact.tree_digest,
    file_count: artifact.coverage.file_count,
    git_head: artifact.git_head,
    commands: artifact.commands,
    failures: artifact.failures,
    // Every recorded failure identity keeps the boundary non-zero, including a
    // suite whose own hook failed (it has no failing member to count).
    failed_count: artifact.failures.length,
    already_recorded: alreadyRecorded,
  };
}

function acquireFullLock(root, relative, head) {
  const lockRelative = `${relative}.lock`;
  const absolute = path.join(root, lockRelative);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  let descriptor;
  try {
    descriptor = fs.openSync(absolute, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new CliError(
        'FULL_RUN_BUSY',
        `another full regression for the same delivery cycle and tree holds ${lockRelative}; one cycle and tree is executed once, so nothing was run and nothing was written`,
      );
    }
    throw new CliError('FULL_LOCK_UNWRITABLE', `cannot create ${lockRelative} in ${root}: ${error.message}`);
  }
  try {
    fs.writeSync(
      descriptor,
      `${JSON.stringify({ pid: process.pid, git_head: head, started_at: new Date().toISOString() })}\n`,
    );
  } finally {
    fs.closeSync(descriptor);
  }
  return () => {
    try {
      fs.unlinkSync(absolute);
    } catch {
      // The record is already written; a leftover lock only refuses the next
      // request by name instead of silently re-running the full regression.
    }
    // A refused run leaves no empty delivery directory behind; a directory
    // that still holds the record (or another artifact) is left untouched.
    let empty = path.dirname(absolute);
    const boundary = path.join(root, 'delivery');
    while (empty.startsWith(boundary)) {
      try {
        fs.rmdirSync(empty);
      } catch {
        break;
      }
      empty = path.dirname(empty);
    }
  };
}

function readRecordedFull(root, declaration, cycleId, before, relative) {
  const bytes = readWorktreeArtifact(root, relative);
  const artifact = validateFullArtifact(parseArtifactJson(bytes, relative), relative);
  if (artifact.delivery_cycle_id !== cycleId) {
    throw new CliError(
      'FULL_CYCLE_MISMATCH',
      `${relative} belongs to delivery cycle ${JSON.stringify(artifact.delivery_cycle_id)}, not ${JSON.stringify(cycleId)}`,
    );
  }
  if (artifact.tree_digest !== before.tree_digest) {
    throw new CliError(
      'TREE_IDENTITY_MISMATCH',
      `${relative} claims tree_digest ${artifact.tree_digest} but ${root} is ${before.tree_digest}`,
    );
  }
  assertCoverage(artifact, before, relative);
  assertFullCommands(artifact, declaration, relative, null);
  assertFullResult(artifact, relative);
  return fullOutcome(relative, sha256Hex(bytes), artifact, true);
}

async function produceFull(root, cycleId) {
  // The declaration is read (and refused) before any command runs: a tree
  // without a full group never starts one.
  const declaration = fullDeclaration(root, null);
  const before = computeTreeDigest(root, null);
  const headBefore = headCommit(root);
  // The record must describe the commit it names: a worktree that is not the
  // HEAD tree produces an identity no publish-time recomputation can locate.
  const headTree = computeTreeDigest(root, headBefore);
  if (headTree.tree_digest !== before.tree_digest) {
    throw new CliError(
      'WORKTREE_NOT_AT_HEAD',
      `the tested worktree is ${before.tree_digest} but HEAD ${headBefore} is ${headTree.tree_digest}; a full regression record describes the commit it names, so commit the delivery tree first`,
    );
  }
  const relative = fullArtifactRelative(cycleId, before.tree_digest);
  const absolute = path.join(root, relative);
  if (fs.existsSync(absolute)) {
    return readRecordedFull(root, declaration, cycleId, before, relative);
  }
  const release = acquireFullLock(root, relative, headBefore);
  try {
    if (fs.existsSync(absolute)) {
      return readRecordedFull(root, declaration, cycleId, before, relative);
    }
    const commands = [];
    const failures = [];
    const executed = [];
    for (const [index, item] of declaration.full_commands.entries()) {
      const result = await runFullItem(root, item, index, before, headBefore);
      commands.push(result.command);
      failures.push(...result.failures);
      executed.push(...result.executed);
    }
    await assertChannelCoverage(root, executed);
    const artifact = validateFullArtifact(
      {
        schema: FULL_SCHEMA,
        formula_version: FORMULA_VERSION,
        coverage: coverageOf(before),
        tree_digest: before.tree_digest,
        git_head: headBefore,
        delivery_cycle_id: cycleId,
        commands,
        failures: disambiguateFailures(failures),
        generated_at: new Date().toISOString(),
      },
      relative,
    );
    assertFullCommands(artifact, declaration, relative, null);
    assertFullResult(artifact, relative);
    const bytes = Buffer.from(`${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
    writeAtomically(absolute, bytes);
    const written = computeTreeDigest(root, null);
    if (written.tree_digest !== before.tree_digest) {
      throw new CliError(
        'TREE_CHANGED_DURING_RUN',
        `the tree moved from ${before.tree_digest} to ${written.tree_digest} while the record was written; the record cannot claim the tree it started on`,
      );
    }
    return fullOutcome(relative, sha256Hex(bytes), artifact, false);
  } finally {
    release();
  }
}

function verifyFull(options) {
  const root = options.root;
  const cycleId = options.deliveryCycleId;
  const target = computeTreeDigest(root, options.rev, FORMULA_VERSION);
  // The address is exact: cycle + the target tree's own identity. There is no
  // caller-chosen artifact path and no re-execution on this face.
  const relative = fullArtifactRelative(cycleId, target.tree_digest);
  const artifactBytes =
    options.artifactCommit === null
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
      `${relative} has sha256 ${artifactSha}, but the trusted reference is ${referenceSha}; the record bytes changed after the reference was established`,
    );
  }

  const artifact = validateFullArtifact(parseArtifactJson(artifactBytes, relative), relative);
  if (artifact.delivery_cycle_id !== cycleId) {
    throw new CliError(
      'FULL_CYCLE_MISMATCH',
      `${relative} belongs to delivery cycle ${JSON.stringify(artifact.delivery_cycle_id)}, not ${JSON.stringify(cycleId)}`,
    );
  }
  if (artifact.tree_digest !== target.tree_digest) {
    const where = options.rev === null ? root : `commit ${options.rev}`;
    throw new CliError(
      'TREE_IDENTITY_MISMATCH',
      `${relative} claims tree_digest ${artifact.tree_digest} but ${where} is ${target.tree_digest}`,
    );
  }
  assertCoverage(artifact, target, relative);
  assertFullCommands(artifact, fullDeclaration(root, options.rev), relative, options.rev);
  assertFullResult(artifact, relative);

  const outcome = fullOutcome(relative, artifactSha, artifact, false);
  // `already_recorded` is a producing-mode fact; the read-only face states the
  // record it read, not whether it was written now.
  delete outcome.already_recorded;
  return {
    ...outcome,
    reference_commit: referenceCommit,
    reference_sha256: referenceSha,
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
    const result = options.full ? verifyFull({ ...options, root }) : verify({ ...options, root });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (options.full) {
    const result = await produceFull(root, options.deliveryCycleId);
    // A stable machine line after the untouched run output. A record that still
    // carries failures keeps its true non-zero result here as well.
    process.stdout.write(`# FULL-REGRESSION ${JSON.stringify(result)}\n`);
    if (result.failed_count > 0) process.exitCode = EXIT_FAILURE;
    return;
  }

  const result = await produce(root);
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
