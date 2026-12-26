import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkInstallerConfig, checkMainConfig, INSTALLER_CONFIG, INSTALLER_FILES, installerGate } from './installer.ts';

const CONF = JSON.parse(readFileSync(INSTALLER_CONFIG, 'utf8'));
const MAIN = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
// The checked-in shape, loosely typed: each case changes one key.
type Conf = { app?: unknown; bundle: Record<string, unknown> & { resources: Record<string, string>; windows: Record<string, unknown> & { nsis: Record<string, unknown> } } };
const clone = (): Conf => structuredClone(CONF) as Conf;

describe('installer config (ADR 0028)', () => {
  it('the checked-in config has no problem', () => {
    expect(checkInstallerConfig(CONF)).toEqual([]);
  });

  it('the main config never bundles on its own', () => {
    expect(checkMainConfig(MAIN)).toEqual([]);
    expect(checkMainConfig({ bundle: { active: true } }).join()).toMatch(/active/);
    expect(checkMainConfig({ bundle: { active: false, resources: {} } }).join()).toMatch(/resources/);
  });

  it('no platform config is merged behind its back', () => {
    // tauri merges tauri.windows.conf.json into every build, `tauri build` included.
    expect(existsSync('src-tauri/tauri.windows.conf.json')).toBe(false);
  });

  it('carries exactly the listed files', () => {
    const extra = clone();
    extra.bundle.resources['target/release/lh-unlock.exe'] = 'lh-unlock.exe';
    expect(checkInstallerConfig(extra).join()).toMatch(/forbidden in the installer: lh-unlock\.exe/);
    const moved = clone();
    moved.bundle.resources['target/release/lh-elevated.exe'] = 'bin/lh-elevated.exe';
    expect(checkInstallerConfig(moved).join()).toMatch(/must map target\/release\/lh-elevated\.exe/);
    const sidecar = clone();
    sidecar.bundle.externalBin = ['x'];
    expect(checkInstallerConfig(sidecar).join()).toMatch(/externalBin/);
  });

  it('installs per machine, downloads nothing, signs nothing itself', () => {
    const cases: Array<[(c: Conf) => void, RegExp]> = [
      [(c) => (c.bundle.windows.nsis.installMode = 'currentUser'), /perMachine/],
      [(c) => (c.bundle.windows.webviewInstallMode = { type: 'downloadBootstrapper' }), /webviewInstallMode/],
      [(c) => (c.bundle.windows.minimumWebview2Version = '120.0'), /minimumWebview2Version/],
      [(c) => (c.bundle.windows.signCommand = 'x %1'), /SignPath/],
      [(c) => (c.bundle.createUpdaterArtifacts = true), /updater/],
      [(c) => (c.bundle.windows.nsis.template = 'x.nsi'), /template/],
      [(c) => (c.bundle.targets = ['nsis', 'msi']), /targets/],
      [(c) => (c.app = {}), /only bundle/],
      [(c) => (c.bundle.windows.allowDowngrades = true), /allowDowngrades/],
    ];
    for (const [change, msg] of cases) {
      const c = clone();
      change(c);
      expect(checkInstallerConfig(c).join()).toMatch(msg);
    }
  });

  it('every source it names is a real path or a build output', () => {
    for (const src of Object.values(INSTALLER_FILES)) {
      if (!src.startsWith('src-tauri/target/')) expect(existsSync(src), src).toBe(true);
    }
  });
});

describe('the installer is built only after §4 is signed (ADR 0026, 0028)', () => {
  const REVIEW = readFileSync('docs/security-review.md', 'utf8');
  const LINE = /^\*\*توقيع §4:\*\*.*$/m;
  const withLine = (line: string) => REVIEW.replace(LINE, () => line);

  it('refuses while §4 is deferred, and allows it once signed', () => {
    expect(installerGate(withLine('**توقيع §4:** مؤجّل')).join()).toMatch(/INSTALLER_FILES carries the helper, but §4/);
    expect(installerGate(withLine('**توقيع §4:** Mohamad Samer Albouti، 2027-01-15'))).toEqual([]);
  });
});
