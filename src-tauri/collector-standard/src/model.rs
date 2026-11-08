//! Serde mirror of `schema/snapshot.json` (schema v2, ADR 0004 / 0011).
//!
//! Rules that keep the v3 failure out of Rust (ADR 0003):
//! - every list is `Vec<T>` with `#[serde(default)]`; `Option<Vec<T>>` is
//!   forbidden, because `None` serializes as `null`;
//! - every scalar is a `Field<T>` with an explicit status;
//! - raw codes stay codes; the engine interprets them.
//!
//! Tests in `tests/schema.rs` validate a fully populated snapshot and an
//! all-default one against the generated JSON Schema.

#![forbid(unsafe_code)]

use serde::Serialize;

pub const SCHEMA_VERSION: u32 = 2;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Ok,
    NeedsAdmin,
    Unavailable,
    ParseFailed,
    Unknown,
}

/// Why a non-ok value is missing (schema v2 `FieldReason`).
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Timeout,
    AccessDenied,
    NotPresent,
    QueryFailed,
    NotSupported,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Field<T> {
    pub value: Option<T>,
    pub status: Status,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<Reason>,
}

impl<T> Field<T> {
    pub fn ok(value: T, source: &str) -> Self {
        Self {
            value: Some(value),
            status: Status::Ok,
            source: source.to_owned(),
            raw: None,
            reason: None,
        }
    }

    /// A value that could not be read, with the status and reason saying why.
    pub fn missing(status: Status, source: &str, reason: Option<Reason>) -> Self {
        debug_assert!(status != Status::Ok);
        Self {
            value: None,
            status,
            source: source.to_owned(),
            raw: None,
            reason,
        }
    }

    pub fn unavailable(source: &str, reason: Reason) -> Self {
        Self::missing(Status::Unavailable, source, Some(reason))
    }

    pub fn needs_admin(source: &str) -> Self {
        Self::missing(Status::NeedsAdmin, source, Some(Reason::AccessDenied))
    }

    /// The source answered but the value could not be interpreted.
    pub fn parse_failed(source: &str, raw: serde_json::Value) -> Self {
        Self {
            value: None,
            status: Status::ParseFailed,
            source: source.to_owned(),
            raw: Some(raw),
            reason: None,
        }
    }

    /// The source answered with a value that is a placeholder, not a fact
    /// (e.g. a BIOS date of 1601-01-01). Kept in `raw`, never as the value.
    pub fn unknown(source: &str, raw: serde_json::Value) -> Self {
        Self {
            value: None,
            status: Status::Unknown,
            source: source.to_owned(),
            raw: Some(raw),
            reason: None,
        }
    }

