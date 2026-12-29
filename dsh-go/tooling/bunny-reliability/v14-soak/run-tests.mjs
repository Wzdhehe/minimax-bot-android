// SPDX-License-Identifier: AGPL-3.0-only
// Run the independent V14 acceptance tests for any product root.
// Usage: node run-tests.mjs --root=/path/to/product --out=/path/to/out
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, resolveProductRoot } from './lib/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const root = resolveProductRoot(process.argv.slice(2));
const outDir = path.resolve(String(args.out || path.join(here, 'out', 'tests')));
const tapDir = path.join(outDir, 'tap');
fs.mkdirSync(tapDir, { recursive: true });
const tests = fs.readdirSync(path.join(here, 'tests')).filter(n => /^t\d+.*\.mjs$/.test(n)).sort();
let head = null;
try { head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch {}
const summary = {
  root, head, node: process.version, startedAt: new Date().toISOString(),
  tests: [], totals: { files: tests.length, tests: 0, pass: 0, fail: 0, skipped: 0, cancelled: 0 }, durationMs: 0,
};
const t0 = Date.now();
for (const file of tests) {
  const abs = path.join(here, 'tests', file);
  const started = Date.now();
  const res = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=1', abs], {
    env: { ...process.env, PRODUCT_ROOT: root, NODE_NO_WARNINGS: '1' },
    encoding: 'utf8', timeout: 180000, maxBuffer: 16 * 1024 * 1024,
  });
  const tap = (res.stdout || '') + (res.stderr ? '\n# stderr\n' + res.stderr : '');
  fs.writeFileSync(path.join(tapDir, file.replace(/\.mjs$/, '.tap')), tap);
  const grab = re => { const m = tap.match(re); return m ? Number(m[1]) : null; };
  const rec = {
    file, exitCode: res.status, signal: res.signal, durationMs: Date.now() - started,
    tests: grab(/^# tests (\d+)/m), pass: grab(/^# pass (\d+)/m), fail: grab(/^# fail (\d+)/m),
    skipped: grab(/^# skipped (\d+)/m), cancelled: grab(/^# cancelled (\d+)/m),
  };
  summary.tests.push(rec);
  for (const k of ['tests', 'pass', 'fail', 'skipped', 'cancelled']) summary.totals[k] += rec[k] || 0;
  console.log(file, 'exit=' + rec.exitCode, 'pass=' + rec.pass, 'fail=' + rec.fail, 'skipped=' + rec.skipped);
  if (res.error && rec.exitCode === null) console.error('spawn error', String(res.error));
}
summary.durationMs = Date.now() - t0;
fs.writeFileSync(path.join(outDir, 'test-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary.totals));
process.exit(summary.totals.fail > 0 || summary.totals.tests === 0 ? 1 : 0);
