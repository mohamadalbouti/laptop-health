<#
.SYNOPSIS
    فحص شامل لعتاد اللابتوب + تقرير تفاعلي بصيغة HTML
.DESCRIPTION
    النسخة 2: تضيف كشف جيل المعالج وسنة إصداره، تقييم جاهزية الذكاء
    الاصطناعي (تطبيقات سحابية / وكلاء / نماذج محلية)، ومستشار شراء
    حسب الميزانية مع مواصفات الحد الأدنى المطلوب.
.EXAMPLE
    .\laptop-health.ps1
    .\laptop-health.ps1 -SampleSeconds 15
    .\laptop-health.ps1 -OutputPath "D:\Reports"
#>
[CmdletBinding()]
param(
    [int]$SampleSeconds = 10,
    [string]$OutputPath = "$env:USERPROFILE\Desktop\LaptopHealth",
    [switch]$NoOpen
)

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'

if (-not (Test-Path $OutputPath)) { New-Item -ItemType Directory -Path $OutputPath -Force | Out-Null }

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

Write-Host ""
Write-Host "  فحص عتاد اللابتوب - النسخة 2" -ForegroundColor Cyan
Write-Host "  ---------------------------------" -ForegroundColor DarkGray
if (-not $isAdmin) {
    Write-Host "  ! تنبيه: ما تشتغل كمسؤول - بعض البيانات رح تكون ناقصة" -ForegroundColor Yellow
    Write-Host "    (صحة القرص، تفاصيل البطارية، TPM)" -ForegroundColor DarkYellow
}

function Step($msg) { Write-Host "  > $msg" -ForegroundColor Gray }

# ============================================================
# 1) معلومات النظام الأساسية
# ============================================================
Step "جمع معلومات النظام..."

$os   = Get-CimInstance Win32_OperatingSystem
$cs   = Get-CimInstance Win32_ComputerSystem
$bios = Get-CimInstance Win32_BIOS
$mb   = Get-CimInstance Win32_BaseBoard

$uptime = (Get-Date) - $os.LastBootUpTime

$biosYear = 0
if ($bios.ReleaseDate) { $biosYear = $bios.ReleaseDate.Year }

$meta = [ordered]@{
    generated     = (Get-Date).ToString('yyyy-MM-dd HH:mm')
    nowYear       = (Get-Date).Year
    computer      = $env:COMPUTERNAME
    model         = "$($cs.Manufacturer) $($cs.Model)".Trim()
    os            = $os.Caption
    osBuild       = $os.BuildNumber
    osArch        = $os.OSArchitecture
    isWin11       = ([int]$os.BuildNumber -ge 22000)
    installDate   = if ($os.InstallDate) { $os.InstallDate.ToString('yyyy-MM-dd') } else { '-' }
    bios          = "$($bios.Manufacturer) $($bios.SMBIOSBIOSVersion)"
    biosDate      = if ($bios.ReleaseDate) { $bios.ReleaseDate.ToString('yyyy-MM-dd') } else { '-' }
    biosYear      = $biosYear
    motherboard   = "$($mb.Manufacturer) $($mb.Product)".Trim()
    uptimeHours   = [math]::Round($uptime.TotalHours, 1)
    admin         = $isAdmin
    sampleSeconds = $SampleSeconds
}

# ============================================================
# 2) المعالج
# ============================================================
Step "فحص المعالج..."

$proc = Get-CimInstance Win32_Processor | Select-Object -First 1

$cpu = [ordered]@{
    name       = $proc.Name.Trim()
    desc       = "$($proc.Description)"
    cores      = [int]$proc.NumberOfCores
    threads    = [int]$proc.NumberOfLogicalProcessors
    maxClock   = [int]$proc.MaxClockSpeed
    curClock   = [int]$proc.CurrentClockSpeed
    l2         = [math]::Round($proc.L2CacheSize / 1024, 1)
    l3         = [math]::Round($proc.L3CacheSize / 1024, 1)
    load       = [int]$proc.LoadPercentage
    socket     = "$($proc.SocketDesignation)"
    virtFw     = [bool]$proc.VirtualizationFirmwareEnabled
    hypervisor = [bool]$cs.HypervisorPresent
}

# ============================================================
# 3) الرامات
# ============================================================
Step "فحص الذاكرة..."

$memArray = Get-CimInstance Win32_PhysicalMemoryArray | Select-Object -First 1
$sticks   = @(Get-CimInstance Win32_PhysicalMemory)

$modules = @()
foreach ($s in $sticks) {
    $modules += [ordered]@{
        slot    = "$($s.DeviceLocator)"
        bank    = "$($s.BankLabel)"
        sizeGB  = [math]::Round($s.Capacity / 1GB, 0)
        speed   = [int]$s.Speed
        running = [int]$s.ConfiguredClockSpeed
        vendor  = if ($s.Manufacturer) { $s.Manufacturer.Trim() } else { '-' }
        part    = if ($s.PartNumber) { $s.PartNumber.Trim() } else { '-' }
        type    = switch ([int]$s.SMBIOSMemoryType) {
                    20 {'DDR'} 21 {'DDR2'} 24 {'DDR3'} 26 {'DDR4'} 34 {'DDR5'}
                    35 {'LPDDR4'} 36 {'LPDDR5'} default {'-'}
                  }
        form    = switch ([int]$s.FormFactor) { 8 {'DIMM'} 12 {'SODIMM'} 13 {'SODIMM'} default {'-'} }
    }
}

$totalRamGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
$freeRamGB  = [math]::Round($os.FreePhysicalMemory / 1MB, 1)

$pf = Get-CimInstance Win32_PageFileUsage | Select-Object -First 1

$ram = [ordered]@{
    totalGB      = $totalRamGB
    freeGB       = $freeRamGB
    usedGB       = [math]::Round($totalRamGB - $freeRamGB, 1)
    usedPct      = [math]::Round((($totalRamGB - $freeRamGB) / $totalRamGB) * 100, 0)
    slotsTotal   = if ($memArray.MemoryDevices) { [int]$memArray.MemoryDevices } else { $sticks.Count }
    slotsUsed    = $sticks.Count
    maxCapacityGB= if ($memArray.MaxCapacityEx) { [math]::Round($memArray.MaxCapacityEx / 1MB, 0) } else { 0 }
    modules      = $modules
    pagefileMB   = if ($pf) { [int]$pf.AllocatedBaseSize } else { 0 }
    pagefileUsed = if ($pf -and $pf.AllocatedBaseSize -gt 0) { [math]::Round(($pf.CurrentUsage / $pf.AllocatedBaseSize) * 100, 0) } else { 0 }
    soldered     = ($sticks.Count -eq 0)
}

# ============================================================
# 4) كرت الشاشة + وحدة الذكاء الاصطناعي (NPU)
# ============================================================
Step "فحص كرت الشاشة ووحدة NPU..."

# قراءة أحجام ذاكرة الكروت من الريجستري (أدق من AdapterRAM)
$vramMap = @{}
try {
    $classPath = "HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}"
    foreach ($k in (Get-ChildItem $classPath | Where-Object { $_.PSChildName -match '^\d{4}$' })) {
        $p = Get-ItemProperty $k.PSPath
        if ($p.'HardwareInformation.qwMemorySize' -and $p.DriverDesc) {
            $vramMap[$p.DriverDesc] = [math]::Round($p.'HardwareInformation.qwMemorySize' / 1GB, 1)
        }
    }
} catch {}

$gpus = @()
foreach ($g in (Get-CimInstance Win32_VideoController)) {
    $vram = 0
    if ($vramMap.ContainsKey($g.Name)) { $vram = $vramMap[$g.Name] }
    if ($vram -eq 0 -and $g.AdapterRAM -gt 0) { $vram = [math]::Round($g.AdapterRAM / 1GB, 1) }

    $gpus += [ordered]@{
        name       = "$($g.Name)"
        vramGB     = $vram
        driver     = "$($g.DriverVersion)"
        driverDate = if ($g.DriverDate) { $g.DriverDate.ToString('yyyy-MM-dd') } else { '-' }
        resolution = if ($g.CurrentHorizontalResolution) { "$($g.CurrentHorizontalResolution)x$($g.CurrentVerticalResolution)" } else { '-' }
        refresh    = [int]$g.CurrentRefreshRate
        dedicated  = ($g.Name -match 'NVIDIA|GeForce|RTX|GTX|Quadro|Radeon RX|Radeon Pro|Arc A\d|Arc B\d')
    }
}

# كشف وحدة المعالجة العصبية
$npuDevices = @()
foreach ($d in (Get-CimInstance Win32_PnPEntity | Where-Object {
        $_.Name -match 'Neural|AI Boost|NPU|Hexagon|AI Accelerator|XDNA' })) {
    $npuDevices += "$($d.Name)"
}
$npuDevices = @($npuDevices | Select-Object -Unique)

# TPM (مؤشر على حداثة المنصة ومتطلبات ويندوز 11)
$tpm = [ordered]@{ present = $false; version = '-'; enabled = $false }
try {
    $t = Get-CimInstance -Namespace 'root/cimv2/security/microsofttpm' -ClassName Win32_Tpm -ErrorAction Stop
    if ($t) {
        $tpm.present = $true
        $tpm.enabled = [bool]$t.IsEnabled_InitialValue
        if ($t.SpecVersion) { $tpm.version = ($t.SpecVersion -split ',')[0].Trim() }
    }
} catch {}

# ============================================================
# 5) التخزين
# ============================================================
Step "فحص أقراص التخزين..."

$disks = @()
foreach ($d in (Get-PhysicalDisk)) {
    $rel = $null
    try { $rel = $d | Get-StorageReliabilityCounter } catch {}
    $disks += [ordered]@{
        name        = "$($d.FriendlyName)"
        media       = "$($d.MediaType)"
        bus         = "$($d.BusType)"
        sizeGB      = [math]::Round($d.Size / 1GB, 0)
        health      = "$($d.HealthStatus)"
        wear        = if ($rel -and $rel.Wear -ne $null) { [int]$rel.Wear } else { -1 }
        tempC       = if ($rel -and $rel.Temperature) { [int]$rel.Temperature } else { -1 }
        powerHours  = if ($rel -and $rel.PowerOnHours) { [int]$rel.PowerOnHours } else { -1 }
        readErrors  = if ($rel -and $rel.ReadErrorsTotal) { [int]$rel.ReadErrorsTotal } else { -1 }
    }
}

