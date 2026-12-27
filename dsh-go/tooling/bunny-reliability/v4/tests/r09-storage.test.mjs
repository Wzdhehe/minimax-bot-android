// SPDX-License-Identifier: AGPL-3.0-only
// R9 数据库增长与异常恢复：真实 permission store 使用磁盘 SQLite 文件。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { createPermissionStore, permissionReceipt } from '../../../../tooling/android-node-probe/bunny-permissions.mjs';
import { permissionDigest, PERMISSION_TTL_MS } from '../../../../tooling/android-node-probe/bunny-actions.mjs';
import { tmpDir, summarize } from '../helpers/env.mjs';

const BASE = 1_800_000_000_000;
const card = (createdAt, i) => {
  const params = { id: 'f' + i, folder: 'Trash' };
  return { schemaVersion: 1, requestId: 'perm_' + randomUUID(), action: 'move_deliverable', params,
    risk: 'high', digest: permissionDigest('move_deliverable', params), targetVersion: null,
    createdAt, expiresAt: createdAt + PERMISSION_TTL_MS, source: { kind: 'main', sessionId: 'main-' + (i % 3) } };
};

test('R9 1000 persisted permission rows stay bounded and crash recovery marks claimed rows needs_review', () => {
  const dir = tmpDir('r09-');
  const file = path.join(dir, 'state.db');
  const time = { now: BASE };
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('PRAGMA synchronous=OFF');
  let store = createPermissionStore({ db, now: () => time.now });
  const durations = [];
  let claimedId = null, claimedSource = null;
  for (let i = 0; i < 1000; i++) {
    const c = card(BASE, i);
    const t0 = performance.now();
    store.create({ messageId: 'msg-' + i, permission: c, nowMs: BASE });
    if (i === 999) {
      store.claim({ requestId: c.requestId, messageId: 'msg-' + i, decision: 'allow', digest: c.digest,
        targetVersion: null, source: { ...c.source, runId: 'run-crash' }, nowMs: BASE });
      claimedId = c.requestId; claimedSource = c.source;
    } else if (i % 4 === 0) {
      store.claim({ requestId: c.requestId, messageId: 'msg-' + i, decision: 'allow', digest: c.digest,
        targetVersion: null, source: { ...c.source, runId: 'run-' + i }, nowMs: BASE });
      store.finish(c.requestId, 'executed', null, BASE + 1);
    } else if (i % 4 === 1) {
      store.claim({ requestId: c.requestId, messageId: 'msg-' + i, decision: 'deny', digest: c.digest,
        targetVersion: null, source: c.source, nowMs: BASE });
    }
    durations.push(performance.now() - t0);
  }
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const dbBytes = fs.statSync(file).size;
  const walPath = file + '-wal';
  const walBytes = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
  db.close();
  // Reopen as a fresh process would and recover interrupted claimed rows.
  const db2 = new DatabaseSync(file);
  const store2 = createPermissionStore({ db: db2, now: () => BASE + 10_000 });
  const row = store2.get(claimedId);
  assert.equal(row.status, 'claimed');
  assert.equal(store2.finish(claimedId, 'executed', null, BASE + 10_000), true, 'a live process may still finish before recovery');
  // Claim a second row and simulate a crash before finish().
  const c2 = card(BASE + 10_000, 4242);
  store2.create({ messageId: 'crash', permission: c2, nowMs: BASE + 10_000 });
  store2.claim({ requestId: c2.requestId, messageId: 'crash', decision: 'allow', digest: c2.digest,
    targetVersion: null, source: { ...c2.source, runId: 'r-crash' }, nowMs: BASE + 10_000 });
  const recovered = store2.recoverInterrupted(BASE + 20_000);
  assert.equal(recovered >= 1, true);
  const crashed = store2.get(c2.requestId);
  assert.equal(crashed.status, 'completed');
  assert.equal(crashed.outcome, 'needs_review');
  assert.equal(store2.finish(c2.requestId, 'executed', null, BASE + 20_000), false, 'late finish cannot overwrite needs_review');
  const receipt = permissionReceipt(crashed, { ...c2.source, requestId: c2.requestId, askId: 'crash' }, BASE + 20_000);
  assert.equal(receipt.accepted, true);
  assert.equal(receipt.outcome, 'needs_review');
  db2.close();
  const summary = summarize(durations);
  const metrics = { rows: 1000, dbBytes, walBytes, bytesPerRowApprox: Math.round(dbBytes / 1000), latencyMs: summary };
  fs.writeFileSync(path.join(dir, 'metrics.json'), JSON.stringify(metrics, null, 2));
  console.log('# r09 storage ' + JSON.stringify(metrics));
  assert.equal(summary.p95 < 500, true);
  fs.rmSync(dir, { recursive: true, force: true });
});
