# The real Unlock run on the user's own machine (ADR 0013 §9, unit 8).
#
#   1. From the repository root, in a normal (NOT elevated) PowerShell:
#        powershell -NoProfile -ExecutionPolicy Bypass -File tools\real-run-unlock.ps1
#   2. Accept two UAC prompts: the first copies the debug build into
#      Program Files, the second launches the helper.
#   3. Send back the lines starting with "lh-collect:" and the analysis
#      summary. Afterwards remove the folder: same command with -Remove.
#
# What it does, and nothing else:
#   - builds the debug binaries as you (cargo build --locked --bins);
#   - ONE elevated command copies lh-elevated.exe, lh-collect.exe and
#     lh-unlock.exe into "%ProgramFiles%\laptop-health-dev". The helper
#     refuses to run elevated from any folder a standard user can change
#     (ADR 0013 §6), which is why it cannot run from target\debug;
#   - runs lh-collect --unlock from there, as you (it asks for the helper's
#     UAC prompt itself), writing out\unlocked-snapshot.json;
#   - runs npm run analyze on it (out\unlocked-analysis.json).
# out\ is gitignored: both files hold this machine's paths. Never commit
# them, never paste them anywhere public.
#
# The debug helper accepts only lh-collect.exe and lh-unlock.exe from its
# own folder, which only an administrator can write to. Release builds
# have no such path at all (CI proves it on the binaries). No certificate
# is installed and nothing outside that folder is changed.

[CmdletBinding()]
param(
    # Delete "%ProgramFiles%\laptop-health-dev" (one UAC prompt) and stop.
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repo = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $env:ProgramFiles 'laptop-health-dev'
$bins = @('lh-elevated.exe', 'lh-collect.exe', 'lh-unlock.exe')

function Quote([string]$s) { "'" + $s.Replace("'", "''") + "'" }

function Invoke-Elevated([string]$command, [string]$what) {
    Write-Host "UAC prompt: $what"
    try {
        $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru `
            -ArgumentList @('-NoProfile', '-NonInteractive', '-Command', $command)
    } catch {
        throw "declined or failed at the UAC prompt: $($_.Exception.Message)"
    }
    if ($p.ExitCode -ne 0) { throw "the elevated step failed (exit code $($p.ExitCode))" }
}

# Run as yourself. From an elevated shell the collector itself would be
# elevated, and its write probes would no longer describe your account.
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if ($me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'run this from a normal PowerShell window, not an elevated one'
}

if ($Remove) {
    if (-not (Test-Path -LiteralPath $dest)) { Write-Host "nothing to remove: $dest does not exist"; return }
    Invoke-Elevated "`$ErrorActionPreference='Stop'; Remove-Item -LiteralPath $(Quote $dest) -Recurse -Force" "delete $dest"
    Write-Host "removed $dest"
    return
}

Set-Location -LiteralPath $repo

Write-Host '== build (debug, as you)'
Push-Location src-tauri
try {
    cargo build --locked --bins
    if ($LASTEXITCODE -ne 0) { throw "cargo build failed ($LASTEXITCODE)" }
} finally { Pop-Location }

$src = $bins | ForEach-Object { Join-Path $repo "src-tauri\target\debug\$_" }
foreach ($f in $src) { if (-not (Test-Path -LiteralPath $f)) { throw "missing $f" } }

Write-Host "== copy into $dest (the one elevated command)"
$copy = "`$ErrorActionPreference='Stop'; " +
    "New-Item -ItemType Directory -Force -Path $(Quote $dest) | Out-Null; " +
    "Copy-Item -Force -LiteralPath $(($src | ForEach-Object { Quote $_ }) -join ',') -Destination $(Quote $dest)"
Invoke-Elevated $copy "copy the debug build into $dest"

# The copies must be exactly what was just built.
foreach ($name in $bins) {
    $built = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $repo "src-tauri\target\debug\$name")).Hash
    $copied = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $dest $name)).Hash
    if ($built -ne $copied) { throw "$name in $dest differs from the build" }
    Write-Host ("   {0,-16} sha256 {1}" -f $name, $copied.ToLowerInvariant())
}

New-Item -ItemType Directory -Force -Path (Join-Path $repo 'out') | Out-Null
$snap = Join-Path $repo 'out\unlocked-snapshot.json'
$analysis = Join-Path $repo 'out\unlocked-analysis.json'

Write-Host '== lh-collect --unlock (as you; the helper asks for its own UAC prompt)'
& (Join-Path $dest 'lh-collect.exe') --unlock --out $snap
if ($LASTEXITCODE -ne 0) { throw "lh-collect failed ($LASTEXITCODE)" }

Write-Host '== analyze'
npm run analyze -- $snap --out $analysis
if ($LASTEXITCODE -ne 0) { throw "npm run analyze failed ($LASTEXITCODE)" }

Write-Host ''
Write-Host 'Done. Send back the "lh-collect:" lines and the summary above (counts and'
Write-Host 'statuses, no file contents). Then remove the dev folder:'
Write-Host '  powershell -NoProfile -ExecutionPolicy Bypass -File tools\real-run-unlock.ps1 -Remove'
