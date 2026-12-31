#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Post-sign verification entry for Bunny V20.2 ARM64 Release (read-only).
# Passes all arguments to post_sign_verify.py (fail-closed exit 0/1/2).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ "$#" -eq 0 ]; then
  echo "Usage: verify-post-sign.sh --signed-dir <dir> [--cert-sha256 <64hex>] [--sdk <android-sdk>] [--repo <checkout>] [--out <report.json>] [--json]" >&2
  exit 2
fi
exec python3 -B "$HERE/post_sign_verify.py" "$@"
