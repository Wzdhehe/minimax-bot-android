// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { coordinate } from './bunny-actions.mjs';
import { createPermissionStore, validatePermissionCard } from './bunny-permissions.mjs';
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
import { androidMcp } from './bunny-mcp-android.mjs';
import { createComposer, references } from './bunny-composer.mjs';
import { createPreviewSendController } from './bunny-preview.mjs';

async function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let plugins = await mobilePlugins(db, true);
  const manifest = {
    schemaVersion: 1,
    name: 'v11-demo',
    version: '1.0.0',
    author: 'Test',
    description: 'Demo',
    icon: 'icon.png',
    category: 'Other',
    exampleQueries: [],
    apps: [],
    skills: ['skills/outline/SKILL.md'],
    mcpServers: ['tools.mcp.json'],
  };
  const bytes = Buffer.from(
    zipSync(
      {
        '.minimax-plugin/plugin.json': strToU8(JSON.stringify(manifest)),
        'icon.png': strToU8('icon'),
        'skills/outline/SKILL.md': strToU8('---\nname: outline\ndescription: Review files\n---\nREAD_ONLY_SAMPLE'),
        'tools.mcp.json': strToU8(
          JSON.stringify({
            schemaVersion: 1,
            mcpServers: {
              api: {
                type: 'streamable-http',
                url: 'https://example.org/mcp',
                tools: [{ name: 'echo', inputSchema: { type: 'object' } }],
              },
            },
          }),
        ),
      },
      { level: 0 },
    ),
  ).toString('base64');
  const { id } = await plugins.request({ op: 'install', kind: 'local', bytes });
  const calls = [],
    handles = new Map(),
    audit = [];
  const pkg = () => plugins.runtimeSnapshot()[0];
  const skill = pkg().skills[0];
  const service = {
    id: 'v11-demo.api',
    plugin: 'v11-demo',
    revision: pkg().revision,
    generation: 'g1',
    enabled: true,
    transport: pkg().servers[0].transport,
    url: 'https://example.org/mcp',
  };
  const f = {
    calls,
    service,
    owner: 'account1',
    audit,
    skill,
    db,
    enable: (enabled) => plugins.request({ op: 'enable', id, enabled }),
    hideSkill: () => plugins.request({ op: 'enable', id, name: skill, enabled: false }),
    remove: () => plugins.request({ op: 'delete', id }),
    async restart() {
      device.close();
      plugins = await mobilePlugins(db, true);
    },
    turn: (s, r) => plugins.turn(s, r),
  };
  const proxy = {
    available: () => plugins.available(),
    runtimeSnapshot: () => plugins.runtimeSnapshot(),
    composerCatalog(role) {
      if (plugins.composerCatalog) return [...plugins.composerCatalog(role), ...(f.extra ?? [])];
      if (!pkg()?.enabled) return [];
      const plugin = {
        kind: 'plugin',
        id: 'v11-demo',
        revision: pkg().revision,
        label: 'Demo',
        source: 'v11-demo',
      };
      return [plugin, ...pkg().skills.map((name) => ({ ...plugin, kind: 'skill', name })), ...(f.extra ?? [])];
    },
  };
  const device = (f.device = androidMcp(
    {
      async stream({ web: { mcp: q }, onEvent }) {
        const reply = (v) => onEvent({ web: { mcp: { ok: true, ...v } } });
        if (q.op === 'catalog') return reply({ owner: f.owner, services: [{ ...service }] });
        if (q.op === 'close') {
          handles.delete(q.handle);
          return reply({});
        }
        if (q.op === 'read') {
          const payload = handles.get(q.handle);
          if (!payload) return reply({ done: true });
          handles.delete(q.handle);
          if (payload.method === 'tools/call') await f.during?.();
          return reply({ bytes: Buffer.from(payload.data).toString('base64') });
        }
        assert.equal(q.op, 'open');
        assert.match(q.approval, /^perm_/);
        const { method, id, params } = JSON.parse(q.body);
        calls.push(method);
        if (method === 'tools/call') assert.equal(params.name, 'echo');
        const result =
          method === 'initialize'
            ? { protocolVersion: '2025-06-18', capabilities: {} }
            : method === 'tools/list'
              ? { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }
              : { content: [{ type: 'text', text: 'ECHO_SAMPLE_RESULT' }] };
        const handle = String(calls.length);
        handles.set(handle, { method, data: JSON.stringify({ jsonrpc: '2.0', id, result }) });
        reply({ handle, status: id ? 200 : 202, headers: { 'content-type': 'application/json' } });
      },
    },
    proxy,
    (e) => audit.push(e),
  ));
  t.after(device.close);
  f.composer = createComposer({
    plugins: proxy,
    mainSessionId: 'main',
    mainModel: () => model,
    taskModel: (s) => (s === 'task1' ? model : null),
    snapshot: device.snapshot,
  });
  f.refs = async (sessionId) =>
    (await f.composer.catalog(sessionId ? { sessionId } : {})).items.map(({ kind, id, revision, name }) => ({
      kind,
      id,
      revision,
      ...(name ? { name } : {}),
    }));
  return f;
}

