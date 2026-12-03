// npm run gen:notices   — writes the third-party notices (ADR 0027). Runs
//                         before every `tauri build` (beforeBuildCommand).
// npm run check:licenses — CI: fails on a license the policy does not allow,
//                         and when the committed notices are out of date.
//
// What is listed is what is built: the crates cargo links into
// laptop-health.exe, and the npm packages whose code is in the real bundle.
// The license check is wider: build tools of the Rust workspace too.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { build } from 'vite';
import { buildNotices, checkLicenses, cleanText, isLicenseFile, noticesText, type Notices, type Pkg, type Policy } from './lib/licenses.ts';
import { SHIPPED_TARGETS } from './lib/no-network-unreachable.ts';
import { fail } from './lib/walk.ts';

const JSON_OUT = 'src/data/third-party-notices.json';
const TXT_OUT = 'THIRD-PARTY-NOTICES.txt';
const TEXTS = 'packaging/licenses';
const policy = JSON.parse(readFileSync(join(TEXTS, 'policy.json'), 'utf8')) as Policy;

type Found = Pkg & { dir: string };

const cargo = (...args: string[]): string =>
  execFileSync('cargo', args, { cwd: 'src-tauri', encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });

interface Meta {
  workspace_members: string[];
  packages: Array<{ id: string; name: string; version: string; license: string | null; manifest_path: string }>;
}
const meta = JSON.parse(cargo('metadata', '--locked', '--format-version', '1')) as Meta;
const crates = new Map<string, Found>();
for (const p of meta.packages) {
  if (meta.workspace_members.includes(p.id)) continue;
  crates.set(`${p.name} v${p.version}`, {
    name: p.name, version: p.version, license: p.license, source: `https://crates.io/crates/${p.name}/${p.version}`, dir: dirname(p.manifest_path),
  });
}
const own = new Set(meta.packages.filter((p) => meta.workspace_members.includes(p.id)).map((p) => `${p.name} v${p.version}`));

function tree(...args: string[]): Found[] {
  const keys = new Set<string>();
  for (const target of SHIPPED_TARGETS) {
    for (const l of cargo('tree', '--locked', '--target', target, '--prefix', 'none', '--format', '{p}', ...args).split(/\r?\n/)) {
      const m = /^(\S+ v\S+)/.exec(l);
      if (m) keys.add(m[1]!);
    }
  }
  return [...keys].filter((k) => !own.has(k)).map((k) => crates.get(k) ?? die(`cargo tree names ${k}, cargo metadata does not`));
}

function die(msg: string): never {
  console.error(`notices: ${msg}`);
  process.exit(1);
}

/** npm packages with code in the built UI, read from the bundle itself. */
async function bundled(): Promise<Found[]> {
  const result = await build({ configFile: 'vite.config.ts', logLevel: 'error', build: { write: false } });
  const names = new Set<string>();
  for (const out of [result].flat()) {
    if (!('output' in out)) continue;
    for (const chunk of out.output) {
      if (chunk.type !== 'chunk') continue;
      for (const [id, m] of Object.entries(chunk.modules)) {
        const path = id.replace(/\\/g, '/');
        // Helpers the build tools add to the bundle: "\0vite/…", "\0rolldown/…".
        const helper = id.startsWith('\0') ? /^\0(?:\/@?)?([a-z-]+)\//.exec(path)?.[1] : undefined;
        const pkg = helper ?? /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path)?.[1];
        if (pkg && m.renderedLength > 0) names.add(pkg);
        else if (!pkg && id.startsWith('\0')) die(`a bundled module of unknown origin: ${JSON.stringify(id)}`);
      }
    }
  }
  return [...names].map((name) => {
    const dir = join('node_modules', name);
    const p = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version: string; license?: string };
    return { name, version: p.version, license: p.license ?? null, source: `https://www.npmjs.com/package/${name}/v/${p.version}`, dir };
  });
}

function textsOf(p: Found): string[] {
  const given = policy.missingTexts[p.name];
  const files = readdirSync(p.dir).filter((f) => isLicenseFile(f) && statSync(join(p.dir, f)).isFile()).sort();
  if (given) {
    // A crate that starts to ship its own text no longer needs ours.
    if (files.length > 0) die(`${p.name} ${p.version} ships ${files.join(', ')}: drop it from missingTexts`);
    return [cleanText(readFileSync(join(TEXTS, given), 'utf8'))];
  }
  if (files.length === 0) die(`${p.name} ${p.version} ships no license file: add its text to ${TEXTS} (missingTexts)`);
  return files
    .map((f) => cleanText(readFileSync(join(p.dir, f), 'utf8')))
    // Build tools list what they themselves bundle; only their own license is about our helpers.
    .map((x) => cleanText(x.split(/^# Licenses of bundled dependencies$/m)[0]!))
    // SPDX tag files name the license and carry no text of it.
    .filter((x) => !x.startsWith('SPDXVersion:'));
}

const linked = tree('-p', 'laptop-health', '--features', 'custom-protocol', '-e', 'normal,no-proc-macro');
const built = tree('--workspace', '--all-features', '-e', 'normal,build');
const npm = await bundled();
if (linked.length < 50 || built.length < linked.length || npm.length < 3) die(`implausible inventory: ${linked.length} linked, ${built.length} built, ${npm.length} npm`);

const present = new Set([...linked, ...npm].map((p) => `${p.name}@${p.version}`));
const rustc = execFileSync('rustc', ['--version'], { cwd: 'src-tauri', encoding: 'utf8' }).split(' ')[1]!;
const inside = policy.inside.map((e) => {
  if (e.carriedBy && !present.has(e.carriedBy)) die(`"${e.name}" was recorded for ${e.carriedBy}, which is no longer in the build: check it again`);
  return { ...e, version: e.version === 'rustc' ? rustc : e.version, texts: e.texts.map((f) => cleanText(readFileSync(join(TEXTS, f), 'utf8'))) };
});

const problems = checkLicenses([...new Map([...linked, ...built, ...npm, ...inside].map((p) => [`${p.name}@${p.version}`, p])).values()], policy);
fail(problems, `licenses allowed (${linked.length} linked crates, ${built.length} in the Rust build, ${npm.length} npm packages)`);

const notices = buildNotices([...linked, ...npm].map((p) => ({ ...p, texts: textsOf(p) })).concat(inside.map((e) => ({ ...e, dir: '' }))));

if (process.argv[2] === 'check') {
  // The compiler is "stable", so CI may have a newer one; its notice is the same.
  const anyRustc = (n: Notices): string => JSON.stringify({ ...n, packages: n.packages.map((p) => (p.name === 'Rust standard library' ? { ...p, version: '' } : p)) });
  const committed = existsSync(JSON_OUT) ? (JSON.parse(readFileSync(JSON_OUT, 'utf8')) as Notices) : null;
  const stale: string[] = [];
  if (!committed || anyRustc(committed) !== anyRustc(notices)) stale.push(`${JSON_OUT} is out of date: npm run gen:notices`);
  if (committed && readFileSync(TXT_OUT, 'utf8') !== noticesText(committed)) stale.push(`${TXT_OUT} does not match ${JSON_OUT}: npm run gen:notices`);
  fail(stale, `notices up to date (${notices.packages.length} components, ${notices.texts.length} texts)`);
} else {
  writeFileSync(JSON_OUT, `${JSON.stringify(notices, null, 1)}\n`, 'utf8');
  writeFileSync(TXT_OUT, noticesText(notices), 'utf8');
  console.log(`notices: ${notices.packages.length} components, ${notices.texts.length} texts`);
}
