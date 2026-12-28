// SPDX-License-Identifier: AGPL-3.0-only
// V12 independent research prototype: provider usage extraction, official vs
// mobile aggregation conventions, context-cost estimates and compaction repair.

export function countToken(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function nonNegativeInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function sumPresent(values) {
  let total = 0;
  let seen = false;
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      total += value;
      seen = true;
    }
  }
  return seen ? total : undefined;
}

function usageFields(inputTokens, outputTokens) {
  const result = {};
  if (inputTokens !== undefined) result.inputTokens = inputTokens;
  if (outputTokens !== undefined) result.outputTokens = outputTokens;
  return Object.keys(result).length ? result : null;
}

// Mirrors bunny-context-budget.mjs extractUsage. Anthropic input includes
// cache creation and cache read; OpenAI/Responses/Google use prompt/input.
export function extractUsage(apiFormat, event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
  if (apiFormat === 'anthropic-messages') {
    let usage;
    if (event.type === 'message_start') usage = event.message?.usage;
    else if (event.type === 'message_delta') usage = event.usage;
    if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
    const input = sumPresent([usage.input_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens]);
    return usageFields(input, nonNegativeInteger(usage.output_tokens));
  }
  if (apiFormat === 'openai-completions') {
    const usage = event.usage;
    if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
    return usageFields(nonNegativeInteger(usage.prompt_tokens), nonNegativeInteger(usage.completion_tokens));
  }
  if (apiFormat === 'openai-responses') {
    if (event.type !== 'response.completed') return null;
    const usage = event.response?.usage;
    if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
    return usageFields(nonNegativeInteger(usage.input_tokens), nonNegativeInteger(usage.output_tokens));
  }
  if (apiFormat === 'google-generative-ai') {
    const usage = event.usageMetadata;
    if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
    return usageFields(nonNegativeInteger(usage.promptTokenCount), nonNegativeInteger(usage.candidatesTokenCount));
  }
  return null;
}

