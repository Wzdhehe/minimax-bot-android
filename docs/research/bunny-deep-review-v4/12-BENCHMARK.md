# 12 基准测试与 30 分钟长时间稳定性（soak）

所有主机数字来自本轮原始输出（`results/benchmarks-raw.json`、`results/soak-30m.json/.jsonl`、`results/test-runs/summary.json`）。**这些是 Linux 沙箱单进程 Node 测量，不是小米 14 设备实测，也不能把 Node CPU 百分比换算成手机功耗。**

## 1. 环境与口径

| 项 | 值 |
|---|---|
| Node / 平台 | v22.19.0 / linux-x64，CPU 2 核 |
| 测量时间（bench） | 2026-12-26T17:59:53.560Z |
| 存储 | 共享挂载文件系统（fsync 慢）；DB 文件基准不可外推手机 |
| 数据 | 全合成：权限记录/诊断回合/路由句子/派工文本/调度器夹具；无真实模型、无网络、无用户数据 |

## 2. 宿主机微基准（MEASURED，含 p50/p95/p99）

| 基准 | 规模 | 总耗时 | 单次均值 | p50 | p95 | p99 |
|---|---|---|---|---|---|---|
| 权限状态转换（内存 SQLite） | 1000 次 | 86.61 ms | 86.62 µs | 74.15 µs | 143.59 µs | 178.77 µs |
| 诊断回合（begin/model/tool/finish） | 10000 回合 | 98.12 ms | 9.81 µs | 8.04 µs | 12.29 µs | 24.76 µs |
| 浏览器路由判定（browserPolicy.user/allowed） | 10000 次 | 52.07 ms | 5.21 µs | 3.91 µs | 10.06 µs | 19.15 µs |
| 派工回执 claims 判定 | 2000 次 | 7.04 ms | 3.52 µs | 2.63 µs | 6.26 µs | 9.73 µs |

- 诊断快照（10000 回合后）：events=96、failures=0、samples=32，JSON 13,878 字节；snapshot 耗时 p50=0.004 ms、p95=0.009 ms。
- 权限落盘（文件 DB，200 行，synchronous=OFF）：8818.04 ms，约 430 B/行（sandbox filesystem, synchronous=OFF, 200 rows）。
- 基准进程内存快照：RSS 84.7 MiB，heapUsed 14.8 MiB，heapTotal 19.9 MiB，external 3.2 MiB。

## 3. 派生轮询对比（DERIVED，来自代码 4/8/16/30s 退避）

- 旧版稳态（上限 16s）：**225 次/小时**；新版（30s）：**120 次/小时**；稳态比 1.88×。
- 口径：仅 `task/inbox` HTTP 轮询；旧版已有 4→8→16s 基础退避，A 组并非从常数 4s（900 次/小时）降下来。实际手机功耗需结合真机帧/CPU/热状态采样与系统耗电页，不在此推算。

## 4. 30 分钟真实时长 soak（EXECUTED）

运行方式：`setsid nohup node soak/soak.mjs --minutes=30 --label=soak-30m`（真实墙钟驱动，单进程，未加速时间）。每轮：50 次权限状态转换 + 100 个诊断回合 + 100 次浏览器路由判定 + 40 次派工回执判定；每 25 轮执行一次真实任务调度器的 stop→held→advance→complete 周期；每 15 秒采样并追加 `soak-30m.jsonl`。诊断使用单调合成时钟（产品模块只读注入时钟），但运行时长、事件循环延迟、CPU/RSS 均为真实墙钟测量。

