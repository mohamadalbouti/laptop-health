import { describe, expect, it } from 'vitest';
import { exportSnapshot, redactDeep, redactText } from './redact.ts';
import { fixture } from '../../tests/helpers/fixtures.ts';
import { junk, rng } from '../../tests/helpers/fuzz.ts';

describe('redactText', () => {
  it('user name from paths, both separators, any drive', () => {
    expect(redactText('C:\\Users\\samer\\AppData\\x.exe')).toBe('C:\\Users\\USER\\AppData\\x.exe');
    expect(redactText('d:/users/Samer Al/x')).toBe('d:/users/USER/x'); // names with spaces
    expect(redactText('"C:\\Users\\bob\\a.exe" --x')).toBe('"C:\\Users\\USER\\a.exe" --x');
    expect(redactText('C:\\Users\\Public\\x')).toBe('C:\\Users\\Public\\x');
  });
  it('IPv4 and IPv6', () => {
    expect(redactText('peer 192.168.1.20:3333')).toBe('peer REDACTED_IP:3333');
    expect(redactText('fe80::1c2b:3a4d and 2001:db8:0:0:0:0:0:1')).toBe('REDACTED_IP and REDACTED_IP');
  });
  // A real Windows 11 machine names per-user tasks after the account SID
  // ("OneDrive Reporting Task-S-1-5-21-<a>-<b>-<c>-1002"). The three
  // sub-authorities identify the machine or domain; the RID does not.
  it('the machine part of an account SID, keeping well-known SIDs', () => {
    expect(redactText(String.raw`\OneDrive Reporting Task-S-1-5-21-1111111111-2222222222-3333333333-1002`)).toBe(
      String.raw`\OneDrive Reporting Task-S-1-5-21-REDACTED-1002`,
    );
    expect(redactText('S-1-5-21-1-2-3')).toBe('S-1-5-21-REDACTED');
    expect(redactText('runs as S-1-5-18 and S-1-5-32-544')).toBe('runs as S-1-5-18 and S-1-5-32-544');
  });
  it('leaves versions and times alone', () => {
    expect(redactText('driver 31.0.101.5186 at 12:30')).toBe('driver 31.0.101.5186 at 12:30');
  });
});

describe('redactDeep and export', () => {
  it('blanks identifying keys, keeps the Field shape', () => {
    const out = redactDeep({ user: 'DESKTOP-1\\samer', serialNumber: { value: 'ABC', status: 'ok', source: 'x' }, n: 1 });
    expect(out).toEqual({ user: 'REDACTED', serialNumber: { value: 'REDACTED', status: 'ok', source: 'x' }, n: 1 });
  });

  it('export is redacted by default; full needs the explicit mode and carries warnings', () => {
    const s = fixture('synth-miner');
    s.autostart.startupEntries.value.push({ name: 'x', command: 'C:\\Users\\samer\\x.exe', location: 'hkcu_run' });
    const red = exportSnapshot(s);
    expect(red.mode).toBe('redacted');
    expect(red.warnings).toEqual([]);
    const text = JSON.stringify(red.data);
    expect(text).not.toContain('samer');
    expect(text).not.toContain('203.0.113.50');
    const full = exportSnapshot(s, 'full');
    expect(full.data).toBe(s);
    expect(full.warnings.length).toBeGreaterThan(0);
  });

  it('never throws, drops prototype keys', () => {
    const r = rng(61);
    for (let i = 0; i < 500; i++) expect(() => redactDeep(junk(r))).not.toThrow();
    const out = redactDeep(JSON.parse('{"__proto__":{"polluted":1},"a":1}')) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(['a']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
