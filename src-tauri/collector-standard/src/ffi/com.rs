//! APIs: CoInitializeEx, CoUninitialize.
//!
//! Each stage runs on its own thread (stage.rs), so each initializes COM
//! for itself. A thread abandoned by the watchdog never reaches Drop; it
//! ends with the process.

use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize};

pub struct ComGuard {
    initialized: bool,
}

/// Initialize COM (MTA) for the current thread.
pub fn init() -> ComGuard {
    // SAFETY: no pointers; balanced by CoUninitialize in Drop only when it
    // succeeded (S_OK or S_FALSE).
    let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    ComGuard {
        initialized: hr.is_ok(),
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.initialized {
            // SAFETY: paired with a successful CoInitializeEx on this thread.
            unsafe { CoUninitialize() };
        }
    }
}
