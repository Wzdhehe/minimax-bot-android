# 07 · 主控接线要求与 V14 集成复测门禁

本文是给主控/V14 实现方的**接线与复测约束清单**，不是本验收轮已改的产品源码。基线 20d96ca6 中下列行为是宿主夹具与既有测试的实际依赖；V14 集成时若改变它们，必须同步改工具并重跑全量。

## 1. 入口、组件与权限边界

1. **Preview 包名唯一入口**：Bunny 后台/通知仅在 `packageName == io.github.ccch1mneyyy.dsh_app.bunny.preview` 启用（`BotRuntimeService.kt:20`；`BunnyBackground.kt:14,20,48`；`BotSettingsPlugin.kt:27-28`）。`BotRuntimePlugin` 保持引擎附着时 `requestStart`（`bot/BotRuntimePlugin.kt:24`），经 `ForegroundStartGate` 延迟到主 Looper idle 再 `startForegroundService`（`BotRuntimeManager.kt:51-88`）。
2. **不要接回旧 DSH**：Bunny 路径不调用 `DshService`，不给 Bunny 服务加显式 WakeLock；`DshService.kt:155-162` 的 `PARTIAL_WAKE_LOCK dsh-app:runtime` 仅属旧路径。保持 `BotRuntimeService` 的 `specialUse` 声明/property（主清单 `:216-220`）与 `FOREGROUND_SERVICE`/`FOREGROUND_SERVICE_SPECIAL_USE`/`POST_NOTIFICATIONS` 权限（`:7-9`）；保持 `BunnyWakeReceiver` 非导出与 5 个广播过滤（bunny 清单 `:38-45`）、`SCHEDULE_EXACT_ALARM`（`:14`）。
3. **服务生命周期语义**：START（非 STOP）设置 `running(true)`+`enable(true)`+懒建通知循环/信号并返回 **START_STICKY**；STOP 调 `BunnyBackground.enable(false)`+`BotRuntimeManager.stop()` 并返回 **START_NOT_STICKY**；null intent 且 disabled 时 `stopSelf`+NOT_STICKY；`onDestroy` 以 `retire=!enabled` 关闭通知（`BotRuntimeService.kt:33-58,87-93`）。不要改变显式停止与系统销毁的 retire 区别（A14/A16）。
4. **电池/电量边界**：不加电量档位，不限制正常滚动帧率，不靠延长全部间隔掩盖问题；不诱导电池豁免。Bunny 设置仅 `startActivity` 系统页面（`BunnyBackground.kt:122-139`），不调用 `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`（旧 `RuntimePlugin.kt:187` 才用，勿接给 Bunny）。`BunnyBackground.settings` 返回的 `brand/exact/enabled/restricted/saver/idle/optimized/online` 字段与 `op=status/exact/battery/app` 保持（`bunny_background.dart:12,35,78,93,109`；`BotSettingsPlugin.kt:28-33`）。
5. **不得做的产品改动**：不改上游 pin、签名、生产 CI、依赖锁、发布 APK；不做自然语言关键词路由（模型选择工具保持）；保留原生授权、用户接管、后台限制、取消、到点提醒、诊断脱敏与账号隔离；只用合成数据/离线或模拟服务验收。

## 2. 必须保持的调度常量、键名与状态语义

