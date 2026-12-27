# SPDX-License-Identifier: AGPL-3.0-only
"""Build-host only. The reviewed product gate remains authoritative."""
import collections
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
import gate
import apk_inventory
import build_mode

ROOT = Path(__file__).resolve().parents[3]
PROBE = ROOT / 'dsh-go/tooling/android-node-probe'
PACKAGE = 'io.github.ccch1mneyyy.dsh_app.bunny.preview'
ANDROID = '{http://schemas.android.com/apk/res/android}'


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def sha(path):
    with path.open('rb') as src:
        return hashlib.file_digest(src, 'sha256').hexdigest()


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def extract(outer, target, expected):
    require(sha(outer) == expected, 'artifact_digest_mismatch')
    with zipfile.ZipFile(outer) as z:
        require(z.namelist() == ['node-full-icu-arm64.zip'], 'unexpected_node_artifact')
        item = z.infolist()[0]
        require(0 < item.file_size <= 512*1024*1024, 'bad_candidate_size')
        with z.open(item) as src, target.open('xb') as dst:
            shutil.copyfileobj(src, dst)


def review(candidate, info, record, pin):
    """Review only. No persistent outputs, no effect on the committed admission record."""
    print('Archive bytes',candidate.stat().st_size,'sha256',sha(candidate),flush=True)
    print('Source run',info['runId'],info['commit'],info['outerArtifactSha256'],flush=True)
    with tempfile.TemporaryDirectory() as scratch, zipfile.ZipFile(candidate) as package:
        members = gate.consumer.safe_members(package)
        require(package.testzip() is None, 'candidate_crc')
        for name, blob in [('LICENSE','9cc3315dd388a004c225620b30c5806bba3151d5'),
                           ('LICENSE-nodejs-mobile','1449f766be059b2b5509d188c7a95d0f8cc223d1')]:
            actual = subprocess.check_output(['git','hash-object','--stdin'],input=package.read(name))
            print(name,actual.decode().strip(),flush=True)
            require(actual.decode().strip()==blob,'upstream_license_changed')
        root=Path(scratch)
        gate.consumer.extract(package,members,root)
        lib=root/'verified-jni'/gate.ABI/'libnode.so'
        headers=root/'node-headers'
        print('Library',sha(lib),'config',sha(headers/'config.gypi'),flush=True)
        print('ELF',gate.consumer.check_android_elf(lib,gate.SYSTEM),flush=True)
        gate.consumer.check_headers(headers,record)
        require(sha(lib)==record['librarySha256'],'independent_library_review_required')
        expected=dict(record,producer=dict(record['producer'],commit=info['commit']))
        gate.consumer.check_metadata(json.loads(package.read('build-info.json')),expected,pin)
        print('Unchanged library, ICU configuration, versions, licenses and producer inputs',flush=True)


def cached_receipt(record, authority):
    run = os.environ['NODE_RUN']
    review = record['sourceReview']
    require(run == str(review['runId']), 'unreviewed_cache_run')
    repo = os.environ['GITHUB_REPOSITORY']
    commit = authority['producer_commit'](run, repo, os.environ['GITHUB_REF_NAME'], authority['github_api'])
    require(commit == record['producer']['commit'], 'unexpected_cache_commit')
    return dict(review, repository=repo, commit=commit)


def inputs(tmp):
    record, pin = gate.provenance()
    artifact = tmp/'artifact.zip'
    if os.environ.get('BUNNY_NODE_CACHE') == 'true':
        require(artifact.is_file() and not artifact.is_symlink(), 'invalid_cache')
        info = cached_receipt(record, runpy.run_path(str(PROBE/'verify-arm64-source-run.py')))
    else:
        info = json.loads((tmp/'source.json').read_text())
        with artifact.open('xb') as dst:
            subprocess.run(['gh','api',f"repos/{info['repository']}/actions/artifacts/{info['artifactId']}/zip"],
                           check=True,stdout=dst,stderr=subprocess.DEVNULL)
    require(info['commit'] == record['producer']['commit'] and
            all(info.get(k)==record["sourceReview"][k] for k in ("runId","artifactId","outerArtifactSha256")),
            "unexpected_producer_receipt")
    candidate = tmp/'node.zip'
    extract(artifact, candidate, info['outerArtifactSha256'])
    require(sha(candidate) == record['archiveSha256'], 'unreviewed_inner_archive')
    print('Candidate SHA256', sha(candidate), 'reviewed', record['archiveSha256'], flush=True)
    review(candidate, info, record, pin)
    gate.inspect_archive(candidate, record, pin)
    sql = json.loads((PROBE/'sqlite-runtime-pin.json').read_text())
    require(sql['url'].startswith('https://registry.npmjs.org/better-sqlite3/'), 'sqlite_source')
    with urllib.request.urlopen(sql['url'], timeout=90) as src, (tmp/'sqlite.tgz').open('xb') as dst:
        shutil.copyfileobj(src, dst)
    require(sha(tmp/'sqlite.tgz') == sql['sha256'], 'sqlite_digest')


