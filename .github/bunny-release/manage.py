#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Read-only GitHub diagnostics and local archive/upgrade checks."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

import release as r


def upgrade(previous, package, cert, code):
    r.require(previous.get('package') == package == r.PACKAGE, '包名变化，无法原地更新。')
    r.require(re.fullmatch('[a-f0-9]{64}', cert) and cert != r.OLD_CERT and previous.get('certificateSHA256') == cert,
              '历史证书或当前指纹不匹配，不能覆盖安装。')
    old = previous.get('versionCode')
    r.require(type(old) is int and type(code) is int and 0 < old < code <= 2100000000, '版本号未递增。')


def doctor(pin=None, previous=None, get=r.api):
    bad = []
    def check(label, task):
        try:
            result = task()
            if not result:
                raise r.Refused('missing')
        except (KeyError, TypeError, ValueError, IndexError, OSError, subprocess.SubprocessError, r.Refused):
            print('[缺失或无权确认]', label)
            bad.append(label)
            return None
        print('[通过]', label)
        return result

    def branch(name):
        data = get('branches/' + name.replace('/', '%2F'))
        r.rules(name, get)
        return data['protected'] is True and data['name'] == name and data['commit']['sha']

    def variables(path):
        doc = get(path + '/variables?per_page=100')
        r.require(len(doc['variables']) == doc['total_count'], 'incomplete')
        return {v['name']: v['value'] for v in doc['variables']}

    def secrets(path):
        doc = get(path + '/secrets?per_page=100')
        r.require(len(doc['secrets']) == doc['total_count'], 'incomplete')
        return {item['name'] for item in doc['secrets']}

    def node(values):
        with tempfile.TemporaryDirectory() as tmp:
            r.fetch_node(dict(RUNNER_TEMP=tmp, NODE_BLOB=values.get('BUNNY_NODE_BLOB_ID', '')))
            return True

    def repository():
        data = get('')
        return data['id'] == 1442982636 and data['default_branch'] == 'main'
    check('核对仓库 ID 与默认分支 main', repository)
    for name in ['main', 'release/bunny']:
        sha = check(name+' 建立 Ruleset，禁止删除、强推并要求审查及过期批准失效', lambda: branch(name))
        if sha and name == 'release/bunny' and re.fullmatch('[a-f0-9]{40}', sha):
            print('候选 SHA', sha)
            check('检查候选 pubspec 版本', lambda: r.candidate_name(sha, get))
    check('在 main 启用 bunny-release.yml', lambda: get('actions/workflows/'+r.WORKFLOW)['state'] == 'active')
    for name in ('.github/bunny-release/release.py', 'dsh-go/tooling/bunny-release/verify_release.py'):
        check('main 安装 '+name, lambda: get('contents/'+name+'?ref=main')['type'] == 'file')
    path = 'environments/'+r.PRODUCTION
    check('创建 bunny-production，仅允许 main，独立审批并禁用自审和绕过', lambda: r.environment(get))
    repo = check('读取仓库变量，需 Variables 读取权限', lambda: {'values': variables('actions')})
    settings = check('读取 bunny-production 变量，需环境读取权限', lambda: variables(path)) or {}
    names = {'BUNNY_RELEASE_P12_BASE64', 'BUNNY_RELEASE_PASSWORD'}
    check('两个签名 Secret 仅放在 bunny-production', lambda: names <= secrets(path))
    check('确认仓库级没有同名签名 Secret', lambda: not names.intersection(secrets('actions')))
    def resource():
        data = get('actions/artifacts/17911705972')
        print('原始 Node artifact 到期时间', data['expires_at'])
        return not data['expired'] and data['digest'] == 'sha256:'+r.ARCHIVE and data['size_in_bytes'] == r.SIZE

    if not repo or not repo['values'].get('BUNNY_NODE_BLOB_ID'):
        check('确认原始 Node artifact 未过期，失效时请接入审核后的 Git blob', resource)
    check('BUNNY_VERSION_FLOOR 填已发放最高版本号',
          lambda: re.fullmatch('0|[1-9][0-9]{0,9}', settings['BUNNY_VERSION_FLOOR']) and
          int(settings['BUNNY_VERSION_FLOOR']) < 2100000000)
    if repo:
        values = repo['values']
        check('核对永久包名 '+r.PACKAGE, lambda: values.get('BUNNY_APPLICATION_ID', r.PACKAGE) == r.PACKAGE)
        check('核验 Node ZIP，过期时配置 BUNNY_NODE_BLOB_ID', lambda: node(values))
        if not values.get('BUNNY_NODE_BLOB_ID'):
            print('[提醒] 仍依赖会过期的 Actions artifact。')
        def next_code():
            runs = get('actions/workflows/'+r.WORKFLOW+'/runs?per_page=1')['workflow_runs']
            n = runs[0]['run_number'] if runs else 0
            return r.version(str(n+1), settings['BUNNY_VERSION_FLOOR'], r.BASE)
        check('设置 BUNNY_VERSION_FLOOR 并确认下一版本递增', next_code)
        if previous:
            check('与上一份正式回执核对包名、证书和下一版本',
                  lambda: upgrade(previous, r.PACKAGE, settings['BUNNY_CERT_SHA256'], next_code()) is None)
    fp = settings.get('BUNNY_CERT_SHA256', '')
    check('核对 BUNNY_CERT_SHA256 与本地公开证书', lambda: re.fullmatch('[0-9a-f]{64}', fp)
          and fp != r.OLD_CERT and (pin is None or fp == pin))
    print('仍需本人确认规则绕过名单、审批人及私钥可用性。未读取 Secret 内容。')
    return not bad


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['doctor', 'node', 'upgrade'])
    parser.add_argument('file', type=Path, nargs='?')
    parser.add_argument('--certificate', type=Path)
    parser.add_argument('--previous', type=Path)
    parser.add_argument('--copy', type=Path)
    args = parser.parse_args()
    if args.action == 'node':
        r.require(args.file, '请提供原始 ZIP 路径。')
        r.archive(args.file)
        if args.copy:
            target = args.copy.resolve()
            r.require(target.is_absolute() and not any((p/'.git').exists() for p in target.parents),
                      '请在仓库外保留归档。')
            with target.open('xb') as dest:
                dest.write(args.file.read_bytes())
            r.archive(target)
        print('Node ZIP 校验通过。Git blob', r.BLOB)
        return
    pin = hashlib.sha256(args.certificate.read_bytes()).hexdigest() if args.certificate else None
    previous = json.loads(args.previous.read_text()) if args.previous else None
    if args.action == 'upgrade':
        r.require(pin and previous and args.file, '需要新回执、--previous 和 --certificate。')
        info = json.loads(args.file.read_text())
        r.require(info['certificateSHA256'] == pin, '当前回执与本地证书不一致。')
        upgrade(previous, info['package'], pin, info['versionCode'])
        print('回执的包名、指纹与递增版本匹配。安装前仍需核验实际 APK。')
        return
    import shutil
    r.require(shutil.which('gh'), '请先安装 GitHub CLI 并运行 gh auth login。')
    status = subprocess.run(['gh', 'auth', 'status', '--hostname', 'github.com'], capture_output=True)
    r.require(status.returncode == 0, '请先运行 gh auth login --hostname github.com')
    print('[通过] GitHub CLI 已登录')
    if not doctor(pin, previous):
        sys.exit(1)


if __name__ == '__main__':
    try:
        main()
    except r.Refused as error:
        sys.exit(str(error))
    except Exception:
        sys.exit('检查失败。请确认 gh、文件路径及访问权限。')
