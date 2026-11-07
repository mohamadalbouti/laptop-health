import { describe, expect, it } from 'vitest';
import { findIps, isIpv4, isIpv6, replaceIps } from './ip-address.ts';
import { redactText } from './redact.ts';
import { findTextLeaks } from '../../tools/lib/leak-patterns.ts';
import { junk, rng } from '../../tests/helpers/fuzz.ts';

const found = (text: string) => findIps(text).map((m) => `${m.kind}:${m.value}`);

describe('isIpv6: RFC 4291 text forms only', () => {
  it.each([
    '2001:db8:85a3:0:0:8a2e:370:7334',
    '2001:db8::1',
    'fe80::1c2b:3a4d',
    '::1',
    '1::',
    '::ffff:192.0.2.1',
    '64:ff9b::198.51.100.7',
    'FE80::ABCD',
    'fe80::1%eth0',
  ])('accepts %s', (s) => expect(isIpv6(s)).toBe(true));

  it.each([
    ['bare "::"', '::'],
    ['7 groups without ::', '1:2:3:4:5:6:7'],
    ['9 groups', '1:2:3:4:5:6:7:8:9'],
    ['two ::', '1::2::3'],
    ['5-digit group', '12345::1'],
    ['non-hex', 'g::1'],
    ['IPv4 not last', '192.0.2.1::1'],
    ['bad embedded IPv4', '::ffff:300.0.0.1'],
    ['too many groups with ::', '1:2:3:4:5:6:7::8'],
  ])('rejects %s', (_label, s) => expect(isIpv6(s)).toBe(false));
});

describe('isIpv4', () => {
  it('validates octets', () => {
    expect(isIpv4('192.0.2.1')).toBe(true);
    expect(isIpv4('256.0.0.1')).toBe(false);
    expect(isIpv4('1.2.3')).toBe(false);
  });
});

describe('not addresses: never redacted, never a leak', () => {
  const cases: Array<[string, string]> = [
    ['timestamp', 'started at 12:34:56 today'],
    ['timestamp with fraction', '12:34:56.789'],
    ['ISO date-time', '2026-06-01T12:34:56Z'],
    ['time of day', 'at 12:30'],
    ['registry path', 'HKLM:\\SOFTWARE\\Microsoft\\Windows'],
    ['registry path short', 'HKCU:\\Run'],
    ['MAC address, colons', 'MAC aa:bb:cc:dd:ee:ff'],
    ['MAC address, upper', '00:1A:2B:3C:4D:5E'],
    ['MAC address, dashes', '00-1A-2B-3C-4D-5E'],
    ['Windows path', 'C:\\Windows\\System32\\svchost.exe'],
    ['drive root', 'D:\\'],
    ['key:status:level', 'cpu:ok:1 storage_type:ok:2 ram:needs_admin:null'],
    ['Rust path', 'std::net::TcpStream'],
    ['C++ scope', 'Foo::Bar'],
    ['bare ::', 'a :: b'],
    ['version string', 'driver 31.0.101.5186'],
    ['ratio', '16:9'],
  ];
  it.each(cases)('%s', (_label, text) => {
    expect(found(text)).toEqual([]);
    expect(redactText(text)).toBe(text);
    expect(findTextLeaks(text).filter((l) => l.kind === 'ipv4' || l.kind === 'ipv6')).toEqual([]);
  });
});

describe('addresses inside text', () => {
  it('finds them with surrounding punctuation', () => {
    expect(found('peer 192.168.1.20:3333')).toEqual(['ipv4:192.168.1.20']);
    expect(found('[2001:db8::1]:443')).toEqual(['ipv6:2001:db8::1']);
    expect(found('connected to fe80::1.')).toEqual(['ipv6:fe80::1']);
    expect(found('"::ffff:203.0.113.5"')).toEqual(['ipv6:::ffff:203.0.113.5']);
    expect(found('a 10.0.0.1, b fe80::2')).toEqual(['ipv4:10.0.0.1', 'ipv6:fe80::2']);
  });

  it('replaces only the address', () => {
    expect(replaceIps('x [fe80::1]:80 y 10.1.2.3:5', () => 'IP')).toBe('x [IP]:80 y IP:5');
  });

  it('never throws', () => {
    const r = rng(91);
    for (let i = 0; i < 500; i++) {
      const v = junk(r);
      expect(() => findIps(v as string)).not.toThrow();
      expect(() => isIpv6(v as string)).not.toThrow();
    }
  });
});
