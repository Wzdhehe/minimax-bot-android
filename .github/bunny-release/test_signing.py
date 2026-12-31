# SPDX-License-Identifier: AGPL-3.0-only
"""Optional local integration. One-day disposable fixture, never a product build."""
import base64
import hashlib
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import unittest

import release


@unittest.skipUnless(os.getenv('FIXTURE_BUILD_TOOLS'), 'requires Android fixture tools')
class Signing(unittest.TestCase):
    def test_single_use_fixture(self):
        tools = Path(os.environ['FIXTURE_BUILD_TOOLS']).resolve()
        old = Path.cwd()
        with tempfile.TemporaryDirectory(dir='/dev/shm') as work:
            os.chdir(work)
            try:
                self.exercise(tools)
            finally:
                os.chdir(old)

    def exercise(self, tools):
        pwd = secrets.token_hex(18)
        env = dict(os.environ, FIXTURE_PASS=pwd)
        args = ['-keystore', 'fixture.p12', '-storetype', 'PKCS12', '-alias', 'bunny-release',
                '-storepass:env', 'FIXTURE_PASS']
        subprocess.run(['keytool', '-genkeypair', *args, '-keyalg', 'RSA', '-keysize', '2048',
                        '-dname', 'CN=Disposable CI Test', '-validity', '1'], env=env, check=True, capture_output=True)
        cert = subprocess.check_output(['keytool', '-exportcert', *args], env=env)
        Path('AndroidManifest.xml').write_text(
            '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="test.only" '
            'android:versionCode="1000000001"><uses-sdk android:minSdkVersion="26" '
            'android:targetSdkVersion="36"/><application android:hasCode="false"/></manifest>')
        subprocess.run([tools/'aapt2', 'link', '-I', os.environ['FIXTURE_ANDROID_JAR'],
                        '--manifest', 'AndroidManifest.xml', '-o', 'fixture.apk'], check=True)
        apk = Path('unsigned.apk')
        subprocess.run([tools/'zipalign', '-P', '16', '4', 'fixture.apk', apk], check=True)
        props = dict(PATH=os.environ['PATH'], HOME=os.getcwd(), TARGET='b'*40, GITHUB_SHA='a'*40,
                     PACKAGE_ID='test.only', GITHUB_RUN_ID='123', GITHUB_RUN_NUMBER='1', VERSION_FLOOR='0',
                     CERT_SHA256=hashlib.sha256(cert).hexdigest(), STORE_PASSWORD=pwd,
                     EXPECTED=release.digest(apk), STORE_B64=base64.b64encode(Path('fixture.p12').read_bytes()).decode())
        release.sign(apk, tools, props, 1000000001)
        subprocess.run(['sha256sum', '-c', 'SHA256SUMS.txt'], cwd='signed', check=True)
        self.assertEqual(len(list(Path('signed').iterdir())), 3)
        signed = next(Path('signed').glob('*.apk'))
        report = subprocess.check_output([tools/'apksigner', 'verify', '--verbose', '--print-certs', signed], text=True)
        self.assertIn(props['CERT_SHA256'], report)
        with self.assertRaises(release.Refused):
            release.signed_cert(report, '0'*64)


if __name__ == '__main__':
    unittest.main()
