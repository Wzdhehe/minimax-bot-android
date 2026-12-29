# 07 · 缺陷、观察、剩余风险与主控接线

## 1. 缺陷（带定位/复现/期望/实测）

### DEF-V14P-01 · P2 · 静态+模型确认 · Preview 默认关闭仍构造 PhoneControl 并常驻 2 s ticker

- **位置**：`dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt:50`（无条件 `engine.plugins.add(PhonePlugin())`）；`…/phone/PhonePlugin.kt:41`（无条件 `PhoneControl.get(appContext)`）；`…/phone/PhoneControl.kt:141-152`（`init` 无条件 `scheduleWithFixedDelay({ tick() }, 2, 2, SECONDS)` + `ticker.execute(::keep)`）；`PhoneControl.kt:48`（`dsh-phone-status` 线程）。
- **复现**：`node dsh-go/tooling/bunny-reliability/v14-phone/run.mjs --product <product-root> --expect baseline` → `NEG-C01`、`NEG-C02`、`NEG-C08`、`NEG-C09`、`NEG-C10` 为 FAIL；`grep NEG-C01 evidence/negatives.json` 查看 `observed`。或直接看 `evidence/tick-model.json` 的 `preview_off_no_sink.horizons.3600s`。
- **期望**：Bunny Phone Use 未安装/关闭时（Preview 默认）不创建 `PhoneControl`/ticker；旧 DSH 关闭时也不调度 tick；0 tick、0 线程残留、0 status()、0 init keep。
- **实测（虚拟时钟模型，3600 s）**：`preview_off_no_sink`：ticks=1800、tickThreadWakes=1800、prefsReads=1800、a11yChecks=1800、statusComputes=0、initKeepRuns=1、tickerThreadsCreated=1、residue=1；`preview_off_sink_sdk35`：status=1800、Settings.Secure=1800、Settings.Global=3600、pingBinder=7200、InstallSourceInfo=3600、createChannel=1800。等效 30 tick/分钟、1,800 tick/小时。**未在 Android 实测**（仅源码事实+宿主模型）。
- **为什么是缺陷**：用户关闭 Phone Use 后仍有一个专用线程每 2 秒唤醒并读 SharedPreferences；在进程存活（含前台/后台存活、划掉 Activity 仍保留引擎）期间持续存在，且与 Bunny 功能无关。

### DEF-V14P-02 · P2 · 静态+模型确认 · 关闭/停止/引擎停止/解除绑定都不停止 ticker

- **位置**：`PhoneControl.kt:159-166`（`setEnabled(false)` 仅 `tasks.stop`+`stopBridge`+`emitStatus`，无 `ticker.shutdown*`）；`PhoneControl.kt:277-283`（`onEngineStopped` 无 ticker 操作）；`PhonePlugin.kt:49-57`（`onDetachedFromEngine` 仅移除 sink/通道，无 `PhoneControl` 停止）；全文件无 `ticker.shutdown/shutdownNow`。
- **复现**：`run.mjs --expect baseline` → `NEG-C02`–`NEG-C07`、`NEG-C09` FAIL；模型 `disable_then_enable`（关窗 300–600 s）：ticksWhileOff=150、statusComputesWhileOff=150、ticks 总 1800。
- **期望**：关闭时 ticker 停止/挂起（0 tick、0 status()）；重新开启后恢复（guard G10）；观察者增删仅允许 `addSink` 一次初始推送（G06），关闭状态下不周期重算；引擎停止/重启与 `onDetachedFromEngine` 不残留线程或重新唤醒。
- **实测**：`old_off_sink`：ticks=1800、status=1800、Secure=1800、Global=3600、ping=7200、InstallSourceInfo=3600、createChannel=1800、residue=1；`observer_add_remove_preview`：status=51（1 次 addSink 强制 + 50 次周期重算）、emits=1；`restart_process`：tickerThreadsCreated=2。

### DEF-V14P-03 · P3 · 静态+模型确认 · 有监听时 `status()` 每 2 秒做通知渠道创建/查询与重复 InstallSourceInfo 查询

