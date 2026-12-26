# SPDX-License-Identifier: AGPL-3.0-only
import struct
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from verify_bundle import verify_bridge, verify_assets


class Gate(unittest.TestCase):
    def test_exact_inventory(self):
        names = ['assets/ubuntu/' + n for n in ('kernel.dat', 'root.dat', 'boot.json')]
        verify_assets(names + ['assets/app.png'])
        for extra in ('Image', 'root.zst', 'a.deb', 'a.whl', 'kernel.dat', 'nested/a'):
            with self.assertRaises(ValueError):
                verify_assets(names + ['assets/ubuntu/' + extra])

    @patch('verify_bundle.subprocess.check_output')
    def test_bridge(self, symbols):
        # Synthetic ELF headers exercise the gate, not a substitute for a JNI build.
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'bridge.so'
            def write(machine=183, align=16384, address=0, size=120):
                head = struct.pack('<16sHHIQQQIHHHHHH', b'\x7fELF\x02\x01', 3, machine,
                                   1, 0, 64, 0, 0, 64, 56, 1, 0, 0, 0)
                path.write_bytes(head + struct.pack('<IIQQQQQQ', 1, 5, 0, address, 0, size, size, align))
            for machine, alignment in [(62, 16384), (183, 4096)]:
                write(machine, alignment)
                with self.assertRaises(ValueError):
                    verify_bridge(path)
            write()
            entry = '1: 123 16 FUNC GLOBAL DEFAULT 12 Java_bunny_ubuntu_WorkerService_boot'
            for symbol in ['', entry.replace('12 ', 'UND '), entry + 'Suffix']:
                symbols.return_value = symbol
                with self.assertRaises(ValueError):
                    verify_bridge(path)
            symbols.return_value = entry
            verify_bridge(path)
            for args in [dict(align=24576),dict(address=4096),dict(size=121)]:
                write(**args)
                with self.assertRaises(ValueError):
                    verify_bridge(path)
            write(align=65536,address=65536)
            verify_bridge(path)
