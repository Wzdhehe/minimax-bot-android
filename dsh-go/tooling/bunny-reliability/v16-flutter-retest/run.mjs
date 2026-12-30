// SPDX-License-Identifier: AGPL-3.0-only
// V16 Flutter independent retest runner (--root).
// Copies only the product app + local path packages into a disposable tree,
// overlays the synthetic tests there (never edits product source), runs the
// Flutter test binding with BUNNY_PREVIEW=true V10_WIRING=true, and computes
// n / median / range from measured (non-warmup) iterations.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name, fallback = undefined) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const has = (name) => args.includes('--' + name);

const DEFAULT_BASELINE = 'cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af';
const BASELINE = flag('baseline', DEFAULT_BASELINE);
const ROOT = path.resolve(flag('root', path.resolve(HERE, '../../../..')));
const REPEATS = Number(flag('repeats', '5'));
const WARMUP = Number(flag('warmup', '1'));
const SEED = Number(flag('seed', '20261230'));
const OUT = path.resolve(flag('out', path.join(HERE, 'out')));
const FLUTTER_BIN = flag('flutter-bin', process.env.FLUTTER_BIN || '/workspace/.tools/flutter/bin/flutter');
const FONT_DIR = flag('font-dir', process.env.DSH_TEST_FONT_DIR || '/workspace/.tools/fonts');
const PUB_CACHE = flag('pub-cache', process.env.PUB_CACHE || '/workspace/.tools/pub-cache');
const DISPOSABLE = path.resolve(flag('disposable-dir', path.join(path.dirname(ROOT), '.v16-flutter-disposable-' + process.pid)));
const KEEP = has('keep-disposable');
const SKIP_FLUTTER = has('skip-flutter');
const INCLUDE_REFERENCE = has('include-reference');
const APP_REL = 'dsh-go/app';
const ALLOWED_PREFIXES = ['dsh-go/tooling/bunny-reliability/v16-flutter-retest/', 'docs/research/v16-flutter-retest/'];
const TEST_DIR = path.join(HERE, 'flutter');
const TESTS = ['v16_flutter_perf_test.dart', 'v16_background_questions_test.dart', 'v16_retest_contracts_test.dart'];
const SKIP_CONTRACTS = has('skip-contracts');
const ACTIVE_TESTS = SKIP_CONTRACTS ? TESTS.filter((t) => t !== 'v16_retest_contracts_test.dart') : TESTS;
const REFERENCE_TEST = 'mcode08_reference_perf_test.dart';
const PRODUCT_TESTS = flag('product-tests', '').split(',').map((s) => s.trim()).filter(Boolean);

const nowIso = () => new Date().toISOString();
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const sha256File = (file) => { try { return sha256(fs.readFileSync(file)); } catch { return null; } };
function git(cwd, argv) {
  try {
    return execFileSync('git', ['-C', cwd, ...argv], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).trimEnd();
  } catch { return null; }
}
function gitOk(cwd, argv) {
  return spawnSync('git', ['-C', cwd, ...argv], { stdio: 'ignore' }).status === 0;
}
function walk(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) out.push(path.relative(base, full));
  }
  return out.sort();
}
function hashTree(dir) {
  const map = {};
  for (const rel of walk(dir)) map[rel] = sha256File(path.join(dir, rel));
  return map;
}
function copyFile(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}
function copyDir(src, dst) {
  if (!fs.existsSync(src)) return;
  for (const rel of walk(src)) copyFile(path.join(src, rel), path.join(dst, rel));
}
function median(values) {
  const s = [...values].sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const summarize = (values) => {
  const clean = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!clean.length) return null;
  return { n: clean.length, median: median(clean), min: Math.min(...clean), max: Math.max(...clean), values: clean };
};

