// SPDX-License-Identifier: AGPL-3.0-only
// V4 real-time soak (single process). Every round exercises real product
// modules with synthetic data: permission state machine, diagnostics ring,
// browser capability checks, dispatch receipts and the task scheduler.
// Usage: node soak/soak.mjs --minutes=30 [--label=soak-30m]
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { createPermissionStore } from '../../../../tooling/android-node-probe/bunny-permissions.mjs';
import { permissionDigest, PERMISSION_TTL_MS } from '../../../../tooling/android-node-probe/bunny-actions.mjs';
import { runtimeDiagnostics } from '../../../../tooling/android-node-probe/bunny-runtime-diagnostics.mjs';
import { browserPolicy } from '../../../../tooling/android-node-probe/bunny-browser.mjs';
import { dispatchReceipts } from '../../../../tooling/android-node-probe/bunny-dispatch-receipts.mjs';
import { createWorld } from '../../v3/tests/_scheduler-world.mjs';
import { memorySnapshot, activeResources } from '../helpers/env.mjs';

const arg = (name, fallback) => {
  const hit = process.argv.find(a => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const minutes = Number(arg('minutes', '30'));
const label = arg('label', 'soak-' + minutes + 'm');
const durationMs = minutes * 60 * 1000;
const resultsDir = new URL('../results/', import.meta.url);
fs.mkdirSync(resultsDir, { recursive: true });
const jsonl = new URL('../results/' + label + '.jsonl', resultsDir);
const summaryPath = new URL('../results/' + label + '.json', resultsDir);
const BASE = 1_800_000_000_000;

const metrics = { label, startedAt: new Date().toISOString(), plannedMs: durationMs, node: process.version,
  rounds: 0, permissionTransitions: 0, diagnosticsTurns: 0, browserGateCalls: 0, dispatchClaims: 0,
  schedulerCycles: 0, errors: [], samples: [] };
let permissionCount = 0;

// Permission state machine on one in-memory DB (bounded by request ids; DB is
// reset every 50 rounds to keep memory representative of bounded sessions).
let permDb, permStore, seq = 0;
function resetPermissions() {
  try { permDb?.close(); } catch {}
  permDb = new DatabaseSync(':memory:');
  permStore = createPermissionStore({ db: permDb, now: () => BASE });
  seq = 0;
}
resetPermissions();
function permissionCycle() {
  for (let i = 0; i < 50; i++) {
    seq++;
    const params = { id: 'f' + seq, folder: 'Trash' };
    const c = { schemaVersion: 1, requestId: 'perm_' + randomUUID(), action: 'move_deliverable', params, risk: 'high',
      digest: permissionDigest('move_deliverable', params), targetVersion: null,
      createdAt: BASE, expiresAt: BASE + PERMISSION_TTL_MS, source: { kind: 'main', sessionId: 'main-1' } };
    permStore.create({ messageId: 'm' + seq, permission: c, nowMs: BASE });
    const mode = seq % 5 === 0 ? 'expired' : seq % 3 === 0 ? 'deny' : 'allow';
    if (mode === 'expired') {
      try { permStore.claim({ requestId: c.requestId, messageId: 'm' + seq, decision: 'allow', digest: c.digest,
        targetVersion: null, source: c.source, nowMs: BASE + PERMISSION_TTL_MS + 1 }); throw Error('expired_claim_accepted'); }
      catch (e) { if (!/permission_expired/.test(String(e.message))) throw e; }
    } else if (mode === 'deny') {
      permStore.claim({ requestId: c.requestId, messageId: 'm' + seq, decision: 'deny', digest: c.digest,
        targetVersion: null, source: c.source, nowMs: BASE });
    } else {
      permStore.claim({ requestId: c.requestId, messageId: 'm' + seq, decision: 'allow', digest: c.digest,
        targetVersion: null, source: { ...c.source, runId: 'r' + seq }, nowMs: BASE });
      if (!permStore.finish(c.requestId, 'executed', null, BASE + 1)) throw Error('finish_failed');
      permissionCount++;
    }
    metrics.permissionTransitions++;
  }
}

// Diagnostics on a monotonic synthetic clock (product code only reads the
// clock; real elapsed wall time drives the soak).
let diagClock = BASE;
const diag = runtimeDiagnostics(() => diagClock);
const receipts = dispatchReceipts();

let lastRound = Date.now();
let eventLoopLagMs = 0;
let timerScheduledAt = 0;
let maxLagMs = 0;
const loopTimer = setInterval(() => {
  const now = Date.now();
  if (timerScheduledAt) {
    eventLoopLagMs = Math.max(0, now - timerScheduledAt - 100);
    if (eventLoopLagMs > maxLagMs) maxLagMs = eventLoopLagMs;
  }
  timerScheduledAt = now;
}, 100);

let prevCpu = process.cpuUsage();
let prevWall = Date.now();
function sample(startedAt) {
  const cpu = process.cpuUsage(prevCpu);
  const wall = Date.now() - prevWall;
  prevCpu = process.cpuUsage();
  prevWall = Date.now();
  const mem = memorySnapshot();
  const dangling = process._getActiveRequests?.().length ?? 0;
  const row = {
    atMs: Date.now(),
    elapsedMs: Date.now() - startedAt,
    rounds: metrics.rounds,
    rss: mem.rss, heapUsed: mem.heapUsed, external: mem.external, arrayBuffers: mem.arrayBuffers,
    cpuUserMs: Math.round(cpu.user / 1000), cpuSystemMs: Math.round(cpu.system / 1000), wallMs: wall,
    cpuPercentOneCore: wall > 0 ? +(((cpu.user + cpu.system) / 1000) / wall * 100).toFixed(1) : null,
    eventLoopLagMs, maxLagMs, activeResources: activeResources().length, activeRequests: dangling,
    handles: process._getActiveHandles?.().length ?? null,
    sqlitePermissionRows: permissionCount,
  };
  metrics.samples.push(row);
  fs.appendFileSync(jsonl, JSON.stringify(row) + '\n');
  if (metrics.samples.length > 240) metrics.samples.splice(0, metrics.samples.length - 240);
}

async function schedulerCycle() {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100 });
  const scheduler = world.scheduler();
  await scheduler.kick();
  await scheduler.append({ sessionId: 'task-a', text: '长测追加', requestId: 'soak-' + metrics.schedulerCycles });
  const running = await scheduler.getTask('task-a');
  await scheduler.interrupt({ sessionId: 'task-a', version: running.interruptVersion, advance: false });
  for (let i = 0; i < 200; i++) {
    const t = await scheduler.getTask('task-a');
    if (t.state === 'stopped') break;
    await new Promise(resolve => setImmediate(resolve));
  }
  const stopped = await scheduler.getTask('task-a');
  if (stopped.state !== 'stopped') throw Error('soak_stop_timeout');
  await scheduler.interrupt({ sessionId: 'task-a', version: stopped.interruptVersion, advance: true, index: 0 });
  for (let i = 0; i < 200; i++) {
    if (world.submissions.length === 2) break;
    await new Promise(resolve => setImmediate(resolve));
  }
  if (world.submissions.length !== 2) throw Error('soak_resume_timeout');
  world.finish(scheduler, world.submissions[1]);
  for (let i = 0; i < 200; i++) {
    if ((await scheduler.getTask('task-a')).state === 'completed') break;
    await new Promise(resolve => setImmediate(resolve));
  }
  await scheduler.close();
  world.rawDb.close();
  metrics.schedulerCycles++;
}

