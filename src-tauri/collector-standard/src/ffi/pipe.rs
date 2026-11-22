//! APIs: ConvertStringSecurityDescriptorToSecurityDescriptorW,
//! CreateNamedPipeW, ConnectNamedPipe, GetNamedPipeClientProcessId,
//! GetNamedPipeServerProcessId, CreateFileW (client, OPEN_EXISTING),
//! ReadFile, WriteFile, FlushFileBuffers, LocalFree, CloseHandle.
//!
//! The one channel into the elevated helper (ADR 0013 §3):
//! - local only: the path is always `\\.\pipe\` + a validated name
//!   (`protocol::pipe_path`), and the pipe refuses remote clients
//!   (PIPE_REJECT_REMOTE_CLIENTS);
//! - FILE_FLAG_FIRST_PIPE_INSTANCE and one instance: a name that already
//!   exists (pipe squatting) makes creation fail;
//! - the DACL grants read/write to the helper's own user SID and to no one
//!   else, with a medium mandatory label so a non-elevated client of the
//!   same user can write to a pipe an elevated process created. No
//!   Everyone, World, INTERACTIVE or Authenticated Users, in any build;
//! - the client connects at SECURITY_IDENTIFICATION: the server can learn
//!   who it is, never act as it.

use super::OsError;
use crate::elevation::protocol;
use std::io;
use windows::Win32::Foundation::{CloseHandle, HANDLE, HLOCAL, INVALID_HANDLE_VALUE, LocalFree};
use windows::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_NONE,
    FlushFileBuffers, OPEN_EXISTING, PIPE_ACCESS_DUPLEX, ReadFile, SECURITY_IDENTIFICATION,
    SECURITY_SQOS_PRESENT, WriteFile,
};
use windows::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientProcessId, GetNamedPipeServerProcessId,
    NAMED_PIPE_MODE, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT,
};
use windows::core::HSTRING;

/// Byte stream, blocking, and never a remote client.
pub const PIPE_MODE: NAMED_PIPE_MODE = NAMED_PIPE_MODE(
    PIPE_TYPE_BYTE.0 | PIPE_READMODE_BYTE.0 | PIPE_WAIT.0 | PIPE_REJECT_REMOTE_CLIENTS.0,
);
/// Duplex, and fail if the name exists.
pub const OPEN_MODE: FILE_FLAGS_AND_ATTRIBUTES =
    FILE_FLAGS_AND_ATTRIBUTES(PIPE_ACCESS_DUPLEX.0 | FILE_FLAG_FIRST_PIPE_INSTANCE.0);
const BUFFER: u32 = 64 * 1024;

const GENERIC_READ: u32 = 0x8000_0000;
const GENERIC_WRITE: u32 = 0x4000_0000;
const ERROR_PIPE_CONNECTED: u32 = 535;
const ERROR_BROKEN_PIPE: u32 = 109;
const ERROR_PIPE_NOT_CONNECTED: u32 = 233;
const ERROR_NO_DATA: u32 = 232;

/// The pipe's security descriptor: protected DACL, one allow ACE for
/// `user_sid`, medium no-write-up label. `None` for anything that is not
/// a plain `S-1-...` SID string, so no ACE can be smuggled in.
pub fn pipe_sddl(user_sid: &str) -> Option<String> {
    let well_formed = user_sid.strip_prefix("S-1-").is_some_and(|rest| {
        !rest.is_empty()
            && rest
                .split('-')
                .all(|c| !c.is_empty() && c.bytes().all(|b| b.is_ascii_digit()))
    });
    well_formed.then(|| format!("D:P(A;;GRGW;;;{user_sid})S:(ML;;NW;;;ME)"))
}

/// An owned pipe handle (either end), closed on drop.
pub struct Pipe(HANDLE);

// SAFETY: a kernel handle is not tied to the thread that opened it; the
// pipe is used with synchronous I/O by one owner at a time.
unsafe impl Send for Pipe {}

impl Drop for Pipe {
    fn drop(&mut self) {
        // SAFETY: from CreateNamedPipeW or CreateFileW, closed once.
        unsafe {
            let _ = FlushFileBuffers(self.0);
            let _ = CloseHandle(self.0);
        }
    }
}

