param([switch]$Quiet)
$ErrorActionPreference='Continue'
Write-Host 'Codex Prompt Assistant 0.4.0'
$app=Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1
if ($app){Write-Host "Codex $($app.Version)"}else{Write-Host '未找到官方 Codex 桌面版。'}
$running=@(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe'" | Where-Object {
  $_.ExecutablePath -like '*\WindowsApps\OpenAI.Codex_*\app\ChatGPT.exe' -and $_.CommandLine -notmatch '--type='
})
$port=$running | ForEach-Object {if($_.CommandLine -match '--remote-debugging-port=(\d+)'){$Matches[1]}} | Select-Object -First 1
if(!$running.Count){Write-Host 'Codex 未运行。请从开始菜单打开 Start Codex with Prompt Assistant。'}
elseif(!$port){Write-Host '当前启动方式未启用本机连接。请完全退出 Codex，再用 Start Codex with Prompt Assistant 打开。'}
$node=Join-Path $PSScriptRoot 'runtime\node.exe'
$installed=if(Test-Path -LiteralPath (Join-Path $PSScriptRoot 'install.ps1')){Join-Path $env:LOCALAPPDATA 'CodexPromptAssistant'}else{$PSScriptRoot}
$installedNode=Join-Path $installed 'runtime\node.exe'
$current=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {$_.ExecutablePath -eq $installedNode -and $_.CommandLine})
foreach($script in 'watch','button'){
  $name=Join-Path $installed "src\codex-draft-$script.mjs"
  $count=@($current | Where-Object {$_.CommandLine.Contains($name)}).Count
  Write-Host "$script = $count"
  if ($count -gt 1) {Write-Host '检测到重复进程。请重新运行最新安装包。'}
  if (!$count -and ($port -or $script -eq 'watch')){Write-Host '请打开开始菜单中的 Start Codex with Prompt Assistant，稍后复查。'}
}
if ($port -and (Test-Path -LiteralPath $node)) {
  & $node (Join-Path $PSScriptRoot 'src\codex-draft-button.mjs') $port --diagnose
}
if(Test-Path -LiteralPath (Join-Path $installed 'src\local-engine.mjs')){
  try {
    $report=& $installedNode (Join-Path $installed 'src\local-engine.mjs') --status | ConvertFrom-Json
    if(!$report.native.device){Write-Host '内置引擎不可用，请检查安装包。'}
    else{
      Write-Host "设备 $($report.native.device)  后端 $($report.native.backend)  推荐 $($report.native.preferred)"
      Write-Host "本地选择 $($report.native.selected)  状态 $($report.localState)"
      foreach($m in $report.native.items){if($m.source){Write-Host "$($m.id)  $($m.source)"}}
      if($report.localState -ne 'ready'){Write-Host '请在月牙菜单的本地模型中下载或选择已就绪的模型。'}
    }
  }catch{Write-Host '内置引擎检查失败，请重新安装。'}
}else{
try {
  $response=Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 3 -MaximumRedirection 0 -ErrorAction Stop
  if (!$response.PSObject.Properties['models']) {Write-Host 'Ollama 响应异常，请检查服务。'}
  elseif ($response.models.name -contains 'qwen3.5:9b'){Write-Host '本地增强已就绪，qwen3.5:9b 可用。'}
  else {Write-Host 'Ollama 已启动，缺少模型。请运行 ollama pull qwen3.5:9b'}
} catch {Write-Host '无法连接 Ollama。请先启动 Ollama，已下载的模型无需重复安装。https://ollama.com/download/windows'}
}
if (!$Quiet){[void](Read-Host '按回车关闭')}
