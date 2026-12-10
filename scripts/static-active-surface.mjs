// scripts/static-active-surface.mjs
//
// # PO: PO-S73-A-07, PO-S77-B-01, PO-S77-B-02, PO-S77-B-05
//
// The ONE enumeration owner of the "active surface" a static acceptance leg
// scans. Owner of the obligation: `tech-spec/contracts.md` §6.0 (B4: a structure
// change and the static leg that probes it ship in the same batch) and
// `tech-spec/acceptance.md#/entities/STATIC-59`; the defect this closes is the
// S71 static leg that went green on a TRACKED-only enumeration while the real
// pending worktree carried an untracked new source file.
//
// Why a shared module instead of a local helper: `git ls-files` answers "what is
// committed", NOT "what is in the tree I am about to integrate". An untracked
// new source file is a blind spot of every tracked-only scan, and a scan that
// cannot see it reports a false green — the failure mode STATIC-59 is about.
// The surface is therefore
//
//     tracked (git ls-files)  ∪  untracked-but-not-ignored
//     (git ls-files --others --exclude-standard)
//
// restricted to the mandated scan roots / root files and minus the generated
// build outputs (which are never hand-written active source).
//
// The enumeration is READ-ONLY: two Git reads, no write, no checkout, no index
// touch. It is parameterised by the repository root so an isolated fixture repo
// can prove the same behaviour without touching the project tree.

/** The mandated active-source scope. */
export const STATIC_SCAN_ROOTS = Object.freeze([
  '.agents/contracts/brain/',
  '.agents/skills/',
  '.pi/',
  '.opencode/',
  'packages/',
]);

/** Root-level project entry points (scripts / host entry pointers). */
export const STATIC_SCAN_ROOT_FILES = Object.freeze(['package.json', 'AGENTS.md']);

/** Generated build outputs — derived from the scanned sources, never active source. */
export const STATIC_BUILD_OUTPUT = Object.freeze([
  /^packages\/[^/]+\/dist\//,
  /^packages\/runtime\/test-dist\//,
  /\/node_modules\//,
  /^node_modules\//,
]);

/** Is this repo-relative path inside the mandated active surface? */
export function isActiveSurfacePath(relative) {
  if (typeof relative !== 'string' || relative.length === 0) return false;
  if (STATIC_BUILD_OUTPUT.some((pattern) => pattern.test(relative))) return false;
  if (STATIC_SCAN_ROOT_FILES.includes(relative)) return true;
  return STATIC_SCAN_ROOTS.some((root) => relative.startsWith(root));
}

const normalize = (raw) =>
  raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

/**
 * Enumerate the active surface of one Git repository.
 *
 * @param {{ readonly repoRoot: string, readonly git: (args: readonly string[]) => string }} options
 *   `git` runs one read-only Git command in `repoRoot` and returns stdout.
 * @returns {{ tracked: string[], untracked: string[], files: string[], untrackedOutsideSurface: string[] }}
 *   `files` is the UNION the scan executes (tracked first, untracked additions
 *   appended in enumeration order); `untrackedOutsideSurface` is reported so a
 *   caller can state what the surface deliberately excludes (it is never used to
 *   hide an in-surface file).
 */
export function enumerateActiveSurface({ repoRoot, git }) {
  if (typeof repoRoot !== 'string' || repoRoot.length === 0) {
    throw new Error('enumerateActiveSurface requires a repository root');
  }
  if (typeof git !== 'function') {
    throw new Error('enumerateActiveSurface requires the read-only git runner');
  }
  const tracked = normalize(git(['ls-files']));
  const untrackedAll = normalize(git(['ls-files', '--others', '--exclude-standard']));
  const trackedSurface = tracked.filter(isActiveSurfacePath);
  const untrackedSurface = untrackedAll.filter(isActiveSurfacePath);
  const untrackedOutsideSurface = untrackedAll.filter((relative) => !isActiveSurfacePath(relative));
  const seen = new Set(trackedSurface);
  const files = [...trackedSurface];
  for (const relative of untrackedSurface) {
    if (seen.has(relative)) continue;
    seen.add(relative);
    files.push(relative);
  }
  return { tracked: trackedSurface, untracked: untrackedSurface, files, untrackedOutsideSurface };
}

/**
 * The DEFECT shape, kept as an executable counter-example: the tracked-only
 * enumeration every earlier static leg used. It is deliberately the wrong
 * question ("what is committed") and exists so a leg can show, on an isolated
 * fixture, that a violation in an untracked new source file passes it — the
 * false green the untracked leg of `enumerateActiveSurface` closes.
 */
