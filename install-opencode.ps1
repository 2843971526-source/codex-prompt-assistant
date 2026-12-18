param([string]$OpenCodePath,[switch]$Uninstall,[switch]$CheckOnly)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'assistant-files.ps1')
$node=Get-AssistantRuntime $PSScriptRoot
$root=Join-Path $env:LOCALAPPDATA 'OpenCodePromptAssistant'
$record=Join-Path $root 'inline-install.json'
$prior=if(Test-Path -LiteralPath $record){Get-Content -LiteralPath $record -Raw -Encoding UTF8 | ConvertFrom-Json}
if(!$OpenCodePath -and $prior.exe -and (Test-Path -LiteralPath $prior.exe)){$OpenCodePath=$prior.exe}
if(!$OpenCodePath){
  $OpenCodePath=Get-Process OpenCode -ErrorAction SilentlyContinue | Where-Object Path |
    Select-Object -First 1 -ExpandProperty Path
}
if(!$OpenCodePath){
  Add-Type -AssemblyName System.Windows.Forms
  $dialog=New-Object System.Windows.Forms.OpenFileDialog
  $dialog.Title='选择 OpenCode 桌面版的 OpenCode.exe'
  $dialog.Filter='OpenCode Desktop|OpenCode.exe'
  if($dialog.ShowDialog() -ne 'OK'){return}
  $OpenCodePath=$dialog.FileName
}
$exe=(Resolve-Path -LiteralPath $OpenCodePath).Path
if ((Split-Path -Leaf $exe) -ine 'OpenCode.exe'){throw 'Expected OpenCode.exe'}
if ($prior.exe -and $prior.exe -ne $exe -and (Test-Path -LiteralPath $prior.exe)){throw 'An installation exists at a different OpenCode path. Remove that integration first.'}
if ($Uninstall -and $prior.exe -ne $exe){throw 'No matching installation record. No changes made.'}
$signature=Get-AuthenticodeSignature -LiteralPath $exe
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN="?Anomaly Innovations, Inc'){throw 'Could not verify OpenCode Desktop publisher.'}
$archive=Join-Path (Split-Path -Parent $exe) 'resources\app.asar'
if ((Get-Item -LiteralPath $archive).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected OpenCode archive link.'}
$before=(Get-FileHash -LiteralPath $archive).Hash
$id=[guid]::NewGuid().ToString('N')
$backup=$archive+'.before-inline-prompt-assistant'
if (Test-Path -LiteralPath $backup){$backup+=".$id"}
$stage=$archive+'.prompt-assistant-'+$id
$tmpRecord=$record+'.'+$id+'.tmp'
$action=if($Uninstall){'remove'}else{'update'}
$files=@('runtime\node.exe','runtime\NODE-LICENSE.txt','src\opencode-native.mjs','src\opencode-native-renderer.js',
  'src\codex-draft-rewrite.mjs','src\patch-opencode.mjs','src\api-settings.ps1','assistant-files.ps1','install-opencode.ps1')
function Assert-OpenCodeClosed {
  if (Get-Process OpenCode -ErrorAction SilentlyContinue | Where-Object Path -eq $exe) {
    throw '请完全退出 OpenCode 后重试。未关闭应用，也未替换程序包。'
  }
}
$files+=$EngineFiles
try {
  if(!$CheckOnly){Assert-OpenCodeClosed}
  $patchArgs=@((Join-Path $PSScriptRoot 'src\patch-opencode.mjs'),$archive,$stage,$action)
  if ($prior.rendererHash -match '^[a-fA-F0-9]{64}$'){$patchArgs+=$prior.rendererHash}
  & $node @patchArgs
  if ($LASTEXITCODE -or !(Test-Path -LiteralPath $stage)){throw 'Could not verify the OpenCode layout. Original preserved.'}
  $stageHash=(Get-FileHash -LiteralPath $stage).Hash
  if($CheckOnly){Write-Host "Layout verified. Staged SHA256 $stageHash";return}
  $apply={
    Assert-OpenCodeClosed
    if((Get-FileHash -LiteralPath $archive).Hash -ne $before){throw 'OpenCode changed during staging. Retry the operation.'}
    $changed=$stageHash -ne $before
    if($changed){[IO.File]::Replace($stage,$archive,$backup)}
    try {
      if((Get-FileHash -LiteralPath $archive).Hash -ne $stageHash){throw 'Installed archive verification failed.'}
      if($Uninstall){
        Remove-Item -LiteralPath $record -Force
      }else{
        $rendererHash=(Get-FileHash -LiteralPath (Join-Path $root 'src\opencode-native-renderer.js')).Hash
        @{exe=$exe;hash=$stageHash;rendererHash=$rendererHash} | ConvertTo-Json -Compress | Set-Content -LiteralPath $tmpRecord -Encoding UTF8
        if(Test-Path -LiteralPath $record){[IO.File]::Replace($tmpRecord,$record,[System.Management.Automation.Language.NullString]::Value)}
        else{[IO.File]::Move($tmpRecord,$record)}
      }
    }catch{
      if($changed -and (Get-FileHash -LiteralPath $archive).Hash -eq $stageHash){
        [IO.File]::Replace($backup,$archive,[System.Management.Automation.Language.NullString]::Value)
      }
      throw
    }
    if($changed){Write-Host "Previous archive retained at $backup"}
  }
  if($Uninstall){
    & $apply
    foreach($file in $files){
      $targetFile=Join-Path $root $file
      if(Test-Path -LiteralPath $targetFile -PathType Leaf){Remove-Item -LiteralPath $targetFile -Force -ErrorAction Continue}
    }
    Write-Host 'OpenCode integration removed.'
  }else{
    Install-AssistantFiles $PSScriptRoot $root $files $apply
    Write-Host 'OpenCode integration installed. Open OpenCode to use the assistant.'
  }
} finally {
  foreach($temporary in @($stage,$tmpRecord)){
    if(Test-Path -LiteralPath $temporary){Remove-Item -LiteralPath $temporary -Force}
  }
}
