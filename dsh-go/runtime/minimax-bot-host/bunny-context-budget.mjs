// SPDX-License-Identifier: AGPL-3.0-only
// Dynamic context budgeting for Bunny model calls. Pure functions only: this
// module estimates request tokens conservatively (UTF-8 bytes, CJK aware),
// resolves protocol-consistent output limits, extracts provider usage and keeps
// per-session usage anchors. Transport byte limits stay in bunny-actions.mjs
// and are enforced independently.
import { createHash } from 'node:crypto';

// Mirrors official settings.ts contextWindowFallback and reserveTokens, plus
// the provider-budget output floor. Constants are exported so tests lock the
// exact boundaries.
export const DEFAULT_CONTEXT_WINDOW_TOKENS = 128000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 16384;
export const OUTPUT_FLOOR_RESERVE_TOKENS = 16384;
export const MAX_OUTPUT_RESERVE_RATIO = 0.5;
export const SAFETY_MIN_TOKENS = 1024;
export const SAFETY_WINDOW_RATIO = 0.05;
export const TRIGGER_RATIO = 0.75;
export const RETAINED_TARGET_RATIO = 0.6;
export const REQUEST_WRAPPER_TOKENS = 64;
export const MESSAGE_OVERHEAD_TOKENS = 4;
export const MEDIA_TOKEN_STAND_IN = 4800;
export const USAGE_ANCHOR_MAX_ENTRIES = 256;
export const TOOL_OUTPUT_OMIT_MIN_TOKENS = 200;

// Only read-only tools whose data lives in the attachment/deliverable store can
// be replaced by a re-fetchable placeholder. Side-effecting results are kept.
export const REFETCHABLE_TOOL_NAMES = Object.freeze([
  'glob', 'grep', 'read', 'list_deliverables', 'search_files', 'read_deliverable', 'list_attachments', 'read_attachment',
]);

// Mirrors official packages/shared/src/thinking-effort.ts ranks.
export const EFFORT_RANKS = Object.freeze(new Map(Object.entries({
  off: 1, none: 1, on: 2, minimal: 3, min: 3, low: 4, light: 4, medium: 5,
  med: 5, normal: 5, standard: 5, high: 6, xhigh: 7, 'x-high': 7, max: 8,
  maximum: 8, ultra: 9,
})));

export const PROTOCOL_OUTPUT_FIELDS = Object.freeze({
  'anthropic-messages': 'max_tokens',
  'openai-completions': 'max_completion_tokens',
  'openai-responses': 'max_output_tokens',
  'google-generative-ai': 'generationConfig.maxOutputTokens',
});

const UNKNOWN_EFFORT_RANK = 5;

function stringTokens(text) {
  if (typeof text !== 'string' || !text.length) return 0;
  let ascii = 0;
  let nonAsciiBytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) ascii++;
    else if (code < 0x800) nonAsciiBytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      // Count a surrogate pair as four UTF-8 bytes; a lone surrogate is a
      // malformed three-byte sequence and must not swallow the next character.
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) { nonAsciiBytes += 4; i++; }
      else nonAsciiBytes += 3;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      nonAsciiBytes += 3;
    } else nonAsciiBytes += 3;
  }
  // ASCII at three characters per token and non-ASCII at two UTF-8 bytes per
  // token are deliberately conservative for CJK-heavy conversation text.
  return Math.ceil(ascii / 3) + Math.ceil(nonAsciiBytes / 2);
}

export function estimateTokens(value) {
  try {
    if (typeof value === 'string') return stringTokens(value);
    if (value === undefined || value === null) return 0;
    if (typeof value === 'number' || typeof value === 'boolean') return stringTokens(String(value));
    if (typeof value === 'bigint') return stringTokens(value.toString());
    const serialized = JSON.stringify(value);
    if (typeof serialized === 'string') return stringTokens(serialized);
    return stringTokens(String(value));
  } catch {
    // Never let an unexpected value abort a reply; fall back to a small fixed
    // conservative estimate instead of silently returning zero.
    return REQUEST_WRAPPER_TOKENS;
  }
}

