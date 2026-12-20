param([string]$SdkPackage, [switch]$NoWindow, [string]$SetupPath, [string]$PreviousSetupPath)
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot
$lab = Join-Path $root (".local\windows\lab-" + [guid]::NewGuid().ToString("N").Substring(0,8))
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$original = [Environment]::GetEnvironmentVariables()
$hostProcess = $null
$installed = $false
$foreign = $null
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
  $env:MAGPIE_PORT = Get-TestPort
  $env:PIGEON_PORT = Get-TestPort
  $env:PATH = (Split-Path $node) + ";" + $env:SystemRoot + "\System32;" + $env:SystemRoot
  New-Item -ItemType Directory -Path $env:HOME,$env:APPDATA,$env:LOCALAPPDATA,$env:TMP,$env:PIGEON_BIN_DIRS | Out-Null
  $app = "$env:LOCALAPPDATA\Programs\Pigeon"
  $history = "$env:XDG_CONFIG_HOME\pigeon\keep.txt"
  [IO.Directory]::CreateDirectory((Split-Path $history)) | Out-Null
  [IO.File]::WriteAllText($history, 'keep')
  if ($PreviousSetupPath) {
    $setup = (Resolve-Path -LiteralPath $PreviousSetupPath).Path
    if ((Get-FileHash $setup).Hash -ne '164fabf6fbde00767c97dd9bf0fddf601ec1e12e48ab2c53e06a6edf3d97c8f0') { throw 'Previous setup SHA256' }
    Invoke-Setup '--silent'
    $oldHost = (Get-FileHash "$app\Pigeon.exe").Hash
    Write-Host 'PREVIOUS PACKAGE INSTALL PASS'
  }
  if ($SetupPath) { $setup = (Resolve-Path -LiteralPath $SetupPath).Path }
  else { $setup = & "$PSScriptRoot\build.ps1" -SdkPackage $SdkPackage | Select-Object -Last 1 }
  Write-Host "BUILD SHA256 $((Get-FileHash $setup).Hash)"
  Invoke-Setup '--silent'
  $installed = $true
  if (!(Test-Path "$app\Pigeon.exe") -or (Test-Path "$app\web\art\local") -or (Test-Path "$app\web\test")) { throw "Package content" }
  Write-Host 'INSTALL PASS'
  if ($PreviousSetupPath) {
    if ((Get-FileHash "$app\Pigeon.exe").Hash -eq $oldHost) { throw 'Old host retained' }
    Write-Host 'LEGACY UPGRADE PASS'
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
  $journal = "$env:XDG_CONFIG_HOME\pigeon\journal.json"
  [IO.File]::WriteAllText($journal, '{"notes":[{"state":"flying"}]}')
  Invoke-Setup '--silent' 10
  Invoke-Setup '--silent --remove' 10
  [IO.File]::WriteAllText($journal, '{"notes":[]}')
  Write-Host 'ACTIVE TASK BLOCK PASS'
  $cli = "$app\plugin\scripts\pigeon.mjs"
  & $node $cli agents add codex --places config --json | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'MCP setup' }
  $config = "$env:CODEX_HOME\config.toml"
  $before = (Get-FileHash $config).Hash
  Invoke-Setup '--silent --remove' 12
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
    $url = "http://127.0.0.1:$env:PIGEON_PORT/api/settings"
    foreach ($i in 1,2) {
      $hostProcess = Start-Process "$app\Pigeon.exe" -PassThru
      for ($n = 0; $n -lt 80; $n++) {
        Start-Sleep -Milliseconds 500
        $hostProcess.Refresh()
        if ($hostProcess.HasExited) { throw "Host exited" }
        if ($hostProcess.MainWindowTitle.EndsWith("Windows")) { break }
      }
      if ($n -eq 80) { throw "WebView2 did not enter live mode" }
      if ($i -eq 1) {
        Invoke-RestMethod -Uri $url -Method Patch -ContentType 'application/json' -Body '{"testRestart":true}' | Out-Null
        Add-Type 'using System; using System.Runtime.InteropServices; public class PigeonWindow { [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l); }'
        if (![PigeonWindow]::PostMessage($hostProcess.MainWindowHandle, 0x112, [IntPtr]0xf060, [IntPtr]::Zero)) { throw "SC_CLOSE" }
        Start-Sleep -Milliseconds 800
        if ($hostProcess.HasExited -or !(Invoke-RestMethod $url).testRestart) { throw "Tray" }
        Invoke-Setup '--silent' 10
        Invoke-Setup '--silent --remove' 10
        if (!(Invoke-RestMethod $url).testRestart) { throw 'Running app disturbed' }
        Write-Host 'WEBVIEW LIVE + TRAY PASS'
        Write-Host 'RUNNING APP BLOCK PASS'
      } elseif (!(Invoke-RestMethod $url).testRestart) { throw "Restore" }
      Stop-Process -Id $hostProcess.Id -Force
      $hostProcess.WaitForExit()
      $hostProcess = $null
      for ($n = 0; $n -lt 25; $n++) {
        try { Invoke-RestMethod -Uri $url -TimeoutSec 1 | Out-Null } catch { break }
        Start-Sleep -Milliseconds 200
      }
      if ($n -eq 25) { throw "Orphan service" }
    }
    Write-Host 'RESTART PASS'
  }
} finally {
  if ($hostProcess -and !$hostProcess.HasExited) { $hostProcess.Kill(); $hostProcess.WaitForExit() }
  try {
    if ($installed) {
      Invoke-Setup '--silent --remove'
      if (Test-Path "$app\Pigeon.exe") { throw 'Uninstall failed' }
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
  } finally {
    foreach ($k in [Environment]::GetEnvironmentVariables().Keys) {
      if (!$original.ContainsKey($k)) { [Environment]::SetEnvironmentVariable($k,$null) }
    }
    foreach ($k in $original.Keys) { [Environment]::SetEnvironmentVariable($k,$original[$k]) }
  }
}
