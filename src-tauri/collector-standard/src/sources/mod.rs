//! The real `Sources`: safe code that calls `ffi` and turns each answer
//! into contract fields with an explicit status and reason. No judgments:
//! values are copied or reshaped (units, date format, byte order), never
//! classified.

#![forbid(unsafe_code)]

mod hardware;
mod sample;
mod startup;

use crate::collect::*;
use crate::ffi::{self, OsError};
use crate::listing::Listed;
use crate::model::*;
use crate::stage::Deadline;
use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

pub struct WindowsSources {
    elevated: bool,
    windows_dir: Option<String>,
}

impl WindowsSources {
    pub fn new() -> Self {
        Self {
            elevated: ffi::token::is_elevated(),
            windows_dir: ffi::sys::windows_dir(),
        }
    }
}

impl Default for WindowsSources {
    fn default() -> Self {
        Self::new()
    }
}

pub(crate) fn reason(e: OsError) -> Reason {
    match e {
        OsError::AccessDenied => Reason::AccessDenied,
        OsError::NotFound => Reason::NotPresent,
        OsError::Timeout => Reason::Timeout,
        OsError::Other(_) => Reason::QueryFailed,
    }
}

/// Ok when every sub-source answered, Partial otherwise.
pub(crate) fn stage_status(all_ok: bool) -> StageStatus {
    if all_ok {
        StageStatus::Ok
    } else {
        StageStatus::Partial
    }
}

impl Sources for WindowsSources {
    fn elevated(&self) -> bool {
        self.elevated
    }

    fn session_id(&self) -> Option<u32> {
        ffi::process::session_of(std::process::id())
    }

    fn uptime_hours(&self) -> Field<f64> {
        let h = ffi::sys::uptime_ms() as f64 / 3_600_000.0;
        Field::ok((h * 100.0).round() / 100.0, "GetTickCount64")
    }

    fn os(&self, d: &Deadline) -> (OsPart, StageStatus) {
        hardware::os(d)
    }

    fn bios(&self, d: &Deadline) -> (BiosPart, StageStatus) {
        hardware::bios(d)
    }

    fn cpu(&self, d: &Deadline) -> (CpuPart, StageStatus) {
        hardware::cpu(d)
    }

    fn memory(&self, d: &Deadline) -> (MemoryPart, StageStatus) {
        hardware::memory(d)
    }

    fn video_controllers(&self, d: &Deadline) -> (ListField<VideoController>, StageStatus) {
        hardware::video_controllers(d)
    }

    fn dxgi_adapters(&self, _d: &Deadline) -> (ListField<DxgiAdapter>, StageStatus) {
        hardware::dxgi_adapters()
    }

    fn registry_vram(&self, _d: &Deadline) -> (ListField<RegistryVram>, StageStatus) {
        hardware::registry_vram()
    }

    fn compute_accelerators(&self, d: &Deadline) -> (ListField<ComputeAccelerator>, StageStatus) {
        hardware::compute_accelerators(d)
    }

    fn disks(&self, d: &Deadline) -> (ListField<Disk>, StageStatus) {
        hardware::disks(d)
    }

    fn tpm(&self, _d: &Deadline) -> (Tpm, StageStatus) {
        hardware::tpm()
    }

    fn disk_health(&self, d: &Deadline, drives: Vec<u32>) -> (HealthLogs, StageStatus) {
        hardware::disk_health(d, drives)
    }

    fn listed(&self, d: &Deadline, pids: BTreeSet<u32>) -> (Listed, StageStatus) {
        startup::listed(d, &pids)
    }

    fn volumes(&self, d: &Deadline) -> (ListField<Volume>, StageStatus) {
        hardware::volumes(d)
    }

    fn battery(&self, d: &Deadline) -> (BatteryWmi, StageStatus) {
        hardware::battery(d)
    }

    fn battery_capacity(&self, d: &Deadline) -> (BatteryCapacity, StageStatus) {
        hardware::battery_capacity(d)
    }

    fn services(&self, d: &Deadline) -> (ListField<Service>, StageStatus) {
        hardware::services(d)
    }

    fn scheduled_tasks(&self, d: &Deadline) -> (ListField<ScheduledTask>, StageStatus) {
        startup::scheduled_tasks(d)
    }

    fn startup_entries(&self, d: &Deadline) -> (ListField<StartupEntry>, StageStatus) {
        startup::startup_entries(d)
    }

    fn sample(&self, d: &Deadline, window: Duration) -> (SamplePart, StageStatus) {
        sample::sample(d, window, self.elevated)
    }

    fn file_info(
        &self,
        d: &Deadline,
        paths: Vec<String>,
    ) -> (BTreeMap<String, FileInfo>, StageStatus) {
        sample::file_info(d, paths)
    }

    fn access(&self, d: &Deadline, paths: Vec<String>) -> (BTreeMap<String, Access>, StageStatus) {
        sample::access(d, paths, self.elevated)
    }

    fn signatures(
        &self,
        d: &Deadline,
        paths: Vec<String>,
        targets: TargetPaths,
        access: BTreeMap<String, Access>,
    ) -> (BTreeMap<String, FileSignature>, StageStatus) {
        sample::signatures(d, paths, &targets, &access, self.windows_dir.as_deref())
    }
}
