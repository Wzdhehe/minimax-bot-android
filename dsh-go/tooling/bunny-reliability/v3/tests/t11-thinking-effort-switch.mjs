// SPDX-License-Identifier: AGPL-3.0-only
// T11 思考强度切换。
// 执行对象：移动端模块（真实产品函数）。
// 替身：无外部依赖；合成模型参数（contextWindow 128000、maxTokens 1024）。
// 真实产品函数：normalizeEffort / thinkingReserveForRank / computeContextBudget /
//   resolveOutputLimit / createUsageAnchorStore。
// 预期依据：官方 thinking-effort 排位与 adjustMaxTokensForThinking 为 STATIC（docs 11）；移动端按排位预留
//   thinking reserve，强度越高 planning 可用输入越少；usage anchor 键包含 effort，切换强度后旧锚点不命中。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：effort 规范化与排位映射（off/none/minimal/low/medium/high/xhigh/max）；思考预留随强度增加并封顶；
//   预算 availableInput/trigger 随思考预留下降；resolveOutputLimit 反映当前 effort；切换 effort 不复用旧锚点。
// 不能证明：官方 TypeScript 动态 max_tokens 调整与真实 provider 对 effort 的处理；真实模型输出质量。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeEffort, thinkingReserveForRank, computeContextBudget, resolveOutputLimit,
  createUsageAnchorStore, hashMessages,
} from '../../../../runtime/minimax-bot-host/bunny-context-budget.mjs';

const model = {
  providerId: 'synthetic', modelId: 'synthetic-effort', apiFormat: 'anthropic-messages',
  contextWindow: 128_000, maxTokens: 1024,
};
const system = '系统提示词';
const tools = [{ type: 'function', function: { name: 'read', description: '读取', parameters: { type: 'object' } } }];

test('T11 effort ranks map to reserves and change the planning budget', () => {
  assert.deepEqual(normalizeEffort(undefined), { effort: undefined, rank: 1, thinkingReserveTokens: 0 });
  assert.deepEqual(normalizeEffort('off'), { effort: 'off', rank: 1, thinkingReserveTokens: 0 });
  assert.deepEqual(normalizeEffort('none'), { effort: 'none', rank: 1, thinkingReserveTokens: 0 });
  assert.deepEqual(normalizeEffort('minimal'), { effort: 'minimal', rank: 3, thinkingReserveTokens: 1024 });
  assert.deepEqual(normalizeEffort('low'), { effort: 'low', rank: 4, thinkingReserveTokens: 2048 });
  assert.deepEqual(normalizeEffort('medium'), { effort: 'medium', rank: 5, thinkingReserveTokens: 8192 });
  assert.deepEqual(normalizeEffort('high'), { effort: 'high', rank: 6, thinkingReserveTokens: 16384 });
  assert.deepEqual(normalizeEffort('xhigh'), { effort: 'xhigh', rank: 7, thinkingReserveTokens: 16384 });
  assert.deepEqual(normalizeEffort('max'), { effort: 'max', rank: 8, thinkingReserveTokens: 16384 });
  assert.deepEqual(normalizeEffort('turbo-unknown'), { effort: 'turbo-unknown', rank: 5, thinkingReserveTokens: 8192 });
  assert.equal(thinkingReserveForRank(1), 0);
  assert.equal(thinkingReserveForRank(3), 1024);
  assert.equal(thinkingReserveForRank(4), 2048);
  assert.equal(thinkingReserveForRank(5), 8192);
  assert.equal(thinkingReserveForRank(100), 16384);

  const efforts = ['none', 'low', 'medium', 'high', 'max'];
  const budgets = efforts.map(effort => computeContextBudget({
    model, effort, system, tools, attachments: null, latestUser: '继续',
  }));
  assert.deepEqual(budgets.map(b => b.outputReserveTokens), [1024, 2048, 8192, 16384, 16384]);
  assert.deepEqual(budgets.map(b => b.effortRank), [1, 4, 5, 6, 8]);
  for (let i = 1; i < budgets.length; i++) {
    assert.ok(budgets[i].availableInputTokens <= budgets[i - 1].availableInputTokens, 'higher effort never increases input budget');
  }
  assert.ok(budgets[3].availableInputTokens < budgets[0].availableInputTokens);
  assert.ok(budgets[4].availableInputTokens <= budgets[3].availableInputTokens, 'max is clamped at the high budget');
  const noneLimit = resolveOutputLimit({ model, effort: 'none' });
  const highLimit = resolveOutputLimit({ model, effort: 'high' });
  assert.equal(noneLimit.field, 'max_tokens');
  assert.equal(noneLimit.effort, 'none');
  assert.equal(highLimit.effort, 'high');
  assert.equal(highLimit.thinkingReserveTokens, 16384);
  assert.equal(highLimit.outputReserveTokens, 16384);
});

test('T11 switching effort does not reuse the previous usage anchor', () => {
  const store = createUsageAnchorStore();
  const base = {
    sessionId: 's1', model, system, tools, contextLimit: model.contextWindow,
    inputTokens: 500, outputTokens: 20, messageCount: 0, messagesHash: hashMessages([]), fixedTokens: 0,
  };
  assert.equal(store.record({ ...base, effort: 'low' }), true);
  assert.ok(store.get({ ...base, effort: 'low' }));
  assert.equal(store.get({ ...base, effort: 'high' }), null, 'effort is part of the anchor key');
  assert.equal(store.get({ ...base, effort: 'none' }), null);
  assert.equal(store.invalidate('s1'), 1);
  assert.equal(store.get({ ...base, effort: 'low' }), null);
  store.clear();
});
