// SPDX-License-Identifier: AGPL-3.0-only
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {bytes, instrumentDb, summarize, nowMs} from '../lib/measure.mjs';

async function load(root, file) {
  return import(pathToFileURL(join(root, 'dsh-go/runtime/minimax-bot-host', file)).href);
}

function permissionAsk(id, createdAt, expiresAt) {
  return {
    steps: [{question: '允许写入报告？', multiple: false, options: [{label: 'allow', description: ''}, {label: 'deny', description: ''}]}],
    createdAt, expiresAt, status: 'pending',
    permission: {
      schemaVersion: 1, requestId: id, action: 'deliver_file', params: {name: 'report.md', content: 'SECRET_CONTENT'},
      risk: 'high', digest: 'b'.repeat(64), targetVersion: 'v1', createdAt, expiresAt,
      source: {kind: 'task', sessionId: 'task-' + id.slice(-1)},
    },
  };
}

function waitingView(i, now) {
  const id = 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee' + i;
  return {
    sessionId: 'task-' + i, title: '等待任务 ' + i, state: 'waiting_approval',
    error: undefined, turnId: 'turn-' + i, requestId: id, createdAtMs: now - 1000, updatedAtMs: now - 100,
    space: {id: 'space-1', name: '内部空间', goal: 'SECRET_GOAL', workspaceDir: '/secret/path'},
    worklineId: 'space-1',
    model: {providerId: 'native', modelId: 'work', effectiveModel: 'native/work', effort: 'high',
      contextWindow: 200000, maxTokens: 4096, available: true, thinking: {reasoning: 'HIDDEN'}},
    assignment: {goal: '整理报告', doneWhen: ['完成任务'], userWords: '用户原话', assignedAt: now - 1000},
    pendingRequest: {
      requestId: id, sessionId: 'task-' + i, kind: 'permission', status: 'pending', turnId: 'turn-' + i,
      messageId: 'assistant-' + i, createdAtMs: now - 500, expiresAtMs: now + 60000, version: 1,
      ask: permissionAsk(id, now - 500, now + 60000),
    },
  };
}