export function enumerateTrackedOnly({ repoRoot, git }) {
  if (typeof repoRoot !== 'string' || repoRoot.length === 0) {
    throw new Error('enumerateTrackedOnly requires a repository root');
  }
  return normalize(git(['ls-files'])).filter(isActiveSurfacePath);
}

// ---------------------------------------------------------------------------
// 交付制品面：活跃（在办 / 未接纳 Stage）vs 历史（已接纳 Stage、归档）
// ---------------------------------------------------------------------------
// 规范来源：`tech-spec/contracts.md#6.0`「路径迁移『零旧路径命中』的两类扫描面」。
// 活跃面 = 当前 Authority 面 + 实现与验证 + canonical active Map + **在办（未接纳）
// Stage 的制品**；历史面 = `delivery/archive/**` 与**已接纳 Stage 的 plan 与正式证据
// 单元（无论是否已迁入归档）**——后者保留原字节、不计命中、不被 entity-ref 腿当作
// 当前引用。
//
// 为什么需要在这里声明一次分类，而不是让每条腿各自决定：把整块
// `delivery/stages/**` 排除掉就能让任何腿变绿，而这正好是 §6.0 明确禁止的收窄方式
// （`delivery/stages/**` 里同时住着在办 Stage 的活跃制品）。因此分类只有这一个
// owner，且是 **fail-closed** 的：分类依据只能是同一快照内可重读的事实（canonical
// active Map、合法 cycle terminal、Stage 自己的正式 Review 单元）。依据缺失、损坏、
// 冲突或出现无法归类的 Stage 目录时，调用方必须失败，而不是把未知目录默认归入
// 任一侧；人工维护的「在办清单」不再存在（H7 缺陷形态）。

/** 唯一 canonical active Map（当前世代的 Stage 计划事实面）。 */
export const CANONICAL_ACTIVE_MAP = 'delivery/project-stage-map.md';

/** Stage 制品根与历史归档根。 */
export const DELIVERY_STAGES_ROOT = 'delivery/stages/';
export const DELIVERY_ARCHIVE_ROOT = 'delivery/archive/';

/**
 * 受控 Evidence 的两类可重读接纳依据（同一只读快照内读取，不做 Git 读、不写）：
 *
 *  - `delivery/evidence/<cycle>/project-ready/<unit>.json`：该 cycle 的
 *    project-ready terminal。合法 terminal 的 `basis` 精确列出它覆盖的 Stage
 *    plan ref（commit + path + sha256），且每个覆盖 Stage 都有同名的 result /
 *    verification 关系；无法验证的 terminal 是分类缺口，绝不当成「历史」。
 *  - `delivery/stages/<stage>/evidence/<cycle>/review/<unit>.json`：Stage 的
 *    正式 Review 单元。存在 `stage` fact 即三轴 PASS 接纳；存在 `finding`
 *    fact 即未接纳（FINDINGS/BLOCKED），属于活跃面的在办事实。
 *
 * 分类只使用这两类事实 + canonical active Map，不存在人工维护的在办清单：
 * 一个 Stage 完成接纳（Review PASS 或合法 terminal 覆盖）后无需改源码即可从
 * 活跃面切到历史面。
 */
export const DELIVERY_EVIDENCE_ROOT = 'delivery/evidence/';

const TERMINAL_UNIT_RE = /^delivery\/evidence\/([A-Za-z0-9._-]+)\/project-ready\/([a-z0-9-]+)\.json$/;
const REVIEW_UNIT_RE = /^delivery\/stages\/(S\d+)\/evidence\/([A-Za-z0-9._-]+)\/review\/([a-z0-9-]+)\.json$/;
const STAGE_PLAN_REF_RE = /^delivery\/stages\/(S\d+)\/plan\.md$/;
const COMMIT_RE = /^[a-f0-9]{40}$/;
const DIGEST_RE = /^[a-f0-9]{64}$/;

