# 06 · Stage 3 三轨真实时长 Soak

- 工具：`dsh-go/tooling/bunny-reliability/v6/soak/soak.mjs`（轨道 A / B）、`soak/track-c.mjs`（轨道 C）、`tools/analyze-soak.mjs`（后分析）。
- 证据等级：`EXECUTED_MOBILE`（真实移动端 Node 模块；合成数据；无网络/模型/账号/设备）。
- 环境：Node v22.19.0，Linux x86_64，2 核，5120 MiB，`/workspace` 为 NAS 挂载盘（单次事务 COMMIT/autocommit fsync ≈ 50 ms，见 `17-ENVIRONMENT.md`）。
- 真实墙钟：不使用模拟时钟、不压缩时间；每 30 s 采样一次，采样时执行 `global.gc()` 记录 GC 后保留量（`gcRss/gcHeapUsed`）。
- 原始证据：`soak/trackA-120m/{samples.jsonl,summary.json,done.json}`、`soak/trackB-seg-01..24/`、`soak/trackC-10k/{samples.jsonl,summary.json,done.json}`；分析 `results/soak-analysis-track{A,B,C}.json`；日志 `logs/track{A,B,C}.log`、`logs/trackB-status.log`、`logs/trackB.ALLDONE`。
- 时间字段口径：`summary.startedAt` 在本轮旧版工具（2026-12-27 05:41Z 之前运行）中误写为收尾时刻；实际开始时间以 `samples.jsonl` 首样本 `at` 与 `summary.actualMs` 为准（工具已修正，见 `README.md` §结果文件约定）。

## 1. 设计

三轨互补，覆盖“同一进程长时间连续运行 / 反复新进程启动 / 高轮次完整生命周期与重启模拟”三种资源累积模式：

| 轨道 | 驱动 | 设计 | 观察重点 |
|---|---|---|---|
| A | `soak/soak.mjs --minutes=120` | 单进程连续 120 min，每 30 s 采样 | 连续运行的泄漏/缓慢增长/event-loop 延迟/DB 与 WAL 增长 |
| B | `trackB-driver.sh`（24 × `soak.mjs --minutes=5`） | 24 个独立新进程，各 5 min，累计 120 min | 进程重建后的启动基线、终态内存是否逐次抬高（跨进程累积） |
| C | `soak/track-c.mjs --rounds=10000` | 10,000 轮完整生命周期；每 500 轮关闭并重开 SQLite 句柄与所有 store（模拟 19 次进程重启）；合成 ask 映射限定 64 个槽位 | 完整生命周期（允许/拒绝/取消/失败/过期/模式切换）+ 调度/审批/诊断/回执/事件；无夹具增长时的纯平台期 |

每轮真实调用（合成数据，模型仅替身到"立即完成"边界）：

- **审批/权限（真实 `bunny-preview` 发送控制器 + `createApprovalQueue` + `bunny-permissions`）**：生成结构化权限请求 → 走决策提交（允许/拒绝）、排队确认（`acknowledge`，经真实审批队列）、取消/失败、TTL 过期拒绝、权限模式切换；断言每条路径的持久化状态（`executed/denied/needs_review/expired`）。
- **任务事件**：`createBunnyTaskEventStore.append` 写入主聊/任务消息事件（16 个会话轮转；约 1.2 KB 合成文本）。
- **诊断**：`runtimeDiagnostics` 产生 turn/model/tool 事件（失败/成功混合，环形上限）。
- **浏览器闸门**：`browserPolicy` 锁存/阻止（运行内能力闸门）。
- **派发回执**：`dispatchReceipts.claims`（普通回复 vs "已为你派发"）。
- **笔记/简报/定时任务**：`bunny-notes`（保存/删除）、`bunny-briefs`（写进展分栏）、`bunny-schedules`（创建→列出→删除，一次性任务）。
- **调度器（每 4 或 10 轮）**：真实 `bunny-task-scheduler` 走 `kick → append 引导 → interrupt(stop) → interrupt(resume) → complete`，使用 V3 调度器替身世界（真实调度/状态机模块，替身仅入口/模型）。
- **SQLite**：文件库（WAL/NORMAL），每轮一个显式事务（只改变 fsync 频率）；每 30 s `PRAGMA wal_checkpoint(PASSIVE)`，结束时 `TRUNCATE`。

