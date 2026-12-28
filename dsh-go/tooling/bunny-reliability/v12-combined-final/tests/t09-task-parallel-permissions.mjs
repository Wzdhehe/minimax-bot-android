// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorld, permissionAsk, waitFor} from '../lib/scheduler-world.mjs';
import {TASK_LIMITS} from '../../../../runtime/minimax-bot-host/bunny-task-scheduler.mjs';

test('parallel task permissions are isolated: reverse order approval, duplicate approval and wrong session/version fail closed', async () => {
  const world = createWorld();
  world.addTask('task-a', {queuedAt: 100});
  world.addTask('task-b', {queuedAt: 200});
  const scheduler = world.scheduler({concurrency: () => 2});
  await scheduler.kick();
  await waitFor(() => world.calls.submits.length === 2, 'both parallel tasks start');
  assert.deepEqual(world.calls.submits.map(item => item.sessionId).sort(), ['task-a', 'task-b']);
  const subA = world.submissions.find(item => item.sessionId === 'task-a');
  const subB = world.submissions.find(item => item.sessionId === 'task-b');
  const idA = 'perm_aaaaaaaa-1111-2222-3333-444444444444';
  const idB = 'perm_bbbbbbbb-1111-2222-3333-444444444444';
  world.finish(scheduler, subA, 'completed', {ask: permissionAsk({requestId: idA, sessionId: 'task-a', createdAt: world.now})});
  world.finish(scheduler, subB, 'completed', {ask: permissionAsk({requestId: idB, sessionId: 'task-b', createdAt: world.now})});
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'waiting_approval' &&
    (await scheduler.getTask('task-b')).state === 'waiting_approval', 'both wait for approval');
  const waitA = await scheduler.getTask('task-a');
  const waitB = await scheduler.getTask('task-b');
  assert.notEqual(waitA.pendingRequest.requestId, waitB.pendingRequest.requestId);
  assert.equal(world.calls.permissionCreates.length, 2);
  assert.equal(world.calls.submits.length, 2, 'waiting approvals release no unapproved run');

  // Cross-task and stale-version attempts cannot decide another task's pending permission.
  await assert.rejects(() => scheduler.resolvePermission({requestId: idA, decision: 'allow', sessionId: 'task-b'}),
    {message: 'bunny_task_request_mismatch'});
  await assert.rejects(() => scheduler.resolvePermission({requestId: idA, decision: 'allow', version: waitA.pendingRequest.version + 1}),
    {message: 'bunny_task_request_mismatch'});
  await assert.rejects(() => scheduler.resolvePermission({requestId: idA, decision: 'maybe'}), {message: 'bunny_task_decision_invalid'});
  assert.equal(world.calls.permissionClaims.length, 0);

  // Approve A while B remains waiting; only A resumes and B stays untouched.
  await scheduler.resolvePermission({requestId: idA, decision: 'allow', sessionId: 'task-a', version: waitA.pendingRequest.version});
  await waitFor(() => world.calls.submits.length === 3, 'A resumes');
  assert.equal(world.calls.submits[2].sessionId, 'task-a');
  assert.equal(scheduler.roundFor('task-a').permission.allow, true);
  await assert.rejects(() => scheduler.resolvePermission({requestId: idA, decision: 'allow'}), {message: 'bunny_task_request_closed'});
  assert.equal((await scheduler.getTask('task-b')).state, 'waiting_approval');
  assert.equal(world.calls.permissionClaims.filter(row => row.requestId === idA).length, 1);

  // Deny B; it resumes once with allow=false and is never upgraded to allow.
  await scheduler.resolvePermission({requestId: idB, decision: 'deny'});
  await waitFor(() => world.calls.submits.length === 4, 'B resumes after deny');
  assert.equal(world.calls.submits[3].sessionId, 'task-b');
  assert.equal(scheduler.roundFor('task-b').permission.allow, false);
  await assert.rejects(() => scheduler.resolvePermission({requestId: idB, decision: 'allow'}), {message: 'bunny_task_request_closed'});
  assert.equal(world.calls.permissionClaims.filter(row => row.requestId === idB).length, 1);
  assert.deepEqual(world.calls.permissionClaims.map(row => [row.requestId, row.decision]), [[idA, 'allow'], [idB, 'deny']]);

  // Cancelling a task with a pending permission closes its request; a late approval cannot revive it.
  world.finish(scheduler, world.submissions[2]);
  world.finish(scheduler, world.submissions[3]);
  await waitFor(async () => (await scheduler.getTask('task-a')).state === 'completed' &&
    (await scheduler.getTask('task-b')).state === 'completed', 'A and B complete');
  world.addTask('task-c', {queuedAt: 300});
  await scheduler.kick();
  await waitFor(() => world.calls.submits.length === 5, 'C starts');
  const idC = 'perm_cccccccc-1111-2222-3333-444444444444';
  world.finish(scheduler, world.submissions[4], 'completed', {ask: permissionAsk({requestId: idC, sessionId: 'task-c', createdAt: world.now})});
  await waitFor(async () => (await scheduler.getTask('task-c')).state === 'waiting_approval', 'C waits');
  const cancelled = await scheduler.cancelTask('task-c');
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(scheduler.listRequests('task-c')[0].status, 'cancelled');
  await assert.rejects(() => scheduler.resolvePermission({requestId: idC, decision: 'allow'}), {message: 'bunny_task_request_closed'});
  assert.equal(world.calls.permissionClaims.some(row => row.requestId === idC), false);
  assert.equal(world.calls.submits.length, 5, 'no approved execution after cancellation');
  await scheduler.close();
});

