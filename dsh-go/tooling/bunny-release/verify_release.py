#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Independent Bunny V20.2 Release APK verifier.

This tool is intentionally separate from the arm64 Debug admission rules in
dsh-go/tooling/bunny-arm64. It never signs, modifies or admits an APK on its
own: it is a read-only gate for a Release artifact plus an explicit
expectation file. Missing expectations or missing Android SDK tools fail
closed with exit code 2; a failed verification exits 1.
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
import struct
import subprocess
import sys
import zipfile
import zlib
from pathlib import Path
import xml.etree.ElementTree as ET

ANDROID = '{http://schemas.android.com/apk/res/android}'
ABI = 'lib/arm64-v8a/'
PAGE = 16384
REPORT_SCHEMA = 'bunny-release-verification-v1'
EXPECT_SCHEMA_VERSION = 1
MAX_ENTRY_UNPACKED = 512 * 1024 * 1024
MAX_UNPACKED = 2 * 1024 * 1024 * 1024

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
REVIEW_RE = re.compile(
    r'(^|/)(\.gradle|\.dart_tool|\.git|\.npm|\.cache|__pycache__|coverage|tests?|fixtures|examples)(/|$)|'
    r'\.(map|debug|dSYM)$', re.I
)

DEFAULT_FORBIDDEN_PERMISSIONS = [
    'android.permission.WRITE_SECURE_SETTINGS',
    'android.permission.MANAGE_EXTERNAL_STORAGE',
    'android.permission.READ_PHONE_STATE',
    'android.permission.READ_EXTERNAL_STORAGE',
    'android.permission.WRITE_EXTERNAL_STORAGE',
    'moe.shizuku.manager.permission.API_V23',
]
BASE_REQUIRED_PERMISSIONS = [
    'android.permission.INTERNET',
    'android.permission.RECEIVE_BOOT_COMPLETED',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_SPECIAL_USE',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.WAKE_LOCK',
]
REQUIRED_RUNTIME_ASSETS = {
    'bootstrap': 'bootstrap.cjs',
    'runtime': 'runtime.mjs',
    'filesystem': 'filesystem.mjs',
    'resources': 'resources.json',
    'sqlite-wrapper': 'sqlite-wrapper.cjs',
}
PRODUCT_JNI = [
    'libnode.so', 'libc++_shared.so', 'libmbot_sqlite_probe.so',
    'libmbot_sqlite_backup.so', 'libmbot_node_runtime.so', 'libmbot_runtime_files.so',
]
CORE_NATIVE = PRODUCT_JNI + ['libflutter.so', 'libapp.so']
UBUNTU_NATIVE = ['libbunny-qemu.so', 'libbunny_vm_bridge.so']
UNPROTECTED_EXPORTED = {
    'MainActivity', 'links.LinkTrampolineActivity', 'share.ShareActivity',
    'accounts.McpCallbackActivity',
}
OCR_MARKERS = [
    'Lcom/google/mlkit/vision/text/TextRecognition;',
    'Lcom/google/mlkit/vision/text/TextRecognizer;',
    'Lcom/google/mlkit/vision/text/chinese/ChineseTextRecognizerOptions;',
    'Lcom/google/android/gms/tasks/Tasks;',
    'Lio/github/ccch1mneyyy/dsh_app/bot/PhoneOcr;',
]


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


def normalize_fingerprint(value: str) -> str:
    cleaned = re.sub(r'[^0-9a-fA-F]', '', value or '')
    return cleaned.lower()


def is_hex(value: object, length: int) -> bool:
    return isinstance(value, str) and re.fullmatch(r'[0-9a-fA-F]{%d}' % length, value) is not None


def short_permission(value: str) -> str:
    return value.rsplit('.', 1)[-1]


def version_key(path: Path):
    parts = re.findall(r'\d+', path.name)
    return tuple(int(p) for p in parts) if parts else (0,)


def expect_object(value, where: str, allowed: set[str]) -> dict:
    if not isinstance(value, dict):
        raise UsageError('invalid_expectations', where + ' must be an object')
    extra = sorted(set(value) - allowed)
    if extra:
        raise UsageError('invalid_expectations', 'unexpected keys in ' + where + ': ' + ', '.join(extra))
    return value


