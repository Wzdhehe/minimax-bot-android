// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  QueueController, mobileTaskCapacity, resolveWorkbenchSlots, holdsSlot,
  mobileRoundHoldsSlot, resolveAssignmentStatus, canStartAssignment, shouldPauseQueueOnAbort,
  handleLateTaskResult, reportRoundAfterRestart, TASK_LIMITS,
} from '../model/queue.mjs';

test('mobile capacity and workbench slot rules', () => {
  assert.equal(mobileTaskCapacity(0), Infinity);
  assert.equal(mobileTaskCapacity(1), 1);
  assert.equal(mobileTaskCapacity(4), 4);
  assert.equal(mobileTaskCapacity(5), 1);
  assert.equal(mobileTaskCapacity(-1), 1);
  assert.equal(mobileTaskCapacity(2.5), 1);
  assert.equal(mobileTaskCapacity(Infinity), Infinity);
  assert.equal(resolveWorkbenchSlots(undefined), 2);
  assert.equal(resolveWorkbenchSlots(0), 0);
  assert.equal(resolveWorkbenchSlots(2), 2);
  assert.equal(resolveWorkbenchSlots(3), 3);
  assert.equal(resolveWorkbenchSlots(1), 2);
  assert.equal(resolveWorkbenchSlots(4), 2);
});

test('official status priority and slot-holding statuses', () => {
  // Official assignment contracts: queued|running execute and hold a slot;
  // waiting states hold none. The mobile rounds.size model differs (below).
  assert.equal(holdsSlot('queued'), true);
  assert.equal(holdsSlot('running'), true);
  assert.equal(holdsSlot('waiting_approval'), false);
  assert.equal(holdsSlot('waiting_answer'), false);
  assert.equal(holdsSlot('completed'), false);
  assert.equal(mobileRoundHoldsSlot('running'), true);
  assert.equal(mobileRoundHoldsSlot('waiting_approval'), false);
  assert.equal(mobileRoundHoldsSlot('waiting_answer'), false);
  assert.equal(mobileRoundHoldsSlot('queued'), false);

  assert.equal(resolveAssignmentStatus({ stopped: true, waitingApproval: true, waitingAnswer: true, running: true }), 'stopped');
  assert.equal(resolveAssignmentStatus({ waitingApproval: true, waitingAnswer: true, running: true }), 'waiting_approval');
  assert.equal(resolveAssignmentStatus({ waitingAnswer: true, running: true, queued: true }), 'waiting_answer');
  assert.equal(resolveAssignmentStatus({ running: true, queued: true }), 'running');
  assert.equal(resolveAssignmentStatus({ backgroundRunning: true, queued: true }), 'running');
  assert.equal(resolveAssignmentStatus({ queued: true }), 'queued');
  assert.equal(resolveAssignmentStatus({ terminal: 'failed' }), 'failed');
  assert.equal(canStartAssignment(19), true);
  assert.equal(canStartAssignment(20), false);
  assert.equal(canStartAssignment(0, 0), false);
});

test('scheduler starts FIFO by orderMs then taskId up to capacity', () => {
  const controller = new QueueController({ capacity: 2 });
  controller.addTask({ taskId: 'B', orderMs: 20 });
  controller.addTask({ taskId: 'C', orderMs: 10 });
  controller.addTask({ taskId: 'A', orderMs: 10 });
  controller.pump();
  assert.equal(controller.activeCount(), 2);
  assert.equal(controller.tasks.get('A').state, 'running');
  assert.equal(controller.tasks.get('C').state, 'running');
  assert.equal(controller.tasks.get('B').state, 'queued');

  controller.finishRound('A');
  assert.equal(controller.tasks.get('A').state, 'completed');
  assert.equal(controller.tasks.get('B').state, 'running');
  assert.equal(controller.activeCount(), 2);
  assert.equal(controller.events.filter((event) => event.type === 'round.started').length, 3);

  const unlimited = new QueueController({ capacity: 0 });
  for (const taskId of ['T1', 'T2', 'T3']) unlimited.addTask({ taskId });
  unlimited.pump();
  assert.equal(unlimited.activeCount(), 3);
  assert.equal([...unlimited.tasks.values()].every((task) => task.state === 'running'), true);
});

