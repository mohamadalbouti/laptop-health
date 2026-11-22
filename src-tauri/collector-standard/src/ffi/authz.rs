//! APIs: GetNamedSecurityInfoW (SE_FILE_OBJECT; owner, group, DACL and
//! label), ConvertStringSidToSidW, AuthzInitializeResourceManager
//! (AUTHZ_RM_FLAG_NO_AUDIT), AuthzInitializeContextFromToken,
//! AuthzInitializeContextFromSid (AUTHZ_SKIP_TOKEN_GROUPS),
//! AuthzAccessCheck (MAXIMUM_ALLOWED), AuthzFreeContext,
//! AuthzFreeResourceManager, LocalFree.
//!
//! "Could a standard user replace this exe?" for a process that may be
//! elevated (ADR 0013 §6). The kernel-open probe in `access.rs` cannot
//! answer that here: it answers for this process's token, an
//! administrator's. So the SYSTEM evaluates each target's security
//! descriptor for standard-user subjects, with Authz: deny ACEs, ACE
//! order, inheritance, owner rights and labels are its job, not ours.
//!
//! Subjects: the non-elevated half of this process's split token when it
//! is elevated, this process's own token when it is not elevated, and
//! always the groups Users, Authenticated Users, Everyone and INTERACTIVE.
//!
//! Read-only: nothing is opened for writing, no descriptor is changed. A
//! descriptor that cannot be read is an `Err`, which the verdict turns
//! into a refusal.

use super::token::{self, Token};
use crate::elevation::location::{self, Target, Unsafe};
use windows::Win32::Foundation::{HLOCAL, LUID, LocalFree};
use windows::Win32::Security::Authorization::{
    AUTHZ_ACCESS_CHECK_FLAGS, AUTHZ_ACCESS_REPLY, AUTHZ_ACCESS_REQUEST,
    AUTHZ_CLIENT_CONTEXT_HANDLE, AUTHZ_RESOURCE_MANAGER_HANDLE, AUTHZ_RM_FLAG_NO_AUDIT,
    AUTHZ_SKIP_TOKEN_GROUPS, AuthzAccessCheck, AuthzFreeContext, AuthzFreeResourceManager,
    AuthzInitializeContextFromSid, AuthzInitializeContextFromToken, AuthzInitializeResourceManager,
    ConvertStringSidToSidW, GetNamedSecurityInfoW, SE_FILE_OBJECT,
};
use windows::Win32::Security::{
    DACL_SECURITY_INFORMATION, GROUP_SECURITY_INFORMATION, LABEL_SECURITY_INFORMATION,
    OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
};
use windows::core::{HSTRING, PCWSTR};

const MAXIMUM_ALLOWED: u32 = 0x0200_0000;

/// The standard-user groups every check includes (ADR 0013 §6): Users,
/// Authenticated Users, Everyone, INTERACTIVE. Used as Authz subjects
/// only; never in any ACL this program creates.
pub const STANDARD_GROUP_SIDS: [&str; 4] = ["S-1-5-32-545", "S-1-5-11", "S-1-1-0", "S-1-5-4"];

struct Rm(AUTHZ_RESOURCE_MANAGER_HANDLE);
impl Drop for Rm {
    fn drop(&mut self) {
        // SAFETY: from AuthzInitializeResourceManager, freed once.
        unsafe {
            let _ = AuthzFreeResourceManager(self.0);
        }
    }
}

struct Ctx(AUTHZ_CLIENT_CONTEXT_HANDLE);
impl Drop for Ctx {
    fn drop(&mut self) {
        // SAFETY: from AuthzInitializeContextFrom*, freed once.
        unsafe {
            let _ = AuthzFreeContext(self.0);
        }
    }
}

/// A buffer the system allocated with LocalAlloc, freed once.
struct Local(*mut core::ffi::c_void);
impl Drop for Local {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: allocated by the API that returned it, freed once.
            unsafe {
                let _ = LocalFree(Some(HLOCAL(self.0)));
            }
        }
    }
}

fn resource_manager() -> Option<Rm> {
    let mut h = AUTHZ_RESOURCE_MANAGER_HANDLE::default();
    // SAFETY: no callbacks, no name, a valid out pointer.
    unsafe {
        AuthzInitializeResourceManager(
            AUTHZ_RM_FLAG_NO_AUDIT.0,
            None,
            None,
            None,
            PCWSTR::null(),
            &mut h,
        )
    }
    .ok()?;
    Some(Rm(h))
}