$volumes = @()
foreach ($v in (Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3")) {
    $volumes += [ordered]@{
        letter  = "$($v.DeviceID)"
        label   = "$($v.VolumeName)"
        sizeGB  = [math]::Round($v.Size / 1GB, 0)
        freeGB  = [math]::Round($v.FreeSpace / 1GB, 0)
        usedPct = if ($v.Size -gt 0) { [math]::Round((($v.Size - $v.FreeSpace) / $v.Size) * 100, 0) } else { 0 }
    }
}

# ============================================================
# 6) البطارية
# ============================================================
Step "فحص البطارية..."

$battery = [ordered]@{ present = $false }
$bat = Get-CimInstance Win32_Battery | Select-Object -First 1

if ($bat) {
    $designCap = 0; $fullCap = 0; $cycles = -1
    $xmlPath = Join-Path $env:TEMP "batrep_$PID.xml"
    try {
        Start-Process powercfg -ArgumentList "/batteryreport /xml /output `"$xmlPath`"" -Wait -WindowStyle Hidden
        if (Test-Path $xmlPath) {
            [xml]$bx = Get-Content $xmlPath -Encoding UTF8
            $node = $bx.SelectNodes("//*[local-name()='Battery']") | Select-Object -First 1
            if ($node) {
                $dc = $node.SelectSingleNode("*[local-name()='DesignCapacity']")
                $fc = $node.SelectSingleNode("*[local-name()='FullChargeCapacity']")
                $cn = $node.SelectSingleNode("*[local-name()='CycleCount']")
                if ($dc) { $designCap = [int]$dc.InnerText }
                if ($fc) { $fullCap   = [int]$fc.InnerText }
                if ($cn) { $cycles    = [int]$cn.InnerText }
            }
            Remove-Item $xmlPath -Force
        }
    } catch {}

    $batHtml = Join-Path $OutputPath "battery-report.html"
    try { Start-Process powercfg -ArgumentList "/batteryreport /output `"$batHtml`"" -Wait -WindowStyle Hidden } catch {}

    $health = if ($designCap -gt 0 -and $fullCap -gt 0) { [math]::Round(($fullCap / $designCap) * 100, 0) } else { -1 }

    $battery = [ordered]@{
        present    = $true
        name       = "$($bat.Name)"
        chargePct  = [int]$bat.EstimatedChargeRemaining
        status     = switch ([int]$bat.BatteryStatus) {
                        1 {'تعمل على البطارية'} 2 {'موصولة بالكهرباء'} 3 {'مشحونة بالكامل'}
                        4 {'شحن منخفض'} 5 {'شحن حرج'} 6 {'قيد الشحن'} default {'غير معروف'}
                     }
        designCap  = $designCap
        fullCap    = $fullCap
        healthPct  = $health
        cycles     = $cycles
        reportFile = "battery-report.html"
    }
}

# ============================================================
# 7) عينة الأداء: استهلاك كل برنامج
# ============================================================
Write-Host ""
Step "قياس استهلاك البرامج لمدة $SampleSeconds ثانية... (لا تغلق النافذة)"

function Get-IoSnapshot {
    $h = @{}
    foreach ($p in (Get-CimInstance Win32_PerfRawData_PerfProc_Process)) {
        if ($p.IDProcess -gt 0) {
            $h[[int]$p.IDProcess] = [double]$p.IOReadBytesPersec + [double]$p.IOWriteBytesPersec
        }
    }
    return $h
}

$procBefore = @{}
foreach ($p in (Get-Process)) { if ($p.Id -gt 0) { $procBefore[$p.Id] = $p.CPU } }
$ioBefore = Get-IoSnapshot

for ($i = 1; $i -le $SampleSeconds; $i++) {
    Start-Sleep -Seconds 1
    Write-Progress -Activity "قياس الاستهلاك" -Status "$i / $SampleSeconds ثانية" -PercentComplete (($i / $SampleSeconds) * 100)
}
Write-Progress -Activity "قياس الاستهلاك" -Completed

$procAfter = Get-Process
$ioAfter   = Get-IoSnapshot

$totalCpuCapacity = $SampleSeconds * $cpu.threads

# قائمة تعرف برامج الذكاء الاصطناعي الشائعة
$aiPatterns = 'claude|chatgpt|openai|copilot|ollama|lmstudio|lm studio|anythingllm|jan\.exe|gpt4all|cursor|windsurf|perplexity|msty|koboldcpp|text-generation|comfyui|stable.?diffusion'

$raw = @()
foreach ($p in $procAfter) {
    if ($p.Id -le 4) { continue }

    $cpuDelta = 0.0
    if ($procBefore.ContainsKey($p.Id) -and $p.CPU -ne $null) {
        $cpuDelta = [double]$p.CPU - [double]$procBefore[$p.Id]
        if ($cpuDelta -lt 0) { $cpuDelta = 0 }
    }

    $ioDelta = 0.0
    if ($ioBefore.ContainsKey($p.Id) -and $ioAfter.ContainsKey($p.Id)) {
        $ioDelta = $ioAfter[$p.Id] - $ioBefore[$p.Id]
        if ($ioDelta -lt 0) { $ioDelta = 0 }
    }

    $path = $null; $company = $null; $desc = $null
    try { $path = $p.Path; $company = $p.Company; $desc = $p.Description } catch {}

    # متوسط استهلاك المعالج على مدى عمر العملية كاملاً.
    # هذا أهم مؤشر على التعدين: برنامج عادي يرتفع وينخفض، أما المعدّن
    # فيبقى على استهلاك مرتفع ثابت طوال ساعات تشغيله.
    $lifeCpu = -1.0; $lifeHrs = -1.0
    try {
        if ($p.StartTime) {
            $lifeSec = ((Get-Date) - $p.StartTime).TotalSeconds
            $lifeHrs = [math]::Round($lifeSec / 3600, 1)
            if ($lifeSec -gt 60 -and $p.TotalProcessorTime) {
                $lifeCpu = [math]::Round((($p.TotalProcessorTime.TotalSeconds / $lifeSec) / $cpu.threads) * 100, 1)
            }
        }
    } catch {}

    $raw += [PSCustomObject]@{
        Name     = $p.ProcessName
        Id       = $p.Id
        RamMB    = [math]::Round($p.WorkingSet64 / 1MB, 1)
        CpuSec   = $cpuDelta
        IoBytes  = $ioDelta
        LifeCpu  = $lifeCpu
        LifeHrs  = $lifeHrs
        HasWin   = ($p.MainWindowTitle -ne '' -and $p.MainWindowTitle -ne $null)
        Company  = if ($company) { $company } else { '' }
        Desc     = if ($desc) { $desc } else { '' }
        Path     = if ($path) { $path } else { '' }
    }
}

$processes = @()
foreach ($grp in ($raw | Group-Object Name)) {
    $items    = $grp.Group
    $ramMB    = [math]::Round(($items | Measure-Object RamMB -Sum).Sum, 1)
    $cpuSec   = ($items | Measure-Object CpuSec -Sum).Sum
    $ioBytes  = ($items | Measure-Object IoBytes -Sum).Sum
    $cpuPct   = if ($totalCpuCapacity -gt 0) { [math]::Round(($cpuSec / $totalCpuCapacity) * 100, 1) } else { 0 }
    $ioMBs    = [math]::Round(($ioBytes / 1MB) / $SampleSeconds, 2)
    $hasWin   = @($items | Where-Object { $_.HasWin }).Count -gt 0
    $company  = ($items | Where-Object { $_.Company } | Select-Object -First 1).Company
    $desc     = ($items | Where-Object { $_.Desc } | Select-Object -First 1).Desc
    $path     = ($items | Where-Object { $_.Path } | Select-Object -First 1).Path

    $isMs = ($company -match 'Microsoft' -or $path -match '\\Windows\\')
    $isAi = ("$($grp.Name) $desc $company" -match $aiPatterns)

    $powerScore = [math]::Round(($cpuPct * 1.0) + ([math]::Min($ioMBs, 50) * 0.4) + ($ramMB / 1024 * 0.5), 1)

    $processes += [ordered]@{
        name       = "$($grp.Name)"
        instances  = $items.Count
        ramMB      = $ramMB
        ramPct     = if ($totalRamGB -gt 0) { [math]::Round(($ramMB / 1024 / $totalRamGB) * 100, 1) } else { 0 }
        cpuPct     = $cpuPct
        ioMBs      = $ioMBs
        power      = $powerScore
        visible    = $hasWin
        microsoft  = [bool]$isMs
        ai         = [bool]$isAi
        company    = if ($company) { $company } else { '-' }
        desc       = if ($desc) { $desc } else { '-' }
        path       = if ($path) { $path } else { '-' }
    }
}
$processes = @($processes | Sort-Object { $_.ramMB } -Descending)

# ============================================================
# 7b) فحص التعدين والبرامج المخفية
# ============================================================
Step "فحص مؤشرات التعدين والبرامج المخفية..."

# أسماء برامج تعدين معروفة
$minerNames = 'xmrig|nicehash|phoenixminer|lolminer|cgminer|bfgminer|ethminer|nbminer|gminer|srbminer|cpuminer|minerd|xmr-stak|claymore|teamredminer|t-rex|trex|nanominer|rigel|onezerominer|winring0|miner64|sgminer|ccminer|zealot|kryptex'

# منافذ شائعة لمجمّعات التعدين (Stratum)
$poolPorts = @(3333,3334,3335,3336,4444,4445,5555,5556,6666,7777,8888,9999,14433,14444,17777,45560,45700)

# أسماء عمليات ويندوز الأصلية - أي عملية بهذا الاسم خارج مجلد النظام مشبوهة
$sysProcs = @('svchost','csrss','lsass','services','winlogon','smss','wininit','spoolsv',
              'taskhostw','dwm','explorer','conhost','rundll32','ctfmon','sihost',
              'fontdrvhost','dllhost','searchindexer','runtimebroker','audiodg','taskmgr','wuauclt')

# مجلدات لا يُفترض أن تعمل منها برامج دائمة
$suspDirs = 'temp\\|\\tmp\\|appdata\\\\local\\\\temp|\\\\programdata\\\\|\\\\public\\\\|recycle|\\\\windows\\\\fonts\\\\|\\\\windows\\\\help\\\\|\\\\windows\\\\debug\\\\'

# --- اتصالات الشبكة لكل عملية ---
$connByPid = @{}
try {
    foreach ($c in (Get-NetTCPConnection -State Established -ErrorAction Stop)) {
        $op = [int]$c.OwningProcess
        if ($op -le 0) { continue }
        if (-not $connByPid.ContainsKey($op)) { $connByPid[$op] = @() }
        $connByPid[$op] += [PSCustomObject]@{ Addr = "$($c.RemoteAddress)"; Port = [int]$c.RemotePort }
    }
} catch {}

# --- استهلاك كرت الشاشة لكل عملية ---
$gpuByPid = @{}
try {
    $gc = Get-Counter '\GPU Engine(*)\Utilization Percentage' -ErrorAction Stop
    foreach ($s in $gc.CounterSamples) {
        if ($s.CookedValue -gt 0 -and $s.InstanceName -match 'pid_(\d+)') {
            $gp = [int]$Matches[1]
            if (-not $gpuByPid.ContainsKey($gp)) { $gpuByPid[$gp] = 0.0 }
            $gpuByPid[$gp] = $gpuByPid[$gp] + [double]$s.CookedValue
        }
    }
} catch {}

# --- فحص التوقيع الرقمي (مكلف، فنخزّن النتائج ونحدّ العدد) ---
$sigCache = @{}
$sigBudget = 90
function Get-SigState([string]$path) {
    if ([string]::IsNullOrWhiteSpace($path)) { return 'unknown' }
    if ($script:sigCache.ContainsKey($path)) { return $script:sigCache[$path] }
    if ($script:sigBudget -le 0) { return 'unknown' }
    $script:sigBudget = $script:sigBudget - 1
    $r = 'unknown'
    try {
        $s = Get-AuthenticodeSignature -LiteralPath $path -ErrorAction Stop
        switch ("$($s.Status)") {
            'Valid'      { $r = 'valid' }
            'NotSigned'  { $r = 'unsigned' }
            default      { $r = 'invalid' }
        }
    } catch {}
    $script:sigCache[$path] = $r
    return $r
}

# --- حساب درجة الخطورة لكل عملية ---
$riskByName = @{}
$totalPoolHits = 0

foreach ($grp in ($raw | Group-Object Name)) {
    $items = $grp.Group
    $nm    = $grp.Name
    $path  = ($items | Where-Object { $_.Path } | Select-Object -First 1).Path
    if (-not $path) { $path = '' }
    $lowPath = $path.ToLower()

    $score   = 0
    $reasons = @()
    $flags   = [ordered]@{}

    # 1) اسم معدّن معروف
    $isMiner = ("$nm $(($items | Where-Object { $_.Desc } | Select-Object -First 1).Desc)" -match $minerNames)
    if ($isMiner) {
        $score += 60
        $reasons += 'اسم البرنامج يطابق برنامج تعدين معروف.'
    }
    $flags.minerName = [bool]$isMiner

    # 2) انتحال اسم عملية نظام من مسار خاطئ
    $masq = $false
    if ($sysProcs -contains $nm.ToLower() -and $path -ne '') {
        if ($lowPath -notmatch '\\windows\\system32\\' -and $lowPath -notmatch '\\windows\\syswow64\\' -and $lowPath -notmatch '\\windows\\winsxs\\') {
            $masq = $true
            $score += 35
            $reasons += 'يحمل اسم عملية نظام أصلية لكنه يعمل من خارج مجلد النظام.'
        }
    }
    $flags.masquerade = $masq

    # 3) مسار تشغيل مشبوه
    $susp = ($path -ne '' -and $lowPath -match $suspDirs)
    if ($susp) {
        $score += 22
        $reasons += 'يعمل من مجلد مؤقت أو مجلد لا تعمل منه البرامج المثبّتة عادة.'
    }
    $flags.suspPath = $susp

    # 4) التوقيع الرقمي (نفحص فقط ما هو خارج مجلد ويندوز)
    $sig = 'skipped'
    if ($path -ne '' -and $lowPath -notmatch '\\windows\\') { $sig = Get-SigState $path }
    if ($sig -eq 'unsigned') {
        $score += 15
        $reasons += 'الملف التنفيذي غير موقّع رقمياً.'
    } elseif ($sig -eq 'invalid') {
        $score += 30
        $reasons += 'التوقيع الرقمي للملف غير صالح أو تالف.'
    }
    $flags.signature = $sig

    # 5) متوسط الاستهلاك على مدى عمر العملية
    $lifeVals = @($items | Where-Object { $_.LifeCpu -ge 0 } | ForEach-Object { $_.LifeCpu })
    $avgLife  = if ($lifeVals.Count) { [math]::Round(($lifeVals | Measure-Object -Sum).Sum, 1) } else { -1 }
    $hrsVals  = @($items | Where-Object { $_.LifeHrs -ge 0 } | ForEach-Object { $_.LifeHrs })
    $maxHrs   = if ($hrsVals.Count) { ($hrsVals | Measure-Object -Maximum).Maximum } else { -1 }

    if ($avgLife -ge 50)      { $score += 28; $reasons += "استهلك $avgLife% من المعالج كمعدل ثابت طوال فترة تشغيله." }
    elseif ($avgLife -ge 25)  { $score += 16; $reasons += "معدل استهلاكه للمعالج $avgLife% بشكل مستمر - مرتفع لبرنامج خلفية." }

    $flags.avgLifeCpu = $avgLife
    $flags.lifeHours  = $maxHrs

    # 6) استهلاك كرت الشاشة
    $gpu = 0.0
    foreach ($it in $items) { if ($gpuByPid.ContainsKey($it.Id)) { $gpu += $gpuByPid[$it.Id] } }
    $gpu = [math]::Round($gpu, 1)
    $hasWin = @($items | Where-Object { $_.HasWin }).Count -gt 0
    if ($gpu -ge 50 -and -not $hasWin) {
        $score += 22
        $reasons += "يستهلك $gpu% من كرت الشاشة بدون أي نافذة مفتوحة."
    }
    $flags.gpuPct = $gpu

    # 7) اتصالات الشبكة ومنافذ التعدين
    $ports = @(); $peers = @()
    foreach ($it in $items) {
        if ($connByPid.ContainsKey($it.Id)) {
            foreach ($c in $connByPid[$it.Id]) {
                $ports += $c.Port
                $peers += ($c.Addr + ':' + $c.Port)
            }
        }
    }
    $ports = @($ports | Select-Object -Unique)
    $peers = @($peers | Select-Object -Unique)
    $poolHit = @($ports | Where-Object { $poolPorts -contains $_ })
    if ($poolHit.Count -gt 0) {
        $score += 38
        $totalPoolHits++
        $reasons += ('متصل بمنفذ يُستخدم عادة في مجمّعات التعدين: ' + ($poolHit -join '، '))
    }
    $flags.ports = $ports
    $flags.peers = @($peers | Select-Object -First 6)
    $flags.poolPorts = $poolHit

    # 8) تركيبة مريبة: خلفية + غير موقّع + شبكة نشطة
    if (-not $hasWin -and $sig -eq 'unsigned' -and $peers.Count -gt 0) {
        $score += 12
        $reasons += 'يعمل بالخلفية بدون نافذة، غير موقّع، ولديه اتصالات شبكة نشطة.'
    }

    if ($score -gt 0) {
        $riskByName[$nm] = [ordered]@{
            score   = $score
            reasons = $reasons
            flags   = $flags
        }
    }
}

# --- دمج النتائج في قائمة البرامج ---
$suspects = @()
foreach ($p in $processes) {
    $r = $null
    if ($riskByName.ContainsKey($p.name)) { $r = $riskByName[$p.name] }
    $p.risk       = if ($r) { [int]$r.score } else { 0 }
    $p.riskWhy    = if ($r) { @($r.reasons) } else { @() }
    $p.signature  = if ($r) { "$($r.flags.signature)" } else { 'skipped' }
    $p.avgLifeCpu = if ($r) { $r.flags.avgLifeCpu } else { -1 }
    $p.lifeHours  = if ($r) { $r.flags.lifeHours } else { -1 }
    $p.gpuPct     = if ($r) { $r.flags.gpuPct } else { 0 }
    $p.peers      = if ($r) { @($r.flags.peers) } else { @() }
    $p.poolPorts  = if ($r) { @($r.flags.poolPorts) } else { @() }
    if ($p.risk -ge 25) { $suspects += $p }
}
$suspects = @($suspects | Sort-Object { -$_.risk })

# --- مؤشرات على مستوى النظام ---
# برامج إقلاع ومهام مجدولة تشير لمسارات مشبوهة
$persistSusp = @()
foreach ($s in (Get-CimInstance Win32_StartupCommand)) {
    $c = "$($s.Command)".ToLower()
    if ($c -match $suspDirs -or $c -match $minerNames -or $c -match 'powershell.*-enc|mshta|wscript.*\.vbs|cscript.*\.vbs') {
        $persistSusp += [ordered]@{ kind='إقلاع'; name="$($s.Name)"; detail="$($s.Command)" }
    }
}
try {
    foreach ($t in (Get-ScheduledTask | Where-Object { $_.TaskPath -notmatch '^\\Microsoft\\' })) {
        $act = ($t.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)" }) -join ' '
        $al = $act.ToLower()
        if ($al -match $suspDirs -or $al -match $minerNames -or $al -match 'powershell.*-enc|-w hidden|mshta') {
            $persistSusp += [ordered]@{ kind='مهمة مجدولة'; name="$($t.TaskPath)$($t.TaskName)"; detail=$act }
        }
    }
} catch {}

$security = [ordered]@{
    scanned      = $processes.Count
    suspects     = $suspects
    poolHits     = $totalPoolHits
    persistSusp  = $persistSusp
    sigChecked   = $sigCache.Count
    sigBudgetHit = ($sigBudget -le 0)
    gpuAvailable = ($gpuByPid.Count -gt 0)
    netAvailable = ($connByPid.Count -gt 0)
    sampleSec    = $SampleSeconds
}

# ============================================================
# 8) برامج الإقلاع والخدمات
# ============================================================
Step "فحص برامج الإقلاع والخدمات..."

$runningNames = ($raw | Select-Object -ExpandProperty Name -Unique)

$startup = @()
foreach ($s in (Get-CimInstance Win32_StartupCommand)) {
    $exe = ''
    if ($s.Command -match '([^\\\/"]+\.exe)') { $exe = $Matches[1] -replace '\.exe$','' }
    $startup += [ordered]@{
        name     = "$($s.Name)"
        command  = "$($s.Command)"
        location = "$($s.Location)"
        user     = "$($s.User)"
        running  = ($exe -ne '' -and $runningNames -contains $exe)
    }
}

$services = @()
foreach ($sv in (Get-CimInstance Win32_Service | Where-Object { $_.StartMode -eq 'Auto' })) {
    if ($sv.PathName -eq $null -or $sv.PathName -match '\\Windows\\') { continue }
    $services += [ordered]@{
        name    = "$($sv.DisplayName)"
        short   = "$($sv.Name)"
        state   = "$($sv.State)"
        path    = "$($sv.PathName)"
    }
}
$services = @($services | Sort-Object { $_.state })

$tasks = @()
try {
    foreach ($t in (Get-ScheduledTask | Where-Object { $_.State -eq 'Ready' -and $_.TaskPath -notmatch '^\\Microsoft\\' })) {
        $info = $t | Get-ScheduledTaskInfo
        $tasks += [ordered]@{
            name     = "$($t.TaskName)"
            path     = "$($t.TaskPath)"
            lastRun  = if ($info.LastRunTime) { $info.LastRunTime.ToString('yyyy-MM-dd HH:mm') } else { '-' }
        }
    }
} catch {}

# ============================================================
# 9) مؤشرات أداء عامة
# ============================================================
Step "قراءة مؤشرات الأداء..."

$diskPerf = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk |
            Where-Object { $_.Name -eq '_Total' } | Select-Object -First 1

$perf = [ordered]@{
    diskBusyPct = if ($diskPerf) { [int]$diskPerf.PercentDiskTime } else { -1 }
    diskQueue   = if ($diskPerf) { [double]$diskPerf.CurrentDiskQueueLength } else { -1 }
    cpuLoad     = $cpu.load
    ramUsedPct  = $ram.usedPct
}

# ============================================================
# 10) السجل التاريخي
# ============================================================
$historyFile = Join-Path $OutputPath "history.json"
$history = @()
if (Test-Path $historyFile) {
    try { $history = @(Get-Content $historyFile -Raw -Encoding UTF8 | ConvertFrom-Json) } catch { $history = @() }
}

$snapshot = [ordered]@{
    date        = $meta.generated
    ramUsedPct  = $ram.usedPct
    ramUsedGB   = $ram.usedGB
    cpuLoad     = $cpu.load
    batteryHlth = if ($battery.present) { $battery.healthPct } else { -1 }
    startupCnt  = $startup.Count
    procCnt     = $processes.Count
    topRam      = if ($processes.Count -gt 0) { $processes[0].name } else { '-' }
    uptimeHours = $meta.uptimeHours
}

$history = @($history) + @([PSCustomObject]$snapshot)
if ($history.Count -gt 40) { $history = $history[-40..-1] }
$history | ConvertTo-Json -Depth 4 | Out-File $historyFile -Encoding UTF8

# ============================================================
# 11) تجميع وإخراج الداشبورد
# ============================================================
Step "توليد الداشبورد..."

$data = [ordered]@{
    meta      = $meta
    cpu       = $cpu
    ram       = $ram
    gpus      = $gpus
    npu       = $npuDevices
    tpm       = $tpm
    disks     = $disks
    volumes   = $volumes
    battery   = $battery
    processes = $processes
    security  = $security
    startup   = @($startup | Sort-Object { -not $_.running })
    services  = $services
    tasks     = $tasks
    perf      = $perf
    history   = $history
}

$json = $data | ConvertTo-Json -Depth 8 -Compress
$json = $json -replace '<', '\u003c' -replace '>', '\u003e' -replace '&', '\u0026'

$template = @'
<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>تقرير فحص اللابتوب</title>
<style>
:root{
  --bg:#0f1115; --panel:#171a21; --panel2:#1f232c; --line:#2a2f3a;
  --txt:#e6e9ef; --mut:#8b94a7; --acc:#5b9dff; --ok:#3ecf8e;
  --warn:#f5b041; --bad:#ef5f6b; --r:12px;
}
@media(prefers-color-scheme:light){
  :root{--bg:#f4f6fa;--panel:#fff;--panel2:#eef1f6;--line:#dfe4ec;--txt:#1a1f28;--mut:#6b7486;}
}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--txt);
 font-family:"Segoe UI",Tahoma,system-ui,sans-serif;font-size:15px;line-height:1.6}
.wrap{max-width:1180px;margin:0 auto;padding:22px 16px 60px}
header{display:flex;flex-wrap:wrap;gap:14px;align-items:flex-end;justify-content:space-between;
 padding-bottom:16px;border-bottom:1px solid var(--line);margin-bottom:20px}
h1{font-size:22px;margin:0 0 4px}
.sub{color:var(--mut);font-size:13px}
.verdict{background:var(--panel);border:1px solid var(--line);border-radius:var(--r);padding:18px;margin-bottom:20px}
.verdict h2{margin:0 0 12px;font-size:17px}
.qrow{margin-bottom:14px}
.qrow .qlbl{font-size:13px;color:var(--mut);margin-bottom:7px}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chips button{background:var(--panel2);border:1px solid var(--line);color:var(--txt);
 padding:8px 14px;border-radius:20px;cursor:pointer;font-size:13.5px;font-family:inherit}
.chips button:hover{border-color:var(--acc)}
.chips button.on{background:var(--acc);border-color:var(--acc);color:#fff}
.score{display:flex;align-items:center;gap:16px;flex-wrap:wrap;margin:16px 0 14px}
.ring{width:84px;height:84px;border-radius:50%;display:grid;place-items:center;
 font-size:22px;font-weight:700;flex:0 0 auto}
.vtext{flex:1;min-width:240px}
.vtext b{display:block;font-size:16px;margin-bottom:2px}
.vtext span{color:var(--mut);font-size:13.5px}
.cmp{width:100%;border-collapse:collapse;margin-top:10px;font-size:13.5px}
.cmp th,.cmp td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:right}
.cmp th{color:var(--mut);font-weight:600;font-size:12.5px}
.tabs{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:16px}
.tabs button{background:transparent;border:1px solid var(--line);color:var(--mut);
 padding:8px 14px;border-radius:8px;cursor:pointer;font-size:13.5px;font-family:inherit}
.tabs button.on{background:var(--panel);color:var(--txt);border-color:var(--acc)}
.pane{display:none}.pane.on{display:block}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px;margin-bottom:16px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:var(--r);padding:14px}
.card .lbl{color:var(--mut);font-size:12.5px;margin-bottom:6px}
.card .val{font-size:19px;font-weight:700}
.card .note{color:var(--mut);font-size:12.5px;margin-top:4px}
.bar{height:7px;background:var(--panel2);border-radius:4px;overflow:hidden;margin-top:9px}
.bar i{display:block;height:100%;border-radius:4px}
.sec{background:var(--panel);border:1px solid var(--line);border-radius:var(--r);
 padding:16px;margin-bottom:16px}
