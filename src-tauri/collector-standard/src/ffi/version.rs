//! APIs: GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW.
//!
//! Company and description from an executable's version resource on disk.
//! This reads the file, never the running process's memory.

use windows::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
use windows::core::HSTRING;

/// Read a string from a version block. `block` must be a buffer filled by
/// GetFileVersionInfoW.
fn query_string(block: &[u8], sub: &str) -> Option<String> {
    let mut ptr: *mut core::ffi::c_void = std::ptr::null_mut();
    let mut len = 0u32;
    // SAFETY: `block` is a complete version block; VerQueryValueW returns a
    // pointer into it and the length in characters (including the NUL).
    let ok = unsafe {
        VerQueryValueW(
            block.as_ptr().cast(),
            &HSTRING::from(sub),
            &mut ptr,
            &mut len,
        )
    }
    .as_bool();
    if !ok || ptr.is_null() || len == 0 {
        return None;
    }
    let start = ptr as usize;
    let base = block.as_ptr() as usize;
    let max_units = (base + block.len()).saturating_sub(start) / 2;
    let n = (len as usize).min(max_units);
    // SAFETY: the pointer is inside `block` (checked range), u16-aligned
    // as the format requires, and `n` units fit before the end of `block`.
    let s = unsafe { std::slice::from_raw_parts(ptr as *const u16, n) };
    let s = crate::parse::from_wide(s).trim().to_owned();
    (!s.is_empty()).then_some(s)
}

/// (CompanyName, FileDescription), each None when absent.
pub fn company_and_description(path: &str) -> (Option<String>, Option<String>) {
    let p = HSTRING::from(path);
    // SAFETY: owned HSTRING; size query only.
    let size = unsafe { GetFileVersionInfoSizeW(&p, None) };
    if size == 0 || size > 16 * 1024 * 1024 {
        return (None, None);
    }
    let mut block = vec![0u8; size as usize];
    // SAFETY: `block` holds `size` bytes.
    if unsafe { GetFileVersionInfoW(&p, None, size, block.as_mut_ptr().cast()) }.is_err() {
        return (None, None);
    }
    // Language/code page pairs; fall back to the common English ones.
    let mut langs: Vec<String> = Vec::new();
    let mut ptr: *mut core::ffi::c_void = std::ptr::null_mut();
    let mut len = 0u32;
    // SAFETY: as in query_string; the translation table is an array of
    // (u16 language, u16 code page) pairs inside `block`.
    if unsafe {
        VerQueryValueW(
            block.as_ptr().cast(),
            &HSTRING::from(r"\VarFileInfo\Translation"),
            &mut ptr,
            &mut len,
        )
    }
    .as_bool()
        && !ptr.is_null()
    {
        let base = block.as_ptr() as usize;
        let avail = (base + block.len()).saturating_sub(ptr as usize);
        let pairs = (len as usize).min(avail) / 4;
        // SAFETY: `pairs` u16 pairs fit inside `block` from `ptr`.
        let words = unsafe { std::slice::from_raw_parts(ptr as *const u16, pairs * 2) };
        for pair in words.chunks_exact(2).take(4) {
            langs.push(format!("{:04x}{:04x}", pair[0], pair[1]));
        }
    }
    langs.extend([
        "040904b0".to_owned(),
        "040904e4".to_owned(),
        "000004b0".to_owned(),
    ]);
    let get = |key: &str| {
        langs
            .iter()
            .find_map(|l| query_string(&block, &format!(r"\StringFileInfo\{l}\{key}")))
    };
    (get("CompanyName"), get("FileDescription"))
}
