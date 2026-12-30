// SPDX-License-Identifier: AGPL-3.0-only
// Offline V16 fixture: small statistics helpers (no dependencies).

export function median(values) {
  const xs = values.filter(v => typeof v === 'number' && Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

export function summarize(values) {
  const xs = values.filter(v => typeof v === 'number' && Number.isFinite(v));
  if (!xs.length) return {n: 0, median: null, min: null, max: null, deterministic: null};
  return {
    n: xs.length,
    median: median(xs),
    min: Math.min(...xs),
    max: Math.max(...xs),
    deterministic: xs.every(v => v === xs[0]),
  };
}

export function round3(v) {
  return typeof v === 'number' ? Math.round(v * 1000) / 1000 : v;
}

export function flatNumericPaths(obj, prefix, out) {
  out = out || {};
  prefix = prefix || '';
  if (!obj || typeof obj !== 'object') return out;
  for (const key of Object.keys(obj)) {
    const value = obj[key];
    const path = prefix ? prefix + '.' + key : key;
    if (typeof value === 'number' && Number.isFinite(value)) out[path] = value;
    else if (value && typeof value === 'object' && !Array.isArray(value)) flatNumericPaths(value, path, out);
  }
  return out;
}

export function summarizeMetrics(samples) {
  // samples: array of metric objects (one per repeat)
  const flat = samples.map(s => flatNumericPaths(s));
  const keys = new Set();
  for (const f of flat) for (const k of Object.keys(f)) keys.add(k);
  const out = {};
  for (const key of Array.from(keys).sort()) {
    const values = flat.map(f => (key in f ? f[key] : 0));
    const s = summarize(values);
    out[key] = {median: s.median, min: s.min, max: s.max, deterministic: s.deterministic};
  }
  return out;
}

export function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

export function diffMetrics(after, before) {
  const b = before || {};
  if (typeof after === 'number' && typeof b === 'number') return after - b;
  if (after && typeof after === 'object' && !Array.isArray(after)) {
    const out = {};
    const keys = new Set([...Object.keys(after), ...Object.keys(b || {})]);
    for (const key of keys) {
      const av = after[key];
      const bv = b[key];
      if (typeof av === 'number' && typeof bv === 'number') out[key] = av - bv;
      else if (av && typeof av === 'object' && !Array.isArray(av)) out[key] = diffMetrics(av, bv && typeof bv === 'object' ? bv : {});
      else out[key] = av;
    }
    return out;
  }
  return after;
}
