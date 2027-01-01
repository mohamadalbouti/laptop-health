//! Hardware, OS, storage, battery and services: WMI, DXGI, registry,
//! powercfg. Each function is one stage.

#![forbid(unsafe_code)]

use super::{reason, stage_status};
use crate::collect::*;
use crate::ffi::wmi::{Row, Val, Wmi};
use crate::ffi::{self, OsError};
use crate::model::*;
use crate::parse::{CimDate, cim_date};
use crate::stage::Deadline;
use std::time::Duration;

const CIMV2: &str = r"ROOT\CIMV2";

fn query(ns: &str, wql: &str, props: &[&str], d: &Deadline) -> Result<Vec<Row>, OsError> {
    let _com = ffi::com::init();
    Wmi::connect(ns)?.query(wql, props, d)
}

/// A string property, raw (not trimmed: e.g. the CPU name contract).
/// Empty or absent -> unavailable/not_present.
fn text(v: &Val, src: &str) -> Field<String> {
    match v.str() {
        Some(s) if !s.trim().is_empty() => Field::ok(s, src),
        _ => Field::unavailable(src, Reason::NotPresent),
    }
}

fn int(v: &Val, src: &str) -> Field<i64> {
    Field::from_option(v.i64(), src, Reason::NotPresent)
}

fn num(v: &Val, src: &str) -> Field<f64> {
    Field::from_option(v.f64(), src, Reason::NotPresent)
}

fn boolean(v: &Val, src: &str) -> Field<bool> {
    Field::from_option(v.bool(), src, Reason::NotPresent)
}

fn opt_text(v: &Val) -> Option<String> {
    v.str().filter(|s| !s.trim().is_empty())
}

/// A CIM datetime read as a date. A placeholder (pre-1990) becomes
/// `unknown` with the raw text; garbage becomes `parse_failed`.
fn date(v: &Val, src: &str) -> Field<String> {
    match v.str() {
        None => Field::unavailable(src, Reason::NotPresent),
        Some(s) => match cim_date(&s) {
            CimDate::Date(d) => Field::ok(d, src),
            CimDate::Implausible => Field::unknown(src, serde_json::Value::String(s)),
            CimDate::Malformed => Field::parse_failed(src, serde_json::Value::String(s)),
        },
    }
}

fn first_row(r: &Result<Vec<Row>, OsError>) -> Result<&Row, Reason> {
    match r {
        Ok(rows) => rows.first().ok_or(Reason::NotPresent),
        Err(e) => Err(reason(*e)),
    }
}

