// SPDX-License-Identifier: AGPL-3.0-only
// RED 1: an idle overlay after a completed task must return from a blocked app
// without resurrecting the previous task. Current Node state keeps w.goal/w.runId.
import test from 'node:test';
import assert from 'node:assert/strict';
import {APP, say, emitTool, fixture} from './helpers.mjs';

test('RED: idle return after completed task replays stale goal', async (t) => {
  const f = fixture({
    answer: (n, emit) => n === 1 ? emitTool(emit) : emit(say('synthetic done')),
  });
  t.after(() => f.close());
  await f.open();
  const order1 = f.nextOrder();
  await f.input(order1, 'synthetic completed task');
  await f.waitFor((s) => !!s.approval);
  await f.commit('stopped');
  const done = await f.waitFor((s) => s.phase === 'completed' && !s.pending);
  const requestsAfterTask = f.requests.length;
  assert.equal(done.phase, 'completed');
  assert.ok(requestsAfterTask >= 2, 'completed task made model requests');

  // Enter a blocked/protected app: Android pauses; user returns to allowed app and taps Continue.
  const paused = await f.pause('stopped');
  assert.equal(paused.phase, 'paused');
  const back = {app: APP, targetId: 'qa:return', pageId: 'page-return'};
  const afterForeground = await f.foreground(back);
  assert.equal(afterForeground.phase, 'paused');
  const resumed = await f.resume(f.nextOrder(), back);
  const facts = {
    phase: resumed.phase,
    hasApproval: resumed.approval !== undefined,
    approvalQuestion: resumed.approval?.question ?? null,
    approvalTargetId: resumed.approval?.targetId ?? null,
    pending: resumed.pending ?? false,
    modelRequestsAfterResume: f.requests.length - requestsAfterTask,
  };

  // Desired contract: idle overlay resumes to ready with no stale offer/model call.
  assert.deepEqual(
    {
      phase: facts.phase,
      hasApproval: facts.hasApproval,
      pending: facts.pending,
      modelRequestsAfterResume: facts.modelRequestsAfterResume,
    },
    {phase: 'ready', hasApproval: false, pending: false, modelRequestsAfterResume: 0},
    'idle resume after completed task must return to ready without stale offer: ' + JSON.stringify(facts),
  );
});

test('RED: idle allowed-app switch after completed task invents a stale observation offer', async (t) => {
  const f = fixture({
    answer: (n, emit) => n === 1 ? emitTool(emit) : emit(say('synthetic done')),
  });
  t.after(() => f.close());
  await f.open();
  await f.input(f.nextOrder(), 'synthetic completed task');
  await f.waitFor((s) => !!s.approval);
  await f.commit('stopped');
  const done = await f.waitFor((s) => s.phase === 'completed' && !s.pending);
  assert.equal(done.phase, 'completed');
  const requests = f.requests.length;
  await f.foreground({app: APP, targetId: 'qa:second-page', pageId: 'page-2'});
  const switched = await f.watch();
  assert.equal(switched.approval, undefined, 'completed idle task must not ask to observe its old goal on app switch');
  assert.equal(f.requests.length, requests, 'app switch must not call the model');
});
