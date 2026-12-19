#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Run from the module directory. Use disposable scratch.
set -euo pipefail
work=$(realpath "$1")
qemu=$(realpath -s "$2")
export HOST_SENTINEL=fixture
mkdir -p "$work/classes"
python3 -B fetch_inputs.py "$work" --offline
python3 -B build_image.py --ubuntu "$work/arm.tar.gz" --python "$work/arm-py.tar.gz" \
  --kernel "$work/arm-kernel" --out "$work/boot"
python3 test/fixtures.py "$work"
node --test test/tools.test.mjs
if [[ -n "${ECJ:-}" ]]; then
  java -jar "$ECJ" -17 -proc:none -d "$work/classes" java/bunny/ubuntu/*.java test/*.java
else
  javac --release 17 -d "$work/classes" java/bunny/ubuntu/*.java test/*.java
fi
java -cp "$work/classes" bunny.ubuntu.CacheTest
node test/live.mjs "$work" "$qemu"
java -cp "$work/classes" bunny.ubuntu.Smoke "$work" "$qemu"
python3 test/check_outputs.py "$work"
