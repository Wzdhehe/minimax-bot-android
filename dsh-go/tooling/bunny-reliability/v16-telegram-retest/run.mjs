#!/usr/bin/env node
// V16 joint retest runner (independent research tooling).
// Usage:
//   node dsh-go/tooling/bunny-reliability/v16-telegram-retest/run.mjs \
//     --root /workspace/v16-telegram-retest
// Verifies the joint commit, creates a disposable git-archive copy of the app,
// runs the joint product V16 regression tests, the actual-product-projection
// oracle/bench/widget retests, the product fixture-generated comparison, the
// 50k row-plan/focus probe and the one-time instrumented old probe. Product
// files in --root are never modified.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  return fallback;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);
const defaultRoot = path.resolve(here, '..', '..', '..', '..');
const root = path.resolve(arg('root', defaultRoot));
const outDir = path.resolve(arg('out-dir', path.join(here, 'results')));
const out = path.resolve(arg('out', path.join(outDir, 'results-v16-retest.json')));
const expectHead = arg('expect-head', 'cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af');
const keepWork = hasFlag('keep-work');
const workRoot = path.resolve(arg('work', path.join(path.dirname(root), '.tmp-v16-retest')));
const tooling = path.join(root, 'dsh-go', 'tooling', 'bunny-reliability', 'v16-telegram-retest');
const appDir = path.join(root, 'dsh-go', 'app');

const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function findFlutter() {
  if (process.env.FLUTTER_BIN) return process.env.FLUTTER_BIN;
  for (const p of ['/workspace/.tools/flutter/bin/flutter', '/opt/flutter/bin/flutter']) {
    if (fs.existsSync(p)) return p;
  }
  return 'flutter';
}
function flutterEnv() {
  const env = { ...process.env };
  if (!env.PUB_CACHE && fs.existsSync('/workspace/.tools/pub-cache')) env.PUB_CACHE = '/workspace/.tools/pub-cache';
  if ((!env.HOME || env.HOME === '/root') && fs.existsSync('/workspace/.home')) env.HOME = '/workspace/.home';
  if (!env.DSH_TEST_FONT_DIR && fs.existsSync('/workspace/.tools/fonts')) env.DSH_TEST_FONT_DIR = '/workspace/.tools/fonts';
  return env;
}
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
  return { status: r.status, signal: r.signal, error: r.error?.message ?? null, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
function git(args) {
  const r = run('git', args, { cwd: root, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, timeout: 60000 });
  return r.status === 0 ? r.stdout.trim() : null;
}
function round3(v) {
  return Math.round(v * 1000) / 1000;
}
function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function sumStats(usValues) {
  const n = usValues.length;
  if (!n) return { n: 0 };
  const s = [...usValues].sort((a, b) => a - b);
  return {
    n,
    medianUs: round3(median(usValues)),
    minUs: round3(s[0]),
    maxUs: round3(s[n - 1]),
    medianMs: round3(median(usValues) / 1000),
    minMs: round3(s[0] / 1000),
    maxMs: round3(s[n - 1] / 1000),
    samplesUs: usValues,
  };
}
function parseCompare(text) {
  const work = {};
  const us = {};
  for (const line of text.split(/\r?\n/)) {
    let m = line.match(/^work (\d+)\+(\d+) reads=(\d+)\/(\d+) nodes=(\d+) items=(\d+)\/(\d+) rows=(\d+)\/(\d+)$/);
    if (m) {
      work[`${m[1]}+${m[2]}`] = {
        events: Number(m[1]), append: Number(m[2]),
        legacyReads: Number(m[3]), incrementalReads: Number(m[4]),
        nodeCopies: Number(m[5]), itemsBefore: Number(m[6]), itemsDelta: Number(m[7]),
        rows: Number(m[8]), rowWritesDelta: Number(m[9]),
      };
      continue;
    }
    m = line.match(/^us (\d+)\+(\d+) legacy=\[([^\]]*)\] incremental=\[([^\]]*)\]$/);
    if (m) {
      const old = m[3].split(',').map((s) => Number(s.trim())).filter((x) => Number.isFinite(x));
      const inc = m[4].split(',').map((s) => Number(s.trim())).filter((x) => Number.isFinite(x));
      us[`${m[1]}+${m[2]}`] = { legacy: sumStats(old), incremental: sumStats(inc) };
    }
  }
  return { work, us };
}

