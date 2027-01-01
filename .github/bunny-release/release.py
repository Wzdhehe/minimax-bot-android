# SPDX-License-Identifier: AGPL-3.0-only
"""Trusted main-only policy. Do not import anything from the product tree."""
import base64
import hashlib
import stat
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile

REPO = 'Wzdhehe/minimax-bot-android'
WORKFLOW = 'bunny-release.yml'
ARCHIVE = '3046c7d7b1675b443b146ea340c1033bf4c6fdb23b810dbebf2416046c582120'
NODE = '86a5f246fdddbab75e2473cfc7f91ac5917bc92be6bdcd9691c61bd4177ab9af'
OLD_CERT = '1cfa9bf0f48f42be6dac4573e81d69d2e12ca86c6338d780fd2ab73b8a095abc'
PACKAGE = 'io.github.ccch1mneyyy.dsh_app.bunny.preview'
BLOB = 'fdc0fc7f0fb9fd8c381a75c51da201e6b3e9571b'
SIZE = 43375866
BASE = '1000000000'  # Change only via reviewed controller migration.
PRODUCTION = 'bunny-production'
ANDROID = '{http://schemas.android.com/apk/res/android}'
LIB = 'lib/arm64-v8a/'
OCR = 'assets/mlkit-google-ocr-models/gocr/gocr_models/line_recognition_legacy_mobile/'
REQUIRED = {
    'assets/mbot/filesystem.mjs', 'assets/mbot/resources.json', 'assets/mbot/product-manifest.json',
    'assets/mbot/THIRD-PARTY-NOTICES.txt', 'assets/bunny-browser.js', 'res/xml/bunny_phone.xml',
    'res/xml/network_security_config.xml',
    'AndroidManifest.xml', 'classes.dex', 'assets/ubuntu/boot.json', 'assets/ubuntu/root.dat',
    'assets/ubuntu/kernel.dat', 'assets/mbot/runtime.mjs', 'assets/mbot/bootstrap.cjs',
    'assets/mbot/sqlite-wrapper.cjs', 'assets/bunny-plugins/phone-use.json',
    *(LIB + name for name in ('libnode.so', 'libflutter.so', 'libapp.so', 'libmbot_node_runtime.so',
                              'libmbot_runtime_files.so', 'libmbot_sqlite_probe.so', 'libmbot_sqlite_backup.so',
                              'libbunny_vm_bridge.so', 'libbunny-qemu.so', 'libc++_shared.so',
                              'libmlkit_google_ocr_pipeline.so')),
    'assets/mlkit-google-ocr-models/taser_tflite_gocrchinese_and_latin_mbv2_aksara_layout_gcn_mobile_recognizer.binarypb',
    *(OCR + 'Hani_ctc/optical/' + name for name in ('conv_model.fb', 'lstm_model.fb', 'assets.extra/LabelMap.pb')),
}


class Refused(Exception):
    pass


def require(ok, reason):
    if not ok:
        raise Refused(reason)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def version(number, floor, base=BASE):
    require(re.fullmatch('[1-9][0-9]{0,9}', number) and re.fullmatch('0|[1-9][0-9]{0,9}', floor),
            'invalid version counter or floor')
    require(re.fullmatch('[12][0-9]{9}', base), 'invalid version base')
    code = int(base) + int(number)
    require(int(floor) < code <= 2_100_000_000, 'version rollback or Android limit')
    return code


def identity(env):
    require(env.get('GITHUB_EVENT_NAME') == 'workflow_dispatch' and env.get('GITHUB_RUN_ATTEMPT') == '1'
            and env.get('GITHUB_REPOSITORY_ID') == '1442982636' and env.get('GITHUB_REPOSITORY') == REPO
            and env.get('GITHUB_REF') == 'refs/heads/main' and env.get('GITHUB_REF_PROTECTED') == 'true'
            and env.get('GITHUB_WORKFLOW_REF') == f'{REPO}/.github/workflows/{WORKFLOW}@refs/heads/main',
            'untrusted workflow or rerun')
    for field in ('GITHUB_SHA', 'TARGET'):
        require(re.fullmatch('[0-9a-f]{40}', env.get(field, '')), 'full lowercase commit SHA required')
    require(re.fullmatch(r'[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+', env.get('PACKAGE_ID', '')),
            'missing or invalid BUNNY_APPLICATION_ID')
    return version(env['GITHUB_RUN_NUMBER'], '0', env.get('VERSION_BASE', BASE))


