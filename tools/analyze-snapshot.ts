// npm run analyze -- <snapshot.json> [--profile dev] [--ai cloud] [--out out/analysis.json]
//
// Runs a real collector snapshot through the whole engine (normalize ->
// prepare -> evaluate) and prints what a person checking a new collector
// needs to see: schema repairs, every non-ok field with its source and
// reason, stage timings, section errors, and the headline results. The
// full analysis JSON goes to --out (default out/analysis.json).
//
// Local tool. Its input and output contain this machine's paths and
// addresses: keep them under out/ (gitignored), never in fixtures/.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { analyze } from '../src/engine/analyze.ts';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return (i > 0 ? process.argv[i + 1] : undefined) ?? fallback;
}

const file = process.argv[2];
if (!file || file.startsWith('--')) {
  console.error('usage: npm run analyze -- <snapshot.json> [--profile dev] [--ai cloud] [--out out/analysis.json]');
  process.exit(2);
}
const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
const a = analyze(raw, { profile: arg('--profile', 'dev'), aiUsage: arg('--ai', 'cloud') });
const out = arg('--out', 'out/analysis.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(a, null, 2)}\n`);

const isErr = (v: unknown): v is { status: 'error'; section: string } =>
  typeof v === 'object' && v !== null && (v as { status?: unknown }).status === 'error';

console.log(`schema: ${JSON.stringify(a.normalized.schema)}`);
console.log(`section errors: ${JSON.stringify(a.sectionErrors)}`);
console.log(`\nnormalizer issues (${a.normalized.issues.length}):`);
for (const i of a.normalized.issues.slice(0, 60)) console.log(`  ${i.code} ${i.path} — ${i.detail}`);

// Every non-ok field, read straight from the normalized snapshot so the
// collector's reason is visible too.
console.log('\nnon-ok fields:');
const walk = (node: unknown, path: string): void => {
  if (node === null || typeof node !== 'object') return;
  const o = node as Record<string, unknown>;
  if (typeof o.status === 'string' && typeof o.source === 'string' && 'value' in o) {
    if (o.status !== 'ok') {
      const raw = 'raw' in o ? ` raw=${JSON.stringify(o.raw)}` : '';
      console.log(`  ${path}: ${o.status}${o.reason ? `/${String(o.reason)}` : ''} (${o.source})${raw}`);
    }
    if (Array.isArray(o.value) && !/^(sample|autostart)\./.test(path)) {
      o.value.forEach((x, i) => walk(x, `${path}[${i}]`));
    }
    return;
  }
  if (Array.isArray(node)) return;
  for (const [k, v] of Object.entries(o)) walk(v, path ? `${path}.${k}` : k);
};
walk(a.normalized.snapshot, '');

const st = a.normalized.snapshot.collector.stageTimings;
console.log(`\nstages (${st.status}):`);
for (const s of st.value) console.log(`  ${s.stage.padEnd(18)} ${String(Math.round(s.ms)).padStart(6)} ms  ${s.status}`);

if (!isErr(a.diagnostics)) console.log(`\nfield counts: ${JSON.stringify(a.diagnostics.counts)}`);
console.log(`\nfull analysis written to ${out}`);
