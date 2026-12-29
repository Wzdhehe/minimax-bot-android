# 04 · 测试结果、失败与样本规模

- 基线 / 被测 SHA：`20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（`origin/fix/v13-combined`）。**V14 集成 SHA 尚未收到，本轮不是 V14 集成验收。**
- 结果生成时间：Android `2026-12-29T06:43:20Z`；Node `2026-12-29T06:43:21Z`；基准 `06:43:21Z–06:43:37Z`（均为 UTC）。
- 机器可读：`dsh-go/tooling/bunny-reliability/v14-notify/results/{android-results.json,node-results.json,android-bench.json,node-bench.json,unmodified-tests.json}`；已脱敏，无账号/密钥/消息/真实 URL/设备数据。

## 1. 本轮命令

```bash
cd /workspace/review/repo-v14
PRODUCT_ROOT=/workspace/review/repo-v14 TOOLCHAIN_DIR=/workspace/review/toolchain \
  bash dsh-go/tooling/bunny-reliability/v14-notify/run-all.sh \
  --with-existing --bench --allow-known-red
```

该命令编译并运行未改产品源（与最小 Android/WorkManager 桩同编译单元）、既有未改 Node/Kotlin 测试、微基准。**A15 仍为 failed，只是 `--allow-known-red` 让脚本继续跑完并汇总；A15 不计入通过**。不加 `--allow-known-red` 时 A15 会使脚本非零退出。

## 2. Android 夹具 A01–A19（宿主，未改产品源码 + 测试替身）

总计 **19 例、249 断言：18 通过 + 1 failed（A15，预期红测）**；宿主墙钟单例合计约 **13.9 s**（含 A06/A07/A17 真实线程等待与 A19 约 2 s 线程退出）。A 系列中 `ChatNotifier`、`NotifyPlugin`、`BotRuntimeManager` 为行为记录替身；`Handler` 同步执行；`SharedPreferences` 模拟立即内存 + apply 延迟落盘；系统服务/WorkManager/AlarmManager/Handler/ConnectivityManager 均为桩。

| ID | 覆盖行为 | 断言 | 宿主墙钟 / 模拟时间 | 结果与关键实测 |
|---|---|---:|---:|---|
| A01 | 5→30 s 空闲退避、urgent、changed/pending/active、失败 5 s、到期/提前期限 | 11 | 26 ms | 通过；idleSeq=`[5000,10000,20000,30000,30000]`，urgent=2000，due=2000，失败保持 5000 |
| A02 | enable/disable、Preview 包名守卫、recover 周期 KEEP | 13 | 115 ms | 通过；recover 周期=initialDelay=900000 ms；非 Preview 全部无操作；settings 拒绝非 Preview |
| A03 | sync：clock/online 约束、精确/非精确/active 非精确、钳制 now+1000、SecurityException 回退、unchanged、network 移除 | 31 | 5 ms | 通过；alarmCount=1，exactFallback=true；precision 变化只重排 alarm 不重排 Work |
| A04 | receive：BOOT/TIME_SET restore、due pulse、WAKE 不 restore、network-only due、orphan 条件 | 19 | 3 ms | 通过；receiveActions=5；pulse wait 的 input run=true、KEEP、expedited |
| A05 | 延时 Worker（run=false）：due/orphan 才 pulse、8 s 等待、KEEP 去重、disabled、phase failed→retry | 13 | 3 ms | 通过；pulseEnqueued=1；future 无 pulse；disabled 无工作；failed 立即 retry |
| A06 | Worker 自有 runtime：4 次成功+fresh+非 due 结算，事件只展示一次，结束释放 running | 10 | 6442 ms（elapsed 6437 ms） | 通过；polls=4，首次 body wake=true，online 均为 boolean，结束 running=false，无重复通知；**墙钟真实等待** |
| A07 | Worker 交接常驻 FGS：`wakeAndConfirm`、25 s 窗口、fresh 检查、无重复通知 | 6 | 3123 ms（handoff 2009 ms） | 通过；无 beginWake；FGS poll 带 wake=true；shows=1 |
| A08 | 基础投递、同实例去重、重启恢复 seen、payload/请求字段、Bearer、路径、body | 23 | 14 ms | 通过；shows=1；group/key/title/text/host/kind/eventId 符合；apply 后 seen 持久化；新实例不重放 |
| A09 | 前台静默消费、schedule 前台 inApp、pending attention 离前台展示、回答后撤下不重放 | 15 | 36 ms | 通过；cancels=2，shows=2；schedule 前台被拒后转后台补发一次 |
| A10 | pending 过期过滤、expiry 写 plan/alarm、畸形/超长/未知 kind 忽略、withExpiry | 16 | 18 ms | 通过；validShown=1；alarm.at==expiry；过期 pending 不展示不布闹钟；撤下后清闹钟 |
| A11 | 分类静音/取消、解除静音不重放 | 6 | 14 ms | 通过；静音前已展示的被 cancel；旧静音事件解除后不补发 |
| A12 | HTTP 500、302 不跟随、连接中断、>1 MiB、非法 JSON | 11 | 131 ms | 通过；failures=5；账本不变；连接中断抛 IOException（由 PollLoop/Worker 捕获路径处理） |
| A13 | 通知全局/渠道被拒：`show` 失败→retry+recheck；恢复后只展示一次；pending 过期撤下 | 18 | 46 ms | 通过；shows=3；recheck=true；恢复后不重复；blocked pending 过期被 cancel |
| A14 | 显式停止 retire（撤 attention、保留已完成 seen、重启待确认重发） vs 非 retire 全保留 | 9 | 12 ms | 通过；retireShows=3；non-retire 重启不重放不取消 |
| A15 | **apply 落盘前强杀窗口**：通知已发后丢 seen，重启重报 | 3 | 6 ms | **failed**；`AssertionError: duplicate after simulated abrupt kill window: expected=1 actual=2`（DEF-V14-01） |
| A16 | 服务 START/STOP/null-intent/重启、START_STICKY/NOT_STICKY、信号注册/注销、账本清理 | 25 | 86 ms | 通过；startSticky=1，stopNotSticky=2；STOP 取消 4 个 Work 和闹钟；onDestroy 注销回调 |
| A17 | NoticeSignals：网络 validated 下/上、离线→在线传 wake=true、MainActivity resume/pause、非 MainActivity 忽略、close 不再触发 | 12 | 1788 ms | 通过；signals=4；close 后回调计数为 0 |
| A18 | 双实例旧账本模型（观察）+ 英文标签 | 3 | 11 ms | 通过（观察项）；当前模型 staleDuplicateShows=2；已把断言改为 1..2，V14 若改为进程级共享账本仍可通过；英文="Task completed" |
| A19 | Worker 8 分钟 deadline（模拟单调时钟）返回 retry、owner 释放 | 5 | 2004 ms 墙钟；**模拟单调时钟推进 485000 ms（8 分 5 秒）** | 通过；result=retry，deadlineMs=480000；不是真实等待 8 分钟 |

> 说明：A19 只把模拟时钟 `SystemClock.elapsed` 从 100000 ms 推到 585000 ms 触发判断；不把该模拟时间计为真实执行时间。A06/A07/A17 的墙钟是宿主 JVM 线程真实等待，也不代表手机耗电或系统调度保证。

## 3. Node 夹具 N01–N06（真实产品模块，未改）

总计 **6 例、71 断言、6/6 通过**；宿主墙钟合计约 **0.79 s**（含 N06 真实 0.6 s 定时器）；其余调度用注入 `now/monotonic` 模拟时钟（覆盖 2026-01-01 起、前拨 2 小时、回拨、DST、10 分钟宽限）。

| ID | 覆盖行为 | 断言 | 墙钟 / 模拟 | 结果与关键实测 |
|---|---|---:|---:|---|
| N01 | 恰好到期（59999 ms 不触发、60000 ms 触发）、reminder 一次、重启不重放、task 只派发一次 | 12 | 21 ms 墙钟；模拟 60 s 边界 | 通过；dispatches=1；reminder id=`<jobId>:<slot>` |
| N02 | 离线 1 分钟/10 分钟宽限、宽限内恢复在线派发、在线迟到 ≥1 分钟 missed、followup 10 分钟 missed、重启不重放 | 28 | 6 ms；模拟多段 | 通过；离线时 wakeState.nextAtMs=T+60000、networkAtMs=T、active=false；宽限内恢复派发一次且无 missed |
| N03 | 时钟前拨/回拨、daily 墙钟、每 job 时区独立、nextDaily DST 缺口/重叠、上海 | 19 | 8 ms；模拟多天与 DST | 通过；未来 daily 保持原槽；前拨后迟到触发一次；回拨不提前；纽约 2026-03-08 02:30→07:00Z，2026-11-01 01:30 仅一次 |
| N04 | requestClock：启动 2500 ms、期限剩余、blocked safety 10 s、externalClock | 3 | 3 ms；模拟 10 分钟期限 | 通过；delays=`[2500,600000]`；离线 blocked 请求 10000 ms |
| N05 | wakeRuntime.checkTime：墙钟偏移 <1 s 忽略、≥1 s 重排 clock、无 due clock 不排、peer pending 时 clock 仍执行 | 6 | 150 ms（sleep 30/30/20/20/20 ms） | 通过；wallJumpReArmed=true；clock 在 peer 未完成时已执行 |
| N06 | wakeRuntime + schedules 真实短定时器（150 ms 后到期） | 3 | 603 ms；firedInMs=600 | 通过；事件一次 reminder，id=`<jobId>:<slot>` |

## 4. 既有未改测试（未修改断言/源码）

| 测试 | 结果 | 证据/备注 |
|---|---|---|
| Kotlin JVM 纯逻辑：`BunnyPollingTest`、`BunnyWakePlanTest`、`BunnyNoticeLedgerTest`、`ForegroundStartGateTest`、`BunnyIdleSimulationTest`（含 1 小时虚拟时钟 8 场景） | **24/24 OK**，exit 0（JUnit `Time: 2.201` s） | 源码直接编译未改产品纯逻辑；本轮输出包含 `due v9=true starts=1 reads=125 ledger=1 posts=[607500]` 等；完整日志在构建目录（未提交） |
| Node `bunny-schedules.test.mjs` | **29 pass / 0 fail**，exit 0 | 覆盖 `scheduleFailed`/`scheduleUnknown`、missed、restart、迟到、runNow 等（如 `:69,108,198,444`） |
| Node `schedule.test.mjs` | **1 pass / 0 fail**，exit 0 | 既有调度测试 |
| Node `test-bunny-continuity.mjs` | **45 pass / 0 fail**，exit 0 | 含 `Android wake: reboot, offline hold, duplicate alarms and approved success continuation` 等（`:646` 等） |

既有测试汇总：**Kotlin 24 + Node 75 = 99 个测试全部通过**；它们不是本轮新写，但证明 V13 基线未破坏既有契约。结果文件：`results/unmodified-tests.json`。

## 5. 微基准（同机同夹具，1 次预热 + 5 次采样）

主机：Linux x86_64，Temurin 17.0.21.1+2，Kotlin 2.4.0 字节码；Node v22.19.0。**这些只是 JVM/Node 宿主耗时，不是手机 CPU、耗电、系统唤醒或真机 FPS；本轮也没有 V14 集成 SHA，无法做 V13 vs V14 对比。** 中位/范围如下（来源：`results/android-bench.json`、`node-bench.json`）：

| 夹具 | 规模 | 中位 (ms) | 范围 (ms) | 备注 |
|---|---|---:|---:|---|
| `BunnyPollCadence.next` | 2,000,000 次 | 4.855 | 4.775 – 9.358 | 5 次样本：9.358, 4.855, 4.933, 4.775, 4.845 |
| `BunnyWakePlan.due` | 2,000,000 次 | 1.682 | 1.458 – 5.268 | 5 次：5.268, 1.793, 1.682, 1.466, 1.458 |
| `BunnyNoticeLedger.update` | 50,000 次 | 48.727 | 17.578 – 157.410 | 5 次：157.410, 55.559, 17.578, 19.634, 48.727；抖动较大 |
| `schedules.tick`（25 reminders ×100） | 2,500 次 tick/2,500 条 | 46.625 | 44.026 – 61.135 | 5 次：61.135, 46.625, 56.234, 44.674, 44.026 |
| `wakeRuntime.checkTime` | 200,000 次 | 3.264 | 3.107 – 14.108 | 5 次：14.108, 12.119, 3.107, 3.217, 3.264 |
| `nextDaily` | 20,000 次 | 2482.301 | 2415.596 – 2521.454 | 5 次：2457.496, 2520.794, 2415.596, 2482.301, 2521.454；明显受时区/DST 计算支配 |

这些数值只说明在宿主上逻辑复杂度量级（例如 pure cadence/due 读取微秒级），不能外推手机上的轮询真实耗电或系统唤醒次数。

## 6. 失败与未计为通过的项

- **A15 失败**（唯一 failed）：`BunnyNotifications.kt:44-49` 用 `apply()` 写账本，通知已发与落盘之间无原子性；夹具模拟落盘前强杀后重启，Node 队列仍返回同一事件，`shows` 实测 2、期望 1。详见 05 与 `fixtures/repro-def-v14-01.md`。它是已确认逻辑窗口，**不因“真机可能原地更新”而计为通过，也不把预期红测计为通过**。
- **未测/未执行项**（详见 06）：Flutter/Dart 测试（无 Flutter/Dart）；Gradle/APK/Kotlin Android 构建（无 Android SDK/build-tools/android.jar）；adb/真机/模拟器上的系统广播、AlarmManager、WorkManager 真实调度、锁屏/解锁、通知渠道/权限、Doze/省电、真实强杀/重启、FGS 系统策略；Preview 完整 Node 端点 + SQLite 原生 addon 的端到端链路；真实模型/账号/网络/付费模型；真机耗电/唤醒/FPS。以上均**不计为通过**。
- **阻塞一个平台继续独立项**：Android 设备/Gradle 工具链缺失，因此只在宿主执行了 JVM/Node 独立夹具与既有测试；未因设备阻塞而中止 Node 与静态审计。