## 2. 轨道 A · 120 分钟连续进程

- 命令：`node --expose-gc soak/soak.mjs --minutes=120 --label=trackA-120m --sampleMs=30000`
- 证据：`soak/trackA-120m/`、`results/soak-analysis-trackA.json`、`logs/trackA.log`
- 时间：首样本 `2026-12-27T04:36:27.588Z` → 末样本 `06:36:27.541Z`（`actualMs=7,200,161` = 120.00 min）；`done.json` 已写。

| 指标 | 结果 |
|---|---|
| 完成轮数 | **139,192**（≈1,160 轮/min，19.3 轮/s） |
| 错误 | **0**（`unexpectedErrors=0`、`errors: []`；`expectedErrors=27,838` 为 TTL 过期审批被正确拒绝） |
| 采样数 | 241（每 30 s；分析跳过前 15% = 36 个预热样本） |
| RSS | 80.86 → **313.04 MiB**（峰值 313.04）；稳态四分段均值 157.90 / 200.96 / 243.62 / 287.80 MiB；斜率 +100.05 MiB/h（+1.44 MiB/千轮） |
| GC 后保留堆 `gcHeapUsed` | 10.15 → **190.30 MiB**；四分段均值 56.03 / 93.83 / 131.58 / 170.38 MiB；斜率 +88.89 MiB/h（+1.28 MiB/千轮 = +1,337.9 B/轮） |
| `heapUsed` / `heapTotal` | 12.42 → 194.54 / 17.87 → 236.12 MiB |
| FD / activeResources | **23**（min=max=23）/ **0**（全程恒定） |
| DB | 总量 0.26 → **120.72 MiB**（收尾主库 116.74 MiB、WAL 0）；任务事件 139,192 行、权限 139,192 行；≈909 B/轮 |
| 事件循环延迟 | 均值 32.7–37.1 ms（稳态均值 33.5 ms，四分段 33.02 / 33.20 / 33.46 / 34.15），斜率 −0.38 ms/h；最大 980.9 ms（采样 `global.gc()` / checkpoint 尖峰） |
| CPU | 稳态 3.1% 单核（四分段 2.80 / 2.95 / 3.09 / 3.65%） |
| 调用计数 | 审批 139,192；确认（ack）55,676；诊断回合 278,384；浏览器闸门 139,192；派发回执 278,384；任务事件 139,192；笔记 13,918；简报 5,568；定时任务 6,960；调度循环 13,919（提交 27,838） |

增长定性（详见 `04-MEMORY-LEAK.md` §4）：

- RSS 与 GC 堆随轮次上升，但这是**夹具** `askStrings` 无界 Map（轨道 A 每轮新增 `m-ask-<r>`）与 V8 堆扩容：按 `results/fixture-footprint-80k.json` 实测 1,271.4 B/条，139,192 轮的夹具预期保留堆为 **168.77 MiB**，占观测 GC 堆增长（190.30 − 10.15 = **180.14 MiB**）的 **93.7%**，残差 11.37 MiB（≈66 B/轮，量级为 V8 堆元数据/语句对象开销）；对应观测斜率 1,337.9 B/轮 vs 夹具预期 1,271.4 B/轮（95.0%）。
- RSS 侧夹具预期 1680.4 B/条 × 139,192 = 223.06 MiB，占观测 RSS 增长（232.18 MiB）的 96.1%，残差 9.11 MiB（堆余量/页缓存）。
- **没有**随时间的资源恶化：FD 恒 23、`activeResources` 恒 0、`loopDelayMeanMs` 略有下降（−0.38 ms/h）、CPU 稳态（3.1% 单核）、DB 线性（≈909 B/轮）且 WAL 受每 30 s `PASSIVE` checkpoint 约束、收尾 `TRUNCATE` 归零。
- 产品侧无界状态对照见轨道 C（64 槽位复用，预热后进入平台）；轨道 A 的曲线不代表产品泄漏。