test('mobile finishRound releases the slot on waiting and pumps the next task', () => {
  const controller = new QueueController({ capacity: 2 });
  controller.addTask({ taskId: 'A', orderMs: 1 });
  controller.addTask({ taskId: 'B', orderMs: 2 });
  controller.addTask({ taskId: 'C', orderMs: 3 });
  controller.pump();
  assert.equal(controller.tasks.get('A').state, 'running');
  assert.equal(controller.tasks.get('B').state, 'running');
  assert.equal(controller.tasks.get('C').state, 'queued');

  controller.setWaiting('A', { kind: 'ask', requestId: 'ask-1' });
  assert.equal(controller.tasks.get('A').state, 'waiting_answer');
  assert.equal(controller.tasks.get('A').currentRound, null);
  assert.equal(controller.tasks.get('C').state, 'running');
  assert.equal(controller.activeCount(), 2);

  controller.resolveWaiting('A', 'answered');
  assert.equal(controller.tasks.get('A').state, 'queued');
  assert.equal(controller.activeCount(), 2);

  controller.finishRound('B');
  assert.equal(controller.tasks.get('B').state, 'completed');
  assert.equal(controller.tasks.get('A').state, 'running');
  assert.equal(controller.tasks.get('C').state, 'running');
  assert.equal(controller.activeCount(), 2);
});

test('append requestId is idempotent only for identical payload', () => {
  const controller = new QueueController({ capacity: 1 });
  controller.addTask({ taskId: 'T' });
  controller.pump();
  const first = controller.append({ taskId: 'T', requestId: 'r1', text: ' hello ' });
  assert.equal(first.reused, false);
  assert.equal(first.advanced, false);
  const second = controller.append({ taskId: 'T', requestId: 'r1', text: 'hello' });
  assert.equal(second.reused, true);
  assert.equal(second.inputId, first.inputId);
  assert.equal(controller.tasks.get('T').inputs.length, 1);

  assert.throws(
    () => controller.append({ taskId: 'T', requestId: 'r1', text: 'different' }),
    (error) => error.code === 'bunny_task_invalid',
  );
  assert.throws(
    () => controller.append({ taskId: 'T', requestId: 'r1', text: 'hello', quote: { role: 'user', text: 'q' } }),
    (error) => error.code === 'bunny_task_invalid',
  );
  assert.throws(
    () => controller.append({ taskId: 'T', requestId: 'x', text: '' }),
    (error) => error.code === 'invalid_field',
  );
});

test('append caps pending plus held inputs at 32', () => {
  const controller = new QueueController({ capacity: 1 });
  controller.addTask({ taskId: 'T' });
  controller.pump();
  for (let index = 0; index < TASK_LIMITS.pendingInputs; index += 1) {
    controller.append({ taskId: 'T', requestId: 'r' + index, text: 'm' + index });
  }
  const task = controller.tasks.get('T');
  assert.equal(controller.pendingCount(task), 32);
  assert.throws(
    () => controller.append({ taskId: 'T', requestId: 'overflow', text: 'one more' }),
    (error) => error.code === 'bunny_task_busy',
  );
  assert.equal(task.inputs.length, 32);
});

test('append rejects cancelled tasks and requeues completed tasks', () => {
  const cancelled = new QueueController({ capacity: 1 });
  cancelled.addTask({ taskId: 'T' });
  cancelled.pump();
  cancelled.cancelTask('T');
  assert.throws(
    () => cancelled.append({ taskId: 'T', requestId: 'r', text: 'late' }),
    (error) => error.code === 'bunny_task_cancelled',
  );

  const done = new QueueController({ capacity: 1 });
  done.addTask({ taskId: 'T' });
  done.pump();
  done.finishRound('T');
  assert.equal(done.tasks.get('T').state, 'completed');
  const result = done.append({ taskId: 'T', requestId: 'again', text: 'second task' });
  assert.equal(result.ok, true);
  const task = done.tasks.get('T');
  assert.equal(task.state, 'running');
  assert.equal(task.inputs[0].state, 'submitted');
  assert.equal(task.roundInputId, task.inputs[0].inputId);
  assert.equal(done.events.filter((event) => event.type === 'message.user' && event.text === 'second task').length, 1);
});

