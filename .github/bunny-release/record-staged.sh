#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail
root=product/dsh-go/app/build/app/intermediates
verifier=control/dsh-go/tooling/bunny-release
mapfile -t assets < <(find "$root" -type f -path '*/arm64Release/mergeArm64ReleaseAssets/mbot/product-manifest.json' | grep -E '/(assets|merged_assets)/arm64Release/' || :)
mapfile -t libs < <(find "$root" -type f -path '*/stripped_native_libs/arm64Release/*/arm64-v8a/libapp.so')
find "$root" -type f \( -name product-manifest.json -o -name libapp.so \) | head -40
if (( ${#assets[@]} != 1 || ${#libs[@]} != 1 )); then
  echo "Expected one arm64Release merged assets and stripped libraries directory" >&2
  exit 1
fi
python3 -I "$verifier/record_inputs.py" --repo product --commit "$TARGET" \
  --assets "${assets[0]%/mbot/product-manifest.json}" --libs "${libs[0]%/libapp.so}" > "$RUNNER_TEMP/inputs.json"
echo "digest=$(sha256sum "$RUNNER_TEMP/inputs.json" | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"
