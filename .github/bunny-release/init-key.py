#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Run once on the owner's offline workstation. No upload or Base64 output."""
import getpass
import hashlib
import os
from pathlib import Path
import subprocess
import sys


def main():
    if len(sys.argv) != 2 or not sys.stdin.isatty() or not sys.stdout.isatty() or os.name != 'posix':
        sys.exit('Use a local Linux/macOS terminal: python3 init-key.py /absolute/new/private-directory')
    if any(os.getenv(key) for key in ('CI', 'GITHUB_ACTIONS', 'CODESPACES', 'CODEX_CI', 'CODEX_CLOUD')):
        sys.exit('Do not generate a production key in CI or cloud workspaces.')
    dest = Path(sys.argv[1])
    if not dest.is_absolute() or dest.exists() or any((p/'.git').exists() for p in dest.resolve().parents):
        sys.exit('Choose a new absolute directory outside any checkout.')
    password = getpass.getpass('New unique password (24+ printable ASCII characters): ')
    if not (len(password) >= 24 and password.isascii() and password.isprintable()
            and password == password.strip() and password == getpass.getpass('Confirm password: ')):
        sys.exit('Invalid or mismatched password.')
    os.umask(0o077)
    dest.mkdir(mode=0o700)
    store = dest/'bunny-release.p12'
    args = ['-keystore', store, '-storetype', 'PKCS12', '-alias', 'bunny-release',
            '-storepass:env', 'BUNNY_LOCAL_PASS']
    env = dict(PATH=os.environ['PATH'], HOME=os.environ['HOME'], BUNNY_LOCAL_PASS=password)
    subprocess.run(['keytool', '-genkeypair', *args, '-keyalg', 'RSA', '-keysize', '4096',
                    '-sigalg', 'SHA256withRSA', '-validity', '15000', '-dname', 'CN=Bunny Android Release'],
                   env=env, check=True)
    der = subprocess.check_output(['keytool', '-exportcert', *args], env=env)
    (dest/'certificate.der').write_bytes(der)
    print('BUNNY_CERT_SHA256=' + hashlib.sha256(der).hexdigest())
    print('Back up this directory and the password separately before importing into GitHub.')


if __name__ == '__main__':
    main()
