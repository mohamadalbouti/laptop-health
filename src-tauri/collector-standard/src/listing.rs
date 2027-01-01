//! Facts about the processes the collector could not open, from lists the
//! system gives a standard user (ADR 0030 §3). Pure.
//!
//! - Start time and CPU total: Win32_Process, guarded exactly like the
//!   elevated helper's answers (`elevation::merge`): same name, started
//!   before the sample ended, CPU total only within `MAX_CPU_SKEW`.
//! - The file a service is registered to run: Win32_Service. It is the
//!   registration, not the image read from the process, so it goes into
//!   `service_image_path` and never into `path`.
//!
//! `open_status` and `path_status` stay `needs_admin`. Nothing is judged.

#![forbid(unsafe_code)]

use crate::elevation::merge::{cpu_total, file_name, started_in_time, unique};
use crate::model::{OpenStatus, Process};
use std::collections::BTreeMap;
use std::time::Duration;

#[derive(Clone, Debug, PartialEq)]
pub struct ListedProcess {
    pub pid: u32,
    pub name: String,
    pub start_time: Option<String>,
    /// Kernel + user time. `None` also when Windows reported 0, which its
    /// documentation defines as "not available".
    pub cpu_time_total_ms: Option<f64>,
}

/// One running service and the existing local file its registration names.
#[derive(Clone, Debug, PartialEq)]
pub struct ServiceImage {
    pub pid: u32,
    pub path: Option<String>,
}

/// CONTRACT: the services are read before the processes. A process that
/// started before the sample ended and is still listed afterwards was then
/// alive when the service list named its pid: the pid was not reused.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Listed {
    pub services: Vec<ServiceImage>,
    pub processes: Vec<ListedProcess>,
}

/// A drive path that says where the file is: no `.` or `..` component, no
/// 8.3 name, no alternate stream, no forward slash. The engine compares
/// paths as text, so `C:\Windows\System32\..\..\x\svchost.exe` must not
/// read as a file in System32.
fn is_plain_path(p: &str) -> bool {
    let b = p.as_bytes();
    b.len() > 3
        && b[0].is_ascii_alphabetic()
        && &b[1..3] == br":\"
        && !p[3..].contains(['/', ':', '~'])
        && p[3..]
            .split('\\')
            .all(|c| !c.is_empty() && !c.ends_with(['.', ' ']))
}

/// The one file every service in this process is registered to run.
fn registered_image<'a>(images: &[&'a ServiceImage], name: &str) -> Option<&'a String> {
    let first = images.first()?.path.as_ref()?;
    let same = |i: &&ServiceImage| {
        i.path
            .as_ref()
            .is_some_and(|p| p.to_lowercase() == first.to_lowercase())
    };
    (images.iter().all(same)
        && is_plain_path(first)
        && file_name(first).to_lowercase() == name.to_lowercase())
    .then_some(first)
}