def api(path):
    return json.loads(subprocess.check_output(['gh', 'api', '--hostname', 'github.com', 'repos/' + REPO + ('/' + path if path else '')],
                                              stderr=subprocess.DEVNULL))


def current(env, get=api):
    for branch, key in [('main', 'GITHUB_SHA'), ('release/bunny', 'TARGET')]:
        info = get('branches/' + branch.replace('/', '%2F'))
        require(info['name'] == branch and info['protected'] is True and info['commit']['sha'] == env[key],
                'protected branch HEAD required, check source and controller SHA')
    latest = get(f'actions/workflows/{WORKFLOW}/runs?event=workflow_dispatch&branch=main&per_page=1')
    run = latest['workflow_runs'][0]
    require(str(run['id']) == env['GITHUB_RUN_ID'] and str(run['run_number']) == env['GITHUB_RUN_NUMBER'],
            'superseded dispatch')


def rules(branch, get=api):
    rows = get('rules/branches/' + branch.replace('/', '%2F'))
    require({'deletion', 'non_fast_forward'} <= {row['type'] for row in rows},
            'require ruleset blocking deletion and force push')
    require(any(row['type'] == 'pull_request' and row['parameters']['required_approving_review_count'] >= 1
                and row['parameters'].get('dismiss_stale_reviews_on_push') is True for row in rows),
            'require reviewed pull requests and dismiss stale approvals')


def environment(get=api):
    path = 'environments/' + PRODUCTION
    env = get(path)
    require(env['name'] == PRODUCTION and env.get('can_admins_bypass') is not True and
            (env.get('deployment_branch_policy') or {}).get('custom_branch_policies') is True,
            'restrict bunny-production to main and disable bypass')
    require(any(row['type'] == 'required_reviewers' and row.get('reviewers')
                and row.get('prevent_self_review', env.get('prevent_self_review')) is True
                for row in env['protection_rules']), 'require independent environment approval')
    policies = get(path + '/deployment-branch-policies')
    rows = policies['branch_policies']
    require(policies['total_count'] == len(rows) == 1 and rows[0]['name'] == 'main'
            and rows[0].get('type') == 'branch', 'environment must allow only main, no tags')
    return env['id']


def secure_current(env, approved=False, get=api):
    current(env, get)
    for name in ['main', 'release/bunny']:
        rules(name, get)
    if env['MODE'] == 'signed':
        eid = environment(get)
        if approved:
            reviews = get('actions/runs/' + env['GITHUB_RUN_ID'] + '/approvals')
            require(any(row['state'].lower() == 'approved' and
                        row['user']['login'].lower() != env['GITHUB_ACTOR'].lower() and
                        any(item['id'] == eid for item in row['environments']) for row in reviews),
                    'missing independent approval for this deployment')


def archive(path):
    require(not path.is_symlink() and path.is_file() and path.stat().st_size == SIZE,
            'Node ZIP size or file type mismatch')
    require(digest(path) == ARCHIVE and
            hashlib.sha1(b'blob 43375866\0' + path.read_bytes(), usedforsecurity=False).hexdigest() == BLOB,
            'Node ZIP digest or Git blob mismatch')


def fetch_node(env):
    blob = env.get('NODE_BLOB', '')
    require(blob in ('', BLOB), 'unexpected Node mirror blob')
    path = f'git/blobs/{blob}' if blob else 'actions/artifacts/17911705972/zip'
    accept = 'application/vnd.github.raw+json' if blob else 'application/vnd.github+json'
    dst = Path(env['RUNNER_TEMP']) / 'reviewed.zip'
    with dst.open('xb') as out:
        subprocess.run(['gh', 'api', '--hostname', 'github.com', '-H', f'Accept: {accept}', f'repos/{REPO}/{path}'],
                       check=True, stdout=out, stderr=subprocess.DEVNULL)
    archive(dst)


def release_name(value):
    require(re.fullmatch(r'[0-9]+[.][0-9]+[.][0-9]+(?:-[0-9A-Za-z.-]+)?', value) and len(value) <= 64,
            'invalid versionName')
    return value


