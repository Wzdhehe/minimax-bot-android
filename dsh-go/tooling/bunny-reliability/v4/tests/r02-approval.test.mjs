// SPDX-License-Identifier: AGPL-3.0-only
// R2 审批并发、过期和回执丢失。执行对象：bunny-permissions 真实存储、
// bunny-preview.createPreviewSendController / createApprovalQueue。
// 回归 DEF-V4-001，超时不执行并明确区分排队超时与执行失败。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { createPermissionStore, permissionReceipt, projectPermissionAsk } from '../../../../tooling/android-node-probe/bunny-permissions.mjs';
import { createApprovalQueue, createPreviewSendController } from '../../../../tooling/android-node-probe/bunny-preview.mjs';
import { permissionDigest, PERMISSION_TTL_MS } from '../../../../tooling/android-node-probe/bunny-actions.mjs';

const BASE = 1_800_000_000_000;
const model = { providerId: 'p', modelId: 'm', apiFormat: 'anthropic-messages', efforts: [], contextWindow: 200000 };

function permissionAsk(createdAt, { requestId = 'perm_' + randomUUID(), action = 'move_deliverable',
  params = { id: 'f1', folder: 'Trash' }, source = { kind: 'main', sessionId: 'main-1' } } = {}) {
  const expiresAt = createdAt + PERMISSION_TTL_MS;
  return {
    steps: [{ question: 'Bunny 请求移动文件。是否允许？', multiple: false,
      options: [{ label: 'allow', description: '' }, { label: 'deny', description: '' }] }],
    createdAt, expiresAt, status: 'pending',
    permission: { schemaVersion: 1, requestId, action, params, risk: 'high',
      digest: permissionDigest(action, params), targetVersion: null, createdAt, expiresAt, source },
  };
}
function decisionBody(askId, ask, decision = 'allow', text) {
  const p = ask.permission;
  return { text: text ?? (decision === 'allow' ? '允许' : '拒绝'), askId,
    permission: { schemaVersion: 1, requestId: p.requestId, decision, digest: p.digest, targetVersion: p.targetVersion } };
}
function harness({ busyFn } = {}) {
  const db = new DatabaseSync(':memory:');
  const time = { now: BASE };
  const permissions = createPermissionStore({ db, now: () => time.now });
  const rows = new Map();
  const meta = id => rows.get(id);
  const patch = (id, obj) => rows.set(id, { ...(rows.get(id) ?? {}), ...obj });
  const seed = (id, ask) => {
    rows.set(id, { ask: { ...ask } });
    permissions.create({ messageId: id, permission: ask.permission, nowMs: time.now });
  };
  const submissions = [];
  const started = [];
  const finished = [];
  const completions = [];
  let scheduleApproval = job => job.start();
  let queue = null;
  const controller = createPreviewSendController({
    now: () => time.now, meta, patch,
    selection: async () => model,
    permissionMode: () => 'default',
    attachments: { get() { throw Error('unexpected_attachment'); } },
    quoteOf: () => undefined, fileOf: () => undefined,
    permissions, source: () => ({ kind: 'main', sessionId: 'main-1' }),
    submitText: async (text, id) => {
      submissions.push({ text, id });
      const completion = new Promise(resolve => completions.push(resolve));
      return { stop: async () => 'accepted', completion };
    },
    onStart(run) { started.push(run); },
    onFinish(run, status) { finished.push({ id: run.id, status }); queue?.advance(); },
    scheduleApproval: job => scheduleApproval(job),
    createId: () => 'run-' + (started.length + submissions.length + 1),
  });
  return { db, time, permissions, rows, seed, submissions, started, finished, completions,
    controller, setSchedule: fn => { scheduleApproval = fn; },
    setQueue: q => { queue = q; } };
}

