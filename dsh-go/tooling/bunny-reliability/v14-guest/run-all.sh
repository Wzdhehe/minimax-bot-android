#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Test-only runner for V13 baseline / V14 guest independent acceptance.
# Never modifies product sources. Builds into a temporary directory.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PRODUCT_ROOT="${PRODUCT_ROOT:-$(cd "$SCRIPT_DIR/../../../.." && pwd)}"
JSON_JAR="${JSON_JAR:-/usr/share/java/json-android.jar}"
NFS_SHIM="${NFS_SHIM:-1}"
SCENARIOS="${SCENARIOS:-all}"
SCENARIOS="${SCENARIOS//,/ }"
KEEP_BUILD="${KEEP_BUILD:-0}"
TS="$(date +%Y%m%d-%H%M%S)"
OUT="${OUT:-$PWD/v14-guest-results-$TS}"
WORK="${WORK:-$(mktemp -d "${TMPDIR:-/tmp}/v14-guest-$TS.XXXXXX")}"

fail(){ echo "ERROR: $*" >&2; exit 2; }
cleanup(){
  if [ "$KEEP_BUILD" = "1" ]; then echo "kept build dir: $WORK"; else rm -rf "$WORK"; fi
}
trap cleanup EXIT

for c in java javac node python3; do command -v "$c" >/dev/null 2>&1 || fail "missing $c"; done
[ -f "$JSON_JAR" ] || fail "missing JSON_JAR $JSON_JAR (Debian package libandroid-json-org-java)"
UB="$PRODUCT_ROOT/dsh-go/runtime/bunny-ubuntu"
[ -d "$UB" ] || fail "not a product root (missing dsh-go/runtime/bunny-ubuntu): $PRODUCT_ROOT"
mkdir -p "$OUT" "$WORK"

STUBS="$SCRIPT_DIR/java/stubs"
JAVA_DIR="$SCRIPT_DIR/java/bunny/ubuntu"
STUB_SRC=(
  "$STUBS/android/content/pm/ApplicationInfo.java"
  "$STUBS/android/content/Context.java"
  "$STUBS/android/content/Intent.java"
  "$STUBS/android/content/ComponentName.java"
  "$STUBS/android/content/ServiceConnection.java"
  "$STUBS/android/content/res/AssetManager.java"
  "$STUBS/android/app/ActivityManager.java"
  "$STUBS/android/app/Service.java"
  "$STUBS/android/os/Build.java"
  "$STUBS/android/os/Process.java"
  "$STUBS/android/os/Looper.java"
  "$STUBS/android/os/RemoteException.java"
  "$STUBS/android/os/IBinder.java"
  "$STUBS/android/os/Binder.java"
  "$STUBS/android/os/Parcel.java"
  "$STUBS/android/os/ParcelFileDescriptor.java"
)

echo "PRODUCT_ROOT=$PRODUCT_ROOT"
echo "OUT=$OUT"
echo "WORK=$WORK (NFS_SHIM=$NFS_SHIM)"
echo "java: $(javac -version 2>&1) | node: $(node --version) | python: $(python3 --version 2>&1)"
echo "git HEAD: $(cd "$PRODUCT_ROOT" && git rev-parse HEAD 2>/dev/null || echo unknown)"

if [ "$SCENARIOS" = "all" ]; then WANT_ALL=1; else WANT_ALL=0; fi
want(){ [ "$WANT_ALL" = "1" ] || [[ " $SCENARIOS " == *" $1 "* ]]; }