def candidate_name(sha, get=api):
    data = get('contents/dsh-go/app/pubspec.yaml?ref=' + sha)
    source = base64.b64decode(data['content']).decode()
    versions = re.findall(r'^version:[ \t]*([^+\s]+)(?:\+[0-9]+)?[ \t]*$', source, re.M)
    require(len(versions) == 1, 'ambiguous pubspec version')
    return release_name(versions[0])


def manifest(xml, package, code, name=None):
    root = ET.fromstring(xml)
    app = root.find('application')
    require(root.get('package') == package and root.get(ANDROID+'versionCode') == str(code)
            and root.get(ANDROID+'versionCodeMajor', '0') == '0' and not root.get('split'),
            'package or version mismatch')
    require(app is not None and app.get(ANDROID+'debuggable', 'false') == 'false'
            and app.get(ANDROID+'testOnly', 'false') == 'false' and app.get(ANDROID+'allowBackup') == 'false',
            'unsafe release manifest')
    if name is not None:
        require(root.get(ANDROID+'versionName') == release_name(name) and
                app.get(ANDROID+'extractNativeLibs') == 'false', 'wrong versionName or native packaging')
        perms = {e.get(ANDROID+'name') for e in root if e.tag.startswith('uses-permission')}
        needed = 'INTERNET RECEIVE_BOOT_COMPLETED FOREGROUND_SERVICE FOREGROUND_SERVICE_SPECIAL_USE FOREGROUND_SERVICE_MICROPHONE POST_NOTIFICATIONS WAKE_LOCK RECORD_AUDIO'
        forbidden = 'SYSTEM_ALERT_WINDOW WRITE_SECURE_SETTINGS MANAGE_EXTERNAL_STORAGE READ_PHONE_STATE READ_EXTERNAL_STORAGE WRITE_EXTERNAL_STORAGE'
        require({'android.permission.' + x for x in needed.split()} <= perms and
                not perms.intersection({'android.permission.' + x for x in forbidden.split()} |
                                       {'moe.shizuku.manager.permission.API_V23'}), 'permission mismatch')
    services = app.findall('service')
    for suffix in ('.runtime.IsolatedBotService', 'bunny.ubuntu.WorkerService', '.isolation.SqliteBackupService'):
        matches = [s for s in services if s.get(ANDROID+'name', '').endswith(suffix)]
        require(len(matches) == 1 and matches[0].get(ANDROID+'isolatedProcess') == 'true'
                and matches[0].get(ANDROID+'exported') == 'false'
                and matches[0].get(ANDROID+'enabled', 'true') == 'true', 'runtime isolation missing')
    require(any(s.get(ANDROID+'name', '').endswith('.bot.BunnyPhoneService')
                and s.get(ANDROID+'enabled') == 'false'
                and s.get(ANDROID+'permission') == 'android.permission.BIND_ACCESSIBILITY_SERVICE'
                for s in services), 'phone opt-in missing')


def payload(apk, signed=False, sdk=None):
    with zipfile.ZipFile(apk) as z, apk.open('rb') as raw:
        names = set(z.namelist())
        required = REQUIRED.copy()
        if sdk and not required <= names:
            table = subprocess.check_output([sdk/'aapt2', 'dump', 'resources', apk], text=True)
            for logical in ('bunny_phone','network_security_config'):
                original = f'res/xml/{logical}.xml'
                if original in names:
                    continue
                entry = re.search(r'(?m)^ +resource 0x[0-9a-f]+ xml/' + logical + r'\s*\n +\(\) \(file\) (res/[^ ]+\.xml) type=XML', table)
                require(entry is not None, 'missing XML resource ' + logical)
                required.remove(original)
                required.add(entry[1])
        require(len(names) == len(z.infolist()) and required <= names, 'duplicate or missing Runtime/OCR')
        require(sum(e.file_size for e in z.infolist()) <= 2 * 1024**3 and
                all(not stat.S_ISLNK(e.external_attr >> 16) and e.file_size <= 512 * 1024**2
                    and not e.filename.startswith('/') and '\\' not in e.filename
                    and '..' not in e.filename.split('/') for e in z.infolist()), 'unsafe APK layout')
        require(all(z.getinfo(name).file_size for name in required), 'empty required entry')
        require('assets/flutter_assets/kernel_blob.bin' not in names, 'debug Dart payload')
        require(not any(n.startswith('lib/') and not n.startswith(LIB) for n in names), 'wrong ABI')
        require(not any(not signed and re.match(r'META-INF/(?:[^/]+\.(?:SF|RSA|DSA|EC)|SIG-.*)$', n, re.I)
                        or n.lower().endswith(('.jks', '.p12', '.keystore', '.key', '.pem')) for n in names),
                'signature or key material in unsigned input')
        raw.seek(z.start_dir - 16)
        require((raw.read(16) == b'APK Sig Block 42') == signed, 'unexpected signing block')
        with z.open(LIB+'libnode.so') as stream:
            require(hashlib.file_digest(stream, 'sha256').hexdigest() == NODE, 'unexpected Node binary')
        require(z.testzip() is None, 'bad APK checksum')