fn token_context(rm: &Rm, t: &Token) -> Option<Ctx> {
    let mut h = AUTHZ_CLIENT_CONTEXT_HANDLE::default();
    // SAFETY: a TOKEN_QUERY (or identification-level) token handle that
    // outlives the call; a valid out pointer.
    unsafe {
        AuthzInitializeContextFromToken(0, t.raw(), rm.0, None, LUID::default(), None, &mut h)
    }
    .ok()?;
    Some(Ctx(h))
}

fn sid_context(rm: &Rm, sid: &str) -> Option<Ctx> {
    let mut psid = PSID::default();
    // SAFETY: a NUL-terminated string; the SID is freed by `Local`.
    unsafe { ConvertStringSidToSidW(&HSTRING::from(sid), &mut psid) }.ok()?;
    let _sid = Local(psid.0);
    let mut h = AUTHZ_CLIENT_CONTEXT_HANDLE::default();
    // SAFETY: a valid SID alive for the call; AUTHZ_SKIP_TOKEN_GROUPS
    // makes the group SID itself the context's only identity.
    unsafe {
        AuthzInitializeContextFromSid(
            AUTHZ_SKIP_TOKEN_GROUPS,
            psid,
            rm.0,
            None,
            LUID::default(),
            None,
            &mut h,
        )
    }
    .ok()?;
    Some(Ctx(h))
}

/// The security descriptor of a file or folder, or `None`.
fn descriptor(path: &str) -> Option<Local> {
    let mut sd = PSECURITY_DESCRIPTOR::default();
    // SAFETY: a NUL-terminated path; only the descriptor out pointer is
    // requested, and it is freed by `Local`.
    let rc = unsafe {
        GetNamedSecurityInfoW(
            &HSTRING::from(path),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION
                | GROUP_SECURITY_INFORMATION
                | DACL_SECURITY_INFORMATION
                | LABEL_SECURITY_INFORMATION,
            None,
            None,
            None,
            None,
            &mut sd,
        )
    };
    (rc.0 == 0 && !sd.0.is_null()).then(|| Local(sd.0))
}

/// The rights the system grants `ctx` on `sd` (MAXIMUM_ALLOWED).
fn granted(ctx: &Ctx, sd: &Local) -> Option<u32> {
    let req = AUTHZ_ACCESS_REQUEST {
        DesiredAccess: MAXIMUM_ALLOWED,
        ..Default::default()
    };
    let mut mask = 0u32;
    let mut error = 0u32;
    let mut reply = AUTHZ_ACCESS_REPLY {
        ResultListLength: 1,
        GrantedAccessMask: &mut mask,
        SaclEvaluationResults: std::ptr::null_mut(),
        Error: &mut error,
    };
    // SAFETY: request, reply and its two one-element arrays live on this
    // stack frame for the call; `sd` is a valid self-relative descriptor.
    unsafe {
        AuthzAccessCheck(
            AUTHZ_ACCESS_CHECK_FLAGS(0),
            ctx.0,
            &req,
            None,
            PSECURITY_DESCRIPTOR(sd.0),
            None,
            &mut reply,
            None,
        )
    }
    .ok()?;
    // ERROR_ACCESS_DENIED with mask 0 is an answer ("no rights").
    (error == 0 || error == 5).then_some(mask)
}

/// The standard-user subjects for this process.
fn subjects(rm: &Rm) -> Option<Vec<Ctx>> {
    let mut out = Vec::new();
    if let Some(linked) = token::linked_standard_token() {
        out.push(token_context(rm, &linked)?);
    } else if !token::is_elevated() {
        out.push(token_context(rm, &token::own()?)?);
    }
    // An elevated token with no linked token (UAC off, the built-in
    // Administrator) has no standard half: the groups still answer.
    for sid in STANDARD_GROUP_SIDS {
        out.push(sid_context(rm, sid)?);
    }
    Some(out)
}

/// Union of the rights every standard-user subject holds on `path`.
fn union_granted(subjects: &[Ctx], path: &str) -> Result<u32, ()> {
    let sd = descriptor(path).ok_or(())?;
    let mut mask = 0;
    for c in subjects {
        mask |= granted(c, &sd).ok_or(())?;
    }
    Ok(mask)
}

