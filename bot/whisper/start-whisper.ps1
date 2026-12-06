# Runs the local Whisper server and restarts it if it stops. Output goes to logs\whisper.log.
# Edit $serverArgs for your table, e.g. '--model', 'ivrit-ai/whisper-large-v3-turbo-ct2', '--lang', 'he'.
Set-Location $PSScriptRoot

$serverArgs = @('--model', 'large-v3-turbo')
$python = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'

# Only one copy of this script may run; a second one exits instead of fighting over the port.
$mutex = New-Object System.Threading.Mutex($false, 'Local\SquireWhisper')
if (-not $mutex.WaitOne(0)) { exit 0 }

New-Item -ItemType Directory -Force logs | Out-Null
$log = Join-Path $PSScriptRoot 'logs\whisper.log'
$env:PYTHONUNBUFFERED = '1'
while ($true) {
  "=== $(Get-Date -Format s) starting whisper" | Out-File -Append -Encoding utf8 $log
  & $python server.py @serverArgs 2>&1 | ForEach-Object { "$_" } | Out-File -Append -Encoding utf8 $log
  "=== $(Get-Date -Format s) whisper exited ($LASTEXITCODE); restarting in 30s" | Out-File -Append -Encoding utf8 $log
  Start-Sleep -Seconds 30
}
