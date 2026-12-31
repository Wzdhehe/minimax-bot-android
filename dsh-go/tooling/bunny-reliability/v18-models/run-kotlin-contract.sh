#!/usr/bin/env bash
# V18 models JVM contract test: compiles real product modules against minimal host stubs.
# No network access, no Android SDK/APK, no real accounts or services.
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$DIR/../../../.." && pwd)"
K="${KOTLIN_TOOLS_DIR:-/workspace/.tmp/v18-kotlin}"
JAVA="${JAVA_BIN:-$K/jdk/bin/java}"
OUT="${V18_KOTLIN_OUT:-$K/v18.jar}"
KOTLIN_CP="${KOTLIN_COMPILER_CP:-$K/kotlin-compiler-embeddable-2.1.21.jar:$K/kotlin-stdlib-2.1.21.jar:$K/kotlin-reflect-2.1.21.jar:$K/kotlin-script-runtime-2.1.21.jar:$K/kotlin-daemon-embeddable-2.1.21.jar:$K/trove4j-1.0.20200330.jar:$K/kotlinx-coroutines-core-jvm-1.8.0.jar:$K/annotations-13.0.jar}"
STDLIB="$K/kotlin-stdlib-2.1.21.jar"
JSON="$K/json-20240303.jar"

for f in "$JAVA" "$STDLIB" "$JSON"; do
  if [ ! -e "$f" ]; then
    echo "missing toolchain file: $f" >&2
    echo "Set KOTLIN_TOOLS_DIR/JAVA_BIN; this script does not download dependencies." >&2
    exit 127
  fi
done
IFS=: read -r -a CPPARTS <<< "$KOTLIN_CP"
for f in "${CPPARTS[@]}"; do
  if [ ! -e "$f" ]; then
    echo "missing Kotlin compiler jar: $f" >&2
    exit 127
  fi
done

STUBS=(
  "$DIR/kotlin/AndroidInputTypeStub.kt"
  "$DIR/kotlin/AndroidAppStub.kt"
  "$DIR/kotlin/AndroidContentStub.kt"
  "$DIR/kotlin/AndroidContentPmStub.kt"
  "$DIR/kotlin/AndroidManifestStub.kt"
  "$DIR/kotlin/AndroidOsStub.kt"
  "$DIR/kotlin/FlutterStubs.kt"
  "$DIR/kotlin/SkyHostStubs.kt"
)
PRODUCT=(
  "$ROOT/dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/SkyState.kt"
  "$ROOT/dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/PhoneFlow.kt"
  "$ROOT/dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/PhoneSafety.kt"
  "$ROOT/dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/SkydiveBridge.kt"
)
TEST=("$DIR/kotlin/V18ModelsJvmTest.kt")

rm -f "$OUT"
"$JAVA" -Xmx1200m -cp "$KOTLIN_CP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
  -no-stdlib -no-reflect -classpath "$STDLIB:$JSON" -d "$OUT" \
  "${STUBS[@]}" "${PRODUCT[@]}" "${TEST[@]}"
exec "$JAVA" -cp "$OUT:$STDLIB:$JSON" io.github.ccch1mneyyy.dsh_app.bot.V18ModelsJvmTestKt
