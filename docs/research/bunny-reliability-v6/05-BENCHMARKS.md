# 05 · 基准汇总（DB 规模 / Soak 吞吐与延迟 / 夹具单位成本 / 故障注入）

- 机器可读：`docs/research/bunny-reliability-v6/benchmarks.json`（由 `dsh-go/tooling/bunny-reliability/v6/tools/build-benchmarks.mjs` 从原始结果生成，不手写数字）。
- 原始结果：`results/db-scale.json`、`results/s4-faults.jsonl`、`results/fixture-footprint*.json`、`results/soak-analysis-track{A,B,C}.json`、`soak/*/summary.json`。
- 证据等级与环境：`EXECUTED_MOBILE`；Node v22.19.0，Debian 12 x86_64，2 vCPU，5120 MiB，`/workspace` 为 NAS 挂载盘（**单次事务 COMMIT 的 fsync ≈ 50 ms**）。绝对耗时不能直接外推为手机端性能，只用于规模趋势与相对比较；详见 `17-ENVIRONMENT.md`。

## 1. Stage 2 · 会话数据库规模基准（100 → 100,000 条消息）

来源：`bench/db-scale.mjs`，6 个规模各建全新 SQLite（WAL/NORMAL），`errors: []`（0 错误），2026-12-27T04:34:19Z → 04:39:04Z。每 10 条消息含 1 条长 Markdown（约 100 行 × 2 表 + 1200 字符代码块），另含工具事件、权限记录、有界 notes/briefs/schedules/context 行。

| 消息数 | DB 主文件 | 每消息 | 构建 ms | 构建 ms/消息 | 最近 50 条 P50 / P95 / P99 (ms) | 全量分页 ms（页/行） | 事务内追加 P50 (ms) | autocommit 追加 P50 (ms) | 权限认领 P50 (ms) | 重开首查 ms | RSS / heap (MiB) | FD / 活跃资源 | 完整性 |
|---:|---:|---:|---:|---:|---|---|---:|---:|---:|---:|---|---|---|
| 100 | 0.42 MiB | 2,106.5 B | 271.8 | 1.2943 | 17.3 / 22.4 / 31.1 | 8.9（1 页 / 60 行） | 0.028 | 54.1 | 54.5 | 233.07 | 87.8 / 12.5 | 23 / 0 | ok |
| 1,000 | 1.48 MiB | 1,394.9 B | 316.0 | 0.2847 | 17.0 / 20.1 / 21.2 | 63.3（6 页 / 600 行） | 0.024 | 55.0 | 60.6 | 230.25 | 89.8 / 11.6 | 23 / 0 | ok |
| 5,000 | 6.32 MiB | 1,296.9 B | 564.8 | 0.1105 | 17.0 / 22.5 / 24.2 | 317.1（30 页 / 3,000 行） | 0.020 | 54.8 | 54.4 | 191.34 | 90.7 / 13.5 | 23 / 0 | ok |
| 10,000 | 12.32 MiB | 1,278.2 B | 861.3 | 0.0852 | 17.3 / 24.2 / 25.2 | 606.1（60 页 / 6,000 行） | 0.021 | 54.9 | 54.3 | 264.66 | 90.9 / 12.8 | 23 / 0 | ok |
| 50,000 | 60.70 MiB | 1,270.2 B | 3,783.9 | 0.0755 | 18.3 / 27.4 / 30.8 | 3,196.6（300 页 / 30,000 行） | 0.023 | 55.0 | 55.3 | 205.11 | 104.3 / 19.9 | 23 / 0 | ok |
| 100,000 | 121.29 MiB | 1,270.4 B | 7,002.7 | 0.0700 | 18.5 / 24.7 / 31.1 | 6,404.7（600 页 / 60,000 行） | 0.021 | 55.5 | 57.9 | 251.35 | 118.3 / 18.1 | 23 / 0 | ok |

要点（详见 `03-DATABASE-SCALE.md`）：存储/构建/全量分页均为线性；最近 50 条分页与历史规模无关（P50 17–18.5 ms）；删除与清理不随规模退化；WAL 在构建期可等大，`wal_checkpoint(TRUNCATE)` 后归零；`activeResources=0`、FD 恒 23。

