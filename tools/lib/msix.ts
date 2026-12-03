// MSIX packaging (ADR 0020): pure parts, tested in msix.test.ts. The runner
// (tools/build-msix.ts) reads files, copies, and calls makeappx.exe.
//
// What a package may hold is fixed here, not by what lies in the build
// folder: the app's exe, the manifest, and the listed assets. Anything
// else, and above all lh-elevated.exe, is refused (ADR 0019 §2).

export interface Identity {
  name: string;
  publisher: string;
  publisherDisplayName: string;
}

/** Package path -> source path (repo-relative). The whole package content. */
export const PACKAGE_FILES: Readonly<Record<string, string>> = {
  'laptop-health.exe': 'src-tauri/target/release/laptop-health.exe',
  'Assets/StoreLogo.png': 'src-tauri/icons/StoreLogo.png',
  'Assets/Square150x150Logo.png': 'src-tauri/icons/Square150x150Logo.png',
  'Assets/Square44x44Logo.png': 'src-tauri/icons/Square44x44Logo.png',
  'Assets/Square71x71Logo.png': 'src-tauri/icons/Square71x71Logo.png',
};

const HELPER = 'lh-elevated.exe';

/** Files that must never be in the Store v1 package, by name. Taking the
 *  helper out fails CI until §4 of the security review is signed: helperGate. */
export const FORBIDDEN_FILES: readonly string[] = ['lh-elevated.exe', 'lh-unlock.exe', 'lh-collect.exe'];

/** Capabilities the manifest may declare (ADR 0019 §4). */
export const ALLOWED_CAPABILITIES: readonly string[] = ['runFullTrust'];

/**
 * The elevated helper enters a package only after the user has read and
 * signed §4 of docs/security-review.md (ADR 0026). Any of the ways in counts:
 * the helper off the forbidden list, listed as package content (by either
 * name), or allowElevation allowed. The signature is one line inside §4,
 * name and date; anything else, "deferred" included, is not one.
 */
export function helperGate(
  review: string,
  forbidden: readonly string[] = FORBIDDEN_FILES,
  files: Readonly<Record<string, string>> = PACKAGE_FILES,
  capabilities: readonly string[] = ALLOWED_CAPABILITIES,
): string[] {
  const ways: string[] = [];
  if (!forbidden.includes(HELPER)) ways.push(`${HELPER} is not in FORBIDDEN_FILES`);
  if (Object.entries(files).flat().some((p) => p.toLowerCase().includes('lh-elevated'))) ways.push('PACKAGE_FILES carries the helper');
  if (capabilities.some((c) => c.toLowerCase() === 'allowelevation')) ways.push('allowElevation is allowed');
  if (ways.length === 0) return [];
  // From "## 4." to the next "## ": a signature elsewhere does not count.
  const section = /^## 4\.[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(review.replace(/\r\n/g, '\n'))?.[1] ?? '';
  const lines = section.split('\n').filter((l) => l.startsWith('**توقيع §4:**'));
  const signed = lines.length === 1 && /^\*\*توقيع §4:\*\* Mohamad Samer Albouti، 20\d\d-[01]\d-[0-3]\d$/.test(lines[0]!.trimEnd());
  return signed ? [] : ways.map((w) => `${w}, but §4 of docs/security-review.md is not signed (ADR 0026)`);
}

/** `1.2.3` from package.json -> `1.2.3.0`. The fourth part stays 0: the Store reserves it. */
export function msixVersion(semver: string): string {
  const m = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(semver);
  if (!m) throw new Error(`version must be MAJOR.MINOR.PATCH, got ${JSON.stringify(semver)}`);
  const parts = m.slice(1, 4).map(Number);
  if (parts.some((n) => n > 65535)) throw new Error(`version part over 65535: ${semver}`);
  return `${parts.join('.')}.0`;
}

