# SPDX-License-Identifier: AGPL-3.0-only
"""Read-only ARM64 APK audit. JSON on stdout, exit 2 on a regression."""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import re
import struct
import zipfile

ABI = 'lib/arm64-v8a/'
ROOT = 'assets/ubuntu/root.dat'
REQUIRED = {ROOT, 'assets/ubuntu/kernel.dat', 'assets/ubuntu/boot.json',
            'assets/mbot/runtime.mjs', ABI+'libnode.so', ABI+'libflutter.so',
            ABI+'libbunny-qemu.so', ABI+'libbunny_vm_bridge.so'}
LEGAL = re.compile(r'license|licence|copying|copyright|notice|public.domain|(^|/)ofl\b', re.I)
ARCHIVES = ('.tar', '.zip', '.whl', '.gz', '.xz', '.zst', '.jar', '.apk', '.deb', '.aar')
JUNK = re.compile(r'(^|/)(\.gradle|\.dart_tool|\.git|\.npm|\.cache|__pycache__|coverage|test[s]?|fixtures|examples|devDependencies)(/|$)|\.(map|debug|dSYM|pyc|o|a|h|hpp|pdb)$', re.I)


def group(name):
    base = name.split('/')[-1]
    if LEGAL.search(name):
        return 'Legal'
    if name.startswith('lib/'):
        if re.fullmatch(r'libu[\da-f]{2}\.so', base):
            return 'QEMU dependencies'
        return {'libnode.so':'Android Node + ICU', 'libapp.so':'Dart AOT',
                'libflutter.so':'Flutter engine', 'libbunny-qemu.so':'QEMU',
                'libbunny_vm_bridge.so':'VM bridge', 'libVkLayer_khronos_validation.so':'Vulkan layer',
                'libjingle_peerconnection_so.so':'WebRTC', 'libconscrypt_jni.so':'Conscrypt',
                'libmbot_sqlite_probe.so':'SQLite', 'libmbot_sqlite_backup.so':'SQLite'}.get(base, 'Other JNI')
    if name.startswith('assets/ubuntu/'):
        return {'kernel.dat':'Linux kernel','root.dat':'Ubuntu rootfs'}.get(base,'Ubuntu metadata')
    if name.startswith('assets/mbot/'):
        return 'Node assets'
    if re.fullmatch(r'classes\d*\.dex', name):
        return 'DEX incl Kotlin'
    if base in ('kernel_blob.bin','vm_snapshot_data','isolate_snapshot_data'):
        return 'Dart debug'
    if name.lower().endswith(('.ttf','.otf','.woff','.woff2')):
        return 'Fonts'
    if name.lower().endswith(('.png','.jpg','.webp','.svg','.gif','.jpeg')):
        return 'Images'
    if name.startswith('assets/flutter_assets/'):
        return 'Flutter assets'
    if name.startswith('res/') or name in ('resources.arsc','AndroidManifest.xml'):
        return 'Android resources'
    return 'Other package data'


