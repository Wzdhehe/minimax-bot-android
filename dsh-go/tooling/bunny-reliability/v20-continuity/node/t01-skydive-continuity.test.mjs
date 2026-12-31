// SPDX-License-Identifier: AGPL-3.0-only
// Independent Node-level acceptance: ordinary Skydive switching continuity.
import test from 'node:test';
import assert from 'node:assert/strict';
import {APP, OTHER, THIRD, MODEL, skydiveWorld, say, tool, tick} from './fixtures.mjs';

const actTap = {app: APP, mode: 'act', steps: [{op: 'tap', target: 'Alpha'}]};
const switchTo = target => ({__switch: true, target});
const actTapOn = target => ({app: APP, mode: 'act', steps: [{op: 'tap', target}]});

// Establish a non-empty runId via one completed action, then let later model
// turns perform scripted switch_app calls. All client.stream traffic is synthetic.
async function taskWorld(script, opts = {}) {
  const w = skydiveWorld({
    ...opts,
    answer(n, emit, signal) {
      const step = script[n - 1];
      if (typeof step === 'function') return step(n, emit, signal, w);
      if (step?.__switch) return tool(emit, 'switch_app', {target: step.target});
      if (step?.__say) return say(emit, step.__say);
      if (step) return tool(emit, 'phone_flow', step);
      return say(emit, 'done');
    },
  });
  const first = await w.send('open');
  assert.equal(first.sessionId.length > 0, true);
  await w.input('keep this goal', {navigation: true});
  const offer = await w.read();
  assert.ok(offer.approval, 'first action approval expected');
  return w;
}

async function waitApproval(w, predicate, tries = 30) {
  let s = await w.read();
  for (let i = 0; i < tries; i++) {
    if (predicate(s)) return s;
    await tick();
    s = await w.read();
  }
  return s;
}

test('first switch: execution lock, task preserved, fresh observation, return uses new identity', async () => {
  const w = await taskWorld([
    actTap,
    switchTo(OTHER),
    switchTo(APP),
    {__say: 'complete'},
  ]);
  // complete the first act so runId exists
  await w.commit();
  let state = await waitApproval(w, s => s.approval?.destination === OTHER);
  assert.equal(state.approval?.destination, OTHER);
  assert.ok(state.runId, 'runId retained for task');
  const runId = state.runId;
  const sourceFrame = {...w.frame};
  const command = state.approval.commandId;

  const check = await w.send('check', {...sourceFrame, commandId: command});
  assert.equal(check.admitted, true);
  const second = await w.send('check', {...sourceFrame, commandId: command});
  assert.equal(second.admitted, false, 'check is single-use');

  const arrival = {app: OTHER, foreground: OTHER, targetId: 'other:1', pageId: 'other-p1'};
  state = await w.send('commit', {...sourceFrame, commandId: command, status: 'stopped', arrival});
  assert.equal(state.runId, runId, 'valid task run preserved across switch');
  assert.equal(state.approval?.read, true, 'switch requires a fresh observation approval');
  assert.equal(state.approval?.targetId, 'other:1');
  assert.equal(state.approval?.pageId, 'other-p1');
  // The caller now operates on the new frame.
  w.frame = {app: OTHER, targetId: 'other:1', pageId: 'other-p1'};
  // Old approval/commit must be dead.
  const oldCheck = await w.send('check', {...sourceFrame, commandId: command});
  assert.equal(oldCheck.admitted, false);
  await assert.rejects(w.send('commit', {...sourceFrame, commandId: command, status: 'stopped', arrival}));

  // Approve the observe -> follow planning must keep goal and use previousApp.
  const observe = await w.send('check', {commandId: state.approval.commandId});
  assert.equal(observe.admitted, true);
  const beforeReq = w.requests.length;
  await w.send('commit', {commandId: state.approval.commandId, status: 'stopped'});
  state = await waitApproval(w, s => s.approval?.destination === APP);
  assert.ok(w.requests.length > beforeReq, 'follow planning after observation');
  assert.equal(state.approval?.destination, APP, 'second model turn requests return');
  assert.match(String(w.requests.at(-1).messages.at(-1).content), /keep this goal/);
  assert.match(String(w.requests.at(-1).messages.at(-1).content), /"previousApp":"test\.app"/);

  // Return to APP needs a fresh targetId and preserves the same run.
  const returnCommand = state.approval.commandId;
  const checkReturn = await w.send('check', {commandId: returnCommand});
  assert.equal(checkReturn.admitted, true);
  state = await w.send('commit', {
    commandId: returnCommand, status: 'stopped',
    arrival: {app: APP, foreground: APP, targetId: 'main:2', pageId: 'p2'},
  });
  assert.equal(state.runId, runId, 'return keeps same task run');
  assert.equal(state.approval?.read, true);
  assert.equal(state.approval?.targetId, 'main:2');
  w.frame = {app: APP, targetId: 'main:2', pageId: 'p2'};
  const returnObserve = await w.send('check', {commandId: state.approval.commandId});
  assert.equal(returnObserve.admitted, true);
  await w.send('commit', {commandId: state.approval.commandId, status: 'stopped'});
  // wait for the follow model turn after the return observation
  for (let i = 0; i < 30 && w.requests.length < 4; i++) await tick();
  assert.equal(w.requests.length, 4);
  assert.match(String(w.requests.at(-1).messages.at(-1).content), /"previousApp":"test\.other"/);
  assert.match(String(w.requests.at(-1).messages.at(-1).content), /keep this goal/);
  state = await waitApproval(w, s => s.caption?.text === 'complete');
  assert.equal(state.caption?.text, 'complete');
  assert.equal(w.steps.length, 1, 'no replayed device action step during switches');
  w.close();

  // Reusing a retired targetId on return is rejected as unknown takeover.
  const r = await taskWorld([actTap, switchTo(OTHER), switchTo(APP)]);
  await r.commit();
  state = await waitApproval(r, s => s.approval?.destination === OTHER);
  await r.send('check', {...r.frame, commandId: state.approval.commandId});
  state = await r.send('commit', {...r.frame, commandId: state.approval.commandId, status: 'stopped',
    arrival: {app: OTHER, foreground: OTHER, targetId: 'other:2', pageId: 'other-p2'}});
  r.frame = {app: OTHER, targetId: 'other:2', pageId: 'other-p2'};
  await r.send('check', {commandId: state.approval.commandId});
  await r.send('commit', {commandId: state.approval.commandId, status: 'stopped'});
  state = await waitApproval(r, s => s.approval?.destination === APP);
  await r.send('check', {commandId: state.approval.commandId});
  const recycled = await r.send('commit', {
    commandId: state.approval.commandId, status: 'stopped',
    arrival: {app: APP, foreground: APP, targetId: 'main:1', pageId: 'p1'},
  });
  assert.equal(recycled.phase, 'takeover', 'retired destination targetId cannot return');
  assert.equal(recycled.issue, 'switch_unknown');
  assert.equal(recycled.approval, undefined);
  r.close();
});

