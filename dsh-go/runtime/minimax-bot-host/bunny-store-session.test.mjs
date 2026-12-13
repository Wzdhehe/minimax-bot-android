// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBunnyStoreSession } from './bunny-store-session.mjs';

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