// --- baseline / worktree checks ---------------------------------------------
const head = git(ROOT, ['rev-parse', 'HEAD']);
const tree = git(ROOT, ['rev-parse', 'HEAD^{tree}']);
const branch = git(ROOT, ['rev-parse', '--abbrev-ref', 'HEAD']);
const subject = git(ROOT, ['log', '-1', '--format=%s', 'HEAD']);
const baselineResolved = git(ROOT, ['rev-parse', '--verify', BASELINE + '^{commit}']);
const baselineAncestor = gitOk(ROOT, ['merge-base', '--is-ancestor', BASELINE, 'HEAD']);
const appMatchesBaseline = gitOk(ROOT, ['diff', '--quiet', BASELINE, '--', APP_REL]);
const rawStatus = git(ROOT, ['status', '--short']) ?? '';
const statusLines = rawStatus.split('\n').filter(Boolean);
const outsideAllowed = statusLines.filter((line) => !ALLOWED_PREFIXES.some((p) => line.slice(3).startsWith(p)));
const productCheck = {
  baseline: BASELINE, head, tree, branch, subject,
  baselineResolved, baselineAncestor, appMatchesBaseline,
  outsideAllowed,
  allowedEntries: statusLines.length - outsideAllowed.length,
};

// --- static anchors + taskReport contract ----------------------------------
const SOURCE_FILES = [
  'dsh-go/app/lib/bunny/bunny_home.dart',
  'dsh-go/app/lib/bunny/bunny_inbox_view.dart',
  'dsh-go/app/lib/bunny/bunny_permission_panel.dart',
  'dsh-go/app/lib/bunny/bunny_browser.dart',
  'dsh-go/app/lib/bunny/bunny_main_steering.dart',
  'dsh-go/app/lib/bunny/bunny_chat_interactions.dart',
  'dsh-go/app/lib/bunny/bunny_chat_rows.dart',
  'dsh-go/app/lib/bunny/bunny_motion.dart',
  'dsh-go/app/lib/bunny/bunny_task_detail.dart',
  'dsh-go/app/lib/bunny/bunny_foreground.dart',
  'dsh-go/app/lib/bunny/bunny_task_controls.dart',
  'dsh-go/app/lib/main.dart',
  'dsh-go/app/android/app/build.gradle.kts',
  'dsh-go/tooling/android-node-probe/bunny-preview.mjs',
  'dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs',
];
const sourceHashes = {};
for (const rel of SOURCE_FILES) {
  const full = path.join(ROOT, rel);
  let text = null;
  try { text = fs.readFileSync(full, 'utf8'); } catch {}
  sourceHashes[rel] = {
    sha256: text == null ? null : sha256(Buffer.from(text)),
    lines: text == null ? null : text.split('\n').length,
  };
}
const anchorSpecs = [
  ['dsh-go/app/lib/bunny/bunny_home.dart', 'class BunnyHome extends StatefulWidget'],
  ['dsh-go/app/lib/bunny/bunny_home.dart', 'void _visibilityChanged(bool covered, bool current)'],
  ['dsh-go/app/lib/bunny/bunny_home.dart', 'void _poll(int id, String? turnId'],
  ['dsh-go/app/lib/bunny/bunny_home.dart', 'void _scheduleTaskInbox('],
  ['dsh-go/app/lib/bunny/bunny_home.dart', 'Future<void> _refreshTaskInbox() async'],
  ['dsh-go/app/lib/bunny/bunny_home.dart', 'final redraw = !_sameViews(_requestViews, views);'],
  ['dsh-go/app/lib/bunny/bunny_inbox_view.dart', 'bool _sameViews(List<Object> before, List<Object> after)'],
  ['dsh-go/app/lib/bunny/bunny_inbox_view.dart', 'class _ActionKey extends ValueKey<Object>'],
  ['dsh-go/app/lib/bunny/bunny_home.dart', 'void dispose()'],
  ['dsh-go/app/lib/bunny/bunny_home.dart', 'child: BunnyChatList('],
  ['dsh-go/app/lib/bunny/bunny_home.dart', 'BunnyApprovalQueue(pendingPermissions'],
  ['dsh-go/app/lib/bunny/bunny_home.dart', "key: widget.taskChat == null ? const Key('bunny.draft')"],
  ['dsh-go/app/lib/bunny/bunny_home.dart', 'ValueListenableBuilder<TextEditingValue>('],
  ['dsh-go/app/lib/bunny/bunny_permission_panel.dart', 'class ApprovalLedger extends ChangeNotifier'],
  ['dsh-go/app/lib/bunny/bunny_permission_panel.dart', 'class BunnyApprovalQueue extends StatefulWidget'],
  ['dsh-go/app/lib/bunny/bunny_permission_panel.dart', 'void schedule()'],
  ['dsh-go/app/lib/bunny/bunny_permission_panel.dart', "Key('bunny.approvals.restore')"],
  ['dsh-go/app/lib/bunny/bunny_browser.dart', 'static final state = ValueNotifier<Map?>(null)'],
  ['dsh-go/app/lib/bunny/bunny_browser.dart', 'class BunnyBrowserCard extends StatefulWidget'],
  ['dsh-go/app/lib/bunny/bunny_main_steering.dart', 'Widget _guideButton()'],
  ['dsh-go/app/lib/bunny/bunny_chat_interactions.dart', 'class BunnyChatList extends StatelessWidget'],
  ['dsh-go/app/lib/bunny/bunny_chat_interactions.dart', 'reverse = true'],
  ['dsh-go/app/lib/bunny/bunny_chat_rows.dart', 'class _ChatAnchor extends StatefulWidget'],
  ['dsh-go/app/lib/bunny/bunny_motion.dart', 'Timer.periodic(const Duration(milliseconds: 1320)'],
  ['dsh-go/app/lib/bunny/bunny_task_detail.dart', 'void _schedulePoll({bool immediate = false})'],
  ['dsh-go/tooling/android-node-probe/bunny-preview.mjs', 'taskReport:{reportKey, taskId, title, state, createdAtMs}'],
  ['dsh-go/tooling/android-node-probe/bunny-preview.mjs', 'taskReportMessageId'],
  ['dsh-go/runtime/minimax-bot-host/bunny-task-reports.mjs', 'export function taskReportKey'],
];
const anchors = [];
for (const [rel, needle] of anchorSpecs) {
  const full = path.join(ROOT, rel);
  let text = '';
  try { text = fs.readFileSync(full, 'utf8'); } catch {}
  const idx = text.indexOf(needle);
  anchors.push({
    file: rel, needle,
    line: idx < 0 ? null : text.slice(0, idx).split('\n').length,
    found: idx >= 0,
  });
}
// taskReport contract in current bunny-preview.mjs (no old reportReply in the
// hydrated taskReport row).
const previewPath = path.join(ROOT, 'dsh-go/tooling/android-node-probe/bunny-preview.mjs');
const previewText = (() => { try { return fs.readFileSync(previewPath, 'utf8'); } catch { return ''; } })();
const reportShapeMatch = previewText.match(/taskReport:\{([^}]*)\}/);
const reportShapeKeys = reportShapeMatch ? reportShapeMatch[1].split(',').map((s) => s.trim()) : [];
const reportLine = reportShapeMatch ? previewText.slice(0, reportShapeMatch.index).split('\n').length : null;
const reportReplyInHydrate = /return \{id:m\.id, role:'assistant', text:'', createdAtMs:[^}]*reportReply/.test(previewText);
const taskReportContract = {
  marker: 'taskReport:{reportKey, taskId, title, state, createdAtMs}',
  line: reportLine,
  keys: reportShapeKeys,
  passed: reportShapeKeys.length === 5 &&
    ['reportKey', 'taskId', 'title', 'state', 'createdAtMs'].every((k) => reportShapeKeys.includes(k)) &&
    !reportReplyInHydrate,
  oldReportReplyFieldInTaskReportRow: reportReplyInHydrate,
  note: 'taskReport is the current Preview field; reportReply is not mixed into it.',
};

