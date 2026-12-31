# SPDX-License-Identifier: AGPL-3.0-only
"""Run all 21 unchanged historical assertions against their original CLI.

The old positive fixture explicitly requires that an APK without B receipts
passes. Do not keep that CLI available as a production compatibility mode.
"""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

BASE = 'afdcdae6df7b872ad50b36b1ad792d799f83bef6'
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]


class Baseline(unittest.TestCase):
    def test_original_contract(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            tool = repo / HERE.relative_to(ROOT)
            tool.mkdir(parents=True)
            (repo / 'dsh-go/app').symlink_to(ROOT / 'dsh-go/app', target_is_directory=True)
            for name in ('verify_release.py', 'verify-release-ci.sh', 'audit_release_surfaces.py',
                         'test_release_verification.py'):
                source = subprocess.check_output(['git', 'show', BASE + ':' + str(HERE.relative_to(ROOT) / name)],
                                                 cwd=ROOT)
                if name.startswith('test_'):
                    self.assertEqual(source, (HERE / 'baseline' / name).read_bytes())
                (tool / name).write_bytes(source)
            subprocess.run([sys.executable, '-B', '-m', 'unittest', '-v', 'test_release_verification'],
                           cwd=tool, check=True)
