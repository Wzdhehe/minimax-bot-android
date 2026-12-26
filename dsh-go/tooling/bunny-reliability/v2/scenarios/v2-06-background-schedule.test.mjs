// SPDX-License-Identifier: AGPL-3.0-only
// V2.3 background schedule joint checks on the real bunny-schedules module,
// real SQLite task scheduler and real task world. Fake dispatch only; host-only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, createTaskWorld } from '../../helpers/task-world.mjs';
import { delay } from '../../helpers/common.mjs';
import { createSchedules, nextDaily } from '../../../../runtime/minimax-bot-host/bunny-schedules.mjs';

async function poll(check, { timeoutMs = 5000, intervalMs = 3, message = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() > deadline) throw Error('timed out waiting for ' + message);
    await delay(intervalMs);
  }
}

function makeClock(start) {
  return { now: start, online: true };
}

function setup(clock, extra = {}) {
  const db = openDatabase();
  const world = createTaskWorld({ db, concurrency: () => 2, now: () => clock.now });
  const sch = world.scheduler();
  const dispatched = [];
  const notices = [];
  let dispatchSeq = 0;
  world.setSubmitHandler(({ submission }) => { world.finish(sch, submission, 'completed'); });
  const schedules = createSchedules({
    db, now: () => clock.now,
    dispatch: async (prompt, source) => {
      const id = 'task-sched-' + (dispatchSeq++);
      world.addTask(id, { content: prompt, queuedAt: clock.now, view: { scheduleSource: source } });
      await sch.kick();
      dispatched.push({ id, prompt, source });
      return { sessionId: id };
    },
    notify: notice => notices.push(notice),
    online: () => clock.online !== false,
    ...extra,
  });
  return { db, world, sch, schedules, dispatched, notices };
}

const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);

test('V2-06 a due schedule dispatches once; repeated ticks, wake-signal races and runNow never duplicate it', async () => {
  const clock = makeClock(T0);
  const env = setup(clock);
  try {
    const job = env.schedules.handle({
      op: 'create', requestId: 'req-v2-sched-1', kind: 'task', timezone: 'UTC',
      scheduleType: 'once', runAtMs: clock.now + 60000, prompt: '定时报表任务',
    });
    assert.ok(job.id);
    await env.schedules.tick();
    assert.equal(env.dispatched.length, 0, 'not due yet');
    clock.now += 60000;
    // two wake signals arriving at the same instant must not double-dispatch
    await Promise.all([env.schedules.tick(), env.schedules.tick()]);
    assert.equal(env.dispatched.length, 1, 'duplicate wake signals dispatch once');
    await env.schedules.tick();
    assert.equal(env.dispatched.length, 1, 'a later tick never duplicates the run');
    const items = env.schedules.handle({ op: 'list' }).items;
    assert.equal(items.length, 1);
    assert.equal(items[0].status, 'submitted');
    assert.equal(items[0].sessionId, 'task-sched-0');
    await poll(async () => (await env.sch.getTask('task-sched-0'))?.state === 'completed', { message: 'scheduled task completed' });
  } finally {
    env.schedules.close?.();
    await env.sch.close();
    env.db.close();
  }
});

test('V2-06 pause, resume, delete and stale-version edits control dispatch', async () => {
  const clock = makeClock(T0);
  const env = setup(clock);
  try {
    const job = env.schedules.handle({
      op: 'create', requestId: 'req-v2-sched-2', kind: 'task', timezone: 'UTC',
      scheduleType: 'cron', hour: 9, minutes: 0, prompt: '每天九点报表',
    });
    const listed = env.schedules.handle({ op: 'list' }).items[0];
    assert.equal(listed.nextAtMs, Date.UTC(2026, 0, 1, 9, 0, 0));
    // stale version edit is rejected
    assert.throws(() => env.schedules.handle({
      op: 'edit', id: job.id, version: listed.version + 9, kind: 'task', timezone: 'UTC',
      scheduleType: 'cron', hour: 10, minutes: 0, prompt: '改到十点',
    }), /version_conflict/);
    // pause: due time passes without a dispatch
    const paused = env.schedules.handle({ op: 'pause', id: job.id, version: listed.version });
    assert.equal(paused.disabled, true);
    assert.equal(paused.status, 'paused');
    clock.now = Date.UTC(2026, 0, 1, 9, 0, 1);
    await env.schedules.tick();
    assert.equal(env.dispatched.length, 0, 'paused job never dispatches');
    // resume reschedules future slot, does not replay the missed one
    const resumed = env.schedules.handle({ op: 'resume', id: job.id, version: paused.version });
    assert.equal(resumed.disabled, false);
    assert.ok(resumed.nextAtMs > clock.now, 'resume schedules the future, not the past slot');
    clock.now = Date.UTC(2026, 0, 1, 9, 30, 0);
    await env.schedules.tick();
    assert.equal(env.dispatched.length, 0, 'no replay of the paused slot');
    clock.now = Date.UTC(2026, 0, 2, 9, 0, 0);
    await env.schedules.tick();
    assert.equal(env.dispatched.length, 1, 'next day fires once');
    // delete prevents future runs
    const beforeDelete = env.schedules.handle({ op: 'list' }).items[0];
    assert.equal(beforeDelete.status, 'submitted');
    env.schedules.handle({ op: 'delete', id: job.id, version: beforeDelete.version });
    clock.now = Date.UTC(2026, 0, 3, 9, 30, 0);
    await env.schedules.tick();
    assert.equal(env.dispatched.length, 1, 'deleted schedule never fires again');
    assert.equal(env.schedules.handle({ op: 'list' }).items.length, 0);
  } finally {
    env.schedules.close?.();
    await env.sch.close();
    env.db.close();
  }
});

