#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V18 overlay independent verification runner. Host-only evidence: it never
// claims device frame rate, battery or real IME/accessibility behavior.
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_DEFAULT = path.resolve(HERE, '../../../..');
const PIN = '91fef8a8e35021db9bb08387a194e138ce28e85d';
const ALLOWED = ['docs/research/v18-overlay/', 'dsh-go/tooling/bunny-reliability/v18-overlay/'];

function usage() {
  console.log(`Usage: node run.mjs [options]

Options:
  --repo <dir>          repository root (default: ${REPO_DEFAULT})
  --work <dir>          disposable work directory (default: os.tmpdir()/v18-overlay-run)
  --out <dir>           sanitized log directory (default: <work>/logs)
  --only <list>         comma list of flutter,node,kotlin (default: all)
  --node-modules <dir>  reuse an existing mobile-runtime-bundle/node_modules
                        (or env V18_NODE_MODULES)
  --kotlin-libs <dir>   directory with the host JVM harness jars
                        (or env V18_KOTLIN_LIBS)
  --flutter <path>      flutter executable (or env FLUTTER / PATH)
  --flutter-jar <path>  Flutter engine flutter.jar (or env V18_FLUTTER_JAR)
  --java <path>         java executable (default: JAVA_HOME/bin/java or java)
  --no-pin-check        warn instead of refusing a non-pinned checkout
  --long-timeout-ms <n> override the suite command timeout (test controls)
  --help                show this help

The runner copies sources into <work>; it never edits the product tree.
Exit: 0 all suites passed, 1 a test failed, 2 baseline/prerequisite blocked.`);
}

function parseArgs(argv) {
  const args = {only: ['flutter', 'node', 'kotlin'], timeout: 900000};
  const one = (key, value) => {
    if (!value || value.startsWith('--')) throw new Error('missing value for ' + key);
    return value;
  };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline;
    if (a.includes('=')) {
      const at = a.indexOf('=');
      inline = a.slice(at + 1);
      a = a.slice(0, at);
    }
    const val = () => inline !== undefined ? inline : one(a, argv[++i]);
    switch (a) {
      case '--help': case '-h': args.help = true; break;
      case '--repo': args.repo = val(); break;
      case '--work': args.work = val(); break;
      case '--out': args.out = val(); break;
      case '--only': args.only = val().split(',').map(s => s.trim()).filter(Boolean); break;
      case '--node-modules': args.nodeModules = val(); break;
      case '--kotlin-libs': args.kotlinLibs = val(); break;
      case '--flutter': args.flutter = val(); break;
      case '--flutter-jar': args.flutterJar = val(); break;
      case '--java': args.java = val(); break;
      case '--no-pin-check': args.noPinCheck = true; break;
      case '--long-timeout-ms': args.timeout = Number(val()); break;
      default: throw new Error('unknown option: ' + a);
    }
  }
  for (const k of args.only) {
    if (!['flutter', 'node', 'kotlin'].includes(k)) throw new Error('unknown --only value: ' + k);
  }
  return args;
}

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(String(error.message || error));
  usage();
  process.exit(2);
}
if (args.help) {
  usage();
  process.exit(0);
}

const repo = path.resolve(args.repo || REPO_DEFAULT);
const workRoot = path.resolve(args.work || path.join(os.tmpdir(), 'v18-overlay-run'));
const outDir = path.resolve(args.out || path.join(workRoot, 'logs'));
fs.mkdirSync(outDir, {recursive: true});

