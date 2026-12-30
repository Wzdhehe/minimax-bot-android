<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Phase 3 · 真实墙钟 30 分钟混合负载、空对照与权限/缓存成本

基线 `origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`，独立 worktree `D:\Bunny-V17\MCode03\src`，分支 `qa/v17-runtime`，seed `20261107`。
环境：Windows 10.0.26300 x64、Node `v24.14.0`、`node:sqlite` SQLite `3.51.2`；无 Android 设备/模拟器，未调用付费模型或生产账号。

证据文件：
- `raw/v17-soak.json`：主 soak（短基准、30 分钟混合、5 分钟空对照、清理实验）。
- `raw/soak-mixed-samples.jsonl`：混合负载 31 个逐分钟样本。
- `raw/soak-idle-samples.jsonl`：主 soak 内空对照的首尾 2 个样本（旧版 sampler 只采首尾）。
- `raw/v17-idle.json` 与 `raw/soak-idle-minute-samples.jsonl`：修复 sampler 后独立 5 分钟逐分钟空对照。
- `raw/v17-cleanup.json`：建议清理 SQL 在独立一次性 DB 上的 17 项回归（17/17 OK）。

## 口径与隔离

| 口径 | 本阶段用法 |
| --- | --- |
| 真实时间 | 全部计时为宿主机墙钟（`setTimeout`/`Date.now`/`performance.now`）+ 真实 `node:sqlite` 文件 + 从 `--root` 加载的真实产品模块（schedules/task-scheduler/task-events/task-reports/permissions）。权限卡时间戳用固定 `BENCH_T0=1_800_000_000_000` 仅作确定性字段校验，不用于计时。 |
| 虚拟时间 | 无（本阶段不推进虚拟时钟）。 |
| 静态路径 | 权限表 SQL 审阅、`bunny-schedules.mjs:360` 的 100 条上限、`mediaLookup` 依赖回执的静态核对。 |
| 推断 | 无 Android/Flutter/QEMU 执行；Ubuntu cache 是合成文件系统模型；宿主指标不能换算真机帧率或省电比例。 |

- `--tmp D:/Bunny-V17/MCode03/tmp/p3` 固定在 D 盘；产品目录 `tmp/p3/soak-mixed/product`（`bunny.sqlite` + 模型 cache）与夹具目录 `tmp/p3/soak-mixed/fixture` 分开。`samples[]` 的 `temp.fixture` / `temp.product` / `temp.cache` 与 `fixture` / `product` 计数分列。
- **不手动清表**：soak 期间不执行任何对产品 DB 的 DELETE/VACUUM/重建（`cleanup.permissionRowsDeleted=0`）。删除只来自产品自身路径与夹具：通知队列 256 上限淘汰 105 次、cache unpack 轮换 59 次、fixture 临时文件 5s TTL 删除 121 次（`fixtureFilesRemoved`，与产品目录分开）。
- 清理实验（短基准里的 `cleanupExperiment` 与 `--phase cleanup`）只用 `tmp/p3/bench/*.sqlite` 一次性 DB，不触碰 soak 库。注：已产出的 `raw/v17-soak.json` 顶层 `notes` 旧文案写“after the soak”，实际 `cleanupExperiment` 在短基准内、mixed 之前运行；工具源码与本文已更正，原始 JSON 保留原样不改。
- 重测（主 soak、独立 idle、cleanup）均经 `run-locked.ps1` 同步持有命名互斥锁 `Local\BunnyV17Bench`。

## 短基准：N=1000 permission create（同一 seed/规模）

```powershell
& D:/Bunny-V17/MCode03/src/dsh-go/tooling/bunny-reliability/v17-runtime/run-locked.ps1 `
  -Root D:/Bunny-V17/MCode03/src -Phase soak -Seed 20261107 -Repeats 5 -Warmup 1 `
  -SoakMs 1800000 -IdleMs 300000 `
  -Out D:/Bunny-V17/MCode03/src/docs/research/v17-runtime/raw -Tmp D:/Bunny-V17/MCode03/tmp/p3
