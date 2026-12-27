// SPDX-License-Identifier: AGPL-3.0-only
// Stage 4 scenarios 6-10, 28 and 30: permission/approval lifecycle faults.
// Real product modules: bunny-permissions, bunny-preview send controller,
// approval queue, ask store (mirrored through helpers/world.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createLifecycleWorld, makePermissionAsk, MODEL, flush } from '../helpers/world.mjs';
import { createPermissionStore } from '../../../../tooling/android-node-probe/bunny-permissions.mjs';
import { permissionReceipt } from '../../../../tooling/android-node-probe/bunny-permissions.mjs';
import { PERMISSION_TTL_MS } from '../../../../tooling/android-node-probe/bunny-actions.mjs';
import { runFault } from '../helpers/faults.mjs';

const rid = n => 'perm_s4-0' + n + '-req';
const allowBody = (askId, ask, decision = 'allow') => ({
  text: decision === 'allow' ? '允许' : '拒绝',
  askId,
  permission: { schemaVersion: 1, requestId: ask.permission.requestId, decision,
    digest: ask.permission.digest, targetVersion: ask.permission.targetVersion },
  acknowledge: true,
});
const seedAsk = (w, askId, requestId, extra = {}) => {
  const ask = makePermissionAsk(w.time.now(), { requestId, ...extra });
  w.seedPermission(askId, ask);
  return ask;
};
const settle = async (w, id, status = 'completed') => {
  for (let k = 0; k < 60; k++) {
    if (w.finished.some(f => f.id === id)) return;
    await flush();
  }
  const ok = await w.completeAndSettle(id, status);
  assert.equal(ok, true, 'run should settle');
};

test('S4-06 工具执行中取消：已允许的 claim 变为 needs_review，不会重复执行', async () => {
  await runFault(6, '工具执行中取消', 100, async i => {
    const db = new DatabaseSync(':memory:');
    const w = createLifecycleWorld({ db });
    const ask = seedAsk(w, 'm6-' + i, rid(6) + i);
    const res = await w.send(allowBody('m6-' + i, ask));
    assert.equal(res.ok, true, res.error);
    assert.equal(res.value.accepted, true);
    assert.equal(w.started.length, 1);
    const runId = res.value.id;
    w.complete(runId, i % 2 === 0 ? 'cancelled' : 'failed');
    await settle(w, runId, i % 2 === 0 ? 'cancelled' : 'failed');
    const rec = w.permissions.get(ask.permission.requestId);
    assert.equal(rec.status, 'completed');
    assert.equal(rec.decision, 'allow');
    assert.equal(rec.outcome, 'needs_review');
    assert.equal(rec.result, 'turn_interrupted');
    await flush();
    assert.equal(w.started.length, 1, '取消后不会自动重新执行');
    assert.equal(w.submissions.length, 1);
    // 同一审批再次提交被拒绝
    const again = await w.send(allowBody('m6-' + i, ask));
    assert.equal(again.ok, false);
    assert.match(again.error, /permission_closed|ask_closed|ask_state_changed/);
    db.close();
  });
});

