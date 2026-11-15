//! APIs: CreateFileW(OPEN_EXISTING), CloseHandle.
//!
//! The kernel access probe (ADR 0012 §1): what the token running this
//! process may do to a file and to its folder. The kernel answers, so this
//! code never reads or evaluates an ACL: deny ACEs, inheritance, OWNER
//! RIGHTS, implicit owner rights and integrity labels are all the
//! kernel's job, and `C:\Windows\Temp` (ACL unreadable, writable) gets a
//! true answer instead of "unknown".
//!
//! Security rules, each one tested below:
//! - `probe` checks the path through `sys::is_local_file_path` itself
//!   (ADR 0012 §0): a UNC path or a network drive is never opened.
//! - `OPEN_EXISTING` only, built here from a fixed table of rights: no
//!   caller passes an access mask, a disposition or a flag.
//! - One right per open. Never `FILE_FLAG_DELETE_ON_CLOSE`, never a
//!   create disposition, never a read or a write on the handle.
//! - `FILE_FLAG_OPEN_REPARSE_POINT` on the file: a symbolic link is
//!   probed as itself, never followed (whoever can replace the link can
//!   redirect it, so the answer stays true for "can this be replaced").
//! - Every handle is closed by `Handle::drop`, on every path.
//!
//! Meaning: "the account that ran the scan, without elevation". An
//! elevated caller gets answers for the elevated token; the collector
//! reports `not_supported` then (sources/sample.rs).

use crate::model::{Access, AccessCheck, FileRight, FolderRight};
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows::core::HSTRING;

// Access masks (winnt.h). FILE_ADD_FILE and FILE_WRITE_DATA share a bit:
// on a directory it means "create a file in it".
const FILE_ADD_FILE: u32 = 0x0002;
const FILE_WRITE_DATA: u32 = 0x0002;
const FILE_DELETE_CHILD: u32 = 0x0040;
const DELETE: u32 = 0x0001_0000;
const WRITE_DAC: u32 = 0x0004_0000;
const WRITE_OWNER: u32 = 0x0008_0000;

/// The only rights ever requested on a folder.
pub const FOLDER_PROBES: [(FolderRight, u32); 4] = [
    (FolderRight::AddFile, FILE_ADD_FILE),
    (FolderRight::DeleteChild, FILE_DELETE_CHILD),
    (FolderRight::WriteDac, WRITE_DAC),
    (FolderRight::WriteOwner, WRITE_OWNER),
];

/// The only rights ever requested on a file.
pub const FILE_PROBES: [(FileRight, u32); 4] = [
    (FileRight::WriteData, FILE_WRITE_DATA),
    (FileRight::Delete, DELETE),
    (FileRight::WriteDac, WRITE_DAC),
    (FileRight::WriteOwner, WRITE_OWNER),
];

const ERROR_ACCESS_DENIED: u32 = 5;
const ERROR_SHARING_VIOLATION: u32 = 32;

/// What one open told us about one right.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Granted,
    Denied,
    /// Not found, bad path, or any other error: no answer.
    Failed,
}

/// `None` = the open succeeded. A sharing violation is checked after the
/// access check, so it means the right was granted and the file is in use.
pub fn outcome(win32_error: Option<u32>) -> Outcome {
    match win32_error {
        None | Some(ERROR_SHARING_VIOLATION) => Outcome::Granted,
        Some(ERROR_ACCESS_DENIED) => Outcome::Denied,
        Some(_) => Outcome::Failed,
    }
}

/// The Win32 code inside an HRESULT_FROM_WIN32 value.
fn win32_code(hr: i32) -> u32 {
    let u = hr as u32;
    if u & 0xFFFF_0000 == 0x8007_0000 {
        u & 0xFFFF
    } else {
        u
    }
}

