//! APIs: PdhOpenQueryW, PdhAddEnglishCounterW, PdhCollectQueryData,
//! PdhGetFormattedCounterValue, PdhGetFormattedCounterArrayW,
//! PdhCloseQuery.
//!
//! Local performance counters, read twice (start and end of the sample
//! window) because rate counters need two samples. English counter paths,
//! so a localized Windows works too. Values are not capped at 100
//! (PDH_FMT_NOCAP100): the GPU indicator sums engines (schema contract).

use super::OsError;
use crate::parse::from_wide;
use windows::Win32::System::Performance::{
    PDH_FMT, PDH_FMT_COUNTERVALUE, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_HCOUNTER,
    PDH_HQUERY, PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData,
    PdhGetFormattedCounterArrayW, PdhGetFormattedCounterValue,
};
use windows::core::{HSTRING, PCWSTR};

const PDH_MORE_DATA: u32 = 0x8000_07D2;
/// Not exported by the windows crate (pdh.h: PDH_FMT_NOCAP100).
const PDH_FMT_NOCAP100: u32 = 0x0000_8000;
const PDH_CSTATUS_VALID_DATA: u32 = 0;
const PDH_CSTATUS_NEW_DATA: u32 = 1;

fn fmt() -> PDH_FMT {
    PDH_FMT(PDH_FMT_DOUBLE.0 | PDH_FMT_NOCAP100)
}

pub struct Query {
    h: PDH_HQUERY,
}

#[derive(Clone, Copy, Debug)]
pub struct Counter(PDH_HCOUNTER);

// SAFETY: PDH query and counter handles are opaque and PDH is thread-safe
// for distinct queries; each Query is used by one stage thread at a time.
unsafe impl Send for Query {}
unsafe impl Send for Counter {}

impl Query {
    pub fn open() -> Result<Self, OsError> {
        let mut h = PDH_HQUERY::default();
        // SAFETY: real-time data source (null), valid out pointer.
        let rc = unsafe {
            windows::Win32::System::Performance::PdhOpenQueryW(PCWSTR::null(), 0, &mut h)
        };
        if rc != 0 {
            return Err(OsError::Other(rc as i32));
        }
        Ok(Self { h })
    }

    /// Add a counter by its English path. Fails (e.g. PDH_CSTATUS_NO_OBJECT)
    /// when the object does not exist on this machine.
    pub fn add(&self, path: &str) -> Result<Counter, OsError> {
        let mut c = PDH_HCOUNTER::default();
        // SAFETY: valid query handle, owned HSTRING, valid out pointer.
        let rc = unsafe { PdhAddEnglishCounterW(self.h, &HSTRING::from(path), 0, &mut c) };
        if rc != 0 {
            return Err(OsError::Other(rc as i32));
        }
        Ok(Counter(c))
    }

    pub fn collect(&self) -> Result<(), OsError> {
        // SAFETY: valid query handle.
        let rc = unsafe { PdhCollectQueryData(self.h) };
        if rc != 0 {
            return Err(OsError::Other(rc as i32));
        }
        Ok(())
    }

    /// A single-instance counter value.
    pub fn value(&self, c: Counter) -> Option<f64> {
        let mut v = PDH_FMT_COUNTERVALUE::default();
        // SAFETY: valid counter handle and out pointer.
        let rc = unsafe { PdhGetFormattedCounterValue(c.0, fmt(), None, &mut v) };
        // SAFETY: doubleValue is the member PDH_FMT_DOUBLE fills.
        let x = unsafe { v.Anonymous.doubleValue };
        (rc == 0
            && matches!(v.CStatus, PDH_CSTATUS_VALID_DATA | PDH_CSTATUS_NEW_DATA)
            && x.is_finite())
        .then_some(x)
    }

    /// Every instance of a wildcard counter: (instance name, value).
    pub fn array(&self, c: Counter) -> Result<Vec<(String, f64)>, OsError> {
        for _ in 0..4 {
            let (mut bytes, mut count) = (0u32, 0u32);
            // SAFETY: size query with no buffer.
            let rc =
                unsafe { PdhGetFormattedCounterArrayW(c.0, fmt(), &mut bytes, &mut count, None) };
            if rc != PDH_MORE_DATA {
                return if rc == 0 {
                    Ok(Vec::new())
                } else {
                    Err(OsError::Other(rc as i32))
                };
            }
            // u64 storage keeps the items (pointer + f64) aligned.
            let mut buf = vec![0u64; (bytes as usize).div_ceil(8)];
            let mut bytes2 = (buf.len() * 8) as u32;
            // SAFETY: `buf` holds `bytes2` bytes, 8-aligned; PDH writes
            // the item array followed by the name strings it points to.
            let rc = unsafe {
                PdhGetFormattedCounterArrayW(
                    c.0,
                    fmt(),
                    &mut bytes2,
                    &mut count,
                    Some(buf.as_mut_ptr().cast()),
                )
            };
            if rc == PDH_MORE_DATA {
                continue; // instances appeared between the two calls
            }
            if rc != 0 {
                return Err(OsError::Other(rc as i32));
            }
            let n = (count as usize).min(buf.len() * 8 / size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>());
            // SAFETY: PDH wrote `count` items at the start of `buf`.
            let items = unsafe {
                std::slice::from_raw_parts(buf.as_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>(), n)
            };
            let mut out = Vec::with_capacity(n);
            for it in items {
                if !matches!(
                    it.FmtValue.CStatus,
                    PDH_CSTATUS_VALID_DATA | PDH_CSTATUS_NEW_DATA
                ) || it.szName.is_null()
                {
                    continue;
                }
                // SAFETY: szName points to a NUL-terminated string inside `buf`.
                let name = unsafe { from_wide(it.szName.as_wide()) };
                // SAFETY: doubleValue is the member PDH_FMT_DOUBLE fills.
                let v = unsafe { it.FmtValue.Anonymous.doubleValue };
                if v.is_finite() {
                    out.push((name, v));
                }
            }
            return Ok(out);
        }
        Err(OsError::Other(PDH_MORE_DATA as i32))
    }
}

impl Drop for Query {
    fn drop(&mut self) {
        // SAFETY: closes the query opened in `open`, once.
        unsafe {
            PdhCloseQuery(self.h);
        }
    }
}
