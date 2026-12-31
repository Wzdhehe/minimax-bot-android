#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../../../.." && pwd)"
cd "$root"
if [ "$#" -gt 0 ]; then
  exec node --test "$@"
fi
exec node --test \
  dsh-go/tooling/bunny-reliability/v20.1-policy/node/test-v201-behavior.mjs \
  dsh-go/tooling/bunny-reliability/v20.1-policy/node/test-v201-contracts.mjs