test('continuous manual foreground: retired ids rejected, approval invalidated, no model replay', async () => {
  const w = await taskWorld([actTap, actTapOn('Beta')]);
  await w.commit();
  const withOffer = await waitApproval(w, s => !!s.approval);
  const runId = withOffer.runId;
  assert.ok(runId);
  const source = {...w.frame};
  const pendingBefore = withOffer.approval;
  assert.ok(pendingBefore, 'second approval pending after act follow-up');
  const reqCount = w.requests.length;
  const stepCount = w.steps.length;

  // Manual switch A -> B -> C -> A using fresh target ids.
  let s = await w.send('foreground', {navigation: true, app: OTHER, targetId: 'b:1', pageId: 'bp1'});
  assert.equal(s.runId, runId);
  assert.equal(s.approval?.read, true);
  assert.equal(s.approval?.targetId, 'b:1');
  // old pending approval cannot be committed/checked
  assert.equal((await w.send('check', {...source, commandId: pendingBefore.commandId})).admitted, false);
  await assert.rejects(w.send('commit', {...source, commandId: pendingBefore.commandId, status: 'stopped'}));

  s = await w.send('foreground', {navigation: true, app: THIRD, targetId: 'c:1', pageId: 'cp1'});
  assert.equal(s.runId, runId);
  assert.equal(s.approval?.targetId, 'c:1');
  // reuse retired B id is rejected
  await assert.rejects(
    w.send('foreground', {navigation: true, app: OTHER, targetId: 'b:1', pageId: 'bp2'}),
    /target_required/,
  );
  // no-op foreground for current identity does not mint a new offer
  const noop = await w.send('foreground', {navigation: true, app: THIRD, targetId: 'c:1', pageId: 'cp1'});
  assert.equal(noop.approval?.commandId, s.approval?.commandId);

  s = await w.send('foreground', {navigation: true, app: APP, targetId: 'main:2', pageId: 'p2'});
  assert.equal(s.runId, runId);
  assert.equal(s.approval?.targetId, 'main:2');
  await assert.rejects(
    w.send('foreground', {navigation: true, app: APP, targetId: 'main:1', pageId: 'p1'}),
    /target_required/,
  );
  assert.equal(w.requests.length, reqCount, 'foreground does not call the model');
  assert.equal(w.steps.length, stepCount, 'foreground does not replay device steps');

  // Old frame/target cannot feed input after switch (closes rather than accept).
  await assert.rejects(
    w.send('input', {order: w.order + 1, text: 'stale frame', ...source}),
    /target_required/,
  );
  w.close();
});

