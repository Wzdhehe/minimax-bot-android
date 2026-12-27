#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Assembles docs/research/bunny-reliability-v6/benchmarks.json from the raw
// V6_RUNS artifacts (db-scale, soak summaries/analyses, fixture footprint,
// Stage 4 fault rows). No numbers are computed by hand; rerun after a new soak.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runsDir } from '../helpers/env.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../../../..');
const RUNS = runsDir();
const OUT = path.join(REPO, 'docs', 'research', 'bunny-reliability-v6', 'benchmarks.json');
const readJson = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(RUNS, rel), 'utf8')); } catch { return null; } };
const exists = (rel) => fs.existsSync(path.join(RUNS, rel));

const db = readJson('results/db-scale.json');
const dbTable = {};
if (db?.sizes) for (const [k, s] of Object.entries(db.sizes)) {
  dbTable[k] = {
    messages: s.messages, dbBytes: s.dbBytes, bytesPerMessage: s.bytesPerMessage, buildMs: s.buildMs,
    buildMsPerMessage: s.buildMsPerMessage,
    latestPage50: s.latencies?.latestPage50_ms, taskSessionPageAll: s.latencies?.taskSessionPageAll_ms,
    appendInTx: s.latencies?.appendInTx_ms, appendAutocommit: s.latencies?.appendAutocommit_ms,
    permissionClaim: s.latencies?.permissionClaim_ms,
    pageAllMs: s.pageAllMs, pageAllPages: s.pageAllPages, pageAllRows: s.pageAllRows,
    contextDeleteMs: s.contextDeleteMs, scheduleDeleteMs: s.scheduleDeleteMs, noteDeleteMs: s.noteDeleteMs,
    reopenFirstQueryMs: s.reopenFirstQueryMs,
    memory: s.memory, fds: s.fds, activeResources: s.activeResources, integrity: s.integrity,
    walBytesAfterBuild: s.walBytesAfterBuild, walBytesAfterCheckpoint: s.walBytesAfterCheckpoint,
    rows: s.rows,
  };
}

const soak = {};
for (const [label, dir] of [['trackA', 'trackA-120m'], ['trackC', 'trackC-10k']]) {
  const summary = readJson('soak/' + dir + '/summary.json');
  const analysis = readJson('results/soak-analysis-' + label + '.json');
  soak[label] = { label: dir, summary: summary ? {
    rounds: summary.rounds, minutesActual: summary.minutesActual, actualMs: summary.actualMs, plannedMs: summary.plannedMs ?? summary.plannedMaxMs,
    errorCount: summary.errorCount, peakRss: summary.peakRss, finalRss: summary.finalRss, finalHeap: summary.finalHeap,
    finalGcRss: summary.finalGcRss, maxLoopDelayMs: summary.maxLoopDelayMs, samples: summary.samples,
    db: summary.db, counters: summary.counters,
  } : null, analysis: analysis ? analysis.sampleStats : null };
}
const segDirs = fs.existsSync(path.join(RUNS, 'soak')) ? fs.readdirSync(path.join(RUNS, 'soak')).filter(d => /^trackB-seg-\d+$/.test(d)).sort() : [];
const segRows = [];
for (const d of segDirs) {
  const s = readJson('soak/' + d + '/summary.json');
  if (s) segRows.push({ segment: d, minutes: s.minutesActual, rounds: s.rounds, errors: s.errorCount, finalRss: s.finalRss, peakRss: s.peakRss, finalHeap: s.finalHeap, finalGcRss: s.finalGcRss, finalGcHeap: s.finalGcHeap, maxLoopDelayMs: s.maxLoopDelayMs, dbMainBytes: s.db?.mainBytes });
}
const analyzeB = readJson('results/soak-analysis-trackB.json');
soak.trackB = {
  segmentsPlanned: 24, segmentsDone: segRows.length,
  totalRounds: segRows.reduce((a, r) => a + r.rounds, 0),
  totalMinutes: +segRows.reduce((a, r) => a + r.minutes, 0).toFixed(2),
  errorCount: segRows.reduce((a, r) => a + (r.errors || 0), 0),
  aggregate: analyzeB?.segments ?? null,
  perSegment: segRows,
};

const fixtureRows = fs.existsSync(path.join(RUNS, 'results', 's4-faults.jsonl'))
  ? fs.readFileSync(path.join(RUNS, 'results', 's4-faults.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const faultRows = fixtureRows.filter(r => 'trials' in r);
const out = {
  meta: {
    task: 'T-MCode-Bunny-Reliability-V6',
    baseline: '3eb06818ad3389ccb59612d82917d8f9d478d97d',
    generatedAt: new Date().toISOString(),
    node: process.version,
    environment: { cpu: 2, memMiB: 5120, os: 'Debian 12 (bookworm) x86_64', mount: 'NAS (autocommit ~50 ms)', evidenceLevel: 'EXECUTED_MOBILE' },
    notes: [
      'All benchmark runs execute real product modules with synthetic data; no network, credentials or device.',
      'Absolute latencies include NAS fsync cost (~50 ms per autocommit); compare trends/relative values, not device promises.',
      'Stage 3 wall clock is real; RSS first-vs-last is not a leak verdict (see 04-MEMORY-LEAK.md).',
    ],
  },
  dbScale: { sizes: dbTable, errors: db?.errors ?? null, startedAt: db?.startedAt ?? null, finishedAt: db?.finishedAt ?? null },
  soak,
  fixtureFootprint: readJson('results/fixture-footprint.json'),
  fixtureFootprint80k: readJson('results/fixture-footprint-80k.json'),
  faultInjection: {
    scenarios: faultRows.length, trials: faultRows.reduce((a, r) => a + r.trials, 0), passed: faultRows.reduce((a, r) => a + r.passed, 0),
    failed: faultRows.reduce((a, r) => a + (r.trials - r.passed), 0), totalMs: faultRows.reduce((a, r) => a + r.ms, 0),
    notes: fixtureRows.filter(r => !('trials' in r)),
    perScenario: faultRows.sort((a, b) => a.id - b.id).map(r => ({ id: r.id, name: r.name, trials: r.trials, passed: r.passed, ms: r.ms })),
  },
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify({ out: OUT, dbSizes: Object.keys(dbTable).length, trackA: !!soak.trackA.summary, trackB: segRows.length, trackC: !!soak.trackC.summary, faults: faultRows.length }, null, 1));
