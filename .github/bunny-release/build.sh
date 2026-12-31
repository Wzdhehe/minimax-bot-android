#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Unsigned job only. A owns release variant selection and Runtime admission.
set -euo pipefail
cd product
test "$(git rev-parse HEAD)" = "$TARGET"
test ! -e dsh-go/app/android/key.properties
grep -Fq 'bunnyUnsignedRelease' dsh-go/app/android/app/build.gradle.kts || {
  echo 'Missing A integration for unsigned arm64Release' >&2
  exit 1
}
export A=dsh-go/tooling/bunny-arm64 U=dsh-go/runtime/bunny-ubuntu
export ORG_GRADLE_PROJECT_mbotPython="$(command -v python3)"
export ORG_GRADLE_PROJECT_bunnySingleArm64=true
export ORG_GRADLE_PROJECT_bunnyArm64Release=true
export ORG_GRADLE_PROJECT_bunnyUnsignedRelease=true
export ORG_GRADLE_PROJECT_bunnyUbuntuMode=required
export ORG_GRADLE_PROJECT_bunnyUbuntuBundle="$PWD/dsh-go/tooling/mobile-runtime-bundle/build/bunny-ubuntu/arm64-v8a"
python3 -B "$A/gate.py" pins
python3 -B "$GITHUB_WORKSPACE/$POLICY/staging.py" inputs
sudo apt-get update -qq
sudo apt-get install -y python3-fonttools zstd
sdkmanager 'platforms;android-36' 'build-tools;36.0.0' 'ndk;27.3.13750724' 'cmake;3.22.1'
python3 -B "$U/assemble.py" --cache "$RUNNER_TEMP/inputs" --fetch
python3 -B "$U/assemble.py" --verify-only
bash "$A/dependencies.sh"
export PATH="$RUNNER_TEMP/flutter/bin:$PATH"
python3 -B "$A/gate.py" prepare --source "$RUNNER_TEMP/runtime-source" --sdk "$ANDROID_HOME" \
  --node "$RUNNER_TEMP/node.zip" --sqlite "$RUNNER_TEMP/sqlite.tgz"
python3 -B "$A/gate.py" verify --sdk "$ANDROID_HOME"
test "$(git rev-parse HEAD)" = "$TARGET"
(cd dsh-go/app && flutter build apk --release --no-pub --target-platform android-arm64 \
  --flavor arm64 --build-number "$CODE" --dart-define=BUNNY_PREVIEW=true)
apk=dsh-go/app/build/app/outputs/flutter-apk/app-arm64-release.apk
test -s "$apk"
mapfile -t bridges < <(find dsh-go/app/build/app/intermediates/cxx -type f -path '*/obj/arm64-v8a/libbunny_vm_bridge.so')
test "${#bridges[@]}" -eq 1
work=$ORG_GRADLE_PROJECT_bunnyUbuntuBundle
python3 -B "$U/verify_bundle.py" "$work/boot" "$work/engine" --apk "$apk" --bridge "${bridges[0]}"
python3 -B "$GITHUB_WORKSPACE/$POLICY/staging.py" "$apk"
test "$(git rev-parse HEAD)" = "$TARGET"
cp "$apk" "$RUNNER_TEMP/unsigned.apk"
echo "digest=$(sha256sum "$RUNNER_TEMP/unsigned.apk" | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"
