// npm run check:dev-fallback — ADR 0013 §4, layer 3: the development peer
// check (and the development Unlock fixture, ADR 0014 §D) must be
// impossible to ship. Scans the BUILT binaries of both
// profiles for the marker in dev_peer.rs: present in every debug binary
// that links the elevation code, absent from every release one, in UTF-8
// and UTF-16LE. The logic and its tests are in tools/lib/dev-fallback.ts.
//
// Needs both builds first (CI does this; too slow for the local gate):
//   cargo build --locked --bins            (in src-tauri)
//   cargo build --locked --release --bins  (in src-tauri)

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { judgeBinary, readMarker, type Profile } from './lib/dev-fallback.ts';
import { fail } from './lib/walk.ts';

const TARGET = 'src-tauri/target';
const PROFILES: Profile[] = ['debug', 'release'];

// Each development-only module, and every binary that links it.
const MODULES: ReadonlyArray<{ source: string; binaries: readonly string[] }> = [
  // ADR 0013 §4: the helper and its command-line clients. The helper is
  // the one that matters most; the clients would accept an unsigned helper.
  // laptop-health.exe is not listed: its debug build never reaches the
  // helper (Unlock returns the fixture below), so the linker drops the
  // client and with it the marker; its release build links the same client
  // code as lh-unlock.exe, checked here.
  {
    source: 'src-tauri/collector-standard/src/elevation/dev_peer.rs',
    binaries: ['lh-elevated.exe', 'lh-unlock.exe', 'lh-collect.exe'],
  },
  // ADR 0014 §D: Unlock returns a synthetic snapshot in a debug build.
  { source: 'src-tauri/src/dev_unlock.rs', binaries: ['laptop-health.exe'] },
];

const problems: string[] = [];
let checked = 0;
for (const { source, binaries } of MODULES) {
  const marker = readMarker(readFileSync(source, 'utf8'));
  for (const profile of PROFILES) {
    for (const name of binaries) {
      const path = join(TARGET, profile, name);
      checked++;
      if (!existsSync(path)) {
        problems.push(`${path} missing: build both profiles first (see this file's header)`);
        continue;
      }
      problems.push(...judgeBinary(`${name} [${source}]`, profile, readFileSync(path), marker));
    }
  }
}
fail(problems, `development-only modules present in debug, absent from release (${checked} binary checks, UTF-8 and UTF-16)`);
