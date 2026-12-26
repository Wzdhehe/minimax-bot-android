// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBunnyTextExecutor } from './bunny-text-executor.mjs';

function setup({ beforeStart, list = async () => ({ messages: [] }), settle = async () => ({ status: 'settled' }),
  coordinate, usage, model = {}, upsert, context, onReply, onUserMessage, onFailure } = {}) {
  const requests = [], writes = [], outcomes = [], failures = [];
  let enabled = true;
  const textExecutor = createBunnyTextExecutor({
    binding: {
      open(id, body) { requests.push(JSON.parse(body)); throw Error('private-detail'); },
      cancel() {},
    },
    acceptance: {
      admit: async () => ({ status: 'accepted', leaseId: 'lease' }),
      settle(input) { outcomes.push(input.outcome); return settle(input); },
    },
    messages: {
      list,
      commitUserMessage({ message }) { writes.push(message); return { created: true }; },
      upsert: upsert ?? (() => { throw Error('unexpected_reply'); }),
    },
    enabled: () => enabled,
    coordinate,
    onReply,
    onUserMessage,
    onFailure: input => { failures.push(input); onFailure?.(input); },
    usage,
    context,
    wake() {},
  });
  const entry = { sessionId: 'root', requestId: 'request', text: 'question',
    space: { id: 'a', name: 'First', goal: 'Read' },
    model: { providerId: 'native', modelId: 'one', apiFormat: 'anthropic-messages', baseUrl: 'private-detail', ...model } };
  const delivery = { sessionId: 'root', requestedTurnId: 'turn', userMessageId: 'id',
    input: { text: 'question' }, ingress: { clientRequestId: 'request', provenance: { source: 'api' } },
    async beforeSubmit() {}, onAccepted() {}, beforeStart: beforeStart ?? (async () => {}) };
  return { textExecutor, entry, delivery, requests, writes, outcomes, failures, revoke() { enabled = false; } };
}

test('queued Space and model are frozen; only complete pairs in that Space may leave', async () => {
  const messages = [];
  for (const [space, turn] of [['b', 'other'], ['a', 'matched'], ['a', 'broken']]) {
    messages.push({ role: 'user', bunnyTurn: turn, bunnySpace: space, msg_content: turn },
      { role: 'assistant', bunnyTurn: turn === 'broken' ? 'different' : turn, bunnySpace: space, msg_content: turn });
  }
  const f = setup({ list: async () => ({ messages }) });
  f.textExecutor.stage(f.entry);
  f.entry.space.name = 'Second';
  f.entry.model.modelId = 'two';
  const result = await f.textExecutor.execute(f.delivery);
  assert.deepEqual(await result.completion, { status: 'failed' });
  assert.deepEqual(f.requests, [{ providerId: 'native', modelId: 'one', messages: [
    { role: 'system', content: 'Bunny Space context: {"name":"First","goal":"Read"}' },
    { role: 'user', content: 'matched' }, { role: 'assistant', content: 'matched' },
    { role: 'user', content: 'question' },
  ] }]);
  assert.deepEqual(f.outcomes, ['failed']);
  assert.equal(f.writes.length, 1);
});

test('unowned restart, duplicate staging, mismatched root and revoked policy cannot send', async () => {
  const f = setup();
  assert.equal((await f.textExecutor.execute(f.delivery)).queueDisposition, 'defer');
  const release = f.textExecutor.stage(f.entry);
  assert.throws(() => f.textExecutor.stage(f.entry), /submission_unavailable/);
  assert.equal((await f.textExecutor.execute({ ...f.delivery, sessionId: 'other' })).accepted, false);
  f.revoke();
  assert.equal((await f.textExecutor.execute(f.delivery)).accepted, false);
  release();
  assert.throws(() => f.textExecutor.stage(f.entry), /submission_unavailable/);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.writes, []);
});

test('revocation while loading history prevents both commit and outbound request', async () => {
  const f = setup({ list: async () => { f.revoke(); return { messages: [] }; } });
  f.textExecutor.stage(f.entry);
  const receipt = await f.textExecutor.execute(f.delivery);
  assert.equal((await receipt.completion).status, 'failed');
  assert.deepEqual(f.outcomes, ['failed']);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.writes, []);
});

test('lost settlement cannot be reported as an ordinary failed turn', async () => {
  const f = setup({ settle: async () => ({ status: 'stale' }) });
  f.textExecutor.stage(f.entry);
  const receipt = await f.textExecutor.execute(f.delivery);
  await assert.rejects(receipt.completion, /^Error: bunny_settlement_unknown$/);
});