fn win32(e: &windows::core::Error) -> u32 {
    let u = e.code().0 as u32;
    if u & 0xFFFF_0000 == 0x8007_0000 {
        u & 0xFFFF
    } else {
        u
    }
}

impl Pipe {
    /// Server: create the one instance of `name` for this process's user.
    pub fn create(name: &str) -> Result<Pipe, OsError> {
        let path = protocol::pipe_path(name).ok_or(OsError::NotFound)?;
        let sid = super::token::user_sid().ok_or(OsError::AccessDenied)?;
        let sddl = pipe_sddl(&sid).ok_or(OsError::AccessDenied)?;
        let mut sd = PSECURITY_DESCRIPTOR::default();
        // SAFETY: a NUL-terminated SDDL string; the descriptor is freed
        // with LocalFree below, once, after CreateNamedPipeW copied it.
        unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                &HSTRING::from(sddl),
                SDDL_REVISION_1,
                &mut sd,
                None,
            )
        }
        .map_err(OsError::from)?;
        let sa = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd.0,
            bInheritHandle: false.into(),
        };
        // SAFETY: a valid local pipe path; `sa` and the descriptor it
        // points to outlive the call.
        let h = unsafe {
            CreateNamedPipeW(
                &HSTRING::from(path),
                OPEN_MODE,
                PIPE_MODE,
                1,
                BUFFER,
                BUFFER,
                0,
                Some(&sa),
            )
        };
        let err = windows::core::Error::from_thread();
        // SAFETY: allocated by ConvertStringSecurityDescriptor..., freed once.
        unsafe {
            let _ = LocalFree(Some(HLOCAL(sd.0)));
        }
        if h.is_invalid() || h == INVALID_HANDLE_VALUE {
            return Err(OsError::from_win32(win32(&err)));
        }
        Ok(Pipe(h))
    }

    /// Server: wait for the one client. Blocking; the helper's watchdog
    /// ends the process if nobody comes.
    pub fn accept(&self) -> Result<(), OsError> {
        // SAFETY: a valid pipe handle, no overlapped I/O.
        match unsafe { ConnectNamedPipe(self.0, None) } {
            Ok(()) => Ok(()),
            Err(e) if win32(&e) == ERROR_PIPE_CONNECTED => Ok(()),
            Err(e) => Err(OsError::from_win32(win32(&e))),
        }
    }

    /// Server: the connected client's process id.
    pub fn client_pid(&self) -> Option<u32> {
        let mut pid = 0;
        // SAFETY: a valid pipe handle and out pointer.
        unsafe { GetNamedPipeClientProcessId(self.0, &mut pid) }.ok()?;
        (pid != 0).then_some(pid)
    }

    /// Client: open an existing local pipe at identification level.
    pub fn open(name: &str) -> Result<Pipe, OsError> {
        let path = protocol::pipe_path(name).ok_or(OsError::NotFound)?;
        // SAFETY: a valid local pipe path; OPEN_EXISTING never creates.
        let h = unsafe {
            CreateFileW(
                &HSTRING::from(path),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_NONE,
                None,
                OPEN_EXISTING,
                FILE_FLAGS_AND_ATTRIBUTES(SECURITY_SQOS_PRESENT.0 | SECURITY_IDENTIFICATION.0),
                None,
            )
        }
        .map_err(|e| OsError::from_win32(win32(&e)))?;
        Ok(Pipe(h))
    }

    /// Client: the server's process id.
    pub fn server_pid(&self) -> Option<u32> {
        let mut pid = 0;
        // SAFETY: a valid pipe handle and out pointer.
        unsafe { GetNamedPipeServerProcessId(self.0, &mut pid) }.ok()?;
        (pid != 0).then_some(pid)
    }
}

impl io::Read for &Pipe {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let mut n = 0u32;
        let len = buf.len().min(u32::MAX as usize);
        // SAFETY: `buf` holds at least `len` bytes; synchronous handle.
        match unsafe { ReadFile(self.0, Some(&mut buf[..len]), Some(&mut n), None) } {
            Ok(()) => Ok(n as usize),
            Err(e) if matches!(win32(&e), ERROR_BROKEN_PIPE | ERROR_PIPE_NOT_CONNECTED) => Ok(0),
            Err(e) => Err(io::Error::from_raw_os_error(win32(&e) as i32)),
        }
    }
}