## 3. 轨道 B · 24 × 5 分钟独立新进程

- 命令：`bash /workspace/review/v6-runs/trackB-driver.sh`（等价于 24 次 `node --expose-gc soak/soak.mjs --minutes=5 --label=trackB-seg-NN --sampleMs=30000`）
- 证据：`soak/trackB-seg-01..24/`（每段 `samples.jsonl`/`summary.json`/`done.json`）、`results/soak-analysis-trackB.json`、`logs/trackB-status.log`（24 行 `rc=0`，首段 `04:41:27Z` → 末段 `06:37:21Z`）、`logs/trackB.ALLDONE`

| 指标 | 结果 |
|---|---|
| 段数 / 实际时长 | **24 / 24** 段，每段 5.0 min，累计 **120.0 min**（每段独立 Node 进程 + 新 SQLite 文件） |
| 轮数 | **139,597**（每段 5,637–5,907；中位 5,839；均值 5,816.5） |
| 错误 | **0**（24 段 `errorCount=0`，264 个采样无错误） |
| 终态 RSS | 均值 **124.17 MiB**（最小 123.33 / 中位 124.04 / 最大 125.00）；分段回归 **+22,731 B/段**（24 段累计 ≈+0.50 MiB，占 0.4%） |
| 终态 GC 堆 `finalGcHeap` | 均值 **19.50 MiB**（最小 19.26 / 中位 19.53 / 最大 19.62）；分段回归 **+7,328 B/段**（累计 ≈+0.17 MiB） |
| 峰值 RSS | 均值 124.80 MiB / 最大 128.83 MiB |
| 终态 GC RSS | 均值 124.28 MiB（斜率 +19,819 B/段） |
| FD / activeResources | 264 个采样全部 **23 / 0** |
| DB 主库 | 每段 4.83–5.05 MiB（约 860–900 B/轮） |
| 最大事件循环延迟 | 每段 132.8–1,111.5 ms（采样 `global.gc()` / 启动阶段尖峰） |

逐段结果：

| 段 | 实际分钟 | 轮数 | 错误 | 终态 RSS (MiB) | 终态 GC 堆 (MiB) | 峰值 RSS (MiB) | 最大 loop 延迟 (ms) | DB 主库 (MiB) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 01 | 5 | 5,758 | 0 | 123.8 | 19.44 | 128.1 | 1,111.5 | 4.93 |
| 02 | 5 | 5,786 | 0 | 123.7 | 19.46 | 123.7 | 482.9 | 4.94 |
| 03 | 5 | 5,829 | 0 | 123.7 | 19.52 | 123.7 | 169.1 | 4.98 |
| 04 | 5 | 5,637 | 0 | 124.0 | 19.26 | 124.0 | 703.1 | 4.83 |
| 05 | 5 | 5,853 | 0 | 125.0 | 19.55 | 125.0 | 161.2 | 5.00 |
| 06 | 5 | 5,756 | 0 | 123.8 | 19.43 | 123.8 | 489.2 | 4.95 |
| 07 | 5 | 5,839 | 0 | 123.9 | 19.53 | 124.1 | 965.7 | 5.00 |
| 08 | 5 | 5,831 | 0 | 124.9 | 19.52 | 124.9 | 299.1 | 4.98 |
| 09 | 5 | 5,826 | 0 | 123.7 | 19.51 | 123.7 | 204.5 | 5.00 |
| 10 | 5 | 5,688 | 0 | 123.9 | 19.34 | 123.9 | 366.5 | 4.87 |
| 11 | 5 | 5,760 | 0 | 124.1 | 19.44 | 124.1 | 274.7 | 4.95 |
| 12 | 5 | 5,765 | 0 | 124.3 | 19.44 | 125.4 | 178.0 | 4.94 |
| 13 | 5 | 5,847 | 0 | 124.0 | 19.54 | 124.0 | 239.2 | 4.99 |
| 14 | 5 | 5,818 | 0 | 124.0 | 19.51 | 124.0 | 140.0 | 4.98 |
| 15 | 5 | 5,839 | 0 | 124.3 | 19.53 | 124.3 | 132.8 | 4.99 |
| 16 | 5 | 5,850 | 0 | 123.9 | 19.55 | 123.9 | 329.8 | 5.00 |
| 17 | 5 | 5,857 | 0 | 124.3 | 19.56 | 125.1 | 306.4 | 5.01 |
| 18 | 5 | 5,841 | 0 | 124.1 | 19.53 | 124.7 | 290.5 | 4.99 |
| 19 | 5 | 5,863 | 0 | 123.3 | 19.56 | 127.4 | 174.3 | 5.01 |
| 20 | 5 | 5,835 | 0 | 124.9 | 19.53 | 124.9 | 183.9 | 5.00 |
| 21 | 5 | 5,886 | 0 | 124.9 | 19.59 | 124.9 | 154.8 | 5.05 |
| 22 | 5 | 5,885 | 0 | 124.7 | 19.59 | 128.8 | 185.9 | 5.04 |
| 23 | 5 | 5,841 | 0 | 124.7 | 19.53 | 124.7 | 282.3 | 5.01 |
| 24 | 5 | 5,907 | 0 | 124.0 | 19.62 | 124.0 | 277.6 | 5.04 |

