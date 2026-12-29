#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Summarize v14-soak three-arm output (bounded, no-cleanup, empty).
import fs from 'node:fs';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map(a => {
  const i = a.indexOf('=');
  return i < 0 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
}));
const dir = path.resolve(String(args.dir || '.'));
const outFile = args.out ? path.resolve(String(args.out)) : null;
const tags = ['bounded', 'no-cleanup', 'empty'];
const stat = values => {
  const v = values.filter(x => typeof x === 'number').slice().sort((a, b) => a - b);
  if (!v.length) return null;
  const q = p => v[Math.min(v.length - 1, Math.floor(p * (v.length - 1)))];
  return { min: v[0], q1: q(0.25), median: q(0.5), q3: q(0.75), max: v[v.length - 1] };
};
const arms = {};
for (const tag of tags) {
  const segFiles = fs.readdirSync(dir).filter(f => f.startsWith(tag + '-seg') && f.endsWith('.json')).sort();
  const segments = segFiles.map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  const samplesFile = path.join(dir, tag + '-samples.jsonl');
  const samples = fs.existsSync(samplesFile) ? fs.readFileSync(samplesFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  const feats = {};
  for (const s of segments) for (const [k, v] of Object.entries(s.features || {})) feats[k] = (feats[k] || 0) + v;
  const lastSeg = segments[segments.length - 1] || {};
  arms[tag] = {
    segments: segments.length,
    actualMs: segments.reduce((a, s) => a + (s.actualMs || 0), 0),
    iterations: segments.reduce((a, s) => a + (s.iterations || 0), 0),
    errors: segments.reduce((a, s) => a + (s.errors || 0), 0),
    fatal: segments.map(s => s.fatal).filter(Boolean),
    startedAt: segments[0]?.startedAt ?? null,
    endedAt: lastSeg.endedAt ?? null,
    wallSpanMs: (lastSeg.endedAt ?? 0) - (segments[0]?.startedAt ?? 0),
    secretChecks: segments.reduce((a, s) => a + (s.secretChecks || 0), 0),
    secretLeaks: segments.reduce((a, s) => a + (s.secretLeaks || 0), 0),
    recoveredAtStart: segments.reduce((a, s) => a + (s.recoveredAtStart || 0), 0),
    recoveredAcrossSegments: segments.reduce((a, s) => a + (s.recoveredAcrossSegments || 0), 0),
    features: feats,
    approvalsFinal: lastSeg.approvals || null,
    sqliteMax: {
      dbBytes: Math.max(0, ...samples.map(s => s.sqlite?.dbBytes || 0)),
      walBytes: Math.max(0, ...samples.map(s => s.sqlite?.walBytes || 0)),
      shmBytes: Math.max(0, ...samples.map(s => s.sqlite?.shmBytes || 0)),
    },
    fixtureFinal: lastSeg.fixture || null,
    sampleCount: samples.length,
    sampleStats: {
      rssAfterGc: stat(samples.map(s => s.rssAfterGc)),
      heapUsedAfterGc: stat(samples.map(s => s.heapUsedAfterGc)),
      heapUsedBeforeGc: stat(samples.map(s => s.heapUsedBeforeGc)),
      externalAfterGc: stat(samples.map(s => s.externalAfterGc)),
      arrayBuffersAfterGc: stat(samples.map(s => s.arrayBuffersAfterGc)),
      externalBeforeGc: stat(samples.map(s => s.externalBeforeGc)),
      arrayBuffersBeforeGc: stat(samples.map(s => s.arrayBuffersBeforeGc)),
      fdCount: stat(samples.map(s => s.fdCount)),
      activeResources: stat(samples.map(s => s.activeResources)),
      approvalsTotal: stat(samples.map(s => s.approvals?.total)),
      fixtureRetainedRows: stat(samples.map(s => s.fixture?.retainedRows)),
    },
    firstSample: samples[0] ? { at: samples[0].at, rss: samples[0].rssAfterGc, heap: samples[0].heapUsedAfterGc, external: samples[0].externalAfterGc, arrayBuffers: samples[0].arrayBuffersAfterGc, fd: samples[0].fdCount, active: samples[0].activeResources, sqlite: samples[0].sqlite, approvals: samples[0].approvals, fixture: samples[0].fixture } : null,
    lastSample: samples.length ? (() => { const s = samples[samples.length - 1]; return { at: s.at, rss: s.rssAfterGc, heap: s.heapUsedAfterGc, external: s.externalAfterGc, arrayBuffers: s.arrayBuffersAfterGc, fd: s.fdCount, active: s.activeResources, sqlite: s.sqlite, approvals: s.approvals, fixture: s.fixture }; })() : null,
    fdValues: [...new Set(samples.map(s => s.fdCount))].sort((a, b) => a - b),
    activeResourceValues: [...new Set(samples.map(s => s.activeResources))].sort((a, b) => a - b),
    sqliteFiles: fs.existsSync(path.join(dir, tag + '.sqlite')) ? { dbBytes: fs.statSync(path.join(dir, tag + '.sqlite')).size, walBytes: fs.existsSync(path.join(dir, tag + '.sqlite-wal')) ? fs.statSync(path.join(dir, tag + '.sqlite-wal')).size : 0 } : null,
  };
}
const result = { dir, generatedAt: new Date().toISOString(), arms };
if (outFile) fs.writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