pub fn os(d: &Deadline) -> (OsPart, StageStatus) {
    let os = query(
        CIMV2,
        "SELECT Caption, BuildNumber, OSArchitecture, InstallDate, TotalVisibleMemorySize, FreePhysicalMemory FROM Win32_OperatingSystem",
        &[
            "Caption",
            "BuildNumber",
            "OSArchitecture",
            "InstallDate",
            "TotalVisibleMemorySize",
            "FreePhysicalMemory",
        ],
        d,
    );
    let cs = query(
        CIMV2,
        "SELECT Manufacturer, Model, NumberOfLogicalProcessors, HypervisorPresent FROM Win32_ComputerSystem",
        &[
            "Manufacturer",
            "Model",
            "NumberOfLogicalProcessors",
            "HypervisorPresent",
        ],
        d,
    );
    let mut part = OsPart::lost(Reason::QueryFailed);
    let ok_os = first_row(&os);
    let ok_cs = first_row(&cs);
    let all = ok_os.is_ok() && ok_cs.is_ok();
    match ok_os {
        Ok(r) => {
            let s = "wmi:Win32_OperatingSystem";
            part.os_caption = text(r.get("Caption"), s);
            part.os_build = text(r.get("BuildNumber"), s);
            part.os_architecture = text(r.get("OSArchitecture"), s);
            part.install_date = date(
                r.get("InstallDate"),
                "wmi:Win32_OperatingSystem.InstallDate",
            );
            // KB -> bytes (schema: the collector converts).
            part.total_visible_bytes = Field::from_option(
                r.get("TotalVisibleMemorySize").f64().map(|kb| kb * 1024.0),
                s,
                Reason::NotPresent,
            );
            part.available_bytes = Field::from_option(
                r.get("FreePhysicalMemory").f64().map(|kb| kb * 1024.0),
                s,
                Reason::NotPresent,
            );
        }
        Err(rs) => {
            let lost = OsPart::lost(rs);
            part.os_caption = lost.os_caption;
            part.os_build = lost.os_build;
            part.os_architecture = lost.os_architecture;
            part.install_date = lost.install_date;
            part.total_visible_bytes = lost.total_visible_bytes;
            part.available_bytes = lost.available_bytes;
        }
    }
    match ok_cs {
        Ok(r) => {
            let s = "wmi:Win32_ComputerSystem";
            part.system_manufacturer = text(r.get("Manufacturer"), s);
            part.system_model = text(r.get("Model"), s);
            part.threads = int(
                r.get("NumberOfLogicalProcessors"),
                "wmi:Win32_ComputerSystem.NumberOfLogicalProcessors",
            );
            part.hypervisor_present = boolean(
                r.get("HypervisorPresent"),
                "wmi:Win32_ComputerSystem.HypervisorPresent",
            );
        }
        Err(rs) => {
            let lost = OsPart::lost(rs);
            part.system_manufacturer = lost.system_manufacturer;
            part.system_model = lost.system_model;
            part.threads = lost.threads;
            part.hypervisor_present = lost.hypervisor_present;
        }
    }
    (part, stage_status(all))
}

pub fn bios(d: &Deadline) -> (BiosPart, StageStatus) {
    let bios = query(
        CIMV2,
        "SELECT Manufacturer, SMBIOSBIOSVersion, ReleaseDate FROM Win32_BIOS",
        &["Manufacturer", "SMBIOSBIOSVersion", "ReleaseDate"],
        d,
    );
    let board = query(
        CIMV2,
        "SELECT Manufacturer, Product FROM Win32_BaseBoard",
        &["Manufacturer", "Product"],
        d,
    );
    let mut part = BiosPart::lost(Reason::QueryFailed);
    let (b, m) = (first_row(&bios), first_row(&board));
    let all = b.is_ok() && m.is_ok();
    match b {
        Ok(r) => {
            let s = "wmi:Win32_BIOS";
            part.bios_vendor = text(r.get("Manufacturer"), s);
            part.bios_version = text(r.get("SMBIOSBIOSVersion"), s);
            part.bios_release_date = date(r.get("ReleaseDate"), "wmi:Win32_BIOS.ReleaseDate");
        }
        Err(rs) => {
            let l = BiosPart::lost(rs);
            (part.bios_vendor, part.bios_version, part.bios_release_date) =
                (l.bios_vendor, l.bios_version, l.bios_release_date);
        }
    }
    part.motherboard = match m {
        // As v3: "Manufacturer Product".
        Ok(r) => {
            let joined = format!(
                "{} {}",
                opt_text(r.get("Manufacturer")).unwrap_or_default(),
                opt_text(r.get("Product")).unwrap_or_default()
            );
            text(&Val::Str(joined.trim().to_owned()), "wmi:Win32_BaseBoard")
        }
        Err(rs) => Field::unavailable("wmi:Win32_BaseBoard", rs),
    };
    (part, stage_status(all))
}