// --- disposable copy + instrumentation overlay ------------------------------
fs.rmSync(DISPOSABLE, { recursive: true, force: true });
const dispApp = path.join(DISPOSABLE, APP_REL);
const appSrc = path.join(ROOT, APP_REL);
fs.mkdirSync(dispApp, { recursive: true });
for (const sub of ['lib', 'assets', 'android']) copyDir(path.join(appSrc, sub), path.join(dispApp, sub));
copyDir(path.join(appSrc, 'test', 'bots'), path.join(dispApp, 'test', 'bots'));
for (const f of ['pubspec.yaml', 'pubspec.lock', 'l10n.yaml', '.metadata', 'analysis_options.yaml']) {
  if (fs.existsSync(path.join(appSrc, f))) copyFile(path.join(appSrc, f), path.join(dispApp, f));
}
copyDir(path.join(ROOT, 'dsh-go/packages'), path.join(DISPOSABLE, 'dsh-go/packages'));
copyDir(path.join(ROOT, 'packages'), path.join(DISPOSABLE, 'packages'));
const snapshotProductSubset = () => ({
  lib: hashTree(path.join(dispApp, 'lib')),
  assets: hashTree(path.join(dispApp, 'assets')),
  android: hashTree(path.join(dispApp, 'android')),
  pubspec: sha256File(path.join(dispApp, 'pubspec.yaml')),
  pubspecLock: sha256File(path.join(dispApp, 'pubspec.lock')),
});
const diffSubset = (before, after) => {
  const changes = [];
  for (const key of Object.keys(before)) {
    if (typeof before[key] === 'string' || before[key] === null) {
      if (before[key] !== after[key]) changes.push(key);
    } else {
      for (const f of Object.keys(before[key])) if (before[key][f] !== after[key]?.[f]) changes.push(key + '/' + f);
      for (const f of Object.keys(after[key])) if (!(f in before[key])) changes.push(key + '/' + f);
    }
  }
  return changes.sort();
};
// Flutter pub get generates these ignored files inside the disposable copy.
const PREP_GENERATED = new Set([
  'android/app/src/main/java/io/flutter/plugins/GeneratedPluginRegistrant.java',
  'android/local.properties',
]);
const productSubsetBefore = snapshotProductSubset();
fs.mkdirSync(path.join(OUT, 'instrumentation'), { recursive: true });
const overlayDir = path.join(dispApp, 'test', 'v16_flutter');
fs.mkdirSync(overlayDir, { recursive: true });
const overlayFiles = [...ACTIVE_TESTS, ...(INCLUDE_REFERENCE ? [REFERENCE_TEST] : [])];
const overlayManifest = {};
for (const name of overlayFiles) {
  const src = path.join(TEST_DIR, name);
  if (!fs.existsSync(src)) throw new Error('missing fixture test: ' + src);
  const dst = path.join(overlayDir, name);
  copyFile(src, dst);
  overlayManifest[name] = { src, sha256: sha256File(src), bytes: fs.statSync(src).size };
}
fs.mkdirSync(path.join(OUT, 'instrumentation', 'overlay'), { recursive: true });
for (const name of overlayFiles) copyFile(path.join(TEST_DIR, name), path.join(OUT, 'instrumentation', 'overlay', name));

