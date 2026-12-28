// SPDX-License-Identifier: AGPL-3.0-only
// Dynamic probe: V11 plugin revision change vs native MCP registration/rebind, plus OAuth lifecycle.
// IMPORTANT: Kotlin cannot be compiled/executed in this environment (no kotlinc/JVM deps).
// NativeMcpContractDouble below is a Node test double that mirrors McpRegistry.kt / McpExchange.kt /
// BunnyMcp.kt contracts line-by-line in comments. It is NOT the Kotlin implementation.
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { loadMobile, loadProbeModule, buildPackage } from './probe-lib.mjs';

const { mobilePlugins } = await loadMobile();
const { androidMcp } = await loadProbeModule('bunny-mcp-android.mjs');
const { createComposer } = await loadProbeModule('bunny-composer.mjs');
const MCP_CALLBACK = 'io.github.bunny.mobile://oauth/mcp';
const now = () => 1_800_000_000_000;

function makePlugin(name, version, { tools = ['echo'], skill = true } = {}) {
  const mcp = JSON.stringify({
    schemaVersion: 1,
    mcpServers: {
      api: {
        type: 'streamable-http',
        url: 'https://example.org/mcp',
        tools: tools.map((n) => ({ name: n, inputSchema: { type: 'object' } })),
      },
    },
  });
  return buildPackage({
    name, version,
    description: 'Synthetic MCP rebind probe',
    skills: skill ? [{ name: 'outline', description: 'Synthetic outline', body: 'REBIND_PRIVATE_BODY' }] : [],
    fields: { mcpServers: ['demo.mcp.json'] },
    extra: { 'demo.mcp.json': mcp },
    level: 0,
  });
}
const installOf = (pkg, extra = {}) => ({ op: 'install', kind: 'local', bytes: pkg.zip.toString('base64'), ...extra });

