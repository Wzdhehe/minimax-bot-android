#!/usr/bin/env node
// V16 Telegram/timeline offline fixture runner.
// Usage:
//   node run.mjs --root <repo-root> [--out <json>] [--expect-head <sha>] [--with-probe]
// Runs the timeline benchmark, incremental oracle and clean widget contract
// tests against the product tree at --root without modifying it. With
// --with-probe it also runs the one-time instrumented copy via run-probe.mjs.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  return fallback;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);
const root = path.resolve(arg('root', process.cwd()));
const outDir = path.resolve(arg('out-dir', path.join(here, 'results')));
const out = path.resolve(arg('out', path.join(outDir, 'results-v16.json')));
const expectHead = arg('expect-head');
const withProbe = hasFlag('with-probe');
const appDir = path.join(root, 'dsh-go', 'app');
const tooling = path.join(root, 'dsh-go', 'tooling', 'bunny-reliability', 'v16-telegram');
const flutterDir = path.join(tooling, 'flutter');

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
  const r = run('git', args, { cwd: root });
  return r.status === 0 ? r.stdout.trim() : null;
}

fs.mkdirSync(outDir, { recursive: true });
const flutter = findFlutter();
const env = flutterEnv();
const result = {
  schema: 'bunny-v16-telegram-results/v1',
  generatedAt: new Date().toISOString(),
  root,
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
    expectHead: expectHead ?? null,
    headMatches: expectHead ? git(['rev-parse', 'HEAD']) === expectHead : null,
    statusShort: git(['status', '--short']),
  },
  pubGet: null,
  tests: {},
  probe: null,
  notes: [
    'All events/tasks are synthetic; fixtures never touch accounts, models or a device.',
    'Timings are Flutter test VM wall-clock samples from synthetic maps; they are not device frame rate, APK or power measurements.',
    'Builder workload counters count logical map reads on fixture maps and mirror sort comparator calls; they do not instrument product code.',
    'Probe counters come from a throwaway copy patched with instrumentation/detail-probe.patch; the copy is removed and the patch reversed (hashes recorded).',
  ],
};

const version = run(flutter, ['--version', '--suppress-analytics'], { cwd: appDir, env, timeout: 120000 });
result.environment.flutterVersion = (version.stdout || version.stderr || '').split(/\r?\n/).filter(Boolean).slice(0, 3).join(' | ') || null;

if (!fs.existsSync(path.join(appDir, '.dart_tool', 'package_config.json'))) {
  const pub = run(flutter, ['pub', 'get', '--offline'], { cwd: appDir, env, timeout: 600000 });
  result.pubGet = { status: pub.status, stdout: pub.stdout.slice(-2000), stderr: pub.stderr.slice(-2000) };
}

const tests = [
  { name: 'bench', file: path.join(flutterDir, 'v16_timeline_bench_test.dart'), prefix: 'BENCH', log: 'bench-flutter.log' },
  { name: 'oracle', file: path.join(flutterDir, 'v16_oracle_test.dart'), prefix: 'ORACLE', log: 'oracle-flutter.log' },
  { name: 'widget', file: path.join(flutterDir, 'v16_widget_contract_test.dart'), prefix: 'WIDGET', log: 'widget-flutter.log' },
];
let failed = false;
for (const t of tests) {
  const started = Date.now();
  const r = run(flutter, [
    '--no-version-check', 'test', '--no-pub', '-r', 'expanded', '--concurrency=1',
    '--dart-define=BUNNY_PREVIEW=true', t.file,
  ], { cwd: appDir, env, timeout: 15 * 60 * 1000 });
  const logPath = path.join(outDir, t.log);
  fs.writeFileSync(logPath, `${r.stdout}${r.stderr}`);
  const records = [];
  for (const line of `${r.stdout}\n${r.stderr}`.split(/\r?\n/)) {
    const m = line.match(new RegExp(`^V16TG\\|${t.prefix}\\|(.*)$`));
    if (!m) continue;
    try {
      records.push(JSON.parse(m[1]));
    } catch {
      // ignore malformed line
    }
  }
  const status = r.status === 0 && records.length > 0 ? 'PASS' : 'FAIL';
  if (status !== 'PASS') failed = true;
  result.tests[t.name] = {
    status,
    exitCode: r.status,
    timedOut: r.signal === 'SIGTERM' && (Date.now() - started) >= 14 * 60 * 1000,
    error: r.error ?? null,
    durationMs: Date.now() - started,
    testFile: t.file,
    log: logPath,
    logSha256: sha256(logPath),
    records,
  };
  console.log(`${t.name}: ${status} (exit=${r.status}, records=${records.length}, ${Date.now() - started}ms)`);
}

if (withProbe) {
  const probeOut = path.join(outDir, 'results-v16-probe.json');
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
    stdout: pr.stdout.slice(-2000),
    stderr: pr.stderr.slice(-2000),
    ok: parsed?.ok ?? false,
    restoredMatchesOriginal: parsed?.restoredMatchesOriginal ?? false,
  };
  if (result.probe.status !== 'PASS') failed = true;
  console.log(`probe: ${result.probe.status} (exit=${pr.status})`);
}

result.ok = !failed;
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({ ok: result.ok, out, head: result.productCheck.head, tests: Object.fromEntries(Object.entries(result.tests).map(([k, v]) => [k, v.status])), probe: result.probe?.status ?? null }, null, 2));
process.exit(result.ok ? 0 : 1);