| 指标 | 值 |
|---|---|
| 计划/实际时长 | 30 分钟 / 1800.0 秒（2026-12-26T17:29:47.964Z → 2026-12-26T17:59:47.989Z） |
| 轮次 / 采样数 | 60,131 轮 / 121 条采样（每 15s） |
| 操作计数 | 权限转换 3,006,550；诊断回合 6,013,100；路由判定 6,013,100；派工判定 2,405,240；scheduler 周期 2,405 |
| 错误 | 0 条 |
| 诊断环终态 | events=96 / failures=24 / samples=32（均在上限内） |
| 内存（采样首/末/峰值） | RSS 75.6 MiB / 116.5 MiB / 117.3 MiB；heapUsed 10.7 MiB / 11.7 MiB / 32.7 MiB |
| RSS 全序列（min/mean/max） | 75.6 MiB / 116.1 MiB / 117.3 MiB |
| heapUsed 全序列（min/mean/max） | 9.8 MiB / 20.0 MiB / 32.7 MiB |
| CPU（单核百分比，mean/max） | 17.16% / 79.1%（max 来自首个启动采样；稳态约 15–19%；Linux 单进程，非手机功耗） |
| Event loop lag（每 15s 汇总的 maxLagMs，最大） | 44 ms（单次 15s 窗口内最大滞后；另有事件循环中位 lag 记录） |
| 活跃资源/句柄 | activeResources min/max=0/1，activeRequests max=0，handles max=0；首末差=-1 |
| 末态内存 DB | 1603093 累计 executed 权限转换（DB 每 50 轮重置，末态 589824 字节） |

趋势对照（DERIVED，首/末 25% 采样均值；仅用于识别单调攀升，**不以单点 RSS 判定泄漏**）：

- RSS：首四分位 114.2 MiB → 末四分位 116.7 MiB（变化 2.4 MiB）。
- heapUsed：首四分位 20.3 MiB → 末四分位 19.7 MiB（变化 -0.7 MiB）。
- 结论：在固定有界工作负载下 RSS/heap 进入平台期、active resources 无累积、句柄回落为 0/1、无错误，支持“未观察到产品泄漏迹象”。不覆盖偶发长任务/大量新 origin/真实 SSE 连接池；V2 已定位的 per-origin fetch 缓存问题本轮未新增 origin（soak 不发起网络）。

## 5. 压力目标对照（任务书第十一节）

| 目标 | 本轮 | 证据/说明 |
|---|---|---|
| 30 分钟连续进程 | **完成** | 本文件 §4；soak-30m.json |
| 2 小时长期 / 6 小时分段 | 未执行 | 沙箱约 30 分钟活动限制；脚本支持 `--minutes` 与 jsonl 续写，见 14-T11 |
| 任务并发 1/2/4 | **完成** | r08 2 项（并发 1/2/4 与 50 轮创建/取消） |
| ≥1000 次审批状态转换 | **完成** | r02 + bench（1000 次内存转换）+ soak（3,006,550 次循环含允许/拒绝/过期） |
| ≥1000 次模拟模型回合 | **完成** | r07 5000 回合 + bench/soak 6,013,100 回合 |
| 100 次真实子进程终止恢复 | 未执行 | 需长时进程编排；r09 只验证 DB 重开 + recoverInterrupted（1 次） |
| 10000/50000 条消息规模 | 未执行 | V3 有窗口/压缩测试但规模不足；列 14-T11 |
| 网络断开与迟到回包 | 部分 | r01/r02 用替身覆盖断流/回执丢失/过期；未用真实网络 |
| 重复启动与销毁 | **完成（夹具级）** | r08 50 轮创建/取消；soak 2,405 次 scheduler 周期 |
| 指标项：RSS/Heap/External/CPU/FD/资源/事件循环/SQLite/WAL | **已采集** | soak jsonl 字段 + r09 WAL=0；P50/P95/P99 见 §2；FD 以 activeResources/handles 表达 |

## 6. 限制与未纳入的结论

- 不以 Linux Node 的 CPU% 推算手机实际耗电；不以系统耗电 6.8%（统计时长未知）做任何小时率推断。
- 共享文件系统 fsync 慢（文件 DB 约 44 ms/次，见 04），不代表手机 SQLite 性能，也不作为缺陷。
- 未测试 Android WebView/Chromium/真实 SSE/真实模型限流；这些能力矩阵与步骤见 05/06/07/08 与 15。
- 基线 Node v22.19.0 与任务书期望 v24.22.3 不同（见 01）。
