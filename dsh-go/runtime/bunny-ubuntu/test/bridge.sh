#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail
work=$(realpath "$1")
export TEST_QEMU=$(realpath -s "$2")
jni=$3
cc -O2 -fPIC -shared -Wall -Wextra -Werror -I"$jni" -I"$jni/linux" -o "$work/libbunny_vm_bridge.so" native/bridge.c -ldl
cc -O2 -fPIC -shared -Wall -Wextra -Werror -o "$work/libbunny-qemu.so" test/loader.c
cc -O2 -Wall -Wextra -Werror -I"$jni" -I"$jni/linux" -o "$work/drop_boot" test/drop_boot.c -ldl
"$work/drop_boot"
export LD_LIBRARY_PATH="$work:$(dirname "$TEST_QEMU")"
timeout --kill-after=5 90 python3 test/bridge_test.py "$work"