结论：

- **无跨进程累积**：首段（123.8 MiB RSS / 19.44 MiB GC 堆）与末段（124.0 / 19.62）基本一致；分段回归斜率仅 +0.022 MiB/段（RSS）与 +0.007 MiB/段（GC 堆），24 段累计分别为 0.50 MiB 与 0.17 MiB，属噪声量级。
- 每段 5 min 约 5,816 轮 × 1,271.4 B ≈ 7.05 MiB 的夹具增量，与 5-min 段终态 GC 堆 19.5 MiB（冷启动 10.15 MiB + 夹具 7.05 MiB + 预热/堆余量）一致——再次验证轨道 A/B 的堆水平由夹具映射而非产品状态决定。
- 每段 0 错误、FD 23、`activeResources` 0，新进程启动后的资源表完全回到起点。

## 4. 轨道 C · 10,000 轮完整生命周期

- 命令：`node --expose-gc soak/track-c.mjs --rounds=10000 --label=trackC-10k --maxMinutes=90 --sampleMs=30000 --restartEvery=500`
- 证据：`soak/trackC-10k/`、`results/soak-analysis-trackC.json`、`logs/trackC.log`

| 指标 | 结果 |
|---|---|
| 完成轮数 / 计划 | **10,000 / 10,000**（达到目标轮数后正常退出；`done.json` 已写） |
| 实际墙钟 | **8.10 min**（486,090 ms；样本首行 `2026-12-27T05:20:58.693Z` → 末行 `2026-12-27T05:29:04.716Z`） |
| 错误 | **0**（`unexpectedErrors=0`；`expectedErrors=1666` 为 TTL 过期被正确拒绝的审批，不计错误） |
| 重启模拟 | **19 次**（每 500 轮关闭 SQLite + 全部 store 并在同一 DB 文件重开；重启前先 drain 在飞轮次，`recoverInterrupted` 每次返回 0 条待恢复——恢复语义本身由 S1-08/S4-07/S4-30 覆盖） |
| 每轮生命周期分布 | 允许+执行 3,333；拒绝 1,667；允许后取消 1,667；允许后失败 1,667；过期 1,666；含模式切换 1,666（与 6 变体 `r % 6` 一致） |
| 调度器 | 2,500 次 `kick→append→interrupt→resume→complete` 循环（5,000 次提交） |
| 其它调用计数 | 诊断回合 10,000；浏览器闸门 10,000；派发回执 20,000；任务事件 10,000；笔记 1,332；简报 500；定时任务 800 |
| 最终 RSS / 峰值 | 119.7 / 120.6 MiB |
| GC 后保留堆 | 12.21 MiB（峰值 12.47 MiB） |
| 平台期（轮次 ≥ 2,600，13 个样本） | gcHeapUsed 12.21–12.47 MiB（均值 12.31）；RSS 117.72–120.60 MiB（均值 119.34）；heapTotal 48.11–48.61 MiB |
| 预热期 | 冷启动 80.2 MiB / 10.16 MiB → 第 2,600 轮前后进入 117.7 MiB / 12.0 MiB 平台 |
| FD / activeResources | 全程 23 / 0（`activeRequests` 0） |
| DB | 采样末 12.41 MiB（主库 8.51 MiB + WAL 3.95 MiB；`TRUNCATE` 后 WAL=0）；任务事件 10,000 行、权限 10,000 行；≈1,277 B/轮 |
| 事件循环延迟 | 均值 42.6–51.1 ms（17 个数值样本均值 47.2 ms；稳态均值 47.3 ms），最大 2,455.8 ms |

