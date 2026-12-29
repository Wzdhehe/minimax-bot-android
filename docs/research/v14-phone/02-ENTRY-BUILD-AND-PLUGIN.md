# 02 · 入口、构建重写与插件缓存

## 1. 两条运行路径与 ARM64 Bunny Preview 实际入口

| 层 | 旧 DSH 路径 | Bunny Preview 路径（ARM64 Release 关注对象） |
|---|---|---|
| Dart 入口 | `main.dart:38` `BUNNY_PREVIEW=false` → `BotEntry()` | `main.dart:38` `BUNNY_PREVIEW=true` → `BunnyHome()`；`app.dart:42` 同源编译期常量 |
| Flutter Home | `HomeShell`（`home_shell.dart:291` 挂 `PhoneStopWatcher`，常驻 phone 监听） | `BunnyHome`（`lib/bunny/bunny_home.dart`）；**不引用** `phoneProvider`/`PhoneStopWatcher`/`PhoneControlScreen`，只引入 `bunny_phone.dart` 走 `minimax/bot-settings` |
| Android 引擎插件 | `MainActivity.provideFlutterEngine()`（`MainActivity.kt:41`）统一注册全部插件 | **同一个** `provideFlutterEngine()`；`MainActivity.kt:50` 无条件 `engine.plugins.add(PhonePlugin())` |
| 手机控制原生 | `PhonePlugin` → `PhoneControl.get()` → 旧 `PhoneA11yService`（已无声明/权限，死路径） | 同样会走 `PhonePlugin` → `PhoneControl.get()`（**额外启动 2 s ticker**）；真正的 Bunny Phone Use 是 `BunnyPhoneHost` + `BunnyPhoneService`（默认 `enabled=false`，按用户安装/开启才启用） |
| 手机状态监听 | `PhoneStopWatcher`、`PhoneTurnEndController`、`phoneProvider` 等订阅 `dsh/phone/events` → sink≥1 | `BunnyHome` 不引用上述 provider → 默认 sink=0；Bunny 状态通过 `minimax/bot-settings` 的 `phoneState` 拉取（`bunny_phone.dart`），**不经过** `dsh/phone/events` |

**结论**：`PhonePlugin` 在 ARM64 Bunny Preview 的最终入口**确实被无条件注册**（`MainActivity.kt:50`，`provideFlutterEngine` 内无 Preview/开关判断、无 Preview 令牌；扫描 `entryGate.addGated=false, getGated=false`）。`PhonePlugin.onAttachedToEngine`（`PhonePlugin.kt:39-47`）无条件 `PhoneControl.get(appContext)`（`:41`）、`control.background.restoreKeptChannel()`（`:44`）、注册 `dsh/phone` 与 `dsh/phone/events`（`:45-46`）；`PhoneControl.get` 是进程单例（`PhoneControl.kt:644-648`），其构造函数 `init` 立即启动 ticker（`PhoneControl.kt:141-152`）。`restoreKeptChannel()` 在开关关闭时第一行 `if (!PhoneControl.switchedOn(app) ... ) return null`（`BackgroundControl.kt:456-457`），只读 1 次 SharedPreferences，不会起恢复线程。

**第二个旧路径构造点**：旧 DSH 引擎的 `RuntimeController` 在 `prepareLaunch/onEngineStopped/launched/onEngineReady` 直接 `PhoneControl.get(app)`（`RuntimeController.kt:314,343,355,363,740,752`），`DshService` 通知“停止”动作也 `PhoneControl.get(this)`（`DshService.kt:77`）。BunnyHome 默认不启动该旧引擎路径，这些调用在 Preview 默认流中不触发，但说明旧 DSH 侧 `PhoneControl` 同样不依赖开关就会构造。

## 2. PhonePlugin 生命周期（`PhonePlugin.kt`）

