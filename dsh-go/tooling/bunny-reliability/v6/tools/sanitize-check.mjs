#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Sanitization scan for V6 deliverables and evidence. Fails on credential-like
// patterns, real e-mail/phone shapes and full cookie/auth headers. Workspace
// paths and synthetic wording are allowed. Run with V6_RUNS pointing at the
// evidence root to include JSON/JSONL/log files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../../../..');
const RUNS = process.env.V6_RUNS || path.resolve(REPO, '..', 'v6-runs');
const roots = [path.join(REPO, 'docs', 'research', 'bunny-reliability-v6'), path.join(REPO, 'dsh-go', 'tooling', 'bunny-reliability', 'v6')];
const extra = [];
for (const rel of ['results', 'logs']) {
  const dir = path.join(RUNS, rel);
  if (fs.existsSync(dir)) extra.push(dir);
}
const evidenceFiles = [];
for (const rel of ['results/s4-faults.jsonl', 'results/db-scale.json', 'results/fixture-footprint.json', 'results/fixture-footprint-80k.json', 'results/soak-analysis-trackA.json', 'results/soak-analysis-trackB.json', 'results/soak-analysis-trackC.json']) {
  const p = path.join(RUNS, rel); if (fs.existsSync(p)) evidenceFiles.push(p);
}
const soakRoot = path.join(RUNS, 'soak');
if (fs.existsSync(soakRoot)) for (const d of fs.readdirSync(soakRoot)) {
  if (!/^track[ABC]-/.test(d)) continue;
  for (const f of ['summary.json', 'samples.jsonl', 'done.json']) {
    const p = path.join(soakRoot, d, f); if (fs.existsSync(p)) evidenceFiles.push(p);
  }
}
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const patterns = [
  ['api_key_prefix', /\bsk-[A-Za-z0-9_-]{16,}\b/g],
  ['aws_key', /\bAKIA[0-9A-Z]{16}\b/g],
  ['github_token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g],
  ['slack_token', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g],
  ['google_key', /\bAIza[0-9A-Za-z_-]{30,}\b/g],
  ['private_key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g],
  ['auth_header', /\bAuthorization:\s*[A-Za-z0-9._~+/-]{8,}/gi],
  ['cookie_header', /\bCookie:\s*[^\s;]+=[^\s;]+/gi],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g],
  ['email', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g],
  ['cn_mobile', /(?<!\d)1[3-9]\d{9}(?!\d)/g],
];
const allow = [/@example\.com$/, /@example\.org$/, /noreply@/, /^user@/, /^test@/, /^synthetic@/];
const findings = [];
let scanned = 0, bytes = 0;
function scan(file) {
  const text = fs.readFileSync(file, 'utf8'); scanned++; bytes += text.length;
  for (const [name, re] of patterns) {
    re.lastIndex = 0; let m;
    while ((m = re.exec(text))) {
      const hit = m[0];
      if (name === 'email' && allow.some(a => a.test(hit))) continue;
      if (name === 'api_key_prefix' && hit === 'sk-1234567890abcdef') continue; // deliberate synthetic secret in S5 test
      if (name === 'cn_mobile' && /^1[0-9]{10}$/.test(hit) && /\d{13,}/.test(text.slice(Math.max(0, m.index - 4), m.index + 14))) continue; // timestamp-like digit runs
      findings.push({ file: path.relative(REPO, file) + (file.startsWith(REPO) ? '' : ' (' + path.relative(path.dirname(RUNS), file) + ')'), pattern: name, excerpt: hit.slice(0, 12) + '…' });
    }
  }
}
for (const r of roots.concat(extra)) for (const f of walk(r)) {
  if (/\.(png|jpg|jpeg|gz|zip|db|db-wal|db-shm)$/i.test(f)) continue;
  scan(f);
}
for (const f of evidenceFiles) scan(f);
console.log(JSON.stringify({ generatedAt: new Date().toISOString(), scannedFiles: scanned, scannedChars: bytes, findings: findings.length, samples: findings.slice(0, 20) }, null, 1));
process.exit(findings.length ? 1 : 0);
