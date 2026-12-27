// SPDX-License-Identifier: AGPL-3.0-only
// V6 reliability tooling helpers. Synthetic data, local doubles and real
// product modules only: no network, no credentials, no shipped model calls.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const V6_ROOT = new URL('../', import.meta.url);
export const DSG = new URL('../../../../', import.meta.url);
export const probe = rel => new URL('tooling/android-node-probe/' + rel, DSG).href;
export const runtime = rel => new URL('runtime/minimax-bot-host/' + rel, DSG).href;
export const v3 = rel => new URL('tooling/bunny-reliability/v3/' + rel, DSG).href;

export function runsDir() {
  const raw = process.env.V6_RUNS;
  const dir = raw ? path.resolve(raw) : path.join(os.tmpdir(), 'bunny-reliability-v6');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
export const resultsDir = () => { const d = path.join(runsDir(), 'results'); fs.mkdirSync(d, { recursive: true }); return d; };

let tmpSeq = 0;
export function tmpDir(label = 'v6') {
  const base = path.join(runsDir(), 'tmp');
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, label + '-'));
}
export function writeResult(name, value) {
  const file = path.join(resultsDir(), name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
  return file;
}
export function readResult(name, fallback = null) {
  const file = path.join(resultsDir(), name);
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await Promise.resolve(); };

export function pct(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
}
export function summarize(values) {
  return { n: values.length, min: pct(values, 0), p50: pct(values, 0.5), p95: pct(values, 0.95),
    p99: pct(values, 0.99), max: pct(values, 1), mean: values.length ? +(values.reduce((a, b) => a + b, 0) / values.length).toFixed(3) : null };
}
export const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
export function linearSlope(points) {
  // points: [[x, y], ...] least-squares slope (units: y per x).
  const n = points.length;
  if (n < 2) return null;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [x, y] of points) { sx += x; sy += y; sxx += x * x; sxy += x * y; }
  const den = n * sxx - sx * sx;
  return den === 0 ? null : (n * sxy - sx * sy) / den;
}
export function quartileMeans(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const q = Math.max(1, Math.floor(sorted.length / 4));
  const avg = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  return { first: avg(sorted.slice(0, q)), second: avg(sorted.slice(q, 2 * q)),
    third: avg(sorted.slice(2 * q, 3 * q)), last: avg(sorted.slice(-q)) };
}

export function memorySnapshot() {
  const m = process.memoryUsage();
  return { rss: m.rss, heapUsed: m.heapUsed, heapTotal: m.heapTotal, external: m.external, arrayBuffers: m.arrayBuffers };
}
export const activeResources = () => (typeof process.getActiveResourcesInfo === 'function'
  ? process.getActiveResourcesInfo() : []).slice().sort();
export const activeRequests = () => (process._getActiveRequests?.() ?? []).length;
export const activeHandles = () => (process._getActiveHandles?.() ?? []).length;
export function fdCount() {
  try { return fs.readdirSync('/proc/self/fd').length - 1; } catch { return null; }
}
export function cpuSample() {
  const c = process.cpuUsage();
  return { userMs: Math.round(c.user / 1000), systemMs: Math.round(c.system / 1000) };
}
export const isoNow = () => new Date().toISOString();

export function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (const a of argv) {
    if (!a.startsWith('--')) continue;
    const i = a.indexOf('=');
    if (i === -1) out[a.slice(2)] = true; else out[a.slice(2, i)] = a.slice(i + 1);
  }
  return out;
}

export function gcIfAvailable() {
  if (typeof globalThis.gc === 'function') { globalThis.gc(); return true; }
  return false;
}

export function readJsonFile(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
export function fileSize(file) { try { return fs.statSync(file).size; } catch { return 0; } }
