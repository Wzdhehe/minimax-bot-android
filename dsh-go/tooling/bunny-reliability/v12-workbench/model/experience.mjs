// SPDX-License-Identifier: AGPL-3.0-only
// V12 independent research prototype: activity folding, transcript display
// modes, plugin mentions, task unread watermark and Bunny read-state conflicts.

export function foldTaskActivity(items) {
  const groups = [];
  let bucket = null;
  const flush = () => {
    if (!bucket) return;
    groups.push({
      type: 'activity',
      thoughts: bucket.items.filter((item) => item.kind === 'thinking').length,
      tools: bucket.items.filter((item) => item.kind === 'tool').length,
      failed: bucket.items.filter((item) => item.kind === 'tool' && item.status === 'failed').length,
      items: bucket.items,
    });
    bucket = null;
  };
  for (const item of items) {
    if (item && (item.kind === 'thinking' || item.kind === 'tool')) {
      if (!bucket) bucket = { items: [] };
      bucket.items.push(item);
    } else {
      flush();
      groups.push({ type: 'item', item });
    }
  }
  flush();
  return groups;
}

// Mirrors resolveTranscriptCellDisplayMode. Ordinary user/assistant messages
// are always expanded; only thinking/tool cells use preview/collapsed.
export function resolveTranscriptDisplayMode(cell) {
  if (cell?.displayMode !== undefined) return cell.displayMode;
  if (cell?.expanded !== undefined) return cell.expanded ? 'expanded' : 'collapsed';
  if (cell?.kind === 'thinking') return typeof cell.content === 'string' && cell.content.trim() ? 'preview' : 'collapsed';
  if (cell?.kind === 'tool') {
    if (cell.status === 'pending' || cell.status === 'running' || cell.status === 'failed') return 'preview';
    if (cell.structuredPreview) return 'collapsed';
    return typeof cell.detail === 'string' && cell.detail.trim() ? 'preview' : 'collapsed';
  }
  return 'expanded';
}

export function boundThinkingPreview(text, edge = 'tail', maxChars = 2000) {
  const value = typeof text === 'string' ? text : '';
  if (value.length <= maxChars) return value;
  if (edge === 'head') {
    return value.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/u, '');
  }
  return value.slice(-maxChars).replace(/^[\uDC00-\uDFFF]/u, '');
}

export function previewLineLimit({ status = 'running', previewLines } = {}) {
  if (previewLines) {
    if (status === 'failed') return previewLines.failed;
    if (status === 'succeeded' || status === 'completed') return previewLines.completed;
    return previewLines.running;
  }
  return status === 'failed' ? 8 : 3;
}

// Mobile bunny_home.dart _outgoingText folds only user bubbles over 8 lines;
// assistant text is not auto-folded. Expanded state is component memory only.
export function resolveOutgoingFold({ role, renderedLines, expanded = false, threshold = 8 }) {
  const foldable = role === 'user' && renderedLines > threshold;
  return { foldable, expanded: !foldable || Boolean(expanded) };
}

export function createFoldMemory() {
  const expanded = new Set();
  return {
    toggle(messageId) {
      if (expanded.has(messageId)) expanded.delete(messageId);
      else expanded.add(messageId);
    },
    isExpanded(messageId) { return expanded.has(messageId); },
    reset() { expanded.clear(); },
    size() { return expanded.size; },
  };
}

// --- Plugin mentions -------------------------------------------------------

export function buildPluginId(name, source) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('plugin name required');
  if (!['official', 'builtin', 'local'].includes(source)) throw new Error('invalid plugin source');
  return name.trim() + '@' + source;
}

export function serializePluginMention(pluginId, label) {
  if (typeof pluginId !== 'string' || !pluginId) throw new Error('pluginId required');
  const name = String(label ?? '')
    .replace(/^@/u, '')
    .replace(/[\[\]\r\n\\]/gu, ' ')
    .slice(0, 256);
  return '[@' + name + '](plugin://' + encodeURIComponent(pluginId) + ')';
}