export function estimateMessageTokens(messages) {
  if (!Array.isArray(messages)) return 0;
  let total = 0;
  let previousMinute;
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    total += MESSAGE_OVERHEAD_TOKENS;
    if(message.bunnyMinute && message.bunnyMinute!==previousMinute){
      previousMinute=message.bunnyMinute;
      total+=estimateTokens('<agent-context>date: '+message.bunnyMinute+'</agent-context>\n');
    }
    if (message.content !== undefined && message.content !== null) {
      total += estimateTokens(message.content);
    }
    if (typeof message.name === 'string') total += estimateTokens(message.name);
    if (typeof message.toolCallId === 'string') total += estimateTokens(message.toolCallId);
    if (message.toolCall !== undefined) total += estimateTokens(message.toolCall);
  }
  return total;
}

// Replaces the oldest large tool output that can be fetched again with a
// compact reference placeholder. Mutates the in-memory request view only;
// persisted messages and external files are never touched. Returns true when
// one message was omitted so callers can re-check the budget.
export function omitOldestLargeToolOutput(messages, { minTokens = TOOL_OUTPUT_OMIT_MIN_TOKENS } = {}) {
  if (!Array.isArray(messages)) return false;
  const threshold = Number.isFinite(minTokens) && minTokens > 0 ? minTokens : TOOL_OUTPUT_OMIT_MIN_TOKENS;
  for (const message of messages) {
    if (!message || typeof message !== 'object' || message.role !== 'tool') continue;
    if (message.omitted === true || typeof message.content !== 'string') continue;
    if (!REFETCHABLE_TOOL_NAMES.includes(message.name)) continue;
    if (estimateTokens(message.content) < threshold) continue;
    const originalChars = message.content.length;
    message.omitted = true;
    message.content = JSON.stringify({
      ok: true,
      omitted: true,
      tool: message.name,
      tool_call_id: typeof message.toolCallId === 'string' ? message.toolCallId : null,
      original_chars: originalChars,
      note: 'Old tool output omitted to fit the model context. Original data remains retrievable; call the same tool again with narrower parameters if needed.',
    });
    return true;
  }
  return false;
}

export function estimateAttachmentTokens(file) {
  if (!file || typeof file !== 'object') return 0;
  let total = 0;
  for (const value of [file.name, file.mime, file.kind, file.localFileId, file.assetId, file.path]) {
    if (typeof value === 'string' && value) total += estimateTokens(value) + 1;
  }
  const media = file.media === 'image' || file.kind === 'image' || file.kind === 'video' ||
    file.kind === 'pdf' || typeof file.ref === 'string' || typeof file.data === 'string';
  if (media) total += MEDIA_TOKEN_STAND_IN;
  if (typeof file.text === 'string') total += estimateTokens(file.text) + 32;
  if (file.localFileId || file.local === true) total += 24;
  return total;
}

export function hashText(text) {
  const value = typeof text === 'string' ? text : JSON.stringify(text ?? null) ?? '';
  return createHash('sha256').update(value).digest('hex');
}

export function hashMessages(messages) {
  return hashText(JSON.stringify(Array.isArray(messages) ? messages : []));
}

export function resolveWindowTokens(model, contextLimit) {
  if (Number.isSafeInteger(contextLimit) && contextLimit > 0 &&
      !(Number.isSafeInteger(model?.contextWindow) && model.contextWindow > 0 && contextLimit > model.contextWindow)) {
    return { windowTokens: contextLimit, windowKnown: true, windowSource: 'override' };
  }
  const configured = model?.contextWindow;
  if (Number.isSafeInteger(configured) && configured > 0) {
    return { windowTokens: configured, windowKnown: true, windowSource: 'model' };
  }
  return { windowTokens: DEFAULT_CONTEXT_WINDOW_TOKENS, windowKnown: false, windowSource: 'fallback' };
}

