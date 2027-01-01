# SPDX-License-Identifier: AGPL-3.0-only
"""Synthetic builders adapted from e7f22718b62f2ce193706b94390555d8fdd8b8ef.

All APKs, receipts and Android tools in this file are synthetic fixtures in a
temporary directory. Passing these tests is NOT evidence that a real signed
APK passed; see docs/research/v20.2-03-verify/REPORT.md for the boundary.
"""
from __future__ import annotations

import gzip
import hashlib
import json
from pathlib import Path
import struct
import sys
import subprocess
import tempfile
from functools import lru_cache
import zipfile

HERE = Path(__file__).resolve().parent
REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(HERE))
import verify_release as psv

PACKAGE = 'io.github.ccch1mneyyy.dsh_app.bunny.preview'
VERSION = '1.0.9'
VERSION_CODE = 1_000_000_018
COMMIT = 'a' * 40
CONTROLLER = 'b' * 40
CERT = '1a' * 32
PIN = '787f87af8420e55fb7f3c51e254db696e6eb3ab2'
NODE_SHA_B_PIN = '86a5f246fdddbab75e2473cfc7f91ac5917bc92be6bdcd9691c61bd4177ab9af'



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
  <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
  <uses-permission android:name="android.permission.POST_PROMOTED_NOTIFICATIONS" />
  <uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />
  <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />
  <uses-permission android:name="android.permission.READ_CALENDAR" />
  <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
  <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
  <uses-permission android:name="com.android.alarm.permission.SET_ALARM" />
  <uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" />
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


IMAGE = b'X' * 56 + b'ARM\x64' + b'fixture' * 32


@lru_cache
def root_data(preinstalled):
    data = bytearray()
    def put(name, content):
        path = name.encode() + b'\0'
        fields = (1, 0o100755, 0, 0, 1, 0, len(content), 0, 0, 0, 0, len(path), 0)
        data.extend(b'070701' + b''.join(b'%08x' % i for i in fields) + path)
        data.extend(bytes(-len(data) % 4) + content)
        data.extend(bytes(-len(data) % 4))
    for item in preinstalled:
        put('opt/python/lib/python3.12/site-packages/' + item.replace('==','-') + '.dist-info/METADATA', b'X')
    put('init', b'synthetic-init')
    put('TRAILER!!!', b'')
    return subprocess.check_output(['zstd', '-qc'], input=data)


def standard_entries():
    pins, guest_sha, preinstalled = psv.ubuntu_repo_expectations(REPO)
    dex = make_dex()
    entries = [
        ('AndroidManifest.xml', b'<manifest-fixture/>', False),
        ('resources.arsc', b'\x02\x00\x0c\x00' + b'\x00' * 120, True),
        ('classes.dex', dex, False),
        ('assets/flutter_assets/AssetManifest.bin', b'fixture-manifest', False),
        ('assets/flutter_assets/NotoSans.ttf', b'font-fixture', False),
        ('lib/arm64-v8a/libflutter.so', make_elf(b'flutter-engine-fixture'), True),
        ('lib/arm64-v8a/libapp.so', make_elf(b'_kDartIsolateSnapshotData\0_kDartIsolateSnapshotInstructions\0'), True),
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
    entries.append(('assets/bunny-plugins/phone-use.json', (REPO / psv.PHONE).read_bytes(), False))
    for name in psv.B_REQUIRED_PREVIEW:
        if name.startswith('assets/mlkit-google-ocr-models/'):
            entries.append((name, b'ocr-model-fixture ' + name.encode(), False))
    entries.append(('res/xml/bunny_phone.xml', b'<accessibility-service-fixture/>', False))
    entries.append(('res/xml/network_security_config.xml', b'<network-security-fixture/>', False))
    image = IMAGE
    kernel = gzip.compress(image, mtime=0)
    root = root_data(tuple(preinstalled))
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
            next(data for name, data, _ in standard_entries() if name == 'lib/arm64-v8a/libnode.so')).hexdigest()
        self.apk_name = apk_filename or f'Bunny-arm64-{VERSION_CODE}-{COMMIT[:12]}.apk'
        self.base_dir = self.dir / 'artifact' / ('signed' if nested else '')
        self.base_dir.mkdir(parents=True)
        self.apk = self.base_dir / self.apk_name
        write_apk(self.apk, entries)
        # Synthetic framing only. The SDK stub supplies the verification result.
        add_block(self.apk)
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


def make_dex():
    import zlib
    data = bytearray(112)
    data[:8] = b'dex\n039\0'
    struct.pack_into('<III', data, 32, len(data), 112, 0x12345678)
    data[12:32] = hashlib.sha1(data[32:]).digest()
    struct.pack_into('<I', data, 8, zlib.adler32(data[12:]))
    return bytes(data)


def add_block(path):
    data = path.read_bytes()
    offset = struct.unpack_from('<I', data, len(data) - 6)[0]
    block = struct.pack('<QQ', 24, 24) + b'APK Sig Block 42'
    path.write_bytes(data[:offset] + block + data[offset:-6] +
                     struct.pack('<I', offset + len(block)) + data[-2:])
