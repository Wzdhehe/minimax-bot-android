# 03 · 大规模会话与数据库规模测试（Stage 2，100–100000）

- 工具：`dsh-go/tooling/bunny-reliability/v6/bench/db-scale.mjs`（真实产品模块 + `node:sqlite` 临时库；合成消息）。
- 原始结果：`/workspace/review/v6-runs/results/db-scale.json`（`errors: []`，`node v22.19.0`，耗时 2026-12-27T04:34:19Z → 04:39:04Z）。
- 证据等级：`EXECUTED_MOBILE`（Sandbox NAS 环境；绝对延迟包含挂载盘开销，见 §4）。

## 1. 方法

每个规模（100 / 1000 / 5000 / 10000 / 50000 / 100000）在独立临时目录创建全新 SQLite 文件（`journal_mode=WAL, synchronous=NORMAL, wal_autocheckpoint=1000`），一次显式事务内用真实产品 store 写入：

- **会话与消息**：50% 消息在主会话 `main-scale`，其余均分到 20 个任务会话 `task-scale-0..19`；每 10 条为长 Markdown（约 100 行 × 2 表 + 1200 字符代码块）；每 10 条消息追加 2 条工具事件（`tool.started`/`tool.finished`，每 40 条失败一次）；每 50 条消息创建 1 条权限记录（`preview_permission_requests`，`move_deliverable`）。
- **有界表**：notes 10 条记忆、briefs 10 个 space（读写一次）、schedules 10 个一次性任务、context 5 次压缩提交（含摘要与 decision 笔记）。
- 指标：DB 主文件/WAL/临时文件大小、每消息存储成本、构建耗时、最近 50 条分页 P50/P95/P99、任务会话全量分页、事务内追加 vs autocommit 追加、权限认领、删除（context/schedule/note）、关闭后重开首查、RSS/heapUsed/external/arrayBuffers、活跃资源/FD、`PRAGMA integrity_check`。

## 2. 结果总表

| 规模（消息数） | DB 主文件 | 每消息字节 | 构建 ms | 构建 ms/消息 | 最近 50 P50 / P95 / P99 (ms) | 全量分页 ms（页数/行） | 追加事务内 P50 (ms) | 追加 autocommit P50 (ms) | 权限认领 P50 (ms) | RSS (MiB) | heapUsed (MiB) | FD | 完整性 |
|---:|---:|---:|---:|---:|---|---|---:|---:|---:|---:|---:|---:|---|
| 100 | 0.42 MiB | 2106.5 | 271.8 | 1.2943 | 17.3 / 22.4 / 31.1 | 8.9（1 页 / 60 行） | 0.028 | 54.1 | 54.5 | 87.8 | 12.5 | 23 | ok |
| 1,000 | 1.48 MiB | 1394.9 | 316.0 | 0.2847 | 17.0 / 20.1 / 21.2 | 63.3（6 页 / 600 行） | 0.024 | 55.0 | 60.6 | 89.8 | 11.6 | 23 | ok |
| 5,000 | 6.32 MiB | 1296.9 | 564.8 | 0.1105 | 17.0 / 22.5 / 24.2 | 317.1（30 页 / 3000 行） | 0.020 | 54.8 | 54.4 | 90.7 | 13.5 | 23 | ok |
| 10,000 | 12.32 MiB | 1278.2 | 861.3 | 0.0852 | 17.3 / 24.2 / 25.2 | 606.1（60 页 / 6000 行） | 0.021 | 54.9 | 54.3 | 90.9 | 12.8 | 23 | ok |
| 50,000 | 60.70 MiB | 1270.2 | 3783.9 | 0.0755 | 18.3 / 27.4 / 30.8 | 3196.6（300 页 / 30000 行） | 0.023 | 55.0 | 55.3 | 104.3 | 19.9 | 23 | ok |
| 100,000 | 121.29 MiB | 1270.4 | 7002.7 | 0.0700 | 18.5 / 24.7 / 31.1 | 6404.7（600 页 / 60000 行） | 0.021 | 55.5 | 57.9 | 118.3 | 18.1 | 23 | ok |

其它操作（均随规模基本不变，耗时由 NAS autocommit fsync ≈ 50 ms 主导）：

