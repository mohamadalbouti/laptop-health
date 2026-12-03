//! APIs: ConvertStringSecurityDescriptorToSecurityDescriptorW, CreateFileW
//! (CREATE_NEW), CloseHandle, LocalFree, GetCurrentPackageFullName (size
//! query), GetUserDefaultUILanguage, MessageBoxW.
//!
//! The app's only `unsafe` code (ADR 0014 §B). Two jobs, both for the
//! app's own use, neither reading nor touching anything of the system:
//! - create a new, empty data file whose DACL grants the current user
//!   alone (SPEC-SECURITY §8). Everything after creation (writing,
//!   renaming, deleting) is plain std::fs in `data.rs`;
//! - show a native box when there is no window to speak for the app: an
//!   elevated start (ADR 0018) or a failed one (ADR 0022), in the language
//!   Windows is shown in.
//!
//! The collector's FFI (`lh_collector::ffi`) stays read-only: writing is
//! the app's business, so it lives here.

use std::io;
use std::path::Path;
use windows::Win32::Foundation::{CloseHandle, ERROR_INSUFFICIENT_BUFFER, HLOCAL, LocalFree};
use windows::Win32::Globalization::GetUserDefaultUILanguage;
use windows::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
use windows::Win32::Storage::FileSystem::{
    CREATE_NEW, CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_NONE,
};
use windows::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;
use windows::Win32::UI::WindowsAndMessaging::{
    MB_ICONERROR, MB_OK, MB_RIGHT, MB_RTLREADING, MB_SETFOREGROUND, MessageBoxW,
};
use windows::core::HSTRING;

const GENERIC_WRITE: u32 = 0x4000_0000;

/// `CreatePrivate` for real: CreateFileW with CREATE_NEW and a security
/// descriptor built from `crate::data::file_sddl`. Fails if the file
/// exists, so an existing file's ACL is never inherited by mistake.
pub struct Private;

impl crate::data::CreatePrivate for Private {
    fn create_private(&self, path: &Path) -> io::Result<()> {
        let sid = lh_collector::ffi::token::user_sid()
            .ok_or_else(|| io::Error::from(io::ErrorKind::PermissionDenied))?;
        let sddl = crate::data::file_sddl(&sid)
            .ok_or_else(|| io::Error::from(io::ErrorKind::PermissionDenied))?;
        let mut sd = PSECURITY_DESCRIPTOR::default();
        // SAFETY: a NUL-terminated SDDL string; the descriptor is freed
        // with LocalFree below, once, after CreateFileW copied it.
        unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                &HSTRING::from(sddl),
                SDDL_REVISION_1,
                &mut sd,
                None,
            )
        }
        .map_err(|_| io::Error::from(io::ErrorKind::PermissionDenied))?;
        let sa = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd.0,
            bInheritHandle: false.into(),
        };
        // SAFETY: a valid path string; `sa` and the descriptor it points
        // to outlive the call.
        let h = unsafe {
            CreateFileW(
                &HSTRING::from(path.as_os_str()),
                GENERIC_WRITE,
                FILE_SHARE_NONE,
                Some(&sa),
                CREATE_NEW,
                FILE_ATTRIBUTE_NORMAL,
                None,
            )
        };
        // SAFETY: allocated by ConvertStringSecurityDescriptor..., freed once.
        unsafe {
            let _ = LocalFree(Some(HLOCAL(sd.0)));
        }
        let h = h.map_err(|e| io::Error::from_raw_os_error(e.code().0 & 0xFFFF))?;
        // SAFETY: a handle just returned by CreateFileW, closed once.
        unsafe {
            let _ = CloseHandle(h);
        }
        Ok(())
    }
}

/// True when the process runs with package identity (the MSIX from the
/// Store, ADR 0020). A size query only: no name is read or kept.
pub fn is_packaged() -> bool {
    let mut len = 0u32;
    // SAFETY: size query with no buffer; `len` is a valid out pointer. A
    // packaged process answers ERROR_INSUFFICIENT_BUFFER, an unpackaged one
    // APPMODEL_ERROR_NO_PACKAGE.
    unsafe { GetCurrentPackageFullName(&mut len, None) == ERROR_INSUFFICIENT_BUFFER }
}

/// The LANGID Windows shows its own interface in, for this user.
pub fn ui_langid() -> u16 {
    // SAFETY: no arguments, no pointers.
    unsafe { GetUserDefaultUILanguage() }
}

/// A modal error box with an OK button, no owner window. Arabic reads from
/// the right: without MB_RTLREADING the box lays the text out left to
/// right, and a sentence holding an English word comes out scrambled.
pub fn error_box(t: &crate::native_text::Text) {
    let mut style = MB_OK | MB_ICONERROR | MB_SETFOREGROUND;
    if t.rtl {
        style |= MB_RTLREADING | MB_RIGHT;
    }
    // SAFETY: two NUL-terminated wide strings alive for the call; no owner.
    unsafe {
        MessageBoxW(
            None,
            &HSTRING::from(t.body.as_str()),
            &HSTRING::from(t.title.as_str()),
            style,
        );
    }
}
