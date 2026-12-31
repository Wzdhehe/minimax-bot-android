#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Single-command B-team CI entry: verifies a real Release APK and audits the
# checkout for Release-only dev services, ports, logging, perf sampling and
# test timers. It never signs, edits or publishes an APK.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
APK=""
EXPECT=""
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
OUT=""
EXPECTED_SHA=""

usage() {
  cat <<'EOF'
Usage:
  verify-release-ci.sh --apk <release.apk> --expect <expectations.json> [options]

Options:
  --sdk <android-sdk-root>    Android SDK (default: ANDROID_HOME/ANDROID_SDK_ROOT or PATH)
  --out <directory>           Report directory (default: $RUNNER_TEMP/bunny-release-verify or a fresh temp dir)
  --expected-sha256 <64hex>   Pin the APK SHA-256 (also accepted in expectations.json as sha256)
  --help                      Show this help

Exit codes: 0 pass, 1 verification/audit failure, 2 missing expectation/tool/usage error.
Outputs: <out>/verification.json and <out>/release-surfaces.json.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --apk) APK="${2:-}"; shift 2 ;;
    --expect) EXPECT="${2:-}"; shift 2 ;;
    --sdk) SDK="${2:-}"; shift 2 ;;
    --out) OUT="${2:-}"; shift 2 ;;
    --expected-sha256) EXPECTED_SHA="${2:-}"; shift 2 ;;
    --help|-h) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [ -z "$APK" ] || [ -z "$EXPECT" ]; then
  echo "--apk and --expect are required" >&2
  usage >&2
  exit 2
fi
if [ ! -f "$APK" ]; then
  echo "APK not found: $APK" >&2
  exit 2
fi
if [ ! -f "$EXPECT" ]; then
  echo "Expectations file not found: $EXPECT" >&2
  exit 2
fi
if [ -z "$OUT" ]; then
  BASE="${RUNNER_TEMP:-$(mktemp -d)}"
  OUT="$BASE/bunny-release-verify"
fi
mkdir -p "$OUT"
APK="$(cd "$(dirname "$APK")" && pwd)/$(basename "$APK")"
EXPECT="$(cd "$(dirname "$EXPECT")" && pwd)/$(basename "$EXPECT")"

VERIFY_ARGS=(--apk "$APK" --expect "$EXPECT" --out "$OUT/verification.json")
if [ -n "$SDK" ]; then VERIFY_ARGS+=(--sdk "$SDK"); fi
if [ -n "$EXPECTED_SHA" ]; then VERIFY_ARGS+=(--expected-sha256 "$EXPECTED_SHA"); fi

set +e
python3 -B "$HERE/verify_release.py" "${VERIFY_ARGS[@]}"
verify_status=$?
set -e
if [ "$verify_status" -eq 2 ]; then
  exit 2
fi

set +e
python3 -B "$HERE/audit_release_surfaces.py" --repo "$ROOT" --out "$OUT/release-surfaces.json"
audit_status=$?
set -e

echo "Reports: $OUT/verification.json $OUT/release-surfaces.json"
if [ "$verify_status" -ne 0 ] || [ "$audit_status" -ne 0 ]; then
  exit 1
fi
