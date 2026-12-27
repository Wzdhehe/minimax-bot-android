# SPDX-License-Identifier: AGPL-3.0-only
import gzip
import hashlib
import io
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'runtime/bunny-ubuntu'))
import build_image
import guest_inventory


class Guest(unittest.TestCase):
    def fixture(self, digest=None):
        stream = io.BytesIO()
        writer = build_image.Newc(stream)
        writer.put('opt/bunny/node.gz', stat.S_IFREG, gzip.compress(b'node'))
        writer.put('opt/bunny/node.sha256', stat.S_IFREG,
                   digest or hashlib.sha256(b'node').hexdigest().encode())
        writer.put('LICENSE', stat.S_IFREG, b'legal')
        writer.put('copy', stat.S_IFREG, b'legal')
        writer.put('TRAILER!!!', 0)
        return stream.getvalue()

    def test_guest_inventory(self):
        result = guest_inventory.cpio(io.BytesIO(self.fixture()))
        self.assertEqual(result['legal'], ['LICENSE'])
        self.assertEqual(result['node']['bytes'], 4)
        self.assertEqual(list(result['duplicates'].values()), [['LICENSE', 'copy']])

    def test_bad_guest(self):
        for data in (self.fixture(b'x'), self.fixture()[:-1], self.fixture()+b'x', bytes(110)):
            with self.assertRaises(ValueError):
                guest_inventory.cpio(io.BytesIO(data))

    @unittest.skipUnless(shutil.which('zstd'), 'requires image builder zstd')
    def test_production_frame(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp)/'root.zst'
            for payload in (self.fixture(), bytes(range(256))*12000):
                with build_image.compressed_root(dest) as stream:
                    stream.write(payload)
                raw = dest.read_bytes()
                self.assertEqual(raw[:4], bytes.fromhex('28b52ffd'))
                self.assertFalse(raw[4] & 32)
                self.assertLessEqual(raw[5], 88)  # 2 MiB maximum
                self.assertEqual(subprocess.check_output(['zstd', '-dc', '-M2MB', dest]), payload)
                self.assertIn(b'Zstandard Frames: 1', subprocess.check_output(
                    ['zstd', '-lv', dest], stderr=subprocess.STDOUT))
