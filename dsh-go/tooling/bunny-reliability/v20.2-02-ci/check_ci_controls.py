#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Read-only QA checks for the Bunny V20.2 02-ci release/signing controls.

Default mode is offline: static workflow/policy checks plus synthetic unit
checks against .github/bunny-release/release.py. It never modifies the
repository, never runs GitHub Actions, and never touches signing secrets.
--live only performs unauthenticated GET requests against the public GitHub
REST API to snapshot branch/ruleset/environment/artifact state.
"""
import argparse
import ast
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
POLICY_DIR = ROOT / '.github' / 'bunny-release'
WORKFLOW = ROOT / '.github' / 'workflows' / 'bunny-release.yml'
REPO = 'Wzdhehe/minimax-bot-android'
NODE_ARTIFACT = 17911705972
NODE_BLOB = 'fdc0fc7f0fb9fd8c381a75c51da201e6b3e9571b'
NODE_ARCHIVE = '3046c7d7b1675b443b146ea340c1033bf4c6fdb23b810dbebf2416046c582120'

CHECKS = []


def record(cid, status, category, detail):
    CHECKS.append({'id': cid, 'status': status, 'category': category, 'detail': detail})


def check(cid, condition, category, detail):
    record(cid, 'PASS' if condition else 'FAIL', category, detail)


def load_release():
    spec = importlib.util.spec_from_file_location('bunny_v202_02_ci_release', POLICY_DIR / 'release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def refused(module, fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except module.Refused as exc:
        return str(exc)
    return None


def static_checks():
    text = WORKFLOW.read_text()
    policy = (POLICY_DIR / 'release.py').read_text()
    build_sh = (POLICY_DIR / 'build.sh').read_text()
    init_key = (POLICY_DIR / 'init-key.py').read_text()

    uses = re.findall(r'^\s*-?\s*uses:\s*(\S+)', text, re.M)
    check('workflow.actions_pinned', bool(uses) and all(re.fullmatch(r'[^@]+@[0-9a-f]{40}', u) for u in uses),
          'static', f'{len(uses)} uses lines, all 40-hex pinned')
    check('workflow.least_permission',
          'contents: read' in text and 'actions: read' in text and not re.search(r'\bwrite\b', text),
          'static', 'contents:read + actions:read, no write permission token')
    check('workflow.no_publish', not re.search(r'gh release|create-release|git tag|softprops', text),
          'static', 'no tag/GitHub Release step')
    check('workflow.manual_only',
          'workflow_dispatch:' in text and not re.search(r'^\s{2}(push|pull_request|schedule):', text, re.M),
          'static', 'workflow_dispatch only')
    check('workflow.concurrency',
          'group: bunny-production-signing' in text and 'cancel-in-progress: false' in text,
          'static', 'serialized concurrency group, no cancellation')
    check('workflow.build_if',
          "github.repository_id == '1442982636'" in text and "github.ref == 'refs/heads/main'" in text
          and 'github.ref_protected' in text and 'github.run_attempt == 1' in text,
          'static', 'build gated on repo id, main, protected ref, first attempt')

    if '\n  sign:\n' in text:
        before, sign = text.split('\n  sign:\n', 1)
    else:
        before, sign = text, ''
    check('workflow.sign_job_split', bool(sign), 'static', 'sign job section located')
    check('workflow.secrets_isolated', 'secrets.' not in before and 'secrets.' in sign,
          'static', 'secrets.* referenced only in sign job')
    check('workflow.environment_gate', 'environment: bunny-production' in sign,
          'static', 'sign job references bunny-production environment')
    check('workflow.sign_no_product',
          all(bad not in sign for bad in ('product/', 'ref: ${{ inputs.', 'gradle', 'flutter ', 'cache@')),
          'static', 'sign job has no product/inputs checkout or build/cache step')
    check('workflow.sign_control_main',
          sign.count('ref: ${{ github.sha }}') >= 1 and 'sparse-checkout: .github/bunny-release' in sign
          and 'persist-credentials: false' in sign,
          'static', 'sign checks out main control sparsely without persisted credentials')
    check('workflow.sign_digest_binding',
          'EXPECTED: ${{ needs.verify.outputs.digest }}' in sign and 'release.py" current' in sign
          and 'release.py" sign' in sign and 'test "${RUNNER_DEBUG:-0}" != 1' in sign,
          'static', 'recheck current before signing verified digest, debug logging refused')
    check('workflow.sign_inputs_redacted',
          'python3 -I "$POLICY/release.py" current' in sign and 'python3 -I "$POLICY/release.py" sign' in sign,
          'static', 'policy invoked with python3 -I')
    check('workflow.artifact_retention',
          'retention-days: 1' in before and 'retention-days: 30' in sign
          and before.count('if-no-files-found: error') >= 1 and sign.count('if-no-files-found: error') >= 1
          and 'compression-level: 0' in before and 'compression-level: 0' in sign,
          'static', 'unsigned 1 day, signed 30 days, fail on missing file, store-only')
    check('workflow.artifact_names',
          'unsigned-${{ github.run_id }}-${{ github.run_attempt }}' in before
          and 'Bunny-ARM64-Release-${{ github.run_number }}-${{ inputs.commit }}' in sign,
          'static', 'artifact names bind run/attempt or version/commit')
    check('workflow.verify_uses_build_digest',
          'EXPECTED: ${{ needs.build.outputs.digest }}' in before and 'needs.verify.outputs.digest' in sign,
          'static', 'verify consumes build digest; sign consumes verify digest')

    tree = ast.parse(policy)
    imports = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imports.update(a.name.split('.')[0] for a in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imports.add(node.module.split('.')[0])
    allowed = {'base64', 'hashlib', 'json', 'os', 'pathlib', 're', 'subprocess', 'sys', 'tempfile', 'xml', 'zipfile'}
    check('policy.stdlib_only', imports <= allowed, 'static', 'imports=' + ','.join(sorted(imports)))
    check('policy.isolation_primitives',
          all(s in policy for s in ("os.umask(0o077)", "TemporaryDirectory(dir='/dev/shm')",
                                   "BUNNY_PASS", "'--v1-signing-enabled', 'true'",
                                   "'--v2-signing-enabled', 'true'", "'--v3-signing-enabled', 'true'",
                                   "'--v4-signing-enabled', 'false'", "'--min-sdk-version', '23'",
                                   "'-c', '-P', '16', '4'", "env=clean", "debug logging refused")),
          'static', 'policy uses private /dev/shm, clean child env, v1+v2+v3, 16KiB zipalign')
    check('policy.cert_policy',
          "OLD_CERT = '1cfa9bf0f48f42be6dac4573e81d69d2e12ca86c6338d780fd2ab73b8a095abc'" in policy
          and 'cert != OLD_CERT' in policy and 'store certificate mismatch' in policy
          and "b'android debug' not in subject.lower()" in policy
          and 'unexpected signer or signature schemes' in policy,
          'static', 'old debug fingerprint and Android Debug subject rejected; single signer + v1/v2/v3 required')
    check('policy.pins',
          NODE_ARCHIVE in policy and f'actions/artifacts/{NODE_ARTIFACT}/zip' in policy
          and NODE_BLOB in policy and '86a5f246fdddbab75e2473cfc7f91ac5917bc92be6bdcd9691c61bd4177ab9af' in policy,
          'static', 'Node archive hash, artifact id, allowed blob id and libnode hash pinned')
    check('policy.identity_gates',
          all(s in policy for s in ('workflow_dispatch', "'1'", "'1442982636'", 'refs/heads/main',
                                    'GITHUB_REF_PROTECTED')) and 'GITHUB_WORKFLOW_REF' in policy,
          'static', 'dispatch/attempt/repo/ref/protected/workflow_ref identity checks present')
    check('build_unsigned_guards',
          'test ! -e dsh-go/app/android/key.properties' in build_sh
          and 'ORG_GRADLE_PROJECT_bunnyUnsignedRelease=true' in build_sh
          and "grep -Fq 'bunnyUnsignedRelease'" in build_sh,
          'static', 'unsigned build rejects key.properties and requires Gradle unsigned switch')
    check('init_key_guards',
          all(s in init_key for s in ('isatty', 'GITHUB_ACTIONS', 'dest.exists()', "p/'.git'", 'umask(0o077)', "'4096'", "'15000'")),
          'static', 'init-key requires local TTY, new path outside git, RSA-4096, 15000 days')
    check('workflow_no_patch_reapply',
          'docs/bunny-v202-unsigned.patch' not in text,
          'static', 'workflow does not apply the legacy unsigned patch')


def synthetic_checks(module):
    env = dict(GITHUB_EVENT_NAME='workflow_dispatch', GITHUB_RUN_ATTEMPT='1', GITHUB_RUN_ID='77',
               GITHUB_RUN_NUMBER='18', GITHUB_REF_PROTECTED='true', GITHUB_REF='refs/heads/main',
               GITHUB_REPOSITORY_ID='1442982636', GITHUB_REPOSITORY=module.REPO,
               TARGET='a' * 40, GITHUB_SHA='b' * 40,
               GITHUB_WORKFLOW_REF=f'{module.REPO}/.github/workflows/{module.WORKFLOW}@refs/heads/main',
               PACKAGE_ID='example.bunny')
    run = lambda **kw: module.identity({**env, **kw})
    check('synthetic.identity_valid', run() == 1000000018, 'synthetic', 'valid identity => versionCode 1000000018')
    bad_fields = [('TARGET', 'main'), ('TARGET', 'a' * 39), ('TARGET', 'A' * 40),
                  ('GITHUB_REPOSITORY_ID', '123'), ('GITHUB_REPOSITORY', 'fork/repo'),
                  ('GITHUB_REF', 'refs/heads/feat/t-plugins'), ('GITHUB_REF_PROTECTED', 'false'),
                  ('GITHUB_EVENT_NAME', 'push'), ('PACKAGE_ID', ''), ('GITHUB_RUN_ATTEMPT', '2'),
                  ('GITHUB_WORKFLOW_REF', 'other')]
    failures = [k for k, v in bad_fields if refused(module, lambda: module.identity({**env, k: v})) is not None]
    check('synthetic.identity_refusals', len(failures) == len(bad_fields), 'synthetic',
          f'refused {len(failures)}/{len(bad_fields)} malformed identities')

    def good_get(path):
        if path == 'branches/main':
            return dict(name='main', protected=True, commit=dict(sha=env['GITHUB_SHA']))
        if path == 'branches/release%2Fbunny':
            return dict(name='release/bunny', protected=True, commit=dict(sha=env['TARGET']))
        return dict(workflow_runs=[dict(id=77, run_number=18)])

    module.current(env, good_get)
    triples = [
        ('main unprotected', lambda path: dict(name='main', protected=False, commit=dict(sha=env['GITHUB_SHA'])) if path == 'branches/main' else good_get(path)),
        ('release unprotected', lambda path: dict(name='release/bunny', protected=False, commit=dict(sha=env['TARGET'])) if path.startswith('branches/release') else good_get(path)),
        ('main sha drift', lambda path: dict(name='main', protected=True, commit=dict(sha='c' * 40)) if path == 'branches/main' else good_get(path)),
        ('release sha drift', lambda path: dict(name='release/bunny', protected=True, commit=dict(sha='c' * 40)) if path.startswith('branches/release') else good_get(path)),
        ('superseded run', lambda path: dict(workflow_runs=[dict(id=78, run_number=19)]) if path.startswith('actions/') else good_get(path)),
    ]
    ok = sum(refused(module, lambda get=get: module.current(env, get)) is not None for _, get in triples)
    check('synthetic.branch_and_latest_refusals', ok == len(triples), 'synthetic',
          f'refused {ok}/{len(triples)} unprotected/drifted/superseded states')

    check('synthetic.version_floor', module.version('1', '0') == 1000000001 and module.version('1', '12262100') == 1000000001
          and module.version('1100000000', '0') == 2100000000, 'synthetic', '1e9+run_number, floor can be 0 or 12262100')
    bad_versions = [('1', ''), ('1', '1000000001'), ('1', '1000000002'), ('0', '0'), ('01', '0'), ('-1', '0'),
                    ('1100000001', '0'), ('7', '1000000007')]
    ok = sum(refused(module, module.version, n, f) is not None for n, f in bad_versions)
    check('synthetic.version_refusals', ok == len(bad_versions), 'synthetic',
          f'refused {ok}/{len(bad_versions)} invalid/rolled-back versions including equal floor')

    xml = ('<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="example.bunny" '
           'android:versionCode="1000000018"><application android:allowBackup="false">'
           '<service android:name="test.runtime.IsolatedBotService" android:isolatedProcess="true" android:exported="false"/>'
           '<service android:name="bunny.ubuntu.WorkerService" android:isolatedProcess="true" android:exported="false"/>'
           '<service android:name="test.isolation.SqliteBackupService" android:isolatedProcess="true" android:exported="false"/>'
           '<service android:name="test.bot.BunnyPhoneService" android:enabled="false" '
           'android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE"/></application></manifest>')
    module.manifest(xml, 'example.bunny', 1000000018)
    mutations = [('1000000018', '1'), ('example.bunny', 'wrong.app'), ('enabled="false"', 'enabled="true"'),
                 ('<application ', '<application android:debuggable="true" '),
                 ('<application ', '<application android:testOnly="true" '),
                 ('allowBackup="false"', 'allowBackup="true"'),
                 ('isolatedProcess="true"', 'isolatedProcess="false"')]
    ok = sum(refused(module, module.manifest, xml.replace(a, b), 'example.bunny', 1000000018) is not None for a, b in mutations)
    check('synthetic.manifest_refusals', ok == len(mutations), 'synthetic',
          f'refused {ok}/{len(mutations)} manifest mutations')
    version_xml = xml.replace('android:versionCode="1000000018"',
                              'android:versionCode="1000000018" android:versionName="9.9.9-any"')
    module.manifest(version_xml, 'example.bunny', 1000000018)
    record('observation.version_name_not_checked', 'INFO', 'static',
           'release.py manifest() accepts arbitrary versionName; workflow does not pin versionName (pubspec currently 1.0.9)')

    good = dict(CERT_SHA256='1' * 64, STORE_PASSWORD='x' * 24, STORE_B64='Zml4dHVyZQ==')
    cred_bad = [{'CERT_SHA256': module.OLD_CERT}, {'CERT_SHA256': ''}, {'STORE_B64': '%%%'},
                {'STORE_B64': ''}, {'STORE_PASSWORD': ''}, {'STORE_PASSWORD': 'x' * 23}]
    ok = sum(refused(module, module.credentials, {**good, **b}) is not None for b in cred_bad)
    check('synthetic.credential_refusals', ok == len(cred_bad), 'synthetic', f'refused {ok}/{len(cred_bad)} bad credential sets')

    report = ('Signer #1 certificate SHA-256 digest: ' + '1' * 64 + '\n'
              'Verified using v1 scheme (JAR signing): true\n'
              'Verified using v2 scheme (APK Signature Scheme v2): true\n'
              'Verified using v3 scheme (APK Signature Scheme v3): true\n')
    module.signed_cert(report, '1' * 64)
    scheme_bad = [report.replace('v1 scheme (JAR signing): true', 'v1 scheme (JAR signing): false'),
                  report.replace('v2 scheme (APK Signature Scheme v2): true', 'v2 scheme (APK Signature Scheme v2): false'),
                  report.replace('v3 scheme (APK Signature Scheme v3): true', 'v3 scheme (APK Signature Scheme v3): false'),
                  report + 'Signer #2 certificate SHA-256 digest: ' + '1' * 64 + '\n']
    ok = sum(refused(module, module.signed_cert, r, '1' * 64) is not None for r in scheme_bad)
    ok += refused(module, module.signed_cert, report, '0' * 64) is not None
    check('synthetic.signer_scheme_refusals', ok == len(scheme_bad) + 1, 'synthetic',
          f'refused {ok}/{len(scheme_bad) + 1} missing-scheme/multi-signer/wrong-fingerprint reports')

    with tempfile.TemporaryDirectory(prefix='v202-02ci-payload-') as tmp:
        apk = Path(tmp) / 'candidate.apk'
        node = hashlib.sha256(b'x').hexdigest()
        original = module.NODE
        module.NODE = node
        try:
            def create(names):
                with zipfile.ZipFile(apk, 'w') as z:
                    for name in names:
                        z.writestr(name, b'x')
            create(module.REQUIRED)
            module.payload(apk)
            extras = ['lib/x86/libnode.so', 'META-INF/CERT.RSA', 'key.p12',
                      'assets/flutter_assets/kernel_blob.bin']
            refusals = 0
            for extra in extras:
                create(module.REQUIRED | {extra})
                refusals += refused(module, module.payload, apk) is not None
            create(module.REQUIRED - {'classes.dex'})
            refusals += refused(module, module.payload, apk) is not None
            create(module.REQUIRED)
            import warnings
            with warnings.catch_warnings():
                warnings.simplefilter('ignore')
                with zipfile.ZipFile(apk, 'a') as z:
                    z.writestr('classes.dex', b'y')
            refusals += refused(module, module.payload, apk) is not None
            check('synthetic.payload_refusals', refusals == len(extras) + 2, 'synthetic',
                  f'refused {refusals}/{len(extras) + 2} extra ABI/signature/key/debug/missing/duplicate payload cases')
        finally:
            module.NODE = original

    with tempfile.TemporaryDirectory(prefix='v202-02ci-key-') as tmp:
        target = Path(tmp) / 'new-dir'
        proc = subprocess.run([sys.executable, '-B', str(POLICY_DIR / 'init-key.py'), str(target)],
                              stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=20)
        check('synthetic.init_key_noninteractive_refusal',
              proc.returncode != 0 and 'Use a local Linux/macOS terminal' in proc.stdout + proc.stderr
              and not target.exists(), 'synthetic',
              'init-key refuses non-TTY invocation and creates no directory')


def live_get(url):
    req = urllib.request.Request(url, headers={'Accept': 'application/vnd.github+json',
                                               'User-Agent': 'bunny-v20.2-02-ci-qa'})
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as exc:
        try:
            body = json.load(exc)
        except Exception:
            body = {'message': str(exc)}
        return exc.code, body


def live_checks():
    api = f'https://api.github.com/repos/{REPO}'
    out = {}
    code, repo = live_get(api)
    out['repo'] = {'http': code, 'private': repo.get('private'), 'visibility': repo.get('visibility'),
                   'default_branch': repo.get('default_branch'), 'pushed_at': repo.get('pushed_at')}
    code, main = live_get(f'{api}/branches/main')
    out['main'] = {'http': code, 'protected': main.get('protected'), 'sha': (main.get('commit') or {}).get('sha')}
    code, rel = live_get(f'{api}/branches/release%2Fbunny')
    out['release_bunny'] = {'http': code, 'protected': rel.get('protected'),
                            'sha': (rel.get('commit') or {}).get('sha'), 'message': rel.get('message')}
    code, rulesets = live_get(f'{api}/rulesets')
    out['rulesets'] = {'http': code, 'count': len(rulesets) if isinstance(rulesets, list) else None,
                       'names': [r.get('name') for r in rulesets] if isinstance(rulesets, list) else rulesets}
    code, rules = live_get(f'{api}/rules/branches/main')
    out['rules_main'] = {'http': code, 'count': len(rules) if isinstance(rules, list) else None,
                         'types': [r.get('type') for r in rules] if isinstance(rules, list) else rules}
    code, envs = live_get(f'{api}/environments')
    out['environments'] = {'http': code, 'total_count': envs.get('total_count'),
                           'names': [e.get('name') for e in envs.get('environments', [])]}
    code, _ = live_get(f'{api}/contents/.github/workflows/bunny-release.yml?ref=main')
    out['workflow_on_main_http'] = code
    code, _ = live_get(f'{api}/contents/.github/bunny-release?ref=main')
    out['control_dir_on_main_http'] = code
    code, workflows = live_get(f'{api}/actions/workflows?per_page=100')
    paths = [w.get('path') for w in workflows.get('workflows', [])] if isinstance(workflows, dict) else []
    out['workflows'] = {'http': code, 'has_bunny_release': '.github/workflows/bunny-release.yml' in paths,
                        'count': len(paths)}
    code, _ = live_get(f'{api}/git/blobs/{NODE_BLOB}')
    out['pinned_node_blob_http'] = code
    code, art = live_get(f'{api}/actions/artifacts/{NODE_ARTIFACT}')
    out['node_artifact'] = {'http': code, 'id': art.get('id'), 'name': art.get('name'),
                            'size_in_bytes': art.get('size_in_bytes'), 'expired': art.get('expired'),
                            'created_at': art.get('created_at'), 'expires_at': art.get('expires_at')}
    blockers = []
    if not out['main'].get('protected'):
        blockers.append('main 未受保护 (protected=false)')
    if not out['rulesets'].get('count'):
        blockers.append('仓库无 ruleset (rulesets=[])')
    if out['release_bunny'].get('http') != 200:
        blockers.append('release/bunny 分支不存在 (HTTP 404)')
    elif not out['release_bunny'].get('protected'):
        blockers.append('release/bunny 未受保护')
    if not out['environments'].get('total_count'):
        blockers.append('环境池为空，bunny-production 未创建')
    if out['workflow_on_main_http'] != 200:
        blockers.append('main 上没有 bunny-release.yml，无法手动触发')
    if out['control_dir_on_main_http'] != 200:
        blockers.append('main 上没有 .github/bunny-release 控制脚本')
    if out['pinned_node_blob_http'] != 200:
        blockers.append('固定 Node Git blob fdc0fc... 未保留 (HTTP 404)')
    if out['node_artifact'].get('expired'):
        blockers.append('Node artifact 17911705972 已过期')
    out['missing_for_first_release'] = blockers
    record('live.repository_snapshot', 'INFO', 'live', json.dumps(out, ensure_ascii=False, sort_keys=True))
    record('live.first_release_blockers', 'BLOCKED' if blockers else 'PASS', 'live',
           '; '.join(blockers) if blockers else 'public prerequisites present')
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--live', action='store_true', help='read public GitHub REST state (GET only)')
    parser.add_argument('--out', help='write JSON result to this path')
    args = parser.parse_args()
    static_checks()
    synthetic_checks(load_release())
    live = live_checks() if args.live else None
    counts = {}
    for item in CHECKS:
        counts[item['status']] = counts.get(item['status'], 0) + 1
    head = subprocess.run(['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], capture_output=True, text=True, check=True).stdout.strip()
    result = {'schema': 'bunny-v20.2-02-ci-controls-v1', 'repo': REPO, 'head': head,
              'collected_at': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
              'mode': 'offline+live' if args.live else 'offline',
              'summary': counts, 'checks': CHECKS, 'live': live}
    text = json.dumps(result, ensure_ascii=False, indent=2) + '\n'
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(text)
    print(json.dumps({'summary': counts, 'failed': [c['id'] for c in CHECKS if c['status'] == 'FAIL']},
                     ensure_ascii=False))
    return 1 if counts.get('FAIL') else 0


if __name__ == '__main__':
    sys.exit(main())