/// The rights `path` grants the standard-user subjects, for diagnostics
/// and tests. `None` when the system could not answer.
pub fn standard_user_rights(path: &str) -> Option<u32> {
    let rm = resource_manager()?;
    let subjects = subjects(&rm)?;
    union_granted(&subjects, path).ok()
}

/// The check both the helper (on itself) and the client (before it
/// launches the helper) run. Remote and non-drive paths are refused by
/// the plan before any descriptor is read.
pub fn check_location(exe: &str) -> Result<(), Unsafe> {
    if !super::sys::is_local_file_path(exe) {
        return Err(Unsafe::NotLocal);
    }
    let first = location::targets(exe).ok_or(Unsafe::NotLocal)?;
    let unreadable = || Unsafe::Unreadable {
        path: first[0].path.clone(),
    };
    let rm = resource_manager().ok_or_else(unreadable)?;
    let subjects = subjects(&rm).ok_or_else(unreadable)?;
    location::verdict(exe, |t: &Target| union_granted(&subjects, &t.path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::elevation::location::{FILE_ADD_FILE, FILE_WRITE_DATA};

    fn scratch(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("lh-authz-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn system32_is_safe_for_its_own_programs() {
        let sys = super::super::sys::system_dir().unwrap();
        assert_eq!(check_location(&format!(r"{sys}\notepad.exe")), Ok(()));
    }

    #[test]
    fn a_folder_the_user_owns_is_writable() {
        if token::is_elevated() {
            return; // the user's own token is then not a subject
        }
        let d = scratch("own");
        let exe = d.join("lh-elevated.exe");
        std::fs::write(&exe, b"x").unwrap();
        let r = check_location(&exe.to_string_lossy());
        assert!(
            matches!(&r, Err(Unsafe::Writable { path, .. }) if path == &*exe.to_string_lossy()),
            "{r:?}"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The group subjects really answer (an Authz context from a group SID
    /// that silently matched nothing would make every folder look safe).
    /// The folder's ACL is changed with icacls on a scratch folder this
    /// test created: Users get add-file on the folder.
    #[test]
    fn a_folder_writable_by_users_is_refused() {
        let d = scratch("users");
        let exe = d.join("lh-elevated.exe");
        std::fs::write(&exe, b"x").unwrap();
        let icacls = format!(r"{}\icacls.exe", super::super::sys::system_dir().unwrap());
        let ok = std::process::Command::new(icacls)
            .arg(&d)
            .args(["/grant", "*S-1-5-32-545:(WD)"])
            .stdout(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        assert!(ok, "icacls");
        let rights = standard_user_rights(&d.to_string_lossy()).unwrap();
        assert_ne!(rights & FILE_ADD_FILE, 0, "{rights:#x}");
        // Elevated or not, the group subject alone makes the folder unsafe.
        assert!(matches!(
            check_location(&exe.to_string_lossy()),
            Err(Unsafe::Writable { .. })
        ));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn writable_system_subfolders_are_found() {
        // C:\Windows\Tasks lets standard users create files (ADR 0012).
        let win = super::super::sys::windows_dir().unwrap();
        let tasks = format!(r"{win}\Tasks");
        if std::fs::metadata(&tasks).is_err() {
            return;
        }
        if let Some(r) = standard_user_rights(&tasks) {
            assert_ne!(r & (FILE_ADD_FILE | FILE_WRITE_DATA), 0, "{r:#x}");
        }
    }

    #[test]
    fn a_missing_file_is_unreadable_not_safe() {
        let sys = super::super::sys::system_dir().unwrap();
        assert!(matches!(
            check_location(&format!(r"{sys}\no-such-lh-file.exe")),
            Err(Unsafe::Unreadable { .. })
        ));
        assert_eq!(
            check_location(r"\\server\share\lh-elevated.exe"),
            Err(Unsafe::NotLocal)
        );
    }

    #[test]
    fn the_group_list_is_the_one_adr_0013_names() {
        assert_eq!(
            STANDARD_GROUP_SIDS,
            ["S-1-5-32-545", "S-1-5-11", "S-1-1-0", "S-1-5-4"]
        );
    }
}
