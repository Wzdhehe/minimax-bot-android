# 04 内存、存储与增长

## 1. 有界容器（静态 + 测试）

| 容器 | 上限 | 证据 | 结论 |
|---|---|---|---|
| Node 诊断 events / failures / samples | 96 / 24 / 32 | `bunny-runtime-diagnostics.mjs:61-75`，r07 5000 回合、10000 回合测试 | 有界；失败环独立保留故障 |
| Node 诊断 samples 采样间隔 | 15s 事件驱动（snapshot 强制） | `:61-75`，r07 验证 | 不常驻定时器 |
| Flutter BunnyLog `_events/_faults/_samples` | 200 / 32 / 32 | `bunny_diagnostics.dart:392-423, 289-320` | 有界；连续相同事件合并计数 |
| `_tools` 观测工具 | 60 | `:425-447` | 有界 |
| `_contextMetrics` samples | 16 | `:453-485` | 有界 |
| 权限表 `preview_permission_requests` | **无历史清理**（每请求一行） | `bunny-permissions.mjs:53-73`，r09 1000 行 = 364,544 字节 | 约 365 B/行（MEASURED，沙箱文件 DB）；无自动清理，但单机增长为线性小字节 |
| 主聊 ApprovalLedger `_closed` | 512（FIFO 淘汰） | `bunny_permission_panel.dart:68` | 有界；`_unknown` 仅存失败待对账的 owner（id 级），实测路径中会被移除，未设上限（低风险） |
| 任务输入队列 pending+held | 32（r04 实测 32 后拒绝 `bunny_task_busy`） | `bunny-task-scheduler.mjs:1454`，r04 | 有界；重复 requestId 幂等 |
| 派工回执 | turn 局部 Set | `bunny-dispatch-receipts.mjs` | 不进入历史 |
| 历史分页 | 20 页 / 600 行桥接上限 | `bunny_home.dart:71-73` | 有界 |
| SSE/HTTP 连接池 | Node 全局 fetch 缓存 per-origin（V2 OBS-V2-01） | 本轮 soak 不建新 origin | 不再重复计入产品泄漏 |

## 2. 30 分钟真实时长 soak（宿主机单进程）

产物：`dsh-go/tooling/bunny-reliability/v4/results/soak-30m.json`（原始 15s 采样 `soak-30m.jsonl` 在交付 ZIP `evidence/logs/v4-test-logs/`）。每轮执行 50 次权限状态转换、100 回合诊断、100 次浏览器路由判定、40 次派工回执判定；每 25 轮跑一次真实任务调度器 stop→held→advance→complete 周期；真实时间驱动，不使用加速时钟。

结果（2026-12-26T17:29:47.964Z → 17:59:47.989Z，actualMs=1,800,024）：60,131 轮；权限转换 3,006,550、诊断回合 6,013,100、路由判定 6,013,100、派工判定 2,405,240、scheduler 周期 2,405；errors=0；诊断环终态 96/24/32。RSS 首/末/峰值 75.6/116.5/117.3 MiB，首四分位均值 114.2 MiB → 末四分位 116.7 MiB（+2.4 MiB，已进入平台期；首样本含启动分配）；heapUsed 首四分位 20.3 → 末 19.7 MiB（峰值 32.7 MiB）；单核 CPU 均值 17.2%（Linux 单进程，非手机功耗）；event-loop 15s 窗口最大滞后 44 ms；activeResources 0–1（首末差 -1）、activeRequests 0、handles 最大 0。

判定原则：**不以单个 RSS 数值认定泄漏**；观察 RSS/heap 是否随固定周期任务单调攀升、event loop lag、active resources/handles 是否回落。上述有界负载下未见单调攀升或资源累积；详见 `12-BENCHMARK.md`。原始 15s 采样 `soak-30m.jsonl` 归档在交付 ZIP `evidence/logs/v4-test-logs/`。

## 3. 数据库异常恢复（r09，CONFIRMED）

- 写入 1000 条权限记录（其中 allow/deny/过期混合），关闭重开模拟进程重启。
- 对 `status='claimed'` 的记录调用 `recoverInterrupted`（`bunny-permissions.mjs:190-194`）→ `completed/outcome=needs_review`；随后迟到的 `finish('executed')` 返回 false，不会覆盖。
- 回执 `permissionReceipt` 对 needs_review 返回 `accepted:true, outcome:needs_review`，不泄露参数。
- WAL：r09 在 checkpoint 后 `walBytes=0`、主库 364,544 字节。测试在共享 NFS 风格挂载上耗时约 40s（fsync 主导），因此**该耗时不能用于评估手机 SQLite 性能**；内存库 1000 次转换仅 86.61 ms（见 12）。

## 4. 风险与建议

1. `preview_permission_requests` 无归档/清理：按每天 100 次审批约 36 KB/天、13 MB/年，量级可控；但若未来工具重试增多，建议在启动恢复时删除 30 天前 completed 且无 `needs_review` 的行（保持 needs_review 可追溯）。
2. `ApprovalLedger._unknown` 建议加 512 上限（与 `_closed` 一致），避免长期无人值守会话累积 owner id。
3. 诊断容量已足够小（14 KB 快照）；导出不应成为聊天路径依赖（已用 try/catch 与 1–2s 超时隔离，见 08）。
