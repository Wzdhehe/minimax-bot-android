// SPDX-License-Identifier: AGPL-3.0-only
// Self-check: every cited path with :line must exist and be within file length.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = fileURLToPath(new URL('../../../../../', import.meta.url));
const docsDir = path.join(repo, 'docs/research/bunny-deep-review-v4');
const files = [];
function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.md') || p.endsWith('.json')) files.push(p); } }
walk(docsDir);
const index = new Map();
function find(rel) {
  if (index.has(rel)) return index.get(rel);
  const candidates = [rel, 'dsh-go/app/lib/bunny/' + rel, 'dsh-go/tooling/android-node-probe/' + rel,
    'dsh-go/tooling/bunny-reliability/v4/' + rel, 'dsh-go/runtime/minimax-bot-host/' + rel,
    'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/' + rel,
    'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/' + rel,
    'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/diagnostics/' + rel];
  for (const c of candidates) {
    const abs = path.join(repo, c);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) { index.set(rel, abs); return abs; }
  }
  const base = path.basename(rel);
  const hits = [];
  (function scan(dir, depth) {
    if (depth > 8 || !fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) scan(p, depth + 1);
      else if (e.name === base) hits.push(p);
    }
  })(path.join(repo, 'dsh-go'), 0);
  if (hits.length === 1) { index.set(rel, hits[0]); return hits[0]; }
  return null;
}
const refs = [];
const re = /([A-Za-z0-9_./-]+\.(?:mjs|dart|kt|gradle|json)):(\d+)(?:-(\d+))?/g;
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  let m;
  while ((m = re.exec(text))) {
    refs.push({ doc: path.relative(docsDir, file), ref: m[1], start: Number(m[2]), end: Number(m[3] ?? m[2]) });
  }
}
const issues = [], checked = new Set();
for (const r of refs) {
  const abs = find(r.ref);
  if (!abs) { issues.push({ ...r, problem: 'file_not_found' }); continue; }
  const total = fs.readFileSync(abs, 'utf8').split('\n').length;
  if (r.start < 1 || r.end > total || r.start > r.end) issues.push({ ...r, file: path.relative(repo, abs), total, problem: 'line_out_of_range' });
  checked.add(abs);
}
console.log(JSON.stringify({ docs: files.length, refs: refs.length, uniqueFiles: checked.size, issues }, null, 2));
