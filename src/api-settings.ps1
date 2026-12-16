param([ValidateSet('Configure','Read','Probe','Library','Metadata','Request')][string]$Mode='Configure')
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new()
$path=Join-Path $env:LOCALAPPDATA 'CodexPromptAssistant\api-settings.json'

function New-ApiConfig([string]$url,[string]$model,[string]$key) {
  $uri=$null
  if (-not [Uri]::TryCreate($url.Trim(),[UriKind]::Absolute,[ref]$uri) -or
      $uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) {
    throw '请输入有效的 HTTPS 服务商地址'
  }
  $endpoint=$uri.AbsoluteUri.TrimEnd('/')
  if (-not $endpoint.EndsWith('/chat/completions',[StringComparison]::OrdinalIgnoreCase)) {
    $endpoint+='/chat/completions'
  }
  if (-not $model.Trim() -or -not $key.Trim() -or $key -match '\s') {throw '请填写模型 ID 和有效密钥'}
  return @{endpoint=$endpoint;model=$model.Trim();key=$key.Trim()}
}

function Read-Profile {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {return $null}
  try {return (Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json)}
  catch {return $null}
}

function Get-Key($profile) {
  if (-not $profile.secureKey) {return ''}
  try {
    $secret=ConvertTo-SecureString -String $profile.secureKey
    return ([PSCredential]::new('api',$secret)).GetNetworkCredential().Password
  } catch {return ''}
}

function Save-Profile($config) {
  $secure=ConvertTo-SecureString -String $config.key -AsPlainText -Force
  $record=@{endpoint=$config.endpoint;model=$config.model;secureKey=(ConvertFrom-SecureString -SecureString $secure)}
  $directory=Split-Path -Parent $path
  New-Item -ItemType Directory -Path $directory -Force | Out-Null
  $temporary=Join-Path $directory ([guid]::NewGuid().ToString('N')+'.tmp')
  try {
    [IO.File]::WriteAllText($temporary,($record|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))
    if (Test-Path -LiteralPath $path) {
      [IO.File]::Replace($temporary,$path,[System.Management.Automation.Language.NullString]::Value)
    } else { [IO.File]::Move($temporary,$path) }
  } finally {
    if (Test-Path -LiteralPath $temporary) {Remove-Item -LiteralPath $temporary -Force}
  }
}

function Get-SavedApiConfig {
  $profile=Read-Profile
  try {return New-ApiConfig $profile.endpoint $profile.model (Get-Key $profile)}
  catch {return $null}
}

if ($Mode -eq 'Library') {return}
if ($Mode -eq 'Read') {
  ConvertTo-Json -InputObject (Get-SavedApiConfig) -Compress
  exit
}

if ($Mode -eq 'Metadata') {
  $config=Get-SavedApiConfig
  $metadata=if ($config) {@{endpoint=$config.endpoint;model=$config.model}}
  [Console]::WriteLine((ConvertTo-Json -InputObject $metadata -Compress))
  exit
}

