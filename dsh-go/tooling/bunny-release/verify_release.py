#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Bunny ARM64 release gate. Adapted from QA post_sign_verify.py
(e7f22718b62f2ce193706b94390555d8fdd8b8ef), with independent build inputs,
bounded ZIP preflight and signed/unsigned payload comparison.
"""
from __future__ import annotations

import argparse
import collections
import gzip
import hashlib
import json
import os
import re
import shutil
import stat
import struct
import tempfile
import subprocess
import sys
import zipfile
import zlib
from pathlib import Path
import xml.etree.ElementTree as ET

ANDROID = '{http://schemas.android.com/apk/res/android}'
ABI = 'lib/arm64-v8a/'
PAGE = 16384
REPORT_SCHEMA = 'bunny-release-v20.3-1'
MAX_ENTRY_UNPACKED = 512 * 1024 * 1024
MAX_UNPACKED = 2 * 1024 * 1024 * 1024

EXPECTED_APPLICATION_ID = 'io.github.ccch1mneyyy.dsh_app.bunny.preview'
EXPECTED_VERSION_NAME = '1.0.9'
EXPECTED_MIN_SDK = 26
EXPECTED_TARGET_SDK = 36
EXPECTED_RUNTIME_PIN = '787f87af8420e55fb7f3c51e254db696e6eb3ab2'
EXPECTED_DATABASE_LAYOUT = 'primary+bunny'
EXPECTED_NODE_SHA256 = '86a5f246fdddbab75e2473cfc7f91ac5917bc92be6bdcd9691c61bd4177ab9af'
OLD_DEBUG_CERT_SHA256 = '1cfa9bf0f48f42be6dac4573e81d69d2e12ca86c6338d780fd2ab73b8a095abc'
PINNED_NODE_ARCHIVE_SHA256 = '3046c7d7b1675b443b146ea340c1033bf4c6fdb23b810dbebf2416046c582120'
REQUIRED_SIGNING_SCHEMES = ('v1', 'v2', 'v3')

# Exact copy of .github/bunny-release/release.py REQUIRED.
OCR_DIR = 'assets/mlkit-google-ocr-models/gocr/gocr_models/line_recognition_legacy_mobile/'
B_REQUIRED_PREVIEW = frozenset({
    'AndroidManifest.xml', 'classes.dex',
    'assets/ubuntu/boot.json', 'assets/ubuntu/root.dat', 'assets/ubuntu/kernel.dat',
    'assets/mbot/runtime.mjs', 'assets/mbot/bootstrap.cjs', 'assets/mbot/sqlite-wrapper.cjs',
    'assets/bunny-plugins/phone-use.json',
    *(ABI + name for name in (
        'libnode.so', 'libflutter.so', 'libapp.so', 'libmbot_node_runtime.so',
        'libmbot_runtime_files.so', 'libmbot_sqlite_probe.so', 'libmbot_sqlite_backup.so',
        'libbunny_vm_bridge.so', 'libbunny-qemu.so', 'libc++_shared.so',
        'libmlkit_google_ocr_pipeline.so')),
    'assets/mlkit-google-ocr-models/taser_tflite_gocrchinese_and_latin_mbv2_aksara_layout_gcn_mobile_recognizer.binarypb',
    *(OCR_DIR + 'Hani_ctc/optical/' + name for name in
      ('conv_model.fb', 'lstm_model.fb', 'assets.extra/LabelMap.pb')),
})
EXTRA_REQUIRED_PREVIEW = frozenset({
    'assets/mbot/filesystem.mjs', 'assets/mbot/resources.json',
    'assets/mbot/product-manifest.json', 'assets/mbot/THIRD-PARTY-NOTICES.txt',
    'assets/bunny-browser.js', 'res/xml/bunny_phone.xml',
    'res/xml/network_security_config.xml',
})
B_REQUIRED_PREVIEW |= EXTRA_REQUIRED_PREVIEW
PRODUCT_JNI = (
    'libnode.so', 'libc++_shared.so', 'libmbot_sqlite_probe.so',
    'libmbot_sqlite_backup.so', 'libmbot_node_runtime.so', 'libmbot_runtime_files.so',
)
CORE_NATIVE = PRODUCT_JNI + ('libflutter.so', 'libapp.so')
UBUNTU_NATIVE = ('libbunny-qemu.so', 'libbunny_vm_bridge.so')
REQUIRED_RUNTIME_ASSETS = {
    'bootstrap': 'bootstrap.cjs', 'runtime': 'runtime.mjs', 'filesystem': 'filesystem.mjs',
    'resources': 'resources.json', 'sqlite-wrapper': 'sqlite-wrapper.cjs',
}
REQUIRED_PERMISSIONS = {
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.POST_PROMOTED_NOTIFICATIONS',
    'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
    'android.permission.REQUEST_INSTALL_PACKAGES',
    'android.permission.READ_CALENDAR',
    'android.permission.ACCESS_COARSE_LOCATION',
    'android.permission.ACCESS_FINE_LOCATION',
    'com.android.alarm.permission.SET_ALARM',
    'android.permission.SCHEDULE_EXACT_ALARM',
    'android.permission.INTERNET',
    'android.permission.RECEIVE_BOOT_COMPLETED',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_SPECIAL_USE',
    'android.permission.FOREGROUND_SERVICE_MICROPHONE',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.WAKE_LOCK',
    'android.permission.RECORD_AUDIO',
}
FORBIDDEN_PERMISSIONS = {
    'android.permission.BLUETOOTH',
    'android.permission.MODIFY_AUDIO_SETTINGS',
    'android.permission.WRITE_SECURE_SETTINGS',
    'android.permission.MANAGE_EXTERNAL_STORAGE',
    'android.permission.READ_PHONE_STATE',
    'android.permission.READ_EXTERNAL_STORAGE',
    'android.permission.WRITE_EXTERNAL_STORAGE',
    'moe.shizuku.manager.permission.API_V23',
    'android.permission.SYSTEM_ALERT_WINDOW',
}
UNPROTECTED_EXPORTED = {
    'MainActivity', 'LinkTrampolineActivity', 'ShareActivity', 'McpCallbackActivity',
}
UBUNTU_PIN_FILES = (
    'wheels.json', 'offline.json', 'build_image.py', 'guest/bunny_office.py',
    'guest/bunny_skill.py', 'guest/node.py', 'catalog.json', 'catalog.py',
)
FORBIDDEN_SUFFIXES = (
    '.apk', '.jks', '.keystore', '.pem', '.key', '.p12', '.deb', '.whl',
    '.map', '.img', '.zst', '.debug',
)
TEXT_SCAN_SUFFIXES = (
    '.json', '.env', '.properties', '.yaml', '.yml', '.txt', '.xml', '.js', '.mjs',
)
CREDENTIAL_RE = re.compile(
    rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|'
    rb'gh[pousr]_[A-Za-z0-9]{36,}|sk-[a-zA-Z0-9_-]{40,}'
)
LEGAL_RE = re.compile(r'license|licence|copying|copyright|notice|public.domain|(^|/)ofl\b', re.I)
BUILD_INFO_KEYS = {
    'commit', 'controller', 'package', 'versionCode', 'run', 'variant',
    'certificateSHA256', 'unsignedSHA256', 'sha256', 'nodeArchiveSHA256',
}


class UsageError(Exception):
    def __init__(self, code: str, detail: str = '') -> None:
        super().__init__(detail or code)
        self.code = code
        self.detail = detail


class CheckFail(Exception):
    def __init__(self, code: str, detail: str = '') -> None:
        super().__init__(detail or code)
        self.code = code
        self.detail = detail


def require(condition: bool, code: str, detail: str = '') -> None:
    if not condition:
        raise CheckFail(code, detail)


def sha256_file(path: Path) -> str:
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def normalize_fingerprint(value: object) -> str:
    return re.sub(r'[^0-9a-fA-F]', '', str(value or '')).lower()


def is_hex(value: object, length: int, *, lower: bool = False) -> bool:
    if not isinstance(value, str):
        return False
    style = r'[0-9a-f]' if lower else r'[0-9a-fA-F]'
    return re.fullmatch(style + r'{%d}' % length, value) is not None


def local_name(tag: str) -> str:
    return tag.split('}', 1)[1] if '}' in tag else tag


def attr(element, name: str, default=None):
    key = ANDROID + name
    if key in element.attrib:
        return element.attrib[key]
    return default


def bool_attr(element, name: str):
    value = attr(element, name)
    if value is None:
        return None
    value = value.strip().lower()
    if value in ('true', '1', '0xffffffff'):
        return True
    if value in ('false', '0', '0x0'):
        return False
    return None


def component_name(element) -> str:
    return attr(element, 'name', '') or ''


def component_matches(actual: str, suffix: str) -> bool:
    suffix = suffix.lstrip('.')
    if suffix == 'bunny.ubuntu.WorkerService':
        return actual == suffix
    return actual in ('.' + suffix, 'io.github.ccch1mneyyy.dsh_app.' + suffix)


def foreground_types(service) -> set[str]:
    value = attr(service, 'foregroundServiceType')
    if not value:
        return set()
    names = set()
    numeric = {
        'dataSync': 1, 'mediaPlayback': 2, 'phoneCall': 4, 'location': 8,
        'connectedDevice': 16, 'mediaProjection': 32, 'camera': 64,
        'microphone': 128, 'health': 256, 'remoteMessaging': 512,
        'systemExempted': 1024, 'shortService': 2048, 'specialUse': 1073741824,
    }
    for part in re.split(r'[|,]', value):
        part = part.strip()
        if not part:
            continue
        if part in numeric:
            names.add(part)
            continue
        try:
            number = int(part, 0)
        except ValueError:
            names.add(part)
            continue
        for key, bit in numeric.items():
            if number & bit:
                names.add(key)
    return names


def child_properties(service) -> dict[str, str | None]:
    props = {}
    for child in service:
        if local_name(child.tag) == 'property':
            name = attr(child, 'name')
            if name:
                props[name] = attr(child, 'value')
    return props


def parse_manifest_xml(xml_text: str):
    text = xml_text.lstrip('\ufeff').strip()
    start = text.find('<')
    require(start >= 0, 'manifest_parse_failed', 'apkanalyzer printed no XML')
    try:
        root = ET.fromstring(text[start:])
    except ET.ParseError as exc:
        raise CheckFail('manifest_parse_failed', str(exc))
    require(root.tag == 'manifest', 'manifest_parse_failed', 'root is not manifest')
    return root


def data_offset(fp, item: zipfile.ZipInfo) -> int:
    fp.seek(item.header_offset)
    header = fp.read(30)
    require(len(header) == 30 and header[:4] == b'PK\x03\x04', 'bad_zip_header', item.filename)
    compression = struct.unpack_from('<H', header, 8)[0]
    require(compression == item.compress_type, 'bad_zip_header', item.filename)
    name_len, extra_len = struct.unpack_from('<HH', header, 26)
    return item.header_offset + 30 + name_len + extra_len


def elf_info(data: bytes) -> dict:
    require(len(data) >= 64 and data[:6] == b'\x7fELF\x02\x01', 'bad_elf', 'not ELF64 little-endian')
    e_type, e_machine = struct.unpack_from('<HH', data, 16)
    require(e_machine == 183, 'elf_abi', 'not AArch64 ELF')
    require(e_type == 3, 'elf_type', 'not a shared object')
    phoff = struct.unpack_from('<Q', data, 32)[0]
    shoff = struct.unpack_from('<Q', data, 40)[0]
    phentsize, phnum, shentsize, shnum, shstrndx = struct.unpack_from('<5H', data, 54)
    require(phentsize == 56 and phoff + phnum * phentsize <= len(data), 'bad_elf', 'invalid program headers')
    loads = []
    for index in range(phnum):
        kind, _, offset, vaddr, _, size, _, align = struct.unpack_from('<II6Q', data, phoff + index * phentsize)
        if kind == 1:
            require(align >= PAGE and not (align & (align - 1)) and (vaddr - offset) % align == 0,
                    'elf_alignment', 'PT_LOAD is not 16 KiB aligned')
            require(0 <= offset and offset + size <= len(data), 'bad_elf', 'PT_LOAD outside file')
            loads.append(align)
    require(bool(loads), 'bad_elf', 'missing PT_LOAD')
    debug_bytes = 0
    symbols_bytes = 0
    if shnum and shoff and shentsize == 64 and shoff + shnum * shentsize <= len(data):
        sections = [struct.unpack_from('<II4QIIQQ', data, shoff + i * shentsize) for i in range(shnum)]
        if shstrndx < len(sections):
            str_off, str_size = sections[shstrndx][4], sections[shstrndx][5]
            for section in sections:
                key, kind, _, _, off, size = section[0], section[1], section[2], section[3], section[4], section[5]
                if off + size > len(data) or key >= max(str_size, 0):
                    continue
                pos = str_off + key
                end = data.find(b'\0', pos, min(pos + 256, len(data)))
                if end <= pos:
                    continue
                tag = data[pos:end]
                if tag.startswith((b'.debug_', b'.zdebug_')):
                    debug_bytes += size
                if tag in (b'.symtab', b'.strtab'):
                    symbols_bytes += size
    icu = bool(re.search(rb'icudt[0-9]{1,4}_dat', data))
    return {'load_alignment': min(loads), 'debug_bytes': debug_bytes,
            'static_symbols_bytes': symbols_bytes, 'icu_embedded': icu}


class Results:
    def __init__(self) -> None:
        self.checks: list[dict] = []
        self.failures: list[dict] = []
        self.warnings: list[dict] = []
        self.metrics: dict = {}
        self.state: dict = {}

    def step(self, check_id: str, fn) -> None:
        try:
            fn()
        except CheckFail as exc:
            self.failures.append({'check': check_id, 'code': exc.code, 'detail': exc.detail[:1200]})
            self.checks.append({'id': check_id, 'status': 'fail'})
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise UsageError('execution_error', type(exc).__name__) from exc
        else:
            self.checks.append({'id': check_id, 'status': 'pass'})

    def summary(self) -> dict:
        return {
            'checks': len(self.checks),
            'failedChecks': sum(1 for c in self.checks if c['status'] == 'fail'),
            'failures': len(self.failures),
            'warnings': len(self.warnings),
        }


def repo_version_name(repo: Path) -> str:
    pubspec = repo / 'dsh-go/app/pubspec.yaml'
    try:
        text = pubspec.read_text(encoding='utf-8')
    except OSError as exc:
        raise UsageError('repo_version_missing', f'{pubspec}: {exc}')
    match = re.search(r'^version:\s*([^\s+]+)', text, re.M)
    if not match:
        raise UsageError('repo_version_missing', f'version not found in {pubspec}')
    return match.group(1)


def ubuntu_repo_expectations(repo: Path):
    base = repo / 'dsh-go/runtime/bunny-ubuntu'
    pins = {}
    try:
        for name in UBUNTU_PIN_FILES:
            path = base / name
            require(path.is_file(), 'ubuntu_repo_pins_missing', name)
            pins[name] = sha256_file(path)
        init = base / 'guest/init.py'
        require(init.is_file(), 'ubuntu_repo_pins_missing', 'guest/init.py')
        guest = sha256_file(init)
        wheels = strict_json((base / 'wheels.json').read_text(encoding='utf-8'))
        require(isinstance(wheels, dict) and wheels, 'ubuntu_repo_pins_missing', 'wheels.json')
    except (OSError, json.JSONDecodeError) as exc:
        raise CheckFail('ubuntu_repo_pins_missing', str(exc))
    preinstalled = sorted('=='.join(name.split('-')[:2]) for name in wheels)
    return pins, guest, preinstalled


def resolve_tools(sdk: Path | None) -> dict[str, Path]:
    if not shutil.which('zstd'):
        raise UsageError('missing_zstd')
    root = sdk
    if root is None:
        env = os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT')
        if env:
            root = Path(env)
    if root is None:
        raise UsageError('missing_android_tool', 'Android SDK root missing; pass --sdk or set ANDROID_HOME')
    build_tools = root / 'build-tools/36.0.0'
    candidates = {
        'apksigner': build_tools / 'apksigner',
        'zipalign': build_tools / 'zipalign',
        'apkanalyzer': root / 'cmdline-tools/latest/bin/apkanalyzer',
    }
    missing = [name for name, path in candidates.items() if not path.is_file() or not os.access(path, os.X_OK)]
    if missing:
        raise UsageError('missing_android_tool',
                         'Android SDK tools not found (build-tools;36.0.0 / cmdline-tools;latest): ' + ', '.join(missing))
    return candidates


def locate_signed_dir(path: Path) -> Path:
    if not path.is_dir():
        raise UsageError('signed_dir_invalid', f'not a directory: {path}')
    if (path / 'BUILD-INFO.json').is_file() or (path / 'BUILD-INFO.json').is_symlink():
        return path
    nested = path / 'signed'
    if (nested / 'BUILD-INFO.json').is_file() or (nested / 'BUILD-INFO.json').is_symlink():
        return nested
    raise UsageError('signed_dir_invalid', 'BUILD-INFO.json not found in directory or signed/ subdirectory')


def load_receipts(signed_dir: Path):
    entries = []
    for path in signed_dir.iterdir():
        require(len(entries) < 3, 'signed_dir_layout_invalid')
        entries.append(path.name)
    paths = {name: signed_dir / name for name in entries}
    for name, path in paths.items():
        if path.is_symlink() or not path.is_file():
            raise UsageError('signed_dir_layout_invalid', name + ' must be a regular file')
    if not (set(entries) == {'BUILD-INFO.json', 'SHA256SUMS.txt'} | {n for n in entries if n.endswith('.apk')}
            and sum(1 for n in entries if n.endswith('.apk')) == 1):
        raise UsageError('signed_dir_layout_invalid',
                         f'expected APK + BUILD-INFO.json + SHA256SUMS.txt, got {entries}')
    apk_name = next(n for n in entries if n.endswith('.apk'))
    apk = paths[apk_name]
    for path in paths.values():
        require(path.stat().st_size <= (MAX_APK if path == apk else 65536), 'artifact_size_exceeded')
    try:
        build_info = strict_json(paths['BUILD-INFO.json'].read_text(encoding='utf-8'))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise UsageError('invalid_build_info', str(exc))
    if not isinstance(build_info, dict) or set(build_info) not in (
            BUILD_INFO_KEYS, BUILD_INFO_KEYS | {'versionName', 'runNumber', 'versionBase'}):
        raise UsageError('invalid_build_info', 'unexpected BUILD-INFO.json keys')
    sums = {}
    try:
        raw_sums = paths['SHA256SUMS.txt'].read_text(encoding='utf-8')
    except (OSError, UnicodeError) as exc:
        raise UsageError('invalid_sha256sums', str(exc))
    for line in raw_sums.splitlines():
        if not line.strip():
            raise UsageError('invalid_sha256sums', 'blank line not allowed')
        match = re.fullmatch(r'([0-9a-f]{64})  (\S+)', line)
        if not match or '/' in match.group(2) or chr(92) in match.group(2):
            raise UsageError('invalid_sha256sums', f'bad line: {line[:120]}')
        if match.group(2) in sums:
            raise UsageError('invalid_sha256sums', 'duplicate path: ' + match.group(2))
        sums[match.group(2)] = match.group(1)
    return apk, build_info, sums, paths


def verify_receipts(results: Results, apk: Path, build_info: dict, sums: dict,
                    expect_cert: str, outputs: dict[str, Path]) -> None:
    def build_info_fields() -> None:
        for field, length in (('commit', 40), ('controller', 40), ('unsignedSHA256', 64),
                              ('sha256', 64), ('certificateSHA256', 64), ('nodeArchiveSHA256', 64)):
            require(is_hex(build_info.get(field), length, lower=True), 'build_info_invalid', field)
        require(build_info.get('package') == EXPECTED_APPLICATION_ID, 'wrong_package',
                f'BUILD-INFO package expected {EXPECTED_APPLICATION_ID} got {build_info.get("package")}')
        require(build_info.get('variant') == 'arm64Release', 'build_info_invalid', 'variant')
        code = build_info.get('versionCode')
        require(isinstance(code, int) and not isinstance(code, bool)
                and 1_000_000_001 <= code <= 2_100_000_000
                and re.fullmatch(r'[1-9][0-9]{0,9}', str(code - 1_000_000_000)) is not None,
                'build_info_version_code_invalid', str(code))
        if 'versionBase' in build_info:
            require(build_info['versionName'] == EXPECTED_VERSION_NAME
                    and type(build_info['versionBase']) is int and build_info['versionBase'] == 1_000_000_000
                    and type(build_info['runNumber']) is int and build_info['runNumber'] == code - 1_000_000_000,
                    'build_info_invalid', 'version metadata')
        require(isinstance(build_info.get('run'), str) and re.fullmatch(r'[1-9][0-9]*', build_info['run']),
                'build_info_invalid', 'run')
        cert = normalize_fingerprint(build_info.get('certificateSHA256'))
        require(cert == expect_cert, 'certificate_expectation_mismatch',
                f'BUILD-INFO cert {cert} != expected {expect_cert}')
        require(cert != OLD_DEBUG_CERT_SHA256, 'old_debug_certificate_forbidden')
        require(build_info.get('nodeArchiveSHA256') == PINNED_NODE_ARCHIVE_SHA256,
                'node_archive_digest_mismatch', str(build_info.get('nodeArchiveSHA256')))
        results.metrics['buildInfo'] = {
            'commit': build_info['commit'], 'controller': build_info['controller'],
            'package': build_info['package'], 'versionCode': code, 'run': build_info['run'],
            'variant': build_info['variant'], 'certificateSHA256': cert,
            'unsignedSHA256': build_info['unsignedSHA256'], 'sha256': build_info['sha256'],
        }
    results.step('receipt.build_info', build_info_fields)

    def filename_check() -> None:
        commit = build_info.get('commit', '')
        code = build_info.get('versionCode')
        expected = f'Bunny-arm64-{code}-{commit[:12]}.apk'
        require(apk.name == expected, 'wrong_artifact_name', f'expected {expected} got {apk.name}')
    results.step('receipt.filename', filename_check)

    def actual_digest() -> None:
        digest = sha256_file(apk)
        results.metrics['apk'] = {'name': apk.name, 'bytes': apk.stat().st_size, 'sha256': digest}
        require(is_hex(build_info.get('sha256'), 64, lower=True)
                and digest == build_info['sha256'], 'apk_sha256_mismatch',
                f'expected {build_info.get("sha256")} got {digest}')
    results.step('apk.sha256', actual_digest)

    def sums_check() -> None:
        require(set(sums) == {apk.name, 'BUILD-INFO.json'}, 'sha256sums_invalid',
                f'expected {sorted({apk.name, "BUILD-INFO.json"})} got {sorted(sums)}')
        for name, expected in sums.items():
            path = outputs[name]
            require(path.is_file() and not path.is_symlink(), 'signed_dir_layout_invalid', name)
            require(sha256_file(path) == expected, 'sha256sums_mismatch', name)
        results.metrics['sha256sums'] = dict(sums)
    results.step('receipt.sha256sums', sums_check)


def image_pin(repo):
    # Read the reviewed build_image.py constant as data. Never import target code.
    text = (repo / 'dsh-go/runtime/bunny-ubuntu/build_image.py').read_text()
    match = re.findall(r"^IMAGE = '([a-f0-9]{64})'$", text, re.M)
    require(len(match) == 1, 'ubuntu_image_pin_missing')
    return match[0]


def guest_files(repo):
    base = repo / 'dsh-go/runtime/bunny-ubuntu'
    required = {
        'init': sha256_file(base / 'guest/init.py'),
        'usr/local/bin/node': sha256_file(base / 'guest/node.py'),
        'opt/bunny/bunny_office.py': sha256_file(base / 'guest/bunny_office.py'),
        'opt/bunny/bunny_skill.py': sha256_file(base / 'guest/bunny_skill.py'),
    }
    for filename, row in strict_json((base / 'offline.json').read_bytes()).items():
        required['wheels/' + filename] = row['sha256']
    return required


def scan_guest(stream, required, preinstalled):
    # Adapted from bunny-arm64/guest_inventory.py records(). Keep the trailer,
    # per-entry and expanded budgets independent of the outer APK ZIP.
    left = 512 << 20

    def exact(n):
        nonlocal left
        require(0 <= n <= left, 'guest_budget')
        left -= n
        data = stream.read(n)
        require(len(data) == n, 'guest_truncated')
        return data

    seen = set()
    packages = set()
    for _ in range(100000):
        header = exact(110)
        require(re.fullmatch(b'070701[0-9a-fA-F]{104}', header), 'guest_header')
        length, size = int(header[94:102], 16), int(header[54:62], 16)
        require(1 <= length <= 4096 and size <= 128 << 20, 'guest_budget')
        raw_name = exact(length)
        require(raw_name[-1] == 0 and b'\0' not in raw_name[:-1], 'guest_path')
        name = raw_name[:-1].decode()
        require(all(part not in ('', '.', '..') for part in name.split('/')), 'guest_path')
        exact(-(110 + length) % 4)
        if name == 'TRAILER!!!':
            require(not size and not stream.read(1), 'guest_trailer')
            require(seen == set(required), 'guest_inputs_missing')
            require(set(preinstalled) == packages, 'guest_packages_mismatch')
            return
        content_bytes = size
        digest = hashlib.sha256()
        while size:
            chunk = exact(min(size, 1 << 20))
            size -= len(chunk)
            digest.update(chunk)
        exact(-content_bytes % 4)
        mode = int(header[14:22], 16)
        if name in required:
            require(name not in seen and stat.S_ISREG(mode) and digest.hexdigest() == required[name],
                    'guest_input_mismatch', name)
            seen.add(name)
        match = re.fullmatch(r'opt/python/lib/python3[.]12/site-packages/([^/]+)-([^- /]+)[.]dist-info/METADATA', name)
        if match:
            package = '=='.join(match.groups())
            if package in preinstalled:
                require(stat.S_ISREG(mode) and package not in packages and content_bytes,
                        'guest_packages_mismatch')
                packages.add(package)
    raise CheckFail('guest_budget')


def verify_guest(package, root_item, repo, preinstalled):
    # Spool only the compressed root. No extraction, mounting or Guest execution.
    with tempfile.TemporaryFile() as root:
        with package.open(root_item) as stream:
            shutil.copyfileobj(stream, root, 1 << 20)
        root.seek(0)
        with subprocess.Popen(['zstd', '-qdc', '-M8MB'], stdin=root, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL) as proc:
            try:
                scan_guest(proc.stdout, guest_files(repo), preinstalled)
                require(proc.wait(timeout=10) == 0, 'guest_zstd')
            finally:
                if proc.poll() is None:
                    proc.kill()


def static_checks(results: Results, apk: Path, repo: Path) -> bool:
    size = apk.stat().st_size
    try:
        package = zipfile.ZipFile(apk)
    except (OSError, zipfile.BadZipFile) as exc:
        results.step('zip.open', lambda: require(False, 'zip_open_failed', str(exc)))
        return False

    with package:
        items = package.infolist()
        results.state['zip_names'] = [item.filename for item in items]
        files = [item for item in items if not item.is_dir()]

        def payload_check() -> None:
            for item in files:
                lower = item.filename.lower()
                require(not lower.endswith(FORBIDDEN_SUFFIXES), 'unexpected_payload', item.filename)
                require('/.gradle/' not in lower and not lower.startswith('.gradle/'), 'unexpected_payload', item.filename)
            for basename in ('libnode.so', 'kernel.dat', 'root.dat'):
                require(sum(i.filename.rsplit('/', 1)[-1] == basename for i in files) == 1,
                        'missing_or_duplicate_runtime', basename)
        results.step('zip.payload', payload_check)

        def abi_check() -> None:
            for item in files:
                name = item.filename
                if name.lower().startswith('lib/'):
                    require(name.startswith(ABI), 'foreign_abi', name)
                    rest = name[len(ABI):]
                    require('/' not in rest and rest.endswith('.so'), 'unexpected_library_path', name)
            require(any(item.filename == 'AndroidManifest.xml' for item in files), 'missing_android_manifest')
            require(any(item.filename == 'resources.arsc' for item in files), 'missing_resources_arsc')
            require(any(re.fullmatch(r'classes\d*\.dex', item.filename) for item in files), 'missing_dex')
        results.step('zip.abi', abi_check)

        def storage_check() -> None:
            with apk.open('rb') as raw:
                for item in files:
                    offset = data_offset(raw, item)
                    if item.compress_type == zipfile.ZIP_STORED and offset % 4:
                        raise CheckFail('zip_alignment', 'stored entry not 4-byte aligned: ' + item.filename)
                    if item.filename.startswith(ABI):
                        require(item.compress_type == zipfile.ZIP_STORED, 'compressed_native_library', item.filename)
                        require(offset % PAGE == 0, 'native_library_alignment',
                                'stored native library is not 16 KiB aligned: ' + item.filename)
                    if item.filename == 'resources.arsc':
                        require(item.compress_type == zipfile.ZIP_STORED, 'compressed_resources_arsc')
        results.step('zip.storage_alignment', storage_check)

        def credential_check() -> None:
            for item in files:
                if not item.filename.lower().endswith(TEXT_SCAN_SUFFIXES):
                    continue
                with package.open(item) as stream:
                    tail = b''
                    while True:
                        block = stream.read(1024 * 1024)
                        if not block:
                            break
                        require(not CREDENTIAL_RE.search(tail + block), 'possible_credential', item.filename)
                        tail = block[-160:]
        results.step('zip.credentials', credential_check)

        def legal_check() -> None:
            require(any(LEGAL_RE.search(item.filename) for item in files), 'missing_legal_assets')
        results.step('zip.legal', legal_check)

        def inventory() -> None:
            groups = collections.Counter()
            unpacked = 0
            for item in files:
                groups[category(item.filename)] += item.compress_size
                unpacked += item.file_size
            groups['ZIP / alignment / signature'] = size - sum(groups.values())
            results.metrics['inventory'] = {
                'categoriesPackedBytes': dict(sorted(groups.items())),
                'unpackedBytes': unpacked,
            }
        results.step('zip.inventory', inventory)

        names = {item.filename for item in files}

        def preview_payload() -> None:
            required = B_REQUIRED_PREVIEW | EXTRA_REQUIRED_PREVIEW
            if 'resources.arsc' in names:
                # Validate compiled resource IDs and actual file paths in verify_manifest.
                required = required - {'res/xml/bunny_phone.xml', 'res/xml/network_security_config.xml'}
            missing = sorted(required - names)
            require(not missing, 'missing_preview_payload', ', '.join(missing))
            empty = sorted(name for name in required
                           if package.getinfo(name).file_size == 0)
            require(not empty, 'empty_preview_payload', ', '.join(empty))
            for required in (
                'assets/mbot/runtime.mjs', 'assets/mbot/bootstrap.cjs', 'assets/mbot/sqlite-wrapper.cjs',
                'assets/mbot/filesystem.mjs', 'assets/mbot/resources.json', 'assets/mbot/product-manifest.json',
                'assets/bunny-plugins/phone-use.json', 'assets/bunny-browser.js',
            ):
                require(package.getinfo(required).file_size > 0, 'empty_preview_payload', required)
        results.step('payload.preview_required', preview_payload)

        def flutter_aot() -> None:
            require(ABI + 'libapp.so' in names, 'missing_flutter_aot', ABI + 'libapp.so')
            require(ABI + 'libflutter.so' in names, 'missing_native_library', ABI + 'libflutter.so')
            require('assets/flutter_assets/AssetManifest.bin' in names,
                    'missing_flutter_assets')
        results.step('flutter.aot', flutter_aot)

        def no_debug_dart() -> None:
            for name in ('assets/flutter_assets/kernel_blob.bin',
                         'assets/flutter_assets/vm_snapshot_data',
                         'assets/flutter_assets/isolate_snapshot_data'):
                require(name not in names, 'debug_dart_payload_present', name)
        results.step('flutter.no_debug_payload', no_debug_dart)

        libs = sorted((item for item in files if item.filename.startswith(ABI)),
                      key=lambda item: item.filename)
        lib_names = [item.filename[len(ABI):] for item in libs]
        results.state['native_names'] = lib_names

        def required_native() -> None:
            for name in CORE_NATIVE + UBUNTU_NATIVE + ('libmlkit_google_ocr_pipeline.so',):
                require(name in lib_names, 'missing_native_library', name)
            require('libmbot_node_probe.so' not in lib_names, 'unexpected_node_probe_library')
            require(any(re.fullmatch(r'libu[0-9a-f]{2}\.so', name) for name in lib_names),
                    'missing_ubuntu_dependency_library')
        results.step('native.libraries', required_native)

        def elf_check() -> None:
            native_info = results.metrics.setdefault('native', {})
            for item in libs:
                name = item.filename[len(ABI):]
                try:
                    data = package.read(item)
                    info = elf_info(data)
                    if name == 'libapp.so':
                        require(all(symbol in data for symbol in (b'kDartIsolateSnapshotData',
                                                                  b'kDartIsolateSnapshotInstructions')) or
                                all(symbol in data for symbol in (b'_kDartSnapshotText', b'_kDartSnapshotData',
                                                                  b'_kDartSnapshotBuildId')),
                                'missing_aot_snapshot')
                    if name == 'libnode.so':
                        info['sha256'] = sha256_bytes(data)
                    del data
                except CheckFail as exc:
                    raise CheckFail(exc.code, name + ': ' + exc.detail)
                native_info[name] = info
            results.metrics['nativeCount'] = len(libs)
        results.step('native.elf', elf_check)

        def node_check() -> None:
            node_item = next((item for item in libs if item.filename == ABI + 'libnode.so'), None)
            require(node_item is not None, 'missing_native_library', 'libnode.so')
            info = results.metrics.get('native', {}).get('libnode.so')
            require(isinstance(info, dict), 'native_elf_failed', 'libnode.so')
            digest = info['sha256']
            require(digest == EXPECTED_NODE_SHA256, 'node_library_digest_mismatch',
                    f'expected {EXPECTED_NODE_SHA256} got {digest}')
            require(info['icu_embedded'], 'node_icu_missing')
        results.step('native.node', node_check)

        def runtime_manifest() -> None:
            manifest_item = next((item for item in files if item.filename == 'assets/mbot/product-manifest.json'), None)
            require(manifest_item is not None, 'missing_runtime_manifest', 'assets/mbot/product-manifest.json')
            require(manifest_item.file_size <= 1024 * 1024, 'oversized_runtime_manifest')
            try:
                manifest = strict_json(package.read(manifest_item))
            except (UnicodeError, json.JSONDecodeError) as exc:
                raise CheckFail('runtime_manifest_invalid', str(exc))
            require(isinstance(manifest, dict), 'runtime_manifest_invalid', 'object required')
            require(type(manifest.get('schemaVersion')) is int and manifest['schemaVersion'] == 1, 'runtime_manifest_invalid', 'schemaVersion')
            require(manifest.get('abi') == 'arm64-v8a', 'runtime_manifest_invalid', 'abi')
            require(manifest.get('pinCommit') == EXPECTED_RUNTIME_PIN, 'runtime_pin_mismatch',
                    f'expected {EXPECTED_RUNTIME_PIN} got {manifest.get("pinCommit")}')
            require(manifest.get('databaseLayout') == EXPECTED_DATABASE_LAYOUT, 'runtime_layout_mismatch',
                    f'expected {EXPECTED_DATABASE_LAYOUT} got {manifest.get("databaseLayout")}')
            entries = manifest.get('files')
            require(isinstance(entries, dict) and set(entries) == set(REQUIRED_RUNTIME_ASSETS),
                    'runtime_manifest_invalid', 'files keys')
            for key, filename in REQUIRED_RUNTIME_ASSETS.items():
                path = 'assets/mbot/' + filename
                require(path in names, 'missing_runtime_asset', path)
                row = entries[key]
                require(isinstance(row, dict) and row.get('path') == filename, 'runtime_manifest_invalid', key)
                require(is_hex(row.get('sha256'), 64), 'runtime_manifest_invalid', key + '.sha256')
                item = package.getinfo(path)
                require(type(row.get('bytes')) is int and row['bytes'] == item.file_size, 'runtime_asset_size_mismatch', path)
                with package.open(item) as source:
                    actual = hashlib.file_digest(source, 'sha256').hexdigest()
                require(actual == row['sha256'].lower(), 'runtime_asset_hash_mismatch', path)
            notices = 'assets/mbot/THIRD-PARTY-NOTICES.txt'
            require(notices in names and package.getinfo(notices).file_size > 0, 'missing_legal_assets', notices)
        results.step('runtime.assets', runtime_manifest)

        def ubuntu_assets() -> None:
            ubuntu = [item for item in files if item.filename.startswith('assets/ubuntu/')]
            want = {'assets/ubuntu/' + n for n in ('boot.json', 'kernel.dat', 'root.dat')}
            require({item.filename for item in ubuntu} == want, 'ubuntu_assets_invalid',
                    str(sorted(item.filename for item in ubuntu)))
            pins, guest_sha, preinstalled = ubuntu_repo_expectations(repo)
            boot_item = package.getinfo('assets/ubuntu/boot.json')
            require(boot_item.file_size <= 1024 * 1024, 'oversized_boot_manifest')
            try:
                boot = strict_json(package.read(boot_item))
            except (UnicodeError, json.JSONDecodeError) as exc:
                raise CheckFail('ubuntu_boot_invalid', str(exc))
            require(isinstance(boot, dict) and boot.get('abi') == 'arm64-v8a' and boot.get('format') == 3,
                    'ubuntu_boot_invalid')
            require(boot.get('guest_sha256') == guest_sha, 'ubuntu_boot_pins_mismatch', 'guest_sha256')
            require(boot.get('build_inputs') == pins, 'ubuntu_boot_pins_mismatch', 'build_inputs')
            require(isinstance(boot.get('preinstalled'), list)
                    and sorted(boot.get('preinstalled')) == preinstalled, 'ubuntu_boot_pins_mismatch',
                    'preinstalled')
            entries = boot.get('files')
            require(isinstance(entries, dict) and {'Image', 'root.zst'} == set(entries), 'ubuntu_boot_invalid', 'files')
            image = entries['Image']
            root = entries['root.zst']
            for label, row in (('Image', image), ('root.zst', root)):
                require(isinstance(row, dict) and type(row.get('bytes')) is int and row['bytes'] > 0
                        and is_hex(row.get('sha256'), 64), 'ubuntu_boot_invalid', label)
            root_item = package.getinfo('assets/ubuntu/root.dat')
            kernel_item = package.getinfo('assets/ubuntu/kernel.dat')
            require(root['bytes'] == root_item.file_size, 'ubuntu_asset_size_mismatch', 'root.dat')
            with package.open(root_item) as stream:
                head = stream.read(4)
                require(head == bytes.fromhex('28b52ffd'), 'ubuntu_root_not_zstd')
                stream.seek(0)
                actual = hashlib.file_digest(stream, 'sha256').hexdigest()
            require(actual == root['sha256'].lower(), 'ubuntu_asset_hash_mismatch', 'root.dat')
            with package.open(kernel_item) as stream:
                require(stream.read(2) == b'\x1f\x8b', 'ubuntu_kernel_not_gzip')
            with package.open(kernel_item) as stream:
                try:
                    with gzip.GzipFile(fileobj=stream) as gz:
                        length = 0
                        hasher = hashlib.sha256()
                        while True:
                            chunk = gz.read(1024 * 1024)
                            if not chunk:
                                break
                            if not length:
                                require(chunk[56:60] == b'ARM\x64', 'ubuntu_kernel_arch')
                            length += len(chunk)
                            require(length <= min(image['bytes'], 64 << 20), 'ubuntu_kernel_budget')
                            hasher.update(chunk)
                except (OSError, EOFError, zlib.error) as exc:
                    raise CheckFail('ubuntu_kernel_invalid', str(exc))
                require(hasher.hexdigest() == image['sha256'].lower(), 'ubuntu_asset_hash_mismatch', 'kernel.dat')
                require(length == image['bytes'], 'ubuntu_asset_size_mismatch', 'kernel.dat')
                require(hasher.hexdigest() == image_pin(repo), 'ubuntu_image_pin_mismatch')
            verify_guest(package, root_item, repo, preinstalled)
        results.step('ubuntu.assets', ubuntu_assets)

    return True


def category(path: str) -> str:
    name = path.split('/')[-1]
    if name == 'libflutter.so':
        return 'Flutter Engine'
    if name in ('kernel_blob.bin', 'libapp.so', 'vm_snapshot_data', 'isolate_snapshot_data'):
        return 'Dart'
    if name == 'libnode.so':
        return 'Android Node.js'
    if 'sqlite' in name.lower():
        return 'SQLite'
    if name.startswith('libbunny') or re.fullmatch(r'libu[0-9a-f]{2}\.so', name):
        return 'QEMU / bridge'
    if path == 'assets/ubuntu/kernel.dat':
        return 'Ubuntu Kernel'
    if path == 'assets/ubuntu/root.dat':
        return 'Ubuntu rootfs'
    if path.startswith('assets/mbot/'):
        return 'Bunny Runtime'
    if path.startswith('assets/mlkit-google-ocr-models/'):
        return 'ML Kit OCR'
    if path.startswith('lib/'):
        return 'Other native'
    if path.startswith(('assets/', 'res/')):
        return 'UI / static'
    return 'Other'


def normalize_signing_output(text: str) -> dict:
    return {
        'verifies': bool(re.search(r'^Verifies\s*$', text, re.M)) and 'DOES NOT VERIFY' not in text,
        'signers': [int(x) for x in re.findall(r'^Number of signers:\s*(\d+)\s*$', text, re.M)],
        'fingerprints': [normalize_fingerprint(x) for x in
                         re.findall(r'^Signer #\d+ certificate SHA-256 digest:\s*([0-9a-fA-F:]+)\s*$', text, re.M)],
        'dns': re.findall(r'^Signer #\d+ certificate DN:\s*(.+?)\s*$', text, re.M),
        'schemes': {m.group(1).lower(): m.group(2) == 'true' for m in re.finditer(
            r'^Verified using (v\d+(?:\.\d+)?) scheme[^\n]*:\s*(true|false)\s*$', text, re.M)},
    }


def verify_signature_and_tools(results: Results, apk: Path, build_info: dict, expect_cert: str,
                               tools: dict[str, Path]) -> None:
    command = [str(tools['apksigner']), 'verify', '--min-sdk-version', '23', '--verbose', '--print-certs', str(apk)]
    try:
        proc = subprocess.run(command, capture_output=True, text=True, timeout=180)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise UsageError('tool_execution_failed', f'apksigner: {exc}')
    results.metrics['signing'] = {'tool': str(tools['apksigner']), 'args': command[1:], 'exitCode': proc.returncode}
    if proc.returncode != 0:
        detail = f'exit {proc.returncode}'
        results.step('signature.verify', lambda: require(
            False, 'apk_signature_invalid', detail))
        return
    parsed = normalize_signing_output(proc.stdout)

    def verify_ok() -> None:
        for scheme in REQUIRED_SIGNING_SCHEMES:
            require(len(re.findall(r'^Verified using ' + scheme + r' scheme', proc.stdout, re.M)) == 1,
                    'missing_signing_scheme', scheme)
        require(parsed['verifies'], 'apk_signature_invalid', 'apksigner did not print Verifies')
        require(parsed['signers'] == [1], 'signer_count_invalid', str(parsed['signers']))
        require(len(parsed['fingerprints']) == 1, 'signer_count_invalid', 'expected one certificate')
        require(len(parsed['dns']) == 1, 'signer_count_invalid', 'certificate DN missing')
    results.step('signature.verify', verify_ok)

    def fingerprint() -> None:
        require(len(parsed['fingerprints']) == 1, 'signer_count_invalid')
        actual = parsed['fingerprints'][0]
        results.metrics['signing']['signerSha256'] = actual
        require(actual == expect_cert, 'signer_fingerprint_mismatch',
                f'expected {expect_cert} got {actual}')
        require(actual == normalize_fingerprint(build_info.get('certificateSHA256')),
                'signer_receipt_mismatch', 'APK certificate differs from BUILD-INFO')
        require(actual != OLD_DEBUG_CERT_SHA256, 'old_debug_certificate_forbidden')
    results.step('signature.fingerprint', fingerprint)

    def not_debug() -> None:
        require(len(parsed['dns']) == 1, 'signer_count_invalid', 'certificate DN missing')
        dn = parsed['dns'][0]
        require(not re.search(r'android\s+debug', dn, re.I), 'debug_signing_certificate')
    results.step('signature.not_debug_certificate', not_debug)

    def schemes() -> None:
        results.metrics['signing']['schemes'] = parsed['schemes']
        missing = [scheme for scheme in REQUIRED_SIGNING_SCHEMES if parsed['schemes'].get(scheme) is not True]
        require(not missing, 'missing_signing_scheme', ', '.join(missing))
    results.step('signature.schemes', schemes)



def verify_alignment(results, apk, tools):
    def zipalign_check() -> None:
        align_cmd = [str(tools['zipalign']), '-c', '-P', '16', '4', str(apk)]
        p = subprocess.run(align_cmd, capture_output=True, text=True, timeout=180)
        results.metrics['zipalign'] = {'tool': str(tools['zipalign']), 'args': align_cmd[1:], 'exitCode': p.returncode}
        require(p.returncode == 0, 'zipalign_check_failed',
                f'exit {p.returncode}')
    results.step('zip.zipalign', zipalign_check)


def verify_manifest(results: Results, apk: Path, tools: dict[str, Path], build_info: dict,
                    version_name: str) -> None:
    try:
        proc = subprocess.run([str(tools['apkanalyzer']), 'manifest', 'print', str(apk)],
                              capture_output=True, text=True, timeout=180)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise UsageError('tool_execution_failed', f'apkanalyzer: {exc}')
    results.metrics['manifestTools'] = {'tool': str(tools['apkanalyzer']), 'exitCode': proc.returncode}
    if proc.returncode != 0:
        results.step('manifest.tool', lambda: require(
            False, 'manifest_tool_failed', str(proc.returncode)))
        return
    try:
        root = parse_manifest_xml(proc.stdout)
    except CheckFail as exc:
        results.step('manifest.parse', lambda: (_ for _ in ()).throw(exc))
        return
    application = next((c for c in root if local_name(c.tag) == 'application'), None)
    if application is None:
        results.step('manifest.parse', lambda: require(False, 'manifest_parse_failed', 'application missing'))
        return
    zip_names = set(results.state.get('zip_names', []))
    package = root.get('package', '')
    version_name_actual = attr(root, 'versionName', '')
    version_code_raw = attr(root, 'versionCode', '')
    version_code_major = attr(root, 'versionCodeMajor')
    permissions_els = [c for c in root if local_name(c.tag) in ('uses-permission', 'uses-permission-sdk-23', 'uses-permission-sdk-m')]
    permissions = sorted({attr(c, 'name', '') for c in permissions_els if attr(c, 'name')})
    uses_sdk = next((c for c in root if local_name(c.tag) == 'uses-sdk'), None)
    components = [c for c in application if local_name(c.tag) in
                  ('activity', 'activity-alias', 'service', 'receiver', 'provider')]
    services = [c for c in components if local_name(c.tag) == 'service']

    results.metrics['manifest'] = {
        'package': package,
        'versionName': version_name_actual,
        'versionCode': version_code_raw,
        'versionCodeMajor': version_code_major,
        'split': root.get('split'),
        'debuggable': bool_attr(application, 'debuggable'),
        'testOnly': bool_attr(application, 'testOnly'),
        'extractNativeLibs': bool_attr(application, 'extractNativeLibs'),
        'allowBackup': bool_attr(application, 'allowBackup'),
        'permissions': permissions,
        'exported': sorted(
            f"{local_name(c.tag)}:{component_name(c)}" + ('@' + attr(c, 'permission') if attr(c, 'permission') else '')
            for c in components if bool_attr(c, 'exported') is True),
    }

    def package_check() -> None:
        require(len(root.findall('application')) == len(root.findall('uses-sdk')) == 1,
                'manifest_structure_invalid')
        require(all(c.tag == local_name(c.tag) for c in root), 'manifest_structure_invalid')
        require(package == EXPECTED_APPLICATION_ID, 'wrong_package',
                f'expected {EXPECTED_APPLICATION_ID} got {package}')
        require(package == build_info.get('package'), 'wrong_package', 'manifest differs from BUILD-INFO')
    results.step('manifest.package', package_check)

    def version_check() -> None:
        require(version_name_actual == version_name, 'wrong_version_name',
                f'expected {version_name} got {version_name_actual}')
        try:
            actual_code = int(version_code_raw, 0)
        except (TypeError, ValueError):
            raise CheckFail('wrong_version_code', f'invalid versionCode {version_code_raw!r}')
        require(actual_code == build_info.get('versionCode'), 'wrong_version_code',
                f'expected {build_info.get("versionCode")} got {actual_code}')
        require(version_code_major in (None, '', '0', '0x0'), 'version_code_major_nonzero', str(version_code_major))
        require('split' not in root.attrib, 'split_apk_forbidden', str(root.get('split')))
    results.step('manifest.version', version_check)

    def sdk_check() -> None:
        require(uses_sdk is not None, 'missing_uses_sdk')
        min_sdk = attr(uses_sdk, 'minSdkVersion')
        target_sdk = attr(uses_sdk, 'targetSdkVersion')
        require(int_or_none(min_sdk) == EXPECTED_MIN_SDK, 'sdk_version_mismatch',
                f'minSdk expected {EXPECTED_MIN_SDK} got {min_sdk}')
        require(int_or_none(target_sdk) == EXPECTED_TARGET_SDK, 'sdk_version_mismatch',
                f'targetSdk expected {EXPECTED_TARGET_SDK} got {target_sdk}')
    results.step('manifest.sdk', sdk_check)

    def flags_check() -> None:
        require(attr(application, 'debuggable', 'false') == 'false', 'debuggable_manifest')
        require(attr(application, 'testOnly', 'false') == 'false', 'test_only_manifest')
        require(bool_attr(application, 'extractNativeLibs') is False, 'extract_native_libs_not_false')
        require(bool_attr(application, 'allowBackup') is False, 'allow_backup_not_false')
        require(bool_attr(application, 'usesCleartextTraffic') is not True, 'cleartext_traffic_enabled')
        require(bool(attr(application, 'networkSecurityConfig')), 'missing_network_security_config')
    results.step('manifest.flags', flags_check)

    def permission_check() -> None:
        actual = set(permissions)
        usable = {attr(c, 'name') for c in permissions_els if attr(c, 'maxSdkVersion') is None}
        missing = sorted(REQUIRED_PERMISSIONS - usable)
        require(not missing, 'missing_permission', ', '.join(missing))
        forbidden_present = sorted(FORBIDDEN_PERMISSIONS & actual)
        require(not forbidden_present, 'forbidden_permission', ', '.join(forbidden_present))
    results.step('manifest.permissions', permission_check)

    def exported_check() -> None:
        unprotected = []
        for component in components:
            if bool_attr(component, 'exported') is not True:
                continue
            name = component_name(component).lstrip('.')
            short = name.rsplit('.', 1)[-1]
            protected = bool(attr(component, 'permission'))
            allowed = short in UNPROTECTED_EXPORTED or short.startswith('Launcher')
            if not protected and not allowed:
                unprotected.append(f'{local_name(component.tag)}:{component_name(component)}')
        require(not unprotected, 'unprotected_exported_component', ', '.join(unprotected))
    results.step('manifest.exported_components', exported_check)

    def find_services(suffix: str) -> list:
        return [s for s in services if component_matches(component_name(s), suffix)]

    def isolated_services() -> None:
        for suffix, process_suffix in (('runtime.IsolatedBotService', ':mbot_runtime'),
                                       ('isolation.SqliteBackupService', ':sqlite_backup')):
            matches = find_services(suffix)
            require(len(matches) == 1, 'unsafe_or_missing_service', suffix)
            service = matches[0]
            require(bool_attr(service, 'isolatedProcess') is True, 'unsafe_or_missing_service', suffix + ' isolatedProcess')
            require(bool_attr(service, 'exported') is False, 'unsafe_or_missing_service', suffix + ' exported')
            require(bool_attr(service, 'enabled') is not False, 'unsafe_or_missing_service', suffix + ' enabled')
            process = attr(service, 'process', '') or ''
            require(process == process_suffix or process.endswith(process_suffix), 'unsafe_or_missing_service',
                    f'{suffix} process={process}')
    results.step('manifest.isolated_services', isolated_services)

    def foreground_services() -> None:
        actual = set(permissions)
        require('android.permission.FOREGROUND_SERVICE' in actual, 'missing_permission', 'FOREGROUND_SERVICE')
        issues = []
        for service in services:
            types = foreground_types(service)
            if not types:
                continue
            name = component_name(service)
            if bool_attr(service, 'exported') is True:
                issues.append('exported foreground service ' + name)
            if 'microphone' in types:
                if 'android.permission.FOREGROUND_SERVICE_MICROPHONE' not in actual:
                    issues.append('missing FOREGROUND_SERVICE_MICROPHONE for ' + name)
                if 'android.permission.RECORD_AUDIO' not in actual:
                    issues.append('missing RECORD_AUDIO for ' + name)
            if 'specialUse' in types:
                props = child_properties(service)
                if not props.get('android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE'):
                    issues.append('missing specialUse subtype property for ' + name)
        require(not issues, 'foreground_service_config', '; '.join(issues))
        bot_runtime = find_services('runtime.BotRuntimeService')
        require(len(bot_runtime) == 1, 'missing_foreground_service', 'runtime.BotRuntimeService')
        require('specialUse' in foreground_types(bot_runtime[0]), 'foreground_service_config',
                'BotRuntimeService must declare specialUse')
    results.step('manifest.foreground_services', foreground_services)

    def compiled_xml(value, logical):
        if value == '@xml/' + logical:
            require('res/xml/' + logical + '.xml' in zip_names, 'missing_preview_payload', logical)
            return True
        if not value or not re.fullmatch(r'@ref/0x[0-9a-f]{8}', value):
            return False
        table = subprocess.check_output([tools['zipalign'].parent/'aapt2', 'dump', 'resources', apk],
                                        text=True, timeout=90)
        entry = re.search(r'(?m)^ +resource ' + value[5:] + ' xml/' + logical + r' *\n((?: +\(.*\) \(file\) res/[^ ]+\.xml type=XML\n)+)', table)
        if not entry or not entry[1].lstrip().startswith('() '):
            return False
        paths = re.findall(r'\(file\) (res/[^ ]+\.xml)', entry[1])
        with zipfile.ZipFile(apk) as z:
            return bool(paths) and all(n in zip_names and z.getinfo(n).file_size > 0 for n in paths)

    def accessibility_service() -> None:
        matches = find_services('bot.BunnyPhoneService')
        require(len(matches) == 1, 'missing_accessibility_service')
        service = matches[0]
        require(bool_attr(service, 'enabled') is False, 'accessibility_service_not_opt_in',
                'BunnyPhoneService must default to enabled=false')
        require(bool_attr(service, 'exported') is True, 'accessibility_service_config', 'exported=true required')
        require(attr(service, 'permission') == 'android.permission.BIND_ACCESSIBILITY_SERVICE',
                'accessibility_service_config', 'BIND_ACCESSIBILITY_SERVICE permission required')
        actions = set()
        for child in service:
            if local_name(child.tag) == 'intent-filter':
                for grand in child:
                    if local_name(grand.tag) == 'action' and attr(grand, 'name'):
                        actions.add(attr(grand, 'name'))
        require('android.accessibilityservice.AccessibilityService' in actions,
                'accessibility_service_config', 'accessibility intent-filter missing')
        meta = None
        for child in service:
            if local_name(child.tag) == 'meta-data' and attr(child, 'name') == 'android.accessibilityservice':
                meta = attr(child, 'resource')
        require(compiled_xml(meta, 'bunny_phone'), 'accessibility_service_config', str(meta))
    results.step('manifest.accessibility_service', accessibility_service)

    def ubuntu_worker() -> None:
        matches = find_services('bunny.ubuntu.WorkerService')
        require(len(matches) == 1, 'missing_ubuntu_worker_service')
        service = matches[0]
        require(bool_attr(service, 'enabled') is True, 'ubuntu_worker_disabled')
        require(bool_attr(service, 'exported') is False, 'ubuntu_worker_config', 'must not be exported')
        require(bool_attr(service, 'isolatedProcess') is True, 'ubuntu_worker_config', 'isolatedProcess=true required')
        process = attr(service, 'process', '') or ''
        require(process.endswith(':ubuntu_guest'), 'ubuntu_worker_config', f'process={process}')
    results.step('manifest.ubuntu_worker', ubuntu_worker)

    def duplex_services() -> None:
        for suffix in ('bot.duplex.engine.DuplexService', 'bot.SkydiveMicService'):
            matches = find_services(suffix)
            require(len(matches) == 1, 'missing_duplex_service', suffix)
            service = matches[0]
            require(bool_attr(service, 'exported') is False, 'duplex_service_config', suffix + ' must not be exported')
            require('microphone' in foreground_types(service), 'duplex_service_config',
                    suffix + ' must declare microphone foregroundServiceType')
    results.step('manifest.duplex_services', duplex_services)

    def overlay_service() -> None:
        matches = find_services('pet.PetOverlayService')
        require(len(matches) == 1, 'missing_overlay_service')
        service = matches[0]
        require(bool_attr(service, 'exported') is False, 'overlay_service_config', 'must not be exported')
        require('specialUse' in foreground_types(service), 'overlay_service_config', 'specialUse FGS required')
        props = child_properties(service)
        require(bool(props.get('android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE')), 'overlay_service_config',
                'specialUse subtype property required')
        require('android.permission.SYSTEM_ALERT_WINDOW' not in set(permissions), 'overlay_service_config',
                'accessibility overlay mode must not request SYSTEM_ALERT_WINDOW')
    results.step('manifest.overlay_service', overlay_service)

    def resource_files() -> None:
        network = attr(application, 'networkSecurityConfig') or ''
        require(compiled_xml(network, 'network_security_config'), 'missing_network_security_config', str(network))
    results.step('manifest.resources', resource_files)


def int_or_none(value):
    if value is None:
        return None
    if isinstance(value, int):
        return value
    try:
        return int(str(value).strip(), 0)
    except ValueError:
        return None


MAX_APK = 1536 << 20
PHONE = 'dsh-go/app/android/app/src/bunny/assets/bunny-plugins/phone-use.json'
PLUGIN = 'assets/bunny-plugins/phone-use.json'
JAR_SIGNATURE = re.compile(r'META-INF/(?:[^/]+\.(?:SF|RSA|DSA|EC)|SIG-[^/]+)', re.I)


def strict_json(data):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, 'duplicate_json_key')
            result[key] = value
        return result

    def invalid(_):
        raise CheckFail('invalid_json_number')
    return json.loads(data, object_pairs_hook=unique, parse_constant=invalid)


def pinned(name):
    return name.startswith((ABI, 'assets/mbot/', 'assets/ubuntu/',
                            'assets/mlkit-google-ocr-models/')) or name in (PLUGIN, 'assets/bunny-browser.js')


def dex_check(archive, item):
    # ART may rename or inline non-manifest classes. Validate the container
    # and its checksums without requiring those unstable descriptors.
    with archive.open(item) as stream:
        head = stream.read(112)
        require(len(head) == 112 and re.fullmatch(rb'dex\n0(?:35|37|38|39|40)\x00', head[:8])
                and struct.unpack_from('<III', head, 32) == (item.file_size, 112, 0x12345678),
                'dex_invalid', item.filename)
        checksum = zlib.adler32(head[12:])
        signature = hashlib.sha1(head[32:])  # DEX format checksum, not an identity pin
        while block := stream.read(1 << 20):
            checksum = zlib.adler32(block, checksum)
            signature.update(block)
        require(signature.digest() == head[12:32] and checksum == struct.unpack_from('<I', head, 8)[0],
                'dex_invalid', item.filename)


def entry_digest(raw, item):
    # ZipExtFile truncates at the declared file_size. Reject hidden tails,
    # including streams that expand beyond a forged central-directory size.
    raw.seek(data_offset(raw, item))
    remaining = item.compress_size
    inflater = zlib.decompressobj(-15) if item.compress_type == zipfile.ZIP_DEFLATED else None
    digest = hashlib.sha256()
    count = crc = 0
    while remaining:
        block = raw.read(min(65536, remaining))
        require(bool(block), 'zip_truncated')
        remaining -= len(block)
        while block:
            data = inflater.decompress(block, 1 << 20) if inflater else block
            count += len(data)
            require(count <= item.file_size, 'zip_size_mismatch', item.filename)
            crc = zlib.crc32(data, crc)
            digest.update(data)
            require(not inflater or not inflater.unused_data, 'zip_stream_tail')
            block = inflater.unconsumed_tail if inflater else b''
    require(not inflater or inflater.eof, 'zip_truncated')
    require(count == item.file_size and crc == item.CRC, 'zip_crc', item.filename)
    return digest.hexdigest()


def payload(apk, unsigned):
    require(apk.is_file() and not apk.is_symlink() and 22 <= apk.stat().st_size <= MAX_APK,
            'apk_size_or_type')
    with apk.open('rb') as raw:
        raw.seek(-22, 2)
        end = raw.tell()
        magic, disk, start, n, total, size, offset, comment = struct.unpack('<4s4H2IH', raw.read(22))
        require(magic == b'PK\x05\x06' and not (disk or start or comment) and
                0 < n == total <= 50000 and size <= 16 << 20 and offset + size == end and offset >= 16,
                'zip_directory_invalid')
        raw.seek(offset - 16)
        block_present = raw.read(16) == b'APK Sig Block 42'
        require(block_present != unsigned,
                'signed_input' if unsigned else 'missing_signing_block')
        with zipfile.ZipFile(apk) as archive:
            items = archive.infolist()
            require(archive.start_dir == offset and len(items) == total and min(i.header_offset for i in items) == 0,
                    'zip_directory_invalid')
            require(sum(i.file_size for i in items) <= MAX_UNPACKED, 'unpacked_budget_exceeded')
            seen = set()
            for item in items:
                name = item.filename
                require(name not in seen, 'duplicate_entry', name)
                seen.add(name)
                require(name == item.orig_filename and len(name) <= 1024 and
                        not re.search(r'[\\:\x00-\x1f\x7f]', name) and
                        all(s not in ('', '.', '..') for s in name.removesuffix('/').split('/')),
                        'unsafe_path', name)
                require(stat.S_IFMT(item.external_attr >> 16) in (0, stat.S_IFDIR if item.is_dir() else stat.S_IFREG)
                        and not item.flag_bits & ~0x80e and item.compress_type in (0, 8)
                        and (not item.is_dir() or item.file_size == 0), 'zip_entry_invalid', name)
                limit = {'assets/ubuntu/root.dat': 135 << 20, 'assets/ubuntu/kernel.dat': 64 << 20,
                         'AndroidManifest.xml': 4 << 20}.get(name, 256 << 20 if name.startswith(ABI)
                                                          else MAX_ENTRY_UNPACKED)
                require(item.file_size <= min(limit, MAX_ENTRY_UNPACKED), 'entry_size_exceeded', name)
                if unsigned:
                    require(not JAR_SIGNATURE.fullmatch(name), 'signed_input', name)
            if not unsigned:
                aliases = [name[:-3] for name in seen if re.fullmatch(r'META-INF/[^/]+[.]SF', name)]
                signatures = {name for name in seen if JAR_SIGNATURE.fullmatch(name)}
                require('META-INF/MANIFEST.MF' in seen and len(aliases) == 1 and len(signatures) == 2
                        and any(aliases[0] + ext in signatures for ext in ('.RSA', '.EC', '.DSA')),
                        'jar_signature_layout')
            result = {}
            for item in items:
                name = item.filename
                with archive.open(item):  # local name and overlap checks
                    pass
                raw.seek(item.header_offset + 6)
                flags, method, _, _, crc, packed, unpacked = struct.unpack('<4H3I', raw.read(20))
                require(flags == item.flag_bits and method == item.compress_type and
                        (flags & 8 or (crc, packed, unpacked) == (item.CRC, item.compress_size, item.file_size)),
                        'zip_header_mismatch', name)
                digest = entry_digest(raw, item)
                if not item.is_dir() and not JAR_SIGNATURE.fullmatch(name) and name != 'META-INF/MANIFEST.MF':
                    result[name] = (digest, item.file_size, item.compress_type)
            return result


def verify_inputs(results, apk, files, pins, repo):
    def check():
        actual = {name: value[0] for name, value in files.items() if pinned(name)}
        require(actual == pins, 'input_digest_mismatch',
                ', '.join(sorted(k for k in set(actual) | set(pins) if actual.get(k) != pins.get(k)))[:500])
        require(actual.get(PLUGIN) == sha256_file(repo / PHONE), 'plugin_source_mismatch')
        results.metrics['boundInputs'] = len(actual)
    results.step('payload.inputs', check)

    def dex():
        with zipfile.ZipFile(apk) as archive:
            names = {n for n in files if n.endswith('.dex')}
            require(names == {'classes.dex'} | {f'classes{i}.dex' for i in range(2, len(names) + 1)},
                    'dex_layout')
            for name in names:
                dex_check(archive, archive.getinfo(name))
    results.step('payload.dex', dex)


def checkout(args):
    repo = args.repo.resolve()
    def git(*cmd):
        return subprocess.check_output(['git', '-C', str(repo), *cmd], stderr=subprocess.DEVNULL, timeout=30)
    require(git('rev-parse', 'HEAD').decode().strip() == args.commit, 'checkout_mismatch')
    require(not git('diff', '--no-ext-diff', '--no-textconv', '--name-only', 'HEAD', '--',
                    'dsh-go/app', 'dsh-go/runtime'), 'dirty_product_sources')
    for path in [PHONE, 'dsh-go/app/pubspec.yaml', *(
            'dsh-go/runtime/bunny-ubuntu/' + p for p in (*UBUNTU_PIN_FILES, 'guest/init.py'))]:
        file = repo / path
        require(not file.is_symlink() and file.is_file() and file.resolve().is_relative_to(repo)
                and sha256_bytes(git('show', args.commit + ':' + path)) == sha256_file(file),
                'checkout_input_mismatch', path)
    require(repo_version_name(repo) == EXPECTED_VERSION_NAME, 'repo_version_mismatch')
    return repo


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise UsageError('invalid_arguments', message)


def parse_args(argv):
    p = Parser(allow_abbrev=False, description=__doc__)
    p.add_argument('--json', action='store_true', help='JSON is always emitted on stdout')
    p.add_argument('--mode', choices=['unsigned', 'signed'], required=True)
    for name in ('repo', 'unsigned-apk', 'inputs'):
        p.add_argument('--' + name, type=Path, required=True)
    for name in ('commit', 'unsigned-sha256', 'run-number', 'version-floor'):
        p.add_argument('--' + name, required=True)
    p.add_argument('--sdk', type=Path)
    p.add_argument('--signed-dir', type=Path)
    p.add_argument('--controller')
    p.add_argument('--run-id')
    p.add_argument('--cert-sha256')
    a = p.parse_args(argv)
    if not (is_hex(a.commit, 40, lower=True) and is_hex(a.unsigned_sha256, 64, lower=True)
            and re.fullmatch('[1-9][0-9]{0,9}', a.run_number) and int(a.run_number) <= 1100000000):
        p.error('invalid commit, unsigned SHA-256 or run number')
    if not re.fullmatch('0|[1-9][0-9]{0,9}', a.version_floor):
        p.error('invalid version floor')
    if a.mode == 'signed':
        if not (a.signed_dir and is_hex(a.controller, 40, lower=True) and
                re.fullmatch('[1-9][0-9]*', a.run_id or '') and is_hex(a.cert_sha256, 64, lower=True)
                and a.cert_sha256 != OLD_DEBUG_CERT_SHA256):
            p.error('signed requires directory, controller SHA, run ID and release certificate SHA-256')
    elif any(v is not None for v in (a.signed_dir, a.controller, a.run_id, a.cert_sha256)):
        p.error('signed options in unsigned mode')
    return a


def verify(args, results):
    repo = checkout(args)
    tools = resolve_tools(args.sdk)
    code = 1_000_000_000 + int(args.run_number)
    require(code > int(args.version_floor), 'version_rollback')
    results.metrics['source'] = dict(commit=args.commit, versionCode=code, versionFloor=int(args.version_floor),
                                     unsignedSHA256=args.unsigned_sha256)
    results.metrics['pins'] = dict(node=EXPECTED_NODE_SHA256, runtime=EXPECTED_RUNTIME_PIN,
                                   package=EXPECTED_APPLICATION_ID, versionName=EXPECTED_VERSION_NAME)
    require(args.inputs.is_file() and not args.inputs.is_symlink() and args.inputs.stat().st_size <= 4 << 20,
            'invalid_inputs')
    data = args.inputs.read_bytes()
    pins = strict_json(data)
    require(isinstance(pins, dict) and set(pins) == {'commit', 'files'} and pins['commit'] == args.commit
            and isinstance(pins['files'], dict) and pins['files']
            and all(is_hex(v, 64, lower=True) for v in pins['files'].values()), 'invalid_inputs')
    results.metrics['inputsSha256'] = sha256_bytes(data)
    apk = args.unsigned_apk.resolve()
    require(not args.unsigned_apk.is_symlink() and apk.is_file() and apk.stat().st_size <= MAX_APK,
            'apk_size_or_type')
    require(sha256_file(apk) == args.unsigned_sha256, 'unsigned_digest_mismatch')
    original = payload(apk, True)
    results.checks.append(dict(id='unsigned.integrity', status='pass'))
    build = dict(package=EXPECTED_APPLICATION_ID, versionCode=code)
    files = original
    if args.mode == 'signed':
        directory = locate_signed_dir(args.signed_dir)
        require(not directory.is_symlink(), 'signed_dir_layout_invalid')
        apk, build, sums, paths = load_receipts(directory.resolve())
        verify_receipts(results, apk, build, sums, args.cert_sha256, paths)
        expected = dict(commit=args.commit, controller=args.controller, run=args.run_id,
                        versionCode=code, unsignedSHA256=args.unsigned_sha256)
        results.step('receipt.origin', lambda: require(all(build[k] == v for k, v in expected.items()),
                                                      'build_origin_mismatch'))
        files = payload(apk, False)
        results.step('signature.payload', lambda: require(files == original, 'payload_changed'))
    else:
        results.metrics['apk'] = dict(name=apk.name, bytes=apk.stat().st_size, sha256=args.unsigned_sha256)
    if not static_checks(results, apk, repo):
        return
    verify_inputs(results, apk, files, pins['files'], repo)
    verify_alignment(results, apk, tools)
    verify_manifest(results, apk, tools, build, EXPECTED_VERSION_NAME)
    if args.mode == 'signed':
        verify_signature_and_tools(results, apk, build, args.cert_sha256, tools)
        require((apk, build, sums, paths) == load_receipts(directory.resolve()), 'receipt_changed')
        require(sha256_file(paths['BUILD-INFO.json']) == sums.get('BUILD-INFO.json'), 'sha256sums_mismatch')
    require(sha256_file(apk) == results.metrics['apk']['sha256'] and
            sha256_file(args.unsigned_apk) == args.unsigned_sha256, 'apk_changed_during_verification')


def main(argv=None):
    results = Results()
    mode = None
    status = 0
    try:
        args = parse_args(argv)
        mode = args.mode
        verify(args, results)
    except (CheckFail, UsageError) as exc:
        status = 2 if isinstance(exc, UsageError) else 1
        results.failures.append(dict(code=exc.code, detail=exc.detail[:500]))
    except (zipfile.BadZipFile, zlib.error, UnicodeError, ValueError, RecursionError, struct.error,
            TypeError, KeyError, OverflowError) as exc:
        status = 1
        results.failures.append(dict(code='invalid_artifact', detail=type(exc).__name__))
    except Exception as exc:
        status = 2
        results.failures.append(dict(code='verification_error', detail=type(exc).__name__))
    if results.failures and not status:
        status = 1
    print(json.dumps(dict(schema=REPORT_SCHEMA, passed=status == 0, mode=mode,
                          signatureVerified=mode == 'signed' and status == 0,
                          checks=results.checks, failures=results.failures, metrics=results.metrics,
                          warnings=results.warnings, summary=results.summary()), ensure_ascii=True))
    return status


if __name__ == '__main__':
    sys.exit(main())
