# SPDX-License-Identifier: AGPL-3.0-only
"""Trusted main-only policy. Do not import anything from the product tree."""
import base64
import hashlib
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
ANDROID = '{http://schemas.android.com/apk/res/android}'
LIB = 'lib/arm64-v8a/'
OCR = 'assets/mlkit-google-ocr-models/gocr/gocr_models/line_recognition_legacy_mobile/'
REQUIRED = {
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


def version(number, floor):
    require(re.fullmatch('[1-9][0-9]{0,9}', number) and re.fullmatch('0|[1-9][0-9]{0,9}', floor),
            'invalid version counter or floor')
    code = 1_000_000_000 + int(number)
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
    return version(env['GITHUB_RUN_NUMBER'], '0')


def api(path):
    return json.loads(subprocess.check_output(['gh', 'api', 'repos/' + REPO + '/' + path],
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


def fetch_node(env):
    # A retained Git blob can preserve the exact ZIP beyond Actions retention.
    blob = env.get('NODE_BLOB', '')
    require(blob in ('', 'fdc0fc7f0fb9fd8c381a75c51da201e6b3e9571b'), 'unexpected Node mirror blob')
    path = f'git/blobs/{blob}' if blob else 'actions/artifacts/17911705972/zip'
    accept = 'application/vnd.github.raw+json' if blob else 'application/vnd.github+json'
    dst = Path(env['RUNNER_TEMP']) / 'reviewed.zip'
    with dst.open('xb') as out:
        subprocess.run(['gh', 'api', '-H', f'Accept: {accept}', f'repos/{REPO}/{path}'],
                       check=True, stdout=out, stderr=subprocess.DEVNULL)
    require(digest(dst) == ARCHIVE, 'wrong pinned Node archive')


def manifest(xml, package, code):
    root = ET.fromstring(xml)
    app = root.find('application')
    require(root.get('package') == package and root.get(ANDROID+'versionCode') == str(code)
            and root.get(ANDROID+'versionCodeMajor', '0') == '0' and not root.get('split'),
            'package or version mismatch')
    require(app is not None and app.get(ANDROID+'debuggable', 'false') == 'false'
            and app.get(ANDROID+'testOnly', 'false') == 'false' and app.get(ANDROID+'allowBackup') == 'false',
            'unsafe release manifest')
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


def payload(apk):
    with zipfile.ZipFile(apk) as z, apk.open('rb') as raw:
        names = set(z.namelist())
        require(len(names) == len(z.infolist()) and REQUIRED <= names, 'duplicate or missing Runtime/OCR')
        require(all(z.getinfo(name).file_size for name in REQUIRED), 'empty required entry')
        require('assets/flutter_assets/kernel_blob.bin' not in names, 'debug Dart payload')
        require(not any(n.startswith('lib/') and not n.startswith(LIB) for n in names), 'wrong ABI')
        require(not any(re.match(r'META-INF/(?:[^/]+\.(?:SF|RSA|DSA|EC)|SIG-.*)$', n, re.I)
                        or n.lower().endswith(('.jks', '.p12', '.keystore', '.key', '.pem')) for n in names),
                'signature or key material in unsigned input')
        raw.seek(z.start_dir - 16)
        require(raw.read(16) != b'APK Sig Block 42', 'APK already signed')
        with z.open(LIB+'libnode.so') as stream:
            require(hashlib.file_digest(stream, 'sha256').hexdigest() == NODE, 'unexpected Node binary')
        require(z.testzip() is None, 'bad APK checksum')


def incoming(expected):
    apk = Path('incoming/unsigned.apk')
    require(list(apk.parent.iterdir()) == [apk] and apk.is_file() and not apk.is_symlink()
            and re.fullmatch('[0-9a-f]{64}', expected) and digest(apk) == expected, 'APK digest or layout mismatch')
    return apk


def verify(apk, tools, env, code):
    payload(apk)
    subprocess.run([tools/'zipalign', '-c', '-P', '16', '4', apk], check=True, capture_output=True)
    xml = subprocess.check_output([Path(env['ANDROID_HOME'])/'cmdline-tools/latest/bin/apkanalyzer',
                                   'manifest', 'print', apk], stderr=subprocess.DEVNULL)
    manifest(xml, env['PACKAGE_ID'], code)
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
    require(version(env['GITHUB_RUN_NUMBER'], env.get('VERSION_FLOOR', '')) == code, 'version changed')
    data, password, cert = credentials(env)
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
    receipt = out/'BUILD-INFO.json'
    receipt.write_text(json.dumps(info, indent=2)+'\n')
    (out/'SHA256SUMS.txt').write_text(''.join(f'{digest(p)}  {p.name}\n' for p in (result, receipt)))


def emit(key, value):
    with open(os.environ['GITHUB_OUTPUT'], 'a') as f:
        print(f'{key}={value}', file=f)


def main(mode):
    env = os.environ
    code = identity(env)
    if mode in ('admit', 'current'):
        current(env)
        if mode == 'admit':
            fetch_node(env)
            emit('code', code)
        return
    tools = Path(env['ANDROID_HOME'])/'build-tools/36.0.0'
    apk = incoming(env['EXPECTED'])
    if mode == 'verify':
        verify(apk, tools, env, code)
        emit('digest', env['EXPECTED'])
        with open(env['GITHUB_STEP_SUMMARY'], 'a') as summary:
            print('Verified ARM64 Release', env['TARGET'], env['PACKAGE_ID'], code, env['EXPECTED'], file=summary)
    elif mode == 'sign':
        sign(apk, tools, env, code)
    else:
        raise Refused('unsupported mode')


if __name__ == '__main__':
    os.umask(0o077)
    try:
        main(sys.argv[1])
    except Refused as error:
        sys.exit(str(error))
    except Exception:
        # Never print tool stderr, redirect URLs, env values or signing exceptions.
        sys.exit('Release operation failed. Check inputs, permissions and Android tools.')