| 项 | 基线契约 | 证据/测试 |
|---|---|---|
| 后台镜像偏好 | `bunny_wake_v1`：`enabled/running/at/network/active/recheck/exact` | `BunnyBackground.kt:14-18,29-45,63-100`；A02–A05 |
| 投递账本 | `bunny_delivery_v1`：`seen`/`posted`（JSON `[session,kind,id]` StringSet） | `BunnyNotifications.kt:33-49`；A08/A14/A15 |
| 分类偏好 | `bunny_notice_categories`：6 类默认 true；修改后 `signal()` | `BunnyNoticePreferences.kt:7-17`；A11 |
| 唯一 Work 名 | `bunny.clock`、`bunny.online`（REPLACE，后者 `CONNECTED`）、`bunny.recover`（KEEP，15 分钟周期+15 分钟 initialDelay）、`bunny.pulse`（KEEP，`run=true`，API≥31 expedited `RUN_AS_NON_EXPEDITED_WORK_REQUEST`） | `BunnyBackground.kt:15-18,47-110`；A02–A05 |
| 闹钟 | `PendingIntent.getBroadcast(c, 73, action="bunny.clock", FLAG_IMMUTABLE\|FLAG_UPDATE_CURRENT)`；API<31 或 `canScheduleExactAlarms()` 且非 active 才 `setExactAndAllowWhileIdle`，否则 `setAndAllowWhileIdle`；`SecurityException` 回退；at 钳制 `max(now+1000,at)` | `BunnyBackground.kt:25-28,88-96`；A03 |
| 轮询节奏 | 首次 1000 ms；空闲 5→10→20→30 s；urgent 2 s；changed/pending/active/上次<5s → 5 s；plan=null 5 s；到期 `min(2000,delay)` / 提前 `min(delay,at-now)` | `BunnyPolling.kt:12-24,59`；A01、既有 BunnyPollingTest |
| fresh / settled | `fresh()=last>0 && elapsed-last in 0..9999ms`；Worker 自有 runtime 需连续 4 次成功+fresh+非 due；Worker deadline 8 分钟；延时 Worker pulse 等 8 s；交接 `wakeAndConfirm` 等 25 s、每 2 s 检查 | `BunnyWakePlan.kt:30`；`BunnyPolling.kt:107-123`；`BunnyWakeWorker.kt:24-78`；A06/A07/A19 |
| Worker 结算/retry | `endWake(owner, settled)` 只释放自己的 owner；phase failed/stopped 相关路径 retry；Disabled 时 success | `BunnyWakeWorker.kt:67-78`；`BotRuntimeManager.kt:35-49`；A05/A06/A07/A19 |
| 轮询 HTTP | `POST {baseUrl}/bunny/notifications`，Bearer token，body `{online:Boolean, wake:Boolean}`；`NO_PROXY`、不跟重定向、5 s 超时、响应 ≤1 MiB（`peekBody(1048577)`） | `BunnyNotifications.kt:80-101`；A08/A12 |
| 事件解析/展示 | 11 种 kind；session 1..128、id 1..160；`attention==(name=="pending")`；pending `expiresAtMs` 过滤与最早 expiry 写入 plan；zh/en label；`ChatNotifier.Post` 字段 | `BunnyNotifications.kt:55-69,104-167`；A08/A10/A18 |
| 账本语义 | 主 Looper 串行；`current()` 重验；前台非 schedule 静默消费、schedule 需 `NotifyPlugin.foregroundSchedule`；pending 前台保留；被拒 `retry`+recheck；静音取消且不重放旧事件；显式 stop retire 撤 attention、保留 completed seen，非 retire 全保留 | `BunnyNoticeLedger.kt:38-67`；`BunnyNotifications.kt:121-180`；A08–A14 |
| 信号 | 仅服务存活时注册；MainActivity resume/pause 触发 `signal(false)`；网络 validated false→true 触发 `signal(true)`；close 注销 | `BunnyNoticeSignals.kt:18-52`；A17 |
| 诊断字段 | `BunnyServiceFacts.botForeground/noticePolls/dshLock`、`BunnyProcessSample` 输出 `botForegroundService/dshRuntimeWakeLockHeld/noticePolls` | `BunnyProcessSample.kt:33-46`；`BunnyNotifications.kt:83`；A16/A17 读取 `noticePolls` |
| 通知 Flutter 桥 | `dsh/notify`：`status/bunnyNoticeOptions/setBunnyNoticeOption/requestNotifications/foregroundSchedule`；`dsh/notify/taps`、`/actions` | `NotifyPlugin.kt:53-55,119-142,244`；`bunny_notifications.dart:47,73,76`（仅静态核对） |

## 3. Node 协议与调度接线

