# 00 · 执行摘要（V13 基线首轮）

- 仓库：Wzdhehe/minimax-bot-android；分支 `qa/v14-phone`（独立 worktree，未使用并行会话的目录）。
- 固定起点：`origin/fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（已核对 `refs/heads/fix/v13-combined` 未前进）。
- 首轮被测 SHA：`20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`。远端目前只有 `fix/v14-activity @ 4c57d653`、`fix/v14-guest @ 3db01251`、`fix/v14-settings @ 0d04e47d`，尚无 V14 集成 SHA；首轮不挂机等待，收到后由同一对话复测。
- 工具：`v14-phone/1.0.0`，模型 `v14-phone-tick-model/2`；宿主 Node v22.19.0；所有数字分三层：**静态源码事实**、**虚拟时钟模型**、**宿主实测**；未在 Android 运行时测量。

## 最重要结论

1. **ARM64 Bunny Preview 的最终入口仍会构造旧手机控制并启动 2 秒 ticker。**
   `dsh-go/app/lib/main.dart:38` 在 `BUNNY_PREVIEW=true` 走 `BunnyHome()`；但 Android 侧 `MainActivity.provideFlutterEngine` 无条件 `engine.plugins.add(PhonePlugin())`（`MainActivity.kt:50`），`PhonePlugin.onAttachedToEngine` 无条件 `PhoneControl.get(appContext)`（`PhonePlugin.kt:41`），`PhoneControl.init` 无条件 `ticker.scheduleWithFixedDelay({ tick() }, 2, 2, TimeUnit.SECONDS)`（`PhoneControl.kt:149`）并 `ticker.execute(::keep)`（`:151`）。**Bunny Phone Use 未安装/关闭时，进程仍然创建 `dsh-phone-status` 单线程并每 2 秒唤醒。**
2. **默认 Bunny 路径没有旧 `dsh/phone/events` 监听（sink=0）。** `BunnyHome` 不引用 `phoneProvider`/`PhoneStopWatcher`/`PhoneControlScreen`；每 2 秒 tick 实际只做 `tasks.expireIdle()` + `A11yKeeper.check(app)`（1 次 SharedPreferences 读、volatile 读、内存判定）+ `pushIfChanged(false)`（`sinks.isEmpty()` 立即返回）。模型为 **30 次/分钟、1,800 次/小时、1 个常驻 daemon 线程；0 次 Settings.Secure/Global 读取、0 次 Binder/通知调用、0 次主线程 post**。
3. **旧 DSH 路径或任何旧监听存在时成本显著放大。** `HomeShell` 常驻 `PhoneStopWatcher`（`home_shell.dart:291` → `phone_stop_watcher.dart:19-21`），且 `phoneStopWatcherProvider`（`phone_state.dart:391-416`）与 `PhoneTurnEndController`（`phone_turn_end.dart:188,228`）各自订阅 `dsh/phone/events`。此时每 2 秒 tick 调用 `pushIfChanged` → `status()`（`PhoneControl.kt:523-534,436-447`）。单次 `status()`（SDK 35、后台模式 off、未授予 WRITE_SECURE_SETTINGS）在源码上产生：1 次 SharedPreferences、1 次 **Settings.Secure**（无障碍列表）、2 次 **Settings.Global**（`adb_wifi_enabled`，SDK 36 起被平台隐藏→0）、4 次 **Shizuku.pingBinder**、2 次 `getApplicationInfo`、2 次 `File.exists`、4 次 `checkSelfPermission`、2 次 `getInstallSourceInfo`、1 次 AppOps、2 次 `areNotificationsEnabled`、1 次 `createNotificationChannel`、1 次 `getNotificationChannel`、1 次内存任务快照。模型结果（1 小时）：**status() 1,800 次、Global 3,600 次、pingBinder 7,200 次、InstallSourceInfo 3,600 次、createNotificationChannel 1,800 次、Settings.Secure 1,800 次**；但 `main.post` 只在状态 map 变化时发生（稳态 0 次/小时）。
4. **关闭/停止/引擎停止/进程重启都不会停止 ticker。** `setEnabled(false)` 只 `tasks.stop` + `stopBridge`（`PhoneControl.kt:159-166`）；`onEngineStopped`（`:277-283`）和 `PhonePlugin.onDetachedFromEngine`（`PhonePlugin.kt:49-57`）也不停止 ticker；全仓库没有任何 `ticker.shutdown/shutdownNow`。关闭窗口 300–600 s 模型仍有 **150 次 tick、150 次 status() 重算**（有 sink 时）。`PhoneControl` 是进程单例（`:644-648`），引擎反复 attach 不会叠加线程，但进程常驻期间线程与 2 秒唤醒一直在。
5. **真正无障碍服务并没有在默认路径运行。** 旧 `PhoneA11yService` 没有被任何 `AndroidManifest.xml` 声明（仅存在 `src/main/res/xml/phone_accessibility_service.xml`），主清单还把 `WRITE_SECURE_SETTINGS` 用 `tools:node="remove"` 去掉（`src/main/AndroidManifest.xml:14`）；因此 `A11yKeeper` 的读/写/回绑分支（`A11yKeeper.kt:47-58`）在发布 ARM64 Preview 中不可达。Bunny Phone Use 的无障碍服务 `BunnyPhoneService` 在 `src/bunny/AndroidManifest.xml:30-37` 默认 `enabled=false`，只有用户安装插件、开启并到系统设置授权后才绑定（`BunnyPhoneHost.kt:119-126`）。
6. **2 秒 tick、通知确认计时、真正无障碍是三条独立机制。** 通知确认/提示：30 s deadline 与 ≤250 ms 轮询仅在有 ticket 时（`PhonePrompts.kt:45,111`）、确认超时 5–120 s（`NotificationGate.kt:67`）、Bunny `phone=start` 后一次性 60.1 s 到期（`BunnyPhoneHost.kt:82`），均**不依赖** 2 秒 tick；Bunny Host 没有周期定时器（`hasOtherPeriodicTimer=false`）。
7. **构建/插件/缓存符合预期。** `bunnyPreview` 的 debug 源集重写 `res/manifest/assets` 到 `src/bunny/…`（`build.gradle.kts:110-113`），`applicationId` 为 `io.github.ccch1mneyyy.dsh_app.bunny.preview`（`:70`）；`phone-use.json` 版本 `1.3.0` 与 `BUNDLED_VERSION` 一致（`BunnyPhoneHost.kt:17,107-115`），插件只读 APK 内 asset 并在 `bunny.phone-use` SharedPreferences 记录 `installed/enabled/app/blocked`，**没有插件缓存目录写入、下载或后台刷新**；Bunny Dart 走 `minimax/bot-settings` 的 `phone*` 方法（`BunnyPhoneHost.kt:86-156`）。

## 缺陷与观察

| 编号 | 级别 | 状态 | 摘要 | 证据 |
|---|---|---|---|---|
| DEF-V14P-01 | P2（确认，静态+模型） | 开放 | Preview 默认关闭时仍构造 `PhoneControl` 并常驻 2 s ticker：1 线程、1,800 tick/小时、1,800 prefs 读/小时 | `MainActivity.kt:50`、`PhonePlugin.kt:41`、`PhoneControl.kt:141,149,151` |
| DEF-V14P-02 | P2（确认，静态+模型） | 开放 | 开关关闭不停止 ticker；旧 DSH 关闭（有 sink）时 1,800 次 status()/小时（Global 3,600、pingBinder 7,200、InstallSourceInfo 3,600、createChannel 1,800、Secure 1,800）；关闭窗口 150 次 tick/status；detach/engine stop 无释放 | `PhoneControl.kt:149,159-166,277-283,523-534`、`PhonePlugin.kt:49-57` |
| DEF-V14P-03 | P3（确认，静态+模型） | 开放 | 有 sink 时每 2 秒在 `status()` 内调用 `notificationGate.available()` → `createNotificationChannel` + `getNotificationChannel` + 两次 `areNotificationsEnabled`，且每次重算 `getInstallSourceInfo` 两次 | `PhoneControl.kt:436-447,523-534`、`NotificationGate.kt:39-51,246-254`、`RestrictedSettings.kt:55-67`、`PhoneControl.kt:sideloaded()` |
| OBS-V14P-01 | 观察 | 记录 | 旧 `PhoneA11yService` 为死路径（无 manifest 声明 + `WRITE_SECURE_SETTINGS` 被 remove，`release.py:99-100` 也禁止该权限）；如持有权限，模型显示 1,800 次 Secure 读 + 23 次写 + 11 次回绑/小时（纯粹假设，不可达） | `A11yKeeper.kt:53-58,172-181`、`main AndroidManifest.xml:14` |
| OBS-V14P-02 | 观察 | 记录 | 旧 DSH `HomeShell` 常驻两个 `dsh/phone/events` 监听，使 preview 之外的旧路径 sink≥1；Bunny 路径为 0 | `home_shell.dart:291`、`phone_stop_watcher.dart:19-21`、`phone_state.dart:391-416`、`phone_turn_end.dart:188,228` |
| OBS-V14P-03 | 观察 | 记录 | SDK 36 起 `adb_wifi_enabled` 被平台隐藏，单次 status() 的 Global 读从 2 降为 0（其余成本不变） | `AdbStarter.kt:68-73` |
| OBS-V14P-04 | 观察 | 记录 | `PhoneControl.init` 的 `ticker.execute(::keep)` 在进程启动执行一次（默认关闭时仅 1 次 SharedPreferences 读，不写设置）；模型 `initKeepRuns=1` | `PhoneControl.kt:151`、`A11yKeeper.kt:41-48` |

## C 组修复红线（必须通过 10 条 must-fix 负面用例）

在当前 V13 基线，`run.mjs --expect baseline` 的结果为：**must-fix 0/10 通过（10 条全红），guard 13/13 通过**（`baselineSignature=EXPECTED_RED_GREEN`）。C 组修复后 `--expect fixed` 必须为 **must-fix 10/10 + guard 13/13 全绿**（`ALL_GREEN`），且不得靠延长 2 s tick、3 min 空闲、30 s 停止保持、30 s 通知确认、250 ms 提示轮询、60.1 s 到期或加电量档位/新唤醒 API 来掩盖（guard G01/G02 会拦截）。负面用例全文与每条的期望/实测见 [05-C-GROUP-NEGATIVE-CASES.md](05-C-GROUP-NEGATIVE-CASES.md) 与 `evidence/negatives.json`。

## 主控接线要求

- C 组必须在生命周期层面修复，而不能只在 `MainActivity` 加 `BUNNY_PREVIEW` 门控：旧 DSH 关闭路径（`dsh_phone.enabled=false`）同样要求 0 tick、0 status()（NEG-C02/C04/C07）——即 `PhoneControl` 应按开关懒启动/挂起 ticker，`setEnabled(false)` 停 ticker、`setEnabled(true)` 重启；`PhoneControl` 只在被需要时构造或至少不调度 ticker。
- 旧 DSH 功能不得回退：`dsh/phone` 与 `dsh/phone/events` 通道、`addSink` 一次初始状态推送、`setEnabled(false)` 停任务/桥、开启时任务空闲到期仍生效（NEG-G05/G06/G10/G11/G12）。
- 不得改上游 pin、签名、生产 CI、依赖锁或发布 APK；不得恢复 `WRITE_SECURE_SETTINGS` 或声明旧 `PhoneA11yService`（NEG-G09）；不得新增电量档位/唤醒 API（NEG-G02）。
- 集成 SHA 发布后，由同一对话执行：`run.mjs --product <集成 worktree> --expect fixed --label v14-integrated` + `bench.mjs` + `tests/self.test.mjs`；只有 `ALL_GREEN`、且无新增静态失败才通过。
- 当前证据只覆盖源码与宿主 Node 模型；Android 运行时、真机/模拟器、电量、Doze/唤醒、FPS、Kotlin/Flutter 编译均**未测**（见 07 与 01）。
