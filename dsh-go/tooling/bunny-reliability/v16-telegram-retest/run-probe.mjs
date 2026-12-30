#!/usr/bin/env node
// V16 Telegram/timeline retest probe runner. Copies the app into a throwaway
// tree, applies the joint-adapted instrumentation only there, runs the probe
// widget test, reverses the patch, verifies restored file hashes, removes the
// copy and writes raw JSON results. Product files in --root are never modified.
//
// Adapted from qa/v16-telegram@38ea8c4e run-probe.mjs for the joint commit
// cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af (3 existing files instrumented +
// new v16_diag.dart; old bunny_task_rows.dart hunk moved into bunny_task_detail.dart
// with the same taskRowsBuilt/taskRowsCount/timelineItemCount counters).
//
// Usage: node run-probe.mjs --root <repo-root> [--out <json>] [--work <dir>] [--keep-work]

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

const root = path.resolve(arg('root', process.cwd()));
const out = path.resolve(arg('out', path.join(here, 'results', 'results-v16-retest-probe.json')));
const work = path.resolve(arg('work', path.join(path.dirname(root), '.tmp-v16-retest-probe')));
const keepWork = hasFlag('keep-work');
const appDir = path.join(root, 'dsh-go', 'app');
const tooling = path.join(root, 'dsh-go', 'tooling', 'bunny-reliability', 'v16-telegram-retest');
const probeTest = path.join(tooling, 'flutter', 'v16_widget_probe_test.dart');
const patchFile = path.join(tooling, 'instrumentation', 'detail-probe.patch');
const files = ['bunny_activity.dart', 'bunny_task_activity.dart', 'bunny_task_detail.dart'];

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
  if (!env.HOME || env.HOME === '/root') {
    if (fs.existsSync('/workspace/.home')) env.HOME = '/workspace/.home';
  }
  if (!env.DSH_TEST_FONT_DIR && fs.existsSync('/workspace/.tools/fonts')) env.DSH_TEST_FONT_DIR = '/workspace/.tools/fonts';
  env.PUB_CACHE = env.PUB_CACHE || '';
  return env;
}
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, ...opts });
  return { status: r.status, signal: r.signal, error: r.error?.message ?? null, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
function copyApp() {
  fs.rmSync(work, { recursive: true, force: true });
  const destApp = path.join(work, 'dsh-go', 'app');
  fs.mkdirSync(destApp, { recursive: true });
  for (const name of ['lib', 'assets', 'pubspec.yaml', 'pubspec.lock']) {
    fs.cpSync(path.join(appDir, name), path.join(destApp, name), { recursive: true });
  }
  const packages = path.join(root, 'dsh-go', 'packages');
  if (fs.existsSync(packages)) fs.cpSync(packages, path.join(work, 'dsh-go', 'packages'), { recursive: true });
  const mbot = path.join(root, 'packages', 'mbot_settings');
  if (fs.existsSync(mbot)) fs.cpSync(mbot, path.join(work, 'packages', 'mbot_settings'), { recursive: true });
  return destApp;
}

const result = {
  schema: 'bunny-v16-telegram-retest-probe/v1',
  generatedAt: new Date().toISOString(),
  root,
  work,
  patch: patchFile,
  patchSha256: fs.existsSync(patchFile) ? sha256(patchFile) : null,
  original: {},
  patched: {},
  restored: {},
  events: [],
  cases: [],
};
let exitCode = 0;
let workApp = null;
try {
  if (!fs.existsSync(probeTest)) throw new Error(`probe test missing: ${probeTest}`);
  if (!fs.existsSync(patchFile)) throw new Error(`patch missing: ${patchFile}`);
  for (const f of files) result.original[f] = sha256(path.join(appDir, 'lib', 'bunny', f));
  workApp = copyApp();
  const flutter = findFlutter();
  const env = flutterEnv();
  const pub = run(flutter, ['--no-version-check', 'pub', 'get', '--offline'], { cwd: workApp, env, timeout: 300000 });
  result.pubGet = { status: pub.status, stdout: pub.stdout.slice(-1000), stderr: pub.stderr.slice(-1000) };
  result.events.push({ step: 'pub-get-offline', status: pub.status });
  if (pub.status !== 0) throw new Error('pub get offline failed in disposable copy');
  const applied = run('patch', ['-p1', '--no-backup-if-mismatch', '-d', workApp, '-i', patchFile]);
  result.events.push({ step: 'patch-apply', status: applied.status, stdout: applied.stdout.trim(), stderr: applied.stderr.trim() });
  if (applied.status !== 0) throw new Error('patch apply failed');
  for (const f of files) result.patched[f] = sha256(path.join(workApp, 'lib', 'bunny', f));
  const diagPath = path.join(workApp, 'lib', 'bunny', 'v16_diag.dart');
  result.diagCreated = fs.existsSync(diagPath);
  if (!result.diagCreated) throw new Error('diagnostic file missing after patch');
  const flutterRun = run(flutter, [
    '--no-version-check', 'test', '--no-pub', '-r', 'expanded', '--concurrency=1',
    '--dart-define=BUNNY_PREVIEW=true', probeTest,
  ], { cwd: workApp, env, timeout: 15 * 60 * 1000 });
  const logDir = path.dirname(out);
  fs.mkdirSync(logDir, { recursive: true });
  const logPath = path.join(logDir, 'probe-flutter.log');
  fs.writeFileSync(logPath, `${flutterRun.stdout}${flutterRun.stderr}`);
  result.flutter = { status: flutterRun.status, signal: flutterRun.signal, error: flutterRun.error, log: logPath };
  for (const line of `${flutterRun.stdout}\n${flutterRun.stderr}`.split(/\r?\n/)) {
    const m = line.match(/^V16TG\|PROBE\|(.*)$/);
    if (!m) continue;
    try {
      result.cases.push(JSON.parse(m[1]));
    } catch {
      // ignore malformed debug line
    }
  }
  exitCode = flutterRun.status ?? 1;
  if (result.cases.length < 3 && exitCode === 0) exitCode = 2;

  const reversed = run('patch', ['-R', '-p1', '--no-backup-if-mismatch', '-d', workApp, '-i', patchFile]);
  result.events.push({ step: 'patch-reverse', status: reversed.status, stdout: reversed.stdout.trim(), stderr: reversed.stderr.trim() });
  if (fs.existsSync(diagPath)) fs.rmSync(diagPath, { force: true });
  for (const f of files) result.restored[f] = sha256(path.join(workApp, 'lib', 'bunny', f));
} catch (e) {
  result.error = String(e?.stack ?? e);
  exitCode = exitCode || 1;
} finally {
  result.restoredMatchesOriginal = files.every((f) => result.restored[f] && result.restored[f] === result.original[f]);
  result.patchedDiffersFromOriginal = files.every((f) => result.patched[f] && result.patched[f] !== result.original[f]);
  if (!keepWork && work && fs.existsSync(work)) fs.rmSync(work, { recursive: true, force: true });
  result.exitCode = exitCode;
  result.ok = exitCode === 0 && result.restoredMatchesOriginal && result.patchedDiffersFromOriginal;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify({ ok: result.ok, exitCode, out, cases: result.cases.length, restoredMatchesOriginal: result.restoredMatchesOriginal, patchedDiffersFromOriginal: result.patchedDiffersFromOriginal, error: result.error ?? null }, null, 2));
}
process.exit(result.ok ? 0 : exitCode || 1);
