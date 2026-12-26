// SPDX-License-Identifier: AGPL-3.0-only
// T12 上下文预算不足。
// 执行对象：移动端模块（真实产品函数）。
// 替身：node:sqlite 内存库；estimateBudget 返回合成极小预算；无模型调用（requestSummary 应不被触发）。
// 真实产品函数：computeContextBudget / resolveRequestOutputLimit / resolveOutputLimit /
//   planSegmentCompaction / createContextCompactor.prepareTurn。
// 预期依据：官方预算不足与硬上限处理为 STATIC（docs 10/11）；移动端在只能容纳固定提示词之外没有空间时抛
//   context_window_too_small，压缩输入本身超限时返回 not_feasible/summary_input_too_large 并回退原始历史。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：固定成本（system/tools/输出预留/安全边界）超过窗口或最新用户消息超限时预算函数明确报错；
//   请求输出上限剩余不足时明确报错；不支持的 API 协议明确报错；压缩输入超限时不调用摘要模型、不提交摘要，
//   prepareTurn 返回 not_feasible 并保留原始 turns。
// 不能证明：官方 TypeScript 同场景错误码与 UI 提示；真实 executor 把错误转成用户消息的端到端渲染。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  computeContextBudget, resolveRequestOutputLimit, resolveOutputLimit,
} from '../../../../runtime/minimax-bot-host/bunny-context-budget.mjs';
import {
  planSegmentCompaction, summaryBudgetTokensFor, createContextCompactor, SEGMENT_SUMMARY_HEADINGS,
} from '../../../../runtime/minimax-bot-host/bunny-context-compaction.mjs';
import { createContextStore } from '../../../../runtime/minimax-bot-host/bunny-context-store.mjs';
import { model } from './_lib.mjs';

test('T12 fixed costs and latest user input beyond the window fail with context_window_too_small', () => {
  const tiny = { providerId: 'p', modelId: 'm', apiFormat: 'openai-completions', contextWindow: 5000, maxTokens: 1000, effort: 'none' };
  assert.throws(() => computeContextBudget({
    model: tiny, effort: 'none', system: 'a'.repeat(9000), tools: [], attachments: null, latestUser: 'hi',
  }), /context_window_too_small/);
  assert.throws(() => computeContextBudget({
    model: tiny, effort: 'none', system: '', tools: [], attachments: null, latestUser: 'a'.repeat(9000),
  }), /context_window_too_small/);
  assert.throws(() => computeContextBudget({
    model: { ...tiny, contextWindow: 1000 }, effort: 'none', latestUser: 'hi',
  }), /context_window_too_small/);
  assert.throws(() => resolveRequestOutputLimit({
    model: tiny, effort: 'none', estimatedInputTokens: 5000,
  }), /context_window_too_small/);
  assert.throws(() => resolveOutputLimit({ model: { ...model, apiFormat: 'unknown-protocol' }, effort: 'none' }),
    /bunny_format_unsupported/);
  assert.equal(summaryBudgetTokensFor(0), 1);
  assert.equal(summaryBudgetTokensFor(100), 25, 'summary budget is capped at 25% of available input');
});

test('T12 oversized compaction input is not feasible and never calls the summary model', async () => {
  const headings = SEGMENT_SUMMARY_HEADINGS;
  const huge = '超'.repeat(120_000);
  const turns = [{
    turnId: 't0', spaceId: null, userMsgId: 'u0', userContent: huge,
    assistantMsgIds: ['a0'], assistantContent: '', lastMsgId: 'a0',
    messages: [{ role: 'user', content: huge }],
  }];
  const tightBudget = { availableInputTokens: 2000, triggerTokens: 1500, retainedTargetTokens: 1000 };
  const plan = planSegmentCompaction({ turns, storedSummary: null, activeNotes: [], budget: tightBudget, model, latestUserTokens: 10, historyComplete: true });
  assert.ok(plan.currentTokens > plan.triggerTokens);
  assert.equal(plan.needed, false, 'a single giant turn cannot be split away from itself');
  assert.equal(plan.reason, 'nothing_to_compact');

  const db = new DatabaseSync(':memory:');
  const store = createContextStore({ db, now: () => 1000 });
  let summaryCalls = 0;
  const compactor = createContextCompactor({
    store, now: () => 2000,
    estimateBudget: async () => tightBudget,
    requestSummary: async () => { summaryCalls += 1; throw Error('must not call summary on infeasible input'); },
  });
  const result = await compactor.prepareTurn({
    sessionId: 's1', spaceId: null, model, turns, latestUser: '继续', historyComplete: true,
  });
  assert.equal(result.compaction.status, 'not_feasible');
  assert.equal(result.compaction.reason, 'summary_input_too_large');
  assert.equal(summaryCalls, 0, 'no paid summary request is issued');
  assert.equal(store.getSummary('s1'), null);
  assert.equal(result.history.length, 1);
  assert.equal(result.history[0].content, huge, 'raw history remains available as fallback');
  await compactor.close();
  db.close();
  // Imported for parity with the other context tests; headings stay the
  // official five-section order used by the protocol parser.
  assert.equal(headings.length, 5);
});
