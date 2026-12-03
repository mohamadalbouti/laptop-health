import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALLOWED_CAPABILITIES, checkIdentity, checkManifest, checkPackage, FORBIDDEN_FILES, helperGate, msixVersion, PACKAGE_FILES, renderManifest } from './msix.ts';

const TEMPLATE = readFileSync('packaging/msix/AppxManifest.xml', 'utf8');
const IDENTITY = checkIdentity(JSON.parse(readFileSync('packaging/msix/identity.json', 'utf8')));
const VERSION = msixVersion(JSON.parse(readFileSync('package.json', 'utf8')).version);

describe('MSIX manifest (ADR 0020)', () => {
  it('renders the checked-in template with no problem', () => {
    expect(checkManifest(renderManifest(TEMPLATE, IDENTITY, VERSION))).toEqual([]);
  });

  it('names the publisher, never a company (ADR 0019 §5)', () => {
    expect(IDENTITY.publisherDisplayName).toBe('Mohamad Samer Albouti');
    expect(renderManifest(TEMPLATE, IDENTITY, VERSION)).toContain('<PublisherDisplayName>Mohamad Samer Albouti</PublisherDisplayName>');
  });

  it('refuses allowElevation, other capabilities, and a missing runFullTrust', () => {
    const ok = renderManifest(TEMPLATE, IDENTITY, VERSION);
    expect(checkManifest(ok.replace('</Capabilities>', '<rescap:Capability Name="allowElevation" /></Capabilities>')).join()).toMatch(/allowElevation/);
    expect(checkManifest(ok.replace('</Capabilities>', '<Capability Name="internetClient" /></Capabilities>')).join()).toMatch(/internetClient/);
    expect(checkManifest(ok.replace('<rescap:Capability Name="runFullTrust" />', '')).join()).toMatch(/lacks runFullTrust/);
    expect(checkManifest(ok.replace('</Capabilities>', '<DeviceCapability Name="location" /></Capabilities>')).join()).toMatch(/device capability/);
  });

  it('refuses an asset the package does not carry, and another executable', () => {
    const ok = renderManifest(TEMPLATE, IDENTITY, VERSION);
    expect(checkManifest(ok.replace('Assets\\Square71x71Logo.png', 'Assets\\Wide310x150Logo.png')).join()).toMatch(/Wide310x150Logo/);
    expect(checkManifest(ok.replace('Executable="laptop-health.exe"', 'Executable="lh-elevated.exe"')).join()).toMatch(/Executable/);
  });

  it('every packaged asset exists in src-tauri/icons', () => {
    for (const [path, src] of Object.entries(PACKAGE_FILES)) {
      if (path.startsWith('Assets/')) expect(existsSync(src), src).toBe(true);
    }
  });

  it('escapes values and refuses unknown or unfilled keys', () => {
    expect(renderManifest('<a b="{{PUBLISHER}}"/>', { ...IDENTITY, publisher: 'CN=A&"B' }, '1.0.0.0')).toBe('<a b="CN=A&amp;&quot;B"/>');
    expect(() => renderManifest('{{NOPE}}', IDENTITY, '1.0.0.0')).toThrow(/unknown/);
    expect(checkManifest('<x>{{VERSION}}</x>').join()).toMatch(/unfilled/);
  });
});

describe('identity and version', () => {
  it('turns MAJOR.MINOR.PATCH into a four-part version', () => {
    expect(msixVersion('1.0.0')).toBe('1.0.0.0');
    expect(msixVersion('0.1.12')).toBe('0.1.12.0');
    expect(() => msixVersion('1.0')).toThrow();
    expect(() => msixVersion('1.0.0-beta')).toThrow();
    expect(() => msixVersion('70000.0.0')).toThrow();
  });

  it('refuses identities that are not Partner Center values', () => {
    expect(() => checkIdentity({ ...IDENTITY, name: 'Spec Fit' })).toThrow(/package name/);
    expect(() => checkIdentity({ ...IDENTITY, publisher: 'Mohamad' })).toThrow(/CN=/);
    expect(() => checkIdentity({ ...IDENTITY, publisherDisplayName: '' })).toThrow();
    expect(() => checkIdentity(null)).toThrow();
  });
});

// ADR 0026: enforced here, in npm test, so in CI on every push.
describe('the helper enters a package only after §4 is signed', () => {
  const REVIEW = readFileSync('docs/security-review.md', 'utf8');
  const LINE = /^\*\*توقيع §4:\*\*.*$/m;
  const withLine = (line: string) => REVIEW.replace(LINE, () => line);
  const SIGNED = withLine('**توقيع §4:** Mohamad Samer Albouti، 2027-01-15');
  const DEFERRED = withLine('**توقيع §4:** مؤجّل');
  const noHelper = FORBIDDEN_FILES.filter((f) => f !== 'lh-elevated.exe');

  it('holds for the repository as it is', () => {
    expect(REVIEW).toMatch(LINE);
    expect(helperGate(REVIEW)).toEqual([]);
  });

  it('refuses every way in while §4 is deferred, and allows it once signed', () => {
    const ways: Array<Parameters<typeof helperGate> extends [string, ...infer R] ? R : never> = [
      [noHelper],
      [FORBIDDEN_FILES, { ...PACKAGE_FILES, 'lh-elevated.exe': 'x.exe' }],
      [FORBIDDEN_FILES, { ...PACKAGE_FILES, 'other.exe': 'src-tauri/target/release/LH-Elevated.exe' }],
      [FORBIDDEN_FILES, PACKAGE_FILES, [...ALLOWED_CAPABILITIES, 'allowElevation']],
    ];
    for (const w of ways) {
      expect(helperGate(DEFERRED, ...w)).toHaveLength(1);
      expect(helperGate(SIGNED, ...w)).toEqual([]);
    }
  });

  it('takes nothing else for a signature', () => {
    const sig = '**توقيع §4:** Mohamad Samer Albouti، 2027-01-15';
    for (const review of [
      '',
      withLine(''),
      withLine('**توقيع §4:** Mohamad Samer Albouti'),
      withLine('**توقيع §4:** Mohamad Samer Albouti، YYYY-MM-DD'),
      withLine(`${sig} (مؤجّل)`),
      withLine(`${sig}\n**توقيع §4:** مؤجّل`),
      `${DEFERRED}\n${sig}\n`,
      DEFERRED.replace('## 5.', () => `## 5.\n${sig}\n`),
    ]) expect(helperGate(review, noHelper)).not.toEqual([]);
  });
});

describe('package content check', () => {
  const staged = { 'laptop-health.exe': 'aa', 'AppxManifest.xml': 'bb' };
  it('accepts exactly the staged files plus makeappx own files', () => {
    expect(checkPackage(staged, { ...staged, 'AppxBlockMap.xml': 'x', '[Content_Types].xml': 'y' })).toEqual([]);
  });
  it('reports missing, changed, unexpected and forbidden files', () => {
    expect(checkPackage(staged, { 'laptop-health.exe': 'aa' })).toEqual(['missing from the package: AppxManifest.xml']);
    expect(checkPackage(staged, { ...staged, 'laptop-health.exe': 'zz' })).toEqual(['differs in the package: laptop-health.exe']);
    const p = checkPackage(staged, { ...staged, 'lh-elevated.exe': 'cc' });
    expect(p).toContain('unexpected in the package: lh-elevated.exe');
    expect(p).toContain('forbidden in the Store v1 package: lh-elevated.exe');
  });
});