const scrubRoots = [];
function addScrub(value, token) {
  if (!value) return;
  const p = path.resolve(value);
  if (p.length > 3) scrubRoots.push([p, token]);
}
addScrub(repo, '<repo>');
addScrub(workRoot, '<work>');
if (process.env.HOME) addScrub(process.env.HOME, '<home>');
// Longest first so nested paths get the most specific token.
function scrub(text) {
  let out = String(text ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  const sorted = [...scrubRoots].sort((a, b) => b[0].length - a[0].length);
  for (const [from, token] of sorted) out = out.split(from).join(token);
  out = out.replace(/\/run\/csi\/mount-root\/nas\/[^\s/]+/g, '<hostroot>');
  out = out.replace(/\/workspace\/([^\s:'"(),]+)/g, '<workspace>/$1');
  out = out.replace(/\/workspace(?=[\s:'"(),]|$)/g, '<workspace>');
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '<email>');
  return out;
}
function writeLog(name, text) {
  const file = path.join(outDir, name.endsWith('.log') ? name : name + '.log');
  fs.writeFileSync(file, scrub(text));
  return path.basename(file);
}

const results = [];
function addResult(suite, name, status, exit, log, note) {
  const entry = {suite, name, status, exit, log, note};
  results.push(entry);
  console.log(`[${status.toUpperCase()}] ${suite} ${name}${exit === null || exit === undefined ? '' : ' exit=' + exit}${note ? ' — ' + note : ''}`);
  return entry;
}
function relLabel(p) {
  if (!p) return '';
  const abs = path.resolve(p);
  return abs.startsWith(workRoot) ? '<work>' + abs.slice(workRoot.length) : abs;
}
function runLogged(suite, name, cmd, argv, opts = {}) {
  const started = new Date().toISOString();
  const res = spawnSync(cmd, argv, {
    cwd: opts.cwd,
    env: {...process.env, ...(opts.env || {})},
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: opts.timeout || args.timeout,
  });
  const stdout = res.stdout || '';
  const stderr = res.stderr || '';
  let body = stdout;
  if (stderr) body += (body && !body.endsWith('\n') ? '\n' : '') + '--- stderr ---\n' + stderr;
  if (res.error) body += '\n--- spawn error ---\n' + String(res.error.message || res.error) + '\n';
  const code = typeof res.status === 'number' ? res.status : null;
  const timedOut = res.error && res.error.code === 'ETIMEDOUT';
  const header = [
    '# suite: ' + suite + ' ' + name,
    '# cmd: ' + [cmd, ...argv].join(' '),
    '# cwd: ' + relLabel(opts.cwd),
    '# started: ' + started,
    '# exit: ' + (code === null ? (res.error ? 'spawn-error' : 'signal') : code),
    '',
  ].join('\n');
  const log = writeLog(suite + '-' + name + '.log', header + body);
  return {code, timedOut, error: res.error, log};
}

function isAllowedPath(p) {
  return ALLOWED.some(prefix => p === prefix.replace(/\/$/, '') || p.startsWith(prefix));
}
function git(argv) {
  const res = spawnSync('git', ['-C', repo, ...argv], {encoding: 'utf8', maxBuffer: 16 * 1024 * 1024});
  if (res.status !== 0) {
    const error = new Error((res.stderr || res.stdout || 'git failed').trim());
    error.status = res.status;
    throw error;
  }
  return res.stdout || '';
}
function pinCheck() {
  const lines = ['# V18 pin and boundary check', 'expected_pin=' + PIN, 'repo=' + repo];
  let ok = true;
  let head = '', branch = '';
  try {
    head = git(['rev-parse', 'HEAD']).trim();
    branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    lines.push('head=' + head, 'branch=' + branch);
    try { git(['cat-file', '-e', PIN + '^{commit}']); lines.push('pin_object=present'); }
    catch { lines.push('pin_object=MISSING'); ok = false; }
    try { git(['merge-base', '--is-ancestor', PIN, 'HEAD']); lines.push('pin_is_ancestor=yes'); }
    catch { lines.push('pin_is_ancestor=no'); ok = false; }
    const committed = git(['diff', '--name-only', PIN, 'HEAD']).split('\n').filter(Boolean);
    const outsideCommitted = committed.filter(p => !isAllowedPath(p));
    lines.push('committed_paths=' + JSON.stringify(committed));
    lines.push('outside_committed=' + JSON.stringify(outsideCommitted));
    if (outsideCommitted.length) ok = false;
    const working = git(['diff', '--name-only', PIN, '--']).split('\n').filter(Boolean);
    const outsideWorking = working.filter(p => !isAllowedPath(p));
    lines.push('tracked_worktree_changes_vs_pin=' + JSON.stringify(working));
    lines.push('outside_worktree=' + JSON.stringify(outsideWorking));
    if (outsideWorking.length) ok = false;
    const status = git(['status', '--porcelain=v1']).split('\n').filter(Boolean);
    const statusPaths = [];
    for (const row of status) {
      const body = row.slice(3);
      const parts = body.includes(' -> ') ? body.split(' -> ') : [body];
      for (const part of parts) statusPaths.push(part.replace(/^"|"$/g, ''));
    }
    const outsideStatus = statusPaths.filter(p => !isAllowedPath(p));
    lines.push('status_paths=' + JSON.stringify(statusPaths));
    lines.push('outside_status=' + JSON.stringify(outsideStatus));
    if (outsideStatus.length) ok = false;
    if (head !== PIN) lines.push('note=head differs from pin; new commit must only add allowed paths');
  } catch (error) {
    ok = false;
    lines.push('git_error=' + String(error.message || error));
  }
  lines.push('pin_check=' + (ok ? 'PASS' : 'FAIL'));
  const log = writeLog('pin-check.log', lines.join('\n') + '\n');
  addResult('baseline', 'pin', ok ? 'pass' : 'blocked', ok ? 0 : 2, log, ok ? head : 'pin or product-tree check failed');
  if (!ok && !args.noPinCheck) {
    console.error('Baseline check failed; refusing to substitute an older/other version. See ' + log);
    process.exit(2);
  }
  if (!ok && args.noPinCheck) console.error('Warning: baseline check failed but --no-pin-check was passed.');
  return {head, branch, ok};
}

function copy(src, dst, filter) {
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(path.dirname(dst), {recursive: true});
  fs.cpSync(src, dst, {
    recursive: true,
    force: true,
    filter: (s) => {
      const base = path.basename(s);
      if (['node_modules', '.dart_tool', 'build', '.gradle', '.git'].includes(base)) return false;
      return filter ? filter(s) : true;
    },
  });
  return true;
}
function copyFile(src, dst) {
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(path.dirname(dst), {recursive: true});
  fs.copyFileSync(src, dst);
  return true;
}
function freshDir(p) {
  fs.rmSync(p, {recursive: true, force: true});
  fs.mkdirSync(p, {recursive: true});
  return p;
}

function resolveExecutable(value, fallback) {
  if (value) return value;
  if (fallback) return fallback;
  return null;
}

function flutterSuite() {
  const flutterBin = resolveExecutable(args.flutter, process.env.FLUTTER) || 'flutter';
  const flutterWork = path.join(workRoot, 'flutter');
  const appDst = freshDir(path.join(flutterWork, 'dsh-go/app'));
  const appSrc = path.join(repo, 'dsh-go/app');
  for (const file of ['pubspec.yaml', 'pubspec.lock', 'analysis_options.yaml', 'l10n.yaml']) {
    copyFile(path.join(appSrc, file), path.join(appDst, file));
  }
  for (const dir of ['lib', 'assets', 'test/bots', 'test/support', 'test/common']) {
    copy(path.join(appSrc, dir), path.join(appDst, dir));
  }
  for (const dir of ['android/app/src']) {
    copy(path.join(appSrc, dir), path.join(appDst, dir));
  }
  copyFile(path.join(appSrc, 'test/flutter_test_config.dart'), path.join(appDst, 'test/flutter_test_config.dart'));
  freshDir(path.join(appDst, 'test/v18_overlay'));
  copyFile(path.join(HERE, 'flutter/v18_overlay_extra_test.dart'),
    path.join(appDst, 'test/v18_overlay/v18_overlay_extra_test.dart'));
  copy(path.join(repo, 'dsh-go/packages/dsh_client'), path.join(flutterWork, 'dsh-go/packages/dsh_client'));
  copy(path.join(repo, 'dsh-go/packages/dsh_remote'), path.join(flutterWork, 'dsh-go/packages/dsh_remote'));
  copy(path.join(repo, 'packages/mbot_settings'), path.join(flutterWork, 'packages/mbot_settings'));

  const env = {...process.env, CI: 'true'};
  const pub = runLogged('flutter', 'pub-get', flutterBin,
    ['--no-version-check', 'pub', 'get', '--offline', '--enforce-lockfile'], {cwd: appDst, env});
  if (pub.code !== 0) {
    const blocked = pub.error && pub.error.code === 'ENOENT';
    for (const name of ['original-core', 'original-legacy', 'v18-overlay']) {
      addResult('flutter', name, blocked ? 'blocked' : 'fail', pub.code, pub.log, 'pub get failed');
    }
    return;
  }
  const base = ['--no-version-check', 'test', '--no-pub', '-r', 'expanded', '--concurrency=1',
    '--dart-define=BUNNY_PREVIEW=true', '--dart-define=V10_WIRING=true'];
  const suites = [
    ['original-core', [
      'test/bots/bunny_overlay_test.dart',
      'test/bots/bunny_phone_test.dart',
      'test/bots/bunny_skydive_scope_test.dart',
      'test/bots/bunny_skydive_test.dart',
    ]],
    ['original-legacy', [
      'test/bots/bunny_v17_feel_test.dart',
      'test/bots/bunny_v14_settings_test.dart',
    ]],
    ['v18-overlay', ['test/v18_overlay/v18_overlay_extra_test.dart']],
  ];
  for (const [name, files] of suites) {
    const res = runLogged('flutter', name, flutterBin, [...base, ...files], {cwd: appDst, env});
    const status = res.error && res.error.code === 'ENOENT'
      ? 'blocked' : res.code === 0 && !res.timedOut ? 'pass' : 'fail';
    addResult('flutter', name, status, res.code, res.log, res.timedOut ? 'timeout' : undefined);
  }
}

function pickFirst(dir, prefixes) {
  const names = fs.readdirSync(dir).filter(f => f.endsWith('.jar')).sort();
  for (const prefix of prefixes) {
    const hit = names.find(f => f.startsWith(prefix));
    if (hit) return path.join(dir, hit);
  }
  return null;
}

function nodeSuite() {
  const nodeWork = path.join(workRoot, 'node');
  const nodeRoot = freshDir(nodeWork);
  copy(path.join(repo, 'dsh-go/tooling'), path.join(nodeRoot, 'dsh-go/tooling'));
  copy(path.join(repo, 'dsh-go/runtime'), path.join(nodeRoot, 'dsh-go/runtime'));
  const bundle = path.join(nodeRoot, 'dsh-go/tooling/mobile-runtime-bundle');
  const modules = path.join(bundle, 'node_modules');
  let modulesSrc = args.nodeModules || process.env.V18_NODE_MODULES;
  if (modulesSrc && fs.existsSync(modulesSrc)) {
    modulesSrc = path.resolve(modulesSrc);
    addScrub(modulesSrc, '<node-modules>');
    if (fs.existsSync(modules)) fs.rmSync(modules, {recursive: true, force: true});
    fs.symlinkSync(modulesSrc, modules, 'dir');
    writeLog('node-setup.log', '# reused node_modules via symlink\n# source: <external>\n');
  } else {
    const npm = runLogged('node', 'npm-ci', 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {cwd: bundle});
    if (npm.code !== 0) {
      for (const name of ['original-core', 'v18-overlay']) {
        addResult('node', name, npm.error && npm.error.code === 'ENOENT' ? 'blocked' : 'fail', npm.code, npm.log, 'npm ci failed');
      }
      return;
    }
  }
  const run = (name, files) => {
    const res = runLogged('node', name, process.execPath,
      ['--test', '--test-concurrency=1', ...files], {cwd: nodeRoot});
    const status = res.error && res.error.code === 'ENOENT' ? 'blocked' : res.code === 0 && !res.timedOut ? 'pass' : 'fail';
    addResult('node', name, status, res.code, res.log, res.timedOut ? 'timeout' : undefined);
  };
  run('original-core', [
    'dsh-go/tooling/android-node-probe/test-bunny-skydive.mjs',
    'dsh-go/tooling/android-node-probe/test-bunny-phone.mjs',
  ]);
  run('v18-overlay', ['dsh-go/tooling/bunny-reliability/v18-overlay/node/test-v18-overlay.mjs']);
}

function kotlinSuite() {
  const libs = args.kotlinLibs || process.env.V18_KOTLIN_LIBS;
  const javaBin = args.java || (process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin/java') : 'java');
  const flutterBin = args.flutter || process.env.FLUTTER || 'flutter';
  if (!libs || !fs.existsSync(libs)) {
    const log = writeLog('kotlin-toolchain.log', '# BLOCKED: --kotlin-libs / V18_KOTLIN_LIBS not provided or missing\n');
    for (const name of ['compile', 'original-core', 'v18-overlay']) {
      addResult('kotlin', name, 'blocked', null, log, 'missing kotlin libs directory');
    }
    return;
  }
  const libDir = path.resolve(libs);
  addScrub(libDir, '<kotlin-libs>');
  const wanted = {
    compiler: ['kotlin-compiler-embeddable-'],
    stdlib: ['kotlin-stdlib-'],
    reflect: ['kotlin-reflect-'],
    script: ['kotlin-script-runtime-'],
    trove: ['trove4j-'],
    coroutines: ['kotlinx-coroutines-core-jvm-'],
    daemon: ['kotlin-daemon-embeddable-'],
    annotations: ['annotations-'],
    androidAll: ['android-all'],
    junit: ['junit'],
    hamcrest: ['hamcrest'],
    json: ['json'],
    okhttp: ['okhttp-'],
    okio: ['okio-'],
  };
  const jars = {};
  const missing = [];
  for (const [key, prefixes] of Object.entries(wanted)) {
    const hit = pickFirst(libDir, prefixes);
    if (hit) jars[key] = hit;
    else missing.push(key);
  }
  let flutterJar = args.flutterJar || process.env.V18_FLUTTER_JAR || null;
  if (!flutterJar) {
    try {
      let resolved = flutterBin;
      if (!path.isAbsolute(resolved)) {
        const which = spawnSync('which', [resolved], {encoding: 'utf8'});
        resolved = (which.stdout || '').trim();
      }
      if (resolved && fs.existsSync(resolved)) {
        const root = path.resolve(path.dirname(fs.realpathSync(resolved)), '..');
        addScrub(root, '<flutter-root>');
        for (const arch of ['android-arm64', 'android-x64', 'android-arm', 'android-x86']) {
          const candidate = path.join(root, 'bin/cache/artifacts/engine', arch, 'flutter.jar');
          if (fs.existsSync(candidate)) { flutterJar = candidate; break; }
        }
      }
    } catch {
      // reported as missing below
    }
  }
  if (!flutterJar || !fs.existsSync(flutterJar)) missing.push('flutter.jar');
  const toolLog = writeLog('kotlin-toolchain.log', [
    '# Kotlin host-JVM harness toolchain',
    'java=' + javaBin,
    'flutter=' + flutterBin,
    'flutterJar=' + (flutterJar || 'MISSING'),
    'jars=' + JSON.stringify(jars),
    'missing=' + JSON.stringify(missing),
    'note=SkydiveVoiceStub.kt replaces product SkydiveVoice; SkydiveVoiceTest and real ASR/RECORD_AUDIO are NOT run',
    '',
  ].join('\n'));
  if (missing.length) {
    for (const name of ['compile', 'original-core', 'v18-overlay']) {
      addResult('kotlin', name, 'blocked', null, toolLog, 'missing: ' + missing.join(','));
    }
    return;
  }
  const appDst = path.join(workRoot, 'flutter/dsh-go/app');
  if (!fs.existsSync(appDst)) {
    for (const name of ['compile', 'original-core', 'v18-overlay']) {
      addResult('kotlin', name, 'blocked', null, toolLog, 'run flutter suite first to stage app sources');
    }
    return;
  }
  const src = path.join(appDst, 'android/app/src');
  const bot = path.join(src, 'main/kotlin/io/github/ccch1mneyyy/dsh_app/bot');
  const botKeep = new Set(['BunnyPhoneHost.kt', 'BunnyPhoneService.kt', 'SkyState.kt', 'SkyWindow.kt', 'SkydiveBridge.kt', 'GuestProviderCatalog.kt']);
  const sources = [];
  sources.push(path.join(HERE, 'kotlin/SkydiveVoiceStub.kt'));
  for (const f of fs.readdirSync(bot).sort()) {
    if (f.endsWith('.kt') && (f.startsWith('Phone') || botKeep.has(f))) sources.push(path.join(bot, f));
  }
  const a11y = path.join(src, 'main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/a11y');
  for (const f of ['ProtectedPages.kt', 'ScreenMask.kt', 'UiTree.kt']) sources.push(path.join(a11y, f));
  const modelDir = path.join(src, 'main/kotlin/io/github/ccch1mneyyy/dsh_app/model');
  for (const f of fs.readdirSync(modelDir).sort()) if (f.endsWith('.kt')) sources.push(path.join(modelDir, f));
  const iso = path.join(src, 'main/kotlin/io/github/ccch1mneyyy/dsh_app/isolation');
  for (const f of ['BunnyLocalFileBounds.kt', 'BunnyLocalFileClient.kt', 'BunnyLocalFileRegistry.kt', 'ModelRequestClient.kt']) {
    sources.push(path.join(iso, f));
  }
  sources.push(path.join(src, 'noBunnyOcr/kotlin/io/github/ccch1mneyyy/dsh_app/bot/PhoneOcr.kt'));
  const testBot = path.join(src, 'test/kotlin/io/github/ccch1mneyyy/dsh_app/bot');
  for (const f of ['PhoneFlowTest.kt', 'PhoneOcrTest.kt', 'PhonePointerTest.kt', 'PhoneScreenshotTest.kt', 'SkyStateTest.kt']) {
    sources.push(path.join(testBot, f));
  }
  sources.push(path.join(HERE, 'kotlin/V18SkyOverlayTest.kt'));
  const absent = sources.filter(p => !fs.existsSync(p));
  if (absent.length) {
    const log = writeLog('kotlin-compile.log', '# missing sources:\n' + absent.join('\n') + '\n');
    for (const name of ['compile', 'original-core', 'v18-overlay']) {
      addResult('kotlin', name, 'blocked', null, log, 'missing staged source');
    }
    return;
  }
  const rtCp = [
    jars.androidAll, jars.junit, jars.hamcrest, jars.json, jars.stdlib,
    jars.annotations, jars.okhttp, jars.okio, flutterJar,
  ].join(path.delimiter);
  const compilerCp = [
    jars.compiler, jars.stdlib, jars.reflect, jars.script,
    jars.trove, jars.coroutines, jars.daemon, jars.annotations,
  ].join(path.delimiter);
  const classes = freshDir(path.join(workRoot, 'kotlin/classes'));
  const compile = runLogged('kotlin', 'compile', javaBin, [
    '-cp', compilerCp,
    'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler',
    '-jvm-target', '17', '-no-stdlib', '-no-reflect',
    '-cp', rtCp, '-d', classes, ...sources,
  ], {cwd: workRoot});
  if (compile.code !== 0 || compile.timedOut) {
    addResult('kotlin', 'compile', 'fail', compile.code, compile.log, compile.timedOut ? 'timeout' : undefined);
    for (const name of ['original-core', 'v18-overlay']) addResult('kotlin', name, 'fail', compile.code, compile.log, 'compile failed');
    return;
  }
  addResult('kotlin', 'compile', 'pass', 0, compile.log);
  const runTests = (name, classesList) => {
    const res = runLogged('kotlin', name, javaBin, [
      '-cp', [classes, rtCp].join(path.delimiter),
      'org.junit.runner.JUnitCore', ...classesList,
    ], {cwd: workRoot});
    const status = res.error && res.error.code === 'ENOENT' ? 'blocked' : res.code === 0 && !res.timedOut ? 'pass' : 'fail';
    addResult('kotlin', name, status, res.code, res.log, res.timedOut ? 'timeout' : undefined);
  };
  runTests('original-core', [
    'io.github.ccch1mneyyy.dsh_app.bot.PhoneFlowTest',
    'io.github.ccch1mneyyy.dsh_app.bot.PhoneSafetyTest',
    'io.github.ccch1mneyyy.dsh_app.bot.PhoneOcrTest',
    'io.github.ccch1mneyyy.dsh_app.bot.PhonePointerTest',
    'io.github.ccch1mneyyy.dsh_app.bot.PhoneScreenshotTest',
    'io.github.ccch1mneyyy.dsh_app.bot.SkyStateTest',
    'io.github.ccch1mneyyy.dsh_app.bot.SkyParallelTest',
  ]);
  runTests('v18-overlay', ['io.github.ccch1mneyyy.dsh_app.bot.V18SkyOverlayTest']);
}

const baseline = pinCheck();
if (args.only.includes('flutter')) flutterSuite();
if (args.only.includes('node')) nodeSuite();
if (args.only.includes('kotlin')) kotlinSuite();

const summary = [
  '# V18 overlay verification summary',
  'pin=' + PIN,
  'head=' + baseline.head,
  'branch=' + baseline.branch,
  'pin_check=' + (baseline.ok ? 'PASS' : 'FAIL'),
  '',
  ...results.map(r => `[${r.status.toUpperCase()}] ${r.suite}/${r.name} exit=${r.exit ?? 'n/a'} log=${r.log}${r.note ? ' note=' + r.note : ''}`),
  '',
  'boundary=host-only evidence; no phone frame-rate, battery or real accessibility/IME/ASR claim.',
  'blocked=SkydiveVoiceTest/real ASR and RECORD_AUDIO chain are not run (missing nativemedia/voice/accounts; SkydiveVoiceStub used).',
  '',
].join('\n');
writeLog('summary.log', summary);
console.log('\n' + summary);

const failed = results.some(r => r.status === 'fail') || (baseline.ok === false && !args.noPinCheck);
const blocked = results.some(r => r.status === 'blocked');
process.exit(failed ? 1 : blocked ? 2 : 0);
