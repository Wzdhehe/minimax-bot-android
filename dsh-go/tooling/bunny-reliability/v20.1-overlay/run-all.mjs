#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// One-command independent V20.1 overlay QA entry (host only, synthetic data).
// Controls are expected to pass; static residual findings are reported, not hidden.
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, rmdirSync, symlinkSync, writeFileSync} from 'node:fs';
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
const evidenceDir = resolve(REPO, arg('evidence-dir', 'docs/research/v20.1-overlay/evidence'));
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
function record(name, kind, r, extra = {}) {
  const status = !(r.error) && r.exitCode === 0 ? 'PASS' : 'FAIL';
  const item = {name, kind, status, ...extra, ...r};
  results.push(item);
  console.log((status === 'PASS' ? 'OK   ' : 'BAD  ') + status.padEnd(5) + name + ' (exit ' + r.exitCode + ', ' + r.durationMs + ' ms)');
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

  // 1. Static contract audit (checks + residual findings).
  const staticOut = join(evidenceDir, 'static-contract.json');
  const staticRun = run(process.execPath, [join(HERE, 'static/check-android-contract.mjs'), '--json-out=' + staticOut]);
  const staticItem = record('static V20.1 Android contract audit', 'static', staticRun, {artifact: staticOut});
  if (existsSync(staticOut)) {
    const parsed = JSON.parse(readFileSync(staticOut, 'utf8'));
    staticItem.counts = parsed.counts;
    staticItem.findings = parsed.findings?.map((f) => ({id: f.id, severity: f.severity, title: f.title}));
  }

  // 2. Node protocol-2 / overlay state checks against the real product module.
  record('node V20.1 skydive state tests (8 cases)', 'host-real-node', run(
    process.execPath, ['--test', join(HERE, 'node/test-v201-skydive.mjs')],
  ));

  // 3. Kotlin product-logic harnesses.
  if (existsSync(kotlinc) && existsSync(androidJar)) {
    const prod = join(REPO, 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app');
    const k = join(HERE, 'kotlin');
    const outBase = env.V20_KOTLIN_OUT || (win ? 'D:\\temp\\v20.1-overlay-kotlin-run' : join(tmpdir(), 'v20.1-overlay-kotlin-run'));
    mkdirSync(outBase, {recursive: true});
    const skyOut = join(outBase, 'sky');
    const duplexOut = join(outBase, 'duplex');
    mkdirSync(skyOut, {recursive: true});
    mkdirSync(duplexOut, {recursive: true});
    const stdlib = join(dirname(kotlinc), '../lib/kotlin-stdlib.jar');
    const cp = win ? ';' : ':';
    const javaBin = env.JAVA_BIN || 'java';

    const skyCompile = run(kotlinc, [
      '-jvm-target', '17', '-cp', androidJar,
      join(prod, 'bot/SkyState.kt'), join(prod, 'bot/SkyPresentation.kt'), join(prod, 'bot/PhoneSafety.kt'),
      join(prod, 'phone/a11y/ProtectedPages.kt'), join(prod, 'phone/a11y/UiTree.kt'),
      join(k, 'SkyV201Check.kt'), '-d', skyOut,
    ]);
    if (skyCompile.exitCode === 0) {
      record('kotlin SkyV201Check (draft/presentation/geometry/swipe/fence/captions/safety)', 'jvm-product-logic',
        run(javaBin, ['-cp', [skyOut, stdlib, androidJar].join(cp), 'io.github.ccch1mneyyy.dsh_app.bot.SkyV201CheckKt']),
        {compile: skyCompile});
    } else record('kotlin SkyV201Check compile', 'jvm-product-logic', skyCompile);

    const duplexCompile = run(kotlinc, [
      '-jvm-target', '17', '-cp', androidJar,
      join(prod, 'bot/DuplexState.kt'), join(prod, 'bot/SkyState.kt'),
      join(k, 'stubs/org/json/JSONObject.kt'),
      join(k, 'stubs/io/github/ccch1mneyyy/dsh_app/accounts/Vault.kt'),
      join(k, 'DuplexV201Check.kt'), '-d', duplexOut,
    ]);
    if (duplexCompile.exitCode === 0) {
      record('kotlin DuplexV201Check (controls/mute/speaker/phases/captions/late action)', 'jvm-product-logic',
        run(javaBin, ['-cp', [duplexOut, stdlib, androidJar].join(cp), 'io.github.ccch1mneyyy.dsh_app.bot.DuplexV201CheckKt']),
        {compile: duplexCompile});
    } else record('kotlin DuplexV201Check compile', 'jvm-product-logic', duplexCompile);
  } else {
    results.push({name: 'kotlin V20.1 harnesses', kind: 'jvm-product-logic', status: 'SKIPPED_TOOLCHAIN',
      detail: 'kotlinc or android.jar not found; pass KOTLINC/ANDROID_JAR'});
    console.log('SKIP kotlin harnesses (toolchain missing)');
  }

  // 4. Flutter tests: required navigation, existing V20 suites, and V20.1 new checks.
  const appDir = join(REPO, 'dsh-go/app');
  const ft = (paths) => run(flutter, ['test', '--no-pub', '-r', 'expanded', '--concurrency=1', ...paths],
    {cwd: appDir, timeout: 600000});
  record('flutter required bunny_v20_navigation_test.dart', 'flutter-host',
    ft(['test/bots/bunny_v20_navigation_test.dart']));
  const existingSuites = ['overlay', 'phone', 'duplex', 'skydive', 'skydive_scope', 'v20_navigation']
    .map((name) => 'test/bots/bunny_' + name + '_test.dart');
  record('flutter existing V20 suites (6 files, Preview wiring)', 'flutter-host',
    run(flutter, ['test', '--no-pub', '-r', 'expanded', '--concurrency=1',
      '--dart-define=BUNNY_PREVIEW=true', '--dart-define=V10_WIRING=true', ...existingSuites],
    {cwd: appDir, timeout: 600000}));
  const rel = join('..', 'tooling', 'bunny-reliability', 'v20.1-overlay', 'flutter');
  record('flutter V20.1 controller protocol-2 + receipts + no-revive', 'flutter-fixture',
    ft([join(rel, 'v201_controller_test.dart')]));
  record('flutter V20.1 duplex emergency stop/resume agent', 'flutter-fixture',
    ft([join(rel, 'v201_duplex_test.dart')]));
  record('flutter V20.1 localized UI contracts (en/zh)', 'flutter-widget-fixture',
    ft([join(rel, 'v201_ui_test.dart')]));

  const summary = {
    baseline: 'f41959fea4b49da24f984f4b218720ab4ebe4d05',
    branch: 'qa/v20.1-overlay',
    oldQaReference: {
      branch: 'qa/v20-overlay',
      sha: '6f9b3627d316f30e1910d51c400d32429d539ed6',
      note: 'Old QA suite rerun verbatim on this baseline in a disposable worktree; see old-qa-run-all.json.',
    },
    environment: {
      platform: process.platform,
      node: process.version,
      flutter,
      dshTestFontDir: fontDir,
      kotlinc,
      androidJar,
    },
    note: 'Host-only synthetic verification. No Android device/emulator/APK build, real account, key, screenshot or paid service.',
    counts: {
      pass: results.filter((r) => r.status === 'PASS').length,
      fail: results.filter((r) => r.status === 'FAIL').length,
      skippedToolchain: results.filter((r) => r.status === 'SKIPPED_TOOLCHAIN').length,
    },
    results,
  };
  const outPath = join(evidenceDir, 'run-all.json');
  writeFileSync(outPath, JSON.stringify(summary, null, 2) + '\n');
  console.log('summary: pass=' + summary.counts.pass + ' fail=' + summary.counts.fail + ' skipped=' + summary.counts.skippedToolchain);
  console.log('evidence: ' + outPath);
  process.exitCode = summary.counts.fail === 0 ? 0 : 1;
} finally {
  cleanupNodeDeps();
}
