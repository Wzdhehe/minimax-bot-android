// SPDX-License-Identifier: AGPL-3.0-only
// Re-runnable Node fixture for V14 notify/wake acceptance. Uses product modules
// unmodified; only product root is configurable.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.PRODUCT_ROOT || process.argv[2] || path.resolve(here, '../../../../..');
const outPath = process.argv[3] || path.join(here, '..', 'results', 'node-results.json');
const schedulesUrl = pathToFileURL(path.join(root, 'dsh-go/runtime/minimax-bot-host/bunny-schedules.mjs')).href;
const wakeUrl = pathToFileURL(path.join(root, 'dsh-go/tooling/android-node-probe/bunny-wake-runtime.mjs')).href;
const { createSchedules, nextDaily } = await import(schedulesUrl);
const { wakeRuntime } = await import(wakeUrl);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
let caseAssertions = 0;
function ok(v, msg) { caseAssertions++; assert.ok(v, msg); }
function eq(a, b, msg) { caseAssertions++; assert.deepEqual(a, b, msg); }

function fixture({ dispatch = async () => ({ sessionId: 'worker-1' }), followup, nowFn } = {}) {
  const db = new DatabaseSync(':memory:');
  const events = [];
  let time = Date.UTC(2026, 0, 1, 0, 0, 0);
  let onlineFlag = true;
  const opts = {
    db,
    now: nowFn || (() => time),
    notify: e => events.push(e),
    dispatch,
    online: () => onlineFlag,
    ...(followup ? { followup } : {}),
  };
  let api = createSchedules(opts);
  const add = patch => api.handle({
    op: 'create', requestId: randomUUID(), kind: 'task', timezone: 'Asia/Shanghai',
    scheduleType: 'once', runAtMs: time + 60000, prompt: 'report', ...patch,
  });
  return {
    get api() { return api; },
    restart() { api = createSchedules(opts); return api; },
    add, list: () => api.handle({ op: 'list' }).items,
    tick: (manual) => api.tick(manual),
    advance(ms) { time += ms; },
    setTime(v) { time = v; },
    get time() { return time; },
    setOnline(v) { onlineFlag = v; },
    events, db,
  };
}

async function runCase(id, title, fn) {
  caseAssertions = 0;
  const started = Date.now();
  try {
    const metrics = await fn();
    results.push({ id, title, status: 'passed', assertions: caseAssertions, metrics: metrics || {}, wallMs: Date.now() - started, error: null });
  } catch (error) {
    results.push({ id, title, status: 'failed', assertions: caseAssertions, metrics: {}, wallMs: Date.now() - started, error: String(error?.message || error) });
  }
  const r = results.at(-1);
  console.log('[' + r.status + '] ' + id + ' ' + (r.error || ''));
}

await runCase('N01', 'schedule exact boundary, reminder once, restart no duplicate, task dispatch once', async () => {
  let dispatches = 0;
  const f = fixture({ dispatch: async () => { dispatches++; return { sessionId: 'w1' }; } });
  const T = f.time + 60000;
  const rem = f.add({ kind: 'reminder', runAtMs: T });
  f.advance(59999);
  await f.tick();
  eq(f.events.length, 0, 'reminder not before deadline');
  eq(f.list()[0].status, 'ready', 'reminder ready before deadline');
  f.advance(1);
  await f.tick();
  eq(f.events.length, 1, 'reminder fires exactly at deadline');
  eq(f.events[0].kind, 'reminder', 'reminder kind');
  eq(f.events[0].id, rem.id + ':' + T, 'reminder source id');
  eq(f.list()[0].status, 'reminded', 'reminded status');
  eq(f.list()[0].nextAtMs, null, 'once reminder cleared');
  eq(f.api.wakeState().nextAtMs, null, 'no wake after fire');
  f.restart();
  await f.api.tick();
  eq(f.events.length, 1, 'restart does not replay reminder');
  // task due exactly, dispatch once across restart/ticks
  const g = fixture({ dispatch: async () => { dispatches++; return { sessionId: 'w2' }; } });
  const T2 = g.time + 60000;
  g.add({ kind: 'task', runAtMs: T2 });
  g.advance(59999);
  await g.tick();
  eq(dispatches, 0, 'task not dispatched early');
  g.advance(1);
  await g.tick();
  eq(dispatches, 1, 'task dispatched exactly at deadline');
  g.restart();
  await g.api.tick();
  await g.api.tick();
  eq(dispatches, 1, 'task not dispatched again after restart');
  return { reminderSource: rem.id + ':' + T, dispatches };
});