1. **启动**：`schedules.start({externalClock:true, requestClock:delay=>wakes.request('clock',delay)})` 与 `wakes.request('peer')`（`bunny-preview.mjs:2439-2440`）；首臂 2500 ms（`bunny-schedules.mjs:595-600`）。不得去掉 `externalClock` 或改成自带 timer 而绕开 `wakeRuntime` 的 monotonic/检查点规则。
2. **wakeRuntime**（`bunny-wake-runtime.mjs`）：`checkTime` 偏移 ≥1000 ms 且已有 due clock 才 `request('clock')`；`clock` 不被 `busy()` 或其他 active handler 阻塞；非 clock 遇 busy 推迟 500 ms；handler 抛错 5 s 重试；timer `unref`（`unref` 对 node 进程不阻止退出有意义，勿改）。保留 handlers：`clock/peer/helpers/reports`。
3. **/notifications**（`bunny-preview.mjs:2144-2169`）：请求 `online:boolean` 才返回 `wake`、才附带 pending `expiresAtMs`、才执行 `checkTime()` 与 restored/wake→`wakes.request('clock')`；响应必须含 `events`、`pending`、`wake{nextAtMs,networkAtMs,active}`；`wake.active` 叠加 current/saving/pendingTaskWrites/deferredNotices/tasks.hasWakeWork。不要改字段类型或移除 online 布尔分支。
4. **Node 调度**：`nextAtMs > time` 才跳过（恰好到期必须执行）；task grace 1 分钟、followup 10 分钟、reminder 无宽限；离线宽限内不消费不发 missed；在线迟到 ≥1 分钟 task missed、followup ≥10 分钟 missed；`reminder` 状态 `reminded`；`scheduleFailed/scheduleUnknown` 保留；`wakeState` 离线 due=at+grace 且 `networkAtMs=at`；`requestClock`：有 nextAtMs 或 active 才请求，`remaining<=0 ? 10000 : min(remaining, blocked ? 10000 : 15 分钟)`；`nextDaily` 保持每 job 时区与 DST 处理（纽约缺口/重叠、上海）；SQLite 原子 claim `UPDATE ... WHERE id=? AND data=?`（`bunny-schedules.mjs:252,520`）。
5. **通知队列**：`bunny_notice_queue(id,kind,sessionId,created)` 启动清 >24h、Map 上限 256；`bunny-preview.mjs:1473-1485,2165-2169`。若 V14 新增 ack/删除，需同步 Android 账本、A15/OBS-V14-03 和报告；不能只删队列导致 Android 漏报。

## 4. 针对 DEF-V14-01 的修复接线（若本轮后修）

- 不要把单行 `apply()→commit()` 当作完整修复：需覆盖“通知已发但账本未落盘”和“账本已落盘但通知未发/被拒”两个方向；建议 Android 两阶段状态 + 启动对账，或 Node 事件投递确认/幂等（02/05）。
- 验收门禁：**A15 必须从 failed 转 passed**；新增反向崩溃窗口测试（落盘后、show 前死亡不丢报）；真机复测强杀、划掉通知、重启三场景；若接受风险须有明确书面豁免并更新所有文档/测试预期，不能静默忽略 A15。
- 修复若改变 `bunny_delivery_v1` 字段/格式，必须提供旧格式迁移并重跑 A08/A14/A15；若改变 Node 队列 API，必须重跑 Node 夹具与既有 29/29。

## 5. V14 集成 SHA 到达后的复测门禁（同一对话执行）

1. **记录双 SHA**：核对并记录 V14 集成完整 SHA 与基线 `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`；在独立工作树（或同一 `/workspace/review/repo-v14` 检出该 SHA，先保存/提交本轮 QA 文件）执行，不把 V12/旧 QA 分支合进产品，不改产品源码/老测试/断言。
2. **环境**：复用 `/workspace/review/toolchain`（Temurin 17.0.21.1+2、Kotlin 2.4.0、JUnit 4.13.2、OkHttp 4.12.0、Node 22.19）；工具缺失仍按 BLOCKED 记录，不计通过。
3. **全量重跑**：
   ```bash
   PRODUCT_ROOT=<v14-worktree> TOOLCHAIN_DIR=/workspace/review/toolchain \
   bash <v14-worktree>/dsh-go/tooling/bunny-reliability/v14-notify/run-all.sh --with-existing --bench
   ```
   若 A15 仍是唯一红测，脚本非零退出属预期缺陷信号，不得用 `--allow-known-red` 掩盖通过；仅在需要继续采集其他项时临时使用并在报告显著标注。若 V14 宣称修复则必须全绿（含 A15）。
4. **契约核对**：按第 1–4 节逐项 grep/核对常量与字段（包名、清单、prefs 键、Work 名、requestCode 73、cadence 数值、fresh 10 s、Worker 8 min/25 s/8 s、HTTP 5 s/1 MiB、事件 kind/length、Node /notifications 字段与通知队列）；发现改名/删观测点立即列为阻塞/缺陷。
5. **产物更新**：更新 `docs/research/v14-notify/` 的第二轮报告/结果（或新增 v14-integration 文件并保留首轮记录）、`verification.json` 的 `testedSha`/`generatedAt`/计数、`defects.json` 状态、SHA256SUMS 与增量 ZIP；明确哪些是宿主通过、哪些仍 UNTESTED/BLOCKED；不将首轮结果冒充 V14 结果。
6. **推送与交付**：只显式暂存本组两个目录；`git diff --cached --stat` 与 `--check`；提交消息带 `[skip ci]`；仅非强推自己的 `qa/v14-notify` 并用 `git ls-remote` 核对；无推送权限时交付含基线/完整 SHA/Git bundle/patch/测试摘要/SHA256SUMS 的增量 ZIP并验证还原，不含依赖/密钥/用户数据。
