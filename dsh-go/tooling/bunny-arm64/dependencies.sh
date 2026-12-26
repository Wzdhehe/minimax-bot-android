#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail
: "${ANDROID_HOME:?}" "${RUNNER_TEMP:?}" "${A:?}" "${U:?}"
export ORG_GRADLE_PROJECT_mbotPython="$(command -v python3)"
export OFFICIAL="$RUNNER_TEMP/official" WEBUI="$RUNNER_TEMP/webui"
checkout() {
  git init -q "$3"
  git -C "$3" fetch --no-tags --depth=1 "https://github.com/$1.git" "$2"
  git -C "$3" checkout -q --detach FETCH_HEAD
  test "$(git -C "$3" rev-parse HEAD)" = "$2"
}
checkout MiniMax-AI/minimax-code 787f87af8420e55fb7f3c51e254db696e6eb3ab2 "$RUNNER_TEMP/runtime-source"
checkout MiniMax-AI/minimax-code 83d6ef829e74471eef2ab0adfac9fad361c71967 "$OFFICIAL"
checkout mcode-webui/minimax-code 78ff70e617f6a778b799f2759d4b362de9fa512f "$WEBUI"
for tool in model-sdk-probe mobile-runtime-bundle bunny-plugins; do
  (cd "dsh-go/tooling/$tool" && npm ci --ignore-scripts --no-audit --no-fund)
done
(cd dsh-go/tooling/bunny-plugins && npm run build)
git clone --depth 1 --branch 3.50.3 https://github.com/flutter/flutter.git "$RUNNER_TEMP/flutter"
test "$(git -C "$RUNNER_TEMP/flutter" rev-parse HEAD)" = 493b58a7f990b9f69491a0116208c713946ece77
export PATH="$RUNNER_TEMP/flutter/bin:$PATH"
flutter config --no-analytics
flutter precache --android
(cd dsh-go/app && flutter pub get --enforce-lockfile)
test ! -e dsh-go/app/android/key.properties
wrapper=dsh-go/app/android/gradle/wrapper/gradle-wrapper.properties
grep -Fq 'gradle-9.3.1-all.zip' "$wrapper"
sed -i 's@mirrors.cloud.tencent.com/gradle@services.gradle.org/distributions@' "$wrapper"
printf '\ndistributionSha256Sum=17f277867f6914d61b1aa02efab1ba7bb439ad652ca485cd8ca6842fccec6e43\n' >>"$wrapper"
echo "$RUNNER_TEMP/flutter/bin" >> "$GITHUB_PATH"
python3 -B - "$A" <<'CHECK'
import os,sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
import gate
gate.common.bundle_preview(gate.common.sources(Path(os.environ['RUNNER_TEMP'])/'runtime-source'),Path(os.environ['RUNNER_TEMP'])/'bundle-check')
CHECK
