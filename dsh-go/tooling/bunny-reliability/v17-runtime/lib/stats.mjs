// SPDX-License-Identifier: AGPL-3.0-only
// Host-side statistics helpers. No device timing is derived from these values.
export function sorted(values) {
  return [...values].filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
}

export function quantile(values, q) {
  const list = sorted(values);
  if (!list.length) return null;
  if (list.length === 1) return list[0];
  const pos = (list.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  if (lo === hi) return list[lo];
  return list[lo] + (list[hi] - list[lo]) * (pos - lo);
}

export function distribution(values) {
  const list = sorted(values);
  if (!list.length) return { n: 0, min: null, max: null, median: null, p50: null, p95: null, p99: null, mean: null };
  const sum = list.reduce((a, b) => a + b, 0);
  return {
    n: list.length,
    min: list[0],
    max: list[list.length - 1],
    median: quantile(list, 0.5),
    p50: quantile(list, 0.50),
    p95: quantile(list, 0.95),
    p99: quantile(list, 0.99),
    mean: sum / list.length,
  };
}

export function medianRange(values) {
  const list = sorted(values);
  if (!list.length) return { n: 0, median: null, min: null, max: null };
  return { n: list.length, median: quantile(list, 0.5), min: list[0], max: list[list.length - 1] };
}

/** Deterministic PRNG (mulberry32) for repeatable synthetic fixtures. */
export function prng(seed) {
  let a = (Number(seed) >>> 0) || 1;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function nowNs() { return process.hrtime.bigint(); }
export function elapsedMs(startNs) { return Number(process.hrtime.bigint() - startNs) / 1e6; }
