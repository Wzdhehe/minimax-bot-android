// SPDX-License-Identifier: AGPL-3.0-only
// Render key soak metrics from soak-analysis.json (no product code executed).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../lib/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const file = path.resolve(String(args.analysis || path.join(here, '..', 'out', 'soak-v13', 'soak-analysis.json')));
const a = JSON.parse(fs.readFileSync(file, 'utf8'));
const tags = ['bounded', 'no-cleanup', 'empty'].filter(t => a.arms?.[t]);
const f = n => (n == null || !Number.isFinite(n) ? '—' : Number(n).toFixed(3));
const lines = [];
lines.push('### 运行规模与真实墙钟');
lines.push('');
lines.push('| 指标 | ' + tags.join(' | ') + ' |');
lines.push('| --- | ' + tags.map(() => '---:').join(' | ') + ' |');
const row = (label, fn) => lines.push('| ' + label + ' | ' + tags.map(t => fn(a.arms[t])).join(' | ') + ' |');
row('目标/实际运行 (s)', x => f(x.targetSec) + ' / ' + f(x.completedSec));
row('墙钟起止 span (s)', x => x.wallElapsedMs != null ? f(x.wallElapsedMs / 1000) : '—');
row('分段数 / 每段新进程', x => String(x.segmentCount));
row('迭代总数 / 速率 (轮/s)', x => x.iterations + ' / ' + (x.completedSec ? f(x.iterations / x.completedSec) : '—'));
row('错误数 / 秘密检查泄漏', x => x.errors + ' / ' + x.secretLeaks + ' (检查 ' + x.secretChecks + ')');
row('样本数 / 平均间隔 (s)', x => x.samples + ' / ' + (x.sampleIntervalSec ?? '—'));
row('清理 API', x => (x.cleanupApi?.length ? x.cleanupApi.join(',') : '无（夹具侧清理）'));
row('段初恢复 claimed 行', x => String(x.recoveredAtStart));
lines.push('');
lines.push('### 内存与 GC（每样本两次 global.gc，MiB）');
lines.push('');
lines.push('| 指标 | ' + tags.join(' | ') + ' |');
lines.push('| --- | ' + tags.map(() => '---:').join(' | ') + ' |');
const series = (label, key) => row(label, x => {
  const s = x.series?.[key];
  if (!s) return '—';
  return f(s.firstMiB) + ' → ' + f(s.lastMiB) + '（min ' + f(s.minMiB) + ' / max ' + f(s.maxMiB) + '）';
});
const q = (label, key) => row(label, x => {
  const s = x.series?.[key];
  if (!s) return '—';
  return f(s.q1MeanMiB) + ' → ' + f(s.q4MeanMiB) + '（' + (s.q4VsQ1Pct >= 0 ? '+' : '') + s.q4VsQ1Pct + '%）';
});
series('RSS 首→末', 'rss');
q('RSS 首四分位→末四分位', 'rss');
series('heapUsed GC 前 首→末', 'heapUsedBeforeGc');
series('heapUsed GC 后 首→末', 'heapUsedAfterGc');
q('heapUsed GC 后 首四分位→末四分位', 'heapUsedAfterGc');
series('external GC 前 首→末', 'externalBeforeGc');
series('external GC 后 首→末', 'externalAfterGc');
q('external GC 后 首四分位→末四分位', 'externalAfterGc');
series('arrayBuffers GC 前 首→末', 'arrayBuffersBeforeGc');
series('arrayBuffers GC 后 首→末', 'arrayBuffersAfterGc');
q('arrayBuffers GC 后 首四分位→末四分位', 'arrayBuffersAfterGc');
row('GC 回收 heap 最大/均值 MiB', x => f(x.gc?.heapReclaimedMax?.maxMiB) + ' / ' + f((x.gc?.heapReclaimedMax?.mean ?? 0) / 1048576));
row('GC 回收 external 最大 MiB', x => f(x.gc?.externalReclaimedMax?.maxMiB));
row('GC 回收 arrayBuffers 最大 MiB', x => f(x.gc?.arrayBuffersReclaimedMax?.maxMiB));
row('GC 后 heap 首→末差 MiB', x => (x.gc?.postGcHeapDeltaMiB >= 0 ? '+' : '') + f(x.gc?.postGcHeapDeltaMiB));
row('GC 后 external 首→末差 MiB', x => (x.gc?.postGcExternalDeltaMiB >= 0 ? '+' : '') + f(x.gc?.postGcExternalDeltaMiB));
row('GC 后 arrayBuffers 首→末差 MiB', x => (x.gc?.postGcArrayBuffersDeltaMiB >= 0 ? '+' : '') + f(x.gc?.postGcArrayBuffersDeltaMiB));
lines.push('');
lines.push('### 资源、SQLite 与审批（末样本）');
lines.push('');
lines.push('| 指标 | ' + tags.join(' | ') + ' |');
lines.push('| --- | ' + tags.map(() => '---:').join(' | ') + ' |');
row('fd min/max', x => x.resources.fdMin + ' / ' + x.resources.fdMax);
row('活动资源 min/max', x => x.resources.activeResourcesMin + ' / ' + x.resources.activeResourcesMax);
row('活动资源类型', x => (x.resources.activeResourceTypes?.length ? x.resources.activeResourceTypes.join(',') : '无'));
row('SQLite DB 最大 MiB', x => f(x.sqlite.maxDbMiB));
row('SQLite WAL 最大 MiB', x => f(x.sqlite.maxWalMiB));
row('SQLite WAL 末值 MiB', x => f((x.sqlite.finalWalBytes ?? 0) / 1048576));
row('审批总行数 首→末 / max', x => {
  const s = x.series?.approvalRows;
  return s ? s.first + ' → ' + s.last + ' / ' + s.max : '—';
});
row('审批状态末值', x => {
  const a = x.approvals;
  if (!a) return '—';
  return Object.entries(a.byState || {}).map(([k, v]) => k + '=' + v).join(', ');
});
row('夹具创建行 / 保留 needs_review', x => x.fixture.createdRows + ' / ' + (x.approvals?.needsReview ?? '—'));
row('夹具侧清理 / 产品侧清理', x => x.fixture.fixturePruned + ' / ' + x.fixture.productPruned + '（调用 ' + x.fixture.pruneCalls + '）');
row('安全阀 capReached', x => String(x.fixture.capReached));
row('夹具内存环末值', x => String(x.fixture.finalInMemory));
lines.push('');
lines.push('### 分段摘要');
lines.push('');
lines.push('| 臂 | 段 | PID | 实际时长 s | 迭代 | 错误 | 恢复行 | 清理 API |');
lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
for (const t of tags) {
  for (const s of a.arms[t].segments || []) {
    const api = s.cleanupApi ? (s.cleanupApi.scope + ':' + s.cleanupApi.name) : '无';
    lines.push('| ' + t + ' | ' + s.segment + ' | ' + s.pid + ' | ' + f(s.actualMs / 1000) + ' | ' + s.iterations + ' | ' + s.errors + ' | ' + (s.recoveredAtStart ?? '—') + ' | ' + api + ' |');
  }
}
lines.push('');
const outDir = path.dirname(file);
const mdTarget = String(args.out || path.join(outDir, 'soak-key-tables.md'));
fs.writeFileSync(mdTarget, lines.join('\n'));
const key = { generatedAt: a.generatedAt, arms: {} };
for (const t of tags) {
  const x = a.arms[t];
  key.arms[t] = {
    targetSec: x.targetSec, completedSec: x.completedSec, wallElapsedMs: x.wallElapsedMs, segmentCount: x.segmentCount,
    iterations: x.iterations, errors: x.errors, samples: x.samples, sampleIntervalSec: x.sampleIntervalSec,
    cleanupApi: x.cleanupApi, recoveredAtStart: x.recoveredAtStart, secretChecks: x.secretChecks, secretLeaks: x.secretLeaks,
    series: x.series, gc: x.gc, resources: x.resources, sqlite: x.sqlite, approvals: x.approvals, fixture: x.fixture,
  };
}
fs.writeFileSync(path.join(outDir, 'soak-key.json'), JSON.stringify(key, null, 2));
console.log(mdTarget);
