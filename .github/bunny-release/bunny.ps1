# SPDX-License-Identifier: AGPL-3.0-only
$ErrorActionPreference = 'Stop'
$script = if ($args[0] -in 'init','backup','restore','fingerprint') { 'init-key.py' } else { 'manage.py' }
$path = Join-Path $PSScriptRoot $script
if (Get-Command py -ErrorAction SilentlyContinue) {
    & py -3 -B -X utf8 $path @args
} else {
    & python3 -B -X utf8 $path @args
}
exit $LASTEXITCODE
