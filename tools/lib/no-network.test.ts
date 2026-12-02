import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { scanCargoLock, scanSource, scanTree, SOURCE_ROOTS, staleUnreachable } from './no-network.ts';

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

describe('scanSource: URLs (ADR 0021 §4)', () => {
  it.each([
    'let u = "https://zinadsec.com/";',
    'fetch("http://example.com/x")',
    '"http://tauri.localhost.evil.example/"',
    '"http://user@tauri.localhost/"',
    '"http://localhost:8080/"',
    'ws://127.0.0.1:9000',
  ])('flags %s', (line) => {
    expect(scanSource('x.rs', line)).not.toEqual([]);
  });

  it.each([
    "connect-src 'self' ipc: http://ipc.localhost;",
    'assert!(ok("http://tauri.localhost/"));',
    '"https://tauri.localhost/index.html#sec"',
    '"http://tauri.localhost:8080/"',
  ])('allows a <name>.localhost host, which never leaves the machine: %s', (line) => {
    expect(scanSource('x.rs', line)).toEqual([]);
  });
});

describe('scanSource: pipes and COM only on this machine (ADR 0013)', () => {
  it.each([
    String.raw`pub const NS: &str = r"\\server\pipe\";`,
    String.raw`let p = "\\\\server\\pipe\\lh-elevated-x";`,
    String.raw`let p = r"\\localhost\pipe\x";`,
    String.raw`let p = format!(r"\\{host}\pipe\{name}");`,
    String.raw`let p = format!("\\\\{}\\pipe\\{}", host, name);`,
    String.raw`let ns = r"\\10.0.0.5\root\cimv2";`,
    String.raw`let ns = "\\\\fileserver\\ROOT\\CIMV2";`,
    String.raw`let m = r"\\*\mailslot\browse";`,
    'let h = unsafe { CreateMailslotW(name, 0, 0, None) };',
    'CoCreateInstanceEx(&clsid, None, CLSCTX_REMOTE_SERVER, Some(&info), &mut results)',
    'let info = COSERVERINFO::default();',
    'unsafe { RpcStringBindingComposeW(None, w!("ncacn_ip_tcp"), host, None, None, &mut s) };',
    'unsafe { RpcBindingFromStringBindingW(s, &mut binding) };',
  ])('rejects %s', (line) => {
    expect(scanSource('x.rs', line)).not.toEqual([]);
  });

  it.each([
    // The only pipe namespace the helper and its client use.
    String.raw`pub const LOCAL_PIPE_NAMESPACE: &str = r"\\.\pipe\";`,
    String.raw`let p = "\\\\.\\pipe\\lh-elevated-00";`,
    String.raw`let p = format!("{LOCAL_PIPE_NAMESPACE}{name}");`,
    // Local WMI namespaces and local COM.
    String.raw`pub const TPM_NAMESPACE: &str = r"ROOT\CIMV2\Security\MicrosoftTpm";`,
    String.raw`let ns = r"\\.\root\cimv2";`,
    'let locator: IWbemLocator = CoCreateInstance(&WbemLocator, None, CLSCTX_INPROC_SERVER)?;',
    'RPC_C_AUTHN_LEVEL_CALL, RPC_C_IMP_LEVEL_IMPERSONATE,',
    'use windows::Win32::System::Rpc::{RPC_C_AUTHN_WINNT, RPC_C_AUTHZ_NONE};',
    '"Win32_System_Rpc",',
    // A file path the OS reported on a share is data, not a connection.
    String.raw`assert_eq!(win32_path(r"\\server\share\x.exe"), Some(r"\\server\share\x.exe".into()));`,
    'let mode = PIPE_REJECT_REMOTE_CLIENTS;',
  ])('accepts %s', (line) => {
    expect(scanSource('x.rs', line)).toEqual([]);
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

describe('packages unreachable on the shipped target (ADR 0014 §E)', () => {
  const lock = (...names: string[]) => names.map((n) => `[[package]]\nname = "${n}"\nversion = "1.0.0"\n`).join('\n');

  it('accepts a listed package in the lock, and only that one', () => {
    const text = lock('serde', 'reqwest', 'hyper');
    expect(scanCargoLock('Cargo.lock', text, new Set(['reqwest']))).toEqual([expect.stringContaining('hyper')]);
    expect(scanCargoLock('Cargo.lock', text, new Set(['reqwest', 'hyper']))).toEqual([]);
  });

  it('flags list entries that are not forbidden or not in the lock', () => {
    expect(staleUnreachable(lock('reqwest'), new Set(['reqwest']))).toEqual([]);
    expect(staleUnreachable(lock('reqwest'), new Set(['reqwest', 'hyper']))).toEqual(['hyper']);
    expect(staleUnreachable(lock('serde'), new Set(['serde']))).toEqual(['serde']);
  });

  it('rejects any forbidden package in the built tree, listed or not', () => {
    expect(scanTree('x86_64-pc-windows-msvc', ['serde', 'tauri'])).toEqual([]);
    expect(scanTree('x86_64-pc-windows-msvc', ['serde', 'reqwest'])).toEqual([expect.stringContaining('reqwest')]);
  });
});

describe('the source scan stays on (ADR 0014 §E: the tree check is an addition)', () => {
  it('walks src/engine, src-tauri and src/ui', () => {
    expect(SOURCE_ROOTS).toEqual(expect.arrayContaining(['src/engine', 'src-tauri', 'src/ui']));
  });

  it('npm run check and CI run both the source scan and the tree check', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts.check).toContain('npm run check:no-network ');
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
    expect(ci).toContain('npm run check:no-network-tree');
  });
});
