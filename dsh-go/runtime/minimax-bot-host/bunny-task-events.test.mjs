// SPDX-License-Identifier: AGPL-3.0-only
// Windows-runnable coverage for the mobile task event projection store and
// the cursor-paginated read-only task query. Uses node:sqlite so the table,
// unique dedupe index, sanitizer and cross-task isolation run for real.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createBunnyTaskEventStore, createBunnyTaskQuery, createBunnyTaskEventRecorder, projectAskCard,
  TASK_EVENT_LIMITS, TASK_EVENT_TABLE,
} from './bunny-task-events.mjs';

test('event store assigns stable per-task sequence and replays cursor pages without duplicates', () => {
  const db = new DatabaseSync(':memory:');
  let clock = 1000;
  const store = createBunnyTaskEventStore({ rawDb: db, now: () => clock });
  assert.equal(store.latestSeq('task-a'), 0);
  const first = store.append('task-a', {
    type: 'message.user',
    payload: { messageId: 'u1', text: 'hello' },
    roundId: 'round-1',
    dedupeKey: 'message:u1',
  });
  assert.deepEqual(first, {
    eventId: 'task-a:1',
    sessionId: 'task-a',
    seq: 1,
    type: 'message.user',
    roundId: 'round-1',
    payload: { messageId: 'u1', text: 'hello' },
    createdAtMs: 1000,
  });
  clock = 1001;
  const duplicate = store.append('task-a', {
    type: 'message.user',
    payload: { messageId: 'u1', text: 'different payload is ignored' },
    roundId: 'round-1',
    dedupeKey: 'message:u1',
  });
  assert.deepEqual(duplicate, first, 'dedupe returns the existing event without a new sequence');
  const taskB = store.append('task-b', { type: 'task.created', payload: { title: 'B' } });
  assert.equal(taskB.seq, 1);
  assert.equal(taskB.eventId, 'task-b:1');
  for (let index = 2; index <= 5; index++) {
    clock = 1000 + index;
    const event = store.append('task-a', {
      type: 'message.assistant',
      payload: { messageId: 'a' + index, text: 'message ' + index },
      dedupeKey: 'message:a' + index,
    });
    assert.equal(event.seq, index);
  }
  const page1 = store.list('task-a', { limit: 2 });
  assert.deepEqual(page1.events.map(event => event.seq), [1, 2]);
  assert.equal(page1.nextCursor, 2);
  assert.equal(page1.hasMore, true);
  const page2 = store.list('task-a', { afterSeq: page1.nextCursor, limit: 2 });
  assert.deepEqual(page2.events.map(event => event.seq), [3, 4]);
  assert.equal(page2.nextCursor, 4);
  assert.equal(page2.hasMore, true);
  const page3 = store.list('task-a', { afterSeq: page2.nextCursor, limit: 2 });
  assert.deepEqual(page3.events.map(event => event.seq), [5]);
  assert.equal(page3.nextCursor, 5);
  assert.equal(page3.hasMore, false);
  const empty = store.list('task-a', { afterSeq: 5, limit: 2 });
  assert.deepEqual(empty.events, []);
  assert.equal(empty.nextCursor, 5);
  assert.equal(empty.hasMore, false);
  const all = [...page1.events, ...page2.events, ...page3.events];
  assert.deepEqual(all.map(event => event.seq), [1, 2, 3, 4, 5]);
  assert.equal(new Set(all.map(event => event.eventId)).size, 5);
  const isolated = store.list('task-b');
  assert.deepEqual(isolated.events.map(event => event.sessionId), ['task-b']);
  assert.equal(store.latestSeq('task-a'), 5);
  assert.equal(store.latestSeq('task-b'), 1);
  assert.equal(store.latestSeq('task-none'), 0);
  assert.equal(db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(TASK_EVENT_TABLE)?.name, TASK_EVENT_TABLE);

  assert.throws(() => store.append('../bad', { type: 'task.created', payload: {} }), { message: 'bunny_task_event_invalid' });
  assert.throws(() => store.append('task-a', { type: 'task.unknown', payload: {} }), { message: 'bunny_task_event_invalid' });
  assert.throws(() => store.append('task-a', { type: 'task.created', payload: [] }), { message: 'bunny_task_event_invalid' });
  assert.throws(() => store.append('task-a', { type: 'task.created', payload: {}, extra: true }), { message: 'bunny_task_event_invalid' });
  assert.throws(() => store.append('task-a', { type: 'task.created', payload: {}, dedupeKey: 'bad key' }), { message: 'bunny_task_event_invalid' });
  assert.throws(() => store.append('task-a', { type: 'task.created', payload: {}, maxString: 99999 }), { message: 'bunny_task_event_invalid' });
  assert.throws(() => store.append('task-a', { type: 'task.created', payload: {}, createdAtMs: -1 }), { message: 'bunny_task_event_invalid' });
  assert.throws(() => store.list('../bad'), { message: 'bunny_task_invalid' });
  assert.throws(() => store.list('task-a', { limit: 0 }), { message: 'bunny_task_invalid' });
  assert.throws(() => store.list('task-a', { limit: TASK_EVENT_LIMITS.maxLimit + 1 }), { message: 'bunny_task_invalid' });
  assert.throws(() => store.list('task-a', { afterSeq: -1 }), { message: 'bunny_task_invalid' });
  assert.throws(() => store.list('task-a', { extra: true }), { message: 'bunny_task_invalid' });
  assert.throws(() => createBunnyTaskEventStore({}), { message: 'bunny_task_unavailable' });
});

