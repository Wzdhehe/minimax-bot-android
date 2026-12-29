#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V13 independent acceptance / V14 functional-equivalence runner.
// Copies the product Flutter app into a temporary directory, injects only the
// acceptance test file, runs it plus baseline regression files, runs the
// synthetic 1000-skill plugin probe, and writes redacted host-side evidence.
// It never modifies the product source tree.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const bootstrap = path.resolve(scriptDir, '../../../..');
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const has = (name) => args.includes('--' + name);
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, 'Z');

const productRoot = path.resolve(arg('product-root', bootstrap));
const outDir = path.resolve(arg('out', path.join(scriptDir, 'results', 'run-' + stamp)));
const flutterBin = arg('flutter', process.env.FLUTTER || 'flutter');
const fontDir = arg('font-dir', process.env.DSH_TEST_FONT_DIR || '');
const pubCache = arg('pub-cache', process.env.PUB_CACHE || '');
const pluginsRoot = path.resolve(
  arg('plugins-root', path.join(productRoot, 'dsh-go/tooling/bunny-plugins')),
);
const repeat = Number(arg('repeat', '5'));
const baselineSha = arg('baseline-sha', '20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff');
const expectSha = arg('expect-sha', '');
const label = arg('label', '');
const skipFlutter = has('skip-flutter');
const skipNode = has('skip-node');
const skipBaseline = has('skip-baseline');
const keepTemp = has('keep-temp');
const skipPubGet = has('skip-pub-get');
const timeoutMs = Number(arg('timeout-ms', '1500000'));

const EXPECTED_SCENARIOS = [
  'chat_10k_variable_height',
  'large_markdown_isolated',
  'three_fast_flings',
  'streaming_updates',
  'task_1000_events',
  'todo_expand_keyboard',
  'return_to_source',
  'cross_page_manual_takeover_handback',
  'settings_30_roundtrips',
  'settings_30_roundtrips_dispose',
  'keyboard_and_theme_changes',
  'keyboard_and_theme_changes_dispose',
];
const expectedRuns = (name) => (name.endsWith('_dispose') ? 1 : repeat);
const BASELINE_FILES = [
  'test/bots/bunny_v13_profile_test.dart',
  'test/bots/bunny_foreground_test.dart',
  'test/plugin_compat/v13_performance_test.dart',
  'test/bots/bunny_skill_market_test.dart',
];

if (!Number.isInteger(repeat) || repeat < 1) {
  console.error('--repeat must be a positive integer');
  process.exit(2);
}
const appSource = path.join(productRoot, 'dsh-go', 'app');
if (!fs.existsSync(path.join(appSource, 'pubspec.yaml'))) {
  console.error('product root missing dsh-go/app/pubspec.yaml: ' + productRoot);
  process.exit(2);
}
if (!skipFlutter && !fontDir) {
  console.error('strict test fonts require --font-dir or DSH_TEST_FONT_DIR (missing fonts fail the run)');
  process.exit(2);
}
if (skipFlutter && skipNode) {
  console.error('both flutter and node stages are skipped');
  process.exit(2);
}

let tempRoot = '';
const startedAt = new Date();
const tAll = Date.now();
const commands = [];
let testedSha = '';
let branch = '';
let baselineIsAncestor = null;
let trackedModified = [];
let untracked = [];
let gitError = '';

function sanitize(text) {
  let s = String(text ?? '');
  const pairs = [
    [tempRoot, '<TEMP>'],
    [productRoot, '<PRODUCT>'],
    [outDir, '<OUT>'],
    [scriptDir, '<TOOLING>'],
    [fontDir, '<FONT_DIR>'],
    [pubCache, '<PUB_CACHE>'],
    [flutterBin, '<FLUTTER>'],
    [pluginsRoot, '<PLUGINS_ROOT>'],
    [os.tmpdir(), '<SYS_TMP>'],
  ];
  for (const [from, to] of pairs) {
    if (from && from.length > 1) s = s.split(from).join(to);
  }
  return s;
}