export async function run({root, runs = 5}) {
  const {createBunnyTaskEventStore, createBunnyTaskQuery} = await load(root, 'bunny-task-events.mjs');
  const out = {module: 'bunny-task-events.mjs', cases: {}, timings: {}};

  // 1) Inbox query cost for 0 / 1 / 4 waiting tasks. Real SQLite task event store,
  // fake task views (same shape as bunny-task-scheduler.listWaitingTasks/getTask).
  for (const waiting of [0, 1, 4]) {
    const db = new DatabaseSync(':memory:');
    const meter = instrumentDb(db);
    const events = createBunnyTaskEventStore({rawDb: db, now: () => 2000});
    const views = new Map();
    for (let i = 1; i <= waiting; i++) {
      const view = waitingView(i, 2000);
      views.set(view.sessionId, view);
      events.append(view.sessionId, {type: 'message.user', payload: {messageId: 'u' + i, text: '测试消息'}});
      events.append(view.sessionId, {type: 'message.assistant', payload: {messageId: 'a' + i, text: '等待审批'}});
    }
    const waitingList = [...views.values()].map(v => ({sessionId: v.sessionId, state: v.state}));
    const query = createBunnyTaskQuery({
      tasks: {
        async listTasks() { throw Error('inbox_must_not_enumerate_history'); },
        async listWaitingTasks() { return waitingList; },
        async getTask(sessionId) { return views.get(sessionId); },
      },
      events, mainSessionId: 'root',
    });
    await query.listPendingRequests(); // warm statements
    meter.reset();
    const start = nowMs();
    let pending;
    const times = [];
    for (let r = 0; r < 20; r++) {
      const t = nowMs();
      pending = await query.listPendingRequests();
      times.push(nowMs() - t);
    }
    const wall = nowMs() - start;
    const snap = meter.snapshot();
    const payload = JSON.stringify({mainSessionId: 'root', active: waiting > 0, requests: pending,
      reports: {total: 0, latestAtMs: 0, pending: 0, replies: 0}});
    out.cases['inbox' + waiting] = {
      waitingTasks: waiting, requests: pending.length, dbCallsPerPoll: snap.total / 20,
      dbReadsPerPoll: snap.get / 20, dbWritesPerPoll: snap.run / 20,
      payloadBytes: bytes(payload), leaksSecret: /SECRET_CONTENT|SECRET_GOAL|HIDDEN|\/secret/.test(payload),
      top: snap.top.map(x => ({n: x.n / 20, sql: x.sql})),
      latencyMs: summarize(times), batchWallMs: wall / 20,
    };
    db.close();
  }

  // 2) Detail endpoint: no-change vs changed page payload, DB work and cursor.
  {
    const db = new DatabaseSync(':memory:');
    const meter = instrumentDb(db);
    const events = createBunnyTaskEventStore({rawDb: db, now: () => 5000});
    const view = waitingView(1, 5000);
    view.state = 'running';
    delete view.pendingRequest;
    const query = createBunnyTaskQuery({
      tasks: {
        async listTasks() { return [view]; },
        async listWaitingTasks() { return []; },
        async getTask(id) { return id === view.sessionId ? view : undefined; },
      },
      events, mainSessionId: 'root',
    });
    for (let i = 1; i <= 20; i++) {
      events.append(view.sessionId, {type: 'message.assistant', payload: {messageId: 'm' + i, text: '逐字输出片段 ' + i}});
    }
    await query.getTask({sessionId: view.sessionId, afterSeq: 0});
    meter.reset();
    const noChange = await query.getTask({sessionId: view.sessionId, afterSeq: 20});
    const noChangeDb = meter.snapshot();
    const page = await query.getTask({sessionId: view.sessionId, afterSeq: 0, limit: 5});
    const pageDb = meter.snapshot();
    out.cases.detail = {
      noChangePayloadBytes: bytes(noChange), noChangeEvents: noChange.events.length,
      noChangeTaskFields: Object.keys(noChange.task).length, noChangeCursor: noChange.nextCursor,
      noChangeDbCalls: noChangeDb.total, page5PayloadBytes: bytes(page), page5Events: page.events.length,
      page5Cursor: page.nextCursor, page5HasMore: page.hasMore, page5DbCalls: pageDb.total - noChangeDb.total,
    };
    db.close();
  }

  // 3) Reconnect cursor across close/reopen: no duplicate, no loss, empty response keeps cursor.
  {
    const dir = mkdtempSync(join(tmpdir(), 'v14-cursor-'));
    const path = join(dir, 'events.sqlite');
    let db = new DatabaseSync(path);
    let events = createBunnyTaskEventStore({rawDb: db, now: () => 6000});
    const view = {sessionId: 'task-r', title: '游标任务', state: 'running', createdAtMs: 1, updatedAtMs: 6000};
    const makeQuery = () => createBunnyTaskQuery({
      tasks: {async listTasks() { return [view]; }, async listWaitingTasks() { return []; }, async getTask(id) { return id === 'task-r' ? view : undefined; }},
      events, mainSessionId: 'root',
    });
    for (let i = 1; i <= 4; i++) events.append('task-r', {type: 'message.assistant', payload: {messageId: 'e' + i, text: 'e' + i}});
    const first = await makeQuery().getTask({sessionId: 'task-r', afterSeq: 0, limit: 2});
    const cursor = first.nextCursor;
    // Simulate process restart: close DB, reopen same file, rebuild store/query, reconnect with cursor.
    db.close();
    db = new DatabaseSync(path);
    events = createBunnyTaskEventStore({rawDb: db, now: () => 7000});
    const after = await makeQuery().getTask({sessionId: 'task-r', afterSeq: cursor});
    const secondCursor = after.nextCursor;
    const empty1 = await makeQuery().getTask({sessionId: 'task-r', afterSeq: secondCursor});
    events.append('task-r', {type: 'message.assistant', payload: {messageId: 'e5', text: 'e5'}});
    const empty2 = await makeQuery().getTask({sessionId: 'task-r', afterSeq: secondCursor});
    const dup = after.events.some(e => first.events.some(f => f.seq === e.seq));
    const seqs = after.events.map(e => e.seq);
    out.cases.reconnectCursor = {
      first: first.events.map(e => e.seq), cursorAfterFirst: cursor,
      afterReopen: seqs, cursorAfterSecond: secondCursor,
      emptyKeepsCursor: empty1.nextCursor, emptyEvents: empty1.events.length,
      afterNewEvent: empty2.events.map(e => e.seq), duplicates: dup,
      noLossNoDup: !dup && JSON.stringify(seqs) === '[3,4]' && empty1.nextCursor === 4 && JSON.stringify(empty2.events.map(e => e.seq)) === '[5]',
    };
    db.close();
    rmSync(dir, {recursive: true, force: true});
  }
  return out;
}