const CLASSIFICATION_GAP = 'UNCLASSIFIED_STAGE_ARTIFACTS';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse ONE unit from the snapshot bytes; a read/parse failure is a gap. */
function unitJson(read, relative) {
  const text = read(relative);
  if (typeof text !== 'string' || text.length === 0) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A published unit's provenance names the unit itself (the closed published shape). */
function provenanceNamesItself(unit, relative) {
  const refs = isRecord(unit.provenance) ? unit.provenance.source_refs : undefined;
  return Array.isArray(refs) && refs.includes(relative);
}

function reportGap(problems, detail) {
  problems.push({ code: CLASSIFICATION_GAP, detail });
}

/**
 * Verify ONE cycle terminal unit and return its covered Stages (or the reason it
 * cannot be verified). A terminal is only a classification basis when its own
 * bytes prove the closed project-ready shape: family/subject identity, the
 * project_ready fact, exact Stage plan basis entries, and the paired result /
 * verification relation of EVERY covered Stage.
 */
function readCycleTerminal(relative, unit) {
  const match = TERMINAL_UNIT_RE.exec(relative);
  if (match === null) return undefined;
  const cycle = match[1];
  const problemOf = (problem) => ({ cycle, problem });
  if (!isRecord(unit) || unit.family !== 'terminal') {
    return problemOf(`family is ${JSON.stringify(isRecord(unit) ? unit.family : undefined)}, not "terminal"`);
  }
  const subject = unit.subject;
  if (!isRecord(subject) || subject.kind !== 'delivery' || subject.delivery_cycle_id !== cycle) {
    return problemOf('subject is not the delivery cycle of its own path');
  }
  if (!Array.isArray(unit.facts) || !unit.facts.some((fact) => isRecord(fact) && fact.fact_kind === 'project_ready')) {
    return problemOf('no project_ready fact');
  }
  if (!Array.isArray(unit.basis) || unit.basis.length === 0) return problemOf('no basis entries');
  const stages = [];
  for (const entry of unit.basis) {
    if (
      !isRecord(entry) ||
      !COMMIT_RE.test(String(entry.ref)) ||
      !DIGEST_RE.test(String(entry.sha256)) ||
      typeof entry.path !== 'string'
    ) {
      return problemOf('a basis entry is not an exact {ref, path, sha256} Stage plan ref');
    }
    const plan = STAGE_PLAN_REF_RE.exec(entry.path);
    if (plan === null) return problemOf(`basis path ${JSON.stringify(entry.path)} is not a Stage plan`);
    stages.push(plan[1]);
  }
  if (new Set(stages).size !== stages.length) return problemOf('duplicate Stage basis entries');
  if (!Array.isArray(unit.relations)) return problemOf('no relations');
  const results = new Set();
  const verifications = new Set();
  for (const relation of unit.relations) {
    if (!isRecord(relation)) continue;
    if (relation.kind === 'terminal-stage-result') results.add(relation.source_ref);
    if (relation.kind === 'terminal-stage-verification') verifications.add(relation.source_ref);
  }
  const uncovered = stages.filter((stage) => !results.has(stage) || !verifications.has(stage));
  if (uncovered.length > 0) return problemOf(`Stage coverage mismatch for ${uncovered.join(', ')}`);
  if (!provenanceNamesItself(unit, relative)) return problemOf('provenance does not name this unit');
  return { cycle, stages };
}

/**
 * Collect the readable acceptance facts of ONE snapshot:
 *  - `accepted`: Stages with a formal PASS Review unit;
 *  - `findings`: Stages with a formal non-PASS Review unit (in-progress fact);
 *  - `terminalStages`: Stages covered by at least ONE verifiable legal cycle
 *    terminal.
 * Every unreadable / malformed / conflicting unit is reported as a gap instead
 * of being silently classified.
 */
function collectAcceptanceFacts({ paths, read, problems }) {
  const accepted = new Set();
  const findings = new Set();
  const terminalStages = new Set();
  for (const relative of paths) {
    if (typeof relative !== 'string' || relative.length === 0) continue;
    if (TERMINAL_UNIT_RE.test(relative)) {
      const unit = unitJson(read, relative);
      const terminal = unit === undefined ? { problem: 'not readable JSON' } : readCycleTerminal(relative, unit);
      if (terminal === undefined) continue;
      if (terminal.problem !== undefined) {
        reportGap(problems, `unverifiable cycle terminal ${relative}: ${terminal.problem}`);
        continue;
      }
      for (const stage of terminal.stages) terminalStages.add(stage);
      continue;
    }
    const review = REVIEW_UNIT_RE.exec(relative);
    if (review === null) continue;
    const [, stage, cycle] = review;
    const unit = unitJson(read, relative);
    if (!isRecord(unit) || unit.family !== 'review') {
      reportGap(problems, `unreadable Review unit ${relative}: not a review JSON object`);
      continue;
    }
    const subject = unit.subject;
    if (!isRecord(subject) || subject.kind !== 'stage' || subject.stage_id !== stage || subject.delivery_cycle_id !== cycle) {
      reportGap(problems, `unreadable Review unit ${relative}: subject is not the Stage/cycle of its own path`);
      continue;
    }
    if (!Array.isArray(unit.facts)) {
      reportGap(problems, `unreadable Review unit ${relative}: no facts`);
      continue;
    }
    const pass = unit.facts.filter((fact) => isRecord(fact) && fact.fact_kind === 'stage').length;
    const finding = unit.facts.filter((fact) => isRecord(fact) && fact.fact_kind === 'finding').length;
    if (pass + finding !== 1) {
      reportGap(problems, `unreadable Review unit ${relative}: expected exactly ONE stage (PASS) or finding (non-PASS) fact`);
      continue;
    }
    if (!provenanceNamesItself(unit, relative)) {
      reportGap(problems, `unreadable Review unit ${relative}: provenance does not name this unit`);
      continue;
    }
    if (pass === 1) accepted.add(stage);
    else findings.add(stage);
  }
  return { accepted, findings, terminalStages };
}

/** 从 canonical active Map 的表格行读取 planned Stage 集合（`| Sxx | … |`）。 */
export function mapStageIds(mapText) {
  if (typeof mapText !== 'string' || mapText.length === 0) return [];
  const ids = [];
  for (const line of mapText.split('\n')) {
    const match = line.match(/^\|\s*(S\d+)\s*\|/);
    if (match) ids.push(match[1]);
  }
  return [...new Set(ids)];
}

/**
 * 把交付制品分成活跃面 / 历史面，并报告分类依据问题。
 *
 * 判定只使用同一快照内可重读的事实（**没有**人工在办清单）：
 *  - 有正式 Review PASS 单元、或被合法 cycle terminal 覆盖的 Stage ⇒ 历史面；
 *  - canonical Map 仍在、该 Stage 是 Map 的 planned Stage（或携带正式非 PASS
 *    Review 这一在办事实）而尚无接纳依据 ⇒ 活跃面；
 *  - 其余形态（Map 缺席且无合法 terminal / Review PASS 证明其历史、Map 未登记
 *    且无接纳依据、依据单元损坏或冲突）⇒ 分类缺口，调用方必须失败。
 *
 * @param {{ readonly paths: readonly string[], readonly read: (relative: string) => (string | null) }} snapshot
 *   一个只读快照（Git ref 或实际工作树）：全部 repo-relative 路径 + 读取器。
 * @returns {{
 *   active: string[], historical: string[], problems: { code: string, detail: string }[],
 *   inProgressStages: string[], acceptedStages: string[]
 * }}
 */
export function classifyDeliverySurface({ paths, read }) {
  if (!Array.isArray(paths)) throw new Error('classifyDeliverySurface requires a path list');
  if (typeof read !== 'function') throw new Error('classifyDeliverySurface requires a reader');

  const problems = [];
  const mapText = read(CANONICAL_ACTIVE_MAP);
  const mapPresent = typeof mapText === 'string' && mapText.length > 0;
  const mapStages = mapPresent ? mapStageIds(mapText) : [];
  if (mapPresent && mapStages.length === 0) {
    reportGap(problems, `classification basis invalid: ${CANONICAL_ACTIVE_MAP} declares no planned Stage row`);
  }
  const { accepted, findings, terminalStages } = collectAcceptanceFacts({ paths, read, problems });

  const active = [];
  const historical = [];
  const inProgress = [];
  const acceptedStages = [];
  const stageDirs = new Map();
  for (const relative of paths) {
    if (typeof relative !== 'string' || relative.length === 0) continue;
    if (relative === CANONICAL_ACTIVE_MAP) {
      active.push(relative);
      continue;
    }
    if (relative.startsWith(DELIVERY_ARCHIVE_ROOT)) {
      historical.push(relative);
      continue;
    }
    if (!relative.startsWith(DELIVERY_STAGES_ROOT)) continue;
    const stage = relative.slice(DELIVERY_STAGES_ROOT.length).split('/')[0];
    if (stage.length === 0) continue;
    if (!stageDirs.has(stage)) stageDirs.set(stage, []);
    stageDirs.get(stage).push(relative);
  }

  for (const [stage, files] of [...stageDirs].sort(([a], [b]) => a.localeCompare(b))) {
    const hasAcceptanceFact = accepted.has(stage) || terminalStages.has(stage);
    if (hasAcceptanceFact) {
      acceptedStages.push(stage);
      historical.push(...files);
      continue;
    }
    const planned = mapStages.includes(stage);
    if (mapPresent && (planned || findings.has(stage))) {
      inProgress.push(stage);
      active.push(...files);
      continue;
    }
    const reason = mapPresent
      ? `is not a Stage of ${CANONICAL_ACTIVE_MAP} and carries no verifiable acceptance source (Review PASS unit / legal cycle terminal)`
      : `${CANONICAL_ACTIVE_MAP} is absent and no verifiable legal cycle terminal or Review PASS unit proves it historical`;
    reportGap(problems, `unclassified Stage artifacts: ${DELIVERY_STAGES_ROOT}${stage}/ (${files.length} file(s)) ${reason}`);
  }

  return {
    active: active.sort(),
    historical: historical.sort(),
    problems,
    inProgressStages: inProgress.sort(),
    acceptedStages: acceptedStages.sort(),
  };
}
