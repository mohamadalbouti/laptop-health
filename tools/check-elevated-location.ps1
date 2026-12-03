# The location check comes first in the helper (ADR 0013 §6, ADR 0023 §1).
#
# Elevated, from a folder a standard user can write to, lh-elevated must exit
# with code 4 and say why, whatever its arguments are: none, a bad one, or a
# valid pipe name. Code 2 (bad arguments) would mean it looked at the
# caller's input before its own location.
#
# Needs an elevated shell and the built helper. CI runs it on the elevated
# runner; a developer may run it from an elevated PowerShell. It copies the
# helper to a fresh folder that grants Users modify, and deletes it after.

param([string]$Helper = (Join-Path $PSScriptRoot '..\src-tauri\target\release\lh-elevated.exe'))

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this elevated: without elevation the helper has no location check to make.'
}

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
        $si = New-Object Diagnostics.ProcessStartInfo $exe, $a
        $si.UseShellExecute = $false
        $si.RedirectStandardError = $true
        $p = [Diagnostics.Process]::Start($si)
        $err = $p.StandardError.ReadToEnd()
        $p.WaitForExit()
        $ok = $p.ExitCode -eq 4 -and $err -match 'refusing to run elevated from a location'
        Write-Host ("{0}: args '{1}' -> exit {2}; {3}" -f $(if ($ok) { 'ok' } else { 'FAIL' }), $a, $p.ExitCode, $err.Trim())
        if (-not $ok) { $failed = $true }
    }
    if ($failed) { exit 1 }
    Write-Host 'elevated-location: PASS'
}
finally {
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
}
