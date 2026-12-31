# SPDX-License-Identifier: AGPL-3.0-only
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
sys.path.insert(0, str(HERE))
import verify_release as vr
import audit_release_surfaces as ar

PACKAGE = 'io.github.ccch1mneyyy.dsh_app.bunny.preview'
VERSION = '1.0.9'
VERSION_CODE = 101010200
CERT = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'
PIN = '787f87af8420e55fb7f3c51e254db696e6eb3ab2'
NODE_SHA = '86a5f246fdddbab75e2473cfc7f91ac5917bc92be6bdcd9691c61bd4177ab9af'


def make_elf(marker=b'', align=16384):
    total = max(4096, 256 + len(marker))
    buf = bytearray(total)
    buf[:16] = b'\x7fELF\x02\x01\x01' + b'\x00' * 9
    struct.pack_into('<HHIQQQIHHHHHH', buf, 16, 3, 183, 1, 0, 64, 0, 0, 64, 56, 1, 64, 0, 0)
    struct.pack_into('<IIQQQQQQ', buf, 64, 1, 5, 0, 0, 0, len(buf), len(buf), align)
    if marker:
        buf[256:256 + len(marker)] = marker
    return bytes(buf)


def extra_field(pad, target):
    if pad == 0:
        return b''
    total = pad if pad >= 4 else pad + target
    return struct.pack('<HH', 0xFFFF, total - 4) + b'\x00' * (total - 4)


def write_apk(path, entries):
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


def manifest_xml(package=PACKAGE, version=VERSION, code=VERSION_CODE):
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


def default_signing_output(fingerprint=CERT, v1=False, v2=True, v3=True, dn='CN=Bunny Release, O=Test', exit_code=0):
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


def standard_entries():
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
    entries.append(('res/xml/bunny_phone.xml', b'<accessibility-service-fixture/>', False))
    entries.append(('res/xml/network_security_config.xml', b'<network-security-fixture/>', False))
    image = b'ARM64 Linux Image fixture' * 64
    kernel = gzip.compress(image, mtime=0)
    root = b'\x28\xb5\x2f\xfd' + b'zstd root fixture' * 16
    boot = {
        'abi': 'arm64-v8a', 'format': 3, 'guest_sha256': 'c' * 64,
        'build_inputs': {'wheels.json': 'd' * 64},
        'preinstalled': ['demo==1.0'],
        'files': {
            'Image': {'bytes': len(image), 'sha256': hashlib.sha256(image).hexdigest()},
            'root.zst': {'bytes': len(root), 'sha256': hashlib.sha256(root).hexdigest()},
        },
    }
    entries.append(('assets/ubuntu/kernel.dat', kernel, False))
    entries.append(('assets/ubuntu/root.dat', root, False))
    entries.append(('assets/ubuntu/boot.json', (json.dumps(boot, sort_keys=True) + '\n').encode(), False))
    return entries


def replace_entry(entries, name, data=None, stored=None, remove=False):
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


