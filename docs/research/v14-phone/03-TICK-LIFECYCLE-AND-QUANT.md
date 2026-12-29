# 03 · tick 生命周期与量化（静态推算）

> 口径：本节数字来自 `lib/static-scan.mjs`（源码调用点事实）与 `lib/tick-model.mjs`（虚拟时钟 2 s tick、60 s/3600 s 视界）。
> 它们是“按源码在进程存活且 CPU 可运行时每秒/小时会发生的操作次数”，**不是** Android 运行时实测、耗电、系统唤醒或 FPS。
> Android 的 `ScheduledExecutorService` 定时任务不会唤醒休眠设备（无 `AlarmManager`/`WakeLock`/`JobScheduler`），Doze/后台限制下的真实调度未测。

## 1. 每 2 秒 tick 在关闭状态做什么

`tick()`（`PhoneControl.kt:536-544`）：
1. `tasks.expireIdle()`：内存 `synchronized` 判断（`PhoneTasks.kt:18` 空闲 3 min）。
2. `A11yKeeper.check(app)`（`A11yKeeper.kt:41-66`）：
   - `PhoneControl.switchedOn(app)`（`PhoneControl.kt:653-655`）→ 1 次 SharedPreferences `getBoolean`（内存缓存命中，无磁盘写）；
   - `PhoneA11yService.isConnected()`（volatile 读）；
   - `granted = on && !connected && granted(app)`（关闭时短路，不调用 `checkSelfPermission`）；
   - `list = if (granted) read(app) else null`（关闭时不读 Settings.Secure）；
   - `plan.next(...)` 纯内存；关闭时 `KeeperPlan.next` 在 `if (!on)` 分支直接 `Step.NONE`（`A11yKeeper.kt:110-117`）。
3. `pushIfChanged(force = false)`（`PhoneControl.kt:523-534`）：`if (sinks.isEmpty()) return` → 无监听时立即返回。

因此 Preview 默认关闭、无监听时每次 tick 的静态操作集合 = **1 次 tick + 1 次 SharedPreferences 读 + 1 次 volatile 读 + 1 次内存任务检查**；无 Settings 读取、无 Binder、无通知、无 `main.post`。

## 2. 单次 `PhoneControl.status()` 的调用点成本

`status()`（`PhoneControl.kt:436-452`）一次计算拆解（SDK 35、后台模式默认 `off`、未授予 `WRITE_SECURE_SETTINGS`、通知权限已授予、确认渠道已创建且无 group）：

| 操作 | 次数/次 | 源码依据 |
|---|---:|---|
| SharedPreferences 读（`isEnabled()→switchedOn`） | 1 | `PhoneControl.kt:436,653-655` |
| `Settings.Secure.getString(ENABLED_ACCESSIBILITY_SERVICES)` | 1 | `PhoneControl.kt:439` → `PhoneA11yService.isEnabled` `PhoneA11yService.kt:147-153` |
| `Settings.Global.getInt("adb_wifi_enabled")`（SDK<36） | 2 | `AdbStarter.kt:60,68-73`（`background.status()` 1 次 + `keeperStatus()→grantPath()` 1 次；SDK≥36 返回 null → 0） |
| `Shizuku.pingBinder()` | 4 | `ShizukuStarter.kt:51,53-58`：每次 `shizuku.status()` 调 `running()` 1 次 + `granted()→running()` 1 次；`status()` 调 2 次（`BackgroundControl.kt:77,253-254`） |
| `checkSelfPermission` | 4 | `shizuku.granted()` 2 次 + `BackgroundControl.secureSettingsGranted()` 1 次（`BackgroundControl.kt:212-213`）+ `keeperStatus→A11yKeeper.granted` 1 次（`A11yKeeper.kt:32-33`） |
| `packageManager.getApplicationInfo("moe.shizuku.privileged.api")` | 2 | `ShizukuStarter.kt:48-49` ×2 次 `shizuku.status()` |
| `File.exists()`（adb paired 标记） | 2 | `AdbStarter.kt:60` ×2 次 `adb.status()` |
| `AppOpsManager.unsafeCheckOpRawNoThrow`（SDK≥33） | 1 | `RestrictedSettings.kt:55-60` |
| `getInstallSourceInfo(packageName)`（SDK≥33） | 2 | `sideloaded()`（`PhoneControl.kt:497-507`）+ `RestrictedSettings.kt:63-66`；SDK 30-32 为 1（仅 sideloaded） |
| `nm.areNotificationsEnabled()` | 2 | `PhoneControl.kt:441` + `NotificationGate.channelAvailable`（`NotificationGate.kt:44-45`） |
| `nm.createNotificationChannel(...)`（SDK≥26） | 1 | `NotificationGate.ensureChannel()`（`:246-254`）每次 available() 都调用（系统幂等但仍是 Binder） |
| `nm.getNotificationChannel(...)`（SDK≥26） | 1 | `NotificationGate.kt:47` |
| 根状态读取（内存，无外部调用） | 1 | `RootStarter.kt:22-25` `state.status()`（in-memory） |
| `tasks.snapshot().toMap()` | 1 | `PhoneControl.kt:445`（内存） |

