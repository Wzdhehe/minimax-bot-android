# SPDX-License-Identifier: AGPL-3.0-only
param(
  [ValidateSet('checks', 'red', 'baseline', 'all')]
  [string]$Suite = 'all',
  [string]$OutDir = 'D:/android-setup/tmp/v20-policy-jvm'
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../../../../..')).Path

function Resolve-Jar([string]$name, [string]$fallback) {
  $fromEnv = [Environment]::GetEnvironmentVariable($name)
  $path = if ($fromEnv) { $fromEnv } else { $fallback }
  if (-not (Test-Path -LiteralPath $path)) {
    throw "Missing dependency $name = $path. Set $name or pass the documented default."
  }
  return (Resolve-Path -LiteralPath $path).Path
}

$kotlincLib = [Environment]::GetEnvironmentVariable('V20_KOTLINC_LIB')
if (-not $kotlincLib) { $kotlincLib = 'D:/toolchains/kotlinc/lib' }
$stdlib = Join-Path $kotlincLib 'kotlin-stdlib.jar'
$compiler = Join-Path $kotlincLib 'kotlin-compiler.jar'
if (-not (Test-Path -LiteralPath $compiler)) { throw "Missing Kotlin compiler: $compiler" }

$androidJar = Resolve-Jar 'ANDROID_JAR' 'D:/android-sdk/platforms/android-35/android.jar'
$jsonJar = Resolve-Jar 'JSON_JAR' 'D:/android-setup/deps/json-20240303.jar'
$junitJar = Resolve-Jar 'JUNIT_JAR' 'D:/android-setup/gradle-home/caches/modules-2/files-2.1/junit/junit/4.13.2/8ac9e16d933b6fb43bc7f576336b8f4d7eb5ba12/junit-4.13.2.jar'
$hamcrestJar = Resolve-Jar 'HAMCREST_JAR' 'D:/android-setup/gradle-home/caches/modules-2/files-2.1/org.hamcrest/hamcrest-core/1.3/42a25dc3219429f0e5d060061f71acb49bf010a0/hamcrest-core-1.3.jar'
$flutterJar = Resolve-Jar 'FLUTTER_EMBEDDING_JAR' 'D:/android-setup/gradle-home/caches/modules-2/files-2.1/io.flutter/flutter_embedding_debug/1.0.0-89c39edfdfae2949f6806e4a315c0c08522238b7/49d0c2d1f622656645017d0eb1eb28cfd619739/flutter_embedding_debug-1.0.0-89c39edfdfae2949f6806e4a315c0c08522238b7.jar'
$zxingJar = Resolve-Jar 'ZXING_JAR' 'D:/android-setup/deps/zxing-core-3.5.3.jar'
$okhttpJar = Resolve-Jar 'OKHTTP_JAR' 'D:/android-setup/gradle-home/caches/modules-2/files-2.1/com.squareup.okhttp3/okhttp/4.12.0/2f4525d4a200e97e1b87449c2cd9bd2e25b7e8cd/okhttp-4.12.0.jar'
$okioJar = Resolve-Jar 'OKIO_JAR' 'D:/android-setup/gradle-home/caches/modules-2/files-2.1/com.squareup.okio/okio-jvm/3.6.0/5600569133b7bdefe1daf9ec7f4abeb6d13e1786/okio-jvm-3.6.0.jar'
$mockJar = Resolve-Jar 'MOCKWEBSERVER_JAR' 'D:/android-setup/gradle-home/caches/modules-2/files-2.1/com.squareup.okhttp3/mockwebserver/4.12.0/3bc54cc5c87cd632031d0881f3c313d3799a1476/mockwebserver-4.12.0.jar'

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$tmpDir = Join-Path $OutDir 'tmp'
$classesDir = Join-Path $OutDir 'classes'
New-Item -ItemType Directory -Force -Path $tmpDir, $classesDir | Out-Null
$env:TEMP = $tmpDir
$env:TMP = $tmpDir

$k = 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app'
$bot = "$k/bot"
$product = @(
  "$bot/GuestProviderCatalog.kt", "$bot/BotProviderStore.kt", "$bot/BotSettingsStore.kt",
  "$bot/BunnyMmx.kt", "$bot/BunnyPhoneHost.kt", "$bot/BunnyPhoneService.kt", "$bot/PhoneFlow.kt",
  "$bot/PhoneOcrPolicy.kt", "$bot/PhoneOverlay.kt", "$bot/PhoneSafety.kt", "$bot/PhoneScreenshot.kt",
  "$bot/SkydiveAsr.kt", "$bot/SkydiveBridge.kt", "$bot/SkydiveMic.kt", "$bot/SkydiveMicService.kt",
  "$bot/SkydivePolicy.kt", "$bot/SkydiveVoice.kt", "$bot/SkyNavigation.kt", "$bot/SkyPresentation.kt",
  "$bot/SkyState.kt", "$bot/SkyWindow.kt", "$bot/DuplexLink.kt", "$bot/DuplexPanel.kt",
  "$bot/DuplexPlugin.kt", "$bot/DuplexRuntime.kt", "$bot/DuplexState.kt",
  "$bot/duplex/engine/AudioUnits.kt", "$bot/duplex/engine/Duplex.kt", "$bot/duplex/engine/DuplexService.kt",
  "$bot/duplex/engine/NativeMedia.kt", "$bot/duplex/engine/OmniEngine.kt", "$bot/duplex/engine/Playback.kt",
  "$k/accounts/AccountBroker.kt", "$k/accounts/DeviceSession.kt", "$k/accounts/AccountPanel.kt", "$k/accounts/Profiles.kt",
  "$k/model/BunnyModelMedia.kt", "$k/model/NativeModelBroker.kt", "$k/model/NativeProvider.kt",
  "$k/model/NativeModelPayload.kt", "$k/model/NativeJsonBudget.kt", "$k/model/Mmx.kt", "$k/model/BunnyWeb.kt",
  "$k/model/ProviderStream.kt", "$k/phone/a11y/ScreenMask.kt", "$k/phone/a11y/ProtectedPages.kt",
  "$k/phone/a11y/UiTree.kt", "$k/nativemedia/SpeechGate.kt", "$k/nativemedia/MicArbiter.kt",
  "$k/voice/WavRecorder.kt",
  "dsh-go/app/android/app/src/noBunnyOcr/kotlin/io/github/ccch1mneyyy/dsh_app/bot/PhoneOcr.kt",
  "$k/isolation/BunnyLocalFileBounds.kt", "$k/isolation/BunnyLocalFileClient.kt",
  "$k/isolation/BunnyLocalFileRegistry.kt", "$k/isolation/ModelRequestClient.kt"
)
$sources = @($product | ForEach-Object { Join-Path $repo $_ })
$sources += Join-Path $PSScriptRoot 'V20PolicyChecksTest.kt'
$sources += Join-Path $PSScriptRoot 'V20PolicyRedTest.kt'
if ($Suite -eq 'baseline') {
  $t = 'dsh-go/app/android/app/src/test/kotlin/io/github/ccch1mneyyy/dsh_app'
  $baselineSources = @(
    "$t/bot/DuplexTest.kt", "$t/bot/PhoneFlowTest.kt", "$t/bot/PhoneOcrTest.kt",
    "$t/bot/PhonePointerTest.kt", "$t/bot/PhoneScreenshotTest.kt", "$t/bot/SkydivePolicyTest.kt",
    "$t/bot/SkydiveVoiceTest.kt", "$t/bot/SkyPresentationTest.kt", "$t/bot/SkyStateTest.kt",
    "$t/bot/duplex/engine/EngineTest.kt", "$t/bot/duplex/engine/Loopback.kt",
    "$t/bot/duplex/engine/MockDuplex.kt"
  )
  $sources += @($baselineSources | ForEach-Object { Join-Path $repo $_ })
}
foreach ($file in $sources) {
  if (-not (Test-Path -LiteralPath $file)) { throw "Missing source: $file" }
}

$compileCp = @($stdlib, $androidJar, $flutterJar, $jsonJar, $junitJar, $hamcrestJar, $zxingJar, $okhttpJar, $okioJar, $mockJar) -join ';'
$argLines = @('-nowarn', '-no-stdlib', '-no-reflect', '-jvm-target', '17', '-cp', $compileCp, '-d', $classesDir) + $sources
$argFile = Join-Path $OutDir 'v20-kotlinc.args'
[System.IO.File]::WriteAllLines($argFile, $argLines, [System.Text.UTF8Encoding]::new($false))
& java -Xmx2g "-Djava.io.tmpdir=$tmpDir" -cp $compiler org.jetbrains.kotlin.cli.jvm.K2JVMCompiler "@$argFile"
if ($LASTEXITCODE -ne 0) { throw "Kotlin compile failed with exit code $LASTEXITCODE" }

$runtimeCp = @($classesDir, $jsonJar, $stdlib, $androidJar, $junitJar, $hamcrestJar, $flutterJar, $zxingJar, $okhttpJar, $okioJar, $mockJar) -join ';'
$testClasses = @()
if ($Suite -eq 'checks' -or $Suite -eq 'all') { $testClasses += 'io.github.ccch1mneyyy.dsh_app.bot.V20PolicyChecksTest' }
if ($Suite -eq 'red' -or $Suite -eq 'all') { $testClasses += 'io.github.ccch1mneyyy.dsh_app.bot.V20PolicyRedTest' }
if ($Suite -eq 'baseline') {
  $testClasses = @(
    'io.github.ccch1mneyyy.dsh_app.bot.DuplexTest',
    'io.github.ccch1mneyyy.dsh_app.bot.PhoneFlowTest',
    'io.github.ccch1mneyyy.dsh_app.bot.PhoneOcrTest',
    'io.github.ccch1mneyyy.dsh_app.bot.PhonePointerTest',
    'io.github.ccch1mneyyy.dsh_app.bot.PhoneScreenshotTest',
    'io.github.ccch1mneyyy.dsh_app.bot.SkydivePolicyTest',
    'io.github.ccch1mneyyy.dsh_app.bot.SkydiveVoiceTest',
    'io.github.ccch1mneyyy.dsh_app.bot.SkyPresentationTest',
    'io.github.ccch1mneyyy.dsh_app.bot.SkyStateTest',
    'io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.EngineTest'
  )
}
Set-Location $repo
& java -Xmx2g "-Djava.io.tmpdir=$tmpDir" "-Dv20.repoRoot=$repo" -cp $runtimeCp org.junit.runner.JUnitCore @testClasses
exit $LASTEXITCODE
