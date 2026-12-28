// SPDX-License-Identifier: AGPL-3.0-only
// Dynamic probe: Android runtimeSnapshot -> androidMcp/tool runtime registration, invocation and revocation.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { loadOfficial, loadMobile, buildPackage, installRequest, writeTree, withTempDir, repoRoot } from './probe-lib.mjs';

const official = await loadOfficial();
const { mobilePlugins } = await loadMobile();
const androidMcpUrl = pathToFileURL(path.join(repoRoot, 'dsh-go', 'tooling', 'android-node-probe', 'bunny-mcp-android.mjs')).href;
const { androidMcp } = await import(androidMcpUrl);

const pkg = buildPackage({
  fields: {
    apps: ['github.app.json'],
    mcpServers: ['servers.mcp.json'],
    hooks: ['hooks/hooks.json'],
    hostBindings: ['bindings/tool.binding.json'],
  },
  extra: {
    'github.app.json': JSON.stringify({ schemaVersion: 1, provider: 'github' }),
    'servers.mcp.json': JSON.stringify({
      schemaVersion: 1,
      mcpServers: {
        remote: { type: 'streamable-http', url: 'https://mcp.example.org/rpc', tools: [{ name: 'lookup', description: 'Synthetic lookup tool' }] },
        local: { type: 'stdio', command: 'node', args: ['server.mjs'] },
        authed: { type: 'streamable-http', url: 'https://mcp.example.org/authed', headers: { Authorization: 'Bearer synthetic' } },
      },
    }),
    'server.mjs': '// synthetic\n',
    'hooks/hooks.json': JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node "${PLUGIN_ROOT}/scripts/notice.cjs"', timeout: 5 }] }] },
    }),
    'scripts/notice.cjs': 'console.log(JSON.stringify({systemMessage:"synthetic"}));\n',
    'bindings/tool.binding.json': JSON.stringify({
      schemaVersion: 1, bindingId: 'search', logicalToolName: 'search',
      hostCapability: { id: 'search', version: 1 }, requiredSkills: ['review'], allowedSurfaces: ['interactive'],
    }),
  },
});

const officialRead = await withTempDir('rt-pkg-', async (dir) => {
  await writeTree(dir, pkg.files);
  try {
    const read = await official.readMiniMaxPluginPackage(dir, { source: 'OFFICIAL' });
    return { ok: true, hooks: (read.hooks ?? []).length, mcp: read.mcpServers.map((s) => s.name + ':' + s.resolvedServer.transport.type), apps: read.apps.length };
  } catch (error) {
    return { ok: false, error: String(error.code ?? error.message) };
  }
});
assert.deepEqual(officialRead, { ok: true, hooks: 1, mcp: ['remote:http', 'local:stdio', 'authed:http'], apps: 1 });
console.log('ok - official-package-has-command-hook-and-three-mcp-servers ' + JSON.stringify(officialRead));

const db = new DatabaseSync(':memory:');
let device;
// Default Preview wires every plugin change to closing the native MCP turn bridge.
const manager = await mobilePlugins(db, true, async () => { device?.close(); });
const { id } = await manager.request(installRequest('local', pkg.zip));
await manager.request({ op: 'enable', id, enabled: true });
const snapshot = manager.runtimeSnapshot();
assert.equal(snapshot.length, 1);
assert.equal(snapshot[0].name, 'demo');
assert.equal(snapshot[0].enabled, true);
assert.deepEqual(snapshot[0].hooks, []);
assert.deepEqual(snapshot[0].servers, [{ name: 'remote', url: 'https://mcp.example.org/rpc', transport: 'http', declared: ['lookup'] }]);
assert.ok(typeof snapshot[0].revision === 'string' && snapshot[0].revision.length === 64);
console.log('ok - runtime-snapshot-projects-only-https-no-headers-server-and-no-hooks ' + JSON.stringify({ servers: snapshot[0].servers, hooks: snapshot[0].hooks }));