export function parsePluginMentions(text) {
  if (typeof text !== 'string') return [];
  const result = [];
  const pattern = /\[@([^\]\r\n]{1,256})\]\(plugin:\/\/([^\s()]{1,768})\)/gu;
  for (const match of text.matchAll(pattern)) {
    let pluginId;
    try { pluginId = decodeURIComponent(match[2]); } catch { continue; }
    if (!pluginId || pluginId.length > 512 || /[\u0000-\u001f\u007f]/u.test(pluginId)) continue;
    result.push({
      pluginId,
      label: '@' + match[1],
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return result;
}

function normalizePluginName(name) {
  return String(name ?? '').normalize('NFKC').trim().toLowerCase();
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Linked mentions select identity; plain @name is a fallback only when the
// name is unique across the inventory (plugin-reference.ts behavior).
export function detectPluginReferences(text, plugins) {
  if (typeof text !== 'string' || !Array.isArray(plugins) || plugins.length === 0) return [];
  const linked = parsePluginMentions(text);
  let plain = text;
  for (const mention of [...linked].reverse()) {
    plain = plain.slice(0, mention.start) + ' '.repeat(mention.end - mention.start) + plain.slice(mention.end);
  }
  const normalized = plain.normalize('NFKC');
  const matches = [];
  for (const plugin of plugins) {
    const explicit = linked.find((mention) => mention.pluginId === plugin.pluginId);
    if (explicit) {
      matches.push({ index: explicit.start, plugin });
      continue;
    }
    const name = normalizePluginName(plugin.name);
    if (!name) continue;
    if (plugins.filter((candidate) => normalizePluginName(candidate.name) === name).length !== 1) continue;
    const pattern = new RegExp('(^|\\s)@' + escapeRegExp(name) + '(?=\\s|$)', 'giu');
    const match = pattern.exec(normalized);
    if (!match) continue;
    matches.push({ index: match.index + (match[1]?.length ?? 0), plugin });
  }
  matches.sort((left, right) => left.index - right.index);
  return matches.map((match) => match.plugin);
}

export function displayPluginMentions(text) {
  if (typeof text !== 'string') return '';
  const mentions = parsePluginMentions(text);
  let result = text;
  for (const mention of [...mentions].reverse()) {
    result = result.slice(0, mention.start) + mention.label + result.slice(mention.end);
  }
  return result;
}

// --- Unread / read state ---------------------------------------------------

export function taskHasUnread({ latestSeq, seenSeq }) {
  const latest = Number.isSafeInteger(latestSeq) && latestSeq > 0 ? latestSeq : 0;
  const seen = Number.isSafeInteger(seenSeq) && seenSeq > 0 ? seenSeq : 0;
  return latest > seen;
}

export function advanceTaskSeenSeq(previous, next) {
  const left = Number.isSafeInteger(previous) && previous > 0 ? previous : 0;
  const right = Number.isSafeInteger(next) && next > 0 ? next : 0;
  return Math.max(left, right);
}

// Official bunnyReadStates: per (account, session), opaque stateJson, optimistic
// revision, observedThroughMs; first save always lands; conflicts return current.
export function saveReadState(current, input) {
  for (const field of ['userId', 'sessionId', 'stateJson']) {
    if (typeof input?.[field] !== 'string' || !input[field]) throw new Error(field + ' is required');
  }
  const baseRevision = input.baseRevision;
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) throw new Error('base_revision must be a non-negative integer');
  const observedThroughMs = input.observedThroughMs ?? 0;
  if (!Number.isSafeInteger(observedThroughMs) || observedThroughMs < 0) throw new Error('observed_through_ms must be a non-negative integer');
  if (current && current.revision !== baseRevision) return { conflict: true, state: current };
  const state = {
    userId: input.userId,
    sessionId: input.sessionId,
    stateJson: input.stateJson,
    revision: (current?.revision ?? 0) + 1,
    updatedAtMs: input.nowMs ?? 0,
    observedThroughMs,
  };
  return { conflict: false, state };
}

export function sessionObservedThrough(states) {
  let newest = 0;
  for (const state of states) {
    if (state && Number.isSafeInteger(state.observedThroughMs) && state.observedThroughMs > newest) {
      newest = state.observedThroughMs;
    }
  }
  return newest;
}
