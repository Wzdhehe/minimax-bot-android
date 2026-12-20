// SPDX-License-Identifier: AGPL-3.0-only
// Real scheduler + real model broker client stress harness. It runs only
// loopback fake broker requests on the Linux host and reports host metrics.
import { openDatabase, createTaskWorld } from './task-world.mjs';
import { waitFor, delay, roundNumber } from './common.mjs';
import { createFakeBroker, responsesTextEvents } from '../fixtures/fake-broker.mjs';
import { createModelBrokerClient } from '../../../runtime/minimax-bot-host/model-broker.mjs';
import {
  sampleProcess, createEventLoopMonitor, summarizeLatency, growthSummary,
} from './measure.mjs';

export async function runConcurrencyBenchmark({
  limit = 4, rounds = 10, tasksPerRound = 4, delayMs = 5, keepSamples = true,
} = {}) {
  const db = openDatabase();
  const world = createTaskWorld({ db, concurrency: () => limit });
  const broker = await createFakeBroker({
    async handler({ startSse, sendEvent, endSse }) {
      if (delayMs > 0) await delay(delayMs);
      startSse();
      for (const event of responsesTextEvents('压力测试回复 ' + limit, { chunks: 2 })) sendEvent(event);
      endSse();
    },
  });
  const client = createModelBrokerClient({ baseUrl: broker.baseUrl, token: broker.token });
  const sch = world.scheduler();
  const durations = [];
  const failures = [];
  const growth = [];
  let submitCount = 0;
  let measured = false;

  world.setSubmitHandler(async ({ submission, sessionId }) => {
    const started = performance.now();
    try {
      await client.stream({
        providerId: 'test-provider', modelId: 'test-model',
        messages: [{ role: 'user', content: '基准任务 ' + sessionId }],
      });
      if (measured) {
        durations.push(performance.now() - started);
        submitCount++;
      }
      world.finish(sch, submission, 'completed');
    } catch (error) {
      if (measured) {
        failures.push(String(error?.message ?? error));
        submitCount++;
      }
      world.finish(sch, submission, 'failed');
    }
  });

  // Warmup round so the fetch keep-alive socket and JIT paths are included in
  // the baseline instead of looking like a leak in the first measured round.
  const warmId = 'bench-warm';
  world.addTask(warmId, { content: '预热任务', queuedAt: 1 });
  await sch.kick();
  await waitFor(async () => (await sch.getTask(warmId))?.state === 'completed',
    { attempts: 4000, message: 'warmup task' });
  measured = true;
  const baseline = sampleProcess();
  const monitor = createEventLoopMonitor(10);
  const cpuStart = process.cpuUsage();
  const wallStart = performance.now();
  monitor.start();
  let completed = 0;
  let failed = 0;
  for (let round = 0; round < rounds; round++) {
    const ids = [];
    for (let i = 0; i < tasksPerRound; i++) {
      const id = 'bench-' + round + '-' + i;
      ids.push(id);
      world.addTask(id, { content: '基准任务 ' + round + '-' + i, queuedAt: 100 + round * 10 + i });
    }
    await sch.kick();
    for (const id of ids) {
      await waitFor(async () => {
        const task = await sch.getTask(id);
        return task && (task.state === 'completed' || task.state === 'failed');
      }, { attempts: 8000, message: 'benchmark task ' + id });
      const task = await sch.getTask(id);
      if (task?.state === 'completed') completed++;
      else failed++;
    }
    const sample = sampleProcess();
    if (keepSamples) growth.push(sample);
  }
  const eventLoop = monitor.stop();
  const wallMs = performance.now() - wallStart;
  const cpuEnd = process.cpuUsage(cpuStart);
  const final = sampleProcess();
  const latency = summarizeLatency(durations);
  const totalFinished = completed + failed;
  await sch.close();
  await waitFor(() => broker.active === 0, { attempts: 400, message: 'benchmark broker idle' });
  await broker.close();
  db.close();
  return {
    limit, rounds, tasksPerRound, taskCount: rounds * tasksPerRound,
    completed: submitCount,
    failed: failures.length,
    wallMs: roundNumber(wallMs, 3),
    throughputPerSec: roundNumber((rounds * tasksPerRound) / (wallMs / 1000), 3),
    failureRate: totalFinished ? roundNumber(failures.length / totalFinished, 6) : 0,
    latency,
    cpu: {
      wallMs: roundNumber(wallMs, 3),
      cpuUserMs: roundNumber(cpuEnd.user / 1000, 3),
      cpuSystemMs: roundNumber(cpuEnd.system / 1000, 3),
      cpuPercent: wallMs > 0 ? roundNumber((((cpuEnd.user + cpuEnd.system) / 1000) / wallMs) * 100, 3) : null,
    },
    eventLoopDelayMs: eventLoop,
    memoryBytes: {
      baseline: baseline.rssBytes, peak: Math.max(baseline.rssBytes, ...growth.map(s => s.rssBytes), final.rssBytes),
      final: final.rssBytes,
      growth: growthSummary(growth, 'rssBytes'),
      heapBaseline: baseline.heapUsedBytes, heapPeak: Math.max(baseline.heapUsedBytes, ...growth.map(s => s.heapUsedBytes), final.heapUsedBytes),
      heapFinal: final.heapUsedBytes,
      heapGrowth: growthSummary(growth, 'heapUsedBytes'),
    },
    fdCount: {
      baseline: baseline.fdCount, peak: Math.max(baseline.fdCount, ...growth.map(s => s.fdCount), final.fdCount),
      final: final.fdCount, growth: growthSummary(growth, 'fdCount'),
    },
    broker: { requests: broker.requests.length, maxActive: broker.maxActive, openSockets: broker.openSockets },
    growth: growth.map(sample => ({
      atMs: sample.atMs, rssBytes: sample.rssBytes, heapUsedBytes: sample.heapUsedBytes, fdCount: sample.fdCount,
    })),
  };
}
