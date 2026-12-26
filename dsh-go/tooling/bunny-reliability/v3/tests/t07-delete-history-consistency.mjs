// SPDX-License-Identifier: AGPL-3.0-only
// T07 删除历史后的记忆一致性。
// 执行对象：移动端模块（真实产品函数）。
// 替身：node:sqlite 内存库；合成的用户消息行/派生回调。
// 真实产品函数：createContextStore.commitCompaction/invalidateHistory/getSummary/listNotes、
//   createChildSessions、createBunnyNotes.handle、createMaintenance.sweep/handle。
// 预期依据：官方删除/遗忘治理为 STATIC（docs 05 §M08：记忆 V2 forgetSession/resetScope、Bunny forgotten.md 墓碑）；
//   移动端以 invalidateHistory 作为派生上下文的删除钩子：generation 递增、清派生 summary/notes/checkpoint 与 child 表，
//   但保留用户独立维护的 bunny_mobile_notes；延迟到达的旧压缩不得回魂。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：删除历史后派生摘要/上下文笔记/子任务上下文与 checkpoint 被清除；旧 generation 的延迟提交返回 conflict；
//   独立 curated notes 未被误删；来源消息被删除后未采纳的候选不会再出现。
// 不能证明：移动端所有历史删除入口是否都调用了 invalidateHistory（需逐路径审计）；官方 Memory V2 运行时；
//   用户手写“忘掉 X”的按文本遗忘（移动端无此 API，见 M-G08）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createContextStore } from '../../../../runtime/minimax-bot-host/bunny-context-store.mjs';
import { createChildSessions } from '../../../../runtime/minimax-bot-host/bunny-child-sessions.mjs';
import { createBunnyNotes } from '../../../../runtime/minimax-bot-host/bunny-notes.mjs';
import { createMaintenance } from '../../../../runtime/minimax-bot-host/bunny-maintenance.mjs';

test('T07 history deletion clears derived context and child rows but preserves curated notes', () => {
  const db = new DatabaseSync(':memory:');
  const store = createContextStore({ db, now: () => 1000, createId: () => 'note_' + Math.random().toString(16).slice(2) });
  const notes = createBunnyNotes({ db, now: () => 1000 });
  let state = notes.handle({ op: 'toggle', enabled: true, version: 0 });
  state = notes.handle({ op: 'save', kind: 'memory', key: '职业', text: '我是一名审计工程师', version: state.version });
  const curatedBefore = notes.handle({ op: 'list' }).items;

  const first = store.commitCompaction({
    sessionId: 's1', expectedVersion: 0, expectedCutoffMsgId: null,
    cutoffMsgId: 'a1', cutoffTurnId: 't1', coveredTurns: ['u1'],
    summaryText: '## 目标与当前话题\n旧摘要内容', sourceFingerprint: 'f1',
    summaryModel: 'synthetic/main', summaryBudgetTokens: 512, nowMs: 2000,
    notes: [{ op: 'add', kind: 'constraint', text: '旧约束', sourceMsgIds: ['u1'] }],
  });
  assert.equal(first.status, 'committed');
  assert.equal(store.getSummary('s1').version, 1);
  assert.equal(store.listNotes('s1').length, 1);

  // A synchronous child context plus round journal exists for this owner.
  const scope = createChildSessions(db, () => 0);
  const child = scope('s1', 'proj-1', () => true);
  const recorded = child.record({ role: 'verifier', prompt: '核对来源', text: '已核对' });
  assert.match(recorded.task_id, /^[0-9a-f-]{36}$/);
  assert.equal(child.output({ task_id: recorded.task_id }).ok, true);
  assert.ok(db.prepare('SELECT count(*) AS n FROM bunny_child_context').get().n >= 1);

  store.invalidateHistory('s1', 0, true);
  assert.equal(store.generation('s1'), 1);
  assert.equal(store.getSummary('s1'), null);
  assert.deepEqual(store.listNotes('s1'), []);
  assert.equal(db.prepare('SELECT count(*) AS n FROM bunny_context_checkpoints WHERE session_id=?').get('s1').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM bunny_child_context WHERE owner=?').get('s1').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM bunny_child_rounds WHERE owner=?').get('s1').n, 0);

  // A delayed summary from before the deletion cannot commit into the new generation.
  const delayed = store.commitCompaction({
    sessionId: 's1', expectedGeneration: 0, expectedVersion: 0, expectedCutoffMsgId: null,
    cutoffMsgId: 'a2', cutoffTurnId: 't2', coveredTurns: ['u2'],
    summaryText: '## 目标与当前话题\n已删历史的旧摘要', sourceFingerprint: 'f2',
    summaryModel: 'synthetic/main', summaryBudgetTokens: 512, nowMs: 3000,
    notes: [{ op: 'add', kind: 'constraint', text: '不应复活', sourceMsgIds: ['u2'] }],
  });
  assert.deepEqual(delayed, { status: 'conflict' });
  assert.equal(store.getSummary('s1'), null);
  assert.deepEqual(store.listNotes('s1'), []);

  // Independently curated notes are not derived context and must survive.
  assert.deepEqual(notes.handle({ op: 'list' }).items, curatedBefore);
  assert.equal(notes.handle({ op: 'list' }).items[0].text, '我是一名审计工程师');
  db.close();
});

test('T07 candidate derived from a deleted message disappears instead of being adopted', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE local_runtime_message_rows (
    id INTEGER PRIMARY KEY, session_id TEXT, msg_id TEXT, role TEXT, data_json TEXT);
    CREATE TABLE preview_messages (id TEXT PRIMARY KEY, meta TEXT);`);
  const notes = createBunnyNotes({ db, now: () => 1000 });
  const maintenance = createMaintenance({
    db, session: 'main-1', notes, briefs: { tidy() {}, ranking: null }, now: () => 1000, busy: () => false,
  });
  notes.handle({ op: 'toggle', enabled: true, version: 0 });
  db.prepare('INSERT INTO local_runtime_message_rows VALUES (?,?,?,?,?)').run(
    1, 'main-1', 'm1', 'user', JSON.stringify({ bunnyTurn: 't1', msg_content: '我平时使用 VS Code' }));
  db.prepare('INSERT INTO preview_messages VALUES (?,?)').run('m1', '{}');
  maintenance.sweep();
  let view = maintenance.handle({ op: 'list' });
  assert.equal(view.candidates.length, 1);
  assert.match(view.candidates[0].text, /VS Code/);

  // Simulate deletion of the source chat message; derived candidate must not
  // remain adoptable from a vanished message.
  db.prepare('DELETE FROM local_runtime_message_rows WHERE msg_id=?').run('m1');
  view = maintenance.handle({ op: 'list' });
  assert.equal(view.candidates.length, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM bunny_candidates').get().n, 0);
  assert.equal(notes.handle({ op: 'list' }).items.length, 0);
  maintenance.close();
  db.close();
});