pub fn cpu(d: &Deadline) -> (CpuPart, StageStatus) {
    let props = [
        "Name",
        "Manufacturer",
        "NumberOfCores",
        "MaxClockSpeed",
        "CurrentClockSpeed",
        "L2CacheSize",
        "L3CacheSize",
        "VirtualizationFirmwareEnabled",
    ];
    let wql = format!("SELECT {} FROM Win32_Processor", props.join(", "));
    let rows = match query(CIMV2, &wql, &props, d) {
        Ok(r) if !r.is_empty() => r,
        Ok(_) => return (CpuPart::lost(Reason::NotPresent), StageStatus::Partial),
        Err(e) => return (CpuPart::lost(reason(e)), StageStatus::Partial),
    };
    let r = &rows[0];
    let s = "wmi:Win32_Processor";
    // Cores: sum over sockets. Everything else from the first socket.
    let cores: Option<i64> = rows.iter().map(|r| r.get("NumberOfCores").i64()).sum();
    (
        CpuPart {
            name: text(r.get("Name"), "wmi:Win32_Processor.Name"),
            manufacturer: text(r.get("Manufacturer"), s),
            cores: Field::from_option(cores.filter(|c| *c >= 1), s, Reason::NotPresent),
            max_clock_mhz: int(r.get("MaxClockSpeed"), s),
            current_clock_mhz: int(r.get("CurrentClockSpeed"), s),
            l2_cache_kb: int(r.get("L2CacheSize"), s),
            l3_cache_kb: int(r.get("L3CacheSize"), s),
            virtualization_firmware_enabled: boolean(
                r.get("VirtualizationFirmwareEnabled"),
                "wmi:Win32_Processor.VirtualizationFirmwareEnabled",
            ),
        },
        StageStatus::Ok,
    )
}

pub fn memory(d: &Deadline) -> (MemoryPart, StageStatus) {
    let mprops = [
        "DeviceLocator",
        "BankLabel",
        "Capacity",
        "Speed",
        "ConfiguredClockSpeed",
        "SMBIOSMemoryType",
        "FormFactor",
        "Manufacturer",
        "PartNumber",
    ];
    let modules = query(
        CIMV2,
        &format!("SELECT {} FROM Win32_PhysicalMemory", mprops.join(", ")),
        &mprops,
        d,
    );
    let arrays = query(
        CIMV2,
        "SELECT MemoryDevices, MaxCapacityEx FROM Win32_PhysicalMemoryArray",
        &["MemoryDevices", "MaxCapacityEx"],
        d,
    );
    let pf = query(
        CIMV2,
        "SELECT AllocatedBaseSize, CurrentUsage FROM Win32_PageFileUsage",
        &["AllocatedBaseSize", "CurrentUsage"],
        d,
    );
    let all = modules.is_ok() && arrays.is_ok() && pf.is_ok();
    let mut part = MemoryPart::lost(Reason::QueryFailed);

    part.modules = match modules {
        Ok(rows) => ListField::ok(
            rows.iter()
                .map(|r| MemoryModule {
                    slot: opt_text(r.get("DeviceLocator")),
                    bank: opt_text(r.get("BankLabel")),
                    capacity_bytes: r.get("Capacity").f64(),
                    speed_mts: r.get("Speed").i64(),
                    configured_speed_mts: r.get("ConfiguredClockSpeed").i64(),
                    smbios_memory_type: r.get("SMBIOSMemoryType").i64(),
                    // Raw; 0 stays 0 (unknown), never guessed.
                    form_factor: r.get("FormFactor").i64(),
                    manufacturer: opt_text(r.get("Manufacturer")),
                    part_number: opt_text(r.get("PartNumber")),
                })
                .collect(),
            "wmi:Win32_PhysicalMemory",
        ),
        Err(e) => ListField::unavailable("wmi:Win32_PhysicalMemory", reason(e)),
    };
    let src_a = "wmi:Win32_PhysicalMemoryArray";
    match &arrays {
        Ok(rows) if !rows.is_empty() => {
            let slots: Option<i64> = rows.iter().map(|r| r.get("MemoryDevices").i64()).sum();
            let max: Option<f64> = rows.iter().map(|r| r.get("MaxCapacityEx").f64()).sum();
            part.array_slots = Field::from_option(slots, src_a, Reason::NotPresent);
            part.array_max_capacity_kb = Field::from_option(max, src_a, Reason::NotPresent);
        }
        Ok(_) => {
            part.array_slots = Field::unavailable(src_a, Reason::NotPresent);
            part.array_max_capacity_kb = Field::unavailable(src_a, Reason::NotPresent);
        }
        Err(e) => {
            part.array_slots = Field::unavailable(src_a, reason(*e));
            part.array_max_capacity_kb = Field::unavailable(src_a, reason(*e));
        }
    }
    let src_p = "wmi:Win32_PageFileUsage";
    match &pf {
        // No page file at all is a fact: 0 MB allocated.
        Ok(rows) => {
            let alloc: f64 = rows
                .iter()
                .filter_map(|r| r.get("AllocatedBaseSize").f64())
                .sum();
            let used: f64 = rows
                .iter()
                .filter_map(|r| r.get("CurrentUsage").f64())
                .sum();
            part.pagefile_allocated_mb = Field::ok(alloc, src_p);
            part.pagefile_current_usage_mb = Field::ok(used, src_p);
        }
        Err(e) => {
            part.pagefile_allocated_mb = Field::unavailable(src_p, reason(*e));
            part.pagefile_current_usage_mb = Field::unavailable(src_p, reason(*e));
        }
    }
    (part, stage_status(all))
}

