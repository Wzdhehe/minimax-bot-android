// SPDX-License-Identifier: AGPL-3.0-only
// Independent V20.1 Node acceptance: ordinary Skydive switching continuity,
// execution lock, rejection/timeout/pause/unknown paths, invalidateOnly.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APP, OTHER, THIRD, skydiveWorld, taskWorld, waitForState, say, tool, tick,
  actTap, actTapOn, switchTo,
} from './v201-fixtures.mjs';

function rejected(res, code) {
  assert.equal(res.accepted, false, 'accepted must be false');
  assert.equal(res.rejection, code, 'in-band rejection code');
  assert.notEqual(res.closed, true, 'session must remain open');
}

test('V20.1-01 first switch lock: check once, commit once, fresh observe, run kept', async () => {
  const w = await taskWorld([actTap, switchTo(OTHER), switchTo(APP), {__say: 'complete'}]);
  await w.commit();
  let state = await waitForState(w, s => s.approval?.destination === OTHER);
  assert.equal(state.approval?.destination, OTHER);
  const runId = state.runId;
  assert.ok(runId, 'task runId retained');
  const source = {...w.frame};
  const command = state.approval.commandId;
  const requestsBefore = w.requests.length;
  const sessionsBefore = w.sessions.length;

  const check1 = await w.send('check', {...source, commandId: command});
  assert.equal(check1.admitted, true, 'first admission');
  const check2 = await w.send('check', {...source, commandId: command});
  assert.equal(check2.admitted, false, 'second admission refused');
  // No device batch was started by either check.
  assert.equal(w.sessions.length, sessionsBefore);
  assert.equal(w.requests.length, requestsBefore);

  const arrival = {app: OTHER, foreground: OTHER, targetId: 'other:1', pageId: 'other-p1'};
  state = await w.send('commit', {...source, commandId: command, status: 'stopped', arrival});
  assert.equal(state.runId, runId, 'valid task run preserved across switch');
  assert.equal(state.approval?.read, true, 'fresh observation approval required');
  assert.equal(state.approval?.targetId, 'other:1');
  assert.equal(state.approval?.pageId, 'other-p1');
  assert.equal(w.requests.length, requestsBefore, 'switch commit itself does not plan');
  assert.equal(w.sessions.length, sessionsBefore, 'switch commit starts no device session');

  // Old frame/approval is dead; replay is refused in-band.
  assert.equal((await w.send('check', {...source, commandId: command})).admitted, false);
  rejected(await w.send('commit', {...source, commandId: command, status: 'stopped', arrival}), 'expired');

  // Approve and commit the fresh observation; follow planning uses previousApp.
  w.frame = {app: OTHER, targetId: 'other:1', pageId: 'other-p1'};
  const observe = await w.send('check', {commandId: state.approval.commandId});
  assert.equal(observe.admitted, true);
  await w.send('commit', {commandId: state.approval.commandId, status: 'stopped'});
  state = await waitForState(w, s => s.approval?.destination === APP);
  assert.equal(state.approval?.destination, APP);
  assert.match(String(w.requests.at(-1).messages.at(-1).content), /"previousApp":"test\.app"/);
  assert.match(String(w.requests.at(-1).messages.at(-1).content), /keep this goal/);

  // Return to APP requires a new target identity; old main:1 is retired.
  const returnCommand = state.approval.commandId;
  assert.equal((await w.send('check', {commandId: returnCommand})).admitted, true);
  state = await w.send('commit', {
    commandId: returnCommand, status: 'stopped',
    arrival: {app: APP, foreground: APP, targetId: 'main:2', pageId: 'p2'},
  });
  assert.equal(state.runId, runId, 'return keeps task run');
  assert.equal(state.approval?.read, true);
  assert.equal(state.approval?.targetId, 'main:2');
  w.frame = {app: APP, targetId: 'main:2', pageId: 'p2'};
  rejected(await w.send('foreground', {
    navigation: true, app: APP, targetId: 'main:1', pageId: 'p1',
  }), 'target_required');
  assert.equal((await w.send('check', {commandId: state.approval.commandId})).admitted, true);
  await w.send('commit', {commandId: state.approval.commandId, status: 'stopped'});
  state = await waitForState(w, s => s.caption?.text === 'complete');
  assert.equal(state.caption?.text, 'complete');
  assert.match(String(w.requests.at(-1).messages.at(-1).content), /"previousApp":"test\.other"/);
  assert.equal(w.steps.length, 1, 'no replayed device step across switches');
  assert.equal(w.sessions.length, 3, 'one initial act + two fresh observations');
  w.close();
});

