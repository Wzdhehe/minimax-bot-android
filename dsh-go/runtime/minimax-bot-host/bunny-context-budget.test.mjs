// SPDX-License-Identifier: AGPL-3.0-only
// D1 pure checks: conservative estimation, effort/window/output budgeting,
// usage extraction, per-session anchors and whole-turn trimming.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  OUTPUT_FLOOR_RESERVE_TOKENS,
  MAX_OUTPUT_RESERVE_RATIO,
  SAFETY_MIN_TOKENS,
  SAFETY_WINDOW_RATIO,
  TRIGGER_RATIO,
  RETAINED_TARGET_RATIO,
  REQUEST_WRAPPER_TOKENS,
  MESSAGE_OVERHEAD_TOKENS,
  MEDIA_TOKEN_STAND_IN,
  PROTOCOL_OUTPUT_FIELDS,
  estimateTokens,
  estimateMessageTokens,
  estimateAttachmentTokens,
  hashText,
  hashMessages,
  resolveWindowTokens,
  thinkingReserveForRank,
  normalizeEffort,
  resolveOutputLimit,
  computeContextBudget,
  resolveRequestOutputLimit,
  extractUsage,
  mergeUsage,
  createUsageAnchorStore,
  projectAnchorInputTokens,
  trimOldestTurn,
  omitOldestLargeToolOutput,
  TOOL_OUTPUT_OMIT_MIN_TOKENS,
  REFETCHABLE_TOOL_NAMES,
} from './bunny-context-budget.mjs';

const model = (overrides = {}) => ({
  providerId: 'p', modelId: 'm', apiFormat: 'anthropic-messages',
  contextWindow: 128000, maxTokens: 16384, ...overrides,
});

test('constants lock official defaults and ratios', () => {
  assert.equal(DEFAULT_CONTEXT_WINDOW_TOKENS, 128000);
  assert.equal(DEFAULT_MAX_OUTPUT_TOKENS, 16384);
  assert.equal(OUTPUT_FLOOR_RESERVE_TOKENS, 16384);
  assert.equal(MAX_OUTPUT_RESERVE_RATIO, 0.5);
  assert.equal(SAFETY_MIN_TOKENS, 1024);
  assert.equal(SAFETY_WINDOW_RATIO, 0.05);
  assert.equal(TRIGGER_RATIO, 0.75);
  assert.equal(RETAINED_TARGET_RATIO, 0.6);
  assert.equal(REQUEST_WRAPPER_TOKENS, 64);
  assert.equal(MESSAGE_OVERHEAD_TOKENS, 4);
  assert.equal(MEDIA_TOKEN_STAND_IN, 4800);
  assert.deepEqual(PROTOCOL_OUTPUT_FIELDS, {
    'anthropic-messages': 'max_tokens',
    'openai-completions': 'max_completion_tokens',
    'openai-responses': 'max_output_tokens',
    'google-generative-ai': 'generationConfig.maxOutputTokens',
  });
});

test('token estimation is conservative for ASCII, CJK, emoji and objects', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens(null), 0);
  assert.equal(estimateTokens(undefined), 0);
  assert.equal(estimateTokens('abc'), 1);
  assert.equal(estimateTokens('abcd'), 2);
  assert.equal(estimateTokens('汉'), 2);
  assert.equal(estimateTokens('汉字'), 3);
  assert.equal(estimateTokens('😀'), 2);
  assert.equal(estimateTokens('中a'), 3);
  // Much higher than a naive chars/4 estimate for CJK.
  assert.ok(estimateTokens('汉'.repeat(100)) >= 150);
  const object = { role: 'user', content: 'hi' };
  assert.equal(estimateTokens(object), estimateTokens(JSON.stringify(object)));
  const circular = {};
  circular.self = circular;
  assert.equal(estimateTokens(circular), REQUEST_WRAPPER_TOKENS);
  assert.equal(estimateTokens([1, 2, 3]), estimateTokens('[1,2,3]'));
});

