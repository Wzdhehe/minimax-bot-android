// SPDX-License-Identifier: AGPL-3.0-only
// Stage 1 dynamic resource lifecycle checks on real product modules:
// wake runtime, schedules timer, report wake, stream idle/retry/cancel,
// browser policy latch, permission recovery, ubuntu staging timer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { wakeRuntime } from '../../../../tooling/android-node-probe/bunny-wake-runtime.mjs';
import { createSchedules, createLifecycleWorld, makePermissionAsk, runtimeDiagnostics, browserPolicy } from '../helpers/world.mjs';
import { createReportWake } from '../../../../runtime/minimax-bot-host/bunny-task-reports.mjs';
import { streamSafely } from '../../../../tooling/android-node-probe/bunny-stream-v3.mjs';
import { staging } from '../../../../tooling/android-node-probe/bunny-ubuntu-inputs.mjs';
import { activeResources, flush, sleep } from '../helpers/env.mjs';
import { createPermissionStore } from '../../../../tooling/android-node-probe/bunny-permissions.mjs';
import { PERMISSION_TTL_MS } from '../../../../tooling/android-node-probe/bunny-actions.mjs';

const BASE = 1_800_000_000_000;
const countTimeouts = () => activeResources().filter(name => /Timeout|Immediate|TickObject/.test(name)).length;

test('wakeRuntime: unref timer, close clears timer, busy defers non-clock kinds', async () => {
  let now = BASE; let busy = false;
  const calls = [];
  const w = wakeRuntime({ clock: () => now, busy: () => busy,
    handlers: { clock: () => calls.push('clock'), report: () => calls.push('report') } });
  w.request('report', 5000);
  assert.equal(countTimeouts(), 0, 'unref timer never holds the event loop');
  now += 5001;
  busy = true;
  await w.pulse();
  assert.deepEqual(calls, [], 'non-clock deferred while busy');
  busy = false; now += 500;
  await w.pulse();
  assert.deepEqual(calls, ['report']);
  w.request('clock', 0);
  await w.pulse();
  assert.ok(calls.includes('clock'));
  await w.close();
  assert.equal(countTimeouts(), 0);
  // closed runtime never fires a pending kind even if the clock advances
  let late = 0;
  const w2 = wakeRuntime({ clock: () => now, handlers: { x: () => late++ } });
  w2.request('x', 0);
  await w2.close();
  now += 60;
  await w2.pulse();
  await sleep(10);
  assert.equal(late, 0, 'close cancels the timer');
});

test('schedules.start registers an unref interval and close clears it; create/delete works', async () => {
  const db = new DatabaseSync(':memory:');
  const sched = createSchedules({ db, now: () => BASE, dispatch: async () => ({ sessionId: 's' }), lookup: async () => undefined,
    followup: { valid: () => false }, notify: () => {} });
  sched.start();
  assert.equal(countTimeouts(), 0, 'interval is unref and never keeps the process alive');
  const job = sched.handle({ op: 'create', requestId: 'req-1', kind: 'task', timezone: 'Asia/Shanghai', scheduleType: 'once',
    runAtMs: BASE + 3600000, prompt: '合成提醒' });
  assert.equal(job.status, 'ready');
  const list = sched.handle({ op: 'list' }).items;
  assert.equal(list.length, 1);
  sched.handle({ op: 'delete', id: job.id, version: job.version });
  assert.equal(sched.handle({ op: 'list' }).items.length, 0);
  await sched.close();
  assert.equal(countTimeouts(), 0);
  db.close();
});

test('schedules reopen: dispatching job becomes unknown and is never dispatched twice', async () => {
  const db = new DatabaseSync(':memory:');
  const notices = []; const dispatches = [];
  let sched = createSchedules({ db, now: () => BASE, dispatch: async () => { dispatches.push(1); return { sessionId: 's' }; },
    lookup: async () => undefined, followup: { valid: () => false }, notify: n => notices.push(n) });
  const job = sched.handle({ op: 'create', requestId: 'req-x', kind: 'task', timezone: 'Asia/Shanghai', scheduleType: 'once',
    runAtMs: BASE + 1000, prompt: '合成提醒' });
  // mark dispatching as if the process died mid-dispatch
  const row = JSON.parse(db.prepare('SELECT data FROM bunny_mobile_schedules WHERE id=?').get(job.id).data);
  row.status = 'dispatching'; row.nextAtMs = BASE; row.lastSlotMs = BASE + 1000; row.version = job.version;
  db.prepare('UPDATE bunny_mobile_schedules SET data=? WHERE id=?').run(JSON.stringify(row), job.id);
  await sched.close();
  sched = createSchedules({ db, now: () => BASE, dispatch: async () => { dispatches.push(1); return { sessionId: 's' }; },
    lookup: async () => undefined, followup: { valid: () => false }, notify: n => notices.push(n) });
  const after = sched.handle({ op: 'list' }).items[0];
  assert.equal(after.status, 'unknown');
  assert.equal(after.disabled, true);
  assert.equal(dispatches.length, 0, 'interrupted dispatch never replayed');
  assert.ok(notices.some(n => n.kind === 'scheduleUnknown'));
  assert.throws(() => sched.handle({ op: 'delete', id: job.id, version: after.version }), /schedule_uncertain/);
  const ack = sched.handle({ op: 'acknowledge', id: job.id, version: after.version });
  assert.equal(ack.status, 'reviewed');
  await sched.close();
  db.close();
});

