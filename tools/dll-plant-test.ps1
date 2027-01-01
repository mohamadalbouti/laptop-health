# DLL planting test (security-review.md §3.2, SPEC-SECURITY §4, ADR 0009).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\dll-plant-test.ps1
#
# Needs the release build (npm run tauri -- build; cargo build --release --bins
# in src-tauri for the helper and lh-collect). For each binary it:
#   - copies the binary into its own folder under %TEMP%\specfit-dll-plant\;
#   - puts tools\dll-plant\probe.rs (built here with rustc) next to it under
#     every name in $Names below;
#   - starts it, waits, then stops it;
#   - FAILS if any planted copy ran (a hit file), or if the binary did not
#     run as it should ($Expect below): a loader error such as 0xC0000139
#     means the loader mapped a planted copy that lacks the real exports.
#   - A positive control first proves the probe writes when loaded.
# laptop-health.exe opens its window for 10 seconds; nothing else is shown.
# -Only / -Binary narrow the run, to find which name a failure comes from.
# Everything it creates is under %TEMP%\specfit-dll-plant and is deleted at
# the end. Run as a standard user; the elevated case loads DLLs the same way
# (SetDefaultDllDirectories and /DEPENDENTLOADFLAG do not depend on rights),
# and an elevated app refuses to start anyway (ADR 0018).

