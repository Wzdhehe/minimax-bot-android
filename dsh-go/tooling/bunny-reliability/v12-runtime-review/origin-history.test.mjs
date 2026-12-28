// SPDX-License-Identifier: AGPL-3.0-only
// Independent V12 runtime acceptance: origin localization (including approval
// continuation), archive grouping, history deletion/clear, same-name tasks,
// and recall projection. Uses only synthetic rows and in-memory SQLite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { progressStore } from '../../android-node-probe/bunny-harness-v2.mjs';
import { taskPlan } from '../../android-node-probe/bunny-plan-v4.mjs';
import { taskOrigins } from '../../android-node-probe/bunny-workbench-v12.mjs';
import { createBunnyHistory } from '../../../runtime/minimax-bot-host/bunny-history.mjs';

const MAIN = 'main-chat';
const DAY = 86400000;
const FOUR = [
  { content: '收集报价', status: 'completed', priority: 'high' },
  { content: '旧方案', status: 'cancelled', priority: 'low' },
  { content: '复核来源', status: 'in_progress', priority: 'medium' },
  { content: '交付表格', status: 'pending', priority: 'medium' },
];

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE local_runtime_message_rows(id INTEGER PRIMARY KEY, session_id TEXT, msg_id TEXT, role TEXT, data_json TEXT, created_at_ms INTEGER);
    CREATE TABLE preview_messages(id TEXT PRIMARY KEY, meta TEXT);
    CREATE TABLE preview_attachments(id TEXT, name TEXT, mime TEXT, size INTEGER, created_at INTEGER);
    CREATE TABLE bunny_task_inputs(input_id INTEGER PRIMARY KEY, session_id TEXT, content TEXT, permission_json TEXT);
    CREATE TABLE bunny_task_input_extras(input_id INTEGER, payload TEXT);
    CREATE TABLE bunny_task_requests(session_id TEXT, payload_json TEXT, answer TEXT);
    CREATE TABLE bunny_task_reports(session_id TEXT, model_delivered INTEGER, main_session_id TEXT, report_key TEXT);
    CREATE TABLE bunny_chief_queue(key TEXT, batch TEXT);
    CREATE TABLE bunny_task_events(session_id TEXT, seq INTEGER, type TEXT, dedupe_key TEXT, payload_json TEXT);
    CREATE TABLE bunny_assignment_creates(caller_session_id TEXT, request_id TEXT, session_id TEXT, state TEXT);
  `);
  const clock = { now: 100 * DAY };
  const origins = taskOrigins(db, MAIN);
  const progress = progressStore(db, () => clock.now);
  const invalidations = [];
  const state = { views: [], busy: false, reviewing: false };
  const history = createBunnyHistory({
    db, main: MAIN,
    tasks: async () => state.views.map(v => ({ ...v })),
    projectDirectory: rows => { progress.project(rows); origins.project(rows); },
    segmentWindow: undefined,
    reviewing: id => state.reviewing,
    listSpaces: async () => [],
    getModels: async () => ({ assistant: { providerId: 'p', modelId: 'a' }, task: { providerId: 'p', modelId: 't' } }),
    contextStore: {
      getSummary: () => null, listNotes: () => [], generation: () => 0,
      invalidateHistory: (session, generation, reset) => invalidations.push({ session, generation, reset }),
    },
    budget: () => 100000,
    busy: () => state.busy,
    invalidate: () => {},
    filesMeta: () => [],
    now: () => clock.now,
  });
  function addMessage(session, msgId, role, text, { turn = msgId, at = clock.now, meta = null } = {}) {
    const data = { role, msg_id: msgId, msg_content: text, bunnyTurn: turn, bunnySpace: null };
    db.prepare('INSERT INTO local_runtime_message_rows(session_id,msg_id,role,data_json,created_at_ms) VALUES(?,?,?,?,?)')
      .run(session, msgId, role, JSON.stringify(data), at);
    if (meta !== null) db.prepare('INSERT OR REPLACE INTO preview_messages VALUES(?,?)').run(msgId, JSON.stringify(meta));
  }
  function addTaskEvent(session, msgId, role, text, seq) {
    db.prepare('INSERT INTO bunny_task_events VALUES(?,?,?,?,?)').run(
      session, seq, 'message.' + role, 'message:' + msgId, JSON.stringify({ messageId: msgId, text }),
    );
  }
  function addOriginTask({ taskId, runId, requestId, messageId, state: createState = 'complete', approvalLabel = false, dispatchOrigin, userId }) {
    const run = { id: runId, ...(approvalLabel
      ? { userId, fromAsk: true, ...(dispatchOrigin !== undefined ? { dispatchOrigin } : {}) }
      : { userId: userId ?? messageId }) };
    origins.remember(run);
    origins.bind(approvalLabel ? { id: runId, fromAsk: true } : run, requestId);
    db.prepare('INSERT OR REPLACE INTO bunny_assignment_creates VALUES(?,?,?,?)')
      .run(MAIN, requestId, taskId, createState);
  }
  function addTodos(taskId, todos = FOUR) {
    const p = progress.open(taskId, 'turn-' + taskId, {}, true);
    assert.equal(taskPlan(p.continuity).write({ todos }).ok, true);
    p.close();
  }
  return { db, clock, origins, progress, history, state, invalidations, addMessage, addTaskEvent, addOriginTask, addTodos };
}

test('O1 approval continuation and deferred dispatch bind to the original user message, never the approval label; deletion fails closed', async t => {
  const f = setup(t);
  const { db, clock, origins, progress, history, state, addMessage, addOriginTask, addTodos } = f;
  addMessage(MAIN, 'u1', 'user', '把报价整理成表');
  addMessage(MAIN, 'approval', 'user', '允许创建项目并派工？', { meta: { ask: { status: 'pending' }, dispatchOrigin: 'u1' } });
  addMessage(MAIN, 'bot', 'assistant', '已收到', { turn: 'u1' });
  state.views = [{ sessionId: 't-deferred', title: '报价任务', state: 'running', updatedAtMs: clock.now, worklineId: 'internal' }];
  addTodos('t-deferred');
  addOriginTask({ taskId: 't-deferred', runId: 'run-1', requestId: 'req-1', messageId: 'u1', state: 'creating' });

  const rows1 = [{ sessionId: 't-deferred' }];
  origins.project(rows1, true);
  assert.equal(rows1[0].originMessageId, null, 'creation journal incomplete => no origin');
  assert.equal(rows1[0].originHistoryId, null);

  // Approval continuation wiring mirrors preview onStart: dispatchOrigin comes from ask metadata.
  const askMeta = JSON.parse(db.prepare("SELECT meta FROM preview_messages WHERE id='approval'").get().meta);
  const run2 = { id: 'run-2', userId: 'approval', fromAsk: true, dispatchOrigin: askMeta.dispatchOrigin };
  origins.remember(run2);
  origins.bind(run2, 'req-1');
  db.prepare("UPDATE bunny_assignment_creates SET state='complete' WHERE session_id='t-deferred'").run();

  const rows2 = [{ sessionId: 't-deferred' }];
  origins.project(rows2, true);
  assert.equal(rows2[0].originMessageId, 'u1');
  assert.match(rows2[0].originHistoryId, /^1\.[0-9a-f]{24}$/);
  const read = await history.handle({ op: 'read', message_id: rows2[0].originHistoryId, around: 0 });
  assert.equal(read.item.text, '把报价整理成表');
  assert.equal(read.item.session, MAIN);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_origins_v12 WHERE message='approval'").get().n, 0, 'approval label never stored as origin');
  assert.equal(db.prepare("SELECT message FROM bunny_origins_v12 WHERE kind='group' AND key='run-2'").get().message, 'u1');

  // Retry/re-dispatch cannot rewrite an already bound request origin.
  origins.remember({ id: 'run-3', userId: 'u1' });
  origins.bind({ id: 'run-3' }, 'req-1');
  assert.equal(db.prepare("SELECT message FROM bunny_origins_v12 WHERE owner=? AND kind='request' AND key='req-1'").get(MAIN).message, 'u1');

  // Approval continuation without dispatchOrigin (e.g. denied/legacy) never falls back to its label.
  addMessage(MAIN, 'approval-2', 'user', '审批卡片标签');
  addOriginTask({ taskId: 't-approval-only', runId: 'run-4', requestId: 'req-4', messageId: 'approval-2', approvalLabel: true, userId: 'approval-2' });
  // Complete a second task that only saw an approval label without dispatchOrigin.
  origins.remember({ id: 'run-5', userId: 'approval-2', fromAsk: true });
  origins.bind({ id: 'run-5', fromAsk: true }, 'req-5');
  db.prepare("INSERT INTO bunny_assignment_creates VALUES(?,?,?,?)").run(MAIN, 'req-5', 't-label-only', 'complete');
  const rows3 = [{ sessionId: 't-label-only' }];
  origins.project(rows3, true);
  assert.equal(rows3[0].originMessageId, null);

  // cron/autonomous never record a user origin.
  origins.remember({ id: 'run-cron', userId: 'u1', cron: { runId: 'c' } });
  origins.remember({ id: 'run-auto', userId: 'u1', autonomous: true });
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_origins_v12 WHERE key IN ('run-cron','run-auto')").get().n, 0);

  // Deleting the original user message cleans origins; stale history reference no longer reads.
  db.prepare("DELETE FROM local_runtime_message_rows WHERE session_id=? AND msg_id='u1'").run(MAIN);
  const rows4 = [{ sessionId: 't-deferred' }];
  origins.project(rows4, true);
  assert.equal(rows4[0].originMessageId, null);
  assert.equal(rows4[0].originHistoryId, null);
  await assert.rejects(history.handle({ op: 'read', message_id: rows2[0].originHistoryId, around: 0 }), /history_missing/);
  origins.bind({ id: 'run-6' }, 'req-1');
  const rows5 = [{ sessionId: 't-deferred' }];
  origins.project(rows5, true);
  assert.equal(rows5[0].originMessageId, null, 'deleted source cannot be rebound');
});

test('O2 archive policy only regroups history, keeps visible read, and directory exposes workbench fields', async t => {
  const f = setup(t);
  const { clock, history, state, addMessage, addOriginTask, addTodos, db } = f;
  clock.now = 30 * DAY;
  addMessage(MAIN, 'u-old', 'user', '旧任务原始请求');
  addTodos('t-old');
  addOriginTask({ taskId: 't-old', runId: 'old-run', requestId: 'old-req', messageId: 'u-old' });
  state.views = [
    { sessionId: 't-old', title: '旧任务', state: 'completed', updatedAtMs: 1, worklineId: 'internal' },
    { sessionId: 't-wait', title: '等待任务', state: 'waiting_answer', updatedAtMs: 1, worklineId: 'internal' },
    { sessionId: 't-new', title: '新任务', state: 'running', updatedAtMs: clock.now - 1000, worklineId: 'p1' },
  ];
  const before = await history.handle({ op: 'directory' });
  assert.deepEqual(before.policy, { archive: 7, expiry: 0, changed: 0 });
  const old = before.tasks.find(x => x.sessionId === 't-old');
  assert.equal(old.id, 't-old');
  assert.equal(old.ended, true);
  assert.equal(old.archived, true);
  assert.equal(old.expires, 0);
  assert.equal(old.state, 'completed');
  assert.equal(old.todoTotal, 4);
  assert.equal(old.todoCompleted, 1);
  assert.equal(old.todoCurrent, '复核来源');
  assert.equal(old.originMessageId, 'u-old');
  const wait = before.tasks.find(x => x.sessionId === 't-wait');
  assert.equal(wait.ended, false);
  assert.equal(wait.archived, false);
  assert.equal(before.tasks.some(x => x.sessionId === 't-new'), true);

  // Changing grouping threshold only changes archived; history remains readable.
  assert.equal((await history.handle({ op: 'archiveDays', archive: 30 })).archive, 30);
  const grouped = await history.handle({ op: 'directory' });
  assert.equal(grouped.tasks.find(x => x.sessionId === 't-old').archived, false);
  assert.equal(grouped.tasks.some(x => x.sessionId === 't-old'), true);
  assert.equal((await history.handle({ op: 'archiveDays', archive: 7 })).archive, 7);
  const restored = await history.handle({ op: 'directory' });
  assert.equal(restored.tasks.find(x => x.sessionId === 't-old').archived, true);

  // Read original main message through history list/search after archive.
  const listed = await history.handle({ op: 'list', scope: 'main', query: '旧任务原始请求' });
  assert.equal(listed.items.length, 1);
  const read = await history.handle({ op: 'read', message_id: listed.items[0].message_id });
  assert.equal(read.item.text, '旧任务原始请求');
  assert.equal(db.prepare('SELECT count(*) AS n FROM local_runtime_message_rows').get().n, 1);

  // Policy validation and expiry metadata.
  await assert.rejects(history.handle({ op: 'historyPolicy', archive: 8, expiry: 0 }), /invalid_request/);
  await assert.rejects(history.handle({ op: 'historyPolicy', archive: 0, expiry: 7 }), /invalid_request/);
  const policy = await history.handle({ op: 'historyPolicy', archive: 7, expiry: 7 });
  assert.deepEqual({ ...policy }, { archive: 7, expiry: 7, changed: clock.now });
  const expiring = await history.handle({ op: 'directory' });
  assert.equal(expiring.tasks.find(x => x.sessionId === 't-old').expires, clock.now + 7 * DAY);
  await history.sweep();
  assert.equal(db.prepare('SELECT count(*) AS n FROM local_runtime_message_rows').get().n, 1, 'not expired yet => visible history kept');
});

test('O3 same-name tasks stay distinct by sessionId for origin, recall read and selective history clear; hidden tasks never reappear', async t => {
  const f = setup(t);
  const { clock, db, history, state, addMessage, addTaskEvent, addOriginTask, addTodos } = f;
  addMessage(MAIN, 'ua', 'user', '任务甲来源');
  addMessage(MAIN, 'ub', 'user', '任务乙来源');
  addMessage(MAIN, 'uh', 'user', '隐藏任务来源');
  addTodos('same-a');
  addTodos('same-b', [{ content: '乙步骤', status: 'pending', priority: 'low' }]);
  addOriginTask({ taskId: 'same-a', runId: 'ra', requestId: 'req-a', messageId: 'ua' });
  addOriginTask({ taskId: 'same-b', runId: 'rb', requestId: 'req-b', messageId: 'ub' });
  addOriginTask({ taskId: 'hidden', runId: 'rh', requestId: 'req-h', messageId: 'uh' });
  addMessage('same-a', 'a1', 'user', '甲任务消息', { meta: {} });
  addTaskEvent('same-a', 'a1', 'user', '甲任务消息', 1);
  addMessage('same-b', 'b1', 'user', '乙任务消息');
  addTaskEvent('same-b', 'b1', 'user', '乙任务消息', 1);
  state.views = [
    { sessionId: 'same-a', title: '同名任务', state: 'completed', updatedAtMs: clock.now - 10, worklineId: 'internal' },
    { sessionId: 'same-b', title: '同名任务', state: 'completed', updatedAtMs: clock.now - 20, worklineId: 'internal' },
  ];

  const rows = state.views.map(v => ({ ...v }));
  let projected = rows;
  // Use directory to project origins/todos onto visible rows (same wiring as preview recall).
  const directory = await history.handle({ op: 'directory' });
  assert.equal(directory.tasks.length, 2, 'hidden task not listed');
  assert.ok(directory.tasks.every(x => x.title === '同名任务'));
  const da = directory.tasks.find(x => x.sessionId === 'same-a');
  const dbRow = directory.tasks.find(x => x.sessionId === 'same-b');
  assert.equal(da.originMessageId, 'ua');
  assert.equal(dbRow.originMessageId, 'ub');
  assert.equal(da.todoTotal, 4);
  assert.equal(dbRow.todoTotal, 1);

  // Reverse lookup by originMessageId only matches the exact source.
  const visible = (await history.handle({ op: 'directory' })).tasks;
  assert.deepEqual(visible.filter(x => x.originMessageId === 'ua').map(x => x.sessionId), ['same-a']);
  assert.deepEqual(visible.filter(x => x.originMessageId === 'ub').map(x => x.sessionId), ['same-b']);
  assert.deepEqual(visible.filter(x => x.originMessageId === 'uh'), []);

  // Distinct history references resolve to each own original.
  // Distinct history references resolve to each own original (same historyReference rule as product).
  const refRow = id => db.prepare('SELECT id,session_id,msg_id,data_json,created_at_ms FROM local_runtime_message_rows WHERE id=?').get(id);
  assert.equal(refRow(1).msg_id, 'ua');
  assert.equal(refRow(2).msg_id, 'ub');
  const refOf = row => row.id + '.' + createHash('sha256')
    .update(JSON.stringify([row.session_id, row.msg_id, row.data_json, row.created_at_ms])).digest('hex').slice(0, 24);
  const readA = await history.handle({ op: 'read', message_id: refOf(refRow(1)) });
  const readB = await history.handle({ op: 'read', message_id: refOf(refRow(2)) });
  assert.equal(readA.item.text, '任务甲来源');
  assert.equal(readB.item.text, '任务乙来源');

  // Clear same-a history: same-b snapshot, events, origins and messages stay intact.
  const plan = await history.handle({ op: 'clearPreview', scope: 'task', task: 'same-a' });
  assert.ok(plan.token);
  const cleared = await history.handle({ op: 'clearHistory', scope: 'task', task: 'same-a', token: plan.token });
  assert.equal(cleared.messages, 1);
  assert.equal(cleared.events, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_todos_v12 WHERE session='same-a'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_todos_v12 WHERE session='same-b'").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_task_events WHERE session_id='same-a'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_task_events WHERE session_id='same-b'").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM local_runtime_message_rows WHERE session_id='same-a'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM local_runtime_message_rows WHERE session_id='same-b'").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_origins_v12 WHERE kind='request' AND key='req-a'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_origins_v12 WHERE kind='request' AND key='req-b'").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_assignment_creates WHERE session_id='same-a'").get().n, 1, 'creation journal kept for dedupe');
  const after = await history.handle({ op: 'directory' });
  assert.equal(after.tasks.length, 2, 'cleared task metadata remains visible until upstream state hides it');
  assert.equal(after.tasks.find(x => x.sessionId === 'same-a').todoTotal, 0);
  assert.equal(after.tasks.find(x => x.sessionId === 'same-a').originMessageId, null);
  assert.equal(after.tasks.find(x => x.sessionId === 'same-b').originMessageId, 'ub');
  assert.equal((await history.handle({ op: 'read', message_id: refOf(refRow(2)) })).item.text, '任务乙来源');
});

test('O4 deleting origin message via history delete cleans origin; task history clear removes todos/events but preserves scheduler dedupe rows; sweep honours expiry', async t => {
  const f = setup(t);
  const { clock, db, history, state, addMessage, addTaskEvent, addOriginTask, addTodos } = f;
  clock.now = 100 * DAY;
  // Main complete turn so history delete ticket is eligible.
  addMessage(MAIN, 'udel', 'user', '原始来源删除', { turn: 'udel' });
  addMessage(MAIN, 'udel-reply', 'assistant', '收到', { turn: 'udel' });
  addTodos('t-del');
  addOriginTask({ taskId: 't-del', runId: 'rdel', requestId: 'req-del', messageId: 'udel' });
  state.views = [{ sessionId: 't-del', title: '来源删除', state: 'stopped', updatedAtMs: clock.now - 1000, worklineId: 'internal' }];

  const list = await history.handle({ op: 'list', scope: 'main', query: '原始来源删除' });
  assert.equal(list.items.length, 1);
  const draft = await history.handle({ op: 'preview', ids: [list.items[0].message_id] });
  assert.ok(draft.token);
  const deleted = await history.handle({ op: 'delete', token: draft.token });
  assert.equal(deleted.deleted, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_origins_v12 WHERE message='udel'").get().n, 0);
  const delRow = { sessionId: 't-del' };
  // projectDirectory wiring is exercised by directory.
  const dir1 = await history.handle({ op: 'directory' });
  assert.equal(dir1.tasks.find(x => x.sessionId === 't-del').originMessageId, null);
  assert.equal(dir1.tasks.find(x => x.sessionId === 't-del').todoTotal, 4, 'task snapshot survives origin deletion');
  await assert.rejects(history.handle({ op: 'read', message_id: list.items[0].message_id }), /history_missing/);

  // Task history clear: todos, plan, events and request origins removed; dedupe inputs retained blanked.
  addMessage(MAIN, 'uclear', 'user', '任务历史清理来源');
  addOriginTask({ taskId: 't-clear', runId: 'rclear', requestId: 'req-clear', messageId: 'uclear' });
  addTodos('t-clear');
  addMessage('t-clear', 'c1', 'user', '任务用户消息', { meta: {} });
  addMessage('t-clear', 'c2', 'assistant', '任务助手消息', { turn: 'c1', meta: {} });
  addTaskEvent('t-clear', 'c1', 'user', '任务用户消息', 1);
  addTaskEvent('t-clear', 'c2', 'assistant', '任务助手消息', 2);
  db.prepare('INSERT INTO bunny_task_inputs VALUES(?,?,?,?)').run(1, 't-clear', '敏感输入正文', '{"allow":true}');
  db.prepare('INSERT INTO bunny_task_input_extras VALUES(?,?)').run(1, '{"attachmentId":"a1"}');
  db.prepare('INSERT INTO bunny_task_requests VALUES(?,?,?)').run('t-clear', '{"pending":true}', 'yes');
  db.prepare('INSERT INTO bunny_task_reports VALUES(?,?,?,?)').run('t-clear', 0, MAIN, 'report-clear');
  db.prepare('INSERT INTO bunny_chief_queue VALUES(?,?)').run('report-other', 'b1');
  addMessage('t-other', 'o1', 'user', '保留任务消息');
  addTaskEvent('t-other', 'o1', 'user', '保留任务消息', 1);
  addTodos('t-other');
  addOriginTask({ taskId: 't-other', runId: 'rother', requestId: 'req-other', messageId: 'uclear' });
  state.views.push({ sessionId: 't-clear', title: '清理任务', state: 'stopped', updatedAtMs: clock.now - 1000, worklineId: 'internal' });
  state.views.push({ sessionId: 't-other', title: '保留任务', state: 'running', updatedAtMs: clock.now - 2000, worklineId: 'internal' });

  const plan = await history.handle({ op: 'clearPreview', scope: 'task', task: 't-clear' });
  assert.ok(plan.token);
  const cleared = await history.handle({ op: 'clearHistory', scope: 'task', task: 't-clear', token: plan.token });
  assert.equal(cleared.messages, 2);
  assert.equal(cleared.events, 2);
  assert.equal(db.prepare("SELECT count(*) AS n FROM local_runtime_message_rows WHERE session_id='t-clear'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_task_events WHERE session_id='t-clear'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_todos_v12 WHERE session='t-clear'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_plan_v4 WHERE session='t-clear'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_progress_v2 WHERE session='t-clear'").get().n, 0);
  const dedupe = db.prepare("SELECT content,permission_json FROM bunny_task_inputs WHERE input_id=1").get();
  assert.equal(dedupe.content, '');
  assert.equal(dedupe.permission_json, null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM bunny_task_inputs WHERE input_id=1').get().n, 1, 'dedupe row retained');
  assert.equal(db.prepare('SELECT count(*) AS n FROM bunny_task_input_extras').get().n, 0);
  assert.deepEqual({ ...db.prepare("SELECT payload_json,answer FROM bunny_task_requests WHERE session_id='t-clear'").get() }, { payload_json: '{}', answer: null });
  assert.equal(db.prepare("SELECT model_delivered FROM bunny_task_reports WHERE session_id='t-clear'").get().model_delivered, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM bunny_chief_queue').get().n, 1, 'unrelated queue row untouched');
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_origins_v12 WHERE kind='request' AND key='req-clear'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_origins_v12 WHERE kind='request' AND key='req-other'").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_todos_v12 WHERE session='t-other'").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM local_runtime_message_rows WHERE session_id='t-other'").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_task_events WHERE session_id='t-other'").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_assignment_creates WHERE session_id='t-clear'").get().n, 1);

  // Sweep: expired archived task history removed; running task untouched; expiry 0 never deletes.
  addMessage('t-exp', 'e1', 'user', '过期任务消息', { meta: {} });
  addTaskEvent('t-exp', 'e1', 'user', '过期任务消息', 1);
  state.views.push({ sessionId: 't-exp', title: '过期任务', state: 'completed', updatedAtMs: clock.now - 10 * DAY, worklineId: 'internal' });
  await history.handle({ op: 'historyPolicy', archive: 7, expiry: 1 });
  await history.sweep();
  assert.equal(db.prepare("SELECT count(*) AS n FROM local_runtime_message_rows WHERE session_id='t-exp'").get().n, 1, 'not expired at policy time');
  clock.now += DAY + 1;
  await history.sweep();
  assert.equal(db.prepare("SELECT count(*) AS n FROM local_runtime_message_rows WHERE session_id='t-exp'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM bunny_task_events WHERE session_id='t-exp'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM local_runtime_message_rows WHERE session_id='t-other'").get().n, 1, 'running task never swept');
  assert.deepEqual({ ...await history.handle({ op: 'historyPolicy', archive: 7, expiry: 0 }) }, { archive: 7, expiry: 0, changed: clock.now });
});
