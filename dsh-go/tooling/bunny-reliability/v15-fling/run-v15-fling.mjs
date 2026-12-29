#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V15 fling QA orchestrator. Reads a tested worktree via --root, never edits
// product source there; Flutter work happens in a disposable temp copy.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { aggregateRuns, aggregateProbes, extractJsonLines, redactText, summarizeAcceptance } from './metrics.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
function arg(name, fallback = null) {
  const i = args.indexOf('--' + name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}
function flag(name) {
  return args.includes('--' + name);
}
const baselineSha = 'f411d72ff246aa0153a8c7fa5c9ff3a6771451bf';
const root = resolve(arg('root', resolve(here, '../../../..')));
const label = arg('label', 'baseline-v14');
const outDir = resolve(arg('out', join(here, 'results', label)));
const expectSha = arg('expect-sha', baselineSha);
const baselineArg = arg('baseline-sha', baselineSha);
const flutterArg = arg('flutter', process.env.FLUTTER || '');
const pubCache = arg('pub-cache', '');
const fontDir = arg('font-dir', '');
const scales = arg('scales', '1000,10000,50000');
const probeScales = arg('probe-scales', '1000');
const repeat = arg('repeat', '5');
const probeRepeat = arg('probe-repeat', '1');
const timeoutMs = Number(arg('timeout-ms', '900000'));
const skipStatic = flag('skip-static');
const skipFlutter = flag('skip-flutter');
const skipProbe = flag('skip-probe');
const skipPubGet = flag('skip-pub-get');
const keepTemp = flag('keep-temp');
const logsDir = join(outDir, 'logs');
mkdirSync(logsDir, { recursive: true });

const tempDirs = [];
const rootReal = (() => { try { return realpathSync(root); } catch { return root; } })();
function redactor(extra = {}) {
  return {
    [root]: '<PRODUCT>',
    [rootReal]: '<PRODUCT>',
    [process.env.HOME || '/root']: '<HOME>',
    ...(flutterArg ? { [flutterArg]: '<FLUTTER>' } : {}),
    ...(pubCache ? { [pubCache]: '<PUB_CACHE>' } : {}),
    ...Object.fromEntries(tempDirs.flatMap((d) => {
      const pairs = [[d, '<TEMP>']];
      try { pairs.push([realpathSync(d), '<TEMP>']); } catch {}
      return pairs;
    })),
    ...extra,
  };
}
function clean(text) {
  return redactText(text, redactor());
}
function writeOut(name, content) {
  const p = join(outDir, name);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n');
  return p;
}
function run(cmd, cmdArgs, options = {}) {
  const res = spawnSync(cmd, cmdArgs, {
    encoding: 'utf8',
    timeout: options.timeoutMs || timeoutMs,
    maxBuffer: 128 * 1024 * 1024,
    cwd: options.cwd,
    env: { ...process.env, ...(options.env || {}) },
  });
  return {
    code: res.status == null ? 124 : res.status,
    signal: res.signal || null,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error ? String(res.error.message || res.error) : null,
  };
}
function git(cmdArgs) {
  const res = run('git', ['-C', root, ...cmdArgs], { timeoutMs: 30000 });
  return { code: res.code, out: res.stdout.trim(), err: res.stderr.trim() };
}

const gitHead = git(['rev-parse', 'HEAD']);
const gitBranch = git(['branch', '--show-current']);
const flutterPath = (() => {
  if (flutterArg) return flutterArg;
  const r = run('bash', ['-lc', 'command -v flutter'], { timeoutMs: 15000 });
  return r.code === 0 ? r.stdout.trim() : '';
})();
const flutterAvailable = !!flutterPath && existsSync(flutterPath);
const flutterVersion = flutterAvailable
  ? run(flutterPath, ['--version'], { timeoutMs: 60000 }).stdout.trim().split('\n')[0]
  : null;

const stages = [];
function stage(id, status, detail, extra = {}) {
  stages.push({ id, status, detail, ...extra });
  console.log('[' + status + '] ' + id + ': ' + detail);
}

// 1. selftest
let selftestOk = false;
if (!skipStatic) {
  const st = run(process.execPath, [join(here, 'selftest.mjs')], { timeoutMs: 60000 });
  writeOut('logs/selftest.log', clean(st.stdout + st.stderr));
  selftestOk = st.code === 0;
  stage('selftest', selftestOk ? 'PASS' : 'FAIL', selftestOk ? 'redaction/stats/extraction/seed self-test' : 'selftest exited ' + st.code);
}

// 2. static audit
let staticOk = false;
if (!skipStatic) {
  const auditArgs = [join(here, 'static-audit.mjs'), '--root', root, '--out', outDir, '--label', label];
  if (expectSha) auditArgs.push('--expect-sha', expectSha);
  const au = run(process.execPath, auditArgs, { timeoutMs: 120000 });
  writeOut('logs/static-audit.log', clean(au.stdout + au.stderr));
  staticOk = au.code === 0;
  stage('static_audit', staticOk ? 'PASS' : 'FAIL', staticOk ? 'product source facts/anchors audited' : 'static audit exited ' + au.code);
} else {
  stage('static_audit', 'NOT_RUN', '--skip-static');
}
const auditPath = join(outDir, 'static-audit.json');
const audit = existsSync(auditPath) ? JSON.parse(readFileSync(auditPath, 'utf8')) : null;

// 3. Our owned files consistency / scope safety.
const touched = git(['status', '--porcelain']);
const outside = touched.out.split('\n').filter(Boolean).filter((s) => !s.includes('docs/research/v15-fling/') && !s.includes('dsh-go/tooling/bunny-reliability/v15-fling/'));
const scopeOk = !!gitHead.out.startsWith(expectSha || baselineSha) && outside.length === 0;
stage('scope_and_sha', scopeOk ? 'PASS' : 'FAIL',
  scopeOk ? ('HEAD ' + gitHead.out + ' matches expected; only QA-owned paths dirty') : ('HEAD/status mismatch: head=' + gitHead.out + ' outside=' + JSON.stringify(outside)),
  { head: gitHead.out, branch: gitBranch.out, outside });

const commands = [];
const commandRecords = [];
function recordCommand(name, cmd, cmdArgs, cwd, res, logName) {
  const display = [cmd, ...cmdArgs].join(' ').replaceAll(cwd || '<none>', '<TEMP>');
  commands.push({ name, command: clean(display), exitCode: res.code, log: logName ? 'logs/' + logName : null });
  if (logName) writeOut('logs/' + logName, clean((res.stdout || '') + (res.stderr || '')));
}

let mainRows = [];
let probeRows = [];
let reproRows = [];
let refreshRows = [];
let targetResults = {};
let flutterOverall = 'BLOCKED';

if (skipFlutter) {
  stage('target_tests', 'NOT_RUN', '--skip-flutter');
  stage('v15_fling_metrics', 'NOT_RUN', '--skip-flutter');
  stage('probe_counters', 'NOT_RUN', '--skip-flutter');
  stage('repro_findings', 'NOT_RUN', '--skip-flutter');
  flutterOverall = 'NOT_RUN';
} else if (!flutterAvailable) {
  const msg = 'Flutter executable not found (looked at --flutter/FLUTTER/PATH). No widget tests were executed; source/static checks only.';
  writeOut('logs/flutter-blocked.txt', clean(msg + '\nIntended commands are recorded in commands.json.\n'));
  stage('target_tests', 'BLOCKED', msg);
  stage('v15_fling_metrics', 'BLOCKED', msg);
  stage('probe_counters', 'BLOCKED', msg);
  stage('repro_findings', 'NOT_RUN', 'static findings only; repro tests not executed (Flutter missing)');
  flutterOverall = 'BLOCKED';
  for (const f of ['test/bots/bunny_scrolling_test.dart', 'test/bots/bunny_worker_scrolling_test.dart', 'test/bots/bunny_v13_profile_test.dart']) {
    targetResults[f] = { status: 'NOT_RUN', reason: 'flutter_missing' };
  }
  const common = '--no-version-check test --no-pub -r expanded --concurrency=2 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true';
  const intended = [
    ['target-scrolling', '<FLUTTER> ' + common + ' test/bots/bunny_scrolling_test.dart'],
    ['target-worker-scrolling', '<FLUTTER> ' + common + ' test/bots/bunny_worker_scrolling_test.dart'],
    ['target-v13-profile', '<FLUTTER> ' + common + ' test/bots/bunny_v13_profile_test.dart'],
    ['v15-fling-main', '<FLUTTER> ' + common + ' --dart-define=V15_SCALES=' + scales + ' --dart-define=V15_REPEAT=' + repeat + ' test/bots/bunny_v15_fling_test.dart'],
    ['v15-fling-refresh', '<FLUTTER> ' + common + ' test/bots/bunny_v15_fling_refresh_test.dart'],
    ['v15-fling-repro', '<FLUTTER> ' + common + ' test/bots/bunny_v15_fling_repro_test.dart'],
    ['v15-fling-probe', 'node dsh-go/tooling/bunny-reliability/v15-fling/instrument.mjs --app <TEMP_APP> --diff probe.diff && <FLUTTER> ' + common + ' --dart-define=V15_PROBE_SCALES=' + probeScales + ' --dart-define=V15_PROBE_REPEAT=' + probeRepeat + ' test/bots/bunny_v15_fling_probe_test.dart'],
  ];
  for (const [name, command] of intended) {
    commandRecords.push({ name, command, status: 'NOT_RUN', reason: 'flutter_missing', log: null });
  }
} else {
  const temp = mkdtempSync(join(tmpdir(), 'v15-fling-'));
  tempDirs.push(temp);
  const appTemp = join(temp, 'dsh-go/app');
  mkdirSync(join(temp, 'dsh-go'), { recursive: true });
  const copyOpts = {
    recursive: true,
    filter: (src) => {
      const rel = relative(root, src);
      if (/(^|\/)(\.git|\.dart_tool|build|\.gradle|Pods)(\/|$)/.test(rel)) return false;
      return true;
    },
  };
  cpSync(join(root, 'dsh-go/app'), appTemp, copyOpts);
  for (const relDir of ['dsh-go/packages/dsh_client', 'dsh-go/packages/dsh_remote', 'packages/mbot_settings']) {
    const src = join(root, relDir);
    if (existsSync(src)) cpSync(src, join(temp, relDir), copyOpts);
  }
  const testDst = join(appTemp, 'test/bots');
  for (const f of ['bunny_v15_fling_fixture.dart', 'bunny_v15_fling_harness.dart', 'bunny_v15_fling_test.dart', 'bunny_v15_fling_refresh_test.dart', 'bunny_v15_fling_probe_test.dart', 'bunny_v15_fling_repro_test.dart']) {
    cpSync(join(here, 'flutter', f), join(testDst, f));
  }
  const env = pubCache ? { PUB_CACHE: pubCache } : {};
  let pubOk = true;
  if (!existsSync(join(appTemp, '.dart_tool/package_config.json')) && !skipPubGet) {
    const pubArgs = ['--no-version-check', 'pub', 'get', '--offline'];
    const pub = run(flutterPath, pubArgs, { cwd: appTemp, env, timeoutMs: 300000 });
    recordCommand('pub-get-offline', flutterPath, pubArgs, appTemp, pub, 'flutter-pub-get.log');
    if (pub.code !== 0) {
      pubOk = false;
      stage('pub_get', 'BLOCKED', 'offline pub get failed (exit ' + pub.code + '); pass --pub-cache for a prepared cache');
    } else {
      stage('pub_get', 'PASS', 'offline pub get in temp copy');
    }
  } else if (skipPubGet) {
    stage('pub_get', 'NOT_RUN', '--skip-pub-get');
  }
  const commonArgs = ['--no-version-check', 'test', '--no-pub', '-r', 'expanded', '--concurrency=2', '--dart-define=BUNNY_PREVIEW=true', '--dart-define=V10_WIRING=true'];
  const testDefineEnv = [...(fontDir ? ['--dart-define=V15_FONT_DIR=' + fontDir] : [])];
  function runTest(name, file, extra, logName) {
    const a = [...commonArgs, ...testDefineEnv, ...extra, file];
    const res = run(flutterPath, a, { cwd: appTemp, env, timeoutMs });
    recordCommand(name, flutterPath, a, appTemp, res, logName);
    return res;
  }
  if (pubOk) {
    const targets = [
      ['target-scrolling', 'test/bots/bunny_scrolling_test.dart', 'target-scrolling.log'],
      ['target-worker-scrolling', 'test/bots/bunny_worker_scrolling_test.dart', 'target-worker-scrolling.log'],
      ['target-v13-profile', 'test/bots/bunny_v13_profile_test.dart', 'target-v13-profile.log'],
    ];
    let targetFail = 0;
    for (const [name, file, log] of targets) {
      const res = runTest(name, file, [], log);
      targetResults[file] = { status: res.code === 0 ? 'PASS' : 'FAIL', exitCode: res.code, log: 'logs/' + log };
      if (res.code !== 0) targetFail++;
    }
    stage('target_tests', targetFail === 0 ? 'PASS' : 'FAIL', targetFail === 0 ? '3 target V14 tests passed' : targetFail + ' target test file(s) failed', targetResults);

    const mainRes = runTest('v15-fling-main', 'test/bots/bunny_v15_fling_test.dart',
      ['--dart-define=V15_SCALES=' + scales, '--dart-define=V15_REPEAT=' + repeat], 'v15-fling-main.log');
    const mainParsed = extractJsonLines(mainRes.stdout + mainRes.stderr);
    mainRows = mainParsed.rows;
    writeOut('metrics-raw-main.json', mainRows);
    writeOut('parse-errors-main.json', mainParsed.errors);
    stage('v15_fling_metrics', mainRes.code === 0 ? 'PASS' : 'FAIL',
      mainRes.code === 0 ? ('main/ablation tests passed; raw rows=' + mainRows.length) : ('main tests failed (exit ' + mainRes.code + '); raw rows=' + mainRows.length));

    const refRes = runTest('v15-fling-refresh', 'test/bots/bunny_v15_fling_refresh_test.dart', [], 'v15-fling-refresh.log');
    const refParsed = extractJsonLines(refRes.stdout + refRes.stderr);
    refreshRows = refParsed.rows;
    writeOut('metrics-refresh.json', refreshRows);
    stage('high_refresh_wiring', refRes.code === 0 ? 'PASS' : 'FAIL',
      refRes.code === 0 ? ('refresh widget tests passed; rows=' + refreshRows.length) : 'refresh tests failed (exit ' + refRes.code + ')');

    const reproRes = runTest('v15-fling-repro', 'test/bots/bunny_v15_fling_repro_test.dart', [], 'v15-fling-repro.log');
    const reproParsed = extractJsonLines(reproRes.stdout + reproRes.stderr);
    reproRows = reproParsed.rows;
    writeOut('metrics-repro.json', reproRows);
    stage('repro_findings', reproRes.code === 0 ? 'PASS' : 'FAIL',
      reproRes.code === 0 ? 'expected-RED repro tests unexpectedly passed; re-evaluate findings' : 'expected-RED repro tests failed as predicted by static findings V15F-01/V15F-03 (not PASS; see findings)',
      { expectedRed: true, exitCode: reproRes.code, rows: reproRows });

    if (!skipProbe) {
      const probeTemp = join(temp, 'probe');
      cpSync(appTemp, probeTemp, { recursive: true });
      const probeDiff = join(outDir, 'probe.diff');
      const inst = run(process.execPath, [join(here, 'instrument.mjs'), '--app', probeTemp, '--diff', probeDiff], { timeoutMs: 30000 });
      writeOut('logs/instrument.log', clean(inst.stdout + inst.stderr));
      if (inst.code !== 0) {
        stage('probe_counters', 'FAIL', 'instrumentation anchor failed: ' + clean(inst.stdout + inst.stderr).slice(0, 300));
      } else {
        const probeApp = join(probeTemp, 'test/bots');
        const probeFile = join(probeApp, 'bunny_v15_fling_probe_test.dart');
        const probeCommon = ['--no-version-check', 'test', '--no-pub', '-r', 'expanded', '--concurrency=2', '--dart-define=BUNNY_PREVIEW=true', '--dart-define=V10_WIRING=true', ...testDefineEnv,
          '--dart-define=V15_PROBE_SCALES=' + probeScales, '--dart-define=V15_PROBE_REPEAT=' + probeRepeat, 'test/bots/bunny_v15_fling_probe_test.dart'];
        const pres = run(flutterPath, probeCommon, { cwd: probeTemp, env, timeoutMs });
        recordCommand('v15-fling-probe', flutterPath, probeCommon, probeTemp, pres, 'v15-fling-probe.log');
        const parsed = extractJsonLines(pres.stdout + pres.stderr);
        probeRows = parsed.rows;
        writeOut('probe-raw.json', probeRows);
        writeOut('parse-errors-probe.json', parsed.errors);
        stage('probe_counters', pres.code === 0 ? 'PASS' : 'FAIL',
          pres.code === 0 ? ('probe passed; rows=' + probeRows.length + '; probe.diff recorded') : ('probe failed (exit ' + pres.code + '); rows=' + probeRows.length));
      }
    } else {
      stage('probe_counters', 'NOT_RUN', '--skip-probe');
    }
    flutterOverall = stages.some((s) => ['target_tests', 'v15_fling_metrics', 'probe_counters'].includes(s.id) && s.status === 'FAIL') ? 'FAIL' : 'PASS';
  } else {
    stage('target_tests', 'BLOCKED', 'pub get unavailable');
    stage('v15_fling_metrics', 'BLOCKED', 'pub get unavailable');
    stage('probe_counters', 'BLOCKED', 'pub get unavailable');
    stage('repro_findings', 'NOT_RUN', 'pub get unavailable');
  }
  if (!keepTemp) {
    try { rmSync(temp, { recursive: true, force: true }); } catch {}
  } else {
    console.log('kept temp:', temp);
  }
}

// Metrics summary for whatever ran (or empty with blocked note).
const runSummary = aggregateRuns(mainRows);
const probeSummary = aggregateProbes(probeRows);
writeOut('metrics-summary.json', {
  schemaVersion: 1,
  label,
  head: gitHead.out,
  baselineSha: baselineArg,
  seed: 150314,
  scales: scales.split(',').map((s) => Number(s.trim())),
  repeat: Number(repeat),
  runAggregation: runSummary,
  probeAggregation: probeSummary,
  refreshRows,
  reproRows,
  note: mainRows.length === 0 ? 'No Flutter rows: widget metrics were NOT_RUN/BLOCKED in this environment.' : 'Raw rows are in metrics-raw-main.json / probe-raw.json (redacted).',
});
const acceptance = summarizeAcceptance(stages);
const summary = {
  schemaVersion: 1,
  label,
  repository: 'Wzdhehe/minimax-bot-android',
  branch: gitBranch.out,
  head: gitHead.out,
  baselineSha: baselineArg,
  fixedV14Sha: baselineSha,
  expectSha,
  environment: {
    platform: process.platform + ' ' + process.arch,
    node: process.version,
    flutter: flutterAvailable ? clean(flutterVersion || flutterPath) : null,
    flutterAvailable,
    mode: 'BUNNY_PREVIEW=true V10_WIRING=true (intended defines for Flutter runs)',
    seed: 150314,
    scales: scales.split(',').map((s) => Number(s.trim())),
    repeat: Number(repeat),
    probeScales,
    hostMetricsBoundary: 'Linux host wall clock; widget-test simulated clock where reported; not Android device FPS or energy',
  },
  stages,
  acceptance,
  targetResults,
  commands,
  commandRecords,
  findings: audit ? audit.findings.map((f) => ({ id: f.id, severity: f.severity, confidence: f.confidence, title: f.title })) : [],
  artifacts: ['environment.json', 'summary.json', 'static-audit.json', 'metrics-summary.json', 'commands.json', 'logs/', 'probe.diff (only when probe ran)'],
};
writeOut('environment.json', { ...summary.environment, repository: summary.repository, branch: summary.branch, head: summary.head, baselineSha: summary.baselineSha, expectSha: summary.expectSha });
writeOut('commands.json', { executed: commands, intendedOrBlocked: commandRecords });
writeOut('summary.json', summary);
console.log('V15FLING summary:', JSON.stringify({ head: gitHead.out, acceptance, flutterAvailable }));
process.exitCode = flutterOverall === 'PASS' && staticOk && selftestOk && scopeOk ? 0 : (staticOk && selftestOk && scopeOk ? 3 : 1);
