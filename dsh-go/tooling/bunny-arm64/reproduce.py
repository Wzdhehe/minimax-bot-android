# SPDX-License-Identifier: AGPL-3.0-only
"""Two clean Linux Preview builds under different temporary roots."""
import argparse
import json
import os
from pathlib import Path
import tempfile
from unittest.mock import patch

from gate import PROBE, common, product, require


def compare(source):
    root = common.sources(source)
    with tempfile.TemporaryDirectory() as scratch:
        folder = Path(scratch)
        results = []
        for i, sub in enumerate(('short', 'other/long temp root')):
            tmp = folder / sub
            tmp.mkdir(parents=True)
            bundle = folder / str(i)
            with patch.dict(os.environ, TMPDIR=str(tmp), TMP=str(tmp), TEMP=str(tmp)):
                common.bundle_preview(root, bundle)
            manifest = product.document(bundle / 'mobile-manifest.json')
            require(manifest['dependencyLockSha256'] == common.digest(product.HERE/'package-lock.json'),
                    'dependency_lock_changed')
            built_by = (PROBE / 'test-bunny-store.mjs').resolve()
            require(any((product.HERE / path).resolve() == built_by for path in manifest['inputs']),
                    'missing_builder_input')
            results.append(product.inventory(bundle))
        require(results[0] == results[1], 'preview_build_not_reproducible')
        return results[0]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True, type=Path)
    print(json.dumps(compare(parser.parse_args().source.resolve()), indent=2))
