// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractUsage, mergeUsage, cacheTokensFromEvent, consumeUsageEvents,
  createMobileUsageTotals, recordMobileUsage, summarizeMobileUsage,
  estimateContextCost, normalizePiUsage, extractPiMessageUsage,
  aggregateOfficialUsage, staleCompactionRepair, describeCompactionCell,
} from '../model/usage.mjs';

test('extractUsage normalizes four provider formats and ignores non-usage events', () => {
  assert.deepEqual(
    extractUsage('anthropic-messages', { type: 'message_start', message: { usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 90, output_tokens: 0 } } }),
    { inputTokens: 105, outputTokens: 0 },
  );
  assert.deepEqual(
    extractUsage('anthropic-messages', { type: 'message_delta', usage: { output_tokens: 20 } }),
    { outputTokens: 20 },
  );
  assert.equal(extractUsage('anthropic-messages', { type: 'content_block_delta' }), null);
  assert.deepEqual(
    extractUsage('openai-completions', { usage: { prompt_tokens: 100, completion_tokens: 20 } }),
    { inputTokens: 100, outputTokens: 20 },
  );
  assert.equal(extractUsage('openai-responses', { type: 'response.in_progress', response: { usage: {} } }), null);
  assert.deepEqual(
    extractUsage('openai-responses', { type: 'response.completed', response: { usage: { input_tokens: 40, output_tokens: 8 } } }),
    { inputTokens: 40, outputTokens: 8 },
  );
  assert.deepEqual(
    extractUsage('google-generative-ai', { usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 4 } }),
    { inputTokens: 30, outputTokens: 4 },
  );
  assert.equal(extractUsage('unknown', { usage: { prompt_tokens: 1 } }), null);
  assert.equal(extractUsage('openai-completions', null), null);
});

test('stream consumption keeps max usage and max cached across events', () => {
  const events = [
    { type: 'message_start', message: { usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 90, output_tokens: 0 } } },
    { type: 'message_delta', usage: { output_tokens: 20 } },
  ];
  const { usage, cached } = consumeUsageEvents('anthropic-messages', events);
  assert.deepEqual(usage, { inputTokens: 105, outputTokens: 20 });
  assert.equal(cached, 90);
  assert.deepEqual(mergeUsage({ inputTokens: 5, outputTokens: 1 }, { outputTokens: 9 }), { inputTokens: 5, outputTokens: 9 });
  assert.equal(cacheTokensFromEvent({ usage: { prompt_tokens_details: { cached_tokens: 12 } } }), 12);
  assert.equal(cacheTokensFromEvent({ usageMetadata: { cachedContentTokenCount: 7 } }), 7);
});

test('Anthropic mobile ratio and TUI ratio agree only with complete raw fields', () => {
  const { usage, cached } = consumeUsageEvents('anthropic-messages', [
    { type: 'message_start', message: { usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 90 } } },
    { type: 'message_delta', usage: { output_tokens: 20 } },
  ]);
  const mobile = summarizeMobileUsage(recordMobileUsage(createMobileUsageTotals(), {
    inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cached,
  }));
  // Mobile input already includes cache read + cache write (10 + 90 + 5).
  assert.equal(mobile.input, 105);
  assert.equal(mobile.cacheHitRatio, 90 / 105);

  // TUI session cache metrics denominator is fresh + cacheRead + cacheWrite.
  const tuiPrompt = 10 + 90 + 5;
  const tuiRatio = 90 / tuiPrompt;
  assert.ok(Math.abs(mobile.cacheHitRatio - tuiRatio) < 1e-12);

  // Legacy DSH billed input is uncached + cacheRead + cacheWrite.
  const legacyInput = 10 + 90 + 5;
  assert.equal(90 / legacyInput, mobile.cacheHitRatio);
});

test('naive mixing of cached with fresh-only input invalidates the ratio', () => {
  const freshOnly = 10;
  const cached = 90;
  const naive = cached / freshOnly;
  assert.ok(naive > 1);
  // This is why a UI must state whether the input denominator includes cache.
  assert.equal(Number.isFinite(naive), true);
});

test('official usage summary counts rows as turns and excludes cache from totalTokens', () => {
  const rows = [
    { turnId: 't1', inputTokens: 10, outputTokens: 20, reasoningTokens: 5, cacheReadTokens: 90, cacheWriteTokens: 5, costUsd: 0.25 },
    { turnId: 't1', inputTokens: 20, outputTokens: 10, reasoningTokens: 0, cacheReadTokens: 80, cacheWriteTokens: 0, costUsd: 0.5 },
  ];
  const summary = aggregateOfficialUsage(rows);
  assert.equal(summary.turns, 2);
  assert.equal(summary.inputTokens, 30);
  assert.equal(summary.outputTokens, 30);
  assert.equal(summary.reasoningTokens, 5);
  assert.equal(summary.cacheReadTokens, 170);
  assert.equal(summary.cacheWriteTokens, 5);
  assert.equal(summary.totalTokens, 65);
  assert.equal(summary.costUsd, 0.75);
  assert.equal(summary.cache.promptTokens, 205);
  assert.equal(summary.cache.cacheReadRatio, 170 / 205);
  assert.equal(aggregateOfficialUsage([]).cache, null);
});

