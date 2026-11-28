//! APIs: WinVerifyTrust (WINTRUST_ACTION_GENERIC_VERIFY_V2, file and
//! catalog), CryptCATAdminAcquireContext2, CreateFileW (read),
//! CryptCATAdminCalcHashFromFileHandle2, CryptCATAdminEnumCatalogFromHash,
//! CryptCATCatalogInfoFromContext, CryptCATAdminReleaseCatalogContext,
//! CryptCATAdminReleaseContext, CloseHandle.
//!
//! No network (SPEC-SECURITY §9, ADR 0011 §5): revocation checking is off
//! and URL retrieval is cache-only, so WinVerifyTrust never fetches a CRL.
//! No UI. The raw HRESULT is returned; the engine interprets it.
//!
//! Embedded signature first; on TRUST_E_NOSIGNATURE the system catalogs
//! are searched, since many files are catalog-signed only and would
//! otherwise read as unsigned.

use super::OsError;
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, INVALID_HANDLE_VALUE};
use windows::Win32::Security::Cryptography::Catalog::{
    CATALOG_INFO, CryptCATAdminAcquireContext2, CryptCATAdminCalcHashFromFileHandle2,
    CryptCATAdminEnumCatalogFromHash, CryptCATAdminReleaseCatalogContext,
    CryptCATAdminReleaseContext, CryptCATCatalogInfoFromContext,
};
use windows::Win32::Security::WinTrust::{
    WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_CATALOG_INFO, WINTRUST_DATA, WINTRUST_DATA_0,
    WINTRUST_FILE_INFO, WTD_CACHE_ONLY_URL_RETRIEVAL, WTD_CHOICE_CATALOG, WTD_CHOICE_FILE,
    WTD_REVOCATION_CHECK_NONE, WTD_REVOKE_NONE, WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY,
    WTD_UI_NONE, WinVerifyTrust,
};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_GENERIC_READ, FILE_SHARE_DELETE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows::core::{GUID, HSTRING, PCWSTR, w};

pub const TRUST_E_NOSIGNATURE: i32 = 0x800B_0100_u32 as i32;

pub(super) fn base_data(
    choice: windows::Win32::Security::WinTrust::WINTRUST_DATA_UNION_CHOICE,
    u: WINTRUST_DATA_0,
) -> WINTRUST_DATA {
    WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_NONE,
        dwUnionChoice: choice,
        Anonymous: u,
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_REVOCATION_CHECK_NONE,
        ..Default::default()
    }
}

/// Run WinVerifyTrust with `data`, then release its state.
///
/// SAFETY: `data` must point to fully initialized structures that outlive
/// the call.
unsafe fn verify(data: &mut WINTRUST_DATA) -> i32 {
    let mut action: GUID = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // SAFETY: per the function contract; INVALID_HANDLE_VALUE = no UI.
    unsafe {
        let hr = WinVerifyTrust(
            HWND(INVALID_HANDLE_VALUE.0),
            &mut action,
            (data as *mut WINTRUST_DATA).cast(),
        );
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        let _ = WinVerifyTrust(
            HWND(INVALID_HANDLE_VALUE.0),
            &mut action,
            (data as *mut WINTRUST_DATA).cast(),
        );
        hr
    }
}

/// Embedded Authenticode signature only.
fn verify_embedded(path: &HSTRING) -> i32 {
    let mut file = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(path.as_ptr()),
        hFile: HANDLE::default(),
        pgKnownSubject: std::ptr::null_mut(),
    };
    let mut data = base_data(WTD_CHOICE_FILE, WINTRUST_DATA_0 { pFile: &mut file });
    // SAFETY: `file` and `path` outlive the call.
    unsafe { verify(&mut data) }
}

