/**
 * proofloop-common.ts — shared helpers for the public proofloop CLI seam.
 *
 * Provides the closed domain/operation registry, the canonical JSON result
 * envelope, the exit contract and the canonical trust root assertion.  This
 * module never writes Receipts/Manifest/Context/Evidence and never imports a
 * harness SDK (OpenCode/Pi/Claude); it only consumes Node built-ins and the
 * runtime's own root-bound helpers.
 *
 * CLI cutover (bootstrap unlock): every legacy business-control domain
 * (authority/plan/context/stage/review/project/doctor/gate/recovery/cutover)
 * and its handlers/routes were removed — no fallback/compatibility alias
 * remains.  Only the mechanical public plumbing lives here (root/assertion,
 * canonical envelope, closed argv/request base parsing) and the mechanical
 * deterministic Git boundary adapter (`boundary`).  The registry is still the
 * single closed command matrix — unknown domain/operation must fail closed
 * before any write or input read.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { canonicalPathWithinRoot } from '../path-guard';
import { readRootBoundFile } from '../vnext';
import { BOUNDARY_TYPES } from '../git-boundary';
import { EVIDENCE_FAMILY_KEYS } from '../evidence/flow-evidence';
import {
  collectEvidencePublishRequestShapeFindings,
  type EvidencePublishRequest,
} from '../evidence/flow-evidence-publish';
import { canonicalStringify } from '../canonical';
import { WOL_OPERATIONS, WOL_REQUEST_KEYS_BY_OPERATION } from '../wol';

// ============================================================
// Version / schema
// ============================================================

export const PROOFLOOP_CLI_SCHEMA_VERSION = 2;

/**
 * Runtime package version, read from `packages/runtime/package.json` so the
 * built dist CLI and the source tests report the same value.
 */
