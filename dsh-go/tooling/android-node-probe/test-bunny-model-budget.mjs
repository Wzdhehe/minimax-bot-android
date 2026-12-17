// SPDX-License-Identifier: AGPL-3.0-only
// P3b checks: final serialized UTF-8 request budget (including wrapper,
// tools, encoding), exact limit boundaries, long Chinese, oldest-turn trim,
// stable preview error codes and mm_file protocol capability.
import assert from 'node:assert/strict';
import {
  MODEL_REQUEST_MAX_BYTES,
  requestByteLength,
  fitRequest,
  planRequest,
  payload,
  fileOf,
  toolsForRequest,
  coordinate,
  systemPromptFor,
} from './bunny-actions.mjs';
import { previewErrorCode } from './bunny-preview.mjs';
import {
  PROTOCOL_OUTPUT_FIELDS,
  computeContextBudget,
  estimateTokens,
  resolveOutputLimit,
  resolveRequestOutputLimit,
  trimOldestTurn,
} from '../../runtime/minimax-bot-host/bunny-context-budget.mjs';

const model = {
  providerId: 'p', modelId: 'm', apiFormat: 'anthropic-messages',
  efforts: [], contextWindow: 4_000_000, maxTokens: 1000, inputs: ['text', 'video'],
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

// D3: an oversized plain user turn is no longer silently dropped; the caller
// gets an actionable error and the in-memory request remains untouched.
{
  const messages = [
    { role: 'system', content: 'space context' },
    { role: 'user', content: '旧'.repeat(380_000) },
    { role: 'assistant', content: '旧回答' },
    { role: 'user', content: '最新问题' },
  ];
  assert.throws(() => fitRequest(model, messages, tools, null, 'assistant'), /request_too_large/);
  assert.equal(messages.length, 4);
  assert.equal(messages[0].content, 'space context');
  assert.ok(messages[1].content.includes('旧'));
}

// D3: before failing, an old re-fetchable large tool output is omitted with a
// retrievable reference placeholder; its turn and the latest user stay intact.
{
  const hugeTool = '旧'.repeat(380_000);
  const messages = [
    { role: 'system', content: 'space context' },
    { role: 'user', content: '请读取文件' },
    { role: 'assistant', content: '', toolCall: { id: 'call_search', name: 'read_attachment', args: { id: 'att_1' } } },
    { role: 'tool', toolCallId: 'call_search', name: 'read_attachment', content: hugeTool },
    { role: 'assistant', content: '旧回答' },
    { role: 'user', content: '最新问题' },
  ];
  const plan = planRequest(model, messages, tools, null, 'assistant');
  assert.ok(requestByteLength(model, plan.request) <= MODEL_REQUEST_MAX_BYTES);
  const serialized = JSON.stringify(plan.request);
  assert.ok(serialized.includes('最新问题'));
  assert.ok(serialized.includes('space context'));
  assert.ok(serialized.includes('omitted'));
  assert.ok(serialized.includes('call_search'));
  assert.ok(serialized.includes('旧回答'));
  assert.ok(!serialized.includes('旧'.repeat(100)));
  assert.equal(messages.length, 6);
  const placeholder = JSON.parse(messages[3].content);
  assert.equal(placeholder.omitted, true);
  assert.equal(placeholder.original_chars, hugeTool.length);
  assert.equal(placeholder.tool_call_id, 'call_search');
}

// D3: a non re-fetchable large tool output is never replaced, so the request
// fails with the byte-budget error instead of silently dropping history.
{
  const messages = [
    { role: 'user', content: '保存文件' },
    { role: 'assistant', content: '', toolCall: { id: 'call_deliver', name: 'deliver_file', args: { name: 'a.txt', content: 'x' } } },
    { role: 'tool', toolCallId: 'call_deliver', name: 'deliver_file', content: '旧'.repeat(380_000) },
    { role: 'user', content: '最新问题' },
  ];
  assert.throws(() => planRequest(model, messages, tools, null, 'assistant'), /request_too_large/);
  assert.equal(messages.length, 4);
  assert.ok(messages[2].content.includes('旧'));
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
assert.equal(previewErrorCode(Error('bunny_task_not_found')), 'bunny_task_not_found');
assert.equal(previewErrorCode(Error('bunny_task_request_expired')), 'bunny_task_request_expired');
assert.equal(previewErrorCode(Error('bunny_task_event_invalid')), 'bunny_task_event_invalid');
assert.equal(previewErrorCode(Error('bunny_task_private_detail')), 'preview_unavailable');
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

// D1: every protocol's final request body carries the budgeted output limit
// (dynamic clamp included) and keeps protocol-specific output fields.
{
  const configured = { providerId: 'p', modelId: 'm', efforts: [], contextWindow: 100000, maxTokens: 128000 };
  for (const [apiFormat, field] of Object.entries(PROTOCOL_OUTPUT_FIELDS)) {
    const model = { ...configured, apiFormat };
    const plan = planRequest(model, [{ role: 'user', content: 'hello' }], tools, null, 'assistant');
    const limit = resolveOutputLimit({ model, effort: model.effort });
    assert.equal(limit.maxOutputTokens, 50000, apiFormat + ' window clamps output to half');
    assert.equal(plan.output.maxOutputTokens, 50000, apiFormat + ' planned output equals clamped cap');
    assert.ok(plan.output.maxOutputTokens <= model.maxTokens);
    if (apiFormat === 'anthropic-messages') {
      assert.equal(plan.request.max_tokens, 50000);
    } else if (apiFormat === 'openai-completions') {
      assert.equal(plan.request.max_completion_tokens, 50000);
      assert.deepEqual(plan.request.stream_options, { include_usage: true });
      assert.equal('max_tokens' in plan.request, false);
    } else if (apiFormat === 'openai-responses') {
      assert.equal(plan.request.max_output_tokens, 50000);
    } else {
      assert.equal(plan.request.generationConfig.maxOutputTokens, 50000);
    }
    // Direct payload() calls must also carry the protocol output limit.
    const direct = payload(model, [{ role: 'user', content: 'hello' }], tools, null, 'assistant');
    assert.equal(requestByteLength(model, direct), requestByteLength(model, plan.request));
    assert.ok(requestByteLength(model, plan.request) <= MODEL_REQUEST_MAX_BYTES);

    const effortModel = { ...model, effort: 'high', maxTokens: 4096 };
    const effortPlan = planRequest(effortModel, [{ role: 'user', content: 'hello' }], tools, null, 'assistant');
    assert.equal(effortPlan.budget.thinkingReserveTokens, 16384);
    assert.equal(effortPlan.output.maxOutputTokens, 4096);
    if (apiFormat === 'anthropic-messages') {
      assert.deepEqual(effortPlan.request.output_config, { effort: 'high' });
      assert.equal(effortPlan.request.max_tokens, 4096);
    } else if (apiFormat === 'google-generative-ai') {
      assert.equal(effortPlan.request.generationConfig.maxOutputTokens, 4096);
      assert.deepEqual(effortPlan.request.generationConfig.thinkingConfig, { thinkingLevel: 'HIGH' });
    } else if (apiFormat === 'openai-responses') {
      assert.deepEqual(effortPlan.request.reasoning, { effort: 'high' });
      assert.equal(effortPlan.request.max_output_tokens, 4096);
    } else {
      assert.equal(effortPlan.request.max_completion_tokens, 4096);
      assert.equal(effortPlan.request.reasoning_effort, 'high');
    }
  }
  const noneModel = { ...configured, apiFormat: 'anthropic-messages', effort: 'none', maxTokens: 4096 };
  const noneRequest = payload(noneModel, [{ role: 'user', content: 'hello' }], tools, null, 'assistant');
  assert.deepEqual(noneRequest.thinking, { type: 'disabled' });
}

// D1/D3: token budget no longer silently drops the oldest turn; an oversized
// plain history fails cleanly, while a fitting request keeps Space context and
// the latest user turn with the protocol output field.
{
  const model = {
    providerId: 'p', modelId: 'm', apiFormat: 'anthropic-messages',
    efforts: [], contextWindow: 8000, maxTokens: 1000,
  };
  const oversized = [
    { role: 'system', content: 'space context' },
    { role: 'user', content: '旧'.repeat(30000) },
    { role: 'assistant', content: '旧回答' },
    { role: 'user', content: '最新问题' },
  ];
  assert.throws(() => planRequest(model, oversized, [], null, 'assistant'), /context_window_too_small/);
  assert.equal(oversized.length, 4, 'request planning must not delete historical messages');
  const messages = [
    { role: 'system', content: 'space context' },
    { role: 'user', content: '旧问题' },
    { role: 'assistant', content: '旧回答' },
    { role: 'user', content: '最新问题' },
  ];
  const plan = planRequest(model, messages, [], null, 'assistant');
  const serialized = JSON.stringify(plan.request);
  assert.ok(plan.estimatedInputTokens <= plan.budget.inputCapacityTokens);
  assert.ok(serialized.includes('旧问题'));
  assert.ok(serialized.includes('最新问题'));
  assert.ok(serialized.includes('space context'));
  assert.ok(JSON.stringify(plan.request.messages[0]).includes('space context'));
  assert.ok(plan.request.system.includes('Bunny'));
  assert.equal(plan.request.max_tokens, 1000);
  const single = [{ role: 'user', content: '旧'.repeat(30000) }];
  assert.throws(() => planRequest(model, single, [], null, 'assistant'), /context_window_too_small/);
  assert.equal(previewErrorCode(Error('context_window_too_small')), 'context_window_too_small');
}

// D3: a large re-fetchable tool output is omitted by reference while its
// turn, tool call id and later tool exchanges stay together.
{
  const model = {
    providerId: 'p', modelId: 'm', apiFormat: 'openai-completions',
    efforts: [], contextWindow: 6000, maxTokens: 1000,
  };
  const big = 'x'.repeat(24000);
  const messages = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'old' },
    { role: 'assistant', content: '', toolCall: { id: 'call_1', name: 'search_files', args: { query: 'q' } } },
    { role: 'tool', toolCallId: 'call_1', name: 'search_files', content: big },
    { role: 'assistant', content: 'old answer' },
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: '', toolCall: { id: 'call_2', name: 'list_deliverables', args: {} } },
    { role: 'tool', toolCallId: 'call_2', name: 'list_deliverables', content: '{"ok":true}' },
    { role: 'user', content: 'latest' },
  ];
  const plan = planRequest(model, messages, [], null, 'assistant');
  const serialized = JSON.stringify(plan.request);
  assert.ok(!serialized.includes(big));
  assert.ok(serialized.includes('omitted'));
  assert.ok(serialized.includes('call_1'));
  assert.ok(serialized.includes('search_files'));
  assert.ok(serialized.includes('old answer'));
  assert.ok(serialized.includes('call_2'));
  assert.ok(serialized.includes('latest'));
  assert.equal(messages.length, 9);
  assert.equal(JSON.parse(messages[3].content).omitted, true);
  assert.equal(messages[7].content, '{"ok":true}', 'small results stay untouched');
}

