# SPDX-License-Identifier: AGPL-3.0-only
"""Stage an ARM64 Ubuntu bundle offline and optionally build the existing Preview."""
import argparse
from pathlib import Path
import os
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
DSH = HERE.parents[1]
DEFAULT = DSH/'tooling/mobile-runtime-bundle/build/bunny-ubuntu/arm64-v8a'


def run(name, *args):
    subprocess.run([sys.executable, '-B', HERE/name, *args], check=True, cwd=HERE)


def prepare(cache, output, fetch=False, verify_only=False):
    if output.is_symlink():
        raise ValueError('invalid bundle link')
    if output.exists() or verify_only:
        run('verify_bundle.py', output/'boot', output/'engine')
        return
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent, prefix='prepare-') as tmp:
        staged = Path(tmp)/'bundle'
        boot = staged/'boot'
        run('fetch_inputs.py', cache, *([] if fetch else ['--offline']))
        run('build_image.py', '--ubuntu', cache/'arm.tar.gz', '--python', cache/'arm-py.tar.gz',
            '--kernel', cache/'arm-kernel', '--out', boot)
        run('stage_engine.py', '--cache', cache/'debs', '--out', staged/'engine',
            *(['--fetch'] if fetch else []))
        run('verify_bundle.py', boot, staged/'engine')
        # Never retain the intermediate, unpacked boot pair in the Gradle source root.
        (boot/'root.zst').unlink()
        (boot/'Image').unlink()
        staged.rename(output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--cache', type=Path, default=DEFAULT.parent/'inputs')
    parser.add_argument('--out', type=Path, default=DEFAULT)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--fetch', action='store_true', help='fetch pinned build inputs on this host')
    mode.add_argument('--verify-only', action='store_true')
    mode.add_argument('--build-apk', action='store_true', help='local build host only, requires verified Node/SQLite staging')
    parser.add_argument('--mode', choices=('debug', 'profile', 'release'), default='debug')
    a = parser.parse_args()
    output = a.out.absolute()
    prepare(a.cache.resolve(), output, a.fetch, a.verify_only)
    print('Verified Bunny Ubuntu root', output)
    if a.build_apk:
        env = dict(os.environ, ORG_GRADLE_PROJECT_bunnyUbuntuBundle=str(output),
                   ORG_GRADLE_PROJECT_bunnyUbuntuMode='required')
        env['ORG_GRADLE_PROJECT_bunnyBuildMode'] = a.mode
        if a.mode != 'debug':
            env['ORG_GRADLE_PROJECT_bunnySingleArm64'] = 'true'
        subprocess.run(['flutter', 'build', 'apk', '--'+a.mode, '--target-platform', 'android-arm64',
                        '--flavor', 'arm64', '--dart-define=BUNNY_PREVIEW=true'],
                       cwd=DSH/'app', env=env, check=True)
