// The direct-download installer (ADR 0028): pure parts, tested in
// installer.test.ts. The runner (tools/build-installer.ts) builds, checks
// and calls `tauri bundle`.
//
// Like the MSIX package (ADR 0020), what the installer holds is fixed here,
// not by what lies in the build folder. Unlike it, the installer carries the
// elevated helper: that is its reason to exist. So it is built only once §4
// of docs/security-review.md is signed (helperGate, ADR 0026).

import { helperGate } from './msix.ts';

/** Install path -> source path (repo-relative). Everything the installer puts in the install folder, besides its own uninstaller. */
export const INSTALLER_FILES: Readonly<Record<string, string>> = {
  // The main binary: tauri bundles it itself (mainBinaryName).
  'laptop-health.exe': 'src-tauri/target/release/laptop-health.exe',
  // The elevated helper, beside the app: Unlock looks for it there (ADR 0014),
  // and the helper accepts only a client beside it (ADR 0013 §5).
  'lh-elevated.exe': 'src-tauri/target/release/lh-elevated.exe',
  'THIRD-PARTY-NOTICES.txt': 'THIRD-PARTY-NOTICES.txt',
};

/** Never in the installer: the command-line clients are development tools. */
export const INSTALLER_FORBIDDEN: readonly string[] = ['lh-unlock.exe', 'lh-collect.exe'];

/** The config file merged over src-tauri/tauri.conf.json for the installer, and only for it. */
export const INSTALLER_CONFIG = 'packaging/nsis/tauri.installer.json';

/**
 * Problems with building the installer now; empty when §4 is signed.
 * The installer always carries the helper, so the gate always applies.
 */
export function installerGate(review: string): string[] {
  return helperGate(review, [], INSTALLER_FILES, []).map((p) => p.replace('PACKAGE_FILES', 'INSTALLER_FILES'));
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});

/**
 * The installer config as ADR 0028 requires. Paths in `resources` are
 * relative to src-tauri/, as tauri reads them.
 */
export function checkInstallerConfig(conf: unknown): string[] {
  const problems: string[] = [];
  const top = obj(conf);
  for (const k of Object.keys(top)) if (k !== 'bundle') problems.push(`installer config sets ${k}: only bundle belongs here`);
  const bundle = obj(top['bundle']);
  if (bundle['active'] !== true) problems.push('bundle.active must be true');
  const targets = bundle['targets'];
  if (!Array.isArray(targets) || targets.length !== 1 || targets[0] !== 'nsis') problems.push('bundle.targets must be ["nsis"]');
  if ('createUpdaterArtifacts' in bundle && bundle['createUpdaterArtifacts'] !== false) problems.push('no updater artifacts (ADR 0019 §3)');
  if ('externalBin' in bundle) problems.push('no externalBin: the helper is a resource, named as it is');

  // Resources: exactly the listed files besides the main binary, each at its install path.
  const res = obj(bundle['resources']);
  const want = Object.entries(INSTALLER_FILES).filter(([to]) => to !== 'laptop-health.exe');
  const fromTauri = (src: string): string => (src.startsWith('src-tauri/') ? src.slice('src-tauri/'.length) : `../${src}`);
  for (const [to, src] of want) {
    const key = fromTauri(src);
    if (res[key] !== to) problems.push(`bundle.resources must map ${key} to ${to}`);
  }
  for (const [from, to] of Object.entries(res)) {
    if (!want.some(([t, s]) => t === to && fromTauri(s) === from)) problems.push(`bundle.resources has ${from} -> ${String(to)}, not in INSTALLER_FILES`);
    const base = String(to).split(/[\\/]/).pop()!.toLowerCase();
    if (INSTALLER_FORBIDDEN.includes(base)) problems.push(`forbidden in the installer: ${String(to)}`);
  }

  const win = obj(bundle['windows']);
  // No download at install time: zero network includes the installer (ADR 0028 §3).
  if (obj(win['webviewInstallMode'])['type'] !== 'skip') problems.push('bundle.windows.webviewInstallMode must be {"type":"skip"}');
  if (win['minimumWebview2Version'] != null) problems.push('no minimumWebview2Version: it starts a WebView2 update');
  if (win['allowDowngrades'] !== false) problems.push('bundle.windows.allowDowngrades must be false');
  if ('signCommand' in win || 'certificateThumbprint' in win) problems.push('signing is done by SignPath in the release workflow, not by tauri (ADR 0028 §4)');
  const nsis = obj(win['nsis']);
  // Program Files: the helper refuses a folder a standard user can write to (SPEC-SECURITY §4).
  if (nsis['installMode'] !== 'perMachine') problems.push('bundle.windows.nsis.installMode must be perMachine');
  if (nsis['template'] != null) problems.push('no custom NSIS template: the stock one is what was reviewed');
  for (const k of ['installerHooks', 'startMenuFolder']) if (k in nsis) problems.push(`bundle.windows.nsis.${k} is not used`);
  const langs = nsis['languages'];
  if (!Array.isArray(langs) || langs.join(',') !== 'English,Arabic') problems.push('bundle.windows.nsis.languages must be ["English","Arabic"]');
  return problems;
}

/** The main config must never bundle on its own: a plain `tauri build` makes no installer. */
export function checkMainConfig(conf: unknown): string[] {
  const bundle = obj(obj(conf)['bundle']);
  const problems: string[] = [];
  if (bundle['active'] !== false) problems.push('src-tauri/tauri.conf.json: bundle.active must stay false (ADR 0028 §2)');
  for (const k of ['resources', 'externalBin', 'targets', 'windows']) {
    if (k in bundle) problems.push(`src-tauri/tauri.conf.json: bundle.${k} belongs in ${INSTALLER_CONFIG}`);
  }
  return problems;
}
