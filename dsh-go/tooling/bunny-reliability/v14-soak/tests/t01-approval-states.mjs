// SPDX-License-Identifier: AGPL-3.0-only
// Baseline approval-state checks: every terminal/in-progress state, duplicate
// create/claim idempotency, receipt minimization and restart recovery.
// These pass on V13 and must keep passing on V14.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveProductRoot, loadProduct } from '../lib/product.mjs';
import { openDb, makePermissionCard, decisionFor } from '../lib/fixture.mjs';

const root = resolveProductRoot(process.argv.slice(2));
const product = await loadProduct(root);
const { permissions: permsModule, actions } = product.modules;
const { createPermissionStore, permissionReceipt, projectPermissionAsk } = permsModule;
const BASE = 1_800_000_000_000;
const TTL = actions.PERMISSION_TTL_MS;

function makeStore(db, time) {
  return createPermissionStore({ db, now: () => time.now });
}
function cardAt(time, id, action = 'delete_deliverable', source) {
  return makePermissionCard(actions, { requestId: 'perm_t01-' + id + '-000001', createdAt: time.now,
    action, params: { id: 'file-' + id }, source: source ?? { kind: 'main', sessionId: 's1' } });
}

test('t01 all states, duplicate create/claim, finish/recover idempotency', () => {
  const db = openDb(':memory:');
  const time = { now: BASE };
  const store = makeStore(db, time);
  const make = (id, action, source) => {
    const card = cardAt(time, id, action, source);
    const rec = store.create({ messageId: 'msg-' + id, permission: card, nowMs: time.now });
    assert.equal(rec.status, 'pending');
    return { card, messageId: 'msg-' + id, source: card.source };
  };
  // executed
  {
    const { card, messageId, source } = make('exec', 'move_deliverable');
    const dup = store.create({ messageId, permission: card, nowMs: time.now });
    assert.equal(dup.requestId, card.requestId);
    const conflict = makePermissionCard(actions, { requestId: card.requestId, createdAt: time.now + 1,
      action: 'move_deliverable', params: { id: 'other' }, source });
    assert.throws(() => store.create({ messageId, permission: conflict, nowMs: time.now }), /permission_duplicate_conflict/);
    const claimed = store.claim({ requestId: card.requestId, messageId, ...decisionFor(card), source: { ...source, runId: 'run-1' }, nowMs: time.now + 1 });
    assert.equal(claimed.status, 'claimed');
    assert.throws(() => store.claim({ requestId: card.requestId, messageId, ...decisionFor(card), source, nowMs: time.now + 2 }), /permission_closed/);
    assert.equal(store.finish(card.requestId, 'executed', '{"ok":true,"secret":"SHOULD_NOT_LEAK_RESULT"}', time.now + 2), true);
    assert.equal(store.finish(card.requestId, 'failed', null, time.now + 3), false);
    const rec = store.get(card.requestId);
    assert.equal(rec.status, 'completed');
    assert.equal(rec.outcome, 'executed');
    const receipt = permissionReceipt(rec, { ...source, requestId: card.requestId, askId: messageId }, time.now + 4);
    assert.equal(receipt.accepted, true);
    assert.equal(receipt.decision, 'allow');
    assert.equal(receipt.outcome, 'executed');
    const text = JSON.stringify(receipt);
    assert.ok(!text.includes('SHOULD_NOT_LEAK_RESULT'), 'receipt must not expose result');
    assert.ok(!text.includes('file-exec'), 'receipt must not expose params');
    assert.deepEqual(Object.keys(receipt).sort(), ['accepted', 'decision', 'id', 'outcome', 'requestId']);
    assert.equal(projectPermissionAsk({ status: 'pending', permission: card }, rec, time.now + 4).status, 'answered');
  }
  // failed / denied / expired / needs_review / pending / claimed
  {
    const { card, messageId, source } = make('fail', 'move_deliverable');
    store.claim({ requestId: card.requestId, messageId, ...decisionFor(card), source, nowMs: time.now + 1 });
    assert.equal(store.finish(card.requestId, 'failed', null, time.now + 2), true);
    assert.equal(store.get(card.requestId).outcome, 'failed');
  }
  {
    const { card, messageId, source } = make('deny', 'move_deliverable');
    const rec = store.claim({ requestId: card.requestId, messageId, ...decisionFor(card, 'deny'), source, nowMs: time.now + 1 });
    assert.equal(rec.status, 'completed');
    assert.equal(rec.outcome, 'denied');
    assert.equal(store.finish(card.requestId, 'executed', null, time.now + 2), false);
  }
  {
    const { card, messageId, source } = make('exp', 'move_deliverable');
    assert.throws(() => store.claim({ requestId: card.requestId, messageId, ...decisionFor(card), source, nowMs: time.now + TTL + 1 }), /permission_expired/);
    const rec = store.get(card.requestId);
    assert.equal(rec.status, 'completed');
    assert.equal(rec.outcome, 'expired');
    const projected = projectPermissionAsk({ status: 'pending', permission: card }, rec, time.now + TTL + 2);
    assert.equal(projected.status, 'skipped');
  }
  {
    const { card, messageId, source } = make('review', 'move_deliverable');
    store.claim({ requestId: card.requestId, messageId, ...decisionFor(card), source, nowMs: time.now + 1 });
    assert.equal(store.markUncertain(card.requestId, time.now + 2, { error: 'executor_unknown' }), true);
    assert.equal(store.markUncertain(card.requestId, time.now + 3, { error: 'again' }), false);
    const rec = store.get(card.requestId);
    assert.equal(rec.status, 'completed');
    assert.equal(rec.outcome, 'needs_review');
    assert.equal(store.finish(card.requestId, 'executed', null, time.now + 4), false);
  }
  make('pending', 'move_deliverable');
  const claimedCard = cardAt({ now: time.now }, 'claimed', 'move_deliverable');
  store.create({ messageId: 'msg-claimed', permission: claimedCard, nowMs: time.now });
  const claimedRec = store.claim({ requestId: claimedCard.requestId, messageId: 'msg-claimed', ...decisionFor(claimedCard), source: claimedCard.source, nowMs: time.now + 1 });
  assert.equal(claimedRec.status, 'claimed');
  assert.equal(store.recoverInterrupted(time.now + 100), 1);
  assert.equal(store.recoverInterrupted(time.now + 101), 0);
  const recovered = store.get(claimedCard.requestId);
  assert.equal(recovered.outcome, 'needs_review');
  assert.equal(store.get('perm_t01-exp-000001').outcome, 'expired');
  assert.equal(store.get('perm_t01-pending-000001').status, 'pending');
  const counts = db.prepare(`SELECT status, COALESCE(outcome,'') AS outcome, COUNT(*) AS n
    FROM preview_permission_requests GROUP BY status, outcome ORDER BY status, outcome`).all();
  const map = Object.fromEntries(counts.map(r => [r.status + ':' + r.outcome, Number(r.n)]));
  assert.equal(map['completed:executed'], 1);
  assert.equal(map['completed:failed'], 1);
  assert.equal(map['completed:denied'], 1);
  assert.equal(map['completed:expired'], 1);
  assert.equal(map['completed:needs_review'], 2);
  assert.equal(map['pending:'], 1);
  db.close();
});

