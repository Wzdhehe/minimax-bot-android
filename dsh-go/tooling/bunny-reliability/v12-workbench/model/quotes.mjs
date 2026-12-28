// SPDX-License-Identifier: AGPL-3.0-only
// V12 independent research prototype: mobile quote rules, official markdown link
// protection/parsing, and session-reference parsing. Not product code.

function invalid(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function normalizeQuote(value) {
  if (value === undefined || value === null || value === '' || value === false) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid('invalid_quote', 'quote must be an object');
  if (!['assistant', 'user'].includes(value.role)) throw invalid('invalid_quote', 'quote.role must be user or assistant');
  if (typeof value.text !== 'string' || !value.text.trim() || value.text.length > 16000) {
    throw invalid('invalid_field', 'quote.text must be 1..16000 characters');
  }
  return { role: value.role, text: value.text.trim() };
}

// Mirrors bunny_home.dart _reply: the composer keeps only role/text. The
// backend (bunny-actions.mjs quoteOf) enforces role + 16000-char limit.
export function buildReplyQuote(row) {
  if (!row || !['assistant', 'user'].includes(row.role)) throw invalid('invalid_quote', 'row.role must be user or assistant');
  if (typeof row.text !== 'string' || !row.text.trim()) throw invalid('invalid_field', 'row.text must not be empty');
  return { role: row.role, text: row.text };
}

export function quoteFingerprint(quote) {
  return String(quote.role) + '\n' + String(quote.text ?? '').trim();
}

// Deletion cleanup in bunny-history.mjs matches copies by role + trimmed text.
export function markQuoteDeleted(rows, targetQuote, deletedRowId) {
  const target = quoteFingerprint(targetQuote);
  const changedIds = [];
  const next = rows.map((row) => {
    if (row.id === deletedRowId) return row;
    const quote = row.quote ?? row.meta?.quote;
    if (!quote || quoteFingerprint(quote) !== target) return row;
    if (row.quoteDeleted === true) return row;
    changedIds.push(row.id ?? null);
    return { ...row, quoteDeleted: true };
  });
  return { rows: next, changedIds };
}

// Retry payload keeps only the quote fields the sender understands.
export function cleanQuoteOnRetry(quote) {
  if (!quote) return undefined;
  return { role: quote.role, text: quote.text };
}

export function formatQuotedForModel(quote) {
  if (!quote) return '';
  return 'Quoted message: ' + JSON.stringify({ role: quote.role, text: quote.text }) + '\nReply: ...';
}

// --- Session references ----------------------------------------------------
// Official local-runtime-v2 reads a single-line JSON block and only takes id.
// The matching Desktop serializer is closed-source; serializeSessionReference
// is the minimal shape accepted by this parser (for round-trip tests only).

export function serializeSessionReference(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId || /[\r\n]/.test(sessionId)) {
    throw invalid('invalid_session_reference', 'sessionId must be a non-empty single-line string');
  }
  return '<session-reference>' + JSON.stringify({ id: sessionId }) + '</session-reference>';
}

export function parseSessionReference(content) {
  if (typeof content !== 'string' || !content.includes('<session-reference>')) return undefined;
  const pattern = /<session-reference>([^\n]*?)<\/session-reference>/gu;
  for (const match of content.matchAll(pattern)) {
    const raw = match[1];
    if (!raw) continue;
    let value;
    try { value = JSON.parse(raw); } catch { continue; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    if (typeof value.id === 'string' && value.id.length > 0) return { sessionId: value.id };
  }
  return undefined;
}

// --- Bunny links -----------------------------------------------------------
// Mirrors packages/shared/src/bunny-links.ts: links only navigate inside the
// local Bunny panel; markdown-protected code keeps literal text.

export const BUNNY_LINK_KINDS = ['task', 'space', 'cron'];
const LINK_PATTERN = /\[((?:\\.|[^\]\\\n])*)\]\(#bunny\/(task|space|cron)\/([A-Za-z0-9_-]+)\)/gu;
const TARGET_PATTERN = /^#bunny\/(task|space|cron)\/([A-Za-z0-9_-]+)$/u;

export function formatBunnyLink(target) {
  if (!target || !BUNNY_LINK_KINDS.includes(target.kind) || typeof target.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(target.id)) {
    throw invalid('invalid_bunny_link', 'invalid bunny link target');
  }
  return '#bunny/' + target.kind + '/' + target.id;
}

export function parseBunnyLink(href) {
  const match = TARGET_PATTERN.exec(href ?? '');
  if (!match) return undefined;
  return { kind: match[1], id: match[2] };
}

function mergeRanges(ranges) {
  const sorted = ranges.filter((r) => r.end > r.start).sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const range of sorted) {
    const previous = merged[merged.length - 1];
    if (!previous || range.start > previous.end) { merged.push({ ...range }); continue; }
    previous.end = Math.max(previous.end, range.end);
  }
  return merged;
}

