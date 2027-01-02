//! APIs: CreateFileW(OPEN_EXISTING, no access), DeviceIoControl
//! (IOCTL_STORAGE_QUERY_PROPERTY and IOCTL_DISK_GET_DRIVE_GEOMETRY_EX
//! only), CloseHandle.
//!
//! The NVMe health log of a physical drive, unelevated (ADR 0030 §2).
//!
//! - The device is opened with desired access 0: the handle can query
//!   device properties but cannot read or write the disk.
//! - The path is built from a number; no text from the system or a caller
//!   enters it.
//! - The bus-type query asks for the fixed head of the descriptor only, so
//!   the vendor, product and serial number strings are never returned.

use super::OsError;
use crate::parse::{DriveLog, NVME_HEALTH_LOG_BYTES, NvmeHealth, nvme_health};
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows::Win32::System::IO::DeviceIoControl;
use windows::core::HSTRING;

/// winioctl.h; FILE_ANY_ACCESS, a query.
const IOCTL_STORAGE_QUERY_PROPERTY: u32 = 0x002D_1400;
/// winioctl.h; FILE_ANY_ACCESS, a query.
const IOCTL_DISK_GET_DRIVE_GEOMETRY_EX: u32 = 0x0007_00A0;
const STORAGE_DEVICE_PROPERTY: u32 = 0;
const STORAGE_DEVICE_PROTOCOL_SPECIFIC_PROPERTY: u32 = 50;
const PROTOCOL_TYPE_NVME: u32 = 3;
const NVME_DATA_TYPE_LOG_PAGE: u32 = 2;
const NVME_LOG_PAGE_HEALTH_INFO: u32 = 2;
const BUS_TYPE_NVME: u32 = 17;

/// STORAGE_DEVICE_DESCRIPTOR up to and including BusType.
const DESCRIPTOR_HEAD: usize = 32;
/// Version and Size of STORAGE_PROTOCOL_DATA_DESCRIPTOR (and PropertyId and
/// QueryType of the query, the same 8 bytes).
const HEAD: usize = 8;
/// STORAGE_PROTOCOL_SPECIFIC_DATA: ten DWORDs.
const PROTOCOL_DATA: usize = 40;

struct Handle(HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: the handle came from CreateFileW and is closed once.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

fn dword(b: &[u8], at: usize) -> u32 {
    b.get(at..at + 4)
        .and_then(|s| s.try_into().ok())
        .map_or(0, u32::from_le_bytes)
}

fn put(b: &mut [u8], at: usize, v: u32) {
    b[at..at + 4].copy_from_slice(&v.to_le_bytes());
}

/// One query. Returns how many bytes of `out` were filled.
fn query(h: &Handle, code: u32, ask: &[u8], out: &mut [u8]) -> Result<usize, OsError> {
    let mut returned = 0u32;
    // SAFETY: both buffers are valid for the lengths passed and outlive the
    // synchronous call; `returned` is a valid out pointer.
    unsafe {
        DeviceIoControl(
            h.0,
            code,
            (!ask.is_empty()).then_some(ask.as_ptr().cast()),
            ask.len() as u32,
            Some(out.as_mut_ptr().cast()),
            out.len() as u32,
            Some(&mut returned),
            None,
        )
    }?;
    Ok((returned as usize).min(out.len()))
}

/// The size and health log of `\\.\PhysicalDrive<number>`.
pub fn read(number: u32) -> Result<DriveLog, OsError> {
    let path = HSTRING::from(format!(r"\\.\PhysicalDrive{number}"));
    // SAFETY: a valid NUL-terminated path that outlives the call; access 0,
    // no security attributes, no template. OPEN_EXISTING never creates.
    let h = Handle(unsafe {
        CreateFileW(
            &path,
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            None,
            OPEN_EXISTING,
            FILE_FLAGS_AND_ATTRIBUTES(0),
            None,
        )
    }?);
    Ok(DriveLog {
        size_bytes: size(&h)?,
        health: health(&h)?,
    })
}

/// DISK_GEOMETRY_EX.DiskSize, after the 24-byte DISK_GEOMETRY. The
/// partition and BIOS details that follow it are not looked at.
fn size(h: &Handle) -> Result<f64, OsError> {
    let mut out = [0u8; 256];
    let n = query(h, IOCTL_DISK_GET_DRIVE_GEOMETRY_EX, &[], &mut out)?;
    out[..n]
        .get(24..32)
        .and_then(|b| b.try_into().ok())
        .map(|b| i64::from_le_bytes(b) as f64)
        .filter(|s| *s > 0.0)
        .ok_or(OsError::Other(0))
}

/// `Ok(None)`: the drive is not NVMe, or its driver answered without data.
fn health(h: &Handle) -> Result<Option<NvmeHealth>, OsError> {
    // STORAGE_PROPERTY_QUERY, PropertyStandardQuery.
    let mut ask = [0u8; 12];
    put(&mut ask, 0, STORAGE_DEVICE_PROPERTY);
    let mut head = [0u8; DESCRIPTOR_HEAD];
    let n = query(h, IOCTL_STORAGE_QUERY_PROPERTY, &ask, &mut head)?;
    if n < DESCRIPTOR_HEAD || dword(&head, 28) != BUS_TYPE_NVME {
        return Ok(None);
    }

    let mut buf = [0u8; HEAD + PROTOCOL_DATA + NVME_HEALTH_LOG_BYTES];
    put(&mut buf, 0, STORAGE_DEVICE_PROTOCOL_SPECIFIC_PROPERTY);
    put(&mut buf, HEAD, PROTOCOL_TYPE_NVME);
    put(&mut buf, HEAD + 4, NVME_DATA_TYPE_LOG_PAGE);
    put(&mut buf, HEAD + 8, NVME_LOG_PAGE_HEALTH_INFO);
    put(&mut buf, HEAD + 16, PROTOCOL_DATA as u32); // ProtocolDataOffset
    put(&mut buf, HEAD + 20, NVME_HEALTH_LOG_BYTES as u32); // ProtocolDataLength
    let ask = buf;
    buf.fill(0);
    let n = query(h, IOCTL_STORAGE_QUERY_PROPERTY, &ask, &mut buf)?;
    // The driver says where the log is, relative to the protocol data.
    let (at, len) = (
        HEAD.saturating_add(dword(&buf, HEAD + 16) as usize),
        dword(&buf, HEAD + 20) as usize,
    );
    if at < HEAD + PROTOCOL_DATA || len < NVME_HEALTH_LOG_BYTES {
        return Ok(None);
    }
    Ok(buf[..n].get(at..).and_then(nvme_health))
}