test('message and attachment estimation charges structure and media stand-ins', () => {
  assert.equal(estimateMessageTokens(null), 0);
  assert.equal(estimateMessageTokens([]), 0);
  assert.equal(estimateMessageTokens([{ role: 'user', content: 'hi' }]), MESSAGE_OVERHEAD_TOKENS + 1);
  const toolCall = {
    role: 'assistant', content: 'checking', toolCall: { id: 'call_1', name: 'list_deliverables', args: {} },
  };
  assert.ok(estimateMessageTokens([toolCall]) > MESSAGE_OVERHEAD_TOKENS + estimateTokens('checking'));
  assert.ok(estimateMessageTokens([{ role: 'tool', toolCallId: 'call_1', name: 'x', content: 'result' }]) >
    estimateTokens('result'));

  const smallMedia = { name: 'a.png', mime: 'image/png', kind: 'image', data: 'x'.repeat(8) };
  const hugeMedia = { ...smallMedia, data: 'x'.repeat(100000) };
  assert.equal(estimateAttachmentTokens(smallMedia), estimateAttachmentTokens(hugeMedia));
  assert.ok(estimateAttachmentTokens(smallMedia) >= MEDIA_TOKEN_STAND_IN);
  assert.ok(estimateAttachmentTokens({ name: 'a.mp4', mime: 'video/mp4', ref: 'mm_file://v1' }) >= MEDIA_TOKEN_STAND_IN);
  const localRef = estimateAttachmentTokens({
    name: 'doc.pdf', mime: 'application/pdf', kind: 'reference', localFileId: 'lf_docref0001',
  });
  assert.ok(localRef > 0 && localRef < 200);
  const textFile = { name: 'a.txt', text: '汉字'.repeat(100) };
  assert.ok(estimateAttachmentTokens(textFile) > 330);
  assert.equal(estimateAttachmentTokens(null), 0);
});

test('window resolution honors a smaller override, model and conservative fallback', () => {
  const m = model();
  assert.deepEqual(resolveWindowTokens(m, 200000), {
    windowTokens: 128000, windowKnown: true, windowSource: 'model',
  });
  assert.deepEqual(resolveWindowTokens(m, undefined), {
    windowTokens: 128000, windowKnown: true, windowSource: 'model',
  });
  for (const invalid of [0, -1, 1.5, NaN, Infinity, '200000']) {
    assert.equal(resolveWindowTokens(m, invalid).windowSource, 'model');
  }
  const fallback = resolveWindowTokens({ apiFormat: 'anthropic-messages' }, undefined);
  assert.deepEqual(fallback, {
    windowTokens: DEFAULT_CONTEXT_WINDOW_TOKENS, windowKnown: false, windowSource: 'fallback',
  });
});

test('effort ranks normalize and clamp thinking reserve at high', () => {
  assert.deepEqual(normalizeEffort(undefined), { effort: undefined, rank: 1, thinkingReserveTokens: 0 });
  assert.deepEqual(normalizeEffort('  '), { effort: undefined, rank: 1, thinkingReserveTokens: 0 });
  assert.deepEqual(normalizeEffort('off'), { effort: 'off', rank: 1, thinkingReserveTokens: 0 });
  assert.deepEqual(normalizeEffort('NONE'), { effort: 'NONE', rank: 1, thinkingReserveTokens: 0 });
  assert.equal(normalizeEffort('on').thinkingReserveTokens, 1024);
  assert.equal(normalizeEffort('minimal').thinkingReserveTokens, 1024);
  assert.equal(normalizeEffort('low').thinkingReserveTokens, 2048);
  assert.equal(normalizeEffort('medium').thinkingReserveTokens, 8192);
  assert.equal(normalizeEffort('high').thinkingReserveTokens, 16384);
  assert.equal(normalizeEffort('xhigh').thinkingReserveTokens, 16384);
  assert.equal(normalizeEffort('max').thinkingReserveTokens, 16384);
  assert.equal(normalizeEffort('ultra').thinkingReserveTokens, 16384);
  assert.equal(normalizeEffort('custom-unknown').rank, 5);
  assert.equal(normalizeEffort('custom-unknown').thinkingReserveTokens, 8192);
  assert.equal(thinkingReserveForRank(1), 0);
  assert.equal(thinkingReserveForRank(9), 16384);
});

