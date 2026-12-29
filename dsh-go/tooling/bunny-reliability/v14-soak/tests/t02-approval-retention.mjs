// SPDX-License-Identifier: AGPL-3.0-only
// Retention / limited cleanup / idempotency / restart-recovery requirements for
// approval history. Expected RED on V13 baseline (no cleanup API): failures are
// reported as baseline gaps, never counted as passing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveProductRoot, loadProduct } from '../lib/product.mjs';
import { openDb, makePermissionCard, decisionFor, normalizeDeleted } from '../lib/fixture.mjs';
import { discoverCleanup, invokeCleanup, describeCleanup } from '../lib/retention.mjs';

const root = resolveProductRoot(process.argv.slice(2));
const product = await loadProduct(root);
const { permissions: permsModule, actions } = product.modules;
const { createPermissionStore } = permsModule;
const BASE = 1_800_000_000_000;
const TTL = actions.PERMISSION_TTL_MS;
const DAY = 86400_000;

function requireApi(store) {
  const apis = discoverCleanup(store, permsModule);
  assert.ok(apis.length > 0,
    'retention_api_missing: approval-history cleanup API not present in this product root (' + root + ')');
  return apis[0];
}
function cleanup(api, store, db, { nowMs, retentionMs = 30 * DAY, limit = 100 }) {
  const result = invokeCleanup(api, { store, db, nowMs, retentionMs, limit });
  const n = normalizeDeleted(result);
  assert.ok(Number.isFinite(n), 'cleanup result must expose a deleted count, got ' + JSON.stringify(result));
  return n;
}
function add(store, actions, { id, createdAt, state, source = { kind: 'main', sessionId: 's1' } }) {
  const card = makePermissionCard(actions, {
    requestId: 'perm_t02-' + id + '-000001', createdAt, action: 'move_deliverable',
    params: { id: 'file-' + id }, source,
  });
  const messageId = 'msg-t02-' + id;
  store.create({ messageId, permission: card, nowMs: createdAt });
  if (state === 'pending' || state === 'pending_expired') return card;
  if (state === 'needs_review') {
    store.claim({ requestId: card.requestId, messageId, ...decisionFor(card), source, nowMs: createdAt + 1 });
    store.markUncertain(card.requestId, createdAt + 2, { error: 'executor_unknown' });
    return card;
  }
  if (state === 'expired') {
    assert.throws(() => store.claim({ requestId: card.requestId, messageId, ...decisionFor(card), source, nowMs: createdAt + TTL + 1 }), /permission_expired/);
    return card;
  }
  if (state === 'denied') {
    store.claim({ requestId: card.requestId, messageId, ...decisionFor(card, 'deny'), source, nowMs: createdAt + 1 });
    return card;
  }
  if (state === 'queue_cancelled') {
    store.claim({ requestId: card.requestId, messageId, ...decisionFor(card), source, nowMs: createdAt + 1 });
    store.finish(card.requestId, 'queue_cancelled', null, createdAt + 2);
    return card;
  }
  if (state === 'claimed') {
    store.claim({ requestId: card.requestId, messageId, ...decisionFor(card), source, nowMs: createdAt + 1 });
    return card;
  }
  if (state !== 'executed' && state !== 'failed') throw Error('unknown state');
  store.claim({ requestId: card.requestId, messageId, ...decisionFor(card), source, nowMs: createdAt + 1 });
  store.finish(card.requestId, state, null, createdAt + 2);
  return card;
}

