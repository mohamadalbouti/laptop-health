// npm run check:no-network — SPEC-SECURITY §9: "no network" is enforced,
// not promised. Fails if the engine or the Rust side names a socket, a
// network client or a URL, or if Cargo.lock contains a network package.
// The rules and their tests are in tools/lib/no-network.ts (ADR 0011 §7).
//
// The only future exception is the auto-updater. It must live in exactly
// the file listed in EXEMPT_FILES and carry the EXEMPT_MARKER comment
// explaining why. Adding a file to EXEMPT_FILES needs an ADR.

import { readFileSync } from 'node:fs';
import { scanCargoLock, scanSource, staleUnreachable } from './lib/no-network.ts';
import { UNREACHABLE } from './lib/no-network-unreachable.ts';
import { fail, rel, walk } from './lib/walk.ts';

const ROOTS = ['src/engine', 'src/ui', 'src-tauri'];
const SKIP_DIRS = new Set(['target', 'node_modules', 'gen']);
const SCANNED_EXT = /\.(ts|tsx|js|mjs|cjs|rs|toml|json)$/;

const EXEMPT_FILES = new Set<string>([
  // e.g. 'src-tauri/src/updater.rs' — none yet.
]);
const EXEMPT_MARKER = 'network-exception:';

// Tests may name forbidden APIs to prove the check works.
const isTest = (p: string) => /\.test\.(ts|tsx)$/.test(p) || p.includes('/tests/');

const problems: string[] = [];

for (const root of ROOTS) {
  for (const file of walk(root, SKIP_DIRS)) {
    const path = rel(file);
    if (path.endsWith('/Cargo.lock') || path === 'Cargo.lock') {
      const text = readFileSync(file, 'utf8');
      problems.push(...scanCargoLock(path, text, UNREACHABLE));
      for (const n of staleUnreachable(text, UNREACHABLE)) {
        problems.push(`tools/lib/no-network-unreachable.ts: "${n}" is not a forbidden package in ${path}; remove it from the list`);
      }
      continue;
    }
    if (!SCANNED_EXT.test(path) || isTest(path)) continue;
    const text = readFileSync(file, 'utf8');
    if (EXEMPT_FILES.has(path) && text.includes(EXEMPT_MARKER)) continue;
    problems.push(...scanSource(path, text));
  }
}

fail(problems, 'no network access in src/engine, src/ui or src-tauri');
