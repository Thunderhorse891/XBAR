#requires -Version 7.4
# Build a disposable QA identity. No Partner Center account, signing or publication.
[CmdletBinding()]
param([string] $OutputDir = 'test-results/windows-pwa')
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Use Windows with the Microsoft Windows 10/11 SDK installed.' }

$origin = 'https://xbar-horse-management-app.vercel.app'
$start = "$origin/app"
$manifestUrl = "$origin/site.webmanifest"
$service = 'https://pwabuilder-windows-docker.azurewebsites.net/msix/generatezip'
$packageId = 'XBAR.WindowsPackagingTest'
$publisher = 'CN=' + [guid]::NewGuid().ToString()
$version = '1.0.1'

# Only run the locally installed Microsoft SDK. Never execute anything in the downloaded ZIP.
$tool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.*\x64\makeappx.exe" -File |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
if (-not $tool) { throw 'Windows SDK MakeAppx.exe is required.' }
$signature = Get-AuthenticodeSignature -LiteralPath $tool.FullName
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation(,|$)') {
    throw 'Cannot verify Microsoft SDK signature.'
}
$manifest = Invoke-RestMethod -Uri $manifestUrl -MaximumRedirection 0 -TimeoutSec 30
if ($manifest -is [string]) { $manifest = $manifest | ConvertFrom-Json }
if ($manifest.short_name -cne 'XBAR' -or $manifest.start_url -cne '/app' -or $manifest.display -cne 'standalone') {
    throw 'Unexpected public manifest. Check the live app before packaging.'
}
$icon = $manifest.icons | Where-Object { $_.sizes -eq '512x512' -and $_.purpose -eq 'any' } | Select-Object -First 1
if ($icon.src -cne '/brand/xbar-original-icon-512.png') { throw 'Expected original XBAR app icon missing.' }
$body = @{
    name = 'XBAR Windows QA'
    url = $start
    manifestUrl = $manifestUrl
    startUrl = $start
    manifest = $manifest
    packageId = $packageId
    publisher = @{ displayName = 'XBAR Windows QA'; commonName = $publisher }
    version = $version
    applicationId = 'App'
    edgeChannel = 'stable'
    resourceLanguage = 'en-US'
    generateModernPackage = $true
    classicPackage = @{ generate = $false }
    edgeHtmlPackage = @{ generate = $false }
    # PWABuilder's flag controls the package format only. No certificate is supplied or created.
    allowSigning = $true
    images = @{ baseImage = "$origin$($icon.src)"; backgroundColor = 'transparent'; padding = 0 }
} | ConvertTo-Json -Depth 20

$work = [IO.Directory]::CreateTempSubdirectory("xbar-win-")
try {
    $zip = Join-Path $work.FullName 'pwabuilder.zip'
    $bundle = Join-Path $work.FullName 'XBAR-QA-unsigned.msixbundle'
    Invoke-WebRequest -Uri $service -Method Post -ContentType 'application/json; charset=utf-8' -Body $body `
        -MaximumRedirection 0 -TimeoutSec 240 -OutFile $zip
    $archive = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
        $found = @($archive.Entries | Where-Object { $_.FullName -match '^[^/\\]+\.msixbundle$' })
        if ($found.Count -ne 1 -or $found[0].Length -gt 50MB) { throw 'Expected one modern Windows bundle.' }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($found[0], $bundle)
    } finally {
        $archive.Dispose()
    }

    $outer = [IO.Compression.ZipFile]::OpenRead($bundle)
    try {
        $unexpected = @($outer.Entries | Where-Object {
            $_.FullName -notmatch '^(AppxMetadata/AppxBundleManifest\.xml|AppxBlockMap\.xml|\[Content_Types\]\.xml|[^/\\]+\.(msix|appx))$'
        })
        if ($unexpected.Count -ne 0) { throw 'Unexpected entries in unsigned QA bundle.' }
    } finally {
        $outer.Dispose()
    }
    $packages = Join-Path $work.FullName 'packages'
    $payload = Join-Path $work.FullName 'payload'
    & $tool.FullName unbundle /p $bundle /d $packages
    if ($LASTEXITCODE -ne 0) { throw 'Windows SDK rejected the bundle.' }
    $members = @(Get-ChildItem -LiteralPath $packages -Recurse -File | Where-Object { $_.Extension -in '.msix', '.appx' })
    if ($members.Count -ne 1) { throw 'Expected one neutral hosted app.' }
    $member = $members[0].FullName
    & $tool.FullName unpack /p $member /d $payload
    if ($LASTEXITCODE -ne 0) { throw 'Windows SDK rejected the inner package.' }
    $files = Get-ChildItem -LiteralPath $payload -File -Recurse
    if ($files | Where-Object { $_.Extension -in '.exe', '.dll', '.ps1', '.bat', '.cmd', '.msi', '.pfx', '.pem', '.key', '.p7x' }) {
        throw 'Unexpected binary, signing or scripting content in hosted app.'
    }

    [xml]$xml = Get-Content -LiteralPath (Join-Path $payload 'AppxManifest.xml') -Raw
    $identity = $xml.Package.Identity
    $hosts = $xml.SelectNodes("//*[local-name()='HostRuntimeDependency']")
    $apps = $xml.SelectNodes("//*[local-name()='Applications']/*[local-name()='Application']")
    if ($identity.Name -cne $packageId -or $identity.Publisher -ine $publisher -or $identity.Version -ne "$version.0") {
        throw 'Generated Windows package identity does not match this QA run.'
    }
    if ($hosts.Count -ne 1 -or $hosts[0].GetAttribute('Name') -ine 'Microsoft.MicrosoftEdge.Stable' -or $apps.Count -ne 1) {
        throw 'Windows package does not declare one Microsoft Edge Stable host and app.'
    }
    $hostId = $apps[0].SelectSingleNode("@*[local-name()='HostId']")
    $launch = $apps[0].SelectSingleNode("@*[local-name()='Parameters']")
    $expected = [regex]::Escape($start)
    if ($hostId.Value -cne 'PWA' -or $launch.Value -cnotmatch "(^|\s)--app-fallback-url=$expected(\s|$)") {
        throw 'Package does not launch the expected XBAR app URL through the Edge PWA host.'
    }

    # Preserve just the inspected, unsigned QA bundle, never sideload helpers from the ZIP.
    $out = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutputDir, $PWD.Path))
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $bundle).Hash
    $name = Split-Path $bundle -Leaf
    Copy-Item -LiteralPath $bundle -Destination (Join-Path $out.FullName $name)
    "$hash  $name" | Set-Content -LiteralPath (Join-Path $out.FullName 'SHA256SUMS.txt') -Encoding ascii
    Write-Host "PASS - Microsoft SDK unpacked the unsigned QA bundle. $packageId $version.0 -> $start"
    Write-Host "SHA256 $hash. No package was installed, signed or submitted."
} finally {
    Remove-Item -LiteralPath $work.FullName -Recurse -Force
}
