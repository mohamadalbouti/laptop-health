# SpecFit — Notes for certification (Partner Center)

Draft for the "Notes for certification" field of the submission, and for the
justification Partner Center asks for the restricted capability
`runFullTrust` (Store policies 10.2.4 and 10.6, ADR 0019, ADR 0020, ADR 0022).

The text in the first section goes into Partner Center as it is. It is
written in English, for Microsoft's testers, and kept under 2,000
characters. The sections after it are a reference for the publisher. They
are not pasted.

---

## Text for Partner Center

> SpecFit is a hardware and resource diagnostics tool for Windows laptops. No
> account, sign-in, test data, or internet connection is needed: start the
> app and the first scan runs on its own (about 20 seconds).
>
> runFullTrust is needed because the app reads system information at
> standard user rights through Win32 APIs that a sandboxed (AppContainer)
> app cannot use: process enumeration with per-process memory, CPU and disk
> use; WMI (hardware, battery, storage); performance counters (PDH); the
> registry, Startup folders and the Task Scheduler (programs that start
> automatically); the TCP connection table; and offline signature checks of
> program files (WinVerifyTrust). It also runs Windows' own powercfg.exe
> once per scan for the battery report.
>
> Everything is read-only. The app installs no drivers and no NT services.
> It does not request elevation, does not inject into or read the memory of
> other processes, and does not change system settings. To tell whether a
> program's folder is writable by a standard user, it opens handles with
> write access and closes them without writing anything.
>
> No network: the app makes no network connections at all. There is no
> telemetry, no ads, and no updater; updates come only through the Store.
>
> The "Mining & stealth check" tab is triage of indicators worth review
> (for example, a program in a user-writable folder that is unsigned, or a
> connection to a port that mining pools often use). It is not malware
> detection, and the app makes no claim of protection. It never removes or
> changes anything.
>
> If the app is started with administrator rights ("Run as administrator"),
> it shows a message and closes by design: run it normally. If the WebView2
> Runtime is missing, it shows a message saying so.
>
> Languages: English and Arabic (right-to-left).

---

## Reference: what each part relies on

Checked against the code before submission. Update it if the collector
changes.

| What the app shows | APIs (standard user) | Source |
|---|---|---|
| Hardware, OS, battery, storage | WMI (`Win32_*`, `MSFT_*` read-only queries), DXGI, registry | `collector-standard/src/sources/hardware.rs` |
| Battery report | `powercfg.exe /batteryreport /xml` from System32. It writes a temporary file under the app's data folder, which is read and deleted at once | `sources/hardware.rs` (ADR 0003) |
| Program usage | `CreateToolhelp32Snapshot`, `OpenProcess` (query-limited), `GetProcessMemoryInfo`, `GetProcessTimes`, I/O counters, PDH | `ffi/process.rs`, `ffi/pdh.rs` |
| Running in background | Registry Run keys, Startup folders (shortcut targets read without `Resolve`), Task Scheduler COM, services (WMI `Win32_Service`) | `sources/startup.rs`, `ffi/shell.rs`, `ffi/tasks.rs`, `sources/hardware.rs` |
| Mining & stealth check | TCP table (`GetExtendedTcpTable`), `WinVerifyTrust` with no revocation check over the network, writable-handle test (opened, then closed, never written) | `ffi/tcp.rs`, `ffi/trust.rs`, `ffi/access.rs` (ADR 0012) |

What the package does **not** contain (`tools/lib/msix.ts`,
`FORBIDDEN_FILES`): `lh-elevated.exe`, `lh-unlock.exe`, and `lh-collect.exe`.
The only capability in the manifest is `runFullTrust`.

## Reference: if certification asks

- **"Why not a UWP/AppContainer app?"** Process enumeration with paths,
  usage figures from other processes, and the TCP table with owning
  processes are not available to AppContainer apps. These are the core of
  the product.
- **WACK "Blocked executables" (optional test, fails; overall result PASS).**
  It lists process-launch APIs and matches names in the file's bytes. Each
  reference in `laptop-health.exe` 1.0.0:
  - `CreateProcessW`: the Rust standard library. The packaged app uses it
    for one program, `powercfg.exe` from System32 (the battery report).
  - `ShellExecuteExW`: the Unlock code (ADR 0013). It starts only
    `lh-elevated.exe`, which is not in the package, so it is never reached.
  - `ShellExecuteW`: Tauri's own WebView2 error dialog, for its link.
  - `cmd.exe`, `\cmd.exe`: text inside the Rust standard library's support
    for batch files. The app runs no batch file.
  - `powershell.exe`: advice text shown to the user (`ui.sec.steps.parent`).
  - `cSI`, `ReG`: chance byte sequences in machine code, not names.
  - `cmd` alone: a three-letter match. The app does not start `cmd`.

  On Windows in S mode `powercfg.exe` may be blocked. The code then reports
  the battery capacity as unavailable and the rest of the scan goes on. This
  was read in the code, not run on an S mode device.
- **"The app closes right away."** It was started elevated. This is
  intended (ADR 0018). Ask for it to be run as a standard user.
- **Antivirus wording (policy 10.1.1):** the listing and the app say
  "indicators worth review". They never say "protection", "threat
  detected", or "removes". The limits of the check are part of the listing
  (`docs/store/listing.md`).
- **Privacy policy (10.5):** published on zinadsec.com from
  `docs/store/privacy-policy.md`. Contact: support@zinadsec.com.
