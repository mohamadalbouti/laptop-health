// Loads committed fixtures for engine tests (golden inputs, ADR 0006).

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeSnapshot } from '../../src/engine/normalize.ts';
import type { Snapshot } from '../../schema/src/snapshot.ts';

const DIR = 'fixtures/snapshots';

export const FIXTURE_NAMES: string[] = readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.replace(/\.json$/, ''))
  .sort();

export function rawFixture(name: string): unknown {
  return JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8')) as unknown;
}

export function fixture(name: string): Snapshot {
  return normalizeSnapshot(rawFixture(name)).snapshot;
}
