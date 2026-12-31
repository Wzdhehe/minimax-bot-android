# SPDX-License-Identifier: AGPL-3.0-only
# Host-only independent Node continuity tests. No device, account or network.
$ErrorActionPreference = 'Stop'
$probe = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\android-node-probe')).Path
Set-Location $probe
node --test --test-force-exit --test-timeout=15000 `
  '..\bunny-reliability\v20-continuity\node\t01-skydive-continuity.test.mjs' `
  '..\bunny-reliability\v20-continuity\node\t02-duplex-continuity.test.mjs'
exit $LASTEXITCODE
