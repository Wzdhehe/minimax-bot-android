#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// One-command entry for independent V20 overlay QA (host only, synthetic data).
// Controls must pass; baseline red tests are expected to fail and confirm defects.
import {spawnSync} from 'node:child_process';
import {existsSync, linkSync, mkdirSync, readFileSync, rmdirSync, symlinkSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../../..');
const arg = (name, fallback = null) => {
  const p = '--' + name + '=';
  const hit = process.argv.find((a) => a.startsWith(p));
  return hit ? hit.slice(p.length) : fallback;
};
const evidenceDir = resolve(REPO, arg('evidence-dir', 'docs/research/v20-overlay/evidence'));
mkdirSync(evidenceDir, {recursive: true});
const results = [];
const env = {...process.env};
const win = process.platform === 'win32';
const flutter = env.FLUTTER_BIN || (win ? 'D:\\toolchains\\flutter\\bin\\flutter.bat' : 'flutter');
const fontDir = env.DSH_TEST_FONT_DIR || (win ? 'D:\\toolchains\\test-fonts' : '/usr/share/fonts/noto-cjk');
env.DSH_TEST_FONT_DIR = fontDir;
const kotlinc = env.KOTLINC || (win ? 'D:\\toolchains\\kotlinc\\bin\\kotlinc.bat' : 'kotlinc');
const androidJar = env.ANDROID_JAR || (win
  ? 'D:\\android-sdk\\platforms\\android-35\\android.jar'
  : '/opt/android/platforms/android-35/android.jar');
const nodeModulesTarget = env.MBOT_NODE_MODULES || (win
  ? 'D:\\mbotapp\\dsh-go\\tooling\\mobile-runtime-bundle\\node_modules'
  : '');
const productNodeModules = join(REPO, 'dsh-go/tooling/mobile-runtime-bundle/node_modules');
let linkedDeps = null;

function run(command, args, options = {}) {
  const started = performance.now();
  // Windows .bat launchers (flutter.bat/kotlinc.bat) run through cmd.exe call;
  // ordinary executables (node/java with spaces in path) are spawned directly.
  let spawnCommand = command;
  let spawnArgs = args;
  if (win && /\.(bat|cmd)$/i.test(command)) {
    spawnCommand = env.ComSpec || 'cmd.exe';
    spawnArgs = ['/d', '/s', '/c', 'call', command, ...args];
  }
  const r = spawnSync(spawnCommand, spawnArgs, {
    cwd: options.cwd ?? REPO,
    env,
    encoding: 'utf8',
    timeout: options.timeout ?? 600000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    command: [command, ...args].join(' '),
    cwd: options.cwd ?? REPO,
    exitCode: r.status,
    signal: r.signal ?? null,
    durationMs: Math.round(performance.now() - started),
    output: ((r.stdout ?? '') + (r.stderr ?? '')).slice(-60000),
    error: r.error ? String(r.error.message ?? r.error) : null,
  };
}
function record(name, kind, expected, r, extra = {}) {
  const expectedPass = expected === 'pass';
  const actualPass = r.exitCode === 0;
  const spawned = r.exitCode !== null && !r.error;
  const redTokens = (extra.expectedRed ?? []).filter((token) => !r.output.includes(token));
  const redMatched = expectedPass || extra.expectedRed === undefined || redTokens.length === 0;
  const status = expectedPass
    ? (actualPass ? 'PASS' : 'FAIL')
    : (!spawned ? 'FAIL' : actualPass ? 'RED_NOT_REPRODUCED' : redMatched ? 'RED_CONFIRMED' : 'RED_WRONG_FAILURE');
  const item = {name, kind, expected, status, ...extra, ...r, ...(redTokens.length ? {missingRedTokens: redTokens} : {})};
  results.push(item);
  console.log((status === 'PASS' || status === 'RED_CONFIRMED' ? 'OK   ' : 'BAD  ') + status.padEnd(18) + name + ' (exit ' + r.exitCode + ', ' + r.durationMs + ' ms)');
  return item;
}
function ensureNodeDeps() {
  if (existsSync(join(productNodeModules, 're2js/build/index.js'))) return;
  if (!nodeModulesTarget || !existsSync(join(nodeModulesTarget, 're2js/build/index.js'))) return;
  try {
    mkdirSync(dirname(productNodeModules), {recursive: true});
    if (win) symlinkSync(nodeModulesTarget, productNodeModules, 'junction');
    else symlinkSync(nodeModulesTarget, productNodeModules, 'dir');
    linkedDeps = productNodeModules;
  } catch (error) {
    console.error('could not link shared node_modules: ' + error.message);
  }
}
function cleanupNodeDeps() {
  if (!linkedDeps) return;
  try {
    rmdirSync(linkedDeps);
  } catch {}
}

try {
  ensureNodeDeps();

  // 1. Static contract audit.
  const staticOut = join(evidenceDir, 'static-contract.json');
  const staticRun = run(process.execPath, [join(HERE, 'static/check-android-contract.mjs'), '--json-out=' + staticOut]);
  record('static Android contract audit', 'static', 'pass', staticRun, {artifact: staticOut});

  // 2. Node controls + reds.
  const nodeControls = ['node/control-idle-fresh.test.mjs', 'node/control-pause-safety.test.mjs', 'node/control-target-mismatch.test.mjs'];
  for (const file of nodeControls) {
    record('node ' + file, 'control', 'pass', run(process.execPath, ['--test', join(HERE, file)]));
  }
  record('node red idle-return tests', 'red', 'fail', run(process.execPath, ['--test', join(HERE, 'node/red-idle-return.test.mjs')]),
    {expectedRed: ['idle return after completed task replays stale goal', 'idle allowed-app switch after completed task invents a stale observation offer']});

  // 3. Kotlin product-logic harnesses.
  if (existsSync(kotlinc) && existsSync(androidJar)) {
    const prod = join(REPO, 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app');
    const k = join(HERE, 'kotlin');
    const outBase = env.V20_KOTLIN_OUT || (win ? 'D:\\temp\\v20-overlay-kotlin-run' : join(tmpdir(), 'v20-overlay-kotlin-run'));
    mkdirSync(outBase, {recursive: true});
    const skyOut = join(outBase, 'sky');
    const duplexOut = join(outBase, 'duplex');
    mkdirSync(skyOut, {recursive: true});
    mkdirSync(duplexOut, {recursive: true});
    const skyCompile = run(kotlinc, [
      '-jvm-target', '17', '-cp', androidJar,
      join(prod, 'bot/SkyState.kt'), join(prod, 'bot/SkyPresentation.kt'), join(prod, 'bot/PhoneSafety.kt'),
      join(prod, 'phone/a11y/ProtectedPages.kt'), join(prod, 'phone/a11y/UiTree.kt'),
      join(k, 'SkyLogicCheck.kt'), '-d', skyOut,
    ]);
    if (skyCompile.exitCode === 0) {
      const javaBin = env.JAVA_BIN || (win ? 'java' : 'java');
      record('kotlin SkyLogicCheck (648 geometry + presentation/swipe/fence/captions/safety)',
        'control', 'pass',
        run(javaBin, ['-cp', [skyOut, join(dirname(kotlinc), '../lib/kotlin-stdlib.jar'), androidJar].join(win ? ';' : ':'),
          'io.github.ccch1mneyyy.dsh_app.bot.SkyLogicCheckKt']),
        {compile: skyCompile});
    } else record('kotlin SkyLogicCheck compile', 'control', 'pass', skyCompile);

    const duplexCompile = run(kotlinc, [
      '-jvm-target', '17',
      join(prod, 'bot/DuplexState.kt'), join(k, 'stubs/org/json/JSONObject.kt'),
      join(k, 'stubs/io/github/ccch1mneyyy/dsh_app/accounts/Vault.kt'),
      join(k, 'DuplexLogicCheck.kt'), '-d', duplexOut,
    ]);
    if (duplexCompile.exitCode === 0) {
      const javaBin = env.JAVA_BIN || 'java';
      record('kotlin DuplexLogicCheck (controls/mute/speaker/captions)',
        'control', 'pass',
        run(javaBin, ['-cp', [duplexOut, join(dirname(kotlinc), '../lib/kotlin-stdlib.jar')].join(win ? ';' : ':'),
          'io.github.ccch1mneyyy.dsh_app.bot.DuplexLogicCheckKt']),
        {compile: duplexCompile});
    } else record('kotlin DuplexLogicCheck compile', 'control', 'pass', duplexCompile);
  } else {
    results.push({name: 'kotlin harnesses', kind: 'control', status: 'SKIPPED_TOOLCHAIN',
      detail: 'kotlinc or android.jar not found; pass KOTLINC/ANDROID_JAR'});
    console.log('SKIP kotlin harnesses (toolchain missing)');
  }

  // 4. Flutter tests.
  const appDir = join(REPO, 'dsh-go/app');
  const ft = (paths) => run(flutter, ['test', '--no-pub', '-r', 'expanded', '--concurrency=1', ...paths],
    {cwd: appDir, timeout: 600000});
  const rel = join('..', 'tooling', 'bunny-reliability', 'v20-overlay', 'flutter');
  record('flutter required bunny_v20_navigation_test.dart', 'control', 'pass',
    ft(['test/bots/bunny_v20_navigation_test.dart']));
  const existingSuites = ['overlay', 'phone', 'duplex', 'skydive', 'skydive_scope', 'v20_navigation']
    .map((name) => 'test/bots/bunny_' + name + '_test.dart');
  record('flutter existing V20 suites (6 files, Preview wiring)', 'control', 'pass',
    run(flutter, ['test', '--no-pub', '-r', 'expanded', '--concurrency=1',
      '--dart-define=BUNNY_PREVIEW=true', '--dart-define=V10_WIRING=true', ...existingSuites],
    {cwd: appDir, timeout: 600000}));
  record('flutter V20 controls (restore + UI contracts)', 'control', 'pass',
    ft([join(rel, 'control_restore_test.dart'), join(rel, 'contract_ui_test.dart')]));
  record('flutter red input-switch test', 'red', 'fail',
    ft([join(rel, 'red_input_switch_test.dart')]),
    {expectedRed: ['submit after switching app while editing loses the session and draft']});
  record('flutter red resume-close test', 'red', 'fail',
    ft([join(rel, 'red_resume_close_test.dart')]),
    {expectedRed: ['rejected resume closes the overlay and drops draft/model state']});

  const summary = {
    baseline: '4b134ef767213cacb4653da50a7cc73b0f93538f',
    branch: 'qa/v20-overlay',
    environment: {
      platform: process.platform,
      node: process.version,
      flutter,
      dshTestFontDir: fontDir,
      kotlinc,
      androidJar,
    },
    note: 'Host-only synthetic verification. No Android device, real account, key, screenshot or paid model.',
    counts: {
      pass: results.filter((r) => r.status === 'PASS').length,
      redConfirmed: results.filter((r) => r.status === 'RED_CONFIRMED').length,
      bad: results.filter((r) => !['PASS', 'RED_CONFIRMED', 'SKIPPED_TOOLCHAIN'].includes(r.status)).length,
      skippedToolchain: results.filter((r) => r.status === 'SKIPPED_TOOLCHAIN').length,
    },
    results,
  };
  const outPath = join(evidenceDir, 'run-all.json');
  writeFileSync(outPath, JSON.stringify(summary, null, 2) + '\n');
  console.log('summary: pass=' + summary.counts.pass + ' redConfirmed=' + summary.counts.redConfirmed +
    ' bad=' + summary.counts.bad + ' skipped=' + summary.counts.skippedToolchain);
  console.log('evidence: ' + outPath);
  process.exitCode = summary.counts.bad === 0 ? 0 : 1;
} finally {
  cleanupNodeDeps();
}