分析（`results/soak-analysis-trackC.json`，预热跳过 15%）：

- `gcHeapUsed`：首 10.16 → 末 12.21 MiB，稳态四分段均值 12.02 / 12.25 / 12.32 / 12.40 MiB（平台段样本值范围 12.21–12.47），每千轮线性斜率 +45,784 B——平台期内基本持平（0.26 MiB 带内波动），无随轮次单调抬升。
- `gcRss`：首 81.2 → 末 119.2 MiB，稳态四分段均值 110.6 / 118.8 / 119.3 / 120.2（对应预热后一次性堆扩张，随后持平）。
- `heapTotal`：17.9 → 48.6 MiB（稳态四分段 43.98 / 48.36 / 48.61 / 48.61 MiB，约 48.5 MiB 封顶），说明 V8 堆在一次扩容后封顶，并非持续请求新页。
- `dbTotalBytes`：0.24 → 12.41 MiB（≈1,277 B/轮，含 WAL；WAL 受每 30 s PASSIVE checkpoint 周期性回落，收尾 `TRUNCATE` 后主库 8.51 MiB、WAL 0）。
- `fds`：23 恒定（min=max=23）；`activeResources`：0 恒定；`external`/`arrayBuffers`：3.35 MiB / 85.6 KiB 恒定。
- 结论：**未发现产品侧随轮次累积**；预热后的微小残差（≤0.26 MiB 带内波动）与 V8 GC/堆管理一致。

## 5. 跨轨对照与结论

三轨使用同一 `helpers/world.mjs` 与同一批真实产品模块，差异只在运行形态与夹具映射是否增长：

| 观察 | 轨道 A（连续 / 夹具每轮新增 askId） | 轨道 B（新进程 ×24） | 轨道 C（10k 轮 / 64 槽位复用 + 重启） |
|---|---|---|---|
| 单次运行长度 | 120 min | 5 min/进程 | 8.1 min / 10,000 轮 |
| 轮数 | 139,192 | 139,597（24 段合计） | 10,000 |
| 错误 | 0 | 0 | 0 |
| 终态内存 | 增长主要来自夹具 Map（见 `04-MEMORY-LEAK.md`） | 每段终值稳定（无逐段抬高） | 平台期持平（12.2–12.5 MiB GC 堆） |
| FD / activeResources | 23 / 0 | 23 / 0 | 23 / 0 |
| 结论 | 产品状态有界；夹具增长已量化分离 | 无跨进程累积 | 无生命周期/重启累积 |

对照要点：

