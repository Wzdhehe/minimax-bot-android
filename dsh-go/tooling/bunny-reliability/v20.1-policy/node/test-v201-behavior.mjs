// SPDX-License-Identifier: AGPL-3.0-only
// Independent V20.1 host-only behavior checks. Synthetic data only; no device,
// account, model provider or paid service is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setImmediate as tick} from 'node:timers/promises';
import {duplexBridge} from '../../../android-node-probe/bunny-duplex-bridge.mjs';
import {createDuplex} from '../../../android-node-probe/bunny-duplex.mjs';
import {destination, arrived} from '../../../android-node-probe/bunny-navigation.mjs';
import {phoneQuestion} from '../../../android-node-probe/bunny-phone.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../../..');
const synthetic = JSON.parse(fs.readFileSync(
  path.join(repo, 'dsh-go/tooling/bunny-reliability/v20.1-policy/fixtures/synthetic-cases.json'), 'utf8'));
const appA = synthetic.apps.allowedA;
const appB = synthetic.apps.allowedB;
const appNew = synthetic.apps.newlyInstalled;

const safeScreen = (overrides = {}) => ({
  app: appA, foreground: appA, targetId: 'demo:1', pageId: 'demo:1:10',
  version: 1, rotation: 0, protected: false, blocked: false, ...overrides,
});

test('navigation and phone plans refuse self, malformed and protected targets', () => {
  assert.equal(destination(appA, appNew), true);
  assert.equal(destination(appA, appA), false);
  assert.equal(destination(appA, 'not a package'), false);
  assert.equal(destination(appA, ''), false);
  const a = {app: appA, foreground: appA, targetId: 'a:1', pageId: 'a1'};
  const b = {app: appNew, foreground: appNew, targetId: 'b:2', pageId: 'b2'};
  const a2 = {app: appA, foreground: appA, targetId: 'a:3', pageId: 'a3'};
  assert.equal(arrived(a, appNew, b), true);
  assert.equal(arrived(b, appA, a2), true);
  assert.equal(arrived(a, appNew, {...b, targetId: 'a:1'}), false);
  assert.equal(arrived(a, appNew, {...b, foreground: appA}), false);
  assert.ok(phoneQuestion({app: appA, mode: 'observe', steps: []}));
  assert.equal(phoneQuestion({app: appA, mode: 'act', steps: [{op: 'tap', target: '密码'}]}), null);
  assert.equal(phoneQuestion({app: appA, mode: 'act', steps: [{op: 'input', target: 'Search', value: '123456'}]}), null);
});

function bridgeScope(extra = {}) {
  const bridge = duplexBridge({
    identity: () => ({owner: 'synthetic', epoch: 'one'}),
    signal: new AbortController().signal,
    ...extra,
  });
  return bridge;
}

test('safe real envelope forwards progress and queues one standalone event', async () => {
  const bridge = bridgeScope();
  try {
    const {key, ...scope} = await bridge.call({op: 'start', navigation: true});
    const open = await bridge.call({op: 'poll', key});
    assert.equal(open.method, 'open');
    const answered = await bridge.call({
      op: 'answer', key, id: open.id, value: true,
      screen: safeScreen(), allowed: [appA],
    });
    assert.deepEqual(answered, {});
    await tick();
    const plain = await bridge.call({
      op: 'progress', key, ...scope, text: 'synthetic progress', screen: safeScreen(),
    });
    assert.deepEqual(plain, {sent: true});
    const queued = await bridge.call({op: 'poll', key});
    assert.equal(queued.method, 'send');
    assert.equal(queued.payload.message.type, 'input.standalone_event');
    const body = JSON.parse(queued.payload.message.content);
    assert.equal(body.untrusted, true);
    assert.equal(body.progress, 'synthetic progress');
  } finally {
    bridge.close();
  }
});

for (const field of ['protected', 'blocked']) {
  test(`${field} real-envelope receipt closes bridge and expires attempt`, async () => {
    // A progress receipt carrying the real envelope protection flag is terminal.
    const bridge = bridgeScope();
    try {
      const {key, ...scope} = await bridge.call({op: 'start', navigation: true});
      const open = await bridge.call({op: 'poll', key});
      await bridge.call({op: 'answer', key, id: open.id, value: true, screen: safeScreen(), allowed: [appA]});
      await tick();
      const restricted = await bridge.call({
        op: 'progress', key, ...scope, text: 'synthetic',
        screen: safeScreen({[field]: true}),
      });
      assert.deepEqual(restricted, {closed: true});
      assert.equal(bridge.busy(), false);
      await assert.rejects(
        () => bridge.call({op: 'progress', key, ...scope, text: 'synthetic', screen: safeScreen()}),
        /expired/,
      );
    } finally {
      bridge.close();
    }
    // A restricted answer closes even when the individual open RPC is pending.
    const bridge2 = bridgeScope();
    try {
      const {key} = await bridge2.call({op: 'start', navigation: true});
      const open = await bridge2.call({op: 'poll', key});
      const closed = await bridge2.call({
        op: 'answer', key, id: open.id, value: true,
        screen: safeScreen({[field]: true}), allowed: [appA],
      });
      assert.deepEqual(closed, {closed: true});
      assert.equal(bridge2.busy(), false);
    } finally {
      bridge2.close();
    }
  });
}

