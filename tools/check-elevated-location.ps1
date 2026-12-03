# The location check comes first in the helper (ADR 0013 §6, ADR 0023 §1).
#
# Elevated, from a folder a standard user can write to, lh-elevated must exit
# with code 4 and say why, whatever its arguments are: none, a bad one, or a
# valid pipe name. Code 2 (bad arguments) would mean it looked at the
# caller's input before its own location.
#
# The control: the same file in a folder only administrators can change
# (Program Files) must pass the location check and exit with code 2 for its
# missing argument. Without it, a helper that always refused would pass.
#
# CI only, on the elevated runner: it starts, elevated, a file from a folder
# every user may write to. On a real machine that is the very attack.

param([string]$Helper = (Join-Path $PSScriptRoot '..\src-tauri\target\release\lh-elevated.exe'))

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if ($env:GITHUB_ACTIONS -ne 'true') {
    throw 'check-elevated-location.ps1 is for CI only: it runs a file elevated from a user-writable folder.'
}

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this elevated: without elevation the helper has no location check to make.'
}

function Invoke-Helper([string]$Exe, [string]$Arguments) {
    $si = New-Object Diagnostics.ProcessStartInfo $Exe, $Arguments
    $si.UseShellExecute = $false
    $si.RedirectStandardError = $true
    $p = [Diagnostics.Process]::Start($si)
    $err = $p.StandardError.ReadToEnd()
    $p.WaitForExit()
    [pscustomobject]@{ Code = $p.ExitCode; Err = $err.Trim() }
}

$safe = Join-Path $env:ProgramFiles ('specfit-location-' + [guid]::NewGuid().ToString('N'))
$dir = Join-Path $env:TEMP ('specfit-location-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir | Out-Null
try {
    # BUILTIN\Users by SID: the name is localised.
    & icacls.exe $dir /grant '*S-1-5-32-545:(OI)(CI)M' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls failed with exit code $LASTEXITCODE" }
    $exe = Join-Path $dir 'lh-elevated.exe'
    Copy-Item -LiteralPath $Helper -Destination $exe

    $failed = $false
    foreach ($a in @('', '--wrong', ('--pipe lh-elevated-' + ('0' * 32)))) {
        $r = Invoke-Helper $exe $a
        # The reason too: "Unreadable" or "NotLocal" would be a broken check.
        $ok = $r.Code -eq 4 -and $r.Err -match 'refusing to run elevated from a location' -and $r.Err -match '\(Writable \{'
        Write-Host ("{0}: writable, args '{1}' -> exit {2}; {3}" -f $(if ($ok) { 'ok' } else { 'FAIL' }), $a, $r.Code, $r.Err)
        if (-not $ok) { $failed = $true }
    }

    New-Item -ItemType Directory -Path $safe | Out-Null
    $exe = Join-Path $safe 'lh-elevated.exe'
    Copy-Item -LiteralPath $Helper -Destination $exe
    $r = Invoke-Helper $exe ''
    $ok = $r.Code -eq 2 -and $r.Err -match 'without a valid --pipe name'
    Write-Host ("{0}: protected, no args -> exit {1}; {2}" -f $(if ($ok) { 'ok' } else { 'FAIL' }), $r.Code, $r.Err)
    if (-not $ok) { $failed = $true }

    if ($failed) { exit 1 }
    Write-Host 'elevated-location: PASS'
}
finally {
    foreach ($d in $dir, $safe) {
        Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
    }
}
