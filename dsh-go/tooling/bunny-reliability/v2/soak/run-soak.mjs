#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V2.4 long-soak runner. Each round lasts 15-20 minutes and persists progress,
// seed, per-segment results, resource stats, confirmed defects and the next
// starting point after every segment, so an interrupted round resumes from the
// last completed segment. Two tracks are reported separately:
//   continuous  - one Node process keeps the workload alive for the whole round
//   segmented   - every segment is a fresh child process, accumulated by parent
// Host-only Linux numbers; fake loopback provider; no Android device claim.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import os from 'node:os';
import { REPO_ROOT, activeFdCount, percentile, roundNumber } from '../../helpers/common.mjs';
import { runSoakIteration, iterationSeed } from '../helpers/soak-probes.mjs';

function flag(name) { return process.argv.includes('--' + name); }
function option(name, fallback) {
  const prefix = '--' + name + '=';
  const token = process.argv.slice(2).find(value => value.startsWith(prefix));
  return token ? token.slice(prefix.length) : fallback;
}

const round = Number(option('round', '1'));
const mode = option('mode', 'continuous');
const minutes = Number(option('minutes', '15'));
const secondsText = option('seconds', '');
const totalMs = secondsText ? Number(secondsText) * 1000 : minutes * 60000;
const segmentSeconds = Number(option('segment-seconds', '60'));
const segmentMs = Math.max(250, segmentSeconds * 1000);
const totalSegments = Math.max(1, Math.ceil(totalMs / segmentMs));
const seed = Number(option('seed', '20261226')) >>> 0;
const outDir = resolve(option('out', join(REPO_ROOT, 'qa-runs', 'soak')));
const resume = flag('resume');
const maxSegments = Number(option('max-segments', '0')) || Infinity;
const defectsPath = option('defects', join(REPO_ROOT, 'docs', 'qa', 'reliability-v2', 'defects.json'));
const MEMORY_LIMIT_RSS = 1.5 * 1024 ** 3;
const HEAP_LIMIT = 1.85 * 1024 ** 3;

function readDefects() {
  try {
    const raw = JSON.parse(readFileSync(defectsPath, 'utf8'));
    const list = Array.isArray(raw) ? raw : (raw.defects ?? []);
    return list.map(item => ({
      id: item.id ?? null, severity: item.severity ?? null,
      evidence: item.evidence ?? null, title: item.title ?? null,
    }));
  } catch {
    return [];
  }
}

