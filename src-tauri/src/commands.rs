//! The app's command surface (ADR 0014 §B) and the progress channel
//! (ADR 0015). Nothing here takes a path, a process name or free text from
//! the UI: the two collection commands take nothing, `write_prefs` and
//! `append_history` take fixed structs checked in `data.rs`.

#![forbid(unsafe_code)]

use crate::data::{HistoryRecord, Prefs, Store};
use lh_collector::collect::{
    self, Config, ElevatedFacts, ElevatedSource, Progress, StageState,
};
use lh_collector::model::Snapshot;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

/// The one event of the progress channel (ADR 0015 §1).
pub const PROGRESS_EVENT: &str = "scan-progress";

/// Command failures, as fixed codes. Never an OS message: it can name a
/// path (the user's name is in it).
#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CmdError {
    /// A collection round is already running.
    Busy,
    /// The data folder is not a local folder, or could not be made.
    DataDir,
    /// Reading or writing a data file failed.
    Io,
    /// The UI sent a value outside the allowed set.
    Invalid,
    /// The collection thread ended without a snapshot.
    Failed,
    /// The app runs elevated: it never touches the data folder then
    /// (ADR 0014 §D). That folder is in the user's profile, writable by
    /// every standard process of the same user, who could redirect an
    /// elevated write with a junction or symbolic link.
    Elevated,
}

pub struct AppState {
    busy: AtomicBool,
    /// True from the moment a helper is launched until its client call
    /// returns, even after the round gave up waiting for it (the stage's
    /// deadline). A second Unlock is refused while it is set, so there is
    /// never more than one UAC prompt or elevated helper (ADR 0013 §3).
    /// Read only by the release Unlock path.
    #[cfg_attr(debug_assertions, allow(dead_code))]
    helper_live: Arc<AtomicBool>,
    /// Unix ms when main() started: the start of "opens and shows a
    /// result in under 60 s" (ADR 0014 §B).
    pub started_ms: i64,
    pub elevated: bool,
    /// Runs from the Store package (ADR 0020): the UI says what this
    /// edition does not read, instead of "not installed".
    pub packaged: bool,
    pub unlock_available: bool,
}

impl AppState {
    pub fn new(started_ms: i64, elevated: bool, unlock_available: bool) -> Self {
        Self { busy: AtomicBool::new(false), helper_live: Arc::new(AtomicBool::new(false)), started_ms, elevated, packaged: false, unlock_available }
    }
}

/// Holds the busy flag for one round; released on drop, panic included.
struct Round<'a>(&'a AtomicBool);

impl<'a> Round<'a> {
    fn begin(flag: &'a AtomicBool) -> Result<Self, CmdError> {
        flag.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| Round(flag))
            .map_err(|_| CmdError::Busy)
    }
}

impl Drop for Round<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WireState {
    Started,
    Ok,
    Partial,
    Timeout,
    Failed,
}

impl From<StageState> for WireState {
    fn from(s: StageState) -> Self {
        match s {
            StageState::Started => WireState::Started,
            StageState::Ok => WireState::Ok,
            StageState::Partial => WireState::Partial,
            StageState::Timeout => WireState::Timeout,
            StageState::Failed => WireState::Failed,
        }
    }
}

/// The event's whole payload (ADR 0015 §1): a stage name from
/// `collect::STAGES` and a state. Nothing else.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ProgressEvent {
    pub stage: &'static str,
    pub state: WireState,
}

/// Turns stage notifications into events. Only names from the list pass;
/// a failed emit is ignored (the collection never waits for the UI).
struct Emit(AppHandle);

