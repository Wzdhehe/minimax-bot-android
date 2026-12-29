# 02 · 运行时链路图（V13 基线 20d96ca6）

本文只描述**未改产品源码**在基线 `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff` 的实际路径；行号均指该提交。宿主夹具验证到哪一层、哪些是系统行为未上机，见 04/06。

## 1. 入口区分：Preview 的 BotRuntimeService 与旧 DSH 的 DshService

| 入口 | 触发 | 关键事实 | 证据 |
|---|---|---|---|
| **Bunny Preview（本轮对象）** | Flutter 引擎附着 `BotRuntimePlugin.onAttachedToEngine` 立即调用 `BotRuntimeManager.requestStart(applicationContext)`；Dart 也可经 `minimax/bot-runtime` 的 `start` 再请求 | `requestStart` 经 `ForegroundStartGate` 等主线程 idle 后 `startForegroundService(BotRuntimeService)`（API≥26）；服务在 `isBunny`（包名严格等于 `io.github.ccch1mneyyy.dsh_app.bunny.preview`）时才启用 Bunny 后台/通知逻辑 | `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BotRuntimePlugin.kt:24,29-31`；`.../runtime/BotRuntimeManager.kt:51-88`；`.../runtime/BotRuntimeService.kt:20` |
| **Bunny FGS 声明** | 主清单 | `BotRuntimeService` `exported=false`、`foregroundServiceType="specialUse"`，property `PROPERTY_SPECIAL_USE_FGS_SUBTYPE` 为运行本地 MiniMax Bot 会话/定时任务 | `dsh-go/app/android/app/src/main/AndroidManifest.xml:216-220` |
| **旧 DSH（另一路）** | `DshService` `specialUse`（subtype 为本地 DeepSeek Harness agent server）；`RuntimePlugin` 的安装/启动/语音等路径调用 | 旧 `DshService.acquireWakeLock()` 显式持有 `PARTIAL_WAKE_LOCK`（标签 `dsh-app:runtime`），并记录到 `BunnyServiceFacts.dshLock` 供诊断；**Bunny 链路不经过它，也不持有该锁** | `AndroidManifest.xml:223-230`；`.../runtime/DshService.kt:26,45,93,155-162`；`.../runtime/RuntimePlugin.kt:94,100-101,168,187` |

**WakeLock 全局核对**：在 `dsh-go/app/android/app/src` 全量搜索 `newWakeLock|PARTIAL_WAKE_LOCK|WakeLock`，只有 `DshService.kt:158` 创建锁，`BunnyProcessSample.kt:34,45` 只是读取并暴露诊断。因此：

- 常驻通知（`BotRuntimeService` 的 `specialUse` FGS 通知）**只是 FGS 生命周期标记**，不能据此推断 CPU 持锁；
- `BunnyWakeWorker` 的 `Worker` 执行期间由 WorkManager 系统持有唤醒锁（源码注释 `BunnyWakeWorker.kt:11`），源码未自行取锁；
- `AlarmManager.RTC_WAKEUP` 可唤醒设备，但系统是否按时投递、是否受 Doze/省电/厂商策略影响，宿主测试无法证明；真机需另测（06）。

## 2. BotRuntimeService 生命周期（Bunny Preview）

源码：`dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BotRuntimeService.kt`。

1. `onCreate`：`BotRuntimeManager.attach(this)`、注册 phase 观察者，并建低重要性通知渠道 `mbot_runtime`（`BotRuntimeService.kt:25-30,96-98`）。
2. `onStartCommand`（`:33-58`）：
   - `isBunny && intent==null && !BunnyBackground.enabled(this)` → `stopSelf(startId)` 并返回 `START_NOT_STICKY`（`:34-36`）。
   - 需要时 `foreground(notification())`：API≥34 以 `FOREGROUND_SERVICE_TYPE_SPECIAL_USE` 调 `startForeground`，否则 `startForeground(id, n)`，并置 `BunnyServiceFacts.botForeground=true`（`:39-43,74-79`）。日志标签 `MiniMaxBotRuntime` 输出 `bot_fgs_foreground`（`:42`）。
   - `intent.action == STOP`：`BunnyBackground.enable(this,false)` + `BotRuntimeManager.stop()`，返回 `START_NOT_STICKY`（`:44-46,57`）。
   - 其他 START：首次或未启用时置 `running(true)`、`enable(true)`，懒建 `BunnyNotifications(applicationContext).start()` 与 `BunnyNoticeSignals(application).start()`；再 `BotRuntimeManager.start(this)`，返回 `START_STICKY`（`:48-57`）。