let flutterRun = { status: 'NOT_RUN', exitCode: null, log: null, tests: ACTIVE_TESTS };
let referenceRun = { status: 'NOT_RUN', exitCode: null, log: null };
let productRun = { status: 'NOT_RUN', exitCode: null, log: null, tests: PRODUCT_TESTS };
let pubGet = null;
let productSubsetReady = null;
const env = {
  ...process.env,
  PUB_CACHE,
  DSH_TEST_FONT_DIR: FONT_DIR,
  PATH: path.dirname(FLUTTER_BIN) + ':' + (process.env.PATH || ''),
  FLUTTER_SUPPRESS_ANALYTICS: 'true',
  CI: 'true',
};
if (!SKIP_FLUTTER) {
  fs.mkdirSync(OUT, { recursive: true });
  if (!fs.existsSync(FLUTTER_BIN)) {
    flutterRun = { ...flutterRun, status: 'BLOCKED', reason: 'flutter_missing', flutterBin: FLUTTER_BIN };
  } else {
    const rGet = spawnSync(FLUTTER_BIN, ['--no-version-check', 'pub', 'get', '--offline', '--enforce-lockfile'], {
      cwd: dispApp, env, encoding: 'utf8', timeout: 300000, maxBuffer: 64 * 1024 * 1024,
    });
    productSubsetReady = snapshotProductSubset();
    const pubGetChanged = diffSubset(productSubsetBefore, productSubsetReady);
    pubGet = {
      exitCode: rGet.status,
      tail: ((rGet.stdout || '') + (rGet.stderr || '')).slice(-600),
      changedPaths: pubGetChanged,
      generatedOnly: pubGetChanged.every((p) => PREP_GENERATED.has(p)),
    };
    const runOne = (files, logName) => {
      const list = Array.isArray(files) ? files : [files];
      const r = spawnSync(FLUTTER_BIN, [
        '--no-version-check', 'test', '--no-pub', '-r', 'expanded', '--concurrency=1',
        '--dart-define=BUNNY_PREVIEW=true',
        '--dart-define=V10_WIRING=true',
        '--dart-define=V16_SEED=' + SEED,
        '--dart-define=V16_REPEATS=' + REPEATS,
        '--dart-define=V16_WARMUP=' + WARMUP,
        '--dart-define=V16_OUT=' + OUT,
        ...list,
      ], { cwd: dispApp, env, encoding: 'utf8', timeout: 1500000, maxBuffer: 256 * 1024 * 1024 });
      const rawBody = (r.stdout || '') + (r.stderr || '');
      const body = rawBody.split(/\r?\n/).map((line) => line.replace(/[ \t]+$/u, '')).join('\n') + '\nEXIT=' + String(r.status) + '\n';
      const log = path.join(OUT, logName);
      fs.writeFileSync(log, body);
      return {
        status: r.error ? 'BLOCKED' : (r.status === 0 ? 'PASS' : 'FAIL'),
        exitCode: r.status,
        timedOut: r.error?.code === 'ETIMEDOUT',
        error: r.error?.message ?? null,
        log, logSha256: sha256File(log), logBytes: fs.statSync(log).size,
      };
    };
    flutterRun = {
      ...flutterRun,
      ...runOne(ACTIVE_TESTS.map((t) => path.join('test', 'v16_flutter', t)), 'flutter.log'),
      tests: ACTIVE_TESTS,
      pubGet,
      command: 'flutter --no-version-check test --no-pub -r expanded --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true --dart-define=V16_SEED=' + SEED + ' --dart-define=V16_REPEATS=' + REPEATS + ' --dart-define=V16_WARMUP=' + WARMUP + ' --dart-define=V16_OUT=' + OUT + ' ' + ACTIVE_TESTS.map((t) => 'test/v16_flutter/' + t).join(' '),
      appDir: dispApp,
    };
    if (INCLUDE_REFERENCE && fs.existsSync(path.join(TEST_DIR, REFERENCE_TEST))) {
      referenceRun = {
        ...runOne(path.join('test', 'v16_flutter', REFERENCE_TEST), 'flutter-mcode08-reference.log'),
        test: REFERENCE_TEST,
      };
    }
    if (PRODUCT_TESTS.length) {
      productRun = {
        ...runOne(PRODUCT_TESTS, 'flutter-product.log'),
        tests: PRODUCT_TESTS,
      };
    }
  }
}