test('createReportWake: claim once before inference, close aborts and clears timer', async () => {
  const db = new DatabaseSync(':memory:');
  let calls = 0;
  const wake = createReportWake({ db, mainSessionId: 'main-1', now: () => BASE,
    summarize: async () => { calls++; return '合成回复'; }, busy: () => false });
  wake.enqueue({ mainSessionId: 'main-1', deliveredAtMs: BASE, state: 'completed', reportKey: 'rk1',
    meta: { finalReply: '完成' } });
  await wake.drain();
  await flush();
  assert.equal(calls, 1);
  assert.equal(wake.reply('rk1'), '合成回复');
  // second instance on the same DB must not summarize the same report again
  const wake2 = createReportWake({ db, mainSessionId: 'main-1', now: () => BASE,
    summarize: async () => { calls++; return 'x'; }, busy: () => false });
  wake2.enqueue({ mainSessionId: 'main-1', deliveredAtMs: BASE, state: 'completed', reportKey: 'rk1', meta: {} });
  await wake2.drain(); await flush();
  assert.equal(calls, 1, 'claim row prevents replay');
  wake.enqueue({ mainSessionId: 'main-1', deliveredAtMs: BASE, state: 'completed', reportKey: 'rk2', meta: {} });
  await wake.close();
  assert.equal(countTimeouts(), 0, 'close clears the unref timer');
  db.close();
});

test('streamSafely: retries before first event, discards partial step on resumable break, never retries quota', async () => {
  const delays = [];
  const sleepFn = async ms => { delays.push(ms); };
  const makeClient = script => ({ async stream(opts) {
    for (const step of script) {
      if (step.throw) throw Object.assign(Error(step.message ?? step.throw), { code: step.throw });
      if (step.event) opts.onEvent(step.event);
    }
  } });
  // 1) transient before first event then success
  let attempts = 0;
  const c1 = { async stream(opts) {
    attempts++;
    if (attempts < 3) throw Object.assign(Error('provider_network'), { code: 'provider_network' });
    opts.onEvent({ type: 'text', sequence_number: 1 });
    return 'ok';
  } };
  const retries = await streamSafely(c1, { onEvent: () => {} }, true, () => {}, sleepFn, 5000);
  assert.equal(attempts, 3); assert.equal(retries, 2);
  assert.deepEqual(delays, [400, 800]);

  // 2) mid-stream resumable break discards and retries with fresh attempt
  let discards = 0; let attempt = 0; const seen = [];
  const c2 = { async stream(opts) {
    attempt++;
    opts.onEvent({ type: 'text', sequence_number: 1 });
    if (attempt === 1) throw Object.assign(Error('provider_network'), { code: 'provider_network' });
    seen.push('done');
  } };
  await streamSafely(c2, { onEvent: () => {}, discardAttempt: () => { discards++; } }, true, () => {}, sleepFn, 5000);
  assert.equal(discards, 1); assert.equal(attempt, 2);

  // 3) first-event error frame: retry only when enabled && transient
  let evAttempts = 0;
  const c3 = { async stream(opts) {
    evAttempts++;
    if (evAttempts === 1) { opts.onEvent({ type: 'error', error: { code: 'provider_rate_limit' } }); return; }
    opts.onEvent({ type: 'text', sequence_number: 1 });
  } };
  await streamSafely(c3, { onEvent: () => {} }, true, () => {}, sleepFn, 5000);
  assert.equal(evAttempts, 2);

  // 4) quota is not transient: no retry
  let qAttempts = 0;
  const c4 = { async stream() { qAttempts++; throw Object.assign(Error('quota'), { code: 'provider_quota' }); } };
  await assert.rejects(() => streamSafely(c4, { onEvent: () => {} }, true, () => {}, sleepFn, 5000), /quota/);
  assert.equal(qAttempts, 1);

  // 5) abort before start rejects as broker_cancelled
  const ac = new AbortController(); ac.abort();
  await assert.rejects(() => streamSafely(c1, { signal: ac.signal, onEvent: () => {} }, true, () => {}, sleepFn, 5000), /broker_cancelled/);
  assert.equal(countTimeouts(), 0, 'no timers left after stream outcomes');
});

