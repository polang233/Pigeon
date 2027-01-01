param([string]$SdkPackage)
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot
$build = Join-Path $root (".local\windows\" + [guid]::NewGuid().ToString('N').Substring(0,8))
$app = Join-Path $build "app"
$sdk = Join-Path $build "sdk"
$csc = "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$version = "1.0.3537.50"
$hash = "5ea526bbd728adda0da4d31219267e96460494a427e4894c4e09d9f320f4b9aa"
New-Item -ItemType Directory -Path $app,"$app\windows","$app\plugin" | Out-Null
if (!$SdkPackage) {
  $SdkPackage = "$build\webview2.nupkg"
  Invoke-WebRequest -UseBasicParsing "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile $SdkPackage
}
if ((Get-FileHash -LiteralPath $SdkPackage -Algorithm SHA256).Hash -ne $hash) { throw "WebView2 SDK SHA256" }
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.Drawing
[IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path $SdkPackage).Path, $sdk)
$core = "Microsoft.Web.WebView2.Core.dll"
$forms = "Microsoft.Web.WebView2.WinForms.dll"
Copy-Item "$sdk\lib\net462\$core","$sdk\lib\net462\$forms","$sdk\runtimes\win-x64\native\WebView2Loader.dll" $app
Copy-Item "$root\LICENSE","$PSScriptRoot\Pigeon.exe.config" $app
Copy-Item "$sdk\NOTICE.txt" "$app\WebView2-NOTICE.txt"
Get-ChildItem $sdk -File -Filter "*LICENSE*" | ForEach-Object { Copy-Item $_.FullName "$app\WebView2-LICENSE.txt" }
Copy-Item "$root\plugin\scripts","$root\plugin\i18n" "$app\plugin" -Recurse
New-Item -ItemType Directory -Path "$app\plugin\.claude-plugin" | Out-Null
Copy-Item "$root\plugin\.claude-plugin\plugin.json" "$app\plugin\.claude-plugin"
# Claude Code 从安装目录添加插件。hooks 用 Windows 专用的一份，不依赖 .sh
Copy-Item "$root\plugin\skills" "$app\plugin" -Recurse
New-Item -ItemType Directory -Path "$app\plugin\hooks","$app\.claude-plugin" | Out-Null
Copy-Item "$PSScriptRoot\hooks.json" "$app\plugin\hooks\hooks.json"
Copy-Item "$root\.claude-plugin\marketplace.json" "$app\.claude-plugin"
Copy-Item "$PSScriptRoot\advice.mjs","$PSScriptRoot\agy.mjs","$PSScriptRoot\release.mjs","$PSScriptRoot\server.mjs","$PSScriptRoot\magpie.mjs","$PSScriptRoot\maintenance.mjs" "$app\windows"
foreach ($item in (Get-ChildItem "$root\web" -Recurse -File)) {
  $relative = $item.FullName.Substring($root.Length + 1)
  if ($relative -match '^web\\(test\\|art\\local\\|README\.md$)' -or $item.Name.StartsWith('.')) { continue }
  $dest = Join-Path $app $relative
  [IO.Directory]::CreateDirectory((Split-Path $dest)) | Out-Null
  Copy-Item -LiteralPath $item.FullName -Destination $dest
}
$bitmap = New-Object Drawing.Bitmap("$app\web\assets\favicon.png")
$icon = [Drawing.Icon]::FromHandle($bitmap.GetHicon())
$iconFile = [IO.File]::Create("$build\pigeon.ico")
$icon.Save($iconFile)
$iconFile.Close()
$bitmap.Dispose()
# 三个程序写入同一个产品名和版本号，版本只认 plugin.json。签名机构会核对这两项是否一致。
$release = ([IO.File]::ReadAllText("$root\plugin\.claude-plugin\plugin.json") | ConvertFrom-Json).version
if ($release -notmatch '^\d{1,5}\.\d{1,5}\.\d{1,5}$') { throw "Version $release" }
function Write-Info([string]$Title) {
  $file = "$build\$($Title.Replace(' ','')).cs"
  [IO.File]::WriteAllText($file, @"
using System.Reflection;
[assembly: AssemblyTitle("$Title")]
[assembly: AssemblyProduct("Pigeon")]
[assembly: AssemblyCompany("polang233")]
[assembly: AssemblyCopyright("Copyright (c) 2026 polang233. MIT License.")]
[assembly: AssemblyVersion("$release.0")]
[assembly: AssemblyFileVersion("$release.0")]
[assembly: AssemblyInformationalVersion("$release")]
"@)
  $file
}
function Compile-Pigeon {
  & $csc /nologo /optimize+ /codepage:65001 /platform:x64 @args
  if ($LASTEXITCODE -ne 0) { throw "C# build failed" }
}
Compile-Pigeon /target:exe "/out:$app\Pigeon.Job.exe" "$PSScriptRoot\Job.cs" "$PSScriptRoot\ProcessTree.cs" (Write-Info 'Pigeon Job Host')
Compile-Pigeon /target:winexe "/win32icon:$build\pigeon.ico" "/win32manifest:$PSScriptRoot\Pigeon.manifest" "/out:$app\Pigeon.exe" "/r:$app\$core" "/r:$app\$forms" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll "$PSScriptRoot\Language.cs" "$PSScriptRoot\Pigeon.cs" (Write-Info 'Pigeon')
[IO.Compression.ZipFile]::CreateFromDirectory($app, "$build\app.zip")
Compile-Pigeon /target:winexe "/win32icon:$build\pigeon.ico" "/win32manifest:$PSScriptRoot\Pigeon.manifest" "/out:$build\PigeonSetup.exe" "/resource:$build\app.zip,app.zip" /r:System.IO.Compression.dll /r:System.Windows.Forms.dll /r:Microsoft.CSharp.dll "$PSScriptRoot\Language.cs" "$PSScriptRoot\Setup.cs" "$PSScriptRoot\ProcessTree.cs" (Write-Info 'Pigeon Setup')
Write-Output "$build\PigeonSetup.exe"