3. `update`（`:80-86`）：phase 为 `ready` 时 `BunnyNotifications.signal()`；`stopped/failed` 时 `stopForeground(STOP_FOREGROUND_REMOVE)`、`botForeground=false`、`stopSelf()`；其他 phase 刷新通知。
4. `onDestroy`（`:87-93`）：`botForeground=false`；移除观察者；`signals.close()`；`notices.close(retire=!BunnyBackground.enabled(this))`（显式停服/禁用时 retire，系统杀进程/销毁但开关仍启用时保留账本）；`BotRuntimeManager.stop()`。

**ownership 交接**：`BotRuntimeManager.beginWake` 只在 `current==null && !launchRequested && enabled` 时成功，并设置 `wakeOwner=owner`、`running(true)`、启动 runtime（`BotRuntimeManager.kt:35-42`）；`ownsWake(owner)` 比较 owner（`:43`）；`endWake(owner, settled)` 清理 owner 并在 settled 时 `running(false)` 后 `stop()`（`:44-49`）。`BotRuntimeManager.start(context)` 若 `context is BotRuntimeService` 就把 `wakeOwner=null`（`:93-108`，尤其 `:96`），即 **常驻 FGS 接管 Worker 持有的 wake 所有权**。`BunnyNotifications.current()` 要求未关闭、`enabled`、且 `owner==null || ownsWake(owner)`（`BunnyNotifications.kt:77-78`），因此旧 Worker reader 在服务启动后会被 `current()` 拒绝并 `close(false)`。

## 3. 通知轮询与投递链路（Android）

### 3.1 轮询节奏（`BunnyPolling.kt`）

- `BunnyPollCadence.next(now, plan, urgent, changed, pending)`（`:12-24`）：
  - `plan==null`（读取失败/无快照）固定 **5 s**，不当作空数据退避（`:14,19`）；
  - `urgent`（本次是 wake/clock 触发的读取）**2 s**（`:15`）；
  - `changed || pending || plan.active || delay<5000` → **5 s**（`:16`）；
  - 稳定空闲从 5 s 起每次翻倍，封顶 **30 s**（`:17`）；
  - 若 `plan.at in 1..now`：`min(2000, delay)`；若 `plan.at > now`：`min(delay, at-now)`（`:21-22`）。这保证已知本地期限提前唤醒，不把 30 s 退避当作跨过期限的理由。
- `BunnyPollLoop`（`:31-106`）：单线程 `ScheduledThreadPoolExecutor(1)` 线程名 `bunny-notices`，`start()` 首次延迟 **1000 ms**（`:59`）；`signal(clock)` 合并到 `pending` 并 `schedule(0)`（`:65-73`）；同一时刻只有一个 in-flight 读取（`running`），HTTP 进行中到达的唤醒只保留一个 pending，不会用旧请求确认唤醒（注释 `:29-31`）；`tick` 在读取完成后按 cadence 重新调度，complete observer/completion（`:75-92`）；`wakeAndConfirm()` 先 `signal(true)`，再等待该次 publication 的 confirmation future（`:53-56`）；`close()` 取消 timer、complete 所有等待、`shutdownNow`（`:95-106`）。
- `BunnyWakeProgress.settled`（`:108-123`）：只有 `snapshot!=null && fresh && !due` 才把 `quiet` 加一，连续 **4 次**返回 true；失败/到期/fresh false 都清零。`clock(now)=nextAt in 1..now`（`:120`）。

### 3.2 HTTP 读取与账本（`BunnyNotifications.kt`）

