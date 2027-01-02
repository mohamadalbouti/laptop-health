//! The orchestrator: runs every source as a stage with its own deadline,
//! then assembles the snapshot. Platform-independent and safe: the OS is
//! behind the `Sources` trait, so tests can inject a slow or broken source
//! and prove the snapshot still completes (ADR 0011 §3).
//!
//! Order:
//! A. hardware, autostart and battery stages, all in parallel;
//! B. the process sample (after A, so the collector's own WMI work does not
//!    land inside the sample window);
//!    beside it the health logs of the NVMe disks A listed (ADR 0030 §2);
//!    then the system's own lists for the processes that could not be
//!    opened (ADR 0030 §3);
//!    then, with `--unlock` only, the elevated helper (ADR 0013 §8): its
//!    answers fill the processes the collector was denied, the disk
//!    counters and the TPM, so the new paths go through C like any other;
//! C. kernel access facts and file version info for the paths seen in B,
//!    then signatures (the system-folder skip depends on the access facts).
//!    The persistence targets resolved in A (ADR 0012 §2) get their access
//!    facts and signatures in the same two stages.
//!
//! The collector never judges. Merging the GPU lists below joins three
//! sources describing the same adapters by their exact name; it classifies
//! nothing.

#![forbid(unsafe_code)]

use crate::elevation::merge;
use crate::elevation::protocol::{DiskReliability, ProcessFacts, TpmStatus};
use crate::listing::{self, Listed};
use crate::model::*;
use crate::parse::{DriveLog, NvmeHealth};
use crate::stage::{self, Deadline, StageResult};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

// ---------------------------------------------------------------------------
// Parts: what each stage returns. Every field already carries its status.

#[derive(Clone, Debug)]
pub struct OsPart {
    pub os_caption: Field<String>,
    pub os_build: Field<String>,
    pub os_architecture: Field<String>,
    pub install_date: Field<String>,
    pub system_manufacturer: Field<String>,
    pub system_model: Field<String>,
    pub total_visible_bytes: Field<f64>,
    pub available_bytes: Field<f64>,
    pub threads: Field<i64>,
    pub hypervisor_present: Field<bool>,
}

impl OsPart {
    pub fn lost(r: Reason) -> Self {
        let (os, cs) = ("wmi:Win32_OperatingSystem", "wmi:Win32_ComputerSystem");
        Self {
            os_caption: Field::unavailable(os, r),
            os_build: Field::unavailable(os, r),
            os_architecture: Field::unavailable(os, r),
            install_date: Field::unavailable(os, r),
            system_manufacturer: Field::unavailable(cs, r),
            system_model: Field::unavailable(cs, r),
            total_visible_bytes: Field::unavailable(os, r),
            available_bytes: Field::unavailable(os, r),
            threads: Field::unavailable(cs, r),
            hypervisor_present: Field::unavailable(cs, r),
        }
    }
}

#[derive(Clone, Debug)]
pub struct BiosPart {
    pub motherboard: Field<String>,
    pub bios_vendor: Field<String>,
    pub bios_version: Field<String>,
    pub bios_release_date: Field<String>,
}

impl BiosPart {
    pub fn lost(r: Reason) -> Self {
        let b = "wmi:Win32_BIOS";
        Self {
            motherboard: Field::unavailable("wmi:Win32_BaseBoard", r),
            bios_vendor: Field::unavailable(b, r),
            bios_version: Field::unavailable(b, r),
            bios_release_date: Field::unavailable(b, r),
        }
    }
}

#[derive(Clone, Debug)]
pub struct CpuPart {
    pub name: Field<String>,
    pub manufacturer: Field<String>,
    pub cores: Field<i64>,
    pub max_clock_mhz: Field<i64>,
    pub current_clock_mhz: Field<i64>,
    pub l2_cache_kb: Field<i64>,
    pub l3_cache_kb: Field<i64>,
    pub virtualization_firmware_enabled: Field<bool>,
}

impl CpuPart {
    pub fn lost(r: Reason) -> Self {
        let p = "wmi:Win32_Processor";
        Self {
            name: Field::unavailable(p, r),
            manufacturer: Field::unavailable(p, r),
            cores: Field::unavailable(p, r),
            max_clock_mhz: Field::unavailable(p, r),
            current_clock_mhz: Field::unavailable(p, r),
            l2_cache_kb: Field::unavailable(p, r),
            l3_cache_kb: Field::unavailable(p, r),
            virtualization_firmware_enabled: Field::unavailable(p, r),
        }
    }
}

#[derive(Clone, Debug)]
pub struct MemoryPart {
    pub array_slots: Field<i64>,
    pub array_max_capacity_kb: Field<f64>,
    pub modules: ListField<MemoryModule>,
    pub pagefile_allocated_mb: Field<f64>,
    pub pagefile_current_usage_mb: Field<f64>,
}

impl MemoryPart {
    pub fn lost(r: Reason) -> Self {
        let (a, pf) = ("wmi:Win32_PhysicalMemoryArray", "wmi:Win32_PageFileUsage");
        Self {
            array_slots: Field::unavailable(a, r),
            array_max_capacity_kb: Field::unavailable(a, r),
            modules: ListField::unavailable("wmi:Win32_PhysicalMemory", r),
            pagefile_allocated_mb: Field::unavailable(pf, r),
            pagefile_current_usage_mb: Field::unavailable(pf, r),
        }
    }
}

/// Win32_VideoController: driver and display mode per adapter name.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct VideoController {
    pub name: String,
    pub driver_version: Option<String>,
    pub driver_date: Option<String>,
    pub horizontal_resolution: Option<i64>,
    pub vertical_resolution: Option<i64>,
    pub refresh_rate_hz: Option<i64>,
}

/// DXGI_ADAPTER_DESC1 for one adapter.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DxgiAdapter {
    pub name: String,
    pub vendor_id: Option<i64>,
    pub dedicated_video_memory_bytes: Option<f64>,
    pub shared_system_memory_bytes: Option<f64>,
}

/// HardwareInformation.qwMemorySize under the display adapter class key.
#[derive(Clone, Debug, PartialEq)]
pub struct RegistryVram {
    pub driver_desc: String,
    pub bytes: f64,
}

#[derive(Clone, Debug)]
pub struct BatteryWmi {
    pub present: Field<bool>,
    pub name: Field<String>,
    pub charge_pct: Field<f64>,
    pub status_code: Field<i64>,
}

impl BatteryWmi {
    pub fn lost(r: Reason) -> Self {
        let b = "wmi:Win32_Battery";
        Self {
            present: Field::unavailable(b, r),
            name: Field::unavailable(b, r),
            charge_pct: Field::unavailable(b, r),
            status_code: Field::unavailable(b, r),
        }
    }
}

#[derive(Clone, Debug)]
pub struct BatteryCapacity {
    pub design_capacity_mwh: Field<f64>,
    pub full_charge_capacity_mwh: Field<f64>,
    pub cycle_count: Field<i64>,
}

impl BatteryCapacity {
    pub fn lost(r: Reason) -> Self {
        let p = "powercfg:batteryreport";
        Self {
            design_capacity_mwh: Field::unavailable(p, r),
            full_charge_capacity_mwh: Field::unavailable(p, r),
            cycle_count: Field::unavailable(p, r),
        }
    }
}

#[derive(Clone, Debug)]
pub struct SamplePart {
    pub collected_at: Option<String>,
    pub duration_ms: Field<f64>,
    pub processes: ListField<Process>,
    pub gpu_engine_usage: ListField<GpuEngineUsage>,
    pub tcp_connections: ListField<TcpConnection>,
    pub load_pct: Field<f64>,
    pub disk_busy_pct: Field<f64>,
    pub disk_queue_length: Field<f64>,
}

impl SamplePart {
    pub fn lost(r: Reason) -> Self {
        Self {
            collected_at: None,
            duration_ms: Field::unavailable("sample", r),
            processes: ListField::unavailable("toolhelp+GetProcessTimes", r),
            gpu_engine_usage: ListField::unavailable("pdh:GPU Engine", r),
            tcp_connections: ListField::unavailable("GetExtendedTcpTable", r),
            load_pct: Field::unavailable("pdh:Processor Information", r),
            disk_busy_pct: Field::unavailable("pdh:PhysicalDisk", r),
            disk_queue_length: Field::unavailable("pdh:PhysicalDisk", r),
        }
    }
}

/// Persistence target paths for the signature stage, by role: an argument
/// file is always checked, an executable follows the process-image rules.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct TargetPaths {
    pub executables: Vec<String>,
    pub argument_files: Vec<String>,
}

/// What each drive number answered; `Err`: why it was not read.
pub type HealthLogs = BTreeMap<u32, Result<DriveLog, Reason>>;

const HEALTH_SOURCE: &str = MEDIA_ERRORS_SOURCE;
const BUS_TYPE_NVME: i64 = 17;