test('steering is consumed only at step boundaries, never mid-tool', () => {
  const controller = new QueueController({ capacity: 1 });
  controller.addTask({ taskId: 'T' });
  controller.pump();
  const version = controller.version('T');
  const result = controller.append({
    taskId: 'T', requestId: 'r1', text: 'guide', preferSteering: true, expectedVersion: version,
  });
  assert.equal(result.advanced, true);
  assert.equal(result.steering, 'pending');
  assert.equal(controller.tasks.get('T').currentRound.steerIds.size, 1);

  controller.beginTool('T');
  assert.deepEqual(controller.takeSteering('T'), []);
  controller.endTool('T');
  assert.deepEqual(controller.takeSteering('T'), ['guide']);
  assert.deepEqual(controller.takeSteering('T'), []);
  const steeringEvents = controller.events.filter((event) => event.type === 'message.user' && event.kind === 'steering');
  assert.equal(steeringEvents.length, 1);
  assert.equal(steeringEvents[0].messageId.startsWith('steering-'), true);
  assert.equal(controller.tasks.get('T').inputs[0].state, 'submitted');
  controller.finishRound('T');
  assert.equal(controller.tasks.get('T').inputs[0].state, 'done');
});

test('quote/file extras never steer and pending permission blocks steering', () => {
  const withExtras = new QueueController({ capacity: 1 });
  withExtras.addTask({ taskId: 'T' });
  withExtras.pump();
  const version = withExtras.version('T');
  const queued = withExtras.append({
    taskId: 'T', requestId: 'rq', text: 'with quote',
    quote: { role: 'user', text: 'old' }, preferSteering: true, expectedVersion: version,
  });
  assert.equal(queued.advanced, false);
  assert.equal(withExtras.tasks.get('T').currentRound.steerIds.size, 0);
  assert.equal(withExtras.tasks.get('T').inputs[0].state, 'pending');

  const permission = new QueueController({ capacity: 1 });
  permission.addTask({ taskId: 'T' });
  permission.pump();
  permission.setWaiting('T', { kind: 'permission', requestId: 'perm-1' });
  const blocked = permission.append({
    taskId: 'T', requestId: 'rp', text: 'while permission', preferSteering: true, expectedVersion: 'any',
    interruptVersion: version,
  });
  assert.equal(blocked.advanced, false);
  assert.equal(permission.tasks.get('T').state, 'waiting_approval');
  assert.equal(permission.tasks.get('T').currentRound, null);
  assert.equal(permission.tasks.get('T').inputs[0].state, 'pending');
});

test('stale interruptVersion queues normally without steering', () => {
  const controller = new QueueController({ capacity: 1 });
  controller.addTask({ taskId: 'T' });
  controller.pump();
  const stale = controller.version('T');
  controller.append({ taskId: 'T', requestId: 'a', text: 'one' });
  const result = controller.append({ taskId: 'T', requestId: 'b', text: 'two', interruptVersion: stale });
  assert.equal(result.ok, true);
  assert.equal(result.advanced, false);
  assert.equal(result.steering, false);
  assert.equal(controller.tasks.get('T').currentRound.steerIds.size, 0);
  assert.equal(controller.tasks.get('T').state, 'running');
});

test('immediate append with quote aborts the round and advances with the input', () => {
  const controller = new QueueController({ capacity: 1 });
  controller.addTask({ taskId: 'T' });
  controller.pump();
  const firstRound = controller.tasks.get('T').currentRound.roundId;
  const version = controller.version('T');
  const result = controller.append({
    taskId: 'T', requestId: 'rq', text: 'use this quote',
    quote: { role: 'assistant', text: 'answer' }, interruptVersion: version,
  });
  assert.equal(result.advanced, true);
  const task = controller.tasks.get('T');
  assert.equal(task.state, 'running');
  assert.notEqual(task.currentRound.roundId, firstRound);
  assert.equal(task.currentRound.extras, true);
  assert.equal(task.inputs[0].state, 'submitted');
  assert.equal(task.roundInputId, task.inputs[0].inputId);
  assert.equal(controller.events.filter((event) => event.type === 'round.aborted' && event.reason === 'user_stop').length, 1);
});

