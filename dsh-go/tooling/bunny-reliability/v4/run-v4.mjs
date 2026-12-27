// SPDX-License-Identifier: AGPL-3.0-only
// V4 test runner with per-file logs, resume (--resume skips files already
// recorded as passed), and --from=<name> to continue after a failure.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const root = new URL('./', import.meta.url);
const testsDir = new URL('./tests/', import.meta.url);
const resultsDir = new URL('./results/', import.meta.url);
const logsDir = new URL('./results/test-runs/', import.meta.url);
fs.mkdirSync(logsDir, { recursive: true });
const args = process.argv.slice(2);
const from = (args.find(a => a.startsWith('--from=')) ?? '').slice(7);
const resume = args.includes('--resume');
const files = fs.readdirSync(testsDir).filter(f => f.endsWith('.test.mjs')).sort();
const statePath = new URL('./test-runs/summary.json', resultsDir);
let summary = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : { environment: { node: process.version }, files: {} };
summary.environment = { node: process.version, platform: process.platform };
let started = !from;
for (const file of files) {
  if (!started) { if (file === from) started = true; else continue; }
  const prior = summary.files[file];
  if (resume && prior?.exitCode === 0) { console.log('skip (passed earlier): ' + file); continue; }
  const t0 = Date.now();
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=1', path.join('tests', file)], { cwd: root, encoding: 'utf8', timeout: 240000 });
  const output = (run.stdout ?? '') + (run.stderr ?? '');
  fs.writeFileSync(new URL(file + '.log', logsDir), output);
  const pick = re => { const m = output.match(re); return m ? Number(m[1]) : null; };
  summary.files[file] = { exitCode: run.status, durationMs: Date.now() - t0,
    tests: pick(/^# tests (\d+)/m), pass: pick(/^# pass (\d+)/m), fail: pick(/^# fail (\d+)/m), skipped: pick(/^# skipped (\d+)/m) };
  console.log(file, JSON.stringify(summary.files[file]));
  fs.writeFileSync(statePath, JSON.stringify(summary, null, 2));
}
const totals = Object.values(summary.files).reduce((a, f) => ({ tests: a.tests + (f.tests ?? 0), pass: a.pass + (f.pass ?? 0), fail: a.fail + (f.fail ?? 0), skipped: a.skipped + (f.skipped ?? 0) }), { tests: 0, pass: 0, fail: 0, skipped: 0 });
summary.totals = totals;
fs.writeFileSync(statePath, JSON.stringify(summary, null, 2));
console.log('TOTAL', JSON.stringify(totals));
process.exit(totals.fail ? 1 : 0);