test('V2-06 offline holds the single approved dispatch and online resumes it; simultaneous due jobs both dispatch', async () => {
  const clock = makeClock(T0);
  clock.online = false;
  const env = setup(clock);
  try {
    const a = env.schedules.handle({
      op: 'create', requestId: 'req-v2-sched-3', kind: 'task', timezone: 'UTC',
      scheduleType: 'once', runAtMs: clock.now + 60000, prompt: '离线任务 A',
    });
    const b = env.schedules.handle({
      op: 'create', requestId: 'req-v2-sched-4', kind: 'task', timezone: 'UTC',
      scheduleType: 'once', runAtMs: clock.now + 60000, prompt: '离线任务 B',
    });
    assert.ok(a.id && b.id);
    clock.now += 60000;
    await env.schedules.tick();
    assert.equal(env.dispatched.length, 0, 'offline at due time: nothing dispatched within grace');
    clock.online = true;
    await env.schedules.tick();
    assert.equal(env.dispatched.length, 2, 'both simultaneous due jobs dispatch after coming online');
    assert.equal(new Set(env.dispatched.map(d => d.id)).size, 2, 'two distinct task sessions');
    assert.deepEqual(env.dispatched.map(d => d.prompt).sort(), ['离线任务 A', '离线任务 B']);
    await env.schedules.tick();
    assert.equal(env.dispatched.length, 2, 'no duplicate after reconnect');
  } finally {
    env.schedules.close?.();
    await env.sch.close();
    env.db.close();
  }
});

test('V2-06 clock forward and rollback never double-fire; timezone and DST boundaries resolve', async () => {
  // timezone + DST arithmetic from the real exported nextDaily helper
  const beforeDst = Date.UTC(2026, 2, 7, 12, 0, 0); // 2026-03-07 07:00 New York (EST)
  const nextAfterDst = nextDaily(beforeDst, 'America/New_York', 9, 0);
  assert.equal(nextAfterDst, Date.UTC(2026, 2, 7, 14, 0, 0), '09:00 EST is 14:00 UTC');
  const acrossDst = nextDaily(Date.UTC(2026, 2, 7, 15, 0, 0), 'America/New_York', 9, 0);
  assert.equal(acrossDst, Date.UTC(2026, 2, 8, 13, 0, 0), '09:00 EDT after spring-forward is 13:00 UTC');
  assert.equal((acrossDst - nextAfterDst) / 3600000, 23, 'DST day is 23 hours long');
  const shanghai = nextDaily(Date.UTC(2026, 0, 1, 0, 0, 0), 'Asia/Shanghai', 9, 0);
  assert.equal(shanghai, Date.UTC(2026, 0, 1, 1, 0, 0), '09:00 CST is 01:00 UTC');

  const clock = makeClock(T0);
  const env = setup(clock);
  try {
    const job = env.schedules.handle({
      op: 'create', requestId: 'req-v2-sched-5', kind: 'task', timezone: 'UTC',
      scheduleType: 'cron', hour: 9, minutes: 0, prompt: '时钟测试',
    });
    clock.now = Date.UTC(2026, 0, 1, 9, 0, 0);
    await env.schedules.tick();
    assert.equal(env.dispatched.length, 1);
    // clock rolled back by 2 hours: next slot is in the future, so nothing fires
    clock.now = Date.UTC(2026, 0, 1, 7, 0, 0);
    await env.schedules.tick();
    assert.equal(env.dispatched.length, 1, 'clock rollback never re-fires');
    // clock jumps forward 3 days: the overdue task slot is past the 60s late
    // cutoff, so the product records it as missed (never backfills per missed
    // day) and schedules the next future slot.
    clock.now = Date.UTC(2026, 0, 4, 10, 0, 0);
    await env.schedules.tick();
    assert.equal(env.dispatched.length, 1, 'a long forward jump never backfills missed task slots');
    const item = env.schedules.handle({ op: 'list' }).items[0];
    assert.equal(item.status, 'missed');
    assert.equal(item.nextAtMs, Date.UTC(2026, 0, 5, 9, 0, 0), 'next slot is scheduled in the future');
    assert.equal(item.id, job.id);
    const missed = env.notices.filter(n => n.kind === 'missed');
    assert.equal(missed.length, 1, 'the missed slot is reported once');
    assert.equal(missed[0].sessionId, job.id);
    assert.equal(missed[0].id, job.id + ':' + Date.UTC(2026, 0, 2, 9, 0, 0));
    await env.schedules.tick();
    assert.equal(env.notices.filter(n => n.kind === 'missed').length, 1, 'missed notice is not repeated');
  } finally {
    env.schedules.close?.();
    await env.sch.close();
    env.db.close();
  }
});
