//! laptop-health standard Windows collector (ADR 0011).
//!
//! Reads raw facts at user privilege and returns them in the shape of
//! `schema/snapshot.json`. It never judges: codes stay codes, and every
//! classification happens in the TypeScript engine.
//!
//! Layout:
//! - `model`, `parse`, `stage`, `collect`, `listing`: safe, platform-independent;
//!   `#![forbid(unsafe_code)]` in each.
//! - `ffi`: the only place `unsafe` is allowed; each file names the Win32
//!   APIs it calls.
//! - `sources`: safe code that turns FFI results into contract fields.

pub mod collect;
pub mod elevation;
pub mod listing;
pub mod model;
pub mod parse;
pub mod stage;
pub mod targets;

/// The app's folder under `%LOCALAPPDATA%`: prefs, history, and the
/// collector's short-lived `tmp\` (ADR 0017 §1, ADR 0018 §3). One name for
/// the app and `lh-collect`.
pub const DATA_FOLDER: &str = "SpecFit";

#[cfg(test)]
mod schema_tests;

#[cfg(windows)]
pub mod ffi;
#[cfg(windows)]
pub mod sources;