function readRuntimeVersion(): string {
  try {
    const pkgPath = path.join(__dirname, '..', '..', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' && pkg.version.length > 0 ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

export const PROOFLOOP_RUNTIME_VERSION: string = readRuntimeVersion();

/** Environment variable that may carry the explicit trust root. */
export const PROOFLOOP_ROOT_ENV = 'PROOFLOOP_ROOT';

// ============================================================
// Exit contract
// ============================================================

export const CLI_EXIT = {
  /** 0 = command completed / accepted / read-ready. */
  OK: 0,
  /** 1 = usage / schema / runtime failure, no-write. */
  USAGE: 1,
  /** 2 = structured blocked / refused / no-write. */
  BLOCKED: 2,
} as const;

// ============================================================
// Closed domain/operation registry (closed command matrix)
// ============================================================

export const CANONICAL_DOMAINS = [
  // CLI cutover: the remaining domains are the mechanical deterministic
  // Git boundary adapter, the dedicated mechanical Integration adapter, the
  // mechanical Git worktree seam (create/list/remove), the mechanical MES
  // persistence adapter (`mes materialize`; high-level semantic events only —
  // never routing, dispatch or next action) plus its request-free infrastructure
  // initialization (`mes init`; S115-A-T01 — no operational fact, no route), the
  // WOL cross-owner coordination
  // shell (`wol cleanup|stage-rotation`; two-phase, two-column — never a next
  // action, never a route) and the controlled Flow Evidence mechanical entry
  // (`evidence publish|read`; the ONLY public entry that can
  // select the controlled `evidence-publish` purpose — public `boundary close`
  // can never choose that purpose or a destination).
  'boundary',
  'integration',
  'worktree',
  'mes',
  'evidence',
  'envelope',
  // (S57-B-T02 / contracts §1.1) the read-only CLI shape visibility query
  // face: ONE closed domain with ONE `query` operation. It renders the closed
  // shape of a `(surface, kind)` pair from the surface owner constants only —
  // no MES/Git/file access, no route, no next action, no dispatch.
  'shape',
  // (S61-A-T01 / contracts §1.2 `wol-coordination-contract`; runtime.md
  // `public-mechanical-cli` target registration) the WOL cross-owner
  // coordination shell: exactly TWO operations, `cleanup` and `stage-rotation`.
  // Each operation forwards the EXISTING owner closed sets verbatim (the
  // `execute.git_cleanup` semantic event / the controlled archive request) and
  // reports its own two-column outcome — no third operation, no generic
  // dispatcher, no operation-registration extension point.
  'wol',
  // (S94-A-T01 / contracts §1.9; runtime.md `public-mechanical-cli`) the two
  // read-only queries Brain uses to pick up the current work item and the Stage
  // readiness answer are DECLARED here so the closed registry — not a prose list
  // — is what makes them discoverable. Both are bare top-level entries (no
  // `<operation>`), so their registry `operations` stay EMPTY: the empty list
  // means "no subcommand", never a dispatch rule (the generic dispatcher still
  // requires exactly `<domain> <operation>`; each bare command keeps its own
  // explicit read-only branch BEFORE that check).
  'work-item',
  'stage-readiness',
] as const;

export type CanonicalDomain = (typeof CANONICAL_DOMAINS)[number];

export interface DomainRegistryEntry {
  readonly domain: CanonicalDomain;
  readonly operations: readonly string[];
}

export const DOMAIN_REGISTRY: Readonly<Record<CanonicalDomain, DomainRegistryEntry>> = {
  boundary: { domain: 'boundary', operations: ['close'] },
  integration: { domain: 'integration', operations: ['apply'] },
  // (S95-C-T01 / PO-S95-C-02, PO-S95-C-03; contracts §4.7「同 lane 重建」) ONE
  // more readable operation: the controlled rebuild of a conflicting candidate
  // INSIDE its original canonical lane. It is a worktree operation (not a second
  // integration entry): the raw `git rebase`/`reset` sequence is unreachable
  // outside this sealed seam.
  worktree: { domain: 'worktree', operations: ['create', 'list', 'remove', 'rebuild'] },
  // (S115-A-T01 / contracts §2.2.1 `mes-init-cli-contract`; ADR-099) `mes`
  // exposes exactly TWO operations: the low-level materialization primitive and
  // the request-free infrastructure initialization. `init` is NOT a semantic
  // event kind and never enters the event validator — it only calls the ONE
  // initialization implementation (`initializeMes`) after the generic root
  // resolution and the EMPTY request-root check. The former Stage-transition
  // operation stays retired: its kinds are unknown operations here (typed
  // refusal before any request input / state read), never a fallback to a
  // second dispatcher.
  mes: { domain: 'mes', operations: ['materialize', 'init'] },
  evidence: { domain: 'evidence', operations: ['publish', 'read'] },
  envelope: { domain: 'envelope', operations: ['construct', 'validate'] },
  // Read-only shape visibility query (S57-B-T02): one operation, no mutation.
  shape: { domain: 'shape', operations: ['query'] },
  // WOL cross-owner coordination shell (S61-A-T01): the closed operation set is
  // the ONE owner constant `WOL_OPERATIONS` — no second copy lives here.
  wol: { domain: 'wol', operations: [...WOL_OPERATIONS] },
  // S94-A-T01: the two read-only queries are declared (discoverable) and own
  // ZERO operations. The empty `operations` array records that neither command
  // has a subcommand; it is NOT an extension point and never routes anything.
  'work-item': { domain: 'work-item', operations: [] },
  'stage-readiness': { domain: 'stage-readiness', operations: [] },
};

export function isCanonicalDomain(value: string): value is CanonicalDomain {
  return (CANONICAL_DOMAINS as readonly string[]).includes(value);
}

export function isCanonicalOperation(domain: CanonicalDomain, operation: string): boolean {
  return DOMAIN_REGISTRY[domain].operations.includes(operation);
}

// ============================================================
// Canonical CLI result envelope
// ============================================================

export interface CliCommand {
  readonly domain: string | null;
  readonly operation: string | null;
}

export interface CliFinding {
  readonly code: string;
  readonly message: string;
  /**
   * (claim-3 / PO-S11-A-11 + contracts §9.1) Optional ACTUAL Git/evidence
   * state captured at an in-transaction publish failure — head / staged
   * index / worktree dirty set / published unit paths. Carried on the public
   * typed persistence outcome so the Brain-facing result can distinguish a
   * zero-write refusal from a failure that preserved partial worktree/index
   * material (never a retry/reset/stash, never "rolled back").
   */
  readonly state_report?: {
    readonly head: string;
    readonly index: readonly string[];
    readonly worktree: readonly string[];
    readonly published: readonly string[];
  };
}

export interface CliRef {
  readonly ref: string;
  readonly digest: string;
}

export interface CliEnvelope {
  readonly schema_version: 2;
  readonly ok: boolean;
  readonly command: CliCommand;
  readonly result: unknown;
  readonly findings: readonly CliFinding[];
  readonly refs: readonly CliRef[];
  readonly runtime: {
    readonly version: string;
    readonly schema_version: number;
  };
}

function baseEnvelope(command: CliCommand): Omit<CliEnvelope, 'ok' | 'result' | 'findings'> {
  return {
    schema_version: PROOFLOOP_CLI_SCHEMA_VERSION,
    command,
    refs: [],
    runtime: {
      version: PROOFLOOP_RUNTIME_VERSION,
      schema_version: PROOFLOOP_CLI_SCHEMA_VERSION,
    },
  };
}

export function okEnvelope(command: CliCommand, result: unknown): CliEnvelope {
  return { ...baseEnvelope(command), ok: true, result, findings: [] };
}

export function errorEnvelope(
  command: CliCommand,
  code: string,
  message: string,
  stateReport?: CliFinding['state_report'],
): CliEnvelope {
  return {
    ...baseEnvelope(command),
    ok: false,
    result: null,
    findings: [
      {
        code,
        message,
        ...(stateReport !== undefined ? { state_report: stateReport } : {}),
      },
    ],
  };
}

/**
 * Reported typed outcome envelope: `ok: false` (the call did not convert) WHILE
 * the canonical `result` carries the faithful multi-column report of the same
 * call. Used by the WOL two-column outcome (`wol cleanup` / `wol stage-rotation`),
 * where a rejected column is
 * a typed no-write — the failure is never collapsed into a bare error and the
 * columns are never synthesised into a mixed state.
 */
export function outcomeEnvelope(
  command: CliCommand,
  result: unknown,
  code: string,
  message: string,
): CliEnvelope {
  return {
    ...baseEnvelope(command),
    ok: false,
    result,
    findings: [{ code, message }],
  };
}

// ============================================================
// Ordered rejection assembly (single owner of the CLI exit code)
// ============================================================

/**
 * (S94-E-T01 / PO-S94-E-01; contracts §1.1「同一对象报全」) The EXISTING CLI
 * rejection levels. `USAGE` (1) is the lower one; every other typed family the
 * mechanical CLI already emits (`RUNTIME.*`, `RESULT_*`, `MES.*`, ...) is the
 * blocked level (2).
 */
export type CliRejectionLevel = 'USAGE' | 'BLOCKED';

/**
 * The HIGHEST rejection level among the findings that actually enter the
 * response. An empty finding set is never a `USAGE`-only refusal: a refusal
 * always keeps the blocked level.
 */
export function cliRejectionLevel(findings: readonly CliFinding[]): CliRejectionLevel {
  if (findings.length === 0) return 'BLOCKED';
  return findings.every((finding) => finding.code === 'USAGE') ? 'USAGE' : 'BLOCKED';
}

/** The existing exit code of one rejection level. */
export function cliExitForRejectionLevel(level: CliRejectionLevel): number {
  return level === 'USAGE' ? CLI_EXIT.USAGE : CLI_EXIT.BLOCKED;
}

/**
 * The exit code of ONE emitted envelope — the single owner of that choice.
 * Success ⇒ 0; a refusal whose every finding is `USAGE` ⇒ 1; any other
 * refusal ⇒ 2 (the same mapping the dispatcher used per finding, applied once
 * to the assembled response).
 */
export function cliExitForEnvelope(envelope: CliEnvelope): number {
  return envelope.ok ? CLI_EXIT.OK : cliExitForRejectionLevel(cliRejectionLevel(envelope.findings));
}

export interface CliRejection {
  readonly envelope: CliEnvelope;
  readonly exitCode: number;
}

/**
 * (S94-E-T01 / PO-S94-E-01) Build ONE typed refusal from the ordered
 * layer findings of the SAME request object and pick its existing exit code by
 * the highest rejection level included. The layer order and each layer's
 * short-circuit condition belong to the collectors (request root first, then
 * the entry's own owner layers); this component only assembles the answer.
 */
export function assembleRejection(command: CliCommand, findings: readonly CliFinding[]): CliRejection {
  return {
    envelope: { ...baseEnvelope(command), ok: false, result: null, findings },
    exitCode: cliExitForRejectionLevel(cliRejectionLevel(findings)),
  };
}

/** True for a closed JSON object value (never an array / null / scalar). */
export function isClosedJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Canonical JSON serialization now lives in the low-level seam
 * `../canonical` (S23-A-T01 / B1) so the Runtime core no longer depends on this
 * CLI module. The old public value API is preserved here unchanged — this is a
 * re-export of the single implementation, never a second copy.
 */
export { canonicalStringify };

/** stdout must carry exactly one canonical JSON envelope line. */
export function emitEnvelope(envelope: CliEnvelope): void {
  console.log(canonicalStringify(envelope));
}

/**
 * `--wire` stdout body (S43-B-T01 / PO-S43-B-01): exactly ONE canonical JSON
 * line carrying the SAME-source validated BARE packet — never the canonical
 * `CliEnvelope` result wrapper and never the `{kind,payload}` request wrapper.
 * The caller only reaches this after the packet was accepted by the closed
 * entry's own validate of the same kind.
 */
export function emitPacket(packet: unknown): void {
  console.log(canonicalStringify(packet));
}

// ============================================================
// Canonical trust root assertion
// ============================================================

export interface TrustRootResolution {
  readonly root: string;
  readonly source: 'explicit' | 'auto';
}

export class TrustRootError extends Error {
  readonly code: 'RUNTIME.PROJECT_ROOT_NOT_RESOLVED' | 'RUNTIME.PROJECT_ROOT_MISMATCH';
  constructor(
    code: 'RUNTIME.PROJECT_ROOT_NOT_RESOLVED' | 'RUNTIME.PROJECT_ROOT_MISMATCH',
    message: string,
  ) {
    super(message);
    this.name = 'TrustRootError';
    this.code = code;
  }
}

function hasMarkerDir(root: string, marker: string): boolean {
  const candidate = path.join(root, marker);
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Walk upward from `start` to the nearest ancestor carrying a `.proofloop`
 * or `.git` directory marker.  `process.cwd()` is never trusted by itself:
 * a canonical trust root must be anchored by an artifact/git marker or by an
 * explicit `--project-root` / `PROOFLOOP_ROOT`.
 */
function findProjectRootUpward(start: string): string | null {
  let current: string;
  try {
    current = fs.realpathSync(start);
  } catch {
    return null;
  }
  for (;;) {
    if (hasMarkerDir(current, '.proofloop') || hasMarkerDir(current, '.git')) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * Resolve a project root to its physical directory.  A root that is not an
 * existing directory is never accepted as a trust boundary.
 * (Inlined from the removed vnext-cli-support-vnext: mechanical root
 * assertion plumbing.)
 */
function resolveProjectRoot(projectRoot?: string): string {
  if (projectRoot !== undefined && (typeof projectRoot !== 'string' || projectRoot.length === 0)) {
    throw new Error('project-root must be a non-empty path');
  }
  const lexical = path.resolve(projectRoot ?? process.cwd());
  let stat: fs.Stats;
  try {
    stat = fs.statSync(lexical);
  } catch (error) {
    throw new Error(
      `project root is not readable: ${lexical} (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (!stat.isDirectory()) {
    throw new Error(`project root is not a directory: ${lexical}`);
  }
  const canonical = fs.realpathSync(lexical);
  return canonical;
}

/**
 * Resolve the canonical trust root:
 *  - explicit root (`--project-root` / `--root` flag or `PROOFLOOP_ROOT`
 *    env): must be an existing directory (realpath-canonicalized); when the
 *    cwd also auto-resolves to a different root, the explicit root fails
 *    closed (caller-provided project_root is a consistency assertion, never
 *    an override of the canonical root).
 *  - otherwise: nearest ancestor of cwd carrying `.proofloop` or `.git`.
 *  - no root resolvable → `TrustRootError` (fail closed; cwd alone is never
 *    an artifact trust root).
 */
export function resolveTrustRoot(
  options: { readonly explicitRoot?: string; readonly cwd?: string } = {},
): TrustRootResolution {
  const cwd = options.cwd ?? process.cwd();
  const autoRoot = findProjectRootUpward(cwd);
  if (options.explicitRoot !== undefined) {
    let canonical: string;
    try {
      canonical = resolveProjectRoot(options.explicitRoot);
    } catch (error) {
      throw new TrustRootError(
        'RUNTIME.PROJECT_ROOT_NOT_RESOLVED',
        `explicit project root is not a valid trust root: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (autoRoot !== null && autoRoot !== canonical) {
      throw new TrustRootError(
        'RUNTIME.PROJECT_ROOT_MISMATCH',
        `explicit project root "${canonical}" conflicts with the auto-resolved canonical trust root "${autoRoot}"`,
      );
    }
    return { root: canonical, source: 'explicit' };
  }
  if (autoRoot === null) {
    throw new TrustRootError(
      'RUNTIME.PROJECT_ROOT_NOT_RESOLVED',
      `cannot resolve a canonical trust root from cwd "${cwd}" (no .proofloop/.git marker found; pass --project-root or set ${PROOFLOOP_ROOT_ENV})`,
    );
  }
  return { root: autoRoot, source: 'auto' };
}

// ============================================================
// Closed argv parsing
// ============================================================

export interface ParsedCliArgs {
  readonly positionals: readonly string[];
  readonly help: boolean;
  readonly version: boolean;
  /** `--project-root` (canonical) or `--root` alias. */
  readonly projectRoot: string | undefined;
  /** `--request <root-relative-json>` — root-bound/no-follow request file. */
  readonly requestPath: string | undefined;
  /**
   * `--json`: optional-value flag — `--json <closed-json>` is the inline
   * closed input; a bare `--json` (no value) is the JSON output mode
   * declaration and leaves `jsonInput` undefined.
   */
  readonly jsonInput: string | undefined;
  /**
   * `--stage <stage-id>`: target Stage ID for the boundary request
   * consistency check.  A canonical Stage ID (`^S\d+$`) is enforced by the
   * boundary handler; the flag itself is closed but generic so the
   * dispatcher can surface it to any domain.
   */
  readonly stage: string | undefined;
  /**
   * `--detail`: boolean flag of the read-only `proofloop status` entry —
   * requested the bounded L2 detail projection.  Closed but unused by the
   * mechanical boundary/integration domains.
   */
  readonly detail?: boolean;
  /**
   * `true` when a BARE `--json` (no value) declared structured JSON output
   * mode.  `--json <closed-json>` / `--json=<closed-json>` remain inline
   * request input mode and leave this false.
   */
  readonly jsonOutput?: boolean;
  /**
   * `--wire` (S43-B-T01 / PO-S43-B-01): declared for the closed
   * `envelope construct` operation only. On success the dispatcher emits the
   * SAME-source validated BARE packet — never the `{kind,payload}` request
   * wrapper and never the canonical `CliEnvelope` result wrapper. Every other
   * domain/operation must refuse the flag typed (never silently ignore it).
   */
  readonly wire?: boolean;
  /**
   * `--evidence-basis <closed-json>`: optional closed observation input of the
   * read-only `proofloop status` entry (PO-S11-A-14). The SAME owner-declared
   * exact-ref shape the evidence read entry consumes; a malformed basis is a
   * typed no-write BEFORE any read and a missing basis leaves the status
   * behavior unchanged.
   */
  readonly evidenceBasis?: string | undefined;
  /**
   * `--catalog`: boolean flag of the read-only `shape query` entry —
   * request the ONE flow request-shape quick reference (contracts §1.10).
   * It keeps the existing six-surface single-step query untouched.
   */
  readonly catalog?: boolean;
}

const VALUE_FLAGS = new Set(['--project-root', '--root', '--request', '--stage', '--evidence-basis']);
const BOOLEAN_FLAGS = new Set(['--help', '--version', '--detail', '--wire', '--catalog']);

/**
 * Parse the closed flag set only.  Unknown flags / missing values throw; the
 * dispatcher maps that to the USAGE exit (1) with a canonical envelope.
 */
export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const positionals: string[] = [];
  let help = false;
  let version = false;
  let projectRoot: string | undefined;
  let requestPath: string | undefined;
  let jsonInput: string | undefined;
  let stage: string | undefined;
  let evidenceBasis: string | undefined;
  let detail = false;
  let jsonOutput = false;
  let wire = false;
  let catalog = false;
  let index = 0;
  while (index < argv.length) {
    const token = argv[index];
    if (token.startsWith('--')) {
      const equals = token.indexOf('=');
      const flag = equals === -1 ? token : token.slice(0, equals);
      if (BOOLEAN_FLAGS.has(flag)) {
        if (equals !== -1) {
          throw new Error(`flag "${flag}" does not take a value`);
        }
        if (flag === '--help') help = true;
        if (flag === '--version') version = true;
        if (flag === '--detail') detail = true;
        if (flag === '--wire') wire = true;
        if (flag === '--catalog') catalog = true;
        index += 1;
        continue;
      }
      if (VALUE_FLAGS.has(flag)) {
        let value: string | undefined;
        if (equals !== -1) {
          value = token.slice(equals + 1);
          index += 1;
        } else {
          value = argv[index + 1];
          index += 2;
        }
        if (value === undefined || value.length === 0) {
          throw new Error(`flag "${flag}" requires a value`);
        }
        if (flag === '--project-root' || flag === '--root') projectRoot = value;
        if (flag === '--request') requestPath = value;
        if (flag === '--stage') stage = value;
        if (flag === '--evidence-basis') evidenceBasis = value;
        continue;
      }
      if (flag === '--json') {
        // Optional-value flag: `--json <closed-json>` inline input, or
        // a bare `--json` declaring JSON output mode (no input value).
        if (equals !== -1) {
          jsonInput = token.slice(equals + 1);
          index += 1;
        } else {
          const next = argv[index + 1];
          if (next !== undefined && !next.startsWith('--')) {
            jsonInput = next;
            index += 2;
          } else {
            jsonOutput = true;
            index += 1;
          }
        }
        continue;
      }
      throw new Error(`unknown flag "${flag}"`);
    }
    positionals.push(token);
    index += 1;
  }

  return {
    positionals,
    help,
    version,
    projectRoot,
    requestPath,
    jsonInput,
    stage,
    detail,
    jsonOutput,
    wire,
    catalog,
    evidenceBasis,
  };
}

// ============================================================
// Closed request input (closed JSON object, unknown field fail
// closed; `--request` must be root-bound/no-follow)
// ============================================================

/**
 * Closed request schema fields.  After the CLI cutover both active domains
 * register fields: `boundary` registers the mechanical Git-boundary close
 * parameters and `integration` registers the dedicated mechanical
 * Integration apply parameters (candidate refs / base / declared changed
 * paths).  Unknown fields still fail closed.
 */
export interface CliRequestInput {
  readonly domain: string | undefined;
  readonly operation: string | undefined;
  /** Boundary close request fields (public deterministic Git adapter). */
  readonly boundary_type?: string | undefined;
  readonly expected_head?: string | undefined;
  readonly stage?: string | undefined;
  readonly slice?: string | undefined;
  /**
   * slice-output only: the attempt-scoped Work identity tag (canonical
   * 64-hex) of THIS attempt. REQUIRED for slice-output; REJECTED for every
   * other boundary type. The durable candidate ref derives as
   * `proofloop-<stage>-<slice>-<attempt_scope>`; a legacy/plain Work identity
   * omits the field and keeps the plain ref.
   */
  readonly attempt_scope?: string | undefined;
  /** Worktree Prototype lane identity (canonical Hard Part id, for example `HP-014`). */
  readonly hard_part_id?: string | undefined;
  /**
   * slice-output only: other-Slice declared dirty files. Tolerance scope
   * ONLY — never selected/staged/committed by this boundary.
   */
  readonly other_slice_declared_files?: readonly string[] | undefined;
  /**
   * Explicit exact dirty files tolerated by the boundary; never staged or
   * committed. This is separate from slice-output's other-Slice field.
   */
  readonly tolerated_paths?: readonly string[] | undefined;
  readonly paths?: readonly string[] | undefined;
  readonly description?: string | undefined;
  readonly expected_branch?: string | undefined;
  /**
   * `frontend-merge` (S125-B-T01 / PO-S125-B-01) closed form / binding face:
   * the form discriminator, the accepted handoff binding and each form's own
   * address fields. The ONE owner (`frontend-merge.ts`) judges them; the
   * request-root layer only carries them.
   */
  readonly frontend_form?: string | undefined;
  readonly handoff_commit?: string | undefined;
  readonly handoff_blob_sha256?: string | undefined;
  readonly batch_id?: string | undefined;
  readonly batch_head?: string | undefined;
  readonly review_ref?: string | undefined;
  readonly finish_commit?: string | undefined;
  readonly confirmation_entry_id?: string | undefined;
  /**
   * artifact-archive full-Stage form ONLY: the trusted archive cycle-key
   * (canonical path segment) naming `delivery/archive/<archive_cycle_key>/<stage>/`.
   * REJECTED for every other boundary type.
   */
  readonly archive_cycle_key?: string | undefined;
  /**
   * Integration apply fields (dedicated mechanical Integration transaction):
   * candidate_ref / candidate_base_ref are the Git refs of the CV `PASS`
   * candidate and its patch base (e.g. `proofloop-s01-a` and its base).
   */
  readonly candidate_ref?: string | undefined;
  readonly candidate_base_ref?: string | undefined;
  /** Integration Contract (D.1) closed fields. */
  readonly execution_mode?:
    | 'NORMAL'
    | 'MES_MAINTENANCE'
    | undefined;
  readonly expected_worktree?: string | undefined;
  readonly maintenance_binding?: Record<string, unknown> | undefined;
  /** Worktree create field: durable/plan-derived base ref for the detached lane. */
  /** Worktree create field: durable/plan-derived base ref for the detached lane. */
  readonly base_ref?: string | undefined;
  /**
   * (S95-C-T01 / PO-S95-C-02, PO-S95-C-03) `worktree rebuild` field: the exact
   * durable conflict Finding the same-lane rebuild continues. It is the ONLY
   * source of that conflict's tuple (recorded Stage HEAD / merge base / frozen
   * candidate ref / candidate commit); none of those is a request field.
   */
  readonly conflict_finding_ref?: string | undefined;
  /**
   * MES semantic-event adapter fields (ADR-026 / E2E-33 / STATIC-41): the
   * high-level event kind + its closed caller-owned payload + the NORMAL
   * execution binding. There is deliberately NO `facts` field — the durable
   * fact delta never appears in a request.
   */
  readonly event_kind?: string | undefined;
  readonly payload?: Record<string, unknown> | undefined;
  readonly binding?: Record<string, unknown> | undefined;
  /**
   * WOL `stage-rotation` request fields (`wol stage-rotation`; S61-A-T01): the
   * controlled archive request FORWARDED VERBATIM — the six-field exit pair
   * (`stage` / `delivery_cycle_id` / `accepted_review_refs` /
   * `trusted_source_refs` / `acceptance_basis` / `legacy_acceptance_ref`), the
   * calling-context canonical root and the §2.6.1 exact authorization
   * artifacts (`execution_authorization` / `opening`). Their closed sets and
   * value rules belong to the archive / exit owner; the CLI never re-declares
   * them.
   */
  readonly delivery_cycle_id?: string | undefined;
  readonly accepted_review_refs?: readonly Record<string, unknown>[] | undefined;
  readonly trusted_source_refs?: readonly string[] | undefined;
  readonly acceptance_basis?: string | undefined;
  readonly legacy_acceptance_ref?: string | undefined;
  readonly canonical_root?: string | undefined;
  readonly execution_authorization?: Record<string, unknown> | undefined;
  readonly opening?: Record<string, unknown> | undefined;
  /** Flow Evidence closed request fields (PO-S11-A-14..16): `family` +
   * `subject` + exact `basis` source refs (publish) or the owner-declared
   * closed `evidence_basis` observation input (read). There is NO destination
   * path, NO durable facts array, NO snapshot and NO current chain pointer —
   * the derived unit path/identity/relations are resolved by the Runtime.
   */
  readonly family?: string | undefined;
  readonly subject?: Record<string, unknown> | undefined;
  readonly basis?: readonly { ref?: string; path?: string; sha256?: string }[] | undefined;
  readonly evidence_basis?: Record<string, unknown> | undefined;
  /**
   * S122-C-T01 (contracts §9.1 `worker-result-original-read`): the SECOND,
   * mutually exclusive `evidence read` request form — the current Slice-lane
   * authorization token plus the delivered `resultId` of the ONE frozen Worker
   * Result original this call retrieves from its own parent session branch.
   * Closed members: `result_id` + `action_token`; never a Result body, a model
   * restatement or a locator for another session.
   */
  readonly worker_result_original?: Record<string, unknown> | undefined;
  readonly expected_git_basis?: Record<string, unknown> | undefined;
  /**
   * S68-B-T01 (§9.1 U16/O-S5): the REAL Role Result carried as its own family's
   * construct output — the source carrier of a planning VERIFICATION publish.
   * The independent source witness and the Link dispatch binding are no longer
   * preconditions; without this carrier the existing on-demand Host transcript
   * cross-check still applies. Only the publisher judges it (closed Result
   * schema + correspondence + exact basis); the CLI adapter forwards it
   * untouched and never re-declares the Result's field set.
   */
  readonly role_result?: Record<string, unknown> | undefined;
  /** S73-A-T01 / PO-S73-A-03: the closed Review PASS report artifact. */
  readonly review_report?: Record<string, unknown> | undefined;
  /**
   * Envelope domain request fields (S15-E-T01): the closed message kind plus
   * the envelope content (`payload`). The entry only constructs/validates
   * through the registry — no MES/Git/file write, no route, no dispatch.
   */
  readonly kind?: string | undefined;
  /**
   * Shape visibility query request field (S57-B-T02 / contracts §1.1): the
   * closed `surface` the caller addresses. The renderer owns the surface closed
   * set; this adapter only carries the value (a non-empty string here) and
   * leaves the surface/kind typed refusal to the ONE renderer.
   */
  readonly surface?: string | undefined;
}

/**
 * NOTE (boundary closed schema): retired digest request fields are rejected;
 * `other_slice_declared_files` remains slice-output-only and `tolerated_paths`
 * is the explicit exact-file tolerance for ordinary boundaries.
 */

export type CliRequestValidation =
  | {
      readonly ok: true;
      readonly request: CliRequestInput;
      /**
       * The raw (already accepted) request object — the entry-level layers that
       * consume it are collected from the SAME shape they read.
       */
      readonly record?: Record<string, unknown>;
    }
  | {
      readonly ok: false;
      /**
       * (S94-E-T01 / PO-S94-E-01) The ordered, independently judgeable shape
       * findings of the request root layer (collect-all: unknown fields, each
       * field's own type/value rule, and each existing closed nested object).
       */
      readonly findings: readonly CliFinding[];
      /**
       * The raw request object, present only when the input WAS a closed JSON
       * object — exactly then the entry-level layers that consume it stay
       * addressable. Absent for input-mode / JSON / path failures (there is no
       * object to inspect).
       */
      readonly record?: Record<string, unknown>;
      /**
       * The best-effort typed request view (same construction the command path
       * consumes). Present with `record`: an entry-level layer may still need
       * to ask its OWN adapter for a required-field refusal.
       */
      readonly request?: CliRequestInput;
      /**
       * (S94-E-T01 / PO-S94-E-01) The request fields the root layer already
       * refused — the entry layers must not judge them again (one owner per
       * field). Absent on the input-mode / JSON / path failures (no object was
       * inspected, so no field was judged).
       */
      readonly rejectedFields?: readonly string[];
    };

/** Closed request field set per domain; other domains stay closed to {domain, operation}. */
export const REQUEST_KNOWN_FIELDS_BY_DOMAIN: Readonly<Record<string, ReadonlySet<string>>> = {
  boundary: new Set([
    'domain',
    'operation',
    'boundary_type',
    'expected_head',
    'stage',
    'slice',
    'attempt_scope',
    'other_slice_declared_files',
    'tolerated_paths',
    'paths',
    'description',
    'expected_branch',
    'archive_cycle_key',
    'expected_worktree',
    // (S125-B-T01 / PO-S125-B-01) the ONE added boundary kind's closed form /
    // binding face (`frontend-merge`): the form discriminator, the accepted
    // handoff binding and each form's own address fields.
    'frontend_form',
    'delivery_cycle_id',
    'handoff_commit',
    'handoff_blob_sha256',
    'batch_id',
    'batch_head',
    'review_ref',
    'finish_commit',
    'confirmation_entry_id',
  ]),
  // Integration apply (dedicated mechanical Integration transaction):
  // candidate_ref / candidate_base_ref are Git refs of the CV `PASS`
  // candidate and its patch base; `paths` is the declared exact changed set.
  integration: new Set([
    'domain',
    'operation',
    'expected_head',
    'expected_branch',
    'stage',
    'slice',
    'candidate_ref',
    'candidate_base_ref',
    'paths',
    'execution_mode',
    'expected_worktree',
    'maintenance_binding',
  ]),
  worktree: new Set([
    'domain',
    'operation',
  ]),
  // MES semantic-event adapter (`mes materialize`): the closed request carries
  // the high-level event kind, its caller-owned payload and the NORMAL
  // execution binding only — the durable fact delta never appears in a request.
  mes: new Set(['domain', 'operation', 'event_kind', 'payload', 'binding']),
  // Flow Evidence mechanical entry (`evidence publish|read`): the closed
  // request carries family/subject/exact source refs (publish) or the
  // owner-declared evidence_basis observation input (read). NO destination
  // path, durable facts, snapshot or current chain pointer may enter.
  evidence: new Set([
    'domain',
    'operation',
    'family',
    'subject',
    'basis',
    'evidence_basis',
    'expected_git_basis',
    'event_kind',
    'payload',
    'binding',
    'role_result',
    // S73-A-T01 / PO-S73-A-03: the Review PASS report carrier (the B2 / B3
    // artifact published in the SAME controlled commit as the Review unit). The
    // destination path is still never a request field: the path is derived from
    // the closed stage/cycle subject by the artifact owner.
    'review_report',
  ]),
  // Envelope mechanical entry (S15-E-T01): the closed request carries only
  // the closed message kind and the envelope content (`payload`); the entry
  // constructs/validates through the registry and never writes/routes.
  envelope: new Set(['domain', 'operation', 'kind', 'payload']),
  // Shape visibility query (S57-B-T02 / contracts §1.1): the closed request
  // carries ONLY the addressed `surface` + `kind`. The renderer (not this
  // parser) owns the surface/kind closed sets, so their values are NOT
  // re-enumerated here — the entry's typed refusal is the single owner.
  shape: new Set(['domain', 'operation', 'surface', 'kind']),
};

/** The CLI base request fields every closed request carries. */
export const REQUEST_BASE_FIELDS: ReadonlySet<string> = new Set(['domain', 'operation']);

/**
 * Operation-scoped closed field sets: `worktree` create/list/remove each
 * register their own mutation surface. `worktree create` accepts only
 * durable/plan-derived identity — Slice (`stage`/`slice`/`base_ref`) or
 * Prototype (`hard_part_id`/`base_ref`) — there is NO caller-defined
 * target-path/branch field; `remove` accepts only `stage`/`slice` or
 * `hard_part_id`; `list` takes no mutation request body.
 */
export const REQUEST_KNOWN_FIELDS_BY_OPERATION: Readonly<Record<string, ReadonlySet<string>>> = {
  'worktree:create': new Set(['domain', 'operation', 'stage', 'slice', 'hard_part_id', 'base_ref']),
  'worktree:remove': new Set(['domain', 'operation', 'stage', 'slice', 'hard_part_id']),
  'worktree:list': new Set(['domain', 'operation']),
  // (S95-C-T01 / PO-S95-C-02, PO-S95-C-03) Same-lane rebuild: the lane identity
  // plus the ONE durable conflict Finding it continues. The conflict tuple
  // (recorded HEAD / merge base / candidate ref / candidate commit) is NEVER a
  // request field — Runtime re-reads it from that finding, so a caller can
  // neither forge nor drift the rebuild target.
  'worktree:rebuild': new Set(['domain', 'operation', 'stage', 'slice', 'conflict_finding_ref']),
  // (S115-A-T01 / tech-spec/contracts.md#/entities/mes-init-cli-contract) `mes init`
  // is a request-FREE infrastructure operation: its request-root closed set is
  // EMPTY, so `domain`, `operation`, `event_kind`, `payload`, `binding` and any
  // other key are unknown fields. The empty set is the ONE owner of that rule —
  // the entry never forwards init into the semantic-event closed sets below.
  'mes:init': new Set(),
  // Flow Evidence publish: family + closed stage subject + exact source refs +
  // the closed semantic event (event_kind/payload/binding) + expected basis.
  // The unit destination path, durable facts, snapshot and current chain
  // pointer are NEVER request fields (PO-S11-A-15).
  'evidence:publish': new Set([
    'domain', 'operation', 'family', 'subject', 'basis',
    'event_kind', 'payload', 'binding', 'expected_git_basis', 'role_result',
    'review_report',
  ]),
  // Flow Evidence read: TWO mutually exclusive closed request forms, both
  // registered here (never "any field is optional"):
  //  - `evidence_basis` — the owner-declared exact-ref observation input
  //    (PO-S11-A-14), unchanged;
  //  - `worker_result_original` — the S122-C-T01 Worker Result original form
  //    (`{result_id, action_token}`, contracts §9.1 `worker-result-original-read`).
  // `evidenceReadFormFindings` below is the ONE owner of "exactly one of them".
  'evidence:read': new Set(['domain', 'operation', 'evidence_basis', 'worker_result_original']),
  // WOL coordination shell (S61-A-T01 / contracts §1.2): each operation's
  // request root IS the existing owner closed set, forwarded verbatim — no
  // second field list, no `caller` / `role` / `agent` / `actor` identity field.
  //  - `cleanup` = the `execute.git_cleanup` semantic event request;
  //  - `stage-rotation` = the controlled archive request (exit pair + context
  //    root + §2.6.1 exact authorization artifacts).
  'wol:cleanup': new Set([...REQUEST_BASE_FIELDS, ...WOL_REQUEST_KEYS_BY_OPERATION.cleanup]),
  'wol:stage-rotation': new Set([
    ...REQUEST_BASE_FIELDS,
    ...WOL_REQUEST_KEYS_BY_OPERATION['stage-rotation'],
  ]),
};

/** Closed Integration execution modes (integration.md D.1). */
export const INTEGRATION_EXECUTION_MODES = ['NORMAL', 'MES_MAINTENANCE'] as const;

/** Lexical root-relative path check for integration worktree identities. */
function isCanonicalRootRelativeRequestPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value.startsWith('/') || value.startsWith('//') || value.includes('\\') || /^[A-Za-z]:/.test(value)) return false;
  const parts = value.split('/');
  return parts.every((part) => part.length > 0 && part !== '..');
}
/**
 * (S94-E-T01 / PO-S94-E-01) The Integration MES_MAINTENANCE binding tuple's
 * OWN closed shape, collect-all: every independently judgeable member finding
 * is returned in the pre-existing judgement order (unknown members first, then
 * the exact-ref refs, then the sha256s, then the fact count). Each entry is
 * the pre-patch single-finding text for that member, so the closed object
 * reports through its own rule source — never a second copy.
 */
function collectMaintenanceBindingShapeFindings(value: unknown): readonly string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return ['must be a closed object'];
  const known = new Set([
    'frozen_snapshot_ref', 'frozen_snapshot_sha256', 'frozen_fact_count',
    'forensic_ref', 'forensic_sha256', 'audit_ref', 'audit_sha256',
  ]);
  const record = value as Record<string, unknown>;
  const findings: string[] = [];
  for (const key of Object.keys(record)) {
    if (!known.has(key)) findings.push(`unknown field "${key}"`);
  }
  for (const field of ['frozen_snapshot_ref', 'forensic_ref', 'audit_ref'] as const) {
    if (!isCanonicalRootRelativeRequestPath(record[field])) findings.push(`${field} must be a canonical root-relative ref`);
  }
  for (const field of ['frozen_snapshot_sha256', 'forensic_sha256', 'audit_sha256'] as const) {
    const digest = record[field];
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) findings.push(`${field} must be a 64-char lowercase hex sha256`);
  }
  const count = record.frozen_fact_count;
  if (typeof count !== 'number' || !Number.isInteger(count) || count <= 0) findings.push('frozen_fact_count must be a positive integer');
  return findings;
}
/** Closed shape of the observation-surface `evidence_basis` input
 * (PO-S11-A-14, runtime.md#/entities/flow-evidence-owner): the SAME closed
 * exact-ref shape the owner's exact reader consumes — commit + root-relative
 * path + content sha256 + scope + trusted source refs. This is a CLI closed
 * input, never a durable fact array, snapshot or current chain pointer; a
 * malformed basis fails closed typed BEFORE any read and a missing basis
 * leaves the status/observation behavior unchanged. */
const EVIDENCE_BASIS_FIELDS = new Set([
  'commit', 'path', 'sha256', 'scope', 'trusted_source_refs',
]);
const EVIDENCE_SCOPE_FIELDS = new Set(['kind', 'stage_id', 'delivery_cycle_id']);
const EVIDENCE_BASIS_SHA1_RE = /^[a-f0-9]{40}$/;
const EVIDENCE_BASIS_SHA256_RE = /^[a-f0-9]{64}$/;
const EVIDENCE_BASIS_STAGE_RE = /^S\d+$/;
const EVIDENCE_BASIS_CONTROL_RE = /[\u0000-\u001f\u007f]/;

/**
 * (S94-E-T01 / PO-S94-E-01) The observation basis's OWN closed shape,
 * collect-all: every independently judgeable finding is returned in the
 * pre-existing judgement order, each with its exact-ref position prefix. Each
 * entry is the pre-patch single-finding text for that member, so the shape
 * still comes from this ONE owner.
 */
function collectEvidenceBasisShapeFindings(value: unknown, prefix = ''): readonly string[] {
  // (S30-A-T02 / PO-S30-A-08) The observation basis is EITHER one exact-ref
  // basis OR a NON-EMPTY list of them: a terminal observation names its
  // terminal unit plus the exact Stage carriers it relates to, each keeping its
  // OWN scope / trust check (a wide merged scope is never pretended). An empty
  // list is a typed no-write.
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${prefix}must be a non-empty list of closed exact-ref bases`];
    const findings: string[] = [];
    value.forEach((entry, index) => {
      findings.push(...collectEvidenceBasisShapeFindings(entry, `${prefix}[${index}]: `));
    });
    return findings;
  }
  if (typeof value !== 'object' || value === null) {
    return [`${prefix}must be a closed object`];
  }
  const record = value as Record<string, unknown>;
  const findings: string[] = [];
  for (const key of Object.keys(record)) {
    if (!EVIDENCE_BASIS_FIELDS.has(key)) findings.push(`${prefix}unknown field "${key}"`);
  }
  if (typeof record.commit !== 'string' || !EVIDENCE_BASIS_SHA1_RE.test(record.commit)) {
    findings.push(`${prefix}commit must be a 40-char lowercase hex SHA-1`);
  }
  if (typeof record.sha256 !== 'string' || !EVIDENCE_BASIS_SHA256_RE.test(record.sha256)) {
    findings.push(`${prefix}sha256 must be a 64-char lowercase hex SHA-256`);
  }
  if (!isCanonicalRootRelativeRequestPath(record.path)) {
    findings.push(`${prefix}path must be a canonical root-relative ref`);
  }
  const scope = record.scope;
  if (typeof scope !== 'object' || scope === null || Array.isArray(scope)) {
    findings.push(`${prefix}scope must be a closed object`);
  } else {
    const scopeRecord = scope as Record<string, unknown>;
    for (const key of Object.keys(scopeRecord)) {
      if (!EVIDENCE_SCOPE_FIELDS.has(key)) findings.push(`${prefix}scope unknown field "${key}"`);
    }
    if (scopeRecord.kind !== 'stage' && scopeRecord.kind !== 'delivery') {
      findings.push(`${prefix}scope.kind must be one of stage | delivery`);
    }
    if (typeof scopeRecord.delivery_cycle_id !== 'string' || scopeRecord.delivery_cycle_id.length === 0) {
      findings.push(`${prefix}scope.delivery_cycle_id must be a non-empty string`);
    }
    // Kind-specific closure (shared with the exact reader, PO-S11-A-02/01a/14):
    // a stage scope requires the canonical stage_id; a delivery scope must NEVER
    // carry a stage_id (cycle-bound scope only) — an extra stage_id on a
    // delivery scope is an ambiguous/malformed scope, typed no-write before any
    // read, never silently ignored.
    if (scopeRecord.kind === 'stage') {
      if (typeof scopeRecord.stage_id !== 'string' || !EVIDENCE_BASIS_STAGE_RE.test(scopeRecord.stage_id)) {
        findings.push(`${prefix}stage scope requires a canonical stage id (S<digits>)`);
      }
    } else if (scopeRecord.stage_id !== undefined) {
      findings.push(`${prefix}delivery scope must not carry a stage_id (cycle-bound scope only)`);
    }
  }
  if (!Array.isArray(record.trusted_source_refs) || record.trusted_source_refs.length === 0) {
    findings.push(`${prefix}trusted_source_refs must be a non-empty array`);
  } else {
    for (const ref of record.trusted_source_refs as unknown[]) {
      if (typeof ref !== 'string' || ref.length === 0 || EVIDENCE_BASIS_CONTROL_RE.test(ref)) {
        findings.push(`${prefix}trusted_source_refs entries must be non-empty control-free strings`);
        break;
      }
    }
  }
  return findings;
}

/** The pre-patch first-fail projection of this owner (`--evidence-basis` flags). */
export function validateEvidenceBasisShape(value: unknown): string | undefined {
  return collectEvidenceBasisShapeFindings(value)[0];
}

/**
 * S122-C-T01 (contracts §9.1 `worker-result-original-read`): the closed shape
 * of the `evidence read` Worker Result original request form. Exactly two
 * members — the delivered `resultId` and the CURRENT Slice-lane authorization
 * token the caller presents — both non-empty control-free strings. This is an
 * ADDRESS, never a Result body: the frozen object itself is only ever returned
 * by the read, never supplied by the caller.
 */
const WORKER_RESULT_ORIGINAL_FIELDS = new Set(['result_id', 'action_token']);

export function collectWorkerResultOriginalShapeFindings(value: unknown): readonly string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return ['must be a closed {result_id, action_token} object'];
  }
  const record = value as Record<string, unknown>;
  const findings: string[] = [];
  for (const key of Object.keys(record)) {
    if (!WORKER_RESULT_ORIGINAL_FIELDS.has(key)) findings.push(`unknown field "${key}"`);
  }
  for (const member of WORKER_RESULT_ORIGINAL_FIELDS) {
    const memberValue = record[member];
    if (typeof memberValue !== 'string' || memberValue.length === 0) {
      findings.push(`${member} must be a non-empty string`);
    } else if (EVIDENCE_BASIS_CONTROL_RE.test(memberValue)) {
      findings.push(`${member} must be a control-free string`);
    }
  }
  return findings;
}

/** First-fail projection of the Worker Result original request shape. */
export function validateWorkerResultOriginalShape(value: unknown): string | undefined {
  return collectWorkerResultOriginalShapeFindings(value)[0];
}

/**
 * S122-C-T01: `evidence read`'s ONE owner of the two mutually exclusive closed
 * request forms. Exactly one of `evidence_basis` (exact Evidence unit read) and
 * `worker_result_original` (frozen Worker Result original read) is legal; both
 * together or neither is a named refusal. The SAME findings are printed by the
 * common request-shape assembly and by the `runEvidenceDomain` entry (like the
 * pre-existing publish requirement), so the rule never has a second wording.
 */
export const EVIDENCE_READ_FORM_REQUIREMENT =
  'evidence read requires exactly ONE closed request form: "evidence_basis" (commit/path/sha256/scope/trusted_source_refs) or "worker_result_original" ({result_id, action_token})';

export function evidenceReadFormFindings(
  request: CliRequestInput,
  rootRejectedFields: ReadonlySet<string> = new Set(),
): readonly CliFinding[] {
  const hasBasis = request.evidence_basis !== undefined || rootRejectedFields.has('evidence_basis');
  const hasOriginal = request.worker_result_original !== undefined || rootRejectedFields.has('worker_result_original');
  if (hasBasis && hasOriginal) {
    return [
      {
        code: 'EVIDENCE.REQUEST_INVALID',
        message: `${EVIDENCE_READ_FORM_REQUIREMENT} — BOTH "evidence_basis" and "worker_result_original" were supplied; the two forms are mutually exclusive (typed no-write)`,
      },
    ];
  }
  if (!hasBasis && !hasOriginal) {
    return [{ code: 'USAGE', message: EVIDENCE_READ_FORM_REQUIREMENT }];
  }
  return [];
}

/** The request-root layer's own refusal code (unchanged typed family). */
function shapeFinding(message: string): CliFinding {
  return { code: 'RUNTIME.INPUT_INVALID', message };
}

/**
 * (S94-E-T01 / PO-S94-E-01) The request-root layer: ONE ordered collection of
 * every independently judgeable finding of the SAME request object — the
 * unknown-field finding (with this layer's closed schema), each field's own
 * type / value / closed-set rule, and each existing closed nested object's own
 * findings. An unknown field NEVER short-circuits the other fields of the same
 * object, and the parsed request is still returned so the entry-level layers
 * that consume it stay addressable. A parent value that is not an object is
 * only reported as that parent's own type (its members are never guessed).
 */
interface ClosedRequestParse {
  readonly request: CliRequestInput;
  readonly findings: readonly CliFinding[];
  readonly record?: Record<string, unknown>;
  /**
   * (S94-E-T01 / PO-S94-E-01) The request fields THIS layer already refused, in
   * first-rejection order: the field whose own judgement produced a finding,
   * plus every key named by the unknown-field finding. This is the ONE hand-off
   * that makes "one owner per request field" enforceable at the entry layers —
   * a field this layer refused is never judged a second time by an entry owner
   * (`RequestShapeContext.rootRejectedFields`), because the value it would judge
   * is not the caller's value any more (a non-string is not a lane id, an
   * invalid enum is not a mode).
   */
  readonly rejectedFields: readonly string[];
}

export function parseClosedRequestObject(value: unknown, domain: string, operation: string): ClosedRequestParse {
  if (!isClosedJsonObject(value)) {
    return {
      request: { domain: undefined, operation: undefined },
      findings: [shapeFinding('request input must be a closed JSON object')],
      rejectedFields: [],
    };
  }
  const record = value as Record<string, unknown>;
  const known =
    REQUEST_KNOWN_FIELDS_BY_OPERATION[`${domain}:${operation}`] ??
    REQUEST_KNOWN_FIELDS_BY_DOMAIN[domain] ??
    REQUEST_BASE_FIELDS;
  const findings: CliFinding[] = [];
  // Every rejected field, in first-rejection order (see `rejectedFields` above).
  const rejectedFields: string[] = [];
  const rejectField = (field: string): void => {
    if (!rejectedFields.includes(field)) rejectedFields.push(field);
  };
  const unknownFields = Object.keys(record).filter((key) => !known.has(key));
  if (unknownFields.length > 0) {
    for (const key of unknownFields) rejectField(key);
    findings.push(
      shapeFinding(
        `unknown field(s) in request input for domain "${domain}": ${unknownFields.join(', ')} (closed schema: ${known.size === 0 ? 'empty' : [...known].join(', ')})`,
      ),
    );
  }
  /**
   * ONE known field of this request object, judged ONCE. Every branch below is
   * `key`-scoped, so the loop attributes this call's findings to that field (see
   * `rejectedFields`) — no per-branch bookkeeping to forget.
   */
  const judgeRootField = (key: string): void => {
    if (!known.has(key)) return;
    if (key === 'paths' || key === 'other_slice_declared_files' || key === 'tolerated_paths') {
      if (!Array.isArray(record[key]) || record[key].some((entry) => typeof entry !== 'string' || entry.length === 0)) {
        findings.push(shapeFinding(`request field "${key}" must be an array of non-empty root-relative path strings`));
      }
      return;
    }
    if (key === 'boundary_type') {
      if (typeof record[key] !== 'string' || !(BOUNDARY_TYPES as readonly string[]).includes(record[key])) {
        findings.push(shapeFinding(`request field "boundary_type" must be one of ${BOUNDARY_TYPES.join('|')}`));
      }
      return;
    }
    // Integration Contract (D.1): execution_mode is a closed enum.
    if (key === 'execution_mode') {
      if (typeof record[key] !== 'string' || !(INTEGRATION_EXECUTION_MODES as readonly string[]).includes(record[key] as string)) {
        findings.push(shapeFinding('request field "execution_mode" must be one of NORMAL | MES_MAINTENANCE'));
      }
      return;
    }
    if (key === 'expected_worktree') {
      if (!isCanonicalRootRelativeRequestPath(record[key])) {
        findings.push(shapeFinding('request field "expected_worktree" must be a canonical root-relative path'));
      }
      return;
    }
    if (key === 'maintenance_binding') {
      for (const memberError of collectMaintenanceBindingShapeFindings(record[key])) {
        findings.push(shapeFinding(`request field "maintenance_binding" is not a closed maintenance tuple: ${memberError}`));
      }
      return;
    }
    // MES semantic-event adapter: the high-level payload and the NORMAL
    // execution binding are closed objects, never raw strings.
    if (key === 'payload' || key === 'binding' || key === 'request') {
      if (!isClosedJsonObject(record[key])) {
        findings.push(shapeFinding(`request field "${key}" must be a closed JSON object`));
      }
      return;
    }
    // WOL coordination shell (S61-A-T01 / contracts §1.2 `wol-coordination-
    // contract`): both operations forward the EXISTING owner request closed
    // sets VERBATIM, so this parser only checks that the nested carriers keep
    // the owner's container shapes. Every value-level rule (exact-ref digests,
    // review/cycle identity, basis mutual exclusion) stays with the archive /
    // exit owner validators — no second schema and no caller identity field.
    if (domain === 'wol') {
      if (key === 'accepted_review_refs') {
        const refs = record[key];
        if (
          !Array.isArray(refs) ||
          refs.length === 0 ||
          refs.some((entry) => typeof entry !== 'object' || entry === null || Array.isArray(entry))
        ) {
          findings.push(shapeFinding('request field "accepted_review_refs" must be a non-empty array of closed exact-ref objects'));
        }
        return;
      }
      if (key === 'trusted_source_refs') {
        const refs = record[key];
        if (!Array.isArray(refs) || refs.some((entry) => typeof entry !== 'string' || entry.length === 0)) {
          findings.push(shapeFinding('request field "trusted_source_refs" must be an array of non-empty trusted source refs'));
        }
        return;
      }
      if (key === 'execution_authorization' || key === 'opening') {
        if (!isClosedJsonObject(record[key])) {
          findings.push(shapeFinding(`request field "${key}" must be a closed {commit, path, sha256} exact-ref object`));
        }
        return;
      }
    }
    // Flow Evidence (PO-S11-A-14..16): the closed request shape for the
    // controlled mechanical entry — family/subject/basis (publish) and the
    // owner-declared `evidence_basis` (read). No destination path, durable
    // facts, snapshot or current chain pointer may enter a request.
    if (domain === 'evidence') {
      if (key === 'family') {
        if (typeof record[key] !== 'string' || record[key].length === 0 || !(EVIDENCE_FAMILY_KEYS as readonly string[]).includes(record[key] as string)) {
          findings.push(shapeFinding(`request field "family" must be one of the closed evidence family set (${EVIDENCE_FAMILY_KEYS.join('|')})`));
        }
        return;
      }
      if (key === 'subject') {
        if (!isClosedJsonObject(record[key])) {
          findings.push(shapeFinding('request field "subject" must be a closed stage/delivery subject object'));
        }
        return;
      }
      if (key === 'basis') {
        if (!Array.isArray(record[key]) || record[key].length === 0 || record[key].some((entry) => typeof entry !== 'object' || entry === null || Array.isArray(entry))) {
          findings.push(shapeFinding('request field "basis" must be a non-empty array of closed exact-ref source objects'));
        }
        return;
      }
      if (key === 'evidence_basis') {
        for (const memberError of collectEvidenceBasisShapeFindings(record[key])) {
          findings.push(shapeFinding(`request field "evidence_basis" is not the owner-declared closed exact-ref shape: ${memberError}`));
        }
        return;
      }
      if (key === 'worker_result_original') {
        for (const memberError of collectWorkerResultOriginalShapeFindings(record[key])) {
          findings.push(shapeFinding(`request field "worker_result_original" is not the closed Worker Result original request shape: ${memberError}`));
        }
        return;
      }
      if (key === 'expected_git_basis') {
        if (!isClosedJsonObject(record[key])) {
          findings.push(shapeFinding('request field "expected_git_basis" must be a closed {head, branch, worktree} object'));
        }
        return;
      }
      if (key === 'role_result') {
        if (!isClosedJsonObject(record[key])) {
          findings.push(shapeFinding('request field "role_result" must be the real Role Result envelope object (its own family construct output), never an array or a scalar'));
        }
        return;
      }
      if (key === 'review_report') {
        // S73-A-T01 / PO-S73-A-03: the Review PASS report carrier is a closed
        // object of the two envelope arrays; its deeper shape is owned by
        // `evidence/review-report.ts` (single source), never by this parser.
        if (!isClosedJsonObject(record[key])) {
          findings.push(shapeFinding('request field "review_report" must be the closed Review report artifact object (enforcement_points / non_blocking_observations), never an array or a scalar'));
        }
        return;
      }
    }
    if (typeof record[key] !== 'string') {
      findings.push(shapeFinding(`request field "${key}" must be a string`));
    }
  };
  for (const key of Object.keys(record)) {
    if (record[key] === undefined) continue;
    const findingsBeforeThisField = findings.length;
    judgeRootField(key);
    if (findings.length > findingsBeforeThisField) rejectField(key);
  }
  if (domain === 'integration') {
    const mode = record.execution_mode as string | undefined;
    const hasBinding = record.maintenance_binding !== undefined;
    const rejectIntegrationField = (field: string, message: string): void => {
      findings.push(shapeFinding(message));
      rejectField(field);
    };
    if (mode === undefined) rejectIntegrationField('execution_mode', 'integration request requires "execution_mode"');
    if (record.expected_worktree === undefined) rejectIntegrationField('expected_worktree', 'integration request requires "expected_worktree"');
    if (mode === 'MES_MAINTENANCE' && !hasBinding) rejectIntegrationField('maintenance_binding', 'MES_MAINTENANCE integration request requires "maintenance_binding"');
    if (mode !== 'MES_MAINTENANCE' && hasBinding) rejectIntegrationField('maintenance_binding', '"maintenance_binding" is only valid under execution_mode MES_MAINTENANCE');
  }
  const request: CliRequestInput = {
    domain: record.domain as string | undefined,
    operation: record.operation as string | undefined,
    boundary_type: record.boundary_type as string | undefined,
    expected_head: record.expected_head as string | undefined,
    stage: record.stage as string | undefined,
    slice: record.slice as string | undefined,
    attempt_scope: record.attempt_scope as string | undefined,
    hard_part_id: record.hard_part_id as string | undefined,
    paths: Array.isArray(record.paths) ? record.paths as string[] : undefined,
    other_slice_declared_files: Array.isArray(record.other_slice_declared_files)
      ? record.other_slice_declared_files as string[]
      : undefined,
    tolerated_paths: Array.isArray(record.tolerated_paths)
      ? record.tolerated_paths as string[]
      : undefined,
    description: record.description as string | undefined,
    expected_branch: record.expected_branch as string | undefined,
    frontend_form: record.frontend_form as string | undefined,
    handoff_commit: record.handoff_commit as string | undefined,
    handoff_blob_sha256: record.handoff_blob_sha256 as string | undefined,
    batch_id: record.batch_id as string | undefined,
    batch_head: record.batch_head as string | undefined,
    review_ref: record.review_ref as string | undefined,
    finish_commit: record.finish_commit as string | undefined,
    confirmation_entry_id: record.confirmation_entry_id as string | undefined,
    archive_cycle_key: record.archive_cycle_key as string | undefined,
    candidate_ref: record.candidate_ref as string | undefined,
    candidate_base_ref: record.candidate_base_ref as string | undefined,
    execution_mode: record.execution_mode as
      | 'NORMAL'
      | 'MES_MAINTENANCE'
      | undefined,
    expected_worktree: record.expected_worktree as string | undefined,
    maintenance_binding: record.maintenance_binding === undefined
      ? undefined
      : record.maintenance_binding as Record<string, unknown>,
    base_ref: record.base_ref as string | undefined,
    // (S95-H-T01 / PO-S95-C-04) The public `worktree rebuild` request carries
    // the EXACT durable conflict Finding it continues. It is a KNOWN field of
    // `worktree:rebuild`, so the closed-request projection MUST keep it —
    // otherwise the field is validated as present and then silently dropped,
    // and the public chain dies as a false "missing field" USAGE refusal.
    conflict_finding_ref: record.conflict_finding_ref as string | undefined,
    event_kind: record.event_kind as string | undefined,
    payload: record.payload === undefined ? undefined : (record.payload as Record<string, unknown>),
    binding: record.binding === undefined ? undefined : (record.binding as Record<string, unknown>),
    family: record.family as string | undefined,
    subject: record.subject === undefined ? undefined : (record.subject as Record<string, unknown>),
    basis: Array.isArray(record.basis)
      ? (record.basis as { ref?: string; path?: string; sha256?: string }[])
      : undefined,
    evidence_basis: record.evidence_basis === undefined ? undefined : (record.evidence_basis as Record<string, unknown>),
    worker_result_original: record.worker_result_original === undefined ? undefined : (record.worker_result_original as Record<string, unknown>),
    expected_git_basis: record.expected_git_basis === undefined ? undefined : (record.expected_git_basis as Record<string, unknown>),
    role_result: record.role_result === undefined ? undefined : (record.role_result as Record<string, unknown>),
    review_report: record.review_report === undefined ? undefined : (record.review_report as Record<string, unknown>),
    kind: record.kind as string | undefined,
    surface: record.surface as string | undefined,
    delivery_cycle_id: record.delivery_cycle_id as string | undefined,
    accepted_review_refs: Array.isArray(record.accepted_review_refs)
      ? (record.accepted_review_refs as Record<string, unknown>[])
      : undefined,
    trusted_source_refs: Array.isArray(record.trusted_source_refs)
      ? (record.trusted_source_refs as string[])
      : undefined,
    acceptance_basis: record.acceptance_basis as string | undefined,
    legacy_acceptance_ref: record.legacy_acceptance_ref as string | undefined,
    canonical_root: record.canonical_root as string | undefined,
    execution_authorization: record.execution_authorization === undefined
      ? undefined
      : (record.execution_authorization as Record<string, unknown>),
    opening: record.opening === undefined ? undefined : (record.opening as Record<string, unknown>),
  };
  return { request, findings, record, rejectedFields };
}

/**
 * Resolve and validate the closed request input for a command:
 *  - `--request <root-relative-json>`: root-bound/no-follow read of the file
 *    (canonicalPathWithinRoot + readRootBoundFile, symlink escape fails
 *    closed); then JSON parse + closed schema.
 *  - `--json <closed-json>`: inline input with the same closed schema.
 *  - `--request` and `--json` are mutually exclusive input modes.
 *  - the request `domain`/`operation` (when present) must match the
 *    positionals exactly; a conflict fails closed before any handler runs.
 * Any illegal request yields a structured `RUNTIME.*` finding and must be
 * surfaced BEFORE any filesystem write (dispatcher maps it to exit 2).
 */
export function resolveRequestInput(
  root: string,
  command: CliCommand,
  parsed: ParsedCliArgs,
): CliRequestValidation {
  if (parsed.requestPath !== undefined && parsed.jsonInput !== undefined) {
    return {
      ok: false,
      findings: [{ code: 'RUNTIME.INPUT_INVALID', message: '--request and --json are mutually exclusive input modes' }],
    };
  }

  let raw: string | undefined;
  if (parsed.requestPath !== undefined) {
    // The invocation contract requires a ROOT-RELATIVE request path — an
    // absolute path is refused even when it lies inside the root.
    if (path.isAbsolute(parsed.requestPath)) {
      return {
        ok: false,
        findings: [
          { code: 'RUNTIME.INPUT_INVALID', message: `--request path must be root-relative (absolute path refused): "${parsed.requestPath}"` },
        ],
      };
    }
    if (canonicalPathWithinRoot(root, parsed.requestPath) === null) {
      return {
        ok: false,
        findings: [{ code: 'RUNTIME.PATH_OUTSIDE_ROOT', message: `--request path escapes the project root: "${parsed.requestPath}"` }],
      };
    }
    try {
      raw = readRootBoundFile(root, parsed.requestPath).content;
    } catch (error) {
      return {
        ok: false,
        findings: [
          {
            code: 'RUNTIME.INPUT_INVALID',
            message: `--request file is not readable: "${parsed.requestPath}" (${error instanceof Error ? error.message : String(error)})`,
          },
        ],
      };
    }
  } else if (parsed.jsonInput !== undefined) {
    raw = parsed.jsonInput;
  } else {
    return {
      ok: true,
      request: {
        domain: undefined,
        operation: undefined,
      },
    };
  }

  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    return {
      ok: false,
      findings: [{ code: 'RUNTIME.INPUT_INVALID', message: 'request input is not valid JSON' }],
    };
  }
  const domain = command.domain as string;
  const parsedRequest = parseClosedRequestObject(value, domain, command.operation as string);
  if (parsedRequest.findings.length > 0) {
    // (S94-E-T01 / PO-S94-E-01) The request-root layer's own findings leave
    // through ONE assembled refusal; `record` keeps the entry-level layers
    // addressable so the same request object's other layers are still reached.
    return {
      ok: false,
      findings: parsedRequest.findings,
      rejectedFields: parsedRequest.rejectedFields,
      ...(parsedRequest.record !== undefined ? { record: parsedRequest.record } : {}),
      ...(parsedRequest.record !== undefined ? { request: parsedRequest.request } : {}),
    };
  }

  const consistencyRejection = (message: string): CliRequestValidation => ({
    ok: false,
    findings: [shapeFinding(message)],
  });
  if (parsedRequest.request.domain !== undefined && parsedRequest.request.domain !== command.domain) {
    return consistencyRejection(
      `request domain "${parsedRequest.request.domain}" does not match command domain "${command.domain}"`,
    );
  }
  if (
    parsedRequest.request.operation !== undefined &&
    parsedRequest.request.operation !== command.operation
  ) {
    return consistencyRejection(
      `request operation "${parsedRequest.request.operation}" does not match command operation "${command.operation}"`,
    );
  }
  // `--stage` flag and an inline/file request `stage` must agree when both
  // are present (same consistency rule as domain/operation).
  if (
    parsed.stage !== undefined &&
    parsedRequest.request.stage !== undefined &&
    parsed.stage !== parsedRequest.request.stage
  ) {
    return consistencyRejection(
      `request stage "${parsedRequest.request.stage}" does not match --stage "${parsed.stage}"`,
    );
  }
  return { ok: true, request: parsedRequest.request, record: parsedRequest.record };
}
/**
 * The `evidence` entry's OWN request-shape layers, shared by the ONE public
 * write path (`proofloop-evidence.ts#runEvidenceDomain`) and the CLI's common
 * rejection assembly (S94-E-T01 / PO-S94-E-01; contracts §1.1「同一对象报全」).
 *
 * Why they live here and not in the adapter: that adapter's public surface is
 * sealed item for item by PO-S53-A-01 (its exports are exactly the three locator
 * env keys plus `runEvidenceDomain`), so the entry's shape layer and the
 * request mapping it needs are owned by this CLI seam and imported by the
 * adapter — never the other way round and never as a second copy. This module
 * already depends on the evidence layer for the same reason
 * (`EVIDENCE_FAMILY_KEYS`), so no new dependency direction is introduced.
 *
 * The RULES stay with their owner
 * (`evidence/flow-evidence-publish.ts#collectEvidencePublishRequestShapeFindings`);
 * this seam only maps the CLI request onto the owner's request object and the
 * owner's findings onto the CLI's typed codes.
 */
