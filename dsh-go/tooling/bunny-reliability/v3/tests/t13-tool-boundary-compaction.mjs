// SPDX-License-Identifier: AGPL-3.0-only
// T13 工具调用与结果跨压缩边界。
// 执行对象：移动端模块（真实产品函数）。
// 替身：合成 turns；estimateBudget 返回合成预算。
// 真实产品函数：planSegmentCompaction、normalizeTurnMessages、parseCompactionOutput、createContextCompactor。
// 预期依据：官方协议要求压缩不切断工具调用/结果配对（docs 10 §X04）；移动端 planSegmentCompaction 在
//   assistant.toolCall 与紧随其后的 tool.toolCallId 不匹配或缺失时停止推进 cutoff。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：完整工具配对可作为整轮被摘要覆盖并保留字段；不完整/错配的工具轮及之后内容保留在 raw suffix；
//   提交后的 splitTurnsBySummary 不会把工具调用和结果拆到摘要两侧；摘要正文拒绝工具标记。
// 不能证明：官方 TypeScript segment-rebuild 的真实行为；真实模型对工具结果摘要的忠实度。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planSegmentCompaction, normalizeTurnMessages, parseCompactionOutput, splitTurnsBySummary,
  SEGMENT_SUMMARY_HEADINGS,
} from '../../../../runtime/minimax-bot-host/bunny-context-compaction.mjs';
import { budget, model, makeTurns, makeTurn, summaryOutput } from './_lib.mjs';

function toolTurn(i, toolCallId = 'call-' + i) {
  const messages = [
    { role: 'user', content: '请读取文件 ' + i },
    { role: 'assistant', content: '', toolCall: { id: toolCallId, name: 'read', args: { path: 'f' + i } } },
    { role: 'tool', content: '文件内容 ' + i, name: 'read', toolCallId },
    { role: 'assistant', content: '已读取文件 ' + i },
  ];
  return {
    turnId: 't' + i, spaceId: null, userMsgId: 'u' + i, userContent: messages[0].content,
    assistantMsgIds: ['a' + i + '-0', 'a' + i + '-1'], assistantContent: messages[3].content,
    lastMsgId: 'a' + i + '-1', messages,
  };
}

test('T13 incomplete tool interaction stops the cutoff and remains in the raw suffix', () => {
  const broken = toolTurn(3, 'call-3');
  broken.messages = broken.messages.slice(0, 2); // assistant toolCall without its tool result
  const turns = [
    makeTurn(0), toolTurn(1), makeTurn(2), broken,
    ...Array.from({ length: 100 }, (_, index) => makeTurn(4 + index)),
  ];
  const plan = planSegmentCompaction({
    turns, storedSummary: null, activeNotes: [], budget, model, latestUserTokens: 5, historyComplete: true,
  });
  assert.equal(plan.needed, true);
  assert.equal(plan.feasible, true);
  assert.equal(plan.coveredTurnsCount, 3, 'turns 0..2 are covered; turn 3 with a dangling tool call is not');
  assert.equal(plan.cutoffTurnId, 't2');
  assert.equal(plan.remainingTurns[0].turnId, 't3');
  assert.deepEqual(plan.remainingTurns[0].messages, broken.messages);
  const normalized = normalizeTurnMessages(toolTurn(1));
  assert.equal(normalized[1].toolCall.id, 'call-1');
  assert.equal(normalized[2].toolCallId, 'call-1');
  assert.equal(normalized[2].name, 'read');
  assert.ok(plan.controlText.includes('[tool call read id=call-1 args='));
  assert.ok(plan.controlText.includes('[tool result read id=call-1]'));
  assert.ok(!plan.transcriptMessages.some(m => String(m.content).includes('call-3')), 'dangling call is not summarized');
});

test('T13 mismatched tool result also blocks coverage, and summaries reject tool markers', () => {
  const wrong = toolTurn(2, 'call-2');
  wrong.messages = [
    wrong.messages[0],
    wrong.messages[1],
    { role: 'tool', content: '错配结果', name: 'read', toolCallId: 'call-other' },
    wrong.messages[3],
  ];
  const turns = [makeTurn(0), makeTurn(1), wrong, ...Array.from({ length: 100 }, (_, i) => makeTurn(3 + i))];
  const plan = planSegmentCompaction({
    turns, storedSummary: null, activeNotes: [], budget, model, latestUserTokens: 5, historyComplete: true,
  });
  assert.equal(plan.feasible, true);
  assert.equal(plan.coveredTurnsCount, 2);
  assert.equal(plan.remainingTurns[0].turnId, 't2');
  assert.equal(plan.remainingTurns[0].messages[2].toolCallId, 'call-other');

  const split = splitTurnsBySummary(turns, {
    cutoffMsgId: plan.cutoffMsgId, cutoffTurnId: plan.cutoffTurnId,
  });
  assert.equal(split.cutoffFound, true);
  assert.equal(split.rawTurns[0].turnId, 't2');
  assert.equal(split.rawTurns[0].messages.length, 4, 'whole mismatched tool turn remains raw together');

  // A summary body containing tool-call syntax is rejected by the strict parser.
  const polluted = summaryOutput(SEGMENT_SUMMARY_HEADINGS).replace('已完成合成步骤。', '已完成 <tool_use id="x">');
  assert.throws(() => parseCompactionOutput(polluted, {
    maxChars: 4000, sourceCount: 5, activeNotes: [],
  }), /forbidden_marker/);
});