test('foreground with attempted device step blocks replay and keeps unknown result', async () => {
  const gate = Promise.withResolvers();
  const w = skydiveWorld({
    step: async n => { if (n === 1) await gate.promise; },
    answer(n, emit) { return tool(emit, 'phone_flow', actTap); },
  });
  await w.send('open');
  await w.input('long task');
  await w.read();
  await w.commit();
  // wait until step 1 is actually started and awaiting receipt
  for (let i = 0; i < 20 && w.steps.length < 1; i++) await tick();
  assert.equal(w.steps.length, 1);
  const beforeRequests = w.requests.length;
  // foreground serializes behind the in-flight device receipt; state changes
  // happen before the await but the call resolves once the device settles.
  const pendingForeground = w.send('foreground', {navigation: true, app: OTHER, targetId: 'other:9', pageId: 'p9'});
  await tick();
  assert.equal(w.requests.length, beforeRequests, 'no model call during unknown takeover');
  gate.resolve();
  const s = await pendingForeground;
  assert.equal(s.phase, 'takeover');
  assert.equal(s.approval, undefined);
  assert.equal(s.unknown, 1);
  assert.equal(w.steps.length, 1, 'in-flight step not replayed');
  w.frame = {app: OTHER, targetId: 'other:9', pageId: 'p9'};
  await assert.rejects(w.send('resume', {order: w.order + 1}), /expired/);
  await tick();
  assert.equal(w.steps.length, 1, 'late receipt does not replay');
  w.close();
});

test('rejection, same-package error, malformed packages and no side effects', async () => {
  // same-package request is invalid at validation, no approval, no device session
  for (const target of [APP, 'test.app..x', 'test/app', 'bad target', 'x'.repeat(121)]) {
    const w = skydiveWorld({
      answer: (n, emit) => tool(emit, 'switch_app', {target}),
    });
    await w.send('open');
    await w.input('switch test', {navigation: true});
    const s = await w.read();
    assert.equal(s.approval, undefined, 'no approval for invalid/same destination');
    assert.equal(s.issue, 'invalid_action');
    assert.equal(w.sessions.length, 0);
    w.close();
  }
  // valid distinct package but user rejection: offer removed, no switch/step
  const w = skydiveWorld({answer: (n, emit) => tool(emit, 'switch_app', {target: OTHER})});
  await w.send('open');
  await w.input('switch test', {navigation: true});
  let s = await w.read();
  assert.ok(s.approval?.destination === OTHER);
  const cmd = s.approval.commandId;
  s = await w.send('deny', {commandId: cmd});
  assert.equal(s.approval, undefined);
  assert.equal((await w.send('check', {...w.frame, commandId: cmd})).admitted, false);
  await assert.rejects(w.send('commit', {...w.frame, commandId: cmd, status: 'stopped'}));
  assert.equal(w.sessions.length, 0);
  assert.equal(w.steps.length, 0);
  // absent capability: navigation false leaves switch_app out of tool catalog
  const off = skydiveWorld({answer: (n, emit) => tool(emit, 'switch_app', {target: OTHER})});
  await off.send('open');
  await off.input('switch test', {navigation: false});
  s = await off.read();
  assert.equal(s.approval, undefined);
  const request = off.requests[0];
  assert.equal(request.tools.some(t => t.name === 'switch_app'), false);
  assert.equal(request.tools.some(t => t.name === 'browser'), false);
  off.close();
  w.close();
});