test('streamSafely: idle timeout aborts a stalled stream with bunny_model_timeout', async () => {
  const stalled = { async stream(opts) { await new Promise(() => {}); } };
  const start = Date.now();
  await assert.rejects(() => streamSafely(stalled, { onEvent: () => {} }, false, () => {}, async () => {}, 60), /bunny_model_timeout/);
  assert.ok(Date.now() - start < 1500);
  assert.equal(countTimeouts(), 0);
});

test('browserPolicy: capability probe result is discarded when blocked mid-probe', async () => {
  const gate = browserPolicy();
  let release;
  const probe = new Promise(resolve => { release = () => resolve({ browser: true, browserVision: true }); });
  const p = gate.status(() => probe);
  gate.block();
  release();
  assert.deepEqual(await p, { browser: false, browserVision: false });
  assert.equal(gate.allowed(), false);
});

test('permission store: recoverInterrupted marks claimed rows needs_review and second claim is closed', async () => {
  const db = new DatabaseSync(':memory:');
  const time = { now: BASE };
  const store = createPermissionStore({ db, now: () => time.now });
  const w = createLifecycleWorld({ db });
  const ask = makePermissionAsk(time.now, { requestId: 'perm_recovery-1' });
  w.seedPermission('m-rec', ask);
  const res = await w.send({ ...ask.permission, text: '允许', askId: 'm-rec',
    permission: { schemaVersion: 1, requestId: ask.permission.requestId, decision: 'allow', digest: ask.permission.digest, targetVersion: null } });
  assert.ok(res.ok);
  // simulate process death: a claimed-but-unfinished row is recovered
  const changed = store.recoverInterrupted(time.now + 10);
  assert.equal(changed, 1);
  const row = store.get(ask.permission.requestId);
  assert.equal(row.status, 'completed');
  assert.equal(row.outcome, 'needs_review');
  const again = await w.send({ ...ask.permission, text: '允许', askId: 'm-rec',
    permission: { schemaVersion: 1, requestId: ask.permission.requestId, decision: 'allow', digest: ask.permission.digest, targetVersion: null } });
  assert.equal(again.ok, false);
  assert.match(again.error, /permission_closed|ask_state_changed/);
  db.close();
});

test('ubuntu staging: timer is unref and discard clears slot; bounded pool rejects oversized files', async () => {
  const s = staging();
  const { id } = s.command('task-1', { action: 'start', name: 'a.txt', size: 4 });
  const data = Buffer.from('abcd').toString('base64');
  assert.equal(s.command('task-1', { action: 'chunk', id, offset: 0, data }).received, 4);
  assert.equal(s.item('task-1', id).size, 4);
  s.command('task-1', { action: 'discard', id });
  assert.throws(() => s.item('task-1', id), /input_budget/);
  assert.throws(() => s.command('task-1', { action: 'start', name: 'huge.bin', size: 65 * 1024 * 1024 }), /input_budget/);
  assert.equal(countTimeouts(), 0, 'staging timers are unref/cleared');
});

test('runtimeDiagnostics: rings are bounded and snapshot is isolated from later events', async () => {
  const diag = runtimeDiagnostics(() => BASE);
  for (let i = 0; i < 200; i++) {
    const t = diag.begin({ role: 'assistant', permissionMode: 'default' });
    const m = t.model(); m.event({ type: 'text' }); m.finish();
    t.finish('completed');
  }
  const snap = diag.snapshot();
  assert.ok(snap.events.length <= 96);
  assert.ok(snap.failures.length <= 24);
  assert.ok(snap.samples.length <= 32);
  const n = snap.events.length;
  const t = diag.begin({ role: 'task', permissionMode: 'default' }); t.finish('failed', Error('provider_timeout'));
  assert.equal(snap.events.length, n, 'old snapshot array is a copy');
  const snap2 = diag.snapshot();
  assert.ok(snap2.failures.some(f => f.code === 'provider_timeout'));
});
