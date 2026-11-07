// Generates schema/snapshot.json from the TypeBox source (ADR 0004).
//   npm run gen:schema    write the file
//   npm run check:schema  fail if the committed file differs (drift guard)

import { readFileSync, writeFileSync } from 'node:fs';
import { SCHEMA_VERSION, Snapshot } from '../schema/src/index.ts';

const OUT = 'schema/snapshot.json';

export function renderSchema(): string {
  const json = { ...JSON.parse(JSON.stringify(Snapshot)), 'x-lh-schema-version': SCHEMA_VERSION };
  return JSON.stringify(json, null, 2) + '\n';
}

const mode = process.argv[2] ?? 'write';
const fresh = renderSchema();

if (mode === 'check') {
  let current = '';
  try {
    current = readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n');
  } catch {
    /* missing file counts as drift */
  }
  if (current !== fresh) {
    console.error(`✗ ${OUT} is out of date with schema/src. Run: npm run gen:schema`);
    process.exit(1);
  }
  console.log(`✓ ${OUT} matches schema/src (schemaVersion ${SCHEMA_VERSION})`);
} else {
  writeFileSync(OUT, fresh);
  console.log(`wrote ${OUT}`);
}
