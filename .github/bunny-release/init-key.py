#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Local interactive key custody. Never uploads or displays private material."""
import argparse
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import warnings

import release as r

STORE = 'bunny-release.p12'
PUBLIC = 'certificate.der'
RECORD = 'identity.json'


def local():
    if not sys.stdin.isatty() or not sys.stdout.isatty() or any(os.getenv(key) for key in
            ('CI', 'GITHUB_ACTIONS', 'CODESPACES', 'CODEX_CI', 'CODEX_CLOUD', 'CODEX_THREAD_ID')):
        raise r.Refused('仅限本人可信电脑的交互终端，禁止在云端或 CI 生成或恢复密钥。')
    warnings.simplefilter('error', getpass.GetPassWarning)
    os.umask(0o077)


def outside(path):
    r.require(path.is_absolute() and not path.is_symlink() and
              not any((p/'.git').exists() for p in (path.resolve(), *path.resolve().parents)),
              '请使用仓库以外的绝对路径，避免符号链接。')


def directory(dest):
    outside(dest)
    r.require(not dest.exists(), '拒绝覆盖已有目录。')
    dest.mkdir(mode=0o700)
    if os.name == 'nt':
        # New, empty directory. Remove inherited access before writing a key.
        sid = subprocess.check_output(['whoami.exe', '/user', '/fo', 'csv', '/nh'])
        user = re.search(rb'S-1-[0-9-]+', sid).group().decode()
        subprocess.run(['icacls.exe', str(dest), '/inheritance:r', '/grant:r', f'*{user}:(OI)(CI)F'],
                       capture_output=True, check=True)


def keytool(dest, password, operation, *args):
    env = {k: os.environ[k] for k in ('PATH', 'HOME', 'SystemRoot', 'USERPROFILE', 'TEMP', 'TMP', 'JAVA_HOME')
           if k in os.environ}
    env['BUNNY_LOCAL_PASS'] = password
    return subprocess.check_output(['keytool', operation, '-keystore', dest/STORE, '-storetype', 'PKCS12',
                                    '-alias', 'bunny-release', '-storepass:env', 'BUNNY_LOCAL_PASS', *args],
                                   env=env, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)


def metadata(dest, der):
    return dict(package=r.PACKAGE, alias='bunny-release', certificateSHA256=hashlib.sha256(der).hexdigest(),
                storeSHA256=r.digest(dest/STORE))


def initialize(dest, password):
    directory(dest)
    keytool(dest, password, '-genkeypair', '-keyalg', 'RSA', '-keysize', '4096', '-sigalg', 'SHA256withRSA',
            '-validity', '15000', '-dname', 'CN=Bunny Android Release')
    der = keytool(dest, password, '-exportcert')
    (dest/PUBLIC).write_bytes(der)
    (dest/RECORD).write_text(json.dumps(metadata(dest, der), indent=2), encoding='utf-8')


def verify(dest, password, pin=None):
    outside(dest)
    r.require(all((dest/name).is_file() and not (dest/name).is_symlink() for name in (PUBLIC, RECORD, STORE)),
              '备份不完整。')
    der = keytool(dest, password, '-exportcert')
    info = metadata(dest, der)
    r.require(der == (dest/PUBLIC).read_bytes() and json.loads((dest/RECORD).read_text()) == info,
              '备份内容或签名身份不一致。')
    fp = info['certificateSHA256']
    r.require(fp != r.OLD_CERT and (pin is None or fp == pin), '证书与独立保存的指纹不一致。')
    # A public certificate alone cannot sign this in-memory CSR.
    keytool(dest, password, '-certreq')
    return fp


def copy_checked(src, dest, password, pin):
    expected = verify(src, password, pin)
    directory(dest)
    for name in (STORE, PUBLIC, RECORD):
        with (dest/name).open('xb') as output:
            output.write((src/name).read_bytes())
    return verify(dest, password, expected)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['init', 'fingerprint', 'backup', 'restore'])
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path, nargs='?')
    parser.add_argument('--pin')
    args = parser.parse_args()
    local()
    outside(args.source)
    password = getpass.getpass('PKCS#12 密码（不会显示）: ')
    if args.action == 'init':
        r.require(len(password) >= 24 and password.isascii() and password.isprintable()
                  and password == password.strip() and password == getpass.getpass('请再次输入: '),
                  '密码不一致或不符合要求。')
        initialize(args.source, password)
    if args.action in ('backup', 'restore'):
        r.require(args.destination and args.pin, '复制和恢复必须提供新目录与 --pin 原证书指纹。')
        fp = copy_checked(args.source, args.destination, password, args.pin)
    else:
        fp = verify(args.source, password, args.pin)
    print('BUNNY_CERT_SHA256=' + fp)


if __name__ == '__main__':
    try:
        main()
    except r.Refused as error:
        sys.exit(str(error))
    except Exception:
        sys.exit('本地密钥操作失败。检查 JDK、路径、权限和密码。不会覆盖已有文件。')
