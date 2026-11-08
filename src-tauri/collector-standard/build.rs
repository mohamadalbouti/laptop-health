// Link-time DLL hardening (SPEC-SECURITY §4, ADR 0009, ADR 0011).
//
// SetDefaultDllDirectories in main() governs LoadLibrary calls made after
// it runs. It cannot govern the exe's static imports: the loader resolves
// those before main, with the standard search order, which starts at the
// exe's own folder. pdh.dll, wintrust.dll, dxgi.dll and others are not
// KnownDLLs, so a planted copy next to the exe would load. The
// DEPENDENTLOADFLAG in the load config makes the loader resolve static
// imports from System32 only (Windows 10 1607+).
fn main() {
    let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "windows" && target_env == "msvc" {
        // 0x800 = LOAD_LIBRARY_SEARCH_SYSTEM32
        println!("cargo:rustc-link-arg-bins=/DEPENDENTLOADFLAG:0x800");
    }
    println!("cargo:rerun-if-changed=build.rs");
}
