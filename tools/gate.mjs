// npm run gate — the pre-commit gate (.githooks/pre-commit). Target < 15 s cold.
//
// Three independent checks, run in PARALLEL, not in sequence:
//   security  SPEC-SECURITY §5 rules on staged files (tools/lint-staged-security.mjs)
//   types     tsc --noEmit
//   tests     vitest, without the ESLint config test (it runs in CI)
// tsc and the security lint are single-threaded; vitest uses the remaining
// cores. Wall time is the slowest check, not the sum.
//
// A gate nobody understands gets skipped with --no-verify. So on failure
// it always says WHICH check failed and WHY: the check's name, its command,
// its exit code (or the signal that killed it), and its full stdout and
// stderr, each captured separately per check. The last line repeats the
// names, so even a truncated terminal shows them.
//
// Everything else (full ESLint, schema drift, i18n, cpudb, no-network,
// source chars, npm audit) runs in CI: .github/workflows/ci.yml.
//
// Watchdog: a check still running after GATE_TIMEOUT_MS (default 5 min) is
// killed and reported as a hang, by name. vitest's own per-test limit
// cannot stop a synchronous infinite loop; this can.
//
// GATE_ONLY=types,tests runs a subset (for debugging the gate itself).

import { spawn, spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';

const node = process.execPath;
const ALL_CHECKS = [
  { name: 'security', cmd: [node, 'tools/lint-staged-security.mjs'] },
  { name: 'types', cmd: [node, 'node_modules/typescript/bin/tsc', '--noEmit', '--pretty'] },
  { name: 'tests', cmd: [node, 'node_modules/vitest/vitest.mjs', 'run', '--exclude', 'tools/eslint-security.test.ts'] },
];
const only = process.env.GATE_ONLY?.split(',').map((s) => s.trim());
const CHECKS = only ? ALL_CHECKS.filter((c) => only.includes(c.name)) : ALL_CHECKS;

const TIMEOUT_MS = Number(process.env.GATE_TIMEOUT_MS) > 0 ? Number(process.env.GATE_TIMEOUT_MS) : 5 * 60_000;
const secs = (t) => ((performance.now() - t) / 1000).toFixed(1);

/** Run one check; never rejects. */
function run({ name, cmd: [cmd, ...args] }) {
  return new Promise((resolve) => {
    const t = performance.now();
    const stdout = [];
    const stderr = [];
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FORCE_COLOR: '1' } });
    } catch (e) {
      resolve({ name, args, ok: false, why: `could not start: ${String(e)}`, stdout: '', stderr: '', time: secs(t) });
      return;
    }
    child.stdout.on('data', (c) => stdout.push(c));
    child.stderr.on('data', (c) => stderr.push(c));
    let spawnError = null;
    let timedOut = false;
    const watchdog = setTimeout(() => {
      timedOut = true;
      // The whole tree: vitest's workers are child processes of its own.
      if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else child.kill('SIGKILL');
    }, TIMEOUT_MS);
    child.on('error', (e) => (spawnError = e));
    child.on('close', (code, signal) => {
      clearTimeout(watchdog);
      const ok = code === 0 && !signal && !spawnError && !timedOut;
      const why = spawnError
        ? `could not start: ${String(spawnError)}`
        : timedOut
          ? `still running after ${TIMEOUT_MS / 1000} s, killed (a hang?)`
          : signal
            ? `killed by signal ${signal}`
            : `exit code ${code}`;
      resolve({
        name,
        args,
        ok,
        why,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        time: secs(t),
      });
    });
  });
}

const started = performance.now();
const results = await Promise.all(CHECKS.map(run));
const failed = results.filter((r) => !r.ok);

for (const r of results) process.stdout.write(`${r.ok ? '✓' : '✗'} ${r.name} (${r.time} s)${r.ok ? '' : ` — ${r.why}`}\n`);

for (const r of failed) {
  const bar = '═'.repeat(60);
  process.stdout.write(`\n${bar}\n✗ FAILED: ${r.name} — ${r.why}\n  command: node ${r.args.join(' ')}\n${bar}\n`);
  process.stdout.write(`── ${r.name}: stdout ──\n${r.stdout.trimEnd() || '(empty)'}\n`);
  process.stdout.write(`── ${r.name}: stderr ──\n${r.stderr.trimEnd() || '(empty)'}\n`);
  process.stdout.write(`── end of ${r.name} ──\n`);
}

process.stdout.write(
  failed.length === 0
    ? `gate passed in ${secs(started)} s\n`
    : `gate FAILED in ${secs(started)} s: ${failed.map((r) => `${r.name} (${r.why})`).join(', ')}\n`,
);
process.exit(failed.length === 0 ? 0 : 1);
