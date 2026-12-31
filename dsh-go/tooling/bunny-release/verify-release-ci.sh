#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -eu
exec python3 -I -B "$(dirname "$0")/verify_release.py" "$@"
