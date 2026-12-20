// SPDX-License-Identifier: AGPL-3.0-only
// Linux-host-only measurement helpers (RSS, heap, CPU, FDs, event loop delay).
// These numbers describe the Node process in this sandbox and must never be
// reported as Android device performance.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { activeFdCount, memorySample, percentile, roundNumber } from './common.mjs';

export function sampleProcess() {
  const memory = memorySample();
  const cpu = process.cpuUsage();
  return {
    atMs: roundNumber(performance.now(), 3),
    ...memory,
    cpuUserMs: cpu.user / 1000,
    cpuSystemMs: cpu.system / 1000,
  };
}

export function sampleDelta(before, after, wallMs) {
  const cpuMs = (after.cpuUserMs - before.cpuUserMs) + (after.cpuSystemMs - before.cpuSystemMs);
  return {
    wallMs: roundNumber(wallMs, 3),
    cpuUserMs: roundNumber(after.cpuUserMs - before.cpuUserMs, 3),
    cpuSystemMs: roundNumber(after.cpuSystemMs - before.cpuSystemMs, 3),
    cpuPercent: wallMs > 0 ? roundNumber((cpuMs / wallMs) * 100, 3) : null,
  };
}

export function createEventLoopMonitor(resolutionMs = 10) {
  const histogram = monitorEventLoopDelay({ resolution: resolutionMs });
  return {
    start() { histogram.enable(); },
    stop() {
      histogram.disable();
      const toMs = value => roundNumber(Number(value) / 1e6, 3);
      return {
        resolutionMs,
        meanMs: toMs(histogram.mean),
        p50Ms: toMs(histogram.percentile(50)),
        p95Ms: toMs(histogram.percentile(95)),
        p99Ms: toMs(histogram.percentile(99)),
        maxMs: toMs(histogram.max),
      };
    },
  };
}

export function summarizeLatency(samples) {
  if (!samples.length) return { count: 0, meanMs: null, p50Ms: null, p95Ms: null, p99Ms: null, maxMs: null };
  const sum = samples.reduce((total, value) => total + value, 0);
  return {
    count: samples.length,
    meanMs: roundNumber(sum / samples.length, 3),
    p50Ms: roundNumber(percentile(samples, 50), 3),
    p95Ms: roundNumber(percentile(samples, 95), 3),
    p99Ms: roundNumber(percentile(samples, 99), 3),
    maxMs: roundNumber(Math.max(...samples), 3),
  };
}

export function growthSummary(samples, key) {
  if (!samples.length) return null;
  const values = samples.map(sample => sample[key]).filter(Number.isFinite);
  if (!values.length) return null;
  const first = values[0];
  const last = values[values.length - 1];
  return {
    first, last, min: Math.min(...values), max: Math.max(...values),
    delta: last - first,
    percent: first > 0 ? roundNumber(((last - first) / first) * 100, 3) : null,
  };
}

export { activeFdCount, memorySample };
