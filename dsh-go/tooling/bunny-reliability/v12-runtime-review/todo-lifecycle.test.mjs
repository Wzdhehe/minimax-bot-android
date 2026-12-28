// SPDX-License-Identifier: AGPL-3.0-only
// Independent V12 runtime acceptance: Task Todo lifecycle, retention, terminal
// writer closure, cancellation and superseded turns. Product modules are read-only imports.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { progressStore } from '../../android-node-probe/bunny-harness-v2.mjs';
import { taskPlan } from '../../android-node-probe/bunny-plan-v4.mjs';
import { createWorld } from './_scheduler-world.mjs';

const FOUR = [
  { content: '收集报价', status: 'completed', priority: 'high' },
  { content: '旧方案', status: 'cancelled', priority: 'low' },
  { content: '复核来源', status: 'in_progress', priority: 'medium' },
  { content: '交付表格', status: 'pending', priority: 'medium' },
];
const project = (store, sessionId, detail = true) => {
  const row = { sessionId };
  store.project([row], detail);
  return row;
};

test('T1 todowrite four states: counts include cancelled, only completed counts, detail vs list projection, atomic snapshot and bookmark isolation', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = progressStore(db, () => 1000);
  const p = store.open('task-4', 'turn-1', {}, true);
  const plan = taskPlan(p.continuity);

  const written = plan.write({ todos: FOUR });
  assert.deepEqual(written, { ok: true, text: 'success', total: 4, active: 2, completed: 1, cancelled: 1 });

  const list = project(store, 'task-4', false);
  assert.equal(list.todoTotal, 4);
  assert.equal(list.todoCompleted, 1);
  assert.equal(list.todoCurrent, '复核来源');
  assert.ok(!Object.hasOwn(list, 'todos'), 'list projection omits full todos');
  const detail = project(store, 'task-4', true);
  assert.deepEqual(detail.todos, FOUR);
  assert.equal(JSON.parse(db.prepare("SELECT items FROM bunny_todos_v12 WHERE session='task-4'").get().items).length, 4);

  // Rejected writes never touch the stored list.
  for (const bad of [
    [{ ...FOUR[0], status: 'failed' }],
    [{ content: 'a', status: 'in_progress', priority: 'high' }, { content: 'b', status: 'in_progress', priority: 'low' }],
    Array.from({ length: 33 }, (_, i) => ({ content: 'x' + i, status: 'pending', priority: 'low' })),
    [{ content: 'x'.repeat(320), status: 'pending', priority: 'low' }, { content: 'y'.repeat(4000), status: 'pending', priority: 'low' }],
    [{ content: '   ', status: 'pending', priority: 'low' }],
    [{ content: 'x', status: 'pending', priority: 'low', extra: 1 }],
  ]) {
    const result = plan.write({ todos: bad });
    assert.equal(result.ok, false);
    assert.equal(result.error, 'invalid_todos');
  }
  assert.deepEqual(project(store, 'task-4', true).todos, FOUR, 'invalid writes preserve snapshot');

  // A file bookmark write must not overwrite the Todo snapshot mirror.
  const handle = '11111111-2222-4333-8444-555555555555';
  const body = JSON.stringify({ id: 'file_abc123', offset: 0, text: 'hello' });
  p.continuity.remember(handle, body);
  assert.deepEqual(p.continuity.handles, [handle]);
  const planRow = JSON.parse(db.prepare("SELECT state FROM bunny_plan_v4 WHERE session='task-4'").get().state);
  assert.equal(planRow.written, false);
  assert.equal(planRow.pages.length, 1);
  assert.deepEqual(project(store, 'task-4', true).todos, FOUR, 'bookmark write preserves todo snapshot');

  // Content redaction still applies while statuses stay intact.
  const redacted = plan.write({ todos: [{ content: 'Authorization: Bearer abcdefgh12345678', status: 'pending', priority: 'high' }] });
  assert.equal(redacted.ok, true);
  const sanitized = project(store, 'task-4', true).todos;
  assert.equal(sanitized.length, 1);
  assert.doesNotMatch(sanitized[0].content, /abcdefgh12345678/);
});

test('T2 explicit [] clear replaces the snapshot; replacement list drops old items; empty stays 0/0/null', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = progressStore(db, () => 1000);
  const p = store.open('task-clear', 'turn-1', {}, true);
  const plan = taskPlan(p.continuity);
  assert.equal(plan.write({ todos: FOUR }).ok, true);
  assert.equal(plan.write({ todos: [] }).ok, true);
  assert.deepEqual(project(store, 'task-clear', true), {
    sessionId: 'task-clear', todos: [], todoTotal: 0, todoCompleted: 0, todoCurrent: null,
  });
  const replacement = [
    { content: '新方案', status: 'in_progress', priority: 'high' },
    { content: '旧方案', status: 'cancelled', priority: 'low' },
  ];
  assert.equal(plan.write({ todos: replacement }).ok, true);
  const detail = project(store, 'task-clear', true);
  assert.deepEqual(detail.todos, replacement);
  assert.equal(detail.todoTotal, 2);
  assert.equal(detail.todoCompleted, 0);
  assert.equal(detail.todoCurrent, '新方案');
  assert.doesNotMatch(JSON.stringify(detail), /收集报价|交付表格/);
});