export function evidenceRequestFailureCode(code: string): string {
  const base = code.startsWith('EVIDENCE.') ? code.slice('EVIDENCE.'.length) : code;
  return `EVIDENCE.${base.toUpperCase().replace(/-/g, '_')}`;
}

/**
 * The ONE CLI-request ⇒ publish-request mapping: the write path and the
 * request-shape collector below consume the SAME object, so the owner's
 * judgement is never fed a second, re-shaped copy. The caller's real Role
 * Result / Review report carriers are forwarded UNTOUCHED — the publisher owns
 * their closed schema, correspondence and same-commit placement.
 */
export function publishRequestFromCli(request: CliRequestInput): EvidencePublishRequest {
  return {
    family: request.family as EvidencePublishRequest['family'],
    subject: request.subject as EvidencePublishRequest['subject'],
    basis: request.basis as EvidencePublishRequest['basis'],
    event: {
      event_kind: request.event_kind as string,
      payload: request.payload ?? {},
      binding: (request.binding ?? {}) as EvidencePublishRequest['event']['binding'],
    },
    expected_git_basis: (request.expected_git_basis ?? {}) as unknown as EvidencePublishRequest['expected_git_basis'],
    ...(request.role_result === undefined ? {} : { role_result: request.role_result }),
    ...(request.review_report === undefined ? {} : { review_report: request.review_report }),
  };
}

