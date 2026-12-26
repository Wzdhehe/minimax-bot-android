// SPDX-License-Identifier: AGPL-3.0-only
// T17 大型工具结果卸载。
// 执行对象：移动端模块（真实产品函数）。
// 替身：合成消息数组；无外部依赖。
// 真实产品函数：omitOldestLargeToolOutput / estimateMessageTokens（bunny-context-budget.mjs）、
//   compactSteps（bunny-harness.mjs）。
// 预期依据：官方长工具结果卸载/成对压缩为 STATIC（docs 10 §X04）；移动端只把最旧、可重取、超过阈值的
//   只读工具结果替换为带 tool_call_id 的占位符；side-effect 工具结果与持久化原文不改；harness 成对压缩
//   只删除最新用户输入之后的完整 assistant/tool 配对。
// 证据等级：EXECUTED_MOBILE（官方 TS 不可运行，保留 STATIC）。
// 能证明：卸载按从旧到新顺序、只处理可重取工具、保留原 tool_call_id/字符数/说明、已有 omitted 不重复改写、
//   不可重取/低于阈值/非字符串结果不处理、内存视图 token 显著下降且持久化副本不变；
//   compactSteps 保留最新用户输入与最近 4 对、累加删除计数与失败标记、不拆散配对。
// 不能证明：官方 TypeScript 长工具结果卸载实现；真实工具重取的成功率；Android 端持久化存储实现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  omitOldestLargeToolOutput, estimateMessageTokens, estimateTokens, TOOL_OUTPUT_OMIT_MIN_TOKENS,
} from '../../../../runtime/minimax-bot-host/bunny-context-budget.mjs';
import { compactSteps } from '../../../../tooling/android-node-probe/bunny-harness.mjs';

const big = '工具返回内容'.repeat(400); // ~7200 UTF-8 bytes -> > 200 tokens

test('T17 omitOldestLargeToolOutput offloads only large refetchable results, oldest first', () => {
  const persisted = [
    { role: 'system', content: '系统' },
    { role: 'user', content: '请检查项目' },
    { role: 'assistant', content: '', toolCall: { id: 'call-read', name: 'read', args: { path: 'a' } } },
    { role: 'tool', name: 'read', toolCallId: 'call-read', content: big },
    { role: 'tool', name: 'write_file', toolCallId: 'call-write', content: big },
    { role: 'tool', name: 'grep', toolCallId: 'call-grep', content: big },
    { role: 'tool', name: 'read', toolCallId: 'call-small', content: '短结果' },
  ];
  const messages = persisted.map(message => ({ ...message }));
  const before = estimateMessageTokens(messages);
  assert.ok(estimateTokens(big) >= TOOL_OUTPUT_OMIT_MIN_TOKENS);

  assert.equal(omitOldestLargeToolOutput(messages), true);
  const first = messages[3];
  assert.equal(first.omitted, true);
  const placeholder = JSON.parse(first.content);
  assert.equal(placeholder.ok, true);
  assert.equal(placeholder.omitted, true);
  assert.equal(placeholder.tool, 'read');
  assert.equal(placeholder.tool_call_id, 'call-read');
  assert.equal(placeholder.original_chars, big.length);
  assert.match(placeholder.note, /Original data remains retrievable/);
  assert.equal(persisted[3].content, big, 'persisted message copy is untouched');
  assert.equal(persisted[3].omitted, undefined);
  assert.equal(messages[4].content, big, 'side-effect tool result is never omitted');
  assert.equal(messages[5].content, big);

  assert.equal(omitOldestLargeToolOutput(messages), true);
  assert.equal(messages[5].omitted, true);
  assert.equal(messages[5].content.includes('call-grep'), true);
  assert.equal(messages[4].omitted, undefined, 'write_file remains intact');
  assert.equal(messages[6].content, '短结果');
  assert.equal(omitOldestLargeToolOutput(messages), false, 'no more eligible large results');
  const after = estimateMessageTokens(messages);
  assert.ok(after < before);
  assert.equal(omitOldestLargeToolOutput([], { minTokens: 1 }), false);
  assert.equal(omitOldestLargeToolOutput([{ role: 'tool', name: 'read', content: 5 }]), false);
  assert.equal(omitOldestLargeToolOutput([{ role: 'tool', name: 'search_files', content: big }], { minTokens: 10000 }), false);
});

test('T17 compactSteps removes complete old tool pairs after the newest user input and preserves recent evidence', () => {
  const instruction = { role: 'user', content: '最新用户要求：给出结论' };
  const pairs = [];
  for (let i = 0; i < 10; i++) {
    const id = 'call-' + i;
    pairs.push(
      { role: 'assistant', content: '步骤 ' + i, toolCall: { id, name: i % 4 === 0 ? 'write_file' : 'read', args: {} } },
      { role: 'tool', name: i % 4 === 0 ? 'write_file' : 'read', toolCallId: id,
        content: JSON.stringify({ ok: i !== 2, ...(i === 3 ? { untrusted: true, handle: '12345678-1234-1234-1234-123456789abc' } : {}) }) },
    );
  }
  const messages = [instruction, ...pairs];
  const beforeLength = messages.length;
  assert.equal(compactSteps(messages), true);
  assert.equal(messages[0], instruction, 'newest user instruction stays first');
  assert.equal(beforeLength - messages.length, 12, 'six oldest complete pairs were removed');
  assert.equal(messages.length, 9, 'instruction + four recent pairs remain');
  const firstRetained = messages[1];
  assert.equal(firstRetained.role, 'assistant');
  assert.equal(firstRetained.toolCall.id, 'call-6');
  assert.match(firstRetained.content, /^\[Older tool exchanges removed: /);
  assert.ok(firstRetained.content.includes('Total removed: 6, failed: 1.'));
  assert.ok(firstRetained.content.includes('read(ok)[read_tool_page 12345678-1234-1234-1234-123456789abc]'));
  for (let i = 1; i < messages.length; i += 2) {
    assert.equal(messages[i].role, 'assistant');
    assert.equal(messages[i + 1].role, 'tool');
    assert.equal(messages[i + 1].toolCallId, messages[i].toolCall.id, 'pairs stay matched');
  }
  assert.equal(messages.at(-1).toolCallId, 'call-9', 'latest evidence remains');
  assert.equal(compactSteps([instruction, ...pairs.slice(0, 8)]), false, 'four or fewer pairs are left untouched');
});
