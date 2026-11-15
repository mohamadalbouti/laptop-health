//! APIs: CreateDXGIFactory1, IDXGIFactory1::EnumAdapters1,
//! IDXGIAdapter1::GetDesc1.
//!
//! Every adapter DXGI enumerates, the Microsoft Basic Render Driver
//! included (schema contract on `gpus`).

use super::OsError;
use crate::parse::from_wide;
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, DXGI_ERROR_NOT_FOUND, IDXGIFactory1};

#[derive(Clone, Debug)]
pub struct Adapter {
    pub description: String,
    pub vendor_id: u32,
    pub dedicated_video_memory: u64,
    pub shared_system_memory: u64,
}

pub fn adapters() -> Result<Vec<Adapter>, OsError> {
    // SAFETY: returns an owned COM pointer.
    let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1() }?;
    let mut out = Vec::new();
    for i in 0..64u32 {
        // SAFETY: index only; owned COM pointer returned.
        let adapter = match unsafe { factory.EnumAdapters1(i) } {
            Ok(a) => a,
            Err(e) if e.code() == DXGI_ERROR_NOT_FOUND => break,
            Err(e) => return Err(e.into()),
        };
        // SAFETY: returns the descriptor by value.
        let d = unsafe { adapter.GetDesc1() }?;
        out.push(Adapter {
            description: from_wide(&d.Description),
            vendor_id: d.VendorId,
            dedicated_video_memory: d.DedicatedVideoMemory as u64,
            shared_system_memory: d.SharedSystemMemory as u64,
        });
    }
    Ok(out)
}