Add-Type -AssemblyName System.Net.Http
if ($Mode -eq 'Request') {
  [Console]::InputEncoding=[Text.UTF8Encoding]::new()
  $argsFromApp=[Console]::In.ReadToEnd() | ConvertFrom-Json
  $config=Get-SavedApiConfig
  if (!$config -or $argsFromApp.endpoint -cne $config.endpoint -or $argsFromApp.model -cne $config.model) {
    [Console]::WriteLine('{"status":401,"body":""}')
    exit
  }
  $handler=[Net.Http.HttpClientHandler]::new()
  $handler.AllowAutoRedirect=$false
  $client=[Net.Http.HttpClient]::new($handler)
  $request=[Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post,$config.endpoint)
  try {
    $request.Headers.Authorization=[Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer',$config.key)
    $request.Content=[Net.Http.StringContent]::new($argsFromApp.body,[Text.Encoding]::UTF8,'application/json')
    $reply=$client.SendAsync($request).GetAwaiter().GetResult()
    try {
      $result=@{status=[int]$reply.StatusCode;body=$reply.Content.ReadAsStringAsync().GetAwaiter().GetResult()}
      [Console]::WriteLine((ConvertTo-Json -InputObject $result -Compress))
    } finally {$reply.Dispose()}
  } finally {$request.Dispose();$client.Dispose()}
  exit
}

function Start-Probe($config) {
  $handler=[Net.Http.HttpClientHandler]::new()
  $handler.AllowAutoRedirect=$false
  $client=[Net.Http.HttpClient]::new($handler)
  $client.Timeout=[TimeSpan]::FromSeconds(25)
  $request=[Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post,$config.endpoint)
  $request.Headers.Authorization=[Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer',$config.key)
  $body=@{model=$config.model;stream=$false;response_format=@{type='json_object'};messages=@(
    @{role='user';content='Return only the JSON object {"ok":true}.'}
  )} | ConvertTo-Json -Depth 5 -Compress
  $request.Content=[Net.Http.StringContent]::new($body,[Text.Encoding]::UTF8,'application/json')
  return @{client=$client;request=$request;task=$client.SendAsync($request)}
}

function Read-Probe($probe) {
  $response=$null
  try {
    $response=$probe.task.GetAwaiter().GetResult()
    $status=[int]$response.StatusCode
    if ($status -eq 401) {return @{ok=$false;message="服务商未接受凭据（HTTP 401）"}}
    if ($status -eq 403) {return @{ok=$false;message="服务商拒绝访问，请检查模型和账号权限（HTTP 403）"}}
    if ($status -eq 429) {return @{ok=$false;message='API 请求受限（HTTP 429）'}}
    if (-not $response.IsSuccessStatusCode) {return @{ok=$false;message="连接失败（HTTP $status）"}}
    $choice=($response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json).choices[0]
    $decoded=$choice.message.content|ConvertFrom-Json
    if ($choice.finish_reason -eq 'stop' -and $decoded.ok -is [bool] -and $decoded.ok) {
      return @{ok=$true;message='连接成功，模型支持 JSON 输出'}
    }
    return @{ok=$false;message='模型没有返回可用的 JSON'}
  } catch {return @{ok=$false;message='请求失败、超时或模型返回格式无效'}}
  finally {
    if ($response) {$response.Dispose()}
    $probe.request.Dispose()
    $probe.client.Dispose()
  }
}

if ($Mode -eq 'Probe') {
  $inputConfig=[Console]::In.ReadToEnd() | ConvertFrom-Json
  $config=New-ApiConfig $inputConfig.endpoint $inputConfig.model $inputConfig.key
  ConvertTo-Json -InputObject (Read-Probe (Start-Probe $config)) -Compress
  exit
}

$existing=Get-Process -Name powershell -ErrorAction SilentlyContinue | Where-Object {
  $_.Id -ne $PID -and $_.SessionId -eq (Get-Process -Id $PID).SessionId -and
    $_.MainWindowTitle -eq 'Codex 提示词助手 · API 设置'
} | Select-Object -First 1
if ($existing) {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class ApiSettingsWindow {
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int cx, int cy, uint flags);
}
"@
  $handle=$existing.MainWindowHandle
  [void][ApiSettingsWindow]::ShowWindowAsync($handle,9)
  [void][ApiSettingsWindow]::SetWindowPos($handle,[IntPtr](-1),0,0,0,0,3)
  try {
    [void](New-Object -ComObject WScript.Shell).AppActivate($existing.Id)
    Start-Sleep -Milliseconds 1800
  }
  finally {[void][ApiSettingsWindow]::SetWindowPos($handle,[IntPtr](-2),0,0,0,0,3)}
  exit
}

Add-Type -AssemblyName PresentationFramework
[xml]$xaml=@'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
 xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
 Title="Codex 提示词助手 · API 设置" Width="480" SizeToContent="Height"
 WindowStartupLocation="CenterScreen" ResizeMode="NoResize">
 <StackPanel Margin="24">
  <TextBlock Text="API 设置" FontSize="22" FontWeight="SemiBold" Margin="0,0,0,14"/>
  <Label Content="_服务商地址" Target="{Binding ElementName=Endpoint}"/>
  <TextBox x:Name="Endpoint" Padding="6"/>
  <Label Content="_模型 ID" Target="{Binding ElementName=Model}" Margin="0,8,0,0"/>
  <TextBox x:Name="Model" Padding="6"/>
  <Label Content="_API 密钥" Target="{Binding ElementName=Key}" Margin="0,8,0,0"/>
  <PasswordBox x:Name="Key" Padding="6"/>
  <TextBlock x:Name="Status" TextWrapping="Wrap" Margin="0,12,0,12"/>
  <StackPanel Orientation="Horizontal" HorizontalAlignment="Right">
   <Button x:Name="Probe" Content="测试连接" Padding="12,5" Margin="0,0,8,0"/>
   <Button x:Name="Save" Content="保存" Padding="16,5" IsEnabled="False" Margin="0,0,8,0"/>
   <Button x:Name="Close" Content="关闭" Padding="12,5" IsCancel="True"/>
  </StackPanel>
 </StackPanel>
</Window>
'@
$window=[Windows.Markup.XamlReader]::Load([Xml.XmlNodeReader]::new($xaml))
$endpoint=$window.FindName('Endpoint')
$model=$window.FindName('Model')
$keyBox=$window.FindName('Key')
$statusText=$window.FindName('Status')
$probeButton=$window.FindName('Probe')
$saveButton=$window.FindName('Save')
$profile=Read-Profile
$endpoint.Text=if ($profile.endpoint) {$profile.endpoint} else {[Environment]::GetEnvironmentVariable('CODEX_PROMPT_API_URL','User')}
$model.Text=if ($profile.model) {$profile.model} else {[Environment]::GetEnvironmentVariable('CODEX_PROMPT_API_MODEL','User')}
$statusText.Text=if ($profile.secureKey) {'已保存密钥。地址相同时，留空可继续使用该密钥。测试仅发送一条短消息。'} else {'测试仅发送一条短消息。请输入服务商密钥后测试并保存。'}
$script:approved=$null
$script:saved=$false
$script:pendingProbe=$null
$timer=[Windows.Threading.DispatcherTimer]::new()
$timer.Interval=[TimeSpan]::FromMilliseconds(120)
$invalidate={ $script:approved=$null; $saveButton.IsEnabled=$false }
$endpoint.Add_TextChanged($invalidate)
$model.Add_TextChanged($invalidate)
$keyBox.Add_PasswordChanged($invalidate)
$timer.Add_Tick({
  if (-not $script:pendingProbe.task.IsCompleted) {return}
  $timer.Stop()
  $result=Read-Probe $script:pendingProbe
  if ($result.ok) {$script:approved=$script:pendingProbe.config}
  $script:pendingProbe=$null
  $endpoint.IsEnabled=$model.IsEnabled=$keyBox.IsEnabled=$probeButton.IsEnabled=$true
  $statusText.Text=$result.message
  $saveButton.IsEnabled=$result.ok
})
$probeButton.Add_Click({
  try {
    & $invalidate
    $entered=$keyBox.Password
    if (-not $entered -and $profile.secureKey) {
      $target=New-ApiConfig $endpoint.Text $model.Text 'placeholder'
      if ($target.endpoint -ceq $profile.endpoint) {$entered=Get-Key $profile}
    }
    $config=New-ApiConfig $endpoint.Text $model.Text $entered
    $script:pendingProbe=Start-Probe $config
    $script:pendingProbe.config=$config
    $endpoint.IsEnabled=$model.IsEnabled=$keyBox.IsEnabled=$probeButton.IsEnabled=$false
    $statusText.Text='正在测试连接…'
    $timer.Start()
  } catch { $statusText.Text='请核对 HTTPS 地址、模型 ID 和密钥后再测试。' }
})
$saveButton.Add_Click({
  if (-not $script:approved) {return}
  try { Save-Profile $script:approved; $script:saved=$true; $window.Close() }
  catch { $statusText.Text='保存失败，请检查当前用户目录的写入权限。' }
})
$window.FindName('Close').Add_Click({$window.Close()})
$window.Add_Closed({
  $timer.Stop()
  if ($script:pendingProbe) {$script:pendingProbe.client.Dispose();$script:pendingProbe.request.Dispose()}
})
$raiseTimer=[Windows.Threading.DispatcherTimer]::new()
$raiseTimer.Interval=[TimeSpan]::FromMilliseconds(1800)
$raiseTimer.Add_Tick({$raiseTimer.Stop(); $window.Topmost=$false})
$window.Add_Loaded({$window.Topmost=$true; [void]$window.Activate(); $raiseTimer.Start()})
$window.Add_Closed({$raiseTimer.Stop()})
[void]$window.ShowDialog()

if ($script:saved) {exit 10}
