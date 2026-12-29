// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.PRODUCT_ROOT || process.argv[2] || path.resolve(here, '../../../../..');
const outPath = process.argv[3] || path.join(here, '..', 'results', 'node-bench.json');
const { createSchedules, nextDaily } = await import(pathToFileURL(path.join(root, 'dsh-go/runtime/minimax-bot-host/bunny-schedules.mjs')).href);
const { wakeRuntime } = await import(pathToFileURL(path.join(root, 'dsh-go/tooling/android-node-probe/bunny-wake-runtime.mjs')).href);
const runs = 5;
const rows = [];
function median(values) {
  const s = [...values].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}
async function bench(name, iterations, fn) {
  await fn(); // warmup
  const times = [];
  let checksum = 0;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    checksum += await fn();
    times.push(performance.now() - t0);
  }
  rows.push({ name, iterations, warmups: 1, runs, samplesMs: times, medianMs: median(times), minMs: Math.min(...times), maxMs: Math.max(...times), checksum });
}
await bench('schedules.tick 25 reminders x100', 2500, async () => {
  const db = new DatabaseSync(':memory:');
  let time = Date.UTC(2026, 0, 1, 0, 0, 0), events = 0;
  const api = createSchedules({ db, now: () => time, notify: () => { events++; }, dispatch: async () => ({}) });
  for (let i = 0; i < 25; i++) {
    api.handle({ op: 'create', requestId: randomUUID(), kind: 'reminder', timezone: 'Asia/Shanghai',
      scheduleType: 'cron', hour: 0, minutes: 0, intervalMs: 60000, runAtMs: time + 60000, prompt: 'x' + i });
  }
  for (let i = 0; i < 100; i++) {
    time += 60000;
    await api.tick();
  }
  await api.close();
  return events;
});
await bench('wakeRuntime.checkTime x200k', 200000, async () => {
  let wall = 1_000_000, mono = 0, checksum = 0;
  const w = wakeRuntime({ clock: () => wall, monotonic: () => mono, handlers: { clock: () => { checksum++; } } });
  w.request('clock', 10_000_000);
  for (let i = 0; i < 200000; i++) {
    wall += i % 2 ? 3 : 1; mono += 1;
    w.checkTime();
    checksum++;
  }
  w.close();
  return checksum;
});
await bench('nextDaily x20k', 20000, async () => {
  let sum = 0;
  for (let i = 0; i < 20000; i++) {
    sum += nextDaily(Date.UTC(2026, 0, 1, 0, 0, 0) + i * 1000, 'Asia/Shanghai', 9, i % 60);
  }
  return sum;
});
const rootObj = {
  generatedAt: new Date().toISOString(), productRoot: root, productSha: process.env.PRODUCT_SHA || 'unknown',
  node: process.version, note: 'Host Node microbenchmark only; not device CPU, battery, wakeups or FPS',
  warmups: 1, runs, benchmarks: rows,
};
mkdirSync(path.dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(rootObj, null, 2));
console.log('NODE_BENCH out=' + outPath);
