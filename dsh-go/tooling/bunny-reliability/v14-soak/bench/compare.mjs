// SPDX-License-Identifier: AGPL-3.0-only
// Warmup + 5 measured repetitions per mode on the same machine and fixture.
// Reports median and min/max for final GC post-heap/external/arrayBuffers and
// retained rows; short runs are not a substitute for the long wall-clock soak.
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, resolveProductRoot } from '../lib/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const root = resolveProductRoot(process.argv.slice(2));
const outDir = path.resolve(String(args.out || path.join(here, '..', 'out', 'bench')));
const reps = Number(args.reps ?? 5);
const durationSec = Number(args.duration ?? 8);
const intervalSec = Number(args.interval ?? 3);
const maxRate = Number(args['max-rate'] ?? 9);
fs.mkdirSync(outDir, { recursive: true });
let head = null;
try { head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch {}
const worker = path.join(here, '..', 'soak', 'soak.mjs');
const modes = ['bounded', 'no-cleanup', 'empty'];
const metrics = ['rss', 'heapPost', 'heapPre', 'extPost', 'extPreMax', 'abPost', 'abPreMax', 'maxWal', 'retainedRows', 'fixturePruned', 'productPruned', 'iterations'];
const results = {};
function runOne(mode, label) {
  const dir = path.join(outDir, 'rep-' + mode + '-' + label + '-' + process.pid);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const res = spawnSync(process.execPath, ['--expose-gc', worker,
    '--root=' + root, '--out=' + dir, '--tag=' + mode, '--mode=' + mode,
    '--duration=' + durationSec, '--segment=0', '--interval=' + intervalSec, '--max-rate=' + maxRate,
  ], { encoding: 'utf8', timeout: (durationSec + 60) * 1000, env: { ...process.env, NODE_NO_WARNINGS: '1' } });
  let seg = null;
  try {
    const files = fs.readdirSync(dir).filter(n => /-seg\d{3}\.json$/.test(n));
    if (files.length) seg = JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8'));
  } catch {}
  fs.rmSync(dir, { recursive: true, force: true });
  if (res.status !== 0 || !seg || seg.errors) throw Error('bench rep failed mode=' + mode + ' status=' + res.status + ' errors=' + (seg?.errors ?? 'n/a') + ' ' + (res.stderr || '').slice(0, 300));
  const f = seg.finalSample;
  return {
    iterations: seg.iterations,
    rss: f.rss, heapPost: f.heapUsedAfterGc, heapPre: f.heapUsedBeforeGc,
    extPost: f.externalAfterGc, extPreMax: f.externalBeforeGc,
    abPost: f.arrayBuffersAfterGc, abPreMax: f.arrayBuffersBeforeGc,
    maxWal: seg.sqlite?.walBytes ?? 0,
    retainedRows: seg.approvals?.total ?? 0,
    fixturePruned: seg.fixture?.fixturePruned ?? 0,
    productPruned: seg.fixture?.productPruned ?? 0,
    secretLeaks: seg.secretLeaks ?? 0,
  };
}
function med(vals) { const s = [...vals].sort((a, b) => a - b); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; }
for (const mode of modes) {
  runOne(mode, 'warmup');
  const rows = [];
  for (let i = 0; i < reps; i++) rows.push(runOne(mode, 'r' + i));
  results[mode] = { rows };
  for (const m of metrics) {
    const vals = rows.map(r => r[m]);
    results[mode][m] = { median: med(vals), min: Math.min(...vals), max: Math.max(...vals),
      medianMiB: m === 'rss' || m.startsWith('heap') || m.startsWith('ext') || m.startsWith('ab') || m === 'maxWal' ? +(med(vals) / 1048576).toFixed(3) : undefined,
      minMiB: m === 'rss' || m.startsWith('heap') || m.startsWith('ext') || m.startsWith('ab') || m === 'maxWal' ? +(Math.min(...vals) / 1048576).toFixed(3) : undefined,
      maxMiB: m === 'rss' || m.startsWith('heap') || m.startsWith('ext') || m.startsWith('ab') || m === 'maxWal' ? +(Math.max(...vals) / 1048576).toFixed(3) : undefined,
    };
  }
}
const summary = {
  root, head, node: process.version, startedAt: new Date().toISOString(),
  reps, warmupReps: 1, durationSec, intervalSec, maxRate, modes, metrics, results,
  boundary: 'Short host fixtures (seconds) with forced GC per sample; not Android device heap/FPS/battery evidence.',
};
fs.writeFileSync(path.join(outDir, 'bench-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(Object.fromEntries(modes.map(m => [m, Object.fromEntries(
  ['iterations', 'rss', 'heapPre', 'heapPost', 'extPost', 'extPreMax', 'abPost', 'abPreMax', 'maxWal', 'retainedRows'].map(k => [k, results[m][k]]),
)])), null, 2));
