// SPDX-License-Identifier: AGPL-3.0-only
// Independent Node-level acceptance: full-duplex switching, unknown results and reconnect.
import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {APP, OTHER, THIRD, TAP, duplexWorld} from './duplex-fixtures.mjs';

test('switch_app is exclusive, consumes observation, keeps task and retires old target', async () => {
  const w = await duplexWorld({
    execute: async (cmd, proof) => {
      if (cmd.op === 'switch_app') {
        w.frame.app = cmd.params.target;
        w.frame.foreground = cmd.params.target;
        w.frame.targetId = 'other:1';
        w.frame.pageId = 'op1';
        w.frame.version = 1;
      }
      return {ok: true};
    },
  }).start();
  await w.remember('full duplex goal', 'retain instruction', 'no secrets');
  let obs = await w.observe();
  assert.equal(obs.ok, true);
  assert.equal(obs.app, APP);
  // multi-step batch containing switch_app is invalid; no approval/execution
  const bad = await w.batch([
    {op: 'switch_app', target: OTHER}, TAP,
  ], obs.observation);
  assert.equal(bad.error, 'invalid');
  assert.equal(w.calls.approve.length, 0);
  assert.equal(w.calls.execute.length, 0);
  // fresh observe because the invalid dispatch consumed the previous view
  obs = await w.observe();
  const switched = await w.batch([{op: 'switch_app', target: OTHER}], obs.observation);
  assert.deepEqual({ok: switched.ok, completed: switched.completed}, {ok: true, completed: 1});
  assert.equal(w.calls.approve.length, 1);
  assert.equal(w.calls.execute.length, 1);
  const st = w.status();
  assert.equal(st.app, OTHER);
  assert.equal(st.previousApp, APP);
  assert.equal(st.goal, 'full duplex goal');
  assert.equal(st.instructions[0], 'retain instruction');
  assert.equal(st.constraints, 'no secrets');
  assert.equal(st.completed, 1);
  assert.equal(st.last.ok, true);
  assert.equal(st.recent.at(-1).op, 'switch_app');
  assert.equal(st.recent.at(-1).destination, OTHER);
  // old observation is single-use; next batch requires fresh observation
  const replay = await w.batch([TAP], obs.observation);
  assert.equal(replay.error, 'observe_first');
  assert.equal(w.calls.execute.length, 1);
  // fresh observation shows new frame; return uses new targetId and old is retired
  const fresh = await w.observe();
  assert.equal(fresh.ok, true);
  assert.equal(fresh.app, OTHER);
  assert.equal(fresh.previousApp, APP);
  assert.equal(fresh.observation === obs.observation, false);
  // retired old target id cannot come back through screen()
  w.frame.app = APP; w.frame.foreground = APP; w.frame.targetId = 'main:1'; w.frame.pageId = 'p1';
  assert.equal((await w.observe()).error, 'target_required');
  await w.remember('', 'retain instruction');
  w.close();
});

test('denial/stale/unknown execution outcomes: no replay, unknown requires local confirmation', async () => {
  let approved = false;
  let outcome = {ok: false, error: 'denied'};
  const w = await duplexWorld({
    approve: () => approved,
    execute: async () => outcome,
  }).start();
  let obs = await w.observe();
  let r = await w.batch([TAP], obs.observation);
  assert.equal(r.error, 'denied');
  assert.equal(w.calls.execute.length, 0);
  assert.equal(w.status().confirmation, false);
  // known stale failure does not latch confirmation
  approved = true; outcome = {ok: false, error: 'stale'};
  obs = await w.observe();
  r = await w.batch([TAP], obs.observation);
  assert.equal(r.error, 'stale');
  assert.equal(r.completed, 0);
  assert.equal(w.status().confirmation, false);
  assert.equal(w.status().unknown, null);
  assert.equal(w.calls.execute.length, 1);
  // unknown failure latches confirmation with attempted command; no replay
  outcome = {ok: false, error: 'network_glitch'};
  obs = await w.observe();
  const attemptId = 'unknown-1';
  r = await w.tool('mobile_batch', {run: w.scope().runId, observation: obs.observation, steps: [TAP]}, attemptId);
  assert.equal(r.ok, false);
  assert.equal(r.error, 'outcome_unknown');
  assert.equal(r.completed, 0);
  assert.equal(r.failedAt, 1);
  const st = w.status();
  assert.equal(st.confirmation, true);
  assert.deepEqual(st.unknown, {index: 1, op: 'tap', app: APP});
  assert.equal(w.calls.execute.length, 2);
  // while unconfirmed, actions are refused even with a fresh observation
  obs = await w.observe();
  const blocked = await w.batch([TAP], obs.observation);
  assert.equal(blocked.error, 'confirmation_required');
  assert.equal(w.calls.execute.length, 2);
  // local confirmation rejects stale/wrong observation, accepts fresh same-frame
  assert.equal(await w.confirm('not-the-observation'), false);
  assert.equal(await w.confirm(obs.observation), true);
  assert.equal(w.status().confirmation, false);
  assert.equal(w.status().unknown, null);
  // once confirmed, the fresh observation can drive a new batch
  outcome = {ok: true};
  const after = await w.batch([TAP], obs.observation);
  assert.equal(after.ok, true);
  assert.equal(after.completed, 1);
  assert.equal(w.calls.execute.length, 3);
  w.close();
});