// ---- Kotlin contract double (McpRegistry.kt:30-219, McpExchange.kt:37-118, BunnyMcp.kt:60-86) ----
class McpAuthRequired extends Error { constructor() { super('auth_required'); } }
class NativeMcpContractDouble {
  constructor(profile = 'profile-A') {
    this.profile = profile; // AccountBroker.mcpProfile: "profile-<active>" or "local" (Kotlin:103)
    this.root = {}; // Vault bunny.mcp.v1; keyed by owner profile (McpRegistry.kt:35-45)
    this.gen = 0;
    this.postCalls = [];
    this.clock = now();
  }
  version() { return 'gen-' + (++this.gen); }
  change(owner, id, item) { // McpRegistry.kt:36-45
    if (owner !== this.profile) throw new Error('owner_mismatch');
    const next = JSON.parse(JSON.stringify(this.root));
    const list = next[owner] ?? {};
    if (item == null) delete list[id]; else list[id] = JSON.parse(JSON.stringify(item));
    if (Object.keys(list).length > 32) throw new Error('list_limit');
    next[owner] = list;
    this.root = next;
  }
  row(owner, id) { // McpRegistry.kt:46-49
    if (owner !== this.profile) throw new Error('owner_mismatch');
    const row = this.root[owner]?.[id];
    if (!row) throw new Error('missing_service');
    return JSON.parse(JSON.stringify(row));
  }
  rawRow(owner, id) { return this.row(owner, id); }
  connected(s) { // McpRegistry.kt:60
    return !s.rejected && s.access !== undefined && (s.refresh !== undefined || (s.expires ?? 0) > this.clock + 15000);
  }
  catalog(ui) { // McpRegistry.kt:50-79
    const owner = this.profile;
    const list = this.root[owner] ?? {};
    const items = Object.keys(list).map((id) => {
      const s = list[id];
      const result = {};
      for (const k of ['id', 'url', 'transport', 'generation', 'enabled', 'plugin', 'revision']) if (s[k] !== undefined) result[k] = s[k];
      if (ui) {
        result.requiresLogin = s.clientId !== undefined;
        result.connected = this.connected(s);
        result.canRefresh = s.refresh !== undefined;
        result.canRevoke = s.revoke !== undefined;
        const pending = s.state !== undefined && (s.until ?? 0) > this.clock;
        result.pending = pending;
        result.state = !s.enabled ? 'disabled'
          : s.clientId === undefined ? 'configured'
          : pending ? 'authorizing'
          : s.rejected ? 'authorization_rejected'
          : s.access === undefined ? (s.state !== undefined ? 'authorization_expired' : 'login_required')
          : (s.expires ?? 0) > this.clock + 15000 ? 'authorized'
          : s.refresh !== undefined ? 'refresh_required'
          : 'expired';
      } else if (s.clientId !== undefined && (s.rejected || s.access === undefined || (s.refresh === undefined && (s.expires ?? 0) <= this.clock + 15000))) {
        result.enabled = false; // McpRegistry.kt:75 — catalog(false) folds auth state into enabled
      }
      return result;
    });
    return { owner, services: items };
  }
  endpoint(text) { // McpRegistry.kt:21-26 simplified public-URL checks
    const u = new URL(text);
    if (u.protocol !== 'https:' || u.username || u.password || u.hash) throw new Error('endpoint_invalid');
    if (text.includes('\\')) throw new Error('endpoint_invalid');
    if (u.hostname.endsWith('.local') || u.hostname === 'localhost' || /^\d+(\.\d+){3}$/.test(u.hostname)) throw new Error('endpoint_invalid');
    return u.pathname === '/' ? text + '/' : text;
  }
  add(args) { // McpRegistry.kt:103-126
    const owner = args.owner;
    if (owner !== this.profile) throw new Error('owner_mismatch');
    const id = args.id;
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(id)) throw new Error('invalid_id');
    if (this.root[owner]?.[id] !== undefined) throw new Error('duplicate_service'); // Kotlin:104 require(...has(id)!=true)
    const url = this.endpoint(args.url);
    if (!['sse', 'http', 'streamable-http'].includes(args.transport)) throw new Error('invalid_transport');
    const s = { id, url, transport: args.transport, generation: this.version(), enabled: true };
    if (args.plugin != null) { s.plugin = args.plugin; s.revision = args.revision; }
    if (args.clientId != null) {
      if (!/^[!-~]{1,512}$/.test(args.clientId)) throw new Error('invalid_client');
      s.clientId = args.clientId;
      for (const k of ['authorize', 'token', 'revoke']) {
        if (k === 'revoke' && args[k] == null) continue;
        s[k] = this.endpoint(args[k]);
      }
      const scope = typeof args.scope === 'string' ? args.scope : '';
      if (!/^[ -~]{0,512}$/.test(scope)) throw new Error('invalid_scope');
      s.scope = scope;
    }
    this.change(owner, id, s);
    return null;
  }
  exchange(s, fields) { // McpRegistry.kt:80-95
    this.postCalls.push({ url: s.token, fields: { ...fields } });
    const result = { token_type: 'Bearer', access_token: 'access-' + this.postCalls.length, refresh_token: 'refresh-' + this.postCalls.length, expires_in: 3600 };
    s.access = result.access_token;
    s.refresh = result.refresh_token;
    s.expires = this.clock + result.expires_in * 1000;
    delete s.rejected;
  }
  control(args) { // McpRegistry.kt:97-171
    const owner = args.owner;
    if (owner !== this.profile) throw new Error('owner_mismatch');
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(args.id)) throw new Error('invalid_id');
    const id = args.id;
    const op = args.op;
    if (op === 'add') return this.add(args);
    let s = this.row(owner, id);
    if (s.generation !== args.generation) throw new Error('generation_mismatch');
    const expired = s.access !== undefined && s.refresh === undefined && (s.expires ?? 0) <= this.clock + 15000;
    if (expired && (op === 'remove' || op === 'login')) { delete s.access; delete s.expires; } // Kotlin:130-134
    if (op === 'remove') { // Kotlin:136
      if (s.access !== undefined && !s.rejected) throw new Error('token_present_remove_rejected');
      this.change(owner, id, null);
      return null;
    }
    if (op === 'disable' || op === 'enable') s.enabled = op === 'enable'; // Kotlin:137
    else if (op === 'login') { // Kotlin:138-149
      if (!s.enabled || (s.access !== undefined && !s.rejected)) throw new Error('login_not_allowed');
      const verifier = 'verifier-' + id + '-' + s.generation;
      const state = 'state-' + id + '-' + s.generation;
      s.verifier = verifier; s.state = state; s.until = this.clock + 300000;
      this.change(owner, id, s); // change without bumping generation in login branch
      const u = new URL(s.authorize);
      for (const [k, v] of Object.entries({ client_id: s.clientId, response_type: 'code', redirect_uri: MCP_CALLBACK, scope: s.scope, resource: s.url, state, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') })) u.searchParams.set(k, v);
      return u.href;
    } else if (op === 'refresh') { // Kotlin:150
      if (!s.enabled) throw new Error('refresh_disabled');
      this.exchange(s, { grant_type: 'refresh_token', refresh_token: s.refresh, client_id: s.clientId, resource: s.url });
    } else if (op === 'revoke' || op === 'forget') { // Kotlin:151-165
      for (const k of ['access', 'refresh', 'expires', 'state', 'until', 'verifier', 'rejected']) delete s[k];
      s.generation = this.version();
      this.change(owner, id, s);
      if (op === 'revoke') this.postCalls.push({ url: s.revoke, fields: { client_id: s.clientId, token: 'redacted' } });
      return null;
    } else throw new Error('unsupported'); // no rebind op exists
    for (const k of ['state', 'until', 'verifier']) delete s[k]; // Kotlin:168-169
    s.generation = this.version();
    this.change(owner, id, s);
    return null;
  }
  complete(url) { // McpRegistry.kt:172-197
    if (url.length >= 8192 || url.split('?')[0] !== MCP_CALLBACK || url.includes('#')) throw new Error('callback_invalid');
    const fields = {};
    for (const pair of (url.split('?')[1] ?? '').split('&')) {
      const [k, v = ''] = pair.split('=');
      const key = decodeURIComponent(k);
      if (Object.hasOwn(fields, key)) throw new Error('duplicate_param');
      fields[key] = decodeURIComponent(v);
    }
    const state = fields.state;
    if (!state) throw new Error('state_missing');
    const list = this.root[this.profile] ?? {};
    const matches = Object.keys(list).filter((k) => list[k].state === state);
    if (matches.length !== 1) throw new Error('state_not_unique');
    const id = matches[0];
    let s = this.row(this.profile, id);
    const valid = s.enabled && (s.until ?? 0) > this.clock;
    const verifier = s.verifier;
    for (const k of ['state', 'until', 'verifier']) delete s[k];
    this.change(this.profile, id, s);
    if (!valid || !fields.code || fields.error !== undefined) throw new Error('callback_rejected');
    delete s.refresh;
    this.exchange(s, { grant_type: 'authorization_code', redirect_uri: MCP_CALLBACK, code: fields.code, code_verifier: verifier });
    s.generation = this.version();
    this.change(this.profile, id, s);
  }
  reject(owner, id, generation, access) { // McpRegistry.kt:199-203
    const s = this.row(owner, id);
    if (s.generation === generation && s.access === access) {
      s.rejected = true;
      s.generation = this.version();
      this.change(owner, id, s);
    }
  }
  service(owner, id, generation, access = false) { // McpRegistry.kt:204-218
    const s = this.row(owner, id);
    if (s.generation !== generation || !s.enabled) throw new Error('generation_mismatch');
    if (s.rejected) throw new McpAuthRequired();
    if (access && s.clientId !== undefined) {
      if (s.access === undefined) throw new McpAuthRequired();
      if ((s.expires ?? 0) <= this.clock + 15000) {
        if (s.refresh === undefined) throw new McpAuthRequired();
        this.exchange(s, { grant_type: 'refresh_token', refresh_token: s.refresh, client_id: s.clientId, resource: s.url });
        this.change(owner, id, s);
        if ((s.expires ?? 0) <= this.clock) throw new McpAuthRequired();
      }
    }
    return s;
  }
}

function fakeClient(native, state) {
  return {
    async stream({ web: { mcp: q }, onEvent }) {
      const reply = (v) => onEvent({ web: { mcp: { ok: true, ...v } } });
      if (q.op === 'catalog') return reply(native.catalog(false)); // BunnyMcp.command -> McpExchange.command catalog(false)
      if (q.op === 'close') { state.handles.delete(q.handle); return reply({}); }
      if (q.op === 'read') {
        const body = state.handles.get(q.handle);
        state.handles.delete(q.handle);
        return reply(body ? { bytes: Buffer.from(body).toString('base64') } : { done: true });
      }
      if (q.op !== 'open') throw new Error('unexpected_op_' + q.op);
      if (state.fail401Next) { // McpExchange.kt:108-110 on 401 with existing access
        state.fail401Next = false;
        const current = native.rawRow(q.owner, q.service);
        native.reject(q.owner, q.service, q.revision, current.access);
        return onEvent({ web: { mcp: { ok: false, error: 'auth_required' } } }); // BunnyMcp.kt:78
      }
      try {
        native.service(q.owner, q.service, q.revision, true); // McpExchange.kt:70,91,104-106
      } catch (e) {
        return onEvent({ web: { mcp: { ok: false, error: e instanceof McpAuthRequired ? 'auth_required' : 'service_changed' } } });
      }
      const rpc = JSON.parse(q.body);
      if (!['initialize', 'notifications/initialized', 'tools/list', 'tools/call'].includes(rpc.method)) throw new Error('unexpected_rpc');
      state.methods.push(rpc.method);
      let result;
      if (rpc.method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: {} };
      else if (rpc.method === 'tools/list') result = { tools: state.tools.map((name) => ({ name, inputSchema: { type: 'object' } })) };
      else if (rpc.method === 'tools/call') result = { content: [{ type: 'text', text: 'ECHO_OK' }] };
      else result = {};
      const handle = 'h' + (++state.handleSeq);
      state.handles.set(handle, JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
      return reply({ handle, status: rpc.id ? 200 : 202, headers: { 'content-type': 'application/json' } });
    },
  };
}
const fakeState = (tools) => ({ handles: new Map(), handleSeq: 0, methods: [], fail401Next: false, tools });
let permSeq = 0;
async function searchTool(runtime, ctx, serviceId) {
  const call = { name: 'tool_search', params: { service: serviceId, query: 'echo' } };
  const prepared = runtime.prepare(call, ctx);
  const permission = { allow: true, action: call.name, requestId: 'perm_' + String(++permSeq).padStart(8, '0'), targetVersion: prepared.version };
  return runtime.invokeTool(call, { ...ctx, permission, bridgeModel: { providerId: 'fake', modelId: 'fake-model' } });
}
async function turnFor(device, sessionId = 's1') {
  const controller = new AbortController();
  const ctx = { role: 'assistant', sessionId, signal: controller.signal, check() { controller.signal.throwIfAborted(); } };
  const run = { role: 'assistant', model: { providerId: 'fake', modelId: 'fake-model' }, source: { kind: 'main', sessionId } };
  const tools = await device.turn(run, ctx);
  return { ctx, tools };
}

const out = { probe: 'mcp-rebind', platform: process.platform, node: process.version, kotlinExecuted: false, checks: [] };
const check = (name, detail) => { out.checks.push({ name, detail }); console.log('ok - ' + name + ' ' + JSON.stringify(detail)); };

const db = new DatabaseSync(':memory:');
try {
  const store = await mobilePlugins(db, true);
  const native = new NativeMcpContractDouble('profile-A');
  const state = fakeState(['echo']);
  const device = androidMcp(fakeClient(native, state), store, () => {});
  const id = 'plugin:rebind-demo', serviceId = 'rebind-demo.api';

  // 1) v1 works end-to-end through real JS androidMcp + contract double.
  const pkg1 = makePlugin('rebind-demo', '1.0.0', { tools: ['echo'] });
  await store.request(installOf(pkg1));
  await store.request({ op: 'enable', id, enabled: true });
  const rev1 = store.runtimeSnapshot()[0].revision;
  native.add({ owner: 'profile-A', id: serviceId, url: 'https://example.org/mcp', transport: 'http', plugin: 'rebind-demo', revision: rev1 });
  const gen1 = native.catalog(false).services[0].generation;
  let t = await turnFor(device);
  assert.ok(t.tools, 'v1 runtime exists');
  const found1 = await searchTool(t.tools, t.ctx, serviceId);
  assert.equal(found1.ok, true);
  check('v1-registration-works', { revision: rev1, generation: gen1, methods: state.methods.slice(), nativeCatalogFalseEnabled: native.catalog(false).services[0].enabled });

  // 2) v2 upgrade changes plugin revision; native row remains stale.
  const pkg2 = makePlugin('rebind-demo', '2.0.0', { tools: ['echo', 'write'] });
  const upgrade = { ...installOf(pkg2, { name: 'rebind-demo', previous: '1.0.0' }) };
  const plan = await store.request({ ...upgrade, op: 'previewUpdate' });
  await store.request({ ...upgrade, expectedRevision: plan.revision });
  assert.equal(store.runtimeSnapshot()[0].enabled, false);
  await store.request({ op: 'enable', id, enabled: true });
  const rev2 = store.runtimeSnapshot()[0].revision;
  assert.notEqual(rev2, rev1);
  const nativeRowV1 = native.catalog(false).services[0];
  assert.equal(nativeRowV1.revision, rev1);
  assert.equal(nativeRowV1.enabled, true);
  // Mirror mobile_bridge.dart:36-46 readiness check (sources vs native catalog(true)).
  const sources = device.sources();
  const nativeUi = native.catalog(true).services;
  const ready = nativeUi.filter((s) => s.enabled === true && (!s.requiresLogin || s.connected === true) && sources.some((src) => ['id', 'plugin', 'revision', 'url', 'transport'].every((k) => src[k] != null && src[k] === s[k])));
  assert.equal(ready.length, 0);
  t = await turnFor(device);
  assert.equal(t.tools, undefined, 'stale native row filtered out by androidMcp');
  let addRejected = null;
  try { native.add({ owner: 'profile-A', id: serviceId, url: 'https://example.org/mcp', transport: 'http', plugin: 'rebind-demo', revision: rev2 }); }
  catch (e) { addRejected = e.message; }
  assert.equal(addRejected, 'duplicate_service');
  native.control({ owner: 'profile-A', id: serviceId, op: 'disable', generation: nativeRowV1.generation });
  const rowDisabled = native.catalog(false).services[0];
  native.control({ owner: 'profile-A', id: serviceId, op: 'enable', generation: rowDisabled.generation });
  const rowReenabled = native.catalog(false).services[0];
  assert.equal(rowReenabled.revision, rev1);
  let rebindOp = null;
  try { native.control({ owner: 'profile-A', id: serviceId, op: 'rebind', generation: rowReenabled.generation }); }
  catch (e) { rebindOp = e.message; }
  assert.equal(rebindOp, 'unsupported');
  check('v2-revision-invalidates-native-row-and-add-duplicate', {
    rev1, rev2, planAdded: plan.added, nativeAfterEnable: rowReenabled, bridgeReadyCount: ready.length,
    androidMcpToolsAfterUpgrade: t.tools ? 'present' : 'absent', duplicateAddError: addRejected,
    nativeEnableKeepsRevision: true, rebindOpError: rebindOp,
  });

  // 3) Manual recovery requires delete then add (no rebind op).
  native.control({ owner: 'profile-A', id: serviceId, op: 'remove', generation: rowReenabled.generation });
  native.add({ owner: 'profile-A', id: serviceId, url: 'https://example.org/mcp', transport: 'http', plugin: 'rebind-demo', revision: rev2 });
  const gen2 = native.catalog(false).services[0].generation;
  state.methods.length = 0;
  t = await turnFor(device);
  assert.ok(t.tools, 'rebound runtime exists');
  const found2 = await searchTool(t.tools, t.ctx, serviceId);
  assert.equal(found2.ok, true);
  const toolNames = found2.result?.data?.tools?.map((x) => x.name) ?? [];
  check('delete-then-add-restores-v2', { newGeneration: gen2, methods: state.methods.slice(), discovered: toolNames });

  // 4) Rollback changes revision again (restoreId), so old v1/v2 native rows are stale.
  const rollbackPlan = await store.request({ op: 'previewRollback', id });
  await store.request({ op: 'rollback', id, expectedRevision: rollbackPlan.revision });
  await store.request({ op: 'enable', id, enabled: true });
  const rev3 = store.runtimeSnapshot()[0].revision;
  const restoredVersion = (await store.request({ op: 'list' })).items[0].version;
  assert.equal(restoredVersion, '1.0.0');
  assert.notEqual(rev3, rev1);
  assert.notEqual(rev3, rev2);
  const rowV2 = native.catalog(false).services[0];
  let rollbackAddRejected = null;
  try { native.add({ owner: 'profile-A', id: serviceId, url: 'https://example.org/mcp', transport: 'http', plugin: 'rebind-demo', revision: rev3 }); }
  catch (e) { rollbackAddRejected = e.message; }
  t = await turnFor(device);
  assert.equal(t.tools, undefined);
  native.control({ owner: 'profile-A', id: serviceId, op: 'remove', generation: rowV2.generation });
  native.add({ owner: 'profile-A', id: serviceId, url: 'https://example.org/mcp', transport: 'http', plugin: 'rebind-demo', revision: rev3 });
  t = await turnFor(device);
  assert.ok(t.tools);
  check('rollback-creates-new-revision-and-needs-rebind-again', {
    rev1, rev2, rev3, restoredVersion, duplicateAddError: rollbackAddRejected,
    toolsAfterRollbackWithoutRebind: 'absent', toolsAfterRemoveAdd: 'present',
  });

  // Remove the rebind plugin so the OAuth section observes only its own plugin.
  await store.request({ op: 'delete', id });
  assert.equal(store.runtimeSnapshot().length, 0);

  // 5) OAuth lifecycle on a tool-only plugin (skills: []), still through real mobilePlugins + androidMcp.
  const oauthPkg = makePlugin('oauth-demo', '1.0.0', { tools: ['echo'], skill: false });
  const oauthId = 'plugin:oauth-demo', oauthService = 'oauth-demo.api';
  await store.request(installOf(oauthPkg));
  await store.request({ op: 'enable', id: oauthId, enabled: true });
  const oauthRev = store.runtimeSnapshot().find((p) => p.name === 'oauth-demo').revision;
  native.add({
    owner: 'profile-A', id: oauthService, url: 'https://example.org/mcp', transport: 'http',
    plugin: 'oauth-demo', revision: oauthRev,
    clientId: 'synthetic-client', authorize: 'https://auth.example.org/authorize', token: 'https://auth.example.org/token',
    revoke: 'https://auth.example.org/revoke', scope: 'mcp:read',
  });
  const oauthRow = native.catalog(false).services.find((s) => s.id === oauthService);
  const oauthUi = native.catalog(true).services.find((s) => s.id === oauthService);
  const composer = createComposer({
    plugins: store,
    mainSessionId: 'main',
    mainModel: () => ({ providerId: 'fake', modelId: 'fake-model' }),
    taskModel: (s) => (s === 'task1' ? { providerId: 'fake', modelId: 'fake-model' } : null),
    snapshot: device.snapshot,
  });
  const beforeCatalog = await composer.catalog({});
  t = await turnFor(device);
  assert.equal(oauthRow.enabled, false);
  assert.equal(oauthUi.enabled, true);
  assert.equal(oauthUi.requiresLogin, true);
  assert.equal(oauthUi.connected, false);
  assert.equal(oauthUi.state, 'login_required');
  assert.equal(beforeCatalog.items.some((x) => x.id === 'plugin:oauth-demo'), false);
  assert.equal(t.tools, undefined);
  check('oauth-unconnected-hidden-from-js-and-composer', {
    catalogFalse: oauthRow, catalogTrue: oauthUi, composerKinds: beforeCatalog.items.map((x) => x.kind), tools: t.tools ? 'present' : 'absent',
  });

  const loginUrl1 = native.control({ owner: 'profile-A', id: oauthService, op: 'login', generation: oauthRow.generation });
  const loginState1 = new URL(loginUrl1).searchParams.get('state');
  assert.ok(loginUrl1.startsWith('https://auth.example.org/authorize?'));
  assert.equal(new URL(loginUrl1).searchParams.get('code_challenge_method'), 'S256');
  native.complete(MCP_CALLBACK + '?code=code-1&state=' + encodeURIComponent(loginState1));
  const oauthAfterLogin = native.catalog(false).services.find((s) => s.id === oauthService);
  const oauthUiAfterLogin = native.catalog(true).services.find((s) => s.id === oauthService);
  assert.equal(oauthAfterLogin.enabled, true);
  assert.equal(oauthUiAfterLogin.connected, true);
  assert.equal(oauthUiAfterLogin.state, 'authorized');
  const tokenCalls = native.postCalls.length;
  state.methods.length = 0;
  t = await turnFor(device);
  assert.ok(t.tools);
  const oauthFound = await searchTool(t.tools, t.ctx, oauthService);
  assert.equal(oauthFound.ok, true);
  const afterLoginComposer = await composer.catalog({});
  assert.equal(afterLoginComposer.items.some((x) => x.kind === 'plugin' && x.source === 'oauth-demo'), true);
  check('oauth-login-enables-runtime-and-composer', {
    generation: oauthAfterLogin.generation, tokenPostCount: tokenCalls,
    state: oauthUiAfterLogin.state, connected: oauthUiAfterLogin.connected,
    methods: state.methods.slice(), composerKinds: afterLoginComposer.items.map((x) => x.kind + ':' + x.source),
  });

  // 401 with an existing access token -> reject + generation bump; new turn/composer hidden; re-login recovers.
  // tool_search caches tools/list for 60s per session (bunny-mcp-catalog.mjs:123-163), so exercise 401 on mcp_invoke.
  const runtimeAfterLogin = t.tools;
  const ctx = t.ctx;
  const oauthToolRef = oauthFound.result.data.tools[0].tool_ref;
  const invokeCall = { name: 'mcp_invoke', params: { service: oauthService, tool_ref: oauthToolRef, arguments: {} } };
  const invokePrepared = runtimeAfterLogin.prepare(invokeCall, ctx);
  const invokePermission = { allow: true, action: invokeCall.name, requestId: 'perm_' + String(++permSeq).padStart(8, '0'), targetVersion: invokePrepared.version };
  state.fail401Next = true;
  let failed401;
  try { failed401 = await runtimeAfterLogin.invokeTool(invokeCall, { ...ctx, permission: invokePermission, bridgeModel: { providerId: 'fake', modelId: 'fake-model' } }); }
  catch (e) { failed401 = { threw: String(e.message) }; }
  assert.ok(failed401 && (failed401.threw === 'auth_required' || failed401.error === 'auth_required' || failed401.ok === false), '401 must surface auth_required: ' + JSON.stringify(failed401));
  const rejectedRow = native.rawRow('profile-A', oauthService);
  assert.equal(rejectedRow.rejected, true);
  const oauthUiRejected = native.catalog(true).services.find((s) => s.id === oauthService);
  const oauthRowRejected = native.catalog(false).services.find((s) => s.id === oauthService);
  assert.equal(oauthUiRejected.state, 'authorization_rejected');
  assert.equal(oauthUiRejected.connected, false);
  assert.equal(oauthRowRejected.enabled, false);
  t = await turnFor(device);
  assert.equal(t.tools, undefined);
  const rejectedComposer = await composer.catalog({});
  assert.equal(rejectedComposer.items.some((x) => x.kind === 'plugin'), false);
  check('oauth-401-rejects-token-and-hides-service', {
    failed401: failed401.error ?? failed401.threw ?? failed401, uiState: oauthUiRejected.state,
    connected: oauthUiRejected.connected, catalogFalseEnabled: oauthRowRejected.enabled,
    tools: t.tools ? 'present' : 'absent', composerKinds: rejectedComposer.items.map((x) => x.kind),
  });

  const loginUrl2 = native.control({ owner: 'profile-A', id: oauthService, op: 'login', generation: rejectedRow.generation });
  const loginState2 = new URL(loginUrl2).searchParams.get('state');
  native.complete(MCP_CALLBACK + '?code=code-2&state=' + encodeURIComponent(loginState2));
  const oauthRowRecovered = native.catalog(false).services.find((s) => s.id === oauthService);
  assert.equal(oauthRowRecovered.enabled, true);
  t = await turnFor(device);
  assert.ok(t.tools);
  const recovered = await searchTool(t.tools, t.ctx, oauthService);
  assert.equal(recovered.ok, true);
  check('oauth-relogin-recovers-runtime', { generation: oauthRowRecovered.generation, tokenPosts: native.postCalls.length, recovered: recovered.ok });

  // Connected OAuth service cannot be removed until forget clears local token (Kotlin:136).
  let removeError = null;
  try { native.control({ owner: 'profile-A', id: oauthService, op: 'remove', generation: oauthRowRecovered.generation }); }
  catch (e) { removeError = e.message; }
  assert.equal(removeError, 'token_present_remove_rejected');
  native.control({ owner: 'profile-A', id: oauthService, op: 'forget', generation: oauthRowRecovered.generation });
  const afterForget = native.catalog(false).services.find((s) => s.id === oauthService);
  native.control({ owner: 'profile-A', id: oauthService, op: 'remove', generation: afterForget.generation });
  assert.equal(native.catalog(false).services.some((s) => s.id === oauthService), false);
  check('oauth-connected-removal-requires-forget-first', { removeError, afterForgetEnabled: afterForget.enabled, removed: true });

  out.observations = {
    catalogUiDifference: 'McpRegistry.catalog(false) (used by McpExchange.command for JS) omits requiresLogin/connected and folds auth into enabled=false; catalog(true) (UI bunnyMcp list) includes them.',
    dormantJsChecks: 'bunny-mcp-android.mjs:63-65 checks fresh.requiresLogin/connected; bunny-composer.mjs:71 checks server.requiresLogin && !server.connected; production catalog(false) never supplies those keys; Kotlin enabled=false is the effective gate.',
    uiActionsForStale: 'mcp_page.dart:151-158 shows login only when !stale; connected true shows revoke/forget, otherwise remove. A stale connected OAuth row cannot be removed until forget clears access; non-OAuth stale rows show remove.',
    bridgeConnect: 'mobile_bridge.dart:105-108 connect only calls mcp enable on existing row; no rebind or re-add.',
  };
  out.staticReferences = {
    mobileStoreRevision: 'dsh-go/tooling/bunny-plugins/mobile.mjs:166-173,211-213,627-640,658-661',
    nativeContract: 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/accounts/McpRegistry.kt:50-79,97-171,199-218',
    exchange401: '.../McpExchange.kt:108-110',
    bunnyMcpCodes: '.../BunnyMcp.kt:60-86',
    previewUiList: 'dsh-go/app/lib/bunny/plugin_compat/mobile_bridge.dart:30-80,105-108; mcp_page.dart:121-163,196-201,293-330',
  };
} finally {
  db.close();
}
console.log(JSON.stringify(out, null, 2));