def download(env, get=api):
    # Do not extract untrusted ZIP paths onto the controller checkout.
    run = env['GITHUB_RUN_ID']
    require(re.fullmatch('[1-9][0-9]*', run), 'bad run')
    name = f'unsigned-{run}-1'
    results = get(f'actions/runs/{run}/artifacts?name={name}')
    records = results['artifacts']
    require(results['total_count'] == len(records) == 1, 'missing or ambiguous attachment')
    item = records[0]
    origin = item['workflow_run']
    require(item['name'] == name and item['expired'] is False and type(item['id']) is int
            and str(origin['id']) == run and origin['head_sha'] == env['GITHUB_SHA']
            and origin['head_branch'] == 'main'
            and origin['repository_id'] == origin['head_repository_id'] == 1442982636
            and 0 < item['size_in_bytes'] <= 1100 * 1024**2
            and re.fullmatch('sha256:[0-9a-f]{64}', item['digest']), 'untrusted artifact metadata')
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp)/'artifact.zip'
        with path.open('xb') as out:
            subprocess.run(['gh', 'api', '--hostname', 'github.com',
                            f"repos/{REPO}/actions/artifacts/{item['id']}/zip"],
                           stdout=out, stderr=subprocess.DEVNULL, check=True)
        require(path.stat().st_size == item['size_in_bytes'] and 'sha256:'+digest(path) == item['digest'],
                'artifact digest mismatch')
        unpack(path)


def unpack(path):
    import shutil
    with zipfile.ZipFile(path) as z:
        require(z.namelist() == ['unsigned.apk'], 'unexpected attachment layout')
        entry = z.infolist()[0]
        require(not stat.S_ISLNK(entry.external_attr >> 16) and 0 < entry.file_size <= 1024**3,
                'unsafe APK attachment')
        Path('incoming').mkdir()
        with z.open(entry) as src, Path('incoming/unsigned.apk').open('xb') as dst:
            shutil.copyfileobj(src, dst)


def incoming(expected):
    apk = Path('incoming/unsigned.apk')
    require(list(apk.parent.iterdir()) == [apk] and apk.is_file() and not apk.is_symlink()
            and re.fullmatch('[0-9a-f]{64}', expected) and digest(apk) == expected, 'APK digest or layout mismatch')
    return apk


STARTUP_CLASSES = (
    'androidx.work.impl.WorkDatabase_Impl',
    'com.google.mlkit.common.internal.CommonComponentRegistrar',
    'com.google.mlkit.vision.common.internal.VisionCommonRegistrar',
    'com.google.mlkit.vision.text.internal.TextRegistrar',
)


def startup_constructors(xml):
    # Check definitions in the packaged DEX, not string references or R8's mapping.
    api = ET.fromstring(xml)
    present = {
        ctor.get('type') for ctor in api.iterfind('./package/class/constructor')
        if ctor.get('visibility') == 'public' and ctor.find('parameter') is None
    }
    missing = sorted(set(STARTUP_CLASSES) - present)
    require(not missing, 'missing public no-arg startup constructors: ' + ', '.join(missing))


def verify(apk, tools, env, code, signed=False):
    payload(apk, signed, tools)
    startup_constructors(subprocess.check_output([tools/'dexdump', '-l', 'xml', apk], timeout=120))
    subprocess.run([tools/'zipalign', '-c', '-P', '16', '4', apk], check=True, capture_output=True)
    xml = subprocess.check_output([Path(env['ANDROID_HOME'])/'cmdline-tools/latest/bin/apkanalyzer',
                                   'manifest', 'print', apk], stderr=subprocess.DEVNULL)
    manifest(xml, env['PACKAGE_ID'], code, env['VERSION_NAME'])
    require(digest(apk) == env['EXPECTED'], 'APK changed during inspection')


