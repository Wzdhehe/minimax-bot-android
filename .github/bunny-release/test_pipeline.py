# SPDX-License-Identifier: AGPL-3.0-only
import base64
from contextlib import chdir
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import manage
import release as r
from test_release import ENV, XML

spec = importlib.util.spec_from_file_location('custody', Path(__file__).with_name('init-key.py'))
keys = importlib.util.module_from_spec(spec)
spec.loader.exec_module(keys)


class Pipeline(unittest.TestCase):
    def setUp(self):
        self.env = dict(ENV, MODE='signed', GITHUB_ACTOR='owner', VERSION_BASE='1000000000',
                        VERSION_NAME='1.0.9', CERT_SHA256='3'*64, EXPECTED='2'*64, PACKAGE_ID=r.PACKAGE)
        self.tmp = tempfile.TemporaryDirectory(dir='/dev/shm' if Path('/dev/shm').is_dir() else None)
        self.addCleanup(self.tmp.cleanup)
        self.enterContext(chdir(self.tmp.name))
        self.rules = [dict(type='deletion'), dict(type='non_fast_forward'),
                      dict(type='pull_request', parameters=dict(required_approving_review_count=1,
                                                               dismiss_stale_reviews_on_push=True))]
        self.review = dict(type='required_reviewers', prevent_self_review=True, reviewers=[1])
        self.policy = dict(type='branch', name='main')
        self.approval = dict(state='approved', user=dict(login='reviewer'), environments=[dict(id=7)])

    def get(self, path):
        if path.startswith('branches/'):
            name = path[9:].replace('%2F', '/')
            return dict(name=name, protected=True, commit=dict(sha=ENV['GITHUB_SHA' if name == 'main' else 'TARGET']))
        if path.startswith('rules/'):
            return self.rules
        if path == 'environments/bunny-production':
            return dict(name=r.PRODUCTION, id=7, deployment_branch_policy=dict(custom_branch_policies=True),
                        protection_rules=[self.review])
        if path.endswith('deployment-branch-policies'):
            return dict(total_count=1, branch_policies=[self.policy])
        if path.endswith('approvals'):
            return [self.approval]
        if path.startswith('actions/workflows/'):
            return dict(workflow_runs=[dict(id=77, run_number=18)])
        self.fail(path)

    def test_approval_and_rules(self):
        r.secure_current(self.env, True, self.get)
        for obj, changes in [(self.review, {'reviewers': []}), (self.review, {'prevent_self_review': False}),
                             (self.policy, {'name': '*'}), (self.policy, {'type': 'tag'}),
                             (self.approval, {'state': 'rejected'}), (self.approval, {'user': {'login':'OWNER'}}),
                             (self.approval, {'environments': [{'id': 2}]}),
                             (self.rules[-1]['parameters'], {'required_approving_review_count': 0})]:
            with patch.dict(obj, changes), self.assertRaises(r.Refused):
                r.secure_current(self.env, True, self.get)
        self.rules.pop(0)
        with self.assertRaises(r.Refused):
            r.secure_current(self.env, True, self.get)

    def test_unsigned_does_not_read_environment(self):
        self.review.clear()
        r.secure_current(dict(self.env, MODE='unsigned'), False, self.get)

    def test_retry_and_upgrade(self):
        code = r.identity(self.env)
        old = dict(package=r.PACKAGE, certificateSHA256='3'*64, versionCode=code)
        new = r.identity(dict(self.env, GITHUB_RUN_NUMBER='19'))
        manage.upgrade(old, r.PACKAGE, '3'*64, new)
        for package, cert, value in [('other.id', '3'*64, new), (r.PACKAGE, '4'*64, new),
                                     (r.PACKAGE, '3'*64, code), (r.PACKAGE, '3'*64, code-1)]:
            with self.assertRaises(r.Refused):
                manage.upgrade(old, package, cert, value)
        with self.assertRaises(r.Refused):
            r.version('1', str(code))
        self.assertGreater(r.version('1', str(code), str(code)), code)

    def test_untrusted_version(self):
        for bad in ['v1', '1.2.3\nother=foo','$(id)', '1.2.3 + 4', '../x']:
            with self.assertRaises(r.Refused):
                r.release_name(bad)
        get = lambda _: {'content': base64.b64encode(b'version: 1.0.9+1\n').decode()}
        self.assertEqual(r.candidate_name('b'*40, get), '1.0.9')

    def test_exact_permissions(self):
        permissions = 'INTERNET RECEIVE_BOOT_COMPLETED FOREGROUND_SERVICE FOREGROUND_SERVICE_SPECIAL_USE FOREGROUND_SERVICE_MICROPHONE POST_NOTIFICATIONS WAKE_LOCK RECORD_AUDIO'
        xml = XML.replace('<application ', ''.join(f'<uses-permission android:name="android.permission.{p}"/>'
                          for p in permissions.split())+'<application android:extractNativeLibs="false" ')
        xml = xml.replace('android:versionCode', 'android:versionName="1.0.9" android:versionCode')
        r.manifest(xml, 'example.bunny', 1000000018, '1.0.9')
        for old, new in [('android.permission.INTERNET','fake.INTERNET'), ('1.0.9','1.1.0'),
                         ('<manifest ', '<manifest split="abi" ')]:
            with self.assertRaises(r.Refused):
                r.manifest(xml.replace(old,new), 'example.bunny', 1000000018, '1.0.9')

    def test_no_artifact_path_or_origin_substitution(self):
        p = Path('payload.zip')
        for name in ('../unsigned.apk','control/script','signed.apk'):
            with zipfile.ZipFile(p,'w') as z:
                z.writestr(name,b'x')
            with self.assertRaises(r.Refused):
                r.unpack(p)
        with self.assertRaises(r.Refused):
            r.download(self.env, lambda _: dict(total_count=1,artifacts=[
                dict(name='unsigned-77-1', expired=False, id=5, workflow_run=dict(id=76))]))
        with zipfile.ZipFile(p,'w') as z:
            z.writestr('unsigned.apk',b'ok')
        r.unpack(p)
        self.assertEqual(r.incoming(hashlib.sha256(b'ok').hexdigest()).read_bytes(), b'ok')

    def test_receipt_binds_every_field(self):
        root = Path('signed')
        root.mkdir()
        apk = root/('Bunny-arm64-1000000018-'+'a'*12+'.apk')
        apk.write_bytes(b'signed')
        meta = root/'BUILD-INFO.json'
        info = dict(commit='a'*40, controller='b'*40, package=r.PACKAGE, versionName='1.0.9',
                    versionCode=1000000018, runNumber=18, versionBase=1000000000, run='77', variant='arm64Release',
                    certificateSHA256='3'*64, unsignedSHA256='2'*64, sha256=r.digest(apk), nodeArchiveSHA256=r.ARCHIVE)
        def write(data):
            meta.write_text(json.dumps(data))
            (root/'SHA256SUMS.txt').write_text(''.join(f'{r.digest(p)}  {p.name}\n' for p in [apk,meta]))
        write(info)
        r.receipt(self.env, 1000000018)
        for key in info:
            write({**info, key:'changed'})
            with self.assertRaises(r.Refused):
                r.receipt(self.env, 1000000018)

    def test_independent_report_must_bind_actual_digest(self):
        Path('inventory').mkdir()
        inventory = Path('inventory/inputs.json')
        inventory.write_text('{}')
        env = dict(ANDROID_HOME='sdk', TARGET='1'*40, EXPECTED='e'*64, INPUTS_SHA256=r.digest(inventory),
                   GITHUB_RUN_NUMBER='1', GITHUB_SHA='2'*40, GITHUB_RUN_ID='11', CERT_SHA256='a'*64)
        def fake(cmd, **kwargs):
            return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps(report))
        report = dict(schema='bunny-release-v20.3-1', mode='signed', signatureVerified=True,
                      passed=True, failures=[], metrics={'apk':{'sha256':'f'*64},'inputsSha256':r.digest(inventory)})
        with patch.object(subprocess,'run',fake):
            r.independent(env, 'f'*64)
            for change in [dict(passed=False), dict(failures=['bad']), dict(signatureVerified=False),
                           dict(mode='unsigned'), dict(metrics={**report['metrics'],'apk':{'sha256':'0'*64}})]:
                with patch.dict(report,change), self.assertRaises(r.Refused):
                    r.independent(env, 'f'*64)
            report.update(mode='unsigned', signatureVerified=False)
            report['metrics']['apk']['sha256'] = env['EXPECTED']
            r.independent(env)
            inventory.write_text('changed')
            with self.assertRaises(r.Refused):
                r.independent(env)

    def test_old_ubuntu_data(self):
        root = Path(__file__).resolve().parents[2]/'dsh-go/runtime/bunny-ubuntu'
        apk = Path('synthetic')
        with zipfile.ZipFile(apk,'w') as z:
            z.writestr('assets/ubuntu/boot.json',json.dumps(dict(build_inputs={'old':'pin'})))
        with self.assertRaises(r.Refused):
            r.ubuntu(apk,root)

    def test_node_archive_substitution(self):
        p=Path('mirror')
        p.write_bytes(b'x')
        with self.assertRaises(r.Refused):
            r.archive(p)
        with patch.object(r,'SIZE',1), self.assertRaises(r.Refused):
            r.archive(p)

    def test_local_restore_disposable_only(self):
        src = Path.cwd()/'fixture'
        pwd = secrets.token_hex(18)
        real = keys.keytool
        def disposable(dest,password,op,*args):
            if op == '-genkeypair':
                self.assertIn('4096',args)
                args = ('-keyalg','RSA','-keysize','2048','-validity','1','-dname','CN=Disposable Recovery Test')
            return real(dest,password,op,*args)
        with patch.object(keys,'keytool',disposable):
            keys.initialize(src,pwd)
        pin = r.digest(src/keys.PUBLIC)
        backup, restored = Path.cwd()/'backup', Path.cwd()/'restored'
        self.assertEqual(keys.copy_checked(src,backup,pwd,pin),pin)
        self.assertEqual(keys.copy_checked(backup,restored,pwd,pin),pin)
        with self.assertRaises(r.Refused):
            keys.verify(restored,pwd,'0'*64)
        with self.assertRaises(subprocess.CalledProcessError):
            keys.verify(restored,'wrong-password')
        with self.assertRaises(r.Refused):
            keys.directory(restored)
        (backup/keys.PUBLIC).write_bytes(b'changed')
        with self.assertRaises(r.Refused):
            keys.verify(backup,pwd,pin)
        (Path.cwd()/'.git').mkdir()
        with self.assertRaises(r.Refused):
            keys.directory(Path.cwd()/'inside')

    def test_readonly_doctor(self):
        import io
        from contextlib import redirect_stdout
        fp = '3'*64
        settings = {'BUNNY_CERT_SHA256': fp, 'BUNNY_VERSION_FLOOR': '12262100'}
        names = ['BUNNY_RELEASE_PASSWORD', 'BUNNY_RELEASE_P12_BASE64']
        def get(path):
            if not path:
                return dict(id=1442982636, default_branch='main')
            if path.startswith('contents/'):
                return dict(type='file', content=base64.b64encode(b'version: 1.0.9+1').decode())
            if path == 'actions/workflows/'+r.WORKFLOW:
                return dict(state='active')
            if '/variables?' in path:
                values = settings if path.startswith('environments/') else {'BUNNY_NODE_BLOB_ID':r.BLOB}
                return dict(total_count=len(values), variables=[dict(name=k,value=v) for k,v in values.items()])
            if '/secrets?' in path:
                rows = names if path.startswith('environments/') else []
                return dict(total_count=len(rows), secrets=[dict(name=k) for k in rows])
            return self.get(path)
        old = dict(package=r.PACKAGE, certificateSHA256=fp, versionCode=1000000018)
        with patch.object(r,'fetch_node') as fetch, redirect_stdout(io.StringIO()):
            self.assertTrue(manage.doctor(fp, old, get))
            self.assertEqual(fetch.call_args.args[0]['NODE_BLOB'], r.BLOB)
            self.assertFalse(manage.doctor('0'*64, old, get))
            with patch.dict(settings, BUNNY_VERSION_FLOOR='1000000019'):
                self.assertFalse(manage.doctor(fp, old, get))
            names.pop()
            self.assertFalse(manage.doctor(fp, old, get))

    def test_refuse_unapproved_source_and_noninteractive_key(self):
        with patch.object(subprocess, 'run') as run, self.assertRaises(r.Refused):
            r.fetch_node(dict(NODE_BLOB='https://example.invalid/other'))
        run.assert_not_called()
        with patch.dict(os.environ, CI='true'), self.assertRaises(r.Refused):
            keys.local()
