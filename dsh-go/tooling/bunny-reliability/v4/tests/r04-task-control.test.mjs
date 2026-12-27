// SPDX-License-Identifier: AGPL-3.0-only
// R4 任务取消、恢复和重复派工：真实 bunny-task-scheduler + 本地状态机夹具。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld } from '../../v3/tests/_scheduler-world.mjs';

const waitFor = async (check, label = 'condition') => {
  for (let i = 0; i < 500; i++) {
    if (await check()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  throw Error('timed out: ' + label);
};

test('R4 stop preserves queued guidance as held and explicit versioned advance resumes it once', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100, content: '初始任务' });
  const scheduler = world.scheduler();
  await scheduler.kick();
  const first = world.submissions[0];
  await scheduler.append({ sessionId: 'task-a', text: '补充一：先给结论', requestId: 'r1' });
  const before = await scheduler.getTask('task-a');
  assert.equal(before.state, 'running');
  assert.deepEqual(before.queuedHeld, [false]);
  assert.deepEqual(before.queuedMessages, ['补充一：先给结论']);

  await scheduler.interrupt({ sessionId: 'task-a', version: before.interruptVersion, advance: false });
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'stopped', 'stopped state');
  const stopped = await scheduler.getTask('task-a');
  assert.deepEqual(stopped.queuedHeld, [true], 'aborted append becomes held');
  assert.deepEqual(stopped.queuedMessages, ['补充一：先给结论']);
  assert.equal(world.submissions.length, 1);
  assert.equal(world.calls.aborts.length >= 1, true);

  // A stale version must not advance anything.
  await assert.rejects(() => scheduler.interrupt({ sessionId: 'task-a', version: 'stale', advance: true, index: 0 }), /version_conflict/);
  await scheduler.interrupt({ sessionId: 'task-a', version: stopped.interruptVersion, advance: true, index: 0 });
  await waitFor(() => world.submissions.length === 2, 'resumed round');
  assert.equal(world.calls.stages[1].text, '补充一：先给结论');
  // Replaying the same advance with the old version is rejected, never duplicated.
  await assert.rejects(() => scheduler.interrupt({ sessionId: 'task-a', version: stopped.interruptVersion, advance: true, index: 0 }), /version_conflict/);
  assert.equal(world.submissions.length, 2);
  world.finish(scheduler, world.submissions[1]);
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'completed', 'completed');
  await scheduler.close();
  world.rawDb.close();
});

test('R4 cancelling a running task aborts the round and rejects later appends', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100 });
  const scheduler = world.scheduler();
  await scheduler.kick();
  const result = await scheduler.cancelTask('task-a');
  assert.equal(result.state, 'cancelled');
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'cancelled', 'cancelled state');
  await assert.rejects(() => scheduler.append({ sessionId: 'task-a', text: '补一句', requestId: 'r2' }), /cancelled|bunny_task_cancelled/);
  const repeated = await scheduler.cancelTask('task-a');
  assert.equal(repeated.reused, true);
  await scheduler.close();
  world.rawDb.close();
});

test('R4 stopped task keeps held guidance resumable; plain stop is a no-op on stopped state', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100 });
  const scheduler = world.scheduler();
  await scheduler.kick();
  await scheduler.append({ sessionId: 'task-a', text: '待恢复的引导', requestId: 'held-1' });
  const running = await scheduler.getTask('task-a');
  await scheduler.interrupt({ sessionId: 'task-a', version: running.interruptVersion, advance: false });
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'stopped', 'stopped');
  const noop = await scheduler.cancelTask('task-a');
  assert.equal(noop.state, 'stopped');
  assert.equal(noop.reused, true);
  const stopped = await scheduler.getTask('task-a');
  assert.deepEqual(stopped.queuedHeld, [true]);
  assert.equal(typeof stopped.interruptVersion, 'string');
  await scheduler.interrupt({ sessionId: 'task-a', version: stopped.interruptVersion, advance: true, index: 0 });
  await waitFor(() => world.submissions.length === 2, 'resumed');
  assert.equal(world.calls.stages[1].text, '待恢复的引导');
  await scheduler.close();
  world.rawDb.close();
});

test('R4 duplicate append requestId returns reused and queue capacity is bounded', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100 });
  const scheduler = world.scheduler();
  await scheduler.kick();
  const one = await scheduler.append({ sessionId: 'task-a', text: '第一条', requestId: 'dup-1' });
  const again = await scheduler.append({ sessionId: 'task-a', text: '第一条', requestId: 'dup-1' });
  assert.equal(one.reused, false);
  assert.equal(again.reused, true);
  await assert.rejects(() => scheduler.append({ sessionId: 'task-a', text: '不同文本', requestId: 'dup-1' }), /bunny_task_invalid/);
  let accepted = 1, rejected = 0;
  for (let i = 0; i < 60; i++) {
    try {
      const added = await scheduler.append({ sessionId: 'task-a', text: '排队 ' + i, requestId: 'q-' + i });
      if (!added.reused) accepted++;
    } catch (error) { if (/bunny_task_busy/.test(String(error.message))) rejected++; else throw error; }
  }
  assert.equal(rejected > 0, true, 'queue limit is enforced');
  const task = await scheduler.getTask('task-a');
  assert.equal(task.queuedMessages.length <= 32, true, 'queued guidance stays within TASK_LIMITS: ' + task.queuedMessages.length);
  assert.equal(accepted + rejected, 61, 'every append is accepted or rejected deterministically');
  assert.equal(task.queuedHeld.length, task.queuedMessages.length);
  await scheduler.close();
  world.rawDb.close();
});