def credentials(env):
    cert = env.get('CERT_SHA256', '')
    require(re.fullmatch('[0-9a-f]{64}', cert) and cert != OLD_CERT, 'missing or invalid release fingerprint')
    password = env.get('STORE_PASSWORD', '')
    require(len(password) >= 24 and password.isascii() and password.isprintable()
            and password.strip() == password, 'missing or invalid password')
    blob = env.get('STORE_B64', '')
    require(0 < len(blob) < 49152, 'missing or oversized signing store')
    try:
        return base64.b64decode(blob, validate=True), password, cert
    except ValueError:
        raise Refused('invalid signing store encoding') from None


def signed_cert(report, cert):
    signers = re.findall(r'^Signer #\d+ certificate SHA-256 digest:\s*([a-f0-9]{64})$', report, re.M)
    require(signers == [cert] and all(
            re.search(rf'^Verified using v{i} scheme .*: true$', report, re.M) for i in (1, 2, 3)),
            'unexpected signer or signature schemes')


def sign(apk, tools, env, code):
    require(env.get('RUNNER_DEBUG') != '1', 'debug logging refused')
    require(version(env['GITHUB_RUN_NUMBER'], env.get('VERSION_FLOOR', ''), env.get('VERSION_BASE', BASE)) == code, 'version changed')
    try:
        data, password, cert = credentials(env)
    except Refused:
        summary('**签名配置缺失或格式错误** 请核对 bunny-production 中的两个 Secret 和证书指纹。')
        raise
    out = Path('signed')
    out.mkdir()
    result = out / f"Bunny-arm64-{code}-{env['TARGET'][:12]}.apk"
    clean = {k: env[k] for k in ('PATH', 'HOME', 'JAVA_HOME') if k in env}
    with tempfile.TemporaryDirectory(dir='/dev/shm') as private:
        store = Path(private)/'release.p12'
        store.write_bytes(data)
        secret = dict(clean, BUNNY_PASS=password)
        der = subprocess.check_output(['keytool', '-exportcert', '-keystore', store, '-storetype', 'PKCS12',
                                      '-alias', 'bunny-release', '-storepass:env', 'BUNNY_PASS'],
                                      env=secret, stderr=subprocess.DEVNULL)
        require(hashlib.sha256(der).hexdigest() == cert, 'store certificate mismatch')
        subject = subprocess.check_output(['openssl', 'x509', '-inform', 'DER', '-noout', '-subject'],
                                          input=der, env=clean, stderr=subprocess.DEVNULL)
        require(b'android debug' not in subject.lower(), 'debug certificate forbidden')
        subprocess.run([tools/'apksigner', 'sign', '--ks', store, '--ks-type', 'PKCS12',
                        '--ks-key-alias', 'bunny-release', '--ks-pass', 'env:BUNNY_PASS',
                        '--key-pass', 'env:BUNNY_PASS', '--v1-signing-enabled', 'true',
                        '--v2-signing-enabled', 'true', '--v3-signing-enabled', 'true',
                        '--v4-signing-enabled', 'false', '--out', result, apk],
                       check=True, env=secret, capture_output=True)
    # Inspect v1 as well. With minSdk 26 apksigner would skip that scheme.
    report = subprocess.check_output([tools/'apksigner', 'verify', '--min-sdk-version', '23', '--verbose', '--print-certs', result],
                                     env=clean, stderr=subprocess.DEVNULL, text=True)
    signed_cert(report, cert)
    subprocess.run([tools/'zipalign', '-c', '-P', '16', '4', result], env=clean, check=True, capture_output=True)
    info = dict(commit=env['TARGET'], controller=env['GITHUB_SHA'], package=env['PACKAGE_ID'], versionCode=code,
                run=env['GITHUB_RUN_ID'], variant='arm64Release', certificateSHA256=cert,
                unsignedSHA256=env['EXPECTED'], sha256=digest(result), nodeArchiveSHA256=ARCHIVE)
    if 'VERSION_NAME' in env:
        info.update(versionName=release_name(env['VERSION_NAME']), runNumber=int(env['GITHUB_RUN_NUMBER']),
                    versionBase=int(env['VERSION_BASE']))
    receipt = out/'BUILD-INFO.json'
    receipt.write_text(json.dumps(info, indent=2)+'\n')
    (out/'SHA256SUMS.txt').write_text(''.join(f'{digest(p)}  {p.name}\n' for p in (result, receipt)))