await runCase('N02', 'offline grace 1m/10m, reconnect within grace, late task missed, followup missed', async () => {
  let dispatches = 0;
  let online = false;
  const f = fixture({ dispatch: async () => { dispatches++; return { sessionId: 'w' }; } });
  f.setOnline(false);
  const T = f.time + 60000;
  const job = f.add({ kind: 'task', runAtMs: T });
  f.setTime(T);
  await f.tick();
  eq(dispatches, 0, 'offline at deadline skips');
  eq(f.events.length, 0, 'offline skip no notice');
  eq(f.list()[0].status, 'ready', 'still ready during grace');
  const ws = f.api.wakeState();
  eq(ws.nextAtMs, T + 60000, 'offline due deferred by grace');
  eq(ws.networkAtMs, T, 'network hint at original deadline');
  eq(ws.active, false, 'not active');
  f.setTime(T + 30000);
  await f.tick();
  eq(dispatches, 0, 'still offline within grace');
  f.setTime(T + 60000);
  await f.tick();
  eq(dispatches, 0, 'grace expiry does not dispatch');
  eq(f.events.length, 1, 'one missed notice');
  eq(f.events[0].kind, 'missed', 'missed kind');
  eq(f.events[0].id, job.id + ':' + T, 'missed source id');
  eq(f.list()[0].status, 'missed', 'missed status');
  eq(f.api.wakeState().nextAtMs, null, 'missed no wake');
  f.restart();
  await f.api.tick();
  eq(f.events.length, 1, 'restart no missed duplicate');
  // reconnect within 1 minute grace: dispatch late, no missed
  let calls2 = 0;
  const g = fixture({ dispatch: async () => { calls2++; return { sessionId: 'w2' }; } });
  g.setOnline(false);
  const T2 = g.time + 60000;
  g.add({ kind: 'task', runAtMs: T2 });
  g.setTime(T2);
  await g.tick();
  eq(calls2, 0, 'offline skip');
  g.setOnline(true);
  g.setTime(T2 + 30000);
  eq(g.api.wakeState().nextAtMs, T2, 'online restores original due');
  await g.tick();
  eq(calls2, 1, 'reconnect within grace dispatches once');
  eq(g.events.filter(e => e.kind === 'missed').length, 0, 'reconnect within grace no missed');
  // online late >= 1 minute -> missed
  let calls3 = 0;
  const h = fixture({ dispatch: async () => { calls3++; return { sessionId: 'w3' }; } });
  const T3 = h.time + 60000;
  h.add({ kind: 'task', runAtMs: T3 });
  h.setTime(T3 + 60000);
  await h.tick();
  eq(calls3, 0, 'late task not dispatched');
  eq(h.events.length, 1, 'late task missed notice');
  eq(h.events[0].kind, 'missed', 'late task missed kind');
  // followup grace is 10 minutes and never dispatches online/offline after expiry
  let calls4 = 0;
  const followup = { valid: () => true, busy: () => false };
  const q = fixture({ dispatch: async () => { calls4++; return { sessionId: 'w4' }; }, followup });
  q.setOnline(false);
  const T4 = q.time + 60000;
  const fj = q.api.commitFollowup({ op: 'create', requestId: randomUUID(), kind: 'reminder',
    timezone: 'Asia/Shanghai', scheduleType: 'once', runAtMs: T4, prompt: 'continue', followup: true });
  ok(fj && fj.id, 'followup schedule created');
  q.setTime(T4);
  await q.tick();
  eq(q.events.length, 0, 'followup offline within 10m no notice');
  q.setTime(T4 + 599999);
  await q.tick();
  eq(q.events.length, 0, 'followup offline just before 10m no notice');
  q.setTime(T4 + 600000);
  await q.tick();
  eq(calls4, 0, 'expired followup never dispatches');
  eq(q.events.length, 1, 'expired followup missed notice');
  eq(q.events[0].kind, 'missed', 'followup missed kind');
  eq(q.events[0].id, fj.id + ':' + T4, 'followup missed id');
  return { taskGraceMs: 60000, followupGraceMs: 600000 };
});