pub fn video_controllers(d: &Deadline) -> (ListField<VideoController>, StageStatus) {
    let props = [
        "Name",
        "DriverVersion",
        "DriverDate",
        "CurrentHorizontalResolution",
        "CurrentVerticalResolution",
        "CurrentRefreshRate",
    ];
    let src = "wmi:Win32_VideoController";
    match query(
        CIMV2,
        &format!("SELECT {} FROM Win32_VideoController", props.join(", ")),
        &props,
        d,
    ) {
        Ok(rows) => {
            let list = rows
                .iter()
                .filter_map(|r| {
                    Some(VideoController {
                        name: opt_text(r.get("Name"))?,
                        driver_version: opt_text(r.get("DriverVersion")),
                        driver_date: r.get("DriverDate").str().and_then(|s| match cim_date(&s) {
                            CimDate::Date(d) => Some(d),
                            _ => None,
                        }),
                        horizontal_resolution: r.get("CurrentHorizontalResolution").i64(),
                        vertical_resolution: r.get("CurrentVerticalResolution").i64(),
                        refresh_rate_hz: r.get("CurrentRefreshRate").i64(),
                    })
                })
                .collect();
            (ListField::ok(list, src), StageStatus::Ok)
        }
        Err(e) => (ListField::unavailable(src, reason(e)), StageStatus::Partial),
    }
}

pub fn dxgi_adapters() -> (ListField<DxgiAdapter>, StageStatus) {
    let src = "dxgi:EnumAdapters1";
    match ffi::dxgi::adapters() {
        Ok(list) => (
            ListField::ok(
                list.into_iter()
                    .map(|a| DxgiAdapter {
                        name: a.description,
                        vendor_id: Some(i64::from(a.vendor_id)),
                        dedicated_video_memory_bytes: Some(a.dedicated_video_memory as f64),
                        shared_system_memory_bytes: Some(a.shared_system_memory as f64),
                    })
                    .collect(),
                src,
            ),
            StageStatus::Ok,
        ),
        Err(e) => (ListField::unavailable(src, reason(e)), StageStatus::Partial),
    }
}

/// Display adapter class key.
const DISPLAY_CLASS: &str =
    r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";

