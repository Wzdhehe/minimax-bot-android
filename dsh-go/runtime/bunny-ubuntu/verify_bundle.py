# SPDX-License-Identifier: AGPL-3.0-only
"""Offline input check, optionally check a locally built single APK. Never builds one."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import struct
import zipfile

HERE = Path(__file__).resolve().parent

def require(condition, reason):
    if not condition:
        raise ValueError(reason)

def digest(stream):
    with stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

def check(boot, engine, apk=None):
    assets = boot/'assets/ubuntu'
    manifest = json.loads((assets/'boot.json').read_text())
    wheels = json.loads((HERE/'wheels.json').read_text())
    expect = sorted('=='.join(name.split('-')[:2]) for name in wheels)
    require(manifest['abi']=='arm64-v8a' and manifest['format']==2, 'unknown image')
    require(sorted(manifest['preinstalled'])==expect,'missing preinstalled package')
    require(digest(gzip.open(assets/'kernel.dat'))==manifest['files']['Image']['sha256'],'kernel mismatch')
    require(digest((assets/'root.dat').open('rb'))==manifest['files']['root.gz']['sha256'],'root mismatch')
    entries = {'assets/ubuntu/'+name:assets/name for name in ('kernel.dat','root.dat','boot.json')}
    libraries = json.loads((engine/'engine.json').read_text())
    require('libbunny-qemu.so' in libraries,'missing QEMU')
    for name,row in libraries.items():
        p=engine/'jniLibs/arm64-v8a'/name
        require(name=='libbunny-qemu.so' or name.startswith('libu'),'unscoped name')
        require(digest(p.open('rb'))==row['sha256'],'library mismatch: '+name)
        entries['lib/arm64-v8a/'+name]=p
    print(len(libraries),'native binaries plus 3 assets, bytes',sum(p.stat().st_size for p in entries.values()))
    if apk is None:
        return
    with zipfile.ZipFile(apk) as z, apk.open('rb') as raw:
        names=z.namelist()
        bridge='lib/arm64-v8a/libbunny_vm_bridge.so'
        for name in [*entries,bridge]:
            require(names.count(name)==1,'missing or duplicate: '+name)
            row=z.getinfo(name)
            if name!=bridge:
                require(digest(z.open(name))==digest(entries[name].open('rb')),'APK differs: '+name)
            if name.startswith('lib/'):
                require(row.compress_type==zipfile.ZIP_STORED,'compressed library: '+name)
                raw.seek(row.header_offset+26)
                n,e=struct.unpack('<HH',raw.read(4))
                require((row.header_offset+30+n+e)%16384==0,'unaligned library: '+name)
        require(not any(n.startswith('assets/ubuntu/') and n.endswith(('.apk','.whl')) for n in names),
                'unexpected nested package')
        print('PASS packaged inputs (not a launch or signature check)')

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('boot',type=Path)
    p.add_argument('engine',type=Path)
    p.add_argument('--apk',type=Path)
    a=p.parse_args()
    check(a.boot,a.engine,a.apk)
