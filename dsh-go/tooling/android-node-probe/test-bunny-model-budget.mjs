// SPDX-License-Identifier: AGPL-3.0-only
// P3b checks: final serialized UTF-8 request budget (including wrapper,
// tools, encoding), exact limit boundaries, long Chinese, oldest-turn trim,
// stable preview error codes and mm_file protocol capability.
import assert from 'node:assert/strict';
import {
  MODEL_REQUEST_MAX_BYTES,
  requestByteLength,
  fitRequest,
  payload,
  fileOf,
  toolsForRequest,
} from './bunny-actions.mjs';
import { previewErrorCode } from './bunny-preview.mjs';

const model = {
  providerId: 'p', modelId: 'm', apiFormat: 'anthropic-messages',
  efforts: [], contextWindow: 1000, maxTokens: 1000, inputs: ['text', 'video'],
};
const tools = toolsForRequest({ role: 'assistant' });

assert.equal(MODEL_REQUEST_MAX_BYTES, 1024 * 1024);

function messageAtBytes(target) {
  assert.ok(Number.isSafeInteger(target) && target > 0);
  const measure = content => requestByteLength(model, payload(model, [{ role: 'user', content }], tools, null, 'assistant'));
  const base = measure('');
  const chinese = Math.max(0, Math.floor((target - base) / 3));
  let content = '汉'.repeat(chinese);
  let bytes = measure(content);
  if (bytes > target) {
    content = '汉'.repeat(chinese - 1);
    bytes = measure(content);
  }
  const remain = target - bytes;
  if (remain < 0) throw Error('target too small');
  content += 'a'.repeat(remain);
  bytes = measure(content);
  assert.equal(bytes, target, 'fixture must serialize to the exact target byte count');
  return content;
}

for (const target of [MODEL_REQUEST_MAX_BYTES - 1, MODEL_REQUEST_MAX_BYTES, MODEL_REQUEST_MAX_BYTES + 1]) {
  const content = messageAtBytes(target);
  const messages = [{ role: 'user', content }];
  if (target <= MODEL_REQUEST_MAX_BYTES) {
    const request = fitRequest(model, messages, tools, null, 'assistant');
    assert.equal(requestByteLength(model, request), target, 'exact limit accepted with unchanged bytes');
  } else {
    assert.throws(
      () => fitRequest(model, [{ role: 'user', content }], tools, null, 'assistant'),
      /request_too_large/,
      'limit + 1 byte is rejected',
    );
  }
}

// Chinese text counts as UTF-8 bytes, not JS UTF-16 code units: 400k chars are
// 1.2 MiB and must fail even though the old 16,000,000 char check accepted it.
const longChinese = '汉'.repeat(400_000);
assert.ok(longChinese.length < MODEL_REQUEST_MAX_BYTES);
assert.throws(
  () => fitRequest(model, [{ role: 'user', content: longChinese }], tools, null, 'assistant'),
  /request_too_large/,
);

// Oldest complete turn is dropped while leading system context and the latest
// user turn stay intact; the result is within budget.
{
  const messages = [
    { role: 'system', content: 'space context' },
    { role: 'user', content: '旧'.repeat(380_000) },
    { role: 'assistant', content: '旧回答' },
    { role: 'user', content: '最新问题' },
  ];
  const request = fitRequest(model, messages, tools, null, 'assistant');
  assert.ok(requestByteLength(model, request) <= MODEL_REQUEST_MAX_BYTES);
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[0].content, 'space context');
  const serialized = JSON.stringify(request);
  assert.ok(serialized.includes('最新问题'));
  assert.ok(serialized.includes('space context'));
  assert.ok(!serialized.includes('旧'.repeat(100)));
}

// A request containing no older turn to trim still fails cleanly.
{
  const messages = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: '汉'.repeat(400_000) },
  ];
  assert.throws(() => fitRequest(model, messages, tools, null, 'assistant'), /request_too_large/);
}

// Stable send error codes only; host details remain generic.
assert.equal(previewErrorCode(Error('request_too_large')), 'request_too_large');
assert.equal(previewErrorCode(Error('unsupported_file')), 'unsupported_file');
assert.equal(previewErrorCode(Error('file_too_large')), 'file_too_large');
assert.equal(previewErrorCode(Error('invalid_file')), 'invalid_file');
assert.equal(previewErrorCode(Error('not_seekable')), 'not_seekable');
assert.equal(previewErrorCode(Error('version_conflict')), 'version_conflict');
assert.equal(previewErrorCode(Error('local path /data/user/0/secret')), 'preview_unavailable');
assert.equal(previewErrorCode(Error('permission_decision_required')), 'ask_state_changed');
assert.equal(previewErrorCode(Error('permission_closed')), 'ask_state_changed');
assert.equal(previewErrorCode(Error('ask_changed')), 'ask_state_changed');
assert.equal(previewErrorCode(Error('permission_version_mismatch')), 'ask_state_changed');
assert.equal(previewErrorCode(Error('ask_busy')), 'ask_state_changed');
assert.equal(previewErrorCode(Error('permission_expired')), 'permission_expired');
assert.equal(previewErrorCode(Error('permission_card_invalid')), 'preview_unavailable');
assert.equal(previewErrorCode(null), 'preview_unavailable');

// mm_file:// references are accepted only by anthropic-messages models that
// declare video input; everything else is rejected before any upload/send.
assert.deepEqual(
  fileOf({ name: 'clip.mp4', mime: 'video/mp4', ref: 'mm_file://video_1' }, model),
  { name: 'clip.mp4', ref: 'mm_file://video_1', mime: 'video/mp4', kind: 'video' },
);
assert.throws(
  () => fileOf({ name: 'clip.mp4', mime: 'video/mp4', ref: 'mm_file://video_1' },
    { ...model, apiFormat: 'openai-completions' }),
  /unsupported_file/,
);
assert.throws(
  () => fileOf({ name: 'clip.mp4', mime: 'video/mp4', ref: 'mm_file://video_1' },
    { ...model, inputs: ['text'] }),
  /unsupported_file/,
);
assert.throws(
  () => fileOf({ name: 'clip.mp4', mime: 'video/mp4', ref: 'mm_file://video_1' },
    { ...model, apiFormat: 'google-generative-ai' }),
  /unsupported_file/,
);

console.log('PASS: P3b final UTF-8 request budget, boundaries, error codes and mm_file capability');