- 构造：`owner==null` 时创建 `BunnyPollLoop(::poll)`（`:32`）；ledger 首次使用时从 `bunny_delivery_v1` 的 `seen/posted` 惰性恢复（`:33-34`）；`ChatNotifier(app)` 负责真实展示（`:31`）；分类偏好 `BunnyNoticePreferences`（`:51`）。
- HTTP 客户端：`Proxy.NO_PROXY`、不跟随重定向（含 SSL）、`retryOnConnectionFailure(false)`、`callTimeout(5s)`（`:52-54`）。
- `poll(wake)`（`:80-152`）：
  1. `current()` 失败即返回 null；取 `BotRuntimeEndpoint.descriptor()`（`:81-82`）。
  2. `noticePolls` 自增（`:83`）。
  3. `POST {baseUrl}/bunny/notifications`，`Authorization: Bearer <token>`，JSON body `{online: Boolean, wake: Boolean}`（`:84-87`）。
  4. `call.execute()`：非 2xx 返回 null；`peekBody(1048577)` 后若 >1 MiB 返回 null（`:89-96`）；解析 JSON（`:97`）；期间与之后都重验 `current()` 与 descriptor 身份（`:98,102`）。
  5. 从 `events`、`pending` 解析（最多 2048 行）：要求合法 session/kind/id 长度，`attention == (name=="pending")`，kind 限定 11 种（`reminder/missed/scheduleFailed/scheduleUnknown/completed/failed/ask/permission/mainAsk/mainPermission/chat`）；pending 若有 `expiresAtMs` 记录到 deadlines；过期条目之后按 `now` 过滤（`:104-119,125-126`）。
  6. 通过主 Looper `Handler.post(FutureTask)` 顺序执行（`:121-144`）：再次检查 current/descriptor；计算 `valid`；`ledger.update(events, valid, MainActivity.inForeground, show, cancel, muted, inApp)`；`show` 失败时 `blocked=true` 并 `ledger.retry(event)`；账本变化才 `persist()`（`:127-140`）。
  7. 生成 `BunnyWakePlan(nextAtMs, networkAtMs, active, recheck=blocked || valid 中有无期限项)` 并 `withExpiry(最早 expiry)`（`:139-141`）。
  8. 等待 `delivery.get(5s)`，取消/移除回调；超时/失败返回 null（`:142-147`）。
  9. 返回前再验 current/descriptor，然后 `BunnyBackground.sync(app, snapshot.plan)` 并返回 snapshot（`:148-151`）。
- `show(event,status,expiry)`（`:154-163`）：按 locale 选中文/英文标签；channel 为 `attention`（pending）或 `done`；`status["enabled"]!=true || status[channel]!=true` 直接返回 false；调用 `ChatNotifier.show(Post(group=bunny|session, key=kind:id, attention, title="Bunny", text=label, publicText=label, sessionId, host=local, kind=bunny.<kind>, eventId=id, expiresAtMs=expiry))`。
- `close(retire)`（`:169-180`）：置 closed、注销 loop、取消 activeCall、清连接池；仅 `retire=true` 时取消 posted attention、清空 seen/posted，并把已完成的 `delivered` 重新放回 seen、posted 清空，然后 `persist()`。**retire 的语义：显式停止撤下待审批，已完成的已读记录保留；非 retire 保留全部已读/已展示。**
- 账本规则（`BunnyNoticeLedger.kt:38-61`）：`current = events + pending`；若 `current==seen` 且所有 posted 仍在 current 且未静音，直接跳过；先取消不在 current 或已静音的 posted；新事件若前台：`attention || !inApp(event)` 则 `retry(event)`（保留以后需要时重试），否则静默消费；后台且未静音：`posted.add` 后 `show`。`retry` 从 seen/posted 移除（`:33-36`）；`retire` 仅取消 attention 的 posted 并清空 seen/posted（`:63-67`）。
- `inApp`：非 schedule 类在前台直接算已消费；schedule 类前台必须 `NotifyPlugin.foregroundSchedule(session,kind,id)` 返回 true 才算已消费（`BunnyNotifications.kt:136-137`；`NotifyPlugin.kt:244`）。

### 3.3 调度镜像与系统触发（`BunnyBackground.kt`）

