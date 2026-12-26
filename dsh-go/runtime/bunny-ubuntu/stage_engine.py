# SPDX-License-Identifier: AGPL-3.0-only
"""Stage the single-APK native guest engine and rename private library dependencies."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import urllib.request

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent/'lib'))
from rtbuild import Elf

ENGINE = 'qemu-system-aarch64'
PLATFORM = {'libc.so','libm.so','libdl.so','liblog.so','libandroid.so','libOpenSLES.so'}
LOCK = json.loads((HERE/'engine-lock.json').read_text())

def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()

def supports_android_pages(elf):
    """PT_LOAD mappings must work at both 4 KiB and 16 KiB page size."""
    loads = [segment for segment in elf.phdrs if segment['type'] == 1]
    if not loads:
        return False
    for segment in loads:
        align = segment['align']
        if align < 16384 or align & (align - 1):
            return False
        if (segment['vaddr'] - segment['offset']) % align:
            return False
        if segment['filesz'] > segment['memsz'] or segment['offset'] + segment['filesz'] > len(elf.data):
            return False
    return True


def download(dest, url, digest):
    if not dest.exists():
        with tempfile.NamedTemporaryFile(dir=dest.parent,delete=False) as f:
            tmp = Path(f.name)
            try:
                with urllib.request.urlopen(url,timeout=60) as response:
                    if not response.geturl().startswith('https://'):
                        raise ValueError('https required')
                    while chunk := response.read(131072):
                        if f.tell()+len(chunk)>128<<20:
                            raise ValueError('size')
                        f.write(chunk)
                f.flush()
                if sha(tmp)!=digest:
                    raise ValueError('download mismatch')
                tmp.replace(dest)
            finally:
                tmp.unlink(missing_ok=True)
    if sha(dest)!=digest:
        raise ValueError('bad cached input '+dest.name)

def apk_names(found):
    # Keep the short replacements within the existing dynamic string slots.
    # All dependencies are private, including the engine's own C++ runtime.
    names = {ENGINE:'libbunny-qemu.so'}
    private = sorted(n for n in found if n not in PLATFORM and n != ENGINE)
    for i,n in enumerate(private):
        names[n] = f'libu{i:02x}.so'
    return names

def patch(p, old, new):
    data=bytearray(p.read_bytes())
    e=Elf(bytes(data))
    start,length=e.dynstr()
    refs=e.dynstr_references()
    offsets={v for t,v,_ in e.dynamic() if t in (1,14,15,29) and e.string_at(start,v)==old}
    if not offsets or len(old)<len(new):
        raise ValueError(old)
    for idx in offsets:
        if idx+len(old)>=length or any(idx<r<=idx+len(old) for r in refs):
            raise ValueError('overlapping strings '+old)
        if idx and data[start+idx-1]!=0:
            raise ValueError('shared prefix '+old)
        data[start+idx:start+idx+len(old)]=new.encode().ljust(len(old),b'\0')
    p.write_bytes(data)

def stage(cache, dest, fetch):
    cache.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        raise ValueError('use fresh output directory')
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as scratch:
        root=Path(scratch)
        out=root/'output'
        libs=out/'jniLibs/arm64-v8a'
        libs.mkdir(parents=True)
        found={}
        for pkg,(suffix,h) in LOCK.items():
            deb=cache/(pkg+'.deb')
            if fetch:
                download(deb,'https://packages.termux.dev/apt/termux-main/'+suffix,h)
            if sha(deb)!=h:
                raise ValueError('input mismatch: '+pkg)
            subprocess.run(['dpkg-deb','-x',deb,root/pkg],check=True)
            prefix=root/pkg/'data/data/com.termux/files/usr'
            for p in prefix.rglob('*'):
                if p.is_symlink() or not p.is_file() or (p.name!=ENGINE and '.so' not in p.name):
                    continue
                data=p.read_bytes()
                if data[:4]!=b'\x7fELF':
                    continue
                name=Elf(data).dyn_strings()['soname'] or p.name
                if name in found and found[name][0].read_bytes()!=data:
                    raise ValueError('ambiguous '+name)
                found[name]=(p,pkg)
        names=apk_names(found)
        def mapped(n):
            return n if n in PLATFORM else names[n]
        todo=[ENGINE]
        seen=set()
        manifest={}
        while todo:
            n=todo.pop()
            if n in seen or n in PLATFORM:
                continue
            seen.add(n)
            p,pkg=found[n]
            target=libs/mapped(n)
            if target.exists() or not re.fullmatch(r'lib[\w.+-]+\.so',target.name):
                raise ValueError('invalid target '+n)
            data=p.read_bytes()
            elf=Elf(data)
            if elf.machine!=183 or elf.bits!=64 or not supports_android_pages(elf) or elf.type!=3:
                raise ValueError('expected ARM64 PIE/DSO, 16 KiB alignment: '+n)
            if n==ENGINE and elf.interp()!='/system/bin/linker64':
                raise ValueError('unexpected interpreter')
            if n==ENGINE:
                symbols=subprocess.check_output(['readelf','--dyn-syms','--wide',str(p)],text=True)
                if not re.search(r'FUNC +GLOBAL +DEFAULT +[0-9]+ +main$',symbols,re.M):
                    raise ValueError('engine lacks a dynamic main entry point')
            target.write_bytes(data)
            target.chmod(0o755)
            d=elf.dyn_strings()
            todo.extend(d['needed'])
            for dep in sorted(set(d['needed']+([d['soname']] if d['soname'] else []))):
                if dep!=mapped(dep):
                    patch(target, dep, mapped(dep))
            if d['runpath']:
                patch(target,d['runpath'],'$ORIGIN')
            manifest[target.name]=dict(sha256=sha(target),package=pkg,source=p.name)
        for p in libs.iterdir():
            d=Elf(p.read_bytes()).dyn_strings()
            if d['soname'] and d['soname']!=p.name:
                raise ValueError('soname mismatch: '+p.name)
            if d['runpath'] not in (None,'$ORIGIN') or set(d['needed'])-PLATFORM-set(manifest):
                raise ValueError('unresolved: '+p.name)
        (out/'engine.json').write_text(json.dumps(manifest,sort_keys=True,indent=2)+'\n')
        print(len(manifest),'verified ELF files, bytes',sum(p.stat().st_size for p in libs.iterdir()))
        out.rename(dest)

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('--cache',type=Path,required=True)
    ap.add_argument('--out',type=Path,required=True)
    ap.add_argument('--fetch',action='store_true')
    opts=ap.parse_args()
    stage(opts.cache,opts.out,opts.fetch)