test('payload sanitizer redacts secrets and private paths, truncates bounded output and rejects invalid values', () => {
  const db = new DatabaseSync(':memory:');
  const store = createBunnyTaskEventStore({ rawDb: db, now: () => 2000 });
  const privateKey = '-----BEGIN PRIVATE KEY-----\nSECRETDATA\n-----END PRIVATE KEY-----';
  const event = store.append('task-s', {
    type: 'tool.finished',
    payload: {
      authorization: 'Bearer top-secret',
      apiKey: 'sk-1234567890abcdef',
      headers: { Cookie: 'sid=secret-cookie' },
      reasoning: 'hidden reasoning',
      systemPrompt: 'hidden system',
      workspaceDir: 'C:\\Users\\alice\\private',
      nested: {
        text: 'Authorization: Basic dXNlcjpwYXNz; Bearer abc.def.ghi; password=hunter2; token: t0k3n; /home/alice/secret.txt and C:\\Users\\bob\\x.txt and file:///data/local/tmp/x',
        key: privateKey,
        long: 'x'.repeat(200),
      },
      list: Array.from({ length: 60 }, (_, index) => index),
      deep: { a: { b: { c: { d: { e: { f: 'too-deep' } } } } } },
    },
    maxString: 100,
  });
  assert.equal(event.truncated, true);
  const serialized = JSON.stringify(event.payload);
  for (const forbidden of [
    'top-secret', 'sk-1234567890abcdef', 'secret-cookie', 'hidden reasoning', 'hidden system',
    'C:\\\\Users', 'hunter2', 't0k3n', '/home/alice', 'dXNlcjpwYXNz', 'abc.def.ghi',
    'SECRETDATA', 'too-deep', '/data/local/tmp',
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  assert.equal(event.payload.authorization, '[redacted]');
  assert.equal(event.payload.apiKey, '[redacted]');
  assert.equal(event.payload.headers, '[redacted]');
  assert.equal(event.payload.reasoning, '[redacted]');
  assert.equal(event.payload.systemPrompt, '[redacted]');
  assert.equal(event.payload.workspaceDir, '[redacted]');
  assert.equal(event.payload.nested.key, '[redacted]');
  assert.equal(event.payload.nested.long.length, 100);
  assert.equal(event.payload.nested.long.endsWith('…'), true);
  assert.equal(event.payload.list.length, TASK_EVENT_LIMITS.maxArray);
  assert.equal(event.payload.deep.a.b.c.d.e, '[truncated]');
  assert.match(event.payload.nested.text, /\[redacted\]/);
  assert.match(event.payload.nested.text, /\[path\]/);

  assert.throws(() => store.append('task-s', { type: 'tool.finished', payload: { value: Number.NaN } }), { message: 'bunny_task_event_invalid' });
  assert.throws(() => store.append('task-s', { type: 'tool.finished', payload: { fn() {} } }), { message: 'bunny_task_event_invalid' });
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => store.append('task-s', { type: 'tool.finished', payload: cyclic }), { message: 'bunny_task_event_invalid' });
  const huge = {
    a: 'a'.repeat(16000), b: 'b'.repeat(16000),
    c: 'c'.repeat(16000), d: 'd'.repeat(16000),
  };
  assert.throws(() => store.append('task-s', { type: 'tool.finished', payload: huge, maxString: 16000 }), { message: 'bunny_task_event_invalid' });
});

test('ask card projection keeps only displayable fields', () => {
  const card = projectAskCard({
    steps: [{
      question: 'Allow?',
      multiple: false,
      options: [{ label: 'allow', description: '' }, { label: 'deny', description: 'no' }],
    }],
    createdAt: 1,
    expiresAt: 2,
    status: 'pending',
    permission: {
      schemaVersion: 1,
      requestId: 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      action: 'deliver_file',
      params: { name: 'report.md', content: 'SECRET_PARAM' },
      risk: 'high',
      digest: 'a'.repeat(64),
      targetVersion: 'v1',
      createdAt: 1,
      expiresAt: 2,
      source: { kind: 'task', sessionId: 'task-a' },
    },
  });
  assert.deepEqual(card, {
    steps: [{
      question: 'Allow?',
      multiple: false,
      options: [{ label: 'allow' }, { label: 'deny', description: 'no' }],
    }],
    question: 'Allow?',
    permission: {
      requestId: 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      action: 'deliver_file',
      risk: 'high',
      expiresAt: 2,
    },
  });
  assert.equal(JSON.stringify(card).includes('SECRET_PARAM'), false);
  assert.deepEqual(projectAskCard(null), { steps: [] });
});

test('task query lists sanitized summaries and pages events strictly within the task', async () => {
  const db = new DatabaseSync(':memory:');
  const events = createBunnyTaskEventStore({ rawDb: db, now: () => 5000 });
  events.append('task-a', { type: 'task.created', payload: { title: 'A' } });
  events.append('task-b', { type: 'task.created', payload: { title: 'B' } });
  events.append('task-a', { type: 'message.assistant', payload: { text: 'A2' } });
  const permissionAskCard = {
    steps: [{
      question: '允许写入报告？',
      multiple: false,
      options: [{ label: 'allow', description: '' }, { label: 'deny', description: '' }],
    }],
    createdAt: 2000,
    expiresAt: 62000,
    status: 'pending',
    permission: {
      schemaVersion: 1,
      requestId: 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      action: 'deliver_file',
      params: { name: 'report.md', content: 'SECRET_PARAM' },
      risk: 'high',
      digest: 'b'.repeat(64),
      targetVersion: 'v1',
      createdAt: 2000,
      expiresAt: 62000,
      source: { kind: 'task', sessionId: 'task-a' },
    },
  };
  const viewA = {
    sessionId: 'task-a',
    title: '任务 A',
    state: 'waiting_approval',
    error: undefined,
    turnId: 'turn-1',
    requestId: 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    createdAtMs: 1000,
    updatedAtMs: 3000,
    space: { id: 'space-1', name: '内部空间', goal: 'SECRET_SPACE_GOAL', workspaceDir: 'C:\\Users\\secret' },
    worklineId: 'space-1',
    model: {
      providerId: 'native', modelId: 'work', effectiveModel: 'native/work', effort: 'high',
      contextWindow: 200000, maxTokens: 4096, available: true,
      thinking: { reasoning: 'HIDDEN_REASONING' }, workspaceDir: 'C:\\Users\\secret',
    },
    assignment: {
      goal: '整理报告',
      reviewRisk:'consequential',
      doneWhen: ['完成任务 ⟦check:{"kind":"file_exists","file":"C:\\\\Users\\\\secret\\\\out.txt"}⟧', '检查内容'],
      userWords: '用户原话 /home/alice/secret',
      assignedAt: 1000,
      pendingStart: { content: 'SECRET_PENDING', queuedAt: 1000 },
      completion: { state: 'completed', by: 'assigner', at: 2000, reason: 'done', extra: 'HIDDEN_EXTRA' },
    },
    pendingRequest: {
      requestId: 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      sessionId: 'task-a',
      kind: 'permission',
      status: 'pending',
      turnId: 'turn-1',
      messageId: 'assistant-turn-1-0',
      createdAtMs: 2000,
      expiresAtMs: 62000,
      version: 1,
      ask: permissionAskCard,
    },
  };
  const viewB = {
    sessionId: 'task-b', title: '任务 B', state: 'queued',
    createdAtMs: 1000, updatedAtMs: 4000,
  };
  const fakeTasks = {
    async listTasks() { return [viewA, viewB]; },
    async getTask(sessionId) {
      if (sessionId === 'task-a') return viewA;
      if (sessionId === 'task-b') return viewB;
      return undefined;
    },
  };
  const query = createBunnyTaskQuery({ tasks: fakeTasks, events, mainSessionId: 'root' });
  const listed = await query.listTasks();
  assert.equal(listed.mainSessionId, 'root');
  assert.equal(listed.total, 2);
  assert.equal(listed.hasMore, false);
  assert.deepEqual(listed.tasks.map(task => task.sessionId), ['task-b', 'task-a']);
  assert.equal(listed.tasks[0].latestSeq, 1);
  assert.equal(listed.tasks[1].latestSeq, 2);
  assert.equal(listed.tasks[1].title, '任务 A');
  assert.equal('assignment' in listed.tasks[1], false);
  assert.equal('pendingRequest' in listed.tasks[1], false);
  assert.equal(listed.tasks[1].space.workspaceDir, undefined);
  assert.equal(listed.tasks[1].space.goal, undefined);
  assert.equal(listed.tasks[1].model.providerId, 'native');
  assert.equal(listed.tasks[1].model.thinking, undefined);
  assert.equal(listed.tasks[1].model.workspaceDir, undefined);
  assert.equal(JSON.stringify(listed).includes('SECRET'), false);
  const limited = await query.listTasks({ limit: 1 });
  assert.equal(limited.tasks.length, 1);
  assert.equal(limited.total, 2);
  assert.equal(limited.hasMore, true);
  assert.equal(limited.tasks[0].sessionId, 'task-b');

  const detail = await query.getTask({ sessionId: 'task-a', afterSeq: 0, limit: 1 });
  assert.equal(detail.mainSessionId, 'root');
  assert.equal(detail.task.sessionId, 'task-a');
  assert.equal(detail.task.goal, '整理报告');
  assert.equal(detail.task.reviewRisk,'consequential');
  assert.equal(detail.task.userWords, '用户原话 [path]');
  assert.deepEqual(detail.task.doneWhen, ['完成任务', '检查内容']);
  assert.equal(detail.task.assignedAtMs, 1000);
  assert.deepEqual(detail.task.completion, { state: 'completed', by: 'assigner', at: 2000, reason: 'done' });
  assert.equal(detail.task.pendingRequest.requestId, 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
  assert.equal(detail.task.pendingRequest.kind, 'permission');
  assert.equal(detail.task.pendingRequest.question, '允许写入报告？');
  assert.equal(detail.task.pendingRequest.steps[0].question, '允许写入报告？');
  assert.deepEqual(detail.task.pendingRequest.permission, {
    requestId: 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    action: 'deliver_file',
    risk: 'high',
    expiresAt: 62000,
  });
  assert.equal(detail.task.pendingRequest.permission.params, undefined);
  assert.equal(detail.task.pendingRequest.permission.digest, undefined);
  assert.equal(detail.task.pendingRequest.permission.source, undefined);
  assert.equal(detail.task.pendingRequest.permission.targetVersion, undefined);
  assert.equal(detail.task.pendingRequest.ask, undefined);
  assert.equal(detail.task.latestSeq, 2);
  assert.equal(JSON.stringify(detail.task).includes('SECRET'), false);
  assert.equal(JSON.stringify(detail.task).includes('HIDDEN_'), false);
  assert.equal(JSON.stringify(detail.task).includes('C:\\Users'), false);
  assert.deepEqual(detail.events.map(event => event.seq), [1]);
  assert.equal(detail.nextCursor, 1);
  assert.equal(detail.hasMore, true);
  const detail2 = await query.getTask({ sessionId: 'task-a', afterSeq: detail.nextCursor });
  assert.deepEqual(detail2.events.map(event => event.seq), [2]);
  assert.equal(detail2.events[0].sessionId, 'task-a');
  assert.equal(detail2.nextCursor, 2);
  assert.equal(detail2.hasMore, false);
  const detailB = await query.getTask({ sessionId: 'task-b' });
  assert.equal(detailB.events.length, 1);
  assert.equal(detailB.events[0].sessionId, 'task-b');
  assert.equal(detailB.task.sessionId, 'task-b');
  await assert.rejects(() => query.getTask({ sessionId: 'task-x' }), { message: 'bunny_task_not_found' });
  await assert.rejects(() => query.getTask({}), { message: 'bunny_task_invalid' });
  await assert.rejects(() => query.getTask({ sessionId: 'task-a', afterSeq: -1 }), { message: 'bunny_task_invalid' });
  await assert.rejects(() => query.getTask({ sessionId: 'task-a', limit: 0 }), { message: 'bunny_task_invalid' });
  await assert.rejects(() => query.getTask({ sessionId: 'task-a', extra: true }), { message: 'bunny_task_invalid' });
  await assert.rejects(() => query.listTasks({ limit: TASK_EVENT_LIMITS.maxTaskLimit + 1 }), { message: 'bunny_task_invalid' });
  await assert.rejects(() => query.listTasks({ extra: true }), { message: 'bunny_task_invalid' });
  assert.throws(() => createBunnyTaskQuery({}), { message: 'bunny_task_unavailable' });
});

test('event recorder stores bounded redacted thinking summaries once per round step', () => {
  const db = new DatabaseSync(':memory:');
  let clock = 4000;
  const events = createBunnyTaskEventStore({ rawDb: db, now: () => clock });
  const recorder = createBunnyTaskEventRecorder({ events, now: () => clock });
  const first = recorder.thinkingSummary('task-think', {
    roundId: 'round-1', index: 1, text: '先检查 Bearer top-secret-token 与 sk-1234567890abcdef 再回复',
  });
  assert.equal(first.type, 'thinking.summary');
  assert.equal(first.seq, 1);
  assert.equal(first.roundId, 'round-1');
  assert.equal(first.payload.step, 1);
  assert.equal(first.payload.truncated, false);
  assert.equal(Boolean(first.truncated), false);
  assert.ok(!first.payload.text.includes('top-secret-token'));
  assert.ok(!first.payload.text.includes('sk-1234567890abcdef'));
  assert.ok(first.payload.text.includes('[redacted]'));
  const duplicate = recorder.thinkingSummary('task-think', {
    roundId: 'round-1', index: 1, text: '重复思考',
  });
  assert.equal(duplicate.seq, 1);
  assert.equal(duplicate.payload.text, first.payload.text);
  clock = 4100;
  const second = recorder.thinkingSummary('task-think', {
    roundId: 'round-1', index: 2, text: '第二步', truncated: true,
  });
  assert.equal(second.seq, 2);
  assert.equal(second.payload.step, 2);
  assert.equal(second.payload.truncated, true);
  const oversized = recorder.thinkingSummary('task-think', {
    roundId: 'round-1', index: 3, text: '长'.repeat(4010),
  });
  assert.equal(oversized.seq, 3);
  assert.equal(oversized.truncated, true);
  assert.ok(oversized.payload.text.length <= 4000);
  assert.equal(recorder.thinkingSummary('task-think', { roundId: 'round-1', index: 4, text: '   ' }), undefined);
  assert.equal(recorder.thinkingSummary('task-think', { roundId: '../bad', text: 'x' }), undefined);
  const page = events.list('task-think', { limit: 50 });
  assert.deepEqual(page.events.map(event => event.type), [
    'thinking.summary', 'thinking.summary', 'thinking.summary',
  ]);
  assert.equal(JSON.stringify(page).includes('SECRET'), false);
});

test('event recorder turns task messages, same-name tool calls and deliverables into distinct events', async () => {
  const db = new DatabaseSync(':memory:');
  let clock = 3000;
  const events = createBunnyTaskEventStore({ rawDb: db, now: () => clock });
  const recorder = createBunnyTaskEventRecorder({ events, now: () => clock });
  const created = recorder.taskCreated('task-r', {
    title: '整理报告',
    mainSessionId: 'root',
    spaceName: '内部空间',
    spaceId: 'space-1',
    providerId: 'native',
    modelId: 'work',
    queued: true,
  });
  assert.equal(created.type, 'task.created');
  assert.equal(created.seq, 1);
  const reused = recorder.taskCreated('task-r', { title: 'ignored duplicate', mainSessionId: 'root' });
  assert.equal(reused.seq, 1);
  assert.equal(reused.payload.title, '整理报告');
  assert.equal(reused.payload.mainSessionId, 'root');
  assert.equal(reused.payload.spaceName, '内部空间');
  assert.equal(reused.payload.providerId, 'native');
  assert.equal(reused.payload.modelId, 'work');
  assert.equal(reused.payload.queued, true);

  recorder.userMessage('task-r', {
    roundId: 'round-1', kind: 'start', turnId: 'turn-1', messageId: 'user-1', text: '请生成报告',
    quote: {role:'user', text:'prior', messageId:'origin'},
  });
  recorder.userMessage('task-r', {
    roundId: 'round-1', kind: 'start', turnId: 'turn-1', messageId: 'user-1', text: 'duplicate',
  });
  recorder.assistantMessage('task-r', {
    roundId: 'round-1', turnId: 'turn-1', messageId: 'assistant-turn-1-0', text: '先写第一份。',
  });
  recorder.assistantMessage('task-r', {
    roundId: 'round-1', turnId: 'turn-1', messageId: 'assistant-turn-1-1', text: '再写第二份。',
  });

  clock = 3100;
  const firstId = recorder.toolCall('task-r', 'round-1', {
    phase: 'started', sequence: 1, name: 'deliver_file', args: { name: 'a.txt', content: 'one' },
  });
  assert.equal(firstId, 'round-1:1');
  clock = 3125;
  recorder.toolCall('task-r', 'round-1', {
    phase: 'finished', sequence: 1, name: 'deliver_file', status: 'completed',
    result: JSON.stringify({ ok: true, id: 'file-1', name: 'a.txt', folder: '', size: 3, created: true }),
  });

  clock = 3200;
  const secondId = recorder.toolCall('task-r', 'round-1', {
    phase: 'started', sequence: 2, name: 'deliver_file',
    args: { name: 'b.txt', content: 'two' },
    permissionRequestId: 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  });
  assert.equal(secondId, 'round-1:2');
  clock = 3250;
  recorder.toolCall('task-r', 'round-1', {
    phase: 'finished', sequence: 2, name: 'deliver_file', status: 'failed',
    result: JSON.stringify({ ok: false, error: 'version_conflict' }),
    permissionRequestId: 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  });

  clock = 3300;
  const nextRoundId = recorder.toolCall('task-r', 'round-2', {
    phase: 'started', sequence: 1, name: 'deliver_file', args: { name: 'c.txt', content: 'three' },
  });
  assert.equal(nextRoundId, 'round-2:1');
  clock = 3333;
  recorder.toolCall('task-r', 'round-2', {
    phase: 'finished', sequence: 1, name: 'deliver_file', status: 'completed',
    result: JSON.stringify({ ok: true, id: 'file-3', name: 'c.txt', folder: 'reports', size: 5, created: false }),
  });

  assert.equal(recorder.toolCall('task-r', '../bad', { phase: 'started', sequence: 1, name: 'x' }), undefined);
  assert.equal(recorder.toolCall('task-r', 'round-1', { phase: 'started', sequence: 0, name: 'x' }), undefined);

  const all = events.list('task-r', { limit: 50 });
  assert.equal(all.hasMore, false);
  assert.deepEqual(all.events.map(event => event.type), [
    'task.created',
    'message.user',
    'message.assistant',
    'message.assistant',
    'tool.started',
    'tool.finished',
    'artifact.delivered',
    'tool.started',
    'tool.finished',
    'tool.started',
    'tool.finished',
    'artifact.delivered',
  ]);
  assert.deepEqual(all.events.map(event => event.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const user = all.events[1];
  assert.equal(user.roundId, 'round-1');
  assert.deepEqual(user.payload, {
    messageId: 'user-1', turnId: 'turn-1', text: '请生成报告', kind: 'start',
    quote: {role:'user', text:'prior', messageId:'origin'},
  });
  assert.equal(all.events[2].payload.text, '先写第一份。');
  assert.equal(all.events[3].payload.messageId, 'assistant-turn-1-1');

  const firstStarted = all.events[4];
  const firstFinished = all.events[5];
  const firstArtifact = all.events[6];
  assert.equal(firstStarted.roundId, 'round-1');
  assert.equal(firstStarted.payload.toolCallId, 'round-1:1');
  assert.equal(firstStarted.payload.name, 'deliver_file');
  assert.deepEqual(firstStarted.payload.args, { name: 'a.txt', content: 'one' });
  assert.equal(firstFinished.payload.toolCallId, 'round-1:1');
  assert.equal(firstFinished.payload.status, 'completed');
  assert.equal(firstFinished.payload.durationMs, 25);
  assert.equal(firstArtifact.payload.toolCallId, 'round-1:1');
  assert.deepEqual(firstArtifact.payload, {
    toolCallId: 'round-1:1', artifactId: 'file-1', name: 'a.txt', folder: '', size: 3, created: true,
  });

  const secondStarted = all.events[7];
  const secondFinished = all.events[8];
  assert.equal(secondStarted.payload.toolCallId, 'round-1:2');
  assert.equal(secondStarted.payload.name, 'deliver_file');
  assert.equal(secondStarted.payload.permissionRequestId, 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
  assert.equal(secondFinished.payload.status, 'failed');
  assert.equal(secondFinished.payload.permissionRequestId, 'perm_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
  assert.equal(secondFinished.payload.durationMs, 50);
  assert.notEqual(firstStarted.payload.toolCallId, secondStarted.payload.toolCallId);

  const thirdStarted = all.events[9];
  const thirdFinished = all.events[10];
  const thirdArtifact = all.events[11];
  assert.equal(thirdStarted.roundId, 'round-2');
  assert.equal(thirdStarted.payload.toolCallId, 'round-2:1');
  assert.equal(thirdFinished.payload.durationMs, 33);
  assert.deepEqual(thirdArtifact.payload, {
    toolCallId: 'round-2:1', artifactId: 'file-3', name: 'c.txt', folder: 'reports', size: 5, created: false,
  });

  const query = createBunnyTaskQuery({
    tasks: {
      async listTasks() { return []; },
      async getTask(sessionId) {
        return sessionId === 'task-r'
          ? { sessionId: 'task-r', title: '整理报告', state: 'completed', createdAtMs: 3000, updatedAtMs: 3333 }
          : undefined;
      },
    },
    events,
    mainSessionId: 'root',
  });
  const page = await query.getTask({ sessionId: 'task-r', afterSeq: 4, limit: 4 });
  assert.deepEqual(page.events.map(event => event.type), [
    'tool.started', 'tool.finished', 'artifact.delivered', 'tool.started',
  ]);
  assert.deepEqual(page.events.filter(event => event.type === 'tool.started').map(event => event.payload.toolCallId), [
    'round-1:1', 'round-1:2',
  ]);
  assert.equal(page.hasMore, true);
  recorder.close();
});


test('run_code failures stay artifact-free and successful outputs emit per-file artifacts', () => {
  const db = new DatabaseSync(':memory:');
  let clock = 5000;
  const events = createBunnyTaskEventStore({ rawDb: db, now: () => clock });
  const recorder = createBunnyTaskEventRecorder({ events, now: () => clock });
  recorder.toolCall('task-code', 'round-code', {
    phase: 'started', sequence: 1, name: 'run_code', args: { script: 'let x = ;' },
  });
  clock = 5010;
  recorder.toolCall('task-code', 'round-code', {
    phase: 'finished', sequence: 1, name: 'run_code', status: 'failed', error: 'syntax_error',
    result: JSON.stringify({ ok: false, kind: 'script_execution', runId: 'run_bad', error: { code: 'syntax_error', name: 'SyntaxError', message: 'Unexpected token', line: 1, column: 8 }, published: [] }),
  });
  recorder.toolCall('task-code', 'round-code', {
    phase: 'started', sequence: 2, name: 'run_code', args: { script: 'writeOutput("report/monthly.csv", "a\\n1"); return 1;' },
  });
  clock = 5035;
  recorder.toolCall('task-code', 'round-code', {
    phase: 'finished', sequence: 2, name: 'run_code', status: 'completed',
    result: JSON.stringify({
      ok: true, kind: 'script_execution', runId: 'run_good',
      published: [
        { id: 'file-a', name: 'monthly.csv', folder: 'reports', size: 3, created: true },
        { id: 'file-b', name: 'summary.json', folder: 'reports', size: 12, created: true },
      ],
    }),
  });
  const all = events.list('task-code', { limit: 20 });
  assert.deepEqual(all.events.map(event => event.type), [
    'tool.started', 'tool.finished', 'tool.started', 'tool.finished', 'artifact.delivered', 'artifact.delivered',
  ]);
  const failed = all.events[1];
  assert.equal(failed.payload.status, 'failed');
  assert.equal(failed.payload.error, 'syntax_error');
  assert.equal(JSON.parse(failed.payload.result).published.length, 0);
  const finished = all.events[3];
  assert.equal(finished.payload.status, 'completed');
  assert.equal(finished.payload.durationMs, 25);
  assert.deepEqual(all.events[4].payload, {
    toolCallId: 'round-code:2', artifactId: 'file-a', name: 'monthly.csv', folder: 'reports', size: 3, created: true,
  });
  assert.deepEqual(all.events[5].payload, {
    toolCallId: 'round-code:2', artifactId: 'file-b', name: 'summary.json', folder: 'reports', size: 12, created: true,
  });
  recorder.close();
});
test('pending request inbox lists only waiting tasks with projected ask and permission cards', async () => {
  const db = new DatabaseSync(':memory:');
  const events = createBunnyTaskEventStore({ rawDb: db, now: () => 1000 });
  events.append('task-ask', {
    type: 'message.user', payload: { messageId: 'm1', text: '开始' }, dedupeKey: 'message:m1',
  });
  const views = {
    'task-ask': {
      sessionId: 'task-ask', title: '提问任务', state: 'waiting_answer', updatedAtMs: 1200,
      createdAtMs: 1000, space: { id: 'space-1', name: '默认空间' },
      pendingRequest: {
        requestId: 'ask_1', sessionId: 'task-ask', kind: 'ask', status: 'pending',
        turnId: 'turn-1', messageId: 'm1', createdAtMs: 1100, expiresAtMs: 5000, version: 1,
        ask: { steps: [{ question: '选哪个？', multiple: false, options: [
          { label: '甲', description: '第一个' }, { label: '乙' },
        ] }] },
      },
    },
    'task-skipped': {
      sessionId: 'task-skipped', title: '跳过但可答', state: 'waiting_answer', updatedAtMs: 1100,
      createdAtMs: 1000,
      pendingRequest: {
        requestId: 'ask_2', sessionId: 'task-skipped', kind: 'ask', status: 'skipped',
        createdAtMs: 1050, expiresAtMs: 5000, version: 1,
        ask: { steps: [{ question: '补充吗？', multiple: true, options: [{ label: '要' }] }] },
      },
    },
    'task-perm': {
      sessionId: 'task-perm', title: '授权任务', state: 'waiting_approval', updatedAtMs: 1300,
      createdAtMs: 1000,
      pendingRequest: {
        requestId: 'perm_1', sessionId: 'task-perm', kind: 'permission', status: 'pending',
        createdAtMs: 1150, expiresAtMs: 5000, version: 1,
        ask: {
          steps: [{ question: '允许写入？', multiple: false, options: [{ label: 'allow' }, { label: 'deny' }] }],
          permission: {
            requestId: 'perm_1', action: 'deliver_file', risk: 'high', expiresAt: 5000,
            params: { name: 'report.md', content: 'TOP_SECRET_CONTENT' }, digest: 'b'.repeat(64),
            source: { kind: 'task', sessionId: 'task-perm' }, targetVersion: 'v1',
          },
        },
      },
    },
    'task-answered': {
      sessionId: 'task-answered', title: '已回答', state: 'waiting_approval', updatedAtMs: 1400,
      pendingRequest: {
        requestId: 'perm_2', sessionId: 'task-answered', kind: 'permission', status: 'answered',
        createdAtMs: 1200, version: 1, ask: { steps: [] },
      },
    },
    'task-noreq': { sessionId: 'task-noreq', title: '没有请求', state: 'waiting_answer', updatedAtMs: 1500 },
    'task-run': { sessionId: 'task-run', title: '运行中', state: 'running', updatedAtMs: 1600,
      pendingRequest: { requestId: 'x', status: 'pending', ask: {} } },
    'task-error': { sessionId: 'task-error', title: '读取失败', state: 'waiting_answer', updatedAtMs: 1700 },
    'task-cross': {
      sessionId: 'task-cross', title: '跨任务', state: 'waiting_answer', updatedAtMs: 1800,
      pendingRequest: { requestId: 'cross_1', sessionId: 'other-task', kind: 'ask', status: 'pending', ask: {} },
    },
  };
  const query = createBunnyTaskQuery({
    tasks: {
      async listTasks() { assert.fail('inbox must not enumerate historical tasks'); },
      async listWaitingTasks() {
        return [
          { sessionId: 'task-ask', title: '提问任务', state: 'waiting_answer', updatedAtMs: 1200, space: { id: 'space-1', name: '默认空间' } },
          { sessionId: 'task-skipped', title: '跳过但可答', state: 'waiting_answer', updatedAtMs: 1100 },
          { sessionId: 'task-perm', title: '授权任务', state: 'waiting_approval', updatedAtMs: 1300 },
          { sessionId: 'task-answered', title: '已回答', state: 'waiting_approval', updatedAtMs: 1400 },
          { sessionId: 'task-noreq', title: '没有请求', state: 'waiting_answer', updatedAtMs: 1500 },
          { sessionId: 'task-run', title: '运行中', state: 'running', updatedAtMs: 1600 },
          { sessionId: 'task-error', title: '读取失败', state: 'waiting_answer', updatedAtMs: 1700 },
          { sessionId: 'task-cross', title: '跨任务', state: 'waiting_answer', updatedAtMs: 1800 },
          { sessionId: '../bad', state: 'waiting_answer' },
        ];
      },
      async getTask(sessionId) {
        if (sessionId === 'task-error') throw Error('bunny_task_unavailable');
        return views[sessionId];
      },
    },
    events,
    mainSessionId: 'root',
  });
  const pending = await query.listPendingRequests();
  assert.deepEqual(pending.map(entry => entry.task.sessionId), ['task-skipped', 'task-ask', 'task-perm']);
  const [skipped, ask, permission] = pending;
  assert.equal(skipped.task.title, '跳过但可答');
  assert.equal(skipped.request.kind, 'ask');
  assert.equal(skipped.request.status, 'skipped');
  assert.equal(skipped.request.question, '补充吗？');
  assert.equal(skipped.request.steps[0].multiple, true);
  assert.equal(skipped.request.permission, undefined);

  assert.equal(ask.task.space.name, '默认空间');
  assert.equal(ask.task.latestSeq, 1);
  assert.equal(ask.request.requestId, 'ask_1');
  assert.equal(ask.request.status, 'pending');
  assert.equal(ask.request.question, '选哪个？');
  assert.deepEqual(ask.request.steps, [{
    question: '选哪个？', multiple: false,
    options: [{ label: '甲', description: '第一个' }, { label: '乙' }],
  }]);

  assert.equal(permission.request.kind, 'permission');
  assert.equal(permission.request.permission.requestId, 'perm_1');
  assert.equal(permission.request.permission.action, 'deliver_file');
  assert.equal(permission.request.permission.risk, 'high');
  assert.equal(permission.request.permission.expiresAt, 5000);
  assert.deepEqual(permission.request.permission.steps ?? null, null);
  assert.equal(permission.request.steps.length, 1);
  const serialized = JSON.stringify(pending);
  for (const forbidden of ['TOP_SECRET_CONTENT', 'b'.repeat(64), 'targetVersion', 'source', 'params']) {
    assert.equal(serialized.includes(forbidden), false, 'projection strips ' + forbidden);
  }

  const failing = createBunnyTaskQuery({
    tasks: {
      async listTasks() { throw Error('bunny_task_unavailable'); },
      async getTask() { return undefined; },
    },
    events,
  });
  await assert.rejects(() => failing.listPendingRequests(), { message: 'bunny_task_unavailable' });
});

test('reopening SQLite preserves a user quote targeting one of two identical messages', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bunny-quote-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'events.sqlite');
  const db = new DatabaseSync(path);
  const quote = { role: 'user', text: 'same', messageId: 'first' };
  try {
    const events = createBunnyTaskEventStore({ rawDb: db });
    const recorder = createBunnyTaskEventRecorder({ events });
    for (const messageId of ['first', 'second']) {
      recorder.userMessage('job', { messageId, text: 'same' });
    }
    recorder.userMessage('job', { messageId: 'reply', text: 'ok', quote });
  } finally {
    db.close();
  }
  const reopened = new DatabaseSync(path);
  try {
    const store = createBunnyTaskEventStore({ rawDb: reopened });
    const page = store.list('job', { afterSeq: 2, limit: 1 });
    assert.deepEqual(page.events[0].payload.quote, quote);
    assert.equal(page.events[0].payload.messageId, 'reply');
  } finally {
    reopened.close();
  }
});
