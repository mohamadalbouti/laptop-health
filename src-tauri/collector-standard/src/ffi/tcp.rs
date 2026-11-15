//! APIs: GetExtendedTcpTable (TCP_TABLE_OWNER_PID_ALL, AF_INET and
//! AF_INET6).
//!
//! Reads the system's TCP table: no socket is opened. Raw rows only; ports
//! and addresses are converted by parse.rs (ntohs, RFC 5952), states stay
//! raw MIB_TCP_STATE codes, and the engine filters.

use super::OsError;
use windows::Win32::NetworkManagement::IpHelper::{
    GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_ALL,
};
use windows::Win32::Networking::WinSock::{AF_INET, AF_INET6};

#[derive(Clone, Debug)]
pub enum RawAddr {
    V4(u32),
    V6([u8; 16]),
}

#[derive(Clone, Debug)]
pub struct RawRow {
    pub pid: u32,
    pub state: u32,
    pub local_port_dw: u32,
    pub remote_port_dw: u32,
    pub remote: RawAddr,
}

const ERROR_INSUFFICIENT_BUFFER: u32 = 122;

/// Fetch the table for one address family into a u32-aligned buffer.
fn table(af: u32) -> Result<Vec<u32>, OsError> {
    let mut size: u32 = 0;
    for _ in 0..8 {
        let mut buf = vec![0u32; (size as usize).div_ceil(4).max(1)];
        let mut bytes = (buf.len() * 4) as u32;
        // SAFETY: `buf` holds `bytes` bytes, 4-aligned (the table's DWORD
        // fields); the API writes at most `bytes` and reports the size
        // needed when that is too small.
        let rc = unsafe {
            GetExtendedTcpTable(
                Some(buf.as_mut_ptr().cast()),
                &mut bytes,
                false,
                af,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            )
        };
        match rc {
            0 => return Ok(buf),
            ERROR_INSUFFICIENT_BUFFER => size = bytes.saturating_add(4096), // the table grows between calls
            e => return Err(OsError::from_win32(e)),
        }
    }
    Err(OsError::Other(ERROR_INSUFFICIENT_BUFFER as i32))
}

/// Rows of a MIB_*TABLE_OWNER_PID: a DWORD count followed by the rows.
fn rows<T: Copy>(buf: &[u32]) -> Vec<T> {
    let Some(&count) = buf.first() else {
        return Vec::new();
    };
    let avail = (buf.len() * 4).saturating_sub(4) / size_of::<T>();
    let n = (count as usize).min(avail);
    // SAFETY: the rows start right after the count (offset 4; T is
    // 4-aligned, all-u32/u8 fields), `n` rows fit in the buffer, and T is
    // plain old data.
    unsafe { std::slice::from_raw_parts(buf.as_ptr().add(1).cast::<T>(), n) }.to_vec()
}

pub fn connections() -> Result<Vec<RawRow>, OsError> {
    let mut out = Vec::new();
    let v4 = table(u32::from(AF_INET.0))?;
    for r in rows::<MIB_TCPROW_OWNER_PID>(&v4) {
        out.push(RawRow {
            pid: r.dwOwningPid,
            state: r.dwState,
            local_port_dw: r.dwLocalPort,
            remote_port_dw: r.dwRemotePort,
            remote: RawAddr::V4(r.dwRemoteAddr),
        });
    }
    // IPv6 may be disabled; IPv4 rows still count.
    if let Ok(v6) = table(u32::from(AF_INET6.0)) {
        for r in rows::<MIB_TCP6ROW_OWNER_PID>(&v6) {
            out.push(RawRow {
                pid: r.dwOwningPid,
                state: r.dwState,
                local_port_dw: r.dwLocalPort,
                remote_port_dw: r.dwRemotePort,
                remote: RawAddr::V6(r.ucRemoteAddr),
            });
        }
    }
    Ok(out)
}