await runCase('N03', 'schedule clock forward/backward, daily wall clock, timezone independent', async () => {
  // daily reminder in Shanghai 09:00 (UTC 01:00); base is 08:00 local
  let dispatches = 0;
  const f = fixture({ dispatch: async () => { dispatches++; return { sessionId: 'w' }; } });
  const job = f.add({ kind: 'reminder', scheduleType: 'cron', hour: 9, minutes: 0 });
  eq(job.nextAtMs, Date.UTC(2026, 0, 1, 1, 0, 0), 'Shanghai next 09:00');
  f.advance(2 * 3600000); // wall jumps to 10:00 local
  eq(f.api.wakeState().nextAtMs, Date.UTC(2026, 0, 1, 1, 0, 0), 'past due retained after forward jump');
  await f.tick();
  eq(f.events.length, 1, 'late reminder fires once on forward jump');
  eq(f.events[0].id, job.id + ':' + Date.UTC(2026, 0, 1, 1, 0, 0), 'late reminder uses original slot');
  const daily = f.list()[0];
  eq(daily.lastAtMs, Date.UTC(2026, 0, 1, 2, 0, 0), 'late execution stamps actual time');
  eq(daily.nextAtMs, Date.UTC(2026, 0, 2, 1, 0, 0), 'next daily slot computed from now');
  // backward clock: 08:00 -> 07:00, wait until 09:00
  const g = fixture();
  const gj = g.add({ kind: 'reminder', scheduleType: 'cron', hour: 9, minutes: 0 });
  eq(gj.nextAtMs, Date.UTC(2026, 0, 1, 1, 0, 0), 'initial next 09:00');
  g.advance(30 * 60000); // 08:30
  g.setTime(Date.UTC(2025, 11, 31, 23, 0, 0)); // 07:00 local
  await g.tick();
  eq(g.events.length, 0, 'backward clock does not fire early');
  g.setTime(Date.UTC(2026, 0, 1, 1, 0, 0));
  await g.tick();
  eq(g.events.length, 1, 'fires at wall 09:00 after rollback');
  eq(g.events[0].id, gj.id + ':' + Date.UTC(2026, 0, 1, 1, 0, 0), 'slot id after rollback');
  // timezone stored per job, unaffected by device timezone
  const t = fixture();
  const sh = t.add({ kind: 'reminder', scheduleType: 'cron', hour: 9, minutes: 0, timezone: 'Asia/Shanghai' });
  const ny = t.add({ kind: 'reminder', scheduleType: 'cron', hour: 9, minutes: 0, timezone: 'America/New_York' });
  eq(sh.nextAtMs, Date.UTC(2026, 0, 1, 1, 0, 0), 'Shanghai 09:00');
  eq(ny.nextAtMs, Date.UTC(2026, 0, 1, 14, 0, 0), 'New York 09:00');
  eq(t.list().map(x => x.timezone).sort(), ['America/New_York', 'Asia/Shanghai'], 'timezone stored per job');
  t.api.handle({ op: 'delete', id: sh.id, version: sh.version });
  t.setTime(Date.UTC(2026, 0, 1, 14, 0, 0));
  await t.tick();
  eq(t.events.length, 1, 'NY reminder fires at NY 09:00');
  eq(t.events[0].id, ny.id + ':' + Date.UTC(2026, 0, 1, 14, 0, 0), 'NY slot');
  eq(t.list().find(x => x.id === ny.id).nextAtMs, Date.UTC(2026, 0, 2, 14, 0, 0), 'NY next day');
  // nextDaily DST and Shanghai checks
  const at = (iso, tz, h, m) => new Date(nextDaily(Date.parse(iso), tz, h, m)).toISOString();
  eq(at('2026-03-08T05:00Z', 'America/New_York', 2, 30), '2026-03-08T07:00:00.000Z', 'DST gap rolls forward');
  eq(at('2026-11-01T05:30Z', 'America/New_York', 1, 30), '2026-11-02T06:30:00.000Z', 'DST overlap once daily');
  eq(at('2026-01-01T00:30Z', 'Asia/Shanghai', 9, 0), '2026-01-01T01:00:00.000Z', 'Shanghai 09:00');
  return { forwardJumpEvents: 1, shanghaiNext: Date.UTC(2026, 0, 1, 1, 0, 0), nyNext: Date.UTC(2026, 0, 1, 14, 0, 0) };
});

