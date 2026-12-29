#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Re-runnable V14-notify acceptance harness. Does not modify product sources.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${PRODUCT_ROOT:-$(cd "$HERE/../../../../.." && pwd)}"
TOOLCHAIN_DIR="${TOOLCHAIN_DIR:-/workspace/review/toolchain}"
OUT_DIR="${OUT_DIR:-$HERE/results}"
BUILD_DIR="${BUILD_DIR:-$TOOLCHAIN_DIR/out}"
JAVA_BIN="${JAVA_BIN:-$TOOLCHAIN_DIR/jdk17/bin/java}"
LIBS="${LIBS_DIR:-$TOOLCHAIN_DIR/lib}"

ANDROID=0; NODE=0; BENCH=0; EXISTING=0; ONLY=""; ALLOW_KNOWN_RED=0; EXPLICIT=0
while [ $# -gt 0 ]; do
  case "$1" in
    --product-root) ROOT="$2"; shift 2;;
    --toolchain) TOOLCHAIN_DIR="$2"; JAVA_BIN="$TOOLCHAIN_DIR/jdk17/bin/java"; LIBS="$TOOLCHAIN_DIR/lib"; BUILD_DIR="$TOOLCHAIN_DIR/out"; shift 2;;
    --android-only) ANDROID=1; EXPLICIT=1; shift;;
    --node-only) NODE=1; EXPLICIT=1; shift;;
    --only) ONLY="$2"; ANDROID=1; EXPLICIT=1; shift 2;;
    --bench) BENCH=1; shift;;
    --with-existing) EXISTING=1; shift;;
    --allow-known-red) ALLOW_KNOWN_RED=1; shift;;
    -h|--help) sed -n '1,30p' "$0"; exit 0;;
    *) echo "unknown arg: $1" >&2; exit 2;;
  esac
