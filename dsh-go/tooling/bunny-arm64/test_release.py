# SPDX-License-Identifier: AGPL-3.0-only
from pathlib import Path
import tempfile
import unittest
import zipfile
import release as r


class Release(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name)/'test.zip'

    def make(self, names):
        with zipfile.ZipFile(self.path, 'w') as z:
            for name in names:
                z.writestr(name,b'test')

    def test_guest_cache_uses_manifest_and_checks_root_length(self):
        for size in (5, 6):
            with zipfile.ZipFile(self.path, 'w') as z:
                z.writestr('assets/ubuntu/root.dat', b'x' * size)
                z.writestr('assets/ubuntu/boot.json',
                           b'{"files":{"Image":{"bytes":12},"root.zst":{"bytes":5}}}')
            if size == 5:
                self.assertIn('17 bytes combined', r.guest_storage(self.path))
            else:
                with self.assertRaisesRegex(ValueError, 'root_size_mismatch'):
                    r.guest_storage(self.path)

    def test_transport(self):
        dest = self.path.with_suffix('.node')
        self.make(['../node-full-icu-arm64.zip'])
        with self.assertRaises(ValueError):
            r.extract(self.path,dest,r.sha(self.path))
        self.make(['node-full-icu-arm64.zip'])
        with self.assertRaises(ValueError):
            r.extract(self.path,dest,'0'*64)
        r.extract(self.path,dest,r.sha(self.path))
        self.assertEqual(dest.read_bytes(),b'test')

    def test_hex_engine_names(self):
        self.assertEqual(r.category('lib/arm64-v8a/libu2a.so'),'QEMU / bridge')
        self.assertEqual(r.category('lib/arm64-v8a/libu8d.so'),'QEMU / bridge')
        self.assertEqual(r.category('lib/arm64-v8a/libui.so'),'Other native')

    def test_payload(self):
        names = ['lib/arm64-v8a/libnode.so','assets/ubuntu/kernel.dat','assets/ubuntu/root.dat']
        for extra in ['lib/x86/libx.so','assets/other.apk','key.jks','extra/root.dat','../foo','backup.whl']:
            self.make(names+[extra])
            with self.assertRaises(ValueError):
                r.inspect(self.path)
        self.make(names)
        self.assertEqual(sum(r.inspect(self.path)[0].values()),self.path.stat().st_size)

    def test_manifest(self):
        services = ''.join(f'<service a:name="{n}" a:exported="false" a:isolatedProcess="true"/>'
                           for n in ['.runtime.IsolatedBotService','.isolation.SqliteBackupService','bunny.ubuntu.WorkerService'])
        xml = f'''<manifest xmlns:a="{r.ANDROID[1:-1]}" package="{r.PACKAGE}" a:versionName="x" a:versionCode="1">
        <application>{services}<service a:name=".bot.BunnyPhoneService" a:enabled="false"
        a:permission="android.permission.BIND_ACCESSIBILITY_SERVICE"/></application></manifest>'''
        self.assertEqual(r.manifest(xml)['package'],r.PACKAGE)
        for old,new in [('isolatedProcess="true"','isolatedProcess="false"'),('enabled="false"','enabled="true"'),
                        ('exported="false"','exported="true"'),(r.PACKAGE,'bad')]:
            with self.assertRaises(ValueError):
                r.manifest(xml.replace(old,new))
