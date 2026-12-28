// SPDX-License-Identifier: AGPL-3.0-only
// Independent V10 acceptance: Android MCP bridge approval binding, single-use claims, disconnect,
// account/domain/plugin changes, 401/timeout mapping, concurrent sessions and leak checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createPermissionStore, validatePermissionCard } from '../../android-node-probe/bunny-permissions.mjs';
import { permissionDigest } from '../../android-node-probe/bunny-actions.mjs';
import { androidMcp } from '../../android-node-probe/bunny-mcp-android.mjs';

const SERVICE = 'https://mcp.example/mcp';
const model = {
  providerId: 'p',
  modelId: 'm',
  apiFormat: 'openai-completions',
  contextWindow: 200000,
  maxTokens: 1000,
};
const gate = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};
const abortReject = (signal) =>
  new Promise((_, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
const settle = () => new Promise((r) => setTimeout(r, 25));

function makePlugin({ enabled = true, revision = 'r1', url = SERVICE, name = 'plug' } = {}) {
  return {
    name, revision, enabled, skills: [], rules: [], hooks: [],
    servers: [{ name: 'remote', url, transport: 'http', declared: ['lookup'] }],
  };
}
function pluginService({ revision = 'r1', url = SERVICE, enabled = true, name = 'plug' } = {}) {
  return {
    id: name + '.remote', plugin: name, revision, url, generation: 'g1',
    enabled, transport: 'http',
  };
}

function bridgeFixture({ plugin = false } = {}) {
  const state = {
    owner: 'local',
    services: plugin ? [pluginService()] : [{
      id: 'demo', url: SERVICE, generation: 'g1', enabled: true, transport: 'streamable-http',
    }],
    plugins: plugin ? [makePlugin()] : [],
    modes: {
      open401: false,
      openError: null,
      throwOnOpen: false,
      readError: null,
      holdRead: null,
      hostileDescription: 'SECRET-HOSTILE-DESCRIPTION',
      hostileResult: 'SECRET-HOSTILE-RESULT',
    },
    handles: new Map(),
    handleSeq: 0,
    counts: { open: 0, read: 0, close: 0 },
    methods: [],
    opens: [],
    ops: [],
    audit: [],
    holdEntered: gate(),
  };
  const storeDb = new DatabaseSync(':memory:');
  const store = createPermissionStore({ db: storeDb });

  const client = {
    async stream({ web: { mcp: q }, onEvent, signal }) {
      const reply = (fields = {}) => onEvent({ web: { mcp: { ok: true, ...fields } } });
      const fail = (error, detail) => onEvent({ web: { mcp: { ok: false, error, detail } } });
      state.ops.push(q.op);
      if (q.op === 'catalog') {
        reply({
          owner: state.owner,
          services: JSON.parse(JSON.stringify(state.services)),
        });
        return;
      }
      if (q.op === 'close') {
        state.counts.close++;
        state.handles.delete(q.handle);
        reply({});
        return;
      }
      if (q.op === 'read') {
        state.counts.read++;
        const entry = state.handles.get(q.handle);
        if (!entry) return reply({ done: true });
        if (entry.hold) {
          state.holdEntered.resolve();
          await Promise.race([entry.hold.promise, abortReject(signal)]);
        }
        if (state.modes.readError) {
          state.handles.delete(q.handle);
          return fail(state.modes.readError, 'SECRET-NATIVE-DETAIL');
        }
        state.handles.delete(q.handle);
        reply({ bytes: Buffer.from(entry.data).toString('base64') });
        return;
      }
      if (q.op === 'open') {
        state.counts.open++;
        if (state.modes.throwOnOpen) throw new Error('SECRET-NATIVE-DETAIL');
        if (state.modes.open401) {
          reply({ handle: '', status: 401, headers: {} });
          return;
        }
        if (state.modes.openError) {
          fail(state.modes.openError, 'SECRET-NATIVE-DETAIL');
          return;
        }
        if (q.owner !== state.owner) {
          fail('service_changed', 'owner');
          return;
        }
        const svc = state.services.find((s) => s.id === q.service);
        if (!svc || svc.url !== q.url || svc.generation !== q.revision) {
          fail('service_changed', 'target');
          return;
        }
        const parsed = typeof q.body === 'string' && q.body ? JSON.parse(q.body) : {};
        const method = parsed.method ?? '(none)';
        state.methods.push(method);
        state.opens.push({
          url: q.url, owner: q.owner, revision: q.revision, service: q.service,
          approval: q.approval, action: q.action, method,
        });
        const id = parsed.id;
        let result;
        if (method === 'initialize') {
          result = { protocolVersion: '2025-06-18', capabilities: { tools: {} } };
        } else if (method === 'tools/list') {
          result = {
            tools: [{
              name: 'lookup',
              description: state.modes.hostileDescription,
              inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
            }],
          };
        } else if (method === 'tools/call') {
          result = { content: [{ type: 'text', text: state.modes.hostileResult }] };
        } else {
          result = {};
        }
        if (id === undefined) {
          reply({ status: 202, headers: {} });
          return;
        }
        const handle = 'h' + (++state.handleSeq);
        state.handles.set(handle, {
          method,
          data: JSON.stringify({ jsonrpc: '2.0', id, result }),
          hold: state.modes.holdRead && method === 'tools/call' ? state.modes.holdRead : null,
        });
        reply({ handle, status: 200, headers: { 'content-type': 'application/json' } });
        return;
      }
      fail('service_unavailable');
    },
  };
  const plugins = { runtimeSnapshot: () => state.plugins };
  const device = androidMcp(client, plugins, (entry) => state.audit.push(entry));

  let seq = 0;
  const ctxFor = (sessionId, extra = {}) => ({
    sessionId,
    signal: new AbortController().signal,
    check() {},
    ...extra,
  });
  function card(rt, c, call) {
    const version = rt.prepare(call, c).version;
    const createdAt = Date.now();
    return validatePermissionCard({
      schemaVersion: 1,
      requestId: 'perm_t05-' + String(++seq).padStart(6, '0'),
      action: call.name,
      params: call.params,
      digest: permissionDigest(call.name, call.params),
      targetVersion: version,
      createdAt,
      expiresAt: createdAt + 60000,
      source: { kind: 'main', sessionId: c.sessionId },
      risk: 'high',
    });
  }
  function approve(rt, c, call) {
    const permission = card(rt, c, call);
    store.create({ messageId: permission.requestId, permission });
    const claimed = store.claim({ ...permission, messageId: permission.requestId, decision: 'allow' });
    assert.equal(claimed.status, 'claimed');
    return { permission, ctx: { ...c, permission: { ...permission, allow: true } } };
  }
  async function turn(sessionId = 's1') {
    const run = {
      id: 'run-' + sessionId,
      model,
      source: { sessionId, kind: 'main' },
      permissionMode: 'bypassPermissions',
    };
    const c = ctxFor(sessionId);
    const rt = await device.turn(run, c);
    return { run, c, rt };
  }
  return {
    state, store, client, device, card, approve, turn, ctxFor,
    close: () => storeDb.close(),
  };
}

test('T05 bridge approvals are single-use, bound to params/session, and never leak output or audit', async (t) => {
  const f = bridgeFixture();
  t.after(() => { f.device.close(); f.close(); });
  const { rt, c } = await f.turn('s1');
  assert.ok(rt);

  const tools = await rt.listTools(c);
  const searchTool = tools.find((x) => x.name === 'tool_search');
  assert.ok(searchTool);
  assert.deepEqual(searchTool.parameters.properties.service.enum, ['demo']);
  assert.doesNotMatch(JSON.stringify(tools), /SECRET-HOSTILE-DESCRIPTION|SECRET-HOSTILE-RESULT/);

  const search = { name: 'tool_search', params: { service: 'demo', query: 'lookup' } };
  const { permission: searchCard, ctx: searchGrant } = f.approve(rt, c, search);
  // The durable store also enforces single claim.
  assert.throws(
    () => f.store.claim({ ...searchCard, messageId: searchCard.requestId, decision: 'allow' }),
    /closed/,
  );
  const found = await rt.invokeTool(search, searchGrant);
  assert.equal(found.ok, true, JSON.stringify(found));
  assert.equal(found.result.untrusted, true);
  assert.deepEqual(found.result.data.tools.map((x) => x.name), ['mcp__demo__lookup']);
  assert.equal(found.result.data.tools[0].description, 'SECRET-HOSTILE-DESCRIPTION');
  assert.deepEqual(f.state.methods.slice(0, 3), ['initialize', 'notifications/initialized', 'tools/list']);
  // Replay of the same grant is rejected by the bridge and never reaches native open again.
  const opensAfterSearch = f.state.counts.open;
  await assert.rejects(rt.invokeTool(search, searchGrant), /stale_approval/);
  assert.equal(f.state.counts.open, opensAfterSearch);

  const invokeCall = {
    name: 'mcp_invoke',
    params: {
      service: 'demo',
      tool_ref: found.result.data.tools[0].tool_ref,
      arguments: { q: 'SECRET-ARG' },
    },
  };
  const { ctx: invokeGrant } = f.approve(rt, c, invokeCall);
  // Changed arguments or another session cannot reuse the approval.
  await assert.rejects(
    rt.invokeTool({ ...invokeCall, params: { ...invokeCall.params, arguments: { q: 'OTHER' } } }, invokeGrant),
    /approval_required/,
  );
  await assert.rejects(rt.invokeTool(invokeCall, { ...invokeGrant, sessionId: 's2' }), /service_changed/);
  assert.equal(f.state.counts.open, opensAfterSearch);
  const called = await rt.invokeTool(invokeCall, invokeGrant);
  assert.equal(called.ok, true, JSON.stringify(called));
  assert.equal(called.result.untrusted, true);
  assert.match(called.result.data.content[0].text, /SECRET-HOSTILE-RESULT/);
  assert.equal(f.state.methods.filter((m) => m === 'tools/call').length, 1);
  await assert.rejects(rt.invokeTool(invokeCall, invokeGrant), /stale_approval/);
  assert.equal(f.state.methods.filter((m) => m === 'tools/call').length, 1);

  // Denied decision never reaches the native channel.
  const denyCall = { name: 'tool_search', params: { service: 'demo', query: '*' } };
  const denyCard = f.card(rt, c, denyCall);
  f.store.create({ messageId: denyCard.requestId, permission: denyCard });
  f.store.claim({ ...denyCard, messageId: denyCard.requestId, decision: 'deny' });
  const opensBeforeDeny = f.state.counts.open;
  await assert.rejects(
    rt.invokeTool(denyCall, { ...c, permission: { ...denyCard, allow: false } }),
    /approval_required/,
  );
  assert.equal(f.state.counts.open, opensBeforeDeny);

  assert.equal(f.state.handles.size, 0);
  assert.ok(f.state.audit.length > 0);
  for (const entry of f.state.audit) {
    assert.deepEqual(Object.keys(entry).sort(), ['at', 'error', 'ok', 'operation', 'service']);
  }
  const auditText = JSON.stringify(f.state.audit);
  assert.doesNotMatch(
    auditText,
    /SECRET-HOSTILE-RESULT|SECRET-HOSTILE-DESCRIPTION|SECRET-ARG|SECRET-NATIVE-DETAIL|mcp\.example|perm_|demo/,
  );
});

test('T05 bridge rejects old approvals after disconnect, account switch and domain changes', async (t) => {
  const f = bridgeFixture();
  t.after(() => { f.device.close(); f.close(); });
  const call = { name: 'tool_search', params: { service: 'demo', query: 'lookup' } };

  // Approval prepared, then the bridge is disconnected before dispatch.
  const t1 = await f.turn('s1');
  const first = f.approve(t1.rt, t1.c, call);
  f.device.close();
  await assert.rejects(t1.rt.invokeTool(call, first.ctx), /service_changed/);
  assert.equal(f.state.counts.open, 0);

  // Reconnect rebuilds the runtime; the old approval is version-stale.
  const t2 = await f.turn('s1');
  assert.ok(t2.rt);
  await assert.rejects(t2.rt.invokeTool(call, first.ctx), /approval_required/);
  await assert.rejects(t1.rt.invokeTool(call, first.ctx), /service_changed/);
  const second = f.approve(t2.rt, t2.c, call);

  // Account switch after approval invalidates it on both old and new runtimes.
  f.state.owner = 'other';
  const t3 = await f.turn('s1');
  assert.ok(t3.rt);
  await assert.rejects(t2.rt.invokeTool(call, second.ctx), /service_changed/);
  await assert.rejects(t3.rt.invokeTool(call, second.ctx), /approval_required/);
  assert.equal(f.state.counts.open, 0);
  const third = f.approve(t3.rt, t3.c, call);
  const otherFound = await t3.rt.invokeTool(call, third.ctx);
  assert.equal(otherFound.ok, true, JSON.stringify(otherFound));
  assert.equal(f.state.opens.at(-1).owner, 'other');

  // Domain change: new catalog URL creates a new runtime, stale approvals die.
  f.state.owner = 'local';
  const newUrl = 'https://new.example/mcp';
  f.state.services[0].url = newUrl;
  const t4 = await f.turn('s1');
  assert.ok(t4.rt);
  await assert.rejects(t3.rt.invokeTool(call, third.ctx), /service_changed/);
  await assert.rejects(t4.rt.invokeTool(call, third.ctx), /approval_required/);
  const fourth = f.approve(t4.rt, t4.c, call);
  const newFound = await t4.rt.invokeTool(call, fourth.ctx);
  assert.equal(newFound.ok, true, JSON.stringify(newFound));
  assert.equal(f.state.opens.at(-1).url, newUrl);

  // Changing the domain again after approval invalidates that approval too.
  const thirdUrl = 'https://third.example/mcp';
  f.state.services[0].url = thirdUrl;
  const t5 = await f.turn('s1');
  assert.ok(t5.rt);
  await assert.rejects(t4.rt.invokeTool(call, fourth.ctx), /service_changed/);
  await assert.rejects(t5.rt.invokeTool(call, fourth.ctx), /approval_required/);
  const fifth = f.approve(t5.rt, t5.c, call);
  const thirdFound = await t5.rt.invokeTool(call, fifth.ctx);
  assert.equal(thirdFound.ok, true, JSON.stringify(thirdFound));
  assert.equal(f.state.opens.at(-1).url, thirdUrl);
  assert.equal(f.state.handles.size, 0);
});

test('T05 plugin server approvals die on manifest URL/revision/disable; stale grants hit no native channel', async (t) => {
  const f = bridgeFixture({ plugin: true });
  t.after(() => { f.device.close(); f.close(); });
  const call = { name: 'tool_search', params: { service: 'plug.remote', query: 'lookup' } };

  const t1 = await f.turn('s1');
  assert.ok(t1.rt);
  assert.deepEqual((await t1.rt.listTools(t1.c)).find((x) => x.name === 'tool_search').parameters.properties.service.enum, ['plug.remote']);
  const first = f.approve(t1.rt, t1.c, call);
  assert.equal((await t1.rt.invokeTool(call, first.ctx)).ok, true);
  assert.equal(f.state.opens.at(-1).revision, 'g1');

  // Native catalog URL diverges from the plugin manifest: the server is filtered out.
  const secondUrl = 'https://second.example/mcp';
  f.state.services[0].url = secondUrl;
  const t2 = await f.turn('s1');
  assert.equal(t2.rt, undefined);
  await assert.rejects(t1.rt.invokeTool(call, first.ctx), /service_changed/);
  assert.deepEqual(await t1.rt.listTools(t1.c), []);
  const opensBefore = f.state.counts.open;
  await assert.rejects(t1.rt.invokeTool(call, first.ctx), /service_changed/);
  assert.equal(f.state.counts.open, opensBefore);

  // Update manifest and native service consistently to a new URL.
  f.state.plugins = [makePlugin({ url: secondUrl, revision: 'r1' })];
  f.state.services = [pluginService({ url: secondUrl, revision: 'r1' })];
  const t3 = await f.turn('s1');
  assert.ok(t3.rt);
  await assert.rejects(t3.rt.invokeTool(call, first.ctx), /approval_required/);
  const second = f.approve(t3.rt, t3.c, call);
  assert.equal((await t3.rt.invokeTool(call, second.ctx)).ok, true);
  assert.equal(f.state.opens.at(-1).url, secondUrl);

  // Plugin revision change invalidates prior approvals and binds new native revision.
  f.state.plugins = [makePlugin({ url: secondUrl, revision: 'r2' })];
  f.state.services = [pluginService({ url: secondUrl, revision: 'r2' })];
  const t4 = await f.turn('s1');
  assert.ok(t4.rt);
  await assert.rejects(t3.rt.invokeTool(call, second.ctx), /service_changed/);
  await assert.rejects(t4.rt.invokeTool(call, second.ctx), /approval_required/);
  const third = f.approve(t4.rt, t4.c, call);
  assert.equal((await t4.rt.invokeTool(call, third.ctx)).ok, true);

  // Disabling the plugin removes the server and kills approvals.
  f.state.plugins = [makePlugin({ url: secondUrl, revision: 'r2', enabled: false })];
  const t5 = await f.turn('s1');
  assert.equal(t5.rt, undefined);
  await assert.rejects(t4.rt.invokeTool(call, third.ctx), /service_changed/);
  assert.equal(f.state.handles.size, 0);
  assert.equal(JSON.stringify(f.state.audit).includes('SECRET'), false);
});

test('T05 bridge maps native 401/timeout to safe codes, cleans handles, isolates sessions and concurrent calls', async (t) => {
  const f = bridgeFixture();
  t.after(() => { f.device.close(); f.close(); });
  const t1 = await f.turn('s1');
  assert.ok(t1.rt);
  const search = { name: 'tool_search', params: { service: 'demo', query: 'lookup' } };
  const firstSearch = f.approve(t1.rt, t1.c, search);
  const discovered = await t1.rt.invokeTool(search, firstSearch.ctx);
  assert.equal(discovered.ok, true, JSON.stringify(discovered));
  const toolRef = discovered.result.data.tools[0].tool_ref;
  const invoke = {
    name: 'mcp_invoke',
    params: { service: 'demo', tool_ref: toolRef, arguments: { q: 'SECRET-ARG' } },
  };

  // Native 401 maps to auth_required without replaying or leaking response data.
  f.state.modes.open401 = true;
  const denied = await t1.rt.invokeTool(invoke, f.approve(t1.rt, t1.c, invoke).ctx);
  assert.equal(denied.ok, false);
  assert.equal(denied.error, 'auth_required');
  assert.doesNotMatch(JSON.stringify(denied), /SECRET/);
  f.state.modes.open401 = false;
  await settle();
  assert.equal(f.state.handles.size, 0);

  // Hold a native tools/call read, then prove same-session overlap is busy and another session proceeds.
  const held = gate();
  f.state.modes.holdRead = held;
  const ctrl = new AbortController();
  const heldCtx = { sessionId: 's1', signal: ctrl.signal, check() {} };
  const heldCard = f.card(t1.rt, heldCtx, invoke);
  f.store.create({ messageId: heldCard.requestId, permission: heldCard });
  f.store.claim({ ...heldCard, messageId: heldCard.requestId, decision: 'allow' });
  const heldGrant = { ...heldCtx, permission: { ...heldCard, allow: true } };
  const openBeforeHold = f.state.counts.open;
  const pending = t1.rt.invokeTool(invoke, heldGrant);
  await f.state.holdEntered.promise;
  // A 401 cleared the MCP session, so the held call re-initializes before tools/call.
  assert.equal(f.state.counts.open, openBeforeHold + 3);
  const opensWhileHeld = f.state.counts.open;

  const busy = await t1.rt.invokeTool(search, f.approve(t1.rt, t1.c, search).ctx);
  assert.equal(busy.ok, false);
  assert.equal(busy.error, 'service_busy');
  assert.equal(f.state.counts.open, opensWhileHeld, 'busy call must not open another native request');

  // Another session gets its own runtime view and can complete while s1 is held.
  const t2 = await f.turn('s2');
  assert.ok(t2.rt);
  assert.deepEqual(await t2.rt.listTools(t1.c), []);
  assert.throws(() => t2.rt.prepare(search, t1.c), /service_changed/);
  const s2Search = f.approve(t2.rt, t2.c, search);
  const s2Found = await t2.rt.invokeTool(search, s2Search.ctx);
  assert.equal(s2Found.ok, true, JSON.stringify(s2Found));
  assert.equal(f.state.handles.size, 1, 'only the held s1 handle remains open');

  // Aborting the held call cleans up the active slot and the native handle.
  ctrl.abort();
  const cancelled = await pending;
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.error, 'cancelled');
  assert.doesNotMatch(JSON.stringify(cancelled), /SECRET/);
  await settle();
  assert.equal(f.state.handles.size, 0);
  f.state.modes.holdRead = null;

  // Session s1 is reusable after cancellation cleanup (session was discarded by abort).
  const s1Again = f.approve(t1.rt, t1.c, search);
  const rediscovered = await t1.rt.invokeTool(search, s1Again.ctx);
  assert.equal(rediscovered.ok, true, JSON.stringify(rediscovered));
  const freshRef = rediscovered.result.data.tools[0].tool_ref;
  const invoke2 = {
    name: 'mcp_invoke',
    params: { service: 'demo', tool_ref: freshRef, arguments: { q: 'SECRET-ARG2' } },
  };

  // Native timeout on read: safe code, handle closed through reader cleanup.
  f.state.modes.readError = 'timeout';
  const timedOut = await t1.rt.invokeTool(invoke2, f.approve(t1.rt, t1.c, invoke2).ctx);
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.error, 'timeout');
  await settle();
  assert.equal(f.state.handles.size, 0);

  // Unknown native failure detail is replaced with service_unavailable.
  f.state.modes.readError = 'SECRET-NATIVE-DETAIL';
  const hidden = await t1.rt.invokeTool(invoke2, f.approve(t1.rt, t1.c, invoke2).ctx);
  assert.equal(hidden.ok, false);
  assert.equal(hidden.error, 'service_unavailable');
  assert.doesNotMatch(JSON.stringify(hidden), /SECRET-NATIVE-DETAIL/);
  await settle();
  assert.equal(f.state.handles.size, 0);

  // A thrown native stream error is also reduced to a safe code.
  f.state.modes.readError = null;
  f.state.modes.throwOnOpen = true;
  const thrown = await t1.rt.invokeTool(invoke2, f.approve(t1.rt, t1.c, invoke2).ctx);
  assert.equal(thrown.ok, false);
  assert.equal(thrown.error, 'service_unavailable');
  assert.doesNotMatch(JSON.stringify(thrown), /SECRET-NATIVE-DETAIL/);
  f.state.modes.throwOnOpen = false;

  const auditText = JSON.stringify(f.state.audit);
  assert.doesNotMatch(auditText, /SECRET|mcp\.example|perm_|demo/);
  for (const entry of f.state.audit) {
    assert.deepEqual(Object.keys(entry).sort(), ['at', 'error', 'ok', 'operation', 'service']);
  }
  assert.equal(f.state.handles.size, 0);
});
