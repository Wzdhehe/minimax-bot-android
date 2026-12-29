#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# From module root. Use a private, fresh scratch dir with > 512 MiB available.
set -eu
work=$(realpath "$1")
jar=$(realpath "$2")
mkdir "$work/classes"
java com.sun.tools.javac.Main -source 17 -target 17 -cp "$jar" -d "$work/classes" java/bunny/ubuntu/*.java \
  client/bunny/ubuntu/{UbuntuHost,WorkerClient,TaskBroker}.java test/{LinuxEngine,CacheTest}.java test/broker/Grants.java test/gate/*.java
run() {
  java -Djava.io.tmpdir="$work" -Dassets="${ASSETS:-}" -Dqemu="${QEMU:-}" -cp "$work/classes:$jar" bunny.ubuntu.Gate "$@"
}
run "${3:-default}"
if [ "${3:-default}" = default ]; then run restart; fi
