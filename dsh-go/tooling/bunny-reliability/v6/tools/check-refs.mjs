#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Verifies every backticked file:line reference in docs/research/bunny-reliability-v6
// and dsh-go/tooling/bunny-reliability/v6 against the baseline worktree and the
// unpacked official reference trees (read-only). Accepts full/partial paths,
// unique basenames, package-relative paths with /src/ omitted, and line lists
// like file.mjs:103-111,129-134. Missing files or out-of-range lines fail.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../../../..');
const RUNS = process.env.V6_RUNS || path.resolve(REPO, '..', 'v6-runs');
const OFFICIAL = path.join(RUNS, 'official');
const DOCS = [path.join(REPO, 'docs', 'research', 'bunny-reliability-v6'), path.join(REPO, 'dsh-go', 'tooling', 'bunny-reliability', 'v6')];
const searchRoots = [
  REPO, path.join(REPO, 'dsh-go'), path.join(REPO, 'dsh-go', 'app', 'lib'), path.join(REPO, 'dsh-go', 'app'),
  path.join(OFFICIAL, 'official-src', 'packages'), path.join(OFFICIAL, 'official-more', 'packages'),
  path.join(OFFICIAL, 'fork-src', 'packages'), path.join(OFFICIAL, 'fork-more', 'packages'),
].filter(d => fs.existsSync(d));

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === 'third_party') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const indexed = [];
for (const root of [path.join(REPO, 'dsh-go'), path.join(REPO, 'docs')]) if (fs.existsSync(root)) indexed.push(...walk(root));
for (const pkgRoot of ['official-src', 'official-more', 'fork-src', 'fork-more'].map(d => path.join(OFFICIAL, d, 'packages')).filter(fs.existsSync)) indexed.push(...walk(pkgRoot));
const byBase = new Map();
const bySuffix = new Map();
for (const f of indexed) {
  const b = path.basename(f);
  if (!byBase.has(b)) byBase.set(b, []);
  byBase.get(b).push(f);
  for (const root of searchRoots) {
    if (f.startsWith(root + path.sep)) {
      let rel = f.slice(root.length + 1);
      const parts = rel.split('/');
      for (let i = 0; i < parts.length; i++) {
        const suffix = parts.slice(i).join('/');
        if (!bySuffix.has(suffix)) bySuffix.set(suffix, []);
        bySuffix.get(suffix).push(f);
      }
      break;
    }
  }
}
const lineCache = new Map();
function lineCount(file) {
  if (!lineCache.has(file)) {
    try { lineCache.set(file, fs.readFileSync(file, 'utf8').split('\n').length); } catch { lineCache.set(file, -1); }
  }
  return lineCache.get(file);
}
function resolve(token) {
  if (token.includes('/')) {
    for (const base of searchRoots) {
      const p = path.join(base, token);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return [p];
      const parts = token.split('/');
      if (parts.length > 1) {
        const withSrc = path.join(base, parts[0], 'src', ...parts.slice(1));
        if (fs.existsSync(withSrc) && fs.statSync(withSrc).isFile()) return [withSrc];
      }
    }
    const suffix = (bySuffix.get(token) ?? []).filter((v, i, a) => a.indexOf(v) === i);
    if (suffix.length) return suffix;
    const base = byBase.get(path.basename(token)) ?? [];
    return base;
  }
  const base = byBase.get(token) ?? [];
  return [...new Set(base)];
}
const exts = 'mjs|js|cjs|ts|dart|kt|java|py|md|json|sh|cpp|c|h';
const re = new RegExp('\x60([A-Za-z0-9_][A-Za-z0-9_./-]*\\.(?:' + exts + '))(?::(\\d+(?:-\\d+)?(?:,\\d+(?:-\\d+)?)*))?\x60', 'g');
const files = [];
for (const d of DOCS) if (fs.existsSync(d)) for (const f of walk(d)) if (f.endsWith('.md')) files.push(f);
let refs = 0, resolvedRefs = 0; const missing = [], outOfRange = [], ambiguous = [];
for (const f of files) {
  const text = fs.readFileSync(f, 'utf8');
  let m;
  while ((m = re.exec(text))) {
    const [, token, lines] = m;
    if (!lines) continue;
    if (/^(http|https|mailto)/.test(token)) continue;
    refs++;
    const matches = [...new Set(resolve(token))];
    if (!matches.length) { missing.push({ doc: path.relative(REPO, f), token, lines }); continue; }
    if (matches.length > 1) {
      const exact = matches.filter(p => p.endsWith('/' + token) || p.endsWith('/src/' + token.split('/').slice(1).join('/')) || (token.includes('/') && p.endsWith('/' + token.split('/').slice(1).join('/'))));
      let pick = null;
      if (exact.length === 1) pick = exact[0];
      else {
        // Prefer the official main tree, then official-more, then fork copies.
        for (const tree of ['official-src', 'official-more', 'fork-src', 'fork-more']) {
          const inTree = matches.filter(p => p.startsWith(path.join(OFFICIAL, tree) + path.sep));
          if (inTree.length === 1) { pick = inTree[0]; break; }
        }
      }
      if (!pick) { ambiguous.push({ doc: path.relative(REPO, f), token, lines, candidates: matches.map(x => path.relative(RUNS, x)).slice(0, 4) }); continue; }
      matches.splice(0, matches.length, pick);
    }
    const file = matches[0]; resolvedRefs++;
    const n = lineCount(file);
    for (const part of lines.split(',')) {
      const [a, b] = part.split('-').map(Number);
      const hi = b ?? a;
      if (!(a >= 1 && hi >= a && hi <= n)) outOfRange.push({ doc: path.relative(REPO, f), token, lines: part, fileLines: n });
    }
  }
}
console.log(JSON.stringify({ docs: files.length, refsWithLines: refs, resolvedRefs, missing: missing.length, ambiguous: ambiguous.length, outOfRange: outOfRange.length }));
for (const x of missing) console.log('MISSING ' + x.doc.split('/').pop() + ' ' + x.token + ':' + x.lines);
for (const x of ambiguous) console.log('AMBIG ' + x.doc.split('/').pop() + ' ' + x.token + ':' + x.lines + ' -> ' + x.candidates.join(' | '));
for (const x of outOfRange) console.log('RANGE ' + x.doc.split('/').pop() + ' ' + x.token + ':' + x.lines + ' fileLines=' + x.fileLines);
process.exit(missing.length || outOfRange.length || ambiguous.length ? 1 : 0);