.sec h3{margin:0 0 4px;font-size:16px}
.sec h4{margin:16px 0 6px;font-size:14px}
.sec .hint{color:var(--mut);font-size:12.5px;margin-bottom:12px}
table.d{width:100%;border-collapse:collapse;font-size:13.5px}
table.d th{text-align:right;color:var(--mut);font-weight:600;font-size:12.5px;
 padding:8px 9px;border-bottom:1px solid var(--line);cursor:pointer;user-select:none;white-space:nowrap}
table.d th:hover{color:var(--acc)}
table.d td{padding:8px 9px;border-bottom:1px solid var(--line);vertical-align:middle}
table.d tr:hover td{background:var(--panel2)}
.tag{display:inline-block;padding:2px 8px;border-radius:10px;font-size:11.5px;white-space:nowrap}
.t-ok{background:rgba(62,207,142,.15);color:var(--ok)}
.t-warn{background:rgba(245,176,65,.15);color:var(--warn)}
.t-bad{background:rgba(239,95,107,.15);color:var(--bad)}
.t-mut{background:var(--panel2);color:var(--mut)}
.t-acc{background:rgba(91,157,255,.15);color:var(--acc)}
.mini{height:5px;background:var(--panel2);border-radius:3px;width:70px;display:inline-block;
 vertical-align:middle;margin-inline-start:7px;overflow:hidden}