1. **同一工作负载、不同夹具映射**：轨道 A 的合成 `askStrings` 每轮新增一条；轨道 C 用 `m-ask-<r % 64>` 复用 64 个槽位（与产品每请求唯一行的真实形态一致，仅夹具池化），因此 C 的 GC 堆在预热后持平；A 的 GC 堆增长与夹具 Map 的单位成本（`results/fixture-footprint*.json`）定量吻合（见 `04-MEMORY-LEAK.md`）。
2. **进程重建无累积**：轨道 B 每段都是新 Node 进程 + 新 SQLite 文件；终态 RSS/heap 在 24 段内不随段号上升（分段回归斜率见 §3），重启不会继承上一次进程的堆或句柄。
3. **重启与生命周期状态机**：轨道 C 在 19 次关闭/重开数据库与所有 store 后继续完成后续轮次，生命周期各分支（含取消/失败后的 `needs_review`）与调度器状态保持不变，错误为 0。
4. **资源句柄**：三轨的 FD 恒为 23、`activeResources` 恒为 0；没有被 keep-alive 的连接、定时器或子进程残留（`schedules.start()` 的轮询定时器 unref，重启时 `schedules.close()`）。

## 6. 如何解读事件循环延迟

- 采样里的 `loopDelayMeanMs`（约 33–51 ms）与每轮事务 `COMMIT` 在 NAS 上触发的 fsync（≈ 50 ms，`03-DATABASE-SCALE.md` autocommit 对照）同量级；每轮间 `sleep(2–15 ms)` 让出事件循环后再次遇到下一次 fsync，因此均值稳定在数十 ms，不随轮次增长。
- `loopDelayMaxMs` 的尖峰（最高约 2.4 s）来自采样时的显式 `global.gc()` 全堆回收以及轨道 C 每 500 轮的关闭/重开数据库、WAL checkpoint；这一峰值发生在采样/PASSIVE checkpoint 点附近而非业务路径上。
- 这两个指标在本环境只用于"是否随轮次恶化"的相对趋势判断；设备端主线程帧率/延迟为 `UNKNOWN`（`15-DEVICE-ACCEPTANCE.md`）。

## 7. 限制与未覆盖

- 工作负载为合成数据 + 本地模型/网络替身；不包含真实模型流式耗时、真实浏览器/Ubuntu Guest、真实 Flutter UI 渲染。
- 沙箱共享 2 核（三轨并行 + 文档/测试），CPU 百分比只作该进程占单核比例参考，不代表设备功耗；设备端 2 小时温升/耗电为 `UNKNOWN`。
- 绝对吞吐与延迟受 NAS fsync（≈50 ms/事务）主导；手机 UFS 上会显著更低。本轮结论是趋势/平台期/无累积，不是设备端性能承诺。
- 轨道 A 为 120 min（未扩到 6 h）；更长周期（如 6 h/24 h）建议按 `14-DEVELOPMENT-TASKS.md` DEV-V6-09 纳入 CI 夜间任务。
- Flutter/Dart/Kotlin/APK/真机未执行（`BLOCKED`）。

## 8. 复现

```bash
cd dsh-go/tooling/bunny-reliability/v6
export V6_RUNS=/workspace/review/v6-runs
# A
node --expose-gc soak/soak.mjs --minutes=120 --label=trackA-120m --sampleMs=30000
# B（24 段 × 5 分钟，新进程）
bash /workspace/review/v6-runs/trackB-driver.sh
# C
node --expose-gc soak/track-c.mjs --rounds=10000 --label=trackC-10k --maxMinutes=90 --sampleMs=30000 --restartEvery=500
# 分析（A/B/C）
node tools/analyze-soak.mjs --label=trackA-120m --out="$V6_RUNS/results/soak-analysis-trackA.json"
node tools/analyze-soak.mjs --label=trackB --track=B --out="$V6_RUNS/results/soak-analysis-trackB.json"
node tools/analyze-soak.mjs --label=trackC-10k --out="$V6_RUNS/results/soak-analysis-trackC.json"
```

（或 `node run.mjs --stage=s3 --track=A|B|C --run`；`run.mjs --soak` 只打印命令，不会在 `--resume` 时自动重跑真实墙钟任务。）