- 常量与开关：prefs `bunny_wake_v1`，键 `enabled/running/at/network/active/recheck/exact`；唯一 Work 名 `bunny.clock`、`bunny.online`、`bunny.recover`、`bunny.pulse`（`:15-18`）；包名必须等于 Preview（`:14,20`）；`enabled` 为 false 时所有入口无操作。
- `online(c)`：`ConnectivityManager.activeNetwork` 的 `NET_CAPABILITY_VALIDATED` 为 true 才算在线（`:21-24`）。
- `exact(c)`：`SDK_INT<31` 或有 `canScheduleExactAlarms()` 才精确（`:25-26`）。
- 闹钟 PendingIntent：`getBroadcast(c, 73, Intent(c, BunnyWakeReceiver).setAction("bunny.clock"), FLAG_IMMUTABLE|FLAG_UPDATE_CURRENT)`（`:27-28`）。
- `due(c)`：`enabled && (plan.due(now,false) || (plan.network in 1..now && online(c)))`（`:40-45`）。注意这里给 `plan.due` 的 online 固定 false，网络到期单独用已验证在线判断。
- `enable(c,true)`：写 enabled（commit）；`enqueueUniquePeriodicWork(RECOVER, KEEP, PeriodicWorkRequest(15 分钟), initialDelay=15 分钟)`；`restore(c)`（`:47-61`）。`enable(c,false)`：取消四个唯一 Work、取消闹钟、不 restart 即返回（`:52-55`）；包名不符直接忽略（`:48`）。
- `sync(c, plan, force)`（`:63-100`）：
  - `next = plan.copy(at=plan.updated(now, old.at, old.active))`；`updated` 对 active 计划生成固定 2 分钟检查点，且不会把 checkpoint 每次向后滑（`BunnyWakePlan.kt:8-12`）。
  - `BunnyMirrorChange(old,next, precision=oldExactPref!=precise, force)`：`local=force||old.at!=next.at`，`network=force||old.network!=next.network`，`alarm=local||old.active!=next.active||(precision&&next.at>0&&!next.active)`，`persist=old!=next||precision`，`any` 为四者或（`BunnyWakePlan.kt:22-28`）。
  - 无变化时只刷新 `lastPoll`（fresh 依据，`:70-74`）；有变化时：
    - `later(WAKE, next.at, false)`：`OneTimeWorkRequest(BunnyWakeWorker)` initialDelay=max(0, at-now)，无约束，`enqueueUniqueWork(..., REPLACE)`（`:76-81,86`）；
    - `later(NETWORK, next.network, true)`：加 `NetworkType.CONNECTED` 约束（`:82-83,87`）；
    - `change.alarm`：`next.at<=0` 取消闹钟；否则 `at=max(now+1000, next.at)`，`precise && !next.active` 用 `setExactAndAllowWhileIdle(RTC_WAKEUP,at,pi)`，否则 `setAndAllowWhileIdle`；`SecurityException` 捕获后回退非精确（`:88-96`）；
    - `persist` 时同步 `commit()` 写 at/network/recheck/active/exact（`:98-99`）；
    - 非 force 刷新 `lastPoll`（`:100`）。