test('output limits are protocol specific and clamp to model and window', () => {
  for (const [apiFormat, field] of Object.entries(PROTOCOL_OUTPUT_FIELDS)) {
    const limit = resolveOutputLimit({ model: model({ apiFormat, maxTokens: 4096 }), effort: 'low' });
    assert.equal(limit.field, field);
    assert.equal(limit.maxOutputTokens, 4096);
    assert.equal(limit.outputReserveTokens, 4096);
    assert.equal(limit.outputFloorTokens, 4096);
    assert.equal(limit.safetyTokens, 6400);
    assert.equal(limit.windowTokens, 128000);
    assert.equal(limit.effort, 'low');
    assert.equal(limit.thinkingReserveTokens, 2048);
  }
  const clamped = resolveOutputLimit({ model: model({ contextWindow: 100000, maxTokens: 128000 }), effort: 'none' });
  assert.equal(clamped.outputReserveTokens, 50000);
  assert.equal(clamped.maxOutputTokens, 50000);
  assert.equal(clamped.outputFloorTokens, 16384);
  assert.ok(clamped.maxOutputTokens <= Math.floor(100000 * MAX_OUTPUT_RESERVE_RATIO));
  const unknown = resolveOutputLimit({ model: { apiFormat: 'anthropic-messages', contextWindow: 128000 } });
  assert.equal(unknown.configuredMaxTokens, DEFAULT_MAX_OUTPUT_TOKENS);
  assert.equal(unknown.windowKnown, true);
  assert.throws(() => resolveOutputLimit({ model: { apiFormat: 'unknown' } }), /bunny_format_unsupported/);
  assert.throws(() => resolveOutputLimit({ model: null }), /bunny_format_unsupported/);
  const fallbackWindow = resolveOutputLimit({ model: { apiFormat: 'anthropic-messages' } });
  assert.equal(fallbackWindow.windowKnown, false);
  assert.equal(fallbackWindow.windowSource, 'fallback');
  assert.equal(fallbackWindow.windowTokens, DEFAULT_CONTEXT_WINDOW_TOKENS);
});

test('effort reserve shrinks available input budget', () => {
  const base = { model: model({ maxTokens: 1000 }), system: 'sys', tools: [], attachments: null, latestUser: 'hi' };
  const low = computeContextBudget({ ...base, effort: 'low' });
  const high = computeContextBudget({ ...base, effort: 'high' });
  const none = computeContextBudget({ ...base, effort: 'none' });
  assert.equal(high.availableInputTokens, low.availableInputTokens - (16384 - 2048));
  assert.equal(low.availableInputTokens, none.availableInputTokens - (2048 - 1000));
  assert.equal(high.thinkingReserveTokens, 16384);
  assert.equal(high.outputReserveTokens, 16384);
});

