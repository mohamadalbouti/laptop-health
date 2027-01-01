//! APIs: Tbsi_GetDeviceInfo.
//!
//! Whether Windows sees a TPM, and its version (ADR 0030 §1). Only the
//! device description is asked for: no TBS context is created and no
//! command is sent to the TPM. tbs.dll is delay-loaded (build.rs).

use super::OsError;
use windows::Win32::System::TpmBaseServices::{TPM_DEVICE_INFO, Tbsi_GetDeviceInfo};

const TBS_SUCCESS: u32 = 0;
const TBS_E_TPM_NOT_FOUND: u32 = 0x8028_400F;
const TBS_E_ACCESS_DENIED: u32 = 0x8028_4012;

/// `Some(version)` with the raw TPM_VERSION_* code (1 = 1.2, 2 = 2.0);
/// `None` when Windows answers that there is no TPM.
pub fn version() -> Result<Option<u32>, OsError> {
    let mut info = TPM_DEVICE_INFO::default();
    // SAFETY: `info` is writable and exactly as large as the size passed.
    let rc = unsafe {
        Tbsi_GetDeviceInfo(
            size_of::<TPM_DEVICE_INFO>() as u32,
            (&raw mut info).cast(),
        )
    };
    match rc {
        TBS_SUCCESS => Ok(Some(info.tpmVersion)),
        TBS_E_TPM_NOT_FOUND => Ok(None),
        TBS_E_ACCESS_DENIED => Err(OsError::AccessDenied),
        other => Err(OsError::Other(other as i32)),
    }
}
