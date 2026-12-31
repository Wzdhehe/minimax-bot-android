// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setImmediate as tick} from 'node:timers/promises';
import {createSkydive} from '../../../android-node-probe/bunny-skydive.mjs';
import {createDuplex} from '../../../android-node-probe/bunny-duplex.mjs';
import {destination, arrived} from '../../../android-node-probe/bunny-navigation.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../../..');
const synthetic = JSON.parse(fs.readFileSync(path.join(repo, 'dsh-go/tooling/bunny-reliability/v20-policy/fixtures/synthetic-cases.json'), 'utf8'));
const appA = synthetic.apps.allowedA;
const appB = synthetic.apps.allowedB;
const appNew = synthetic.apps.newlyInstalled;
const model = {providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash', apiFormat: 'anthropic-messages', inputs: ['image', 'text'], efforts: ['none', 'high']};
const plan = {app: appA, mode: 'apply', steps: [{op: 'tap', target: 'Search'}, {op: 'expect', target: 'Settings'}]};
const target = {app: appA, targetId: 'demo:1', pageId: 'page1'};
const say = text => ({type: 'content_block_delta', delta: {type: 'text_delta', text}});
function emitTool(emit, args = plan, name = 'phone_flow') {
  emit({type: 'content_block_start', index: 1, content_block: {type: 'tool_use', name, input: args}});
  emit({type: 'content_block_stop', index: 1});
}
function fixture(opts = {}) {
  const db = new Map(), requests = [], sessions = [];
  let owner = 'one', epoch = 'one-1';
  const signal = new AbortController();
  const client = {
    async stream({web, request, signal: callSignal, onEvent}) {
      if (!web) {
        requests.push(request);
        return opts.answer?.(requests.length, onEvent, callSignal);
      }
      if (web.phone === 'start') sessions.push(web.approval);
      onEvent({web: {phone: true, app: appA, vision: false, ok: true, session: 'fixture', screen: ['Search']}});
    }
  };
  const ctrl = createSkydive({
    identity: () => ({owner, epoch}), available: [model],
    read: k => db.get(k), write: (k, v) => db.set(k, v),
    fallback: async () => model, multi: () => true, signal: signal.signal, client,
    context: {abort() {}, async prepareTurn(a) { return {history: a.turns.flatMap(t => t.messages)}; }},
    retire() {}
  });
  let state, order = 0;
  async function send(op, extra = {}) {
    const {sessionId, runId, revision} = state ?? {};
    state = await ctrl.call({op, sessionId, runId, revision, ...target, ...extra});
    return state;
  }
  return {
    send, db, requests, sessions,
    input: (text = 'synthetic', extra = {}) => send('input', {order: ++order, text, ...extra}),
    read: async () => { await tick(); return send('watch', {seq: -1}); },
    close: ctrl.close,
  };
}

test('ordinary same-package window change retires old approval without changing targetId', async () => {
  const f = fixture({answer: (_, emit) => emitTool(emit)});
  await f.send('open');
  await f.input('first', {navigation: true});
  const old = (await f.read()).approval;
  assert.ok(old, 'synthetic plan must produce an approval offer');
  const window2 = {...target, navigation: true, pageId: 'page-window-2'};
  const next = await f.send('foreground', window2);
  assert.equal(next.approval, undefined);
  const stale = await f.send('check', {...window2, commandId: old.commandId});
  assert.equal(stale.admitted, false);
  const retry = await f.input('second', window2);
  assert.equal(retry.approval?.read, true);
  assert.equal(retry.approval?.targetId, target.targetId);
  assert.equal(retry.approval?.pageId, 'page-window-2');
  assert.equal(f.sessions.length, 0);
  f.close();
});

test('synthetic new package and A -> B -> A destination proofs', () => {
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
});

test('duplex controller keeps one session across A -> B -> A and rejects the old observation', async () => {
  const actions = [];
  const sent = [];
  let frame = {app: appA, foreground: appA, targetId: 'a:1', pageId: 'a1', version: 1, rotation: 0};
  const host = {
    navigation: true, browser: false,
    identity: () => ({owner: 'synthetic', epoch: 'one'}),
    authorized: () => true,
    allowed: p => p === appA || p === appB,
    screen: () => frame,
    observe: async () => 'synthetic untrusted window text',
    open: async () => {},
    send: (s, message) => sent.push({s, message}),
    stop: s => { actions.push('stop'); return 'stopped'; },
    handoff: () => 'stopped',
    approve: () => true,
    execute: async cmd => {
      actions.push(cmd.op);
      if (cmd.op === 'switch_app') {
        const dest = cmd.params.target;
        frame = {app: dest, foreground: dest, targetId: dest + ':next-' + actions.length, pageId: 'p-' + actions.length, version: frame.version + 1, rotation: 0};
      }
      return {ok: true};
    }
  };
  const agent = createDuplex(host);
  await agent.start();
  const scope = agent.scope();
  let n = 0;
  const call = (name, args = {}) => agent.event(scope, {
    type: 'response.tool_call.done', tool_call_id: 'synthetic-' + (++n),
    call: {name, arguments: JSON.stringify({run: scope.runId, ...args})}
  });
  const observe = async () => (await call('observe')).observation;
  const o1 = await observe();
  const sw1 = await call('mobile_batch', {observation: o1, steps: [{op: 'switch_app', target: appB}]});
  assert.equal(sw1.ok, true);
  assert.equal(agent.status().app, appB);
  const stale = await call('mobile_batch', {observation: o1, steps: [{op: 'switch_app', target: appA}]});
  assert.equal(stale.error, 'observe_first');
  const o2 = await observe();
  const sw2 = await call('mobile_batch', {observation: o2, steps: [{op: 'switch_app', target: appA}]});
  assert.equal(sw2.ok, true);
  assert.equal(agent.status().app, appA);
  assert.equal(agent.status().phase, 'ready');
  assert.deepEqual(actions.filter(x => x === 'switch_app').length, 2);
  assert.ok(sent.length >= 2);
  agent.stop();
});
