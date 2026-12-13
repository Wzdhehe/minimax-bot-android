#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Run the isolated Bunny verification APK on emulator-5554 only."""
import argparse
import concurrent.futures
import hashlib
import json
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
REF = '787f87af8420e55fb7f3c51e254db696e6eb3ab2'
NODE_SHA = 'cd8823cf323e0c7216902a9a2dfb4a50542a99f85ffe21e4a2fa99e3436e9747'
PACKAGE = 'io.github.ccch1mneyyy.dsh_app.nodeprobe'
METHOD = 'isolatedNodeUsesNativeOnlyKeysForStreamingCancellationAndEchoRefusal'


def output(*args, timeout=90):
    return subprocess.check_output(args, cwd=REPO, timeout=timeout).decode('utf-8', 'replace').strip()


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def require(condition, name):
    if not condition:
        raise ValueError(name)


def sources(local):
    items = json.loads(output('node', HERE / 'test-bunny-store.mjs', '--input-digests'))
    root = local.resolve() if local else HERE / 'build/bunny-upstream' / REF

    def check(item):
        name, expected = item
        dest = root / name
        require(dest.resolve().is_relative_to(root.resolve()), 'unexpected_source_path')
        if dest.exists() or local:
            require(dest.is_file() and digest(dest) == expected, 'source_missing_or_changed: ' + name)
            return
        dest.parent.mkdir(exist_ok=True, parents=True)
        url = f'https://raw.githubusercontent.com/MiniMax-AI/minimax-code/{REF}/{name}'
        for attempt in range(3):
            try:
                with urllib.request.urlopen(url, timeout=30) as response:
                    data = response.read(4 * 1024 * 1024)
                break
            except OSError:
                if attempt == 2:
                    raise ValueError('source_download_failed: ' + name) from None
                time.sleep(1 + attempt)
        require(hashlib.sha256(data).hexdigest() == expected, 'source_digest_changed: ' + name)
        with dest.open('xb') as stream:
            stream.write(data)

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(check, items.items()))
    print('Verified', len(items), 'official Bunny inputs', flush=True)
    return root


def authorize(archive):
    require(digest(archive) == NODE_SHA, 'unexpected_full_icu_archive')
    authority = runpy.run_path(str(HERE / 'verify-source-run.py'))
    with tempfile.TemporaryDirectory() as work:
        # Compare original committed bytes even on core.autocrlf worktrees.
        for name in authority['INPUTS']:
            path = Path(work) / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(subprocess.check_output(['git', 'cat-file', 'blob', 'HEAD:' + name], cwd=REPO))
            require((REPO / name).read_bytes() in (path.read_bytes(), path.read_bytes().replace(b'\n', b'\r\n')),
                    'local_recipe_changed')
        authority['verify']('41826964330', 'Wzdhehe/minimax-bot-android', 'feat/t-plugins',
                            authority['github_api'], root=Path(work))
    print('Verified full-ICU archive and producer', flush=True)


