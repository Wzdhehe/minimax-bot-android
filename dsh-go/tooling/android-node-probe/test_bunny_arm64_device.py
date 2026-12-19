# SPDX-License-Identifier: AGPL-3.0-only
"""Host-only inspection fixtures. No SDK, APK build, adb or physical device."""
import hashlib
import runpy
import struct
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
runner = runpy.run_path(str(HERE / 'run-bunny-arm64-device.py'))
make_elf = runpy.run_path(str(HERE / 'test_arm64_node_consumer.py'))['make_elf']
PACKAGE = runner['PACKAGE']
SERVICE = runner['SERVICE']
COMMON = runner['common']
BADGING = f"package: name='{PACKAGE}' versionCode='1'\napplication-debuggable\n"
TREE = f"""  E: application
    E: service (line=10)
      A: android:name(0x01010003)="{SERVICE}" (Raw: "{SERVICE}")
      A: android:exported(0x01010010)=(type 0x12)0x0
      A: android:isolatedProcess(0x010103a9)=(type 0x12)0xffffffff
    E: service
      A: android:isolatedProcess(0x010103a9)=(type 0x12)0xffffffff
"""


class Arm64DeviceTest(unittest.TestCase):
    def test_exact_package_debug_and_service_attributes(self):
        check = runner['check_manifest']
        check(BADGING, TREE)
        check(BADGING, TREE.replace('(type 0x12)0xffffffff', 'true').replace('(type 0x12)0x0', 'false'))
        for badging, tree in [
            (BADGING.replace(PACKAGE, PACKAGE + '.other'), TREE),
            (BADGING.replace('application-debuggable', ''), TREE),
            (BADGING, TREE.replace('0xffffffff', '0x0', 1)),
            (BADGING, TREE.replace('0x0\n', '0xffffffff\n', 1)),
            (BADGING, TREE.replace(SERVICE, SERVICE + 'Other')),
        ]:
            with self.subTest(tree=tree), self.assertRaises(ValueError):
                check(badging, tree)

    def test_physical_serial_and_both_page_sizes(self):
        good = {'get-state': 'device', 'ro.kernel.qemu': '', 'ro.boot.qemu': '0',
                'ro.product.cpu.abi': 'arm64-v8a', 'sys.boot_completed': '1',
                'ro.build.version.sdk': '35', 'PAGE_SIZE': '4096'}
        check = runner['device']
        def output(*cmd):
            self.assertEqual(cmd[1:3], ('-s', 'phone1'))
            return props[cmd[-1]]
        with patch.object(COMMON, 'output', output):
            for serial in ('', None, 'emulator-5554', '-d', 'a b'):
                with self.assertRaises(ValueError):
                    check(HERE, serial)
            for size in ('4096', '16384'):
                props = {**good, 'PAGE_SIZE': size}
                self.assertEqual(check(HERE, 'phone1')[-1], 'phone1')
            for key, value in [('ro.kernel.qemu', '1'), ('ro.boot.qemu', '1'), ('get-state', 'offline'),
                               ('ro.product.cpu.abi', 'x86_64'), ('ro.build.version.sdk', '25'),
                               ('PAGE_SIZE', '8192'), ('sys.boot_completed', '0')]:
                props = {**good, key: value}
                with self.subTest(key=key), self.assertRaises(ValueError):
                    check(HERE, 'phone1')

    def test_boot_requires_fresh_peer_and_grants(self):
        check = runner['boot_complete']
        events = ['bot_assets_manifest_verified', 'bot_isolated_peer_verified', 'bot_grants_sent', 'bot_ready']
        def log(names):
            return '\n'.join('100.123  10  20 I MiniMaxBotRuntime: ' + name for name in names)
        self.assertTrue(check(log(events), 100))
        self.assertFalse(check(log(events), 101))
        self.assertFalse(check(log(events[1:]), 100))
        self.assertFalse(check(log(events[::-1]), 100))
        with self.assertRaisesRegex(RuntimeError, 'bot_runtime_exited'):
            check(log(events + ['bot_runtime_exited']), 100)

    def test_zip_and_all_elf_files_include_plugins(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'fixture.zip'
            prefix = 'lib/arm64-v8a/'
            asset = 'assets/mbot/third_party/demo/LICENSE'
            native = runner['product'].PRODUCT_JNI
            entries = {prefix + name: make_elf() for name in native | {'libmbot_runtime_files.so', 'libflutter.so'}}
            entries[asset] = b'license'
            summary = {'products': {k.replace('lib/', 'jniLibs/', 1): hashlib.sha256(v).hexdigest()
                                    for k, v in entries.items() if k == asset or k[len(prefix):] in native}}

            def check(changes, aligned=True, compressed=False):
                with zipfile.ZipFile(path, 'w') as z:
                    for key, data in {**entries, **changes}.items():
                        if data is None:
                            continue
                        info = zipfile.ZipInfo(key)
                        if aligned:
                            pad = -(z.fp.tell() + 30 + len(key) + 4) % 16384
                            info.extra = struct.pack('<HH', 0x1234, pad) + bytes(pad)
                        if compressed:
                            info.compress_type = zipfile.ZIP_DEFLATED
                        z.writestr(info, data)
                return runner['check_zip'](path, summary, {'libc.so'})

            self.assertEqual(check({}), len(native) + 2)
            plugin = prefix + 'libdemo.so'
            for changes, reason in [
                ({plugin: make_elf(machine=62)}, 'wrong_arm64_elf'),
                ({plugin: make_elf(align=4096)}, 'elf_not_16k'),
                ({plugin: make_elf(needed=('libmissing.so',))}, 'unresolved'),
                ({'lib/x86_64/libdemo.so': make_elf()}, 'foreign_abi'),
                ({prefix + 'libmbot_node_probe.so': make_elf()}, 'wrong_native'),
                ({prefix + 'libflutter.so': None}, 'wrong_native'),
                ({prefix + 'libnode.so': make_elf(api=22)}, 'mismatch'),
                ({asset: b'changed'}, 'mismatch'),
                ({asset: None}, 'unexpected_bunny_assets'),
                ({'assets/mbot/unexpected': b'other'}, 'unexpected_bunny_assets'),
            ]:
                with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, reason):
                    check(changes)
            with self.assertRaisesRegex(ValueError, 'compressed'):
                check({}, compressed=True)
            with self.assertRaisesRegex(ValueError, 'zip_not_16k'):
                check({}, aligned=False)

    def test_inspection_does_not_touch_a_device_and_wrong_signer_blocks_install(self):
        import sys
        env = runner['main'].__globals__
        args = ['runner', '--sdk', '.', '--apk', 'local.apk']
        with patch.dict(env, verify_apk=lambda *_: 'a' * 64, device=lambda *_: self.fail('device accessed')):
            with patch.object(sys, 'argv', args):
                runner['main']()
            with patch.object(sys, 'argv', args + ['--install', '--serial', 'phone1', '--certificate-sha256', 'b'*64]):
                with self.assertRaisesRegex(ValueError, 'unexpected_signer'):
                    runner['main']()

    def test_prepare_stages_arm64_only_and_publishes_after_verification(self):
        from unittest.mock import Mock
        env = runner['prepare'].__globals__
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            staged = root / 'build/bunny-preview/arm64-v8a'
            fake_here = root / 'tooling/android-node-probe'
            sqlite = root / 'sqlite.tgz'
            sqlite.write_bytes(b'fixture')
            product = Mock(PREPARED=root / 'inputs', ARM64_PREPARED=root / 'inputs/abi/arm64-v8a')
            product.document.return_value = dict(sha256=COMMON.digest(sqlite), esbuildVersion='0.28.2')
            consumer = Mock()
            record = dict(archiveSha256='e' * 64, ndkRevision='27.3.13750724')
            consumer.load_record.return_value = record, {}
            commands = []

            def run(argv, **kwargs):
                commands.append(argv)
                if argv[1].name == 'prepare-product.py':
                    Path(argv[argv.index('--output') + 1]).mkdir()

            with patch.dict(env, HERE=fake_here, STAGED=staged, product=product, consumer=consumer), \
                    patch.object(COMMON, 'sources', return_value=root), patch.object(COMMON, 'bundle_preview'), \
                    patch.object(COMMON, 'output', side_effect=['v24.22.2', '0.28.2'] * 2), \
                    patch.object(Path, 'is_file', return_value=True), patch.object(env['subprocess'], 'run', run):
                args = root, root / 'node.zip', sqlite, root
                product.verify.side_effect = RuntimeError('bad staged product')
                with self.assertRaisesRegex(RuntimeError, 'bad staged product'):
                    runner['prepare'](*args)
                self.assertFalse(staged.exists())
                commands.clear()
                product.verify.side_effect = None
                runner['prepare'](*args)
                self.assertTrue(staged.is_dir())
                consumer.check_archive.assert_called_with(args[1], record)
                self.assertEqual([cmd[1].name for cmd in commands], [
                    'prepare-arm64-node.py', 'prepare-sqlite.py', 'prepare-backup.py', 'prepare-product.py'])
                for cmd in commands[1::2]:
                    self.assertEqual(cmd[cmd.index('--abi') + 1], 'arm64-v8a')
                product_cmd = commands[-1]
                self.assertIn('--bunny-preview', product_cmd)
                self.assertEqual(product_cmd[product_cmd.index('--database-layout') + 1], 'primary+bunny')
                self.assertEqual(product_cmd[product_cmd.index('--source-build-sha') + 1], record['archiveSha256'])
                with self.assertRaisesRegex(ValueError, 'use_fresh_worktree'):
                    runner['prepare'](*args)
