param([string]$Name)

$ErrorActionPreference = 'Stop'
if ($Name) {
    if ([string]::IsNullOrWhiteSpace($Name) -or
        $Name.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0 -or
        $Name -match '[. ]$|^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)') {
        throw 'Provide a valid Windows file name without a directory path.'
    }
    if ($Name -notlike '*.zip') { $Name += '.zip' }
}

$root = Split-Path -Parent $PSScriptRoot
$output = Join-Path $root 'release'
$null = New-Item -ItemType Directory -Force -Path $output
$output = (Resolve-Path -LiteralPath $output).Path
$staging = Join-Path $output ('.package-' + [guid]::NewGuid())
$build = Join-Path $staging 'extension'

try {
    node (Join-Path $PSScriptRoot 'build.mjs') $build
    if ($LASTEXITCODE -ne 0) { throw "Build failed with exit code $LASTEXITCODE" }

    if (!$Name) {
        $manifest = Get-Content -LiteralPath (Join-Path $build 'manifest.json') -Raw | ConvertFrom-Json
        $Name = "universal-translation-layer-v$($manifest.version).zip"
    }
    $files = @(Get-ChildItem -LiteralPath $build -File | Select-Object -ExpandProperty FullName)
    $files += Join-Path $root 'docs/user-guide.md'
    $files += Join-Path $root 'docs/user-guide.ko.md'
    $files += Join-Path $root 'docs/package-creation.md'
    $files += Join-Path $root 'docs/package-creation.ko.md'
    $archive = Join-Path $staging $name
    Compress-Archive -LiteralPath $files -DestinationPath $archive
    $destination = Join-Path $output $name
    Move-Item -LiteralPath $archive -Destination $destination -Force
    Write-Output "Created $destination"
} finally {
    if (Test-Path -LiteralPath $staging) {
        $resolvedStaging = (Resolve-Path -LiteralPath $staging).Path
        if ((Split-Path -Parent $resolvedStaging) -eq $output) {
            Remove-Item -LiteralPath $resolvedStaging -Recurse -Force
        }
    }
}