function run(cmd, argv, { cwd = productRoot, env = {}, logAs = '' } = {}) {
  const mergedEnv = { ...process.env, ...env };
  const t0 = Date.now();
  const r = spawnSync(cmd, argv, {
    cwd,
    env: mergedEnv,
    encoding: 'utf8',
    maxBuffer: 96 * 1024 * 1024,
    timeout: timeoutMs,
  });
  const entry = {
    cmd: sanitize([cmd, ...argv].join(' ')),
    cwd: sanitize(cwd),
    status: r.status,
    signal: r.signal ?? null,
    error: r.error ? String(r.error.message || r.error) : null,
    elapsedMs: Date.now() - t0,
  };
  if (logAs) entry.log = logAs;
  commands.push(entry);
  return {
    ...entry,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    combined: (r.stdout ?? '') + (r.stderr ?? ''),
  };
}

function git(...gitArgs) {
  const r = spawnSync('git', gitArgs, { cwd: productRoot, encoding: 'utf8' });
  return { status: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

function detectTools() {
  const info = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    release: os.release(),
    cpuModel: os.cpus()?.[0]?.model ?? 'unknown',
    cpuCount: os.cpus()?.length ?? 0,
    totalMemMiB: Math.round(os.totalmem() / (1024 * 1024)),
    git: git('--version').out,
    java: null,
    androidSdk: Boolean(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT),
    adb: null,
    fontsProvided: Boolean(fontDir),
    pubCacheProvided: Boolean(pubCache),
  };
  const java = spawnSync('java', ['-version'], { encoding: 'utf8' });
  if (java.status === 0) info.java = (java.stderr || java.stdout).split('\n')[0].trim();
  const adb = spawnSync('adb', ['version'], { encoding: 'utf8' });
  if (adb.status === 0) info.adb = (adb.stdout || adb.stderr).split('\n')[0].trim();
  if (!skipFlutter) {
    const fv = spawnSync(flutterBin, ['--version'], { encoding: 'utf8' });
    const text = (fv.stdout || '') + (fv.stderr || '');
    const line = text.split('\n').find((l) => l.trim().startsWith('Flutter '));
    const dart = /Dart\s+\d[\d.]*/.exec(text);
    info.flutter = line ? line.trim() : null;
    info.dart = dart ? dart[0] : null;
    info.flutterCommandOk = fv.status === 0;
  }
  return info;
}

function summarize(values) {
  const s = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  const mid = Math.floor(s.length / 2);
  const median = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  return { n: s.length, min: s[0], median, max: s[s.length - 1], samples: values };
}

function parseRuns(lines) {
  const runs = [];
  for (const line of lines) {
    if (!line.includes('V14RENDER ')) continue;
    const idx = line.indexOf('V14RENDER ');
    const payload = line.slice(idx + 'V14RENDER '.length).trim();
    try {
      runs.push(JSON.parse(payload));
    } catch (error) {
      runs.push({ __parseError: String(error.message || error), raw: payload.slice(0, 400) });
    }
  }
  return runs;
}

function summarizeScenarioRuns(runs) {
  const scenarios = {};
  for (const run of runs) {
    const name = run.scenario;
    if (!name) continue;
    const slot = (scenarios[name] ??= { runs: [], samples: [] });
    slot.runs.push(run);
    slot.samples.push(run);
  }
  const out = {};
  for (const [name, slot] of Object.entries(scenarios)) {
    const metrics = {};
    const observations = {};
    for (const run of slot.runs) {
      for (const [key, value] of Object.entries(run)) {
        if (key === 'scenario' || key === 'run') continue;
        if (typeof value === 'number') (metrics[key] ??= []).push(value);
        else observations[key] = value;
      }
    }
    out[name] = {
      runs: slot.runs.length,
      runIndices: slot.runs.map((r) => r.run),
      metrics: Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, summarize(v)])),
      observations,
    };
  }
  return out;
}

// ---- source / git metadata ----
try {
  const sha = git('rev-parse', 'HEAD');
  if (sha.status !== 0) throw new Error(sha.err || 'git rev-parse failed');
  testedSha = sha.out;
  branch = git('rev-parse', '--abbrev-ref', 'HEAD').out;
  if (baselineSha) {
    const anc = git('merge-base', '--is-ancestor', baselineSha, testedSha);
    baselineIsAncestor = anc.status === 0;
  }
  trackedModified = git('diff', '--name-only').out.split('\n').filter(Boolean);
  untracked = git('ls-files', '--others', '--exclude-standard').out.split('\n').filter(Boolean);
  if (expectSha && testedSha !== expectSha) {
    console.error('tested SHA mismatch: HEAD=' + testedSha + ' expected=' + expectSha);
    process.exit(2);
  }
} catch (error) {
  gitError = String(error?.message || error);
}

