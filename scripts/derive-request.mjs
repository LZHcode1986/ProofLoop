#!/usr/bin/env node
// scripts/derive-request.mjs
//
// # PO: PO-S110-A-01, PO-S110-A-02, PO-S110-A-03, PO-S110-A-04
//
// The repository-side request derivation tool (S110-A-T01). It is READ-ONLY:
// it never writes MES / Git / files, never routes, never dispatches, and its
// output is NEVER an execution authorization (the addressed owner entry keeps
// its own business preconditions, authorization, state transitions and replay
// judgment).
//
// Authority (owners, not restated here):
//   - `tech-spec/contracts.md#/entities/cli-shape-visibility-contract`
//     (§1.1 closed shapes / 同源收敛 / §1.9 value delivery),
//   - `tech-spec/contracts.md#/entities/mes-active-handoff-contract`,
//   - `tech-spec/acceptance.md#/entities/E2E-98`（每次请求只构造一次且被正常
//     入口一次接受；`expected_head` 使用新鲜来源）,
//   - `tech-spec/acceptance.md#/entities/E2E-91`（拒绝面携带 owner 指针 / 闭集 /
//     枚举闭集，原有 typed 族与 no-write 语义不变）,
//   - `delivery/stages/S110/plan.md#S110-A-T01`.
//
// What this tool IS
// ----------------
// ONE read-only derivation face over the EXISTING declarations, with no second
// field list of its own:
//   - entry addressing: the frozen Stage mechanical-sequence catalog
//     (`STAGE_SEQUENCE_STEPS`) — the same entry identity the owners declare
//     (catalog `shape-query` / `owner-declaration` / `entry-declaration`);
//   - closed sets + layer axis + enum closures: `describeShape` /
//     `resolveStepShape` at call time (the owner constants themselves);
//   - self-check BEFORE printing: the root closed-set parser
//     (`parseClosedRequestObject`) + the owner's own pre-write collectors
//     (`REQUEST_SHAPE_COLLECTORS`, the registry construct/validate pair, and
//     `validateStageArchiveCommandRequest`) — the SAME entries the public
//     commands consume;
//   - value delivery (`author` / `source` / owner-fixed): a caller-supplied
//     context names, per owner field PATH, either the real author's content or
//     an independently re-readable source. A time-sensitive identity
//     (`expected_head` / `base_ref` / candidates / git basis) MUST bind a live
//     source; a stale output or a missing source is refused instead of
//     printed.
//
// The `workflow` surface keeps its read semantics: it answers the original
// §3.1 row's READ pointer + owner column with an EMPTY request layer axis, and
// never constructs a request.
//
// Context file shape (tool-level input, not a dispatch / CLI surface):
//   {
//     "values": {
//       "<layer>.<field>[.<member>...]": { "source": { "kind": "...", ... } }
//                                          | { "author": <json value> }
//     }
//   }
// Every value declares where it comes from. The closed source-kind set is
// declared below; each kind re-reads a real object at call time (Git, the
// accepted Plan file, the Evidence cycle directory, the canonical root).
//
// Usage:
//   node scripts/derive-request.mjs --entry <catalog step> [--context <file>]
//        [--root <project root>] [--surface <surface> --kind <kind>]
//   node scripts/derive-request.mjs --entry <catalog step> --validate <request.json>
//        [--context <file>] [--root <project root>]
//   node scripts/derive-request.mjs --surface workflow --kind <WHEN key> [--root <root>]
//
// Exit codes: 0 derived / validated; 2 typed refusal; 1 usage / runtime fault.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// Runtime owner modules (the compiled declarations; no rule is copied here).
// ---------------------------------------------------------------------------

function loadRuntime() {
  try {
    return {
      shape: require('../packages/runtime/dist/cli/shape-visibility.js'),
      catalog: require('../packages/runtime/dist/cli/stage-sequence-catalog.js'),
      common: require('../packages/runtime/dist/cli/proofloop-common.js'),
      cli: require('../packages/runtime/dist/cli/proofloop.js'),
      mes: require('../packages/runtime/dist/mes/materialize.js'),
      wol: require('../packages/runtime/dist/wol.js'),
      archive: require('../packages/runtime/dist/stage-archive-command.js'),
    };
  } catch (error) {
    const message =
      `Runtime declarations are not readable (${error instanceof Error ? error.message : String(error)}); ` +
      'build them first with `npm run build` (packages/runtime/dist is a build output)';
    throw new ToolFault(message);
  }
}

class ToolFault extends Error {}

class Refusal extends Error {
  constructor(refusal) {
    super(refusal.message);
    this.refusal = refusal;
  }
}

// ---------------------------------------------------------------------------
// Closed tool vocabulary (the derivation surface, never an owner schema copy).
// ---------------------------------------------------------------------------

/** One closed source kind: an independently re-readable object at call time. */
const SOURCE_KIND_FIELDS = {
  'git-head': { required: ['worktree'], optional: [] },
  'git-ref': { required: ['ref', 'worktree'], optional: [] },
  'git-branch': { required: ['worktree'], optional: [] },
  'git-basis': { required: ['worktree'], optional: [] },
  'plan-stage': { required: ['stage'], optional: [] },
  'plan-slice': { required: ['stage', 'slice'], optional: [] },
  'evidence-cycle': { required: ['stage'], optional: ['cycle'] },
  'evidence-subject': { required: ['stage'], optional: ['cycle'] },
  'canonical-root': { required: [], optional: [] },
  'git-exact-ref': { required: ['path'], optional: ['ref'] },
  'git-exact-refs': { required: ['path'], optional: ['ref'] },
  'git-diff-paths': { required: ['base', 'ref'], optional: [] },
};

/**
 * Owner fields whose value is a CALL-TIME identity: the output MUST bind one of
 * the sources above, so a stale value / a missing source is refused instead of
 * printed (Plan S110-A 绑定闭合「请求 owner 已声明的绑定值」/「调用时身份」).
 * This is the tool's own source-binding declaration, not a second field schema:
 * the fields themselves still come from the owner declarations.
 */
const SOURCE_REQUIRED_PATHS = [
  'request-root.expected_head',
  'request-root.base_ref',
  'request-root.candidate_ref',
  'request-root.candidate_base_ref',
  'request-root.expected_branch',
  'request-root.basis',
  'request-root.paths',
  'binding.git_basis',
  'payload.gitBasis',
];

/** The CLI domain of each `shape-query` surface (the read face ↔ write entry). */
const SURFACE_DOMAIN = {
  'mes-materialize': 'mes',
  'evidence-publish': 'evidence',
  'boundary-close': 'boundary',
  envelope: 'envelope',
  wol: 'wol',
};

/** The owner validator pointer of each derivation face (the owner, not a copy). */
const OWNER_POINTERS = {
  'mes-materialize': [
    { source: 'packages/runtime/src/mes/materialize.ts', symbol: 'collectMesPayloadShapeFindings / collectMesBindingShapeFindings' },
    { source: 'packages/runtime/src/cli/proofloop-common.ts', symbol: 'parseClosedRequestObject' },
  ],
  'evidence-publish': [
    { source: 'packages/runtime/src/evidence/flow-evidence-publish.ts', symbol: 'collectEvidencePublishRequestShapeFindings' },
    { source: 'packages/runtime/src/cli/proofloop-common.ts', symbol: 'parseClosedRequestObject' },
  ],
  'boundary-close': [
    { source: 'packages/runtime/src/cli/proofloop-boundary.ts', symbol: 'collectBoundaryEntryShapeFindings' },
    { source: 'packages/runtime/src/cli/proofloop-common.ts', symbol: 'parseClosedRequestObject' },
  ],
  envelope: [
    { source: 'packages/runtime/src/envelope/registry.ts', symbol: 'ENVELOPE_REGISTRY[kind].construct / validate' },
    { source: 'packages/runtime/src/cli/proofloop-common.ts', symbol: 'parseClosedRequestObject' },
  ],
  wol: [
    { source: 'packages/runtime/src/wol.ts', symbol: 'collectWolRequestShapeFindings' },
    { source: 'packages/runtime/src/mes/materialize.ts', symbol: 'collectMesPayloadShapeFindings / collectMesBindingShapeFindings' },
    { source: 'packages/runtime/src/cli/proofloop-common.ts', symbol: 'parseClosedRequestObject' },
  ],
  worktree: [
    { source: 'packages/runtime/src/cli/proofloop-worktree.ts', symbol: 'collectWorktreeRequestShapeFindings' },
    { source: 'packages/runtime/src/cli/proofloop-common.ts', symbol: 'parseClosedRequestObject' },
  ],
  integration: [
    { source: 'packages/runtime/src/cli/proofloop-integration.ts', symbol: 'collectIntegrationEntryShapeFindings' },
    { source: 'packages/runtime/src/git-integration.ts', symbol: 'collectIntegrationRequestShapeFindings' },
    { source: 'packages/runtime/src/cli/proofloop-common.ts', symbol: 'parseClosedRequestObject' },
  ],
  entry: [{ source: 'packages/runtime/src/stage-archive-command.ts', symbol: 'validateStageArchiveCommandRequest' }],
};

