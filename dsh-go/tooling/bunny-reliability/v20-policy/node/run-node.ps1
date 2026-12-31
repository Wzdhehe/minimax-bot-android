# SPDX-License-Identifier: AGPL-3.0-only
$ErrorActionPreference = 'Stop'
$node = Get-Command node -ErrorAction Stop
$targets = if ($args.Count -gt 0) { $args | ForEach-Object { Join-Path $PSScriptRoot $_ } } else {
  @((Join-Path $PSScriptRoot 'test-v20-contracts.mjs'), (Join-Path $PSScriptRoot 'test-v20-behavior.mjs'))
}
& $node.Source --test @targets
exit $LASTEXITCODE