test('bound references: disabled, enabled, conflict, stale queue, cross-account, restart, uninstall', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.refs(), []);
  await f.enable(true);
  const refs = await f.refs();
  assert.equal(refs.length, 2);
  assert.deepEqual(await f.composer.bind([...refs, ...refs]), refs);
  await assert.rejects(f.composer.catalog({ role: 'task' }), /reselect/);
  await assert.rejects(f.composer.catalog({ sessionId: 'missing' }), /reselect/);
  await assert.rejects(f.composer.bind(refs, 'task1'), /reselect/);
  await assert.rejects(f.composer.bind([{ ...refs[1], id: 'other' }]), /reselect/);
  for (const bad of [
    null,
    {},
    Array(17).fill(refs[0]),
    [{ ...refs[1], path: 'bad' }],
    [{ ...refs[1], body: 'body' }],
  ])
    assert.throws(() => references(bad), /reselect/);
  f.extra = [{ ...refs.find((r) => r.kind === 'skill'), id: 'other' }];
  await assert.rejects(f.composer.bind(refs), /reselect/);
  f.extra = [];
  f.owner = 'account2';
  await assert.rejects(f.composer.bind(refs), /reselect/);
  f.owner = 'account1';
  await f.restart();
  assert.deepEqual(await f.refs(), refs);
  await f.enable(false);
  await assert.rejects(f.composer.bind(refs), /reselect/);
  await f.remove();
  assert.deepEqual(await f.refs(), []);
  assert.deepEqual(f.calls, []);
});

test('main send preserves text, quote and retry refs, legacy send never queries catalog', async (t) => {
  const f = await fixture(t);
  await f.enable(true);
  const selections = await f.refs(),
    runs = [],
    messages = [];
  const submit = createPreviewSendController({
    bindSelections: (input) => f.composer.bind(input),
    selection: () => model,
    permissionMode: () => 'default',
    quoteOf: (q) => q,
    fileOf: (x) => x,
    onStart: (r) => runs.push(r),
    onFinish() {},
    submitText: async (text) => {
      messages.push(text);
      return { completion: Promise.resolve({ status: 'completed' }) };
    },
  });
  const body = { text: '原文 /a', file: { name: 'a.txt' }, quote: { role: 'user', text: '引用' }, selections };
  await submit(body);
  await submit(body);
  assert.deepEqual(runs[0].selections, selections);
  assert.deepEqual(runs[1].quote, body.quote);
  assert.deepEqual(runs[0].file, body.file);
  await f.enable(false);
  await assert.rejects(submit(body), /reselect/);
  await submit({ text: 'legacy' });
  assert.equal(runs[2].selections, undefined);
  assert.deepEqual(messages, [body.text, body.text, 'legacy']);
  assert.deepEqual(f.calls, []);
});

