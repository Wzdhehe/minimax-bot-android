# SPDX-License-Identifier: AGPL-3.0-only
"""Synthetic SDK and payloads only. No signing keys or real APKs."""
import contextlib
import io
import json
import runpy
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import warnings
import gzip

sys.path.insert(0, str(Path(__file__).resolve().parent))
import verify_release as gate
import synthetic_release as fx
import record_inputs


def change(name, data=None):
    return lambda entries: fx.replace_entry(entries, name, data, remove=data is None)


def boot_change(key):
    def edit(entries):
        path = 'assets/ubuntu/boot.json'
        boot = json.loads(next(data for n, data, _ in entries if n == path))
        boot[key] = ['stale'] if key == 'preinstalled' else {}
        change(path, json.dumps(boot).encode())(entries)
    return edit


class Gate(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=fx.REPO, text=True).strip()
        self.entries = fx.standard_entries()
        self.pins = self.root / 'inputs.json'
        self.pins.write_text(json.dumps(dict(commit=self.commit, files={
            n: gate.sha256_bytes(data) for n, data, _ in self.entries if gate.pinned(n)})))
        self.unsigned = self.root / 'unsigned.apk'
        fx.write_apk(self.unsigned, self.entries)

    def check(self, code=None, *, mode='signed', extra=(), info=None, edit=None,
              unsigned_edit=None, node_pin=None, prepare=None, status=None, **kwargs):
        if unsigned_edit:
            entries = list(self.entries)
            unsigned_edit(entries)
            fx.write_apk(self.unsigned, entries)

        def receipt(row):
            row.update(commit=self.commit, unsignedSHA256=gate.sha256_file(self.unsigned))
            row.update(info or {})

        def sign(entries):
            entries.extend([('META-INF/' + name, b'synthetic', False)
                            for name in ('MANIFEST.MF', 'BUNNY.SF', 'BUNNY.RSA')])
            if edit:
                edit(entries)
        f = fx.Fixture(self.root, apk_filename=f'Bunny-arm64-{fx.VERSION_CODE}-{self.commit[:12]}.apk',
                       build_info_edit=receipt, entries_edit=sign, **kwargs)
        if prepare:
            prepare(f)
        args = ['--mode', mode, '--repo', str(fx.REPO), '--sdk', str(f.sdk),
                '--unsigned-apk', str(self.unsigned), '--unsigned-sha256', gate.sha256_file(self.unsigned),
                '--inputs', str(self.pins), '--commit', self.commit, '--run-number', '18', '--version-floor', '1000000000']
        if mode == 'signed':
            args += ['--signed-dir', str(f.signed_arg), '--cert-sha256', fx.CERT,
                     '--controller', fx.CONTROLLER, '--run-id', '1234567890']
        with (patch.object(gate, 'EXPECTED_NODE_SHA256', node_pin or f.node_sha),
              patch.object(gate, 'image_pin', return_value=gate.sha256_bytes(fx.IMAGE)),
              patch.object(gate, 'guest_files', return_value={'init': gate.sha256_bytes(b'synthetic-init')}),
              contextlib.redirect_stdout(io.StringIO()) as out):
            rc = gate.main(args + list(extra))
        result = json.loads(out.getvalue())
        self.assertEqual(rc, status if status is not None else int(bool(code)), result.get('failures'))
        self.assertEqual(result['passed'], not code)
        self.assertEqual(result['signatureVerified'], not code and mode == 'signed')
        if code:
            self.assertIn(code, [e['code'] for e in result['failures']])
        return f, result

    def test_real_contract(self):
        policy = runpy.run_path(str(fx.REPO / '.github/bunny-release/release.py'))
        self.assertEqual(gate.B_REQUIRED_PREVIEW, policy['REQUIRED'])
        self.assertEqual(gate.EXPECTED_NODE_SHA256, policy['NODE'])
        self.assertEqual(gate.PINNED_NODE_ARCHIVE_SHA256, policy['ARCHIVE'])
        self.assertEqual(gate.OLD_DEBUG_CERT_SHA256, policy['OLD_CERT'])
        self.assertEqual(len(gate.image_pin(fx.REPO)), 64)
        self.assertIn('init', gate.guest_files(fx.REPO))

    def test_unsigned_signed_and_r8(self):
        f, _ = self.check(mode='unsigned')
        self.assertFalse((f.tools_dir / 'apksigner.args').exists())
        f, r = self.check(nested=True)
        self.assertIn('--min-sdk-version\n23\n', (f.tools_dir / 'apksigner.args').read_text())
        self.assertEqual((f.tools_dir / 'zipalign.args').read_text().split()[:4], ['-c', '-P', '16', '4'])
        self.assertNotEqual(r['metrics']['apk']['sha256'], gate.sha256_file(self.unsigned))

    def test_signature(self):
        for v in ('v1', 'v2', 'v3'):
            self.check('missing_signing_scheme', **{'signing_' + v: False})
        self.check('apk_signature_invalid', signing_exit=1)
        self.check('debug_signing_certificate', signing_dn='CN=Android Debug')
        self.check('signer_fingerprint_mismatch', signing_fingerprint='c' * 64)
        self.check('signer_count_invalid', signing_text=fx.signing_output().replace('signers: 1','signers: 2'))
        self.check('invalid_arguments', extra=['--cert-sha256', 'REPLACE'], status=2)

    def test_payload(self):
        for name in sorted(gate.B_REQUIRED_PREVIEW | gate.EXTRA_REQUIRED_PREVIEW):
            with self.subTest(name=name):
                self.check('missing_preview_payload', edit=change(name))
        for name in ('assets/bunny-plugins/phone-use.json', 'assets/mbot/runtime.mjs',
                     gate.OCR_DIR + 'Hani_ctc/optical/conv_model.fb', gate.ABI + 'libu2a.so'):
            self.check('input_digest_mismatch', edit=change(name, b'replaced'))
        self.check('foreign_abi', edit=lambda e: e.append(('lib/x86/a.so', fx.make_elf(), True)))
        self.check('elf_abi', edit=change(gate.ABI + 'libapp.so', fx.make_elf()[:18] + b'\x03\0' + fx.make_elf()[20:]))
        self.check('dex_invalid', edit=change('classes.dex', b'fake'))
        self.check('payload_changed', edit=lambda e: e.append(('META-INF/extra', b'bad', False)))
        self.check('debug_dart_payload_present', edit=lambda e: e.append(('assets/flutter_assets/kernel_blob.bin', b'bad', False)))

    def test_manifest(self):
        for code, xml in [('wrong_package', fx.manifest_xml(package=fx.PACKAGE+'.mbot')),
                          ('wrong_version_code', fx.manifest_xml(code=12262101)),
                          ('wrong_version_name', fx.manifest_xml(version='2')),
                          ('missing_permission', fx.manifest_xml().replace('android.permission.INTERNET','com.fake.INTERNET')),
                          ('missing_permission', fx.manifest_xml().replace('android:name="android.permission.INTERNET"', 'name="android.permission.INTERNET"')),
                          ('split_apk_forbidden', fx.manifest_xml().replace('<manifest ', '<manifest split="other" '))]:
            self.check(code, manifest_text=xml)

    def test_pipeline_receipt(self):
        fields = dict(versionName='1.0.9', runNumber=18, versionBase=1_000_000_000)
        self.check(info=fields)
        for key, value in [('versionName', '0.0.0'), ('runNumber', 19), ('versionBase', 0)]:
            self.check('build_info_invalid', info={**fields, key: value})

    def test_receipts(self):
        for field, value in [('commit', self.commit[:12] + 'f'*28), ('controller', 'a'*40),
                             ('unsignedSHA256', 'a'*64), ('run','123'), ('versionCode', 1000000017)]:
            self.check('build_origin_mismatch', info={field: value})
        self.check('sha256sums_mismatch', prepare=lambda f: f.build_info_path.write_text(json.dumps(f.build_info)))
        self.check('apk_sha256_mismatch', info={'sha256':'a'*64})
        self.check('duplicate_json_key', prepare=lambda f: f.build_info_path.write_text('{"run":1,"run":2}'))
        self.check('wrong_artifact_name', prepare=lambda f: f.apk.rename(f.base_dir / 'wrong.apk'))

    def test_icu_and_aot(self):
        self.check('node_library_digest_mismatch', edit=change(gate.ABI + 'libnode.so', fx.make_elf()))
        self.check('node_icu_missing', edit=change(gate.ABI + 'libnode.so', fx.make_elf()),
                   node_pin=gate.sha256_bytes(fx.make_elf()))
        self.check('missing_aot_snapshot', edit=change(gate.ABI + 'libapp.so', fx.make_elf()))
        self.check('empty_preview_payload', edit=change(gate.PLUGIN, b''))
        self.check('unexpected_payload', edit=lambda e: e.append(('assets/private.key', b'fake', False)))
        self.check('runtime_asset_hash_mismatch', edit=change('assets/mbot/runtime.mjs', b'X' * next(
            len(data) for n, data, _ in self.entries if n == 'assets/mbot/runtime.mjs')))

    def test_origin(self):
        self.check('version_rollback', extra=['--version-floor', str(fx.VERSION_CODE)])
        self.check('checkout_mismatch', extra=['--commit', '0' * 40])
        self.check('unsigned_digest_mismatch', extra=['--unsigned-sha256', '0' * 64])
        self.check('invalid_arguments', extra=['--run-number', '1100000001'], status=2)
        self.check('invalid_arguments', extra=['--cert-sha256', gate.OLD_DEBUG_CERT_SHA256], status=2)
        self.check('jar_signature_layout', edit=lambda e: e.append(('META-INF/OTHER.SF', b'bad', False)))

    def test_isolation(self):
        for old, new, reason in (
            ('debuggable="false"', 'debuggable="true"', 'debuggable_manifest'),
            ('testOnly="false"', 'testOnly="true"', 'test_only_manifest'),
            ('allowBackup="false"', 'allowBackup="true"', 'allow_backup_not_false'),
            ('isolatedProcess="true"', 'isolatedProcess="false"', 'unsafe_or_missing_service'),
            ('enabled="false"', 'enabled="true"', 'accessibility_service_not_opt_in'),
            (':ubuntu_guest', ':other', 'ubuntu_worker_config'),
            ('<manifest ', '<manifest android:versionCodeMajor="1" ', 'version_code_major_nonzero'),
            ('<application ', '<uses-permission-sdk-23 android:name="android.permission.SYSTEM_ALERT_WINDOW"/>'
             '<application ', 'forbidden_permission'),
            ('android.permission.INTERNET"', 'android.permission.INTERNET" android:maxSdkVersion="21"',
             'missing_permission'),
        ):
            with self.subTest(reason=reason):
                self.check(reason, manifest_edit=lambda text: text.replace(old, new))

    def test_staging(self):
        for name, data, _ in self.entries:
            if gate.pinned(name):
                path = self.root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
        self.assertEqual(record_inputs.inventory(self.root / 'assets', self.root / gate.ABI),
                         json.loads(self.pins.read_text())['files'])
        (self.root / gate.PLUGIN).unlink()
        with self.assertRaises(ValueError):
            record_inputs.inventory(self.root / 'assets', self.root / gate.ABI)

    def test_production_cli(self):
        f, _ = self.check(mode='unsigned')
        cli = Path(__file__).with_name('verify-release-ci.sh')
        result = subprocess.run(['bash', cli, '--mode', 'unsigned', '--repo', fx.REPO, '--sdk', f.sdk,
                                 '--unsigned-apk', self.unsigned, '--unsigned-sha256', gate.sha256_file(self.unsigned),
                                 '--inputs', self.pins, '--commit', self.commit, '--run-number', '18',
                                 '--version-floor', '0'], capture_output=True)
        self.assertEqual(result.returncode, 1)
        self.assertEqual([e['code'] for e in json.loads(result.stdout)['failures']], ['node_library_digest_mismatch', 'ubuntu_image_pin_mismatch'])
        bad = subprocess.run(['bash', cli, '--expect', 'legacy'], capture_output=True)
        self.assertEqual(bad.returncode, 2)
        self.assertFalse(json.loads(bad.stdout)['passed'])

    def test_guest_scripts(self):
        blob = subprocess.check_output(['zstd', '-qdc'], input=fx.root_data(()))
        for expected, error in [({'init': '0'*64}, 'guest_input_mismatch'),
                                ({'other': '0'*64}, 'guest_inputs_missing')]:
            with self.assertRaisesRegex(gate.CheckFail, error + '|init'):
                gate.scan_guest(io.BytesIO(blob), expected, [])
        with self.assertRaisesRegex(gate.CheckFail, 'guest_packages_mismatch'):
            gate.scan_guest(io.BytesIO(blob), {}, ['absent==1'])

    def test_ubuntu(self):
        self.check('ubuntu_kernel_not_gzip', edit=change('assets/ubuntu/kernel.dat', b'wrong'))
        self.check('ubuntu_asset_hash_mismatch', edit=change('assets/ubuntu/kernel.dat', gzip.compress(fx.IMAGE[:-1]+b'Q')))
        root = next(d for n, d, _ in self.entries if n == 'assets/ubuntu/root.dat')
        self.check('ubuntu_asset_hash_mismatch', edit=change('assets/ubuntu/root.dat', root[:-1] + b'X'))
        for field in ('build_inputs','preinstalled','guest_sha256'):
            self.check('ubuntu_boot_pins_mismatch', edit=boot_change(field))
        self.check('ubuntu_kernel_invalid', edit=change('assets/ubuntu/kernel.dat', bytes.fromhex('1f8b00')))
        self.check('ubuntu_asset_size_mismatch', edit=change('assets/ubuntu/root.dat', b'bad'))

    def test_forged_ubuntu_manifest(self):
        def change_both(entries):
            kernel = fx.IMAGE + b'changed'
            path = 'assets/ubuntu/boot.json'
            boot = json.loads(next(d for n, d, _ in entries if n == path))
            boot['files']['Image'] = dict(bytes=len(kernel), sha256=gate.sha256_bytes(kernel))
            change(path, json.dumps(boot).encode())(entries)
            change('assets/ubuntu/kernel.dat', gzip.compress(kernel))(entries)
        self.check('ubuntu_image_pin_mismatch', edit=change_both)

    def test_tools(self):
        self.check('missing_android_tool', tools=False, status=2)
        self.check('missing_android_tool', status=2, prepare=lambda f:
                   f.tools_dir.rename(f.tools_dir.with_name('37.0.0')))
        self.check('zipalign_check_failed', zipalign_exit=1)
        self.check('invalid_arguments', extra=['--expect','old.json'], status=2)

    def test_signature_block(self):
        fx.add_block(self.unsigned)
        self.check('signed_input', mode='unsigned')

    def test_symlink_and_local_name(self):
        data = bytearray(self.unsigned.read_bytes())
        central = struct.unpack_from('<I', data, len(data)-6)[0]
        struct.pack_into('<I', data, central+38, 0o120777 << 16)
        self.unsigned.write_bytes(data)
        self.check('zip_entry_invalid', mode='unsigned')
        fx.write_apk(self.unsigned, self.entries)
        self.unsigned.write_bytes(self.unsigned.read_bytes().replace(b'AndroidManifest.xml', b'XndroidManifest.xml', 1))
        self.check('invalid_artifact', mode='unsigned')

    def test_container(self):
        for name in ('../file', '/absolute', 'a//b', 'a/./b', 'C:/bad', 'x\\y'):
            self.check('unsafe_path', edit=lambda e: e.append((name, b'x', False)))
        with warnings.catch_warnings():
            warnings.simplefilter('ignore', UserWarning)
            self.check('duplicate_entry', edit=lambda e: e.append(e[0]))
        with patch.object(gate, 'MAX_UNPACKED', 1024):
            self.check('unpacked_budget_exceeded')
        with patch.object(gate, 'MAX_ENTRY_UNPACKED', 1024):
            self.check('entry_size_exceeded')
        self.check('signed_input', mode='unsigned', unsigned_edit=lambda e: e.append(('META-INF/DEBUG.SF',b'x',False)))
        fx.write_apk(self.unsigned, self.entries)
        data = self.unsigned.read_bytes()
        self.unsigned.write_bytes(data.replace(b'flutter-engine-fixture', b'flutter-engine-corrupt'))
        self.check('zip_crc', mode='unsigned')

if __name__ == '__main__':
    unittest.main()
