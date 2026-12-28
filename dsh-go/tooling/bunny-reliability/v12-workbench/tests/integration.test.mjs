// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAssignmentIndex, createTaskFromMainMessage, provenanceOfTask,
  locateTaskFromMainMessage, mainMessagesForTask,
} from '../model/associations.mjs';
import { normalizeQuote, markQuoteDeleted } from '../model/quotes.mjs';
import { QueueController } from '../model/queue.mjs';
import { taskHasUnread, advanceTaskSeenSeq, createFoldMemory } from '../model/experience.mjs';
import { reportRoundAfterRestart } from '../model/queue.mjs';

test('main task flow keeps provenance from source message through steer and report', () => {
  const index = createAssignmentIndex();
  const source = { id: 'm-main-1', role: 'user', turnId: 'main-t1', sessionId: 'main', text: '请修复构建' };
  const { task } = createTaskFromMainMessage(index, source, {
    taskId: 'mvs_task', mainSessionId: 'main', assignerSessionId: 'main',
    requestId: 'req-main-1', title: '修复构建', createdAtMs: 100,
  });

  const queue = new QueueController({ capacity: 1 });
  queue.addTask({ taskId: task.taskId });
  queue.pump();
  const guidance = queue.append({
    taskId: task.taskId, requestId: 'guide-1', text: '顺便更新文档', preferSteering: true,
    expectedVersion: queue.version(task.taskId),
  });
  assert.equal(guidance.advanced, true);
  queue.beginTool(task.taskId);
  assert.deepEqual(queue.takeSteering(task.taskId), []);
  queue.endTool(task.taskId);
  assert.deepEqual(queue.takeSteering(task.taskId), ['顺便更新文档']);
  queue.finishRound(task.taskId);
  assert.equal(queue.tasks.get(task.taskId).state, 'completed');

  const reportRow = { id: 'm-report-1', role: 'assistant', sessionId: 'main', meta: { taskReport: { taskId: task.taskId, state: 'completed' } } };
  const mentionRow = { id: 'm-mention-1', role: 'assistant', sessionId: 'main', text: '已完成 [任务](#bunny/task/mvs_task)' };
  const mainRows = [source, reportRow, mentionRow];

  assert.deepEqual(mainMessagesForTask(task, mainRows).map((hit) => hit.kinds), [
    ['source'], ['report'], ['mention'],
  ]);
  const provenance = provenanceOfTask(task, mainRows);
  assert.equal(provenance.resolution, 'explicit-source');
  assert.equal(provenance.jumpableFromMain, true);
  assert.equal(locateTaskFromMainMessage(reportRow, index)[0].taskId, 'mvs_task');

  // Quote cleanup across a copy after deletion.
  const quote = normalizeQuote({ role: 'assistant', text: '已完成' });
  const rows = [
    { id: 'm-a', quote: { role: 'assistant', text: '已完成' } },
    { id: 'm-b', quote: { role: 'assistant', text: ' 已完成 ' } },
  ];
  const cleaned = markQuoteDeleted(rows, quote, 'm-a');
  assert.deepEqual(cleaned.changedIds, ['m-b']);
  assert.equal(cleaned.rows[1].quoteDeleted, true);

  // Side-bar unread badge uses task latestSeq vs local seenSeq.
  assert.equal(taskHasUnread({ latestSeq: 7, seenSeq: 6 }), true);
  assert.equal(advanceTaskSeenSeq(6, 7), 7);
  assert.equal(taskHasUnread({ latestSeq: 7, seenSeq: 7 }), false);

  // Ephemeral fold state does not survive widget rebuild.
  const fold = createFoldMemory();
  fold.toggle('m-main-1');
  assert.equal(createFoldMemory().isExpanded('m-main-1'), false);
});

test('restart after steer and running orphan never replays the interrupted turn', () => {
  const queue = new QueueController({ capacity: 1 });
  queue.addTask({ taskId: 'T1', orderMs: 1 });
  queue.addTask({ taskId: 'T2', orderMs: 2 });
  queue.pump();
  const turnId = queue.tasks.get('T1').currentRound.turnId;
  queue.append({ taskId: 'T1', requestId: 'guide', text: 'more guidance', preferSteering: true, expectedVersion: 'v' });
  queue.takeSteering('T1');
  queue.append({ taskId: 'T1', requestId: 'pending', text: 'after turn' });

  const restored = QueueController.fromState(queue.exportState());
  const summary = restored.restoreAfterRestart({ turnStatus: { [turnId]: 'failed' } });
  assert.equal(summary.failed, 1);
  assert.equal(restored.tasks.get('T1').state, 'failed');
  assert.equal(restored.tasks.get('T1').error, 'bunny_task_interrupted');
  assert.equal(restored.tasks.get('T1').inputs.find((input) => input.requestId === 'guide').state, 'failed');
  assert.equal(restored.tasks.get('T1').inputs.find((input) => input.requestId === 'pending').state, 'held');
  assert.equal(restored.tasks.get('T2').state, 'running');
  assert.equal(restored.events.filter((event) => event.type === 'round.started' && event.taskId === 'T1').length, 0);
  assert.deepEqual(reportRoundAfterRestart('failed'), { state: 'failed', rerun: false });
});
