// SPDX-License-Identifier: AGPL-3.0-only
// Verify delivered evidence: JSON parses, no synthetic-secret needles in
// evidence, product root clean except allowed QA paths.
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs, resolveProductRoot } from './lib/product.mjs';
import { SECRET_NEEDLES } from './lib/fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const root = resolveProductRoot(process.argv.slice(2));
const evidenceDir = path.resolve(String(args.evidence || path.join(root, 'docs/research/v14-soak/evidence')));
const allowedPrefixes = ['docs/research/v14-soak/', 'dsh-go/tooling/bunny-reliability/v14-soak/'];
const report = { root, evidenceDir, at: new Date().toISOString(), checks: {}, jsonErrors: [], secretHits: [], status: 'ok' };
function walk(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}
const allowed = p => allowedPrefixes.some(prefix => p === prefix.slice(0, -1) || p.startsWith(prefix));
let head = null;
try { head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch {}
report.productHead = head;
report.checks.baselineExpected = args.baseline ? head === String(args.baseline) : null;
const status = execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' }).trim();
const lines = status ? status.split('\n') : [];
const unexpected = lines.filter(line => !allowed(line.slice(3)));
report.checks.gitStatus = { lines: lines.length, allowedOnly: unexpected.length === 0, unexpected };
if (unexpected.length) report.status = 'failed';
if (fs.existsSync(evidenceDir)) {
  const files = walk(evidenceDir).filter(p => !/\.sqlite/.test(p));
  report.checks.evidenceFiles = files.length;
  for (const file of files) {
    const rel = path.relative(evidenceDir, file);
    if (file.endsWith('.json')) {
      try { JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch (error) { report.jsonErrors.push({ file: rel, error: String(error.message) }); }
    }
    let text = '';
    try {
      let buf = fs.readFileSync(file);
      if (file.endsWith('.gz')) buf = zlib.gunzipSync(buf);
      text = buf.toString('utf8');
    } catch { continue; }
    for (const needle of SECRET_NEEDLES) {
      if (text.includes(needle)) report.secretHits.push({ file: rel, needle: SECRET_NEEDLES.indexOf(needle) });
    }
  }
  report.checks.noSyntheticSecretsInEvidence = report.secretHits.length === 0;
  report.checks.jsonValid = report.jsonErrors.length === 0;
  if (report.secretHits.length || report.jsonErrors.length) report.status = 'failed';
} else {
  report.checks.evidenceExists = false;
  report.status = 'failed';
}
fs.writeFileSync(path.join(evidenceDir, 'verification.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(report.status === 'ok' ? 0 : 1);