.mini i{display:block;height:100%}
.mono{font-family:Consolas,monospace;font-size:12px;color:var(--mut);
 direction:ltr;display:inline-block;max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ctrl{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;align-items:center}
.ctrl input[type=text]{background:var(--panel2);border:1px solid var(--line);color:var(--txt);
 padding:7px 12px;border-radius:8px;font-family:inherit;font-size:13.5px;flex:1;min-width:180px}
.ctrl label{display:flex;align-items:center;gap:6px;color:var(--mut);font-size:13px;cursor:pointer}
.alert{border-radius:10px;padding:12px 14px;margin-bottom:10px;font-size:13.5px;border:1px solid}
.a-bad{background:rgba(239,95,107,.08);border-color:rgba(239,95,107,.3)}
.a-warn{background:rgba(245,176,65,.08);border-color:rgba(245,176,65,.3)}
.a-ok{background:rgba(62,207,142,.08);border-color:rgba(62,207,142,.3)}
.a-acc{background:rgba(91,157,255,.08);border-color:rgba(91,157,255,.3)}
.alert b{display:block;margin-bottom:3px}
ul.up{margin:8px 0 0;padding-inline-start:20px}
ul.up li{margin-bottom:7px;font-size:13.5px}
.timeline{display:flex;align-items:center;gap:0;margin:14px 0 6px;height:34px;position:relative}
.timeline .seg{flex:1;height:8px;background:var(--panel2);position:relative}
.timeline .seg:first-child{border-radius:0 4px 4px 0}
.timeline .seg:last-child{border-radius:4px 0 0 4px}
.timeline .seg.fill{background:var(--acc)}
.tlabels{display:flex;justify-content:space-between;color:var(--mut);font-size:11.5px;direction:ltr}
.ai-tier{display:flex;gap:10px;align-items:flex-start;padding:12px 0;border-bottom:1px solid var(--line)}
.ai-tier:last-child{border-bottom:0}
.ai-icon{width:34px;height:34px;border-radius:8px;display:grid;place-items:center;
 font-size:15px;font-weight:700;flex:0 0 auto}
.ai-body{flex:1;min-width:0}
.ai-body b{display:block;font-size:14px;margin-bottom:2px}
.ai-body span{color:var(--mut);font-size:13px}
.buybox{background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:12px;margin-top:10px}
.buybox .q{font-family:Consolas,monospace;font-size:12.5px;direction:ltr;text-align:left;
 background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:9px;
 margin:8px 0;word-break:break-word;white-space:pre-wrap}
.btn{background:var(--acc);border:0;color:#fff;padding:7px 14px;border-radius:7px;
 cursor:pointer;font-family:inherit;font-size:13px}
.btn.ghost{background:transparent;border:1px solid var(--line);color:var(--txt)}
.links a{color:var(--acc);text-decoration:none;font-size:13px;margin-inline-end:14px}
.links a:hover{text-decoration:underline}
footer{color:var(--mut);font-size:12.5px;text-align:center;margin-top:30px;
 padding-top:16px;border-top:1px solid var(--line)}
code{background:var(--panel2);padding:2px 6px;border-radius:5px;font-size:12.5px;direction:ltr;display:inline-block}
</style>
</head>
<body>
<div class="wrap">
<header>
  <div>
    <h1>تقرير فحص اللابتوب</h1>
    <div class="sub" id="hdr"></div>
  </div>
  <div class="sub" id="hdr2"></div>
</header>

<div class="verdict">
  <h2>هل عتادك مناسب لشغلك؟</h2>
  <div class="qrow">
    <div class="qlbl">نوع الشغل الأساسي:</div>
    <div class="chips" id="profiles"></div>
  </div>
  <div class="qrow">
    <div class="qlbl">استخدامك للذكاء الاصطناعي:</div>
    <div class="chips" id="aiuse"></div>
  </div>
  <div class="score" id="score"></div>
  <div id="bottleneck"></div>
  <table class="cmp" id="cmp"></table>
</div>

<div class="tabs" id="tabs"></div>

<div class="pane on" id="p-overview"></div>
<div class="pane" id="p-sec"></div>
<div class="pane" id="p-age"></div>
<div class="pane" id="p-ai"></div>
<div class="pane" id="p-apps"></div>
<div class="pane" id="p-bg"></div>
<div class="pane" id="p-hw"></div>
<div class="pane" id="p-storage"></div>
<div class="pane" id="p-battery"></div>
<div class="pane" id="p-upgrade"></div>
<div class="pane" id="p-history"></div>

<footer>
  تم التوليد بواسطة laptop-health.ps1 &mdash; شغّل السكربت مرة ثانية لتحديث التقرير ومقارنته بالسجل
</footer>
</div>

<script id="payload" type="application/json">__DATA__</script>
<script>
const D = JSON.parse(document.getElementById('payload').textContent);
const NOW = D.meta.nowYear || new Date().getFullYear();
const $ = s => document.querySelector(s);
const esc = s => String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const col = p => p>=85?'var(--bad)':p>=65?'var(--warn)':'var(--ok)';
const bar = (p,c) => '<div class="bar"><i style="width:'+Math.max(0,Math.min(p,100))+'%;background:'+(c||col(p))+'"></i></div>';
const mini= (p,c) => '<span class="mini"><i style="width:'+Math.max(0,Math.min(p,100))+'%;background:'+(c||col(p))+'"></i></span>';

/* ============================================================
   محرك كشف جيل المعالج وسنة إصداره
   ============================================================ */

// أجيال Intel Core التقليدية: الجيل -> سنة وصول النسخ المحمولة للأسواق
const INTEL_GEN_YEAR = {1:2010,2:2011,3:2012,4:2013,5:2015,6:2015,7:2017,8:2018,
                        9:2019,10:2020,11:2021,12:2022,13:2023,14:2024};

// موديلات AMD معروفة بأنها "إعادة تسمية" لمعمارية أقدم من رقمها
const AMD_REBADGE = {
  '7730U':2021,'7530U':2021,'7520U':2022,'7320U':2022,'7430U':2022,
  '5825U':2021,'5700U':2020,'5500U':2020,'5300U':2020,
  '7735HS':2022,'7535HS':2022,'7435HS':2022,'7235HS':2022
};

function parseCPU(rawName){
  const raw = rawName || '';
  const n = raw.replace(/\(R\)|\(TM\)|\(r\)|\(tm\)/g,' ')
               .replace(/\bCPU\b|\bProcessor\b/gi,' ')
               .replace(/@.*$/,'')
               .replace(/\s+/g,' ').trim();

  const o = {raw:raw, clean:n, vendor:'غير معروف', family:'غير معروف',
             gen:'-', year:0, npuTops:0, codename:'', notes:[], confident:false};

  let m;

  /* --- Intel Core Ultra (Series 1/2/3) --- */
  m = n.match(/Core\s*Ultra\s*(X)?\s*([3579])\s*(\d{3})\s*([A-Z]{0,3})/i);
  if(m){
    o.vendor='Intel'; o.confident=true;
    const num = parseInt(m[3],10);
    const sfx = (m[4]||'').toUpperCase();
    const series = num < 200 ? 1 : (num < 300 ? 2 : 3);
    o.family = 'Core Ultra (الجيل '+series+')';
    o.gen = 'Ultra Series '+series;
    if(series===1){
      o.year=2024; o.npuTops=11; o.codename='Meteor Lake';
      o.notes.push('أول جيل فيه NPU، لكن 11 TOPS فقط — تحت عتبة Copilot+ (40 TOPS).');
    } else if(series===2){
      if(sfx.indexOf('V')>=0){
        o.year=2024; o.npuTops=48; o.codename='Lunar Lake';
        o.notes.push('ذاكرة ملحومة بالمعالج — لا يمكن ترقية الرامات إطلاقاً في هذي المنصة.');
      } else {
        o.year=2025; o.npuTops=13; o.codename='Arrow Lake-H';
        o.notes.push('قوي في المعالجة، لكن NPU فيه 13 TOPS فقط (أضعف من Lunar Lake).');
      }
    } else {
      o.year=2026; o.npuTops=50; o.codename='Panther Lake';
    }
    return score(o);
  }

  /* --- Intel Core i3/i5/i7/i9 التقليدي --- */
  m = n.match(/Core\s*(i[3579])[\s-]*(\d{3,5})\s*([A-Z]{0,3})/i);
  if(m){
    o.vendor='Intel'; o.confident=true;
    const d = m[2];
    let gen;
    if(d.length===5) gen = parseInt(d.slice(0,2),10);
    else if(d.length===4) gen = parseInt(d.slice(0,1),10);
    else gen = 1;
    if(gen<1||gen>14) gen = 1;
    o.family = 'Core '+m[1].toLowerCase()+' (الجيل '+gen+')';
    o.gen = 'الجيل '+gen;
    o.year = INTEL_GEN_YEAR[gen] || 2010;
    o.npuTops = 0;
    if(gen<=7) o.notes.push('هذا الجيل خارج الدعم الرسمي لويندوز 11.');
    return score(o);
  }

  /* --- Intel Core 3/5/7 (التسمية الجديدة بدون Ultra) --- */
  m = n.match(/Core\s*([3579])\s*(\d{3})\s*([A-Z]{0,3})/i);
  if(m){
    o.vendor='Intel'; o.confident=true;
    o.family='Core '+m[1]+' (بدون Ultra)';
    o.gen='Series 1'; o.year=2024; o.npuTops=0;
    o.notes.push('معمارية Raptor Lake معاد تسميتها — بدون NPU.');
    return score(o);
  }

  /* --- Intel قديم جداً --- */
  m = n.match(/Core\s*2|Pentium|Celeron|Atom/i);
  if(m){
    o.vendor='Intel'; o.confident=true;
    o.family = m[0]; o.gen='فئة اقتصادية/قديمة'; o.year = 2014;
    o.notes.push('معالج فئة اقتصادية أو قديم — ضعيف لأي شغل حديث.');
    return score(o);
  }

  /* --- AMD Ryzen AI (3xx = 2024/25، 4xx = 2026) --- */
  m = n.match(/Ryzen\s*AI\s*(Max\+?)?\s*(?:PRO\s*)?([3579])\s*(?:(HX)\s*)?(\d{3})/i);
  if(m){
    o.vendor='AMD'; o.confident=true;
    const isMax = !!m[1];
    const num = parseInt(m[4],10);
    o.npuTops = 50;
    if(isMax){
      o.family='Ryzen AI Max'; o.year = num>=400?2026:2025;
      o.codename = num>=400 ? 'Strix Halo refresh' : 'Strix Halo';
      o.notes.push('ذاكرة موحّدة ضخمة تُشارَك مع كرت الشاشة — ممتاز للنماذج المحلية الكبيرة.');
    } else if(num>=400){
      o.family='Ryzen AI 400'; o.year=2026; o.codename='Gorgon Point';
      if(m[3]) o.npuTops = 60;
    } else {
      o.family='Ryzen AI 300'; o.year=2024; o.codename='Strix Point';
    }
    o.gen = o.family;
    return score(o);
  }

  /* --- AMD Ryzen التقليدي --- */
  m = n.match(/Ryzen\s*([3579])\s*(?:PRO\s*)?(\d{4})\s*([A-Z]{0,3})/i);
  if(m){
    o.vendor='AMD'; o.confident=true;
    const model = m[2] + (m[3]||'').toUpperCase();
    const series = parseInt(m[2].slice(0,1),10);
    const SER_YEAR = {2:2018,3:2019,4:2020,5:2021,6:2022,7:2023,8:2024,9:2025};
    o.family = 'Ryzen '+m[1]+' سلسلة '+series+'000';
    o.gen = 'سلسلة '+series+'000';
    o.year = SER_YEAR[series] || 2018;
    o.npuTops = (series===8 && /HS|U/.test(m[3]||'')) ? 16 : 0;

    const reb = AMD_REBADGE[model] || AMD_REBADGE[m[2]+'U'] || null;
    if(reb){
      o.year = reb;
      o.notes.push('انتبه: الرقم يوحي بسنة أحدث، لكن معماريته الفعلية من سنة '+reb+' (إعادة تسمية).');
    }
    return score(o);
  }

  /* --- Qualcomm Snapdragon X --- */
  m = n.match(/Snapdragon\s*X\s*(2)?\s*(Elite|Plus)?/i);
  if(m){
    o.vendor='Qualcomm'; o.confident=true;
    const gen2 = !!m[1];
    o.family = 'Snapdragon X'+(gen2?'2':'')+' '+(m[2]||'');
    o.gen = gen2?'الجيل 2':'الجيل 1';
    o.year = gen2?2026:2024;
    o.npuTops = gen2?80:45;
    o.notes.push('معمارية ARM — بعض برامج الأمن والأجهزة الوهمية ما تشتغل عليها أو تشتغل بمحاكاة.');
    return score(o);
  }

  /* --- Apple Silicon --- */
  m = n.match(/Apple\s*M([1-5])/i);
  if(m){
    o.vendor='Apple'; o.confident=true;
    const g = parseInt(m[1],10);
    o.family='Apple M'+g; o.gen='M'+g;
    o.year = {1:2020,2:2022,3:2023,4:2024,5:2026}[g] || 2020;
    o.npuTops = 18*g;
    return score(o);
  }

  o.notes.push('ما قدرت أحدد الجيل من اسم المعالج — تحقق يدوياً من موقع الشركة المصنّعة.');
  return score(o);
}

function score(o){
  const age = o.year ? (NOW - o.year) : 99;
  o.age = age;
  if(!o.year){ o.rating=0; o.label='غير معروف'; o.color='var(--mut)'; return o; }
  if(age<=2){ o.rating=4; o.label='حديث'; o.color='var(--ok)'; }
  else if(age<=4){ o.rating=3; o.label='جيد'; o.color='var(--ok)'; }
  else if(age<=6){ o.rating=2; o.label='متوسط العمر'; o.color='var(--warn)'; }
  else if(age<=8){ o.rating=1; o.label='قديم'; o.color='var(--warn)'; }
  else { o.rating=0; o.label='قديم جداً'; o.color='var(--bad)'; }
  return o;
}

const CPUI = parseCPU(D.cpu.name);

/* --- تقييم جيل الرامات --- */
const RAM_ERA = {
  'DDR2':{year:2006,rating:0,note:'جيل منقرض — غير قابل للترقية بشكل مفيد.'},
  'DDR3':{year:2010,rating:0,note:'جيل قديم جداً. منصة DDR3 تعني أن اللوحة نفسها من 2010-2016 تقريباً.'},
  'LPDDR4':{year:2017,rating:1,note:'جيل قديم نسبياً وغالباً ملحوم (غير قابل للترقية).'},
  'DDR4':{year:2016,rating:2,note:'ما زال مقبولاً للشغل العادي، لكنه الجيل السابق.'},
  'DDR5':{year:2021,rating:4,note:'الجيل الحالي — نطاق ترددي أعلى، مهم للمعالجات الحديثة والنماذج المحلية.'},
  'LPDDR5':{year:2021,rating:4,note:'الجيل الحالي منخفض الطاقة — سريع لكنه ملحوم وغير قابل للترقية.'}
};
const ramType = (D.ram.modules.length && D.ram.modules[0].type !== '-') ? D.ram.modules[0].type : null;
const RAMI = ramType ? (RAM_ERA[ramType] || {year:0,rating:2,note:''}) : {year:0,rating:2,note:'ما قدرت أقرأ نوع الرامات.'};

/* --- قدرات العتاد المشتقة --- */
const hasSSD  = D.disks.some(d => /SSD|NVMe/i.test(d.media + d.bus)) || D.disks.length===0;
const hasHDD  = D.disks.some(d => /HDD/i.test(d.media));
const hasNVMe = D.disks.some(d => /NVMe/i.test(d.bus));
const dGPU    = D.gpus.filter(g => g.dedicated)[0] || null;
const vramGB  = dGPU ? (dGPU.vramGB || 0) : 0;
const hasNPU  = (D.npu && D.npu.length>0) || CPUI.npuTops >= 10;
const npuTops = CPUI.npuTops;
// الذاكرة المتاحة فعلياً لتشغيل نموذج محلي
const aiMemGB = dGPU && vramGB>0 ? vramGB : Math.floor(D.ram.totalGB/2);

// سنة المنصة = الأقدم بين المعالج وتاريخ البيوس.
// نوع الذاكرة لا يدخل في هذا الحساب: جيل مثل DDR4 يمتد من 2016 حتى اليوم،
// فسنة بدايته لا تدل على عمر الجهاز. يبقى نوع الذاكرة مؤشراً نذكره كملاحظة.
const platYears = [CPUI.year, D.meta.biosYear].filter(y => y>1990);
const platYear  = platYears.length ? Math.min.apply(null, platYears) : 0;
const platAge   = platYear ? NOW - platYear : 99;

// صيغة جمع السنوات بالعربية
function years(n){
  if(n===1) return 'سنة واحدة';
  if(n===2) return 'سنتين';
  if(n>=3 && n<=10) return n+' سنوات';
  return n+' سنة';
}

/* ============================================================
   رأس الصفحة
   ============================================================ */
$('#hdr').innerHTML = esc(D.meta.model) + ' &middot; ' + esc(D.meta.os) + ' (' + esc(D.meta.osArch) + ')';
$('#hdr2').innerHTML = esc(D.meta.generated) + '<br>مدة التشغيل بدون إعادة تشغيل: ' + D.meta.uptimeHours + ' ساعة' +
  (D.meta.admin ? '' : '<br><span style="color:var(--warn)">شغّل كمسؤول لبيانات أدق</span>');

/* ============================================================
   الملفات التعريفية + استخدام الذكاء الاصطناعي
   ============================================================ */
const PROFILES = {
  office:  {label:'مكتبي ومتصفح',  ram:8,  ramGood:16, threads:4, threadsGood:8,  cpuYear:2018, gpu:false, vm:false},
  dev:     {label:'برمجة وتطوير',  ram:16, ramGood:32, threads:8, threadsGood:12, cpuYear:2020, gpu:false, vm:false},
  pentest: {label:'أمن سيبراني وأجهزة وهمية', ram:16, ramGood:32, threads:8, threadsGood:16, cpuYear:2020, gpu:false, vm:true},
  media:   {label:'مونتاج صوت وفيديو', ram:16, ramGood:32, threads:8, threadsGood:12, cpuYear:2021, gpu:true,  vm:false},
  design:  {label:'تصميم وجرافيكس', ram:16, ramGood:32, threads:6, threadsGood:10, cpuYear:2020, gpu:true,  vm:false},
  gaming:  {label:'ألعاب',          ram:16, ramGood:32, threads:6, threadsGood:12, cpuYear:2021, gpu:true,  vm:false}
};
const AIUSE = {
  none:   {label:'ما بستخدم', ram:0,  vram:0,  cpuYear:0},
  cloud:  {label:'تطبيقات سحابية (Claude / ChatGPT)', ram:16, vram:0, cpuYear:2019},
  agents: {label:'وكلاء برمجة (Claude Code / Cursor)', ram:16, vram:0, cpuYear:2021, ramGood:32},
  local:  {label:'نماذج محلية (Ollama / LM Studio)',   ram:32, vram:8, cpuYear:2022, ramGood:64}
};

let activeProfile = localStorage.getItem('lh_profile') || 'office';
let activeAi      = localStorage.getItem('lh_aiuse')   || 'cloud';
if(!PROFILES[activeProfile]) activeProfile='office';
if(!AIUSE[activeAi]) activeAi='cloud';

function chips(el, map, cur){
  $(el).innerHTML = Object.keys(map)
    .map(k => '<button data-k="'+k+'" class="'+(k===cur?'on':'')+'">'+map[k].label+'</button>').join('');
}
chips('#profiles', PROFILES, activeProfile);
chips('#aiuse', AIUSE, activeAi);

$('#profiles').addEventListener('click', e => {
  const b = e.target.closest('button'); if(!b) return;
  activeProfile = b.dataset.k;
  try{ localStorage.setItem('lh_profile', activeProfile); }catch(x){}
  chips('#profiles', PROFILES, activeProfile);
  refresh();
});
$('#aiuse').addEventListener('click', e => {
  const b = e.target.closest('button'); if(!b) return;
  activeAi = b.dataset.k;
  try{ localStorage.setItem('lh_aiuse', activeAi); }catch(x){}
  chips('#aiuse', AIUSE, activeAi);
  refresh();
});

/* ============================================================
   الحكم العام
   ============================================================ */
function renderVerdict(){
  const P = PROFILES[activeProfile];
  const A = AIUSE[activeAi];
  const needRam     = Math.max(P.ram, A.ram||0);
  const needRamGood = Math.max(P.ramGood, A.ramGood||A.ram||0);
  const needYear    = Math.max(P.cpuYear, A.cpuYear||0);

  const rows=[], issues=[];
  let s=0, max=0;
  const judge = (have,min,good) => have>=good?2 : have>=min?1 : 0;

  // 1) جيل المعالج وعمره
  let v = CPUI.year ? (CPUI.year>=needYear+2 ? 2 : CPUI.year>=needYear ? 1 : 0) : 1;
  s+=v; max+=2;
  rows.push(['جيل المعالج',
             (CPUI.year? CPUI.family+' · '+CPUI.year : 'غير معروف'),
             'من سنة '+needYear+' أو أحدث', v]);
  if(v===0) issues.push('المعالج من سنة '+CPUI.year+' ('+years(CPUI.age)+') — أقدم من المطلوب لهذا الشغل. حتى لو عدد الأنوية كافٍ، الأداء لكل نواة والتعليمات الحديثة ناقصة.');

  // 2) الرامات: الحجم
  v = judge(D.ram.totalGB, needRam, needRamGood); s+=v; max+=2;
  rows.push(['حجم الذاكرة', D.ram.totalGB+' GB', needRam+' GB حد أدنى / '+needRamGood+' GB مريح', v]);
  if(v===0) issues.push('الرامات '+D.ram.totalGB+' GB أقل من الحد الأدنى ('+needRam+' GB) — السبب الأول للتعليق.');
  else if(v===1 && D.ram.usedPct>=80) issues.push('الرامات على الحد الأدنى ومستهلكة '+D.ram.usedPct+'% الآن — تعلّق مع تعدد البرامج.');

  // 3) الرامات: الجيل
  v = RAMI.rating>=4?2 : RAMI.rating>=2?1 : 0; s+=v; max+=2;
  rows.push(['جيل الذاكرة', ramType||'غير معروف', 'DDR4 حد أدنى / DDR5 مفضّل', v]);
  if(v===0 && ramType) issues.push('الذاكرة من نوع '+ramType+' — هذا يعني أن منصة الجهاز كاملة قديمة، مو بس الرامات. الترقية داخل نفس الجهاز سقفها منخفض.');

  // 4) عدد الخيوط
  v = judge(D.cpu.threads, P.threads, P.threadsGood); s+=v; max+=2;
  rows.push(['خيوط المعالج', D.cpu.cores+' أنوية / '+D.cpu.threads+' خيوط',
             P.threads+' خيوط حد أدنى / '+P.threadsGood+' مريح', v]);
  if(v===0) issues.push('المعالج '+D.cpu.threads+' خيوط فقط — ضعيف لهذا النوع من الشغل.');

  // 5) التخزين
  v = (hasSSD && !hasHDD) ? (hasNVMe?2:1) : hasSSD ? 1 : 0; s+=v; max+=2;
  rows.push(['التخزين', hasSSD?(hasHDD?'SSD + HDD':(hasNVMe?'NVMe SSD':'SATA SSD')):'HDD ميكانيكي', 'SSD مطلوب / NVMe مفضّل', v]);
  if(v===0) issues.push('القرص ميكانيكي (HDD) — أكبر سبب منفرد لبطء فتح البرامج وتعليق النظام.');

  // 6) كرت الشاشة (للملفات التي تحتاجه)
  if(P.gpu){
    v = dGPU ? (vramGB>=8?2:1) : 0; s+=v; max+=2;
    rows.push(['كرت الشاشة', dGPU ? dGPU.name+(vramGB?' ('+vramGB+' GB)':'') : 'مدمج فقط', 'كرت منفصل 8 GB أو أكثر', v]);
    if(v===0) issues.push('ما في كرت شاشة منفصل — التصدير والمعالجة رح تكون بطيئة.');
  }

  // 7) الأجهزة الوهمية
  if(P.vm){
    v = D.cpu.virtFw?2:0; s+=v; max+=2;
    rows.push(['دعم الأجهزة الوهمية', D.cpu.virtFw?'مفعّل في BIOS':'غير مفعّل', 'VT-x / AMD-V مطلوب', v]);
    if(v===0) issues.push('خاصية Virtualization غير مفعّلة في BIOS — فعّلها قبل أي شي، مجانية وفورية.');
  }

  // 8) متطلبات الذكاء الاصطناعي
  if(activeAi==='local'){
    v = aiMemGB>=16?2 : aiMemGB>=8?1 : 0; s+=v; max+=2;
    rows.push(['ذاكرة متاحة للنماذج', aiMemGB+' GB '+(dGPU&&vramGB?'(VRAM)':'(مشتركة من الرامات)'),
               '8 GB حد أدنى / 16 GB فأكثر', v]);
    if(v===0) issues.push('الذاكرة المتاحة لتشغيل نموذج محلي '+aiMemGB+' GB فقط — رح تنحصر بنماذج صغيرة جداً وبطيئة.');
  } else if(activeAi==='agents'){
    v = D.ram.totalGB>=32?2 : D.ram.totalGB>=16?1 : 0; s+=v; max+=2;
    rows.push(['ذاكرة لوكلاء البرمجة', D.ram.totalGB+' GB', '16 GB حد أدنى / 32 GB مريح', v]);
  }

  const pct = max?Math.round((s/max)*100):0;
  const c = pct>=80?'var(--ok)':pct>=50?'var(--warn)':'var(--bad)';
  const vt = pct>=80 ? ['عتادك مناسب','الجهاز يكفي لهذا الشغل. إذا في تعليق فالسبب غالباً البرامج مو العتاد.']
           : pct>=50 ? ['عتادك على الحد','يكفي للأساسيات بس رح تحس بالبطء عند تعدد المهام. شوف تبويب الترقية.']
           : ['عتادك غير كافٍ','الجهاز أضعف من متطلبات هذا الشغل. راجع تبويب "الترقية والشراء".'];

  $('#score').innerHTML =
    '<div class="ring" style="background:conic-gradient('+c+' '+(pct*3.6)+'deg,var(--panel2) 0);color:'+c+'">' +
      '<div style="width:66px;height:66px;background:var(--panel);border-radius:50%;display:grid;place-items:center">'+pct+'%</div>' +
    '</div>' +
    '<div class="vtext"><b style="color:'+c+'">'+vt[0]+'</b><span>'+vt[1]+'</span></div>';

  $('#bottleneck').innerHTML = issues.length
    ? issues.map(i => '<div class="alert a-warn">'+i+'</div>').join('')
    : '<div class="alert a-ok">ما في عنق زجاجة واضح في العتاد لهذا الاستخدام.</div>';

  $('#cmp').innerHTML = '<tr><th>المكوّن</th><th>عندك</th><th>المطلوب</th><th>التقييم</th></tr>' +
    rows.map(r => '<tr><td>'+r[0]+'</td><td><b>'+esc(r[1])+'</b></td>'+
      '<td style="color:var(--mut)">'+esc(r[2])+'</td>'+
      '<td><span class="tag '+(r[3]===2?'t-ok':r[3]===1?'t-warn':'t-bad')+'">'+
      (r[3]===2?'ممتاز':r[3]===1?'مقبول':'ضعيف')+'</span></td></tr>').join('');

  return {needRam:needRam, needRamGood:needRamGood, needYear:needYear, pct:pct};
}

/* ============================================================
   التبويبات
   ============================================================ */
const TABS = [
  ['overview','نظرة عامة'], ['sec','فحص التعدين والتخفّي'], ['age','جيل العتاد وعمره'],
  ['ai','جاهزية الذكاء الاصطناعي'], ['apps','استهلاك البرامج'], ['bg','يشتغل بالخلفية'],
  ['hw','تفاصيل العتاد'], ['storage','التخزين'], ['battery','البطارية'],
  ['upgrade','الترقية والشراء'], ['history','السجل']
];
$('#tabs').innerHTML = TABS.map((t,i) => '<button data-t="'+t[0]+'" class="'+(i===0?'on':'')+'">'+t[1]+'</button>').join('');
$('#tabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if(!b) return;
  Array.prototype.forEach.call($('#tabs').children, x => x.classList.toggle('on', x===b));
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('on', p.id === 'p-'+b.dataset.t));
});

function table(cols, rows){
  return '<table class="d"><thead><tr>' +
    cols.map((c,i) => '<th data-i="'+i+'">'+c+'</th>').join('') +
    '</tr></thead><tbody>'+rows.join('')+'</tbody></table>';
}
const kv = rows => table(['الخاصية','القيمة'],
  rows.map(r => '<tr><td style="color:var(--mut)">'+r[0]+'</td><td><b>'+esc(r[1])+'</b></td></tr>'));

document.addEventListener('click', e => {
  const th = e.target.closest('table.d th'); if(!th) return;
  const tbl = th.closest('table'), i = +th.dataset.i;
  const dir = th.dataset.dir === 'asc' ? 'desc' : 'asc';
  Array.prototype.forEach.call(tbl.querySelectorAll('th'), x => { delete x.dataset.dir; });
  th.dataset.dir = dir;
  const body = tbl.querySelector('tbody');
  Array.prototype.slice.call(body.rows).sort((a,b) => {
    const av = a.cells[i].dataset.v != null ? a.cells[i].dataset.v : a.cells[i].innerText;
    const bv = b.cells[i].dataset.v != null ? b.cells[i].dataset.v : b.cells[i].innerText;
    const an = parseFloat(av), bn = parseFloat(bv);
    const r = (!isNaN(an) && !isNaN(bn)) ? an-bn : String(av).localeCompare(String(bv),'ar');
    return dir==='asc' ? r : -r;
  }).forEach(r => body.appendChild(r));
});

