// npm run check:fixtures — fails if any committed fixture leaks a user
// name, personal path, IP address, device name or serial number.
// ADR 0006, SPEC-SECURITY §8. The repo is treated as public.

import { readFileSync } from 'node:fs';
import { findKeyLeaks, findTextLeaks } from './lib/leak-patterns.ts';
import { fail, rel, walk } from './lib/walk.ts';

const problems: string[] = [];

for (const file of walk('fixtures')) {
  const text = readFileSync(file, 'utf8');
  for (const leak of findTextLeaks(text)) problems.push(`${rel(file)}: ${leak.kind} ${leak.detail}`);
  if (file.endsWith('.json')) {
    try {
      for (const leak of findKeyLeaks(JSON.parse(text))) problems.push(`${rel(file)}: ${leak.kind} ${leak.detail}`);
    } catch (e) {
      problems.push(`${rel(file)}: invalid JSON (${(e as Error).message})`);
    }
  }
}

fail(problems, 'fixtures contain no personal data');
