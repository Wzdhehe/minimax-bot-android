# SPDX-License-Identifier: AGPL-3.0-only
# Host-only independent Dart controller tests under flutter test.
param(
    [string]$Flutter = $(if ($env:FLUTTER_ROOT) { Join-Path $env:FLUTTER_ROOT 'bin\flutter.bat' } elseif (Test-Path 'D:\toolchains\flutter\bin\flutter.bat') { 'D:\toolchains\flutter\bin\flutter.bat' } else { 'flutter' })
)
$ErrorActionPreference = 'Stop'
$app = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\..\app')).Path
$test = Join-Path $PSScriptRoot 'v20_continuity_test.dart'
$cache = if ($env:PUB_CACHE) { $env:PUB_CACHE } else { 'D:\android-setup\pub-cache' }
$fonts = if ($env:DSH_TEST_FONT_DIR) { $env:DSH_TEST_FONT_DIR } else { 'D:\toolchains\test-fonts' }
$env:PUB_CACHE = $cache
$env:DSH_TEST_FONT_DIR = $fonts
Set-Location $app
& $Flutter test --no-pub -r expanded $test
exit $LASTEXITCODE
