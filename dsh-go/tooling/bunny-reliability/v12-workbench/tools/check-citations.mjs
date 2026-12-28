#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Validate all inline backticked path:line (and path:start-end) citations in
// docs/research/bunny-v12-workbench/*.md against the mobile worktree and the
// official reference tree (at the pinned commit, including sparse docs).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const argv = Object.fromEntries(process.argv.slice(2).filter((arg) => arg.startsWith('--') && arg.includes('='))
  .map((arg) => { const index = arg.indexOf('='); return [arg.slice(2, index), arg.slice(index + 1)]; }));
const root = path.resolve(argv.root || process.cwd());
const docsDir = path.resolve(root, argv.docs || 'docs/research/bunny-v12-workbench');
const official = argv.official || process.env.OFFICIAL_REF || '';

const CITE_RE = /`([^`\n]+)`/g;
const REF_RE = /^([A-Za-z0-9_][A-Za-z0-9_./\\-]*\.(?:mjs|js|ts|tsx|dart|md|json|ya?ml|sh|ps1|kts|java)):(\d+)(?:-(\d+))?$/;

if (!fs.existsSync(docsDir)) {
  console.error('docs directory not found: ' + docsDir);
  process.exit(1);
}

const lineCountCache = new Map();
function countLines(text) {
  if (!text) return 0;
  const normalized = text.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n');
  return normalized.endsWith('\n') ? parts.length - 1 : parts.length;
}

function rootFileLineCount(rel) {
  const full = path.join(root, rel);
  try {
    if (!fs.statSync(full).isFile()) return undefined;
    return countLines(fs.readFileSync(full, 'utf8'));
  } catch {
    return undefined;
  }
}

function officialFileLineCount(rel) {
  const cacheKey = 'official:' + rel;
  if (lineCountCache.has(cacheKey)) return lineCountCache.get(cacheKey);
  let result;
  if (official) {
    const full = path.join(official, rel);
    try {
      if (fs.statSync(full).isFile()) result = countLines(fs.readFileSync(full, 'utf8'));
    } catch {}
    if (result === undefined) {
      const shown = spawnSync('git', ['-C', official, 'show', 'HEAD:' + rel], {
        encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      });
      if (shown.status === 0) result = countLines(shown.stdout);
    }
  }
  lineCountCache.set(cacheKey, result);
  return result;
}

const docs = fs.readdirSync(docsDir).filter((name) => name.endsWith('.md')).sort();
const failures = [];
const seen = new Set();
let checked = 0;
let fromRoot = 0;
let fromOfficial = 0;

for (const name of docs) {
  const docPath = path.join(docsDir, name);
  const text = fs.readFileSync(docPath, 'utf8');
  for (const match of text.matchAll(CITE_RE)) {
    const token = match[1].trim();
    const ref = REF_RE.exec(token);
    if (!ref) continue;
    const rel = ref[1].replace(/\\/g, '/').replace(/^\.\//, '');
    const key = rel + ':' + ref[2] + (ref[3] ? '-' + ref[3] : '');
    if (seen.has(docPath + '|' + key)) continue;
    seen.add(docPath + '|' + key);
    checked += 1;
    const start = Number(ref[2]);
    const end = ref[3] ? Number(ref[3]) : start;
    let total = rootFileLineCount(rel);
    let source = 'worktree';
    if (total === undefined) {
      total = officialFileLineCount(rel);
      source = 'official';
    }
    if (total === undefined) {
      failures.push({ doc: name, citation: key, reason: 'file not found in worktree or official tree' });
      continue;
    }
    if (source === 'worktree') fromRoot += 1; else fromOfficial += 1;
    if (!Number.isSafeInteger(start) || start < 1 || !Number.isSafeInteger(end) || end < start || end > total) {
      failures.push({ doc: name, citation: key, reason: 'line range outside 1..' + total });
    }
  }
}

console.log(JSON.stringify({
  docs: docs.length,
  citationsChecked: checked,
  worktreeFiles: fromRoot,
  officialFiles: fromOfficial,
  failures,
}, null, 2));
process.exit(failures.length ? 1 : 0);
