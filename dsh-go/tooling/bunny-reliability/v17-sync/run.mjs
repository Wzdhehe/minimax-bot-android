// SPDX-License-Identifier: AGPL-3.0-only
// Unified offline replay entry for V17. Supports --root pointing at the dsh-go
// directory (or the repository root that contains dsh-go/). Runs the V17 Dart
// tests through Flutter and the phase-3 Node probe/compare; writes per-step logs
// and an aggregate summary to --out.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const out = {
    root: path.resolve(SCRIPT_DIR, '..', '..', '..'),
    out: path.resolve(SCRIPT_DIR, 'out'),
    phase: 'all',
    repeats: 5,
    warmup: 1,
    seed: 1717,
    variant: 'both',
    flutter: process.env.BUNNY_V17_FLUTTER || 'flutter',
    node: process.env.BUNNY_V17_NODE || 'node',
  };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--root') { out.root = path.resolve(value); i++; }
    else if (key === '--out') { out.out = path.resolve(value); i++; }
    else if (key === '--phase') { out.phase = value; i++; }
    else if (key === '--repeats') { out.repeats = Number(value); i++; }
    else if (key === '--warmup') { out.warmup = Number(value); i++; }
    else if (key === '--seed') { out.seed = Number(value); i++; }
    else if (key === '--variant') { out.variant = value; i++; }
    else if (key === '--flutter') { out.flutter = value; i++; }
    else if (key === '--node') { out.node = value; i++; }
    else throw new Error('unknown argument: ' + key);
  }
  if (!['1', '2', '3', 'all'].includes(out.phase)) throw new Error('bad --phase');
  if (!['baseline', 'candidate', 'both'].includes(out.variant)) throw new Error('bad --variant');
  return out;
}

function resolveRoot(root) {
  const candidates = [path.join(root, 'app'), path.join(root, 'dsh-go', 'app')];
  if (fs.existsSync(candidates[0])) return root;
  if (fs.existsSync(candidates[1])) return path.join(root, 'dsh-go');
  throw new Error('--root must contain app/lib/bunny or be the repo root containing dsh-go/');
}

const args = parseArgs(process.argv.slice(2));
const dshRoot = resolveRoot(args.root);
const appDir = path.join(dshRoot, 'app');
const toolDir = path.join(dshRoot, 'tooling', 'bunny-reliability', 'v17-sync');
const outDir = args.out;
fs.mkdirSync(outDir, { recursive: true });

const flutterTests = {
  1: ['client_timeout_test.dart', 'home_timeout_test.dart', 'task_detail_timeout_test.dart'],
  2: ['approval_sync_test.dart', 'approval_matrix_test.dart', 'local_progress_test.dart'],
  3: ['phase3_ui_cost_test.dart'],
};

function run(label, command, commandArgs, options = {}) {
  const logPath = path.join(outDir, label + '.log');
  const started = Date.now();
  const result = spawnSync(command, commandArgs, {
    cwd: options.cwd ?? dshRoot,
    env: { ...process.env, ...(options.env ?? {}) },
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    shell: options.shell ?? false,
    timeout: options.timeout ?? 1800000,
  });
  const text = [result.stdout ?? '', result.stderr ?? ''].filter(Boolean).join('');
  fs.writeFileSync(logPath, text, 'utf8');
  const status = result.error ? 'error' : (result.status === 0 ? 'passed' : 'failed');
  return { label, status, exitCode: result.status, error: result.error?.message, ms: Date.now() - started, log: logPath };
}

const steps = [];
const flutterEnv = {
  PUB_CACHE: process.env.PUB_CACHE ?? 'D:/android-setup/pub-cache',
  DSH_TEST_FONT_DIR: process.env.DSH_TEST_FONT_DIR ?? 'D:/toolchains/test-fonts',
  TMP: process.env.TMP ?? outDir,
  TEMP: process.env.TEMP ?? outDir,
};

function flutterStep(label, testFile) {
  const testPath = path.join(toolDir, testFile);
  const rel = path.relative(appDir, testPath).replaceAll('\\', '/');
  return run(label, args.flutter, ['--no-version-check', 'test', '--no-pub', '-r', 'expanded', '--concurrency=1',
    '--dart-define=BUNNY_PREVIEW=true', '--dart-define=V10_WIRING=true', rel], {
    cwd: appDir, env: flutterEnv, shell: process.platform === 'win32', timeout: 1800000,
  });
}

const phases = args.phase === 'all' ? ['1', '2', '3'] : [args.phase];
for (const phase of phases) {
  for (const testFile of flutterTests[phase]) {
    steps.push(flutterStep('phase' + phase + '-' + testFile.replace(/\.dart$/, ''), testFile));
  }
}

if (phases.includes('3')) {
  const probe = path.join(toolDir, 'phase3_probe.mjs');
  const variants = args.variant === 'both' ? ['baseline', 'candidate'] : [args.variant];
  for (const variant of variants) {
    const outJson = path.join(outDir, 'phase3-' + variant + '.json');
    steps.push(run('phase3-node-' + variant, args.node, [probe, '--root', dshRoot, '--repeats', String(args.repeats),
      '--warmup', String(args.warmup), '--seed', String(args.seed), '--variant', variant, '--out', outJson], { cwd: dshRoot }));
  }
  if (variants.includes('baseline') && variants.includes('candidate')) {
    steps.push(run('phase3-compare', args.node, [path.join(toolDir, 'phase3_compare.mjs'),
      path.join(outDir, 'phase3-baseline.json'), path.join(outDir, 'phase3-candidate.json'),
      '--out', path.join(outDir, 'phase3-compare.json')], { cwd: dshRoot }));
  }
}

const summary = {
  tool: 'v17-run',
  root: dshRoot,
  outDir,
  phase: args.phase,
  variant: args.variant,
  repeats: args.repeats,
  warmup: args.warmup,
  seed: args.seed,
  ok: steps.every((s) => s.status === 'passed'),
  steps,
};
fs.writeFileSync(path.join(outDir, 'run-summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ ok: summary.ok, outDir, steps: steps.map((s) => ({ label: s.label, status: s.status, exitCode: s.exitCode })) }, null, 2));
if (!summary.ok) process.exitCode = 1;