test('context budget formula, thresholds and failures', () => {
  const tools = [{ name: 't', description: 'tool', parameters: { type: 'object' } }];
  const system = 'system prompt';
  const budget = computeContextBudget({
    model: model(), effort: 'high', system, tools, attachments: null, latestUser: 'hello',
  });
  const expectedFixed = estimateTokens(system) + estimateTokens(tools) + REQUEST_WRAPPER_TOKENS;
  assert.equal(budget.systemTokens, estimateTokens(system));
  assert.equal(budget.toolTokens, estimateTokens(tools));
  assert.equal(budget.attachmentTokens, 0);
  assert.equal(budget.fixedTokens, expectedFixed);
  assert.equal(budget.safetyTokens, 6400);
  assert.equal(budget.outputReserveTokens, 16384);
  assert.equal(budget.inputCapacityTokens, 128000 - 16384 - 6400);
  assert.equal(budget.availableInputTokens, 128000 - 16384 - 6400 - expectedFixed);
  assert.equal(budget.triggerTokens, Math.floor(budget.availableInputTokens * 0.75));
  assert.equal(budget.retainedTargetTokens, Math.floor(budget.availableInputTokens * 0.6));
  assert.equal(budget.latestUserTokens, estimateTokens('hello'));
  assert.equal(budget.estimatedMessageTokens, 0);

  const override = computeContextBudget({
    model: model(), effort: 'none', contextLimit: 64000, latestUser: 'hi',
  });
  assert.equal(override.windowTokens, 64000);
  assert.equal(override.windowSource, 'override');
  assert.equal(override.safetyTokens, 3200);

  const tight = { model: model({ contextWindow: 5000, maxTokens: 1000 }), effort: 'none' };
  // capacity = 5000 - 1000 - 1024 = 2976; fixed = 64; available = 2912.
  assert.throws(() => computeContextBudget({ ...tight, latestUser: 'a'.repeat(9000) }), /context_window_too_small/);
  assert.throws(() => computeContextBudget({ ...tight, system: 'a'.repeat(9000), latestUser: 'hi' }),
    /context_window_too_small/);
  assert.throws(() => computeContextBudget({
    ...tight, tools: [{ x: 'a'.repeat(9000) }], latestUser: 'hi',
  }), /context_window_too_small/);
  assert.throws(() => computeContextBudget({
    model: model({ contextWindow: 1000, maxTokens: 1000 }), effort: 'none', latestUser: 'hi',
  }), /context_window_too_small/);
});

test('dynamic request output limit shrinks with input and rejects overflow', () => {
  const base = { model: model({ contextWindow: 200000, maxTokens: 128000 }), effort: 'none' };
  // window cap = 100000, safety = 10000, floor = 16384, ceiling = 100000.
  const smallInput = resolveRequestOutputLimit({ ...base, estimatedInputTokens: 1000 });
  assert.equal(smallInput.ceilingOutputTokens, 100000);
  assert.equal(smallInput.maxOutputTokens, 100000);
  const midInput = resolveRequestOutputLimit({ ...base, estimatedInputTokens: 140000 });
  assert.equal(midInput.remainingTokens, 50000);
  assert.equal(midInput.maxOutputTokens, 50000);
  const floorClamped = resolveRequestOutputLimit({ ...base, estimatedInputTokens: 189000 });
  assert.equal(floorClamped.remainingTokens, 1000);
  assert.equal(floorClamped.maxOutputTokens, 1000);
  assert.ok(floorClamped.maxOutputTokens <= floorClamped.ceilingOutputTokens);
  assert.throws(() => resolveRequestOutputLimit({ ...base, estimatedInputTokens: 190000 }),
    /context_window_too_small/);
  assert.throws(() => resolveRequestOutputLimit({
    model: model({ contextWindow: 1000, maxTokens: 1000 }), effort: 'none', estimatedInputTokens: 0,
  }), /context_window_too_small/);
});