// --- remove overlay + restore evidence --------------------------------------
for (const name of overlayFiles) fs.rmSync(path.join(overlayDir, name), { force: true });
try { fs.rmdirSync(overlayDir); } catch {}
const productSubsetAfter = snapshotProductSubset();
const preRunSubset = productSubsetReady ?? productSubsetBefore;
const testRunChanges = diffSubset(preRunSubset, productSubsetAfter);
const allChanges = diffSubset(productSubsetBefore, productSubsetAfter);
const productRestored = testRunChanges.length === 0 && allChanges.every((p) => PREP_GENERATED.has(p));
// git-style proof of the disposable overlay only: diff empty vs overlay files.
let overlayPatch = '';
for (const name of overlayFiles) {
  const lines = fs.readFileSync(path.join(TEST_DIR, name), 'utf8').split('\n');
  overlayPatch += '--- /dev/null\n+++ b/dsh-go/app/test/v16_flutter/' + name + '\n@@ -0,0 +1,' + lines.length + ' @@\n';
  overlayPatch += lines.map((l) => '+' + l).join('\n') + '\n';
}
fs.writeFileSync(path.join(OUT, 'instrumentation', 'overlay.patch'), overlayPatch);
const restoreReport = {
  disposable: DISPOSABLE,
  overlayFiles: overlayFiles.map((n) => 'dsh-go/app/test/v16_flutter/' + n),
  overlayRemoved: overlayFiles.every((n) => !fs.existsSync(path.join(overlayDir, n))),
  productSubsetBeforeSha: sha256(Buffer.from(JSON.stringify(productSubsetBefore))),
  productSubsetReadySha: sha256(Buffer.from(JSON.stringify(preRunSubset))),
  productSubsetAfterSha: sha256(Buffer.from(JSON.stringify(productSubsetAfter))),
  pubGetChangedPaths: pubGet?.changedPaths ?? [],
  pubGetGeneratedOnly: pubGet?.generatedOnly ?? null,
  testRunChangedPaths: testRunChanges,
  productRestored,
  productFileCount: Object.keys(productSubsetBefore.lib).length + Object.keys(productSubsetBefore.assets).length + Object.keys(productSubsetBefore.android).length,
  note: 'Product source is never patched; instrumentation is an overlay of test files copied into the disposable tree and removed afterwards. Integrity compares source trees before and after test execution; only Flutter pub get generated ignored files (GeneratedPluginRegistrant.java, android/local.properties) may differ before the test run.',
};
fs.writeFileSync(path.join(OUT, 'instrumentation', 'restore.json'), JSON.stringify(restoreReport, null, 2) + '\n');
fs.writeFileSync(path.join(OUT, 'instrumentation', 'manifest.json'), JSON.stringify({ overlay: overlayManifest, source: sourceHashes }, null, 2) + '\n');

