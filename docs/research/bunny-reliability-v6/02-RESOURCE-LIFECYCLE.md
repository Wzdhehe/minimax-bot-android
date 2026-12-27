# 02 · 全项目资源生命周期审计（Stage 1）

- 证据等级：Node 侧 `EXECUTED_MOBILE`（`tests/s1-resource-lifecycle.test.mjs` 10/10，`logs/s1.log`）；Flutter / Kotlin / Java / APK 为 `STATIC_CONFIRMED`（沙箱无工具链，按规定不重写、不冒充运行）；真机行为 `UNKNOWN`。
- 机器可读清单：`resource-inventory.json`（按资源类逐条列出创建点、拥有者、释放点、恢复行为、风险、验证用例）。
- 范围：`dsh-go/runtime/minimax-bot-host`、`dsh-go/tooling/android-node-probe`、`dsh-go/runtime/bunny-ubuntu`、`dsh-go/app/lib/bunny`、`dsh-go/app/android/app/src/main/kotlin`。测试/夹具文件的创建点不计入产品创建点（下文明确标注“生产”）。

## 1. 所有权模型（结论先行）

1. **Node 运行时以工厂函数为单位持有资源**：每个 store/controller/运行时在 `create*` 时创建定时器/AbortController/预编译语句，并提供 `close()` 或 `start()/close()` 对。没有模块级可写全局单例；`runtimeDiagnostics`、`dispatchReceipts` 等内存环由调用方持有。
2. **定时器一律 `unref()`**：生产代码中所有会持续存在的 timer（`bunny-schedules` 10 s 轮询、`bunny-task-reports` 2 s 唤醒、`bunny-chief-wake` 2 s、`bunny-maintenance` 空闲维护、`bunny-preview` 15 s 通知释放、staging 10 min 过期）都调用 `.unref?.()` 或等价写法，且 close/取消路径 `clearTimeout/clearInterval`。Stage 1 用 `process.getActiveResourcesInfo()` 断言创建后 `Timeout` 计数为 0（unref 不阻止退出），close 后计数回到 0。
3. **取消路径优先于清理路径**：流式模型/工具/调度均以 `AbortController` 贯穿；超时通过 `setTimeout + abort` 实现，并在 `finally` 中 `clearTimeout` 与 `removeEventListener('abort', …)`。Stage 1 与 Stage 4 分别验证空闲超时、诊断丢弃、协议取消。
4. **持久状态用“先认领再执行”避免重放**：权限认领（`preview_permission_requests`）、报告唤醒（`bunny_report_replies` 主键 INSERT OR IGNORE）、定时任务（`dispatching` → 重启变 `unknown` 并禁用）都以数据库行作为一次性闸门；进程崩溃后只做“标记为不确认/需复核”，不自动重放。
5. **Flutter 页面的控制器/定时器/订阅均在 `dispose()` 成对释放**（逐文件核对，见 §3）；但**无 Flutter 工具链无法动态验证**，只能列静态锚点并标注 `STATIC_CONFIRMED`。
6. **Android 侧资源集中在 Service/Executor/WakeLock/WorkManager/通知**，生命周期方法 `onDestroy` 均做了释放（静态）；真机与构建为 `BLOCKED`/`UNKNOWN`。
7. **Ubuntu 引擎**：主进程持有租约（`TaskBroker` 的 watchdog 定时线程 + 租约过期/取消 → `retire`）；Node 侧 `createUbuntuSessions` 在取消/丢租约/传输超时时调用 `release`；`inputs/staging` 用 32 槽 / 64 MiB 上限 + 10 分钟 unref 过期。

## 2. Node 侧创建点清单（生产代码）

### 2.1 定时器（`setTimeout` / `setInterval` / `setImmediate`）

**host（`dsh-go/runtime/minimax-bot-host`）生产 14 处：**

