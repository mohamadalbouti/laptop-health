# Runs one Cargo package's test executables as a fresh local standard user.
#
# Why: GitHub's Windows runners run elevated. The helper's integration
# tests (src-tauri/collector-elevated/tests/helper.rs) assume no elevation
# (ADR 0013 §9): elevated, lh-elevated correctly refuses to run from the
# user-writable target folder (ADR 0009) and every exchange ends with exit
# code 4. Running the tests de-elevated keeps both the tests and the
# location check unchanged, and matches a developer's machine.
#
# CI only: it creates a local account. The password is random, never
# printed, and the account is removed at the end.
#
# Windows PowerShell 5.1 (`shell: powershell`): Microsoft.PowerShell.LocalAccounts
# ships with it.

param(
    [Parameter(Mandatory = $true)][string]$Package,
    [switch]$Release
)

$ErrorActionPreference = 'Stop'

if ($env:GITHUB_ACTIONS -ne 'true') {
    throw 'run-deelevated.ps1 is for CI only: it creates a local user account.'
}

$root = Split-Path -Parent $PSScriptRoot
$cargoArgs = @('test', '--locked', '--no-run', '-p', $Package, '--message-format=json')
if ($Release) { $cargoArgs += '--release' }

Push-Location (Join-Path $root 'src-tauri')
try {
    $lines = & cargo @cargoArgs
    if ($LASTEXITCODE -ne 0) { throw "cargo test --no-run failed with exit code $LASTEXITCODE" }
} finally {
    Pop-Location
}

$exes = @(
    $lines |
        Where-Object { $_ -like '{*' } |
        ForEach-Object { $_ | ConvertFrom-Json } |
        Where-Object { $_.reason -eq 'compiler-artifact' -and $_.profile.test -and $_.executable } |
        ForEach-Object { $_.executable } |
        Sort-Object -Unique
)
if ($exes.Count -eq 0) { throw "no test executables found for $Package" }

$name = 'lh-ci-test'
$rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
$bytes = New-Object byte[] 24
$rng.GetBytes($bytes)
$password = ConvertTo-SecureString ('Aa1!' + [Convert]::ToBase64String($bytes)) -AsPlainText -Force
$bytes = $null

# The Users group by its well-known SID, whatever the system language.
$usersGroup = (New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-545')).Translate([System.Security.Principal.NTAccount]).Value.Split('\')[-1]

$failed = @()
try {
    if (Get-LocalUser -Name $name -ErrorAction SilentlyContinue) { Remove-LocalUser -Name $name }
    New-LocalUser -Name $name -Password $password -AccountNeverExpires -PasswordNeverExpires -Description 'CI: de-elevated test run' | Out-Null
    Add-LocalGroupMember -Group $usersGroup -Member $name -ErrorAction SilentlyContinue
    Start-Service seclogon
    $cred = New-Object System.Management.Automation.PSCredential($name, $password)

    foreach ($exe in $exes) {
        $out = Join-Path $env:RUNNER_TEMP 'deelevated-stdout.txt'
        $err = Join-Path $env:RUNNER_TEMP 'deelevated-stderr.txt'
        Write-Host "==> $exe (as $name, not elevated)"
        $p = Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe) `
            -Credential $cred -LoadUserProfile -PassThru -Wait `
            -RedirectStandardOutput $out -RedirectStandardError $err
        Get-Content $out, $err | Write-Host
        if ($p.ExitCode -ne 0) {
            Write-Host "<== exit code $($p.ExitCode)"
            $failed += $exe
        }
    }
} finally {
    Remove-LocalUser -Name $name -ErrorAction SilentlyContinue
}

if ($failed.Count -gt 0) {
    throw "de-elevated tests failed: $($failed -join ', ')"
}
