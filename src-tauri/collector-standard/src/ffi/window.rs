//! APIs: EnumWindows, IsWindowVisible, GetWindowThreadProcessId.
//!
//! The set of pids owning at least one visible top-level window (schema
//! `Process.hasVisibleWindow`). No window text or class is read.

use std::collections::BTreeSet;
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowThreadProcessId, IsWindowVisible,
};
use windows::core::BOOL;

unsafe extern "system" fn on_window(hwnd: HWND, lparam: LPARAM) -> BOOL {
    // SAFETY: lparam is the &mut BTreeSet passed by `visible_window_pids`,
    // alive for the whole EnumWindows call, used from this thread only.
    let set = unsafe { &mut *(lparam.0 as *mut BTreeSet<u32>) };
    // SAFETY: hwnd comes from EnumWindows; both calls only read.
    unsafe {
        if IsWindowVisible(hwnd).as_bool() {
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid != 0 {
                set.insert(pid);
            }
        }
    }
    BOOL(1) // continue
}

pub fn visible_window_pids() -> Option<BTreeSet<u32>> {
    let mut set = BTreeSet::new();
    // SAFETY: the callback casts lparam back to this set, which outlives
    // the synchronous EnumWindows call.
    let ok = unsafe {
        EnumWindows(
            Some(on_window),
            LPARAM(&mut set as *mut BTreeSet<u32> as isize),
        )
    }
    .is_ok();
    ok.then_some(set)
}
