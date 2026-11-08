import { describe, expect, it } from 'vitest';
import { findKeyLeaks, findTextLeaks } from './leak-patterns.ts';

const kinds = (text: string) => findTextLeaks(text).map((l) => l.kind);

describe('findTextLeaks', () => {
  // ADR 0011: startupEntries.location is a label because this path
  // carries the user name. If a collector ever sent the path, the
  // fixture guard must still catch it.
  it('flags a raw per-user Startup folder path, e.g. in startupEntries.location', () => {
    const entry = { name: 'x', command: null, location: String.raw`C:\Users\alice\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup` };
    expect(kinds(JSON.stringify({ autostart: { startupEntries: { value: [entry] } } }))).toContain('user-path');
    expect(kinds(entry.location)).toContain('user-path');
  });

  it('flags a personal user directory, raw and JSON-escaped', () => {
    expect(kinds('C:\\Users\\alice\\AppData')).toContain('user-path');
    expect(kinds('"C:\\\\Users\\\\alice\\\\AppData"')).toContain('user-path');
    expect(kinds('D:/Users/bob/x')).toContain('user-path');
  });

  it('flags an account SID in a task name, accepts the redacted form and well-known SIDs', () => {
    expect(kinds(String.raw`OneDrive Reporting Task-S-1-5-21-1111111111-2222222222-3333333333-1002`)).toContain('sid');
    expect(kinds('Task-S-1-5-21-REDACTED-1002')).not.toContain('sid');
    expect(kinds('S-1-5-18 S-1-5-32-544')).not.toContain('sid');
  });

  it('accepts the USER placeholder', () => {
    expect(kinds('C:\\Users\\USER\\AppData')).not.toContain('user-path');
    expect(kinds('"C:\\\\Users\\\\USER\\\\AppData"')).not.toContain('user-path');
  });

  it('flags real IPv4 and IPv6 addresses', () => {
    expect(kinds('peer 10.0.0.5 port')).toContain('ipv4');
    expect(kinds('peer 185.199.108.153')).toContain('ipv4');
    expect(kinds('fe80::1c2b:3a4d')).toContain('ipv6');
  });

  it('allows only the documentation ranges (RFC 5737, RFC 3849)', () => {
    for (const ip of ['192.0.2.0', '192.0.2.255', '198.51.100.7', '203.0.113.200', '2001:db8::5', '2001:0db8:1:2:3:4:5:6']) {
      expect(kinds(`addr ${ip} end`), ip).toEqual([]);
    }
  });

  it('flags everything outside them, including loopback and neighbours of the ranges', () => {
    for (const ip of ['0.0.0.0', '127.0.0.1', '192.0.3.1', '192.0.1.9', '198.51.101.7', '203.0.114.9', '198.18.0.1']) {
      expect(kinds(`addr ${ip} end`), ip).toContain('ipv4');
    }
    for (const ip of ['::1', '2001:db9::5', '2001:4860::8888', 'fe80::1']) {
      expect(kinds(`addr ${ip} end`), ip).toContain('ipv6');
    }
  });

  it('does not mistake version strings for addresses', () => {
    expect(kinds('driver 31.0.12042.4')).toEqual([]);
  });
});

describe('findKeyLeaks', () => {
  it('flags device names and serials, including inside Field objects', () => {
    const leaks = findKeyLeaks({
      computerName: { value: 'DESKTOP-REAL', status: 'ok', source: 'x' },
      disk: { serialNumber: 'S4EVNX0N123456' },
    });
    expect(leaks.map((l) => l.kind).sort()).toEqual(['device-name', 'serial']);
  });

  it('accepts placeholders', () => {
    expect(findKeyLeaks({ hostname: 'DEVICE', serial: 'REDACTED', serialNumber: '' })).toEqual([]);
  });
});
