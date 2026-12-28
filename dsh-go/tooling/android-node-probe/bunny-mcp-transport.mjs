// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { ensure, plain, send, jsonBody, chunks, RuntimeError } from './bunny-mcp-common.mjs';
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const safeReads = new Set(['tools/list', 'prompts/list', 'resources/list', 'resources/templates/list']);
async function* events(response, signal) {
  let buf = '',
    data = [],
    event = 'message';
  for await (const chunk of chunks(response, signal, 524288)) {
    buf += chunk;
    let end;
    while ((end = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, end).replace(/\r$/, '');
      buf = buf.slice(end + 1);
      if (!line) {
        if (data.length) yield { event, data: data.join('\n') };
        data = [];
        event = 'message';
      } else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      else if (line.startsWith('event:')) event = line.slice(6).trim();
    }
  }
  throw new RuntimeError('disconnected');
}
async function requireResponse(response,ok,code) {
  if(ok)return;
  try { await response.body?.cancel(); } catch {}
  ensure(false,code);
}
async function checkResponse(response) {
  if (response.ok) return;
  await requireResponse(response, false,
    response.status === 401 ? 'auth_required' : response.status === 404 ? 'session_lost' : 'http_error',
  );
}
function result(packet, id) {
  ensure(packet?.jsonrpc === '2.0' && packet.id === id, 'response_mismatch');
  ensure(!packet.error && plain(packet.result), 'rpc_error');
  return packet.result;
}
async function nextMessage(stream, id, onChange) {
  while (true) {
    const { done, value: item } = await stream.next();
    if (done) break;
    if (item.event !== 'message') continue;
    const msg = JSON.parse(item.data);
    if (msg.id === undefined && typeof msg.method === 'string') {
      if (msg.method === 'notifications/tools/list_changed') onChange();
      continue;
    }
    return result(msg, id);
  }
  throw new RuntimeError('disconnected');
}
function connection(service, io, session) {
  let target = service.url,
    stream;
  const headers = () => ({
    accept: 'application/json, text/event-stream',
    ...(io.token ? { authorization: 'Bearer ' + io.token } : {}),
    ...(session.version ? { 'mcp-protocol-version': session.version } : {}),
    ...(session.id ? { 'mcp-session-id': session.id } : {}),
  });
  const legacy = service.transport === 'sse';
  async function rpc(method, params, notify = false) {
    const id = notify ? undefined : randomUUID();
    const response = await send(
      target,
      {
        method: 'POST',
        headers: { ...headers(), 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      },
      io,
    );
    await checkResponse(response);
    const sid = response.headers.get('mcp-session-id');
    if (sid && method === 'initialize' && !legacy) {
      await requireResponse(response,/^[!-~]{1,256}$/.test(sid), 'bad_session');
      session.id = sid;
    }
    if (notify || legacy) {
      await response.body?.cancel();
      if (!notify) return nextMessage(stream, id, io.changed);
      return;
    }
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (type === 'text/event-stream') {
      const s = events(response, io.signal);
      try {
        return await nextMessage(s, id, io.changed);
      } finally {
        await s.return();
      }
    }
    await requireResponse(response,type === 'application/json', 'unsupported_response');
    return result(await jsonBody(response, io.signal), id);
  }
  return {
    async open() {
      if (legacy) {
        const res = await send(
          service.url,
          { method: 'GET', headers: { ...headers(), accept: 'text/event-stream' } },
          io,
        );
        await checkResponse(res);
        await requireResponse(res,res.headers.get('content-type')?.startsWith('text/event-stream'), 'unsupported_response');
        stream = events(res, io.signal);
        const first = (await stream.next()).value;
        ensure(first?.event === 'endpoint', 'bad_endpoint');
        const url = new URL(first.data, service.url);
        ensure(
          url.origin === new URL(service.url).origin && !url.username && !url.password && !url.hash,
          'bad_endpoint',
        );
        target = url.href;
      }
      if (!session.version) {
        const hello = await rpc('initialize', {
          protocolVersion: versions[0],
          capabilities: {},
          clientInfo: { name: 'bunny-mobile', version: '2.0' },
        });
        ensure(versions.includes(hello.protocolVersion) && plain(hello.capabilities), 'unsupported_version');
        session.version = hello.protocolVersion;
        await rpc('notifications/initialized', {}, true);
      }
    },
    rpc,
    close: () => stream?.return(),
  };
}
// Keep session identifiers private to the caller. Retry only discovery, never
// replay a remote call whose outcome may be unknown.
export async function exchange(service, io, session, method, params) {
  for (let attempt = 0; ; attempt++) {
    const client = connection(service, io, service.transport === 'sse' ? {} : session);
    try {
      await client.open();
      const value = await client.rpc(method, params);
      if (!session.id) delete session.version;
      return value;
    } catch (e) {
      delete session.id;
      delete session.version;
      if (
        io.signal.aborted ||
        attempt ||
        !safeReads.has(method) ||
        !(e instanceof TypeError || ['session_lost', 'disconnected'].includes(e.message))
      )
        throw e;
      await io.guard();
    } finally {
      await client.close();
    }
  }
}
