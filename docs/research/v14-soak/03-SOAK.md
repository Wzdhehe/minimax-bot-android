# 03 92 分钟真实墙钟三臂稳定性 soak

## 运行配置（先固定，再执行）

- 被测：`fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（`/workspace/v14/soak`）
- 环境：Linux x86_64（Debian 12 容器），2 vCPU，5 GiB RAM 上限；Node **v24.22.3**（`/workspace/v14/node24/bin/node`）。
- 命令（三臂同时启动、同机同夹具、各自独立 SQLite，每臂节流上限 9 轮/s）：

```bash
cd /workspace/v14/soak/dsh-go/tooling/bunny-reliability/v14-soak
PATH=/workspace/v14/node24/bin:$PATH ROOT=/workspace/v14/soak OUT="$PWD/out/soak-v13" \
  TOTAL=5520 SEGMENT=900 INTERVAL=15 MAX_RATE=9 bash soak/run-arms.sh
```

- 目标真实墙钟：5520 s（92.0 min，>90 min）；每段 900 s，共 6 段 900 s + 1 段 120 s，
  每段新 Node 进程、共用同一 SQLite 文件，段初调用 `recoverInterrupted` 模拟重启恢复；
  实际运行累计以各段 `endedAt - startedAt` 求和（不含段间极短重启间隙），墙钟 span 另列。
- 采样：每 15 s 一次，逐行追加 JSONL（内存不保留历史样本）；每次调用两次 `global.gc()`
  并分别记录 GC 前/后 RSS、heapTotal、heapUsed、external、arrayBuffers；同时记录
  `/proc/self/fd`、`process.getActiveResourcesInfo()` 类型计数、SQLite db/wal/shm 字节、
  审批按 `status/outcome` 分组计数、夹具创建/清理/保留量。每次采样后做一次合成敏感串扫描
  （每 100 轮一次诊断快照扫描），`secretLeaks=0`。
- 夹具时间：每次迭代把合成时钟 `synthNow` 前进 1000 ms，并创建 `createdAt=now-45d` 的历史
  终态审批（远早于 30 天保留期）；因此一个臂的模拟时间 ≈ 迭代数 × 1 s（另加固定 45 天偏移），
  与实际墙钟（约 7.5 轮/s）不同。审批状态使用假时钟，不依赖真实系统时间。
- 三臂定义：`bounded`（每 50 轮调用产品保留期 API；V13 无 API，故明确使用夹具侧
  `LIMIT 400` 清理 completed 非 needs_review 行并单独计 `fixturePruned`）、
  `no-cleanup`（绝不删任何产品审批行，仅 `--max-rows=120000` 安全阀）、
  `empty`（空表仅采样）。
- 启动（UTC）：bounded/no-cleanup/empty = 06:12:10.804 / 06:12:10.811 / 06:12:10.860（2026-12-29）；
- 结束（UTC）：07:44:15.844 / 07:44:16.977 / 07:44:15.672；墙钟 span 5525.040 / 5526.166 / 5524.812 秒（92.08 / 92.10 / 92.08 分钟）。

### 运行规模与真实墙钟

| 指标 | bounded | no-cleanup | empty |
| --- | ---: | ---: | ---: |
| 目标/实际运行 (s) | 5520.000 / 5521.014 | 5520.000 / 5520.751 | 5520.000 / 5520.451 |
| 墙钟起止 span (s) | 5525.040 | 5526.166 | 5524.812 |
| 分段数 / 每段新进程 | 7 | 7 | 7 |
| 迭代总数 / 速率 (轮/s) | 41321 / 7.484 | 41408 / 7.500 | 0 / 0.000 |
| 错误数 / 秘密检查泄漏 | 0 / 0 (检查 418) | 0 / 0 (检查 417) | 0 / 0 (检查 0) |
| 样本数 / 平均间隔 (s) | 382 / 14.5 | 381 / 14.54 | 382 / 14.5 |
| 清理 API | 无（夹具侧清理） | 无（夹具侧清理） | 无（夹具侧清理） |
| 段初恢复 claimed 行 | 12 | 12 | 0 |

### 内存与 GC（每样本两次 global.gc，MiB）

| 指标 | bounded | no-cleanup | empty |
| --- | ---: | ---: | ---: |
| RSS 首→末 | 88.281 → 90.586（min 87.543 / max 92.664） | 88.012 → 92.051（min 88.012 / max 98.527） | 87.953 → 87.652（min 87.277 / max 88.645） |
| RSS 首四分位→末四分位 | 91.244 → 91.582（+0.37%） | 93.009 → 96.316（+3.56%） | 87.928 → 87.685（-0.28%） |
| heapUsed GC 前 首→末 | 10.598 → 9.815（min 9.815 / max 12.933） | 10.513 → 10.105（min 9.886 / max 12.949） | 10.566 → 9.513（min 9.485 / max 10.566） |
| heapUsed GC 后 首→末 | 9.409 → 9.794（min 9.405 / max 9.891） | 9.405 → 9.775（min 9.402 / max 9.886） | 9.403 → 9.504（min 9.403 / max 9.534） |
| heapUsed GC 后 首四分位→末四分位 | 9.816 → 9.832（+0.17%） | 9.809 → 9.826（+0.18%） | 9.505 → 9.511（+0.06%） |
| external GC 前 首→末 | 3.948 → 3.948（min 3.948 / max 3.951） | 3.948 → 3.948（min 3.948 / max 4.010） | 3.948 → 3.948（min 3.948 / max 3.948） |
| external GC 后 首→末 | 3.948 → 3.948（min 3.948 / max 3.948） | 3.948 → 3.948（min 3.948 / max 3.948） | 3.948 → 3.948（min 3.948 / max 3.948） |
| external GC 后 首四分位→末四分位 | 3.948 → 3.948（+0%） | 3.948 → 3.948（+0%） | 3.948 → 3.948（+0%） |
| arrayBuffers GC 前 首→末 | 0.206 → 0.206（min 0.206 / max 0.209） | 0.206 → 0.206（min 0.206 / max 0.268） | 0.206 → 0.206（min 0.206 / max 0.206） |
| arrayBuffers GC 后 首→末 | 0.206 → 0.206（min 0.206 / max 0.206） | 0.206 → 0.206（min 0.206 / max 0.206） | 0.206 → 0.206（min 0.206 / max 0.206） |
| arrayBuffers GC 后 首四分位→末四分位 | 0.206 → 0.206（+0%） | 0.206 → 0.206（+0%） | 0.206 → 0.206（+0%） |
| GC 回收 heap 最大/均值 MiB | 3.218 / 0.479 | 3.239 / 0.494 | 1.163 / 0.057 |
| GC 回收 external 最大 MiB | 0.004 | 0.062 | 0.000 |
| GC 回收 arrayBuffers 最大 MiB | 0.004 | 0.063 | 0.000 |
| GC 后 heap 首→末差 MiB | +0.385 | +0.370 | +0.100 |
| GC 后 external 首→末差 MiB | +0.000 | +0.000 | +0.000 |
| GC 后 arrayBuffers 首→末差 MiB | +0.000 | +0.000 | +0.000 |

### 资源、SQLite 与审批（末样本）

| 指标 | bounded | no-cleanup | empty |
| --- | ---: | ---: | ---: |
| fd min/max | 24 / 24 | 24 / 24 | 24 / 24 |
| 活动资源 min/max | 0 / 0 | 0 / 0 | 0 / 0 |
| 活动资源类型 | 无 | 无 | 无 |
| SQLite DB 最大 MiB | 0.402 | 30.926 | 0.012 |
| SQLite WAL 最大 MiB | 3.980 | 3.953 | 0.012 |
| SQLite WAL 末值 MiB | 3.949 | 3.941 | 0.000 |
| 审批总行数 首→末 / max | 0 → 864 / 935 | 0 → 82816 / 82816 | 0 → 0 / 0 |
| 审批状态末值 | claimed=2, completed_denied=2, completed_executed=2, completed_expired=1, completed_failed=1, completed_needs_review=842, pending=14 | claimed=2, completed_denied=28973, completed_executed=36421, completed_expired=8279, completed_failed=8283, completed_needs_review=844, pending=14 |  |
| 夹具创建行 / 保留 needs_review | 82642 / 842 | 82816 / 844 | 0 / 0 |
| 夹具侧清理 / 产品侧清理 | 81778 / 0（调用 830） | 0 / 0（调用 0） | 0 / 0（调用 0） |
| 安全阀 capReached | false | false | false |
| 夹具内存环末值 | 36 | 36 | 0 |

### 分段摘要

| 臂 | 段 | PID | 实际时长 s | 迭代 | 错误 | 恢复行 | 清理 API |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| bounded | 0 | 4994 | 900.181 | 6742 | 0 | 0 | 无 |
| bounded | 1 | 5704 | 900.154 | 6734 | 0 | 2 | 无 |
| bounded | 2 | 5881 | 900.091 | 6726 | 0 | 2 | 无 |
| bounded | 3 | 5975 | 900.109 | 6665 | 0 | 2 | 无 |
| bounded | 4 | 6091 | 900.170 | 6810 | 0 | 2 | 无 |
| bounded | 5 | 6153 | 900.119 | 6740 | 0 | 2 | 无 |
| bounded | 6 | 6222 | 120.190 | 904 | 0 | 2 | 无 |
| no-cleanup | 0 | 4988 | 900.191 | 6772 | 0 | 0 | 无 |
| no-cleanup | 1 | 5716 | 900.374 | 6752 | 0 | 2 | 无 |
| no-cleanup | 2 | 5889 | 900.265 | 6741 | 0 | 2 | 无 |
| no-cleanup | 3 | 5984 | 900.231 | 6683 | 0 | 2 | 无 |
| no-cleanup | 4 | 6100 | 900.360 | 6811 | 0 | 2 | 无 |
| no-cleanup | 5 | 6162 | 900.216 | 6751 | 0 | 2 | 无 |
| no-cleanup | 6 | 6231 | 119.114 | 898 | 0 | 2 | 无 |
| empty | 0 | 5002 | 900.094 | 0 | 0 | 0 | 无 |
| empty | 1 | 5703 | 900.057 | 0 | 0 | 0 | 无 |
| empty | 2 | 5873 | 900.058 | 0 | 0 | 0 | 无 |
| empty | 3 | 5968 | 900.056 | 0 | 0 | 0 | 无 |
| empty | 4 | 6084 | 900.056 | 0 | 0 | 0 | 无 |
| empty | 5 | 6146 | 900.057 | 0 | 0 | 0 | 无 |
| empty | 6 | 6215 | 120.073 | 0 | 0 | 0 | 无 |

补充：三臂实际运行累计 **5521.014 / 5520.751 / 5520.451 秒**（均 ≥ 5520 s），7 段各 900×6+120 s；
迭代 **41,321 / 41,408 / 0**（0 错误）；每臂 381–382 样本、平均间隔 14.5 s（定时器漂移）；
合成敏感串检查 418 / 417 / 0 次、0 泄漏；段初恢复 claimed 行合计 **12 / 12 / 0**（每段 2 行）。

**模拟时间与墙钟**：每臂合成时钟随每次迭代推进 1 s，bounded/no-cleanup 约推进 41,321 s / 41,408 s
（≈11.5 小时）并叠加 45 天前历史行时间戳；空夹具臂模拟时间不推进。真实墙钟约 92.1 分钟。

## 重启恢复与分段行为

- 7 段均以新 PID 运行（见上表），段间共用同一 SQLite 文件；每段启动调用
  `recoverInterrupted(synthNow)`，把上一段末尾遗留的 `claimed` 行转为
  `completed/needs_review`，`bounded` 与 `no-cleanup` 每段恢复 2 行、合计 12 行，`empty` 为 0。
- 上一段遗留的 `pending` 行（每段 2 行）不会被 `recoverInterrupted` 处理：V13 的恢复语句
  只处理 `status='claimed'`（`bunny-permissions.mjs:91-92`），所以这些 pending 行跨段继续保留；
  这属于审批历史缺口的一部分（见 04/07 DEF-V14SOAK-001），不是 soak 中夹具失败。
- 每次采样/段末均 0 错误，无 fatal，无重试耗尽；launcher 记录 `phase` 与 `currentSegment`。
- 行数：`bounded` 只在 needs_review 增长与两次清理之间的短暂 completed 行上有界波动；
  `no-cleanup` 随迭代近似 2 行/轮线性增长至安全阀以下；`empty` 始终 0 行。
- 最终计数与清理调用、SQLite 大小、WAL 峰值见上表；所有合成敏感串扫描 `secretLeaks=0`。

## 对 V12 external/arrayBuffers 增长的含义

- 本次 92 分钟、强制 GC 前后采样的三臂中，external/arrayBuffers 在 GC 后保持
  3.948 / 0.206 MiB 量级（详见 06 的逐项对照），审批/SQLite 负载未复现 V12 的线性上升。
  后续插件长探针已定位 V12 增长来自 owner 切换重开插件 store：每次 Node22 +12.8 KiB /
  Node24 +37.1 KiB external/AB，GC 后不回落（DEF-V14SOAK-002，见 06/07）。
- 本次 soak 的审批行数/DB 大小（见上表）表明：如果不做保留期/限量清理，`no-cleanup` 臂的
  SQLite 主库随审批行线性增长（约 365 B/行量级），WAL 峰值约 4 MiB；这正是 V12 OBS-01
  与 V14 审批历史清理要解决的问题，不能靠“夹具清理”掩盖为产品行为。

## 判定与边界

- **通过项**：92 分钟真实墙钟、7 段独立进程重启恢复、三臂 0 错误、0 敏感串泄漏；
  GC 后 heap/external/arrayBuffers 无持续增长、fd 恒为 24、活动资源为 0；
  `empty` 空夹具对照稳定，`bounded`/`no-cleanup` 的差异由夹具行数与清理计数明确记录。
- **不计为通过/未测**：V13 没有产品保留期 API，`productPruned=0`、`fixturePruned>0` 是
  预期基线缺口（t02 4/4 红）；本次 soak 不覆盖 Android 真机/Flutter/WebView 内存与耗电，
  也不把主机 Node 指标当作手机 FPS/唤醒。
- **重复性边界**：三臂同时运行共享 2 vCPU，实际速率约 7.5 轮/s/臂（限速上限 9）；采样间隔
  平均约 14.7 s（定时器/GC 开销会造成少量漂移）。这只影响负载速率，不影响真实墙钟与
  GC 前后内存对照。
