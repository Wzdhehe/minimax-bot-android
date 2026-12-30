#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Local-only slow HTTP fixture for V17 phase 1. Binds 127.0.0.1 only.
import http from 'node:http';
import { randomBytes } from 'node:crypto';

const args = process.argv.slice(2);
let port = 0;
let token = 'a'.repeat(64);
let host = '127.0.0.1';
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--port') port = Number(args[++i]);
  else if (args[i] === '--token') token = args[++i];
  else if (args[i] === '--host') host = args[++i];
}
if (host !== '127.0.0.1') throw new Error('only 127.0.0.1 is allowed');
const started = performance.now();
const now = () => Math.round((performance.now() - started) * 1000) / 1000;
const state = {
  rules: Object.create(null),
  defaults: Object.create(null),
  requests: [],
  seq: 0,
  currentInflight: 0,
  peakInflight: 0,
  aborted: 0,
};

function reset(keepRules = false) {
  state.requests = [];
  state.seq = 0;
  state.currentInflight = 0;
  state.peakInflight = 0;
  state.aborted = 0;
  if (!keepRules) { state.rules = Object.create(null); state.defaults = Object.create(null); }
}

function generated(action) {
  switch (action) {
    case 'state':
      return { preview: true, mainSessionId: 'main-v17', messages: [], nextCursor: null,
        active: null, terminal: null, models: [], assistant: null, task: null,
        permission: 'default', inbox: { mainSessionId: 'main-v17', requests: [], reports: { total: 0, latestAtMs: 0, replies: 0 } } };
    case 'progress': return { active: null };
    case 'task/inbox':
      return { mainSessionId: 'main-v17', requests: [], reports: { total: 0, latestAtMs: 0, replies: 0 }, active: false };
    case 'send': return { id: 'turn-v17' };
    case 'task/permission': return { requestId: 'req-v17', decision: 'allow', status: 'answered', outcome: 'executed' };
    case 'task/answer': return { ok: true, requestId: 'req-v17' };
    default: return { ok: true, action };
  }
}

function nextRule(action) {
  const queue = state.rules[action];
  if (Array.isArray(queue) && queue.length) return queue.shift();
  return state.defaults[action] ?? null;
}

function replyJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Connection': 'close', 'Content-Length': body.length });
  res.end(body);
}

function inflightStart() {
  state.currentInflight += 1;
  if (state.currentInflight > state.peakInflight) state.peakInflight = state.currentInflight;
  return state.currentInflight;
}
function inflightEnd(record) {
  if (record.leftInflight) return;
  record.leftInflight = true;
  state.currentInflight = Math.max(0, state.currentInflight - 1);
  record.inflightAfter = state.currentInflight;
}

const server = http.createServer(async (req, res) => {
  const requestStarted = now();
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/__health') return replyJson(res, 200, { ok: true, host, pid: process.pid });
  if (url.pathname === '/__stats') return replyJson(res, 200, { uptimeMs: Math.round(now()), currentInflight: state.currentInflight,
    peakInflight: state.peakInflight, aborted: state.aborted, requests: state.requests });
  if (url.pathname === '/__reset') return replyJson(res, 200, { ok: true });
  if (url.pathname === '/__config') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (body.reset) reset(false);
    if (body.rules && typeof body.rules === 'object') {
      for (const [k, v] of Object.entries(body.rules)) state.rules[k] = Array.isArray(v) ? v.slice() : [];
    }
    if (body.defaults && typeof body.defaults === 'object') {
      for (const [k, v] of Object.entries(body.defaults)) state.defaults[k] = v;
    }
    return replyJson(res, 200, { ok: true });
  }
  if (!url.pathname.startsWith('/bunny/')) return replyJson(res, 404, { error: 'not_found' });
  const action = url.pathname.slice('/bunny/'.length);
  const id = ++state.seq;
  const rule = nextRule(action) ?? {};
  const record = {
    id, action, method: req.method, startedAt: requestStarted,
    authOk: req.headers.authorization === 'Bearer ' + token,
    host: req.headers.host ?? null,
    rule: { delayMs: rule.delayMs ?? 0, bodyDelayMs: rule.bodyDelayMs ?? 0,
      chunks: rule.bodyChunks?.length ?? 0, disconnect: rule.disconnect ?? null, status: rule.status ?? 200 },
    headerAt: null, bodyAt: null, endedAt: null, completed: false, aborted: false,
    bytesSent: 0, leftInflight: false, inflightAtStart: inflightStart(), inflightAfter: null,
  };
  state.requests.push(record);
  let finished = false;
  let abortedByClient = false;
  const finishInflight = () => { if (!record.endedAt) record.endedAt = now(); inflightEnd(record); };
  req.on('aborted', () => { abortedByClient = true; record.aborted = true; state.aborted += 1; finishInflight(); });
  res.on('close', () => {
    if (!record.endedAt) record.endedAt = now();
    if (!finished && !record.disconnectDestroyed) { record.aborted = true; if (!abortedByClient) state.aborted += 1; }
    record.completed = finished && !record.aborted;
    inflightEnd(record);
  });
  const delay = (ms) => new Promise(r => setTimeout(r, Math.max(0, ms)));
  const alive = () => !res.destroyed && !res.writableEnded && !abortedByClient;
  try {
    if (!record.authOk) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end('{}'); return; }
    const waitHeader = rule.delayMs ?? 0;
    if (waitHeader > 0) await delay(waitHeader);
    if (!alive()) return;
    const status = rule.status ?? 200;
    const body = rule.body !== undefined ? rule.body : generated(action);
    record.headerAt = now();
    if (rule.disconnect === 'before_headers') { record.disconnectDestroyed = true; req.socket.destroy(); return; }
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Connection': 'close' });
    res.flushHeaders();
    if (rule.disconnect === 'after_headers') { res.flushHeaders?.(); await delay(rule.disconnectDelayMs ?? 0); record.disconnectDestroyed = true; req.socket.destroy(); return; }
    const chunks = Array.isArray(rule.bodyChunks) ? rule.bodyChunks : null;
    if (chunks) {
      await delay(rule.bodyDelayMs ?? 0);
      for (let i = 0; i < chunks.length; i++) {
        if (!alive()) return;
        const item = chunks[i];
        const data = typeof item === 'string' ? item : (item.data ?? '');
        if (data) { res.write(data); record.bytesSent += Buffer.byteLength(data); }
        if (item && typeof item === 'object' && item.disconnect) {
          await delay(item.delayMs ?? 0);
          record.disconnectDestroyed = true; req.socket.destroy(); return;
        }
        await delay(typeof item === 'string' ? 0 : (item.delayMs ?? 0));
      }
      if (!alive()) return;
      res.end();
      record.bodyAt = now();
    } else {
      await delay(rule.bodyDelayMs ?? 0);
      if (!alive()) return;
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      if (rule.disconnect === 'mid_body') {
        const half = Math.floor(text.length / 2);
        res.write(text.slice(0, half)); record.bytesSent += Buffer.byteLength(text.slice(0, half));
        await delay(rule.disconnectDelayMs ?? 50);
        record.disconnectDestroyed = true; req.socket.destroy(); return;
      }
      res.end(text);
      record.bytesSent += Buffer.byteLength(text);
      record.bodyAt = now();
    }
    finished = true;
  } catch (error) {
    record.error = String(error?.message ?? error);
    if (!res.destroyed) res.destroy();
  }
});

server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  process.stdout.write(JSON.stringify({ port: address.port, host: '127.0.0.1', tokenLength: token.length, pid: process.pid }) + '\n');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
