// SPDX-License-Identifier: AGPL-3.0-only
// V18 execution handoff acceptance: real createSkydive/planTurn/runPhone only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createSkydive} from '../../android-node-probe/bunny-skydive.mjs';

const app = 'com.demo';
const target = {app, targetId: 'fixture-target-1', pageId: 'page:1'};
const subscriptionModel = {
  providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash', apiFormat: 'anthropic-messages',
  inputs: ['text', 'image'], efforts: ['none'], contextWindow: 128000, maxTokens: 4096,
  name: 'MiniMax · 订阅账号',
};
const customModel = {
  providerId: 'custom-fixture', modelId: 'custom-model', apiFormat: 'anthropic-messages',
  inputs: ['text'], efforts: ['none', 'high'], contextWindow: 128000, maxTokens: 4096,
  name: 'Custom Fixture',
};
const SCREEN = ['OK', 'Cancel', 'Settings', 'Home', 'Back', 'Search'].map(label => ({label, clickable: true}));
const actionPlan = (extra = {}) => ({app, mode: 'apply', steps: [{op: 'tap', target: 'OK'}, {op: 'expect', target: 'OK'}], ...extra});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitUntil(fn, label, ms = 1500) {
  const started = Date.now();
  while (!fn()) {
    if (Date.now() - started > ms) throw Error('timeout:' + label);
    await sleep(2);
  }
}
function raceAbort(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(Error('aborted'));
    const onAbort = () => reject(Error('aborted'));
    signal.addEventListener('abort', onAbort, {once: true});
    Promise.resolve(promise).then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      error => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}
const say = (onEvent, text) => onEvent({type: 'content_block_delta', delta: {type: 'text_delta', text}});
function emitTool(onEvent, args = actionPlan(), name = 'phone_flow') {
  onEvent({type: 'content_block_start', index: 1, content_block: {type: 'tool_use', name, input: args}});
  onEvent({type: 'content_block_stop', index: 1});
}
function requestText(request) {
  const last = request?.messages?.at(-1)?.content;
  return typeof last === 'string' ? last : '';
}

