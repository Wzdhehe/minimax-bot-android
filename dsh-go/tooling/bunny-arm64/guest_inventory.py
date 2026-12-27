# SPDX-License-Identifier: AGPL-3.0-only
"""Read the pinned Guest format without mounting, executing or extracting entries."""
import argparse
import collections
import gzip
import hashlib
import io
import json
from pathlib import Path
import stat
import subprocess
import tempfile
import zipfile

from apk_inventory import LEGAL, JUNK


def exact(src, n):
    data = src.read(n)
    if len(data) != n:
        raise ValueError('truncated CPIO')
    return data


def records(src):
    while True:
        header = exact(src, 110)
        length = int(header[94:102], 16)
        size = int(header[54:62], 16)
        if header[:6] != b'070701' or not 1 <= length <= 4096 or not 0 <= size <= 128 << 20:
            raise ValueError('bad newc header')
        name = exact(src, length)
        if name[-1] or b'\0' in name[:-1]:
            raise ValueError('bad name')
        name = name[:-1].decode()
        exact(src, -(110+length) % 4)
        data = exact(src, size)
        exact(src, -size % 4)
        if name == 'TRAILER!!!':
            if size or any(src.read()):
                raise ValueError('unexpected data after trailer')
            return
        yield name, int(header[14:22], 16), data


def cpio(stream):
    rows, copies = [], collections.defaultdict(list)
    node = expected = None
    for path, mode, data in records(stream):
        h = hashlib.sha256(data).hexdigest()
        if data and stat.S_ISREG(mode):
            copies[h].append(path)
        if path == 'opt/bunny/node.gz':
            with gzip.GzipFile(fileobj=io.BytesIO(data)) as f:
                binary = f.read((160 << 20)+1)
                if len(binary) > 160 << 20:
                    raise ValueError('oversized Node')
                node = dict(bytes=len(binary), sha256=hashlib.sha256(binary).hexdigest())
        if path == 'opt/bunny/node.sha256':
            expected = data.decode().strip()
        rows.append(dict(path=path, mode=oct(mode), bytes=len(data), sha256=h))
    if not node or node['sha256'] != expected:
        raise ValueError('Guest Node mismatch')
    return dict(entries=rows, node=node, legal=[r['path'] for r in rows if LEGAL.search(r['path'])],
                review=[r['path'] for r in rows if JUNK.search(r['path'])],
                duplicates={k:v for k,v in copies.items() if len(v)>1})


def inspect(apk):
    with zipfile.ZipFile(apk) as z, tempfile.TemporaryDirectory() as tmp:
        def read(name, limit):
            with z.open('assets/ubuntu/'+name) as src:
                data = src.read(limit+1)
                if len(data)>limit:
                    raise ValueError('asset over budget')
                return data

        boot = json.loads(read('boot.json', 1 << 20))
        root = read('root.dat', 135 << 20)
        with gzip.GzipFile(fileobj=io.BytesIO(read('kernel.dat', 64 << 20))) as f:
            kernel = f.read((64 << 20)+1)
        for key, data in [('Image', kernel), ('root.zst', root)]:
            if boot['files'][key] != dict(bytes=len(data), sha256=hashlib.sha256(data).hexdigest()):
                raise ValueError('boot mismatch '+key)
        path = Path(tmp)/'root.zst'
        path.write_bytes(root)
        with subprocess.Popen(['zstd', '-dc', '-M8MB', path], stdout=subprocess.PIPE) as proc:
            image = proc.stdout.read((512 << 20)+1)
            if len(image)>512 << 20:
                proc.stdout.close()
                raise ValueError('CPIO over budget')
            if proc.wait():
                raise ValueError('bad root')
        return dict(boot=boot, cpio_bytes=len(image), cpio_sha256=hashlib.sha256(image).hexdigest(),
                    **cpio(io.BytesIO(image)))


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('apk', type=Path)
    print(json.dumps(inspect(cli.parse_args().apk), indent=2))
