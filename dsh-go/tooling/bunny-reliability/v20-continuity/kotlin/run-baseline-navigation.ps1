# SPDX-License-Identifier: AGPL-3.0-only
# Windows-safe rerun of upstream test-bunny-navigation-jvm.sh (baseline only).
# Uses the same upstream fixtures/product files; writes nothing into the repo.
param(
    [string]$Java = $(if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin\java.exe' } else { 'java' }),
    [string]$KotlinLib = 'D:\toolchains\kotlinc\lib',
    [string]$JsonJar = 'D:\android-setup\deps\json-20240303.jar',
    [string]$AndroidJar = 'D:\android-sdk\platforms\android-35\android.jar',
    [string]$OutDir = 'D:\android-setup\tmp\v20-baseline-navigation'
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\..')).Path
$probe = Join-Path $root 'tooling\android-node-probe'
$bot = Join-Path $root 'app\android\app\src\main\kotlin\io\github\ccch1mneyyy\dsh_app\bot'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$compiler = Join-Path $KotlinLib 'kotlin-compiler.jar'
$stdlib = Join-Path $KotlinLib 'kotlin-stdlib.jar'
$clock = Join-Path $OutDir 'clock.jar'
& $Java -cp $compiler org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -nowarn `
  (Join-Path $probe 'fixtures\navigation\Fake.kt') -d $clock
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$cp = @($clock, $stdlib, $JsonJar, $AndroidJar) -join ';'
$sources = @(
  'fixtures\navigation\Bot.kt','fixtures\navigation\Engine.kt','fixtures\navigation\Flutter.kt',
  'fixtures\navigation\Replay.kt','fixtures\navigation\Vault.kt'
) | ForEach-Object { Join-Path $probe $_ }
$sources += @('SkyState.kt','SkyNavigation.kt','SkydivePolicy.kt','DuplexLink.kt','DuplexRuntime.kt','DuplexState.kt','duplex\engine\Duplex.kt') | ForEach-Object { Join-Path $bot $_ }
$argsFile = Join-Path $OutDir 'srcs.txt'
$sources | Set-Content -Encoding UTF8 $argsFile
$jar = Join-Path $OutDir 'baseline.jar'
& $Java -cp $compiler org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -nowarn -jvm-target 17 `
  -classpath $cp "@$argsFile" -d $jar
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $Java -cp "$clock;$jar;$stdlib;$JsonJar;$AndroidJar" io.github.ccch1mneyyy.dsh_app.bot.ReplayKt
exit $LASTEXITCODE
