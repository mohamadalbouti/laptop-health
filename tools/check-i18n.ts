// npm run check:i18n — every key exists in both languages, no value is
// empty, and every translation key referenced by reference data
// (src/data/*.json "notes") exists. SPEC-WINDOWS-V1 §2.

import { readFileSync } from 'node:fs';
import { fail, rel, walk } from './lib/walk.ts';

type Tree = { [k: string]: string | Tree };

function flatten(tree: Tree, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(tree)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') out.set(key, v);
    else for (const [kk, vv] of flatten(v, key)) out.set(kk, vv);
  }
  return out;
}

const load = (p: string) => flatten(JSON.parse(readFileSync(p, 'utf8')) as Tree);
const en = load('src/locales/en.json');
const ar = load('src/locales/ar.json');
const problems: string[] = [];

for (const k of en.keys()) if (!ar.has(k)) problems.push(`missing in ar.json: ${k}`);
for (const k of ar.keys()) if (!en.has(k)) problems.push(`missing in en.json: ${k}`);
for (const [lang, map] of [['en', en], ['ar', ar]] as const) {
  for (const [k, v] of map) if (v.trim() === '') problems.push(`empty value in ${lang}.json: ${k}`);
}

// Note keys used by reference data must resolve under "notes.".
for (const file of walk('src/data')) {
  if (!file.endsWith('.json')) continue;
  const text = readFileSync(file, 'utf8');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    continue; // malformed data files are reported by their own checks
  }
  const keys = new Set<string>();
  collectNotes(data, keys);
  for (const key of keys) {
    if (!en.has(`notes.${key}`)) problems.push(`${rel(file)}: note key "${key}" has no en.json entry notes.${key}`);
  }
}

// Message keys emitted by the engine (ADR 0010) must exist. A literal key
// must exist exactly; a template key with a dynamic tail
// (`ai.tier.cloud.${level}`) must match at least one key with that prefix.
// The runtime test src/engine/i18n-keys.test.ts covers the dynamic tails.
// The UI (ADR 0014 §A.5) is held to the same rule, with its own ui.* keys
// and the engine's; src/ui/i18n.test.ts renders every tab with every
// fixture in both languages and fails on any key looked up but missing.
const ENGINE_KEY = /['"`]((?:ai|risk|verdict|reco|diag|ui|app|notes)\.[a-zA-Z0-9_.]*?)(\$\{|['"`])/g;
const SOURCES = [...walk('src/engine'), ...walk('src/ui')].filter(
  (f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f),
);
for (const file of SOURCES) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(ENGINE_KEY)) {
    const key = m[1] ?? '';
    const dynamic = m[2] === '${';
    const ok = dynamic ? [...en.keys()].some((k) => k.startsWith(key)) : en.has(key);
    if (!ok) problems.push(`${rel(file)}: message key "${key}${dynamic ? '…' : ''}" has no en.json entry`);
  }
}

function collectNotes(v: unknown, into: Set<string>): void {
  if (Array.isArray(v)) v.forEach((x) => collectNotes(x, into));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (k === 'notes' && Array.isArray(x)) x.forEach((n) => typeof n === 'string' && into.add(n));
      else collectNotes(x, into);
    }
  }
}

fail(problems, `i18n keys match (en ${en.size}, ar ${ar.size})`);