| 规模 | context 删除 ms | schedule 删除 ms | note 删除 ms | 重开首查 ms | WAL 构建后（checkpoint 前） | WAL checkpoint 后 |
|---:|---:|---:|---:|---:|---:|---:|
| 100 | 33.41 | 34.21 | 33.12 | 233.07 | 725,152 B | 0 |
| 1,000 | 29.86 | 29.64 | 29.99 | 230.25 | 1,837,552 B | 0 |
| 5,000 | 29.94 | 31.26 | 32.46 | 191.34 | 6,789,792 B | 0 |
| 10,000 | 36.42 | 29.91 | 30.32 | 264.66 | 13,122,232 B | 0 |
| 50,000 | 36.09 | 41.73 | 31.92 | 205.11 | 64,148,432 B | 0 |
| 100,000 | 35.18 | 32.62 | 34.22 | 251.35 | 128,045,512 B | 0 |

构建与测量后的行数（100,000 规模）：`taskEvents` 120,110；`permissions` 2,000；`briefs` 10；`schedules` 9（创建 10 个后删除 1 个用于删除延迟测量）；`contextSummaries` 4（提交 5 次压缩后对 1 个任务会话执行 invalidateHistory）；`contextNotes` 4；`notes` 表行 1（`bunny_mobile_notes` 为状态行结构，记忆条目存于行内 JSON）。`activeResources=0`（每个规模）。

## 3. 结论

1. **存储线性**：每消息约 1.27 KB（普通消息与每 10 条一条长 Markdown 的混合）；100,000 条消息 121.29 MiB，对应到手机端 100k 条聊天历史约 120 MiB 级，符合预期，无二次方放大。
2. **构建线性**：事务内 100 → 100,000 条构建 0.27 s → 7.0 s（约 0.07 ms/条），没有 O(N²)。
3. **读路径与规模无关**：最近 50 条分页在 100 与 100,000 时 P50 均 ≈ 17–18.5 ms、P99 ≈ 31 ms；不存在“历史越长首页越慢”。全量翻页每页 100 行（60,000 行 / 600 页 ≈ 6.4 s）为线性流式分页，单页内存有界。
4. **写路径**：事务内追加 P50 ≈ 0.02 ms/条；autocommit 单次 ≈ 55 ms 是沙箱 NAS 的 fsync 开销（同环境 `permissionClaim` 54–58 ms、删除 30–42 ms 同量级），不能归因于产品算法。
5. **删除与清理不随规模退化**：context/schedule/note 删除均 ≈ 30–42 ms（autocommit 主导），无全表扫描或级联雪崩迹象；`PRAGMA integrity_check` 在 6 个规模全部 `ok`。
6. **内存与句柄**：RSS 从 87.8 MiB 增至 118.3 MiB（+30.5 MiB，含 100k 消息构建期的临时对象与 SQLite 页缓存；heapUsed 12.5→18.1 MiB）；FD 恒为 23；`activeResources=0`。没有“缓存随历史无限增长”的证据；heap 在 50k→100k 时 19.9→18.1 MiB 还略有下降，说明 GC 后保留量不随规模线性上升。
7. **WAL 行为**：构建期 WAL 最大 ≈ 主库同等大小（一次大事务未 checkpoint）；`PRAGMA wal_checkpoint(TRUNCATE)` 后归零。Soak 中每 30 s `PASSIVE` checkpoint 保证长跑 WAL 不膨胀（见 `06-SOAK.md`）。

## 4. 口径与限制

- 所有绝对耗时均在 **NAS 挂载盘**上测得（见 `17-ENVIRONMENT.md`）：单次 autocommit ≈ 50 ms、读路径也有数十 ms 固定开销。手机端本地 UFS 上这些常量会显著更低；本轮结论只对“随规模变化的趋势/斜率/相对关系”作判断，不把绝对值当作设备端性能承诺。
- 基准只覆盖持久化与查询路径（bunny-task-events / permissions / notes / briefs / schedules / context-store），不覆盖 Flutter 渲染、网络与模型推理（分别属于 `10-V6-SCROLLING.md` 与 `11-OFFICIAL-GAP.md`）。
- 临时数据库在结果写入后被清理，仅保留 `results/db-scale.json` 中的统计值；复跑：`node --expose-gc bench/db-scale.mjs --result=db-scale.json --resume`。