def elf(data):
    """Inspect ELF64 little-endian without loading code or invoking tools."""
    if data[:6] != b'\x7fELF\x02\x01':
        raise ValueError('not ELF64 LE')
    ph, sh = struct.unpack_from('<QQ', data, 32)
    ps, pn, ss, sn, ni = struct.unpack_from('<5H', data, 54)
    if ps != 56 or (sn and ss != 64) or ph+pn*ps > len(data) or sh+sn*ss > len(data):
        raise ValueError('invalid ELF table')
    loads = []
    for i in range(pn):
        kind, _, off, va, _, length, _, align = struct.unpack_from('<II6Q', data, ph+i*ps)
        if kind == 1:
            if off+length > len(data) or align < 16384 or align & (align-1) or (va-off) % align:
                raise ValueError('bad PT_LOAD alignment or extent')
            loads.append(align)
    if not loads or struct.unpack_from('<H', data, 18)[0] != 183:
        raise ValueError('not a loadable ARM64 ELF')
    sections = [struct.unpack_from('<II4QIIQQ', data, sh+i*ss) for i in range(sn)]

    def label(index, offset):
        s = sections[index]
        pos = s[4]+offset
        end = data.index(b'\0', pos, min(pos+4096, s[4]+s[5]))
        return data[pos:end]

    debug = symbols = 0
    icu = {}
    dart = {}
    for section in sections:
        key, kind, _, _, offset, size, link, _, _, stride = section
        tag = label(ni, key)
        if tag.startswith((b'.debug_', b'.zdebug_')):
            debug += size
        if tag in (b'.symtab', b'.strtab'):
            symbols += size
        if kind == 11 and stride == 24 and offset+size <= len(data):
            for pos in range(offset, offset+size, stride):
                k, binding, visibility, defined, addr, length = struct.unpack_from('<IBBHQQ', data, pos)
                if (0 < defined < sn and length and binding >> 4 == 1 and visibility == 0
                        and data.startswith(b'_kDartSnapshot', sections[link][4]+k)):
                    symbol = label(link, k)
                    section = sections[defined]
                    delta = addr-section[3]
                    if (symbol in (b'_kDartSnapshotData', b'_kDartSnapshotText') and
                            section[1] == 1 and section[2] & 2 and 0 <= delta <= section[5]-length
                            and section[4]+delta+length <= len(data)):
                        dart[symbol.decode()] = dict(offset=section[4]+delta, size=length,
                                                     executable=bool(section[2] & 4))
                if defined and length and data.startswith(b'icudt', sections[link][4]+k):
                    name = label(link, k)
                    if re.fullmatch(rb'icudt\d+_dat', name):
                        icu[name.decode()] = length
    return dict(load_alignment=min(loads), debug_bytes=debug, static_symbols_bytes=symbols,
                icu_embedded=icu, dart_exports=dart)


def offset(fp, entry):
    fp.seek(entry.header_offset)
    header = fp.read(30)
    if header[:4] != b'PK\x03\x04' or struct.unpack_from('<H', header, 8)[0] != entry.compress_type:
        raise ValueError('invalid local header')
    return entry.header_offset+30+sum(struct.unpack_from('<HH', header, 26))


def audit(path):
    rows, errors, seen = [], [], set()
    with path.open('rb') as source, zipfile.ZipFile(source) as z:
        source.seek(0)
        digest = hashlib.file_digest(source, 'sha256').hexdigest()
        if sum(e.file_size for e in z.infolist()) > 2 << 30:
            raise ValueError('unpacked budget exceeded')
        for item in z.infolist():
            name = item.filename
            if name in seen or '..' in name.split('/') or name.startswith('/') or '\\' in name:
                errors.append('duplicate or unsafe name '+name)
            seen.add(name)
            off = offset(source, item)
            with z.open(item) as stream:
                h = hashlib.file_digest(stream, 'sha256').hexdigest()
            r = dict(path=name, group=group(name), bytes=item.file_size, packed=item.compress_size,
                     ratio=round(item.compress_size/item.file_size, 6) if item.file_size else None,
                     method=item.compress_type, offset=off, sha256=h)
            rows.append(r)
            if item.is_dir():
                continue
            if item.compress_type == 0 and off % 4:
                errors.append('unaligned stored entry '+name)
            if name == 'resources.arsc' and item.compress_type:
                errors.append('compressed resources.arsc')
            if name.startswith('lib/'):
                if not name.startswith(ABI) or item.compress_type or off % 16384:
                    errors.append('ABI, storage or alignment '+name)
                if item.file_size > 256 << 20:
                    raise ValueError('oversized library')
                try:
                    r['elf'] = elf(z.read(item))
                except (ValueError, IndexError, struct.error) as exc:
                    errors.append(name+' '+str(exc))
    return dict(schema=1, apk_bytes=path.stat().st_size, sha256=digest, entries=rows, issues=errors)


