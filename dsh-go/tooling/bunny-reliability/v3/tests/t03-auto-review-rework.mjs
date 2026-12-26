// SPDX-License-Identifier: AGPL-3.0-only
// T03 自动复核与返工。
// 执行对象：移动端模块（真实产品函数）。
// 替身：node:sqlite 内存库；ask 为本地模拟复核模型；events.getTask/files 为合成任务投影；rework 记录器。
// 真实产品函数：createIndependentReview（bunny-workbench.mjs）、followupLedger（bunny-chief-evidence.mjs）。
// 预期依据：官方复核/返工路径为 STATIC（docs 03/04：独立无工具复核、verdict、自动返工与次数/证据约束）；
//   移动端 createIndependentReview 在 automatic+allowRework 下仅在 revise 且证据完整时调用一次 rework。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：自动复核把 revise 结论持久化并触发一次带证据哈希的返工；pass/不完整证据不返工；
//   claim 只表示已读、不改变结论；同一问题/同一证据的重复返工被 followupLedger 拒绝。
// 不能证明：官方 TypeScript 复核实现；真实模型判定质量；真实任务执行器对返工的完整排队（T04 另测）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createIndependentReview } from '../../../../runtime/minimax-bot-host/bunny-workbench.mjs';
import { followupLedger } from '../../../../tooling/android-node-probe/bunny-chief-evidence.mjs';

const flush = async () => { await new Promise(r => setImmediate(r)); await Promise.resolve(); };

function fixture(ask, { taskOverrides = {}, fileOverrides = {}, eventsOverrides, rework } = {}) {
  const db = new DatabaseSync(':memory:');
  const task = {
    sessionId: 'task-r1', turnId: 'turn-1', state: 'completed', latestSeq: 3,
    goal: '核对报价并给出结论', userWords: '请给出带来源的报价结论', doneWhen: ['给出报价与来源'],
    ...taskOverrides,
  };
  const file = { id: 'deliverable-1', name: 'report.md', version: 'v1', text: '报价 199 元。', ...fileOverrides };
  const events = {
    list: () => ({ events: eventsOverrides ?? [
      { type: 'message.user', payload: { text: '请给出带来源的报价结论' } },
      { type: 'message.assistant', payload: { turnId: 'turn-1', text: '报价为 199 元。' } },
    ] }),
  };
  return {
    db, task, file,
    review: createIndependentReview({
      db, events, getTask: async id => id === task.sessionId ? { ...task } : null,
      files: () => [file], ask, rework,
    }),
  };
}

test('T03 automatic review triggers one rework on revise and preserves the verdict receipt', async () => {
  const reworks = [];
  const f = fixture(async () => JSON.stringify({ verdict: 'revise', reason: '缺少报价的原始来源，请补充出处。' }), {
    rework: async (id, turnId, reason, valid, verdict, evidenceHash) => {
      reworks.push({ id, turnId, reason, valid: valid(), verdict, evidenceHash });
    },
  });
  await f.review.start(f.task.sessionId, f.task.turnId, {
    automatic: true, allowRework: true, wait: true,
  });
  assert.equal(reworks.length, 1, 'revise triggers exactly one automatic rework');
  assert.equal(reworks[0].id, 'task-r1');
  assert.equal(reworks[0].turnId, 'turn-1');
  assert.match(reworks[0].reason, /原始来源/);
  assert.equal(reworks[0].valid, true, 'rework guard is still valid inside the callback');
  assert.equal(reworks[0].verdict, 'revise');
  assert.match(reworks[0].evidenceHash, /^[0-9a-f]{64}$/);

  const status = f.review.status(f.task, [f.file]);
  assert.equal(status.verdict, 'revise');
  assert.equal(f.review.gate(f.task, [f.file]), 'unread');
  const rev = f.review.revision(f.task, [f.file]);
  const claimed = f.review.claim(f.task, rev);
  assert.equal(claimed.outcome, 'revise');
  assert.equal(claimed.reason, status.reason);
  assert.equal(f.review.gate(f.task, [f.file]), 'claimed', 'claim records receipt only');
  assert.equal(f.review.status(f.task, [f.file]).verdict, 'revise', 'claim never turns revise into pass');
  await f.review.close();
  f.db.close();
});

test('T03 pass and incomplete evidence do not create rework', async () => {
  const reworks = [];
  const passing = fixture(async () => JSON.stringify({ verdict: 'pass', reason: '结论与文件一致。' }), {
    rework: async (...args) => reworks.push(args),
  });
  await passing.review.start(passing.task.sessionId, passing.task.turnId, {
    automatic: true, allowRework: true, wait: true,
  });
  assert.equal(passing.review.status(passing.task, [passing.file]).verdict, 'pass');
  assert.equal(reworks.length, 0);
  await passing.review.close();
  passing.db.close();

  const partial = fixture(async () => JSON.stringify({ verdict: 'pass', reason: 'ok' }), {
    fileOverrides: { text: 'x'.repeat(1900) },
    rework: async (...args) => reworks.push(args),
  });
  await partial.review.start(partial.task.sessionId, partial.task.turnId, {
    automatic: true, allowRework: true, wait: true,
  });
  assert.equal(partial.review.status(partial.task, [partial.file]).verdict, 'partial', 'truncated evidence caps a pass at partial');
  assert.equal(reworks.length, 0, 'incomplete evidence never starts automatic rework');
  await partial.review.close();
  partial.db.close();
});

test('T03 followupLedger blocks the same issue and repeated evidence, and charges only accepted rework', () => {
  const db = new DatabaseSync(':memory:');
  let charges = 0;
  const reserve = followupLedger(db);
  reserve('task-r1', 'turn-1', '缺少报价的原始来源', () => { charges += 1; }, 'evidence-a');
  assert.equal(charges, 1);
  assert.throws(() => reserve('task-r1', 'turn-1', ' 缺少报价的原始来源。 ', () => { charges += 1; }, 'evidence-b'),
    /rework_already_requested/);
  assert.equal(charges, 1, 'normalized duplicate issue is rejected before charging');
  assert.throws(() => reserve('task-r1', 'turn-2', '缺少交付物核验', () => { charges += 1; }, 'evidence-a'),
    /rework_no_progress/);
  assert.equal(charges, 1, 'a new issue with identical evidence hash is rejected as no progress');
  reserve('task-r1', 'turn-2', '缺少交付物核验', () => { charges += 1; }, 'evidence-c');
  assert.equal(charges, 2);
  db.close();
});
