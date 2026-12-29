#!/usr/bin/env node
// Runs measurements + behavior tests + repro tests and archives TAP/JSON under the tooling dir.
// Usage: node run-all.mjs [--root <product-root>] [--out <dir>] [--runs 5] [--warmup 1] [--seed 20261229] [--gate]
// Exit code: 0 when the harness executed (baseline repro failures are reported, not hidden);
// with --gate, exit 1 if any test fails.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadSourceFacts, repoRoot } from './lib/source.mjs';

function parseArgs(argv) {
  const out = { runs: 5, warmup: 1, seed: 20261229, root: null, out: null, gate: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') out.root = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--runs') out.runs = Number(argv[++i]);
    else if (a === '--warmup') out.warmup = Number(argv[++i]);
    else if (a === '--seed') out.seed = Number(argv[++i]);
    else if (a === '--gate') out.gate = true;
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node run-all.mjs [--root <product-root>] [--out <dir>] [--runs 5] [--warmup 1] [--seed 20261229] [--gate]');
      process.exit(0);
    } else throw new Error('unknown argument ' + a);
  }
  return out;
}

function parseTap(text) {
  const pick = (re) => {
    const m = text.match(re);
    return m ? Number(m[1]) : null;
  };
  const failLines = text
    .split(/\r?\n/)
    .filter((l) => /^not ok /.test(l))
    .map((l) => l.trim());
  const errorLine = (text.match(/error: '([^']*)'/) || [])[1] || null;
  return {
    tests: pick(/^# tests (\d+)/m),
    pass: pick(/^# pass (\d+)/m),
    fail: pick(/^# fail (\d+)/m),
    skipped: pick(/^# skipped (\d+)/m),
    notOk: failLines,
    firstError: errorLine,
  };
}

const args = parseArgs(process.argv);
const toolingDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const root = repoRoot(args.root);
const outDir = args.out ? path.resolve(args.out) : path.join(toolingDir, 'evidence');
fs.mkdirSync(path.join(outDir, 'tap'), { recursive: true });
const env = { ...process.env, PRODUCT_ROOT: root };
const stripPaths = (text) => {
  if (!text) return text || '';
  let real = root;
  try {
    real = fs.realpathSync(root);
  } catch {}
  return text
    .split(root)
    .join('<PRODUCT_ROOT>')
    .split(real)
    .join('<PRODUCT_ROOT>')
    .replace(/\/run\/csi\/[^\s'\"`]+|\/workspace\/[^\s'\"`]+/g, '<PRODUCT_ROOT>');
};

// 1. Measurements (re-run; deterministic except host wallMs)
const measureArgs = [
  path.join(toolingDir, 'measure.mjs'),
  '--root',
  root,
  '--out',
  outDir,
  '--runs',
  String(args.runs),
  '--warmup',
  String(args.warmup),
  '--seed',
  String(args.seed),
];
const measure = spawnSync(process.execPath, measureArgs, { env, encoding: 'utf8' });
fs.writeFileSync(path.join(outDir, 'measure.stdout.log'), stripPaths(measure.stdout || ''));
fs.writeFileSync(path.join(outDir, 'measure.stderr.log'), stripPaths(measure.stderr || ''));
if (measure.status !== 0) {
  console.error('measure failed', measure.status, measure.stderr);
  process.exit(1);
}

// 2. Behavior suite
const behaviorFile = path.join(toolingDir, 'tests', 'behavior.test.mjs');
const behavior = spawnSync(process.execPath, ['--test', '--test-reporter=tap', behaviorFile], { env, encoding: 'utf8' });
fs.writeFileSync(path.join(outDir, 'tap', 'behavior.tap'), stripPaths(behavior.stdout || ''));
fs.writeFileSync(path.join(outDir, 'tap', 'behavior.stderr.log'), stripPaths(behavior.stderr || ''));
const behaviorResult = {
  file: 'tests/behavior.test.mjs',
  exitCode: behavior.status,
  ...parseTap(behavior.stdout || ''),
  expectedOnBaseline: 'pass',
};

// 3. Repro tests one by one so a failing test does not hide the others
const reproFiles = fs
  .readdirSync(path.join(toolingDir, 'tests'))
  .filter((f) => /^repro-.*\.test\.mjs$/.test(f))
  .sort();
const reproResults = [];
for (const f of reproFiles) {
  const res = spawnSync(process.execPath, ['--test', '--test-reporter=tap', path.join(toolingDir, 'tests', f)], {
    env,
    encoding: 'utf8',
  });
  const base = f.replace(/\.test\.mjs$/, '');
  fs.writeFileSync(path.join(outDir, 'tap', base + '.tap'), stripPaths(res.stdout || ''));
  fs.writeFileSync(path.join(outDir, 'tap', base + '.stderr.log'), stripPaths(res.stderr || ''));
  const parsed = parseTap(res.stdout || '');
  reproResults.push({
    file: 'tests/' + f,
    exitCode: res.status,
    status: res.status === 0 ? 'pass' : 'fail',
    ...parsed,
    expectedOnV13Baseline: 'fail',
  });
}

const facts = loadSourceFacts(root);
const summary = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  productRoot: '<PRODUCT_ROOT>',
  sourceDigest: facts.sourceDigest,
  sourceFlags: facts.flags,
  constants: facts.constants,
  environment: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
  },
  runs: args.runs,
  warmup: args.warmup,
  seed: args.seed,
  behavior: behaviorResult,
  repro: reproResults,
  counts: {
    behaviorPass: behaviorResult.pass,
    behaviorFail: behaviorResult.fail,
    reproPass: reproResults.filter((r) => r.status === 'pass').length,
    reproFail: reproResults.filter((r) => r.status === 'fail').length,
  },
  note: 'Repro tests assert required behavior; on the V13 baseline REPRO-01..04 and AUDIT-01 fail and are reported as failures, never as passes.',
};
fs.writeFileSync(path.join(outDir, 'test-summary.json'), JSON.stringify(summary, null, 2));

console.log('behavior:', behaviorResult.exitCode === 0 ? 'PASS' : 'FAIL', `tests=${behaviorResult.tests} pass=${behaviorResult.pass} fail=${behaviorResult.fail}`);
for (const r of reproResults) {
  console.log(r.file.padEnd(42), r.status.toUpperCase(), r.firstError ? '- ' + r.firstError : '');
}
console.log('evidence:', outDir);

const anyFail = behaviorResult.exitCode !== 0 || reproResults.some((r) => r.status !== 'pass');
if (args.gate && anyFail) process.exit(1);
process.exit(0);