// ---------------------------------------------------------------------------
// Small helpers.
// ---------------------------------------------------------------------------

const isPlainObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const SHA1_RE = /^[a-f0-9]{40}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function toolRefusal(partial) {
  return new Refusal({
    ok: false,
    ...partial,
  });
}

function sourceDir(root, worktree, sourcePath) {
  const rel = worktree === undefined || worktree === '' ? '.' : worktree;
  if (typeof rel !== 'string' || path.isAbsolute(rel) || CONTROL_RE.test(rel)) {
    throw toolRefusal({
      code: 'DERIVE.CONTEXT_INVALID',
      message: `source worktree for "${sourcePath}" must be a root-relative path, received ${JSON.stringify(rel)}`,
      hint: '来源地址必须落在项目根内；不要给出根外路径',
    });
  }
  const absolute = path.resolve(root, rel);
  const inside = path.relative(root, absolute);
  if (inside.startsWith('..') || path.isAbsolute(inside)) {
    throw toolRefusal({
      code: 'DERIVE.CONTEXT_INVALID',
      message: `source worktree for "${sourcePath}" escapes the project root: ${JSON.stringify(rel)}`,
      hint: '来源地址必须落在项目根内；不要给出根外路径',
    });
  }
  return { rel, absolute };
}

function readText(absolute, label) {
  try {
    return fs.readFileSync(absolute, 'utf8');
  } catch (error) {
    throw toolRefusal({
      code: 'DERIVE.SOURCE_UNRESOLVED',
      message: `${label} is not readable: ${absolute} (${error instanceof Error ? error.message : String(error)})`,
      hint: '确认该独立来源在调用时存在；不得以旧输出或推测值替代',
    });
  }
}

function gitAt(cwd, args, label) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    throw toolRefusal({
      code: 'DERIVE.SOURCE_UNRESOLVED',
      message: `${label} is not readable by Git at ${cwd} (${error instanceof Error ? error.message : String(error)})`,
      hint: '该值必须来自真实 Git 对象；先在调用时读取目标 worktree / ref，再重新派生',
    });
  }
}

// ---------------------------------------------------------------------------
// Independent source resolution (every kind re-reads a real object).
// ---------------------------------------------------------------------------

function resolveSource(root, descriptor, sourcePath) {
  if (!isPlainObject(descriptor)) {
    throw toolRefusal({
      code: 'DERIVE.CONTEXT_INVALID',
      message: `source for "${sourcePath}" must be a closed object`,
      hint: `source 形状：{ "kind": <${Object.keys(SOURCE_KIND_FIELDS).join(' | ')}>, ... }`,
    });
  }
  const kind = descriptor.kind;
  const declared = typeof kind === 'string' ? SOURCE_KIND_FIELDS[kind] : undefined;
  if (declared === undefined) {
    throw toolRefusal({
      code: 'DERIVE.CONTEXT_INVALID',
      message: `unknown source kind ${JSON.stringify(kind)} for "${sourcePath}" (closed source set: ${Object.keys(SOURCE_KIND_FIELDS).join(', ')})`,
      hint: '从 closed source set 选择来源类型，或改用显式 author 声明',
    });
  }
  const allowed = new Set(['kind', ...declared.required, ...declared.optional]);
  const extra = Object.keys(descriptor).filter((key) => !allowed.has(key));
  if (extra.length > 0) {
    throw toolRefusal({
      code: 'DERIVE.CONTEXT_INVALID',
      message: `source for "${sourcePath}" carries unknown field(s) ${extra.map((k) => JSON.stringify(k)).join(', ')} (closed source shape: ${[...allowed].join(', ')})`,
      hint: '删除闭集外字段；来源标识只使用其 owner 声明允许的键',
    });
  }
  const missing = declared.required.filter((key) => descriptor[key] === undefined);
  if (missing.length > 0) {
    throw toolRefusal({
      code: 'DERIVE.CONTEXT_INVALID',
      message: `source "${kind}" for "${sourcePath}" is missing required field(s) ${missing.map((k) => JSON.stringify(k)).join(', ')} (closed source shape: ${[...allowed].join(', ')})`,
      hint: '补全来源地址字段后再派生',
    });
  }
  return resolveSourceValue(root, kind, descriptor, sourcePath);
}

