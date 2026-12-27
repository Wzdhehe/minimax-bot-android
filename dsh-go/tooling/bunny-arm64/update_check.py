# SPDX-License-Identifier: AGPL-3.0-only
"""Read-only eligibility check for two base APKs. Never contacts adb."""
import argparse
from pathlib import Path
import re
import subprocess
import xml.etree.ElementTree as ET

from release import ANDROID, PACKAGE, require


def identity(path, signer):
    cert = subprocess.check_output([signer, 'verify', '--print-certs', path], text=True)
    fingerprints = re.findall(r'^Signer #\d+ certificate SHA-256 digest:\s*([a-fA-F0-9]{64})\s*$', cert, re.M)
    require(len(fingerprints) == 1, 'expected_one_signer')
    root = ET.fromstring(subprocess.check_output(['apkanalyzer', 'manifest', 'print', path]))
    require(root.get(ANDROID+'versionCodeMajor', '0') == '0', 'unsupported_major_version')
    return root.get('package'), fingerprints[0].lower(), int(root.attrib[ANDROID+'versionCode'])


def compare(old, new):
    require(old[0] == new[0] == PACKAGE, 'stop_package_changed')
    require(old[1] == new[1], 'stop_signer_changed')
    require(0 < old[2] < new[2] <= 2100000000, 'stop_version_not_newer')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('installed_base', type=Path)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('--apksigner', default='apksigner')
    args = parser.parse_args()
    compare(identity(args.installed_base, args.apksigner), identity(args.candidate, args.apksigner))
    print('Package, signer and increasing versionCode match. No device action taken.')
