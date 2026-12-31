// SPDX-License-Identifier: AGPL-3.0-only
// Independent V20.1 Node state-machine tests against the real bunny-skydive.mjs.
// Synthetic data only: no real account, device, network or paid service.
import test from 'node:test';
import assert from 'node:assert/strict';
import {APP, APP2, OBSERVE, PLAN, say, emitTool, fixture, completeSyntheticTask} from './helpers.mjs';

test('completed task returns from blocked app to idle without stale goal or approval', async (t) => {
  const f = fixture({answer: (n, emit) => n === 1 ? emitTool(emit) : emit(say('synthetic done'))});
  t.after(() => f.close());
  const {done} = await completeSyntheticTask(f);
  assert.equal(done.phase, 'completed');
  assert.equal(done.taskState, 'completed');
  assert.equal(done.approval, undefined);
  const requestsAfterTask = f.requests.length;
  assert.ok(requestsAfterTask >= 2, 'completed task made model requests');

  const paused = await f.pause('stopped');
  assert.equal(paused.phase, 'paused');
  assert.equal(paused.approval, undefined);
  const back = {app: APP, targetId: 'qa:return', pageId: 'page-return'};
  const afterForeground = await f.foreground(back);
  assert.equal(afterForeground.phase, 'paused');
  assert.equal(afterForeground.approval, undefined);
  assert.equal(f.requests.length, requestsAfterTask);

  const resumed = await f.resume(f.nextOrder(), back);
  assert.equal(resumed.phase, 'ready');
  assert.equal(resumed.taskState, 'idle');
  assert.equal(resumed.approval, undefined);
  assert.equal(resumed.accepted, true);
  assert.equal(resumed.pending ?? false, false);
  assert.equal(f.requests.length, requestsAfterTask, 'idle return must not call the model');
});

test('idle allowed-app switch after completion invents no stale observation offer', async (t) => {
  const f = fixture({answer: (n, emit) => n === 1 ? emitTool(emit) : emit(say('synthetic done'))});
  t.after(() => f.close());
  const {done} = await completeSyntheticTask(f);
  assert.equal(done.phase, 'completed');
  const requests = f.requests.length;
  const switched = await f.foreground({app: APP, targetId: 'qa:second-page', pageId: 'page-2'});
  assert.equal(switched.approval, undefined);
  assert.equal(switched.pending ?? false, false);
  assert.notEqual(switched.taskState, 'approval');
  assert.equal(f.requests.length, requests, 'app switch must not call the model');
});

test('completed task does not revive: next input resets history and starts a new run', async (t) => {
  let calls = 0;
  const f = fixture({
    answer: (n, emit) => {
      calls++;
      if (n === 1) return emitTool(emit);
      if (n === 2) return emit(say('synthetic old done'));
      if (n === 3) return emitTool(emit);
      return emit(say('synthetic new done'));
    },
  });
  t.after(() => f.close());
  const {done} = await completeSyntheticTask(f, 'synthetic old goal unique text');
  assert.equal(done.taskState, 'completed');
  const oldRun = done.runId;
  const requestsAfterOld = f.requests.length;
  assert.equal(requestsAfterOld, 2);

  const accepted = await f.input(f.nextOrder(), 'synthetic new goal unique text', {commandId: 'qa-cmd-new'});
  assert.equal(accepted.accepted, true, 'new input must be accepted in the same session');
  assert.equal(accepted.commandId, 'qa-cmd-new');
  assert.notEqual(accepted.taskState, 'unknown');
  const pending = await f.waitFor((s) => !!s.approval);
  assert.equal(f.requests.length, requestsAfterOld + 1, 'new input makes exactly one new model request');
  assert.equal(calls, 3);
  const prompt = f.prompts.at(-1);
  assert.equal(prompt.latest, 'synthetic new goal unique text');
  assert.equal(prompt.turns.length, 0, 'previous completed task history must be retired');
  assert.ok(!JSON.stringify(prompt).includes('synthetic old goal unique text'));
  assert.ok(!JSON.stringify(f.requests.at(-1)).includes('synthetic old goal unique text'));

  await f.commit('stopped');
  const finished = await f.waitFor((s) => s.phase === 'completed' && !s.pending);
  assert.equal(finished.taskState, 'completed');
  assert.notEqual(finished.runId, oldRun, 'new task receives its own run fence');
  assert.equal(f.requests.length, requestsAfterOld + 2);
  assert.equal(pending.approval.targetId, 'qa:1');
});

