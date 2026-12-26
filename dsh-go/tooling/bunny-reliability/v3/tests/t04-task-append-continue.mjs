// SPDX-License-Identifier: AGPL-3.0-only
// T04 任务追加与继续。
// 执行对象：移动端模块（真实产品函数）。
// 替身：_scheduler-world.mjs（本地模拟 assignment 仓库、ingress、executor、权限端口）；node:sqlite 内存库。
// 真实产品函数：createBunnyTaskScheduler.append / getTask / kick / noteRun / noteReply。
// 预期依据：官方 assignment_send 追加语义为 STATIC（docs 03/04）；移动端 append 的幂等、原子排队、
//   活动轮后继续、已完成任务重新打开由真实 scheduler 与 SQLite 状态机执行。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：追加内容按 requestId 幂等、排队在当前轮之后执行、onUserAppend 只登记一次、已完成任务可被重新打开继续、
//   过期版本写入被拒绝。
// 不能证明：官方 TypeScript Assignment 仓库与真实 Android ingress 行为；真实模型对追加指令的语义理解。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld } from './_scheduler-world.mjs';

const waitFor = async (check, message = 'condition') => {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (await check()) return;
    await new Promise(resolve => setImmediate(resolve));
    await Promise.resolve();
  }
  throw Error('timed out waiting for ' + message);
};

test('T04 append is idempotent, queues behind the active round and then continues', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100, content: '初始任务' });
  const scheduler = world.scheduler();
  await scheduler.kick();
  assert.equal(world.submissions.length, 1);
  const first = world.submissions[0];

  const seen = [];
  const onUserAppend = input => seen.push(input);
  const one = await scheduler.append({ sessionId: 'task-a', text: '补充一：先用三月数据', requestId: 'req-1', onUserAppend });
  assert.deepEqual(one, { sessionId: 'task-a', requestId: 'req-1', kind: 'append', reused: false });
  assert.equal((await scheduler.getTask('task-a')).state, 'running', 'active round keeps running');
  assert.equal(world.submissions.length, 1, 'append never overlaps the active turn');

  const duplicate = await scheduler.append({ sessionId: 'task-a', text: '补充一：先用三月数据', requestId: 'req-1', onUserAppend });
  assert.equal(duplicate.reused, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].content, '补充一：先用三月数据');
  assert.ok(seen[0].inputId > 0);
  await assert.rejects(
    () => scheduler.append({ sessionId: 'task-a', text: '不同文字', requestId: 'req-1' }),
    { message: 'bunny_task_invalid' },
  );
  await assert.rejects(
    () => scheduler.append({ sessionId: 'task-a', text: '过期版本', expectedVersion: 'stale' }),
    /version_conflict/,
  );

  await scheduler.append({ sessionId: 'task-a', text: '补充二：再给出明细', requestId: 'req-2' });
  world.finish(scheduler, first);
  await waitFor(() => world.submissions.length === 2, 'first append round');
  assert.equal(world.calls.stages[1].text, '补充一：先用三月数据');
  world.finish(scheduler, world.submissions[1]);
  await waitFor(() => world.submissions.length === 3, 'second append round');
  assert.equal(world.calls.stages[2].text, '补充二：再给出明细');
  world.finish(scheduler, world.submissions[2]);
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'completed', 'task completion');
  assert.equal(seen.length, 1);
  await scheduler.close();
  world.rawDb.close();
});

test('T04 appending to a completed assignment reopens it and continues with the new instruction', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100 });
  const scheduler = world.scheduler();
  await scheduler.kick();
  world.finish(scheduler, world.submissions[0]);
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'completed', 'initial completion');

  world.assignments.get('task-a').completion = {
    state: 'completed', by: 'assigner', at: world.now, reason: 'review_passed',
  };
  await scheduler.append({ sessionId: 'task-a', text: '继续：把结果整理成表格', requestId: 'req-reopen' });
  await waitFor(() => world.calls.submits.length === 2, 'reopened round');
  assert.ok(world.calls.reopens.some(call => call.sessionId === 'task-a'));
  assert.equal(world.assignments.get('task-a').completion, undefined);
  assert.equal(world.calls.stages[1].text, '继续：把结果整理成表格');
  world.finish(scheduler, world.submissions[1]);
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'completed', 'reopened completion');
  await scheduler.close();
  world.rawDb.close();
});
