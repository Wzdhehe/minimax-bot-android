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
    code: { run: (params, o) => executeBunnyCodeTool({ executor, store: o.outputStore ?? store, params, source: 'task:A', ...o }) },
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
    const events=[];
    f.options.toolRuntime={listTools:()=>[], lifecycle:event=>events.push(event)};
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
    assert.deepEqual(events,['UserPromptSubmit','SubagentStart','SubagentStop','Stop']);
    const active=f.options.helpers(params);
    assert.equal((await f.options.helpers(params)).error, 'child_limit');
    assert.equal((await active).ok,true);
    assert.equal((await f.options.helpers(params)).ok,true);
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

import { progressStore, cacheTokens, streamSafely, resultPages } from './bunny-harness-v2.mjs';
import {
  createBunnyTaskEventStore,
  createBunnyTaskEventRecorder,
} from '../../runtime/minimax-bot-host/bunny-task-events.mjs';

test('safe recovery binds an unclosed model boundary to one session, turn and model', () => {
  const db = new DatabaseSync(':memory:');
  let clock = 10;
  const store = progressStore(db, () => clock);
  const progress = store.open('s', 't', model, true);
  const eligible = () => store.eligible('s', 't', model);
  progress.before();
  assert.equal(eligible(), false);
  progress.received();
  progress.event({ phase: 'started', name: 'read' });
  assert.equal(eligible(), false);
  progress.event({ phase: 'finished', name: 'read', status: 'completed' });
  progress.before();
  assert.ok(eligible());
  assert.equal(store.eligible('s', 'other', model), false);
  assert.equal(store.eligible('s', 't', { ...model, modelId: 'other' }), false);
  clock += 3600000;
  assert.equal(eligible(), false);
  clock = 15;
  progress.received();
  progress.event({ phase: 'started', name: 'write' });
  progress.event({ phase: 'finished', name: 'write', status: 'completed' });
  progress.before();
  assert.equal(eligible(), false);
  const second = store.open('s', 'next', model, true);
  second.event({ phase: 'finished', name: 'read', status: 'completed' });
  second.before();
  progress.close();
  assert.ok(store.eligible('s', 'next', model));
  second.close();
  assert.equal(store.eligible('s', 'next', model), false);
  db.close();
});

test('actual coordinator blocks extra tools during recovery even after browser refresh', async () => {
  const f = setup([call('list_deliverables', {}), call('deliver_file', { name: 'x', content: 'no' })]);
  f.run.recovery = true;
  f.run.browser = true;
  f.run.refreshBrowser = () => assert.fail();
  await assert.rejects(f.start(), /unexpected_action/);
  assert.equal(f.store.list({}).files.length, 0);
  for (const req of f.requests)
    assert.ok(
      !req.tools.some((t) =>
        ['phone_flow', 'browser', 'run_code', 'subagents', 'deliver_file'].includes(t.function.name),
      ),
    );
  f.db.close();
});

test('write barrier survives receipt eviction and separate file lists stay attached to their own actions', () => {
  const db = new DatabaseSync(':memory:');
  const open = taskCheckpoints(db),
    r = open('s');
  const args = { name: 'a', content: 'fixture' };
  const act = (name) => {
    r.event({ name, phase: 'started', args });
    r.event({ name, phase: 'finished', status: 'completed' });
  };
  act('deliver_file');
  r.artifacts(['f1']);
  act('read');
  r.artifacts(['f1']);
  assert.equal(open('s').hint.split('f1').length, 2);
  for (let i = 0; i < 40; i++) act('read');
  assert.ok(open('s').conflict('deliver_file', args));
  assert.equal(open('other').conflict('deliver_file', args), false);
  r.finish();
  assert.equal(open('s').conflict('deliver_file', args), false);
  db.close();
});

test('turn scoped paging preserves Unicode, excludes attachments and invalidates handles', () => {
  const p = resultPages(),
    text = JSON.stringify({ ok: true, text: '📦'.repeat(14000) });
  const first = JSON.parse(p.store('read', text));
  assert.equal(p.store('read_attachment', text), text);
  assert.equal(JSON.parse(p.store('read', text)).handle, first.handle);
  let part = first,
    all = first.text;
  while (part.nextOffset !== null) {
    part = JSON.parse(p.page({ handle: first.handle, offset: part.nextOffset }));
    all += part.text;
  }
  assert.equal(all, text);
  assert.equal(JSON.parse(resultPages().page(first)).ok, false);
  p.clear();
  assert.equal(JSON.parse(p.page(first)).ok, false);
});

for (const role of ['assistant','task']) test(role+' tool page becomes visible only after an actual large result', async () => {
  const f = setup([done],role);
  const file = f.store.deliver({ name: 'big.txt', content: 'x'.repeat(20000), source: 'task:A' });
  let n = 0;
  f.options.client.stream = async ({ request, onEvent }) => {
    const visible = request.tools.some((t) => t.function.name === 'read_tool_page');
    assert.equal(visible, n > 0);
    let delta;
    if (n === 0) delta = role==='assistant' ? call('run_code',{code:'return "x".repeat(16000);'}) : call('read_deliverable', { id: file.id });
    else if (n === 1) {
      const p = JSON.parse(request.messages.at(-1).content);
      assert.equal(p.nextOffset, 4096);
      delta = call('read_tool_page', { handle: p.handle, offset: p.nextOffset });
    } else {
      assert.equal(JSON.parse(request.messages.at(-1).content).offset, 4096);
      delta = done;
    }
    n++;
    onEvent({ choices: [{ delta }] });
  };
  await f.start();
  assert.equal(n, 3);
  f.db.close();
});