[CmdletBinding()]
param(
    [int]$Seconds = 40,
    # Plant only these names (to find which one a failure comes from).
    [string[]]$Only,
    [string[]]$Binary
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$root = Split-Path -Parent $PSScriptRoot
$release = Join-Path $root 'src-tauri\target\release'
$work = Join-Path $env:TEMP 'specfit-dll-plant'
$probe = Join-Path $work 'probe.dll'

# Every non-KnownDLL the binaries import, and DLLs commonly loaded at run
# time by name (WebView2, theming, WMI, crypto, shell).
$Names = @(
    'authz.dll', 'bcrypt.dll', 'comctl32.dll', 'dwmapi.dll', 'dxgi.dll', 'iphlpapi.dll',
    'msimg32.dll', 'pdh.dll', 'tbs.dll', 'version.dll', 'wintrust.dll', 'wtsapi32.dll', 'crypt32.dll',
    'WebView2Loader.dll', 'uxtheme.dll', 'cryptbase.dll', 'cryptsp.dll', 'rsaenh.dll',
    'profapi.dll', 'propsys.dll', 'dbghelp.dll', 'dbgcore.dll', 'winhttp.dll', 'wininet.dll',
    'wbemcomn.dll', 'fastprox.dll', 'wbemprox.dll', 'wldp.dll', 'userenv.dll', 'textshaping.dll',
    'd3d11.dll', 'd3dcompiler_47.dll', 'windows.storage.dll', 'secur32.dll', 'sspicli.dll',
    'winmm.dll', 'ntmarta.dll', 'netapi32.dll', 'mpr.dll', 'dcomp.dll', 'powrprof.dll',
    'devobj.dll', 'cfgmgr32.dll', 'setupapi.dll', 'wevtapi.dll', 'tdh.dll', 'mscms.dll',
    # Imports OF the System32 DLLs above that are not KnownDLLs: the loader
    # resolves those with the default search order, app folder first.
    # sspicli.dll (via wtsapi32.dll) was loaded from the app folder until
    # wtsapi32 was delay-loaded (build.rs, security-review.md §3.2).
    'sspicli.dll', 'msvcp_win.dll', 'win32u.dll', 'kernelbase.dll', 'sechost.dll', 'rpcrt4.dll',
    'msvcrt.dll', 'gdi32full.dll', 'ucrtbase.dll'
)
$Binaries = @('laptop-health.exe', 'lh-collect.exe', 'lh-elevated.exe')
if ($Only) { $Names = $Only }
if ($Binary) { $Binaries = $Binary }
# What a clean run looks like, per binary: proof it got past loading and
# did its work, so a run that died early can never pass as "none loaded".
#   alive  : still running at the deadline (the window is up)
#   output : exited 0 and wrote a snapshot on stdout
#   reached: exited with one of its own small exit codes (the helper,
#            started without its argument, refuses with BAD_ARGS)
$Expect = @{ 'laptop-health.exe' = 'alive'; 'lh-collect.exe' = 'output'; 'lh-elevated.exe' = 'reached' }

if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
New-Item -ItemType Directory -Path $work | Out-Null
& rustc --edition 2021 -C opt-level=1 -o $probe (Join-Path $PSScriptRoot 'dll-plant\probe.rs')
if ($LASTEXITCODE -ne 0) { throw 'rustc failed to build the probe' }

# Positive control: the probe really writes when loaded by name.
$control = Join-Path $work 'control'
New-Item -ItemType Directory -Path $control | Out-Null
$env:SPECFIT_DLL_PROBE_DIR = $control
Add-Type -Namespace SpecFitProbe -Name K -MemberDefinition '[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern System.IntPtr LoadLibraryW(string p);'
[void][SpecFitProbe.K]::LoadLibraryW($probe)
if (-not (Get-ChildItem -LiteralPath $control -Filter 'hit-*.txt')) { throw 'control failed: the probe did not write when loaded; the test would prove nothing' }
Write-Host 'control: the probe writes when loaded (ok)'

$failed = $false
foreach ($bin in $Binaries) {
    $src = Join-Path $release $bin
    if (-not (Test-Path -LiteralPath $src)) { Write-Host "$bin : MISSING ($src)" -ForegroundColor Red; $failed = $true; continue }
    $dir = Join-Path $work ([IO.Path]::GetFileNameWithoutExtension($bin))
    $hits = Join-Path $dir '_hits'
    New-Item -ItemType Directory -Path $hits -Force | Out-Null
    Copy-Item -LiteralPath $src -Destination $dir
    foreach ($n in $Names) { Copy-Item -LiteralPath $probe -Destination (Join-Path $dir $n) }
    $env:SPECFIT_DLL_PROBE_DIR = $hits
    $p = Start-Process -FilePath (Join-Path $dir $bin) -WorkingDirectory $dir -PassThru `
        -RedirectStandardOutput (Join-Path $dir '_out.txt') -RedirectStandardError (Join-Path $dir '_err.txt')
    # Touch the handle now: without it Windows PowerShell loses the exit code.
    $null = $p.Handle
    $wait = if ($Expect[$bin] -eq 'alive') { 10 } else { $Seconds }
    $exited = $p.WaitForExit($wait * 1000)
    if (-not $exited) { Stop-Process -Id $p.Id -Force; $p.WaitForExit() }
    $code = if ($exited) { [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$p.ExitCode), 0) } else { $null }
    $outLen = (Get-Item -LiteralPath (Join-Path $dir '_out.txt')).Length
    $hit = @(Get-ChildItem -LiteralPath $hits -Filter 'hit-*.txt')
    $state = if ($exited) { 'exited 0x{0:X8}' -f $code } else { "still running after $wait s, stopped" }
    $state += "; stdout $outLen bytes"
    $ran = switch ($Expect[$bin]) {
        'alive'   { -not $exited }
        'output'  { $exited -and $code -eq 0 -and $outLen -gt 1000 }
        'reached' { $exited -and $code -lt 0x100 }
    }
    if ($hit.Count -gt 0) {
        $failed = $true
        Write-Host ("{0} : FAIL, a planted DLL ran ({1})" -f $bin, $state) -ForegroundColor Red
    } elseif (-not $ran) {
        # 0xC0000139 / 0xC0000135 / 0xC000007B here mean the loader mapped a
        # planted copy (it lacks the real exports): planted, just not run.
        $failed = $true
        Write-Host ("{0} : FAIL, did not run as expected ({1}, expected {2})" -f $bin, $state, $Expect[$bin]) -ForegroundColor Red
    } else {
        Write-Host ("{0} : ok ({1}; {2} planted names, none loaded)" -f $bin, $state, $Names.Count)
    }
}
Remove-Item Env:SPECFIT_DLL_PROBE_DIR
Start-Sleep -Milliseconds 500
try { Remove-Item -LiteralPath $work -Recurse -Force } catch { Write-Host "note: could not delete $work (probe still loaded in this shell); delete it later." }
if ($failed) { exit 1 }
Write-Host 'dll-plant: PASS'
