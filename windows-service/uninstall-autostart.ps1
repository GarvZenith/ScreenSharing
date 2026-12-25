$taskName = "StreamLinkBackgroundService"
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
Get-Process -Name "StreamLink Background Service","StreamLink-Bg-Service" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Write-Host "Removed scheduled task $taskName and stopped background service."