pub fn registry_vram() -> (ListField<RegistryVram>, StageStatus) {
    use ffi::registry::{Root, open};
    let src = "registry:HardwareInformation.qwMemorySize";
    let class = match open(Root::LocalMachine, DISPLAY_CLASS) {
        Ok(k) => k,
        Err(e) => return (ListField::unavailable(src, reason(e)), StageStatus::Partial),
    };
    let mut out = Vec::new();
    for sub in class
        .subkeys()
        .into_iter()
        .filter(|s| s.len() == 4 && s.bytes().all(|b| b.is_ascii_digit()))
    {
        let Ok(k) = open(Root::LocalMachine, &format!(r"{DISPLAY_CLASS}\{sub}")) else {
            continue;
        };
        let Some(desc) = k
            .get("DriverDesc")
            .and_then(|v| v.as_str().map(str::to_owned))
        else {
            continue;
        };
        let bytes = k
            .get("HardwareInformation.qwMemorySize")
            .and_then(|v| v.as_u64())
            .or_else(|| {
                k.get("HardwareInformation.MemorySize")
                    .and_then(|v| v.as_u64())
            });
        if let Some(b) = bytes {
            out.push(RegistryVram {
                driver_desc: desc,
                bytes: b as f64,
            });
        }
    }
    (ListField::ok(out, src), StageStatus::Ok)
}

pub fn compute_accelerators(d: &Deadline) -> (ListField<ComputeAccelerator>, StageStatus) {
    let src = "wmi:Win32_PnPEntity(ClassGuid=ComputeAccelerator)";
    // Selected by device class GUID, never by name (schema contract).
    let wql = "SELECT Name, Manufacturer FROM Win32_PnPEntity WHERE ClassGuid = '{F01A9D53-3FF6-48D2-9F97-C8A7004BE10C}'";
    match query(CIMV2, wql, &["Name", "Manufacturer"], d) {
        Ok(rows) => (
            ListField::ok(
                rows.iter()
                    .filter_map(|r| {
                        Some(ComputeAccelerator {
                            name: opt_text(r.get("Name"))?,
                            manufacturer: opt_text(r.get("Manufacturer")),
                        })
                    })
                    .collect(),
                src,
            ),
            StageStatus::Ok,
        ),
        Err(e) => (ListField::unavailable(src, reason(e)), StageStatus::Partial),
    }
}

pub fn disks(d: &Deadline) -> (ListField<Disk>, StageStatus) {
    let src = "wmi:MSFT_PhysicalDisk";
    // DeviceId joins the health logs (ADR 0030) and the helper's counters
    // (ADR 0013); it is not serialized.
    let props = [
        "DeviceId",
        "FriendlyName",
        "MediaType",
        "BusType",
        "Size",
        "HealthStatus",
    ];
    match query(
        r"ROOT\Microsoft\Windows\Storage",
        &format!("SELECT {} FROM MSFT_PhysicalDisk", props.join(", ")),
        &props,
        d,
    ) {
        Ok(rows) => {
            let list = rows
                .iter()
                .map(|r| {
                    let (wear, temp, hours, errors) = elevated_disk_fields();
                    Disk {
                        device_id: opt_text(r.get("DeviceId")),
                        friendly_name: opt_text(r.get("FriendlyName")),
                        // Raw codes: eMMC is BusType 12/13 whatever MediaType
                        // says; the engine decides (schema contract).
                        media_type: r.get("MediaType").i64(),
                        bus_type: r.get("BusType").i64(),
                        size_bytes: r.get("Size").f64(),
                        health_status: r.get("HealthStatus").i64(),
                        wear_pct: wear,
                        temperature_c: temp,
                        power_on_hours: hours,
                        read_errors_total: errors,
                        media_errors_total: no_media_errors(),
                    }
                })
                .collect();
            (ListField::ok(list, src), StageStatus::Ok)
        }
        Err(e) => (ListField::unavailable(src, reason(e)), StageStatus::Partial),
    }
}

