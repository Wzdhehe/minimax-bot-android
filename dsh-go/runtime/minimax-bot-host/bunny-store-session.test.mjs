// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBunnyRootAccess, createBunnyStoreSession } from './bunny-store-session.mjs';

function fixture(overrides = {}) {
  const calls = { opens: 0, reads: 0, closes: 0 };
  const store = { open() { calls.opens++; }, close() { calls.closes++; }, db: {}, path: 'bunny.sqlite' };
  const session = createBunnyStoreSession({
    store, enabled: () => true,
    readWorklines(db) { calls.reads++; assert.equal(db, store.db); return []; },
    ...overrides,
  });
  return { session, store, calls };
}
const refused = code => ({ code, message: code });

test('missing or indeterminate policy does not open storage', async () => {
  for (const enabled of [() => false, () => undefined, () => 'true', () => { throw Error('private'); }]) {
    const { session, calls } = fixture({ enabled });
    await assert.rejects(session.listSpaces(), refused('bunny_disabled'));
    assert.equal(calls.opens, 0);
    session.close();
  }
});

test('a policy change gates reads without clearing or reopening the store', async () => {
  let allowed = true;
  const { session, calls } = fixture({ enabled: () => allowed });
  assert.deepEqual(await session.listSpaces(), []);
  allowed = false;
  await assert.rejects(session.listSpaces(), refused('bunny_disabled'));
  allowed = true;
  assert.deepEqual(await session.listSpaces(), []);
  session.close();
  session.close();
  assert.deepEqual(calls, { opens: 1, reads: 2, closes: 1 });
});

test('memory, rebuilt, unavailable and failed stores never look like a new empty profile', async () => {
  for (const bad of [{ path: ':memory:' }, { rebuiltFrom: '/private' }, { unavailable: 'reason' },
    { open() { throw Error('private'); } }]) {
    const { session, store, calls } = fixture();
    Object.assign(store, bad);
    await assert.rejects(session.listSpaces(), refused('bunny_store_unavailable'));
    await assert.rejects(session.listSpaces(), refused('bunny_store_unavailable'));
    assert.equal(calls.reads, 0);
    assert.ok(calls.opens <= 1);
    session.close();
  }
});

test('late results and errors cannot escape retirement or policy revocation', async () => {
  for (const close of [true, false]) for (const fail of [true, false]) {
    let allowed = true;
    const pending = Promise.withResolvers();
    const { session } = fixture({ enabled: () => allowed, readWorklines: () => pending.promise });
    const request = session.listSpaces();
    if (close) session.close();
    else allowed = false;
    if (fail) pending.reject(Error('private'));
    else pending.resolve([{ name: 'private' }]);
    await assert.rejects(request, refused(close ? 'bunny_store_closed' : 'bunny_disabled'));
    session.close();
  }
});

test('a synchronous close from an upstream open listener is final', async () => {
  const { session, store, calls } = fixture();
  store.open = () => session.close();
  await assert.rejects(session.listSpaces(), refused('bunny_store_closed'));
  assert.equal(calls.reads, 0);
  assert.equal(calls.closes, 1);
});

test('query and close errors are finite and cannot expose underlying diagnostics', async () => {
  const { session, store } = fixture({ readWorklines() { throw Error('/private'); } });
  await assert.rejects(session.listSpaces(), refused('bunny_spaces_unavailable'));
  store.close = () => { throw Error('/private'); };
  assert.throws(session.close, refused('bunny_store_close_failed'));
  await assert.rejects(session.listSpaces(), refused('bunny_store_closed'));
});

test('mobile Space edits cannot supply a row ID, project or path to the save operation', async () => {
  const writes = [];
  const { session } = fixture({ worklines: {
    async create(input) { writes.push(input); return { id: 's' }; },
    async update(id, patch) { writes.push([id, patch]); return { id }; },
  } });
  for (const input of [{ id: 's', name: 'x' }, { name: 'x', context: [] }, { name: 'x', projects: [] },
    { name: ' ' }, { name: 'x'.repeat(81) }, { name: 'x', goal: 'a'.repeat(10001) }, { get name() { throw Error(); } }]) {
    await assert.rejects(session.createSpace(input), refused('bunny_space_invalid'));
  }
  await assert.rejects(session.updateSpace('../x', { name: 'x' }), refused('bunny_space_invalid'));
  await session.createSpace({ name: 'x' });
  await session.updateSpace('s', { goal: '' });
  assert.deepEqual(writes, [{ name: 'x' }, ['s', { goal: '' }]]);
});

