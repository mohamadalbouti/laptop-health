import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildNotices, checkLicenses, cleanText, isLicenseFile, licenseAllowed, noticesText, type Notices, type Policy } from './licenses.ts';
import { PACKAGE_FILES } from './msix.ts';

const policy = JSON.parse(readFileSync('packaging/licenses/policy.json', 'utf8')) as Policy;
const pkg = (license: string | null, name = 'x') => ({ name, version: '1.0.0', license, source: 's' });
const refused = (license: string | null, name?: string) => checkLicenses([pkg(license, name)], policy).length === 1;

describe('license policy (ADR 0027)', () => {
  it('refuses the GPL family, no license, and anything it cannot read', () => {
    for (const l of [
      'GPL-2.0-only', 'GPL-3.0-or-later', 'GPL-3.0', 'AGPL-3.0-only', 'AGPL-3.0', 'LGPL-2.1-or-later', 'LGPL-3.0', 'SSPL-1.0',
      'MIT AND GPL-3.0-only', '(MIT OR Apache-2.0) AND LGPL-3.0', 'GPL-2.0-only WITH Classpath-exception-2.0',
      null, '', 'UNLICENSED', 'SEE LICENSE IN LICENSE', 'Custom', 'MIT OR', '(MIT', 'MIT)', 'MIT Apache-2.0', 'OR', 'MIT WITH', 'mit and',
    ]) expect(refused(l), String(l)).toBe(true);
  });

  it('one allowed side of an OR is enough, every side of an AND is needed', () => {
    for (const l of ['MIT', 'MIT/Apache-2.0', 'Apache-2.0 / MIT', 'MIT OR GPL-3.0-only', 'LGPL-2.1 OR MIT OR Apache-2.0', '(MIT OR Apache-2.0) AND Unicode-3.0', 'Apache-2.0 WITH LLVM-exception'])
      expect(refused(l), l).toBe(false);
    // AND binds tighter than OR.
    expect(licenseAllowed('GPL-3.0 AND MIT OR Zlib', (id) => id === 'Zlib')).toBe(true);
    expect(licenseAllowed('Zlib AND (MIT OR GPL-3.0)', (id) => id === 'Zlib')).toBe(false);
  });

  it('MPL-2.0 is for the named packages only', () => {
    expect(refused('MPL-2.0', 'option-ext')).toBe(false);
    expect(refused('MPL-2.0', 'something-new')).toBe(true);
  });

  it('the ADR lists exactly the allowed licenses and the MPL-2.0 packages', () => {
    const adr = readFileSync('docs/adr/0027-third-party-notices.md', 'utf8');
    const list = (title: string) => [...(new RegExp(`^\\*\\*${title}:\\*\\*([^\\n]*)$`, 'm').exec(adr)?.[1] ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    expect(list('الرخص المسموحة')).toEqual(policy.allowed);
    expect(list('حزم MPL-2.0 المسموحة')).toEqual(policy.mplPackages);
  });
});

describe('notices', () => {
  const long = (s: string) => s.repeat(600).slice(0, 600);

  it('each text once, sorted, and a package with only a pointer is refused', () => {
    const n = buildNotices([{ ...pkg('MIT', 'b'), texts: [long('a')] }, { ...pkg('MIT', 'A'), texts: [long('a'), long('b')] }]);
    expect(n.texts).toHaveLength(2);
    expect(n.packages.map((p) => [p.name, p.texts])).toEqual([['A', [0, 1]], ['b', [0]]]);
    for (const texts of [[], ['see LICENSE-MIT']]) expect(() => buildNotices([{ ...pkg('MIT'), texts }])).toThrow(/no license text/);
  });

  it('knows license files, and cleans their text', () => {
    for (const f of ['LICENSE', 'LICENSE-MIT', 'license', 'LICENCE', 'LICENSE.txt', 'COPYING', 'NOTICE', 'UNLICENSE', 'license-apache-2.0']) expect(isLicenseFile(f), f).toBe(true);
    for (const f of ['licenses_tool.rs', 'README.md', 'copy.rs']) expect(isLicenseFile(f), f).toBe(false);
    expect(cleanText(`${String.fromCodePoint(0xfeff)}\r\na \r\n${String.fromCharCode(12)}b\r\n\r\n`)).toBe('a\nb');
  });

  // CI compares them with the real build (npm run check:licenses).
  it('the committed notices are complete, and the package carries them', () => {
    const n = JSON.parse(readFileSync('src/data/third-party-notices.json', 'utf8')) as Notices;
    expect(readFileSync('THIRD-PARTY-NOTICES.txt', 'utf8')).toBe(noticesText(n));
    expect(PACKAGE_FILES['THIRD-PARTY-NOTICES.txt']).toBe('THIRD-PARTY-NOTICES.txt');
    expect(checkLicenses(n.packages, policy)).toEqual([]);
    for (const name of ['tauri', 'option-ext', 'preact', '@tauri-apps/api', 'Rust standard library']) expect(n.packages.map((p) => p.name)).toContain(name);
    for (const p of n.packages) for (const i of p.texts) expect(n.texts[i]?.length, p.name).toBeGreaterThan(0);
  });
});
