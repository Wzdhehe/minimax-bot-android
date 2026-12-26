// SPDX-License-Identifier: AGPL-3.0-only
// T09 多次压缩后的事实保留。
// 执行对象：移动端模块（真实产品函数）。
// 替身：node:sqlite 内存库；本地模拟模型按调用次数返回累积事实摘要；estimateBudget 返回合成预算。
// 真实产品函数：createContextCompactor.prepareTurn、createContextStore.getSummary/listNotes、
//   splitTurnsBySummary、buildContextBlock。
// 预期依据：官方多次压缩合并旧摘要/旧账本为 STATIC（docs 10：协议要求旧交接说明仍有效内容合并进新说明）；
//   移动端每次压缩把旧 summary 与 active notes 放入控制消息，并 CAS 推进 cutoff 与 version。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：连续三轮压缩中旧事实通过旧摘要进入控制消息并保留在最终摘要；账本条目在模型未重发时仍保留；
//   最终历史只保留 cutoff 之后的原始轮次，被覆盖的旧轮不再次注入；三轮 version/cutoff 依次推进。
// 不能证明：官方 TypeScript segment 协议运行时；真实模型对事实的忠实度；计费成本。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  SEGMENT_SUMMARY_HEADINGS, createContextCompactor, splitTurnsBySummary, buildContextBlock,
} from '../../../../runtime/minimax-bot-host/bunny-context-compaction.mjs';
import { createContextStore } from '../../../../runtime/minimax-bot-host/bunny-context-store.mjs';
import { model, makeTurns, summaryOutput, waitUntil } from './_lib.mjs';

const budget = { availableInputTokens: 20_000, triggerTokens: 4_500, retainedTargetTokens: 3_500 };

test('T09 three successive compactions keep earlier facts, notes and only the raw suffix', async () => {
  const db = new DatabaseSync(':memory:');
  const store = createContextStore({ db, now: () => 1000 });
  const facts = ['事实A：季度销售目标为 120 万元', '事实B：三月数据已核对', '事实C：报告已交付客户'];
  const requests = [];
  const compactor = createContextCompactor({
    store, now: () => 2000, estimateBudget: async () => budget,
    requestSummary: input => {
      const n = requests.length;
      requests.push(input);
      const ledger = n === 0 ? [{ op: 'add', kind: 'constraint', text: '约束A：只用中文汇报', source: 1 }] : [];
      return Promise.resolve(summaryOutput(SEGMENT_SUMMARY_HEADINGS, {
        first: '和用户沟通用的语言：中文\n目标：保留长期事实\n' + facts.slice(0, n + 1).join('\n'),
        ledger,
      }));
    },
  });
  let turns = makeTurns(100);
  let result = await compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '第一轮', historyComplete: true,
  });
  assert.equal(result.compaction.status, 'scheduled');
  await waitUntil(() => store.getSummary('s1')?.version === 1 && !compactor.hasInflight('s1'), { label: 'round 1' });
  const cutoff1 = store.getSummary('s1').cutoffTurnId;

  turns = [...turns, ...makeTurns(80, 100)];
  result = await compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '第二轮', historyComplete: true,
  });
  assert.equal(result.compaction.status, 'scheduled');
  await waitUntil(() => store.getSummary('s1')?.version === 2 && !compactor.hasInflight('s1'), { label: 'round 2' });
  const cutoff2 = store.getSummary('s1').cutoffTurnId;

  turns = [...turns, ...makeTurns(80, 180)];
  result = await compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '第三轮', historyComplete: true,
  });
  assert.equal(result.compaction.status, 'scheduled');
  await waitUntil(() => store.getSummary('s1')?.version === 3 && !compactor.hasInflight('s1'), { label: 'round 3' });

  assert.equal(requests.length, 3);
  assert.match(requests[1].messages.at(-1).content, /事实A：季度销售目标为 120 万元/);
  assert.match(requests[1].messages.at(-1).content, /约束A：只用中文汇报/);
  assert.match(requests[2].messages.at(-1).content, /事实A：季度销售目标为 120 万元/);
  assert.match(requests[2].messages.at(-1).content, /事实B：三月数据已核对/);
  assert.match(requests[2].messages.at(-1).content, /约束A：只用中文汇报/);

  const summary = store.getSummary('s1');
  assert.equal(summary.version, 3);
  assert.notEqual(cutoff1, cutoff2);
  assert.notEqual(cutoff2, summary.cutoffTurnId);
  for (const fact of facts) assert.ok(summary.summaryText.includes(fact), fact);
  assert.equal(summary.summaryText.split('事实A：季度销售目标为 120 万元').length - 1, 1, 'old fact is not duplicated');
  const notes = store.listNotes('s1');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, '约束A：只用中文汇报');

  const split = splitTurnsBySummary(turns, summary);
  assert.equal(split.cutoffFound, true);
  assert.ok(split.rawTurns.length > 0);
  assert.equal(split.rawTurns[0].turnId, 't' + (Number(summary.cutoffTurnId.slice(1)) + 1));
  const block = buildContextBlock({ summary, notes });
  assert.match(block[0].content, /事实C：报告已交付客户/);
  assert.match(block[0].content, /约束A：只用中文汇报/);
  const historyText = [...block, ...split.rawTurns.flatMap(turn => turn.messages)].map(m => m.content).join('\n');
  assert.doesNotMatch(historyText, /合成问题合成问题合成问题合成问题合成问题合成问题 0/, 'covered turn 0 is no longer injected');
  assert.ok(historyText.includes('合成问题合成问题合成问题合成问题合成问题合成问题 ' + (Number(summary.cutoffTurnId.slice(1)) + 1)), 'raw suffix starts at the turn after cutoff');
  assert.equal(turns.length, 260, 'raw turns stay in memory unchanged');
  await compactor.close();
  db.close();
});