def load_expectations(path: Path) -> dict:
    try:
        raw = json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError:
        raise UsageError('expectations_missing', str(path))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise UsageError('invalid_expectations', f'{path}: {exc}')
    top_allowed = {
        'schemaVersion', 'applicationId', 'versionName', 'versionCode', 'minVersionCode',
        'sha256', 'signerSha256', 'requiredSigningSchemes', 'minSdk', 'targetSdk',
        'runtime', 'forbiddenPermissions', 'requiredPermissions', 'maxBytes',
    }
    data = expect_object(raw, 'expectations', top_allowed)
    if data.get('schemaVersion') != EXPECT_SCHEMA_VERSION:
        raise UsageError('invalid_expectations', 'schemaVersion must be 1')
    package = data.get('applicationId')
    if not isinstance(package, str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+', package):
        raise UsageError('invalid_expectations', 'applicationId must be a valid Android package id')
    version_name = data.get('versionName')
    if not isinstance(version_name, str) or not version_name.strip() or any(c.isspace() for c in version_name):
        raise UsageError('invalid_expectations', 'versionName must be a non-empty token')
    version_code = data.get('versionCode')
    min_version_code = data.get('minVersionCode')
    if version_code is None and min_version_code is None:
        raise UsageError('invalid_expectations', 'one of versionCode or minVersionCode is required')
    for label, value in (('versionCode', version_code), ('minVersionCode', min_version_code)):
        if value is not None and (not isinstance(value, int) or isinstance(value, bool) or value <= 0):
            raise UsageError('invalid_expectations', label + ' must be a positive integer')
    signer = normalize_fingerprint(data.get('signerSha256', ''))
    if not re.fullmatch(r'[0-9a-f]{64}', signer):
        raise UsageError('invalid_expectations', 'signerSha256 must be a 64-hex SHA-256 release certificate fingerprint')
    schemes = data.get('requiredSigningSchemes', ['v2', 'v3'])
    if not isinstance(schemes, list) or not schemes or any(s not in {'v1', 'v2', 'v3'} for s in schemes):
        raise UsageError('invalid_expectations', 'requiredSigningSchemes must contain v1/v2/v3 entries')
    schemes = sorted(set(schemes))
    min_sdk = data.get('minSdk', 26)
    target_sdk = data.get('targetSdk', 36)
    for label, value in (('minSdk', min_sdk), ('targetSdk', target_sdk)):
        if not isinstance(value, int) or isinstance(value, bool) or value < 1:
            raise UsageError('invalid_expectations', label + ' must be a positive integer')
    sha = data.get('sha256')
    if sha is not None and not is_hex(sha, 64):
        raise UsageError('invalid_expectations', 'sha256 must be null or 64 hex characters')
    runtime_raw = data.get('runtime')
    runtime = expect_object(runtime_raw, 'runtime', {
        'pinCommit', 'databaseLayout', 'nodeLibrarySha256', 'requireOcr', 'requireUbuntu',
        'requireAccessibility', 'requireOverlay', 'requireBrowser', 'requireDuplex', 'overlayMode',
    })
    pin = runtime.get('pinCommit')
    if not is_hex(pin, 40):
        raise UsageError('invalid_expectations', 'runtime.pinCommit must be a 40-hex commit id')
    layout = runtime.get('databaseLayout')
    if layout not in ('primary', 'primary+bunny'):
        raise UsageError('invalid_expectations', 'runtime.databaseLayout must be primary or primary+bunny')
    node_sha = normalize_fingerprint(runtime.get('nodeLibrarySha256', ''))
    if not re.fullmatch(r'[0-9a-f]{64}', node_sha):
        raise UsageError('invalid_expectations', 'runtime.nodeLibrarySha256 must be the reviewed libnode.so SHA-256')
    overlay_mode = runtime.get('overlayMode', 'accessibility')
    if overlay_mode not in ('accessibility', 'system-alert-window'):
        raise UsageError('invalid_expectations', 'runtime.overlayMode must be accessibility or system-alert-window')
    flags = {}
    for name in ('requireOcr', 'requireUbuntu', 'requireAccessibility', 'requireOverlay',
                 'requireBrowser', 'requireDuplex'):
        value = runtime.get(name, True)
        if not isinstance(value, bool):
            raise UsageError('invalid_expectations', 'runtime.' + name + ' must be boolean')
        flags[name] = value
    forbidden = list(DEFAULT_FORBIDDEN_PERMISSIONS)
    if overlay_mode == 'accessibility':
        forbidden.append('android.permission.SYSTEM_ALERT_WINDOW')
    extra_forbidden = data.get('forbiddenPermissions', [])
    if not isinstance(extra_forbidden, list) or any(not isinstance(p, str) or not p for p in extra_forbidden):
        raise UsageError('invalid_expectations', 'forbiddenPermissions must be a list of permission names')
    forbidden.extend(extra_forbidden)
    required = list(BASE_REQUIRED_PERMISSIONS)
    if flags['requireDuplex']:
        required += ['android.permission.FOREGROUND_SERVICE_MICROPHONE', 'android.permission.RECORD_AUDIO']
    if overlay_mode == 'system-alert-window':
        required.append('android.permission.SYSTEM_ALERT_WINDOW')
    extra_required = data.get('requiredPermissions', [])
    if not isinstance(extra_required, list) or any(not isinstance(p, str) or not p for p in extra_required):
        raise UsageError('invalid_expectations', 'requiredPermissions must be a list of permission names')
    required.extend(extra_required)
    max_bytes = data.get('maxBytes')
    if max_bytes is not None and (not isinstance(max_bytes, int) or isinstance(max_bytes, bool) or max_bytes <= 0):
        raise UsageError('invalid_expectations', 'maxBytes must be null or a positive integer')
    return {
        'applicationId': package,
        'versionName': version_name,
        'versionCode': version_code,
        'minVersionCode': min_version_code,
        'sha256': sha.lower() if sha else None,
        'signerSha256': signer,
        'requiredSigningSchemes': schemes,
        'minSdk': min_sdk,
        'targetSdk': target_sdk,
        'runtime': {
            'pinCommit': pin.lower(),
            'databaseLayout': layout,
            'nodeLibrarySha256': node_sha,
            'overlayMode': overlay_mode,
            **flags,
        },
        'forbiddenPermissions': sorted(set(forbidden)),
        'requiredPermissions': sorted(set(required)),
        'maxBytes': max_bytes,
    }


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
        except Exception as exc:  # keep deterministic fail-closed diagnostics
            self.failures.append({'check': check_id, 'code': 'internal_error',
                                  'detail': f'{type(exc).__name__}: {exc}'[:1200]})
            self.checks.append({'id': check_id, 'status': 'fail'})
        else:
            self.checks.append({'id': check_id, 'status': 'pass'})

    def warn(self, code: str, detail: str = '') -> None:
        self.warnings.append({'code': code, 'detail': detail[:1200]})

    def summary(self) -> dict:
        return {
            'checks': len(self.checks),
            'failedChecks': sum(1 for c in self.checks if c['status'] == 'fail'),
            'failures': len(self.failures),
            'warnings': len(self.warnings),
        }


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
    if path.startswith('lib/'):
        return 'Other native'
    if path.startswith(('assets/', 'res/')):
        return 'UI / static'
    return 'Other'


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
    icu = sorted({m.decode('ascii') for m in re.findall(rb'icudt\d+_dat', data)})
    return {'load_alignment': min(loads), 'debug_bytes': debug_bytes,
            'static_symbols_bytes': symbols_bytes, 'icu_embedded': icu}


def static_checks(results: Results, apk: Path, expect: dict, expected_sha: str | None) -> bool:
    size = apk.stat().st_size
    digest = sha256_file(apk)
    results.metrics['apk'] = {'bytes': size, 'sha256': digest}
    if expected_sha is not None:
        results.step('apk.sha256', lambda: require(
            digest == expected_sha.lower(), 'apk_sha256_mismatch', f'expected {expected_sha.lower()} got {digest}'))
    else:
        results.warn('sha256_not_pinned', 'No expected SHA-256 supplied; computed digest only. Pass sha256 in expectations or --expected-sha256 for release publication.')
    if expect['maxBytes'] is not None:
        results.step('apk.size_budget', lambda: require(
            size <= expect['maxBytes'], 'apk_over_budget', f'{size} > {expect["maxBytes"]}'))
    try:
        package = zipfile.ZipFile(apk)
    except (OSError, zipfile.BadZipFile) as exc:
        results.step('zip.open', lambda: require(False, 'zip_open_failed', str(exc)))
        return False

    with package:
        def integrity() -> None:
            try:
                bad = package.testzip()
            except (OSError, zipfile.BadZipFile, zlib.error) as exc:
                raise CheckFail('zip_crc', str(exc))
            require(bad is None, 'zip_crc', str(bad))
        results.step('zip.integrity', integrity)

        items = package.infolist()
        results.state['zip_names'] = [item.filename for item in items]
        files = [item for item in items if not item.is_dir()]

        def names_check() -> None:
            seen = set()
            for item in items:
                name = item.filename
                require(name not in seen, 'duplicate_entry', name)
                seen.add(name)
                require(not name.startswith('/') and '\\' not in name and '..' not in name.split('/'),
                        'unsafe_path', name)
        results.step('zip.names', names_check)

        def payload_check() -> None:
            for item in files:
                lower = item.filename.lower()
                require(lower.endswith(FORBIDDEN_SUFFIXES) is False, 'unexpected_payload', item.filename)
                require('/.gradle/' not in lower and not lower.startswith('.gradle/'), 'unexpected_payload', item.filename)
        results.step('zip.payload', payload_check)

        def abi_check() -> None:
            for item in files:
                name = item.filename
                if name.startswith('lib/'):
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

        def size_check() -> None:
            unpacked = sum(item.file_size for item in files)
            require(unpacked <= MAX_UNPACKED, 'unpacked_budget_exceeded', str(unpacked))
            for item in files:
                require(item.file_size <= MAX_ENTRY_UNPACKED, 'entry_size_exceeded', item.filename)
        results.step('zip.size_budget', size_check)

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

        def review_check() -> None:
            candidates = [item.filename for item in files if REVIEW_RE.search(item.filename)]
            if candidates:
                results.warn('review_paths', ', '.join(candidates[:20]))
        results.step('zip.review_paths', review_check)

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

        names = set(item.filename for item in files)

        def flutter_aot() -> None:
            require(ABI + 'libapp.so' in names, 'missing_flutter_aot', ABI + 'libapp.so')
            require(ABI + 'libflutter.so' in names, 'missing_native_library', ABI + 'libflutter.so')
            require('assets/flutter_assets' in names or any(n.startswith('assets/flutter_assets/') for n in names),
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
            for name in CORE_NATIVE:
                require(name in lib_names, 'missing_native_library', name)
            require('libmbot_node_probe.so' not in lib_names, 'unexpected_node_probe_library')
            if expect['runtime']['requireUbuntu']:
                for name in UBUNTU_NATIVE:
                    require(name in lib_names, 'missing_ubuntu_native_library', name)
                require(any(re.fullmatch(r'libu[0-9a-f]{2}\.so', name) for name in lib_names),
                        'missing_ubuntu_dependency_library')
        results.step('native.libraries', required_native)

        def elf_check() -> None:
            native_info = results.metrics.setdefault('native', {})
            for item in libs:
                name = item.filename[len(ABI):]
                try:
                    info = elf_info(package.read(item))
                except CheckFail as exc:
                    raise CheckFail(exc.code, name + ': ' + exc.detail)
                native_info[name] = info
            results.metrics['nativeCount'] = len(libs)
        results.step('native.elf', elf_check)

        def node_check() -> None:
            node_item = next((item for item in libs if item.filename == ABI + 'libnode.so'), None)
            require(node_item is not None, 'missing_native_library', 'libnode.so')
            node_bytes = package.read(node_item)
            digest = sha256_bytes(node_bytes)
            info = results.metrics.get('native', {}).get('libnode.so')
            require(isinstance(info, dict), 'native_elf_failed', 'libnode.so')
            info['sha256'] = digest
            require(digest == expect['runtime']['nodeLibrarySha256'], 'node_library_digest_mismatch',
                    f'expected {expect["runtime"]["nodeLibrarySha256"]} got {digest}')
            if expect['runtime'].get('requireNodeIcu', True):
                require(bool(re.search(rb'icudt\d+_dat', node_bytes)), 'node_icu_missing')
        results.step('native.node', node_check)

        def runtime_manifest() -> None:
            manifest_item = next((item for item in files if item.filename == 'assets/mbot/product-manifest.json'), None)
            require(manifest_item is not None, 'missing_runtime_manifest', 'assets/mbot/product-manifest.json')
            require(manifest_item.file_size <= 1024 * 1024, 'oversized_runtime_manifest')
            try:
                manifest = json.loads(package.read(manifest_item))
            except (UnicodeError, json.JSONDecodeError) as exc:
                raise CheckFail('runtime_manifest_invalid', str(exc))
            require(manifest.get('schemaVersion') == 1, 'runtime_manifest_invalid', 'schemaVersion')
            require(manifest.get('abi') == 'arm64-v8a', 'runtime_manifest_invalid', 'abi')
            require(manifest.get('pinCommit') == expect['runtime']['pinCommit'], 'runtime_pin_mismatch',
                    f'expected {expect["runtime"]["pinCommit"]} got {manifest.get("pinCommit")}')
            require(manifest.get('databaseLayout') == expect['runtime']['databaseLayout'], 'runtime_layout_mismatch',
                    f'expected {expect["runtime"]["databaseLayout"]} got {manifest.get("databaseLayout")}')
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
                require(row.get('bytes') == item.file_size, 'runtime_asset_size_mismatch', path)
                actual = sha256_bytes(package.read(item))
                require(actual == row['sha256'].lower(), 'runtime_asset_hash_mismatch', path)
            notices = 'assets/mbot/THIRD-PARTY-NOTICES.txt'
            require(notices in names and package.getinfo(notices).file_size > 0, 'missing_legal_assets', notices)
        results.step('runtime.assets', runtime_manifest)

        def ubuntu_assets() -> None:
            if not expect['runtime']['requireUbuntu']:
                return
            ubuntu = [item for item in files if item.filename.startswith('assets/ubuntu/')]
            want = {'assets/ubuntu/' + n for n in ('boot.json', 'kernel.dat', 'root.dat')}
            require({item.filename for item in ubuntu} == want, 'ubuntu_assets_invalid',
                    str(sorted(item.filename for item in ubuntu)))
            boot_item = package.getinfo('assets/ubuntu/boot.json')
            require(boot_item.file_size <= 1024 * 1024, 'oversized_boot_manifest')
            try:
                boot = json.loads(package.read(boot_item))
            except (UnicodeError, json.JSONDecodeError) as exc:
                raise CheckFail('ubuntu_boot_invalid', str(exc))
            require(isinstance(boot, dict) and boot.get('abi') == 'arm64-v8a' and boot.get('format') == 3,
                    'ubuntu_boot_invalid')
            require(is_hex(boot.get('guest_sha256'), 64), 'ubuntu_boot_invalid', 'guest_sha256')
            require(isinstance(boot.get('build_inputs'), dict) and boot['build_inputs'], 'ubuntu_boot_invalid', 'build_inputs')
            require(isinstance(boot.get('preinstalled'), list) and boot['preinstalled'], 'ubuntu_boot_invalid', 'preinstalled')
            entries = boot.get('files')
            require(isinstance(entries, dict) and {'Image', 'root.zst'} <= set(entries), 'ubuntu_boot_invalid', 'files')
            image = entries['Image']
            root = entries['root.zst']
            for label, row in (('Image', image), ('root.zst', root)):
                require(isinstance(row, dict) and isinstance(row.get('bytes'), int) and row['bytes'] > 0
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
                head = stream.read(2)
                require(head == b'\x1f\x8b', 'ubuntu_kernel_not_gzip')
            with package.open(kernel_item) as stream:
                try:
                    with gzip.GzipFile(fileobj=stream) as gz:
                        length = 0
                        hasher = hashlib.sha256()
                        while True:
                            chunk = gz.read(1024 * 1024)
                            if not chunk:
                                break
                            length += len(chunk)
                            hasher.update(chunk)
                except (OSError, EOFError) as exc:
                    raise CheckFail('ubuntu_kernel_invalid', str(exc))
                require(hasher.hexdigest() == image['sha256'].lower(), 'ubuntu_asset_hash_mismatch', 'kernel.dat')
                require(length == image['bytes'], 'ubuntu_asset_size_mismatch', 'kernel.dat')
        results.step('ubuntu.assets', ubuntu_assets)

        dex_items = [item for item in files if re.fullmatch(r'classes\d*\.dex', item.filename)]
        dex_blobs = [(item.filename, package.read(item)) for item in dex_items]
        results.metrics['dex'] = {'files': len(dex_items), 'bytes': sum(len(blob) for _, blob in dex_blobs)}

        def marker_present(marker: str) -> bool:
            needle = marker.encode('ascii')
            return any(needle in blob for _, blob in dex_blobs)

        def feature_classes() -> None:
            markers = []
            if expect['runtime']['requireOcr']:
                markers += OCR_MARKERS
            if expect['runtime']['requireBrowser']:
                markers += ['Lio/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser;',
                            'Lio/github/ccch1mneyyy/dsh_app/bot/BrowserPage;']
                require('assets/bunny-browser.js' in names, 'missing_browser_asset', 'assets/bunny-browser.js')
                require(package.getinfo('assets/bunny-browser.js').file_size > 0, 'missing_browser_asset')
            if expect['runtime']['requireDuplex']:
                markers += ['Lio/github/ccch1mneyyy/dsh_app/bot/duplex/engine/DuplexService;',
                            'Lio/github/ccch1mneyyy/dsh_app/bot/SkydiveBridge;',
                            'Lio/github/ccch1mneyyy/dsh_app/bot/SkydiveMicService;']
            if expect['runtime']['requireAccessibility'] or (
                    expect['runtime']['requireOverlay'] and expect['runtime']['overlayMode'] == 'accessibility'):
                markers += ['Lio/github/ccch1mneyyy/dsh_app/bot/BunnyPhoneService;']
            if expect['runtime']['requireOverlay']:
                markers += ['Lio/github/ccch1mneyyy/dsh_app/pet/PetOverlayService;']
            if expect['runtime']['requireUbuntu']:
                markers += ['Lbunny/ubuntu/WorkerService;',
                            'Lio/github/ccch1mneyyy/dsh_app/ubuntu/UbuntuChannel;']
            missing = [m for m in markers if not marker_present(m)]
            require(not missing, 'feature_class_missing', ', '.join(missing))
        results.step('features.classes', feature_classes)

    return True


def normalize_signing_output(text: str) -> dict:
    return {
        'verifies': bool(re.search(r'^Verifies\s*$', text, re.M)) and 'DOES NOT VERIFY' not in text,
        'signers': [int(x) for x in re.findall(r'^Number of signers:\s*(\d+)\s*$', text, re.M)],
        'fingerprints': [normalize_fingerprint(x) for x in
                         re.findall(r'^Signer #\d+ certificate SHA-256 digest:\s*([0-9a-fA-F:]+)\s*$', text, re.M)],
        'dns': re.findall(r'^Signer #\d+ certificate DN:\s*(.+?)\s*$', text, re.M),
        'schemes': {m.group(1).lower(): m.group(2) == 'true' for m in re.finditer(
            r'Verified using (v\d+(?:\.\d+)?) scheme[^\n]*:\s*(true|false)', text)},
    }


def verify_signature(results: Results, apk: Path, expect: dict, apksigner: Path) -> None:
    command = [str(apksigner), 'verify', '--verbose', '--print-certs', str(apk)]
    try:
        proc = subprocess.run(command, capture_output=True, text=True, timeout=180)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise UsageError('tool_execution_failed', f'apksigner: {exc}')
    results.metrics['signing'] = {'tool': str(apksigner), 'exitCode': proc.returncode}
    if proc.returncode != 0:
        detail = (proc.stdout + '\n' + proc.stderr).strip().splitlines()
        results.step('signature.verify', lambda: require(
            False, 'apk_signature_invalid', ' | '.join(detail[:3]) or f'exit {proc.returncode}'))
        return
    parsed = normalize_signing_output(proc.stdout)

    def verify_ok() -> None:
        require(parsed['verifies'], 'apk_signature_invalid', 'apksigner did not print Verifies')
        require(parsed['signers'] in ([], [1]), 'signer_count_invalid', str(parsed['signers']))
        require(len(parsed['fingerprints']) == 1, 'signer_count_invalid', 'expected one certificate')
    results.step('signature.verify', verify_ok)

    def fingerprint() -> None:
        require(len(parsed['fingerprints']) == 1, 'signer_count_invalid')
        actual = parsed['fingerprints'][0]
        results.metrics['signing']['signerSha256'] = actual
        require(actual == expect['signerSha256'], 'signer_fingerprint_mismatch',
                f'expected {expect["signerSha256"]} got {actual}')
    results.step('signature.fingerprint', fingerprint)

    def not_debug() -> None:
        require(len(parsed['dns']) == 1, 'signer_count_invalid', 'certificate DN missing')
        results.metrics['signing']['certificateDn'] = parsed['dns'][0]
        require(not re.search(r'(^|,)\s*CN=Android Debug\s*(,|$)', parsed['dns'][0], re.I),
                'debug_signing_certificate', parsed['dns'][0])
    results.step('signature.not_debug_certificate', not_debug)

    def schemes() -> None:
        results.metrics['signing']['schemes'] = parsed['schemes']
        missing = [s for s in expect['requiredSigningSchemes'] if parsed['schemes'].get(s) is not True]
        require(not missing, 'missing_signing_scheme', ', '.join(missing))
    results.step('signature.schemes', schemes)


def resolve_tool(sdk: Path | None, name: str) -> Path | None:
    candidates: list[Path] = []
    roots = [sdk] if sdk is not None else []
    for env in ('ANDROID_HOME', 'ANDROID_SDK_ROOT'):
        value = os.environ.get(env)
        if value:
            roots.append(Path(value))
    for root in roots:
        if name == 'apksigner':
            build_tools = root / 'build-tools'
            if build_tools.is_dir():
                for version in sorted(build_tools.iterdir(), key=version_key, reverse=True):
                    if version.is_dir():
                        candidates.append(version / ('apksigner.bat' if os.name == 'nt' else 'apksigner'))
        elif name == 'apkanalyzer':
            cmdline = root / 'cmdline-tools'
            if cmdline.is_dir():
                for version in sorted(cmdline.iterdir(), key=version_key, reverse=True):
                    if version.is_dir():
                        candidates.append(version / 'bin' / ('apkanalyzer.bat' if os.name == 'nt' else 'apkanalyzer'))
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    found = shutil.which(name)
    if found:
        return Path(found)
    return None


def local_name(tag: str) -> str:
    return tag.split('}', 1)[1] if '}' in tag else tag


def attr(element, name: str, default=None):
    key = ANDROID + name
    if key in element.attrib:
        return element.attrib[key]
    if name in element.attrib:
        return element.attrib[name]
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


def component_matches(actual: str, suffix: str) -> bool:
    suffix = suffix.lstrip('.')
    return actual == suffix or actual == '.' + suffix or actual.endswith('.' + suffix) or actual.endswith(suffix)


def foreground_types(service) -> set[str]:
    value = attr(service, 'foregroundServiceType')
    if not value:
        return set()
    names = set()
    numeric = {'dataSync': 1, 'mediaPlayback': 2, 'phoneCall': 4, 'location': 8, 'connectedDevice': 16,
               'mediaProjection': 32, 'camera': 64, 'microphone': 128, 'health': 256,
               'remoteMessaging': 512, 'systemExempted': 1024, 'shortService': 2048,
               'specialUse': 1073741824}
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


def component_name(element) -> str:
    return attr(element, 'name', '') or ''


def parse_manifest_xml(xml_text: str):
    text = xml_text.lstrip('\ufeff').strip()
    start = text.find('<')
    require(start >= 0, 'manifest_parse_failed', 'apkanalyzer printed no XML')
    try:
        root = ET.fromstring(text[start:])
    except ET.ParseError as exc:
        raise CheckFail('manifest_parse_failed', str(exc))
    require(local_name(root.tag) == 'manifest', 'manifest_parse_failed', 'root is not manifest')
    return root


def verify_manifest(results: Results, apk: Path, expect: dict, apkanalyzer: Path) -> None:
    try:
        proc = subprocess.run([str(apkanalyzer), 'manifest', 'print', str(apk)],
                              capture_output=True, text=True, timeout=180)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise UsageError('tool_execution_failed', f'apkanalyzer: {exc}')
    results.metrics['manifestTools'] = {'tool': str(apkanalyzer), 'exitCode': proc.returncode}
    if proc.returncode != 0:
        results.step('manifest.tool', lambda: require(
            False, 'manifest_tool_failed', (proc.stderr or proc.stdout).strip()[:500] or str(proc.returncode)))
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

    package = attr(root, 'package', '')
    version_name = attr(root, 'versionName', '')
    version_code_raw = attr(root, 'versionCode', '')
    permissions_els = [c for c in root if local_name(c.tag) in ('uses-permission', 'uses-permission-sdk-23')]
    permissions = sorted({attr(c, 'name', '') for c in permissions_els if attr(c, 'name')})
    uses_sdk = next((c for c in root if local_name(c.tag) == 'uses-sdk'), None)
    components = [c for c in application if local_name(c.tag) in
                  ('activity', 'activity-alias', 'service', 'receiver', 'provider')]
    services = [c for c in components if local_name(c.tag) == 'service']

    results.metrics['manifest'] = {
        'package': package,
        'versionName': version_name,
        'versionCode': version_code_raw,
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
        require(package == expect['applicationId'], 'wrong_package',
                f'expected {expect["applicationId"]} got {package}')
    results.step('manifest.package', package_check)

    def version_check() -> None:
        require(version_name == expect['versionName'], 'wrong_version_name',
                f'expected {expect["versionName"]} got {version_name}')
        try:
            actual_code = int(version_code_raw, 0)
        except (TypeError, ValueError):
            raise CheckFail('wrong_version_code', f'invalid versionCode {version_code_raw!r}')
        if expect['versionCode'] is not None:
            require(actual_code == expect['versionCode'], 'wrong_version_code',
                    f'expected {expect["versionCode"]} got {actual_code}')
        if expect['minVersionCode'] is not None:
            require(actual_code >= expect['minVersionCode'], 'wrong_version_code',
                    f'expected >= {expect["minVersionCode"]} got {actual_code}')
    results.step('manifest.version', version_check)

    def sdk_check() -> None:
        require(uses_sdk is not None, 'missing_uses_sdk')
        min_sdk = attr(uses_sdk, 'minSdkVersion')
        target_sdk = attr(uses_sdk, 'targetSdkVersion')
        require(bool_attr_or_int(min_sdk) == expect['minSdk'], 'sdk_version_mismatch',
                f'minSdk expected {expect["minSdk"]} got {min_sdk}')
        require(bool_attr_or_int(target_sdk) == expect['targetSdk'], 'sdk_version_mismatch',
                f'targetSdk expected {expect["targetSdk"]} got {target_sdk}')
    results.step('manifest.sdk', sdk_check)

    def debuggable_check() -> None:
        require(bool_attr(application, 'debuggable') is not True, 'debuggable_manifest')
        require(bool_attr(application, 'testOnly') is not True, 'test_only_manifest')
    results.step('manifest.debuggable', debuggable_check)

    def packaging_check() -> None:
        require(bool_attr(application, 'extractNativeLibs') is False, 'extract_native_libs_not_false')
        require(bool_attr(application, 'allowBackup') is False, 'allow_backup_not_false')
        require(bool_attr(application, 'usesCleartextTraffic') is not True, 'cleartext_traffic_enabled')
        require(bool(attr(application, 'networkSecurityConfig')), 'missing_network_security_config')
    results.step('manifest.packaging', packaging_check)

    def permission_check() -> None:
        actual_short = {short_permission(p): p for p in permissions}
        missing = [p for p in expect['requiredPermissions'] if short_permission(p) not in actual_short]
        require(not missing, 'missing_permission', ', '.join(missing))
        forbidden_present = [p for p in expect['forbiddenPermissions'] if short_permission(p) in actual_short]
        require(not forbidden_present, 'forbidden_permission', ', '.join(sorted(forbidden_present)))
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
        fs_permissions = {short_permission(p) for p in permissions}
        require('FOREGROUND_SERVICE' in fs_permissions, 'missing_permission', 'FOREGROUND_SERVICE')
        issues = []
        for service in services:
            types = foreground_types(service)
            if not types:
                continue
            name = component_name(service)
            if bool_attr(service, 'exported') is True:
                issues.append('exported foreground service ' + name)
            if 'microphone' in types:
                if 'FOREGROUND_SERVICE_MICROPHONE' not in fs_permissions:
                    issues.append('missing FOREGROUND_SERVICE_MICROPHONE for ' + name)
                if 'RECORD_AUDIO' not in fs_permissions:
                    issues.append('missing RECORD_AUDIO for ' + name)
            if 'specialUse' in types:
                props = child_properties(service)
                value = props.get('android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE')
                if not value:
                    issues.append('missing specialUse subtype property for ' + name)
        require(not issues, 'foreground_service_config', '; '.join(issues))
        bot_runtime = find_services('runtime.BotRuntimeService')
        require(len(bot_runtime) == 1, 'missing_foreground_service', 'runtime.BotRuntimeService')
        require('specialUse' in foreground_types(bot_runtime[0]), 'foreground_service_config',
                'BotRuntimeService must declare specialUse')
    results.step('manifest.foreground_services', foreground_services)

    need_accessibility = (expect['runtime']['requireAccessibility'] or
                          (expect['runtime']['requireOverlay'] and expect['runtime']['overlayMode'] == 'accessibility'))

    def accessibility_service() -> None:
        if not need_accessibility:
            return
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
        require(bool(meta), 'accessibility_service_config', 'accessibility meta-data resource missing')
        if isinstance(meta, str) and meta.startswith('@xml/'):
            resource = 'res/xml/' + meta[len('@xml/'):] + '.xml'
            require(resource in zip_names, 'accessibility_config_missing', resource)
    results.step('manifest.accessibility_service', accessibility_service)

    def ubuntu_worker() -> None:
        if not expect['runtime']['requireUbuntu']:
            return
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
        if not expect['runtime']['requireDuplex']:
            return
        for suffix in ('bot.duplex.engine.DuplexService', 'bot.SkydiveMicService'):
            matches = find_services(suffix)
            require(len(matches) == 1, 'missing_duplex_service', suffix)
            service = matches[0]
            require(bool_attr(service, 'exported') is False, 'duplex_service_config', suffix + ' must not be exported')
            require('microphone' in foreground_types(service), 'duplex_service_config',
                    suffix + ' must declare microphone foregroundServiceType')
    results.step('manifest.duplex_services', duplex_services)

    def overlay_service() -> None:
        if not expect['runtime']['requireOverlay']:
            return
        matches = find_services('pet.PetOverlayService')
        require(len(matches) == 1, 'missing_overlay_service')
        service = matches[0]
        require(bool_attr(service, 'exported') is False, 'overlay_service_config', 'must not be exported')
        require('specialUse' in foreground_types(service), 'overlay_service_config', 'specialUse FGS required')
        props = child_properties(service)
        require(bool(props.get('android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE')), 'overlay_service_config',
                'specialUse subtype property required')
        if expect['runtime']['overlayMode'] == 'accessibility':
            require('SYSTEM_ALERT_WINDOW' not in {short_permission(p) for p in permissions},
                    'overlay_service_config', 'accessibility overlay mode must not request SYSTEM_ALERT_WINDOW')
            require(need_accessibility, 'overlay_service_config', 'accessibility overlay requires accessibility service')
        else:
            require('SYSTEM_ALERT_WINDOW' in {short_permission(p) for p in permissions},
                    'overlay_service_config', 'system-alert-window overlay mode requires permission')
    results.step('manifest.overlay_service', overlay_service)

    def resource_files() -> None:
        network = attr(application, 'networkSecurityConfig') or ''
        if isinstance(network, str) and network.startswith('@xml/'):
            resource = 'res/xml/' + network[len('@xml/'):] + '.xml'
            require(resource in zip_names, 'missing_network_security_config', resource)
    results.step('manifest.resources', resource_files)


def bool_attr_or_int(value):
    if value is None:
        return None
    if isinstance(value, int):
        return value
    text = str(value).strip()
    try:
        return int(text, 0)
    except ValueError:
        return None


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description='Independent Bunny V20.2 Release APK verifier (fail-closed; read-only).')
    parser.add_argument('--apk', required=True, type=Path)
    parser.add_argument('--expect', required=True, type=Path, help='release expectations JSON')
    parser.add_argument('--sdk', type=Path, help='Android SDK root (defaults to ANDROID_HOME/ANDROID_SDK_ROOT or PATH)')
    parser.add_argument('--out', type=Path, help='write JSON verification report')
    parser.add_argument('--expected-sha256', help='override/check expected APK SHA-256 (64 hex)')
    parser.add_argument('--json', action='store_true', help='print report JSON on stdout')
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    report = {'schema': REPORT_SCHEMA, 'passed': False, 'failures': [], 'warnings': [], 'checks': [], 'metrics': {}}
    try:
        expect = load_expectations(args.expect)
        expected_sha = args.expected_sha256
        if expected_sha is not None:
            if not re.fullmatch(r'[0-9a-fA-F]{64}', expected_sha):
                raise UsageError('invalid_expected_sha256', 'expected SHA-256 must be 64 hex characters')
            expected_sha = expected_sha.lower()
            if expect['sha256'] is not None and expect['sha256'] != expected_sha:
                raise UsageError('conflicting_sha256', 'expectation sha256 and --expected-sha256 differ')
        else:
            expected_sha = expect['sha256']
        if not args.apk.is_file():
            raise UsageError('apk_missing', str(args.apk))
        apksigner = resolve_tool(args.sdk, 'apksigner')
        apkanalyzer = resolve_tool(args.sdk, 'apkanalyzer')
        missing_tools = [name for name, tool in (('apksigner', apksigner), ('apkanalyzer', apkanalyzer)) if tool is None]
        if missing_tools:
            raise UsageError('missing_android_tool',
                             'Android SDK tools not found: ' + ', '.join(missing_tools) +
                             ' (pass --sdk or set ANDROID_HOME)')
        report['expectations'] = {
            'path': str(args.expect),
            'sha256': sha256_file(args.expect),
            'applicationId': expect['applicationId'],
            'versionName': expect['versionName'],
        }
        report['tools'] = {'apksigner': str(apksigner), 'apkanalyzer': str(apkanalyzer)}
        results = Results()
        opened = static_checks(results, args.apk, expect, expected_sha)
        if opened:
            verify_signature(results, args.apk, expect, apksigner)
            verify_manifest(results, args.apk, expect, apkanalyzer)
        report['checks'] = results.checks
        report['failures'] = results.failures
        report['warnings'] = results.warnings
        report['metrics'] = results.metrics
        report['summary'] = results.summary()
        report['passed'] = not results.failures
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        if args.json:
            print(json.dumps(report, ensure_ascii=False, indent=2))
        else:
            if report['passed']:
                print('RELEASE VERIFY PASS', expect['applicationId'], expect['versionName'],
                      'sha256', report['metrics'].get('apk', {}).get('sha256', '?'))
            else:
                print('RELEASE VERIFY FAIL', len(results.failures), 'failure(s)')
                for failure in results.failures[:20]:
                    print(' -', failure['code'], ':', failure['detail'])
            if results.warnings:
                print('Warnings:', len(results.warnings), '(see JSON report)')
        return 0 if report['passed'] else 1
    except UsageError as exc:
        report['error'] = {'code': exc.code, 'detail': exc.detail}
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print(f'RELEASE VERIFY ERROR: {exc.code}: {exc.detail}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
