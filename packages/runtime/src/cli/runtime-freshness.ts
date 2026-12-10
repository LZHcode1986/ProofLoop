/**
 * Runtime Freshness Preflight (DEV-04 / S22-A-T01, PO-S22-A-01).
 *
 * The public CLI must never silently execute a build whose compiled outputs are
 * older than the sources they were produced from: a normal local
 * "source edited, rebuild forgotten" edit would otherwise run stale product code
 * while still reporting current facts.
 *
 * Boundaries — each one is a hard constraint, not a preference:
 *  - SCOPE: only the Runtime/Kernel packages whose code this process executes.
 *  - LOCATION: both package roots are derived from THIS compiled module's own
 *    location (`__dirname` = `<package>/dist/cli`), never from `process.cwd()`
 *    and never from a caller-supplied root or environment variable — the check
 *    follows the artifact being executed, so a CLI started from an unrelated
 *    directory (or with `--project-root` / `PROOFLOOP_ROOT` pointing elsewhere)
 *    is still checked, and no caller can bypass it.
 *  - PER-FILE MAPPING: every source input `src/<...>/<name>.ts` is compared with
 *    ITS OWN build output `dist/<...>/<name>.js`; "some file in `dist` is newer"
 *    never masks another stale module.
 *  - FAIL CLOSED: a missing input tree, a missing output, a NON-REGULAR
 *    input/output (symlink, FIFO, socket, device, directory) or any inspection
 *    error (readdir/lstat) is a refusal — never "fresh". Inspection uses
 *    `lstat`, so a link is reported as a link and is NEVER followed: pointing
 *    an artifact at fresher-looking bytes cannot make a build look current.
 *  - NO SIDE EFFECT: this module never builds, never writes, keeps no state and
 *    owns no second authority; it only reads file metadata.
 *
 * Never over-claimed: the criterion is the ordinary local file mtime. It proves
 * the normal "source edited after the last build" case. It does NOT claim to
 * detect deliberately backdated timestamps, a build produced from different
 * content with a newer timestamp, or arbitrary artifact tampering.
 *
 * Conservative by direction: an mtime change WITHOUT a content change (e.g. a
 * touch / a checkout of identical bytes) can cause a false refusal. That is the
 * safe direction (never "fresh" by accident) and it is resolved by a forced
 * rebuild — the preflight itself never builds.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

/** The single public finding code of a refused freshness preflight. */
export const RUNTIME_STALE_DIST_CODE = 'RUNTIME.STALE_DIST';

/** The source extension the TypeScript build (`tsc -b`) compiles. */
const SOURCE_EXTENSION = '.ts';
/** The executable artifact `tsc -b` emits for each source input. */
const OUTPUT_EXTENSION = '.js';
/**
 * The ONE expression of the supported build command in this module
 * (`tech-spec/architecture.md#5`): every hint below references it, so the
 * command can never drift into a second spelling here. It is already a FORCED
 * build (`--force`), which is exactly what resolves an mtime-only change the
 * incremental build would report as up to date.
 */
const SUPPORTED_BUILD_COMMAND = 'npx tsc -b --force packages/kernel packages/runtime';
/** The hint the refusal carries (the preflight itself NEVER builds). */
const REBUILD_HINT = `run \`${SUPPORTED_BUILD_COMMAND}\``;
/** The extra note for an mtime-only change: the supported command above is
 * already forced, so a rerun rewrites the outputs (the CLI still never does). */
const MTIME_ONLY_NOTE = 'the supported build is already forced, so a rerun rewrites the outputs';
/** The hint for a NON-REGULAR artifact: a rebuild alone does not fix a link or
 * a special file, and the preflight never inspects through one. */
const NON_REGULAR_OUTPUT_HINT =
  'a non-regular artifact is never treated as fresh and is not fixed by a rebuild: remove the link/special file and build a real output (the preflight never follows symlinks)';
/** The hint for a NON-REGULAR source input. */
const NON_REGULAR_INPUT_HINT =
  'a source input must be a real file — the preflight never inspects through a link or a special file: replace it with the real source file';

const RUNTIME_PACKAGE_ROOT = path.resolve(__dirname, '..', '..');
const KERNEL_PACKAGE_ROOT = path.join(path.dirname(RUNTIME_PACKAGE_ROOT), 'kernel');

export interface RuntimeFreshnessCheck {
  /** True when every executed source input is not newer than its own output. */
  readonly fresh: boolean;
  /** The refusal finding code (always {@link RUNTIME_STALE_DIST_CODE}). */
  readonly code: string;
  /** One-line explanation; names the exact input/output pair that failed. */
  readonly message: string;
}

export interface FreshnessPackageRoot {
  /** Package label used in the refusal message (`runtime` / `kernel`). */
  readonly label: string;
  /** Absolute package root derived from the executing artifact. */
  readonly root: string;
}

/**
 * The packages whose code this process executes, derived from the executing
 * build artifact only. Exported for the CLI's own diagnostics/tests; it is
 * never taken from a caller.
 */
