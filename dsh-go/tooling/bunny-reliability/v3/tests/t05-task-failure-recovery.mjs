// SPDX-License-Identifier: AGPL-3.0-only
// T05 任务失败后恢复。
// 执行对象：移动端模块（真实产品函数）。
// 替身：_scheduler-world.mjs；node:sqlite 内存库；autonomy 的模型/任务查询/事件为本地合成替身。
// 真实产品函数：createBunnyTaskScheduler.recover/append、failureKind、autonomy.fault/prepare。
// 预期依据：官方失败分类与恢复路径为 STATIC（docs 03/04）；移动端恢复遵循“不重放结果不确定的旧轮次、
//   未尝试任务继续启动、瞬时故障可经审批在原任务继续”的约束。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：进程中断后的运行中任务被标记 bunny_task_interrupted 且旧轮不重放，排队任务仍启动；
//   瞬时故障被分类并生成 assignment_send 恢复动作，执行一次后持久化去重；权限类故障不生成自动恢复。
// 不能证明：官方 TypeScript 调度/恢复实现；真实 provider 错误码分布；跨设备重启行为。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createWorld } from './_scheduler-world.mjs';
import { autonomy, failureKind } from '../../../../tooling/android-node-probe/bunny-chief-autonomy.mjs';

const waitFor = async (check, message = 'condition') => {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (await check()) return;
    await new Promise(resolve => setImmediate(resolve));
    await Promise.resolve();
  }
  throw Error('timed out waiting for ' + message);
};

test('T05 interrupted round is not replayed and a fresh instruction resumes the failed task', async () => {
  const world = createWorld();
  world.addTask('task-a', { queuedAt: 100, content: '不能重放' });
  world.addTask('task-b', { queuedAt: 200, content: '可以启动' });
  const first = world.scheduler();
  await first.kick();
  assert.equal(world.submissions.length, 1);
  assert.equal(world.submissions[0].sessionId, 'task-a');
  const oldTurnId = world.submissions[0].turnId;

  const recoverCalls = [];
  const second = world.scheduler({
    recoverDispatch: async () => { recoverCalls.push('run'); },
    turnStatus: async (sessionId, turnId) => {
      assert.equal(sessionId, 'task-a');
      assert.equal(turnId, oldTurnId);
      return 'failed';
    },
  });
  const summary = await second.recover();
  assert.deepEqual(recoverCalls, ['run']);
  assert.equal(summary.failed, 1);
  let a = await second.getTask('task-a');
  assert.equal(a.state, 'failed');
  assert.equal(a.error, 'bunny_task_interrupted');
  assert.equal(world.calls.stages.length, 2, 'old round is never staged twice');
  assert.equal(world.calls.stages[1].sessionId, 'task-b');
  await waitFor(async () => (await second.getTask('task-b')).state === 'running', 'task-b start');
  world.finish(second, world.submissions[1]);
  await waitFor(async () => (await second.getTask('task-b')).state === 'completed', 'task-b completion');

  // A fresh user instruction can resume the failed task; the interrupted turn
  // itself is not replayed.
  await second.append({ sessionId: 'task-a', text: '从检查点继续，不要重做已完成的步骤', requestId: 'req-recover' });
  await waitFor(() => world.calls.submits.length === 3, 'recovered task round');
  assert.equal(world.calls.stages[2].sessionId, 'task-a');
  assert.match(world.calls.stages[2].text, /不要重做已完成的步骤/);
  world.finish(second, world.submissions[2]);
  await waitFor(async () => (await second.getTask('task-a')).state === 'completed', 'task-a recovered completion');
  await second.close();
  world.rawDb.close();
});

test('T05 transient provider failure offers one approved in-place resume while permission failures stay manual', async () => {
  assert.equal(failureKind({ code: 'provider_rate_limit' }), 'transient');
  assert.equal(failureKind({ code: 'context_window_too_small' }), 'context');
  assert.equal(failureKind({ code: 'permission_denied' }), undefined);
  assert.equal(failureKind({ code: 'provider_rate_limit', retryAfterMs: 1000 }), undefined);

  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE bunny_chief_groups (owner TEXT, session TEXT, dispatch TEXT, project TEXT, PRIMARY KEY(owner, session))');
  db.exec("INSERT INTO bunny_chief_groups VALUES ('main-1','task-fail','dispatch-1','proj-1')");
  const appended = [];
  let charges = 0;
  const events = [{ type: 'round.started', roundId: 'r1', seq: 4, payload: { kind: 'start' } },
    { type: 'task.ended', roundId: 'r1', seq: 5, payload: { state: 'failed' } }];
  const task = {
    id: 'task-fail', state: 'failed', error: 'bunny_task_failed', turnId: 'turn-1', latestSeq: 5,
    userWords: '整理销售数据', goal: '按月份整理销售数据', doneWhen: ['输出按月汇总表'],
  };
  const control = autonomy({
    db, main: 'main-1', settings: () => ({ auto_wake: true, auto_review: true, auto_rework: true }),
    scope: () => 'proj-1', idle: () => true, reviewEligible: () => true,
    events: { latestSeq: id => id === 'task-fail' ? 5 : 0 },
    query: { getTask: async () => ({ task: { ...task }, events, hasMore: false }) },
    append: async input => {
      appended.push(input);
      return { sessionId: input.sessionId, requestId: 'req-resume-1', reused: false };
    },
    create: async () => ({ status: 'rejected' }),
    charge: () => { charges += 1; },
  });
  control.fault('task-fail', 'r1', { code: 'provider_rate_limit' });
  const rows = [{ id: 'task-fail', state: 'failed', title: '整理销售数据', review: { verdict: 'failed', current: true } }];
  const handler = await control.prepare(rows, 'dispatch-1', 'proj-1', () => true);
  assert.equal(rows[0].recoveryTool, 'assignment_send');
  const result = await handler(JSON.stringify({ calls: [{ name: 'assignment_send', sessionId: 'task-fail' }], summary: '已继续' }), () => {});
  assert.match(result, /已在原任务继续排队/);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].sessionId, 'task-fail');
  assert.equal(appended[0].rework.recovery, true);
  assert.equal(appended[0].rework.turnId, 'turn-1');
  appended[0].rework.reserve();
  assert.equal(charges, 1);

  // Re-preparing the same failure must not offer a second recovery action.
  const again = [{ id: 'task-fail', state: 'failed', title: '整理销售数据', review: { verdict: 'failed', current: true } }];
  await control.prepare(again, 'dispatch-1', 'proj-1', () => true);
  assert.equal(again[0].recoveryTool, undefined);

  // Permission failures leave no automatic recovery offer.
  const permission = autonomy({
    db, main: 'main-1', settings: () => ({ auto_wake: true, auto_review: true, auto_rework: true }),
    scope: () => 'proj-1', idle: () => true,
    events: { latestSeq: () => 5 },
    query: { getTask: async () => ({ task: { ...task, id: 'task-perm' }, events, hasMore: false }) },
    append: async () => { throw Error('must not append'); }, create: async () => { throw Error('must not create'); },
    charge: () => {},
  });
  control.fault('task-perm', 'r1', { code: 'permission_denied' });
  const permRows = [{ id: 'task-perm', state: 'failed', title: 't', review: { verdict: 'failed', current: true } }];
  await permission.prepare(permRows, 'dispatch-1', 'proj-1', () => true);
  assert.equal(permRows[0].recoveryTool, undefined);
  db.close();
});