test('V20.1-02 commit without check is refused and clears the offer', async () => {
  const w = await taskWorld([actTap, switchTo(OTHER), switchTo(OTHER), {__say: 'unused'}]);
  await w.commit();
  let state = await waitForState(w, s => s.approval?.destination === OTHER);
  const cmd = state.approval.commandId;
  const sessionsBefore = w.sessions.length;
  const arrival = {app: OTHER, foreground: OTHER, targetId: 'other:9', pageId: 'op9'};
  rejected(await w.send('commit', {...w.frame, commandId: cmd, status: 'stopped', arrival}), 'expired');
  state = await w.send('watch', {seq: -1});
  assert.equal(state.approval, undefined, 'unchecked offer discarded');
  assert.equal(w.sessions.length, sessionsBefore, 'no device session started');
  // Same command cannot be committed later either.
  rejected(await w.send('commit', {...w.frame, commandId: cmd, status: 'stopped', arrival}), 'expired');
  w.close();
});

test('V20.1-03 continuous manual foreground A-B-C-A: retired ids, fresh observe, no model/step replay', async () => {
  const w = await taskWorld([actTap, actTapOn('Beta')]);
  await w.commit();
  const offer = await waitForState(w, s => !!s.approval);
  const runId = offer.runId;
  assert.ok(runId);
  const pending = offer.approval;
  assert.ok(pending, 'second approval pending');
  const reqCount = w.requests.length;
  const stepCount = w.steps.length;
  const sessionCount = w.sessions.length;
  const source = {...w.frame};

  // A -> B
  let s = await w.send('foreground', {navigation: true, app: OTHER, targetId: 'b:1', pageId: 'bp1'});
  assert.equal(s.runId, runId, 'run retained on foreground');
  assert.equal(s.approval?.read, true, 'fresh observation required on B');
  assert.equal(s.approval?.targetId, 'b:1');
  assert.equal(s.approval?.pageId, 'bp1');
  assert.equal((await w.send('check', {...source, commandId: pending.commandId})).admitted, false);
  rejected(await w.send('commit', {...source, commandId: pending.commandId, status: 'stopped'}), 'expired');

  // B -> C
  s = await w.send('foreground', {navigation: true, app: THIRD, targetId: 'c:1', pageId: 'cp1'});
  assert.equal(s.runId, runId);
  assert.equal(s.approval?.targetId, 'c:1');
  assert.equal(s.approval?.read, true);
  // Retired B id rejected.
  rejected(await w.send('foreground', {
    navigation: true, app: OTHER, targetId: 'b:1', pageId: 'bp2',
  }), 'target_required');
  // Same identity no-op keeps the same offer.
  const before = s.approval.commandId;
  const noop = await w.send('foreground', {navigation: true, app: THIRD, targetId: 'c:1', pageId: 'cp1'});
  assert.equal(noop.approval?.commandId, before, 'no second offer for identical frame');

  // C -> A with a fresh target identity.
  s = await w.send('foreground', {navigation: true, app: APP, targetId: 'main:2', pageId: 'p2'});
  assert.equal(s.runId, runId);
  assert.equal(s.approval?.targetId, 'main:2');
  assert.equal(s.approval?.read, true);
  rejected(await w.send('foreground', {
    navigation: true, app: APP, targetId: 'main:1', pageId: 'p1',
  }), 'target_required');

  // Old frame cannot feed input and never replays device work.
  rejected(await w.send('input', {order: w.order + 1, text: 'stale frame', ...source}), 'target_required');
  assert.equal(w.requests.length, reqCount, 'foreground never calls model');
  assert.equal(w.steps.length, stepCount, 'foreground never replays device steps');
  assert.equal(w.sessions.length, sessionCount, 'foreground never opens device session');
  w.close();
});

