// SPDX-License-Identifier: AGPL-3.0-only
// T08 工作账本增量更新。
// 执行对象：移动端模块（真实产品函数）。
// 替身：node:sqlite 内存库；requestSummary 为本地模拟模型，按轮次返回协议输出；
//   estimateBudget 返回合成预算。
// 真实产品函数：createContextCompactor.prepareTurn、parseCompactionOutput（经 compactor 内部调用）、
//   createContextStore.listNotes/getSummary/commitCompaction、buildContextBlock。
// 预期依据：官方 ledger_delta 增量协议为 STATIC（docs 06/10：add/update/close、source 引用、跨压缩保持条目）；
//   移动端压缩器把五段摘要与 ledger_delta 一起严格解析后原子提交到 bunny_context_notes。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：首次压缩新增 5 类账本条目并记录来源消息 id；第二次压缩能 update/close 既有条目并新增条目；
//   关闭条目退出 active 列表但保留历史；更新合并来源；摘要与 active 账本可注入下一轮上下文；原始 turns 不被改写。
// 不能证明：官方 TypeScript segment 事务实现；真实模型能否稳定遵守 ledger_delta 协议；跨重启恢复（T15 另测）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  SEGMENT_SUMMARY_HEADINGS, createContextCompactor, buildContextBlock,
} from '../../../../runtime/minimax-bot-host/bunny-context-compaction.mjs';
import { createContextStore } from '../../../../runtime/minimax-bot-host/bunny-context-store.mjs';
import { model, makeTurns, summaryOutput, waitUntil } from './_lib.mjs';

// Synthetic budget: large enough that prepareTurn schedules one background
// compaction instead of entering the synchronous hard-cap loop.
const budget = { availableInputTokens: 20_000, triggerTokens: 4_500, retainedTargetTokens: 3_500 };

test('T08 ledger_delta adds entries, then updates and closes them incrementally across compactions', async () => {
  const db = new DatabaseSync(':memory:');
  let idSeq = 0;
  const store = createContextStore({ db, now: () => 1000, createId: () => 'note_' + (++idSeq) });
  const requests = [];
  const compactor = createContextCompactor({
    store,
    now: () => 2000,
    estimateBudget: async () => budget,
    requestSummary: input => {
      requests.push(input);
      if (requests.length === 1) {
        return Promise.resolve(summaryOutput(SEGMENT_SUMMARY_HEADINGS, {
          first: '和用户沟通用的语言：中文\n目标：汇总季度销售并给出决策',
          ledger: [
            { op: 'add', kind: 'constraint', text: '始终用中文汇报', source: 1 },
            { op: 'add', kind: 'correction', text: '金额单位使用万元', source: 2 },
            { op: 'add', kind: 'open_question', text: '是否需要按区域拆分', source: 1 },
            { op: 'add', kind: 'decision', text: '采用三月数据作为口径', source: 2 },
            { op: 'add', kind: 'artifact_ref', text: '报告草稿 v1', source: 1 },
          ],
        }));
      }
      return Promise.resolve(summaryOutput(SEGMENT_SUMMARY_HEADINGS, {
        first: '和用户沟通用的语言：中文\n目标：汇总季度销售并给出决策\n补充：已确认按区域拆分',
        ledger: [
          { op: 'update', id: 'note_1', text: '始终用中文汇报，并附上数据来源', source: 1 },
          { op: 'close', id: 'note_3', reason: 'answered', note: '用户确认按区域拆分', source: 1 },
          { op: 'add', kind: 'decision', text: '按区域拆分展示', source: 2 },
        ],
      }));
    },
  });
  const turns = makeTurns(100);
  const first = await compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '开始整理', historyComplete: true,
  });
  assert.equal(first.compaction.status, 'scheduled');
  await waitUntil(() => store.getSummary('s1')?.version === 1 && !compactor.hasInflight('s1'), { label: 'first commit' });
  let active = store.listNotes('s1');
  assert.equal(active.length, 5);
  const byKind = Object.fromEntries(active.map(note => [note.kind, note]));
  assert.equal(byKind.constraint.text, '始终用中文汇报');
  assert.equal(byKind.correction.text, '金额单位使用万元');
  assert.equal(byKind.open_question.text, '是否需要按区域拆分');
  assert.equal(byKind.decision.text, '采用三月数据作为口径');
  assert.equal(byKind.artifact_ref.text, '报告草稿 v1');
  assert.deepEqual(byKind.constraint.sourceMsgIds, ['u0']);
  assert.deepEqual(byKind.correction.sourceMsgIds, ['a0']);
  const ids = active.map(note => note.id).sort();
  assert.deepEqual(ids, ['note_1', 'note_2', 'note_3', 'note_4', 'note_5']);

  // Second compaction: the control message offered to the model must contain
  // the current active note ids; the model updates note_1, closes note_3 and
  // adds a new decision.
  const extended = [...turns, ...makeTurns(80, 100)];
  const second = await compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns: extended, latestUser: '继续整理', historyComplete: true,
  });
  assert.equal(second.compaction.status, 'scheduled');
  await waitUntil(() => store.getSummary('s1')?.version === 2 && !compactor.hasInflight('s1'), { label: 'second commit' });
  const control = requests[1].messages.at(-1).content;
  assert.match(control, /id=note_1 kind=constraint/);
  assert.match(control, /旧交接摘要/);

  active = store.listNotes('s1');
  const all = store.listNotes('s1', { includeClosed: true });
  assert.equal(active.length, 5, 'one updated + one new added, one closed removed');
  const updated = active.find(note => note.id === 'note_1');
  assert.equal(updated.text, '始终用中文汇报，并附上数据来源');
  assert.ok(updated.sourceMsgIds.includes('u0'));
  assert.ok(updated.sourceMsgIds.length >= 2, 'update merges prior and new source ids');
  assert.equal(active.some(note => note.id === 'note_3'), false);
  const closed = all.find(note => note.id === 'note_3');
  assert.equal(closed.status, 'closed');
  assert.equal(closed.closeReason, 'answered');
  assert.equal(closed.closeNote, '用户确认按区域拆分');
  assert.ok(active.some(note => note.kind === 'decision' && note.text === '按区域拆分展示'));

  const summary = store.getSummary('s1');
  assert.ok(summary.summaryText.includes('已确认按区域拆分'));
  const block = buildContextBlock({ summary, notes: active });
  assert.equal(block.length, 1);
  assert.match(block[0].content, /<bunny-context-summary>/);
  assert.match(block[0].content, /始终用中文汇报，并附上数据来源/);
  assert.match(block[0].content, /按区域拆分展示/);
  assert.doesNotMatch(block[0].content, /是否需要按区域拆分/, 'closed question is not injected');
  assert.equal(extended.length, 180, 'raw turns remain untouched in place');
  assert.equal(turns.length, 100);
  await compactor.close();
  db.close();
});
