#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Prepare Bunny ARM64 Debug inputs or inspect an existing APK. Device use is explicit."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile
import time
import zipfile

HERE = Path(__file__).resolve().parent
ABI = 'arm64-v8a'
PAGE = 16384
MOBILE = HERE.parent / 'mobile-runtime-bundle'
STAGED = MOBILE / 'build/bunny-preview' / ABI


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


common = load('bunny_common', HERE / 'run-bunny-device.py')
product = load('bunny_product', MOBILE / 'prepare-product.py')
consumer = product.arm64_consumer()
require = common.require
PACKAGE = common.PREVIEW
SERVICE = 'io.github.ccch1mneyyy.dsh_app.runtime.IsolatedBotService'


def prepare(sdk, node, sqlite, source):
    # No x64 producer, download fallback or replacement of another build's inputs.
    record, _ = consumer.load_record(common.REPO)
    consumer.check_producer_inputs(common.REPO, record)
    consumer.check_archive(node, record)
    ndk = sdk / 'ndk' / record['ndkRevision']
    consumer.check_ndk(ndk)
    pin = product.document(HERE / 'sqlite-runtime-pin.json')
    require(sqlite.is_file() and common.digest(sqlite) == pin['sha256'], 'wrong_sqlite_archive')
    for directory in [product.ARM64_PREPARED, product.PREPARED / 'verified-backup', STAGED]:
        require(not directory.exists() and not directory.is_symlink(), 'use_fresh_worktree')
    require(common.output('node', '-v').startswith('v24.'), 'node_24_required')
    esbuild = HERE.parent / 'model-sdk-probe/node_modules/@esbuild'
    esbuild /= 'win32-x64/esbuild.exe' if sys.platform == 'win32' else 'linux-x64/bin/esbuild'
    require(esbuild.is_file() and common.output(esbuild, '--version') == pin['esbuildVersion'], 'esbuild_required')
    root = common.sources(source)
    STAGED.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=STAGED.parent) as tmp:
        bundle, ready = Path(tmp) / 'bundle', Path(tmp) / 'prepared'
        common.bundle_preview(root, bundle)
        for script, flags in [
            (HERE / 'prepare-arm64-node.py', ['--archive', node]),
            (HERE / 'prepare-sqlite.py', ['--abi', ABI, '--archive', sqlite, '--esbuild', esbuild]),
            (HERE / 'prepare-backup.py', ['--archive', sqlite]),
            (MOBILE / 'prepare-product.py', ['--abi', ABI, '--bunny-preview', '--database-layout', 'primary+bunny',
                                              '--mobile-bundle', bundle, '--source-build-sha', record['archiveSha256'],
                                              '--output', ready]),
        ]:
            subprocess.run([sys.executable, script, '--ndk', ndk, *flags], cwd=script.parent, check=True)
        product.verify(ready, ABI, preview=True)
        ready.rename(STAGED)
    print('Verified ARM64 Bunny Preview staging. APK and device checks pending.')


def check_loads(data, available):
    """The Flutter engine and plugins also have to load on a 16 KiB device."""
    require(len(data) >= 64 and data[:6] == b'\x7fELF\x02\x01' and
            struct.unpack_from('<HH', data, 16) == (3, 183), 'wrong_arm64_elf')
    start, = struct.unpack_from('<Q', data, 32)
    stride, count = struct.unpack_from('<HH', data, 54)
    require(stride >= 56 and start + stride * count <= len(data), 'invalid_elf_headers')
    loads, dynamic = [], None
    for i in range(count):
        kind, _, offset, vaddr, _, size, _, align = struct.unpack_from('<II6Q', data, start + i * stride)
        if kind in (1, 2):
            require(offset + size <= len(data), 'invalid_elf_segment')
        if kind == 1:
            require(align >= PAGE and not (align & (align - 1)) and
                    offset % align == vaddr % align, 'elf_not_16k_aligned')
            loads.append((offset, vaddr, size))
        elif kind == 2:
            dynamic = (offset, size)
    require(loads and dynamic, 'missing_elf_segments')
    require(set(consumer.dynamic_needed(data, dynamic, loads)) <= available, 'unresolved_native_dependency')


