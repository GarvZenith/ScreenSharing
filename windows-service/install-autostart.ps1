param(
    [string]$FleetKey = "STREAMLINK-HOME",
    [string]$ServerUrl = "https://streamlink-server.onrender.com",
    [string]$ExePath = "$PSScriptRoot\dist\StreamLink-Bg-Service.exe"
)

$taskName = "StreamLinkBackgroundService"
if (!(Test-Path $ExePath)) {
    Write-Host "Service executable not found at $ExePath. Installing via Node/Electron launcher..."
    $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-WindowStyle Hidden -NoProfile -Command `"Set-Location '$PSScriptRoot'; npm start -- --fleet=$FleetKey --server=$ServerUrl`""
} else {
    $action = New-ScheduledTaskAction -Execute $ExePath -Argument "--fleet=$FleetKey --server=$ServerUrl"
}

$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Host "StreamLink Background Service registered & started (Task: $taskName, Fleet: $FleetKey)"
