//! Autostart: Run/RunOnce keys, Startup folders, scheduled tasks.
//!
//! Coverage is exactly what the schema states (v2, ADR 0011 §6): HKLM and
//! HKCU Run and RunOnce, their Wow6432Node copies, the common and per-user
//! Startup folders. Not Winlogon, IFEO, AppInit or services. `location` is
//! a fixed label, never a path: the per-user Startup folder path contains
//! the user name.

#![forbid(unsafe_code)]

use super::{reason, stage_status};
use crate::ffi::{self, OsError};
use crate::model::*;
use crate::stage::Deadline;

const RUN_KEYS: [(ffi::registry::Root, &str, StartupLocation); 8] = {
    use StartupLocation::*;
    use ffi::registry::Root::{CurrentUser as U, LocalMachine as M};
    [
        (M, r"Software\Microsoft\Windows\CurrentVersion\Run", HklmRun),
        (
            M,
            r"Software\Microsoft\Windows\CurrentVersion\RunOnce",
            HklmRunonce,
        ),
        (
            M,
            r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run",
            HklmWow64Run,
        ),
        (
            M,
            r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\RunOnce",
            HklmWow64Runonce,
        ),
        (U, r"Software\Microsoft\Windows\CurrentVersion\Run", HkcuRun),
        (
            U,
            r"Software\Microsoft\Windows\CurrentVersion\RunOnce",
            HkcuRunonce,
        ),
        (
            U,
            r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run",
            HkcuWow64Run,
        ),
        (
            U,
            r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\RunOnce",
            HkcuWow64Runonce,
        ),
    ]
};

pub fn startup_entries(d: &Deadline) -> (ListField<StartupEntry>, StageStatus) {
    let _com = ffi::com::init(); // IShellLinkW
    let mut out = Vec::new();
    let mut all_ok = true;

    for (root, path, location) in RUN_KEYS {
        match ffi::registry::open(root, path) {
            Ok(key) => {
                for (name, value) in key.values() {
                    out.push(StartupEntry {
                        name,
                        command: value.as_str().map(str::to_owned),
                        location,
                        targets: Vec::new(),
                    });
                }
            }
            Err(OsError::NotFound) => {} // the key simply does not exist
            Err(_) => all_ok = false,
        }
    }

    for (folder, location) in [
        (
            ffi::shell::Folder::CommonStartup,
            StartupLocation::StartupFolderCommon,
        ),
        (
            ffi::shell::Folder::UserStartup,
            StartupLocation::StartupFolderUser,
        ),
    ] {
        let Ok(dir) = ffi::shell::known_folder(folder) else {
            all_ok = false;
            continue;
        };
        // Folder Redirection can put a Startup folder on a share; listing
        // it or loading its shortcuts would be a network connection
        // (ADR 0012 §0). The location is left out and the stage is partial.
        if !ffi::sys::is_local_file_path(&dir.to_string_lossy()) {
            all_ok = false;
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        }; // missing folder
        for e in entries.flatten() {
            if d.expired() {
                all_ok = false;
                break;
            }
            let name = e.file_name().to_string_lossy().into_owned();
            if name.eq_ignore_ascii_case("desktop.ini") || e.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let full = e.path().to_string_lossy().into_owned();
            // The command is what runs: a shortcut's target and arguments,
            // or the file itself. It may contain the user name; redaction
            // on export handles that (ADR 0011 §6).
            let command = if name.to_ascii_lowercase().ends_with(".lnk") {
                match ffi::shell::shortcut_target(&full) {
                    Ok((target, args)) => Some(if args.is_empty() {
                        target
                    } else {
                        format!("{target} {args}")
                    }),
                    Err(_) => {
                        all_ok = false;
                        None
                    }
                }
            } else {
                Some(full)
            };
            out.push(StartupEntry {
                name,
                command,
                location,
                targets: Vec::new(),
            });
        }
    }
    (
        ListField::ok(out, "registry:Run+RunOnce+startup_folders"),
        stage_status(all_ok),
    )
}

fn state_name(s: i32) -> Option<String> {
    // TASK_STATE values from taskschd.h; a name, not a judgment.
    Some(
        match s {
            0 => "Unknown",
            1 => "Disabled",
            2 => "Queued",
            3 => "Ready",
            4 => "Running",
            _ => return None,
        }
        .to_owned(),
    )
}

pub fn scheduled_tasks(d: &Deadline) -> (ListField<ScheduledTask>, StageStatus) {
    let _com = ffi::com::init();
    let src = "taskschd:ITaskService";
    match ffi::tasks::enumerate(d) {
        Ok(e) => {
            let list = e
                .tasks
                .into_iter()
                .map(|t| ScheduledTask {
                    path: t.path,
                    name: t.name,
                    state: state_name(t.state),
                    actions: t
                        .actions
                        .into_iter()
                        .map(|(execute, arguments)| TaskAction { execute, arguments })
                        .collect(),
                    targets: Vec::new(),
                    last_run_time: t.last_run_time,
                })
                .collect();
            // Folders unreadable at user privilege make the list
            // incomplete; the stage says so (partial).
            (ListField::ok(list, src), stage_status(e.unreadable == 0))
        }
        Err(e) => (ListField::unavailable(src, reason(e)), StageStatus::Partial),
    }
}
