# SPDX-License-Identifier: AGPL-3.0-only
"""Linux-only full Preview boot, no provider. Supply trusted host-built inputs only."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile

from gate import common, product, require
from device import PHASES, stats

BASE = '018e95946d3f4de83101becc50b0d8be2a009d09'
BRIDGE = r"""
const io = require('node:fs');
const read = io.readFileSync.bind(io), write = io.writeFileSync.bind(io);
const [root, libs, wrapperFile, descriptorFd, ...handles] = process.argv.slice(1);
const started = performance.now(), marks = {};
let stopNow;
const signalStop = new Promise(resolve => {stopNow = resolve});
const bindings = {
  mbot_product_bridge: {
    waitForStop() {return signalStop;},
    read(name) {
      const keys = {runtime:'runtime.mjs',filesystem:'filesystem.mjs',resources:'resources.json'};
      if (name !== 'sqlite-wrapper' && !Object.hasOwn(keys,name)) throw Error('unknown_asset');
      return read(name === 'sqlite-wrapper' ? wrapperFile : root+'/'+keys[name]);
    },
    progress(key) {if (allowed.has(key)) marks[key]=performance.now()-started;},
    ready() {
      const readyMs = performance.now()-started;
      setImmediate(async () => {
        if (idleSeconds) {
          const samples = [];
          const begin = performance.now(), before = process.cpuUsage();
          for (let i=0; i<=idleSeconds; i+=5) {
            if (i) await new Promise(done => setTimeout(done, Math.max(0, 1000*i - (performance.now()-begin))));
            const {arrayBuffers, rss, heapUsed} = process.memoryUsage();
            const {user, system} = process.cpuUsage(before);
            samples.push({elapsedMs:performance.now()-begin,userUs:user,systemUs:system,arrayBuffers,rss,heapUsed});
          }
          console.log(JSON.stringify({readyMs, marks, samples}));
          stopNow();
          return;
        }
        for (let i=0; i<4; i++) {
          await new Promise(setImmediate);
          global.gc();
        }
        const {arrayBuffers, rss, heapUsed} = process.memoryUsage();
        console.log(JSON.stringify({readyMs, marks, arrayBuffers, rss, heapUsed,
          peakRssKiB:process.resourceUsage().maxRSS}));
        stopNow();
      });
      return true;
    },
    failed() {process.exitCode = 1;},
  },
  mbot_files_bridge: {
    readSync(name) {try {return read('/proc/self/cwd/'+name);} catch(e){if(e.code!=='ENOENT')throw e;}},
    replaceSync(name, bytes) {write('/proc/self/cwd/'+name,bytes);return 'published';},
  },
  mbot_bot_ingress:{next:()=>new Promise(()=>{}), cancel(){}},
  mbot_model_bridge:{open(){throw Error('no_model');},cancel(){}},
  mbot_snapshots_bridge:{},
};
const originalBinding = process._linkedBinding.bind(process);
process._linkedBinding = name=>bindings[name]??originalBinding(name);
process.argv = ['node', descriptorFd, String(process.getuid()), libs, ...handles];
""" + 'const allowed = new Set(' + json.dumps(PHASES) + ');\n'


def sample(program, args):
    with tempfile.TemporaryDirectory() as folder, contextlib.ExitStack() as stack:
        work = Path(folder)
        (work / 'libmbot_sqlite_probe.so').symlink_to(args.addon.resolve())
        descriptor = work / 'descriptor'
        descriptor.write_text(json.dumps(dict(entryPath='/mbot-code/runtime.mjs', port=45123,
                                             token=secrets.token_hex(32), pinCommit=product.PREVIEW_PIN,
                                             broker=None, catalog={'providers': []})))
        descriptor.chmod(0o600)
        files = [stack.enter_context(descriptor.open('rb'))]
        files.extend(stack.enter_context((work / str(i)).open('x+b')) for i in range(8))
        fds = [file.fileno() for file in files]
        bridge = 'const idleSeconds = ' + str(args.idle_seconds) + ';\n' + BRIDGE
        child = subprocess.run(['node', '--expose-gc', '-e', bridge + program,
                                args.bundle.resolve(), work, args.wrapper.resolve(), *map(str, fds)],
                               env={'PATH': os.environ['PATH']}, cwd=work, pass_fds=fds,
                               timeout=30+args.idle_seconds, capture_output=True)
        require(child.returncode == 0 and child.stdout, 'host_boot_failed')
        result = json.loads(child.stdout)
        for key in ('assets', 'runtime_import'):
            start, end = ('assets_loading', 'assets_loaded') if key == 'assets' else (
                'runtime_importing', 'runtime_imported')
            result[key + 'Ms'] = result['marks'][end] - result['marks'][start]
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('bundle', 'wrapper', 'addon'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--rounds', type=int, default=20)
    parser.add_argument('--idle-seconds', type=int, default=0, help='measure current bootstrap without forced GC')
    args = parser.parse_args()
    require(0 <= args.idle_seconds <= 3600 and args.idle_seconds % 5 == 0, 'expected_five_second_intervals')
    require(1 <= args.rounds <= 100, 'invalid_rounds')
    manifest = product.document(args.bundle / 'mobile-manifest.json')
    require(manifest['upstream']['commit'] == product.PREVIEW_PIN, 'wrong_preview')
    require(manifest['dependencyLockSha256'] == common.digest(product.HERE / 'package-lock.json'), 'lock_mismatch')
    for name in ('runtime.mjs', 'filesystem.mjs', 'resources.json'):
        product.matches(args.bundle / name, manifest[name.split('.')[0] + 'Sha256'])
    source = product.NATIVE / 'bootstrap.cjs'
    candidate = source.read_text()
    if args.idle_seconds:
        result = sample(candidate, args)
        samples = result['samples']
        final = samples[-1]
        result.update(kind='linux-idle-no-ui-no-provider', bootstrap=common.digest(source),
                      manifest=common.digest(args.bundle/'mobile-manifest.json'),
                      rssBytes=stats([s['rss'] for s in samples]),
                      cpuPercentOneCore=(final['userUs']+final['systemUs']) / (10*final['elapsedMs']))
        print(json.dumps(result, indent=2))
        return
    baseline = common.output('git', 'show', BASE + ':dsh-go/runtime/native-node/bootstrap.cjs')
    require(candidate.strip() != baseline.strip(), 'install_optional_bootstrap_patch_first')
    programs = {'base': baseline, 'candidate': candidate}
    data = {k: [] for k in programs}
    for i in range(args.rounds + 3):
        for key in (list(programs) if i % 2 == 0 else list(reversed(programs))):
            item = sample(programs[key], args)
            if i >= 3:
                data[key].append(item)
    summary = {k: {name: stats([r[name] for r in rows]) for name in rows[0] if name != 'marks'}
               for k, rows in data.items()}
    print(json.dumps(dict(kind='linux-preview-no-provider', base=BASE,
                          candidate=hashlib.sha256(candidate.encode()).hexdigest(),
                          manifest=common.digest(args.bundle / 'mobile-manifest.json'),
                          addon=common.digest(args.addon), wrapper=common.digest(args.wrapper),
                          summary=summary, samples=data), indent=2))


if __name__ == '__main__':
    main()
