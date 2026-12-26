// SPDX-License-Identifier: AGPL-3.0-only
// T01 主助手任务完成后主动汇报。
// 执行对象：移动端模块（真实产品函数，未重新实现官方算法）。
// 替身：node:sqlite 内存库；postMessage/readTask 记录器；summarize 作为本地模拟模型。
// 真实产品函数：createBunnyTaskReports、buildBunnyTaskReport、createReportWake。
// 预期依据：官方 report/wake 路径为 STATIC 证据（docs/research/bunny-deep-audit-v3/01、03）；移动端真实链路
//   task 终态 -> 报告消息写入主聊天 -> createReportWake 领取报告并生成主助手口头摘要 -> 保存回复。
// 证据等级：EXECUTED_MOBILE（官方 TypeScript 模块缺少 workspace node_modules/构建，无法独立运行，保留 STATIC）。
// 能证明：移动端终态报告会写入主聊天，唤醒处理器生成并持久化一条口头汇报；重复事件只汇报一次；模型失败有兜底。
// 不能证明：官方 TypeScript 报告/唤醒实现的运行时行为；真实设备通知与前端展示；官方同场景结果。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createBunnyTaskReports, buildBunnyTaskReport, createReportWake } from '../../../../runtime/minimax-bot-host/bunny-task-reports.mjs';

test('T01 task completion writes a main-chat report and wakes the assistant exactly once', async () => {
  const db = new DatabaseSync(':memory:');
  let clock = 10_000;
  const posted = [];
  const summaries = [];
  let wake;
  const reports = createBunnyTaskReports({
    rawDb: db,
    mainSessionId: 'main-1',
    now: () => clock,
    readTask: async sessionId => ({
      task: { sessionId, title: '汇总月度报表', state: 'completed', space: { name: '资料空间' } },
      events: [
        { type: 'artifact.delivered', seq: 1, payload: { artifactId: 'f1', name: 'report.md', folder: '报告', size: 2048, created: true } },
        { type: 'message.assistant', payload: { text: '已按月份汇总并生成报告。' } },
      ],
    }),
    postMessage: async message => { posted.push(message); },
    onDelivered: row => wake?.enqueue(row),
  });
  wake = createReportWake({
    db,
    mainSessionId: 'main-1',
    now: () => clock,
    busy: () => false,
    summarize: async (row, signal) => {
      summaries.push({ key: row.reportKey, state: row.state, text: row.text, aborted: signal.aborted });
      return '报表已经做好了，我给你汇总一下：报告在资料空间里。';
    },
  });
  const input = { sessionId: 'task-1', state: 'completed', dedupeKey: 'task:ended:round:r1' };
  const delivered = await reports.deliver(input);
  assert.equal(delivered.delivered, true);
  assert.equal(posted.length, 1, 'one report message is written to the main chat');
  assert.equal(posted[0].sessionId, 'main-1');
  assert.equal(posted[0].taskSessionId, 'task-1');
  assert.match(posted[0].text, /## 任务报告：汇总月度报表/);
  assert.match(posted[0].text, /已按月份汇总并生成报告/);

  await wake.drain();
  assert.equal(summaries.length, 1, 'the assistant wake calls the model once');
  assert.equal(summaries[0].state, 'completed');
  assert.match(summaries[0].text, /report\.md/);
  assert.equal(wake.reply(delivered.reportKey), '报表已经做好了，我给你汇总一下：报告在资料空间里。');
  assert.equal(wake.revision(), 1);

  // A repeated terminal event or a process that re-drains the same DB row must
  // not create a second report message or a second paid summary call.
  const repeated = await reports.deliver(input);
  assert.equal(repeated.delivered, true);
  assert.equal(posted.length, 1, 'the report key is deduplicated');
  const wakeAfterRestart = createReportWake({
    db, mainSessionId: 'main-1', now: () => clock, busy: () => false,
    summarize: async () => { throw Error('must not re-summarize a claimed report'); },
  });
  wakeAfterRestart.enqueue(delivered.report);
  await wakeAfterRestart.drain();
  assert.equal(summaries.length, 1);
  assert.equal(wakeAfterRestart.reply(delivered.reportKey), wake.reply(delivered.reportKey));
  await wake.close();
  await wakeAfterRestart.close();
  db.close();
});

test('T01 report wake keeps a truthful fallback when the summary model fails or is busy', async () => {
  const db = new DatabaseSync(':memory:');
  const reports = createBunnyTaskReports({
    rawDb: db, mainSessionId: 'main-1', now: () => 20_000,
    readTask: async sessionId => ({
      task: { sessionId, title: '整理数据', state: 'completed' },
      events: [{ type: 'message.assistant', payload: { text: '数据已整理完成。' } }],
    }),
    postMessage: async () => {},
  });
  let busy = true;
  let calls = 0;
  const wake = createReportWake({
    db, mainSessionId: 'main-1', now: () => 20_000, busy: () => busy,
    summarize: async () => { calls += 1; throw Error('model_unavailable'); },
  });
  const delivered = await reports.deliver({ sessionId: 'task-2', state: 'completed', dedupeKey: 'round:r1' });
  wake.enqueue(delivered.report);
  await wake.drain();
  assert.equal(calls, 0, 'busy main chat defers the wake');
  busy = false;
  await wake.drain();
  assert.equal(calls, 1);
  assert.equal(wake.reply(delivered.reportKey), '任务已完成。数据已整理完成。');
  await wake.close();
  db.close();
});
