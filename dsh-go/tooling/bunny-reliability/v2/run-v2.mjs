#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V2 reliability suite entry point. Discovers v2/scenarios/*.test.mjs, runs each
// file serially with --test-concurrency=1 (1.3-core host budget), and writes a
// machine-readable summary. Scope stays host-only Linux; no Android claim.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { REPO_ROOT } from '../helpers/common.mjs';

const SUITE_DIR = 'dsh-go/tooling/bunny-reliability/v2';
const SCENARIO_DIR = join(REPO_ROOT, SUITE_DIR, 'scenarios');
const SCOPE = 'Host-only Linux execution (Node.js). Fake loopback provider, real product modules and SQLite. Not Android device, Flutter, Kotlin/JNI or real-provider acceptance.';

function flag(name) { return process.argv.includes('--' + name); }
function option(name, fallback) {
  const prefix = '--' + name + '=';
  const token = process.argv.slice(2).find(value => value.startsWith(prefix));
  return token ? token.slice(prefix.length) : fallback;
}
function parseSummary(output) {
  const found = {};
  for (const line of output.split(/\r?\n/)) {
    const match = /^# (tests|pass|fail|skipped|todo|duration_ms) (\d+(?:\.\d+)?)$/.exec(line);
    if (match) found[match[1]] = Number(match[2]);
  }
  return {
    tests: found.tests ?? null, pass: found.pass ?? null, fail: found.fail ?? 0,
    skipped: found.skipped ?? 0, todo: found.todo ?? 0, durationMs: found.duration_ms ?? null,
  };
}

const timeoutMs = Number(option('timeout', '300000'));
const verbose = flag('verbose');
const all = readdirSync(SCENARIO_DIR).filter(name => name.endsWith('.test.mjs')).sort();
const only = option('only', '').split(',').map(v => v.trim().toLowerCase()).filter(Boolean);
const selected = only.length ? all.filter(name => only.some(id => name.includes(id))) : all;
if (only.length && !selected.length) { console.error('No V2 scenario matches --only=' + only.join(',')); process.exit(2); }

const seed = option('seed', process.env.V2_SEED ?? '20261226');
if (!/^\d+$/.test(seed) || Number(seed) > 0xffffffff) {
  console.error('--seed must be an unsigned 32-bit integer');
  process.exit(2);
}
const env = { ...process.env, V2_SEED: seed, NODE_OPTIONS: process.env.NODE_OPTIONS || '--max-old-space-size=2048' };
const scenarioResults = [];
let allOk = true;
for (const file of selected) {
  const relative = SUITE_DIR + '/scenarios/' + file;
  const started = performance.now();
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap', relative], {
    cwd: REPO_ROOT, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 128 * 1024 * 1024, env,
  });
  const wallMs = performance.now() - started;
  const output = (result.stdout || '') + (result.stderr || '');
  const summary = parseSummary(output);
  const timedOut = Boolean(result.error && result.error.code === 'ETIMEDOUT') || result.signal === 'SIGTERM';
  const ok = !timedOut && !result.error && result.status === 0 && summary.tests > 0 && summary.pass === summary.tests && summary.fail === 0;
  if (verbose || !ok) process.stdout.write(output);
  scenarioResults.push({ file, relative, ok, exitCode: result.status, signal: result.signal ?? null, timedOut, wallMs, summary });
  if (!ok) allOk = false;
  console.log('[' + (ok ? 'PASS' : 'FAIL') + '] ' + file.replace(/\.test\.mjs$/, '') + ' - tests ' + summary.tests +
    ', pass ' + summary.pass + ', fail ' + summary.fail + (summary.skipped ? ', skipped ' + summary.skipped : '') +
    (summary.todo ? ', todo ' + summary.todo : '') + ' (' + wallMs.toFixed(0) + 'ms)');
  const benchLines = output.split(/\r?\n/).map(line => line.replace(/^# /, '')).filter(line => line.startsWith('V2BENCH '));
  if (benchLines.length) for (const line of benchLines) console.log(line);
}
const totals = {
  scenarioFiles: scenarioResults.length,
  passed: scenarioResults.filter(item => item.ok).length,
  failed: scenarioResults.filter(item => !item.ok).length,
  tests: scenarioResults.reduce((sum, item) => sum + (item.summary.tests ?? 0), 0),
  pass: scenarioResults.reduce((sum, item) => sum + (item.summary.pass ?? 0), 0),
  fail: scenarioResults.reduce((sum, item) => sum + (item.summary.fail ?? 0), 0),
  skipped: scenarioResults.reduce((sum, item) => sum + (item.summary.skipped ?? 0), 0),
  todo: scenarioResults.reduce((sum, item) => sum + (item.summary.todo ?? 0), 0),
};
console.log('Summary: files ' + totals.scenarioFiles + ', pass ' + totals.passed + ', fail ' + totals.failed +
  ', tests ' + totals.tests + ', pass ' + totals.pass + ', fail ' + totals.fail +
  ', skipped ' + totals.skipped + ', todo ' + totals.todo);
console.log(allOk ? 'RESULT: PASS' : 'RESULT: FAIL');
const jsonOut = option('json-out', '');
if (jsonOut) {
  const report = {
    schemaVersion: 2, suite: 'bunny-reliability-v2', scope: SCOPE,
    node: process.version, generatedAt: new Date().toISOString(),
    seed,
    ok: allOk, totals, scenarios: scenarioResults,
  };
  mkdirSync(dirname(resolve(jsonOut)), {recursive:true});
  writeFileSync(resolve(jsonOut), JSON.stringify(report, null, 2) + '\n');
}
process.exitCode = allOk ? 0 : 1;
