// SPDX-License-Identifier: AGPL-3.0-only
// Controllable local fake model broker/provider for host tests. It speaks the
// same loopback HTTP/SSE boundary as the native broker double and never talks
// to a real provider or holds a real credential.
import { createServer } from 'node:http';

export async function createFakeBroker({ token = 'reliability-test-token', handler } = {}) {
  if (typeof handler !== 'function') throw new TypeError('handler required');
  const requests = [];
  const sockets = new Set();
  let active = 0;
  let maxActive = 0;
  let closedSockets = 0;
  const waiters = [];
  function notifyWaiters() {
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].count <= requests.length) {
        const [item] = waiters.splice(i, 1);
        item.resolve();
      }
    }
  }
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/model/stream') {
      res.writeHead(404, { 'content-type': 'text/plain', connection: 'close' });
      res.end('not_found');
      return;
    }
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(401, { 'content-type': 'text/plain', connection: 'close' });
      res.end('unauthorized');
      return;
    }
    const index = requests.length;
    const record = {
      index,
      atMs: performance.now(),
      headers: { ...req.headers },
      body: null,
      aborted: false,
      responseStarted: false,
      completed: false,
      error: null,
    };
    requests.push(record);
    notifyWaiters();
    active++;
    maxActive = Math.max(maxActive, active);
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      active--;
    };
    res.on('close', () => { finish(); if (!record.completed) record.closedEarly = true; });
    res.on('finish', () => { finish(); record.completed = true; });
    req.on('aborted', () => { record.aborted = true; });
    res.on('error', () => {});
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', async () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        record.rawBody = raw;
        try { record.body = JSON.parse(raw); } catch { record.body = null; }
        const startSse = (extraHeaders = {}) => {
          record.responseStarted = true;
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-store',
            connection: 'close',
            'x-mbot-broker-protocol': '1',
            ...extraHeaders,
          });
          res.flushHeaders?.();
        };
        const sendEvent = event => {
          if (res.destroyed || res.writableEnded) return false;
          res.write('data: ' + JSON.stringify(event) + '\n\n');
          return true;
        };
        const endSse = () => {
          if (res.destroyed || res.writableEnded) return;
          res.end('data: [DONE]\n\n');
        };
        const sendRaw = text => {
          if (res.destroyed || res.writableEnded) return false;
          res.write(text);
          return true;
        };
        await handler({
          req, res, record, index, body: record.body, rawBody: raw,
          startSse, sendEvent, endSse, sendRaw,
        });
      } catch (error) {
        record.error = String(error?.message ?? error);
        if (!res.destroyed && !res.writableEnded) {
          try { res.destroy(); } catch {}
        }
      } finally {
        if (!res.writableEnded && !res.destroyed) {
          try { res.end(); } catch {}
        }
      }
    });
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => { sockets.delete(socket); closedSockets++; });
    socket.on('error', () => {});
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    baseUrl: 'http://127.0.0.1:' + port,
    token,
    requests,
    get active() { return active; },
    get maxActive() { return maxActive; },
    get openSockets() { return sockets.size; },
    get closedSockets() { return closedSockets; },
    waitForRequests(count) {
      if (requests.length >= count) return Promise.resolve();
      return new Promise(resolve => waiters.push({ count, resolve }));
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

// Convert an openai-responses style event list into product broker frames.
export function responsesTextEvents(text, { chunks = 1 } = {}) {
  const parts = [];
  if (chunks <= 1) parts.push(text);
  else {
    const size = Math.ceil(text.length / chunks);
    for (let offset = 0; offset < text.length; offset += size) parts.push(text.slice(offset, offset + size));
  }
  return parts.map(delta => ({ type: 'response.output_text.delta', delta }));
}

export function responsesFunctionCall({ callId = 'call_1', name, args }) {
  return {
    type: 'response.output_item.done',
    item: {
      type: 'function_call',
      call_id: callId,
      name,
      arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
    },
  };
}