| 位置 | 用途 | 释放 | 证据 |
|---|---|---|---|
| `bunny-schedules.mjs:399` | 定时任务派发超时（timeoutMs），到点置 `unknown`/禁用并 `abort()` | `finally` 清定时器（`submit` 返回路径） | 静态 + S4-20 |
| `bunny-schedules.mjs:581` | `start()` 的 10 s `setInterval` 轮询 | `timer.unref()`；`close()` → `clearInterval` + abort 进行中派发 + `Promise.allSettled` | S1-02/03 |
| `bunny-task-reports.mjs:525` | 报告唤醒 2 s 延迟 `setTimeout` | `unref()`；`close()` abort + 清 timer；单飞 `running/timer` | S1-04 |
| `bunny-maintenance.mjs:177` | 空闲维护（sweep/review/prioritize）延迟定时器 | `unref()`；新 `touch` 先 `clearTimeout`；`touch(idle)` 取消活动 | 静态 |
| `bunny-chief-wake.mjs:70` | Queue 唤醒 2 s 延迟 | `unref()`；`close()` 清 timer 并 abort | 静态（S5 existing chief-v2） |
| `bunny-context-compaction.mjs:611` | 摘要请求超时 abort | `unref()`；`finally` 清理（runCompaction） | 静态 + S4-18 |
| `bunny-code-executor.mjs:457` | 受限 JS/PTC 工具执行墙钟超时 | 执行结束路径清 timer / resolve race | 静态 + S5 |
| `bunny-child-sessions.mjs:87` | 子会话输出长轮询 wait | 单次等待，finally 清理 listener/timer | 静态 |
| `bunny-background-turns.mjs:124` | 后台任务 read 的 wait_ms 等待（≤30 s） | `finally` 清 timer + 移除 abort 监听 | 静态 |
| `provider-broker.mjs:32` | 供应商可用性探测 15 s 超时 | `finally` `clearTimeout` + abort | 静态 |
| `native-probe-client.mjs:24` | 原生模型 FD 请求超时 | `finally` `clearTimeout` + 移除 `abort` 监听 | 静态 |
| `model-sdk-fetch.mjs:35` | fetch 适配层超时 | `finish()` 清 timer 并移除监听 | 静态 |
| `model-fd-client.mjs:42` | FD socket 读取截止时间 | `finally` 清 timer、移除监听、关 socket | 静态 |
| `model-broker.mjs:269` | 本地 broker SSE 请求超时 | 响应结束/关闭清 deadline（`finished` 守卫） | 静态 |

**probe（`dsh-go/tooling/android-node-probe`）生产 6 处：**

| 位置 | 用途 | 释放 | 证据 |
|---|---|---|---|
| `bunny-wake-runtime.mjs:18` | wake 延迟定时器 | `unref()`；`close()` 清 timer 并置 closed，后续 `pulse()` 不触发 | S1-01 |
| `bunny-ubuntu-inputs.mjs:17` | 上传暂存槽 10 min 过期 | `unref()`；`discard`/覆盖 `clearTimeout`；单任务 `drop` | S1-09 |
| `bunny-ubuntu-inputs.mjs:135` | 上传 admission 轮询等待（有 deadline、`finally` 从队列移除） | `finally queue.splice` | 静态 |
| `bunny-stream-v3.mjs:70` | 流空闲超时（idle）→ abort `bunny_model_timeout` | 结束时清理，无遗留 Timeout | S1-05/06 |
| `bunny-preview.mjs:1573` | 报告通知 15 s 延迟释放 | `timer.unref()`；`deferredNotices` 按 event id 保存，释放时清除 | 静态 |
| `bunny-chief-wake.mjs`（probe 目录同名模块）`:70` | 唤醒批处理 2 s 延迟 | `unref()`；close 清理 | 静态 |

**Android 桥接脚本（`tooling/android-node-probe/src/main/js/node-fd-probe.cjs`）** 3 处：`:64`（消费测试 100 ms abort）、`:242`（45 s bot FD 传输超时，`finally clearTimeout`）、`:255`（等待原生取消 10 s deadline，`finally clearTimeout`）——均为启动探针，非长期运行路径。
**`runtime/bunny-ubuntu`** 的 JS（`tools.mjs`）不创建定时器；超时由宿主 `TaskBroker` 的 watchdog 与 Node 调用方传入的 timeoutMs 控制。

### 2.2 AbortController / AbortSignal 监听（取消可达性）

