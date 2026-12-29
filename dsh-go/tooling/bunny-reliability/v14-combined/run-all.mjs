#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V14 combined independent acceptance runner (host/node fixtures only).
// Runs only files under this QA tool directory; never edits product sources.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).map(a => {
  const i = a.indexOf('=');
  return i < 0 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
}));
const root = path.resolve(String(args.root || process.env.PRODUCT_ROOT || path.join(here, '../../../..')));
const out = path.resolve(String(args.out || path.join(here, 'evidence/run-all')));
const node = process.execPath;
const generated = args.generated ? path.resolve(String(args.generated)) : path.join(root, 'dsh-go/tooling/bunny-plugins/mobile.generated.mjs');
const memfs = args.memfs ? path.resolve(String(args.memfs)) : null;
const skill = args.skill ? path.resolve(String(args.skill)) : '/workspace/v14/official-src/packages/local-runtime/assets/skills/code-review/SKILL.md';
fs.mkdirSync(out, { recursive: true });
const results = [];
function run(name, file, extra = [], opts = {}) {
  const target = path.resolve(here, file);
  const r = spawnSync(node, [target, ...extra], { encoding: 'utf8', timeout: opts.timeout || 300000, cwd: opts.cwd || here, env: { ...process.env, NODE_NO_WARNINGS: '1' } });
  const tail = (r.stdout || '').trim().split('\n').slice(-3).join('\n');
  const errTail = (r.stderr || '').trim().split('\n').slice(-3).join('\n');
  results.push({ name, file, extra, status: r.status, signal: r.signal, ok: r.status === 0 });
  console.log((r.status === 0 ? 'PASS ' : 'FAIL ') + name + ' exit=' + r.status + (errTail ? ' stderr=' + errTail : ''));
  if (opts.showTail) console.log(tail);
  return r;
}
function skip(name, why) {
  results.push({ name, skipped: true, why });
  console.log('SKIP ' + name + ': ' + why);
}

run('activity-v14', 'tests/activity-probe.mjs', ['--root=' + root, '--out=' + path.join(out, 'activity-v14.json')]);
run('notify-wake-v14', 'tests/notify-wake-probe.mjs', ['--root=' + root, '--out=' + path.join(out, 'notify-wake-v14.json')]);
run('refresh-v14', 'tests/refresh-probe.mjs', ['--root=' + root, '--out=' + path.join(out, 'refresh-v14.json')]);
run('transport-adaptation-v14', 'tests/transport-adaptation-probe.mjs', ['--root=' + root, '--out=' + path.join(out, 'transport-adaptation-v14.json')]);
run('phone-adapted-v14', 'tests/phone-adapted/run.mjs', ['--product', root, '--out', path.join(out, 'phone-adapted-v14'), '--expect', 'fixed']);
run('display-adapted-v14', 'tests/display-adapted/run-all.mjs', ['--root', root, '--out', path.join(out, 'display-adapted-v14'), '--runs', '2', '--warmup', '1', '--seed', '20261229', '--gate'], { cwd: path.join(here, 'tests/display-adapted') });

if (fs.existsSync(generated)) {
  run('store-attribution-v14', 'tests/store-attribution-probe.mjs', ['--root=' + root, '--generated=' + generated, '--out=' + path.join(out, 'store-attribution')], { timeout: 600000 });
} else {
  skip('store-attribution-v14', 'missing generated bundle ' + generated + ' (pass --generated=/path/to/mobile.generated.mjs)');
}
if (memfs && fs.existsSync(memfs) && fs.existsSync(skill)) {
  run('memfs-rm-witness', 'tests/memfs-rm-witness.mjs', ['--root=' + root, '--memfs=' + memfs, '--skill=' + skill, '--mode=rm-read', '--opens=30', '--out=' + path.join(out, 'memfs-rm-witness-rm-read.json')], { timeout: 300000 });
  run('memfs-unlink-control', 'tests/memfs-rm-witness.mjs', ['--root=' + root, '--memfs=' + memfs, '--skill=' + skill, '--mode=unlink-control', '--opens=30', '--out=' + path.join(out, 'memfs-rm-witness-unlink-control.json')], { timeout: 300000 });
} else {
  skip('memfs-rm-witness', 'pass --memfs=/path/to/memfs/lib/index.js and --skill=/path/to/code-review/SKILL.md');
}
const skipped = results.filter(r => r.skipped);
const failed = results.filter(r => !r.skipped && !r.ok);
const summary = { root, node: process.version, at: new Date().toISOString(), out, ok: failed.length === 0, passed: results.filter(r => r.ok).length, failed: failed.length, skipped: skipped.length, results };
fs.writeFileSync(path.join(out, 'run-all-summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log('SUMMARY ' + JSON.stringify({ ok: summary.ok, passed: summary.passed, failed: summary.failed, skipped: summary.skipped }));
process.exitCode = failed.length ? 1 : 0;