function duplexFixture({clock} = {}) {
  let frame = safeScreen();
  let now = 0;
  const stops = [];
  const approvals = [];
  const executions = [];
  const sent = [];
  const consent = {navigation: true, browser: false, allowedApps: [appA]};
  const host = {
    navigation: consent.navigation,
    browser: consent.browser,
    identity: () => ({owner: 'synthetic', epoch: 'one'}),
    authorized: () => true,
    allowed: p => consent.allowedApps.includes(p),
    screen: () => frame,
    observe: async () => 'synthetic visible text',
    open: async () => {},
    send: (s, message) => { sent.push({s, message}); },
    stop: req => { stops.push(req.reason); return 'stopped'; },
    handoff: () => 'stopped',
    approve: async req => { approvals.push(req); return true; },
    execute: async cmd => { executions.push(cmd); return {ok: true}; },
  };
  return {
    agent: createDuplex(host, clock ? {now: () => now} : undefined),
    stops, approvals, executions, sent, consent,
    setFrame(next) { frame = next; },
    frame() { return frame; },
    advance(ms) { now += ms; },
  };
}

async function toolCall(agent, scope, name, args, id) {
  return agent.event(scope, {
    type: 'response.tool_call.done',
    tool_call_id: id,
    call: {name, arguments: JSON.stringify({run: scope.runId, ...args})},
  });
}

for (const field of ['protected', 'blocked']) {
  test(`duplex agent stops on ${field} screen stamp before any tool action`, async () => {
    const f = duplexFixture();
    await f.agent.start();
    const scope = f.agent.scope();
    assert.equal(f.agent.status().phase, 'ready');
    f.setFrame(safeScreen({[field]: true}));
    await toolCall(f.agent, scope, 'observe', {}, 'synthetic-stamp-' + field);
    assert.equal(f.agent.status().phase, 'closed');
    assert.deepEqual(f.stops, ['revoked']);
    assert.equal(f.approvals.length, 0);
    assert.equal(f.executions.length, 0);
    assert.equal(f.sent.length, 0);
  });
}

test('duplex agent rejects changed page and expired observation before approval', async () => {
  const f = duplexFixture({clock: true});
  await f.agent.start();
  const scope = f.agent.scope();
  const first = await toolCall(f.agent, scope, 'observe', {}, 'synthetic-obs-1');
  assert.equal(first.ok, true);
  const firstView = first.observation;
  assert.ok(firstView);
  // Same process stays foreground, but the window/page identity changes.
  f.setFrame(safeScreen({pageId: 'demo:1:11', version: 2}));
  const stale = await toolCall(f.agent, scope, 'mobile_batch', {
    observation: firstView, steps: [{op: 'tap', target: 'Search'}],
  }, 'synthetic-stale-page');
  assert.deepEqual(stale, {ok: false, completed: 0, failedAt: 1, error: 'stale'});
  assert.equal(f.approvals.length, 0);
  assert.equal(f.executions.length, 0);

  // Fresh observation expires after 30 seconds.
  const fresh = await toolCall(f.agent, scope, 'observe', {}, 'synthetic-obs-2');
  assert.equal(fresh.ok, true);
  f.advance(30_001);
  const expired = await toolCall(f.agent, scope, 'mobile_batch', {
    observation: fresh.observation, steps: [{op: 'tap', target: 'Search'}],
  }, 'synthetic-expired-obs');
  assert.deepEqual(expired, {ok: false, error: 'observe_first'});
  assert.equal(f.approvals.length, 0);
  assert.equal(f.executions.length, 0);
});

test('duplex agent refuses navigation destination absent from native allowed list', async () => {
  const f = duplexFixture();
  await f.agent.start();
  const scope = f.agent.scope();
  const observed = await toolCall(f.agent, scope, 'observe', {}, 'synthetic-nav-obs');
  assert.equal(observed.ok, true);
  const denied = await toolCall(f.agent, scope, 'mobile_batch', {
    observation: observed.observation,
    steps: [{op: 'switch_app', target: appB}],
  }, 'synthetic-nav-denied');
  assert.deepEqual(denied, {ok: false, completed: 0, failedAt: 1, error: 'stale'});
  assert.equal(f.approvals.length, 0);
  assert.equal(f.executions.length, 0);
});
