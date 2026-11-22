//! "Could a standard user replace this program, or plant a file next to
//! it?" (ADR 0009, ADR 0013 §6), as a plan of targets and rights, and the
//! verdict on the system's answers. Pure: `ffi::authz` asks the system
//! (AuthzAccessCheck) for the rights each subject holds on each target;
//! this module decides which targets matter and which rights are fatal.
//!
//! An unreadable security descriptor is a refusal, never "could not
//! check, so go on".

#![forbid(unsafe_code)]

// Access masks (winnt.h). On a directory FILE_ADD_FILE = FILE_WRITE_DATA
// and FILE_ADD_SUBDIRECTORY = FILE_APPEND_DATA.
pub const FILE_WRITE_DATA: u32 = 0x0002;
pub const FILE_APPEND_DATA: u32 = 0x0004;
pub const FILE_ADD_FILE: u32 = 0x0002;
pub const FILE_ADD_SUBDIRECTORY: u32 = 0x0004;
pub const FILE_DELETE_CHILD: u32 = 0x0040;
pub const DELETE: u32 = 0x0001_0000;
pub const WRITE_DAC: u32 = 0x0004_0000;
pub const WRITE_OWNER: u32 = 0x0008_0000;

/// The executable: overwrite, append, delete, or take control of it.
pub const EXE_RIGHTS: u32 = FILE_WRITE_DATA | FILE_APPEND_DATA | DELETE | WRITE_DAC | WRITE_OWNER;
/// Its folder: plant a file or folder, delete a child, delete or take
/// control of the folder.
pub const FOLDER_RIGHTS: u32 =
    FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY | FILE_DELETE_CHILD | DELETE | WRITE_DAC | WRITE_OWNER;
/// Every folder above it, to the root: whoever holds one of these can swap
/// the whole subtree. DELETE is here too (a stricter reading of ADR 0013
/// §6, recorded in its addendum): renaming a folder needs DELETE on it.
pub const ANCESTOR_RIGHTS: u32 = FILE_DELETE_CHILD | DELETE | WRITE_DAC | WRITE_OWNER;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Executable,
    Folder,
    Ancestor,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Target {
    pub path: String,
    pub role: Role,
    pub rights: u32,
}

/// The targets for an executable path, the exe first and the drive root
/// last. `None` when the path is not a local-drive Win32 path (`X:\...`).
pub fn targets(exe: &str) -> Option<Vec<Target>> {
    let b = exe.as_bytes();
    if b.len() < 4 || !b[0].is_ascii_alphabetic() || b[1] != b':' || b[2] != b'\\' {
        return None;
    }
    // Relative or empty components would make "the folder above" a lie.
    if exe.contains(['/', '\0'])
        || exe
            .split('\\')
            .skip(1)
            .any(|c| c.is_empty() || c == "." || c == "..")
    {
        return None;
    }
    let mut out = vec![Target {
        path: exe.to_owned(),
        role: Role::Executable,
        rights: EXE_RIGHTS,
    }];
    let mut cur = exe;
    let mut role = Role::Folder;
    while let Some(parent) = parent_of(cur) {
        out.push(Target {
            path: parent.to_owned(),
            role,
            rights: if role == Role::Folder {
                FOLDER_RIGHTS
            } else {
                ANCESTOR_RIGHTS
            },
        });
        role = Role::Ancestor;
        cur = parent;
    }
    Some(out)
}

/// `C:\a\b` -> `C:\a`, `C:\a` -> `C:\`, `C:\` -> none.
fn parent_of(path: &str) -> Option<&str> {
    if path.len() <= 3 {
        return None;
    }
    let i = path.rfind('\\')?;
    Some(if i == 2 { &path[..3] } else { &path[..i] })
}

/// Why the location is refused.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Unsafe {
    /// A standard-user subject holds `rights` (a subset of the target's
    /// fatal rights) on `path`.
    Writable { path: String, rights: u32 },
    /// The security descriptor of `path` could not be read or evaluated.
    Unreadable { path: String },
    /// The path is not a local-drive path the plan can walk.
    NotLocal,
}