| 位置 | 行为 | 关闭状态下的影响 |
|---|---|---|
| `:39-47` onAttachedToEngine | `PhoneControl.get(appContext)`、`attached=true`、`control.background.restoreKeptChannel()`、注册两个 Channel | 构造 `PhoneControl` → 启动 ticker；其余仅注册通道 |
| `:49-57` onDetachedFromEngine | `attached=false`、`cancelUnwantedPending()`、`prompts.detachOwner`、移除 `MethodChannel` handler、`events.setStreamHandler(null)`、`removeSink` | **不停止/不释放 `PhoneControl.ticker`**，无单例清理；扫描 `tickerStoppedOnDetach=false` |
| `:245-250` onListen | `sink?.let { control.removeSink(it) }`；创建 sink；`control.addSink(s)` | 只有 Dart 订阅 `dsh/phone/events` 才会加 sink（旧 DSH 路径；Bunny 默认无） |
| `:252-255` onCancel | `removeSink(sink)`、`sink=null` | 仅移除监听，不停止 ticker（`removeSinkNoPush=true`，不触发状态推送） |
| `:33-34` 线程池 | `dsh-phone-plugin`、`dsh-phone-control` 各 1 个单线程 executor（daemon） | 线程在首次提交任务时才创建；关闭状态/无调用时不创建，但字段对象随插件存在（`PhonePlugin` 本身随引擎常驻） |
| 方法通道 | `dsh/phone` 的 `status` 等方法会直接调用 `control.status()`（`PhonePlugin.kt` 方法处理器） | 只有旧 DSH UI/`phoneProvider` 或 `PhoneStopWatcher` 等会调用；Bunny 默认不调用 |

## 3. PhoneControl 初始化与 tick 生命周期（`PhoneControl.kt`）

```
init (141) {
  PhoneRegistry.notificationGate/promptGate/controlListener/unlocks = ...
  background.onStatusChanged = { emitStatus() }
  AppVisibility.register(app)                 // ActivityLifecycleCallbacks，仅内存计数
  tasks.addListener { onTask(it) }
  ticker.scheduleWithFixedDelay({ tick() }, 2, 2, TimeUnit.SECONDS)   // 149: 无条件周期
  ticker.execute(::keep)                                              // 151: 启动即跑一次 A11yKeeper.check
}
```

| 位置 | 行为 | 关闭时是否仍执行 |
|---|---|---|
| `:48` | `ticker = Executors.newSingleThreadScheduledExecutor { Thread(r, "dsh-phone-status").apply { isDaemon = true } }` | 构造即建线程（`scheduleWithFixedDelay` 提交任务触发）；**进程生命周期内不退出** |
| `:149` | 2 s 固定延迟周期任务（首次延迟 2 s） | 是；无 Preview/开关/权限守卫（`scheduleGuard.guarded=false`） |
| `:151` | `ticker.execute(::keep)` 一次性 `A11yKeeper.check` | 是（默认关闭时 `switchedOn=false` → 1 次 SharedPreferences 读，随后提前返回，不读写 Settings） |
| `:159-166` `setEnabled(false)` | 写 prefs=false；`tasks.stop("手机操控已关闭")`；`stopBridge()`；`emitStatus()` | **不停止 ticker**（无 `ticker.shutdown*`） |
| `:159-166` `setEnabled(true)` | 写 prefs=true；`tasks.clearStop()`；`ticker.execute(::keep)`；`emitStatus()` | 不重新调度也不重启 ticker（基线 ticker 一直活着） |
| `:254-257` `onEngineReady` | 一次 `ticker.schedule({ checkReached() }, 5, TimeUnit.SECONDS)` | 仅旧 DSH 引擎就绪时调用；一次性 |
| `:277-283` `onEngineStopped` | `tasks.invalidateOwners(); stopBridge(); core.worker.retire(); tasks.endTask(); emitStatus()` | **不停止 ticker** |
| `:508-511` `addSink` | `sinks += sink`；`ticker.execute { pushIfChanged(force = true) }` | 加监听立即强制一次状态计算+推送（即使关闭） |
| `:513-515` `removeSink` | `sinks -= sink` | 不触发状态；不停止 ticker |
| `:518-520` `emitStatus` | 若 `sinks.isEmpty()` 直接返回；否则 `ticker.execute { pushIfChanged(false) }` | 无监听时零成本 |
| `:523-534` `pushIfChanged` | `if (sinks.isEmpty()) return`；`status()`；`if (!force && s == lastStatus) return`；`lastStatus = s`；`main.post { sinks.forEach ... }` | sink=0：仅一次空判断；sink≥1：**每 2 秒完整计算 `status()`**；map 未变则不 post |
| `:536-544` `tick` | `tasks.expireIdle()`；`A11yKeeper.check(app)`；`pushIfChanged(force = false)` | 是；异常被吞掉 |
| 全文件 | 无任何 `ticker.shutdown/shutdownNow`；`ticker` 永远不会被释放 | — |

