// SPDX-License-Identifier: AGPL-3.0-only
// Independent synthetic fixtures for V20 continuity acceptance.
// Imports product Node controllers but uses no real network, accounts or device data.
import {createSkydive} from '../../../android-node-probe/bunny-skydive.mjs';
import {setImmediate as tick} from 'node:timers/promises';

export const APP = 'test.app';
export const OTHER = 'test.other';
export const THIRD = 'test.third';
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

export function skydiveWorld({answer, step, screen, model = MODEL} = {}) {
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
    close: () => ctrl.close(),
  };
  return world;
}

export {tick};
