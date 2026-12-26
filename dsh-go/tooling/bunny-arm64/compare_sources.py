# SPDX-License-Identifier: AGPL-3.0-only
"""Diagnostic only. No output to product staging, no writing of trusted pins."""
import ast
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import zipfile
import release

gate = release.gate
verify = runpy.run_path(str(release.PROBE/'verify-arm64-source-run.py'))
repo = 'Wzdhehe/minimax-bot-android'


def inspect_run(run, record, pin):
    receipt = verify['verify'](run, repo, 'feat/t-plugins', verify['github_api'])
    print(receipt, flush=True)
    subprocess.run(['git','merge-base','--is-ancestor',receipt['commit'],'HEAD'],check=True)
    with tempfile.TemporaryDirectory() as scratch:
        outer, inner = (Path(scratch)/n for n in ('transport.zip','candidate.zip'))
        with outer.open('xb') as out:
            subprocess.run(['gh','api',f"repos/{repo}/actions/artifacts/{receipt['artifactId']}/zip"],
                           check=True,stdout=out,stderr=subprocess.DEVNULL)
        release.extract(outer,inner,receipt['outerArtifactSha256'])
        with zipfile.ZipFile(inner) as z:
            gate.consumer.safe_members(z)
            config = ast.literal_eval(z.read('include/node/config.gypi').decode())['variables']
            print({k:config.get(k) for k in ('OS','target_arch','node_shared','node_module_version',
                  'v8_enable_i18n_support','icu_small','v8_enable_pointer_compression','v8_enable_sandbox',
                  'v8_enable_31bit_smis_on_64bit_arch')},flush=True)
            inventory = {n:hashlib.sha256(z.read(n)).hexdigest() for n in sorted(z.namelist()) if n!='build-info.json'}
            print('Payload',len(inventory),hashlib.sha256(json.dumps(inventory,sort_keys=True).encode()).hexdigest(),flush=True)
        release.review(inner,receipt,record,pin)
        return inventory


if __name__ == '__main__':
    first, second = os.environ['FIRST'], os.environ['SECOND']
    release.require(first!=second,'distinct_runs_required')
    reviewed, pin = gate.provenance()
    # Frozen observations of run 51928171802 from independent job 51947136344.
    # Diagnostic comparison baseline only. Never read by release.py or gate.py.
    reference=dict(reviewed,librarySha256='86a5f246fdddbab75e2473cfc7f91ac5917bc92be6bdcd9691c61bd4177ab9af',
                   configSha256='0632491c8d4500f00f5cde7b6a2a48d94628d6fcad6910d568712c30d8bd6f2d')
    release.require(inspect_run(first,reference,pin)==inspect_run(second,reference,pin),'different_payloads')
    print('Both builds match for all regular file bytes except per-run build metadata. No admission.')