const tools = detectTools();
const result = {
  schema: 'v14-render-acceptance/1',
  label: label || null,
  startedAt: startedAt.toISOString(),
  baselineSha,
  testedSha,
  branch,
  baselineIsAncestor,
  gitError: gitError || null,
  sourceTree: {
    trackedModified,
    trackedDirty: trackedModified.length > 0,
    untrackedCount: untracked.length,
    untrackedSample: untracked.slice(0, 40),
  },
  tools,
  options: {
    repeat,
    skipped: [skipFlutter ? 'flutter' : null, skipNode ? 'node' : null, skipBaseline ? 'baseline' : null].filter(Boolean),
    baselineFiles: skipBaseline ? [] : BASELINE_FILES,
    fontDirProvided: Boolean(fontDir),
    pubCacheProvided: Boolean(pubCache),
    pluginsBundlePresent: fs.existsSync(path.join(pluginsRoot, 'mobile.generated.mjs')),
  },
  commands,
  stages: {},
  untested: [],
  status: 'not-run',
};

fs.mkdirSync(outDir, { recursive: true });
// A rerun into the same directory must not leave stale artifacts from an earlier attempt.
for (const file of [
  'summary.json', 'report.md', 'environment.json',
  'flutter-acceptance.log', 'flutter-baseline.log', 'flutter-pub-get.log',
  'flutter-metrics.json', 'flutter-failure.txt',
  'node-market-1000.json', 'node-market-1000.log',
]) {
  fs.rmSync(path.join(outDir, file), { force: true });
}
fs.writeFileSync(path.join(outDir, 'environment.json'), JSON.stringify({ tools, options: result.options }, null, 2) + '\n');

let flutterResult = null;
let nodeResult = null;
let overallError = null;

