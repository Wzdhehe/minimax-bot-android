#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// QA runner for qa/v15-lease: Android browser lease, queue and lifecycle.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { loadProduct, checkAnchors, fileHashes, sha256File } from './lib/product.mjs';
import { runScenarios } from './lib/scenarios.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '../../../..');
const BASELINE = 'f411d72ff246aa0153a8c7fa5c9ff3a6771451bf';
const OFFICIAL = '83d6ef829e74471eef2ab0adfac9fad361c71967';
const KNOWN_BASELINE_DEFECTS = ['S04-covered-route-no-slot', 'S19-cancel-grant-leak'];

function parseArgs(argv) {
  const out = { root: DEFAULT_ROOT, out: null, label: 'v14-baseline', expect: 'baseline' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') out.root = path.resolve(argv[++i]);
    else if (arg === '--out') out.out = path.resolve(argv[++i]);
    else if (arg === '--label') out.label = argv[++i];
    else if (arg === '--expect') out.expect = argv[++i];
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node run.mjs [--root <worktree>] [--out <evidence-dir>] [--label <name>] [--expect baseline|fixed|none]');
      process.exit(0);
    } else throw Error('unknown_arg:' + arg);
  }
  if (!out.out) out.out = path.join(out.root, 'docs/research/v15-lease/evidence');
  return out;
}

function git(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (_) { return null; }
}

function safePublish(value) {
  return JSON.parse(JSON.stringify(value, (key, item) => {
    if (item && typeof item === 'object') {
      if (item instanceof Map) return Object.fromEntries(item);
      if (item instanceof Set) return [...item];
      if (item.owner && item.id && item.webId) return { pageId: item.id, webId: item.webId, ready: item.ready, attached: item.attached };
    }
    return item;
  }));
}

function tableSummary(scenarios) {
  const rows = scenarios.map((s) => {
    const failed = s.checks.filter((c) => !c.ok).length;
    const mark = s.status === 'PASS' ? 'PASS' : s.status;
    return `| ${s.id} | ${s.suite} | ${mark} | ${s.checks.length} | ${failed} | ${s.defect || ''} |`;
  });
  return ['| 场景 | 套件 | 状态 | 断言 | 失败 | 关联缺陷 |', '| --- | --- | --- | --- | --- | --- |', ...rows].join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = args.root;
  if (!fs.existsSync(path.join(root, 'dsh-go/tooling/android-node-probe/bunny-browser.mjs'))) {
    throw Error('root_not_product_worktree:' + root);
  }
  const product = await loadProduct(root);
  const anchors = checkAnchors(root);
  const hashes = fileHashes(root);
  const scenarios = await runScenarios({ root, product });
  const counts = { total: scenarios.length, PASS: 0, FAIL: 0, BLOCKED: 0, NOT_RUN: 0 };
  for (const s of scenarios) counts[s.status] = (counts[s.status] || 0) + 1;
  const missingAnchors = anchors.filter((a) => !a.ok);
  const unexpectedFails = scenarios.filter((s) => s.status === 'FAIL' && !(s.defect && KNOWN_BASELINE_DEFECTS.includes(s.id)));
  const knownFails = scenarios.filter((s) => s.status === 'FAIL' && s.defect && KNOWN_BASELINE_DEFECTS.includes(s.id));
  const passed = scenarios.filter((s) => s.status === 'PASS');
  const toolFiles = ['run.mjs', 'lib/android-model.mjs', 'lib/product.mjs', 'lib/scenarios.mjs'];
  const evidence = {
    schema: 'bunny-v15-lease/1',
    label: args.label,
    generatedAt: new Date().toISOString(),
    root,
    baseline: { ref: 'fix/v14-combined', sha: BASELINE },
    official: { repo: 'MiniMax-AI/minimax-code', sha: OFFICIAL, role: 'read-only-reference' },
    head: git(root, ['rev-parse', 'HEAD']),
    branch: git(root, ['rev-parse', '--abbrev-ref', 'HEAD']),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      release: os.release(),
      sandbox: 'linux-cloud-sandbox',
    },
    toolHashes: Object.fromEntries(toolFiles.map((f) => [f, sha256File(path.join(HERE, f))])),
    productHashes: hashes,
    anchors: { total: anchors.length, ok: anchors.length - missingAnchors.length, missing: missingAnchors, items: anchors },
    counts,
    scenarios,
  };
  const safe = safePublish(evidence);
  fs.mkdirSync(args.out, { recursive: true });
  const resultsPath = path.join(args.out, 'results.json');
  const summaryPath = path.join(args.out, 'SUMMARY.md');
  fs.writeFileSync(resultsPath, JSON.stringify(safe, null, 2) + '\n');
  const summary = [
    '# V15 Lease QA 运行摘要',
    '',
    '- 标签：' + args.label,
    '- 被测工作树：' + root,
    '- HEAD：' + (evidence.head || 'UNKNOWN') + '（分支 ' + (evidence.branch || 'UNKNOWN') + '）',
    '- 固定 V14 对照：origin/fix/v14-combined @ ' + BASELINE,
    '- 官方参考：MiniMax-AI/minimax-code @ ' + OFFICIAL + '（只读对照）',
    '- 环境：Node ' + process.version + ' / ' + process.platform + ' ' + process.arch,
    '- 源码锚点：' + evidence.anchors.ok + ' / ' + evidence.anchors.total,
    '- 计数：total=' + counts.total + ' PASS=' + counts.PASS + ' FAIL=' + counts.FAIL + ' BLOCKED=' + counts.BLOCKED + ' NOT_RUN=' + counts.NOT_RUN,
    '- 已知缺陷复现 FAIL：' + (knownFails.map((s) => s.id + '(' + s.defect + ')').join(', ') || '无'),
    '- 非预期 FAIL：' + (unexpectedFails.map((s) => s.id).join(', ') || '无'),
    '',
    tableSummary(scenarios),
    '',
  ].join('\n');
  fs.writeFileSync(summaryPath, summary);
  const sums = [resultsPath, summaryPath].map((f) => sha256File(f) + '  ' + path.basename(f)).join('\n') + '\n';
  fs.writeFileSync(path.join(args.out, 'SHA256SUMS'), sums);
  console.log(summary);
  console.log('evidence:', resultsPath);
  let ok = missingAnchors.length === 0;
  if (args.expect === 'baseline') {
    ok = ok && unexpectedFails.length === 0 && knownFails.length === KNOWN_BASELINE_DEFECTS.length;
  } else if (args.expect === 'fixed') {
    ok = ok && scenarios.every((s) => s.status !== 'FAIL');
  } else if (args.expect !== 'none') {
    throw Error('unknown_expect:' + args.expect);
  }
  console.log('expect=' + args.expect + ' => ' + (ok ? 'OK' : 'NOT_OK'));
  if (!ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error('v15-lease runner failed:', error && error.stack || error);
  process.exitCode = 2;
});
