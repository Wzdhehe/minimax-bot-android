#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V15 reports independent acceptance runner.
//   node dsh-go/tooling/bunny-reliability/v15-reports/run.mjs \
//     --root /path/to/minimax-bot-android --out docs/research/v15-reports/evidence/baseline-v14 \
//     --label baseline-v14 --expect baseline
// First round (V14 baseline) expects documented FAILs + PASS guards; V15 retest uses --expect fixed.
import {mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync, statSync} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {resolveRoot, productMeta, loadProduct, officialMeta, fileStats, TOOL_VERSION} from './lib/source.mjs';
import {scenarios, ENVIRONMENT_SCENARIOS, BASELINE_EXPECT} from './scenarios/index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const root = resolveRoot(arg('--root', arg('--product-root', process.env.V15_ROOT || resolve(here, '../../../..'))));
const label = arg('--label', 'baseline-v14');
const outArg = arg('--out', join(root, 'docs/research/v15-reports/evidence', label));
const outDir = resolve(outArg);
const expectMode = arg('--expect', 'none');
const only = arg('--only', '');
const officialArg = arg('--official', process.env.V15_OFFICIAL_ROOT || '/workspace/v14/official-src');
const officialRoot = officialArg && existsSync(officialArg) ? resolve(officialArg) : null;
const wallStart = performance.now();
mkdirSync(outDir, {recursive: true});
const tmpDir = mkdtempSync(join(outDir, '.tmp-'));
const meta = productMeta(root);
const offMeta = officialMeta(officialRoot);
if (officialRoot) {
  const offFile = fileStats(officialRoot, 'packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts');
  offMeta.reportService = offFile;
}
const result = {
  schema: 'v15-reports/1',
  generatedAt: new Date().toISOString(),
  tool: TOOL_VERSION,
  label,
  expectation: expectMode,
  product: meta,
  official: offMeta,
  environment: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    osRelease: processMach(),
    cpuCount: 1,
    git: meta.gitVersion,
    python: pythonVersion(),
    note: 'All module tests run on Node host with synthetic SQLite, scripted models, virtual clock/timers. Virtual timestamps are not device time; runner wallMs is host wall time. No Android build/device/account/model was used.',
  },
  scope: {
    executed: ['real product modules from --root: bunny-chief-wake/wake-runtime/chief-delivery/chief-evidence/chief-policy/task-reports/schedules/workbench',
      'Preview wiring anchors in bunny-preview.mjs', 'static official report.service.ts at fixed SHA'],
    notExecuted: ['Android ARM64 build/APK/device', 'Flutter UI/WebView/notifications', 'real MiniMax account or paid model',
      'official TypeScript runtime/tests', 'real system suspend/Doze/battery'],
  },
  scenarios: [],
  repros: [],
};
function processMach() {
  try { return spawnSync('uname', ['-sr'], {encoding: 'utf8'}).stdout.trim(); } catch { return 'unknown'; }
}
function pythonVersion() {
  try { return spawnSync('python3', ['--version'], {encoding: 'utf8'}).stdout.trim(); } catch { return 'unknown'; }
}

