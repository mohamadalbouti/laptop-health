//! APIs: SHGetKnownFolderPath (Startup, CommonStartup, LocalAppData),
//! CoTaskMemFree, CoCreateInstance(ShellLink), IPersistFile::Load
//! (STGM_READ), IShellLinkW::GetPath (SLGP_RAWPATH), GetArguments.
//!
//! Shortcuts are only read: IShellLinkW::Resolve is never called (it can
//! search the disk and touch the network to find a moved target).

use super::OsError;
use crate::parse::from_wide;
use std::path::PathBuf;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree, IPersistFile, STGM_READ,
};
use windows::Win32::UI::Shell::{
    FOLDERID_CommonStartup, FOLDERID_LocalAppData, FOLDERID_Startup, IShellLinkW, KF_FLAG_DEFAULT,
    SHGetKnownFolderPath, SLGP_RAWPATH, ShellLink,
};
use windows::core::{GUID, HSTRING, Interface};

#[derive(Clone, Copy, Debug)]
pub enum Folder {
    UserStartup,
    CommonStartup,
    LocalAppData,
}

pub fn known_folder(f: Folder) -> Result<PathBuf, OsError> {
    let id: &GUID = match f {
        Folder::UserStartup => &FOLDERID_Startup,
        Folder::CommonStartup => &FOLDERID_CommonStartup,
        Folder::LocalAppData => &FOLDERID_LocalAppData,
    };
    // SAFETY: valid GUID pointer; the returned string is freed with
    // CoTaskMemFree after copying.
    unsafe {
        let p = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None)?;
        let s = String::from_utf16_lossy(p.as_wide());
        CoTaskMemFree(Some(p.0 as *const _));
        Ok(PathBuf::from(s))
    }
}

/// Target path and arguments of a .lnk file, unexpanded. COM must be
/// initialized on this thread.
pub fn shortcut_target(lnk: &str) -> Result<(String, String), OsError> {
    // SAFETY: owned COM pointers; the buffers hold the lengths their
    // slices declare; Load opens the file read-only.
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        let file: IPersistFile = link.cast()?;
        file.Load(&HSTRING::from(lnk), STGM_READ)?;
        let mut path = vec![0u16; 1024];
        link.GetPath(&mut path, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32)?;
        let mut args = vec![0u16; 4096];
        link.GetArguments(&mut args)?;
        Ok((from_wide(&path), from_wide(&args)))
    }
}
