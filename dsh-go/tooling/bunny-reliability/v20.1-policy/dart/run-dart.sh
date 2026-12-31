#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../../../.." && pwd)"
dart="${V201_DART:-}"
if [ -z "$dart" ]; then
  if command -v dart >/dev/null 2>&1; then dart="$(command -v dart)";
  elif [ -x /workspace/.tools/flutter/bin/cache/dart-sdk/bin/dart ]; then dart=/workspace/.tools/flutter/bin/cache/dart-sdk/bin/dart;
  else echo "dart not found; set V201_DART" >&2; exit 2; fi
fi
exec "$dart" --enable-asserts "$here/test-v201-duplex-agent.dart"
