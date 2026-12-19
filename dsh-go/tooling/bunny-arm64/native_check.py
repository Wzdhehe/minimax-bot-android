# SPDX-License-Identifier: AGPL-3.0-only
"""Build and inspect isolated native components without touching product staging."""
import argparse
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile

from gate import ABI, PROBE, SYSTEM, check_ndk, common, consumer, require, runner


def check(ndk, archive, stage):
    check_ndk(ndk)
    spec = importlib.util.spec_from_file_location('backup', PROBE / 'prepare-backup.py')
    backup = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(backup)
    backup.OUTPUT = stage
    require(common.digest(archive) == json.loads(backup.PIN_FILE.read_text())['sha256'], 'wrong_sqlite')
    snapshot, _ = backup.snapshot_inputs()
    source, defines, _ = backup.prepare_sqlite_source(archive)
    tools, cc, cxx = backup.ndk_host_tools(ndk)
    readelf, nm = backup.ndk_tools(ndk)
    triple = backup.TARGETS[ABI]
    lib = backup.compile_abi(ABI, triple, snapshot, source, defines, ndk, tools, cc, cxx)
    backup.verify_library(lib, readelf, nm, 'AArch64')
    publication = stage / 'libmbot_runtime_files.so'
    subprocess.run([*cxx, '--target=' + triple, '-std=c++17', '-fPIC', '-fvisibility=hidden',
                    '-Wall', '-Wextra', '-Werror', '-shared', '-Wl,--no-undefined',
                    '-Wl,-z,max-page-size=16384', '-Wl,-z,common-page-size=16384',
                    PROBE.parents[1] / 'app/android/app/src/main/cpp/runtime_publication.cpp',
                    '-o', publication], check=True)
    require(' T JNI_OnLoad' in common.output(nm, '--dynamic', '--defined-only', publication), 'missing_jni')
    result = {}
    for item in [lib, lib.parent / 'libc++_shared.so', publication]:
        runner['check_loads'](item.read_bytes(), SYSTEM)
        info = consumer.check_android_elf(item, SYSTEM, item.name == 'libc++_shared.so')
        result[item.name] = dict(info, sha256=common.digest(item))
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ndk', type=Path, required=True)
    parser.add_argument('--sqlite', type=Path, required=True)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        print(json.dumps(check(args.ndk.resolve(), args.sqlite.resolve(), Path(tmp)), indent=2))