test('t02 retention period removes old completed rows and keeps needs_review/recent', () => {
  const db = openDb(':memory:');
  const store = createPermissionStore({ db, now: () => BASE });
  const api = requireApi(store);
  const old = BASE - 45 * DAY;
  const recent = BASE - 3600_000;
  const ids = {
    executed: add(store, actions, { id: 'old-exec', createdAt: old, state: 'executed' }).requestId,
    failed: add(store, actions, { id: 'old-fail', createdAt: old, state: 'failed' }).requestId,
    denied: add(store, actions, { id: 'old-deny', createdAt: old, state: 'denied' }).requestId,
    expired: add(store, actions, { id: 'old-exp', createdAt: old, state: 'expired' }).requestId,
    cancelled: add(store, actions, { id: 'old-cancel', createdAt: old, state: 'queue_cancelled' }).requestId,
    review: add(store, actions, { id: 'old-review', createdAt: old, state: 'needs_review' }).requestId,
    recent: add(store, actions, { id: 'recent-exec', createdAt: recent, state: 'executed' }).requestId,
  };
  const deleted = cleanup(api, store, db, { nowMs: BASE, retentionMs: 30 * DAY, limit: 100 });
  assert.ok(deleted >= 5, 'expected five old terminal rows to be pruned, got ' + deleted);
  for (const key of ['executed', 'failed', 'denied', 'expired', 'cancelled']) {
    assert.equal(store.get(ids[key]), null, key + ' old completed row must be pruned');
  }
  assert.ok(store.get(ids.review), 'needs_review row must be retained for manual review');
  assert.ok(store.get(ids.recent), 'recent completed row must be kept within retention');
  // Retention parameter: a 45-day-old completed row stays when retention is 365 days.
  const olderButInside = add(store, actions, { id: 'inside-365', createdAt: old + 1000, state: 'executed' }).requestId;
  const deleted365 = cleanup(api, store, db, { nowMs: BASE, retentionMs: 365 * DAY, limit: 100 });
  assert.equal(deleted365, 0, '45-day-old row must stay inside a 365-day retention window');
  assert.ok(store.get(olderButInside), 'row inside longer retention window must be kept');
  const deleted30 = cleanup(api, store, db, { nowMs: BASE, retentionMs: 30 * DAY, limit: 100 });
  assert.equal(deleted30, 1, 'same row must be pruned under 30-day retention');
  assert.equal(store.get(olderButInside), null);
  db.close();
});

test('t02 limited cleanup preserves needs_review, in-progress and expired semantics', () => {
  const db = openDb(':memory:');
  const store = createPermissionStore({ db, now: () => BASE });
  const api = requireApi(store);
  const old = BASE - 45 * DAY;
  const recent = BASE - 1000;
  const oldIds = [];
  for (let i = 0; i < 12; i++) {
    oldIds.push(add(store, actions, { id: 'batch-' + i, createdAt: old, state: i % 3 === 0 ? 'denied' : i % 3 === 1 ? 'executed' : 'expired' }).requestId);
  }
  const review = add(store, actions, { id: 'keep-review', createdAt: old, state: 'needs_review' }).requestId;
  const oldPending = add(store, actions, { id: 'old-pending', createdAt: old, state: 'pending_expired' }).requestId;
  const pending = add(store, actions, { id: 'recent-pending', createdAt: BASE, state: 'pending' }).requestId;
  const claimed = add(store, actions, { id: 'recent-claimed', createdAt: BASE, state: 'claimed' }).requestId;
  const recentDone = add(store, actions, { id: 'recent-done', createdAt: recent, state: 'executed' }).requestId;
  let total = 0;
  for (let round = 0; round < 20; round++) {
    const deleted = cleanup(api, store, db, { nowMs: BASE + 1000, retentionMs: 30 * DAY, limit: 3 });
    assert.ok(deleted <= 3, 'cleanup must honor the per-call limit of 3, got ' + deleted);
    total += deleted;
    if (deleted === 0) break;
  }
  assert.equal(total, 12, 'all 12 old terminal rows should be pruned across bounded batches');
  for (const id of oldIds) assert.equal(store.get(id), null, 'old terminal row must be pruned: ' + id);
  assert.ok(store.get(review), 'needs_review must be preserved');
  assert.ok(store.get(recentDone), 'recent completed row must be preserved');
  const p = store.get(pending);
  assert.ok(p && p.status === 'pending', 'recent pending row must remain pending');
  const c = store.get(claimed);
  assert.ok(c && c.status === 'claimed', 'claimed in-progress row must not be deleted');
  const op = store.get(oldPending);
  assert.ok(!op || op.status !== 'pending', 'expired pending row must not linger as active pending');
  db.close();
});