test('observation TTL, mid-batch expiry, slow approval and failed control leave task intact', async () => {
  let advanceOnExecute = 0;
  let approveGate;
  let gate = null;
  const w = await duplexWorld({
    execute: async () => {
      if (advanceOnExecute) w.advance(advanceOnExecute);
      return {ok: true};
    },
  }).start();
  await w.remember('ttl goal');
  let obs = await w.observe();
  w.advance(30001);
  const expired = await w.batch([TAP], obs.observation);
  assert.equal(expired.error, 'observe_first');
  assert.equal(w.calls.approve.length, 0);
  // mid-batch view expiry after first step
  w.advance(-30001);
  obs = await w.observe();
  advanceOnExecute = 30001;
  const partial = await w.batch([TAP, {op: 'tap', target: 'Beta'}], obs.observation);
  assert.equal(partial.ok, false);
  assert.equal(partial.completed, 1);
  assert.equal(partial.failedAt, 2);
  assert.equal(partial.error, 'screen_changed_or_expired');
  assert.equal(w.calls.execute.length, 1);
  advanceOnExecute = 0;
  // slow approval that resolves after view expiry must not execute
  const slow = await duplexWorld({
    approve: async () => {
      w2.advance(30001);
      return true;
    },
  }).start();
  const w2 = slow;
  let o2 = await slow.observe();
  const expiredApprove = await slow.batch([TAP], o2.observation);
  assert.equal(expiredApprove.error, 'screen_changed_or_expired');
  assert.equal(slow.calls.execute.length, 0);
  // active batch is not interrupted by a denied control approval
  const gatePromise = Promise.withResolvers();
  const controlWorld = await duplexWorld({
    approve: async req => !req.action,
    execute: async (cmd, proof) => {
      await gatePromise.promise;
      return {ok: true};
    },
  }).start();
  await controlWorld.remember('control goal');
  const co = await controlWorld.observe();
  const working = controlWorld.batch([TAP], co.observation);
  await tick();
  const denied = await controlWorld.control('pause');
  assert.equal(denied.ok, false);
  assert.equal(controlWorld.calls.handoff.length, 0);
  assert.equal(controlWorld.status().paused, false);
  gatePromise.resolve();
  const done = await working;
  assert.equal(done.ok, true);
  assert.equal(done.completed, 1);
  w.close(); slow.close(); controlWorld.close();
});