function summarize(values) {
  if (!values.length) return { n: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  return {
    n: values.length,
    p50Ms: roundNumber(percentile(sorted, 50), 2),
    p95Ms: roundNumber(percentile(sorted, 95), 2),
    p99Ms: roundNumber(percentile(sorted, 99), 2),
    maxMs: roundNumber(sorted.at(-1), 2),
    meanMs: roundNumber(values.reduce((a, b) => a + b, 0) / values.length, 2),
  };
}

function roundFile() { return join(outDir, 'round-' + round + '.json'); }

function saveState(state, file) {
  state.updatedAt = new Date().toISOString();
  const tmp = file + '.tmp';
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  renameSync(tmp, file);
}

function emptyState() {
  return {
    schemaVersion: 2,
    suite: 'v2-soak',
    round, mode, seed,
    requestedMinutes: minutes, totalDurationMs: totalMs, segmentMs, totalSegments,
    startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    status: 'running', elapsedMs: 0, restarts: 0,
    nextStart: { segment: 0, iteration: 0 },
    totals: {
      segments: 0, iterations: 0, checks: 0, failures: 0,
      lifecycleTasks: 0, faultProbes: 0, scheduleProbes: 0, permissionProbes: 0, catalogProbes: 0,
      faultKinds: {},
    },
    resources: {
      peakRssBytes: 0, maxHeapUsedBytes: 0, fdMax: 0,
      cpuUserMs: 0, cpuSystemMs: 0, activeResourcesMax: 0,
    },
    segments: [], failures: [],
    confirmedDefects: readDefects(),
    next: null,
  };
}

function applySegment(state, result) {
  state.segments.push(result);
  state.totals.segments = state.segments.length;
  state.totals.iterations += result.iterations;
  state.totals.checks += result.checks;
  state.totals.failures += result.failures.length;
  state.totals.lifecycleTasks += result.metrics.lifecycleTasks ?? 0;
  state.totals.faultProbes += result.counts.fault ?? 0;
  state.totals.scheduleProbes += result.counts.schedule ?? 0;
  state.totals.permissionProbes += result.counts.permission ?? 0;
  state.totals.catalogProbes += result.counts.catalog ?? 0;
  for (const [key, value] of Object.entries(result.faultKinds ?? {})) {
    state.totals.faultKinds[key] = (state.totals.faultKinds[key] ?? 0) + value;
  }
  state.elapsedMs = roundNumber(state.elapsedMs + result.wallMs, 0);
  state.nextStart = { segment: result.index + 1, iteration: result.iterationEnd };
  const resources = result.resources;
  state.resources.peakRssBytes = Math.max(state.resources.peakRssBytes, resources.peakRssBytes);
  state.resources.maxHeapUsedBytes = Math.max(state.resources.maxHeapUsedBytes, resources.heapUsedPeakBytes ?? 0);
  state.resources.fdMax = Math.max(state.resources.fdMax, resources.fdMax ?? 0);
  state.resources.cpuUserMs = roundNumber(state.resources.cpuUserMs + (resources.cpuUserMs ?? 0), 0);
  state.resources.cpuSystemMs = roundNumber(state.resources.cpuSystemMs + (resources.cpuSystemMs ?? 0), 0);
  state.resources.activeResourcesMax = Math.max(state.resources.activeResourcesMax, resources.activeResourcesMax ?? 0);
  if (result.failures.length) {
    state.failures.push(...result.failures.map(item => ({ ...item, segment: result.index, mode: result.label })));
  }
}

function writeSummary() {
  if (!existsSync(outDir)) return;
  const files = readdirSync(outDir).filter(name => /^round-\d+\.json$/.test(name)).sort();
  const rounds = [];
  for (const name of files) {
    try { rounds.push(JSON.parse(readFileSync(join(outDir, name), 'utf8'))); } catch {}
  }
  const tracks = {};
  for (const item of rounds) {
    tracks[item.mode] = {
      round: item.round, status: item.status, requestedMinutes: item.requestedMinutes,
      totalDurationMs: item.totalDurationMs, elapsedMs: item.elapsedMs,
      segments: item.segments.length, iterations: item.totals.iterations, checks: item.totals.checks,
      failures: item.failures.length, processRestarts: item.restarts ?? 0,
      lifecycleTasks: item.totals.lifecycleTasks,
      faultProbes: item.totals.faultProbes, scheduleProbes: item.totals.scheduleProbes,
      permissionProbes: item.totals.permissionProbes, catalogProbes: item.totals.catalogProbes,
      faultKinds: item.totals.faultKinds, resources: item.resources, next: item.next,
      segmentTable: item.segments.map(segment => ({
        index: segment.index, iterations: segment.iterations, wallMs: segment.wallMs,
        failures: segment.failures.length, peakRssBytes: segment.resources.peakRssBytes,
        cpuUserMs: segment.resources.cpuUserMs,
        latencyP50Ms: segment.latencyMs.p50Ms, latencyP95Ms: segment.latencyMs.p95Ms,
        eventLoopLagP95Ms: segment.eventLoopLagMs.p95Ms,
      })),
    };
  }
  const summary = {
    schemaVersion: 2, suite: 'v2-soak', generatedAt: new Date().toISOString(), node: process.version,
    seed,
    scope: 'Host-only Linux soak. Fake loopback provider; real product modules and SQLite. Continuous and segmented tracks are reported separately; neither claims Android device behaviour.',
    confirmedDefects: readDefects(),
    tracks, rounds: rounds.map(item => ({
      round: item.round, mode: item.mode, status: item.status, elapsedMs: item.elapsedMs,
      failures: item.failures.length, updatedAt: item.updatedAt,
    })),
  };
  writeFileSync(join(outDir, 'soak-summary.json'), JSON.stringify(summary, null, 2) + '\n');
}

async function runWorkloadSegment({ label, index, iterationStart, durationMs }) {
  const startedAt = Date.now();
  const wallStart = performance.now();
  const cpuStart = process.cpuUsage();
  const rssStart = process.memoryUsage().rss;
  const fdStart = activeFdCount();
  let iteration = iterationStart;
  let checks = 0;
  let peakRss = rssStart;
  let heapPeak = process.memoryUsage().heapUsed;
  let fdMax = fdStart ?? 0;
  let activeResourcesMax = process.getActiveResourcesInfo?.().length ?? 0;
  const failures = [];
  const counts = { lifecycle: 0, fault: 0, schedule: 0, permission: 0, catalog: 0 };
  const faultKinds = {};
  const latencies = [];
  const lags = [];
  const metrics = {
    lifecycleTasks: 0, lifecycleRequests: 0, faultRequests: 0, scheduleDispatched: 0,
    permissionClaims: 0, catalogToolsMin: null, catalogToolsMax: null,
  };
  while (true) {
    if (performance.now() - wallStart >= durationMs) break;
    const t0 = performance.now();
    try {
      const result = await runSoakIteration({ iteration, seed });
      checks += result.checks;
      counts[result.type] = (counts[result.type] ?? 0) + 1;
      if (result.type === 'fault') {
        faultKinds[result.metrics.kind] = (faultKinds[result.metrics.kind] ?? 0) + 1;
        metrics.faultRequests += result.metrics.requests ?? 0;
      } else if (result.type === 'lifecycle') {
        metrics.lifecycleTasks += result.metrics.tasks ?? 0;
        metrics.lifecycleRequests += result.metrics.brokerRequests ?? 0;
      } else if (result.type === 'schedule') {
        metrics.scheduleDispatched += result.metrics.dispatched ?? 0;
      } else if (result.type === 'permission') {
        metrics.permissionClaims += result.metrics.claims ?? 0;
      } else if (result.type === 'catalog') {
        const count = result.metrics.assistantTools ?? 0;
        metrics.catalogToolsMin = metrics.catalogToolsMin == null ? count : Math.min(metrics.catalogToolsMin, count);
        metrics.catalogToolsMax = metrics.catalogToolsMax == null ? count : Math.max(metrics.catalogToolsMax, count);
      }
    } catch (error) {
      failures.push({
        iteration, message: String(error?.message ?? error),
        stack: String(error?.stack ?? '').split('\n').slice(0, 3).join('\n'),
      });
    }
    latencies.push(performance.now() - t0);
    const lagStart = performance.now();
    await new Promise(resolve => setImmediate(resolve));
    lags.push(performance.now() - lagStart);
    iteration++;
    if (iteration % 4 === 0) {
      const memory = process.memoryUsage();
      peakRss = Math.max(peakRss, memory.rss);
      heapPeak = Math.max(heapPeak, memory.heapUsed);
      const fds = activeFdCount();
      if (fds != null) fdMax = Math.max(fdMax, fds);
      activeResourcesMax = Math.max(activeResourcesMax, process.getActiveResourcesInfo?.().length ?? 0);
      if (memory.rss > MEMORY_LIMIT_RSS || memory.heapUsed > HEAP_LIMIT) {
        failures.push({
          iteration, message: 'soak_memory_budget_exceeded',
          rssBytes: memory.rss, heapUsedBytes: memory.heapUsed,
        });
        break;
      }
    }
  }
  const memoryEnd = process.memoryUsage();
  const cpuEnd = process.cpuUsage(cpuStart);
  return {
    label, index, pid: process.pid,
    startedAt: new Date(startedAt).toISOString(), endedAt: new Date().toISOString(),
    requestedMs: Math.round(durationMs), wallMs: roundNumber(performance.now() - wallStart, 0),
    iterationStart, iterationEnd: iteration, iterations: iteration - iterationStart,
    seed, seedNext: iterationSeed(seed, iteration),
    checks, counts, faultKinds, failures, metrics,
    latencyMs: summarize(latencies),
    eventLoopLagMs: summarize(lags),
    resources: {
      startRssBytes: rssStart, endRssBytes: memoryEnd.rss, peakRssBytes: peakRss,
      heapUsedEndBytes: memoryEnd.heapUsed, heapUsedPeakBytes: heapPeak,
      heapTotalEndBytes: memoryEnd.heapTotal, externalEndBytes: memoryEnd.external,
      fdStart, fdEnd: activeFdCount(), fdMax, activeResourcesMax,
      cpuUserMs: roundNumber(cpuEnd.user / 1000, 0), cpuSystemMs: roundNumber(cpuEnd.system / 1000, 0),
      loadavg: os.loadavg(), freeMemBytes: os.freemem(), totalMemBytes: os.totalmem(),
    },
  };
}

async function runSegmentedChild() {
  const index = Number(option('segment', '0'));
  const iterationStart = Number(option('iteration-start', '0'));
  const result = await runWorkloadSegment({
    label: 'segmented-child', index, iterationStart, durationMs: segmentMs,
  });
  process.stdout.write('SOAK_SEGMENT ' + JSON.stringify(result) + '\n');
}

function spawnSegmentChild(index, iterationStart) {
  return new Promise((resolvePromise, reject) => {
    const script = new URL(import.meta.url).pathname;
    const args = [
      script, '--mode=segmented-child', '--round=' + round, '--segment=' + index,
      '--iteration-start=' + iterationStart, '--segment-seconds=' + segmentSeconds,
      '--seed=' + seed, '--out=' + outDir,
    ];
    const child = spawn(process.execPath, ['--max-old-space-size=2048', ...args], {
      cwd: REPO_ROOT, env: { ...process.env, NODE_OPTIONS: '' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code !== 0) {
        reject(Error('segment child failed code=' + code + ' signal=' + signal + ' stderr=' + stderr.slice(-600)));
        return;
      }
      const line = stdout.split(/\r?\n/).find(value => value.startsWith('SOAK_SEGMENT '));
      if (!line) {
        reject(Error('segment child produced no result line: ' + stdout.slice(-300)));
        return;
      }
      try {
        resolvePromise(JSON.parse(line.slice('SOAK_SEGMENT '.length)));
      } catch (error) {
        reject(error);
      }
    });
  });
}

function loadRound(file) {
  if (!existsSync(file)) {
    if (resume) throw Error('cannot resume: missing ' + file);
    return emptyState();
  }
  const state = JSON.parse(readFileSync(file, 'utf8'));
  if (!resume) throw Error('round file exists; pass --resume to continue: ' + file);
  if (state.mode !== mode) throw Error('round file mode ' + state.mode + ' does not match --mode=' + mode);
  if (state.status === 'completed') return state;
  state.restarts = (state.restarts ?? 0) + 1;
  state.status = 'running';
  state.confirmedDefects = readDefects();
  return state;
}

async function runContinuous() {
  mkdirSync(outDir, { recursive: true });
  const file = roundFile();
  const state = loadRound(file);
  if (state.status === 'completed') {
    console.log('[soak] round ' + round + ' already completed');
    writeSummary();
    return;
  }
  saveState(state, file);
  writeSummary();
  let performed = 0;
  while (state.nextStart.segment < totalSegments && performed < maxSegments) {
    const index = state.nextStart.segment;
    const iterationStart = state.nextStart.iteration;
    state.inProgress = { segment: index, iterationStart, startedAt: new Date().toISOString(), pid: process.pid };
    saveState(state, file);
    const remaining = Math.max(250, Math.min(segmentMs, totalMs - state.elapsedMs));
    const result = await runWorkloadSegment({
      label: 'continuous', index, iterationStart, durationMs: remaining,
    });
    delete state.inProgress;
    applySegment(state, result);
    saveState(state, file);
    writeSummary();
    performed++;
    console.log('[soak] round=' + round + ' mode=continuous segment=' + index + '/' + totalSegments +
      ' iterations=' + result.iterations + ' failures=' + result.failures.length +
      ' wallMs=' + result.wallMs + ' peakRssMB=' + Math.round(result.resources.peakRssBytes / 1048576) +
      ' elapsedMs=' + state.elapsedMs);
  }
  delete state.inProgress;
  state.status = state.nextStart.segment >= totalSegments ? 'completed' : 'paused';
  if (state.status === 'completed') state.endedAt = new Date().toISOString();
  state.next = {
    segment: state.nextStart.segment, iteration: state.nextStart.iteration,
    remainingMs: Math.max(0, totalMs - state.elapsedMs),
    note: state.status === 'completed' ? 'round complete' : 'resume with --resume',
  };
  saveState(state, file);
  writeSummary();
  console.log('[soak] round=' + round + ' status=' + state.status + ' elapsedMs=' + state.elapsedMs +
    ' failures=' + state.totals.failures + ' next=' + JSON.stringify(state.next));
  if (state.totals.failures > 0) process.exitCode = 1;
}

async function runSegmented() {
  mkdirSync(outDir, { recursive: true });
  const file = roundFile();
  const state = loadRound(file);
  if (state.status === 'completed') {
    console.log('[soak] round ' + round + ' already completed');
    writeSummary();
    return;
  }
  saveState(state, file);
  writeSummary();
  let performed = 0;
  while (state.nextStart.segment < totalSegments && performed < maxSegments) {
    const index = state.nextStart.segment;
    const iterationStart = state.nextStart.iteration;
    state.inProgress = { segment: index, iterationStart, startedAt: new Date().toISOString(), childPid: null };
    saveState(state, file);
    let result;
    try {
      result = await spawnSegmentChild(index, iterationStart);
    } catch (error) {
      state.status = 'interrupted';
      state.lastError = String(error?.message ?? error);
      saveState(state, file);
      writeSummary();
      throw error;
    }
    delete state.inProgress;
    applySegment(state, result);
    saveState(state, file);
    writeSummary();
    performed++;
    console.log('[soak] round=' + round + ' mode=segmented segment=' + index + '/' + totalSegments +
      ' childPid=' + result.pid + ' iterations=' + result.iterations + ' failures=' + result.failures.length +
      ' wallMs=' + result.wallMs + ' peakRssMB=' + Math.round(result.resources.peakRssBytes / 1048576) +
      ' elapsedMs=' + state.elapsedMs);
  }
  delete state.inProgress;
  state.status = state.nextStart.segment >= totalSegments ? 'completed' : 'paused';
  if (state.status === 'completed') state.endedAt = new Date().toISOString();
  state.next = {
    segment: state.nextStart.segment, iteration: state.nextStart.iteration,
    remainingMs: Math.max(0, totalMs - state.elapsedMs),
    note: state.status === 'completed' ? 'round complete' : 'resume with --resume',
  };
  saveState(state, file);
  writeSummary();
  console.log('[soak] round=' + round + ' status=' + state.status + ' elapsedMs=' + state.elapsedMs +
    ' failures=' + state.totals.failures + ' next=' + JSON.stringify(state.next));
  if (state.totals.failures > 0) process.exitCode = 1;
}

async function main() {
  if (mode === 'segmented-child') {
    await runSegmentedChild();
    return;
  }
  if (mode === 'continuous') {
    await runContinuous();
    return;
  }
  if (mode === 'segmented') {
    await runSegmented();
    return;
  }
  throw Error('unknown --mode=' + mode);
}

main().catch(error => {
  console.error('[soak] fatal: ' + (error?.stack ?? error));
  process.exitCode = 1;
});
