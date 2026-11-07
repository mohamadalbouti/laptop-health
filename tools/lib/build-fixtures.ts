// Builds every generated fixture as { relative path -> file text }.
// Inputs: the synthetic definitions in synth.ts and the sanitized real
// hardware under fixtures/hardware/ (written by tools/sanitize-fixture.ts).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Snapshot } from '../../schema/src/snapshot.ts';
import { toFixtureJson } from './fixture-json.ts';
import { SYNTHETIC, withSyntheticProcesses } from './synth.ts';

export const FIXTURES_DIR = 'fixtures';
export const SNAPSHOTS_DIR = join(FIXTURES_DIR, 'snapshots');
export const HARDWARE_DIR = join(FIXTURES_DIR, 'hardware');

/** Real machines: sanitized hardware file -> generated snapshot name. */
export const REAL = { 'real-ryzen-4700u': 'real-ryzen-4700u.json' } as const;

export function buildFixtures(root = '.'): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, hwFile] of Object.entries(REAL)) {
    const hw = JSON.parse(readFileSync(join(root, HARDWARE_DIR, hwFile), 'utf8')) as Snapshot;
    out.set(join(SNAPSHOTS_DIR, `${name}.json`), toFixtureJson(withSyntheticProcesses(hw)));
  }
  for (const [name, make] of Object.entries(SYNTHETIC)) {
    out.set(join(SNAPSHOTS_DIR, `${name}.json`), toFixtureJson(make()));
  }
  return out;
}
