// SPDX-License-Identifier: AGPL-3.0-only
import {performance} from 'node:perf_hooks';
import {createHash} from 'node:crypto';

export const nowMs = () => performance.now();
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const bytes = value => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value));
export function median(values) {
  const a = [...values].sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
export function round(n, digits = 2) {
  if (n === null || n === undefined || Number.isNaN(n)) return null;
  return Number(n.toFixed(digits));
}
export function summarize(values) {
  const clean = values.filter(v => typeof v === 'number' && Number.isFinite(v));
  if (!clean.length) return {n: 0, median: null, min: null, max: null};
  return {n: clean.length, median: round(median(clean)), min: round(Math.min(...clean)), max: round(Math.max(...clean))};
}
export function p95(values) {
  const a = [...values].sort((x, y) => x - y);
  if (!a.length) return null;
  return round(a[Math.min(a.length - 1, Math.ceil(a.length * 0.95) - 1)]);
}
export function stable(value) {
  return JSON.stringify(value, Object.keys(value).sort());
}
export function instrumentDb(db) {
  const statements = new Map();
  const counts = {prepare: 0, all: 0, get: 0, run: 0, bySql: new Map()};
  const original = db.prepare.bind(db);
  const tag = sql => String(sql).replace(/\s+/g, ' ').trim().slice(0, 120);
  db.prepare = function instrumentedPrepare(sql) {
    counts.prepare += 1;
    const stmt = original(sql);
    const key = tag(sql);
    return new Proxy(stmt, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, target);
        if (prop === 'all' || prop === 'get' || prop === 'run') {
          return (...args) => {
            counts[prop] += 1;
            counts.bySql.set(key, (counts.bySql.get(key) || 0) + 1);
            return value.apply(target, args);
          };
        }
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  };
  const snapshot = () => ({
    prepare: counts.prepare, all: counts.all, get: counts.get, run: counts.run,
    total: counts.all + counts.get + counts.run,
    top: [...counts.bySql.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([sql, n]) => ({sql, n})),
  });
  const reset = () => {
    counts.prepare = 0; counts.all = 0; counts.get = 0; counts.run = 0; counts.bySql.clear();
  };
  return {snapshot, reset};
}
export async function timeIt(fn) {
  const start = nowMs();
  const value = await fn();
  return {value, ms: nowMs() - start};
}