test('usage extraction handles all four protocols and malformed shapes', () => {
  assert.deepEqual(extractUsage('anthropic-messages', {
    type: 'message_start',
    message: { usage: { input_tokens: 120, cache_creation_input_tokens: 30, cache_read_input_tokens: 50, output_tokens: 2 } },
  }), { inputTokens: 200, outputTokens: 2 });
  assert.deepEqual(extractUsage('anthropic-messages', {
    type: 'message_delta', usage: { output_tokens: 25 },
  }), { outputTokens: 25 });
  assert.deepEqual(extractUsage('anthropic-messages', {
    type: 'message_start', message: { usage: { input_tokens: 'bad', cache_read_input_tokens: 10 } },
  }), { inputTokens: 10 });
  assert.equal(extractUsage('anthropic-messages', {
    type: 'message_start', message: { usage: { input_tokens: -1 } },
  }), null);

  assert.deepEqual(extractUsage('openai-completions', {
    choices: [], usage: { prompt_tokens: 88, completion_tokens: 12 },
  }), { inputTokens: 88, outputTokens: 12 });
  assert.equal(extractUsage('openai-completions', { usage: { prompt_tokens: '88' } }), null);
  assert.equal(extractUsage('openai-completions', { choices: [{ delta: { content: 'x' } }] }), null);

  assert.deepEqual(extractUsage('openai-responses', {
    type: 'response.completed', response: { usage: { input_tokens: 70, output_tokens: 5 } },
  }), { inputTokens: 70, outputTokens: 5 });
  assert.equal(extractUsage('openai-responses', {
    type: 'response.output_text.delta', response: { usage: { input_tokens: 70 } },
  }), null);

  assert.deepEqual(extractUsage('google-generative-ai', {
    usageMetadata: { promptTokenCount: 55, candidatesTokenCount: 9 },
  }), { inputTokens: 55, outputTokens: 9 });
  assert.equal(extractUsage('google-generative-ai', { usageMetadata: { promptTokenCount: 1.5 } }), null);
  assert.equal(extractUsage('unknown', { usage: { input_tokens: 1 } }), null);
  assert.equal(extractUsage('anthropic-messages', null), null);
  assert.equal(extractUsage('anthropic-messages', []), null);

  assert.deepEqual(mergeUsage({ inputTokens: 200, outputTokens: 2 }, { outputTokens: 25 }),
    { inputTokens: 200, outputTokens: 25 });
  assert.deepEqual(mergeUsage({ inputTokens: 10 }, { inputTokens: 5, outputTokens: 3 }),
    { inputTokens: 10, outputTokens: 3 });
  assert.equal(mergeUsage(null, null), null);
  assert.equal(mergeUsage({ inputTokens: NaN }, { inputTokens: -2 }), null);
});

