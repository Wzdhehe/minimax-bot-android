# SPDX-License-Identifier: AGPL-3.0-only
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$Root,
  [string]$Phase = 'all',
  [string]$Out = '',
  [string]$Tmp = '',
  [int]$Seed = 20261107,
  [int]$Repeats = 5,
  [int]$Warmup = 1,
  [long]$SoakMs = 1800000,
  [long]$IdleMs = 300000
)
$ErrorActionPreference = 'Stop'
$mutex = [Threading.Mutex]::new($false, 'Local\BunnyV17Bench')
$held = $false
$code = 1
try {
  try { $held = $mutex.WaitOne() } catch [Threading.AbandonedMutexException] { $held = $true }
  $nodeArgs = @(
    (Join-Path $PSScriptRoot 'run.mjs'),
    '--root', $Root, '--phase', $Phase,
    '--seed', $Seed, '--repeats', $Repeats, '--warmup', $Warmup,
    '--soak-ms', $SoakMs, '--idle-ms', $IdleMs
  )
  if ($Out) { $nodeArgs += @('--out', $Out) }
  if ($Tmp) { $nodeArgs += @('--tmp', $Tmp) }
  & node @nodeArgs
  $code = $LASTEXITCODE
} finally {
  if ($held) { $mutex.ReleaseMutex() }
  $mutex.Dispose()
}
exit $code