function resolveSourceValue(root, kind, descriptor, sourcePath) {
  const unresolvedHint = `来源 ${kind} 在调用时无法唯一定位（${sourcePath}）`;
  if (kind === 'canonical-root') {
    return path.resolve(root);
  }
  const dir = sourceDir(root, descriptor.worktree, sourcePath);
  if (kind === 'git-head') {
    const sha = gitAt(dir.absolute, ['rev-parse', 'HEAD'], `HEAD of worktree ${JSON.stringify(dir.rel)}`);
    if (!SHA1_RE.test(sha)) {
      throw toolRefusal({ code: 'DERIVE.SOURCE_UNRESOLVED', message: `git-head source for "${sourcePath}" did not read a full Git SHA`, hint: unresolvedHint });
    }
    return sha;
  }
  if (kind === 'git-ref') {
    const sha = gitAt(dir.absolute, ['rev-parse', '--verify', '--quiet', `${descriptor.ref}^{commit}`], `ref ${JSON.stringify(descriptor.ref)}`);
    if (!SHA1_RE.test(sha)) {
      throw toolRefusal({ code: 'DERIVE.SOURCE_UNRESOLVED', message: `git-ref source for "${sourcePath}" did not resolve ${JSON.stringify(descriptor.ref)} to exactly one commit`, hint: unresolvedHint });
    }
    return sha;
  }
  if (kind === 'git-branch') {
    const branch = gitAt(dir.absolute, ['rev-parse', '--abbrev-ref', 'HEAD'], `branch of worktree ${JSON.stringify(dir.rel)}`);
    if (branch.length === 0) {
      throw toolRefusal({ code: 'DERIVE.SOURCE_UNRESOLVED', message: `git-branch source for "${sourcePath}" read an empty branch`, hint: unresolvedHint });
    }
    return branch;
  }
  if (kind === 'git-basis') {
    const worktree = descriptor.worktree;
    const rt = require('../packages/runtime/dist/git-worktree.js');
    if (!rt.isCanonicalWorktreeIdentity(worktree)) {
      throw toolRefusal({ code: 'DERIVE.SOURCE_UNRESOLVED', message: `git-basis source for "${sourcePath}" declares a non-canonical worktree ${JSON.stringify(worktree)}`, hint: unresolvedHint });
    }
    let top;
    try {
      top = gitAt(dir.absolute, ['rev-parse', '--show-toplevel'], `worktree root ${JSON.stringify(dir.rel)}`);
    } catch (error) {
      throw error;
    }
    let realTop = top;
    let realDir = dir.absolute;
    try {
      realTop = fs.realpathSync(top);
      realDir = fs.realpathSync(dir.absolute);
    } catch (error) {
      throw toolRefusal({ code: 'DERIVE.SOURCE_UNRESOLVED', message: `git-basis source for "${sourcePath}" cannot read the worktree root (${error instanceof Error ? error.message : String(error)})`, hint: unresolvedHint });
    }
    if (realTop !== realDir) {
      throw toolRefusal({ code: 'DERIVE.SOURCE_UNRESOLVED', message: `git-basis source for "${sourcePath}" path ${JSON.stringify(dir.rel)} is not the root of a Git worktree (toplevel ${JSON.stringify(top)})`, hint: unresolvedHint });
    }
    const head = gitAt(dir.absolute, ['rev-parse', 'HEAD'], `HEAD of worktree ${JSON.stringify(dir.rel)}`);
    const branch = gitAt(dir.absolute, ['rev-parse', '--abbrev-ref', 'HEAD'], `branch of worktree ${JSON.stringify(dir.rel)}`);
    if (!SHA1_RE.test(head)) {
      throw toolRefusal({ code: 'DERIVE.SOURCE_UNRESOLVED', message: `git-basis source for "${sourcePath}" did not read a full Git SHA head`, hint: unresolvedHint });
    }
    return { head, branch, worktree };
  }
  if (kind === 'plan-stage' || kind === 'plan-slice') {
    const stage = descriptor.stage;
    if (typeof stage !== 'string' || !/^S\d+$/u.test(stage)) {
      throw toolRefusal({ code: 'DERIVE.CONTEXT_INVALID', message: `source ${kind} for "${sourcePath}" requires a canonical stage id (S<digits>), received ${JSON.stringify(stage)}`, hint: '来源地址必须使用现有条目身份' });
    }
    const planFile = path.join(root, 'delivery', 'stages', stage, 'plan.md');
    const text = readText(planFile, `plan file of stage ${JSON.stringify(stage)}`);
    const stageLine = text.split(/\r?\n/u).find((line) => /^\s*stage\s*:\s*/u.test(line));
    const declaredStage = stageLine === undefined ? undefined : stageLine.replace(/^\s*stage\s*:\s*/u, '').trim();
    if (kind === 'plan-stage') {
      if (declaredStage !== stage) {
        throw toolRefusal({
          code: 'DERIVE.SOURCE_UNRESOLVED',
          message: `plan-stage source for "${sourcePath}" requires the plan header stage ${JSON.stringify(stage)}, found ${JSON.stringify(declaredStage)}`,
          hint: unresolvedHint,
        });
      }
      return stage;
    }
    const declaredSlices = [];
    for (const line of text.split(/\r?\n/u)) {
      const match = /^\s*-\s*slice\s*:\s*(\S+)\s*/u.exec(line);
      if (match !== null) declaredSlices.push(match[1]);
    }
    const wanted = descriptor.slice;
    const match = declaredSlices.find((value) => value === wanted || value.endsWith(`-${wanted}`));
    if (match === undefined) {
      throw toolRefusal({
        code: 'DERIVE.SOURCE_UNRESOLVED',
        message: `plan-slice source for "${sourcePath}" does not find Slice ${JSON.stringify(wanted)} in ${planFile} (declared: ${declaredSlices.join(', ') || '<none>'})`,
        hint: unresolvedHint,
      });
    }
    return match;
  }
  if (kind === 'evidence-subject') {
    const stage = descriptor.stage;
    if (typeof stage !== 'string' || !/^S\d+$/u.test(stage)) {
      throw toolRefusal({ code: 'DERIVE.CONTEXT_INVALID', message: `source evidence-subject for "${sourcePath}" requires a canonical stage id (S<digits>), received ${JSON.stringify(stage)}`, hint: '来源地址必须使用现有条目身份' });
    }
    const planFile = path.join(root, 'delivery', 'stages', stage, 'plan.md');
    const text = readText(planFile, `plan file of stage ${JSON.stringify(stage)}`);
    const stageLine = text.split(/\r?\n/u).find((line) => /^\s*stage\s*:\s*/u.test(line));
    const declaredStage = stageLine === undefined ? undefined : stageLine.replace(/^\s*stage\s*:\s*/u, '').trim();
    if (declaredStage !== stage) {
      throw toolRefusal({
        code: 'DERIVE.SOURCE_UNRESOLVED',
        message: `evidence-subject source for "${sourcePath}" requires the plan header stage ${JSON.stringify(stage)}, found ${JSON.stringify(declaredStage)}`,
        hint: unresolvedHint,
      });
    }
    const cycle = resolveSourceValue(root, 'evidence-cycle', { kind: 'evidence-cycle', stage, ...(descriptor.cycle === undefined ? {} : { cycle: descriptor.cycle }) }, sourcePath);
    return { kind: 'stage', stage_id: stage, delivery_cycle_id: cycle };
  }
  if (kind === 'evidence-cycle') {
    const stage = descriptor.stage;
    if (typeof stage !== 'string' || !/^S\d+$/u.test(stage)) {
      throw toolRefusal({ code: 'DERIVE.CONTEXT_INVALID', message: `source evidence-cycle for "${sourcePath}" requires a canonical stage id (S<digits>), received ${JSON.stringify(stage)}`, hint: '来源地址必须使用现有条目身份' });
    }
    const evidenceDir = path.join(root, 'delivery', 'stages', stage, 'evidence');
    let entries;
    try {
      entries = fs.readdirSync(evidenceDir, { withFileTypes: true });
    } catch (error) {
      throw toolRefusal({ code: 'DERIVE.SOURCE_UNRESOLVED', message: `evidence-cycle source for "${sourcePath}" cannot read ${evidenceDir} (${error instanceof Error ? error.message : String(error)})`, hint: unresolvedHint });
    }
    if (descriptor.cycle !== undefined) {
      const named = entries.find((entry) => entry.isDirectory() && entry.name === descriptor.cycle);
      if (named === undefined) {
        throw toolRefusal({
          code: 'DERIVE.SOURCE_UNRESOLVED',
          message: `evidence-cycle source for "${sourcePath}" names cycle ${JSON.stringify(descriptor.cycle)} but ${evidenceDir} does not carry that directory`,
          hint: unresolvedHint,
        });
      }
      return named.name;
    }
    const cycles = entries.filter((entry) => entry.isDirectory() && /^cycle[-_]/u.test(entry.name));
    if (cycles.length !== 1) {
      throw toolRefusal({
        code: 'DERIVE.SOURCE_UNRESOLVED',
        message: `evidence-cycle source for "${sourcePath}" requires exactly one cycle directory under ${evidenceDir}, found ${cycles.length}`,
        hint: `${unresolvedHint}；用一个 cycle 地址限定本次指定对象`,
      });
    }
    return cycles[0].name;
  }
  if (kind === 'git-exact-ref' || kind === 'git-exact-refs') {
    const rel = descriptor.path;
    if (typeof rel !== 'string' || rel.length === 0 || CONTROL_RE.test(rel) || path.isAbsolute(rel) || rel.split('/').includes('..')) {
      throw toolRefusal({ code: 'DERIVE.SOURCE_UNRESOLVED', message: `git-exact-ref source for "${sourcePath}" requires a non-empty root-relative path`, hint: unresolvedHint });
    }
    const ref = descriptor.ref ?? 'HEAD';
    const commit = gitAt(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], `ref ${JSON.stringify(ref)}`);
    if (!SHA1_RE.test(commit)) {
      throw toolRefusal({ code: 'DERIVE.SOURCE_UNRESOLVED', message: `git-exact-ref source for "${sourcePath}" did not resolve ${JSON.stringify(ref)} to exactly one commit`, hint: unresolvedHint });
    }
    let bytes;
    try {
      bytes = execFileSync('git', ['-C', root, 'show', `${commit}:${rel}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      throw toolRefusal({ code: 'DERIVE.SOURCE_UNRESOLVED', message: `git-exact-ref source for "${sourcePath}" cannot read ${rel} at ${commit} (${error instanceof Error ? error.message : String(error)})`, hint: unresolvedHint });
    }
    const exact = { ref: commit, path: rel, sha256: createHash('sha256').update(bytes).digest('hex') };
    return kind === 'git-exact-ref' ? exact : [exact];
  }
  if (kind === 'git-diff-paths') {
    const base = gitAt(root, ['rev-parse', '--verify', '--quiet', `${descriptor.base}^{commit}`], `base ref ${JSON.stringify(descriptor.base)}`);
    const ref = gitAt(root, ['rev-parse', '--verify', '--quiet', `${descriptor.ref}^{commit}`], `ref ${JSON.stringify(descriptor.ref)}`);
    if (!SHA1_RE.test(base) || !SHA1_RE.test(ref)) {
      throw toolRefusal({ code: 'DERIVE.SOURCE_UNRESOLVED', message: `git-diff-paths source for "${sourcePath}" did not resolve both refs to commits`, hint: unresolvedHint });
    }
    let output;
    try {
      output = execFileSync(
        'git',
        ['-C', root, 'diff', '--name-only', '--no-renames', '-z', base, ref],
        { encoding: 'utf8' },
      );
    } catch (error) {
      throw toolRefusal({ code: 'DERIVE.SOURCE_UNRESOLVED', message: `git-diff-paths source for "${sourcePath}" cannot read the diff (${error instanceof Error ? error.message : String(error)})`, hint: unresolvedHint });
    }
    const paths = output.split('\u0000').filter((entry) => entry.length > 0);
    if (paths.length === 0) {
      throw toolRefusal({ code: 'DERIVE.SOURCE_UNRESOLVED', message: `git-diff-paths source for "${sourcePath}" finds no changed path`, hint: unresolvedHint });
    }
    return paths;
  }
  throw new ToolFault(`unhandled source kind ${kind}`);
}

// ---------------------------------------------------------------------------
// Entry addressing (catalog identity; no second entry table).
// ---------------------------------------------------------------------------

function entryById(runtime, entryId) {
  const step = runtime.catalog.STAGE_SEQUENCE_STEPS.find((candidate) => candidate.id === entryId);
  if (step === undefined) {
    throw toolRefusal({
      code: 'DERIVE.ENTRY_UNRESOLVED',
      message: `unknown catalog entry ${JSON.stringify(entryId)} (catalog step set: ${runtime.catalog.STAGE_SEQUENCE_STEPS.map((s) => s.id).join(', ')})`,
      hint: '用 catalog 的现有条目身份寻址；不要发明条目',
    });
  }
  return step;
}

function resolveStep(runtime, { entryId, surface, kind }) {
  if (entryId !== undefined) {
    const step = entryById(runtime, entryId);
    if (surface !== undefined || kind !== undefined) {
      const declaredSurface = step.shape.pointer === 'shape-query' ? step.shape.surface : undefined;
      const declaredKind = step.shape.pointer === 'shape-query' ? step.shape.kind : undefined;
      if (
        (surface !== undefined && surface !== declaredSurface) ||
        (kind !== undefined && kind !== declaredKind)
      ) {
        throw toolRefusal({
          code: 'DERIVE.ENTRY_UNRESOLVED',
          message: `catalog entry ${JSON.stringify(entryId)} addresses ${JSON.stringify(declaredSurface)} / ${JSON.stringify(declaredKind)}, not the requested ${JSON.stringify(surface)} / ${JSON.stringify(kind)}`,
          hint: '按条目身份与 (surface, kind) 双向一致寻址；不要改写条目形状',
        });
      }
    }
    return step;
  }
  if (surface === undefined || kind === undefined) {
    throw toolRefusal({
      code: 'DERIVE.ENTRY_UNRESOLVED',
      message: 'derivation requires either --entry <catalog step> or --surface <surface> --kind <kind>',
      hint: `catalog step set: ${runtime.catalog.STAGE_SEQUENCE_STEPS.map((s) => s.id).join(', ')}`,
    });
  }
  const matches = runtime.catalog.STAGE_SEQUENCE_STEPS.filter(
    (step) => step.shape.pointer === 'shape-query' && step.shape.surface === surface && step.shape.kind === kind,
  ).map((step) => step.id);
  if (matches.length === 0) {
    throw toolRefusal({
      code: 'DERIVE.ENTRY_UNRESOLVED',
      message: `no catalog entry addresses the (surface, kind) pair ${JSON.stringify(surface)} / ${JSON.stringify(kind)}`,
      hint: '请求派生以 catalog 的现有条目为范围；只读其它形状查询不属于本工具的请求构造面',
    });
  }
  if (matches.length > 1) {
    throw toolRefusal({
      code: 'DERIVE.ENTRY_AMBIGUOUS',
      message: `(surface, kind) ${JSON.stringify(surface)} / ${JSON.stringify(kind)} is addressed by more than one catalog entry: ${matches.join(', ')}`,
      hint: '用 --entry 指定已知条目身份；禁止按顺序选一个',
    });
  }
  return entryById(runtime, matches[0]);
}

/**
 * The CLOSED CLI address of one catalog entry, read from the entry's OWN
 * `operation` declaration and cross-checked against the shape pointer. A drift
 * here is a refusal, never a guessed address.
 */
function stepAddress(step) {
  if (step.shape.pointer === 'entry-declaration') {
    if (step.operation !== 'node scripts/stage-archive.mjs') {
      throw toolRefusal({
        code: 'DERIVE.ENTRY_ADDRESS_DRIFT',
        message: `entry-declaration step ${JSON.stringify(step.id)} names operation ${JSON.stringify(step.operation)}; the tool-layer archive entry is node scripts/stage-archive.mjs`,
        hint: '按 catalog 的现有 entry-declaration 符号寻址；不要新增工具层入口',
      });
    }
    return { face: 'entry' };
  }
  const match = /^proofloop ([^ ]+) ([^ ]+)$/u.exec(step.operation);
  if (match === null) {
    throw toolRefusal({
      code: 'DERIVE.ENTRY_ADDRESS_DRIFT',
      message: `catalog step ${JSON.stringify(step.id)} names a non-CLI operation ${JSON.stringify(step.operation)}`,
      hint: 'CLI 地址必须由 catalog 的 operation 声明派生',
    });
  }
  const [, domain, operation] = match;
  const face =
    step.shape.pointer === 'shape-query'
      ? SURFACE_DOMAIN[step.shape.surface]
      : step.shape.pointer === 'owner-declaration'
        ? (step.shape.declaration.startsWith('worktree') ? 'worktree' : step.shape.declaration.startsWith('integration') ? 'integration' : undefined)
        : undefined;
  if (face === undefined) {
    throw toolRefusal({
      code: 'DERIVE.ENTRY_ADDRESS_DRIFT',
      message: `catalog step ${JSON.stringify(step.id)} addresses an unknown shape pointer ${JSON.stringify(step.shape.pointer)}`,
      hint: '请求派生只覆盖 catalog 已声明的三种形状指针',
    });
  }
  if (domain !== face || !['boundary', 'integration', 'worktree', 'mes', 'evidence', 'envelope', 'wol'].includes(domain)) {
    throw toolRefusal({
      code: 'DERIVE.ENTRY_ADDRESS_DRIFT',
      message: `catalog step ${JSON.stringify(step.id)} declares domain ${JSON.stringify(domain)} for a ${JSON.stringify(face)} face`,
      hint: 'surface ↔ CLI domain 必须由既有 owner 声明一致导出',
    });
  }
  return { face, domain, operation };
}

/** The owner-fixed request values the addressed entry alone decides. */
function entryFixedValues(runtime, step, address) {
  if (address.face === 'entry') return { values: {}, excludedPaths: new Set() };
  if (address.face === 'worktree' || address.face === 'integration') {
    return {
      values: { domain: address.domain, operation: address.operation },
      excludedPaths: new Set(['request-root.domain', 'request-root.operation']),
    };
  }
  const surface = step.shape.surface;
  const kind = step.shape.kind;
  if (surface === 'mes-materialize') {
    return {
      values: { domain: address.domain, operation: address.operation, event_kind: kind },
      excludedPaths: new Set(['request-root.domain', 'request-root.operation', 'request-root.event_kind']),
    };
  }
  if (surface === 'evidence-publish') {
    return {
      values: { domain: address.domain, operation: address.operation, family: kind },
      excludedPaths: new Set(['request-root.domain', 'request-root.operation', 'request-root.family']),
    };
  }
  if (surface === 'boundary-close') {
    return {
      values: { domain: address.domain, operation: address.operation, boundary_type: kind },
      excludedPaths: new Set(['request-root.domain', 'request-root.operation', 'request-root.boundary_type']),
    };
  }
  if (surface === 'envelope') {
    return {
      values: { domain: address.domain, operation: address.operation, kind },
      excludedPaths: new Set(['request-root.domain', 'request-root.operation', 'request-root.kind']),
    };
  }
  if (surface === 'wol') {
    const eventKind = runtime.wol.deriveWolEventKind(kind);
    if (eventKind === undefined) {
      throw toolRefusal({
        code: 'DERIVE.ENTRY_ADDRESS_DRIFT',
        message: `wol kind ${JSON.stringify(kind)} declares no derived semantic event`,
        hint: 'cleanup 的 event_kind 由 operation 唯一决定（owner: wol.ts）',
      });
    }
    return {
      values: { domain: address.domain, operation: address.operation, event_kind: eventKind },
      excludedPaths: new Set(['request-root.domain', 'request-root.operation', 'request-root.event_kind']),
    };
  }
  throw new ToolFault(`unhandled surface ${surface}`);
}

// ---------------------------------------------------------------------------
// Shape model (owner declared layers / fields / enums at call time).
// ---------------------------------------------------------------------------

function shapeModelOf(runtime, step) {
  if (step.shape.pointer !== 'shape-query') {
    const resolved = runtime.catalog.resolveStepShape(step);
    if (!resolved.ok) {
      throw toolRefusal({ code: resolved.code, message: resolved.message, hint: '形状指针无法解析；先修正 owner 声明' });
    }
    return {
      pointer: step.shape.pointer,
      layers: [
        {
          layer: 'request-root',
          fields: resolved.fields.map((name) => ({ name, presence: 'conditional' })),
          unknown_fields_allowed: false,
        },
      ],
    };
  }
  const described = runtime.shape.describeShape(step.shape.surface, step.shape.kind);
  if (!described.ok) {
    throw toolRefusal({ code: described.code, message: described.message, hint: '形状查询拒绝；先核对 (surface, kind)' });
  }
  return { pointer: 'shape-query', layers: described.description.layers, description: described.description };
}

function findField(fields, name) {
  return fields.find((field) => field.name === name);
}

function matchesNested(field, name) {
  const nested = field.nested_fields ?? field.element_fields;
  if (nested === undefined) return undefined;
  return findField(nested, name);
}

function pathParts(valuePath) {
  const parts = valuePath.split('.');
  if (parts.length < 2) return undefined;
  return parts;
}

/** The request-object path of one context value path (`<layer>.<field>...`). */
function requestPathParts(valuePath) {
  const parts = pathParts(valuePath);
  if (parts === undefined) return undefined;
  if (parts[0] === 'request-root') {
    if (parts.length < 2) return undefined;
    return parts.slice(1);
  }
  if (parts[0] === 'binding' || parts[0] === 'payload') {
    if (parts.length < 2) return undefined;
    return parts;
  }
  return undefined;
}

/**
 * Walk one layer's declared fields against its assembled object: unknown keys,
 * declared requiredness, declared forbiddenness, declared enum closures and
 * declared nested closed members. Owner-declared presence functions stay
 * `conditional` (the owner validator decides those).
 */
function conformanceFindings(container, fields, layerName) {
  const findings = [];
  const prefix = layerName === 'request-root' ? '' : layerName;
  const pathOf = (name) => (prefix.length === 0 ? name : `${prefix}.${name}`);
  if (!isPlainObject(container)) {
    return [{ path: prefix.length === 0 ? '(root)' : prefix, message: `${layerName} must be a closed object` }];
  }
  for (const key of Object.keys(container)) {
    const field = findField(fields, key);
    if (field === undefined) {
      findings.push({
        path: pathOf(key),
        message: `unknown field ${JSON.stringify(pathOf(key))} in ${layerName} (closed set: ${fields.map((entry) => entry.name).join(', ')})`,
      });
      continue;
    }
    checkDeclaredField(field, container[key], pathOf(key), findings);
  }
  for (const field of fields) {
    if (field.presence === 'required' && container[field.name] === undefined) {
      findings.push({ path: pathOf(field.name), message: `${pathOf(field.name)} is declared required by the owner shape but is missing` });
    }
    if (field.presence === 'forbidden' && container[field.name] !== undefined) {
      findings.push({ path: pathOf(field.name), message: `${pathOf(field.name)} is declared forbidden by the owner shape for this kind` });
    }
  }
  return findings;
}

function checkDeclaredField(field, value, pathName, findings) {
  if (field.presence === 'forbidden') {
    findings.push({ path: pathName, message: `${pathName} is declared forbidden by the owner shape for this kind` });
    return;
  }
  if (field.enum_values !== undefined) {
    if (typeof value !== 'string' || !field.enum_values.includes(value)) {
      findings.push({
        path: pathName,
        message: `${pathName} must be one of the declared enum closure ${field.enum_values.join(' | ')}, received ${JSON.stringify(value)}`,
      });
    }
  }
  if (field.nested_fields !== undefined && isPlainObject(value)) {
    const nestedPrefix = pathName;
    for (const key of Object.keys(value)) {
      const nested = findField(field.nested_fields, key);
      if (nested === undefined) {
        findings.push({
          path: `${nestedPrefix}.${key}`,
          message: `unknown field ${JSON.stringify(`${nestedPrefix}.${key}`)} in closed member set (${field.nested_fields.map((entry) => entry.name).join(', ')})`,
        });
        continue;
      }
      checkDeclaredField(nested, value[key], `${nestedPrefix}.${key}`, findings);
    }
    for (const nested of field.nested_fields) {
      if (nested.presence === 'required' && value[nested.name] === undefined) {
        findings.push({ path: `${nestedPrefix}.${nested.name}`, message: `${nestedPrefix}.${nested.name} is declared required by the owner shape but is missing` });
      }
    }
  }
  if (field.element_fields !== undefined && Array.isArray(value)) {
    value.forEach((element, index) => {
      if (!isPlainObject(element)) {
        findings.push({ path: `${pathName}[${index}]`, message: `${pathName}[${index}] must be a closed object` });
        return;
      }
      const elementPrefix = `${pathName}[${index}]`;
      for (const key of Object.keys(element)) {
        const nested = findField(field.element_fields, key);
        if (nested === undefined) {
          findings.push({
            path: `${elementPrefix}.${key}`,
            message: `unknown field ${JSON.stringify(`${elementPrefix}.${key}`)} in closed element set (${field.element_fields.map((entry) => entry.name).join(', ')})`,
          });
          continue;
        }
        checkDeclaredField(nested, element[key], `${elementPrefix}.${key}`, findings);
      }
      for (const nested of field.element_fields) {
        if (nested.presence === 'required' && element[nested.name] === undefined) {
          findings.push({ path: `${elementPrefix}.${nested.name}`, message: `${elementPrefix}.${nested.name} is declared required by the owner shape but is missing` });
        }
      }
    });
  }
}

function closedSetsOf(layers) {
  return layers.map((layer) => ({
    layer: layer.layer,
    fields: layer.fields.map((field) => field.name),
  }));
}

function enumClosuresOf(layers) {
  const closures = [];
  const walk = (fields, prefix) => {
    for (const field of fields) {
      const pathName = prefix.length === 0 ? field.name : `${prefix}.${field.name}`;
      if (field.enum_values !== undefined) closures.push({ path: pathName, values: field.enum_values });
      if (field.nested_fields !== undefined) walk(field.nested_fields, pathName);
      if (field.element_fields !== undefined) walk(field.element_fields, `${pathName}[]`);
    }
  };
  for (const layer of layers) walk(layer.fields, layer.layer === 'request-root' ? '' : layer.layer);
  return closures;
}

/** The request container of one shape layer (the CLI request layout). */
function layerContainer(request, layerName) {
  if (layerName === 'request-root') return request;
  if (layerName === 'binding') return request.binding;
  if (layerName === 'payload') return request.payload;
  return undefined;
}

function ensureContainer(request, layerName) {
  if (layerName === 'request-root') return request;
  if (layerName === 'binding' || layerName === 'payload') {
    if (!isPlainObject(request[layerName])) request[layerName] = {};
    return request[layerName];
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Assembly from the caller's declared values (author / source).
// ---------------------------------------------------------------------------

function contextValuesOf(context) {
  if (context === undefined || context === null) return {};
  if (!isPlainObject(context)) {
    throw toolRefusal({ code: 'DERIVE.CONTEXT_INVALID', message: 'context must be a closed object { "values": {...} }', hint: '按工具声明提供 values；不要添加未声明字段' });
  }
  const extra = Object.keys(context).filter((key) => key !== 'values');
  if (extra.length > 0) {
    throw toolRefusal({
      code: 'DERIVE.CONTEXT_INVALID',
      message: `context carries unknown field(s) ${extra.map((key) => JSON.stringify(key)).join(', ')} (closed context shape: values)`,
      hint: 'context 是工具级输入，不属于任何 owner 请求 schema',
    });
  }
  const values = context.values ?? {};
  if (!isPlainObject(values)) {
    throw toolRefusal({ code: 'DERIVE.CONTEXT_INVALID', message: 'context.values must be a closed object', hint: '每个字段路径映射一个 { source } 或 { author } 声明' });
  }
  return values;
}

function assembleRequest(runtime, root, step, model, address, context) {
  const declaredValues = contextValuesOf(context);
  const fixed = entryFixedValues(runtime, step, address);
  const request = isPlainObject(fixed.values) ? { ...fixed.values } : {};
  const declaredPaths = Object.keys(declaredValues);
  for (const outer of declaredPaths) {
    for (const inner of declaredPaths) {
      if (outer === inner) continue;
      if (inner.startsWith(`${outer}.`) || outer.startsWith(`${inner}.`)) {
        throw toolRefusal({
          code: 'DERIVE.CONTEXT_INVALID',
          message: `context declarations ${JSON.stringify(outer)} and ${JSON.stringify(inner)} overlap (a value and one of its members are declared twice)`,
          hint: '同一值只声明一次：要么声明整个对象来源，要么逐成员声明，不要同时给出',
        });
      }
    }
  }

  for (const valuePath of declaredPaths) {
    if (valuePath === 'request-root.binding' || valuePath === 'request-root.payload') {
      throw toolRefusal({
        code: 'DERIVE.CONTEXT_INVALID',
        message: `context path ${JSON.stringify(valuePath)} addresses a request container; use the layer form ${JSON.stringify(valuePath.replace('request-root.', '')) + '.*'}`,
        hint: `该值属于 ${valuePath.split('.')[1]} 层，按 <layer>.<owner field> 声明`,
      });
    }
    if (fixed.excludedPaths.has(valuePath)) {
      throw toolRefusal({
        code: 'DERIVE.CONTEXT_INVALID',
        message: `field ${JSON.stringify(valuePath)} is fixed by the addressed catalog entry and must not be supplied`,
        hint: '条目身份（domain / operation / kind）由 catalog 声明派生，不进入上下文值',
      });
    }
    const parts = pathParts(valuePath);
    const layer = parts === undefined ? undefined : model.layers.find((entry) => entry.layer === parts[0]);
    if (layer === undefined) {
      throw toolRefusal({
        code: 'DERIVE.CONTEXT_INVALID',
        message: `context path ${JSON.stringify(valuePath)} does not address a declared layer (layer axis: ${model.layers.map((entry) => entry.layer).join(', ')})`,
        hint: '值路径 = <layer>.<owner field>[.<declared member>...]',
      });
    }
    const field = findField(layer.fields, parts[1]);
    if (field === undefined) {
      throw toolRefusal({
        code: 'DERIVE.CONTEXT_INVALID',
        message: `context path ${JSON.stringify(valuePath)} addresses an unknown ${layer.layer} field; closed set: ${layer.fields.map((entry) => entry.name).join(', ')}`,
        hint: '从该层的 owner 闭集中选择字段；不要新增 second field list',
      });
    }
    let current = field;
    for (const member of parts.slice(2)) {
      const nested = matchesNested(current, member);
      if (nested === undefined) {
        throw toolRefusal({
          code: 'DERIVE.CONTEXT_INVALID',
          message: `context path ${JSON.stringify(valuePath)} addresses a member the owner does not declare on ${JSON.stringify(parts.slice(0, -1).join('.'))}`,
          hint: '嵌套成员必须来自该字段的 owner 声明闭集',
        });
      }
      current = nested;
    }
    if (current.handoff !== undefined && current.handoff.delivery === 'gap') {
      throw toolRefusal({
        code: 'DERIVE.VALUE_GAP',
        message: `field ${JSON.stringify(valuePath)} is an owner-declared VALUE GAP (no attribution is declared); it is never filled`,
        hint: '该字段由 owner 声明为 gap：不要发明值来源，按 owner 声明处理',
      });
    }
    const entry = declaredValues[valuePath];
    if (!isPlainObject(entry)) {
      throw toolRefusal({
        code: 'DERIVE.CONTEXT_INVALID',
        message: `context value ${JSON.stringify(valuePath)} must declare { source } or { author }`,
        hint: '每个值只声明一个来源：source（独立来源）或 author（真实作者内容）',
      });
    }
    const keys = Object.keys(entry);
    if (keys.length !== 1 || (keys[0] !== 'source' && keys[0] !== 'author')) {
      throw toolRefusal({
        code: 'DERIVE.CONTEXT_INVALID',
        message: `context value ${JSON.stringify(valuePath)} must declare exactly one of { source } or { author }, received ${keys.map((key) => JSON.stringify(key)).join(', ') || '<none>'}`,
        hint: 'source 与 author 互斥；不要同时给出',
      });
    }
    if (keys[0] === 'author' && SOURCE_REQUIRED_PATHS.includes(valuePath)) {
      throw toolRefusal({
        code: 'DERIVE.SOURCE_REQUIRED',
        message: `value ${JSON.stringify(valuePath)} is a call-time identity and must bind an independent source, not an author value`,
        hint: '改用 { "source": { ... } }；陈旧快照 / 无来源必须判红（Plan S110-A 绑定闭合）',
      });
    }
    const value = keys[0] === 'author' ? entry.author : resolveSource(root, entry.source, valuePath);
    writeValue(request, ensureContainer(request, layer.layer), parts.slice(1), value, valuePath);
  }
  return request;
}

function writeValue(request, container, fieldParts, value, valuePath) {
  if (container === undefined) {
    throw toolRefusal({ code: 'DERIVE.CONTEXT_INVALID', message: `layer of ${JSON.stringify(valuePath)} is not a request container`, hint: '该 surface 无此请求层' });
  }
  let cursor = container;
  for (let index = 0; index < fieldParts.length - 1; index += 1) {
    const key = fieldParts[index];
    if (!isPlainObject(cursor[key])) cursor[key] = {};
    cursor = cursor[key];
  }
  const last = fieldParts[fieldParts.length - 1];
  cursor[last] = value;
}

// ---------------------------------------------------------------------------
// Same-source validation (root parser + owner collectors + entry identity).
// ---------------------------------------------------------------------------

function getPath(object, parts) {
  let cursor = object;
  for (const key of parts) {
    if (!isPlainObject(cursor) || cursor[key] === undefined) return { found: false };
    cursor = cursor[key];
  }
  return { found: true, value: cursor };
}

function deepEqual(left, right) {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((value, index) => deepEqual(value, right[index]));
  }
  if (isPlainObject(left) || isPlainObject(right)) {
    if (!isPlainObject(left) || !isPlainObject(right)) return false;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && deepEqual(left[key], right[key]));
  }
  return false;
}

/**
 * The exact differing VALUE PATHS between an independently re-read source
 * value and the request's value: every leaf that drifted is named at its own
 * owner path (`binding.git_basis.head`, `basis[0].ref`, …), never collapsed
 * into one parent finding. A missing / extra member is named at the member
 * path; a parent value that is not an object is named at the parent path.
 */
function sourceDifferenceFindings(basePath, expected, actual) {
  if (deepEqual(expected, actual)) return [];
  if (isPlainObject(expected) && isPlainObject(actual)) {
    const findings = [];
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    for (const key of keys) findings.push(...sourceDifferenceFindings(`${basePath}.${key}`, expected[key], actual[key]));
    return findings;
  }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const findings = [];
    const length = Math.max(expected.length, actual.length);
    for (let index = 0; index < length; index += 1) {
      findings.push(...sourceDifferenceFindings(`${basePath}[${index}]`, expected[index], actual[index]));
    }
    return findings;
  }
  return [{ path: basePath, expected, actual }];
}

function entryIdentityFindings(runtime, step, address, request) {
  const findings = [];
  const push = (field, expected) => {
    if (request[field] !== expected) {
      findings.push({
        code: 'DERIVE.ENTRY_IDENTITY_MISMATCH',
        path: `request-root.${field}`,
        message: `request field ${JSON.stringify(field)} = ${JSON.stringify(request[field])} does not equal the addressed catalog entry's ${JSON.stringify(expected)}`,
      });
    }
  };
  if (address.face === 'entry') return findings;
  push('domain', address.domain);
  push('operation', address.operation);
  if (step.shape.pointer !== 'shape-query') return findings;
  if (step.shape.surface === 'mes-materialize') push('event_kind', step.shape.kind);
  if (step.shape.surface === 'wol') {
    // The forward event kind is the OWNER-derived one (cleanup).
    const derived = runtime.wol.deriveWolEventKind(step.shape.kind);
    if (request.event_kind !== derived) {
      findings.push({
        code: 'DERIVE.ENTRY_IDENTITY_MISMATCH',
        path: 'request-root.event_kind',
        message: `request field "event_kind" = ${JSON.stringify(request.event_kind)} does not equal the operation-derived ${JSON.stringify(derived)}`,
      });
    }
  }
  if (step.shape.surface === 'evidence-publish') push('family', step.shape.kind);
  if (step.shape.surface === 'boundary-close') push('boundary_type', step.shape.kind);
  if (step.shape.surface === 'envelope') push('kind', step.shape.kind);
  return findings;
}

