// SPDX-License-Identifier: AGPL-3.0-only
// T16 工具目录变化后的预算重算。
// 执行对象：移动端模块（真实产品函数）。
// 替身：无外部依赖；合成工具 schema（A 小目录 / B 大目录）与合成模型参数。
// 真实产品函数：computeContextBudget / createUsageAnchorStore / projectAnchorInputTokens / estimateTokens。
// 预期依据：官方工具 schema 计入上下文预算并在请求时重算为 STATIC（docs 09 §X01/X02）；
//   移动端每次 computeContextBudget 重新估算 tools JSON token，usage anchor 键包含 tools hash。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：工具目录增大使 toolTokens 增大、availableInput/trigger 等额下降；移除工具恢复原预算；
//   工具或 system 变化后旧 usage anchor 不命中；固定成本增量会进入锚点投影。
// 不能证明：官方 TypeScript 对 provider 特有 tool token 计费方式；真实模型对工具目录的缓存计费；
//   真实工具目录在压缩期间的动态注入顺序（01/02 文档静态描述）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeContextBudget, createUsageAnchorStore, projectAnchorInputTokens, estimateTokens,
  estimateMessageTokens, hashMessages,
} from '../../../../runtime/minimax-bot-host/bunny-context-budget.mjs';

const model = {
  providerId: 'synthetic', modelId: 'synthetic-tools', apiFormat: 'openai-completions',
  contextWindow: 128_000, maxTokens: 16_384, effort: 'none',
};
const system = '你是 Bunny 主助手的合成测试提示词。';
const toolA = [
  { type: 'function', function: { name: 'read_file', description: '读取文件', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
];
const toolB = [
  ...toolA,
  ...Array.from({ length: 24 }, (_, i) => ({
    type: 'function',
    function: {
      name: 'synthetic_tool_' + i,
      description: '合成工具描述 ' + i + ' ' + '说明文字'.repeat(12),
      parameters: {
        type: 'object',
        properties: Object.fromEntries(Array.from({ length: 6 }, (_, k) => ['p' + k, { type: 'string', description: '参数说明' + k }])),
        required: ['p0'],
      },
    },
  })),
];

test('T16 adding or removing tool schemas recomputes the exact input budget', () => {
  const run = tools => computeContextBudget({
    model, effort: 'none', system, tools, attachments: null, latestUser: '你好',
  });
  const a = run(toolA);
  const b = run(toolB);
  assert.ok(b.toolTokens > a.toolTokens);
  assert.equal(b.toolTokens - a.toolTokens, estimateTokens(toolB) - estimateTokens(toolA));
  assert.equal(a.availableInputTokens - b.availableInputTokens, b.toolTokens - a.toolTokens,
    'tool growth reduces available input by the same token delta');
  assert.equal(a.triggerTokens - b.triggerTokens, Math.floor(a.availableInputTokens * 0.75) - Math.floor(b.availableInputTokens * 0.75));
  assert.equal(a.outputReserveTokens, b.outputReserveTokens, 'output planning is unaffected by tool catalog');
  assert.equal(a.windowTokens, b.windowTokens);
  const aAgain = run(toolA);
  assert.equal(aAgain.availableInputTokens, a.availableInputTokens, 'removing tools restores the original budget');
});

test('T16 tool catalog or system change invalidates the old usage anchor and fixed delta is projected', () => {
  const store = createUsageAnchorStore();
  const base = { sessionId: 's1', model, effort: 'none', system, tools: toolA, contextLimit: model.contextWindow };
  const prefix = [{ role: 'user', content: '旧问题' }, { role: 'assistant', content: '旧回答' }];
  const messagesHash = hashMessages(prefix);
  assert.equal(store.record({ ...base, inputTokens: 1000, outputTokens: 20, messageCount: 2, messagesHash, fixedTokens: 300 }), true);
  assert.ok(store.get(base));
  assert.equal(store.get({ ...base, tools: toolB }), null, 'changed tool catalog misses the old anchor');
  assert.equal(store.get({ ...base, system: system + ' 新规则' }), null, 'changed system prompt misses the old anchor');
  const anchor = store.get(base);
  const added = [{ role: 'user', content: '新问题' }];
  const addedTokens = estimateMessageTokens(added);
  assert.equal(addedTokens, 9);
  const projected = projectAnchorInputTokens({ anchor, messages: [...prefix, ...added], fixedTokens: 300 });
  assert.equal(projected, 1000 + addedTokens, 'added message tokens are projected');
  assert.equal(projectAnchorInputTokens({ anchor, messages: [...prefix, ...added], fixedTokens: 500 }),
    1000 + addedTokens + 200, 'fixed cost increase is projected');
  assert.equal(projectAnchorInputTokens({ anchor, messages: [...prefix, ...added], fixedTokens: 100 }),
    1000 + addedTokens, 'fixed cost decrease never subtracts');
  const changedPrefix = [{ role: 'user', content: '改写的问题' }, prefix[1]];
  assert.equal(projectAnchorInputTokens({ anchor, messages: [...changedPrefix, ...added], fixedTokens: 300 }), null);
});