test('timeout and late receipts never replay or grant new observation', async () => {
  const realNow = performance.now;
  let fake = 5000;
  performance.now = () => fake;
  try {
    const w = skydiveWorld({answer: (n, emit) => tool(emit, 'switch_app', {target: OTHER})});
    await w.send('open');
    await w.input('switch', {navigation: true});
    let s = await w.read();
    const cmd = s.approval.commandId;
    // inside window: remaining decreases with clock
    fake += 10000;
    const okCheck = await w.send('check', {...w.frame, commandId: cmd});
    assert.equal(okCheck.admitted, true);
    assert.ok(okCheck.remainingMs <= 20001 && okCheck.remainingMs > 0);
    // After 30s the offer is stale; commit must fail without side effects.
    fake += 20001;
    await assert.rejects(
      w.send('commit', {...w.frame, commandId: cmd, status: 'stopped',
        arrival: {app: OTHER, foreground: OTHER, targetId: 'other:c', pageId: 'pc'}}),
      /expired/,
    );
    assert.equal(w.sessions.length, 0);
    w.close();

    // Unconfirmed arrival variants -> takeover, blocked, zero replay.
    for (const arrival of [
      undefined,
      {app: OTHER, foreground: APP, targetId: 'other:2', pageId: 'p2'},
      {app: OTHER, foreground: OTHER, targetId: 'main:1', pageId: 'p2'},
      {app: OTHER, foreground: OTHER, targetId: 'bad target', pageId: 'p2'},
    ]) {
      const bad = skydiveWorld({answer: (n, emit) => tool(emit, 'switch_app', {target: OTHER})});
      await bad.send('open');
      await bad.input('switch', {navigation: true});
      let state = await bad.read();
      const c = state.approval.commandId;
      assert.equal((await bad.send('check', {...bad.frame, commandId: c})).admitted, true);
      state = await bad.send('commit', {...bad.frame, commandId: c, status: 'stopped',
        ...(arrival ? {arrival} : {})});
      assert.equal(state.phase, 'takeover', JSON.stringify(arrival));
      assert.equal(state.approval, undefined);
      // A new input must not start device work while blocked.
      const requestsBefore = bad.requests.length;
      const stepsBefore = bad.steps.length;
      await bad.input('next', {navigation: true});
      await tick();
      assert.equal(bad.steps.length, stepsBefore);
      assert.equal(bad.sessions.length, 0);
      bad.close();
    }
  } finally {
    performance.now = realNow;
  }
});

test('pause during pending switch stops; unknown pause takes over; return requires fresh observation', async () => {
  const w = skydiveWorld({answer: (n, emit) => tool(emit, 'switch_app', {target: OTHER})});
  await w.send('open');
  await w.input('switch', {navigation: true});
  let s = await w.read();
  const cmd = s.approval.commandId;
  s = await w.send('pause', {status: 'stopped'});
  assert.equal(s.phase, 'paused');
  assert.equal(s.approval, undefined);
  await assert.rejects(w.send('commit', {...w.frame, commandId: cmd, status: 'stopped'}));
  // idle return: fresh foreground while paused, resume becomes ready without replay
  w.frame = {app: OTHER, targetId: 'other:r', pageId: 'pr'};
  s = await w.send('foreground', {navigation: true});
  assert.equal(s.approval, undefined);
  const idleResumeOrder = w.order + 1;
  s = await w.send('resume', {order: idleResumeOrder, navigation: true});
  w.order = idleResumeOrder;
  assert.equal(s.phase, 'ready');
  assert.equal(s.approval, undefined);
  assert.equal(w.sessions.length, 0);
  // next input still must observe the fresh page before any model planning
  const reqBefore = w.requests.length;
  s = await w.input('new task', {navigation: true});
  assert.equal(s.approval?.read, true);
  assert.equal(s.approval?.targetId, 'other:r');
  assert.equal(w.requests.length, reqBefore, 'mustObserve creates approval before planning');
  w.close();

  // Task pause -> foreground -> resume keeps run and demands observation.
  const t = await taskWorld([actTap]);
  await t.commit();
  for (let i = 0; i < 30 && t.requests.length < 2; i++) await tick();
  assert.ok(t.requests.length >= 2, 'follow planning after act completes');
  const run = t.read ? (await t.read()).runId : undefined;
  assert.ok(run);
  await t.send('pause', {status: 'stopped'});
  t.frame = {app: OTHER, targetId: 'other:t', pageId: 'pt'};
  await t.send('foreground', {navigation: true});
  const resumed = await t.send('resume', {order: t.order + 1, navigation: true});
  assert.equal(resumed.runId, run);
  assert.equal(resumed.approval?.read, true);
  assert.equal(resumed.approval?.targetId, 'other:t');
  assert.equal(t.sessions.length, 1, 'no new device batch before observation approval');
  t.close();

  // Pause with unknown status after a switch offer -> takeover; resume denied.
  const u = skydiveWorld({answer: (n, emit) => tool(emit, 'switch_app', {target: OTHER})});
  await u.send('open');
  await u.input('switch', {navigation: true});
  await u.read();
  const taken = await u.send('pause', {status: 'unknown'});
  assert.equal(taken.phase, 'takeover');
  await assert.rejects(u.send('resume', {order: u.order + 1, navigation: true}));
  u.close();
});