test('pause during switch waits for receipt, keeps unknown result and stop_unknown latches confirmation', async () => {
  // A. Switch receipt arrives successfully after pause requested: receipt is
  // recorded, old run sealed, new paused run created after handoff.
  const gateA = Promise.withResolvers();
  const w = await duplexWorld({
    execute: async cmd => {
      if (cmd.op === 'switch_app') {
        await gateA.promise;
        w.frame.app = OTHER; w.frame.foreground = OTHER;
        w.frame.targetId = 'other:1'; w.frame.pageId = 'op1';
      }
      return {ok: true};
    },
  }).start();
  await w.remember('switch during pause');
  let obs = await w.observe();
  const oldScope = w.scope();
  const switching = w.batch([{op: 'switch_app', target: OTHER}], obs.observation);
  await tick();
  assert.equal(w.calls.execute.length, 1);
  const pausing = w.control('pause');
  await tick();
  assert.equal(w.calls.handoff.length, 0, 'handoff waits for the in-flight receipt');
  assert.equal(w.status().paused, false);
  gateA.resolve();
  const switchResult = await switching;
  assert.equal(switchResult.ok, true);
  assert.equal(switchResult.completed, 1);
  const paused = await pausing;
  assert.equal(paused.ok, true);
  assert.equal(paused.paused, true);
  assert.equal(w.calls.handoff.length, 1);
  assert.equal(w.status().app, OTHER, 'confirmed switch receipt recorded');
  assert.equal(w.status().previousApp, APP);
  assert.equal(w.status().paused, true);
  assert.notEqual(w.status().run, oldScope.runId);
  const late = await w.tool('update_task_memory', {run: oldScope.runId, result: 'late', pending: ''}, 'old-run');
  assert.deepEqual(late, {ok: false, error: 'stale_run'}, 'old run cannot mutate new task');
  assert.equal(w.status().result, '');
  w.close();

  // B. Switch returns ok:true but screen did not change: outcome_unknown and
  // confirmation latch survive the pause handoff; nothing is marked completed.
  const gateB = Promise.withResolvers();
  const b = await duplexWorld({
    execute: async () => { await gateB.promise; return {ok: true}; },
  }).start();
  await b.remember('unconfirmed switch');
  obs = await b.observe();
  const switchingB = b.batch([{op: 'switch_app', target: OTHER}], obs.observation);
  await tick();
  const pausingB = b.control('pause');
  await tick();
  assert.equal(b.calls.handoff.length, 0);
  gateB.resolve();
  const switchB = await switchingB;
  assert.equal(switchB.ok, false);
  assert.equal(switchB.error, 'outcome_unknown');
  const pausedB = await pausingB;
  assert.equal(pausedB.ok, true);
  assert.equal(pausedB.paused, true);
  assert.equal(pausedB.confirmation, true);
  const stB = b.status();
  assert.equal(stB.app, APP, 'unconfirmed switch never recorded as success');
  assert.equal(stB.previousApp, undefined);
  assert.equal(stB.completed, 0);
  assert.equal(stB.confirmation, true);
  assert.deepEqual(stB.unknown, {index: 1, op: 'switch_app', app: APP, destination: OTHER});
  b.close();

  // C. Handoff stop result unknown: confirmation latches, run unchanged, and
  // resume is refused until fresh observation + confirm.
  let handoffResult = 'unknown';
  const u = await duplexWorld({handoff: async () => handoffResult}).start();
  await u.remember('unknown handoff');
  const before = u.scope();
  const res = await u.control('pause');
  assert.equal(res.ok, false);
  assert.equal(res.error, 'stop_unknown');
  assert.equal(u.status().confirmation, true);
  assert.equal(u.status().run, before.runId);
  assert.equal(u.status().paused, false);
  const blockedResume = await u.control('resume');
  assert.equal(blockedResume.ok, false);
  const o = await u.observe();
  assert.equal(await u.confirm(o.observation), true);
  assert.equal(u.status().confirmation, false);
  handoffResult = 'stopped';
  const pausedAgain = await u.control('pause');
  assert.equal(pausedAgain.ok, true);
  assert.equal(pausedAgain.paused, true);
  u.close();
});

