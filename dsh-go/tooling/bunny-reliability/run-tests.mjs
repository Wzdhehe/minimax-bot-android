#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// One-command entry point for the Bunny Android reliability suite (R1-R6).
// Host-only: runs real product modules on Linux with a loopback fake broker.
import { spawnSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { REPO_ROOT } from './helpers/common.mjs';

const SUITE_DIR = 'dsh-go/tooling/bunny-reliability';
const SCENARIO_DIR = join(REPO_ROOT, SUITE_DIR, 'scenarios');
const BASELINE_FALLBACK = '68898b0bb605b4b540c357ca3786381be99f0ddd';
const SCOPE = 'Host-only Linux execution. Not Android device, Flutter, Kotlin/JNI, Gradle, APK or real-provider acceptance.';

function flag(name) {
  return process.argv.includes('--' + name);
}
function option(name, fallback) {
  const prefix = '--' + name + '=';
  const token = process.argv.slice(2).find(value => value.startsWith(prefix));
  return token ? token.slice(prefix.length) : fallback;
}
function baselineSha() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' });
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : BASELINE_FALLBACK;
}
function parseSummary(output) {
  const found = {};
  for (const line of output.split(/\r?\n/)) {
    const match = /^# (tests|pass|fail|skipped|todo|duration_ms) (\d+(?:\.\d+)?)$/.exec(line);
    if (match) found[match[1]] = Number(match[2]);
  }
  return {
    tests: found.tests ?? null,
    pass: found.pass ?? null,
    fail: found.fail ?? 0,
    skipped: found.skipped ?? 0,
    todo: found.todo ?? 0,
    durationMs: found.duration_ms ?? null,
  };
}
function formatSummary(summary) {
  if (!summary.tests) return 'no TAP summary';
  const parts = ['tests ' + summary.tests, 'pass ' + summary.pass, 'fail ' + summary.fail];
  if (summary.skipped) parts.push('skip(BLOCKED) ' + summary.skipped);
  if (summary.todo) parts.push('todo(defect) ' + summary.todo);
  return parts.join(', ');
}

function runScenario(file, timeoutMs, verbose) {
  const relative = SUITE_DIR + '/scenarios/' + file;
  const started = performance.now();
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', relative], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  const wallMs = performance.now() - started;
  const output = (result.stdout || '') + (result.stderr || '');
  const summary = parseSummary(output);
  const timedOut = Boolean(result.error && result.error.code === 'ETIMEDOUT') || result.signal === 'SIGTERM';
  const ok = !timedOut && !result.error && result.status === 0 && (summary.fail ?? 0) === 0;
  if (verbose || !ok) process.stdout.write(output);
  return {
    file,
    relative,
    ok,
    exitCode: result.status,
    signal: result.signal ?? null,
    error: result.error ? String(result.error.message ?? result.error) : null,
    timedOut,
    wallMs,
    summary,
  };
}