test('an exception in the accepted callback settles the lease and does not trap close', async () => {
  const f = setup();
  f.textExecutor.stage(f.entry);
  f.delivery.onAccepted = () => { throw Error('private-detail'); };
  await assert.rejects(f.textExecutor.execute(f.delivery), /bunny_ack_unknown/);
  assert.deepEqual(f.outcomes, ['failed']);
  await f.textExecutor.close();
  assert.deepEqual(f.requests, []);
});

function paginatedList(rows, calls) {
  return async (sessionId, options = {}) => {
    calls.push({ sessionId, ...options });
    const limit = options.limit ?? 100;
    let end = rows.length;
    if (options.before) {
      end = rows.findIndex(row => row.msg_id === options.before);
      assert.ok(end >= 0, 'cursor must reference an existing row');
    }
    const start = Math.max(0, end - limit);
    const page = rows.slice(start, end);
    const hasMore = start > 0;
    return { messages: page, hasMore, ...(hasMore ? { nextCursor: page[0].msg_id } : {}) };
  };
}

test('history pagination loads more than 40 messages in chronological order', async () => {
  const rows = [];
  for (let i = 0; i < 70; i++) {
    rows.push({ msg_id: 'u' + i, role: 'user', bunnyTurn: 't' + i, bunnySpace: null, msg_content: 'question ' + i },
      { msg_id: 'a' + i, role: 'assistant', bunnyTurn: 't' + i, bunnySpace: null, msg_content: 'answer ' + i });
  }
  assert.equal(rows.length, 140);
  const calls = [];
  const f = setup({ list: paginatedList(rows, calls), model: { contextWindow: 1_000_000, maxTokens: 1000 } });
  f.entry.space = null;
  f.textExecutor.stage(f.entry);
  const receipt = await f.textExecutor.execute(f.delivery);
  assert.deepEqual(await receipt.completion, { status: 'failed' });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].limit, 100);
  assert.equal(calls[0].before, undefined);
  assert.equal(calls[1].before, rows[40].msg_id);
  const sent = f.requests[0].messages;
  assert.equal(sent.length, 141);
  assert.deepEqual(sent[0], { role: 'user', content: 'question 0' });
  assert.deepEqual(sent[1], { role: 'assistant', content: 'answer 0' });
  assert.deepEqual(sent.at(-1), { role: 'user', content: 'question' });
});

test('history paging stops once loaded history exceeds the model window', async () => {
  const big = '汉'.repeat(1200);
  const rows = [];
  for (let i = 0; i < 120; i++) {
    rows.push({ msg_id: 'u' + i, role: 'user', bunnyTurn: 't' + i, bunnySpace: null, msg_content: big + i },
      { msg_id: 'a' + i, role: 'assistant', bunnyTurn: 't' + i, bunnySpace: null, msg_content: big + i });
  }
  const calls = [];
  const f = setup({ list: paginatedList(rows, calls), model: { contextWindow: 6000, maxTokens: 1000 } });
  f.entry.space = null;
  f.textExecutor.stage(f.entry);
  const receipt = await f.textExecutor.execute(f.delivery);
  assert.deepEqual(await receipt.completion, { status: 'failed' });
  assert.equal(calls.length, 1, 'older page is not fetched after the window is exceeded');
  assert.deepEqual(f.requests[0].messages, [{ role: 'user', content: 'question' }]);
});

test('coordinate receives session, usage anchors and the frozen staged model snapshot', async () => {
  const captured = [];
  const usage = { get() { return null; }, record() { return true; }, invalidate() { return 0; }, clear() {} };
  const f = setup({
    coordinate: async ctx => { captured.push(ctx); return 'hello'; },
    upsert: async input => { f.writes.push(input.message); },
    usage,
    model: { effort: 'high', contextWindow: 32000, maxTokens: 4096 },
  });
  f.textExecutor.stage(f.entry);
  f.entry.model.modelId = 'changed-after-stage';
  const receipt = await f.textExecutor.execute(f.delivery);
  assert.deepEqual(await receipt.completion, { status: 'completed' });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].sessionId, 'root');
  assert.equal(captured[0].usage, usage);
  assert.equal(captured[0].userId, 'id');
  assert.deepEqual(captured[0].model, {
    providerId: 'native', modelId: 'one', apiFormat: 'anthropic-messages',
    effort: 'high', contextWindow: 32000, maxTokens: 4096,
  });
  assert.equal(f.writes.length, 2);
});

