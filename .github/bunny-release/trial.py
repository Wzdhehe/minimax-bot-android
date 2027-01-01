# SPDX-License-Identifier: AGPL-3.0-only
"""One-use test certificate. No production credentials or publication."""
import base64, hashlib, os, secrets, subprocess, sys, tempfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import release as r

def trial():
    os.umask(0o077)
    env = dict(os.environ)
    env.update(VERSION_BASE=r.BASE, VERSION_FLOOR='0', PACKAGE_ID=r.PACKAGE,
               VERSION_NAME='1.0.9', INPUTS_SHA256=r.digest(Path('inventory/inputs.json')))
    code = r.version(env['GITHUB_RUN_NUMBER'], '0')
    tools = Path(env['ANDROID_HOME'])/'build-tools/36.0.0'
    apk = r.incoming(env['EXPECTED'])
    r.verify(apk, tools, env, code)
    r.ubuntu(apk, Path('data/dsh-go/runtime/bunny-ubuntu'))
    r.independent(env)
    with tempfile.TemporaryDirectory(dir='/dev/shm') as d:
        store = Path(d)/'trial.p12'
        password = secrets.token_hex(32)
        args = ['-storetype','PKCS12','-keystore',store,'-alias','bunny-release','-storepass:env','TRIAL_PASS']
        private = dict(PATH=env['PATH'], HOME=d, TRIAL_PASS=password)
        subprocess.run(['keytool','-genkeypair','-keyalg','RSA','-keysize','3072','-validity','365',
                        '-dname','CN=Bunny Temporary Trial',*args],env=private,check=True)
        cert = subprocess.check_output(['keytool','-exportcert',*args],env=private)
        env['CERT_SHA256'] = hashlib.sha256(cert).hexdigest()
        r.sign(apk, tools, dict(env, STORE_PASSWORD=password, STORE_B64=base64.b64encode(store.read_bytes()).decode()), code)
    print('Verified SHA-256', r.post(env, tools, code))

if __name__ == '__main__':
    trial()