test('late task approval expires without claim, and an allowed action that fails records failed once', async () => {
  const world = createWorld();
  world.addTask('task-late', {queuedAt: 100});
  const scheduler = world.scheduler();
  await scheduler.kick();
  await waitFor(() => world.calls.submits.length === 1, 'late task starts');
  const lateId = 'perm_dddddddd-1111-2222-3333-444444444444';
  world.finish(scheduler, world.submissions[0], 'completed', {ask: permissionAsk({requestId: lateId, sessionId: 'task-late', createdAt: world.now})});
  await waitFor(async () => (await scheduler.getTask('task-late')).state === 'waiting_approval', 'late task waits');
  world.advance(TASK_LIMITS.askTimeoutMs + 1);
  await assert.rejects(() => scheduler.resolvePermission({requestId: lateId, decision: 'allow'}), {message: 'bunny_task_request_expired'});
  assert.equal(world.calls.permissionClaims.length, 0);
  assert.equal(world.calls.submits.length, 1, 'expired approval never starts a round');
  assert.equal(scheduler.listRequests('task-late')[0].status, 'expired');

  world.addTask('task-fail', {queuedAt: 200});
  await scheduler.kick();
  await waitFor(() => world.calls.submits.length === 2, 'fail task starts');
  const failId = 'perm_eeeeeeee-1111-2222-3333-444444444444';
  world.finish(scheduler, world.submissions[1], 'completed', {ask: permissionAsk({requestId: failId, sessionId: 'task-fail', createdAt: world.now})});
  await waitFor(async () => (await scheduler.getTask('task-fail')).state === 'waiting_approval', 'fail task waits');
  await scheduler.resolvePermission({requestId: failId, decision: 'allow'});
  await waitFor(() => world.calls.submits.length === 3, 'approved fail task starts');
  assert.equal(scheduler.roundFor('task-fail').permission.allow, true);
  scheduler.noteRun('task-fail', {fileIds: [], permissionOutcome: {requestId: failId, outcome: 'failed', result: '{"ok":false}'}, permissionResultOutcome: 'failed'});
  world.finish(scheduler, world.submissions[2]);
  await waitFor(async () => (await scheduler.getTask('task-fail')).state === 'completed', 'fail task terminal state');
  const request = scheduler.listRequests('task-fail')[0];
  assert.equal(request.decision, 'allow');
  assert.equal(request.outcome, 'failed');
  assert.equal(world.calls.permissionClaims.length, 1);
  await assert.rejects(() => scheduler.resolvePermission({requestId: failId, decision: 'allow'}), {message: 'bunny_task_request_closed'});
  await scheduler.close();
});
