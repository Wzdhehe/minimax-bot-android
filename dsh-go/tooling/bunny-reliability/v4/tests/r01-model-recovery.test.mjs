// SPDX-License-Identifier: AGPL-3.0-only
// R1 模型故障与回复恢复：错误码公开边界 + 派工回执防重复。
// 执行对象：bunny-text-executor.publicChatCode、bunny-dispatch-receipts。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicChatCode } from '../../../../runtime/minimax-bot-host/bunny-text-executor.mjs';
import { dispatchReceipts, checkedWakeSummary } from '../../../../tooling/android-node-probe/bunny-dispatch-receipts.mjs';

test('R1 provider failures are classified to closed protocol codes and raw text never passes', () => {
  assert.equal(publicChatCode(429), 'provider_rate_limit');
  assert.equal(publicChatCode('rate_limit_error'), 'provider_rate_limit');
  assert.equal(publicChatCode(503), 'provider_overloaded');
  assert.equal(publicChatCode(504), 'provider_timeout');
  assert.equal(publicChatCode('ECONNRESET'), 'provider_network');
  assert.equal(publicChatCode('insufficient_quota'), 'provider_quota');
  assert.equal(publicChatCode('context_length_exceeded'), 'context_window_too_small');
  assert.equal(publicChatCode('provider_sensitive_response'), 'provider_sensitive_response');
  for (const raw of [
    'sk-ant-api03-SECRET-SYNTHETIC', 'Bearer synthetic-token', 'Error: model said hello',
    '429 rate limited for user alice@example.test', { message: 'provider_rate_limit' },
    'provider_rate_limit extra words', '',
  ]) {
    assert.equal(publicChatCode(raw), undefined, 'raw text must not become a public code: ' + JSON.stringify(raw));
  }
});

test('R1 dispatch receipt blocks an unverified success claim and records real host receipts', () => {
  const unverified = dispatchReceipts();
  assert.equal(unverified.claims(['已为你派发任务，稍后查看。']), true);
  assert.equal(unverified.claims(['已经交给后台处理']), true);
  assert.equal(unverified.claims(['尚未派发任务，需要更多说明。']), false);

  const receipts = dispatchReceipts();
  assert.equal(receipts.record({ status: 'accepted', sessionId: 'task-abc123' }), true);
  assert.equal(receipts.summary(), '后台任务已登记：[查看任务](#bunny/task/task-abc123)');
  const parts = ['模型自由发挥的成功说明'];
  receipts.finish(parts);
  assert.equal(parts.length, 2);
  assert.ok(parts[1].includes('#bunny/task/task-abc123'));
  assert.equal(receipts.claims(parts), false, 'a real receipt id makes the claim legitimate');
  // A fresh receipt object that never saw the task rejects a fabricated id.
  assert.equal(dispatchReceipts().claims(['已创建任务 #bunny/task/made-up-id']), true);
});

test('R1 failed or deferred dispatch forces a verification line instead of success', () => {
  const failed = dispatchReceipts();
  assert.equal(failed.record(null), false);
  const parts = ['已派发'];
  failed.finish(parts);
  assert.ok(parts[1].includes('未取得派发回执'));
  const deferred = dispatchReceipts();
  assert.equal(deferred.record({ status: 'waiting_for_dependencies' }), false);
  const out = [];
  deferred.finish(out);
  assert.ok(out[0].includes('等待依赖完成'));
});

test('R1 wake summary cannot announce a retry without host execution receipt', () => {
  assert.equal(checkedWakeSummary('已重新派发任务', [{ id: 'task-1' }]), '收到任务报告，后续操作未取得执行回执，请核对原任务。');
  assert.equal(checkedWakeSummary('任务已完成，结果如下。', [{ id: 'task-1' }]), '任务已完成，结果如下。');
});
