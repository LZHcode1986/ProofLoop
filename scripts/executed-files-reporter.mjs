// scripts/executed-files-reporter.mjs
//
// node:test REPORTER that prints the set of test FILES the run actually
// executed and the identity of every failure it reported — derived from the
// runner's own per-test events, never from a declared membership list.
//
// # PO: PO-S66-A-01（集合守恒必须按实际执行输出逐文件核对）,
//       PO-S132-A-01, PO-S132-A-02（全量留证按实际运行集合与失败身份对账）
//
// Authority (owners, not restated here):
//   - tech-spec/acceptance.md#/entities/STATIC-56（全量入口实际执行集合）,
//   - tech-spec/contracts.md#/entities/full-regression-contract（失败身份由实际运行输出生成）.
//
// Usage (the channel runner wires this):
//   node --test --test-reporter=spec --test-reporter-destination=stdout \
//     --test-reporter=<this file> --test-reporter-destination=stdout <files...>
//
// Output, in this order:
//   # EXECUTED-FILES count=<n>
//   # EXECUTED-FILE <path>
//   # FAILED-TESTS count=<n>
//   # FAILED-TEST {"path":<path>,"name":<full case identity>,"kind":"test"|"suite"}
//
// Paths are relative to the directory the run was started in (`process.cwd()`,
// which the channel and the artifact producer both set to the validated tree
// root), with `/` separators. A failure's `name` is its complete case identity:
// the nesting names of the run joined with ` > `, so a case inside a suite is
// distinguishable from a same-named top-level case. `kind` is the kind the
// runner reported for that case: `suite` for a suite whose own hook failed,
// otherwise `test`.
//
// The reporter only writes to stdout; it never touches Git or the worktree.
//
// # PO-S132-A-02

import path from 'node:path';

const toRunRelative = (file) => path.relative(process.cwd(), file).split(path.sep).join('/');

export default async function* executedFilesReporter(source) {
  const executed = new Set();
  const failures = [];
  // The runner interleaves the events of concurrently executed files (the full
  // channel runs with `--test-concurrency`), so nesting names are tracked per
  // file instead of in one global stack.
  const stacks = new Map();
  for await (const event of source) {
    const data = event !== null && typeof event === 'object' ? event.data : undefined;
    if (data === undefined || data === null) continue;
    if (typeof data.file !== 'string' || data.file === '') continue;
    const file = toRunRelative(data.file);
    executed.add(file);
    const nesting = Number.isInteger(data.nesting) ? data.nesting : 0;
    const stack = stacks.get(file) ?? [];
    if (event.type === 'test:start') {
      stack[nesting] = data.name;
      stack.length = nesting + 1;
      stacks.set(file, stack);
      continue;
    }
    if (event.type === 'test:fail' && typeof data.name === 'string') {
      const ancestors = stack.slice(0, nesting);
      failures.push({
        path: file,
        name: [...ancestors, data.name].join(' > '),
        kind: data.details !== undefined && data.details !== null && data.details.type === 'suite' ? 'suite' : 'test',
      });
    }
  }
  const sorted = [...executed].sort();
  yield `# EXECUTED-FILES count=${sorted.length}\n`;
  for (const relative of sorted) yield `# EXECUTED-FILE ${relative}\n`;
  yield `# FAILED-TESTS count=${failures.length}\n`;
  for (const failure of failures) yield `# FAILED-TEST ${JSON.stringify(failure)}\n`;
}