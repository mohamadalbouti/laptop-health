import { describe, expect, it } from 'vitest';
import { scanCargoLock, scanSource } from './no-network.ts';

describe('scanSource: sockets and clients are rejected by name', () => {
  it.each([
    'use std::net::TcpStream;',
    'let s = std::net::TcpStream::connect(addr)?;',
    'let l = TcpListener::bind(a)?;',
    'let u = UdpSocket::bind(a)?;',
    'fn f<A: ToSocketAddrs>(a: A) {}',
    'use tokio::net::TcpStream;',
    'use socket2::Socket;',
    'let c = reqwest::blocking::Client::new();',
    'unsafe { WSAStartup(0x202, &mut data) };',
    'let h = WinHttpOpen(agent, 0, None, None, 0);',
    'windows = { version = "0.61", features = ["Win32_Networking_WinHttp"] }',
    'unsafe { WNetAddConnection2W(&res, None, None, 0) };',
    'let h = unsafe { WTSOpenServerW(w!("other")) };',
    'features = ["Win32_NetworkManagement_WNet"]',
    'await fetch(url)',
  ])('rejects %s', (line) => {
    expect(scanSource('x.rs', line)).not.toEqual([]);
  });
});

describe('scanSource: inert address value types are allowed', () => {
  it.each([
    'use core::net::Ipv6Addr;',
    'use core::net::{Ipv4Addr, Ipv6Addr};',
    'use std::net::Ipv4Addr;',
    'let a = core::net::Ipv6Addr::from(bytes).to_string();',
    'fn f(a: std::net::IpAddr, s: std::net::SocketAddr) {}',
    // The TCP table API and its constants: reading the table opens nothing.
    'windows = { version = "0.61", features = ["Win32_NetworkManagement_IpHelper", "Win32_Networking_WinSock"] }',
    'let r = unsafe { GetExtendedTcpTable(buf, &mut size, false, AF_INET6.0 as u32, TCP_TABLE_OWNER_PID_ALL, 0) };',
    // Words that contain a forbidden one are not it.
    'let present = cs.HypervisorPresent;',
  ])('accepts %s', (line) => {
    expect(scanSource('x.rs', line)).toEqual([]);
  });
});

describe('scanCargoLock: the dependency tree is the strong guarantee', () => {
  const lock = (...names: string[]) =>
    names.map((n) => `[[package]]\nname = "${n}"\nversion = "1.0.0"\nsource = "registry+${'https'}://example.invalid/index"\n`).join('\n');

  it('accepts a tree without network packages, and ignores source URLs', () => {
    expect(scanCargoLock('Cargo.lock', lock('serde', 'serde_json', 'windows', 'windows-core'))).toEqual([]);
  });

  it.each(['reqwest', 'hyper', 'ureq', 'socket2', 'rustls', 'curl-sys'])('rejects %s anywhere in the tree', (name) => {
    expect(scanCargoLock('Cargo.lock', lock('serde', name))).toEqual([expect.stringContaining(name)]);
  });

  it('matches the exact package name, not a prefix', () => {
    expect(scanCargoLock('Cargo.lock', lock('hyperlocal-not-really', 'h2o'))).toEqual([]);
  });
});
