//! APIs: GetTickCount64, GetSystemDirectoryW, GetWindowsDirectoryW,
//! GetDriveTypeW.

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

/// `GetDriveTypeW` on `X:\`, reduced to local / remote / unknown.
pub fn drive_kind(letter: char) -> crate::parse::DriveKind {
    use crate::parse::DriveKind;
    use windows::Win32::Storage::FileSystem::GetDriveTypeW;
    use windows::core::HSTRING;
    // DRIVE_UNKNOWN 0, DRIVE_NO_ROOT_DIR 1, REMOVABLE 2, FIXED 3, REMOTE 4,
    // CDROM 5, RAMDISK 6.
    // SAFETY: a valid NUL-terminated root path that outlives the call.
    match unsafe { GetDriveTypeW(&HSTRING::from(format!("{letter}:\\"))) } {
        2 | 3 | 5 | 6 => DriveKind::Local,
        4 => DriveKind::Remote,
        _ => DriveKind::Unknown,
    }
}

/// The one gate before any file open (ADR 0012 §0): `X:\` on a local drive.
pub fn is_local_file_path(path: &str) -> bool {
    crate::parse::is_local_drive_path(path, drive_kind)
}
