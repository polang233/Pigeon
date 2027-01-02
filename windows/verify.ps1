param([string]$SdkPackage, [switch]$NoWindow, [string]$SetupPath, [string]$PreviousSetupPath)
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot
$lab = Join-Path $root (".local\windows\lab-" + [guid]::NewGuid().ToString("N").Substring(0,8))
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$original = [Environment]::GetEnvironmentVariables()
$hostProcess = $null
$installed = $false
$foreign = $null
$failure = $null
function Get-TestPort {
  do {
    $l = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
    $l.Start()
    $number = $l.LocalEndpoint.Port
    $l.Stop()
  } while ($number -eq 47321)
  $number
}
function Invoke-Setup([string]$Arguments, [int]$Expected = 0) {
  $r = Start-Process -FilePath $setup -ArgumentList $Arguments -Wait -PassThru
  if ($r.ExitCode -ne $Expected) { throw "Setup $Arguments expected $Expected got $($r.ExitCode)" }
}
# 只运行按 SHA256 核对过的旧安装包。值为空表示原始旧预览版（文件名清单），否则是已发布正式版的版本号（SHA256 清单）。
$knownPrevious = @{
  '164fabf6fbde00767c97dd9bf0fddf601ec1e12e48ab2c53e06a6edf3d97c8f0' = ''
  '87def00e2ff9f29d7530baa5e63327858706db152319c59a222888f88bd96740' = '1.0.0'
  'db4bf8334d54bc3b245be284b6a544ac39c0da8e125f7e607806a9fa4be43774' = '1.0.1'
  '6b34e5f09e19a38a0ac1da5dde6cdce909102f18c4f6b304d36a89b95f6b591d' = '1.1.0'
  '5b65c6d162af6baca5108f7d52137d4fc79850d1f08e3b7500d97f1f2f7e726b' = '1.1.1'
  '26db0754340b128a319d678533e45af4a380829e27acbee6a41062fce03e63ad' = '1.1.2'
  '5d1736903d8d855d5b73486b0b20ac40cb5fa55ebcb905cb70ddca110e7bde11' = '1.1.3'
  'c19cf78fbe3b9c87b0de91dbcd416ea3e182cd5a71ea3b0b2e20e9da6c1b11d0' = '1.1.5'
  'b829f7b64fc91da28fe55bb7d3184b9e895231b3db5042d584b431c382402aef' = '1.2.0'
}
function Read-Json([string]$Path) { [IO.File]::ReadAllText($Path) | ConvertFrom-Json }
# 读出安装包内嵌的 app.zip：每个文件的 SHA256 和插件版本号。只读资源，不执行安装包。
function Read-Package([string]$Path) {
  Add-Type -AssemblyName System.IO.Compression
  $stream = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($Path)).GetManifestResourceStream('app.zip')
  if (!$stream) { throw 'Package resource' }
  $zip = New-Object IO.Compression.ZipArchive($stream)
  $sha = [Security.Cryptography.SHA256]::Create()
  $list = @{}
  try {
    foreach ($item in $zip.Entries) {
      if ($item.Name.Length -eq 0) { continue }
      $data = $item.Open()
      try { $list[$item.FullName.Replace('\','/')] = [BitConverter]::ToString($sha.ComputeHash($data)).Replace('-','') }
      finally { $data.Dispose() }
    }
    # Windows 自带的 PowerShell 5.1 打包时用反斜杠分隔目录
    $plugin = $zip.Entries | Where-Object { $_.FullName.Replace('\','/') -eq 'plugin/.claude-plugin/plugin.json' }
    if (!$plugin) { throw 'Package version' }
    $data = $plugin.Open()
    try { $version = ((New-Object IO.StreamReader($data)).ReadToEnd() | ConvertFrom-Json).version }
    finally { $data.Dispose() }
  } finally {
    $zip.Dispose()
    $sha.Dispose()
  }
  @{ Files = $list; Version = $version }
}
# 安装目录必须正好是新包的内容，加上安装器生成的 node.path 和 .pigeon-install。清单记录的摘要要和实际文件一致。
function Assert-Package([hashtable]$Package) {
  $actual = @{}
  foreach ($entry in (Get-ChildItem -LiteralPath $app -Recurse -Force -File)) {
    $actual[$entry.FullName.Substring($app.Length + 1).Replace('\','/')] = (Get-FileHash -LiteralPath $entry.FullName).Hash
  }
  $manifest = Read-Json "$app\.pigeon-install"
  if ($manifest.format -ne 2 -or !(Test-Path -LiteralPath ([IO.File]::ReadAllText("$app\node.path")) -PathType Leaf)) { throw 'Manifest format' }
  $recorded = @{}
  foreach ($pair in $manifest.files) { $recorded[$pair[0]] = $pair[1] }
  $actual.Remove('.pigeon-install')
  if ($recorded.Count -ne $actual.Count) { throw 'Manifest file count' }
  foreach ($name in $actual.Keys) { if ($recorded[$name] -ne $actual[$name]) { throw "Manifest $name" } }
  $actual.Remove('node.path')
  if ($actual.Count -ne $Package.Files.Count) { throw 'Installed file count' }
  foreach ($name in $Package.Files.Keys) { if ($actual[$name] -ne $Package.Files[$name]) { throw "Installed $name" } }
  $manifest
}
# 应用列表里的名称、版本和卸载命令。卸载程序必须与这次运行的安装包逐字节一致，签名才会保留。
function Assert-Listing([string]$Version) {
  $entry = Get-ItemProperty -LiteralPath $listing
  if ($entry.DisplayName -ne 'Pigeon' -or $entry.DisplayVersion -ne $Version -or $entry.Publisher -ne 'polang233' -or
      $entry.InstallLocation -ne $app -or $entry.DisplayIcon -ne "$app\Pigeon.exe" -or $entry.EstimatedSize -le 0) { throw 'App list entry' }
  if ($entry.UninstallString -ne "`"$keeper`" --remove" -or $entry.QuietUninstallString -ne "`"$keeper`" --remove --silent") { throw 'App list command' }
  if ((Get-FileHash -LiteralPath $keeper).Hash -ne (Get-FileHash -LiteralPath $setup).Hash) { throw 'Uninstaller copy' }
}
function Start-Host {
  $p = Start-Process "$app\Pigeon.exe" -PassThru
  for ($n = 0; $n -lt 80; $n++) {
    Start-Sleep -Milliseconds 500
    $p.Refresh()
    if ($p.HasExited) { throw "Host exited" }
    if ($p.MainWindowTitle.EndsWith("Windows")) { return $p }
  }
  # 卡在启动时，看得出是窗口没反应、本机服务没起来，还是只差页面
  try { Invoke-RestMethod -Uri "$api/settings" -TimeoutSec 2 | Out-Null; $service = 'yes' } catch { $service = 'no' }
  $views = @(Get-Process msedgewebview2 -ErrorAction SilentlyContinue).Count
  $state = "title='$($p.MainWindowTitle)' responding=$($p.Responding) service=$service webview2=$views"
  $p.Kill()
  $p.WaitForExit()
  throw "WebView2 did not enter live mode in 40s: $state"
}
function Stop-Host {
  Stop-Process -Id $script:hostProcess.Id -Force
  $script:hostProcess.WaitForExit()
  $script:hostProcess = $null
  for ($n = 0; $n -lt 25; $n++) {
    try { Invoke-RestMethod -Uri "http://127.0.0.1:$env:PIGEON_PORT/api/settings" -TimeoutSec 1 | Out-Null } catch { return }
    Start-Sleep -Milliseconds 200
  }
  throw "Orphan service"
}
try {
  foreach ($k in $original.Keys) {
    if ($k -match '^(PIGEON_|GROK_|OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_|MAGPIE_|NODE_OPTIONS|NODE_PATH)') {
      [Environment]::SetEnvironmentVariable($k,$null)
    }
  }
  $env:HOME = "$lab\home"
  $env:USERPROFILE = $env:HOME
  $env:APPDATA = "$lab\roaming"
  $env:LOCALAPPDATA = "$lab\local"
  $env:TMP = "$lab\tmp"
  $env:TEMP = $env:TMP
  $env:CODEX_HOME = "$lab\codex"
  $env:XDG_CONFIG_HOME = "$lab\config"
  $env:PIGEON_BIN_DIRS = "$lab\bin"
  $env:PIGEON_APPS_DIRS = "$lab\bin"
  $env:PIGEON_NO_WAKE = '1'
  # HKCU 不随上面的目录隔离，用单独的键名，不碰本机真正安装的 Pigeon
  $env:PIGEON_UNINSTALL_KEY = 'Pigeon-lab-' + [guid]::NewGuid().ToString('N').Substring(0,8)
  $listing = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$env:PIGEON_UNINSTALL_KEY"
  $env:MAGPIE_PORT = Get-TestPort
  $env:PIGEON_PORT = Get-TestPort
  $env:PATH = (Split-Path $node) + ";" + $env:SystemRoot + "\System32;" + $env:SystemRoot
  New-Item -ItemType Directory -Path $env:HOME,$env:APPDATA,$env:LOCALAPPDATA,$env:TMP,$env:PIGEON_BIN_DIRS | Out-Null
  $app = "$env:LOCALAPPDATA\Programs\Pigeon"
  $keeper = "$env:LOCALAPPDATA\Pigeon\PigeonSetup.exe"
  $history = "$env:XDG_CONFIG_HOME\pigeon\keep.txt"
  [IO.Directory]::CreateDirectory((Split-Path $history)) | Out-Null
  [IO.File]::WriteAllText($history, 'keep')
  $shortcut = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Pigeon.lnk"
  $settingsFile = "$env:APPDATA\Pigeon\settings.json"
  $journal = "$env:XDG_CONFIG_HOME\pigeon\journal.json"
  $config = "$env:CODEX_HOME\config.toml"
  $api = "http://127.0.0.1:$env:PIGEON_PORT/api"
  if ($SetupPath) { $next = (Resolve-Path -LiteralPath $SetupPath).Path }
  else { $next = & "$PSScriptRoot\build.ps1" -SdkPackage $SdkPackage | Select-Object -Last 1 }
  Write-Host "BUILD SHA256 $((Get-FileHash $next).Hash)"
  $package = Read-Package $next
  $oldVersion = ''
  if ($PreviousSetupPath) {
    $setup = (Resolve-Path -LiteralPath $PreviousSetupPath).Path
    $previousHash = (Get-FileHash $setup).Hash
    if (!$knownPrevious.ContainsKey($previousHash)) { throw 'Previous setup SHA256' }
    $oldVersion = $knownPrevious[$previousHash]
    Invoke-Setup '--silent'
    $oldHost = (Get-FileHash "$app\Pigeon.exe").Hash
    $oldManifest = [IO.File]::ReadAllText("$app\.pigeon-install")
    Write-Host 'PREVIOUS PACKAGE INSTALL PASS'
  }
  $setup = $next
  if ($oldVersion) {
    # 正式版写的是 SHA256 清单，升级走普通的逐文件核对，不经过旧预览版的整包摘要。
    if ((Read-Json "$app\plugin\.claude-plugin\plugin.json").version -ne $oldVersion -or (ConvertFrom-Json $oldManifest).format -ne 2) { throw 'Previous version' }
    if (!(Test-Path -LiteralPath $shortcut)) { throw 'Previous shortcut' }
    $oldLink = (Get-FileHash -LiteralPath $shortcut).Hash
    & $node "$app\plugin\scripts\pigeon.mjs" agents add codex --places config --json | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Previous MCP setup' }
    $oldConfig = (Get-FileHash $config).Hash
    if ($NoWindow) {
      [IO.Directory]::CreateDirectory((Split-Path $settingsFile)) | Out-Null
      [IO.File]::WriteAllText($settingsFile, '{"upgradeKeep":"' + $oldVersion + '"}')
    } else {
      # 旧版宿主运行时写入设置。新安装包必须拒绝升级，且不打扰正在运行的旧版。
      $hostProcess = Start-Host
      Invoke-RestMethod -Uri "$api/settings" -Method Patch -ContentType 'application/json' -Body ('{"upgradeKeep":"' + $oldVersion + '"}') | Out-Null
      if ((Invoke-RestMethod "$api/version").app -ne $oldVersion) { throw 'Previous running version' }
      Invoke-Setup '--silent' 10
      $hostProcess.Refresh()
      if ($hostProcess.HasExited -or (Get-FileHash "$app\Pigeon.exe").Hash -ne $oldHost -or (Invoke-RestMethod "$api/version").app -ne $oldVersion) { throw 'Running previous version disturbed' }
      Write-Host 'PREVIOUS VERSION RUNNING BLOCK PASS'
      Stop-Host
    }
    [IO.File]::WriteAllText($journal, '{"notes":[{"id":"b-upgrade","state":"home"}]}')
    $oldSettings = (Get-FileHash $settingsFile).Hash
    $oldJournal = (Get-FileHash $journal).Hash
  }
  Invoke-Setup '--silent'
  $installed = $true
  if (!(Test-Path "$app\Pigeon.exe") -or (Test-Path "$app\web\art\local") -or (Test-Path "$app\web\test")) { throw "Package content" }
  $manifest = Assert-Package $package
  if ((Test-Path "$app.pending") -or (Test-Path "$app.maintenance") -or (Test-Path "$app.work-*")) { throw 'Maintenance leftovers' }
  Write-Host 'INSTALL PASS'
  foreach ($file in $setup,"$app\Pigeon.exe","$app\Pigeon.Job.exe") {
    $info = (Get-Item -LiteralPath $file).VersionInfo
    if ($info.ProductName -ne 'Pigeon' -or $info.ProductVersion -ne $package.Version -or $info.FileVersion -ne "$($package.Version).0") { throw "Version info $file" }
  }
  Assert-Listing $package.Version
  Write-Host 'VERSION INFO + APP LIST PASS'
  if ($PreviousSetupPath) {
    if ((Get-FileHash "$app\Pigeon.exe").Hash -eq $oldHost -or [IO.File]::ReadAllText("$app\.pigeon-install") -eq $oldManifest) { throw 'Old host retained' }
    Write-Host 'PREVIOUS PACKAGE UPGRADE PASS'
  }
  if ($oldVersion) {
    $newVersion = (Read-Json "$app\plugin\.claude-plugin\plugin.json").version
    if ($newVersion -ne $package.Version) { throw 'Installed version' }
    Write-Host "VERSION $oldVersion -> $newVersion"
    if ($newVersion -eq $oldVersion) { Write-Warning 'New package has the same version as the previous release' }
    if ((Get-FileHash $settingsFile).Hash -ne $oldSettings -or (Get-FileHash $journal).Hash -ne $oldJournal -or
        [IO.File]::ReadAllText($history) -ne 'keep' -or (Get-FileHash $config).Hash -ne $oldConfig) { throw 'User data changed by upgrade' }
    if ((Get-FileHash -LiteralPath $shortcut).Hash -ne $oldLink -or $manifest.shortcut -ne $oldLink) { throw 'Shortcut ownership' }
    Write-Host 'UPGRADE KEEPS SETTINGS + HISTORY + MCP + SHORTCUT PASS'
    if (!$NoWindow) {
      $hostProcess = Start-Host
      if ((Invoke-RestMethod "$api/version").app -ne $newVersion -or (Invoke-RestMethod "$api/settings").upgradeKeep -ne $oldVersion) { throw 'Upgraded host' }
      Stop-Host
      Write-Host 'UPGRADED HOST LIVE PASS'
    }
    & $node "$app\plugin\scripts\pigeon.mjs" agents remove codex --places config --json | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Upgraded MCP restore' }
  }
  $preview = "$app\web\index.html"
  $good = [IO.File]::ReadAllBytes($preview)
  $previewHash = (Get-FileHash $preview).Hash
  $hostHash = (Get-FileHash "$app\Pigeon.exe").Hash
  Invoke-Setup '--silent'
  [IO.File]::Delete($preview)
  Invoke-Setup '--silent'
  if ((Get-FileHash $preview).Hash -ne $previewHash) { throw 'Repair failed' }
  [IO.File]::WriteAllText($preview, 'edited')
  Invoke-Setup '--silent' 11
  Invoke-Setup '--silent --remove' 11
  if ([IO.File]::ReadAllText($preview) -ne 'edited') { throw 'Changed file lost' }
  [IO.File]::WriteAllBytes($preview, $good)
  [IO.File]::WriteAllText("$app\personal.txt", 'keep')
  Invoke-Setup '--silent' 11
  Invoke-Setup '--silent --remove' 11
  if ([IO.File]::ReadAllText("$app\personal.txt") -ne 'keep') { throw 'Unknown file lost' }
  Move-Item "$app\personal.txt" "$lab\personal.txt"
  Write-Host 'REPAIR + MODIFIED + EXTRA FILE PASS'
  [IO.File]::WriteAllText($journal, '{"notes":[{"state":"flying"}]}')
  Invoke-Setup '--silent' 10
  Invoke-Setup '--silent --remove' 10
  [IO.File]::WriteAllText($journal, '{"notes":[]}')
  Write-Host 'ACTIVE TASK BLOCK PASS'
  $cli = "$app\plugin\scripts\pigeon.mjs"
  & $node $cli agents add codex --places config --json | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'MCP setup' }
  $before = (Get-FileHash $config).Hash
  Invoke-Setup '--silent --remove' 12
  Assert-Listing $package.Version
  Invoke-Setup '--silent'
  if ((Get-FileHash $config).Hash -ne $before) { throw 'MCP overwritten' }
  & $node $cli agents remove codex --places config --json | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'MCP restore' }
  [IO.File]::WriteAllText($config, "[mcp_servers.pigeon]" + [char]10 + 'command = "other.exe"')
  $foreign = (Get-FileHash $config).Hash
  Write-Host 'MCP PRESERVE + UNINSTALL GUARD PASS'
  $env:PIGEON_TEST_APP = $app
  # 在实际切换目录前获取全部受管文件的摘要，避免只比较宿主文件产生误判。
  $snapshot = @{}
  foreach ($entry in (Get-ChildItem -LiteralPath $app -Recurse -Force -File)) {
    $snapshot[$entry.FullName] = (Get-FileHash -LiteralPath $entry.FullName).Hash
  }
  & $node "$PSScriptRoot\maintenance.test.mjs" --interrupt-fixture
  if ($LASTEXITCODE -ne 88 -or !(Test-Path "$app.pending")) { throw 'Expected interruption' }
  Invoke-Setup '--silent --recover'
  if ((Test-Path "$app.pending") -or (Get-FileHash "$app\Pigeon.exe").Hash -ne $hostHash) { throw 'Recovery failed' }
  $restored = @(Get-ChildItem -LiteralPath $app -Recurse -Force -File)
  if ($restored.Count -ne $snapshot.Count) { throw 'Recovered file count changed' }
  foreach ($entry in $restored) {
    if ($snapshot[$entry.FullName] -ne (Get-FileHash -LiteralPath $entry.FullName).Hash) { throw 'Recovered bytes changed' }
  }
  Invoke-Setup '--silent --recover' 16
  Write-Host 'INTERRUPTION + ROLLBACK PASS'
  & $node --test "$PSScriptRoot\maintenance.test.mjs" "$PSScriptRoot\test.mjs"
  if ($LASTEXITCODE -ne 0) { throw "Integration tests failed" }
  if (!$NoWindow) {
    foreach ($i in 1,2) {
      $hostProcess = Start-Host
      if ($i -eq 1) {
        Invoke-RestMethod -Uri "$api/settings" -Method Patch -ContentType 'application/json' -Body '{"testRestart":true}' | Out-Null
        Add-Type 'using System; using System.Runtime.InteropServices; public class PigeonWindow { [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l); }'
        if (![PigeonWindow]::PostMessage($hostProcess.MainWindowHandle, 0x112, [IntPtr]0xf060, [IntPtr]::Zero)) { throw "SC_CLOSE" }
        Start-Sleep -Milliseconds 800
        if ($hostProcess.HasExited -or !(Invoke-RestMethod "$api/settings").testRestart) { throw "Tray" }
        Invoke-Setup '--silent' 10
        Invoke-Setup '--silent --remove' 10
        if (!(Invoke-RestMethod "$api/settings").testRestart) { throw 'Running app disturbed' }
        Write-Host 'WEBVIEW LIVE + TRAY PASS'
        Write-Host 'RUNNING APP BLOCK PASS'
      } elseif (!(Invoke-RestMethod "$api/settings").testRestart) { throw "Restore" }
      Stop-Host
    }
    Write-Host 'RESTART PASS'
  }
} catch {
  # 先写下真正的原因。下面的清理再出错，也不会盖住它。
  $failure = $_
  Write-Host "FAILED: $($_.Exception.Message)"
  Write-Host $_.InvocationInfo.PositionMessage
  Write-Host $_.ScriptStackTrace
  throw
} finally {
  if ($hostProcess -and !$hostProcess.HasExited) { $hostProcess.Kill(); $hostProcess.WaitForExit() }
  try {
    if ($installed) {
      # 从应用列表登记的命令卸载，与用户在系统设置里点“卸载”走同一条路
      $command = (Get-ItemProperty -LiteralPath $listing).QuietUninstallString
      if ($command -notmatch '^"([^"]+)" (--remove --silent)$') { throw 'Uninstall command' }
      $setup = $Matches[1]
      Invoke-Setup $Matches[2]
      $setup = $next
      if ((Test-Path -LiteralPath $listing) -or (Test-Path -LiteralPath $keeper)) { throw 'App list leftovers' }
      if ((Test-Path "$app\Pigeon.exe") -or (Test-Path -LiteralPath $shortcut)) { throw 'Uninstall failed' }
      Write-Host 'UNINSTALL PASS'
      if ($foreign -and ((Get-FileHash $config).Hash -ne $foreign -or [IO.File]::ReadAllText($history) -ne 'keep')) { throw 'User data lost' }
      if ($foreign) {
        [IO.Directory]::CreateDirectory($app) | Out-Null
        [IO.File]::WriteAllText("$app\manual.txt", 'keep')
        Invoke-Setup '--silent' 11
        Invoke-Setup '--silent --remove' 11
        if ([IO.File]::ReadAllText("$app\manual.txt") -ne 'keep') { throw 'Manual install lost' }
        Write-Host 'USER DATA + FOREIGN MCP + MANUAL DIRECTORY PASS'
      }
    }
  } catch {
    if (!$failure) { throw }
    Write-Host "CLEANUP ALSO FAILED: $($_.Exception.Message)"
  } finally {
    # 中途失败时也不在真实注册表里留下测试项。只删这次随机命名的键
    if ($listing -match '\\Pigeon-lab-[a-f0-9]{8}$' -and (Test-Path -LiteralPath $listing)) { Remove-Item -LiteralPath $listing -Recurse -Force }
    foreach ($k in [Environment]::GetEnvironmentVariables().Keys) {
      if (!$original.ContainsKey($k)) { [Environment]::SetEnvironmentVariable($k,$null) }
    }
    foreach ($k in $original.Keys) { [Environment]::SetEnvironmentVariable($k,$original[$k]) }
  }
}
