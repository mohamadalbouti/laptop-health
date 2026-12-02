import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkIdentity, checkManifest, checkPackage, msixVersion, PACKAGE_FILES, renderManifest } from './msix.ts';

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
