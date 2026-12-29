// SPDX-License-Identifier: AGPL-3.0-only
// Aggregate segmented soak samples into byte-accurate statistics.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../lib/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const outDir = path.resolve(String(args.out || path.join(here, '..', 'out')));
const tags = (args.tags ? String(args.tags).split(',') : ['bounded', 'no-cleanup', 'empty'])
  .map(s => s.trim()).filter(Boolean);
const MiB = n => +(n / 1048576).toFixed(3);

function quantile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[i];
}
function summarize(values) {
  if (!values.length) return null;
  const n = values.length;
  const sorted = [...values].sort((a, b) => a - b);
  // Quartiles are chronological (first/last quarter), not value-ordered.
  const q1 = values.slice(0, Math.max(1, Math.floor(n / 4)));
  const q4 = values.slice(Math.max(0, n - Math.max(1, Math.floor(n / 4))));
  const mean = arr => arr.reduce((a, b) => a + b, 0) / arr.length;
  const first = values[0];
  const last = values[n - 1];
  return {
    first, last, min: sorted[0], max: sorted[n - 1],
    median: quantile(sorted, 0.5),
    q1Mean: mean(q1), q4Mean: mean(q4),
    q1MeanMiB: MiB(mean(q1)), q4MeanMiB: MiB(mean(q4)),
    firstMiB: MiB(first), lastMiB: MiB(last), minMiB: MiB(sorted[0]), maxMiB: MiB(sorted[n - 1]),
    firstObserved: first, lastObserved: last,
    firstObservedMiB: MiB(first), lastObservedMiB: MiB(last),
    observedDelta: last - first, observedDeltaMiB: MiB(last - first),
    growthPct: first > 0 ? +(((last - first) / first) * 100).toFixed(2) : null,
    q4VsQ1Pct: mean(q1) > 0 ? +(((mean(q4) - mean(q1)) / mean(q1)) * 100).toFixed(2) : null,
  };
}