## 2. Stage 3 · Soak 吞吐、内存与延迟

三轨均真实墙钟运行、0 错误；合计 **288,789 轮、248.1 min**（139,192 + 139,597 + 10,000 轮；120 + 120 + 8.1 min）。

| 轨道 | 运行形态 | 实际时长 | 轮数 | 吞吐 | 错误 | 终态 RSS / 峰值 | GC 堆终态 | FD / activeResources | 事件循环延迟 | DB |
|---|---|---:|---:|---:|---:|---|---:|---|---|---|
| A | 单进程连续 | 120.0 min | 139,192 | 1,160 轮/min | 0 | 313.04 / 313.04 MiB | 190.30 MiB（夹具占增长 93.7%） | 23 / 0 | 稳态均值 33.5 ms（max 980.9 ms） | 120.72 MiB 总量（主库 116.74 MiB、WAL 0；≈909 B/轮） |
| B | 24 × 5 min 独立新进程 | 120.0 min | 139,597 | 1,163 轮/min | 0 | 均值 124.17 / 峰值均值 124.80（最大 128.83）MiB | 均值 19.50 MiB（分段斜率 +7,328 B/段） | 23 / 0 | 每段最大 132.8–1,111.5 ms | 每段 4.83–5.05 MiB |
| C | 10,000 轮 + 19 次重启 | 8.1 min | 10,000 | 1,235 轮/min | 0 | 119.68 / 120.60 MiB（平台 117.72–120.60） | 12.21 MiB（平台 12.21–12.47） | 23 / 0 | 稳态均值 47.3 ms（max 2,455.8 ms） | 12.41 MiB 总量（主库 8.51 MiB、WAL 0；≈1,277 B/轮） |

备注：

- **错误计数口径**：轨道 A 的 `expectedErrors=27,838`、轨道 C 的 `expectedErrors=1,666` 均为“TTL 过期审批被正确拒绝”的预期拒绝，不计为错误；三轨 `unexpectedErrors=0`、`errors: []`。
- **吞吐**：轨道 A/B 每轮含 1 次权限生命周期 + 2 个诊断回合 + 1 次任务事件/闸门/回执 + 周期 notes/briefs/schedules + 每 10 轮一次调度器循环（C 为每 4 轮一次，且无 2 回合诊断），因此 C 的轮次/分钟更高。
- **事件循环延迟**：均值由每轮事务在 NAS 上的 fsync（≈50 ms 量级）主导（轨道 A 33.5 ms、轨道 C 47.3 ms）；最大值（0.98 s / 1.11 s / 2.46 s）来自 30 s 采样点的显式 `global.gc()`、每 500 轮 DB 关闭重开与 checkpoint。详细分析见 `06-SOAK.md` §5–§6。
- **内存**：轨道 A 的增长 93.7%/96.1% 由夹具 Map 解释（详见 `04-MEMORY-LEAK.md`）；轨道 B/C 无累积。
- **原始数据**：`benchmarks.json` 的 `soak.trackA` / `soak.trackB`（含 24 段逐段数据）/ `soak.trackC`；`06-SOAK.md` 有逐段表与四分段统计。

## 3. Soak 夹具单位成本（区分夹具与产品）

| 实测 | 条目数 | 载荷 | 强制 GC 后保留堆/条 | 总保留堆 | RSS 增量 |
|---|---:|---|---:|---:|---:|
| `fixture-footprint.json` | 20,000 | `JSON.stringify({ask})`，559 字符（`perm_fixture-i`） | **1,227.6 B** | 23.41 MiB | 48.2 MiB |
| `fixture-footprint-80k.json` | 80,000 | `JSON.stringify({ask})`，586 字符（`perm_<uuid>`） | **1,271.4 B** | 97.0 MiB | 128.2 MiB |

- 这是 `helpers/world.mjs` 夹具 `askStrings` Map 的增长成本，不是产品状态；轨道 A 的 GC 堆增长按 1,271.4 B/条 归因（`04-MEMORY-LEAK.md` §4），轨道 C 以 64 槽位复用作为对照。
- 两种载荷条目的差异（+3.4%）来自 `requestId` 由 `perm_fixture-i` 变为 `perm_<uuid>`（+27 字符，UTF-16 字符串）。

