// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assignmentPurpose, parseAssignmentPurpose, createAssignmentIndex,
  createOrReuseTask, createTaskFromMainMessage, attachSourceMessage,
  taskReportLinksOfMessage, taskMentionLinksOfMessage, linksFromMainMessage,
  mainMessagesForTask, locateTaskFromMainMessage, provenanceOfTask, auditTaskLinks,
} from '../model/associations.mjs';

function baseInput(overrides = {}) {
  return {
    taskId: 'mvs_1', mainSessionId: 'main', assignerSessionId: 'main',
    requestId: 'req-1', title: 'Fix login', createdAtMs: 1000, ...overrides,
  };
}

test('assignmentPurpose encodes and parses assigner session', () => {
  assert.equal(assignmentPurpose('main'), 'bunny-assignment:main');
  assert.deepEqual(parseAssignmentPurpose('bunny-assignment:main'), 'main');
  assert.equal(parseAssignmentPurpose('other:main'), undefined);
  assert.equal(parseAssignmentPurpose('bunny-assignment:'), undefined);
  assert.throws(() => assignmentPurpose(''), (error) => error.code === 'invalid_task');
});

test('createOrReuseTask is idempotent per assigner+requestId and rejects conflicts', () => {
  const index = createAssignmentIndex();
  const first = createOrReuseTask(index, baseInput());
  assert.equal(first.reused, false);
  assert.equal(first.task.purpose, 'bunny-assignment:main');
  assert.equal(first.task.sessionKind, 'conversation');
  assert.equal(first.task.parentSessionId, null);
  assert.equal(first.task.sourceMessageId, null);
  assert.equal(first.task.sourceTurnId, null);

  const second = createOrReuseTask(index, baseInput({ taskId: 'ignored-new-id' }));
  assert.equal(second.reused, true);
  assert.equal(second.task.taskId, 'mvs_1');
  assert.equal(index.byId.size, 1);

  assert.throws(
    () => createOrReuseTask(index, baseInput({ taskId: 'mvs_2', mainSessionId: 'other-main' })),
    (error) => error.code === 'request_id_conflict',
  );
  assert.throws(
    () => createOrReuseTask(createAssignmentIndex(), baseInput({ taskId: '' })),
    (error) => error.code === 'invalid_task',
  );
});

test('task created from a main message stores explicit source ids and links both ways', () => {
  const index = createAssignmentIndex();
  const sourceRow = { id: 'm1', role: 'user', turnId: 'main-t1', sessionId: 'main', text: ' запусти задачу ' };
  const created = createTaskFromMainMessage(index, sourceRow, {
    taskId: 'mvs_1', mainSessionId: 'main', assignerSessionId: 'main', requestId: 'req-1',
  });
  assert.equal(created.task.sourceMessageId, 'm1');
  assert.equal(created.task.sourceTurnId, 'main-t1');

  const reportRow = { id: 'r1', role: 'assistant', sessionId: 'main', meta: { taskReport: { taskId: 'mvs_1' } } };
  const mentionRow = { id: 'm2', role: 'assistant', sessionId: 'main', text: 'see [task](#bunny/task/mvs_1)' };
  const otherRow = { id: 'm3', role: 'user', sessionId: 'main', text: 'unrelated' };
  const rows = [sourceRow, otherRow, reportRow, mentionRow];
  const hits = mainMessagesForTask(created.task, rows);
  assert.deepEqual(hits.map((hit) => [hit.messageId, hit.kinds]), [
    ['m1', ['source']], ['r1', ['report']], ['m2', ['mention']],
  ]);

  const located = locateTaskFromMainMessage(reportRow, index);
  assert.equal(located.length, 1);
  assert.equal(located[0].taskId, 'mvs_1');
  assert.deepEqual(located[0].kinds, ['report']);
  assert.equal(located[0].known, true);

  const provenance = provenanceOfTask(created.task, rows);
  assert.equal(provenance.resolution, 'explicit-source');
  assert.equal(provenance.sourceFound, true);
  assert.deepEqual(provenance.reportMessageIds, ['r1']);
  assert.deepEqual(provenance.mentionMessageIds, ['m2']);
  assert.equal(provenance.jumpableFromMain, true);
});