class Fixture:
    def __init__(self, root: Path, *, entries_edit=None, expect_edit=None, manifest_edit=None,
                 signing_output=None, signing_exit=0, manifest_text=None, manifest_exit=0,
                 sha256_value='default', node_sha_value=None, tools=True):
        self.root = root
        self.dir = Path(tempfile.mkdtemp(dir=root, prefix='fixture-'))
        self.apk = self.dir / 'release.apk'
        self.expect_file = self.dir / 'expectations.json'
        self.report_file = self.dir / 'verification.json'
        self.sdk = self.dir / 'sdk'
        self.tools_dir = self.sdk / 'build-tools/36.0.0'
        self.cmdline = self.sdk / 'cmdline-tools/latest/bin'
        self.tools_dir.mkdir(parents=True)
        self.cmdline.mkdir(parents=True)
        entries = standard_entries()
        if entries_edit:
            entries_edit(entries)
        write_apk(self.apk, entries)
        node = next((data for name, data, _ in entries if name == 'lib/arm64-v8a/libnode.so'), b'')
        node_sha = node_sha_value if node_sha_value is not None else hashlib.sha256(node).hexdigest()
        digest = hashlib.sha256(self.apk.read_bytes()).hexdigest()
        if sha256_value == 'default':
            sha256_value = digest
        expect = {
            'schemaVersion': 1,
            'applicationId': PACKAGE,
            'versionName': VERSION,
            'minVersionCode': 12262101,
            'sha256': sha256_value,
            'signerSha256': CERT,
            'requiredSigningSchemes': ['v2', 'v3'],
            'minSdk': 26,
            'targetSdk': 36,
            'runtime': {
                'pinCommit': PIN,
                'databaseLayout': 'primary+bunny',
                'nodeLibrarySha256': node_sha,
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
        self.expect_file.write_text(json.dumps(expect, indent=2) + '\n', encoding='utf-8')
        self.expect = expect
        manifest = manifest_text if manifest_text is not None else manifest_xml()
        if manifest_edit:
            manifest = manifest_edit(manifest)
        (self.cmdline / 'manifest.xml').write_text(manifest, encoding='utf-8')
        signing = signing_output if signing_output is not None else default_signing_output()
        (self.tools_dir / 'apksigner.out').write_text(signing, encoding='utf-8')
        (self.tools_dir / 'apksigner.exit').write_text(str(signing_exit), encoding='utf-8')
        (self.tools_dir / 'apksigner').write_text('''#!/bin/sh
d=$(dirname "$0")
printf '%s\n' "$@" > "$d/apksigner.args"
cat "$d/apksigner.out"
exit "$(cat "$d/apksigner.exit" 2>/dev/null || echo 0)"
''')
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
        for script in (self.tools_dir / 'apksigner', self.cmdline / 'apkanalyzer'):
            script.chmod(0o755)
        if not tools:
            (self.tools_dir / 'apksigner').unlink()
            (self.cmdline / 'apkanalyzer').unlink()
        self.empty_sdk = self.dir / 'empty-sdk'
        self.out_dir = self.dir / 'report'
        self.out_dir.mkdir()

    def run(self, extra=None, sdk=None):
        if self.report_file.exists():
            self.report_file.unlink()
        cmd = [sys.executable, '-B', str(HERE / 'verify_release.py'), '--apk', str(self.apk),
               '--expect', str(self.expect_file), '--out', str(self.report_file)]
        if sdk is not False:
            cmd += ['--sdk', str(sdk or self.sdk)]
        if extra:
            cmd += list(extra)
        proc = subprocess.run(cmd, capture_output=True, text=True)
        report = json.loads(self.report_file.read_text()) if self.report_file.exists() else {}
        return proc, report


class ReleaseVerifierTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def fixture(self, **kwargs):
        return Fixture(self.root, **kwargs)

    def assert_failure(self, report, code):
        codes = [failure['code'] for failure in report.get('failures', [])]
        self.assertIn(code, codes, f'expected {code} in {codes}')
        self.assertFalse(report.get('passed'))

    def test_valid_synthetic_release_passes(self):
        fixture = self.fixture()
        proc, report = fixture.run(extra=['--json'])
        self.assertEqual(proc.returncode, 0, proc.stderr + proc.stderr)
        self.assertTrue(report['passed'])
        self.assertEqual(report['metrics']['apk']['sha256'], hashlib.sha256(fixture.apk.read_bytes()).hexdigest())
        ids = {check['id'] for check in report['checks']}
        for expected_id in ('zip.integrity', 'zip.abi', 'zip.storage_alignment', 'flutter.aot',
                            'native.elf', 'native.node', 'runtime.assets', 'ubuntu.assets',
                            'features.classes', 'signature.fingerprint', 'manifest.debuggable',
                            'manifest.accessibility_service', 'manifest.foreground_services',
                            'manifest.duplex_services', 'manifest.overlay_service'):
            self.assertIn(expected_id, ids)
        self.assertIn('Flutter Engine', report['metrics']['inventory']['categoriesPackedBytes'])
        self.assertIn('verify', (fixture.tools_dir / 'apksigner.args').read_text().split())
        self.assertIn('--print-certs', (fixture.tools_dir / 'apksigner.args').read_text().split())
        self.assertIn('manifest', (fixture.cmdline / 'apkanalyzer.args').read_text().split())
        self.assertIn('print', (fixture.cmdline / 'apkanalyzer.args').read_text().split())

    def test_missing_or_invalid_expectations_and_tools_fail_closed(self):
        fixture = self.fixture(expect_edit=lambda e: e.pop('signerSha256'))
        proc, report = fixture.run()
        self.assertEqual(proc.returncode, 2)
        self.assertEqual(report['error']['code'], 'invalid_expectations')
        fixture = self.fixture(tools=False)
        proc, report = fixture.run()
        self.assertEqual(proc.returncode, 2)
        self.assertEqual(report['error']['code'], 'missing_android_tool')

    def test_sha256_mismatch_and_explicit_pin(self):
        fixture = self.fixture(sha256_value='0' * 64)
        proc, report = fixture.run()
        self.assertEqual(proc.returncode, 1)
        self.assert_failure(report, 'apk_sha256_mismatch')
        fixture = self.fixture(expect_edit=lambda e: e.update(sha256=None))
        proc, report = fixture.run(extra=['--expected-sha256', '0' * 64])
        self.assertEqual(proc.returncode, 1)
        self.assert_failure(report, 'apk_sha256_mismatch')
        fixture = self.fixture()
        proc, report = fixture.run(extra=['--expected-sha256', '0' * 64])
        self.assertEqual(proc.returncode, 2)
        self.assertEqual(report['error']['code'], 'conflicting_sha256')

    def test_debuggable_testonly_and_packaging_flags(self):
        for old, new, code in [
            ('android:debuggable="false"', 'android:debuggable="true"', 'debuggable_manifest'),
            ('android:testOnly="false"', 'android:testOnly="true"', 'test_only_manifest'),
            ('android:extractNativeLibs="false"', 'android:extractNativeLibs="true"', 'extract_native_libs_not_false'),
            ('android:allowBackup="false"', 'android:allowBackup="true"', 'allow_backup_not_false'),
        ]:
            fixture = self.fixture(manifest_edit=lambda text, old=old, new=new: text.replace(old, new))
            proc, report = fixture.run()
            self.assertEqual(proc.returncode, 1)
            self.assert_failure(report, code)

    def test_identity_versions_and_sdk(self):
        fixture = self.fixture(manifest_edit=lambda text: text.replace('package="' + PACKAGE + '"', 'package="bad.package"'))
        self.assert_failure(fixture.run()[1], 'wrong_package')
        fixture = self.fixture(manifest_edit=lambda text: text.replace('android:versionName="' + VERSION + '"', 'android:versionName="9.9.9"'))
        self.assert_failure(fixture.run()[1], 'wrong_version_name')
        fixture = self.fixture(manifest_edit=lambda text: text.replace('android:versionCode="' + str(VERSION_CODE) + '"', 'android:versionCode="12262100"'))
        self.assert_failure(fixture.run()[1], 'wrong_version_code')
        fixture = self.fixture(manifest_edit=lambda text: text.replace('android:minSdkVersion="26"', 'android:minSdkVersion="21"'))
        self.assert_failure(fixture.run()[1], 'sdk_version_mismatch')

    def test_signature_failures(self):
        fixture = self.fixture(expect_edit=lambda e: e.update(signerSha256='b' * 64))
        self.assert_failure(fixture.run()[1], 'signer_fingerprint_mismatch')
        fixture = self.fixture(signing_output=default_signing_output(dn='CN=Android Debug, O=Android, C=US'))
        self.assert_failure(fixture.run()[1], 'debug_signing_certificate')
        fixture = self.fixture(signing_output=default_signing_output(v2=False))
        self.assert_failure(fixture.run()[1], 'missing_signing_scheme')
        fixture = self.fixture(signing_output='DOES NOT VERIFY\n', signing_exit=1)
        self.assert_failure(fixture.run()[1], 'apk_signature_invalid')

    def test_flutter_aot_and_abi_failures(self):
        fixture = self.fixture(entries_edit=lambda entries: replace_entry(entries, 'lib/arm64-v8a/libapp.so', remove=True))
        self.assert_failure(fixture.run()[1], 'missing_flutter_aot')
        fixture = self.fixture(entries_edit=lambda entries: entries.append(
            ('assets/flutter_assets/kernel_blob.bin', b'debug dart', False)))
        self.assert_failure(fixture.run()[1], 'debug_dart_payload_present')
        fixture = self.fixture(entries_edit=lambda entries: entries.append(
            ('lib/x86/libx.so', make_elf(), True)))
        self.assert_failure(fixture.run()[1], 'foreign_abi')
        fixture = self.fixture(entries_edit=lambda entries: replace_entry(
            entries, 'lib/arm64-v8a/libflutter.so', data=make_elf(align=4096)))
        self.assert_failure(fixture.run()[1], 'elf_alignment')
        fixture = self.fixture(entries_edit=lambda entries: replace_entry(
            entries, 'lib/arm64-v8a/libflutter.so', stored=False))
        self.assert_failure(fixture.run()[1], 'compressed_native_library')

    def test_native_node_and_ubuntu_libraries(self):
        fixture = self.fixture(entries_edit=lambda entries: replace_entry(
            entries, 'lib/arm64-v8a/libbunny-qemu.so', remove=True))
        self.assert_failure(fixture.run()[1], 'missing_ubuntu_native_library')
        fixture = self.fixture(expect_edit=lambda e: e['runtime'].update(nodeLibrarySha256='e' * 64))
        self.assert_failure(fixture.run()[1], 'node_library_digest_mismatch')
        fixture = self.fixture(entries_edit=lambda entries: replace_entry(
            entries, 'lib/arm64-v8a/libnode.so', data=make_elf(b'node fixture without icu')))
        self.assert_failure(fixture.run()[1], 'node_icu_missing')

    def test_runtime_assets_and_pin(self):
        fixture = self.fixture(expect_edit=lambda e: e['runtime'].update(pinCommit='f' * 40))
        self.assert_failure(fixture.run()[1], 'runtime_pin_mismatch')
        fixture = self.fixture(expect_edit=lambda e: e['runtime'].update(databaseLayout='primary'))
        self.assert_failure(fixture.run()[1], 'runtime_layout_mismatch')
        def tamper_runtime(entries):
            original = next(d for n, d, _ in entries if n == 'assets/mbot/runtime.mjs')
            replace_entry(entries, 'assets/mbot/runtime.mjs', data=b'X' * len(original))
        fixture = self.fixture(entries_edit=tamper_runtime)
        self.assert_failure(fixture.run()[1], 'runtime_asset_hash_mismatch')
        fixture = self.fixture(entries_edit=lambda entries: replace_entry(
            entries, 'assets/mbot/THIRD-PARTY-NOTICES.txt', remove=True))
        self.assert_failure(fixture.run()[1], 'missing_legal_assets')

    def test_ubuntu_asset_failures(self):
        fixture = self.fixture(entries_edit=lambda entries: replace_entry(entries, 'assets/ubuntu/root.dat', remove=True))
        self.assert_failure(fixture.run()[1], 'ubuntu_assets_invalid')
        def tamper_root_magic(entries):
            original = next(d for n, d, _ in entries if n == 'assets/ubuntu/root.dat')
            replace_entry(entries, 'assets/ubuntu/root.dat', data=b'not-zstd' + b'x' * (len(original) - 8))
        fixture = self.fixture(entries_edit=tamper_root_magic)
        self.assert_failure(fixture.run()[1], 'ubuntu_root_not_zstd')
        def tamper_kernel_magic(entries):
            original = next(d for n, d, _ in entries if n == 'assets/ubuntu/kernel.dat')
            replace_entry(entries, 'assets/ubuntu/kernel.dat', data=b'not-gzip' + b'x' * (len(original) - 8))
        fixture = self.fixture(entries_edit=tamper_kernel_magic)
        self.assert_failure(fixture.run()[1], 'ubuntu_kernel_not_gzip')
        fixture = self.fixture(entries_edit=lambda entries: replace_entry(
            entries, 'assets/ubuntu/boot.json', data=b'{bad json'))
        self.assert_failure(fixture.run()[1], 'ubuntu_boot_invalid')

    def test_feature_markers_ocr_browser_duplex(self):
        fixture = self.fixture(entries_edit=lambda entries: replace_entry(
            entries, 'classes.dex', data=b'no ocr here'))
        report = fixture.run()[1]
        self.assert_failure(report, 'feature_class_missing')
        details = ' '.join(f['detail'] for f in report['failures'] if f['code'] == 'feature_class_missing')
        self.assertIn('TextRecognition', details)
        fixture = self.fixture(entries_edit=lambda entries: replace_entry(entries, 'assets/bunny-browser.js', remove=True))
        self.assert_failure(fixture.run()[1], 'missing_browser_asset')

    def test_manifest_service_permission_and_overlay_failures(self):
        cases = [
            (lambda text: text.replace('android:enabled="false" android:exported="true"',
                                       'android:enabled="true" android:exported="true"'),
             'accessibility_service_not_opt_in'),
        ]
        fixture = self.fixture(manifest_edit=cases[0][0])
        self.assert_failure(fixture.run()[1], cases[0][1])
        fixture = self.fixture(manifest_edit=lambda text: text.replace(
            'android:name=".bot.BunnyPhoneService"', 'android:name=".bot.OtherService"'))
        self.assert_failure(fixture.run()[1], 'missing_accessibility_service')
        fixture = self.fixture(manifest_edit=lambda text: text.replace(
            '<uses-permission android:name="android.permission.RECORD_AUDIO" />',
            '<uses-permission android:name="android.permission.RECORD_AUDIO" />\n'
            '  <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />'))
        self.assert_failure(fixture.run()[1], 'forbidden_permission')
        fixture = self.fixture(manifest_edit=lambda text: text.replace(
            'android:name=".bot.SkydiveMicService" android:exported="false"\n'
            '        android:foregroundServiceType="microphone"',
            'android:name=".bot.SkydiveMicService" android:exported="true"\n'
            '        android:foregroundServiceType="microphone"'))
        self.assert_failure(fixture.run()[1], 'unprotected_exported_component')
        fixture = self.fixture(manifest_edit=lambda text: text.replace(
            '<uses-permission android:name="android.permission.RECORD_AUDIO" />', ''))
        self.assert_failure(fixture.run()[1], 'missing_permission')
        fixture = self.fixture(manifest_edit=lambda text: text.replace(
            'android:name=".bot.duplex.engine.DuplexService" android:exported="false"\n'
            '        android:foregroundServiceType="microphone"',
            'android:name=".bot.duplex.engine.DuplexService" android:exported="false"'))
        self.assert_failure(fixture.run()[1], 'duplex_service_config')
        fixture = self.fixture(manifest_edit=lambda text: text.replace(
            'android:name=".pet.PetOverlayService"', 'android:name=".pet.OtherPlace"'))
        self.assert_failure(fixture.run()[1], 'missing_overlay_service')
        fixture = self.fixture(entries_edit=lambda entries: replace_entry(
            entries, 'res/xml/bunny_phone.xml', remove=True))
        self.assert_failure(fixture.run()[1], 'accessibility_config_missing')
        fixture = self.fixture(entries_edit=lambda entries: replace_entry(
            entries, 'res/xml/network_security_config.xml', remove=True))
        self.assert_failure(fixture.run()[1], 'missing_network_security_config')

    def test_zip_integrity_payload_and_credentials(self):
        fixture = self.fixture(entries_edit=lambda entries: entries.append(
            ('classes.dex', b'duplicate', False)))
        self.assert_failure(fixture.run()[1], 'duplicate_entry')
        fixture = self.fixture(entries_edit=lambda entries: entries.append(('../escape', b'x', False)))
        self.assert_failure(fixture.run()[1], 'unsafe_path')
        fixture = self.fixture(entries_edit=lambda entries: entries.append(('assets/foo.map', b'x', False)))
        self.assert_failure(fixture.run()[1], 'unexpected_payload')
        fixture = self.fixture(entries_edit=lambda entries: entries.append(
            ('assets/config.json', b'{"token": "ghp_' + b'a' * 36 + b'"}', False)))
        self.assert_failure(fixture.run()[1], 'possible_credential')
        fixture = self.fixture()
        data = bytearray(fixture.apk.read_bytes())
        with zipfile.ZipFile(fixture.apk) as archive:
            item = archive.getinfo('assets/mbot/bootstrap.cjs')
            offset = item.header_offset
            nlen = struct.unpack_from('<H', data, offset + 26)[0]
            start = offset + 30 + nlen + struct.unpack_from('<H', data, offset + 28)[0]
            data[start] ^= 0xFF
            data[start + 1] ^= 0xFF
        fixture.apk.write_bytes(data)
        self.assert_failure(fixture.run()[1], 'zip_crc')

    def test_manifest_tool_failure_is_reported(self):
        fixture = self.fixture(manifest_exit=3)
        proc, report = fixture.run()
        self.assertEqual(proc.returncode, 1)
        self.assert_failure(report, 'manifest_tool_failed')

    def test_ci_wrapper_single_command(self):
        fixture = self.fixture()
        out = fixture.out_dir / 'ci'
        proc = subprocess.run(['bash', str(HERE / 'verify-release-ci.sh'), '--apk', str(fixture.apk),
                               '--expect', str(fixture.expect_file), '--sdk', str(fixture.sdk),
                               '--out', str(out)], capture_output=True, text=True)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        verification = json.loads((out / 'verification.json').read_text())
        surfaces = json.loads((out / 'release-surfaces.json').read_text())
        self.assertTrue(verification['passed'])
        self.assertTrue(surfaces['passed'])
        self.assertEqual(verification['failures'], [])
        proc = subprocess.run(['bash', str(HERE / 'verify-release-ci.sh')], capture_output=True, text=True)
        self.assertEqual(proc.returncode, 2)


class SurfaceAuditTests(unittest.TestCase):
    def test_probe_guards(self):
        good = {
            'phone/a11y/PhoneA11yService.kt': 'if (flags and FLAG_DEBUGGABLE != 0) probe = A11yProbe(this, d, o)',
            'pet/PetOverlay.kt': 'if (flags and FLAG_DEBUGGABLE != 0) PetOverlayProbe.register(app)',
            'nativemedia/NativeMediaPlugin.kt': 'if (FLAG_DEBUGGABLE != 0) {\n probe = NativeMediaProbe.register(ctx)\n}',
            'icons/LauncherIconProbe.kt': 'fun register(context: Context, plugin: P): L? {\n'
                                          ' if (context.applicationInfo.flags and FLAG_DEBUGGABLE == 0) return null\n'
                                          ' return LauncherIconProbe(context, plugin)\n}',
            'MainActivity.kt': 'class MainActivity : FlutterActivity()',
        }
        self.assertEqual(ar.check_probe_guards(good), [])
        bad = dict(good)
        bad['pet/PetOverlay.kt'] = 'PetOverlayProbe.register(app)'
        self.assertEqual(ar.check_probe_guards(bad)[0]['code'], 'unguarded_debug_probe')
        missing = dict(good)
        del missing['nativemedia/NativeMediaPlugin.kt']
        self.assertEqual(ar.check_probe_guards(missing)[0]['code'], 'probe_guard_missing_source')

    def test_webview_and_debug_env_guards(self):
        self.assertEqual(ar.check_webview_debug({'A.kt': 'WebView.setWebContentsDebuggingEnabled(false)'}, {}), [])
        self.assertEqual(ar.check_webview_debug({'A.kt': 'WebView.setWebContentsDebuggingEnabled(true)'}, {})[0]['code'],
                         'webview_debugging_enabled')
        guarded = {'x.dart': "const a = !kReleaseMode && bool.fromEnvironment('DSH_FRAME_PROBE');"}
        self.assertEqual(ar.check_debug_env_guards(guarded), [])
        unguarded = {'x.dart': "const a = bool.fromEnvironment('DSH_UI_TRACE');"}
        self.assertEqual(ar.check_debug_env_guards(unguarded)[0]['code'], 'unguarded_debug_env')

    def test_frame_probe_timer_gate(self):
        good = {'lib/dev/frame_probe.dart': "const _enabled = !kReleaseMode && bool.fromEnvironment('DSH_FRAME_PROBE');\n"
                                             "Future<void> runWithFrameProbe(f) {\n"
                                             "  if (!_enabled) return startApp();\n"
                                             "  Timer.periodic(const Duration(seconds: 5), (_) {});\n}"}
        self.assertEqual(ar.check_frame_probe(good), [])
        bad = {'lib/dev/frame_probe.dart': "const _enabled = bool.fromEnvironment('DSH_FRAME_PROBE');\n"
                                            "Future<void> runWithFrameProbe(f) {\n"
                                            "  Timer.periodic(const Duration(seconds: 5), (_) {});\n"
                                            "  if (!_enabled) return startApp();\n}"}
        codes = [f['code'] for f in ar.check_frame_probe(bad)]
        self.assertIn('frame_probe_not_release_gated', codes)
        self.assertIn('frame_probe_timer_unconditional', codes)

    def test_performance_contract_mutations(self):
        files = {}
        for relative in ('dsh-go/app/lib/bunny/bunny_performance.dart',
                         'dsh-go/app/lib/bunny/bunny_diagnostics.dart'):
            files[relative] = (REPO / relative).read_text(encoding='utf-8')
        self.assertEqual(ar.check_performance(files), [])
        mutated = dict(files)
        key = 'dsh-go/app/lib/bunny/bunny_diagnostics.dart'
        mutated[key] = mutated[key].replace('final performance = BunnyPerformance();',
                                             'final performance = BunnyPerformance();\n'
                                             'void _never() { performance.start(() {}); }')
        self.assertIn('performance_unexpected_start_call',
                      [f['code'] for f in ar.check_performance(mutated)])
        mutated = dict(files)
        key = 'dsh-go/app/lib/bunny/bunny_performance.dart'
        mutated[key] = mutated[key].replace("if (w == null) return {'schemaVersion': 1, 'state': 'off'};", '')
        self.assertIn('performance_lifecycle_missing',
                      [f['code'] for f in ar.check_performance(mutated)])

    def test_ports_servers_and_log_warnings(self):
        self.assertEqual(ar.check_ports({'dsh-go/app/lib/dev/probe.dart': 'const p = 9222;'}, {}), [])
        self.assertEqual(ar.check_ports({'dsh-go/app/lib/x.dart': 'const p = 9222;'}, {})[0]['code'],
                         'debug_port_literal')
        self.assertEqual(ar.check_ports({}, {'A.kt': 'val x = "http://0.0.0.0:8080"'})[0]['code'],
                         'debug_port_literal')
        self.assertEqual(ar.check_servers({'A.kt': 'val s = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))'}), [])
        fixed_codes = [f['code'] for f in ar.check_servers({'A.kt': 'val s = ServerSocket(8080)'})]
        self.assertIn('fixed_server_port', fixed_codes)
        self.assertIn('server_not_loopback', fixed_codes)
        self.assertIn('server_not_loopback',
                      [f['code'] for f in ar.check_servers({'A.kt': 'val s = ServerSocket(candidate)'})])
        warnings = ar.collect_log_warnings(
            {'dsh-go/app/lib/x.dart': "debugPrint('hi');"},
            {'A.kt': 'Log.i(TAG, "value=$value")'})
        self.assertEqual({w['rule'] for w in warnings},
                         {'dart_debug_print', 'android_verbose_log_interpolation'})
        guarded = ar.collect_log_warnings(
            {'dsh-go/app/lib/x.dart': "if (kDebugMode) debugPrint('hi');"}, {})
        self.assertEqual(guarded, [])

    def test_real_repository_surface_audit(self):
        report = ar.audit_repo(REPO)
        self.assertTrue(report['passed'], report['failures'])
        self.assertEqual(report['summary']['failedChecks'], 0)
        self.assertEqual(len(report['checks']), 7)
        self.assertTrue(all(check['status'] == 'pass' for check in report['checks']))
        self.assertGreater(report['summary']['warnings'], 0)
        self.assertGreater(report['summary']['debugPrintFindings'], 0)
        self.assertGreater(report['summary']['androidVerboseLogFindings'], 0)


if __name__ == '__main__':
    unittest.main()
