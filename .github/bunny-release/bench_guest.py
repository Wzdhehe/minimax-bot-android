# SPDX-License-Identifier: AGPL-3.0-only
"""Local Guest benchmark only. Fresh scratch, no signing, no APK, no cache publication."""
import argparse
from pathlib import Path
import shutil
import statistics
import tempfile
import time

import guest_cache as cache


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--seed", type=Path, help="directory of <pinned sha256>.deb files")
    args.add_argument("--inputs", type=Path, help="optional existing source files to verify and copy")
    options = args.parse_args()
    pins = cache.inventory(cache.GUEST)
    with tempfile.TemporaryDirectory(prefix="guest-benchmark-") as tmp:
        root = Path(tmp)
        if options.inputs:
            files, _ = cache.scan(options.inputs, {"debs", "wheels"})
            for name, path in files.items():
                if name not in pins or cache.digest(path) != pins[name]:
                    raise ValueError("unapproved benchmark source")
                dest = root / "inputs" / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(path, dest)
        start = time.monotonic()
        sha = cache.prepare(root, pins, fetch=lambda d: cache.prefetch(d, options.seed))
        print("assemble_seconds", time.monotonic() - start, "local_digest", sha)
        # Trust only the tree just built in our private TemporaryDirectory.
        cache.prepare(root, pins, sha)
        samples = []
        for _ in range(5):
            start = time.monotonic()
            cache.prepare(root, pins, sha)
            samples.append(time.monotonic() - start)
        print("verified_hit_seconds", samples, "median", statistics.median(samples))


if __name__ == "__main__":
    main()