test('concurrent writes are refused and a lost receipt cannot cause an implicit retry', async () => {
  const pending = Promise.withResolvers();
  let sends = 0;
  const { session } = fixture({ worklines: {
    create() { sends++; return pending.promise; },
    update() { throw Object.assign(Error('private'), { status: 409, code: 'WORKLINE_ALREADY_EXISTS' }); },
  } });
  const request = session.createSpace({ name: 'x' });
  await assert.rejects(session.createSpace({ name: 'y' }), refused('bunny_space_busy'));
  pending.reject(Error('/private'));
  await assert.rejects(request, refused('bunny_space_outcome_unknown'));
  assert.equal(sends, 1);
  await assert.rejects(session.updateSpace('s', { name: 'x' }), refused('bunny_space_conflict'));
});

test('a revoked link never claims success', async () => {
  const pending = Promise.withResolvers();
  const { session } = fixture({ worklines: { linkSession: () => pending.promise } });
  const request = session.linkSession('s', 'chat');
  session.close();
  pending.resolve();
  await assert.rejects(request, refused('bunny_space_outcome_unknown'));
  assert.throws(() => session.sessionSpace('chat'), refused('bunny_store_closed'));
});

test('revocation during Space lookup prevents view changes and message submission', async () => {
  const pending = Promise.withResolvers();
  let allowed = true;
  const touched = [];
  const { session } = fixture({
    enabled: () => allowed,
    readWorklines: () => pending.promise,
    coordinator: {
      withMainSession: run => run('root'),
      reportViewState: () => touched.push('view'),
    },
    ingress: { submit: () => touched.push('submit') },
  });
  const request = session.submitText('s', 'hello', 'request');
  allowed = false;
  pending.resolve([{ id: 's' }]);
  await assert.rejects(request, refused('bunny_disabled'));
  assert.deepEqual(touched, []);
});

function conversation(submit) {
  let view, root = 'root-a';
  const { session } = fixture({ readWorklines: () => [{ id: 's' }],
    coordinator: { withMainSession: run => run(root), reportViewState: input => { view = input; } },
    ingress: { submit: input => submit(input, view) },
  });
  return { session, replace: () => { root = 'root-b'; } };
}

test('a queued receipt releases the root and next turn reports the cleared view on a new root', async () => {
  const calls = [], done = Promise.withResolvers();
  const { session, replace } = conversation((input, view) => {
    calls.push([input.sessionId, view.spaceId]);
    return { mode: 'queued', turnId: 't', completion: done.promise };
  });
  await assert.rejects(session.submitText('missing', 'text', 'id'), refused('bunny_space_missing'));
  await assert.rejects(session.submitText('s', ' ', 'id'), refused('bunny_message_invalid'));
  const first = await session.submitText('s', 'one', 'one');
  assert.equal(first.mode, 'queued');
  replace();
  const next = await session.submitText(null, 'two', 'two');
  assert.deepEqual(calls, [['root-a', 's'], ['root-b', undefined]]);
  done.resolve({ status: 'aborted', turnId: 't', error: 'private' });
  assert.deepEqual(await first.completion, { turnId: 't', status: 'aborted' });
  await next.completion;
});

test('mismatched and retired completions are unknown, never exposed as completed', async () => {
  for (const closed of [false, true]) {
    const done = Promise.withResolvers();
    const { session } = conversation(() => ({ mode: 'started', turnId: 't', completion: done.promise }));
    const result = await session.submitText(null, 'hi', 'id');
    if (closed) session.close();
    done.resolve({ status: 'completed', turnId: closed ? 't' : 'other' });
    await assert.rejects(result.completion, refused('bunny_main_outcome_unknown'));
  }
});

test('root access includes hidden conversations and projects only the owner ID', async () => {
  const row = { sessionId: 'one', agentName: 'bunny', runtime: 'pi-agent', archived: false,
    sessionType: 'root', sessionKind: 'conversation', parentSessionId: null, visibility: 'hidden',
    workspaceDir: '/private' };
  const roots = createBunnyRootAccess({
    sessions: { list(query) {
      assert.deepEqual(query, { agentName: 'bunny', runtime: 'pi-agent', sessionType: 'root',
        includeSessionKinds: ['conversation'], archived: false, includeHidden: true });
      return [row];
    } },
    application: { getRootSessionByAgent(name) { assert.equal(name, 'bunny'); return row; } },
  });
  assert.equal(await roots.hasRoot('bunny'), true);
  assert.deepEqual(await roots.getRootSessionByAgent('bunny'), { sessionId: 'one' });
  assert.equal(roots.adoptRoot, undefined);
  assert.equal(roots.replaceRoot, undefined);
});

