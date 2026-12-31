// SPDX-License-Identifier: AGPL-3.0-only
// Independent V20.1 Node acceptance through the real duplex bridge:
// restricted receipts terminate the attempt even if the RPC expired, late
// receipts stay isolated, reconnect and unknown-result confirmation work.
import test from 'node:test';
import assert from 'node:assert/strict';
import {duplexBridge} from '../../../android-node-probe/bunny-duplex-bridge.mjs';
import {APP, OTHER, THIRD, MODEL, tick} from './v201-fixtures.mjs';

const SAFE_SCREEN = Object.freeze({
  app: APP, foreground: APP, targetId: 'main:1', pageId: 'p1', version: 1, rotation: 0,
});

async function settle(n = 4) {
  for (let i = 0; i < n; i++) await tick();
}

function world(opts = {}) {
  const calls = {stream: 0, start: 0, step: 0, end: 0};
  const broker = {
    async stream({web, onEvent}) {
      calls.stream++;
      if (web?.phone) {
        if (web.phone === 'start') calls.start++;
        if (web.phone === 'step') calls.step++;
        if (web.phone === 'end') calls.end++;
        onEvent({
          web: {
            phone: true, app: web.plan?.app ?? SAFE_SCREEN.app, vision: false, ok: true,
            session: web.session ?? 'synthetic-session', screen: ['Alpha', 'Beta', 'Gamma', 'Delta'],
          },
        });
        return;
      }
      throw Error('unexpected_model_stream');
    },
  };
  const ac = new AbortController();
  const bridge = duplexBridge({
    identity: () => ({owner: 'synthetic-owner', epoch: 'synthetic-epoch'}),
    client: broker, model: MODEL,
    bindBrowser() {}, releaseBrowser() {},
    signal: ac.signal, navigation: opts.navigation !== false, browser: false,
  });
  const h = {
    bridge, calls, ac,
    key: null, sessionId: null, runId: null, oldSessionId: null,
    screen: {...SAFE_SCREEN},
    allowed: [APP, OTHER, THIRD],
    messages: [],
    async start() {
      const r = await bridge.call({op: 'start', navigation: true});
      h.key = r.key; h.sessionId = r.sessionId; h.runId = r.runId;
      return r;
    },
    async poll(timeout = 1500) {
      let timer;
      const guard = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('poll_timeout')), timeout);
        timer.unref?.();
      });
      try {
        return await Promise.race([bridge.call({op: 'poll', key: h.key}), guard]);
      } finally { clearTimeout(timer); }
    },
    async item(method) {
      const item = await h.poll();
      if (item.closed) throw Error('bridge_closed_waiting_' + method);
      assert.equal(item.method, method, 'expected RPC ' + method);
      return item;
    },
    answer(item, extra = {}) {
      return bridge.call({
        op: 'answer', key: h.key, id: item.id,
        screen: h.screen, allowed: h.allowed, ...extra,
      });
    },
    event(event, extra = {}) {
      return bridge.call({
        op: 'event', key: h.key, sessionId: h.sessionId, runId: h.runId,
        screen: h.screen, allowed: h.allowed, event, ...extra,
      });
    },
    async toolCall(id, name, args, extra = {}) {
      return h.event({
        type: 'response.tool_call.done', tool_call_id: id,
        call: {name, arguments: JSON.stringify(args)},
      }, extra);
    },
    async sendItem() {
      const item = await h.item('send');
      h.messages.push(item.payload.message);
      const ans = await h.answer(item, {value: true});
      assert.equal(ans.closed, undefined);
      await settle(2);
      return item.payload.message;
    },
    async status(id = 'status-' + Math.random().toString(36).slice(2)) {
      await h.toolCall(id, 'task_status', {});
      const msg = await h.sendItem();
      assert.equal(msg.type, 'input.tool_result');
      return JSON.parse(msg.content);
    },
    async open() {
      const open = await h.item('open');
      assert.ok(open.payload.sessionId);
      h.sessionId = open.payload.sessionId;
      await h.answer(open, {value: true});
      await settle();
      return open;
    },
    async observe(callId, value = 'untrusted screen: synthetic') {
      await h.toolCall(callId, 'observe', {run: h.runId});
      const item = await h.item('observe');
      const ans = await h.answer(item, {value});
      assert.equal(ans.closed, undefined);
      const msg = await h.sendItem();
      const result = JSON.parse(msg.content);
      assert.equal(result.ok, true);
      return result;
    },
    close() {
      try { bridge.close(); } catch {}
      try { ac.abort(); } catch {}
    },
  };
  return h;
}

