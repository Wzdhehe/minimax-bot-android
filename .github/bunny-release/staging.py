# SPDX-License-Identifier: AGPL-3.0-only
"""Run the product's existing gates only on the disposable, secretless build VM."""
import json
import os
from pathlib import Path
import shutil
import sys
import urllib.request

sys.path.insert(0, str(Path('dsh-go/tooling/bunny-arm64').resolve()))
import release  # Product's gate, not the main-only release policy.
import gate


def inputs(tmp):
    record, pin = gate.provenance()
    receipt = record['sourceReview']
    node = tmp/'node.zip'
    release.extract(tmp/'reviewed.zip', node, receipt['outerArtifactSha256'])
    release.review(node, dict(receipt, commit=record['producer']['commit']), record, pin)
    gate.inspect_archive(node, record, pin)
    sql = json.loads((release.PROBE/'sqlite-runtime-pin.json').read_text())
    gate.require(sql['url'].startswith('https://registry.npmjs.org/better-sqlite3/'), 'sqlite_source')
    sqlite = tmp/'sqlite.tgz'
    with urllib.request.urlopen(sql['url'], timeout=90) as src, sqlite.open('xb') as dst:
        shutil.copyfileobj(src, dst)
    gate.require(release.sha(sqlite) == sql['sha256'], 'sqlite_digest')


def packaged(apk, sdk):
    record, _ = gate.provenance()
    gate.verify_staging(record)
    summary = gate.product.verify(gate.runner['STAGED'], gate.ABI, preview=True)
    platforms = gate.product.document(sdk/'ndk'/gate.consumer.NDK_REVISION/'meta/system_libs.json')
    gate.runner['check_zip'](apk, summary, {k for k, v in platforms.items() if int(v) <= 26})
    release.inspect(apk)
    gate.backup_manifest(release.output(sdk/'build-tools/36.0.0/aapt2', 'dump', 'xmltree',
                                        apk, '--file', 'AndroidManifest.xml'))


if __name__ == '__main__':
    if sys.argv[1] == 'inputs':
        inputs(Path(os.environ['RUNNER_TEMP']))
    else:
        packaged(Path(sys.argv[1]), Path(os.environ['ANDROID_HOME']))
