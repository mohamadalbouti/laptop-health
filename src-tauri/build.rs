// Build script for the app binary, laptop-health.exe (ADR 0014).
//
// 1. Link-time DLL hardening, as for every binary in this workspace
//    (ADR 0009, collector-standard/build.rs): static imports resolve from
//    System32 only, so a planted DLL next to the exe is never loaded
//    before main() can call SetDefaultDllDirectories.
// 2. Tauri's code generation, with the app's command list declared here:
//    tauri-build turns each name into an `allow-<name>` permission, and
//    capabilities/main.json grants exactly these (SPEC-SECURITY §6). A
//    command missing from this list cannot be granted, so cannot be called.

/// Every command the UI may call (ADR 0014 §B). No command takes a path,
/// a process name or free text.
const COMMANDS: &[&str] = &[
    "app_info",
    "collect_standard",
    "unlock_elevated_fields",
    "read_prefs",
    "write_prefs",
    "append_history",
    "delete_all_data",
];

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
    println!("cargo:rerun-if-changed=../src/locales/en.json");
    println!("cargo:rerun-if-changed=../src/locales/ar.json");
    println!("cargo:rerun-if-changed=../src/data/work-profiles.json");
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("tauri-build failed");
}
