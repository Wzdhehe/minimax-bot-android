#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Repeated concurrency soak on the Linux host. Real scheduler, SQLite and
// model broker client; loopback fake broker only. Host metrics are not
// Android device performance.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runConcurrencyBenchmark } from '../helpers/r5-harness.mjs';
import { sampleProcess } from '../helpers/measure.mjs';
import { roundNumber } from '../helpers/common.mjs';

const SCOPE = 'Linux host Node.js soak only; not Android device, Flutter, Kotlin/JNI or real-provider performance.';

function option(name, fallback) {
  const prefix = '--' + name + '=';
  const token = process.argv.slice(2).find(value => value.startsWith(prefix));
  return token ? token.slice(prefix.length) : fallback;
}
function positiveInt(name, fallback) {
  const value = Number(option(name, String(fallback)));
  if (!Number.isInteger(value) || value < 1) {
    console.error('Invalid --' + name + ': expected a positive integer');
    process.exit(2);
  }
  return value;
}

const config = {
  cycles: positiveInt('cycles', 3),
  rounds: positiveInt('rounds', 10),
  tasksPerRound: positiveInt('tasks', 4),
  limit: positiveInt('limit', 4),
  delayMs: positiveInt('delay', 2),
};

// Warm up module loading and JIT before the baseline sample so the measured
// cycles describe resource recycling instead of first-run allocations.
const warmup = await runConcurrencyBenchmark({
  limit: config.limit,
  rounds: config.rounds,
  tasksPerRound: config.tasksPerRound,
  delayMs: config.delayMs,
});
const warmupSummary = {
  taskCount: warmup.taskCount,
  completed: warmup.completed,
  failed: warmup.failed,
  wallMs: warmup.wallMs,
};
const baselineSample = sampleProcess();
const cycles = [];
const startedAt = performance.now();
for (let cycle = 0; cycle < config.cycles; cycle++) {
  const result = await runConcurrencyBenchmark({
    limit: config.limit,
    rounds: config.rounds,
    tasksPerRound: config.tasksPerRound,
    delayMs: config.delayMs,
  });
  cycles.push({
    cycle: cycle + 1,
    taskCount: result.taskCount,
    completed: result.completed,
    failed: result.failed,
    wallMs: result.wallMs,
    throughputPerSec: result.throughputPerSec,
    failureRate: result.failureRate,
    latency: result.latency,
    cpu: result.cpu,
    eventLoopDelayMs: result.eventLoopDelayMs,
    memoryBytes: {
      baseline: result.memoryBytes.baseline,
      peak: result.memoryBytes.peak,
      final: result.memoryBytes.final,
      heapBaseline: result.memoryBytes.heapBaseline,
      heapPeak: result.memoryBytes.heapPeak,
      heapFinal: result.memoryBytes.heapFinal,
    },
    fdCount: result.fdCount,
    broker: result.broker,
  });
}
const finalSample = sampleProcess();
const wallMs = performance.now() - startedAt;
const totalTasks = cycles.reduce((sum, cycle) => sum + cycle.taskCount, 0);
const totalCompleted = cycles.reduce((sum, cycle) => sum + cycle.completed, 0);
const totalFailed = cycles.reduce((sum, cycle) => sum + cycle.failed, 0);
const rssDelta = finalSample.rssBytes - baselineSample.rssBytes;
const heapDelta = finalSample.heapUsedBytes - baselineSample.heapUsedBytes;
const fdDelta = finalSample.fdCount == null || baselineSample.fdCount == null
  ? null : finalSample.fdCount - baselineSample.fdCount;

const checks = {
  warmupCompleted: warmupSummary.completed === warmupSummary.taskCount && warmupSummary.failed === 0,
  allCyclesCompleted: totalTasks > 0 && totalCompleted === totalTasks && totalFailed === 0,
  fdRecycled: fdDelta == null ? false : fdDelta <= 4,
  rssBounded: rssDelta < 128 * 1024 * 1024,
  heapBounded: heapDelta < 96 * 1024 * 1024,
  everyCycleMatchesRequestedTasks:
    cycles.every(cycle => cycle.taskCount === config.rounds * config.tasksPerRound),
};

const report = {
  schemaVersion: 1,
  scope: SCOPE,
  generatedAt: new Date().toISOString(),
  config,
  warmup: warmupSummary,
  wallMs: roundNumber(wallMs, 3),
  totalTasks,
  totalCompleted,
  totalFailed,
  throughputPerSec: wallMs > 0 ? roundNumber(totalTasks / (wallMs / 1000), 3) : null,
  failureRate: totalTasks ? roundNumber(totalFailed / totalTasks, 6) : 0,
  memory: {
    baseline: {
      rssBytes: baselineSample.rssBytes,
      heapUsedBytes: baselineSample.heapUsedBytes,
      fdCount: baselineSample.fdCount,
    },
    final: {
      rssBytes: finalSample.rssBytes,
      heapUsedBytes: finalSample.heapUsedBytes,
      fdCount: finalSample.fdCount,
    },
    rssDelta,
    rssPercent: baselineSample.rssBytes > 0 ? roundNumber((rssDelta / baselineSample.rssBytes) * 100, 3) : null,
    heapDelta,
    heapPercent: baselineSample.heapUsedBytes > 0 ? roundNumber((heapDelta / baselineSample.heapUsedBytes) * 100, 3) : null,
    fdDelta,
  },
  cycles,
  checks,
  ok: Object.values(checks).every(Boolean),
};

const out = option('out', '');
if (out) writeFileSync(resolve(out), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.ok ? 0 : 1;