fs.mkdirSync(outDir, { recursive: true });
const flutter = findFlutter();
const env = flutterEnv();
const result = {
  schema: 'bunny-v16-telegram-retest-results/v1',
  generatedAt: new Date().toISOString(),
  root,
  reference: {
    jointCommit: 'cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af',
    v15Base: '2335517184bbb50ae05b49c20772f4c023c64792',
    previousQa: '38ea8c4e64d1533ac29b2c55ca507e348037ae5a',
    previousQaTooling: 'dsh-go/tooling/bunny-reliability/v16-telegram',
  },
  adaptation: {
    branch: 'qa/v16-telegram-retest (from joint commit)',
    changes: [
      'Root/tooling path v16-telegram -> v16-telegram-retest; hardcoded product head gate 2335517184... -> cc5a6d9b... (V15 base and previous QA SHAs kept as explicit oracle/reference).',
      'Oracle candidate V16IncrementalTimeline replaced by the actual joint product BunnyTaskProjection; full oracle is bunnyBuildTaskTimeline(full rebuild). Product fixture-generated oracle additionally uses the independent V15 reducer.',
      'Probe patch regenerated for joint line/context changes: 3 existing files + new v16_diag.dart (old 4th file hunk bunny_task_rows.dart moved to bunny_task_detail.dart plan-reuse branch); all original probe assertions kept, plus actualBatch assertions.',
      'Runner materializes a disposable git-archive copy and runs flutter pub get --offline there; the product worktree at --root stays read-only.',
      'Added retest cases: cross-page approval, correction rollback, live first appearance then persistence, 50k loaded row-plan/focus/old-map/node checks and reader anchor.',
    ],
  },
  environment: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    flutterBin: flutter,
    pubCache: env.PUB_CACHE ?? null,
    fonts: env.DSH_TEST_FONT_DIR ?? null,
    flutterVersion: null,
  },
  productCheck: {
    head: git(['rev-parse', 'HEAD']),
    tree: git(['rev-parse', 'HEAD^{tree}']),
    branch: git(['rev-parse', '--abbrev-ref', 'HEAD']),
    expectHead,
    headMatches: git(['rev-parse', 'HEAD']) === expectHead,
    statusShort: git(['status', '--short']),
    productTrackedStatus: git(['status', '--short', '--', 'dsh-go/app', 'dsh-go/packages', 'packages/mbot_settings', 'docs/qa', 'docs/HANDOFF.md']),
  },
  pubGet: null,
  productRegression: {},
  cleanRetest: {},
  productFixture: { generation: null, tests: {}, compare: null },
  retestPlan: {},
  probe: null,
  notes: [
    'All events/tasks are synthetic; fixtures never touch accounts, models, network services or a device.',
    'Timings are Flutter test VM wall-clock samples from synthetic maps; they are not device frame rate, APK or power measurements.',
    'Default open of a 50k-event library loads only the latest 50 events; loaded-50k append benchmarks are pure/plan host measurements, separately labelled.',
    'Old-map access is counted with fixture Map wrappers; product files in the worktree are never modified.',
    'Probe counters come from a throwaway copy patched with instrumentation/detail-probe.patch; the copy is removed and the patch reversed (hashes recorded).',
  ],
};
result.productCheck.productTrackedClean = !result.productCheck.productTrackedStatus;

function suite(name, fileRel, logName, { cwd = null, requireRecords = false } = {}) {
  const started = Date.now();
  const workCwd = cwd ?? path.join(workRoot, 'scratch', 'dsh-go', 'app');
  const r = run(flutter, [
    '--no-version-check', 'test', '--no-pub', '-r', 'expanded', '--concurrency=1',
    '--dart-define=BUNNY_PREVIEW=true', fileRel,
  ], { cwd: workCwd, env, timeout: 15 * 60 * 1000 });
  const text = `${r.stdout}${r.stderr}`;
  const logPath = path.join(outDir, logName);
  fs.writeFileSync(logPath, text);
  const records = [];
  const costLines = [];
  const v16StateLines = [];
  for (const line of text.split(/\r?\n/)) {
    const tm = line.match(/^V16TG\|([A-Z0-9_-]+)\|(.*)$/);
    if (tm) {
      try {
        records.push({ prefix: tm[1], ...JSON.parse(tm[2]) });
      } catch {
        // ignore malformed line
      }
    }
    if (line.startsWith('COST ')) costLines.push(line);
    if (line.startsWith('v16 state=')) v16StateLines.push(line);
  }
  const passedMarker = text.includes('All tests passed!');
  const status = r.status === 0 && passedMarker && (!requireRecords || records.length > 0) ? 'PASS' : 'FAIL';
  const entry = {
    status,
    exitCode: r.status,
    timedOut: r.signal === 'SIGTERM' && (Date.now() - started) >= 14 * 60 * 1000,
    error: r.error ?? null,
    durationMs: Date.now() - started,
    testFile: fileRel,
    log: logPath,
    logSha256: sha256(logPath),
    records,
    costLines,
    v16StateLines,
  };
  if (logName.includes('fixture-compare')) entry.compare = parseCompare(text);
  return entry;
}

