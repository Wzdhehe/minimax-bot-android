// SPDX-License-Identifier: AGPL-3.0-only
// Independent V12 runtime acceptance: 1000-task query counts and projection
// shape. Uses in-memory SQLite with a statement-counting adapter; no real
// Android device, HTTP or Flutter timings are represented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { progressStore } from '../../android-node-probe/bunny-harness-v2.mjs';
import { taskPlan } from '../../android-node-probe/bunny-plan-v4.mjs';
import { taskOrigins } from '../../android-node-probe/bunny-workbench-v12.mjs';
import { createDeliverableStore } from '../../android-node-probe/bunny-files.mjs';
import { createBunnyTaskEventStore, createBunnyTaskQuery } from '../../../runtime/minimax-bot-host/bunny-task-events.mjs';
import { historyDirectory } from '../../../runtime/minimax-bot-host/bunny-history-directory.mjs';
import { createBunnyTaskScheduler } from '../../../runtime/minimax-bot-host/bunny-task-scheduler.mjs';

const TODOS = [
  { content: '收集报价', status: 'completed', priority: 'high' },
  { content: '旧方案', status: 'cancelled', priority: 'low' },
  { content: '复核来源', status: 'in_progress', priority: 'medium' },
  { content: '交付表格', status: 'pending', priority: 'medium' },
];

function makeCounted(db) {
  const reads = [], writes = [];
  const rawDb = {
    exec: sql => db.exec(sql),
    transaction: fn => fn,
    prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        all(...args) { reads.push(sql); return stmt.all(...args); },
        get(...args) { reads.push(sql); return stmt.get(...args); },
        iterate(...args) { reads.push(sql); return stmt.iterate(...args); },
        run(...args) { writes.push(sql); return stmt.run(...args); },
      };
    },
  };
  return { rawDb, reads, writes, reset() { reads.length = 0; writes.length = 0; } };
}

