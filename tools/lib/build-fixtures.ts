// Builds every generated fixture as { relative path -> file text }.
// Inputs: the synthetic definitions in synth.ts and the sanitized real
// hardware under fixtures/hardware/ (written by tools/sanitize-fixture.ts).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Snapshot } from '../../schema/src/snapshot.ts';
import { toFixtureJson } from './fixture-json.ts';
import { consistencyProblems } from './fixture-consistency.ts';
import { DELIBERATELY_INCONSISTENT, SYNTHETIC, withSyntheticProcesses } from './synth.ts';

export const FIXTURES_DIR = 'fixtures';
export const SNAPSHOTS_DIR = join(FIXTURES_DIR, 'snapshots');
export const HARDWARE_DIR = join(FIXTURES_DIR, 'hardware');

/** Real machines: sanitized hardware file -> generated snapshot name. */
export const REAL = { 'real-ryzen-4700u': 'real-ryzen-4700u.json' } as const;

export class InconsistentFixtureError extends Error {}

/**
 * The problems a fixture is allowed to have: none, unless it is declared
 * in DELIBERATELY_INCONSISTENT, and then exactly those.
 */
export function unexpectedProblems(name: string, snapshot: unknown): string[] {
  const found = consistencyProblems(snapshot);
  const allowed = DELIBERATELY_INCONSISTENT[name] ?? [];
  const extra = found.filter((p) => !allowed.includes(p));
  // A deliberate fixture that lost its contradiction no longer tests the guard.
  const lost = allowed.filter((p) => !found.includes(p)).map((p) => `declared but not present: ${p}`);
  return [...extra, ...lost];
}

export function buildFixtures(root = '.'): Map<string, string> {
  const out = new Map<string, string>();
  const add = (name: string, snapshot: Snapshot) => {
    const problems = unexpectedProblems(name, snapshot);
    if (problems.length > 0) {
      throw new InconsistentFixtureError(`${name} is internally inconsistent:\n  ${problems.join('\n  ')}`);
    }
    out.set(join(SNAPSHOTS_DIR, `${name}.json`), toFixtureJson(snapshot));
  };
  for (const [name, hwFile] of Object.entries(REAL)) {
    const hw = JSON.parse(readFileSync(join(root, HARDWARE_DIR, hwFile), 'utf8')) as Snapshot;
    add(name, withSyntheticProcesses(hw));
  }
  for (const [name, make] of Object.entries(SYNTHETIC)) add(name, make());
  return out;
}
