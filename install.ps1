param([string]$InstallPath = "$env:LOCALAPPDATA\CodexPromptAssistant", [switch]$TestMode, [switch]$Quiet)
$ErrorActionPreference = 'Stop'
try {
  $source = $PSScriptRoot
  if ([IO.Path]::GetFullPath($source).TrimEnd('\') -eq [IO.Path]::GetFullPath($InstallPath).TrimEnd('\')) { throw 'Please run the installer from the extracted download folder.' }
  if (-not (Get-AppxPackage -Name OpenAI.Codex)) { throw 'Official Codex desktop app was not found. Install Codex first.' }
  . (Join-Path $source 'assistant-files.ps1')
  $InstallPath=[IO.Path]::GetFullPath($InstallPath).TrimEnd('\')
  if((Split-Path -Leaf $InstallPath) -eq '' -or $InstallPath -eq $env:LOCALAPPDATA){throw 'Choose a dedicated installation directory.'}
  $null=Get-AssistantRuntime $source
  foreach($file in $CodexAssistantFiles){
    if(!(Test-Path -LiteralPath (Join-Path $source $file) -PathType Leaf)){throw "Missing package file: $file"}
  }
  $runner=Join-Path $InstallPath 'watch.vbs'
  $wasActive=Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
    $_.ExecutablePath -eq (Join-Path $InstallPath 'runtime\node.exe') -and $_.CommandLine -and
    $_.CommandLine.Contains((Join-Path $InstallPath 'src\codex-draft-watch.mjs'))
  }
  function Start-InstalledWatcher {
    Start-Process -FilePath "$env:SystemRoot\System32\wscript.exe" -ArgumentList @('//B','//NoLogo',('"' + $runner + '"')) -WindowStyle Hidden
  }
  Stop-AssistantProcesses $InstallPath -CheckOnly:$TestMode
  try { Install-AssistantFiles $source $InstallPath $CodexAssistantFiles }
  catch {
    if($wasActive -and !$TestMode -and (Test-Path -LiteralPath $runner)){Start-InstalledWatcher}
    throw
  }
  if (-not $TestMode) {
    $shell = New-Object -ComObject WScript.Shell
    $startup = [Environment]::GetFolderPath('Startup')
    $shortcut = $shell.CreateShortcut((Join-Path $startup 'Codex Prompt Assistant.lnk'))
    $shortcut.TargetPath = "$env:SystemRoot\System32\wscript.exe"
    $shortcut.Arguments = '//B //NoLogo "' + (Join-Path $InstallPath 'watch.vbs') + '"'
    $shortcut.WorkingDirectory = $InstallPath
    $shortcut.Save()
    $programs = Join-Path ([Environment]::GetFolderPath('Programs')) 'Codex Prompt Assistant'
    New-Item -ItemType Directory -Path $programs -Force | Out-Null
    $shortcut = $shell.CreateShortcut((Join-Path $programs 'Check Prompt Assistant.lnk'))
    $shortcut.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
    $shortcut.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $InstallPath 'diagnose.ps1') + '"'
    $shortcut.WorkingDirectory = $InstallPath
    $shortcut.Save()
    $shortcut = $shell.CreateShortcut((Join-Path $programs 'Start Codex with Prompt Assistant.lnk'))
    $shortcut.TargetPath = "$env:SystemRoot\System32\wscript.exe"
    $shortcut.Arguments = '//B //NoLogo "' + (Join-Path $InstallPath 'launch.vbs') + '"'
    $shortcut.WorkingDirectory = $InstallPath
    $shortcut.Save()
    $shortcut = $shell.CreateShortcut((Join-Path $programs 'Uninstall Prompt Assistant.lnk'))
    $shortcut.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
    $shortcut.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $InstallPath 'uninstall.ps1') + '"'
    $shortcut.WorkingDirectory = $env:TEMP
    $shortcut.Save()
    Start-InstalledWatcher
  }
  Write-Host "Installed to: $InstallPath"
  if (-not $TestMode -and -not $Quiet) { Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('安装完成。请从开始菜单运行 Start Codex with Prompt Assistant。若 Codex 已在运行且按钮未显示，请先退出 Codex 后使用该入口。本地增强需要启动 Ollama 并安装 qwen3.5:9b，也可通过月牙导入 API。','Codex Prompt Assistant') | Out-Null }
} catch { [Console]::Error.WriteLine($_.Exception.Message); if (-not $TestMode -and -not $Quiet) { Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show($_.Exception.Message,'Installation failed') | Out-Null }; exit 1 }
