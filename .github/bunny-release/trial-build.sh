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
control="$GITHUB_WORKSPACE/$POLICY"
stage() { python3 -I -B "$control/build_perf.py" "$@"; }
cache() { python3 -I -B "$control/guest_cache.py" "$@"; }

if [[ ${1:-} == seal ]]; then
  cache seal
  python3 -I -B "$control/gradle_dist.py" seal
  exit
fi
# B's optional patch installs Guest tools before computing the exact cache key.
# Neither route skips the Node producer, archive or SDK checks.
stage limits > "$RUNNER_TEMP/bunny-budget"
read -r workers heap < "$RUNNER_TEMP/bunny-budget"
if [[ ${1:-} != cached ]]; then
  stage apt-index sudo apt-get update -qq
  stage guest-tools sudo apt-get install -y python3-fonttools zstd
  if [[ ${1:-} == preflight ]]; then
    cache key
    exit
  fi
fi
stage pins python3 -B "$A/gate.py" pins
stage node-inputs python3 -B "$control/staging.py" inputs
stage android-sdk sdkmanager 'platforms;android-36' 'build-tools;36.0.0' 'ndk;27.3.13750724' 'cmake;3.22.1'
if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  export GRADLE_USER_HOME="$RUNNER_TEMP/bunny-gradle-home"
  mkdir -p "$GRADLE_USER_HOME/init.d"
  install -m 0644 "$control/timing.gradle" "$GRADLE_USER_HOME/init.d/bunny.gradle"
fi
export CMAKE_BUILD_PARALLEL_LEVEL="$workers" npm_config_prefer_offline=true
export GRADLE_OPTS="${GRADLE_OPTS:-} -Dorg.gradle.workers.max=$workers -Dorg.gradle.parallel=false -Dorg.gradle.caching=true -Dorg.gradle.jvmargs='-Xmx${heap}m -XX:MaxMetaspaceSize=768m -XX:ReservedCodeCacheSize=256m -XX:ActiveProcessorCount=$workers'"
mkdir -p "$RUNNER_TEMP/inputs"
stage debs python3 -B -c 'import sys,pathlib;sys.path.insert(0,sys.argv[1]);import guest_cache as g;g.prefetch(pathlib.Path(sys.argv[2]))' "$control" "$RUNNER_TEMP/inputs"
export ORG_GRADLE_PROJECT_bunnyUbuntuBundle="$RUNNER_TEMP/trial-ubuntu"
stage guest python3 -B "$U/assemble.py" --cache "$RUNNER_TEMP/inputs" --out "$ORG_GRADLE_PROJECT_bunnyUbuntuBundle" --fetch
stage dependencies bash "$A/dependencies.sh"
export PATH="$RUNNER_TEMP/flutter/bin:$PATH"
if [[ ${1:-} == cached ]]; then
  stage gradle-dist python3 -I -B "$control/gradle_dist.py"
fi
stage native-runtime python3 -B "$A/gate.py" prepare --source "$RUNNER_TEMP/runtime-source" --sdk "$ANDROID_HOME" \
  --node "$RUNNER_TEMP/node.zip" --sqlite "$RUNNER_TEMP/sqlite.tgz"
stage runtime-check python3 -B "$A/gate.py" verify --sdk "$ANDROID_HOME"
test "$(git rev-parse HEAD)" = "$TARGET"
(cd dsh-go/app && stage release env "ORG_GRADLE_PROJECT_kotlin.compiler.execution.strategy=in-process" \
  flutter build apk --release --no-pub --target-platform android-arm64 \
  --flavor arm64 --build-number "$CODE" --dart-define=BUNNY_PREVIEW=true)
apk=dsh-go/app/build/app/outputs/flutter-apk/app-arm64-release.apk
test -s "$apk"
mapfile -t bridges < <(find dsh-go/app/build/app/intermediates/cxx -type f -path '*/obj/arm64-v8a/libbunny_vm_bridge.so')
test "${#bridges[@]}" -eq 1
work=$ORG_GRADLE_PROJECT_bunnyUbuntuBundle
stage guest-apk python3 -B "$U/verify_bundle.py" "$work/boot" "$work/engine" --apk "$apk" --bridge "${bridges[0]}"
stage apk-check python3 -B "$control/staging.py" "$apk"
test "$(git rev-parse HEAD)" = "$TARGET"
cp --reflink=auto "$apk" "$RUNNER_TEMP/unsigned.apk"
echo "digest=$(sha256sum "$RUNNER_TEMP/unsigned.apk" | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"