/// Present and version, unelevated (ADR 0030 §1). Any answer but "no TPM"
/// that is not a version leaves the question open, never "no TPM".
pub fn tpm() -> (Tpm, StageStatus) {
    let mut out = Tpm::needs_admin();
    match ffi::tpm::version() {
        Ok(Some(v)) => {
            out.present = Field::ok(true, TPM_SOURCE);
            out.spec_version = match v {
                1 => Field::ok("1.2".into(), TPM_SOURCE),
                2 => Field::ok("2.0".into(), TPM_SOURCE),
                other => Field::unknown(TPM_SOURCE, other.into()),
            };
        }
        Ok(None) => {
            out.present = Field::ok(false, TPM_SOURCE);
            out.enabled = Field::unavailable(TPM_SOURCE, Reason::NotPresent);
            out.spec_version = Field::unavailable(TPM_SOURCE, Reason::NotPresent);
        }
        Err(OsError::AccessDenied) => return (out, StageStatus::Partial),
        Err(e) => {
            out.present = Field::unavailable(TPM_SOURCE, reason(e));
            out.spec_version = Field::unavailable(TPM_SOURCE, reason(e));
            return (out, StageStatus::Partial);
        }
    }
    (out, StageStatus::Ok)
}

pub fn disk_health(d: &Deadline, drives: Vec<u32>) -> (HealthLogs, StageStatus) {
    let logs: HealthLogs = drives
        .into_iter()
        .map(|n| {
            let log = if d.expired() {
                Err(Reason::Timeout)
            } else {
                ffi::disk::health(n).map_err(reason)
            };
            (n, log)
        })
        .collect();
    let all = logs.values().all(Result::is_ok);
    (logs, stage_status(all))
}

pub fn volumes(d: &Deadline) -> (ListField<Volume>, StageStatus) {
    let src = "wmi:Win32_Volume(DriveType=3)";
    // Lettered local fixed volumes. Unlettered ones (recovery, EFI) are
    // not user storage, and their only id is a unique volume GUID.
    let wql = "SELECT DriveLetter, Label, FileSystem, Capacity, FreeSpace FROM Win32_Volume WHERE DriveType = 3 AND DriveLetter IS NOT NULL";
    match query(
        CIMV2,
        wql,
        &[
            "DriveLetter",
            "Label",
            "FileSystem",
            "Capacity",
            "FreeSpace",
        ],
        d,
    ) {
        Ok(rows) => (
            ListField::ok(
                rows.iter()
                    .filter_map(|r| {
                        Some(Volume {
                            device_id: opt_text(r.get("DriveLetter"))?,
                            label: opt_text(r.get("Label")),
                            file_system: opt_text(r.get("FileSystem")),
                            size_bytes: r.get("Capacity").f64(),
                            free_bytes: r.get("FreeSpace").f64(),
                        })
                    })
                    .collect(),
                src,
            ),
            StageStatus::Ok,
        ),
        Err(e) => (ListField::unavailable(src, reason(e)), StageStatus::Partial),
    }
}

pub fn battery(d: &Deadline) -> (BatteryWmi, StageStatus) {
    let src = "wmi:Win32_Battery";
    match query(
        CIMV2,
        "SELECT Name, EstimatedChargeRemaining, BatteryStatus FROM Win32_Battery",
        &["Name", "EstimatedChargeRemaining", "BatteryStatus"],
        d,
    ) {
        Ok(rows) => match rows.first() {
            None => (
                BatteryWmi {
                    present: Field::ok(false, src),
                    name: Field::unavailable(src, Reason::NotPresent),
                    charge_pct: Field::unavailable(src, Reason::NotPresent),
                    status_code: Field::unavailable(src, Reason::NotPresent),
                },
                StageStatus::Ok,
            ),
            Some(r) => (
                BatteryWmi {
                    present: Field::ok(true, src),
                    name: text(r.get("Name"), src),
                    charge_pct: num(r.get("EstimatedChargeRemaining"), src),
                    status_code: int(r.get("BatteryStatus"), src),
                },
                StageStatus::Ok,
            ),
        },
        Err(e) => (BatteryWmi::lost(reason(e)), StageStatus::Partial),
    }
}

