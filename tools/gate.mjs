// npm run gate — the pre-commit gate (.githooks/pre-commit). Target < 15 s cold.
//
// Three independent checks, run in PARALLEL, not in sequence:
//   security  SPEC-SECURITY §5 rules on staged files (tools/lint-staged-security.mjs)
//   types     tsc --noEmit
//   tests     vitest, without the ESLint config test (it runs in CI)
// tsc and the security lint are single-threaded; vitest uses the remaining
// cores. Wall time is the slowest check, not the sum.
//
// Each check's output is buffered and printed whole when it finishes, so
// the outputs do not interleave. Exit code is non-zero if any check fails.
// Everything else (full ESLint, schema drift, i18n, cpudb, no-network,
// source chars, npm audit) runs in CI: .github/workflows/ci.yml.

import { spawn } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { performance } from 'node:perf_hooks';
import process from 'node:process';

const node = process.execPath;
const CHECKS = [
  ['security', [node, 'tools/lint-staged-security.mjs']],
  ['types', [node, 'node_modules/typescript/bin/tsc', '--noEmit']],
  ['tests', [node, 'node_modules/vitest/vitest.mjs', 'run', '--exclude', 'tools/eslint-security.test.ts']],
];

const started = performance.now();
const run = ([name, [cmd, ...args]]) =>
  new Promise((resolve) => {
    const t = performance.now();
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FORCE_COLOR: '1' } });
    const chunks = [];
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => chunks.push(c));
    child.on('error', (e) => resolve({ name, code: 1, out: String(e), secs: 0 }));
    child.on('close', (code) =>
      resolve({ name, code: code ?? 1, out: Buffer.concat(chunks).toString('utf8'), secs: (performance.now() - t) / 1000 }),
    );
  });

const results = await Promise.all(CHECKS.map(run));
let failed = false;
for (const r of results) {
  const ok = r.code === 0;
  if (!ok) {
    failed = true;
    process.stdout.write(`\n── ${r.name} ──\n${r.out}`);
  }
  process.stdout.write(`${ok ? '✓' : '✗'} ${r.name} (${r.secs.toFixed(1)} s)\n`);
}
process.stdout.write(`gate ${failed ? 'FAILED' : 'passed'} in ${((performance.now() - started) / 1000).toFixed(1)} s\n`);
process.exit(failed ? 1 : 0);
