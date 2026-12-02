# Injection probe on the real window (security-review.md §3.3, SPEC-SECURITY
# §5, ADR 0019 §9). Run it yourself, as a standard user, and read it first.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\injection-probe.ps1
#
# What it does, and nothing else:
#   1. Prints the exact names it is about to create, and the manual cleanup
#      commands in case it stops half way.
#   2. Adds ONE value under HKCU\Software\Microsoft\Windows\CurrentVersion\Run
#      (your account only, no administrator rights). Its NAME holds
#      <script>, <img onerror>, and U+202E (right-to-left override). Its
#      COMMAND points to a path that cannot exist (Windows paths cannot hold
#      < or >), so nothing runs if you sign in again before cleanup.
#   3. Copies C:\Windows\System32\waitfor.exe to a temporary folder under a
#      name that holds U+202E, and starts it: it waits for a local signal
#      that never comes, for at most 10 minutes, then exits. No network.
#   4. Waits for you: open SpecFit, look at the tabs named below, press Enter.
#   5. Removes both, then checks and prints that both are gone.
#
# What to look for in SpecFit (tabs "Running in the background" and
# "Mining & stealth check", "Program usage"):
#   - the names appear as plain text, with the < > characters visible;
#   - no alert box, no image icon, no change of layout or styling;
#   - the U+202E name does not flip the text around it (it shows as written,
#     or with a visible mark), and the hidden-character indicator lists it.
#
# -Cleanup: only step 5 (for a run that stopped half way).

[CmdletBinding()]
param([switch]$Cleanup)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if ((New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host 'Run this as a standard user (not "Run as administrator"): it must write YOUR HKCU.' -ForegroundColor Red
    exit 1
}

$rlo = [string][char]0x202E
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$valueName = 'SpecFit-probe <script>alert(1)</script><img src=x onerror=alert(2)> ' + $rlo + 'gpj.exe'
$valueData = '"C:\SpecFit-probe\<b>not-a-path</b>.exe" --x "<script>alert(3)</script>"'
$dir = Join-Path $env:TEMP 'SpecFit-probe'
$exeName = 'SpecFit-probe-' + $rlo + 'gpj.exe'
$exePath = Join-Path $dir $exeName

function Show-Name([string]$label, [string]$s) {
    # Print with U+202E spelled out, so the console shows what is there.
    Write-Host ("  {0}: {1}" -f $label, $s.Replace($rlo, '<U+202E>'))
}

function Show-State {
    $v = (Get-ItemProperty -Path $runKey -ErrorAction SilentlyContinue).PSObject.Properties |
        Where-Object { $_.Name -like 'SpecFit-probe*' }
    if ($v) { foreach ($p in $v) { Show-Name 'Run value PRESENT' $p.Name } } else { Write-Host '  Run value: none' }
    $procs = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'SpecFit-probe*' }
    if ($procs) { foreach ($p in $procs) { Show-Name ("process PRESENT pid {0}" -f $p.Id) $p.ProcessName } } else { Write-Host '  process: none' }
    if (Test-Path -LiteralPath $dir) { Write-Host "  folder PRESENT: $dir" } else { Write-Host '  folder: none' }
}

function Remove-Probe {
    Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'SpecFit-probe*' } |
        Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500
    $props = (Get-ItemProperty -Path $runKey -ErrorAction SilentlyContinue).PSObject.Properties |
        Where-Object { $_.Name -like 'SpecFit-probe*' }
    foreach ($p in $props) { Remove-ItemProperty -Path $runKey -Name $p.Name }
    if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force }
}

Write-Host 'Manual cleanup, if this script stops half way (normal PowerShell):' -ForegroundColor Yellow
Write-Host '  Get-Process | Where-Object { $_.ProcessName -like ''SpecFit-probe*'' } | Stop-Process -Force'
Write-Host '  $k = ''HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'''
Write-Host '  (Get-ItemProperty $k).PSObject.Properties | Where-Object { $_.Name -like ''SpecFit-probe*'' } | ForEach-Object { Remove-ItemProperty $k -Name $_.Name }'
Write-Host '  Remove-Item -LiteralPath "$env:TEMP\SpecFit-probe" -Recurse -Force'
Write-Host '  or: powershell -NoProfile -ExecutionPolicy Bypass -File tools\injection-probe.ps1 -Cleanup'
Write-Host ''

if ($Cleanup) {
    Write-Host 'Before cleanup:'; Show-State
    Remove-Probe
    Write-Host 'After cleanup:'; Show-State
    exit 0
}

Write-Host 'About to create:'
Show-Name 'Run value name' $valueName
Show-Name 'Run value command' $valueData
Show-Name 'process' $exePath
Write-Host 'Before:'; Show-State

try {
    New-ItemProperty -Path $runKey -Name $valueName -Value $valueData -PropertyType String | Out-Null
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $env:SystemRoot 'System32\waitfor.exe') -Destination $exePath
    Start-Process -FilePath $exePath -ArgumentList '/t', '600', 'SpecFitProbeNeverSignalled' -WindowStyle Hidden | Out-Null
    Start-Sleep -Seconds 1
    Write-Host 'Created:'; Show-State
    Write-Host ''
    Write-Host 'Now open SpecFit (or press "Scan again"), check the tabs listed at the top of this script,' -ForegroundColor Cyan
    Write-Host 'then come back here and press Enter to remove everything.' -ForegroundColor Cyan
    [void](Read-Host)
}
finally {
    Remove-Probe
    Write-Host 'After cleanup:'; Show-State
}