test('S4-07 审批允许后进程退出：重启恢复把 claimed 标为 needs_review，不重放执行', async () => {
  await runFault(7, '审批允许后进程退出', 100, async i => {
    const db = new DatabaseSync(':memory:');
    const w = createLifecycleWorld({ db });
    const ask = seedAsk(w, 'm7-' + i, rid(7) + i);
    const claimed = w.permissions.claim({ requestId: ask.permission.requestId, messageId: 'm7-' + i,
      schemaVersion: 1, decision: 'allow', digest: ask.permission.digest, targetVersion: null,
      source: { kind: 'main', sessionId: 'main-1', runId: 'run-before-crash' }, nowMs: w.time.now() });
    assert.equal(claimed.status, 'claimed');
    // new store instance on the same DB = process restart
    const restarted = createPermissionStore({ db, now: () => w.time.now() });
    assert.equal(restarted.recoverInterrupted(w.time.now() + 5), 1);
    const rec = restarted.get(ask.permission.requestId);
    assert.equal(rec.status, 'completed');
    assert.equal(rec.decision, 'allow');
    assert.equal(rec.outcome, 'needs_review');
    assert.equal(rec.result, null, '进程重启恢复只记录 outcome，不写 reason');
    assert.equal(restarted.recoverInterrupted(w.time.now() + 6), 0, '再次恢复不产生额外变更');
    assert.throws(() => restarted.claim({ requestId: ask.permission.requestId, messageId: 'm7-' + i,
      schemaVersion: 1, decision: 'allow', digest: ask.permission.digest, targetVersion: null,
      source: { kind: 'main', sessionId: 'main-1', runId: 'run-again' }, nowMs: w.time.now() + 7 }), /permission_closed/);
    assert.equal(restarted.finish(ask.permission.requestId, 'executed', null, w.time.now() + 8), false);
    assert.equal(restarted.markUncertain(ask.permission.requestId, w.time.now() + 9), false);
    const receipt = permissionReceipt(rec, { kind: 'main', sessionId: 'main-1', askId: 'm7-' + i, requestId: rec.requestId }, w.time.now() + 10);
    assert.equal(receipt.accepted, true);
    assert.equal(receipt.decision, 'allow');
    assert.equal(receipt.outcome, 'needs_review');
    assert.equal(w.started.length, 0, '恢复过程不会自动重启旧轮');
    assert.equal(w.submissions.length, 0);
    db.close();
  });
});

test('S4-08 审批排队过期：排队超过批准期限的审批以 queue_expired 取消，未过期者继续', async () => {
  await runFault(8, '审批排队过期', 100, async i => {
    const db = new DatabaseSync(':memory:');
    const w = createLifecycleWorld({ db });
    const askA = seedAsk(w, 'm8a-' + i, rid(8) + 'a' + i);
    const resA = await w.send(allowBody('m8a-' + i, askA));
    assert.equal(resA.ok, true, resA.error);
    assert.equal(w.started.length, 1);
    const askB = seedAsk(w, 'm8b-' + i, rid(8) + 'b' + i);
    const askC = seedAsk(w, 'm8c-' + i, rid(8) + 'c' + i);
    const resB = await w.send(allowBody('m8b-' + i, askB));
    const resC = await w.send(allowBody('m8c-' + i, askC));
    assert.equal(resB.ok, true, resB.error);
    assert.equal(resC.ok, true, resC.error);
    assert.equal(w.started.length, 1, '主聊占用期间审批排队等待');
    assert.equal(w.permissions.get(askB.permission.requestId).status, 'claimed');
    // 经过 30s 后提交的 D 仍未过期：B/C 到期于 t+60s，D 到期于 t+90s
    w.advance(30000);
    const askD = seedAsk(w, 'm8d-' + i, rid(8) + 'd' + i);
    const resD = await w.send(allowBody('m8d-' + i, askD));
    assert.equal(resD.ok, true, resD.error);
    w.advance(31000);
    // 完成 A → 队列推进：B、C 过期取消，D 开始
    await settle(w, resA.value.id, 'completed');
    assert.equal(w.permissions.get(askB.permission.requestId).outcome, 'queue_expired');
    assert.equal(w.permissions.get(askC.permission.requestId).outcome, 'queue_expired');
    assert.equal(w.permissions.get(askB.permission.requestId).status, 'completed');
    const recD = w.permissions.get(askD.permission.requestId);
    assert.equal(recD.status, 'claimed', '未过期的 D 正常开始');
    assert.equal(w.started.length, 2);
    assert.equal(w.started[1].id, resD.value.id);
    assert.equal(w.submissions.length, 2, '过期审批从未启动执行');
    assert.equal(w.submissions.some(s => s.text === '允许' && s.id === resB.value.id), false);
    db.close();
  });
});