test('pause during an attempted step stays unknown and refuses continue without replay', async (t) => {
  const gate = Promise.withResolvers();
  const f = fixture({
    answer: (n, emit) => n === 1 ? emitTool(emit) : emit(say('synthetic done')),
    step: async () => { await gate.promise; throw new Error('synthetic_step_in_flight'); },
  });
  t.after(() => { gate.resolve(); f.close(); });
  await f.open();
  await f.input(f.nextOrder(), 'synthetic in-flight task', {commandId: 'qa-cmd-inflight'});
  await f.waitFor((s) => !!s.approval);
  await f.commit('stopped');
  for (let i = 0; i < 200 && f.steps.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(f.steps.length, 1, 'synthetic step must be in flight');

  const paused = await f.pause('stopped');
  assert.equal(paused.phase, 'stopping');
  gate.resolve();
  const settled = await f.waitFor((s) => s.phase === 'paused' && !s.pending);
  assert.equal(settled.phase, 'paused');
  assert.equal(settled.taskState, 'unknown');
  assert.equal(settled.unknown, 1, 'unknown step receipt recorded');
  assert.equal(settled.issue, 'phone_outcome_unknown');

  const back = {app: APP, targetId: 'qa:return', pageId: 'page-return'};
  const afterForeground = await f.foreground(back);
  assert.equal(afterForeground.taskState, 'unknown');
  const requestsBeforeResume = f.requests.length;
  const resumed = await f.resume(f.nextOrder(), back);
  assert.equal(resumed.accepted, false);
  assert.equal(resumed.rejection, 'phone_outcome_unknown');
  assert.equal(resumed.taskState, 'unknown');
  assert.equal(resumed.phase, 'takeover');
  assert.equal(f.requests.length, requestsBeforeResume, 'refused resume makes no new model request');

  const retried = await f.input(f.nextOrder(), 'synthetic retry text', {commandId: 'qa-cmd-retry'});
  assert.equal(retried.accepted, false);
  assert.equal(retried.rejection, 'phone_outcome_unknown');
  assert.equal(f.requests.length, requestsBeforeResume, 'unknown outcome must not launch another plan');
});

test('protocol 2 target mismatch stays in band; legacy protocol still closes', async (t) => {
  const f = fixture({answer: (n, emit) => emit(say('synthetic ready'))});
  t.after(() => f.close());
  const start = await f.open();
  const first = await f.input(f.nextOrder(), 'synthetic first message on A', {commandId: 'qa-cmd-a'});
  assert.equal(first.accepted, true);
  await f.waitFor((s) => s.phase === 'ready' && !s.pending);
  const mismatched = await f.input(f.nextOrder(), 'synthetic mismatched input', {
    targetId: 'qa:2', app: APP2, pageId: 'page-2', commandId: 'qa-cmd-b',
  });
  assert.equal(mismatched.accepted, false);
  assert.equal(mismatched.rejection, 'target_required');
  assert.equal(mismatched.sessionId, start.sessionId);
  assert.equal(f.ctrl.busy(), true, 'protocol 2 refusal must keep the session');
  const alive = await f.watch();
  assert.equal(alive.sessionId, start.sessionId);

  await assert.rejects(
    () => f.send('input', {
      protocol: 1, order: f.nextOrder(), text: 'synthetic legacy mismatch',
      targetId: 'qa:2', app: APP2, pageId: 'page-2', commandId: 'qa-cmd-legacy',
    }),
    /target_required/,
  );
  assert.equal(f.ctrl.busy(), false, 'legacy mismatch closes the session');
  const closed = await f.watch();
  assert.equal(closed.closed, true);
});

test('editing invalidation cannot authorize old target; duplicate and stale receipts are refused', async (t) => {
  const f = fixture({answer: (n, emit) => n === 1 ? emitTool(emit) : emit(say('synthetic done'))});
  t.after(() => f.close());
  const {done} = await completeSyntheticTask(f);
  assert.equal(done.taskState, 'completed');
  const requests = f.requests.length;

  const invalid = await f.send('foreground', {
    invalidateOnly: true, navigation: true, app: '', pageId: '', targetId: '',
  });
  assert.equal(invalid.accepted, false);
  assert.equal(invalid.rejection, 'target_required');
  assert.equal(f.ctrl.busy(), true);

  const invalidGood = await f.send('foreground', {
    invalidateOnly: true, navigation: true, app: '', pageId: '', targetId: 'qa:2',
  });
  assert.equal(invalidGood.approval, undefined);
  assert.equal(f.requests.length, requests);

  const oldTarget = await f.input(f.nextOrder(), 'synthetic after invalidation', {commandId: 'qa-cmd-old-target'});
  assert.equal(oldTarget.accepted, false);
  assert.equal(oldTarget.rejection, 'target_required');
  assert.equal(f.requests.length, requests);

  const switched = await f.foreground({app: APP2, targetId: 'qa:2', pageId: 'page-2'}, {beforeInput: true});
  assert.equal(switched.approval, undefined, 'beforeInput sync must not create an observation offer');
  assert.equal(switched.pending ?? false, false);
  assert.equal(f.requests.length, requests);

  const onB = await f.input(f.nextOrder(), 'synthetic draft on B', {commandId: 'qa-cmd-b-1'});
  assert.equal(onB.accepted, true);
  assert.equal(onB.commandId, 'qa-cmd-b-1');
  assert.ok(onB.approval, 'ordinary input after cross-app switch asks to observe the new page');
  assert.equal(onB.approval.read, true);
  assert.equal(onB.approval.targetId, 'qa:2');
  assert.equal(f.requests.length, requests, 'observation offer does not call the model before approval');

  const duplicate = await f.input(f.nextOrder(), 'synthetic duplicate command', {commandId: 'qa-cmd-b-1'});
  assert.equal(duplicate.accepted, false);
  assert.equal(duplicate.rejection, 'expired');
  assert.equal(f.requests.length, requests);
});

test('cancel is terminal for continue, and pause without attempted work resumes idle safely', async (t) => {
  const f = fixture({answer: (n, emit) => n === 1 ? emitTool(emit) : emit(say('synthetic done'))});
  t.after(() => f.close());
  await f.open();
  await f.input(f.nextOrder(), 'synthetic pending task', {commandId: 'qa-cmd-pending'});
  await f.waitFor((s) => !!s.approval);
  const requests = f.requests.length;
  const cancelled = await f.cancel('stopped');
  assert.equal(cancelled.taskState, 'cancelled');
  assert.equal(cancelled.approval, undefined);
  const resumed = await f.resume(f.nextOrder(), {app: APP, targetId: 'qa:1', pageId: 'page-1'});
  assert.equal(resumed.accepted, false);
  assert.equal(resumed.rejection, 'expired');
  assert.equal(resumed.taskState, 'cancelled');
  assert.equal(f.requests.length, requests);
});

test('pause with only a pending offer resumes to ready without resurrecting the cancelled offer', async (t) => {
  const f = fixture({answer: (n, emit) => n === 1 ? emitTool(emit) : emit(say('synthetic done'))});
  t.after(() => f.close());
  await f.open();
  await f.input(f.nextOrder(), 'synthetic pending task', {commandId: 'qa-cmd-pending'});
  await f.waitFor((s) => !!s.approval);
  const requests = f.requests.length;
  const paused = await f.pause('stopped');
  assert.equal(paused.phase, 'paused');
  assert.equal(paused.approval, undefined);
  const resumed = await f.resume(f.nextOrder(), {app: APP, targetId: 'qa:1', pageId: 'page-1'});
  assert.equal(resumed.accepted, true);
  assert.equal(resumed.phase, 'ready');
  assert.equal(resumed.taskState, 'idle');
  assert.equal(resumed.approval, undefined);
  assert.equal(f.requests.length, requests);
});