test('R2 1000 permission state transitions: one decision each, expiry never executes', () => {
  const db = new DatabaseSync(':memory:');
  const time = { now: BASE };
  const store = createPermissionStore({ db, now: () => time.now });
  const counts = { allow: 0, deny: 0, expired: 0 };
  const latencies = [];
  for (let i = 0; i < 1000; i++) {
    const ask = permissionAsk(time.now);
    const p = ask.permission;
    const t0 = performance.now();
    store.create({ messageId: 'm' + i, permission: p, nowMs: time.now });
    const mode = i % 5 === 0 ? 'expired' : i % 3 === 0 ? 'deny' : 'allow';
    if (mode === 'expired') {
      const future = time.now + PERMISSION_TTL_MS + 1;
      assert.throws(() => store.claim({ requestId: p.requestId, messageId: 'm' + i, decision: 'allow',
        digest: p.digest, targetVersion: null, source: p.source, nowMs: future }), /permission_expired/);
      const rec = store.get(p.requestId);
      assert.equal(rec.status, 'completed');
      assert.equal(rec.outcome, 'expired');
      const receipt = permissionReceipt(rec, { ...p.source, requestId: p.requestId, askId: 'm' + i }, future);
      assert.equal(receipt.accepted, false);
      assert.equal(receipt.decision, null);
      assert.equal(receipt.outcome, 'expired');
      counts.expired++;
    } else {
      const decision = mode;
      const claimed = store.claim({ requestId: p.requestId, messageId: 'm' + i, decision,
        digest: p.digest, targetVersion: null, source: { ...p.source, runId: 'run-' + i }, nowMs: time.now });
      assert.equal(claimed.status, decision === 'allow' ? 'claimed' : 'completed');
      assert.throws(() => store.claim({ requestId: p.requestId, messageId: 'm' + i, decision,
        digest: p.digest, targetVersion: null, source: p.source, nowMs: time.now }), /permission_closed/);
      if (decision === 'allow') {
        assert.equal(store.finish(p.requestId, 'executed', '{"ok":true}', time.now + 1), true);
        assert.equal(store.finish(p.requestId, 'failed', null, time.now + 2), false, 'execute outcome is written once');
        assert.equal(store.get(p.requestId).outcome, 'executed');
        counts.allow++;
      } else {
        assert.equal(store.finish(p.requestId, 'executed', null, time.now + 1), false, 'denied work never finishes executed');
        assert.equal(store.get(p.requestId).outcome, 'denied');
        counts.deny++;
      }
    }
    latencies.push(performance.now() - t0);
  }
  assert.deepEqual(counts, { allow: 533, deny: 267, expired: 200 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM preview_permission_requests').get().n, 1000);
  console.log('# r02 transitions latency_ms p50=' + latencies.sort((a, b) => a - b)[500].toFixed(3));
});

test('R2 double allow and allow/deny race accept at most one decision', async () => {
  const h = harness();
  const ask1 = permissionAsk(BASE);
  h.seed('m1', ask1);
  const first = await h.controller(decisionBody('m1', ask1, 'allow'));
  assert.equal(first.id !== undefined, true);
  await assert.rejects(() => h.controller(decisionBody('m1', ask1, 'allow')), /ask_state_changed|permission_closed|ask_busy/);
  assert.equal(h.submissions.length, 1);

  const ask2 = permissionAsk(BASE);
  h.seed('m2', ask2);
  const race = await Promise.allSettled([
    h.controller(decisionBody('m2', ask2, 'allow')),
    h.controller(decisionBody('m2', ask2, 'deny')),
  ]);
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1, 'exactly one racer wins');
  assert.equal(h.permissions.get(ask2.permission.requestId).decision !== null, true);
  assert.equal(h.submissions.length, 2, 'only the winning allow resumes a turn');
});

test('R2 lost response reconciles by receipt without exposing parameters or other sessions', async () => {
  const h = harness();
  const ask = permissionAsk(BASE);
  h.seed('m1', ask);
  const result = await h.controller(decisionBody('m1', ask));
  assert.ok(result.id);
  const record = h.permissions.get(ask.permission.requestId);
  const receipt = permissionReceipt(record, { kind: 'main', sessionId: 'main-1', askId: 'm1', requestId: record.requestId }, h.time.now);
  assert.deepEqual(receipt, { requestId: record.requestId, accepted: true, decision: 'allow', outcome: 'claimed', id: h.started[0].id });
  const text = JSON.stringify(receipt);
  assert.equal(text.includes('Trash'), false);
  assert.equal(text.includes('f1'), false);
  assert.throws(() => permissionReceipt(record, { kind: 'main', sessionId: 'main-1', askId: 'other', requestId: record.requestId }, h.time.now), /permission_missing/);
  assert.throws(() => permissionReceipt(record, { kind: 'task', sessionId: 'task-x', requestId: record.requestId }, h.time.now), /permission_missing/);
  // Expired pending request projects as skipped with no decision.
  const ask3 = permissionAsk(BASE + 10);
  const store = createPermissionStore({ db: new DatabaseSync(':memory:'), now: () => BASE + 10 });
  store.create({ messageId: 'm9', permission: ask3.permission, nowMs: BASE + 10 });
  const projected = projectPermissionAsk(ask3, null, BASE + 10 + PERMISSION_TTL_MS);
  assert.equal(projected.status, 'skipped');
  assert.equal(projected.permission.unavailable, 'reissue_required');
});

test('R2 DEF-V4-001 approved job waiting in the FIFO beyond TTL reports queue expiry without running', async () => {
  const h = harness();
  const busy = () => h.started.length > h.finished.length;
  const q = createApprovalQueue(busy);
  h.setQueue(q);
  h.setSchedule(job => q.schedule(job));
  const ask1 = permissionAsk(BASE);
  const ask2 = permissionAsk(BASE);
  h.seed('m1', ask1); h.seed('m2', ask2);

  const r1 = await h.controller({ ...decisionBody('m1', ask1), acknowledge: true });
  assert.equal(r1.outcome, 'claimed');
  assert.equal(h.submissions.length, 1, 'first approved job starts immediately');
  const r2 = await h.controller({ ...decisionBody('m2', ask2), acknowledge: true });
  assert.equal(r2.accepted, true);
  assert.equal(r2.decision, 'allow');
  assert.equal(h.submissions.length, 1, 'second approved job is queued behind the active run');

  // The first run streams longer than the remaining authorization TTL.
  h.time.now = BASE + PERMISSION_TTL_MS + 1;
  h.completions[0]({ status: 'completed' });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  const second = h.permissions.get(ask2.permission.requestId);
  assert.equal(h.submissions.length, 1, 'approved second job never started (actual behavior)');
  assert.equal(h.started.length, 1);
  assert.equal(second.decision, 'allow');
  assert.equal(second.status, 'completed');
  assert.equal(second.outcome, 'queue_expired');
  const receipt = permissionReceipt(second, { kind: 'main', sessionId: 'main-1', askId: 'm2', requestId: second.requestId }, h.time.now);
  assert.equal(receipt.accepted, true);
  assert.equal(receipt.decision, 'allow');
  assert.equal(receipt.outcome, 'queue_expired');
  assert.equal(receipt.requestId, second.requestId);
  assert.equal(projectPermissionAsk(ask2, second, h.time.now).permission.outcome, 'queue_expired');
});

test('R2 expired pending ask cannot start a run through the controller', async () => {
  const h = harness();
  const ask = permissionAsk(BASE);
  h.seed('m1', ask);
  h.time.now = BASE + PERMISSION_TTL_MS + 5;
  await assert.rejects(() => h.controller(decisionBody('m1', ask)), /permission_expired|ask_state_changed/);
  assert.equal(h.submissions.length, 0);
  assert.equal(h.started.length, 0);
  assert.equal(h.permissions.get(ask.permission.requestId).decision, null);
});
