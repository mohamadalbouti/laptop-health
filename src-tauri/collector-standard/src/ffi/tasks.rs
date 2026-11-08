//! APIs: CoCreateInstance(TaskScheduler), ITaskService::Connect/GetFolder,
//! ITaskFolder::GetFolders/GetTasks(TASK_ENUM_HIDDEN), IRegisteredTask
//! (Path, Name, State, LastRunTime, Definition), IActionCollection,
//! IExecAction (Path, Arguments), VariantTimeToSystemTime,
//! TzSpecificLocalTimeToSystemTime, SystemTimeToFileTime.
//!
//! Read-only enumeration of every task, \Microsoft\ included (schema
//! contract). Nothing is run, changed or registered.

use super::OsError;
use crate::parse::{iso_from_filetime, task_folder, task_never_ran};
use windows::Win32::Foundation::{FILETIME, SYSTEMTIME};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
use windows::Win32::System::TaskScheduler::{
    IExecAction, IRegisteredTask, ITaskFolder, ITaskService, TASK_ACTION_EXEC, TASK_ACTION_TYPE,
    TASK_ENUM_HIDDEN, TaskScheduler,
};
use windows::Win32::System::Time::{SystemTimeToFileTime, TzSpecificLocalTimeToSystemTime};
use windows::Win32::System::Variant::{VARIANT, VT_I4, VariantTimeToSystemTime};
use windows::core::{BSTR, Interface};

#[derive(Clone, Debug)]
pub struct RawTask {
    pub path: String,
    pub name: String,
    pub state: i32,
    pub actions: Vec<String>,
    pub last_run_time: Option<String>,
}

#[derive(Debug, Default)]
pub struct Enumeration {
    pub tasks: Vec<RawTask>,
    /// Folders or tasks that could not be read (usually access denied at
    /// user privilege). The list is then incomplete.
    pub unreadable: usize,
}

fn index(i: i32) -> VARIANT {
    let mut v = VARIANT::default();
    // SAFETY: writing the discriminant and the matching member of a zeroed
    // VARIANT; an I4 owns no resources.
    unsafe {
        let inner = &mut *v.Anonymous.Anonymous;
        inner.vt = VT_I4;
        inner.Anonymous.lVal = i;
    }
    v
}

/// OLE DATE in local time -> ISO 8601 UTC. `None` for 0 / never run.
fn local_date_to_iso(date: f64) -> Option<String> {
    if !(date.is_finite() && date > 1.0) || task_never_ran(date) {
        return None;
    }
    let mut local = SYSTEMTIME::default();
    let mut utc = SYSTEMTIME::default();
    let mut ft = FILETIME::default();
    // SAFETY: valid out pointers for each conversion.
    unsafe {
        if VariantTimeToSystemTime(date, &mut local) == 0 {
            return None;
        }
        TzSpecificLocalTimeToSystemTime(None, &local, &mut utc).ok()?;
        SystemTimeToFileTime(&utc, &mut ft).ok()?;
    }
    iso_from_filetime((u64::from(ft.dwHighDateTime) << 32) | u64::from(ft.dwLowDateTime))
}

fn exec_actions(task: &IRegisteredTask) -> Result<Vec<String>, OsError> {
    let mut out = Vec::new();
    // SAFETY: COM calls on owned interfaces; out pointers are valid locals.
    unsafe {
        let actions = task.Definition()?.Actions()?;
        let mut count = 0i32;
        actions.Count(&mut count)?;
        for i in 1..=count.min(64) {
            let a = actions.get_Item(i)?;
            let mut ty = TASK_ACTION_TYPE::default();
            a.Type(&mut ty)?;
            if ty != TASK_ACTION_EXEC {
                continue;
            }
            let exec: IExecAction = a.cast()?;
            let (mut p, mut args) = (BSTR::new(), BSTR::new());
            exec.Path(&mut p)?;
            exec.Arguments(&mut args)?;
            let (p, args) = (p.to_string(), args.to_string());
            out.push(if args.is_empty() {
                p
            } else {
                format!("{p} {args}")
            });
        }
    }
    Ok(out)
}

fn walk(
    folder: &ITaskFolder,
    out: &mut Enumeration,
    depth: u32,
    deadline: &crate::stage::Deadline,
) {
    if depth > 32 || deadline.expired() {
        return;
    }
    // SAFETY: COM calls on owned interfaces; VARIANT indexes are I4.
    unsafe {
        match folder.GetTasks(TASK_ENUM_HIDDEN.0) {
            Ok(tasks) => {
                let n = tasks.Count().unwrap_or(0);
                for i in 1..=n {
                    let Ok(t) = tasks.get_Item(&index(i)) else {
                        out.unreadable += 1;
                        continue;
                    };
                    let path = task_folder(&t.Path().map(|b| b.to_string()).unwrap_or_default());
                    let name = t.Name().map(|b| b.to_string()).unwrap_or_default();
                    let state = t.State().map(|s| s.0).unwrap_or(0);
                    let last = t.LastRunTime().ok().and_then(local_date_to_iso);
                    let actions = match exec_actions(&t) {
                        Ok(a) => a,
                        Err(_) => {
                            out.unreadable += 1;
                            Vec::new()
                        }
                    };
                    out.tasks.push(RawTask {
                        path,
                        name,
                        state,
                        actions,
                        last_run_time: last,
                    });
                }
            }
            Err(_) => out.unreadable += 1,
        }
        match folder.GetFolders(0) {
            Ok(subs) => {
                let n = subs.Count().unwrap_or(0);
                for i in 1..=n {
                    match subs.get_Item(&index(i)) {
                        Ok(f) => walk(&f, out, depth + 1, deadline),
                        Err(_) => out.unreadable += 1,
                    }
                }
            }
            Err(_) => out.unreadable += 1,
        }
    }
}

/// Every registered task. COM must be initialized on this thread.
pub fn enumerate(deadline: &crate::stage::Deadline) -> Result<Enumeration, OsError> {
    // SAFETY: owned COM pointers; empty VARIANTs mean "local machine,
    // current user".
    let root = unsafe {
        let svc: ITaskService = CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
        let empty = VARIANT::default();
        svc.Connect(&empty, &empty, &empty, &empty)?;
        svc.GetFolder(&BSTR::from("\\"))?
    };
    let mut out = Enumeration::default();
    walk(&root, &mut out, 0, deadline);
    if deadline.expired() {
        return Err(OsError::Timeout);
    }
    Ok(out)
}