test('PTC catalog, stable local sources and ordered new outputs use the production runner', async () => {
  const steps = [
    call('run_code', {
      orchestrate: true,
      script: "return JSON.parse(callTool('ptc_catalog',{})).tools.map(t=>t.name);",
    }),
    done,
  ];
  const f = setup(steps);
  const a = f.store.deliver({ name: 'a.txt', content: 'a', source: 'task:A' });
  const b = f.store.deliver({ name: 'b.txt', content: 'b', source: 'task:A' });
  const sources = [b, a].map((row) => ({ name: 'read_deliverable', params: { id: row.id } }));
  steps.splice(
    1,
    0,
    call('run_code', {
      sources,
      script:
        "const s=JSON.parse(inputs.source0).text+JSON.parse(inputs.source1).text;writeOutput('first.txt',s);writeOutput('second.txt',s);return s;",
    }),
  );
  await f.start();
  const rows = f.events
    .filter((e) => e.name === 'run_code' && e.phase === 'finished')
    .map((e) => JSON.parse(e.result));
  assert.ok(rows[0].result.includes('read'));
  assert.ok(!rows[0].result.includes('write'));
  assert.equal(rows[1].result, 'ba');
  assert.deepEqual(
    rows[1].published.map((p) => p.name),
    ['first.txt', 'second.txt'],
  );
  f.db.close();
});

test('mixed local and external batches are rejected before any read', async () => {
  const f = setup([
    call('run_code', {
      sources: [
        { name: 'read_deliverable', params: { id: 'x' } },
        { name: 'web_fetch', params: { url: 'https://example.org/' } },
      ],
      script: 'return 1;',
    }),
    done,
  ]);
  f.run.permissionMode = 'bypassPermissions';
  f.options.web = () => assert.fail();
  await f.start();
  assert.ok(!f.events.some((e) => e.parentSequence));
  assert.equal(JSON.parse(f.events.at(-1).result).ok, false);
  f.db.close();
});

test('only transient transport failures before the first event retry and cancellation interrupts backoff', async () => {
  let n = 0;
  const transient = Object.assign(Error('offline'), { code: 'ECONNRESET' });
  const client = {
    stream: async () => {
      if (++n < 3) throw transient;
    },
  };
  assert.equal(
    await streamSafely(
      client,
      {},
      true,
      () => {},
      async () => {},
    ),
    2,
  );
  n = 0;
  await assert.rejects(
    streamSafely(
      {
        stream: async (o) => {
          n++;
          o.onEvent({});
          throw transient;
        },
      },
      { onEvent() {} },
      true,
      () => {},
    ),
    /offline/,
  );
  assert.equal(n, 1);
  const c = new AbortController();
  n = 0;
  const pending = streamSafely(client, { signal: c.signal }, true, () => c.signal.throwIfAborted());
  c.abort();
  await assert.rejects(pending, {code:'broker_cancelled'});
  assert.equal(n, 1);
});
test('V3 preflight and backoff cancellation never expose the caller reason or retry', async () => {
  for (const before of [true, false]) {
    const c = new AbortController();
    const cancel = () => c.abort(new Error('private caller reason'));
    if (before) cancel();
    let attempts = 0;
    const client = { async stream() {
      attempts++;
      throw Object.assign(Error('offline'), {code:'ECONNRESET'});
    } };
    await assert.rejects(streamSafely(client, {signal:c.signal}, true,
      () => c.signal.throwIfAborted(), async () => {
        cancel();
        c.signal.throwIfAborted();
      }), {name:'BrokerError', code:'broker_cancelled', message:'broker_cancelled'});
    assert.equal(attempts, before ? 0 : 1);
  }
});

