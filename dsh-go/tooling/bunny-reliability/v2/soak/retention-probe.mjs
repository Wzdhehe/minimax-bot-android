#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V2.4 retention diagnostic. Run with: node --expose-gc retention-probe.mjs
// Repeats the soak workload while forcing a full GC before each sample, so a
// rising heapUsed after GC means real retention rather than lazy collection.
// Host-only Linux; fake loopback provider; no Android device claim.
import { runSoakIteration } from '../helpers/soak-probes.mjs';

function option(name, fallback) {
  const prefix = '--' + name + '=';
  const token = process.argv.slice(2).find(value => value.startsWith(prefix));
  return token ? token.slice(prefix.length) : fallback;
}
const types = option('types', 'all').split(',').filter(Boolean);
const iterationsPerType = Number(option('iterations', '240'));
const sampleEvery = Number(option('sample', '40'));
const seed = Number(option('seed', '20261226')) >>> 0;
if (typeof global.gc !== 'function') {
  console.error('retention-probe requires --expose-gc');
  process.exit(2);
}
const TYPE_SLOT = { lifecycle: 0, fault: 3, schedule: 5, permission: 6, catalog: 7 };
function iterationFor(type, k) {
  if (type === 'all') return k;
  const slot = TYPE_SLOT[type];
  if (slot == null) throw Error('unknown type ' + type);
  return slot + 8 * k;
}
function snapshot() {
  global.gc();
  global.gc();
  const memory = process.memoryUsage();
  return {
    heapUsedBytes: memory.heapUsed, heapTotalBytes: memory.heapTotal,
    rssBytes: memory.rss, externalBytes: memory.external,
  };
}
async function measure(type) {
  const warmup = Math.min(12, iterationsPerType);
  for (let k = 0; k < warmup; k++) await runSoakIteration({ iteration: iterationFor(type, k), seed });
  const base = snapshot();
  const samples = [{ iteration: 0, ...base }];
  for (let k = warmup; k < iterationsPerType; k++) {
    await runSoakIteration({ iteration: iterationFor(type, k), seed });
    const done = k + 1 - warmup;
    if (done % sampleEvery === 0 || k + 1 === iterationsPerType) {
      const snap = snapshot();
      samples.push({ iteration: done, ...snap });
    }
  }
  const last = samples.at(-1);
  const measured = Math.max(1, iterationsPerType - warmup);
  return {
    type, iterations: iterationsPerType, warmupIterations: warmup,
    baseline: base,
    afterGc: { heapUsedBytes: last.heapUsedBytes, rssBytes: last.rssBytes },
    heapGrowthBytesAfterGc: last.heapUsedBytes - base.heapUsedBytes,
    retainedBytesPerIteration: Math.round((last.heapUsedBytes - base.heapUsedBytes) / measured),
    samples,
  };
}
const results = [];
for (const type of types) results.push(await measure(type));
const report = {
  schemaVersion: 1, suite: 'v2-soak-retention', generatedAt: new Date().toISOString(),
  node: process.version, seed, iterationsPerType, sampleEvery,
  forcedGc: true,
  scope: 'Host-only Linux GC-forced retention probe over the V2.4 soak workload. Fake loopback provider; real product modules and SQLite.',
  results,
};
console.log(JSON.stringify(report, null, 2));
