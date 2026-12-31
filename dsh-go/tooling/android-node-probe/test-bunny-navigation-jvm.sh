#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Host-only. Real fence/link, fake policy, Android clock, engine and Flutter.
set -euo pipefail
cd "$(dirname "$0")"
bot=../../app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot
cp="${JSON_JAR:?}:${ANDROID_JAR:?}"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
kotlinc -nowarn -jvm-target 17 -cp "$cp" fixtures/navigation/{Bot,Engine,Flutter,Replay,Vault}.kt \
  "$bot"/{SkyState,SkyNavigation,SkydivePolicy,DuplexLink,DuplexRuntime,DuplexState,duplex/engine/Duplex}.kt -d "$out/test.jar"
kotlinc -nowarn fixtures/navigation/Fake.kt -d "$out/clock.jar"
kotlin -cp "$out/clock.jar:$out/test.jar:$cp" io.github.ccch1mneyyy.dsh_app.bot.ReplayKt