function runScript(relative, timeoutMs) {
  const started = performance.now();
  const result = spawnSync(process.execPath, [relative], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  const wallMs = performance.now() - started;
  const output = (result.stdout || '') + (result.stderr || '');
  const timedOut = Boolean(result.error && result.error.code === 'ETIMEDOUT') || result.signal === 'SIGTERM';
  const ok = !timedOut && !result.error && result.status === 0;
  process.stdout.write(output);
  let parsed = null;
  try { parsed = JSON.parse(result.stdout || ''); } catch {}
  return {
    command: 'node ' + relative,
    ok,
    exitCode: result.status,
    signal: result.signal ?? null,
    error: result.error ? String(result.error.message ?? result.error) : null,
    timedOut,
    wallMs,
    parsed,
  };
}

const timeoutMs = Number(option('timeout', '240000'));
if (!Number.isFinite(timeoutMs) || timeoutMs < 1000) {
  console.error('Invalid --timeout value');
  process.exit(2);
}
const verbose = flag('verbose');
const allScenarios = readdirSync(SCENARIO_DIR).filter(name => name.endsWith('.test.mjs')).sort();
const onlyIds = option('only', '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
const selected = onlyIds.length
  ? allScenarios.filter(name => onlyIds.some(id => name.startsWith(id + '-') || name.startsWith(id)))
  : allScenarios;
if (onlyIds.length && !selected.length) {
  console.error('No scenario matches --only=' + onlyIds.join(','));
  process.exit(2);
}

const wantAll = flag('all');
const wantStress = flag('stress') || wantAll;
const wantBenchmarks = flag('benchmarks') || wantAll;
const explicitPartial = wantStress || wantBenchmarks;
const runScenarios = wantAll || onlyIds.length > 0 || !explicitPartial;

const baseline = baselineSha();
console.log('Bunny reliability suite - baseline ' + baseline);
console.log('Scope: ' + SCOPE);
const scenarioResults = [];
let allOk = true;

if (runScenarios) {
  console.log('Scenarios (' + selected.length + ' files)');
  for (const file of selected) {
    const result = runScenario(file, timeoutMs, verbose);
    scenarioResults.push(result);
    if (!result.ok) allOk = false;
    const parsedLabel = result.ok ? 'PASS' : 'FAIL';
    console.log(
      '[' + parsedLabel + '] ' + file.replace(/\.test\.mjs$/, '') + ' - ' +
      (result.timedOut ? 'TIMEOUT after ' + timeoutMs + 'ms' : formatSummary(result.summary)) +
      ' (' + result.wallMs.toFixed(0) + 'ms)',
    );
  }
}

let stressResult = null;
if (wantStress) {
  console.log('Stress soak');
  stressResult = runScript(SUITE_DIR + '/stress/soak.mjs', timeoutMs);
  if (!stressResult.ok) allOk = false;
  console.log('[' + (stressResult.ok ? 'PASS' : 'FAIL') + '] stress/soak.mjs (' + stressResult.wallMs.toFixed(0) + 'ms)');
}

let benchmarkResult = null;
if (wantBenchmarks) {
  console.log('Linux host benchmark');
  benchmarkResult = runScript(SUITE_DIR + '/benchmarks/host-baseline.mjs', timeoutMs);
  if (!benchmarkResult.ok) allOk = false;
  console.log('[' + (benchmarkResult.ok ? 'PASS' : 'FAIL') + '] benchmarks/host-baseline.mjs (' + benchmarkResult.wallMs.toFixed(0) + 'ms)');
}

const count = pred => scenarioResults.filter(pred).length;
const totals = {
  scenarioFiles: scenarioResults.length,
  passed: count(item => item.ok),
  failed: count(item => !item.ok),
  tests: scenarioResults.reduce((sum, item) => sum + (item.summary.tests ?? 0), 0),
  pass: scenarioResults.reduce((sum, item) => sum + (item.summary.pass ?? 0), 0),
  fail: scenarioResults.reduce((sum, item) => sum + (item.summary.fail ?? 0), 0),
  skippedBlocked: scenarioResults.reduce((sum, item) => sum + (item.summary.skipped ?? 0), 0),
  todoDefects: scenarioResults.reduce((sum, item) => sum + (item.summary.todo ?? 0), 0),
};
if (scenarioResults.length) {
  console.log('Summary: files ' + totals.scenarioFiles + ', pass ' + totals.passed + ', fail ' + totals.failed +
    ', tests ' + totals.tests + ', pass ' + totals.pass + ', fail ' + totals.fail +
    ', skip(BLOCKED) ' + totals.skippedBlocked + ', todo(defect) ' + totals.todoDefects);
}
console.log(allOk ? 'RESULT: PASS' : 'RESULT: FAIL');

const jsonOut = option('json-out', '');
if (jsonOut) {
  const report = {
    schemaVersion: 1,
    scope: SCOPE,
    baseline,
    node: process.version,
    generatedAt: new Date().toISOString(),
    ok: allOk,
    totals,
    scenarios: scenarioResults,
    stress: stressResult,
    benchmarks: benchmarkResult,
  };
  writeFileSync(resolve(jsonOut), JSON.stringify(report, null, 2) + '\n');
}
process.exitCode = allOk ? 0 : 1;
