// SPDX-License-Identifier: AGPL-3.0-only
// Host-only cost and idle-path probes for V20.1 Node controllers.
// These timings are NOT Android/ART frame timings and NOT device power data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {duplexBridge} from '../../../android-node-probe/bunny-duplex-bridge.mjs';
import {APP, OTHER, THIRD, MODEL, skydiveWorld, waitForState, say, tool, tick} from './v201-fixtures.mjs';

test('V20.1-14 high-frequency no-op foreground and repeated check (host timing)', async () => {
  const w = skydiveWorld({answer: (n, emit) => say(emit, 'ok')});
  await w.send('open');
  const first = await w.input('seed', {navigation: true, commandId: 'seed-1'});
  assert.equal(first.accepted, true);
  await waitForState(w, s => s.caption?.text === 'ok');
  const reqCount = w.requests.length;
  const N = 5000;
  const started = performance.now();
  let last;
  for (let i = 0; i < N; i++) {
    last = await w.send('foreground', {navigation: true, app: APP, targetId: 'main:1', pageId: 'p1'});
  }
  const idleMs = performance.now() - started;
  assert.equal(last.sessionId, first.sessionId);
  assert.equal(w.requests.length, reqCount, 'no-op foreground never plans');
  assert.equal(w.sessions.length, 0);
  assert.equal(w.steps.length, 0);
  // Same-app window rotation path (pageId changes, targetId retained) also
  // stays local and never plans.
  const M = 1000;
  const rotateStarted = performance.now();
  for (let i = 0; i < M; i++) {
    last = await w.send('foreground', {
      navigation: true, app: APP, targetId: 'main:1', pageId: 'p-' + (i % 2),
    });
  }
  const rotateMs = performance.now() - rotateStarted;
  assert.equal(w.requests.length, reqCount);
  assert.equal(w.sessions.length, 0);

  // Repeated check validation against a live switch offer: wrong command id is
  // refused each time without mutating the real offer.
  const o = skydiveWorld({answer: (n, emit) => tool(emit, 'switch_app', {target: OTHER})});
  await o.send('open');
  await o.input('switch', {navigation: true});
  const offer = await waitForState(o, s => !!s.approval);
  assert.ok(offer.approval);
  const K = 2000;
  const checkStarted = performance.now();
  for (let i = 0; i < K; i++) {
    const r = await o.send('check', {commandId: 'wrong-' + (i % 7)});
    assert.equal(r.admitted, false);
  }
  const checkMs = performance.now() - checkStarted;
  assert.equal((await o.send('check', {commandId: offer.approval.commandId})).admitted, true);
  assert.equal(o.sessions.length, 0);
  console.log('COST noopForeground ops=' + N + ' totalMs=' + idleMs.toFixed(1) +
    ' msPerOp=' + (idleMs / N).toFixed(3));
  console.log('COST sameTargetPageFlip ops=' + M + ' totalMs=' + rotateMs.toFixed(1) +
    ' msPerOp=' + (rotateMs / M).toFixed(3));
  console.log('COST rejectedCheck ops=' + K + ' totalMs=' + checkMs.toFixed(1) +
    ' msPerOp=' + (checkMs / K).toFixed(3));
  w.close(); o.close();
});

test('V20.1-15 idle path: ordinary idle ops schedule no timers; bridge watchdog is single unref timer', async () => {
  const origSet = globalThis.setTimeout;
  const origClear = globalThis.clearTimeout;
  const origInterval = globalThis.setInterval;
  const timers = [];
  const cleared = [];
  let intervals = 0;
  const w = skydiveWorld({answer: (n, emit) => say(emit, 'ok')});
  await w.send('open');
  await w.input('seed', {navigation: true, commandId: 'seed-1'});
  await waitForState(w, s => s.caption?.text === 'ok');

  globalThis.setTimeout = (fn, ms, ...args) => {
    const handle = origSet(fn, ms, ...args);
    timers.push({ms, handle});
    return handle;
  };
  globalThis.clearTimeout = handle => {
    if (handle) cleared.push(handle);
    return origClear(handle);
  };
  globalThis.setInterval = (...args) => { intervals++; return origInterval(...args); };
  try {
    for (let i = 0; i < 50; i++) {
      await w.send('watch', {seq: -1});
      await w.send('foreground', {navigation: true, app: APP, targetId: 'main:1', pageId: 'p1'});
    }
    assert.equal(timers.length, 0, 'idle ordinary reads/no-op events schedule no timer');
    assert.equal(intervals, 0);

    const ac = new AbortController();
    const bridge = duplexBridge({
      identity: () => ({owner: 'synthetic-owner', epoch: 'synthetic-epoch'}),
      client: {stream: async () => { throw Error('unused'); }},
      model: MODEL, bindBrowser() {}, releaseBrowser() {},
      signal: ac.signal, navigation: true, browser: false,
    });
    await bridge.call({op: 'start', navigation: true});
    const watchdog = timers.find(t => t.ms === 45000);
    assert.ok(watchdog, '45s watchdog created');
    assert.equal(watchdog.handle.hasRef(), false, 'watchdog must be unrefed');
    // A pending RPC has its own bounded 30s timeout.
    assert.ok(timers.some(t => t.ms === 30000), 'pending RPC has bounded timeout');
    assert.equal(intervals, 0, 'no polling interval');
    bridge.close();
    assert.equal(bridge.busy(), false);
    assert.ok(cleared.includes(watchdog.handle), 'close clears watchdog');
    ac.abort();
    console.log('IDLE ordinaryIdleTimers=0 bridgeWatchdogMs=45000 watchdogUnref=true intervals=0');
  } finally {
    globalThis.setTimeout = origSet;
    globalThis.clearTimeout = origClear;
    globalThis.setInterval = origInterval;
    w.close();
  }
});