// --- parse metrics ----------------------------------------------------------
const rows = [];
const widgetChecks = [];
if (flutterRun.log && fs.existsSync(flutterRun.log)) {
  for (const line of fs.readFileSync(flutterRun.log, 'utf8').split(/\r?\n/)) {
    const at = line.indexOf('V16FLUTTER|PERF|');
    if (at >= 0) {
      const row = { warmup: false, run: 0 };
      for (const part of line.slice(at + 'V16FLUTTER|PERF|'.length).split('|')) {
        const eq = part.indexOf('=');
        if (eq <= 0) continue;
        const key = part.slice(0, eq);
        const raw = part.slice(eq + 1);
        if (/^-?\d+$/.test(raw)) row[key] = Number(raw);
        else if (raw === 'true' || raw === 'false') row[key] = raw === 'true';
        else row[key] = raw;
      }
      row.warmup = row.warmup === true;
      if (row.id) rows.push(row);
    }
    const wAt = line.indexOf('V16FLUTTER|WIDGET|');
    if (wAt >= 0) {
      const row = {};
      for (const part of line.slice(wAt + 'V16FLUTTER|WIDGET|'.length).split('|')) {
        const eq = part.indexOf('=');
        if (eq > 0) row[part.slice(0, eq)] = part.slice(eq + 1);
      }
      if (row.name) widgetChecks.push(row);
    }
  }
}
const byScenario = {};
for (const row of rows) {
  (byScenario[row.id] ??= []).push(row);
}
const scenarios = {};
const NON_METRIC = new Set(['run', 'warmup', 'seed']);
for (const [id, list] of Object.entries(byScenario)) {
  const measured = list.filter((r) => r.warmup !== true);
  const allNumericKeys = new Set();
  for (const r of measured) for (const [k, v] of Object.entries(r)) if (typeof v === 'number' && !NON_METRIC.has(k)) allNumericKeys.add(k);
  const stats = {};
  for (const k of [...allNumericKeys].sort()) {
    const s = summarize(measured.map((r) => r[k]));
    if (s) stats[k] = s;
  }
  const flags = {};
  for (const r of measured) {
    for (const [k, v] of Object.entries(r)) {
      if (typeof v === 'boolean' || typeof v === 'string') {
        (flags[k] ??= []).push(v);
      }
    }
  }
  const flagSummary = {};
  for (const [k, values] of Object.entries(flags)) {
    const uniq = [...new Set(values)];
    flagSummary[k] = uniq.length <= 3 ? uniq.map((v) => ({ value: v, count: values.filter((x) => x === v).length })) : { distinct: uniq.length, samples: uniq.slice(0, 5) };
  }
  scenarios[id] = {
    n: measured.length,
    warmupSamples: list.length - measured.length,
    simulatedMs: stats.simulatedMs?.median ?? null,
    loadedMessages: stats.loadedMessages?.median ?? null,
    dbTotalMessages: stats.dbTotalMessages?.median ?? null,
    renderedRows: stats.renderedRows?.median ?? null,
    workload: {
      totalReads: stats.totalReads ?? null,
      rebuilds: stats.rebuilds ?? null,
      frames: stats.frames ?? null,
      timerWakeups: stats.timerWakeups ?? null,
      reads: Object.fromEntries(Object.entries(stats).filter(([k]) => k.startsWith('reads_')).map(([k, v]) => [k.slice(6), v])),
      timerWakeBy: Object.fromEntries(['cursor', 'polling', 'timeout', 'animation', 'keyboard', 'other'].map((c) => [c, stats['timer_' + c] ?? null])),
      timerCreatedBy: Object.fromEntries(['cursor', 'polling', 'timeout', 'animation', 'keyboard', 'other'].map((c) => [c, stats['timerCreated_' + c] ?? null])),
      frameBy: Object.fromEntries(['cursor', 'polling', 'rebuild', 'animation', 'keyboard', 'other'].map((c) => [c, stats['frame_' + c] ?? null])),
    },
    flags: flagSummary,
    metrics: stats,
  };
}