let failed = false;
try {
  const version = run(flutter, ['--version', '--suppress-analytics'], { cwd: root, env, timeout: 120000 });
  result.environment.flutterVersion = (version.stdout || version.stderr || '').split(/\r?\n/).filter(Boolean).slice(0, 3).join(' | ') || null;

  if (!result.productCheck.headMatches || !result.productCheck.productTrackedClean) {
    throw new Error(`product check failed headMatches=${result.productCheck.headMatches} trackedClean=${result.productCheck.productTrackedClean}`);
  }

  if (fs.existsSync(workRoot)) fs.rmSync(workRoot, { recursive: true, force: true });
  const scratch = path.join(workRoot, 'scratch');
  fs.mkdirSync(scratch, { recursive: true });
  const tarPath = path.join(workRoot, 'app.tar');
  const arch = run('git', ['archive', '--format=tar', '-o', tarPath, 'HEAD', 'dsh-go/app', 'dsh-go/packages', 'packages/mbot_settings'], { cwd: root, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, timeout: 180000 });
  if (arch.status !== 0) throw new Error(`git archive failed: ${arch.stderr}`);
  const untar = run('tar', ['-xf', tarPath, '-C', scratch], { timeout: 180000 });
  if (untar.status !== 0) throw new Error(`tar extract failed: ${untar.stderr}`);
  fs.rmSync(tarPath, { force: true });
  const scratchApp = path.join(scratch, 'dsh-go', 'app');
  const pub = run(flutter, ['--no-version-check', 'pub', 'get', '--offline'], { cwd: scratchApp, env, timeout: 600000 });
  result.pubGet = { status: pub.status, stdout: pub.stdout.slice(-1500), stderr: pub.stderr.slice(-1500) };
  if (pub.status !== 0) throw new Error('offline pub get failed in disposable copy');
  const testDest = path.join(scratchApp, 'test', 'v16retest');
  fs.cpSync(path.join(tooling, 'flutter'), testDest, { recursive: true });

  // 1) Joint product V16 regression suites on untouched product source copy.
  for (const [name, rel] of [
    ['task', 'test/bots/bunny_v16_task_test.dart'],
    ['combined', 'test/bots/bunny_v16_combined_test.dart'],
    ['main', 'test/bots/bunny_v16_main_test.dart'],
    ['ui', 'test/bots/bunny_v16_ui_test.dart'],
    ['cost', 'test/bots/bunny_v16_cost_test.dart'],
  ]) {
    const s = suite(name, rel, `product-${name}.log`);
    result.productRegression[name] = s;
    if (s.status !== 'PASS') failed = true;
    console.log(`product ${name}: ${s.status} (exit=${s.exitCode}, ${s.durationMs}ms)`);
  }

  // 2) Our clean retest tests using actual product projection/public API.
  for (const [name, rel, log] of [
    ['oracle', 'test/v16retest/v16_retest_oracle_test.dart', 'retest-oracle.log'],
    ['bench', 'test/v16retest/v16_retest_bench_test.dart', 'retest-bench.log'],
    ['widget', 'test/v16retest/v16_retest_widget_test.dart', 'retest-widget.log'],
  ]) {
    const s = suite(name, rel, log, { requireRecords: name !== 'widget' ? true : true });
    result.cleanRetest[name] = s;
    if (s.status !== 'PASS') failed = true;
    console.log(`retest ${name}: ${s.status} (exit=${s.exitCode}, records=${s.records.length}, ${s.durationMs}ms)`);
  }

  // 3) Product fixture generator writes tests/augmentation only into scratch copy.
  const fixt = run('python3', ['dsh-go/app/test/bots/bunny_v16_fixture.py', scratchApp, '--probe'], { cwd: root, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, timeout: 120000 });
  const fixtDir = path.join(scratchApp, 'test', 'v16fixture');
  result.productFixture.generation = {
    status: fixt.status === 0 ? 'PASS' : 'FAIL',
    exitCode: fixt.status,
    stdout: fixt.stdout.slice(-2000),
    stderr: fixt.stderr.slice(-2000),
    generated: fs.existsSync(fixtDir) ? fs.readdirSync(fixtDir).sort() : [],
  };
  if (fixt.status !== 0) {
    failed = true;
  } else {
    for (const [name, rel, log, requireRecords] of [
      ['oracle', 'test/v16fixture/v16_oracle_test.dart', 'fixture-oracle.log', true],
      ['compare', 'test/v16fixture/v16_compare_test.dart', 'fixture-compare.log', false],
      ['widget', 'test/v16fixture/v16_widget_contract_test.dart', 'fixture-widget.log', true],
      ['probe', 'test/v16fixture/v16_widget_probe_test.dart', 'fixture-probe.log', true],
    ]) {
      const s = suite(name, rel, log, { requireRecords });
      result.productFixture.tests[name] = s;
      if (s.status !== 'PASS') failed = true;
      console.log(`fixture ${name}: ${s.status} (exit=${s.exitCode}, records=${s.records.length}, ${s.durationMs}ms)`);
    }
    result.productFixture.compare = result.productFixture.tests.compare.compare ?? null;
  }

  // 4) 50k loaded row plan/focus probe on fixture-augmented disposable copy.
  {
    const s = suite('plan', 'test/v16retest/v16_retest_anchor_plan_test.dart', 'retest-anchor-plan.log', { requireRecords: true });
    result.retestPlan = s;
    if (s.status !== 'PASS') failed = true;
    console.log(`retest plan: ${s.status} (exit=${s.exitCode}, records=${s.records.length}, ${s.durationMs}ms)`);
  }
} catch (e) {
  result.error = String(e?.stack ?? e);
  failed = true;
  console.error(result.error);
} finally {
  if (!keepWork && fs.existsSync(workRoot)) fs.rmSync(workRoot, { recursive: true, force: true });
}

