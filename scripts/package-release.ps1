# Run with PowerShell 7 from a checkout after installing dependencies.
# The ZIPs include only committed sources or the explicitly selected build outputs.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Set-Location (Join-Path $PSScriptRoot '..')
$root = (Get-Location).Path
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a numeric major.minor.patch version.' }
if ($env:GITHUB_REF_TYPE -eq 'tag' -and $env:GITHUB_REF_NAME -ne "v$version") {
    throw "The tag must match package.json (v$version)."
}
if ((Get-Content desktop/package.json -Raw | ConvertFrom-Json).version -ne $version) {
    throw 'Match the version in desktop/package.json to the root package.json.'
}
$prefix = "BotSailer-$version"
$out = Join-Path $root "release/$prefix"
New-Item -ItemType Directory -Path $out -Force | Out-Null

function Invoke-BotSailerBuild([string] $task) {
    & pnpm run $task
    if ($LASTEXITCODE -ne 0) { throw "pnpm run $task failed." }
}

function Write-BotSailerZip([string] $name, [string[]] $files, [string] $base) {
    $target = Join-Path $out $name
    $temp = "$target.$([guid]::NewGuid()).tmp"
    $archive = [IO.Compression.ZipFile]::Open($temp, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($file in $files) {
            $entry = [IO.Path]::GetRelativePath($base, $file).Replace('\','/')
            if ($entry -match '(^|/)(\.\.|\.git|\.env|node_modules)(/|$)') { throw "Unexpected file $entry" }
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file, $entry)
        }
    } finally {
        $archive.Dispose()
    }
    [IO.File]::Move($temp, $target, $true)
}

# Both targets write dist. Package each immediately. Chromium comes last, because the EXE includes it and the tests use it.
foreach ($browser in 'firefox', 'chrome') {
    $task = if ($browser -eq 'firefox') { 'build:firefox' } else { 'build' }
    Invoke-BotSailerBuild $task
    $manifest = Get-Content 'dist/manifest.json' -Raw | ConvertFrom-Json
    if ($manifest.version -ne $version -or $manifest.name -ne 'BotSailer') { throw 'Unexpected browser manifest.' }
    $isChrome = $manifest.background.PSObject.Properties.Name -contains 'service_worker'
    if ($isChrome -ne ($browser -eq 'chrome')) { throw "Incorrect browser build for $browser." }
    $extension = @(Get-ChildItem -LiteralPath dist -File -Recurse -Force | Select-Object -ExpandProperty FullName)
    Write-BotSailerZip "$prefix-$browser.zip" $extension (Join-Path $root 'dist')
}
Invoke-BotSailerBuild 'build:local'
Copy-Item -LiteralPath 'build/BotSailer.exe' -Destination (Join-Path $out 'BotSailer.exe') -Force
$windows = $extension + @(Get-Item 'README.md','LICENSE','build/BotSailer.exe' | Select-Object -ExpandProperty FullName)
Write-BotSailerZip "$prefix-Windows.zip" $windows $root
& git archive --format=zip "--output=$out/$prefix-source.zip" HEAD
if ($LASTEXITCODE -ne 0) { throw 'Source archive failed.' }
$assets = @('BotSailer.exe', "$prefix-Windows.zip", "$prefix-chrome.zip", "$prefix-firefox.zip", "$prefix-source.zip")
$assets | ForEach-Object {
    $file = Join-Path $out $_
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
    "$hash  $_"
} | Set-Content -LiteralPath (Join-Path $out 'SHA256SUMS.txt') -Encoding ascii
if ($env:GITHUB_OUTPUT) {
    Add-Content -LiteralPath $env:GITHUB_OUTPUT -Value "tag=v$version"
    Add-Content -LiteralPath $env:GITHUB_OUTPUT -Value "folder=release/$prefix"
}
Write-Host "Release assets ready in $out"