- 生产创建点（grep `new AbortController` / `AbortSignal.timeout`）：host 55 个文件命中、probe 26 个、ubuntu 5 个（含测试与生产；生产代表点如下）。
- 关键链：`streamSafely`（`bunny-stream-v3.mjs`）→ `onEvent`/`discardAttempt`；`native-probe-client.mjs:22-27` 把调用方 `signal` 的 abort 监听在 `finally` 移除；`model-sdk-fetch.mjs:30-44` 在 `finish()` 移除；`model-fd-client.mjs:41-43` 关 socket 并移除；`bunny-schedules.mjs:398-410` `submit` 的 controller 与 deadline 互斥；`bunny-context-compaction.mjs` 的 `state.controller` + summary timer；`bunny-code-executor.mjs:446-462` 父 signal + 内部 controller 监听（`finally` 撤销）。
- 验证：S1-05（首事件前/半途断流、额度不重试、abort 前置 → `broker_cancelled`，结束后 Timeout 计数 0）、S1-06（空闲超时 <1.5 s 内失败，无 timer 残留）、S1-07（能力探测期间被 block 后结果丢弃）；S4-06/12/14/22/28 覆盖取消路径。

### 2.3 子进程 / Worker / 线程

- 生产命中 16 个文件（host）/13（probe）/4（ubuntu）。主要归属：
  - `bunny-code-executor.mjs`：受限 JS 执行（PTC）与墙钟超时；不在测试中启动真实子进程（`run_code` 的进程内解释器）。
  - `bot-runtime-start.mjs`（`runtime/minimax-bot-host`）：启动 bot FD ingress/transport，失败路径 `ingress.close()`、`transport.close()`、`runtime.close()`（`:52,61-63`）。
  - `bunny-runtime-diagnostics` / native probe 桥接：FD 通过 `bot-fd-transport` 传递并关闭。
  - 真实子进程只出现在 Stage 4 崩溃夹具（`fixtures/s4-compaction-child.mjs`、`fixtures/s4-schedule-child.mjs`，由测试 `spawn` 并 `SIGKILL`，测试进程等待 `exit`，不遗留）。
  - 静态已知风险：真实设备上 `runtime-installer` / `bunny-ubuntu` Guest 是独立进程（Java/Kotlin），由系统 Service/引擎管理，非 Node 子进程。

### 2.4 SQLite 连接 / 预编译语句 / 文件句柄

- 生产：host 21 文件、probe 31 文件命中 `new DatabaseSync`/`openDb` 等。运行时由入口在 `dataDir` 打开 `state.db`/`bunny.db`（`bunny-preview.mjs:1762-1769` 绑定 `open('state.db')`、`open('bunny.db')`；`main.rawDb` 供各 store 共享）。
- 预编译语句在 store 工厂内创建、随连接关闭释放（`bunny-permissions.mjs:74-100`、`bunny-task-reports.mjs:514-519`、`bunny-schedules.mjs` 等）；测试中每个临时库在用例结束时 `db.close()`。
- Stage 2 全规模基准中 `fds` 恒为 23（100 → 100000）、`activeResources=0`；Soak 轨道 A/C 每 30 s 采样 `fds` 稳定（详见 `04-MEMORY-LEAK.md`）。
- WAL：产品默认 `journal_mode=WAL, synchronous=NORMAL`（`helpers/sqlite.mjs` 反映产品设置，未改语义）；Soak 每 30 s `PRAGMA wal_checkpoint(PASSIVE)`、结束时 `TRUNCATE`，避免 WAL 随长跑无限增长；基准里构建后 WAL 约等于主库大小（一次 checkpoint 归零）。

### 2.5 内存容器（环 / 缓存 / 队列）

| 容器 | 上界 | 释放 | 证据 |
|---|---|---|---|
| `runtimeDiagnostics` 事件/失败/采样环 | `events ≤ 96`、`failures ≤ 24`、`samples ≤ 32`（硬编码） | 影随淘汰；`snapshot()` 返回拷贝，事件继续写入不影响旧快照 | S1-10（200 轮后断言 ≤96/24/32 且旧快照不变） |
| `createBunnyTaskEventStore` 每会话事件 | 由 session 轮转与产品上限约束；Soak 用 16 个 session 轮转写入，db 文件增长线性（每轮约 400–500 B） | 随会话删除/清理释放；不缓存全量历史 | S2 基准、Soak |
| `bunny-notes` 12 条/scope | 12 条硬上限（memory 与 ledger 分开计数） | `delete` 写墓碑 + 指纹；`toggle` 清空审核队列 | S5-07/08 |
| `bunny-briefs` 每 space 简报 | 7 段/15000 总长/段 ≤4000；生成段 3100 摘录预算 | 手改冻结、CAS 修订 | S5-03/04 |
| `bunny-preview` `deferredNotices` / `mainQuestions` | 每次通知/回执一条，定时释放或回答后移除 | 15 s 定时器或 `releaseNotice`；重启从未答消息重建 | 静态（`bunny-preview.mjs:1560-1578`） |
| `bunny-dispatch-receipts` | 有界窗口（claims 去重，`finish` 仅在出现派发声明时记录） | 随回合结束 | S5-13 |
| `model-broker` `active` 集合 | 每请求 1 个 controller，结束/关闭移除 | 响应 close/超时 | 静态（`model-broker.mjs:268-275`） |
| `ubuntu staging` 槽 | 32 槽 / 64 MiB；单块 384 KiB | discard / 10 min 过期 / 交付后清理 | S1-09、S4-15 |
| `chief meter` 统计行 | fixed rows（helpers/tokens/compaction） | 随 workbench 持久化 | S5-10 |

