// SPDX-License-Identifier: AGPL-3.0-only
// Re-run selected existing product suites unchanged for any --root.
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, resolveProductRoot } from './lib/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const root = resolveProductRoot(process.argv.slice(2));
const outDir = path.resolve(String(args.out || path.join(here, 'out', 'existing')));
const tapDir = path.join(outDir, 'tap');
fs.mkdirSync(tapDir, { recursive: true });
const links = [];
const generatedDir = args['generated-dir'] ? path.resolve(String(args['generated-dir'])) : null;
if (generatedDir) {
  const destDir = path.join(root, 'dsh-go/tooling/bunny-plugins');
  for (const name of ['mobile.generated.mjs', 'official.generated.mjs']) {
    const src = path.join(generatedDir, name);
    const dst = path.join(destDir, name);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.symlinkSync(src, dst);
      links.push(dst);
    }
  }
}
const suites = [
  ['permission-decisions', 'dsh-go/tooling/android-node-probe/test-bunny-permission-decisions.mjs'],
  ['permission', 'dsh-go/tooling/android-node-probe/test-bunny-permission.mjs'],
  ['runtime-diagnostics', 'dsh-go/tooling/android-node-probe/test-bunny-runtime-diagnostics.mjs'],
  ['preview-ask', 'dsh-go/tooling/android-node-probe/test-bunny-preview-ask.mjs'],
  ['overwrite', 'dsh-go/tooling/android-node-probe/test-bunny-overwrite.mjs'],
  ['workbench-v12', 'dsh-go/tooling/android-node-probe/test-bunny-workbench-v12.mjs'],
  ['task-scheduler', 'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.test.mjs'],
  ['task-events', 'dsh-go/runtime/minimax-bot-host/bunny-task-events.test.mjs'],
  ['history', 'dsh-go/runtime/minimax-bot-host/bunny-history.test.mjs'],
];
const optional = [
  ['plugins-v13', 'dsh-go/tooling/bunny-plugins/store-v13.test.mjs', 'dsh-go/tooling/bunny-plugins/mobile.generated.mjs'],
];
let head = null;
try { head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch {}
const summary = { root, head, node: process.version, startedAt: new Date().toISOString(), suites: [], blocked: [],
  totals: { files: 0, tests: 0, pass: 0, fail: 0, skipped: 0 }, durationMs: 0 };
const t0 = Date.now();
for (const [id, rel] of suites) {
  const abs = path.join(root, rel);
  const started = Date.now();
  const res = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=1', abs], {
    cwd: root, env: { ...process.env, NODE_NO_WARNINGS: '1' }, encoding: 'utf8', timeout: 300000, maxBuffer: 32 * 1024 * 1024,
  });
  const tap = (res.stdout || '') + (res.stderr ? '\n# stderr\n' + res.stderr : '');
  fs.writeFileSync(path.join(tapDir, id + '.tap'), tap);
  const grab = re => { const m = tap.match(re); return m ? Number(m[1]) : null; };
  const rec = { id, rel, exitCode: res.status, durationMs: Date.now() - started,
    tests: grab(/^# tests (\d+)/m), pass: grab(/^# pass (\d+)/m), fail: grab(/^# fail (\d+)/m),
    skipped: grab(/^# skipped (\d+)/m) };
  summary.suites.push(rec);
  summary.totals.files++;
  summary.totals.tests += rec.tests || 0;
  summary.totals.pass += rec.pass || 0;
  summary.totals.fail += rec.fail || 0;
  summary.totals.skipped += rec.skipped || 0;
  console.log(id, 'exit=' + rec.exitCode, 'tests=' + rec.tests, 'pass=' + rec.pass, 'fail=' + rec.fail, 'skipped=' + rec.skipped);
}
for (const [id, rel, generated] of optional) {
  if (!fs.existsSync(path.join(root, generated))) {
    summary.blocked.push({ id, rel, reason: 'missing_generated_artifact:' + generated });
    console.log(id, 'BLOCKED missing generated artifact');
    continue;
  }
  const abs = path.join(root, rel);
  const started = Date.now();
  const res = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=1', abs], {
    cwd: root, env: { ...process.env, NODE_NO_WARNINGS: '1' }, encoding: 'utf8', timeout: 300000, maxBuffer: 32 * 1024 * 1024,
  });
  const tap = (res.stdout || '') + (res.stderr ? '\n# stderr\n' + res.stderr : '');
  fs.writeFileSync(path.join(tapDir, id + '.tap'), tap);
  const grab = re => { const m = tap.match(re); return m ? Number(m[1]) : null; };
  const rec = { id, rel, exitCode: res.status, durationMs: Date.now() - started,
    tests: grab(/^# tests (\d+)/m), pass: grab(/^# pass (\d+)/m), fail: grab(/^# fail (\d+)/m), skipped: grab(/^# skipped (\d+)/m) };
  summary.suites.push(rec);
  summary.totals.files++;
  summary.totals.tests += rec.tests || 0;
  summary.totals.pass += rec.pass || 0;
  summary.totals.fail += rec.fail || 0;
  summary.totals.skipped += rec.skipped || 0;
  console.log(id, 'exit=' + rec.exitCode, 'tests=' + rec.tests, 'pass=' + rec.pass, 'fail=' + rec.fail);
}
for (const link of links) { try { fs.unlinkSync(link); } catch {} }
summary.durationMs = Date.now() - t0;
summary.generatedDir = generatedDir;
summary.generatedLinked = links.length;
fs.writeFileSync(path.join(outDir, 'regression-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary.totals), 'blocked=' + summary.blocked.length);
process.exit(summary.totals.fail > 0 || summary.totals.pass === 0 ? 1 : 0);
