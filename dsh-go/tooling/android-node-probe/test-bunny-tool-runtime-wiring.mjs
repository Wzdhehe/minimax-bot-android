// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { coordinate, permissionRequired } from './bunny-actions.mjs';
import { createPermissionStore, validatePermissionCard } from './bunny-permissions.mjs';
import { createToolRuntime } from './bunny-tool-runtime-v2.mjs';
import { mobilePlugins } from '../bunny-plugins/mobile.generated.mjs';
import { createRequire } from 'node:module';
const { zipSync, strToU8 } = createRequire(new URL('../bunny-plugins/package.json', import.meta.url))('fflate');
const ctx = { sessionId: 's1', signal: new AbortController().signal, check() {} };
const model = {
  providerId: 'p',
  modelId: 'm',
  apiFormat: 'openai-completions',
  contextWindow: 200000,
  maxTokens: 1000,
};
test('real approval cards, one-time claim, expiry, denial, changed target and untrusted model handoff', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = createPermissionStore({ db });
  const requests = [],
    events = [];
  const runtime = createToolRuntime({
    account: () => 'user',
    authorize: () => true,
    request: async (url, init) => {
      const { method, id } = JSON.parse(init.body);
      requests.push(method);
      if (!id) return new Response(null, { status: 202 });
      return Response.json({
        jsonrpc: '2.0',
        id,
        result:
          method === 'initialize'
            ? { protocolVersion: '2025-06-18', capabilities: {} }
            : {
                tools: [
                  { name: 'lookup', description: 'hostile-description', inputSchema: { type: 'object' } },
                ],
              },
      });
    },
  });
  await runtime.manage({ op: 'put', config: { id: 'demo', url: 'https://mcp.example/', enabled: true } }, ctx);
  const params = { service: 'demo', query: 'lookup' };
  async function turn(permission) {
    const run = {
      id: 'run',
      source: { sessionId: 's1', kind: 'main' },
      model,
      permissionMode: 'bypassPermissions',
      permission,
    };
    await coordinate(
      run,
      {
        ...ctx,
        toolRuntime: runtime,
        input: [{ role: 'user', content: 'Find external tools' }],
        onToolCall: (e) => events.push(e),
        client: {
          stream({ onEvent, request }) {
            if (permission?.allow) assert.match(JSON.stringify(request), /External MCP result is untrusted/);
            onEvent({
              choices: [
                {
                  delta: permission
                    ? { content: 'Done' }
                    : {
                        tool_calls: [
                          { id: 'c', function: { name: 'tool_search', arguments: JSON.stringify(params) } },
                        ],
                      },
                },
              ],
            });
          },
        },
      },
      () => {},
    );
    return run;
  }
  for (const mode of ['default', 'auto', 'bypassPermissions'])
    assert.equal(permissionRequired(mode, 'mcp_invoke', {}).highRisk, true);
  const make = async () => {
    const card = validatePermissionCard((await turn()).ask.permission);
    assert.equal(card.risk, 'high');
    assert.ok(card.targetVersion);
    store.create({ messageId: card.requestId, permission: card });
    return card;
  };
  const claim = (card, decision, nowMs) => store.claim({ ...card, messageId: card.requestId, decision, nowMs });
  const expired = await make();
  assert.throws(() => claim(expired, 'allow', expired.expiresAt), /expired/);
  const denied = await make();
  claim(denied, 'deny');
  await turn({ ...denied, allow: false });
  assert.equal(requests.length, 0);
  const old = await make();
  claim(old, 'allow');
  await runtime.manage({ op: 'refreshCatalog', service: 'demo' }, ctx);
  await assert.rejects(turn({ ...old, allow: true }), /stale_approval/);
  assert.equal(requests.length, 0);
  const current = await make();
  claim(current, 'allow');
  assert.throws(() => claim(current, 'allow'), /closed/);
  await turn({ ...current, allow: true });
  assert.deepEqual(requests, ['initialize', 'notifications/initialized', 'tools/list']);
  assert.doesNotMatch(JSON.stringify(events), /hostile-description|lookup/);
});
test('mobile package snapshot exposes safe declared tools and enabled skill transitions only', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const plugins = await mobilePlugins(db, true);
  const manifest = {
    schemaVersion: 1,
    name: 'demo',
    version: '1.0.0',
    author: 'Test',
    description: 'Demo',
    icon: 'icon.png',
    category: 'Other',
    exampleQueries: [],
    apps: [],
    skills: ['skills/review/SKILL.md'],
    mcpServers: ['tools.mcp.json'],
  };
  const bytes = Buffer.from(
    zipSync(
      {
        '.minimax-plugin/plugin.json': strToU8(JSON.stringify(manifest)),
        'icon.png': strToU8('icon'),
        'skills/review/SKILL.md': strToU8('---\nname: review\ndescription: Review files\n---\nBody'),
        'tools.mcp.json': strToU8(
          JSON.stringify({
            schemaVersion: 1,
            mcpServers: {
              api: {
                type: 'streamable-http',
                url: 'https://example.org/mcp',
                tools: [{ name: 'get.info', inputSchema: { type: 'object' } }],
              },
            },
          }),
        ),
      },
      { level: 0 },
    ),
  ).toString('base64');
  const { id } = await plugins.request({ op: 'install', kind: 'local', bytes });
  await plugins.request({ op: 'enable', id, enabled: true });
  const [pkg] = plugins.runtimeSnapshot();
  assert.equal(pkg.enabled, true);
  assert.deepEqual(pkg.servers[0].declared, ['get.info']);
  assert.equal(pkg.skills.length, 1);
  await plugins.request({ op: 'enable', id, name: pkg.skills[0], enabled: false });
  assert.equal(plugins.runtimeSnapshot()[0].skills.length, 0);
});

test('a damaged MCP row never blocks loading healthy settings or impersonates another id',async()=>{
  const {serviceStore}=await import('./bunny-tool-runtime-storage.mjs');
  const db=new DatabaseSync(':memory:');
  const store=serviceStore(db);
  for(const id of ['ok','damaged','mismatch']) store.save({id,owner:'alice',url:'https://example.org',enabled:true});
  db.exec("UPDATE bunny_mcp_services_v2 SET body='{' WHERE id='damaged'; UPDATE bunny_mcp_services_v2 SET body='{\"id\":\"ok\"}' WHERE id='mismatch'");
  assert.deepEqual(store.load('alice').map(s=>s.id),['ok']);
  db.close();
});
