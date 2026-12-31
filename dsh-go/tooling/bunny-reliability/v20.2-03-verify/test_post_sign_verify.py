# SPDX-License-Identifier: AGPL-3.0-only
"""Synthetic and differential tests for the V20.2 post-sign verifier.

All APKs, receipts and Android tools in this file are synthetic fixtures in a
temporary directory. Passing these tests is NOT evidence that a real signed
APK passed; see docs/research/v20.2-03-verify/REPORT.md for the boundary.
"""
from __future__ import annotations

import contextlib
import gzip
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

HERE = Path(__file__).resolve().parent
REPO = Path(__file__).resolve().parents[4]
C_DIR = REPO / 'dsh-go/tooling/bunny-release'
C_VERIFIER = C_DIR / 'verify_release.py'
B_RELEASE = REPO / '.github/bunny-release/release.py'
sys.path.insert(0, str(HERE))
import post_sign_verify as psv

PACKAGE = 'io.github.ccch1mneyyy.dsh_app.bunny.preview'
VERSION = '1.0.9'
VERSION_CODE = 1_000_000_018
COMMIT = 'a' * 40
CONTROLLER = 'b' * 40
CERT = '1a' * 32
PIN = '787f87af8420e55fb7f3c51e254db696e6eb3ab2'
NODE_SHA_B_PIN = '86a5f246fdddbab75e2473cfc7f91ac5917bc92be6bdcd9691c61bd4177ab9af'


def load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def make_elf(marker: bytes = b'', align: int = 16384) -> bytes:
    total = max(4096, 256 + len(marker))
    buf = bytearray(total)
    buf[:16] = b'\x7fELF\x02\x01\x01' + b'\x00' * 9
    struct.pack_into('<HHIQQQIHHHHHH', buf, 16, 3, 183, 1, 0, 64, 0, 0, 64, 56, 1, 64, 0, 0)
    struct.pack_into('<IIQQQQQQ', buf, 64, 1, 5, 0, 0, 0, len(buf), len(buf), align)
    if marker:
        buf[256:256 + len(marker)] = marker
    return bytes(buf)


def extra_field(pad: int, target: int) -> bytes:
    if pad == 0:
        return b''
    total = pad if pad >= 4 else pad + target
    return struct.pack('<HH', 0xFFFF, total - 4) + b'\x00' * (total - 4)


def write_apk(path: Path, entries) -> None:
    with path.open('wb') as raw:
        with zipfile.ZipFile(raw, 'w', compression=zipfile.ZIP_DEFLATED, allowZip64=False) as archive:
            for name, data, stored in entries:
                info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED
                info.external_attr = 0o100644 << 16
                if stored:
                    offset = raw.tell()
                    nlen = len(name.encode('utf-8'))
                    target = 16384 if name.startswith('lib/') else 4
                    need = (-(offset + 30 + nlen)) % target
                    info.extra = extra_field(need, target)
                archive.writestr(info, data)


def manifest_xml(package: str = PACKAGE, version: str = VERSION, code: int = VERSION_CODE) -> str:
    return f'''<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="{package}" android:versionCode="{code}" android:versionName="{version}">
  <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="36" />
  <uses-permission android:name="android.permission.INTERNET" />
  <uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MICROPHONE" />
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE" />
  <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
  <uses-permission android:name="android.permission.WAKE_LOCK" />
  <uses-permission android:name="android.permission.RECORD_AUDIO" />
  <application android:label="Bunny Preview" android:debuggable="false" android:testOnly="false"
      android:allowBackup="false" android:extractNativeLibs="false"
      android:networkSecurityConfig="@xml/network_security_config">
    <activity android:name=".MainActivity" android:exported="true" />
    <activity-alias android:name=".LauncherMist" android:exported="true" android:targetActivity=".MainActivity" />
    <service android:name=".bot.BunnyPhoneService" android:enabled="false" android:exported="true"
        android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE">
      <intent-filter><action android:name="android.accessibilityservice.AccessibilityService" /></intent-filter>
      <meta-data android:name="android.accessibilityservice" android:resource="@xml/bunny_phone" />
    </service>
    <service android:name=".bot.duplex.engine.DuplexService" android:exported="false"
        android:foregroundServiceType="microphone" />
    <service android:name=".bot.SkydiveMicService" android:exported="false"
        android:foregroundServiceType="microphone" />
    <service android:name=".runtime.BotRuntimeService" android:exported="false"
        android:foregroundServiceType="specialUse">
      <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
          android:value="Runs the local Bot runtime" />
    </service>
    <service android:name=".runtime.DshService" android:exported="false"
        android:foregroundServiceType="specialUse">
      <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
          android:value="Runs the local DSH server" />
    </service>
    <service android:name=".runtime.IsolatedBotService" android:exported="false"
        android:isolatedProcess="true" android:process=":mbot_runtime" />
    <service android:name=".isolation.SqliteBackupService" android:exported="false"
        android:isolatedProcess="true" android:process=":sqlite_backup" />
    <service android:name="bunny.ubuntu.WorkerService" android:exported="false"
        android:isolatedProcess="true" android:process=":ubuntu_guest" android:enabled="true" />
    <service android:name=".pet.PetOverlayService" android:exported="false"
        android:foregroundServiceType="specialUse">
      <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
          android:value="Shows the floating pet" />
    </service>
    <service android:name=".tile.NewChatTileService" android:exported="true"
        android:permission="android.permission.BIND_QUICK_SETTINGS_TILE" />
  </application>
</manifest>
'''