/* ============================================================
   تبويب: نظرة عامة
   ============================================================ */
function renderOverview(){
  const topRam = D.processes.slice(0,5);
  const topCpu = D.processes.slice().sort((a,b)=>b.cpuPct-a.cpuPct).slice(0,5);
  const ghosts = D.processes.filter(p => !p.visible && !p.microsoft && p.ramMB>80);

  const alerts=[];
  if(platAge>=8) alerts.push(['a-bad','منصة الجهاز قديمة',
    'أقدم مكوّن في المنصة من سنة '+platYear+' — يعني عمر الجهاز حوالي '+years(platAge)+'. هذا يحدّ من كل شي، حتى لو زدت الرامات.']);
  else if(platAge>=6) alerts.push(['a-warn','منصة الجهاز متوسطة العمر',
    'المنصة من حوالي '+platYear+'. تشتغل، بس البرمجيات الحديثة بدأت تفترض عتاد أجدد.']);
  if(D.ram.usedPct>=85) alerts.push(['a-bad','الذاكرة ممتلئة',
    D.ram.usedGB+' GB من '+D.ram.totalGB+' GB مستهلكة ('+D.ram.usedPct+'%). هذا يفسّر التعليق مباشرة.']);
  else if(D.ram.usedPct>=70) alerts.push(['a-warn','الذاكرة تحت ضغط', D.ram.usedPct+'% مستهلكة.']);
  if(ghosts.length) alerts.push(['a-warn','برامج بالخلفية بدون نافذة',
    ghosts.length+' برنامج شغّال بدون واجهة ويستهلك '+Math.round(ghosts.reduce((s,p)=>s+p.ramMB,0))+' MB.']);
  const secS = D.security || {suspects:[],poolHits:0};
  const secHigh = (secS.suspects||[]).filter(p => p.risk>=60);
  if(secHigh.length || secS.poolHits>0)
    alerts.unshift(['a-bad','مؤشرات تعدين أو تخفّي',
      (secHigh.length? secHigh.length+' برنامج بدرجة خطورة عالية' : secS.poolHits+' اتصال بمنفذ تعدين')+
      '. افتح تبويب "فحص التعدين والتخفّي".']);
  if(hasHDD) alerts.push(['a-bad','قرص ميكانيكي','في قرص HDD بالجهاز — أكبر سبب منفرد للبطء.']);
  if(D.battery.present && D.battery.healthPct>=0 && D.battery.healthPct<70)
    alerts.push(['a-warn','البطارية متآكلة','صحة البطارية '+D.battery.healthPct+'% من سعتها الأصلية.']);
  if(D.meta.uptimeHours>=120) alerts.push(['a-warn','ما انعمل إعادة تشغيل من زمان',
    Math.round(D.meta.uptimeHours/24)+' يوم. إعادة التشغيل تحرر ذاكرة كثيرة.']);
  if(!alerts.length) alerts.push(['a-ok','ما في مشاكل بارزة','المؤشرات العامة ضمن الطبيعي وقت الفحص.']);

  $('#p-overview').innerHTML =
    alerts.map(a => '<div class="alert '+a[0]+'"><b>'+a[1]+'</b>'+a[2]+'</div>').join('') +
    '<div class="grid">' +
      '<div class="card"><div class="lbl">المعالج</div><div class="val">'+esc(CPUI.family)+'</div>' +
        '<div class="note">'+(CPUI.year?'إصدار '+CPUI.year+' · عمره '+years(CPUI.age):'سنة غير معروفة')+'</div>' +
        bar(Math.max(0,100-CPUI.age*11), CPUI.color)+'</div>' +
      '<div class="card"><div class="lbl">الذاكرة</div><div class="val">'+D.ram.usedGB+' / '+D.ram.totalGB+' GB</div>' +
        '<div class="note">'+(ramType||'نوع غير معروف')+' · متاح '+D.ram.freeGB+' GB</div>'+bar(D.ram.usedPct)+'</div>' +
      '<div class="card"><div class="lbl">حمل المعالج</div><div class="val">'+D.cpu.load+'%</div>' +
        '<div class="note">'+D.cpu.cores+' أنوية / '+D.cpu.threads+' خيوط</div>'+bar(D.cpu.load)+'</div>' +
      '<div class="card"><div class="lbl">نشاط القرص</div><div class="val">'+(D.perf.diskBusyPct<0?'-':D.perf.diskBusyPct+'%')+'</div>' +
        '<div class="note">'+(hasNVMe?'NVMe':hasSSD?'SATA SSD':'HDD')+'</div>'+bar(Math.max(D.perf.diskBusyPct,0))+'</div>' +
      '<div class="card"><div class="lbl">وحدة الذكاء الاصطناعي</div>' +
        '<div class="val">'+(npuTops? npuTops+' TOPS' : (hasNPU?'موجودة':'لا يوجد'))+'</div>' +
        '<div class="note">'+(npuTops>=40?'مؤهّل لـ Copilot+':npuTops>0?'NPU ضعيف':'بدون NPU')+'</div>' +
        bar(Math.min(npuTops*2,100), npuTops>=40?'var(--ok)':'var(--warn)')+'</div>' +
      '<div class="card"><div class="lbl">البطارية</div>' +
        '<div class="val">'+(D.battery.present?(D.battery.healthPct>=0?D.battery.healthPct+'% صحة':D.battery.chargePct+'% شحن'):'لا يوجد')+'</div>' +
        '<div class="note">'+(D.battery.present?esc(D.battery.status):'-')+'</div>' +
        (D.battery.present&&D.battery.healthPct>=0?bar(D.battery.healthPct, D.battery.healthPct>=80?'var(--ok)':D.battery.healthPct>=60?'var(--warn)':'var(--bad)'):'')+'</div>' +
    '</div>' +
    '<div class="sec"><h3>أعلى 5 استهلاكاً للذاكرة</h3>' +
      topRam.map(p => '<div style="margin-bottom:9px"><div style="display:flex;justify-content:space-between;font-size:13.5px">' +
        '<span>'+esc(p.name)+(p.instances>1?' <span class="tag t-mut">'+p.instances+' عملية</span>':'')+
        (p.ai?' <span class="tag t-acc">AI</span>':'')+'</span>' +
        '<b>'+p.ramMB+' MB</b></div>'+bar(p.ramPct*3)+'</div>').join('') + '</div>' +
    '<div class="sec"><h3>أعلى 5 استهلاكاً للمعالج</h3>' +
      '<div class="hint">خلال '+D.meta.sampleSeconds+' ثانية من القياس</div>' +
      topCpu.map(p => '<div style="margin-bottom:9px"><div style="display:flex;justify-content:space-between;font-size:13.5px">' +
        '<span>'+esc(p.name)+'</span><b>'+p.cpuPct+'%</b></div>'+bar(p.cpuPct*4)+'</div>').join('') + '</div>';
}

/* ============================================================
   تبويب: جيل العتاد وعمره
   ============================================================ */
function renderAge(){
  const segs=[]; const startY = NOW-11;
  for(let y=startY; y<=NOW; y++){
    segs.push('<div class="seg'+(CPUI.year && y>=CPUI.year ? ' fill':'')+'" title="'+y+'"></div>');
  }

  const verdict = CPUI.rating>=3
    ? ['a-ok','المعالج حديث','جيل المعالج ضمن آخر '+years(CPUI.age)+' — يشغّل البرمجيات الحديثة بدون مشاكل معمارية.']
    : CPUI.rating===2
    ? ['a-warn','المعالج متوسط العمر','عمر المعالج '+years(CPUI.age)+'. يشتغل، لكنه يفتقد تحسينات الأداء وكفاءة الطاقة في الأجيال الأحدث.']
    : CPUI.rating===1
    ? ['a-warn','المعالج قديم','عمر المعالج '+years(CPUI.age)+'. رح تحس بالبطء مع البرمجيات الحديثة حتى لو عدد الأنوية يبدو كافياً.']
    : CPUI.year
    ? ['a-bad','المعالج قديم جداً','عمر المعالج '+years(CPUI.age)+'. عدد الأنوية هنا مضلل — نواة حديثة واحدة تعادل تقريباً نواتين من هذا الجيل في الشغل اليومي.']
    : ['a-warn','ما قدرت أحدد الجيل','اسم المعالج ما طابق أي نمط معروف. تحقق يدوياً.'];

  const notes = CPUI.notes.concat(RAMI.note?[RAMI.note]:[]);

  $('#p-age').innerHTML =
    '<div class="alert '+verdict[0]+'"><b>'+verdict[1]+'</b>'+verdict[2]+'</div>' +
    '<div class="sec"><h3>عمر المعالج على خط الزمن</h3>' +
      '<div class="hint">الجزء الملوّن = من سنة إصدار معالجك إلى اليوم</div>' +
      '<div class="timeline">'+segs.join('')+'</div>' +
      '<div class="tlabels"><span>'+startY+'</span><span>'+NOW+'</span></div>' +
      kv([
        ['اسم المعالج كما يقرأه ويندوز', D.cpu.name],
        ['الشركة', CPUI.vendor],
        ['العائلة / الجيل', CPUI.family],
        ['الاسم الكودي', CPUI.codename || '-'],
        ['سنة الإصدار التقريبية', CPUI.year || 'غير معروفة'],
        ['العمر', CPUI.year ? years(CPUI.age) : '-'],
        ['التقييم', CPUI.label]
      ]) +
    '</div>' +
    '<div class="sec"><h3>عمر باقي المنصة</h3>' +
      '<div class="hint">الجهاز بعمر أقدم مكوّن فيه، مو بأحدث مكوّن</div>' +
      kv([
        ['نوع الذاكرة', (ramType||'غير معروف') + (RAMI.year?' (بدأ حوالي '+RAMI.year+')':'')],
        ['تاريخ BIOS', D.meta.biosDate],
        ['تاريخ تثبيت ويندوز', D.meta.installDate],
        ['نظام التشغيل', D.meta.isWin11 ? 'ويندوز 11' : 'ويندوز 10 أو أقدم'],
        ['TPM', D.tpm.present ? ('إصدار '+D.tpm.version+(D.tpm.enabled?' · مفعّل':' · معطّل')) : 'غير موجود'],
        ['سنة المنصة التقديرية', platYear || 'غير معروفة'],
        ['عمر المنصة', platYear ? years(platAge) : '-']
      ]) +
      (!D.tpm.present || D.tpm.version.indexOf('2.0')<0
        ? '<div class="alert a-warn" style="margin-top:12px">ما في TPM 2.0 — هذا شرط أساسي لويندوز 11 ولبعض أدوات الأمن والتشفير الحديثة.</div>' : '') +
    '</div>' +
    (notes.length ? '<div class="sec"><h3>ملاحظات على هذا العتاد تحديداً</h3>' +
      '<ul class="up">'+notes.map(x => '<li>'+x+'</li>').join('')+'</ul></div>' : '') +
    '<div class="sec"><h3>ليش عدد الأنوية لحاله مو كافي؟</h3>' +
      '<ul class="up">' +
      '<li><b>الأداء لكل نواة</b> — نواة من 2025 تنجز في نفس الثانية ضعف ما تنجزه نواة من 2016 تقريباً. أغلب البرامج اليومية (المتصفح، محرر الكود) تعتمد على سرعة النواة الواحدة أكثر من عددها.</li>' +
      '<li><b>مجموعات التعليمات</b> — المعالجات الحديثة فيها تعليمات متجهية (AVX-512، AMX، VNNI) تسرّع التشفير وضغط البيانات والذكاء الاصطناعي عشرات المرات. المعالجات القديمة تنفّذ نفس العملية بالطريقة البطيئة.</li>' +
      '<li><b>النطاق الترددي للذاكرة</b> — DDR3 يوصل حوالي 12-17 GB/s، وDDR5 يتجاوز 80 GB/s. مع الأجهزة الوهمية والنماذج المحلية، هذا الفرق يُحسّ مباشرة.</li>' +
      '<li><b>كفاءة الطاقة</b> — نفس الشغل على معالج قديم يستهلك ضعف الطاقة ويولّد ضعف الحرارة، فيدخل المعالج في خفض تردد حراري ويبطّئ أكثر.</li>' +
      '<li><b>الدعم الرسمي</b> — معالجات ما قبل الجيل الثامن من Intel خارج قائمة ويندوز 11 المدعومة، وبعض البرمجيات بدأت ترفع حدّها الأدنى.</li>' +
      '</ul>' +
    '</div>';
}

/* ============================================================
   تبويب: جاهزية الذكاء الاصطناعي
   ============================================================ */
function renderAI(){
  // المستوى 1: تطبيقات سحابية
  const t1 = D.ram.totalGB>=16 ? 2 : D.ram.totalGB>=8 ? 1 : 0;
  // المستوى 2: وكلاء برمجة
  const t2 = (D.ram.totalGB>=32 && hasSSD && D.cpu.threads>=8) ? 2
           : (D.ram.totalGB>=16 && hasSSD) ? 1 : 0;
  // المستوى 3: نماذج محلية
  const t3 = aiMemGB>=24 ? 2 : aiMemGB>=8 ? 1 : 0;

  const TIER = [
    {n:1, s:t1, title:'تطبيقات الذكاء الاصطناعي السحابية',
     sub:'Claude Desktop، ChatGPT Desktop، Copilot، المساعدات داخل المتصفح',
     good:'الجهاز يشغّلها بسلاسة. هذي التطبيقات واجهات فقط — المعالجة الحقيقية تصير على سيرفرات الشركة، فما تحتاج عتاد قوي.',
     ok:'تشتغل، لكن مع '+D.ram.totalGB+' GB رامات رح تحس بالضغط لو فتحتها مع متصفح فيه تبويبات كثيرة. هذي التطبيقات مبنية على Electron ويستهلك الواحد منها 300-800 MB.',
     bad:'رامات '+D.ram.totalGB+' GB قليلة. التطبيق نفسه يشتغل، بس مع المتصفح رح يبدأ الويندوز يستخدم ملف الترحيل على القرص وتصير الواجهة متقطعة.'},
    {n:2, s:t2, title:'وكلاء الذكاء الاصطناعي ومساعدات البرمجة',
     sub:'Claude Code، Cursor، Windsurf، الوكلاء اللي يشغّلون أوامر وملفات',
     good:'مناسب. هذي الأدوات تفتح عمليات فرعية كثيرة (طرفية، فهرسة ملفات، حاويات، متصفح)، و'+D.ram.totalGB+' GB مع قرص سريع يستوعبها.',
     ok:'يشتغل بس على الحد. الوكيل لما يفهرس مشروع كبير أو يشغّل بناء، رح يزاحم باقي برامجك على الذاكرة. القرص السريع هنا مهم بقدر الرامات.',
     bad:'غير كافٍ. الوكلاء يفتحون عمليات متوازية ويقرأون آلاف الملفات — '+(hasHDD?'القرص الميكانيكي رح يخنق العملية':'الرامات الحالية رح تمتلئ بسرعة')+'.'},
    {n:3, s:t3, title:'تشغيل النماذج محلياً على جهازك',
     sub:'Ollama، LM Studio، GPT4All، AnythingLLM',
     good:'ممتاز. عندك '+aiMemGB+' GB متاحة للنموذج — تكفي للفئات المتوسطة والكبيرة بسرعة معقولة.',
     ok:'محدود. '+aiMemGB+' GB متاحة — تشغّل النماذج الصغيرة المضغوطة فقط، والسرعة رح تكون متواضعة.',
     bad:'غير عملي. '+aiMemGB+' GB فقط متاحة للنموذج. تقدر تجرّب نماذج 1-3 مليار معامل، بس الجودة ضعيفة والسرعة بطيئة.'}
  ];

  const rows = TIER.map(t => {
    const c = t.s===2?'var(--ok)':t.s===1?'var(--warn)':'var(--bad)';
    const bg = t.s===2?'rgba(62,207,142,.15)':t.s===1?'rgba(245,176,65,.15)':'rgba(239,95,107,.15)';
    const txt = t.s===2?t.good:t.s===1?t.ok:t.bad;
    const lbl = t.s===2?'جاهز':t.s===1?'على الحد':'غير كافٍ';
    return '<div class="ai-tier">' +
      '<div class="ai-icon" style="background:'+bg+';color:'+c+'">'+t.n+'</div>' +
      '<div class="ai-body"><b>'+t.title+' <span class="tag" style="background:'+bg+';color:'+c+'">'+lbl+'</span></b>' +
      '<span style="display:block;margin-bottom:5px;font-size:12.5px">'+t.sub+'</span>' +
      '<span>'+txt+'</span></div></div>';
  }).join('');

  // جدول أحجام النماذج المحلية
  const SIZES = [
    ['1 - 3 مليار', 4,  'نماذج صغيرة للتلخيص والأسئلة البسيطة'],
    ['7 - 8 مليار', 8,  'الفئة الأكثر استخداماً — محادثة وبرمجة بسيطة'],
    ['13 - 14 مليار',12, 'جودة أعلى محسوسة في الاستدلال'],
    ['20 - 30 مليار',24, 'قريبة من النماذج السحابية المتوسطة'],
    ['70 مليار فأكثر',48, 'تحتاج ذاكرة موحّدة ضخمة أو كرت احترافي']
  ];
  const sizeRows = SIZES.map(s => {
    const ok = aiMemGB >= s[1];
    return '<tr><td><b>'+s[0]+'</b></td>' +
      '<td data-v="'+s[1]+'">'+s[1]+' GB</td>' +
      '<td>'+(ok?'<span class="tag t-ok">يشتغل عندك</span>':'<span class="tag t-bad">ما يكفي</span>')+'</td>' +
      '<td style="color:var(--mut)">'+s[2]+'</td></tr>';
  });

  const aiProcs = D.processes.filter(p => p.ai);

  $('#p-ai').innerHTML =
    '<div class="sec"><h3>ثلاث مستويات مختلفة — لا تخلط بينها</h3>' +
      '<div class="hint">"تشغيل الذكاء الاصطناعي" مو شي واحد. كل مستوى له متطلبات عتاد مختلفة تماماً.</div>' +
      rows +
    '</div>' +
    '<div class="sec"><h3>الذاكرة المتاحة لتشغيل النماذج محلياً</h3>' +
      '<div class="hint">' +
        (dGPU && vramGB ? 'عندك كرت منفصل بذاكرة '+vramGB+' GB — هذا هو السقف الفعلي للنموذج.'
         : 'ما في كرت منفصل بذاكرة مستقلة، فالنموذج رح يشتغل على الرامات المشتركة. التقدير: حوالي نصف الرامات ('+aiMemGB+' GB) لأن الويندوز وبرامجك يحتاجون الباقي.') +
      '</div>' +
      table(['حجم النموذج','الذاكرة المطلوبة تقريباً','عندك؟','الاستخدام'], sizeRows) +
      '<div class="hint" style="margin-top:10px">الأرقام للنماذج المضغوطة (quantized 4-bit) — وهي الصيغة الافتراضية في Ollama وLM Studio.</div>' +
    '</div>' +
    '<div class="sec"><h3>وحدة المعالجة العصبية (NPU)</h3>' +
      kv([
        ['NPU مكتشفة في الجهاز', (D.npu && D.npu.length) ? D.npu.join(' / ') : 'لا يوجد'],
        ['قدرة NPU التقديرية', npuTops ? npuTops+' TOPS' : 'غير متاحة'],
        ['مؤهّل لـ Copilot+ PC', npuTops>=40 ? 'نعم' : 'لا (يتطلب 40 TOPS فأكثر)']
      ]) +
      '<div class="alert a-acc" style="margin-top:12px"><b>انتبه لهذي النقطة</b>' +
      'وجود NPU لا يعني أن Ollama أو LM Studio رح يصيرون أسرع. الـ NPU اليوم تستخدمه خصائص ويندوز المدمجة ' +
      '(مؤثرات الكاميرا، الترجمة الفورية، بعض خصائص Copilot) وبعض التطبيقات المخصصة. ' +
      'أما تشغيل النماذج المفتوحة فما زال يعتمد على كرت الشاشة أو المعالج. ' +
      'لا تشتري جهازاً لأجل رقم TOPS إذا كان هدفك تشغيل نماذج مفتوحة محلياً — الأولوية لحجم ذاكرة كرت الشاشة.</div>' +
    '</div>' +
    (aiProcs.length ? '<div class="sec"><h3>برامج ذكاء اصطناعي شغالة عندك الآن ('+aiProcs.length+')</h3>' +
      table(['البرنامج','الذاكرة','المعالج','الحالة'], aiProcs.map(p => '<tr>' +
        '<td><b>'+esc(p.name)+'</b><div class="mono">'+esc(p.desc)+'</div></td>' +
        '<td data-v="'+p.ramMB+'">'+p.ramMB+' MB'+mini(p.ramPct*3)+'</td>' +
        '<td data-v="'+p.cpuPct+'">'+p.cpuPct+'%</td>' +
        '<td>'+(p.visible?'<span class="tag t-acc">واجهة مفتوحة</span>':'<span class="tag t-mut">خلفية</span>')+'</td></tr>')) +
      '</div>' : '');
}

