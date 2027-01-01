//! The only module tree where `unsafe` is allowed (ADR 0003, ADR 0011 §2).
//!
//! Rules for every file here:
//! - read-only: no API that writes, modifies settings or injects;
//! - processes are opened with PROCESS_QUERY_LIMITED_INFORMATION only,
//!   never PROCESS_VM_READ, so no other process's memory is ever read;
//! - no script engine, no network API, no driver;
//! - every unsafe block states the invariant it relies on (SAFETY:);
//! - nothing here interprets a value: raw facts out, judgments in the
//!   engine.
//!
//! Each file's header names the Win32 APIs it calls.

pub mod access;
pub mod authz;
pub mod com;
pub mod disk;
pub mod dll;
pub mod dxgi;
pub mod hash;
pub mod launch;
pub mod package;
pub mod pdh;
pub mod pipe;
pub mod process;
pub mod registry;
pub mod shell;
pub mod signer;
pub mod sys;
pub mod tasks;
pub mod tcp;
pub mod token;
pub mod tpm;
pub mod trust;
pub mod version;
pub mod window;
pub mod wmi;

/// An OS failure, reduced to what the contract can express.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OsError {
    AccessDenied,
    NotFound,
    Timeout,
    /// Any other HRESULT / Win32 error code.
    Other(i32),
}

impl OsError {
    pub fn from_hresult(hr: i32) -> Self {
        const E_ACCESSDENIED: i32 = 0x8007_0005_u32 as i32;
        const WBEM_E_ACCESS_DENIED: i32 = 0x8004_1003_u32 as i32;
        const WBEM_E_INVALID_CLASS: i32 = 0x8004_1010_u32 as i32;
        const WBEM_E_INVALID_NAMESPACE: i32 = 0x8004_100E_u32 as i32;
        const E_NOTFOUND: i32 = 0x8007_0490_u32 as i32;
        const E_FILENOTFOUND: i32 = 0x8007_0002_u32 as i32;
        match hr {
            E_ACCESSDENIED | WBEM_E_ACCESS_DENIED => Self::AccessDenied,
            WBEM_E_INVALID_CLASS | WBEM_E_INVALID_NAMESPACE | E_NOTFOUND | E_FILENOTFOUND => {
                Self::NotFound
            }
            _ => Self::Other(hr),
        }
    }

    pub fn from_win32(code: u32) -> Self {
        match code {
            5 => Self::AccessDenied,
            2 | 3 | 1168 => Self::NotFound,
            1460 => Self::Timeout,
            c => Self::Other(c as i32),
        }
    }
}

impl From<windows::core::Error> for OsError {
    fn from(e: windows::core::Error) -> Self {
        Self::from_hresult(e.code().0)
    }
}
