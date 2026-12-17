// SPDX-License-Identifier: AGPL-3.0-only
// Shared path, MIME and UTF-8 byte policy for staged code outputs and
// authorized code inputs. These are logical names inside the executor only;
// no host path is ever built from them here.
import { Buffer } from 'node:buffer';

const BLOCKED_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export const CODE_PATH_LIMITS = Object.freeze({
  maxDepth: 8,
  maxSegment: 200,
  maxLength: 512,
});

export function cleanCodePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > CODE_PATH_LIMITS.maxLength) return null;
  if (/[\u0000-\u001f\u007f]/.test(value) || value.includes('\\')) return null;
  if (value.startsWith('/') || value.endsWith('/')) return null;
  const parts = value.split('/');
  if (parts.length > CODE_PATH_LIMITS.maxDepth) return null;
  const cleaned = [];
  for (const part of parts) {
    if (!part || part.length > CODE_PATH_LIMITS.maxSegment) return null;
    if (part === '.' || part === '..' || part.trim() !== part) return null;
    if (part.includes(':') || BLOCKED_SEGMENTS.has(part)) return null;
    cleaned.push(part);
  }
  return cleaned.join('/');
}

const MIME = new Map(Object.entries({
  txt: 'text/plain', md: 'text/markdown', markdown: 'text/markdown',
  csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json',
  html: 'text/html', htm: 'text/html', xml: 'application/xml',
  yaml: 'text/yaml', yml: 'text/yaml', css: 'text/css',
  js: 'text/javascript', mjs: 'text/javascript', ts: 'text/plain',
  log: 'text/plain', svg: 'image/svg+xml',
}));

export function codeArtifactMime(name) {
  const clean = String(name ?? '');
  const index = clean.lastIndexOf('.');
  const ext = index < 0 ? '' : clean.slice(index + 1).toLowerCase();
  return MIME.get(ext) ?? 'text/plain';
}

export function codeByteLength(value) {
  if (typeof value !== 'string') return 0;
  if (typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function') {
    return Buffer.byteLength(value, 'utf8');
  }
  return new TextEncoder().encode(value).length;
}

export function clipCodeText(value, maxBytes) {
  if (typeof value !== 'string' || !Number.isFinite(maxBytes) || maxBytes <= 0) return '';
  if (codeByteLength(value) <= maxBytes) return value;
  const buffer = Buffer.from(value, 'utf8');
  let end = Math.min(buffer.length, Math.floor(maxBytes));
  while (end > 0 && end < buffer.length && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return buffer.subarray(0, end).toString('utf8');
}