test('a stale pointer cannot redirect Bunny into another agent, runtime or internal tree', async () => {
  let row;
  const roots = createBunnyRootAccess({
    sessions: { list: () => [row] },
    application: { getRootSessionByAgent: () => row },
  });
  for (const patch of [{ agentName: 'other' }, { sessionType: 'branch' }, { archived: true },
    { sessionKind: 'cron' }, { sessionKind: 'task' }, { sessionKind: 'channel' },
    { runtime: 'other' }, { parentSessionId: 'other' }, { sessionId: ' ' }]) {
    row = { sessionId: 'root', agentName: 'bunny', runtime: 'pi-agent', archived: false,
      sessionType: 'root', sessionKind: 'conversation', parentSessionId: null, ...patch };
    assert.equal(await roots.hasRoot('bunny'), false);
    await assert.rejects(roots.getRootSessionByAgent('bunny'), refused('bunny_main_unavailable'));
  }
});

test('foreign agent requests never reach the root owner', async () => {
  let calls = 0;
  const roots = createBunnyRootAccess({
    sessions: { list() { calls++; return []; } },
    application: { getRootSessionByAgent() { calls++; } },
  });
  await assert.rejects(roots.hasRoot('other'), refused('bunny_main_unavailable'));
  await assert.rejects(roots.getRootSessionByAgent('other'), refused('bunny_main_unavailable'));
  assert.equal(calls, 0);
});

function queuedFixture(item, cancel, enabled = () => true) {
  const calls = [];
  const { session } = fixture({
    enabled,
    coordinator: {
      withMainSession: run => run('owner'),
      reportViewState: () => calls.push('view'),
    },
    ingress: {
      findQueuedByClientRequestId(id, request) {
        calls.push([id, request]);
        return item;
      },
      cancelQueued(id, key) {
        calls.push([id, key]);
        return cancel;
      },
    },
  });
  return { session, calls };
}
const own = { agentName: 'bunny', sessionId: 'owner', source: 'api',
  itemId: 'q', clientRequestId: 'request', status: 'queued' };

test('cancel is scoped to the exact mobile request and never changes the current view', async () => {
  for (const patch of [{ sessionId: 'other' }, { agentName: 'other' }, { source: 'cron' },
    { clientRequestId: 'other' }, { status: 'unknown' }, { itemId: '' }]) {
    const { session, calls } = queuedFixture({ ...own, ...patch });
    await assert.rejects(session.cancelQueued('request'), refused('bunny_main_outcome_unknown'));
    assert.deepEqual(calls, [['owner', 'request']]);
  }
  const { session, calls } = queuedFixture(own);
  await assert.rejects(session.queuedStatus('../bad'), refused('bunny_message_invalid'));
  assert.deepEqual(calls, []);
});

test('claimed or racing queue items never report a successful cancellation', async () => {
  const claimed = queuedFixture({ ...own, status: 'claimed' });
  assert.equal(await claimed.session.cancelQueued('request'), 'claimed');
  assert.deepEqual(claimed.calls, [['owner', 'request']]);
  for (const result of [undefined, 'not_editable', { ...own, itemId: 'other' }]) {
    const { session, calls } = queuedFixture(own, result);
    const request = session.cancelQueued('request');
    if (typeof result === 'object') await assert.rejects(request, refused('bunny_main_outcome_unknown'));
    else assert.equal(await request, result ?? 'absent');
    assert.deepEqual(calls, [['owner', 'request'], ['owner', 'q']]);
  }
});

test('policy removal while looking up an item prevents cancellation', async () => {
  const pending = Promise.withResolvers();
  let enabled = true;
  const { session, calls } = queuedFixture(pending.promise, own, () => enabled);
  const request = session.cancelQueued('request');
  enabled = false;
  pending.resolve(own);
  await assert.rejects(request, refused('bunny_main_outcome_unknown'));
  assert.deepEqual(calls, [['owner', 'request']]);
});

function stopFixture(abort) {
  let root = 'first', calls = 0;
  const done = Promise.withResolvers();
  const { session } = fixture({
    coordinator: {
      withMainSession: run => run(root),
      reportViewState() { calls++; },
    },
    ingress: {
      submit: () => ({ mode: 'queued', turnId: 'turn-a', completion: done.promise }),
      abort,
    },
  });
  return { session, done, views: () => calls, replace: () => { root = 'second'; } };
}

test('stop is bound to one issued receipt and merges overlapping calls without changing the Space', async () => {
  const gate = Promise.withResolvers(), calls = [];
  const { session, done, views } = stopFixture((...args) => { calls.push(args); return gate.promise; });
  const turn = await session.submitText(null, 'hi', 'a');
  const stop = turn.stop();
  assert.equal(stop, turn.stop());
  gate.resolve(true);
  assert.equal(await stop, 'accepted');
  assert.equal(views(), 1);
  done.resolve({ status: 'aborted', turnId: turn.turnId });
  assert.equal((await turn.completion).status, 'aborted');
  assert.equal(await turn.stop(), 'settled');
  assert.deepEqual(calls, [['first', 'user_stop', 'turn-a']]);
});

