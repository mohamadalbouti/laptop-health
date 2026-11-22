//! APIs: CreateToolhelp32Snapshot, Process32FirstW/NextW,
//! OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION), GetProcessTimes,
//! QueryFullProcessImageNameW(PROCESS_NAME_WIN32), GetProcessIoCounters,
//! GetProcessMemoryInfo, ProcessIdToSessionId, GetPackageFullName,
//! WTSEnumerateProcessesW (local server only), WTSFreeMemory, CloseHandle.
//!
//! PROCESS_QUERY_LIMITED_INFORMATION only (ADR 0003): never PROCESS_VM_READ,
//! so no other process's memory or command line is ever read.

use super::OsError;
use crate::parse::from_wide;
use windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows::Win32::System::Threading::{
    GetProcessIoCounters, GetProcessTimes, IO_COUNTERS, OpenProcess, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::core::PWSTR;

struct Handle(HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: the handle was returned by an Open/Create call and is
        // closed exactly once.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

#[derive(Clone, Debug)]
pub struct ProcEntry {
    pub pid: u32,
    pub parent_pid: u32,
    /// szExeFile exactly as the OS reports it (raw; the engine inspects
    /// hidden characters in it).
    pub exe: String,
}

/// Every process in the system, from a Toolhelp snapshot.
pub fn list() -> Result<Vec<ProcEntry>, OsError> {
    // SAFETY: flags only; the handle is owned by `Handle`.
    let snap = Handle(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }?);
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut out = Vec::new();
    // SAFETY: `entry` is a properly sized PROCESSENTRY32W with dwSize set.
    let mut ok = unsafe { Process32FirstW(snap.0, &mut entry) }.is_ok();
    while ok {
        out.push(ProcEntry {
            pid: entry.th32ProcessID,
            parent_pid: entry.th32ParentProcessID,
            exe: from_wide(&entry.szExeFile),
        });
        // SAFETY: as above.
        ok = unsafe { Process32NextW(snap.0, &mut entry) }.is_ok();
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_session_list_agrees_with_the_direct_answer() {
        let all = sessions();
        let me = std::process::id();
        assert_eq!(all.get(&me).copied(), session_of(me));
        // It covers more than this process can open: the System process.
        assert_eq!(all.get(&4), Some(&0));
    }
}

#[derive(Clone, Debug, Default)]
pub struct ProcFacts {
    /// Creation time as raw FILETIME (UTC, 100 ns since 1601).
    pub creation: Option<u64>,
    /// Kernel + user time of all threads since start, in 100 ns units.
    pub cpu_100ns: Option<u64>,
    pub io_bytes: Option<u64>,
    pub working_set: Option<u64>,
}

/// The package identity of a process (ADR 0012 §4).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PackageIdentity {
    /// APPMODEL_ERROR_NO_PACKAGE: an ordinary, unpackaged process.
    None,
    FullName(String),
    /// The question could not be answered.
    Unknown,
}

/// What opening a process for limited query gave.
pub struct Opened {
    h: Handle,
}

/// Session of every process, from the local Terminal Services process
/// list. Unlike `session_of`, this answers for processes the caller cannot
/// open: on a real machine ProcessIdToSessionId failed for every one of
/// them (ADR 0012 §5, second real run), and those are exactly the ones the
/// coverage split is about.
///
/// The server handle is always the local machine (`None` =
/// WTS_CURRENT_SERVER_HANDLE): no caller can name another one, and the
/// API that opens another server is banned by check:no-network. Only SessionId and
/// ProcessId are read; the name and SID pointers are never dereferenced.
pub fn sessions() -> std::collections::BTreeMap<u32, u32> {
    use windows::Win32::System::RemoteDesktop::{
        WTS_PROCESS_INFOW, WTSEnumerateProcessesW, WTSFreeMemory,
    };
    let mut out = std::collections::BTreeMap::new();
    let mut list: *mut WTS_PROCESS_INFOW = std::ptr::null_mut();
    let mut count = 0u32;
    // SAFETY: valid out pointers; reserved 0 and version 1 as documented.
    if unsafe { WTSEnumerateProcessesW(None, 0, 1, &mut list, &mut count) }.is_err()
        || list.is_null()
    {
        return out;
    }
    // SAFETY: on success `list` points to `count` initialized entries that
    // stay valid until WTSFreeMemory below; it is freed exactly once.
    unsafe {
        for entry in std::slice::from_raw_parts(list, count as usize) {
            out.insert(entry.ProcessId, entry.SessionId);
        }
        WTSFreeMemory(list.cast());
    }
    out
}

/// The Terminal Services session of one process. Fails for a process the
/// caller cannot open; `sessions` covers those.
pub fn session_of(pid: u32) -> Option<u32> {
    use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    let mut session = 0u32;
    // SAFETY: a pid and a valid out pointer.
    unsafe { ProcessIdToSessionId(pid, &mut session) }
        .is_ok()
        .then_some(session)
}

/// Open a process with PROCESS_QUERY_LIMITED_INFORMATION only.
pub fn open(pid: u32) -> Result<Opened, OsError> {
    // SAFETY: access mask and pid only; the handle is owned by `Handle`.
    let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }?;
    Ok(Opened { h: Handle(h) })
}

