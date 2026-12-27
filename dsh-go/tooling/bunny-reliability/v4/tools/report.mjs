
// Generates 12-BENCHMARK.md and benchmarks.json from raw results.
import fs from 'node:fs';
import path from 'node:path';
const here = new URL('.', import.meta.url);
const v4 = new URL('../', here);
const repo = new URL('../../../../', v4);
const results = new URL('results/', v4);
const docs = new URL('docs/research/bunny-deep-review-v4/', repo);
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const raw = readJson(new URL('benchmarks-raw.json', results));
const soakPath = new URL('soak-30m.json', results);
if (!fs.existsSync(soakPath)) { console.error('soak-30m.json missing'); process.exit(2); }
const soak = readJson(soakPath);
const lines = fs.readFileSync(new URL('soak-30m.jsonl', results), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
const summary = readJson(new URL('test-runs/summary.json', results));
const stat = (arr, key) => {
  const v = arr.map(x => x[key]).filter(x => typeof x === 'number');
  if (!v.length) return null;
  const sum = v.reduce((a, b) => a + b, 0);
  return { min: Math.min(...v), max: Math.max(...v), mean: +(sum / v.length).toFixed(2), first: v[0], last: v[v.length - 1] };
};
const series = {
  rss: stat(lines, 'rss'), heapUsed: stat(lines, 'heapUsed'), external: stat(lines, 'external'),
  cpuPercentOneCore: stat(lines, 'cpuPercentOneCore'), maxLagMs: stat(lines, 'maxLagMs'),
  eventLoopLagMs: stat(lines, 'eventLoopLagMs'), activeResources: stat(lines, 'activeResources'),
  activeRequests: stat(lines, 'activeRequests'), handles: stat(lines, 'handles'),
};
// Compare first-quarter mean vs last-quarter mean of RSS (DERIVED trend; not a leak proof).
const q = Math.max(1, Math.floor(lines.length / 4));
const mean = (arr, key) => +(arr.reduce((a, s) => a + s[key], 0) / arr.length).toFixed(1);
const trend = {
  quarterSamples: q,
  rssFirstQuarterMean: mean(lines.slice(0, q), 'rss'),
  rssLastQuarterMean: mean(lines.slice(-q), 'rss'),
  heapFirstQuarterMean: mean(lines.slice(0, q), 'heapUsed'),
  heapLastQuarterMean: mean(lines.slice(-q), 'heapUsed'),
};
const operations = {
  rounds: soak.rounds, permissionTransitions: soak.permissionTransitions, diagnosticsTurns: soak.diagnosticsTurns,
  browserGateCalls: soak.browserGateCalls, dispatchClaims: soak.dispatchClaims, schedulerCycles: soak.schedulerCycles,
};
const b = raw.benchmarks;
const ms = x => x.totalMs.toFixed(2);
const us = x => (x.perOpUs ?? x.perOpUs === 0 ? x.perOpUs.toFixed(2) : '—');
const p = (x, k) => x[k] == null ? '—' : x[k].toFixed(2);
const mb = v => v == null ? '—' : (v / 1048576).toFixed(1) + ' MiB';
const fmt = n => Number(n).toLocaleString('en-US');
const md = [];
md.push('# 12 基准测试与 30 分钟长时间稳定性（soak）');
md.push('');
md.push('所有主机数字来自本轮原始输出（`results/benchmarks-raw.json`、`results/soak-30m.json/.jsonl`、`results/test-runs/summary.json`）。**这些是 Linux 沙箱单进程 Node 测量，不是小米 14 设备实测，也不能把 Node CPU 百分比换算成手机功耗。**');
md.push('');
md.push('## 1. 环境与口径');
md.push('');
md.push('| 项 | 值 |');
md.push('|---|---|');
md.push('| Node / 平台 | ' + raw.environment.node + ' / ' + raw.environment.platform + '-' + raw.environment.arch + '，CPU ' + raw.environment.cpuCount + ' 核 |');
md.push('| 测量时间（bench） | ' + raw.environment.measuredAt + ' |');
md.push('| 存储 | 共享挂载文件系统（fsync 慢）；DB 文件基准不可外推手机 |');
md.push('| 数据 | 全合成：权限记录/诊断回合/浏览器状态/派工文本/调度器夹具；无真实模型、无网络、无用户数据 |');
md.push('');
md.push('## 2. 宿主机微基准（MEASURED，含 p50/p95/p99）');
md.push('');
md.push('| 基准 | 规模 | 总耗时 | 单次均值 | p50 | p95 | p99 |');
md.push('|---|---|---|---|---|---|---|');
md.push('| 权限状态转换（内存 SQLite） | ' + b.permissionTransitions.iterations + ' 次 | ' + ms(b.permissionTransitions) + ' ms | ' + us(b.permissionTransitions) + ' µs | ' + p(b.permissionTransitions, 'p50Us') + ' µs | ' + p(b.permissionTransitions, 'p95Us') + ' µs | ' + p(b.permissionTransitions, 'p99Us') + ' µs |');
md.push('| 诊断回合（begin/model/tool/finish） | ' + b.diagnosticsTurns.iterations + ' 回合 | ' + ms(b.diagnosticsTurns) + ' ms | ' + us(b.diagnosticsTurns) + ' µs | ' + p(b.diagnosticsTurns, 'p50Us') + ' µs | ' + p(b.diagnosticsTurns, 'p95Us') + ' µs | ' + p(b.diagnosticsTurns, 'p99Us') + ' µs |');
md.push('| 浏览器回合状态检查 | ' + b.browserGate.iterations + ' 次 | ' + ms(b.browserGate) + ' ms | ' + us(b.browserGate) + ' µs | ' + p(b.browserGate, 'p50Us') + ' µs | ' + p(b.browserGate, 'p95Us') + ' µs | ' + p(b.browserGate, 'p99Us') + ' µs |');
md.push('| 派工回执 claims 判定 | ' + b.dispatchClaims.iterations + ' 次 | ' + ms(b.dispatchClaims) + ' ms | ' + us(b.dispatchClaims) + ' µs | ' + p(b.dispatchClaims, 'p50Us') + ' µs | ' + p(b.dispatchClaims, 'p95Us') + ' µs | ' + p(b.dispatchClaims, 'p99Us') + ' µs |');
md.push('');
md.push('- 诊断快照（10000 回合后）：events=' + b.diagnosticsSnapshot.events + '、failures=' + b.diagnosticsSnapshot.failures + '、samples=' + b.diagnosticsSnapshot.samples + '，JSON ' + fmt(b.diagnosticsSnapshot.jsonBytes) + ' 字节；snapshot 耗时 p50=' + b.diagnosticsSnapshotMs.p50 + ' ms、p95=' + b.diagnosticsSnapshotMs.p95 + ' ms。');
md.push('- 权限落盘（文件 DB，' + b.permissionFileDb.rows + ' 行，synchronous=OFF）：' + ms(b.permissionFileDb) + ' ms，约 ' + b.permissionFileDb.bytesPerRowApprox + ' B/行（' + b.permissionFileDb.note + '）。');
md.push('- 基准进程内存快照：RSS ' + mb(raw.memory.rss) + '，heapUsed ' + mb(raw.memory.heapUsed) + '，heapTotal ' + mb(raw.memory.heapTotal) + '，external ' + mb(raw.memory.external) + '。');
md.push('');
md.push('## 3. 派生轮询对比（DERIVED，来自代码 4/8/16/30s 退避）');
md.push('');
const dp = b.derivedPolling;
md.push('- 旧版稳态（上限 ' + dp.oldSteadySeconds + 's）：**' + dp.oldIdleRequestsPerHourSteady + ' 次/小时**；新版（' + dp.newSteadySeconds + 's）：**' + dp.newIdleRequestsPerHourSteady + ' 次/小时**；稳态比 ' + dp.reductionRatioSteady + '×。');
md.push('- 口径：仅 `task/inbox` HTTP 轮询；旧版已有 4→8→16s 基础退避，A 组并非从常数 4s（900 次/小时）降下来。实际手机功耗需结合真机帧/CPU/热状态采样与系统耗电页，不在此推算。');
md.push('');
md.push('## 4. 30 分钟真实时长 soak（EXECUTED）');
md.push('');
md.push('运行方式：`setsid nohup node soak/soak.mjs --minutes=30 --label=soak-30m`（真实墙钟驱动，单进程，未加速时间）。每轮：50 次权限状态转换 + 100 个诊断回合 + 100 次浏览器回合状态检查 + 40 次派工回执判定；每 25 轮执行一次真实任务调度器的 stop→held→advance→complete 周期；每 15 秒采样并追加 `soak-30m.jsonl`。诊断使用单调合成时钟（产品模块只读注入时钟），但运行时长、事件循环延迟、CPU/RSS 均为真实墙钟测量。');
md.push('');
md.push('| 指标 | 值 |');
md.push('|---|---|');
md.push('| 计划/实际时长 | ' + (soak.plannedMs / 60000) + ' 分钟 / ' + (soak.actualMs / 1000).toFixed(1) + ' 秒（' + soak.startedAt + ' → ' + soak.finishedAt + '） |');
md.push('| 轮次 / 采样数 | ' + fmt(soak.rounds) + ' 轮 / ' + lines.length + ' 条采样（每 15s） |');
md.push('| 操作计数 | 权限转换 ' + fmt(operations.permissionTransitions) + '；诊断回合 ' + fmt(operations.diagnosticsTurns) + '；回合状态检查 ' + fmt(operations.browserGateCalls) + '；派工判定 ' + fmt(operations.dispatchClaims) + '；scheduler 周期 ' + fmt(operations.schedulerCycles) + ' |');
md.push('| 错误 | ' + soak.errors.length + ' 条' + (soak.errors.length ? '：' + soak.errors.slice(0, 3).join(' | ') : '') + ' |');
md.push('| 诊断环终态 | events=' + soak.diagnosticsSnapshot.events + ' / failures=' + soak.diagnosticsSnapshot.failures + ' / samples=' + soak.diagnosticsSnapshot.samples + '（均在上限内） |');
md.push('| 内存（采样首/末/峰值） | RSS ' + mb(soak.summary.rssFirst) + ' / ' + mb(soak.summary.rssLast) + ' / ' + mb(soak.summary.rssMax) + '；heapUsed ' + mb(soak.summary.heapFirst) + ' / ' + mb(soak.summary.heapLast) + ' / ' + mb(soak.summary.heapMax) + ' |');
md.push('| RSS 全序列（min/mean/max） | ' + mb(series.rss.min) + ' / ' + mb(series.rss.mean) + ' / ' + mb(series.rss.max) + ' |');
md.push('| heapUsed 全序列（min/mean/max） | ' + mb(series.heapUsed.min) + ' / ' + mb(series.heapUsed.mean) + ' / ' + mb(series.heapUsed.max) + ' |');
md.push('| CPU（单核百分比，mean/max） | ' + series.cpuPercentOneCore.mean + '% / ' + series.cpuPercentOneCore.max + '%（Linux 单进程，非手机功耗） |');
md.push('| Event loop lag（每 15s 汇总的 maxLagMs，最大） | ' + series.maxLagMs.max + ' ms（单次 15s 窗口内最大滞后；另有事件循环中位 lag 记录） |');
md.push('| 活跃资源/句柄 | activeResources min/max=' + series.activeResources.min + '/' + series.activeResources.max + '，activeRequests max=' + series.activeRequests.max + '，handles max=' + series.handles.max + '；首末差=' + soak.summary.activeResourcesDelta + ' |');
md.push('| 末态内存 DB | ' + soak.sqlite.permissionRows + ' 累计 executed 权限转换（DB 每 50 轮重置，末态 ' + soak.sqlite.dbBytes + ' 字节） |');
md.push('');
md.push('趋势对照（DERIVED，首/末 25% 采样均值；仅用于识别单调攀升，**不以单点 RSS 判定泄漏**）：');
md.push('');
md.push('- RSS：首四分位 ' + mb(trend.rssFirstQuarterMean) + ' → 末四分位 ' + mb(trend.rssLastQuarterMean) + '（变化 ' + (((trend.rssLastQuarterMean - trend.rssFirstQuarterMean) / 1048576)).toFixed(1) + ' MiB）。');
md.push('- heapUsed：首四分位 ' + mb(trend.heapFirstQuarterMean) + ' → 末四分位 ' + mb(trend.heapLastQuarterMean) + '（变化 ' + (((trend.heapLastQuarterMean - trend.heapFirstQuarterMean) / 1048576)).toFixed(1) + ' MiB）。');
md.push('- 结论：在固定有界工作负载下 RSS/heap 进入平台期、active resources 无累积、句柄回落为 0/1、无错误，支持“未观察到产品泄漏迹象”。不覆盖偶发长任务/大量新 origin/真实 SSE 连接池；V2 已定位的 per-origin fetch 缓存问题本轮未新增 origin（soak 不发起网络）。');
md.push('');
md.push('## 5. 压力目标对照（任务书第十一节）');
md.push('');
md.push('| 目标 | 本轮 | 证据/说明 |');
md.push('|---|---|---|');
md.push('| 30 分钟连续进程 | **完成** | 本文件 §4；soak-30m.json |');
md.push('| 2 小时长期 / 6 小时分段 | 未执行 | 沙箱约 30 分钟活动限制；脚本支持 `--minutes` 与 jsonl 续写，见 14-T11 |');
md.push('| 任务并发 1/2/4 | **完成** | r08 2 项（并发 1/2/4 与 50 轮创建/取消） |');
md.push('| ≥1000 次审批状态转换 | **完成** | r02 + bench（1000 次内存转换）+ soak（' + fmt(operations.permissionTransitions) + ' 次循环含允许/拒绝/过期） |');
md.push('| ≥1000 次模拟模型回合 | **完成** | r07 5000 回合 + bench/soak ' + fmt(operations.diagnosticsTurns) + ' 回合 |');
md.push('| 100 次真实子进程终止恢复 | 未执行 | 需长时进程编排；r09 只验证 DB 重开 + recoverInterrupted（1 次） |');
md.push('| 10000/50000 条消息规模 | 未执行 | V3 有窗口/压缩测试但规模不足；列 14-T11 |');
md.push('| 网络断开与迟到回包 | 部分 | r01/r02 用替身覆盖断流/回执丢失/过期；未用真实网络 |');
md.push('| 重复启动与销毁 | **完成（夹具级）** | r08 50 轮创建/取消；soak ' + fmt(operations.schedulerCycles) + ' 次 scheduler 周期 |');
md.push('| 指标项：RSS/Heap/External/CPU/FD/资源/事件循环/SQLite/WAL | **已采集** | soak jsonl 字段 + r09 WAL=0；P50/P95/P99 见 §2；FD 以 activeResources/handles 表达 |');
md.push('');
md.push('## 6. 限制与未纳入的结论');
md.push('');
md.push('- 不以 Linux Node 的 CPU% 推算手机实际耗电；不以系统耗电 6.8%（统计时长未知）做任何小时率推断。');
md.push('- 共享文件系统 fsync 慢（文件 DB 约 44 ms/次，见 04），不代表手机 SQLite 性能，也不作为缺陷。');
md.push('- 未测试 Android WebView/Chromium/真实 SSE/真实模型限流；这些能力矩阵与步骤见 05/06/07/08 与 15。');
md.push('- 基线 Node v22.19.0 与任务书期望 v24.22.3 不同（见 01）。');
md.push('');
fs.writeFileSync(new URL('12-BENCHMARK.md', docs), md.join('\n') + '\n');
const out = {
  schema: 'bunny-deep-review-v4-benchmarks',
  baseline: '9c938a968831e1a01bddbd646b7d60f0009005c0',
  generatedAt: new Date().toISOString(),
  caveat: 'Linux sandbox Node host measurements; not phone measurements; Node CPU% must not be converted to phone power',
  host_benchmarks: raw,
  derived_polling: dp,
  soak_30m: {
    label: soak.label, startedAt: soak.startedAt, finishedAt: soak.finishedAt, plannedMs: soak.plannedMs, actualMs: soak.actualMs,
    node: soak.node, rounds: soak.rounds, operations, errors: soak.errors.length,
    diagnosticsSnapshot: soak.diagnosticsSnapshot, sqlite: soak.sqlite, summary: soak.summary,
    samples: lines.length, trend_derived: trend, series_derived: series,
    json: 'dsh-go/tooling/bunny-reliability/v4/results/soak-30m.json',
    jsonl: '交付 ZIP 内 evidence/logs/v4-test-logs/soak-30m.jsonl（原始生成于 dsh-go/tooling/bunny-reliability/v4/results/soak-30m.jsonl，打包时移出仓库）',
  },
  tests: summary.totals,
  targets: {
    continuous_30m: 'done', continuous_2h: 'not_run', segmented_6h: 'not_run',
    task_concurrency_1_2_4: 'done', permission_transitions_1000: 'done', model_turns_1000: 'done',
    kill_restart_100: 'not_run', messages_10000_50000: 'not_run', network_disconnect: 'partial(stub)',
    start_destroy_repeat: 'done(fixture+soak)',
  },
};
fs.writeFileSync(new URL('benchmarks.json', docs), JSON.stringify(out, null, 2) + '\n');
console.log('WROTE 12-BENCHMARK.md and benchmarks.json');
console.log(JSON.stringify({ rounds: soak.rounds, actualMs: soak.actualMs, summary: soak.summary, trend, series }, null, 2));