/**
 * The same-source validation of ONE derived request. Every owner layer keeps
 * its OWN code / text / order; this function only ORDERs them and returns them.
 */
function validateCore(runtime, root, step, address, model, face, request, context) {
  const ownerFindings = [];
  const shapeFindings = [];
  const identityFindings = entryIdentityFindings(runtime, step, address, request);
  const declaredValues = contextValuesOf(context);

  // 1. EVERY caller-declared source binding is re-read at THIS call's time;
  //    a value whose declared source moved (or whose request value drifted from
  //    its source) is refused instead of being accepted as a stale output.
  const sourceChecks = [];
  const sourceRequired = [];
  const checkedSourcePaths = new Set();
  for (const [valuePath, declared] of Object.entries(declaredValues)) {
    if (!isPlainObject(declared) || !isPlainObject(declared.source)) continue;
    const parts = requestPathParts(valuePath);
    if (parts === undefined) continue;
    const current = resolveSource(root, declared.source, valuePath);
    const present = getPath(request, parts);
    checkedSourcePaths.add(valuePath);
    if (!present.found) {
      sourceChecks.push({
        code: 'DERIVE.SOURCE_MISMATCH',
        path: valuePath,
        message: `${valuePath} declares a ${declared.source.kind} source binding but the request carries no such value`,
      });
      continue;
    }
    for (const difference of sourceDifferenceFindings(valuePath, current, present.value)) {
      sourceChecks.push({
        code: 'DERIVE.SOURCE_MISMATCH',
        path: difference.path,
        message: `${difference.path} = ${JSON.stringify(difference.actual)} does not equal the current independent source ${declared.source.kind} value ${JSON.stringify(difference.expected)}`,
      });
    }
  }
  for (const valuePath of SOURCE_REQUIRED_PATHS) {
    if (checkedSourcePaths.has(valuePath)) continue;
    const parts = requestPathParts(valuePath);
    if (parts === undefined) continue;
    const present = getPath(request, parts);
    if (!present.found) continue;
    sourceRequired.push({
      code: 'DERIVE.SOURCE_REQUIRED',
      path: valuePath,
      message: `${valuePath} is a call-time identity present in the request but carries no independent source binding`,
    });
  }

  // 2. The shape query's own closure / presence / enum / nested declarations.
  for (const layer of model.layers) {
    const container = layerContainer(request, layer.layer);
    if (container === undefined) {
      shapeFindings.push({ path: layer.layer, message: `request carries no ${layer.layer} container` });
      continue;
    }
    for (const finding of conformanceFindings(container, layer.fields, layer.layer)) shapeFindings.push(finding);
  }

  // 3. The owner's own pre-write validators, in each owner's existing order.
  const parsed = face === 'entry'
    ? undefined
    : runtime.common.parseClosedRequestObject(request, address.domain, address.operation);
  if (parsed !== undefined) {
    for (const finding of parsed.findings) ownerFindings.push({ code: finding.code, message: finding.message });
  }
  const rootRejected = new Set(parsed === undefined ? [] : parsed.rejectedFields);

  const command = { domain: address.domain ?? null, operation: address.operation ?? null };
  try {
    if (face === 'entry') {
      runtime.archive.validateStageArchiveCommandRequest(request);
    } else if (face === 'envelope') {
      // The registry entry the command uses is the ONE family schema executor:
      // presence first, then the same-source construct/validate pair.
      const envelopeCli = require('../packages/runtime/dist/cli/proofloop-envelope.js');
      for (const finding of envelopeCli.collectEnvelopePresenceFindings(command, request)) {
        ownerFindings.push({ code: finding.code, message: finding.message });
      }
      if (typeof request.kind === 'string' && isPlainObject(request.payload)) {
        for (const finding of envelopeCli.collectEnvelopePayloadFindings(command, request)) {
          ownerFindings.push({ code: finding.code, message: finding.message });
        }
      }
    } else if (face === 'mes-materialize' || face === 'wol') {
      const collector = runtime.cli.REQUEST_SHAPE_COLLECTORS[address.domain];
      if (typeof collector === 'function') {
        for (const finding of collector({
          root,
          command,
          request: parsed.request,
          record: request,
          alreadyRejected: false,
          rootRejectedFields: rootRejected,
        })) {
          ownerFindings.push({ code: finding.code, message: finding.message });
        }
      }
      if (face === 'wol') {
        // The shell forwards its two owner layers verbatim; the same validator
        // the call runs answers for the forwarded request object, and the MES
        // half keeps the cleanup family's own payload/binding owners.
        const forwarded = {};
        for (const key of runtime.wol.WOL_REQUEST_KEYS_BY_OPERATION[address.operation]) {
          if (request[key] !== undefined) forwarded[key] = request[key];
        }
        for (const finding of runtime.wol.collectWolRequestShapeFindings(address.operation, forwarded, { skipFields: rootRejected })) {
          ownerFindings.push({
            code: finding.code === 'request-invalid' ? 'WOL.REQUEST_INVALID' : 'WOL.OPERATION_UNKNOWN',
            message: finding.message,
          });
        }
        const eventKind = runtime.wol.deriveWolEventKind(address.operation);
        if (eventKind !== undefined) {
          const resolved = runtime.mes.resolveMesEventShapeEntry(eventKind);
          if (resolved.ok) {
            if (isPlainObject(request.payload)) {
              for (const finding of runtime.mes.collectMesPayloadShapeFindings(resolved.entry, request.payload)) {
                ownerFindings.push({ code: finding.code, message: finding.message });
              }
            }
            for (const finding of runtime.mes.collectMesBindingShapeFindings(request.binding ?? {}, eventKind)) {
              ownerFindings.push({ code: finding.code, message: finding.message });
            }
          } else {
            for (const finding of resolved.findings) ownerFindings.push({ code: finding.code, message: finding.message });
          }
        }
      }
    } else if (face === 'evidence-publish') {
      for (const finding of runtime.cli.REQUEST_SHAPE_COLLECTORS.evidence({
        command,
        request: parsed.request,
        rootRejectedFields: rootRejected,
      })) {
        ownerFindings.push({ code: finding.code, message: finding.message });
      }
    } else if (face === 'boundary-close') {
      for (const finding of runtime.cli.REQUEST_SHAPE_COLLECTORS.boundary({ command, request: parsed.request })) {
        ownerFindings.push({ code: finding.code, message: finding.message });
      }
    } else if (face === 'worktree') {
      for (const finding of runtime.cli.REQUEST_SHAPE_COLLECTORS.worktree({
        command,
        request: parsed.request,
        rootRejectedFields: rootRejected,
      })) {
        ownerFindings.push({ code: finding.code, message: finding.message });
      }
    } else if (face === 'integration') {
      for (const finding of runtime.cli.REQUEST_SHAPE_COLLECTORS.integration({
        root,
        command,
        request: parsed.request,
        rootRejectedFields: rootRejected,
      })) {
        ownerFindings.push({ code: finding.code, message: finding.message });
      }
    }
  } catch (error) {
    if (error instanceof runtime.archive.StageArchiveCommandError) {
      ownerFindings.push({ code: error.code ?? 'STAGE_ARCHIVE_COMMAND.REQUEST_INVALID', message: error.message });
    } else {
      throw error;
    }
  }

  return { ownerFindings, shapeFindings, identityFindings, sourceChecks, sourceRequired, rejectedFields: parsed === undefined ? [] : parsed.rejectedFields };
}