def manifest(xml, mode=None):
    root = ET.fromstring(xml)
    require(root.get('package') == PACKAGE, 'wrong_package')
    app = root.find('application')
    permissions = sorted({p.get(ANDROID+'name') for p in root.findall('uses-permission')})
    if mode is not None:
        build_mode.merged(root, ANDROID, mode, permissions)
    forbidden = {'WRITE_SECURE_SETTINGS','MANAGE_EXTERNAL_STORAGE','READ_PHONE_STATE'}
    require(not any(p.split('.')[-1] in forbidden for p in permissions), 'unsafe_permission')
    components = {c.get(ANDROID+'name'):c for c in app if c.tag in
                  ('activity','activity-alias','service','receiver','provider')}
    for suffix in ('.runtime.IsolatedBotService','bunny.ubuntu.WorkerService','.isolation.SqliteBackupService'):
        matches = [c for name,c in components.items() if name.endswith(suffix)]
        require(len(matches)==1 and matches[0].get(ANDROID+'isolatedProcess')=='true'
                and matches[0].get(ANDROID+'exported')=='false'
                and matches[0].get(ANDROID+'enabled','true')=='true', 'unsafe_or_missing_service')
    phone = [c for name,c in components.items() if name.endswith('.bot.BunnyPhoneService')]
    require(len(phone)==1 and phone[0].get(ANDROID+'enabled')=='false' and
            phone[0].get(ANDROID+'permission')=='android.permission.BIND_ACCESSIBILITY_SERVICE','phone_not_opt_in')
    return dict(package=PACKAGE,version=root.attrib[ANDROID+'versionName'],code=root.attrib[ANDROID+'versionCode'],
                permissions=permissions,exported=sorted(n for n,c in components.items() if c.get(ANDROID+'exported')=='true'))


def category(path):
    name = path.split('/')[-1]
    if name == 'libflutter.so': return 'Flutter Engine'
    if name in ('kernel_blob.bin','libapp.so','vm_snapshot_data','isolate_snapshot_data'): return 'Dart'
    if name == 'libnode.so': return 'Android Node.js'
    if 'sqlite' in name.lower(): return 'SQLite'
    if name.startswith('libbunny') or re.fullmatch(r'libu[0-9a-f]{2}\.so',name): return 'QEMU / bridge'
    if path == 'assets/ubuntu/kernel.dat': return 'Ubuntu Kernel'
    if path == 'assets/ubuntu/root.dat': return 'Ubuntu rootfs (includes Python and guest Node)'
    if path.startswith('assets/mbot/'): return 'Bunny Runtime'
    if path.startswith('lib/'): return 'Other native'
    if path.startswith(('assets/flutter_assets/','res/')): return 'UI / static'
    return 'Other'


