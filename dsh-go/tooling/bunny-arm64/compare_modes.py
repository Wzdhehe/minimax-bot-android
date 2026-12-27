# SPDX-License-Identifier: AGPL-3.0-only
"""Compare two extracted CI report directories. No device access or APK execution."""
import argparse
import json
from pathlib import Path

from build_mode import ABI, require


def load(directory):
    info, inv = (json.loads((directory/name).read_text()) for name in
                 ('BUILD-INFO.json', 'APK-INVENTORY.json'))
    require(not inv['issues'] and info['sha256'] == inv['sha256'] and info['bytes'] == inv['apk_bytes'],
            'inconsistent_inventory')
    return info, inv


def compare(before, after):
    old, a = before
    new, b = after
    for key in ('commit', 'package', 'nodeArchiveSHA256', 'permissions', 'exported'):
        require(old[key] == new[key], 'different_'+key)
    protected = ('assets/mbot/', 'assets/ubuntu/', ABI)
    variable = {ABI+n for n in ('libflutter.so', 'libapp.so', 'libvmservice_snapshot.so',
                                'libVkLayer_khronos_validation.so')}
    def fixed(inv):
        return {r['path']:r['sha256'] for r in inv['entries']
                if r['path'].startswith(protected) and r['path'] not in variable}
    left, right = fixed(a), fixed(b)
    require(left.keys() == right.keys(), 'runtime_file_set_changed')
    changed = sorted(n for n in left if left[n] != right[n])
    require(ABI+'libnode.so' in left and ABI+'libnode.so' not in changed, 'node_drift')
    delta = {name:b['groups'].get(name, {}).get('packed', 0)-a['groups'].get(name, {}).get('packed', 0)
             for name in sorted(a['groups'].keys() | b['groups'].keys())}
    delta['ZIP overhead'] = b['overhead']-a['overhead']
    total = new['bytes']-old['bytes']
    require(sum(delta.values()) == total, 'inventory_math')
    return dict(commit=old['commit'], modes=[old['mode'], new['mode']],
                apkBytes=[old['bytes'], new['bytes']], deltaBytes=total, groupDeltaBytes=delta,
                sameCertificate=old['certificateSHA256']==new['certificateSHA256'],
                reviewChangedRuntimeFiles=changed)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('before', type=Path)
    parser.add_argument('after', type=Path)
    args = parser.parse_args()
    print(json.dumps(compare(load(args.before), load(args.after)), indent=2))
