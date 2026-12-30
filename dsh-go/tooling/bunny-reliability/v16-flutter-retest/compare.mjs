// SPDX-License-Identifier: AGPL-3.0-only
// Print median/range comparison for V16 combined vs V15 baseline summaries.
import fs from 'node:fs';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};
const v15Path = flag('v15');
const v16Path = flag('v16');
const outPath = flag('out');
if (!v15Path || !v16Path) {
  console.error('usage: node compare.mjs --v15 <summary.json> --v16 <summary.json> [--out comparison.json]');
  process.exit(2);
}
const load = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const v15 = load(v15Path);
const v16 = load(v16Path);
const fmt = (s) => {
  if (!s) return '-';
  const val = Number.isInteger(s.median) ? String(s.median) : String(Number(s.median.toFixed(3)));
  return s.min === s.max ? val : val + ' [' + s.min + '–' + s.max + ']';
};
const metric = (s, key) => s?.metrics?.[key] ?? s?.workload?.[key] ?? null;
const keys = ['totalReads', 'pageBuilds', 'queueBuilds', 'rebuilds', 'frames', 'timerWakeups'];
const wakeCats = ['cursor', 'polling', 'timeout', 'animation', 'keyboard', 'other'];
const rows = [];
for (const id of Object.keys(v16.scenarios)) {
  const a = v15.scenarios[id];
  const b = v16.scenarios[id];
  const row = {
    scenario: id,
    simulatedMs: b.simulatedMs,
    v15: { n: a?.n ?? null },
    v16: { n: b.n },
  };
  for (const k of keys) {
    row.v15[k] = a ? metric(a, k) : null;
    row.v16[k] = metric(b, k);
  }
  row.v15.wakeBy = Object.fromEntries(wakeCats.map((c) => [c, a ? metric(a, 'timer_' + c) : null]));
  row.v16.wakeBy = Object.fromEntries(wakeCats.map((c) => [c, metric(b, 'timer_' + c)]));
  row.v15.frameBy = Object.fromEntries(['cursor', 'polling', 'rebuild', 'animation', 'keyboard', 'other'].map((c) => [c, a ? metric(a, 'frame_' + c) : null]));
  row.v16.frameBy = Object.fromEntries(['cursor', 'polling', 'rebuild', 'animation', 'keyboard', 'other'].map((c) => [c, metric(b, 'frame_' + c)]));
  rows.push(row);
}
const head = [
  { key: 'productCheck', v15: v15.productCheck, v16: v16.productCheck },
  { key: 'flutterRun', v15: v15.environment.flutterRun.status, v16: v16.environment.flutterRun.status },
  { key: 'referenceRun', v15: v15.environment.referenceRun?.status ?? null, v16: v16.environment.referenceRun?.status ?? null },
  { key: 'productRun', v15: v15.environment.productRun?.status ?? null, v16: v16.environment.productRun?.status ?? null },
  { key: 'parameters', v15: v15.parameters, v16: v16.parameters },
];
const md = [];
md.push('|场景|模拟时长|指标|V15 中位[范围]|V16 联合 中位[范围]|');
md.push('|---|---:|---|---:|---:|');
for (const r of rows) {
  md.push('|' + [r.scenario, r.simulatedMs + 's', 'n', r.v15.n ?? '-', r.v16.n].join('|') + '|');
  for (const k of keys) md.push('|' + ['', k, '', fmt(r.v15[k]), fmt(r.v16[k])].join('|') + '|');
  for (const c of wakeCats) {
    if (r.v15.wakeBy[c] || r.v16.wakeBy[c]) md.push('|' + ['', 'wake:' + c, '', fmt(r.v15.wakeBy[c]), fmt(r.v16.wakeBy[c])].join('|') + '|');
  }
}
const result = { schema: 'bunny-v16-flutter-retest-compare/v1', v15: { path: v15Path, head: v15.head }, v16: { path: v16Path, head: v16.head }, checks: head, rows };
if (outPath) fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n');
console.log(md.join('\n'));
