// SPDX-License-Identifier: AGPL-3.0-only
// Post-run analysis for V6 soak tracks. Reads samples.jsonl (and summary.json)
// and reports warm-up/stable windows, quartile means, least-squares slopes and
// GC-retained values. It never changes raw samples.
// Usage: node tools/analyze-soak.mjs [--dir=soak/trackA-120m] [--label=x] [--out=file.json] [--warmupFrac=0.15]
import fs from 'node:fs';
import path from 'node:path';
import { runsDir, linearSlope, quartileMeans, mean, parseArgs } from '../helpers/env.mjs';

const args = parseArgs();
const label = args.label || args.dir || 'trackA-120m';
const dir = args.dir ? path.resolve(args.dir) : path.join(runsDir(), 'soak', label);
const warmupFrac = Number(args.warmupFrac ?? 0.15);

function readSamples(dirPath) {
  const file = path.join(dirPath, 'samples.jsonl');
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}
function series(rows, get) { return rows.map(get).map(v => v === null || v === undefined ? null : v); }
function stats(rows) {
  const n = rows.length;
  const skip = Math.min(Math.max(1, Math.floor(n * warmupFrac)), Math.max(0, n - 2));
  const cold = rows.slice(0, skip);
  const steady = rows.slice(skip);
  const keys = ['rss', 'heapUsed', 'heapTotal', 'external', 'arrayBuffers', 'fds', 'dbTotalBytes', 'gcRss', 'gcHeapUsed', 'loopDelayMeanMs', 'loopDelayMaxMs', 'cpuPercentOneCore', 'activeResources', 'rounds'];
  const out = { samples: n, warmupSkipped: skip, coldFirst: cold[0] ? { at: cold[0].at, }
: null, series: {} };
  for (const key of keys) {
    const all = rows.map(r => r[key]).filter(v => typeof v === 'number' && Number.isFinite(v));
    const st = steady.map(r => r[key]).filter(v => typeof v === 'number' && Number.isFinite(v));
    if (!all.length) continue;
    const pts = steady.filter(r => typeof r[key] === 'number' && Number.isFinite(r[key]) && typeof r.elapsedMs === 'number')
      .map(r => [r.elapsedMs / 3600000, r[key]]); // x in hours
    const slopePerHour = pts.length > 2 ? linearSlope(pts) : null;
    const roundsPts = steady.filter(r => typeof r[key] === 'number' && typeof r.rounds === 'number' && r.rounds > 0)
      .map(r => [r.rounds / 1000, r[key]]);
    const slopePer1000Rounds = roundsPts.length > 2 ? linearSlope(roundsPts) : null;
    const q = quartileMeans(st);
    out.series[key] = {
      first: all[0], last: all[all.length - 1], min: Math.min(...all), max: Math.max(...all),
      steadyMean: st.length ? +mean(st).toFixed(3) : null,
      steadyQuartiles: q ? { first: +q.first.toFixed(3), second: +q.second.toFixed(3), third: +q.third.toFixed(3), last: +q.last.toFixed(3) } : null,
      slopePerHour: slopePerHour === null ? null : +slopePerHour.toFixed(3),
      slopePer1000Rounds: slopePer1000Rounds === null ? null : +slopePer1000Rounds.toFixed(3),
    };
  }
  out.hours = n > 1 ? +(((rows[rows.length - 1].elapsedMs - rows[0].elapsedMs) / 3600000)).toFixed(3) : 0;
  out.rounds = rows[rows.length - 1].rounds;
  out.lastCounters = rows[rows.length - 1].counters ?? null;
  out.firstAt = rows[0].at;
  out.lastAt = rows[rows.length - 1].at;
  return out;
}

const samples = readSamples(dir);
const isTrackB = label === 'trackB' || args.track === 'B';
if (!samples && !isTrackB) { console.error('no samples.jsonl in ' + dir); process.exit(2); }
const summaryFile = path.join(dir, 'summary.json');
const summary = fs.existsSync(summaryFile) ? JSON.parse(fs.readFileSync(summaryFile, 'utf8')) : null;

// Track B: aggregate independent segment runs when asked for the parent dir.
function segmentsAnalysis() {
  const soakRoot = path.join(runsDir(), 'soak');
  const dirs = fs.readdirSync(soakRoot).filter(d => /^trackB-seg-\d+$/.test(d)).sort();
  const rows = [];
  for (const d of dirs) {
    const sf = path.join(soakRoot, d, 'summary.json');
    if (!fs.existsSync(sf)) continue;
    const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
    rows.push({ segment: d, minutes: s.minutesActual, rounds: s.rounds, errors: s.errorCount, finalRss: s.finalRss, peakRss: s.peakRss,
      finalHeap: s.finalHeap, finalGcRss: s.finalGcRss, finalGcHeap: s.finalGcHeap, maxLoopDelayMs: s.maxLoopDelayMs, dbMainBytes: s.db?.mainBytes });
  }
  const f = key => rows.map(r => r[key]).filter(v => typeof v === 'number');
  const st = arr => arr.length ? { min: Math.min(...arr), median: [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)], mean: +mean(arr).toFixed(1), max: Math.max(...arr), slopePerSegment: arr.length > 2 ? +(linearSlope(arr.map((v, i) => [i, v])) ?? 0).toFixed(2) : null } : null;
  return { segments: rows.length, errors: rows.reduce((a, r) => a + (r.errors || 0), 0), totalRounds: rows.reduce((a, r) => a + r.rounds, 0),
    totalMinutes: +rows.reduce((a, r) => a + r.minutes, 0).toFixed(1),
    finalRss: st(f('finalRss')), finalGcRss: st(f('finalGcRss')), finalHeap: st(f('finalHeap')), finalGcHeap: st(f('finalGcHeap')),
    peakRss: st(f('peakRss')), roundsPerSegment: st(f('rounds')), perSegment: rows };
}

const result = { generatedAt: new Date().toISOString(), label, dir, warmupFrac, sampleStats: samples ? stats(samples) : null, summary: summary ? {
  rounds: summary.rounds, minutesActual: summary.minutesActual, errorCount: summary.errorCount, peakRss: summary.peakRss, finalRss: summary.finalRss,
  finalHeap: summary.finalHeap, finalGcRss: summary.finalGcRss, maxLoopDelayMs: summary.maxLoopDelayMs, db: summary.db, counters: summary.counters,
} : null };
if (isTrackB) result.segments = segmentsAnalysis();

const out = args.out ? path.resolve(args.out) : null;
if (out) { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(result, null, 2)); }
console.log(JSON.stringify(result, null, 2));
