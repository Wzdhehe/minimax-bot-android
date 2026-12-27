#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail
: "${ANDROID_HOME:?}" "${RUNNER_TEMP:?}" "${A:?}" "${U:?}"
export BUNNY_MODE="${BUNNY_MODE:-debug}"
case "$BUNNY_MODE" in debug|profile|release) ;; *) exit 2 ;; esac
export ORG_GRADLE_PROJECT_mbotPython="$(command -v python3)"
export ORG_GRADLE_PROJECT_bunnySingleArm64=true
python3 -B "$A/gate.py" prepare --source "$RUNNER_TEMP/runtime-source" --sdk "$ANDROID_HOME" --node "$RUNNER_TEMP/node.zip" --sqlite "$RUNNER_TEMP/sqlite.tgz"
python3 -B "$A/gate.py" verify --sdk "$ANDROID_HOME"
python3 -B "$U/assemble.py" --build-apk --mode "$BUNNY_MODE"
apk=dsh-go/app/build/app/outputs/flutter-apk/app-arm64-$BUNNY_MODE.apk
test -s "$apk"
work=dsh-go/tooling/mobile-runtime-bundle/build/bunny-ubuntu/arm64-v8a
mapfile -t bridge < <(find dsh-go/app/build/app/intermediates/cxx -type f -path '*/obj/arm64-v8a/libbunny_vm_bridge.so')
test "${#bridge[@]}" -eq 1
python3 -B "$U/verify_bundle.py" "$work/boot" "$work/engine" --apk "$apk" --bridge "${bridge[0]}"
if [[ "$BUNNY_MODE" == release ]]; then
  # Check the unsigned payload before exposing the signing step. All checks
  # run on the final signed bytes too, including Ubuntu bridge provenance.
  python3 -B "$A/release.py" unsigned "$apk"
  echo "bridge=${bridge[0]}" >> "${GITHUB_OUTPUT:?}"
else
  python3 -B "$A/release.py" apk "$apk"
fi
