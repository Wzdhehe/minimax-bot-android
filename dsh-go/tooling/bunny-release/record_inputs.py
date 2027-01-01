#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Capture trusted build inputs before signing. Never extract the APK to supply these roots."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import verify_release as gate


def inventory(assets, libs):
    files = {}
    for base, prefix in ((assets, 'assets/'), (libs, gate.ABI)):
        if not base.is_dir() or base.is_symlink():
            raise ValueError('expected staging directory')
        for path in base.rglob('*'):
            if path.is_symlink():
                raise ValueError('symlink in staging')
            name = prefix + path.relative_to(base).as_posix()
            if path.is_file() and gate.pinned(name):
                files[name] = gate.sha256_file(path)
    required = gate.B_REQUIRED_PREVIEW | gate.EXTRA_REQUIRED_PREVIEW
    missing = sorted(name for name in required if gate.pinned(name) and name not in files)
    if missing:
        raise ValueError('missing staged resources: ' + ', '.join(missing))
    return files


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    for name in ('repo', 'assets', 'libs'):
        p.add_argument('--' + name, type=Path, required=True)
    p.add_argument('--commit', required=True)
    args = p.parse_args()
    if not gate.is_hex(args.commit, 40, lower=True):
        p.error('full lowercase commit SHA required')
    repo = gate.checkout(args)
    files = inventory(args.assets, args.libs)
    if files[gate.PLUGIN] != gate.sha256_file(repo / gate.PHONE):
        p.error('phone-use.json differs from checkout')
    if files[gate.ABI + 'libnode.so'] != gate.EXPECTED_NODE_SHA256:
        p.error('unexpected libnode.so')
    print(json.dumps(dict(commit=args.commit, files=files), sort_keys=True))