// Build attribution from v16-instrumentation.json (median rebuilds per widget type).
let instrumentation = null;
let buildAttribution = {};
const instrPath = path.join(OUT, 'v16-instrumentation.json');
if (fs.existsSync(instrPath)) {
  try {
    instrumentation = JSON.parse(fs.readFileSync(instrPath, 'utf8'));
    const by = {};
    for (const entry of instrumentation.entries ?? []) {
      const s = (by[entry.scenario] ??= {});
      for (const [type, count] of Object.entries(entry.buildsByType ?? {})) (s[type] ??= []).push(count);
    }
    for (const [scenario, map] of Object.entries(by)) {
      buildAttribution[scenario] = Object.entries(map)
        .map(([type, counts]) => ({ type, n: counts.length, median: median(counts), min: Math.min(...counts), max: Math.max(...counts) }))
        .sort((a, b) => (b.median ?? 0) - (a.median ?? 0))
        .slice(0, 15);
    }
  } catch (e) {
    instrumentation = { error: String(e) };
  }
}

const flutterVersion = (() => {
  if (!fs.existsSync(FLUTTER_BIN)) return null;
  const r = spawnSync(FLUTTER_BIN, ['--no-version-check', '--version'], { encoding: 'utf8', timeout: 60000, env });
  return r.status === 0 ? (r.stdout || '').trim().split('\n').slice(0, 4).join(' | ') : null;
})();