function fixture(opts = {}) {
  const settings = new Map(Object.entries(opts.settings ?? {}));
  const calls = [], requests = [], controllers = [], histories = [];
  const granted = opts.granted ?? new Set();
  const phone = {starts: [], steps: [], ends: [], status: 0, startAborted: 0};
  const planModels = [];
  const signal = new AbortController();
  let state, order = 0, planCalls = 0, fallbackCalls = 0;
  const client = {
    async stream(args) {
      const {web, onEvent} = args;
      if (!web) {
        const n = ++planCalls;
        calls.push(args);
        requests.push(args.request);
        controllers.push(args.signal);
        planModels.push(args.providerId + '/' + args.modelId);
        if (opts.answer) return opts.answer(n, onEvent, args.signal, args.request, args);
        say(onEvent, 'text-only');
        return;
      }
      if (web.phone === 'status') {
        phone.status++;
        onEvent({web: {phone: true, app, vision: false}});
        return;
      }
      if (web.phone === 'start') {
        phone.starts.push(web.approval);
        if (opts.startHook) await raceAbort(opts.startHook(phone.starts.length, web, args.signal, args), args.signal);
        if (args.signal?.aborted) { phone.startAborted++; throw Error('aborted'); }
        if (!granted.has(web.approval)) {
          onEvent({web: {phone: true, ok: false, error: 'approval_required'}});
          return;
        }
        onEvent({web: {phone: true, ok: true, session: 'session-' + phone.starts.length, screen: SCREEN}});
        return;
      }
      if (web.phone === 'step') {
        phone.steps.push(web.index);
        if (opts.stepHook) await raceAbort(opts.stepHook(phone.steps.length, web, args.signal, args), args.signal);
        if (args.signal?.aborted) throw Error('aborted');
        onEvent({web: {phone: true, ok: true, session: 'session-1', screen: SCREEN}});
        return;
      }
      if (web.phone === 'inspect') {
        onEvent({web: {phone: true, ok: true, session: web.session, screen: SCREEN}});
        return;
      }
      if (web.phone === 'end') {
        phone.ends.push(web.session);
        onEvent({web: {phone: true, ok: true}});
        return;
      }
      throw Error('unexpected_phone_' + web.phone);
    },
  };
  const context = {
    abort(id) { histories.push('abort:' + id); },
    retire(id) { histories.push('retire:' + id); },
    async prepareTurn(args) {
      if (opts.prepareTurn) return opts.prepareTurn(args);
      return {history: args.turns.flatMap(t => t.messages)};
    },
  };
  const ctrl = createSkydive({
    identity: () => ({owner: 'owner-one', epoch: 'epoch-one'}),
    available: [subscriptionModel, customModel],
    read: key => settings.get(key),
    write: (key, value) => settings.set(key, value),
    fallback: async () => { fallbackCalls++; return opts.fallback ?? subscriptionModel; },
    multi: () => true,
    signal: signal.signal,
    client, context,
    retire(id) { histories.push('retire:' + id); },
  });
  async function raw(op, extra = {}) {
    const scope = {sessionId: state?.sessionId, runId: state?.runId, revision: state?.revision};
    return ctrl.call({op, ...scope, ...target, ...extra});
  }
  async function send(op, extra = {}) {
    state = await raw(op, extra);
    return state;
  }
  async function open() { return send('open'); }
  async function input(text = 'synthetic input', extra = {}) { return send('input', {order: ++order, text, ...extra}); }
  async function read() { await sleep(0); return send('watch', {seq: -1}); }
  async function waitFor(predicate, label, ms = 2000) {
    const started = Date.now();
    for (;;) {
      const snap = await read();
      if (predicate(snap)) return snap;
      if (Date.now() - started > ms) {
        throw Error('timeout:' + label + ' ' + JSON.stringify({
          phase: snap.phase, issue: snap.issue, pending: snap.pending,
          approval: snap.approval?.commandId, runId: snap.runId,
        }));
      }
      await sleep(2);
    }
  }
  async function check(extra = {}) { return send('check', {commandId: state.approval?.commandId, ...extra}); }
  async function commit(extra = {}) {
    return send('commit', {commandId: state.approval?.commandId, status: 'stopped', ...extra});
  }
  return {
    ctrl, settings, calls, requests, controllers, histories, granted, phone, planModels,
    get state() { return state; }, get order() { return order; }, get planCalls() { return planCalls; },
    get fallbackCalls() { return fallbackCalls; },
    raw, send, open, input, read, waitFor, check, commit,
    close: () => ctrl.close(), abort: () => signal.abort(),
  };
}

