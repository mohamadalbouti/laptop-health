// npx tsx tools/sanitize-fixture.ts <snapshot.json> <out.json>
// npx tsx tools/sanitize-fixture.ts <laptop-report.html> <out.json> [--memory-type N] [--form-factor N]
//
// Builds a sanitized hardware fixture (ADR 0006) from a collector snapshot
// (lh-collect --out, the current schema) or from a v3 report. Only the
// hardware section survives; see tools/lib/sanitize.ts.
// --memory-type restores the raw SMBIOS code that v3 dropped to "-"; a
// collector snapshot carries the raw code already.

import { readFileSync, writeFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { SanitizeError, sanitizeCollectorSnapshot, sanitizeV3Report } from './lib/sanitize.ts';
import type { V3Overrides } from './lib/v3-to-snapshot.ts';

const args = process.argv.slice(2);
const positional: string[] = [];
const overrides: V3Overrides = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--memory-type') overrides.smbiosMemoryType = Number(args[++i]);
  else if (a === '--form-factor') overrides.formFactor = Number(args[++i]);
  else if (a !== undefined) positional.push(a);
}

const [input, output] = positional;
if (!input || !output) {
  console.error('usage: tsx tools/sanitize-fixture.ts <snapshot.json | laptop-report.html> <out.json> [--memory-type N] [--form-factor N]');
  process.exit(2);
}

try {
  const text = readFileSync(input, 'utf8').replace(/^\uFEFF/, '');
  // The machine and account running this are the ones in the capture.
  const local = [hostname(), userInfo().username].filter((x) => x.length >= 3);
  const { json } = /\.json$/i.test(input) ? sanitizeCollectorSnapshot(JSON.parse(text) as unknown, local) : sanitizeV3Report(text, overrides);
  writeFileSync(output, json);
  console.log(`✓ wrote sanitized fixture ${output}`);
} catch (e) {
  console.error(`✗ ${e instanceof SanitizeError ? e.message : String(e)}`);
  process.exit(1);
}
