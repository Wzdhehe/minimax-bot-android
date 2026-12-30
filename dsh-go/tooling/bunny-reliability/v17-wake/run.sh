#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# From repo root. Use a host-only classpath, no android.jar.
set -euo pipefail
: "${CP:?Kotlin compiler+stdlib, JUnit4+Hamcrest, org.json, OkHttp+Okio}"
fixtures=$(dirname "$0")
src=dsh-go/app/android/app/src
pkg=io.github.ccch1mneyyy.dsh_app.runtime
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
tests=("$src"/test/kotlin/${pkg//.//}/Bunny*Test.kt)
java -cp "$CP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-reflect -no-stdlib -jvm-target 17 \
  -classpath "$CP" -d "$out" "$fixtures"/*.kt "${tests[@]}" \
  "$src"/main/kotlin/${pkg//.//}/{BunnyNotifications,BunnyNoticeLedger,BunnyPolling,BunnyWakePlan}.kt
classes=("$pkg.WakeChecks" "$pkg.BunnyWakeDeliveryTest")
for f in "${tests[@]}"; do n=${f##*/}; classes+=("$pkg.${n%.kt}"); done
java -Xmx512m -cp "$out:$CP" org.junit.runner.JUnitCore "${classes[@]}"