test('recoverable disconnect reconnects at most twice with unknown mapping and no replay', async () => {
  let stopMode = 'stopped';
  let observeMode = 'ok';
  const gate = Promise.withResolvers();
  const w = await duplexWorld({
    stop: async () => stopMode,
    observe: async () => {
      if (observeMode === 'throw') throw Error('unavailable');
      if (observeMode === 'empty') return '';
      return 'recovered screen';
    },
    approve: () => true,
    execute: async (cmd, proof) => {
      await new Promise((resolve, reject) => {
        proof.signal.addEventListener('abort', () => reject(Error('aborted')), {once: true});
        gate.promise.then(() => resolve({ok: true}));
      });
      return {ok: true};
    },
  }).start();
  await w.remember('reconnect goal', 'hold', 'safe');
  let oldObs = await w.observe();
  const oldSession = w.scope();
  const oldFrame = {...w.frame};
  const working = w.batch([TAP], oldObs.observation);
  await tick();
  assert.equal(w.calls.execute.length, 1);
  // recoverable disconnect while a step is in flight
  await w.event(oldSession, {type: 'session.closed', reason: 'timeout'});
  let st = w.status();
  assert.equal(st.phase, 'ready');
  assert.equal(st.reconnects, 1);
  assert.equal(st.confirmation, true);
  assert.deepEqual(st.unknown, {index: 1, op: 'tap', app: APP});
  assert.equal(st.last.completed, 0);
  assert.equal(st.last.failedAt, 1);
  assert.equal(st.last.error, 'disconnected');
  assert.equal(st.goal, 'reconnect goal');
  assert.equal(st.instructions[0], 'hold');
  assert.equal(st.constraints, 'safe');
  assert.equal(w.calls.open.length, 2);
  assert.equal(w.calls.stop.length, 1);
  assert.equal(w.calls.stop[0].reason, 'timeout');
  assert.ok(w.calls.open[1].init.payload.system.segments.some(s => s.text.includes('reconnect goal')));
  const recoverySend = w.calls.send.find(c => c.msg.type === 'input.standalone_event' &&
    String(c.msg.content).includes('"observed"'));
  assert.ok(recoverySend, 'recovery observation notification sent');
  assert.ok(String(recoverySend.msg.content).includes('"confirmation":true'));
  // old frame observation is refused while confirmation latched
  const refused = await w.batch([TAP], oldObs.observation);
  assert.equal(refused.error, 'confirmation_required');
  // late result from the aborted execution cannot mutate state or send tool result
  gate.resolve();
  await working;
  await tick();
  assert.equal(w.calls.execute.length, 1, 'no replay of in-flight step');
  assert.equal(w.status().completed, 0);
  // fresh observe + confirm clears latch; old observation id never works
  assert.equal(await w.confirm('stale'), false);
  const o2 = await w.observe();
  assert.equal(await w.confirm(o2.observation), true);
  const oldAfter = await w.batch([TAP], oldObs.observation);
  assert.equal(oldAfter.error, 'observe_first');
  // recovery observe saw app APP (target memory.app undefined initially? memory.app set by first observe)
  assert.equal(w.status().confirmation, false);
  // second reconnect allowed, third closes
  await w.event(w.scope(), {type: 'session.closed', reason: 'network_lost'});
  assert.equal(w.status().reconnects, 2);
  assert.equal(w.status().phase, 'ready');
  await w.event(w.scope(), {type: 'session.closed', reason: 'context_exhausted'});
  assert.equal(w.status().phase, 'closed');
  assert.equal(w.calls.open.length, 3);
  w.close();

  // non-recoverable reason closes immediately without stop handshake
  const n = await duplexWorld().start();
  await n.remember('non recoverable');
  await n.event(n.scope(), {type: 'session.closed', reason: 'capture_denied'});
  assert.equal(n.status().phase, 'closed');
  assert.equal(n.calls.open.length, 1);
  n.close();

  // stop handshake failure -> stop_unknown, no reconnect
  const s = await duplexWorld({stop: async () => 'unknown'}).start();
  await s.remember('stop unknown');
  await s.event(s.scope(), {type: 'session.closed', reason: 'timeout'});
  assert.equal(s.status().phase, 'closed');
  assert.equal(s.calls.open.length, 1);
  assert.equal(s.calls.stop.length, 2, 'fallback stop after stop_unknown handshake');
  assert.deepEqual(s.calls.stop.map(x => x.reason), ['timeout', 'stop_unknown']);
  s.close();

  // recovery observe mismatch latches confirmation even with a goal
  let frameApp = APP;
  const m = await duplexWorld({
    observe: async () => 'recovered',
  }).start();
  await m.remember('mismatch goal');
  await m.observe();
  m.frame.app = OTHER; m.frame.foreground = OTHER; m.frame.targetId = 'other:x'; m.frame.pageId = 'px';
  await m.event(m.scope(), {type: 'session.closed', reason: 'timeout'});
  assert.equal(m.status().phase, 'ready');
  assert.equal(m.status().confirmation, true);
  assert.equal(m.status().app, APP, 'unconfirmed switch is not recorded as success');
  m.close();

  // paused with no goal does not reconnect
  const p = await duplexWorld().start();
  await p.control('pause');
  assert.equal(p.status().paused, true);
  await p.event(p.scope(), {type: 'session.closed', reason: 'timeout'});
  assert.equal(p.status().phase, 'closed');
  assert.equal(p.calls.open.length, 1);
  p.close();
});