/// The PhysicalDrive number of an NVMe disk, from MSFT_PhysicalDisk.DeviceId;
/// `None` for any other disk or id. Microsoft documents DeviceId only as
/// "an address or other identifier", so `attach_health` verifies it.
fn nvme_drive(d: &Disk) -> Option<u32> {
    let id = d.device_id.as_deref()?;
    (d.bus_type == Some(BUS_TYPE_NVME) && id.bytes().all(|b| b.is_ascii_digit()))
        .then(|| id.parse().ok())
        .flatten()
}

/// Put each log on its disk. `lost`: the stage never answered. A refused
/// question leaves `needs_admin`; two disks with one id get nothing.
///
/// One disk's wear must never appear on another: a log is used only when
/// the drive that gave it has exactly this disk's size, and no other NVMe
/// disk has that size. Otherwise the fields say the reading failed.
fn attach_health(disks: &mut [Disk], logs: &HealthLogs, lost: Option<Reason>) {
    let ids: Vec<Option<u32>> = disks.iter().map(nvme_drive).collect();
    let nvme_sizes: Vec<Option<f64>> = disks
        .iter()
        .filter(|d| d.bus_type == Some(BUS_TYPE_NVME))
        .map(|d| d.size_bytes)
        .collect();
    for (i, d) in disks.iter_mut().enumerate() {
        let Some(id) = ids[i].filter(|id| ids.iter().filter(|x| **x == Some(*id)).count() == 1)
        else {
            continue;
        };
        let proven = |log: &DriveLog| {
            d.size_bytes == Some(log.size_bytes)
                && nvme_sizes.iter().filter(|s| **s == d.size_bytes).count() == 1
        };
        let answer = match (logs.get(&id), lost) {
            (Some(Ok(log)), _) if proven(log) => Ok(log.health),
            (Some(Ok(_)), _) => Err(Reason::QueryFailed),
            (Some(Err(r)), _) => Err(*r),
            (None, Some(r)) => Err(r),
            (None, None) => Err(Reason::QueryFailed),
        };
        let field = |pick: fn(&NvmeHealth) -> Option<f64>| match &answer {
            Ok(h) => Field::from_option(
                h.as_ref().and_then(pick),
                HEALTH_SOURCE,
                Reason::NotSupported,
            ),
            Err(Reason::AccessDenied) => Field::needs_admin(HEALTH_SOURCE),
            Err(r) => Field::unavailable(HEALTH_SOURCE, *r),
        };
        d.wear_pct = field(|h| h.wear_pct);
        d.temperature_c = field(|h| h.temperature_c);
        d.power_on_hours = field(|h| h.power_on_hours);
        d.media_errors_total = field(|h| h.media_errors);
    }
}

/// Company and description from a file's version resource.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct FileInfo {
    pub company: Option<String>,
    pub description: Option<String>,
}

// ---------------------------------------------------------------------------

/// Everything that touches the OS. Each method is one stage: it gets a
/// deadline to honour where its APIs allow, and returns `Partial` when some
/// of its sources failed. The watchdog in `stage` covers the rest.
pub trait Sources: Send + Sync + 'static {
    fn elevated(&self) -> bool;
    /// The collector's own session (ProcessIdToSessionId).
    fn session_id(&self) -> Option<u32>;
    fn uptime_hours(&self) -> Field<f64>;
    fn os(&self, d: &Deadline) -> (OsPart, StageStatus);
    fn bios(&self, d: &Deadline) -> (BiosPart, StageStatus);
    fn cpu(&self, d: &Deadline) -> (CpuPart, StageStatus);
    fn memory(&self, d: &Deadline) -> (MemoryPart, StageStatus);
    fn video_controllers(&self, d: &Deadline) -> (ListField<VideoController>, StageStatus);
    fn dxgi_adapters(&self, d: &Deadline) -> (ListField<DxgiAdapter>, StageStatus);
    fn registry_vram(&self, d: &Deadline) -> (ListField<RegistryVram>, StageStatus);
    fn compute_accelerators(&self, d: &Deadline) -> (ListField<ComputeAccelerator>, StageStatus);
    fn disks(&self, d: &Deadline) -> (ListField<Disk>, StageStatus);
    fn tpm(&self, d: &Deadline) -> (Tpm, StageStatus);
    /// NVMe health logs by PhysicalDrive number (ADR 0030 §2).
    fn disk_health(&self, d: &Deadline, drives: Vec<u32>) -> (HealthLogs, StageStatus);
    /// What the system lists about these processes (ADR 0030 §3).
    fn listed(&self, d: &Deadline, pids: BTreeSet<u32>) -> (Listed, StageStatus);
    fn volumes(&self, d: &Deadline) -> (ListField<Volume>, StageStatus);
    fn battery(&self, d: &Deadline) -> (BatteryWmi, StageStatus);
    fn battery_capacity(&self, d: &Deadline) -> (BatteryCapacity, StageStatus);
    fn services(&self, d: &Deadline) -> (ListField<Service>, StageStatus);
    fn scheduled_tasks(&self, d: &Deadline) -> (ListField<ScheduledTask>, StageStatus);
    fn startup_entries(&self, d: &Deadline) -> (ListField<StartupEntry>, StageStatus);
    fn sample(&self, d: &Deadline, window: Duration) -> (SamplePart, StageStatus);
    fn file_info(
        &self,
        d: &Deadline,
        paths: Vec<String>,
    ) -> (BTreeMap<String, FileInfo>, StageStatus);
    /// Kernel access facts per path (ADR 0012 §1).
    fn access(&self, d: &Deadline, paths: Vec<String>) -> (BTreeMap<String, Access>, StageStatus);
    fn signatures(
        &self,
        d: &Deadline,
        paths: Vec<String>,
        targets: TargetPaths,
        access: BTreeMap<String, Access>,
    ) -> (BTreeMap<String, FileSignature>, StageStatus);
}

/// What the elevated helper answered (ADR 0013 §1).
#[derive(Clone, Debug, PartialEq)]
pub struct ElevatedFacts {
    pub disks: DiskReliability,
    pub tpm: TpmStatus,
    pub processes: ProcessFacts,
}

/// The elevated helper, behind a trait so the merge is tested without one.
/// The standard collector still reads no elevated field itself (ADR 0011):
/// it asks the helper.
pub trait ElevatedSource: Send + Sync + 'static {
    /// Launch the helper, verify it and ask it everything. `None`: it could
    /// not be asked (declined, refused, failed). The source reports why
    /// itself; the reason can name a path, so it stays out of the snapshot,
    /// where the fields simply remain `needs_admin`.
    fn unlock(&self) -> Option<ElevatedFacts>;
}

/// Budgets per stage. Defaults keep the worst case (every stage hanging)
/// under the 60-second target: A ≈ 15 s, B ≈ window + 10 s + the
/// 4 s process lists, C ≈ 20 s.
#[derive(Clone, Debug)]
pub struct Config {
    pub sample_window: Duration,
    pub wmi: Duration,
    pub slow: Duration,
    pub sample_extra: Duration,
    pub files: Duration,
    /// The process and service lists (ADR 0030 §3).
    pub listed: Duration,
    /// The helper stage: the UAC prompt waits for the user, then the
    /// helper lives at most 30 s.
    pub elevated: Duration,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            sample_window: Duration::from_secs(10),
            wmi: Duration::from_secs(8),
            slow: Duration::from_secs(15),
            sample_extra: Duration::from_secs(10),
            files: Duration::from_secs(20),
            listed: Duration::from_secs(4),
            elevated: Duration::from_secs(120),
        }
    }
}

pub const TPM_SOURCE: &str = "tbs:Tbsi_GetDeviceInfo";

pub const COLLECTOR_NAME: &str = "lh-collector-standard";

/// Every stage name the collector runs, in the order it starts them. The
/// progress channel (ADR 0015) and the UI accept exactly these.
pub const STAGES: [&str; 23] = [
    "wmi.os",
    "wmi.bios",
    "wmi.cpu",
    "wmi.memory",
    "wmi.video",
    "dxgi",
    "registry.vram",
    "wmi.npu",
    "wmi.storage",
    "tpm",
    "wmi.volumes",
    "wmi.battery",
    "powercfg.battery",
    "wmi.services",
    "tasks",
    "startup",
    "disk.health",
    "sample",
    "wmi.processes",
    "elevated",
    "file_info",
    "access",
    "signatures",
];

/// Where a stage is (ADR 0015 §3): `StageStatus` plus `Started`. It
/// describes the collector's run, never the machine.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StageState {
    Started,
    Ok,
    Partial,
    Timeout,
    Failed,
}

impl From<StageStatus> for StageState {
    fn from(s: StageStatus) -> Self {
        match s {
            StageStatus::Ok => StageState::Ok,
            StageStatus::Partial => StageState::Partial,
            StageStatus::Timeout => StageState::Timeout,
            StageStatus::Failed => StageState::Failed,
        }
    }
}

/// Observer of stage starts and ends (ADR 0015 §5). Must not block.
pub trait Progress: Send + Sync {
    fn stage(&self, name: &'static str, state: StageState);
}

/// The timings being collected, and who hears about them.
struct Timings<'a> {
    list: Vec<StageTiming>,
    progress: Option<&'a dyn Progress>,
}