- `restore(c)`：`enabled` 时 `sync(c, read(c), force=true)`（`:101-103`）。
- `pulse(c)`：enabled 时用 `OneTimeWorkRequest(run=true)`，API≥31 `setExpedited(RUN_AS_NON_EXPEDITED_WORK_REQUEST)`，`enqueueUniqueWork(PULSE, KEEP)`（`:104-110`）。
- `receive(c, action)`（`:111-121`）：未启用直接返回；`action != "bunny.clock"`（BOOT/MY_PACKAGE_REPLACED/TIME_SET/TIMEZONE/精确权限变化）先 `restore(c)`，若 `!due(c)` 则 `BunnyNotifications.signal(true)` 后返回；若 due 则 `pulse(c)`。`action=="bunny.clock"`（闹钟/WakeWorker 的 action 本身）不 restore，只在 due 时 pulse。`BunnyWakeReceiver` 用 `goAsync()` + 后台线程 `bunny-rearm` 执行并在 finally finish（`:142-150`）。
- `settings(c, op)`（`:122-139`）：要求 Preview 包名；`exact` 打开 `ACTION_REQUEST_SCHEDULE_EXACT_ALARM`（API≥31）否则应用详情；`battery` 打开 `ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS`；`app` 打开应用详情；任何未知 op 返回状态；返回 `brand/exact/enabled/restricted/saver/idle/optimized/online`。**只 `startActivity` 系统页面，不直接请求电池优化豁免**（对比：旧路径 `RuntimePlugin.kt:187` 才使用 `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`）。
- 清单广播：`dsh-go/app/android/app/src/bunny/AndroidManifest.xml:38-45` 注册 `BunnyWakeReceiver`（非导出）接收 `BOOT_COMPLETED`、`MY_PACKAGE_REPLACED`、`TIME_SET`、`TIMEZONE_CHANGED`、`SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED`；`:14` 声明 `SCHEDULE_EXACT_ALARM`。主清单 `:5,7-9,13,15` 有 `RECEIVE_BOOT_COMPLETED`、`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_SPECIAL_USE`、`POST_NOTIFICATIONS`、`WAKE_LOCK`、`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`（其中 `WAKE_LOCK` 由旧 DshService 使用；`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 由旧 RuntimePlugin 使用，Bunny 面板不走这条）。

### 3.4 Worker（`BunnyWakeWorker.kt`）

- `onStopped`：释放 latch/complete cancelled，并 `reader?.close(false)`（`:16-20`）。
- `doWork`（`:21-79`）：
  - `isStopped || !enabled` → success（`:23`）。
  - `inputData["run"]==false`（延时 Worker）：仅当 `due || orphan` 时 `pulse(app)?.result?.get(8, SECONDS)`，成功/失败返回 success/retry（`:24-30`）。**延迟 worker 只是向唯一 execution worker 发信号，不自己执行；REPLACE 替换期限不会取消正在执行的 worker。**
  - `run==true`：`owner=id.toString()`，`deadline=elapsedRealtime()+8 分钟`（`:31-32`）。
  - 重查 `!due && !orphan` → success（`:37-38`）；`started=BotRuntimeManager.beginWake(app,owner)`（`:39`）；`progress=BunnyWakeProgress()`（`:40`）。
  - 循环条件 `!isStopped && enabled && elapsedRealtime()<deadline`（`:41`）：
    - 若 `started && ownsWake(owner)`：用自己的 `BunnyNotifications(app,owner)`（`reader`，只在首次创建）调用 `poll(progress.clock(now))`；若 `progress.settled(snapshot, fresh(), due(app))` 成立 → `settled=true` 并 `return success`（`:42-51`）。即 Worker 自有 runtime 时需连续 4 次成功且非 due 才结算。
    - 否则（已有常驻 runtime 接管 / beginWake 失败）：`reader?.close(false)`；调用 `BunnyNotifications.wakeAndConfirm()`，若 ack future 在 25 秒内为 true 且 `fresh()` 则进入 `while(due)` 保留覆盖等待（每 2s 检查 fresh/deadline；fresh 失效或超 8 分钟 → retry）；若 phase 为 failed/stopped → retry（`:52-68`）。
    - 每次失败/未结算：若 phase failed → retry；等待 2s（`:69-70`）。
  - 超时/循环结束：enabled 时 retry，否则 success（`:72`）；异常 → retry（`:73`）。
  - finally：关闭 reader；`BotRuntimeManager.endWake(owner, settled)`（`:74-78`）。
- `orphan(c)`：`(running || recheck) && status["phase"] in {failed, stopped}`（`BunnyBackground.kt:34`）；recover worker 每 15 分钟 KEEP 检查一次，作为进程崩溃/未结算恢复网。

### 3.5 信号（`BunnyNoticeSignals.kt`）

- 仅服务存活时注册：`start()` 注册 `ActivityLifecycleCallbacks`，并尝试 `registerDefaultNetworkCallback`（`:35-37`）。
- 网络回调：只在 `NET_CAPABILITY_VALIDATED` 变化时 `signal(reconnect)`，其中 `reconnect = (validated==false && value)`；即 **由离线变在线** 向 poll 传 `clock=true`，由在线变离线传 `clock=false`；同一网络 onLost 置 false（`:18-33`）。
- 活动生命周期：只有 `MainActivity` 的 resume/pause 调 `signal(false)`；其他 Activity 忽略（`:38-43`）。
- `close()`：置 closed，注销两个回调（`:48-52`）。**不会从网络回调启动服务或注册永久监听。**
- 分类变更 `BunnyNoticePreferences.set` 写 `apply()` 后调 `BunnyNotifications.signal()`（`BunnyNoticePreferences.kt:13-17`）。

### 3.6 Flutter/插件接线（静态阅读）

- 后台面板 `BunnyBackgroundPanel` 通过 `MethodChannel('minimax/bot-settings')` 调 `bunnyBackground {op}`（`dsh-go/app/lib/bunny/bunny_background.dart:12,35,78,93,109`）；`BotSettingsPlugin` 仅在 Preview 包名处理该调用并委托 `BunnyBackground.settings`（`.../bot/BotSettingsPlugin.kt:28-33`）。
- 通知设置页通过 `MethodChannel('dsh/notify')` 调 `bunnyNoticeOptions`、`setBunnyNoticeOption`、`requestNotifications`（`lib/bunny/bunny_notifications.dart:47,73,76`）；`NotifyPlugin` 转发到 `BunnyNoticePreferences`/通知权限请求（`NotifyPlugin.kt:119-131`），`status` 读取 `ChatNotifier.status()`（`:142`）。
- `foregroundSchedule` 由 `NotifyPlugin.kt:244` 提供，用于前台时让 Flutter 页内消费 schedule 类通知；未消费则前台保留，转后台再展示（A09 验证）。
- 这些 Flutter 页面与插件 channel 的**真实运行**（Dart/Flutter 引擎）本轮无法执行，仅做源码核对与替身调用路径测试。

## 4. Node 调度与唤醒链路

源码：`dsh-go/runtime/minimax-bot-host/bunny-schedules.mjs`、`dsh-go/tooling/android-node-probe/bunny-wake-runtime.mjs`、`.../bunny-preview.mjs`。

1. **启动**：`schedules.start({externalClock:true, requestClock:delay=>wakes.request('clock', delay)})`（`bunny-preview.mjs:2439`）；`wakes.request('peer')`（`:2440`）。`externalClock` 启动时先 `requestClock?.(2500)` 再直接返回（`bunny-schedules.mjs:595-600`）。
2. **wakeRuntime**（`bunny-wake-runtime.mjs`）：
   - `request(kind, delay)` 用单调时钟记录最早 due 并 `arm()`（`:18-25`）；`arm()` 只设一个 timer 到期 `pulse()`（`:27-35`）。
   - `checkTime()` 比较 `clock()-monotonic()` 与上次 offset，偏差 <1000ms 忽略；≥1000ms 更新 offset，且仅当 `due.has('clock')` 时立即 `request('clock')`（`:10-16`）。相对延迟仍用单调时钟，不受墙钟跳变影响。
   - `pulse()`：到期的 handler 中，`kind!=='clock' && (busy() || 其他非 clock handler active)` 时推迟 500ms；**clock 不受 busy 阻塞**（`:37-51`）；handler 抛错 5s 后重试同 kind（`:47`）。
   - 支持 handlers 类别：`clock/peer/helpers/reports`（见 `bunny-preview.mjs:1022-1031,1159,1724` 等调用点）。
3. **Node 调度规则**（`bunny-schedules.mjs`）：
   - `tick` 只在 `disabled/status==='dispatching'/nextAtMs==null` 或非 manual 时 `nextAtMs > time` 跳过（`:492`）。恰好等于当前时间会执行（N01 验证）。
   - 离线宽限：`grace = followup ? 10 分钟 : 1 分钟`（`:495`）；非 manual 时 `(followup || kind==='task') && time-nextAtMs<grace && !online()` 跳过且不消费（`:496`）。恢复在线后可在宽限内派发；离线超过宽限则按 missed；普通 task 在线迟到 ≥1 分钟也记 missed（`:508-511`）；followup 重试用 `UPDATE ... WHERE id=? AND data=?` 原子 claim（`:518-524`）；过期（≥10 分钟或无 followup）记 missed（`:521-523`）。`reminder` 保存 `reminded` 并发 `notify({kind:'reminder', id:source, sessionId:job.id})`（`:526-530`）；task 派发失败/未知分别由既有测试覆盖 `scheduleFailed`/`scheduleUnknown`（`bunny-schedules.mjs:205,447`，`bunny-schedules.test.mjs:69,108,198,444`）。
   - `wakeState()`（`:548-563`）：active 为 dispatching；有 grace 的 job 产生 `networkAtMs=min(at)`；离线且 at<=now 时 due=at+grace，否则 due=at；返回 `{nextAtMs,networkAtMs,active}`（`:563`）。
   - tick 尾部（`:533-543`）：若有 nextAtMs 或 active，则 `remaining=nextAtMs-now`，`blocked=active || (networkAtMs!=null && networkAtMs<=time)`，`safety=blocked ? 10000 : 15 分钟`，`requestClock(remaining<=0 ? 10000 : min(remaining, safety))`。即临近/已过期或被阻塞时最多 10s 兜底，远期最多 15 分钟安全检查。
   - `nextDaily(after, timezone, hour, minutes)`（`:18`）处理每 job 自身时区与 DST 缺口/重叠（N03 验证）。
4. **/notifications 端点**（`bunny-preview.mjs:2144-2169`）：
   - `pending` 合并 task 的 pending requests（只取 status pending 且未过 expiresAtMs）与 `mainQuestions` 中仍为 pending 的 ask/permission；仅当 `typeof body.online === 'boolean'` 时才带 `expiresAtMs`（`:2146-2158`）。
   - 若 `online` 为 boolean：`wakes.checkTime()`；`restored = !networkReady && body.online`；更新 `networkReady`；若 `restored || body.wake===true` 则 `wakes.request('clock')`（`:2159-2164`）。
   - 若 `online` 不是 boolean：直接返回 `{events:[...notices.values()], pending}`，无 wake（`:2165`）。
   - 否则：`wake=schedules.wakeState()`；`wake.active ||= current || saving || pendingTaskWrites || deferredNotices.size || await tasks.hasWakeWork()`（`:2166-2168`）；返回 `{events, pending, wake}`（`:2169`）。
   - 通知队列（`:1473-1485`）：SQLite 表 `bunny_notice_queue(id PRIMARY KEY, kind, sessionId, created)`；**仅启动时** `DELETE ... WHERE created < now-86400000`（`:1475`）；内存 Map 从表加载（`:1476`）；`notice(event)` 用 `INSERT OR IGNORE`（`:1482`），Map 超过 256 淘汰最旧（`:1484`）；**没有投递确认/删除 API**，因此每次 `/notifications` 都返回 Map 中的全部 events，直到 24h 启动清理或 256 上限淘汰。Android 侧以 `bunny_delivery_v1.seen` 去重（A08/A14）；A15 揭示该去重是唯一屏障。
   - 另：`deferredNotices` 有 15 秒静默窗（`bunny-preview.mjs:1486-1495`），`wake.active` 也包含它；本轮未对 preview 整个实例做集成测试（见 06）。

## 5. 本轮能证明与不能证明的边界

- **能证明（宿主，未改源码 + 最小系统桩）**：上述纯逻辑、HTTP 客户端对回环合成服务的真实请求/响应处理、OkHttp 超时/重定向/超限、主 Looper 通过同步 Handler 替身的顺序性、SharedPreferences 模拟延迟落盘、WorkManager/AlarmManager 调用参数与调用次数、Receiver/Worker 代码分支、Node 真实 schedules/wakeRuntime 的状态机与真实 timer。
- **不能证明（必须真机/完整环境）**：Android 系统服务实际调度（AlarmManager 精确/非精确与 Doze、WorkManager 约束/加速配额/重启恢复、FGS 系统启动限制与 specialUse 审核行为、系统杀进程/强停/重启广播、锁屏/解锁 Keyguard 与 USER_PRESENT 重发、NotificationManager 渠道/权限/分组/声音/锁屏可见性、真实 `ChatNotifier` 的 tag/id 更新与 `setOnlyAlertOnce` 表现、PowerManager 实际耗电与唤醒、Flutter 页面与 channel 真实执行、Preview 完整 Node 端点 + SQLite 原生环境、真实模型/账号/网络）。这些在 06 中逐项列为 UNTESTED/BLOCKED，**不计为通过**。
