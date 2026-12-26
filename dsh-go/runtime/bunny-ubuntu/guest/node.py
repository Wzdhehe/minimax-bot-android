#!/opt/python/bin/python3 -I
# SPDX-License-Identifier: AGPL-3.0-only
"""Materialize Node on first use, only inside this unprivileged task."""
import gzip
import hashlib
import os
from pathlib import Path
import sys
import tempfile

if os.getuid() != 1000 or os.geteuid() != 1000:
    raise SystemExit('Node requires the task user')
expected = Path('/opt/bunny/node.sha256').read_text().strip()
target = Path('/tmp/bunny-node-' + expected)
try:
    with os.fdopen(os.open(target, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW), 'rb') as cached:
        valid = hashlib.file_digest(cached, 'sha256').hexdigest() == expected
except FileNotFoundError:
    valid = False
if not valid:
    fd, tmp = tempfile.mkstemp(dir='/tmp')
    try:
        digest = hashlib.sha256()
        with os.fdopen(fd, 'wb') as out, gzip.open('/opt/bunny/node.gz', 'rb') as src:
            while block := src.read(262144):
                digest.update(block)
                out.write(block)
            if digest.hexdigest() != expected:
                raise SystemExit('Invalid Node.js image')
            os.fchmod(out.fileno(), 0o500)
        os.replace(tmp, target)
    finally:
        Path(tmp).unlink(missing_ok=True)
os.execv(target, ['node', *sys.argv[1:]])