test('old receipts cannot stop the replacement root or issue an abort after close', async () => {
  let calls = 0;
  const { session, replace } = stopFixture(() => { calls++; return true; });
  const turn = await session.submitText(null, 'hi', 'a');
  replace();
  assert.equal(await turn.stop(), 'retired');
  session.close();
  await assert.rejects(turn.stop(), refused('bunny_store_closed'));
  assert.equal(calls, 0);
});

test('timeout and lost stop acknowledgements cannot manufacture an aborted completion', async () => {
  for (const result of [false, undefined, new Error('private')]) {
    const { session, done } = stopFixture(() => {
      if (result instanceof Error) throw result;
      return result;
    });
    const turn = await session.submitText(null, 'hi', 'a');
    if (result === false) assert.equal(await turn.stop(), 'unconfirmed');
    else await assert.rejects(turn.stop(), refused('bunny_main_outcome_unknown'));
    done.resolve({ status: 'completed', turnId: turn.turnId });
    assert.equal((await turn.completion).status, 'completed');
  }
});

test('history reads only the active root and returns text without private metadata', async () => {
  const { session } = fixture({
    coordinator: { withMainSession: run => run('current'), reportViewState: assert.fail },
    query: { async listMessages(id, options) {
      assert.equal(id, 'current');
      assert.deepEqual(options, { limit: 3, before: 'anchor' });
      return { hasMore: true, nextCursor: 'older', messages: [
        { msgId: 'x', role: 'assistant', text: 'hello', raw: { private: true }, thinking: 'private' },
        { msgId: 'y', role: 'tool', text: 'private' },
        { msgId: 'z', role: 'user', text: 'private', kind: 'input_rejected' },
      ] };
    } },
  });
  assert.deepEqual(await session.history({ limit: 3, before: 'anchor', sessionId: 'foreign' }), {
    sessionId: 'current', messages: [{ id: 'x', role: 'assistant', text: 'hello' }],
    hasMore: true, nextCursor: 'older',
  });
  for (const options of [{ limit: 0 }, { limit: 101 }, { before: 9 }]) {
    await assert.rejects(session.history(options), refused('bunny_history_invalid'));
  }
});

test('history carries only a reliable persisted time and never extra metadata', async () => {
  const rows = [
    { msgId: 'a', role: 'user', text: 'one', createdAtMs: 1797416400000, raw: { timestamp: 1, private: 'x' } },
    { msgId: 'b', role: 'assistant', text: 'two', raw: { timestamp: 1797416460000, private: 'x' }, thinking: 'private' },
    { msgId: 'c', role: 'assistant', text: 'three', raw: { created_at: '1797416520000' } },
    { msgId: 'd', role: 'user', text: 'four', raw: { createdAtMs: 1797416580000 } },
    { msgId: 'e', role: 'assistant', text: 'old', raw: { private: true } },
  ];
  const badTimes = [0, -5, 1.5, 'abc', '12.5', 8640000000000001, NaN, Infinity, null, true];
  for (const bad of badTimes) {
    rows.push({ msgId: 'bad-' + String(bad), role: 'user', text: 'x',
      raw: { timestamp: bad }, createdAtMs: bad });
  }
  const { session } = fixture({
    coordinator: { withMainSession: run => run('current'), reportViewState: assert.fail },
    query: { async listMessages(id, options) {
      assert.equal(id, 'current');
      assert.deepEqual(options, { limit: 100 });
      return { hasMore: false, messages: rows };
    } },
  });
  const page = await session.history({ limit: 100 });
  assert.deepEqual(page, {
    sessionId: 'current',
    messages: [
      { id: 'a', role: 'user', text: 'one', createdAtMs: 1797416400000 },
      { id: 'b', role: 'assistant', text: 'two', createdAtMs: 1797416460000 },
      { id: 'c', role: 'assistant', text: 'three', createdAtMs: 1797416520000 },
      { id: 'd', role: 'user', text: 'four', createdAtMs: 1797416580000 },
      { id: 'e', role: 'assistant', text: 'old' },
      ...badTimes.map(bad => ({ id: 'bad-' + String(bad), role: 'user', text: 'x' })),
    ],
    hasMore: false,
  });
  const serialized = JSON.stringify(page);
  assert.ok(!serialized.includes('private'));
  assert.ok(!serialized.includes('thinking'));
});

test('a retired or malformed history page cannot be displayed', async () => {
  for (const close of [true, false]) {
    const gate = Promise.withResolvers();
    const { session } = fixture({
      coordinator: { withMainSession: run => run('root'), reportViewState: assert.fail },
      query: { listMessages: () => gate.promise },
    });
    const pending = session.history({ before: 'anchor' });
    if (close) session.close();
    gate.resolve({ hasMore: true, nextCursor: close ? 'older' : 'anchor', messages: [] });
    await assert.rejects(pending, refused('bunny_main_outcome_unknown'));
  }
});