impl Timings<'_> {
    fn started(&self, name: &'static str) {
        if let (Some(p), Some(n)) = (self.progress, stage_name(name)) {
            p.stage(n, StageState::Started);
        }
    }

    fn finished(&self, t: &StageTiming) {
        if let (Some(p), Some(n)) = (self.progress, stage_name(&t.stage)) {
            p.stage(n, t.status.into());
        }
    }
}

/// The `STAGES` entry with this name: only names from the list reach an
/// observer.
pub fn stage_name(name: &str) -> Option<&'static str> {
    STAGES.iter().copied().find(|s| *s == name)
}

fn reason_of(status: StageStatus) -> Reason {
    match status {
        StageStatus::Timeout => Reason::Timeout,
        _ => Reason::QueryFailed,
    }
}

/// Unwrap a stage result, or build the "lost" version of its part with the
/// reason the stage ended.
fn take<T>(r: StageResult<T>, lost: impl FnOnce(Reason) -> T, timings: &mut Timings<'_>) -> T {
    let reason = reason_of(r.status());
    timings.finished(&r.timing);
    timings.list.push(r.timing);
    r.value.unwrap_or_else(|| lost(reason))
}

fn unix_now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// From the sample end to an answer. An unknown sample end gives no bound,
/// so no CPU total is believed (`merge::cpu_total`).
fn delay_since(sample_end: Option<&str>, answered_ms: i64) -> Duration {
    sample_end
        .and_then(crate::parse::unix_ms_from_iso)
        .map_or(Duration::MAX, |e| {
            Duration::from_millis(answered_ms.saturating_sub(e).max(0) as u64)
        })
}

fn now_iso() -> String {
    crate::parse::iso_from_unix_ms(unix_now_ms())
}

macro_rules! stage {
    ($obs:expr, $src:expr, $name:literal, $budget:expr, $method:ident) => {{
        $obs.started($name);
        let s = Arc::clone(&$src);
        stage::spawn($name, $budget, move |d| s.$method(d))
    }};
}

/// Run every stage and assemble the snapshot. Never panics on a source
/// failure: a hung, failing or panicking source only costs its own fields.
pub fn collect(src: Arc<dyn Sources>, cfg: &Config) -> Snapshot {
    collect_with(src, None, cfg)
}

/// `collect`, then the elevated helper's answers merged in (`--unlock`).
pub fn collect_with(
    src: Arc<dyn Sources>,
    elevated: Option<Arc<dyn ElevatedSource>>,
    cfg: &Config,
) -> Snapshot {
    collect_observed(src, elevated, cfg, None)
}

/// `collect_with`, telling `progress` when each stage starts and ends
/// (ADR 0015). The observer only hears stage names from `STAGES` and a
/// state; it cannot slow or fail the collection.
pub fn collect_observed(
    src: Arc<dyn Sources>,
    elevated: Option<Arc<dyn ElevatedSource>>,
    cfg: &Config,
    progress: Option<&dyn Progress>,
) -> Snapshot {
    let mut timings = Timings {
        list: Vec::new(),
        progress,
    };

    // --- A. hardware, autostart, battery: in parallel -----------------
    let os = stage!(timings, src, "wmi.os", cfg.wmi, os);
    let bios = stage!(timings, src, "wmi.bios", cfg.wmi, bios);
    let cpu = stage!(timings, src, "wmi.cpu", cfg.wmi, cpu);
    let mem = stage!(timings, src, "wmi.memory", cfg.wmi, memory);
    let video = stage!(timings, src, "wmi.video", cfg.wmi, video_controllers);
    let dxgi = stage!(timings, src, "dxgi", cfg.wmi, dxgi_adapters);
    let vram = stage!(timings, src, "registry.vram", cfg.wmi, registry_vram);
    let npu = stage!(timings, src, "wmi.npu", cfg.wmi, compute_accelerators);
    let disks = stage!(timings, src, "wmi.storage", cfg.wmi, disks);
    let tpm = stage!(timings, src, "tpm", cfg.wmi, tpm);
    let vols = stage!(timings, src, "wmi.volumes", cfg.wmi, volumes);
    let batt = stage!(timings, src, "wmi.battery", cfg.wmi, battery);
    let cap = stage!(timings, src, "powercfg.battery", cfg.slow, battery_capacity);
    let svcs = stage!(timings, src, "wmi.services", cfg.wmi, services);
    let tasks = stage!(timings, src, "tasks", cfg.slow, scheduled_tasks);
    let startup = stage!(timings, src, "startup", cfg.wmi, startup_entries);

    let os = take(os.join(), OsPart::lost, &mut timings);
    let bios = take(bios.join(), BiosPart::lost, &mut timings);
    let cpu = take(cpu.join(), CpuPart::lost, &mut timings);
    let mem = take(mem.join(), MemoryPart::lost, &mut timings);
    let video = take(
        video.join(),
        |r| ListField::unavailable("wmi:Win32_VideoController", r),
        &mut timings,
    );
    let dxgi = take(
        dxgi.join(),
        |r| ListField::unavailable("dxgi:EnumAdapters1", r),
        &mut timings,
    );
    let vram = take(
        vram.join(),
        |r| ListField::unavailable("registry:HardwareInformation.qwMemorySize", r),
        &mut timings,
    );
    let npu = take(
        npu.join(),
        |r| ListField::unavailable("wmi:Win32_PnPEntity(ComputeAccelerator)", r),
        &mut timings,
    );
    let mut disks = take(
        disks.join(),
        |r| ListField::unavailable("wmi:MSFT_PhysicalDisk", r),
        &mut timings,
    );
    let mut tpm = take(
        tpm.join(),
        |r| Tpm {
            present: Field::unavailable(TPM_SOURCE, r),
            spec_version: Field::unavailable(TPM_SOURCE, r),
            ..Tpm::needs_admin()
        },
        &mut timings,
    );
    let vols = take(
        vols.join(),
        |r| ListField::unavailable("wmi:Win32_Volume", r),
        &mut timings,
    );
    let batt = take(batt.join(), BatteryWmi::lost, &mut timings);
    let cap = take(cap.join(), BatteryCapacity::lost, &mut timings);
    let svcs = take(
        svcs.join(),
        |r| ListField::unavailable("wmi:Win32_Service", r),
        &mut timings,
    );
    let mut tasks = take(
        tasks.join(),
        |r| ListField::unavailable("taskschd:ITaskService", r),
        &mut timings,
    );
    let mut startup = take(
        startup.join(),
        |r| ListField::unavailable("registry+startup_folders", r),
        &mut timings,
    );

    // Its own stage: a storage driver that hangs costs the health fields,
    // not the disk list. It runs beside the sample, so it adds no time.
    let drives: Vec<u32> = disks.value.iter().filter_map(nvme_drive).collect();
    let s = Arc::clone(&src);
    timings.started("disk.health");
    let health = stage::spawn("disk.health", cfg.wmi, move |d| s.disk_health(d, drives));

    // --- B. process sample ------------------------------------------------
    let window = cfg.sample_window;
    let s = Arc::clone(&src);
    timings.started("sample");
    let sample = stage::run("sample", window + cfg.sample_extra, move |d| {
        s.sample(d, window)
    });
    let mut sample = take(sample, SamplePart::lost, &mut timings);

    let health = health.join();
    let (logs, lost) = take(
        StageResult {
            value: health.value.map(|l| (l, None)),
            timing: health.timing,
        },
        |r| (HealthLogs::new(), Some(r)),
        &mut timings,
    );
    attach_health(&mut disks.value, &logs, lost);

    // --- B'. lists for the processes that could not be opened -------------
    let denied: BTreeSet<u32> = sample
        .processes
        .value
        .iter()
        .filter(|p| p.open_status == OpenStatus::NeedsAdmin)
        .map(|p| p.pid)
        .collect();
    let s = Arc::clone(&src);
    timings.started("wmi.processes");
    let listed = stage::run("wmi.processes", cfg.listed, move |d| {
        let (l, st) = s.listed(d, denied);
        // When the answers arrived, on the clock of collectedAt.
        ((l, unix_now_ms()), st)
    });
    let (listed, answered_ms) =
        take(listed, |_| (Listed::default(), i64::MAX), &mut timings);
    let end = sample.collected_at.clone();
    let delay = delay_since(end.as_deref(), answered_ms);
    listing::merge(&mut sample.processes.value, &listed, end.as_deref(), delay);

    // --- B''. the elevated helper, before the file stages -----------------
    if let Some(e) = elevated {
        timings.started("elevated");
        let r = stage::run("elevated", cfg.elevated, move |_| match e.unlock() {
            Some(f) => {
                let all_ok = [f.disks.status, f.tpm.status, f.processes.status]
                    .iter()
                    .all(|s| *s == Status::Ok);
                (
                    // When the answers arrived, on the clock of collectedAt.
                    Some((f, unix_now_ms())),
                    if all_ok {
                        StageStatus::Ok
                    } else {
                        StageStatus::Partial
                    },
                )
            }
            None => (None, StageStatus::Failed),
        });
        if let Some((f, answered_ms)) = take(r, |_| None, &mut timings) {
            let end = sample.collected_at.as_deref();
            let delay = delay_since(end, answered_ms);
            merge::merge_processes(&mut sample.processes.value, &f.processes, end, delay);
            merge::merge_disks(&mut disks.value, &f.disks);
            merge::merge_tpm(&mut tpm, &f.tpm);
        }
    }

    // --- C. file info and signatures for the paths just seen -------------
    let paths: Vec<String> = sample
        .processes
        .value
        .iter()
        .filter_map(|p| p.described_file().cloned())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let target_paths = target_paths(
        tasks
            .value
            .iter()
            .flat_map(|t| &t.targets)
            .chain(startup.value.iter().flat_map(|e| &e.targets)),
    );
    let (s1, p1) = (Arc::clone(&src), paths.clone());
    timings.started("file_info");
    let info = stage::spawn("file_info", cfg.files, move |d| s1.file_info(d, p1));
    // Process images first: if the deadline cuts the stage short, the
    // paths left unprobed are persistence targets.
    let mut probe = paths.clone();
    let seen: BTreeSet<&String> = paths.iter().collect();
    probe.extend(
        target_paths
            .executables
            .iter()
            .chain(&target_paths.argument_files)
            .filter(|p| !seen.contains(p))
            .cloned()
            .collect::<BTreeSet<_>>(),
    );
    let s2 = Arc::clone(&src);
    timings.started("access");
    let access = stage::spawn("access", cfg.files, move |d| s2.access(d, probe));
    let access = take(access.join(), |_| BTreeMap::new(), &mut timings);
    let (s3, p3, t3, a3) = (Arc::clone(&src), paths, target_paths, access.clone());
    timings.started("signatures");
    let sigs = stage::spawn("signatures", cfg.files, move |d| {
        s3.signatures(d, p3, t3, a3)
    });
    let info = take(info.join(), |_| BTreeMap::new(), &mut timings);
    let sigs = take(sigs.join(), |_| BTreeMap::new(), &mut timings);
    for p in &mut sample.processes.value {
        attach_file_facts(p, &info, &access, &sigs);
    }
    for t in tasks
        .value
        .iter_mut()
        .flat_map(|t| &mut t.targets)
        .chain(startup.value.iter_mut().flat_map(|e| &mut e.targets))
    {
        attach_target_facts(t, &access, &sigs);
    }

    let collected_at = sample.collected_at.clone().unwrap_or_else(now_iso);

    Snapshot {
        schema_version: SCHEMA_VERSION,
        collected_at: Some(collected_at),
        collector: CollectorInfo {
            name: COLLECTOR_NAME.to_owned(),
            version: env!("CARGO_PKG_VERSION").to_owned(),
            platform: "windows",
            elevated: src.elevated(),
            session_id: src.session_id(),
            stage_timings: ListField::ok(timings.list, "collector"),
        },
        system: System {
            os_caption: os.os_caption,
            os_build: os.os_build,
            os_architecture: os.os_architecture,
            install_date: os.install_date,
            system_manufacturer: os.system_manufacturer,
            system_model: os.system_model,
            motherboard: bios.motherboard,
            bios_vendor: bios.bios_vendor,
            bios_version: bios.bios_version,
            bios_release_date: bios.bios_release_date,
            uptime_hours: src.uptime_hours(),
        },
        cpu: Cpu {
            name: cpu.name,
            manufacturer: cpu.manufacturer,
            cores: cpu.cores,
            threads: os.threads,
            max_clock_mhz: cpu.max_clock_mhz,
            current_clock_mhz: cpu.current_clock_mhz,
            l2_cache_kb: cpu.l2_cache_kb,
            l3_cache_kb: cpu.l3_cache_kb,
            load_pct: sample.load_pct,
            virtualization_firmware_enabled: cpu.virtualization_firmware_enabled,
            hypervisor_present: os.hypervisor_present,
        },
        memory: Memory {
            total_visible_bytes: os.total_visible_bytes,
            available_bytes: os.available_bytes,
            array_slots: mem.array_slots,
            array_max_capacity_kb: mem.array_max_capacity_kb,
            modules: mem.modules,
            pagefile_allocated_mb: mem.pagefile_allocated_mb,
            pagefile_current_usage_mb: mem.pagefile_current_usage_mb,
        },
        gpus: merge_gpus(dxgi, video, vram),
        compute_accelerators: npu,
        tpm,
        disks,
        volumes: vols,
        battery: Battery {
            present: batt.present,
            name: batt.name,
            charge_pct: batt.charge_pct,
            status_code: batt.status_code,
            design_capacity_mwh: cap.design_capacity_mwh,
            full_charge_capacity_mwh: cap.full_charge_capacity_mwh,
            cycle_count: cap.cycle_count,
        },
        sample: Sample {
            duration_ms: sample.duration_ms,
            processes: sample.processes,
            gpu_engine_usage: sample.gpu_engine_usage,
            tcp_connections: sample.tcp_connections,
        },
        autostart: Autostart {
            startup_entries: startup,
            scheduled_tasks: tasks,
            services: svcs,
        },
        perf: Perf {
            disk_busy_pct: sample.disk_busy_pct,
            disk_queue_length: sample.disk_queue_length,
        },
    }
}

