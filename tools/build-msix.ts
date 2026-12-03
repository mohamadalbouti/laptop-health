// npm run build:msix — the Store package (ADR 0020).
//
// 1. The npm script makes the release build first, every time (ADR 0025 §3):
//    packing whatever exe was already there once shipped an older one.
// 2. Refuses a debug binary (development modules, ADR 0013 §4 / 0014 §D).
// 3. Stages exactly PACKAGE_FILES plus the rendered manifest.
// 4. Packs with makeappx.exe from the Windows SDK (MAKEAPPX overrides the path).
// 5. Unpacks the result and checks every file is there, unchanged, and
//    nothing else is (no lh-elevated.exe, ADR 0019 §2).
//
// Output: src-tauri/target/msix/SpecFit_<version>_x64.msix, unsigned: the
// Store signs it. Local install of an unsigned package: see ADR 0020 §5.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { judgeBinary, readMarker } from './lib/dev-fallback.ts';
import { checkIdentity, checkManifest, checkPackage, helperGate, msixVersion, PACKAGE_FILES, renderManifest } from './lib/msix.ts';
import { walk } from './lib/walk.ts';

const OUT = 'src-tauri/target/msix';
const STAGE = join(OUT, 'stage');
const UNPACKED = join(OUT, 'unpacked');

function die(msg: string): never {
  console.error(`build:msix: ${msg}`);
  process.exit(1);
}

function findMakeappx(): string {
  const env = process.env['MAKEAPPX'];
  if (env) return existsSync(env) ? env : die(`MAKEAPPX=${env} does not exist`);
  const kits = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin';
  const versions = existsSync(kits) ? readdirSync(kits).filter((v) => /^10\.\d+\.\d+\.\d+$/.test(v)) : [];
  versions.sort((a, b) => {
    const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
    for (let i = 0; i < 4; i++) if (pa[i] !== pb[i]) return pb[i]! - pa[i]!;
    return 0;
  });
  for (const v of versions) {
    const p = join(kits, v, 'x64', 'makeappx.exe');
    if (existsSync(p)) return p;
  }
  return die('makeappx.exe not found: install the Windows SDK, or set MAKEAPPX');
}

const sha256 = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');
const pkgPath = (root: string, full: string): string => relative(root, full).split(sep).join('/');

const gate = helperGate(readFileSync('docs/security-review.md', 'utf8'));
if (gate.length > 0) die(gate.join('\n'));

const exe = PACKAGE_FILES['laptop-health.exe']!;
if (!existsSync(exe)) die(`${exe} is missing: run \`npm run tauri -- build\` first`);
const marker = readMarker(readFileSync('src-tauri/src/dev_unlock.rs', 'utf8'));
const dev = judgeBinary('laptop-health.exe', 'release', readFileSync(exe), marker);
if (dev.length > 0) die(dev.join('\n'));

const version = msixVersion(JSON.parse(readFileSync('package.json', 'utf8')).version);
const identity = checkIdentity(JSON.parse(readFileSync('packaging/msix/identity.json', 'utf8')));
const manifest = renderManifest(readFileSync('packaging/msix/AppxManifest.xml', 'utf8'), identity, version);
const problems = checkManifest(manifest);
if (problems.length > 0) die(problems.join('\n'));

rmSync(STAGE, { recursive: true, force: true });
rmSync(UNPACKED, { recursive: true, force: true });
for (const [path, src] of Object.entries(PACKAGE_FILES)) {
  if (!existsSync(src)) die(`${src} is missing`);
  const dest = join(STAGE, path);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
}
writeFileSync(join(STAGE, 'AppxManifest.xml'), manifest, 'utf8');

const msix = join(OUT, `SpecFit_${version}_x64.msix`);
const makeappx = findMakeappx();
execFileSync(makeappx, ['pack', '/o', '/h', 'SHA256', '/d', STAGE, '/p', msix], { stdio: 'inherit' });
execFileSync(makeappx, ['unpack', '/o', '/p', msix, '/d', UNPACKED], { stdio: 'inherit' });

const staged = Object.fromEntries(walk(STAGE).map((f) => [pkgPath(STAGE, f), sha256(f)]));
const unpacked = Object.fromEntries(walk(UNPACKED).map((f) => [pkgPath(UNPACKED, f), sha256(f)]));
const content = checkPackage(staged, unpacked);
if (content.length > 0) die(`package content:\n${content.join('\n')}`);

console.log(`build:msix: ${msix}`);
console.log(`  version ${version}, identity ${identity.name} / ${identity.publisher}`);
for (const p of Object.keys(staged).sort()) console.log(`  ${p}`);
