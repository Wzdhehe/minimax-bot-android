#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Linux-host performance baseline for Bunny reliability scenarios R4 and R5.
// Every number produced here is a Node.js process on the Linux host, not an
// Android device, Flutter runtime or real-provider measurement.
import os from 'node:os';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { attachTransactions, delay, percentile, roundNumber } from '../helpers/common.mjs';
import {
  createHistoryTables, seedMainHistory, seedTaskHistory, createHistoryWorld,
} from '../helpers/synthetic-history.mjs';
import { createContextStore } from '../../../runtime/minimax-bot-host/bunny-context-store.mjs';
import { createFakeBroker, responsesTextEvents } from '../fixtures/fake-broker.mjs';
import { createModelBrokerClient } from '../../../runtime/minimax-bot-host/model-broker.mjs';
import { openDatabase, createTaskWorld } from '../helpers/task-world.mjs';
import { runConcurrencyBenchmark } from '../helpers/r5-harness.mjs';

const SCOPE = 'Linux host Node.js baseline only; not Android device, Flutter, Kotlin/JNI, Gradle or real-provider performance.';
const BASELINE = '68898b0bb605b4b540c357ca3786381be99f0ddd';

function option(name, fallback) {
  const prefix = '--' + name + '=';
  const token = process.argv.slice(2).find(value => value.startsWith(prefix));
  return token ? token.slice(prefix.length) : fallback;
}

async function measureHistoryScale(sizes) {
  const rows = [];
  for (const messageCount of sizes) {
    const db = new DatabaseSync(':memory:');
    attachTransactions(db);
    try {
      createHistoryTables(db);
      const seedStart = performance.now();
      const task = seedTaskHistory(db, { turns: 40 });
      const seeded = seedMainHistory(db, { turns: messageCount / 2 });
      const seedMs = performance.now() - seedStart;
      const contextStore = createContextStore({ db, now: () => 1000 });
      const world = createHistoryWorld({
        db, contextStore,
        tasks: [{ sessionId: task.sessionId, title: 'Atlas 分析', state: 'completed' }],
      });
      const firstStart = performance.now();
      const first = await world.list();
      const firstListMs = performance.now() - firstStart;
      const recentStart = performance.now();
      const recent = await world.list({ query: seeded.recentMarker });
      const recentSearchMs = performance.now() - recentStart;
      const oldStart = performance.now();
      const oldest = await world.searchAll({ query: seeded.earlyMarker }, 80);
      const oldestSearchMs = performance.now() - oldStart;
      rows.push({
        messages: messageCount,
        seedMs: roundNumber(seedMs, 2),
        firstListMs: roundNumber(firstListMs, 2),
        firstPageItems: first.items.length,
        recentSearchMs: roundNumber(recentSearchMs, 2),
        recentFound: recent.items.length,
        oldestSearchMs: roundNumber(oldestSearchMs, 2),
        oldestFound: oldest.items.length,
        oldestSearchPages: oldest.pages,
        statsMessageBytes: first.stats.messages,
        statsAttachmentBytes: first.stats.attachments,
      });
    } finally {
      db.close();
    }
  }
  return rows;
}

async function measureConcurrencyMatrix(limits) {
  const rows = [];
  for (const limit of limits) {
    const taskCount = 6;
    const db = openDatabase();
    const world = createTaskWorld({ db, concurrency: () => limit });
    for (let i = 0; i < taskCount; i++) {
      world.addTask('task-' + i, { content: '并发任务 ' + i, queuedAt: 100 + i });
    }
    const sch = world.scheduler();
    let released = false;
    let releaseGate;
    const gate = new Promise(resolve => { releaseGate = resolve; });
    const broker = await createFakeBroker({
      async handler({ startSse, sendEvent, endSse }) {
        if (!released) {
          if (broker.active >= limit) released = true;
          else {
            const timeout = delay(1500).then(() => { released = true; });
            await Promise.race([gate, timeout]);
            released = true;
          }
          if (released) releaseGate();
        }
        startSse();
        for (const event of responsesTextEvents('并发回复', { chunks: 2 })) sendEvent(event);
        endSse();
      },
    });
    const client = createModelBrokerClient({ baseUrl: broker.baseUrl, token: broker.token });
    const durations = [];
    const failures = [];
    world.setSubmitHandler(async ({ submission, sessionId }) => {
      const started = performance.now();
      try {
        await client.stream({
          providerId: 'test-provider', modelId: 'test-model',
          messages: [{ role: 'user', content: '并发任务 ' + sessionId }],
        });
        durations.push(performance.now() - started);
        world.finish(sch, submission, 'completed');
      } catch (error) {
        failures.push(String(error?.message ?? error));
        world.finish(sch, submission, 'failed');
      }
    });
    try {
      await sch.kick();
      const deadline = Date.now() + 10000;
      for (;;) {
        let done = true;
        for (let i = 0; i < taskCount; i++) {
          const task = await sch.getTask('task-' + i);
          if (task?.state !== 'completed') { done = false; break; }
        }
        if (done) break;
        if (Date.now() > deadline) throw Error('matrix timed out for limit ' + limit);
        await delay(5);
      }
      const idleDeadline = Date.now() + 2000;
      while (broker.active !== 0 && Date.now() < idleDeadline) await delay(5);
      rows.push({
        limit,
        tasks: taskCount,
        completed: durations.length,
        failed: failures.length,
        maxActive: broker.maxActive,
        requests: broker.requests.length,
        p50Ms: roundNumber(percentile(durations, 50), 3),
        p95Ms: roundNumber(percentile(durations, 95), 3),
      });
    } finally {
      await sch.close();
      await broker.close();
      db.close();
    }
  }
  return rows;
}

const sizes = option('sizes', '1000,10000,50000').split(',').map(Number).filter(value => Number.isFinite(value) && value >= 1000);
const limits = option('limits', '1,2,4').split(',').map(Number).filter(value => Number.isFinite(value) && value >= 1);
const rounds = Number(option('rounds', '10'));
if (!sizes.length || !limits.length || !Number.isInteger(rounds) || rounds < 1) {
  console.error('Invalid benchmark options: sizes, limits and rounds must be positive');
  process.exit(2);
}

const historyScale = await measureHistoryScale(sizes);
const concurrencyMatrix = await measureConcurrencyMatrix(limits);
const concurrencyBenchmark = await runConcurrencyBenchmark({ limit: 4, rounds, tasksPerRound: 4, delayMs: 3 });

const report = {
  schemaVersion: 1,
  spdxLicense: 'AGPL-3.0-only',
  scope: SCOPE,
  baseline: BASELINE,
  generatedAt: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    release: os.release(),
    cpuModel: os.cpus()[0]?.model ?? null,
    cpuCount: os.cpus().length,
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
  },
  config: {
    historySizes: sizes,
    matrixLimits: limits,
    benchmark: { limit: 4, rounds, tasksPerRound: 4, delayMs: 3 },
  },
  historyScale,
  concurrencyMatrix,
  concurrencyBenchmark,
};

const out = option('out', '');
if (out) writeFileSync(resolve(out), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