def inspect(path):
    sizes = collections.Counter()
    with zipfile.ZipFile(path) as z:
        require(z.testzip() is None,'bad_zip')
        require(len(set(z.namelist()))==len(z.namelist()),'duplicate_entry')
        for item in z.infolist():
            n=item.filename.lower()
            require(not n.startswith('lib/') or n.startswith('lib/arm64-v8a/'), 'foreign_abi')
            require(not n.endswith(('.apk','.jks','.keystore','.pem','.key','.p12','.deb','.whl','.map','.img','.zst','.debug'))
                    and '..' not in n.split('/') and not n.startswith('/') and '/.gradle/' not in n, 'unexpected_payload')
            if n.endswith(('.json','.env','.properties','.yaml','.txt','.xml','.js','.mjs')):
                with z.open(item) as src:
                    tail=b''
                    while block:=src.read(1024*1024):
                        require(not re.search(rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{36,}|sk-[a-zA-Z0-9_-]{40,}',tail+block),'possible_credential')
                        tail=block[-128:]
            sizes[category(item.filename)] += item.compress_size
        for name in ('libnode.so','kernel.dat','root.dat'):
            require(sum(p.split('/')[-1]==name for p in z.namelist())==1,'missing_or_duplicate_runtime')
        unpacked=sum(i.file_size for i in z.infolist() if i.filename.startswith('assets/mbot/'))
    sizes['ZIP / alignment / signature']=path.stat().st_size-sum(sizes.values())
    return sizes,unpacked


def guest_storage(path):
    with zipfile.ZipFile(path) as z:
        manifest = z.getinfo('assets/ubuntu/boot.json')
        require(manifest.file_size <= 1 << 20, 'oversized_boot_manifest')
        files = json.loads(z.read(manifest))['files']
        kernel, root = (files[name]['bytes'] for name in ('Image', 'root.zst'))
        require(all(type(n) is int and n > 0 for n in (kernel, root)), 'bad_guest_size')
        require(root == z.getinfo(apk_inventory.ROOT).file_size, 'root_size_mismatch')
    return (f'On demand, Guest caches a {kernel}-byte kernel. A boot without overlays '
            f'also caches the {root}-byte compressed rootfs ({kernel + root} bytes combined). '
            'Overlay jobs stream the root into a temporary disk plus inputs. '
            'An existing cached root may remain. These are logical sizes, excluding filesystem overhead.')


def report(tmp, path):
    sdk=Path(os.environ['ANDROID_HOME'])
    mode=os.environ.get('BUNNY_MODE','debug')
    cert,digest=gate.apk_gate(sdk,path,mode)
    signing=build_mode.signer(mode,cert)
    flutter=build_mode.verify(path,mode)
    meta=manifest(output('apkanalyzer','manifest','print',path),mode)
    sizes,extra=inspect(path)
    commit=output('git','rev-parse','HEAD')
    run=os.environ['GITHUB_RUN_ID']
    dest=tmp/'release'
    dest.mkdir()
    apk=dest/build_mode.apk_name(mode,commit)
    shutil.copyfile(path,apk)
    require(sha(apk)==digest,'changed_apk')
    info=dict(**meta,commit=commit,run=run,nodeRun=os.environ['NODE_RUN'],sha256=digest,
              bytes=apk.stat().st_size,certificateSHA256=cert,variant='arm64'+mode.title(),
              mode=mode,shortCommit=commit[:12],signing=signing,flutter=flutter,
              nodeArchiveSHA256=gate.provenance()[0]['archiveSha256'],
              checks=['zipalign -P 16 4','ELF PT_LOAD / DT_NEEDED','signed APK','isolated services',
                      'staged Node full ICU and SQLite','Flutter engine and Dart mode'])
    (dest/'BUILD-INFO.json').write_text(json.dumps(info,indent=2)+'\n')
    lines=['# APK size','', '| Module | APK bytes |','|---|---:|']
    lines += [f'| {k} | {v} |' for k,v in sorted(sizes.items())]
    lines += ['',f'Download and minimum installed APK footprint {apk.stat().st_size} bytes.',
              f'First extraction estimate up to {extra} bytes for bundled mbot assets, excluding user data and ART.',
              guest_storage(apk)]
    lines += apk_inventory.release_summary(apk, digest, dest/'APK-INVENTORY.json')
    (dest/'APK-SIZE-REPORT.md').write_text('\n'.join(lines)+'\n')
    (dest/'TEST-REPORT.md').write_text(f'''Bunny ARM64 {mode.title()} Preview · {commit}

{signing}, certificate SHA256 {cert}. Version {meta["version"]} ({meta["code"]}).
Only update with an identical package, signer and newer versionCode. Stop on mismatch.
Never uninstall or clear data for this test. Debuggable builds are for dedicated test devices only.
APK SHA-256 {digest}. ARM64 gate, isolated services, signatures, Ubuntu and 16 KiB static checks passed.
No Android or Xiaomi device validation. Do not enable accessibility for first tests.
''')
    (dest/'SHA256SUMS.txt').write_text(''.join(f'{sha(p)}  {p.name}\n' for p in sorted(dest.iterdir())))


if __name__=='__main__':
    tmp=Path(os.environ['RUNNER_TEMP'])
    if sys.argv[1]=='inputs':
        inputs(tmp)
    elif sys.argv[1]=='unsigned':
        require(os.environ.get('BUNNY_MODE') == 'release', 'release_only')
        path = Path(sys.argv[2])
        build_mode.verify(path, 'release')
        manifest(output('apkanalyzer','manifest','print',path),'release')
        inspect(path)
        sdk = Path(os.environ['ANDROID_HOME'])
        output(sdk/'build-tools/36.0.0/zipalign', '-c', '-P', '16', '4', path)
        summary = gate.product.verify(gate.runner['STAGED'], gate.ABI, preview=True)
        system = gate.product.document(sdk/'ndk'/gate.consumer.NDK_REVISION/'meta/system_libs.json')
        gate.runner['check_zip'](path, summary, {n for n, api in system.items() if int(api) <= 26})
    elif sys.argv[1]=='apk':
        report(tmp,Path(sys.argv[2]))
    else:
        raise SystemExit('invalid command')