test('usage anchors are session/model/system/tools/window bound and LRU bounded', () => {
  const tools = [{ name: 't', description: 'tool', parameters: { type: 'object' } }];
  const m = model({ effort: 'low' });
  const base = { sessionId: 's1', model: m, effort: m.effort, system: 'sys', tools, contextLimit: m.contextWindow };
  const store = createUsageAnchorStore({ maxEntries: 2 });
  assert.equal(store.size, 0);
  assert.equal(store.get(base), null);
  assert.equal(store.record({ ...base, inputTokens: 0, messageCount: 0, messagesHash: 'h' }), false);
  assert.equal(store.record({ ...base, inputTokens: 10, messageCount: -1, messagesHash: 'h' }), false);
  assert.equal(store.record({ ...base, inputTokens: 10, messageCount: 1, messagesHash: '' }), false);
  assert.equal(store.record({ ...base, inputTokens: 10, messageCount: 1, messagesHash: 'h', fixedTokens: 5 }), true);
  assert.equal(store.size, 1);
  assert.deepEqual(store.get(base), {
    sessionId: 's1', messageCount: 1, messagesHash: 'h', fixedTokens: 5, inputTokens: 10, outputTokens: 0,
  });
  assert.equal(store.get({ ...base, sessionId: 's2' }), null);
  assert.equal(store.get({ ...base, model: { ...m, providerId: 'other' } }), null);
  assert.equal(store.get({ ...base, model: { ...m, modelId: 'other' } }), null);
  assert.equal(store.get({ ...base, model: { ...m, apiFormat: 'openai-responses' } }), null);
  assert.equal(store.get({ ...base, effort: 'high' }), null);
  assert.equal(store.get({ ...base, system: 'other sys' }), null);
  assert.equal(store.get({ ...base, tools: [] }), null);
  assert.equal(store.get({ ...base, contextLimit: 64000 }), null);
  assert.equal(store.get({ ...base, model: { ...m, contextWindow: 64000 }, contextLimit: undefined }), null);
  // Window override to the same numeric window is the same anchor key.
  assert.ok(store.get({ ...base, model: { ...m, contextWindow: 200000 }, contextLimit: 128000 }));

  assert.equal(store.record({ ...base, sessionId: 's2', inputTokens: 20, messageCount: 1, messagesHash: 'h' }), true);
  assert.equal(store.record({ ...base, sessionId: 's3', inputTokens: 30, messageCount: 1, messagesHash: 'h' }), true);
  assert.equal(store.size, 2);
  assert.equal(store.get({ ...base, sessionId: 's1' }), null);
  assert.ok(store.get({ ...base, sessionId: 's2' }));
  assert.ok(store.get({ ...base, sessionId: 's3' }));
  // Refreshing s2 makes s3 the least recently used entry; s4 evicts s3.
  assert.ok(store.get({ ...base, sessionId: 's2' }));
  assert.equal(store.record({ ...base, sessionId: 's4', inputTokens: 40, messageCount: 1, messagesHash: 'h' }), true);
  assert.ok(store.get({ ...base, sessionId: 's2' }));
  assert.equal(store.get({ ...base, sessionId: 's3' }), null);
  assert.equal(store.invalidate('s2'), 1);
  assert.equal(store.get({ ...base, sessionId: 's2' }), null);
  assert.equal(store.invalidate(''), 0);
  store.clear();
  assert.equal(store.size, 0);
});

test('anchor projection only trusts an intact message prefix', () => {
  const messages = [
    { role: 'system', content: 'space' },
    { role: 'user', content: 'old' },
    { role: 'assistant', content: 'reply' },
    { role: 'user', content: 'new question' },
  ];
  const anchor = {
    inputTokens: 100,
    outputTokens: 5,
    messageCount: 3,
    messagesHash: hashMessages(messages.slice(0, 3)),
    fixedTokens: 50,
  };
  const added = estimateMessageTokens(messages.slice(3));
  assert.equal(projectAnchorInputTokens({ anchor, messages, fixedTokens: 50 }), 100 + added);
  assert.equal(projectAnchorInputTokens({ anchor, messages, fixedTokens: 70 }), 100 + added + 20);
  assert.equal(projectAnchorInputTokens({ anchor, messages, fixedTokens: 30 }), 100 + added);
  assert.equal(projectAnchorInputTokens({
    anchor, messages: [{ ...messages[0] }, messages[1], messages[2], messages[3]], fixedTokens: 50,
  }), 100 + added);
  const changed = [{ ...messages[0], content: 'changed' }, ...messages.slice(1)];
  assert.equal(projectAnchorInputTokens({ anchor, messages: changed, fixedTokens: 50 }), null);
  assert.equal(projectAnchorInputTokens({ anchor, messages: messages.slice(0, 2), fixedTokens: 50 }), null);
  assert.equal(projectAnchorInputTokens({ anchor: { ...anchor, messagesHash: 'bad' }, messages, fixedTokens: 50 }), null);
  assert.equal(projectAnchorInputTokens({ anchor: { ...anchor, inputTokens: 0 }, messages, fixedTokens: 50 }), null);
  assert.equal(projectAnchorInputTokens({ anchor: null, messages, fixedTokens: 50 }), null);
  assert.equal(projectAnchorInputTokens({ anchor, messages: null, fixedTokens: 50 }), null);
  // Hash helpers are deterministic and change with content.
  assert.equal(hashMessages(messages), hashMessages(messages.map(m => ({ ...m }))));
  assert.notEqual(hashMessages(messages), hashMessages(changed));
  assert.equal(hashText('abc').length, 64);
});

