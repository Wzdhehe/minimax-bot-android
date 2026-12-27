# SPDX-License-Identifier: AGPL-3.0-only
"""Additive ARM64 gates. Never generate or update trusted digests."""
import argparse
import ast
import hashlib
import json
from pathlib import Path
import re
import runpy
import sys
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
PROBE = HERE.parent / 'android-node-probe'
runner = runpy.run_path(str(PROBE / 'run-bunny-arm64-device.py'))
common, consumer, product = (runner[k] for k in ('common', 'consumer', 'product'))
require = common.require
REPO = common.REPO
PKG = runner['PACKAGE']
ABI = runner['ABI']
SYSTEM = {'libc.so', 'libm.so', 'libdl.so', 'liblog.so', 'libc++_shared.so'}


def provenance():
    record, pin = consumer.load_record(REPO)
    consumer.check_producer_inputs(REPO, record)
    require(pin['candidateOnly'] is True and pin['intl'] == 'full-icu' and
            pin['version'] == record['versions']['node'] and pin['abi'] == ABI and
            pin['ndkRevision'] == record['ndkRevision'] == consumer.NDK_REVISION, 'pin_drift')
    producer = record['producer']
    for name, expected in producer['inputs'].items():
        live = consumer.committed_bytes(REPO, name)
        archived = consumer.git(REPO, 'show', producer['commit'] + ':' + name)
        require(live == archived and hashlib.sha256(live).hexdigest() == expected, 'producer_drift')
    return record, pin


def recipes(mobile, record, pin):
    """Reproduce the reviewed ARM64 transforms, without running upstream Python."""
    require(consumer.git(mobile, 'rev-parse', 'HEAD').decode().strip() == pin['mobileCommit'],
            'wrong_mobile_head')
    gitlink = consumer.git(mobile, 'ls-tree', 'HEAD', 'node').decode().strip().split()
    require(gitlink == ['160000', 'commit', pin['nodeCommit'], 'node'], 'wrong_node_gitlink')
    build = consumer.committed_bytes(mobile, 'scripts/build.py')
    versions = consumer.committed_bytes(mobile, 'scripts/versions.py')
    require(hashlib.sha256(build).hexdigest() == pin['buildScriptSha256'], 'upstream_recipe_changed')
    require(hashlib.sha256(versions).hexdigest() == record['versionsScriptSha256'], 'versions_changed')
    producer = runpy.run_path(str(PROBE / 'build-arm64-source.py'))
    producer['check_pins']()
    shared = producer['shared']
    generated = shared.make_recipe(build.decode()).replace(
        'from mbot_full_icu_versions import dependency_versions',
        'from mbot_full_icu_versions_arm64 import dependency_versions', 1)
    reporter = shared.make_versions(versions.decode())
    for text, key in [(generated, 'modifiedRecipeSha256'), (reporter, 'modifiedVersionsScriptSha256')]:
        ast.parse(text)
        require(hashlib.sha256(text.encode()).hexdigest() == record[key], 'generated_recipe_changed')
    print('Verified mobile gitlink and both recipe transforms. Node checkout and binary not verified.')


def inspect_archive(path, record, pin):
    consumer.check_archive(path, record)
    with tempfile.TemporaryDirectory() as tmp, zipfile.ZipFile(path) as package:
        members = consumer.safe_members(package)
        consumer.check_metadata(json.loads(package.read('build-info.json')), record, pin)
        consumer.extract(package, members, Path(tmp))
        consumer.check_headers(Path(tmp) / 'node-headers', record)
        lib = Path(tmp) / 'verified-jni' / ABI / 'libnode.so'
        require(common.digest(lib) == record['librarySha256'], 'node_library_mismatch')
        return consumer.check_android_elf(lib, SYSTEM)


def check_ndk(path):
    consumer.check_ndk(path)
    revisions = re.findall(r'^Pkg\.Revision\s*=\s*(\S+)\s*$', (path / 'source.properties').read_text(), re.M)
    require(revisions == [consumer.NDK_REVISION], 'wrong_ndk_revision')


def backup_manifest(tree):
    # Check the actual service block, not attributes on an adjacent service.
    blocks = re.split(r'(?m)^\s*E: service\b', tree)[1:]
    blocks = [re.split(r'(?m)^\s*E:', b, maxsplit=1)[0] for b in blocks]
    service = r'(?:io\.github\.ccch1mneyyy\.dsh_app)?\.isolation\.SqliteBackupService'
    matches = [b for b in blocks if re.search(r'android:name(?:\([^)]*\))?="' + service + '"', b)]
    require(len(matches) == 1, 'missing_backup_service')
    processes = re.findall(r'android:process(?:\([^)]*\))?="([^"]+)"', matches[0])
    require(processes in ([':sqlite_backup'], [PKG + ':sqlite_backup']), 'backup_service_process')
    for key, value in [('exported', r'(?:false|0x0+)'), ('isolatedProcess', r'(?:true|0xffffffff)')]:
        require(re.search(r'android:' + key + r'(?:\([^)]*\))?=(?:\(type 0x12\))?' +
                          value + r'\s*$', matches[0], re.M | re.I), 'backup_service_flags')


