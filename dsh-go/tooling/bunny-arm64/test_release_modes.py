# SPDX-License-Identifier: AGPL-3.0-only
import hashlib
import io
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import build_mode as b
import release
import update_check


class Modes(unittest.TestCase):
    def fixture(self, mode, extra=None):
        blob = io.BytesIO()
        with zipfile.ZipFile(blob, 'w') as z:
            z.writestr(b.ABI+'libflutter.so', bytes(64)+mode.encode())
            for font in ('DshIcons.ttf', 'JetBrainsMono-Regular.ttf'):
                z.writestr(b.ASSETS+'assets/fonts/'+font, b'font')
            if mode == 'debug':
                z.writestr(b.ASSETS+'kernel_blob.bin', b'dart')
                z.writestr(b.ABI+'libVkLayer_khronos_validation.so', b'layer')
            else:
                z.writestr(b.ABI+'libapp.so', b'_kDartIsolateSnapshotData\0_kDartIsolateSnapshotInstructions')
                if mode == 'profile':
                    z.writestr(b.ABI+'libvmservice_snapshot.so', b'service')
            if extra:
                z.writestr(extra, b'unexpected')
        return blob

    def test_exact_modes_and_engine_binding(self):
        for mode in b.ENGINES:
            with patch.dict(b.ENGINES, {mode: (64+len(mode), hashlib.sha256(mode.encode()).hexdigest())}):
                self.assertEqual(b.verify(self.fixture(mode), mode)['aot'], mode != 'debug')
                for other in set(b.ENGINES)-{mode}:
                    with self.assertRaises(ValueError):
                        b.verify(self.fixture(other), mode)
            with self.assertRaisesRegex(ValueError, 'wrong_flutter_engine'):
                b.verify(self.fixture(mode), mode)

    def test_release_rejects_debug_and_profile_residue(self):
        for extra in ('kernel_blob.bin', 'vm_snapshot_data', 'isolate_snapshot_data',
                      'libVkLayer_khronos_validation.so', 'libvmservice_snapshot.so', 'libapp.so'):
            with self.assertRaises(ValueError):
                b.verify(self.fixture('release', 'other/'+extra), 'release')

    def test_aapt_debug_and_isolation(self):
        fixtures = runpy.run_path(str(release.PROBE/'test_bunny_arm64_device.py'))
        check = fixtures['runner']['check_manifest']
        tree = fixtures['TREE']
        debug = fixtures['BADGING']
        prod = debug.replace('application-debuggable', '')
        check(prod, tree, 'release')
        check(debug, tree, 'profile')
        for mode, badging in [('debug', prod), ('profile', prod), ('release', debug), ('wrong', debug)]:
            with self.assertRaises(ValueError):
                check(badging, tree, mode)
        with self.assertRaises(ValueError):
            check(prod, tree.replace('0xffffffff', '0x0'), 'release')

    def test_version_signer_and_package(self):
        p, cert = release.PACKAGE, 'f'*64
        with patch.dict(os.environ, BUNNY_CERT_SHA256=cert):
            b.signer('release', cert)
            for mode, actual in [('release', 'b'*64), ('profile', cert), ('debug', cert)]:
                with self.assertRaises(ValueError):
                    b.signer(mode, actual)
        with patch.dict(os.environ, BUNNY_CERT_SHA256=''):
            with self.assertRaises(ValueError):
                b.signer('release', cert)
        update_check.compare((p, cert, 1), (p, cert, 2))
        for candidate in [(p+'x', cert, 2), (p, 'b'*64, 2), (p, cert, 1), (p, cert, 0)]:
            with self.assertRaises(ValueError):
                update_check.compare((p, cert, 1), candidate)

    def test_names(self):
        names = {b.apk_name(mode, 'a'*40) for mode in b.ENGINES}
        self.assertEqual(len(names), 3)
        self.assertIn('Bunny-Mobile-ARM64-Preview-aaaaaaaaaaaa.apk', names)
        with self.assertRaises(ValueError):
            b.apk_name('../debug', 'a'*40)

    def test_build_command(self):
        module = Path(__file__).resolve().parents[2]/'runtime/bunny-ubuntu/assemble.py'
        for mode in b.ENGINES:
            args = [] if mode == 'debug' else ['--mode', mode]
            with tempfile.TemporaryDirectory() as directory, patch('subprocess.run') as run, \
                    patch('sys.argv', ['assemble', '--out', directory, '--build-apk', *args]):
                runpy.run_path(str(module), run_name='__main__')
                self.assertEqual(run.call_count, 2)
                cmd = run.call_args.args[0]
                self.assertEqual(cmd, ['flutter', 'build', 'apk', '--'+mode, '--target-platform',
                                       'android-arm64', '--flavor', 'arm64', '--dart-define=BUNNY_PREVIEW=true'])
                env = run.call_args.kwargs['env']
                self.assertEqual(env['ORG_GRADLE_PROJECT_bunnyBuildMode'], mode)
                self.assertEqual(env['ORG_GRADLE_PROJECT_bunnyUbuntuMode'], 'required')

    def test_source_overlays_without_agp(self):
        # Exercise the manifest gate against source components, not a claim
        # about the actual AGP merger (checked again on the signed APK).
        import xml.etree.ElementTree as ET
        root = release.ROOT/'dsh-go/app/android/app/src'
        main, preview = (ET.parse(root/f/'AndroidManifest.xml').getroot() for f in ('main', 'bunny'))
        android = release.ANDROID
        for permission in main.findall('uses-permission'):
            if permission.get('{http://schemas.android.com/tools}node') == 'remove':
                main.remove(permission)
        main.extend(preview.findall('uses-permission'))
        app = main.find('application')
        app.extend(preview.find('application'))
        main.set('package', release.PACKAGE)
        main.set(android+'versionCode', '12262101')
        main.set(android+'versionName', '1.0.9')
        xml = ET.tostring(main, encoding='unicode').replace('${ubuntuEnabled}', 'true')
        release.manifest(xml, 'release')
        for removed in ['SCHEDULE_EXACT_ALARM', 'BunnyWakeReceiver', 'RECEIVE_BOOT_COMPLETED',
                        'BotRuntimeService', 'MY_PACKAGE_REPLACED', 'extractNativeLibs', 'allowBackup']:
            with self.assertRaises(ValueError):
                release.manifest(xml.replace(removed, 'missing'), 'release')

    def test_cache_requires_live_producer_and_both_pins(self):
        record, _ = release.gate.provenance()
        run = str(record['sourceReview']['runId'])
        env = dict(NODE_RUN=run, GITHUB_REPOSITORY='Wzdhehe/minimax-bot-android', GITHUB_REF_NAME='feat/t-plugins')
        authority = dict(producer_commit=lambda *_: record['producer']['commit'], github_api=None)
        with patch.dict(os.environ, **env), tempfile.TemporaryDirectory() as directory:
            receipt = release.cached_receipt(record, authority)
            self.assertEqual(receipt['outerArtifactSha256'], record['sourceReview']['outerArtifactSha256'])
            with self.assertRaisesRegex(ValueError, 'unexpected_cache_commit'):
                release.cached_receipt(record, dict(authority, producer_commit=lambda *_: 'a'*40))
            os.environ.update(BUNNY_NODE_CACHE='true')
            tmp = Path(directory)
            (tmp/'artifact.zip').write_bytes(b'corrupt')
            with patch.object(release, 'cached_receipt', return_value=receipt), \
                    self.assertRaisesRegex(ValueError, 'artifact_digest_mismatch'):
                release.inputs(tmp)
            os.environ.update(NODE_RUN='1')
            with self.assertRaisesRegex(ValueError, 'unreviewed_cache_run'):
                release.cached_receipt(record, authority)

    @unittest.skipUnless(os.name == 'posix', 'Linux Actions shell')
    def test_signing_step_with_mock_signer(self):
        import base64
        import secrets
        import subprocess
        script = Path(__file__).with_name('sign-preview.sh').absolute()
        with tempfile.TemporaryDirectory() as directory:
            fake = Path(directory)/'build-tools/36.0.0/apksigner'
            fake.parent.mkdir(parents=True)
            fake.write_text('''#!/bin/bash
set -eu
if [[ "$1" == sign ]]; then
  [[ -s "$3" && -z "${BUNNY_STORE_B64:-}" && "$*" != *"$BUNNY_STORE_PASS"* ]]
  [[ "$*" == *"--ks-pass env:BUNNY_STORE_PASS --key-pass env:BUNNY_KEY_PASS"* ]]
  echo "$BUNNY_STORE_PASS" >&2
  exit "${SIMULATED_EXIT:-0}"
fi
[[ -z "${BUNNY_STORE_PASS:-}" && -z "${BUNNY_KEY_PASS:-}" ]]
echo "Verified using v2 scheme (APK Signature Scheme v2): true"
echo "Verified using v3 scheme (APK Signature Scheme v3): true"
echo "Signer #1 certificate SHA-256 digest: $MOCK_CERT"
''')
            fake.chmod(0o700)
            env = dict(PATH=os.environ['PATH'], ANDROID_HOME=directory, RUNNER_TEMP=directory,
                       BUNNY_MODE='release', GITHUB_REF='refs/heads/feat/t-plugins',
                       BUNNY_STORE_B64=base64.b64encode(b'fixture').decode(),
                       BUNNY_STORE_PASS=secrets.token_hex(), BUNNY_KEY_ALIAS='fixture',
                       BUNNY_KEY_PASS=secrets.token_hex(), MOCK_CERT='a'*64, BUNNY_CERT_SHA256='A'*64)
            for change in [{}, dict(BUNNY_MODE='debug'), dict(BUNNY_MODE='profile'),
                           dict(BUNNY_KEY_PASS=''), dict(MOCK_CERT='b'*64), dict(SIMULATED_EXIT='1')]:
                result = subprocess.run(['bash', script], env=dict(env, **change), cwd=directory,
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode == 0, not change)
                self.assertNotIn(env['BUNNY_STORE_PASS'], result.stdout+result.stderr)
                self.assertFalse(list(Path(directory).glob('sign.*')))
