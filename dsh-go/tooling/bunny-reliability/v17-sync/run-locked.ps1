# SPDX-License-Identifier: AGPL-3.0-only
# Runs the V17 replay tool while holding Local\BunnyV17Bench. Non-blocking by
# default: exits 2 when another group owns the lock, so callers can retry later.
param(
  [string]$Root = "D:\Bunny-V17\MCode01\dsh-go",
  [string]$Out = "",
  [string]$Phase = "all",
  [int]$Repeats = 5,
  [int]$Warmup = 1,
  [int]$Seed = 1717,
  [string]$Variant = "both",
  [string]$Flutter = "D:\toolchains\flutter\bin\flutter.bat",
  [string]$Node = "node"
)
$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $Out) { $Out = Join-Path ([System.IO.Path]::GetTempPath()) "v17-replay-out" }
$mutex = [Threading.Mutex]::new($false, "Local\BunnyV17Bench")
$held = $false
try {
  try { $held = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $held = $true }
  if (-not $held) { Write-Output "LOCK_BUSY"; exit 2 }
  & $Node (Join-Path $scriptDir "run.mjs") --root $Root --out $Out --phase $Phase --repeats $Repeats --warmup $Warmup --seed $Seed --variant $Variant --flutter $Flutter --node $Node
  exit $LASTEXITCODE
} finally {
  if ($held) { $mutex.ReleaseMutex() }
  $mutex.Dispose()
}