def signing_output(fingerprint: str = CERT, v1: bool = True, v2: bool = True, v3: bool = True,
                   dn: str = 'CN=Bunny Release, O=Test') -> str:
    return f'''Verifies
Verified using v1 scheme (JAR signing): {'true' if v1 else 'false'}
Verified using v2 scheme (APK Signature Scheme v2): {'true' if v2 else 'false'}
Verified using v3 scheme (APK Signature Scheme v3): {'true' if v3 else 'false'}
Verified using v4 scheme (APK Signature Scheme v4): false
Number of signers: 1
Signer #1 certificate DN: {dn}
Signer #1 certificate SHA-256 digest: {fingerprint}
Signer #1 certificate SHA-1 digest: 0123456789abcdef0123456789abcdef01234567
'''


def replace_entry(entries, name: str, data=None, stored=None, remove: bool = False) -> None:
    for index, (entry_name, entry_data, entry_stored) in enumerate(entries):
        if entry_name == name:
            if remove:
                del entries[index]
                return
            entries[index] = (name, entry_data if data is None else data,
                              entry_stored if stored is None else stored)
            return
    if not remove:
        entries.append((name, data, bool(stored)))


def standard_entries():
    pins, guest_sha, preinstalled = psv.ubuntu_repo_expectations(REPO)
    dex = b'dex-fixture\n' + b'\n'.join([
        b'Lcom/google/mlkit/vision/text/TextRecognition;',
        b'Lcom/google/mlkit/vision/text/TextRecognizer;',
        b'Lcom/google/mlkit/vision/text/chinese/ChineseTextRecognizerOptions;',
        b'Lcom/google/android/gms/tasks/Tasks;',
        b'Lio/github/ccch1mneyyy/dsh_app/bot/PhoneOcr;',
        b'Lio/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser;',
        b'Lio/github/ccch1mneyyy/dsh_app/bot/BrowserPage;',
        b'Lio/github/ccch1mneyyy/dsh_app/bot/duplex/engine/DuplexService;',
        b'Lio/github/ccch1mneyyy/dsh_app/bot/SkydiveBridge;',
        b'Lio/github/ccch1mneyyy/dsh_app/bot/SkydiveMicService;',
        b'Lio/github/ccch1mneyyy/dsh_app/bot/BunnyPhoneService;',
        b'Lio/github/ccch1mneyyy/dsh_app/pet/PetOverlayService;',
        b'Lbunny/ubuntu/WorkerService;',
        b'Lio/github/ccch1mneyyy/dsh_app/ubuntu/UbuntuChannel;',
    ])
    entries = [
        ('AndroidManifest.xml', b'<manifest-fixture/>', False),
        ('resources.arsc', b'\x02\x00\x0c\x00' + b'\x00' * 120, True),
        ('classes.dex', dex, False),
        ('assets/flutter_assets/AssetManifest.bin', b'fixture-manifest', False),
        ('assets/flutter_assets/NotoSans.ttf', b'font-fixture', False),
        ('lib/arm64-v8a/libflutter.so', make_elf(b'flutter-engine-fixture'), True),
        ('lib/arm64-v8a/libapp.so', make_elf(b'dart-aot-fixture'), True),
        ('lib/arm64-v8a/libnode.so', make_elf(b'node-fixture icudt78_dat'), True),
        ('lib/arm64-v8a/libc++_shared.so', make_elf(), True),
        ('lib/arm64-v8a/libmbot_sqlite_probe.so', make_elf(), True),
        ('lib/arm64-v8a/libmbot_sqlite_backup.so', make_elf(), True),
        ('lib/arm64-v8a/libmbot_node_runtime.so', make_elf(), True),
        ('lib/arm64-v8a/libmbot_runtime_files.so', make_elf(), True),
        ('lib/arm64-v8a/libbunny-qemu.so', make_elf(), True),
        ('lib/arm64-v8a/libbunny_vm_bridge.so', make_elf(), True),
        ('lib/arm64-v8a/libu2a.so', make_elf(), True),
        ('lib/arm64-v8a/libmlkit_google_ocr_pipeline.so', make_elf(), True),
    ]
    mbot = {
        'bootstrap.cjs': b'// bootstrap fixture\n',
        'runtime.mjs': b'export const runtime = "fixture";\n',
        'filesystem.mjs': b'export const filesystem = "fixture";\n',
        'resources.json': b'{"resources": []}\n',
        'sqlite-wrapper.cjs': b'// sqlite wrapper fixture\n',
    }
    for name, data in mbot.items():
        entries.append(('assets/mbot/' + name, data, False))
    product = {
        'schemaVersion': 1, 'abi': 'arm64-v8a', 'pinCommit': PIN,
        'databaseLayout': 'primary+bunny',
        'files': {
            key: {'path': name, 'bytes': len(mbot[name]),
                  'sha256': hashlib.sha256(mbot[name]).hexdigest()}
            for key, name in [
                ('bootstrap', 'bootstrap.cjs'), ('runtime', 'runtime.mjs'),
                ('filesystem', 'filesystem.mjs'), ('resources', 'resources.json'),
                ('sqlite-wrapper', 'sqlite-wrapper.cjs'),
            ]
        },
    }
    entries.append(('assets/mbot/product-manifest.json',
                    (json.dumps(product, sort_keys=True) + '\n').encode(), False))
    entries.append(('assets/mbot/THIRD-PARTY-NOTICES.txt', b'Third-party notices fixture\n', False))
    entries.append(('assets/mbot/third_party/LICENSE', b'MIT License fixture\n', False))
    entries.append(('assets/bunny-browser.js', b'/* browser fixture */\n', False))
    entries.append(('assets/bunny-plugins/phone-use.json', b'{"tools": []}\n', False))
    for name in psv.B_REQUIRED_PREVIEW:
        if name.startswith('assets/mlkit-google-ocr-models/'):
            entries.append((name, b'ocr-model-fixture ' + name.encode(), False))
    entries.append(('res/xml/bunny_phone.xml', b'<accessibility-service-fixture/>', False))
    entries.append(('res/xml/network_security_config.xml', b'<network-security-fixture/>', False))
    image = b'ARM64 Linux Image fixture' * 64
    kernel = gzip.compress(image, mtime=0)
    root = b'\x28\xb5\x2f\xfd' + b'zstd root fixture' * 16
    boot = {
        'abi': 'arm64-v8a', 'format': 3, 'guest_sha256': guest_sha,
        'build_inputs': pins,
        'preinstalled': preinstalled,
        'files': {
            'Image': {'bytes': len(image), 'sha256': hashlib.sha256(image).hexdigest()},
            'root.zst': {'bytes': len(root), 'sha256': hashlib.sha256(root).hexdigest()},
        },
    }
    entries.append(('assets/ubuntu/kernel.dat', kernel, False))
    entries.append(('assets/ubuntu/root.dat', root, False))
    entries.append(('assets/ubuntu/boot.json', (json.dumps(boot, sort_keys=True) + '\n').encode(), False))
    return entries