const escapeXml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** Identity values as Partner Center gives them; anything else is refused. */
export function checkIdentity(v: unknown): Identity {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const str = (k: string): string => {
    const x = o[k];
    if (typeof x !== 'string' || x.length === 0 || x.length > 256) throw new Error(`identity.${k} must be a non-empty string`);
    return x;
  };
  const id = { name: str('name'), publisher: str('publisher'), publisherDisplayName: str('publisherDisplayName') };
  // Package name: letters, digits, dot and dash, 3-50 (appx schema ST_PackageName).
  if (!/^[A-Za-z0-9.-]{3,50}$/.test(id.name)) throw new Error(`identity.name is not a package name: ${id.name}`);
  if (!/^CN=/.test(id.publisher)) throw new Error(`identity.publisher must start with CN=: ${id.publisher}`);
  return id;
}

/** The manifest template with every {{KEY}} filled, XML-escaped. Throws on an unknown or unfilled key. */
export function renderManifest(template: string, id: Identity, version: string): string {
  const values: Record<string, string> = {
    IDENTITY_NAME: id.name,
    PUBLISHER: id.publisher,
    PUBLISHER_DISPLAY_NAME: id.publisherDisplayName,
    VERSION: version,
  };
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (_, key: string) => {
    const v = values[key];
    if (v === undefined) throw new Error(`unknown manifest key {{${key}}}`);
    return escapeXml(v);
  });
}

/** Problems with a rendered manifest; empty when it is as ADR 0019/0020 require. */
export function checkManifest(rendered: string): string[] {
  const problems: string[] = [];
  // Comments may name what is forbidden; only markup counts.
  const xml = rendered.replace(/<!--[\s\S]*?-->/g, '');
  if (/\{\{[A-Z_]+\}\}/.test(xml)) problems.push('manifest has an unfilled {{KEY}}');
  if (/allowElevation/i.test(xml)) problems.push('manifest declares allowElevation (Store v1 has none, ADR 0019 §2)');
  const caps = [...xml.matchAll(/<(?:\w+:)?Capability\s+Name="([^"]+)"/g)].map((m) => m[1]!);
  for (const c of caps) {
    if (!ALLOWED_CAPABILITIES.includes(c)) problems.push(`manifest declares capability ${c}, not in ${ALLOWED_CAPABILITIES.join(', ')}`);
  }
  if (/<DeviceCapability\b/.test(xml)) problems.push('manifest declares a device capability');
  if (!caps.includes('runFullTrust')) problems.push('manifest lacks runFullTrust (a Win32 app needs it, ADR 0019 §4)');
  // Every asset it names must be one the package carries.
  for (const m of xml.matchAll(/"(Assets\\[^"]+)"|>(Assets\\[^<]+)</g)) {
    const path = (m[1] ?? m[2]!).replace(/\\/g, '/');
    if (!(path in PACKAGE_FILES)) problems.push(`manifest names ${path}, which the package does not carry`);
  }
  const exe = /Executable="([^"]+)"/.exec(xml)?.[1];
  if (exe !== 'laptop-health.exe') problems.push(`manifest Executable is ${exe ?? 'missing'}, expected laptop-health.exe`);
  return problems;
}

/**
 * Compare what makeappx put in the package with what was staged.
 * `unpacked` maps package path -> sha256 as read back from the .msix.
 * makeappx adds its own block map, content types and signature files.
 */
export function checkPackage(staged: Readonly<Record<string, string>>, unpacked: Readonly<Record<string, string>>): string[] {
  const problems: string[] = [];
  const own = new Set(['AppxBlockMap.xml', '[Content_Types].xml', 'AppxSignature.p7x', 'AppxMetadata/CodeIntegrity.cat']);
  for (const [path, hash] of Object.entries(staged)) {
    if (!(path in unpacked)) problems.push(`missing from the package: ${path}`);
    else if (unpacked[path] !== hash) problems.push(`differs in the package: ${path}`);
  }
  for (const path of Object.keys(unpacked)) {
    if (!(path in staged) && !own.has(path)) problems.push(`unexpected in the package: ${path}`);
    const base = path.split('/').pop()!.toLowerCase();
    if (FORBIDDEN_FILES.includes(base)) problems.push(`forbidden in the Store v1 package: ${path}`);
  }
  return problems;
}
