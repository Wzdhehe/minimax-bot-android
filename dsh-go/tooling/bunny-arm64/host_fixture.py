# SPDX-License-Identifier: AGPL-3.0-only
"""Generate disposable Linux-only Preview fixtures outside the repository."""
import argparse
import ast
from pathlib import Path
import re
import runpy
import subprocess
import sys

from gate import PROBE, REPO, common, require


def build(stage, archive, headers, source):
    require(sys.platform == 'linux' and not stage.is_relative_to(REPO), 'external_linux_stage_required')
    sqlite = runpy.run_path(str(PROBE / 'prepare-sqlite.py'))
    pin = sqlite['PIN']
    require(common.digest(archive) == pin['sha256'], 'wrong_sqlite')
    version = (headers / 'node_version.h').read_text()
    values = [re.search(r'#define NODE_' + k + r'_VERSION\s+(\d+)', version)[1]
              for k in ('MAJOR', 'MINOR', 'PATCH')]
    require(values[0] == '24' and 'v' + '.'.join(values) == common.output('node', '-v'),
            'host_headers_mismatch')
    esbuild = PROBE.parent / 'model-sdk-probe/node_modules/@esbuild/linux-x64/bin/esbuild'
    require(common.output(esbuild, '--version') == pin['esbuildVersion'], 'wrong_esbuild')
    upstream = common.sources(source)
    stage.mkdir(mode=0o700)
    sql = stage / 'sqlite'
    sqlite['extract'](archive, sql)
    addon = sqlite['instrument_addon'](sql)
    defs = ast.literal_eval((sql / 'deps/defines.gypi').read_text())['defines']
    require(all(re.fullmatch('[A-Za-z_0-9=-]+', s) for s in defs), 'invalid_sqlite_defines')
    inc = sql / 'deps/sqlite3'
    obj = stage / 'sqlite.o'
    subprocess.run(['cc', '-fPIC', '-DNDEBUG', *['-D'+d for d in defs], '-c', inc/'sqlite3.c', '-o', obj],
                   check=True)
    cpp = PROBE / 'src/main/cpp'
    subprocess.run(['g++', '-std=c++20', '-DNDEBUG', '-fPIC', '-shared', '-DBUILDING_NODE_EXTENSION',
                    '-DNODE_GYP_MODULE_NAME=better_sqlite3', '-I', headers, '-I', inc,
                    addon, cpp/'fd_vfs.cpp', cpp/'fd_vfs_node.cpp', obj, '-o', stage/'libmbot_sqlite_probe.so'],
                   check=True)
    subprocess.run([esbuild, sql/'lib/index.js', '--bundle', '--platform=node', '--format=cjs',
                    '--external:bindings', '--outfile=' + str(stage/'wrapper.cjs')], check=True)
    common.bundle_preview(upstream, stage/'mobile')
    print('Linux host test only. Never copy the host addon to Android staging.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ('stage', 'sqlite', 'headers', 'source'):
        parser.add_argument('--'+key, required=True, type=Path)
    args = parser.parse_args()
    build(args.stage.resolve(), args.sqlite.resolve(), args.headers.resolve(), args.source.resolve())
