// SPDX-License-Identifier: AGPL-3.0-only
// Independent synthetic fixtures for V20.1 continuity acceptance (Node).
// Imports product Node controllers, uses only synthetic data and local fakes.
import {createSkydive} from '../../../android-node-probe/bunny-skydive.mjs';
import {setImmediate as tick} from 'node:timers/promises';

export const APP = 'test.app';
export const OTHER = 'test.other';
export const THIRD = 'test.third';
export const FOURTH = 'test.fourth';
export const MODEL = {
  providerId: 'synthetic-provider',
  modelId: 'synthetic-model',
  apiFormat: 'anthropic-messages',
  inputs: ['text'],
  efforts: [],
  contextWindow: 100000,
  maxOutputTokens: 1024,
};

export const say = (emit, text) =>
  emit({type: 'content_block_delta', delta: {type: 'text_delta', text}});

export const tool = (emit, name, args) => {
  emit({type: 'content_block_start', index: 1, content_block: {type: 'tool_use', name, input: args}});
  emit({type: 'content_block_stop', index: 1});
};

export function skydiveWorld({answer, step, screen, model = MODEL, navigation = true} = {}) {
  const db = new Map();
  const requests = [];
  const steps = [];
  const epochs = [];
  const sessions = [];
  const controllers = [];
  let owner = 'synthetic-owner';
  let epoch = 'synthetic-1';
  let open = 0;
  const signal = new AbortController();
  const client = {
    async stream(args) {
      const {web, request, signal: streamSignal, onEvent} = args;
      if (!web) {
        requests.push(request);
        controllers.push(streamSignal);
        if (answer) return answer(requests.length, onEvent, streamSignal, request);
        return;
      }
      if (web.phone === 'start') {
        sessions.push(web.approval);
        open++;
      }
      if (web.phone === 'step') {
        steps.push({index: web.index, session: web.session});
        if (step) await step(steps.length, streamSignal, web);
      }
      if (web.phone === 'end') open--;
      onEvent({
        web: {
          phone: true,
          app: web.app ?? APP,
          vision: false,
          ok: true,
          session: web.session ?? 'synthetic-session',
          screen: screen ? screen() : ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'],
        },
      });
    },
  };
  const context = {
    aborted: 0,
    abort() { this.aborted++; },
    async prepareTurn(a) {
      epochs.push(a.sessionId);
      return {history: a.turns.flatMap(t => t.messages)};
    },
  };
  const ctrl = createSkydive({
    identity: () => ({owner, epoch}),
    available: [model],
    read: k => db.get(k),
    write: (k, v) => db.set(k, v),
    fallback: async () => model,
    client,
    context,
    retire() {},
    multi: () => true,
    signal: signal.signal,
  });
  const world = {
    ctrl, db, requests, steps, epochs, sessions, controllers, context,
    frame: {app: APP, targetId: 'main:1', pageId: 'p1'},
    state: undefined,
    order: 0,
    answer, model,
    rotate(nextOwner = 'synthetic-owner', nextEpoch = 'synthetic-2') {
      owner = nextOwner;
      epoch = nextEpoch;
    },
    send: async (op, extra = {}) => {
      const {sessionId, runId, revision} = world.state ?? {};
      world.state = await ctrl.call({
        protocol: 2, op, sessionId, runId, revision, ...world.frame, ...extra,
      });
      return world.state;
    },
    sendNoProtocol: async (op, extra = {}) => {
      const {sessionId, runId, revision} = world.state ?? {};
      world.state = await ctrl.call({
        op, sessionId, runId, revision, ...world.frame, ...extra,
      });
      return world.state;
    },
    read: async () => {
      await tick();
      return world.send('watch', {seq: -1});
    },
    input: (text = 'fixture', extra = {}) =>
      world.send('input', {order: ++world.order, text, ...extra}),
    commit: (extra = {}) =>
      world.send('commit', {commandId: world.state?.approval?.commandId, status: 'stopped', ...extra}),
    check: (extra = {}) =>
      world.send('check', {commandId: world.state?.approval?.commandId, ...extra}),
    deny: (extra = {}) =>
      world.send('deny', {commandId: world.state?.approval?.commandId, ...extra}),
    close: () => ctrl.close(),
  };
  return world;
}

export async function waitForState(w, predicate, tries = 80) {
  let s = await w.send('watch', {seq: -1});
  for (let i = 0; i < tries; i++) {
    if (predicate(s)) return s;
    await tick();
    s = await w.send('watch', {seq: -1});
  }
  return s;
}

export async function taskWorld(script, opts = {}) {
  const w = skydiveWorld({
    ...opts,
    answer(n, emit, signal, request) {
      const step = script[n - 1];
      if (typeof step === 'function') return step(n, emit, signal, request, w);
      if (step?.__switch) return tool(emit, 'switch_app', {target: step.target});
      if (step?.__say) return say(emit, step.__say);
      if (step) return tool(emit, 'phone_flow', step);
      return say(emit, 'done');
    },
  });
  const first = await w.send('open');
  if (!first.sessionId) throw new Error('session not opened');
  await w.input('keep this goal', {navigation: true});
  const offer = await waitForState(w, s => !!s.approval);
  if (!offer.approval) throw new Error('first action approval expected');
  return w;
}

export const actTap = {app: APP, mode: 'act', steps: [{op: 'tap', target: 'Alpha'}]};
export const actTapOn = target => ({app: APP, mode: 'act', steps: [{op: 'tap', target}]});
export const switchTo = target => ({__switch: true, target});

export {tick};
