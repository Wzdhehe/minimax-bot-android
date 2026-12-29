#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Offline V16 fixture runner. Deterministic synthetic data only; no network,
// no real account, no Android/Flutter runtime. See README.md for boundaries.
//
// Usage (from any cwd):
//   node dsh-go/tooling/bunny-reliability/v16-dsh/run.mjs \
//     --root /path/to/minimax-bot-android \
//     --repeats 5 --seed 20261230 \
//     --out docs/research/v16-dsh/raw/v16-results.json

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createScenarios } from './lib/scenarios.mjs';
import { summarize, summarizeMetrics, cloneJson, diffMetrics, round3 } from './lib/stats.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '../../../..');

function parseArgs(argv) {
  const out = { root: DEFAULT_ROOT, repeats: 5, seed: 20261230, out: '', warmup: 1 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') out.root = argv[++i];
    else if (a === '--repeats') out.repeats = Number(argv[++i]);
    else if (a === '--seed') out.seed = Number(argv[++i]);
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--warmup') out.warmup = Number(argv[++i]);
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error('unknown argument: ' + a);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log('usage: node run.mjs --root <repo> [--repeats 5] [--seed 20261230] [--warmup 1] [--out results.json]');
  process.exit(0);
}
if (!Number.isInteger(args.repeats) || args.repeats < 5) {
  console.error('--repeats must be an integer >= 5 (V16 requires at least 5 samples)');
  process.exit(2);
}
if (!Number.isInteger(args.seed)) {
  console.error('--seed must be an integer');
  process.exit(2);
}

const root = path.resolve(args.root);
const productPath = path.join(root, 'dsh-go/runtime/minimax-bot-host/bunny-store-session.mjs');
if (!fs.existsSync(productPath)) {
  console.error('missing product module under --root: ' + productPath);
  process.exit(2);
}
const productModule = await import(pathToFileURL(productPath).href);

const nowMs = () => Number(process.hrtime.bigint()) / 1e6;

async function runOne(scenario) {
  const w = scenario.init();
  const t0 = nowMs();
  await scenario.setup(w);
  const t1 = nowMs();
  const beforeAction = cloneJson(w.metrics);
  const result = await scenario.action(w);
  const t2 = nowMs();
  const actionMetrics = diffMetrics(cloneJson(w.metrics), beforeAction);
  return {
    setupMs: round3(t1 - t0),
    actionMs: round3(t2 - t1),
    result,
    actionMetrics,
    workload: {
      loadedRows: w.client.messages.length,
      dbTotal: w.server.dbTotal(),
      rendered: {
        visibleLast: w.client.lastRender.visible,
        rowCount: w.client.lastRender.rowCount,
        itemCount: w.client.lastRender.itemCount,
        cumulativeVisible: w.metrics.client.renderedCumulative,
      },
    },
    metrics: cloneJson(w.metrics),
  };
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const scenarios = createScenarios({ seed: args.seed, root, productModule });
const report = {
  meta: {
    fixture: 'v16-dsh-offline',
    seed: args.seed,
    repeats: args.repeats,
    warmup: args.warmup,
    root,
    node: process.version,
    note: 'JavaScript mirror + real bunny-store-session.mjs history projection; not Flutter/Dart execution, not Android device frames or power.',
  },
  scenarios: [],
};

// Warmup pass (fresh worlds, not recorded).
for (let i = 0; i < args.warmup; i++) {
  for (const scenario of scenarios) await runOne(scenario);
}

for (const scenario of scenarios) {
  const samples = [];
  for (let i = 0; i < args.repeats; i++) samples.push(await runOne(scenario));
  const resultsEqual = samples.every(s => sameJson(s.result, samples[0].result));
  const metricsEqual = samples.every(s => sameJson(s.metrics, samples[0].metrics));
  const metricSummaries = summarizeMetrics(samples.map(s => s.metrics));
  const actionMetricSummaries = summarizeMetrics(samples.map(s => s.actionMetrics));
  const workload = {
    loadedRows: samples[0].workload.loadedRows,
    dbTotal: samples[0].workload.dbTotal,
    renderedVisibleLast: samples[0].workload.rendered.visibleLast,
    renderedRowCount: samples[0].workload.rendered.rowCount,
    renderedItemCount: samples[0].workload.rendered.itemCount,
    renderedCumulativeVisible: samples[0].workload.rendered.cumulativeVisible,
    loadedDeterministic: samples.every(s => s.workload.loadedRows === samples[0].workload.loadedRows),
    dbTotalDeterministic: samples.every(s => s.workload.dbTotal === samples[0].workload.dbTotal),
    renderedDeterministic: samples.every(s => s.workload.rendered.visibleLast === samples[0].workload.rendered.visibleLast),
  };
  report.scenarios.push({
    name: scenario.name,
    description: scenario.description,
    n: samples.length,
    deterministic: {
      result: resultsEqual,
      metrics: metricsEqual,
      workload: workload.loadedDeterministic && workload.dbTotalDeterministic && workload.renderedDeterministic,
    },
    result: samples[0].result,
    workload,
    timingMs: {
      setup: summarize(samples.map(s => s.setupMs)),
      action: summarize(samples.map(s => s.actionMs)),
    },
    metrics: {
      totals: metricSummaries,
      action: actionMetricSummaries,
      sampleMetrics: samples[0].metrics,
    },
  });
}

const text = JSON.stringify(report, null, 2) + '\n';
if (args.out) {
  const outPath = path.resolve(args.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, text, 'utf8');
  console.log('wrote ' + outPath);
} else {
  process.stdout.write(text);
}

const summaryLog = args.out ? console.log : console.error;
summaryLog('scenarios=' + report.scenarios.length + ' repeats=' + args.repeats + ' warmup=' + args.warmup + ' seed=' + args.seed);
for (const s of report.scenarios) {
  const req = s.result && (s.result.stateReloads ?? s.result.extraRequests?.state ?? '');
  summaryLog([
    s.name,
    'n=' + s.n,
    'actionMs=' + s.timingMs.action.median + '[' + s.timingMs.action.min + '-' + s.timingMs.action.max + ']',
    'loaded=' + s.workload.loadedRows,
    'db=' + s.workload.dbTotal,
    'renderedVisible=' + s.workload.renderedVisibleLast,
    'det=' + (s.deterministic.result && s.deterministic.metrics ? 'yes' : 'no'),
  ].join(' '));
}