struct Handle(HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: the handle came from CreateFileW and is closed exactly once.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Target {
    Folder,
    File,
}

/// One CreateFileW with exactly one right, closed at once.
fn open_once(path: &HSTRING, mask: u32, target: Target) -> Outcome {
    let flags: FILE_FLAGS_AND_ATTRIBUTES = match target {
        // Needed to open a directory at all; grants nothing without
        // SeBackupPrivilege enabled, which a standard token lacks.
        Target::Folder => FILE_FLAG_BACKUP_SEMANTICS,
        Target::File => FILE_FLAG_OPEN_REPARSE_POINT,
    };
    // SAFETY: a valid NUL-terminated path that outlives the call; no
    // security attributes and no template. OPEN_EXISTING never creates.
    let r = unsafe {
        CreateFileW(
            path,
            mask,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            OPEN_EXISTING,
            flags,
            None,
        )
    };
    match r {
        Ok(h) => {
            let _guard = Handle(h);
            outcome(None)
        }
        Err(e) => outcome(Some(win32_code(e.code().0))),
    }
}

/// Granted rights, or `None` when any probe got no answer.
fn granted<R: Copy + Ord>(path: &str, probes: &[(R, u32)], target: Target) -> Option<Vec<R>> {
    let wide = HSTRING::from(path);
    let mut out = Vec::new();
    for &(right, mask) in probes {
        match open_once(&wide, mask, target) {
            Outcome::Granted => out.push(right),
            Outcome::Denied => {}
            Outcome::Failed => return None,
        }
    }
    out.sort();
    Some(out)
}

/// The folder that contains `path` (`C:\a\b.exe` -> `C:\a`, `C:\b.exe` -> `C:\`).
pub fn folder_of(path: &str) -> Option<&str> {
    let i = path.rfind('\\')?;
    if i < 2 {
        return None;
    }
    // Keep the separator of a drive root: "C:" alone is the current
    // directory on that drive, not its root.
    Some(if i == 2 { &path[..3] } else { &path[..i] })
}

/// Kernel access facts for a file and its folder. Remote and non-drive
/// paths are refused here, before any open (ADR 0012 §0).
pub fn probe(path: &str) -> Access {
    probe_with(path, super::sys::is_local_file_path)
}

/// `probe` with the locality gate injected, so the gate is tested apart
/// from GetDriveTypeW.
pub fn probe_with(path: &str, is_local: impl Fn(&str) -> bool) -> Access {
    if !is_local(path) {
        return Access::not_probed(AccessCheck::SkippedRemote);
    }
    let Some(folder) = folder_of(path) else {
        return Access::not_probed(AccessCheck::NoPath);
    };
    let folder = granted(folder, &FOLDER_PROBES, Target::Folder);
    let file = granted(path, &FILE_PROBES, Target::File);
    Access {
        check: if folder.is_none() && file.is_none() {
            AccessCheck::Error
        } else {
            AccessCheck::Checked
        },
        folder,
        file,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sharing_violation_is_a_granted_right_in_use() {
        assert_eq!(outcome(None), Outcome::Granted);
        assert_eq!(outcome(Some(32)), Outcome::Granted);
        assert_eq!(outcome(Some(5)), Outcome::Denied);
        assert_eq!(outcome(Some(2)), Outcome::Failed);
        assert_eq!(outcome(Some(3)), Outcome::Failed);
        assert_eq!(win32_code(0x8007_0020_u32 as i32), 32);
        assert_eq!(win32_code(0x8007_0005_u32 as i32), 5);
    }

    #[test]
    fn exactly_one_right_per_open_and_no_write_or_create_mask() {
        const GENERIC_ALL: u32 = 0x1000_0000;
        const GENERIC_WRITE: u32 = 0x4000_0000;
        const FILE_APPEND_DATA: u32 = 0x0004;
        let masks = FOLDER_PROBES
            .iter()
            .map(|p| p.1)
            .chain(FILE_PROBES.iter().map(|p| p.1));
        for m in masks {
            assert_eq!(m.count_ones(), 1, "one right per open: {m:#x}");
            assert_eq!(m & (GENERIC_ALL | GENERIC_WRITE | FILE_APPEND_DATA), 0);
        }
    }

    #[test]
    fn folder_of_keeps_drive_roots() {
        assert_eq!(folder_of(r"C:\a\b.exe"), Some(r"C:\a"));
        assert_eq!(folder_of(r"C:\b.exe"), Some(r"C:\"));
        assert_eq!(folder_of("b.exe"), None);
        assert_eq!(folder_of(r"C:b.exe"), None);
    }

    #[test]
    fn remote_paths_are_refused_before_any_open() {
        // The gate is the real parser with every drive but C: remote. A
        // refused path returns before `granted`, the only caller of
        // CreateFileW, so a not_probed result means nothing was opened.
        let gate = |p: &str| {
            crate::parse::is_local_drive_path(p, |d| {
                if d == 'C' {
                    crate::parse::DriveKind::Local
                } else {
                    crate::parse::DriveKind::Remote
                }
            })
        };
        for p in [
            r"\\attacker\share\x.exe",
            r"\\?\UNC\attacker\share\x.exe",
            r"Z:\mapped\x.exe",
        ] {
            assert_eq!(
                probe_with(p, gate),
                Access::not_probed(AccessCheck::SkippedRemote),
                "{p}"
            );
        }
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("lh-access-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("scratch dir");
        dir
    }

    #[test]
    fn a_file_in_the_users_temp_is_writable_and_nothing_is_created() {
        let dir = scratch("own");
        let file = dir.join("probe.bin");
        std::fs::write(&file, b"x").expect("write");
        let a = probe(&file.to_string_lossy());
        assert_eq!(a.check, AccessCheck::Checked);
        assert!(
            a.folder
                .as_deref()
                .is_some_and(|f| f.contains(&FolderRight::AddFile))
        );
        assert!(
            a.file
                .as_deref()
                .is_some_and(|f| f.contains(&FileRight::WriteData))
        );
        // The probe did not touch the contents or create a sibling.
        assert_eq!(std::fs::read(&file).expect("read"), b"x");
        assert_eq!(std::fs::read_dir(&dir).expect("ls").count(), 1);

        // A missing file is never created: no answer for it, and still absent.
        let missing = dir.join("missing.exe");
        let a = probe(&missing.to_string_lossy());
        assert_eq!(a.file, None);
        assert!(!missing.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_in_use_reports_its_rights() {
        let dir = scratch("busy");
        let file = dir.join("busy.bin");
        std::fs::write(&file, b"x").expect("write");
        // Held open without sharing: every probe hits a sharing violation.
        let held = {
            use std::os::windows::fs::OpenOptionsExt;
            std::fs::OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(&file)
                .expect("hold")
        };
        let a = probe(&file.to_string_lossy());
        assert!(
            a.file
                .as_deref()
                .is_some_and(|f| f.contains(&FileRight::WriteData))
        );
        drop(held);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn system32_is_not_writable_by_a_standard_user() {
        if super::super::token::is_elevated() {
            return; // an elevated test run answers for the admin token
        }
        let Some(sys) = super::super::sys::system_dir() else {
            return;
        };
        let a = probe(&format!(r"{sys}\kernel32.dll"));
        assert_eq!(a.check, AccessCheck::Checked);
        assert_eq!(a.folder, Some(vec![]));
        assert_eq!(a.file, Some(vec![]));
    }
}
