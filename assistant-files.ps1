# Only copy files named by this release. Keep personal configuration outside the manifest.
function Get-AssistantRuntime([string]$Source) {
  $hash = '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'
  $path = Join-Path $Source 'runtime\node.exe'
  if (!(Test-Path -LiteralPath $path -PathType Leaf)) {
    throw 'This is the source archive. Download the Windows x64 ZIP from Releases, or add the verified Node.js 24.24.0 x64 executable to runtime\node.exe.'
  }
  if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $hash) { throw 'Node.js checksum mismatch. Download a fresh release.' }
  $signature = Get-AuthenticodeSignature -LiteralPath $path
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN=OpenJS Foundation(?:,|$)') {
    throw 'Could not verify the OpenJS Foundation signature on node.exe.'
  }
  return $path
}

$CodexAssistantFiles=@('runtime\node.exe','runtime\NODE-LICENSE.txt','src\codex-draft-button.mjs',
  'src\codex-draft-rewrite.mjs','src\codex-draft-watch.mjs','src\api-settings.ps1',
  'src\codex-draft-details.test.mjs','src\codex-draft-quality.test.mjs','src\codex-draft-rewrite.test.mjs',
  'src\benchmark.mjs','src\opencode-assistant.test.mjs','src\opencode-native.mjs',
  'src\opencode-native-renderer.js','src\patch-opencode.mjs','assistant-files.ps1',
  'launch.ps1','watch.vbs','launch.vbs','uninstall.ps1','diagnose.ps1','README.md')

function Stop-AssistantProcesses([string]$Root,[switch]$CheckOnly) {
  $node=Join-Path $Root 'runtime\node.exe'
  $scripts=@('src\codex-draft-watch.mjs','src\codex-draft-button.mjs')
  $owned=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {$_.ExecutablePath -eq $node})
  foreach($p in $owned) {
    if (!$p.CommandLine -or !($scripts | Where-Object {$p.CommandLine.Contains((Join-Path $Root $_))})) {
      throw 'Another program is using the private Node runtime. Close it before updating.'
    }
  }
  if($CheckOnly -and $owned.Count){throw 'Test mode will not stop running processes.'}
  foreach($script in $scripts){
    $scriptPath=Join-Path $Root $script
    $processes=Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
      $_.ExecutablePath -eq $node -and $_.CommandLine -and $_.CommandLine.Contains($scriptPath)
    }
    foreach($p in $processes){
      $running=Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
      if($running -and $running.Path -eq $node -and [Math]::Abs(($running.StartTime-$p.CreationDate).TotalSeconds) -lt 1){
        Stop-Process -InputObject $running -ErrorAction Stop
        if(!$running.WaitForExit(5000)){throw 'The assistant process did not exit in time.'}
      }
    }
  }
}

function Install-AssistantFiles([string]$Source,[string]$Destination,[string[]]$Files,[scriptblock]$Commit) {
  $changes = @()
  $id = [guid]::NewGuid().ToString('N')
  try {
    foreach ($name in $Files) {
      $from = Join-Path $Source $name
      $to = Join-Path $Destination $name
      if (!(Test-Path -LiteralPath $from -PathType Leaf)) { throw "Missing package file: $name" }
      $directory = Split-Path -Parent $to
      New-Item -ItemType Directory -Path $directory -Force | Out-Null
      foreach ($p in @($Destination,$directory,$to)) {
        if ((Test-Path -LiteralPath $p) -and ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Unsafe installation path: $p" }
      }
      $existed = Test-Path -LiteralPath $to -PathType Leaf
      $hash = (Get-FileHash -LiteralPath $from).Hash
      if ($existed -and (Get-FileHash -LiteralPath $to).Hash -eq $hash) { continue }
      $entry = @{to=$to; stage="$to.$id.new"; before="$to.$id.bak"; existed=$existed; changed=$false}
      $changes += $entry
      [IO.File]::Copy($from,$entry.stage)
      if ((Get-FileHash -LiteralPath $entry.stage).Hash -ne $hash) { throw "File copy verification failed: $name" }
    }
    foreach ($entry in $changes) {
      if ($entry.existed) { [IO.File]::Replace($entry.stage,$entry.to,$entry.before) }
      else { [IO.File]::Move($entry.stage,$entry.to) }
      $entry.changed = $true
    }
    if ($Commit) { & $Commit }
  } catch {
    $failure = $_
    foreach ($entry in $changes) {
      if (!$entry.changed) { continue }
      try {
        if ($entry.existed) { [IO.File]::Replace($entry.before,$entry.to,[System.Management.Automation.Language.NullString]::Value) }
        else { Remove-Item -LiteralPath $entry.to -Force }
      } catch { Write-Warning "Rollback failed for $($entry.to). Retained backup: $($entry.before)" }
    }
    throw $failure
  } finally {
    foreach ($entry in $changes) {
      if (Test-Path -LiteralPath $entry.stage) { Remove-Item -LiteralPath $entry.stage -Force -ErrorAction SilentlyContinue }
    }
  }
  foreach ($entry in $changes) {
    if ($entry.existed) { Remove-Item -LiteralPath $entry.before -Force -ErrorAction SilentlyContinue }
  }
}