fn ft(f: FILETIME) -> u64 {
    (u64::from(f.dwHighDateTime) << 32) | u64::from(f.dwLowDateTime)
}

impl Opened {
    pub fn facts(&self) -> ProcFacts {
        let mut out = ProcFacts::default();
        let (mut c, mut e, mut k, mut u) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        // SAFETY: four valid FILETIME out pointers; a valid handle.
        if unsafe { GetProcessTimes(self.h.0, &mut c, &mut e, &mut k, &mut u) }.is_ok() {
            out.creation = Some(ft(c));
            out.cpu_100ns = ft(k).checked_add(ft(u));
        }
        let mut io = IO_COUNTERS::default();
        // SAFETY: valid out pointer and handle.
        if unsafe { GetProcessIoCounters(self.h.0, &mut io) }.is_ok() {
            out.io_bytes = io.ReadTransferCount.checked_add(io.WriteTransferCount);
        }
        let mut mem = PROCESS_MEMORY_COUNTERS {
            cb: size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
            ..Default::default()
        };
        // SAFETY: valid out pointer of the size passed in `cb`.
        if unsafe { GetProcessMemoryInfo(self.h.0, &mut mem, mem.cb) }.is_ok() {
            out.working_set = Some(mem.WorkingSetSize as u64);
        }
        out
    }

    /// The package this process runs in, from its token. The identity is
    /// the system's, not a guess from a path under `WindowsApps`.
    pub fn package_identity(&self) -> PackageIdentity {
        use windows::Win32::Storage::Packaging::Appx::GetPackageFullName;
        const ERROR_SUCCESS: u32 = 0;
        const APPMODEL_ERROR_NO_PACKAGE: u32 = 15_700;
        let mut buf = [0u16; 256];
        let mut len = buf.len() as u32;
        // SAFETY: `buf` holds `len` u16s; the API writes at most that many,
        // NUL included, on a valid handle.
        let rc = unsafe { GetPackageFullName(self.h.0, &mut len, Some(PWSTR(buf.as_mut_ptr()))) };
        match rc.0 {
            ERROR_SUCCESS => PackageIdentity::FullName(from_wide(&buf)),
            APPMODEL_ERROR_NO_PACKAGE => PackageIdentity::None,
            _ => PackageIdentity::Unknown,
        }
    }

    /// The image path as Win32 returns it with dwFlags = 0
    /// (PROCESS_NAME_WIN32): drive or UNC, long names.
    pub fn image_path(&self) -> Result<String, OsError> {
        image_path_of(self.h.0)
    }
}

/// QueryFullProcessImageNameW(PROCESS_NAME_WIN32) on a process handle the
/// caller holds (opened with at least PROCESS_QUERY_LIMITED_INFORMATION).
pub(super) fn image_path_of(h: HANDLE) -> Result<String, OsError> {
    let mut buf = vec![0u16; 32_768];
    let mut len = buf.len() as u32;
    // SAFETY: `buf` holds `len` u16s; the API writes at most that many
    // and updates `len` to the characters written.
    unsafe {
        QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len)
    }?;
    Ok(String::from_utf16_lossy(
        &buf[..(len as usize).min(buf.len())],
    ))
}