def emit(key, value):
    with open(os.environ['GITHUB_OUTPUT'], 'a') as f:
        print(f'{key}={value}', file=f)


def ubuntu(apk, root):
    paths = ('wheels.json', 'offline.json', 'build_image.py', 'guest/bunny_office.py',
             'guest/bunny_skill.py', 'guest/node.py', 'catalog.json', 'catalog.py')
    for name in (*paths, 'guest/init.py'):
        require((root/name).resolve().is_relative_to(root.resolve()) and not (root/name).is_symlink(),
                'unsafe pin path')
    pins = {name: digest(root/name) for name in paths}
    wheels = json.loads((root/'wheels.json').read_text())
    with zipfile.ZipFile(apk) as z:
        boot = json.loads(z.read('assets/ubuntu/boot.json'))
        require(boot.get('build_inputs') == pins and boot.get('guest_sha256') == digest(root/'guest/init.py')
                and sorted(boot['preinstalled']) == sorted('=='.join(x.split('-')[:2]) for x in wheels),
                'Ubuntu input pins mismatch')


def receipt(env, code):
    directory = Path('signed')
    result = directory/f"Bunny-arm64-{code}-{env['TARGET'][:12]}.apk"
    meta = directory/'BUILD-INFO.json'
    sums = directory/'SHA256SUMS.txt'
    require(set(directory.iterdir()) == {result, meta, sums} and
            all(p.is_file() and not p.is_symlink() for p in directory.iterdir()), 'unexpected signed files')
    expected = dict(commit=env['TARGET'], controller=env['GITHUB_SHA'], package=env['PACKAGE_ID'],
                    versionCode=code, versionName=env['VERSION_NAME'], runNumber=int(env['GITHUB_RUN_NUMBER']),
                    versionBase=int(env['VERSION_BASE']), run=env['GITHUB_RUN_ID'], variant='arm64Release',
                    certificateSHA256=env['CERT_SHA256'], unsignedSHA256=env['EXPECTED'],
                    sha256=digest(result), nodeArchiveSHA256=ARCHIVE)
    require(json.loads(meta.read_text()) == expected and
            sums.read_text() == ''.join(f'{digest(p)}  {p.name}\n' for p in (result, meta)),
            'signed receipt mismatch')
    return result, expected


def independent(env, signed_digest=None):
    # Always use the controller copy. The product checkout is data only.
    gate = Path(__file__).resolve().parents[2]/'dsh-go/tooling/bunny-release/verify-release-ci.sh'
    inventory = Path('inventory/inputs.json')
    require(inventory.is_file() and not inventory.is_symlink() and inventory.stat().st_size <= 4 << 20
            and digest(inventory) == env['INPUTS_SHA256'], 'input inventory mismatch')
    signed = signed_digest is not None
    mode = 'signed' if signed else 'unsigned'
    cmd = ['bash', gate, '--mode', mode, '--sdk', env['ANDROID_HOME'], '--repo', 'data',
           '--commit', env['TARGET'], '--inputs', inventory, '--unsigned-apk', 'incoming/unsigned.apk',
           '--unsigned-sha256', env['EXPECTED'], '--run-number', env['GITHUB_RUN_NUMBER'],
           '--version-floor', env.get('VERSION_FLOOR') or '0']
    if signed:
        cmd += ['--signed-dir', 'signed', '--controller', env['GITHUB_SHA'],
                '--run-id', env['GITHUB_RUN_ID'], '--cert-sha256', env['CERT_SHA256']]
    run = subprocess.run(cmd, capture_output=True, timeout=900)
    if run.returncode:
        print(run.stdout.decode()[-4000:])
    require(run.returncode == 0, 'C verifier refused APK or invocation')
    data = json.loads(run.stdout)
    require(data.get('schema') == 'bunny-release-v20.3-1' and data.get('mode') == mode
            and data.get('signatureVerified') is signed and data.get('passed') is True and data.get('failures') == []
            and data['metrics']['inputsSha256'] == env['INPUTS_SHA256']
            and data['metrics']['apk']['sha256'] == (signed_digest if signed else env['EXPECTED']),
            'invalid independent report')