**单例与重启**：`PhoneControl.get` 双重检查单例（`PhoneControl.kt:644-648`），`switchedOn(context)` 直接读 `dsh_phone` SharedPreferences 的 `enabled`（`:653-655`）。进程重启才会重建 `PhoneControl` 与新 ticker 线程；同一进程内引擎重复 attach/detach 不会叠加线程，但也不会释放。

## 4. 构建重写（ARM64 Preview）

| 项 | 值 | 位置 |
|---|---|---|
| Preview 判定 | `dart-defines` 仅允许 `BUNNY_PREVIEW=true/false`；`val bunnyPreview = bunnyDefines.singleOrNull() == "BUNNY_PREVIEW=true"` | `build.gradle.kts:21-28` |
| 产物目录 | `mobileProducts = .../build/bunny-preview`（否则 `build/product`） | `:29` |
| applicationId | Preview `io.github.ccch1mneyyy.dsh_app.bunny.preview`；否则 `…dsh_app.mbot` | `:70` |
| debug 源集重写 | `res.srcDir("src/bunny/res")`、`manifest.srcFile("src/bunny/AndroidManifest.xml")`、`assets.srcDir("src/bunny/assets")` | `:110-113` |
| ARM64 资产 | `assets.srcDir(File(mobileProducts, "arm64-v8a/assets"))`；`bunnySingleArm64` 单 ABI 选项 | `:120`、`:172` |
| 构建脚本 | 生成资源参数对 `bunnyPreview` 传 `--bunny-preview` | `:197` |
| 发布门禁 | 发布脚本禁止权限 `WRITE_SECURE_SETTINGS`、`MANAGE_EXTERNAL_STORAGE`、`READ_PHONE_STATE`；要求 `BunnyPhoneService` 存在、`enabled=false`、`BIND_ACCESSIBILITY_SERVICE` | `release.py:99-100,108-110` |