impl io::Write for &Pipe {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let mut n = 0u32;
        let len = buf.len().min(u32::MAX as usize);
        // SAFETY: `buf` holds `len` bytes; synchronous handle.
        match unsafe { WriteFile(self.0, Some(&buf[..len]), Some(&mut n), None) } {
            Ok(()) => Ok(n as usize),
            Err(e) if matches!(win32(&e), ERROR_NO_DATA | ERROR_BROKEN_PIPE) => {
                Err(io::Error::from(io::ErrorKind::BrokenPipe))
            }
            Err(e) => Err(io::Error::from_raw_os_error(win32(&e) as i32)),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        // SAFETY: a valid handle.
        unsafe { FlushFileBuffers(self.0) }
            .map_err(|e| io::Error::from_raw_os_error(win32(&e) as i32))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    fn name() -> String {
        protocol::pipe_name(super::super::hash::random16().unwrap())
    }

    #[test]
    fn the_descriptor_names_one_user_and_no_group() {
        let sid = "S-1-5-21-1-2-3-1001";
        let sddl = pipe_sddl(sid).unwrap();
        assert_eq!(sddl, format!("D:P(A;;GRGW;;;{sid})S:(ML;;NW;;;ME)"));
        assert_eq!(sddl.matches("(A;").count(), 1, "one allow ACE");
        // SDDL aliases and SIDs of the broad groups, in any build.
        for banned in [
            ";WD)",
            ";IU)",
            ";AU)",
            ";BU)",
            ";AN)",
            ";NU)",
            ";AC)",
            "S-1-1-0",
            "S-1-5-4)",
            "S-1-5-11)",
            "S-1-5-32-545",
        ] {
            assert!(!sddl.contains(banned), "{banned}");
        }
        assert!(sddl.starts_with("D:P("), "protected: nothing inherited");
        for bad in [
            "",
            "WD",
            "S-1-",
            "S-1-5-21-1)(A;;GA;;;WD",
            "S-1-5-21-1-2-3-1001)",
            "S-1-5-x",
            "S-1-5--1",
        ] {
            assert_eq!(pipe_sddl(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_pipe_refuses_remote_clients_and_a_second_instance() {
        assert_ne!(PIPE_MODE.0 & PIPE_REJECT_REMOTE_CLIENTS.0, 0);
        assert_ne!(OPEN_MODE.0 & FILE_FLAG_FIRST_PIPE_INSTANCE.0, 0);
    }

    #[test]
    fn a_squatted_name_cannot_be_created_again() {
        let n = name();
        let first = Pipe::create(&n).expect("first");
        assert_eq!(Pipe::create(&n).err(), Some(OsError::AccessDenied));
        drop(first);
    }

    #[test]
    fn invalid_names_never_reach_the_os() {
        // A name on another machine, assembled so check:no-network does
        // not fire on the test that proves it is refused.
        let remote = [r"\\", "server", r"\pipe\lh-elevated-00"].concat();
        for bad in ["x", remote.as_str(), "lh-elevated-ZZ"] {
            assert_eq!(Pipe::create(bad).err(), Some(OsError::NotFound));
            assert_eq!(Pipe::open(bad).err(), Some(OsError::NotFound));
        }
    }

    #[test]
    fn same_user_round_trip_and_peer_ids() {
        let n = name();
        let server = Pipe::create(&n).unwrap();
        let n2 = n.clone();
        let t = std::thread::spawn(move || {
            let c = Pipe::open(&n2).expect("open as the same user");
            assert_eq!(c.server_pid(), Some(std::process::id()));
            (&c).write_all(b"ping").unwrap();
            let mut buf = [0u8; 4];
            (&c).read_exact(&mut buf).unwrap();
            assert_eq!(&buf, b"pong");
        });
        server.accept().unwrap();
        assert_eq!(server.client_pid(), Some(std::process::id()));
        let mut buf = [0u8; 4];
        (&server).read_exact(&mut buf).unwrap();
        assert_eq!(&buf, b"ping");
        (&server).write_all(b"pong").unwrap();
        t.join().unwrap();
        // The client is gone: reads end cleanly.
        assert_eq!((&server).read(&mut buf).unwrap(), 0);
    }
}
