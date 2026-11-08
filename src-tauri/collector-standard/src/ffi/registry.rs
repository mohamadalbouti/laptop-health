//! APIs: RegOpenKeyExW (KEY_READ | KEY_WOW64_64KEY), RegEnumKeyExW,
//! RegEnumValueW, RegQueryValueExW, RegCloseKey.
//!
//! Read-only. Data is returned raw: REG_EXPAND_SZ is not expanded, so a
//! command shows exactly what is registered.

use super::OsError;
use windows::Win32::Foundation::{ERROR_NO_MORE_ITEMS, ERROR_SUCCESS};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY, REG_BINARY, REG_DWORD,
    REG_EXPAND_SZ, REG_QWORD, REG_SZ, REG_VALUE_TYPE, RegCloseKey, RegEnumKeyExW, RegEnumValueW,
    RegOpenKeyExW, RegQueryValueExW,
};
use windows::core::{HSTRING, PWSTR};

#[derive(Clone, Copy, Debug)]
pub enum Root {
    LocalMachine,
    CurrentUser,
}

#[derive(Clone, Debug, PartialEq)]
pub enum RegValue {
    Str(String),
    Qword(u64),
    Dword(u32),
    Binary(Vec<u8>),
    Other,
}

impl RegValue {
    pub fn as_str(&self) -> Option<&str> {
        match self {
            RegValue::Str(s) => Some(s),
            _ => None,
        }
    }

    /// An 8-byte quantity stored as REG_QWORD or as REG_BINARY (drivers do
    /// both for HardwareInformation.qwMemorySize), or a REG_DWORD.
    pub fn as_u64(&self) -> Option<u64> {
        match self {
            RegValue::Qword(v) => Some(*v),
            RegValue::Dword(v) => Some(u64::from(*v)),
            RegValue::Binary(b) if b.len() == 8 => {
                Some(u64::from_le_bytes(b[..8].try_into().ok()?))
            }
            RegValue::Binary(b) if b.len() == 4 => {
                Some(u64::from(u32::from_le_bytes(b[..4].try_into().ok()?)))
            }
            _ => None,
        }
    }
}

pub struct Key(HKEY);

impl Drop for Key {
    fn drop(&mut self) {
        // SAFETY: closes a key opened by RegOpenKeyExW, once.
        unsafe {
            let _ = RegCloseKey(self.0);
        }
    }
}

pub fn open(root: Root, path: &str) -> Result<Key, OsError> {
    let base = match root {
        Root::LocalMachine => HKEY_LOCAL_MACHINE,
        Root::CurrentUser => HKEY_CURRENT_USER,
    };
    let mut h = HKEY::default();
    // SAFETY: predefined root, owned HSTRING, valid out pointer.
    let rc = unsafe {
        RegOpenKeyExW(
            base,
            &HSTRING::from(path),
            Some(0),
            KEY_READ | KEY_WOW64_64KEY,
            &mut h,
        )
    };
    if rc != ERROR_SUCCESS {
        return Err(OsError::from_win32(rc.0));
    }
    Ok(Key(h))
}

fn decode(ty: REG_VALUE_TYPE, data: &[u8]) -> RegValue {
    match ty {
        REG_SZ | REG_EXPAND_SZ => {
            let units: Vec<u16> = data
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect();
            RegValue::Str(crate::parse::from_wide(&units))
        }
        REG_QWORD if data.len() >= 8 => {
            RegValue::Qword(u64::from_le_bytes(data[..8].try_into().unwrap_or([0; 8])))
        }
        REG_DWORD if data.len() >= 4 => {
            RegValue::Dword(u32::from_le_bytes(data[..4].try_into().unwrap_or([0; 4])))
        }
        REG_BINARY => RegValue::Binary(data.to_vec()),
        _ => RegValue::Other,
    }
}

impl Key {
    pub fn subkeys(&self) -> Vec<String> {
        let mut out = Vec::new();
        for i in 0..10_000u32 {
            let mut buf = [0u16; 256];
            let mut len = buf.len() as u32;
            // SAFETY: `buf` holds `len` u16s; optional outputs are None.
            let rc = unsafe {
                RegEnumKeyExW(
                    self.0,
                    i,
                    Some(PWSTR(buf.as_mut_ptr())),
                    &mut len,
                    None,
                    None,
                    None,
                    None,
                )
            };
            if rc == ERROR_NO_MORE_ITEMS || rc != ERROR_SUCCESS {
                break;
            }
            out.push(String::from_utf16_lossy(
                &buf[..(len as usize).min(buf.len())],
            ));
        }
        out
    }

    /// Every value as (name, data). Values larger than 64 KiB are skipped.
    pub fn values(&self) -> Vec<(String, RegValue)> {
        let mut out = Vec::new();
        for i in 0..10_000u32 {
            let mut name = vec![0u16; 16_384];
            let mut name_len = name.len() as u32;
            let mut data = vec![0u8; 65_536];
            let mut data_len = data.len() as u32;
            let mut ty = 0u32;
            // SAFETY: both buffers hold the lengths passed; the API updates
            // the lengths to what it wrote.
            let rc = unsafe {
                RegEnumValueW(
                    self.0,
                    i,
                    Some(PWSTR(name.as_mut_ptr())),
                    &mut name_len,
                    None,
                    Some(&mut ty),
                    Some(data.as_mut_ptr()),
                    Some(&mut data_len),
                )
            };
            if rc == ERROR_NO_MORE_ITEMS {
                break;
            }
            if rc != ERROR_SUCCESS {
                continue; // e.g. ERROR_MORE_DATA for an oversized value
            }
            let n = String::from_utf16_lossy(&name[..(name_len as usize).min(name.len())]);
            out.push((
                n,
                decode(
                    REG_VALUE_TYPE(ty),
                    &data[..(data_len as usize).min(data.len())],
                ),
            ));
        }
        out
    }

    pub fn get(&self, value: &str) -> Option<RegValue> {
        let mut data = vec![0u8; 65_536];
        let mut len = data.len() as u32;
        let mut ty = REG_VALUE_TYPE(0);
        // SAFETY: `data` holds `len` bytes; valid out pointers.
        let rc = unsafe {
            RegQueryValueExW(
                self.0,
                &HSTRING::from(value),
                None,
                Some(&mut ty),
                Some(data.as_mut_ptr()),
                Some(&mut len),
            )
        };
        (rc == ERROR_SUCCESS).then(|| decode(ty, &data[..(len as usize).min(data.len())]))
    }
}

#[cfg(test)]
mod tests {
    use super::RegValue;

    #[test]
    fn qw_memory_size_as_binary_or_qword() {
        assert_eq!(
            RegValue::Binary(4_294_967_296u64.to_le_bytes().to_vec()).as_u64(),
            Some(4_294_967_296)
        );
        assert_eq!(RegValue::Qword(1 << 31).as_u64(), Some(1 << 31));
        assert_eq!(
            RegValue::Binary(536_870_912u32.to_le_bytes().to_vec()).as_u64(),
            Some(536_870_912)
        );
        assert_eq!(RegValue::Binary(vec![1, 2, 3]).as_u64(), None);
        assert_eq!(RegValue::Str("8".into()).as_u64(), None);
    }
}
