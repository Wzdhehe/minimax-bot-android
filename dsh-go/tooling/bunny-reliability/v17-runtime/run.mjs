// SPDX-License-Identifier: AGPL-3.0-only
// Offline retest tool for Bunny Android V17 (wake, browser, Ubuntu, soak).
// Every product import resolves under the explicit --root worktree.
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { distribution, medianRange, quantile } from './lib/stats.mjs';

function args(argv) {
  const out = { phase: 'all', seed: 1, warmup: 1, repeats: 5, soakMs: 30 * 60 * 1000, idleMs: 5 * 60 * 1000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (key === 'root') { out.root = next; i++; }
    else if (key === 'out') { out.out = next; i++; }
    else if (key === 'tmp') { out.tmp = next; i++; }
    else if (key === 'phase') { out.phase = next; i++; }
    else if (['seed', 'warmup', 'repeats', 'soakMs', 'idleMs'].includes(key)) { out[key] = Number(next); i++; }
  }
  return out;
}

const opts = args(process.argv.slice(2));
if (!opts.root || !fs.existsSync(path.join(opts.root, 'dsh-go', 'AGENTS.md'))) {
  console.error('usage: node run.mjs --root <absolute-worktree> [--out <dir>] [--phase wake|lifecycle|cleanup|soak|idle|all] [--seed N] [--warmup N] [--repeats N] [--soak-ms N] [--idle-ms N]');
  process.exit(2);
}
const root = path.resolve(opts.root);
if (!path.isAbsolute(opts.root)) console.error('warning: --root was relative; resolved to', root);
const outDir = path.resolve(opts.out || path.join(root, 'docs', 'research', 'v17-runtime', 'raw'));
const tmpDir = path.resolve(opts.tmp || path.join(path.dirname(root), '..', 'tmp', `v17-run-${opts.seed}`));
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(tmpDir, { recursive: true });

const result = {
  meta: {
    tool: 'bunny-reliability/v17-runtime/run.mjs',
    root,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    seed: opts.seed,
    warmup: opts.warmup,
    repeats: opts.repeats,
    startedAt: new Date().toISOString(),
    timeKinds: {
      virtual: 'deterministic scenario clocks (1_800_000_000_000 ms epoch)',
      wall: 'host process wall clock; not Android frame rate or battery proxy',
      static: 'source inspection with file:line anchors',
      inferred: 'derived from source when no runtime could execute',
    },
  },
  phases: {},
};

function checksAll(checks) { return checks.every((c) => c.ok); }

if (opts.phase === 'wake' || opts.phase === 'all') {
  const coldStartPerf = performance.now();
  const wake = await import(pathToFileURL(path.join(root, 'dsh-go/tooling/bunny-reliability/v17-runtime/lib/wake-scenarios.mjs')).href);
  const coldLoadMs = performance.now() - coldStartPerf;
  const scenarios = [];
  for (const scenario of wake.WAKE_SCENARIOS) {
    const rr = await wake.runWakeScenario({ root, scenario, seed: opts.seed, repeats: opts.repeats, warmup: opts.warmup, tmpDir });
    const hostMs = rr.runs.map((r) => r.hostElapsedMs);
    const med = medianRange(runCounter(rr.runs, 'polls'));
    const medInbox = medianRange(runCounter(rr.runs, 'inboxPolls'));
    const perMinPolls = medianRange(rr.runs.map((r) => r.perMinute.polls));
    const perMinInbox = medianRange(rr.runs.map((r) => r.perMinute.inboxPolls));
    const sqlReads = medianRange(rr.runs.map((r) => r.sql.read));
    const sqlWrites = medianRange(rr.runs.map((r) => r.sql.write));
    scenarios.push({
      scenario: scenario.name,
      deterministic: rr.deterministic,
      repeatCount: rr.runs.length,
      coldStart: rr.coldStart,
      representative: rr.runs[0],
      runs: rr.runs,
      summary: {
        polls: med, inboxPolls: medInbox,
        perMinutePolls: perMinPolls, perMinuteInboxPolls: perMinInbox,
        sqlReads, sqlWrites,
        notificationWrites: medianRange(rr.runs.map((r) => r.notification.notificationWrites)),
        hostElapsedMs: { ...distribution(hostMs), quantilesSampleN: hostMs.length },
      },
      checksAllPassed: rr.runs.every((r) => checksAll(r.checks)),
    });
  }
  const sig = await wake.runSignatureProbe();
  result.phases.wake = {
    mode: 'virtual',
    coldImportMs: coldLoadMs,
    notes: [
      'Node handler mirrors: bunny-preview.mjs notifications/inbox handlers; real schedules/task-scheduler/events/reports/permissions modules loaded from --root.',
      'Kotlin mirror: BunnyPolling/BunnyWakePlan/BunnyNotifications/BunnyBackground sync; no Android runtime.',
      're2js fallback hook only when fresh worktree lacks ignored node_modules; see REPORT.md.',
    ],
    scenarios,
    signatureProbe: sig,
  };
}