export function executedPackageRoots(): readonly FreshnessPackageRoot[] {
  return [
    { label: 'runtime', root: RUNTIME_PACKAGE_ROOT },
    { label: 'kernel', root: KERNEL_PACKAGE_ROOT },
  ];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function freshCheck(): RuntimeFreshnessCheck {
  return {
    fresh: true,
    code: RUNTIME_STALE_DIST_CODE,
    message: 'the executing Runtime/Kernel build is current with its sources',
  };
}

function staleCheck(reason: string): RuntimeFreshnessCheck {
  return {
    fresh: false,
    code: RUNTIME_STALE_DIST_CODE,
    message: `runtime freshness preflight refused the command: ${reason}`,
  };
}

/**
 * Name the inspected node's kind for a diagnosable refusal. The preflight uses
 * `lstat`, so a symlink is reported as a symlink (never followed).
 */
function describeFileKind(stats: fs.Stats): string {
  if (stats.isSymbolicLink()) return 'a symbolic link, not a regular file';
  if (stats.isDirectory()) return 'a directory, not a regular file';
  if (stats.isFIFO()) return 'a FIFO, not a regular file';
  if (stats.isSocket()) return 'a socket, not a regular file';
  if (stats.isCharacterDevice()) return 'a character device, not a regular file';
  if (stats.isBlockDevice()) return 'a block device, not a regular file';
  return 'not a regular file';
}

/**
 * Every source input under `<package>/src`, as sorted `/`-joined relative paths.
 *
 * Declaration-only inputs (`*.d.ts`) emit no executable artifact, are not part
 * of the executed module graph and therefore have no per-file output to compare.
 * `readdirSync` failures propagate to the caller, which fails closed.
 */
function collectSourceInputs(srcDir: string): readonly string[] {
  const inputs: string[] = [];
  const walk = (absoluteDir: string, relativeDir: string): void => {
    const entries = fs
      .readdirSync(absoluteDir, { withFileTypes: true })
      .slice()
      .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      const childRelative = relativeDir.length === 0 ? entry.name : `${relativeDir}/${entry.name}`;
      const childAbsolute = path.join(absoluteDir, entry.name);
      if (entry.isDirectory()) {
        walk(childAbsolute, childRelative);
        continue;
      }
      if (!childRelative.endsWith(SOURCE_EXTENSION) || childRelative.endsWith('.d.ts')) continue;
      inputs.push(childRelative);
    }
  };
  walk(srcDir, '');
  return inputs;
}

/**
 * Inspect one executed package. Returns `null` when every source input is
 * covered by an output that is at least as new as the input; otherwise the
 * refusal reason.
 */
function inspectPackage(packageRoot: FreshnessPackageRoot): string | null {
  const srcDir = path.join(packageRoot.root, 'src');
  const distDir = path.join(packageRoot.root, 'dist');

  let inputs: readonly string[];
  try {
    inputs = collectSourceInputs(srcDir);
  } catch (error) {
    return `${packageRoot.label} source tree cannot be inspected: ${srcDir}: ${errorMessage(error)}`;
  }
  if (inputs.length === 0) {
    return `${packageRoot.label} source tree carries no TypeScript input: ${srcDir}`;
  }

  for (const relative of inputs) {
    const sourcePath = path.join(srcDir, relative);
    let source: fs.Stats;
    try {
      source = fs.lstatSync(sourcePath);
    } catch (error) {
      return `${packageRoot.label} source input cannot be inspected: src/${relative}: ${errorMessage(error)}`;
    }
    if (!source.isFile()) {
      return `${packageRoot.label} source input src/${relative} is ${describeFileKind(source)} — ${NON_REGULAR_INPUT_HINT}`;
    }

    const outputRelative = `${relative.slice(0, -SOURCE_EXTENSION.length)}${OUTPUT_EXTENSION}`;
    const outputPath = path.join(distDir, outputRelative);
    let output: fs.Stats;
    try {
      output = fs.lstatSync(outputPath);
    } catch (error) {
      return (
        `${packageRoot.label} build output is missing or unreadable: dist/${outputRelative} ` +
        `(built from src/${relative}): ${errorMessage(error)} — ${REBUILD_HINT}`
      );
    }
    if (!output.isFile()) {
      return (
        `${packageRoot.label} build output dist/${outputRelative} is ${describeFileKind(output)} ` +
        `— ${NON_REGULAR_OUTPUT_HINT}`
      );
    }
    if (output.mtimeMs < source.mtimeMs) {
      return (
        `${packageRoot.label} build output dist/${outputRelative} is older than its source src/${relative} ` +
        `(output ${new Date(output.mtimeMs).toISOString()} < source ${new Date(source.mtimeMs).toISOString()}) ` +
        `— ${REBUILD_HINT}; if that build reports the project up to date (mtime-only change), ${MTIME_ONLY_NOTE}`
      );
    }
  }
  return null;
}

/**
 * The single freshness gate of the public CLI entry. Read-only and
 * deterministic; a refusal never reads request input, resolves a project root
 * or writes anything.
 */
export function checkRuntimeFreshness(): RuntimeFreshnessCheck {
  for (const packageRoot of executedPackageRoots()) {
    const reason = inspectPackage(packageRoot);
    if (reason !== null) return staleCheck(reason);
  }
  return freshCheck();
}
