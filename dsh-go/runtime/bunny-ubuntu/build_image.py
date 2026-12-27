# SPDX-License-Identifier: AGPL-3.0-only
"""Build the ARM64 boot pair offline. No extraction onto the build host."""
import argparse
import gzip
import hashlib
import json
import stat
import subprocess
from contextlib import contextmanager
import tarfile
import zlib
import zipfile
import shutil
from pathlib import Path

HERE = Path(__file__).resolve().parent
UBUNTU = 'a91d5a93010193712d346d761372b7c9db6dfcf093893161c64ca107f05914f2'
PYTHON = 'b4567aa5a11f51b540c4dfd9e082ebf23e554f8ac17b85caa6cea23e83693394'
KERNEL = '9e24e2ae4db247fe7f05034b7b2d351a0c8b1e5cb0f174e58789476493fd0b97'
IMAGE = '6d90e70a5125223624417f3a3c5b3a3f2e4a9d4c5d2d67ab8eaaeafd946a0eae'

NODE_VERSION = '24.24.0'
NODE = '1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31'

def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def check(path, expected):
    if sha(path) != expected:
        raise ValueError('input digest mismatch: ' + path.name)

class Newc:
    def __init__(self, out):
        self.out = out
        self.ino = 0

    def put(self, name, mode, content=b'', device=(0, 0)):
        if name.startswith('/') or '..' in name.split('/'):
            raise ValueError(name)
        self.ino += 1
        path = name.encode() + b'\0'
        fields = (self.ino, mode, 0, 0, 1, 0, len(content), 0, 0, *device, len(path), 0)
        self.out.write(b'070701' + b''.join(b'%08x' % i for i in fields) + path)
        self.out.write(bytes(-(110 + len(path)) % 4))
        self.out.write(content)
        self.out.write(bytes(-len(content) % 4))

    def add_tar(self, source, python=False):
        links = []
        dirs = {"opt", "opt/python"}
        with tarfile.open(source) as tar:
            for info in tar:
                name = info.name.removeprefix('./').rstrip('/')
                if not name or name == '.':
                    continue
                if python:
                    if name.split('/')[0] != 'python':
                        raise ValueError(name)
                    if '/lib/python3.12/test/' in name or '/__pycache__/' in name:
                        continue
                    name = 'opt/' + name
                    for folder in reversed(Path(name).parents):
                        if str(folder) not in dirs and str(folder) != '.':
                            self.put(str(folder), stat.S_IFDIR | 0o755)
                            dirs.add(str(folder))
                if name in ('init','dev/console') or name.startswith(('usr/share/locale/', 'usr/share/man/')):
                    continue
                mode = info.mode & 0o777
                if info.isdir():
                    self.put(name, stat.S_IFDIR | mode)
                elif info.issym():
                    self.put(name, stat.S_IFLNK | 0o777, info.linkname.encode())
                elif info.islnk():
                    links.append((name, mode, info))
                elif info.isfile():
                    self.put(name, stat.S_IFREG | mode, tar.extractfile(info).read())
            for name, mode, info in links:
                self.put(name, stat.S_IFREG | mode, tar.extractfile(info).read())

def embed_office(c, wheels):
    """Install the pinned, flat ARM wheels without executing guest code."""
    pins=json.loads((HERE/'wheels.json').read_text())
    site='opt/python/lib/python3.12/site-packages/'
    dirs,files=set(),set()
    for name,lock in sorted(pins.items()):
        wheel=wheels/name
        check(wheel,lock['sha256'])
        if wheel.stat().st_size!=lock['bytes']:
            raise ValueError(name)
        with zipfile.ZipFile(wheel) as z:
            for m in z.infolist():
                if m.is_dir():
                    continue
                rel=m.filename
                if (any(x in ('','.','..') for x in rel.split('/'))
                        or chr(92) in rel or '.data/' in rel or rel in files
                        or stat.S_IFMT(m.external_attr>>16) not in (0,stat.S_IFREG)):
                    raise ValueError('non-flat wheel or duplicate: '+rel)
                files.add(rel)
                for parent in reversed(Path(rel).parents):
                    if str(parent)!='.' and parent not in dirs:
                        c.put(site+str(parent),stat.S_IFDIR|0o755)
                        dirs.add(parent)
                c.put(site+rel,stat.S_IFREG|0o644,z.read(m))
    return [f.split('-')[0]+'=='+f.split('-')[1] for f in sorted(pins)]

@contextmanager
def compressed_root(dest):
    # Feed a single frame to the pinned ARM64 kernel. Limit window size to 2 MiB.
    with dest.open('wb') as out, subprocess.Popen(
            ['zstd', '-q', '-T1', '-19', '--long=21', '-c'],
            stdin=subprocess.PIPE, stdout=out) as proc:
        with proc.stdin as stream:
            yield stream
        if proc.wait():
            raise ValueError('root compression failed')