export function thinkingReserveForRank(rank) {
  if (!Number.isSafeInteger(rank) || rank <= 1) return 0;
  if (rank <= 3) return 1024;
  if (rank === 4) return 2048;
  if (rank === 5) return 8192;
  // Official adjustMaxTokensForThinking clamps xhigh/max to the high budget.
  return 16384;
}

export function normalizeEffort(effort) {
  if (typeof effort !== 'string' || !effort.trim()) {
    return { effort: undefined, rank: 1, thinkingReserveTokens: 0 };
  }
  const normalized = effort.trim();
  const rank = EFFORT_RANKS.get(normalized.toLowerCase()) ?? UNKNOWN_EFFORT_RANK;
  return { effort: normalized, rank, thinkingReserveTokens: thinkingReserveForRank(rank) };
}

export function resolveOutputLimit({ model, effort, contextLimit } = {}) {
  const apiFormat = model?.apiFormat;
  if (typeof apiFormat !== 'string' || !Object.prototype.hasOwnProperty.call(PROTOCOL_OUTPUT_FIELDS, apiFormat)) {
    throw Error('bunny_format_unsupported');
  }
  const window = resolveWindowTokens(model, contextLimit);
  const normalized = normalizeEffort(effort === undefined ? model?.effort : effort);
  const configuredMaxTokens = Number.isSafeInteger(model?.maxTokens) && model.maxTokens > 0
    ? model.maxTokens : DEFAULT_MAX_OUTPUT_TOKENS;
  const safetyTokens = Math.max(SAFETY_MIN_TOKENS, Math.floor(window.windowTokens * SAFETY_WINDOW_RATIO));
  const windowOutputCap = Math.max(1, Math.floor(window.windowTokens * MAX_OUTPUT_RESERVE_RATIO));
  // Planning reserve holds back enough room for output and reasoning; the
  // protocol request limit never exceeds the model's configured output cap.
  const outputReserveTokens = Math.min(
    Math.max(configuredMaxTokens, normalized.thinkingReserveTokens), windowOutputCap);
  const maxOutputTokens = Math.min(configuredMaxTokens, windowOutputCap);
  const outputFloorTokens = Math.min(maxOutputTokens, OUTPUT_FLOOR_RESERVE_TOKENS);
  return {
    apiFormat,
    field: PROTOCOL_OUTPUT_FIELDS[apiFormat],
    windowTokens: window.windowTokens,
    windowKnown: window.windowKnown,
    windowSource: window.windowSource,
    effort: normalized.effort,
    effortRank: normalized.rank,
    thinkingReserveTokens: normalized.thinkingReserveTokens,
    configuredMaxTokens,
    safetyTokens,
    outputReserveTokens,
    maxOutputTokens,
    outputFloorTokens,
  };
}

export function computeContextBudget({
  model, effort, system, tools, attachments, latestUser, contextLimit, messages,
} = {}) {
  const output = resolveOutputLimit({ model, effort, contextLimit });
  const systemTokens = estimateTokens(typeof system === 'string' ? system : '');
  const toolTokens = Array.isArray(tools) ? (tools.length ? estimateTokens(tools) : 0) : estimateTokens(tools);
  const attachmentTokens = estimateAttachmentTokens(attachments);
  const fixedTokens = systemTokens + toolTokens + attachmentTokens + REQUEST_WRAPPER_TOKENS;
  const latestUserTokens = typeof latestUser === 'string' ? estimateTokens(latestUser)
    : latestUser && typeof latestUser === 'object'
      ? estimateMessageTokens(Array.isArray(latestUser) ? latestUser : [latestUser]) : 0;
  const inputCapacityTokens = output.windowTokens - output.outputReserveTokens - output.safetyTokens;
  const availableInputTokens = Math.max(0, inputCapacityTokens - fixedTokens);
  if (availableInputTokens <= 0 || latestUserTokens > availableInputTokens) {
    throw Error('context_window_too_small');
  }
  const estimatedMessageTokens = estimateMessageTokens(messages);
  return {
    ...output,
    systemTokens,
    toolTokens,
    attachmentTokens,
    fixedTokens,
    latestUserTokens,
    inputCapacityTokens,
    availableInputTokens,
    triggerTokens: Math.floor(availableInputTokens * TRIGGER_RATIO),
    retainedTargetTokens: Math.floor(availableInputTokens * RETAINED_TARGET_RATIO),
    estimatedMessageTokens,
  };
}