## 4. Stage 4 · 故障注入试验统计

来源：`results/s4-faults.jsonl`（30 条场景行 + 2 条真实 SIGKILL 的 faultNote），4 个测试文件。

| 指标 | 数值 |
|---|---:|
| 场景数 | 30 / 30 通过 |
| 试验次数（trials） | 5,752 |
| 通过 | 5,752（失败 0） |
| 场景执行总耗时 | 25,972 ms（≈26 s；不含进程启动/收尾） |
| 真实子进程 SIGKILL | 12 次（压缩中强退 S4-18：版本 1/2 交替）+ 8 次（定时任务 dispatching 强退 S4-20） |
| 各测试文件用例 | stream-context 7/7；approval 7/7；browser-ubuntu 5/5；storage-schedule 11/11 |

场景明细（30 个场景的触发、期望与不变量）见 `07-FAULT-INJECTION.md`；恢复语义见 `08-RECOVERY.md`。

## 5. 测试套件结果（Node 侧，`EXECUTED_MOBILE`）

| 套件 | 用例 | 结果 | 日志 |
|---|---:|---|---|
| `tests/s1-resource-lifecycle.test.mjs` | 10 | 10/10 通过 | `logs/s1.log` |
| `tests/s4-stream-context.test.mjs` | 7 | 7/7 通过 | `logs/s4-stream-context.log` |
| `tests/s4-approval.test.mjs` | 7 | 7/7 通过 | `logs/s4-approval.log` |
| `tests/s4-browser-ubuntu.test.mjs` | 5 | 5/5 通过 | `logs/s4-browser-ubuntu.log` |
| `tests/s4-storage-schedule.test.mjs` | 11 | 11/11 通过 | `logs/s4-storage-schedule.log` |
| `tests/s5-v5-regression.test.mjs` | 14 | 14/14 通过 | `logs/s5.log` |
| `tests/s7-diagnostics.test.mjs` | 4 | 4/4 通过 | `logs/s7.log` |
| 既有 host 测试复跑（12 个 .test.mjs） | 155 | 155 通过 | `logs/s5-existing-host.log` |
| 既有 Ubuntu tools（`ubuntu/test/tools.test.mjs`） | 6 | 6/6 通过 | `logs/s5-existing-probe-ubuntu.log` |
| 既有 probe 脚本（6 个 .mjs：42+29+20+1+1+1） | 94 | 94/94 通过 | `logs/s5-existing-probe-ubuntu.log` |

## 6. 口径与限制

- **NAS 影响**：单次 autocommit/COMMIT fsync ≈ 50 ms；DB 基准同时给出事务内（0.02 ms）与 autocommit（55 ms）对照，Soak 在每轮事务内聚合写入（只改变 fsync 频率，不改产品逻辑）。因此本页所有毫秒级"操作延迟"包含挂载盘常量，不能当作手机 UFS 延迟。
- **绝对吞吐**：Soak 轮数/分钟由产品逻辑 + 事务 fsync + 轮间 sleep + 共享 2 核决定；三轨并行（轨道 A/B/C 同时运行）使 CPU 百分比只作为占单核比例参考。
- **设备端**：Flutter UI 帧率、滚动掉帧、功耗/温升与 2 h 真机长跑均为 `UNKNOWN`/`BLOCKED`（`15-DEVICE-ACCEPTANCE.md`）。
- **官方实现**：官方 TS 不可运行，无官方侧性能数字（`11-OFFICIAL-GAP.md` 全部 `STATIC_CONFIRMED`）。

## 7. 重建 benchmarks.json

```bash
cd dsh-go/tooling/bunny-reliability/v6
export V6_RUNS=/workspace/review/v6-runs
node tools/build-benchmarks.mjs   # 写 docs/research/bunny-reliability-v6/benchmarks.json
```

（在 Soak 或基准重跑后必须重新生成；`pack.sh` 打包前会自动执行一次。）
