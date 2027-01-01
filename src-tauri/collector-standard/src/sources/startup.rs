//! Autostart: Run/RunOnce keys, Startup folders, scheduled tasks.
//!
//! Coverage is exactly what the schema states (v2, ADR 0011 §6): HKLM and
//! HKCU Run and RunOnce, their Wow6432Node copies, the common and per-user
//! Startup folders. Not Winlogon, IFEO, AppInit or services. `location` is
//! a fixed label, never a path: the per-user Startup folder path contains
//! the user name.

#![forbid(unsafe_code)]

use super::{reason, stage_status};
use crate::ffi::wmi::{Row, Wmi};
use crate::ffi::{self, OsError};
use crate::listing::{Listed, ListedProcess, ServiceImage};
use crate::model::*;
use crate::parse::iso_from_cim;
use crate::stage::Deadline;
use crate::targets::{self, Env};
use std::collections::BTreeSet;

/// The system as the target resolver sees it (ADR 0012 §2).
struct RealEnv {
    system32: Option<String>,
}

impl RealEnv {
    fn new() -> Self {
        Self {
            system32: ffi::sys::system_dir(),
        }
    }
}

impl Env for RealEnv {
    fn expand(&self, s: &str) -> String {
        ffi::sys::expand_env(s)
    }
    fn is_local(&self, path: &str) -> bool {
        ffi::sys::is_local_file_path(path)
    }
    fn is_file(&self, path: &str) -> bool {
        ffi::sys::is_existing_file(path)
    }
    fn system32(&self) -> Option<String> {
        self.system32.clone()
    }
}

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
    let env = RealEnv::new();
    let mut out = Vec::new();
    let mut all_ok = true;

    for (root, path, location) in RUN_KEYS {
        match ffi::registry::open(root, path) {
            Ok(key) => {
                for (name, value) in key.values() {
                    let command = value.as_str().map(str::to_owned);
                    let targets = command
                        .as_deref()
                        .map(|c| targets::command_line(&env, c))
                        .unwrap_or_default();
                    out.push(StartupEntry {
                        name,
                        command,
                        location,
                        targets,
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
            let (command, targets) = if name.to_ascii_lowercase().ends_with(".lnk") {
                match ffi::shell::shortcut_target(&full) {
                    Ok((target, args)) => {
                        let t = targets::startup_file(&env, &full, Some((&target, &args)));
                        let command = if args.is_empty() {
                            target
                        } else {
                            format!("{target} {args}")
                        };
                        (Some(command), t)
                    }
                    Err(_) => {
                        all_ok = false;
                        (None, Vec::new())
                    }
                }
            } else {
                let t = targets::startup_file(&env, &full, None);
                (Some(full), t)
            };
            out.push(StartupEntry {
                name,
                command,
                location,
                targets,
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
            let env = RealEnv::new();
            let list = e
                .tasks
                .into_iter()
                .map(|t| ScheduledTask {
                    path: t.path,
                    name: t.name,
                    state: state_name(t.state),
                    targets: t
                        .actions
                        .iter()
                        .enumerate()
                        .flat_map(|(i, (execute, arguments))| {
                            targets::task_action(&env, i as u32, execute, arguments)
                        })
                        .collect(),
                    actions: t
                        .actions
                        .into_iter()
                        .map(|(execute, arguments)| TaskAction { execute, arguments })
                        .collect(),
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

/// Services and processes as the system lists them to a standard user (ADR
/// 0030 §3), for the given pids. Services first (`Listed`'s contract).
/// Never ExecutablePath or CommandLine: no other process's memory is read.
pub fn listed(d: &Deadline, pids: &BTreeSet<u32>) -> (Listed, StageStatus) {
    let _com = ffi::com::init();
    let Ok(wmi) = Wmi::connect(r"ROOT\CIMV2") else {
        return (Listed::default(), StageStatus::Partial);
    };
    let pid = |r: &Row| {
        r.get("ProcessId")
            .i64()
            .and_then(|p| u32::try_from(p).ok())
            .filter(|p| pids.contains(p))
    };
    let services = wmi.query(
        "SELECT ProcessId, PathName FROM Win32_Service WHERE ProcessId <> 0",
        &["ProcessId", "PathName"],
        d,
    );
    let processes = wmi.query(
        "SELECT ProcessId, Name, CreationDate, KernelModeTime, UserModeTime FROM Win32_Process",
        &[
            "ProcessId",
            "Name",
            "CreationDate",
            "KernelModeTime",
            "UserModeTime",
        ],
        d,
    );
    let all = services.is_ok() && processes.is_ok();
    let env = RealEnv::new();
    let out = Listed {
        services: services
            .unwrap_or_default()
            .iter()
            .filter_map(|r| {
                Some(ServiceImage {
                    pid: pid(r)?,
                    path: r.get("PathName").str().and_then(|c| {
                        targets::command_line(&env, &c)
                            .into_iter()
                            .find(|t| t.role == TargetRole::Executable)
                            .and_then(|t| t.path)
                            .filter(|p| env.is_local(p) && env.is_file(p))
                    }),
                })
            })
            .collect(),
        processes: processes
            .unwrap_or_default()
            .iter()
            .filter_map(|r| {
                // 100 ns units. Windows reports 0 for "not available".
                let ticks = r.get("KernelModeTime").f64().zip(r.get("UserModeTime").f64());
                Some(ListedProcess {
                    pid: pid(r)?,
                    name: r.get("Name").str()?,
                    start_time: r.get("CreationDate").str().and_then(|s| iso_from_cim(&s)),
                    cpu_time_total_ms: ticks
                        .map(|(k, u)| (k + u) / 10_000.0)
                        .filter(|ms| *ms > 0.0),
                })
            })
            .collect(),
    };
    (out, stage_status(all))
}