function seedWorld(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, msg_id TEXT, role TEXT, data_json TEXT, created_at_ms INTEGER);
    CREATE TABLE bunny_assignment_creates(caller_session_id TEXT, request_id TEXT, session_id TEXT, state TEXT);
  `);
  db.prepare('INSERT INTO local_runtime_message_rows(session_id,msg_id,role,data_json,created_at_ms) VALUES(?,?,?,?,?)')
    .run('main', 'u', 'user', JSON.stringify({ role: 'user', msg_id: 'u', msg_content: '来源 U', bunnyTurn: 'u', bunnySpace: null }), 1);
  db.prepare('INSERT INTO local_runtime_message_rows(session_id,msg_id,role,data_json,created_at_ms) VALUES(?,?,?,?,?)')
    .run('main', 'v', 'user', JSON.stringify({ role: 'user', msg_id: 'v', msg_content: '来源 V', bunnyTurn: 'v', bunnySpace: null }), 2);
  const counted = makeCounted(db);
  const origins = taskOrigins(counted.rawDb, 'main');
  const progress = progressStore(counted.rawDb, () => 1000);
  const events = createBunnyTaskEventStore({ rawDb: counted.rawDb });
  const files = createDeliverableStore({ db: counted.rawDb });
  const rows = Array.from({ length: 1000 }, (_, i) => ({
    sessionId: 's' + i,
    state: ['cancelled', 'stopped', 'failed', 'running'][i % 4],
    updatedAtMs: 1001 - i,
    worklineId: i % 3 === 0 ? 'internal' : undefined,
  }));
  for (const [i, row] of rows.entries()) {
    const origin = i % 2 === 0 ? 'u' : 'v';
    origins.remember({ id: 'run-' + i, userId: origin });
    origins.bind({ id: 'run-' + i }, 'req-' + i);
    db.prepare('INSERT INTO bunny_assignment_creates VALUES(?,?,?,?)').run('main', 'req-' + i, row.sessionId, 'complete');
    const p = progress.open(row.sessionId, 'turn-' + i, {}, true);
    assert.equal(taskPlan(p.continuity).write({ todos: TODOS }).ok, true);
    p.close();
    events.append(row.sessionId, { type: 'message.user', dedupeKey: 'message:m' + i, payload: { messageId: 'm' + i, text: 'test' } });
  }
  db.exec("INSERT INTO preview_files(id,name,folder,mime,size,created_at,updated_at,source,content) VALUES('f','demo.txt','','text/plain',6,1,1,'task:s0','SECRET')");
  counted.reset();
  return { db, rows, counted, origins, progress, events, files };
}

test('Q1 1000-task workbench projection uses a constant number of SQL reads with no writes and leaks no file content', async t => {
  const { db, rows, counted, progress, origins, events, files } = seedWorld(t);
  const query = createBunnyTaskQuery({
    tasks: { listTasks: async () => rows, getTask: async id => rows.find(r => r.sessionId === id) },
    events, mainSessionId: 'main',
    projectWorkbench(summaries, detail) { progress.project(summaries, detail); origins.project(summaries, detail); },
  });
  counted.reset();
  const start = performance.now();
  const page = await query.listTasks({}, all => all);
  files.projectTaskFiles(page);
  const elapsed = performance.now() - start;
  t.diagnostic('Q1 1000 projection + files: ' + elapsed.toFixed(2) + ' ms, SQL reads ' + counted.reads.length + ', writes ' + counted.writes.length);
  assert.equal(page.length, 1000);
  assert.ok(counted.reads.length <= 5, 'projection reads must be constant and batched, got ' + counted.reads.length);
  assert.equal(counted.writes.length, 0);
  for (const [i, row] of page.entries()) {
    assert.equal(row.originMessageId, i % 2 === 0 ? 'u' : 'v');
    assert.equal(row.todoTotal, 4);
    assert.equal(row.todoCompleted, 1);
    assert.equal(row.todoCurrent, '复核来源');
    assert.equal(row.latestSeq, 1);
    assert.equal(row.files.length, row.sessionId === 's0' ? 1 : 0);
    assert.ok(!Object.hasOwn(row, 'todos'));
  }
  assert.deepEqual(Object.keys(page.find(x => x.sessionId === 's0').files[0]).sort(), ['id', 'mime', 'name', 'size', 'updatedAt']);
  assert.equal(page.find(x => x.sessionId === 's0').files[0].name, 'demo.txt');
  assert.doesNotMatch(JSON.stringify(page), /SECRET/);

  counted.reset();
  const detail = await query.getTask({ sessionId: 's999' });
  t.diagnostic('Q1 detail getTask reads ' + counted.reads.length + ', writes ' + counted.writes.length);
  assert.ok(counted.reads.length <= 4);
  assert.equal(counted.writes.length, 0);
  assert.equal(detail.task.sessionId, 's999');
  assert.equal(detail.task.todoTotal, 4);
  assert.deepEqual(detail.task.todos, TODOS);
  assert.equal(detail.task.state, 'running');
  assert.equal(detail.task.originMessageId, 'v');
  assert.match(detail.task.originHistoryId, /^2\.[0-9a-f]{24}$/);
  await assert.rejects(query.getTask({ sessionId: 'missing' }), /not_found/);
});

test('Q2 origin reverse query over 1000 tasks filters in memory with constant reads and 100-row paging', async t => {
  const { db, rows, counted, progress, origins, events, files } = seedWorld(t);
  const query = createBunnyTaskQuery({
    tasks: { listTasks: async () => rows, getTask: async id => rows.find(r => r.sessionId === id) },
    events, mainSessionId: 'main',
    projectWorkbench(summaries, detail) { progress.project(summaries, detail); origins.project(summaries, detail); },
  });
  const directory = historyDirectory(counted.rawDb, () => 2000);
  const lookup = async (originMessageId, offset) => {
    counted.reset();
    const start = performance.now();
    const result = await query.listTasks({}, all => {
      const matches = all.filter(t => t.originMessageId === originMessageId);
      const page = matches.slice(offset, offset + 100);
      directory.titles(page);
      files.projectTaskFiles(page);
      return { mainTaskCount: all.length, tasks: page, total: matches.length, hasMore: offset + page.length < matches.length };
    });
    return { result, ms: performance.now() - start, reads: counted.reads.length, writes: counted.writes.length };
  };
  const first = await lookup('u', 0);
  t.diagnostic('Q2 origin=u offset=0: ' + first.ms.toFixed(2) + ' ms, SQL reads ' + first.reads + ', writes ' + first.writes);
  assert.equal(first.result.mainTaskCount, 1000);
  assert.equal(first.result.total, 500);
  assert.equal(first.result.tasks.length, 100);
  assert.equal(first.result.hasMore, true);
  assert.ok(first.result.tasks.every(x => x.originMessageId === 'u'));
  assert.ok(first.reads <= 6, 'origin page must not read per matched task, got ' + first.reads);
  assert.equal(first.writes, 0);
  assert.doesNotMatch(JSON.stringify(first.result), /SECRET|来源 U|来源 V/);

  const last = await lookup('u', 400);
  assert.equal(last.result.tasks.length, 100);
  assert.equal(last.result.hasMore, false);
  assert.ok(last.reads <= 6, 'last page read count stays constant');
  const missing = await lookup('deleted-origin', 0);
  assert.equal(missing.result.total, 0);
  assert.equal(missing.result.tasks.length, 0);
  assert.equal(missing.result.hasMore, false);
  assert.ok(missing.reads <= 6);
});

test('Q3 1000-row scheduler cold seed writes once and warm list keeps constant reads without mutation', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const counted = makeCounted(db);
  const unused = () => assert.fail('list must not start or mutate a worker');
  const seedStates = ['completed', 'cancelled', 'taken_over', undefined];
  const views = Array.from({ length: 1000 }, (_, i) => ({
    sessionId: 's' + i,
    title: '任务 ' + i,
    assignment: { completion: seedStates[i % 4] ? { state: seedStates[i % 4] } : undefined, pendingStart: i === 3 },
  }));
  const scheduler = createBunnyTaskScheduler({
    mainSessionId: 'root', rawDb: counted.rawDb,
    tasks: { getTask: unused, listTasks: async ({ callerSessionId }) => { assert.equal(callerSessionId, 'root'); return views; } },
    repo: { clearPendingStart: unused, close: unused },
    ingress: { submit: unused, abort: unused, cancelQueued: unused },
    executor: { stage: unused }, resolveModel: unused, now: () => 1000,
  });
  for (const cold of [true, false]) {
    counted.reset();
    const start = performance.now();
    const rows = await scheduler.listTasks();
    t.diagnostic('Q3 scheduler ' + (cold ? 'cold' : 'warm') + ': ' + (performance.now() - start).toFixed(2) + ' ms, reads ' + counted.reads.length + ', writes ' + counted.writes.length);
    assert.equal(rows.length, 1000);
    assert.deepEqual(rows.slice(0, 4).map(r => r.state), ['completed', 'cancelled', 'cancelled', 'queued']);
    assert.equal(rows.at(-1).state, 'stopped');
    assert.equal(counted.writes.length, cold ? 1 : 0);
    assert.ok(counted.reads.length <= 4, 'scheduler reads must not scale with task count, got ' + counted.reads.length);
  }
  // A direct query check that titles batch read uses one SQL statement for the page.
  db.exec("CREATE TABLE bunny_history_names(session TEXT PRIMARY KEY,title TEXT NOT NULL); CREATE TABLE bunny_history_rules(id INTEGER PRIMARY KEY,archive INTEGER,expiry INTEGER,changed INTEGER)");
  const directory = historyDirectory(counted.rawDb, () => 2000);
  const pageRows = Array.from({ length: 100 }, (_, i) => ({ sessionId: 's' + i, title: '任务 ' + i }));
  counted.reset();
  directory.titles(pageRows);
  assert.equal(counted.reads.length, 1, 'batch title lookup uses one SQL statement');
  assert.equal(pageRows[0].title, '任务 0');
});
