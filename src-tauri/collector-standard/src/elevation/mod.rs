//! The elevated helper's contract with its client (ADR 0013).
//!
//! `lh-elevated` is the most dangerous piece of the project: a process
//! with administrator rights that answers a pipe. Everything that decides
//! what it accepts lives here, pure and tested without a pipe:
//!
//! - `protocol`: the fixed command set, the framing and its limits, the
//!   pipe name and the helper's one command-line argument;
//! - `peer`: who is on the other end, judged on injected facts;
//! - `location`: "could a standard user replace this exe", as a plan of
//!   targets and rights (the system evaluates the ACLs, `ffi::authz`);
//! - `merge`: the helper's answers into the snapshot, only where the
//!   collector was denied;
//! - `dev_peer`: the development-only peer check. It exists in debug
//!   builds only, and CI proves on the built binary that it is absent
//!   from release (tools/check-dev-fallback.ts).
//!
//! `verify` and `client` (Windows only) gather the facts through `ffi`
//! and drive the protocol.

#![forbid(unsafe_code)]

#[cfg(windows)]
pub mod client;
#[cfg(debug_assertions)]
pub mod dev_peer;
pub mod location;
pub mod merge;
pub mod peer;
pub mod protocol;
#[cfg(windows)]
pub mod verify;
