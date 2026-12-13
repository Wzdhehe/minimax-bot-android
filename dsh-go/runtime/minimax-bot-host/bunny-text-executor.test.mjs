// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBunnyTextExecutor } from './bunny-text-executor.mjs';

function setup({ beforeStart, list = async () => ({ messages: [] }), settle = async () => ({ status: 'settled' }) } = {}) {
  const requests = [], writes = [], outcomes = [];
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
      upsert() { throw Error('unexpected_reply'); },
    },
    enabled: () => enabled,
    wake() {},
  });
  const entry = { sessionId: 'root', requestId: 'request', text: 'question',
    space: { id: 'a', name: 'First', goal: 'Read' },
    model: { providerId: 'native', modelId: 'one', apiFormat: 'anthropic-messages', baseUrl: 'private-detail' } };
  const delivery = { sessionId: 'root', requestedTurnId: 'turn', userMessageId: 'id',
    input: { text: 'question' }, ingress: { clientRequestId: 'request', provenance: { source: 'api' } },
    async beforeSubmit() {}, onAccepted() {}, beforeStart: beforeStart ?? (async () => {}) };
  return { textExecutor, entry, delivery, requests, writes, outcomes, revoke() { enabled = false; } };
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
