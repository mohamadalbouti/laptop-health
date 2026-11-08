//! APIs: GetTickCount64, GetSystemDirectoryW, GetWindowsDirectoryW.

use crate::parse::from_wide;
use windows::Win32::System::SystemInformation::{
    GetSystemDirectoryW, GetTickCount64, GetWindowsDirectoryW,
};

/// Milliseconds since boot.
pub fn uptime_ms() -> u64 {
    // SAFETY: no arguments.
    unsafe { GetTickCount64() }
}

/// e.g. `C:\Windows\System32`, for running powercfg by absolute path.
pub fn system_dir() -> Option<String> {
    let mut buf = [0u16; 512];
    // SAFETY: the slice length bounds the write.
    let n = unsafe { GetSystemDirectoryW(Some(&mut buf)) } as usize;
    (n > 0 && n < buf.len()).then(|| from_wide(&buf))
}

/// %SystemRoot%, for the signature-check skip rule.
pub fn windows_dir() -> Option<String> {
    let mut buf = [0u16; 512];
    // SAFETY: the slice length bounds the write.
    let n = unsafe { GetWindowsDirectoryW(Some(&mut buf)) } as usize;
    (n > 0 && n < buf.len()).then(|| from_wide(&buf))
}
