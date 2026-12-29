#!/usr/bin/env node
// Runs the V14 display timing scenarios with a controlled virtual clock.
// Usage: node measure.mjs [--root <product-root>] [--out <dir>] [--runs 5] [--warmup 1] [--seed 20261229]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadSourceFacts, sha256 } from './lib/source.mjs';
import { SCENARIOS, executeScenario } from './lib/scenarios.mjs';

function parseArgs(argv) {
  const out = { runs: 5, warmup: 1, seed: 20261229, root: null, out: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') out.root = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--runs') out.runs = Number(argv[++i]);
    else if (a === '--warmup') out.warmup = Number(argv[++i]);
    else if (a === '--seed') out.seed = Number(argv[++i]);
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node measure.mjs [--root <product-root>] [--out <dir>] [--runs 5] [--warmup 1] [--seed 20261229]');
      process.exit(0);
    } else throw new Error('unknown argument ' + a);
  }
  return out;
}

function median(values) {
  const a = [...values].sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

function stats(values) {
  const clean = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!clean.length) return { median: null, min: null, max: null, values: [] };
  return {
    median: Number(median(clean).toFixed(3)),
    min: Number(Math.min(...clean).toFixed(3)),
    max: Number(Math.max(...clean).toFixed(3)),
    values: clean.map((v) => Number(v.toFixed(3))),
  };
}

function pickMetrics(run) {
  const s = run.summary;
  const t = s.timers;
  return {
    highRefreshMs: s.highRefreshMs,
    frames: s.frames,
    activityFrames: s.activityFrames,
    modeAttributeWrites: s.native.modeAttributeWrites,
    applyCalls: s.native.applyCalls,
    applyNoops: s.native.applyNoops,
    highRefreshSessionCount: s.highRefreshSessionCount,
    setRefreshRateModeCalls: s.channelCounts.setRefreshRateMode,
    setFrameActiveTrueCalls: s.channelCounts.setFrameActiveTrue,
    setFrameActiveFalseCalls: s.channelCounts.setFrameActiveFalse,
    appTimersCreated: t.appTimersCreated,
    refreshRateIdleTimersCreated: t.byOwner.refreshRateIdle?.created ?? 0,
    refreshRateIdleTimersCancelled: t.byOwner.refreshRateIdle?.cancelled ?? 0,
    thinkingCycleTimersCreated: t.byOwner.thinkingCycle?.created ?? 0,
    frameworkCursorTimersCreated: t.byOwner.frameworkCursor?.created ?? 0,
    peakActiveTimers: t.peakActive,
    activeTimersAtEnd: t.activeAtEnd,
    motionFrames: s.motion.frames ?? 0,
    motionCyclesStarted: s.motion.cyclesStarted ?? 0,
    motionStops: s.motion.stops ?? 0,
    lastFrameMs: run.lastFrameMs,
    lastActivityFrameMs: run.lastActivityFrameMs,
    tailHighAfterLastFrameMs: run.tailHighAfterLastFrameMs,
    wallMs: run.wallMs,
  };
}

function compactCanonical(run) {
  const s = run.summary;
  return {
    scenario: run.scenario,
    description: run.description,
    horizonMs: run.horizonMs,
    variant: run.variant,
    config: s.config,
    highRefreshMs: s.highRefreshMs,
    highRefreshSessions: s.highRefreshSessions,
    windows: run.windows,
    frames: s.frames,
    activityFrames: s.activityFrames,
    framesByKind: s.framesByKind,
    channelCounts: s.channelCounts,
    channelLog: s.channelLog,
    native: s.native,
    service: s.service,
    timers: s.timers,
    motion: s.motion,
    lastFrameMs: run.lastFrameMs,
    lastActivityFrameMs: run.lastActivityFrameMs,
    tailHighAfterLastFrameMs: run.tailHighAfterLastFrameMs,
    wallMs: run.wallMs,
  };
}

