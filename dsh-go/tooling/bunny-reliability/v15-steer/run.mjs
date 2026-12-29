#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V15 main-chat steering QA entry. Run from any directory; --root selects the
// independent product worktree under test and --out receives the evidence.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import {
  loadProduct, createLogicalClock, collectMetrics,
} from './lib/harness.mjs';
import {
  createTargetScenarios, runTargetScenario, createGuardScenarios,
} from './lib/scenarios.mjs';
import { runGuards } from './lib/guards.mjs';
import { runStaticChecks, OFFICIAL_SHA, V14_BASELINE_SHA } from './static-checks.mjs';

function parseArgs(argv) {
  const args = {root: '/workspace/v15/steer', out: null, officialRoot: '/workspace/v14/official-src',
    label: 'V14-baseline', expect: 'baseline'};
  for (let i = 2; i < argv.length; i++) {
    const key = argv[i];
    const next = argv[i + 1];
    if (key === '--root') { args.root = path.resolve(next); i++; }
    else if (key === '--out') { args.out = path.resolve(next); i++; }
    else if (key === '--official-root') { args.officialRoot = path.resolve(next); i++; }
    else if (key === '--label') { args.label = next; i++; }
    else if (key === '--expect') { args.expect = next; i++; }
    else if (key === '--help' || key === '-h') { args.help = true; }
  }
  return args;
}

function git(root, ...args) {
  try { return execFileSync('git', ['-C', root, ...args], {encoding: 'utf8'}).trim(); }
  catch { return null; }
}

function isoNow() { return new Date().toISOString(); }

function summarize(target, guards, statics, args, rootInfo) {
  const targetPass = target.filter(item => item.status === 'PASS').length;
  const targetFail = target.filter(item => item.status === 'FAIL').length;
  const guardPass = guards.filter(item => item.status === 'PASS').length;
  const guardFail = guards.filter(item => item.status === 'FAIL').length;
  const localStaticPass = statics.local.filter(item => item.status === 'PASS').length;
  const officialPass = statics.official.filter(item => item.status === 'PASS').length;
  return {
    label: args.label, expect: args.expect,
    root: args.root, head: rootInfo.head, branch: rootInfo.branch,
    officialRoot: args.officialRoot, officialHead: statics.officialHead,
    officialExpected: OFFICIAL_SHA, v14Baseline: V14_BASELINE_SHA,
    target: {total: target.length, pass: targetPass, fail: targetFail},
    guards: {total: guards.length, pass: guardPass, fail: guardFail},
    static: {
      localTotal: statics.local.length, localPass: localStaticPass,
      officialTotal: statics.official.length, officialPass,
      officialShaMatches: statics.officialShaMatches,
    },
    acceptance: targetFail === 0 && guardFail === 0 ? 'PASS' : 'FAIL',
  };
}

