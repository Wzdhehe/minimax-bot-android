// SPDX-License-Identifier: AGPL-3.0-only
// Copy only sanitized summaries, TAP logs, soak segments and gzipped soak
// samples into docs/research/v14-soak/evidence. Fails on synthetic-secret hits.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs, resolveProductRoot } from './lib/product.mjs';
import { SECRET_NEEDLES } from './lib/fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const root = resolveProductRoot(process.argv.slice(2));
const outRoot = path.resolve(String(args.out || path.join(here, 'out')));
const evidence = path.resolve(String(args.evidence || path.join(root, 'docs/research/v14-soak/evidence')));
fs.rmSync(evidence, { recursive: true, force: true });
fs.mkdirSync(evidence, { recursive: true });
const copied = [];
function copyFile(src, rel) {
  if (!fs.existsSync(src)) throw Error('missing_evidence_source: ' + src);
  const dst = path.join(evidence, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  copied.push({ rel, bytes: fs.statSync(dst).size, source: path.relative(root, src) });
}
function copyText(src, rel) {
  copyFile(src, rel);
}
function copyGzip(src, rel) {
  if (!fs.existsSync(src)) throw Error('missing_evidence_source: ' + src);
  const dst = path.join(evidence, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, zlib.gzipSync(fs.readFileSync(src), { level: 9 }));
  copied.push({ rel, bytes: fs.statSync(dst).size, source: path.relative(root, src), compressed: true });
}
function copyTapDir(srcDir, relDir) {
  const names = fs.readdirSync(srcDir).filter(n => n.endsWith('.tap')).sort();
  for (const name of names) copyFile(path.join(srcDir, name), path.join(relDir, name));
}
function copySoak() {
  const src = path.join(outRoot, 'soak-v13');
  const analysis = path.join(src, 'soak-analysis.json');
  if (!fs.existsSync(analysis)) throw Error('missing_soak_analysis: run soak/analyze.mjs first');
  copyFile(analysis, 'soak-analysis.json');
  for (const tag of ['bounded', 'no-cleanup', 'empty']) {
    copyFile(path.join(src, tag + '-status.json'), path.join('soak', tag + '-status.json'));
    for (const name of fs.readdirSync(src).filter(n => n.startsWith(tag + '-seg') && n.endsWith('.json')).sort()) {
      copyFile(path.join(src, name), path.join('soak', name));
    }
    const samples = path.join(src, tag + '-samples.jsonl');
    if (fs.existsSync(samples)) copyGzip(samples, path.join('soak', tag + '-samples.jsonl.gz'));
  }
}
copyFile(path.join(outRoot, 'v13-host-node24/v13-host-summary.json'), 'v13-host-node24-summary.json');
copyFile(path.join(outRoot, 'v13-host-node24/v13-host.tap'), 'v13-host-node24.tap');
copyFile(path.join(outRoot, 'v13-host/v13-host-summary.json'), 'v13-host-node22-summary.json');
copyFile(path.join(outRoot, 'v13-host/v13-host.tap'), 'v13-host-node22.tap');
copyFile(path.join(outRoot, 'existing-node24/regression-summary.json'), 'existing-node24-summary.json');
copyTapDir(path.join(outRoot, 'existing-node24/tap'), 'existing-node24-tap');
copyFile(path.join(outRoot, 'tests-node24/test-summary.json'), 'tests-node24-summary.json');
copyTapDir(path.join(outRoot, 'tests-node24/tap'), 'tests-node24-tap');
copyFile(path.join(outRoot, 'bench-node24/bench-summary.json'), 'bench-node24-summary.json');
copyFile(path.join(outRoot, 'bench/bench-summary.json'), 'bench-node22-summary.json');
copyFile(path.join(outRoot, 'plugin-probe-node24/plugin-probe-summary.json'), 'plugin-probe-node24-summary.json');
copyFile(path.join(outRoot, 'plugin-probe/plugin-probe-summary.json'), 'plugin-probe-node22-summary.json');
for (const [dir, rel] of [['plugin-probe-long-node24', 'plugin-probe-long-node24-summary.json'], ['plugin-probe-long-node22', 'plugin-probe-long-node22-summary.json']]) {
  const src = path.join(outRoot, dir, 'plugin-probe-long-summary.json');
  if (fs.existsSync(src)) copyFile(src, rel);
  else copied.push({ rel, bytes: 0, source: 'not_run', skipped: true });
}
for (const [dir, rel] of [['plugin-store-open-node24', 'plugin-store-open-node24-summary.json'], ['plugin-store-open-node22', 'plugin-store-open-node22-summary.json']]) {
  const src = path.join(outRoot, dir, 'plugin-store-open-summary.json');
  if (fs.existsSync(src)) copyFile(src, rel);
  else copied.push({ rel, bytes: 0, source: 'not_run', skipped: true });
}
copySoak();

let head = '';
try { head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch {}
const readNode = rel => {
  try { return JSON.parse(fs.readFileSync(path.join(evidence, rel), 'utf8')).node || 'unknown'; }
  catch { return 'unknown'; }
};
const generatedSha = args['generated-file'] && fs.existsSync(String(args['generated-file']))
  ? execFileSync('sha256sum', [String(args['generated-file'])], { encoding: 'utf8' }).split(/\s+/)[0]
  : 'not_provided';
const env = [
  'baseline_head=' + head,
  'root=' + root,
  'node_main=' + readNode('v13-host-node24-summary.json'),
  'node_compare=' + readNode('v13-host-node22-summary.json'),
  'tool_runtime_node=' + process.version,
  'uname=' + execFileSync('uname', ['-a'], { encoding: 'utf8' }).trim(),
  'nproc=' + execFileSync('sh', ['-c', 'nproc'], { encoding: 'utf8' }).trim(),
  'generated_mobile_sha256=' + generatedSha,
  'generated_at=' + new Date().toISOString(),
].join('\n') + '\n';
fs.writeFileSync(path.join(evidence, 'environment.txt'), env);
copied.push({ rel: 'environment.txt', bytes: Buffer.byteLength(env), source: 'generated' });

// Scan every text payload (including gz) for synthetic secret needles before
// leaving the sanitized directory in place.
const hits = [];
function scan(file) {
  let buf = fs.readFileSync(file);
  if (file.endsWith('.gz')) { try { buf = zlib.gunzipSync(buf); } catch { return; } }
  const text = buf.toString('utf8');
  for (const needle of SECRET_NEEDLES) if (text.includes(needle)) hits.push({ file: path.relative(evidence, file), needle: SECRET_NEEDLES.indexOf(needle) });
}
(function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) walk(p); else scan(p);
  }
})(evidence);
if (hits.length) {
  console.error('synthetic_secret_hits', JSON.stringify(hits));
  process.exit(1);
}
console.log(JSON.stringify({ evidence, files: copied.length, bytes: copied.reduce((a, c) => a + c.bytes, 0), secretHits: 0 }, null, 2));
