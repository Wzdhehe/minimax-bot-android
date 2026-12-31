#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Synthetic end-to-end signing fixture for Bunny V20.2 02-ci.

Uses one-day disposable RSA-2048 test keys and a synthetic manifest-only APK
(no product code). Runs the real .github/bunny-release/release.py sign CLI
with real JDK keytool/openssl and Android build-tools (aapt2, zipalign,
apksigner) from FIXTURE_BUILD_TOOLS / FIXTURE_ANDROID_JAR. It never contacts
GitHub, never triggers Actions and never uses a production key. Everything is
created in temporary directories and removed on exit; no binary is written to
the repository.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
RELEASE = ROOT / '.github' / 'bunny-release' / 'release.py'

CHECKS = []


def record(cid, status, detail):
    CHECKS.append({'id': cid, 'status': status, 'detail': detail})


def check(cid, condition, detail):
    record(cid, 'PASS' if condition else 'FAIL', detail)


def sha256(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def keytool(args, env, **kw):
    return subprocess.run(['keytool', *args], env=env, check=True, capture_output=True, **kw)


def make_store(directory, name, password, subject):
    store = directory / f'{name}.p12'
    env = dict(PATH=os.environ['PATH'], HOME=str(directory), BUNNY_LOCAL_PASS=password)
    args = ['-keystore', str(store), '-storetype', 'PKCS12', '-alias', 'bunny-release',
            '-storepass:env', 'BUNNY_LOCAL_PASS']
    keytool(['-genkeypair', *args, '-keyalg', 'RSA', '-keysize', '2048',
             '-dname', subject, '-validity', '1'], env)
    cert = keytool(['-exportcert', *args], env).stdout
    return store, hashlib.sha256(cert).hexdigest()


def run_sign(work, tools, env, label):
    run = Path(tempfile.mkdtemp(prefix=f'{label}-', dir=work))
    (run / 'incoming').mkdir()
    shutil.copyfile(work / 'unsigned.apk', run / 'incoming' / 'unsigned.apk')
    proc = subprocess.run([sys.executable, '-I', str(RELEASE), 'sign'],
                          cwd=run, env=env, capture_output=True, text=True, timeout=120)
    return run, proc


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out')
    args = parser.parse_args()
    tools = Path(os.environ.get('FIXTURE_BUILD_TOOLS', '')).resolve()
    android_jar = Path(os.environ.get('FIXTURE_ANDROID_JAR', '')).resolve()
    if not tools.is_dir() or not (tools / 'apksigner').is_file() or not android_jar.is_file():
        sys.exit('FIXTURE_BUILD_TOOLS (with aapt2/zipalign/apksigner) and FIXTURE_ANDROID_JAR are required')
    for binary in ('keytool', 'openssl'):
        if not shutil.which(binary):
            sys.exit(f'{binary} not found on PATH')

    with tempfile.TemporaryDirectory(prefix='v202-02ci-signing-') as tmp:
        work = Path(tmp)
        sdk = work / 'ANDROID_HOME'
        (sdk / 'build-tools').mkdir(parents=True)
        (sdk / 'build-tools' / '36.0.0').symlink_to(tools, target_is_directory=True)

        password = secrets.token_hex(18)
        store, cert_sha = make_store(work, 'good', password, 'CN=Disposable CI Test')
        debug_store, debug_sha = make_store(work, 'debug', password, 'CN=Android Debug')

        # Manifest-only synthetic APK: no product code or assets.
        (work / 'AndroidManifest.xml').write_text(
            '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="test.only" '
            'android:versionCode="1000000001" android:versionName="1.0.9">'
            '<uses-sdk android:minSdkVersion="26" android:targetSdkVersion="36"/>'
            '<application android:hasCode="false" android:allowBackup="false"/></manifest>')
        subprocess.run([str(tools / 'aapt2'), 'link', '-I', str(android_jar),
                        '--manifest', str(work / 'AndroidManifest.xml'), '-o', str(work / 'linked.apk')],
                       check=True, capture_output=True, timeout=60)
        subprocess.run([str(tools / 'zipalign'), '-P', '16', '4', str(work / 'linked.apk'),
                        str(work / 'unsigned.apk')], check=True, capture_output=True, timeout=60)
        unsigned_sha = sha256(work / 'unsigned.apk')

        base = dict(os.environ)
        for key in list(base):
            if key.startswith(('GITHUB_', 'RUNNER_', 'STORE_', 'CERT_', 'BUNNY_', 'VERSION_', 'EXPECTED', 'TARGET', 'PACKAGE_ID')):
                base.pop(key)
        base.update({
            'GITHUB_EVENT_NAME': 'workflow_dispatch', 'GITHUB_RUN_ATTEMPT': '1',
            'GITHUB_RUN_ID': '123', 'GITHUB_RUN_NUMBER': '1', 'GITHUB_REF': 'refs/heads/main',
            'GITHUB_REF_PROTECTED': 'true', 'GITHUB_REPOSITORY_ID': '1442982636',
            'GITHUB_REPOSITORY': 'Wzdhehe/minimax-bot-android',
            'GITHUB_WORKFLOW_REF': 'Wzdhehe/minimax-bot-android/.github/workflows/bunny-release.yml@refs/heads/main',
            'GITHUB_SHA': 'a' * 40, 'TARGET': 'b' * 40, 'PACKAGE_ID': 'test.only',
            'ANDROID_HOME': str(sdk), 'EXPECTED': unsigned_sha,
            'CERT_SHA256': cert_sha, 'VERSION_FLOOR': '0', 'STORE_PASSWORD': password,
            'STORE_B64': base64.b64encode(store.read_bytes()).decode(), 'HOME': str(work),
        })

        shm_before = set(p.name for p in Path('/dev/shm').iterdir()) if Path('/dev/shm').is_dir() else set()
        run, proc = run_sign(work, tools, base, 'positive')
        shm_after = set(p.name for p in Path('/dev/shm').iterdir()) if Path('/dev/shm').is_dir() else set()
        combined = proc.stdout + proc.stderr
        check('positive.exit_zero', proc.returncode == 0, f'rc={proc.returncode} stderr={proc.stderr.strip()[:160]}')
        signed = run / 'signed'
        files = sorted(p.name for p in signed.iterdir()) if signed.is_dir() else []
        expected_files = sorted(['Bunny-arm64-1000000001-bbbbbbbbbbbb.apk', 'BUILD-INFO.json', 'SHA256SUMS.txt'])
        check('positive.three_artifacts', files == expected_files, f'files={files}')
        if files == expected_files:
            apk = signed / 'Bunny-arm64-1000000001-bbbbbbbbbbbb.apk'
            info = json.loads((signed / 'BUILD-INFO.json').read_text())
            expected_info = {
                'commit': 'b' * 40, 'controller': 'a' * 40, 'package': 'test.only',
                'versionCode': 1000000001, 'run': '123', 'variant': 'arm64Release',
                'certificateSHA256': cert_sha, 'unsignedSHA256': unsigned_sha,
                'nodeArchiveSHA256': '3046c7d7b1675b443b146ea340c1033bf4c6fdb23b810dbebf2416046c582120',
                'sha256': sha256(apk),
            }
            check('positive.receipt_fields', info == expected_info, 'BUILD-INFO.json fields match synthetic input and signed APK digest')
            sums = {}
            for line in (signed / 'SHA256SUMS.txt').read_text().splitlines():
                digest, name = line.split('  ', 1)
                sums[name] = digest
            check('positive.sha256sums',
                  sums == {'Bunny-arm64-1000000001-bbbbbbbbbbbb.apk': sha256(apk),
                           'BUILD-INFO.json': sha256(signed / 'BUILD-INFO.json')},
                  'SHA256SUMS covers APK and BUILD-INFO')
            check('positive.no_secret_in_output',
                  all(secret not in combined and secret not in (signed / 'BUILD-INFO.json').read_text()
                      and secret not in (signed / 'SHA256SUMS.txt').read_text()
                      for secret in (password, base['STORE_B64'])),
                  'password and p12 base64 absent from stdout/stderr/receipt/sums')
            check('positive.umask_mode',
                  stat.S_IMODE(signed.stat().st_mode) == 0o700
                  and all(stat.S_IMODE(p.stat().st_mode) == 0o600 for p in signed.iterdir()),
                  f'dir mode={oct(stat.S_IMODE(signed.stat().st_mode))}')
            check('positive.shm_cleanup',
                  not any(name == 'release.p12' or name.startswith('tmp') and (Path('/dev/shm') / name / 'release.p12').exists()
                          for name in shm_after - shm_before),
                  'no release.p12 left in /dev/shm')
            verify = subprocess.run([str(tools / 'apksigner'), 'verify', '--min-sdk-version', '23',
                                     '--verbose', '--print-certs', str(apk)],
                                    capture_output=True, text=True, timeout=60)
            report = verify.stdout
            signers = re.findall(r'^Signer #\d+ certificate SHA-256 digest:\s*([a-f0-9]{64})$', report, re.M)
            schemes = {i: bool(re.search(rf'^Verified using v{i} scheme .*: true$', report, re.M)) for i in (1, 2, 3)}
            check('positive.apksigner_real_verify',
                  verify.returncode == 0 and signers == [cert_sha] and all(schemes.values()),
                  f'signers={len(signers)} schemes={schemes}')
            align = subprocess.run([str(tools / 'zipalign'), '-c', '-P', '16', '4', str(apk)],
                                   capture_output=True, timeout=60)
            check('positive.zipalign', align.returncode == 0, f'rc={align.returncode}')

        negatives = {
            'wrong_cert': ({'CERT_SHA256': '0' * 64}, 'store certificate mismatch'),
            'debug_subject': ({'CERT_SHA256': debug_sha,
                               'STORE_B64': base64.b64encode(debug_store.read_bytes()).decode()},
                              'debug certificate forbidden'),
            'old_debug_fingerprint': ({'CERT_SHA256': '1cfa9bf0f48f42be6dac4573e81d69d2e12ca86c6338d780fd2ab73b8a095abc'},
                                      'missing or invalid release fingerprint'),
            'missing_floor': ({'VERSION_FLOOR': ''}, 'invalid version counter or floor'),
            'equal_floor': ({'VERSION_FLOOR': '1000000001'}, 'version rollback or Android limit'),
            'runner_debug': ({'RUNNER_DEBUG': '1'}, 'debug logging refused'),
            'bad_base64_redacted': ({'STORE_B64': '%%%', 'STORE_PASSWORD': 'MARKER-keep-private-0123456789'},
                                    'invalid signing store encoding'),
            'missing_store': ({'STORE_B64': ''}, 'missing or oversized signing store'),
        }
        for label, (overrides, expected) in negatives.items():
            env = dict(base)
            env.update(overrides)
            if label != 'bad_base64_redacted':
                secret_password = env['STORE_PASSWORD']
                marker = 'MARKER-keep-private-0123456789'
            else:
                secret_password = 'MARKER-keep-private-0123456789'
                marker = secret_password
            run_dir, result = run_sign(work, tools, env, label)
            output = result.stdout + result.stderr
            produced = list((run_dir / 'signed').glob('*.apk')) if (run_dir / 'signed').is_dir() else []
            check(f'negative.{label}',
                  result.returncode != 0 and expected in output and 'Traceback' not in output
                  and not produced and secret_password not in output and marker not in output,
                  f'rc={result.returncode} msg={output.strip()[:120]}')

    counts = {}
    for item in CHECKS:
        counts[item['status']] = counts.get(item['status'], 0) + 1
    result = {'schema': 'bunny-v20.2-02-ci-signing-fixture-v1', 'mode': 'synthetic-real-tools',
              'summary': counts, 'checks': CHECKS,
              'tools': {'build_tools': str(tools), 'android_jar': str(android_jar),
                        'apksigner_sha256': sha256(tools / 'apksigner'),
                        'zipalign_sha256': sha256(tools / 'zipalign'),
                        'aapt2_sha256': sha256(tools / 'aapt2')}}
    text = json.dumps(result, ensure_ascii=False, indent=2) + '\n'
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(text)
    print(json.dumps({'summary': counts, 'failed': [c['id'] for c in CHECKS if c['status'] == 'FAIL']}, ensure_ascii=False))
    return 1 if counts.get('FAIL') else 0


if __name__ == '__main__':
    sys.exit(main())