test('t01 restart reopen preserves rows and recovers only in-flight claims', () => {
  const base = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.tmp');
  fs.mkdirSync(base, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(base, 't01-'));
  try {
    const dbPath = path.join(tmp, 'approvals.sqlite');
    const time = { now: BASE };
    let db = openDb(dbPath);
    let store = makeStore(db, time);
    const executed = cardAt(time, 'r-exec', 'move_deliverable');
    store.create({ messageId: 'msg-r-exec', permission: executed, nowMs: time.now });
    store.claim({ requestId: executed.requestId, messageId: 'msg-r-exec', ...decisionFor(executed), source: executed.source, nowMs: time.now + 1 });
    store.finish(executed.requestId, 'executed', null, time.now + 2);
    const claimed = cardAt(time, 'r-claim', 'move_deliverable');
    store.create({ messageId: 'msg-r-claim', permission: claimed, nowMs: time.now });
    store.claim({ requestId: claimed.requestId, messageId: 'msg-r-claim', ...decisionFor(claimed), source: claimed.source, nowMs: time.now + 1 });
    const pending = cardAt(time, 'r-pend', 'move_deliverable');
    store.create({ messageId: 'msg-r-pend', permission: pending, nowMs: time.now });
    db.close();
    db = openDb(dbPath);
    store = makeStore(db, time);
    assert.equal(store.get(executed.requestId).outcome, 'executed');
    assert.equal(store.get(pending.requestId).status, 'pending');
    assert.equal(store.recoverInterrupted(time.now + 50), 1);
    assert.equal(store.get(claimed.requestId).outcome, 'needs_review');
    assert.equal(store.recoverInterrupted(time.now + 51), 0);
    assert.equal(store.finish(claimed.requestId, 'executed', null, time.now + 52), false);
    assert.equal(store.get(executed.requestId).outcome, 'executed');
    const dup = store.create({ messageId: 'msg-r-exec', permission: executed, nowMs: time.now });
    assert.equal(dup.status, 'completed');
    assert.throws(() => store.create({ messageId: 'msg-r-exec', permission: { ...executed, createdAt: executed.createdAt + 1, expiresAt: executed.expiresAt + 1 }, nowMs: time.now }), /permission_duplicate_conflict/);
    db.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