await runCase('N04', 'schedule requestClock: deadline, blocked safety 10s, external clock', async () => {
  const f = fixture();
  const delays = [];
  const T = f.time + 10 * 60000;
  f.add({ kind: 'task', runAtMs: T });
  f.setOnline(true);
  f.api.start({ externalClock: true, requestClock: d => delays.push(d) });
  await f.tick();
  ok(delays[0] === 2500, 'start arms 2500ms');
  ok(delays.some(d => d >= 590000 && d <= 600000), 'deadline arms remaining delay');
  // offline within grace: blocked safety 10s
  const g = fixture();
  const gd = [];
  const T2 = g.time + 60000;
  g.setOnline(false);
  g.add({ kind: 'task', runAtMs: T2 });
  g.setTime(T2);
  g.api.start({ externalClock: true, requestClock: d => gd.push(d) });
  await g.tick();
  ok(gd.includes(10000), 'blocked offline arms 10s safety');
  // due/just-due while active from another job: remaining<=0 -> 10000? requestClock only if active; use paused worker? skip
  f.api.close(); await g.api.close();
  return { delays };
});

await runCase('N05', 'wakeRuntime checkTime: wall jump >=1s re-arms clock; <1s ignored; clock runs while peer pending', async () => {
  let wall = 1_000_000, mono = 0;
  const calls = [];
  const w = wakeRuntime({ clock: () => wall, monotonic: () => mono, handlers: { clock: () => { calls.push('clock'); } } });
  w.request('clock', 3_600_000); // far future relative timer
  wall += 500; mono += 100;
  w.checkTime(); // offset delta 400 < 1000, ignored
  await sleep(30);
  eq(calls.length, 0, 'small wall change ignored');
  wall += 1000; mono += 100;
  w.checkTime(); // offset delta >= 1000, clock due -> immediate request
  await sleep(30);
  eq(calls.length, 1, 'large wall jump re-arms clock');
  eq(w.checkTime(), undefined, 'checkTime returns void');
  w.close();
  // no clock due: checkTime does not schedule
  let calls2 = 0;
  const w2 = wakeRuntime({ clock: () => wall, monotonic: () => mono, handlers: { clock: () => { calls2++; } } });
  wall += 60000;
  w2.checkTime();
  await sleep(30);
  eq(calls2, 0, 'no due clock means no request');
  w2.close();
  // clock handler runs while peer handler is pending
  const order = [];
  let releasePeer;
  const w3 = wakeRuntime({
    clock: () => wall, monotonic: () => mono,
    handlers: {
      peer: () => new Promise(resolve => { order.push('peer-start'); releasePeer = resolve; }),
      clock: () => { order.push('clock'); },
    },
  });
  w3.request('peer');
  await sleep(20);
  ok(order.includes('peer-start'), 'peer handler started');
  w3.request('clock');
  await sleep(20);
  ok(order.includes('clock'), 'clock handler not blocked by active peer');
  releasePeer(); await sleep(20);
  w3.close();
  return { wallJumpReArmed: true };
});

await runCase('N06', 'wakeRuntime + schedules real timer for short deadline', async () => {
  const events = [];
  const db = new DatabaseSync(':memory:');
  const api = createSchedules({
    db, notify: e => events.push(e),
    dispatch: async () => ({ sessionId: 'w' }),
    timeoutMs: 50,
  });
  const wakes = wakeRuntime({ handlers: { clock: () => api.tick() } });
  const job = api.handle({ op: 'create', requestId: randomUUID(), kind: 'reminder', timezone: 'Asia/Shanghai',
    scheduleType: 'once', runAtMs: Date.now() + 150, prompt: 'short' });
  api.start({ externalClock: true, requestClock: d => wakes.request('clock', d) });
  await api.tick();
  await sleep(600);
  eq(events.length, 1, 'short deadline fires through wakeRuntime timer');
  eq(events[0].kind, 'reminder', 'reminder kind');
  eq(events[0].id, job.id + ':' + job.nextAtMs, 'short reminder id');
  await wakes.close();
  await api.close();
  return { firedInMs: 600 };
});

const rootObj = {
  generatedAt: new Date().toISOString(),
  productRoot: root,
  productSha: process.env.PRODUCT_SHA || 'unknown',
  node: process.version,
  passed: results.filter(r => r.status === 'passed').length,
  failed: results.filter(r => r.status === 'failed').length,
  cases: results,
};
mkdirSync(path.dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(rootObj, null, 2));
console.log('NODE_RESULT passed=' + rootObj.passed + ' failed=' + rootObj.failed + ' out=' + outPath);