    /// `Some` -> ok; `None` -> unavailable with the given reason.
    pub fn from_option(value: Option<T>, source: &str, reason_if_none: Reason) -> Self {
        match value {
            Some(v) => Self::ok(v, source),
            None => Self::unavailable(source, reason_if_none),
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ListField<T> {
    #[serde(default)]
    pub value: Vec<T>,
    pub status: Status,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<Reason>,
}

impl<T> ListField<T> {
    pub fn ok(value: Vec<T>, source: &str) -> Self {
        Self {
            value,
            status: Status::Ok,
            source: source.to_owned(),
            reason: None,
        }
    }

    pub fn unavailable(source: &str, reason: Reason) -> Self {
        Self {
            value: Vec::new(),
            status: Status::Unavailable,
            source: source.to_owned(),
            reason: Some(reason),
        }
    }
}

// ---------------------------------------------------------------------------

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StageStatus {
    Ok,
    Partial,
    Timeout,
    Failed,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct StageTiming {
    pub stage: String,
    pub ms: f64,
    pub status: StageStatus,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CollectorInfo {
    pub name: String,
    pub version: String,
    pub platform: &'static str,
    pub elevated: bool,
    pub stage_timings: ListField<StageTiming>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct System {
    pub os_caption: Field<String>,
    pub os_build: Field<String>,
    pub os_architecture: Field<String>,
    pub install_date: Field<String>,
    pub system_manufacturer: Field<String>,
    pub system_model: Field<String>,
    pub motherboard: Field<String>,
    pub bios_vendor: Field<String>,
    pub bios_version: Field<String>,
    pub bios_release_date: Field<String>,
    pub uptime_hours: Field<f64>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Cpu {
    pub name: Field<String>,
    pub manufacturer: Field<String>,
    pub cores: Field<i64>,
    pub threads: Field<i64>,
    #[serde(rename = "maxClockMHz")]
    pub max_clock_mhz: Field<i64>,
    #[serde(rename = "currentClockMHz")]
    pub current_clock_mhz: Field<i64>,
    #[serde(rename = "l2CacheKB")]
    pub l2_cache_kb: Field<i64>,
    #[serde(rename = "l3CacheKB")]
    pub l3_cache_kb: Field<i64>,
    pub load_pct: Field<f64>,
    pub virtualization_firmware_enabled: Field<bool>,
    pub hypervisor_present: Field<bool>,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryModule {
    pub slot: Option<String>,
    pub bank: Option<String>,
    pub capacity_bytes: Option<f64>,
    #[serde(rename = "speedMTs")]
    pub speed_mts: Option<i64>,
    #[serde(rename = "configuredSpeedMTs")]
    pub configured_speed_mts: Option<i64>,
    pub smbios_memory_type: Option<i64>,
    pub form_factor: Option<i64>,
    pub manufacturer: Option<String>,
    pub part_number: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    pub total_visible_bytes: Field<f64>,
    pub available_bytes: Field<f64>,
    pub array_slots: Field<i64>,
    #[serde(rename = "arrayMaxCapacityKB")]
    pub array_max_capacity_kb: Field<f64>,
    pub modules: ListField<MemoryModule>,
    #[serde(rename = "pagefileAllocatedMB")]
    pub pagefile_allocated_mb: Field<f64>,
    #[serde(rename = "pagefileCurrentUsageMB")]
    pub pagefile_current_usage_mb: Field<f64>,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Gpu {
    pub name: String,
    pub vendor_id: Option<i64>,
    pub dedicated_video_memory_bytes: Option<f64>,
    pub shared_system_memory_bytes: Option<f64>,
    pub registry_memory_bytes: Option<f64>,
    pub driver_version: Option<String>,
    pub driver_date: Option<String>,
    pub horizontal_resolution: Option<i64>,
    pub vertical_resolution: Option<i64>,
    pub refresh_rate_hz: Option<i64>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ComputeAccelerator {
    pub name: String,
    pub manufacturer: Option<String>,
}

/// Elevated fields (ADR 0002). The standard collector never reads them.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Tpm {
    pub present: Field<bool>,
    pub enabled: Field<bool>,
    pub spec_version: Field<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Disk {
    pub friendly_name: Option<String>,
    pub media_type: Option<i64>,
    pub bus_type: Option<i64>,
    pub size_bytes: Option<f64>,
    pub health_status: Option<i64>,
    pub wear_pct: Field<f64>,
    pub temperature_c: Field<f64>,
    pub power_on_hours: Field<f64>,
    pub read_errors_total: Field<f64>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Volume {
    pub device_id: String,
    pub label: Option<String>,
    pub file_system: Option<String>,
    pub size_bytes: Option<f64>,
    pub free_bytes: Option<f64>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Battery {
    pub present: Field<bool>,
    pub name: Field<String>,
    pub charge_pct: Field<f64>,
    pub status_code: Field<i64>,
    #[serde(rename = "designCapacityMWh")]
    pub design_capacity_mwh: Field<f64>,
    #[serde(rename = "fullChargeCapacityMWh")]
    pub full_charge_capacity_mwh: Field<f64>,
    pub cycle_count: Field<i64>,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PathStatus {
    Ok,
    NeedsAdmin,
    Unavailable,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SignatureCheck {
    Checked,
    SkippedSystemDir,
    SkippedBudget,
    SkippedRemote,
    NoPath,
    Error,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Signature {
    pub check: SignatureCheck,
    pub trust_result: Option<i64>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Process {
    pub pid: u32,
    pub parent_pid: Option<i64>,
    pub name: String,
    pub path: Option<String>,
    pub path_status: PathStatus,
    pub company: Option<String>,
    pub description: Option<String>,
    pub working_set_bytes: Option<f64>,
    pub cpu_time_delta_ms: Option<f64>,
    pub io_bytes_delta: Option<f64>,
    pub cpu_time_total_ms: Option<f64>,
    pub start_time: Option<String>,
    pub has_visible_window: bool,
    pub signature: Signature,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GpuEngineUsage {
    pub pid: u32,
    pub utilization_pct: f64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TcpConnection {
    pub pid: u32,
    pub remote_address: String,
    pub remote_port: u16,
    pub local_port: u16,
    pub state: u8,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub duration_ms: Field<f64>,
    pub processes: ListField<Process>,
    pub gpu_engine_usage: ListField<GpuEngineUsage>,
    pub tcp_connections: ListField<TcpConnection>,
}

/// schema v2 `StartupLocation`: a fixed label, never a path.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StartupLocation {
    HklmRun,
    HklmRunonce,
    HklmWow64Run,
    HklmWow64Runonce,
    HkcuRun,
    HkcuRunonce,
    HkcuWow64Run,
    HkcuWow64Runonce,
    StartupFolderCommon,
    StartupFolderUser,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct StartupEntry {
    pub name: String,
    pub command: Option<String>,
    pub location: StartupLocation,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledTask {
    pub path: String,
    pub name: String,
    pub state: Option<String>,
    #[serde(default)]
    pub actions: Vec<String>,
    pub last_run_time: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Service {
    pub name: String,
    pub display_name: Option<String>,
    pub start_mode: Option<String>,
    pub state: Option<String>,
    pub path_name: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Autostart {
    pub startup_entries: ListField<StartupEntry>,
    pub scheduled_tasks: ListField<ScheduledTask>,
    pub services: ListField<Service>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Perf {
    pub disk_busy_pct: Field<f64>,
    pub disk_queue_length: Field<f64>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub schema_version: u32,
    pub collected_at: Option<String>,
    pub collector: CollectorInfo,
    pub system: System,
    pub cpu: Cpu,
    pub memory: Memory,
    pub gpus: ListField<Gpu>,
    pub compute_accelerators: ListField<ComputeAccelerator>,
    pub tpm: Tpm,
    pub disks: ListField<Disk>,
    pub volumes: ListField<Volume>,
    pub battery: Battery,
    pub sample: Sample,
    pub autostart: Autostart,
    pub perf: Perf,
}

impl Tpm {
    /// The standard collector's only answer (ADR 0011 §1).
    pub fn needs_admin() -> Self {
        let src = "elevated_helper:tpm";
        Self {
            present: Field::needs_admin(src),
            enabled: Field::needs_admin(src),
            spec_version: Field::needs_admin(src),
        }
    }
}

/// The four disk-health fields only the elevated helper can read.
pub fn elevated_disk_fields() -> (Field<f64>, Field<f64>, Field<f64>, Field<f64>) {
    let src = "elevated_helper:storage_reliability";
    (
        Field::needs_admin(src),
        Field::needs_admin(src),
        Field::needs_admin(src),
        Field::needs_admin(src),
    )
}
