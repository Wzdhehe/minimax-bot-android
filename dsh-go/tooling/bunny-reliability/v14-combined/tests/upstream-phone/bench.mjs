#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Host-side measurements for the V14-phone report. Everything here runs on the Linux host
// (Node.js), NOT on Android: timings are host wall-clock and must not be read as phone battery,
// wakeups or FPS. Host-test runs are reported with pass/fail counts; missing dependencies are
// recorded as skipped and never counted as passing.
//
//   node dsh-go/tooling/bunny-reliability/v14-phone/bench.mjs --product <repo-root> --runs 5
import { performance } from 'node:perf_hooks';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import os from 'node:os';
import { parseArgs, resolveProductRoot, nowIso } from './lib/source.mjs';
import { scanProduct } from './lib/static-scan.mjs';
import { modelReport, MODEL_VERSION } from './lib/tick-model.mjs';
import { evaluateNegatives } from './lib/negatives.mjs';

function median(sorted) {
  const n = sorted.length;
  if (!n) return null;
  return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}
function round(n, d = 3) {
  return n == null ? null : Number(n.toFixed(d));
}
function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    runs: samples.length,
    samplesMs: samples.map((s) => round(s)),
    medianMs: round(median(sorted)),
    minMs: round(sorted[0]),
    maxMs: round(sorted[sorted.length - 1]),
  };
}
function timed(fn, runs, warmup = 1) {
  for (let i = 0; i < warmup; i++) fn();
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  return samples;
}

function parseTap(out) {
  const num = (re) => { const m = re.exec(out); return m ? Number(m[1]) : null; };
  return {
    tests: num(/^# tests (\d+)/m),
    pass: num(/^# pass (\d+)/m),
    fail: num(/^# fail (\d+)/m),
    durationMs: num(/^# duration_ms ([\d.]+)/m),
  };
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function refreshSums(out) {
  const names = readdirSync(out).filter((n) => n !== 'SHA256SUMS' && /\.(json|md|txt)$/.test(n)).sort();
  const text = names.map((n) => sha256File(join(out, n)) + '  ' + n).join('\n') + '\n';
  writeFileSync(join(out, 'SHA256SUMS'), text);
  return names.concat(['SHA256SUMS']);
}

export function benchAll({ product, out, runs = 5, warmup = 1, hostTest = true }) {
  const root = resolve(product);
  const scanSamples = timed(() => scanProduct(root), runs, warmup);
  const facts = scanProduct(root);
  const modelSamples = timed(() => modelReport(facts, [60, 3600]), runs, warmup);
  const negSamples = timed(() => evaluateNegatives(facts), runs, warmup);

  const relTest = 'dsh-go/tooling/android-node-probe/test-bunny-phone.mjs';
  let hostTestResult;
  if (!hostTest) {
    hostTestResult = { status: 'skipped', reason: 'disabled by --skip-host-test' };
  } else if (!existsSync(join(root, relTest))) {
    hostTestResult = { status: 'skipped', reason: relTest + ' missing' };
  } else {
    const runOnce = () => {
      const t0 = performance.now();
      const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', relTest], {
        cwd: root, encoding: 'utf8', timeout: 180000, maxBuffer: 16 * 1024 * 1024,
      });
      const wallMs = performance.now() - t0;
      const stdout = r.stdout || '';
      const stderr = (r.stderr || '').split('\n').slice(0, 8).join('\n').replaceAll(root, '<product>');
      return { status: r.status, wallMs, tap: parseTap(stdout), stdoutSha: createHash('sha256').update(stdout).digest('hex').slice(0, 16), stderrHead: stderr };
    };
    const warm = runOnce();
    const testRuns = [];
    for (let i = 0; i < runs; i++) testRuns.push(runOnce());
    const allOk = testRuns.every((r) => r.status === 0 && r.tap.fail === 0 && r.tap.pass != null && r.tap.pass > 0);
    hostTestResult = {
      command: 'node --test --test-concurrency=1 ' + relTest,
      cwd: '<product>',
      status: allOk ? 'passed' : 'failed',
      warmup: warm.tap,
      runs: testRuns.map((r) => ({ wallMs: round(r.wallMs), ...r.tap, exitStatus: r.status, stdoutSha: r.stdoutSha, stderrHead: r.stderrHead || undefined })),
      wallMs: summarize(testRuns.map((r) => r.wallMs)),
      note: 'Host Node.js test of the phone-flow runtime bridge with synthetic fixtures. Not an Android device test.',
    };
    if (!allOk) {
      hostTestResult.skipped = false;
    }
  }

  const report = {
    generatedAt: nowIso(),
    environment: {
      node: process.version, platform: process.platform, arch: process.arch, osRelease: os.release(), cpuCount: os.cpus().length,
    },
    hostOnlyNote: 'Host Linux/Node.js measurements. They are not Android runtime, battery, wakeup or FPS measurements.',
    productHead: facts.meta.head,
    baseline: facts.meta.baseline,
    runs, warmup,
    tools: {
      scanProduct: summarize(scanSamples), modelReport: summarize(modelSamples), evaluateNegatives: summarize(negSamples), modelVersion: MODEL_VERSION,
    },
    hostNodeTest: hostTestResult,
  };
  if (out) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'host-measure.json'), JSON.stringify(report, null, 1) + '\n');
    report.evidenceFiles = refreshSums(out);
  }
  return report;
}

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith('bench.mjs');
if (isMain) {
  const args = parseArgs();
  const product = resolveProductRoot(args.product);
  const out = args.out ? resolve(args.out) : join(product, 'docs/research/v14-phone/evidence');
  const runs = args.runs ? Number(args.runs) : 5;
  const rep = benchAll({ product, out, runs, warmup: 1, hostTest: args['skip-host-test'] ? false : true });
  console.log('host bench node=' + rep.environment.node + ' cpus=' + rep.environment.cpuCount + ' runs=' + runs);
  console.log('scanProduct   median=' + rep.tools.scanProduct.medianMs + ' ms range=' + rep.tools.scanProduct.minMs + '..' + rep.tools.scanProduct.maxMs);
  console.log('modelReport   median=' + rep.tools.modelReport.medianMs + ' ms range=' + rep.tools.modelReport.minMs + '..' + rep.tools.modelReport.maxMs);
  console.log('evaluateNeg   median=' + rep.tools.evaluateNegatives.medianMs + ' ms range=' + rep.tools.evaluateNegatives.minMs + '..' + rep.tools.evaluateNegatives.maxMs);
  const h = rep.hostNodeTest;
  console.log('hostNodeTest  status=' + h.status + (h.wallMs ? ' wallMedian=' + h.wallMs.medianMs + ' ms range=' + h.wallMs.minMs + '..' + h.wallMs.maxMs : '') + (h.runs ? ' pass=' + h.runs[0].pass + ' fail=' + h.runs[0].fail + ' tests=' + h.runs[0].tests : '') + (h.reason ? ' reason=' + h.reason : ''));
  console.log('evidence=' + (out ? out : '(not written)'));
}