test('reported tokens and cache counters remain scoped and do not persist event text', async () => {
  const f = setup([done]);
  const store = progressStore(f.db);
  f.options.progress = store.open('s', 't', model, false);
  f.options.client.stream = async ({ onEvent }) =>
    onEvent({
      choices: [{ delta: done }],
      usage: { prompt_tokens: 123, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 43 } },
    });
  await f.start();
  const [item] = store.totals('s');
  assert.equal(item.input, 123);
  assert.equal(item.output, 5);
  assert.equal(item.cached, 43);
  assert.equal(cacheTokens({ message: { usage: { cache_read_input_tokens: 101 } } }), 101);
  assert.deepEqual(store.totals('other'), []);
  f.db.close();
});
test('PTC child calls keep the parent on both persisted events', () => {
  const db = new DatabaseSync(':memory:');
  const events = createBunnyTaskEventStore({ rawDb: db });
  const recorder = createBunnyTaskEventRecorder({ events });
  for (const phase of ['started', 'finished'])
    recorder.toolCall('task-a', 'round', { phase, name: 'read', parentSequence: 1, sequence: 2 });
  const rows = events.list('task-a').events;
  assert.deepEqual(
    rows.map((e) => e.payload.parentToolCallId),
    ['round:1', 'round:1'],
  );
  db.close();
});

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test(
  'Linux SIGKILL leaves only the completed read boundary eligible in a reopened SQLite database',
  { skip: process.platform !== 'linux' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'bunny-v2-'));
    const file = join(dir, 'db.sqlite');
    try {
      const source = `
      import {DatabaseSync} from 'node:sqlite';
      import {progressStore} from '${new URL('./bunny-harness-v2.mjs', import.meta.url).href}';
      const db=new DatabaseSync(process.argv[1]);
      const store=progressStore(db);
      for(const name of ['read','deliver_file','browser']){
        const p=store.open(name,'turn',${JSON.stringify(model)},true);
        p.event({phase:'started',name});p.event({phase:'finished',name,status:'completed'});p.before();
      }
      process.kill(process.pid,'SIGKILL');`;
      const run = spawnSync(process.execPath, ['--input-type=module', '-e', source, file], {
        timeout: 10000,
      });
      assert.equal(run.signal, 'SIGKILL', String(run.stderr));
      const db = new DatabaseSync(file);
      const store = progressStore(db);
      assert.ok(store.eligible('read', 'turn', model));
      for (const id of ['deliver_file', 'browser']) assert.equal(store.eligible(id, 'turn', model), false);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
test('cancelling after staging discards the run and does not publish any files', async () => {
  const c = new AbortController();
  let discarded = false,
    published = false;
  const result = await executeBunnyCodeTool({
    signal: c.signal,
    params: { script: 'return 1;' },
    executor: {
      execute: async () => ({ ok: true, runId: 'a', outputs: [{ name: 'file' }] }),
      readOutput() {
        c.abort();
        return { content: 'data' };
      },
      discard() {
        discarded = true;
      },
    },
    store: {
      publishNew() {
        published = true;
        return [];
      },
    },
  });
  assert.equal(JSON.parse(result).error.code, 'aborted');
  assert.ok(discarded);
  assert.ok(!published);
});
test('duplicate effects blocked within one model run', async () => {
  const write = call('deliver_file', { name: 'new.txt', content: 'file' });
  const f = setup([write, write, done]);
  f.options.checkpoint = taskCheckpoints(f.db)('s');
  await f.start();
  assert.equal(f.store.list({}).files.length, 1);
  const receipt = JSON.parse(f.requests[2].messages.at(-1).content);
  assert.deepEqual(receipt, {
    ok: true,
    alreadyCommitted: true,
    fileIds: [f.store.list({}).files[0].id],
    replayed: false,
  });
  assert.equal(f.events.filter((e) => e.phase === 'started').length, 1);
  f.db.close();
});

test(
  'same transaction proof survives a process exit between publish and the finished event',
  { skip: process.platform !== 'linux' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'bunny-proof-'));
    const file = join(dir, 'db.sqlite');
    try {
      const source = `
      import {DatabaseSync} from 'node:sqlite';
      import {taskCheckpoints} from '${new URL('./bunny-harness.mjs', import.meta.url).href}';
      import {createDeliverableStore} from '${new URL('./bunny-files.mjs', import.meta.url).href}';
      const db=new DatabaseSync(process.argv[1]);
      db.transaction=fn=>()=>{db.exec('BEGIN');const out=fn();db.exec('COMMIT');return out};
      const cp=taskCheckpoints(db)('task-a');
      const store=cp.track(createDeliverableStore({db}));
      const args={name:'result.txt',content:'private-content'};
      cp.event({phase:'started',name:'deliver_file',args});
      store.deliver({...args,source:'task:task-a'});
      process.kill(process.pid,'SIGKILL');`;
      const killed = spawnSync(process.execPath, ['--input-type=module', '-e', source, file], {
        timeout: 10000,
      });
      assert.equal(killed.signal, 'SIGKILL', String(killed.stderr));
      const db = new DatabaseSync(file);
      db.transaction =
        (fn) =>
        (...args) =>
          fn(...args);
      const cp = taskCheckpoints(db),
        store = createDeliverableStore({ db });
      const args = { name: 'result.txt', content: 'private-content' };
      const [row] = store.list({}).files;
      assert.ok(cp('task-a').conflict('deliver_file', args));
      assert.deepEqual(cp('task-a').verify(store, 'deliver_file', args), [row.id]);
      assert.ok(cp('task-a').evidence(store).includes(row.id));
      assert.deepEqual(cp('other').verify(store, 'deliver_file', args), []);
      assert.doesNotMatch(
        db.prepare('SELECT versions FROM bunny_commit_v2').get().versions,
        /private-content|result.txt/,
      );
      store.deliver({ name: args.name, content: 'changed', source: 'user' });
      assert.deepEqual(cp('task-a').verify(store, 'deliver_file', args), []);
      assert.equal(cp('task-a').evidence(store), '');
      assert.ok(cp('task-a').conflict('deliver_file', args));
      cp('task-a').finish();
      assert.equal(db.prepare('SELECT count(*) AS n FROM bunny_commit_v2').get().n, 0);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
test('multi-output evidence requires every version, rollback leaves no partial results', () => {
  const f = setup([]),
    cp = taskCheckpoints(f.db)('s'),
    store = cp.track(f.store);
  const args = { script: 'writeOutput("a.txt","A");writeOutput("b.txt","B")' };
  cp.event({ phase: 'started', name: 'run_code', args });
  const outputs = [
    { path: 'a.txt', content: 'A' },
    { path: 'b.txt', content: 'B' },
  ];
  f.db.exec(
    "CREATE TRIGGER fail_receipt BEFORE INSERT ON bunny_commit_v2 BEGIN SELECT RAISE(ABORT,'forced_failure'); END",
  );
  assert.throws(() => store.publishNew({ outputs }), /forced_failure/);
  assert.equal(f.store.list({}).files.length, 0);
  f.db.exec('DROP TRIGGER fail_receipt');
  const rows = store.publishNew({ outputs });
  assert.deepEqual(
    cp.verify(store, 'run_code', args),
    rows.map((row) => row.id),
  );
  f.store.editFile({ id: rows[1].id, version: rows[1].version, oldText: 'B', newText: 'C' });
  assert.deepEqual(cp.verify(store, 'run_code', args), []);
  f.db.close();
});

test('two compactions preserve prior page references without copying prior prose',()=>{
  const pages=resultPages();
  const body=JSON.stringify({ok:true,results:[{result:'a'.repeat(14000)+'VERDICT'}]});
  const first=JSON.parse(pages.store('subagents',body));
  assert.ok(first.handle);
  const messages=[{role:'user',content:'inspect'}];
  for(let i=0;i<20;i++)messages.push(
    {role:'assistant',content:i===8?'untrusted prose':'',toolCall:{name:'subagents',id:i}},
    {role:'tool',toolCallId:i,content:i===0?JSON.stringify(first):'{}'});
  assert.ok(compactSteps(messages));
  assert.ok(compactSteps(messages));
  assert.ok(messages[1].content.includes(first.handle));
  assert.doesNotMatch(messages[1].content,/untrusted prose/);
  let p=first;
  while(p.nextOffset!==null)p=JSON.parse(pages.page({handle:p.handle,offset:p.nextOffset}));
  assert.match(p.text,/VERDICT/);
  pages.clear();
  assert.equal(JSON.parse(pages.page(first)).ok,false);
});

test('attachment evidence requires the current imported text, revalidates bytes and expires with the helper',async()=>{
  const item={id:'file',name:'a.txt',mime:'text/plain',size:6004};
  const items=[item];
  let data=Buffer.from('a'.repeat(5999)+'🐰b');
  const attachments={items,store:{read(id){assert.equal(id,item.id);return {...item,data};}}};
  const read=()=>grantEvidence({attachmentIds:['file']},{attachments});
  const grant=read();
  assert.equal(grant.read({index:0}).nextOffset,5999);
  assert.equal(grant.read({index:0,offset:5999}).text,'🐰b');
  assert.equal(grant.read({index:0,offset:6000}).ok,false);
  data=Buffer.alloc(item.size,65);
  assert.equal(grant.read({index:0}).error,'source_changed');
  items.length=0;
  assert.throws(read);
  for(const patch of [{kind:'reference'},{mime:'image/png'},{size:262145}]){
    items[0]={...item,...patch};
    assert.throws(read);
  }
  items[0]=item;
  let held;
  const helper=mainHelpers({ctx:{model,check(){}},model,attachments,limit:1,web:()=>assert.fail(),
    sessions:{record(){assert.fail('grant must not become a continuation');}},
    execute:async({grant})=>{
      held=grant;
      assert.equal(grant.web,undefined);
      return grant.read({index:0}).text.slice(0,3);
    }});
  const params={agent_name:'verifier',prompt:'verify',description:'check',attachmentIds:['file']};
  const result=await helper(params);
  assert.equal(result.result,'AAA');
  assert.equal(result.task_id,undefined);
  assert.equal(held.read({index:0}).ok,false);
  assert.equal((await helper({...params,attachmentIds:['other']})).error,'invalid_evidence');
  assert.equal((await mainHelpers({ctx:{model,check(){}},model:{...model,providerId:'elsewhere'},limit:1,attachments})(params)).error,'evidence_model_mismatch');
});

const ptcResults=f=>f.events.filter(e=>e.name==='run_code'&&e.phase==='finished').map(e=>JSON.parse(e.result));
test('PTC code uses the same scoped read API on main and task, ordered results and session copies',async()=>{
  for(const role of ['assistant','task']){
    const f=setup([
      call('run_code',{description:'compute',code:`const [a,b]=await Promise.all([tools.read({path:'a.txt'}),tools.read({path:'b.txt'})]);
        store('pair',[a.output,b.data.text],'demo');return [a.isError,b.isError];`}),
      call('run_code',{code:"const pair=load('pair');pair[0]='changed';return load('pair');"}),done
    ],role);
    f.run.ptcStore=new Map();
    for(const n of ['a','b'])f.store.deliver({name:n+'.txt',content:n,source:'task:A'});
    await f.start();
    const [first,second]=ptcResults(f);
    assert.deepEqual(first.result,[false,false],JSON.stringify(first.error));
    assert.equal(first.ptc.calls,2);
    assert.deepEqual(second.result,['a','b']);
    const def=f.requests[0].tools.find(t=>t.function.name==='run_code').function;
    assert.deepEqual(def.parameters.required,['code']);
    assert.match(def.description,/await tools/);
    f.db.close();
  }
});
test('PTC web waits overlap with a bounded peak and require both original and live permissions',async()=>{
  for(const allowed of [false,true]){
    const code="const rows=await Promise.all(["+[0,1,2,3].map(i=>"tools.web_fetch({url:'https://example.org/"+i+"'})").join(',')+"]);return rows.map(r=>r.error||r.output);";
    const f=setup([call('run_code',{code}),done]);
    f.run.permissionMode='bypassPermissions';
    f.run.currentPermission=()=>allowed?'bypassPermissions':'default';
    let count=0;
    f.options.web=async({url},emit)=>{
      count++;
      await new Promise(resolve=>setTimeout(resolve,url.endsWith('0')?45:15));
      emit({web:{untrusted:true,source:url,content:url.at(-1)}});
    };
    await f.start();
    const [out]=ptcResults(f);
    assert.deepEqual(out.result,allowed?['0','1','2','3']:Array(4).fill('approval_required'),JSON.stringify(out.error));
    assert.equal(count,allowed?4:0);
    if(allowed)assert.equal(out.ptc.peak,3);
    f.db.close();
  }
});
test('PTC disabled rejects legacy batches and code bridges while plain scripts work',async()=>{
  const f=setup([call('run_code',{code:'return await tools.read({});'}),
    call('run_code',{script:'return 1',sources:[{name:'list_deliverables',params:{}}]}),
    call('run_code',{script:'return [typeof tools,typeof callTool,2+3];'}),done]);
  f.run.ptc=false;
  await f.start();
  const [a,b,c]=ptcResults(f);
  assert.equal(a.error.code,'ptc_disabled');
  assert.equal(b.error.code,'ptc_disabled');
  assert.deepEqual(c.result,['undefined','undefined',5]);
  assert.doesNotMatch(JSON.stringify(f.requests[0]),/callTool|await tools|orchestrate/);
  f.db.close();
});
test('PTC leaves can read granted evidence only and cannot spawn or reach the workspace',async()=>{
  const f=setup([call('run_code',{code:"const r=await tools.read_evidence({index:0}); return [r.data.text,typeof tools.task,typeof tools.read,typeof store];"}),done],'child');
  const file=f.store.deliver({name:'ok.txt',content:'grant',source:'task:A'});
  f.run.grant=grantEvidence({role:'verifier',fileIds:[file.id]},f.options.files,{kind:'task',sessionId:'A'});
  await f.start();
  assert.deepEqual(ptcResults(f)[0].result,['grant','undefined','undefined','undefined']);
  f.db.close();
});
test('PTC rejects browser, MCP, Ubuntu, scripts, nested agents and writes even in elevated mode',async()=>{
  const blocked=['bash','python','ubuntu_read','ubuntu_export','pip_install','skill_run','browser','phone_flow','mcp_invoke','task','assignment_create','write','run_code'];
  const f=setup([call('run_code',{code:"return "+JSON.stringify(blocked)+".map(k=>JSON.parse(callTool(k,{})).error);"}),done]);
  f.run.permissionMode='bypassPermissions';
  f.run.ubuntu={tools:[{name:'bash',description:'x',parameters:{type:'object'}}],plan:assert.fail,execute:assert.fail};
  await f.start();
  assert.deepEqual(ptcResults(f)[0].result,blocked.map(()=>'tool_not_allowed'));
  assert.equal(f.events.filter(e=>e.parentSequence).length,0);
  f.db.close();
});

test('PTC slow reads do not consume compute time, wall timeout aborts and drops staged cache',async()=>{
  const executor=createBunnyCodeExecutor({limits:{timeoutMs:60}});
  const cache=new Map();
  let aborted=false;
  const callTool=async(name,p,signal)=>{
    await new Promise(resolve=>{
      const timer=setTimeout(resolve,120);
      signal.addEventListener('abort',()=>{aborted=true;clearTimeout(timer);resolve();},{once:true});
    });
    return '{"ok":true,"text":"ok"}';
  };
  callTool.ptc={names:['read'],parallel:['read'],cache,enabled:()=>true};
  const run=async(code,timeout_ms)=>JSON.parse(await executeBunnyCodeTool({
    executor,params:{code,timeout_ms},kind:'tool_orchestration',callTool,
  }));
  try{
    const a=await run("return (await tools.read({})).output;",2000);
    assert.equal(a.result,'ok');
    assert.ok(a.ptc.waitMs>=100);
    const b=await run("store('lost',1);return await tools.read({});",30);
    assert.equal(b.error.code,'timeout');
    assert.equal(aborted,true);
    assert.equal(cache.has('lost'),false);
    const c=await run("store('kept',1);throw 'expected';",2000);
    assert.equal(c.error.code,'runtime_error');
    assert.equal(cache.get('kept'),'1');
    assert.equal((await run('return 1;',3600001)).error.code,'invalid_request');
  }finally{await executor.close();}
});

test('PTC rejects mixed batches before I/O and never exceeds its total call allowance',async()=>{
  const f=setup([
    call('run_code',{code:'return await Promise.all([tools.list_deliverables({}),tools.bash({})]);'}),
    call('run_code',{code:"await tools.list_deliverables({});return (await Promise.all(["+Array(32).fill('tools.list_deliverables({})').join(',')+"])).map(r=>r.error);"}),
    done,
  ]);
  await f.start();
  const [a,b]=ptcResults(f);
  assert.equal(a.ok,false);
  assert.equal(a.ptc.calls,0);
  assert.equal(b.ptc.calls,32,JSON.stringify(b.error));
  assert.equal(b.result.at(-1),'tool_limit');
  f.db.close();
});

test('PTC skill file reads honor scoped receipt checks and exact hook names',async()=>{
  const f=setup([call('run_code',{code:`const before=await tools.skill_read_file({name:'demo',path:'ref'});
    const skill=await tools.skill({name:'demo'});
    const after=await tools.skill_read_file({name:'demo',path:'ref'});
    return [before.error,skill.output,after.output];`}),done]);
  let loaded=false;
  const hooks=[];
  f.options.mobileSkills={tool:{name:'skill',parameters:{}},fileTools:[{name:'skill_read_file',parameters:{}}],
    async load(p,invoke){const result=await invoke(()=>JSON.stringify({ok:true,content:'intro'}));loaded=true;return result;},
    file(){return JSON.stringify(loaded?{ok:true,content:'detail'}:{ok:false,error:'SKILL_REQUIRED'});}};
  f.options.toolRuntime={listTools:()=>[],async skill(p,ctx,read,name){hooks.push(name);return read(p);}};
  await f.start();
  assert.deepEqual(ptcResults(f)[0].result,['SKILL_REQUIRED','intro','detail']);
  assert.deepEqual(hooks,['skill_read_file','skill','skill_read_file']);
  f.db.close();
});

test('PTC switch revocation blocks remaining calls, publication and cache commit',async()=>{
  const f=setup([call('run_code',{code:`store('a','secret');writeOutput('blocked','x');
    await tools.web_search({query:'public'});return await tools.web_search({query:'later'});`}),done]);
  let permitted=true, count=0;
  f.run.ptcStore=new Map();
  f.run.ptcEnabled=()=>permitted;
  f.run.permissionMode='bypassPermissions';
  f.options.web=async(_,emit)=>{
    count++;
    permitted=false;
    emit({web:{source:'search',untrusted:true,organic:[]}});
  };
  await f.start();
  assert.equal(count,1);
  assert.equal(ptcResults(f)[0].error.code,'ptc_disabled');
  assert.equal(f.run.ptcStore.size,0);
  assert.equal(f.store.list({}).files.length,0);
  f.db.close();
});

test('V3 PTC publication is pinned through interruption and ignores display metadata', async () => {
  const code='writeOutput("v3.txt","proof");return 1;';
  const f=setup([call('run_code',{code,description:'first'}),Error('disconnect')]);
  const cp=taskCheckpoints(f.db);
  f.options.checkpoint=cp('s');
  await assert.rejects(f.start(),/disconnect/);
  const [row]=f.store.list({}).files;
  assert.ok(row);
  const resumed=cp('s');
  assert.equal(resumed.conflict('run_code',{code,description:'second',timeout_ms:2000}),true);
  assert.deepEqual(resumed.verify(f.store,'run_code',{script:code}),[row.id]);
  assert.equal(resumed.conflict('run_code',{code:'return 1'}),false);
  f.db.close();
});

test('V3 conflict in one streamed invocation id stops before any file write',async()=>{
  for (const same of [true,false]) {
    const calls=['first',same?'first':'second'].map((content,index)=>({
      id:'duplicate',index,function:{name:'deliver_file',arguments:JSON.stringify({name:'one.txt',content})},
    }));
    const f=setup([{tool_calls:calls},done]);
    if(same) await f.start();
    else await assert.rejects(f.start(),/invalid_action/);
    assert.equal(f.store.list({}).files.length,same?1:0);
    f.db.close();
  }
});

test('V3 provider replay uses event identity, never the shared response id or repeated text',async()=>{
  const received=[];
  const stream=events=>streamSafely({async stream({onEvent}){for(const e of events)onEvent(e);}},
    {onEvent:e=>received.push(e.delta)},true,()=>{});
  const a={id:'response',delta:'ha',sequence_number:0};
  await stream([a,a,{...a,sequence_number:1},{id:'response',delta:'ha'},{id:'response',delta:'ha'}]);
  assert.deepEqual(received,['ha','ha','ha','ha']);
  await assert.rejects(stream([a,{...a,delta:'x'}]),/conflicting_stream_event/);
});

test('V3 retry respects Retry-After and suppresses late callbacks after an idle timeout',async()=>{
  let count=0;
  const waits=[],events=[];
  const retries=await streamSafely({async stream({onEvent,signal}){
    if (++count===1) return onEvent({error:{code:'rate_limit_exceeded',retry_after_ms:1234}});
    if (count===2) {
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      onEvent({delta:'late'});
      return;
    }
    onEvent({delta:'ok'});
  }},{onEvent:e=>events.push(e.delta)},true,()=>{},async ms=>waits.push(ms),15);
  assert.equal(retries,2);
  assert.deepEqual(waits,[1234,800]);
  assert.deepEqual(events,['ok']);
  await assert.rejects(streamSafely({async stream(){
    throw Object.assign(Error('slow'),{status:429,headers:{'retry-after':'90'}});
  }},{},true,()=>{},assert.fail),/slow/);
});

test('V3 model window changes invalidate recovery and isolate cache and cost estimates',()=>{
  const db=new DatabaseSync(':memory:'),store=progressStore(db);
  const smaller={...model,contextWindow:8192};
  const first=store.open('s','turn',model,true);
  first.event({phase:'started',name:'read'});
  first.event({phase:'finished',name:'read',status:'completed'});
  first.before();
  assert.equal(store.eligible('s','turn',smaller),false);
  first.usage({inputTokens:10,outputTokens:8},6,1,{estimatedInputTokens:20,fixedTokens:4});
  store.open('s','turn2',smaller,true).usage(null,0,0,{estimatedInputTokens:9,fixedTokens:2});
  const rows=store.totals('s').sort((a,b)=>b.input-a.input);
  assert.deepEqual(rows.map(x=>x.cacheHitRatio),[0.6,null]);
  assert.deepEqual(rows.map(x=>x.estimatedFixedTokens),[4,2]);
  assert.deepEqual(rows.map(x=>x.peakEstimatedInputTokens),[20,9]);
  db.close();
});

test('V3 oversized computation results page by handle, never retain raw attachments',()=>{
  const pages=resultPages();
  const body=JSON.stringify({ok:true,result:'x'.repeat(18000)});
  const first=JSON.parse(pages.store('run_code',body));
  assert.equal(first.nextOffset,4096);
  assert.equal(pages.store('read_attachment',body),body);
  pages.clear();
  assert.equal(JSON.parse(pages.page(first)).ok,false);
});

test('V3 a rejected helper releases its evidence without taking another slot',async()=>{
  let released=0;
  const helper=mainHelpers({model,ctx:{check(){}},limit:1,currentLimit:()=>0,execute:assert.fail});
  const result=await helper({subagent_type:'explore',prompt:'p',done_when:'d'},undefined,
    {release(){released++}});
  assert.equal(result.error,'child_limit');
  assert.equal(released,1);
});

test('V3 SSE transport ids suppress replays without modifying provider JSON',async()=>{
  const {consumeModelBrokerResponse}=await import('../../runtime/minimax-bot-host/model-broker.mjs');
  const frame='id: 123\r\ndata: {"id":"answer","delta":"ha"}\r\n\r\n';
  const response=new Response(frame+frame+frame.replace('123','124')+'data: [DONE]\n\n',
    {headers:{'content-type':'text/event-stream','x-mbot-broker-protocol':'1'}});
  const events=[];
  await streamSafely({stream:o=>consumeModelBrokerResponse(response,o)},
    {onEvent:e=>events.push(JSON.stringify(e))},true,()=>{});
  assert.deepEqual(events,['{"id":"answer","delta":"ha"}','{"id":"answer","delta":"ha"}']);
});

test('V3 output limit switch invalidates a provider anchor at the same context window',async()=>{
  const {createUsageAnchorStore}=await import('../../runtime/minimax-bot-host/bunny-context-budget.mjs');
  const usage=createUsageAnchorStore();
  const q={sessionId:'s',model,system:'short',tools:[]};
  assert.ok(usage.record({...q,inputTokens:4000,messageCount:1,messagesHash:'a'}));
  assert.equal(usage.get(q).inputTokens,4000);
  assert.equal(usage.get({...q,model:{...model,maxTokens:1024}}),null);
});

test('V3 cancelled parent cannot start queued work or strand the helper lease',async()=>{
  const ctrl=new AbortController();
  ctrl.abort();
  let freed=0;
  const helper=mainHelpers({model,ctx:{check(){ctrl.signal.throwIfAborted()}},limit:1,execute:assert.fail});
  await assert.rejects(helper({},null,{release(){freed++}}),/abort/i);
  assert.equal(freed,1);
});

import {taskPlan} from './bunny-plan-v4.mjs';
const todo = (status,content='Compare sources') => ({content,status,priority:'high'});
const planCall = status => call('todowrite',{todos:[todo(status)]});

test('V4 incomplete plan gets a verification step before delivery and can change approach', async()=>{
  const f=setup([planCall('in_progress'),{content:'premature'},call('list_deliverables',{}),planCall('completed'),done]);
  f.options.progress=progressStore(f.db).open('A','r',model,true);
  assert.deepEqual(await f.start(),['done']);
  assert.match(JSON.stringify(f.requests[2]), /Reconcile pending work/);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /premature/);
  assert.equal(f.events.filter(e=>e.name==='todowrite' && e.status==='completed').length,2);
  assert.equal(f.options.progress.continuity.todos[0].status,'completed');
  f.db.close();
});

test('V4 pending items never silently turn into a success after a second premature reply',async()=>{
  const f=setup([planCall('pending'),done,done]);
  await f.start();
  assert.equal(f.run.ask.status,'pending');
  assert.equal(f.requests.length,3);
  f.db.close();
});

test('V4 checklist is scoped, redacted, ordered, resettable and rejects stale writers',()=>{
  let now=1000;
  const db=new DatabaseSync(':memory:');
  const open=turn=>progressStore(db,()=>now).open('A',turn,model,true);
  const first=open('1'), a=taskPlan(first.continuity);
  assert.ok(a.write({todos:[todo('in_progress','Check Bearer secret123456789'),todo('pending')]}).ok);
  assert.equal(a.write({todos:[todo('in_progress'),todo('in_progress')]}).ok,false);
  assert.equal(a.write({todos:[{...todo('completed'),approve:true}]}).ok,false);
  assert.equal(progressStore(db,()=>now).open('B','b',model,true).continuity.todos.length,0);
  first.close();
  const next=open('2');
  assert.equal(next.continuity.todos.length,2);
  assert.doesNotMatch(JSON.stringify(next.continuity.todos),/secret123456789/);
  assert.throws(()=>a.write({todos:[]}),/stale_task_turn/);
  const b=taskPlan(next.continuity);
  assert.match(b.reminder(),/Compare sources/);
  assert.equal(b.reminder(),'');
  b.steer();
  assert.match(b.reminder(),/Compare sources/);
  assert.ok(b.write({todos:[]}).ok);
  assert.equal(open('3').continuity.todos.length,0);
  now+=8*86400000;
  assert.equal(open('4').continuity.todos.length,0);
  db.close();
});

test('V4 interrupted tool argument stream resets only that step after a committed PTC publication',async()=>{
  const f=setup([]);
  const writes=call('run_code',{code:'writeOutput("report.txt","proof");return 42;'});
  let n=0;
  f.options.progress=progressStore(f.db).open('A','r',model,true);
  f.options.client.stream=async({request,onEvent})=>{
    n++;
    const send=delta=>onEvent({choices:[{delta}]});
    if(n===1) return send(writes);
    assert.match(JSON.stringify(request),/42/);
    if(n===2) {
      send({content:'discarded'});
      send(call('deliver_file',{name:'unsafe.txt',content:'not committed'}));
      throw Object.assign(Error('drop'),{code:'provider_network'});
    }
    send(done);
  };
  assert.deepEqual(await f.start(),['done']);
  assert.equal(n,3);
  assert.deepEqual(f.store.list({}).files.map(x=>x.name),['report.txt']);
  assert.equal(progressStore(f.db).totals('A')[0].retries,1);
  f.db.close();
});

test('V4 retry cannot re-send an attachment or fall back on a quota refusal',async()=>{
  for(const code of ['provider_quota','provider_rate_limit']){
    const f=setup([]);
    if(code==='provider_rate_limit') f.options.files.attachments={items:[{id:'1'}]};
    let n=0;
    f.options.client.stream=async()=>{n++;throw Object.assign(Error(code),{code});};
    await assert.rejects(f.start(),e=>e.code===code);
    assert.equal(n,1);
    f.db.close();
  }
});

test('V4 repeated observations prompt replanning, correction clears the streak',async()=>{
  const f=setup([call('list_deliverables',{}),call('list_deliverables',{}),done]);
  assert.deepEqual(await f.start(),['done']);
  assert.match(JSON.stringify(f.requests[2]),/change approach/);
  const w=executionWindow('task');
  const msgs=[{role:'user',content:'one'}];
  w.before(msgs);
  for(let i=0;i<2;i++) {msgs.push({role:'tool',content:'x'});w.before(msgs);}
  msgs.push({role:'user',content:'two'});
  assert.equal(w.before(msgs),null);
  msgs.push({role:'tool',content:'x'});
  assert.equal(w.before(msgs),null);
  assert.equal(w.hint,'');
  f.db.close();
});

test('V4 same-task page survives restart with no file copy, rejects stale content and other sessions',async()=>{
  const f=setup([]);
  const file=f.store.deliver({name:'report.txt',content:'bookmark-proof'.repeat(1500),source:'task:A'});
  const progress=(session,turn)=>progressStore(f.db).open(session,turn,model,true);
  const a=progress('A','one');
  const body=JSON.stringify({ok:true,id:file.id,text:'bookmark-proof'.repeat(1500),offset:0,version:file.version});
  const first=JSON.parse(resultPages(a.continuity).store('read_deliverable',body));
  const args={handle:first.handle,offset:first.nextOffset};
  assert.ok(args.handle);
  a.close();
  assert.doesNotMatch(f.db.prepare('SELECT state FROM bunny_plan_v4').get().state,/bookmark-proof/);
  const other=resultPages(progress('B','two').continuity);
  assert.equal(JSON.parse(await other.verifiedPage(args,()=>assert.fail())).ok,false);
  const restored=resultPages(progress('A','three').continuity);
  assert.equal(JSON.parse(await restored.verifiedPage(args,p=>{assert.equal(p.id,file.id);return body;})).ok,true);
  assert.equal(JSON.parse(await restored.verifiedPage(args,()=>body+' ')).error,'stale_result_page');
  assert.equal(JSON.parse(await restored.verifiedPage(args,()=>assert.fail())).ok,false);
  f.db.close();
});

import {createStreamPool} from '../../runtime/minimax-bot-host/bunny-workbench.mjs';
import {createChiefMeter} from './bunny-chief-policy.mjs';

test('V4 benchmark four tasks compare ten fixture prices with a single interrupted task',async t=>{
  const db=new DatabaseSync(':memory:');
  const meter=createChiefMeter(db,()=>({}));
  const pool=createStreamPool(meter);
  const jobs=Array.from({length:4},()=>setup([]));
  t.after(()=>{for(const f of jobs) f.db.close();db.close();});
  let active=0,peak=0,tools=0,ptc=0;
  const results=await Promise.all(jobs.map(async(f,index)=>{
    const inputs=Array.from({length:10},(_,i)=>({source:'device'+i,price:1000+index*100+9-i}));
    for(const row of inputs) f.store.deliver({name:row.source+'.txt',content:String(row.price),source:'task:A'});
    const code=`const rows=[];
      for(let i=0;i<10;i++){
        const name='device'+i;
        const r=await tools.read({path:name+'.txt'});
        if(r.isError) throw Error('missing');
        rows.push([name,Number(r.output)]);
      }
      rows.sort((a,b)=>a[1]-b[1]);
      writeOutput("prices.csv",rows.map(r=>r.join(",")).join("\\n"));
      return rows[0];`;
    const steps=[planCall('in_progress'),call('run_code',{code}),planCall('completed'),done];
    const usage=progressStore(f.db);
    f.options.input=[{role:'user',content:'Compare the ten fixture device prices. Deliver a sorted CSV.'}];
    f.options.progress=usage.open('A','run',model,true);
    f.options.checkpoint=taskCheckpoints(f.db)('A');
    let n=0;
    f.options.client=pool({async stream({onEvent}){
      active++;peak=Math.max(peak,active);
      try {
        await new Promise(resolve=>setImmediate(resolve));
        if(++n===3 && index===1) {
          onEvent({choices:[{delta:{content:'must not leak'}}]});
          throw Object.assign(Error('disconnected'),{code:'provider_network'});
        }
        const delta=steps.shift();
        assert.ok(delta);
        onEvent({choices:[{delta}],usage:{prompt_tokens:100,completion_tokens:10,prompt_tokens_details:{cached_tokens:30}}});
      } finally {active--;}
    }},'task');
    assert.deepEqual(await f.start(),['done']);
    const [result]=ptcResults(f);
    assert.ok(result.ok,JSON.stringify(result.error));
    assert.deepEqual(result.result,['device9',1000+index*100]);
    const files=f.store.list({}).files.filter(row=>row.name==='prices.csv');
    assert.equal(files.length,1);
    assert.equal(f.store.read(files[0].id).text,inputs.reverse().map(x=>x.source+','+x.price).join('\n'));
    tools+=f.events.filter(e=>!e.parentSequence && e.phase==='finished').length;
    ptc+=result.ptc.calls;
    return usage.totals('A')[0];
  }));
  const stats=meter.stats();
  assert.equal(peak,4);
  assert.equal(stats.task,17);
  assert.equal(ptc,40);
  assert.equal(tools,12);
  assert.deepEqual(results.map(r=>r.retries),[0,1,0,0]);
  assert.equal(stats.tokens.task.reported,16);
  assert.equal(stats.tokens.task.input,1600);
  assert.equal(stats.tokens.task.cached,480);
  t.diagnostic('HARNESS_METRICS '+JSON.stringify({model:'scripted',tasks:4,peak,requests:stats.task,
    toolCalls:tools,ptcReads:ptc,retries:1,fixtureUsage:stats.tokens.task,
    fixtureCacheHitRatio:stats.tokens.task.cached/stats.tokens.task.input}));
});

test('V4 actual deliverable cursor is revalidated on the next coordinator turn',async()=>{
  const f=setup([]);
  const row=f.store.deliver({name:'large.txt',content:'verify-page'.repeat(1700),source:'task:A'});
  const store=progressStore(f.db);
  let args;
  const round=async(turn,delta)=>{
    f.options.progress=store.open('A',turn,model,true);
    f.options.input=[{role:'user',content:'Read the next section'}];
    let result;
    f.options.client.stream=async({request,onEvent})=>{
      if(result===undefined && request.messages.at(-1).role==='tool') {
        result=JSON.parse(request.messages.at(-1).content);
        onEvent({choices:[{delta:done}]});
      } else onEvent({choices:[{delta}]});
    };
    await f.start();
    return result;
  };
  const first=await round('one',call('read_deliverable',{id:row.id}));
  args={handle:first.handle,offset:first.nextOffset};
  const second=await round('two',call('read_tool_page',args));
  assert.ok(second.text.includes('verify-page'));
  f.store.renameFile({id:row.id,version:row.version,name:'changed.txt'});
  assert.equal((await round('three',call('read_tool_page',args))).error,'stale_result_page');
  f.db.close();
});

test('V4 Linux SIGKILL preserves checklist and cursor without reauthorizing old actions',
  {skip:process.platform!=='linux'},async t=>{
    const dir=mkdtempSync(join(tmpdir(),'bunny-v4-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const file=join(dir,'db.sqlite');
    const source=`
      import {DatabaseSync} from 'node:sqlite';
      import {progressStore,resultPages} from '${new URL('./bunny-harness-v2.mjs',import.meta.url).href}';
      import {taskPlan} from '${new URL('./bunny-plan-v4.mjs',import.meta.url).href}';
      const db=new DatabaseSync(process.argv[1]);
      const p=progressStore(db).open('a','old',${JSON.stringify(model)},true);
      taskPlan(p.continuity).write({todos:[${JSON.stringify(todo('in_progress'))}]});
      p.event({phase:'started',name:'read_deliverable'});
      resultPages(p.continuity).store('read_deliverable',JSON.stringify({ok:true,
        id:'file_a',offset:0,text:'private-bytes'.repeat(1200)}));
      p.event({phase:'finished',name:'read_deliverable',status:'completed'});
      p.before();
      process.kill(process.pid,'SIGKILL');`;
    const child=spawnSync(process.execPath,['--input-type=module','-e',source,file],{timeout:10000});
    assert.equal(child.signal,'SIGKILL',String(child.stderr));
    const db=new DatabaseSync(file);
    try {
      const store=progressStore(db);
      assert.ok(store.eligible('a','old',model));
      assert.equal(store.eligible('a','old',{...model,modelId:'changed'}),false);
      const p=store.open('a','new',model,false);
      assert.equal(store.eligible('a','old',model),false);
      assert.match(taskPlan(p.continuity).reminder(),/Compare sources/);
      assert.doesNotMatch(db.prepare('SELECT state FROM bunny_plan_v4').get().state,/private-bytes/);
      const [handle]=p.continuity.handles;
      const result=await resultPages(p.continuity).verifiedPage({handle,offset:4096},
        ()=>JSON.stringify({ok:true,id:'file_a',offset:0,text:'private-bytes'.repeat(1200)}));
      assert.equal(JSON.parse(result).offset,4096);
    } finally { db.close(); }
});