function runCounter(runs, key) { return runs.map((r) => r[key]); }

// lifecycle and soak phases are appended below by later stages.
if (opts.phase === 'lifecycle' || opts.phase === 'all') {
  const mod = await import(pathToFileURL(path.join(root, 'dsh-go/tooling/bunny-reliability/v17-runtime/lib/lifecycle-scenarios.mjs')).href);
  const lifecycle = await mod.runLifecycleSuite({ root, seed: opts.seed, repeats: opts.repeats, warmup: opts.warmup, tmpDir });
  result.phases.lifecycle = lifecycle;
}
if (opts.phase === 'cleanup') {
  const mod = await import(pathToFileURL(path.join(root, 'dsh-go/tooling/bunny-reliability/v17-runtime/lib/permission-cleanup.mjs')).href);
  result.phases.cleanup = await mod.verifyCleanup({ root, tmpDir });
}
if (opts.phase === 'soak' || opts.phase === 'all') {
  const mod = await import(pathToFileURL(path.join(root, 'dsh-go/tooling/bunny-reliability/v17-runtime/lib/soak.mjs')).href);
  const soak = await mod.runSoakSuite({ root, seed: opts.seed, repeats: opts.repeats, warmup: opts.warmup, tmpDir, soakMs: opts.soakMs, idleMs: opts.idleMs, outDir });
  result.phases.soak = soak;
}
if (opts.phase === 'idle') {
  const mod = await import(pathToFileURL(path.join(root, 'dsh-go/tooling/bunny-reliability/v17-runtime/lib/soak.mjs')).href);
  const idle = await mod.runSoakSingle({ root, seed: opts.seed, mode: 'idle', durationMs: opts.idleMs, tmpDir, outDir, jsonlName: 'soak-idle-minute-samples.jsonl' });
  result.phases.idle = idle;
}

result.meta.finishedAt = new Date().toISOString();
const outFile = path.join(outDir, opts.phase === 'all' ? 'v17-all.json' : `v17-${opts.phase}.json`);
fs.writeFileSync(outFile, JSON.stringify(result, null, 1));
console.log('wrote', outFile);
for (const [name, phase] of Object.entries(result.phases)) {
  if (name === 'wake') {
    for (const s of phase.scenarios) console.log('wake', s.scenario, 'deterministic=' + s.deterministic, 'polls/min=' + s.summary.perMinutePolls.median, 'inbox/min=' + s.summary.perMinuteInboxPolls.median, 'sqlR=' + s.summary.sqlReads.median, 'sqlW=' + s.summary.sqlWrites.median, 'checks=' + (s.checksAllPassed ? 'OK' : 'FAIL'));
    console.log('wake signature', phase.signatureProbe.checks.every((c) => c.ok) ? 'OK' : 'FAIL', 'coldImportMs=' + phase.coldImportMs.toFixed(1));
  } else if (name === 'lifecycle') {
    for (const s of phase.scenarios) console.log('lifecycle', s.name, 'deterministic=' + s.deterministic, 'expectations=' + ((s.failedChecks?.length ?? 0) === 0 ? 'OK' : 'FAIL'), 'findings=' + (s.findings?.length ?? 0));
  } else if (name === 'cleanup') {
    console.log('cleanup checks', phase.checks.every((c) => c.ok) ? 'OK' : 'FAIL', JSON.stringify(phase.counts));
  } else if (name === 'soak') {
    console.log('soak completed', Boolean(phase.completed), 'wallMs', phase.wallMs);
  } else if (name === 'idle') {
    console.log('idle completed actualMs', phase.actualMs, 'samples', phase.samples?.length ?? 0);
  }
}