/* ============================================================
   تبويب: فحص التعدين والتخفّي
   ============================================================ */
function renderSec(){
  const S = D.security || {suspects:[],persistSusp:[],poolHits:0,scanned:0};
  const sus = S.suspects || [];
  const high = sus.filter(p => p.risk>=60);
  const mid  = sus.filter(p => p.risk>=25 && p.risk<60);

  const SIGTXT = {valid:'موقّع رقمياً', unsigned:'غير موقّع', invalid:'توقيع غير صالح',
                  skipped:'ملف نظام (لم يُفحص)', unknown:'تعذّر الفحص'};
  const SIGTAG = {valid:'t-ok', unsigned:'t-warn', invalid:'t-bad',
                  skipped:'t-mut', unknown:'t-mut'};

  let banner;
  if(high.length) banner = ['a-bad','مؤشرات قوية — راجعها فوراً',
    high.length+' برنامج حصل على درجة خطورة عالية. هذا لا يثبت وجود تعدين بشكل قاطع، لكنه يستدعي فحصاً يدوياً الآن.'];
  else if(S.poolHits>0) banner = ['a-bad','اتصال بمنفذ تعدين',
    'في '+S.poolHits+' عملية متصلة بمنفذ يُستخدم في مجمّعات التعدين. راجع الجدول تحت.'];
  else if(mid.length) banner = ['a-warn','مؤشرات تستحق المراجعة',
    mid.length+' برنامج فيه خصائص غير معتادة (غير موقّع، أو مسار غريب، أو استهلاك ثابت مرتفع). أغلبها غالباً شرعي، بس تستاهل نظرة.'];
  else banner = ['a-ok','ما ظهرت مؤشرات تعدين',
    'فحصت '+S.scanned+' برنامج وما طلع شي يطابق أنماط التعدين أو التخفّي. راجع حدود هذا الفحص في آخر الصفحة.'];

  const rowOf = p =>
    '<tr><td><b>'+esc(p.name)+'</b>'+(p.instances>1?' <span class="tag t-mut">'+p.instances+'</span>':'') +
      ((p.poolPorts&&p.poolPorts.length)?' <span class="tag t-bad">منفذ تعدين</span>':'') +
      '<div class="mono">'+esc(p.path)+'</div></td>' +
    '<td data-v="'+p.risk+'"><span class="tag '+(p.risk>=60?'t-bad':'t-warn')+'">'+p.risk+'</span></td>' +
    '<td data-v="'+(p.avgLifeCpu||0)+'">'+(p.avgLifeCpu>=0?p.avgLifeCpu+'%':'-')+
      (p.lifeHours>=0?'<div class="mono">خلال '+p.lifeHours+' ساعة</div>':'')+'</td>' +
    '<td data-v="'+p.cpuPct+'">'+p.cpuPct+'%</td>' +
    '<td data-v="'+(p.gpuPct||0)+'">'+(p.gpuPct?p.gpuPct+'%':'-')+'</td>' +
    '<td><span class="tag '+(SIGTAG[p.signature]||'t-mut')+'">'+(SIGTXT[p.signature]||p.signature)+'</span></td>' +
    '<td>'+(p.riskWhy&&p.riskWhy.length
      ? '<ul style="margin:0;padding-inline-start:16px">'+p.riskWhy.map(r=>'<li style="font-size:12.5px">'+esc(r)+'</li>').join('')+'</ul>'
      : '-')+
      ((p.peers&&p.peers.length)?'<div class="mono" style="margin-top:4px">'+esc(p.peers.join('  '))+'</div>':'')+'</td></tr>';

  const persist = S.persistSusp||[];

  $('#p-sec').innerHTML =
    '<div class="alert '+banner[0]+'"><b>'+banner[1]+'</b>'+banner[2]+'</div>' +

    (sus.length
      ? '<div class="sec"><h3>برامج حصلت على درجة خطورة ('+sus.length+')</h3>' +
        '<div class="hint">الدرجة تجميعية من عدة مؤشرات. 60 فأكثر = يستحق فحصاً فورياً، 25-59 = يستحق نظرة. ' +
        'الدرجة ليست حكماً نهائياً — برامج شرعية كثيرة غير موقّعة أو تستهلك معالجاً باستمرار.</div>' +
        table(['البرنامج والمسار','الدرجة','معدل الاستهلاك طوال عمره','الاستهلاك الآن','كرت الشاشة','التوقيع','لماذا؟'],
              sus.map(rowOf)) +
        '</div>'
      : '') +

    (persist.length
      ? '<div class="sec"><h3>مداخل تشغيل تلقائي مشبوهة ('+persist.length+')</h3>' +
        '<div class="hint">المعدّن لا يكفيه أن يعمل مرة — لازم يرجع بعد كل إعادة تشغيل. هنا مداخل إقلاع أو مهام مجدولة تشير لمسارات مؤقتة أو تستخدم أوامر مخفية.</div>' +
        table(['النوع','الاسم','الأمر'], persist.map(x => '<tr>' +
          '<td><span class="tag t-warn">'+esc(x.kind)+'</span></td>' +
          '<td><span class="mono" style="color:var(--txt)">'+esc(x.name)+'</span></td>' +
          '<td><span class="mono">'+esc(x.detail)+'</span></td></tr>')) +
        '</div>'
      : '') +

    '<div class="sec"><h3>شو فحصت بالضبط؟</h3>' +
      '<div class="hint">كل مؤشر لحاله ضعيف. القوة في اجتماع عدة مؤشرات على نفس البرنامج.</div>' +
      table(['المؤشر','كيف يكشف التعدين','حالته في هذا الفحص'], [
        ['معدل الاستهلاك طوال عمر العملية',
         'البرنامج العادي يرتفع وينخفض. المعدّن يبقى ثابتاً على استهلاك مرتفع لساعات. هذا يكشف المعدّن الذي يخفّض استهلاكه لحظة فتح Task Manager، لأن المعدل التراكمي يفضحه.',
         '<span class="tag t-ok">فُحص</span>'],
        ['التوقيع الرقمي',
         'البرامج التجارية موقّعة من ناشرها. ملف تنفيذي غير موقّع يعمل بالخلفية من مجلد غريب مؤشر قوي.',
         S.sigChecked ? '<span class="tag t-ok">فُحص '+S.sigChecked+' ملف</span>' : '<span class="tag t-mut">لم يُفحص</span>'],
        ['انتحال أسماء عمليات النظام',
         'أشهر حيلة: تسمية المعدّن svchost.exe أو dwm.exe. الاسم مألوف فما حدا ينتبه — لكن المسار يفضحه، لأن الأصلي يعمل من System32 فقط.',
         '<span class="tag t-ok">فُحص</span>'],
        ['مسار التشغيل',
         'البرامج المثبّتة تعمل من Program Files. المعدّن غالباً من Temp أو AppData أو ProgramData لأنه ما يحتاج صلاحيات مسؤول هناك.',
         '<span class="tag t-ok">فُحص</span>'],
        ['منافذ مجمّعات التعدين',
         'المعدّن لازم يتصل بمجمّع ليستلم العمل ويرسل النتائج. بروتوكول Stratum يستخدم منافذ معروفة مثل 3333 و4444 و5555.',
         S.netAvailable ? '<span class="tag t-ok">فُحص</span>' : '<span class="tag t-mut">غير متاح</span>'],
        ['استهلاك كرت الشاشة',
         'تعدين العملات الكبيرة يصير على كرت الشاشة مو المعالج. استهلاك مرتفع للكرت بدون نافذة مفتوحة ولا لعبة شغالة مؤشر مباشر.',
         S.gpuAvailable ? '<span class="tag t-ok">فُحص</span>' : '<span class="tag t-mut">عدادات الكرت غير متاحة</span>'],
        ['مداخل البقاء بعد إعادة التشغيل',
         'المعدّن يثبّت نفسه في الإقلاع أو في مهمة مجدولة بنافذة مخفية ليرجع تلقائياً.',
         '<span class="tag t-ok">فُحص</span>']
      ].map(r => '<tr><td><b>'+r[0]+'</b></td><td style="color:var(--mut);font-size:12.5px">'+r[1]+'</td><td>'+r[2]+'</td></tr>')) +
    '</div>' +

    '<div class="sec"><h3>حدود هذا الفحص — اقرأها قبل ما تستنتج</h3>' +
      '<div class="alert a-warn"><b>هذا فحص فرز، مو مضاد فيروسات</b>' +
      'يعتمد على سلوك ظاهر فقط: الاسم، المسار، التوقيع، الاستهلاك، الاتصالات. ما فيه قاعدة بيانات بصمات ولا تحليل للملفات نفسها.</div>' +
      '<ul class="up">' +
      '<li><b>التعدين داخل المتصفح ما يظهر كبرنامج مستقل</b> — إذا كان في سكربت تعدين في موقع أو إضافة متصفح، رح يظهر الاستهلاك على عملية المتصفح نفسها وهي موقّعة ومسارها سليم. لكشفه: افتح Task Manager داخل المتصفح نفسه (Shift+Esc في كروم) وشوف أي تبويب يستهلك.</li>' +
      '<li><b>الحقن داخل عملية شرعية</b> — البرمجيات المتقدمة تحقن نفسها داخل explorer.exe أو svchost.exe بدل ما تفتح عملية باسمها. هذا الفحص ما يكشفه، ويحتاج أدوات متخصصة.</li>' +
      '<li><b>الـ Rootkit يخفي نفسه عن ويندوز أصلاً</b> — إذا كان شي يخفي نفسه على مستوى النواة، فهو مخفي عن هذا السكربت مثل ما هو مخفي عن Task Manager.</li>' +
      '<li><b>عينة '+(S.sampleSec||10)+' ثواني قصيرة</b> للاستهلاك اللحظي. لهذا الاعتماد الأساسي هنا على معدل العمر التراكمي، وهو أصدق.</li>' +
      '<li><b>إيجابيات كاذبة متوقعة</b> — أدوات المطورين وبرامج الضغط والترميز والنسخ الاحتياطي تستهلك معالجاً باستمرار. وبرامج مفتوحة المصدر كثيرة غير موقّعة. لا تحذف شيئاً بناءً على الدرجة وحدها.</li>' +
      (S.sigBudgetHit ? '<li><b>انتهت حصة فحص التوقيع</b> — عدد البرامج كبير فما فُحصت كلها. شغّل السكربت مرة ثانية بعد إغلاق بعض البرامج لتغطية أوسع.</li>' : '') +
      '</ul>' +
    '</div>' +

    '<div class="sec"><h3>إذا طلع شي مشبوه — شو تعمل بالترتيب</h3>' +
      '<ul class="up">' +
      '<li><b>لا تحذف شي فوراً.</b> أول خطوة: انسخ اسم الملف ومساره وابحث عنهما. كثير من النتائج رح تكون برامج شرعية.</li>' +
      '<li><b>ارفع الملف على VirusTotal</b> — <code>virustotal.com</code> يفحصه بأكثر من 70 محرك. هذا أسرع طريقة لحسم الموضوع.</li>' +
      '<li><b>شوف من شغّله</b> — نزّل Process Explorer من Microsoft Sysinternals، يعرض شجرة العمليات فتشوف مين الأب الذي أطلق العملية. إذا طلع الأب <code>powershell.exe</code> أو <code>mshta.exe</code>، هذا مؤشر قوي.</li>' +
      '<li><b>شغّل فحصاً خارج النظام</b> — من إعدادات أمن ويندوز اختر Microsoft Defender Offline Scan. يفحص قبل إقلاع الويندوز، فيكشف ما يختبئ بعد الإقلاع.</li>' +
      '<li><b>افحص بمحرك ثانٍ</b> — Malwarebytes أو ESET Online Scanner. محركان مختلفان أفضل من واحد.</li>' +
      '<li><b>راجع إضافات المتصفح</b> — إذا الاستهلاك على المتصفح، عطّل الإضافات واحدة واحدة.</li>' +
      '<li><b>غيّر كلمات السر من جهاز آخر</b> إذا تأكد وجود برمجية خبيثة — أغلبها يسرق بيانات إضافة للتعدين.</li>' +
      '</ul>' +
      '<div class="hint" style="margin-top:10px">شغّل السكربت والجهاز فاضي (بدون ما تفتح شي) وبعدها وأنت شغّال، وقارن بين المرتين من تبويب السجل. البرنامج الذي يستهلك بنفس المعدل في الحالتين هو الأجدر بالشك.</div>' +
    '</div>';
}

/* ============================================================
   تبويب: استهلاك البرامج
   ============================================================ */