const ctx = {root, officialRoot, officialFileSha: offMeta.reportService?.sha256, mods: null, outDir, tmpDir};
try {
  ctx.mods = await loadProduct(root);
  for (const scenario of scenarios) {
    if (only && scenario.id !== only) continue;
    const t0 = performance.now();
    let entry;
    try {
      const value = await scenario.run(ctx);
      entry = {id: scenario.id, title: scenario.title, status: value.status, checks: value.checks,
        evidence: value.evidence, wallMs: Math.round(performance.now() - t0)};
    } catch (error) {
      entry = {id: scenario.id, title: scenario.title, status: 'FAIL', checks: [],
        wallMs: Math.round(performance.now() - t0),
        error: {message: error?.message || String(error), stack: (error?.stack || '').split('\n').slice(0, 8)}};
    }
    result.scenarios.push(entry);
    console.log('[' + entry.status + ']', entry.id, entry.wallMs + 'ms');
    if (entry.status === 'FAIL') {
      const failed = entry.checks.filter((c) => !c.ok).map((c) => c.name);
      console.log('   failed checks:', failed.join(', ') || entry.error?.message || 'unknown');
    }
  }

  // Shortest expected-red repro scripts (run as separate processes against --root).
  if (!only) {
    const reproDir = join(here, 'repro');
    const scratch = join(tmpDir, 'repro');
    mkdirSync(scratch, {recursive: true});
    if (existsSync(reproDir)) {
      const files = readdirSync(reproDir).filter((f) => f.endsWith('.mjs')).sort();
      for (const file of files) {
        const child = spawnSync('node', [join(reproDir, file), '--root', root], {
          encoding: 'utf8', timeout: 120000,
          env: {...process.env, V15_SCRATCH: scratch},
        });
        const stdout = (child.stdout || '').trim();
        const stderr = (child.stderr || '').trim();
        const diagnostic = (stdout.split('\n').filter((x) => x.startsWith('REPRO')).at(-1) ||
          stderr.split('\n').filter(Boolean).at(-1) || '').slice(0, 400);
        const expectedExit = expectMode === 'fixed' ? 0 : 1;
        result.repros.push({file, exitCode: child.status, expectedExit, matched: child.status === expectedExit,
          diagnostic});
        console.log('[repro ' + child.status + ']', file, diagnostic);
      }
    }
  }

  const counts = {};
  for (const s of result.scenarios) counts[s.status] = (counts[s.status] || 0) + 1;
  const baselineMismatches = result.scenarios.filter((s) => BASELINE_EXPECT[s.id] &&
    BASELINE_EXPECT[s.id] !== s.status).map((s) => ({id: s.id, expected: BASELINE_EXPECT[s.id], actual: s.status}));
  const functionalFailures = result.scenarios.filter((s) => !ENVIRONMENT_SCENARIOS.has(s.id) && s.status !== 'PASS')
    .map((s) => s.id);
  const reproMismatches = result.repros.filter((r) => !r.matched).map((r) => r.file);
  result.summary = {
    counts,
    baselineSignatureMatches: baselineMismatches.length === 0,
    baselineMismatches,
    functionalFailures,
    reproMismatches,
    wallMs: Math.round(performance.now() - wallStart),
  };
  const passedAll = functionalFailures.length === 0 && reproMismatches.length === 0;
  result.summary.fixedSignature = passedAll ? 'ALL_GREEN' : 'RED';
  writeFileSync(join(outDir, 'results.json'), JSON.stringify(result, null, 2), 'utf8');
  writeFileSync(join(outDir, 'SUMMARY.md'), renderSummary(result), 'utf8');

  let exitCode = 0;
  if (expectMode === 'baseline') {
    exitCode = baselineMismatches.length === 0 && result.repros.every((r) => r.exitCode === 1) ? 0 : 1;
  } else if (expectMode === 'fixed') {
    exitCode = passedAll ? 0 : 1;
  }
  console.log('summary', JSON.stringify(result.summary));
  console.log('wrote', outDir);
  process.exitCode = exitCode;
} finally {
  try { rmSync(tmpDir, {recursive: true, force: true}); } catch {}
}

function renderSummary(r) {
  const lines = [];
  lines.push('# V15 reports evidence summary (' + r.label + ')');
  lines.push('');
  lines.push('- Generated: ' + r.generatedAt);
  lines.push('- Product: ' + r.product.head + ' (' + (r.product.branch || '?') + '), baseline matches: ' + r.product.baselineMatches);
  lines.push('- Official: ' + (r.official.head || 'unavailable') + ', pinned matches: ' + (r.official.headMatches ?? false));
  lines.push('- Node: ' + r.environment.node + ' on ' + r.environment.osRelease);
  lines.push('- Signature expectation: ' + r.expectation + '; baselineMatches=' + r.summary.baselineSignatureMatches +
    '; fixedSignature=' + r.summary.fixedSignature + '; wallMs=' + r.summary.wallMs);
  lines.push('');
  lines.push('| Scenario | Status | Checks (ok/total) | Failed checks |');
  lines.push('|---|---:|---:|---|');
  for (const s of r.scenarios) {
    const ok = s.checks.filter((c) => c.ok).length;
    const failed = s.checks.filter((c) => !c.ok).map((c) => c.name).join(', ') || s.error?.message || '';
    lines.push('| ' + s.id + ' | ' + s.status + ' | ' + ok + '/' + s.checks.length + ' | ' + failed.replace(/\|/g, '/') + ' |');
  }
  if (r.repros.length) {
    lines.push('');
    lines.push('## Shortest repro scripts');
    lines.push('');
    lines.push('| Script | Exit | Expected | Matched | Diagnostic |');
    lines.push('|---|---:|---:|---|---|');
    for (const x of r.repros) lines.push('| ' + x.file + ' | ' + x.exitCode + ' | ' + x.expectedExit + ' | ' + x.matched + ' | ' + (x.diagnostic || '').replace(/\|/g, '/') + ' |');
  }
  lines.push('');
  return lines.join('\n');
}