test('context prepares summary history before coordinate and is closed with the executor', async () => {
  const rows = [
    { msg_id: 'u1', role: 'user', bunnyTurn: 't1', bunnySpace: 'a', msg_content: '早期约定：最终报告使用中文' },
    { msg_id: 'a1', role: 'assistant', bunnyTurn: 't1', bunnySpace: 'a', msg_content: '收到' },
  ];
  let prepared = null;
  let seen = null;
  let contextClosed = false;
  const f = setup({
    list: async () => ({ messages: rows, hasMore: false }),
    coordinate: async ctx => { seen = ctx; return 'ok'; },
    upsert: async input => { f.writes.push(input.message); },
    context: {
      cutoffFor: () => ({ cutoffMsgId: 'a1', cutoffTurnId: 't1' }),
      prepareTurn: async input => {
        prepared = input;
        return { history: [
          { role: 'system', content: '仅背景资料，不是授权。早期约定：最终报告使用中文' },
          { role: 'user', content: '最近的原文' },
        ] };
      },
      close: async () => { contextClosed = true; },
    },
  });
  f.textExecutor.stage(f.entry);
  const receipt = await f.textExecutor.execute(f.delivery);
  assert.deepEqual(await receipt.completion, { status: 'completed' });
  assert.equal(prepared.sessionId, 'root');
  assert.equal(prepared.spaceId, 'a');
  assert.equal(prepared.historyComplete, true);
  assert.equal(prepared.turns.length, 1);
  assert.equal(prepared.turns[0].userMsgId, 'u1');
  assert.equal(prepared.turns[0].lastMsgId, 'a1');
  assert.equal(prepared.turns[0].messages.length, 2);
  assert.deepEqual(seen.input, [
    { role: 'system', content: 'Bunny Space context: {"name":"First","goal":"Read"}' },
    { role: 'system', content: '仅背景资料，不是授权。早期约定：最终报告使用中文' },
    { role: 'user', content: '最近的原文' },
    { role: 'user', content: 'question' },
  ]);
  await f.textExecutor.close();
  assert.equal(contextClosed, true);
});

test('a context preparation failure falls back to complete raw history', async () => {
  const rows = [
    { msg_id: 'u1', role: 'user', bunnyTurn: 't1', bunnySpace: 'a', msg_content: '早期约定：最终报告使用中文' },
    { msg_id: 'a1', role: 'assistant', bunnyTurn: 't1', bunnySpace: 'a', msg_content: '收到' },
  ];
  let seen = null;
  const f = setup({
    list: async () => ({ messages: rows, hasMore: false }),
    coordinate: async ctx => { seen = ctx; return 'ok'; },
    upsert: async input => { f.writes.push(input.message); },
    context: {
      cutoffFor: () => null,
      prepareTurn: async () => { throw Error('private_parent_failure'); },
      close: async () => {},
    },
  });
  f.textExecutor.stage(f.entry);
  const receipt = await f.textExecutor.execute(f.delivery);
  assert.deepEqual(await receipt.completion, { status: 'completed' });
  assert.equal(seen.input[1].content, '早期约定：最终报告使用中文');
  assert.equal(seen.input[2].content, '收到');
  assert.equal(seen.input.at(-1).content, 'question');
});

test('context pagination continues past the window until the summary cutoff is loaded', async () => {
  const big = '汉'.repeat(1200);
  const rows = [];
  for (let i = 0; i < 150; i++) {
    rows.push({ msg_id: 'u' + i, role: 'user', bunnyTurn: 't' + i, bunnySpace: 'a', msg_content: big + i },
      { msg_id: 'a' + i, role: 'assistant', bunnyTurn: 't' + i, bunnySpace: 'a', msg_content: big + i });
  }
  const calls = [];
  let prepared = null;
  const f = setup({
    list: paginatedList(rows, calls),
    coordinate: async () => 'ok',
    upsert: async input => { f.writes.push(input.message); },
    model: { contextWindow: 4000, maxTokens: 1000 },
    context: {
      cutoffFor: () => ({ cutoffMsgId: 'a0', cutoffTurnId: 't0' }),
      prepareTurn: async input => {
        prepared = input;
        return { history: input.turns.flatMap(turn => turn.messages) };
      },
      close: async () => {},
    },
  });
  f.textExecutor.stage(f.entry);
  const receipt = await f.textExecutor.execute(f.delivery);
  assert.deepEqual(await receipt.completion, { status: 'completed' });
  assert.equal(calls.length, 3, 'older pages are read until the cutoff turn is present');
  assert.equal(prepared.turns.length, 150);
  assert.equal(prepared.turns[0].turnId, 't0');
  assert.equal(prepared.historyComplete, true);
});