### 2.6 网络 / Socket / HTTP 边界

- `bunny-preview.mjs:2224` 创建本地 HTTP server（Preview 运行时 API），`close` 时随运行时关闭（静态）。
- `model-mcp-catalog`/`bunny-browser`/`bunny-runtime` 通过宿主注入的 `fetch`/桥接对象访问；测试中用本地替身（无真实网络）。
- `model-fd-client.mjs` 使用 Unix socket / FD 读流，字节计数队列（`QUEUE_BYTES`）避免 Buffer 计数导致的高水位膨胀，`finally` 关 socket 与清 timer。
- `bunny-task-reports` 的摘要调用用 `AbortSignal.any([abort.signal, AbortSignal.timeout(45000)])`，且限速 3 次/分钟（`starts` 窗口）。

## 3. Flutter（`dsh-go/app/lib/bunny/*.dart`，STATIC_CONFIRMED）

- 页面控制器全部成对 dispose（代表锚点）：
  - `bunny_home.dart`：`draft:356`、`_draftFocus:357`、`scroll:358`、`_noticeTaps:415`；`dispose:628-652` 依次取消 `_noticeTaps`、`pollTimer`、`_taskInboxTimer`，移除 observer（`631`），`scroll.dispose:637`、`_draftFocus:647`、`draft:648`、`_showJumpToBottom:650`、`_widgetDraft:651`。
  - `bunny_task_detail.dart`：`_scroll:67`、`_pollTimer:108`；`dispose:196-204` 移除观察者并清 `_timeline`/`_scroll`/`_showBottom`；`_pollTimer?.cancel` 见 123/132/199/417/543。
  - `bunny_motion.dart`：`AnimationController:83` + `Timer.periodic(1320ms):99`，`dispose:104-108` 停 timer、removeObserver、`_motion.dispose`。
  - `bunny_schedules.dart`：12 s 轮询 `Timer.periodic:120`，按生命周期 `_syncTimer`（114）启停，`cancel:116`，`dispose:124-127`；编辑弹窗 3 个 `TextEditingController`（546/547/600）在 624-628 释放。
  - `bunny_ask_card.dart`：1 s 倒计时 `Timer.periodic:165`，`cancel:161/172/175`，`dispose:182-187`。
  - `bunny_mmx.dart`：15 s 计时 `114`，`cancel:109/122/129`，`dispose:120-124` 释放 `voice` 控制器。
  - `bunny_task_detail.dart`、`bunny_home.dart`、`bunny_task_controls.dart`、`bunny_mmx.dart`、`bunny_task_sidebar.dart` 等 30 个文件含 `dispose`；`bunny_task_detail` 的 timeline（`bunny_timeline.dart`，13 处 Map）在 `dispose` 中释放。
- `WidgetsBindingObserver`：11 个文件注册 `addObserver` 并在 `dispose` 中 `removeObserver`（`bunny_home.dart:575→631`、`bunny_task_detail.dart:180→200`、`bunny_motion.dart:77→105`、`bunny_schedules.dart:98→125`、`bunny_browser.dart:508→513`、`bunny_mmx.dart:91→121`、`bunny_notifications.dart:26→32`、`bunny_background.dart:18→24` 等）。
- `addPostFrameCallback` 11 个文件（如 `bunny_home.dart:434/583/864/895/899/901/1488/3658`）用于滚动锚定与布局后修正；回调内不持有跨页面强引用（静态未发现递归自调度）。
- **未发现**：无界 `Map` 缓存（`bunny_timeline.dart` 的按需行表有界）、未取消的周期定时器（页面级 timer 全部在 dispose 取消）、未成对 remove 的 observer。**注意**：这是静态结论，动态验证被 `BLOCKED`；V6 滚动指标见 `10-V6-SCROLLING.md`（引用既有 QA 报告，标注非本轮执行）。