try {
  // ---- Flutter stage ----
  if (!skipFlutter) {
    const stage = { status: 'running' };
    result.stages.flutter = stage;
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v14-render-accept-'));
    // Mirror the relative layout without copying unrelated test families:
    //   <temp>/dsh-go/app, <temp>/dsh-go/packages, <temp>/packages/mbot_settings
    const appDst = path.join(tempRoot, 'dsh-go', 'app');
    fs.mkdirSync(path.dirname(appDst), { recursive: true });
    fs.cpSync(appSource, appDst, {
      recursive: true,
      filter: (src) => {
        const rel = path.relative(appSource, src);
        if (!rel) return true;
        const parts = rel.split(path.sep);
        if (['.dart_tool', 'build', '.gradle'].includes(parts[0])) return false;
        if (parts.includes('.gradle') || parts.includes('Pods')) return false;
        if (parts[0] === 'test') {
          if (parts.length === 1) return true;
          const name = parts[1];
          return name === 'flutter_test_config.dart' || ['support', 'bots', 'plugin_compat'].includes(name);
        }
        return true;
      },
    });
    fs.cpSync(path.join(productRoot, 'dsh-go', 'packages'), path.join(tempRoot, 'dsh-go', 'packages'), {
      recursive: true,
    });
    const settingsPkg = path.join(productRoot, 'packages', 'mbot_settings');
    if (fs.existsSync(settingsPkg)) {
      fs.cpSync(settingsPkg, path.join(tempRoot, 'packages', 'mbot_settings'), { recursive: true });
    }
    const acceptanceSrc = path.join(scriptDir, 'flutter', 'v14_render_acceptance_test.dart');
    const acceptanceDst = path.join(appDst, 'test', 'bots', 'v14_render_acceptance_test.dart');
    fs.mkdirSync(path.join(appDst, 'test', 'bots'), { recursive: true });
    fs.copyFileSync(acceptanceSrc, acceptanceDst);

    const flutterEnv = {};
    if (fontDir) flutterEnv.DSH_TEST_FONT_DIR = fontDir;
    if (pubCache) flutterEnv.PUB_CACHE = pubCache;

    // pub get (offline first when cache is prepared, then normal)
    let pubLog = '';
    let pubOk = true;
    if (!skipPubGet) {
      const pubArgs = ['pub', 'get'];
      if (pubCache) pubArgs.push('--offline');
      let r = run(flutterBin, pubArgs, { cwd: appDst, env: flutterEnv, logAs: 'flutter-pub-get.log' });
      pubLog += sanitize(r.combined);
      if (r.status !== 0 && pubCache) {
        r = run(flutterBin, ['pub', 'get'], { cwd: appDst, env: flutterEnv, logAs: 'flutter-pub-get.log' });
        pubLog += '\n--- retry online ---\n' + sanitize(r.combined) + '\n';
      }
      pubOk = r.status === 0;
      fs.writeFileSync(path.join(outDir, 'flutter-pub-get.log'), sanitize(pubLog).trimEnd() + '\n');
    }
    stage.pubGet = pubOk ? 'ok' : 'failed';
    if (!pubOk) {
      stage.status = 'failed';
      stage.error = 'flutter pub get failed; see flutter-pub-get.log';
      flutterResult = { status: 'failed', error: stage.error };
    } else {
      // Baseline regression files
      let baseline = { status: 'skipped' };
      if (!skipBaseline) {
        const r = run(
          flutterBin,
          ['test', '--no-pub', '-j', '1', '-r', 'expanded', ...BASELINE_FILES],
          { cwd: appDst, env: flutterEnv, logAs: 'flutter-baseline.log' },
        );
        const log = sanitize(r.combined);
        fs.writeFileSync(path.join(outDir, 'flutter-baseline.log'), log);
        const passedMatch = /\+(\d+)(?: -\d+)?: All tests passed!/.exec(log);
        const failedCount = Number((/\+(\d+) -(\d+): Some tests failed\./.exec(log) ?? [])[2] ?? 0);
        baseline = {
          status: r.status === 0 && /All tests passed!/.test(log) ? 'pass' : 'fail',
          passedTests: passedMatch ? Number(passedMatch[1]) : null,
          failedTests: failedCount,
          exitCode: r.status,
          logFile: 'flutter-baseline.log',
        };
      }
      // Acceptance suite
      const r = run(
        flutterBin,
        [
          'test', '--no-pub', '-j', '1', '-r', 'expanded',
          '--dart-define=V14_REPEAT=' + repeat,
          'test/bots/v14_render_acceptance_test.dart',
        ],
        { cwd: appDst, env: flutterEnv, logAs: 'flutter-acceptance.log' },
      );
      const log = sanitize(r.combined);
      fs.writeFileSync(path.join(outDir, 'flutter-acceptance.log'), log);
      const runs = parseRuns(log.split('\n'));
      const scenarios = summarizeScenarioRuns(runs);
      const allPassedText = /All tests passed!/.test(log);
      const missing = EXPECTED_SCENARIOS.filter((name) => (scenarios[name]?.runs ?? 0) !== expectedRuns(name));
      const parseErrors = runs.filter((x) => x.__parseError);
      const acceptanceOk = r.status === 0 && allPassedText && missing.length === 0 && parseErrors.length === 0;
      const metrics = {
        repeat,
        expectedScenarios: EXPECTED_SCENARIOS,
        status: acceptanceOk ? 'pass' : 'fail',
        exitCode: r.status,
        allPassedText,
        missingOrShortScenarios: missing,
        parseErrors,
        scenarios,
        rawRuns: runs,
      };
      fs.writeFileSync(path.join(outDir, 'flutter-metrics.json'), JSON.stringify(metrics, null, 2) + '\n');
      if (!acceptanceOk) {
        const details = log
          .split('\n')
          .filter((l) => /EXCEPTION CAUGHT|TestFailure|Expected:|Actual:|Some tests failed|\[E\]|line \d+/.test(l))
          .slice(0, 120)
          .join('\n');
        fs.writeFileSync(path.join(outDir, 'flutter-failure.txt'), details + '\n');
      }
      flutterResult = {
        status: acceptanceOk && baseline.status !== 'fail' ? 'pass' : 'fail',
        baseline,
        acceptance: {
          status: acceptanceOk ? 'pass' : 'fail',
          exitCode: r.status,
          logFile: 'flutter-acceptance.log',
          metricsFile: 'flutter-metrics.json',
          scenarioNames: Object.keys(scenarios),
          missingOrShortScenarios: missing,
        },
      };
      stage.status = flutterResult.status;
      stage.baseline = baseline;
      stage.acceptance = flutterResult.acceptance;
    }
  } else {
    result.stages.flutter = { status: 'skipped' };
  }

  // ---- Node plugin-market stage ----
  if (!skipNode) {
    const probe = path.join(scriptDir, 'node', 'market-1000-skills.mjs');
    const nodeOut = path.join(outDir, 'node-market-1000.json');
    const r = run(
      process.execPath,
      [probe, '--plugins-root', pluginsRoot, '--out', nodeOut],
      { cwd: scriptDir, logAs: 'node-market-1000.log' },
    );
    const log = sanitize(r.combined);
    fs.writeFileSync(path.join(outDir, 'node-market-1000.log'), log);
    let metrics = null;
    const line = log.split('\n').reverse().find((l) => l.startsWith('V14NODE '));
    if (line) {
      try {
        metrics = JSON.parse(line.slice('V14NODE '.length));
      } catch {}
    }
    const ok = r.status === 0 && metrics?.pass === true;
    nodeResult = {
      status: ok ? 'pass' : 'fail',
      exitCode: r.status,
      logFile: 'node-market-1000.log',
      metricsFile: fs.existsSync(nodeOut) ? 'node-market-1000.json' : null,
      metrics,
    };
    result.stages.node = nodeResult;
  } else {
    result.stages.node = { status: 'skipped' };
  }
} catch (error) {
  overallError = String(error?.stack || error?.message || error);
  result.error = overallError;
} finally {
  if (tempRoot && !keepTemp) {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {}
  }
}

