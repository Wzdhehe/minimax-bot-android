# SPDX-License-Identifier: AGPL-3.0-only
import tempfile
import unittest
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import catalog
import assemble


class Phase2(unittest.TestCase):
    def test_catalog_rejects_unknown_items_and_corrupt_hits(self):
        with tempfile.TemporaryDirectory() as d, patch('urllib.request.build_opener') as opener:
            root = Path(d)
            with self.assertRaises(KeyError):
                catalog.obtain(root, 'https://invalid.example')
            (root/'OFL.txt').write_bytes(b'bad')
            with self.assertRaises(ValueError):
                catalog.obtain(root, 'OFL.txt')
            opener.assert_not_called()

    def test_staging_failure_never_publishes(self):
        with tempfile.TemporaryDirectory() as d, patch.object(assemble, 'run', side_effect=ValueError('broken')):
            root = Path(d)
            with self.assertRaises(ValueError):
                assemble.prepare(root/'cache', root/'target')
            self.assertFalse(list(root.iterdir()))

    def test_existing_outputs_must_be_reverified_without_fetch(self):
        with tempfile.TemporaryDirectory() as d, patch.object(assemble, 'run') as run:
            root = Path(d)
            assemble.prepare(root/'cache', root, True)
            run.assert_called_once_with('verify_bundle.py', root/'boot', root/'engine')
