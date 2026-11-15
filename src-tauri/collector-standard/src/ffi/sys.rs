//! APIs: GetTickCount64, GetSystemDirectoryW, GetWindowsDirectoryW,
//! GetDriveTypeW, ExpandEnvironmentStringsW, GetFileAttributesW.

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

/// `%VAR%` references expanded with this process's environment. Text with
/// an embedded NUL, or an expansion longer than the buffer, comes back
/// unchanged: the caller must never check a path other than the one it
/// reports.
pub fn expand_env(s: &str) -> String {
    use windows::Win32::System::Environment::ExpandEnvironmentStringsW;
    use windows::core::HSTRING;
    if s.contains(char::from(0)) || !s.contains('%') {
        return s.to_owned();
    }
    let mut buf = vec![0u16; 32_768];
    // SAFETY: a valid NUL-terminated source; the slice length bounds the
    // write.
    let n = unsafe { ExpandEnvironmentStringsW(&HSTRING::from(s), Some(&mut buf)) } as usize;
    if n == 0 || n > buf.len() {
        return s.to_owned();
    }
    from_wide(&buf)
}

/// The path names an existing file (not a directory). Attributes only: the
/// file is not opened. Callers pass paths that passed `is_local_file_path`
/// (ADR 0012 §0); this refuses the rest itself.
pub fn is_existing_file(path: &str) -> bool {
    use windows::Win32::Storage::FileSystem::GetFileAttributesW;
    use windows::core::HSTRING;
    const INVALID_FILE_ATTRIBUTES: u32 = u32::MAX;
    const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
    if path.contains(char::from(0)) || path.len() > 1024 || !is_local_file_path(path) {
        return false;
    }
    // SAFETY: a valid NUL-terminated path that outlives the call.
    let attrs = unsafe { GetFileAttributesW(&HSTRING::from(path)) };
    attrs != INVALID_FILE_ATTRIBUTES && attrs & FILE_ATTRIBUTE_DIRECTORY == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expansion_and_existence() {
        let win = windows_dir().unwrap();
        assert!(expand_env(r"%windir%\x").eq_ignore_ascii_case(&format!(r"{win}\x")));
        assert_eq!(expand_env("%no_such_var_lh%"), "%no_such_var_lh%");
        let nul = format!("a{}%windir%", char::from(0));
        assert_eq!(expand_env(&nul), nul);
        let sys = system_dir().unwrap();
        assert!(is_existing_file(&format!(r"{sys}\kernel32.dll")));
        assert!(!is_existing_file(&sys), "a directory is not a file");
        assert!(!is_existing_file(r"\localhost\c$\Windows\win.ini"));
        assert!(!is_existing_file("kernel32.dll"));
    }
}
