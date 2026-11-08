//! APIs: SetDefaultDllDirectories.
//!
//! Called as the first statement of main (ADR 0009). Static imports are
//! covered separately by /DEPENDENTLOADFLAG in build.rs.

use windows::Win32::System::LibraryLoader::{
    LOAD_LIBRARY_SEARCH_SYSTEM32, SetDefaultDllDirectories,
};

/// Restrict every later LoadLibrary (including COM in-proc servers loaded
/// by name and delay-loads) to System32.
pub fn restrict_dll_search() -> bool {
    // SAFETY: takes a flags value only; no pointers.
    unsafe { SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32) }.is_ok()
}