def check_zip(apk, summary, system_libs):
    expected = {name.replace('jniLibs/', 'lib/', 1): sha for name, sha in summary['products'].items()}
    prefix = 'lib/' + ABI + '/'
    with zipfile.ZipFile(apk) as package, apk.open('rb') as raw:
        names = [e.filename for e in package.infolist() if not e.is_dir()]
        require(len(names) == len(set(names)), 'duplicate_apk_entry')
        assets = {p for p in names if p.startswith('assets/mbot/')}
        require(assets == {p for p in expected if p.startswith('assets/')}, 'unexpected_bunny_assets')
        libs = {p for p in names if p.startswith('lib/')}
        require(all(p.startswith(prefix) and '/' not in p[len(prefix):] and p.endswith('.so') for p in libs),
                'foreign_abi_or_library_path')
        bundled = {p[len(prefix):] for p in libs}
        require(product.PRODUCT_JNI | {'libmbot_runtime_files.so', 'libflutter.so'} <= bundled and
                'libmbot_node_probe.so' not in bundled, 'wrong_native_library_set')
        for name, digest in expected.items():
            with package.open(name) as stream:
                require(hashlib.file_digest(stream, 'sha256').hexdigest() == digest, 'apk_staging_mismatch')
        for name in sorted(libs):
            entry = package.getinfo(name)
            require(entry.compress_type == zipfile.ZIP_STORED, 'compressed_native_library')
            raw.seek(entry.header_offset)
            header = raw.read(30)
            require(header.startswith(b'PK\x03\x04'), 'bad_zip_header')
            filename_size, extra_size = struct.unpack_from('<HH', header, 26)
            require((entry.header_offset + 30 + filename_size + extra_size) % PAGE == 0, 'zip_not_16k_aligned')
            check_loads(package.read(entry), bundled | system_libs)
    return len(libs)


def check_manifest(badging, tree, mode='debug'):
    require(re.search(r"^package: name='" + re.escape(PACKAGE) + "'", badging, re.M), 'wrong_package')
    require(mode in ('debug', 'profile', 'release'), 'invalid_build_mode')
    debug = bool(re.search(r'^application-debuggable\s*$', badging, re.M))
    require(debug == (mode != 'release'), 'unexpected_debuggable')
    # aapt2 prints numeric booleans with optional "(type 0x12)" prefixes.
    services = re.split(r'(?m)^\s*E: service\b', tree)[1:]
    entries = [re.split(r'(?m)^\s*E:', service, maxsplit=1)[0] for service in services]
    matches = [entry for entry in entries if re.search(
        r'android:name(?:\([^)]*\))?="(?:' + re.escape(SERVICE) + r'|\.runtime\.IsolatedBotService)"', entry)]
    require(len(matches) == 1, 'missing_isolated_service')
    for key, value in [('exported', '(?:false|0x0+)'), ('isolatedProcess', '(?:true|0xffffffff)')]:
        require(re.search(r'android:' + key + r'(?:\([^)]*\))?=(?:\(type 0x12\))?' + value + r'\s*$',
                          matches[0], re.M | re.I), 'wrong_service_flags')


def verify_apk(sdk, apk, mode='debug'):
    summary = product.verify(STAGED, ABI, preview=True)
    tools = sdk / 'build-tools/36.0.0'
    exe = '.exe' if sys.platform == 'win32' else ''
    aapt = tools / ('aapt2' + exe)
    signer = tools / ('apksigner.bat' if exe else 'apksigner')
    signature = common.output(signer, 'verify', '--print-certs', apk)
    certs = re.findall(r'^Signer #\d+ certificate SHA-256 digest:\s*([0-9a-fA-F]{64})\s*$', signature, re.M)
    require(len(certs) == 1, 'expected_one_signer')
    check_manifest(common.output(aapt, 'dump', 'badging', apk),
                   common.output(aapt, 'dump', 'xmltree', apk, '--file', 'AndroidManifest.xml'), mode)
    common.output(tools / ('zipalign' + exe), '-c', '-P', '16', '4', apk)
    platforms = product.document(sdk / 'ndk' / consumer.NDK_REVISION / 'meta/system_libs.json')
    count = check_zip(apk, summary, {name for name, api in platforms.items() if int(api) <= 26})
    print('Verified', PACKAGE, ABI, 'native_libraries', count, 'certificate_sha256', certs[0].lower(),
          'apk_bytes', apk.stat().st_size, 'apk_sha256', common.digest(apk), flush=True)
    return certs[0].lower()