const result = {
  schema: 'bunny-v16-flutter-retest/v1',
  generatedAt: nowIso(),
  root: ROOT,
  head: { sha: head, tree, branch, subject },
  productCheck,
  parameters: { seed: SEED, repeats: REPEATS, warmup: WARMUP, defines: ['BUNNY_PREVIEW=true', 'V10_WIRING=true'] },
  environment: {
    node: process.version, platform: process.platform, arch: process.arch,
    flutterBin: FLUTTER_BIN, flutterVersion, fontDir: FONT_DIR, pubCache: PUB_CACHE,
    flutterRun, pubGet, referenceRun, productRun,
  },
  fixtures: { overlay: overlayManifest, sourceHashes },
  anchors,
  taskReportContract,
  disposable: restoreReport,
  scenarios,
  buildAttribution,
  widgetChecks,
  instrumentationPath: fs.existsSync(instrPath) ? instrPath : null,
  scope: 'Linux Flutter test binding with synthetic time/payloads/mock host channel. Counters are simulated read/rebuild/frame-request/timer-wake counts; they do not convert to device FPS or power.',
  commands: {
    runner: 'node dsh-go/tooling/bunny-reliability/v16-flutter-retest/run.mjs --root ' + ROOT + ' --baseline ' + BASELINE + ' --repeats ' + REPEATS + ' --warmup ' + WARMUP + ' --seed ' + SEED + ' --out ' + OUT + (INCLUDE_REFERENCE ? ' --include-reference' : '') + (SKIP_CONTRACTS ? ' --skip-contracts' : '') + (PRODUCT_TESTS.length ? ' --product-tests ' + PRODUCT_TESTS.join(',') : ''),
    flutter: flutterRun.command ?? null,
  },
};
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(result, null, 2) + '\n');
const compact = {
  out: path.join(OUT, 'summary.json'),
  head, productCheck, flutter: flutterRun.status, exitCode: flutterRun.exitCode,
  reference: referenceRun.status,
  product: productRun.status,
  productTests: productRun.tests,
  scenarios: Object.fromEntries(Object.entries(scenarios).map(([id, s]) => [id, {
    n: s.n,
    read: s.workload.totalReads?.median, rebuild: s.workload.rebuilds?.median, frames: s.workload.frames?.median, wakes: s.workload.timerWakeups?.median,
    wakesBy: Object.fromEntries(Object.entries(s.workload.timerWakeBy).filter(([, v]) => v?.median).map(([k, v]) => [k, v.median])),
    framesBy: Object.fromEntries(Object.entries(s.workload.frameBy).filter(([, v]) => v?.median).map(([k, v]) => [k, v.median])),
    loaded: s.loadedMessages, dbTotal: s.dbTotalMessages, rendered: s.renderedRows,
  }])),
  widgetChecks,
  disposable: { restored: restoreReport.productRestored, overlayRemoved: restoreReport.overlayRemoved },
  taskReport: taskReportContract,
};
console.log(JSON.stringify(compact, null, 2));
if (!KEEP) fs.rmSync(DISPOSABLE, { recursive: true, force: true });
const failed = (flutterRun.status !== 'PASS') || !restoreReport.productRestored || !restoreReport.overlayRemoved || !taskReportContract.passed ||
  productCheck.outsideAllowed.length > 0 || !productCheck.appMatchesBaseline || rows.filter((r) => !r.warmup).length === 0 ||
  widgetChecks.some((w) => w.status && w.status !== 'PASS') || (INCLUDE_REFERENCE && referenceRun.status !== 'PASS') ||
  (PRODUCT_TESTS.length > 0 && productRun.status !== 'PASS') ||
  (pubGet != null && (pubGet.exitCode !== 0 || pubGet.generatedOnly === false));
process.exitCode = failed ? 1 : 0;