fn attach_file_facts(
    p: &mut Process,
    info: &BTreeMap<String, FileInfo>,
    access: &BTreeMap<String, Access>,
    sigs: &BTreeMap<String, FileSignature>,
) {
    let Some(path) = p.described_file().cloned() else {
        p.signature.check = SignatureCheck::NoPath;
        p.signature.trust_result = None;
        p.access = Some(Access::not_probed(AccessCheck::NoPath));
        return;
    };
    // A path the access stage never reached is an error, not "no rights".
    p.access = Some(
        access
            .get(&path)
            .cloned()
            .unwrap_or(Access::not_probed(AccessCheck::Error)),
    );
    if let Some(fi) = info.get(&path) {
        p.company = fi.company.clone();
        p.description = fi.description.clone();
    }
    // A path the signature stage never reached (it timed out) is an error,
    // not "no path": the engine must not read it as a clear result.
    // The package facts come from the sample (they need the process
    // handle); only the file's WinVerifyTrust result is set here.
    let file = sigs
        .get(&path)
        .cloned()
        .unwrap_or(FileSignature::new(SignatureCheck::Error));
    p.signature.check = file.check;
    p.signature.trust_result = file.trust_result;
}

/// Unique target paths by role. A path named both as an executable and as
/// an argument file counts as an argument file (always checked).
pub fn target_paths<'a>(targets: impl Iterator<Item = &'a PersistenceTarget>) -> TargetPaths {
    let mut exe = BTreeSet::new();
    let mut arg = BTreeSet::new();
    for t in targets {
        let Some(p) = &t.path else { continue };
        match t.role {
            TargetRole::Executable => exe.insert(p.clone()),
            TargetRole::ArgumentFile => arg.insert(p.clone()),
        };
    }
    TargetPaths {
        executables: exe.difference(&arg).cloned().collect(),
        argument_files: arg.into_iter().collect(),
    }
}

/// A target the access or signature stage never reached keeps "error":
/// the engine must not read a missing answer as protected or signed.
fn attach_target_facts(
    t: &mut PersistenceTarget,
    access: &BTreeMap<String, Access>,
    sigs: &BTreeMap<String, FileSignature>,
) {
    let Some(path) = &t.path else {
        t.access = Access::not_probed(AccessCheck::NoPath);
        t.signature = FileSignature::new(SignatureCheck::NoPath);
        return;
    };
    t.access = access
        .get(path)
        .cloned()
        .unwrap_or(Access::not_probed(AccessCheck::Error));
    t.signature = sigs
        .get(path)
        .cloned()
        .unwrap_or(FileSignature::new(SignatureCheck::Error));
}

/// One item per DXGI adapter (the contract), enriched by exact name with
/// the WMI driver/display fields and the registry memory size. If DXGI
/// failed, the WMI list is the base so the adapters are still listed.
pub fn merge_gpus(
    dxgi: ListField<DxgiAdapter>,
    video: ListField<VideoController>,
    vram: ListField<RegistryVram>,
) -> ListField<Gpu> {
    let mut gpus: Vec<Gpu> = if dxgi.status == Status::Ok {
        dxgi.value
            .into_iter()
            .map(|a| Gpu {
                name: a.name,
                vendor_id: a.vendor_id,
                dedicated_video_memory_bytes: a.dedicated_video_memory_bytes,
                shared_system_memory_bytes: a.shared_system_memory_bytes,
                ..Gpu::default()
            })
            .collect()
    } else if video.status == Status::Ok {
        video
            .value
            .iter()
            .map(|v| Gpu {
                name: v.name.clone(),
                ..Gpu::default()
            })
            .collect()
    } else {
        return ListField {
            value: Vec::new(),
            status: dxgi.status,
            source: dxgi.source,
            reason: dxgi.reason,
        };
    };
    for g in &mut gpus {
        if let Some(v) = video.value.iter().find(|v| v.name == g.name) {
            g.driver_version = v.driver_version.clone();
            g.driver_date = v.driver_date.clone();
            g.horizontal_resolution = v.horizontal_resolution;
            g.vertical_resolution = v.vertical_resolution;
            g.refresh_rate_hz = v.refresh_rate_hz;
        }
        if let Some(r) = vram.value.iter().find(|r| r.driver_desc == g.name) {
            g.registry_memory_bytes = Some(r.bytes);
        }
    }
    let source = if dxgi.status == Status::Ok {
        "dxgi:EnumAdapters1+wmi:Win32_VideoController+registry"
    } else {
        "wmi:Win32_VideoController(dxgi unavailable)"
    };
    ListField::ok(gpus, source)
}

