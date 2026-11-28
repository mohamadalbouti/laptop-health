//! APIs: ShellExecuteExW (verb "runas", SEE_MASK_NOCLOSEPROCESS |
//! SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI), GetProcessId,
//! QueryFullProcessImageNameW (via `process`), WaitForSingleObject,
//! GetExitCodeProcess, CloseHandle.
//!
//! Starting the helper elevated, once (ADR 0002, ADR 0013 §3). The client
//! keeps the process handle for the helper's whole life: while it is
//! open, the helper's pid cannot be reused, so "the pipe server is the
//! process I launched" stays a true statement.
//!
//! The file is an absolute path the caller built from its own folder; the
//! parameters are `--pipe <validated name>`. No shell string is built
//! from anything else.

use super::OsError;
use crate::elevation::protocol;
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{GetExitCodeProcess, GetProcessId, WaitForSingleObject};
use windows::Win32::UI::Shell::{
    SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
    ShellExecuteExW,
};
use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;
use windows::core::{HSTRING, PCWSTR, w};

const ERROR_CANCELLED: u32 = 1223;

#[derive(Debug, PartialEq, Eq)]
pub enum LaunchError {
    /// The user declined the UAC prompt.
    Declined,
    /// The path or the pipe name is not acceptable.
    BadArguments,
    Failed(OsError),
}

/// A process this program started, by handle.
pub struct Launched(HANDLE);

impl Drop for Launched {
    fn drop(&mut self) {
        // SAFETY: a process handle owned here, closed once.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

impl Launched {
    pub fn pid(&self) -> u32 {
        // SAFETY: a valid process handle.
        unsafe { GetProcessId(self.0) }
    }

    pub fn image_path(&self) -> Result<String, OsError> {
        super::process::image_path_of(self.0)
    }

    /// The exit code once the process has ended, waiting up to `ms`.
    pub fn wait(&self, ms: u32) -> Option<u32> {
        // SAFETY: a valid process handle (SYNCHRONIZE: we created it).
        if unsafe { WaitForSingleObject(self.0, ms) } != WAIT_OBJECT_0 {
            return None;
        }
        let mut code = 0u32;
        // SAFETY: a valid handle and out pointer.
        unsafe { GetExitCodeProcess(self.0, &mut code) }.ok()?;
        Some(code)
    }

    /// Take ownership of a child started without elevation (development
    /// and tests: `lh-unlock --direct`, integration tests).
    pub fn adopt(child: std::process::Child) -> Launched {
        use std::os::windows::io::IntoRawHandle;
        Launched(HANDLE(child.into_raw_handle()))
    }
}

/// Start `exe --pipe <pipe_name>` elevated. Blocks while the UAC prompt
/// is shown.
pub fn run_elevated(exe: &str, pipe_name: &str) -> Result<Launched, LaunchError> {
    if !protocol::is_valid_pipe_name(pipe_name)
        || !super::sys::is_local_file_path(exe)
        || exe.contains('"')
    {
        return Err(LaunchError::BadArguments);
    }
    let file = HSTRING::from(exe);
    let params = HSTRING::from(format!("--pipe {pipe_name}"));
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
        lpVerb: w!("runas"),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(params.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    // SAFETY: `info` and the strings it points to outlive the call; the
    // returned process handle is owned by `Launched`.
    match unsafe { ShellExecuteExW(&mut info) } {
        Ok(()) if !info.hProcess.is_invalid() => Ok(Launched(info.hProcess)),
        Ok(()) => Err(LaunchError::Failed(OsError::NotFound)),
        Err(e) => {
            let code = e.code().0 as u32 & 0xFFFF;
            if code == ERROR_CANCELLED {
                Err(LaunchError::Declined)
            } else {
                Err(LaunchError::Failed(OsError::from(e)))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bad_arguments_never_reach_the_shell() {
        let name = protocol::pipe_name([1; 16]);
        for (exe, pipe) in [
            (r"C:\x\lh-elevated.exe", "lh-elevated-zz"),
            (r"\\server\share\lh-elevated.exe", name.as_str()),
            (r#"C:\x\a.exe" --other"#, name.as_str()),
            ("lh-elevated.exe", name.as_str()),
        ] {
            assert_eq!(
                run_elevated(exe, pipe).err(),
                Some(LaunchError::BadArguments),
                "{exe} {pipe}"
            );
        }
    }

    #[test]
    fn an_adopted_child_reports_pid_image_and_exit_code() {
        let sys = super::super::sys::system_dir().unwrap();
        let exe = format!(r"{sys}\whoami.exe");
        let child = std::process::Command::new(&exe)
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id();
        let l = Launched::adopt(child);
        assert_eq!(l.pid(), pid);
        assert!(l.image_path().unwrap().eq_ignore_ascii_case(&exe));
        assert_eq!(l.wait(10_000), Some(0));
    }
}
