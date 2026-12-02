// DLL planting probe (security-review.md §3.2, SPEC-SECURITY §4, ADR 0009).
// Built by tools/dll-plant-test.ps1 with rustc, never by the workspace.
//
// Copied next to a SpecFit binary under the names of DLLs it loads. If the
// loader ever picks a copy from the app's folder, DllMain appends one line
// to a file in SPECFIT_DLL_PROBE_DIR. It does nothing else, and nothing at
// all when that variable is not set.

#![crate_type = "cdylib"]

use std::io::Write;

const DLL_PROCESS_ATTACH: u32 = 1;

#[no_mangle]
#[allow(non_snake_case)]
pub extern "system" fn DllMain(_module: *mut u8, reason: u32, _reserved: *mut u8) -> i32 {
    if reason == DLL_PROCESS_ATTACH {
        if let Some(dir) = std::env::var_os("SPECFIT_DLL_PROBE_DIR") {
            let path = std::path::Path::new(&dir).join(format!("hit-{}.txt", std::process::id()));
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
                let _ = f.write_all(b"a planted DLL was loaded\n");
            }
        }
    }
    1
}