function refusalOf({ step, model, surface, kind, outcome, extraHints }) {
  const first = outcome.ownerFindings[0] ?? outcome.sourceChecks[0] ?? outcome.sourceRequired[0] ?? outcome.identityFindings[0] ?? outcome.shapeFindings[0];
  const fieldPaths = new Set();
  if (first !== undefined && first.path !== undefined) fieldPaths.add(first.path);
  for (const finding of [...outcome.sourceChecks, ...outcome.sourceRequired, ...outcome.identityFindings, ...outcome.shapeFindings]) {
    if (finding.path !== undefined) fieldPaths.add(finding.path);
  }
  for (const field of outcome.rejectedFields ?? []) fieldPaths.add(`request-root.${field}`);
  const hints = [];
  if (outcome.sourceChecks.length > 0) hints.push('时间敏感值（source）与独立来源当前值不一致：旧输出不得复用，重新派生该值');
  if (outcome.sourceRequired.length > 0) hints.push('调用时身份必须绑定独立来源（source），不能以 author 直接填写');
  if (outcome.identityFindings.length > 0) hints.push('请求的 domain / operation / kind 由被寻址条目的 catalog 声明固定，不得改写');
  if (outcome.shapeFindings.length > 0) hints.push('按 closed 集合修正字段：删除闭集外键；required 补齐；enum 从 enum_values 取值');
  if (outcome.ownerFindings.length > 0) hints.push('owner 已拒绝（原 typed 族与字段路径保留）：按 closed 与 enum_values 同源修正后重新派生');
  if (extraHints !== undefined) hints.push(...extraHints);
  return {
    ok: false,
    code: first.code,
    message: first.message,
    surface,
    kind,
    entry: step === undefined ? undefined : step.id,
    owner: OWNER_POINTERS[surface] ?? [],
    findings: outcome.ownerFindings,
    shape_findings: outcome.shapeFindings,
    identity_findings: outcome.identityFindings,
    source_findings: [...outcome.sourceChecks, ...outcome.sourceRequired],
    fields: [...fieldPaths],
    closed: model === undefined ? [] : closedSetsOf(model.layers),
    enum_values: model === undefined ? [] : enumClosuresOf(model.layers),
    hint: hints.join('；'),
  };
}