#[cfg(test)]
pub(crate) mod fake {
    //! A scripted `Sources` for orchestrator tests, with no OS access.
    use super::*;

    #[derive(Default)]
    pub struct Fake {
        /// Stage name -> how long it blocks before answering.
        pub hang: BTreeMap<&'static str, Duration>,
        /// Stage names that panic.
        pub panic: BTreeSet<&'static str>,
        /// Answer the unelevated readings of ADR 0030.
        pub native: bool,
    }

    impl Fake {
        fn act(&self, stage: &'static str) {
            if self.panic.contains(stage) {
                panic!("scripted failure in {stage}");
            }
            if let Some(d) = self.hang.get(stage) {
                std::thread::sleep(*d);
            }
        }
    }

    fn s(v: &str) -> Field<String> {
        Field::ok(v.to_owned(), "fake")
    }

    /// A helper that answers like an elevated one, or not at all.
    #[derive(Default)]
    pub struct FakeHelper {
        pub refuse: bool,
        pub hang: Option<Duration>,
    }

    impl FakeHelper {
        pub fn answers() -> ElevatedFacts {
            use crate::elevation::protocol::{DiskCounters, ProcessFact};
            ElevatedFacts {
                disks: DiskReliability {
                    status: Status::Ok,
                    reason: None,
                    disks: vec![DiskCounters {
                        device_id: "0".into(),
                        wear_pct: Some(2.0),
                        temperature_c: Some(38.0),
                        power_on_hours: Some(1200.0),
                        read_errors_total: Some(0.0),
                    }],
                },
                tpm: TpmStatus {
                    status: Status::Ok,
                    reason: None,
                    present: Some(true),
                    enabled: Some(true),
                    spec_version: Some("2.0, 0, 1.59".into()),
                },
                processes: ProcessFacts {
                    status: Status::Ok,
                    reason: None,
                    processes: vec![
                        ProcessFact {
                            pid: 200,
                            path: Some(r"C:\Program Files\Other\app.exe".into()),
                            start_time: Some("2026-11-08T11:00:00.000Z".into()),
                            cpu_time_total_ms: Some(50.0),
                            working_set_bytes: Some(2e7),
                        },
                        // The collector opened this one itself: untouched.
                        ProcessFact {
                            pid: 100,
                            path: Some(r"C:\Elsewhere\app.exe".into()),
                            start_time: None,
                            cpu_time_total_ms: None,
                            working_set_bytes: None,
                        },
                    ],
                },
            }
        }
    }

    impl ElevatedSource for FakeHelper {
        fn unlock(&self) -> Option<ElevatedFacts> {
            if let Some(d) = self.hang {
                std::thread::sleep(d);
            }
            (!self.refuse).then(Self::answers)
        }
    }