def verify_staging(record):
    # Refuse truncated inventories and ensure staging still matches the actual
    # separately verified producer outputs, even if a stale summary was copied.
    _, _, backup = product.admitted_native_arm64(record['archiveSha256'])
    staged = runner['STAGED']
    summary = product.verify(staged, ABI, preview=True)
    prepared = product.ARM64_PREPARED
    sqlite = product.document(prepared / 'verified-assets/third_party/better-sqlite3/build-inputs.json')
    require(set(sqlite['adapters']) == {'fd_vfs.cpp', 'fd_vfs_node.cpp'}, 'missing_fd_source')
    product.matches(prepared / 'sqlite-probe/source/src/better_sqlite3.cpp', sqlite['modifiedAddonSha256'])
    inputs = runpy.run_path(str(PROBE / 'prepare-backup.py'))['REPO_INPUTS']
    require(set(backup['inputs']) == set(inputs), 'missing_backup_input')
    for key, path in inputs.items():
        require(backup['inputs'][key]['repo_path'] == path.relative_to(product.DSH).as_posix(),
                'wrong_backup_input')
    for name in ('bootstrap.cjs', 'product_entry.inc', 'synchronous_files.inc'):
        require('runtime/native-node/' + name in summary['sources'], 'missing_native_source')
    for name in product.PRODUCT_JNI:
        lib = staged / 'jniLibs' / ABI / name
        product.check_arm64_library(lib)
        if name != product.NODE_LIBRARY:
            origin = (product.PREPARED / 'verified-backup/jniLibs' if name == 'libmbot_sqlite_backup.so'
                      else prepared / 'verified-jni')
            product.matches(lib, common.digest(origin / ABI / name))
    product.matches(staged / 'assets/mbot/sqlite-wrapper.cjs', common.digest(prepared / 'sqlite-probe/wrapper.cjs'))
    product.matches(staged / 'assets/mbot/bootstrap.cjs', common.digest(product.NATIVE / 'bootstrap.cjs'))


def apk_gate(sdk, apk, mode='debug'):
    record, _ = provenance()
    verify_staging(record)
    ndk = sdk / 'ndk' / consumer.NDK_REVISION
    check_ndk(ndk)
    before = common.digest(apk)
    certificate = runner['verify_apk'](sdk, apk, mode)
    exe = '.exe' if sys.platform == 'win32' else ''
    aapt = sdk / 'build-tools/36.0.0' / ('aapt2' + exe)
    backup_manifest(common.output(aapt, 'dump', 'xmltree', apk, '--file', 'AndroidManifest.xml'))
    backup = runpy.run_path(str(PROBE / 'prepare-backup.py'))
    readelf, nm = backup['ndk_tools'](ndk)
    with tempfile.TemporaryDirectory() as tmp, zipfile.ZipFile(apk) as package:
        for name in ('libmbot_sqlite_backup.so', 'libmbot_runtime_files.so'):
            lib = Path(tmp) / name
            lib.write_bytes(package.read('lib/' + ABI + '/' + name))
            if name == 'libmbot_sqlite_backup.so':
                backup['verify_library'](lib, readelf, nm, 'AArch64')
            else:
                exports = common.output(nm, '--dynamic', '--defined-only', lib)
                require(re.search(r'\bT JNI_OnLoad$', exports, re.M), 'missing_publication_jni')
    require(common.digest(apk) == before, 'apk_changed')
    return certificate, before


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['pins', 'recipes', 'inputs', 'prepare', 'verify', 'apk'])
    parser.add_argument('--build-mode', choices=['debug', 'profile', 'release'], default='debug')
    for name in ('sdk', 'node', 'sqlite', 'source', 'apk', 'mobile'):
        parser.add_argument('--' + name, type=lambda s: Path(s).resolve())
    args = parser.parse_args()
    record, pin = provenance()
    print('producer inputs OK', record['producer']['commit'], 'HEAD', common.output('git', 'rev-parse', 'HEAD'))
    if args.mode == 'pins':
        print('Metadata only. No binary admitted.')
        return
    if args.mode == 'recipes':
        require(args.mobile, 'mobile_checkout_required')
        recipes(args.mobile, record, pin)
        return
    if args.mode in ('inputs', 'prepare'):
        require(args.sqlite and args.node, 'node_and_sqlite_required')
        sql = json.loads(consumer.committed_bytes(REPO, (PROBE / 'sqlite-runtime-pin.json').relative_to(REPO).as_posix()))
        require(common.digest(args.sqlite) == sql['sha256'], 'wrong_sqlite')
        print('Node archive', inspect_archive(args.node, record, pin))
        if args.mode == 'inputs':
            return
    require(args.sdk, 'sdk_required')
    check_ndk(args.sdk / 'ndk' / consumer.NDK_REVISION)
    if args.mode == 'apk':
        require(args.apk, 'apk_required')
        import build_mode
        cert, _ = apk_gate(args.sdk, args.apk, args.build_mode)
        build_mode.signer(args.build_mode, cert)
        build_mode.verify(args.apk, args.build_mode)
        return
    if args.mode == 'prepare':
        runner['prepare'](args.sdk, args.node, args.sqlite, args.source)
    verify_staging(record)
    print('ARM64 staging verified. APK and device outstanding.')


if __name__ == '__main__':
    main()
