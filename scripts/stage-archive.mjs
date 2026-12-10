#!/usr/bin/env node
// scripts/stage-archive.mjs
//
// # PO: PO-S71-A-01, PO-S71-A-02, PO-S71-A-03, PO-S71-A-04, PO-S71-A-05
//
// The ONE executable entry of the Stage archive single command
// (`tech-spec/contracts.md#/entities/stage-archive-single-command-contract`
// §2.6.4). It is a TOOL-LAYER wrapper — NOT a business CLI domain or operation:
// it registers nothing in the public domain registry and only forwards ONE
// request to the Runtime orchestration module
// (`packages/runtime/dist/stage-archive-command.js`), which calls the EXISTING
// owners (controlled archive boundary, `wol stage-rotation`, working-set exit).
//
// Usage (ONE command):
//
//   node scripts/stage-archive.mjs --json '<request>'
//   node scripts/stage-archive.mjs --request <root-relative-json>
//   [--root <project-root>]   # defaults to the current working directory
//
// The request is the closed entry request (see
// The request is the closed entry request (see
// `STAGE_ARCHIVE_COMMAND_REQUEST_KEYS`): `stage`, `delivery_cycle_id`,
// `description`, `canonical_root`, and optionally `execution_authorization` /
// `opening` / `paths` / `legacy_acceptance_ref`. The acceptance identity is
// assembled by the entry itself — no hand-typed Review refs. For the routine
// single-Stage form ① (no `opening`) `execution_authorization` is DERIVED by
// the entry from that Stage's own formal Review PASS unit and submitted in the
// same archive transaction; a request carrying `opening` (form ② batch
// retirement) must still carry its own artifact (§2.6.1).
//
// Output is ONE line of JSON: `{ok:true, result}` or
// `{ok:false, findings:[{code, step, message, ...}]}`. Exit codes: 0 when the
// archive + exit are verified (a converged replay included), 1 for a typed
// refusal. The wrapper never retries and never interprets an owner refusal.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXIT_OK = 0;
const EXIT_REFUSED = 1;
const EXIT_USAGE = 2;

// The ONE supported build command (`tech-spec/architecture.md#5`). It is a
// literal here on purpose: this wrapper's refusal exists precisely because the
// compiled Runtime module is MISSING, so it cannot read the command from the
// module it cannot load. Keep it in step with `package.json`'s `build` script
// (`tsc -b --force packages/kernel packages/runtime`): this is that command as
// a directly runnable `npx` invocation.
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

const failUsage = (message) => emit({ ok: false, findings: [{ code: 'STAGE_ARCHIVE_COMMAND.REQUEST_INVALID', step: 'preflight', message }] }, EXIT_USAGE);

const rootFlag = valueOf('--root');
const root = path.resolve(rootFlag === undefined ? process.cwd() : rootFlag);

const jsonFlag = valueOf('--json');
const requestFlag = valueOf('--request');
if (jsonFlag !== undefined && requestFlag !== undefined) {
  failUsage('pass exactly ONE of --json / --request (the entry takes ONE request per invocation)');
}
if (jsonFlag === undefined && requestFlag === undefined) {
  failUsage('usage: node scripts/stage-archive.mjs (--json \'<request>\' | --request <root-relative-json>) [--root <project-root>]');
}

let requestText;
try {
  if (jsonFlag !== undefined) requestText = jsonFlag;
  else {
    const absolute = path.resolve(root, requestFlag);
    if (!absolute.startsWith(root + path.sep)) {
      failUsage(`--request must stay inside the project root: ${JSON.stringify(requestFlag)}`);
    }
    requestText = fs.readFileSync(absolute, 'utf8');
  }
} catch (error) {
  failUsage(`the request could not be read: ${error instanceof Error ? error.message : String(error)}`);
}

let request;
try {
  request = JSON.parse(requestText);
} catch (error) {
  failUsage(`the request is not JSON: ${error instanceof Error ? error.message : String(error)}`);
}

// The Runtime module is resolved from THIS script's own repository, so the
// entry stays ONE command no matter which project root it is pointed at
// (`--root` selects the target repository, never the code that runs).
const scriptRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const commandModule = path.join(scriptRoot, 'packages', 'runtime', 'dist', 'stage-archive-command.js');
if (!fs.existsSync(commandModule)) {
  emit(
    {
      ok: false,
      findings: [
        {
          code: 'STAGE_ARCHIVE_COMMAND.RUNTIME_UNAVAILABLE',
          step: 'preflight',
          message: `the compiled Runtime entry is missing (${commandModule}); build it first (${SUPPORTED_BUILD_COMMAND})`,
        },
      ],
    },
    EXIT_REFUSED,
  );
}

const { runStageArchiveCommand, StageArchiveCommandError } = await import(`file://${commandModule}`);

try {
  const result = runStageArchiveCommand(root, request);
  emit({ ok: true, result }, EXIT_OK);
} catch (error) {
  if (error instanceof StageArchiveCommandError) {
    emit(
      {
        ok: false,
        findings: [
          {
            code: error.code,
            step: error.step,
            message: error.message,
            ...(error.blockages === undefined ? {} : { blockages: error.blockages }),
            ...(error.runtime === undefined ? {} : { runtime: error.runtime }),
            ...(error.mes === undefined ? {} : { mes: error.mes }),
            ...(error.acceptance === undefined ? {} : { acceptance: error.acceptance }),
            ...(error.residual_stale_comments === undefined ? {} : { residual_stale_comments: error.residual_stale_comments }),
          },
        ],
      },
      EXIT_REFUSED,
    );
  }
  emit(
    {
      ok: false,
      findings: [
        {
          code: 'STAGE_ARCHIVE_COMMAND.RUNTIME_FAILURE',
          step: 'preflight',
          message: error instanceof Error ? (error.stack ?? error.message) : String(error),
        },
      ],
    },
    EXIT_REFUSED,
  );
}
