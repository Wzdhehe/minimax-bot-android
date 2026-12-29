#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Run or resume the three bounded soak arms (bounded, no-cleanup, empty).
# Usage: ROOT=/path/to/product OUT=/path/to/out TOTAL=5520 SEGMENT=900 bash run-arms.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${ROOT:-$(cd "$HERE/../../../.." && pwd)}"
OUT="${OUT:-$HERE/../out}"
TOTAL="${TOTAL:-5520}"
SEGMENT="${SEGMENT:-900}"
INTERVAL="${INTERVAL:-15}"
MAX_RATE="${MAX_RATE:-9}"
mkdir -p "$OUT"
for mode in bounded no-cleanup empty; do
  setsid nohup node "$HERE/launcher.mjs" \
    --root="$ROOT" --out="$OUT" --tag="$mode" --mode="$mode" \
    --total="$TOTAL" --segment="$SEGMENT" --interval="$INTERVAL" --max-rate="$MAX_RATE" \
    >>"$OUT/$mode-launcher.stdout.log" 2>&1 &
  echo "$!" > "$OUT/$mode-launcher.pid"
done
echo "started three arms in $OUT (total ${TOTAL}s, segment ${SEGMENT}s)"