条件变体：`keeperStatus()` 在 `WRITE_SECURE_SETTINGS` 已授予时 `grantPath(true)` 直接返回 `GRANTED`，不再有第二次 `shizuku.status()/adb.status()` → 上述 pingBinder 4→2、getApplicationInfo 2→1、checkSelfPermission 4→3、File.exists 2→1、Global 2→1（SDK<36）。若后台模式保存为 `shizuku/sui/root/adb`，`BackgroundControl.readiness()`（`BackgroundControl.kt:114-120`）会在 `background.status()` 内额外调用 `shizuku.reason()/adb.reason()/rootReason()`，这些函数又会调用对应 starter 的 `status()`（`ShizukuStarter.kt:61+ / AdbStarter.kt:62+`），成本高于本节基线值。若确认渠道带 group，还会多一次 `getNotificationChannelGroup`（模型未计入）。上述均为源码解析的调用点计数，不是 Android 实测开销（Binder 往返、Settings 提供者查询耗时未测）。

## 3. 场景量化（虚拟时钟 3600 s；60 s 列仅列 tick 数）

| 场景 | 路径/状态 | tick/60s | tick/3600s | status()/3600s | Settings.Secure | Settings.Global | pingBinder | getInstallSourceInfo | createChannel | status 推送（main.post） | 线程残留 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| preview_off_no_sink | Preview 关闭，无监听 | 30 | 1800 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| preview_off_sink_sdk35 | Preview 关闭，sink=1，SDK35 | 30 | 1800 | 1800 | 1800 | 3600 | 7200 | 3600 | 1800 | 0 | 1 |
| preview_off_sink_sdk36 | 同上，SDK36 | 30 | 1800 | 1800 | 1800 | 0 | 7200 | 3600 | 1800 | 0 | 1 |
| old_off_no_sink | 旧 DSH 关闭，无监听 | 30 | 1800 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| old_off_sink | 旧 DSH 关闭 + 常驻监听 | 30 | 1800 | 1800 | 1800 | 3600 | 7200 | 3600 | 1800 | 0 | 1 |
| old_on_no_sink | 旧 DSH 开启，无监听，未授权 | 30 | 1800 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| old_on_sink_nogrant | 旧 DSH 开启 + 监听，未授权 | 30 | 1800 | 1800 | 1800 | 3600 | 7200 | 3600 | 1800 | 0 | 1 |
| old_on_granted_sink | 假设开启+已授权+监听（不可达） | 30 | 1800 | 1800 | 1800 | 3600 | 7200 | 3600 | 1800 | 0 | 1 |
| old_on_granted_hypothetical | 假设开启+已授权，无监听 | 30 | 1800 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| observer_add_remove_preview | Preview 关闭；100s 加、200s 移除观察者 | 30 | 1800 | 51 | 51 | 102 | 204 | 102 | 51 | 1 | 1 |
| observer_add_remove_old | 旧 DSH 关闭；同上 | 30 | 1800 | 51 | 51 | 102 | 204 | 102 | 51 | 1 | 1 |
| disable_then_enable | 旧 DSH 开启+监听；300s 关、600s 开 | 30 | 1800（关窗内 150） | 1802（关窗内 150） | 1802 | 3604 | 7208 | 3604 | 1802 | 2 | 1 |
| app_background_off | Preview 关闭，App 退后台（进程存活假设） | 30 | 1800 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| task_end_stop | 旧 DSH 开启+监听；300s 任务开始、482s 空闲到期、600s 停止 | 30 | 1800 | 1803 | 1803 | 3606 | 7212 | 3606 | 1803 | 3 | 1 |
| restart_process | Preview 关闭，1800s 进程重启一次 | 30 | 1800 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1（进程内）；创建 2 |
| engine_restart | 旧 DSH 开启+监听；1200s 引擎停止/1205s 就绪 | 30 | 1800 | 1801 | 1801 | 3602 | 7204 | 3602 | 1801 | 1 | 1 |
| engine_restart_off | Preview 关闭；1200s 引擎停止/1205s 就绪 | 30 | 1800 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| notify_confirm_pending | Preview 关闭；通知确认 30s 计时 | 30 | 1800 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| bunny_phone_start_expire | Preview 关闭；Bunny start 后 60.1s 到期 | 30 | 1800 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| sink_with_status_change | Preview 关闭+监听；600s 状态变化一次 | 30 | 1800 | 1800 | 1800 | 3600 | 7200 | 3600 | 1800 | 1 | 1 |

（表未列但模型中同样产生的还有：`prefsReads`、`checkSelfPermissionCalls`、`applicationInfoReads`、`fileExistsCalls`、`appOpsReads`、`areNotificationsEnabledChecks`、`getNotificationChannel`、`tasksSnapshot`，数值与第 2 节一致：每次 `status()` 分别 +1/+4/+2/+2/+1/+2/+1/+1；完整逐场景 JSON 见 `evidence/tick-model.json`。）

