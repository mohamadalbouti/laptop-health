//! laptop-health.exe: the desktop app (ADR 0014).
//!
//! Meant to run at the user's privilege. It never elevates itself and
//! never asks for elevation at start (ADR 0002 §1). Unlock launches the
//! separate one-shot helper; the WebView never runs elevated for it.
//! A user CAN start it elevated: from a writable folder it refuses (below);
//! from a protected folder it runs with a banner, and then never touches
//! its data folder in the user's profile (commands.rs, ADR 0014 §D).
//!
//! Before anything else (ADR 0009):
//! 1. SetDefaultDllDirectories(System32), first statement of main;
//! 2. if the user started the app elevated and its exe or folder can be
//!    changed by a standard user: a native error box, then exit, before
//!    any WebView exists. Elevated from a protected folder: the app runs
//!    and the UI shows a banner (ADR 0002-d).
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

    let elevated = lh_collector::ffi::token::is_elevated();
    let own = lh_collector::elevation::verify::own_image();
    if elevated {
        // Unreadable own path or unreadable descriptor = refuse (ADR 0013 §6).
        let safe = own
            .as_deref()
            .is_some_and(|p| lh_collector::ffi::authz::check_location(p).is_ok());
        if !safe {
            let t = native_text::writable_refusal();
            ffi::error_box(&t.title, &t.body);
            return std::process::ExitCode::from(4);
        }
    }
    let unlock_available = own
        .as_deref()
        .and_then(lh_collector::elevation::verify::folder_of)
        .is_some_and(|dir| {
            std::path::Path::new(dir)
                .join(lh_collector::elevation::client::HELPER_FILE)
                .is_file()
        });

    let state = commands::AppState::new(started_ms, elevated, unlock_available);
    let result = tauri::Builder::default()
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
        .run(tauri::generate_context!());
    match result {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(_) => std::process::ExitCode::from(1),
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("laptop-health runs on Windows only in this version");
    std::process::exit(2);
}
