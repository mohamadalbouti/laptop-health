// The fixture guard (ADR 0006): every committed fixture is free of personal
// data, and every snapshot or sanitized hardware file is internally
// consistent. Shared by `npm run check:fixtures` (CI) and
// tools/fixture-scan.test.ts (the local pre-commit gate), so the privacy
// guard runs before every commit without a separate process.

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { unexpectedProblems } from './build-fixtures.ts';
import { findKeyLeaks, findTextLeaks } from './leak-patterns.ts';
import { rel, walk } from './walk.ts';

export function scanFixtures(root = 'fixtures'): string[] {
  const problems: string[] = [];
  for (const file of walk(root)) {
    const text = readFileSync(file, 'utf8');
    for (const leak of findTextLeaks(text)) problems.push(`${rel(file)}: ${leak.kind} ${leak.detail}`);
    if (!file.endsWith('.json')) continue;
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (e) {
      problems.push(`${rel(file)}: invalid JSON (${(e as Error).message})`);
      continue;
    }
    for (const leak of findKeyLeaks(json)) problems.push(`${rel(file)}: ${leak.kind} ${leak.detail}`);
    // Snapshots and sanitized hardware carry collectedAt; goldens do not.
    if (/[\\/](snapshots|hardware)[\\/]/.test(file)) {
      for (const p of unexpectedProblems(basename(file, '.json'), json)) problems.push(`${rel(file)}: inconsistent: ${p}`);
    }
  }
  return problems;
}
