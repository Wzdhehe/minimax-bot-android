# 00 · 执行摘要（首轮 V13 基线 20d96ca6）

## 基线与被测对象

- 仓库：`Wzdhehe/minimax-bot-android`；分支：`qa/v14-notify`（自 `origin/fix/v13-combined@20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff` 建独立 worktree `/workspace/review/repo-v14`）。
- 远端核对：`git ls-remote` 显示 `fix/v13-combined` = `20d96ca6…`、`qa/v12-combined-final` = `e0d2a038…`；远端当时无 `qa/v14-notify`。基线之后远端是否前进未在本轮自动追改；V14 集成 SHA **尚未收到**。
- 首轮只验收 V13 基线，所有结论只对 `20d96ca6…` 的未改产品源码成立；收到 V14 集成 SHA 后同一对话复测。

## 最重要结果

1. **Bunny Preview 路径与旧 DSH 路径已分清**：Preview 由 `BotRuntimePlugin` → `BotRuntimeManager` → `BotRuntimeService`（`specialUse` FGS）进入；`BotRuntimeService` 仅在 `packageName == io.github.ccch1mneyyy.dsh_app.bunny.preview` 时启用 Bunny 后台/通知逻辑（`BotRuntimeService.kt:20,34-57`）。旧 `DshService` 持有 `PARTIAL_WAKE_LOCK`（标签 `dsh-app:runtime`，`DshService.kt:155-162`），**Bunny 链路没有显式 WakeLock**；常驻通知只是 FGS 通知，不能据此推断 CPU 持锁。WorkManager 执行 Worker 时由系统持有唤醒锁。
2. **调度与退避真实逻辑通过**：A01 + 既有 `BunnyPollingTest` 证明空闲 `5→10→20→30 s`、稳定 30 s、失败 5 s、wake 后 2 s、活动/待确认/变化 5 s、到期 2 s 或提前到 `at-now`；A19 用可注入单调时钟推进 8 分 5 秒验证 Worker 8 分钟上限返回 retry，未真实等待 8 分钟。既有 1 小时虚拟时钟模拟（未改测试）空闲读取 720→122 次。
3. **Android 调度镜像/Worker/通知账本夹具通过**：A02–A05 覆盖 enable/disable、包名守卫、recover 15 分钟周期 KEEP、精确/非精确闹钟与 SecurityException 回退、`max(now+1000, at)` 钳制、网络约束 Work、BOOT/TIME_SET/TIMEZONE/WAKE 接收、due/online/orphan；A06 自持 wake 连续 4 次成功轮询后结算（实测约 6.4 s 墙钟、4 次轮询），A07 常驻 FGS 交接 `wakeAndConfirm` 约 3.1 s 且无重复通知；A08–A14 覆盖去重、重启恢复、前台消音、pending 过期/撤下、分类静音、拒绝恢复、HTTP 失败/重定向/超限、显式停止 retire 与非 retire 语义；A16 覆盖 START/STOP/空 intent/重启与信号注销；A17 覆盖网络由坏变好/变坏与主界面 resume/pause 触发轮询；A18 为双实例旧账本观察；A15 复现 DEF-V14-01。
4. **Node 真实调度模块通过**：N01–N06 用未改 `bunny-schedules.mjs` 与 `bunny-wake-runtime.mjs` 验证：恰好到期（`nextAtMs > time` 才跳过）、重启不重放、任务迟到 ≥1 分钟 missed、followup 10 分钟宽限、断网宽限内跳过且恢复后 1 分钟内可派发、离线超时 missed、时区/DST（纽约 DST 跳变/重叠、上海）、时钟前拨 2 小时与回拨、`wakeRuntime.checkTime` 墙钟偏移 ≥1 s 重排 clock、clock 在其他 handler pending 时仍执行、以及真实 150 ms 短定时器经 `wakeRuntime→tick→通知` 触发。
5. **缺陷与残余窗口**：DEF-V14-01（P2，夹具级确认）——A15 显示 `notify` 后 `persist()` 使用 `apply()`，若在落盘前进程死亡，新实例会再次投递 Node 队列仍保留的同一事件（`shows` 实测 2，期望 1）。根因与 V9 文档自述一致（`docs/qa/bunny-v9-android-idle.md:12`）；本轮用可重复夹具确认了该窗口，但真机强杀窗口未测，真实 `ChatNotifier` 同 tag/id 可能原地更新而非两条通知。其余 OBS 见 `05-DEFECTS.md`，不夸大为本轮新增确认缺陷。

## 主控接线要求（详见 07）

- 保留 Preview 包名守卫、`BotRuntimeService` 的 `specialUse` 声明与属性、FGS 权限（`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_SPECIAL_USE`、`POST_NOTIFICATIONS`）；保留 `BunnyWakeReceiver` 的 BOOT/MY_PACKAGE_REPLACED/TIME_SET/TIMEZONE_CHANGED/精确权限广播过滤；**不要把 Bunny 路径接回 `DshService` 或给它加显式 WakeLock**；不得新增电量档位、不得诱导电池豁免（Bunny 设置仅打开系统页面，没有直接 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 调用）。
- Node 端保持 `/bunny/notifications` 协议：请求 `online:boolean`（只有布尔值才返回 `wake`，并触发 `checkTime()`、离线恢复/`wake===true` 时 `wakes.request('clock')`）；响应 `events/pending/wake{nextAtMs,networkAtMs,active}` 与 pending `expiresAtMs`；保持 `schedules.start({externalClock:true, requestClock: delay=>wakes.request('clock', delay)})`、`wakeRuntime` 的 `clock/peer/helpers/reports` handler 及 `clock` 不被 busy 阻塞的规则；保持 `bunny_notice_queue` 的 24h TTL/256 上限/元数据字段（以及 Android 账本）。
- 保留 Android `BunnyBackground` prefs 键（`bunny_wake_v1` 的 `enabled/running/at/network/active/recheck/exact`）、WorkManager 唯一名（`bunny.clock`/`bunny.online`/`bunny.recover`/`bunny.pulse`）、Alarm requestCode `73` action `bunny.clock`、通知账本 prefs `bunny_delivery_v1`（`seen/posted`）、分类 prefs `bunny_notice_categories` 与诊断 `noticePolls`/`botForeground`；这些是排障与验收查询的不可移除观测点。
- 保留 `BunnyNotifications` 的服务主线程账本更新、`owner` 检查、`current()` 重验 descriptor/enabled/closed、`5 s` 请求超时、`1 MiB` 响应上限、`NO_PROXY`/不跟重定向、`BunnyWakeWorker` 的 WorkManager 执行与 `wakeAndConfirm` 交接；V14 若改动这些顺序/字段，必须重跑 `run-all.sh --with-existing --bench` 并重新核对 A15/A18。
- 若修 DEF-V14-01：建议将「确认交付」改为先可靠落地/写前状态再通知或使用同步 `commit()` + 启动对账，避免只把 `apply()` 换成 `commit()` 后在反向崩溃窗口漏报；修复后 A15 必须转绿，放宽/删除 A15 需明确书面豁免。

## 未验证边界（不得当作已通过）

无 Flutter/Dart、Android SDK/Gradle/android.jar、adb、真机/模拟器：未构建 APK，未跑 Flutter widget/Dart 测试、Android 系统服务/广播/闹钟/WorkManager 实际调度、锁屏解锁、通知权限/渠道系统行为、Doze/省电、真实强杀、真实强杀后的系统通知、SQLite Preview 端点（缺 native addon）与真实模型/账号。宿主 CPU、JVM/Node 基准耗时、定时器/轮询次数均**不是**手机耗电、系统唤醒或真机 FPS。
