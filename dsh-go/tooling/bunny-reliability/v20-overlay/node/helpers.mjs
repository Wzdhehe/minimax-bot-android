// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic-only fixture for independent V20 overlay/controller QA.
// No accounts, network, device or paid service are used.
import {setImmediate as tick} from 'node:timers/promises';
import {createSkydive} from '../../../android-node-probe/bunny-skydive.mjs';

export const APP = 'qa.synthetic.one';
export const APP2 = 'qa.synthetic.two';
export const MODEL = {
  providerId: 'qa-synthetic',
  modelId: 'qa-model',
  apiFormat: 'anthropic-messages',
  inputs: ['image', 'text'],
  efforts: ['none', 'high'],
};
export const PLAN = {app: APP, mode: 'apply', steps: [{op: 'tap', target: 'A'}, {op: 'expect', target: 'B'}]};
export const say = (text) => ({type: 'content_block_delta', delta: {type: 'text_delta', text}});
export function emitTool(emit, args = PLAN) {
  emit({type: 'content_block_start', index: 1, content_block: {type: 'tool_use', name: 'phone_flow'}});
  emit({type: 'content_block_delta', index: 1, delta: {type: 'input_json_delta', partial_json: JSON.stringify(args)}});
  emit({type: 'content_block_stop', index: 1});
}

export function fixture(options = {}) {
  const db = new Map();
  const requests = [];
  const steps = [];
  const sessions = [];
  let owner = options.owner ?? 'qa-owner';
  let epoch = options.epoch ?? 'qa-epoch-1';
  const signal = new AbortController();
  const client = {
    async stream({web, request, signal: callSignal, onEvent}) {
      if (!web) {
        requests.push(request);
        return options.answer?.(requests.length, onEvent, callSignal);
      }
      if (web.phone === 'start') sessions.push({op: 'start', approval: web.approval, plan: web.plan});
      if (web.phone === 'step') {
        steps.push({index: web.index, session: web.session});
        await options.step?.(web.index, steps.length, callSignal);
      }
      if (web.phone === 'end') sessions.push({op: 'end', session: web.session});
      onEvent({web: {phone: true, app: web.app ?? APP, vision: true, ok: true, session: 'qa-session',
        screen: options.screen ?? ['A', 'B'], frame: '01234567-89ab-cdef-0123-456789abcdef'}});
    },
  };
  let state;
  let order = 0;
  let target = {app: APP, targetId: 'qa:1', pageId: 'page-1'};
  const ctrl = createSkydive({
    identity: () => ({owner, epoch}),
    available: [MODEL],
    read: (k) => db.get(k),
    write: (k, v) => db.set(k, v),
    fallback: async () => MODEL,
    multi: () => true,
    signal: signal.signal,
    client,
    context: options.context ?? {
      abort() {},
      async prepareTurn(a) { return {history: a.turns.flatMap((t) => t.messages)}; },
    },
    retire() {},
  });
  async function send(op, extra = {}) {
    const scope = state ?? {};
    const body = {op, sessionId: scope.sessionId, runId: scope.runId, revision: scope.revision, ...target, ...extra};
    state = await ctrl.call(body);
    return state;
  }
  async function waitFor(predicate, attempts = 200) {
    let latest = state;
    for (let i = 0; i < attempts; i++) {
      await tick();
      latest = await send('watch', {seq: -1});
      if (predicate(latest)) return latest;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('waitFor_timeout:' + JSON.stringify(latest));
  }
  return {
    ctrl, db, requests, steps, sessions,
    get state() { return state; },
    set target(value) { target = value; },
    get target() { return target; },
    send,
    open: () => send('open'),
    input: (orderNumber, text = 'synthetic goal', extra = {}) =>
      send('input', {order: orderNumber, text, ...extra}),
    nextOrder: () => ++order,
    watch: () => send('watch', {seq: -1}),
    read: async () => { await tick(); return send('watch', {seq: -1}); },
    pause: (status = 'stopped') => send('pause', {status}),
    foreground: (next, extra = {}) => {
      target = {...next};
      return send('foreground', {...next, navigation: true, ...extra});
    },
    resume: (orderNumber, extra = {}) => send('resume', {order: orderNumber, ...extra}),
    commit: (status = 'stopped', extra = {}) =>
      send('commit', {commandId: state?.approval?.commandId, status, ...extra}),
    waitFor,
    rotate(nextOwner = 'qa-owner-2', nextEpoch = 'qa-epoch-2') { owner = nextOwner; epoch = nextEpoch; },
    close: () => ctrl.close(),
  };
}

export async function completeSyntheticTask(f) {
  await f.open();
  const first = f.nextOrder();
  await f.input(first, 'synthetic completed task');
  await f.waitFor((s) => !!s.approval);
  await f.commit('stopped');
  const done = await f.waitFor((s) => s.phase === 'completed' && !s.pending);
  return {first, done};
}
