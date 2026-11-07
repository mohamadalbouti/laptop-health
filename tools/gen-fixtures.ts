// npm run gen:fixtures  — (re)write fixtures/snapshots/*.json
// Drift between this output and the committed files fails
// tools/fixtures.test.ts, so edit synth.ts and regenerate, never by hand.

import { mkdirSync, writeFileSync } from 'node:fs';
import { buildFixtures, SNAPSHOTS_DIR } from './lib/build-fixtures.ts';

mkdirSync(SNAPSHOTS_DIR, { recursive: true });
for (const [path, text] of buildFixtures()) {
  writeFileSync(path, text);
  console.log(`✓ ${path}`);
}
