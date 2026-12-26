#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail
: "${ANDROID_HOME:?}" "${RUNNER_TEMP:?}" "${A:?}" "${U:?}"
export ORG_GRADLE_PROJECT_mbotPython="$(command -v python3)"
export ORG_GRADLE_PROJECT_bunnySingleArm64=true
python3 -B "$A/gate.py" prepare --source "$RUNNER_TEMP/runtime-source" --sdk "$ANDROID_HOME" --node "$RUNNER_TEMP/node.zip" --sqlite "$RUNNER_TEMP/sqlite.tgz"
python3 -B "$A/gate.py" verify --sdk "$ANDROID_HOME"
python3 -B "$U/assemble.py" --build-apk
apk=dsh-go/app/build/app/outputs/flutter-apk/app-arm64-debug.apk
work=dsh-go/tooling/mobile-runtime-bundle/build/bunny-ubuntu/arm64-v8a
mapfile -t bridge < <(find dsh-go/app/build/app/intermediates/cxx -type f -path '*/obj/arm64-v8a/libbunny_vm_bridge.so')
test "${#bridge[@]}" -eq 1
python3 -B "$U/verify_bundle.py" "$work/boot" "$work/engine" --apk "$apk" --bridge "${bridge[0]}"
python3 -B "$A/release.py" apk "$apk"