## 4. Android / Kotlin（STATIC_CONFIRMED）

| 资源类 | 创建点 | 释放点 | 备注 |
|---|---|---|---|
| 前台服务 | `BotRuntimeService.kt:17,22-31,67-72`；`PetOverlayService.kt:24-38`；`DshService.kt:23,33,118-120` | `BotRuntimeService.onDestroy:75` 关闭 notices、移除 observer、stop manager；`PetOverlayService.onDestroy:49-51`；`DshService.onDestroy:101-113`；`stopForeground/stopSelf` 见 67-84 | 使用 `SPECIAL_USE` FGS 类型（API34+） |
| WakeLock | `DshService.kt:154-161` `PARTIAL_WAKE_LOCK` acquire | `onDestroy:111` `if (it.isHeld) release()` | `wakeLock` 仅服务字段，无静态泄漏 |
| 线程池 | `IsolatedBotService.kt:37` 单线程 executor（独立进程）；`BotRuntimeExecution.kt:269-271` starter/cleaners/deadlines 三个 executor；`BunnyNotifications.kt:22` scheduled executor | `BunnyNotifications.kt:129` `shutdownNow`；`IsolatedBotService` 进程退出即回收；`TaskBroker.close:234` watchdog.shutdownNow | 静态未见 shutdown 缺失的异常路径；`BotRuntimeExecution` 的 executor 生命周期随 Service 进程 |
| WorkManager / Alarm | `BunnyBackground.kt:27-28` alarm PendingIntent；`:44-52` 15 min 唯一周期 `BunnyWakeWorker`；`:65-98` 一次性 unique work | `enqueueUniquePeriodicWork(KEEP)` 单实例；`cancel` 路径未逐条核对（静态） | 真机行为 UNKNOWN |
| BroadcastReceiver | `BunnyBackground.kt:125`；`ChatNotifier.kt:168`（动态注册，`412` unlockReceiver）；`PhoneA11yService.kt:51` | `PhoneA11yService.kt:102-128` `unregisterReceiver`（`receiverRegistered` 守卫）；`ChatNotifier` 注册处需真机确认 | 静态 |
| 通知通道 | `BotRuntimeService.kt:27-28`；`ChatNotifier.kt:227-240`（旧通道删除后建新） | 通道常驻系统 | 无累积（固定 ID） |
| Accessibility / 悬浮窗 | `PhoneA11yService.kt:30`；`PetOverlayService.kt`；`pet/PetOverlay.kt`（27 处命中） | `PhoneA11yService.onDestroy:102-105`；`PetOverlayService.onDestroy` | 权限由系统管理 |
| 隔离进程 | `IsolatedBotService.kt:33,37,44,63-70,140`（非主 UID 才服务；离开时 `killProcess`/`stopSelf`）；`AgentIsolationService.kt:17,25-32` | `retire()`/`reset()` | 仅静态 |
| WebView / 文件桥 | `web/WebFilesPlugin.kt`（7 处命中）、`web/WebFilePolicy.kt`；`isolation/BunnyLocalFileHost.kt`（7） | 随插件/页面释放（静态未逐行核对） | 真机 UNKNOWN |

## 5. Ubuntu（Java/Kotlin 引擎 + Node 适配层）

