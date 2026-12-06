param(
    [Parameter(Mandatory=$true)][string]$EngineArchive,
    [Parameter(Mandatory=$true)][string]$ModelPath,
    [Parameter(Mandatory=$true)][string]$MakeNsis
)
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$identifier = & node (Join-Path $PSScriptRoot "product.mjs") identifier
if ($LASTEXITCODE -ne 0 -or $identifier -notmatch "^[a-zA-Z0-9.-]+$") { throw "Invalid product identifier" }
foreach ($asset in @(
    @{Path=$EngineArchive; Hash="D6EB194AD9E009D962AC0274825BB042E12D9DB82976CA992D6C27CBC6BD078F"},
    @{Path=$ModelPath; Hash="C146C09427F88202DB37A71869CDD498E6C0E92FA2CD08065BD5C2F735EB82FD"}
)) {
    if ((Get-FileHash -LiteralPath $asset.Path -Algorithm SHA256).Hash -ne $asset.Hash) { throw "Unexpected asset checksum: $($asset.Path)" }
}
$release = Join-Path $root ".build/releases/$identifier"
$stage = Join-Path $root (".build/voice-kit/" + [Guid]::NewGuid())
New-Item -Type Directory -Force -Path $stage,$release | Out-Null
Expand-Archive -LiteralPath $EngineArchive -DestinationPath (Join-Path $stage "runtime")
$script = @'
Unicode true
Name "Momo Music - Offline Singer"
OutFile "__OUTPUT__"
InstallDir "$LOCALAPPDATA\__IDENTIFIER__\singing"
RequestExecutionLevel user
SetCompress off
Page instfiles
Section
  SetOutPath "$INSTDIR"
  File /r "__RUNTIME__\*"
  File /oname=soulx-singer-q8_0.gguf "__MODEL__"
  SetOutPath "$INSTDIR\licenses"
  File /oname=SoulX-Singer.txt "__LICENSE__"
SectionEnd
'@
$script = $script.Replace("__OUTPUT__", (Join-Path $release "Momo-Singer-Q8-x64.exe")).Replace("__IDENTIFIER__", $identifier).Replace("__RUNTIME__", (Join-Path $stage "runtime")).Replace("__MODEL__", (Resolve-Path $ModelPath).Path).Replace("__LICENSE__", (Join-Path $root "apps\desktop\src-tauri\assets\singing\LICENSE.txt"))
$config = Join-Path $stage "offline.nsi"
Set-Content -LiteralPath $config -Value ($script) -Encoding UTF8
& $MakeNsis /V2 $config
if ($LASTEXITCODE -ne 0) { throw "NSIS failed" }
Get-Item -LiteralPath (Join-Path $release "Momo-Singer-Q8-x64.exe")
