param(
    [string]$HostExe = "$env:LOCALAPPDATA\Programs\streamlink-host\StreamLink Host.exe",
    [string]$BgServiceExe = "$env:LOCALAPPDATA\Programs\streamlink-bg-service\StreamLink Background Service.exe",
    [string]$FallbackBgUnpacked = (Join-Path (Split-Path $PSScriptRoot -Parent) "windows-service\dist\win-unpacked\StreamLink Background Service.exe")
)

$ErrorActionPreference = "Stop"
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host "Requesting Administrator privileges to register Session 0 Windows Service..."
    Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -HostExe `"$HostExe`" -BgServiceExe `"$BgServiceExe`" -FallbackBgUnpacked `"$FallbackBgUnpacked`""
    exit 0
}

$repoRoot = Split-Path $PSScriptRoot -Parent
$svcDir = "C:\ProgramData\StreamLink\Session0Service"
$dataDir = "C:\ProgramData\StreamLink\Service"
New-Item -ItemType Directory -Force -Path $svcDir | Out-Null
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
try { icacls $dataDir /grant "*S-1-5-32-545:(OI)(CI)F" /T /C | Out-Null } catch {}

$srcExe = Join-Path $repoRoot "windows-service\session0\StreamLinkSession0Service.exe"
if (-not (Test-Path $srcExe)) {
    throw "Missing $srcExe. Build windows-service/session0/StreamLinkSession0Service.cs first."
}

$destExe = Join-Path $svcDir "StreamLinkSession0Service.exe"
sc.exe stop StreamLinkService 2>$null | Out-Null
Start-Sleep -Seconds 1
Copy-Item -Force $srcExe $destExe

$resolvedBg = if (Test-Path $BgServiceExe) { $BgServiceExe } elseif (Test-Path $FallbackBgUnpacked) { $FallbackBgUnpacked } else { $null }
$targets = @()
if (Test-Path $HostExe) {
    $targets += "StreamLink Host|$HostExe|--background"
}
if ($resolvedBg) {
    $targets += "StreamLink Background Service|$resolvedBg|--service"
}
$targets | Set-Content -Encoding UTF8 (Join-Path $svcDir "session0-targets.txt")

$existing = sc.exe query StreamLinkService 2>$null
if ($LASTEXITCODE -eq 0) {
    sc.exe config StreamLinkService binPath= "`"$destExe`"" start= auto DisplayName= "StreamLink 24x7 Session-0 Watchdog" | Out-Null
} else {
    sc.exe create StreamLinkService binPath= "`"$destExe`"" start= auto obj= LocalSystem DisplayName= "StreamLink 24x7 Session-0 Watchdog" | Out-Null
}
sc.exe description StreamLinkService "Runs in Windows Session 0 and keeps StreamLink Host and Background Service alive 24x7 in the active console session." | Out-Null
sc.exe failure StreamLinkService reset= 60 actions= restart/5000/restart/5000/restart/5000 | Out-Null
sc.exe start StreamLinkService | Out-Null

Start-Sleep -Seconds 2
Get-Service StreamLinkService | Format-Table Name, Status, StartType
Get-Process StreamLinkSession0Service -ErrorAction SilentlyContinue | Select-Object Id, ProcessName, SessionId