/// Fill the denied processes. `delay`: from the sample end to the answer.
pub fn merge(procs: &mut [Process], l: &Listed, sample_end: Option<&str>, delay: Duration) {
    let by_pid = unique(&l.processes, |f| f.pid);
    let mut services: BTreeMap<u32, Vec<&ServiceImage>> = BTreeMap::new();
    for s in &l.services {
        services.entry(s.pid).or_default().push(s);
    }
    for p in procs
        .iter_mut()
        .filter(|p| p.open_status == OpenStatus::NeedsAdmin)
    {
        let Some(f) = by_pid.get(&p.pid) else {
            continue;
        };
        // Without both times, this row may be another process that got the
        // pid after the sample: nothing is taken from it.
        let Some(start) = f.start_time.as_deref().filter(|_| sample_end.is_some()) else {
            continue;
        };
        if f.name.to_lowercase() != p.name.to_lowercase()
            || !started_in_time(Some(start), sample_end)
        {
            continue;
        }
        p.start_time = Some(start.to_owned());
        p.cpu_time_total_ms = cpu_total(Some(start), f.cpu_time_total_ms, sample_end, delay);
        if let Some(path) = services
            .get(&p.pid)
            .and_then(|i| registered_image(i, &p.name))
        {
            p.service_image_path = Some(path.clone());
            // Not read, which is not "no package".
            p.signature.package = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::elevation::merge::tests::denied;

    const END: &str = "2026-11-08T12:00:00.000Z";
    const SVC: &str = r"C:\Windows\System32\svchost.exe";

    fn row(pid: u32, name: &str) -> ListedProcess {
        ListedProcess {
            pid,
            name: name.into(),
            start_time: Some("2026-11-08T09:00:00.000Z".into()),
            cpu_time_total_ms: Some(1234.5),
        }
    }

    fn svc(pid: u32, path: Option<&str>) -> ServiceImage {
        ServiceImage {
            pid,
            path: path.map(str::to_owned),
        }
    }

    fn run(name: &str, l: Listed, end: Option<&str>, delay_s: u64) -> Process {
        let mut p = vec![denied(10, name)];
        merge(&mut p, &l, end, Duration::from_secs(delay_s));
        p.remove(0)
    }

    #[test]
    fn a_denied_service_gets_times_and_its_registered_file_but_no_path() {
        let l = Listed {
            services: vec![svc(10, Some(SVC)), svc(10, Some(&SVC.to_uppercase()))],
            processes: vec![row(10, "svchost.exe")],
        };
        let p = run("SvcHost.exe", l, Some(END), 3);
        assert_eq!(p.start_time.as_deref(), Some("2026-11-08T09:00:00.000Z"));
        assert_eq!(p.cpu_time_total_ms, Some(1234.5));
        assert_eq!(p.service_image_path.as_deref(), Some(SVC));
        assert_eq!(p.described_file().map(String::as_str), Some(SVC));
        assert_eq!(p.path, None);
        assert_eq!(p.open_status, OpenStatus::NeedsAdmin);
        assert_eq!(p.signature.package, None);
    }

    #[test]
    fn an_opened_process_is_never_touched() {
        let mut p = vec![denied(10, "svchost.exe")];
        p[0].open_status = OpenStatus::Ok;
        let before = p.clone();
        let l = Listed {
            services: vec![svc(10, Some(SVC))],
            processes: vec![row(10, "svchost.exe")],
        };
        merge(&mut p, &l, Some(END), Duration::ZERO);
        assert_eq!(p, before);
    }

    #[test]
    fn a_reused_pid_gives_nothing() {
        let untouched = denied(10, "a.exe");
        let with = |r: ListedProcess| Listed {
            services: vec![svc(10, Some(r"C:\x\a.exe"))],
            processes: vec![r],
        };
        let mut late = row(10, "a.exe");
        late.start_time = Some("2026-11-08T12:00:00.001Z".into());
        let mut unknown = row(10, "a.exe");
        unknown.start_time = None;
        for l in [with(row(10, "b.exe")), with(late), with(unknown)] {
            assert_eq!(run("a.exe", l, Some(END), 0), untouched);
        }
        // No usable sample time, or no process row at all.
        assert_eq!(run("a.exe", with(row(10, "a.exe")), None, 0), untouched);
        let only_service = Listed {
            services: vec![svc(10, Some(r"C:\x\a.exe"))],
            processes: vec![],
        };
        assert_eq!(run("a.exe", only_service, Some(END), 0), untouched);
    }

    #[test]
    fn a_late_cpu_total_stays_null_and_the_start_time_stands() {
        let l = Listed {
            services: vec![],
            processes: vec![row(10, "a.exe")],
        };
        let p = run("a.exe", l, Some(END), 217); // 2% of 3 h is 216 s
        assert_eq!(p.cpu_time_total_ms, None);
        assert!(p.start_time.is_some());
    }

    #[test]
    fn a_registration_that_does_not_name_one_plain_file_is_refused() {
        for paths in [
            vec![Some(r"C:\x\other.exe")],
            vec![Some(r"C:\x\svc.exe"), Some(r"C:\y\svc.exe")],
            vec![Some(r"C:\x\svc.exe"), None],
            vec![None],
            vec![Some(r"C:\Windows\System32\..\..\x\svc.exe")],
            vec![Some(r"C:\Windows\.\svc.exe")],
            vec![Some(r"C:\PROGRA~1\svc.exe")],
            vec![Some(r"C:\Windows/svc.exe")],
            vec![Some(r"C:\Windows\System32\a.txt:x\svc.exe")],
            vec![Some(r"\\server\share\svc.exe")],
            vec![Some(r"\\?\C:\x\svc.exe")],
            vec![Some("svc.exe")],
        ] {
            let l = Listed {
                services: paths.iter().map(|p| svc(10, *p)).collect(),
                processes: vec![row(10, "svc.exe")],
            };
            let p = run("svc.exe", l, Some(END), 0);
            assert_eq!(p.service_image_path, None, "{paths:?}");
            assert!(p.start_time.is_some());
            assert_eq!(p.signature.package, Some(None));
        }
    }
}