要点：
- **Preview 默认（no sink）**：1,800 次 tick/小时与 1 个常驻线程，零 Settings/Binder 操作；这就是 DEF-V14P-01 的核心开销。
- **有旧监听（sink=1）** 或 **旧 DSH 关闭**：在同样 1,800 次 tick 基础上叠加 1,800 次完整 `status()`/小时，单小时 3,600 次 Settings.Global、7,200 次 `Shizuku.pingBinder`、3,600 次 `getInstallSourceInfo`、1,800 次 `createNotificationChannel`、1,800 次 Settings.Secure 读取；稳态 map 未变，`main.post` 为 0（一旦 a11y 连接、任务状态、通知状态等变化会推送一次）。
- **观察者增删**：addSink 立即强制 1 次 `status()`，之后只要 sink 存在且关闭，每个 tick 仍重算（100s–200s 窗口 50 次 + 1 次初始 = 51）；移除后停止重算但 tick 仍在。
- **关闭窗口**：`setEnabled(false)` 后 300 s 窗口内仍有 150 次 tick 与 150 次 `status()` 重算。
- **任务空闲到期**：`task_end_stop` 在 t=482 s 触发 `idleTaskExpires=1`（3 min 空闲），证明 tick 在开启时承担任务到期，修复不能简单删除 tick。
- **进程重启**：每个新进程重新创建 1 个 ticker 线程（模型 `tickerThreadsCreated=2` 表示两个进程各 1 个）；同进程内不会因引擎重启叠加（`engine_restart` 创建仍 1）。
- **假设性 keeper 回绑**：若 `WRITE_SECURE_SETTINGS` 可得（发布清单已 remove，不可达），`old_on_granted_sink` 模型为 1,800 次 Secure 读 + 23 次 Secure 写 + 11 次 REBIND/小时，且 `REBIND` 在 ticker 线程上 `SystemClock.sleep(1000)`（`A11yKeeper.kt:52-57`）会使后续 tick 滑移；仅作为 OBS-V14P-01 记录，不计为当前缺陷。

## 4. 线程与残留

- 静态扫描到的执行器：`dsh-phone-plugin`、`dsh-phone-control`（`PhonePlugin.kt:33-34`，按任务懒创建）、`dsh-phone-status`（`PhoneControl.kt:48`，**构造即创建且永不退出**）、`dsh-privileged-keep`/`dsh-adb-pair`（`BackgroundControl.kt:41,44`，按需）、`dsh-phone-call`（`PhoneBridge.kt:48`，缓存池）、`SerialWorker` 自建线程（`SerialWorker.kt:61`，按任务）、`BunnyPhoneService.monitor`（`BunnyPhoneService.kt:60`，服务实例创建并在 `onDestroy` 关闭 `monitor.shutdownNow()`）。
- `PhoneControl.ticker` 全仓库没有任何 `shutdown/shutdownNow` 调用（`threads.shutdownLines.phoneControlTicker=[]`）；`PhonePlugin` 的 `io/controlIo` 也没有 shutdown（`phonePluginExecutors=[]`，但它们按需创建且可随引擎销毁而弃置，不是关闭态周期开销的来源）。
- 线程是 daemon（`isDaemon = true`），不会阻止进程退出；但它是一个常驻线程 + `ScheduledThreadPoolExecutor` 的定时唤醒源，直到进程结束。进程被杀/重启后重建（模型 `restart_process`：每进程 1 个）。
- 残留判定：基线所有场景 `tickerThreadsResidue=1`（进程存活期间）；修复后关闭态应为 0、开启态恢复为 1（负面用例 NEG-C01..C09 与 guard G10）。

## 5. 模型假设与已知限制

1. 假定源码结构：`PhoneControl` 进程单例、`scheduleWithFixedDelay` 2 s、关闭态 tick 行为如第 1 节；若 V14 改变这些结构，`static-scan` 的守卫启发式会更新事实（`previewConstructOff/oldConstructOff/tickScheduleUnconditional/tickerStoppedOnDisable/enableRestartsTicker/tickRunsWhenOn`）并重算模型。
2. 忽略 tick 漂移（REBIND 的 1 s sleep、Android 调度延迟）；固定延迟语义按理想 2 s 计算，因此实际 tick 数 ≤ 模型值。
3. `status()` 的 map 相等比较只在状态变化时 post：模型中只有显式 `statusChangedAtSec` 或生命周期事件产生推送；真实状态变化（a11y 连接、任务、通知、夜间切换等）未枚举。
4. 未模拟 Android 后台限制/Doze/省电模式对 ScheduledExecutorService 的实际影响（仅模型化为“进程存活且 CPU 可运行”）；未测量真实 Binder/Settings/SharedPreferences 耗时与电量、系统唤醒、FPS。
5. 未模拟旧 DSH 其他模块对 `PhoneControl` 的额外调用（`RuntimeController` 构造、`DshService` 通知动作、`PetOverlay.peek()` 等，前两者仅在旧路径触发；`peek()` 不构造单例）。