test('S4-09 审批重复提交：并发与顺序重复提交只接受一次（1000 次竞争）', async () => {
  await runFault(9, '审批重复提交', 1000, async i => {
    const db = new DatabaseSync(':memory:');
    const w = createLifecycleWorld({ db });
    const ask = seedAsk(w, 'm9-' + i, rid(9) + i);
    const decisionA = i % 2 === 0 ? 'allow' : 'allow';
    const decisionB = i % 2 === 0 ? 'allow' : 'deny';
    const [a, b] = await Promise.all([
      w.send(allowBody('m9-' + i, ask, decisionA)),
      w.send(allowBody('m9-' + i, ask, decisionB)),
    ]);
    const accepted = [a, b].filter(x => x.ok);
    assert.equal(accepted.length, 1, '并发提交只接受一次');
    const rejected = [a, b].find(x => !x.ok);
    assert.match(rejected.error, /ask_busy|permission_closed|ask_closed|ask_state_changed|permission_missing/);
    const rec = w.permissions.get(ask.permission.requestId);
    assert.ok(['claimed', 'completed'].includes(rec.status));
    assert.equal(rec.decision, decisionA === 'allow' && accepted[0] === a ? 'allow' : decisionB);
    assert.equal(w.started.length, 1);
    assert.equal(w.submissions.length, 1);
    // 顺序重复提交（审批已应答/已认领）
    const again = await w.send(allowBody('m9-' + i, ask, 'allow'));
    assert.equal(again.ok, false, '顺序重复提交也被拒绝');
    assert.match(again.error, /permission_closed|ask_closed|ask_state_changed|ask_busy/);
    assert.equal(w.started.length, 1);
    db.close();
  });
});

test('S4-10 审批迟到：超过 TTL 的审批被拒绝并标记 expired，不产生执行', async () => {
  await runFault(10, '审批迟到', 100, async i => {
    const db = new DatabaseSync(':memory:');
    const w = createLifecycleWorld({ db });
    const ask = seedAsk(w, 'm10-' + i, rid(10) + i);
    w.advance(PERMISSION_TTL_MS + 1 + (i % 17));
    const late = await w.send(allowBody('m10-' + i, ask));
    assert.equal(late.ok, false);
    assert.equal(late.error, 'permission_expired');
    assert.equal(w.permissions.get(ask.permission.requestId).status, 'pending');
    assert.throws(() => w.permissions.claim({ requestId: ask.permission.requestId, messageId: 'm10-' + i,
      schemaVersion: 1, decision: 'allow', digest: ask.permission.digest, targetVersion: null,
      source: { kind: 'main', sessionId: 'main-1' }, nowMs: w.time.now() }), /permission_expired/);
    const rec = w.permissions.get(ask.permission.requestId);
    assert.equal(rec.status, 'completed');
    assert.equal(rec.outcome, 'expired');
    const resend = await w.send(allowBody('m10-' + i, ask));
    assert.equal(resend.ok, false);
    assert.match(resend.error, /permission_expired|permission_closed|ask_closed/);
    assert.equal(w.started.length, 0);
    assert.equal(w.submissions.length, 0);
    db.close();
  });
});