class Fixture:
    def __init__(self, root: Path, *, entries_edit=None, manifest_edit=None, manifest_text=None,
                 signing_text=None, signing_v1=True, signing_v2=True, signing_v3=True,
                 signing_dn='CN=Bunny Release, O=Test', signing_fingerprint=CERT,
                 signing_exit=0, manifest_exit=0, zipalign_exit=0,
                 build_info_edit=None, apk_filename=None, sums_transform=None,
                 extra_files=None, nested=False, tools=True, cert=CERT):
        self.root = root
        self.dir = Path(tempfile.mkdtemp(dir=root, prefix='post-fixture-'))
        self.sdk = self.dir / 'sdk'
        self.tools_dir = self.sdk / 'build-tools/36.0.0'
        self.cmdline = self.sdk / 'cmdline-tools/latest/bin'
        self.tools_dir.mkdir(parents=True)
        self.cmdline.mkdir(parents=True)
        entries = standard_entries()
        if entries_edit:
            entries_edit(entries)
        self.node_sha = hashlib.sha256(
            next(data for name, data, _ in entries if name == 'lib/arm64-v8a/libnode.so')).hexdigest()
        self.apk_name = apk_filename or f'Bunny-arm64-{VERSION_CODE}-{COMMIT[:12]}.apk'
        self.base_dir = self.dir / 'artifact' / ('signed' if nested else '')
        self.base_dir.mkdir(parents=True)
        self.apk = self.base_dir / self.apk_name
        write_apk(self.apk, entries)
        digest = hashlib.sha256(self.apk.read_bytes()).hexdigest()
        self.build_info = {
            'commit': COMMIT, 'controller': CONTROLLER, 'package': PACKAGE,
            'versionCode': VERSION_CODE, 'run': '1234567890', 'variant': 'arm64Release',
            'certificateSHA256': cert, 'unsignedSHA256': 'f' * 64,
            'sha256': digest, 'nodeArchiveSHA256': psv.PINNED_NODE_ARCHIVE_SHA256,
        }
        if build_info_edit:
            build_info_edit(self.build_info)
        self.build_info_path = self.base_dir / 'BUILD-INFO.json'
        self.build_info_path.write_text(json.dumps(self.build_info, indent=2) + '\n', encoding='utf-8')
        sum_lines = [
            f"{hashlib.sha256(self.apk.read_bytes()).hexdigest()}  {self.apk.name}\n",
            f"{hashlib.sha256(self.build_info_path.read_bytes()).hexdigest()}  BUILD-INFO.json\n",
        ]
        if sums_transform:
            sum_lines = sums_transform(sum_lines, self)
        self.sums_path = self.base_dir / 'SHA256SUMS.txt'
        self.sums_path.write_text(''.join(sum_lines), encoding='utf-8')
        if extra_files:
            for name, data in extra_files.items():
                (self.base_dir / name).write_bytes(data)
        manifest = manifest_text if manifest_text is not None else manifest_xml()
        if manifest_edit:
            manifest = manifest_edit(manifest)
        (self.cmdline / 'manifest.xml').write_text(manifest, encoding='utf-8')
        output = signing_text if signing_text is not None else signing_output(
            fingerprint=signing_fingerprint, v1=signing_v1, v2=signing_v2, v3=signing_v3, dn=signing_dn)
        (self.tools_dir / 'apksigner.out').write_text(output, encoding='utf-8')
        (self.tools_dir / 'apksigner.exit').write_text(str(signing_exit), encoding='utf-8')
        (self.tools_dir / 'apksigner').write_text('''#!/bin/sh
d=$(dirname "$0")
printf '%s\n' "$@" > "$d/apksigner.args"
cat "$d/apksigner.out"
exit "$(cat "$d/apksigner.exit" 2>/dev/null || echo 0)"
''')
        (self.tools_dir / 'zipalign').write_text('''#!/bin/sh
d=$(dirname "$0")
printf '%s\n' "$@" > "$d/zipalign.args"
exit "$(cat "$d/zipalign.exit" 2>/dev/null || echo 0)"
''')
        (self.tools_dir / 'zipalign.exit').write_text(str(zipalign_exit), encoding='utf-8')
        (self.cmdline / 'apkanalyzer').write_text('''#!/bin/sh
d=$(dirname "$0")
printf '%s\n' "$@" > "$d/apkanalyzer.args"
code=$(cat "$d/manifest.exit" 2>/dev/null || echo 0)
if [ "$code" != 0 ]; then
  echo "manifest failure" >&2
  exit "$code"
fi
cat "$d/manifest.xml"
''')
        (self.cmdline / 'manifest.exit').write_text(str(manifest_exit), encoding='utf-8')
        for script in (self.tools_dir / 'apksigner', self.tools_dir / 'zipalign',
                       self.cmdline / 'apkanalyzer'):
            script.chmod(0o755)
        if not tools:
            (self.tools_dir / 'apksigner').unlink()
            (self.cmdline / 'apkanalyzer').unlink()
        self.signed_arg = self.dir / 'artifact' if nested else self.base_dir
        self.report_path = self.dir / 'post-report.json'
        self.cert = cert
        self.signing_fingerprint = signing_fingerprint

    def run_ours(self, *, cert=None, sdk=None, extra=None):
        if self.report_path.exists():
            self.report_path.unlink()
        argv = ['--signed-dir', str(self.signed_arg),
                '--cert-sha256', self.cert if cert is None else cert,
                '--repo', str(REPO), '--out', str(self.report_path)]
        if sdk is not False:
            argv += ['--sdk', str(sdk or self.sdk)]
        if extra:
            argv += list(extra)
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch.object(psv, 'EXPECTED_NODE_SHA256', self.node_sha), \
                contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = psv.main(argv)
        report = json.loads(self.report_path.read_text()) if self.report_path.exists() else {}
        return code, report

    def run_c(self, expect_edit=None, required_schemes=None):
        expect_path = self.dir / 'c-expectations.json'
        digest = hashlib.sha256(self.apk.read_bytes()).hexdigest()
        expect = {
            'schemaVersion': 1,
            'applicationId': PACKAGE,
            'versionName': VERSION,
            'versionCode': VERSION_CODE,
            'sha256': digest,
            'signerSha256': self.cert,
            'requiredSigningSchemes': required_schemes or ['v2', 'v3'],
            'minSdk': 26,
            'targetSdk': 36,
            'runtime': {
                'pinCommit': PIN,
                'databaseLayout': 'primary+bunny',
                'nodeLibrarySha256': self.node_sha,
                'requireOcr': True,
                'requireUbuntu': True,
                'requireAccessibility': True,
                'requireOverlay': True,
                'requireBrowser': True,
                'requireDuplex': True,
                'overlayMode': 'accessibility',
            },
            'forbiddenPermissions': [],
            'requiredPermissions': [],
            'maxBytes': None,
        }
        if expect_edit:
            expect_edit(expect)
        expect_path.write_text(json.dumps(expect, indent=2) + '\n', encoding='utf-8')
        report_path = self.dir / 'c-report.json'
        proc = subprocess.run(
            [sys.executable, '-B', str(C_VERIFIER), '--apk', str(self.apk),
             '--expect', str(expect_path), '--sdk', str(self.sdk), '--out', str(report_path)],
            capture_output=True, text=True)
        report = json.loads(report_path.read_text()) if report_path.exists() else {}
        return proc.returncode, report


class PostSignTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)

    def fixture(self, **kwargs):
        return Fixture(self.root, **kwargs)

    def failure_codes(self, report):
        return [failure['code'] for failure in report.get('failures', [])]

    def assert_fail(self, report, code):
        self.assertIn(code, self.failure_codes(report), report.get('failures'))
        self.assertFalse(report.get('passed'))

    def test_constants_match_real_a_b_conventions(self):
        b = load_module('b_policy_release_constants', B_RELEASE)
        self.assertEqual(set(psv.B_REQUIRED_PREVIEW), set(b.REQUIRED))
        self.assertEqual(psv.EXPECTED_NODE_SHA256, b.NODE)
        self.assertEqual(psv.PINNED_NODE_ARCHIVE_SHA256, b.ARCHIVE)
        self.assertEqual(psv.OLD_DEBUG_CERT_SHA256, b.OLD_CERT)
        self.assertEqual(psv.EXPECTED_RUNTIME_PIN, '787f87af8420e55fb7f3c51e254db696e6eb3ab2')
        self.assertEqual(psv.EXPECTED_DATABASE_LAYOUT, 'primary+bunny')
        self.assertEqual(psv.EXPECTED_APPLICATION_ID, 'io.github.ccch1mneyyy.dsh_app.bunny.preview')
        self.assertEqual(psv.EXPECTED_VERSION_NAME, '1.0.9')
        gradle = (REPO / 'dsh-go/app/android/app/build.gradle.kts').read_text(encoding='utf-8')
        for token in ('enableV1Signing = true', 'enableV2Signing = true', 'enableV3Signing = true',
                      'bunnyPreview) "io.github.ccch1mneyyy.dsh_app.bunny.preview"'):
            self.assertIn(token, gradle)
        b_source = B_RELEASE.read_text(encoding='utf-8')
        self.assertIn("'--min-sdk-version', '23'", b_source)
        self.assertIn('for i in (1, 2, 3)', b_source)

    def test_synthetic_positive_passes_and_tools_receive_real_convention_args(self):
        fx = self.fixture()
        before = hashlib.sha256(fx.apk.read_bytes()).hexdigest()
        code, report = fx.run_ours()
        self.assertEqual(code, 0, report.get('failures'))
        self.assertTrue(report['passed'])
        self.assertEqual(report['failures'], [])
        self.assertEqual(report['metrics']['apk']['sha256'], before)
        self.assertEqual(hashlib.sha256(fx.apk.read_bytes()).hexdigest(), before)
        apksigner_args = (fx.tools_dir / 'apksigner.args').read_text().split()
        for token in ('verify', '--min-sdk-version', '23', '--verbose', '--print-certs'):
            self.assertIn(token, apksigner_args)
        self.assertLess(apksigner_args.index('--min-sdk-version'), apksigner_args.index('--print-certs'))
        self.assertEqual((fx.tools_dir / 'zipalign.args').read_text().split(),
                         ['-c', '-P', '16', '4', str(fx.apk)])
        self.assertIn('manifest', (fx.cmdline / 'apkanalyzer.args').read_text().split())
        self.assertIn('print', (fx.cmdline / 'apkanalyzer.args').read_text().split())
        self.assertEqual(report['pins']['signingSchemes'], ['v1', 'v2', 'v3'])
        self.assertEqual(report['pins']['minSdkForSchemeCheck'], 23)
        ids = {c['id'] for c in report['checks']}
        for required in ('receipt.build_info', 'receipt.filename', 'receipt.sha256sums',
                         'payload.preview_required', 'native.node', 'runtime.assets',
                         'ubuntu.assets', 'signature.schemes', 'zip.zipalign',
                         'manifest.permissions', 'manifest.accessibility_service',
                         'manifest.ubuntu_worker', 'apk.unchanged'):
            self.assertIn(required, ids)
        c_code, c_report = fx.run_c()
        self.assertEqual(c_code, 0, c_report.get('failures'))

    def test_synthetic_nested_signed_artifact_directory_is_accepted(self):
        fx = self.fixture(nested=True)
        code, report = fx.run_ours()
        self.assertEqual(code, 0, report.get('failures'))

    def test_differential_c_gaps_are_rejected_by_independent_gate(self):
        cases = [
            ('missing_ocr_pipeline_lib', lambda fx: replace_entry(
                fx.entries, 'lib/arm64-v8a/libmlkit_google_ocr_pipeline.so', remove=True)),
            ('missing_ocr_model_asset', lambda fx: replace_entry(
                fx.entries, 'assets/mlkit-google-ocr-models/taser_tflite_gocrchinese_and_latin_mbv2_aksara_layout_gcn_mobile_recognizer.binarypb',
                remove=True)),
            ('missing_phone_use_asset', lambda fx: replace_entry(
                fx.entries, 'assets/bunny-plugins/phone-use.json', remove=True)),
        ]
        for label, edit in cases:
            with self.subTest(label=label):
                def entries_edit(entries, edit=edit):
                    edit(type('E', (), {'entries': entries})())
                fx = self.fixture(entries_edit=entries_edit)
                ours_code, ours = fx.run_ours()
                self.assertEqual(ours_code, 1)
                self.assert_fail(ours, 'missing_preview_payload')
                c_code, c_report = fx.run_c()
                self.assertEqual(c_code, 0, f'expected C tool gap for {label}: {c_report.get("failures")}')
                self.assertTrue(c_report['passed'])

    def test_differential_v1_scheme_and_apksigner_min_sdk(self):
        fx = self.fixture(signing_v1=False)
        ours_code, ours = fx.run_ours()
        self.assertEqual(ours_code, 1)
        self.assert_fail(ours, 'missing_signing_scheme')
        self.assertEqual(ours['metrics']['signing']['args'][:3], ['verify', '--min-sdk-version', '23'])
        c_code, c_report = fx.run_c(required_schemes=['v2', 'v3'])
        self.assertEqual(c_code, 0, c_report.get('failures'))
        c_args = (fx.tools_dir / 'apksigner.args').read_text().split()
        self.assertNotIn('--min-sdk-version', c_args)

    def test_differential_exact_permission_vs_c_short_name(self):
        fx = self.fixture(manifest_edit=lambda text: text.replace(
            'android:name="android.permission.INTERNET"', 'android:name="com.example.fake.INTERNET"'))
        ours_code, ours = fx.run_ours()
        self.assertEqual(ours_code, 1)
        self.assert_fail(ours, 'missing_permission')
        c_code, c_report = fx.run_c()
        self.assertEqual(c_code, 0, c_report.get('failures'))

    def test_differential_stale_ubuntu_build_inputs(self):
        def stale_boot(entries):
            boot_item = next((i for i, e in enumerate(entries) if e[0] == 'assets/ubuntu/boot.json'))
            boot = json.loads(entries[boot_item][1])
            boot['build_inputs'] = {key: '0' * 64 for key in boot['build_inputs']}
            entries[boot_item] = ('assets/ubuntu/boot.json',
                                  (json.dumps(boot, sort_keys=True) + '\n').encode(), False)
        fx = self.fixture(entries_edit=stale_boot)
        ours_code, ours = fx.run_ours()
        self.assertEqual(ours_code, 1)
        self.assert_fail(ours, 'ubuntu_boot_pins_mismatch')
        c_code, c_report = fx.run_c()
        self.assertEqual(c_code, 0, c_report.get('failures'))

    def test_differential_legacy_version_code_and_manifest_receipt(self):
        fx = self.fixture(manifest_edit=lambda text: text.replace(
            f'android:versionCode="{VERSION_CODE}"', 'android:versionCode="101010200"'))
        ours_code, ours = fx.run_ours()
        self.assertEqual(ours_code, 1)
        self.assert_fail(ours, 'wrong_version_code')
        c_code, c_report = fx.run_c(expect_edit=lambda e: (e.pop('versionCode'), e.update(minVersionCode=12262101)))
        self.assertEqual(c_code, 0, c_report.get('failures'))

    def test_differential_package_not_pinned_to_preview_in_c(self):
        other = 'io.github.ccch1mneyyy.dsh_app.mbot'
        fx = self.fixture(
            manifest_text=manifest_xml(package=other),
            build_info_edit=lambda info: info.update(package=other))
        ours_code, ours = fx.run_ours()
        self.assertEqual(ours_code, 1)
        self.assertTrue(any(code in ('wrong_package', 'build_info_version_code_invalid')
                            for code in self.failure_codes(ours)))
        c_code, c_report = fx.run_c(expect_edit=lambda e: e.update(applicationId=other))
        self.assertEqual(c_code, 0, c_report.get('failures'))

    def test_receipt_and_certificate_failures(self):
        fx = self.fixture(signing_text=signing_output(fingerprint='2' * 32))
        code, report = fx.run_ours()
        self.assertEqual(code, 1)
        self.assert_fail(report, 'signer_fingerprint_mismatch')
        fx = self.fixture(signing_dn='CN=Android Debug, O=Android, C=US')
        self.assert_fail(fx.run_ours()[1], 'debug_signing_certificate')
        fx = self.fixture(signing_fingerprint=psv.OLD_DEBUG_CERT_SHA256,
                          build_info_edit=lambda info: info.update(certificateSHA256=psv.OLD_DEBUG_CERT_SHA256))
        code, report = fx.run_ours(cert=psv.OLD_DEBUG_CERT_SHA256)
        self.assertEqual(code, 1)
        self.assert_fail(report, 'old_debug_certificate_forbidden')
        fx = self.fixture(build_info_edit=lambda info: info.update(sha256='0' * 64))
        self.assert_fail(fx.run_ours()[1], 'apk_sha256_mismatch')
        fx = self.fixture(sums_transform=lambda lines, f: [lines[0], '0' * 64 + '  BUILD-INFO.json\n'])
        self.assert_fail(fx.run_ours()[1], 'sha256sums_mismatch')
        fx = self.fixture(build_info_edit=lambda info: info.update(nodeArchiveSHA256='0' * 64))
        self.assert_fail(fx.run_ours()[1], 'node_archive_digest_mismatch')
        fx = self.fixture(build_info_edit=lambda info: info.update(variant='arm64Debug'))
        self.assert_fail(fx.run_ours()[1], 'build_info_invalid')
        fx = self.fixture(build_info_edit=lambda info: info.update(versionCode=101010200))
        self.assert_fail(fx.run_ours()[1], 'build_info_version_code_invalid')
        fx = self.fixture(apk_filename='Bunny-arm64-1-tampered.apk')
        self.assert_fail(fx.run_ours()[1], 'wrong_artifact_name')
        fx = self.fixture(signing_v2=False)
        self.assert_fail(fx.run_ours()[1], 'missing_signing_scheme')
        fx = self.fixture(signing_exit=1, signing_text='DOES NOT VERIFY\n')
        self.assert_fail(fx.run_ours()[1], 'apk_signature_invalid')
        fx = self.fixture(signing_text=signing_output(fingerprint=CERT).replace('Number of signers: 1',
                                                                               'Number of signers: 2'))
        self.assert_fail(fx.run_ours()[1], 'signer_count_invalid')
        fx = self.fixture(zipalign_exit=1)
        self.assert_fail(fx.run_ours()[1], 'zipalign_check_failed')
        fx = self.fixture(tools=False)
        code, report = fx.run_ours()
        self.assertEqual(code, 2)
        self.assertEqual(report['error']['code'], 'missing_android_tool')
        fx = self.fixture()
        code, report = fx.run_ours(cert='bad')
        self.assertEqual(code, 2)
        self.assertEqual(report['error']['code'], 'invalid_cert_sha256')
        extra = self.fixture(extra_files={'extra.txt': b'x'})
        code, report = extra.run_ours()
        self.assertEqual(code, 2)
        self.assertEqual(report['error']['code'], 'signed_dir_layout_invalid')

    def test_payload_manifest_and_receipt_mutations(self):
        cases = [
            ('missing_ocr_native', lambda fx: replace_entry(
                fx.entries, 'lib/arm64-v8a/libmlkit_google_ocr_pipeline.so', remove=True),
             'missing_preview_payload'),
            ('missing_phone_use', lambda fx: replace_entry(
                fx.entries, 'assets/bunny-plugins/phone-use.json', remove=True),
             'missing_preview_payload'),
            ('empty_ocr_model', lambda fx: replace_entry(
                fx.entries, 'assets/mlkit-google-ocr-models/taser_tflite_gocrchinese_and_latin_mbv2_aksara_layout_gcn_mobile_recognizer.binarypb',
                data=b''), 'empty_preview_payload'),
            ('missing_node_icu', lambda fx: replace_entry(
                fx.entries, 'lib/arm64-v8a/libnode.so', data=make_elf(b'no icu')), 'node_icu_missing'),
            ('kernel_blob', lambda fx: fx.entries.append(
                ('assets/flutter_assets/kernel_blob.bin', b'debug dart', False)),
             'debug_dart_payload_present'),
            ('ubuntu_root_magic', lambda fx: replace_entry(
                fx.entries, 'assets/ubuntu/root.dat',
                data=b'not-zstd' + b'x' * (len(next(d for n, d, _ in fx.entries
                                                    if n == 'assets/ubuntu/root.dat')) - 8)),
             'ubuntu_root_not_zstd'),
        ]
        for label, edit, expected_code in cases:
            with self.subTest(label=label):
                fx = self.fixture(entries_edit=lambda entries, edit=edit: edit(type('E', (), {'entries': entries})()))
                code, report = fx.run_ours()
                self.assertEqual(code, 1)
                self.assert_fail(report, expected_code)

        manifest_cases = [
            ('wrong_package', lambda t: t.replace('package="' + PACKAGE + '"', 'package="bad.package"'),
             'wrong_package'),
            ('debuggable', lambda t: t.replace('android:debuggable="false"', 'android:debuggable="true"'),
             'debuggable_manifest'),
            ('allow_backup', lambda t: t.replace('android:allowBackup="false"', 'android:allowBackup="true"'),
             'allow_backup_not_false'),
            ('missing_permission', lambda t: t.replace(
                '<uses-permission android:name="android.permission.INTERNET" />', ''),
             'missing_permission'),
            ('permission_spoof', lambda t: t.replace(
                'android:name="android.permission.INTERNET"', 'android:name="com.example.fake.INTERNET"'),
             'missing_permission'),
            ('system_alert_window', lambda t: t.replace(
                '<uses-permission android:name="android.permission.RECORD_AUDIO" />',
                '<uses-permission android:name="android.permission.RECORD_AUDIO" />\n'
                '  <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />'),
             'forbidden_permission'),
            ('accessibility_enabled', lambda t: t.replace(
                'android:enabled="false" android:exported="true"', 'android:enabled="true" android:exported="true"'),
             'accessibility_service_not_opt_in'),
            ('worker_process', lambda t: t.replace('android:process=":ubuntu_guest"', 'android:process=":wrong"'),
             'ubuntu_worker_config'),
            ('version_major', lambda t: t.replace(
                'android:versionName="' + VERSION + '"',
                'android:versionName="' + VERSION + '" android:versionCodeMajor="1"'),
             'version_code_major_nonzero'),
            ('split_apk', lambda t: t.replace('<manifest ', '<manifest split="config.arm64" '),
             'split_apk_forbidden'),
        ]
        for label, edit, expected_code in manifest_cases:
            with self.subTest(label=label):
                fx = self.fixture(manifest_edit=edit)
                code, report = fx.run_ours()
                self.assertEqual(code, 1)
                self.assert_fail(report, expected_code)


if __name__ == '__main__':
    unittest.main()
