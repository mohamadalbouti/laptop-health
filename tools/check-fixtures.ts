// npm run check:fixtures — fails if any committed fixture leaks a user
// name, personal path, IP address, device name or serial number
// (ADR 0006, SPEC-SECURITY §8; the repo is treated as public), or if a
// snapshot fixture is internally inconsistent (tools/lib/fixture-consistency.ts).

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { unexpectedProblems } from './lib/build-fixtures.ts';
import { findKeyLeaks, findTextLeaks } from './lib/leak-patterns.ts';
import { fail, rel, walk } from './lib/walk.ts';

const problems: string[] = [];

for (const file of walk('fixtures')) {
  const text = readFileSync(file, 'utf8');
  for (const leak of findTextLeaks(text)) problems.push(`${rel(file)}: ${leak.kind} ${leak.detail}`);
  if (file.endsWith('.json')) {
    try {
      const json = JSON.parse(text) as unknown;
      for (const leak of findKeyLeaks(json)) problems.push(`${rel(file)}: ${leak.kind} ${leak.detail}`);
      // Snapshots and sanitized hardware carry collectedAt; goldens do not.
      if (/[\\/](snapshots|hardware)[\\/]/.test(file)) {
        for (const p of unexpectedProblems(basename(file, '.json'), json)) problems.push(`${rel(file)}: inconsistent: ${p}`);
      }
    } catch (e) {
      problems.push(`${rel(file)}: invalid JSON (${(e as Error).message})`);
    }
  }
}

fail(problems, 'fixtures contain no personal data and are internally consistent');