test('interrupt rejects stale versions, holds appends on stop, and advance resumes held input', () => {
  const controller = new QueueController({ capacity: 1 });
  controller.addTask({ taskId: 'T' });
  controller.pump();
  controller.append({ taskId: 'T', requestId: 'p', text: 'pending work' });
  const version = controller.version('T');
  assert.throws(
    () => controller.interrupt({ taskId: 'T', version: 'stale', advance: false }),
    (error) => error.code === 'version_conflict',
  );
  const stopped = controller.interrupt({ taskId: 'T', version, advance: false });
  assert.equal(stopped.state, 'stopped');
  const task = controller.tasks.get('T');
  assert.equal(task.state, 'stopped');
  assert.equal(task.inputs[0].state, 'held');
  assert.equal(task.currentRound, null);

  assert.throws(
    () => controller.interrupt({ taskId: 'T', version, advance: false }),
    (error) => error.code === 'version_conflict',
  );
  const versionAfterStop = controller.version('T');
  const resumed = controller.interrupt({ taskId: 'T', version: versionAfterStop, advance: true, index: 0 });
  assert.equal(resumed.resumed, 'held');
  assert.equal(task.state, 'running');
  assert.equal(task.inputs[0].state, 'submitted');
  assert.equal(task.roundInputId, task.inputs[0].inputId);
  assert.equal(controller.events.filter((event) => event.type === 'message.user' && event.text === 'pending work').length, 1);

  const steer = new QueueController({ capacity: 1 });
  steer.addTask({ taskId: 'T' });
  steer.pump();
  const steerRound = steer.tasks.get('T').currentRound.roundId;
  steer.append({ taskId: 'T', requestId: 'p', text: 'steer me' });
  const steerVersion = steer.version('T');
  const steerResult = steer.interrupt({ taskId: 'T', version: steerVersion, advance: true, index: 0 });
  assert.equal(steerResult.steering, 'pending');
  assert.equal(steer.tasks.get('T').currentRound.roundId, steerRound);
  assert.deepEqual(steer.takeSteering('T'), ['steer me']);
});

test('cancelTask cancels pending inputs, aborts round, pumps next, and is terminal-idempotent', () => {
  const controller = new QueueController({ capacity: 1 });
  controller.addTask({ taskId: 'A', orderMs: 1 });
  controller.addTask({ taskId: 'B', orderMs: 2 });
  controller.pump();
  controller.append({ taskId: 'A', requestId: 'p', text: 'queued message' });
  const result = controller.cancelTask('A');
  assert.equal(result.state, 'cancelled');
  assert.equal(result.reused, false);
  assert.equal(result.stop, 'aborted');
  const task = controller.tasks.get('A');
  assert.equal(task.state, 'cancelled');
  assert.equal(task.completion.state, 'cancelled');
  assert.equal(task.inputs[0].state, 'cancelled');
  assert.equal(controller.tasks.get('B').state, 'running');

  const again = controller.cancelTask('A');
  assert.equal(again.reused, true);
  assert.equal(again.state, 'cancelled');
  controller.finishRound('B');
  const late = controller.cancelTask('B');
  assert.equal(late.reused, true);
  assert.equal(late.state, 'completed');
  assert.equal(controller.tasks.get('B').state, 'completed');
});

test('restart recovery settles orphan running turns by turnStatus without replay', () => {
  const controller = new QueueController({ capacity: 1 });
  controller.addTask({ taskId: 'T1', orderMs: 1 });
  controller.addTask({ taskId: 'T2', orderMs: 2 });
  controller.pump();
  const turnId = controller.tasks.get('T1').currentRound.turnId;
  controller.append({ taskId: 'T1', requestId: 'later', text: 'later work' });
  const snapshot = controller.exportState();

  const failed = QueueController.fromState(snapshot);
  const summary = failed.restoreAfterRestart({ turnStatus: { [turnId]: 'failed' } });
  assert.equal(summary.failed, 1);
  assert.equal(summary.completed, 0);
  assert.equal(summary.stopped, 0);
  const t1 = failed.tasks.get('T1');
  assert.equal(t1.state, 'failed');
  assert.equal(t1.error, 'bunny_task_interrupted');
  assert.equal(t1.inputs[0].state, 'held');
  assert.equal(t1.currentRound, null);
  assert.equal(failed.tasks.get('T2').state, 'running');
  assert.equal(failed.events.filter((event) => event.type === 'round.started' && event.taskId === 'T1').length, 0);
  assert.equal(failed.events.filter((event) => event.type === 'task.ended' && event.recovered === true && event.taskId === 'T1').length, 1);

  const completed = QueueController.fromState(snapshot);
  const completedSummary = completed.restoreAfterRestart({ turnStatus: { [turnId]: 'completed' } });
  assert.equal(completedSummary.completed, 1);
  assert.equal(completed.tasks.get('T1').state, 'completed');
  assert.equal(completed.tasks.get('T1').inputs[0].state, 'pending');
  assert.equal(completed.tasks.get('T2').state, 'running');

  const aborted = QueueController.fromState(snapshot);
  const abortedSummary = aborted.restoreAfterRestart({ turnStatus: { [turnId]: 'aborted' } });
  assert.equal(abortedSummary.stopped, 1);
  assert.equal(aborted.tasks.get('T1').state, 'stopped');
  assert.equal(aborted.tasks.get('T1').error, null);
  assert.equal(aborted.tasks.get('T1').inputs[0].state, 'held');
});