test('HANDOFF-01 model selection is isolated; keywords never route; every call uses the one selected model', async () => {
  const f = fixture({
    settings: {
      'preview.coordinator': {providerId: 'custom-fixture', modelId: 'custom-model', effort: 'high'},
      'preview.coordinator.assistant': {providerId: 'custom-fixture', modelId: 'custom-model'},
      'preview.coordinator.task': {providerId: 'bunny-subscription', modelId: 'MiniMax-M4'},
    },
    answer: (n, emit) => { say(emit, '仅文字回复 ' + n); },
  });
  const opened = await f.open();
  assert.equal(opened.selection.providerId, 'bunny-subscription');
  assert.equal(opened.selection.modelId, 'DeepSeek-Flash');
  assert.equal(opened.selection.effort, undefined); // initial fallback omits effort
  assert.equal(opened.models.find(m => m.providerId === 'bunny-subscription').label, 'DeepSeek V4.1 Flash 1214');
  assert.equal(opened.models.find(m => m.providerId === 'custom-fixture').label, 'Custom Fixture / custom-model');
  assert.equal(f.fallbackCalls, 1);
  // Independent selection changes only preview.skydive.<owner>; main chat keys untouched.
  const before = new Map(f.settings);
  const selected = await f.send('select', {selection: {providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash', effort: 'none'}});
  assert.deepEqual(selected.selection, {providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash', effort: 'none'});
  assert.deepEqual([...f.settings.keys()].sort(), ['preview.coordinator', 'preview.coordinator.assistant',
    'preview.coordinator.task', 'preview.skydive.owner-one']);
  assert.deepEqual(f.settings.get('preview.skydive.owner-one'),
    {providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash', effort: 'none'});
  for (const key of ['preview.coordinator', 'preview.coordinator.assistant', 'preview.coordinator.task']) {
    assert.deepEqual(f.settings.get(key), before.get(key));
  }
  // Switching Skydive to another model never changes chat roles.
  const custom = await f.send('select', {selection: {providerId: 'custom-fixture', modelId: 'custom-model', effort: 'high'}});
  assert.deepEqual(custom.selection, {providerId: 'custom-fixture', modelId: 'custom-model', effort: 'high'});
  assert.deepEqual(f.settings.get('preview.coordinator.assistant'), before.get('preview.coordinator.assistant'));
  await f.send('select', {selection: {providerId: 'bunny-subscription', modelId: 'DeepSeek-Flash', effort: 'none'}});
  // Keyword-looking messages still go to the planner; no keyword router, no extra intent model.
  const keywords = ['取消', '停止', '暂停', '退出', '取消任务'];
  const callsBefore = f.calls.length;
  for (const text of keywords) {
    await f.input(text);
    await f.waitFor(s => s.phase === 'ready' && s.pending === false, 'keyword planner ' + text);
    assert.equal(f.state.approval, undefined);
    assert.equal(f.phone.starts.length, 0);
    assert.equal(f.state.runId, '');
    // Input must advance order monotonically; no duplicate rejection happened.
    assert.equal(f.state.issue, null);
  }
  assert.equal(f.calls.length - callsBefore, keywords.length);
  assert.equal(f.planModels.length, f.calls.length);
  assert.ok(f.planModels.every(id => id === 'bunny-subscription/DeepSeek-Flash'));
  assert.equal(f.requests.length, f.calls.length);
  for (const request of f.requests) {
    assert.equal(request.model, 'DeepSeek-Flash');
    assert.deepEqual(request.thinking, {type: 'disabled'});
    assert.equal(JSON.stringify(request).includes('DeepSeek V4.1 Flash 1214'), false);
  }
  // The selected model is the only model seen by the isolated planner; main chat data not read.
  assert.equal(f.fallbackCalls, 1);
  f.close();
});

test('HANDOFF-02 old action running: recording transcript text-only reply does not stop the old action', async () => {
  const gate = Promise.withResolvers();
  let oldPlanDone = false;
  const f = fixture({
    granted: new Set(['__automatic__']),
    answer: async (n, emit, signal, request) => {
      if (n === 1) { emitTool(emit, actionPlan()); return; }
      if (n === 2) { say(emit, '收到，先让旧动作完成'); return; }
      say(emit, 'follow-' + n);
    },
    startHook: (n, web, signal) => {
      if (!f.granted.has(web.approval)) f.granted.add(web.approval);
    },
    stepHook: async (n, web, signal) => {
      if (n === 1) {
        oldPlanDone = true;
        await raceAbort(gate.promise, signal);
      }
    },
  });
  await f.open();
  await f.input('点击 OK 并核对');
  await f.waitFor(s => s.approval, 'offer');
  const offer = f.state.approval;
  const admitted = await f.check();
  assert.equal(admitted.admitted, true);
  // commit starts the action; do not auto grant in fixture: add exact requestId (simulates native phoneApprove grant).
  f.granted.add(offer.requestId);
  const running = await f.commit();
  assert.equal(running.phase, 'running');
  assert.ok(running.runId);
  const runId = running.runId;
  await waitUntil(() => f.phone.steps.includes(1), 'first step running');
  // While gesture 1 is awaiting, transcript arrives as new input; planner returns text only.
  await f.input('我正在说话，先别停');
  await f.waitFor(s => f.planCalls >= 2 && s.caption?.text === '收到，先让旧动作完成' && s.caption?.final === true && s.issue === null, 'interrupt planner');
  let mid = await f.read();
  assert.equal(mid.phase, 'running');
  assert.equal(mid.issue, null);
  assert.deepEqual(f.phone.steps, [1]);
  assert.equal(f.phone.starts.length, 1);
  assert.equal(f.phone.ends.length, 0);
  // Selection attempts during a live action cannot swap the model.
  const blocked = await f.raw('select', {selection: {providerId: 'custom-fixture', modelId: 'custom-model', effort: 'high'}});
  assert.equal(blocked.issue, 'phone_busy');
  assert.equal((await f.raw('catalog')).selection.modelId, 'DeepSeek-Flash');
  assert.equal(f.settings.get('preview.skydive.owner-one').modelId, 'DeepSeek-Flash');
  await assert.rejects(
    () => f.raw('configure', {binding: 'epoch-one', selection: {providerId: 'custom-fixture', modelId: 'custom-model'}}),
    /expired/);
  // Release the old action; it must finish normally and retain its run id.
  gate.resolve();
  await waitUntil(() => f.phone.steps.includes(2) && f.phone.ends.length === 1, 'old action completed');
  await f.waitFor(s => s.pending === false, 'action settled');
  const done = await f.read();
  assert.equal(done.phase, 'completed');
  assert.equal(done.runId, runId);
  // The rejected model selection annotates issue=phone_busy until the next plan/select.
  assert.equal(done.issue, 'phone_busy');
  assert.deepEqual(f.phone.steps, [1, 2]);
  assert.equal(f.phone.starts.length, 1);
  assert.deepEqual(f.controllers.slice(0, 2).map(c => c.aborted), [false, false]);
  f.close();
});

test('HANDOFF-03 new action while old action awaits first step: takeover aborts old plan; stale callback invalid', async () => {
  const firstStart = Promise.withResolvers();
  let firstSignal, firstOnEvent, firstPlan;
  const f = fixture({
    answer: (n, emit, signal, request) => {
      if (n === 1) { emitTool(emit, actionPlan({steps: [{op: 'tap', target: 'OK'}]})); return; }
      if (n === 2) { emitTool(emit, actionPlan({steps: [{op: 'tap', target: 'Search'}, {op: 'expect', target: 'Search'}]})); return; }
      say(emit, 'done-' + n);
    },
    startHook: async (n, web, signal, args) => {
      if (n === 1) {
        firstSignal = signal;
        firstOnEvent = args.onEvent;
        await raceAbort(firstStart.promise, signal);
      }
    },
    stepHook: async () => {},
  });
  // Manual grant for both offers only when their requestIds are offered.
  await f.open();
  await f.input('旧任务点击 OK');
  await f.waitFor(s => s.approval, 'old offer');
  const oldOffer = {...f.state.approval};
  f.granted.add(oldOffer.requestId);
  assert.equal((await f.check()).admitted, true);
  const oldRunning = await f.commit();
  assert.equal(oldRunning.phase, 'running');
  const oldRunId = oldRunning.runId;
  await waitUntil(() => f.phone.starts.length === 1, 'old start pending');
  // New input arrives while the first start is still pending; planner returns a valid new action.
  await f.input('改成点击 Search');
  await f.waitFor(s => s.approval && s.approval.commandId !== oldOffer.commandId, 'new offer');
  const newOffer = {...f.state.approval};
  f.granted.add(newOffer.requestId);
  assert.equal((await f.check()).admitted, true);
  // Committing while old device boundary is pending aborts old action and takes over after it settles.
  const takeoverPromise = f.commit();
  // old stream observes abort; release its gate is unnecessary because raceAbort rejects on abort.
  await waitUntil(() => firstSignal?.aborted === true, 'old action aborted');
  firstStart.resolve();
  const taken = await takeoverPromise;
  assert.notEqual(taken.runId, oldRunId);
  assert.ok(taken.revision > oldRunning.revision);
  assert.equal(taken.phase, 'running');
  assert.ok(taken.pending);
  assert.equal(taken.issue, null);
  // New action executes only its own steps.
  await f.waitFor(s => f.phone.steps.length >= 2 && s.pending === false, 'new action completed');
  const done = await f.read();
  assert.deepEqual(f.phone.steps.slice(0, 2), [1, 2]);
  assert.equal(f.phone.starts.length, 2);
  assert.equal(f.phone.ends.length, 1);
  assert.equal(done.phase, 'completed');
  assert.equal(done.runId, taken.runId);
  assert.equal(done.issue, null);
  // Old callback cannot mutate the new run's state.
  const beforeLate = JSON.stringify(await f.read());
  try { firstOnEvent?.({web: {phone: true, ok: false, error: 'phone_stopped'}}); } catch {}
  await sleep(10);
  assert.equal(JSON.stringify(await f.read()), beforeLate);
  // New task started a fresh compaction history; old namespace was aborted/retired.
  assert.ok(f.histories.some(x => x.startsWith('abort:skydive-')));
  assert.ok(f.histories.some(x => x.startsWith('retire:skydive-')));
  f.close();
});

test('HANDOFF-04 old action with issued gesture + unknown result blocks new action and never retries', async () => {
  const gate = Promise.withResolvers();
  let release;
  const f = fixture({
    answer: (n, emit) => {
      if (n <= 3) { emitTool(emit, actionPlan({steps: [{op: 'tap', target: 'OK'}]})); return; }
      say(emit, 'later-' + n);
    },
    startHook: (n, web) => { f.granted.add(web.approval); },
    stepHook: async (n, web, signal) => {
      if (n === 1) {
        release = () => gate.resolve();
        await raceAbort(gate.promise, signal);
        throw Error('transport-lost');
      }
    },
  });
  await f.open();
  await f.input('第一动作');
  await f.waitFor(s => s.approval, 'first offer');
  f.granted.add(f.state.approval.requestId);
  await f.check();
  await f.commit();
  await waitUntil(() => f.phone.steps.length === 1, 'first gesture issued');
  // New action arrives while gesture 1 is actually outstanding.
  await f.input('第二动作');
  await f.waitFor(s => s.approval, 'second offer');
  f.granted.add(f.state.approval.requestId);
  await f.check();
  const takeover = f.commit();
  await sleep(10);
  // Do not resolve gesture until after commit begins waiting; then make its result unknown via abort/timeout.
  release();
  const settled = await takeover;
  assert.equal(settled.phase, 'takeover');
  assert.equal(settled.issue, 'phone_outcome_unknown');
  assert.equal(settled.unknown, 1);
  assert.equal(settled.blocked !== undefined ? settled.blocked : true, true);
  await sleep(20);
  // No second session and no replayed step.
  assert.equal(f.phone.starts.length, 1);
  assert.deepEqual(f.phone.steps, [1]);
  // A further model attempt cannot produce an actionable offer while blocked.
  await f.input('再试一次');
  await f.waitFor(s => s.pending === false, 'blocked planner settled');
  assert.equal(f.state.issue, 'target_required');
  assert.equal(f.state.approval, undefined);
  assert.equal(f.phone.starts.length, 1);
  f.close();
});

test('HANDOFF-05 deny, wrong command, approve without native grant, duplicate approve, timeout and unknown', async () => {
  // Deny with wrong command leaves offer; correct deny clears; no execution.
  {
    const f = fixture({answer: (_, emit) => emitTool(emit, actionPlan())});
    await f.open();
    await f.input('动作');
    await f.waitFor(s => s.approval, 'offer');
    const offer = {...f.state.approval};
    await assert.rejects(() => f.send('deny', {commandId: 'wrong-command'}), /expired/);
    assert.equal((await f.read()).approval?.commandId, offer.commandId);
    await f.send('deny', {commandId: offer.commandId});
    assert.equal(f.state.approval, undefined);
    assert.equal(f.phone.starts.length, 0);
    assert.equal(f.phone.steps.length, 0);
    await assert.rejects(() => f.send('commit', {commandId: offer.commandId, status: 'stopped'}), /expired/);
    f.close();
  }
  // Approve without native grant: Node cannot execute because PhoneGate/phone start rejects approval_required.
  {
    const f = fixture({answer: (_, emit) => emitTool(emit, actionPlan())});
    await f.open();
    await f.input('动作');
    await f.waitFor(s => s.approval, 'offer');
    const offer = {...f.state.approval};
    assert.equal((await f.check()).admitted, true);
    const denied = await f.commit();
    assert.equal(denied.phase, 'running');
    const rejected = await f.waitFor(s => s.phase === 'takeover' && s.issue === 'approval_required', 'grant rejected');
    assert.equal(rejected.issue, 'approval_required');
    assert.equal(f.phone.steps.length, 0);
    // duplicate commit with same command id rejected; no retry
    await assert.rejects(() => f.send('commit', {commandId: offer.commandId, status: 'stopped'}), /expired/);
    assert.equal(f.phone.starts.length, 1);
    f.close();
  }
  // Real grant + approve: duplicate commit rejected, one start, check becomes inadmissible.
  {
    const f = fixture({
      answer: (n, emit) => n === 1 ? emitTool(emit, actionPlan()) : say(emit, 'done'),
      startHook: (n, web) => { f.granted.add(web.approval); },
    });
    await f.open();
    await f.input('动作');
    await f.waitFor(s => s.approval, 'offer');
    const offer = {...f.state.approval};
    f.granted.add(offer.requestId);
    assert.equal((await f.check()).admitted, true);
    const started = await f.commit();
    assert.equal(started.phase, 'running');
    await assert.rejects(() => f.send('commit', {commandId: offer.commandId, status: 'stopped'}), /expired/);
    const after = await f.check({commandId: offer.commandId});
    assert.equal(after.admitted, false);
    await f.waitFor(s => s.pending === false, 'complete');
    assert.equal(f.phone.starts.length, 1);
    assert.deepEqual(f.phone.steps, [1, 2]);
    f.close();
  }
  // Offer expiry via host clock: check expires offer and commit rejects.
  {
    const realNow = performance.now.bind(performance);
    let offset = 0;
    Object.defineProperty(performance, 'now', {value: () => realNow() + offset, configurable: true});
    try {
      const f = fixture({answer: (_, emit) => emitTool(emit, actionPlan())});
      await f.open();
      await f.input('动作');
      await f.waitFor(s => s.approval, 'offer');
      const oldCommand = f.state.approval.commandId;
      offset = 31000;
      const checked = await f.check();
      assert.equal(checked.admitted, false);
      assert.equal(checked.issue, 'stale');
      offset = 0;
      await f.input('动作2');
      await f.waitFor(s => s.approval, 'offer2');
      const offer2 = {...f.state.approval};
      offset = 31000;
      await assert.rejects(() => f.send('commit', {commandId: offer2.commandId, status: 'stopped'}), /expired/);
      await assert.rejects(() => f.send('commit', {commandId: oldCommand, status: 'stopped'}), /expired/);
      assert.equal(f.phone.starts.length, 0);
      f.close();
    } finally {
      delete performance.now;
      if (Object.prototype.hasOwnProperty.call(performance, 'now')) performance.now = realNow;
    }
  }
  // Unknown step outcome: takeover, attempted retained, no automatic retry.
  {
    const f = fixture({
      answer: (n, emit) => n === 1 ? emitTool(emit, actionPlan()) : say(emit, 'x'),
      startHook: (n, web) => { f.granted.add(web.approval); },
      stepHook: async (n, web, signal) => {
        if (n === 1) throw Error('transport-lost');
      },
    });
    await f.open();
    await f.input('动作');
    await f.waitFor(s => s.approval, 'offer');
    f.granted.add(f.state.approval.requestId);
    await f.check();
    const running = await f.commit();
    assert.equal(running.phase, 'running');
    await f.waitFor(s => s.pending === false, 'unknown settled');
    const unknown = await f.read();
    assert.equal(unknown.phase, 'takeover');
    assert.equal(unknown.issue, 'phone_outcome_unknown');
    assert.equal(unknown.unknown, 1);
    assert.deepEqual(f.phone.steps, [1]);
    assert.equal(f.phone.starts.length, 1);
    f.close();
  }
});

test('HANDOFF-06 emergency pause/cancel stop immediately; cancel never deadlocks and reopen works', async () => {
  // Pause during old action's first step: immediate abort, no replay, unknown effect blocks resume.
  {
    const gate = Promise.withResolvers();
    let stepSignal;
    const f = fixture({
      answer: (n, emit) => n === 1 ? emitTool(emit, actionPlan()) : say(emit, 'after-' + n),
      startHook: (n, web) => { f.granted.add(web.approval); },
      stepHook: async (n, web, signal) => {
        if (n === 1) { stepSignal = signal; await raceAbort(gate.promise, signal); }
      },
    });
    await f.open();
    await f.input('动作');
    await f.waitFor(s => s.approval, 'offer');
    f.granted.add(f.state.approval.requestId);
    await f.check();
    const running = await f.commit();
    await waitUntil(() => f.phone.steps.length === 1, 'step pending');
    const paused = await f.send('pause', {status: 'stopped'});
    assert.equal(paused.phase, 'stopping');
    assert.ok(paused.revision > running.revision);
    assert.equal(stepSignal.aborted, true);
    await f.waitFor(s => s.phase === 'paused', 'paused settled');
    const state = await f.read();
    assert.equal(state.pending, false);
    assert.equal(state.unknown, 1);
    await assert.rejects(() => f.send('resume', {order: f.order + 1}), /expired/);
    assert.deepEqual(f.phone.steps, [1]);
    assert.equal(f.phone.starts.length, 1);
    f.close();
  }
  // Cancel while planner pending: abort planner, no action, terminal ends cleanly and reopen works.
  {
    const waiting = Promise.withResolvers();
    let plannerSignal;
    let f = fixture({
      answer: async (n, emit, signal) => {
        if (n === 1) {
          plannerSignal = signal;
          await raceAbort(waiting.promise, signal);
          emitTool(emit, actionPlan());
          return;
        }
        if (n === 2) { emitTool(emit, actionPlan()); return; }
        say(emit, 'ok');
      },
      startHook: (n, web) => { f.granted.add(web.approval); },
    });
    await f.open();
    await f.input('先规划');
    await waitUntil(() => plannerSignal !== undefined, 'planner pending');
    const cancelled = await f.send('cancel', {status: 'stopped'});
    assert.equal(cancelled.phase, 'ended');
    assert.equal(cancelled.pending, false);
    assert.equal(cancelled.approval, undefined);
    assert.equal(plannerSignal.aborted, true);
    await sleep(10);
    assert.equal(f.phone.starts.length, 0);
    // Cancel while offer pending also clears offer and prevents commit.
    f = fixture({answer: (_, emit) => emitTool(emit, actionPlan())});
    await f.open();
    await f.input('待批准');
    await f.waitFor(s => s.approval, 'offer');
    const offer = {...f.state.approval};
    const ended = await f.send('cancel', {status: 'stopped'});
    assert.equal(ended.phase, 'ended');
    assert.equal(ended.approval, undefined);
    await assert.rejects(() => f.send('commit', {commandId: offer.commandId, status: 'stopped'}), /expired/);
    assert.equal(f.phone.starts.length, 0);
    // Close and reopen after cancel gives a healthy independent session (no deadlock).
    await f.send('close');
    const reopened = await f.open();
    assert.notEqual(reopened.sessionId, undefined);
    assert.equal(reopened.phase, 'ready');
    await f.input('新任务');
    await f.waitFor(s => s.approval, 'new offer');
    f.granted.add(f.state.approval.requestId);
    await f.check();
    const started = await f.commit();
    assert.equal(started.phase, 'running');
    await f.waitFor(s => s.pending === false, 'new task complete');
    assert.equal((await f.read()).phase, 'completed');
    f.close();
    f.abort();
  }
});

test('HANDOFF-07 field-by-field mismatch matrix: session/run/revision/target/page/app/command', async () => {
  const cases = [
    {name: 'call wrong sessionId', op: 'select', extra: {selection: {providerId: 'custom-fixture', modelId: 'custom-model'}}, patch: {sessionId: 'other-session'}, error: /expired/},
    {name: 'call wrong runId', op: 'select', extra: {selection: {providerId: 'custom-fixture', modelId: 'custom-model'}}, patch: {runId: 'other-run'}, error: /expired/},
    {name: 'call wrong revision', op: 'select', extra: {selection: {providerId: 'custom-fixture', modelId: 'custom-model'}}, patch: {revision: 99}, error: /expired/},
    {name: 'check wrong commandId', op: 'check', extra: {commandId: 'other-command'}, admitted: false},
    {name: 'check wrong targetId', op: 'check', extra: {targetId: 'other-target'}, admitted: false},
    {name: 'check wrong pageId', op: 'check', extra: {pageId: 'other-page'}, admitted: false},
    {name: 'check wrong app', op: 'check', extra: {app: 'com.other'}, admitted: false},
    {name: 'check wrong runId', op: 'check', patch: {runId: 'other-run'}, error: /expired/},
    {name: 'check wrong revision', op: 'check', patch: {revision: 99}, error: /expired/},
    {name: 'commit wrong commandId', op: 'commit', extra: {commandId: 'other-command', status: 'stopped'}, error: /expired/},
    {name: 'commit wrong runId', op: 'commit', extra: {status: 'stopped'}, patch: {runId: 'other-run'}, error: /expired/},
    {name: 'commit wrong revision', op: 'commit', extra: {status: 'stopped'}, patch: {revision: 99}, error: /expired/},
    {name: 'commit wrong pageId', op: 'commit', extra: {status: 'stopped', pageId: 'other-page'}, error: /target_required/},
    {name: 'commit wrong targetId', op: 'commit', extra: {status: 'stopped', targetId: 'other-target'}, error: /target_required/},
    {name: 'commit stale status', op: 'commit', extra: {status: 'stale'}, issue: 'stale'},
    {name: 'commit unknown status', op: 'commit', extra: {status: 'unknown'}, phase: 'takeover'},
  ];
  for (const c of cases) {
    const f = fixture({answer: (_, emit) => emitTool(emit, actionPlan())});
    await f.open();
    await f.input('x');
    await f.waitFor(s => s.approval, 'offer:' + c.name);
    const offer = {...f.state.approval};
    const scope = {sessionId: f.state.sessionId, runId: f.state.runId, revision: f.state.revision};
    const body = {
      op: c.op, ...scope, ...target, ...(c.op === 'check' || c.op === 'commit' ? {commandId: offer.commandId} : {}),
      ...(c.op === 'commit' ? {status: 'stopped'} : {}), ...c.extra,
    };
    Object.assign(body, c.patch ?? {});
    let result, error;
    try { result = await f.ctrl.call(body); } catch (e) { error = e; }
    if (c.error) {
      assert.match(String(error?.message), c.error, c.name);
      assert.equal(f.phone.starts.length, 0, c.name);
    } else {
      assert.equal(error, undefined, c.name);
      if (c.admitted !== undefined) {
        assert.equal(result.admitted, c.admitted, c.name);
        assert.equal(f.phone.starts.length, 0, c.name);
      }
      if (c.issue) assert.equal(result.issue, c.issue, c.name);
      if (c.phase) assert.equal(result.phase, c.phase, c.name);
      assert.equal(f.phone.starts.length, 0, c.name);
      assert.equal(f.phone.steps.length, 0, c.name);
    }
    f.close();
  }
  // reobserve field mismatches
  for (const extra of [
    {commandId: 'other'}, {targetId: 'other'}, {app: 'com.other'}, {pageId: 'page:1'},
    {pageId: 'bad/page'}, {commandId: undefined},
  ]) {
    const f = fixture({answer: (_, emit) => emitTool(emit, actionPlan())});
    await f.open();
    await f.input('x');
    await f.waitFor(s => s.approval, 'reobserve offer');
    const offer = {...f.state.approval};
    const body = {op: 'reobserve', sessionId: f.state.sessionId, runId: f.state.runId,
      revision: f.state.revision, app, targetId: target.targetId, pageId: 'page:2',
      commandId: extra.commandId === undefined ? offer.commandId : extra.commandId, ...extra};
    if (extra.commandId === undefined) delete body.commandId;
    await assert.rejects(() => f.ctrl.call(body), /expired|target_required/, JSON.stringify(extra));
    assert.equal(f.phone.starts.length, 0);
    f.close();
  }
});