function fencedCodeRanges(markdown) {
  const ranges = [];
  let lineStart = 0;
  while (lineStart < markdown.length) {
    const newline = markdown.indexOf('\n', lineStart);
    const lineEnd = newline === -1 ? markdown.length : newline;
    const lineEndWithNewline = newline === -1 ? markdown.length : newline + 1;
    const opener = /^( {0,3})(`{3,}|~{3,})/.exec(markdown.slice(lineStart, lineEnd));
    if (!opener) { lineStart = lineEndWithNewline; continue; }
    const marker = opener[2];
    const fenceChar = marker[0];
    const closePattern = new RegExp('^ {0,3}' + (fenceChar === '`' ? '`' : '~') + '{' + marker.length + ',}\\s*$');
    let scan = lineEndWithNewline;
    let rangeEnd = markdown.length;
    while (scan < markdown.length) {
      const scanNewline = markdown.indexOf('\n', scan);
      const scanEnd = scanNewline === -1 ? markdown.length : scanNewline;
      const scanEndWithNewline = scanNewline === -1 ? markdown.length : scanNewline + 1;
      if (closePattern.test(markdown.slice(scan, scanEnd))) { rangeEnd = scanEndWithNewline; break; }
      scan = scanEndWithNewline;
    }
    ranges.push({ start: lineStart, end: rangeEnd });
    lineStart = rangeEnd;
  }
  return ranges;
}

function inlineCodeRanges(markdown, fenced) {
  const ranges = [];
  const scanText = (start, end) => {
    let index = start;
    while (index < end) {
      if (markdown[index] !== '`') { index += 1; continue; }
      const markerStart = index;
      let markerEnd = index + 1;
      while (markerEnd < end && markdown[markerEnd] === '`') markerEnd += 1;
      const marker = markdown.slice(markerStart, markerEnd);
      const close = markdown.indexOf(marker, markerEnd);
      if (close === -1 || close >= end) { index = markerEnd; continue; }
      ranges.push({ start: markerStart, end: close + marker.length });
      index = close + marker.length;
    }
  };
  let cursor = 0;
  for (const range of fenced) {
    if (cursor < range.start) scanText(cursor, range.start);
    cursor = Math.max(cursor, range.end);
  }
  if (cursor < markdown.length) scanText(cursor, markdown.length);
  return ranges;
}

export function findMarkdownProtectedRanges(markdown) {
  if (typeof markdown !== 'string' || (!markdown.includes('`') && !markdown.includes('~~~'))) return [];
  const fenced = fencedCodeRanges(markdown);
  return mergeRanges([...fenced, ...inlineCodeRanges(markdown, fenced)]);
}

export function splitMarkdownProtectedSegments(text) {
  const ranges = findMarkdownProtectedRanges(text);
  const segments = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) segments.push({ type: 'text', content: text.slice(cursor, range.start) });
    segments.push({ type: 'protected', content: text.slice(range.start, range.end) });
    cursor = range.end;
  }
  if (cursor < text.length) segments.push({ type: 'text', content: text.slice(cursor) });
  return segments;
}

function unescapeLabel(label) {
  return label.replace(/\\(.)/gu, (match, ch) => (ch === '\\' || ch === '[' || ch === ']' ? ch : match));
}

export function stripBunnyLinks(text) {
  if (typeof text !== 'string' || !text.includes('](#bunny/')) return text;
  return splitMarkdownProtectedSegments(text)
    .map((segment) => segment.type === 'protected'
      ? segment.content
      : segment.content.replace(LINK_PATTERN, (_match, label) => unescapeLabel(label)))
    .join('');
}

export function bunnyLinksInText(text) {
  if (typeof text !== 'string' || !text.includes('](#bunny/')) return [];
  return splitMarkdownProtectedSegments(text)
    .filter((segment) => segment.type === 'text')
    .flatMap((segment) => [...segment.content.matchAll(LINK_PATTERN)]
      .map((match) => parseBunnyLink('#bunny/' + match[2] + '/' + match[3]))
      .filter(Boolean));
}
