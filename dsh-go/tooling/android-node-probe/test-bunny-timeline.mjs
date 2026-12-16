// SPDX-License-Identifier: AGPL-3.0-only
// U1: message history query attaches the persisted row time column, scoped to
// the requested session, so display timestamps survive refresh and paging.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { attachMessageTimes } from './bunny-probe-parts.mjs';

const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE local_runtime_message_rows (session_id TEXT NOT NULL, msg_id TEXT NOT NULL, created_at_ms INTEGER NOT NULL)');
const insert = db.prepare('INSERT INTO local_runtime_message_rows (session_id, msg_id, created_at_ms) VALUES (?,?,?)');
insert.run('main', 'm1', 1797416400123);
insert.run('main', 'm2', 1797416460456);
insert.run('main', 'm3', 0);
insert.run('other', 'm1', 111);
insert.run('other', 'm4', 222);

const page = {
  messages: [
    { msgId: 'm1', role: 'user', text: 'a', raw: { timestamp: 1 } },
    { msgId: 'm2', role: 'assistant', text: 'b' },
    { msgId: 'm3', role: 'assistant', text: 'old' },
    { msgId: 'missing', role: 'user', text: 'c' },
  ],
  hasMore: true,
  nextCursor: 'm1',
};
const timed = attachMessageTimes(db, 'main', page);
assert.deepEqual(timed.messages, [
  { msgId: 'm1', role: 'user', text: 'a', raw: { timestamp: 1 }, createdAtMs: 1797416400123 },
  { msgId: 'm2', role: 'assistant', text: 'b', createdAtMs: 1797416460456 },
  { msgId: 'm3', role: 'assistant', text: 'old' },
  { msgId: 'missing', role: 'user', text: 'c' },
]);
assert.equal(timed.hasMore, true);
assert.equal(timed.nextCursor, 'm1');
assert.equal(page.messages[0].createdAtMs, undefined, 'source page is not mutated');
assert.ok(!JSON.stringify(timed).includes('111'), 'other sessions never leak their times');

// No database, missing statement support, failure, empty ids and duplicate ids
// all keep the page displayable with omitted times instead of failing history.
assert.equal(attachMessageTimes(null, 'main', page), page);
assert.equal(attachMessageTimes({}, 'main', page), page);
assert.equal(attachMessageTimes({ prepare() { throw Error('unavailable'); } }, 'main', page), page);
assert.equal(attachMessageTimes(db, '', page), page);
const empty = { messages: [] };
assert.equal(attachMessageTimes(db, 'main', empty), empty);
assert.deepEqual(attachMessageTimes(db, 'main', { messages: [{ msgId: '', role: 'user' }] }).messages, [{ msgId: '', role: 'user' }]);
const dup = attachMessageTimes(db, 'main', { messages: [
  { msgId: 'm1', role: 'user', text: 'a' },
  { msgId: 'm1', role: 'user', text: 'a' },
] });
assert.equal(dup.messages[0].createdAtMs, 1797416400123);
assert.equal(dup.messages[1].createdAtMs, 1797416400123);
// Queries are parameterized: an injection-shaped session id is treated as data.
const injected = attachMessageTimes(db, "main' OR 1=1 --", { messages: [{ msgId: 'm1', role: 'user' }] });
assert.equal(injected.messages[0].createdAtMs, undefined);

console.log('PASS: U1 persisted message times attach to history queries only for the active session');