// 5) Adapted old probe runner (own disposable copy, patch apply/reverse hashes).
if (!result.error) {
  const probeOut = path.join(outDir, 'results-v16-retest-probe.json');
  const pr = run('node', [path.join(tooling, 'run-probe.mjs'), '--root', root, '--out', probeOut], { cwd: root, env, timeout: 20 * 60 * 1000 });
  let parsed = null;
  try {
    parsed = JSON.parse(fs.readFileSync(probeOut, 'utf8'));
  } catch {
    parsed = null;
  }
  result.probe = {
    status: pr.status === 0 && parsed?.ok ? 'PASS' : 'FAIL',
    exitCode: pr.status,
    out: probeOut,
    stdout: pr.stdout.slice(-1500),
    stderr: pr.stderr.slice(-1500),
    ok: parsed?.ok ?? false,
    restoredMatchesOriginal: parsed?.restoredMatchesOriginal ?? false,
    patchedDiffersFromOriginal: parsed?.patchedDiffersFromOriginal ?? false,
    patchSha256: parsed?.patchSha256 ?? null,
    cases: parsed?.cases ?? [],
    events: parsed?.events ?? [],
  };
  if (result.probe.status !== 'PASS') failed = true;
  console.log(`probe: ${result.probe.status} (exit=${pr.status})`);
}

result.ok = !failed && !result.error;
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({
  ok: result.ok,
  out,
  head: result.productCheck.head,
  productRegression: Object.fromEntries(Object.entries(result.productRegression).map(([k, v]) => [k, v.status])),
  cleanRetest: Object.fromEntries(Object.entries(result.cleanRetest).map(([k, v]) => [k, v.status])),
  productFixture: Object.fromEntries(Object.entries(result.productFixture.tests ?? {}).map(([k, v]) => [k, v.status])),
  retestPlan: result.retestPlan?.status ?? null,
  probe: result.probe?.status ?? null,
}, null, 2));
process.exit(result.ok ? 0 : 1);