    impl Sources for Fake {
        fn elevated(&self) -> bool {
            false
        }
        fn session_id(&self) -> Option<u32> {
            Some(1)
        }
        fn uptime_hours(&self) -> Field<f64> {
            Field::ok(12.5, "fake")
        }
        fn os(&self, _: &Deadline) -> (OsPart, StageStatus) {
            self.act("wmi.os");
            (
                OsPart {
                    os_caption: s("Microsoft Windows 11 Home"),
                    os_build: s("26100"),
                    os_architecture: s("64-bit"),
                    install_date: s("2024-03-01"),
                    system_manufacturer: s("Contoso"),
                    system_model: s("Laptop 1"),
                    total_visible_bytes: Field::ok(16.0 * 1024.0 * 1024.0 * 1024.0, "fake"),
                    available_bytes: Field::ok(8.0 * 1024.0 * 1024.0 * 1024.0, "fake"),
                    threads: Field::ok(16, "fake"),
                    hypervisor_present: Field::ok(true, "fake"),
                },
                StageStatus::Ok,
            )
        }
        fn bios(&self, _: &Deadline) -> (BiosPart, StageStatus) {
            self.act("wmi.bios");
            (
                BiosPart {
                    motherboard: s("Contoso Board"),
                    bios_vendor: s("Contoso"),
                    bios_version: s("1.0"),
                    bios_release_date: s("2023-01-01"),
                },
                StageStatus::Ok,
            )
        }
        fn cpu(&self, _: &Deadline) -> (CpuPart, StageStatus) {
            self.act("wmi.cpu");
            (
                CpuPart {
                    name: s("Intel(R) Core(TM) i7-1360P"),
                    manufacturer: s("GenuineIntel"),
                    cores: Field::ok(12, "fake"),
                    max_clock_mhz: Field::ok(2200, "fake"),
                    current_clock_mhz: Field::ok(2200, "fake"),
                    l2_cache_kb: Field::ok(9216, "fake"),
                    l3_cache_kb: Field::ok(18432, "fake"),
                    virtualization_firmware_enabled: Field::ok(false, "fake"),
                },
                StageStatus::Ok,
            )
        }
        fn memory(&self, _: &Deadline) -> (MemoryPart, StageStatus) {
            self.act("wmi.memory");
            (
                MemoryPart {
                    array_slots: Field::ok(2, "fake"),
                    array_max_capacity_kb: Field::ok(67_108_864.0, "fake"),
                    modules: ListField::ok(
                        vec![MemoryModule {
                            slot: Some("DIMM 0".into()),
                            capacity_bytes: Some(17_179_869_184.0),
                            smbios_memory_type: Some(35),
                            form_factor: Some(12),
                            ..MemoryModule::default()
                        }],
                        "fake",
                    ),
                    pagefile_allocated_mb: Field::ok(2048.0, "fake"),
                    pagefile_current_usage_mb: Field::ok(10.0, "fake"),
                },
                StageStatus::Ok,
            )
        }
        fn video_controllers(&self, _: &Deadline) -> (ListField<VideoController>, StageStatus) {
            self.act("wmi.video");
            let v = VideoController {
                name: "Iris Xe".into(),
                driver_version: Some("31.0".into()),
                ..Default::default()
            };
            (ListField::ok(vec![v], "fake"), StageStatus::Ok)
        }
        fn dxgi_adapters(&self, _: &Deadline) -> (ListField<DxgiAdapter>, StageStatus) {
            self.act("dxgi");
            let a = DxgiAdapter {
                name: "Iris Xe".into(),
                vendor_id: Some(0x8086),
                dedicated_video_memory_bytes: Some(134_217_728.0),
                shared_system_memory_bytes: Some(8e9),
            };
            (ListField::ok(vec![a], "fake"), StageStatus::Ok)
        }
        fn registry_vram(&self, _: &Deadline) -> (ListField<RegistryVram>, StageStatus) {
            self.act("registry.vram");
            (
                ListField::ok(
                    vec![RegistryVram {
                        driver_desc: "Iris Xe".into(),
                        bytes: 134_217_728.0,
                    }],
                    "fake",
                ),
                StageStatus::Ok,
            )
        }
        fn compute_accelerators(
            &self,
            _: &Deadline,
        ) -> (ListField<ComputeAccelerator>, StageStatus) {
            self.act("wmi.npu");
            (ListField::ok(vec![], "fake"), StageStatus::Ok)
        }
        fn disks(&self, _: &Deadline) -> (ListField<Disk>, StageStatus) {
            self.act("wmi.storage");
            let (w, t, h, e) = elevated_disk_fields();
            let d = Disk {
                device_id: Some("0".into()),
                friendly_name: Some("NVMe Disk".into()),
                media_type: Some(4),
                bus_type: Some(17),
                size_bytes: Some(512e9),
                health_status: Some(0),
                wear_pct: w,
                temperature_c: t,
                power_on_hours: h,
                read_errors_total: e,
                media_errors_total: no_media_errors(),
            };
            (ListField::ok(vec![d], "fake"), StageStatus::Ok)
        }
        fn tpm(&self, _: &Deadline) -> (Tpm, StageStatus) {
            self.act("tpm");
            let mut t = Tpm::needs_admin();
            if self.native {
                t.present = Field::ok(true, TPM_SOURCE);
                t.spec_version = Field::ok("2.0".into(), TPM_SOURCE);
            }
            (t, StageStatus::Ok)
        }
        fn disk_health(&self, _: &Deadline, drives: Vec<u32>) -> (HealthLogs, StageStatus) {
            self.act("disk.health");
            assert_eq!(drives, [0]);
            let log = if self.native {
                Ok(DriveLog {
                    size_bytes: 512e9,
                    health: Some(NvmeHealth {
                        wear_pct: Some(3.0),
                        temperature_c: Some(36.0),
                        power_on_hours: Some(700.0),
                        media_errors: Some(0.0),
                    }),
                })
            } else {
                Err(Reason::AccessDenied)
            };
            (HealthLogs::from([(0, log)]), StageStatus::Ok)
        }
        fn listed(&self, _: &Deadline, pids: BTreeSet<u32>) -> (Listed, StageStatus) {
            self.act("wmi.processes");
            assert_eq!(pids, BTreeSet::from([200]));
            let mut l = Listed::default();
            if self.native {
                l.services.push(crate::listing::ServiceImage {
                    pid: 200,
                    path: Some(r"C:\Program Files\Svc\app.exe".into()),
                });
                l.processes.push(crate::listing::ListedProcess {
                    pid: 200,
                    name: "app.exe".into(),
                    start_time: Some("2026-11-08T09:00:00.000Z".into()),
                    cpu_time_total_ms: Some(9.0),
                });
            }
            (l, StageStatus::Ok)
        }
        fn volumes(&self, _: &Deadline) -> (ListField<Volume>, StageStatus) {
            self.act("wmi.volumes");
            let v = Volume {
                device_id: "C:".into(),
                label: None,
                file_system: Some("NTFS".into()),
                size_bytes: Some(5e11),
                free_bytes: Some(1e11),
            };
            (ListField::ok(vec![v], "fake"), StageStatus::Ok)
        }
        fn battery(&self, _: &Deadline) -> (BatteryWmi, StageStatus) {
            self.act("wmi.battery");
            (
                BatteryWmi {
                    present: Field::ok(true, "fake"),
                    name: s("Battery"),
                    charge_pct: Field::ok(80.0, "fake"),
                    status_code: Field::ok(2, "fake"),
                },
                StageStatus::Ok,
            )
        }
        fn battery_capacity(&self, _: &Deadline) -> (BatteryCapacity, StageStatus) {
            self.act("powercfg.battery");
            (
                BatteryCapacity {
                    design_capacity_mwh: Field::ok(50_000.0, "fake"),
                    full_charge_capacity_mwh: Field::ok(45_000.0, "fake"),
                    cycle_count: Field::ok(100, "fake"),
                },
                StageStatus::Ok,
            )
        }
        fn services(&self, _: &Deadline) -> (ListField<Service>, StageStatus) {
            self.act("wmi.services");
            (ListField::ok(vec![], "fake"), StageStatus::Ok)
        }
        fn scheduled_tasks(&self, _: &Deadline) -> (ListField<ScheduledTask>, StageStatus) {
            self.act("tasks");
            // Every v3 persistence field populated, so the schema test
            // validates their serialized shape.
            let t = ScheduledTask {
                path: r"\Contoso\".into(),
                name: "Update".into(),
                state: Some("Ready".into()),
                actions: vec![TaskAction {
                    execute: "powershell.exe".into(),
                    arguments: r#"-File "C:\Program Files\Contoso\u.ps1""#.into(),
                }],
                targets: vec![
                    PersistenceTarget {
                        action: 0,
                        role: TargetRole::Executable,
                        path: Some(
                            r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe".into(),
                        ),
                        resolution: TargetResolution::System32,
                        access: Access {
                            check: AccessCheck::Checked,
                            folder: Some(vec![]),
                            file: Some(vec![]),
                        },
                        signature: FileSignature::new(SignatureCheck::SkippedSystemDir),
                    },
                    PersistenceTarget {
                        action: 0,
                        role: TargetRole::ArgumentFile,
                        path: Some(r"C:\Program Files\Contoso\u.ps1".into()),
                        resolution: TargetResolution::AsWritten,
                        access: Access {
                            check: AccessCheck::Checked,
                            folder: Some(vec![FolderRight::AddFile, FolderRight::WriteDac]),
                            file: Some(vec![FileRight::WriteData, FileRight::Delete]),
                        },
                        signature: FileSignature {
                            check: SignatureCheck::Checked,
                            trust_result: Some(-2_146_762_496),
                        },
                    },
                ],
                last_run_time: None,
            };
            (ListField::ok(vec![t], "fake"), StageStatus::Ok)
        }
        fn startup_entries(&self, _: &Deadline) -> (ListField<StartupEntry>, StageStatus) {
            self.act("startup");
            let e = StartupEntry {
                name: "SecurityHealth".into(),
                command: Some("x.exe".into()),
                location: StartupLocation::HklmRun,
                targets: vec![PersistenceTarget {
                    action: 0,
                    role: TargetRole::Executable,
                    path: None,
                    resolution: TargetResolution::NotFound,
                    access: Access::not_probed(AccessCheck::NoPath),
                    signature: FileSignature::new(SignatureCheck::NoPath),
                }],
            };
            (ListField::ok(vec![e], "fake"), StageStatus::Ok)
        }
        fn sample(&self, _: &Deadline, window: Duration) -> (SamplePart, StageStatus) {
            self.act("sample");
            std::thread::sleep(window);
            let p = |pid: u32, path: Option<&str>| Process {
                pid,
                parent_pid: Some(4),
                name: "app.exe".into(),
                path: path.map(str::to_owned),
                path_status: if path.is_some() {
                    PathStatus::Ok
                } else {
                    PathStatus::NeedsAdmin
                },
                company: None,
                description: None,
                working_set_bytes: Some(1e8),
                cpu_time_delta_ms: Some(10.0),
                io_bytes_delta: Some(0.0),
                cpu_time_total_ms: path.is_some().then_some(1000.0),
                start_time: path.is_some().then(|| "2026-11-08T10:00:00.000Z".into()),
                has_visible_window: false,
                open_status: if path.is_some() {
                    OpenStatus::Ok
                } else {
                    OpenStatus::NeedsAdmin
                },
                service_image_path: None,
                session_id: Some(1),
                access: Some(if path.is_some() {
                    Access {
                        check: AccessCheck::Checked,
                        folder: Some(vec![FolderRight::DeleteChild, FolderRight::WriteOwner]),
                        file: Some(vec![FileRight::WriteDac, FileRight::WriteOwner]),
                    }
                } else {
                    Access::not_probed(AccessCheck::NoPath)
                }),
                signature: Signature {
                    check: SignatureCheck::NoPath,
                    trust_result: None,
                    package: Some(path.map(|_| PackageFacts {
                        signature_kind: PackageSignatureKind::Store,
                        status_ok: true,
                        image_in_package: true,
                    })),
                },
            };
            (
                SamplePart {
                    collected_at: Some("2026-11-08T12:00:00.000Z".into()),
                    duration_ms: Field::ok(window.as_secs_f64() * 1000.0, "fake"),
                    processes: ListField::ok(
                        vec![p(100, Some(r"C:\Program Files\App\app.exe")), p(200, None)],
                        "fake",
                    ),
                    gpu_engine_usage: ListField::ok(
                        vec![GpuEngineUsage {
                            pid: 100,
                            utilization_pct: 1.5,
                        }],
                        "fake",
                    ),
                    tcp_connections: ListField::ok(
                        vec![TcpConnection {
                            pid: 100,
                            remote_address: "203.0.113.7".into(),
                            remote_port: 443,
                            local_port: 50000,
                            state: 5,
                        }],
                        "fake",
                    ),
                    load_pct: Field::ok(7.0, "fake"),
                    disk_busy_pct: Field::ok(1.0, "fake"),
                    disk_queue_length: Field::ok(0.0, "fake"),
                },
                StageStatus::Ok,
            )
        }
        fn file_info(
            &self,
            _: &Deadline,
            paths: Vec<String>,
        ) -> (BTreeMap<String, FileInfo>, StageStatus) {
            self.act("file_info");
            let m = paths
                .into_iter()
                .map(|p| {
                    (
                        p,
                        FileInfo {
                            company: Some("Contoso".into()),
                            description: Some("App".into()),
                        },
                    )
                })
                .collect();
            (m, StageStatus::Ok)
        }
        fn access(
            &self,
            _: &Deadline,
            paths: Vec<String>,
        ) -> (BTreeMap<String, Access>, StageStatus) {
            self.act("access");
            let m = paths
                .into_iter()
                .map(|p| {
                    (
                        p,
                        Access {
                            check: AccessCheck::Checked,
                            folder: Some(vec![FolderRight::DeleteChild, FolderRight::WriteOwner]),
                            file: Some(vec![FileRight::WriteDac, FileRight::WriteOwner]),
                        },
                    )
                })
                .collect();
            (m, StageStatus::Ok)
        }
        fn signatures(
            &self,
            _: &Deadline,
            paths: Vec<String>,
            targets: TargetPaths,
            _: BTreeMap<String, Access>,
        ) -> (BTreeMap<String, FileSignature>, StageStatus) {
            self.act("signatures");
            let m = paths
                .into_iter()
                .chain(targets.executables)
                .chain(targets.argument_files)
                .map(|p| {
                    (
                        p,
                        FileSignature {
                            check: SignatureCheck::Checked,
                            trust_result: Some(0),
                        },
                    )
                })
                .collect();
            (m, StageStatus::Ok)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::{Fake, FakeHelper};
    use super::*;
    use std::time::Instant;

    fn quick() -> Config {
        Config {
            sample_window: Duration::from_millis(20),
            wmi: Duration::from_millis(500),
            slow: Duration::from_millis(500),
            sample_extra: Duration::from_millis(500),
            files: Duration::from_millis(500),
            listed: Duration::from_millis(500),
            elevated: Duration::from_millis(500),
        }
    }

    fn stage_status(s: &Snapshot, name: &str) -> StageStatus {
        s.collector
            .stage_timings
            .value
            .iter()
            .find(|t| t.stage == name)
            .map(|t| t.status)
            .expect(name)
    }

    #[test]
    fn every_stage_ok() {
        let s = collect(Arc::new(Fake::default()), &quick());
        assert!(
            s.collector
                .stage_timings
                .value
                .iter()
                .all(|t| t.status == StageStatus::Ok)
        );
        assert_eq!(s.cpu.threads.value, Some(16));
        assert_eq!(s.gpus.value[0].registry_memory_bytes, Some(134_217_728.0));
        assert_eq!(s.gpus.value[0].driver_version.as_deref(), Some("31.0"));
        let app = &s.sample.processes.value[0];
        assert_eq!(app.company.as_deref(), Some("Contoso"));
        assert_eq!(
            app.signature,
            Signature {
                check: SignatureCheck::Checked,
                trust_result: Some(0),
                // From the sample; the signature stage must not drop it.
                package: Some(Some(PackageFacts {
                    signature_kind: PackageSignatureKind::Store,
                    status_ok: true,
                    image_in_package: true,
                })),
            }
        );
        assert_eq!(
            s.sample.processes.value[1].signature.check,
            SignatureCheck::NoPath
        );
        assert_eq!(s.collected_at.as_deref(), Some("2026-11-08T12:00:00.000Z"));
        assert_eq!(s.tpm.present.status, Status::NeedsAdmin);
        // Persistence targets get the stages' answers, not the resolver's
        // placeholders.
        let targets = &s.autostart.scheduled_tasks.value[0].targets;
        for t in targets {
            assert_eq!(t.signature.trust_result, Some(0), "{:?}", t.path);
            assert_eq!(
                t.access.folder.as_deref(),
                Some(&[FolderRight::DeleteChild, FolderRight::WriteOwner][..])
            );
        }
        let unresolved = &s.autostart.startup_entries.value[0].targets[0];
        assert_eq!(unresolved.access.check, AccessCheck::NoPath);
        assert_eq!(unresolved.signature.check, SignatureCheck::NoPath);
    }

    fn unlocked(helper: FakeHelper) -> Snapshot {
        collect_with(Arc::new(Fake::default()), Some(Arc::new(helper)), &quick())
    }

    /// Records what an observer hears (ADR 0015).
    #[derive(Default)]
    struct Heard(std::sync::Mutex<Vec<(&'static str, StageState)>>);

    impl Progress for Heard {
        fn stage(&self, name: &'static str, state: StageState) {
            self.0.lock().unwrap().push((name, state));
        }
    }

    /// ADR 0015 §2: every stage the collector runs is in STAGES, and the
    /// observer hears each one start, then end with the status the
    /// snapshot records.
    #[test]
    fn the_observer_hears_every_stage_start_then_end() {
        let heard = Heard::default();
        let s = collect_observed(
            Arc::new(Fake::default()),
            Some(Arc::new(FakeHelper::default())),
            &quick(),
            Some(&heard),
        );
        let heard = heard.0.into_inner().unwrap();
        let ran: Vec<&str> = s.collector.stage_timings.value.iter().map(|t| t.stage.as_str()).collect();
        assert_eq!(ran.len(), STAGES.len(), "{ran:?}");
        for t in &s.collector.stage_timings.value {
            assert!(stage_name(&t.stage).is_some(), "{} is not in STAGES", t.stage);
            let start = heard.iter().position(|h| *h == (stage_name(&t.stage).unwrap(), StageState::Started));
            let end = heard.iter().position(|h| h.0 == t.stage && h.1 != StageState::Started);
            assert!(start.is_some() && end.is_some() && start < end, "{}: {heard:?}", t.stage);
            assert_eq!(heard[end.unwrap()].1, StageState::from(t.status));
        }
        assert_eq!(heard.len(), 2 * STAGES.len());
    }

    #[test]
    fn a_timed_out_stage_is_heard_as_timeout() {
        let heard = Heard::default();
        let mut f = Fake::default();
        f.hang.insert("wmi.bios", Duration::from_secs(2));
        let _ = collect_observed(Arc::new(f), None, &quick(), Some(&heard));
        let heard = heard.0.into_inner().unwrap();
        assert!(heard.contains(&("wmi.bios", StageState::Timeout)), "{heard:?}");
        assert!(!heard.iter().any(|h| h.0 == "elevated"));
    }

    #[test]
    fn only_listed_names_reach_an_observer() {
        assert_eq!(stage_name("wmi.os"), Some("wmi.os"));
        assert_eq!(stage_name("<script>"), None);
        assert_eq!(stage_name(""), None);
        let unique: BTreeSet<&str> = STAGES.iter().copied().collect();
        assert_eq!(unique.len(), STAGES.len());
    }

    #[test]
    fn without_unlock_there_is_no_helper_stage() {
        let s = collect(Arc::new(Fake::default()), &quick());
        assert!(
            s.collector
                .stage_timings
                .value
                .iter()
                .all(|t| t.stage != "elevated")
        );
    }

    /// ADR 0013 §8: the helper's process facts land before the file
    /// stages, so the new path is probed, checked and described in the
    /// non-elevated process like any other.
    #[test]
    fn unlocked_facts_merge_before_the_file_stages() {
        let s = unlocked(FakeHelper::default());
        assert_eq!(stage_status(&s, "elevated"), StageStatus::Ok);
        let names: Vec<&str> = s
            .collector
            .stage_timings
            .value
            .iter()
            .map(|t| t.stage.as_str())
            .collect();
        let at = |n| names.iter().position(|x| *x == n).unwrap();
        assert!(at("sample") < at("elevated") && at("elevated") < at("access"));

        let p = &s.sample.processes.value[1];
        assert_eq!(p.pid, 200);
        assert_eq!(p.open_status, OpenStatus::OkElevated);
        assert_eq!(p.path.as_deref(), Some(r"C:\Program Files\Other\app.exe"));
        // The fake sample ended on a fixed past date, so the answer is days
        // late for a one-hour-old process: its CPU total must not be used
        // against that lifetime (merge::MAX_CPU_SKEW).
        assert_eq!(p.start_time.as_deref(), Some("2026-11-08T11:00:00.000Z"));
        assert_eq!(p.cpu_time_total_ms, None);
        assert_eq!(p.working_set_bytes, Some(2e7));
        assert_eq!((p.cpu_time_delta_ms, p.io_bytes_delta), (None, None));
        assert_eq!(p.company.as_deref(), Some("Contoso"));
        assert_eq!(p.signature.check, SignatureCheck::Checked);
        assert_eq!(p.signature.package, None);
        assert_eq!(
            p.access.as_ref().map(|a| a.check),
            Some(AccessCheck::Checked)
        );
        // The process the collector opened itself keeps its own facts.
        let own = &s.sample.processes.value[0];
        assert_eq!(own.open_status, OpenStatus::Ok);
        assert_eq!(own.path.as_deref(), Some(r"C:\Program Files\App\app.exe"));
        assert_eq!(own.cpu_time_delta_ms, Some(10.0));

        assert_eq!(s.disks.value[0].wear_pct.value, Some(2.0));
        assert_eq!(s.disks.value[0].power_on_hours.value, Some(1200.0));
        assert_eq!(s.tpm.present.value, Some(true));
        assert_eq!(s.tpm.spec_version.status, Status::Ok);
        // The collector itself is still not elevated.
        assert!(!s.collector.elevated);
    }

    #[test]
    fn a_refused_or_hung_helper_leaves_needs_admin() {
        for (helper, status) in [
            (
                FakeHelper {
                    refuse: true,
                    hang: None,
                },
                StageStatus::Failed,
            ),
            (
                FakeHelper {
                    refuse: false,
                    hang: Some(Duration::from_secs(5)),
                },
                StageStatus::Timeout,
            ),
        ] {
            let s = unlocked(helper);
            assert_eq!(stage_status(&s, "elevated"), status);
            assert_eq!(s.tpm.present.status, Status::NeedsAdmin);
            assert_eq!(s.disks.value[0].wear_pct.status, Status::NeedsAdmin);
            assert_eq!(
                s.sample.processes.value[1].open_status,
                OpenStatus::NeedsAdmin
            );
            assert_eq!(
                s.sample.processes.value[1].signature.check,
                SignatureCheck::NoPath
            );
        }
    }

    /// ADR 0030: the unelevated readings land, a registered file goes
    /// through the file stages, and the process still counts as not opened.
    #[test]
    fn native_readings_fill_what_was_needs_admin() {
        let s = collect(
            Arc::new(Fake {
                native: true,
                ..Fake::default()
            }),
            &quick(),
        );
        assert_eq!(s.tpm.present.value, Some(true));
        assert_eq!(s.tpm.enabled.status, Status::NeedsAdmin);
        let d = &s.disks.value[0];
        assert_eq!(d.wear_pct.value, Some(3.0));
        assert_eq!(d.media_errors_total.value, Some(0.0));
        assert_eq!(d.read_errors_total.status, Status::NeedsAdmin);
        let p = &s.sample.processes.value[1];
        assert_eq!((p.path.as_ref(), p.open_status), (None, OpenStatus::NeedsAdmin));
        assert_eq!(p.start_time.as_deref(), Some("2026-11-08T09:00:00.000Z"));
        assert_eq!(p.signature.check, SignatureCheck::Checked);
        assert_eq!(p.company.as_deref(), Some("Contoso"));
    }

    #[test]
    fn a_hung_storage_driver_costs_only_the_health_fields() {
        let mut fake = Fake::default();
        fake.hang.insert("disk.health", Duration::from_secs(30));
        let s = collect(Arc::new(fake), &quick());
        assert_eq!(s.disks.status, Status::Ok);
        assert_eq!(s.disks.value[0].wear_pct.reason, Some(Reason::Timeout));
    }

    fn nvme_disk(id: &str, bus: i64, size: f64) -> Disk {
        let (base, _) = Fake::default().disks(&Deadline::after(Duration::from_secs(1)));
        Disk {
            device_id: Some(id.into()),
            bus_type: Some(bus),
            size_bytes: Some(size),
            ..base.value[0].clone()
        }
    }

    /// Drive `n` of size `size`, worn `wear` percent.
    fn log(n: u32, size: f64, wear: f64) -> (u32, Result<DriveLog, Reason>) {
        let health = Some(NvmeHealth {
            wear_pct: Some(wear),
            ..NvmeHealth::default()
        });
        (
            n,
            Ok(DriveLog {
                size_bytes: size,
                health,
            }),
        )
    }

    #[test]
    fn only_an_nvme_disk_with_a_unique_number_gets_a_log() {
        let logs = HealthLogs::from([log(0, 5e11, 1.0), log(1, 1e12, 2.0), log(2, 2e12, 3.0)]);
        let mut d = vec![
            nvme_disk("0", 17, 5e11),
            nvme_disk("1", 11, 1e12),
            nvme_disk("+2", 17, 2e12),
            nvme_disk("", 17, 3e12),
        ];
        attach_health(&mut d, &logs, None);
        assert_eq!(d[0].wear_pct.value, Some(1.0));
        assert_eq!(d[0].temperature_c.reason, Some(Reason::NotSupported));
        assert!(d[1..].iter().all(|d| d.wear_pct.status == Status::NeedsAdmin));
        let mut twice = vec![nvme_disk("0", 17, 5e11), nvme_disk("0", 17, 1e12)];
        attach_health(&mut twice, &logs, None);
        assert!(twice.iter().all(|d| d.wear_pct.status == Status::NeedsAdmin));
    }

    /// ADR 0030 §2: a log on the wrong disk is a wrong number, so it is
    /// withheld whenever the size does not prove the disk.
    #[test]
    fn a_log_from_another_disk_is_never_shown() {
        let failed = |d: &Disk| {
            d.wear_pct.value.is_none() && d.wear_pct.reason == Some(Reason::QueryFailed)
        };
        let logs = HealthLogs::from([log(0, 5e11, 1.0), log(1, 1e12, 90.0)]);
        let mut right = vec![nvme_disk("1", 17, 1e12), nvme_disk("0", 17, 5e11)];
        attach_health(&mut right, &logs, None);
        assert_eq!(right[0].wear_pct.value, Some(90.0));
        assert_eq!(right[1].wear_pct.value, Some(1.0));
        // The ids do not mean the drive numbers.
        let mut swapped = vec![nvme_disk("0", 17, 1e12), nvme_disk("1", 17, 5e11)];
        attach_health(&mut swapped, &logs, None);
        assert!(swapped.iter().all(failed));
        // Two disks of one size: nothing tells them apart.
        let logs = HealthLogs::from([log(0, 1e12, 1.0), log(1, 1e12, 90.0)]);
        let mut same = vec![nvme_disk("0", 17, 1e12), nvme_disk("1", 17, 1e12)];
        attach_health(&mut same, &logs, None);
        assert!(same.iter().all(failed));
        // A disk of unknown size.
        let mut unknown = vec![nvme_disk("0", 17, 1e12)];
        unknown[0].size_bytes = None;
        attach_health(&mut unknown, &logs, None);
        assert!(failed(&unknown[0]));
    }

    #[test]
    fn target_paths_are_unique_and_an_argument_file_wins() {
        let t = |role, path: Option<&str>| PersistenceTarget {
            action: 0,
            role,
            path: path.map(str::to_owned),
            resolution: TargetResolution::AsWritten,
            access: Access::not_probed(AccessCheck::Error),
            signature: FileSignature::new(SignatureCheck::Error),
        };
        let list = [
            t(TargetRole::Executable, Some(r"C:\a.exe")),
            t(TargetRole::Executable, Some(r"C:\a.exe")),
            t(TargetRole::Executable, Some(r"C:\b.cmd")),
            t(TargetRole::ArgumentFile, Some(r"C:\b.cmd")),
            t(TargetRole::Executable, None),
        ];
        let p = target_paths(list.iter());
        assert_eq!(p.executables, vec![r"C:\a.exe".to_owned()]);
        assert_eq!(p.argument_files, vec![r"C:\b.cmd".to_owned()]);
    }

    /// The acceptance test for the timeout requirement: a WMI query that
    /// hangs (here: 30 s) costs only its own fields. The snapshot completes
    /// within the stage budget, the stage says timeout, and every field it
    /// owns is unavailable with reason timeout.
    #[test]
    fn a_hung_wmi_query_does_not_hang_the_scan() {
        let mut fake = Fake::default();
        fake.hang.insert("wmi.cpu", Duration::from_secs(30));
        fake.hang.insert("tasks", Duration::from_secs(30));
        let t = Instant::now();
        let s = collect(Arc::new(fake), &quick());
        assert!(
            t.elapsed() < Duration::from_secs(10),
            "scan took {:?}",
            t.elapsed()
        );

        assert_eq!(stage_status(&s, "wmi.cpu"), StageStatus::Timeout);
        assert_eq!(stage_status(&s, "tasks"), StageStatus::Timeout);
        assert_eq!(stage_status(&s, "wmi.os"), StageStatus::Ok);
        for f in [&s.cpu.name, &s.cpu.manufacturer] {
            assert_eq!(
                (f.status, f.reason),
                (Status::Unavailable, Some(Reason::Timeout))
            );
        }
        assert_eq!(
            (s.cpu.cores.status, s.cpu.cores.reason),
            (Status::Unavailable, Some(Reason::Timeout))
        );
        assert_eq!(s.autostart.scheduled_tasks.reason, Some(Reason::Timeout));
        assert!(s.autostart.scheduled_tasks.value.is_empty());
        // Everything else is intact.
        assert_eq!(s.cpu.threads.value, Some(16));
        assert_eq!(s.system.os_caption.status, Status::Ok);
        assert_eq!(s.sample.processes.value.len(), 2);
    }

    #[test]
    fn a_panicking_source_costs_only_its_stage() {
        let mut fake = Fake::default();
        fake.panic.insert("dxgi");
        fake.panic.insert("signatures");
        let s = collect(Arc::new(fake), &quick());
        assert_eq!(stage_status(&s, "dxgi"), StageStatus::Failed);
        // GPUs still listed from WMI, without the DXGI-only fields.
        assert_eq!(s.gpus.status, Status::Ok);
        assert_eq!(s.gpus.value[0].name, "Iris Xe");
        assert_eq!(s.gpus.value[0].vendor_id, None);
        // A process whose signature was never checked is an error, never clear.
        assert_eq!(
            s.sample.processes.value[0].signature.check,
            SignatureCheck::Error
        );
        assert_eq!(
            s.sample.processes.value[0].company.as_deref(),
            Some("Contoso")
        );
        // The same for a persistence target.
        let t = &s.autostart.scheduled_tasks.value[0].targets[1];
        assert_eq!(t.signature.check, SignatureCheck::Error);
        assert_eq!(t.access.check, AccessCheck::Checked);
    }

    #[test]
    fn a_hung_sample_still_yields_collected_at() {
        let mut fake = Fake::default();
        fake.hang.insert("sample", Duration::from_secs(30));
        let s = collect(Arc::new(fake), &quick());
        assert_eq!(stage_status(&s, "sample"), StageStatus::Timeout);
        assert!(s.collected_at.is_some());
        assert_eq!(s.sample.processes.reason, Some(Reason::Timeout));
        assert_eq!(s.cpu.load_pct.reason, Some(Reason::Timeout));
    }

    #[test]
    fn gpus_unavailable_when_both_lists_fail() {
        let g = merge_gpus(
            ListField::unavailable("dxgi", Reason::Timeout),
            ListField::unavailable("wmi", Reason::QueryFailed),
            ListField::ok(vec![], "r"),
        );
        assert_eq!(
            (g.status, g.reason, g.value.len()),
            (Status::Unavailable, Some(Reason::Timeout), 0)
        );
    }
}
