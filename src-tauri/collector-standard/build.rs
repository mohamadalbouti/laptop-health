// Link-time DLL hardening (SPEC-SECURITY §4, ADR 0009, ADR 0011).
//
// SetDefaultDllDirectories in main() governs LoadLibrary calls made after
// it runs. It cannot govern the exe's static imports: the loader resolves
// those before main, with the standard search order, which starts at the
// exe's own folder. pdh.dll, wintrust.dll, dxgi.dll and others are not
// KnownDLLs, so a planted copy next to the exe would load. The
// DEPENDENTLOADFLAG in the load config makes the loader resolve static
// imports from System32 only (Windows 10 1607+).
/// System32 DLLs this binary imports whose own imports are not KnownDLLs
/// (checked by tools/dll-plant-test.ps1, which plants those names too).
const DELAY_LOAD: &[&str] = &["wtsapi32.dll", "tbs.dll"];

fn main() {
    let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "windows" && target_env == "msvc" {
        // 0x800 = LOAD_LIBRARY_SEARCH_SYSTEM32
        println!("cargo:rustc-link-arg-bins=/DEPENDENTLOADFLAG:0x800");
        // The flag covers the exe's own imports, not theirs: wtsapi32.dll
        // (System32) imports sspicli.dll, which is not a KnownDLL, so the
        // loader looked for it next to the exe first. Found by
        // tools/dll-plant-test.ps1 (security-review.md §3.2). Delay-loaded,
        // wtsapi32 loads after SetDefaultDllDirectories, and its imports
        // then resolve from System32 too.
        for dll in DELAY_LOAD {
            println!("cargo:rustc-link-arg-bins=/DELAYLOAD:{dll}");
        }
        println!("cargo:rustc-link-arg-bins=delayimp.lib");
    }
    println!("cargo:rerun-if-changed=build.rs");
}