- **位置**：`PhoneControl.kt:436-452`（`status()` 每次调 `nm.areNotificationsEnabled()`、`notificationGate.available()`、`sideloaded()`、`RestrictedSettings.read(app)`）→ `NotificationGate.kt:39-51`（`available()` 每次 `ensureChannel()` → `createNotificationChannel`（`:246-254`）→ `areNotificationsEnabled` 再 1 次 + `getNotificationChannel`）与 `PhoneControl.kt:497-507`（`getInstallSourceInfo`）+ `RestrictedSettings.kt:55-67`（`getInstallSourceInfo` 第二次）。
- **复现/量化**：`preview_off_sink_sdk35` / `old_off_sink` 每小时 1,800 次 status() → `createNotificationChannel` 1,800、`getNotificationChannel` 1,800、`areNotificationsEnabled` 3,600、`getInstallSourceInfo` 3,600、`Settings.Secure` 1,800、`Shizuku.pingBinder` 7,200（`tick-model.json` 中 `notificationsEnabledChecks=3600`、`createNotificationChannel=1800` 等字段）。
- **期望**：监听只应在状态变化时推送；关闭状态不应周期计算；即便开启，`available()` 不应每次创建通知渠道（可缓存/仅首次或事件驱动）；`getInstallSourceInfo` 每次 status 只需 1 次或缓存。
- **备注**：若 C 组按前两条把关闭态 ticker 停掉，本条在关闭态自然消失；开启态仍是优化点。

## 2. 观察（非当前缺陷，但需主控知情）

| 编号 | 观察 | 证据 | 建议 |
|---|---|---|---|
| OBS-V14P-01 | 旧 `PhoneA11yService` 是死路径：无任何 manifest 声明（仅资源 `src/main/res/xml/phone_accessibility_service.xml`），`WRITE_SECURE_SETTINGS` 被主清单 remove 且发布脚本禁止；A11yKeeper 的读写/REBIND 分支不可达。若假设已授权，模型 1 小时 1,800 次 Secure 读 + 23 次写 + 11 次 REBIND（REBIND 在 ticker 线程 sleep 1 s） | `A11yKeeper.kt:41-66,110-145,172-181`；`main/AndroidManifest.xml:14`；`release.py:99-100` | 不要在修复中恢复权限或声明旧服务（NEG-G09）；后续可评估移除此死代码或明确标注 |
| OBS-V14P-02 | 旧 DSH `HomeShell` 常驻 `PhoneStopWatcher`（watch `phoneStopWatcherProvider`+`phoneTurnEndProvider`+`phoneConfirmPendingProvider`），且 `phoneStopWatcherProvider` 与 `PhoneTurnEndController` 各自订阅 `dsh/phone/events`；另有 `notify_state.dart:318` `ref.listen(phoneTurnEndProvider)`。BunnyHome 不引用这些 provider（sink=0） | `home_shell.dart:291`、`phone_stop_watcher.dart:19-21`、`phone_state.dart:391-416`、`phone_turn_end.dart:188,228`、`notify_state.dart:318` | 若旧 DSH 仍保留，关闭态需靠 NEG-C04/C07 保证不周期计算；不得靠删旧监听掩盖（NEG-G05/G12 要求旧功能保留） |
| OBS-V14P-03 | SDK 36 起 `adb_wifi_enabled` 被平台隐藏，单次 status() 的 Settings.Global 读 2→0；其余不变 | `AdbStarter.kt:68-73`；模型 `preview_off_sink_sdk36.settingsGlobalReads=0` | 报告/验收时按 SDK 分别统计 |
| OBS-V14P-04 | `PhoneControl.init` 的一次性 `ticker.execute(::keep)` 在启动时执行，即使关闭状态（只读 1 次 prefs，不写 Settings） | `PhoneControl.kt:151`、`A11yKeeper.kt:41-48`；模型 `initKeepRuns=1` | 修复后应随构造门控一并消失（NEG-C10） |
| OBS-V14P-05 | `BackgroundControl.status()` 在已保存后台模式为 shizuku/sui/root/adb 时会经 `readiness()` 额外调用 `shizuku.reason()/adb.reason()/rootReason()`，每次再触发 starter `status()`；模型默认按保存模式 off（早退）计算 | `BackgroundControl.kt:75-112,114-120`；`ShizukuStarter.kt:61+` | 如线上用户配置过后台模式，实际成本高于本报告基线值；修复后仍应量化 |

## 3. 剩余风险与未测项