done
if [ $EXPLICIT -eq 0 ]; then ANDROID=1; NODE=1; fi
ROOT="$(cd "$ROOT" && pwd)"
mkdir -p "$OUT_DIR" "$BUILD_DIR"
PRODUCT_SHA="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
export PRODUCT_SHA
FAILED=0
need_android_tools() {
  local missing=0
  [ -x "$JAVA_BIN" ] || { echo "MISSING: java at $JAVA_BIN" >&2; missing=1; }
  for j in kotlin-stdlib-2.4.0.jar kotlin-reflect-2.4.0.jar annotations-13.0.jar junit-4.13.2.jar hamcrest-core-1.3.jar okhttp-4.12.0.jar okio-jvm-3.6.0.jar json-20240303.jar kotlin-compiler-embeddable-2.4.0.jar; do
    [ -f "$LIBS/$j" ] || { echo "MISSING: $LIBS/$j" >&2; missing=1; }
  done
  return $missing
}
KOTLIN_CP="$LIBS/kotlin-stdlib-2.4.0.jar:$LIBS/kotlin-reflect-2.4.0.jar:$LIBS/annotations-13.0.jar:$LIBS/junit-4.13.2.jar:$LIBS/hamcrest-core-1.3.jar:$LIBS/okhttp-4.12.0.jar:$LIBS/okio-jvm-3.6.0.jar:$LIBS/json-20240303.jar"
compile() { "$JAVA_BIN" -Xmx768m -cp "$LIBS/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 "$@"; }

if [ $ANDROID -eq 1 ] || [ $BENCH -eq 1 ] || [ $EXISTING -eq 1 ]; then
  if ! need_android_tools; then echo "Android/Kotlin toolchain incomplete; aborting (not counted as pass)." >&2; exit 2; fi
fi

if [ $EXISTING -eq 1 ]; then
  echo "== existing Node tests =="
  (cd "$ROOT" && node --test --test-concurrency=1 dsh-go/runtime/minimax-bot-host/bunny-schedules.test.mjs) > "$BUILD_DIR/v14-existing-schedules.log" 2>&1; S1=$?
  (cd "$ROOT" && node --test --test-concurrency=1 dsh-go/runtime/minimax-bot-host/schedule.test.mjs) > "$BUILD_DIR/v14-existing-schedule.log" 2>&1; S2=$?
  (cd "$ROOT" && node --test --test-concurrency=1 dsh-go/tooling/android-node-probe/test-bunny-continuity.mjs) > "$BUILD_DIR/v14-existing-continuity.log" 2>&1; S3=$?
  echo "node schedules=$S1 schedule=$S2 continuity=$S3"
  [ $S1 -eq 0 ] && [ $S2 -eq 0 ] && [ $S3 -eq 0 ] || FAILED=1
  echo "== existing Kotlin pure tests =="
  R="$ROOT/dsh-go/app/android/app/src"; pkg=kotlin/io/github/ccch1mneyyy/dsh_app/runtime
  compile -cp "$KOTLIN_CP" -d "$BUILD_DIR/v14-pure-tests.jar" \
    "$R/main/$pkg/BunnyPolling.kt" "$R/main/$pkg/BunnyWakePlan.kt" "$R/main/$pkg/BunnyNoticeLedger.kt" "$R/main/$pkg/ForegroundStartGate.kt" \
    "$R/test/$pkg/BunnyPollingTest.kt" "$R/test/$pkg/BunnyWakePlanTest.kt" "$R/test/$pkg/BunnyNoticeLedgerTest.kt" \
    "$R/test/$pkg/ForegroundStartGateTest.kt" "$R/test/$pkg/BunnyIdleSimulationTest.kt" > "$BUILD_DIR/v14-pure-compile.log" 2>&1 || { echo "Kotlin pure compile failed"; tail -20 "$BUILD_DIR/v14-pure-compile.log"; FAILED=1; }
  "$JAVA_BIN" -Xmx768m -cp "$BUILD_DIR/v14-pure-tests.jar:$KOTLIN_CP" org.junit.runner.JUnitCore \
    io.github.ccch1mneyyy.dsh_app.runtime.BunnyPollingTest \
    io.github.ccch1mneyyy.dsh_app.runtime.BunnyWakePlanTest \
    io.github.ccch1mneyyy.dsh_app.runtime.BunnyWakeDeliveryTest \
    io.github.ccch1mneyyy.dsh_app.runtime.BunnyNoticeLedgerTest \
    io.github.ccch1mneyyy.dsh_app.runtime.ForegroundStartGateTest \
    io.github.ccch1mneyyy.dsh_app.runtime.BunnyIdleSimulationTest > "$BUILD_DIR/v14-pure-tests.log" 2>&1; S4=$?
  tail -6 "$BUILD_DIR/v14-pure-tests.log"
  [ $S4 -eq 0 ] || FAILED=1
  python3 - "$OUT_DIR/unmodified-tests.json" "$PRODUCT_SHA" "$S1" "$S2" "$S3" "$S4" "$BUILD_DIR" <<'PY'
import json, re, sys
out, sha, s1, s2, s3, s4, build = sys.argv[1:]
def counts(path):
    text = open(path, encoding='utf-8', errors='replace').read()
    m = re.findall(r'# pass (\d+)', text)
    f = re.findall(r'# fail (\d+)', text)
    return {"pass": int(m[-1]) if m else None, "fail": int(f[-1]) if f else None}
def kotlin(path):
    text = open(path, encoding='utf-8', errors='replace').read()
    m = re.search(r'OK \((\d+) tests\)', text)
    return int(m.group(1)) if m else None
data = {"productSha": sha, "node": {
    "bunny-schedules.test.mjs": {"exit": int(s1), **counts(build + "/v14-existing-schedules.log")},
    "schedule.test.mjs": {"exit": int(s2), **counts(build + "/v14-existing-schedule.log")},
    "test-bunny-continuity.mjs": {"exit": int(s3), **counts(build + "/v14-existing-continuity.log")}},
    "kotlin": {"exit": int(s4), "tests": kotlin(build + "/v14-pure-tests.log")}}
json.dump(data, open(out, "w"), indent=2)
PY
fi

if [ $ANDROID -eq 1 ]; then
  echo "== android harness =="
  R="$ROOT/dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime"
  STUBS="$HERE/android/stubs"
  HARNESS="$HERE/android/harness"
  SRCS=(
    "$R/BunnyWakePlan.kt" "$R/BunnyPolling.kt" "$R/BunnyNoticeLedger.kt" "$R/BunnyNoticePreferences.kt"
    "$R/BunnyNoticeSignals.kt" "$R/BunnyBackground.kt" "$R/BunnyNotifications.kt" "$R/BunnyWakeWorker.kt"
    "$R/BotRuntimeService.kt" "$R/BotRuntimeEndpoint.kt"
    "$STUBS/fixture/FakeAndroid.kt" "$STUBS/fixture/NotifySink.kt" "$STUBS/android/content/Content.kt"
    "$STUBS/android/app/App.kt" "$STUBS/android/net/Net.kt" "$STUBS/android/os/Os.kt"
    "$STUBS/android/provider/Settings.kt" "$STUBS/android/content/res/Res.kt" "$STUBS/android/content/pm/Pm.kt"
    "$STUBS/android/util/Log.kt" "$STUBS/android/R.kt" "$STUBS/androidx/work/Work.kt"
    "$STUBS/product/MainActivity.kt" "$STUBS/product/NotifyPlugin.kt" "$STUBS/product/ChatNotifier.kt"
    "$STUBS/product/BunnyServiceFacts.kt" "$STUBS/product/BotRuntimeManagerFixture.kt"
    "$HARNESS/FakeServer.kt" "$HARNESS/Harness.kt" "$HARNESS/Bench.kt"
  )
  compile -cp "$KOTLIN_CP" -d "$BUILD_DIR/v14-harness.jar" "${SRCS[@]}" > "$BUILD_DIR/v14-harness-compile.log" 2>&1 || { echo "Harness compile failed"; tail -30 "$BUILD_DIR/v14-harness-compile.log"; exit 1; }
  RESULT_ARG="$OUT_DIR/android-results.json"
  if [ -n "$ONLY" ]; then RESULT_ARG="$OUT_DIR/android-result-$ONLY.json"; fi
  if [ -n "$ONLY" ]; then
    "$JAVA_BIN" -Xmx768m -cp "$BUILD_DIR/v14-harness.jar:$KOTLIN_CP" harness.HarnessKt "$RESULT_ARG" "$ONLY" || FAILED=1
  else
    "$JAVA_BIN" -Xmx768m -cp "$BUILD_DIR/v14-harness.jar:$KOTLIN_CP" harness.HarnessKt "$RESULT_ARG" || FAILED=1
  fi
  python3 - "$RESULT_ARG" "$ALLOW_KNOWN_RED" <<'PY' || FAILED=1
import json, sys
path, allow = sys.argv[1], sys.argv[2] == "1"
d = json.load(open(path))
print("android passed=%s failed=%s" % (d["passed"], d["failed"]))
if d["failed"]:
    failed = [c["id"] for c in d["cases"] if c["status"] != "passed"]
    if allow and set(failed) <= {"A15"}:
        print("known red accepted:", failed)
    else:
        print("FAILED cases:", failed)
        sys.exit(1)
PY
fi

if [ $NODE -eq 1 ]; then
  echo "== node harness =="
  node "$HERE/node/run-node.mjs" "$ROOT" "$OUT_DIR/node-results.json" || FAILED=1
  python3 - "$OUT_DIR/node-results.json" <<'PY' || FAILED=1
import json, sys
d = json.load(open(sys.argv[1]))
print("node passed=%s failed=%s" % (d["passed"], d["failed"]))
if d["failed"]: sys.exit(1)
PY
fi

if [ $BENCH -eq 1 ]; then
  echo "== benchmarks (host only) =="
  "$JAVA_BIN" -Xmx768m -cp "$BUILD_DIR/v14-harness.jar:$KOTLIN_CP" harness.BenchKt "$OUT_DIR/android-bench.json" || FAILED=1
  node "$HERE/node/bench-node.mjs" "$ROOT" "$OUT_DIR/node-bench.json" || FAILED=1
fi

if [ $FAILED -ne 0 ]; then echo "RESULT: FAILED/BLOCKED items present" >&2; exit 1; fi
echo "RESULT: OK"