def device(sdk, serial):
    require(serial and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]*', serial)
            and not serial.startswith('emulator-'), 'explicit_physical_device_required')
    adb = [str(sdk / 'platform-tools' / ('adb.exe' if sys.platform == 'win32' else 'adb')), '-s', serial]
    require(common.output(*adb, 'get-state') == 'device', 'device_not_ready')

    def prop(name):
        return common.output(*adb, 'shell', 'getprop', name)

    require(all(prop(k) in ('', '0') for k in ('ro.kernel.qemu', 'ro.boot.qemu')) and
            prop('ro.product.cpu.abi') == ABI and prop('sys.boot_completed') == '1', 'physical_arm64_required')
    api = int(prop('ro.build.version.sdk'))
    page = int(common.output(*adb, 'shell', 'getconf', 'PAGE_SIZE'))
    require(api >= 26 and page in (4096, PAGE), 'unsupported_device')
    print('Device API', api, 'page_bytes', page, flush=True)
    return adb


def boot_complete(report, since):
    required = ['bot_assets_manifest_verified', 'bot_isolated_peer_verified', 'bot_grants_sent', 'bot_ready']
    events = [event for line in report.splitlines() if (event := common.startup_event(line, since))]
    for event in events:
        if event.endswith(('_failed', '_timeout', '_unavailable', '_exited', '_disconnected')):
            raise RuntimeError(event)
        if required and event == required[0]:
            required.pop(0)
    return not required


def install(adb, apk):
    require('Success' in common.output(*adb, 'install', '-r', apk, timeout=300), 'installation_failed')
    since = int(common.output(*adb, 'shell', 'date', '+%s'))
    result = common.output(*adb, 'shell', 'am', 'start', '-W', '-n',
                           PACKAGE + '/io.github.ccch1mneyyy.dsh_app.MainActivity')
    require('Status: ok' in result, 'preview_activity_not_started')
    deadline = time.monotonic() + 210
    previous = None
    while time.monotonic() < deadline:
        pid = subprocess.run([*adb, 'shell', 'pidof', PACKAGE], capture_output=True, timeout=15).stdout.strip()
        if re.fullmatch(rb'[1-9][0-9]*', pid):
            report = common.output(*adb, 'logcat', '-d', '-v', 'epoch', '--pid=' + pid.decode(),
                                   'MiniMaxBotRuntime:I', '*:S')
            if boot_complete(report, since):
                if pid == previous:
                    print('Bunny ARM64 Debug: verified isolated peer, database grants and runtime ready.')
                    return
                previous = pid
        time.sleep(2)
    raise RuntimeError('complete_preview_startup_not_observed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sdk', required=True, type=Path)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument('--prepare', action='store_true', help='Stage verified native inputs and JS only')
    modes.add_argument('--apk', type=Path, help='Inspect a previously built ARM64 Bunny Debug APK')
    parser.add_argument('--node', type=Path, help='reviewed inner node-full-icu-arm64.zip')
    parser.add_argument('--sqlite', type=Path, help='pinned better-sqlite3 archive')
    parser.add_argument('--source', type=Path, help='optional pinned Bunny upstream checkout')
    parser.add_argument('--install', action='store_true', help='install with -r and observe startup')
    parser.add_argument('--serial')
    parser.add_argument('--certificate-sha256', help='expected signing certificate for install')
    args = parser.parse_args()
    sdk = args.sdk.resolve()
    if args.install:
        if not (args.apk and args.serial and re.fullmatch('[0-9a-fA-F]{64}', args.certificate_sha256 or '')):
            parser.error('--install requires --apk, --serial and --certificate-sha256')
    elif args.serial or args.certificate_sha256:
        parser.error('device arguments require --install')
    if args.prepare:
        if not args.node or not args.sqlite:
            parser.error('--prepare requires --node and --sqlite')
        prepare(sdk, args.node.resolve(), args.sqlite.resolve(), args.source)
        return
    apk = args.apk.resolve()
    signer = verify_apk(sdk, apk)
    if args.install:
        require(signer == args.certificate_sha256.lower(), 'unexpected_signer')
        install(device(sdk, args.serial), apk)


if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit('Android verification command failed, exit ' + str(error.returncode))
    except (ValueError, RuntimeError) as error:
        sys.exit(str(error))