def passed(report):
    lines = [line.strip() for line in report.splitlines()]
    return (lines.count('INSTRUMENTATION_STATUS_CODE: 0') == 1 and
            [line for line in lines if line.startswith('INSTRUMENTATION_STATUS_CODE:')] ==
            ['INSTRUMENTATION_STATUS_CODE: 1', 'INSTRUMENTATION_STATUS_CODE: 0'] and
            'INSTRUMENTATION_STATUS: test=' + METHOD in lines and 'OK (1 test)' in lines and
            lines[-1] == 'INSTRUMENTATION_CODE: -1' and
            not any(x in report for x in ('FAILURES!!!', 'INSTRUMENTATION_FAILED', 'Process crashed')))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, help='existing upstream tree with LF Git bytes')
    parser.add_argument('--sdk', type=Path, default=Path('D:/android-sdk'))
    parser.add_argument('--node', type=Path, default=Path('D:/android-setup/tmp/probe-icu/node-full-icu.zip'))
    parser.add_argument('--sqlite', type=Path, default=Path('D:/android-setup/tmp/probe-dl/better-sqlite3.tgz'))
    parser.add_argument('--bundle-only', action='store_true', help='verify sources and compile JS without adb or SDK')
    args = parser.parse_args()
    require(output('node', '-v').startswith('v24.'), 'node_24_required')
    root = sources(args.source)
    with tempfile.TemporaryDirectory() as work:
        js = Path(work) / 'bunny-chat.cjs'
        subprocess.run(['node', HERE / 'test-bunny-store.mjs', '--bundle-chat', js, root], check=True, cwd=HERE)
        print('Bunny bundle bytes:', js.stat().st_size, flush=True)
    if args.bundle_only:
        return
    require(output('git', 'branch', '--show-current') == 'feat/t-plugins', 'wrong_branch')
    require(not output('git', 'status', '--porcelain', '--untracked-files=no'), 'tracked_changes')
    print('Building', output('git', 'rev-parse', 'HEAD'), flush=True)
    sdk = args.sdk.resolve()
    adb = [str(sdk / 'platform-tools' / ('adb.exe' if sys.platform == 'win32' else 'adb')), '-s', 'emulator-5554']
    for prop, value in [('ro.kernel.qemu', '1'), ('ro.build.version.sdk', '35'),
                        ('ro.product.cpu.abi', 'x86_64'), ('sys.boot_completed', '1')]:
        require(output(*adb, 'shell', 'getprop', prop) == value, 'wrong_emulator_or_not_ready')
    authorize(args.node)
    pin = json.loads((HERE / 'sqlite-runtime-pin.json').read_text(encoding='utf-8'))
    require(digest(args.sqlite) == pin['sha256'], 'unexpected_sqlite_archive')
    esbuild = HERE.parent / 'model-sdk-probe/node_modules'
    esbuild /= '@esbuild/win32-x64/esbuild.exe' if sys.platform == 'win32' else '@esbuild/linux-x64/bin/esbuild'
    for script, flags in [('prepare-probe', ['--archive', args.node.resolve(), '--source-build-sha', NODE_SHA]),
                          ('prepare-sqlite', ['--archive', args.sqlite.resolve(), '--esbuild', esbuild]),
                          ('prepare-backup', ['--archive', args.sqlite.resolve()])]:
        subprocess.run([sys.executable, HERE / (script + '.py'), '--ndk', sdk / 'ndk' / pin['ndkVersion'], *flags],
                       check=True, cwd=HERE)
    subprocess.run([shutil.which('gradle') or 'gradle', '--no-daemon', '--max-workers=2',
                    '-Pkotlin.incremental=false', '-PbunnySource=' + str(root), 'assembleDebug',
                    'assembleDebugAndroidTest'], check=True, cwd=HERE)
    apks = []
    for variant in ['debug', 'androidTest/debug']:
        apk, = (HERE / 'build/outputs/apk' / variant).glob('*.apk')
        apks.append(apk)
        print(apk.name, digest(apk), flush=True)
    with zipfile.ZipFile(apks[0]) as apk:
        require(apk.read('assets/bunny-chat.cjs') == (HERE / 'build/bunny-assets/bunny-chat.cjs').read_bytes(),
                'bunny_asset_missing_or_stale')
        config = json.loads(apk.read('assets/node-validation.json'))
        require(all(config.get(key) is True for key in ('requiresIntl', 'requiresSqlite', 'requiresFdVfs')),
                'probe_flags_incomplete')
    for apk in apks:
        require('Success' in output(*adb, 'install', '-r', apk, timeout=180), 'installation_failed')
    report = output(*adb, 'shell', 'am', 'instrument', '-w', '-r', '-e', 'bunnyRequired', 'true',
                    '-e', 'class', PACKAGE + '.IsolatedNodeModelTest#' + METHOD,
                    PACKAGE + '.test/androidx.test.runner.AndroidJUnitRunner', timeout=200)
    if not passed(report):
        # No raw report, application data, request bodies or logcat.
        for line in report.splitlines():
            if re.fullmatch(r'INSTRUMENTATION_(STATUS_)?CODE: -?\d+', line):
                print(line)
        for marker in re.findall(r"node_probe_failed_at_[a-z_]+_code_[a-zA-Z_]+", report):
            print(marker)
        raise ValueError('bunny_instrumentation_failed')
    print('OK (1 test) - Bunny isolated stream, abort, next, reopen; simulated provider')


if __name__ == '__main__':
    main()