- **主进程租约** `TaskBroker.java:16,38-39`（`ubuntu-lease` daemon 线程的 `ScheduledThreadPoolExecutor` watchdog；`allowCoreThreadTimeOut(true):109`）；`release():223` → `retire(active,"cancelled")`；`close():234` → `closed=true; release(); watchdog.shutdownNow()`；临时文件清理 `115/164/229`（只删 64 位十六进制与 `unpack-*.part` 命名的自有文件）。
- **Guest 引擎** `IsolatedEngine.java:13,38,43`：按 UUID 启动/绑定隔离服务，`InterruptedException` 恢复中断位；`UbuntuHost.java:16,41,82-93,113` 同步 open/shutdown，`release` 释放 broker；`WorkerClient.java:13-14` 进程持有 cache 可替换。
- **Node 适配** `bunny-ubuntu-runtime.mjs`：`createUbuntuSessions:80`（`opening/handles/choices` Map + `admission()` + `staging()`）；`release:113-118` abort opening、`state.release()` 释放租约；`plan:149-181` 在失败/取消/未启动时 release；`execute:219-251` 在 `workspace_lost/guest_exit/timeout/cancelled/transfer_timeout` 时 release 并标记清理；结果 JSON 带 `untrusted:true`。
- **输入暂存** `bunny-ubuntu-inputs.mjs:8-40`：32 槽 / 64 MiB / 单块 384 KiB / 10 min unref 过期；`discard` 立即 clear+delete；`admission` 队列 `finally` 移除。
- **验证**：S1-09（staging 上限、discard 后 `input_budget`、timer 归零）；S4-13/14/15（启动失败重试、执行中断/取消/超时释放租约、临时盘不足可复用且 timer unref）；既有 `runtime/bunny-ubuntu/test/tools.test.mjs` 6/6。

## 6. 风险与残余缺口

| 项 | 级别 | 说明 | 建议 | 证据 |
|---|---|---|---|---|
| `bunny-briefs.mjs` 带 scope 的普通 `read` 推进修订号 | P3（已确认，DEF-V6-001） | 追踪状态与内容版本耦合：`read()` 补齐 6 分栏追踪键时 `store()` 使 rev+1；`write` 先 `read` 再比较 revision | 见 `13-DEFECTS.md`：`read()` 仅在状态实际变化时 store；`write` 先 `read(id,false)`；一次写全 6 分栏状态 | S5-14，100% 复现 |
| Flutter 定时器/订阅动态验证 | 中（流程风险） | 静态看全部成对 dispose，但无法运行 Flutter 测试 | 真机/CI 上跑 `flutter test` 与 DevTools 滚动/内存观测（`15-DEVICE-ACCEPTANCE.md`） | BLOCKED |
| Android Service/WorkManager 真机行为 | 中 | 仅静态：WorkManager 周期任务、FGS 类型限制、通知通道、Doze 下唤醒 | 按手动清单在 API 29–35 真机验证 | UNKNOWN |
| `BunnyNotifications` / `ChatNotifier` 动态广播接收器 | 低 | 静态已核对 `registerReceiver` 28 处 / `unregisterReceiver` 9 处（`dsh-go/app/android/app/src/main/kotlin`）：`ChatNotifier.kt:167-176` 用 `@Volatile unlockReceiver`（`:412`）守卫，每个进程只注册一次、不注销（应用级生命周期）；`NativeMediaProbe.kt:34` 的 receiver 由 `NativeMediaPlugin.kt:78` 跨文件注销；`PetOverlay.kt:202`（`start` 内一次，`:206` 调试探针另一次）与 `PetOverlayProbe.kt:94` 均为进程级单次注册；其余 `LauncherIconProbe/PictureShortcutPlugin/NotificationGate/PhoneControl/A11yProbe/PhoneA11yService/ApkInstaller` 均成对注册/注销。未见界面重建反复注册的证据；无法编译/运行 | 真机泄漏检查（Dumpsys/LeakCanary）；静态已补 | STATIC_CONFIRMED |
| `bunny-preview` `mainQuestions` Set | 低 | 启动时从待答主聊消息重建（`bunny-preview.mjs:1559-1561`），`hydrate` 过程中 `:849` 加入；`/notifications` 的 `locate` 分支 `:2009-2011` 惰性删除已非 `pending` 的 id。若客户端长期不调用 `locate`，已答卡片 id（短字符串）会滞留；量级为历史主聊待答卡片数，无每轮增长路径 | 真机长跑后观察；可选在回答时同步 `delete` | STATIC_CONFIRMED |
| Ubuntu Guest 镜像/QEMU 资源 | 中 | Java 引擎（`Boot/Guest/Cache/JobDirectory`）未运行；静态未见泄漏 | 真机实测启动/退出/取消/磁盘增长 | BLOCKED |

**Stage 1 验收对照**：每类资源均列出创建点（生产代码全部命中行号；测试夹具不计），并给出正常/异常/取消释放点、恢复行为、风险与验证用例。`tests/s1-resource-lifecycle.test.mjs` 10/10 通过（`logs/s1.log`）。