def summarize(report):
    buckets = {}
    duplicates = collections.defaultdict(list)
    rows = report['entries']
    for r in rows:
        b = buckets.setdefault(r['group'],dict(count=0,packed=0,bytes=0))
        b['count'] += 1
        for key in ('bytes','packed'):
            b[key] += r[key]
        if r['bytes']:
            duplicates[r['sha256']].append(r['path'])
    report.update(groups=buckets, overhead=report['apk_bytes']-sum(r['packed'] for r in rows),
                  duplicates={k:v for k,v in duplicates.items() if len(v)>1},
                  archives=[r['path'] for r in rows if r['path'].lower().endswith(ARCHIVES) or r['path'] in (ROOT,'assets/ubuntu/kernel.dat')],
                  review=[r['path'] for r in rows if JUNK.search(r['path'])])
    return report


def check(report, baseline=None, limit=None):
    errors = report['issues']
    entries = {r['path']:r for r in report['entries']}
    for missing in sorted(REQUIRED-entries.keys()):
        errors.append('missing '+missing)
    if not ({ABI+'libapp.so','assets/flutter_assets/kernel_blob.bin'} & entries.keys()):
        errors.append('missing Dart payload')
    if not any(LEGAL.search(n) for n in entries):
        errors.append('missing legal assets')
    if not entries.get(ABI+'libnode.so',{}).get('elf',{}).get('icu_embedded'):
        errors.append('no identifiable ICU data in libnode')
    if baseline:
        if baseline['schema'] != 1:
            raise ValueError('unsupported baseline')
        changes = {}
        previous = {r['path']:r for r in baseline['entries']}
        for name in sorted(previous.keys() | entries.keys()):
            old = previous.get(name,{})
            new = entries.get(name,{})
            if old.get('sha256') != new.get('sha256') or old.get('packed') != new.get('packed'):
                changes[name] = new.get('packed',0)-old.get('packed',0)
            if old and (LEGAL.search(name) or name.startswith('lib/')) and not new:
                errors.append('removed protected entry '+name)
            if name == ABI+'libnode.so' and old.get('sha256') != new.get('sha256'):
                errors.append('changed pinned libnode')
        delta = report['apk_bytes']-baseline['apk_bytes']
        report.update(delta=delta, entry_delta=changes, overhead_delta=delta-sum(changes.values()))
        if delta > 0:
            errors.append('APK grew by '+str(delta))
    if limit is not None and report['apk_bytes'] > limit:
        errors.append('APK exceeds budget')


def release_summary(path, expected_sha, destination=None):
    result = summarize(audit(path))
    check(result)
    if result['issues'] or result['sha256'] != expected_sha:
        raise ValueError('APK inventory mismatch: '+str(result['issues'][:4]))
    if destination:
        destination.write_text(json.dumps(result, ensure_ascii=False, indent=2)+'\n')
    lines = ['', '## Exclusive entry totals (bytes)', '',
             '| Category | Entries | ZIP payload | Expanded |',
             '|---|---:|---:|---:|']
    for group_name, row in sorted(result['groups'].items()):
        lines.append(f"| {group_name} | {row['count']} | {row['packed']} | {row['bytes']} |")
    lines += ['', f"ZIP structures, padding and signing block: {result['overhead']} bytes.",
              f"Groups sharing identical nonempty content: {len(result['duplicates'])}.",
              f"Review candidates by path: {len(result['review'])}.",
              'ICU is part of Android Node. Embedded guest content is included in rootfs.']
    return lines


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('apk', type=Path)
    cli.add_argument('--baseline', type=Path, help='prior JSON for the same variant')
    cli.add_argument('--max-bytes', type=int)
    args = cli.parse_args()
    result = summarize(audit(args.apk))
    check(result, json.loads(args.baseline.read_text()) if args.baseline else None, args.max_bytes)
    print(json.dumps(result, ensure_ascii=True, indent=2))
    raise SystemExit(2 if result['issues'] else 0)
