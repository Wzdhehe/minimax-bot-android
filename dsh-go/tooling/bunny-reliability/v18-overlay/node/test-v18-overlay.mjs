// SPDX-License-Identifier: AGPL-3.0-only
// V18 overlay host-side QA additions. Synthetic model/client/context only;
// real createSkydive / bunny-skydive-model modules are imported unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {createSkydive} from '../../../android-node-probe/bunny-skydive.mjs';
import {menu, pickModel, choice} from '../../../android-node-probe/bunny-skydive-model.mjs';

const app = 'test.fixture';
const model = {
  providerId: 'bunny-subscription',
  modelId: 'DeepSeek-Flash',
  apiFormat: 'anthropic-messages',
  inputs: ['image', 'text'],
  efforts: ['none', 'high'],
  contextWindow: 32000,
};
const plan = {app, mode: 'apply', steps: [{op: 'tap', target: 'A'}, {op: 'expect', target: 'B'}]};
const target = {app, targetId: 'fixture:1', pageId: 'page1'};
const say = text => ({type: 'content_block_delta', delta: {type: 'text_delta', text}});
function emitTool(emit, args = plan, name = 'phone_flow') {
  emit({type: 'content_block_start', index: 1, content_block: {type: 'tool_use', name, input: args}});
  emit({type: 'content_block_stop', index: 1});
}
function fixture(opts = {}) {
  const db = new Map(), requests = [], steps = [], sessions = [], controllers = [], epochs = [];
  let owner = 'one', epoch = 'one-1', n = 0;
  const signal = new AbortController();
  const available = opts.available ?? [model];
  const client = {
    async stream({web, request, signal: callSignal, onEvent}) {
      if (!web) {
        requests.push(request);
        controllers.push(callSignal);
        return opts.answer?.(requests.length, onEvent, callSignal);
      }
      if (web.phone === 'start') sessions.push(web.approval);
      if (web.phone === 'step') steps.push(web.index);
      if (web.phone === 'end') n--;
      onEvent({web: {phone: true, ok: true, app, vision: true, session: 'fixture',
        frame: '01234567-89ab-cdef-0123-456789abcdef', screen: ['A', 'B']}});
    },
  };
  const ctrl = createSkydive({
    identity: () => ({owner, epoch}),
    available,
    read: k => db.get(k),
    write: (k, v) => db.set(k, v),
    fallback: async () => opts.fallback ?? model,
    multi: () => true,
    signal: signal.signal,
    client,
    context: opts.context ?? {
      abort() {},
      async prepareTurn(a) { epochs.push(a.sessionId); return {history: a.turns.flatMap(t => t.messages)}; },
    },
    retire() {},
  });
  let state, order = 0;
  async function send(op, extra = {}) {
    const {sessionId, runId, revision} = state ?? {};
    state = await ctrl.call({op, sessionId, runId, revision, ...target, ...extra});
    return state;
  }
  return {
    send, db, requests, steps, sessions, controllers, epochs,
    input: (text = 'fixture', extra = {}) => send('input', {order: ++order, text, ...extra}),
    read: async () => { await tick(); return send('watch', {seq: -1}); },
    commit: () => send('commit', {commandId: state.approval.commandId, status: 'stopped'}),
    rotate: () => { epoch = 'two-1'; owner = 'two'; },
    close: () => ctrl.close(),
  };
}

test('idle for 60 virtual seconds and 30 open/close toggles issue zero host stream requests', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'setInterval']});
  const f = fixture();
  const first = await f.send('open');
  assert.ok(first.sessionId);
  const idle = await f.read();
  const seq = idle.seq;
  t.mock.timers.tick(60_000);
  await tick();
  const afterIdle = await f.read();
  assert.equal(afterIdle.seq, seq);
  assert.equal(afterIdle.caption, null);
  assert.equal(f.requests.length, 0, 'no model call while idle');
  await f.send('close');
  for (let i = 0; i < 30; i++) {
    const opened = await f.send('open');
    assert.ok(opened.sessionId);
    const watched = await f.send('watch', {seq: -1});
    assert.equal(watched.caption, null);
    const closed = await f.send('close');
    assert.equal(closed.closed, true);
  }
  t.mock.timers.tick(60_000);
  await tick();
  assert.equal(f.requests.length, 0);
  assert.equal(f.sessions.length, 0);
  assert.equal(f.db.size, 1, 'one scoped selection key reused across cycles');
});

test('empty catalog open keeps select_model issue visible to the native window', async () => {
  const empty = fixture({available: []});
  const opened = await empty.send('open');
  assert.deepEqual(opened.models, []);
  assert.equal(opened.selection, null);
  assert.equal(opened.issue, 'select_model');
  empty.close();
});

test('empty model blocks planning and no option is fabricated', async () => {
  const empty = fixture({available: []});
  const opened = await empty.send('open');
  assert.deepEqual(opened.models, []);
  assert.equal(opened.selection, null);
  await empty.input('hello');
  const snap = await empty.read();
  assert.equal(snap.issue, 'model_changed');
  assert.equal(empty.requests.length, 0);
  assert.equal(empty.sessions.length, 0);
  empty.close();
});

test('model effort is validated, omitted when default and not inherited across owners', async () => {
  assert.deepEqual(menu([]), []);
  assert.equal(pickModel([model], {providerId: model.providerId, modelId: model.modelId, effort: 'bogus'}), null);
  assert.deepEqual(choice({providerId: model.providerId, modelId: model.modelId, effort: ''}), {
    providerId: model.providerId, modelId: model.modelId,
  });
  const f = fixture();
  await f.send('open');
  await assert.rejects(f.send('select', {selection: {...model, effort: 'bogus'}}));
  const selected = await f.send('select', {selection: {...model, effort: 'none'}});
  assert.equal(selected.selection.effort, 'none');
  const observed = await f.read();
  assert.equal(observed.sessionId, selected.sessionId);
  assert.equal(f.requests.length, 0);
  f.rotate();
  await assert.rejects(f.send('input', {order: 1, text: 'old owner'}));
  const next = await f.send('open');
  assert.equal(next.selection.effort, undefined, 'new account starts without inherited effort');
  assert.equal(next.selection.providerId, model.providerId);
  assert.equal(f.db.size, 2);
  f.close();
});

test('target mismatch and page change close or reject before action or model call', async () => {
  const f = fixture({answer: () => {}});
  await f.send('open');
  await f.input('first');
  await f.read();
  const beforeReq = f.requests.length;
  await assert.rejects(f.input('wrong package', {targetId: 'elsewhere'}));
  assert.equal(f.requests.length, beforeReq);
  assert.equal(f.sessions.length, 0);
  const again = fixture({answer: (_, emit) => emitTool(emit)});
  await again.send('open');
  await again.input('plan');
  const offer = await again.read();
  assert.ok(offer.approval);
  await assert.rejects(again.send('commit', {commandId: offer.approval.commandId, status: 'stopped', pageId: 'changed'}));
  assert.equal(again.sessions.length, 0);
  assert.equal(again.steps.length, 0);
  // A fresh observation on the changed page needs a new read approval.
  await again.send('close');
  await again.send('open');
  await again.input('plan again');
  const second = await again.read();
  const moved = await again.send('reobserve', {pageId: 'page2', commandId: second.approval.commandId});
  assert.equal(moved.approval.read, true);
  assert.notEqual(moved.approval.commandId, second.approval.commandId);
  assert.equal(again.sessions.length, 0);
  again.close();
  f.close();
});