// ---------------------------------------------------------------------------
// The two public derivation faces.
// ---------------------------------------------------------------------------

function faceOfStep(step, address) {
  return step.shape.pointer === 'shape-query' ? step.shape.surface : address.face;
}

function kindOfStep(step) {
  return step.shape.pointer === 'shape-query' ? step.shape.kind : step.shape.declaration;
}

/** Enrich an assembly-level refusal with the SAME closure / owner pointer. */
function enrichedRefusal(refusal, { step, model, face, kind }) {
  const enriched = { ...refusal };
  if (enriched.surface === undefined) enriched.surface = face;
  if (enriched.kind === undefined) enriched.kind = kind;
  if (enriched.entry === undefined && step !== undefined) enriched.entry = step.id;
  if (enriched.owner === undefined) enriched.owner = OWNER_POINTERS[face] ?? [];
  if (enriched.findings === undefined) enriched.findings = [];
  if (enriched.shape_findings === undefined) enriched.shape_findings = [];
  if (enriched.identity_findings === undefined) enriched.identity_findings = [];
  if (enriched.source_findings === undefined) enriched.source_findings = [];
  if (enriched.fields === undefined) enriched.fields = [];
  if (enriched.closed === undefined) enriched.closed = model === undefined ? [] : closedSetsOf(model.layers);
  if (enriched.enum_values === undefined) enriched.enum_values = model === undefined ? [] : enumClosuresOf(model.layers);
  return enriched;
}

