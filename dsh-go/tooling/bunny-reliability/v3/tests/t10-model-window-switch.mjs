// SPDX-License-Identifier: AGPL-3.0-only
// T10 大上下文模型切换到小上下文模型。
// 执行对象：移动端模块（真实产品函数）。
// 替身：无外部依赖；使用合成模型窗口参数（1M/512K/128K/32K），不代表任何真实在售模型。
// 真实产品函数：computeContextBudget / resolveRequestOutputLimit / resolveWindowTokens /
//   createUsageAnchorStore / projectAnchorInputTokens / estimateMessageTokens / trimOldestTurn。
// 预期依据：官方跨模型裁剪与动态输出为 STATIC（docs 11 §X05，含合成参数推演）；移动端在每次请求前用新窗口
//   重算预算，usage anchor 以 (session, model, apiFormat, effort, window, maxTokens, system, tools) 为键，
//   模型/窗口变化后旧锚点不可复用；输出上限随剩余空间动态收缩。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC；官方跨模型请求裁剪未打包，属 X-G 差异）。
// 能证明：窗口缩小时可用输入/触发阈值单调下降；同一历史在 32K 窗口需要裁剪；请求输出上限随剩余空间收缩；
//   切换模型/窗口后旧 usage anchor 不命中；trimOldestTurn 可整轮删除旧历史且保留最新用户轮。
// 不能证明：官方 TypeScript cross-model-request-trim 的真实行为；真实模型最大输出与窗口配置；真实计费。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeContextBudget, resolveRequestOutputLimit, resolveWindowTokens,
  createUsageAnchorStore, projectAnchorInputTokens, estimateMessageTokens, estimateTokens,
  hashMessages, trimOldestTurn,
} from '../../../../runtime/minimax-bot-host/bunny-context-budget.mjs';
import { makeTurns } from './_lib.mjs';

const base = {
  providerId: 'synthetic', modelId: 'synthetic-model', apiFormat: 'openai-completions',
  maxTokens: 16384, effort: 'none',
};
const system = '你是一个谨慎的合成测试助手。';
const tools = [{ type: 'function', function: { name: 'lookup', description: '查询合成数据', parameters: { type: 'object' } } }];
const windows = [1_000_000, 512_000, 128_000, 32_000];

test('T10 shrinking synthetic windows recompute input, trigger and dynamic output limits', () => {
  const budgets = windows.map(contextWindow => computeContextBudget({
    model: { ...base, contextWindow }, effort: 'none', system, tools, attachments: null, latestUser: '请继续',
  }));
  for (let i = 1; i < budgets.length; i++) {
    assert.ok(budgets[i].availableInputTokens < budgets[i - 1].availableInputTokens, 'available input shrinks');
    assert.ok(budgets[i].triggerTokens < budgets[i - 1].triggerTokens, 'trigger threshold shrinks');
    assert.ok(budgets[i].retainedTargetTokens < budgets[i - 1].retainedTargetTokens, 'retained target shrinks');
  }
  for (const b of budgets) {
    assert.equal(b.triggerTokens, Math.floor(b.availableInputTokens * 0.75));
    assert.equal(b.retainedTargetTokens, Math.floor(b.availableInputTokens * 0.6));
    assert.ok(b.inputCapacityTokens === b.windowTokens - b.outputReserveTokens - b.safetyTokens);
    assert.ok(b.fixedTokens > 0 && b.toolTokens > 0);
  }
  const at32k = budgets[3];
  const history = makeTurns(250).flatMap(turn => turn.messages);
  const tokens = estimateMessageTokens(history);
  assert.ok(tokens > at32k.availableInputTokens, 'same history exceeds a 32K synthetic window');
  assert.ok(tokens < budgets[0].availableInputTokens, 'same history fits a 1M synthetic window');
  const trimmed = [...history];
  let removed = 0;
  while (estimateMessageTokens(trimmed) > at32k.availableInputTokens) {
    assert.equal(trimOldestTurn(trimmed), true);
    removed += 1;
  }
  assert.ok(removed > 0 && removed < 250);
  assert.equal(trimmed.at(-1).content, history.at(-1).content, 'latest turn stays');
  assert.equal(trimmed.at(-2).content, history.at(-2).content, 'latest assistant reply stays');

  const at128 = resolveRequestOutputLimit({ model: { ...base, contextWindow: 128_000 }, effort: 'none', estimatedInputTokens: 20_000 });
  assert.equal(at128.maxOutputTokens, 16384);
  const at32 = resolveRequestOutputLimit({ model: { ...base, contextWindow: 32_000 }, effort: 'none', estimatedInputTokens: 20_000 });
  assert.ok(at32.maxOutputTokens < at128.maxOutputTokens, 'dynamic output shrinks when remaining space is small');
  assert.equal(at32.maxOutputTokens, Math.min(at32.ceilingOutputTokens, at32.windowTokens - 20_000 - at32.safetyTokens));
  assert.throws(() => resolveRequestOutputLimit({
    model: { ...base, contextWindow: 32_000 }, effort: 'none', estimatedInputTokens: 31_500,
  }), /context_window_too_small/);
});

test('T10 usage anchors and window overrides do not leak across models', () => {
  const big = { ...base, contextWindow: 1_000_000 };
  const small = { ...base, contextWindow: 512_000 };
  const store = createUsageAnchorStore();
  const query = (model, contextLimit) => ({
    sessionId: 's1', model, effort: 'none', system, tools, contextLimit,
  });
  const ok = store.record({
    sessionId: 's1', model: big, effort: 'none', system, tools, contextLimit: big.contextWindow,
    inputTokens: 900, outputTokens: 50, messageCount: 0, messagesHash: hashMessages([]), fixedTokens: 0,
  });
  assert.equal(ok, true);
  const anchor = store.get(query(big));
  assert.ok(anchor);
  assert.equal(store.get(query(small)), null, 'model/window change cannot reuse the old anchor');
  assert.equal(projectAnchorInputTokens({
    anchor: store.get(query(small)) ?? anchor,
    messages: [{ role: 'user', content: '新消息' }], fixedTokens: 10,
  }) !== null, true, 'projection works only with a valid anchor/message prefix');

  const override = resolveWindowTokens(big, 64_000);
  assert.deepEqual(override, { windowTokens: 64_000, windowKnown: true, windowSource: 'override' });
  const ignored = resolveWindowTokens(small, 1_000_000);
  assert.deepEqual(ignored, { windowTokens: 512_000, windowKnown: true, windowSource: 'model' });
  const configured = resolveWindowTokens({ ...base, contextWindow: 128_000 }, undefined);
  assert.deepEqual(configured, { windowTokens: 128_000, windowKnown: true, windowSource: 'model' });
  const fallback = resolveWindowTokens({ ...base }, undefined);
  assert.deepEqual(fallback, { windowTokens: 128_000, windowKnown: false, windowSource: 'fallback' });
  const unknown = resolveWindowTokens({ apiFormat: 'openai-completions' }, undefined);
  assert.deepEqual(unknown, { windowTokens: 128_000, windowKnown: false, windowSource: 'fallback' });
  assert.ok(estimateTokens(system) > 0);
});
