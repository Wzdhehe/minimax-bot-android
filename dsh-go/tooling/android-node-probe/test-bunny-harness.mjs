// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { coordinate } from './bunny-actions.mjs';
import { taskCheckpoints, executionWindow, compactSteps } from './bunny-harness.mjs';
import { grantEvidence, mainHelpers, childInstructions } from './bunny-evidence.mjs';
import { createDeliverableStore } from './bunny-files.mjs';
import { createBunnyCodeExecutor } from '../../runtime/minimax-bot-host/bunny-code-executor.mjs';
import { executeBunnyCodeTool } from '../../runtime/minimax-bot-host/bunny-code-runner.mjs';

const model = {
  providerId: 'test',
  modelId: 'm',
  apiFormat: 'openai-completions',
  contextWindow: 128000,
  maxTokens: 2048,
};
const call = (name, args) => ({
  tool_calls: [{ id: 'c', function: { name, arguments: JSON.stringify(args) } }],
});
function setup(steps, role = 'task') {
  const db = new DatabaseSync(':memory:');
  db.transaction =
    (fn) =>
    (...args) => {
      db.exec('BEGIN');
      try {
        const value = fn(...args);
        db.exec('COMMIT');
        return value;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    };
  const store = createDeliverableStore({ db });
  const executor = createBunnyCodeExecutor();
  const run = { role, model, source: { kind: role, sessionId: 'A' }, permissionMode: 'default' };
  const requests = [],
    events = [];
  const controller = new AbortController();
  const options = {
    check() {
      controller.signal.throwIfAborted();
    },
    signal: controller.signal,
    input: [{ role: 'user', content: 'Verify the supporting documents' }],
    files: { store },
    client: {
      async stream({ request, onEvent, web }) {
        if (web) return options.web(web, onEvent);
        requests.push(request);
        const delta = steps.shift();
        assert.ok(delta, 'unexpected model call');
        if (delta instanceof Error) throw delta;
        onEvent({ choices: [{ delta }] });
      },
    },
    code: { run: (params, o) => executeBunnyCodeTool({ executor, store, params, source: 'task:A', ...o }) },
    onToolCall: (e) => events.push(e),
  };
  return {
    db,
    run,
    options,
    store,
    requests,
    events,
    controller,
    start: () => coordinate(run, options, () => {}),
  };
}
const done = { content: 'done' };
test('work and child loops run past old caps with the production restricted JS executor', async () => {
  for (const role of ['task', 'child']) {
    const f = setup(
      [...Array.from({ length: 10 }, (_, i) => call('run_code', { script: 'return ' + i + ';' })), done],
      role,
    );
    assert.deepEqual(await f.start(), ['done']);
    assert.equal(f.requests.length, 11);
    assert.equal(f.events.filter((e) => e.status === 'completed').length, 10);
    f.db.close();
  }
});
test('unchanged results stop polling; a time deadline is not a step counter', async () => {
  const f = setup(Array(3).fill(call('list_deliverables', {})));
  await f.start();
  assert.equal(f.run.ask.status, 'pending');
  let t = 0;
  const window = executionWindow('child', () => t);
  t = 151000;
  assert.equal(window.before([]), null);
  assert.match(window.hint, /seconds left/);
  t = 300000;
  assert.equal(window.before([]), 'time');
  f.db.close();
});
test('compact paired exchanges without losing latest instruction or latest result', () => {
  const messages = [{ role: 'user', content: 'keep' }];
  for (let i = 0; i < 12; i++)
    messages.push(
      { role: 'assistant', toolCall: { name: 'read', id: i } },
      { role: 'tool', toolCallId: i, content: 'row' + i },
    );
  assert.ok(compactSteps(messages));
  assert.equal(messages.length, 9);
  assert.equal(messages[0].content, 'keep');
  assert.equal(messages[1].toolCall.id, messages[2].toolCallId);
  assert.equal(messages.at(-1).content, 'row11');
});
test('interruption retains only scoped receipts, resume never executes stored operations', async () => {
  const f = setup([
    call('deliver_file', { name: 'a.txt', content: 'fixture-private' }),
    new Error('disconnect'),
  ]);
  f.options.checkpoint = taskCheckpoints(f.db)('A');
  await assert.rejects(f.start(), /disconnect/);
  const reopened = taskCheckpoints(f.db);
  assert.equal(reopened('B').hint, '');
  assert.match(reopened('A').hint, /deliver_file/);
  assert.doesNotMatch(reopened('A').hint, /fixture-private|a.txt/);
  const next = setup([call('deliver_file', { content: 'fixture-private', name: 'a.txt' }), done]);
  next.options.checkpoint = reopened('A');
  await next.start();
  assert.match(JSON.stringify(next.requests), /Previous incomplete/);
  assert.equal(next.events.length, 0);
  assert.match(JSON.stringify(next.requests[1].messages), /prior_effect_needs_verification/);
  assert.equal(reopened('A').hint, '');
  next.db.close();
  f.db.close();
});
test('task PTC reads local JSON, refuses nested writes and reports child events', async () => {
  const f = setup([
    call('run_code', {
      orchestrate: true,
      script:
        "const row=JSON.parse(callTool('read',{path:'a.txt'}));const blocked=JSON.parse(callTool('write',{path:'b.txt',content:'x'}));return [row.text,blocked.error];",
    }),
    done,
  ]);
  f.store.deliver({ name: 'a.txt', content: 'hello', source: 'task:A' });
  await f.start();
  const result = JSON.parse(f.events.at(-1).result);
  assert.deepEqual(result.result, ['hello', 'tool_not_allowed']);
  assert.equal(f.events[1].parentSequence, 1);
  assert.equal(f.store.list({}).files.length, 1);
  f.db.close();
});
test('parallel sources keep input order, validate the whole batch and preserve web approval', async () => {
  for (const mode of ['default', 'auto', 'bypassPermissions', 'invalid']) {
    const sources = [0, 1, 2, 3].map((i) => ({
      name: 'web_fetch',
      params: { url: 'https://example.org/' + i },
    }));
    if (mode === 'invalid') sources[3].params.url = 'file:///not-a-source';
    const f = setup([
      call('run_code', {
        sources,
        script: 'return JSON.parse(inputs.source0).content + JSON.parse(inputs.source3).content;',
      }),
      done,
    ]);
    f.run.permissionMode = mode === 'invalid' ? 'bypassPermissions' : mode;
    let peak = 0,
      active = 0,
      total = 0;
    f.options.web = async ({ url }, emit) => {
      total++;
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, url.endsWith('0') ? 30 : 5));
      active--;
      emit({ web: { source: url, untrusted: true, content: url.at(-1) } });
    };
    await f.start();
    const out = JSON.parse(f.events.at(-1).result);
    if (mode === 'bypassPermissions') {
      assert.equal(total, 4);
      assert.equal(peak, 3);
      assert.equal(out.result, '03');
    } else {
      assert.equal(total, 0);
      assert.equal(out.error.code, mode === 'invalid' ? 'invalid_request' : 'approval_required');
    }
    f.db.close();
  }
});
test('versioned evidence is task scoped and a child cannot re-delegate', async () => {
  const f = setup([call('read_evidence', { index: 0 }), done], 'child');
  const row = f.store.deliver({ name: 'a.txt', content: 'verified', source: 'task:A' });
  const args = { role: 'verifier', fileIds: [row.id] };
  assert.throws(() => grantEvidence(args, f.options.files, { kind: 'task', sessionId: 'B' }));
  f.run.grant = grantEvidence(args, f.options.files, { kind: 'task', sessionId: 'A' });
  await f.start();
  assert.match(JSON.stringify(f.requests[1].messages), /verified/);
  assert.deepEqual(
    f.requests[0].tools.map((t) => t.function.name),
    ['read_evidence', 'run_code'],
  );
  f.store.deliver({ name: 'a.txt', content: 'changed', source: 'task:A' });
  assert.equal(f.run.grant.read({ index: 0 }).error, 'source_changed');
  f.db.close();
});
test('ephemeral main helper uses no assignment, no persistent child, no recursive task', async () => {
  for (const subagent_type of ['explore', 'verifier']) {
    const params = { subagent_type, prompt: 'look up', done_when: 'cite' };
    const f = setup(
      [call('task', { agent_name: subagent_type, description: 'cite', prompt: 'look up' }), done],
      'assistant',
    );
    f.options.chief = { invoke: () => assert.fail() };
    f.options.createTask = () => assert.fail();
    f.options.helpers = mainHelpers({
      model,
      limit: 1,
      ctx: f.options,
      execute: async ({ grant }) => {
        assert.match(childInstructions(grant), /No delegation/);
        assert.equal(grant.role, subagent_type);
        return 'answer';
      },
    });
    await f.start();
    assert.match(JSON.stringify(f.requests[1].messages), /answer/);
    assert.equal((await f.options.helpers(params)).error, 'child_limit');
    f.db.close();
  }
  const leaf = setup([call('task', {})], 'child');
  leaf.options.helpers = () => assert.fail();
  await assert.rejects(leaf.start(), /unexpected_action/);
  leaf.db.close();
});
test('revoked full permission and cancelled requests do not initiate web reads', async () => {
  const source = call('run_code', {
    sources: [{ name: 'web_search', params: { query: 'public docs' } }],
    script: 'return JSON.parse(inputs.source0).error;',
  });
  const f = setup([source, done]);
  f.run.permissionMode = 'bypassPermissions';
  f.run.currentPermission = () => 'default';
  let calls = 0;
  f.options.web = () => {
    calls++;
  };
  await f.start();
  assert.equal(calls, 0);
  assert.equal(JSON.parse(f.events.at(-1).result).result, 'approval_required');
  f.db.close();
  const g = setup([source]);
  g.controller.abort();
  await assert.rejects(g.start(), /abort/i);
  assert.equal(g.requests.length, 0);
  g.db.close();
});
test('pending effects survive reopen without storing payloads and expire', () => {
  const db = new DatabaseSync(':memory:');
  const args = { name: 'secret.txt', content: 'private text' };
  taskCheckpoints(db, () => 0)('A').event({ phase: 'started', name: 'write', args });
  const recovered = taskCheckpoints(db, () => 100)('A');
  assert.ok(recovered.conflict('write', args));
  assert.ok(!recovered.conflict('write', { ...args, content: 'changed' }));
  assert.doesNotMatch(
    db.prepare('SELECT receipts FROM bunny_task_receipts').get().receipts,
    /private text|secret.txt/,
  );
  assert.equal(taskCheckpoints(db, () => 8 * 86400000)('A').hint, '');
  db.close();
});