// D1/D3: a large window retains history that the old fixed 40/byte paths
// would have dropped; with the same history on a smaller window the request
// layer refuses silently dropping turns, and the legacy helper keeps complete
// turns only when the non-context fallback asks for it.
{
  const history = [];
  for (let i = 0; i < 60; i++) {
    history.push({ role: 'user', content: 'question ' + i + ' ' + 'x'.repeat(200) },
      { role: 'assistant', content: 'answer ' + i + ' ' + 'y'.repeat(200) });
  }
  history.push({ role: 'user', content: 'current' });
  const bigModel = {
    providerId: 'p', modelId: 'm', apiFormat: 'openai-responses',
    efforts: [], contextWindow: 1_000_000, maxTokens: 1000,
  };
  const kept = planRequest(bigModel, history.map(m => ({ ...m })), [], null, 'assistant');
  assert.equal(kept.messageCount, history.length);
  const smallModel = { ...bigModel, contextWindow: 4000 };
  const smallHistory = history.map(m => ({ ...m }));
  assert.throws(() => planRequest(smallModel, smallHistory, [], null, 'assistant'),
    /context_window_too_small/);
  assert.equal(smallHistory.length, history.length);
  const fallback = history.map(m => ({ ...m }));
  fallback.unshift({ role: 'system', content: 'sys' });
  assert.equal(trimOldestTurn(fallback), true);
  assert.equal(fallback[0].content, 'sys');
  assert.ok(!JSON.stringify(fallback).includes('question 0'));
  assert.ok(JSON.stringify(fallback).includes('current'));
  const serialized = JSON.stringify(kept.request);
  assert.ok(serialized.includes('current'));
  const largeBudget = computeContextBudget({ model: bigModel, system: systemPromptFor('assistant'),
    tools: [], attachments: null, latestUser: 'current' });
  const smallBudget = computeContextBudget({ model: smallModel, system: systemPromptFor('assistant'),
    tools: [], attachments: null, latestUser: 'current' });
  assert.equal(largeBudget.windowTokens, 1_000_000);
  assert.ok(smallBudget.availableInputTokens < largeBudget.availableInputTokens);
  assert.equal(estimateTokens('question 0'), 4);
  const dynamic = resolveRequestOutputLimit({ model: { ...bigModel, maxTokens: 128000 }, estimatedInputTokens: 850000 });
  assert.equal(dynamic.maxOutputTokens, 100000);
  assert.ok(dynamic.maxOutputTokens <= dynamic.ceilingOutputTokens);
  assert.throws(() => resolveRequestOutputLimit({ model: bigModel, estimatedInputTokens: 999000 }),
    /context_window_too_small/);
}