export function resolveRequestOutputLimit({
  model, effort, contextLimit, estimatedInputTokens,
} = {}) {
  const output = resolveOutputLimit({ model, effort, contextLimit });
  const estimated = Number.isFinite(estimatedInputTokens) && estimatedInputTokens >= 0
    ? Math.floor(estimatedInputTokens) : 0;
  const remaining = output.windowTokens - estimated - output.safetyTokens;
  if (remaining < 1) throw Error('context_window_too_small');
  const ceilingOutputTokens = output.maxOutputTokens;
  const dynamic = Math.min(ceilingOutputTokens, Math.max(output.outputFloorTokens, remaining));
  const maxOutputTokens = Math.min(dynamic, Math.floor(remaining));
  if (maxOutputTokens < 1) throw Error('context_window_too_small');
  return {
    ...output,
    ceilingOutputTokens,
    estimatedInputTokens: estimated,
    remainingTokens: Math.floor(remaining),
    maxOutputTokens,
    requestOutputTokens: maxOutputTokens,
  };
}

function nonNegativeInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function sumPresent(values) {
  let sum = 0;
  let found = false;
  for (const value of values) {
    const number = nonNegativeInteger(value);
    if (number === undefined) continue;
    sum += number;
    found = true;
  }
  return found ? sum : undefined;
}

function usageFields(inputTokens, outputTokens) {
  const result = {};
  if (inputTokens !== undefined) result.inputTokens = inputTokens;
  if (outputTokens !== undefined) result.outputTokens = outputTokens;
  return Object.keys(result).length ? result : null;
}

export function extractUsage(apiFormat, event) {
  try {
    if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
    if (apiFormat === 'anthropic-messages') {
      let usage;
      if (event.type === 'message_start') usage = event.message?.usage;
      else if (event.type === 'message_delta') usage = event.usage;
      if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
      const input = sumPresent([
        usage.input_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens,
      ]);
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
      return usageFields(nonNegativeInteger(usage.promptTokenCount),
        nonNegativeInteger(usage.candidatesTokenCount));
    }
    return null;
  } catch {
    return null;
  }
}

export function mergeUsage(total, part) {
  const first = total && typeof total === 'object' && !Array.isArray(total) ? total : {};
  const second = part && typeof part === 'object' && !Array.isArray(part) ? part : {};
  const inputTokens = maxDefined(first.inputTokens, second.inputTokens);
  const outputTokens = maxDefined(first.outputTokens, second.outputTokens);
  return usageFields(inputTokens, outputTokens);
}

function maxDefined(a, b) {
  const left = nonNegativeInteger(a);
  const right = nonNegativeInteger(b);
  if (left === undefined) return right;
  if (right === undefined) return left;
  return Math.max(left, right);
}

function stableHash(value) {
  try {
    return hashText(value);
  } catch {
    return null;
  }
}

function anchorKey({ sessionId, model, effort, system, tools, contextLimit }) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  if (!model || typeof model !== 'object') return null;
  if (typeof model.providerId !== 'string' || typeof model.modelId !== 'string' ||
      typeof model.apiFormat !== 'string' ||
      !Object.prototype.hasOwnProperty.call(PROTOCOL_OUTPUT_FIELDS, model.apiFormat)) return null;
  const window = resolveWindowTokens(model, contextLimit);
  const normalized = normalizeEffort(effort === undefined ? model.effort : effort);
  const systemHash = stableHash(typeof system === 'string' ? system : '');
  const toolsHash = stableHash(Array.isArray(tools) ? tools : []);
  if (!systemHash || !toolsHash) return null;
  return JSON.stringify([
    sessionId, model.providerId, model.modelId, model.apiFormat,
    normalized.effort ?? '', normalized.rank, window.windowTokens, model.maxTokens ?? null, systemHash, toolsHash,
  ]);
}

