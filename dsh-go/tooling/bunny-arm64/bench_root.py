# SPDX-License-Identifier: AGPL-3.0-only
"""Compare historical and production compression on the same trusted offline CPIO."""
import argparse
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'runtime/bunny-ubuntu'))
from build_image import compressed_root


@contextmanager
def historical(dest):
    with dest.open('wb') as out, subprocess.Popen(
            ['zstd', '-q', '-T1', '-7', '--long=21', '-c'],
            stdin=subprocess.PIPE, stdout=out) as proc:
        with proc.stdin as stream:
            yield stream
        if proc.wait():
            raise ValueError('historical compression failed')


def digest(stream):
    h = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1 << 20), b''):
        h.update(chunk)
    return h.hexdigest()


def compare(src):
    with src.open('rb') as f:
        sha = digest(f)
    report = dict(cpio_sha256=sha, cpio_bytes=src.stat().st_size,
                  version=subprocess.check_output(['zstd', '--version'], text=True).strip())
    with tempfile.TemporaryDirectory() as tmp:
        dest = Path(tmp)/'root.zst'
        for name, compressor in [('baseline', historical), ('candidate', compressed_root)]:
            start = time.monotonic()
            with src.open('rb') as f, compressor(dest) as out:
                shutil.copyfileobj(f, out)
            elapsed = time.monotonic()-start
            with subprocess.Popen(['zstd', '-dc', dest], stdout=subprocess.PIPE) as proc:
                actual = digest(proc.stdout)
                if proc.wait() or actual != sha:
                    raise ValueError('CPIO mismatch')
            packed = zlib.compressobj(6, zlib.DEFLATED, -15)
            with dest.open('rb') as f:
                size = sum(len(packed.compress(chunk)) for chunk in iter(lambda: f.read(1 << 20), b''))
                f.seek(0)
                report[name] = dict(seconds=elapsed, sha256=digest(f), bytes=dest.stat().st_size,
                                    decoded_sha256=actual, deflate6_proxy=size+len(packed.flush()),
                                    frames=subprocess.check_output(['zstd', '-lv', dest.name],
                                        cwd=tmp, text=True, stderr=subprocess.STDOUT))
    if report['candidate']['bytes'] >= report['baseline']['bytes']:
        raise ValueError('no rootfs saving')
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cpio', type=Path)
    print(json.dumps(compare(parser.parse_args().cpio), indent=2))
