// npx tsx tools/sanitize-fixture.ts <laptop-report.html> <out.json> [--memory-type N] [--form-factor N]
//
// Builds a sanitized hardware fixture from a v3 report (ADR 0006).
// Only the hardware section survives; see tools/lib/v3-to-snapshot.ts.
// --memory-type restores the raw SMBIOS code that v3 dropped to "-"
// (read it live with the new collector or from Win32_PhysicalMemory).

import { readFileSync, writeFileSync } from 'node:fs';
import { SanitizeError, sanitizeV3Report } from './lib/sanitize.ts';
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
  console.error('usage: tsx tools/sanitize-fixture.ts <laptop-report.html> <out.json> [--memory-type N] [--form-factor N]');
  process.exit(2);
}

try {
  const { json } = sanitizeV3Report(readFileSync(input, 'utf8'), overrides);
  writeFileSync(output, json);
  console.log(`✓ wrote sanitized fixture ${output}`);
} catch (e) {
  console.error(`✗ ${e instanceof SanitizeError ? e.message : String(e)}`);
  process.exit(1);
}