// ---- status and summary ----
const selected = [];
if (!skipFlutter) selected.push('flutter');
if (!skipNode) selected.push('node');
const allSelectedPass =
  !overallError &&
  selected.every((stage) => result.stages[stage]?.status === 'pass');
const anyFailed = selected.some((stage) => result.stages[stage]?.status === 'fail') || Boolean(overallError);
result.status = anyFailed ? 'failed' : allSelectedPass ? (selected.length < 2 ? 'partial' : 'pass') : 'failed';
result.finishedAt = new Date().toISOString();
result.durationMs = Date.now() - tAll;
result.untested = [
  'Android APK build and Gradle/Kotlin/JVM tests: Java/Android SDK not available in this sandbox',
  'Android emulator/device: native WebView, permission dialogs, browser lease, notifications not exercised',
  'Real-device frame timing, input latency, power and system wakeups: host widget-test counters are not device measurements',
  'Signed release APK, upstream pins, production CI and dependency locks are out of scope and unchanged',
  ...(tools.java ? [] : ['Kotlin/JVM suite blocked: no java binary']),
  ...(tools.androidSdk || tools.adb ? [] : ['Android device checks blocked: no Android SDK/adb']),
];
fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(result, null, 2) + '\n');

// Compact human-readable summary produced from measured values.
function fmt(summary, digits = 2) {
  if (!summary) return '-';
  const f = (n) => (Number.isInteger(n) ? String(n) : Number(n).toFixed(digits));
  return 'median ' + f(summary.median) + ' [' + f(summary.min) + '–' + f(summary.max) + ']';
}
let md = '# V14 render acceptance run\n\n';
md += '- Status: **' + result.status + '**\n';
md += '- Baseline SHA: `' + baselineSha + '`\n';
md += '- Tested SHA: `' + testedSha + '` (' + (branch || 'detached') + ')\n';
md += '- Duration: ' + (result.durationMs / 1000).toFixed(1) + ' s\n';
md += '- Node: ' + tools.node + '; Flutter: ' + (tools.flutter ?? 'not run') + '; Dart: ' + (tools.dart ?? 'n/a') + '\n';
md += '- Repeat: ' + repeat + ' (after one discarded warm-up per scenario)\n';
md += '- Host metrics only; not Android FPS, battery or wakeups.\n\n';
if (result.stages.flutter?.status === 'pass' || result.stages.flutter?.status === 'fail') {
  md += '## Flutter acceptance\n\n';
  md += '- Suite: ' + result.stages.flutter.acceptance.status + ' (' + (result.stages.flutter.acceptance.logFile ?? '') + ')\n';
  md += '- Baseline regression: ' + result.stages.flutter.baseline?.status + ' (tests: ' + (result.stages.flutter.baseline?.passedTests ?? '-') + ')\n\n';
  md += '| Scenario | runs | host ms | sim ms | builds | paints | key counts |\n|---|---:|---:|---:|---:|---:|---|\n';
  const fm = JSON.parse(fs.readFileSync(path.join(outDir, 'flutter-metrics.json'), 'utf8'));
  for (const [name, sc] of Object.entries(fm.scenarios)) {
    const m = sc.metrics ?? {};
    const key = Object.entries(sc.observations ?? {})
      .filter(([k, v]) => typeof v !== 'object' || v === null)
      .slice(0, 4)
      .map(([k, v]) => k + '=' + v)
      .join(', ');
    md += '| ' + name + ' | ' + sc.runs + ' | ' + fmt(m.hostMs) + ' | ' + fmt(m.simMs, 0) + ' | ' + fmt(m.builds, 0) + ' | ' + fmt(m.paints, 0) + ' | ' + key + ' |\n';
  }
  md += '\n';
}
if (result.stages.node?.status === 'pass' || result.stages.node?.status === 'fail') {
  const n = result.stages.node.metrics;
  md += '## Plugin market 1000-skill probe\n\n';
  md += '- Status: ' + result.stages.node.status + '\n';
  if (n) {
    md += '- Fixture: ' + n.fixture.packages + ' packages × ' + n.fixture.skillsPerPackage + ' skills = ' + n.fixture.pluginSkills + ' plugin skills + ' + n.fixture.builtinSkills + ' builtin; ' + n.fixture.marketPages + ' market pages × ' + n.fixture.marketPageSize + ' = ' + n.fixture.marketEntries + ' entries\n';
    md += '- Clean reopen index hits: ' + n.cleanReopen?.indexHitPlugins + '/' + n.fixture.packages + ' packages, ' + n.cleanReopen?.indexHitSkills + ' skills, deflate=' + n.cleanReopen?.deflateRawSync + ', list inflate=' + n.cleanReopen?.inflateRawSyncOnList + ', view inflate=' + n.cleanReopen?.inflateRawSyncOnView + '/' + n.cleanReopen?.viewedSkills + '\n';
    md += '- Invalid index rows: hits ' + n.indexInvalidation?.indexHitPlugins + ', misses/repaired ' + n.indexInvalidation?.indexMissPlugins + ', recompressedSkills=' + n.indexInvalidation?.recompressedSkills + '\n';
    md += '- Damaged source: broken=' + n.sourceBroken?.brokenPlugins + ', hiddenSkills=' + n.sourceBroken?.hiddenSkills + ', visibleLocal=' + n.sourceBroken?.visibleLocalSkills + '\n';
    md += '- Market cache: pagesHit=' + n.marketCache?.pagesHit + ', entriesHit=' + n.marketCache?.entriesHit + ', staleMiss=' + n.marketCache?.staleMiss + ', malformedMiss=' + n.marketCache?.malformedMiss + ', headRefreshEvicted=' + n.marketCache?.headRefreshEvictedOldCursor + '\n';
  }
  md += '\n';
}
md += '## Rerun\n\n';
md += '```bash\nnode ' + sanitize(path.join(scriptDir, 'run-acceptance.mjs')) + ' --product-root <product-root> --out <out-dir> --repeat ' + repeat + ' --flutter <flutter-bin> --font-dir <font-dir> --pub-cache <pub-cache> --plugins-root <built-bunny-plugins>\n```\n\n';
md += '## Untested / limitations\n\n';
for (const item of result.untested) md += '- ' + item + '\n';
fs.writeFileSync(path.join(outDir, 'report.md'), md);

const brief = {
  status: result.status,
  baselineSha,
  testedSha,
  durationMs: result.durationMs,
  flutter: result.stages.flutter?.status,
  node: result.stages.node?.status,
  out: path.relative(process.cwd(), outDir) || outDir,
};
console.log('V14ACC ' + JSON.stringify(brief));
process.exit(result.status === 'pass' ? 0 : result.status === 'partial' ? 3 : 1);
