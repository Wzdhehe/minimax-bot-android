# SPDX-License-Identifier: AGPL-3.0-only
"""Observe a user-launched, already installed CI APK. No run-as, install or input."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import time

import build_mode
import device
import gate
import release
import update_check


def observe(read, digest, timeout=210):
    def shell(*args):
        return read('shell', *args)

    def check_installed():
        path = shell('pm', 'path', gate.PKG)
        gate.require(re.fullmatch(r'package:/[a-zA-Z0-9_./+=~-]+/base.apk', path), 'expected_single_apk')
        gate.require(shell('sha256sum', path[8:]).split()[:1] == [digest], 'installed_bytes_differ')

    def ids():
        return device.identities(shell('ps', '-A', '-o', 'PID,UID,NAME'))

    check_installed()
    since = float(shell('date', '+%s.%N'))
    print('Open the installed Preview manually on a cold test device now.', flush=True)
    deadline = time.monotonic()+timeout
    first = None
    while time.monotonic() < deadline:
        try:
            current = ids()
        except ValueError as error:
            if first is not None or str(error) != 'missing_runtime':
                raise
            time.sleep(1)
            continue
        if first is None:
            first = current
        gate.require(first == current, 'runtime_restarted')

        def log(role):
            return read('logcat', '-d', '-v', 'epoch', '--pid='+str(current[role][0]),
                        'MiniMaxBotRuntime:I', '*:S')
        if device.milestones(log('main'), log('guest'), since):
            time.sleep(2)
            gate.require(ids() == first, 'runtime_restarted')
            events = device.milestones(log('main'), log('guest'), since)
            gate.require(events, 'lost_ready')
            check_installed()
            return dict(isolated=True, eventsMs=events, pageBytes=int(shell('getconf', 'PAGE_SIZE')))
        time.sleep(1)
    raise ValueError('startup_not_observed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mode', required=True, choices=['profile', 'release'])
    parser.add_argument('--apk', required=True, type=Path)
    parser.add_argument('--sdk', required=True, type=Path)
    parser.add_argument('--serial', required=True)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--certificate-sha256', required=True)
    args = parser.parse_args()
    digest = release.sha(args.apk)
    gate.require(digest == args.sha256.lower(), 'wrong_apk')
    tools = args.sdk/'build-tools/36.0.0'
    pkg, cert, code = update_check.identity(args.apk, tools/'apksigner')
    gate.require(pkg == gate.PKG and cert == args.certificate_sha256.lower(), 'wrong_identity')
    release.output(tools/'zipalign', '-c', '-P', '16', '4', args.apk)
    release.manifest(release.output('apkanalyzer', 'manifest', 'print', args.apk), args.mode)
    build_mode.verify(args.apk, args.mode)
    adb = gate.runner['device'](args.sdk, args.serial)
    result = observe(lambda *cmd: gate.common.output(*adb, *cmd), digest)
    print(json.dumps(dict(result, mode=args.mode, sha256=digest, versionCode=code)))


if __name__ == '__main__':
    try:
        main()
    except (OSError, subprocess.SubprocessError, ValueError, RuntimeError) as exc:
        # Avoid raw command lines, device IDs, paths and logs.
        raise SystemExit(str(exc) if isinstance(exc, (ValueError, RuntimeError)) and
                         re.fullmatch('[a-z_]{3,64}', str(exc)) else 'observation_failed') from None
