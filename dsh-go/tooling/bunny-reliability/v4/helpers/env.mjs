// SPDX-License-Identifier: AGPL-3.0-only
// V4 review test helpers. Only local doubles, synthetic data and real product
// modules are used. No network, no real credentials, no shipped model calls.
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';

export const V4_ROOT = new URL('../', import.meta.url);
export const DSG = new URL('../../../../', import.meta.url);
export const probe = rel => new URL(rel, DSG).href;
export const runtime = rel => new URL(rel, DSG).href;
export const tmpDir = (label = 'v4') => {
  const base = tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, label + '-'));
};
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export const pct = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
};
export function summarize(values) {
  return { n: values.length, min: pct(values, 0), p50: pct(values, 0.5), p95: pct(values, 0.95),
    p99: pct(values, 0.99), max: pct(values, 1) };
}
export function memorySnapshot() {
  const m = process.memoryUsage();
  return { rss: m.rss, heapUsed: m.heapUsed, heapTotal: m.heapTotal, external: m.external, arrayBuffers: m.arrayBuffers };
}
export const activeResources = () => (typeof process.getActiveResourcesInfo === 'function'
  ? process.getActiveResourcesInfo() : []).slice().sort();
