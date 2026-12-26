// SPDX-License-Identifier: AGPL-3.0-only
// T02 两个任务同时完成后的汇总。
// 执行对象：移动端模块（真实产品函数）。
// 替身：node:sqlite 内存库；postMessage 写入 preview_messages；assess 为本地模拟模型。
// 真实产品函数：createBunnyTaskReports、createChiefWake、buildBunnyTaskReportContext、selectReportContext。
// 预期依据：官方 report 汇总路径为 STATIC（docs 01/03）；移动端 createChiefWake 将同组同时到达的多份报告
//   合并为一批交给主助手 assess 一次，合并结论保存在该批最后一个 reportKey 下，并把两份报告都标记为已投递模型。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：同组两份完成报告进入同一批、只调用一次汇总模型、合并结论持久化、两份报告都标记 model_delivered；
//   无 group 时 selectReportContext 仍能把未投递报告组合为有界背景块。
// 不能证明：官方 TypeScript 汇总实现；真实模型输出质量；跨进程的请求唤醒投递。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createBunnyTaskReports, selectReportContext } from '../../../../runtime/minimax-bot-host/bunny-task-reports.mjs';
import { createChiefWake } from '../../../../tooling/android-node-probe/bunny-chief-wake.mjs';

const flush = async () => { await new Promise(r => setImmediate(r)); await Promise.resolve(); };

test('T02 two simultaneous task reports are combined into one assistant synthesis', async () => {
  const db = new DatabaseSync(':memory:');
  let clock = 50_000;
  db.exec("CREATE TABLE preview_messages (id TEXT PRIMARY KEY, meta TEXT NOT NULL)");
  db.exec('CREATE TABLE bunny_workbench (singleton INTEGER PRIMARY KEY, auto_wake INTEGER NOT NULL)');
  db.exec('INSERT INTO bunny_workbench VALUES (1,1)');
  const posted = [];
  const reports = createBunnyTaskReports({
    rawDb: db, mainSessionId: 'main-1', now: () => clock,
    readTask: async sessionId => ({
      task: { sessionId, title: sessionId === 'task-a' ? '汇总销售数据' : '整理客户反馈', state: 'completed' },
      events: [{ type: 'message.assistant', payload: { text: sessionId === 'task-a' ? '销售数据已汇总。' : '客户反馈已整理。' } }],
    }),
    postMessage: async message => {
      posted.push(message);
      db.prepare('INSERT OR REPLACE INTO preview_messages VALUES (?,?)').run(message.messageId, JSON.stringify({ taskReport: true }));
    },
  });
  const assessments = [];
  const wake = createChiefWake({
    db, main: 'main-1', now: () => clock,
    ready: async () => ({ providerId: 'synthetic', modelId: 'synthetic-main', apiFormat: 'openai-completions' }),
    scope: () => 'space-1',
    assess: async (model, batch, signal) => {
      assessments.push({ model: model.modelId, keys: batch.map(row => row.id), titles: batch.map(row => row.title), count: batch.length, aborted: signal.aborted });
      return '两件事都做完了：销售数据已汇总，客户反馈也已整理。';
    },
    markDelivered: keys => reports.markModelDelivered(keys),
  });
  wake.track('task-a', 'dispatch-1');
  wake.track('task-b', 'dispatch-1');
  clock = 50_100;
  const a = await reports.deliver({ sessionId: 'task-a', state: 'completed', dedupeKey: 'task:ended:round:a' });
  clock = 50_110;
  const b = await reports.deliver({ sessionId: 'task-b', state: 'completed', dedupeKey: 'task:ended:round:b' });
  await flush();
  assert.equal(posted.length, 2);
  assert.equal(reports.undelivered().length, 2, 'both reports await model delivery');

  // The pure projection helper also combines undelivered rows into one bounded block.
  const projected = selectReportContext(reports.undelivered());
  assert.equal(projected.keys.length, 2);
  assert.match(projected.text, /## 后台任务报告/);
  assert.match(projected.text, /task-a · completed/);
  assert.match(projected.text, /task-b · completed/);
  assert.match(projected.text, /合成|任务报告/);

  await wake.drain();
  assert.equal(assessments.length, 1, 'one synthesis call covers the whole simultaneous batch');
  assert.equal(assessments[0].count, 2);
  assert.deepEqual(assessments[0].keys.sort(), ['task-a', 'task-b']);
  assert.equal(assessments[0].aborted, false);
  assert.equal(wake.handles(a.reportKey), true);
  assert.equal(wake.handles(b.reportKey), true);
  const replies = [a.reportKey, b.reportKey].map(key => wake.reply(key)).filter(Boolean);
  assert.deepEqual(replies, ['两件事都做完了：销售数据已汇总，客户反馈也已整理。'], 'one combined reply is stored on the batch key');
  assert.equal(reports.undelivered().length, 0, 'the whole batch is marked delivered after synthesis');
  assert.deepEqual(reports.stats().total, 2);
  await wake.close();
  db.close();
});

test('T02 two reports stay separately deliverable when the model is unavailable', async () => {
  const db = new DatabaseSync(':memory:');
  const posted = [];
  const reports = createBunnyTaskReports({
    rawDb: db, mainSessionId: 'main-1', now: () => 60_000,
    readTask: async sessionId => ({
      task: { sessionId, title: sessionId, state: 'completed' },
      events: [{ type: 'message.assistant', payload: { text: '完成' } }],
    }),
    postMessage: async message => posted.push(message),
  });
  const a = await reports.deliver({ sessionId: 'task-x', state: 'completed', dedupeKey: 'r1' });
  const b = await reports.deliver({ sessionId: 'task-y', state: 'completed', dedupeKey: 'r2' });
  assert.equal(posted.length, 2);
  assert.notEqual(a.messageId, b.messageId);
  assert.equal(reports.undelivered().length, 2);
  // Both keys are accepted; marking one does not consume the other.
  assert.equal(reports.markModelDelivered([a.reportKey]), 1);
  assert.equal(reports.undelivered().length, 1);
  assert.equal(reports.undelivered()[0].reportKey, b.reportKey);
  assert.equal(reports.markModelDelivered([a.reportKey, b.reportKey]), 1);
  assert.equal(reports.undelivered().length, 0);
  db.close();
});