test('t02 cleanup is idempotent and leaves retained rows unchanged', () => {
  const db = openDb(':memory:');
  const store = createPermissionStore({ db, now: () => BASE });
  const api = requireApi(store);
  const old = BASE - 45 * DAY;
  add(store, actions, { id: 'done-1', createdAt: old, state: 'executed' });
  add(store, actions, { id: 'done-2', createdAt: old, state: 'failed' });
  const review = add(store, actions, { id: 'review', createdAt: old, state: 'needs_review' }).requestId;
  const pending = add(store, actions, { id: 'pending', createdAt: BASE, state: 'pending' }).requestId;
  const claimed = add(store, actions, { id: 'claimed', createdAt: BASE, state: 'claimed' }).requestId;
  cleanup(api, store, db, { nowMs: BASE + 1000, retentionMs: 30 * DAY, limit: 100 });
  const before = [store.get(review), store.get(pending), store.get(claimed)];
  const second = cleanup(api, store, db, { nowMs: BASE + 1000, retentionMs: 30 * DAY, limit: 100 });
  const third = cleanup(api, store, db, { nowMs: BASE + 1000, retentionMs: 30 * DAY, limit: 100 });
  assert.equal(second, 0, 'second cleanup must delete nothing');
  assert.equal(third, 0, 'third cleanup must delete nothing');
  const after = [store.get(review), store.get(pending), store.get(claimed)];
  assert.deepEqual(after, before, 'idempotent cleanup must not mutate retained rows');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM preview_permission_requests').get().n, 3);
  db.close();
});

test('t02 restart recovery turns interrupted claims into retained needs_review and keeps cleanup idempotent', () => {
  const base = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.tmp');
  fs.mkdirSync(base, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(base, 't02-'));
  let db = null;
  try {
    const dbPath = path.join(tmp, 'retention.sqlite');
    const old = BASE - 45 * DAY;
    db = openDb(dbPath);
    let store = createPermissionStore({ db, now: () => BASE });
    let api = requireApi(store);
    const oldDone = add(store, actions, { id: 'r-old-done', createdAt: old, state: 'executed' }).requestId;
    const oldReview = add(store, actions, { id: 'r-old-review', createdAt: old, state: 'needs_review' }).requestId;
    const interrupted = add(store, actions, { id: 'r-interrupted', createdAt: old, state: 'claimed' }).requestId;
    const pending = add(store, actions, { id: 'r-pending', createdAt: BASE, state: 'pending' }).requestId;
    db.close();
    db = openDb(dbPath);
    store = createPermissionStore({ db, now: () => BASE });
    api = requireApi(store);
    assert.equal(store.recoverInterrupted(BASE), 1, 'one interrupted claimed row must be recovered');
    const rec = store.get(interrupted);
    assert.equal(rec.status, 'completed');
    assert.equal(rec.outcome, 'needs_review');
    const deleted = cleanup(api, store, db, { nowMs: BASE + 1000, retentionMs: 30 * DAY, limit: 100 });
    assert.equal(deleted, 1, 'only the old executed row should be pruned');
    assert.equal(store.get(oldDone), null);
    assert.ok(store.get(oldReview), 'old needs_review row stays');
    assert.ok(store.get(interrupted), 'recovered needs_review row stays');
    assert.ok(store.get(pending), 'pending row stays');
    assert.equal(cleanup(api, store, db, { nowMs: BASE + 1000, retentionMs: 30 * DAY, limit: 100 }), 0);
    assert.equal(store.recoverInterrupted(BASE + 1001), 0, 'recovery is idempotent after restart');
    db.close();
    db = openDb(dbPath);
    store = createPermissionStore({ db, now: () => BASE });
    assert.equal(store.get(interrupted).outcome, 'needs_review');
    assert.equal(store.get(pending).status, 'pending');
    assert.equal(store.recoverInterrupted(BASE + 1002), 0);
    const rows = db.prepare('SELECT status, COALESCE(outcome,\'\') AS outcome FROM preview_permission_requests ORDER BY request_id').all();
    assert.equal(rows.length, 3);
  } finally {
    try { db?.close(); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
