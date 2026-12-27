# SPDX-License-Identifier: AGPL-3.0-only
"""Fail closed on mismatched Flutter engines, AOT, or release signers."""
import hashlib
import os
from pathlib import Path
import re
import zipfile

import apk_inventory

ABI = 'lib/arm64-v8a/'
ASSETS = 'assets/flutter_assets/'
# Flutter 493b58a7, engine 95122026668d749d712dbdb069255e7385e5029f.
# Hash from byte 64 through the end of the final PT_LOAD. Stripping changes
# ELF section table offsets in the header and non-loaded trailing symbols.
ENGINES = {
    'debug': (38074400, '3c00141301e5b07f7cf0f4a18bacba5d7c90347f7947d296c4cbf60eca7316e0'),
    'profile': (12138816, '869080426c653dd77802b02b22dd6dbb13f5e0dfb174d365695b8294bde22706'),
    'release': (11344248, '2dd0297e33bbac5800badf3056477b5f5ce9aa60c858e04e9af89f914ea0a2d2'),
}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def signer(mode, actual):
    require(mode in ENGINES and re.fullmatch('[0-9a-f]{64}', actual), 'invalid_signer_or_mode')
    expected = os.environ.get('BUNNY_CERT_SHA256', '').lower()
    if mode == 'release':
        require(expected == actual, 'release_certificate_mismatch')
        return 'pinned preview release'
    require(expected != actual, 'release_key_on_debuggable_build')
    return 'debug (not an update identity)'


def apk_name(mode, commit):
    require(mode in ENGINES and re.fullmatch('[0-9a-f]{40}', commit), 'invalid_artifact_identity')
    suffix = '' if mode == 'debug' else mode.title()+'-'
    return f'Bunny-Mobile-ARM64-Preview-{suffix}{commit[:12]}.apk'


def aot_mode(data):
    exports = apk_inventory.elf(data)['dart_exports']
    snapshot = exports.get('_kDartSnapshotData')
    require(snapshot and not snapshot['executable'] and
            exports.get('_kDartSnapshotText', {}).get('executable'), 'missing_aot_snapshots')
    start = snapshot['offset']
    header = data[start:start+min(snapshot['size'], 1024)]
    # Pinned gen_snapshot: magic, length, kind, 32-byte version, NUL-terminated features.
    require(header[:4] == bytes.fromhex('f5f5dcdc') and
            header[20:52] == b'6b959e9909a17b8e29b0663a6d99e646', 'snapshot_version')
    features, terminator, _ = header[52:].partition(bytes(1))
    flags = features.split()
    require(terminator and b'arm64' in flags and b'android' in flags
            and flags[0] in (b'product', b'release'), 'snapshot_features')
    return 'release' if flags[0] == b'product' else 'profile'


def payload(z, mode):
    require(mode in ENGINES, 'invalid_mode')
    paths = z.namelist()
    require(len(paths) == len(set(paths)), 'duplicate_entry')
    for font in ('DshIcons.ttf', 'JetBrainsMono-Regular.ttf'):
        require(z.getinfo(ASSETS+'assets/fonts/'+font).file_size > 0, 'missing_font')
    for name, expected in {
        'libapp.so': mode != 'debug',
        'libvmservice_snapshot.so': mode == 'profile',
        'libflutter.so': True,
        'libVkLayer_khronos_validation.so': mode == 'debug',
    }.items():
        found = [p for p in paths if Path(p).name == name]
        require(found == ([ABI+name] if expected else []), 'wrong_mode_'+name)
    debug = [p for p in paths if Path(p).name in
             ('kernel_blob.bin', 'vm_snapshot_data', 'isolate_snapshot_data')]
    if mode == 'debug':
        require(ASSETS+'kernel_blob.bin' in debug, 'missing_debug_kernel')
    else:
        require(not debug and not any(Path(p).name.startswith('libVkLayer') for p in paths),
                'debug_payload_in_aot')
        require(aot_mode(z.read(ABI+'libapp.so')) == mode, 'wrong_snapshot_mode')
    return dict(aot=mode != 'debug', vmServiceSnapshot=mode == 'profile', debugAssets=debug)


def verify(path, mode):
    with zipfile.ZipFile(path) as z:
        info = payload(z, mode)
        end, expected = ENGINES[mode]
        with z.open(ABI+'libflutter.so') as f:
            digest = hashlib.sha256(f.read(end)[64:]).hexdigest()
        require(digest == expected, 'wrong_flutter_engine')
        return dict(**info, engineLoadSHA256=digest)


def merged(root, android, mode, permissions):
    require(mode in ENGINES, 'invalid_mode')
    app = root.find('application')
    debug = app.get(android+'debuggable', 'false')
    require(debug == ('false' if mode == 'release' else 'true'), 'manifest_debuggable')
    require(app.get(android+'extractNativeLibs') == 'false' and app.get(android+'allowBackup') == 'false',
            'unsafe_storage')
    require(app.get(android+'testOnly', 'false') == 'false', 'test_only')
    require(0 < int(root.get(android+'versionCode', '0')) <= 2100000000, 'version_code')
    required = set('''ACCESS_COARSE_LOCATION ACCESS_FINE_LOCATION ACCESS_NETWORK_STATE FOREGROUND_SERVICE
        FOREGROUND_SERVICE_SPECIAL_USE INTERNET POST_NOTIFICATIONS POST_PROMOTED_NOTIFICATIONS
        READ_CALENDAR RECEIVE_BOOT_COMPLETED RECORD_AUDIO REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
        REQUEST_INSTALL_PACKAGES SCHEDULE_EXACT_ALARM WAKE_LOCK'''.split())
    require({'android.permission.'+p for p in required} | {'com.android.alarm.permission.SET_ALARM'}
            <= set(permissions), 'permission_regression')
    for tag, suffix in [('service', '.runtime.BotRuntimeService'), ('receiver', '.runtime.BunnyWakeReceiver')]:
        matches = [c for c in app.findall(tag) if c.get(android+'name', '').endswith(suffix)]
        require(len(matches) == 1 and matches[0].get(android+'exported') == 'false'
                and matches[0].get(android+'enabled', 'true') == 'true', 'runtime_component')
        if tag == 'receiver':
            actions = {a.get(android+'name') for a in matches[0].findall('intent-filter/action')}
            require({'android.intent.action.'+n for n in ('BOOT_COMPLETED', 'TIME_SET',
                     'TIMEZONE_CHANGED', 'MY_PACKAGE_REPLACED')} |
                    {'android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED'} <= actions,
                    'missing_wake_actions')