test('restart recovery inserts read-only resume only under strict conditions', () => {
  const controller = new QueueController({ capacity: 1 });
  controller.addTask({ taskId: 'T' });
  controller.pump();
  const turnId = controller.tasks.get('T').currentRound.turnId;
  const snapshot = controller.exportState();

  const allowed = QueueController.fromState(snapshot);
  const summary = allowed.restoreAfterRestart({
    turnStatus: { [turnId]: 'failed' },
    resumeReadOnly: (taskId, id) => taskId === 'T' && id === turnId,
  });
  assert.equal(summary.resumed, 1);
  const resumeInputs = allowed.tasks.get('T').inputs.filter((input) => input.queueRequestId.startsWith('resume-read-'));
  assert.equal(resumeInputs.length, 1);
  assert.match(resumeInputs[0].content, /^\[系统恢复\]/);
  assert.equal(resumeInputs[0].requestRef, turnId);
  assert.equal(allowed.tasks.get('T').state, 'running');
  assert.equal(allowed.events.filter((event) => event.type === 'round.started').length, 1);

  const denied = QueueController.fromState(snapshot);
  const deniedSummary = denied.restoreAfterRestart({ turnStatus: { [turnId]: 'failed' }, resumeReadOnly: () => false });
  assert.equal(deniedSummary.resumed, 0);
  assert.equal(deniedSummary.failed, 1);
  assert.equal(denied.tasks.get('T').inputs.some((input) => input.queueRequestId.startsWith('resume-read-')), false);

  const withPending = QueueController.fromState(controller.exportState());
  withPending.tasks.get('T').inputs.push({
    inputId: 'in-manual', requestId: 'p', kind: 'append', content: 'pending', quote: null, file: null,
    extras: false, state: 'pending', queueRequestId: 'task-append-p', queueItemId: null,
  });
  const pendingSummary = withPending.restoreAfterRestart({
    turnStatus: { [turnId]: 'failed' }, resumeReadOnly: () => true,
  });
  assert.equal(pendingSummary.resumed, 0);
  assert.equal(pendingSummary.failed, 1);
  assert.equal(withPending.tasks.get('T').inputs.find((input) => input.inputId === 'in-manual').state, 'held');

  const extras = new QueueController({ capacity: 1 });
  extras.addTask({ taskId: 'T' });
  extras.pump();
  extras.finishRound('T');
  extras.append({ taskId: 'T', requestId: 'q', text: 'with file', file: { name: 'a.txt' } });
  const extrasTurn = extras.tasks.get('T').currentRound.turnId;
  const extrasRestored = QueueController.fromState(extras.exportState());
  const extrasSummary = extrasRestored.restoreAfterRestart({
    turnStatus: { [extrasTurn]: 'failed' }, resumeReadOnly: () => true,
  });
  assert.equal(extrasSummary.resumed, 0);
  assert.equal(extrasSummary.failed, 1);
  assert.equal(extrasRestored.tasks.get('T').inputs.some((input) => input.queueRequestId.startsWith('resume-read-')), false);
});