def build(a):
    check(a.ubuntu, UBUNTU)
    check(a.python, PYTHON)
    check(a.kernel, KERNEL)
    node = a.ubuntu.parent/'node-arm64.tar.xz'
    check(node, NODE)
    a.out.mkdir(parents=True, exist_ok=True)
    kernel = a.kernel.read_bytes()
    raw = zlib.decompress(kernel[kernel.index(b'\x1f\x8b\x08'):], 31)
    if raw[56:60] != b'ARM\x64' or hashlib.sha256(raw).hexdigest() != IMAGE:
        raise ValueError('bad arm64 Image')
    (a.out/'Image').write_bytes(raw)
    with compressed_root(a.out/'root.zst') as gz:
        c = Newc(gz)
        c.add_tar(a.ubuntu)
        c.put('opt/python', stat.S_IFDIR | 0o755)
        c.add_tar(a.python, True)
        packages=embed_office(c, a.wheels or a.ubuntu.parent/'wheels')
        from catalog import obtain
        from fontTools.ttLib import TTFont
        from fontTools.varLib.instancer import instantiateVariableFont
        import io
        font = TTFont(obtain(a.ubuntu.parent, 'NotoSansSC[wght].ttf', True), recalcTimestamp=False)
        instantiateVariableFont(font, {'wght':400}, inplace=True)
        binary = io.BytesIO()
        font.save(binary)
        c.put('opt/bunny', stat.S_IFDIR | 0o755)
        # Only the pinned CLI binary and upstream license, no npm or host paths.
        with tarfile.open(node, 'r|xz') as archive:
            wanted = {'bin/node':('usr/local/bin/node',0o755), 'LICENSE':('opt/bunny/NODE-LICENSE',0o444)}
            for info in archive:
                prefix = 'node-v'+NODE_VERSION+'-linux-arm64/'
                if not info.name.startswith(prefix) or info.name[len(prefix):] not in wanted:
                    continue
                target, mode = wanted.pop(info.name[len(prefix):])
                if not info.isfile() or not 0 < info.size <= 160 << 20:
                    raise ValueError('invalid Node.js file')
                data = archive.extractfile(info).read()
                if target == 'usr/local/bin/node':
                    c.put('opt/bunny/node.gz', stat.S_IFREG | 0o444, gzip.compress(data, compresslevel=6, mtime=0))
                    c.put('opt/bunny/node.sha256', stat.S_IFREG | 0o444, hashlib.sha256(data).hexdigest().encode())
                    data = (HERE/'guest/node.py').read_bytes()
                c.put(target, stat.S_IFREG | mode, data)
            if wanted:
                raise ValueError('incomplete Node.js distribution')
        c.put('opt/bunny/NotoSansSC.ttf', stat.S_IFREG | 0o444, binary.getvalue())
        c.put('opt/bunny/OFL.txt', stat.S_IFREG | 0o444, obtain(a.ubuntu.parent,'OFL.txt',True).read_bytes())
        c.put('opt/bunny/bunny_office.py', stat.S_IFREG | 0o444, (HERE/'guest/bunny_office.py').read_bytes())
        c.put('opt/bunny/bunny_skill.py', stat.S_IFREG | 0o444, (HERE/'guest/bunny_skill.py').read_bytes())
        c.put('work', stat.S_IFDIR | 0o755)
        c.put('work/input', stat.S_IFDIR | 0o755)
        c.put('wheels', stat.S_IFDIR | 0o755)
        for wheel, pin in json.loads((HERE/'offline.json').read_text()).items():
            src=(a.wheels or a.ubuntu.parent/'wheels')/wheel
            check(src,pin['sha256'])
            if src.stat().st_size!=pin['bytes']:
                raise ValueError(wheel)
            c.put('wheels/'+wheel,stat.S_IFREG|0o444,src.read_bytes())
        c.put('dev/console', stat.S_IFCHR | 0o600, device=(5, 1))
        c.put('init', stat.S_IFREG | 0o755, (HERE/'guest/init.py').read_bytes())
        for name in ['python3','python','pip3','pip']:
            c.put('usr/local/bin/'+name, stat.S_IFLNK | 0o777, b'/opt/python/bin/'+name.encode())
        c.put('TRAILER!!!', 0)
    lock = {p.name: {'sha256': sha(p), 'bytes': p.stat().st_size}
            for p in [a.out/'Image', a.out/'root.zst']}
    assets=a.out/'assets'/'ubuntu'
    assets.mkdir(parents=True,exist_ok=True)
    (assets/'kernel.dat').write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))
    shutil.copyfile(a.out/'root.zst',assets/'root.dat')
    if lock['root.zst']['bytes'] > (135 << 20):
        raise ValueError('root image leaves insufficient initrd input space')
    manifest=json.dumps({
        'abi':'arm64-v8a', 'format':3, 'guest_sha256':sha(HERE/'guest/init.py'),
        'build_inputs':{n:sha(HERE/n) for n in ('wheels.json','offline.json','build_image.py','guest/bunny_office.py','guest/bunny_skill.py','guest/node.py','catalog.json','catalog.py')},
        'files':lock, 'preinstalled':packages,
    },indent=2)+'\n'
    (assets/'boot.json').write_text(manifest)
    print('Bundled Ubuntu assets:',sum((assets/n).stat().st_size for n in ('boot.json','root.dat','kernel.dat')),'bytes')

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    for key in ['ubuntu','python','kernel','out']:
        parser.add_argument('--'+key, type=Path, required=True)
    parser.add_argument('--wheels',type=Path)
    build(parser.parse_args())
