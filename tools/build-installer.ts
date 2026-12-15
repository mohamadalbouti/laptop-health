// npm run build:installer — the direct-download installer (ADR 0028).
//
// 1. Refuses unless §4 of docs/security-review.md is signed: the installer
//    carries the elevated helper (installerGate, ADR 0026).
// 2. Checks both tauri configs: the main one never bundles, the installer
//    one is as ADR 0028 requires.
// 3. Release-builds the app and the helper, every time (ADR 0025 §3).
//    With --bundle-only it builds nothing: the release workflow drops the
//    binaries SignPath signed into target/release first. With --no-bundle
//    it stops after the checks: the binaries go to SignPath from there.
// 4. Refuses a binary that carries a development-only module (ADR 0013 §4,
//    ADR 0014 §D), and, with --require-signed, one that is not signed or
//    not signed by the same certificate as the other (the helper accepts
//    only a client signed like itself, ADR 0013 §5).
// 5. The helper links nothing the notices do not already cover (ADR 0027).
// 6. Bundles the NSIS installer with tauri, from those binaries, without
//    letting tauri patch them (that would break their signatures), and
//    checks they are byte-identical afterwards.
//
// Output: src-tauri/target/release/bundle/nsis/SpecFit_<version>_x64-setup.exe

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { judgeBinary, readMarker } from './lib/dev-fallback.ts';
import { checkInstallerConfig, checkMainConfig, INSTALLER_CONFIG, INSTALLER_FILES, installerGate } from './lib/installer.ts';

function die(msg: string): never {
  console.error(`build:installer: ${msg}`);
  process.exit(1);
}

const args = new Set(process.argv.slice(2));
const BUNDLE_ONLY = args.has('--bundle-only');
const REQUIRE_SIGNED = args.has('--require-signed');
const NO_BUNDLE = args.has('--no-bundle');
for (const a of args) if (!['--bundle-only', '--require-signed', '--no-bundle'].includes(a)) die(`unknown argument ${a}`);
if (BUNDLE_ONLY && NO_BUNDLE) die('--bundle-only and --no-bundle exclude each other');
const TAURI = ['node_modules/@tauri-apps/cli/tauri.js'];


const run = (cmd: string, argv: string[], cwd = '.'): void => {
  execFileSync(cmd, argv, { stdio: 'inherit', cwd });
};
const out = (cmd: string, argv: string[], cwd = '.'): string => execFileSync(cmd, argv, { cwd, encoding: 'utf8' });

const gate = installerGate(readFileSync('docs/security-review.md', 'utf8'));
if (gate.length > 0) die(gate.join('\n'));

const conf = [
  ...checkMainConfig(JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'))),
  ...checkInstallerConfig(JSON.parse(readFileSync(INSTALLER_CONFIG, 'utf8'))),
];
if (conf.length > 0) die(conf.join('\n'));

if (!BUNDLE_ONLY) {
  // Runs beforeBuildCommand: the notices and the UI, then the app with custom-protocol.
  run(process.execPath, [...TAURI, 'build', '--no-bundle']);
  run('cargo', ['build', '--locked', '--release', '-p', 'lh-collector-elevated', '--bin', 'lh-elevated'], 'src-tauri');
}

const app = INSTALLER_FILES['laptop-health.exe']!;
const helper = INSTALLER_FILES['lh-elevated.exe']!;
for (const p of [app, helper, INSTALLER_FILES['THIRD-PARTY-NOTICES.txt']!]) if (!existsSync(p)) die(`${p} is missing`);

const dev = [
  ...judgeBinary('laptop-health.exe', 'release', readFileSync(app), readMarker(readFileSync('src-tauri/src/dev_unlock.rs', 'utf8'))),
  ...judgeBinary('lh-elevated.exe', 'release', readFileSync(helper), readMarker(readFileSync('src-tauri/collector-standard/src/elevation/dev_peer.rs', 'utf8'))),
];
if (dev.length > 0) die(dev.join('\n'));

if (REQUIRE_SIGNED) {
  // Status and signer thumbprint, as Windows sees them. The paths are ours, fixed above.
  const sig = (p: string): { status: string; thumb: string } => {
    const ps = `$s = Get-AuthenticodeSignature -LiteralPath '${p.replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Thumbprint)"`;
    const [status = '', thumb = ''] = out('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]).trim().split('|');
    return { status, thumb };
  };
  const a = sig(app), h = sig(helper);
  if (a.status !== 'Valid' || h.status !== 'Valid') die(`not signed: laptop-health.exe ${a.status}, lh-elevated.exe ${h.status}`);
  if (a.thumb !== h.thumb) die('laptop-health.exe and lh-elevated.exe are signed by different certificates: Unlock would refuse');
}

// The notices cover what laptop-health.exe links (ADR 0027). The helper must link nothing else.
const tree = (pkg: string, ...extra: string[]): Set<string> =>
  new Set(
    out('cargo', ['tree', '--locked', '-p', pkg, ...extra, '-e', 'normal,no-proc-macro', '--prefix', 'none'], 'src-tauri')
      .split('\n')
      .map((l) => l.replace(/ \(.*$/, '').trim())
      .filter(Boolean),
  );
const appDeps = tree('laptop-health', '--features', 'custom-protocol');
const extra = [...tree('lh-collector-elevated')].filter((d) => !appDeps.has(d) && !d.startsWith('lh-collector-elevated '));
if (extra.length > 0) die(`the helper links what the notices do not cover (ADR 0027):\n${extra.join('\n')}`);

if (NO_BUNDLE) {
  console.log('build:installer: binaries built and checked, not bundled (--no-bundle)');
  process.exit(0);
}

// Tauri patches the bundle type into the main binary in place unless told
// not to, which would break the signature SignPath put on it. No updater
// reads that type here (ADR 0019 §3). The hashes prove the binaries bundled
// are the ones checked above.
const hash = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex');
const before = [app, helper].map(hash);
run(process.execPath, [...TAURI, 'bundle', '--bundles', 'nsis', '--no-binary-patching', '--config', INSTALLER_CONFIG]);
if ([app, helper].map(hash).join() !== before.join()) die('tauri bundle changed laptop-health.exe or lh-elevated.exe: their signatures no longer hold');

const version = JSON.parse(readFileSync('package.json', 'utf8')).version as string;
const dir = 'src-tauri/target/release/bundle/nsis';
const setup = existsSync(dir) ? readdirSync(dir).filter((f) => f === `SpecFit_${version}_x64-setup.exe`) : [];
if (setup.length !== 1) die(`expected ${dir}/SpecFit_${version}_x64-setup.exe`);
const path = join(dir, setup[0]!);
console.log(`build:installer: ${path}`);
console.log(`  sha256 ${hash(path).toUpperCase()}`);
console.log(`  binaries ${REQUIRE_SIGNED ? 'signed, one certificate' : 'NOT checked for a signature'}`);