function outcomeFailed(outcome) {
  return (
    outcome.ownerFindings.length > 0 ||
    outcome.shapeFindings.length > 0 ||
    outcome.identityFindings.length > 0 ||
    outcome.sourceChecks.length > 0 ||
    outcome.sourceRequired.length > 0
  );
}

/** Derive ONE request (or a typed refusal) from the catalog entry + context. */
export function deriveRequest({ root = process.cwd(), entryId, surface, kind, context } = {}) {
  const runtime = loadRuntime();
  let step;
  let address;
  let model;
  let face;
  let derivedKind;
  try {
    step = resolveStep(runtime, { entryId, surface, kind });
    address = stepAddress(step);
    model = shapeModelOf(runtime, step);
    face = faceOfStep(step, address);
    derivedKind = kindOfStep(step);
    const request = assembleRequest(runtime, root, step, model, address, context);
    const outcome = validateCore(runtime, root, step, address, model, face, request, context);
    if (outcomeFailed(outcome)) {
      throw new Refusal(refusalOf({ step, model, surface: face, kind: derivedKind, outcome }));
    }
    return {
      ok: true,
      entry: step.id,
      surface: face,
      kind: derivedKind,
      operation: address.operation,
      request,
    };
  } catch (error) {
    if (error instanceof Refusal) {
      return enrichedRefusal(error.refusal, { step, model, face: face ?? surface, kind: derivedKind ?? kind });
    }
    throw error;
  }
}

