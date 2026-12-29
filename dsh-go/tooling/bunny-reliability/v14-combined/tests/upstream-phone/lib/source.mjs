// SPDX-License-Identifier: AGPL-3.0-only
// Shared helpers for the V14-phone static evidence tooling. No product code is imported or modified.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export const TOOL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_BASELINE = '20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff';
export const APP_PKG = 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app';

export function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else {
      out[key] = true;
    }
  }
  return out;
}

export function resolveProductRoot(arg) {
  const root = resolve(arg || process.env.V14_PRODUCT_ROOT || resolve(TOOL_DIR, '../../../..'));
  return root;
}

export function readText(root, rel) {
  return readFileSync(join(root, rel), 'utf8');
}

export function existsFile(root, rel) {
  try {
    return statSync(join(root, rel)).isFile();
  } catch {
    return false;
  }
}

export function lineOf(text, needle, from = 0) {
  if (!text) return null;
  const idx = text.indexOf(needle, from);
  if (idx < 0) return null;
  let line = 1;
  for (let i = 0; i < idx; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export function findLines(text, re) {
  const out = [];
  if (!text) return out;
  text.split(/\r?\n/).forEach((l, i) => {
    if (re.test(l)) out.push({ line: i + 1, text: l.trim() });
  });
  return out;
}

export function countMatches(text, re) {
  if (!text) return 0;
  const m = text.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'));
  return m ? m.length : 0;
}

function stripForBraces(line) {
  return line
    .replace(/\/\/.*$/, '')
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
}

/** Innermost brace block containing lineNo: returns {startLine, endLine, header}. */
export function braceBlockAt(text, lineNo) {
  const lines = text.split(/\r?\n/);
  const target = lineNo - 1;
  const stack = [];
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = stripForBraces(lines[i]);
    for (let c = 0; c < l.length; c++) {
      const ch = l[c];
      if (ch === '{') {
        stack.push({ start: i + 1, depth: depth + 1 });
        depth++;
      } else if (ch === '}') {
        const top = stack.pop();
        if (top) {
          top.end = i + 1;
          if (i >= target && top.start <= lineNo && (top.end ?? Infinity) >= lineNo) {
            // keep the innermost candidate
            top.header = lines[top.start - 1].trim();
          }
          if (i === target) {
            // block closed on target line; handled by caller ranges
          }
          top.end = i + 1;
        }
        depth = Math.max(0, depth - 1);
      }
    }
  }
  const enclosing = stack.length ? null : null;
  // recompute cleanly: collect all blocks and pick innermost covering target
  const blocks = [];
  const st = [];
  depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = stripForBraces(lines[i]);
    for (const ch of l) {
      if (ch === '{') {
        st.push({ start: i + 1, header: lines[i].trim() });
        depth++;
      } else if (ch === '}') {
        const top = st.pop();
        if (top) blocks.push({ start: top.start, end: i + 1, header: top.header });
        depth = Math.max(0, depth - 1);
      }
    }
  }
  const covering = blocks
    .filter((b) => b.start <= lineNo && b.end >= lineNo)
    .sort((a, b) => (b.start - a.start) || (a.end - b.end));
  return covering[0] || null;
}

/** Nearest enclosing function block {startLine, endLine, header}. Heuristic: header contains 'fun '. */
export function functionBlockAt(text, lineNo) {
  const lines = text.split(/\r?\n/);
  const blocks = [];
  const st = [];
  for (let i = 0; i < lines.length; i++) {
    const l = stripForBraces(lines[i]);
    for (const ch of l) {
      if (ch === '{') {
        st.push({ start: i + 1, header: lines[i].trim() });
      } else if (ch === '}') {
        const top = st.pop();
        if (top) blocks.push({ start: top.start, end: i + 1, header: top.header });
      }
    }
  }
  const covering = blocks
    .filter((b) => b.start <= lineNo && b.end >= lineNo && /\bfun\s+\w+\s*\(/.test(b.header))
    .sort((a, b) => (b.start - a.start) || (a.end - b.end));
  return covering[0] || null;
}

/**
 * Heuristic guard detector for a marker line (source-derived, not a Kotlin parser).
 * Returns {guarded, reasons} where guarded is true when any of:
 *  - same line contains a guard token;
 *  - its enclosing brace block header is if/when/else and contains a token;
 *  - a nearby 'if (...)' line with a token guards the statement (single-line if / next-line body);
 *  - inside the same function, before the marker, an 'if' with token has 'return' (early-return guard);
 *  - inside the same function, before the marker, a token appears in a val/if condition (weak signal).
 */
export function markerGuard(text, lineNo, tokenRe) {
  const lines = text.split(/\r?\n/);
  const idx = lineNo - 1;
  const reasons = [];
  const hit = (s) => tokenRe.test(s || '');
  if (hit(lines[idx])) reasons.push('same-line: ' + lines[idx].trim());
  const block = braceBlockAt(text, lineNo);
  if (block && block.start !== lineNo) {
    if (hit(block.header) && /^(if|else|when)\b/.test(block.header.replace(/^}\s*/, ''))) {
      reasons.push('enclosing-block@' + block.start + ': ' + block.header);
    }
  }
  for (let i = Math.max(0, idx - 3); i <= idx; i++) {
    const t = lines[i].trim();
    if (/^(if|else if)\s*\(/.test(t) && hit(t)) {
      // single-line if or next-line body
      if (i === idx || (i < idx && !lines.slice(i + 1, idx + 1).some((x) => /[{;]\s*$/.test(x.trim()) && !/^\s*\{/.test(x)))) {
        reasons.push('nearby-if@' + (i + 1) + ': ' + t);
      } else if (i === idx - 1 && idx <= i + 2) {
        reasons.push('nearby-if@' + (i + 1) + ': ' + t);
      }
    }
  }
  const fn = functionBlockAt(text, lineNo);
  if (fn) {
    for (let i = fn.start - 1; i < idx; i++) {
      const t = lines[i].trim();
      if (/^if\s*\(/.test(t) && hit(t)) {
        const window = lines.slice(i, Math.min(idx, i + 4)).join(' ');
        if (/\breturn\b/.test(window)) reasons.push('early-return@' + (i + 1) + ': ' + t);
      }
    }
    // weak: a token-bearing condition assigned before the marker in the same function
    for (let i = fn.start - 1; i < idx; i++) {
      const t = lines[i].trim();
      if (/^(val|var|private val|private var)\b/.test(t) && hit(t) && /preview|switchedOn|enabled|installed|phoneUse/i.test(t) && /(if|&&|\|\||=)/.test(t)) {
        reasons.push('function-guard-var@' + (i + 1) + ': ' + t.slice(0, 160));
      }
    }
  }
  return { guarded: reasons.length > 0, reasons: [...new Set(reasons)].slice(0, 6) };
}

export function gitHead(root) {
  try {
    return execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function sha256File(path) {
  return sha256(readFileSync(path));
}

export function nowIso() {
  return new Date().toISOString();
}
