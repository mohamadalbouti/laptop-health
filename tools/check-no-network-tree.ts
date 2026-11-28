// npm run check:no-network-tree — the second half of the dependency-tree
// guarantee (ADR 0011 §7, ADR 0014 §E). check:no-network scans Cargo.lock,
// which lists every target's packages; this asks cargo for the tree it
// actually builds for each shipped target, with features resolved, and
// fails on any network package in it. Needs the Rust toolchain and the
// crates downloaded, so it runs in CI after the Rust steps, not in the gate.

import { spawnSync } from 'node:child_process';
import { scanTree } from './lib/no-network.ts';
import { SHIPPED_TARGETS } from './lib/no-network-unreachable.ts';
import { fail } from './lib/walk.ts';

const problems: string[] = [];
// Both feature sets: the default one (cargo build, tests) and every
// workspace feature on, which includes custom-protocol, the set
// `tauri build` packages. A feature enabled only at packaging time cannot
// slip a network package past the check.
const FEATURE_SETS: ReadonlyArray<readonly string[]> = [[], ['--all-features']];

for (const target of SHIPPED_TARGETS) for (const features of FEATURE_SETS) {
  const r = spawnSync(
    'cargo',
    ['tree', '--locked', '--workspace', ...features, '--target', target, '-e', 'normal,build,dev', '--prefix', 'none', '--format', '{p}'],
    { cwd: 'src-tauri', encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (r.status !== 0) {
    problems.push(`cargo tree --target ${target} failed (exit ${r.status ?? r.signal}): ${(r.stderr ?? '').trim().slice(0, 500)}`);
    continue;
  }
  const names = [...new Set(r.stdout.split(/\r?\n/).map((l) => l.trim().split(/\s+/)[0] ?? '').filter(Boolean))];
  if (names.length < 50) problems.push(`cargo tree --target ${target}: only ${names.length} packages, the output was not read`);
  problems.push(...scanTree(`${target} ${features.join(" ") || "(default features)"}`, names));
}
fail(problems, `no network package in the built tree (${SHIPPED_TARGETS.join(", ")}; default and all features)`);