function markdownSummary(result) {
  const lines = [];
  lines.push('# V15 main-chat steering QA summary');
  lines.push('');
  lines.push('- Label: ' + result.meta.label);
  lines.push('- Root: ' + result.meta.root);
  lines.push('- Head: ' + (result.meta.rootInfo.head ?? 'unknown'));
  lines.push('- Branch: ' + (result.meta.rootInfo.branch ?? 'unknown'));
  lines.push('- Node: ' + result.meta.environment.node);
  lines.push('- Platform: ' + result.meta.environment.platform + ' ' + result.meta.environment.arch);
  lines.push('- Generated: ' + result.meta.generatedAt);
  lines.push('- Official: ' + result.meta.officialRoot + ' @ ' + (result.static.officialHead ?? 'unknown') +
    ' (expected ' + OFFICIAL_SHA + ', match=' + result.static.officialShaMatches + ')');
  lines.push('');
  lines.push('## Target steering matrix');
  lines.push('');
  lines.push('| Scenario | Status | Failed checks |');
  lines.push('|---|---|---|');
  for (const item of result.target) {
    const failed = item.evaluation?.checks?.filter(check => !check.ok).map(check => check.name).join(', ') ?? '';
    lines.push('| ' + item.id + ' | ' + item.status + ' | ' + failed + ' |');
  }
  lines.push('');
  lines.push('## Guard invariants');
  lines.push('');
  lines.push('| Guard | Status | Failed checks |');
  lines.push('|---|---|---|');
  for (const item of result.guards) {
    const failed = item.checks.filter(check => !check.ok).map(check => check.name).join(', ');
    lines.push('| ' + item.id + ' | ' + item.status + ' | ' + failed + ' |');
  }
  lines.push('');
  lines.push('## Static anchors');
  lines.push('');
  lines.push('- Local: ' + result.static.summary.localPass + '/' + result.static.summary.localTotal);
  lines.push('- Official: ' + result.static.summary.officialPass + '/' + result.static.summary.officialTotal);
  lines.push('- Official SHA matches: ' + result.static.officialShaMatches);
  for (const item of result.static.local.filter(anchor => anchor.status !== 'PASS')) {
    lines.push('- LOCAL FAIL ' + item.id + ': ' + (item.error ?? 'pattern missing'));
  }
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    console.log('Usage: node run.mjs --root <worktree> --out <dir> [--label V14-baseline] [--official-root <dir>] [--expect baseline|fixed]');
    return;
  }
  if (!args.out) args.out = path.join(args.root, 'docs/research/v15-steer/evidence');
  mkdirSync(args.out, {recursive: true});
  const rootInfo = {head: git(args.root, 'rev-parse', 'HEAD'), branch: git(args.root, 'branch', '--show-current')};
  const hasCommand = name => {
    try { execFileSync('which', [name], {stdio: 'ignore'}); return true; } catch { return false; }
  };
  const product = await loadProduct(args.root);
  const staticChecks = runStaticChecks({root: args.root, officialRoot: args.officialRoot, officialSha: OFFICIAL_SHA});
  const target = [];
  for (const scenario of createTargetScenarios()) {
    const started = Date.now();
    try {
      const result = await runTargetScenario(product, scenario);
      result.hostElapsedMs = Date.now() - started;
      target.push(result);
    } catch (error) {
      target.push({
        id: scenario.id, kind: 'target', phase: scenario.phase, phaseLabel: scenario.phaseLabel,
        injection: scenario.injection, description: scenario.description,
        status: 'FAIL', error: error?.stack ?? error?.message ?? String(error),
        evaluation: {passed: false, checks: [{name: 'scenario_error', ok: false,
          expected: 'no exception', actual: error?.message ?? String(error)}]},
        hostElapsedMs: Date.now() - started,
      });
    }
  }
  let guards = [];
  try {
    guards = await runGuards(product);
  } catch (error) {
    guards = [{
      id: 'guard/runner', kind: 'guard', status: 'FAIL',
      label: 'guard runner', checks: [{name: 'runner_error', ok: false,
        expected: 'all guards complete', actual: error?.stack ?? error?.message ?? String(error)}],
    }];
  }
  const meta = {
    label: args.label, expect: args.expect,
    generatedAt: isoNow(),
    root: args.root, rootInfo,
    officialRoot: args.officialRoot,
    environment: {
      node: process.version, platform: process.platform, arch: os.arch(),
      nodeBinary: process.execPath, cpus: os.cpus()?.length ?? null,
      tools: {flutter: hasCommand('flutter'), dart: hasCommand('dart'), java: hasCommand('java'),
        gradle: hasCommand('gradle'), adb: hasCommand('adb')},
      previewArtifactsPresent: ['runtime.mjs', 'libmbot_sqlite_probe.so', 'wrapper.cjs'].map(name => ({name,
        found: existsSync(path.join(args.root, 'dsh-go', 'tooling', 'android-node-probe', name)) ||
          existsSync(path.join(args.root, 'dsh-go', 'runtime', name))})),
      officialNodeModulesPresent: existsSync(path.join(args.officialRoot, 'node_modules')),
      note: 'Logical clock for event ordering; hostElapsedMs is wall clock in this sandbox.',
    },
    command: 'node ' + path.basename(process.argv[1]) + ' --root ' + args.root +
      ' --out ' + args.out + ' --label ' + args.label + ' --expect ' + args.expect,
  };
  const summary = summarize(target, guards, staticChecks, args, rootInfo);
  const elapsed = target.map(item => item.hostElapsedMs).filter(Number.isFinite).sort((a, b) => a - b);
  const performance = {
    hostWallMs: {
      samples: elapsed.length,
      total: elapsed.reduce((sum, value) => sum + value, 0),
      median: elapsed.length ? elapsed[Math.floor(elapsed.length / 2)] : null,
      min: elapsed[0] ?? null,
      max: elapsed[elapsed.length - 1] ?? null,
    },
    simulatedClock: 'logical clock increments 1ms per timestamp; gates synchronise phase transitions',
    realDevice: 'NOT_RUN',
  };
  const limitations = [
    {status: 'BLOCKED', item: 'Flutter/Android 宿主与真机：沙箱无 flutter/dart/java/gradle/adb（见 meta.environment.tools）'},
    {status: 'BLOCKED', item: 'Android ARM64 BUNNY_PREVIEW=true 真机调用链：无构建产物/设备，且不构建发布 APK'},
    {status: 'BLOCKED', item: '完整 Linux Preview socketpair HTTP 服务：工作区缺少已构建的 runtime.mjs / libmbot_sqlite_probe.so / wrapper.cjs'},
    {status: 'BLOCKED', item: '官方 TypeScript 动态测试：固定只读快照 /workspace/v14/official-src 无 workspace node_modules/构建结果，官方侧仅静态源码对照'},
    {status: 'NOT_RUN', item: '真实账号、真实模型、付费调用、外部消息、真机或发布 APK：按任务约定不执行'},
    {status: 'NOT_RUN', item: args.label === 'V14-baseline' ? 'V15 被测 SHA 复测：尚未收到 V15 固定 SHA；收到后以同一夹具与场景矩阵复测' : '其他未知候选版本'},
  ];
  const result = {
    schema: 'v15-steer-result-v1', meta, summary, static: staticChecks,
    performance, limitations, target, guards, guardCatalog: createGuardScenarios(),
  };
  writeFileSync(path.join(args.out, 'results.json'), JSON.stringify(result, null, 2));
  writeFileSync(path.join(args.out, 'SUMMARY.md'), markdownSummary(result));
  console.log(JSON.stringify(summary, null, 2));
  console.log('WROTE ' + path.join(args.out, 'results.json'));
  const guardOk = summary.guards.fail === 0;
  const staticOk = summary.static.localPass === summary.static.localTotal;
  let ok = guardOk && staticOk;
  if (args.expect === 'fixed') ok = ok && summary.target.fail === 0;
  if (args.expect === 'baseline') ok = ok && summary.target.pass === 0;
  if (!ok) process.exitCode = 1;
}

main().catch(error => {
  console.error(error?.stack ?? error);
  process.exitCode = 1;
});