test('task without sourceMessageId is never inferred from similar text or title', () => {
  const index = createAssignmentIndex();
  const { task } = createOrReuseTask(index, baseInput({ goal: 'Fix login', title: 'Fix login' }));
  const rows = [
    { id: 'm1', role: 'user', sessionId: 'main', text: 'Please fix login after the redirect bug' },
    { id: 'r1', role: 'assistant', sessionId: 'main', meta: { taskReport: { taskId: 'mvs_1' } } },
  ];
  const provenance = provenanceOfTask(task, rows);
  assert.equal(provenance.sourceFound, false);
  assert.equal(provenance.sourceMessageId, null);
  assert.equal(provenance.resolution, 'report-or-mention');
  assert.deepEqual(provenance.reportMessageIds, ['r1']);

  const noLinkRows = [{ id: 'm2', role: 'user', sessionId: 'main', text: 'Fix login please' }];
  const audit = auditTaskLinks(index, noLinkRows);
  assert.equal(audit.mainSessionOnly.length, 1);
  assert.equal(audit.mainSessionOnly[0].jumpableFromMain, false);
  assert.equal(locateTaskFromMainMessage(noLinkRows[0], index).length, 0);
});

test('attachSourceMessage refuses to overwrite a different source', () => {
  const index = createAssignmentIndex();
  const { task } = createOrReuseTask(index, baseInput());
  const first = attachSourceMessage(index, task.taskId, { id: 'm1', role: 'user', turnId: 't1' }, { nowMs: 2000 });
  assert.equal(first.changed, true);
  assert.equal(first.task.sourceMessageId, 'm1');
  assert.equal(first.task.revision, 2);
  assert.equal(index.byId.get(task.taskId).sourceMessageId, 'm1');

  const same = attachSourceMessage(index, task.taskId, { id: 'm1', role: 'user' }, { nowMs: 3000 });
  assert.equal(same.changed, false);
  assert.equal(same.task.revision, 2);

  assert.throws(
    () => attachSourceMessage(index, task.taskId, { id: 'm9', role: 'user' }),
    (error) => error.code === 'source_conflict',
  );
  assert.throws(
    () => createTaskFromMainMessage(index, { id: 'sys', role: 'system' }, baseInput({ taskId: 'mvs_9', requestId: 'r9' })),
    (error) => error.code === 'invalid_source_message',
  );
});

test('report metadata works for both meta.taskReport and hydrated top-level taskReport', () => {
  assert.deepEqual(
    taskReportLinksOfMessage({ id: 'r1', meta: { taskReport: { taskId: 'mvs_1' } } }),
    [{ kind: 'report', taskId: 'mvs_1' }],
  );
  assert.deepEqual(
    taskReportLinksOfMessage({ id: 'r2', taskReport: { taskId: 'mvs_1' } }),
    [{ kind: 'report', taskId: 'mvs_1' }],
  );
  assert.deepEqual(taskReportLinksOfMessage({ id: 'r3', meta: {} }), []);
  assert.deepEqual(
    linksFromMainMessage({ id: 'r4', meta: { taskReport: { taskId: 'mvs_1' } }, text: '[again](#bunny/task/mvs_1)' }),
    [{ kind: 'report', taskId: 'mvs_1', messageId: 'r4' }, { kind: 'mention', taskId: 'mvs_1', messageId: 'r4' }],
  );
});

test('bunny link mentions inside code spans or fences are not task links', () => {
  const inlineOnly = { id: 'm1', role: 'assistant', text: 'literal `[x](#bunny/task/mvs_1)` only' };
  assert.deepEqual(taskMentionLinksOfMessage(inlineOnly), []);
  const mixed = {
    id: 'm2', role: 'assistant',
    text: '[real](#bunny/task/mvs_1) and `[code](#bunny/task/mvs_2)`\n\n```\n[fenced](#bunny/task/mvs_3)\n```',
  };
  assert.deepEqual(taskMentionLinksOfMessage(mixed), [{ kind: 'mention', taskId: 'mvs_1' }]);
});

test('tasks with same requestId across different callers are independent', () => {
  const index = createAssignmentIndex();
  createOrReuseTask(index, baseInput({ taskId: 'mvs_1', assignerSessionId: 'main', requestId: 'same' }));
  const other = createOrReuseTask(index, baseInput({ taskId: 'mvs_2', assignerSessionId: 'child', requestId: 'same' }));
  assert.equal(other.reused, false);
  assert.equal(index.byId.size, 2);
  assert.equal(other.task.purpose, 'bunny-assignment:child');
  const rows = [
    { id: 'r1', role: 'assistant', sessionId: 'main', meta: { taskReport: { taskId: 'mvs_1' } } },
    { id: 'r2', role: 'assistant', sessionId: 'main', meta: { taskReport: { taskId: 'mvs_2' } } },
  ];
  assert.equal(mainMessagesForTask(index.byId.get('mvs_1'), rows).length, 1);
  assert.equal(mainMessagesForTask(index.byId.get('mvs_2'), rows).length, 1);
  const audit = auditTaskLinks(index, rows);
  assert.equal(audit.reportOrMentionOnly.length, 2);
});
