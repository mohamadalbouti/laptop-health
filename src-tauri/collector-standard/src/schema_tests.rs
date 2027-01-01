//! The Rust side of the contract test (ADR 0003 §serialization): what the
//! collector serializes must validate against schema/snapshot.json, both
//! fully populated and with every stage lost. The lost case is where a
//! `None` vs `[]` mistake would hide.

#![forbid(unsafe_code)]

use crate::collect::{
    Config, collect, collect_with,
    fake::{Fake, FakeHelper},
};
use crate::model::*;
use std::sync::Arc;
use std::time::Duration;

fn schema() -> serde_json::Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../schema/snapshot.json");
    let text = std::fs::read_to_string(path).expect("schema/snapshot.json");
    serde_json::from_str(&text).expect("schema JSON")
}

fn errors(instance: &serde_json::Value) -> Vec<String> {
    let schema = schema();
    let validator = jsonschema::validator_for(&schema).expect("valid JSON Schema");
    validator
        .iter_errors(instance)
        .map(|e| format!("{} at {}", e, e.instance_path()))
        .collect()
}

fn quick() -> Config {
    Config {
        sample_window: Duration::from_millis(10),
        wmi: Duration::from_millis(300),
        slow: Duration::from_millis(300),
        sample_extra: Duration::from_millis(300),
        files: Duration::from_millis(300),
        listed: Duration::from_millis(300),
        elevated: Duration::from_millis(300),
    }
}

const ALL_STAGES: [&str; 22] = [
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
    "disk.health",
    "wmi.processes",
    "wmi.volumes",
    "wmi.battery",
    "powercfg.battery",
    "wmi.services",
    "tasks",
    "startup",
    "sample",
    "file_info",
    "access",
    "signatures",
];

#[test]
fn a_fully_populated_snapshot_matches_the_schema() {
    let snap = collect(Arc::new(Fake::default()), &quick());
    let json = serde_json::to_value(&snap).expect("serialize");
    assert_eq!(errors(&json), Vec::<String>::new());
    assert_eq!(json["schemaVersion"], 5);
}

/// v5 (ADR 0030): the unelevated TPM, disk and process readings.
#[test]
fn a_snapshot_with_native_readings_matches_the_schema() {
    let fake = Fake {
        native: true,
        ..Fake::default()
    };
    let json = serde_json::to_value(collect(Arc::new(fake), &quick())).expect("serialize");
    assert_eq!(errors(&json), Vec::<String>::new());
    let p = &json["sample"]["processes"]["value"][1];
    assert_eq!(p["serviceImagePath"], r"C:\Program Files\Svc\app.exe");
    assert!(p["signature"].get("package").is_none());
    assert_eq!(json["disks"]["value"][0]["mediaErrorsTotal"]["value"], 0.0);
}

/// v4: a process opened by the helper (`ok_elevated`) and the elevated
/// disk and TPM fields filled.
#[test]
fn an_unlocked_snapshot_matches_the_schema() {
    let snap = collect_with(
        Arc::new(Fake::default()),
        Some(Arc::new(FakeHelper::default())),
        &quick(),
    );
    let json = serde_json::to_value(&snap).expect("serialize");
    assert_eq!(errors(&json), Vec::<String>::new());
    assert_eq!(
        json["sample"]["processes"]["value"][1]["openStatus"],
        "ok_elevated"
    );
    assert_eq!(json["tpm"]["present"]["value"], true);
    assert!(
        json["disks"]["value"][0].get("deviceId").is_none(),
        "join key is not serialized"
    );
}

#[test]
fn a_snapshot_with_every_stage_lost_matches_the_schema() {
    let mut fake = Fake::default();
    for s in ALL_STAGES {
        fake.panic.insert(s);
    }
    let snap = collect(Arc::new(fake), &quick());
    let json = serde_json::to_value(&snap).expect("serialize");
    assert_eq!(errors(&json), Vec::<String>::new());
    // Lists are arrays, never null.
    for p in [
        "/gpus/value",
        "/disks/value",
        "/sample/processes/value",
        "/autostart/services/value",
        "/memory/modules/value",
    ] {
        assert!(
            json.pointer(p).is_some_and(serde_json::Value::is_array),
            "{p}"
        );
    }
    assert!(
        snap.collector
            .stage_timings
            .value
            .iter()
            .all(|t| t.status == StageStatus::Failed)
    );
}

#[test]
fn a_snapshot_with_every_stage_timed_out_matches_the_schema() {
    let mut fake = Fake::default();
    for s in ALL_STAGES {
        fake.hang.insert(s, Duration::from_secs(30));
    }
    let snap = collect(Arc::new(fake), &quick());
    let json = serde_json::to_value(&snap).expect("serialize");
    assert_eq!(errors(&json), Vec::<String>::new());
    assert_eq!(json["cpu"]["name"]["reason"], "timeout");
    assert_eq!(
        json["collector"]["stageTimings"]["value"][0]["status"],
        "timeout"
    );
}

#[test]
fn the_validator_rejects_contract_violations() {
    // Guards the guard: if these pass, the tests above prove nothing.
    let snap = collect(Arc::new(Fake::default()), &quick());
    let mut json = serde_json::to_value(&snap).expect("serialize");
    json["gpus"]["value"] = serde_json::Value::Null;
    json["autostart"]["startupEntries"]["value"][0]["location"] = "HKLM Run".into();
    json["sample"]["processes"]["value"][0]["startTime"] = "2026-11-08T10:00:00".into(); // no zone
    json["sample"]["processes"]["value"][0]["path"] = r"\Device\HarddiskVolume3\x.exe".into();
    json["cpu"]["name"]["reason"] = "slow".into();
    let errs = errors(&json);
    for needle in [
        "/gpus/value",
        "/location",
        "/startTime",
        "/path",
        "/cpu/name/reason",
    ] {
        assert!(
            errs.iter().any(|e| e.contains(needle)),
            "no error for {needle}: {errs:#?}"
        );
    }
}

#[test]
fn startup_locations_serialize_to_the_schema_labels() {
    let all = [
        (StartupLocation::HklmRun, "hklm_run"),
        (StartupLocation::HklmRunonce, "hklm_runonce"),
        (StartupLocation::HklmWow64Run, "hklm_wow64_run"),
        (StartupLocation::HklmWow64Runonce, "hklm_wow64_runonce"),
        (StartupLocation::HkcuRun, "hkcu_run"),
        (StartupLocation::HkcuRunonce, "hkcu_runonce"),
        (StartupLocation::HkcuWow64Run, "hkcu_wow64_run"),
        (StartupLocation::HkcuWow64Runonce, "hkcu_wow64_runonce"),
        (
            StartupLocation::StartupFolderCommon,
            "startup_folder_common",
        ),
        (StartupLocation::StartupFolderUser, "startup_folder_user"),
    ];
    let schema = schema();
    let labels = &schema["properties"]["autostart"]["properties"]["startupEntries"]["properties"]["value"]
        ["items"]["properties"]["location"]["anyOf"];
    let in_schema: Vec<&str> = labels
        .as_array()
        .expect("anyOf")
        .iter()
        .filter_map(|l| l["const"].as_str())
        .collect();
    assert_eq!(in_schema.len(), all.len());
    for (loc, label) in all {
        assert_eq!(serde_json::to_value(loc).expect("ser"), label);
        assert!(in_schema.contains(&label), "{label}");
    }
}
