// scripts/executed-files-reporter.mjs
//
// node:test REPORTER that prints the set of test FILES the run actually
// executed — derived from the runner's own per-test events, never from a
// declared membership list.
//
// # PO: PO-S66-A-01（集合守恒必须按实际执行输出逐文件核对）
//
// Usage (the channel runner wires this):
//   node --test --test-reporter=spec --test-reporter-destination=stdout \
//     --test-reporter=<this file> --test-reporter-destination=stdout <files...>
//
// Output, one line per executed file (sorted, repository-relative):
//   # EXECUTED-FILES count=<n>
//   # EXECUTED-FILE <repo-relative path>
//
// The reporter only writes to stdout; it never touches Git or the worktree.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const toRepoRelative = (file) => path.relative(repoRoot, file).split(path.sep).join('/');

export default async function* executedFilesReporter(source) {
  const executed = new Set();
  for await (const event of source) {
    const file = event !== null && typeof event === 'object' ? event.data?.file : undefined;
    if (typeof file === 'string' && file !== '') executed.add(toRepoRelative(file));
  }
  const sorted = [...executed].sort();
  yield `# EXECUTED-FILES count=${sorted.length}\n`;
  for (const relative of sorted) yield `# EXECUTED-FILE ${relative}\n`;
}