(function(){
  const rows = D.processes.map(p =>
    '<tr data-ms="'+(p.microsoft?1:0)+'" data-vis="'+(p.visible?1:0)+'" data-n="'+esc(p.name.toLowerCase())+'">' +
    '<td><b>'+esc(p.name)+'</b>'+(p.instances>1?' <span class="tag t-mut">'+p.instances+'</span>':'') +
        (p.ai?' <span class="tag t-acc">AI</span>':'')+'<div class="mono">'+esc(p.desc)+'</div></td>' +
    '<td data-v="'+p.ramMB+'">'+p.ramMB+' MB'+mini(p.ramPct*3)+'</td>' +
    '<td data-v="'+p.cpuPct+'">'+p.cpuPct+'%'+mini(p.cpuPct*4)+'</td>' +
    '<td data-v="'+p.ioMBs+'">'+p.ioMBs+' MB/s</td>' +
    '<td data-v="'+p.power+'"><span class="tag '+(p.power>=15?'t-bad':p.power>=5?'t-warn':'t-ok')+'">' +
      (p.power>=15?'عالي':p.power>=5?'متوسط':'منخفض')+'</span></td>' +
    '<td>'+(p.visible?'<span class="tag t-acc">واجهة مفتوحة</span>':'<span class="tag t-mut">خلفية</span>')+'</td>' +
    '<td>'+esc(p.company)+'</td></tr>');

  $('#p-apps').innerHTML =
    '<div class="sec"><h3>استهلاك كل برنامج</h3>' +
      '<div class="hint">اضغط على عنوان أي عمود للترتيب. "مؤشر الطاقة" تقدير محسوب من المعالج والقرص والذاكرة — مو قراءة واط فعلية.</div>' +
      '<div class="ctrl">' +
        '<input type="text" id="fq" placeholder="ابحث عن برنامج...">' +
        '<label><input type="checkbox" id="fms"> أخفِ عمليات ويندوز</label>' +
        '<label><input type="checkbox" id="fbg"> اعرض الخلفية فقط</label>' +
      '</div>' +
      table(['البرنامج','الذاكرة','المعالج','القرص','مؤشر الطاقة','الحالة','الناشر'], rows) +
    '</div>';

  const apply = () => {
    const q = $('#fq').value.trim().toLowerCase();
    const ms = $('#fms').checked, bg = $('#fbg').checked;
    $('#p-apps').querySelectorAll('tbody tr').forEach(tr => {
      let ok = !q || tr.dataset.n.indexOf(q) !== -1;
      if(ms && tr.dataset.ms==='1') ok = false;
      if(bg && tr.dataset.vis==='1') ok = false;
      tr.style.display = ok ? '' : 'none';
    });
  };
  ['fq','fms','fbg'].forEach(id => {
    $('#'+id).addEventListener('input', apply);
    $('#'+id).addEventListener('change', apply);
  });
})();

/* ============================================================
   تبويب: يشتغل بالخلفية
   ============================================================ */
(function(){
  const ghosts = D.processes.filter(p => !p.visible && !p.microsoft).sort((a,b)=>b.ramMB-a.ramMB);
  const tot = Math.round(ghosts.reduce((s,p)=>s+p.ramMB,0));

  $('#p-bg').innerHTML =
    '<div class="alert '+(tot>1500?'a-bad':tot>600?'a-warn':'a-ok')+'">' +
      '<b>'+ghosts.length+' برنامج يشتغل بالخلفية بدون نافذة مفتوحة</b>' +
      'مجموع ما يستهلكه من الذاكرة: '+tot+' MB ('+(tot/1024).toFixed(1)+' GB من أصل '+D.ram.totalGB+' GB). ' +
      'هذي البرامج مو تابعة لويندوز — راجعها وشوف شو منها فعلاً بتحتاجه.</div>' +
    '<div class="sec"><h3>برامج شغالة بالخلفية (غير تابعة لويندوز)</h3>' +
      '<div class="hint">ملاحظة: بعضها ضروري (تعريفات، مضاد فيروسات). لا تغلق شي قبل ما تعرف شو هو.</div>' +
      table(['البرنامج','الذاكرة','المعالج','الناشر','المسار'], ghosts.map(p => '<tr>' +
        '<td><b>'+esc(p.name)+'</b>'+(p.ai?' <span class="tag t-acc">AI</span>':'')+'<div class="mono">'+esc(p.desc)+'</div></td>' +
        '<td data-v="'+p.ramMB+'">'+p.ramMB+' MB'+mini(p.ramPct*3)+'</td>' +
        '<td data-v="'+p.cpuPct+'">'+p.cpuPct+'%</td>' +
        '<td>'+esc(p.company)+'</td>' +
        '<td><span class="mono">'+esc(p.path)+'</span></td></tr>')) +
    '</div>' +
    '<div class="sec"><h3>برامج تبدأ مع تشغيل الويندوز ('+D.startup.length+')</h3>' +
      '<div class="hint">لتعطيل أي واحد: Task Manager ثم تبويب Startup. أو <code>taskmgr /7 /startup</code></div>' +
      table(['البرنامج','شغّال الآن','المكان','الأمر'], D.startup.map(s => '<tr>' +
        '<td><b>'+esc(s.name)+'</b></td>' +
        '<td data-v="'+(s.running?1:0)+'">'+(s.running?'<span class="tag t-warn">نعم</span>':'<span class="tag t-mut">لا</span>')+'</td>' +
        '<td style="color:var(--mut);font-size:12.5px">'+esc(s.location)+'</td>' +
        '<td><span class="mono">'+esc(s.command)+'</span></td></tr>')) +
    '</div>' +
    '<div class="sec"><h3>خدمات تلقائية من طرف ثالث ('+D.services.length+')</h3>' +
      '<div class="hint">خدمات غير تابعة للويندوز تبدأ تلقائياً. لإدارتها: <code>services.msc</code></div>' +
      table(['الخدمة','الحالة','المسار'], D.services.map(s => '<tr>' +
        '<td><b>'+esc(s.name)+'</b><div class="mono">'+esc(s.short)+'</div></td>' +
        '<td>'+(s.state==='Running'?'<span class="tag t-warn">تعمل</span>':'<span class="tag t-mut">متوقفة</span>')+'</td>' +
        '<td><span class="mono">'+esc(s.path)+'</span></td></tr>')) +
    '</div>' +
    (D.tasks.length ? '<div class="sec"><h3>مهام مجدولة من طرف ثالث ('+D.tasks.length+')</h3>' +
      '<div class="hint">لإدارتها: <code>taskschd.msc</code></div>' +
      table(['المهمة','المسار','آخر تشغيل'], D.tasks.map(t => '<tr>' +
        '<td><b>'+esc(t.name)+'</b></td><td><span class="mono">'+esc(t.path)+'</span></td>' +
        '<td>'+esc(t.lastRun)+'</td></tr>')) + '</div>' : '');
})();

/* ============================================================
   تبويب: تفاصيل العتاد
   ============================================================ */
(function(){
  const freeSlots = Math.max(D.ram.slotsTotal - D.ram.slotsUsed, 0);
  $('#p-hw').innerHTML =
    '<div class="sec"><h3>المعالج</h3>' +
      kv([
        ['الاسم', D.cpu.name],
        ['العائلة والجيل', CPUI.family + (CPUI.year?' · '+CPUI.year:'')],
        ['الأنوية الفعلية', D.cpu.cores],
        ['الخيوط المنطقية', D.cpu.threads],
        ['التردد الأقصى', D.cpu.maxClock + ' MHz'],
        ['التردد الحالي', D.cpu.curClock + ' MHz'],
        ['ذاكرة L2 / L3', D.cpu.l2 + ' MB / ' + D.cpu.l3 + ' MB'],
        ['دعم الأجهزة الوهمية', D.cpu.virtFw ? 'مفعّل' : 'غير مفعّل في BIOS'],
        ['Hyper-V نشط', D.cpu.hypervisor ? 'نعم' : 'لا']
      ]) + '</div>' +
    '<div class="sec"><h3>الذاكرة</h3>' +
      '<div class="hint">السلوتات المستخدمة: '+D.ram.slotsUsed+' من '+D.ram.slotsTotal +
        (freeSlots ? ' — في '+freeSlots+' سلوت فاضي' : ' — كلها ممتلئة') +
        (D.ram.maxCapacityGB ? ' · الحد الأقصى المدعوم: '+D.ram.maxCapacityGB+' GB' : '') + '</div>' +
      (D.ram.modules.length
        ? table(['السلوت','الحجم','النوع','السرعة','السرعة الفعلية','الشركة','رقم القطعة'],
            D.ram.modules.map(m => '<tr><td><b>'+esc(m.slot)+'</b></td><td data-v="'+m.sizeGB+'">'+m.sizeGB+' GB</td>' +
            '<td>'+esc(m.type)+' '+esc(m.form)+'</td><td data-v="'+m.speed+'">'+m.speed+' MHz</td>' +
            '<td>'+m.running+' MHz</td><td>'+esc(m.vendor)+'</td><td><span class="mono">'+esc(m.part)+'</span></td></tr>'))
        : '<div class="alert a-warn">ما ظهرت قطع رامات منفصلة — غالباً الذاكرة ملحومة باللوحة وغير قابلة للترقية.</div>') +
    '</div>' +
    '<div class="sec"><h3>كرت الشاشة</h3>' +
      table(['الكرت','الذاكرة','التعريف','تاريخ التعريف','الدقة'], D.gpus.map(g => '<tr>' +
        '<td><b>'+esc(g.name)+'</b> '+(g.dedicated?'<span class="tag t-acc">منفصل</span>':'<span class="tag t-mut">مدمج</span>')+'</td>' +
        '<td>'+(g.vramGB?g.vramGB+' GB':'-')+'</td><td><span class="mono">'+esc(g.driver)+'</span></td>' +
        '<td>'+esc(g.driverDate)+'</td><td>'+esc(g.resolution)+' @ '+g.refresh+'Hz</td></tr>')) +
    '</div>' +
    '<div class="sec"><h3>اللوحة الأم والنظام</h3>' +
      kv([
        ['الجهاز', D.meta.model], ['اللوحة الأم', D.meta.motherboard],
        ['BIOS', D.meta.bios], ['تاريخ BIOS', D.meta.biosDate],
        ['نظام التشغيل', D.meta.os + ' build ' + D.meta.osBuild],
        ['المعمارية', D.meta.osArch],
        ['TPM', D.tpm.present ? ('إصدار '+D.tpm.version) : 'غير موجود']
      ]) + '</div>';
})();

/* ============================================================
   تبويب: التخزين
   ============================================================ */
(function(){
  $('#p-storage').innerHTML =
    '<div class="sec"><h3>الأقراص الفيزيائية</h3>' +
      '<div class="hint">Wear = نسبة استهلاك خلايا الـ SSD · بعض القيم تحتاج صلاحيات مسؤول</div>' +
      table(['القرص','النوع','الحجم','الصحة','الاستهلاك','ساعات التشغيل','الحرارة'], D.disks.map(d => '<tr>' +
        '<td><b>'+esc(d.name)+'</b></td>' +
        '<td>'+esc(d.media)+' / '+esc(d.bus)+'</td>' +
        '<td data-v="'+d.sizeGB+'">'+d.sizeGB+' GB</td>' +
        '<td><span class="tag '+(d.health==='Healthy'?'t-ok':'t-bad')+'">'+esc(d.health)+'</span></td>' +
        '<td data-v="'+d.wear+'">'+(d.wear<0?'-':d.wear+'%')+'</td>' +
        '<td data-v="'+d.powerHours+'">'+(d.powerHours<0?'-':d.powerHours.toLocaleString()+' س')+'</td>' +
        '<td>'+(d.tempC<0?'-':d.tempC+'&deg;C')+'</td></tr>')) +
    '</div>' +
    '<div class="sec"><h3>الأقسام</h3>' +
      D.volumes.map(v => '<div style="margin-bottom:12px">' +
        '<div style="display:flex;justify-content:space-between;font-size:13.5px">' +
          '<span><b>'+esc(v.letter)+'</b> '+esc(v.label||'')+'</span>' +
          '<span>'+v.freeGB+' GB فاضي من '+v.sizeGB+' GB</span></div>' +
        bar(v.usedPct) +
        (v.usedPct>=90?'<div style="color:var(--bad);font-size:12.5px;margin-top:4px">القرص شبه ممتلئ — الويندوز يحتاج 10-15% مساحة حرة ليشتغل بسلاسة</div>':'') +
      '</div>').join('') +
    '</div>';
})();

/* ============================================================
   تبويب: البطارية
   ============================================================ */
(function(){
  if(!D.battery.present){
    $('#p-battery').innerHTML = '<div class="sec"><h3>البطارية</h3><div class="hint">ما تم اكتشاف بطارية.</div></div>';
    return;
  }
  const b = D.battery;
  $('#p-battery').innerHTML =
    '<div class="grid">' +
      '<div class="card"><div class="lbl">الشحن الحالي</div><div class="val">'+b.chargePct+'%</div>' +
        '<div class="note">'+esc(b.status)+'</div>'+bar(b.chargePct,'var(--acc)')+'</div>' +
      '<div class="card"><div class="lbl">صحة البطارية</div><div class="val">'+(b.healthPct>=0?b.healthPct+'%':'-')+'</div>' +
        '<div class="note">'+(b.healthPct>=80?'ممتازة':b.healthPct>=60?'متآكلة جزئياً':b.healthPct>=0?'متآكلة بشدة':'غير متاح')+'</div>' +
        (b.healthPct>=0?bar(b.healthPct, b.healthPct>=80?'var(--ok)':b.healthPct>=60?'var(--warn)':'var(--bad)'):'')+'</div>' +
      '<div class="card"><div class="lbl">السعة التصميمية</div><div class="val">'+(b.designCap?(b.designCap/1000).toFixed(1)+' Wh':'-')+'</div>' +
        '<div class="note">السعة الحالية: '+(b.fullCap?(b.fullCap/1000).toFixed(1)+' Wh':'-')+'</div></div>' +
      '<div class="card"><div class="lbl">دورات الشحن</div><div class="val">'+(b.cycles>=0?b.cycles:'-')+'</div>' +
        '<div class="note">البطاريات تتآكل بعد 500-800 دورة عادة</div></div>' +
    '</div>' +
    '<div class="sec"><h3>تقرير البطارية التفصيلي</h3>' +
      '<div class="hint">ملف منفصل فيه سجل الشحن وتقديرات عمر البطارية عبر الوقت:</div>' +
      '<a href="'+esc(b.reportFile)+'" style="color:var(--acc)">فتح battery-report.html</a>' +
      '<div class="hint" style="margin-top:12px">أوامر إضافية (شغّلها كمسؤول):<br>' +
      '<code>powercfg /energy</code> — يحلل المشاكل اللي تستنزف الطاقة<br>' +
      '<code>powercfg /sleepstudy</code> — يبيّن شو يصحّي الجهاز وهو نايم</div>' +
    '</div>';
})();

/* ============================================================
   تبويب: الترقية والشراء
   ============================================================ */
const TIERS = [
  {k:'eco', label:'اقتصادية', price:'600 - 900 دولار',
   cpu:'Ryzen AI 5 430 / Ryzen 5 8000 أو Core Ultra 5 (سلسلة 2)',
   ram:'16 GB (تأكد أنها قابلة للترقية)', ssd:'512 GB NVMe', gpu:'مدمج فقط',
   fit:'شغل مكتبي، متصفح، تطبيقات AI سحابية. ما تكفي للأجهزة الوهمية الثقيلة ولا النماذج المحلية.'},
  {k:'mid', label:'متوسطة', price:'1000 - 1600 دولار',
   cpu:'Ryzen AI 7 350 / 450 أو Core Ultra 7 (سلسلة 2 بلاحقة V أو H)',
   ram:'32 GB', ssd:'1 TB NVMe', gpu:'مدمج قوي أو RTX 4050/5050',
   fit:'الخيار المتوازن لأغلب الناس: برمجة، أجهزة وهمية، وكلاء AI، ونماذج محلية صغيرة.'},
  {k:'high', label:'عالية', price:'1800 - 2800 دولار',
   cpu:'Core Ultra 9 / Ultra X7-X9 (سلسلة 3) أو Ryzen AI 9 HX',
   ram:'32 - 64 GB', ssd:'1 - 2 TB NVMe', gpu:'RTX 5060 (8 GB) أو RTX 5070 (12 GB)',
   fit:'أمن سيبراني مع عدة أجهزة وهمية بالتوازي، مونتاج، ونماذج محلية حتى فئة 14 مليار معامل.'},
  {k:'pro', label:'احترافية', price:'3000 دولار فأكثر',
   cpu:'Ryzen AI Max+ 395/495 أو Core Ultra HX مع كرت احترافي',
   ram:'64 - 128 GB (موحّدة في منصات AI Max)', ssd:'2 TB NVMe',
   gpu:'RTX 5080/5090 أو RTX PRO، أو ذاكرة موحّدة كبيرة',
   fit:'تشغيل نماذج 30-70 مليار معامل محلياً، أو مختبر أجهزة وهمية كامل.'}
];

const EXAMPLES = {
  eco:  ['Lenovo IdeaPad Slim 5i', 'Acer Swift Go 14', 'ASUS Vivobook S14'],
  mid:  ['Lenovo Yoga 7i / ThinkBook 14', 'ASUS Zenbook S14', 'Framework Laptop 13 (قابل للفك والترقية)'],
  high: ['Lenovo Legion 5i / ThinkPad P14s', 'ASUS ROG Zephyrus G14', 'Dell XPS 14'],
  pro:  ['HP ZBook Ultra G1a (ذاكرة موحّدة حتى 128 GB)', 'Dell Pro Max 16', 'Lenovo ThinkPad P1']
};

// الشريحة تتبع التوصية تلقائياً حتى يختار المستخدم شريحة بنفسه
let activeTier = null;
let tierLocked = false;