function maxDefined(left, right) {
  const values = [left, right].filter((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0);
  return values.length ? Math.max(...values) : undefined;
}

export function mergeUsage(total, part) {
  const first = total && typeof total === 'object' && !Array.isArray(total) ? total : {};
  const second = part && typeof part === 'object' && !Array.isArray(part) ? part : {};
  return usageFields(
    maxDefined(first.inputTokens, second.inputTokens),
    maxDefined(first.outputTokens, second.outputTokens),
  );
}

export function cacheTokensFromEvent(event) {
  const usage = event?.message?.usage ?? event?.response?.usage ?? event?.usage;
  const raw = usage?.cache_read_input_tokens ??
    usage?.prompt_tokens_details?.cached_tokens ??
    usage?.input_tokens_details?.cached_tokens ??
    event?.usageMetadata?.cachedContentTokenCount;
  return countToken(raw);
}

// Consume a stream like bunny-chief-policy.mjs observe(): max usage per field,
// max cached across events, then one tally row per admitted request.
export function consumeUsageEvents(apiFormat, events) {
  let usage = null;
  let cached = 0;
  for (const event of events) {
    const part = extractUsage(apiFormat, event);
    if (part) usage = mergeUsage(usage, part);
    cached = Math.max(cached, cacheTokensFromEvent(event));
  }
  return { usage, cached };
}

export function createMobileUsageTotals() {
  return { calls: 0, reported: 0, input: 0, output: 0, cached: 0, retries: 0 };
}

// bunny_usage_v2 row update: one row per step call, reported flag only when
// inputTokens > 0, cached capped at input, retries accumulated separately.
export function recordMobileUsage(totals, sample = {}) {
  const input = countToken(sample.inputTokens);
  const output = countToken(sample.outputTokens);
  return {
    calls: totals.calls + 1,
    reported: totals.reported + (input > 0 ? 1 : 0),
    input: totals.input + input,
    output: totals.output + output,
    cached: totals.cached + Math.min(countToken(sample.cached), input),
    retries: totals.retries + countToken(sample.retries),
  };
}

export function summarizeMobileUsage(totals) {
  return {
    ...totals,
    cacheHitRatio: totals.input > 0 ? totals.cached / totals.input : null,
    usageCoverage: totals.calls > 0 ? totals.reported / totals.calls : null,
  };
}

export function estimateContextCost({ planned, fixed }) {
  const plannedInput = planned === null || planned === undefined ? null : countToken(planned);
  const fixedTokens = countToken(fixed);
  return {
    plannedInputTokens: plannedInput,
    fixedTokens,
    estimatedFixedShare: plannedInput !== null && plannedInput > 0 ? fixedTokens / plannedInput : null,
    estimatedMessageTokens: plannedInput !== null ? Math.max(0, plannedInput - fixedTokens) : null,
  };
}

function numericValue(value) {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

// Mirrors pi-usage.ts normalizePiUsage: pi input/output wins when either > 0,
// otherwise total_tokens becomes input and output is 0.
export function normalizePiUsage(usage) {
  const raw = usage && typeof usage === 'object' ? usage : {};
  const piInput = numericValue(raw.input);
  const piOutput = numericValue(raw.output);
  const usePi = piInput > 0 || piOutput > 0;
  const normalized = {
    inputTokens: usePi ? piInput : numericValue(raw.total_tokens),
    outputTokens: usePi ? piOutput : 0,
    reasoningTokens: numericValue(raw.reasoning),
    cacheReadTokens: numericValue(raw.cacheRead ?? raw.cache?.read ?? raw.cache_read),
    cacheWriteTokens: numericValue(raw.cacheWrite ?? raw.cache?.write ?? raw.cache_write),
  };
  const sum = normalized.inputTokens + normalized.outputTokens + normalized.reasoningTokens +
    normalized.cacheReadTokens + normalized.cacheWriteTokens;
  return sum === 0 ? undefined : normalized;
}

export function extractPiMessageUsage(message) {
  if (!message || typeof message !== 'object' || message.role !== 'assistant') return undefined;
  const raw = message.usage;
  if (!raw || typeof raw !== 'object') return undefined;
  const normalized = normalizePiUsage(raw);
  if (!normalized) return undefined;
  const costTotal = raw.cost?.total;
  return {
    ...normalized,
    costUsd: typeof costTotal === 'number' && Number.isFinite(costTotal) ? costTotal : null,
    timestamp: typeof message.timestamp === 'number' && Number.isFinite(message.timestamp) ? message.timestamp : undefined,
  };
}

// Official usage repository: one row per committed assistant message with
// usage (not per distinct turn); totalTokens excludes cache read/write.
export function aggregateOfficialUsage(rows) {
  let inputTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let costUsd = 0;
  for (const row of rows) {
    inputTokens += countToken(row.inputTokens);
    outputTokens += countToken(row.outputTokens);
    reasoningTokens += countToken(row.reasoningTokens);
    cacheReadTokens += countToken(row.cacheReadTokens);
    cacheWriteTokens += countToken(row.cacheWriteTokens);
    costUsd += typeof row.costUsd === 'number' && Number.isFinite(row.costUsd) && row.costUsd > 0 ? row.costUsd : 0;
  }
  const promptTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
    costUsd,
    turns: rows.length,
    totalTokens: inputTokens + outputTokens + reasoningTokens,
    cache: promptTokens > 0
      ? { freshInputTokens: inputTokens, cacheReadTokens, cacheWriteTokens, promptTokens, cacheReadRatio: cacheReadTokens / promptTokens }
      : null,
  };
}

// --- Compaction display records -------------------------------------------

export const COMPACTION_KINDS = Object.freeze(['compaction_start', 'compaction', 'compaction_failed']);

// Mirrors stale-compaction-repair.ts: a start record is stale when it was not
// emitted by this process or is not the last message; patch it to failed.
export function staleCompactionRepair(messages, processStartedAtMs) {
  const repairedIds = [];
  const next = messages.map((message, index) => {
    if (!message || message.kind !== 'compaction_start') return message;
    const emittedByThisProcess = typeof message.timestamp === 'number' && message.timestamp >= processStartedAtMs;
    const stale = !emittedByThisProcess || index !== messages.length - 1;
    if (!stale) return message;
    repairedIds.push(message.id ?? message.msg_id ?? index);
    return { ...message, kind: 'compaction_failed' };
  });
  return { messages: next, repairedIds, changed: repairedIds.length > 0 };
}

export function describeCompactionCell(message) {
  if (!message || !COMPACTION_KINDS.includes(message.kind)) return undefined;
  const status = message.kind === 'compaction_start' ? 'running' : message.kind === 'compaction' ? 'succeeded' : 'failed';
  const tokensBefore = nonNegativeInteger(message.tokensBefore ?? message.metadata?.tokensBefore);
  const tokensAfter = nonNegativeInteger(message.tokensAfter ?? message.metadata?.tokensAfter);
  const hasDelta = status === 'succeeded' && tokensBefore !== undefined && tokensAfter !== undefined;
  return {
    status,
    title: status === 'running' ? 'Compacting context' : status === 'failed' ? 'Context compaction failed' : 'Context compacted',
    tokenDelta: hasDelta ? tokensBefore + ' → ' + tokensAfter + ' tokens' : '',
    error: status === 'failed' ? (typeof message.error === 'string' ? message.error : null) : null,
  };
}