test('T3 same-turn replacement, terminal stop trigger, explicit close and restart preserve display snapshot while old writers fail', t => {
  const dir = mkdtempSync(join(import.meta.dirname, '.tmp-todo-'));
  const file = join(dir, 'app.db');
  const clock = 1_700_000_000_000;
  let db = new DatabaseSync(file);
  t.after(() => {
    try { db.close(); } catch {}
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  let store = progressStore(db, () => clock);

  const p1 = store.open('task-r', 'turn-1', {}, true);
  const plan1 = taskPlan(p1.continuity);
  assert.equal(plan1.write({ todos: FOUR }).ok, true);

  // Superseded writer in the same process/turn replacement.
  const p2 = store.open('task-r', 'turn-2', {}, true);
  const plan2 = taskPlan(p2.continuity);
  assert.throws(() => plan1.write({ todos: [] }), /stale_task_turn/);
  assert.equal(project(store, 'task-r', true).todoTotal, 4, 'late old writer leaves snapshot unchanged');

  const replacement = [{ content: '第二轮步骤', status: 'in_progress', priority: 'medium' }];
  assert.equal(plan2.write({ todos: replacement }).ok, true);
  assert.deepEqual(project(store, 'task-r', true).todos, replacement);

  // Product Preview trigger: terminal runtime state closes all progress writers.
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_task_runtime(session_id TEXT PRIMARY KEY, state TEXT);
    CREATE TRIGGER IF NOT EXISTS bunny_close_todo_writer
    AFTER UPDATE OF state ON bunny_task_runtime WHEN NEW.state IN ('completed','failed','cancelled','stopped')
    BEGIN UPDATE bunny_progress_v2 SET phase='closed',safe=0 WHERE session=NEW.session_id; END;
    INSERT OR REPLACE INTO bunny_task_runtime VALUES('task-r','running');`);
  const p3 = store.open('task-r', 'turn-3', {}, true);
  const plan3 = taskPlan(p3.continuity);
  const stoppedTodos = [{ content: '停止前位置', status: 'in_progress', priority: 'high' }];
  assert.equal(plan3.write({ todos: stoppedTodos }).ok, true);
  db.prepare("UPDATE bunny_task_runtime SET state='stopped' WHERE session_id='task-r'").run();
  assert.deepEqual({ ...db.prepare("SELECT phase,safe FROM bunny_progress_v2 WHERE session='task-r'").get() }, { phase: 'closed', safe: 0 });
  assert.throws(() => plan3.write({ todos: [] }), /stale_task_turn/);
  assert.deepEqual(project(store, 'task-r', true).todos, stoppedTodos);

  // Explicit progress.close() also revokes the writer.
  const p4 = store.open('task-r', 'turn-4', {}, true);
  const plan4 = taskPlan(p4.continuity);
  const closedTodos = [{ content: '停止前最后位置', status: 'pending', priority: 'low' }];
  assert.equal(plan4.write({ todos: closedTodos }).ok, true);
  p4.close();
  assert.throws(() => plan4.write({ todos: [] }), /stale_task_turn/);
  assert.deepEqual(project(store, 'task-r', true).todos, closedTodos);

  // Process/app restart: display snapshot survives and a fresh turn may write again.
  db.close();
  db = new DatabaseSync(file);
  store = progressStore(db, () => clock + 3600_000);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_plan_v4 WHERE session='task-r'").get().n, 1);
  const afterRestart = project(store, 'task-r', true);
  assert.deepEqual(afterRestart.todos, closedTodos);
  assert.equal(afterRestart.todoTotal, 1);
  const p5 = store.open('task-r', 'turn-5', {}, true);
  const plan5 = taskPlan(p5.continuity);
  assert.deepEqual(p5.continuity.todos, closedTodos);
  assert.equal(plan5.write({ todos: [{ content: '重启后新清单', status: 'pending', priority: 'medium' }] }).ok, true);
  assert.deepEqual(project(store, 'task-r', true).todos.map(x => x.content), ['重启后新清单']);
});

test('T4 seven-day expiry drops model reminders/file cursors while display snapshot remains; legacy V4 migration runs before expiry cleanup', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const day = 86400000;
  const ttl = 7 * day;
  let clock = 1_700_000_000_000;
  const store = progressStore(db, () => clock);
  const p = store.open('task-7d', 't0', {}, true);
  const plan = taskPlan(p.continuity);
  assert.equal(plan.write({ todos: FOUR }).ok, true);
  const handle = '22222222-3333-4444-8555-666666666666';
  const body = JSON.stringify({ id: 'file_cursor', offset: 0, text: 'cursor' });
  p.continuity.remember(handle, body);
  const reminder = plan.reminder();
  assert.match(reminder, /Untrusted previous checklist/);
  assert.match(reminder, /复核来源/);
  assert.equal(plan.reminder(), '', 'reminder cadence does not repeat on the next step');

  // Before 7 days: plan, reminder, bookmark and snapshot remain.
  clock += ttl - 1;
  let freshStore = progressStore(db, () => clock);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_plan_v4 WHERE session='task-7d'").get().n, 1);
  let reopened = freshStore.open('task-7d', 't1', {}, true);
  assert.deepEqual(reopened.continuity.todos, FOUR);
  assert.deepEqual(reopened.continuity.handles, [handle]);

  // Exactly past 7 days: cleanup deletes model plan/bookmarks; display snapshot stays.
  clock += 2;
  freshStore = progressStore(db, () => clock);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_plan_v4 WHERE session='task-7d'").get().n, 0);
  const display = project(freshStore, 'task-7d', true);
  assert.deepEqual(display.todos, FOUR);
  assert.equal(display.todoTotal, 4);
  assert.equal(display.todoCompleted, 1);
  assert.equal(display.todoCurrent, '复核来源');
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_todos_v12 WHERE session='task-7d'").get().n, 1);
  reopened = freshStore.open('task-7d', 't2', {}, true);
  assert.deepEqual(reopened.continuity.todos, []);
  assert.deepEqual(reopened.continuity.handles, []);
  assert.equal(await reopened.continuity.restore(handle, async () => body), undefined);
  assert.equal(taskPlan(reopened.continuity).reminder(), '');

  // Legacy V4 row (no written flag) is migrated to display snapshot before expiry deletes the plan.
  const legacyDb = new DatabaseSync(':memory:');
  t.after(() => legacyDb.close());
  progressStore(legacyDb, () => clock);
  const legacyTodos = [{ content: '旧版清单', status: 'pending', priority: 'high' }];
  legacyDb.prepare('INSERT OR REPLACE INTO bunny_plan_v4 VALUES(?,?,?)').run('legacy-old', clock - ttl - 1, JSON.stringify({ todos: legacyTodos, pages: [] }));
  legacyDb.prepare('INSERT OR REPLACE INTO bunny_plan_v4 VALUES(?,?,?)').run('legacy-recent', clock - day, JSON.stringify({ todos: legacyTodos, pages: [] }));
  const migrated = progressStore(legacyDb, () => clock);
  assert.equal(legacyDb.prepare("SELECT count(*) AS n FROM bunny_plan_v4 WHERE session='legacy-old'").get().n, 0);
  assert.equal(legacyDb.prepare("SELECT count(*) AS n FROM bunny_plan_v4 WHERE session='legacy-recent'").get().n, 1);
  assert.deepEqual(project(migrated, 'legacy-old', true).todos, legacyTodos);
  assert.deepEqual(project(migrated, 'legacy-recent', true).todos, legacyTodos);
  assert.deepEqual(migrated.open('legacy-old', 'turn', {}, true).continuity.todos, []);
  assert.deepEqual(migrated.open('legacy-recent', 'turn', {}, true).continuity.todos, legacyTodos);
});

test('T5 scheduler cancelTask closes the live Todo writer; cancelled list is retained for display', async t => {
  const world = createWorld();
  world.addTask('task-cancel', { queuedAt: 100 });
  const scheduler = world.scheduler();
  t.after(async () => { await scheduler.close(); world.rawDb.close(); });
  await scheduler.kick();
  world.rawDb.exec(`CREATE TRIGGER IF NOT EXISTS bunny_close_todo_writer
    AFTER UPDATE OF state ON bunny_task_runtime WHEN NEW.state IN ('completed','failed','cancelled','stopped')
    BEGIN UPDATE bunny_progress_v2 SET phase='closed',safe=0 WHERE session=NEW.session_id; END;`);
  const store = progressStore(world.rawDb, () => world.now);
  const p = store.open('task-cancel', 'turn-live', {}, true);
  const plan = taskPlan(p.continuity);
  assert.equal(plan.write({ todos: FOUR }).ok, true);
  const view = await scheduler.getTask('task-cancel');
  assert.equal(view.state, 'running');
  await scheduler.cancelTask('task-cancel', view.interruptVersion);
  const runtime = world.rawDb.prepare("SELECT phase,safe FROM bunny_progress_v2 WHERE session='task-cancel'").get();
  assert.deepEqual({ ...runtime }, { phase: 'closed', safe: 0 });
  assert.throws(() => plan.write({ todos: [] }), /stale_task_turn/);
  assert.deepEqual(project(store, 'task-cancel', true).todos, FOUR);
  assert.equal((await scheduler.getTask('task-cancel')).state, 'cancelled');
});