**合并后的 Preview 清单要点**（主清单 + `src/bunny/AndroidManifest.xml`，无同名组件重复，扫描 `bunnyOverlapsWithMain=[]`）：
- 主清单：`WRITE_SECURE_SETTINGS tools:node="remove"`（`main/AndroidManifest.xml:14`）；`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 保留（`:15`，既有权限，本轮未改动，也未新增相关调用）；无 `PhoneA11yService`。
- Bunny 清单：`BunnyPhoneService` `android:enabled="false"`、`android:exported="true"`、`BIND_ACCESSIBILITY_SERVICE`、`@xml/bunny_phone`（`bunny/AndroidManifest.xml:30-37`）；`BunnyWakeReceiver`（BOOT_COMPLETED 等，`:38+`）；`ubuntu.WorkerService`；`accounts.*Activity`。`src/main/res/xml/phone_accessibility_service.xml` 只是旧 A11y 服务的 XML 资源，**没有对应 service 声明**，不会绑定。

## 5. 插件缓存 / 安装状态（Bunny Phone Use）

| 项 | 事实 | 位置 |
|---|---|---|
| 资源 | `src/bunny/assets/bunny-plugins/phone-use.json`：`schemaVersion=1, id=phone-use, version=1.3.0, hostBinding=android.accessibility.selected-app, tool=phone_flow, roles=[task], approval=once-per-plan` | 扫描 `plugin.asset`；`phone-use.json` |
| 版本常量 | `PREVIEW = "io.github.ccch1mneyyy.dsh_app.bunny.preview"`；`BUNDLED_VERSION = "1.3.0"` | `BunnyPhoneHost.kt:16-17` |
| 安装校验 | 读 APK 内 asset → 校验 version/schema/id/hostBinding/tool/approval/roles → 写 `bunny.phone-use` SharedPreferences 的 `installed=1.3.0`、`enabled=false`；要求此前未安装 | `:105-115` |
| 开启 | `phoneEnable` 要求 `installed` 存在；`switch(on)` 启用/禁用 `BunnyPhoneService` 组件并写 `enabled`；`phoneAccess` 打开系统无障碍设置 | `:89-103,119-132` |
| 状态门控 | `enabled(c)` 要求 `packageName == PREVIEW && prefs enabled && installed`；`settings()` 第一行 `require(c.packageName == PREVIEW)` | `:22-26,88-89` |
| 缓存 | **无插件缓存目录/下载/后台刷新**；每次只有读取 APK 内 asset（仅 `phoneInstall` 时）与 SharedPreferences 读写；工具只在 `phoneState` 拉取时计算 | `:103-156` |
| 定时器 | 仅 `phone=start` 命令成功后的**一次性** `main.postDelayed({ gate.expire() }, 60_100)`（`:81-83`）；`PhoneGate.expire()` 是 deadline 比较（`PhoneFlow.kt:157-162`），无周期轮询；Bunny Host/Service/Flow 无 `scheduleAtFixedRate/scheduleWithFixedDelay` | 扫描 `bunny.hasOtherPeriodicTimer=false` |
| Service 生命周期 | `BunnyPhoneService`（`BunnyPhoneService.kt:52`）：`onServiceConnected → BunnyPhoneHost.connected(this)`、`onUnbind → disconnected`、`onDestroy → monitor.shutdownNow()`（`:60-65`）；`monitor` 是服务实例创建的单线程 executor，服务未绑定时不创建 | `BunnyPhoneService.kt:52-65` |
| 通道 | `BotSettingsPlugin` 把 `call.method.startsWith("phone")` 路由到 `BunnyPhoneHost.settings`（`BotSettingsPlugin.kt:66-67`）；方法 `phoneInstall/Uninstall/Enable/Apps/Restrictions/Block/Select/Access/Approve/Revoke/Stop/State` 共 12 个 | 扫描 `bunny.botSettingsPhoneMethods` |
| Flutter 侧 | `bunny_phone.dart` 使用 `MethodChannel('minimax/bot-settings')`；`bunny_home.dart` 无 `phone_state.dart/phone_channel.dart/dsh/phone/phoneProvider` 引用（`bunnyHomeUsesLegacyPhoneProvider=false, bunnyHomeImportsLegacy=false, bunnyHomeUsesBunnyPhone=true`） | `bunny_phone.dart:33`；`bunny_home.dart:16` |

## 6. 旧 DSH 手机路径的 Flutter 监听（决定 sink 是否为 0）

- `phone_state.dart:95` `PhoneController.build()` → `unawaited(refresh())` → `refreshStatus()` 调 `dsh/phone` `status`，`status.ready` 后 `_sub ??= _channel.statusChanges.listen(_apply)`（`:118-125`）→ 触发 `PhonePlugin.onListen` → `PhoneControl.addSink`。
- `phone_stop_watcher.dart:19-21`（由 `home_shell.dart:291` 常驻）watch `phoneStopWatcherProvider`、`phoneTurnEndProvider`、`phoneConfirmPendingProvider`。
- `phone_state.dart:391-416` `phoneStopWatcherProvider` 调 `channel.status()` 后订阅 `statusChanges`；`phone_turn_end.dart:188,228` `PhoneTurnEndController.build()` 同样订阅；`notify_state.dart:318` 亦 `ref.listen(phoneTurnEndProvider)`。
- `plus_panel.dart:115`、`settings_screen.dart:180`、`feature_catalog.dart:407` 等旧 UI 也使用 `phoneProvider`/`PhoneControlScreen`。
- **BunnyHome 不在上述任何引用中**（扫描结论），所以 Preview 默认 sink=0；一旦旧 DSH 首页存在，sink 至少 1，触发 DEF-V14P-03 的 2 秒 `status()` 成本。