function analyzeArm(tag) {
  const samplesFile = path.join(outDir, tag + '-samples.jsonl');
  const samples = fs.existsSync(samplesFile)
    ? fs.readFileSync(samplesFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
    : [];
  const segFiles = fs.readdirSync(outDir).filter(n => new RegExp('^' + tag + '-seg\\d{3}\\.json$').test(n)).sort();
  const segments = segFiles.map(n => JSON.parse(fs.readFileSync(path.join(outDir, n), 'utf8')));
  const statusFile = path.join(outDir, tag + '-status.json');
  const status = fs.existsSync(statusFile) ? JSON.parse(fs.readFileSync(statusFile, 'utf8')) : null;
  const actualMs = segments.reduce((a, s) => a + (s.actualMs || 0), 0);
  const startedAt = segments.length ? Math.min(...segments.map(s => s.startedAt)) : null;
  const endedAt = segments.length ? Math.max(...segments.map(s => s.endedAt)) : null;
  const keys = ['rss', 'heapUsedBeforeGc', 'heapUsedAfterGc', 'externalBeforeGc', 'externalAfterGc',
    'arrayBuffersBeforeGc', 'arrayBuffersAfterGc', 'heapTotalBeforeGc', 'heapTotalAfterGc'];
  const series = {};
  for (const key of keys) series[key] = summarize(samples.map(s => s[key]));
  series.approvalRows = summarize(samples.map(s => s.approvals?.total ?? 0));
  series.fixtureInMemory = summarize(samples.map(s => s.fixture?.inMemory ?? 0));
  const deltas = (beforeKey, afterKey) => {
    const vals = samples.map(s => Math.max(0, (s[beforeKey] ?? 0) - (s[afterKey] ?? 0)));
    return { max: Math.max(0, ...vals), mean: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0,
      maxMiB: MiB(Math.max(0, ...vals)) };
  };
  const postGcFirst = samples[0] ? samples[0].heapUsedAfterGc : 0;
  const postGcLast = samples.length ? samples[samples.length - 1].heapUsedAfterGc : 0;
  const extPostFirst = samples[0] ? samples[0].externalAfterGc : 0;
  const extPostLast = samples.length ? samples[samples.length - 1].externalAfterGc : 0;
  const abPostFirst = samples[0] ? samples[0].arrayBuffersAfterGc : 0;
  const abPostLast = samples.length ? samples[samples.length - 1].arrayBuffersAfterGc : 0;
  const last = samples[samples.length - 1] || {};
  const features = {};
  const cleanupApis = new Set();
  let recovered = 0;
  for (const s of segments) {
    for (const [k, v] of Object.entries(s.features || {})) features[k] = (features[k] ?? 0) + v;
    if (s.cleanupApi) cleanupApis.add(s.cleanupApi.scope + ':' + s.cleanupApi.name);
    recovered += s.recoveredAtStart || 0;
  }
  const fixture = {
    createdRows: segments.reduce((a, s) => a + (s.fixture?.createdRows || 0), 0),
    historyCreated: segments.reduce((a, s) => a + (s.fixture?.historyCreated || 0), 0),
    needsReviewCreated: segments.reduce((a, s) => a + (s.fixture?.needsReviewCreated || 0), 0),
    fixturePruned: segments.reduce((a, s) => a + (s.fixture?.fixturePruned || 0), 0),
    productPruned: segments.reduce((a, s) => a + (s.fixture?.productPruned || 0), 0),
    pruneCalls: segments.reduce((a, s) => a + (s.fixture?.pruneCalls || 0), 0),
    capReached: segments.some(s => s.fixture?.capReached),
    finalRetainedRows: last.approvals?.total ?? null,
    finalInMemory: last.fixture?.inMemory ?? null,
  };
  return {
    tag, mode: segments[0]?.mode ?? status?.mode ?? tag,
    root: segments[0]?.productRoot ?? status?.root ?? null,
    node: segments[0]?.node ?? null,
    active: status?.phase ?? null,
    targetSec: status?.targetSec ?? null,
    completedSec: +(actualMs / 1000).toFixed(3),
    requestedSec: segments.reduce((a, s) => a + (s.requestedDurationMs || 0), 0) / 1000,
    wallStartedAt: startedAt, wallEndedAt: endedAt,
    wallElapsedMs: startedAt != null ? endedAt - startedAt : null,
    segmentCount: segments.length,
    segments: segments.map(s => ({ segment: s.segment, pid: s.pid, startedAt: s.startedAt, endedAt: s.endedAt,
      actualMs: s.actualMs, iterations: s.iterations, errors: s.errors, recoveredAtStart: s.recoveredAtStart,
      cleanupApi: s.cleanupApi })),
    iterations: segments.reduce((a, s) => a + (s.iterations || 0), 0),
    errors: segments.reduce((a, s) => a + (s.errors || 0), 0),
    errorList: segments.flatMap(s => (s.errorList || []).slice(0, 4)),
    features, cleanupApi: [...cleanupApis],
    recoveredAtStart: recovered,
    secretChecks: segments.reduce((a, s) => a + (s.secretChecks || 0), 0),
    secretLeaks: segments.reduce((a, s) => a + (s.secretLeaks || 0), 0),
    samples: samples.length,
    sampleIntervalSec: samples.length > 1 ? +((samples[samples.length - 1].at - samples[0].at) / 1000 / (samples.length - 1)).toFixed(2) : null,
    series,
    gc: {
      heapReclaimedMax: deltas('heapUsedBeforeGc', 'heapUsedAfterGc'),
      externalReclaimedMax: deltas('externalBeforeGc', 'externalAfterGc'),
      arrayBuffersReclaimedMax: deltas('arrayBuffersBeforeGc', 'arrayBuffersAfterGc'),
      postGcHeapFirst: postGcFirst, postGcHeapLast: postGcLast,
      postGcHeapDeltaMiB: MiB(postGcLast - postGcFirst),
      postGcExternalFirst: extPostFirst, postGcExternalLast: extPostLast,
      postGcExternalDeltaMiB: MiB(extPostLast - extPostFirst),
      postGcArrayBuffersFirst: abPostFirst, postGcArrayBuffersLast: abPostLast,
      postGcArrayBuffersDeltaMiB: MiB(abPostLast - abPostFirst),
    },
    resources: {
      fdMin: samples.length ? Math.min(...samples.map(s => s.fdCount)) : null,
      fdMax: samples.length ? Math.max(...samples.map(s => s.fdCount)) : null,
      activeResourcesMin: samples.length ? Math.min(...samples.map(s => s.activeResources)) : null,
      activeResourcesMax: samples.length ? Math.max(...samples.map(s => s.activeResources)) : null,
      activeResourceTypes: [...new Set(samples.flatMap(s => Object.keys(s.activeResourceCounts || {})))],
    },
    sqlite: {
      maxDbBytes: Math.max(0, ...samples.map(s => s.sqlite?.dbBytes || 0)),
      maxWalBytes: Math.max(0, ...samples.map(s => s.sqlite?.walBytes || 0)),
      maxShmBytes: Math.max(0, ...samples.map(s => s.sqlite?.shmBytes || 0)),
      finalDbBytes: last.sqlite?.dbBytes ?? null,
      finalWalBytes: last.sqlite?.walBytes ?? null,
      finalShmBytes: last.sqlite?.shmBytes ?? null,
      maxDbMiB: MiB(Math.max(0, ...samples.map(s => s.sqlite?.dbBytes || 0))),
      maxWalMiB: MiB(Math.max(0, ...samples.map(s => s.sqlite?.walBytes || 0))),
    },
    approvals: last.approvals ?? null,
    approvalCounts: series.approvals ? undefined : undefined,
    fixture,
    finalSample: segments.length ? segments[segments.length - 1].finalSample : null,
  };
}

const arms = {};
for (const tag of tags) {
  try { arms[tag] = analyzeArm(tag); } catch (error) { arms[tag] = { tag, error: String(error?.message ?? error) }; }
}
const result = {
  generatedAt: Date.now(),
  node: process.version,
  outDir,
  arms,
  comparison: Object.fromEntries(Object.entries(arms).map(([tag, a]) => [tag, {
    completedSec: a.completedSec, iterations: a.iterations, errors: a.errors,
    rssLastMiB: a.series?.rss?.lastMiB, heapPostLastMiB: a.series?.heapUsedAfterGc?.lastMiB,
    heapPostDeltaMiB: a.gc?.postGcHeapDeltaMiB,
    extPostLastMiB: a.series?.externalAfterGc?.lastMiB,
    extPostDeltaMiB: a.gc?.postGcExternalDeltaMiB,
    abPostLastMiB: a.series?.arrayBuffersAfterGc?.lastMiB,
    abPostDeltaMiB: a.gc?.postGcArrayBuffersDeltaMiB,
    extPreMaxMiB: a.series?.externalBeforeGc?.maxMiB,
    abPreMaxMiB: a.series?.arrayBuffersBeforeGc?.maxMiB,
    maxWalMiB: a.sqlite?.maxWalMiB, finalDbMiB: MiB(a.sqlite?.finalDbBytes || 0),
    finalRetainedRows: a.fixture?.finalRetainedRows,
    productPruned: a.fixture?.productPruned, fixturePruned: a.fixture?.fixturePruned,
    fdMax: a.resources?.fdMax, activeMax: a.resources?.activeResourcesMax,
  }])),
};
const target = path.join(outDir, 'soak-analysis.json');
fs.writeFileSync(target, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ generated: target, comparison: result.comparison }, null, 2));