/** Re-validate ONE request against the SAME entry + re-read source bindings. */
export function validateDerivedRequest({ root = process.cwd(), entryId, surface, kind, request, context } = {}) {
  const runtime = loadRuntime();
  let step;
  let address;
  let model;
  let face;
  let derivedKind;
  try {
    step = resolveStep(runtime, { entryId, surface, kind });
    address = stepAddress(step);
    model = shapeModelOf(runtime, step);
    face = faceOfStep(step, address);
    derivedKind = kindOfStep(step);
    if (!isPlainObject(request)) {
      throw toolRefusal({ code: 'DERIVE.REQUEST_INVALID', message: 'request must be a closed JSON object', hint: '重新派生后再校验' });
    }
    const outcome = validateCore(runtime, root, step, address, model, face, request, context);
    if (outcomeFailed(outcome)) {
      throw new Refusal(refusalOf({ step, model, surface: face, kind: derivedKind, outcome }));
    }
    return { ok: true, entry: step.id, surface: face, kind: derivedKind, request };
  } catch (error) {
    if (error instanceof Refusal) {
      return enrichedRefusal(error.refusal, { step, model, face: face ?? surface, kind: derivedKind ?? kind });
    }
    throw error;
  }
}

/**
 * The read-only `workflow` pointer face: the EXISTING §3.1 row's READ pointer +
 * owner column, an EMPTY request layer axis, and no request construction.
 */
export function describeWorkflowPointer({ kind } = {}) {
  const runtime = loadRuntime();
  if (typeof kind !== 'string') {
    throw new ToolFault('workflow derivation requires --kind <WHEN key>');
  }
  const described = runtime.shape.describeShape('workflow', kind);
  if (!described.ok) {
    const rows = require('../packages/runtime/dist/mes/workflow-pointer-rows.js').WORKFLOW_POINTER_ROWS;
    return {
      ok: false,
      code: described.code,
      message: described.message,
      surface: 'workflow',
      kind,
      owner: [],
      findings: [],
      shape_findings: [],
      identity_findings: [],
      source_findings: [],
      fields: [],
      closed: [],
      enum_values: [],
      hint: `workflow WHEN 键闭集：${rows.map((row) => row.when).join(', ')}；该面只读，不构造请求`,
    };
  }
  return {
    ok: true,
    surface: 'workflow',
    kind,
    layers: [],
    pointer: described.description.pointer,
  };
}

// ---------------------------------------------------------------------------
// CLI.
// ---------------------------------------------------------------------------

function usageError(message) {
  return new ToolFault(`usage: node scripts/derive-request.mjs [--entry <id>] [--surface <surface> --kind <kind>] ` +
    `[--context <file>] [--root <dir>] [--validate <request.json>] — ${message}`);
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) throw usageError(`unexpected argument ${JSON.stringify(token)}`);
    const name = token.slice(2);
    if (!['entry', 'surface', 'kind', 'context', 'root', 'validate'].includes(name)) {
      throw usageError(`unknown option ${token}`);
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw usageError(`option ${token} requires a value`);
    options[name] = value;
    index += 1;
  }
  return options;
}

function readJsonFile(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw usageError(`${label} is not readable JSON: ${file} (${error instanceof Error ? error.message : String(error)})`);
  }
}

export function main(argv) {
  const options = parseArgs(argv);
  const root = path.resolve(options.root ?? process.cwd());
  if (options.surface === 'workflow') {
    const result = describeWorkflowPointer({ kind: options.kind });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 2;
  }
  const context = options.context === undefined ? undefined : readJsonFile(options.context, 'context');
  if (options.validate !== undefined) {
    const request = readJsonFile(options.validate, 'request');
    const result = validateDerivedRequest({
      root,
      entryId: options.entry,
      surface: options.surface,
      kind: options.kind,
      request,
      context,
    });
    process.stdout.write(`${JSON.stringify(result.ok ? { ok: true, entry: result.entry, surface: result.surface, kind: result.kind } : result, null, 2)}\n`);
    return result.ok ? 0 : 2;
  }
  const result = deriveRequest({
    root,
    entryId: options.entry,
    surface: options.surface,
    kind: options.kind,
    context,
  });
  process.stdout.write(`${JSON.stringify(result.ok ? result.request : result, null, 2)}\n`);
  return result.ok ? 0 : 2;
}

const invokedPath = process.argv[1] === undefined ? undefined : pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedPath !== undefined && invokedPath === import.meta.url) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (error instanceof ToolFault) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    } else {
      process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
  }
}