for (const role of ['assistant', 'task'])
  test(role + ' real skill → approve discovery → approve invocation → model receives echo', async (t) => {
    const f = await fixture(t);
    await f.enable(true);
    const sessionId = role === 'task' ? 'task1' : 'main';
    const selections = await f.refs(role === 'task' ? sessionId : undefined);
    const store = createPermissionStore({ db: f.db });
    const seen = [];
    async function turn(permission) {
      const run = {
        id: 'run',
        role,
        replyThroughSend: role === 'assistant',
        source: { kind: role === 'task' ? 'task' : 'main', sessionId },
        model,
        selections,
        permissionMode: 'bypassPermissions',
        permission,
      };
      const context = { ...ctx, sessionId };
      const tools = await f.device.turn(run, context);
      const result = await coordinate(
        run,
        {
          ...context,
          ...(role === 'assistant' ? { chief: {}, publish: async () => {} } : {}),
          composer: f.composer,
          mobileSkills: f.turn(sessionId, role),
          toolRuntime: tools,
          input: [{ role: 'user', content: '原始目标' }],
          client: {
            stream({ request, onEvent }) {
              const n = seen.push(JSON.stringify(request));
              const call = (name, args) => ({
                tool_calls: [{ id: 'c' + n, function: { name, arguments: JSON.stringify(args) } }],
              });
              const service = f.service.id;
              const delta =
                n === 1
                  ? call('skill', { name: f.skill })
                  : n === 2
                    ? call('tool_search', { service, query: 'echo' })
                    : n === 3
                      ? call('mcp_invoke', { service, tool_name: 'mcp__v11-demo.api__echo', arguments: {} })
                      : role === 'assistant'
                        ? call('send_to_user', { content: ['done'], end_turn: true })
                        : { content: 'done' };
              onEvent({ choices: [{ delta }] });
            },
          },
        },
        () => {},
      );
      if (!run.ask) assert.deepEqual(result, ['done']);
      return run;
    }
    let run = await turn();
    assert.equal(seen.length, 2);
    const first = seen[0].split('Never substitute a different source or bypass approvals.').at(-1);
    assert.match(first, /v11-demo\.api/);
    assert.ok(first.includes(f.skill));
    assert.match(seen[0], /Explicit user selections/);
    assert.match(seen[0], /原始目标/);
    assert.doesNotMatch(seen[0], /READ_ONLY_SAMPLE/);
    assert.match(seen[1], /READ_ONLY_SAMPLE/);
    for (const action of ['tool_search', 'mcp_invoke']) {
      const card = validatePermissionCard(run.ask.permission);
      assert.equal(card.action, action);
      assert.equal(f.calls.length, action === 'tool_search' ? 0 : 3);
      store.create({ messageId: card.requestId, permission: card });
      store.claim({ ...card, messageId: card.requestId, decision: 'allow' });
      run = await turn({ ...card, allow: true });
    }
    assert.match(seen[2], /mcp__v11-demo.api__echo/);
    assert.match(seen[3], /ECHO_SAMPLE_RESULT/);
    assert.equal(seen.length, 4);
    assert.deepEqual(f.calls, [
      'initialize',
      'notifications/initialized',
      'tools/list',
      'initialize',
      'notifications/initialized',
      'tools/call',
    ]);
    assert.doesNotMatch(JSON.stringify(f.audit), /READ_ONLY_SAMPLE|ECHO_SAMPLE_RESULT/);
  });

