// SPDX-License-Identifier: AGPL-3.0-only
// Independent synthetic host for the real Node full-duplex controller.
import {createDuplex} from '../../../android-node-probe/bunny-duplex.mjs';

export const APP = 'test.app';
export const OTHER = 'test.other';
export const THIRD = 'test.third';
export const TAP = {op: 'tap', target: 'Alpha'};

export function duplexWorld(opts = {}) {
  let time = 0;
  let seq = 0;
  const frame = {
    app: APP, foreground: APP, targetId: 'main:1', pageId: 'p1',
    version: 1, rotation: 0,
  };
  const calls = {
    open: [], stop: [], observe: [], approve: [], handoff: [],
    execute: [], send: [], close: [],
  };
  const host = {
    navigation: opts.navigation ?? true,
    browser: false,
    identity: () => ({owner: 'synthetic-owner', epoch: 'synthetic-epoch'}),
    authorized: () => (opts.authorized ? opts.authorized() : true),
    allowed: app => (opts.allowed ? opts.allowed(app) : [APP, OTHER, THIRD].includes(app)),
    screen: () => (opts.screen ? opts.screen(frame) : frame),
    observe: async (s, fr, signal) => {
      calls.observe.push({s, fr, signal});
      return opts.observe ? opts.observe(s, fr, signal) : 'untrusted screen: synthetic';
    },
    open: async req => {
      calls.open.push(req);
      return opts.open ? opts.open(req) : true;
    },
    send: (s, msg) => {
      calls.send.push({s, msg});
    },
    stop: async s => {
      calls.stop.push(s);
      return opts.stop ? opts.stop(s) : 'stopped';
    },
    handoff: async req => {
      calls.handoff.push(req);
      return opts.handoff ? opts.handoff(req) : 'stopped';
    },
    approve: async req => {
      calls.approve.push(req);
      return opts.approve ? opts.approve(req) : true;
    },
    execute: async (cmd, proof) => {
      calls.execute.push({cmd, proof});
      return opts.execute ? opts.execute(cmd, proof) : {ok: true};
    },
  };
  const agent = createDuplex(host, {now: () => time, signal: opts.signal});
  const api = {
    agent, host, calls, frame,
    get time() { return time; },
    advance(ms) { time += ms; },
    async start() { await agent.start(); return api; },
    async tool(name, args = {}, key = 'id' + (++seq), scope = agent.scope()) {
      return agent.event(scope, {
        type: 'response.tool_call.done', tool_call_id: key,
        call: {name, arguments: JSON.stringify(args)},
      });
    },
    async call(name, args = {}, key) {
      return api.tool(name, {run: agent.scope().runId, ...args}, key);
    },
    async observe(key) {
      return api.call('observe', {}, key);
    },
    async batch(steps, observation, key) {
      return api.call('mobile_batch', {steps, observation}, key);
    },
    async remember(goal, instruction = 'keep task', constraints = '') {
      return api.call('update_user_instruction', {goal, instruction, constraints});
    },
    async control(action, extra = {}, key) {
      return api.call('task_control', {action, ...extra}, key);
    },
    async event(s, payload) {
      return agent.event(s, payload);
    },
    async disconnect(reason) {
      await agent.disconnect(agent.scope(), reason);
    },
    async confirm(observation) {
      return agent.confirm(agent.scope(), observation);
    },
    status() { return agent.status(); },
    scope() { return agent.scope(); },
    close() { agent.stop(); },
  };
  return api;
}