test('V20.1-04 denial, same-package, malformed packages, navigation off: no side effects', async () => {
  for (const target of [APP, 'test.app..x', 'test/app', 'bad target', 'x'.repeat(121)]) {
    const w = skydiveWorld({answer: (n, emit) => tool(emit, 'switch_app', {target})});
    await w.send('open');
    await w.input('switch test', {navigation: true});
    const s = await waitForState(w, x => x.issue === 'invalid_action' || !!x.approval);
    assert.equal(s.approval, undefined, 'no approval for ' + target);
    assert.equal(s.issue, 'invalid_action', 'invalid action issue');
    assert.equal(w.sessions.length, 0);
    assert.equal(w.steps.length, 0);
    w.close();
  }
  // User rejection removes the offer and leaves no replayable grant.
  const w = skydiveWorld({answer: (n, emit) => tool(emit, 'switch_app', {target: OTHER})});
  await w.send('open');
  await w.input('switch test', {navigation: true});
  let s = await waitForState(w, x => !!x.approval);
  assert.equal(s.approval?.destination, OTHER);
  const cmd = s.approval.commandId;
  s = await w.deny();
  assert.equal(s.approval, undefined);
  assert.equal((await w.send('check', {commandId: cmd})).admitted, false);
  rejected(await w.send('commit', {commandId: cmd, status: 'stopped'}), 'expired');
  assert.equal(w.sessions.length, 0);
  assert.equal(w.steps.length, 0);

  // navigation capability absent: switch_app/browser not offered.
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

test('V20.1-05 protocol 2 in-band refusals and duplicate commandId stay open without replay', async () => {
  const w = skydiveWorld({answer: (n, emit) => say(emit, 'ok')});
  await w.send('open');
  const first = await w.input('hello', {navigation: true, commandId: 'cmd-a'});
  assert.equal(first.accepted, true);
  assert.equal(first.commandId, 'cmd-a');
  await waitForState(w, s => s.caption?.text === 'ok');
  const reqAfterFirst = w.requests.length;
  // Duplicate commandId is refused in-band; no second model request.
  const dupOrder = w.order + 1;
  const dup = await w.send('input', {order: dupOrder, text: 'hello again', navigation: true, commandId: 'cmd-a'});
  rejected(dup, 'expired');
  assert.equal(dup.sessionId, first.sessionId);
  assert.equal(w.requests.length, reqAfterFirst, 'duplicate submission not planned');
  // Order regression also refused in-band.
  const regress = await w.send('input', {order: w.order, text: 'old order', navigation: true, commandId: 'cmd-b'});
  rejected(regress, 'expired');
  // Fresh unique commandId is accepted.
  const next = await w.send('input', {order: dupOrder + 1, text: 'next', navigation: true, commandId: 'cmd-c'});
  assert.equal(next.accepted, true);
  assert.equal(next.commandId, 'cmd-c');
  await tick();
  await tick();
  assert.equal(w.requests.length, reqAfterFirst + 1);
  w.close();
});

test('V20.1-06 timeout, late commit and unconfirmed arrivals lock unknown with no replay', async () => {
  const realNow = performance.now;
  let fake = 5000;
  performance.now = () => fake;
  try {
    const w = skydiveWorld({answer: (n, emit) => tool(emit, 'switch_app', {target: OTHER})});
    await w.send('open');
    await w.input('switch', {navigation: true});
    let s = await waitForState(w, x => !!x.approval);
    const cmd = s.approval.commandId;
    fake += 10000;
    const ok = await w.send('check', {commandId: cmd});
    assert.equal(ok.admitted, true);
    assert.ok(ok.remainingMs <= 20001 && ok.remainingMs > 0, 'remaining decreases with clock');
    fake += 20001;
    const expired = await w.send('commit', {
      commandId: cmd, status: 'stopped',
      arrival: {app: OTHER, foreground: OTHER, targetId: 'other:c', pageId: 'pc'},
    });
    rejected(expired, 'phone_outcome_unknown');
    assert.equal(expired.phase, 'takeover');
    assert.equal(expired.taskState, 'unknown');
    assert.equal(expired.approval, undefined);
    assert.equal(w.sessions.length, 0, 'timed out switch never launches device session');
    w.close();
  } finally {
    performance.now = realNow;
  }

  for (const arrival of [
    undefined,
    {app: OTHER, foreground: APP, targetId: 'other:2', pageId: 'p2'},
    {app: OTHER, foreground: OTHER, targetId: 'main:1', pageId: 'p2'},
    {app: OTHER, foreground: OTHER, targetId: 'bad target', pageId: 'p2'},
  ]) {
    const bad = skydiveWorld({answer: (n, emit) => tool(emit, 'switch_app', {target: OTHER})});
    await bad.send('open');
    await bad.input('switch', {navigation: true});
    let state = await waitForState(bad, x => !!x.approval);
    const c = state.approval.commandId;
    assert.equal((await bad.send('check', {commandId: c})).admitted, true);
    state = await bad.send('commit', {
      commandId: c, status: 'stopped', ...(arrival ? {arrival} : {arrival: undefined}),
    });
    assert.equal(state.phase, 'takeover', 'unconfirmed arrival ' + JSON.stringify(arrival));
    assert.equal(state.approval, undefined);
    assert.equal(state.taskState, 'unknown');
    const requestsBefore = bad.requests.length;
    const next = await bad.input('next', {navigation: true});
    rejected(next, 'phone_outcome_unknown');
    assert.equal(bad.requests.length, requestsBefore);
    assert.equal(bad.sessions.length, 0);
    assert.equal(bad.steps.length, 0);
    bad.close();
  }
});

test('V20.1-07 pause during attempted step converges to paused but stays unknown; no replay', async () => {
  const gate = Promise.withResolvers();
  const w = skydiveWorld({
    step: async n => { if (n === 1) await gate.promise; },
    answer: (n, emit) => tool(emit, 'phone_flow', actTap),
  });
  await w.send('open');
  await w.input('long task');
  await waitForState(w, s => !!s.approval);
  await w.commit();
  for (let i = 0; i < 50 && w.steps.length < 1; i++) await tick();
  assert.equal(w.steps.length, 1);
  const requestsBefore = w.requests.length;
  const paused = await w.send('pause', {status: 'stopped'});
  assert.equal(paused.phase, 'stopping', 'awaiting in-flight receipt');
  assert.equal(paused.taskState, 'unknown', 'attempted receipt locks unknown');
  assert.equal(paused.paused, true);
  assert.equal(paused.approval, undefined);
  assert.equal((await w.send('watch', {seq: -1})).phase, 'stopping');
  assert.equal(w.steps.length, 1, 'late receipt never replays');
  assert.equal(w.requests.length, requestsBefore);

  gate.resolve();
  let settled;
  for (let i = 0; i < 100; i++) {
    await tick();
    settled = await w.send('watch', {seq: -1});
    if (settled.phase === 'paused') break;
  }
  assert.equal(settled.phase, 'paused', 'action receipt finally converges');
  assert.equal(settled.taskState, 'unknown', 'unknown lock survives convergence');
  assert.equal(w.steps.length, 1);
  assert.equal(w.sessions.length, 1);
  assert.equal(w.requests.length, requestsBefore, 'paused action never starts follow planning');

  const resumeOrder = w.order + 1;
  rejected(await w.send('resume', {order: resumeOrder, navigation: true}), 'phone_outcome_unknown');
  rejected(await w.input('again', {navigation: true}), 'phone_outcome_unknown');
  assert.equal(w.steps.length, 1, 'no retry after unknown');
  assert.equal(w.requests.length, requestsBefore);
  w.close();
});

test('V20.1-08 pause pending switch clears offer; unknown pause takes over; resume needs fresh observation', async () => {
  const p = skydiveWorld({answer: (n, emit) => tool(emit, 'switch_app', {target: OTHER})});
  await p.send('open');
  await p.input('switch', {navigation: true});
  let s = await waitForState(p, x => !!x.approval);
  const cmd = s.approval.commandId;
  s = await p.send('pause', {status: 'stopped'});
  assert.equal(s.phase, 'paused');
  assert.equal(s.approval, undefined);
  rejected(await p.send('commit', {commandId: cmd, status: 'stopped'}), 'expired');
  p.frame = {app: OTHER, targetId: 'other:r', pageId: 'pr'};
  s = await p.send('foreground', {navigation: true});
  assert.equal(s.approval, undefined);
  const resumeOrder = p.order + 1;
  s = await p.send('resume', {order: resumeOrder, navigation: true});
  p.order = resumeOrder;
  assert.equal(s.phase, 'ready');
  assert.equal(s.approval, undefined);
  assert.equal(s.accepted, true);
  assert.equal(p.sessions.length, 0);
  const requestsBefore = p.requests.length;
  const next = await p.input('new task', {navigation: true});
  assert.equal(next.approval?.read, true, 'must observe fresh page before planning');
  assert.equal(next.approval?.targetId, 'other:r');
  assert.equal(p.requests.length, requestsBefore);
  p.close();

  // Unknown pause status after a switch offer takes over; resume refused.
  const u = skydiveWorld({answer: (n, emit) => tool(emit, 'switch_app', {target: OTHER})});
  await u.send('open');
  await u.input('switch', {navigation: true});
  await waitForState(u, x => !!x.approval);
  const taken = await u.send('pause', {status: 'unknown'});
  assert.equal(taken.phase, 'takeover');
  assert.equal(taken.taskState, 'unknown');
  rejected(await u.send('resume', {order: u.order + 1, navigation: true}), 'phone_outcome_unknown');
  u.close();
});

test('V20.1-09 invalidateOnly cannot bind empty package; beforeInput sync requires fresh observation', async () => {
  const w = skydiveWorld({answer: (n, emit) => say(emit, 'ok')});
  await w.send('open');
  const first = await w.input('goal', {navigation: true, commandId: 'c1'});
  assert.equal(first.accepted, true);
  await waitForState(w, s => s.caption?.text === 'ok');
  const reqCount = w.requests.length;

  // Editing suppression hint: only invalidates, never binds app/page.
  const inv = await w.send('foreground', {
    navigation: true, invalidateOnly: true, app: '', pageId: '', targetId: 'main:1',
  });
  assert.equal(inv.approval, undefined);
  assert.equal(inv.closed, undefined);
  // Old frame is now refused.
  const stale = await w.input('stale', {navigation: true});
  rejected(stale, 'target_required');
  assert.equal(w.requests.length, reqCount, 'invalidated frame never planned');
  // Bad targetId in invalidateOnly also refused.
  rejected(await w.send('foreground', {
    navigation: true, invalidateOnly: true, app: '', pageId: '', targetId: 'bad target',
  }), 'target_required');
  // Empty fields without invalidateOnly cannot bind either.
  rejected(await w.send('foreground', {
    navigation: true, app: '', pageId: '', targetId: 'main:1',
  }), 'target_required');

  // Fresh proof with beforeInput suppresses an auto observation offer.
  const fg = await w.send('foreground', {
    navigation: true, beforeInput: true, app: APP, targetId: 'main:1', pageId: 'p1',
  });
  assert.equal(fg.approval, undefined, 'beforeInput sync mints no offer');
  const next = await w.input('new task', {navigation: true});
  assert.equal(next.accepted, true);
  assert.equal(next.approval?.read, true, 'submit requires fresh observation approval');
  assert.equal(next.approval?.targetId, 'main:1');
  assert.equal(w.requests.length, reqCount, 'mustObserve prevents planning before approval');
  assert.equal(w.sessions.length, 0);
  w.close();
});