test('mobile usage accumulator tracks reported coverage and caps cached', () => {
  let totals = createMobileUsageTotals();
  totals = recordMobileUsage(totals, { inputTokens: 105, outputTokens: 20, cached: 90 });
  totals = recordMobileUsage(totals, { inputTokens: 0, outputTokens: 50, cached: 30 });
  totals = recordMobileUsage(totals, { inputTokens: 10, outputTokens: 5, cached: 20, retries: 2 });
  assert.deepEqual(totals, { calls: 3, reported: 2, input: 115, output: 75, cached: 100, retries: 2 });
  const summary = summarizeMobileUsage(totals);
  assert.equal(summary.usageCoverage, 2 / 3);
  assert.equal(summary.cacheHitRatio, 100 / 115);
  const empty = summarizeMobileUsage(createMobileUsageTotals());
  assert.equal(empty.cacheHitRatio, null);
  assert.equal(empty.usageCoverage, null);
});

test('estimateContextCost reports shares safely', () => {
  assert.deepEqual(estimateContextCost({ planned: 1000, fixed: 250 }), {
    plannedInputTokens: 1000, fixedTokens: 250, estimatedFixedShare: 0.25, estimatedMessageTokens: 750,
  });
  assert.deepEqual(estimateContextCost({ planned: 0, fixed: 10 }), {
    plannedInputTokens: 0, fixedTokens: 10, estimatedFixedShare: null, estimatedMessageTokens: 0,
  });
  assert.deepEqual(estimateContextCost({ planned: null, fixed: 10 }), {
    plannedInputTokens: null, fixedTokens: 10, estimatedFixedShare: null, estimatedMessageTokens: null,
  });
  assert.equal(estimateContextCost({ planned: 10, fixed: 50 }).estimatedMessageTokens, 0);
});

test('pi usage normalization falls back to total_tokens and keeps cost', () => {
  assert.deepEqual(normalizePiUsage({ total_tokens: '120' }), {
    inputTokens: 120, outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
  });
  assert.deepEqual(normalizePiUsage({
    input: 10, output: 5, reasoning: 2,
    cache: { read: 30, write: 4 },
  }), {
    inputTokens: 10, outputTokens: 5, reasoningTokens: 2, cacheReadTokens: 30, cacheWriteTokens: 4,
  });
  assert.equal(normalizePiUsage({}), undefined);
  const message = extractPiMessageUsage({
    role: 'assistant', timestamp: 123, usage: { input: 10, output: 5, cost: { total: 0.3 } },
  });
  assert.equal(message.inputTokens, 10);
  assert.equal(message.costUsd, 0.3);
  assert.equal(message.timestamp, 123);
  assert.equal(extractPiMessageUsage({ role: 'user', usage: { input: 10 } }), undefined);
  assert.equal(extractPiMessageUsage({ role: 'assistant', usage: { input: 0, output: 0 } }), undefined);
});

test('stale compaction repair marks old or non-last starts as failed', () => {
  const messages = [
    { msg_id: 'c1', kind: 'compaction_start', timestamp: 100 },
    { msg_id: 'c2', kind: 'compaction', timestamp: 200 },
    { msg_id: 'c3', kind: 'compaction_start', timestamp: 5000 },
  ];
  const repaired = staleCompactionRepair(messages, 1000);
  assert.deepEqual(repaired.repairedIds, ['c1']);
  assert.equal(repaired.messages[0].kind, 'compaction_failed');
  assert.equal(repaired.messages[1].kind, 'compaction');
  assert.equal(repaired.messages[2].kind, 'compaction_start');

  const twoStarts = [
    { msg_id: 'a', kind: 'compaction_start', timestamp: 2000 },
    { msg_id: 'b', kind: 'compaction_start', timestamp: 3000 },
  ];
  const second = staleCompactionRepair(twoStarts, 1000);
  assert.deepEqual(second.repairedIds, ['a']);
  assert.equal(second.messages[0].kind, 'compaction_failed');
  assert.equal(second.messages[1].kind, 'compaction_start');
  assert.equal(staleCompactionRepair([], 1000).changed, false);
});

test('compaction cells render three states with token delta only on success', () => {
  assert.deepEqual(describeCompactionCell({ kind: 'compaction_start' }), {
    status: 'running', title: 'Compacting context', tokenDelta: '', error: null,
  });
  assert.deepEqual(describeCompactionCell({ kind: 'compaction', tokensBefore: 1000, tokensAfter: 200 }), {
    status: 'succeeded', title: 'Context compacted', tokenDelta: '1000 → 200 tokens', error: null,
  });
  assert.deepEqual(describeCompactionCell({ kind: 'compaction_failed', error: 'rate limit' }), {
    status: 'failed', title: 'Context compaction failed', tokenDelta: '', error: 'rate limit',
  });
  assert.equal(describeCompactionCell({ kind: 'other' }), undefined);
});