function recommendTier(need){
  const heavy = (activeProfile==='pentest' || activeProfile==='media');
  if(activeAi==='local') return heavy ? 'pro' : 'high';
  if(heavy) return 'high';
  if(need.needRamGood>=32) return 'mid';
  return 'eco';
}

function buildQuery(need){
  const t    = TIERS.filter(x => x.k===activeTier)[0];
  const year = Math.max(need.needYear, NOW-2);
  const wantGpu = PROFILES[activeProfile].gpu || activeAi==='local';

  // قائمة عربية للقراءة والسؤال في المتجر
  const ar = [
    'ذاكرة ' + need.needRamGood + ' جيجابايت على الأقل',
    'تخزين NVMe SSD سعة 1 تيرابايت',
    'معالج صادر سنة ' + year + ' أو أحدث (' + t.cpu + ')'
  ];
  if(wantGpu) ar.push('كرت شاشة منفصل بذاكرة 8 جيجابايت فأكثر');
  if(PROFILES[activeProfile].vm) ar.push('دعم المحاكاة VT-x أو AMD-V مفعّل');
  if(!D.ram.soldered) ar.push('يُفضّل أن تكون الذاكرة قابلة للترقية وليست ملحومة');

  // نص إنجليزي جاهز للصق في محركات البحث والمتاجر
  const en = ['laptop', need.needRamGood + 'GB RAM', '1TB NVMe SSD']
    .concat(wantGpu ? ['8GB VRAM dedicated GPU'] : [])
    .concat([year + ' or newer']).join(' ');

  return {ar:ar, en:en};
}

function renderUpgrade(need){
  const free = Math.max(D.ram.slotsTotal - D.ram.slotsUsed, 0);
  const type = ramType || 'DDR?';
  const form = D.ram.modules.length ? D.ram.modules[0].form : 'SODIMM';
  const spd  = D.ram.modules.length ? D.ram.modules[0].speed : 0;

  /* --- 1) ما الذي يمكن ترقيته داخل هذا الجهاز --- */
  const inside = [];
  if(D.ram.soldered){
    inside.push('<b>الرامات ملحومة</b> — ما ظهرت قطع منفصلة، يعني الذاكرة مدمجة باللوحة ولا يمكن زيادتها إطلاقاً في هذا الجهاز.');
  } else if(D.ram.totalGB < need.needRamGood){
    inside.push(free>0
      ? '<b>زيادة الرامات (الأولوية الأولى)</b> — عندك '+free+' سلوت فاضي. ضيف قطعة '+type+' '+form+' بسرعة '+spd+' MHz مطابقة للموجود. أرخص ترقية وأكبر فرق محسوس.'
      : '<b>استبدال الرامات</b> — كل السلوتات ممتلئة، فلازم تستبدل القطع بأكبر منها. اللوحة تدعم حتى '+(D.ram.maxCapacityGB||'؟')+' GB. ابحث عن '+type+' '+form+' '+spd+' MHz.');
  }
  if(hasHDD) inside.push('<b>استبدال الـ HDD بـ SSD (أولوية قصوى)</b> — أكبر قفزة في السرعة مقابل السعر. انسخ النظام بأداة مثل Macrium Reflect أو ثبّت ويندوز جديد.');
  else if(!hasNVMe) inside.push('<b>ترقية لـ NVMe</b> — عندك SSD بس على ناقل SATA. لو اللوحة فيها سلوت M.2 NVMe، سرعة القراءة تتضاعف عدة مرات.');
  const lowVol = D.volumes.filter(v => v.usedPct>=85);
  if(lowVol.length) inside.push('<b>تفريغ مساحة</b> — القسم '+lowVol.map(v=>v.letter).join('، ')+' ممتلئ أكثر من 85%. نظّف بـ <code>cleanmgr</code> أو Storage Sense.');
  if(!D.cpu.virtFw && PROFILES[activeProfile].vm)
    inside.push('<b>تفعيل Virtualization في BIOS</b> — مجاني وفوري. ادخل BIOS ودوّر على Intel VT-x أو AMD-V أو SVM Mode.');
  if(D.battery.present && D.battery.healthPct>=0 && D.battery.healthPct<65)
    inside.push('<b>استبدال البطارية</b> — صحتها '+D.battery.healthPct+'% فقط.');

  /* --- 2) سقف الترقية: هل تستاهل أصلاً؟ --- */
  let ceiling;
  if(platAge>=8){
    ceiling = ['a-bad','الترقية داخل هذا الجهاز ما رح تحل المشكلة',
      'عمر المنصة حوالي '+years(platAge)+'. حتى لو وصلت الرامات للحد الأقصى، المعالج و'+(ramType||'نوع الذاكرة')+' والناقل كلهم من جيل قديم. ' +
      'الفلوس اللي رح تصرفها على رامات '+(ramType||'')+' مستعملة أفضل توفّرها لجهاز أحدث مستعمل.'];
  } else if(platAge>=6){
    ceiling = ['a-warn','ترقية محدودة تستاهل مؤقتاً',
      'المنصة من حوالي '+platYear+'. زيادة الرامات وSSD رح تعطيك سنة أو سنتين إضافية مريحة، بس المعالج رح يبقى هو السقف.'];
  } else {
    ceiling = ['a-ok','الترقية داخل الجهاز منطقية',
      'المنصة من '+platYear+' — حديثة كفاية. رفع الرامات أو التخزين يحسّن الوضع فعلياً بدون حاجة لتغيير الجهاز.'];
  }

  const soft = [
    'أعد تشغيل الجهاز بانتظام — الذاكرة تتجزأ مع طول التشغيل.',
    'عطّل برامج الإقلاع اللي ما تحتاجها من Task Manager ثم Startup.',
    'شغّل <code>sfc /scannow</code> ثم <code>DISM /Online /Cleanup-Image /RestoreHealth</code> لفحص ملفات النظام.',
    'حدّث تعريف كرت الشاشة والـ Chipset من موقع الشركة المصنّعة مباشرة، مو من Windows Update.',
    'من Power Options اختر خطة High Performance وقت الشغل الثقيل.',
    'لو عندك مضاد فيروسات ثالث إضافة لـ Defender، شيل واحد منهم.'
  ];

  const rec = recommendTier(need);
  if(!tierLocked) activeTier = rec;
  const tierChips = TIERS.map(t =>
    '<button data-k="'+t.k+'" class="'+(t.k===activeTier?'on':'')+'">'+t.label+
    (t.k===rec?' ★':'')+'</button>').join('');
  const T = TIERS.filter(x => x.k===activeTier)[0];
  const q = buildQuery(need);

  $('#p-upgrade').innerHTML =
    '<div class="alert '+ceiling[0]+'"><b>'+ceiling[1]+'</b>'+ceiling[2]+'</div>' +

    '<div class="sec"><h3>1 — ما يمكن ترقيته داخل جهازك الحالي</h3>' +
      '<div class="hint">مبني على فحص جهازك: عدد السلوتات، نوع الذاكرة، نوع القرص</div>' +
      (inside.length ? '<ul class="up">'+inside.map(o => '<li>'+o+'</li>').join('')+'</ul>'
        : '<div class="alert a-ok">ما في ترقية داخلية مطلوبة حسب المقاييس الحالية.</div>') +
      '<h4>قبل ما تصرف فلوس: حلول مجانية</h4>' +
      '<ul class="up">'+soft.map(s => '<li>'+s+'</li>').join('')+'</ul>' +
    '</div>' +

    '<div class="sec"><h3>2 — مواصفات القطع عند الشراء</h3>' +
      table(['ما تحتاج تعرفه','القيمة عندك'], [
        ['نوع الرامات', type + ' ' + form],
        ['سرعة الرامات', spd + ' MHz'],
        ['سلوتات فاضية', free + ' من ' + D.ram.slotsTotal],
        ['أقصى رامات مدعومة', (D.ram.maxCapacityGB||'غير معروف') + ' GB'],
        ['موديل الجهاز', D.meta.model]
      ].map(r => '<tr><td style="color:var(--mut)">'+r[0]+'</td><td><b>'+esc(r[1])+'</b></td></tr>')) +
      '<div class="hint" style="margin-top:10px">ابحث بموديل جهازك + "maintenance manual" أو "service manual" — تلاقي PDF رسمي يشرح فك الغطاء وتبديل الرامات والقرص خطوة بخطوة.</div>' +
    '</div>' +

    '<div class="sec"><h3>3 — لو قررت تشتري جهاز جديد</h3>' +
      '<div class="hint">الشريحة المؤشّرة بنجمة ★ هي المقترحة لاستخدامك، وتُختار تلقائياً كل ما غيّرت نوع الشغل فوق. تقدر تضغط أي شريحة ثانية لتقارن.</div>' +
      '<div class="chips" id="tierchips" style="margin-bottom:14px">'+tierChips+'</div>' +
      table(['البند','المواصفة المطلوبة'], [
        ['الميزانية التقريبية', T.price],
        ['المعالج', T.cpu],
        ['الذاكرة', T.ram],
        ['التخزين', T.ssd],
        ['كرت الشاشة', T.gpu],
        ['مناسبة لـ', T.fit]
      ].map(r => '<tr><td style="color:var(--mut)">'+r[0]+'</td><td><b>'+esc(r[1])+'</b></td></tr>')) +

      '<h4>أمثلة على عائلات أجهزة في هذي الشريحة</h4>' +
      '<ul class="up">'+EXAMPLES[activeTier].map(x => '<li>'+esc(x)+'</li>').join('')+'</ul>' +
      '<div class="alert a-warn" style="margin-top:4px">هذي أسماء عائلات للتوجيه فقط، مو توصية بموديل محدد. ' +
      'الأسعار والموديلات تتغير كل بضعة أشهر، وتختلف حسب بلدك. تحقق من المواصفات الفعلية قبل الشراء — ' +
      'نفس اسم الموديل يُباع بمعالجات ورامات مختلفة تماماً.</div>' +

      '<div class="buybox"><b style="font-size:13.5px">اطلب هذي المواصفات تحديداً:</b>' +
        '<ul class="up" style="margin-top:8px">'+q.ar.map(x => '<li>'+esc(x)+'</li>').join('')+'</ul>' +
        '<b style="font-size:13.5px;display:block;margin-top:12px">نص بحث جاهز للصق في المتاجر:</b>' +
        '<div class="q" id="qtext">'+esc(q.en)+'</div>' +
        '<button class="btn" id="qcopy">انسخ نص البحث</button> ' +
        '<span class="links" style="margin-inline-start:10px">' +
          '<a href="https://www.google.com/search?tbm=shop&q='+encodeURIComponent(q.en)+'" target="_blank" rel="noopener">بحث Google Shopping</a>' +
          '<a href="https://www.notebookcheck.net/Reviews.3.0.html" target="_blank" rel="noopener">مراجعات Notebookcheck</a>' +
        '</span>' +
      '</div>' +
    '</div>' +

    '<div class="sec"><h3>4 — قواعد عامة عند اختيار لابتوب اليوم</h3>' +
      '<ul class="up">' +
      '<li><b>لا تشتري معالج أقدم من سنتين</b> — الخصم على جيل قديم يبدو مغرياً، بس تخسر سنتين من عمر الجهاز المفيد.</li>' +
      '<li><b>تأكد أن الرامات قابلة للترقية</b> — أجهزة كثيرة حديثة (خصوصاً منصات Lunar Lake وأغلب النحيفة) ذاكرتها ملحومة. اشترِ الحجم اللي بتحتاجه من البداية.</li>' +
      '<li><b>32 GB صارت الحد العملي</b> لو بتشغّل أجهزة وهمية أو وكلاء ذكاء اصطناعي. 16 GB تكفي للمكتبي والتطبيقات السحابية.</li>' +
      '<li><b>لتشغيل النماذج محلياً، المقياس هو حجم ذاكرة كرت الشاشة</b> — مو عدد TOPS ولا سرعة المعالج. كرت 8 GB سقفه نماذج 7-8 مليار، و12 GB يفتح فئة 14 مليار.</li>' +
      '<li><b>انتبه لإعادة تسمية المعالجات</b> — بعض الموديلات برقم سنة حديثة لكن معماريتها أقدم بسنتين أو ثلاث. ابحث عن الاسم الكودي قبل الشراء.</li>' +
      '<li><b>الجهاز المستعمل من فئة أعلى</b> غالباً صفقة أفضل من جهاز جديد اقتصادي — بشرط فحص صحة البطارية وساعات تشغيل القرص.</li>' +
      '</ul>' +
    '</div>';

  const tc = $('#tierchips');
  if(tc) tc.addEventListener('click', e => {
    const b = e.target.closest('button'); if(!b) return;
    activeTier = b.dataset.k;
    tierLocked = true;
    renderUpgrade(need);
  });
  const cp = $('#qcopy');
  if(cp) cp.addEventListener('click', () => {
    const txt = $('#qtext').innerText;
    if(navigator.clipboard) navigator.clipboard.writeText(txt).then(()=>{ cp.textContent='تم النسخ'; setTimeout(()=>cp.textContent='انسخ النص',1600); });
  });
}

/* ============================================================
   تبويب: السجل
   ============================================================ */
(function(){
  const h = D.history || [];
  if(h.length<2){
    $('#p-history').innerHTML = '<div class="sec"><h3>السجل التاريخي</h3><div class="hint">هذا أول فحص. شغّل السكربت كل فترة وهنا رح تشوف المقارنة بين المرات.</div></div>';
    return;
  }
  const last = h[h.length-1], prev = h[h.length-2];
  const delta = (a,b,unit,invert) => {
    if(a<0||b<0) return '-';
    const d = a-b;
    if(d===0) return '<span class="tag t-mut">بدون تغيير</span>';
    const bad = invert ? d<0 : d>0;
    return '<span class="tag '+(bad?'t-warn':'t-ok')+'">'+(d>0?'+':'')+d.toFixed(1)+unit+'</span>';
  };
  $('#p-history').innerHTML =
    '<div class="sec"><h3>مقارنة مع الفحص السابق</h3>' +
      '<div class="hint">السابق: '+esc(prev.date)+'</div>' +
      table(['المؤشر','الآن','السابق','التغيير'], [
        ['استهلاك الذاكرة %', last.ramUsedPct, prev.ramUsedPct, delta(last.ramUsedPct, prev.ramUsedPct, '%')],
        ['استهلاك الذاكرة GB', last.ramUsedGB, prev.ramUsedGB, delta(last.ramUsedGB, prev.ramUsedGB, ' GB')],
        ['صحة البطارية %', last.batteryHlth<0?'-':last.batteryHlth, prev.batteryHlth<0?'-':prev.batteryHlth, delta(last.batteryHlth, prev.batteryHlth, '%', true)],
        ['برامج الإقلاع', last.startupCnt, prev.startupCnt, delta(last.startupCnt, prev.startupCnt, '')],
        ['عدد البرامج الشغالة', last.procCnt, prev.procCnt, delta(last.procCnt, prev.procCnt, '')]
      ].map(r => '<tr><td style="color:var(--mut)">'+r[0]+'</td><td><b>'+esc(r[1])+'</b></td><td>'+esc(r[2])+'</td><td>'+r[3]+'</td></tr>')) +
    '</div>' +
    '<div class="sec"><h3>كل عمليات الفحص ('+h.length+')</h3>' +
      table(['التاريخ','الذاكرة %','المعالج %','صحة البطارية','أعلى استهلاك','مدة التشغيل'],
        h.slice().reverse().map(r => '<tr><td>'+esc(r.date)+'</td>' +
          '<td data-v="'+r.ramUsedPct+'">'+r.ramUsedPct+'%'+mini(r.ramUsedPct)+'</td>' +
          '<td data-v="'+r.cpuLoad+'">'+r.cpuLoad+'%</td>' +
          '<td>'+(r.batteryHlth<0?'-':r.batteryHlth+'%')+'</td>' +
          '<td>'+esc(r.topRam)+'</td><td>'+r.uptimeHours+' س</td></tr>')) +
    '</div>';
})();

/* ============================================================
   التشغيل
   ============================================================ */
function refresh(){
  const need = renderVerdict();
  renderUpgrade(need);
}
renderOverview();
renderSec();
renderAge();
renderAI();
refresh();
</script>
</body>
</html>
'@

$html = $template.Replace('__DATA__', $json)

$stamp   = Get-Date -Format 'yyyy-MM-dd_HHmm'
$outFile = Join-Path $OutputPath "laptop-report.html"
$archDir = Join-Path $OutputPath "archive"
if (-not (Test-Path $archDir)) { New-Item -ItemType Directory -Path $archDir -Force | Out-Null }
$archive = Join-Path $archDir "laptop-report_$stamp.html"

$utf8 = New-Object System.Text.UTF8Encoding $true
[System.IO.File]::WriteAllText($outFile, $html, $utf8)
[System.IO.File]::WriteAllText($archive, $html, $utf8)

Write-Host ""
Write-Host "  تم!" -ForegroundColor Green
Write-Host "  التقرير: $outFile" -ForegroundColor White
Write-Host "  نسخة مؤرخة: $archive" -ForegroundColor DarkGray
Write-Host "  السجل: $historyFile ($($history.Count) عملية فحص)" -ForegroundColor DarkGray
Write-Host ""

if (-not $NoOpen) { Start-Process $outFile }