- **未测 Android 运行时**：无 Java/Kotlin/Flutter/Android SDK/真机/模拟器；未编译 Kotlin/Flutter，未运行 JVM 单测、Flutter 测试、APK、无障碍绑定、通知渠道、真实 Binder/Settings、Doze/后台限制、线程调度、耗电、系统唤醒、FPS。所有 2 s tick 次数是源码+虚拟时钟模型推导，不代表真机耗电或系统唤醒（进程内 ScheduledExecutorService 不是 AlarmManager/WakeLock）。
- **模型假设**：理想 2 s 固定延迟（忽略 REBIND 1 s sleep 与调度漂移）；`PhoneControl` 单例；默认后台模式 off、未授权 WRITE_SECURE_SETTINGS、通知权限已授予；map 相等推送只在显式变化事件/生命周期事件发生；未枚举所有真实状态变化。
- **扫描启发式**：`markerGuard` 与函数体切片是文本启发式，不是 Kotlin AST；若 V14 重命名方法/改变 schedule 写法（例如改用 `scheduleAtFixedRate` 或 `ticker.schedule(::tick,...)`），常量或守卫可能判为未匹配而变红——以人工核对源码与 `static-scan.json` 为准，不得通过放宽断言变绿。
- **旧 DSH 兼容**：修复若只在 MainActivity 按 Preview 门控，旧 DSH 关闭仍会 tick（NEG-C02/C04/C07 会红）；若把整个 `PhoneControl` 在 Preview 里删除而不保留旧 DSH，NEG-G05/G08/G12 会红。
- **超范围风险**：不得通过加 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 使用、电量档位、延长全局间隔、禁用通知/无障碍/任务到期来“省电”；NEG-G01/G02/G04/G09/G11 会拦截。
- **证据完整性**：证据 JSON 含 5 个文件与 SHA256SUMS；如后续手改任何 JSON，需重新运行 `run.mjs`/`bench.mjs` 生成并刷新 `SHA256SUMS`。

## 4. 主控接线要求（给 C 组/集成）

1. **生命周期修复优先**：在 `PhoneControl` 层按开关惰性调度或挂起/恢复 ticker（例如 `setEnabled(false)` 关闭/取消周期任务、`setEnabled(true)` 重新调度；或在构造/初始化前检查开关与 Preview 的插件启用状态）。仅加 `MainActivity` 的 Preview 门控不足以覆盖旧 DSH 关闭（NEG-C02/C04/C07）。
2. **入口门控（若采用）**：`MainActivity.provideFlutterEngine`/`PhonePlugin.onAttachedToEngine` 需区分 Preview 与旧 DSH：Preview 默认不构造 `PhoneControl`（或构造但不调度），旧 DSH 保留 `dsh/phone` 通道与 `PhoneControl.get` 语义（引擎生命周期调用 `prepareLaunch/onEngineStopped/onEngineReady` 仍可用）。
3. **不得破坏旧功能**：`addSink` 必须有一次性当前状态推送（G06）；`setEnabled(false)` 仍停任务与桥（G05）；开启时 tick 仍负责 3 min 空闲到期（G11）；引擎停止/就绪仍能工作（G12 等）；观察者增删不引起关闭态周期重算（C06/C07）。
4. **不得改变定时语义**：2 s tick、5 s engine ready、3 min 空闲、30 s stop hold、30 s 提示、250 ms 提示轮询、5–120 s 通知确认、60.1 s Bunny 到期与 keeper 退避常数保持不变（G01）；不得新增电量档位/唤醒 API（G02）；Bunny Host 不加周期定时器。
5. **权限与隐私边界**：不恢复 `WRITE_SECURE_SETTINGS`（主清单保持 remove）、不声明/不启用旧 `PhoneA11yService`、保持 `BunnyPhoneService enabled=false` 与 PREVIEW 包限制（G07/G09）；不触碰真实账号/手机。
6. **交付与复测**：集成 SHA 发布后由同一对话复测：
   ```bash
   node dsh-go/tooling/bunny-reliability/v14-phone/run.mjs --product <集成 worktree> --expect fixed --label v14-integrated
   node dsh-go/tooling/bunny-reliability/v14-phone/bench.mjs --product <集成 worktree> --runs 5
   node --test --test-concurrency=1 dsh-go/tooling/bunny-reliability/v14-phone/tests/self.test.mjs
   ```
   通过条件：`--expect fixed` 退出码 0（`ALL_GREEN`：must-fix 10/10 PASS、guards 13/13 PASS）；`bench` 的宿主测试 29/29 通过；自测 11/11 通过；`baselineMatches` 显示集成 SHA（预期 false，因为基于新集成提交）；同时保存新的 `evidence/` 与 SHA256SUMS。若修复改变源码结构导致扫描事实变化，须人工核对 `static-scan.json` 中的 `entryGate/behavior/timers/statusCallsPerCompute` 是否与新源码一致后再判定。

## 5. 本轮交付物清单

- 报告：`docs/research/v14-phone/README.md`、`00`–`07` 本文档、`CHECKPOINT.json`、`evidence/{static-scan,tick-model,negatives,run-summary,host-measure}.json` 与 `SHA256SUMS`。
- 工具：`dsh-go/tooling/bunny-reliability/v14-phone/` 下 `README.md`、`run.mjs`、`bench.mjs`、`lib/{source,static-scan,tick-model,negatives}.mjs`、`tests/self.test.mjs`。
- 未修改产品源码、老测试或断言；未改上游 pin、签名、生产 CI、依赖锁；未构建/发布 APK。
- 依赖 `dsh-go/tooling/mobile-runtime-bundle/node_modules` 仅用于宿主 Node 测试，gitignored，不进入提交/交付。