```

`runShortBench` 每轮新建一次性 DB（先 1 条 task fixture + 1 条 mainQuestion），执行 1000 次 `permissions.create`，再 200 次 `notifications` handler 镜像、100 次 `taskInbox` 镜像；首轮为冷启动单列，随后 1 次 warmup 不计，再 5 次测量。

| 指标 | 冷启动（1 次，单列） | 预热后中位数（5 次） | 5 次范围 | 样本数 |
| --- | ---: | ---: | --- | --- |
| 1000 次 permission create 墙钟（ms） | 9,633.135 | **6,280.788** | 5,633.095–6,585.428 | 5 轮 |
| DB 文件字节增量（B） | 327,680 | 327,680 | 327,680–327,680 | 5 轮 |
| DB 文件（轮前→轮后 B） | 192,512→520,192 | 192,512→520,192 | 同左 | 5 轮 |

- 冷启动单条插入：p50 9.351 / p95 10.797 / p99 14.246 / max 49.68 ms（sampleN=1000）。冷启动明显慢于预热，不作为稳态值。
- 预热后逐操作延迟（5 轮合并）：

| 操作 | p50 ms | p95 ms | p99 ms | max ms | mean ms | sampleN |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| permission create | 5.514 | 7.240 | 9.898 | 557.795 | 6.130 | 5,000 |
| notifications handler | 0.0816 | 0.2105 | 0.3788 | 0.7253 | 0.0996 | 1,000 |
| inbox handler | 0.0877 | 0.1788 | 0.3040 | 0.6244 | 0.1030 | 500 |

- 5 次测量轮次（ms）：round-0 6,280.788、round-1 5,633.095、round-2 5,769.029、round-3 6,396.659、round-4 6,585.428；每轮 `dbBefore=192,512`、`dbAfter=520,192`、`delta=327,680`。
- 短基准内清理实验（独立一次性 DB）：1000 行 → 520,192 B / 127 pages；推进 61s 后 `permissions.pending()` 返回 0；对过期卡迟到 claim 返回 `permission_expired`（行被标记 completed/expired 但保留）；建议 SQL 删除 999 条过期 pending 后剩 1 行、文件仍 520,192 B（freelist 80）；再填充 1000 条后 1,001 行且仍为 520,192 B（页复用，freelist 0）。

## 30 分钟混合负载（真实墙钟）

- 实测窗口：`startedAt 2026-12-30T08:24:53.049Z` → `finishedAt 2026-12-30T08:54:53.255Z`，`actualMs=1800.206`（请求 1,800,000 ms）。主 soak 总 `wallMs=2,100,390`（含空对照）。
- 合成、本地、无网络/付费模型的负载（全部真实计时器）：
  - 每 2s：1 次 permission create（`browser` 合成 URL、TTL 60s）+ 1 次 `/bunny/notifications` handler；
  - 每 4s：1 次 `/task/inbox` handler；
  - 每 5s：1 次真实 `taskReports.deliver` + 1 条夹具 notice（进入 256 上限通知队列）；
  - 每 10s：1 次 schedule create（`kind:'task'`、一次性、`runAtMs=now+5s`），到点 `schedules.tick()`；
  - 每 30s：1 次 `permissions.pending()` 查询 + 尝试 claim 1 条过期 pending；1 次 cache 轮换（保留 `rootfs.sha256`、替换 `unpack-*.part`）；
  - 每 15s：夹具写 4KB 临时文件，5s 后夹具删除；每 20s：1 条 mainAsk fixture 写入 `preview_messages`。
- `ops`：notifications 901、inbox 450、permissionsCreated 901、permissionPendingQueries 60、expiredClaimAttempts 58、expiredClaimsRejected 58、reportsDelivered 361、schedulesCreated 100、scheduleTicks 100、noticesAdded 361、mainQuestionsAdded 90、fixtureFilesCreated 121、fixtureFilesDeleted 121、cacheCycles 60、cacheUnpackRemoved 59。
  - **调度上限说明**：`scheduleCreate` 延迟分布 `sampleN=180` 是 180 次尝试，其中成功创建 100 个、其余 80 次被 `bunny-schedules.mjs:360` 的 `check(list().length < 100)` 拒绝（`invalid_schedule`）并计入延迟数组；不能当成 180 次成功调度。最终 `bunny_mobile_schedules=100`（job 到点后仍保留在表内，仅状态变化）。
- 产品计数器（`productCounters`，均来自真实模块路径）：notificationsHandler 901、taskInboxHandler 450、taskQueryListPendingRequests 1,351、scheduleWakeState 901、tasksHasWakeWork 901、tasksHasActiveTasks 450、mainQuestionMetaReads 2,733、mainQuestionMetaWrites 87、notificationsSqlReads 6,538、notificationsSqlWrites 87、taskInboxSqlReads 3,150、taskInboxSqlWrites 0、eventsReturned 148,838、pendingReturned 2,646、noticeQueueInserts 361、noticeQueueDeletes 105、noticeCapEvictions 105、dispatchCalls 100、scheduleCreateCalls 180。
  - `notificationsSqlWrites=87` 与 `mainQuestionMetaWrites=87` 对应主聊天 ask 到期的 `preview_messages.meta` 写回。`scheduleNotify=0` 因为本阶段 task 调度成功时不发通知。
  - `/bunny/notifications` 每次返回队列内全部 notices；队列达到 256 上限后累计返回 148,838 条事件（平均约 165 条/poll），属于产品现有“全量回带 notices”的响应形状成本（合成通知，不代表真机包大小/耗电）。
- DB 最终表行（`dbRowsFinal`，合计 **2,009 行**）：`preview_permission_requests` 901、`bunny_task_reports` 361、`bunny_notice_queue` 256、`preview_messages` 90、`bunny_mobile_schedules` 100、`bunny_mobile_origins` 100、`bunny_schedule_receipts` 100、`bunny_cron_runs` 100、`bunny_task_runtime` 1，其余表 0。DB 由 192,512 B（47 pages）→974,848 B（238 pages，pageSize 4096）；无手动 DELETE/VACUUM。
- 内存/句柄/FD（31 个样本，0.1–1800.2s）：
  - RSS 53.95–68.71 MB（首 68.33 / 末 56.50；峰值在 360.9s；600s 后回落，非单调增长）；heapUsed 10.96–14.76 MB（首 14.76 / 末 14.40，期末未超过初始）；heapTotal 12.96–18.20 MB（首 18.20 / 末 16.11）；external 3.74–3.75 MB（稳定）。
  - activeHandles 全程 1；libuv handle 数全程 10；activeResources 只有 `PipeWrap:1` 与运行循环期间的 `Timeout:2`（宿主 sampler/step 定时器；末尾回到 `PipeWrap:1`），未见持续增长的句柄资源。
  - **FD**：win32 无 `/proc/self/fd`，`fd.count=null` 标注 N/A；未在 Node 内 fork 采系统句柄数。这只表示 Windows 适配限制，不代表 Android FD 数。
- 临时文件与缓存保留：
  - fixture 目录：文件数 0–1（每次 4,096 B），累计创建/删除 121/121，样本末为 0；与产品目录分开。
  - product 目录（DB + cache 模型）：文件数 1→3（首 192,512 B → 末 979,072 B = DB 974,848 + cache 4,224）；cache 从 60s 起稳定为 2 文件 / 4,224 B：`rootfs.sha256` 4,096 B 始终保留 + 当前 `unpack-N.part` 128 B 轮换（60 次轮换、59 次旧 unpack 删除）。cache 总量不随轮换次数增长。
  - `jobDirsRemoved=0`：本阶段没有真实 Ubuntu job 目录操作（cache 仅为文件系统模型，非 JVM 执行）。
- 清理计数（最终）：permissionRowsDeleted **0**、permissionExpiredMarked 58、noticeCapEvictions 105、noticeQueueDeletes 105、cacheUnpackRemoved 59、fixtureFilesRemoved 121、noticeStartupDeleted 0、jobDirsRemoved 0。
- 混合负载延迟分布（宿主毫秒）：

| 操作 | p50 | p95 | p99 | max | mean | sampleN |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| notifications | 0.4153 | 6.1636 | 7.2874 | 10.3586 | 1.0885 | 901 |
| inbox | 0.1407 | 0.5407 | 1.0782 | 1.7383 | 0.2226 | 450 |
| permissionCreate | 7.1034 | 15.8653 | 25.5293 | 144.8438 | 9.3132 | 901 |
| reportDeliver | 12.5872 | 22.0702 | 24.9278 | 42.3233 | 13.9307 | 361 |
| scheduleCreate（含 80 次上限拒绝） | 5.6724 | 9.6255 | 12.9282 | 20.6742 | 4.1394 | 180 |
| scheduleTick | 12.3749 | 19.5138 | 28.1229 | 33.0396 | 13.8150 | 100 |

### 每分钟样本（31 个；逐行原始在 `raw/soak-mixed-samples.jsonl`）

列说明：`active/libuv` = activeHandles/libuv handle 数；`resources` = activeResources；FD 在 win32 为 N/A；`fixture 文件/B`、`product 文件/B`、`cache 文件/B` 分列；`sched/receipt/origin/cron` 为 4 张调度表；末列 `清理标记/淘汰/unpack/fixDel` = permissionExpiredMarked / noticeCapEvictions / cacheUnpackRemoved / fixtureFilesRemoved（累计）。

| min | 秒 | active/libuv | resources | RSS MB | heapUsed | heapTotal | ext | FD | fixture 文件/B | product 文件/B | cache 文件/B | DB B/pages | perm | reports | sched/receipt/origin/cron | notice | msg | 总行 | 清理标记/淘汰/unpack/fixDel |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | 0.1 | 1 | 10 | PipeWrap:1 | 68.33 | 14.76 | 18.20 | 3.74 | N/A | 0/0 | 1/192512 | 0/0 | 192512/47p | 0 | 0 | 0/0/0/0 | 0 | 0 | 1 | 0/0/0/0 |
| 1 | 60.5 | 1 | 10 | PipeWrap:1,Timeout:2 | 68.17 | 10.96 | 12.96 | 3.75 | N/A | 1/4096 | 3/213120 | 2/4224 | 208896/51p | 30 | 12 | 6/6/5/5 | 12 | 3 | 80 | 0/0/1/3 |
| 2 | 121.0 | 1 | 10 | PipeWrap:1,Timeout:2 | 68.21 | 11.27 | 12.96 | 3.75 | N/A | 1/4096 | 3/237696 | 2/4224 | 233472/57p | 60 | 24 | 12/12/11/11 | 24 | 6 | 161 | 2/0/3/7 |
| 3 | 180.7 | 1 | 10 | PipeWrap:1,Timeout:2 | 68.20 | 11.48 | 12.96 | 3.75 | N/A | 1/4096 | 3/258176 | 2/4224 | 253952/62p | 90 | 36 | 18/18/17/17 | 36 | 9 | 242 | 4/0/5/11 |
| 4 | 240.9 | 1 | 10 | PipeWrap:1,Timeout:2 | 68.67 | 11.09 | 12.96 | 3.75 | N/A | 1/4096 | 3/278656 | 2/4224 | 274432/67p | 120 | 48 | 24/24/23/23 | 48 | 12 | 323 | 6/0/7/15 |
| 5 | 300.4 | 1 | 10 | PipeWrap:1,Timeout:2 | 68.53 | 11.75 | 12.96 | 3.75 | N/A | 1/4096 | 3/303232 | 2/4224 | 299008/73p | 150 | 60 | 30/30/29/29 | 60 | 15 | 404 | 8/0/9/19 |
| 6 | 360.9 | 1 | 10 | PipeWrap:1,Timeout:2 | 68.71 | 11.64 | 13.22 | 3.75 | N/A | 1/4096 | 3/340096 | 2/4224 | 335872/82p | 180 | 72 | 36/36/35/35 | 72 | 18 | 485 | 10/0/11/23 |
| 7 | 420.4 | 1 | 10 | PipeWrap:1,Timeout:2 | 65.95 | 11.67 | 13.22 | 3.75 | N/A | 1/4096 | 3/389248 | 2/4224 | 385024/94p | 210 | 84 | 42/42/41/41 | 84 | 21 | 566 | 12/0/13/27 |
| 8 | 480.8 | 1 | 10 | PipeWrap:1,Timeout:2 | 66.07 | 11.91 | 13.48 | 3.75 | N/A | 1/4096 | 3/426112 | 2/4224 | 421888/103p | 240 | 96 | 48/48/47/47 | 96 | 24 | 647 | 14/0/15/31 |
| 9 | 540.3 | 1 | 10 | PipeWrap:1,Timeout:2 | 66.28 | 12.26 | 13.48 | 3.75 | N/A | 1/4096 | 3/442496 | 2/4224 | 438272/107p | 270 | 108 | 54/54/53/53 | 108 | 27 | 728 | 16/0/17/35 |
| 10 | 601.0 | 1 | 10 | PipeWrap:1,Timeout:2 | 54.44 | 11.84 | 13.75 | 3.75 | N/A | 1/4096 | 3/467072 | 2/4224 | 462848/113p | 300 | 120 | 60/60/59/59 | 120 | 30 | 809 | 18/0/19/39 |
| 11 | 660.4 | 1 | 10 | PipeWrap:1,Timeout:2 | 54.57 | 12.54 | 13.75 | 3.75 | N/A | 1/4096 | 3/491648 | 2/4224 | 487424/119p | 330 | 132 | 66/66/65/65 | 132 | 33 | 890 | 20/0/21/43 |
| 12 | 720.9 | 1 | 10 | PipeWrap:1,Timeout:2 | 55.20 | 12.53 | 14.01 | 3.75 | N/A | 1/4096 | 3/524416 | 2/4224 | 520192/127p | 360 | 144 | 72/72/71/71 | 144 | 36 | 971 | 22/0/23/47 |
| 13 | 780.1 | 1 | 10 | PipeWrap:1,Timeout:2 | 54.15 | 12.50 | 14.01 | 3.75 | N/A | 1/4096 | 3/565376 | 2/4224 | 561152/137p | 389 | 157 | 78/78/77/77 | 157 | 39 | 1053 | 24/0/25/52 |
| 14 | 840.7 | 1 | 10 | PipeWrap:1,Timeout:2 | 53.95 | 12.90 | 14.27 | 3.75 | N/A | 1/4096 | 3/598144 | 2/4224 | 593920/145p | 419 | 169 | 84/84/83/83 | 169 | 42 | 1134 | 26/0/27/56 |
| 15 | 900.2 | 1 | 10 | PipeWrap:1,Timeout:2 | 54.63 | 13.11 | 14.53 | 3.75 | N/A | 1/4096 | 3/651392 | 2/4224 | 647168/158p | 449 | 181 | 90/90/89/89 | 181 | 45 | 1215 | 28/0/29/60 |
| 16 | 960.9 | 1 | 10 | PipeWrap:1,Timeout:2 | 54.56 | 13.45 | 14.53 | 3.75 | N/A | 1/4096 | 3/684160 | 2/4224 | 679936/166p | 479 | 193 | 96/96/95/95 | 193 | 48 | 1296 | 30/0/31/64 |
| 17 | 1020.3 | 1 | 10 | PipeWrap:1,Timeout:2 | 55.04 | 13.73 | 15.06 | 3.75 | N/A | 1/4096 | 3/708736 | 2/4224 | 704512/172p | 509 | 205 | 100/100/100/100 | 205 | 51 | 1371 | 32/0/33/68 |
| 18 | 1080.9 | 1 | 10 | PipeWrap:1,Timeout:2 | 55.26 | 13.94 | 15.06 | 3.75 | N/A | 1/4096 | 3/729216 | 2/4224 | 724992/177p | 539 | 217 | 100/100/100/100 | 217 | 54 | 1428 | 34/0/35/72 |
| 19 | 1140.5 | 1 | 10 | PipeWrap:1,Timeout:2 | 55.82 | 13.53 | 15.06 | 3.75 | N/A | 1/4096 | 3/749696 | 2/4224 | 745472/182p | 569 | 229 | 100/100/100/100 | 229 | 57 | 1485 | 36/0/37/76 |
| 20 | 1201.0 | 1 | 10 | PipeWrap:1,Timeout:2 | 55.64 | 13.58 | 15.06 | 3.75 | N/A | 1/4096 | 3/766080 | 2/4224 | 761856/186p | 599 | 241 | 100/100/100/100 | 241 | 60 | 1542 | 38/0/39/80 |
| 21 | 1260.6 | 1 | 10 | PipeWrap:1,Timeout:2 | 54.68 | 13.69 | 15.32 | 3.75 | N/A | 1/4096 | 3/786560 | 2/4224 | 782336/191p | 629 | 253 | 100/100/100/100 | 253 | 63 | 1599 | 40/0/41/84 |
| 22 | 1320.2 | 1 | 10 | PipeWrap:1,Timeout:2 | 55.20 | 13.78 | 15.32 | 3.75 | N/A | 1/4096 | 3/807040 | 2/4224 | 802816/196p | 660 | 265 | 100/100/100/100 | 256 | 66 | 1648 | 42/9/43/88 |
| 23 | 1380.7 | 1 | 10 | PipeWrap:1,Timeout:2 | 55.08 | 13.85 | 15.32 | 3.75 | N/A | 1/4096 | 3/827520 | 2/4224 | 823296/201p | 691 | 277 | 100/100/100/100 | 256 | 69 | 1694 | 44/21/45/92 |
| 24 | 1440.3 | 1 | 10 | PipeWrap:1,Timeout:2 | 55.42 | 13.91 | 15.32 | 3.75 | N/A | 1/4096 | 3/848000 | 2/4224 | 843776/206p | 721 | 289 | 100/100/100/100 | 256 | 72 | 1739 | 46/33/47/96 |
| 25 | 1500.8 | 1 | 10 | PipeWrap:1,Timeout:2 | 55.68 | 13.99 | 15.58 | 3.75 | N/A | 1/4096 | 3/872576 | 2/4224 | 868352/212p | 751 | 301 | 100/100/100/100 | 256 | 75 | 1784 | 48/45/49/100 |
| 26 | 1560.4 | 1 | 10 | PipeWrap:1,Timeout:2 | 55.87 | 14.07 | 15.84 | 3.75 | N/A | 1/4096 | 3/893056 | 2/4224 | 888832/217p | 781 | 313 | 100/100/100/100 | 256 | 78 | 1829 | 50/57/51/104 |
| 27 | 1621.0 | 1 | 10 | PipeWrap:1,Timeout:2 | 55.75 | 14.15 | 15.84 | 3.75 | N/A | 1/4096 | 3/913536 | 2/4224 | 909312/222p | 811 | 325 | 100/100/100/100 | 256 | 81 | 1874 | 52/69/53/108 |
| 28 | 1680.6 | 1 | 10 | PipeWrap:1,Timeout:2 | 56.08 | 14.22 | 15.84 | 3.75 | N/A | 1/4096 | 3/929920 | 2/4224 | 925696/226p | 841 | 337 | 100/100/100/100 | 256 | 84 | 1919 | 54/81/55/112 |
| 29 | 1740.1 | 1 | 10 | PipeWrap:1,Timeout:2 | 56.23 | 14.35 | 16.11 | 3.75 | N/A | 1/4096 | 3/942208 | 2/4224 | 937984/229p | 871 | 349 | 100/100/100/100 | 256 | 87 | 1964 | 56/93/57/116 |
| 30 | 1800.2 | 1 | 10 | PipeWrap:1 | 56.50 | 14.40 | 16.11 | 3.75 | N/A | 0/0 | 3/979072 | 2/4224 | 974848/238p | 901 | 361 | 100/100/100/100 | 256 | 90 | 2009 | 58/105/59/121 |

### 5 分钟空对照（主 soak 内 + 独立逐分钟复核）

- **主 soak 内空对照**（`raw/v17-soak.json` 的 `idle`，`raw/soak-idle-samples.jsonl`）：`actualMs=300.184`（startedAt 08:54:53.453Z → finishedAt 08:59:53.637Z）；应用流量全 0（notifications/inbox/permissions/reports/schedules/notices/fixture files/cache cycles 均 0），cleanup 全 0，`finalRows` 仅 `bunny_task_runtime=1`。因该次运行使用修复前 sampler，只有 2 个样本（0.1 / 300.2s）：RSS 57.43→57.50 MB，heapUsed 14.54→14.71 MB，heapTotal 17.15 MB 不变，external 3.75 MB，activeHandles 1 / libuv 10，product 文件 1/192,512 B，DB 1 行不变。无应用流量时宿主 Node 进程本身也有小幅波动（heapUsed +0.16 MB），因此不能把空对照的波动当作产品泄漏或释放证据；它的意义是给出 mixed 增长之外的无流量基线。
- **独立逐分钟空对照**（`raw/v17-idle.json`，`raw/soak-idle-minute-samples.jsonl`；sampler 修复后运行 `--phase idle -IdleMs 300000`）：`actualMs=300.190`（09:02:12.324Z → 09:07:12.514Z），**6 个逐分钟样本**（0.1/60.7/120.3/180.8/240.4/300.2s）；全部应用计数与 cleanup 为 0，`finalRows` 仅 task_runtime 1，fixture/cache 0 文件，DB 192,512 B / 47 pages 恒定，product 1 文件恒定；activeHandles=1、libuv=10；RSS 59.54–60.85 MB，heapUsed 9.71–11.02 MB，heapTotal 11.91–18.99 MB，external 3.74–3.83 MB。逐分钟表：

| min | 秒 | active/libuv | resources | RSS MB | heapUsed MB | heapTotal MB | ext MB | FD | fixture 文件/B | product 文件/B | cache 文件/B | DB B/pages | perm | runtime | 总行 | cleanup 合计 |
| --- | ---: | --- | --- | ---: | ---: | ---: | ---: | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| 0 | 0.1 | 1 | 10 | PipeWrap:1 | 59.54 | 11.02 | 18.99 | 3.83 | N/A | 0/0 | 1/192512 | 0/0 | 192512/47p | 0 | 1 | 1 | 0 |
| 1 | 60.7 | 1 | 10 | PipeWrap:1,Timeout:2 | 60.10 | 9.71 | 11.91 | 3.74 | N/A | 0/0 | 1/192512 | 0/0 | 192512/47p | 0 | 1 | 1 | 0 |
| 2 | 120.3 | 1 | 10 | PipeWrap:1,Timeout:2 | 60.33 | 9.91 | 12.17 | 3.74 | N/A | 0/0 | 1/192512 | 0/0 | 192512/47p | 0 | 1 | 1 | 0 |
| 3 | 180.8 | 1 | 10 | PipeWrap:1,Timeout:2 | 60.36 | 10.01 | 12.17 | 3.74 | N/A | 0/0 | 1/192512 | 0/0 | 192512/47p | 0 | 1 | 1 | 0 |
| 4 | 240.4 | 1 | 10 | PipeWrap:1,Timeout:2 | 60.47 | 10.13 | 12.17 | 3.74 | N/A | 0/0 | 1/192512 | 0/0 | 192512/47p | 0 | 1 | 1 | 0 |
| 5 | 300.2 | 1 | 10 | PipeWrap:1 | 60.85 | 10.26 | 12.17 | 3.74 | N/A | 0/0 | 1/192512 | 0/0 | 192512/47p | 0 | 1 | 1 | 0 |

- 列中的 `Timeout:2` 为宿主采样/步进定时器，对应的是 Node harness 自身而非 Android 产品进程；末尾回到 `PipeWrap:1`。两个空对照的差异（RSS 基线 57.4 vs 59.5 MB）来自不同 Node 进程实例的冷启动状态，属宿主噪声。

## `preview_permission_requests` 与缓存保留；每千次成本

### 静态事实（源码锚点）

- `dsh-go/tooling/android-node-probe/bunny-permissions.mjs:55-76` 建表 `preview_permission_requests` 与索引 `preview_permission_open`；`:84` `pending()` 只 SELECT `status='pending' AND expires_at>?`；`:107` `expireStmt` 只 UPDATE 为 `completed/outcome='expired'`；`:198` `revoke()` 复用 `expireStmt`；`:203` `finish()`；`:216` `recoverInterrupted()` 只把 `status='claimed'` 行 UPDATE 为 `completed/needs_review`。全仓检索无 `DELETE FROM preview_permission_requests`、无保留期清理任务或启动清理。
- `dsh-go/tooling/android-node-probe/bunny-chief-knowledge.mjs:7-39` 的 `mediaLookup()` 查询 `preview_permission_requests` 中 `action='mmx' AND decision='allow' AND status='completed' AND outcome='executed'` 的授权回执行（并 JOIN `preview_messages`）；清理不能删这类回执。
- 权限表无外键（`PRAGMA foreign_key_list('preview_permission_requests')` 为空），但产品查询依赖 pending/expires 状态与回执行；清理必须保留 `claimed`、`executed`、`denied`、`revoked` 与未过期 `pending`。

### 增长量化

- 短基准（独立一次性 DB）：1000 行 = 6,280.788 ms 中位数（5 次范围 5,633.095–6,585.428），DB +327,680 B（≈327.7 B/行，5 轮全部相同）；冷启动 9,633.135 ms（单列）。
- 混合 30min：创建 901 条、`permissionRowsDeleted=0`、最终仍为 901 行；58 次过期 claim 被拒只标记 `completed/expired` 不删行；按 2s 一条的合成负载约 0.5 行/秒，30 分钟净增 901 行（按短基准线性外推约 295 KB，属推断；实测全库增量 782,336 B 含其他表）。
- 缓存保留：60 次轮换、59 次旧 unpack 清理；rootfs 1 文件 4,096 B 恒定，cache 总计 2 文件 4,224 B 恒定，没有随权限条数增长（两者相互独立；每千次权限创建对应的缓存成本≈0 B）。注意 cache 是合成文件系统模型，不是 JVM/QEMU 实测。

### 给 Codex C 的最小修复（不改产品源码，仅建议）

1. 在 `createPermissionStore` 初始化建表/索引之后（`bunny-permissions.mjs:76` 后）执行一次，或挂到现有维护 tick 周期执行：

```sql
DELETE FROM preview_permission_requests
 WHERE status='pending' AND expires_at<=?;   -- 绑定当前 now()