test('restart recovery handles waiting tasks by request availability', () => {
  const waiting = new QueueController({ capacity: 1 });
  waiting.addTask({ taskId: 'W' });
  waiting.pump();
  waiting.setWaiting('W', { kind: 'ask', requestId: 'req-w' });
  const pendingAsk = QueueController.fromState(waiting.exportState());
  const pendingSummary = pendingAsk.restoreAfterRestart({});
  assert.equal(pendingSummary.waiting, 1);
  assert.equal(pendingAsk.tasks.get('W').state, 'waiting_answer');
  assert.equal(pendingAsk.tasks.get('W').currentRound, null);

  const noRequest = QueueController.fromState(waiting.exportState());
  noRequest.tasks.get('W').request = null;
  noRequest.tasks.get('W').requestId = 'missing';
  const lostSummary = noRequest.restoreAfterRestart({});
  assert.equal(lostSummary.waiting, 0);
  assert.equal(lostSummary.failed, 1);
  assert.equal(noRequest.tasks.get('W').state, 'failed');
  assert.equal(noRequest.tasks.get('W').error, 'bunny_task_request_unavailable');

  waiting.append({ taskId: 'W', requestId: 'p', text: 'after answer' });
  const withPending = QueueController.fromState(waiting.exportState());
  const stillWaiting = withPending.restoreAfterRestart({});
  assert.equal(stillWaiting.waiting, 1);
  assert.equal(stillWaiting.failed, 0);
  assert.equal(withPending.tasks.get('W').state, 'waiting_answer');
  assert.equal(withPending.tasks.get('W').inputs[0].state, 'pending');

  const missingWithPending = QueueController.fromState(waiting.exportState());
  missingWithPending.tasks.get('W').request = null;
  missingWithPending.tasks.get('W').requestId = 'missing';
  const requeuedFromMissing = missingWithPending.restoreAfterRestart({});
  assert.equal(requeuedFromMissing.failed, 0);
  assert.equal(missingWithPending.tasks.get('W').state, 'running');

  const answered = QueueController.fromState(waiting.exportState());
  answered.tasks.get('W').request.status = 'answered';
  const answeredSummary = answered.restoreAfterRestart({});
  assert.equal(answeredSummary.failed, 0);
  assert.equal(answered.tasks.get('W').state, 'running');

  const permission = new QueueController({ capacity: 1 });
  permission.addTask({ taskId: 'P' });
  permission.pump();
  permission.setWaiting('P', { kind: 'permission', requestId: 'perm-1' });
  permission.append({ taskId: 'P', requestId: 'x', text: 'waiting input' });
  const expired = QueueController.fromState(permission.exportState());
  expired.tasks.get('P').request.status = 'expired';
  const expiredSummary = expired.restoreAfterRestart({});
  assert.equal(expiredSummary.failed, 1);
  assert.equal(expired.tasks.get('P').state, 'failed');
  assert.equal(expired.tasks.get('P').error, 'permission_expired');
  assert.equal(expired.tasks.get('P').inputs[0].state, 'held');
});

test('restart recovery preserves cancelled tasks and starts queued work after freeing slot', () => {
  const controller = new QueueController({ capacity: 1 });
  controller.addTask({ taskId: 'A', orderMs: 1 });
  controller.addTask({ taskId: 'B', orderMs: 2 });
  controller.addTask({ taskId: 'C', orderMs: 3 });
  controller.pump();
  const turnId = controller.tasks.get('A').currentRound.turnId;
  controller.cancelTask('C');
  const restored = QueueController.fromState(controller.exportState());
  const summary = restored.restoreAfterRestart({ turnStatus: { [turnId]: 'completed' } });
  assert.equal(summary.completed, 1);
  assert.equal(restored.tasks.get('A').state, 'completed');
  assert.equal(restored.tasks.get('B').state, 'running');
  assert.equal(restored.tasks.get('C').state, 'cancelled');
  assert.equal(restored.tasks.get('C').currentRound, null);
});

test('report recovery never reruns; queue pause and late-result rules', () => {
  assert.deepEqual(reportRoundAfterRestart('completed'), { state: 'completed', rerun: false });
  assert.deepEqual(reportRoundAfterRestart('aborted'), { state: 'failed', rerun: false });
  assert.deepEqual(reportRoundAfterRestart(undefined), { state: 'failed', rerun: false });

  assert.equal(shouldPauseQueueOnAbort('user_stop'), true);
  assert.equal(shouldPauseQueueOnAbort('session_leave'), true);
  assert.equal(shouldPauseQueueOnAbort('agent_interrupt'), false);
  assert.equal(shouldPauseQueueOnAbort('thread-goal-paused'), false);
  assert.equal(shouldPauseQueueOnAbort('other'), false);

  assert.deepEqual(handleLateTaskResult({ state: 'cancelled' }), { recorded: true, wakeMain: true, reopened: false });
  assert.deepEqual(handleLateTaskResult({ state: 'cancelled' }, { reviewPassed: true }), { recorded: true, wakeMain: true, reopened: true });
  assert.deepEqual(handleLateTaskResult({ state: 'completed' }, { reviewPassed: true }), { recorded: true, wakeMain: true, reopened: true });
  assert.deepEqual(handleLateTaskResult({ state: 'running' }, { reviewPassed: true }), { recorded: true, wakeMain: true, reopened: false });
});