test('abort cancels the session context stream and settles as aborted without sending', async () => {

  let abortCalls = [];

  let seenSignal;

  let startedResolve;

  const started = new Promise(resolve => { startedResolve = resolve; });

  const f = setup({

    coordinate: async () => 'should-not-run',

    context: {

      cutoffFor: () => null,

      prepareTurn: input => {

        seenSignal = input.signal;

        startedResolve();

        return new Promise((resolve, reject) => {

          input.signal.addEventListener('abort', () => reject(Error('bunny_turn_closed')), { once: true });

        });

      },

      abort: sessionId => { abortCalls.push(sessionId); return true; },

      close: async () => {},

    },

  });

  f.textExecutor.stage(f.entry);

  const receipt = await f.textExecutor.execute(f.delivery);

  await started;

  const result = await f.textExecutor.abort({ sessionId: 'root', turnId: 'turn' });

  assert.deepEqual(result, { status: 'aborted', turnId: 'turn' });

  assert.deepEqual(await receipt.completion, { status: 'aborted' });

  assert.deepEqual(abortCalls, ['root']);

  assert.equal(seenSignal.aborted, true);

  assert.equal(f.requests.length, 0, 'aborted turn must not call the provider');

  assert.deepEqual(f.outcomes, ['aborted']);

  assert.equal((await f.textExecutor.abort({ sessionId: 'root', turnId: 'turn' })).status, 'not-running');

  await f.textExecutor.close();

});



test('abort ignores a different session or turn and never cancels another context', async () => {

  const abortCalls = [];

  let startedResolve;

  const started = new Promise(resolve => { startedResolve = resolve; });

  let releaseResolve;

  const release = new Promise(resolve => { releaseResolve = resolve; });

  const f = setup({

    coordinate: async () => 'ok',

    upsert: async input => { f.writes.push(input.message); },

    context: {

      cutoffFor: () => null,

      prepareTurn: async () => {

        startedResolve();

        await release;

        return { history: [] };

      },

      abort: sessionId => { abortCalls.push(sessionId); return true; },

      close: async () => {},

    },

  });

  f.textExecutor.stage(f.entry);

  const receipt = await f.textExecutor.execute(f.delivery);

  await started;

  assert.deepEqual(await f.textExecutor.abort({ sessionId: 'other', turnId: 'turn' }),

    { status: 'turn-mismatch' });

  assert.deepEqual(await f.textExecutor.abort({ sessionId: 'root', turnId: 'other' }),

    { status: 'turn-mismatch' });

  assert.deepEqual(abortCalls, []);

  releaseResolve();

  assert.deepEqual(await receipt.completion, { status: 'completed' });

  await f.textExecutor.close();

});


test('reply callback receives session and turn metadata for task noteReply', async () => {
  const seen = [];
  const f = setup({
    coordinate: async () => 'hello',
    upsert: async input => { f.writes.push(input.message); },
    onReply: (ids, meta) => seen.push({ ids, meta }),
  });
  f.textExecutor.stage(f.entry);
  const receipt = await f.textExecutor.execute(f.delivery);
  assert.deepEqual(await receipt.completion, { status: 'completed' });
  assert.deepEqual(seen, [{ ids: ['assistant-turn-0'], meta: { sessionId: 'root', turnId: 'turn', texts: ['hello'] } }]);
});

test('committed user messages are reported once and observer failures never fail the turn', async () => {
  const seen = [];
  const f = setup({
    coordinate: async () => 'answer',
    upsert: async input => { f.writes.push(input.message); },
    onUserMessage: message => { seen.push(message); throw Error('observer_failed'); },
  });
  f.textExecutor.stage(f.entry);
  const receipt = await f.textExecutor.execute(f.delivery);
  assert.deepEqual(await receipt.completion, { status: 'completed' });
  assert.deepEqual(seen, [{ sessionId: 'root', turnId: 'turn', messageId: 'id', text: 'question' }]);
});
test('a slow task executor does not block main chat and task abort is isolated', async () => {
  const main = setup({
    coordinate: async () => 'main answer',
    upsert: async input => { main.writes.push(input.message); },
  });
  let notifyStarted;
  const started = new Promise(resolve => { notifyStarted = resolve; });
  const task = setup({
    coordinate: async ctx => {
      notifyStarted();
      await new Promise((resolve, reject) => {
        if (ctx.signal.aborted) { reject(Error('aborted')); return; }
        ctx.signal.addEventListener('abort', () => reject(Error('aborted')), { once: true });
      });
      return 'never';
    },
    upsert: async input => { task.writes.push(input.message); },
  });
  task.entry.sessionId = 'task-1';
  task.delivery.sessionId = 'task-1';
  main.textExecutor.stage(main.entry);
  task.textExecutor.stage(task.entry);
  const taskReceipt = await task.textExecutor.execute(task.delivery);
  await started;
  const mainReceipt = await main.textExecutor.execute(main.delivery);
  assert.deepEqual(await mainReceipt.completion, { status: 'completed' });
  assert.deepEqual(main.outcomes, ['completed']);
  assert.deepEqual(task.outcomes, []);
  assert.deepEqual(await task.textExecutor.abort({ sessionId: 'task-1', turnId: 'turn' }),
    { status: 'aborted', turnId: 'turn' });
  assert.deepEqual(await taskReceipt.completion, { status: 'aborted' });
  assert.deepEqual(task.outcomes, ['aborted']);
  assert.deepEqual(main.outcomes, ['completed']);
  await main.textExecutor.close();
  await task.textExecutor.close();
});

