#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Re-run V18 audio acceptance on the host (JVM Kotlin + Flutter test).
# No Android device/runtime, no real microphone, no network, no account.
# Usage: OUT_DIR=/path/to/out ./verify-v18-audio.sh
# Optional env overrides: JDK_BIN LIBS ANDROID_ALL ZXING FLUTTER_BIN FLUTTER_JAR PUB_CACHE
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
APP="$ROOT/dsh-go/app"
SRC="$APP/android/app/src"
PKG="io/github/ccch1mneyyy/dsh_app"
D="$SRC/main/kotlin/$PKG"
TOOL="$ROOT/dsh-go/tooling/bunny-reliability/v18-audio"
OUT_DIR="${OUT_DIR:-${1:-$(mktemp -d)}}"
mkdir -p "$OUT_DIR"

JDK_BIN="${JDK_BIN:-/workspace/review/toolchain/jdk17/bin}"
LIBS="${LIBS:-/workspace/review/toolchain/lib}"
ANDROID_ALL="${ANDROID_ALL:-/workspace/v18/toolchain/android-all-15.jar}"
ZXING="${ZXING:-/workspace/v18/toolchain/zxing-core-3.5.3.jar}"
FLUTTER_BIN="${FLUTTER_BIN:-/workspace/.tools/flutter/bin/flutter}"
FLUTTER_JAR="${FLUTTER_JAR:-/workspace/.tools/flutter/bin/cache/artifacts/engine/android-x64/flutter.jar}"
PUB_CACHE_DIR="${PUB_CACHE:-/workspace/.tools/pub-cache}"

for f in "$JDK_BIN/java" "$LIBS" "$ANDROID_ALL" "$ZXING" "$FLUTTER_BIN" "$FLUTTER_JAR"; do
  if [ ! -e "$f" ]; then
    echo "missing toolchain path: $f" >&2
    exit 2
  fi
done
if [ ! -f "$APP/.dart_tool/package_config.json" ]; then
  echo "missing $APP/.dart_tool/package_config.json; run offline pub get first" >&2
  exit 2
fi

CP="$ZXING:$FLUTTER_JAR:$ANDROID_ALL:$(echo "$LIBS"/{json,junit,hamcrest,kotlin-stdlib,okhttp,okio}*.jar | tr ' ' ':')"

echo "[1/2] compile Kotlin harness -> $OUT_DIR/compile.log"
"$JDK_BIN/java" -Xmx1400m -cp "$LIBS/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
  -no-stdlib -no-reflect -jvm-target 17 -classpath "$CP" -d "$OUT_DIR/accept.jar" \
  "$D"/accounts/{Profiles,AccountPanel,AccountBroker,DeviceSession}.kt "$D"/model/*.kt \
  "$D"/bot/{GuestProviderCatalog,BotSettingsStore,BotProviderStore,BunnyMmx,SkydiveVoice,SkydiveAsr,SkydiveMic,SkydiveMicService,SkyState,SkyWindow,SkydiveBridge,BunnyPhoneHost,BunnyPhoneService,PhoneFlow,PhoneOcrPolicy,PhoneOverlay,PhoneSafety,PhoneScreenshot}.kt \
  "$D"/phone/a11y/{ProtectedPages,ScreenMask,UiTree}.kt "$SRC"/noBunnyOcr/kotlin/$PKG/bot/PhoneOcr.kt \
  "$D"/nativemedia/{VoiceCapture,SpeechGate}.kt "$D"/voice/{VoicePolicy,WavRecorder}.kt \
  "$D"/isolation/{BunnyLocalFileClient,BunnyLocalFileBounds,BunnyLocalFileRegistry,ModelRequestClient}.kt \
  "$TOOL/V18AudioHarness.kt" > "$OUT_DIR/compile.log" 2>&1

echo "[2/2] run JVM harness + Flutter controller tests"
RCP="$(echo "$LIBS"/{json,junit,hamcrest,kotlin-stdlib,okhttp,okio}*.jar | tr ' ' ':'):$ZXING:$FLUTTER_JAR:$ANDROID_ALL"
"$JDK_BIN/java" -Xmx1024m -cp "$OUT_DIR/accept.jar:$RCP" \
  io.github.ccch1mneyyy.dsh_app.bot.V18AudioHarnessKt > "$OUT_DIR/kotlin-harness.log" 2>&1
(cd "$APP" && PUB_CACHE="$PUB_CACHE_DIR" "$FLUTTER_BIN" test --no-pub --concurrency=1 -r expanded \
  ../tooling/bunny-reliability/v18-audio/bunny_skydive_acceptance_test.dart) > "$OUT_DIR/dart-controller.log" 2>&1

echo "--- summary ---"
grep -E '^SUMMARY' "$OUT_DIR/kotlin-harness.log" || true
grep -E '^V18AUDIO[[:space:]]+(DEFECT|FAIL)' "$OUT_DIR/dart-controller.log" || true
grep -E 'All tests passed|Some tests failed' "$OUT_DIR/dart-controller.log" | tail -n 2 || true
echo "logs: $OUT_DIR"
