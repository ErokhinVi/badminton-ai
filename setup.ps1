param([switch]$Cpu)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

function Invoke-SetupStep {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed ($LASTEXITCODE)" }
}

foreach ($command in @('uv', 'ffmpeg', 'ffprobe', 'npm.cmd')) {
    Get-Command $command -ErrorAction Stop | Out-Null
}

$python = '.venv/Scripts/python.exe'
if (!(Test-Path -LiteralPath $python)) {
    Invoke-SetupStep 'uv' @('venv', '.venv', '--python', '3.12')
}
$runtime = if ($Cpu) { 'onnxruntime' } else { 'onnxruntime-gpu' }
$channel = if ($Cpu) { 'cpu' } else { 'cu130' }
Invoke-SetupStep 'uv' @('pip','install','--python',$python,'torch==2.14.1','--torch-backend',$channel)
Invoke-SetupStep 'uv' @('pip','install','--python',$python,'-r','requirements.txt','-r','requirements-test.txt',"$runtime==1.32.0")
foreach ($module in @('server.player_model.pose','server.shuttle_model','server.coach')) {
    Invoke-SetupStep $python @('-m', $module)
}
Invoke-SetupStep 'npm.cmd' @('--prefix','web','ci')
Invoke-SetupStep 'npm.cmd' @('--prefix','web','run','build')
Write-Host 'Run .\start.ps1'