/**
 * The `evidence` entry's OWN request layer for the common rejection assembly.
 * It runs the SAME owner judgement the publish transaction runs — never a
 * second implementation of a rule:
 *
 *  - `publish`: the entry's own USAGE requirement (family / subject / basis /
 *    event_kind — the pre-existing short-circuit, which the write path prints
 *    with the very same text) and then EVERY independent closed-shape finding of
 *    the request, mapped onto the code that same command path prints. A member
 *    the request-root layer already refused (object-ness / family enum) is not
 *    reported twice: the root layer owns it.
 *  - `read`: the two mutually exclusive closed request forms (`evidence_basis`
 *    or `worker_result_original`) are ONE owner rule (`evidenceReadFormFindings`);
 *    every other read refusal is target-root admission (identity/admission),
 *    which can only be judged against the real root and therefore keeps its own
 *    first-fail position inside the handler.
 */
export function collectEvidenceRequestShapeFindings(
  command: CliCommand,
  request: CliRequestInput,
  rootRejectedFields: ReadonlySet<string> = new Set(),
): readonly CliFinding[] {
  if (command.operation === 'read') return evidenceReadFormFindings(request, rootRejectedFields);
  if (command.operation !== 'publish') return [];
  // (S94-E-T01 / PO-S94-E-01, round-3 CV) A field the request-root layer already
  // refused is NOT a missing field: its own finding stands (one owner per field),
  // so it does not re-trigger this entry's requirement below.
  const trulyMissing = (field: keyof CliRequestInput): boolean =>
    request[field] === undefined && !rootRejectedFields.has(field);
  if (
    trulyMissing('family') ||
    trulyMissing('event_kind') ||
    trulyMissing('subject') ||
    trulyMissing('basis')
  ) {
    // The pre-existing entry requirement: NOTHING below is judgeable without
    // these four (the write path short-circuits with the very same finding).
    return [
      {
        code: 'USAGE',
        message: 'evidence publish requires --json or --request with family, subject, basis and the closed event',
      },
    ];
  }
  const code = evidenceRequestFailureCode('REQUEST_INVALID');
  return collectEvidencePublishRequestShapeFindings(publishRequestFromCli(request), {
    rootLayerJudged: true,
    rootRejectedFields,
  }).map((message) => ({ code, message }));
}