test('trimOldestTurn drops one complete turn and preserves system/current turn', () => {
  assert.equal(trimOldestTurn(null), false);
  const single = [{ role: 'system', content: 's' }, { role: 'user', content: 'u1' }];
  assert.equal(trimOldestTurn(single), false);
  assert.equal(single.length, 2);
  assert.equal(trimOldestTurn([{ role: 'assistant', content: 'a' }]), false);
  const messages = [
    { role: 'system', content: 's' },
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: 'a1', toolCall: { id: 'c1', name: 'x', args: {} } },
    { role: 'tool', toolCallId: 'c1', name: 'x', content: 'r1' },
    { role: 'assistant', content: 'done1' },
    { role: 'user', content: 'u2' },
    { role: 'assistant', content: 'a2' },
  ];
  assert.equal(trimOldestTurn(messages), true);
  assert.deepEqual(messages.map(m => m.content), ['s', 'u2', 'a2']);
  assert.equal(trimOldestTurn(messages), false);
  assert.deepEqual(messages.map(m => m.content), ['s', 'u2', 'a2']);
});

test('omitOldestLargeToolOutput replaces only large re-fetchable results with a reference placeholder', () => {
  assert.equal(TOOL_OUTPUT_OMIT_MIN_TOKENS, 200);
  assert.deepEqual([...REFETCHABLE_TOOL_NAMES].sort(), [
    'glob', 'grep', 'list_attachments', 'list_deliverables', 'read', 'read_attachment', 'read_deliverable', 'search_files',
  ]);
  assert.equal(omitOldestLargeToolOutput(null), false);
  assert.equal(omitOldestLargeToolOutput([]), false);
  const small = { role: 'tool', toolCallId: 'c_small', name: 'read_attachment', content: 'x'.repeat(300) };
  const nonRefetch = { role: 'tool', toolCallId: 'c_deliver', name: 'deliver_file', content: 'x'.repeat(24000) };
  const big = { role: 'tool', toolCallId: 'c_read', name: 'read_attachment', content: 'x'.repeat(24000) };
  const later = { role: 'tool', toolCallId: 'c_search', name: 'search_files', content: 'y'.repeat(24000) };
  const messages = [{ role: 'user', content: 'q' }, small, nonRefetch, big, later, { role: 'assistant', content: 'a' }];
  assert.equal(omitOldestLargeToolOutput(messages), true);
  assert.equal(big.omitted, true);
  assert.equal(later.omitted, undefined, 'only the oldest eligible result is omitted per call');
  const placeholder = JSON.parse(big.content);
  assert.equal(placeholder.ok, true);
  assert.equal(placeholder.omitted, true);
  assert.equal(placeholder.tool, 'read_attachment');
  assert.equal(placeholder.tool_call_id, 'c_read');
  assert.equal(placeholder.original_chars, 24000);
  assert.ok(placeholder.note.includes('call the same tool again'));
  assert.equal(small.omitted, undefined);
  assert.equal(small.content, 'x'.repeat(300));
  assert.equal(nonRefetch.omitted, undefined, 'side-effecting tool output is never replaced');
  assert.equal(omitOldestLargeToolOutput(messages), true);
  assert.equal(later.omitted, true);
  assert.equal(omitOldestLargeToolOutput(messages), false, 'already omitted results are not rewritten again');
  // Threshold can be raised by the caller, and malformed entries are skipped.
  const custom = { role: 'tool', toolCallId: 'c', name: 'list_deliverables', content: 'z'.repeat(900) };
  assert.equal(omitOldestLargeToolOutput([custom], { minTokens: 1000 }), false);
  assert.equal(custom.omitted, undefined);
  assert.equal(omitOldestLargeToolOutput([null, { role: 'tool', name: 'read_attachment', content: 5 }]), false);
});
