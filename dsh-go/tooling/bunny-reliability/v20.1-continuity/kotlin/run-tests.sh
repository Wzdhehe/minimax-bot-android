#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Host-only V20.1 Kotlin test runner. Uses real product Kotlin sources plus
# independent android.os/android.view and service/bridge fakes. No device/network.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(cd "$HERE/../../../../.." && pwd)"
PROD="$WORK/dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot"
JAVA="${JAVA:-/workspace/.v18-tools/jdk/bin/java}"
LIBS="${LIBS:-/workspace/.v18-tools/libs}"
OUT="${OUT:-/workspace/v20.1-continuity/tmp/kotlin-v201/out}"

if [ ! -x "$JAVA" ]; then
  echo "JAVA not executable: $JAVA (set JAVA to a JDK 17+ java)" >&2
  exit 2
fi
if [ ! -f "$LIBS/kotlin-compiler-embeddable-2.1.21.jar" ]; then
  echo "LIBS missing Kotlin compiler/libs: $LIBS (set LIBS)" >&2
  exit 2
fi

rm -rf "$OUT"
mkdir -p "$OUT"

COMPILER_CP="$LIBS/kotlin-compiler-embeddable-2.1.21.jar:$LIBS/kotlin-stdlib-2.1.21.jar:$LIBS/kotlin-reflect-2.1.21.jar:$LIBS/kotlin-script-runtime-2.1.21.jar:$LIBS/kotlinx-coroutines-core-jvm-1.8.0.jar:$LIBS/trove4j-1.0.20200330.jar:$LIBS/annotations-24.1.0.jar"
BASE_CP="$LIBS/kotlin-stdlib-2.1.21.jar:$LIBS/json.jar:$LIBS/android-all.jar:$LIBS/okhttp-4.12.0.jar:$LIBS/okio-jvm-3.6.0.jar"

"$JAVA" -cp "$COMPILER_CP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
  -no-stdlib -no-reflect -jvm-target 17 \
  -cp "$LIBS/kotlin-stdlib-2.1.21.jar:$LIBS/android-all.jar" \
  -d "$OUT/clock.jar" \
  "$HERE/fixtures/AndroidOs.kt" "$HERE/fixtures/AndroidView.kt" > "$OUT/clock.log" 2>&1 || {
    cat "$OUT/clock.log" >&2
    exit 1
  }

SOURCES=(
  "$HERE/fixtures/Flutter.kt"
  "$HERE/fixtures/Engine.kt"
  "$HERE/fixtures/Vault.kt"
  "$HERE/fixtures/Bot.kt"
  "$HERE/fixtures/EngineFakes.kt"
  "$HERE/V201Tests.kt"
  "$PROD/SkyState.kt"
  "$PROD/SkydivePolicy.kt"
  "$PROD/SkyPresentation.kt"
  "$PROD/SkyNavigation.kt"
  "$PROD/DuplexLink.kt"
  "$PROD/DuplexRuntime.kt"
  "$PROD/DuplexState.kt"
  "$PROD/PhoneSafety.kt"
  "$PROD/NativePhonePolicy.kt"
  "$PROD/duplex/engine/Duplex.kt"
  "$PROD/duplex/engine/OmniEngine.kt"
  "$PROD/duplex/engine/AudioUnits.kt"
  "$PROD/duplex/engine/NativeMedia.kt"
  "$PROD/duplex/engine/Playback.kt"
)

"$JAVA" -cp "$COMPILER_CP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
  -no-stdlib -no-reflect -jvm-target 17 \
  -cp "$OUT/clock.jar:$BASE_CP" \
  -d "$OUT/v201.jar" "${SOURCES[@]}" > "$OUT/compile.log" 2>&1 || {
    cat "$OUT/compile.log" >&2
    exit 1
  }

set +e
"$JAVA" -cp "$OUT/clock.jar:$OUT/v201.jar:$BASE_CP" \
  io.github.ccch1mneyyy.dsh_app.bot.V201TestsKt
status=$?
set -e
exit $status
