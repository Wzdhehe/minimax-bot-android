# SPDX-License-Identifier: AGPL-3.0-only
"""Rebuild one approved skill in a disposable directory as the guest worker."""
import base64
import hashlib
from pathlib import Path
import re
import sys
import tempfile


def require(ok, reason='invalid_skill'):
    if not ok:
        raise ValueError(reason)


def validate_requirements(text):
    # No pip options, indexes, links, local paths or executable setup hooks.
    from importlib import metadata
    for row in text.splitlines():
        spec = row.split('#', 1)[0].strip()
        if not spec:
            continue
        match = re.fullmatch(r'([a-zA-Z0-9][a-zA-Z0-9._-]{0,70})(?:==([a-zA-Z0-9.]{1,40}))?', spec)
        require(match, 'unsupported_requirement')
        name, pin = match.groups()
        try:
            version = metadata.version(name)
        except metadata.PackageNotFoundError:
            raise ValueError('dependency_unavailable:' + name) from None
        require(not pin or version == pin, 'dependency_version:' + name)


def materialize(root, entry, files):
    require(isinstance(files, list) and len(files) <= 48)
    total = 0
    seen = {entry.casefold()}
    for item in files:
        name = item['path']
        parts = name.split('/')
        require(0 < len(name) <= 200 and len(parts) <= 8 and
                all(re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_.+-]{0,95}', s) for s in parts))
        require(name == 'requirements.txt' or len(parts) > 1 and parts[0] in
                ('scripts', 'assets', 'resources', 'templates', 'references'))
        require(name.casefold() not in seen)
        seen.add(name.casefold())
        raw = base64.b64decode(item['base64'], validate=True)
        total += len(raw)
        require(total <= 122880 and hashlib.sha256(raw).hexdigest() == item['sha256'])
        if name in ('requirements.txt', 'scripts/requirements.txt'):
            validate_requirements(raw.decode('utf-8-sig'))
        target = root.joinpath(*parts)
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open('xb') as f:
            f.write(raw)


def run(a, execute):
    name = a['script']
    require(re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,90}\.(py|sh)', name))
    source = a['source'].encode()
    require(0 < len(source) <= 65536 and hashlib.sha256(source).hexdigest() == a['sha256'])
    python = name.endswith('.py')
    require(a['engine'] == ('python' if python else 'bash'))
    args = a['arguments']
    require(isinstance(args, list) and len(args) <= 32 and
            all(isinstance(s, str) and '\0' not in s and len(s.encode()) <= 2048 for s in args))
    with tempfile.TemporaryDirectory(dir='/tmp') as scratch:
        root = Path(scratch)
        entry = 'scripts/' + name
        materialize(root, entry, a.get('files', []))
        script = root / entry
        script.parent.mkdir(exist_ok=True)
        with script.open('xb') as f:
            f.write(source)
        argv = [sys.executable, '-B'] if python else ['/bin/bash', '--noprofile', '--norc']
        return execute([*argv, str(script), *args], skill_dir=scratch)
