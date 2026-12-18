param([string]$InstallPath = $PSScriptRoot, [switch]$TestMode)
$ErrorActionPreference = 'Stop'
try {
  $full = [IO.Path]::GetFullPath($InstallPath).TrimEnd('\')
  if (-not (Test-Path -LiteralPath (Join-Path $full 'src\codex-draft-watch.mjs'))) { throw 'Installation marker missing; no files removed.' }
  . (Join-Path $PSScriptRoot 'assistant-files.ps1')
  Stop-AssistantProcesses $full -CheckOnly:$TestMode
  if (-not $TestMode) {
    $startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'Codex Prompt Assistant.lnk'
    Remove-Item -LiteralPath $startup -Force -ErrorAction SilentlyContinue
    $programs = Join-Path ([Environment]::GetFolderPath('Programs')) 'Codex Prompt Assistant'
    foreach ($name in @('Start Codex with Prompt Assistant.lnk','Uninstall Prompt Assistant.lnk','Check Prompt Assistant.lnk')) { Remove-Item -LiteralPath (Join-Path $programs $name) -Force -ErrorAction SilentlyContinue }
    if ((Test-Path -LiteralPath $programs) -and -not (Get-ChildItem -LiteralPath $programs -Force)) { Remove-Item -LiteralPath $programs -Force }
  }
  foreach($name in $CodexAssistantFiles){
    $item=Join-Path $full $name
    if(Test-Path -LiteralPath $item -PathType Leaf){Remove-Item -LiteralPath $item -Force}
  }
  foreach($name in @('runtime\cuda','runtime\engine','runtime','src')){
    $item=Join-Path $full $name
    if((Test-Path -LiteralPath $item) -and !(Get-ChildItem -LiteralPath $item -Force)){Remove-Item -LiteralPath $item -Force}
  }
  if (-not (Get-ChildItem -LiteralPath $full -Force)) { Remove-Item -LiteralPath $full -Force }
  Write-Host 'Codex Prompt Assistant removed.'
} catch { Write-Error $_; exit 1 }
