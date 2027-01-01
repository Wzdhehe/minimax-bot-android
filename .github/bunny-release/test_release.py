# SPDX-License-Identifier: AGPL-3.0-only
import base64
from contextlib import chdir
import hashlib
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import release as r

HERE = Path(__file__).resolve().parent
ENV = dict(GITHUB_EVENT_NAME='workflow_dispatch', GITHUB_RUN_ATTEMPT='1', GITHUB_RUN_ID='77',
           GITHUB_RUN_NUMBER='18', GITHUB_REF_PROTECTED='true', GITHUB_REF='refs/heads/main',
           GITHUB_REPOSITORY_ID='1442982636', GITHUB_REPOSITORY=r.REPO, TARGET='a'*40, GITHUB_SHA='b'*40,
           GITHUB_WORKFLOW_REF=f'{r.REPO}/.github/workflows/{r.WORKFLOW}@refs/heads/main',
           PACKAGE_ID='example.bunny')
XML = """<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="example.bunny"
 android:versionCode="1000000018"><application android:allowBackup="false">
 <service android:name="test.runtime.IsolatedBotService" android:isolatedProcess="true" android:exported="false"/>
 <service android:name="bunny.ubuntu.WorkerService" android:isolatedProcess="true" android:exported="false"/>
 <service android:name="test.isolation.SqliteBackupService" android:isolatedProcess="true" android:exported="false"/>
 <service android:name="test.bot.BunnyPhoneService" android:enabled="false"
 android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE"/></application></manifest>"""