```

2. 不要删除：`status='claimed'`（崩溃恢复/会话恢复）、`status='completed' AND outcome='executed'`（`mediaLookup` 回执）、`decision='deny'` / `outcome` 为 `expired`/`revoked` 等 terminal/审计行（迟到点击判定与审计）、未过期 `pending`、以及任何调度表。
3. 可选但本报告未作为已验 SQL：若要限制 terminal 行长期增长，可另设长保留期只清 `status='completed' AND outcome!='executed' AND completed_at < now-retention`（始终保留 executed 行）；需单独确认审计/产品策略并补测试。
4. 不建议缩小既有 5s 审批轮询或扩大 TTL 来换成本；它们属于审批注意态语义（见 Phase 1）。

### 独立一次性 DB 回归（`raw/v17-cleanup.json`，17/17 通过）

| 检查项 | 证明的内容 |
| --- | --- |
| expired-pending-deleted | 过期 pending 被删（`beforeRows=6 → afterRows=5`，`deleted=1`） |
| unexpired-pending-retained / unexpired-still-claimable-after-prune | 未过期 pending 保留，清理后仍可 claim 为 claimed/allow |
| claimed-inflight-retained-past-expiry / claimed-recoverable-after-prune | claimed 行过期后保留；清理后 `recoverInterrupted` 仍把它转 `completed/needs_review`（会话恢复） |
| executed-created / executed-receipt-retained / executed-outcome-intact | 合法卡完成 `finish('executed')`；回执保留且 `outcome='executed'` |
| denied-receipt-retained / denied-late-claim-closed | deny 回执保留；迟到 claim 被拒 `permission_closed` |
| revoked-retained / revoked-late-claim-closed | `revoke()` 行保留；迟到 claim 被拒 `permission_closed`（撤权保持） |
| schedules-untouched-by-prune | 清理前后 `bunny_mobile_origins`/`bunny_mobile_schedules`/`bunny_schedule_receipts` 行数不变 |
| schedule-fires-once-after-prune | 清理后把时钟推到原 `runAtMs`，`tick()` 恰好触发 1 次 reminder 通知（`scheduleNotify=1`、notices=1、dispatchCalls=0）（调度保持） |
| no-foreign-keys-to-permissions | 权限表无外键 |
| expired-missing-action-rejected | 清理后旧过期卡迟到点击返回 `permission_missing`（不执行） |
| overbroad-delete-would-lose-protected-rows | 负对照：`DELETE ... WHERE expires_at<=now` 会删掉 claimed/denied/revoked/executed 共 4 行（`lostClaimed=true`、`lostExecuted=true`）；事务回滚后恢复（`rollbackRestored=true`），故 WHERE 必须限定 `status='pending'` |

- 计数：`beforeRows 6`、`deleted 1`、`afterRows 5`、`claimedRecovered 2`、`executedCreated true`、`revoked true`、`schedBefore=schedAfter={origins:0,schedules:1,receipts:1}`、`overbroadBefore 4`、`overbroad={wouldDelete:4,lostClaimed:true,lostExecuted:true,rollbackRestored:true}`、`scheduleFired true`。
- 短基准内清理实验（与回归同一 SQL、不同场景）：1000 条过期 pending → 删 999，保留 1 条被迟到 claim 标记 `completed/expired` 的行；再填充 1000 条 → 1,001 行且文件仍 520,192 B（freelist 80→0，页复用）。

### 每千次成本汇总（宿主墙钟；不能换算真机）

| 维度 | 每千次成本 / 结论 | 口径与证据 |
| --- | --- | --- |
| permission create | 6,280.788 ms（5 次中位数，范围 5,633.095–6,585.428），DB +327,680 B（≈328 B/行），保留率 1000/1000；冷启动单列 9,633.135 ms | 短基准 N=1000，真实 SQLite 文件 |
| notifications handler | 单次 p50 0.0816 ms（sampleN=1000）→ p50×1000 ≈ 81.6 ms/千次（推算）；混合中 p50 0.4153 ms（sampleN=901） | 短基准 / 混合 |
| inbox handler | 单次 p50 0.0877 ms（sampleN=500）→ ≈87.7 ms/千次（推算）；混合中 p50 0.1407 ms（sampleN=450） | 短基准 / 混合 |
| report deliver | 混合 p50 12.587 ms / p95 22.070 ms（sampleN=361）；p50×1000 ≈ 12.6 s/千次（推算，仅宿主） | 混合 |
| schedule create | 180 次尝试（100 成功、80 因 100 条上限被拒）p50 5.672 ms（sampleN=180，含拒绝）；成本不能按 180 次成功计 | 混合 + `bunny-schedules.mjs:360` |
| schedule tick | 混合 p50 12.375 ms / p95 19.514 ms（sampleN=100） | 混合 |
| cache 保留 | 60 次轮换：rootfs 保留 1 文件 4,096 B + 当前 unpack 128 B；59 次清理旧 unpack；cache 恒定 4,224 B，不随次数增长 | 合成文件模型（非 JVM） |
| notice 上限 | 361 条加入、105 次淘汰；队列稳定 256 行，响应累计回带 148,838 条 events（901 poll，均值 165.2 条/poll） | 混合；产品 256 上限 |

## 未测项与边界

- 无 Android 真机/模拟器、Flutter、AlarmManager/WorkManager/Doze、通知渠道、WebView、Ubuntu QEMU/JVM；未编译 Kotlin/Java；本阶段 Node 实测不能换算真机帧率或省电比例。
- FD 在 win32 为 N/A（无 `/proc/self/fd`），只记录 activeHandles/libuv/activeResources；未 fork 采系统句柄数。
- Cache 是磁盘文件模型（`rootfs.sha256` / `unpack-*.part`），不是真实 JVM 执行或 rootfs 解包；`jobDirsRemoved=0` 表示未执行真实 Ubuntu job。
- 清理实验只在独立一次性 DB 上验证；soak 主库保留全部 901 行权限记录作为证据，未删除。
- `eventsReturned` 增长未做 HTTP/序列化字节级测量（未启 HTTP 服务），只是代码路径计数。
- 所有数据均为合成、本地运行；未读取私密聊天、未调用付费模型或生产账号。最短真机复核操作见 `REPORT.md` 未测项表。
