param([int]$Port = 4173)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (!(Test-Path -LiteralPath '.venv/Scripts/python.exe') -or !(Test-Path -LiteralPath 'web/out/index.html')) {
    throw 'Run .\setup.ps1 first'
}
$env:PYTHONUTF8='1'
Write-Host "Badminton AI  http://127.0.0.1:$Port/"
$hostsBeforeStart = $env:BADMINTON_ALLOWED_HOSTS
try {
    if (!$hostsBeforeStart) { $env:BADMINTON_ALLOWED_HOSTS = 'localhost,127.0.0.1' }
    & .venv/Scripts/python.exe -m uvicorn server.app:app --host 127.0.0.1 --port $Port --no-access-log --no-server-header --no-proxy-headers
} finally {
    $env:BADMINTON_ALLOWED_HOSTS = $hostsBeforeStart
}
exit $LASTEXITCODE