struct File(HANDLE);
impl Drop for File {
    fn drop(&mut self) {
        // SAFETY: handle from CreateFileW, closed once.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

struct CatAdmin(isize);
impl Drop for CatAdmin {
    fn drop(&mut self) {
        // SAFETY: context from CryptCATAdminAcquireContext2, released once.
        unsafe {
            let _ = CryptCATAdminReleaseContext(self.0, 0);
        }
    }
}

/// Search the system catalogs for the file's hash and verify the catalog
/// member. `None` when no catalog lists the file.
fn verify_catalog(path: &HSTRING) -> Option<i32> {
    // SAFETY: owned HSTRING path; read-only open with full sharing.
    let file = File(
        unsafe {
            CreateFileW(
                path,
                FILE_GENERIC_READ.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                None,
                OPEN_EXISTING,
                FILE_FLAGS_AND_ATTRIBUTES(0),
                None,
            )
        }
        .ok()?,
    );
    // Modern catalogs hash with SHA-256; older ones with SHA-1 (null alg).
    for alg in [w!("SHA256"), PCWSTR::null()] {
        let mut h: isize = 0;
        // SAFETY: valid out pointer; alg is a static string or null.
        if unsafe { CryptCATAdminAcquireContext2(&mut h, None, alg, None, None) }.is_err() {
            continue;
        }
        let admin = CatAdmin(h);
        let mut size = 0u32;
        // SAFETY: size query, then a buffer of exactly that size.
        if unsafe { CryptCATAdminCalcHashFromFileHandle2(admin.0, file.0, &mut size, None, None) }
            .is_err()
            || size == 0
            || size > 64
        {
            continue;
        }
        let mut hash = vec![0u8; size as usize];
        // SAFETY: `hash` holds `size` bytes.
        if unsafe {
            CryptCATAdminCalcHashFromFileHandle2(
                admin.0,
                file.0,
                &mut size,
                Some(hash.as_mut_ptr()),
                None,
            )
        }
        .is_err()
        {
            continue;
        }
        // SAFETY: valid admin context and hash slice.
        let info = unsafe { CryptCATAdminEnumCatalogFromHash(admin.0, &hash, None, None) };
        if info == 0 {
            continue;
        }
        let mut ci = CATALOG_INFO {
            cbStruct: size_of::<CATALOG_INFO>() as u32,
            ..Default::default()
        };
        // SAFETY: valid catalog context and out struct.
        let got = unsafe { CryptCATCatalogInfoFromContext(info, &mut ci, 0) }.is_ok();
        let result = got.then(|| {
            let tag: String = hash.iter().map(|b| format!("{b:02X}")).collect();
            let tag = HSTRING::from(tag);
            let mut cat = WINTRUST_CATALOG_INFO {
                cbStruct: size_of::<WINTRUST_CATALOG_INFO>() as u32,
                pcwszCatalogFilePath: PCWSTR(ci.wszCatalogFile.as_ptr()),
                pcwszMemberTag: PCWSTR(tag.as_ptr()),
                pcwszMemberFilePath: PCWSTR(path.as_ptr()),
                hMemberFile: file.0,
                pbCalculatedFileHash: hash.as_mut_ptr(),
                cbCalculatedFileHash: size,
                hCatAdmin: admin.0,
                ..Default::default()
            };
            let mut data = base_data(WTD_CHOICE_CATALOG, WINTRUST_DATA_0 { pCatalog: &mut cat });
            // SAFETY: `cat`, `ci`, `tag`, `hash`, `file` outlive the call.
            unsafe { verify(&mut data) }
        });
        // SAFETY: releases the catalog context obtained above, once.
        unsafe {
            let _ = CryptCATAdminReleaseCatalogContext(admin.0, info, 0);
        }
        if result.is_some() {
            return result;
        }
    }
    None
}

/// Raw WinVerifyTrust HRESULT for `path` (0 = trusted).
pub fn trust_result(path: &str) -> Result<i32, OsError> {
    let p = HSTRING::from(path);
    let embedded = verify_embedded(&p);
    if embedded != TRUST_E_NOSIGNATURE {
        return Ok(embedded);
    }
    Ok(verify_catalog(&p).unwrap_or(embedded))
}
