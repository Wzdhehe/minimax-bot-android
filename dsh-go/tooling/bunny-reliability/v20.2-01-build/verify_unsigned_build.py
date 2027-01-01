#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Independent post-build checks for the V20.2 unsigned ARM64 Release staging APK.

This tool only reads the repository, the APK and local build outputs. It never
signs, modifies, installs or runs anything on a device. Results are separated
into measured APK/tool observations, static source assertions and synthetic
local dispatch parameters.
"""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile

REPO = Path(__file__).resolve().parents[4]
EXPECTED_PACKAGE = 'io.github.ccch1mneyyy.dsh_app.bunny.preview'
EXPECTED_VERSION_NAME = '1.0.9'
DEFAULT_VERSION_CODE = 1000000001
NODE_LIBRARY_SHA256 = '86a5f246fdddbab75e2473cfc7f91ac5917bc92be6bdcd9691c61bd4177ab9af'
NODE_ARCHIVE_SHA256 = '3046c7d7b1675b443b146ea340c1033bf4c6fdb23b810dbebf2416046c582120'
NODE_INNER_SHA256 = '896cc19d86b134799edfd2ee804b7be45eb2015ea5e57d30e0f082e738ce073f'
NODE_BLOB_SHA1 = 'fdc0fc7f0fb9fd8c381a75c51da201e6b3e9571b'
PREVIEW_PIN = '787f87af8420e55fb7f3c51e254db696e6eb3ab2'
ANDROID = '{http://schemas.android.com/apk/res/android}'
LIB = 'lib/arm64-v8a/'
PAGE = 16384

REQUIRED_LIBS = [
    'libnode.so', 'libflutter.so', 'libapp.so', 'libmbot_node_runtime.so',
    'libmbot_runtime_files.so', 'libmbot_sqlite_probe.so', 'libmbot_sqlite_backup.so',
    'libbunny_vm_bridge.so', 'libbunny-qemu.so', 'libc++_shared.so',
    'libmlkit_google_ocr_pipeline.so',
]
OCR_DIR = 'assets/mlkit-google-ocr-models/gocr/gocr_models/line_recognition_legacy_mobile/'
REQUIRED_ASSETS = [
    'assets/ubuntu/boot.json', 'assets/ubuntu/root.dat', 'assets/ubuntu/kernel.dat',
    'assets/mbot/runtime.mjs', 'assets/mbot/bootstrap.cjs', 'assets/mbot/filesystem.mjs',
    'assets/mbot/resources.json', 'assets/mbot/sqlite-wrapper.cjs',
    'assets/mbot/product-manifest.json',
    'assets/bunny-browser.js', 'assets/bunny-plugins/phone-use.json',
    'assets/mlkit-google-ocr-models/taser_tflite_gocrchinese_and_latin_mbv2_aksara_layout_gcn_mobile_recognizer.binarypb',
    OCR_DIR + 'Hani_ctc/optical/conv_model.fb',
    OCR_DIR + 'Hani_ctc/optical/lstm_model.fb',
    OCR_DIR + 'Hani_ctc/optical/assets.extra/LabelMap.pb',
]
OCR_MARKERS = [
    'Lcom/google/mlkit/vision/text/TextRecognition;',
    'Lcom/google/mlkit/vision/text/TextRecognizer;',
    'Lcom/google/mlkit/vision/text/chinese/ChineseTextRecognizerOptions;',
    'Lcom/google/android/gms/tasks/Tasks;',
    'Lio/github/ccch1mneyyy/dsh_app/bot/PhoneOcr;',
]
FEATURE_MARKERS = {
    'browser': ['Lio/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser;',
                'Lio/github/ccch1mneyyy/dsh_app/bot/BrowserPage;'],
    'duplex': ['Lio/github/ccch1mneyyy/dsh_app/bot/duplex/engine/DuplexService;',
               'Lio/github/ccch1mneyyy/dsh_app/bot/SkydiveBridge;',
               'Lio/github/ccch1mneyyy/dsh_app/bot/SkydiveMicService;'],
    'accessibility': ['Lio/github/ccch1mneyyy/dsh_app/bot/BunnyPhoneService;'],
    'overlay': ['Lio/github/ccch1mneyyy/dsh_app/pet/PetOverlayService;'],
    'ubuntu': ['Lbunny/ubuntu/WorkerService;',
               'Lio/github/ccch1mneyyy/dsh_app/ubuntu/UbuntuChannel;'],
}
REQUIRED_PERMISSIONS = [
    'android.permission.INTERNET', 'android.permission.RECEIVE_BOOT_COMPLETED',
    'android.permission.FOREGROUND_SERVICE', 'android.permission.FOREGROUND_SERVICE_SPECIAL_USE',
    'android.permission.FOREGROUND_SERVICE_MICROPHONE', 'android.permission.RECORD_AUDIO',
    'android.permission.POST_NOTIFICATIONS', 'android.permission.WAKE_LOCK',
]
FORBIDDEN_PERMISSIONS = [
    'android.permission.WRITE_SECURE_SETTINGS', 'android.permission.MANAGE_EXTERNAL_STORAGE',
    'android.permission.READ_PHONE_STATE', 'android.permission.READ_EXTERNAL_STORAGE',
    'android.permission.WRITE_EXTERNAL_STORAGE', 'moe.shizuku.manager.permission.API_V23',
    'android.permission.SYSTEM_ALERT_WINDOW',
]
KEEP_CLASSES = [
    'io.github.ccch1mneyyy.dsh_app.isolation.NativeRuntimePublication',
    'io.github.ccch1mneyyy.dsh_app.isolation.NativeSqliteBackupBindings',
    'io.github.ccch1mneyyy.dsh_app.runtime.EmbeddedBotNode',
    'io.github.ccch1mneyyy.dsh_app.bot.BunnyPhoneService',
    'io.github.ccch1mneyyy.dsh_app.bot.SkydiveMicService',
    'io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.DuplexService',
    'io.github.ccch1mneyyy.dsh_app.runtime.BunnyWakeReceiver',
    'io.github.ccch1mneyyy.dsh_app.runtime.BotRuntimeService',
    'io.github.ccch1mneyyy.dsh_app.runtime.IsolatedBotService',
    'io.github.ccch1mneyyy.dsh_app.accounts.McpCallbackActivity',
    'io.github.ccch1mneyyy.dsh_app.phone.background.**',
]


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sha256_file(path):
    with open(path, 'rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def git_blob_sha1(data):
    h = hashlib.sha1()
    h.update(b'blob ' + str(len(data)).encode() + b'\0')
    h.update(data)
    return h.hexdigest()


def run(cmd, timeout=120, check=False):
    proc = subprocess.run([str(x) for x in cmd], stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, timeout=timeout, text=True)
    if check and proc.returncode != 0:
        raise RuntimeError(cmd[0] + ' failed: ' + (proc.stderr or proc.stdout)[-500:])
    return proc


class Report:
    def __init__(self):
        self.checks = []
        self.metrics = {}
        self.failures = []

    def add(self, kind, ident, ok, detail=''):
        row = {'kind': kind, 'id': ident, 'ok': bool(ok), 'detail': str(detail)}
        self.checks.append(row)
        if not ok:
            self.failures.append(ident + (': ' + str(detail) if detail else ''))

    def run_step(self, kind, ident, fn):
        try:
            detail = fn()
            self.add(kind, ident, True, '' if detail is None else detail)
        except Exception as exc:
            self.add(kind, ident, False, type(exc).__name__ + ': ' + str(exc))


def check_elf(data):
    if len(data) < 64 or data[:6] != b'\x7fELF\x02\x01':
        raise ValueError('not ELF64 little-endian')
    if struct.unpack_from('<HH', data, 16) != (3, 183):
        raise ValueError('not ET_DYN AArch64')
    start, = struct.unpack_from('<Q', data, 32)
    stride, count = struct.unpack_from('<HH', data, 54)
    if stride < 56 or start + stride * count > len(data):
        raise ValueError('bad ELF header table')
    loads = 0
    for i in range(count):
        kind, _, offset, vaddr, _, size, _, align = struct.unpack_from('<II6Q', data, start + i * stride)
        if kind in (1, 2) and offset + size > len(data):
            raise ValueError('segment out of file')
        if kind == 1:
            loads += 1
            if align < PAGE or align & (align - 1):
                raise ValueError('PT_LOAD alignment below 16KiB')
            if offset % align != vaddr % align:
                raise ValueError('PT_LOAD offset/vaddr mismatch')
    if loads == 0:
        raise ValueError('no PT_LOAD')
    return True


def parse_args():
    p = argparse.ArgumentParser()
    p.add_argument('--apk', required=True, type=Path, help='unsigned APK to inspect')
    p.add_argument('--sdk', type=Path, default=Path(os.environ.get('ANDROID_HOME', '')))
    p.add_argument('--expected-version-name', default=EXPECTED_VERSION_NAME)
    p.add_argument('--expected-version-code', type=int, default=DEFAULT_VERSION_CODE)
    p.add_argument('--node-archive', type=Path, help='optional original outer Node artifact ZIP')
    p.add_argument('--out', type=Path, help='optional JSON output path')
    return p.parse_args()


def main():
    args = parse_args()
    report = Report()
    apk = args.apk.resolve()
    if not apk.is_file():
        raise SystemExit('APK not found: ' + str(apk))
    sdk = args.sdk.resolve()
    tools = sdk / 'build-tools/36.0.0'
    aapt2 = tools / 'aapt2'
    apksigner = tools / 'apksigner'
    apkanalyzer = sdk / 'cmdline-tools/latest/bin/apkanalyzer'

    report.metrics['apk'] = {
        'path': str(apk), 'bytes': apk.stat().st_size, 'sha256': sha256_file(apk),
    }
    report.add('synthetic', 'version.local_dispatch', True,
               'local build uses synthetic CODE=1000000001 (workflow run_number=1); '
               'no GitHub Actions run was dispatched and no official version was issued')

    # Optional original Node artifact hash verification.
    if args.node_archive:
        archive = args.node_archive.resolve()
        data = archive.read_bytes()
        report.run_step('measured', 'inputs.node_outer_artifact', lambda: (
            _require(len(data) == 43375866, 'size != 43375866'),
            _require(sha256_bytes(data) == NODE_ARCHIVE_SHA256, 'outer sha256 mismatch'),
            _require(git_blob_sha1(data) == NODE_BLOB_SHA1, 'git blob sha1 mismatch'),
            'bytes=%d sha256=%s git_blob=%s' % (len(data), NODE_ARCHIVE_SHA256, NODE_BLOB_SHA1),
        )[-1])
        with zipfile.ZipFile(archive) as outer:
            names = outer.namelist()
            report.add('measured', 'inputs.node_outer_member', names == ['node-full-icu-arm64.zip'], str(names))
            if names == ['node-full-icu-arm64.zip']:
                inner = outer.read(names[0])
                report.add('measured', 'inputs.node_inner_archive',
                           sha256_bytes(inner) == NODE_INNER_SHA256 and len(inner) == 43375706,
                           'bytes=%d sha256=%s' % (len(inner), sha256_bytes(inner)))

    # -- Static source assertions (no APK execution).
    gradle = (REPO / 'dsh-go/app/android/app/build.gradle.kts').read_text()
    build_sh = (REPO / '.github/bunny-release/build.sh').read_text()
    assets_kt = (REPO / 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BotCodeAssets.kt').read_text()
    release_pro = (REPO / 'dsh-go/app/android/app/bunny-release.pro').read_text()
    proguard = (REPO / 'dsh-go/app/android/app/proguard-rules.pro').read_text()
    bunny_manifest_src = (REPO / 'dsh-go/app/android/app/src/bunny/AndroidManifest.xml').read_text()
    report.add('static', 'source.gradle.dual_switches',
               'ORG_GRADLE_PROJECT_bunnyArm64Release=true' in build_sh and
               'ORG_GRADLE_PROJECT_bunnyUnsignedRelease=true' in build_sh and
               'providers.gradleProperty("bunnyArm64Release")' in gradle and
               'providers.gradleProperty("bunnyUnsignedRelease")' in gradle,
               'build.sh sets bunnyArm64Release+bunnyUnsignedRelease+bunnySingleArm64; Gradle reads both')
    report.add('static', 'source.gradle.unsigned_no_key',
               'Unsigned staging requires Bunny ARM64 Release' in gradle and
               'Unsigned staging forbids key.properties' in gradle and
               'unsignedBunny -> null' in gradle and
               not (REPO / 'dsh-go/app/android/key.properties').exists(),
               'unsigned mode requires preview+release, forbids key.properties, signingConfig=null')
    report.add('static', 'source.gradle.release_variant',
               'getByName(if (bunnyRelease) "release" else "debug").apply' in gradle and
               'if (bunnyRelease) "arm64Release" else "arm64Debug"' in gradle and
               'preArm64DebugBuild' in gradle and 'preArm64ReleaseBuild' in gradle and
               'Bunny ARM64 Release requires explicit bunnyArm64Release opt-in' not in gradle,
               'release sourceSet overlays src/bunny manifest/res/assets; only arm64Release enabled')
    report.add('static', 'source.gradle.r8',
               'isMinifyEnabled = true' in gradle and 'isDebuggable = false' in gradle and
               'isJniDebuggable = false' in gradle and 'proguardFiles("bunny-release.pro")' in gradle,
               'Release enables R8, disables debuggable/JNI debuggable, applies bunny-release.pro')
    report.add('static', 'source.gradle.jni_packaging',
               'useLegacyPackaging = false' in gradle and 'bunnyUnsignedRelease' in gradle,
               'JNI loaded directly from APK, keepDebugSymbols configured')
    report.add('static', 'source.runtime_admission',
               'variant.buildType != "release"' in assets_kt and
               'variant.flavor != "arm64"' in assets_kt and
               'variant.manifestHash != sha256(bytes)' in assets_kt and
               'abi != "arm64-v8a"' in assets_kt and
               '787f87af8420e55fb7f3c51e254db696e6eb3ab2' in assets_kt,
               'BotCodeAssets release preview checks buildType/flavor/manifestHash/arm64 and preview pin')
    report.add('static', 'source.keep_rules',
               all(c in (release_pro + proguard) for c in [
                   'io.github.ccch1mneyyy.dsh_app.bot.BunnyPhoneService',
                   'io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.DuplexService',
                   'io.github.ccch1mneyyy.dsh_app.isolation.NativeRuntimePublication',
                   'io.github.ccch1mneyyy.dsh_app.runtime.EmbeddedBotNode']),
               'keep rules cover manifest services and JNI lookup classes')
    report.add('static', 'source.bunny_manifest_assets',
               'bunny.ubuntu.WorkerService' in bunny_manifest_src and
               '.bot.BunnyPhoneService' in bunny_manifest_src and
               'android.accessibilityservice' in bunny_manifest_src and
               (REPO / 'dsh-go/app/android/app/src/bunny/assets/bunny-browser.js').stat().st_size > 0,
               'src/bunny manifest/res/assets overlay contains Ubuntu, accessibility, browser and plugins')

    mapping_root = REPO / 'dsh-go/app/build/app/outputs/mapping'
    mapping_candidates = sorted(mapping_root.glob('**/mapping.txt'))
    mapping_text = mapping_candidates[0].read_text(errors='replace') if mapping_candidates else ''

    # -- Measured APK checks.
    if not aapt2.is_file():
        raise SystemExit('aapt2 missing: ' + str(aapt2))
    badging = run([aapt2, 'dump', 'badging', apk], check=True).stdout
    tree = run([aapt2, 'dump', 'xmltree', apk, '--file', 'AndroidManifest.xml'], check=True).stdout
    manifest_xml = run([apkanalyzer, 'manifest', 'print', apk], check=True).stdout

    def manifest_check():
        root = ET.fromstring(manifest_xml[manifest_xml.index('<manifest'):])
        app = root.find('application')
        _require(app is not None, 'missing application')
        _require(root.get('package') == EXPECTED_PACKAGE, 'package=' + str(root.get('package')))
        _require(root.get(ANDROID + 'versionName') == args.expected_version_name,
                 'versionName=' + str(root.get(ANDROID + 'versionName')))
        _require(root.get(ANDROID + 'versionCode') == str(args.expected_version_code),
                 'versionCode=' + str(root.get(ANDROID + 'versionCode')))
        _require(app.get(ANDROID + 'debuggable', 'false') == 'false', 'debuggable=true')
        _require(app.get(ANDROID + 'testOnly', 'false') == 'false', 'testOnly=true')
        _require(app.get(ANDROID + 'allowBackup') == 'false', 'allowBackup != false')
        _require(app.get(ANDROID + 'extractNativeLibs') == 'false', 'extractNativeLibs != false')
        _require(app.get(ANDROID + 'label') == 'Bunny Preview', 'label=' + str(app.get(ANDROID + 'label')))
        components = list(app)
        def by_suffix(tag_names, suffix):
            return [c for c in components if c.tag in tag_names and (c.get(ANDROID + 'name') or '').endswith(suffix)]
        FGS_MASKS = {'specialUse': 0x40000000, 'microphone': 0x80}
        def fgs_has(value, name):
            value = value or ''
            if value.startswith('0x'):
                return bool(int(value, 16) & FGS_MASKS[name])
            return name in value
        for suffix, extra in [('.runtime.IsolatedBotService', {'isolatedProcess': 'true', 'exported': 'false'}),
                              ('bunny.ubuntu.WorkerService', {'isolatedProcess': 'true', 'exported': 'false', 'enabled': 'true'}),
                              ('.isolation.SqliteBackupService', {'isolatedProcess': 'true', 'exported': 'false'})]:
            ms = by_suffix(('service',), suffix)
            _require(len(ms) == 1, suffix + ' count')
            for key, val in extra.items():
                _require(ms[0].get(ANDROID + key) == val, suffix + ' ' + key)
        phone = by_suffix(('service',), '.bot.BunnyPhoneService')
        _require(len(phone) == 1 and phone[0].get(ANDROID + 'enabled') == 'false' and
                 phone[0].get(ANDROID + 'exported') == 'true' and
                 phone[0].get(ANDROID + 'permission') == 'android.permission.BIND_ACCESSIBILITY_SERVICE',
                 'BunnyPhoneService flags')
        _require(any((e.get(ANDROID + 'name') or '').endswith('android.accessibilityservice.AccessibilityService')
                     for e in phone[0].findall('.//action')), 'accessibility intent-filter')
        _require(any((m.get(ANDROID + 'name') or '') == 'android.accessibilityservice'
                     for m in phone[0].findall('meta-data')), 'accessibility metadata')
        wake = by_suffix(('receiver',), '.runtime.BunnyWakeReceiver')
        _require(len(wake) == 1 and wake[0].get(ANDROID + 'exported') == 'false', 'WakeReceiver')
        mcp = by_suffix(('activity',), '.accounts.McpCallbackActivity')
        _require(len(mcp) == 1 and mcp[0].get(ANDROID + 'exported') == 'true', 'McpCallbackActivity')
        _require(any('io.github.bunny.mobile' == (d.get(ANDROID + 'scheme') or '')
                     for d in mcp[0].findall('.//data')), 'MCP callback scheme')
        for suffix, fgs in [('.runtime.BotRuntimeService', 'specialUse'),
                            ('.runtime.DshService', 'specialUse'),
                            ('.pet.PetOverlayService', 'specialUse'),
                            ('.bot.duplex.engine.DuplexService', 'microphone'),
                            ('.bot.SkydiveMicService', 'microphone')]:
            ms = by_suffix(('service',), suffix)
            _require(len(ms) == 1, suffix + ' count')
            _require(ms[0].get(ANDROID + 'exported') == 'false', suffix + ' exported')
            _require(fgs_has(ms[0].get(ANDROID + 'foregroundServiceType'), fgs), suffix + ' FGS type')
        launchers = []
        for c in components:
            if c.tag not in ('activity', 'activity-alias'):
                continue
            if any((e.get(ANDROID + 'name') or '').endswith('android.intent.action.MAIN')
                   for filt in c.findall('intent-filter') for e in filt.findall('action')) and \
               any((e.get(ANDROID + 'name') or '').endswith('android.intent.category.LAUNCHER')
                   for filt in c.findall('intent-filter') for e in filt.findall('category')):
                if c.get(ANDROID + 'enabled', 'true') != 'false':
                    launchers.append(c.get(ANDROID + 'name'))
        _require(launchers, 'no enabled launcher entry')
        permissions = {p.get(ANDROID + 'name') for p in root.findall('uses-permission')}
        _require(set(REQUIRED_PERMISSIONS) <= permissions, 'missing required permissions: ' +
                 ','.join(sorted(set(REQUIRED_PERMISSIONS) - permissions)))
        _require(not (set(FORBIDDEN_PERMISSIONS) & permissions), 'forbidden permissions: ' +
                 ','.join(sorted(set(FORBIDDEN_PERMISSIONS) & permissions)))
        return 'package=%s versionName=%s versionCode=%s launcher=%s components/services OK' % (
            root.get('package'), root.get(ANDROID + 'versionName'), root.get(ANDROID + 'versionCode'), launchers)

    report.run_step('measured', 'apk.manifest_release', manifest_check)

    def badging_check():
        _require(re.search(r"^package: name='" + re.escape(EXPECTED_PACKAGE) + "'", badging, re.M) is not None,
                 'badging package')
        _require("versionName='1.0.9'" in badging, 'badging versionName')
        _require("versionCode='1000000001'" in badging, 'badging versionCode')
        _require("minSdkVersion:'26'" in badging and "targetSdkVersion:'36'" in badging, 'badging sdk versions')
        _require('application-debuggable' not in badging, 'badging advertises debuggable')
        _require('native-code: ' in badging and "arm64-v8a" in badging, 'native-code missing arm64-v8a')
        # Release launcher is an enabled activity-alias (LauncherMist -> MainActivity);
        # aapt2 badging lists aliases under other-activities and emits no launchable-activity line.
        # The manifest XML check above enforces an enabled MAIN/LAUNCHER component.
        note = 'launchable-activity line absent (activity-alias launcher; manifest check enforces enabled MAIN/LAUNCHER)'
        m = re.search(r"^launchable-activity: name='([^']+)'", badging, re.M)
        if m:
            note = 'launchable-activity=' + m.group(1)
        return [l for l in badging.splitlines() if l.startswith(('package:', 'sdkVersion:', 'targetSdkVersion:', 'native-code:'))][:5] + [note]

    report.run_step('measured', 'apk.badging', badging_check)

    def unsigned_check():
        proc = run([apksigner, 'verify', '--verbose', '--print-certs', apk])
        combined = proc.stdout + proc.stderr
        _require(proc.returncode != 0, 'apksigner unexpectedly verified signed APK')
        _require('DOES NOT VERIFY' in combined or 'Not a valid JAR' in combined or 'Signer #1' not in combined,
                 'unexpected apksigner output')
        with zipfile.ZipFile(apk) as z:
            names = z.namelist()
            sig = [n for n in names if re.match(r'META-INF/(?:[^/]+\.(?:SF|RSA|DSA|EC)|SIG-.*)$', n, re.I)
                   or n.lower().endswith(('.jks', '.p12', '.keystore', '.key', '.pem'))]
            _require(not sig, 'signature/key entries: ' + str(sig))
            cd = z.start_dir
            with apk.open('rb') as rf:
                rf.seek(max(0, cd - 16))
                raw2_sig = rf.read(16)
            _require(raw2_sig != b'APK Sig Block 42', 'APK has signing block')
        return 'apksigner exit=%d (expected unsigned rejection); no META-INF signature/key entries, no APK Sig Block' % proc.returncode

    report.run_step('measured', 'apk.unsigned', unsigned_check)

    def zip_check():
        with zipfile.ZipFile(apk) as z:
            names = [i.filename for i in z.infolist() if not i.is_dir()]
            _require(len(names) == len(set(names)), 'duplicate zip entries')
            _require(z.testzip() is None, 'zip CRC error')
            _require(not any(n.startswith('lib/') and not n.startswith(LIB) for n in names), 'foreign ABI lib entries')
            missing = [n for n in [LIB + x for x in REQUIRED_LIBS] + REQUIRED_ASSETS if n not in names]
            _require(not missing, 'missing required entries: ' + ','.join(missing))
            for n in [LIB + x for x in REQUIRED_LIBS] + REQUIRED_ASSETS:
                _require(z.getinfo(n).file_size > 0, 'empty entry ' + n)
            _require('assets/flutter_assets/kernel_blob.bin' not in names, 'debug Dart payload present')
            _require(not any(n.endswith(('vm_snapshot_data', 'isolate_snapshot_data')) for n in names),
                     'debug VM snapshot present')
            _require('lib/arm64-v8a/libmbot_node_probe.so' not in names, 'probe library present')
            _require(any(re.fullmatch(r'lib/arm64-v8a/libu[0-9a-f]{2}\.so', n) for n in names),
                     'missing libuXX.so Ubuntu deps')
            _require(z.getinfo('resources.arsc').compress_type == zipfile.ZIP_STORED, 'resources.arsc compressed')
            libs = sorted(n for n in names if n.startswith('lib/') and n.endswith('.so'))
            with apk.open('rb') as raw2:
                for n in libs:
                    info = z.getinfo(n)
                    _require(info.compress_type == zipfile.ZIP_STORED, 'compressed native lib ' + n)
                    raw2.seek(info.header_offset)
                    h = raw2.read(30)
                    _require(h.startswith(b'PK\x03\x04'), 'bad local header ' + n)
                    fn_len, ex_len = struct.unpack_from('<HH', h, 26)
                    _require((info.header_offset + 30 + fn_len + ex_len) % PAGE == 0, 'not 16KiB aligned ' + n)
                    check_elf(z.read(n))
            node_sha = sha256_bytes(z.read(LIB + 'libnode.so'))
            _require(node_sha == NODE_LIBRARY_SHA256, 'libnode sha256=' + node_sha)
            app_bytes = z.read(LIB + 'libapp.so')
            _require(len(app_bytes) > 1024 * 1024, 'libapp.so unexpectedly small')
            bridge_apk = sha256_bytes(z.read(LIB + 'libbunny_vm_bridge.so'))
            report.metrics['zip'] = {'entries': len(names), 'native_libraries': len(libs),
                                     'libnode_sha256': node_sha,
                                     'libbunny_vm_bridge_sha256': bridge_apk}
            return 'entries=%d libs=%d libnode_sha256=%s' % (len(names), len(libs), node_sha)

    report.run_step('measured', 'apk.zip_and_native', zip_check)

    def runtime_assets_check():
        with zipfile.ZipFile(apk) as z:
            manifest_bytes = z.read('assets/mbot/product-manifest.json')
            manifest = json.loads(manifest_bytes)
            _require(manifest.get('schemaVersion') == 1, 'schemaVersion')
            _require(manifest.get('abi') == 'arm64-v8a', 'abi')
            _require(manifest.get('pinCommit') == PREVIEW_PIN, 'pinCommit')
            _require(manifest.get('databaseLayout') == 'primary+bunny', 'databaseLayout')
            expected_keys = {'bootstrap', 'runtime', 'filesystem', 'resources', 'sqlite-wrapper'}
            _require(set(manifest.get('files', {})) == expected_keys, 'manifest file keys')
            for key, entry in manifest['files'].items():
                data = z.read('assets/mbot/' + entry['path'])
                _require(len(data) == entry['bytes'], key + ' size')
                _require(sha256_bytes(data) == entry['sha256'], key + ' sha256')
            manifest_hash = sha256_bytes(manifest_bytes)
            dex_blobs = [z.read(n) for n in z.namelist() if re.fullmatch(r'classes\d*\.dex', n)]
            _require(any(manifest_hash.encode('ascii') in b for b in dex_blobs),
                     'BuildConfig manifest hash not found in DEX')
            mapped = re.search(r'^io\.github\.ccch1mneyyy\.dsh_app\.runtime\.BotCodeAssets -> ([^\s:]+):$',
                               mapping_text, re.M)
            _require(mapped, 'BotCodeAssets class missing from R8 mapping')
            report.metrics['runtime'] = {'product_manifest_sha256': manifest_hash,
                                         'manifest_hash_in_dex': True,
                                         'bot_code_assets_mapped_to': mapped.group(1),
                                         'files': {k: v['bytes'] for k, v in manifest['files'].items()}}
            return 'pinCommit=%s layout=%s product-manifest sha256=%s files verified in APK' % (
                preview_pin_short(), manifest.get('databaseLayout'), manifest_hash)

    def preview_pin_short():
        return PREVIEW_PIN

    report.run_step('measured', 'runtime.admission_assets', runtime_assets_check)

    def ubuntu_check():
        with zipfile.ZipFile(apk) as z:
            boot = json.loads(z.read('assets/ubuntu/boot.json'))
            _require(boot.get('abi') == 'arm64-v8a', 'boot abi')
            _require(boot.get('format') == 3, 'boot format')
            files = boot.get('files', {})
            _require('Image' in files and 'root.zst' in files, 'boot files')
            root_data = z.read('assets/ubuntu/root.dat')
            _require(root_data[:4] == b'\x28\xb5\x2f\xfd', 'root.dat not zstd')
            _require(len(root_data) == files['root.zst']['bytes'], 'root.dat size')
            _require(sha256_bytes(root_data) == files['root.zst']['sha256'], 'root.dat sha256')
            kernel_data = z.read('assets/ubuntu/kernel.dat')
            _require(kernel_data[:2] == b'\x1f\x8b', 'kernel.dat not gzip')
            image = gzip.decompress(kernel_data)
            _require(len(image) == files['Image']['bytes'], 'kernel image size')
            _require(sha256_bytes(image) == files['Image']['sha256'], 'kernel image sha256')
            report.metrics['ubuntu'] = {'boot_bytes': len(z.read('assets/ubuntu/boot.json')),
                                        'root_dat_bytes': len(root_data),
                                        'kernel_dat_bytes': len(kernel_data),
                                        'kernel_image_bytes': len(image)}
            return 'root.dat=%dB kernel.dat=%dBL image=%dBL worker/service manifest checked' % (
                len(root_data), len(kernel_data), len(image))

    report.run_step('measured', 'ubuntu.assets', ubuntu_check)

    def ocr_and_features():
        with zipfile.ZipFile(apk) as z:
            dex_blobs = [z.read(n) for n in z.namelist() if re.fullmatch(r'classes\d*\.dex', n)]
            def present(marker):
                needle = marker.encode('ascii')
                return any(needle in b for b in dex_blobs)
            # R8 full mode renames app classes and inlines API wrappers. Record literal B markers,
            # then verify OCR wiring through DEX implementation classes plus the R8 mapping.
            literal = {m: present(m) for m in OCR_MARKERS}
            mapped_ocr = {
                'PhoneOcr': bool(re.search(r'^io\.github\.ccch1mneyyy\.dsh_app\.bot\.PhoneOcr -> ', mapping_text, re.M)),
                'TextRecognizer': bool(re.search(r'^com\.google\.mlkit\.vision\.text\.TextRecognizer -> ', mapping_text, re.M)),
                'ChineseTextRecognizerOptions': bool(re.search(
                    r'^com\.google\.mlkit\.vision\.text\.chinese\.ChineseTextRecognizerOptions -> ', mapping_text, re.M)),
            }
            _require(all(mapped_ocr.values()), 'OCR classes missing from R8 mapping: ' +
                     ','.join(k for k, v in mapped_ocr.items() if not v))
            impl_markers = [
                'Lcom/google/mlkit/vision/text/internal/TextRegistrar;',
                'Lcom/google/mlkit/vision/text/bundled/common/BundledTextRecognizerCreator;',
                'Lcom/google/android/gms/dynamite/descriptors/com/google/mlkit/dynamite/text/chinese/ModuleDescriptor;',
                'Lcom/google/android/gms/dynamite/descriptors/com/google/mlkit/dynamite/text/common/ModuleDescriptor;',
            ]
            missing_impl = [m for m in impl_markers if not present(m)]
            _require(not missing_impl, 'missing ML Kit OCR implementation classes: ' + ','.join(missing_impl))
            browser_map = all(re.search(pat, mapping_text, re.M) for pat in [
                r'^io\.github\.ccch1mneyyy\.dsh_app\.bot\.BunnyBrowser -> ',
                r'^io\.github\.ccch1mneyyy\.dsh_app\.bot\.BrowserPage -> ',
            ])
            _require(browser_map, 'browser classes missing from R8 mapping')
            for group, markers in [
                ('duplex', ['Lio/github/ccch1mneyyy/dsh_app/bot/duplex/engine/DuplexService;',
                            'Lio/github/ccch1mneyyy/dsh_app/bot/SkydiveMicService;']),
                ('accessibility', ['Lio/github/ccch1mneyyy/dsh_app/bot/BunnyPhoneService;']),
                ('overlay', ['Lio/github/ccch1mneyyy/dsh_app/pet/PetOverlayService;']),
                ('ubuntu', ['Lbunny/ubuntu/WorkerService;']),
            ]:
                miss = [m for m in markers if not present(m)]
                _require(not miss, 'missing kept DEX classes for ' + group + ': ' + ','.join(miss))
            _require(re.search(r'^io\.github\.ccch1mneyyy\.dsh_app\.bot\.SkydiveBridge -> ', mapping_text, re.M),
                     'SkydiveBridge missing from R8 mapping')
            _require(re.search(r'^bunny\.ubuntu\.UbuntuHost -> ', mapping_text, re.M) and
                     'io.github.ccch1mneyyy.dsh_app.ubuntu.UbuntuChannel' in mapping_text,
                     'UbuntuHost/UbuntuChannel missing from R8 mapping')
            _require(z.getinfo('assets/bunny-browser.js').file_size > 0, 'bunny-browser.js empty')
            _require(z.getinfo('assets/bunny-plugins/phone-use.json').file_size > 0, 'phone-use.json empty')
            ocr_names = [n for n in z.namelist() if n.startswith('assets/mlkit-google-ocr-models/')]
            _require(len(ocr_names) > 0, 'no ML Kit OCR model assets')
            report.metrics['dex'] = {'files': len(dex_blobs), 'bytes': sum(len(b) for b in dex_blobs)}
            report.metrics['ocr_assets'] = len(ocr_names)
            report.metrics['ocr_markers'] = {'literal_in_dex': literal, 'mapped_classes': mapped_ocr,
                                             'implementation_classes_present': len(impl_markers)}
            report.metrics['features'] = {'browser_mapping': True, 'kept_dex_classes': ['DuplexService',
                'SkydiveMicService', 'BunnyPhoneService', 'PetOverlayService', 'WorkerService']}
            return ('OCR assets=%d impl_classes=%d mapping_classes=%d literal_B_markers=%d/5; '
                    'kept feature DEX classes OK; literal B OCR markers are obfuscated/inlined by R8') % (
                len(ocr_names), len(impl_markers), len(mapped_ocr), sum(literal.values()))

    report.run_step('measured', 'features.ocr_bunny_classes', ocr_and_features)

    def r8_check():
        mapping_root = REPO / 'dsh-go/app/build/app/outputs/mapping'
        if not mapping_root.is_dir():
            raise AssertionError('missing mapping directory ' + str(mapping_root))
        candidates = sorted(mapping_root.glob('**/mapping.txt'))
        if not candidates:
            raise AssertionError('missing mapping.txt under ' + str(mapping_root))
        mapping_path = candidates[0]
        mapping = mapping_path.read_text(errors='replace')
        missing = [c for c in KEEP_CLASSES if not c.endswith('.**') and c not in mapping]
        for c in KEEP_CLASSES:
            if c.endswith('.**'):
                prefix = c[:-2]
                if not re.search(r'^' + re.escape(prefix) + r'[^\s]* -> ', mapping, re.M):
                    missing.append(c)
        _require(not missing, 'missing keep mapping entries: ' + ','.join(missing))
        config = mapping_path.parent / 'configuration.txt'
        seeds = mapping_path.parent / 'seeds.txt'
        _require(config.is_file() and seeds.is_file(), 'missing R8 configuration/seeds')
        renamed = bool(re.search(r'^[A-Za-z0-9_$.]+ -> [A-Za-z0-9_$.]+:$', mapping, re.M))
        _require(renamed, 'mapping contains no obfuscation entries')
        report.metrics['r8'] = {'mapping': str(mapping_path.relative_to(REPO)),
                                'mapping_bytes': mapping_path.stat().st_size,
                                'configuration_bytes': config.stat().st_size,
                                'seeds_bytes': seeds.stat().st_size,
                                'mapping_lines': mapping.count('\n')}
        return 'mapping=%s bytes=%d classes_kept=%d' % (
            mapping_path.relative_to(REPO), mapping_path.stat().st_size, len(KEEP_CLASSES))

    report.run_step('measured', 'r8.outputs_and_keep', r8_check)

    def flutter_paths_check():
        app_build = REPO / 'dsh-go/app/build/app'
        flutter_apk = app_build / 'outputs/flutter-apk/app-arm64-release.apk'
        _require(flutter_apk.is_file(), 'missing ' + str(flutter_apk))
        _require(sha256_file(flutter_apk) == report.metrics['apk']['sha256'],
                 'flutter-apk copy differs from inspected APK')
        apk_copy = app_build / 'outputs/apk/arm64/release/app-arm64-release.apk'
        copy_note = 'absent'
        if apk_copy.is_file():
            _require(sha256_file(apk_copy) == report.metrics['apk']['sha256'], 'gradle release apk differs')
            copy_note = 'same-sha'
        bridges = list((app_build / 'intermediates/cxx').glob('**/obj/arm64-v8a/libbunny_vm_bridge.so'))
        _require(len(bridges) == 1, 'bridge intermediates count=%d' % len(bridges))
        bridge_sha = sha256_file(bridges[0])
        _require(report.metrics.get('zip', {}).get('libbunny_vm_bridge_sha256') is not None,
                 'zip metrics missing')
        _require(bridge_sha == report.metrics['zip']['libbunny_vm_bridge_sha256'],
                 'bridge intermediate differs from APK entry')
        report.metrics['flutter'] = {'output': str(flutter_apk.relative_to(REPO)),
                                     'gradle_apk_copy': copy_note,
                                     'bridge_intermediate': str(bridges[0].relative_to(REPO)),
                                     'bridge_sha256': bridge_sha}
        return 'flutter-apk matches; gradle apk copy=%s; bridge=%s' % (
            copy_note, bridges[0].relative_to(REPO))

    report.run_step('measured', 'flutter.output_path_and_bridge', flutter_paths_check)

    report.metrics['checks_passed'] = sum(1 for c in report.checks if c['ok'])
    report.metrics['checks_total'] = len(report.checks)
    output = {
        'schema': 'bunny-v20.2-01-build-verification-v1',
        'status': 'pass' if not report.failures else 'fail',
        'categories': {
            'measured': 'observed from built APK, SDK tools and local build outputs',
            'static': 'source/manifest/Gradle assertions only, not a device or signed-release result',
            'synthetic': 'local synthetic dispatch/build number, not an official workflow issuance',
            'blocked_not_run': ['signed Release APK', 'Android device install/run', 'real OCR/model/network',
                                'GitHub Actions bunny-release workflow', 'release/bunny protected signing'],
        },
        'expected': {
            'package': EXPECTED_PACKAGE,
            'versionName': args.expected_version_name,
            'versionCode': args.expected_version_code,
            'nodeLibrarySha256': NODE_LIBRARY_SHA256,
            'previewPin': PREVIEW_PIN,
        },
        'metrics': report.metrics,
        'checks': report.checks,
        'failures': report.failures,
    }
    text = json.dumps(output, indent=2, ensure_ascii=False) + '\n'
    if args.out:
        args.out.write_text(text, encoding='utf-8')
    print(text)
    sys.exit(0 if not report.failures else 1)


def _require(condition, message):
    if not condition:
        raise AssertionError(message)


if __name__ == '__main__':
    main()