def post(env, tools, code):
    apk, info = receipt(env, code)
    verify(apk, tools, dict(env, EXPECTED=info['sha256']), code, signed=True)
    report = subprocess.check_output([tools/'apksigner', 'verify', '--min-sdk-version', '23',
                                      '--verbose', '--print-certs', apk], text=True, stderr=subprocess.DEVNULL)
    signed_cert(report, info['certificateSHA256'])
    independent(env, info['sha256'])
    require(receipt(env, code)[1] == info, 'post-verification drift')
    return info['sha256']


def summary(text):
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as out:
            print(text, file=out)


def main(mode):
    env = os.environ
    if mode == 'admit' and not env.get('TARGET'):
        env['TARGET'] = api('branches/release%2Fbunny')['commit']['sha']
    code = identity(env)
    if env.get('GITHUB_ACTIONS') == 'true':
        require(env.get('VERSION_BASE') == BASE and env['PACKAGE_ID'] == PACKAGE,
                'unexpected controller base or product')
        if mode in ('current', 'sign', 'post', 'final'):
            require(env.get('MODE') == 'signed', 'signed workflow required')
            release_name(env['VERSION_NAME'])
    if mode == 'download':
        download(env)
        return
    if mode in ('admit', 'current', 'final'):
        require(env['MODE'] in ('unsigned', 'signed', 'preflight'), 'invalid build mode')
        secure_current(env, mode != 'admit')
        if mode == 'current':
            cert = env.get('CERT_SHA256', '')
            require(re.fullmatch('[0-9a-f]{64}', cert) and cert != OLD_CERT, 'configure BUNNY_CERT_SHA256')
            version(env['GITHUB_RUN_NUMBER'], env.get('VERSION_FLOOR', ''), env['VERSION_BASE'])
            incoming(env['EXPECTED'])
        if mode == 'admit':
            require(env['PACKAGE_ID'] == PACKAGE, 'BUNNY_APPLICATION_ID must match reviewed product')
            name = candidate_name(env['TARGET'])
            for key, value in [('code', code), ('target', env['TARGET']), ('name', name), ('package', PACKAGE)]:
                emit(key, value)
            summary(f"### 已核准候选 {env['MODE']}\n\n控制提交 `{env['GITHUB_SHA']}`  \n产品提交 `{env['TARGET']}`  \n包名 `{PACKAGE}` · {name} ({code})")
        return
    if mode == 'node':
        fetch_node(env)
        summary('Node ZIP 大小、SHA-256 与 Git blob 一致。')
        return
    tools = Path(env['ANDROID_HOME'])/'build-tools/36.0.0'
    if mode == 'post':
        sha = post(env, tools, code)
        summary(f"### 已通过签后校验\n\nAPK SHA-256 `{sha}`  \n证书 `{env['CERT_SHA256']}`")
        return
    apk = incoming(env['EXPECTED'])
    if mode == 'verify':
        verify(apk, tools, env, code)
        root = Path('data')
        head = subprocess.check_output(['git', '-C', root, 'rev-parse', 'HEAD'], text=True).strip()
        require(head == env['TARGET'], 'pin checkout mismatch')
        ubuntu(apk, root/'dsh-go/runtime/bunny-ubuntu')
        independent(env)
        for key, value in [('digest', env['EXPECTED']), ('package', env['PACKAGE_ID']), ('name', env['VERSION_NAME'])]:
            emit(key, value)
        summary(f"### 无签名验包通过\n\n`{env['TARGET']}` · `{env['PACKAGE_ID']}` · {env['VERSION_NAME']} ({code})  \n待签 SHA-256 `{env['EXPECTED']}`")
    elif mode == 'sign':
        sign(apk, tools, env, code)
    else:
        raise Refused('unsupported mode')


if __name__ == '__main__':
    os.umask(0o077)
    try:
        main(sys.argv[1])
    except Refused as error:
        summary(f'**拒绝执行** {error}')
        sys.exit(str(error))
    except Exception:
        advice = {'node': '资源不可用，请检查 Node 归档来源及有效期。',
                  'admit': '无法读取配置。检查分支、审查规则、候选版本和 Environment。',
                  'current': '无法确认有效审批或最新提交，请检查配置和 API 权限。',
                  'download': '附件不可用或已过期，请重新派发。',
                  'sign': '签名失败，请核对 PKCS#12、密码、别名及工具链。',
                  'post': '签后校验失败，请核对 C 组接口、验签工具及报告。'}
        message = advice.get(sys.argv[-1], '校验失败，请检查工具和输入。')
        summary(message)
        sys.exit(message)