// D1: request reconstruction recalculates after tool results are appended and
// stops with a stable error instead of splitting the current tool exchange.
{
  async function runWithToolResult(text) {
    const model = {
      providerId: 'p', modelId: 'm', apiFormat: 'anthropic-messages',
      efforts: [], contextWindow: 20000, maxTokens: 128000,
    };
    const requests = [];
    const client = {
      async stream({ request, onEvent }) {
        requests.push(request);
        if (requests.length === 1) {
          await onEvent({ type: 'content_block_start',
            content_block: { type: 'tool_use', id: 'read_1', name: 'read_attachment', input: {} } });
          await onEvent({ type: 'content_block_delta',
            delta: { type: 'input_json_delta', partial_json: JSON.stringify({ id: 'att_1' }) } });
          await onEvent({ type: 'content_block_stop' });
        } else {
          await onEvent({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'done' } });
        }
      },
    };
    const files = { attachments: {
      items: [{ id: 'att_1', name: 'a.txt', mime: 'text/plain', size: text.length, path: '/attachments/att_1/a.txt' }],
      store: { read() { return { id: 'att_1', name: 'a.txt', mime: 'text/plain',
        size: text.length, path: '/attachments/att_1/a.txt', data: Buffer.from(text) }; } },
    } };
    const run = { id: 'r', model, read: false, worker: null };
    const input = [{ role: 'user', content: 'read the file' }];
    try {
      const segments = await coordinate(run, { client, input, check() {}, files }, () => {});
      return { requests, segments, error: null };
    } catch (error) {
      return { requests, segments: null, error };
    }
  }
  const small = await runWithToolResult('ok');
  assert.equal(small.error, null);
  assert.equal(small.requests.length, 2);
  assert.ok(small.requests.every(request => request.max_tokens > 0));
  const toolMessage = small.requests[1].messages.at(-1);
  assert.equal(toolMessage.role, 'user');
  assert.equal(toolMessage.content[0].type, 'tool_result');
  assert.equal(JSON.parse(toolMessage.content[0].content).text, 'ok');

  const huge = await runWithToolResult('a'.repeat(33000));
  assert.equal(huge.error, null);
  assert.equal(huge.requests.length, 2, 'omitted tool output lets the tool turn continue');
  const secondTool = huge.requests[1].messages.at(-1);
  assert.equal(secondTool.role, 'user');
  assert.equal(secondTool.content[0].type, 'tool_result');
  const omitted = JSON.parse(secondTool.content[0].content);
  assert.equal(omitted.omitted, true);
  assert.equal(omitted.tool, 'read_attachment');
  assert.ok(!JSON.stringify(huge.requests[1]).includes('a'.repeat(1000)),
    'the oversized tool output must not be sent to the provider');
}

console.log('PASS: P3b/D1 final UTF-8 request budget, token budget, protocol output fields, boundaries, error codes and mm_file capability');