/// The verdict. `granted(target)` is the union of the rights every
/// standard-user subject holds on the target, or `Err` when the system
/// could not answer. The first problem found, exe first, is returned.
pub fn verdict(
    exe: &str,
    mut granted: impl FnMut(&Target) -> Result<u32, ()>,
) -> Result<(), Unsafe> {
    let plan = targets(exe).ok_or(Unsafe::NotLocal)?;
    for t in &plan {
        match granted(t) {
            Err(()) => {
                return Err(Unsafe::Unreadable {
                    path: t.path.clone(),
                });
            }
            Ok(mask) if mask & t.rights != 0 => {
                return Err(Unsafe::Writable {
                    path: t.path.clone(),
                    rights: mask & t.rights,
                });
            }
            Ok(_) => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_plan_walks_to_the_root() {
        let t = targets(r"C:\Program Files\LH\lh-elevated.exe").unwrap();
        let got: Vec<(&str, Role, u32)> = t
            .iter()
            .map(|t| (t.path.as_str(), t.role, t.rights))
            .collect();
        assert_eq!(
            got,
            vec![
                (
                    r"C:\Program Files\LH\lh-elevated.exe",
                    Role::Executable,
                    EXE_RIGHTS
                ),
                (r"C:\Program Files\LH", Role::Folder, FOLDER_RIGHTS),
                (r"C:\Program Files", Role::Ancestor, ANCESTOR_RIGHTS),
                (r"C:\", Role::Ancestor, ANCESTOR_RIGHTS),
            ]
        );
        let t = targets(r"D:\x.exe").unwrap();
        assert_eq!(t.len(), 2);
        assert_eq!(t[1].path, r"D:\");
        assert_eq!(t[1].role, Role::Folder);
    }

    #[test]
    fn paths_the_plan_cannot_walk_are_refused() {
        for p in [
            r"\\server\share\lh-elevated.exe",
            r"\\?\C:\x\lh-elevated.exe",
            r"C:x.exe",
            "lh-elevated.exe",
            r"C:\a\..\b\x.exe",
            r"C:\a\.\x.exe",
            r"C:\a\\x.exe",
            "C:/a/x.exe",
            r"C:\",
        ] {
            assert_eq!(targets(p), None, "{p}");
            assert_eq!(verdict(p, |_| Ok(0)), Err(Unsafe::NotLocal), "{p}");
        }
    }

    #[test]
    fn the_rights_are_the_ones_adr_0013_lists() {
        assert_eq!(EXE_RIGHTS, 0x000D_0006);
        assert_eq!(FOLDER_RIGHTS, 0x000D_0046);
        assert_eq!(ANCESTOR_RIGHTS, 0x000D_0040);
        // Reading and listing are never fatal.
        const FILE_READ_DATA: u32 = 0x1;
        const FILE_EXECUTE: u32 = 0x20;
        const READ_CONTROL: u32 = 0x0002_0000;
        const SYNCHRONIZE: u32 = 0x0010_0000;
        for r in [EXE_RIGHTS, FOLDER_RIGHTS, ANCESTOR_RIGHTS] {
            assert_eq!(
                r & (FILE_READ_DATA | FILE_EXECUTE | READ_CONTROL | SYNCHRONIZE),
                0
            );
        }
    }

    #[test]
    fn verdicts() {
        let exe = r"C:\Program Files\LH\lh-elevated.exe";
        let read_only = 0x0012_00A9; // FILE_GENERIC_READ | FILE_EXECUTE
        assert_eq!(verdict(exe, |_| Ok(read_only)), Ok(()));
        // Downloads: the user may add files to the folder.
        assert_eq!(
            verdict(exe, |t| Ok(if t.role == Role::Folder {
                FILE_ADD_FILE | read_only
            } else {
                read_only
            })),
            Err(Unsafe::Writable {
                path: r"C:\Program Files\LH".into(),
                rights: FILE_ADD_FILE
            })
        );
        // C:\ lets Authenticated Users create folders: harmless above the
        // install folder, fatal as the install folder itself.
        assert_eq!(
            verdict(exe, |t| Ok(if t.path == r"C:\" {
                FILE_ADD_SUBDIRECTORY
            } else {
                0
            })),
            Ok(())
        );
        assert!(
            verdict(r"C:\x.exe", |t| Ok(if t.path == r"C:\" {
                FILE_ADD_SUBDIRECTORY
            } else {
                0
            }))
            .is_err()
        );
        // Control over any ancestor swaps the subtree.
        assert_eq!(
            verdict(exe, |t| Ok(if t.path == r"C:\Program Files" {
                WRITE_DAC
            } else {
                0
            })),
            Err(Unsafe::Writable {
                path: r"C:\Program Files".into(),
                rights: WRITE_DAC
            })
        );
        // No answer is a refusal.
        assert_eq!(
            verdict(exe, |t| if t.role == Role::Ancestor {
                Err(())
            } else {
                Ok(0)
            }),
            Err(Unsafe::Unreadable {
                path: r"C:\Program Files".into()
            })
        );
    }
}