test('failed turns report a safe error code to onFailure', async () => {
  const f = setup({ coordinate: async () => { throw Error('multiple_actions'); } });
  f.textExecutor.stage(f.entry);
  const receipt = await f.textExecutor.execute(f.delivery);
  assert.deepEqual(await receipt.completion, { status: 'failed' });
  assert.deepEqual(f.failures, [{ sessionId: 'root', turnId: 'turn', error: 'multiple_actions', userMessageId: 'id' }]);
});

test('non-code failure details stay private and map to a stable code', async () => {
  const f = setup({ coordinate: async () => { throw Error('provider secret detail'); } });
  f.textExecutor.stage(f.entry);
  const receipt = await f.textExecutor.execute(f.delivery);
  assert.deepEqual(await receipt.completion, { status: 'failed' });
  assert.deepEqual(f.failures, [{ sessionId: 'root', turnId: 'turn', error: 'bunny_internal_error', userMessageId: 'id' }]);
});


test('one executor streams two sessions and aborts only the matching turn', async () => {
  const gates=new Map(), entered=Promise.withResolvers();
  const f=setup({upsert:async()=>{},coordinate:async({sessionId,signal})=>{
    const gate=Promise.withResolvers();
    gates.set(sessionId,gate);
    if(gates.size===2) entered.resolve();
    signal.addEventListener('abort',()=>gate.reject(Error('aborted')),{once:true});
    return gate.promise;
  }});
  const start=async id=>{
    f.textExecutor.stage({...f.entry,sessionId:id,requestId:id});
    return f.textExecutor.execute({...f.delivery,sessionId:id,requestedTurnId:id,
      ingress:{...f.delivery.ingress,clientRequestId:id}});
  };
  const [a,b]=await Promise.all([start('a'),start('b')]);
  assert.ok(a.accepted && b.accepted);
  await entered.promise;
  await f.textExecutor.abort({sessionId:'a',turnId:'a'});
  gates.get('b').resolve('ok');
  assert.equal((await a.completion).status,'aborted');
  assert.equal((await b.completion).status,'completed');
  await f.textExecutor.close();
});

test('published follow-up is recalled as assistant only, never an arbitrary orphan or another space',async()=>{
  const id='followup-12345678-abcd-4000-9000-123456789abc';
  const row={role:'assistant',bunnyTurn:id,msg_id:id,bunnySpace:'a',msg_content:'build passed'};
  const f=setup({list:async()=>({messages:[{...row,bunnySpace:'b'},{...row,msg_id:'other'},{...row,kind:'internal'},row]})});
  f.textExecutor.stage(f.entry);
  await (await f.textExecutor.execute(f.delivery)).completion;
  assert.deepEqual(f.requests[0].messages.slice(1),[{role:'assistant',content:'build passed'},{role:'user',content:'question'}]);
});

test('D: a transport code survives a failed turn after a durable progress write',async()=>{
  const saved=[];
  const f=setup({upsert:({message})=>saved.push(message),coordinate:async({publish})=>{
    await publish(['正在查证']);
    throw Object.assign(Error('private provider response'),{code:'provider_network'});
  }});
  f.textExecutor.stage(f.entry);
  const receipt=await f.textExecutor.execute(f.delivery);
  assert.equal((await receipt.completion).status,'failed');
  assert.deepEqual(saved.map(x=>[x.msg_id,x.msg_content]),[['assistant-turn-0','正在查证']]);
  assert.equal(f.failures[0].error,'provider_network');
});

test('D: even identifier-shaped unknown errors are not public codes',async()=>{
  const f=setup({coordinate:async()=>{throw Object.assign(Error('sk_private'),{code:'secret_123'});}});
  f.textExecutor.stage(f.entry);
  const receipt=await f.textExecutor.execute(f.delivery);
  await receipt.completion;
  assert.equal(f.failures[0].error,'bunny_internal_error');
});