/// Removes the report file on every path out, success or failure: it
/// names the computer.
struct TempFile(std::path::PathBuf);
impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// `powercfg /batteryreport /xml`, the one external binary ADR 0003
/// allows: absolute System32 path, fixed arguments, output to the app's
/// local data folder, bounded wait.
pub fn battery_capacity(d: &Deadline) -> (BatteryCapacity, StageStatus) {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let lost = |r| (BatteryCapacity::lost(r), StageStatus::Partial);

    let Some(sys) = ffi::sys::system_dir() else {
        return lost(Reason::QueryFailed);
    };
    let exe = std::path::Path::new(&sys).join("powercfg.exe");
    // Elevated (`lh-collect` run as administrator): the data folder is
    // writable by the standard user, who could plant a junction in it, so
    // an elevated process never writes there (ADR 0018 §2). Skipped.
    if ffi::token::is_elevated() {
        return lost(Reason::NotSupported);
    }
    let Ok(base) = ffi::shell::known_folder(ffi::shell::Folder::LocalAppData) else {
        return lost(Reason::QueryFailed);
    };
    // The report holds the machine name; it is never written to a share,
    // even if the account's LocalAppData was redirected to one (ADR 0012 §0).
    if !ffi::sys::is_local_file_path(&base.to_string_lossy()) {
        return lost(Reason::NotSupported);
    }
    let dir = base.join(crate::DATA_FOLDER).join("tmp");
    if std::fs::create_dir_all(&dir).is_err() {
        return lost(Reason::QueryFailed);
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|t| t.as_nanos())
        .unwrap_or(0);
    let file = TempFile(dir.join(format!("battery-{}-{nanos}.xml", std::process::id())));

    let child = Command::new(&exe)
        .arg("/batteryreport")
        .arg("/xml")
        .arg("/output")
        .arg(&file.0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    let Ok(mut child) = child else {
        return lost(Reason::QueryFailed);
    };
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) if d.expired() => {
                let _ = child.kill();
                let _ = child.wait();
                return lost(Reason::Timeout);
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => return lost(Reason::QueryFailed),
        }
    };
    if !status.success() {
        return lost(Reason::QueryFailed);
    }
    let Ok(bytes) = std::fs::read(&file.0) else {
        return lost(Reason::QueryFailed);
    };
    drop(file);
    let report = crate::parse::battery_report(&crate::parse::decode_text(&bytes));
    let src = "powercfg:batteryreport";
    if report.batteries == 0 {
        let r = Reason::NotPresent;
        return (
            BatteryCapacity {
                design_capacity_mwh: Field::unavailable(src, r),
                full_charge_capacity_mwh: Field::unavailable(src, r),
                cycle_count: Field::unavailable(src, r),
            },
            StageStatus::Ok,
        );
    }
    (
        BatteryCapacity {
            design_capacity_mwh: Field::from_option(report.design_mwh, src, Reason::NotPresent),
            full_charge_capacity_mwh: Field::from_option(
                report.full_charge_mwh,
                src,
                Reason::NotPresent,
            ),
            cycle_count: Field::from_option(report.cycle_count, src, Reason::NotPresent),
        },
        StageStatus::Ok,
    )
}

pub fn services(d: &Deadline) -> (ListField<Service>, StageStatus) {
    let src = "wmi:Win32_Service";
    let props = ["Name", "DisplayName", "StartMode", "State", "PathName"];
    match query(
        CIMV2,
        &format!("SELECT {} FROM Win32_Service", props.join(", ")),
        &props,
        d,
    ) {
        Ok(rows) => (
            ListField::ok(
                rows.iter()
                    .filter_map(|r| {
                        Some(Service {
                            name: opt_text(r.get("Name"))?,
                            display_name: opt_text(r.get("DisplayName")),
                            start_mode: opt_text(r.get("StartMode")),
                            state: opt_text(r.get("State")),
                            path_name: opt_text(r.get("PathName")),
                        })
                    })
                    .collect(),
                src,
            ),
            StageStatus::Ok,
        ),
        Err(e) => (ListField::unavailable(src, reason(e)), StageStatus::Partial),
    }
}
