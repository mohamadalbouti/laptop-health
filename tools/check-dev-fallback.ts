// npm run check:dev-fallback — ADR 0013 §4, layer 3: the development peer
// check must be impossible to ship. Scans the BUILT binaries of both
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

const DEV_PEER = 'src-tauri/collector-standard/src/elevation/dev_peer.rs';
const TARGET = 'src-tauri/target';
// Every binary that links lh_collector::elevation (the helper and both
// clients). The helper is the one that matters most; the clients would
// accept an unsigned helper.
const BINARIES = ['lh-elevated.exe', 'lh-unlock.exe', 'lh-collect.exe'];
const PROFILES: Profile[] = ['debug', 'release'];

const marker = readMarker(readFileSync(DEV_PEER, 'utf8'));
const problems: string[] = [];
for (const profile of PROFILES) {
  for (const name of BINARIES) {
    const path = join(TARGET, profile, name);
    if (!existsSync(path)) {
      problems.push(`${path} missing: build both profiles first (see this file's header)`);
      continue;
    }
    problems.push(...judgeBinary(name, profile, readFileSync(path), marker));
  }
}
fail(problems, `development peer check present in debug, absent from release (${BINARIES.length} binaries, UTF-8 and UTF-16)`);
