param(
    [string] $ReferenceWav,
    [string] $ReferenceMetadata,
    [string] $RuntimeArchive,
    [string] $ModelPath,
    [switch] $HighPrecision
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$identifier = & node (Join-Path $PSScriptRoot 'product.mjs') identifier
if ($LASTEXITCODE -ne 0) { throw 'Unable to resolve the music product.' }
$singerFolder = Join-Path $env:LOCALAPPDATA "$identifier/singing"
New-Item -ItemType Directory -Path $singerFolder -Force | Out-Null

function Get-SingerAsset($file, $provided, $url, $sha256) {
    if ($provided) {
        $source = (Resolve-Path -LiteralPath $provided).Path
    } else {
        $source = Join-Path $singerFolder $file
        if (!(Test-Path -LiteralPath $source)) {
            $partial = "$source.partial"
            Write-Host "Downloading $file"
            $uri = [uri]$url
            $proxy = [Net.WebRequest]::DefaultWebProxy.GetProxy($uri)
            $downloadArgs = @('--fail', '--location', '--continue-at', '-', '--connect-timeout', '30', '--output', $partial)
            if ($proxy -and $proxy -ne $uri) { $downloadArgs += @('--proxy', $proxy.AbsoluteUri) }
            for ($attempt = 0; $attempt -lt 4; $attempt++) {
                & curl.exe @downloadArgs $url
                if ($LASTEXITCODE -eq 0) { break }
            }
            if ($LASTEXITCODE -ne 0) { throw "Download interrupted for $file. Run the command again to resume." }
            if ((Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash -ne $sha256) {
                Remove-Item -LiteralPath $partial
                throw "Checksum failed for $file."
            }
            Move-Item -LiteralPath $partial -Destination $source -Force
        }
    }
    if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $sha256) {
        throw "Checksum failed for $file."
    }
    return $source
}

if ([bool]$ReferenceWav -ne [bool]$ReferenceMetadata) {
    throw 'Provide reference audio and its matching SoulX-Singer metadata together.'
}

$engine = Get-SingerAsset 'audio-v0.9.7-bin-windows-x64-cpu-portable.zip' $RuntimeArchive `
    'https://github.com/0xShug0/audio.cpp/releases/download/v0.9.7/audio-v0.9.7-bin-windows-x64-cpu-portable.zip' `
    'd6eb194ad9e009d962ac0274825bb042e12d9db82976ca992d6c27cbc6bd078f'
Expand-Archive -LiteralPath $engine -DestinationPath $singerFolder -Force

$modelRepo = 'https://huggingface.co/audio-cpp/SoulX-Singer-GGUF/resolve/ded36295f789661e590e4bf6ad49a25470cf830d/SoulX-Singer-GGUF'
if ($HighPrecision) {
    $modelFile = 'soulx-singer-f16.gguf'
    $modelHash = '1b346c8b61b0bc2655dfb48ef8b52f58f4692d247c81230808f8addf057edc3b'
} else {
    $modelFile = 'soulx-singer-q8_0.gguf'
    $modelHash = 'c146c09427f88202db37a71869cdd498e6c0e92fa2cd08065bd5c2f735eb82fd'
}
$model = Get-SingerAsset $modelFile $ModelPath "$modelRepo/$modelFile" $modelHash
$modelDestination = Join-Path $singerFolder $modelFile
if ($model -ne $modelDestination) {
    Copy-Item -LiteralPath $model -Destination $modelDestination -Force
}
if ($ReferenceWav) {
    Copy-Item -LiteralPath $ReferenceWav -Destination (Join-Path $singerFolder 'reference.wav') -Force
    Copy-Item -LiteralPath $ReferenceMetadata -Destination (Join-Path $singerFolder 'reference.json') -Force
}
Write-Host "Singer files are in $singerFolder"
