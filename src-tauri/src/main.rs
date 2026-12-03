//! laptop-health.exe: the desktop app (ADR 0014).
//!
//! Runs at the user's privilege only. It never elevates itself and never
//! asks for elevation at start (ADR 0002 §1). Unlock launches the separate
//! one-shot helper; the WebView never runs elevated (ADR 0002 §2).
//!
//! Before anything else (ADR 0009, ADR 0018):
//! 1. SetDefaultDllDirectories(System32), first statement of main;
//! 2. if the process is elevated, from any folder: a native error box that
//!    says to start it normally, then exit, before any WebView exists.
//!    WebView2 keeps its data in a folder a standard user can write, so an
//!    elevated WebView would read attacker-writable state (ADR 0018 §1).
//!
//! If Tauri cannot start (an error or a panic), a native box says why
//! instead of the process vanishing: the WebView2 Runtime is missing, or a
//! general failure (ADR 0022, Store policy 10.4.1).
//!
//! `unsafe` lives in `ffi.rs` only; every other module forbids it.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod commands;
mod data;
#[cfg(all(windows, debug_assertions))]
mod dev_unlock;
#[cfg(windows)]
mod ffi;
mod native_text;
#[cfg(windows)]
mod nav_guard;
#[cfg(windows)]
mod webview2;

#[cfg(windows)]
#[forbid(unsafe_code)]
fn main() -> std::process::ExitCode {
    // First statement, before anything can load a DLL (ADR 0009). Static
    // imports are covered by /DEPENDENTLOADFLAG (build.rs).
    if !lh_collector::ffi::dll::restrict_dll_search() {
        return std::process::ExitCode::from(3);
    }
    let started_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);

    // Elevated from any folder = refuse (ADR 0018 §1). A token whose
    // elevation cannot be read counts as elevated.
    let elevated = native_text::must_refuse(lh_collector::ffi::token::elevation());
    if elevated {
        ffi::error_box(&native_text::elevated_refusal(native_text::Lang::of(
            ffi::ui_langid(),
        )));
        return std::process::ExitCode::from(4);
    }
    let own = lh_collector::elevation::verify::own_image();
    let unlock_available = own
        .as_deref()
        .and_then(lh_collector::elevation::verify::folder_of)
        .is_some_and(|dir| {
            std::path::Path::new(dir)
                .join(lh_collector::elevation::client::HELPER_FILE)
                .is_file()
        });

    // Always false here. Still passed: the data-folder guard in commands.rs
    // stays as defence in depth should a later change let an elevated
    // process past the check above (ADR 0018 §1).
    let mut state = commands::AppState::new(started_ms, elevated, unlock_available);
    state.packaged = ffi::is_packaged();
    // A panic unwinds (no panic = "abort", Cargo.toml) and is caught here,
    // so a failed start always ends in the box below.
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        tauri::Builder::default()
            .plugin(nav_guard::plugin())
            .manage(state)
            .invoke_handler(tauri::generate_handler![
                commands::app_info,
                commands::collect_standard,
                commands::unlock_elevated_fields,
                commands::read_prefs,
                commands::write_prefs,
                commands::append_history,
                commands::delete_all_data,
            ])
            .run(tauri::generate_context!())
    }));
    match result {
        Ok(Ok(())) => std::process::ExitCode::SUCCESS,
        _ => {
            ffi::error_box(&native_text::start_failure(
                native_text::Lang::of(ffi::ui_langid()),
                webview2::installed(),
            ));
            std::process::ExitCode::from(1)
        }
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("laptop-health runs on Windows only in this version");
    std::process::exit(2);
}