const startedAt = Date.now();
let nextSample = startedAt;
let nextReset = 0;
fs.writeFileSync(jsonl, '');
while (Date.now() - startedAt < durationMs) {
  metrics.rounds++;
  permissionCycle();
  if (++nextReset >= 50) { nextReset = 0; resetPermissions(); }
  for (let i = 0; i < 100; i++) {
    diagClock += 200;
    const turn = diag.begin({ role: i % 2 ? 'task' : 'assistant', permissionMode: 'default' });
    const model = turn.model();
    model.event({ type: 'text' }); model.finish();
    turn.tool({ phase: 'started', name: 'browser', sequence: i });
    turn.tool({ phase: 'finished', name: 'browser', sequence: i, status: i % 17 === 0 ? 'failed' : 'executed',
      result: i % 17 === 0 ? '{"error":"permission_denied"}' : '{"ok":true}' });
    turn.finish('completed');
    metrics.diagnosticsTurns++;
  }
  for (let i = 0; i < 100; i++) {
    const gate = browserPolicy();
    if (i % 2) gate.block();
    if (gate.allowed() !== (i % 2 === 0)) throw Error("browser_gate");
    metrics.browserGateCalls++;
  }
  for (let i = 0; i < 20; i++) {
    receipts.claims(['普通回复 ' + i]);
    receipts.claims(['已为你派发任务']);
    metrics.dispatchClaims += 2;
  }
  if (metrics.rounds % 25 === 0) await schedulerCycle();
  if (Date.now() >= nextSample) {
    sample(startedAt);
    nextSample = Date.now() + 15000;
  }
  // Yield so timers, loop-lag probes and hypothetical I/O are not starved.
  await new Promise(resolve => setTimeout(resolve, 25));
  if (metrics.errors.length > 50) break;
}
clearInterval(loopTimer);
sample(startedAt);
const snap = diag.snapshot();
metrics.finishedAt = new Date().toISOString();
metrics.actualMs = Date.now() - startedAt;
metrics.diagnosticsSnapshot = { events: snap.events.length, failures: snap.failures.length, samples: snap.samples.length };
metrics.sqlite = { permissionRows: permissionCount, dbBytes: (() => {
  const row = permDb.prepare('PRAGMA page_count').get(); const size = permDb.prepare('PRAGMA page_size').get();
  return (row?.page_count ?? 0) * (size?.page_size ?? 0);
})() };
metrics.summary = {
  rssFirst: metrics.samples[0]?.rss ?? null, rssLast: metrics.samples.at(-1)?.rss ?? null,
  rssMax: Math.max(...metrics.samples.map(s => s.rss)),
  heapFirst: metrics.samples[0]?.heapUsed ?? null, heapLast: metrics.samples.at(-1)?.heapUsed ?? null,
  heapMax: Math.max(...metrics.samples.map(s => s.heapUsed)),
  cpuPercentMean: +(metrics.samples.reduce((a, s) => a + (s.cpuPercentOneCore ?? 0), 0) / metrics.samples.length).toFixed(1),
  eventLoopLagMaxMs: maxLagMs,
  activeResourcesDelta: (metrics.samples.at(-1)?.activeResources ?? 0) - (metrics.samples[0]?.activeResources ?? 0),
  samples: metrics.samples.length,
};
fs.writeFileSync(summaryPath, JSON.stringify(metrics, null, 2));
fs.writeFileSync(new URL('../results/' + label + '.done', resultsDir), new Date().toISOString());
console.log(JSON.stringify(metrics.summary, null, 2));