class Policy(unittest.TestCase):
    def test_reflective_startup_constructors(self):
        def dump(replace=None, ctor=''):
            classes = ''.join(
                f'<class name="{name.split(".")[-1]}">'
                + (ctor if name == replace else f'<constructor type="{name}" visibility="public"/>')
                + '</class>' for name in r.STARTUP_CLASSES)
            return '<api><package>' + classes + '</package></api>'

        r.startup_constructors(dump())
        for name in r.STARTUP_CLASSES:
            for bad in ('', f'<constructor type="{name}" visibility="private"/>',
                        f'<constructor type="{name}" visibility="public"><parameter type="int"/></constructor>'):
                with self.subTest(name=name, ctor=bad), self.assertRaisesRegex(r.Refused, re.escape(name)):
                    r.startup_constructors(dump(name, bad))

    def test_source(self):
        self.assertEqual(r.identity(ENV), 1000000018)
        for key, value in [('TARGET', 'main'), ('TARGET', 'b'*39), ('TARGET', 'A'*40), ('TARGET', 'a'*40+'\n'),
                           ('TARGET', '$(id)'), ('GITHUB_REPOSITORY_ID', '123'), ('GITHUB_REPOSITORY', 'fork/repo'),
                           ('GITHUB_WORKFLOW_REF', 'other'), ('GITHUB_REF', 'refs/heads/feat/t-plugins'),
                           ('GITHUB_REF_PROTECTED', 'false'), ('GITHUB_EVENT_NAME', 'push'),
                           ('PACKAGE_ID', ''), ('GITHUB_RUN_ATTEMPT', '2')]:
            with self.subTest(field=key, value=value), self.assertRaises(r.Refused):
                r.identity({**ENV, key: value})

    def test_protected_head_and_latest(self):
        def check(protected=True, sha=ENV['TARGET'], latest=77):
            def get(path):
                if path == 'branches/main':
                    return dict(name='main', protected=True, commit=dict(sha=ENV['GITHUB_SHA']))
                if path == 'branches/release%2Fbunny':
                    return dict(name='release/bunny', protected=protected, commit=dict(sha=sha))
                self.assertIn('branch=main', path)
                return dict(workflow_runs=[dict(id=latest, run_number=18)])
            r.current(ENV, get)
        check()
        for bad in [dict(protected=False), dict(sha='c'*40), dict(latest=78)]:
            with self.assertRaises(r.Refused):
                check(**bad)

    def test_version(self):
        self.assertGreater(r.version('2', '12262100'), r.version('1', '0'))
        self.assertEqual(r.version('1100000000', '0'), 2100000000)
        for n, floor in [('0', '0'), ('-1', '0'), ('01', '0'), ('1', ''), ('1100000001', '1'),
                         ('7', '1000000007'), ('7', '1000000008')]:
            with self.assertRaises(r.Refused):
                r.version(n, floor)

    def test_manifest(self):
        r.manifest(XML, 'example.bunny', 1000000018)
        for old, new in [('1000000018', '1'), ('example.bunny', 'wrong.app'), ('enabled="false"', 'enabled="true"'),
                         ('<application ', '<application android:debuggable="true" '),
                         ('<application ', '<application android:testOnly="true" '),
                         ('isolatedProcess="true"', 'isolatedProcess="false"')]:
            with self.assertRaises(r.Refused):
                r.manifest(XML.replace(old, new), 'example.bunny', 1000000018)

    def test_archive_and_credential_failures(self):
        for value in ('abc', '1/zip', '0', '-42'):
            with self.assertRaises(r.Refused):
                r.fetch_node({'NODE_BLOB': value})
        good = dict(CERT_SHA256='1'*64, STORE_PASSWORD='x'*24, STORE_B64=base64.b64encode(b'fixture').decode())
        for bad in ({'CERT_SHA256': r.OLD_CERT}, {'CERT_SHA256': ''}, {'STORE_B64': '%%%'},
                    {'STORE_B64': ''}, {'STORE_PASSWORD': ''}):
            with self.assertRaises(r.Refused):
                r.credentials({**good, **bad})

    def test_cli_fails_before_signing_and_redacts(self):
        with tempfile.TemporaryDirectory() as tmp, chdir(tmp):
            Path('incoming').mkdir()
            apk = Path('incoming/unsigned.apk')
            apk.write_bytes(b'synthetic')
            for password, store in [('', ''), ('synthetic-marker-keep-private', '%%%')]:
                run = subprocess.run([sys.executable, '-I', HERE/'release.py', 'sign'], text=True,
                                     capture_output=True, env=dict(ENV, VERSION_FLOOR='0', ANDROID_HOME=tmp,
                                     EXPECTED=r.digest(apk), STORE_PASSWORD=password, STORE_B64=store, CERT_SHA256='1'*64))
                self.assertNotEqual(run.returncode, 0)
                self.assertNotIn('synthetic-marker', run.stderr+run.stdout)
                self.assertNotIn('Traceback', run.stderr)
                self.assertFalse(Path('signed').exists())

    def test_runtime_and_ocr(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(r, 'NODE', hashlib.sha256(b'x').hexdigest()):
            apk = Path(tmp)/'candidate.apk'
            def create(names):
                with zipfile.ZipFile(apk, 'w') as z:
                    for name in names:
                        z.writestr(name, b'x')
            create(r.REQUIRED)
            r.payload(apk)
            for name in r.REQUIRED:
                create(r.REQUIRED - {name})
                with self.assertRaises(r.Refused):
                    r.payload(apk)
            for extra in ('lib/x86/libnode.so', 'META-INF/CERT.RSA', 'key.p12', 'assets/flutter_assets/kernel_blob.bin'):
                create(r.REQUIRED | {extra})
                with self.assertRaises(r.Refused):
                    r.payload(apk)
            create(r.REQUIRED)
            with patch.object(r, 'NODE', '0'*64), self.assertRaises(r.Refused):
                r.payload(apk)

    def test_digest_and_sidecar(self):
        with tempfile.TemporaryDirectory() as tmp, chdir(tmp):
            Path('incoming').mkdir()
            apk = Path('incoming/unsigned.apk')
            apk.write_bytes(b'fixture')
            self.assertEqual(r.incoming(r.digest(apk)), apk)
            with self.assertRaises(r.Refused):
                r.incoming('f'*64)
            Path('incoming/run.sh').touch()
            with self.assertRaises(r.Refused):
                r.incoming(r.digest(apk))

    def test_workflow_boundary(self):
        yml = (HERE.parent/'workflows'/r.WORKFLOW).read_text()
        before, sign = yml.split('\n  sign:\n')
        self.assertNotIn('secrets.', before)
        self.assertNotIn('contents: write', yml)
        self.assertNotIn('gh release', yml)
        self.assertIn('environment: bunny-production', sign)
        self.assertIn('needs.verify.outputs.digest', sign)
        self.assertIn('ref: ${{ github.sha }}', sign)
        for bad in ('product/', 'ref: ${{ inputs.', 'gradle', 'flutter ', 'cache@'):
            self.assertNotIn(bad, sign)
        for action in re.findall(r'uses: (\S+)', yml):
            self.assertRegex(action, '@[0-9a-f]{40}$')


if __name__ == '__main__':
    unittest.main()
