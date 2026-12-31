# SPDX-License-Identifier: AGPL-3.0-only
# Host-only Kotlin continuity tests: real DuplexLink/SkyFence/SkydivePolicy/
# OmniEngine/AudioUnits plus isolated Android/Flutter/engine fixtures.
param(
    [string]$Java = $(if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin\java.exe' } else { 'java' }),
    [string]$KotlinLib = 'D:\toolchains\kotlinc\lib',
    [string]$JsonJar = 'D:\android-setup\deps\json-20240303.jar',
    [string]$AndroidJar = 'D:\android-sdk\platforms\android-35\android.jar',
    [string]$OkHttpJar = 'D:\android-setup\gradle-home\caches\modules-2\files-2.1\com.squareup.okhttp3\okhttp\4.12.0\2f4525d4a200e97e1b87449c2cd9bd2e25b7e8cd\okhttp-4.12.0.jar',
    [string]$OkioJar = 'D:\android-setup\gradle-home\caches\modules-2\files-2.1\com.squareup.okio\okio-jvm\3.9.1\79696e3f4ff05d41ba2b3dc68adb5808a2e5dc53\okio-jvm-3.9.1.jar',
    [string]$OutDir = 'D:\android-setup\tmp\v20-continuity-kotlin',
    [ValidateSet('tests','red','perf','all')][string]$Mode = 'all'
)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$root = (Resolve-Path (Join-Path $here '..\..\..\..')).Path
$bot = Join-Path $root 'app\android\app\src\main\kotlin\io\github\ccch1mneyyy\dsh_app\bot'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$compiler = Join-Path $KotlinLib 'kotlin-compiler.jar'
$stdlib = Join-Path $KotlinLib 'kotlin-stdlib.jar'
$clock = Join-Path $OutDir 'clock.jar'
& $Java -cp $compiler org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -nowarn -jvm-target 17 `
  (Join-Path $here 'fixtures\AndroidOs.kt') -d $clock
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$compileCp = @($clock, $stdlib, $JsonJar, $AndroidJar, $OkHttpJar, $OkioJar) -join ';'
$sources = @(
  (Join-Path $here 'fixtures\Flutter.kt'),
  (Join-Path $here 'fixtures\Engine.kt'),
  (Join-Path $here 'fixtures\Vault.kt'),
  (Join-Path $here 'fixtures\Bot.kt'),
  (Join-Path $here 'fixtures\EngineFakes.kt'),
  (Join-Path $here 'Tests.kt'),
  (Join-Path $here 'Red.kt'),
  (Join-Path $here 'Perf.kt'),
  (Join-Path $bot 'SkyState.kt'),
  (Join-Path $bot 'SkydivePolicy.kt'),
  (Join-Path $bot 'SkyPresentation.kt'),
  (Join-Path $bot 'SkyNavigation.kt'),
  (Join-Path $bot 'DuplexLink.kt'),
  (Join-Path $bot 'DuplexRuntime.kt'),
  (Join-Path $bot 'DuplexState.kt'),
  (Join-Path $bot 'PhoneSafety.kt'),
  (Join-Path $bot 'duplex\engine\Duplex.kt'),
  (Join-Path $bot 'duplex\engine\OmniEngine.kt'),
  (Join-Path $bot 'duplex\engine\AudioUnits.kt'),
  (Join-Path $bot 'duplex\engine\NativeMedia.kt'),
  (Join-Path $bot 'duplex\engine\Playback.kt')
)
$argsFile = Join-Path $OutDir 'srcs.txt'
$sources | Set-Content -Encoding UTF8 $argsFile
$jar = Join-Path $OutDir 'continuity.jar'
& $Java -cp $compiler org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -nowarn -jvm-target 17 `
  -classpath $compileCp "@$argsFile" -d $jar
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$runCp = @($clock, $jar, $stdlib, $JsonJar, $AndroidJar, $OkHttpJar, $OkioJar) -join ';'
if ($Mode -in @('tests','all')) {
    & $Java -cp $runCp io.github.ccch1mneyyy.dsh_app.bot.TestsKt
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
if ($Mode -in @('red','all')) {
    & $Java -cp $runCp io.github.ccch1mneyyy.dsh_app.bot.RedKt
    $redCode = $LASTEXITCODE
    Write-Host ("RED_EXIT=" + $redCode + " (exit 1 is expected on fixed candidate 4b134ef)")
    if ($Mode -eq 'red') { exit $redCode }
}
if ($Mode -in @('perf','all')) {
    & $Java -cp $runCp io.github.ccch1mneyyy.dsh_app.bot.PerfKt
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
exit 0
