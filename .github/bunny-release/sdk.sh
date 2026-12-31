#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Private per-job SDK. Never resolve "latest" from a mutable runner directory.
set -euo pipefail
sdk="$RUNNER_TEMP/bunny-sdk"
mkdir -m 700 "$sdk"
cd "$sdk"
fetch() {
  curl --fail --silent --show-error --retry 2 --proto '=https' --proto-redir '=https' -L \
    "https://dl.google.com/android/repository/$1" -o "$1"
  echo "$2  $1" | sha256sum --strict -c -
  unzip -q "$1"
}
fetch build-tools_r36_linux.zip 5d9ac77fb6ff43d9da518a337b4fcf8f9097113df531d99ccefe80ef7ce8250b
mkdir build-tools
mv android-16 build-tools/36.0.0
fetch commandlinetools-linux-13114758_latest.zip 7ec965280a073311c339e571cd5de778b9975026cfcbe79f2b1cdcb1e15317ee
mv cmdline-tools cli
mkdir cmdline-tools
mv cli cmdline-tools/latest
echo "ANDROID_HOME=$sdk" >> "$GITHUB_ENV"
echo "ANDROID_SDK_ROOT=$sdk" >> "$GITHUB_ENV"