const state = {
  rows: snapshot[0].servers.map((s) => ({
    id: snapshot[0].name + '.' + s.name, plugin: snapshot[0].name, revision: snapshot[0].revision,
    generation: 'gen1', enabled: true, url: new URL(s.url).href, transport: s.transport,
    ...(s.declared ? { declared: s.declared } : {}),
  })),
  handles: new Map(),
  methods: [],
  handleSeq: 0,
};
const client = {
  async stream({ web: { mcp: q }, onEvent }) {
    const reply = (value) => onEvent({ web: { mcp: { ok: true, ...value } } });
    if (q.op === 'catalog') return reply({ owner: 'local', services: state.rows });
    if (q.op === 'close') { state.handles.delete(q.handle); return reply({}); }
    if (q.op === 'read') {
      const body = state.handles.get(q.handle);
      state.handles.delete(q.handle);
      return reply(body ? { bytes: Buffer.from(body).toString('base64') } : { done: true });
    }
    if (q.op === 'open') {
      assert.equal(q.owner, 'local');
      assert.equal(q.service, 'demo.remote');
      const rpc = JSON.parse(q.body);
      state.methods.push(rpc.method);
      const result = rpc.method === 'initialize'
        ? { protocolVersion: '2025-06-18', capabilities: {} }
        : rpc.method === 'tools/list'
          ? { tools: [{ name: 'lookup', description: 'Synthetic lookup tool', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }] }
          : { content: [{ type: 'text', text: 'synthetic-result' }] };
      const handle = 'h' + (++state.handleSeq);
      state.handles.set(handle, JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
      return reply({ handle, status: rpc.id ? 200 : 202, headers: { 'content-type': 'application/json' } });
    }
    throw new Error('unexpected mcp op ' + q.op);
  },
};

let hookEvents = 0;
const audit = [];
device = androidMcp(client, manager, (event) => audit.push(event));
const sources = device.sources();
assert.deepEqual(sources, [{ id: 'demo.remote', plugin: 'demo', revision: snapshot[0].revision, url: 'https://mcp.example.org/rpc', transport: 'http', declared: ['lookup'] }]);
console.log('ok - android-mcp-sources-projected ' + JSON.stringify(sources));

const abort = new AbortController();
const ctx = { sessionId: 's1', signal: abort.signal, check() {} };
const run = { model: { providerId: 'synthetic', modelId: 'fake-model' }, source: { sessionId: 's1' }, role: 'assistant' };
const runtime = await device.turn(run, ctx);
assert.ok(runtime, 'androidMcp.turn should create a runtime for an enabled plugin server');
const tools = await runtime.listTools(ctx);
assert.ok(tools.some((tool) => tool.name === 'tool_search'));
assert.ok(tools.some((tool) => tool.name === 'mcp_invoke'));
const call = { name: 'tool_search', params: { service: 'demo.remote', query: 'lookup' } };
const prepared = runtime.prepare(call, ctx);
assert.equal(prepared.endpoint, 'https://mcp.example.org/rpc');
const grant = { allow: true, action: 'tool_search', requestId: 'perm_synthetic01', targetVersion: prepared.version };
const invoked = await runtime.invokeTool(call, { ...ctx, permission: grant, bridgeModel: run.model });
assert.equal(invoked.ok, true);
assert.match(JSON.stringify(invoked.result), /mcp__demo\.remote__lookup/);
assert.deepEqual(state.methods, ['initialize', 'notifications/initialized', 'tools/list']);
assert.equal(state.handles.size, 0);
assert.equal(hookEvents, 0);
console.log('ok - runtime-invokes-synthetic-mcp-after-explicit-grant ' + JSON.stringify({ methods: state.methods, ok: invoked.ok }));

const preparedBeforeDisable = runtime.prepare(call, ctx);
await manager.request({ op: 'enable', id, enabled: false });
assert.equal(manager.runtimeSnapshot()[0].enabled, false);
assert.deepEqual(device.sources(), []);
assert.deepEqual(await runtime.listTools(ctx), []);
assert.throws(() => runtime.prepare(call, ctx), (error) => /service_changed/.test(error.message));
await assert.rejects(
  runtime.invokeTool(call, {
    ...ctx,
    permission: { allow: true, action: 'tool_search', requestId: 'perm_synthetic02', targetVersion: preparedBeforeDisable.version },
    bridgeModel: run.model,
  }),
  (error) => /service_changed|stale_approval/.test(error.message),
);
console.log('ok - disable-plugin-publishes-close-and-revokes-running-runtime-list-prepare-invoke');

await manager.request({ op: 'enable', id, enabled: true });
const resnapshot = manager.runtimeSnapshot();
assert.equal(resnapshot[0].enabled, true);
assert.deepEqual(resnapshot[0].hooks, []);
const runtime2 = await device.turn(run, ctx);
assert.ok(runtime2);
assert.ok((await runtime2.listTools(ctx)).some((tool) => tool.name === 'tool_search'));
console.log('ok - re-enable-resync-restores-runtime-with-hooks-still-empty');

assert.ok(audit.length > 0 && audit.every((event) => typeof event.operation === 'string'));
assert.equal(hookEvents, 0);
runtime.close?.();
runtime2?.close?.();
device.close();
db.close();
console.log(JSON.stringify({ probe: 'snapshot-runtime', node: process.version, platform: process.platform, auditOperations: audit.map((a) => a.operation + ':' + a.ok) }, null, 2));