export function createUsageAnchorStore({ maxEntries = USAGE_ANCHOR_MAX_ENTRIES } = {}) {
  const limit = Number.isSafeInteger(maxEntries) && maxEntries > 0 ? maxEntries : USAGE_ANCHOR_MAX_ENTRIES;
  const entries = new Map();
  function get(query = {}) {
    const key = anchorKey(query);
    if (!key) return null;
    const entry = entries.get(key);
    if (!entry) return null;
    // Refresh insertion order for a small LRU.
    entries.delete(key);
    entries.set(key, entry);
    return entry;
  }
  function record(input = {}) {
    const key = anchorKey(input);
    if (!key) return false;
    const inputTokens = nonNegativeInteger(input.inputTokens);
    if (inputTokens === undefined || inputTokens <= 0) return false;
    const outputTokens = nonNegativeInteger(input.outputTokens) ?? 0;
    const messageCount = nonNegativeInteger(input.messageCount);
    const fixedTokens = nonNegativeInteger(input.fixedTokens) ?? 0;
    if (messageCount === undefined || typeof input.messagesHash !== 'string' || !input.messagesHash) return false;
    const entry = Object.freeze({
      sessionId: input.sessionId,
      messageCount,
      messagesHash: input.messagesHash,
      fixedTokens,
      inputTokens,
      outputTokens,
    });
    if (entries.has(key)) entries.delete(key);
    entries.set(key, entry);
    while (entries.size > limit) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
    return true;
  }
  function invalidate(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return 0;
    let removed = 0;
    for (const [key, entry] of entries) {
      if (entry.sessionId === sessionId) {
        entries.delete(key);
        removed++;
      }
    }
    return removed;
  }
  function clear() {
    entries.clear();
  }
  return Object.freeze({
    get,
    record,
    invalidate,
    clear,
    get size() { return entries.size; },
  });
}

export function projectAnchorInputTokens({ anchor, messages, fixedTokens } = {}) {
  try {
    if (!anchor || typeof anchor !== 'object' || !Array.isArray(messages)) return null;
    const inputTokens = nonNegativeInteger(anchor.inputTokens);
    const messageCount = nonNegativeInteger(anchor.messageCount);
    const anchorFixed = nonNegativeInteger(anchor.fixedTokens ?? 0);
    const currentFixed = nonNegativeInteger(fixedTokens ?? 0);
    if (inputTokens === undefined || inputTokens <= 0) return null;
    if (messageCount === undefined || messageCount > messages.length) return null;
    if (anchorFixed === undefined || currentFixed === undefined) return null;
    if (typeof anchor.messagesHash !== 'string' || !anchor.messagesHash) return null;
    if (hashMessages(messages.slice(0, messageCount)) !== anchor.messagesHash) return null;
    const addedTokens = estimateMessageTokens(messages.slice(messageCount));
    const fixedDelta = Math.max(0, currentFixed - anchorFixed);
    return inputTokens + addedTokens + fixedDelta;
  } catch {
    return null;
  }
}

// Drops the oldest complete user turn while preserving any leading system
// context. Tool calls/results inside a turn are never split.
export function trimOldestTurn(messages) {
  if (!Array.isArray(messages)) return false;
  const first = messages.findIndex(message => message?.role === 'user');
  if (first < 0) return false;
  const next = messages.findIndex((message, index) => index > first && message?.role === 'user');
  if (next <= first) return false;
  messages.splice(first, next - first);
  return true;
}