test('V20.1-10 restricted answer terminates attempt even for expired RPC and isolates next attempt', async () => {
  const h = world();
  try {
    await h.start();
    const firstKey = h.key;
    await h.open();
    let status = await h.status('s0');
    assert.equal(status.phase, 'ready');

    // Pending observe RPC receives a restricted native receipt.
    await h.toolCall('obs-restricted', 'observe', {run: h.runId});
    const obs = await h.item('observe');
    const closed = await h.answer(obs, {value: 'leaked labels', screen: {protected: true}});
    assert.equal(closed.closed, true, 'restricted receipt closes the attempt');
    await assert.rejects(() => h.poll(), /expired/, 'poll after restricted close expires');
    await assert.rejects(() => h.event({
      type: 'response.spoken.delta', steps: [{kind: 'text', text: 'late'}],
    }), /expired/, 'late event for old key rejected');
    await assert.rejects(() => h.answer(obs, {value: 'late'}), /expired/, 'late answer for old key rejected');
    assert.equal(h.calls.stream, 0);

    // Fresh attempt works; an already-expired/unknown RPC id with a restricted
    // receipt is still terminal for the active key.
    await h.start();
    assert.notEqual(h.key, firstKey, 'new attempt gets its own key');
    await h.open();
    const unknownId = await h.bridge.call({
      op: 'answer', key: h.key, id: 'already-expired-rpc',
      screen: {blocked: true}, allowed: [], value: 'leak',
    });
    assert.equal(unknownId.closed, true, 'restricted receipt wins even without pending RPC');
    await assert.rejects(() => h.poll(), /expired/);

    // Sensitive page flag on an event closes before any payload handling.
    await h.start();
    await h.open();
    const blockedEvent = await h.event({
      type: 'response.spoken.delta', steps: [{kind: 'text', text: 'sensitive'}],
    }, {screen: {blocked: true}, allowed: []});
    assert.equal(blockedEvent.closed, true);
    await assert.rejects(() => h.poll(), /expired/);
    assert.equal(h.calls.stream, 0, 'sensitive payload never reached model/device');
  } finally { h.close(); }
});

test('V20.1-11 recoverable disconnect reconnects, keeps task, rejects old session scope', async () => {
  const h = world();
  try {
    await h.start();
    await h.open();
    await h.toolCall('goal-1', 'update_user_instruction', {
      run: h.runId, goal: 'reconnect goal', instruction: 'hold task', constraints: 'safe',
    });
    let msg = await h.sendItem();
    assert.deepEqual(JSON.parse(msg.content), {ok: true});
    let status = await h.status('s1');
    assert.equal(status.goal, 'reconnect goal');
    assert.equal(status.instructions[0], 'hold task');
    const oldSession = h.sessionId;
    const oldRun = h.runId;

    await h.event({type: 'session.closed', reason: 'network_lost'});
    const stop = await h.item('stop');
    assert.equal(stop.payload.reason, 'network_lost');
    assert.equal((await h.answer(stop, {value: 'stopped'})).closed, undefined);
    const reopen = await h.item('open');
    assert.notEqual(reopen.payload.sessionId, oldSession, 'new native session');
    assert.equal(reopen.payload.runId, oldRun, 'task run survives reconnect');
    h.sessionId = reopen.payload.sessionId;
    await h.answer(reopen, {value: true});
    const recoveryObs = await h.item('observe');
    assert.equal((await h.answer(recoveryObs, {value: 'recovered screen'})).closed, undefined);
    msg = await h.sendItem();
    const notified = JSON.parse(msg.content);
    assert.equal(notified.untrusted, true);
    assert.equal(notified.observed?.ok, true);
    assert.equal(notified.observed?.app, APP);

    status = await h.status('s2');
    assert.equal(status.phase, 'ready');
    assert.equal(status.reconnects, 1);
    assert.equal(status.goal, 'reconnect goal');
    assert.equal(status.instructions[0], 'hold task');
    assert.equal(status.constraints, 'safe');

    // Old session scope is refused in-band and does not touch the new attempt.
    const stale = await h.event({
      type: 'response.spoken.delta', steps: [{kind: 'text', text: 'old'}],
    }, {sessionId: oldSession});
    assert.deepEqual(stale, {stale: true});
    assert.equal((await h.status('s3')).phase, 'ready');
  } finally { h.close(); }
});

