// SPDX-License-Identifier: AGPL-3.0-only
// T14 压缩期间取消。
// 执行对象：移动端模块（真实产品函数）。
// 替身：node:sqlite 内存库；requestSummary 为可控的挂起模型（在 abort 后故意返回“部分输出”）；
//   estimateBudget 返回合成预算。
// 真实产品函数：createContextCompactor.prepareTurn/abort/hasInflight、createContextStore.getSummary/listNotes。
// 预期依据：官方取消/中止压缩为 STATIC（docs 10 §X03：取消请求不得提交部分摘要）；移动端后台压缩监听
//   abort signal，取消后丢弃迟到输出、保留旧摘要与账本，且不自动重试。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：压缩在飞时 abort 会中止 requestSummary signal 且不提交部分输出；旧摘要/账本保持不变；
//   已预先取消的 turn signal 直接拒绝 bunny_turn_closed 且不发起摘要请求；取消后的下一次正常请求可以重新压缩。
// 不能证明：官方 TypeScript segment coordinator 的取消语义；真实模型/网络层取消细节。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  createContextCompactor, SEGMENT_SUMMARY_HEADINGS,
} from '../../../../runtime/minimax-bot-host/bunny-context-compaction.mjs';
import { createContextStore } from '../../../../runtime/minimax-bot-host/bunny-context-store.mjs';
import { model, makeTurns, summaryOutput, deferred, waitUntil, budget } from './_lib.mjs';

const wideBudget = { availableInputTokens: 20_000, triggerTokens: 4_500, retainedTargetTokens: 3_500 };

test('T14 abort during background compaction discards late output and preserves prior state', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createContextStore({ db, now: () => 1000 });
  const turns = makeTurns(100);
  // Seed a committed summary + note to verify preserving prior state.
  let idSeq = 0;
  const seededStore = createContextStore({ db, now: () => 1000, createId: () => 'seed_' + (++idSeq) });
  seededStore.commitCompaction({
    sessionId: 's1', expectedVersion: 0, expectedCutoffMsgId: null,
    cutoffMsgId: 'a0', cutoffTurnId: 't0', coveredTurns: ['u0'],
    summaryText: '## 目标与当前话题\n旧摘要不可丢', sourceFingerprint: 'fp', summaryModel: 'synthetic/main',
    summaryBudgetTokens: 512, nowMs: 1500,
    notes: [{ op: 'add', kind: 'constraint', text: '旧约束', sourceMsgIds: ['u0'] }],
  });
  const started = deferred();
  const signals = [];
  let calls = 0;
  const committed = [];
  const compactor = createContextCompactor({
    store, now: () => 2000, onCommitted: (id, summary) => committed.push(summary.version),
    estimateBudget: async () => wideBudget,
    requestSummary: input => {
      calls += 1;
      signals.push(input.signal);
      if (calls === 1) {
        started.resolve();
        return new Promise(resolve => {
          input.signal.addEventListener('abort', () => resolve(summaryOutput(SEGMENT_SUMMARY_HEADINGS, {
            first: '和用户沟通用的语言：中文\n不应提交的部分输出',
            ledger: [{ op: 'add', kind: 'constraint', text: '不应提交的约束', source: 1 }],
          })), { once: true });
        });
      }
      return Promise.resolve(summaryOutput(SEGMENT_SUMMARY_HEADINGS, {
        first: '和用户沟通用的语言：中文\n取消后的新摘要',
      }));
    },
  });
  const first = await compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '触发压压缩', historyComplete: true,
  });
  assert.equal(first.compaction.status, 'scheduled');
  assert.equal(compactor.hasInflight('s1'), true);
  await started.promise;
  assert.equal(calls, 1);
  const aborted = compactor.abort('s1');
  assert.equal(aborted, true);
  assert.equal(signals[0].aborted, true);
  await waitUntil(() => !compactor.hasInflight('s1'), { label: 'aborted compaction settled' });
  assert.equal(committed.length, 0, 'no summary was committed');
  assert.equal(calls, 1, 'abort does not trigger an automatic retry');
  const summary = store.getSummary('s1');
  assert.equal(summary.version, 1);
  assert.ok(summary.summaryText.includes('旧摘要不可丢'));
  const notes = store.listNotes('s1');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, '旧约束');
  assert.equal(compactor.abort('s1'), false);

  // A later turn can compact normally; the aborted late output never appears.
  const second = await compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '取消后继续', historyComplete: true,
  });
  assert.equal(second.compaction.status, 'scheduled');
  await waitUntil(() => store.getSummary('s1')?.version === 2 && !compactor.hasInflight('s1'), { label: 'second commit' });
  assert.equal(calls, 2);
  assert.ok(store.getSummary('s1').summaryText.includes('取消后的新摘要'));
  assert.equal(store.getSummary('s1').summaryText.includes('不应提交的部分输出'), false);
  assert.deepEqual(store.listNotes('s1').map(n => n.text), ['旧约束']);

  // A pre-aborted turn signal rejects before any paid summary request.
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '已取消', signal: controller.signal, historyComplete: true,
  }), /bunny_turn_closed/);
  assert.equal(calls, 2);
  await compactor.close();
  db.close();
});