test('S4-28 权限模式变化与停止：按轮捕获模式，旧 epoch 的审批在认领前失效，排队审批被取消', async () => {
  await runFault(28, '权限模式变化', 100, async i => {
    const variant = i % 3;
    if (variant === 0) {
      const db = new DatabaseSync(':memory:');
      const w = createLifecycleWorld({ db });
      w.setMode('bypassPermissions');
      const askA = seedAsk(w, 'm28a-' + i, rid(28) + 'a' + i);
      const resA = await w.send(allowBody('m28a-' + i, askA));
      assert.equal(resA.ok, true, resA.error);
      await settle(w, resA.value.id, 'completed');
      w.setMode('default');
      const askB = seedAsk(w, 'm28b-' + i, rid(28) + 'b' + i);
      const resB = await w.send(allowBody('m28b-' + i, askB));
      assert.equal(resB.ok, true, resB.error);
      assert.equal(w.started.length, 2);
      assert.equal(w.started[0].permissionMode, 'bypassPermissions');
      assert.equal(w.started[1].permissionMode, 'default');
      db.close();
      return;
    }
    if (variant === 1) {
      // 方案切换（approval epoch）发生在审批认领前：旧 epoch 提交必须失败且不落 claim
      const db = new DatabaseSync(':memory:');
      const epoch = { value: 0 };
      let release; const gate = new Promise(resolve => { release = resolve; });
      const w = createLifecycleWorld({ db, approvalEpoch: () => epoch.value,
        selection: async role => { if (role === 'assistant') { await gate; return MODEL; } return null; } });
      const ask = seedAsk(w, 'm28e-' + i, rid(28) + 'e' + i);
      const pending = w.send(allowBody('m28e-' + i, ask));
      await flush(); await flush();
      epoch.value++;
      release();
      const stale = await pending;
      assert.equal(stale.ok, false);
      assert.equal(stale.error, 'permission_closed');
      assert.equal(w.permissions.get(ask.permission.requestId).status, 'pending', '旧 epoch 不产生持久 claim');
      assert.equal(w.started.length, 0);
      const fresh = await w.send(allowBody('m28e-' + i, ask));
      assert.equal(fresh.ok, true, fresh.error);
      assert.equal(w.permissions.get(ask.permission.requestId).status, 'claimed');
      assert.equal(w.started.length, 1);
      db.close();
      return;
    }
    // 停止当前轮：正在执行的 allow 标 needs_review，排队审批 queue_cancelled，不启动
    const db = new DatabaseSync(':memory:');
    const w = createLifecycleWorld({ db });
    const askA = seedAsk(w, 'm28s-a' + i, rid(28) + 'sa' + i);
    const resA = await w.send(allowBody('m28s-a' + i, askA));
    assert.equal(resA.ok, true, resA.error);
    const askB = seedAsk(w, 'm28s-b' + i, rid(28) + 'sb' + i);
    const resB = await w.send(allowBody('m28s-b' + i, askB));
    assert.equal(resB.ok, true, resB.error);
    await settle(w, resA.value.id, 'stopped');
    assert.equal(w.permissions.get(askA.permission.requestId).outcome, 'needs_review');
    assert.equal(w.permissions.get(askB.permission.requestId).outcome, 'queue_cancelled');
    assert.equal(w.permissions.get(askB.permission.requestId).status, 'completed');
    assert.equal(w.started.length, 1);
    assert.equal(w.submissions.length, 1, '停止后排队审批不会启动');
    db.close();
  });
});

test('S4-30 同任务多次恢复：重复/并发恢复只生效一次，不重放、版本互斥', async () => {
  await runFault(30, '同任务多次恢复', 1000, async i => {
    const db = new DatabaseSync(':memory:');
    const w = createLifecycleWorld({ db });
    const ask = seedAsk(w, 'm30-' + i, rid(30) + i);
    w.permissions.claim({ requestId: ask.permission.requestId, messageId: 'm30-' + i, schemaVersion: 1,
      decision: 'allow', digest: ask.permission.digest, targetVersion: null,
      source: { kind: 'main', sessionId: 'main-1', runId: 'run-30' }, nowMs: w.time.now() });
    const restartedA = createPermissionStore({ db, now: () => w.time.now() });
    const restartedB = createPermissionStore({ db, now: () => w.time.now() });
    const [n1, n2] = await Promise.all([
      Promise.resolve().then(() => restartedA.recoverInterrupted(w.time.now() + 1)),
      Promise.resolve().then(() => restartedB.recoverInterrupted(w.time.now() + 2)),
    ]);
    assert.equal(n1 + n2, 1, '并发恢复只有一个实例生效');
    for (let k = 0; k < 4; k++) assert.equal(restartedA.recoverInterrupted(w.time.now() + 10 + k), 0);
    const rec = restartedA.get(ask.permission.requestId);
    assert.equal(rec.status, 'completed');
    assert.equal(rec.outcome, 'needs_review');
    assert.throws(() => w.permissions.claim({ requestId: ask.permission.requestId, messageId: 'm30-' + i,
      schemaVersion: 1, decision: 'allow', digest: ask.permission.digest, targetVersion: null,
      source: { kind: 'main', sessionId: 'main-1', runId: 'run-30b' }, nowMs: w.time.now() + 20 }), /permission_closed/);
    db.close();
  });
});