test('V20.1-12 unknown gesture result latches confirmation, no replay, local confirm clears', async () => {
  const h = world();
  try {
    await h.start();
    await h.open();
    await h.toolCall('goal-2', 'update_user_instruction', {
      run: h.runId, goal: 'unknown goal', instruction: 'keep', constraints: '',
    });
    assert.deepEqual(JSON.parse((await h.sendItem()).content), {ok: true});
    const obs = await h.observe('obs-1');
    const before = h.calls.stream;
    await h.toolCall('batch-1', 'mobile_batch', {
      run: h.runId, observation: obs.observation,
      steps: [{op: 'tap', x: 500, y: 500}],
    });
    const approve = await h.item('approve');
    assert.equal((await h.answer(approve, {value: true})).closed, undefined);
    const grant = await h.item('grant');
    assert.equal((await h.answer(grant, {value: true})).closed, undefined);
    const gesture = await h.item('gesture');
    // Gesture result is explicitly unknown.
    assert.equal((await h.answer(gesture, {value: {unknown: true}})).closed, undefined);
    const revoke = await h.item('revoke');
    assert.equal((await h.answer(revoke, {value: true})).closed, undefined);
    const resultMsg = await h.sendItem();
    const result = JSON.parse(resultMsg.content);
    assert.equal(result.ok, false);
    assert.equal(result.error, 'outcome_unknown');
    assert.equal(result.completed, 0);
    assert.equal(h.calls.stream, before, 'gesture path does not call model stream');

    let status = await h.status('st1');
    assert.equal(status.confirmation, true);
    assert.equal(status.goal, 'unknown goal');
    assert.deepEqual(status.unknown, {index: 1, op: 'tap', app: APP});
    assert.equal(status.completed, 0);

    // New batch after fresh observation is refused while confirmation latched.
    const obs2 = await h.observe('obs-2');
    await h.toolCall('batch-2', 'mobile_batch', {
      run: h.runId, observation: obs2.observation, steps: [{op: 'tap', target: 'Alpha'}],
    });
    const blocked = JSON.parse((await h.sendItem()).content);
    assert.equal(blocked.error, 'confirmation_required');
    status = await h.status('st2');
    assert.equal(status.completed, 0, 'unconfirmed action never replayed');
    assert.equal(status.recent.length, 0);

    // Stale observation cannot confirm; fresh same-frame observation can.
    const wrong = await h.bridge.call({
      op: 'confirm', key: h.key, sessionId: h.sessionId, runId: h.runId,
      observation: 'not-the-observation', screen: h.screen, allowed: h.allowed,
    });
    assert.deepEqual(wrong, {ok: false});
    const confirm = await h.bridge.call({
      op: 'confirm', key: h.key, sessionId: h.sessionId, runId: h.runId,
      observation: obs2.observation, screen: h.screen, allowed: h.allowed,
    });
    assert.deepEqual(confirm, {ok: true});
    const progress = await h.item('send');
    assert.equal((await h.answer(progress, {value: true})).closed, undefined);
    status = await h.status('st3');
    assert.equal(status.confirmation, false);
    assert.equal(status.unknown, null);
  } finally { h.close(); }
});

test('V20.1-13 switch_app exclusive through bridge keeps task and fresh observation', async () => {
  const h = world();
  try {
    await h.start();
    await h.open();
    await h.toolCall('goal-3', 'update_user_instruction', {
      run: h.runId, goal: 'switch goal', instruction: 'keep', constraints: '',
    });
    assert.deepEqual(JSON.parse((await h.sendItem()).content), {ok: true});
    const obs = await h.observe('obs-s');
    // Multi-step batch containing switch_app is invalid; no approval RPC.
    await h.toolCall('bad-batch', 'mobile_batch', {
      run: h.runId, observation: obs.observation,
      steps: [{op: 'switch_app', target: OTHER}, {op: 'tap', target: 'Alpha'}],
    });
    const bad = JSON.parse((await h.sendItem()).content);
    assert.equal(bad.error, 'invalid');
    // Fresh observe then exclusive switch; native gesture RPC moves frame.
    const obs2 = await h.observe('obs-s2');
    await h.toolCall('switch-1', 'mobile_batch', {
      run: h.runId, observation: obs2.observation,
      steps: [{op: 'switch_app', target: OTHER}],
    });
    const approve = await h.item('approve');
    assert.equal((await h.answer(approve, {value: true})).closed, undefined);
    const grant = await h.item('grant');
    assert.equal((await h.answer(grant, {value: true})).closed, undefined);
    const gesture = await h.item('gesture');
    // After the switch, native reports the new foreground frame.
    h.screen = {app: OTHER, foreground: OTHER, targetId: 'other:1', pageId: 'op1', version: 1, rotation: 0};
    assert.equal((await h.answer(gesture, {value: {ok: true}, screen: h.screen})).closed, undefined);
    const revoke = await h.item('revoke');
    assert.equal((await h.answer(revoke, {value: true})).closed, undefined);
    const result = JSON.parse((await h.sendItem()).content);
    assert.equal(result.ok, true);
    let status = await h.status('sw1');
    assert.equal(status.app, OTHER);
    assert.equal(status.previousApp, APP);
    assert.equal(status.goal, 'switch goal');
    assert.equal(status.instructions[0], 'keep');
    assert.equal(status.completed, 1);
    assert.equal(status.recent.at(-1).op, 'switch_app');
    assert.equal(status.recent.at(-1).destination, OTHER);
    // Old target id cannot return as a new frame.
    h.screen = {app: APP, foreground: APP, targetId: 'main:1', pageId: 'p1', version: 1, rotation: 0};
    await h.toolCall('obs-retired', 'observe', {run: h.runId});
    const retired = JSON.parse((await h.sendItem()).content);
    assert.equal(retired.error, 'target_required');
  } finally { h.close(); }
});
