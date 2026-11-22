//! APIs: WinVerifyTrust (WINTRUST_ACTION_GENERIC_VERIFY_V2, embedded
//! signature, verify then close), WTHelperProvDataFromStateData,
//! WTHelperGetProvSignerFromChain, CertGetCertificateContextProperty
//! (CERT_SHA256_HASH_PROP_ID).
//!
//! The signer of an image, for the mutual check between `lh-elevated` and
//! its client (ADR 0013 §4). Embedded Authenticode only: both binaries are
//! signed by the project's own certificate, never by a catalog.
//! No network: the same flags as `trust.rs` (revocation off, cache-only
//! URL retrieval), no UI.

use crate::elevation::peer::SignerFacts;
use windows::Win32::Foundation::{HANDLE, HWND, INVALID_HANDLE_VALUE};
use windows::Win32::Security::Cryptography::{
    CERT_SHA256_HASH_PROP_ID, CertGetCertificateContextProperty,
};
use windows::Win32::Security::WinTrust::{
    WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_DATA_0, WINTRUST_FILE_INFO,
    WTD_CHOICE_FILE, WTD_STATEACTION_CLOSE, WTHelperGetProvSignerFromChain,
    WTHelperProvDataFromStateData, WinVerifyTrust,
};
use windows::core::{GUID, HSTRING, PCWSTR};

/// The leaf signer certificate's SHA-256, read from verified state.
///
/// SAFETY: `state` must be the hWVTStateData of a successful
/// WTD_STATEACTION_VERIFY call that has not been closed yet.
unsafe fn leaf_thumbprint(state: HANDLE) -> Option<[u8; 32]> {
    // SAFETY: per the function contract; every pointer is checked for
    // null before it is read, and all of them point into state that stays
    // alive until the caller closes it.
    unsafe {
        let prov = WTHelperProvDataFromStateData(state);
        if prov.is_null() {
            return None;
        }
        let sgnr = WTHelperGetProvSignerFromChain(prov, 0, false, 0);
        if sgnr.is_null() || (*sgnr).csCertChain == 0 || (*sgnr).pasCertChain.is_null() {
            return None;
        }
        let cert = (*(*sgnr).pasCertChain).pCert;
        if cert.is_null() {
            return None;
        }
        let mut out = [0u8; 32];
        let mut len = out.len() as u32;
        CertGetCertificateContextProperty(
            cert,
            CERT_SHA256_HASH_PROP_ID,
            Some(out.as_mut_ptr().cast()),
            &mut len,
        )
        .ok()?;
        (len == 32).then_some(out)
    }
}

/// WinVerifyTrust on the embedded signature of `path`, and the signer's
/// thumbprint when the signature is valid. A remote path is never opened.
pub fn embedded_signer(path: &str) -> SignerFacts {
    if !super::sys::is_local_file_path(path) {
        return SignerFacts::default();
    }
    let p = HSTRING::from(path);
    let mut file = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(p.as_ptr()),
        hFile: HANDLE::default(),
        pgKnownSubject: std::ptr::null_mut(),
    };
    let mut data: WINTRUST_DATA =
        super::trust::base_data(WTD_CHOICE_FILE, WINTRUST_DATA_0 { pFile: &mut file });
    let mut action: GUID = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // SAFETY: `data`, `file` and `p` outlive both calls; the state opened
    // by the verify call is closed by the second call on every path.
    unsafe {
        let hr = WinVerifyTrust(
            HWND(INVALID_HANDLE_VALUE.0),
            &mut action,
            (&mut data as *mut WINTRUST_DATA).cast(),
        );
        let thumbprint = if hr == 0 {
            leaf_thumbprint(data.hWVTStateData)
        } else {
            None
        };
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        let _ = WinVerifyTrust(
            HWND(INVALID_HANDLE_VALUE.0),
            &mut action,
            (&mut data as *mut WINTRUST_DATA).cast(),
        );
        SignerFacts {
            trust_result: Some(hr),
            thumbprint,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_unsigned_test_binary_has_no_signer() {
        let me = std::env::current_exe().unwrap();
        let s = embedded_signer(&me.to_string_lossy());
        assert_ne!(s.trust_result, Some(0));
        assert_eq!(s.thumbprint, None);
    }

    #[test]
    fn an_embedded_signed_system_file_has_a_thumbprint() {
        // Most of System32 is catalog-signed; a few files carry an embedded
        // signature. Skip quietly when none of them exists.
        let sys = super::super::sys::system_dir().unwrap();
        for name in ["ntoskrnl.exe", "winload.exe", "ci.dll"] {
            let s = embedded_signer(&format!(r"{sys}\{name}"));
            if s.trust_result == Some(0) {
                assert!(s.thumbprint.is_some(), "{name}");
                return;
            }
        }
    }

    #[test]
    fn remote_paths_are_never_opened() {
        assert_eq!(
            embedded_signer(r"\\attacker\share\lh-elevated.exe"),
            SignerFacts::default()
        );
    }
}