compile_broker(){
  local out="$1"
  mkdir -p "$out"
  ( cd "$UB" && javac --release 17 -cp "$JSON_JAR" -d "$out" "${STUB_SRC[@]}" \
      java/bunny/ubuntu/Guest.java java/bunny/ubuntu/Cache.java java/bunny/ubuntu/JobDirectory.java java/bunny/ubuntu/Boot.java \
      client/bunny/ubuntu/TaskBroker.java "$JAVA_DIR/TestSupport.java" "$JAVA_DIR/BrokerHarness.java" )
}
compile_host(){
  local out="$1"
  mkdir -p "$out"
  ( cd "$UB" && javac --release 17 -cp "$JSON_JAR" -d "$out" "${STUB_SRC[@]}" \
      java/bunny/ubuntu/*.java client/bunny/ubuntu/*.java android/bunny/ubuntu/*.java \
      "$JAVA_DIR/TestSupport.java" "$JAVA_DIR/HostHarness.java" )
}
NEED_BROKER=0; NEED_HOST=0; NEED_NFS=0
if [ "$WANT_ALL" = "1" ]; then
  NEED_BROKER=1; NEED_HOST=1
  [ "$NFS_SHIM" = "1" ] && NEED_NFS=1
fi
for s in $SCENARIOS; do
  case "$s" in
    approval-boundary|idle-boundary|pressure-boundary|transfer-boundary|stale-and-late|concurrency|perf) NEED_BROKER=1 ;;
    smoke|extend) if [ "$NFS_SHIM" = "1" ]; then NEED_NFS=1; else NEED_BROKER=1; fi ;;
    zero-boot|worker-client|isolated-engine) NEED_HOST=1 ;;
  esac
done
CP_BROKER="$WORK/classes-broker"
CP_HOST="$WORK/classes-host"
CP_NFS="$WORK/classes-nfs"
echo "compiling harness (unmodified sources)…"
compile_broker "$CP_BROKER" || fail "broker harness compile failed"
compile_host "$CP_HOST" || fail "host harness compile failed"
if [ "$NEED_NFS" = "1" ]; then
  echo "compiling NFS-shim temporary copy (only JobDirectory.close order differs)…"
  SRC="$WORK/nfs-src"
  mkdir -p "$SRC/java/bunny/ubuntu" "$SRC/client/bunny/ubuntu"
  cp "$UB/java/bunny/ubuntu/Guest.java" "$UB/java/bunny/ubuntu/Cache.java" "$UB/java/bunny/ubuntu/JobDirectory.java" "$UB/java/bunny/ubuntu/Boot.java" "$SRC/java/bunny/ubuntu/"
  cp "$UB/client/bunny/ubuntu/TaskBroker.java" "$SRC/client/bunny/ubuntu/"
  python3 - "$SRC/java/bunny/ubuntu/JobDirectory.java" <<'PY'
import sys
p=sys.argv[1]
s=open(p,encoding='utf-8').read()
old="""                Files.deleteIfExists(initrd());
                Files.deleteIfExists(dir.resolve(".lease"));
                Files.deleteIfExists(dir);
            } finally {
                try { lock.release(); } finally { channel.close(); }
            }"""
new="""                Files.deleteIfExists(initrd());
            } finally {
                try { lock.release(); } finally { channel.close(); }
            }
            Files.deleteIfExists(dir.resolve(".lease"));
            Files.deleteIfExists(dir);"""
if s.count(old)!=1:
    sys.stderr.write("NFS_SHIM pattern not found exactly once in JobDirectory.java\n")
    sys.exit(3)
open(p,'w',encoding='utf-8').write(s.replace(old,new))
PY
  [ $? -eq 0 ] || fail "NFS shim patch failed (product JobDirectory.java changed?)"
  diff -u "$UB/java/bunny/ubuntu/JobDirectory.java" "$SRC/java/bunny/ubuntu/JobDirectory.java" > "$OUT/nfs-shim-JobDirectory.diff" || true
  ( cd "$SRC" && javac --release 17 -cp "$JSON_JAR" -d "$CP_NFS" "${STUB_SRC[@]}" \
      java/bunny/ubuntu/Guest.java java/bunny/ubuntu/Cache.java java/bunny/ubuntu/JobDirectory.java java/bunny/ubuntu/Boot.java \
      client/bunny/ubuntu/TaskBroker.java "$JAVA_DIR/TestSupport.java" "$JAVA_DIR/BrokerHarness.java" ) || fail "NFS-shim compile failed"
fi

PASS=0; FAILED=0
run_json(){
  local name="$1"; shift
  local base="$OUT/$name"
  local t0=$SECONDS
  echo "=== RUN $name"
  if "$@" > "$base.out" 2> "$base.err"; then
    PASS=$((PASS+1)); echo "[PASS] $name ($((SECONDS-t0))s) $(cat "$base.out")"
  else
    local rc=$?
    FAILED=$((FAILED+1)); echo "[FAIL] $name rc=$rc"; head -20 "$base.out" "$base.err"
  fi
}
run_log(){
  local name="$1"; local pattern="$2"; shift 2
  local base="$OUT/$name"
  local t0=$SECONDS
  echo "=== RUN $name"
  if "$@" > "$base.out" 2>&1; then
    PASS=$((PASS+1)); echo "[PASS] $name ($((SECONDS-t0))s) $(grep -E "$pattern" "$base.out" | tr '\n' ' ')"
  else
    local rc=$?
    FAILED=$((FAILED+1)); echo "[FAIL] $name rc=$rc"; tail -20 "$base.out"
  fi
}
run_broker(){
  local s="$1" cp="$CP_BROKER"
  if [ "$s" = "smoke" ] || [ "$s" = "extend" ]; then
    if [ "$NFS_SHIM" = "1" ]; then cp="$CP_NFS"; echo "(note: $s uses NFS-shim temporary copy)"; fi
  fi
  run_json "$s" java -cp "$cp:$JSON_JAR" bunny.ubuntu.BrokerHarness "$s" "$WORK/run-$s"
}
run_python_baseline(){
  ( cd "$PRODUCT_ROOT" && python3 -B -m unittest discover -s dsh-go/runtime/bunny-ubuntu/test )
}

if [ "$WANT_ALL" = "1" ]; then
  LIST="approval-boundary idle-boundary pressure-boundary transfer-boundary stale-and-late concurrency perf smoke extend zero-boot worker-client isolated-engine node baseline"
else
  LIST="$SCENARIOS"
fi
for s in $LIST; do
  case "$s" in
    approval-boundary|idle-boundary|pressure-boundary|transfer-boundary|stale-and-late|concurrency|perf|smoke|extend)
      run_broker "$s" ;;
    zero-boot|worker-client|isolated-engine)
      run_json "host-$s" java -cp "$CP_HOST:$JSON_JAR" bunny.ubuntu.HostHarness "$s" "$WORK/host-$s" ;;
    node)
      run_log node-ubuntu-synthetic "^# (tests|pass|fail|skipped)" node --test --test-concurrency=1 "$SCRIPT_DIR/node/ubuntu-synthetic.test.mjs"
      run_log node-plugin-projection "^# (tests|pass|fail|skipped)" node --test --test-concurrency=1 "$SCRIPT_DIR/node/plugin-projection.test.mjs"
      run_log node-static-contract "^# (tests|pass|fail|skipped)" node --test --test-concurrency=1 "$SCRIPT_DIR/node/static-contract.test.mjs" ;;
    baseline)
      run_log baseline-node "^# (tests|pass|fail|skipped)" node --test --test-concurrency=1 \
        "$UB/test/tools.test.mjs" "$UB/test/broker/session.test.mjs" "$UB/test/broker/phase2.test.mjs" "$UB/test/broker/phase3.test.mjs"
      run_log baseline-python "^Ran |^OK|^FAILED" run_python_baseline ;;
    *)
      echo "ERROR: unknown scenario '$s'"; FAILED=$((FAILED+1)) ;;
  esac
done

echo "----------------------------------------"
echo "PASS=$PASS FAILED=$FAILED"
echo "results: $OUT"
[ "$FAILED" -eq 0 ]