function environment(facts, outDir) {
  let head = null;
  try {
    head = execFileSync('git', ['-C', facts.root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    head = null;
  }
  let status = null;
  try {
    status = execFileSync('git', ['-C', facts.root, 'status', '--short'], { encoding: 'utf8' }).trim();
  } catch {
    status = null;
  }
  return {
    testedAtUtc: new Date().toISOString(),
    host: {
      platform: process.platform,
      arch: process.arch,
      release: os.release(),
      node: process.version,
      python: (() => {
        try {
          return execFileSync('python3', ['--version'], { encoding: 'utf8' }).trim();
        } catch {
          return null;
        }
      })(),
      cpuModel: os.cpus()?.[0]?.model ?? null,
      logicalCpus: os.cpus()?.length ?? null,
      totalMemBytes: os.totalmem(),
    },
    productRoot: '<PRODUCT_ROOT>',
    productHead: head,
    productStatusShort: status,
    sourceDigest: facts.sourceDigest,
    files: facts.files,
    constants: facts.constants,
    flags: facts.flags,
    keyLines: facts.keyLines,
    flutterTest: facts.flutterTest,
    note: 'Virtual-clock host measurements only. They are not phone FPS, wakeups, or battery drain.',
  };
}

const args = parseArgs(process.argv);
const facts = loadSourceFacts(args.root);
const toolingDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const outDir = args.out ? path.resolve(args.out) : path.join(toolingDir, 'evidence');

const variants = ['source', 'conservative', 'activity-scoped'];
const idle450Scenarios = ['cursor-focused-static', 'static-thinking', 'scroll-fling', 'fast-gestures'];
const scenarioIds = Object.keys(SCENARIOS);
const results = [];
const started = process.hrtime.bigint();

for (const variant of [...variants, 'idle-450']) {
  const ids = variant === 'idle-450' ? idle450Scenarios : scenarioIds;
  for (const id of ids) {
    // warm-up (jittered) then measured runs with per-run seed and 2ms event jitter
    for (let w = 0; w < args.warmup; w++) {
      executeScenario(id, { facts, variant, jitterUs: 2000, seed: args.seed + w * 7919 });
    }
    const runs = [];
    for (let i = 0; i < args.runs; i++) {
      runs.push(
        executeScenario(id, {
          facts,
          variant,
          jitterUs: 2000,
          seed: args.seed + 1000 + i * 1009,
        }),
      );
    }
    const metricRows = runs.map(pickMetrics);
    const keys = Object.keys(metricRows[0]);
    const agg = {};
    for (const k of keys) agg[k] = stats(metricRows.map((r) => r[k]));
    const windowNames = Object.keys(runs[0].windows);
    const windows = {};
    for (const wn of windowNames) {
      windows[wn] = {
        startMs: runs[0].windows[wn].startMs,
        endMs: runs[0].windows[wn].endMs,
        highRefreshMs: stats(runs.map((r) => r.windows[wn].highRefreshMs)),
        frames: stats(runs.map((r) => r.windows[wn].frames)),
      };
    }
    const canonical = executeScenario(id, { facts, variant, jitterUs: 0, seed: args.seed });
    results.push({
      scenario: id,
      variant,
      description: SCENARIOS[id].description,
      horizonMs: SCENARIOS[id].horizonMs,
      simulatedMs: SCENARIOS[id].horizonMs,
      stats: agg,
      windows,
      canonical: compactCanonical(canonical),
    });
    console.log(
      variant.padEnd(15),
      id.padEnd(32),
      'high=' + agg.highRefreshMs.median.toFixed(1) + ' [' + agg.highRefreshMs.min.toFixed(1) + ',' + agg.highRefreshMs.max.toFixed(1) + ']',
      'writes=' + agg.modeAttributeWrites.median,
      'timers=' + agg.appTimersCreated.median,
      'wallMs=' + agg.wallMs.median,
    );
  }
}

const totalWallMs = Number(process.hrtime.bigint() - started) / 1e6;
const frameworkPath = path.join(toolingDir, 'fixtures', 'flutter-framework-facts.json');
const framework = fs.existsSync(frameworkPath) ? JSON.parse(fs.readFileSync(frameworkPath, 'utf8')) : null;
const output = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  toolVersions: { node: process.version, measureScript: 'v14-display/measure.mjs' },
  runsPerScenario: args.runs,
  warmupRunsPerScenario: args.warmup,
  jitterUs: 2000,
  seed: args.seed,
  totalWallMs: Number(totalWallMs.toFixed(1)),
  environment: environment(facts, outDir),
  frameworkFactsSha256: fs.existsSync(frameworkPath) ? sha256(fs.readFileSync(frameworkPath)) : null,
  frameworkFacts: framework,
  results,
};

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'measurements.json'), JSON.stringify(output, null, 2));
fs.writeFileSync(path.join(outDir, 'source-facts.json'), JSON.stringify({ ...facts, root: '<PRODUCT_ROOT>' }, null, 2));
console.log('wrote', path.join(outDir, 'measurements.json'), 'totalWallMs=' + output.totalWallMs);
