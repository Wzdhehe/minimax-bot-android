#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Only this step receives signing Secrets. No Gradle or repo dependency code here.
set +x
set -euo pipefail
umask 077
[[ "${BUNNY_MODE:?}" == release && "${GITHUB_REF:?}" == refs/heads/feat/t-plugins ]]
[[ "${BUNNY_CERT_SHA256:?}" =~ ^[0-9a-fA-F]{64}$ ]]
: "${BUNNY_STORE_B64:?}" "${BUNNY_STORE_PASS:?}" "${BUNNY_KEY_ALIAS:?}" "${BUNNY_KEY_PASS:?}"
tools="${ANDROID_HOME:?}/build-tools/36.0.0"
unsigned=dsh-go/app/build/app/outputs/flutter-apk/app-arm64-release.apk
private=$(mktemp -d "${RUNNER_TEMP:?}/sign.XXXXXXXX")
trap 'rm -f -- "$private/store"; rmdir "$private"' EXIT
printf '%s' "$BUNNY_STORE_B64" | base64 --decode > "$private/store"
unset BUNNY_STORE_B64
"$tools/apksigner" sign --ks "$private/store" --ks-key-alias "$BUNNY_KEY_ALIAS" \
  --ks-pass env:BUNNY_STORE_PASS --key-pass env:BUNNY_KEY_PASS \
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true \
  --v4-signing-enabled false --out "$RUNNER_TEMP/signed.apk" "$unsigned" >/dev/null 2>&1 || {
  echo 'Preview signing failed. Check protected environment configuration.' >&2
  exit 1
}
unset BUNNY_STORE_PASS BUNNY_KEY_PASS BUNNY_KEY_ALIAS
receipt=$("$tools/apksigner" verify --verbose --print-certs "$RUNNER_TEMP/signed.apk")
for scheme in 2 3; do
  grep -Eq "^Verified using v$scheme scheme .*: true$" <<<"$receipt"
done
actual=$(awk '/^Signer #[0-9]+ certificate SHA-256 digest:/ { print $NF }' <<<"$receipt")
[[ "${actual,,}" == "${BUNNY_CERT_SHA256,,}" ]]
