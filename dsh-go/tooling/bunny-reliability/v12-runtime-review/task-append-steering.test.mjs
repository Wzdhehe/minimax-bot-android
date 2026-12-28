// SPDX-License-Identifier: AGPL-3.0-only
// Independent V12 runtime acceptance: guidance appended while a task is running
// (live steering), idempotent retry, queue cancellation, history restore, and
// follow-up append after completion.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBunnyTaskEventStore } from '../../../runtime/minimax-bot-host/bunny-task-events.mjs';
import { createWorld, waitFor } from './_scheduler-world.mjs';

test('A1 appended guidance steers only the active round, is idempotent, cancellable and restored into history', async t => {
  const w = createWorld();
  const sessionId = 'active';
  w.addTask(sessionId, { queuedAt: 100, content: 'initial' });
  const events = createBunnyTaskEventStore({ rawDb: w.rawDb });
  const s = w.scheduler({ events, liveSteering: true });
  t.after(async () => { await s.close(); w.rawDb.close(); });
  await s.kick();
  const task = () => s.getTask(sessionId);
  const first = await task();
  assert.equal(first.state, 'running');
  const run = s.roundFor(sessionId).runId;

  const appended = await s.append({
    sessionId, text: '优先核对 A 报价', requestId: 'guide-1', interruptVersion: first.interruptVersion,
  });
  assert.equal(appended.kind, 'append');
  assert.equal(appended.reused, false);
  assert.equal(appended.steering, 'pending');
  const retry = await s.append({
    sessionId, text: '优先核对 A 报价', requestId: 'guide-1', interruptVersion: (await task()).interruptVersion,
  });
  assert.equal(retry.reused, true, 'same requestId and text is idempotent');
  await assert.rejects(
    s.append({ sessionId, text: '不同文字', requestId: 'guide-1' }),
    { message: 'bunny_task_invalid' },
  );
  await s.append({
    sessionId, text: '稍后再做', requestId: 'guide-2', interruptVersion: (await task()).interruptVersion,
  });
  await s.changeQueue({
    sessionId, version: (await task()).interruptVersion, op: 'cancel', index: 1,
  });

  assert.deepEqual(await s.takeSteering(sessionId, 'wrong'), []);
  assert.deepEqual(await s.takeSteering(sessionId, run), ['优先核对 A 报价']);
  assert.deepEqual(await s.takeSteering(sessionId, run), []);
  assert.equal(w.submissions.length, 1, 'steering does not start a parallel round');
  assert.equal((await task()).turnId, first.turnId);

  const steerEvents = events.list(sessionId).events.filter(e => e.payload?.kind === 'steering');
  assert.equal(steerEvents.length, 1);
  assert.equal(steerEvents[0].payload.text, '优先核对 A 报价');
  assert.equal(steerEvents[0].type, 'message.user');

  w.finish(s, w.submissions[0]);
  await waitFor(async () => (await task()).state === 'completed', 'first round completed');
  const turns = [{ turnId: first.turnId, userMsgId: 'u', userContent: 'initial', messages: [{ role: 'user', content: 'initial' }] }];
  s.restoreSteering('other', turns);
  assert.equal(turns[0].userContent, 'initial');
  s.restoreSteering(sessionId, turns);
  assert.equal(turns[0].userContent, 'initial\n\n[用户在本轮补充] 优先核对 A 报价');
  assert.equal(turns[0].messages[0].content, turns[0].userContent);

  // Guidance after completion runs as a follow-up round on the same task.
  await s.append({ sessionId, text: '补充收尾说明', requestId: 'after-done' });
  await waitFor(() => w.submissions.length === 2, 'follow-up round starts');
  assert.equal(w.submissions[1].sessionId, sessionId);
  assert.equal(w.submissions[1].content, '补充收尾说明');
  w.finish(s, w.submissions[1]);
  await waitFor(async () => (await task()).state === 'completed', 'follow-up completed');
});

test('A2 guidance appended to a waiting-approval task is queued, never executed before the decision; deny still resumes with the host message only', async t => {
  const w = createWorld();
  w.addTask('task-a', { queuedAt: 100 });
  const s = w.scheduler();
  t.after(async () => { await s.close(); w.rawDb.close(); });
  await s.kick();
  const { permissionAsk } = await import('./_scheduler-world.mjs');
  w.finish(s, w.submissions[0], 'completed', { ask: permissionAsk({ createdAt: w.now, sessionId: 'task-a' }) });
  await waitFor(async () => (await s.getTask('task-a')).state === 'waiting_approval', 'approval wait');
  const requestId = (await s.getTask('task-a')).pendingRequest.requestId;
  await s.append({ sessionId: 'task-a', text: '等待审批期间的补充', requestId: 'append-wait' });
  assert.equal((await s.getTask('task-a')).state, 'waiting_approval');
  assert.equal(w.submissions.length, 1);
  const resolved = await s.resolvePermission({ requestId, decision: 'deny' });
  assert.equal(resolved.decision, 'deny');
  await waitFor(() => w.submissions.length === 2, 'denied round starts');
  assert.equal(w.submissions[1].content, '拒绝该操作，请不要再执行它。');
  assert.equal(s.roundFor('task-a').permission.allow, false);
  w.finish(s, w.submissions[1]);
  await waitFor(() => w.submissions.length === 3, 'queued guidance starts after the denied round');
  assert.equal(w.submissions[2].content, '等待审批期间的补充');
  w.finish(s, w.submissions[2]);
  await waitFor(async () => (await s.getTask('task-a')).state === 'completed', 'task completed after queued guidance');
});
