#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Independent V20.1 JVM host checks. Uses only synthetic data and local loopback.
# Override tool paths with V201_JAVA, V201_LIB, V201_FLUTTER_JAR, V201_ZXING_JAR,
# V201_KOTLINC_CP, V201_CP_COMPILE if they differ from the defaults below.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../../../.." && pwd)"
out="${1:-$root/../v201-policy-jvm-out}"
java="${V201_JAVA:-/workspace/.v18-tools/jdk/bin/java}"
lib="${V201_LIB:-/workspace/.v18-tools/libs}"
flutter_jar="${V201_FLUTTER_JAR:-/workspace/.tools/flutter/bin/cache/artifacts/engine/android-arm64/flutter.jar}"
zxing_jar="${V201_ZXING_JAR:-/workspace/v18/toolchain/zxing-core-3.5.3.jar}"
compiler_cp="${V201_KOTLINC_CP:-$lib/kotlin-compiler-embeddable-2.1.21.jar:$lib/kotlin-stdlib-2.1.21.jar:$lib/kotlin-reflect-2.1.21.jar:$lib/kotlin-script-runtime-2.1.21.jar:$lib/trove4j-1.0.20200330.jar:$lib/kotlinx-coroutines-core-jvm-1.8.0.jar:$lib/kotlin-daemon-embeddable-2.1.21.jar:$lib/annotations-24.1.0.jar}"
compile_cp="${V201_CP_COMPILE:-$lib/json.jar:$lib/kotlin-stdlib-2.1.21.jar:$lib/android-all.jar:$lib/junit.jar:$lib/hamcrest.jar:$flutter_jar:$zxing_jar:$lib/okhttp-4.12.0.jar:$lib/okio-jvm-3.6.0.jar:$lib/annotations-24.1.0.jar}"
run_cp="$out:$compile_cp"
for f in "$java" "$flutter_jar" "$zxing_jar"; do
  [ -e "$f" ] || { echo "missing dependency: $f" >&2; exit 2; }
done
while IFS= read -r f; do
  [ -e "$f" ] || { echo "missing classpath entry: $f" >&2; exit 2; }
done < <(printf '%s\n' "$compiler_cp" "$compile_cp" | tr ':' '\n')
rm -rf "$out"
mkdir -p "$out"
k="$root/dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app"
bot="$k/bot"
src=(
  "$bot/GuestProviderCatalog.kt" "$bot/BotProviderStore.kt" "$bot/BotSettingsStore.kt"
  "$bot/BunnyMmx.kt" "$bot/BunnyPhoneHost.kt" "$bot/BunnyPhoneService.kt" "$bot/PhoneFlow.kt"
  "$bot/PhoneOcrPolicy.kt" "$bot/PhoneOverlay.kt" "$bot/PhoneSafety.kt" "$bot/PhoneScreenshot.kt"
  "$bot/SkydiveAsr.kt" "$bot/SkydiveBridge.kt" "$bot/SkydiveMic.kt" "$bot/SkydiveMicService.kt"
  "$bot/SkydivePolicy.kt" "$bot/SkydiveVoice.kt" "$bot/NativePhonePolicy.kt" "$bot/SkyNavigation.kt"
  "$bot/SkyPresentation.kt" "$bot/SkyState.kt" "$bot/SkyWindow.kt" "$bot/DuplexLink.kt"
  "$bot/DuplexPanel.kt" "$bot/DuplexPlugin.kt" "$bot/DuplexRuntime.kt" "$bot/DuplexState.kt"
  "$bot/duplex/engine/AudioUnits.kt" "$bot/duplex/engine/Duplex.kt" "$bot/duplex/engine/DuplexService.kt"
  "$bot/duplex/engine/NativeMedia.kt" "$bot/duplex/engine/OmniEngine.kt" "$bot/duplex/engine/Playback.kt"
  "$k/accounts/AccountBroker.kt" "$k/accounts/DeviceSession.kt" "$k/accounts/AccountPanel.kt" "$k/accounts/Profiles.kt"
  "$k/model/BunnyModelMedia.kt" "$k/model/NativeModelBroker.kt" "$k/model/NativeProvider.kt"
  "$k/model/NativeModelPayload.kt" "$k/model/NativeJsonBudget.kt" "$k/model/Mmx.kt" "$k/model/BunnyWeb.kt"
  "$k/model/ProviderStream.kt" "$k/phone/a11y/ScreenMask.kt" "$k/phone/a11y/ProtectedPages.kt"
  "$k/phone/a11y/UiTree.kt" "$k/nativemedia/SpeechGate.kt" "$k/nativemedia/MicArbiter.kt"
  "$k/voice/WavRecorder.kt"
  "$root/dsh-go/app/android/app/src/noBunnyOcr/kotlin/io/github/ccch1mneyyy/dsh_app/bot/PhoneOcr.kt"
  "$k/isolation/BunnyLocalFileBounds.kt" "$k/isolation/BunnyLocalFileClient.kt"
  "$k/isolation/BunnyLocalFileRegistry.kt" "$k/isolation/ModelRequestClient.kt"
)
tests=("$here/V201PolicyChecksTest.kt" "$here/V201FrameEngineTest.kt")
for f in "${src[@]}" "${tests[@]}"; do
  [ -f "$f" ] || { echo "missing source: $f" >&2; exit 2; }
done
"$java" -Xmx2g -cp "$compiler_cp" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
  -nowarn -no-stdlib -no-reflect -jvm-target 17 -cp "$compile_cp" -d "$out" \
  "${src[@]}" "${tests[@]}"
cd "$root"
"$java" -Xmx2g -Dv201.repoRoot="$root" -cp "$run_cp" org.junit.runner.JUnitCore \
  io.github.ccch1mneyyy.dsh_app.bot.V201PolicyChecksTest
"$java" -Xmx2g -Dv201.repoRoot="$root" -cp "$run_cp" org.junit.runner.JUnitCore \
  io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.V201FrameEngineTest