for (const point of ['queued', 'approved', 'streaming'])
  for (const change of ['disable', 'uninstall', 'switch', 'cancel', 'rotate']) {
    test(point + ' / ' + change + ' fences v11-demo', async (t) => {
      const f = await fixture(t);
      await f.enable(true);
      const controller = new AbortController();
      const c = {
        sessionId: 'task1',
        signal: controller.signal,
        check() {
          controller.signal.throwIfAborted();
        },
        role: 'task',
      };
      const refs = await f.refs(c.sessionId);
      const revoke = () =>
        ({
          disable: () => f.enable(false),
          uninstall: () => f.remove(),
          switch: () => (f.owner = 'account2'),
          cancel: () => controller.abort(),
          rotate: () => (f.service.generation = 'g2'),
        })[change]();
      if (point === 'queued') {
        await revoke();
        await assert.rejects(f.composer.bind(refs, c.sessionId, c.signal));
        assert.deepEqual(f.calls, []);
        return;
      }
      const run = { model, role: 'task', source: { kind: 'task', sessionId: c.sessionId } };
      const rt = await f.device.turn(run, c);
      const service = f.service.id;
      const approve = (call, n) => ({
        ...c,
        permission: {
          allow: true,
          action: call.name,
          requestId: 'perm_00000000' + n,
          targetVersion: rt.prepare(call, c).version,
        },
      });
      const search = { name: 'tool_search', params: { service, query: 'echo' } };
      const listed = await rt.invokeTool(search, approve(search, 1));
      const tool_ref = listed.result.data.tools[0].tool_ref;
      const call = { name: 'mcp_invoke', params: { service, tool_ref, arguments: {} } };
      const grant = approve(call, 2);
      const other = { ...c, sessionId: 'other' };
      const foreign = await f.device.turn({ ...run, source: { sessionId: 'other' } }, other);
      assert.throws(() => foreign.prepare(call, other));
      if (point === 'approved') await revoke();
      else f.during = revoke;
      const result = await rt.invokeTool(call, grant).catch(() => ({ ok: false }));
      assert.equal(result.ok, false);
      assert.doesNotMatch(JSON.stringify([result, f.audit]), /ECHO_SAMPLE_RESULT/);
      await assert.rejects(rt.invokeTool(call, grant));
      assert.equal(f.calls.filter((v) => v === 'tools/call').length, point === 'approved' ? 0 : 1);
    });
  }

test('MCP-only plugin remains selectable without loading the disabled Skill', async (t) => {
  const f = await fixture(t);
  await f.enable(true);
  await f.hideSkill();
  const refs = await f.refs();
  assert.deepEqual(
    refs.map((r) => r.kind),
    ['plugin'],
  );
  const reminder = await f.composer.reminder(refs);
  assert.match(reminder, /v11-demo\.api/);
  assert.doesNotMatch(reminder, /outline/);
  f.service.enabled = false;
  await assert.rejects(f.composer.bind(refs), /reselect/);
  assert.deepEqual(f.calls, []);
});

test('missing adapter fails closed for selections only', async () => {
  const composer = createComposer({ plugins: { available: () => true } });
  await assert.rejects(composer.catalog({}), /composer_unavailable/);
  assert.equal(await composer.bind(undefined), undefined);
});

test('ordinary chat stays local to the model and a stale model turn cannot request discovery', async (t) => {
  const f = await fixture(t);
  await f.enable(true);
  const selections = await f.refs('task1');
  const context = { ...ctx, sessionId: 'task1' };
  let modelCalls = 0,
    guestCalls = 0;
  async function chat(selected) {
    const run = {
      id: 'run',
      role: 'task',
      source: { kind: 'task', sessionId: 'task1' },
      model,
      ubuntu: {
        tools: [],
        execute() {
          guestCalls++;
        },
        plan() {
          guestCalls++;
        },
      },
      selections: selected,
    };
    const tools = await f.device.turn(run, context);
    const result = await coordinate(
      run,
      {
        ...context,
        composer: f.composer,
        mobileSkills: f.turn('task1', 'task'),
        toolRuntime: tools,
        input: [{ role: 'user', content: 'hi' }],
        client: {
          stream({ request, onEvent }) {
            modelCalls++;
            if (!selected) {
              assert.doesNotMatch(JSON.stringify(request), /Explicit user selections/);
              onEvent({ choices: [{ delta: { content: 'hi' } }] });
              return;
            }
            f.owner = 'account2';
            onEvent({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        id: 'stale',
                        function: {
                          name: 'tool_search',
                          arguments: JSON.stringify({ service: f.service.id, query: 'echo' }),
                        },
                      },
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
    assert.equal(run.ask, undefined);
    return result;
  }
  assert.deepEqual(await chat(), ['hi']);
  await assert.rejects(chat(selections), /composer_reselect/);
  assert.equal(modelCalls, 2);
  assert.equal(guestCalls, 0);
  assert.deepEqual(f.calls, []);
});