impl Progress for Emit {
    fn stage(&self, name: &'static str, state: StageState) {
        if let Some(stage) = collect::stage_name(name) {
            let _ = self.0.emit(PROGRESS_EVENT, ProgressEvent { stage, state: state.into() });
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    elevated: bool,
    packaged: bool,
    unlock_available: bool,
    /// A debug build: Unlock returns a synthetic snapshot (`dev_unlock`).
    dev_unlock: bool,
    started_ms: i64,
}

#[tauri::command]
pub fn app_info(state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        elevated: state.elevated,
        packaged: state.packaged,
        unlock_available: state.unlock_available || cfg!(debug_assertions),
        dev_unlock: cfg!(debug_assertions),
        started_ms: state.started_ms,
    }
}

fn run_collection(
    app: AppHandle,
    elevated: Option<Arc<dyn ElevatedSource>>,
) -> Snapshot {
    let emit = Emit(app);
    collect::collect_observed(
        Arc::new(lh_collector::sources::WindowsSources::new()),
        elevated,
        &Config::default(),
        Some(&emit),
    )
}

/// The standard scan: no elevation, no parameter (ADR 0014 §A.9).
#[tauri::command]
pub async fn collect_standard(app: AppHandle, state: State<'_, AppState>) -> Result<Snapshot, CmdError> {
    let _round = Round::begin(&state.busy)?;
    tauri::async_runtime::spawn_blocking(move || run_collection(app, None))
        .await
        .map_err(|_| CmdError::Failed)
}

/// Why Unlock did not add the elevated fields, as a fixed code (ADR 0014
/// §B). The client's error can name a path, so only the code leaves Rust.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(debug_assertions, allow(dead_code))]
pub enum UnlockOutcome {
    Ok,
    /// The user declined the UAC prompt.
    Declined,
    /// The helper's folder can be changed by a standard user (ADR 0013 §6).
    Location,
    /// The helper runs under another account (ADR 0013 §3).
    DifferentUser,
    /// The helper failed the mutual check (ADR 0013 §4).
    Rejected,
    /// The helper could not be launched or broke the exchange.
    HelperFailed,
    /// The helper stage ran out of time.
    Timeout,
    /// No helper next to the app.
    Unavailable,
    /// A debug build: the synthetic snapshot of `dev_unlock`, not this
    /// machine. The variant does not exist in a release build.
    #[cfg(debug_assertions)]
    DevFixture,
}

#[cfg_attr(debug_assertions, allow(dead_code))]
fn outcome_of(e: &lh_collector::elevation::client::UnlockError) -> UnlockOutcome {
    use lh_collector::elevation::client::UnlockError as E;
    match e {
        E::Declined => UnlockOutcome::Declined,
        E::Location(_) => UnlockOutcome::Location,
        E::DifferentUser => UnlockOutcome::DifferentUser,
        E::Rejected(_) => UnlockOutcome::Rejected,
        E::NoOwnImage | E::Launch(_) | E::HelperExited(_) | E::NoPipe | E::Protocol(..) => {
            UnlockOutcome::HelperFailed
        }
    }
}

/// The helper as the collector's elevated source, remembering why it
/// failed.
#[cfg_attr(debug_assertions, allow(dead_code))]
#[derive(Default)]
struct Helper {
    outcome: Mutex<Option<UnlockOutcome>>,
}

/// The collector holds this; the command keeps the other `Arc` to read
/// the outcome afterwards.
#[cfg_attr(debug_assertions, allow(dead_code))]
struct HelperSource {
    helper: Arc<Helper>,
    live: Arc<AtomicBool>,
}

/// Clears `helper_live` when the client call returns, panic included.
#[cfg_attr(debug_assertions, allow(dead_code))]
struct Live(Arc<AtomicBool>);

impl Drop for Live {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl ElevatedSource for HelperSource {
    fn unlock(&self) -> Option<ElevatedFacts> {
        use lh_collector::elevation::client;
        // The command set the flag before the round; this thread owns it
        // now and clears it only when the helper is done.
        let _live = Live(Arc::clone(&self.live));
        let r = client::unlock(client::Mode::Elevated);
        let (outcome, facts) = match r {
            Ok(u) => (
                UnlockOutcome::Ok,
                Some(ElevatedFacts { disks: u.disks, tpm: u.tpm, processes: u.processes }),
            ),
            Err(e) => (outcome_of(&e), None),
        };
        if let Ok(mut o) = self.helper.outcome.lock() {
            *o = Some(outcome);
        }
        facts
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unlocked {
    /// A `Snapshot`, or in a debug build the synthetic one (`dev_unlock`).
    snapshot: serde_json::Value,
    unlock: UnlockOutcome,
    /// `dev_unlock::MARKER` in a debug build's reply, absent otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    dev: Option<&'static str>,
}

#[cfg_attr(debug_assertions, allow(dead_code))]
fn as_value(s: Snapshot) -> Result<serde_json::Value, CmdError> {
    serde_json::to_value(s).map_err(|_| CmdError::Failed)
}

/// Unlock (ADR 0014 §D, item 8): a whole new collection round with the
/// helper, never a merge onto an earlier result. No parameter (ADR 0002).
#[tauri::command]
pub async fn unlock_elevated_fields(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Unlocked, CmdError> {
    let _round = Round::begin(&state.busy)?;
    #[cfg(debug_assertions)]
    {
        let _ = (&app, state.unlock_available);
        let snapshot = crate::dev_unlock::snapshot().ok_or(CmdError::Failed)?;
        Ok(Unlocked { snapshot, unlock: UnlockOutcome::DevFixture, dev: Some(crate::dev_unlock::MARKER) })
    }
    #[cfg(not(debug_assertions))]
    {
        release_unlock(app, state.unlock_available, Arc::clone(&state.helper_live)).await
    }
}

/// The real Unlock: the helper, through UAC. Compiled in both profiles so
/// its parts are unit-tested; reached only from a release build.
#[cfg_attr(debug_assertions, allow(dead_code))]
async fn release_unlock(app: AppHandle, available: bool, live: Arc<AtomicBool>) -> Result<Unlocked, CmdError> {
    if available && live.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return Err(CmdError::Busy);
    }
    tauri::async_runtime::spawn_blocking(move || {
        if !available {
            return as_value(run_collection(app, None))
                .map(|snapshot| Unlocked { snapshot, unlock: UnlockOutcome::Unavailable, dev: None });
        }
        let helper = Arc::new(Helper::default());
        let source: Arc<dyn ElevatedSource> = Arc::new(HelperSource { helper: Arc::clone(&helper), live });
        let snapshot = run_collection(app, Some(source));
        // No outcome: the stage's deadline passed before the helper said.
        let unlock = helper
            .outcome
            .lock()
            .ok()
            .and_then(|o| *o)
            .unwrap_or(UnlockOutcome::Timeout);
        as_value(snapshot).map(|snapshot| Unlocked { snapshot, unlock, dev: None })
    })
    .await
    .map_err(|_| CmdError::Failed)?
}

/// `%LOCALAPPDATA%\SpecFit`, local drives only (ADR 0012 §0: never
/// a share, even if the profile folder was redirected to one).
pub fn data_dir() -> Result<PathBuf, CmdError> {
    use lh_collector::ffi;
    let base = ffi::shell::known_folder(ffi::shell::Folder::LocalAppData).map_err(|_| CmdError::DataDir)?;
    if !ffi::sys::is_local_file_path(&base.to_string_lossy()) {
        return Err(CmdError::DataDir);
    }
    let dir = base.join(lh_collector::DATA_FOLDER);
    std::fs::create_dir_all(&dir).map_err(|_| CmdError::DataDir)?;
    Ok(dir)
}

fn store() -> Result<Store<crate::ffi::Private>, CmdError> {
    Ok(Store { dir: data_dir()?, create: crate::ffi::Private })
}

/// `None`: no prefs saved (first run), or the file is not a valid prefs
/// object; the UI then uses the defaults.
#[tauri::command]
pub fn read_prefs(state: State<'_, AppState>) -> Option<Prefs> {
    if state.elevated {
        return None;
    }
    store().ok()?.read_prefs()
}

/// The data folder is never touched by an elevated app (`CmdError::Elevated`).
/// No path reaches this since ADR 0018 (an elevated app refuses to start);
/// it stays as defence in depth, and its test calls it directly so it
/// cannot break silently.
fn not_elevated(state: &AppState) -> Result<(), CmdError> {
    if state.elevated { Err(CmdError::Elevated) } else { Ok(()) }
}

#[tauri::command]
pub fn write_prefs(state: State<'_, AppState>, prefs: Prefs) -> Result<(), CmdError> {
    not_elevated(&state)?;
    if !prefs.valid() {
        return Err(CmdError::Invalid);
    }
    store()?.write_prefs(&prefs).map_err(|_| CmdError::Io)
}

/// `false`: the history reached its size cap and the record was dropped.
#[tauri::command]
pub fn append_history(state: State<'_, AppState>, record: HistoryRecord) -> Result<bool, CmdError> {
    not_elevated(&state)?;
    if !record.valid() {
        return Err(CmdError::Invalid);
    }
    store()?.append_history(&record).map_err(|_| CmdError::Io)
}

#[tauri::command]
pub fn delete_all_data(state: State<'_, AppState>) -> Result<(), CmdError> {
    not_elevated(&state)?;
    store()?.delete_all().map_err(|_| CmdError::Io)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_round_is_refused_while_one_runs() {
        let flag = AtomicBool::new(false);
        let first = Round::begin(&flag).unwrap();
        assert_eq!(Round::begin(&flag).err(), Some(CmdError::Busy));
        drop(first);
        assert!(Round::begin(&flag).is_ok());
    }

    #[test]
    fn the_event_carries_a_listed_stage_and_a_state_only() {
        let e = ProgressEvent { stage: "wmi.os", state: WireState::Partial };
        assert_eq!(serde_json::to_string(&e).unwrap(), r#"{"stage":"wmi.os","state":"partial"}"#);
    }

    #[test]
    fn unlock_errors_become_codes_without_paths() {
        use lh_collector::elevation::client::UnlockError as E;
        assert_eq!(outcome_of(&E::Declined), UnlockOutcome::Declined);
        assert_eq!(outcome_of(&E::DifferentUser), UnlockOutcome::DifferentUser);
        assert_eq!(outcome_of(&E::Launch(r"C:\Users\someone\x".into())), UnlockOutcome::HelperFailed);
        assert_eq!(serde_json::to_string(&UnlockOutcome::DifferentUser).unwrap(), r#""different_user""#);
        assert_eq!(serde_json::to_string(&CmdError::DataDir).unwrap(), r#""data_dir""#);
    }

    #[cfg(debug_assertions)]
    #[test]
    fn a_debug_unlock_reply_is_marked_as_the_development_fixture() {
        let r = Unlocked {
            snapshot: crate::dev_unlock::snapshot().unwrap(),
            unlock: UnlockOutcome::DevFixture,
            dev: Some(crate::dev_unlock::MARKER),
        };
        let v = serde_json::to_value(&r).unwrap();
        assert_eq!(v["unlock"], "dev_fixture");
        assert_eq!(v["dev"], crate::dev_unlock::MARKER);
        assert_eq!(v["snapshot"]["schemaVersion"], lh_collector::model::SCHEMA_VERSION);
    }

    #[test]
    fn an_elevated_app_never_touches_the_data_folder() {
        assert_eq!(not_elevated(&AppState::new(0, true, true)), Err(CmdError::Elevated));
        assert_eq!(not_elevated(&AppState::new(0, false, true)), Ok(()));
        assert_eq!(serde_json::to_string(&CmdError::Elevated).unwrap(), r#""elevated""#);
    }

    #[test]
    fn the_helper_flag_is_cleared_only_when_its_call_returns() {
        let flag = Arc::new(AtomicBool::new(true));
        let live = Live(Arc::clone(&flag));
        assert!(flag.load(Ordering::Acquire));
        drop(live);
        assert!(!flag.load(Ordering::Acquire));
    }

    #[test]
    fn a_real_unlock_reply_carries_no_marker() {
        let r = Unlocked { snapshot: serde_json::json!({}), unlock: UnlockOutcome::Declined, dev: None };
        assert_eq!(serde_json::to_string(&r).unwrap(), r#"{"snapshot":{},"unlock":"declined"}"#);
    }
}
