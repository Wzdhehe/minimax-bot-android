# SPDX-License-Identifier: AGPL-3.0-only
"""Build host only. Check the pinned file bytes even for cache hits."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
from build_image import KERNEL, NODE, NODE_VERSION, PYTHON, UBUNTU, check
from stage_engine import download

here = Path(__file__).resolve().parent
ubuntu = 'https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/ubuntu-base-24.04.5-base-arm64.tar.gz'
python = ('https://github.com/astral-sh/python-build-standalone/releases/download/20261021/'
          'cpython-3.12.15%2B20261021-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz')
node = f'https://nodejs.org/dist/v{NODE_VERSION}/node-v{NODE_VERSION}-linux-arm64.tar.xz'
kernel = 'https://dl-cdn.alpinelinux.org/alpine/v3.21/releases/aarch64/netboot/vmlinuz-virt'

def prepare(root, offline):
    wheels = root/'wheels'
    wheels.mkdir(parents=True,exist_ok=True)
    for name,url,digest in [('arm.tar.gz',ubuntu,UBUNTU),('arm-py.tar.gz',python,PYTHON),
                            ('node-arm64.tar.xz',node,NODE),('arm-kernel',kernel,KERNEL)]:
        if not offline:
            download(root/name,url,digest)
        check(root/name,digest)
    pins = json.loads((here/'wheels.json').read_text())
    from catalog import obtain
    for key in json.loads((here/'catalog.json').read_text()):
        obtain(wheels if key.endswith('.whl') else root, key, offline)
    pins.update(json.loads((here/"offline.json").read_text()))
    if not offline and any(not (wheels/name).exists() for name in pins):
        deps = ['=='.join(name.split('-')[:2]) for name in pins if not (wheels/name).exists()]
        subprocess.run([sys.executable, '-m', 'pip','download','--no-deps','--only-binary=:all:',
                        '--platform','manylinux_2_28_aarch64','--platform','manylinux2014_aarch64',
                        '--python-version','312','--implementation','cp','--abi','cp312',
                        '--dest',str(wheels),*deps],check=True)
    if set(p.name for p in wheels.iterdir())!=set(pins):
        raise ValueError('unexpected wheels')
    for name,row in pins.items():
        check(wheels/name,row['sha256'])
        if (wheels/name).stat().st_size!=row['bytes']:
            raise ValueError(name)
    print('PASS ARM64 Ubuntu, CPython, Node.js, kernel,',len(pins),'wheel pins')

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('root',type=Path)
    ap.add_argument('--offline',action='store_true')
    a=ap.parse_args()
    prepare(a.root,a.offline)
