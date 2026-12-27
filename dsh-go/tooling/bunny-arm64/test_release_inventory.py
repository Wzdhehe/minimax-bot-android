# SPDX-License-Identifier: AGPL-3.0-only
import hashlib
from pathlib import Path
import struct
import tempfile
import unittest
import zipfile
import apk_inventory as inv


class Inventory(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name)/'fixture.apk'

    def test_digest_and_exact_local_offset(self):
        with zipfile.ZipFile(self.path, 'w') as z:
            z.writestr('中文.txt', b'hello'*200, compress_type=8)
            z.writestr('extra', b'hello'*200, compress_type=8)
            z.writestr('foo/tests/sample', b'', compress_type=8)
        original = self.path.read_bytes()
        r = inv.summarize(inv.audit(self.path))
        self.assertEqual(self.path.read_bytes(), original)
        self.assertEqual(r['sha256'], hashlib.sha256(original).hexdigest())
        self.assertEqual(r['entries'][0]['offset'], 30+len('中文.txt'.encode()))
        self.assertEqual(sum(g['packed'] for g in r['groups'].values())+r['overhead'],len(original))
        self.assertEqual(len(r['duplicates']), 1)
        self.assertEqual(r['review'], ['foo/tests/sample'])

    def test_abi_and_storage(self):
        with zipfile.ZipFile(self.path,'w') as z:
            z.writestr('lib/x86/libfoo.so', b'invalid',compress_type=8)
            z.writestr('resources.arsc', b'bad',compress_type=8)
        r = inv.summarize(inv.audit(self.path))
        inv.check(r)
        for problem in ('ABI','resources.arsc','missing Dart','ICU','missing legal'):
            self.assertIn(problem, str(r['issues']))
        with self.assertRaises(ValueError):
            inv.release_summary(self.path,r['sha256'])

    def test_mmap_load(self):
        raw=bytearray(120)
        raw[:6]=b'\x7fELF\x02\x01'
        struct.pack_into('<H',raw,18,183)
        struct.pack_into('<Q',raw,32,64)
        struct.pack_into('<HH',raw,54,56,1)
        struct.pack_into('<I',raw,64,1)
        struct.pack_into('<Q',raw,112,16384)
        self.assertEqual(inv.elf(raw)['load_alignment'],16384)
        struct.pack_into('<Q',raw,112,4096)
        with self.assertRaises(ValueError):
            inv.elf(raw)

    def test_baseline_growth_and_missing_legal(self):
        old=dict(schema=1,entries=[dict(path='assets/LICENSE',sha256='x',packed=10)],apk_bytes=120)
        new=dict(entries=[],apk_bytes=125,issues=[])
        inv.check(new,old,124)
        self.assertEqual((new['delta'],new['overhead_delta']), (5,15))
        self.assertIn('removed protected entry assets/LICENSE',new['issues'])
        self.assertIn('APK exceeds budget',new['issues'])
        self.assertIn('APK grew by 5',new['issues'])

    def test_ownership(self):
        self.assertEqual(inv.group(inv.ABI+'libu2a.so'),'QEMU dependencies')
        self.assertEqual(inv.group('assets/mbot/third_party/nodejs-mobile/LICENSE'),'Legal')
        self.assertEqual(inv.group('classes33.dex'),'DEX incl Kotlin')
        self.assertEqual(inv.group(inv.ABI+'libapp.so'),'Dart AOT')
