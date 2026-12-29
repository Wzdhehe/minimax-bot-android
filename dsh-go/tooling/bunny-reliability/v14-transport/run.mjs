#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V14 transport / V13 first-round acceptance runner.
// Usage:
//   node dsh-go/tooling/bunny-reliability/v14-transport/run.mjs \
//     --product-root /path/to/minimax-bot-android \
//     --out docs/research/v14-transport/evidence --runs 5
// Writes only under --out; product source and existing tests are never modified.
import {mkdirSync, writeFileSync, readFileSync, existsSync} from 'node:fs';
import {join, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {metadata, resolveRoot} from './lib/source.mjs';
import {runSuite, PAYLOADS, FIXTURE} from './lib/sim.mjs';
import {run as staticAudit} from './tests/static-audit.mjs';
import {run as historySweep} from './tests/history-sweep.mjs';
import {run as taskQuery} from './tests/task-query.mjs';
import {run as notificationCost} from './tests/notification-cost.mjs';
import {run as isolatedVariants} from './tests/isolated-variants.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const productRoot = resolveRoot(arg('--product-root', process.env.PRODUCT_ROOT || '/workspace/repo'));
const runs = Math.max(1, Number(arg('--runs', '5')));
const outDir = resolve(arg('--out', join(productRoot, 'docs/research/v14-transport/evidence')));
mkdirSync(outDir, {recursive: true});
const wallStart = performance.now();

const meta = metadata(productRoot);
const result = {
  schema: 'v14-transport/v13-first-round/1',
  generatedAt: new Date().toISOString(),
  baseline: 'origin/fix/v13-combined@20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff',
  target: 'V13 first-round; V14 integration SHA NOT_RECEIVED at run time',
  productRoot, runs, tooling: {runner: 'dsh-go/tooling/bunny-reliability/v14-transport/run.mjs', node: process.versions.node, python: meta.python},
  environment: meta,
  scope: {
    executed: ['untouched Node modules (bunny-history/task-events/task-scheduler/bot-fd-transport/bot-fd-ingress)', 'untouched existing Node tests', 'Dart/Kotlin source anchors', 'deterministic client behavior mirror', 'isolated revision/long-poll experiment', 'host FD socketpair concurrency'],
    notExecuted: ['Flutter/Dart widget tests (flutter unavailable)', 'Android ARM64 build/APK/device', 'WebView/Android native OkHttp notification service', 'real lockscreen/Doze/battery/FPS', 'real model/account/network', 'V14 integration SHA'],
  },
  fixtures: {payloadBytes: Object.fromEntries(Object.entries(PAYLOADS).filter(([k]) => k !== 'raw')), fixture: FIXTURE,
    message: 'Deterministic synthetic data only; no accounts, real files, models, or device.'},
};

async function section(name, fn) {
  const t = performance.now();
  try {
    const value = await fn();
    result.sections[name] = {ok: true, wallMs: Math.round(performance.now() - t), value};
    console.log('[ok]', name, Math.round(performance.now() - t) + 'ms');
  } catch (error) {
    result.sections[name] = {ok: false, wallMs: Math.round(performance.now() - t), error: error.message, stack: error.stack};
    console.error('[fail]', name, error.message);
  }
}
result.sections = {};

await section('staticAudit', () => staticAudit({root: productRoot}));
await section('historySweep', () => historySweep({root: productRoot}));
await section('taskQuery', () => taskQuery({root: productRoot, runs}));
await section('notificationCost', () => notificationCost({root: productRoot, runs}));
await section('clientScenarios', () => runSuite({runs}));
await section('isolatedVariants', () => isolatedVariants({root: productRoot, runs}));

// FD concurrency runs in a subprocess so it can own socketpairs without touching product files.
await section('fdConcurrency', () => {
  const out = join(outDir, 'fd-concurrency.json');
  const child = spawnSync('python3', [join(here, 'tests/fd_concurrency.py'), '--product-root', productRoot,
    '--runs', String(runs), '--out', out], {encoding: 'utf8', timeout: 180000});
  if (child.status !== 0) throw Error('fd_concurrency_exit_' + child.status + ': ' + (child.stderr || '').slice(-500));
  if (!existsSync(out)) throw Error('fd_concurrency_output_missing');
  return JSON.parse(readFileSync(out, 'utf8'));
});

// Existing targeted regressions, unchanged. Record counts only; never treat skipped as pass.
await section('existingNodeTests', () => {
  const nodeArgs = [
    '--test', '--test-concurrency=1',
    'dsh-go/runtime/minimax-bot-host/bunny-history.test.mjs',
    'dsh-go/runtime/minimax-bot-host/bunny-task-events.test.mjs',
    'dsh-go/runtime/minimax-bot-host/bot-fd-transport.test.mjs',
    'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.test.mjs',
    'dsh-go/tooling/android-node-probe/test-bunny-permission-decisions.mjs',
    'dsh-go/tooling/android-node-probe/test-bunny-authorized-files.mjs',
    'dsh-go/tooling/android-node-probe/test-bunny-workbench-v12.mjs',
  ];
  const child = spawnSync('node', nodeArgs, {cwd: productRoot, encoding: 'utf8', timeout: 180000});
  const text = (child.stdout || '') + (child.stderr || '');
  const num = label => Number((text.match(new RegExp('^# ' + label + ' (\\d+)$', 'm')) || [])[1] || 0);
  const script = spawnSync('node', ['test-bunny-permission.mjs'], {cwd: join(productRoot, 'dsh-go/tooling/android-node-probe'), encoding: 'utf8', timeout: 120000});
  return {command: 'node ' + nodeArgs.join(' '), exitCode: child.status, tests: num('tests'), pass: num('pass'), fail: num('fail'), skipped: num('skipped'),
    permissionScript: {command: 'node test-bunny-permission.mjs (cwd dsh-go/tooling/android-node-probe)', exitCode: script.status, pass: script.status === 0 && (script.stdout || '').includes('PASS:')},
    stderrTail: (child.stderr || '').split('\n').filter(x => x.includes('not ok') || x.includes('fail ')).slice(-5)};
});

// Expected-red repros: executed, exit code recorded, not counted as passing tests.
await section('reproExpectedCurrentFailures', () => {
  const files = ['sweep-busy-hour.mjs', 'progress-token-amplification.mjs', 'notification-full-scan.mjs'];
  return files.map(file => {
    const r = spawnSync('node', [join(here, 'repro', file), '--product-root', productRoot], {encoding: 'utf8', timeout: 60000});
    return {file, exitCode: r.status, expectedCurrentExit: 1, reproduced: r.status === 1,
      diagnostic: ((r.stderr || '').trim().split('\n').at(-1) || '').slice(0, 240)};
  });
});

result.wallMs = Math.round(performance.now() - wallStart);
writeFileSync(join(outDir, 'results.json'), JSON.stringify(result, null, 2), 'utf8');

// Compact human-readable summary.
const ok = name => result.sections[name]?.ok;
const v = name => result.sections[name]?.value;
function scenarioLine(name, s) {
  const eps = Object.entries(s.endpoints).filter(([, x]) => x.requests.median > 0)
    .map(([e, x]) => e + '=' + x.requests.median + (x.failed.median ? '(fail ' + x.failed.median + ')' : '')).join(', ');
  return '- `' + name + '` (' + s.simulatedMs + ' ms): ' + eps + '; total median ' + s.totalRequests.median + ' [' + s.totalRequests.min + '–' + s.totalRequests.max + ']; response bytes median ' + s.totalBytes.median;
}
const lines = [];
lines.push('# V13 round-1 evidence summary');
lines.push('');
lines.push('- Product HEAD: `' + meta.head + '` on `' + meta.branch + '`');
lines.push('- Baseline: `origin/fix/v13-combined@20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`');
lines.push('- Generated: ' + result.generatedAt + '; wall ' + result.wallMs + ' ms; runs=' + runs);
lines.push('- Node ' + meta.node + '; Python ' + meta.python + '; Flutter: ' + meta.flutter + '; Java: ' + meta.java);
lines.push('');
lines.push('## Section status');
for (const [k, s] of Object.entries(result.sections)) lines.push('- ' + k + ': ' + (s.ok ? 'ok' : 'FAILED — ' + s.error) + ' (' + s.wallMs + ' ms)');
lines.push('');
if (ok('staticAudit')) lines.push('## Static audit\n- checks ' + v('staticAudit').passed + '/' + v('staticAudit').total + '; failed: ' + JSON.stringify(v('staticAudit').failed));
if (ok('historySweep')) lines.push('\n## Sweep (actual module)\n```json\n' + JSON.stringify(v('historySweep').cases, null, 2) + '\n```');
if (ok('clientScenarios')) {
  lines.push('\n## Client behavior mirror (per 60s unless noted; median [min–max] over ' + runs + ' seeded runs)');
  for (const [name, s] of Object.entries(v('clientScenarios'))) lines.push(scenarioLine(name, s));
}
if (ok('notificationCost')) {
  const n = v('notificationCost');
  lines.push('\n## Notification / wake cost (actual scheduler module + fixture)');
  for (const [k, c] of Object.entries(n.cases)) if (k.startsWith('wake')) lines.push('- ' + k + ': tasks=' + c.taskCount + ', cold DB ' + c.coldDbCalls + ' (writes ' + c.coldDbWrites + '), warm DB/poll median ' + c.warmDbCallsSummary.median + ', warm ms median ' + c.warmMs.median);
  lines.push('- notifications payload bytes: ' + JSON.stringify(n.payloads));
}
if (ok('isolatedVariants')) {
  lines.push('\n## Isolated experiment (NOT product)\n- semantic checks ' + v('isolatedVariants').semantic.checksPassed + '/' + v('isolatedVariants').semantic.checksTotal);
  for (const row of v('isolatedVariants').comparison) lines.push('- ' + row.scenario + ': ' + row.policies.map(p => p.policy + ' ' + p.requests + ' req/' + p.bytes + ' B').join('; '));
}
if (ok('fdConcurrency')) {
  const f = v('fdConcurrency');
  lines.push('\n## FD transport concurrency (host socketpairs, actual modules)');
  for (const [c, s] of Object.entries(f.summary)) lines.push('- c=' + c + ': ok=' + JSON.stringify(s.ok) + ', failed=' + JSON.stringify(s.failed) + ', wall median ' + s.wallMsMedian + ' ms [' + s.wallMsRange.join('–') + '], peak active ' + s.peakChildActive);
  lines.push('- boundary c=65: ok ' + f.boundary65.ok + '/' + f.boundary65.requests + ', child ingress ' + (f.boundary65.childStats || {}).ingressCode);
}
if (ok('existingNodeTests')) lines.push('\n## Existing regressions\n- ' + JSON.stringify(v('existingNodeTests')));
if (ok('reproExpectedCurrentFailures')) lines.push('\n## Repro (expected red on V13 baseline)\n' + v('reproExpectedCurrentFailures').map(x => '- ' + x.file + ': exit ' + x.exitCode + ' — ' + x.diagnostic).join('\n'));
writeFileSync(join(outDir, 'SUMMARY.md'), lines.join('\n') + '\n', 'utf8');
console.log('wrote', join(outDir, 'results.json'), join(outDir, 'SUMMARY.md'));
