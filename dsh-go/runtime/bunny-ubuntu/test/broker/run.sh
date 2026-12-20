#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Run after test/host.sh from the module directory, using a private scratch folder.
set -euo pipefail
work=$(realpath "$1")
qemu=$(realpath -s "$2")
json=$(realpath "$3")
compile=(javac --release 17)
if [[ -n "${ECJ:-}" ]]; then compile=(java -jar "$ECJ" -17 -proc:none); fi
mkdir -p "$work/classes"
"${compile[@]}" -cp "$json" -d "$work/classes" java/bunny/ubuntu/*.java \
    client/bunny/ubuntu/TaskBroker.java test/*.java test/broker/Host.java test/broker/Grants.java
java -cp "$work/classes:$json" bunny.ubuntu.Grants
unset TEST_BROKER_CP
if [[ -n "${KOTLIN_CP:-}" ]]; then
    : "${ANDROID_JAR:?set to public Android API jar}" "${FLUTTER_JAR:?set to Flutter embedding jar}"
    src=../../app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app
    mkdir -p "$work/androidclasses" "$work/ktclasses"
    "${compile[@]}" -cp "$ANDROID_JAR" -d "$work/androidclasses" java/bunny/ubuntu/*.java \
        client/bunny/ubuntu/*.java android/bunny/ubuntu/*.java
    cp="$KOTLIN_CP:$work/classes:$json:$work/androidclasses:$ANDROID_JAR:$FLUTTER_JAR"
    java -cp "$KOTLIN_CP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -jvm-target 17 -no-stdlib -no-reflect \
        -cp "$cp" -d "$work/ktclasses" "$src"/model/*.kt "$src"/ubuntu/*.kt \
        "$src"/isolation/{ModelRequestClient,BunnyLocalFileRegistry,BunnyLocalFileBounds,BunnyLocalFileClient}.kt \
        test/broker/Route.kt
    export TEST_BROKER_CP="$KOTLIN_CP:$work/ktclasses"
fi
timeout 210 node test/broker/live.mjs "$work" "$qemu" "$json"
